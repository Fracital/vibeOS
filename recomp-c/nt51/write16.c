/*
 * NT 5.1 (Windows XP SP1) WOW16 WRITE.EXE (base/mvdm/wow16/write)
 * Core Microsoft Write (.WRI) 128-byte FIB header encode/decode/validate,
 * 128-byte FKP formatted disk page walker, twips/measurement integer
 * conversion helpers, and CHP/PAP alignment and font style validators
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/write/:
 *   - machdefs.h:
 *       cbSector (128), p2bSector (7).
 *   - docdefs.h:
 *       fcNil (-1), fc0 (0), pn0 (0),
 *       dtyNormal (0), dtyBuffer (1), dtySsht (2), dtyPrd (3),
 *       dtySystem (4), dtyHlp (5), dtyNormNoExt (6), dtyNetwork (7).
 *   - filedefs.h:
 *       cfcPage (128), wMagic (0137061 = 0xBE31),
 *       wMagicTool ((0253 << 8) + 0 = 0xAB00),
 *       cchToolHeader (14), struct FIB (128 bytes), cchFIB (128).
 *   - obj.h:
 *       wOleMagic (0137062 = 0xBE32, wMagic + 1).
 *   - open.c:
 *       FIB validation rules (lines 353, 378-395),
 *       Word compatibility pnMac == 0 -> pnFfntb kludge (lines 393-395),
 *       pnChar = (fcMac + cfcPage - 1) / cfcPage (lines 400-404).
 *   - fkpdefs.h:
 *       cbFkp (cbSector - sizeof(typeFC) - 1 = 123),
 *       struct FKP (fcFirst[4], rgb[123], crun[1]),
 *       struct RUN (fcLim[4], b[2] -> cchRUN = 6 bytes in Win16),
 *       struct FCHP, struct FPAP.
 *   - cache.c / trans2.c:
 *       IFromFc / BFromFc linear run lookup,
 *       bchFprop initialized to cbFkp (123).
 *   - cmddefs.h:
 *       czaInch (1440), czaP10 (144), czaPoint (20),
 *       czaCm (567), czaP12 (120), czaLine (240),
 *       ZaFromMm(mm) = MultDiv(mm, 14400, 254).
 *   - picture2.c:
 *       DxpFromDxa(dxa, fPrinter) = MultDiv(dxa, dxpLogInch, czaInch).
 *   - propdefs.h:
 *       hpsNegMin (128), hpsNormal (24), hpsDefault (20),
 *       struct CHP, struct PAP, struct TBD,
 *       csmNormal (0), csmUpper (1), csmSmallCaps (3),
 *       jcLeft (0), jcCenter (1), jcRight (2), jcBoth (3),
 *       jcTabMin (4), jcTabLeft (4), jcTabCenter (5),
 *       jcTabRight (6), jcTabDecimal (7), jcNil (-1),
 *       tlcWhite (0), tlcDot (1), tlcHyphen (2), tlcUline (3).
 *   - mw.h:
 *       bNil (-1), FtcFromPchp(pchp) = (((pchp)->ftcXtra << 6) | (pchp)->ftc).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- NT 5.1 WRITE.EXE constants --- */

#define WRI_CB_SECTOR       128u
#define WRI_CCH_FIB         128u
#define WRI_CCH_TOOL_HDR    14u
#define WRI_SSHT_LEN        66u
#define WRI_FIB_PN_MAC_OFF  0x60u

#define WRI_W_MAGIC_STD     0xBE31u   /* octal 0137061 (filedefs.h) */
#define WRI_W_MAGIC_OLE     0xBE32u   /* octal 0137062 (obj.h) */
#define WRI_W_MAGIC_TOOL    0xAB00u   /* (0253 << 8) + 0 (filedefs.h) */

#define WRI_DTY_NORMAL      0u
#define WRI_DTY_MAX         7u

