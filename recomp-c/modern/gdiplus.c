/*
 * Modern Windows gdiplus.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK GDI+ Flat API contracts:
 *       gdiplusenums.h       (GpStatus, MatrixOrder, CombineMode,
 *                             ColorMatrixFlags, Unit)
 *       gdipluspixelformats.h (PixelFormat flags and bpp encodings,
 *                              1bpp through 64bppPARGB)
 *       gdipluscolormatrix.h (ColorMatrix 5x5 row-vector transform layout)
 *       gdiplusflat.h        (GdiplusStartup/Shutdown, Gdip*Matrix*,
 *                             Gdip*Region*, GdipCreateBitmapFromScan0,
 *                             GdipBitmapGetPixel/SetPixel, GdipDisposeImage)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/gdiplus_comdlg_usp/gdiplus_usp_imm.rs
 *         (GpStatus values, PIXEL_FORMAT_* constants, GdiplusStartupInput,
 *          gp_argb/gp_unpack_argb, gp_blend_over straight-alpha Porter-Duff
 *          source-over compositing, GdipCreateBitmapFromScan0, clear, fill)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef int32_t  BOOL;
typedef int32_t  INT;
typedef uint32_t UINT;
typedef int32_t  GpStatus;
typedef int32_t  PixelFormat;
typedef uint32_t ARGB;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- GpStatus (gdiplusenums.h) ---- */

#define Status_Ok                        0
#define Status_GenericError              1
#define Status_InvalidParameter          2
#define Status_OutOfMemory               3
#define Status_ObjectBusy                4
#define Status_InsufficientBuffer        5
#define Status_NotImplemented            6
#define Status_Win32Error                7
#define Status_WrongState                8
#define Status_Aborted                   9
#define Status_FileNotFound              10
#define Status_ValueOverflow             11
#define Status_AccessDenied              12
#define Status_UnknownImageFormat        13
#define Status_FontFamilyNotFound        14
#define Status_FontStyleNotFound         15
#define Status_NotTrueTypeFont           16
#define Status_UnsupportedGdiplusVersion 17
#define Status_GdiplusNotInitialized     18
#define Status_PropertyNotFound          19
#define Status_PropertyNotSupported      20

/* ---- MatrixOrder (gdiplusenums.h) ---- */

#define MatrixOrderPrepend 0
#define MatrixOrderAppend  1

/* ---- CombineMode (gdiplusenums.h) ---- */

#define CombineModeReplace    0
#define CombineModeIntersect  1
#define CombineModeUnion      2
#define CombineModeXor        3
#define CombineModeExclude    4
#define CombineModeComplement 5

/* ---- ColorMatrixFlags (gdipluscolormatrix.h) ---- */

#define ColorMatrixFlagsDefault   0
#define ColorMatrixFlagsSkipGrays 1
#define ColorMatrixFlagsAltGray   2

/* ---- PixelFormat flags and values (gdipluspixelformats.h) ---- */

#define PixelFormatIndexed    0x00010000
#define PixelFormatGDI        0x00020000
#define PixelFormatAlpha      0x00040000
#define PixelFormatPAlpha     0x00080000
#define PixelFormatExtended   0x00100000
#define PixelFormatCanonical  0x00200000
#define PixelFormatUndefined  0x00000000

#define PixelFormat1bppIndexed    0x00030101
#define PixelFormat4bppIndexed    0x00030402
#define PixelFormat8bppIndexed    0x00030803
#define PixelFormat16bppGrayScale 0x00101004
#define PixelFormat16bppRGB555    0x00021005
#define PixelFormat16bppRGB565    0x00021006
#define PixelFormat16bppARGB1555  0x00061007
#define PixelFormat24bppRGB       0x00021808
#define PixelFormat32bppRGB       0x00022009
#define PixelFormat32bppARGB      0x0026200A
#define PixelFormat32bppPARGB     0x000E200B
#define PixelFormat48bppRGB       0x0010300C
#define PixelFormat64bppARGB      0x0034400D
#define PixelFormat64bppPARGB     0x001C400E

/* ---- Unit (gdiplusenums.h) ---- */

#define UnitWorld   0
#define UnitDisplay 1
#define UnitPixel   2

/* ---- Structures ---- */

typedef struct {
    uint32_t GdiplusVersion;
    uint32_t DebugEventCallback;
    BOOL     SuppressBackgroundThread;
    BOOL     SuppressExternalCodecs;
} GdiplusStartupInput;

typedef struct {
    uint32_t NotificationHook;
    uint32_t NotificationUnhook;
} GdiplusStartupOutput;

typedef struct {
    float X;
    float Y;
} GpPointF;

typedef struct {
    int32_t X;
    int32_t Y;
} GpPoint;

typedef struct {
    float X;
    float Y;
    float Width;
    float Height;
} GpRectF;

/* ---- Static pool limits ---- */

#define GP_MAX_TOKENS       8u
#define GP_MAX_MATRICES     64u
#define GP_MAX_REGIONS      32u
#define GP_MAX_REGION_RECTS 32u
#define GP_MAX_BITMAPS      16u
#define GP_PIXEL_POOL_BYTES (256u * 1024u)
#define GP_SCRATCH_BYTES    (16u * 1024u)

#define GP_HANDLE_MATRIX_BASE 0x47504D01u
#define GP_HANDLE_REGION_BASE 0x47505201u
#define GP_HANDLE_BITMAP_BASE 0x47504201u

#define GP_PI  3.14159265358979323846f
#define GP_TWO_PI 6.28318530717958647692f
#define GP_DEG_TO_RAD 0.01745329251994329577f
#define GP_EPS 1e-6f

/* ---- Pool structs ---- */

typedef struct {
    uint32_t token;
    uint32_t version;
    uint8_t  in_use;
} TokenSlot;

typedef struct {
    uint32_t handle;
    float    m11;
    float    m12;
    float    m21;
    float    m22;
    float    dx;
    float    dy;
    uint8_t  in_use;
} MatrixSlot;

typedef struct {
    uint32_t handle;
    uint8_t  in_use;
    uint8_t  is_infinite;
    uint32_t rect_count;
    GpRectF  rects[GP_MAX_REGION_RECTS];
} RegionSlot;

typedef struct {
    uint32_t handle;
    int32_t  width;
    int32_t  height;
    int32_t  stride;
    int32_t  pixel_format;
    uint32_t pool_offset;
    uint32_t byte_size;
    uint8_t  in_use;
} BitmapSlot;

static TokenSlot  g_tokens[GP_MAX_TOKENS];
static MatrixSlot g_matrices[GP_MAX_MATRICES];
static RegionSlot g_regions[GP_MAX_REGIONS];
static BitmapSlot g_bitmaps[GP_MAX_BITMAPS];
static uint8_t    g_pixel_pool[GP_PIXEL_POOL_BYTES];
static uint8_t    g_scratch[GP_SCRATCH_BYTES];

static uint32_t g_next_token = 1u;
static uint32_t g_next_matrix_handle = GP_HANDLE_MATRIX_BASE;
static uint32_t g_next_region_handle = GP_HANDLE_REGION_BASE;
static uint32_t g_next_bitmap_handle = GP_HANDLE_BITMAP_BASE;
static uint32_t g_pixel_pool_used = 0u;

/* ---- Freestanding math and memory helpers ---- */

static void gp_zero_bytes(void *ptr, size_t len) {
    uint8_t *p = (uint8_t *)ptr;
    size_t i;
    for (i = 0; i < len; ++i) {
        p[i] = 0u;
    }
}

static float gp_fabsf(float x) {
    return (x < 0.0f) ? -x : x;
}

