/*
 * Modern Windows msimg32.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       wingdi.h   (BLENDFUNCTION, AC_SRC_OVER, AC_SRC_ALPHA,
 *                   TRIVERTEX, COLOR16, GRADIENT_RECT, GRADIENT_TRIANGLE,
 *                   GRADIENT_FILL_RECT_H, GRADIENT_FILL_RECT_V,
 *                   GRADIENT_FILL_TRIANGLE, GRADIENT_FILL_OP_FLAG,
 *                   RECT, COLORREF, AlphaBlend, TransparentBlt, GradientFill)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_HANDLE,
 *                   ERROR_NOT_ENOUGH_MEMORY, ERROR_INVALID_PARAMETER)
 *   - NT 5.1 reference overlap:
 *       /home/dev/src/NT5.1/Source/XPSP1/NT/windows/core/ntgdi/image/
 *         alpha.cxx, alphaimg.cxx, alphatran.cxx, gradrect.cxx
 *       /home/dev/src/NT5.1/Source/XPSP1/NT/windows/core/ntgdi/gre/
 *         alphablt.cxx, alphablt.hxx, alphaimg.cxx, alphatran.cxx, gradfill.cxx
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/gdi_full/msimg32.rs
 *         (AlphaBlend AC_SRC_OVER / SourceConstantAlpha / AC_SRC_ALPHA,
 *          TransparentBlt chroma-key copy with stretch,
 *          GradientFill RECT_H / RECT_V / TRIANGLE barycentric interpolation)
 *       src/nt/x86hle/gdi.ts & src/nt/x86hle/win32Hle.ts
 *         (BGRA32 pixel layout, preserveDstAlpha for memory DCs,
 *          packed BLENDFUNCTION argument layout, TRIVERTEX 16-bit channels)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t COLOR16;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef uint32_t COLORREF;
typedef uint32_t HDC;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS           0u
#define ERROR_INVALID_HANDLE    6u
#define ERROR_NOT_ENOUGH_MEMORY 8u
#define ERROR_INVALID_PARAMETER 87u

/* ---- MSIMG32 / wingdi.h constants ---- */

#define AC_SRC_OVER             0x00u
#define AC_SRC_ALPHA            0x01u

#define GRADIENT_FILL_RECT_H    0x00000000u
#define GRADIENT_FILL_RECT_V    0x00000001u
#define GRADIENT_FILL_TRIANGLE  0x00000002u
#define GRADIENT_FILL_OP_FLAG   0x000000FFu

/* ---- Static pool limits ---- */

#define MSIMG32_MAX_SURFACES    32u
#define MSIMG32_MAX_MESH        4096u
#define MSIMG32_MAX_VERTICES    4096u
#define MSIMG32_HANDLE_BASE     0x4D530001u
#define MSIMG32_POOL_BYTES      (256u * 1024u)
#define MSIMG32_SNAPSHOT_PIXELS 16384u

/* ---- Win32 structures (wingdi.h) ---- */

typedef struct {
    BYTE BlendOp;
    BYTE BlendFlags;
    BYTE SourceConstantAlpha;
    BYTE AlphaFormat;
} BLENDFUNCTION;

typedef struct {
    LONG    x;
    LONG    y;
    COLOR16 Red;
    COLOR16 Green;
    COLOR16 Blue;
    COLOR16 Alpha;
} TRIVERTEX;

typedef struct {
    ULONG UpperLeft;
    ULONG LowerRight;
} GRADIENT_RECT;

typedef struct {
    ULONG Vertex1;
    ULONG Vertex2;
    ULONG Vertex3;
} GRADIENT_TRIANGLE;

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} RECT;

typedef struct {
    uint32_t handle;
    uint8_t *bits;
    int32_t  width;
    int32_t  height;
    uint32_t stride_bytes;
    BYTE     in_use;
    BYTE     is_memory_dc;
    BYTE     has_clip;
    BYTE     reserved;
    RECT     clip_rect;
} MSIMG32_SURFACE;

/* ---- Static state ---- */

static DWORD           g_last_error = ERROR_SUCCESS;
static MSIMG32_SURFACE g_surfaces[MSIMG32_MAX_SURFACES];
static uint32_t        g_next_handle_seq = 0u;

static uint8_t  g_pool[MSIMG32_POOL_BYTES] __attribute__((aligned(16)));
static uint32_t g_pool_used = 0u;

static uint32_t g_snapshot[MSIMG32_SNAPSHOT_PIXELS] __attribute__((aligned(16)));

/* ---- Internal helpers ---- */

static void set_error(DWORD code) {
    g_last_error = code;
}

static int32_t min_i32(int32_t a, int32_t b) {
    return a < b ? a : b;
}

static int32_t max_i32(int32_t a, int32_t b) {
    return a > b ? a : b;
}

static uint32_t clamp_u32_255(uint32_t v) {
    return v > 255u ? 255u : v;
}

static uint32_t clamp_i64_255(int64_t v) {
    if (v <= 0) {
        return 0u;
    }
    if (v >= 255) {
        return 255u;
    }
    return (uint32_t)v;
}

static uint32_t mul_div_255(uint32_t a, uint32_t b) {
    return (a * b + 127u) / 255u;
}

static uint32_t load_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void store_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static BOOL check_surface_params(
    const void *bits,
    int32_t width,
    int32_t height,
    uint32_t stride_bytes
) {
    uint64_t min_stride;
    uint64_t total_bytes;
    uintptr_t base;

    if (bits == NULL || width <= 0 || height <= 0) {
        return FALSE;
    }
    min_stride = (uint64_t)(uint32_t)width * 4ull;
    if ((uint64_t)stride_bytes < min_stride) {
        return FALSE;
    }
    /* Reject non-4-byte-aligned row strides so pixel indexing stays aligned. */
    if ((stride_bytes & 3u) != 0u) {
        return FALSE;
    }
    total_bytes = (uint64_t)(uint32_t)height * (uint64_t)stride_bytes;
    if (total_bytes > 0xFFFFFFFFull) {
        return FALSE;
    }
    base = (uintptr_t)bits;
    if ((uint64_t)base + total_bytes > 0xFFFFFFFFull) {
        return FALSE;
    }
    return TRUE;
}

static BOOL ranges_overlap(
    const uint8_t *a,
    uint64_t a_len,
    const uint8_t *b,
    uint64_t b_len
) {
    uintptr_t a0 = (uintptr_t)a;
    uintptr_t b0 = (uintptr_t)b;
    uint64_t a1 = (uint64_t)a0 + a_len;
    uint64_t b1 = (uint64_t)b0 + b_len;
    return ((uint64_t)a0 < b1) && ((uint64_t)b0 < a1);
}

