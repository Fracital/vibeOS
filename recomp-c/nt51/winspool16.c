/*
 * NT 5.1 (Windows XP SP1) WOW16 WINSPOOL.DRV (base/mvdm/wow16/winspool)
 * Ported to freestanding C->WASM.
 *
 * Verified NT 5.1 source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/winspool/winspool.def:
 *       LIBRARY WINSPOOL, WEP @1, DEVICEMODE @13, EXTTEXTOUT @14,
 *       EXTDEVICEMODE @90, DEVICECAPABILITIES @91.
 *   - base/mvdm/wow16/winspool/winspool.asm:
 *       DGDIThunk DEVICEMODE, EXTDEVICEMODE, DEVICECAPABILITIES;
 *       WINSPOOL16/WEP return 1.
 *   - base/mvdm/wow16/inc/print.h:
 *       CCHDEVICENAME (32), CCHPAPERNAME (64), DM_SPECVERSION (0x30A),
 *       DM_* field bits, DMORIENT_*, DMPAPER_FIRST (1)..DMPAPER_LAST (41),
 *       DMPAPER_USER (256), DMBIN_*, DMRES_*, DMCOLOR_*, DMDUP_*, DMTT_*,
 *       packed tagDEVMODE (68 bytes for Win3.1, 64 bytes for Win3.0),
 *       DM_UPDATE/DM_COPY/DM_PROMPT/DM_MODIFY, DC_FIELDS..DC_COPIES,
 *       DCTT_BITMAP/DCTT_DOWNLOAD/DCTT_SUBDEV.
 *   - base/mvdm/wow16/inc/spool.h:
 *       SP_ERROR (-1), SP_APPABORT (-2), SP_USERABORT (-3),
 *       SP_OUTOFDISK (-4), SP_OUTOFMEMORY (-5), SP_RETRY (-6),
 *       SP_NOTREPORTED (0x4000), JB_ENDDOC (0x0001), JB_INVALIDDOC (0x0002),
 *       JB_DIRECT_SPOOL (0x8000), JB_FILE_PORT (0x4000),
 *       JB_VALID_SPOOL (0x2000), JB_NOTIFIED_SPOOLER (0x1000),
 *       JB_WAITFORDISK (0x0800), JB_DEL_FILE (0x0400),
 *       JB_FILE_SPOOL (0x0200), JB_NET_SPOOL (0x0100).
 *   - base/mvdm/wow32/wspool.h:
 *       WOW_SPOOLERAPI_COUNT (15), WOW_OpenPrinterA (3),
 *       WOW_StartDocPrinterA (4), WOW_StartPagePrinter (5),
 *       WOW_EndPagePrinter (6), WOW_EndDocPrinter (7),
 *       WOW_ClosePrinter (8), WOW_WritePrinter (9).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from NT 5.1 base/mvdm/wow16/winspool/winspool.def --- */

#define WS16_ORD_WEP                1u
#define WS16_ORD_DEVICEMODE         13u
#define WS16_ORD_EXTTEXTOUT         14u
#define WS16_ORD_EXTDEVICEMODE      90u
#define WS16_ORD_DEVICECAPABILITIES 91u

/* --- Constants from NT 5.1 base/mvdm/wow16/inc/print.h --- */

#define CCHDEVICENAME               32u
#define CCHPAPERNAME                64u
#define DM_SPECVERSION_30           0x0300u
#define DM_SPECVERSION_31           0x030Au
#define DM16_SIZE_WIN30             64u
#define DM16_SIZE_WIN31             68u
#define DM16_MAX_DRIVER_EXTRA       4096u

#define DM_ORIENTATION              0x00000001u
#define DM_PAPERSIZE                0x00000002u
#define DM_PAPERLENGTH              0x00000004u
#define DM_PAPERWIDTH               0x00000008u
#define DM_SCALE                    0x00000010u
#define DM_COPIES                   0x00000100u
#define DM_DEFAULTSOURCE            0x00000200u
#define DM_PRINTQUALITY             0x00000400u
#define DM_COLOR                    0x00000800u
#define DM_DUPLEX                   0x00001000u
#define DM_YRESOLUTION              0x00002000u
#define DM_TTOPTION                 0x00004000u
#define DM_KNOWN_FIELDS             0x00007F1Fu

#define DMORIENT_PORTRAIT           1u
#define DMORIENT_LANDSCAPE          2u

#define DMPAPER_FIRST               1u
#define DMPAPER_LETTER              1u
#define DMPAPER_LETTERSMALL         2u
#define DMPAPER_TABLOID             3u
#define DMPAPER_LEDGER              4u
#define DMPAPER_LEGAL               5u
#define DMPAPER_STATEMENT           6u
#define DMPAPER_EXECUTIVE           7u
#define DMPAPER_A3                  8u
#define DMPAPER_A4                  9u
#define DMPAPER_A4SMALL             10u
#define DMPAPER_A5                  11u
#define DMPAPER_B4                  12u
#define DMPAPER_B5                  13u
#define DMPAPER_FOLIO               14u
#define DMPAPER_QUARTO              15u
#define DMPAPER_10X14               16u
#define DMPAPER_11X17               17u
#define DMPAPER_NOTE                18u
#define DMPAPER_ENV_9               19u
#define DMPAPER_ENV_10              20u
#define DMPAPER_ENV_11              21u
#define DMPAPER_ENV_12              22u
#define DMPAPER_ENV_14              23u
#define DMPAPER_CSHEET              24u
#define DMPAPER_DSHEET              25u
#define DMPAPER_ESHEET              26u
#define DMPAPER_ENV_DL              27u
#define DMPAPER_ENV_C5              28u
#define DMPAPER_ENV_C3              29u
#define DMPAPER_ENV_C4              30u
#define DMPAPER_ENV_C6              31u
#define DMPAPER_ENV_C65             32u
#define DMPAPER_ENV_B4              33u
#define DMPAPER_ENV_B5              34u
#define DMPAPER_ENV_B6              35u
#define DMPAPER_ENV_ITALY           36u
#define DMPAPER_ENV_MONARCH         37u
#define DMPAPER_ENV_PERSONAL        38u
#define DMPAPER_FANFOLD_US          39u
#define DMPAPER_FANFOLD_STD_GERMAN  40u
#define DMPAPER_FANFOLD_LGL_GERMAN  41u
#define DMPAPER_LAST                41u
#define DMPAPER_USER                256u

