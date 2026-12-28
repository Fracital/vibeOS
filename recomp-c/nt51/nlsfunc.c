/*
 * NT 5.1 (Windows XP SP1) DOS NLSFUNC core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/nlsfunc/nlsfunc.asm:
 *       MULT_NLSFUNC (0x14), INSTALLED (0xFF),
 *       CHG_CODEPAGE (1), GET_EXT_CTY_INFO (2), SET_CODEPAGE (3),
 *       GET_CTY_INFO (4), INVALID_FUNCTION (1), INVALID_DATA (13),
 *       BAD_INVOKE (65), BUFFSIZE (512), CTL_BUFF (256), ID_TAG (8),
 *       LOCATE_INFOTYPE (18), SETCTY_LENG (38),
 *       TRANS_CTY_DATA (header signature/offset, country/codepage lookup,
 *       default codepage pick on cp==0, subfunction directory walk),
 *       GetDOSCty_Dest, GETEXT_CTY, Chk_Revisit
 *   - base/mvdm/dos/v86/inc/doscntry.inc:
 *       SetCountryInfo (1), SetUcase (2), SetLcase (3), SetUcaseFile (4),
 *       SetFileList (5), SetCollate (6), SetDBCS (7), SetALL (-1),
 *       DOS_country_cdpg_info layout, CC_UCASE_TAB, CC_FILE_UCASE_TAB,
 *       CC_FILE_CHAR_TAB, CC_COLLATE_TAB, CC_DBCS_TAB,
 *       CAP_ONE_CHAR (0x20), CAP_STRING (0x21), CAP_ASCIIZ (0x22),
 *       CHECK_YES_NO (0x23), UPPER_TABLE (0x80)
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static scratch buffer (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- INT 2Fh / 14h multiplex constants (nlsfunc.asm) ---- */

#define NLSFUNC_MULT_ID           0x14u
#define NLSFUNC_INSTALLED         0xFFu

#define NLSFUNC_FN_INSTALL_CHECK  0u
#define NLSFUNC_FN_CHG_CODEPAGE   1u
#define NLSFUNC_FN_GET_EXT_CTY    2u
#define NLSFUNC_FN_SET_CODEPAGE   3u
#define NLSFUNC_FN_GET_CTY        4u

#define NLSFUNC_ERR_OK            0u
#define NLSFUNC_ERR_INVALID_FUNC  1u
#define NLSFUNC_ERR_FILE_NOT_FND  2u
#define NLSFUNC_ERR_INVALID_DATA  13u
#define NLSFUNC_ERR_BAD_INVOKE    65u

/* ---- COUNTRY.SYS layout constants (nlsfunc.asm) ---- */

#define NLSFUNC_SIG_LEN           8u
#define NLSFUNC_LOCATE_INFOTYPE   18u
#define NLSFUNC_INFO_OFFSET_POS   19u
#define NLSFUNC_MIN_HEADER_LEN    23u
#define NLSFUNC_INFO_TYPE_CTY     1u
#define NLSFUNC_ID_TAG_LEN        8u
#define NLSFUNC_BUFFSIZE          512u
#define NLSFUNC_CTL_BUFF          256u
#define NLSFUNC_SETCTY_LENG       38u
#define NLSFUNC_OLD_CTY_SIZE      24u
#define NLSFUNC_EXT_CTY_SIZE      38u

/* ---- Subfunction entry IDs (doscntry.inc) ---- */

#define NLS_SET_COUNTRY_INFO      1u
#define NLS_SET_UCASE             2u
#define NLS_SET_LCASE             3u
#define NLS_SET_UCASE_FILE        4u
#define NLS_SET_FILE_LIST         5u
#define NLS_SET_COLLATE           6u
#define NLS_SET_DBCS              7u

/* ---- INT 21h / 65h capitalization subfunctions (doscntry.inc) ---- */

#define NLS_CAP_ONE_CHAR          0x20u
#define NLS_CAP_STRING            0x21u
#define NLS_CAP_ASCIIZ            0x22u
#define NLS_CHECK_YES_NO          0x23u
#define NLS_UPPER_TABLE           0x80u