static BOOL compute_clip_bounds(
    int32_t dst_w,
    int32_t dst_h,
    const RECT *clip_rect,
    RECT *out_clip
) {
    int32_t cl = 0;
    int32_t ct = 0;
    int32_t cr = dst_w;
    int32_t cb = dst_h;

    if (dst_w <= 0 || dst_h <= 0) {
        return FALSE;
    }
    if (clip_rect != NULL) {
        if (clip_rect->left > cl) {
            cl = clip_rect->left;
        }
        if (clip_rect->top > ct) {
            ct = clip_rect->top;
        }
        if (clip_rect->right < cr) {
            cr = clip_rect->right;
        }
        if (clip_rect->bottom < cb) {
            cb = clip_rect->bottom;
        }
    }
    if (cl >= cr || ct >= cb) {
        return FALSE;
    }
    out_clip->left = cl;
    out_clip->top = ct;
    out_clip->right = cr;
    out_clip->bottom = cb;
    return TRUE;
}

static BOOL check_src_rect_in_bounds(
    int32_t src_w,
    int32_t src_h,
    int32_t sx,
    int32_t sy,
    int32_t sw,
    int32_t sh
) {
    int64_t sx1;
    int64_t sy1;

    if (sw <= 0 || sh <= 0) {
        return FALSE;
    }
    if (sx < 0 || sy < 0) {
        return FALSE;
    }
    sx1 = (int64_t)sx + (int64_t)sw;
    sy1 = (int64_t)sy + (int64_t)sh;
    if (sx1 > (int64_t)src_w || sy1 > (int64_t)src_h) {
        return FALSE;
    }
    return TRUE;
}

static MSIMG32_SURFACE *find_surface(HDC hdc) {
    uint32_t i;
    if (hdc == 0u) {
        return NULL;
    }
    for (i = 0u; i < MSIMG32_MAX_SURFACES; i++) {
        if (g_surfaces[i].in_use && g_surfaces[i].handle == hdc) {
            return &g_surfaces[i];
        }
    }
    return NULL;
}

static uint32_t blend_pixel_internal(
    uint32_t dst_px,
    uint32_t src_px,
    BYTE source_constant_alpha,
    BYTE alpha_format,
    BYTE preserve_dst_alpha
) {
    uint32_t sca = (uint32_t)source_constant_alpha;
    uint32_t use_src_alpha = ((uint32_t)alpha_format & AC_SRC_ALPHA) != 0u;

    uint32_t sb = src_px & 0xFFu;
    uint32_t sg = (src_px >> 8) & 0xFFu;
    uint32_t sr = (src_px >> 16) & 0xFFu;
    uint32_t sa = (src_px >> 24) & 0xFFu;

    uint32_t db = dst_px & 0xFFu;
    uint32_t dg = (dst_px >> 8) & 0xFFu;
    uint32_t dr = (dst_px >> 16) & 0xFFu;
    uint32_t da = (dst_px >> 24) & 0xFFu;

    uint32_t ob;
    uint32_t og;
    uint32_t or_;
    uint32_t oa;

    if (use_src_alpha) {
        /* Premultiplied per-pixel alpha scaled by SourceConstantAlpha. */
        uint32_t ea = mul_div_255(sa, sca);
        uint32_t er = mul_div_255(sr, sca);
        uint32_t eg = mul_div_255(sg, sca);
        uint32_t eb = mul_div_255(sb, sca);
        uint32_t inv = 255u - ea;

        ob = clamp_u32_255(eb + mul_div_255(db, inv));
        og = clamp_u32_255(eg + mul_div_255(dg, inv));
        or_ = clamp_u32_255(er + mul_div_255(dr, inv));
        if (preserve_dst_alpha) {
            oa = clamp_u32_255(ea + mul_div_255(da, inv));
        } else {
            oa = 255u;
        }
    } else {
        /* Straight constant alpha blend (AC_SRC_OVER without AC_SRC_ALPHA). */
        uint32_t inv = 255u - sca;

        ob = clamp_u32_255((sb * sca + db * inv + 127u) / 255u);
        og = clamp_u32_255((sg * sca + dg * inv + 127u) / 255u);
        or_ = clamp_u32_255((sr * sca + dr * inv + 127u) / 255u);
        if (preserve_dst_alpha) {
            oa = clamp_u32_255(sca + mul_div_255(da, inv));
        } else {
            oa = 255u;
        }
    }

    return ob | (og << 8) | (or_ << 16) | (oa << 24);
}

static int64_t edge_fn(
    int32_t ax,
    int32_t ay,
    int32_t bx,
    int32_t by,
    int32_t px,
    int32_t py
) {
    return ((int64_t)px - (int64_t)ax) * ((int64_t)by - (int64_t)ay) -
           ((int64_t)py - (int64_t)ay) * ((int64_t)bx - (int64_t)ax);
}

static BOOL is_top_left_edge(
    int32_t ax,
    int32_t ay,
    int32_t bx,
    int32_t by
) {
    /* For CCW positive-area winding in top-down screen coords (y down):
     * edge (a -> b) goes clockwise visually; top edge has dy == 0 && dx > 0,
     * left edge has dy > 0. */
    int64_t dx = (int64_t)bx - (int64_t)ax;
    int64_t dy = (int64_t)by - (int64_t)ay;
    return (dy == 0 && dx < 0) || (dy > 0);
}

static uint32_t lerp_trivertex_bgra(
    const TRIVERTEX *a,
    const TRIVERTEX *b,
    int64_t num,
    int64_t den
) {
    int64_t half;
    int64_t r16;
    int64_t g16;
    int64_t b16;
    int64_t a16;
    uint32_t r;
    uint32_t g;
    uint32_t bl;
    uint32_t al;

    if (den <= 0) {
        r = (uint32_t)a->Red >> 8;
        g = (uint32_t)a->Green >> 8;
        bl = (uint32_t)a->Blue >> 8;
        al = (a->Alpha == 0u && b->Alpha == 0u) ? 255u : ((uint32_t)a->Alpha >> 8);
        return bl | (g << 8) | (r << 16) | (al << 24);
    }

    if (num < 0) {
        num = 0;
    } else if (num > den) {
        num = den;
    }

    half = den / 2;
    r16 = (int64_t)a->Red + (((int64_t)b->Red - (int64_t)a->Red) * num + (b->Red >= a->Red ? half : -half)) / den;
    g16 = (int64_t)a->Green + (((int64_t)b->Green - (int64_t)a->Green) * num + (b->Green >= a->Green ? half : -half)) / den;
    b16 = (int64_t)a->Blue + (((int64_t)b->Blue - (int64_t)a->Blue) * num + (b->Blue >= a->Blue ? half : -half)) / den;
    a16 = (int64_t)a->Alpha + (((int64_t)b->Alpha - (int64_t)a->Alpha) * num + (b->Alpha >= a->Alpha ? half : -half)) / den;

    r = clamp_i64_255((r16 + 128) >> 8);
    g = clamp_i64_255((g16 + 128) >> 8);
    bl = clamp_i64_255((b16 + 128) >> 8);
    if (a->Alpha == 0u && b->Alpha == 0u) {
        al = 255u;
    } else {
        al = clamp_i64_255((a16 + 128) >> 8);
    }
    return bl | (g << 8) | (r << 16) | (al << 24);
}