/* FIB validation error bitmask */
#define WRI_FIB_OK          0x00u
#define WRI_FIB_ERR_PTR     0x01u
#define WRI_FIB_ERR_TOOL    0x02u
#define WRI_FIB_ERR_IDENT   0x04u
#define WRI_FIB_ERR_DTY     0x08u
#define WRI_FIB_ERR_FCMAC_P 0x10u   /* fcMac >= pnPara * 128 */
#define WRI_FIB_ERR_FCMAC_F 0x20u   /* fcMac > fileSize */
#define WRI_FIB_ERR_FCMAC_S 0x40u   /* fcMac < 128 */

/* FKP layout (fkpdefs.h, Win16 sizeof(typeFC)=4, sizeof(int)=2) */
#define WRI_CB_FKP          123u    /* 128 - 4 - 1 */
#define WRI_CCH_RUN         6u      /* 4-byte fcLim + 2-byte b */
#define WRI_MAX_RUNS        20u     /* 123 / 6 = 20 */
#define WRI_B_NIL           0xFFFFu /* bNil = (int)(-1) */
#define WRI_FC_NIL          0xFFFFFFFFu

/* Twips units (cmddefs.h) */
#define WRI_CZA_INCH        1440u
#define WRI_CZA_POINT       20u
#define WRI_CZA_HALF_PT     10u
#define WRI_CZA_CM          567u
#define WRI_CZA_LINE        240u
#define WRI_CZA_P10         144u
#define WRI_CZA_P12         120u

/* CHP / PAP flags (propdefs.h) */
#define WRI_HPS_NEG_MIN     128u
#define WRI_HPS_NORMAL      24u
#define WRI_HPS_DEFAULT     20u

#define WRI_JC_LEFT         0u
#define WRI_JC_CENTER       1u
#define WRI_JC_RIGHT        2u
#define WRI_JC_BOTH         3u
#define WRI_JC_TAB_MIN      4u
#define WRI_JC_TAB_MAX      7u

#define WRI_TLC_WHITE       0u
#define WRI_TLC_DOT         1u
#define WRI_TLC_HYPHEN      2u
#define WRI_TLC_ULINE       3u

#define WRI_CSM_NORMAL      0u
#define WRI_CSM_UPPER       1u
#define WRI_CSM_SMALL_CAPS  3u

/* Normalized style flag mask exported by write16_chp_extract_style */
#define WRI_STYLE_BOLD      0x001u
#define WRI_STYLE_ITALIC    0x002u
#define WRI_STYLE_ULINE     0x004u
#define WRI_STYLE_STRIKE    0x008u
#define WRI_STYLE_DLINE     0x010u
#define WRI_STYLE_SUPER     0x020u
#define WRI_STYLE_SUB       0x040u
#define WRI_STYLE_OUTLINE   0x080u
#define WRI_STYLE_SHADOW    0x100u
#define WRI_STYLE_ALL_MASK  0x1FFu

/* --- Static module state (keep off 64 KiB wasm32 stack) --- */

static uint8_t g_io_buf[256];

static uint32_t g_fib_ident;
static uint32_t g_fib_dty;
static uint32_t g_fib_tool;
static uint32_t g_fib_c_receipts;
static uint32_t g_fib_cb_receipt;
static uint32_t g_fib_b_receipts;
static uint32_t g_fib_isg_mac;
static uint32_t g_fib_fc_mac;
static uint32_t g_fib_pn_para;
static uint32_t g_fib_pn_fntb;
static uint32_t g_fib_pn_sep;
static uint32_t g_fib_pn_setb;
static uint32_t g_fib_pn_pgtb;
static uint32_t g_fib_pn_ffntb;
static uint32_t g_fib_pn_mac;
static uint8_t  g_fib_ssht[WRI_SSHT_LEN];

static uint8_t  g_fkp_page[WRI_CB_SECTOR];
static uint32_t g_fkp_fc_first;
static uint32_t g_fkp_crun;
static uint32_t g_fkp_loaded;