#define DMBIN_FIRST                 1u
#define DMBIN_LAST                  14u
#define DMBIN_USER                  256u

/* DMRES_* negative values represented as uint16_t two's complement */
#define DMRES_DRAFT_U16             0xFFFFu /* -1 */
#define DMRES_LOW_U16               0xFFFEu /* -2 */
#define DMRES_MEDIUM_U16            0xFFFDu /* -3 */
#define DMRES_HIGH_U16              0xFFFCu /* -4 */

#define DMCOLOR_MONOCHROME          1u
#define DMCOLOR_COLOR               2u

#define DMDUP_SIMPLEX               1u
#define DMDUP_VERTICAL              2u
#define DMDUP_HORIZONTAL            3u

#define DMTT_BITMAP                 1u
#define DMTT_DOWNLOAD               2u
#define DMTT_SUBDEV                 3u

/* ExtDeviceMode mode flags (print.h) */
#define DM_UPDATE                   1u
#define DM_COPY                     2u
#define DM_PROMPT                   4u
#define DM_MODIFY                   8u
#define DM_MODE_MASK                0x000Fu

/* DeviceCapabilities indices (print.h) */
#define DC_FIELDS                   1u
#define DC_COPIES                   18u

/* --- DEVMODE16 validation error bits --- */

#define DM16_ERR_NONE               0x00000000u
#define DM16_ERR_NULL_BUF           0x00000001u
#define DM16_ERR_BUF_TOO_SMALL      0x00000002u
#define DM16_ERR_BAD_NAME           0x00000004u
#define DM16_ERR_BAD_SPECVER        0x00000008u
#define DM16_ERR_BAD_SIZE           0x00000010u
#define DM16_ERR_BAD_EXTRA          0x00000020u
#define DM16_ERR_BAD_ORIENTATION    0x00000040u
#define DM16_ERR_BAD_PAPERSIZE      0x00000080u
#define DM16_ERR_BAD_PAPERLENGTH    0x00000100u
#define DM16_ERR_BAD_PAPERWIDTH     0x00000200u
#define DM16_ERR_BAD_SCALE          0x00000400u
#define DM16_ERR_BAD_COPIES         0x00000800u
#define DM16_ERR_BAD_SOURCE         0x00001000u
#define DM16_ERR_BAD_QUALITY        0x00002000u
#define DM16_ERR_BAD_COLOR          0x00004000u
#define DM16_ERR_BAD_DUPLEX         0x00008000u
#define DM16_ERR_BAD_TTOPTION       0x00010000u

/* --- Port classifier kinds --- */

#define PORT_INVALID                0u
#define PORT_LPT                    1u
#define PORT_COM                    2u
#define PORT_FILE                   3u
#define PORT_NUL                    4u
#define PORT_UNC                    5u

/* --- Constants from NT 5.1 base/mvdm/wow16/inc/spool.h --- */

#define JB_ENDDOC                   0x0001u
#define JB_INVALIDDOC               0x0002u
#define JB_NET_SPOOL                0x0100u
#define JB_FILE_SPOOL               0x0200u
#define JB_DEL_FILE                 0x0400u
#define JB_WAITFORDISK              0x0800u
#define JB_NOTIFIED_SPOOLER         0x1000u
#define JB_VALID_SPOOL              0x2000u
#define JB_FILE_PORT                0x4000u
#define JB_DIRECT_SPOOL             0x8000u
#define JB_KNOWN_MASK               0xFF03u

#define SPOOL_STATE_FREE            0u
#define SPOOL_STATE_OPEN            1u
#define SPOOL_STATE_DOC             2u
#define SPOOL_STATE_PAGE            3u
#define SPOOL_STATE_ABORTED         4u

#define SPOOL_OK                    0u
#define SPOOL_ERR_INVALID_HANDLE    1u
#define SPOOL_ERR_BAD_STATE         2u
#define SPOOL_ERR_TABLE_FULL        3u
#define SPOOL_ERR_BAD_PORT          4u

#define WS16_MAX_JOBS               16u
#define WS16_SCRATCH_SIZE           512u
#define WS16_NORM_PORT_MAX          128u

/* --- Freestanding byte helpers (no memcpy/memset imports) --- */

static uint8_t g_scratch[WS16_SCRATCH_SIZE];
static uint8_t g_norm_port[WS16_NORM_PORT_MAX];
static uint32_t g_norm_port_len = 0u;

static void ws16_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void ws16_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ws16_to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint32_t ws16_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint16_t ws16_rd16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t ws16_rd32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void ws16_wr16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void ws16_wr32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* --- Module identity & scratch buffer exports --- */

WASM_EXPORT uint32_t ws16_wep(uint32_t exit_code) {
    (void)exit_code;
    return 1u; /* WEP in winspool.asm always returns 1 */
}

