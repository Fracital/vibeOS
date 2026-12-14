/*
 * Reference C11 implementation of Windows XP (NT 5.1) gdi32.dll blitting and
 * ClearType subpixel rendering core.
 *
 * Self-contained C11 source modeling:
 *  - Authentic NT 5.1 Win32 GDI constants, WM_* paint/display messages,
 *    ID_* internal GDI object/operation identifiers, ROP2/ROP3 codes,
 *    StretchBlt modes, AlphaBlend BLENDFUNCTION flags, and ClearType
 *    font-smoothing constants
 *  - BitBlt: exact 256-ROP3 boolean truth-table evaluator (with fast paths
 *    for SRCCOPY, SRCINVERT, PATCOPY, MERGECOPY, DSTINVERT, BLACKNESS,
 *    WHITENESS, SRCAND, SRCPAINT, PATINVERT), 8x8 pattern brush tiling with
 *    SetBrushOrgEx origin offset, clip-rect intersection, and 4-quadrant
 *    overlap-safe self-blt traversal
 *  - PatBlt: exact pattern-only ROP3 fills
 *  - StretchBlt: BLACKONWHITE (STRETCH_ANDSCANS), WHITEONBLACK
 *    (STRETCH_ORSCANS), COLORONCOLOR (STRETCH_DELETESCANS), and HALFTONE
 *    (STRETCH_HALFTONE) bilinear magnification and box-filter minification,
 *    negative width/height mirroring, and ROP3 composition
 *  - GdiAlphaBlend (AlphaBlend): AC_SRC_OVER with constant alpha and
 *    AC_SRC_ALPHA premultiplied per-pixel alpha, exact Win32 parameter
 *    validation, and integrated scaling
 *  - GdiTransparentBlt (TransparentBlt): COLORREF color-keyed blt with scaling
 *  - ClearType 5-tap FIR subpixel filter ([1, 2, 3, 2, 1] / 9) over 3x
 *    horizontal oversampled glyph masks, RGB and BGR subpixel stripe
 *    orientations, and deterministic integer gamma/contrast-corrected
 *    per-channel blending
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Win32 paint, palette, and display messages (WM_*)                         */
/* ------------------------------------------------------------------------- */

#define WM_PAINT                            0x000Fu
#define WM_SETREDRAW                        0x000Bu
#define WM_ERASEBKGND                       0x0014u
#define WM_SYSCOLORCHANGE                   0x0015u
#define WM_SETTINGCHANGE                    0x001Au
#define WM_FONTCHANGE                       0x001Du
#define WM_DISPLAYCHANGE                    0x007Eu
#define WM_NCPAINT                          0x0085u
#define WM_QUERYNEWPALETTE                  0x030Fu
#define WM_PALETTEISCHANGING                0x0310u
#define WM_PALETTECHANGED                   0x0311u
#define WM_PRINT                            0x0317u
#define WM_PRINTCLIENT                      0x0318u

/* ------------------------------------------------------------------------- */
/* Internal GDI object and blt operation IDs (ID_*)                          */
/* ------------------------------------------------------------------------- */

#define ID_GDI_OBJ_PEN                      1u
#define ID_GDI_OBJ_BRUSH                    2u
#define ID_GDI_OBJ_DC                       3u
#define ID_GDI_OBJ_METADC                   4u
#define ID_GDI_OBJ_PAL                      5u
#define ID_GDI_OBJ_FONT                     6u
#define ID_GDI_OBJ_BITMAP                   7u
#define ID_GDI_OBJ_REGION                   8u
#define ID_GDI_OBJ_MEMDC                    10u

#define ID_BLT_OP_BITBLT                    0x0100u
#define ID_BLT_OP_PATBLT                    0x0101u
#define ID_BLT_OP_STRETCHBLT                0x0102u
#define ID_BLT_OP_ALPHABLEND                0x0103u
#define ID_BLT_OP_TRANSPARENTBLT            0x0104u
#define ID_BLT_OP_CLEARTYPE                 0x0105u

/* ------------------------------------------------------------------------- */
/* Win32 Ternary Raster Operation (ROP3) codes (wingdi.h)                    */
/* ------------------------------------------------------------------------- */

#define SRCCOPY                             0x00CC0020u
#define SRCPAINT                            0x00EE0086u
#define SRCAND                              0x008800C6u
#define SRCINVERT                           0x00660046u
#define SRCERASE                            0x00440328u
#define NOTSRCCOPY                          0x00330008u
#define NOTSRCERASE                         0x001100A6u
#define MERGECOPY                           0x00C000CAu
#define MERGEPAINT                          0x00BB0226u
#define PATCOPY                             0x00F00021u
#define PATPAINT                            0x00FB0A09u
#define PATINVERT                           0x005A0049u
#define DSTINVERT                           0x00550009u
#define BLACKNESS                           0x00000042u
#define WHITENESS                           0x00FF0062u

#define NOMIRRORBITMAP                      0x80000000u
#define CAPTUREBLT                          0x40000000u

/* 8-bit ROP3 truth-table indices (bits 16..23 of Win32 DWORD ROP3) */
#define ROP3_IDX_BLACKNESS                  0x00u
#define ROP3_IDX_NOTSRCERASE                0x11u
#define ROP3_IDX_NOTSRCCOPY                 0x33u
#define ROP3_IDX_SRCERASE                   0x44u
#define ROP3_IDX_DSTINVERT                  0x55u
#define ROP3_IDX_PATINVERT                  0x5Au
#define ROP3_IDX_SRCINVERT                  0x66u
#define ROP3_IDX_SRCAND                     0x88u
#define ROP3_IDX_MERGEPAINT                 0xBBu
#define ROP3_IDX_MERGECOPY                  0xC0u
#define ROP3_IDX_SRCCOPY                    0xCCu
#define ROP3_IDX_SRCPAINT                   0xEEu
#define ROP3_IDX_PATCOPY                    0xF0u
#define ROP3_IDX_PATPAINT                   0xFBu
#define ROP3_IDX_WHITENESS                  0xFFu

/* ------------------------------------------------------------------------- */
/* Win32 Binary Raster Operation (ROP2) codes                                */
/* ------------------------------------------------------------------------- */

#define R2_BLACK                            1u
#define R2_NOTMERGEPEN                      2u
#define R2_MASKNOTPEN                       3u
#define R2_NOTCOPYPEN                       4u
#define R2_MASKPENNOT                       5u
#define R2_NOT                              6u
#define R2_XORPEN                           7u
#define R2_NOTMASKPEN                       8u
#define R2_MASKPEN                          9u
#define R2_NOTXORPEN                        10u
#define R2_NOP                              11u
#define R2_MERGENOTPEN                      12u
#define R2_COPYPEN                          13u
#define R2_MERGEPENNOT                      14u
#define R2_MERGEPEN                         15u
#define R2_WHITE                            16u

/* ------------------------------------------------------------------------- */
/* StretchBlt modes, background modes, and brush styles                      */
/* ------------------------------------------------------------------------- */

#define BLACKONWHITE                        1u
#define WHITEONBLACK                        2u
#define COLORONCOLOR                        3u
#define HALFTONE                            4u
#define MAXSTRETCHBLTMODE                   4u

#define STRETCH_ANDSCANS                    BLACKONWHITE
#define STRETCH_ORSCANS                     WHITEONBLACK
#define STRETCH_DELETESCANS                 COLORONCOLOR
#define STRETCH_HALFTONE                    HALFTONE

#define TRANSPARENT                         1u
#define OPAQUE                              2u

#define BS_SOLID                            0u
#define BS_NULL                             1u
#define BS_HOLLOW                           BS_NULL
#define BS_HATCHED                          2u
#define BS_PATTERN                          3u

