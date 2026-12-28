/*
 * NT 5.1 (Windows XP SP1) WOW16 DISPLAY.DRV core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/drivers/display/display.asm:
 *       WOW16 DISPLAY thunk (DISPLAY, WEP, Disable, Enable, CheckCursor,
 *       DISPLAY_Identifier).
 *   - base/mvdm/wow16/drivers/display/display.def:
 *       Exports and ordinals: WEP, Disable @4, Enable @5, CheckCursor @104.
 *   - base/mvdm/wow16/drivers/display/config.asm:
 *       OEM machine-dependent metrics (vthumb=14, hthumb=18, icon 2x2,
 *       cursor 1x1, kanji height=0, cxBorder=1, cyBorder=1) and default
 *       system color values (clrScrollbar..clrBtnText).
 *   - base/mvdm/wow16/drivers/display/display.rcv:
 *       Version metadata (VFT_DRV, VFT2_DRV_DISPLAY, "VGA", "VGA.DRV").
 *   - base/mvdm/wow16/inc/gdidefs.inc:
 *       GDIINFO (110 bytes, 55 WORDs), BITMAP / PDEVICE (32 bytes),
 *       DT_*, CC_*, LC_*, PC_*, CP_*, TC_*, RC_*, DC_*, C1_*,
 *       InquireInfo, EnableDevice, InfoContext, Escape constants.
 *   - base/mvdm/wow16/inc/windows.h:
 *       QUERYESCSUPPORT (8), SETABORTPROC (9), STARTDOC (10), ENDDOC (11),
 *       NEWFRAME (1), ABORTDOC (2), GETPHYSPAGESIZE (12),
 *       GETPRINTINGOFFSET (13), GETSCALINGFACTOR (14).
 *   - base/mvdm/wow16/system/windefs.inc:
 *       cursorShape / CURSORSHAPE (12-byte header: csHotX, csHotY, csWidth,
 *       csHeight, csWidthBytes, csColor, followed by AND mask then XOR mask).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static scratch buffer (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Scratch buffer for JS interop ---- */

#define DISP16_BUF_SIZE 4096u
static uint8_t g_disp16_buf[DISP16_BUF_SIZE];

/* ---- Struct sizes (gdidefs.inc / windefs.inc) ---- */

#define DISP16_GDIINFO_SIZE     110u /* 0x6E bytes (55 WORDs) */
#define DISP16_BITMAP_SIZE      32u  /* 0x20 bytes */
#define DISP16_CURSOR_HDR_SIZE  12u  /* 6 WORDs before AND/XOR masks */
#define DISP16_SEGMENT_LIMIT    65536u
#define DISP16_WIN16_AHINCR     8u   /* Standard protected-mode selector step */

/* ---- GDIINFO field offsets (gdidefs.inc) ---- */

#define GDI_DP_VERSION          0x00u
#define GDI_DP_TECHNOLOGY       0x02u
#define GDI_DP_HORZ_SIZE        0x04u
#define GDI_DP_VERT_SIZE        0x06u
#define GDI_DP_HORZ_RES         0x08u
#define GDI_DP_VERT_RES         0x0Au
#define GDI_DP_BITS_PIXEL       0x0Cu
#define GDI_DP_PLANES           0x0Eu
#define GDI_DP_NUM_BRUSHES      0x10u
#define GDI_DP_NUM_PENS         0x12u
#define GDI_DP_FUTURE_USE       0x14u
#define GDI_DP_NUM_FONTS        0x16u
#define GDI_DP_NUM_COLORS       0x18u
#define GDI_DP_DEVICE_SIZE      0x1Au
#define GDI_DP_CURVES           0x1Cu
#define GDI_DP_LINES            0x1Eu
#define GDI_DP_POLYGONALS       0x20u
#define GDI_DP_TEXT             0x22u
#define GDI_DP_CLIP             0x24u
#define GDI_DP_RASTER           0x26u
#define GDI_DP_ASPECT_X         0x28u
#define GDI_DP_ASPECT_Y         0x2Au
#define GDI_DP_ASPECT_XY        0x2Cu
#define GDI_DP_STYLE_LEN        0x2Eu
#define GDI_DP_MLO_WIN          0x30u
#define GDI_DP_MLO_VPT          0x34u
#define GDI_DP_MHI_WIN          0x38u
#define GDI_DP_MHI_VPT          0x3Cu
#define GDI_DP_ELO_WIN          0x40u
#define GDI_DP_ELO_VPT          0x44u
#define GDI_DP_EHI_WIN          0x48u
#define GDI_DP_EHI_VPT          0x4Cu
#define GDI_DP_TWP_WIN          0x50u
#define GDI_DP_TWP_VPT          0x54u
#define GDI_DP_LOG_PIXELS_X     0x58u
#define GDI_DP_LOG_PIXELS_Y     0x5Au
#define GDI_DP_DC_MANAGE        0x5Cu
#define GDI_DP_CAPS1            0x5Eu
#define GDI_DP_SPOT_SIZE_X      0x60u
#define GDI_DP_SPOT_SIZE_Y      0x64u
#define GDI_DP_NUM_PAL_REG      0x68u
#define GDI_DP_PAL_RESERVED     0x6Au
#define GDI_DP_COLOR_RES        0x6Cu

/* ---- Enable styles (gdidefs.inc) ---- */

#define ENABLE_DEVICE           0x0000u
#define INQUIRE_INFO            0x0001u
#define INFO_CONTEXT            0x8000u

/* ---- Device technologies DT_* (gdidefs.inc) ---- */

