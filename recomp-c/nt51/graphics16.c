/*
 * NT 5.1 (Windows XP SP1) DOS GRAPHICS core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/graphics/grparms.asm:
 *       Command-line syntax:
 *         GRAPHICS {prt_type {profile}} {/R} {/B} {[/LCD | /PRINTBOX:id]}
 *       Switch flags (lines 136-139):
 *         GOT_R        EQU 1  (/R reverse black/white)
 *         GOT_B        EQU 2  (/B print background color)
 *         GOT_LCD      EQU 4  (/LCD printbox id "LCD")
 *         GOT_PRINTBOX EQU 8  (/PB:id or /PRINTBOX:id)
 *       Validation: /LCD and /PRINTBOX are mutually exclusive
 *       (BAD_COMBINATION / BAD_COMBINATION2); duplicate switches rejected.
 *   - base/mvdm/dos/v86/cmd/graphics/graphics.pro:
 *       Printer profiles: HPDEFAULT, DESKJET/LASERJETII, LASERJET, PAINTJET,
 *       QUIETJET, QUIETJETPLUS, RUGGEDWRITER, RUGGEDWRITERWIDE, THINKJET,
 *       GRAPHICS/THERMAL, COLOR8, COLOR4, GRAPHICSWIDE, COLOR1.
 *       DISPLAYMODE groups:
 *         4,5,13,19 -> 320x200 (CGA 4-color / VGA 256-color)
 *         6,14      -> 640x200 (CGA 2-color / EGA)
 *         15,16     -> 640x350 (EGA 16-color)
 *         17,18     -> 640x480 (VGA 16-color)
 *       PRINTBOX <STD|LCD>, box_w, box_h [, ROTATE] definitions per printer
 *       and display mode.
 *       ESC L / ESC * b <count> W graphics band commands.
 *   - base/mvdm/dos/v86/cmd/graphics/grbwprt.asm:
 *       8-bit vertical print-head column packing (8 rows packed into one
 *       printer byte, top row in MSB).
 *   - base/mvdm/dos/v86/cmd/graphics/grpattrn.asm:
 *       TAB_DIRECTORY (7 pattern tables: 4x2, 4x4, 6x2, 8x2, 6x4, 8x4, 8x6)
 *       mapping 6-bit intensity (0..63) to monochrome dot patterns where
 *       0 = solid black (all dots set) and 63 = white (no dots set).
 *
 * Freestanding rules:
 *   - Zero imports (no libc, no memcpy/memset/__multi3).
 *   - Static buffers and static byte loops (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Printer type identifiers (graphics.pro) ---- */

#define G16_PRT_UNKNOWN          0u
#define G16_PRT_COLOR1           1u  /* 5182 with black ribbon */
#define G16_PRT_COLOR4           2u  /* 5182 RGB ribbon */
#define G16_PRT_COLOR8           3u  /* 5182 CMY ribbon */
#define G16_PRT_GRAPHICS         4u  /* 5152, 4201, 4202(8"), THERMAL */
#define G16_PRT_GRAPHICSWIDE     5u  /* 4202(13.5"), 5201-002(13.5") */
#define G16_PRT_LASERJET         6u  /* HP LaserJet 75 dpi */
#define G16_PRT_LASERJETII       7u  /* HP LaserJet II / DeskJet */
#define G16_PRT_PAINTJET         8u  /* HP PaintJet */
#define G16_PRT_QUIETJET         9u  /* HP QuietJet */
#define G16_PRT_THINKJET         10u /* HP ThinkJet */
#define G16_PRT_HPDEFAULT        11u /* HPDEFAULT fallback */
#define G16_PRT_QUIETJETPLUS     12u /* HP QuietJet Plus */
#define G16_PRT_RUGGEDWRITER     13u /* HP RuggedWriter */
#define G16_PRT_RUGGEDWRITERWIDE 14u /* HP RuggedWriter Wide */

/* ---- Switch flags matching grparms.asm lines 136-139 ---- */