/* --- Internal little-endian helpers (no memcpy/memset) --- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    for (uint32_t i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    for (uint32_t i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_u16le(const uint8_t *p) {
    return ((uint32_t)p[0]) | ((uint32_t)p[1] << 8);
}

static uint32_t read_u32le(const uint8_t *p) {
    return ((uint32_t)p[0])
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void write_u16le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_u32le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* --- Exported constants & scratch buffer access --- */

WASM_EXPORT uint32_t write16_get_fib_size(void) {
    return WRI_CCH_FIB;
}

WASM_EXPORT uint32_t write16_get_fkp_size(void) {
    return WRI_CB_SECTOR;
}

WASM_EXPORT uint32_t write16_get_fkp_rgb_size(void) {
    return WRI_CB_FKP;
}

WASM_EXPORT uint32_t write16_get_magic_std(void) {
    return WRI_W_MAGIC_STD;
}

WASM_EXPORT uint32_t write16_get_magic_ole(void) {
    return WRI_W_MAGIC_OLE;
}

WASM_EXPORT uint32_t write16_get_magic_tool(void) {
    return WRI_W_MAGIC_TOOL;
}

WASM_EXPORT uint32_t write16_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t write16_get_buf_size(void) {
    return (uint32_t)sizeof(g_io_buf);
}

/* --- 128-byte .WRI FIB header encode / decode / validate --- */

WASM_EXPORT void write16_fib_reset(uint32_t wIdent, uint32_t dty) {
    g_fib_ident = wIdent & 0xFFFFu;
    g_fib_dty = dty & 0xFFFFu;
    g_fib_tool = WRI_W_MAGIC_TOOL;
    g_fib_c_receipts = 0u;
    g_fib_cb_receipt = 0u;
    g_fib_b_receipts = 0u;
    g_fib_isg_mac = 0u;
    g_fib_fc_mac = WRI_CB_SECTOR;
    g_fib_pn_para = 1u;
    g_fib_pn_fntb = 0u;
    g_fib_pn_sep = 0u;
    g_fib_pn_setb = 0u;
    g_fib_pn_pgtb = 0u;
    g_fib_pn_ffntb = 0u;
    g_fib_pn_mac = 1u;
    zero_bytes(g_fib_ssht, WRI_SSHT_LEN);
}

WASM_EXPORT void write16_fib_set_pages(
    uint32_t fcMac,
    uint32_t pnPara,
    uint32_t pnFntb,
    uint32_t pnSep,
    uint32_t pnSetb,
    uint32_t pnPgtb,
    uint32_t pnFfntb,
    uint32_t pnMac
) {
    g_fib_fc_mac = fcMac;
    g_fib_pn_para = pnPara & 0xFFFFu;
    g_fib_pn_fntb = pnFntb & 0xFFFFu;
    g_fib_pn_sep = pnSep & 0xFFFFu;
    g_fib_pn_setb = pnSetb & 0xFFFFu;
    g_fib_pn_pgtb = pnPgtb & 0xFFFFu;
    g_fib_pn_ffntb = pnFfntb & 0xFFFFu;
    g_fib_pn_mac = pnMac & 0xFFFFu;
}

WASM_EXPORT uint32_t write16_fib_set_ssht(uint32_t name_ptr, uint32_t len) {
    zero_bytes(g_fib_ssht, WRI_SSHT_LEN);
    if (name_ptr == 0u || len == 0u) {
        return 0u;
    }
    const uint8_t *src = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t copy_len = len;
    if (copy_len >= WRI_SSHT_LEN) {
        copy_len = WRI_SSHT_LEN - 1u;
    }
    for (uint32_t i = 0; i < copy_len; i++) {
        uint8_t ch = src[i];
        if (ch == 0u) {
            return i;
        }
        g_fib_ssht[i] = ch;
    }
    g_fib_ssht[copy_len] = 0u;
    return copy_len;
}