static float gp_clampf(float x, float lo, float hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

static float gp_minf(float a, float b) {
    return (a < b) ? a : b;
}

static float gp_maxf(float a, float b) {
    return (a > b) ? a : b;
}

static int32_t gp_is_finite(float x) {
    uint32_t bits;
    union {
        float    f;
        uint32_t u;
    } cvt;
    cvt.f = x;
    bits = cvt.u;
    return ((bits & 0x7F800000u) != 0x7F800000u) ? 1 : 0;
}

static BYTE gp_round_u8(float x) {
    float c = gp_clampf(x, 0.0f, 255.0f);
    int32_t v = (int32_t)(c + 0.5f);
    if (v < 0) v = 0;
    if (v > 255) v = 255;
    return (BYTE)v;
}

static int32_t gp_round_i32(float x) {
    if (x >= 0.0f) {
        return (int32_t)(x + 0.5f);
    }
    return (int32_t)(x - 0.5f);
}

static float gp_sinf(float rad) {
    float x = rad;
    float x2;
    float term;
    float sum;
    int32_t k;

    /* Reduce to [-pi, pi] */
    while (x > GP_PI) {
        x -= GP_TWO_PI;
    }
    while (x < -GP_PI) {
        x += GP_TWO_PI;
    }

    /* Fold to [-pi/2, pi/2] for tighter Taylor convergence */
    if (x > (GP_PI * 0.5f)) {
        x = GP_PI - x;
    } else if (x < -(GP_PI * 0.5f)) {
        x = -GP_PI - x;
    }

    x2 = x * x;
    term = x;
    sum = x;
    for (k = 1; k <= 6; ++k) {
        float d1 = (float)(2 * k);
        float d2 = (float)(2 * k + 1);
        term = -term * x2 / (d1 * d2);
        sum += term;
    }
    return sum;
}

static float gp_cosf(float rad) {
    return gp_sinf(rad + (GP_PI * 0.5f));
}

static uint32_t gp_active_tokens(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < GP_MAX_TOKENS; ++i) {
        if (g_tokens[i].in_use) {
            ++count;
        }
    }
    return count;
}

static GpStatus gp_require_init(void) {
    return (gp_active_tokens() > 0u) ? Status_Ok : Status_GdiplusNotInitialized;
}

static MatrixSlot *gp_find_matrix(uint32_t handle) {
    uint32_t i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < GP_MAX_MATRICES; ++i) {
        if (g_matrices[i].in_use && g_matrices[i].handle == handle) {
            return &g_matrices[i];
        }
    }
    return NULL;
}

static RegionSlot *gp_find_region(uint32_t handle) {
    uint32_t i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < GP_MAX_REGIONS; ++i) {
        if (g_regions[i].in_use && g_regions[i].handle == handle) {
            return &g_regions[i];
        }
    }
    return NULL;
}

static BitmapSlot *gp_find_bitmap(uint32_t handle) {
    uint32_t i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < GP_MAX_BITMAPS; ++i) {
        if (g_bitmaps[i].in_use && g_bitmaps[i].handle == handle) {
            return &g_bitmaps[i];
        }
    }
    return NULL;
}

static void gp_matrix_mul_raw(
    float a11, float a12, float a21, float a22, float adx, float ady,
    float b11, float b12, float b21, float b22, float bdx, float bdy,
    float *o11, float *o12, float *o21, float *o22, float *odx, float *ody
) {
    /* Row-vector convention matching GDI+: [x y 1] * M */
    *o11 = a11 * b11 + a12 * b21;
    *o12 = a11 * b12 + a12 * b22;
    *o21 = a21 * b11 + a22 * b21;
    *o22 = a21 * b12 + a22 * b22;
    *odx = adx * b11 + ady * b21 + bdx;
    *ody = adx * b12 + ady * b22 + bdy;
}

static void gp_matrix_apply_order(
    MatrixSlot *m,
    float o11, float o12, float o21, float o22, float odx, float ody,
    int32_t order
) {
    float r11, r12, r21, r22, rdx, rdy;
    if (order == MatrixOrderAppend) {
        gp_matrix_mul_raw(
            m->m11, m->m12, m->m21, m->m22, m->dx, m->dy,
            o11, o12, o21, o22, odx, ody,
            &r11, &r12, &r21, &r22, &rdx, &rdy
        );
    } else {
        /* MatrixOrderPrepend: new = op * existing */
        gp_matrix_mul_raw(
            o11, o12, o21, o22, odx, ody,
            m->m11, m->m12, m->m21, m->m22, m->dx, m->dy,
            &r11, &r12, &r21, &r22, &rdx, &rdy
        );
    }
    m->m11 = r11;
    m->m12 = r12;
    m->m21 = r21;
    m->m22 = r22;
    m->dx  = rdx;
    m->dy  = rdy;
}

static int32_t gp_rect_is_empty_raw(const GpRectF *r) {
    return (r->Width <= 0.0f || r->Height <= 0.0f) ? 1 : 0;
}

static int32_t gp_rect_intersect_raw(const GpRectF *a, const GpRectF *b, GpRectF *out) {
    float left, top, right, bottom;
    if (gp_rect_is_empty_raw(a) || gp_rect_is_empty_raw(b)) {
        out->X = 0.0f;
        out->Y = 0.0f;
        out->Width = 0.0f;
        out->Height = 0.0f;
        return 0;
    }
    left   = gp_maxf(a->X, b->X);
    top    = gp_maxf(a->Y, b->Y);
    right  = gp_minf(a->X + a->Width, b->X + b->Width);
    bottom = gp_minf(a->Y + a->Height, b->Y + b->Height);
    if (right <= left || bottom <= top) {
        out->X = 0.0f;
        out->Y = 0.0f;
        out->Width = 0.0f;
        out->Height = 0.0f;
        return 0;
    }
    out->X = left;
    out->Y = top;
    out->Width = right - left;
    out->Height = bottom - top;
    return 1;
}

static void gp_rect_union_raw(const GpRectF *a, const GpRectF *b, GpRectF *out) {
    int32_t ea = gp_rect_is_empty_raw(a);
    int32_t eb = gp_rect_is_empty_raw(b);
    float left, top, right, bottom;

    if (ea && eb) {
        out->X = 0.0f;
        out->Y = 0.0f;
        out->Width = 0.0f;
        out->Height = 0.0f;
        return;
    }
    if (ea) {
        *out = *b;
        return;
    }
    if (eb) {
        *out = *a;
        return;
    }
    left   = gp_minf(a->X, b->X);
    top    = gp_minf(a->Y, b->Y);
    right  = gp_maxf(a->X + a->Width, b->X + b->Width);
    bottom = gp_maxf(a->Y + a->Height, b->Y + b->Height);
    out->X = left;
    out->Y = top;
    out->Width = right - left;
    out->Height = bottom - top;
}

static void gp_region_push_rect(RegionSlot *reg, const GpRectF *r) {
    if (gp_rect_is_empty_raw(r)) {
        return;
    }
    if (reg->rect_count < GP_MAX_REGION_RECTS) {
        reg->rects[reg->rect_count++] = *r;
    }
}

/* Subtract rect b from rect a, appending up to 4 non-overlapping remainder rects. */
static void gp_rect_subtract_push(RegionSlot *dst, const GpRectF *a, const GpRectF *b) {
    GpRectF inter;
    GpRectF piece;
    float a_r, a_b, i_r, i_b;

    if (gp_rect_is_empty_raw(a)) {
        return;
    }
    if (!gp_rect_intersect_raw(a, b, &inter)) {
        gp_region_push_rect(dst, a);
        return;
    }

    a_r = a->X + a->Width;
    a_b = a->Y + a->Height;
    i_r = inter.X + inter.Width;
    i_b = inter.Y + inter.Height;

    /* Top strip */
    if (inter.Y > a->Y) {
        piece.X = a->X;
        piece.Y = a->Y;
        piece.Width = a->Width;
        piece.Height = inter.Y - a->Y;
        gp_region_push_rect(dst, &piece);
    }
    /* Bottom strip */
    if (a_b > i_b) {
        piece.X = a->X;
        piece.Y = i_b;
        piece.Width = a->Width;
        piece.Height = a_b - i_b;
        gp_region_push_rect(dst, &piece);
    }
    /* Left strip */
    if (inter.X > a->X) {
        piece.X = a->X;
        piece.Y = inter.Y;
        piece.Width = inter.X - a->X;
        piece.Height = inter.Height;
        gp_region_push_rect(dst, &piece);
    }
    /* Right strip */
    if (a_r > i_r) {
        piece.X = i_r;
        piece.Y = inter.Y;
        piece.Width = a_r - i_r;
        piece.Height = inter.Height;
        gp_region_push_rect(dst, &piece);
    }
}