static uint32_t bilerp_triangle_bgra(
    const TRIVERTEX *a,
    const TRIVERTEX *b,
    const TRIVERTEX *c,
    int64_t w0,
    int64_t w1,
    int64_t w2,
    int64_t area
) {
    int64_t scale = area * 256;
    int64_t half = scale / 2;
    int64_t r_num = (int64_t)a->Red * w0 + (int64_t)b->Red * w1 + (int64_t)c->Red * w2;
    int64_t g_num = (int64_t)a->Green * w0 + (int64_t)b->Green * w1 + (int64_t)c->Green * w2;
    int64_t b_num = (int64_t)a->Blue * w0 + (int64_t)b->Blue * w1 + (int64_t)c->Blue * w2;
    int64_t a_num = (int64_t)a->Alpha * w0 + (int64_t)b->Alpha * w1 + (int64_t)c->Alpha * w2;

    uint32_t r = clamp_i64_255((r_num + half) / scale);
    uint32_t g = clamp_i64_255((g_num + half) / scale);
    uint32_t bl = clamp_i64_255((b_num + half) / scale);
    uint32_t al;

    if (a->Alpha == 0u && b->Alpha == 0u && c->Alpha == 0u) {
        al = 255u;
    } else {
        al = clamp_i64_255((a_num + half) / scale);
    }
    return bl | (g << 8) | (r << 16) | (al << 24);
}

static BOOL copy_src_rect_to_snapshot(
    const uint8_t *src_bits,
    uint32_t src_stride,
    int32_t sx,
    int32_t sy,
    int32_t sw,
    int32_t sh
) {
    uint64_t count = (uint64_t)(uint32_t)sw * (uint64_t)(uint32_t)sh;
    int32_t row;
    int32_t col;

    if (count > MSIMG32_SNAPSHOT_PIXELS) {
        return FALSE;
    }
    for (row = 0; row < sh; row++) {
        const uint8_t *src_row = src_bits + (uint64_t)(uint32_t)(sy + row) * (uint64_t)src_stride + (uint64_t)(uint32_t)sx * 4ull;
        uint32_t *snap_row = &g_snapshot[(uint32_t)row * (uint32_t)sw];
        for (col = 0; col < sw; col++) {
            snap_row[col] = load_u32_le(src_row + (uint32_t)col * 4u);
        }
    }
    return TRUE;
}