WASM_EXPORT uint32_t write16_fib_encode(uint32_t out_ptr) {
    if (out_ptr == 0u) {
        return 0u;
    }
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    zero_bytes(out, WRI_CCH_FIB);

    /* Multi-Tool standard header (14 bytes, filedefs.h) */
    write_u16le(out + 0x00u, g_fib_ident);
    write_u16le(out + 0x02u, g_fib_dty);
    write_u16le(out + 0x04u, g_fib_tool);
    write_u16le(out + 0x06u, g_fib_c_receipts);
    write_u16le(out + 0x08u, g_fib_cb_receipt);
    write_u16le(out + 0x0Au, g_fib_b_receipts);
    write_u16le(out + 0x0Cu, g_fib_isg_mac);

    /* Write document layout pointers (filedefs.h) */
    write_u32le(out + 0x0Eu, g_fib_fc_mac);
    write_u16le(out + 0x12u, g_fib_pn_para);
    write_u16le(out + 0x14u, g_fib_pn_fntb);
    write_u16le(out + 0x16u, g_fib_pn_sep);
    write_u16le(out + 0x18u, g_fib_pn_setb);
    write_u16le(out + 0x1Au, g_fib_pn_pgtb);   /* pnBftb / pnPgtb */
    write_u16le(out + 0x1Cu, g_fib_pn_ffntb);

    copy_bytes(out + 0x1Eu, g_fib_ssht, WRI_SSHT_LEN);
    write_u16le(out + WRI_FIB_PN_MAC_OFF, g_fib_pn_mac);

    return WRI_CCH_FIB;
}

WASM_EXPORT uint32_t write16_fib_validate(uint32_t ptr, uint32_t expected_dty, uint32_t file_size) {
    if (ptr == 0u) {
        return WRI_FIB_ERR_PTR;
    }
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t err = WRI_FIB_OK;

    uint32_t wIdent = read_u16le(buf + 0x00u);
    uint32_t dty    = read_u16le(buf + 0x02u);
    uint32_t wTool  = read_u16le(buf + 0x04u);
    uint32_t fcMac  = read_u32le(buf + 0x0Eu);
    uint32_t pnPara = read_u16le(buf + 0x12u);

    /* Match NT 5.1 open.c lines 353 and 378-386 */
    if (wTool != WRI_W_MAGIC_TOOL) {
        err |= WRI_FIB_ERR_TOOL;
    }
    if (wIdent != WRI_W_MAGIC_STD && wIdent != WRI_W_MAGIC_OLE) {
        err |= WRI_FIB_ERR_IDENT;
    }
    if (dty != (expected_dty & 0xFFFFu)) {
        err |= WRI_FIB_ERR_DTY;
    }
    if (fcMac < WRI_CB_SECTOR) {
        err |= WRI_FIB_ERR_FCMAC_S;
    }
    if (pnPara != 0u && fcMac >= (pnPara * WRI_CB_SECTOR)) {
        err |= WRI_FIB_ERR_FCMAC_P;
    }
    if (file_size != 0u && fcMac > file_size) {
        err |= WRI_FIB_ERR_FCMAC_F;
    }

    return err;
}