WASM_EXPORT uint32_t ws16_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t ws16_scratch_size(void) {
    return WS16_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t ws16_norm_port_ptr(void) {
    return (uint32_t)(uintptr_t)&g_norm_port[0];
}

WASM_EXPORT uint32_t ws16_norm_port_len(void) {
    return g_norm_port_len;
}

/* --- Port name classifier and normalizer --- */

static uint32_t ws16_eq_upper(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len || ws16_to_upper(s[i]) != (uint8_t)lit[i]) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static uint32_t ws16_trim_span(const uint8_t *src, uint32_t max_len,
                               uint32_t *out_start, uint32_t *out_len) {
    uint32_t start = 0u;
    uint32_t end = 0u;
    uint32_t i;
    if (src == 0 || max_len == 0u) {
        return 0u;
    }
    for (i = 0u; i < max_len && src[i] != 0u; i++) {
    }
    end = i;
    while (start < end && ws16_is_space(src[start])) {
        start++;
    }
    while (end > start && ws16_is_space(src[end - 1u])) {
        end--;
    }
    *out_start = start;
    *out_len = end - start;
    return (*out_len > 0u) ? 1u : 0u;
}

static void ws16_set_norm_lit(const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0' && i + 1u < WS16_NORM_PORT_MAX) {
        g_norm_port[i] = (uint8_t)lit[i];
        i++;
    }
    g_norm_port[i] = 0u;
    g_norm_port_len = i;
}

static uint32_t ws16_parse_port_internal(const uint8_t *src, uint32_t max_len,
                                         uint32_t *out_num, uint32_t write_norm) {
    uint32_t start = 0u;
    uint32_t len = 0u;
    const uint8_t *p;
    uint32_t i;

    if (out_num != 0) {
        *out_num = 0u;
    }
    if (write_norm) {
        g_norm_port[0] = 0u;
        g_norm_port_len = 0u;
    }
    if (!ws16_trim_span(src, max_len, &start, &len)) {
        return PORT_INVALID;
    }
    p = src + start;

    /* LPT1:..LPT9: (or LPT1..LPT9) */
    if ((len == 4u || len == 5u) && ws16_eq_upper(p, len, "LPT")) {
        uint8_t d = p[3];
        if (d >= (uint8_t)'1' && d <= (uint8_t)'9') {
            if (len == 4u || p[4] == (uint8_t)':') {
                if (out_num != 0) {
                    *out_num = (uint32_t)(d - (uint8_t)'0');
                }
                if (write_norm) {
                    g_norm_port[0] = (uint8_t)'L';
                    g_norm_port[1] = (uint8_t)'P';
                    g_norm_port[2] = (uint8_t)'T';
                    g_norm_port[3] = d;
                    g_norm_port[4] = (uint8_t)':';
                    g_norm_port[5] = 0u;
                    g_norm_port_len = 5u;
                }
                return PORT_LPT;
            }
        }
        return PORT_INVALID;
    }

    /* COM1:..COM9: (or COM1..COM9) */
    if ((len == 4u || len == 5u) && ws16_eq_upper(p, len, "COM")) {
        uint8_t d = p[3];
        if (d >= (uint8_t)'1' && d <= (uint8_t)'9') {
            if (len == 4u || p[4] == (uint8_t)':') {
                if (out_num != 0) {
                    *out_num = (uint32_t)(d - (uint8_t)'0');
                }
                if (write_norm) {
                    g_norm_port[0] = (uint8_t)'C';
                    g_norm_port[1] = (uint8_t)'O';
                    g_norm_port[2] = (uint8_t)'M';
                    g_norm_port[3] = d;
                    g_norm_port[4] = (uint8_t)':';
                    g_norm_port[5] = 0u;
                    g_norm_port_len = 5u;
                }
                return PORT_COM;
            }
        }
        return PORT_INVALID;
    }

    /* FILE: (or FILE) */
    if ((len == 4u || len == 5u) && ws16_eq_upper(p, len, "FILE")) {
        if (len == 4u || p[4] == (uint8_t)':') {
            if (write_norm) {
                ws16_set_norm_lit("FILE:");
            }
            return PORT_FILE;
        }
        return PORT_INVALID;
    }

    /* NUL: (or NUL) */
    if ((len == 3u || len == 4u) && ws16_eq_upper(p, len, "NUL")) {
        if (len == 3u || p[3] == (uint8_t)':') {
            if (write_norm) {
                ws16_set_norm_lit("NUL:");
            }
            return PORT_NUL;
        }
        return PORT_INVALID;
    }

    /* UNC path: \\server\share */
    if (len >= 5u && p[0] == (uint8_t)'\\' && p[1] == (uint8_t)'\\') {
        uint32_t sep = 0u;
        uint32_t server_len;
        uint32_t share_len;
        for (i = 2u; i < len; i++) {
            uint8_t c = p[i];
            if (c == (uint8_t)'\\') {
                if (sep != 0u) {
                    return PORT_INVALID; /* extra path component */
                }
                sep = i;
            } else if (ws16_is_space(c) || c == (uint8_t)'/') {
                return PORT_INVALID;
            }
        }
        if (sep == 0u) {
            return PORT_INVALID;
        }
        server_len = sep - 2u;
        share_len = len - (sep + 1u);
        if (server_len == 0u || share_len == 0u) {
            return PORT_INVALID;
        }
        if (write_norm) {
            uint32_t copy_len = len;
            if (copy_len >= WS16_NORM_PORT_MAX) {
                copy_len = WS16_NORM_PORT_MAX - 1u;
            }
            ws16_copy(g_norm_port, p, copy_len);
            g_norm_port[copy_len] = 0u;
            g_norm_port_len = copy_len;
        }
        return PORT_UNC;
    }

    return PORT_INVALID;
}

WASM_EXPORT uint32_t ws16_port_classify(uint32_t ptr, uint32_t max_len) {
    return ws16_parse_port_internal((const uint8_t *)(uintptr_t)ptr, max_len, 0, 1u);
}

WASM_EXPORT uint32_t ws16_port_number(uint32_t ptr, uint32_t max_len) {
    uint32_t num = 0u;
    (void)ws16_parse_port_internal((const uint8_t *)(uintptr_t)ptr, max_len, &num, 0u);
    return num;
}