static BOOL alpha_blend_impl(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    int32_t dx,
    int32_t dy,
    int32_t dw,
    int32_t dh,
    const uint8_t *src_bits,
    int32_t src_w,
    int32_t src_h,
    uint32_t src_stride,
    int32_t sx,
    int32_t sy,
    int32_t sw,
    int32_t sh,
    BYTE blend_op,
    BYTE blend_flags,
    BYTE source_constant_alpha,
    BYTE alpha_format,
    BYTE preserve_dst_alpha
) {
    RECT clip;
    int64_t dst_x0;
    int64_t dst_y0;
    int64_t dst_x1;
    int64_t dst_y1;
    int32_t x0;
    int32_t y0;
    int32_t x1;
    int32_t y1;
    int32_t row;
    int32_t col;
    uint64_t dst_total;
    uint64_t src_total;
    BOOL overlap;
    BOOL use_snapshot = FALSE;
    const uint8_t *eff_src = src_bits;
    uint32_t eff_src_stride = src_stride;
    int32_t eff_sx = sx;
    int32_t eff_sy = sy;

    if (!check_surface_params(dst_bits, dst_w, dst_h, dst_stride) ||
        !check_surface_params(src_bits, src_w, src_h, src_stride)) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    /* Win32 spec: only AC_SRC_OVER is defined, BlendFlags must be 0,
     * and only AC_SRC_ALPHA (0x01) is a valid AlphaFormat bit. */
    if (blend_op != AC_SRC_OVER ||
        blend_flags != 0u ||
        (alpha_format & (BYTE)(~AC_SRC_ALPHA)) != 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (!check_src_rect_in_bounds(src_w, src_h, sx, sy, sw, sh)) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (source_constant_alpha == 0u) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (!compute_clip_bounds(dst_w, dst_h, clip_rect, &clip)) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    dst_x0 = (int64_t)dx;
    dst_y0 = (int64_t)dy;
    dst_x1 = dst_x0 + (int64_t)dw;
    dst_y1 = dst_y0 + (int64_t)dh;

    if (dst_x0 >= (int64_t)clip.right || dst_y0 >= (int64_t)clip.bottom ||
        dst_x1 <= (int64_t)clip.left || dst_y1 <= (int64_t)clip.top) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    x0 = (int32_t)(dst_x0 > (int64_t)clip.left ? dst_x0 : (int64_t)clip.left);
    y0 = (int32_t)(dst_y0 > (int64_t)clip.top ? dst_y0 : (int64_t)clip.top);
    x1 = (int32_t)(dst_x1 < (int64_t)clip.right ? dst_x1 : (int64_t)clip.right);
    y1 = (int32_t)(dst_y1 < (int64_t)clip.bottom ? dst_y1 : (int64_t)clip.bottom);

    dst_total = (uint64_t)(uint32_t)dst_h * (uint64_t)dst_stride;
    src_total = (uint64_t)(uint32_t)src_h * (uint64_t)src_stride;
    overlap = ranges_overlap(dst_bits, dst_total, src_bits, src_total);

    if (overlap) {
        if (copy_src_rect_to_snapshot(src_bits, src_stride, sx, sy, sw, sh)) {
            use_snapshot = TRUE;
            eff_src = (const uint8_t *)g_snapshot;
            eff_src_stride = (uint32_t)sw * 4u;
            eff_sx = 0;
            eff_sy = 0;
        } else if (dw != sw || dh != sh) {
            set_error(ERROR_NOT_ENOUGH_MEMORY);
            return FALSE;
        }
    }

    if (dw == sw && dh == sh) {
        /* 1:1 unstretched path; handle overlap direction if snapshot was not used. */
        BOOL reverse_y = (overlap && !use_snapshot && dy > sy);
        BOOL reverse_x = (overlap && !use_snapshot && dy == sy && dx > sx);
        int32_t r_start = reverse_y ? (y1 - 1) : y0;
        int32_t r_end = reverse_y ? (y0 - 1) : y1;
        int32_t r_step = reverse_y ? -1 : 1;
        int32_t c_start = reverse_x ? (x1 - 1) : x0;
        int32_t c_end = reverse_x ? (x0 - 1) : x1;
        int32_t c_step = reverse_x ? -1 : 1;

        for (row = r_start; row != r_end; row += r_step) {
            int32_t srow = eff_sy + (row - dy);
            uint8_t *dst_row = dst_bits + (uint64_t)(uint32_t)row * (uint64_t)dst_stride;
            const uint8_t *src_row = eff_src + (uint64_t)(uint32_t)srow * (uint64_t)eff_src_stride;

            for (col = c_start; col != c_end; col += c_step) {
                int32_t scol = eff_sx + (col - dx);
                uint8_t *dp = dst_row + (uint32_t)col * 4u;
                const uint8_t *sp = src_row + (uint32_t)scol * 4u;
                uint32_t dst_px = load_u32_le(dp);
                uint32_t src_px = load_u32_le(sp);
                uint32_t out_px;

                if (source_constant_alpha == 255u && ((uint32_t)alpha_format & AC_SRC_ALPHA) == 0u) {
                    out_px = preserve_dst_alpha ? src_px : (src_px | 0xFF000000u);
                } else {
                    out_px = blend_pixel_internal(dst_px, src_px, source_constant_alpha, alpha_format, preserve_dst_alpha);
                }
                store_u32_le(dp, out_px);
            }
        }
    } else {
        /* Nearest-neighbor stretch path with 64-bit ratio arithmetic. */
        for (row = y0; row < y1; row++) {
            int32_t srow = eff_sy + (int32_t)(((int64_t)row - dst_y0) * (int64_t)sh / (int64_t)dh);
            uint8_t *dst_row = dst_bits + (uint64_t)(uint32_t)row * (uint64_t)dst_stride;
            const uint8_t *src_row = eff_src + (uint64_t)(uint32_t)srow * (uint64_t)eff_src_stride;

            for (col = x0; col < x1; col++) {
                int32_t scol = eff_sx + (int32_t)(((int64_t)col - dst_x0) * (int64_t)sw / (int64_t)dw);
                uint8_t *dp = dst_row + (uint32_t)col * 4u;
                const uint8_t *sp = src_row + (uint32_t)scol * 4u;
                uint32_t dst_px = load_u32_le(dp);
                uint32_t src_px = load_u32_le(sp);
                uint32_t out_px;

                if (source_constant_alpha == 255u && ((uint32_t)alpha_format & AC_SRC_ALPHA) == 0u) {
                    out_px = preserve_dst_alpha ? src_px : (src_px | 0xFF000000u);
                } else {
                    out_px = blend_pixel_internal(dst_px, src_px, source_constant_alpha, alpha_format, preserve_dst_alpha);
                }
                store_u32_le(dp, out_px);
            }
        }
    }

    set_error(ERROR_SUCCESS);
    return TRUE;
}

static BOOL transparent_blt_impl(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    int32_t dx,
    int32_t dy,
    int32_t dw,
    int32_t dh,
    const uint8_t *src_bits,
    int32_t src_w,
    int32_t src_h,
    uint32_t src_stride,
    int32_t sx,
    int32_t sy,
    int32_t sw,
    int32_t sh,
    uint32_t key_rgb_bgra
) {
    RECT clip;
    int64_t dst_x0;
    int64_t dst_y0;
    int64_t dst_x1;
    int64_t dst_y1;
    int32_t x0;
    int32_t y0;
    int32_t x1;
    int32_t y1;
    int32_t row;
    int32_t col;
    uint64_t dst_total;
    uint64_t src_total;
    BOOL overlap;
    BOOL use_snapshot = FALSE;
    const uint8_t *eff_src = src_bits;
    uint32_t eff_src_stride = src_stride;
    int32_t eff_sx = sx;
    int32_t eff_sy = sy;
    uint32_t key_masked = key_rgb_bgra & 0x00FFFFFFu;

    if (!check_surface_params(dst_bits, dst_w, dst_h, dst_stride) ||
        !check_surface_params(src_bits, src_w, src_h, src_stride)) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (!check_src_rect_in_bounds(src_w, src_h, sx, sy, sw, sh)) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (!compute_clip_bounds(dst_w, dst_h, clip_rect, &clip)) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    dst_x0 = (int64_t)dx;
    dst_y0 = (int64_t)dy;
    dst_x1 = dst_x0 + (int64_t)dw;
    dst_y1 = dst_y0 + (int64_t)dh;

    if (dst_x0 >= (int64_t)clip.right || dst_y0 >= (int64_t)clip.bottom ||
        dst_x1 <= (int64_t)clip.left || dst_y1 <= (int64_t)clip.top) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    x0 = (int32_t)(dst_x0 > (int64_t)clip.left ? dst_x0 : (int64_t)clip.left);
    y0 = (int32_t)(dst_y0 > (int64_t)clip.top ? dst_y0 : (int64_t)clip.top);
    x1 = (int32_t)(dst_x1 < (int64_t)clip.right ? dst_x1 : (int64_t)clip.right);
    y1 = (int32_t)(dst_y1 < (int64_t)clip.bottom ? dst_y1 : (int64_t)clip.bottom);

    dst_total = (uint64_t)(uint32_t)dst_h * (uint64_t)dst_stride;
    src_total = (uint64_t)(uint32_t)src_h * (uint64_t)src_stride;
    overlap = ranges_overlap(dst_bits, dst_total, src_bits, src_total);

    if (overlap) {
        if (copy_src_rect_to_snapshot(src_bits, src_stride, sx, sy, sw, sh)) {
            use_snapshot = TRUE;
            eff_src = (const uint8_t *)g_snapshot;
            eff_src_stride = (uint32_t)sw * 4u;
            eff_sx = 0;
            eff_sy = 0;
        } else if (dw != sw || dh != sh) {
            set_error(ERROR_NOT_ENOUGH_MEMORY);
            return FALSE;
        }
    }

    if (dw == sw && dh == sh) {
        BOOL reverse_y = (overlap && !use_snapshot && dy > sy);
        BOOL reverse_x = (overlap && !use_snapshot && dy == sy && dx > sx);
        int32_t r_start = reverse_y ? (y1 - 1) : y0;
        int32_t r_end = reverse_y ? (y0 - 1) : y1;
        int32_t r_step = reverse_y ? -1 : 1;
        int32_t c_start = reverse_x ? (x1 - 1) : x0;
        int32_t c_end = reverse_x ? (x0 - 1) : x1;
        int32_t c_step = reverse_x ? -1 : 1;

        for (row = r_start; row != r_end; row += r_step) {
            int32_t srow = eff_sy + (row - dy);
            uint8_t *dst_row = dst_bits + (uint64_t)(uint32_t)row * (uint64_t)dst_stride;
            const uint8_t *src_row = eff_src + (uint64_t)(uint32_t)srow * (uint64_t)eff_src_stride;

            for (col = c_start; col != c_end; col += c_step) {
                int32_t scol = eff_sx + (col - dx);
                uint32_t src_px = load_u32_le(src_row + (uint32_t)scol * 4u);
                if ((src_px & 0x00FFFFFFu) != key_masked) {
                    store_u32_le(dst_row + (uint32_t)col * 4u, src_px | 0xFF000000u);
                }
            }
        }
    } else {
        for (row = y0; row < y1; row++) {
            int32_t srow = eff_sy + (int32_t)(((int64_t)row - dst_y0) * (int64_t)sh / (int64_t)dh);
            uint8_t *dst_row = dst_bits + (uint64_t)(uint32_t)row * (uint64_t)dst_stride;
            const uint8_t *src_row = eff_src + (uint64_t)(uint32_t)srow * (uint64_t)eff_src_stride;

            for (col = x0; col < x1; col++) {
                int32_t scol = eff_sx + (int32_t)(((int64_t)col - dst_x0) * (int64_t)sw / (int64_t)dw);
                uint32_t src_px = load_u32_le(src_row + (uint32_t)scol * 4u);
                if ((src_px & 0x00FFFFFFu) != key_masked) {
                    store_u32_le(dst_row + (uint32_t)col * 4u, src_px | 0xFF000000u);
                }
            }
        }
    }

    set_error(ERROR_SUCCESS);
    return TRUE;
}

static BOOL gradient_fill_rect_impl(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    const TRIVERTEX *v0,
    const TRIVERTEX *v1,
    ULONG mode
) {
    RECT clip;
    int64_t x0;
    int64_t x1;
    int64_t y0;
    int64_t y1;
    BOOL flip_x;
    BOOL flip_y;
    const TRIVERTEX *c_start;
    const TRIVERTEX *c_end;
    int32_t cx0;
    int32_t cy0;
    int32_t cx1;
    int32_t cy1;
    int64_t span_x;
    int64_t span_y;
    int32_t y;
    int32_t x;

    if (!check_surface_params(dst_bits, dst_w, dst_h, dst_stride) || v0 == NULL || v1 == NULL) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (mode != GRADIENT_FILL_RECT_H && mode != GRADIENT_FILL_RECT_V) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (v0->x <= v1->x) {
        x0 = (int64_t)v0->x;
        x1 = (int64_t)v1->x;
        flip_x = FALSE;
    } else {
        x0 = (int64_t)v1->x;
        x1 = (int64_t)v0->x;
        flip_x = TRUE;
    }
    if (v0->y <= v1->y) {
        y0 = (int64_t)v0->y;
        y1 = (int64_t)v1->y;
        flip_y = FALSE;
    } else {
        y0 = (int64_t)v1->y;
        y1 = (int64_t)v0->y;
        flip_y = TRUE;
    }

    if (x0 >= x1 || y0 >= y1) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (!compute_clip_bounds(dst_w, dst_h, clip_rect, &clip)) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (x0 >= (int64_t)clip.right || y0 >= (int64_t)clip.bottom ||
        x1 <= (int64_t)clip.left || y1 <= (int64_t)clip.top) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    cx0 = (int32_t)(x0 > (int64_t)clip.left ? x0 : (int64_t)clip.left);
    cy0 = (int32_t)(y0 > (int64_t)clip.top ? y0 : (int64_t)clip.top);
    cx1 = (int32_t)(x1 < (int64_t)clip.right ? x1 : (int64_t)clip.right);
    cy1 = (int32_t)(y1 < (int64_t)clip.bottom ? y1 : (int64_t)clip.bottom);

    span_x = x1 - x0;
    span_y = y1 - y0;

    if (mode == GRADIENT_FILL_RECT_H) {
        c_start = flip_x ? v1 : v0;
        c_end = flip_x ? v0 : v1;
        for (x = cx0; x < cx1; x++) {
            uint32_t color = lerp_trivertex_bgra(c_start, c_end, (int64_t)x - x0, span_x);
            for (y = cy0; y < cy1; y++) {
                uint8_t *dst_row = dst_bits + (uint64_t)(uint32_t)y * (uint64_t)dst_stride;
                store_u32_le(dst_row + (uint32_t)x * 4u, color);
            }
        }
    } else {
        c_start = flip_y ? v1 : v0;
        c_end = flip_y ? v0 : v1;
        for (y = cy0; y < cy1; y++) {
            uint32_t color = lerp_trivertex_bgra(c_start, c_end, (int64_t)y - y0, span_y);
            uint8_t *dst_row = dst_bits + (uint64_t)(uint32_t)y * (uint64_t)dst_stride;
            for (x = cx0; x < cx1; x++) {
                store_u32_le(dst_row + (uint32_t)x * 4u, color);
            }
        }
    }

    set_error(ERROR_SUCCESS);
    return TRUE;
}

static BOOL gradient_fill_triangle_impl(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    const TRIVERTEX *v0,
    const TRIVERTEX *v1,
    const TRIVERTEX *v2
) {
    RECT clip;
    int64_t area;
    const TRIVERTEX *a;
    const TRIVERTEX *b;
    const TRIVERTEX *c;
    int32_t min_x;
    int32_t min_y;
    int32_t max_x;
    int32_t max_y;
    BOOL tl0;
    BOOL tl1;
    BOOL tl2;
    int32_t y;
    int32_t x;

    if (!check_surface_params(dst_bits, dst_w, dst_h, dst_stride) ||
        v0 == NULL || v1 == NULL || v2 == NULL) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    area = edge_fn(v0->x, v0->y, v1->x, v1->y, v2->x, v2->y);
    if (area == 0) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (area > 0) {
        a = v0;
        b = v1;
        c = v2;
    } else {
        a = v0;
        b = v2;
        c = v1;
        area = -area;
    }

    if (!compute_clip_bounds(dst_w, dst_h, clip_rect, &clip)) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    min_x = min_i32(min_i32(a->x, b->x), c->x);
    min_y = min_i32(min_i32(a->y, b->y), c->y);
    max_x = max_i32(max_i32(a->x, b->x), c->x);
    max_y = max_i32(max_i32(a->y, b->y), c->y);

    min_x = max_i32(min_x, clip.left);
    min_y = max_i32(min_y, clip.top);
    max_x = min_i32(max_x, clip.right);
    max_y = min_i32(max_y, clip.bottom);

    if (min_x >= max_x || min_y >= max_y) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }

    tl0 = is_top_left_edge(b->x, b->y, c->x, c->y);
    tl1 = is_top_left_edge(c->x, c->y, a->x, a->y);
    tl2 = is_top_left_edge(a->x, a->y, b->x, b->y);

    for (y = min_y; y < max_y; y++) {
        uint8_t *dst_row = dst_bits + (uint64_t)(uint32_t)y * (uint64_t)dst_stride;
        for (x = min_x; x < max_x; x++) {
            int64_t w0 = edge_fn(b->x, b->y, c->x, c->y, x, y);
            int64_t w1 = edge_fn(c->x, c->y, a->x, a->y, x, y);
            int64_t w2 = edge_fn(a->x, a->y, b->x, b->y, x, y);

            if ((w0 > 0 || (w0 == 0 && tl0)) &&
                (w1 > 0 || (w1 == 0 && tl1)) &&
                (w2 > 0 || (w2 == 0 && tl2))) {
                uint32_t color = bilerp_triangle_bgra(a, b, c, w0, w1, w2, area);
                store_u32_le(dst_row + (uint32_t)x * 4u, color);
            }
        }
    }

    set_error(ERROR_SUCCESS);
    return TRUE;
}

