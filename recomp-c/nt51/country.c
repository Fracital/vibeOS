/*
 * NT 5.1 (Windows XP SP1) COUNTRY.SYS core DBCS lead-byte tables, DOS
 * COUNTRYINFO (34-byte INT 21h/38h) codec and lookup, FCHAR filename
 * terminator checks (subfunction 5), and country/codepage pair validation.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/dev/country/dbcs93x.inc:
 *       jp932_dbcs  (CP932 Shift-JIS):  81h..9Fh, E0h..FCh
 *       ko949_dbcs  (CP949 Wansung):    81h..FEh
 *       ko1361_dbcs (CP1361 Johab):     84h..D3h, D8h..DEh, E0h..F9h
 *       pr936_dbcs  (CP936 GBK):        A1h..FEh
 *       ta938_dbcs  (CP938/950 Big5):   81h..FEh
 *   - base/mvdm/dos/v86/dev/country/mkcntry.inc:
 *       CID_* country IDs (CID_US=1, CID_UK=44, CID_JP=81, CID_KO=82,
 *       CID_PR=86, CID_TA=88, CID_TAI=886, ...).
 *       Date formats: MDY=0, DMY=1, YMD=2.
 *       Time formats: HR12=0, HR24=1.
 *       Currency format flags: CurrAmount=0, AmountCurr=1,
 *         Cur_Amount=2, Amount_Cur=3.
 *       CINFO struc: 38 bytes total (2B country_id + 2B code_page prefix
 *         followed by the 34-byte INT 21h/38h COUNTRYINFO block).
 *   - base/mvdm/dos/v86/dev/country/country.asm:
 *       ctryent table (lines 24-209): 61 distinct country IDs, 128 entries.
 *       CINFO blocks (lines 1397-1960) for major countries.
 *       Note: sp850_info has cp=437 inside its CINFO macro, while ctryent
 *         registers it under (CID_SP=34, 850).
 *       FCHAR table (lines 2027-2032):
 *         db 1, 0, 255                 (include all 0..255)
 *         db 0, 0, 20h                 (exclude 00h..20h)
 *         db 2, 14, '."/\[]:|<>+=;,'   (exclude 14 terminator characters)
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from mkcntry.inc ---- */

#define COUNTRY_INFO_SIZE       34u
#define COUNTRY_IO_BUF_SIZE     64u

#define DATE_MDY                0u
#define DATE_DMY                1u
#define DATE_YMD                2u

#define TIME_HR12               0u
#define TIME_HR24               1u

#define CURR_AMOUNT             0u  /* $100  */
#define AMOUNT_CURR             1u  /* 100$  */
#define CURR_SPACE_AMOUNT       2u  /* $ 100 */
#define AMOUNT_SPACE_CURR       3u  /* 100 $ */

#define FCHAR_RAW_LEN           22u

/* ---- Static I/O scratch buffer for callers without an allocator ---- */

static uint8_t g_io_buf[COUNTRY_IO_BUF_SIZE];

WASM_EXPORT uint32_t country_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t country_get_io_buf_size(void) {
    return COUNTRY_IO_BUF_SIZE;
}

/* ---- Byte helpers (avoid compiler memcpy/memset emission) ---- */

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void write_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ---- 1. DBCS lead-byte range tables from dbcs93x.inc ---- */

typedef struct {
    uint8_t lo;
    uint8_t hi;
} dbcs_range_t;

typedef struct {
    uint16_t cp;
    uint8_t  count;
    dbcs_range_t ranges[3];
} dbcs_table_t;

