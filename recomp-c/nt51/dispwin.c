/*
 * NT 5.1 (Windows XP SP1) DISPLAY.SYS core CPI font header parser,
 * codepage prepare/select state machine, IOCTL helpers, and INT 2Fh/ADh
 * multiplex dispatcher ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/dev/disp_win/disp_win.inc:
 *       MAX_ROW (25), MAX_COL (80), MaxCmd (24), MAJOR_VER (1), MINOR_VER (0),
 *       CP_JP (932), CP_KO (949), CP_US (437),
 *       REQ_HEADER, fNEXTLINK (-1), fCHARDEVICE (0x8000), fOPENCLOSE (0x0040),
 *       fDONE (0x0100), fERROR (0x8000), fWRITE_E (0x000A), fREAD_E (0x000B),
 *       fUNKNOWN_E (0x0003).
 *   - base/mvdm/dos/v86/dev/disp_win/disp_win.asm:
 *       Dispatch table commands 0..24, Int2f_dispatch bilingual functions
 *       (AH=4Fh: get_ver, get_cp, regist_video, strip_video), active_cp,
 *       default_cp, display_mode, window_mode, video_flag.
 *   - base/mvdm/softpc.new/host/inc/nt_fulsc.h:
 *       CPI_SIGNATURE_LENGTH (8), CPI_SIGNATURE_DOS ("\xFFFONT   "),
 *       CPI_SIGNATURE_NT ("\xFFFONT.NT"), CPIFILEHEADER (23 bytes),
 *       CPICODEPAGEHEADER (2 bytes), CPICODEPAGEENTRY (28 bytes),
 *       CPIFONTHEADER (6 bytes), CPIFONTDATA (6 bytes).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from disp_win.inc ---- */

#define DW_MAX_ROW        25u
#define DW_MAX_COL        80u
#define DW_MAJOR_VER      1u
#define DW_MINOR_VER      0u

#define DW_CP_US          437u
#define DW_CP_JP          932u
#define DW_CP_KO          949u

#define DW_fCHARDEVICE    0x8000u
#define DW_fOPENCLOSE     0x0040u
#define DW_fDONE          0x0100u
#define DW_fERROR         0x8000u
#define DW_fWRITE_E       0x000Au
#define DW_fREAD_E        0x000Bu
#define DW_fUNKNOWN_E     0x0003u

/* ---- Constants and sizes from nt_fulsc.h ---- */

#define CPI_SIG_LEN       8u
#define CPI_FILE_HDR_SIZE 23u  /* CPIFILEHEADER */
#define CPI_CP_HDR_SIZE   2u   /* CPICODEPAGEHEADER */
#define CPI_ENTRY_SIZE    28u  /* CPICODEPAGEENTRY */
#define CPI_FONT_HDR_SIZE 6u   /* CPIFONTHEADER */
#define CPI_FONT_DATA_SZ  6u   /* CPIFONTDATA / ScreenFontHeader */

#define CPI_DEV_DISPLAY   1u
#define CPI_DEV_PRINTER   2u

#define CPI_TYPE_DOS      0u   /* "\xFFFONT   " (absolute font offset) */
#define CPI_TYPE_NT       1u   /* "\xFFFONT.NT" (relative font offset) */

/* ---- Generic IOCTL minor codes (DOS 3.3+ CON/DISPLAY.SYS) ---- */

#define IOCTL_CP_SELECT         0x4Au
#define IOCTL_CP_START_PREPARE  0x4Cu
#define IOCTL_CP_END_PREPARE    0x4Du
#define IOCTL_CP_QUERY_SELECT   0x6Au
#define IOCTL_CP_QUERY_PREPARE  0x6Bu

/* ---- INT 2Fh / AH=ADh DISPLAY.SYS multiplex subfunctions ---- */

#define MUX_AD_INSTALL_CHECK    0x00u
#define MUX_AD_SELECT_CP        0x01u
#define MUX_AD_QUERY_SELECT_CP  0x02u
#define MUX_AD_QUERY_PREP_LIST  0x03u

/* ---- Return / error codes ---- */