/* ---- Public pool and diagnostic exports ---- */

WASM_EXPORT void *msimg32_pool_base(void) {
    return (void *)g_pool;
}

WASM_EXPORT uint32_t msimg32_pool_capacity(void) {
    return MSIMG32_POOL_BYTES;
}

WASM_EXPORT uint32_t msimg32_pool_used(void) {
    return g_pool_used;
}

WASM_EXPORT void msimg32_pool_reset(void) {
    g_pool_used = 0u;
}

WASM_EXPORT void *msimg32_pool_alloc(uint32_t bytes, uint32_t align) {
    uint32_t eff_align = align;
    uint32_t mask;
    uint32_t start;
    uint64_t end;

    if (eff_align == 0u) {
        eff_align = 4u;
    }
    if ((eff_align & (eff_align - 1u)) != 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return NULL;
    }
    mask = eff_align - 1u;
    start = (g_pool_used + mask) & ~mask;
    end = (uint64_t)start + (uint64_t)bytes;
    if (end > (uint64_t)MSIMG32_POOL_BYTES) {
        set_error(ERROR_NOT_ENOUGH_MEMORY);
        return NULL;
    }
    g_pool_used = (uint32_t)end;
    set_error(ERROR_SUCCESS);
    return (void *)(g_pool + start);
}