/* ---- Date and time format constants ---- */

#define NLS_DATE_MDY              0u
#define NLS_DATE_DMY              1u
#define NLS_DATE_YMD              2u

#define NLS_TIME_12H              0u
#define NLS_TIME_24H              1u

/* ---- Scratch buffer for linear memory exchange ---- */

#define NLSFUNC_SCRATCH_SIZE      4096u
static uint8_t g_scratch[NLSFUNC_SCRATCH_SIZE];

/* ---- Active NLSFUNC state ---- */

static uint32_t g_installed = 1u;
static uint32_t g_active_country = 1u;
static uint32_t g_active_codepage = 437u;
static uint32_t g_last_error = NLSFUNC_ERR_OK;

/* Last parsed COUNTRY.SYS header cache */
static uint32_t g_csys_info_offset = 0u;
static uint32_t g_csys_entry_count = 0u;
static uint32_t g_last_matched_cp = 0u;
static uint32_t g_last_matched_data_off = 0u;
static uint32_t g_last_sub_id = 0u;
static uint32_t g_last_sub_data_off = 0u;
static uint32_t g_last_sub_len = 0u;

/* ---- Country metadata table ---- */

typedef struct {
    uint16_t country_code;
    uint16_t default_cp;
    uint16_t alt_cp;
    uint8_t  date_fmt;      /* 0=MDY, 1=DMY, 2=YMD */
    uint8_t  time_fmt;      /* 0=12h, 1=24h */
    uint8_t  thousands_sep;
    uint8_t  decimal_sep;
    uint8_t  date_sep;
    uint8_t  time_sep;
    uint8_t  list_sep;
    uint8_t  currency_fmt;
    uint8_t  currency_digits;
    uint8_t  currency[5];
} nls_country_rec_t;