WASM_EXPORT uint32_t write16_fib_decode(uint32_t in_ptr) {
    if (in_ptr == 0u) {
        return WRI_FIB_ERR_PTR;
    }
    const uint8_t *buf = (const uint8_t *)(uintptr_t)in_ptr;

    g_fib_ident      = read_u16le(buf + 0x00u);
    g_fib_dty        = read_u16le(buf + 0x02u);
    g_fib_tool       = read_u16le(buf + 0x04u);
    g_fib_c_receipts = read_u16le(buf + 0x06u);
    g_fib_cb_receipt = read_u16le(buf + 0x08u);
    g_fib_b_receipts = read_u16le(buf + 0x0Au);
    g_fib_isg_mac    = read_u16le(buf + 0x0Cu);

    g_fib_fc_mac     = read_u32le(buf + 0x0Eu);
    g_fib_pn_para    = read_u16le(buf + 0x12u);
    g_fib_pn_fntb    = read_u16le(buf + 0x14u);
    g_fib_pn_sep     = read_u16le(buf + 0x16u);
    g_fib_pn_setb    = read_u16le(buf + 0x18u);
    g_fib_pn_pgtb    = read_u16le(buf + 0x1Au);
    g_fib_pn_ffntb   = read_u16le(buf + 0x1Cu);

    copy_bytes(g_fib_ssht, buf + 0x1Eu, WRI_SSHT_LEN);
    g_fib_pn_mac     = read_u16le(buf + WRI_FIB_PN_MAC_OFF);

    return write16_fib_validate(in_ptr, g_fib_dty, 0u);
}

WASM_EXPORT uint32_t write16_fib_is_ole(uint32_t ptr) {
    if (ptr == 0u) {
        return 0u;
    }
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    return (read_u16le(buf + 0x00u) == WRI_W_MAGIC_OLE &&
            read_u16le(buf + 0x04u) == WRI_W_MAGIC_TOOL) ? 1u : 0u;
}

WASM_EXPORT uint32_t write16_fib_get_ident(void) { return g_fib_ident; }
WASM_EXPORT uint32_t write16_fib_get_dty(void) { return g_fib_dty; }
WASM_EXPORT uint32_t write16_fib_get_tool(void) { return g_fib_tool; }
WASM_EXPORT uint32_t write16_fib_get_fc_mac(void) { return g_fib_fc_mac; }
WASM_EXPORT uint32_t write16_fib_get_pn_para(void) { return g_fib_pn_para; }
WASM_EXPORT uint32_t write16_fib_get_pn_fntb(void) { return g_fib_pn_fntb; }
WASM_EXPORT uint32_t write16_fib_get_pn_sep(void) { return g_fib_pn_sep; }
WASM_EXPORT uint32_t write16_fib_get_pn_setb(void) { return g_fib_pn_setb; }
WASM_EXPORT uint32_t write16_fib_get_pn_pgtb(void) { return g_fib_pn_pgtb; }
WASM_EXPORT uint32_t write16_fib_get_pn_ffntb(void) { return g_fib_pn_ffntb; }
WASM_EXPORT uint32_t write16_fib_get_pn_mac(void) { return g_fib_pn_mac; }

WASM_EXPORT uint32_t write16_fib_get_pn_char(void) {
    /* open.c:400-404: pnChar = (fcMac + cfcPage - 1) / cfcPage */
    return (g_fib_fc_mac + (WRI_CB_SECTOR - 1u)) / WRI_CB_SECTOR;
}

WASM_EXPORT uint32_t write16_fib_get_effective_pn_mac(void) {
    /* open.c:393-395: Word files omit ffntb and leave pnMac == 0 */
    if (g_fib_pn_mac == 0u) {
        return g_fib_pn_ffntb;
    }
    return g_fib_pn_mac;
}

WASM_EXPORT uint32_t write16_fib_get_ssht_ptr(void) {
    return (uint32_t)(uintptr_t)g_fib_ssht;
}

/* --- 128-byte FKP (Formatted Disk Page) walker (fkpdefs.h) --- */