WASM_EXPORT uint32_t ws16_port_jb_flags(uint32_t port_kind) {
    switch (port_kind) {
    case PORT_LPT:
    case PORT_COM:
        return JB_VALID_SPOOL;
    case PORT_FILE:
        return JB_VALID_SPOOL | JB_FILE_PORT;
    case PORT_NUL:
        return JB_DIRECT_SPOOL;
    case PORT_UNC:
        return JB_VALID_SPOOL | JB_NET_SPOOL;
    default:
        return JB_INVALIDDOC;
    }
}

/* --- Paper size lookup table (tenths of mm) from print.h DMPAPER_* --- */

typedef struct {
    uint16_t width_mm10;
    uint16_t length_mm10;
} PaperDim;

/* Indexed by DMPAPER_ID - 1 (1..41). 1 inch = 254 tenths of mm. */
static const PaperDim g_paper_dims[DMPAPER_LAST] = {
    { 2159u, 2794u },  /*  1 DMPAPER_LETTER      8.5 x 11 in       */
    { 2159u, 2794u },  /*  2 DMPAPER_LETTERSMALL 8.5 x 11 in       */
    { 2794u, 4318u },  /*  3 DMPAPER_TABLOID     11 x 17 in        */
    { 4318u, 2794u },  /*  4 DMPAPER_LEDGER      17 x 11 in        */
    { 2159u, 3556u },  /*  5 DMPAPER_LEGAL       8.5 x 14 in       */
    { 1397u, 2159u },  /*  6 DMPAPER_STATEMENT   5.5 x 8.5 in      */
    { 1842u, 2667u },  /*  7 DMPAPER_EXECUTIVE   7.25 x 10.5 in    */
    { 2970u, 4200u },  /*  8 DMPAPER_A3          297 x 420 mm      */
    { 2100u, 2970u },  /*  9 DMPAPER_A4          210 x 297 mm      */
    { 2100u, 2970u },  /* 10 DMPAPER_A4SMALL     210 x 297 mm      */
    { 1480u, 2100u },  /* 11 DMPAPER_A5          148 x 210 mm      */
    { 2500u, 3540u },  /* 12 DMPAPER_B4          250 x 354 mm      */
    { 1820u, 2570u },  /* 13 DMPAPER_B5          182 x 257 mm      */
    { 2159u, 3302u },  /* 14 DMPAPER_FOLIO       8.5 x 13 in       */
    { 2150u, 2750u },  /* 15 DMPAPER_QUARTO      215 x 275 mm      */
    { 2540u, 3556u },  /* 16 DMPAPER_10X14       10 x 14 in        */
    { 2794u, 4318u },  /* 17 DMPAPER_11X17       11 x 17 in        */
    { 2159u, 2794u },  /* 18 DMPAPER_NOTE        8.5 x 11 in       */
    {  984u, 2254u },  /* 19 DMPAPER_ENV_9       3.875 x 8.875 in  */
    { 1048u, 2413u },  /* 20 DMPAPER_ENV_10      4.125 x 9.5 in    */
    { 1143u, 2635u },  /* 21 DMPAPER_ENV_11      4.5 x 10.375 in   */
    { 1207u, 2794u },  /* 22 DMPAPER_ENV_12      4.75 x 11 in      */
    { 1270u, 2921u },  /* 23 DMPAPER_ENV_14      5 x 11.5 in       */
    { 4318u, 5588u },  /* 24 DMPAPER_CSHEET      17 x 22 in        */
    { 5588u, 8636u },  /* 25 DMPAPER_DSHEET      22 x 34 in        */
    { 8636u, 11176u }, /* 26 DMPAPER_ESHEET      34 x 44 in        */
    { 1100u, 2200u },  /* 27 DMPAPER_ENV_DL      110 x 220 mm      */
    { 1620u, 2290u },  /* 28 DMPAPER_ENV_C5      162 x 229 mm      */
    { 3240u, 4580u },  /* 29 DMPAPER_ENV_C3      324 x 458 mm      */
    { 2290u, 3240u },  /* 30 DMPAPER_ENV_C4      229 x 324 mm      */
    { 1140u, 1620u },  /* 31 DMPAPER_ENV_C6      114 x 162 mm      */
    { 1140u, 2290u },  /* 32 DMPAPER_ENV_C65     114 x 229 mm      */
    { 2500u, 3530u },  /* 33 DMPAPER_ENV_B4      250 x 353 mm      */
    { 1760u, 2500u },  /* 34 DMPAPER_ENV_B5      176 x 250 mm      */
    { 1760u, 1250u },  /* 35 DMPAPER_ENV_B6      176 x 125 mm      */
    { 1100u, 2300u },  /* 36 DMPAPER_ENV_ITALY   110 x 230 mm      */
    {  984u, 1905u },  /* 37 DMPAPER_ENV_MONARCH 3.875 x 7.5 in    */
    {  921u, 1651u },  /* 38 DMPAPER_ENV_PERSONAL 3.625 x 6.5 in   */
    { 3778u, 2794u },  /* 39 DMPAPER_FANFOLD_US  14.875 x 11 in    */
    { 2159u, 3048u },  /* 40 DMPAPER_FANFOLD_STD_GERMAN 8.5 x 12 in */
    { 2159u, 3302u }   /* 41 DMPAPER_FANFOLD_LGL_GERMAN 8.5 x 13 in */
};

WASM_EXPORT uint32_t ws16_paper_is_valid(uint32_t paper_id) {
    return (paper_id >= DMPAPER_FIRST && paper_id <= DMPAPER_LAST) ? 1u : 0u;
}