#define HS_HORIZONTAL                       0u
#define HS_VERTICAL                         1u
#define HS_FDIAGONAL                        2u
#define HS_BDIAGONAL                        3u
#define HS_CROSS                            4u
#define HS_DIAGCROSS                        5u

/* ------------------------------------------------------------------------- */
/* AlphaBlend (BLENDFUNCTION) constants                                      */
/* ------------------------------------------------------------------------- */

#define AC_SRC_OVER                         0x00u
#define AC_SRC_ALPHA                        0x01u

/* ------------------------------------------------------------------------- */
/* ClearType and font-smoothing constants (NT 5.1)                           */
/* ------------------------------------------------------------------------- */

#define DEFAULT_QUALITY                     0u
#define DRAFT_QUALITY                       1u
#define PROOF_QUALITY                       2u
#define NONANTIALIASED_QUALITY              3u
#define ANTIALIASED_QUALITY                 4u
#define CLEARTYPE_QUALITY                   5u
#define CLEARTYPE_NATURAL_QUALITY           6u

#define FE_FONTSMOOTHINGSTANDARD            0x0001u
#define FE_FONTSMOOTHINGCLEARTYPE           0x0002u

#define FE_FONTSMOOTHINGORIENTATIONBGR      0x0000u
#define FE_FONTSMOOTHINGORIENTATIONRGB      0x0001u

#define SPI_GETFONTSMOOTHING                0x004Au
#define SPI_SETFONTSMOOTHING                0x004Bu
#define SPI_GETFONTSMOOTHINGTYPE            0x200Au
#define SPI_SETFONTSMOOTHINGTYPE            0x200Bu
#define SPI_GETFONTSMOOTHINGCONTRAST        0x200Cu
#define SPI_SETFONTSMOOTHINGCONTRAST        0x200Du
#define SPI_GETFONTSMOOTHINGORIENTATION     0x2012u
#define SPI_SETFONTSMOOTHINGORIENTATION     0x2013u

#define CLEARTYPE_CONTRAST_MIN              1000u
#define CLEARTYPE_CONTRAST_DEFAULT          1400u
#define CLEARTYPE_CONTRAST_MAX              2200u

#define CLEARTYPE_FIR_TAPS                  5u
#define CLEARTYPE_FIR_DEFAULT_SUM           9u

#define GDI_BRUSH_PATTERN_DIM               8
#define GDI_BRUSH_PATTERN_LEN               64

/* ------------------------------------------------------------------------- */
/* Core GDI structs                                                          */
/* ------------------------------------------------------------------------- */

typedef struct GdiPoint {
    int32_t x;
    int32_t y;
} GdiPoint;

typedef struct GdiRect {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} GdiRect;

typedef struct GdiBlendFunction {
    uint8_t blend_op;
    uint8_t blend_flags;
    uint8_t source_constant_alpha;
    uint8_t alpha_format;
} GdiBlendFunction;

typedef struct GdiBrush {
    uint32_t style;
    uint32_t hatch_style;
    uint32_t color_bgra;
    uint32_t bg_color_bgra;
    uint32_t bk_mode;
    uint32_t pattern_8x8[GDI_BRUSH_PATTERN_LEN];
    int32_t org_x;
    int32_t org_y;
} GdiBrush;

typedef struct GdiSurface {
    uint32_t *pixels;
    int32_t width;
    int32_t height;
    int32_t stride;
} GdiSurface;

typedef struct ClearTypeConfig {
    uint32_t orientation;
    uint32_t contrast_gamma;
    uint32_t fir_weights[CLEARTYPE_FIR_TAPS];
    bool use_gamma;
    uint8_t gamma_lut[256];
    uint8_t inv_gamma_lut[256];
} ClearTypeConfig;

typedef struct ClearTypeGlyph3x {
    const uint8_t *alpha_3x;
    int32_t width_px;
    int32_t height_px;
    int32_t subpixel_stride;
} ClearTypeGlyph3x;

typedef struct GdiDcState {
    GdiRect clip_rect;
    bool has_clip;
    uint32_t stretch_blt_mode;
    uint32_t rop2;
    uint32_t bk_mode;
    uint32_t bk_color_ref;
    uint32_t text_color_ref;
    GdiBrush brush;
    ClearTypeConfig cleartype;
    uint32_t last_op_id;
    uint32_t last_rop3;
    uint64_t pixels_written;
} GdiDcState;

/* ------------------------------------------------------------------------- */
/* Pixel and COLORREF helpers                                                */
/* ------------------------------------------------------------------------- */

uint32_t gdi_pack_bgra(uint8_t a, uint8_t r, uint8_t g, uint8_t b) {
    return ((uint32_t)a << 24) | ((uint32_t)r << 16) | ((uint32_t)g << 8) | (uint32_t)b;
}

uint8_t gdi_bgra_b(uint32_t px) {
    return (uint8_t)(px & 0xFFu);
}

uint8_t gdi_bgra_g(uint32_t px) {
    return (uint8_t)((px >> 8) & 0xFFu);
}

uint8_t gdi_bgra_r(uint32_t px) {
    return (uint8_t)((px >> 16) & 0xFFu);
}

uint8_t gdi_bgra_a(uint32_t px) {
    return (uint8_t)((px >> 24) & 0xFFu);
}

uint32_t gdi_make_colorref(uint8_t r, uint8_t g, uint8_t b) {
    return (uint32_t)r | ((uint32_t)g << 8) | ((uint32_t)b << 16);
}

uint32_t gdi_colorref_to_bgra(uint32_t colorref, uint8_t alpha) {
    uint8_t r = (uint8_t)(colorref & 0xFFu);
    uint8_t g = (uint8_t)((colorref >> 8) & 0xFFu);
    uint8_t b = (uint8_t)((colorref >> 16) & 0xFFu);
    return gdi_pack_bgra(alpha, r, g, b);
}

uint32_t gdi_bgra_to_colorref(uint32_t bgra) {
    return gdi_make_colorref(gdi_bgra_r(bgra), gdi_bgra_g(bgra), gdi_bgra_b(bgra));
}

static uint8_t gdi_div255_round(uint32_t v) {
    uint32_t r = (v + 127u) / 255u;
    return (r > 255u) ? 255u : (uint8_t)r;
}

static uint8_t gdi_clamp_u8(uint32_t v) {
    return (v > 255u) ? 255u : (uint8_t)v;
}

static int32_t gdi_floor_mod8(int32_t v) {
    int32_t m = v % 8;
    return (m < 0) ? (m + 8) : m;
}

static bool gdi_surface_valid(const GdiSurface *s) {
    return s != NULL && s->pixels != NULL && s->width > 0 && s->height > 0 && s->stride >= s->width;
}

static uint32_t gdi_surface_get(const GdiSurface *s, int32_t x, int32_t y) {
    return s->pixels[(size_t)y * (size_t)s->stride + (size_t)x];
}

static void gdi_surface_set(GdiSurface *s, int32_t x, int32_t y, uint32_t px) {
    s->pixels[(size_t)y * (size_t)s->stride + (size_t)x] = px;
}

/* ------------------------------------------------------------------------- */
/* ROP3 truth-table logic (all 256 Win32 ternary raster operations)          */
/* ------------------------------------------------------------------------- */

uint8_t gdi_rop3_code_to_index(uint32_t dw_rop) {
    return (uint8_t)((dw_rop >> 16) & 0xFFu);
}

bool gdi_rop3_needs_src(uint8_t rop) {
    return ((((uint32_t)rop >> 2) ^ (uint32_t)rop) & 0x33u) != 0u;
}

bool gdi_rop3_needs_pat(uint8_t rop) {
    return ((((uint32_t)rop >> 4) ^ (uint32_t)rop) & 0x0Fu) != 0u;
}

bool gdi_rop3_needs_dst(uint8_t rop) {
    return ((((uint32_t)rop >> 1) ^ (uint32_t)rop) & 0x55u) != 0u;
}