#define DT_PLOTTER              0u
#define DT_RASDISPLAY           1u
#define DT_RASPRINTER           2u
#define DT_RASCAMERA            3u
#define DT_CHARSTREAM           4u
#define DT_METAFILE             5u
#define DT_DISPFILE             6u

/* ---- Capability masks (gdidefs.inc, binary-accurate values) ---- */

#define CC_CIRCLES              0x0001u
#define CC_PIE                  0x0002u
#define CC_CHORD                0x0004u
#define CC_ELLIPSES             0x0008u
#define CC_WIDE                 0x0010u
#define CC_STYLED               0x0020u
#define CC_WIDESTYLED           0x0040u
#define CC_INTERIORS            0x0080u
#define CC_ROUNDRECT            0x0100u

#define LC_POLYLINE             0x0002u
#define LC_MARKER               0x0004u
#define LC_POLYMARKER           0x0008u
#define LC_WIDE                 0x0010u
#define LC_STYLED               0x0020u
#define LC_WIDESTYLED           0x0040u
#define LC_INTERIORS            0x0080u

#define PC_POLYGON              0x0001u
#define PC_RECTANGLE            0x0002u
#define PC_WINDPOLYGON          0x0004u
#define PC_SCANLINE             0x0008u
#define PC_WIDE                 0x0010u
#define PC_STYLED               0x0020u
#define PC_WIDESTYLED           0x0040u
#define PC_INTERIORS            0x0080u

#define CP_NONE                 0x0000u
#define CP_RECTANGLE            0x0001u

#define TC_OP_CHARACTER         0x0001u
#define TC_OP_STROKE            0x0002u
#define TC_CP_STROKE            0x0004u
#define TC_CR_90                0x0008u
#define TC_CR_ANY               0x0010u
#define TC_SF_X_YINDEP          0x0020u
#define TC_SA_DOUBLE            0x0040u
#define TC_SA_INTEGER           0x0080u
#define TC_SA_CONTIN            0x0100u
#define TC_EA_DOUBLE            0x0200u
#define TC_IA_ABLE              0x0400u
#define TC_UA_ABLE              0x0800u
#define TC_SO_ABLE              0x1000u
#define TC_RA_ABLE              0x2000u
#define TC_VA_ABLE              0x4000u
#define TC_RESERVED             0x8000u

#define RC_BITBLT               0x0001u
#define RC_BANDING              0x0002u
#define RC_SCALING              0x0004u
#define RC_BITMAP64             0x0008u
#define RC_GDI20_OUTPUT         0x0010u
#define RC_GDI20_STATE          0x0020u
#define RC_SAVEBITMAP           0x0040u
#define RC_DI_BITMAP            0x0080u
#define RC_PALETTE              0x0100u
#define RC_DIBTODEV             0x0200u
#define RC_BIGFONT              0x0400u
#define RC_STRETCHBLT           0x0800u
#define RC_FLOODFILL            0x1000u
#define RC_STRETCHDIB           0x2000u
#define RC_OP_DX_OUTPUT         0x4000u

#define C1_TRANSPARENT          0x0001u
#define TC_TT_ABLE              0x0002u
#define C1_TT_CR_ANY            0x0004u

/* ---- GDIINFO validation error bits ---- */

#define GDI_ERR_SIZE            0x0001u
#define GDI_ERR_VERSION         0x0002u
#define GDI_ERR_TECHNOLOGY      0x0004u
#define GDI_ERR_RESOLUTION      0x0008u
#define GDI_ERR_COLOR_FORMAT    0x0010u
#define GDI_ERR_LOG_DPI         0x0020u
#define GDI_ERR_CLIP            0x0040u
#define GDI_ERR_TEXT_RESERVED   0x0080u
#define GDI_ERR_ASPECT          0x0100u

/* ---- GDIINFO cap field IDs for disp16_gdiinfo_check_cap ---- */

#define GDI_CAP_CURVES          0u
#define GDI_CAP_LINES           1u
#define GDI_CAP_POLYGONALS      2u
#define GDI_CAP_TEXT            3u
#define GDI_CAP_CLIP            4u
#define GDI_CAP_RASTER          5u
#define GDI_CAP_CAPS1           6u

/* ---- Escape constants (gdidefs.inc / windows.h) ---- */

#define ESC_NEWFRAME            1u
#define ESC_ABORTDOC            2u
#define ESC_NEXTBAND            3u
#define ESC_SETCOLORTABLE       4u
#define ESC_GETCOLORTABLE       5u
#define ESC_FLUSHOUTPUT         6u
#define ESC_DRAFTMODE           7u
#define ESC_QUERYESCSUPPORT     8u
#define ESC_SETABORTPROC        9u
#define ESC_STARTDOC            10u
#define ESC_ENDDOC              11u
#define ESC_GETPHYSPAGESIZE     12u
#define ESC_GETPRINTINGOFFSET   13u
#define ESC_GETSCALINGFACTOR    14u
#define ESC_MFCOMMENT           15u
#define ESC_GETPENWIDTH         16u
#define ESC_SETCOPYCOUNT        17u
#define ESC_SELECTPAPERSOURCE   18u
#define ESC_PASSTHROUGH         19u
#define ESC_GETTECHNOLOGY       20u
#define ESC_BANDINFO            24u
#define ESC_POSTSCRIPT_DATA     37u
#define ESC_POSTSCRIPT_IGNORE   38u
#define ESC_MOUSETRAILS         39u
#define ESC_RESETDEVICE         128u
#define ESC_EXTTEXTOUT          512u
#define ESC_STRETCHBLT          2048u