#define DW_OK                   0u
#define DW_ERR_BAD_SIG          1u
#define DW_ERR_TRUNCATED        2u
#define DW_ERR_BAD_SIZE         3u
#define DW_ERR_BAD_PARAM        4u
#define DW_ERR_NOT_FOUND        5u
#define DW_ERR_FULL             6u
#define DW_ERR_NOT_PREPARED     7u
#define DW_ERR_UNSUPPORTED      8u

#define DW_MAX_PREP_SLOTS       8u
#define DW_NO_CP                0xFFFFu
#define DW_WORK_BUF_SIZE        1024u

/* ---- Little-endian serialization helpers (no unaligned UB, no libc) ---- */

static uint16_t rd_le16(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static uint32_t rd_le32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void wr_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void wr_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; ++i) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; ++i) {
        dst[i] = src[i];
    }
}

/* ---- Signatures from nt_fulsc.h ---- */

static const uint8_t g_sig_dos[CPI_SIG_LEN] = {
    0xFFu, 'F', 'O', 'N', 'T', ' ', ' ', ' '
};

static const uint8_t g_sig_nt[CPI_SIG_LEN] = {
    0xFFu, 'F', 'O', 'N', 'T', '.', 'N', 'T'
};

static uint32_t match_sig(const uint8_t *p, const uint8_t *sig) {
    uint32_t i;
    for (i = 0u; i < CPI_SIG_LEN; ++i) {
        if (p[i] != sig[i]) {
            return 0u;
        }
    }
    return 1u;
}

/* ---- Static driver state (no heap, no large stack frames) ---- */

static uint8_t  g_work_buf[DW_WORK_BUF_SIZE];

static uint32_t g_hw_cp = DW_CP_US;
static uint32_t g_active_cp = DW_CP_US;
static uint32_t g_prep_cps[DW_MAX_PREP_SLOTS];
static uint32_t g_prep_count = 0u;
static uint32_t g_preparing = 0u;
static uint32_t g_video_flag = 1u;
static uint32_t g_display_mode = 3u;

/* Decoded CPIFileHeader fields */
static uint32_t g_cpi_is_nt = 0u;
static uint32_t g_cpi_pnum = 0u;
static uint32_t g_cpi_ptyp = 0u;
static uint32_t g_cpi_fih_offset = 0u;

/* Decoded CPICodePageEntry fields */
static uint32_t g_ent_length = 0u;
static uint32_t g_ent_next_off = 0u;
static uint32_t g_ent_dev_type = 0u;
static uint8_t  g_ent_dev_name[8];
static uint32_t g_ent_codepage = 0u;
static uint32_t g_ent_cpih_offset = 0u;

/* Decoded CPIFONTDATA / ScreenFontHeader fields */
static uint32_t g_font_height = 0u;
static uint32_t g_font_width = 0u;
static uint32_t g_font_yaspect = 0u;
static uint32_t g_font_xaspect = 0u;
static uint32_t g_font_num_chars = 0u;

/* Multiplex dispatcher return registers (AX, BX, CX, DX) */
static uint32_t g_mux_ax = 0u;
static uint32_t g_mux_bx = 0u;
static uint32_t g_mux_cx = 0u;
static uint32_t g_mux_dx = 0u;

/* ---- Buffer access for JS/WASM host ---- */

WASM_EXPORT uint8_t *dispwin_buf_ptr(void) {
    return g_work_buf;
}

WASM_EXPORT uint32_t dispwin_buf_size(void) {
    return DW_WORK_BUF_SIZE;
}

/* ---- Reset / init ---- */

WASM_EXPORT void dispwin_reset(uint32_t hw_cp) {
    uint32_t i;
    g_hw_cp = (hw_cp == 0u) ? DW_CP_US : (hw_cp & 0xFFFFu);
    g_active_cp = g_hw_cp;
    g_prep_count = 0u;
    g_preparing = 0u;
    g_video_flag = 1u;
    g_display_mode = 3u;
    for (i = 0u; i < DW_MAX_PREP_SLOTS; ++i) {
        g_prep_cps[i] = 0u;
    }
    g_cpi_is_nt = 0u;
    g_cpi_pnum = 0u;
    g_cpi_ptyp = 0u;
    g_cpi_fih_offset = 0u;
    g_ent_length = 0u;
    g_ent_next_off = 0u;
    g_ent_dev_type = 0u;
    zero_bytes(g_ent_dev_name, 8u);
    g_ent_codepage = 0u;
    g_ent_cpih_offset = 0u;
    g_font_height = 0u;
    g_font_width = 0u;
    g_font_yaspect = 0u;
    g_font_xaspect = 0u;
    g_font_num_chars = 0u;
    g_mux_ax = 0u;
    g_mux_bx = 0u;
    g_mux_cx = 0u;
    g_mux_dx = 0u;
}