uint32_t gdi_rop3_eval(uint8_t rop, uint32_t pat, uint32_t src, uint32_t dst) {
    switch (rop) {
        case ROP3_IDX_BLACKNESS:   return 0x00000000u;
        case ROP3_IDX_NOTSRCERASE: return ~(src | dst);
        case ROP3_IDX_NOTSRCCOPY:  return ~src;
        case ROP3_IDX_SRCERASE:    return src & ~dst;
        case ROP3_IDX_DSTINVERT:   return ~dst;
        case ROP3_IDX_PATINVERT:   return pat ^ dst;
        case ROP3_IDX_SRCINVERT:   return src ^ dst;
        case ROP3_IDX_SRCAND:      return src & dst;
        case ROP3_IDX_MERGEPAINT:  return (~src) | dst;
        case ROP3_IDX_MERGECOPY:   return pat & src;
        case ROP3_IDX_SRCCOPY:     return src;
        case ROP3_IDX_SRCPAINT:    return src | dst;
        case ROP3_IDX_PATCOPY:     return pat;
        case ROP3_IDX_PATPAINT:    return pat | (~src) | dst;
        case ROP3_IDX_WHITENESS:   return 0xFFFFFFFFu;
        default: {
            uint32_t res = 0u;
            if ((rop & 0x01u) != 0u) res |= (~pat & ~src & ~dst);
            if ((rop & 0x02u) != 0u) res |= (~pat & ~src &  dst);
            if ((rop & 0x04u) != 0u) res |= (~pat &  src & ~dst);
            if ((rop & 0x08u) != 0u) res |= (~pat &  src &  dst);
            if ((rop & 0x10u) != 0u) res |= ( pat & ~src & ~dst);
            if ((rop & 0x20u) != 0u) res |= ( pat & ~src &  dst);
            if ((rop & 0x40u) != 0u) res |= ( pat &  src & ~dst);
            if ((rop & 0x80u) != 0u) res |= ( pat &  src &  dst);
            return res;
        }
    }
}

uint32_t gdi_rop2_eval(uint32_t rop2, uint32_t pen, uint32_t dst) {
    switch (rop2) {
        case R2_BLACK:       return 0x00000000u;
        case R2_NOTMERGEPEN: return ~(pen | dst);
        case R2_MASKNOTPEN:  return (~pen) & dst;
        case R2_NOTCOPYPEN:  return ~pen;
        case R2_MASKPENNOT:  return pen & (~dst);
        case R2_NOT:         return ~dst;
        case R2_XORPEN:      return pen ^ dst;
        case R2_NOTMASKPEN:  return ~(pen & dst);
        case R2_MASKPEN:     return pen & dst;
        case R2_NOTXORPEN:   return ~(pen ^ dst);
        case R2_NOP:         return dst;
        case R2_MERGENOTPEN: return (~pen) | dst;
        case R2_COPYPEN:     return pen;
        case R2_MERGEPENNOT: return pen | (~dst);
        case R2_MERGEPEN:    return pen | dst;
        case R2_WHITE:       return 0xFFFFFFFFu;
        default:             return pen;
    }
}

/* ------------------------------------------------------------------------- */
/* Brush sampling (solid, hatch, and 8x8 pattern with SetBrushOrgEx)         */
/* ------------------------------------------------------------------------- */

void gdi_brush_init_solid(GdiBrush *brush, uint32_t color_bgra) {
    if (brush == NULL) return;
    memset(brush, 0, sizeof(*brush));
    brush->style = BS_SOLID;
    brush->color_bgra = color_bgra;
    brush->bg_color_bgra = 0xFFFFFFFFu;
    brush->bk_mode = OPAQUE;
}

void gdi_brush_init_pattern(
    GdiBrush *brush,
    const uint32_t pattern_8x8[GDI_BRUSH_PATTERN_LEN],
    int32_t org_x,
    int32_t org_y
) {
    if (brush == NULL) return;
    memset(brush, 0, sizeof(*brush));
    brush->style = BS_PATTERN;
    brush->org_x = org_x;
    brush->org_y = org_y;
    brush->bk_mode = OPAQUE;
    if (pattern_8x8 != NULL) {
        memcpy(brush->pattern_8x8, pattern_8x8, sizeof(brush->pattern_8x8));
    }
}

void gdi_brush_init_hatch(
    GdiBrush *brush,
    uint32_t hatch_style,
    uint32_t fg_bgra,
    uint32_t bg_bgra,
    uint32_t bk_mode
) {
    if (brush == NULL) return;
    memset(brush, 0, sizeof(*brush));
    brush->style = BS_HATCHED;
    brush->hatch_style = hatch_style;
    brush->color_bgra = fg_bgra;
    brush->bg_color_bgra = bg_bgra;
    brush->bk_mode = bk_mode;
}

static bool gdi_hatch_hit(uint32_t hatch_style, int32_t px, int32_t py) {
    switch (hatch_style) {
        case HS_HORIZONTAL: return py == 0;
        case HS_VERTICAL:   return px == 0;
        case HS_FDIAGONAL:  return px == py;
        case HS_BDIAGONAL:  return (px + py) == 7;
        case HS_CROSS:      return (px == 0) || (py == 0);
        case HS_DIAGCROSS:  return (px == py) || ((px + py) == 7);
        default:            return false;
    }
}

uint32_t gdi_brush_sample(const GdiBrush *brush, int32_t x, int32_t y, uint32_t dst_px) {
    if (brush == NULL) {
        return 0xFFFFFFFFu;
    }
    switch (brush->style) {
        case BS_SOLID:
            return brush->color_bgra;
        case BS_NULL:
            return dst_px;
        case BS_PATTERN: {
            int32_t px = gdi_floor_mod8(x - brush->org_x);
            int32_t py = gdi_floor_mod8(y - brush->org_y);
            return brush->pattern_8x8[(size_t)py * 8u + (size_t)px];
        }
        case BS_HATCHED: {
            int32_t px = gdi_floor_mod8(x - brush->org_x);
            int32_t py = gdi_floor_mod8(y - brush->org_y);
            if (gdi_hatch_hit(brush->hatch_style, px, py)) {
                return brush->color_bgra;
            }
            return (brush->bk_mode == TRANSPARENT) ? dst_px : brush->bg_color_bgra;
        }
        default:
            return brush->color_bgra;
    }
}

/* ------------------------------------------------------------------------- */
/* Deterministic integer gamma/contrast LUT for ClearType                    */
/* ------------------------------------------------------------------------- */

/*
 * Computes round(255 * (v / 255)^(gamma_x1000 / 1000)) using exact 32-bit
 * integer fixed-point log2/exp2 (Q16.16) so C11 and Rust produce bit-for-bit
 * identical tables with zero floating-point or libm dependency.
 */
static uint32_t gdi_fixed_log2_q16(uint32_t x_q16) {
    /* Input x_q16 is in [1, 65536] representing x in (0, 1].
       Returns -log2(x) in Q16.16 (non-negative). */
    uint32_t neg_log = 0u;
    uint32_t val = x_q16;
    if (val == 0u) {
        return 16u << 16;
    }
    while (val < 32768u) {
        val <<= 1;
        neg_log += 65536u;
    }
    /* Now val is in [32768, 65536], i.e. [0.5, 1.0].
       Extract 16 fractional bits via repeated squaring. */
    for (uint32_t bit = 15u; bit < 16u; --bit) {
        uint64_t sq = ((uint64_t)val * (uint64_t)val + 32768u) >> 16;
        if (sq < 32768u) {
            neg_log += (1u << bit);
            val = (uint32_t)(sq << 1);
        } else {
            val = (uint32_t)sq;
        }
        if (bit == 0u) {
            break;
        }
    }
    return neg_log;
}