/* ---- Escape classifier bitmask ---- */

#define ESC_CLS_UNKNOWN         0x00u
#define ESC_CLS_QUERY           0x01u
#define ESC_CLS_DOC_CONTROL     0x02u
#define ESC_CLS_PAGE_METRIC     0x04u
#define ESC_CLS_BANDING         0x08u
#define ESC_CLS_COLOR           0x10u
#define ESC_CLS_PASSTHROUGH     0x20u
#define ESC_CLS_DISPLAY_SUPP    0x40u

/* ---- Static byte helpers (avoid memcpy/memset imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_u16le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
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

static uint32_t read_u32le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint32_t isqrt_u32(uint32_t n) {
    uint32_t bit = 1u << 30;
    uint32_t res = 0u;
    while (bit > n) {
        bit >>= 2;
    }
    while (bit != 0u) {
        if (n >= res + bit) {
            n -= res + bit;
            res = (res >> 1) + bit;
        } else {
            res >>= 1;
        }
        bit >>= 2;
    }
    return res;
}

/* ---- OEM metrics and default system colors (config.asm) ---- */

static const uint16_t g_oem_metrics[9] = {
    14u, /* Height of vertical thumb */
    18u, /* Width of horizontal thumb */
    2u,  /* Icon horiz compression factor */
    2u,  /* Icon vert compression factor */
    1u,  /* Cursor horz compression factor */
    1u,  /* Cursor vert compression factor */
    0u,  /* Kanji window height */
    1u,  /* cxBorder (thickness of vertical lines) */
    1u   /* cyBorder (thickness of horizontal lines) */
};

/* Packed 0x00BBGGRR COLORREFs matching config.asm RGB(R, G, B) table */
static const uint32_t g_config_syscolors[19] = {
    0x00818181u, /* clrScrollbar:       RGB(129, 129, 129) */
    0x00C0C0C0u, /* clrDesktop:         RGB(192, 192, 192) */
    0x00800000u, /* clrActiveCaption:   RGB(  0,   0, 128) */
    0x00FFFFFFu, /* clrInactiveCaption: RGB(255, 255, 255) */
    0x00FFFFFFu, /* clrMenu:            RGB(255, 255, 255) */
    0x00FFFFFFu, /* clrWindow:          RGB(255, 255, 255) */
    0x00000000u, /* clrWindowFrame:     RGB(  0,   0,   0) */
    0x00000000u, /* clrMenuText:        RGB(  0,   0,   0) */
    0x00000000u, /* clrWindowText:      RGB(  0,   0,   0) */
    0x00FFFFFFu, /* clrCaptionText:     RGB(255, 255, 255) */
    0x00808080u, /* clrActiveBorder:    RGB(128, 128, 128) */
    0x00FFFFFFu, /* clrInactiveBorder:  RGB(255, 255, 255) */
    0x00FFFFFFu, /* clrAppWorkspace:    RGB(255, 255, 255) */
    0x00800000u, /* clrHiliteBk:        RGB(  0,   0, 128) */
    0x00FFFFFFu, /* clrHiliteText:      RGB(255, 255, 255) */
    0x00FFFFFFu, /* clrBtnFace:         RGB(255, 255, 255) */
    0x00808080u, /* clrBtnShadow:       RGB(128, 128, 128) */
    0x00808080u, /* clrGrayText:        RGB(128, 128, 128) */
    0x00000000u  /* clrBtnText:         RGB(  0,   0,   0) */
};

/* ---- 16-color VGA palette (0x00BBGGRR) ---- */

static const uint32_t g_vga16_palette[16] = {
    0x00000000u, /*  0: Black */
    0x00000080u, /*  1: Dark Red */
    0x00008000u, /*  2: Dark Green */
    0x00008080u, /*  3: Dark Yellow (Olive) */
    0x00800000u, /*  4: Dark Blue */
    0x00800080u, /*  5: Dark Magenta */
    0x00808000u, /*  6: Dark Cyan */
    0x00C0C0C0u, /*  7: Light Gray */
    0x00808080u, /*  8: Dark Gray */
    0x000000FFu, /*  9: Bright Red */
    0x0000FF00u, /* 10: Bright Green */
    0x0000FFFFu, /* 11: Bright Yellow */
    0x00FF0000u, /* 12: Bright Blue */
    0x00FF00FFu, /* 13: Bright Magenta */
    0x00FFFF00u, /* 14: Bright Cyan */
    0x00FFFFFFu  /* 15: White */
};

/* ---- 20-color Windows static system palette (0x00BBGGRR) ----
 * Indices 0..9 map to system slots 0..9; indices 10..19 map to slots 246..255.
 */
static const uint32_t g_sys20_palette[20] = {
    0x00000000u, /*   0: Black */
    0x00000080u, /*   1: Dark Red */
    0x00008000u, /*   2: Dark Green */
    0x00008080u, /*   3: Dark Yellow */
    0x00800000u, /*   4: Dark Blue */
    0x00800080u, /*   5: Dark Magenta */
    0x00808000u, /*   6: Dark Cyan */
    0x00C0C0C0u, /*   7: Light Gray */
    0x00C0DCC0u, /*   8: Money Green */
    0x00F0CAA6u, /*   9: Sky Blue */
    0x00F0FBFFu, /* 246: Cream */
    0x00A4A0A0u, /* 247: Medium Gray */
    0x00808080u, /* 248: Dark Gray */
    0x000000FFu, /* 249: Bright Red */
    0x0000FF00u, /* 250: Bright Green */
    0x0000FFFFu, /* 251: Bright Yellow */
    0x00FF0000u, /* 252: Bright Blue */
    0x00FF00FFu, /* 253: Bright Magenta */
    0x00FFFF00u, /* 254: Bright Cyan */
    0x00FFFFFFu  /* 255: White */
};