WASM_EXPORT DWORD msimg32_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void msimg32_reset_all(void) {
    uint32_t i;
    for (i = 0u; i < MSIMG32_MAX_SURFACES; i++) {
        g_surfaces[i].handle = 0u;
        g_surfaces[i].bits = NULL;
        g_surfaces[i].width = 0;
        g_surfaces[i].height = 0;
        g_surfaces[i].stride_bytes = 0u;
        g_surfaces[i].in_use = 0u;
        g_surfaces[i].is_memory_dc = 0u;
        g_surfaces[i].has_clip = 0u;
        g_surfaces[i].reserved = 0u;
        g_surfaces[i].clip_rect.left = 0;
        g_surfaces[i].clip_rect.top = 0;
        g_surfaces[i].clip_rect.right = 0;
        g_surfaces[i].clip_rect.bottom = 0;
    }
    g_next_handle_seq = 0u;
    g_pool_used = 0u;
    g_last_error = ERROR_SUCCESS;
}

/* ---- Public pixel math and validation exports ---- */

WASM_EXPORT uint32_t msimg32_pack_bgra(BYTE b, BYTE g, BYTE r, BYTE a) {
    return ((uint32_t)b) |
           ((uint32_t)g << 8) |
           ((uint32_t)r << 16) |
           ((uint32_t)a << 24);
}

WASM_EXPORT uint32_t msimg32_pack_blend_function(
    BYTE blend_op,
    BYTE blend_flags,
    BYTE source_constant_alpha,
    BYTE alpha_format
) {
    return ((uint32_t)blend_op) |
           ((uint32_t)blend_flags << 8) |
           ((uint32_t)source_constant_alpha << 16) |
           ((uint32_t)alpha_format << 24);
}

WASM_EXPORT uint32_t msimg32_colorref_to_bgra(COLORREF cr, BYTE alpha) {
    BYTE r = (BYTE)(cr & 0xFFu);
    BYTE g = (BYTE)((cr >> 8) & 0xFFu);
    BYTE b = (BYTE)((cr >> 16) & 0xFFu);
    return msimg32_pack_bgra(b, g, r, alpha);
}

WASM_EXPORT uint32_t msimg32_blend_pixel_over(
    uint32_t dst_bgra,
    uint32_t src_bgra,
    BYTE source_constant_alpha,
    BYTE alpha_format,
    BYTE preserve_dst_alpha
) {
    return blend_pixel_internal(
        dst_bgra,
        src_bgra,
        source_constant_alpha,
        alpha_format,
        preserve_dst_alpha
    );
}