static uint32_t gdi_fixed_exp2_neg_q16(uint32_t neg_y_q16) {
    /* Computes 2^(-neg_y) in Q16.16 for neg_y_q16 >= 0. */
    uint32_t int_part = neg_y_q16 >> 16;
    uint32_t frac = neg_y_q16 & 0xFFFFu;
    if (int_part >= 16u) {
        return 0u;
    }
    /* Precomputed 2^(-2^(-k)) in Q16.16 for k = 1..16 */
    static const uint32_t k_roots[16] = {
        46341u, 55109u, 60097u, 62757u,
        64132u, 64830u, 65182u, 65359u,
        65447u, 65492u, 65514u, 65525u,
        65530u, 65533u, 65535u, 65535u
    };
    uint64_t res = 65536u;
    for (uint32_t k = 0u; k < 16u; ++k) {
        if ((frac & (1u << (15u - k))) != 0u) {
            res = (res * (uint64_t)k_roots[k] + 32768u) >> 16;
        }
    }
    if (int_part > 0u) {
        res = (res + (1ull << (int_part - 1u))) >> int_part;
    }
    return (uint32_t)res;
}

static uint8_t gdi_apply_gamma_u8(uint8_t v, uint32_t num, uint32_t den) {
    if (v == 0u) return 0u;
    if (v == 255u) return 255u;
    if (num == den) return v;
    uint32_t x_q16 = ((uint32_t)v * 65536u + 127u) / 255u;
    uint32_t neg_log = gdi_fixed_log2_q16(x_q16);
    uint64_t scaled = ((uint64_t)neg_log * (uint64_t)num + (uint64_t)(den / 2u)) / (uint64_t)den;
    uint32_t y_q16 = gdi_fixed_exp2_neg_q16((uint32_t)scaled);
    uint32_t out = (y_q16 * 255u + 32768u) >> 16;
    return gdi_clamp_u8(out);
}

void gdi_cleartype_rebuild_luts(ClearTypeConfig *cfg) {
    if (cfg == NULL) return;
    uint32_t g = cfg->contrast_gamma;
    if (g < CLEARTYPE_CONTRAST_MIN) g = CLEARTYPE_CONTRAST_MIN;
    if (g > CLEARTYPE_CONTRAST_MAX) g = CLEARTYPE_CONTRAST_MAX;
    cfg->contrast_gamma = g;

    for (uint32_t i = 0u; i < 256u; ++i) {
        cfg->gamma_lut[i] = gdi_apply_gamma_u8((uint8_t)i, g, 1000u);
        cfg->inv_gamma_lut[i] = gdi_apply_gamma_u8((uint8_t)i, 1000u, g);
    }
}

void gdi_cleartype_init(ClearTypeConfig *cfg, uint32_t orientation, uint32_t contrast_gamma, bool use_gamma) {
    if (cfg == NULL) return;
    cfg->orientation = (orientation == FE_FONTSMOOTHINGORIENTATIONBGR)
        ? FE_FONTSMOOTHINGORIENTATIONBGR
        : FE_FONTSMOOTHINGORIENTATIONRGB;
    cfg->contrast_gamma = contrast_gamma;
    cfg->fir_weights[0] = 1u;
    cfg->fir_weights[1] = 2u;
    cfg->fir_weights[2] = 3u;
    cfg->fir_weights[3] = 2u;
    cfg->fir_weights[4] = 1u;
    cfg->use_gamma = use_gamma;
    gdi_cleartype_rebuild_luts(cfg);
}

/* ------------------------------------------------------------------------- */
/* DC state initialization and configuration                                 */
/* ------------------------------------------------------------------------- */

void gdi_dc_init(GdiDcState *dc) {
    if (dc == NULL) return;
    memset(dc, 0, sizeof(*dc));
    dc->has_clip = false;
    dc->stretch_blt_mode = BLACKONWHITE;
    dc->rop2 = R2_COPYPEN;
    dc->bk_mode = OPAQUE;
    dc->bk_color_ref = gdi_make_colorref(255u, 255u, 255u);
    dc->text_color_ref = gdi_make_colorref(0u, 0u, 0u);
    gdi_brush_init_solid(&dc->brush, 0xFFFFFFFFu);
    gdi_cleartype_init(&dc->cleartype, FE_FONTSMOOTHINGORIENTATIONRGB, CLEARTYPE_CONTRAST_DEFAULT, false);
}

uint32_t gdi_set_stretch_blt_mode(GdiDcState *dc, uint32_t mode) {
    if (dc == NULL) return 0u;
    if (mode < BLACKONWHITE || mode > MAXSTRETCHBLTMODE) {
        return 0u;
    }
    uint32_t prev = dc->stretch_blt_mode;
    dc->stretch_blt_mode = mode;
    return prev;
}

void gdi_set_clip_rect(GdiDcState *dc, int32_t left, int32_t top, int32_t right, int32_t bottom) {
    if (dc == NULL) return;
    dc->clip_rect.left = left;
    dc->clip_rect.top = top;
    dc->clip_rect.right = right;
    dc->clip_rect.bottom = bottom;
    dc->has_clip = true;
}

void gdi_clear_clip_rect(GdiDcState *dc) {
    if (dc == NULL) return;
    dc->has_clip = false;
}

GdiPoint gdi_set_brush_org_ex(GdiDcState *dc, int32_t org_x, int32_t org_y) {
    GdiPoint prev = {0, 0};
    if (dc == NULL) return prev;
    prev.x = dc->brush.org_x;
    prev.y = dc->brush.org_y;
    dc->brush.org_x = org_x;
    dc->brush.org_y = org_y;
    return prev;
}

/* ------------------------------------------------------------------------- */
/* Clipping helper                                                           */
/* ------------------------------------------------------------------------- */

static bool gdi_clip_rect_to_surface(
    const GdiDcState *dc,
    const GdiSurface *dst,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    GdiRect *out_rect
) {
    if (w <= 0 || h <= 0 || out_rect == NULL) {
        return false;
    }
    int32_t x0 = x;
    int32_t y0 = y;
    int32_t x1 = x + w;
    int32_t y1 = y + h;

    if (x0 < 0) x0 = 0;
    if (y0 < 0) y0 = 0;
    if (x1 > dst->width) x1 = dst->width;
    if (y1 > dst->height) y1 = dst->height;

    if (dc != NULL && dc->has_clip) {
        if (x0 < dc->clip_rect.left) x0 = dc->clip_rect.left;
        if (y0 < dc->clip_rect.top) y0 = dc->clip_rect.top;
        if (x1 > dc->clip_rect.right) x1 = dc->clip_rect.right;
        if (y1 > dc->clip_rect.bottom) y1 = dc->clip_rect.bottom;
    }

    if (x0 >= x1 || y0 >= y1) {
        return false;
    }
    out_rect->left = x0;
    out_rect->top = y0;
    out_rect->right = x1;
    out_rect->bottom = y1;
    return true;
}

/* ------------------------------------------------------------------------- */
/* PatBlt                                                                    */
/* ------------------------------------------------------------------------- */