/* ---- Scratch buffer exports ---- */

WASM_EXPORT uint32_t disp16_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_disp16_buf;
}

WASM_EXPORT uint32_t disp16_get_buf_size(void) {
    return DISP16_BUF_SIZE;
}

WASM_EXPORT void disp16_clear_buf(uint32_t len) {
    if (len > DISP16_BUF_SIZE) {
        len = DISP16_BUF_SIZE;
    }
    zero_bytes(g_disp16_buf, len);
}

/* ---- DISPLAY.DRV thunk and OEM config (display.asm / display.def / config.asm) ---- */

WASM_EXPORT uint32_t disp16_drv_wep(uint32_t exit_code) {
    (void)exit_code;
    return 1u;
}

WASM_EXPORT uint32_t disp16_drv_disable(void) {
    /* display.asm: mov ax, -1 */
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t disp16_drv_enable(uint32_t style) {
    /* display.asm: WOW thunk routes screen IO to GDI32 and returns 0 */
    (void)style;
    return 0u;
}

WASM_EXPORT uint32_t disp16_drv_check_cursor(void) {
    /* display.asm: AutoSketch no-op */
    return 0u;
}

WASM_EXPORT uint32_t disp16_oem_metric(uint32_t index) {
    if (index >= 9u) {
        return 0u;
    }
    return (uint32_t)g_oem_metrics[index];
}

WASM_EXPORT uint32_t disp16_config_syscolor(uint32_t index) {
    if (index >= 19u) {
        return 0u;
    }
    return g_config_syscolors[index];
}

/* ---- GDIINFO16 encode / decode / validate (gdidefs.inc) ---- */

WASM_EXPORT uint32_t disp16_gdiinfo_size(void) {
    return DISP16_GDIINFO_SIZE;
}

WASM_EXPORT uint32_t disp16_gdiinfo_encode_default(
    uint32_t out_ptr,
    uint32_t horz_res,
    uint32_t vert_res,
    uint32_t bpp,
    uint32_t planes,
    uint32_t log_dpi_x,
    uint32_t log_dpi_y
) {
    uint8_t *p;
    uint32_t total_bits;
    uint32_t num_colors;
    uint32_t num_pal_reg;
    uint32_t pal_reserved;
    uint32_t color_res;
    uint32_t raster;
    uint32_t horz_mm;
    uint32_t vert_mm;
    uint32_t aspect_x;
    uint32_t aspect_y;
    uint32_t aspect_xy;

    if (out_ptr == 0u || horz_res == 0u || vert_res == 0u ||
        bpp == 0u || planes == 0u || log_dpi_x == 0u || log_dpi_y == 0u) {
        return 0u;
    }

    p = (uint8_t *)(uintptr_t)out_ptr;
    zero_bytes(p, DISP16_GDIINFO_SIZE);

    total_bits = bpp * planes;
    if (total_bits == 1u) {
        num_colors = 2u;
        num_pal_reg = 0u;
        pal_reserved = 0u;
        color_res = 1u;
    } else if (total_bits <= 4u) {
        num_colors = 16u;
        num_pal_reg = 0u;
        pal_reserved = 0u;
        color_res = 18u;
    } else if (total_bits <= 8u) {
        num_colors = 20u; /* Windows static reserved colors in 8bpp mode */
        num_pal_reg = 256u;
        pal_reserved = 20u;
        color_res = 18u;
    } else {
        num_colors = 0x7FFFu; /* True-color sentinel in 16-bit GDIINFO */
        num_pal_reg = 0u;
        pal_reserved = 0u;
        color_res = (total_bits >= 24u) ? 24u : total_bits;
    }

    horz_mm = (horz_res * 254u) / (log_dpi_x * 10u);
    vert_mm = (vert_res * 254u) / (log_dpi_y * 10u);
    if (horz_mm == 0u) {
        horz_mm = 1u;
    }
    if (vert_mm == 0u) {
        vert_mm = 1u;
    }

    if (log_dpi_x == log_dpi_y) {
        aspect_x = 36u;
        aspect_y = 36u;
    } else {
        aspect_x = log_dpi_y;
        aspect_y = log_dpi_x;
    }
    aspect_xy = isqrt_u32(aspect_x * aspect_x + aspect_y * aspect_y);

    raster = RC_BITBLT | RC_BITMAP64 | RC_GDI20_OUTPUT | RC_DI_BITMAP |
             RC_DIBTODEV | RC_STRETCHBLT | RC_FLOODFILL | RC_STRETCHDIB |
             RC_OP_DX_OUTPUT;
    if (total_bits == 8u) {
        raster |= RC_PALETTE;
    }

    write_u16le(p + GDI_DP_VERSION, 0x030Au); /* Windows 3.1 / WOW16 */
    write_u16le(p + GDI_DP_TECHNOLOGY, DT_RASDISPLAY);
    write_u16le(p + GDI_DP_HORZ_SIZE, horz_mm);
    write_u16le(p + GDI_DP_VERT_SIZE, vert_mm);
    write_u16le(p + GDI_DP_HORZ_RES, horz_res);
    write_u16le(p + GDI_DP_VERT_RES, vert_res);
    write_u16le(p + GDI_DP_BITS_PIXEL, bpp);
    write_u16le(p + GDI_DP_PLANES, planes);
    write_u16le(p + GDI_DP_NUM_BRUSHES, 0xFFFFu); /* Unlimited realized brushes */
    write_u16le(p + GDI_DP_NUM_PENS, num_colors * 5u);
    write_u16le(p + GDI_DP_FUTURE_USE, 0u);
    write_u16le(p + GDI_DP_NUM_FONTS, 0u);
    write_u16le(p + GDI_DP_NUM_COLORS, num_colors);
    write_u16le(p + GDI_DP_DEVICE_SIZE, DISP16_BITMAP_SIZE);
    write_u16le(p + GDI_DP_CURVES,
        CC_CIRCLES | CC_PIE | CC_CHORD | CC_ELLIPSES |
        CC_WIDE | CC_STYLED | CC_WIDESTYLED | CC_INTERIORS | CC_ROUNDRECT);
    write_u16le(p + GDI_DP_LINES,
        LC_POLYLINE | LC_MARKER | LC_POLYMARKER |
        LC_WIDE | LC_STYLED | LC_WIDESTYLED | LC_INTERIORS);
    write_u16le(p + GDI_DP_POLYGONALS,
        PC_POLYGON | PC_RECTANGLE | PC_WINDPOLYGON | PC_SCANLINE |
        PC_WIDE | PC_STYLED | PC_WIDESTYLED | PC_INTERIORS);
    write_u16le(p + GDI_DP_TEXT,
        TC_OP_CHARACTER | TC_OP_STROKE | TC_CP_STROKE | TC_CR_ANY |
        TC_SF_X_YINDEP | TC_SA_DOUBLE | TC_SA_INTEGER | TC_SA_CONTIN |
        TC_EA_DOUBLE | TC_IA_ABLE | TC_UA_ABLE | TC_SO_ABLE |
        TC_RA_ABLE | TC_VA_ABLE);
    write_u16le(p + GDI_DP_CLIP, CP_RECTANGLE);
    write_u16le(p + GDI_DP_RASTER, raster);
    write_u16le(p + GDI_DP_ASPECT_X, aspect_x);
    write_u16le(p + GDI_DP_ASPECT_Y, aspect_y);
    write_u16le(p + GDI_DP_ASPECT_XY, aspect_xy);
    write_u16le(p + GDI_DP_STYLE_LEN, aspect_xy / 2u);
    write_u16le(p + GDI_DP_LOG_PIXELS_X, log_dpi_x);
    write_u16le(p + GDI_DP_LOG_PIXELS_Y, log_dpi_y);
    write_u16le(p + GDI_DP_DC_MANAGE, 0u);
    write_u16le(p + GDI_DP_CAPS1, C1_TRANSPARENT | TC_TT_ABLE);
    write_u16le(p + GDI_DP_NUM_PAL_REG, num_pal_reg);
    write_u16le(p + GDI_DP_PAL_RESERVED, pal_reserved);
    write_u16le(p + GDI_DP_COLOR_RES, color_res);

    return DISP16_GDIINFO_SIZE;
}

WASM_EXPORT uint32_t disp16_gdiinfo_read_word(uint32_t ptr, uint32_t byte_offset) {
    const uint8_t *p;
    if (ptr == 0u || byte_offset + 2u > DISP16_GDIINFO_SIZE) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)(ptr + byte_offset);
    return read_u16le(p);
}