WASM_EXPORT BOOL msimg32_validate_blend_function(uint32_t blend_func_packed) {
    BYTE blend_op = (BYTE)(blend_func_packed & 0xFFu);
    BYTE blend_flags = (BYTE)((blend_func_packed >> 8) & 0xFFu);
    BYTE alpha_format = (BYTE)((blend_func_packed >> 24) & 0xFFu);

    if (blend_op != AC_SRC_OVER ||
        blend_flags != 0u ||
        (alpha_format & (BYTE)(~AC_SRC_ALPHA)) != 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL msimg32_clip_rect(
    const RECT *in_rect,
    const RECT *clip_rect,
    RECT *out_rect
) {
    int32_t l;
    int32_t t;
    int32_t r;
    int32_t b;

    if (in_rect == NULL || clip_rect == NULL || out_rect == NULL) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    l = max_i32(in_rect->left, clip_rect->left);
    t = max_i32(in_rect->top, clip_rect->top);
    r = min_i32(in_rect->right, clip_rect->right);
    b = min_i32(in_rect->bottom, clip_rect->bottom);
    if (l >= r || t >= b) {
        out_rect->left = 0;
        out_rect->top = 0;
        out_rect->right = 0;
        out_rect->bottom = 0;
        set_error(ERROR_SUCCESS);
        return FALSE;
    }
    out_rect->left = l;
    out_rect->top = t;
    out_rect->right = r;
    out_rect->bottom = b;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL msimg32_check_surface(
    const void *bits,
    int32_t width,
    int32_t height,
    uint32_t stride_bytes
) {
    BOOL ok = check_surface_params(bits, width, height, stride_bytes);
    set_error(ok ? ERROR_SUCCESS : ERROR_INVALID_PARAMETER);
    return ok;
}

/* ---- Public direct BGRA32 rasterizer exports ---- */

WASM_EXPORT BOOL msimg32_alpha_blend_bgra32(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    int32_t dx,
    int32_t dy,
    int32_t dw,
    int32_t dh,
    const uint8_t *src_bits,
    int32_t src_w,
    int32_t src_h,
    uint32_t src_stride,
    int32_t sx,
    int32_t sy,
    int32_t sw,
    int32_t sh,
    BYTE blend_op,
    BYTE blend_flags,
    BYTE source_constant_alpha,
    BYTE alpha_format,
    BYTE preserve_dst_alpha
) {
    return alpha_blend_impl(
        dst_bits, dst_w, dst_h, dst_stride, clip_rect,
        dx, dy, dw, dh,
        src_bits, src_w, src_h, src_stride,
        sx, sy, sw, sh,
        blend_op, blend_flags, source_constant_alpha, alpha_format,
        preserve_dst_alpha
    );
}

WASM_EXPORT BOOL msimg32_alpha_blend_packed(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    int32_t dx,
    int32_t dy,
    int32_t dw,
    int32_t dh,
    const uint8_t *src_bits,
    int32_t src_w,
    int32_t src_h,
    uint32_t src_stride,
    int32_t sx,
    int32_t sy,
    int32_t sw,
    int32_t sh,
    uint32_t blend_func_packed,
    BYTE preserve_dst_alpha
) {
    BYTE blend_op = (BYTE)(blend_func_packed & 0xFFu);
    BYTE blend_flags = (BYTE)((blend_func_packed >> 8) & 0xFFu);
    BYTE sca = (BYTE)((blend_func_packed >> 16) & 0xFFu);
    BYTE alpha_fmt = (BYTE)((blend_func_packed >> 24) & 0xFFu);

    return alpha_blend_impl(
        dst_bits, dst_w, dst_h, dst_stride, clip_rect,
        dx, dy, dw, dh,
        src_bits, src_w, src_h, src_stride,
        sx, sy, sw, sh,
        blend_op, blend_flags, sca, alpha_fmt,
        preserve_dst_alpha
    );
}

WASM_EXPORT BOOL msimg32_alpha_blend_1to1_bgra32(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    int32_t dx,
    int32_t dy,
    const uint8_t *src_bits,
    int32_t src_w,
    int32_t src_h,
    uint32_t src_stride,
    int32_t sx,
    int32_t sy,
    int32_t w,
    int32_t h,
    BYTE source_constant_alpha,
    BYTE use_src_alpha,
    BYTE preserve_dst_alpha
) {
    BYTE fmt = use_src_alpha ? AC_SRC_ALPHA : 0u;
    return alpha_blend_impl(
        dst_bits, dst_w, dst_h, dst_stride, NULL,
        dx, dy, w, h,
        src_bits, src_w, src_h, src_stride,
        sx, sy, w, h,
        AC_SRC_OVER, 0u, source_constant_alpha, fmt,
        preserve_dst_alpha
    );
}

WASM_EXPORT BOOL msimg32_transparent_blt_bgra32(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    int32_t dx,
    int32_t dy,
    int32_t dw,
    int32_t dh,
    const uint8_t *src_bits,
    int32_t src_w,
    int32_t src_h,
    uint32_t src_stride,
    int32_t sx,
    int32_t sy,
    int32_t sw,
    int32_t sh,
    COLORREF cr_transparent
) {
    uint32_t key_bgra = msimg32_colorref_to_bgra(cr_transparent, 0u);
    return transparent_blt_impl(
        dst_bits, dst_w, dst_h, dst_stride, clip_rect,
        dx, dy, dw, dh,
        src_bits, src_w, src_h, src_stride,
        sx, sy, sw, sh,
        key_bgra
    );
}

WASM_EXPORT BOOL msimg32_transparent_blt_bgra_key(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    int32_t dx,
    int32_t dy,
    int32_t dw,
    int32_t dh,
    const uint8_t *src_bits,
    int32_t src_w,
    int32_t src_h,
    uint32_t src_stride,
    int32_t sx,
    int32_t sy,
    int32_t sw,
    int32_t sh,
    uint32_t key_bgra
) {
    return transparent_blt_impl(
        dst_bits, dst_w, dst_h, dst_stride, clip_rect,
        dx, dy, dw, dh,
        src_bits, src_w, src_h, src_stride,
        sx, sy, sw, sh,
        key_bgra
    );
}

WASM_EXPORT BOOL msimg32_gradient_fill_rect_bgra32(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    const TRIVERTEX *v0,
    const TRIVERTEX *v1,
    ULONG mode
) {
    return gradient_fill_rect_impl(
        dst_bits, dst_w, dst_h, dst_stride, clip_rect, v0, v1, mode
    );
}

WASM_EXPORT BOOL msimg32_gradient_fill_triangle_bgra32(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    const TRIVERTEX *v0,
    const TRIVERTEX *v1,
    const TRIVERTEX *v2
) {
    return gradient_fill_triangle_impl(
        dst_bits, dst_w, dst_h, dst_stride, clip_rect, v0, v1, v2
    );
}

WASM_EXPORT BOOL msimg32_gradient_fill_bgra32(
    uint8_t *dst_bits,
    int32_t dst_w,
    int32_t dst_h,
    uint32_t dst_stride,
    const RECT *clip_rect,
    const TRIVERTEX *p_vertex,
    ULONG n_vertex,
    const void *p_mesh,
    ULONG n_mesh,
    ULONG ul_mode
) {
    ULONG mode = ul_mode & GRADIENT_FILL_OP_FLAG;
    ULONG i;

    if (!check_surface_params(dst_bits, dst_w, dst_h, dst_stride)) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (mode != GRADIENT_FILL_RECT_H &&
        mode != GRADIENT_FILL_RECT_V &&
        mode != GRADIENT_FILL_TRIANGLE) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (n_vertex > MSIMG32_MAX_VERTICES || n_mesh > MSIMG32_MAX_MESH) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (n_mesh == 0u) {
        set_error(ERROR_SUCCESS);
        return TRUE;
    }
    if (p_vertex == NULL || p_mesh == NULL || n_vertex == 0u) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (mode == GRADIENT_FILL_RECT_H || mode == GRADIENT_FILL_RECT_V) {
        const GRADIENT_RECT *rects = (const GRADIENT_RECT *)p_mesh;
        for (i = 0u; i < n_mesh; i++) {
            ULONG i0 = rects[i].UpperLeft;
            ULONG i1 = rects[i].LowerRight;
            if (i0 >= n_vertex || i1 >= n_vertex) {
                set_error(ERROR_INVALID_PARAMETER);
                return FALSE;
            }
            if (!gradient_fill_rect_impl(
                    dst_bits, dst_w, dst_h, dst_stride, clip_rect,
                    &p_vertex[i0], &p_vertex[i1], mode)) {
                return FALSE;
            }
        }
    } else {
        const GRADIENT_TRIANGLE *tris = (const GRADIENT_TRIANGLE *)p_mesh;
        for (i = 0u; i < n_mesh; i++) {
            ULONG i0 = tris[i].Vertex1;
            ULONG i1 = tris[i].Vertex2;
            ULONG i2 = tris[i].Vertex3;
            if (i0 >= n_vertex || i1 >= n_vertex || i2 >= n_vertex) {
                set_error(ERROR_INVALID_PARAMETER);
                return FALSE;
            }
            if (!gradient_fill_triangle_impl(
                    dst_bits, dst_w, dst_h, dst_stride, clip_rect,
                    &p_vertex[i0], &p_vertex[i1], &p_vertex[i2])) {
                return FALSE;
            }
        }
    }

    set_error(ERROR_SUCCESS);
    return TRUE;
}

/* ---- Surface handle registry for Win32 HDC-based entry points ---- */

WASM_EXPORT HDC msimg32_register_surface(
    uint8_t *bits,
    int32_t width,
    int32_t height,
    uint32_t stride_bytes,
    BYTE is_memory_dc
) {
    uint32_t i;

    if (!check_surface_params(bits, width, height, stride_bytes)) {
        set_error(ERROR_INVALID_PARAMETER);
        return 0u;
    }
    for (i = 0u; i < MSIMG32_MAX_SURFACES; i++) {
        if (!g_surfaces[i].in_use) {
            uint32_t h = MSIMG32_HANDLE_BASE + g_next_handle_seq;
            g_next_handle_seq++;
            if (h == 0u) {
                h = MSIMG32_HANDLE_BASE;
            }
            g_surfaces[i].handle = h;
            g_surfaces[i].bits = bits;
            g_surfaces[i].width = width;
            g_surfaces[i].height = height;
            g_surfaces[i].stride_bytes = stride_bytes;
            g_surfaces[i].in_use = 1u;
            g_surfaces[i].is_memory_dc = is_memory_dc ? 1u : 0u;
            g_surfaces[i].has_clip = 0u;
            g_surfaces[i].reserved = 0u;
            g_surfaces[i].clip_rect.left = 0;
            g_surfaces[i].clip_rect.top = 0;
            g_surfaces[i].clip_rect.right = width;
            g_surfaces[i].clip_rect.bottom = height;
            set_error(ERROR_SUCCESS);
            return h;
        }
    }
    set_error(ERROR_NOT_ENOUGH_MEMORY);
    return 0u;
}

WASM_EXPORT BOOL msimg32_unregister_surface(HDC hdc) {
    MSIMG32_SURFACE *s = find_surface(hdc);
    if (s == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    s->handle = 0u;
    s->bits = NULL;
    s->width = 0;
    s->height = 0;
    s->stride_bytes = 0u;
    s->in_use = 0u;
    s->is_memory_dc = 0u;
    s->has_clip = 0u;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL msimg32_set_clip_rect(
    HDC hdc,
    int32_t left,
    int32_t top,
    int32_t right,
    int32_t bottom
) {
    MSIMG32_SURFACE *s = find_surface(hdc);
    if (s == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    s->has_clip = 1u;
    s->clip_rect.left = left;
    s->clip_rect.top = top;
    s->clip_rect.right = right;
    s->clip_rect.bottom = bottom;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL msimg32_clear_clip_rect(HDC hdc) {
    MSIMG32_SURFACE *s = find_surface(hdc);
    if (s == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    s->has_clip = 0u;
    s->clip_rect.left = 0;
    s->clip_rect.top = 0;
    s->clip_rect.right = s->width;
    s->clip_rect.bottom = s->height;
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL msimg32_get_surface_info(
    HDC hdc,
    int32_t *out_w,
    int32_t *out_h,
    uint32_t *out_stride
) {
    MSIMG32_SURFACE *s = find_surface(hdc);
    if (s == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (out_w != NULL) {
        *out_w = s->width;
    }
    if (out_h != NULL) {
        *out_h = s->height;
    }
    if (out_stride != NULL) {
        *out_stride = s->stride_bytes;
    }
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL msimg32_get_pixel(
    HDC hdc,
    int32_t x,
    int32_t y,
    uint32_t *out_bgra
) {
    MSIMG32_SURFACE *s = find_surface(hdc);
    const uint8_t *row;

    if (s == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (out_bgra == NULL || x < 0 || y < 0 || x >= s->width || y >= s->height) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    row = s->bits + (uint64_t)(uint32_t)y * (uint64_t)s->stride_bytes;
    *out_bgra = load_u32_le(row + (uint32_t)x * 4u);
    set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL msimg32_set_pixel(
    HDC hdc,
    int32_t x,
    int32_t y,
    uint32_t bgra
) {
    MSIMG32_SURFACE *s = find_surface(hdc);
    uint8_t *row;

    if (s == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (x < 0 || y < 0 || x >= s->width || y >= s->height) {
        set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    row = s->bits + (uint64_t)(uint32_t)y * (uint64_t)s->stride_bytes;
    store_u32_le(row + (uint32_t)x * 4u, bgra);
    set_error(ERROR_SUCCESS);
    return TRUE;
}

/* ---- Standard Win32 msimg32.dll entry points ---- */

WASM_EXPORT BOOL AlphaBlend(
    HDC hdcDest,
    int32_t xoriginDest,
    int32_t yoriginDest,
    int32_t wDest,
    int32_t hDest,
    HDC hdcSrc,
    int32_t xoriginSrc,
    int32_t yoriginSrc,
    int32_t wSrc,
    int32_t hSrc,
    uint32_t ftn
) {
    MSIMG32_SURFACE *dst = find_surface(hdcDest);
    MSIMG32_SURFACE *src = find_surface(hdcSrc);
    const RECT *clip;

    if (dst == NULL || src == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    clip = dst->has_clip ? &dst->clip_rect : NULL;
    return msimg32_alpha_blend_packed(
        dst->bits, dst->width, dst->height, dst->stride_bytes, clip,
        xoriginDest, yoriginDest, wDest, hDest,
        src->bits, src->width, src->height, src->stride_bytes,
        xoriginSrc, yoriginSrc, wSrc, hSrc,
        ftn, dst->is_memory_dc
    );
}

WASM_EXPORT BOOL TransparentBlt(
    HDC hdcDest,
    int32_t xoriginDest,
    int32_t yoriginDest,
    int32_t wDest,
    int32_t hDest,
    HDC hdcSrc,
    int32_t xoriginSrc,
    int32_t yoriginSrc,
    int32_t wSrc,
    int32_t hSrc,
    COLORREF crTransparent
) {
    MSIMG32_SURFACE *dst = find_surface(hdcDest);
    MSIMG32_SURFACE *src = find_surface(hdcSrc);
    const RECT *clip;

    if (dst == NULL || src == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    clip = dst->has_clip ? &dst->clip_rect : NULL;
    return msimg32_transparent_blt_bgra32(
        dst->bits, dst->width, dst->height, dst->stride_bytes, clip,
        xoriginDest, yoriginDest, wDest, hDest,
        src->bits, src->width, src->height, src->stride_bytes,
        xoriginSrc, yoriginSrc, wSrc, hSrc,
        crTransparent
    );
}

WASM_EXPORT BOOL GradientFill(
    HDC hdc,
    const TRIVERTEX *pVertex,
    ULONG nVertex,
    const void *pMesh,
    ULONG nMesh,
    ULONG ulMode
) {
    MSIMG32_SURFACE *dst = find_surface(hdc);
    const RECT *clip;

    if (dst == NULL) {
        set_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    clip = dst->has_clip ? &dst->clip_rect : NULL;
    return msimg32_gradient_fill_bgra32(
        dst->bits, dst->width, dst->height, dst->stride_bytes, clip,
        pVertex, nVertex, pMesh, nMesh, ulMode
    );
}