WASM_EXPORT uint32_t write16_fkp_validate(uint32_t page_ptr) {
    if (page_ptr == 0u) {
        return 0x01u;
    }
    const uint8_t *page = (const uint8_t *)(uintptr_t)page_ptr;
    uint32_t fcFirst = read_u32le(page + 0x00u);
    const uint8_t *rgb = page + 0x04u;
    uint32_t crun = (uint32_t)page[0x7Fu];

    if (crun > WRI_MAX_RUNS || (crun * WRI_CCH_RUN) > WRI_CB_FKP) {
        return 0x02u;
    }

    uint32_t min_fprop_off = crun * WRI_CCH_RUN;
    uint32_t prev_fc = fcFirst;

    for (uint32_t i = 0; i < crun; i++) {
        const uint8_t *run = rgb + (i * WRI_CCH_RUN);
        uint32_t fcLim = read_u32le(run + 0u);
        uint32_t fodd  = read_u16le(run + 4u);

        if (fcLim < prev_fc) {
            return 0x04u;
        }
        prev_fc = fcLim;

        if (fodd != WRI_B_NIL) {
            if (fodd < min_fprop_off || fodd >= WRI_CB_FKP) {
                return 0x08u;
            }
            uint32_t cch = (uint32_t)rgb[fodd];
            if (cch == 0u || (fodd + 1u + cch) > WRI_CB_FKP) {
                return 0x10u;
            }
        }
    }

    return 0u;
}

WASM_EXPORT uint32_t write16_fkp_load(uint32_t page_ptr) {
    g_fkp_loaded = 0u;
    g_fkp_fc_first = 0u;
    g_fkp_crun = 0u;

    if (page_ptr == 0u) {
        return 0u;
    }
    const uint8_t *page = (const uint8_t *)(uintptr_t)page_ptr;
    uint32_t crun = (uint32_t)page[0x7Fu];
    if (crun > WRI_MAX_RUNS || (crun * WRI_CCH_RUN) > WRI_CB_FKP) {
        return 0u;
    }

    copy_bytes(g_fkp_page, page, WRI_CB_SECTOR);
    g_fkp_fc_first = read_u32le(g_fkp_page + 0x00u);
    g_fkp_crun = crun;
    g_fkp_loaded = 1u;
    return 1u;
}

WASM_EXPORT uint32_t write16_fkp_get_fc_first(void) {
    return g_fkp_loaded ? g_fkp_fc_first : WRI_FC_NIL;
}

WASM_EXPORT uint32_t write16_fkp_get_crun(void) {
    return g_fkp_loaded ? g_fkp_crun : 0u;
}

WASM_EXPORT uint32_t write16_fkp_get_run_fc_lim(uint32_t idx) {
    if (!g_fkp_loaded || idx >= g_fkp_crun) {
        return WRI_FC_NIL;
    }
    const uint8_t *run = g_fkp_page + 0x04u + (idx * WRI_CCH_RUN);
    return read_u32le(run + 0u);
}

WASM_EXPORT uint32_t write16_fkp_get_run_fc_first(uint32_t idx) {
    if (!g_fkp_loaded || idx >= g_fkp_crun) {
        return WRI_FC_NIL;
    }
    if (idx == 0u) {
        return g_fkp_fc_first;
    }
    const uint8_t *prev = g_fkp_page + 0x04u + ((idx - 1u) * WRI_CCH_RUN);
    return read_u32le(prev + 0u);
}

WASM_EXPORT uint32_t write16_fkp_get_run_fodd(uint32_t idx) {
    if (!g_fkp_loaded || idx >= g_fkp_crun) {
        return WRI_B_NIL;
    }
    const uint8_t *run = g_fkp_page + 0x04u + (idx * WRI_CCH_RUN);
    return read_u16le(run + 4u);
}

WASM_EXPORT uint32_t write16_fkp_get_run_prop_len(uint32_t idx) {
    if (!g_fkp_loaded || idx >= g_fkp_crun) {
        return 0u;
    }
    uint32_t fodd = write16_fkp_get_run_fodd(idx);
    if (fodd == WRI_B_NIL || fodd < (g_fkp_crun * WRI_CCH_RUN) || fodd >= WRI_CB_FKP) {
        return 0u;
    }
    return (uint32_t)g_fkp_page[0x04u + fodd];
}