WASM_EXPORT uint32_t disp16_gdiinfo_write_word(uint32_t ptr, uint32_t byte_offset, uint32_t value) {
    uint8_t *p;
    if (ptr == 0u || byte_offset + 2u > DISP16_GDIINFO_SIZE) {
        return 0u;
    }
    p = (uint8_t *)(uintptr_t)(ptr + byte_offset);
    write_u16le(p, value);
    return 1u;
}

WASM_EXPORT uint32_t disp16_gdiinfo_validate(uint32_t ptr, uint32_t buf_len) {
    const uint8_t *p;
    uint32_t err = 0u;
    uint32_t ver;
    uint32_t tech;
    uint32_t ax, ay, axy, max_leg;

    if (ptr == 0u || buf_len < DISP16_GDIINFO_SIZE) {
        return GDI_ERR_SIZE;
    }
    p = (const uint8_t *)(uintptr_t)ptr;

    ver = read_u16le(p + GDI_DP_VERSION);
    if (ver != 0x0100u && ver != 0x0200u && ver != 0x0300u &&
        ver != 0x030Au && ver != 0x0400u) {
        err |= GDI_ERR_VERSION;
    }

    tech = read_u16le(p + GDI_DP_TECHNOLOGY);
    if (tech > DT_DISPFILE) {
        err |= GDI_ERR_TECHNOLOGY;
    }

    if (read_u16le(p + GDI_DP_HORZ_RES) == 0u || read_u16le(p + GDI_DP_VERT_RES) == 0u) {
        err |= GDI_ERR_RESOLUTION;
    }

    if (read_u16le(p + GDI_DP_BITS_PIXEL) == 0u || read_u16le(p + GDI_DP_PLANES) == 0u) {
        err |= GDI_ERR_COLOR_FORMAT;
    }

    if (read_u16le(p + GDI_DP_LOG_PIXELS_X) == 0u || read_u16le(p + GDI_DP_LOG_PIXELS_Y) == 0u) {
        err |= GDI_ERR_LOG_DPI;
    }

    if (read_u16le(p + GDI_DP_CLIP) > CP_RECTANGLE) {
        err |= GDI_ERR_CLIP;
    }

    if ((read_u16le(p + GDI_DP_TEXT) & TC_RESERVED) != 0u) {
        err |= GDI_ERR_TEXT_RESERVED;
    }

    ax = read_u16le(p + GDI_DP_ASPECT_X);
    ay = read_u16le(p + GDI_DP_ASPECT_Y);
    axy = read_u16le(p + GDI_DP_ASPECT_XY);
    max_leg = (ax > ay) ? ax : ay;
    if (max_leg != 0u && axy < max_leg) {
        err |= GDI_ERR_ASPECT;
    }

    return err;
}