bool gdi_pat_blt(
    GdiDcState *dc,
    GdiSurface *dst,
    int32_t x,
    int32_t y,
    int32_t w,
    int32_t h,
    uint32_t dw_rop
) {
    if (!gdi_surface_valid(dst)) {
        return false;
    }
    /* Negative width/height in PatBlt flips anchor to the left/top edge. */
    if (w < 0) {
        x += w;
        w = -w;
    }
    if (h < 0) {
        y += h;
        h = -h;
    }
    uint8_t rop = gdi_rop3_code_to_index(dw_rop);
    if (gdi_rop3_needs_src(rop)) {
        /* Win32 PatBlt rejects ROPs that require a source DC. */
        return false;
    }

    GdiRect clip;
    if (!gdi_clip_rect_to_surface(dc, dst, x, y, w, h, &clip)) {
        return true;
    }

    const GdiBrush *brush = (dc != NULL) ? &dc->brush : NULL;
    bool needs_pat = gdi_rop3_needs_pat(rop);
    bool needs_dst = gdi_rop3_needs_dst(rop);
    uint64_t written = 0u;

    for (int32_t py = clip.top; py < clip.bottom; ++py) {
        for (int32_t px = clip.left; px < clip.right; ++px) {
            uint32_t d = needs_dst ? gdi_surface_get(dst, px, py) : 0u;
            uint32_t p = needs_pat ? gdi_brush_sample(brush, px, py, d) : 0u;
            uint32_t out = gdi_rop3_eval(rop, p, 0u, d);
            gdi_surface_set(dst, px, py, out);
            written += 1u;
        }
    }

    if (dc != NULL) {
        dc->last_op_id = ID_BLT_OP_PATBLT;
        dc->last_rop3 = dw_rop;
        dc->pixels_written += written;
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* BitBlt (exact ROP3 + overlap-safe self-blt)                               */
/* ------------------------------------------------------------------------- */

bool gdi_bit_blt(
    GdiDcState *dc,
    GdiSurface *dst,
    int32_t dst_x,
    int32_t dst_y,
    int32_t w,
    int32_t h,
    const GdiSurface *src,
    int32_t src_x,
    int32_t src_y,
    uint32_t dw_rop
) {
    if (!gdi_surface_valid(dst)) {
        return false;
    }
    if (w <= 0 || h <= 0) {
        return true;
    }

    uint8_t rop = gdi_rop3_code_to_index(dw_rop);
    bool needs_src = gdi_rop3_needs_src(rop);
    bool needs_pat = gdi_rop3_needs_pat(rop);
    bool needs_dst = gdi_rop3_needs_dst(rop);

    if (needs_src && !gdi_surface_valid(src)) {
        return false;
    }

    GdiRect clip;
    if (!gdi_clip_rect_to_surface(dc, dst, dst_x, dst_y, w, h, &clip)) {
        return true;
    }

    /* Clip against source surface bounds when ROP reads source. */
    if (needs_src) {
        int32_t dx_off = src_x - dst_x;
        int32_t dy_off = src_y - dst_y;
        int32_t sx0 = clip.left + dx_off;
        int32_t sy0 = clip.top + dy_off;
        int32_t sx1 = clip.right + dx_off;
        int32_t sy1 = clip.bottom + dy_off;

        if (sx0 < 0) clip.left -= sx0;
        if (sy0 < 0) clip.top -= sy0;
        if (sx1 > src->width) clip.right -= (sx1 - src->width);
        if (sy1 > src->height) clip.bottom -= (sy1 - src->height);

        if (clip.left >= clip.right || clip.top >= clip.bottom) {
            return true;
        }
    }

    const GdiBrush *brush = (dc != NULL) ? &dc->brush : NULL;
    bool self_blt = needs_src && (dst->pixels == src->pixels);
    bool rev_y = self_blt && (dst_y > src_y);
    bool rev_x = self_blt && (dst_y == src_y) && (dst_x > src_x);

    int32_t cw = clip.right - clip.left;
    int32_t ch = clip.bottom - clip.top;
    uint64_t written = 0u;

    for (int32_t iy = 0; iy < ch; ++iy) {
        int32_t py = rev_y ? (clip.bottom - 1 - iy) : (clip.top + iy);
        int32_t sy = src_y + (py - dst_y);
        for (int32_t ix = 0; ix < cw; ++ix) {
            int32_t px = rev_x ? (clip.right - 1 - ix) : (clip.left + ix);
            int32_t sx = src_x + (px - dst_x);

            uint32_t d = needs_dst ? gdi_surface_get(dst, px, py) : 0u;
            uint32_t s = needs_src ? gdi_surface_get(src, sx, sy) : 0u;
            uint32_t p = needs_pat ? gdi_brush_sample(brush, px, py, d) : 0u;

            uint32_t out = gdi_rop3_eval(rop, p, s, d);
            gdi_surface_set(dst, px, py, out);
            written += 1u;
        }
    }

    if (dc != NULL) {
        dc->last_op_id = ID_BLT_OP_BITBLT;
        dc->last_rop3 = dw_rop;
        dc->pixels_written += written;
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* StretchBlt sampling helpers                                               */
/* ------------------------------------------------------------------------- */

static uint32_t gdi_sample_box_and(
    const GdiSurface *src,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1
) {
    uint32_t acc = 0xFFFFFFFFu;
    for (int32_t y = y0; y < y1; ++y) {
        for (int32_t x = x0; x < x1; ++x) {
            acc &= gdi_surface_get(src, x, y);
        }
    }
    return acc;
}

static uint32_t gdi_sample_box_or(
    const GdiSurface *src,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1
) {
    uint32_t acc = 0x00000000u;
    for (int32_t y = y0; y < y1; ++y) {
        for (int32_t x = x0; x < x1; ++x) {
            acc |= gdi_surface_get(src, x, y);
        }
    }
    return acc;
}

static uint32_t gdi_sample_box_avg(
    const GdiSurface *src,
    int32_t x0,
    int32_t y0,
    int32_t x1,
    int32_t y1
) {
    uint64_t sum_a = 0u;
    uint64_t sum_r = 0u;
    uint64_t sum_g = 0u;
    uint64_t sum_b = 0u;
    uint64_t count = 0u;

    for (int32_t y = y0; y < y1; ++y) {
        for (int32_t x = x0; x < x1; ++x) {
            uint32_t px = gdi_surface_get(src, x, y);
            sum_a += (uint64_t)gdi_bgra_a(px);
            sum_r += (uint64_t)gdi_bgra_r(px);
            sum_g += (uint64_t)gdi_bgra_g(px);
            sum_b += (uint64_t)gdi_bgra_b(px);
            count += 1u;
        }
    }
    if (count == 0u) {
        return 0u;
    }
    uint64_t half = count / 2u;
    return gdi_pack_bgra(
        (uint8_t)((sum_a + half) / count),
        (uint8_t)((sum_r + half) / count),
        (uint8_t)((sum_g + half) / count),
        (uint8_t)((sum_b + half) / count)
    );
}

static uint32_t gdi_sample_bilinear(
    const GdiSurface *src,
    int32_t src_left,
    int32_t src_top,
    int32_t src_w,
    int32_t src_h,
    int32_t dst_i,
    int32_t dst_j,
    int32_t dst_w,
    int32_t dst_h,
    bool flip_x,
    bool flip_y
) {
    /* Map destination pixel center into source Q16.16 coordinates. */
    int64_t u_num = (int64_t)(2 * dst_i + 1) * (int64_t)src_w - (int64_t)dst_w;
    int64_t v_num = (int64_t)(2 * dst_j + 1) * (int64_t)src_h - (int64_t)dst_h;
    int64_t u_den = (int64_t)2 * (int64_t)dst_w;
    int64_t v_den = (int64_t)2 * (int64_t)dst_h;

    if (u_num < 0) u_num = 0;
    if (v_num < 0) v_num = 0;

    int64_t max_u = (int64_t)(src_w - 1) * u_den;
    int64_t max_v = (int64_t)(src_h - 1) * v_den;
    if (u_num > max_u) u_num = max_u;
    if (v_num > max_v) v_num = max_v;

    if (flip_x) {
        u_num = max_u - u_num;
    }
    if (flip_y) {
        v_num = max_v - v_num;
    }

    int32_t x0 = (int32_t)(u_num / u_den);
    int32_t y0 = (int32_t)(v_num / v_den);
    int32_t x1 = (x0 + 1 < src_w) ? (x0 + 1) : x0;
    int32_t y1 = (y0 + 1 < src_h) ? (y0 + 1) : y0;

    uint32_t fx = (uint32_t)(((u_num % u_den) * 256) / u_den);
    uint32_t fy = (uint32_t)(((v_num % v_den) * 256) / v_den);
    uint32_t ifx = 256u - fx;
    uint32_t ify = 256u - fy;

    int32_t sx0 = src_left + x0;
    int32_t sy0 = src_top + y0;
    int32_t sx1 = src_left + x1;
    int32_t sy1 = src_top + y1;

    if (sx0 < 0) sx0 = 0;
    if (sy0 < 0) sy0 = 0;
    if (sx1 < 0) sx1 = 0;
    if (sy1 < 0) sy1 = 0;
    if (sx0 >= src->width) sx0 = src->width - 1;
    if (sy0 >= src->height) sy0 = src->height - 1;
    if (sx1 >= src->width) sx1 = src->width - 1;
    if (sy1 >= src->height) sy1 = src->height - 1;

    uint32_t p00 = gdi_surface_get(src, sx0, sy0);
    uint32_t p10 = gdi_surface_get(src, sx1, sy0);
    uint32_t p01 = gdi_surface_get(src, sx0, sy1);
    uint32_t p11 = gdi_surface_get(src, sx1, sy1);

    uint32_t w00 = ifx * ify;
    uint32_t w10 = fx * ify;
    uint32_t w01 = ifx * fy;
    uint32_t w11 = fx * fy;

    uint32_t a = ((uint32_t)gdi_bgra_a(p00) * w00 + (uint32_t)gdi_bgra_a(p10) * w10 +
                  (uint32_t)gdi_bgra_a(p01) * w01 + (uint32_t)gdi_bgra_a(p11) * w11 + 32768u) >> 16;
    uint32_t r = ((uint32_t)gdi_bgra_r(p00) * w00 + (uint32_t)gdi_bgra_r(p10) * w10 +
                  (uint32_t)gdi_bgra_r(p01) * w01 + (uint32_t)gdi_bgra_r(p11) * w11 + 32768u) >> 16;
    uint32_t g = ((uint32_t)gdi_bgra_g(p00) * w00 + (uint32_t)gdi_bgra_g(p10) * w10 +
                  (uint32_t)gdi_bgra_g(p01) * w01 + (uint32_t)gdi_bgra_g(p11) * w11 + 32768u) >> 16;
    uint32_t b = ((uint32_t)gdi_bgra_b(p00) * w00 + (uint32_t)gdi_bgra_b(p10) * w10 +
                  (uint32_t)gdi_bgra_b(p01) * w01 + (uint32_t)gdi_bgra_b(p11) * w11 + 32768u) >> 16;

    return gdi_pack_bgra(gdi_clamp_u8(a), gdi_clamp_u8(r), gdi_clamp_u8(g), gdi_clamp_u8(b));
}

static void gdi_map_src_span(
    int32_t dst_idx,
    int32_t abs_dst,
    int32_t src_origin,
    int32_t abs_src,
    int32_t surf_limit,
    bool flip,
    int32_t *out_lo,
    int32_t *out_hi
) {
    int32_t eff_i = flip ? (abs_dst - 1 - dst_idx) : dst_idx;
    int32_t lo = src_origin + (int32_t)(((int64_t)eff_i * (int64_t)abs_src) / (int64_t)abs_dst);
    int32_t hi = src_origin + (int32_t)(((int64_t)(eff_i + 1) * (int64_t)abs_src) / (int64_t)abs_dst);
    if (hi <= lo) {
        hi = lo + 1;
    }
    if (lo < 0) lo = 0;
    if (lo >= surf_limit) lo = surf_limit - 1;
    if (hi <= lo) hi = lo + 1;
    if (hi > surf_limit) hi = surf_limit;
    *out_lo = lo;
    *out_hi = hi;
}

/* ------------------------------------------------------------------------- */
/* StretchBlt                                                                */
/* ------------------------------------------------------------------------- */

bool gdi_stretch_blt(
    GdiDcState *dc,
    GdiSurface *dst,
    int32_t dst_x,
    int32_t dst_y,
    int32_t dst_w,
    int32_t dst_h,
    const GdiSurface *src,
    int32_t src_x,
    int32_t src_y,
    int32_t src_w,
    int32_t src_h,
    uint32_t dw_rop
) {
    if (!gdi_surface_valid(dst)) {
        return false;
    }
    if (dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0) {
        return true;
    }

    uint8_t rop = gdi_rop3_code_to_index(dw_rop);
    bool needs_src = gdi_rop3_needs_src(rop);
    bool needs_pat = gdi_rop3_needs_pat(rop);
    bool needs_dst = gdi_rop3_needs_dst(rop);

    if (needs_src && !gdi_surface_valid(src)) {
        return false;
    }

    bool flip_x = (dst_w < 0) != (src_w < 0);
    bool flip_y = (dst_h < 0) != (src_h < 0);

    int32_t norm_dst_x = (dst_w < 0) ? (dst_x + dst_w) : dst_x;
    int32_t norm_dst_y = (dst_h < 0) ? (dst_y + dst_h) : dst_y;
    int32_t abs_dst_w = (dst_w < 0) ? -dst_w : dst_w;
    int32_t abs_dst_h = (dst_h < 0) ? -dst_h : dst_h;

    int32_t norm_src_x = (src_w < 0) ? (src_x + src_w) : src_x;
    int32_t norm_src_y = (src_h < 0) ? (src_y + src_h) : src_y;
    int32_t abs_src_w = (src_w < 0) ? -src_w : src_w;
    int32_t abs_src_h = (src_h < 0) ? -src_h : src_h;

    /* Fast path: 1:1 non-flipped StretchBlt delegates directly to BitBlt. */
    if (!flip_x && !flip_y && abs_dst_w == abs_src_w && abs_dst_h == abs_src_h) {
        return gdi_bit_blt(dc, dst, norm_dst_x, norm_dst_y, abs_dst_w, abs_dst_h,
                           src, norm_src_x, norm_src_y, dw_rop);
    }

    GdiRect clip;
    if (!gdi_clip_rect_to_surface(dc, dst, norm_dst_x, norm_dst_y, abs_dst_w, abs_dst_h, &clip)) {
        return true;
    }

    uint32_t mode = (dc != NULL) ? dc->stretch_blt_mode : BLACKONWHITE;
    const GdiBrush *brush = (dc != NULL) ? &dc->brush : NULL;
    bool minifying = (abs_src_w > abs_dst_w) || (abs_src_h > abs_dst_h);
    uint64_t written = 0u;

    for (int32_t py = clip.top; py < clip.bottom; ++py) {
        int32_t dj = py - norm_dst_y;
        int32_t sy0 = 0;
        int32_t sy1 = 1;
        if (needs_src) {
            gdi_map_src_span(dj, abs_dst_h, norm_src_y, abs_src_h, src->height, flip_y, &sy0, &sy1);
        }

        for (int32_t px = clip.left; px < clip.right; ++px) {
            int32_t di = px - norm_dst_x;
            uint32_t s = 0u;
            if (needs_src) {
                int32_t sx0 = 0;
                int32_t sx1 = 1;
                gdi_map_src_span(di, abs_dst_w, norm_src_x, abs_src_w, src->width, flip_x, &sx0, &sx1);

                switch (mode) {
                    case BLACKONWHITE:
                        s = (minifying && ((sx1 - sx0) > 1 || (sy1 - sy0) > 1))
                            ? gdi_sample_box_and(src, sx0, sy0, sx1, sy1)
                            : gdi_surface_get(src, sx0, sy0);
                        break;
                    case WHITEONBLACK:
                        s = (minifying && ((sx1 - sx0) > 1 || (sy1 - sy0) > 1))
                            ? gdi_sample_box_or(src, sx0, sy0, sx1, sy1)
                            : gdi_surface_get(src, sx0, sy0);
                        break;
                    case HALFTONE:
                        s = (minifying && ((sx1 - sx0) > 1 || (sy1 - sy0) > 1))
                            ? gdi_sample_box_avg(src, sx0, sy0, sx1, sy1)
                            : gdi_sample_bilinear(src, norm_src_x, norm_src_y, abs_src_w, abs_src_h,
                                                  di, dj, abs_dst_w, abs_dst_h, flip_x, flip_y);
                        break;
                    case COLORONCOLOR:
                    default:
                        s = gdi_surface_get(src, sx0, sy0);
                        break;
                }
            }

            uint32_t d = needs_dst ? gdi_surface_get(dst, px, py) : 0u;
            uint32_t p = needs_pat ? gdi_brush_sample(brush, px, py, d) : 0u;
            uint32_t out = gdi_rop3_eval(rop, p, s, d);
            gdi_surface_set(dst, px, py, out);
            written += 1u;
        }
    }

    if (dc != NULL) {
        dc->last_op_id = ID_BLT_OP_STRETCHBLT;
        dc->last_rop3 = dw_rop;
        dc->pixels_written += written;
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* AlphaBlend (GdiAlphaBlend, AC_SRC_OVER + AC_SRC_ALPHA premultiplied)      */
/* ------------------------------------------------------------------------- */

uint32_t gdi_alpha_blend_pixel(uint32_t src_px, uint32_t dst_px, GdiBlendFunction ftn) {
    uint32_t sca = (uint32_t)ftn.source_constant_alpha;
    if (sca == 0u) {
        return dst_px;
    }

    uint32_t sr = (uint32_t)gdi_bgra_r(src_px);
    uint32_t sg = (uint32_t)gdi_bgra_g(src_px);
    uint32_t sb = (uint32_t)gdi_bgra_b(src_px);
    uint32_t sa = (uint32_t)gdi_bgra_a(src_px);

    uint32_t dr = (uint32_t)gdi_bgra_r(dst_px);
    uint32_t dg = (uint32_t)gdi_bgra_g(dst_px);
    uint32_t db = (uint32_t)gdi_bgra_b(dst_px);
    uint32_t da = (uint32_t)gdi_bgra_a(dst_px);

    if ((ftn.alpha_format & AC_SRC_ALPHA) != 0u) {
        /* Source is premultiplied BGRA. Scale by SourceConstantAlpha first. */
        uint32_t sr_p = (sca == 255u) ? sr : (uint32_t)gdi_div255_round(sr * sca);
        uint32_t sg_p = (sca == 255u) ? sg : (uint32_t)gdi_div255_round(sg * sca);
        uint32_t sb_p = (sca == 255u) ? sb : (uint32_t)gdi_div255_round(sb * sca);
        uint32_t sa_p = (sca == 255u) ? sa : (uint32_t)gdi_div255_round(sa * sca);

        uint32_t inv_a = 255u - sa_p;
        uint8_t out_r = gdi_clamp_u8(sr_p + (uint32_t)gdi_div255_round(dr * inv_a));
        uint8_t out_g = gdi_clamp_u8(sg_p + (uint32_t)gdi_div255_round(dg * inv_a));
        uint8_t out_b = gdi_clamp_u8(sb_p + (uint32_t)gdi_div255_round(db * inv_a));
        uint8_t out_a = gdi_clamp_u8(sa_p + (uint32_t)gdi_div255_round(da * inv_a));
        return gdi_pack_bgra(out_a, out_r, out_g, out_b);
    } else {
        /* Constant alpha only (no per-pixel alpha channel). */
        uint32_t inv_a = 255u - sca;
        uint8_t out_r = gdi_div255_round(sr * sca + dr * inv_a);
        uint8_t out_g = gdi_div255_round(sg * sca + dg * inv_a);
        uint8_t out_b = gdi_div255_round(sb * sca + db * inv_a);
        uint8_t out_a = gdi_div255_round(sa * sca + da * inv_a);
        return gdi_pack_bgra(out_a, out_r, out_g, out_b);
    }
}

uint32_t gdi_premultiply_bgra(uint32_t straight_bgra) {
    uint32_t a = (uint32_t)gdi_bgra_a(straight_bgra);
    uint8_t r = gdi_div255_round((uint32_t)gdi_bgra_r(straight_bgra) * a);
    uint8_t g = gdi_div255_round((uint32_t)gdi_bgra_g(straight_bgra) * a);
    uint8_t b = gdi_div255_round((uint32_t)gdi_bgra_b(straight_bgra) * a);
    return gdi_pack_bgra((uint8_t)a, r, g, b);
}

bool gdi_alpha_blend(
    GdiDcState *dc,
    GdiSurface *dst,
    int32_t dst_x,
    int32_t dst_y,
    int32_t dst_w,
    int32_t dst_h,
    const GdiSurface *src,
    int32_t src_x,
    int32_t src_y,
    int32_t src_w,
    int32_t src_h,
    GdiBlendFunction ftn
) {
    if (!gdi_surface_valid(dst) || !gdi_surface_valid(src)) {
        return false;
    }
    /* Exact Win32 GdiAlphaBlend parameter validation. */
    if (ftn.blend_op != AC_SRC_OVER || ftn.blend_flags != 0u || (ftn.alpha_format & (uint8_t)~AC_SRC_ALPHA) != 0u) {
        return false;
    }
    if (dst_w < 0 || dst_h < 0 || src_w < 0 || src_h < 0) {
        return false;
    }
    if (dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0) {
        return true;
    }
    if (src_x < 0 || src_y < 0 || src_x + src_w > src->width || src_y + src_h > src->height) {
        return false;
    }

    GdiRect clip;
    if (!gdi_clip_rect_to_surface(dc, dst, dst_x, dst_y, dst_w, dst_h, &clip)) {
        return true;
    }

    if (ftn.source_constant_alpha == 0u) {
        if (dc != NULL) {
            dc->last_op_id = ID_BLT_OP_ALPHABLEND;
        }
        return true;
    }

    uint64_t written = 0u;
    for (int32_t py = clip.top; py < clip.bottom; ++py) {
        int32_t dj = py - dst_y;
        int32_t sy = src_y + (int32_t)(((int64_t)dj * (int64_t)src_h) / (int64_t)dst_h);
        for (int32_t px = clip.left; px < clip.right; ++px) {
            int32_t di = px - dst_x;
            int32_t sx = src_x + (int32_t)(((int64_t)di * (int64_t)src_w) / (int64_t)dst_w);
            uint32_t s = gdi_surface_get(src, sx, sy);
            uint32_t d = gdi_surface_get(dst, px, py);
            uint32_t out = gdi_alpha_blend_pixel(s, d, ftn);
            gdi_surface_set(dst, px, py, out);
            written += 1u;
        }
    }

    if (dc != NULL) {
        dc->last_op_id = ID_BLT_OP_ALPHABLEND;
        dc->pixels_written += written;
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* TransparentBlt (GdiTransparentBlt)                                        */
/* ------------------------------------------------------------------------- */

bool gdi_transparent_blt(
    GdiDcState *dc,
    GdiSurface *dst,
    int32_t dst_x,
    int32_t dst_y,
    int32_t dst_w,
    int32_t dst_h,
    const GdiSurface *src,
    int32_t src_x,
    int32_t src_y,
    int32_t src_w,
    int32_t src_h,
    uint32_t cr_transparent
) {
    if (!gdi_surface_valid(dst) || !gdi_surface_valid(src)) {
        return false;
    }
    if (dst_w < 0 || dst_h < 0 || src_w < 0 || src_h < 0) {
        return false;
    }
    if (dst_w == 0 || dst_h == 0 || src_w == 0 || src_h == 0) {
        return true;
    }
    if (src_x < 0 || src_y < 0 || src_x + src_w > src->width || src_y + src_h > src->height) {
        return false;
    }

    GdiRect clip;
    if (!gdi_clip_rect_to_surface(dc, dst, dst_x, dst_y, dst_w, dst_h, &clip)) {
        return true;
    }

    uint32_t key_rgb = gdi_colorref_to_bgra(cr_transparent, 0u) & 0x00FFFFFFu;
    uint64_t written = 0u;

    for (int32_t py = clip.top; py < clip.bottom; ++py) {
        int32_t dj = py - dst_y;
        int32_t sy = src_y + (int32_t)(((int64_t)dj * (int64_t)src_h) / (int64_t)dst_h);
        for (int32_t px = clip.left; px < clip.right; ++px) {
            int32_t di = px - dst_x;
            int32_t sx = src_x + (int32_t)(((int64_t)di * (int64_t)src_w) / (int64_t)dst_w);
            uint32_t s = gdi_surface_get(src, sx, sy);
            if ((s & 0x00FFFFFFu) != key_rgb) {
                gdi_surface_set(dst, px, py, s);
                written += 1u;
            }
        }
    }

    if (dc != NULL) {
        dc->last_op_id = ID_BLT_OP_TRANSPARENTBLT;
        dc->pixels_written += written;
    }
    return true;
}

/* ------------------------------------------------------------------------- */
/* ClearType 5-tap FIR filter and subpixel glyph blending                    */
/* ------------------------------------------------------------------------- */

void gdi_cleartype_filter_row_5tap(
    const uint8_t *in_subpixels,
    uint8_t *out_subpixels,
    int32_t subpixel_count,
    const uint32_t weights[CLEARTYPE_FIR_TAPS]
) {
    if (in_subpixels == NULL || out_subpixels == NULL || subpixel_count <= 0) {
        return;
    }
    uint32_t w0 = (weights != NULL) ? weights[0] : 1u;
    uint32_t w1 = (weights != NULL) ? weights[1] : 2u;
    uint32_t w2 = (weights != NULL) ? weights[2] : 3u;
    uint32_t w3 = (weights != NULL) ? weights[3] : 2u;
    uint32_t w4 = (weights != NULL) ? weights[4] : 1u;
    uint32_t w_sum = w0 + w1 + w2 + w3 + w4;
    if (w_sum == 0u) {
        memcpy(out_subpixels, in_subpixels, (size_t)subpixel_count);
        return;
    }
    uint32_t half = w_sum / 2u;

    for (int32_t i = 0; i < subpixel_count; ++i) {
        uint32_t s0 = (i >= 2) ? (uint32_t)in_subpixels[i - 2] : 0u;
        uint32_t s1 = (i >= 1) ? (uint32_t)in_subpixels[i - 1] : 0u;
        uint32_t s2 = (uint32_t)in_subpixels[i];
        uint32_t s3 = (i + 1 < subpixel_count) ? (uint32_t)in_subpixels[i + 1] : 0u;
        uint32_t s4 = (i + 2 < subpixel_count) ? (uint32_t)in_subpixels[i + 2] : 0u;

        uint32_t acc = s0 * w0 + s1 * w1 + s2 * w2 + s3 * w3 + s4 * w4;
        out_subpixels[i] = gdi_clamp_u8((acc + half) / w_sum);
    }
}

static uint8_t gdi_cleartype_blend_channel(
    uint8_t fg,
    uint8_t bg,
    uint8_t cov,
    const ClearTypeConfig *cfg
) {
    if (cov == 0u) return bg;
    if (cov == 255u) return fg;
    if (cfg != NULL && cfg->use_gamma) {
        uint32_t fg_lin = (uint32_t)cfg->gamma_lut[fg];
        uint32_t bg_lin = (uint32_t)cfg->gamma_lut[bg];
        uint32_t c = (uint32_t)cov;
        uint8_t blended_lin = gdi_div255_round(fg_lin * c + bg_lin * (255u - c));
        return cfg->inv_gamma_lut[blended_lin];
    } else {
        uint32_t c = (uint32_t)cov;
        return gdi_div255_round((uint32_t)fg * c + (uint32_t)bg * (255u - c));
    }
}

uint32_t gdi_cleartype_blend_pixel(
    uint32_t fg_bgra,
    uint32_t dst_bgra,
    uint8_t sub0_cov,
    uint8_t sub1_cov,
    uint8_t sub2_cov,
    const ClearTypeConfig *cfg
) {
    bool is_bgr = (cfg != NULL && cfg->orientation == FE_FONTSMOOTHINGORIENTATIONBGR);
    uint8_t r_cov = is_bgr ? sub2_cov : sub0_cov;
    uint8_t g_cov = sub1_cov;
    uint8_t b_cov = is_bgr ? sub0_cov : sub2_cov;

    uint8_t out_r = gdi_cleartype_blend_channel(gdi_bgra_r(fg_bgra), gdi_bgra_r(dst_bgra), r_cov, cfg);
    uint8_t out_g = gdi_cleartype_blend_channel(gdi_bgra_g(fg_bgra), gdi_bgra_g(dst_bgra), g_cov, cfg);
    uint8_t out_b = gdi_cleartype_blend_channel(gdi_bgra_b(fg_bgra), gdi_bgra_b(dst_bgra), b_cov, cfg);
    uint8_t out_a = gdi_bgra_a(dst_bgra);
    return gdi_pack_bgra(out_a, out_r, out_g, out_b);
}

bool gdi_cleartype_draw_glyph_3x(
    GdiDcState *dc,
    GdiSurface *dst,
    int32_t dst_x,
    int32_t dst_y,
    const ClearTypeGlyph3x *glyph,
    uint32_t fg_color_ref,
    uint8_t *scratch_row,
    int32_t scratch_len
) {
    if (!gdi_surface_valid(dst) || glyph == NULL || glyph->alpha_3x == NULL || scratch_row == NULL) {
        return false;
    }
    if (glyph->width_px <= 0 || glyph->height_px <= 0) {
        return true;
    }
    int32_t sub_w = glyph->width_px * 3;
    if (glyph->subpixel_stride < sub_w || scratch_len < sub_w) {
        return false;
    }

    GdiRect clip;
    if (!gdi_clip_rect_to_surface(dc, dst, dst_x, dst_y, glyph->width_px, glyph->height_px, &clip)) {
        return true;
    }

    const ClearTypeConfig *cfg = (dc != NULL) ? &dc->cleartype : NULL;
    const uint32_t *weights = (cfg != NULL) ? cfg->fir_weights : NULL;
    uint32_t fg_bgra = gdi_colorref_to_bgra(fg_color_ref, 255u);
    uint64_t written = 0u;

    for (int32_t py = clip.top; py < clip.bottom; ++py) {
        int32_t gy = py - dst_y;
        const uint8_t *src_row = glyph->alpha_3x + (size_t)gy * (size_t)glyph->subpixel_stride;
        gdi_cleartype_filter_row_5tap(src_row, scratch_row, sub_w, weights);

        for (int32_t px = clip.left; px < clip.right; ++px) {
            int32_t gx = px - dst_x;
            int32_t base = gx * 3;
            uint8_t s0 = scratch_row[base];
            uint8_t s1 = scratch_row[base + 1];
            uint8_t s2 = scratch_row[base + 2];

            if ((s0 | s1 | s2) == 0u) {
                continue;
            }
            uint32_t d = gdi_surface_get(dst, px, py);
            uint32_t out = gdi_cleartype_blend_pixel(fg_bgra, d, s0, s1, s2, cfg);
            gdi_surface_set(dst, px, py, out);
            written += 1u;
        }
    }

    if (dc != NULL) {
        dc->last_op_id = ID_BLT_OP_CLEARTYPE;
        dc->pixels_written += written;
    }
    return true;
}