/* ---- CPIFILEHEADER (23 bytes) encode/decode/validate ---- */

WASM_EXPORT uint32_t dispwin_cpi_validate_header(const uint8_t *buf, uint32_t len) {
    if (buf == (const uint8_t *)0 || len < CPI_FILE_HDR_SIZE) {
        return DW_ERR_TRUNCATED;
    }
    if (!match_sig(buf, g_sig_dos) && !match_sig(buf, g_sig_nt)) {
        return DW_ERR_BAD_SIG;
    }
    return DW_OK;
}

WASM_EXPORT uint32_t dispwin_cpi_decode_header(const uint8_t *buf, uint32_t len) {
    uint32_t rc = dispwin_cpi_validate_header(buf, len);
    if (rc != DW_OK) {
        return rc;
    }
    g_cpi_is_nt = match_sig(buf, g_sig_nt);
    g_cpi_pnum = (uint32_t)rd_le16(buf + 16u);
    g_cpi_ptyp = (uint32_t)buf[18u];
    g_cpi_fih_offset = rd_le32(buf + 19u);
    return DW_OK;
}

WASM_EXPORT uint32_t dispwin_cpi_encode_header(
    uint8_t *buf,
    uint32_t buf_len,
    uint32_t is_nt,
    uint32_t pnum,
    uint32_t ptyp,
    uint32_t fih_offset
) {
    if (buf == (uint8_t *)0 || buf_len < CPI_FILE_HDR_SIZE) {
        return 0u;
    }
    zero_bytes(buf, CPI_FILE_HDR_SIZE);
    copy_bytes(buf, is_nt ? g_sig_nt : g_sig_dos, CPI_SIG_LEN);
    wr_le16(buf + 16u, pnum);
    buf[18u] = (uint8_t)(ptyp & 0xFFu);
    wr_le32(buf + 19u, fih_offset);
    return CPI_FILE_HDR_SIZE;
}

WASM_EXPORT uint32_t dispwin_cpi_hdr_is_nt(void)      { return g_cpi_is_nt; }
WASM_EXPORT uint32_t dispwin_cpi_hdr_pnum(void)       { return g_cpi_pnum; }
WASM_EXPORT uint32_t dispwin_cpi_hdr_ptyp(void)       { return g_cpi_ptyp; }
WASM_EXPORT uint32_t dispwin_cpi_hdr_fih_offset(void) { return g_cpi_fih_offset; }

/* ---- CPICODEPAGEENTRY (28 bytes) encode/decode/validate ---- */

WASM_EXPORT uint32_t dispwin_cpi_decode_entry(const uint8_t *buf, uint32_t len) {
    uint32_t hdr_len;
    if (buf == (const uint8_t *)0 || len < CPI_ENTRY_SIZE) {
        return DW_ERR_TRUNCATED;
    }
    hdr_len = (uint32_t)rd_le16(buf);
    if (hdr_len != CPI_ENTRY_SIZE) {
        return DW_ERR_BAD_SIZE;
    }
    g_ent_length = hdr_len;
    g_ent_next_off = rd_le32(buf + 2u);
    g_ent_dev_type = (uint32_t)rd_le16(buf + 6u);
    copy_bytes(g_ent_dev_name, buf + 8u, 8u);
    g_ent_codepage = (uint32_t)rd_le16(buf + 16u);
    g_ent_cpih_offset = rd_le32(buf + 24u);
    return DW_OK;
}