WASM_EXPORT uint32_t write16_fkp_find_fc(uint32_t fc) {
    /* Linear search matching cache.c IFromFc: first run with fcLim > fc */
    if (!g_fkp_loaded || g_fkp_crun == 0u) {
        return WRI_FC_NIL;
    }
    if (fc < g_fkp_fc_first) {
        return WRI_FC_NIL;
    }
    const uint8_t *rgb = g_fkp_page + 0x04u;
    for (uint32_t i = 0; i < g_fkp_crun; i++) {
        uint32_t fcLim = read_u32le(rgb + (i * WRI_CCH_RUN));
        if (fcLim > fc) {
            return i;
        }
    }
    return WRI_FC_NIL;
}

/* --- Twips (1/1440 inch) integer conversion helpers (cmddefs.h, picture2.c) --- */

static uint32_t mul_div_round_u32(uint32_t a, uint32_t b, uint32_t denom) {
    if (denom == 0u) {
        return 0u;
    }
    uint64_t num = (uint64_t)a * (uint64_t)b;
    num += (uint64_t)(denom / 2u);
    return (uint32_t)(num / (uint64_t)denom);
}

WASM_EXPORT uint32_t write16_twips_to_px(uint32_t twips, uint32_t dpi) {
    return mul_div_round_u32(twips, dpi, WRI_CZA_INCH);
}

WASM_EXPORT uint32_t write16_px_to_twips(uint32_t px, uint32_t dpi) {
    return mul_div_round_u32(px, WRI_CZA_INCH, dpi);
}

WASM_EXPORT uint32_t write16_twips_to_pt(uint32_t twips) {
    return mul_div_round_u32(twips, 1u, WRI_CZA_POINT);
}

WASM_EXPORT uint32_t write16_pt_to_twips(uint32_t pt) {
    return pt * WRI_CZA_POINT;
}

WASM_EXPORT uint32_t write16_twips_to_half_pt(uint32_t twips) {
    return mul_div_round_u32(twips, 1u, WRI_CZA_HALF_PT);
}

WASM_EXPORT uint32_t write16_half_pt_to_twips(uint32_t hps) {
    return hps * WRI_CZA_HALF_PT;
}

WASM_EXPORT uint32_t write16_twips_to_milli_in(uint32_t twips) {
    /* Inches scaled by 1000 */
    return mul_div_round_u32(twips, 1000u, WRI_CZA_INCH);
}

WASM_EXPORT uint32_t write16_milli_in_to_twips(uint32_t milli_in) {
    return mul_div_round_u32(milli_in, WRI_CZA_INCH, 1000u);
}

WASM_EXPORT uint32_t write16_twips_to_centi_mm(uint32_t twips) {
    /* Millimeters scaled by 100 (1 inch = 25.4 mm = 2540 centi-mm) */
    return mul_div_round_u32(twips, 2540u, WRI_CZA_INCH);
}

WASM_EXPORT uint32_t write16_centi_mm_to_twips(uint32_t centi_mm) {
    /* Matches cmddefs.h ZaFromMm: MultDiv(mm, 14400, 254) */
    return mul_div_round_u32(centi_mm, WRI_CZA_INCH, 2540u);
}

/* --- CHP / PAP alignment & font style flag validators (propdefs.h) --- */

WASM_EXPORT uint32_t write16_jc_is_valid_para(uint32_t jc) {
    return (jc <= WRI_JC_BOTH) ? 1u : 0u;
}

WASM_EXPORT uint32_t write16_jc_is_valid_tab(uint32_t jc) {
    return (jc >= WRI_JC_TAB_MIN && jc <= WRI_JC_TAB_MAX) ? 1u : 0u;
}

WASM_EXPORT uint32_t write16_tlc_is_valid(uint32_t tlc) {
    return (tlc <= WRI_TLC_ULINE) ? 1u : 0u;
}

WASM_EXPORT uint32_t write16_pap_get_jc(uint32_t pap_byte1) {
    return pap_byte1 & 0x03u;
}