WASM_EXPORT uint32_t ws16_paper_width_mm10(uint32_t paper_id) {
    if (paper_id < DMPAPER_FIRST || paper_id > DMPAPER_LAST) {
        return 0u;
    }
    return (uint32_t)g_paper_dims[paper_id - 1u].width_mm10;
}

WASM_EXPORT uint32_t ws16_paper_length_mm10(uint32_t paper_id) {
    if (paper_id < DMPAPER_FIRST || paper_id > DMPAPER_LAST) {
        return 0u;
    }
    return (uint32_t)g_paper_dims[paper_id - 1u].length_mm10;
}

WASM_EXPORT uint32_t ws16_paper_dims_packed(uint32_t paper_id, uint32_t orientation) {
    uint32_t w;
    uint32_t l;
    if (paper_id < DMPAPER_FIRST || paper_id > DMPAPER_LAST) {
        return 0u;
    }
    w = (uint32_t)g_paper_dims[paper_id - 1u].width_mm10;
    l = (uint32_t)g_paper_dims[paper_id - 1u].length_mm10;
    if (orientation == DMORIENT_LANDSCAPE) {
        return (w << 16) | l;
    }
    return (l << 16) | w;
}

/* --- DEVMODE16 encode / decode / validate (packed tagDEVMODE in print.h) --- */

/*
 * Offsets in 16-bit packed tagDEVMODE (#pragma pack(1)):
 *   0..31: dmDeviceName[32]
 *  32..33: dmSpecVersion    (uint16)
 *  34..35: dmDriverVersion  (uint16)
 *  36..37: dmSize           (uint16)
 *  38..39: dmDriverExtra    (uint16)
 *  40..43: dmFields         (uint32)
 *  44..45: dmOrientation    (int16)
 *  46..47: dmPaperSize      (int16)
 *  48..49: dmPaperLength    (int16)
 *  50..51: dmPaperWidth     (int16)
 *  52..53: dmScale          (int16)
 *  54..55: dmCopies         (int16)
 *  56..57: dmDefaultSource  (int16)
 *  58..59: dmPrintQuality   (int16)
 *  60..61: dmColor          (int16)
 *  62..63: dmDuplex         (int16)
 *  64..65: dmYResolution    (int16, Win3.1+)
 *  66..67: dmTTOption       (int16, Win3.1+)
 */

WASM_EXPORT uint32_t ws16_devmode16_size(void) {
    return DM16_SIZE_WIN31;
}

WASM_EXPORT uint32_t ws16_devmode16_init(uint32_t out_ptr, uint32_t out_len,
                                         uint32_t name_ptr, uint32_t name_len) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *name = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t i;

    if (out == 0 || out_len < DM16_SIZE_WIN31) {
        return DM16_ERR_BUF_TOO_SMALL;
    }
    ws16_zero(out, DM16_SIZE_WIN31);
    if (name != 0 && name_len > 0u) {
        uint32_t lim = (name_len < (CCHDEVICENAME - 1u)) ? name_len : (CCHDEVICENAME - 1u);
        for (i = 0u; i < lim && name[i] != 0u; i++) {
            out[i] = name[i];
        }
    }
    ws16_wr16(out + 32u, DM_SPECVERSION_31);
    ws16_wr16(out + 34u, DM_SPECVERSION_31);
    ws16_wr16(out + 36u, DM16_SIZE_WIN31);
    ws16_wr16(out + 38u, 0u);
    ws16_wr32(out + 40u, DM_ORIENTATION | DM_PAPERSIZE | DM_COPIES |
                         DM_DEFAULTSOURCE | DM_COLOR | DM_DUPLEX);
    ws16_wr16(out + 44u, DMORIENT_PORTRAIT);
    ws16_wr16(out + 46u, DMPAPER_LETTER);
    ws16_wr16(out + 48u, 2794u);
    ws16_wr16(out + 50u, 2159u);
    ws16_wr16(out + 52u, 100u);
    ws16_wr16(out + 54u, 1u);
    ws16_wr16(out + 56u, DMBIN_FIRST);
    ws16_wr16(out + 58u, DMRES_HIGH_U16);
    ws16_wr16(out + 60u, DMCOLOR_MONOCHROME);
    ws16_wr16(out + 62u, DMDUP_SIMPLEX);
    ws16_wr16(out + 64u, 300u);
    ws16_wr16(out + 66u, DMTT_SUBDEV);
    return DM16_ERR_NONE;
}