WASM_EXPORT uint32_t disp16_gdiinfo_set_caps(
    uint32_t ptr,
    uint32_t curves,
    uint32_t lines,
    uint32_t polygons,
    uint32_t text,
    uint32_t raster
) {
    uint8_t *p;
    if (ptr == 0u) {
        return 0u;
    }
    p = (uint8_t *)(uintptr_t)ptr;
    write_u16le(p + GDI_DP_CURVES, curves);
    write_u16le(p + GDI_DP_LINES, lines);
    write_u16le(p + GDI_DP_POLYGONALS, polygons);
    write_u16le(p + GDI_DP_TEXT, text);
    write_u16le(p + GDI_DP_RASTER, raster);
    return 1u;
}

WASM_EXPORT uint32_t disp16_gdiinfo_check_cap(uint32_t ptr, uint32_t field_id, uint32_t mask) {
    const uint8_t *p;
    uint32_t offset;
    uint32_t val;

    if (ptr == 0u) {
        return 0u;
    }
    switch (field_id) {
        case GDI_CAP_CURVES:     offset = GDI_DP_CURVES;     break;
        case GDI_CAP_LINES:      offset = GDI_DP_LINES;      break;
        case GDI_CAP_POLYGONALS: offset = GDI_DP_POLYGONALS; break;
        case GDI_CAP_TEXT:       offset = GDI_DP_TEXT;       break;
        case GDI_CAP_CLIP:       offset = GDI_DP_CLIP;       break;
        case GDI_CAP_RASTER:     offset = GDI_DP_RASTER;     break;
        case GDI_CAP_CAPS1:      offset = GDI_DP_CAPS1;      break;
        default:                 return 0u;
    }
    p = (const uint8_t *)(uintptr_t)ptr;
    val = read_u16le(p + offset);
    return ((val & mask) == mask) ? 1u : 0u;
}

/* ---- PDEVICE / BITMAP stride & huge-bitmap calculator (gdidefs.inc) ---- */

WASM_EXPORT uint32_t disp16_bitmap_size(void) {
    return DISP16_BITMAP_SIZE;
}

WASM_EXPORT uint32_t disp16_bitmap_width_bytes(uint32_t width, uint32_t bpp) {
    /* Win16 BITMAP scanlines are always WORD-aligned (multiple of 2 bytes). */
    return (((width * bpp) + 15u) >> 4) << 1;
}

WASM_EXPORT uint32_t disp16_bitmap_plane_size(uint32_t width, uint32_t height, uint32_t bpp) {
    return disp16_bitmap_width_bytes(width, bpp) * height;
}

WASM_EXPORT uint32_t disp16_bitmap_scan_segment(uint32_t width_bytes) {
    if (width_bytes == 0u) {
        return 0u;
    }
    return DISP16_SEGMENT_LIMIT / width_bytes;
}

WASM_EXPORT uint32_t disp16_bitmap_fill_bytes(uint32_t width_bytes, uint32_t scan_segment) {
    uint32_t used = width_bytes * scan_segment;
    if (used >= DISP16_SEGMENT_LIMIT) {
        return 0u;
    }
    return DISP16_SEGMENT_LIMIT - used;
}

WASM_EXPORT uint32_t disp16_bitmap_is_huge(
    uint32_t width,
    uint32_t height,
    uint32_t planes,
    uint32_t bpp
) {
    uint32_t width_bytes = disp16_bitmap_width_bytes(width, bpp);
    uint32_t plane_bytes = width_bytes * height;
    if (width_bytes == 0u || height == 0u || planes == 0u) {
        return 0u;
    }
    if (plane_bytes > DISP16_SEGMENT_LIMIT) {
        return 1u;
    }
    if (planes > (DISP16_SEGMENT_LIMIT / plane_bytes)) {
        return 1u;
    }
    return ((plane_bytes * planes) > DISP16_SEGMENT_LIMIT) ? 1u : 0u;
}