#define G16_SW_NONE              0u
#define G16_SW_REVERSE           1u  /* GOT_R */
#define G16_SW_BACKGROUND        2u  /* GOT_B */
#define G16_SW_LCD               4u  /* GOT_LCD */
#define G16_SW_PRINTBOX          8u  /* GOT_PRINTBOX */

/* ---- Print-box identifiers (graphics.pro / grparms.asm) ---- */

#define G16_PB_UNKNOWN           0u
#define G16_PB_STD               1u
#define G16_PB_LCD               2u

/* ---- Command-line parse status codes ---- */

#define G16_OK                   0u
#define G16_ERR_NULL             1u
#define G16_ERR_BAD_SWITCH       2u
#define G16_ERR_DUPLICATE        3u
#define G16_ERR_CONFLICT_LCD_PB  4u
#define G16_ERR_BAD_PRINTBOX     5u
#define G16_ERR_BAD_PRINTER      6u
#define G16_ERR_OVERFLOW         7u

/* ---- Video modes matching graphics.pro DISPLAYMODE groups ---- */

#define G16_MODE_CGA_320x200_4   4u  /* 320x200, 2 bpp (also 5) */
#define G16_MODE_CGA_640x200_2   6u  /* 640x200, 1 bpp (also 14) */
#define G16_MODE_EGA_640x350_16  16u /* 640x350, 4 bpp (also 15) */
#define G16_MODE_VGA_640x480_16  18u /* 640x480, 4 bpp (also 17) */
#define G16_MODE_VGA_320x200_256 19u /* 320x200, 8 bpp (also 13) */

/* ---- Band packing & escape command modes ---- */

#define G16_ESC_K                0u  /* ESC 'K' nL nH <data> (60 dpi) */
#define G16_ESC_L                1u  /* ESC 'L' nL nH <data> (120 dpi, IBM/Epson) */
#define G16_ESC_STAR             2u  /* ESC '*' m nL nH <data> */

/* ---- Static buffers (keep stack tiny for wasm32) ---- */

#define G16_IO_BUF_CAP           2048u
#define G16_BAND_BUF_CAP         1024u

static uint8_t g16_io_buf[G16_IO_BUF_CAP];
static uint8_t g16_band_buf[G16_BAND_BUF_CAP];

static uint32_t g16_last_printer = G16_PRT_UNKNOWN;
static uint32_t g16_last_switches = G16_SW_NONE;
static uint32_t g16_last_printbox = G16_PB_STD;
static uint32_t g16_last_status = G16_OK;

/* ---- Internal freestanding helpers ---- */

static uint8_t g16_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - (uint8_t)('a' - 'A'));
    }
    return c;
}

static uint32_t g16_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n');
}