WASM_EXPORT uint32_t dispwin_cpi_encode_entry(
    uint8_t *buf,
    uint32_t buf_len,
    uint32_t next_off,
    uint32_t dev_type,
    const uint8_t *dev_name,
    uint32_t codepage,
    uint32_t cpih_offset
) {
    uint32_t i;
    if (buf == (uint8_t *)0 || buf_len < CPI_ENTRY_SIZE) {
        return 0u;
    }
    zero_bytes(buf, CPI_ENTRY_SIZE);
    wr_le16(buf, CPI_ENTRY_SIZE);
    wr_le32(buf + 2u, next_off);
    wr_le16(buf + 6u, dev_type);
    if (dev_name != (const uint8_t *)0) {
        for (i = 0u; i < 8u; ++i) {
            buf[8u + i] = dev_name[i];
        }
    } else {
        for (i = 0u; i < 8u; ++i) {
            buf[8u + i] = (uint8_t)' ';
        }
    }
    wr_le16(buf + 16u, codepage);
    wr_le32(buf + 24u, cpih_offset);
    return CPI_ENTRY_SIZE;
}

WASM_EXPORT uint32_t dispwin_cpi_entry_length(void)      { return g_ent_length; }
WASM_EXPORT uint32_t dispwin_cpi_entry_next_off(void)    { return g_ent_next_off; }
WASM_EXPORT uint32_t dispwin_cpi_entry_dev_type(void)    { return g_ent_dev_type; }
WASM_EXPORT uint32_t dispwin_cpi_entry_codepage(void)    { return g_ent_codepage; }
WASM_EXPORT uint32_t dispwin_cpi_entry_cpih_offset(void) { return g_ent_cpih_offset; }

WASM_EXPORT uint32_t dispwin_cpi_entry_dev_name_byte(uint32_t idx) {
    if (idx >= 8u) {
        return 0u;
    }
    return (uint32_t)g_ent_dev_name[idx];
}

/* ---- ScreenFontHeader / CPIFONTDATA (6 bytes) decoder and bitmap size ---- */

WASM_EXPORT uint32_t dispwin_font_decode_header(const uint8_t *buf, uint32_t len) {
    if (buf == (const uint8_t *)0 || len < CPI_FONT_DATA_SZ) {
        return DW_ERR_TRUNCATED;
    }
    g_font_height = (uint32_t)buf[0u];
    g_font_width = (uint32_t)buf[1u];
    g_font_yaspect = (uint32_t)buf[2u];
    g_font_xaspect = (uint32_t)buf[3u];
    g_font_num_chars = (uint32_t)rd_le16(buf + 4u);
    return DW_OK;
}

WASM_EXPORT uint32_t dispwin_font_height(void)    { return g_font_height; }
WASM_EXPORT uint32_t dispwin_font_width(void)     { return g_font_width; }
WASM_EXPORT uint32_t dispwin_font_yaspect(void)   { return g_font_yaspect; }
WASM_EXPORT uint32_t dispwin_font_xaspect(void)   { return g_font_xaspect; }
WASM_EXPORT uint32_t dispwin_font_num_chars(void) { return g_font_num_chars; }

/* Bitmap bytes = num_chars * height * ceil(width / 8) */
WASM_EXPORT uint32_t dispwin_font_bitmap_size(
    uint32_t height,
    uint32_t width,
    uint32_t num_chars
) {
    uint32_t row_bytes = (width + 7u) >> 3;
    return num_chars * height * row_bytes;
}

/* ---- Prepared / Selected codepage slot table ---- */