WASM_EXPORT uint32_t write16_pap_pack_byte1(uint32_t jc, uint32_t fKeep, uint32_t fKeepFollow) {
    if (jc > WRI_JC_BOTH) {
        return WRI_FC_NIL;
    }
    uint32_t b1 = jc & 0x03u;
    if (fKeep != 0u) {
        b1 |= 0x04u;
    }
    if (fKeepFollow != 0u) {
        b1 |= 0x08u;
    }
    return b1;
}

WASM_EXPORT uint32_t write16_chp_extract_style(
    uint32_t chp_byte1,
    uint32_t chp_byte3,
    uint32_t chp_byte4,
    uint32_t hpsPos
) {
    uint32_t flags = 0u;
    uint32_t pos = hpsPos & 0xFFu;

    /* BYTE 1: fBold:1, fItalic:1, ftc:6 */
    if ((chp_byte1 & 0x01u) != 0u) {
        flags |= WRI_STYLE_BOLD;
    }
    if ((chp_byte1 & 0x02u) != 0u) {
        flags |= WRI_STYLE_ITALIC;
    }
    /* BYTE 3: fUline:1, fStrike:1, fDline:1 */
    if ((chp_byte3 & 0x01u) != 0u) {
        flags |= WRI_STYLE_ULINE;
    }
    if ((chp_byte3 & 0x02u) != 0u) {
        flags |= WRI_STYLE_STRIKE;
    }
    if ((chp_byte3 & 0x04u) != 0u) {
        flags |= WRI_STYLE_DLINE;
    }
    /* BYTE 4: ftcXtra:3, fOutline:1, fShadow:1 */
    if ((chp_byte4 & 0x08u) != 0u) {
        flags |= WRI_STYLE_OUTLINE;
    }
    if ((chp_byte4 & 0x10u) != 0u) {
        flags |= WRI_STYLE_SHADOW;
    }
    /* BYTE 5: hpsPos (0 = normal, 1..127 = superscript, >=128 = subscript) */
    if (pos != 0u) {
        if (pos < WRI_HPS_NEG_MIN) {
            flags |= WRI_STYLE_SUPER;
        } else {
            flags |= WRI_STYLE_SUB;
        }
    }
    return flags;
}

WASM_EXPORT uint32_t write16_chp_is_valid_style(uint32_t flags) {
    if ((flags & ~WRI_STYLE_ALL_MASK) != 0u) {
        return 0u;
    }
    /* Cannot be both superscript and subscript */
    if ((flags & (WRI_STYLE_SUPER | WRI_STYLE_SUB)) == (WRI_STYLE_SUPER | WRI_STYLE_SUB)) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t write16_chp_get_ftc(uint32_t chp_byte1, uint32_t chp_byte4) {
    /* mw.h: FtcFromPchp(pchp) = (((pchp)->ftcXtra << 6) | (pchp)->ftc) */
    uint32_t ftc = (chp_byte1 >> 2) & 0x3Fu;
    uint32_t ftcXtra = chp_byte4 & 0x07u;
    return (ftcXtra << 6) | ftc;
}

WASM_EXPORT uint32_t write16_chp_get_hps_pos_kind(uint32_t hpsPos) {
    uint32_t pos = hpsPos & 0xFFu;
    if (pos == 0u) {
        return 0u;  /* normal */
    }
    return (pos < WRI_HPS_NEG_MIN) ? 1u : 2u; /* 1 = superscript, 2 = subscript */
}

WASM_EXPORT uint32_t write16_chp_is_valid_hps(uint32_t hps) {
    return (hps >= 2u && hps <= 255u) ? 1u : 0u;
}

WASM_EXPORT uint32_t write16_chp_is_valid_csm(uint32_t csm) {
    return (csm == WRI_CSM_NORMAL || csm == WRI_CSM_UPPER || csm == WRI_CSM_SMALL_CAPS) ? 1u : 0u;
}