static const nls_country_rec_t g_countries[] = {
    /* 001 United States */
    {   1u, 437u, 850u, NLS_DATE_MDY, NLS_TIME_12H, ',', '.', '/', ':', ',', 0u, 2u, {'$', 0, 0, 0, 0} },
    /* 002 Canada-French */
    {   2u, 863u, 850u, NLS_DATE_YMD, NLS_TIME_24H, ' ', ',', '-', ':', ';', 3u, 2u, {'$', 0, 0, 0, 0} },
    /* 007 Russia */
    {   7u, 866u, 855u, NLS_DATE_DMY, NLS_TIME_24H, ' ', ',', '.', ':', ';', 3u, 2u, {'R', 'u', 'b', 0, 0} },
    /* 031 Netherlands */
    {  31u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '-', ':', ';', 2u, 2u, {'f', 0, 0, 0, 0} },
    /* 032 Belgium */
    {  32u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '/', ':', ';', 2u, 2u, {'B', 'F', 0, 0, 0} },
    /* 033 France */
    {  33u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, ' ', ',', '/', ':', ';', 3u, 2u, {'F', 0, 0, 0, 0} },
    /* 034 Spain */
    {  34u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '/', ':', ';', 3u, 0u, {'P', 't', 's', 0, 0} },
    /* 036 Hungary */
    {  36u, 852u, 850u, NLS_DATE_YMD, NLS_TIME_24H, ' ', ',', '.', ':', ';', 3u, 2u, {'F', 't', 0, 0, 0} },
    /* 039 Italy */
    {  39u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '/', ':', ';', 2u, 0u, {'L', '.', 0, 0, 0} },
    /* 041 Switzerland */
    {  41u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, '\'', '.', '.', ':', ';', 2u, 2u, {'F', 'r', 0, 0, 0} },
    /* 042 Czech Republic / Slovakia */
    {  42u, 852u, 850u, NLS_DATE_DMY, NLS_TIME_24H, ' ', ',', '.', ':', ';', 3u, 2u, {'K', 'c', 0, 0, 0} },
    /* 044 United Kingdom */
    {  44u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, ',', '.', '/', ':', ',', 0u, 2u, {0x9Cu, 0, 0, 0, 0} },
    /* 045 Denmark */
    {  45u, 850u, 865u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '-', '.', ';', 2u, 2u, {'k', 'r', 0, 0, 0} },
    /* 046 Sweden */
    {  46u, 850u, 437u, NLS_DATE_YMD, NLS_TIME_24H, '.', ',', '-', ':', ';', 3u, 2u, {'k', 'r', 0, 0, 0} },
    /* 047 Norway */
    {  47u, 850u, 865u, NLS_DATE_DMY, NLS_TIME_24H, ' ', ',', '.', '.', ';', 2u, 2u, {'k', 'r', 0, 0, 0} },
    /* 048 Poland */
    {  48u, 852u, 850u, NLS_DATE_DMY, NLS_TIME_24H, ' ', ',', '.', ':', ';', 3u, 2u, {'z', 'l', 0, 0, 0} },
    /* 049 Germany */
    {  49u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '.', ':', ';', 3u, 2u, {'D', 'M', 0, 0, 0} },
    /* 055 Brazil */
    {  55u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '/', ':', ';', 2u, 2u, {'R', '$', 0, 0, 0} },
    /* 061 Australia */
    {  61u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_12H, ',', '.', '/', ':', ',', 0u, 2u, {'$', 0, 0, 0, 0} },
    /* 081 Japan */
    {  81u, 932u, 437u, NLS_DATE_YMD, NLS_TIME_24H, ',', '.', '/', ':', ',', 0u, 0u, {0x9Du, 0, 0, 0, 0} },
    /* 082 Korea */
    {  82u, 949u, 437u, NLS_DATE_YMD, NLS_TIME_12H, ',', '.', '-', ':', ',', 0u, 0u, {'W', 0, 0, 0, 0} },
    /* 086 China */
    {  86u, 936u, 437u, NLS_DATE_YMD, NLS_TIME_24H, ',', '.', '-', ':', ',', 0u, 2u, {'Y', 0, 0, 0, 0} },
    /* 088 Taiwan */
    {  88u, 950u, 437u, NLS_DATE_YMD, NLS_TIME_12H, ',', '.', '/', ':', ',', 0u, 2u, {'N', 'T', '$', 0, 0} },
    /* 090 Turkey */
    {  90u, 857u, 850u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '.', ':', ';', 1u, 0u, {'T', 'L', 0, 0, 0} },
    /* 351 Portugal */
    { 351u, 850u, 860u, NLS_DATE_DMY, NLS_TIME_24H, '.', ',', '-', ':', ';', 3u, 2u, {'$', 0, 0, 0, 0} },
    /* 358 Finland */
    { 358u, 850u, 437u, NLS_DATE_DMY, NLS_TIME_24H, ' ', ',', '.', ':', ';', 3u, 2u, {'m', 'k', 0, 0, 0} },
};

#define NLS_COUNTRY_COUNT (sizeof(g_countries) / sizeof(g_countries[0]))

/* ---- Little-endian and byte helpers (zero libc imports) ---- */

static uint16_t rd_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t rd_le32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void wr_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static const nls_country_rec_t *find_country(uint32_t country_code) {
    uint32_t i;
    for (i = 0u; i < (uint32_t)NLS_COUNTRY_COUNT; i++) {
        if ((uint32_t)g_countries[i].country_code == country_code) {
            return &g_countries[i];
        }
    }
    return (const nls_country_rec_t *)0;
}

/* ---- Scratch buffer accessors ---- */

WASM_EXPORT uint32_t nlsfunc_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t nlsfunc_get_scratch_size(void) {
    return NLSFUNC_SCRATCH_SIZE;
}

/* ---- COUNTRY.SYS header parser (nlsfunc.asm: TRANS_CTY_DATA) ---- */

static const uint8_t g_country_sig[NLSFUNC_SIG_LEN] = {
    0xFFu, 'C', 'O', 'U', 'N', 'T', 'R', 'Y'
};