WASM_EXPORT uint32_t ws16_devmode16_validate(uint32_t ptr, uint32_t buf_len) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    uint32_t errs = DM16_ERR_NONE;
    uint16_t spec_ver;
    uint16_t dm_size;
    uint16_t dm_extra;
    uint32_t fields;
    uint32_t i;
    uint32_t has_nul = 0u;

    if (p == 0) {
        return DM16_ERR_NULL_BUF;
    }
    if (buf_len < DM16_SIZE_WIN30) {
        return DM16_ERR_BUF_TOO_SMALL;
    }
    for (i = 0u; i < CCHDEVICENAME; i++) {
        if (p[i] == 0u) {
            has_nul = 1u;
            break;
        }
    }
    if (!has_nul) {
        errs |= DM16_ERR_BAD_NAME;
    }
    spec_ver = ws16_rd16(p + 32u);
    if (spec_ver != DM_SPECVERSION_30 && spec_ver != DM_SPECVERSION_31) {
        errs |= DM16_ERR_BAD_SPECVER;
    }
    dm_size = ws16_rd16(p + 36u);
    if (dm_size < DM16_SIZE_WIN30 || dm_size > buf_len) {
        errs |= DM16_ERR_BAD_SIZE;
    }
    dm_extra = ws16_rd16(p + 38u);
    if (dm_extra > DM16_MAX_DRIVER_EXTRA ||
        ((uint32_t)dm_size + (uint32_t)dm_extra) > buf_len) {
        errs |= DM16_ERR_BAD_EXTRA;
    }
    fields = ws16_rd32(p + 40u);
    if ((fields & DM_ORIENTATION) != 0u) {
        uint16_t orient = ws16_rd16(p + 44u);
        if (orient != DMORIENT_PORTRAIT && orient != DMORIENT_LANDSCAPE) {
            errs |= DM16_ERR_BAD_ORIENTATION;
        }
    }
    if ((fields & DM_PAPERSIZE) != 0u) {
        uint16_t paper = ws16_rd16(p + 46u);
        if (!((paper >= DMPAPER_FIRST && paper <= DMPAPER_LAST) ||
              paper >= DMPAPER_USER)) {
            errs |= DM16_ERR_BAD_PAPERSIZE;
        }
    }
    if ((fields & DM_PAPERLENGTH) != 0u) {
        uint16_t plen = ws16_rd16(p + 48u);
        if (plen == 0u || (plen & 0x8000u) != 0u) {
            errs |= DM16_ERR_BAD_PAPERLENGTH;
        }
    }
    if ((fields & DM_PAPERWIDTH) != 0u) {
        uint16_t pwid = ws16_rd16(p + 50u);
        if (pwid == 0u || (pwid & 0x8000u) != 0u) {
            errs |= DM16_ERR_BAD_PAPERWIDTH;
        }
    }
    if ((fields & DM_SCALE) != 0u) {
        uint16_t scale = ws16_rd16(p + 52u);
        if (scale == 0u || scale > 1000u) {
            errs |= DM16_ERR_BAD_SCALE;
        }
    }
    if ((fields & DM_COPIES) != 0u) {
        uint16_t copies = ws16_rd16(p + 54u);
        if (copies == 0u || copies > 9999u) {
            errs |= DM16_ERR_BAD_COPIES;
        }
    }
    if ((fields & DM_DEFAULTSOURCE) != 0u) {
        uint16_t src = ws16_rd16(p + 56u);
        uint32_t ok_bin = ((src >= DMBIN_FIRST && src <= 11u) ||
                           src == 14u || src >= DMBIN_USER) ? 1u : 0u;
        if (!ok_bin) {
            errs |= DM16_ERR_BAD_SOURCE;
        }
    }
    if ((fields & DM_PRINTQUALITY) != 0u) {
        uint16_t q = ws16_rd16(p + 58u);
        uint32_t ok_q = (q == DMRES_DRAFT_U16 || q == DMRES_LOW_U16 ||
                         q == DMRES_MEDIUM_U16 || q == DMRES_HIGH_U16 ||
                         (q > 0u && (q & 0x8000u) == 0u)) ? 1u : 0u;
        if (!ok_q) {
            errs |= DM16_ERR_BAD_QUALITY;
        }
    }
    if ((fields & DM_COLOR) != 0u) {
        uint16_t color = ws16_rd16(p + 60u);
        if (color != DMCOLOR_MONOCHROME && color != DMCOLOR_COLOR) {
            errs |= DM16_ERR_BAD_COLOR;
        }
    }
    if ((fields & DM_DUPLEX) != 0u) {
        uint16_t duplex = ws16_rd16(p + 62u);
        if (duplex != DMDUP_SIMPLEX && duplex != DMDUP_VERTICAL &&
            duplex != DMDUP_HORIZONTAL) {
            errs |= DM16_ERR_BAD_DUPLEX;
        }
    }
    if (dm_size >= DM16_SIZE_WIN31 && buf_len >= DM16_SIZE_WIN31 &&
        (fields & DM_TTOPTION) != 0u) {
        uint16_t tt = ws16_rd16(p + 66u);
        if (tt != DMTT_BITMAP && tt != DMTT_DOWNLOAD && tt != DMTT_SUBDEV) {
            errs |= DM16_ERR_BAD_TTOPTION;
        }
    }
    return errs;
}

/* Field IDs for ws16_devmode16_get_field / ws16_devmode16_set_field */
#define DM16_F_SPECVERSION          0u
#define DM16_F_DRIVERVER            1u
#define DM16_F_SIZE                 2u
#define DM16_F_EXTRA                3u
#define DM16_F_FIELDS               4u
#define DM16_F_ORIENTATION          5u
#define DM16_F_PAPERSIZE            6u
#define DM16_F_PAPERLENGTH          7u
#define DM16_F_PAPERWIDTH           8u
#define DM16_F_SCALE                9u
#define DM16_F_COPIES               10u
#define DM16_F_DEFAULTSOURCE        11u
#define DM16_F_PRINTQUALITY         12u
#define DM16_F_COLOR                13u
#define DM16_F_DUPLEX               14u
#define DM16_F_YRESOLUTION          15u
#define DM16_F_TTOPTION             16u