static uint32_t g16_eq_ci(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (i < len && lit[i] != '\0') {
        if (g16_upper(s[i]) != g16_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static uint32_t g16_starts_with_ci(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len || g16_upper(s[i]) != g16_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static uint32_t g16_lit_len(const char *lit) {
    uint32_t n = 0u;
    while (lit[n] != '\0') {
        n++;
    }
    return n;
}

/* ---- Buffer accessors for JS / host callers ---- */

WASM_EXPORT uint8_t *graphics16_io_buf(void) {
    return g16_io_buf;
}

WASM_EXPORT uint32_t graphics16_io_buf_cap(void) {
    return G16_IO_BUF_CAP;
}

WASM_EXPORT uint8_t *graphics16_band_buf(void) {
    return g16_band_buf;
}

WASM_EXPORT uint32_t graphics16_band_buf_cap(void) {
    return G16_BAND_BUF_CAP;
}

WASM_EXPORT uint32_t graphics16_get_last_printer(void) {
    return g16_last_printer;
}

WASM_EXPORT uint32_t graphics16_get_last_switches(void) {
    return g16_last_switches;
}

WASM_EXPORT uint32_t graphics16_get_last_printbox(void) {
    return g16_last_printbox;
}

WASM_EXPORT uint32_t graphics16_get_last_status(void) {
    return g16_last_status;
}

/* ---- Printer type & switch classification (graphics.pro / grparms.asm) ---- */

WASM_EXPORT uint32_t graphics16_classify_printer(const uint8_t *name, uint32_t len) {
    if (!name || len == 0u) {
        return G16_PRT_UNKNOWN;
    }
    if (g16_eq_ci(name, len, "COLOR1")) return G16_PRT_COLOR1;
    if (g16_eq_ci(name, len, "COLOR4")) return G16_PRT_COLOR4;
    if (g16_eq_ci(name, len, "COLOR8")) return G16_PRT_COLOR8;
    if (g16_eq_ci(name, len, "GRAPHICS")) return G16_PRT_GRAPHICS;
    if (g16_eq_ci(name, len, "THERMAL")) return G16_PRT_GRAPHICS;
    if (g16_eq_ci(name, len, "GRAPHICSWIDE")) return G16_PRT_GRAPHICSWIDE;
    if (g16_eq_ci(name, len, "LASERJET")) return G16_PRT_LASERJET;
    if (g16_eq_ci(name, len, "LASERJETII")) return G16_PRT_LASERJETII;
    if (g16_eq_ci(name, len, "DESKJET")) return G16_PRT_LASERJETII;
    if (g16_eq_ci(name, len, "PAINTJET")) return G16_PRT_PAINTJET;
    if (g16_eq_ci(name, len, "QUIETJET")) return G16_PRT_QUIETJET;
    if (g16_eq_ci(name, len, "QUIETJETPLUS")) return G16_PRT_QUIETJETPLUS;
    if (g16_eq_ci(name, len, "THINKJET")) return G16_PRT_THINKJET;
    if (g16_eq_ci(name, len, "HPDEFAULT")) return G16_PRT_HPDEFAULT;
    if (g16_eq_ci(name, len, "RUGGEDWRITER")) return G16_PRT_RUGGEDWRITER;
    if (g16_eq_ci(name, len, "RUGGEDWRITERWIDE")) return G16_PRT_RUGGEDWRITERWIDE;
    return G16_PRT_UNKNOWN;
}

WASM_EXPORT uint32_t graphics16_classify_printbox(const uint8_t *id, uint32_t len) {
    if (!id || len == 0u) {
        return G16_PB_UNKNOWN;
    }
    if (g16_eq_ci(id, len, "STD")) return G16_PB_STD;
    if (g16_eq_ci(id, len, "LCD")) return G16_PB_LCD;
    return G16_PB_UNKNOWN;
}

WASM_EXPORT uint32_t graphics16_classify_switch(const uint8_t *tok, uint32_t len) {
    if (!tok || len < 2u || tok[0] != (uint8_t)'/') {
        return G16_SW_NONE;
    }
    if (g16_eq_ci(tok, len, "/R")) return G16_SW_REVERSE;
    if (g16_eq_ci(tok, len, "/B")) return G16_SW_BACKGROUND;
    if (g16_eq_ci(tok, len, "/LCD")) return G16_SW_LCD;
    if (g16_starts_with_ci(tok, len, "/PB:")) {
        if (len > 4u) return G16_SW_PRINTBOX;
        return G16_SW_NONE;
    }
    if (g16_starts_with_ci(tok, len, "/PRINTBOX:")) {
        if (len > 10u) return G16_SW_PRINTBOX;
        return G16_SW_NONE;
    }
    return G16_SW_NONE;
}

WASM_EXPORT uint32_t graphics16_printer_is_color(uint32_t printer_id) {
    return (printer_id == G16_PRT_COLOR4 || printer_id == G16_PRT_COLOR8) ? 1u : 0u;
}

/*
 * Parse a GRAPHICS command line:
 *   {prt_type} {/R} {/B} {[/LCD | /PB:STD|LCD | /PRINTBOX:STD|LCD]}
 * Writes parsed printer/switches/printbox to internal state (readable via
 * graphics16_get_last_* getters). Returns G16_OK or a G16_ERR_* code.
 */
WASM_EXPORT uint32_t graphics16_parse_cmdline(const uint8_t *cmd, uint32_t len) {
    uint32_t i = 0u;
    uint32_t printer = G16_PRT_UNKNOWN;
    uint32_t switches = G16_SW_NONE;
    uint32_t printbox = G16_PB_STD;
    uint32_t status = G16_OK;

    if (!cmd) {
        g16_last_status = G16_ERR_NULL;
        return G16_ERR_NULL;
    }

    while (i < len) {
        uint32_t start;
        uint32_t tlen;
        const uint8_t *tok;

        while (i < len && g16_is_space(cmd[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        start = i;
        while (i < len && !g16_is_space(cmd[i])) {
            i++;
        }
        tlen = i - start;
        tok = cmd + start;

        if (tok[0] == (uint8_t)'/') {
            if (g16_eq_ci(tok, tlen, "/R")) {
                if (switches & G16_SW_REVERSE) {
                    status = G16_ERR_DUPLICATE;
                    break;
                }
                switches |= G16_SW_REVERSE;
            } else if (g16_eq_ci(tok, tlen, "/B")) {
                if (switches & G16_SW_BACKGROUND) {
                    status = G16_ERR_DUPLICATE;
                    break;
                }
                switches |= G16_SW_BACKGROUND;
            } else if (g16_eq_ci(tok, tlen, "/LCD")) {
                if (switches & G16_SW_PRINTBOX) {
                    status = G16_ERR_CONFLICT_LCD_PB;
                    break;
                }
                if (switches & G16_SW_LCD) {
                    status = G16_ERR_DUPLICATE;
                    break;
                }
                switches |= G16_SW_LCD;
                printbox = G16_PB_LCD;
            } else if (g16_starts_with_ci(tok, tlen, "/PB:") ||
                       g16_starts_with_ci(tok, tlen, "/PRINTBOX:")) {
                uint32_t prefix_len;
                uint32_t pb;
                if (switches & G16_SW_LCD) {
                    status = G16_ERR_CONFLICT_LCD_PB;
                    break;
                }
                if (switches & G16_SW_PRINTBOX) {
                    status = G16_ERR_DUPLICATE;
                    break;
                }
                prefix_len = g16_starts_with_ci(tok, tlen, "/PRINTBOX:")
                                 ? g16_lit_len("/PRINTBOX:")
                                 : g16_lit_len("/PB:");
                pb = graphics16_classify_printbox(tok + prefix_len, tlen - prefix_len);
                if (pb == G16_PB_UNKNOWN) {
                    status = G16_ERR_BAD_PRINTBOX;
                    break;
                }
                switches |= G16_SW_PRINTBOX;
                printbox = pb;
            } else {
                status = G16_ERR_BAD_SWITCH;
                break;
            }
        } else {
            uint32_t p = graphics16_classify_printer(tok, tlen);
            if (p == G16_PRT_UNKNOWN) {
                status = G16_ERR_BAD_PRINTER;
                break;
            }
            if (printer != G16_PRT_UNKNOWN) {
                status = G16_ERR_DUPLICATE;
                break;
            }
            printer = p;
        }
    }

    g16_last_printer = printer;
    g16_last_switches = switches;
    g16_last_printbox = printbox;
    g16_last_status = status;
    return status;
}

/* ---- BT.601 RGB -> grayscale & Bayer ordered dithering ---- */

/*
 * Exact integer BT.601 luminance:
 *   Y = round(0.299 * R + 0.587 * G + 0.114 * B)
 * Range: 0..255.
 */
WASM_EXPORT uint32_t graphics16_rgb_to_gray(uint8_t r, uint8_t g, uint8_t b) {
    uint32_t sum = 299u * (uint32_t)r + 587u * (uint32_t)g + 114u * (uint32_t)b + 500u;
    uint32_t y = sum / 1000u;
    return (y > 255u) ? 255u : y;
}

/*
 * 2x2 Bayer matrix thresholds scaled to [0..255]:
 *   { { 0, 2 }, { 3, 1 } } -> v * 64 + 32 = { 32, 160, 224, 96 }
 */
static const uint8_t g16_bayer2x2[4] = {
    32u,  160u,
    224u, 96u
};

/*
 * 4x4 Bayer matrix thresholds scaled to [0..255]:
 *   { {  0,  8,  2, 10 },
 *     { 12,  4, 14,  6 },
 *     {  3, 11,  1,  9 },
 *     { 15,  7, 13,  5 } } -> v * 16 + 8
 */
static const uint8_t g16_bayer4x4[16] = {
    8u,   136u, 40u,  168u,
    200u, 72u,  232u, 104u,
    56u,  184u, 24u,  152u,
    248u, 120u, 216u, 88u
};

/*
 * Dither a grayscale sample (0..255) to a 1-bit printer dot (0 or 1).
 * In normal mode (reverse == 0), darker pixels (gray < threshold) produce
 * a printed dot (1), matching grpattrn.asm (0 = black/all dots, 63 = white).
 * In /R reverse mode (reverse != 0), brighter pixels produce a dot.
 */
WASM_EXPORT uint32_t graphics16_dither_bayer2x2(uint8_t gray, uint32_t x, uint32_t y, uint8_t reverse) {
    uint32_t idx = ((y & 1u) << 1) | (x & 1u);
    uint32_t dot = ((uint32_t)gray < (uint32_t)g16_bayer2x2[idx]) ? 1u : 0u;
    return reverse ? (dot ^ 1u) : dot;
}

WASM_EXPORT uint32_t graphics16_dither_bayer4x4(uint8_t gray, uint32_t x, uint32_t y, uint8_t reverse) {
    uint32_t idx = ((y & 3u) << 2) | (x & 3u);
    uint32_t dot = ((uint32_t)gray < (uint32_t)g16_bayer4x4[idx]) ? 1u : 0u;
    return reverse ? (dot ^ 1u) : dot;
}

/*
 * Convert an RGB24 buffer (3 bytes per pixel) directly to a 1-bit monochrome
 * byte map (0 or 1 per pixel) using BT.601 grayscale and Bayer ordered dither.
 * mode: 2 = 2x2 Bayer, anything else = 4x4 Bayer.
 * Returns number of pixels written, or 0 on invalid arguments.
 */
WASM_EXPORT uint32_t graphics16_dither_rgb_buf(const uint8_t *rgb,
                                               uint32_t width,
                                               uint32_t height,
                                               uint8_t *out_dots,
                                               uint8_t mode,
                                               uint8_t reverse) {
    uint32_t x;
    uint32_t y;
    uint32_t idx = 0u;

    if (!rgb || !out_dots || width == 0u || height == 0u) {
        return 0u;
    }

    for (y = 0u; y < height; y++) {
        for (x = 0u; x < width; x++) {
            uint32_t p = idx * 3u;
            uint8_t gray = (uint8_t)graphics16_rgb_to_gray(rgb[p], rgb[p + 1u], rgb[p + 2u]);
            uint32_t dot = (mode == 2u)
                               ? graphics16_dither_bayer2x2(gray, x, y, reverse)
                               : graphics16_dither_bayer4x4(gray, x, y, reverse);
            out_dots[idx] = (uint8_t)dot;
            idx++;
        }
    }
    return idx;
}

/*
 * Real NT 5.1 grpattrn.asm PAT_4X2 intensity table (lines 80-90):
 * Each entry packs max_intensity (0..63) and four 2-bit columns.
 */
static const uint8_t g16_pat4x2_max[8] = { 5u, 13u, 20u, 28u, 36u, 47u, 58u, 63u };
static const uint8_t g16_pat4x2_cols[8][4] = {
    { 3u, 3u, 3u, 3u }, /* 11 11 11 11 */
    { 3u, 2u, 1u, 3u }, /* 11 10 01 11 */
    { 2u, 3u, 1u, 2u }, /* 10 11 01 10 */
    { 2u, 1u, 1u, 2u }, /* 10 01 01 10 */
    { 2u, 0u, 1u, 2u }, /* 10 00 01 10 */
    { 2u, 0u, 1u, 0u }, /* 10 00 01 00 */
    { 2u, 0u, 0u, 0u }, /* 10 00 00 00 */
    { 0u, 0u, 0u, 0u }  /* 00 00 00 00 */
};

/* Return 1 of 4 column bytes from NT 5.1 PAT_4X2 for a 0..63 intensity. */
WASM_EXPORT uint32_t graphics16_pat4x2_col(uint8_t intensity6, uint32_t col) {
    uint32_t i;
    uint32_t level = 7u;
    if (intensity6 > 63u) {
        intensity6 = 63u;
    }
    for (i = 0u; i < 8u; i++) {
        if ((uint32_t)intensity6 <= (uint32_t)g16_pat4x2_max[i]) {
            level = i;
            break;
        }
    }
    return (uint32_t)g16_pat4x2_cols[level][col & 3u];
}

/* ---- 8-row vertical escape-band dot-column packer (grbwprt.asm) ---- */

/*
 * Pack up to 8 monochrome rows (each `width` bytes, 0 = white, nonzero = dot)
 * into `width` printer column bytes.
 * Bit layout: bit 7 (0x80) = row 0 (top), ..., bit 0 (0x01) = row 7 (bottom).
 * Returns the number of column bytes written (`width`), or 0 on invalid input.
 */
WASM_EXPORT uint32_t graphics16_pack_band8(const uint8_t *rows,
                                           uint32_t width,
                                           uint32_t num_rows,
                                           uint8_t *out_cols) {
    uint32_t x;
    uint32_t r;

    if (!rows || !out_cols || width == 0u || num_rows == 0u) {
        return 0u;
    }
    if (num_rows > 8u) {
        num_rows = 8u;
    }

    for (x = 0u; x < width; x++) {
        uint8_t byte_val = 0u;
        for (r = 0u; r < num_rows; r++) {
            if (rows[r * width + x] != 0u) {
                byte_val |= (uint8_t)(0x80u >> r);
            }
        }
        out_cols[x] = byte_val;
    }
    return width;
}

/*
 * Emit a complete 8-row vertical printer escape-band command into `out_buf`:
 *   esc_mode == G16_ESC_K    : ESC 'K' nL nH <cols...>
 *   esc_mode == G16_ESC_L    : ESC 'L' nL nH <cols...>
 *   esc_mode == G16_ESC_STAR : ESC '*' density nL nH <cols...>
 * Returns total bytes written (header + `width`), or 0 if buffer too small.
 */
WASM_EXPORT uint32_t graphics16_emit_esc_band(const uint8_t *rows,
                                              uint32_t width,
                                              uint32_t num_rows,
                                              uint8_t esc_mode,
                                              uint8_t density,
                                              uint8_t *out_buf,
                                              uint32_t out_cap) {
    uint32_t hdr_len;
    uint32_t total;

    if (!rows || !out_buf || width == 0u || width > 65535u) {
        return 0u;
    }

    if (esc_mode == G16_ESC_STAR) {
        hdr_len = 5u;
    } else {
        hdr_len = 4u;
    }
    total = hdr_len + width;
    if (total > out_cap) {
        return 0u;
    }

    out_buf[0] = 27u; /* ESC */
    if (esc_mode == G16_ESC_STAR) {
        out_buf[1] = (uint8_t)'*';
        out_buf[2] = density;
        out_buf[3] = (uint8_t)(width & 0xFFu);
        out_buf[4] = (uint8_t)((width >> 8) & 0xFFu);
    } else if (esc_mode == G16_ESC_K) {
        out_buf[1] = (uint8_t)'K';
        out_buf[2] = (uint8_t)(width & 0xFFu);
        out_buf[3] = (uint8_t)((width >> 8) & 0xFFu);
    } else {
        out_buf[1] = (uint8_t)'L';
        out_buf[2] = (uint8_t)(width & 0xFFu);
        out_buf[3] = (uint8_t)((width >> 8) & 0xFFu);
    }

    if (graphics16_pack_band8(rows, width, num_rows, out_buf + hdr_len) == 0u) {
        return 0u;
    }
    return total;
}

/* ---- Video mode print-box aspect-ratio scaler (graphics.pro) ---- */

static uint32_t g16_mode_group(uint32_t mode) {
    switch (mode) {
        case 4u:
        case 5u:
        case 13u:
        case 19u:
            return 0u; /* 320x200 */
        case 6u:
        case 14u:
            return 1u; /* 640x200 */
        case 15u:
        case 16u:
            return 2u; /* 640x350 */
        case 17u:
        case 18u:
            return 3u; /* 640x480 */
        default:
            return 0xFFFFFFFFu;
    }
}

WASM_EXPORT uint32_t graphics16_mode_width(uint32_t mode) {
    uint32_t g = g16_mode_group(mode);
    if (g == 0u) return 320u;
    if (g >= 1u && g <= 3u) return 640u;
    return 0u;
}

WASM_EXPORT uint32_t graphics16_mode_height(uint32_t mode) {
    uint32_t g = g16_mode_group(mode);
    if (g == 0u || g == 1u) return 200u;
    if (g == 2u) return 350u;
    if (g == 3u) return 480u;
    return 0u;
}

WASM_EXPORT uint32_t graphics16_mode_bpp(uint32_t mode) {
    switch (mode) {
        case 4u:
        case 5u:
            return 2u;
        case 6u:
            return 1u;
        case 13u:
        case 14u:
        case 15u:
        case 16u:
        case 17u:
        case 18u:
            return 4u;
        case 19u:
            return 8u;
        default:
            return 0u;
    }
}

/*
 * Pack NT 5.1 PRINTBOX parameters (box_w, box_h, rotate) for a given
 * (printer_id, video_mode, printbox_id) straight from graphics.pro:
 *   return value = box_w | (box_h << 8) | (rotate << 16)
 * Returns 0 if mode or printer/LCD combination is unsupported.
 */
WASM_EXPORT uint32_t graphics16_get_printbox(uint32_t printer_id,
                                             uint32_t mode,
                                             uint32_t printbox_id) {
    uint32_t g = g16_mode_group(mode);
    uint32_t bw = 0u;
    uint32_t bh = 0u;
    uint32_t rot = 0u;

    if (g == 0xFFFFFFFFu) {
        return 0u;
    }

    if (printbox_id == G16_PB_LCD) {
        /* graphics.pro: LCD only defined for GRAPHICS/THERMAL and COLOR1 on 320x200/640x200 */
        if (printer_id == G16_PRT_GRAPHICS || printer_id == G16_PRT_COLOR1) {
            if (g == 0u) {
                bw = 2u; bh = 2u; rot = 1u;
            } else if (g == 1u) {
                bw = 2u; bh = 1u; rot = 1u;
            } else {
                return 0u;
            }
            return bw | (bh << 8) | (rot << 16);
        }
        return 0u;
    }

    switch (printer_id) {
        case G16_PRT_HPDEFAULT:
            if (g == 0u) { bw = 2u; bh = 2u; rot = 1u; }
            else if (g == 1u) { bw = 2u; bh = 1u; rot = 1u; }
            else { bw = 2u; bh = 1u; rot = 0u; }
            break;
        case G16_PRT_LASERJETII:
            if (g == 0u) { bw = 4u; bh = 3u; rot = 1u; }
            else if (g == 1u) { bw = 4u; bh = 2u; rot = 1u; }
            else { bw = 2u; bh = 2u; rot = 1u; }
            break;
        case G16_PRT_LASERJET:
            if (g == 0u) { bw = 2u; bh = 2u; rot = 1u; }
            else { bw = 2u; bh = 1u; rot = 1u; }
            break;
        case G16_PRT_PAINTJET:
            if (g == 0u) { bw = 4u; bh = 3u; rot = 1u; }
            else if (g == 1u) { bw = 4u; bh = 2u; rot = 1u; }
            else if (g == 2u) { bw = 4u; bh = 3u; rot = 1u; }
            else { bw = 2u; bh = 2u; rot = 1u; }
            break;
        case G16_PRT_QUIETJET:
            if (g == 0u) { bw = 4u; bh = 3u; rot = 1u; }
            else if (g == 1u) { bw = 2u; bh = 2u; rot = 0u; }
            else { bw = 2u; bh = 1u; rot = 0u; }
            break;
        case G16_PRT_QUIETJETPLUS:
            if (g == 0u) { bw = 4u; bh = 3u; rot = 1u; }
            else if (g == 1u) { bw = 4u; bh = 1u; rot = 1u; }
            else if (g == 2u) { bw = 4u; bh = 3u; rot = 0u; }
            else { bw = 2u; bh = 2u; rot = 0u; }
            break;
        case G16_PRT_RUGGEDWRITER:
            if (g == 0u) { bw = 4u; bh = 3u; rot = 1u; }
            else if (g == 1u) { bw = 4u; bh = 2u; rot = 1u; }
            else if (g == 2u) { bw = 2u; bh = 1u; rot = 1u; }
            else { bw = 2u; bh = 2u; rot = 1u; }
            break;
        case G16_PRT_RUGGEDWRITERWIDE:
            if (g == 0u) { bw = 4u; bh = 3u; rot = 1u; }
            else if (g == 1u) { bw = 4u; bh = 1u; rot = 1u; }
            else if (g == 2u) { bw = 2u; bh = 1u; rot = 1u; }
            else { bw = 2u; bh = 2u; rot = 1u; }
            break;
        case G16_PRT_THINKJET:
            if (g == 0u) { bw = 4u; bh = 2u; rot = 0u; }
            else if (g == 1u) { bw = 2u; bh = 2u; rot = 0u; }
            else { bw = 2u; bh = 1u; rot = 0u; }
            break;
        case G16_PRT_GRAPHICS:
            if (g == 0u) { bw = 4u; bh = 2u; rot = 1u; }
            else if (g == 1u) { bw = 4u; bh = 1u; rot = 1u; }
            else { bw = 2u; bh = 1u; rot = 1u; }
            break;
        case G16_PRT_GRAPHICSWIDE:
            if (g == 0u) { bw = 4u; bh = 3u; rot = 0u; }
            else if (g == 1u) { bw = 4u; bh = 1u; rot = 1u; }
            else if (g == 2u) { bw = 4u; bh = 2u; rot = 1u; }
            else { bw = 3u; bh = 2u; rot = 1u; }
            break;
        case G16_PRT_COLOR1:
        case G16_PRT_COLOR4:
        case G16_PRT_COLOR8:
            if (g == 0u) { bw = 4u; bh = 2u; rot = 1u; }
            else if (g == 1u) { bw = 4u; bh = 1u; rot = 1u; }
            else if (g == 2u) { bw = 3u; bh = 1u; rot = 1u; }
            else { bw = 2u; bh = 1u; rot = 0u; }
            break;
        default:
            return 0u;
    }

    return bw | (bh << 8) | (rot << 16);
}

/*
 * Compute scaled output dot dimensions for a video mode + printer printbox:
 *   out_dims[0] = out_width_dots
 *   out_dims[1] = out_height_dots
 *   out_dims[2] = box_w
 *   out_dims[3] = box_h
 *   out_dims[4] = rotated (0 or 1)
 * When rotated == 1, screen height maps across printer width and screen width
 * maps down printer height (matching grbwprt.asm landscape rotation).
 * Returns 1 on success, 0 on unsupported combination.
 */
WASM_EXPORT uint32_t graphics16_scale_printbox(uint32_t printer_id,
                                               uint32_t mode,
                                               uint32_t printbox_id,
                                               uint32_t *out_dims) {
    uint32_t src_w = graphics16_mode_width(mode);
    uint32_t src_h = graphics16_mode_height(mode);
    uint32_t pb = graphics16_get_printbox(printer_id, mode, printbox_id);
    uint32_t bw;
    uint32_t bh;
    uint32_t rot;

    if (!out_dims || src_w == 0u || src_h == 0u || pb == 0u) {
        return 0u;
    }

    bw = pb & 0xFFu;
    bh = (pb >> 8) & 0xFFu;
    rot = (pb >> 16) & 0xFFu;

    if (rot) {
        out_dims[0] = src_h * bw;
        out_dims[1] = src_w * bh;
    } else {
        out_dims[0] = src_w * bw;
        out_dims[1] = src_h * bh;
    }
    out_dims[2] = bw;
    out_dims[3] = bh;
    out_dims[4] = rot;
    return 1u;
}