static void gp_compact_pixel_pool(void) {
    uint32_t i;
    uint32_t cursor = 0u;
    for (i = 0u; i < GP_MAX_BITMAPS; ++i) {
        if (!g_bitmaps[i].in_use) {
            continue;
        }
        if (g_bitmaps[i].pool_offset != cursor) {
            uint32_t j;
            uint32_t src = g_bitmaps[i].pool_offset;
            uint32_t len = g_bitmaps[i].byte_size;
            for (j = 0u; j < len; ++j) {
                g_pixel_pool[cursor + j] = g_pixel_pool[src + j];
            }
            g_bitmaps[i].pool_offset = cursor;
        }
        cursor += g_bitmaps[i].byte_size;
    }
    g_pixel_pool_used = cursor;
}

static void gp_clear_object_pools(void) {
    gp_zero_bytes(g_matrices, sizeof(g_matrices));
    gp_zero_bytes(g_regions, sizeof(g_regions));
    gp_zero_bytes(g_bitmaps, sizeof(g_bitmaps));
    g_pixel_pool_used = 0u;
}

/* ---- Exported scratch buffer ---- */

WASM_EXPORT uint8_t *GdipGetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t GdipGetScratchSize(void) {
    return GP_SCRATCH_BYTES;
}

/* ---- Startup / Shutdown ---- */