WASM_EXPORT uint32_t ws16_devmode16_get_field(uint32_t ptr, uint32_t buf_len,
                                              uint32_t field_id) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)ptr;
    if (p == 0 || buf_len < DM16_SIZE_WIN30) {
        return 0u;
    }
    switch (field_id) {
    case DM16_F_SPECVERSION:   return (uint32_t)ws16_rd16(p + 32u);
    case DM16_F_DRIVERVER:     return (uint32_t)ws16_rd16(p + 34u);
    case DM16_F_SIZE:          return (uint32_t)ws16_rd16(p + 36u);
    case DM16_F_EXTRA:         return (uint32_t)ws16_rd16(p + 38u);
    case DM16_F_FIELDS:        return ws16_rd32(p + 40u);
    case DM16_F_ORIENTATION:   return (uint32_t)ws16_rd16(p + 44u);
    case DM16_F_PAPERSIZE:     return (uint32_t)ws16_rd16(p + 46u);
    case DM16_F_PAPERLENGTH:   return (uint32_t)ws16_rd16(p + 48u);
    case DM16_F_PAPERWIDTH:    return (uint32_t)ws16_rd16(p + 50u);
    case DM16_F_SCALE:         return (uint32_t)ws16_rd16(p + 52u);
    case DM16_F_COPIES:        return (uint32_t)ws16_rd16(p + 54u);
    case DM16_F_DEFAULTSOURCE: return (uint32_t)ws16_rd16(p + 56u);
    case DM16_F_PRINTQUALITY:  return (uint32_t)ws16_rd16(p + 58u);
    case DM16_F_COLOR:         return (uint32_t)ws16_rd16(p + 60u);
    case DM16_F_DUPLEX:        return (uint32_t)ws16_rd16(p + 62u);
    case DM16_F_YRESOLUTION:
        return (buf_len >= DM16_SIZE_WIN31) ? (uint32_t)ws16_rd16(p + 64u) : 0u;
    case DM16_F_TTOPTION:
        return (buf_len >= DM16_SIZE_WIN31) ? (uint32_t)ws16_rd16(p + 66u) : 0u;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t ws16_devmode16_set_field(uint32_t ptr, uint32_t buf_len,
                                              uint32_t field_id, uint32_t val) {
    uint8_t *p = (uint8_t *)(uintptr_t)ptr;
    if (p == 0 || buf_len < DM16_SIZE_WIN30) {
        return 0u;
    }
    switch (field_id) {
    case DM16_F_SPECVERSION:   ws16_wr16(p + 32u, (uint16_t)val); return 1u;
    case DM16_F_DRIVERVER:     ws16_wr16(p + 34u, (uint16_t)val); return 1u;
    case DM16_F_SIZE:          ws16_wr16(p + 36u, (uint16_t)val); return 1u;
    case DM16_F_EXTRA:         ws16_wr16(p + 38u, (uint16_t)val); return 1u;
    case DM16_F_FIELDS:        ws16_wr32(p + 40u, val); return 1u;
    case DM16_F_ORIENTATION:   ws16_wr16(p + 44u, (uint16_t)val); return 1u;
    case DM16_F_PAPERSIZE:     ws16_wr16(p + 46u, (uint16_t)val); return 1u;
    case DM16_F_PAPERLENGTH:   ws16_wr16(p + 48u, (uint16_t)val); return 1u;
    case DM16_F_PAPERWIDTH:    ws16_wr16(p + 50u, (uint16_t)val); return 1u;
    case DM16_F_SCALE:         ws16_wr16(p + 52u, (uint16_t)val); return 1u;
    case DM16_F_COPIES:        ws16_wr16(p + 54u, (uint16_t)val); return 1u;
    case DM16_F_DEFAULTSOURCE: ws16_wr16(p + 56u, (uint16_t)val); return 1u;
    case DM16_F_PRINTQUALITY:  ws16_wr16(p + 58u, (uint16_t)val); return 1u;
    case DM16_F_COLOR:         ws16_wr16(p + 60u, (uint16_t)val); return 1u;
    case DM16_F_DUPLEX:        ws16_wr16(p + 62u, (uint16_t)val); return 1u;
    case DM16_F_YRESOLUTION:
        if (buf_len < DM16_SIZE_WIN31) {
            return 0u;
        }
        ws16_wr16(p + 64u, (uint16_t)val);
        return 1u;
    case DM16_F_TTOPTION:
        if (buf_len < DM16_SIZE_WIN31) {
            return 0u;
        }
        ws16_wr16(p + 66u, (uint16_t)val);
        return 1u;
    default:
        return 0u;
    }
}

/* --- Print job handle and spooler state machine --- */

typedef struct {
    uint32_t state;
    uint32_t gen;
    uint32_t job_id;
    uint32_t port_kind;
    uint32_t jb_flags;
    uint32_t pages_done;
    uint32_t bytes_written;
} SpoolSlot;

static SpoolSlot g_jobs[WS16_MAX_JOBS];
static uint32_t g_next_job_id = 1u;

static uint32_t ws16_make_handle(uint32_t idx, uint32_t gen) {
    /* Encode 1-based slot in low 16 bits, generation tag in high 16 bits. */
    return ((gen & 0xFFFFu) << 16) | ((idx + 1u) & 0xFFFFu);
}

static SpoolSlot *ws16_lookup_handle(uint32_t handle) {
    uint32_t slot1 = handle & 0xFFFFu;
    uint32_t gen = (handle >> 16) & 0xFFFFu;
    SpoolSlot *s;
    if (slot1 == 0u || slot1 > WS16_MAX_JOBS || gen == 0u) {
        return 0;
    }
    s = &g_jobs[slot1 - 1u];
    if (s->state == SPOOL_STATE_FREE || (s->gen & 0xFFFFu) != gen) {
        return 0;
    }
    return s;
}

WASM_EXPORT void ws16_spool_reset(void) {
    uint32_t i;
    for (i = 0u; i < WS16_MAX_JOBS; i++) {
        g_jobs[i].state = SPOOL_STATE_FREE;
        g_jobs[i].job_id = 0u;
        g_jobs[i].port_kind = PORT_INVALID;
        g_jobs[i].jb_flags = 0u;
        g_jobs[i].pages_done = 0u;
        g_jobs[i].bytes_written = 0u;
    }
    g_next_job_id = 1u;
}

WASM_EXPORT uint32_t ws16_spool_open_printer(uint32_t port_ptr, uint32_t port_len) {
    uint32_t kind = ws16_parse_port_internal((const uint8_t *)(uintptr_t)port_ptr,
                                             port_len, 0, 1u);
    uint32_t i;
    if (kind == PORT_INVALID) {
        return 0u;
    }
    for (i = 0u; i < WS16_MAX_JOBS; i++) {
        if (g_jobs[i].state == SPOOL_STATE_FREE) {
            uint32_t gen = (g_jobs[i].gen + 1u) & 0xFFFFu;
            if (gen == 0u) {
                gen = 1u;
            }
            g_jobs[i].gen = gen;
            g_jobs[i].state = SPOOL_STATE_OPEN;
            g_jobs[i].job_id = 0u;
            g_jobs[i].port_kind = kind;
            g_jobs[i].jb_flags = ws16_port_jb_flags(kind);
            g_jobs[i].pages_done = 0u;
            g_jobs[i].bytes_written = 0u;
            return ws16_make_handle(i, gen);
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ws16_spool_start_doc(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    if (s == 0) {
        return SPOOL_ERR_INVALID_HANDLE;
    }
    if (s->state != SPOOL_STATE_OPEN) {
        return SPOOL_ERR_BAD_STATE;
    }
    s->state = SPOOL_STATE_DOC;
    s->job_id = g_next_job_id++;
    if (g_next_job_id == 0u) {
        g_next_job_id = 1u;
    }
    s->jb_flags = ws16_port_jb_flags(s->port_kind) | JB_NOTIFIED_SPOOLER;
    s->pages_done = 0u;
    s->bytes_written = 0u;
    return SPOOL_OK;
}

WASM_EXPORT uint32_t ws16_spool_start_page(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    if (s == 0) {
        return SPOOL_ERR_INVALID_HANDLE;
    }
    if (s->state != SPOOL_STATE_DOC) {
        return SPOOL_ERR_BAD_STATE;
    }
    s->state = SPOOL_STATE_PAGE;
    return SPOOL_OK;
}

WASM_EXPORT uint32_t ws16_spool_write(uint32_t handle, uint32_t byte_count) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    if (s == 0) {
        return SPOOL_ERR_INVALID_HANDLE;
    }
    if (s->state != SPOOL_STATE_PAGE) {
        return SPOOL_ERR_BAD_STATE;
    }
    s->bytes_written += byte_count;
    return SPOOL_OK;
}

WASM_EXPORT uint32_t ws16_spool_end_page(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    if (s == 0) {
        return SPOOL_ERR_INVALID_HANDLE;
    }
    if (s->state != SPOOL_STATE_PAGE) {
        return SPOOL_ERR_BAD_STATE;
    }
    s->pages_done += 1u;
    s->state = SPOOL_STATE_DOC;
    return SPOOL_OK;
}

WASM_EXPORT uint32_t ws16_spool_end_doc(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    if (s == 0) {
        return SPOOL_ERR_INVALID_HANDLE;
    }
    if (s->state != SPOOL_STATE_DOC) {
        return SPOOL_ERR_BAD_STATE;
    }
    s->jb_flags |= JB_ENDDOC;
    s->state = SPOOL_STATE_OPEN;
    return SPOOL_OK;
}

WASM_EXPORT uint32_t ws16_spool_abort_doc(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    if (s == 0) {
        return SPOOL_ERR_INVALID_HANDLE;
    }
    if (s->state != SPOOL_STATE_DOC && s->state != SPOOL_STATE_PAGE) {
        return SPOOL_ERR_BAD_STATE;
    }
    s->jb_flags |= JB_INVALIDDOC;
    s->state = SPOOL_STATE_ABORTED;
    return SPOOL_OK;
}

WASM_EXPORT uint32_t ws16_spool_close_printer(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    if (s == 0) {
        return SPOOL_ERR_INVALID_HANDLE;
    }
    /* Enforce strict call order: active doc/page must EndDoc or AbortDoc first. */
    if (s->state != SPOOL_STATE_OPEN && s->state != SPOOL_STATE_ABORTED) {
        return SPOOL_ERR_BAD_STATE;
    }
    s->state = SPOOL_STATE_FREE;
    s->job_id = 0u;
    s->port_kind = PORT_INVALID;
    s->jb_flags = 0u;
    s->pages_done = 0u;
    s->bytes_written = 0u;
    return SPOOL_OK;
}

WASM_EXPORT uint32_t ws16_spool_get_state(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    return (s != 0) ? s->state : SPOOL_STATE_FREE;
}

WASM_EXPORT uint32_t ws16_spool_get_job_id(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    return (s != 0) ? s->job_id : 0u;
}

WASM_EXPORT uint32_t ws16_spool_get_jb_flags(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    return (s != 0) ? s->jb_flags : 0u;
}

WASM_EXPORT uint32_t ws16_spool_get_pages(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    return (s != 0) ? s->pages_done : 0u;
}

WASM_EXPORT uint32_t ws16_spool_get_bytes(uint32_t handle) {
    SpoolSlot *s = ws16_lookup_handle(handle);
    return (s != 0) ? s->bytes_written : 0u;
}

WASM_EXPORT uint32_t ws16_spool_validate_jb_flags(uint32_t flags) {
    if ((flags & ~JB_KNOWN_MASK) != 0u) {
        return 0u;
    }
    if ((flags & JB_ENDDOC) != 0u && (flags & JB_INVALIDDOC) != 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t ws16_ext_devmode_mode_valid(uint32_t mode) {
    return ((mode & ~DM_MODE_MASK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ws16_device_caps_index_valid(uint32_t idx) {
    return (idx >= DC_FIELDS && idx <= DC_COPIES) ? 1u : 0u;
}

WASM_EXPORT uint32_t ws16_thunk_ordinal_valid(uint32_t ord) {
    switch (ord) {
    case WS16_ORD_WEP:
    case WS16_ORD_DEVICEMODE:
    case WS16_ORD_EXTTEXTOUT:
    case WS16_ORD_EXTDEVICEMODE:
    case WS16_ORD_DEVICECAPABILITIES:
        return 1u;
    default:
        return 0u;
    }
}