WASM_EXPORT uint32_t disp16_bitmap_encode(
    uint32_t out_ptr,
    uint32_t bm_type,
    uint32_t width,
    uint32_t height,
    uint32_t planes,
    uint32_t bpp,
    uint32_t bits_ptr
) {
    uint8_t *p;
    uint32_t width_bytes;
    uint32_t width_planes;
    uint32_t seg_index = 0u;
    uint32_t scan_seg = 0u;
    uint32_t fill_bytes = 0u;

    if (out_ptr == 0u || width == 0u || height == 0u || planes == 0u || bpp == 0u) {
        return 0u;
    }

    width_bytes = disp16_bitmap_width_bytes(width, bpp);
    width_planes = width_bytes * height;

    if (disp16_bitmap_is_huge(width, height, planes, bpp) != 0u) {
        seg_index = DISP16_WIN16_AHINCR;
        scan_seg = disp16_bitmap_scan_segment(width_bytes);
        fill_bytes = disp16_bitmap_fill_bytes(width_bytes, scan_seg);
    }

    p = (uint8_t *)(uintptr_t)out_ptr;
    zero_bytes(p, DISP16_BITMAP_SIZE);
    write_u16le(p + 0x00u, bm_type);
    write_u16le(p + 0x02u, width);
    write_u16le(p + 0x04u, height);
    write_u16le(p + 0x06u, width_bytes);
    p[0x08u] = (uint8_t)(planes & 0xFFu);
    p[0x09u] = (uint8_t)(bpp & 0xFFu);
    write_u32le(p + 0x0Au, bits_ptr);
    write_u32le(p + 0x0Eu, width_planes);
    write_u32le(p + 0x12u, 0u); /* bmlpPDevice */
    write_u16le(p + 0x16u, seg_index);
    write_u16le(p + 0x18u, scan_seg);
    write_u16le(p + 0x1Au, fill_bytes);

    return DISP16_BITMAP_SIZE;
}

WASM_EXPORT uint32_t disp16_bitmap_offset_of_pixel(
    uint32_t width_bytes,
    uint32_t height,
    uint32_t bpp,
    uint32_t x,
    uint32_t y,
    uint32_t plane
) {
    uint32_t plane_bytes = width_bytes * height;
    uint32_t bit_x = x * bpp;
    return (plane * plane_bytes) + (y * width_bytes) + (bit_x >> 3);
}

WASM_EXPORT uint32_t disp16_rop3_eval(
    uint8_t rop_index,
    uint32_t src,
    uint32_t dst,
    uint32_t pat
) {
    uint32_t out = 0u;
    uint32_t bit;
    for (bit = 0u; bit < 32u; bit++) {
        uint32_t s = (src >> bit) & 1u;
        uint32_t d = (dst >> bit) & 1u;
        uint32_t p = (pat >> bit) & 1u;
        uint32_t idx = (p << 2) | (s << 1) | d;
        if (((uint32_t)rop_index >> idx) & 1u) {
            out |= (1u << bit);
        }
    }
    return out;
}

/* ---- Palette lookup & Euclidean nearest matching ---- */

WASM_EXPORT uint32_t disp16_pal_get_rgb(uint32_t index, uint32_t pal_mode) {
    if (pal_mode == 0u) {
        if (index >= 16u) {
            return 0u;
        }
        return g_vga16_palette[index];
    }
    if (index >= 20u) {
        return 0u;
    }
    return g_sys20_palette[index];
}

WASM_EXPORT uint32_t disp16_pal_distance_sq(uint32_t rgb1, uint32_t rgb2) {
    int32_t dr = (int32_t)(rgb1 & 0xFFu) - (int32_t)(rgb2 & 0xFFu);
    int32_t dg = (int32_t)((rgb1 >> 8) & 0xFFu) - (int32_t)((rgb2 >> 8) & 0xFFu);
    int32_t db = (int32_t)((rgb1 >> 16) & 0xFFu) - (int32_t)((rgb2 >> 16) & 0xFFu);
    return (uint32_t)(dr * dr + dg * dg + db * db);
}

WASM_EXPORT uint32_t disp16_pal_match_nearest(
    uint8_t r,
    uint8_t g,
    uint8_t b,
    uint32_t pal_mode
) {
    uint32_t target = (uint32_t)r | ((uint32_t)g << 8) | ((uint32_t)b << 16);
    const uint32_t *table = (pal_mode == 0u) ? g_vga16_palette : g_sys20_palette;
    uint32_t count = (pal_mode == 0u) ? 16u : 20u;
    uint32_t best_idx = 0u;
    uint32_t best_dist = 0xFFFFFFFFu;
    uint32_t i;

    for (i = 0u; i < count; i++) {
        uint32_t d = disp16_pal_distance_sq(target, table[i]);
        if (d < best_dist) {
            best_dist = d;
            best_idx = i;
            if (d == 0u) {
                break;
            }
        }
    }
    return best_idx;
}

WASM_EXPORT uint32_t disp16_pal_rgb_to_sys_index(uint8_t r, uint8_t g, uint8_t b) {
    uint32_t idx = disp16_pal_match_nearest(r, g, b, 1u);
    return (idx < 10u) ? idx : (idx + 236u); /* 10..19 -> 246..255 */
}

WASM_EXPORT uint32_t disp16_pal_match_buffer(
    uint32_t rgb_ptr,
    uint32_t count,
    uint32_t out_ptr,
    uint32_t pal_mode
) {
    const uint8_t *in_p;
    uint8_t *out_p;
    uint32_t i;

    if (rgb_ptr == 0u || out_ptr == 0u) {
        return 0u;
    }
    in_p = (const uint8_t *)(uintptr_t)rgb_ptr;
    out_p = (uint8_t *)(uintptr_t)out_ptr;
    for (i = 0u; i < count; i++) {
        uint32_t color = read_u32le(in_p + (i * 4u));
        uint8_t r = (uint8_t)(color & 0xFFu);
        uint8_t g = (uint8_t)((color >> 8) & 0xFFu);
        uint8_t b = (uint8_t)((color >> 16) & 0xFFu);
        out_p[i] = (uint8_t)disp16_pal_match_nearest(r, g, b, pal_mode);
    }
    return count;
}

/* ---- CURSORSHAPE hotspot & AND/XOR mask byte-offset calculator (windefs.inc) ---- */

WASM_EXPORT uint32_t disp16_cursor_header_size(void) {
    return DISP16_CURSOR_HDR_SIZE;
}