static uint32_t is_cp_prepared(uint32_t cp) {
    uint32_t i;
    if (cp == g_hw_cp) {
        return 1u;
    }
    for (i = 0u; i < g_prep_count; ++i) {
        if (g_prep_cps[i] == cp) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t dispwin_cp_get_hardware(void) {
    return g_hw_cp;
}

WASM_EXPORT uint32_t dispwin_cp_get_selected(void) {
    return g_active_cp;
}

WASM_EXPORT uint32_t dispwin_cp_get_prepared_count(void) {
    return g_prep_count;
}

WASM_EXPORT uint32_t dispwin_cp_get_prepared_slot(uint32_t slot) {
    if (slot >= g_prep_count) {
        return 0u;
    }
    return g_prep_cps[slot];
}

/* IOCTL 0x4C: prepare codepage into first free slot (or keep if already present). */
WASM_EXPORT uint32_t dispwin_cp_prepare(uint32_t cp) {
    uint32_t i;
    cp &= 0xFFFFu;
    if (cp == 0u || cp == DW_NO_CP) {
        return DW_ERR_BAD_PARAM;
    }
    if (cp == g_hw_cp) {
        return DW_OK;
    }
    for (i = 0u; i < g_prep_count; ++i) {
        if (g_prep_cps[i] == cp) {
            return DW_OK;
        }
    }
    if (g_prep_count >= DW_MAX_PREP_SLOTS) {
        return DW_ERR_FULL;
    }
    g_prep_cps[g_prep_count] = cp;
    g_prep_count += 1u;
    return DW_OK;
}

/* Deselect / remove a prepared codepage (falls back to hardware cp if active). */
WASM_EXPORT uint32_t dispwin_cp_deselect(uint32_t cp) {
    uint32_t i;
    uint32_t j;
    cp &= 0xFFFFu;
    if (cp == g_hw_cp) {
        g_active_cp = g_hw_cp;
        return DW_OK;
    }
    for (i = 0u; i < g_prep_count; ++i) {
        if (g_prep_cps[i] == cp) {
            for (j = i; j + 1u < g_prep_count; ++j) {
                g_prep_cps[j] = g_prep_cps[j + 1u];
            }
            g_prep_count -= 1u;
            g_prep_cps[g_prep_count] = 0u;
            if (g_active_cp == cp) {
                g_active_cp = g_hw_cp;
            }
            return DW_OK;
        }
    }
    return DW_ERR_NOT_FOUND;
}

/* IOCTL 0x4A: select codepage (must be hardware cp or prepared). */
WASM_EXPORT uint32_t dispwin_cp_select(uint32_t cp) {
    cp &= 0xFFFFu;
    if (!is_cp_prepared(cp)) {
        return DW_ERR_NOT_PREPARED;
    }
    g_active_cp = cp;
    return DW_OK;
}

/* IOCTL 0x6B format: [u16 len][u16 hw_count=1][u16 hw_cp][u16 prep_count][u16 prep...] */
WASM_EXPORT uint32_t dispwin_cp_query_prepared_buf(uint8_t *buf, uint32_t buf_len) {
    uint32_t needed = 8u + (g_prep_count * 2u);
    uint32_t i;
    if (buf == (uint8_t *)0 || buf_len < needed) {
        return 0u;
    }
    wr_le16(buf + 0u, needed - 2u);
    wr_le16(buf + 2u, 1u);
    wr_le16(buf + 4u, g_hw_cp);
    wr_le16(buf + 6u, g_prep_count);
    for (i = 0u; i < g_prep_count; ++i) {
        wr_le16(buf + 8u + (i * 2u), g_prep_cps[i]);
    }
    return needed;
}

/* Generic IOCTL dispatcher for category 0x03 (Display) minor codes 0x4A/0x4C/0x4D/0x6A/0x6B. */
WASM_EXPORT uint32_t dispwin_ioctl(
    uint32_t minor,
    uint32_t arg,
    uint8_t *buf,
    uint32_t buf_len
) {
    switch (minor & 0xFFu) {
    case IOCTL_CP_SELECT:
        if (buf != (uint8_t *)0 && buf_len >= 4u) {
            return dispwin_cp_select((uint32_t)rd_le16(buf + 2u));
        }
        return dispwin_cp_select(arg);

    case IOCTL_CP_START_PREPARE:
        g_preparing = 1u;
        if (arg != 0u) {
            return dispwin_cp_prepare(arg);
        }
        return DW_OK;

    case IOCTL_CP_END_PREPARE:
        g_preparing = 0u;
        return DW_OK;

    case IOCTL_CP_QUERY_SELECT:
        if (buf == (uint8_t *)0 || buf_len < 4u) {
            return DW_ERR_TRUNCATED;
        }
        wr_le16(buf + 0u, 2u);
        wr_le16(buf + 2u, g_active_cp);
        return DW_OK;

    case IOCTL_CP_QUERY_PREPARE:
        if (dispwin_cp_query_prepared_buf(buf, buf_len) == 0u) {
            return DW_ERR_TRUNCATED;
        }
        return DW_OK;

    default:
        return DW_ERR_UNSUPPORTED;
    }
}

WASM_EXPORT uint32_t dispwin_is_preparing(void) {
    return g_preparing;
}

/* ---- INT 2Fh / AH=ADh DISPLAY.SYS multiplex dispatcher ----
 *   AD00h: Install check -> AX=0xADFF, BX=(MAJOR_VER<<8)|MINOR_VER
 *   AD01h: Select codepage (BX=cp) -> AX=0 on success, AX=1 on error
 *   AD02h: Query selected codepage -> AX=0, BX=active_cp (0xFFFF if none)
 *   AD03h: Query prepared list -> AX=0, CX=total_count (hw+prep),
 *          writes [u16 hw_cp, u16 prep...] into buf if provided
 */
WASM_EXPORT uint32_t dispwin_int2f_ad(
    uint32_t al,
    uint32_t bx,
    uint8_t *buf,
    uint32_t buf_len
) {
    uint32_t i;
    uint32_t rc;
    g_mux_ax = 0u;
    g_mux_bx = bx & 0xFFFFu;
    g_mux_cx = 0u;
    g_mux_dx = 0u;

    switch (al & 0xFFu) {
    case MUX_AD_INSTALL_CHECK:
        g_mux_ax = 0xADFFu;
        g_mux_bx = ((DW_MAJOR_VER & 0xFFu) << 8) | (DW_MINOR_VER & 0xFFu);
        return DW_OK;

    case MUX_AD_SELECT_CP:
        rc = dispwin_cp_select(bx);
        g_mux_ax = (rc == DW_OK) ? 0u : 1u;
        return rc;

    case MUX_AD_QUERY_SELECT_CP:
        g_mux_ax = 0u;
        g_mux_bx = (g_active_cp == 0u) ? DW_NO_CP : g_active_cp;
        return DW_OK;

    case MUX_AD_QUERY_PREP_LIST:
        g_mux_ax = 0u;
        g_mux_cx = 1u + g_prep_count;
        if (buf != (uint8_t *)0) {
            if (buf_len < (2u + g_prep_count * 2u)) {
                g_mux_ax = 1u;
                return DW_ERR_TRUNCATED;
            }
            wr_le16(buf + 0u, g_hw_cp);
            for (i = 0u; i < g_prep_count; ++i) {
                wr_le16(buf + 2u + (i * 2u), g_prep_cps[i]);
            }
        }
        return DW_OK;

    default:
        g_mux_ax = 0x0001u;
        return DW_ERR_UNSUPPORTED;
    }
}

WASM_EXPORT uint32_t dispwin_mux_ax(void) { return g_mux_ax; }
WASM_EXPORT uint32_t dispwin_mux_bx(void) { return g_mux_bx; }
WASM_EXPORT uint32_t dispwin_mux_cx(void) { return g_mux_cx; }
WASM_EXPORT uint32_t dispwin_mux_dx(void) { return g_mux_dx; }

/* ---- INT 2Fh / AH=4Fh bilingual helpers from disp_win.asm ---- */

WASM_EXPORT uint32_t dispwin_int2f_4f(uint32_t al) {
    g_mux_ax = 0u;
    g_mux_bx = 0u;
    g_mux_dx = 0u;
    switch (al & 0xFFu) {
    case 0u: /* get_ver: dl=MAJOR_VER, dh=MINOR_VER, ax=0 */
        g_mux_dx = (DW_MINOR_VER << 8) | DW_MAJOR_VER;
        return DW_OK;
    case 1u: /* get_cp: bx=active_cp or 0xFFFF if video_flag==0 */
        g_mux_bx = g_video_flag ? g_active_cp : DW_NO_CP;
        return DW_OK;
    case 2u: /* regist_video */
        g_video_flag = 1u;
        return DW_OK;
    case 3u: /* strip_video */
        g_video_flag = 0u;
        return DW_OK;
    default:
        return DW_ERR_UNSUPPORTED;
    }
}

WASM_EXPORT uint32_t dispwin_get_mode(void) { return g_display_mode; }
WASM_EXPORT void dispwin_set_mode(uint32_t mode) { g_display_mode = mode & 0xFFu; }
WASM_EXPORT uint32_t dispwin_get_max_rows(void) { return DW_MAX_ROW; }
WASM_EXPORT uint32_t dispwin_get_max_cols(void) { return DW_MAX_COL; }