static const dbcs_table_t g_dbcs_tables[] = {
    /* jp932_dbcs: Shift-JIS (Japan) */
    { 932u,  2u, { { 0x81u, 0x9Fu }, { 0xE0u, 0xFCu }, { 0x00u, 0x00u } } },
    /* pr936_dbcs: GBK (PRC) */
    { 936u,  1u, { { 0xA1u, 0xFEu }, { 0x00u, 0x00u }, { 0x00u, 0x00u } } },
    /* ta938_dbcs: Taiwan (Big5 / CP938) */
    { 938u,  1u, { { 0x81u, 0xFEu }, { 0x00u, 0x00u }, { 0x00u, 0x00u } } },
    /* ko949_dbcs: Wansung (Korea) */
    { 949u,  1u, { { 0x81u, 0xFEu }, { 0x00u, 0x00u }, { 0x00u, 0x00u } } },
    /* ta938_dbcs reused for Windows CP950 per country.asm line 197 */
    { 950u,  1u, { { 0x81u, 0xFEu }, { 0x00u, 0x00u }, { 0x00u, 0x00u } } },
    /* ko1361_dbcs: Johab (Korea) */
    { 1361u, 3u, { { 0x84u, 0xD3u }, { 0xD8u, 0xDEu }, { 0xE0u, 0xF9u } } }
};

#define DBCS_TABLE_COUNT ((uint32_t)(sizeof(g_dbcs_tables) / sizeof(g_dbcs_tables[0])))

static const dbcs_table_t *find_dbcs_table(uint32_t cp) {
    uint32_t i;
    for (i = 0u; i < DBCS_TABLE_COUNT; i++) {
        if ((uint32_t)g_dbcs_tables[i].cp == cp) {
            return &g_dbcs_tables[i];
        }
    }
    return 0;
}

WASM_EXPORT uint32_t dbcs_get_range_count(uint32_t cp) {
    const dbcs_table_t *t = find_dbcs_table(cp);
    return t ? (uint32_t)t->count : 0u;
}

WASM_EXPORT uint32_t dbcs_get_range_lo(uint32_t cp, uint32_t index) {
    const dbcs_table_t *t = find_dbcs_table(cp);
    if (!t || index >= (uint32_t)t->count) {
        return 0u;
    }
    return (uint32_t)t->ranges[index].lo;
}

WASM_EXPORT uint32_t dbcs_get_range_hi(uint32_t cp, uint32_t index) {
    const dbcs_table_t *t = find_dbcs_table(cp);
    if (!t || index >= (uint32_t)t->count) {
        return 0u;
    }
    return (uint32_t)t->ranges[index].hi;
}