WASM_EXPORT uint32_t nlsfunc_csys_validate_header(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t info_off;
    if (!buf || len < NLSFUNC_MIN_HEADER_LEN) {
        g_last_error = NLSFUNC_ERR_INVALID_FUNC;
        return 0u;
    }
    for (i = 0u; i < NLSFUNC_SIG_LEN; i++) {
        if (buf[i] != g_country_sig[i]) {
            g_last_error = NLSFUNC_ERR_INVALID_FUNC;
            return 0u;
        }
    }
    /* nlsfunc.asm: add si, LOCATE_INFOTYPE; cmp byte ptr ds:[si], 1 */
    if (buf[NLSFUNC_LOCATE_INFOTYPE] != NLSFUNC_INFO_TYPE_CTY) {
        g_last_error = NLSFUNC_ERR_INVALID_FUNC;
        return 0u;
    }
    info_off = rd_le32(&buf[NLSFUNC_INFO_OFFSET_POS]);
    if (info_off < NLSFUNC_MIN_HEADER_LEN || info_off > len - 2u) {
        g_last_error = NLSFUNC_ERR_INVALID_DATA;
        return 0u;
    }
    g_csys_info_offset = info_off;
    g_csys_entry_count = (uint32_t)rd_le16(&buf[info_off]);
    g_last_error = NLSFUNC_ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t nlsfunc_csys_get_info_offset(void) {
    return g_csys_info_offset;
}

WASM_EXPORT uint32_t nlsfunc_csys_get_entry_count(void) {
    return g_csys_entry_count;
}

/*
 * Walk COUNTRY.SYS Country Entry table for (country_code, codepage).
 * If codepage == 0, pick the first entry matching country_code
 * (matches TRANS_CTY_DATA FOUND_CTY2 in nlsfunc.asm).
 * Returns subfunction directory file offset on match, or 0 on failure.
 */
WASM_EXPORT uint32_t nlsfunc_csys_find_country(
    const uint8_t *buf,
    uint32_t len,
    uint32_t country_code,
    uint32_t codepage
) {
    uint32_t pos;
    uint32_t count;
    uint32_t i;

    if (!nlsfunc_csys_validate_header(buf, len)) {
        return 0u;
    }
    pos = g_csys_info_offset + 2u;
    count = g_csys_entry_count;

    for (i = 0u; i < count; i++) {
        uint32_t entry_size;
        uint32_t stride;
        uint32_t e_cty;
        uint32_t e_cp;
        uint32_t data_off;

        if (pos + 2u > len) {
            break;
        }
        entry_size = (uint32_t)rd_le16(&buf[pos]);
        if (entry_size < 12u) {
            break;
        }
        stride = entry_size + 2u;
        if (stride > len - pos) {
            break;
        }
        e_cty = (uint32_t)rd_le16(&buf[pos + 2u]);
        e_cp  = (uint32_t)rd_le16(&buf[pos + 4u]);
        data_off = rd_le32(&buf[pos + 10u]);

        if (e_cty == country_code && (codepage == 0u || e_cp == codepage)) {
            if (data_off >= len || data_off + 2u > len) {
                g_last_error = NLSFUNC_ERR_INVALID_DATA;
                return 0u;
            }
            g_last_matched_cp = e_cp;
            g_last_matched_data_off = data_off;
            g_last_error = NLSFUNC_ERR_OK;
            return data_off;
        }
        pos += stride;
    }

    g_last_error = NLSFUNC_ERR_INVALID_DATA;
    return 0u;
}

WASM_EXPORT uint32_t nlsfunc_csys_get_matched_cp(void) {
    return g_last_matched_cp;
}

WASM_EXPORT uint32_t nlsfunc_csys_get_matched_data_off(void) {
    return g_last_matched_data_off;
}

/*
 * Return number of subfunction entries at a Country Entry's data_off.
 */
WASM_EXPORT uint32_t nlsfunc_csys_get_subfunc_count(
    const uint8_t *buf,
    uint32_t len,
    uint32_t data_off
) {
    if (!buf || data_off + 2u > len) {
        g_last_error = NLSFUNC_ERR_INVALID_DATA;
        return 0u;
    }
    g_last_error = NLSFUNC_ERR_OK;
    return (uint32_t)rd_le16(&buf[data_off]);
}

/*
 * Walk the subfunction directory at data_off and locate target_id
 * (1=SetCountryInfo, 2=SetUcase, 4=SetUcaseFile, 5=SetFileList,
 *  6=SetCollate, 7=SetDBCS).
 * Returns payload file offset (pointing to 8-byte tag + u16 length + data),
 * or 0 if not found.
 */
WASM_EXPORT uint32_t nlsfunc_csys_find_subfunc(
    const uint8_t *buf,
    uint32_t len,
    uint32_t data_off,
    uint32_t target_id
) {
    uint32_t count;
    uint32_t pos;
    uint32_t i;

    if (!buf || data_off + 2u > len) {
        g_last_error = NLSFUNC_ERR_INVALID_DATA;
        return 0u;
    }
    count = (uint32_t)rd_le16(&buf[data_off]);
    pos = data_off + 2u;

    for (i = 0u; i < count; i++) {
        uint32_t sub_size;
        uint32_t stride;
        uint32_t sub_id;
        uint32_t sub_off;

        if (pos + 2u > len) {
            break;
        }
        sub_size = (uint32_t)rd_le16(&buf[pos]);
        if (sub_size < 6u) {
            break;
        }
        stride = sub_size + 2u;
        if (stride > len - pos) {
            break;
        }
        sub_id = (uint32_t)buf[pos + 2u];
        sub_off = rd_le32(&buf[pos + 4u]);

        if (sub_id == target_id) {
            if (sub_off > len || (len - sub_off) < (NLSFUNC_ID_TAG_LEN + 2u)) {
                g_last_error = NLSFUNC_ERR_INVALID_DATA;
                return 0u;
            }
            g_last_sub_id = sub_id;
            g_last_sub_data_off = sub_off + NLSFUNC_ID_TAG_LEN;
            g_last_sub_len = (uint32_t)rd_le16(&buf[sub_off + NLSFUNC_ID_TAG_LEN]);
            g_last_error = NLSFUNC_ERR_OK;
            return sub_off;
        }
        pos += stride;
    }

    g_last_error = NLSFUNC_ERR_INVALID_FUNC;
    return 0u;
}

WASM_EXPORT uint32_t nlsfunc_csys_get_last_sub_id(void) {
    return g_last_sub_id;
}

WASM_EXPORT uint32_t nlsfunc_csys_get_last_sub_data_off(void) {
    return g_last_sub_data_off;
}

WASM_EXPORT uint32_t nlsfunc_csys_get_last_sub_len(void) {
    return g_last_sub_len;
}

/* ---- Country code metadata lookup ---- */

WASM_EXPORT uint32_t nlsfunc_country_count(void) {
    return (uint32_t)NLS_COUNTRY_COUNT;
}

WASM_EXPORT uint32_t nlsfunc_country_exists(uint32_t country_code) {
    return find_country(country_code) ? 1u : 0u;
}

WASM_EXPORT uint32_t nlsfunc_get_default_cp(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->default_cp : 0u;
}

WASM_EXPORT uint32_t nlsfunc_get_alt_cp(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->alt_cp : 0u;
}

WASM_EXPORT uint32_t nlsfunc_get_date_format(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->date_fmt : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t nlsfunc_get_time_format(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->time_fmt : 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t nlsfunc_get_thousands_sep(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->thousands_sep : 0u;
}

WASM_EXPORT uint32_t nlsfunc_get_decimal_sep(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->decimal_sep : 0u;
}

WASM_EXPORT uint32_t nlsfunc_get_date_sep(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->date_sep : 0u;
}

WASM_EXPORT uint32_t nlsfunc_get_time_sep(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->time_sep : 0u;
}

WASM_EXPORT uint32_t nlsfunc_get_list_sep(uint32_t country_code) {
    const nls_country_rec_t *r = find_country(country_code);
    return r ? (uint32_t)r->list_sep : 0u;
}

/*
 * Fill a DOS INT 21h/6501h Extended Country Info buffer (SetCountryInfo).
 * Layout matches doscntry.inc DOS_country_cdpg_info starting at ccSetCountryInfo.
 * Returns bytes written (41 bytes when max_len >= 41) or 0 on error.
 */
WASM_EXPORT uint32_t nlsfunc_fill_ext_country_info(
    uint32_t country_code,
    uint32_t codepage,
    uint8_t *out,
    uint32_t max_len
) {
    const nls_country_rec_t *r = find_country(country_code);
    uint32_t cp;
    uint32_t i;

    if (!r || !out || max_len < 41u) {
        g_last_error = r ? NLSFUNC_ERR_INVALID_DATA : NLSFUNC_ERR_INVALID_DATA;
        return 0u;
    }
    cp = (codepage == 0u) ? (uint32_t)r->default_cp : codepage;
    zero_bytes(out, 41u);

    out[0] = (uint8_t)NLS_SET_COUNTRY_INFO;
    wr_le16(&out[1], (uint16_t)NLSFUNC_SETCTY_LENG);
    wr_le16(&out[3], (uint16_t)country_code);
    wr_le16(&out[5], (uint16_t)cp);
    wr_le16(&out[7], (uint16_t)r->date_fmt);
    for (i = 0u; i < 5u; i++) {
        out[9u + i] = r->currency[i];
    }
    out[14] = r->thousands_sep;
    out[16] = r->decimal_sep;
    out[18] = r->date_sep;
    out[20] = r->time_sep;
    out[22] = r->currency_fmt;
    out[23] = r->currency_digits;
    out[24] = r->time_fmt;
    /* out[25..28] = ccMono_Ptr (0 in freestanding helper) */
    out[29] = r->list_sep;
    /* out[31..40] = ccReserved_area (10 zero bytes) */

    g_last_error = NLSFUNC_ERR_OK;
    return 41u;
}

/* ---- Active codepage / country state ---- */

WASM_EXPORT uint32_t nlsfunc_validate_country_cp(uint32_t country_code, uint32_t codepage) {
    const nls_country_rec_t *r = find_country(country_code);
    if (!r) {
        return 0u;
    }
    if (codepage == 0u) {
        return 1u;
    }
    if (codepage == (uint32_t)r->default_cp || codepage == (uint32_t)r->alt_cp) {
        return 1u;
    }
    /* CP437 and CP850 are universally accepted fallback SBCS codepages on NT DOS */
    if (r->default_cp < 900u && (codepage == 437u || codepage == 850u)) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t nlsfunc_set_active_codepage(uint32_t country_code, uint32_t codepage) {
    const nls_country_rec_t *r = find_country(country_code);
    if (!r) {
        g_last_error = NLSFUNC_ERR_INVALID_DATA;
        return NLSFUNC_ERR_INVALID_DATA;
    }
    if (codepage == 0u) {
        codepage = (uint32_t)r->default_cp;
    } else if (!nlsfunc_validate_country_cp(country_code, codepage)) {
        g_last_error = NLSFUNC_ERR_INVALID_DATA;
        return NLSFUNC_ERR_INVALID_DATA;
    }
    g_active_country = country_code;
    g_active_codepage = codepage;
    g_last_error = NLSFUNC_ERR_OK;
    return NLSFUNC_ERR_OK;
}

WASM_EXPORT uint32_t nlsfunc_get_active_country(void) {
    return g_active_country;
}

WASM_EXPORT uint32_t nlsfunc_get_active_codepage(void) {
    return g_active_codepage;
}

WASM_EXPORT uint32_t nlsfunc_get_last_error(void) {
    return g_last_error;
}

/*
 * INT 2Fh / 14h dispatch helper matching NLSRES_CODE in nlsfunc.asm.
 * al=0 -> INSTALLED (0xFF)
 * al=1 (CHG_CODEPAGE) / al=3 (SET_CODEPAGE) -> validate & set (country, cp)
 * al=2 (GET_EXT_CTY_INFO) / al=4 (GET_CTY_INFO) -> check country/cp match
 * al >= 0xF8 -> reserved (INVALID_FUNCTION)
 */
WASM_EXPORT uint32_t nlsfunc_int2f_dispatch(
    uint32_t al,
    uint32_t country_code,
    uint32_t codepage
) {
    if (al >= 0xF8u) {
        g_last_error = NLSFUNC_ERR_INVALID_FUNC;
        return NLSFUNC_ERR_INVALID_FUNC;
    }
    if (al == NLSFUNC_FN_INSTALL_CHECK) {
        return g_installed ? NLSFUNC_INSTALLED : 0u;
    }
    if (al == NLSFUNC_FN_CHG_CODEPAGE || al == NLSFUNC_FN_SET_CODEPAGE) {
        return nlsfunc_set_active_codepage(country_code, codepage);
    }
    if (al == NLSFUNC_FN_GET_EXT_CTY || al == NLSFUNC_FN_GET_CTY) {
        uint32_t cc = (country_code == 0u) ? g_active_country : country_code;
        uint32_t cp = (codepage == 0u) ? g_active_codepage : codepage;
        if (!nlsfunc_validate_country_cp(cc, cp)) {
            g_last_error = NLSFUNC_ERR_INVALID_DATA;
            return NLSFUNC_ERR_INVALID_DATA;
        }
        g_last_error = NLSFUNC_ERR_OK;
        return NLSFUNC_ERR_OK;
    }
    g_last_error = NLSFUNC_ERR_INVALID_FUNC;
    return NLSFUNC_ERR_INVALID_FUNC;
}

/* ---- INT 21h / 65h uppercase and collating helpers ---- */

WASM_EXPORT uint32_t nlsfunc_toupper_char(uint8_t ch, uint32_t codepage) {
    uint32_t c = (uint32_t)ch;

    if (c >= (uint32_t)'a' && c <= (uint32_t)'z') {
        return c - 32u;
    }
    if (c < 0x80u) {
        return c;
    }

    if (codepage == 850u || codepage == 858u) {
        switch (c) {
            case 0x81u: return 0x9Au; /* u-umlaut -> U-umlaut */
            case 0x82u: return 0x90u; /* e-acute -> E-acute */
            case 0x83u: return 0xB6u; /* a-circ -> A-circ */
            case 0x84u: return 0x8Eu; /* a-umlaut -> A-umlaut */
            case 0x85u: return 0xB7u; /* a-grave -> A-grave */
            case 0x86u: return 0x8Fu; /* a-ring -> A-ring */
            case 0x87u: return 0x80u; /* c-cedilla -> C-cedilla */
            case 0x88u: return 0xD2u; /* e-circ -> E-circ */
            case 0x89u: return 0xD3u; /* e-umlaut -> E-umlaut */
            case 0x8Au: return 0xD4u; /* e-grave -> E-grave */
            case 0x8Bu: return 0xD8u; /* i-umlaut -> I-umlaut */
            case 0x8Cu: return 0xD7u; /* i-circ -> I-circ */
            case 0x8Du: return 0xDEu; /* i-grave -> I-grave */
            case 0x91u: return 0x92u; /* ae -> AE */
            case 0x93u: return 0xE2u; /* o-circ -> O-circ */
            case 0x94u: return 0x99u; /* o-umlaut -> O-umlaut */
            case 0x95u: return 0xE3u; /* o-grave -> O-grave */
            case 0x96u: return 0xEAu; /* u-circ -> U-circ */
            case 0x97u: return 0xEBu; /* u-grave -> U-grave */
            case 0x98u: return (uint32_t)'Y'; /* y-umlaut -> Y */
            case 0x9Bu: return 0x9Du; /* o-slash -> O-slash */
            case 0xA0u: return 0xB5u; /* a-acute -> A-acute */
            case 0xA1u: return 0xD6u; /* i-acute -> I-acute */
            case 0xA2u: return 0xE0u; /* o-acute -> O-acute */
            case 0xA3u: return 0xE9u; /* u-acute -> U-acute */
            case 0xA4u: return 0xA5u; /* n-tilde -> N-tilde */
            case 0xC6u: return 0xC7u; /* a-tilde -> A-tilde */
            case 0xD0u: return 0xD1u; /* eth -> ETH */
            case 0xE4u: return 0xE5u; /* o-tilde -> O-tilde */
            case 0xE7u: return 0xE8u; /* thorn -> THORN */
            case 0xECu: return 0xEDu; /* y-acute -> Y-acute */
            default:    return c;
        }
    }

    /* Default: CP437 uppercase mapping (INT 21h/65h table) */
    switch (c) {
        case 0x81u: return 0x9Au; /* u-umlaut -> U-umlaut */
        case 0x82u: return 0x90u; /* e-acute -> E-acute */
        case 0x83u: return (uint32_t)'A';
        case 0x84u: return 0x8Eu; /* a-umlaut -> A-umlaut */
        case 0x85u: return (uint32_t)'A';
        case 0x86u: return 0x8Fu; /* a-ring -> A-ring */
        case 0x87u: return 0x80u; /* c-cedilla -> C-cedilla */
        case 0x88u: return (uint32_t)'E';
        case 0x89u: return (uint32_t)'E';
        case 0x8Au: return (uint32_t)'E';
        case 0x8Bu: return (uint32_t)'I';
        case 0x8Cu: return (uint32_t)'I';
        case 0x8Du: return (uint32_t)'I';
        case 0x91u: return 0x92u; /* ae -> AE */
        case 0x93u: return (uint32_t)'O';
        case 0x94u: return 0x99u; /* o-umlaut -> O-umlaut */
        case 0x95u: return (uint32_t)'O';
        case 0x96u: return (uint32_t)'U';
        case 0x97u: return (uint32_t)'U';
        case 0x98u: return (uint32_t)'Y';
        case 0xA0u: return (uint32_t)'A';
        case 0xA1u: return (uint32_t)'I';
        case 0xA2u: return (uint32_t)'O';
        case 0xA3u: return (uint32_t)'U';
        case 0xA4u: return 0xA5u; /* n-tilde -> N-tilde */
        default:    return c;
    }
}

WASM_EXPORT uint32_t nlsfunc_toupper_buffer(uint8_t *buf, uint32_t len, uint32_t codepage) {
    uint32_t i;
    uint32_t cp = (codepage == 0u) ? g_active_codepage : codepage;
    if (!buf) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        buf[i] = (uint8_t)nlsfunc_toupper_char(buf[i], cp);
    }
    return len;
}

/*
 * INT 21h/65h filename uppercase check (SetUcaseFile, ID 4).
 * Converts a buffer in place and returns count of modified bytes.
 */
WASM_EXPORT uint32_t nlsfunc_toupper_filename(uint8_t *buf, uint32_t len, uint32_t codepage) {
    uint32_t i;
    uint32_t changed = 0u;
    uint32_t cp = (codepage == 0u) ? g_active_codepage : codepage;
    if (!buf) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t orig = buf[i];
        uint8_t up = (uint8_t)nlsfunc_toupper_char(orig, cp);
        if (up != orig) {
            buf[i] = up;
            changed++;
        }
    }
    return changed;
}

/*
 * Check if a character is a valid DOS 8.3 filename character (SetFileList, ID 5).
 * Excludes control chars <= 0x20 and DOS terminator set: . " / \ [ ] : | < > + = ; ,
 */
WASM_EXPORT uint32_t nlsfunc_is_valid_filename_char(uint8_t ch) {
    uint32_t c = (uint32_t)ch;
    if (c <= 0x20u || c == 0x7Fu) {
        return 0u;
    }
    switch (c) {
        case '.':
        case '"':
        case '/':
        case '\\':
        case '[':
        case ']':
        case ':':
        case '|':
        case '<':
        case '>':
        case '+':
        case '=':
        case ';':
        case ',':
        case '*':
        case '?':
            return 0u;
        default:
            return 1u;
    }
}

/*
 * Case-insensitive collating comparison using active/specified codepage
 * (SetCollate, ID 6). Returns 0 if equal, 1 if a > b, 2 if a < b.
 */
WASM_EXPORT uint32_t nlsfunc_collate_compare(
    const uint8_t *a,
    const uint8_t *b,
    uint32_t len,
    uint32_t codepage
) {
    uint32_t i;
    uint32_t cp = (codepage == 0u) ? g_active_codepage : codepage;
    if (!a || !b) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint32_t ua = nlsfunc_toupper_char(a[i], cp);
        uint32_t ub = nlsfunc_toupper_char(b[i], cp);
        if (ua < ub) {
            return 2u;
        }
        if (ua > ub) {
            return 1u;
        }
    }
    return 0u;
}