WASM_EXPORT GpStatus GdipResetAllPools(void) {
    gp_zero_bytes(g_tokens, sizeof(g_tokens));
    gp_clear_object_pools();
    g_next_token = 1u;
    g_next_matrix_handle = GP_HANDLE_MATRIX_BASE;
    g_next_region_handle = GP_HANDLE_REGION_BASE;
    g_next_bitmap_handle = GP_HANDLE_BITMAP_BASE;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdiplusStartup(
    uint32_t *token_out,
    const GdiplusStartupInput *input,
    GdiplusStartupOutput *output
) {
    uint32_t i;
    int32_t slot = -1;

    if (token_out == NULL || input == NULL) {
        return Status_InvalidParameter;
    }
    if (input->GdiplusVersion != 1u && input->GdiplusVersion != 2u) {
        return Status_UnsupportedGdiplusVersion;
    }

    for (i = 0u; i < GP_MAX_TOKENS; ++i) {
        if (!g_tokens[i].in_use) {
            slot = (int32_t)i;
            break;
        }
    }
    if (slot < 0) {
        return Status_OutOfMemory;
    }

    g_tokens[slot].token = g_next_token;
    g_tokens[slot].version = input->GdiplusVersion;
    g_tokens[slot].in_use = 1u;
    *token_out = g_next_token;
    g_next_token = g_next_token + 1u;
    if (g_next_token == 0u) {
        g_next_token = 1u;
    }

    if (output != NULL) {
        output->NotificationHook = 0u;
        output->NotificationUnhook = 0u;
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdiplusShutdown(uint32_t token) {
    uint32_t i;
    int32_t found = 0;

    if (token == 0u) {
        return Status_InvalidParameter;
    }
    for (i = 0u; i < GP_MAX_TOKENS; ++i) {
        if (g_tokens[i].in_use && g_tokens[i].token == token) {
            g_tokens[i].in_use = 0u;
            g_tokens[i].token = 0u;
            g_tokens[i].version = 0u;
            found = 1;
            break;
        }
    }
    if (!found) {
        return Status_InvalidParameter;
    }
    if (gp_active_tokens() == 0u) {
        gp_clear_object_pools();
    }
    return Status_Ok;
}

WASM_EXPORT INT GdipIsInitialized(void) {
    return (gp_active_tokens() > 0u) ? TRUE : FALSE;
}

WASM_EXPORT UINT GdipGetActiveTokenCount(void) {
    return gp_active_tokens();
}

/* ---- PixelFormat helpers (gdipluspixelformats.h) ---- */

WASM_EXPORT INT GdipGetPixelFormatSize(PixelFormat format) {
    return (format >> 8) & 0xFF;
}

WASM_EXPORT BOOL GdipIsIndexedPixelFormat(PixelFormat format) {
    return ((format & PixelFormatIndexed) != 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GdipIsAlphaPixelFormat(PixelFormat format) {
    return ((format & PixelFormatAlpha) != 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GdipIsExtendedPixelFormat(PixelFormat format) {
    return ((format & PixelFormatExtended) != 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GdipIsCanonicalPixelFormat(PixelFormat format) {
    return ((format & PixelFormatCanonical) != 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GdipIsPAlphaPixelFormat(PixelFormat format) {
    return ((format & PixelFormatPAlpha) != 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GdipIsValidPixelFormat(PixelFormat format) {
    switch (format) {
        case PixelFormat1bppIndexed:
        case PixelFormat4bppIndexed:
        case PixelFormat8bppIndexed:
        case PixelFormat16bppGrayScale:
        case PixelFormat16bppRGB555:
        case PixelFormat16bppRGB565:
        case PixelFormat16bppARGB1555:
        case PixelFormat24bppRGB:
        case PixelFormat32bppRGB:
        case PixelFormat32bppARGB:
        case PixelFormat32bppPARGB:
        case PixelFormat48bppRGB:
        case PixelFormat64bppARGB:
        case PixelFormat64bppPARGB:
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT INT GdipCalcStride(INT width, PixelFormat format, INT align) {
    int32_t bpp;
    uint64_t bits;
    uint64_t raw_bytes;
    uint64_t a;
    uint64_t aligned;

    if (width <= 0 || !GdipIsValidPixelFormat(format)) {
        return 0;
    }
    if (align <= 0) {
        align = 4;
    }
    /* Require power-of-2 alignment */
    if ((align & (align - 1)) != 0) {
        return 0;
    }
    bpp = GdipGetPixelFormatSize(format);
    bits = (uint64_t)(uint32_t)width * (uint64_t)(uint32_t)bpp;
    raw_bytes = (bits + 7u) / 8u;
    a = (uint64_t)(uint32_t)align;
    aligned = (raw_bytes + (a - 1u)) & ~(a - 1u);
    if (aligned > 0x7FFFFFFFu) {
        return 0;
    }
    return (INT)aligned;
}

/* ---- ARGB and Alpha Blending ---- */

WASM_EXPORT ARGB GdipMakeARGB(BYTE a, BYTE r, BYTE g, BYTE b) {
    return ((uint32_t)a << 24) | ((uint32_t)r << 16) | ((uint32_t)g << 8) | (uint32_t)b;
}

/* Straight-alpha Porter-Duff source-over matching gdiplus_usp_imm.rs gp_blend_over. */
WASM_EXPORT ARGB GdipBlendOverARGB(ARGB dst, ARGB src) {
    uint32_t sa = (src >> 24) & 0xFFu;
    uint32_t sr, sg, sb;
    uint32_t da, dr, dg, db;
    float sa_f, da_f, inv_sa, out_a;
    BYTE a, r, g, b;

    if (sa == 0u) {
        return dst;
    }
    if (sa == 255u) {
        return src;
    }

    sr = (src >> 16) & 0xFFu;
    sg = (src >> 8) & 0xFFu;
    sb = src & 0xFFu;

    da = (dst >> 24) & 0xFFu;
    dr = (dst >> 16) & 0xFFu;
    dg = (dst >> 8) & 0xFFu;
    db = dst & 0xFFu;

    sa_f = (float)sa / 255.0f;
    da_f = (float)da / 255.0f;
    inv_sa = 1.0f - sa_f;
    out_a = sa_f + da_f * inv_sa;
    if (out_a <= 0.0f) {
        return 0u;
    }

    a = gp_round_u8(out_a * 255.0f);
    r = gp_round_u8(((float)sr * sa_f + (float)dr * da_f * inv_sa) / out_a);
    g = gp_round_u8(((float)sg * sa_f + (float)dg * da_f * inv_sa) / out_a);
    b = gp_round_u8(((float)sb * sa_f + (float)db * da_f * inv_sa) / out_a);
    return GdipMakeARGB(a, r, g, b);
}

/* Premultiplied-alpha Porter-Duff source-over: out = src + dst * (1 - sa). */
WASM_EXPORT ARGB GdipBlendOverPARGB(ARGB dst, ARGB src) {
    uint32_t sa = (src >> 24) & 0xFFu;
    uint32_t inv;
    BYTE a, r, g, b;

    if (sa == 0u) {
        return dst;
    }
    if (sa == 255u) {
        return src;
    }
    inv = 255u - sa;
    a = gp_round_u8((float)sa + (float)((dst >> 24) & 0xFFu) * (float)inv / 255.0f);
    r = gp_round_u8((float)((src >> 16) & 0xFFu) + (float)((dst >> 16) & 0xFFu) * (float)inv / 255.0f);
    g = gp_round_u8((float)((src >> 8) & 0xFFu) + (float)((dst >> 8) & 0xFFu) * (float)inv / 255.0f);
    b = gp_round_u8((float)(src & 0xFFu) + (float)(dst & 0xFFu) * (float)inv / 255.0f);
    return GdipMakeARGB(a, r, g, b);
}

WASM_EXPORT ARGB GdipPremultiplyARGB(ARGB argb) {
    uint32_t a = (argb >> 24) & 0xFFu;
    float af;
    if (a == 255u) {
        return argb;
    }
    if (a == 0u) {
        return 0u;
    }
    af = (float)a / 255.0f;
    return GdipMakeARGB(
        (BYTE)a,
        gp_round_u8((float)((argb >> 16) & 0xFFu) * af),
        gp_round_u8((float)((argb >> 8) & 0xFFu) * af),
        gp_round_u8((float)(argb & 0xFFu) * af)
    );
}

WASM_EXPORT ARGB GdipUnpremultiplyARGB(ARGB pargb) {
    uint32_t a = (pargb >> 24) & 0xFFu;
    float inv;
    if (a == 255u) {
        return pargb;
    }
    if (a == 0u) {
        return 0u;
    }
    inv = 255.0f / (float)a;
    return GdipMakeARGB(
        (BYTE)a,
        gp_round_u8((float)((pargb >> 16) & 0xFFu) * inv),
        gp_round_u8((float)((pargb >> 8) & 0xFFu) * inv),
        gp_round_u8((float)(pargb & 0xFFu) * inv)
    );
}

WASM_EXPORT ARGB GdipLerpARGB(ARGB c0, ARGB c1, float t) {
    float f = gp_clampf(t, 0.0f, 1.0f);
    float inv = 1.0f - f;
    BYTE a = gp_round_u8((float)((c0 >> 24) & 0xFFu) * inv + (float)((c1 >> 24) & 0xFFu) * f);
    BYTE r = gp_round_u8((float)((c0 >> 16) & 0xFFu) * inv + (float)((c1 >> 16) & 0xFFu) * f);
    BYTE g = gp_round_u8((float)((c0 >> 8) & 0xFFu) * inv + (float)((c1 >> 8) & 0xFFu) * f);
    BYTE b = gp_round_u8((float)(c0 & 0xFFu) * inv + (float)(c1 & 0xFFu) * f);
    return GdipMakeARGB(a, r, g, b);
}

/* ---- GpMatrix 3x2 ---- */

WASM_EXPORT GpStatus GdipCreateMatrix2(
    float m11, float m12, float m21, float m22, float dx, float dy,
    uint32_t *out_matrix
) {
    uint32_t i;
    if (out_matrix == NULL) {
        return Status_InvalidParameter;
    }
    if (!gp_is_finite(m11) || !gp_is_finite(m12) ||
        !gp_is_finite(m21) || !gp_is_finite(m22) ||
        !gp_is_finite(dx)  || !gp_is_finite(dy)) {
        return Status_InvalidParameter;
    }
    for (i = 0u; i < GP_MAX_MATRICES; ++i) {
        if (!g_matrices[i].in_use) {
            uint32_t h = g_next_matrix_handle++;
            if (g_next_matrix_handle == 0u) {
                g_next_matrix_handle = GP_HANDLE_MATRIX_BASE;
            }
            g_matrices[i].handle = h;
            g_matrices[i].m11 = m11;
            g_matrices[i].m12 = m12;
            g_matrices[i].m21 = m21;
            g_matrices[i].m22 = m22;
            g_matrices[i].dx  = dx;
            g_matrices[i].dy  = dy;
            g_matrices[i].in_use = 1u;
            *out_matrix = h;
            return Status_Ok;
        }
    }
    return Status_OutOfMemory;
}

WASM_EXPORT GpStatus GdipCreateMatrix(uint32_t *out_matrix) {
    return GdipCreateMatrix2(1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, out_matrix);
}

WASM_EXPORT GpStatus GdipCloneMatrix(uint32_t matrix, uint32_t *out_clone) {
    MatrixSlot *m = gp_find_matrix(matrix);
    if (m == NULL || out_clone == NULL) {
        return Status_InvalidParameter;
    }
    return GdipCreateMatrix2(m->m11, m->m12, m->m21, m->m22, m->dx, m->dy, out_clone);
}

WASM_EXPORT GpStatus GdipDeleteMatrix(uint32_t matrix) {
    MatrixSlot *m = gp_find_matrix(matrix);
    if (m == NULL) {
        return Status_InvalidParameter;
    }
    m->in_use = 0u;
    m->handle = 0u;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipSetMatrixElements(
    uint32_t matrix,
    float m11, float m12, float m21, float m22, float dx, float dy
) {
    MatrixSlot *m = gp_find_matrix(matrix);
    if (m == NULL) {
        return Status_InvalidParameter;
    }
    if (!gp_is_finite(m11) || !gp_is_finite(m12) ||
        !gp_is_finite(m21) || !gp_is_finite(m22) ||
        !gp_is_finite(dx)  || !gp_is_finite(dy)) {
        return Status_InvalidParameter;
    }
    m->m11 = m11;
    m->m12 = m12;
    m->m21 = m21;
    m->m22 = m22;
    m->dx  = dx;
    m->dy  = dy;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipGetMatrixElements(uint32_t matrix, float *out6) {
    MatrixSlot *m = gp_find_matrix(matrix);
    if (m == NULL || out6 == NULL) {
        return Status_InvalidParameter;
    }
    out6[0] = m->m11;
    out6[1] = m->m12;
    out6[2] = m->m21;
    out6[3] = m->m22;
    out6[4] = m->dx;
    out6[5] = m->dy;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipMultiplyMatrix(uint32_t matrix, uint32_t matrix2, INT order) {
    MatrixSlot *m1 = gp_find_matrix(matrix);
    MatrixSlot *m2 = gp_find_matrix(matrix2);
    if (m1 == NULL || m2 == NULL) {
        return Status_InvalidParameter;
    }
    if (order != MatrixOrderPrepend && order != MatrixOrderAppend) {
        return Status_InvalidParameter;
    }
    gp_matrix_apply_order(m1, m2->m11, m2->m12, m2->m21, m2->m22, m2->dx, m2->dy, order);
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipTranslateMatrix(uint32_t matrix, float offsetX, float offsetY, INT order) {
    MatrixSlot *m = gp_find_matrix(matrix);
    if (m == NULL || !gp_is_finite(offsetX) || !gp_is_finite(offsetY)) {
        return Status_InvalidParameter;
    }
    if (order != MatrixOrderPrepend && order != MatrixOrderAppend) {
        return Status_InvalidParameter;
    }
    gp_matrix_apply_order(m, 1.0f, 0.0f, 0.0f, 1.0f, offsetX, offsetY, order);
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipScaleMatrix(uint32_t matrix, float scaleX, float scaleY, INT order) {
    MatrixSlot *m = gp_find_matrix(matrix);
    if (m == NULL || !gp_is_finite(scaleX) || !gp_is_finite(scaleY)) {
        return Status_InvalidParameter;
    }
    if (order != MatrixOrderPrepend && order != MatrixOrderAppend) {
        return Status_InvalidParameter;
    }
    gp_matrix_apply_order(m, scaleX, 0.0f, 0.0f, scaleY, 0.0f, 0.0f, order);
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipRotateMatrix(uint32_t matrix, float angleDeg, INT order) {
    MatrixSlot *m = gp_find_matrix(matrix);
    float rad, s, c;
    if (m == NULL || !gp_is_finite(angleDeg)) {
        return Status_InvalidParameter;
    }
    if (order != MatrixOrderPrepend && order != MatrixOrderAppend) {
        return Status_InvalidParameter;
    }
    rad = angleDeg * GP_DEG_TO_RAD;
    s = gp_sinf(rad);
    c = gp_cosf(rad);
    /* GDI+ clockwise rotation in y-down screen coordinates: [c, s; -s, c] */
    gp_matrix_apply_order(m, c, s, -s, c, 0.0f, 0.0f, order);
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipShearMatrix(uint32_t matrix, float shearX, float shearY, INT order) {
    MatrixSlot *m = gp_find_matrix(matrix);
    if (m == NULL || !gp_is_finite(shearX) || !gp_is_finite(shearY)) {
        return Status_InvalidParameter;
    }
    if (order != MatrixOrderPrepend && order != MatrixOrderAppend) {
        return Status_InvalidParameter;
    }
    gp_matrix_apply_order(m, 1.0f, shearY, shearX, 1.0f, 0.0f, 0.0f, order);
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipIsMatrixInvertible(uint32_t matrix, BOOL *out_result) {
    MatrixSlot *m = gp_find_matrix(matrix);
    float det;
    if (m == NULL || out_result == NULL) {
        return Status_InvalidParameter;
    }
    det = m->m11 * m->m22 - m->m12 * m->m21;
    *out_result = (gp_fabsf(det) > GP_EPS) ? TRUE : FALSE;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipInvertMatrix(uint32_t matrix) {
    MatrixSlot *m = gp_find_matrix(matrix);
    float det, inv_det;
    float r11, r12, r21, r22, rdx, rdy;
    if (m == NULL) {
        return Status_InvalidParameter;
    }
    det = m->m11 * m->m22 - m->m12 * m->m21;
    if (gp_fabsf(det) <= GP_EPS) {
        return Status_InvalidParameter;
    }
    inv_det = 1.0f / det;
    r11 =  m->m22 * inv_det;
    r12 = -m->m12 * inv_det;
    r21 = -m->m21 * inv_det;
    r22 =  m->m11 * inv_det;
    rdx = -(m->dx * r11 + m->dy * r21);
    rdy = -(m->dx * r12 + m->dy * r22);
    m->m11 = r11;
    m->m12 = r12;
    m->m21 = r21;
    m->m22 = r22;
    m->dx  = rdx;
    m->dy  = rdy;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipIsMatrixIdentity(uint32_t matrix, BOOL *out_result) {
    MatrixSlot *m = gp_find_matrix(matrix);
    if (m == NULL || out_result == NULL) {
        return Status_InvalidParameter;
    }
    *out_result = (
        gp_fabsf(m->m11 - 1.0f) <= GP_EPS &&
        gp_fabsf(m->m12)        <= GP_EPS &&
        gp_fabsf(m->m21)        <= GP_EPS &&
        gp_fabsf(m->m22 - 1.0f) <= GP_EPS &&
        gp_fabsf(m->dx)         <= GP_EPS &&
        gp_fabsf(m->dy)         <= GP_EPS
    ) ? TRUE : FALSE;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipIsMatrixEqual(uint32_t matrix, uint32_t matrix2, BOOL *out_result) {
    MatrixSlot *m1 = gp_find_matrix(matrix);
    MatrixSlot *m2 = gp_find_matrix(matrix2);
    if (m1 == NULL || m2 == NULL || out_result == NULL) {
        return Status_InvalidParameter;
    }
    *out_result = (
        gp_fabsf(m1->m11 - m2->m11) <= GP_EPS &&
        gp_fabsf(m1->m12 - m2->m12) <= GP_EPS &&
        gp_fabsf(m1->m21 - m2->m21) <= GP_EPS &&
        gp_fabsf(m1->m22 - m2->m22) <= GP_EPS &&
        gp_fabsf(m1->dx  - m2->dx)  <= GP_EPS &&
        gp_fabsf(m1->dy  - m2->dy)  <= GP_EPS
    ) ? TRUE : FALSE;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipTransformMatrixPoints(uint32_t matrix, GpPointF *pts, INT count) {
    MatrixSlot *m = gp_find_matrix(matrix);
    INT i;
    if (m == NULL || pts == NULL || count < 0) {
        return Status_InvalidParameter;
    }
    for (i = 0; i < count; ++i) {
        float x = pts[i].X;
        float y = pts[i].Y;
        pts[i].X = x * m->m11 + y * m->m21 + m->dx;
        pts[i].Y = x * m->m12 + y * m->m22 + m->dy;
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipVectorTransformMatrixPoints(uint32_t matrix, GpPointF *pts, INT count) {
    MatrixSlot *m = gp_find_matrix(matrix);
    INT i;
    if (m == NULL || pts == NULL || count < 0) {
        return Status_InvalidParameter;
    }
    for (i = 0; i < count; ++i) {
        float x = pts[i].X;
        float y = pts[i].Y;
        pts[i].X = x * m->m11 + y * m->m21;
        pts[i].Y = x * m->m12 + y * m->m22;
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipTransformMatrixPointsI(uint32_t matrix, GpPoint *pts, INT count) {
    MatrixSlot *m = gp_find_matrix(matrix);
    INT i;
    if (m == NULL || pts == NULL || count < 0) {
        return Status_InvalidParameter;
    }
    for (i = 0; i < count; ++i) {
        float x = (float)pts[i].X;
        float y = (float)pts[i].Y;
        pts[i].X = gp_round_i32(x * m->m11 + y * m->m21 + m->dx);
        pts[i].Y = gp_round_i32(x * m->m12 + y * m->m22 + m->dy);
    }
    return Status_Ok;
}

/* ---- GpColorMatrix 5x5 (gdipluscolormatrix.h) ---- */

WASM_EXPORT GpStatus GdipSetIdentityColorMatrix(float *m25) {
    uint32_t i;
    if (m25 == NULL) {
        return Status_InvalidParameter;
    }
    for (i = 0u; i < 25u; ++i) {
        m25[i] = 0.0f;
    }
    m25[0]  = 1.0f;
    m25[6]  = 1.0f;
    m25[12] = 1.0f;
    m25[18] = 1.0f;
    m25[24] = 1.0f;
    return Status_Ok;
}

WASM_EXPORT ARGB GdipColorMatrixTransformARGB(const float *m25, ARGB argb, INT flags) {
    uint32_t a_u = (argb >> 24) & 0xFFu;
    uint32_t r_u = (argb >> 16) & 0xFFu;
    uint32_t g_u = (argb >> 8) & 0xFFu;
    uint32_t b_u = argb & 0xFFu;
    float r, g, b, a;
    float nr, ng, nb, na;

    if (m25 == NULL) {
        return argb;
    }
    if (flags == ColorMatrixFlagsSkipGrays && r_u == g_u && g_u == b_u) {
        return argb;
    }

    r = (float)r_u / 255.0f;
    g = (float)g_u / 255.0f;
    b = (float)b_u / 255.0f;
    a = (float)a_u / 255.0f;

    /* Row-vector multiplication: [r g b a 1] * M */
    nr = r * m25[0] + g * m25[5] + b * m25[10] + a * m25[15] + m25[20];
    ng = r * m25[1] + g * m25[6] + b * m25[11] + a * m25[16] + m25[21];
    nb = r * m25[2] + g * m25[7] + b * m25[12] + a * m25[17] + m25[22];
    na = r * m25[3] + g * m25[8] + b * m25[13] + a * m25[18] + m25[23];

    return GdipMakeARGB(
        gp_round_u8(na * 255.0f),
        gp_round_u8(nr * 255.0f),
        gp_round_u8(ng * 255.0f),
        gp_round_u8(nb * 255.0f)
    );
}

WASM_EXPORT GpStatus GdipColorMatrixTransformBuffer(
    const float *m25,
    const ARGB *src,
    ARGB *dst,
    INT count,
    INT flags
) {
    INT i;
    if (m25 == NULL || src == NULL || dst == NULL || count < 0) {
        return Status_InvalidParameter;
    }
    for (i = 0; i < count; ++i) {
        dst[i] = GdipColorMatrixTransformARGB(m25, src[i], flags);
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipColorMatrixMultiply(const float *a25, const float *b25, float *out25) {
    INT r, c, k;
    float tmp[25];
    if (a25 == NULL || b25 == NULL || out25 == NULL) {
        return Status_InvalidParameter;
    }
    for (r = 0; r < 5; ++r) {
        for (c = 0; c < 5; ++c) {
            float sum = 0.0f;
            for (k = 0; k < 5; ++k) {
                sum += a25[r * 5 + k] * b25[k * 5 + c];
            }
            tmp[r * 5 + c] = sum;
        }
    }
    for (r = 0; r < 25; ++r) {
        out25[r] = tmp[r];
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipColorMatrixSetSaturation(float *m25, float sat) {
    float inv, sr, sg, sb;
    if (m25 == NULL || !gp_is_finite(sat)) {
        return Status_InvalidParameter;
    }
    GdipSetIdentityColorMatrix(m25);
    inv = 1.0f - sat;
    /* Rec.709 luminance weights matching GDI+ saturation adjustments */
    sr = 0.3086f * inv;
    sg = 0.6094f * inv;
    sb = 0.0820f * inv;

    m25[0]  = sr + sat; m25[1]  = sr;       m25[2]  = sr;
    m25[5]  = sg;       m25[6]  = sg + sat; m25[7]  = sg;
    m25[10] = sb;       m25[11] = sb;       m25[12] = sb + sat;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipColorMatrixSetGrayscale(float *m25) {
    return GdipColorMatrixSetSaturation(m25, 0.0f);
}

WASM_EXPORT GpStatus GdipColorMatrixSetBrightness(float *m25, float brightness) {
    if (m25 == NULL || !gp_is_finite(brightness)) {
        return Status_InvalidParameter;
    }
    GdipSetIdentityColorMatrix(m25);
    m25[20] = brightness;
    m25[21] = brightness;
    m25[22] = brightness;
    return Status_Ok;
}

/* ---- GpRectF operations ---- */

WASM_EXPORT BOOL GdipRectFIsEmpty(const GpRectF *r) {
    if (r == NULL) {
        return TRUE;
    }
    return gp_rect_is_empty_raw(r) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GdipRectFIntersect(const GpRectF *a, const GpRectF *b, GpRectF *out) {
    if (a == NULL || b == NULL || out == NULL) {
        return FALSE;
    }
    return gp_rect_intersect_raw(a, b, out) ? TRUE : FALSE;
}

WASM_EXPORT GpStatus GdipRectFUnion(const GpRectF *a, const GpRectF *b, GpRectF *out) {
    if (a == NULL || b == NULL || out == NULL) {
        return Status_InvalidParameter;
    }
    gp_rect_union_raw(a, b, out);
    return Status_Ok;
}

WASM_EXPORT BOOL GdipRectFContainsPoint(const GpRectF *r, float x, float y) {
    if (r == NULL || gp_rect_is_empty_raw(r)) {
        return FALSE;
    }
    return (x >= r->X && x < (r->X + r->Width) &&
            y >= r->Y && y < (r->Y + r->Height)) ? TRUE : FALSE;
}

WASM_EXPORT BOOL GdipRectFContainsRect(const GpRectF *outer, const GpRectF *inner) {
    if (outer == NULL || inner == NULL ||
        gp_rect_is_empty_raw(outer) || gp_rect_is_empty_raw(inner)) {
        return FALSE;
    }
    return (inner->X >= outer->X &&
            inner->Y >= outer->Y &&
            (inner->X + inner->Width)  <= (outer->X + outer->Width) &&
            (inner->Y + inner->Height) <= (outer->Y + outer->Height)) ? TRUE : FALSE;
}

WASM_EXPORT GpStatus GdipRectFInflate(GpRectF *r, float dx, float dy) {
    if (r == NULL || !gp_is_finite(dx) || !gp_is_finite(dy)) {
        return Status_InvalidParameter;
    }
    r->X -= dx;
    r->Y -= dy;
    r->Width += 2.0f * dx;
    r->Height += 2.0f * dy;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipRectFOffset(GpRectF *r, float dx, float dy) {
    if (r == NULL || !gp_is_finite(dx) || !gp_is_finite(dy)) {
        return Status_InvalidParameter;
    }
    r->X += dx;
    r->Y += dy;
    return Status_Ok;
}

/* ---- GpRegion pool operations ---- */

WASM_EXPORT GpStatus GdipCreateRegion(uint32_t *out_region) {
    uint32_t i;
    if (out_region == NULL) {
        return Status_InvalidParameter;
    }
    for (i = 0u; i < GP_MAX_REGIONS; ++i) {
        if (!g_regions[i].in_use) {
            uint32_t h = g_next_region_handle++;
            if (g_next_region_handle == 0u) {
                g_next_region_handle = GP_HANDLE_REGION_BASE;
            }
            g_regions[i].handle = h;
            g_regions[i].in_use = 1u;
            g_regions[i].is_infinite = 1u;
            g_regions[i].rect_count = 0u;
            *out_region = h;
            return Status_Ok;
        }
    }
    return Status_OutOfMemory;
}

WASM_EXPORT GpStatus GdipCreateRegionRect(const GpRectF *rect, uint32_t *out_region) {
    GpStatus st;
    RegionSlot *reg;
    if (rect == NULL || out_region == NULL) {
        return Status_InvalidParameter;
    }
    st = GdipCreateRegion(out_region);
    if (st != Status_Ok) {
        return st;
    }
    reg = gp_find_region(*out_region);
    reg->is_infinite = 0u;
    reg->rect_count = 0u;
    gp_region_push_rect(reg, rect);
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipDeleteRegion(uint32_t region) {
    RegionSlot *reg = gp_find_region(region);
    if (reg == NULL) {
        return Status_InvalidParameter;
    }
    reg->in_use = 0u;
    reg->handle = 0u;
    reg->is_infinite = 0u;
    reg->rect_count = 0u;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipSetEmpty(uint32_t region) {
    RegionSlot *reg = gp_find_region(region);
    if (reg == NULL) {
        return Status_InvalidParameter;
    }
    reg->is_infinite = 0u;
    reg->rect_count = 0u;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipSetInfinite(uint32_t region) {
    RegionSlot *reg = gp_find_region(region);
    if (reg == NULL) {
        return Status_InvalidParameter;
    }
    reg->is_infinite = 1u;
    reg->rect_count = 0u;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipIsEmptyRegion(uint32_t region, BOOL *out_result) {
    RegionSlot *reg = gp_find_region(region);
    if (reg == NULL || out_result == NULL) {
        return Status_InvalidParameter;
    }
    *out_result = (!reg->is_infinite && reg->rect_count == 0u) ? TRUE : FALSE;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipIsInfiniteRegion(uint32_t region, BOOL *out_result) {
    RegionSlot *reg = gp_find_region(region);
    if (reg == NULL || out_result == NULL) {
        return Status_InvalidParameter;
    }
    *out_result = reg->is_infinite ? TRUE : FALSE;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipIsVisibleRegionPoint(uint32_t region, float x, float y, BOOL *out_result) {
    RegionSlot *reg = gp_find_region(region);
    uint32_t i;
    if (reg == NULL || out_result == NULL) {
        return Status_InvalidParameter;
    }
    if (reg->is_infinite) {
        *out_result = TRUE;
        return Status_Ok;
    }
    for (i = 0u; i < reg->rect_count; ++i) {
        if (GdipRectFContainsPoint(&reg->rects[i], x, y)) {
            *out_result = TRUE;
            return Status_Ok;
        }
    }
    *out_result = FALSE;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipCombineRegionRect(uint32_t region, const GpRectF *rect, INT combineMode) {
    RegionSlot *reg = gp_find_region(region);
    RegionSlot tmp;
    uint32_t i;
    if (reg == NULL || rect == NULL) {
        return Status_InvalidParameter;
    }
    if (combineMode < CombineModeReplace || combineMode > CombineModeComplement) {
        return Status_InvalidParameter;
    }

    tmp.is_infinite = 0u;
    tmp.rect_count = 0u;

    if (combineMode == CombineModeReplace) {
        reg->is_infinite = 0u;
        reg->rect_count = 0u;
        gp_region_push_rect(reg, rect);
        return Status_Ok;
    }

    if (combineMode == CombineModeIntersect) {
        if (reg->is_infinite) {
            reg->is_infinite = 0u;
            reg->rect_count = 0u;
            gp_region_push_rect(reg, rect);
            return Status_Ok;
        }
        for (i = 0u; i < reg->rect_count; ++i) {
            GpRectF inter;
            if (gp_rect_intersect_raw(&reg->rects[i], rect, &inter)) {
                gp_region_push_rect(&tmp, &inter);
            }
        }
        reg->rect_count = tmp.rect_count;
        for (i = 0u; i < tmp.rect_count; ++i) {
            reg->rects[i] = tmp.rects[i];
        }
        return Status_Ok;
    }

    if (combineMode == CombineModeUnion) {
        if (reg->is_infinite || gp_rect_is_empty_raw(rect)) {
            return Status_Ok;
        }
        gp_region_push_rect(reg, rect);
        return Status_Ok;
    }

    if (combineMode == CombineModeExclude) {
        if (reg->is_infinite || gp_rect_is_empty_raw(rect)) {
            return Status_Ok;
        }
        for (i = 0u; i < reg->rect_count; ++i) {
            gp_rect_subtract_push(&tmp, &reg->rects[i], rect);
        }
        reg->rect_count = tmp.rect_count;
        for (i = 0u; i < tmp.rect_count; ++i) {
            reg->rects[i] = tmp.rects[i];
        }
        return Status_Ok;
    }

    if (combineMode == CombineModeComplement) {
        if (reg->is_infinite || gp_rect_is_empty_raw(rect)) {
            reg->is_infinite = 0u;
            reg->rect_count = 0u;
            return Status_Ok;
        }
        gp_region_push_rect(&tmp, rect);
        for (i = 0u; i < reg->rect_count; ++i) {
            RegionSlot next;
            uint32_t j;
            next.is_infinite = 0u;
            next.rect_count = 0u;
            for (j = 0u; j < tmp.rect_count; ++j) {
                gp_rect_subtract_push(&next, &tmp.rects[j], &reg->rects[i]);
            }
            tmp.rect_count = next.rect_count;
            for (j = 0u; j < next.rect_count; ++j) {
                tmp.rects[j] = next.rects[j];
            }
        }
        reg->is_infinite = 0u;
        reg->rect_count = tmp.rect_count;
        for (i = 0u; i < tmp.rect_count; ++i) {
            reg->rects[i] = tmp.rects[i];
        }
        return Status_Ok;
    }

    /* CombineModeXor: (region \ rect) U (rect \ region) */
    if (reg->is_infinite) {
        return Status_NotImplemented;
    }
    if (gp_rect_is_empty_raw(rect)) {
        return Status_Ok;
    }
    for (i = 0u; i < reg->rect_count; ++i) {
        gp_rect_subtract_push(&tmp, &reg->rects[i], rect);
    }
    {
        RegionSlot added;
        uint32_t j;
        added.is_infinite = 0u;
        added.rect_count = 0u;
        gp_region_push_rect(&added, rect);
        for (i = 0u; i < reg->rect_count; ++i) {
            RegionSlot next;
            next.is_infinite = 0u;
            next.rect_count = 0u;
            for (j = 0u; j < added.rect_count; ++j) {
                gp_rect_subtract_push(&next, &added.rects[j], &reg->rects[i]);
            }
            added.rect_count = next.rect_count;
            for (j = 0u; j < next.rect_count; ++j) {
                added.rects[j] = next.rects[j];
            }
        }
        for (j = 0u; j < added.rect_count; ++j) {
            gp_region_push_rect(&tmp, &added.rects[j]);
        }
    }
    reg->rect_count = tmp.rect_count;
    for (i = 0u; i < tmp.rect_count; ++i) {
        reg->rects[i] = tmp.rects[i];
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipGetRegionBounds(uint32_t region, GpRectF *out_bounds) {
    RegionSlot *reg = gp_find_region(region);
    GpRectF acc;
    uint32_t i;
    if (reg == NULL || out_bounds == NULL) {
        return Status_InvalidParameter;
    }
    if (reg->is_infinite) {
        out_bounds->X = -4194304.0f;
        out_bounds->Y = -4194304.0f;
        out_bounds->Width = 8388608.0f;
        out_bounds->Height = 8388608.0f;
        return Status_Ok;
    }
    if (reg->rect_count == 0u) {
        out_bounds->X = 0.0f;
        out_bounds->Y = 0.0f;
        out_bounds->Width = 0.0f;
        out_bounds->Height = 0.0f;
        return Status_Ok;
    }
    acc = reg->rects[0];
    for (i = 1u; i < reg->rect_count; ++i) {
        gp_rect_union_raw(&acc, &reg->rects[i], &acc);
    }
    *out_bounds = acc;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipTranslateRegion(uint32_t region, float dx, float dy) {
    RegionSlot *reg = gp_find_region(region);
    uint32_t i;
    if (reg == NULL || !gp_is_finite(dx) || !gp_is_finite(dy)) {
        return Status_InvalidParameter;
    }
    if (reg->is_infinite) {
        return Status_Ok;
    }
    for (i = 0u; i < reg->rect_count; ++i) {
        reg->rects[i].X += dx;
        reg->rects[i].Y += dy;
    }
    return Status_Ok;
}

/* ---- GpBitmap static pool operations ---- */

WASM_EXPORT GpStatus GdipCreateBitmapFromScan0(
    INT width,
    INT height,
    INT stride,
    PixelFormat format,
    const BYTE *scan0,
    uint32_t *out_bitmap
) {
    GpStatus st = gp_require_init();
    uint32_t bpp;
    uint32_t default_stride;
    int32_t eff_stride;
    uint32_t abs_stride;
    uint64_t byte_size_64;
    uint32_t byte_size;
    int32_t slot = -1;
    uint32_t i;
    uint8_t *dst;

    if (st != Status_Ok) {
        return st;
    }
    if (out_bitmap == NULL || width <= 0 || height <= 0) {
        return Status_InvalidParameter;
    }
    if (format == PixelFormat24bppRGB) {
        bpp = 3u;
    } else if (format == PixelFormat32bppRGB ||
               format == PixelFormat32bppARGB ||
               format == PixelFormat32bppPARGB) {
        bpp = 4u;
    } else {
        return Status_InvalidParameter;
    }

    default_stride = (uint32_t)width * bpp;
    eff_stride = (stride == 0) ? (int32_t)default_stride : stride;
    abs_stride = (eff_stride >= 0) ? (uint32_t)eff_stride : (uint32_t)(-eff_stride);
    if (abs_stride < default_stride) {
        return Status_InvalidParameter;
    }

    byte_size_64 = (uint64_t)(uint32_t)width * (uint64_t)(uint32_t)height * 4u;
    if (byte_size_64 == 0u || byte_size_64 > GP_PIXEL_POOL_BYTES) {
        return Status_OutOfMemory;
    }
    byte_size = (uint32_t)byte_size_64;

    for (i = 0u; i < GP_MAX_BITMAPS; ++i) {
        if (!g_bitmaps[i].in_use) {
            slot = (int32_t)i;
            break;
        }
    }
    if (slot < 0) {
        return Status_OutOfMemory;
    }
    if (g_pixel_pool_used + byte_size > GP_PIXEL_POOL_BYTES) {
        gp_compact_pixel_pool();
        if (g_pixel_pool_used + byte_size > GP_PIXEL_POOL_BYTES) {
            return Status_OutOfMemory;
        }
    }

    dst = &g_pixel_pool[g_pixel_pool_used];
    if (scan0 == NULL) {
        gp_zero_bytes(dst, byte_size);
    } else {
        int32_t y;
        for (y = 0; y < height; ++y) {
            int32_t src_row = (eff_stride > 0) ? y : (height - 1 - y);
            uint32_t row_off = (uint32_t)src_row * abs_stride;
            int32_t x;
            for (x = 0; x < width; ++x) {
                uint32_t s_off = row_off + (uint32_t)x * bpp;
                uint32_t d_off = ((uint32_t)y * (uint32_t)width + (uint32_t)x) * 4u;
                dst[d_off + 0u] = scan0[s_off + 0u];
                dst[d_off + 1u] = scan0[s_off + 1u];
                dst[d_off + 2u] = scan0[s_off + 2u];
                if (format == PixelFormat24bppRGB || format == PixelFormat32bppRGB) {
                    dst[d_off + 3u] = 0xFFu;
                } else {
                    dst[d_off + 3u] = scan0[s_off + 3u];
                }
            }
        }
    }

    {
        uint32_t h = g_next_bitmap_handle++;
        if (g_next_bitmap_handle == 0u) {
            g_next_bitmap_handle = GP_HANDLE_BITMAP_BASE;
        }
        g_bitmaps[slot].handle = h;
        g_bitmaps[slot].width = width;
        g_bitmaps[slot].height = height;
        g_bitmaps[slot].stride = width * 4;
        g_bitmaps[slot].pixel_format = format;
        g_bitmaps[slot].pool_offset = g_pixel_pool_used;
        g_bitmaps[slot].byte_size = byte_size;
        g_bitmaps[slot].in_use = 1u;
        g_pixel_pool_used += byte_size;
        *out_bitmap = h;
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipDisposeImage(uint32_t image) {
    GpStatus st = gp_require_init();
    BitmapSlot *bmp;
    if (st != Status_Ok) {
        return st;
    }
    bmp = gp_find_bitmap(image);
    if (bmp == NULL) {
        return Status_InvalidParameter;
    }
    bmp->in_use = 0u;
    bmp->handle = 0u;
    gp_compact_pixel_pool();
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipGetImageWidth(uint32_t image, UINT *out_width) {
    BitmapSlot *bmp = gp_find_bitmap(image);
    if (bmp == NULL || out_width == NULL) {
        return Status_InvalidParameter;
    }
    *out_width = (UINT)bmp->width;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipGetImageHeight(uint32_t image, UINT *out_height) {
    BitmapSlot *bmp = gp_find_bitmap(image);
    if (bmp == NULL || out_height == NULL) {
        return Status_InvalidParameter;
    }
    *out_height = (UINT)bmp->height;
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipGetImagePixelFormat(uint32_t image, PixelFormat *out_format) {
    BitmapSlot *bmp = gp_find_bitmap(image);
    if (bmp == NULL || out_format == NULL) {
        return Status_InvalidParameter;
    }
    *out_format = bmp->pixel_format;
    return Status_Ok;
}

WASM_EXPORT uint8_t *GdipBitmapGetPixelsPtr(uint32_t bitmap) {
    BitmapSlot *bmp = gp_find_bitmap(bitmap);
    if (bmp == NULL) {
        return NULL;
    }
    return &g_pixel_pool[bmp->pool_offset];
}

WASM_EXPORT uint32_t GdipBitmapGetByteSize(uint32_t bitmap) {
    BitmapSlot *bmp = gp_find_bitmap(bitmap);
    if (bmp == NULL) {
        return 0u;
    }
    return bmp->byte_size;
}

WASM_EXPORT GpStatus GdipBitmapGetPixel(uint32_t bitmap, INT x, INT y, ARGB *out_argb) {
    BitmapSlot *bmp = gp_find_bitmap(bitmap);
    uint8_t *p;
    uint32_t idx;
    if (bmp == NULL || out_argb == NULL) {
        return Status_InvalidParameter;
    }
    if (x < 0 || y < 0 || x >= bmp->width || y >= bmp->height) {
        return Status_InvalidParameter;
    }
    p = &g_pixel_pool[bmp->pool_offset];
    idx = ((uint32_t)y * (uint32_t)bmp->width + (uint32_t)x) * 4u;
    *out_argb = GdipMakeARGB(p[idx + 3u], p[idx + 2u], p[idx + 1u], p[idx + 0u]);
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipBitmapSetPixel(uint32_t bitmap, INT x, INT y, ARGB argb) {
    BitmapSlot *bmp = gp_find_bitmap(bitmap);
    uint8_t *p;
    uint32_t idx;
    if (bmp == NULL) {
        return Status_InvalidParameter;
    }
    if (x < 0 || y < 0 || x >= bmp->width || y >= bmp->height) {
        return Status_InvalidParameter;
    }
    p = &g_pixel_pool[bmp->pool_offset];
    idx = ((uint32_t)y * (uint32_t)bmp->width + (uint32_t)x) * 4u;
    p[idx + 0u] = (BYTE)(argb & 0xFFu);
    p[idx + 1u] = (BYTE)((argb >> 8) & 0xFFu);
    p[idx + 2u] = (BYTE)((argb >> 16) & 0xFFu);
    p[idx + 3u] = (BYTE)((argb >> 24) & 0xFFu);
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipBitmapClear(uint32_t bitmap, ARGB argb) {
    BitmapSlot *bmp = gp_find_bitmap(bitmap);
    uint8_t *p;
    BYTE b, g, r, a;
    uint32_t i;
    if (bmp == NULL) {
        return Status_InvalidParameter;
    }
    p = &g_pixel_pool[bmp->pool_offset];
    b = (BYTE)(argb & 0xFFu);
    g = (BYTE)((argb >> 8) & 0xFFu);
    r = (BYTE)((argb >> 16) & 0xFFu);
    a = (BYTE)((argb >> 24) & 0xFFu);
    for (i = 0u; i < bmp->byte_size; i += 4u) {
        p[i + 0u] = b;
        p[i + 1u] = g;
        p[i + 2u] = r;
        p[i + 3u] = a;
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipBitmapFillRect(
    uint32_t bitmap,
    INT x, INT y, INT width, INT height,
    ARGB argb
) {
    BitmapSlot *bmp = gp_find_bitmap(bitmap);
    int32_t x0, y0, x1, y1, px, py;
    uint8_t *p;
    if (bmp == NULL) {
        return Status_InvalidParameter;
    }
    if (width <= 0 || height <= 0) {
        return Status_Ok;
    }
    x0 = (x < 0) ? 0 : x;
    y0 = (y < 0) ? 0 : y;
    x1 = (x > bmp->width - width) ? bmp->width : (x + width);
    y1 = (y > bmp->height - height) ? bmp->height : (y + height);
    if (x0 >= x1 || y0 >= y1) {
        return Status_Ok;
    }
    p = &g_pixel_pool[bmp->pool_offset];
    for (py = y0; py < y1; ++py) {
        for (px = x0; px < x1; ++px) {
            uint32_t idx = ((uint32_t)py * (uint32_t)bmp->width + (uint32_t)px) * 4u;
            ARGB dst = GdipMakeARGB(p[idx + 3u], p[idx + 2u], p[idx + 1u], p[idx + 0u]);
            ARGB out = GdipBlendOverARGB(dst, argb);
            p[idx + 0u] = (BYTE)(out & 0xFFu);
            p[idx + 1u] = (BYTE)((out >> 8) & 0xFFu);
            p[idx + 2u] = (BYTE)((out >> 16) & 0xFFu);
            p[idx + 3u] = (BYTE)((out >> 24) & 0xFFu);
        }
    }
    return Status_Ok;
}

WASM_EXPORT GpStatus GdipBitmapApplyColorMatrix(uint32_t bitmap, const float *m25, INT flags) {
    BitmapSlot *bmp = gp_find_bitmap(bitmap);
    uint8_t *p;
    uint32_t i;
    if (bmp == NULL || m25 == NULL) {
        return Status_InvalidParameter;
    }
    p = &g_pixel_pool[bmp->pool_offset];
    for (i = 0u; i < bmp->byte_size; i += 4u) {
        ARGB c = GdipMakeARGB(p[i + 3u], p[i + 2u], p[i + 1u], p[i + 0u]);
        ARGB out = GdipColorMatrixTransformARGB(m25, c, flags);
        p[i + 0u] = (BYTE)(out & 0xFFu);
        p[i + 1u] = (BYTE)((out >> 8) & 0xFFu);
        p[i + 2u] = (BYTE)((out >> 16) & 0xFFu);
        p[i + 3u] = (BYTE)((out >> 24) & 0xFFu);
    }
    return Status_Ok;
}