WASM_EXPORT uint32_t is_dbcs_lead_byte(uint32_t cp, uint32_t byte) {
    const dbcs_table_t *t = find_dbcs_table(cp);
    uint8_t b = (uint8_t)(byte & 0xFFu);
    uint32_t i;
    if (!t) {
        return 0u;
    }
    for (i = 0u; i < (uint32_t)t->count; i++) {
        if (b >= t->ranges[i].lo && b <= t->ranges[i].hi) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Returns byte length of the character starting with (b0, b1) in code page cp:
 *   0 if b0 == 0 (NUL terminator)
 *   2 if b0 is a DBCS lead byte for cp and b1 != 0
 *   1 otherwise (SBCS or truncated lead byte)
 */
WASM_EXPORT uint32_t dbcs_char_len(uint32_t cp, uint32_t b0, uint32_t b1) {
    uint8_t c0 = (uint8_t)(b0 & 0xFFu);
    uint8_t c1 = (uint8_t)(b1 & 0xFFu);
    if (c0 == 0u) {
        return 0u;
    }
    if (is_dbcs_lead_byte(cp, (uint32_t)c0) && c1 != 0u) {
        return 2u;
    }
    return 1u;
}

/*
 * Writes the raw DBCS range table (lo, hi pairs + 00h, 00h terminator)
 * matching dbcs93x.inc format. Returns bytes written, or 0 if cp is not
 * a DBCS code page or max_len is too small.
 */
WASM_EXPORT uint32_t dbcs_write_table(uint32_t cp, uint32_t out_ptr, uint32_t max_len) {
    const dbcs_table_t *t = find_dbcs_table(cp);
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t needed;
    uint32_t i;
    if (!t || !out) {
        return 0u;
    }
    needed = ((uint32_t)t->count + 1u) * 2u;
    if (max_len < needed) {
        return 0u;
    }
    for (i = 0u; i < (uint32_t)t->count; i++) {
        out[i * 2u]      = t->ranges[i].lo;
        out[i * 2u + 1u] = t->ranges[i].hi;
    }
    out[(uint32_t)t->count * 2u]      = 0u;
    out[(uint32_t)t->count * 2u + 1u] = 0u;
    return needed;
}

/* ---- 2. DOS COUNTRYINFO (34-byte INT 21h/38h block) ---- */

/* Active state in linear memory (never copy structs by value). */
static uint16_t g_date_format;
static uint8_t  g_currency[5];
static uint8_t  g_thousands_sep[2];
static uint8_t  g_decimal_sep[2];
static uint8_t  g_date_sep[2];
static uint8_t  g_time_sep[2];
static uint8_t  g_currency_flags;
static uint8_t  g_currency_digits;
static uint8_t  g_time_format;
static uint32_t g_case_map_ptr;
static uint8_t  g_list_sep[2];
static uint8_t  g_reserved[10];

typedef struct {
    uint16_t country_id;
    uint16_t code_page;
    uint16_t date_format;
    uint8_t  currency[5];
    uint8_t  thousands_sep;
    uint8_t  decimal_sep;
    uint8_t  date_sep;
    uint8_t  time_sep;
    uint8_t  currency_flags;
    uint8_t  currency_digits;
    uint8_t  time_format;
    uint8_t  list_sep;
} country_info_entry_t;

/*
 * Selected real CINFO entries verbatim from country.asm (lines 1397-1955).
 * Non-ASCII currency bytes use exact code page values from country.asm:
 *   UK CP850: 0x9C (pound)
 *   NL CP850: 0x9F (florin)
 *   PL CP852: 0x88 (l-stroke)
 *   RU CP866: 0xE0 (cyrillic r)
 *   GK CP869: 0xA7, 0xEB, 0xF4
 *   IS CP862: 0x99 (153)
 *   AS CP864: 0xA4 (164)
 */
static const country_info_entry_t g_country_infos[] = {
    { 1u,   437u, DATE_MDY, { '$',  0u,   0u,   0u,   0u }, ',',  '.', '/', ':', CURR_AMOUNT,       2u, TIME_HR12, ',' }, /* us437_info */
    { 2u,   850u, DATE_YMD, { '$',  0u,   0u,   0u,   0u }, ' ',  ',', '-', ':', AMOUNT_SPACE_CURR, 2u, TIME_HR24, ';' }, /* ca850_info */
    { 7u,   866u, DATE_DMY, { 0xE0u,'.',  0u,   0u,   0u }, ' ',  '.', '.', ':', AMOUNT_SPACE_CURR, 2u, TIME_HR24, ';' }, /* ru866_info */
    { 30u,  869u, DATE_DMY, { 0xA7u,0xEBu,0xF4u,0u,   0u }, '.',  ',', '/', ':', AMOUNT_CURR,       2u, TIME_HR12, ',' }, /* gk869_info */
    { 31u,  850u, DATE_DMY, { 0x9Fu,0u,   0u,   0u,   0u }, '.',  ',', '-', ':', CURR_SPACE_AMOUNT, 2u, TIME_HR24, ';' }, /* nl850_info */
    { 33u,  850u, DATE_DMY, { 'F',  0u,   0u,   0u,   0u }, ' ',  ',', '/', ':', AMOUNT_SPACE_CURR, 2u, TIME_HR24, ';' }, /* fr850_info */
    { 34u,  850u, DATE_DMY, { 'P',  't',  's',  0u,   0u }, '.',  ',', '/', ':', AMOUNT_SPACE_CURR, 0u, TIME_HR24, ';' }, /* sp850_info */
    { 39u,  850u, DATE_DMY, { 'L',  '.',  0u,   0u,   0u }, '.',  ',', '/', '.', CURR_SPACE_AMOUNT, 0u, TIME_HR24, ';' }, /* it850_info */
    { 41u,  850u, DATE_DMY, { 'S',  'F',  'r',  '.',  0u }, '\'', '.', '.', ':', CURR_SPACE_AMOUNT, 2u, TIME_HR24, ';' }, /* sw850_info */
    { 44u,  850u, DATE_DMY, { 0x9Cu,0u,   0u,   0u,   0u }, ',',  '.', '/', ':', CURR_AMOUNT,       2u, TIME_HR24, ',' }, /* uk850_info */
    { 46u,  850u, DATE_YMD, { 'k',  'r',  0u,   0u,   0u }, ' ',  ',', '-', '.', AMOUNT_SPACE_CURR, 2u, TIME_HR24, ';' }, /* sv850_info */
    { 48u,  852u, DATE_YMD, { 'Z',  0x88u,0u,   0u,   0u }, ' ',  ',', '.', ':', CURR_AMOUNT,       2u, TIME_HR24, ';' }, /* pl852_info */
    { 49u,  850u, DATE_DMY, { 'D',  'M',  0u,   0u,   0u }, '.',  ',', '.', ':', AMOUNT_SPACE_CURR, 2u, TIME_HR24, ';' }, /* gr850_info */
    { 55u,  850u, DATE_DMY, { 'C',  'r',  '$',  0u,   0u }, '.',  ',', '/', ':', CURR_SPACE_AMOUNT, 2u, TIME_HR24, ';' }, /* br850_info */
    { 81u,  932u, DATE_YMD, { '\\', 0u,   0u,   0u,   0u }, ',',  '.', '-', ':', CURR_AMOUNT,       0u, TIME_HR24, ',' }, /* jp932_info */
    { 82u,  949u, DATE_YMD, { '\\', 0u,   0u,   0u,   0u }, ',',  '.', '-', ':', CURR_AMOUNT,       0u, TIME_HR24, ',' }, /* ko949_info */
    { 86u,  936u, DATE_YMD, { '\\', 0u,   0u,   0u,   0u }, ',',  '.', '.', ':', CURR_AMOUNT,       2u, TIME_HR12, ',' }, /* pr936_info */
    { 88u,  938u, DATE_YMD, { 'N',  'T',  '$',  0u,   0u }, ',',  '.', '/', ':', CURR_AMOUNT,       2u, TIME_HR12, ',' }, /* ta938_info */
    { 88u,  950u, DATE_YMD, { 'N',  'T',  '$',  0u,   0u }, ',',  '.', '/', ':', CURR_AMOUNT,       2u, TIME_HR12, ',' }, /* country.asm:197 */
    { 90u,  857u, DATE_DMY, { 'T',  'L',  0u,   0u,   0u }, '.',  ',', '/', ':', CURR_AMOUNT,       2u, TIME_HR24, ';' }, /* tr857_info */
    { 785u, 864u, DATE_DMY, { 0xA4u,0u,   0u,   0u,   0u }, '.',  ',', '/', ':', AMOUNT_SPACE_CURR, 3u, TIME_HR12, ';' }, /* as864_info */
    { 886u, 938u, DATE_YMD, { 'N',  'T',  '$',  0u,   0u }, ',',  '.', '/', ':', CURR_AMOUNT,       2u, TIME_HR12, ',' }, /* tai938_info */
    { 886u, 950u, DATE_YMD, { 'N',  'T',  '$',  0u,   0u }, ',',  '.', '/', ':', CURR_AMOUNT,       2u, TIME_HR12, ',' }, /* country.asm:200 */
    { 972u, 862u, DATE_DMY, { 0x99u,0u,   0u,   0u,   0u }, ',',  '.', '/', ':', CURR_SPACE_AMOUNT, 2u, TIME_HR24, ',' }  /* is862_info */
};

#define COUNTRY_INFO_TABLE_COUNT ((uint32_t)(sizeof(g_country_infos) / sizeof(g_country_infos[0])))

static void load_info_entry(const country_info_entry_t *e) {
    uint32_t i;
    g_date_format = e->date_format;
    for (i = 0u; i < 5u; i++) {
        g_currency[i] = e->currency[i];
    }
    g_thousands_sep[0] = e->thousands_sep;
    g_thousands_sep[1] = 0u;
    g_decimal_sep[0] = e->decimal_sep;
    g_decimal_sep[1] = 0u;
    g_date_sep[0] = e->date_sep;
    g_date_sep[1] = 0u;
    g_time_sep[0] = e->time_sep;
    g_time_sep[1] = 0u;
    g_currency_flags = e->currency_flags;
    g_currency_digits = e->currency_digits;
    g_time_format = e->time_format;
    g_case_map_ptr = 0u;
    g_list_sep[0] = e->list_sep;
    g_list_sep[1] = 0u;
    zero_bytes(g_reserved, 10u);
}

WASM_EXPORT void country_info_reset(void) {
    /* Reset to US CP437 default (us437_info). */
    load_info_entry(&g_country_infos[0]);
}

WASM_EXPORT void country_info_set_date_format(uint32_t fmt) {
    g_date_format = (uint16_t)(fmt & 0xFFFFu);
}

WASM_EXPORT void country_info_set_currency(
    uint32_t b0, uint32_t b1, uint32_t b2, uint32_t b3, uint32_t b4
) {
    g_currency[0] = (uint8_t)(b0 & 0xFFu);
    g_currency[1] = (uint8_t)(b1 & 0xFFu);
    g_currency[2] = (uint8_t)(b2 & 0xFFu);
    g_currency[3] = (uint8_t)(b3 & 0xFFu);
    g_currency[4] = (uint8_t)(b4 & 0xFFu);
}

WASM_EXPORT void country_info_set_thousands_sep(uint32_t ch) {
    g_thousands_sep[0] = (uint8_t)(ch & 0xFFu);
    g_thousands_sep[1] = 0u;
}

WASM_EXPORT void country_info_set_decimal_sep(uint32_t ch) {
    g_decimal_sep[0] = (uint8_t)(ch & 0xFFu);
    g_decimal_sep[1] = 0u;
}

WASM_EXPORT void country_info_set_date_sep(uint32_t ch) {
    g_date_sep[0] = (uint8_t)(ch & 0xFFu);
    g_date_sep[1] = 0u;
}

WASM_EXPORT void country_info_set_time_sep(uint32_t ch) {
    g_time_sep[0] = (uint8_t)(ch & 0xFFu);
    g_time_sep[1] = 0u;
}

WASM_EXPORT void country_info_set_currency_flags(uint32_t flags) {
    g_currency_flags = (uint8_t)(flags & 0xFFu);
}

WASM_EXPORT void country_info_set_currency_digits(uint32_t digits) {
    g_currency_digits = (uint8_t)(digits & 0xFFu);
}

WASM_EXPORT void country_info_set_time_format(uint32_t fmt) {
    g_time_format = (uint8_t)(fmt & 0xFFu);
}

WASM_EXPORT void country_info_set_case_map_ptr(uint32_t ptr) {
    g_case_map_ptr = ptr;
}

WASM_EXPORT void country_info_set_list_sep(uint32_t ch) {
    g_list_sep[0] = (uint8_t)(ch & 0xFFu);
    g_list_sep[1] = 0u;
}

WASM_EXPORT uint32_t country_info_get_date_format(void) {
    return (uint32_t)g_date_format;
}

WASM_EXPORT uint32_t country_info_get_currency_byte(uint32_t index) {
    if (index >= 5u) {
        return 0u;
    }
    return (uint32_t)g_currency[index];
}

WASM_EXPORT uint32_t country_info_get_thousands_sep(void) {
    return (uint32_t)g_thousands_sep[0];
}

WASM_EXPORT uint32_t country_info_get_decimal_sep(void) {
    return (uint32_t)g_decimal_sep[0];
}

WASM_EXPORT uint32_t country_info_get_date_sep(void) {
    return (uint32_t)g_date_sep[0];
}

WASM_EXPORT uint32_t country_info_get_time_sep(void) {
    return (uint32_t)g_time_sep[0];
}

WASM_EXPORT uint32_t country_info_get_currency_flags(void) {
    return (uint32_t)g_currency_flags;
}

WASM_EXPORT uint32_t country_info_get_currency_digits(void) {
    return (uint32_t)g_currency_digits;
}

WASM_EXPORT uint32_t country_info_get_time_format(void) {
    return (uint32_t)g_time_format;
}

WASM_EXPORT uint32_t country_info_get_case_map_ptr(void) {
    return g_case_map_ptr;
}

WASM_EXPORT uint32_t country_info_get_list_sep(void) {
    return (uint32_t)g_list_sep[0];
}

/*
 * Encodes active COUNTRYINFO into the 34-byte DOS INT 21h/38h layout:
 *   0..1   date format (LE u16)
 *   2..6   currency symbol (5 bytes ASCIZ)
 *   7..8   thousands separator (2 bytes ASCIZ)
 *   9..10  decimal separator (2 bytes ASCIZ)
 *   11..12 date separator (2 bytes ASCIZ)
 *   13..14 time separator (2 bytes ASCIZ)
 *   15     currency format flags
 *   16     digits in currency
 *   17     time format (0=12h, 1=24h)
 *   18..21 case map routine far pointer (LE u32)
 *   22..23 data list separator (2 bytes ASCIZ)
 *   24..33 reserved (10 bytes)
 */
WASM_EXPORT uint32_t country_info_encode(uint32_t out_ptr, uint32_t out_len) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (!out || out_len < COUNTRY_INFO_SIZE) {
        return 0u;
    }
    write_le16(out + 0u, g_date_format);
    copy_bytes(out + 2u, g_currency, 5u);
    copy_bytes(out + 7u, g_thousands_sep, 2u);
    copy_bytes(out + 9u, g_decimal_sep, 2u);
    copy_bytes(out + 11u, g_date_sep, 2u);
    copy_bytes(out + 13u, g_time_sep, 2u);
    out[15] = g_currency_flags;
    out[16] = g_currency_digits;
    out[17] = g_time_format;
    write_le32(out + 18u, g_case_map_ptr);
    copy_bytes(out + 22u, g_list_sep, 2u);
    copy_bytes(out + 24u, g_reserved, 10u);
    return COUNTRY_INFO_SIZE;
}

WASM_EXPORT uint32_t country_info_decode(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in = (const uint8_t *)(uintptr_t)in_ptr;
    if (!in || in_len < COUNTRY_INFO_SIZE) {
        return 0u;
    }
    g_date_format = read_le16(in + 0u);
    copy_bytes(g_currency, in + 2u, 5u);
    copy_bytes(g_thousands_sep, in + 7u, 2u);
    copy_bytes(g_decimal_sep, in + 9u, 2u);
    copy_bytes(g_date_sep, in + 11u, 2u);
    copy_bytes(g_time_sep, in + 13u, 2u);
    g_currency_flags = in[15];
    g_currency_digits = in[16];
    g_time_format = in[17];
    g_case_map_ptr = read_le32(in + 18u);
    copy_bytes(g_list_sep, in + 22u, 2u);
    copy_bytes(g_reserved, in + 24u, 10u);
    return 1u;
}

WASM_EXPORT uint32_t country_info_lookup(
    uint32_t country_id, uint32_t code_page, uint32_t out_ptr, uint32_t out_len
) {
    uint32_t i;
    const country_info_entry_t *fallback = 0;
    for (i = 0u; i < COUNTRY_INFO_TABLE_COUNT; i++) {
        if ((uint32_t)g_country_infos[i].country_id == country_id) {
            if (code_page == 0u || (uint32_t)g_country_infos[i].code_page == code_page) {
                load_info_entry(&g_country_infos[i]);
                return country_info_encode(out_ptr, out_len);
            }
            if (!fallback) {
                fallback = &g_country_infos[i];
            }
        }
    }
    if (fallback && code_page == 0u) {
        load_info_entry(fallback);
        return country_info_encode(out_ptr, out_len);
    }
    return 0u;
}

/* ---- 3. NLS filename terminator table check (FCHAR, subfunc 5) ---- */

/* Exact bytes from country.asm lines 2029-2031 (fclbegin..fclend). */
static const uint8_t g_fchar_raw[FCHAR_RAW_LEN] = {
    1u, 0u, 255u,                           /* include 0..255 */
    0u, 0u, 0x20u,                          /* exclude 00h..20h */
    2u, 14u,                                /* exclude 14 chars */
    '.', '"', '/', '\\', '[', ']', ':',
    '|', '<', '>', '+', '=', ';', ','
};

WASM_EXPORT uint32_t is_filename_terminator(uint32_t ch) {
    uint8_t c = (uint8_t)(ch & 0xFFu);
    uint32_t i;
    if (c <= 0x20u) {
        return 1u;
    }
    for (i = 8u; i < FCHAR_RAW_LEN; i++) {
        if (c == g_fchar_raw[i]) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t is_valid_filename_char(uint32_t ch) {
    return is_filename_terminator(ch) ? 0u : 1u;
}

WASM_EXPORT uint32_t is_valid_filename_str(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;
    if (!s || len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (is_filename_terminator((uint32_t)s[i])) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t fchar_write_table(uint32_t out_ptr, uint32_t max_len) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (!out || max_len < FCHAR_RAW_LEN) {
        return 0u;
    }
    copy_bytes(out, g_fchar_raw, FCHAR_RAW_LEN);
    return FCHAR_RAW_LEN;
}

/* ---- 4. Codepage pair validator (all 61 countries from country.asm) ---- */

typedef struct {
    uint16_t country_id;
    uint8_t  cp_count;
    uint16_t cps[6];
} country_cp_entry_t;

static const country_cp_entry_t g_country_cps[] = {
    { 1u,   2u, { 437u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_US  */
    { 2u,   2u, { 850u, 863u, 0u,   0u,   0u,   0u   } }, /* CID_CA  */
    { 3u,   2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_LA  */
    { 4u,   2u, { 850u, 863u, 0u,   0u,   0u,   0u   } }, /* CID_CAE */
    { 7u,   5u, { 866u, 437u, 850u, 855u, 852u, 0u   } }, /* CID_RU  */
    { 27u,  2u, { 437u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_ZA  */
    { 30u,  3u, { 869u, 737u, 850u, 0u,   0u,   0u   } }, /* CID_GK  */
    { 31u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_NL  */
    { 32u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_BE  */
    { 33u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_FR  */
    { 34u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_SP  */
    { 35u,  2u, { 855u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_BG  */
    { 36u,  2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_HU  */
    { 38u,  3u, { 852u, 850u, 855u, 0u,   0u,   0u   } }, /* CID_YU/YC */
    { 39u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_IT  */
    { 40u,  2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_RO  */
    { 41u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_SW  */
    { 43u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_AT  */
    { 44u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_UK  */
    { 45u,  2u, { 850u, 865u, 0u,   0u,   0u,   0u   } }, /* CID_DK  */
    { 46u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_SV  */
    { 47u,  2u, { 850u, 865u, 0u,   0u,   0u,   0u   } }, /* CID_NO  */
    { 48u,  2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_PL  */
    { 49u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_GR  */
    { 52u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_MX  */
    { 54u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_AR  */
    { 55u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_BR  */
    { 56u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_CL  */
    { 57u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_CO  */
    { 58u,  2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_VE  */
    { 60u,  1u, { 437u, 0u,   0u,   0u,   0u,   0u   } }, /* CID_MY  */
    { 61u,  2u, { 437u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_AU/AFE */
    { 64u,  2u, { 437u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_NZ  */
    { 65u,  1u, { 437u, 0u,   0u,   0u,   0u,   0u   } }, /* CID_SG  */
    { 81u,  2u, { 437u, 932u, 0u,   0u,   0u,   0u   } }, /* CID_JP  */
    { 82u,  3u, { 949u, 437u, 1361u,0u,   0u,   0u   } }, /* CID_KO  */
    { 86u,  2u, { 936u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_PR  */
    { 88u,  3u, { 950u, 437u, 938u, 0u,   0u,   0u   } }, /* CID_TA  */
    { 90u,  2u, { 857u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_TR  */
    { 91u,  1u, { 437u, 0u,   0u,   0u,   0u,   0u   } }, /* CID_IN  */
    { 351u, 2u, { 850u, 860u, 0u,   0u,   0u,   0u   } }, /* CID_PO  */
    { 353u, 2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_IE  */
    { 354u, 2u, { 850u, 861u, 0u,   0u,   0u,   0u   } }, /* CID_IC  */
    { 355u, 2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_AL  */
    { 358u, 2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_FI  */
    { 359u, 2u, { 855u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_BGI */
    { 381u, 2u, { 855u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_SM  */
    { 384u, 2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_CRO */
    { 386u, 2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_SLN */
    { 387u, 2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_BH  */
    { 389u, 2u, { 855u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_MAC */
    { 420u, 2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_CS  */
    { 421u, 2u, { 852u, 850u, 0u,   0u,   0u,   0u   } }, /* CID_SL  */
    { 593u, 2u, { 850u, 437u, 0u,   0u,   0u,   0u   } }, /* CID_EC  */
    { 711u, 6u, { 437u, 737u, 850u, 852u, 855u, 857u } }, /* CID_ISO */
    { 785u, 2u, { 850u, 864u, 0u,   0u,   0u,   0u   } }, /* CID_AS  */
    { 852u, 1u, { 437u, 0u,   0u,   0u,   0u,   0u   } }, /* CID_HK  */
    { 886u, 3u, { 950u, 437u, 938u, 0u,   0u,   0u   } }, /* CID_TAI */
    { 972u, 2u, { 850u, 862u, 0u,   0u,   0u,   0u   } }  /* CID_IS  */
};

#define COUNTRY_CP_COUNT ((uint32_t)(sizeof(g_country_cps) / sizeof(g_country_cps[0])))

static const country_cp_entry_t *find_country_cp(uint32_t country_id) {
    uint32_t i;
    for (i = 0u; i < COUNTRY_CP_COUNT; i++) {
        if ((uint32_t)g_country_cps[i].country_id == country_id) {
            return &g_country_cps[i];
        }
    }
    return 0;
}

WASM_EXPORT uint32_t country_get_count(void) {
    return COUNTRY_CP_COUNT;
}

WASM_EXPORT uint32_t country_get_cp_count(uint32_t country_id) {
    const country_cp_entry_t *e = find_country_cp(country_id);
    return e ? (uint32_t)e->cp_count : 0u;
}

WASM_EXPORT uint32_t country_get_primary_cp(uint32_t country_id) {
    const country_cp_entry_t *e = find_country_cp(country_id);
    return (e && e->cp_count >= 1u) ? (uint32_t)e->cps[0] : 0u;
}

WASM_EXPORT uint32_t country_get_secondary_cp(uint32_t country_id) {
    const country_cp_entry_t *e = find_country_cp(country_id);
    return (e && e->cp_count >= 2u) ? (uint32_t)e->cps[1] : 0u;
}

WASM_EXPORT uint32_t country_get_cp_at(uint32_t country_id, uint32_t index) {
    const country_cp_entry_t *e = find_country_cp(country_id);
    if (!e || index >= (uint32_t)e->cp_count) {
        return 0u;
    }
    return (uint32_t)e->cps[index];
}

WASM_EXPORT uint32_t country_validate_cp(uint32_t country_id, uint32_t code_page) {
    const country_cp_entry_t *e = find_country_cp(country_id);
    uint32_t i;
    if (!e) {
        return 0u;
    }
    for (i = 0u; i < (uint32_t)e->cp_count; i++) {
        if ((uint32_t)e->cps[i] == code_page) {
            return 1u;
        }
    }
    return 0u;
}