WASM_EXPORT uint32_t disp16_cursor_mask_width_bytes(uint32_t width) {
    /* 1bpp mask row aligned to WORD boundary. */
    return ((width + 15u) >> 4) << 1;
}

WASM_EXPORT uint32_t disp16_cursor_mask_size(uint32_t width, uint32_t height, uint32_t bpp) {
    return disp16_bitmap_width_bytes(width, bpp) * height;
}

WASM_EXPORT uint32_t disp16_cursor_and_offset(void) {
    return DISP16_CURSOR_HDR_SIZE;
}

WASM_EXPORT uint32_t disp16_cursor_xor_offset(uint32_t height, uint32_t width_bytes) {
    return DISP16_CURSOR_HDR_SIZE + (height * width_bytes);
}

WASM_EXPORT uint32_t disp16_cursor_total_size(uint32_t height, uint32_t width_bytes) {
    return DISP16_CURSOR_HDR_SIZE + (2u * height * width_bytes);
}

WASM_EXPORT uint32_t disp16_cursor_encode(
    uint32_t out_ptr,
    uint32_t hot_x,
    uint32_t hot_y,
    uint32_t width,
    uint32_t height,
    uint32_t color
) {
    uint8_t *p;
    uint32_t width_bytes;

    if (out_ptr == 0u || width == 0u || height == 0u) {
        return 0u;
    }

    width_bytes = disp16_cursor_mask_width_bytes(width);
    p = (uint8_t *)(uintptr_t)out_ptr;
    zero_bytes(p, DISP16_CURSOR_HDR_SIZE);
    write_u16le(p + 0x00u, hot_x);
    write_u16le(p + 0x02u, hot_y);
    write_u16le(p + 0x04u, width);
    write_u16le(p + 0x06u, height);
    write_u16le(p + 0x08u, width_bytes);
    write_u16le(p + 0x0Au, color);

    return disp16_cursor_total_size(height, width_bytes);
}

WASM_EXPORT uint32_t disp16_cursor_hotspot_origin(
    uint32_t ptr,
    uint32_t screen_x,
    uint32_t screen_y
) {
    const uint8_t *p;
    int32_t ox;
    int32_t oy;

    if (ptr == 0u) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)ptr;
    ox = (int32_t)screen_x - (int32_t)read_u16le(p + 0x00u);
    oy = (int32_t)screen_y - (int32_t)read_u16le(p + 0x02u);
    return (((uint32_t)oy & 0xFFFFu) << 16) | ((uint32_t)ox & 0xFFFFu);
}

WASM_EXPORT uint32_t disp16_cursor_mask_byte_offset(
    uint32_t is_xor,
    uint32_t height,
    uint32_t width_bytes,
    uint32_t x,
    uint32_t y
) {
    uint32_t base = (is_xor != 0u)
        ? disp16_cursor_xor_offset(height, width_bytes)
        : disp16_cursor_and_offset();
    return base + (y * width_bytes) + (x >> 3);
}

WASM_EXPORT uint32_t disp16_cursor_mask_bit(uint32_t x) {
    return 0x80u >> (x & 7u);
}

/* ---- Escape code classifier (gdidefs.inc / windows.h) ---- */

WASM_EXPORT uint32_t disp16_escape_classify(uint32_t esc_code) {
    switch (esc_code) {
        case ESC_QUERYESCSUPPORT:
            return ESC_CLS_QUERY | ESC_CLS_DISPLAY_SUPP;
        case ESC_NEWFRAME:
        case ESC_ABORTDOC:
        case ESC_SETABORTPROC:
        case ESC_STARTDOC:
        case ESC_ENDDOC:
            return ESC_CLS_DOC_CONTROL;
        case ESC_GETPHYSPAGESIZE:
        case ESC_GETSCALINGFACTOR:
            return ESC_CLS_PAGE_METRIC | ESC_CLS_DISPLAY_SUPP;
        case ESC_GETPRINTINGOFFSET:
            return ESC_CLS_PAGE_METRIC;
        case ESC_NEXTBAND:
        case ESC_BANDINFO:
            return ESC_CLS_BANDING;
        case ESC_SETCOLORTABLE:
        case ESC_GETCOLORTABLE:
            return ESC_CLS_COLOR;
        case ESC_PASSTHROUGH:
        case ESC_POSTSCRIPT_DATA:
        case ESC_POSTSCRIPT_IGNORE:
            return ESC_CLS_PASSTHROUGH;
        case ESC_MOUSETRAILS:
        case ESC_EXTTEXTOUT:
        case ESC_STRETCHBLT:
            return ESC_CLS_DISPLAY_SUPP;
        default:
            return ESC_CLS_UNKNOWN;
    }
}

WASM_EXPORT uint32_t disp16_escape_is_supported(uint32_t esc_code) {
    return ((disp16_escape_classify(esc_code) & ESC_CLS_DISPLAY_SUPP) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t disp16_escape_is_printer_doc(uint32_t esc_code) {
    return ((disp16_escape_classify(esc_code) & ESC_CLS_DOC_CONTROL) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t disp16_escape_needs_output(uint32_t esc_code) {
    switch (esc_code) {
        case ESC_GETPHYSPAGESIZE:
        case ESC_GETPRINTINGOFFSET:
        case ESC_GETSCALINGFACTOR:
        case ESC_GETCOLORTABLE:
        case ESC_GETTECHNOLOGY:
            return 1u;
        default:
            return 0u;
    }
}
