/*
 * Modern Windows d2d1.dll (Direct2D 1.0/1.1) geometry, 3x2 affine matrix,
 * color, Bezier tessellation, hit-testing, and factory/render-target/brush/
 * layer state core ported to standalone C for wasm32-freestanding.
 *
 * Repository origins:
 *   - rust/crates/vibe-win/src/d2d_dwrite/d2d1.rs:
 *       D2D1ColorF (from_rgba8/to_rgba8/lerp), D2D1RectF (width/height/
 *       intersect), D2D1RoundedRect (rounded_rect_sdf), D2D1Ellipse,
 *       D2D1Matrix3x2F (row-vector identity/translation/scale/rotation/
 *       multiply/transform_point/invert), D2D1FillMode (Alternate/Winding),
 *       D2D1PathGeometry (begin_figure/add_line/add_quadratic_bezier/
 *       add_cubic_bezier/end_figure/flatten), D2D1LayerParameters, and
 *       D2D1RenderTarget state/clip/layer stack semantics.
 *   - src/nt/x86hle/winGraphics.ts and src/nt/x86hle/win3d.ts:
 *       ID2D1Factory / ID2D1HwndRenderTarget COM factory and render-target
 *       lifecycle contracts (GetDesktopDpi, CreateSolidColorBrush,
 *       CreateLayer, CreatePathGeometry, BeginDraw/EndDraw).
 *
 * Specification constants match Windows Direct2D SDK headers:
 *   - d2derr.h (D2DERR_* HRESULT codes)
 *   - d2d1.h / d2d1_1.h (D2D1_FACTORY_TYPE, D2D1_FILL_MODE, D2D1_FIGURE_BEGIN,
 *     D2D1_FIGURE_END, D2D1_ANTIALIAS_MODE, D2D1_TEXT_ANTIALIAS_MODE,
 *     D2D1_EXTEND_MODE, D2D1_COLOR_SPACE, D2D1_UNIT_MODE, D2D1_PRIMITIVE_BLEND,
 *     D2D1_MATRIX_3X2_F, D2D1_COLOR_F, D2D1_POINT_2F, D2D1_RECT_F,
 *     D2D1_ROUNDED_RECT, D2D1_ELLIPSE, D2D1_GRADIENT_STOP)
 *   - d2d1helper.h (matrix and color construction helpers)
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint32_t HRESULT;
typedef uint32_t UINT32;
typedef int32_t  INT32;
typedef uint64_t UINT64;

/* ---- Standard and Direct2D HRESULT codes (d2derr.h) ---- */

#define S_OK                                 0x00000000u
#define S_FALSE                              0x00000001u
#define E_FAIL                               0x80004005u
#define E_INVALIDARG                         0x80070057u
#define E_OUTOFMEMORY                        0x8007000Eu
#define E_POINTER                            0x80004003u
#define E_HANDLE                             0x80070006u

#define D2DERR_WRONG_STATE                   0x88990001u
#define D2DERR_NOT_INITIALIZED               0x88990002u
#define D2DERR_UNSUPPORTED_OPERATION         0x88990003u
#define D2DERR_SCANNER_FAILED                0x88990004u
#define D2DERR_SCREEN_ACCESS_DENIED          0x88990005u
#define D2DERR_DISPLAY_STATE_INVALID         0x88990006u
#define D2DERR_ZERO_VECTOR                   0x88990007u
#define D2DERR_INTERNAL_ERROR                0x88990008u
#define D2DERR_DISPLAY_FORMAT_NOT_SUPPORTED  0x88990009u
#define D2DERR_INVALID_CALL                  0x8899000Au
#define D2DERR_NO_HARDWARE_DEVICE            0x8899000Bu
#define D2DERR_RECREATE_TARGET               0x8899000Cu
#define D2DERR_TOO_MANY_SHADER_ELEMENTS      0x8899000Du
#define D2DERR_SHADER_COMPILE_FAILED         0x8899000Eu
#define D2DERR_MAX_TEXTURE_SIZE_EXCEEDED     0x8899000Fu
#define D2DERR_UNSUPPORTED_VERSION           0x88990010u
#define D2DERR_BAD_NUMBER                    0x88990011u
#define D2DERR_WRONG_FACTORY                 0x88990012u
#define D2DERR_LAYER_ALREADY_IN_USE          0x88990013u
#define D2DERR_POP_CALL_DID_NOT_MATCH_PUSH   0x88990014u
#define D2DERR_WRONG_RESOURCE_DOMAIN         0x88990015u
#define D2DERR_PUSH_POP_UNBALANCED           0x88990016u
#define D2DERR_EXCEEDS_MAX_BITMAP_SIZE       0x8899002Du

/* ---- Direct2D enumerations (d2d1.h / d2d1_1.h) ---- */

#define D2D1_FACTORY_TYPE_SINGLE_THREADED    0u
#define D2D1_FACTORY_TYPE_MULTI_THREADED     1u

#define D2D1_FILL_MODE_ALTERNATE             0u
#define D2D1_FILL_MODE_WINDING               1u

#define D2D1_FIGURE_BEGIN_FILLED             0u
#define D2D1_FIGURE_BEGIN_HOLLOW             1u

#define D2D1_FIGURE_END_OPEN                 0u
#define D2D1_FIGURE_END_CLOSED               1u

#define D2D1_ANTIALIAS_MODE_PER_PRIMITIVE    0u
#define D2D1_ANTIALIAS_MODE_ALIASED          1u

#define D2D1_TEXT_ANTIALIAS_MODE_DEFAULT     0u
#define D2D1_TEXT_ANTIALIAS_MODE_CLEARTYPE   1u
#define D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE   2u
#define D2D1_TEXT_ANTIALIAS_MODE_ALIASED     3u

#define D2D1_EXTEND_MODE_CLAMP               0u
#define D2D1_EXTEND_MODE_WRAP                1u
#define D2D1_EXTEND_MODE_MIRROR              2u

#define D2D1_COLOR_SPACE_CUSTOM              0u
#define D2D1_COLOR_SPACE_SRGB                1u
#define D2D1_COLOR_SPACE_SCRGB               2u

#define D2D1_UNIT_MODE_DIPS                  0u
#define D2D1_UNIT_MODE_PIXELS                1u

#define D2D1_PRIMITIVE_BLEND_SOURCE_OVER     0u
#define D2D1_PRIMITIVE_BLEND_COPY            1u
#define D2D1_PRIMITIVE_BLEND_MIN             2u
#define D2D1_PRIMITIVE_BLEND_ADD             3u
#define D2D1_PRIMITIVE_BLEND_MAX             4u

#define D2D1_SEG_LINE                        0u
#define D2D1_SEG_QUAD_BEZIER                 1u
#define D2D1_SEG_CUBIC_BEZIER                2u

/* ---- Static pool capacities ---- */

#define MAX_FACTORIES          8u
#define MAX_RENDER_TARGETS     16u
#define MAX_BRUSHES            64u
#define MAX_LAYERS             32u
#define MAX_GEOMETRIES         32u
#define MAX_FIGURES_PER_GEOM   16u
#define MAX_SEGMENTS_PER_GEOM  128u
#define MAX_FLAT_PTS_PER_GEOM  512u
#define MAX_STATE_STACK        16u
#define MAX_CLIP_STACK         16u
#define MAX_LAYER_STACK        16u
#define SCRATCH_BYTES          16384u
#define BEZIER_MAX_DEPTH       10u
#define DEFAULT_TOLERANCE      0.25f

/* ---- Core Direct2D value structs ---- */

typedef struct {
    float x;
    float y;
} D2D1_POINT_2F;

typedef struct {
    float left;
    float top;
    float right;
    float bottom;
} D2D1_RECT_F;

typedef struct {
    D2D1_RECT_F rect;
    float radiusX;
    float radiusY;
} D2D1_ROUNDED_RECT;

typedef struct {
    D2D1_POINT_2F point;
    float radiusX;
    float radiusY;
} D2D1_ELLIPSE;

typedef struct {
    float r;
    float g;
    float b;
    float a;
} D2D1_COLOR_F;

typedef struct {
    float position;
    D2D1_COLOR_F color;
} D2D1_GRADIENT_STOP;

/* Row-vector affine transform: (x, y) -> (x*m11 + y*m21 + dx, x*m12 + y*m22 + dy). */
typedef struct {
    float m11;
    float m12;
    float m21;
    float m22;
    float dx;
    float dy;
} D2D1_MATRIX_3X2_F;

/* ---- Freestanding memory helpers (avoid clang libcall generation) ---- */

static void d2d_memzero(void *dst, UINT32 n) {
    BYTE *p = (BYTE *)dst;
    for (UINT32 i = 0; i < n; ++i) {
        p[i] = 0u;
    }
}

static void d2d_copy_matrix(D2D1_MATRIX_3X2_F *dst, const D2D1_MATRIX_3X2_F *src) {
    dst->m11 = src->m11;
    dst->m12 = src->m12;
    dst->m21 = src->m21;
    dst->m22 = src->m22;
    dst->dx  = src->dx;
    dst->dy  = src->dy;
}

static void d2d_copy_rect(D2D1_RECT_F *dst, const D2D1_RECT_F *src) {
    dst->left   = src->left;
    dst->top    = src->top;
    dst->right  = src->right;
    dst->bottom = src->bottom;
}

static void d2d_copy_color(D2D1_COLOR_F *dst, const D2D1_COLOR_F *src) {
    dst->r = src->r;
    dst->g = src->g;
    dst->b = src->b;
    dst->a = src->a;
}

/* ---- Freestanding math helpers (zero libm imports) ---- */

#define D2D_PI      3.14159265358979323846
#define D2D_TWO_PI  6.28318530717958647692
#define D2D_HALF_PI 1.57079632679489661923
#define D2D_DEG2RAD 0.01745329251994329577
#define D2D_LN2     0.69314718055994530942

static float d2d_fabs(float x) {
    return x < 0.0f ? -x : x;
}

static float d2d_fmin(float a, float b) {
    return a < b ? a : b;
}

static float d2d_fmax(float a, float b) {
    return a > b ? a : b;
}

static float d2d_clamp(float x, float lo, float hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

static INT32 d2d_is_finite(float x) {
    union { float f; UINT32 u; } v;
    v.f = x;
    return ((v.u & 0x7F800000u) != 0x7F800000u) ? 1 : 0;
}

static float d2d_floor(float x) {
    if (!d2d_is_finite(x)) return x;
    if (x >= 8388608.0f || x <= -8388608.0f) return x;
    INT32 i = (INT32)x;
    float f = (float)i;
    return (x < f) ? (f - 1.0f) : f;
}

static float d2d_round(float x) {
    return d2d_floor(x + 0.5f);
}

static float d2d_sqrt(float x) {
    if (x <= 0.0f) return 0.0f;
    if (!d2d_is_finite(x)) return x;
    double d = (double)x;
    double g = d;
    union { double f; UINT64 u; } v;
    v.f = d;
    v.u = 0x1FF7A3BEA91D9B1BULL + (v.u >> 1);
    g = v.f;
    for (UINT32 i = 0; i < 6; ++i) {
        g = 0.5 * (g + d / g);
    }
    return (float)g;
}

static float d2d_hypot(float x, float y) {
    float ax = d2d_fabs(x);
    float ay = d2d_fabs(y);
    float hi = d2d_fmax(ax, ay);
    float lo = d2d_fmin(ax, ay);
    if (hi == 0.0f) return 0.0f;
    float r = lo / hi;
    return hi * d2d_sqrt(1.0f + r * r);
}

static double d2d_wrap_pi(double rad) {
    double k = (double)(INT32)(rad / D2D_TWO_PI);
    rad -= k * D2D_TWO_PI;
    while (rad > D2D_PI)  rad -= D2D_TWO_PI;
    while (rad < -D2D_PI) rad += D2D_TWO_PI;
    return rad;
}

static void d2d_sincos_deg(float deg, float *out_s, float *out_c) {
    double x = d2d_wrap_pi((double)deg * D2D_DEG2RAD);
    double sign_c = 1.0;
    if (x > D2D_HALF_PI) {
        x = D2D_PI - x;
        sign_c = -1.0;
    } else if (x < -D2D_HALF_PI) {
        x = -D2D_PI - x;
        sign_c = -1.0;
    }
    double x2 = x * x;
    /* Degree-11/10 Taylor series on [-pi/2, pi/2] gives < 1e-8 error. */
    double s = x * (1.0 - x2 * (1.0 / 6.0 - x2 * (1.0 / 120.0 - x2 * (1.0 / 5040.0
               - x2 * (1.0 / 362880.0 - x2 / 39916800.0)))));
    double c = sign_c * (1.0 - x2 * (0.5 - x2 * (1.0 / 24.0 - x2 * (1.0 / 720.0
               - x2 * (1.0 / 40320.0 - x2 / 3628800.0)))));
    *out_s = (float)s;
    *out_c = (float)c;
}

static double d2d_exp(double x) {
    if (x > 88.0) return 1e38;
    if (x < -88.0) return 0.0;
    INT32 k = (INT32)(x / D2D_LN2 + (x >= 0.0 ? 0.5 : -0.5));
    double r = x - (double)k * D2D_LN2;
    double term = 1.0;
    double sum = 1.0;
    for (INT32 i = 1; i <= 14; ++i) {
        term *= r / (double)i;
        sum += term;
    }
    /* Scale by 2^k safely. */
    if (k >= 0) {
        for (INT32 i = 0; i < k; ++i) sum *= 2.0;
    } else {
        for (INT32 i = 0; i < -k; ++i) sum *= 0.5;
    }
    return sum;
}

static double d2d_ln(double x) {
    if (x <= 0.0) return -1e38;
    INT32 k = 0;
    while (x > 1.5)  { x *= 0.5; k++; }
    while (x < 0.75) { x *= 2.0; k--; }
    double t = (x - 1.0) / (x + 1.0);
    double t2 = t * t;
    double sum = 0.0;
    double p = t;
    for (INT32 i = 1; i <= 19; i += 2) {
        sum += p / (double)i;
        p *= t2;
    }
    return 2.0 * sum + (double)k * D2D_LN2;
}

static float d2d_pow_pos(float base, float exp_v) {
    if (base <= 0.0f) return 0.0f;
    return (float)d2d_exp((double)exp_v * d2d_ln((double)base));
}

static float d2d_srgb_to_linear(float c) {
    float neg = c < 0.0f ? -1.0f : 1.0f;
    float a = d2d_fabs(c);
    float lin = (a <= 0.04045f) ? (a / 12.92f) : d2d_pow_pos((a + 0.055f) / 1.055f, 2.4f);
    return neg * lin;
}

static float d2d_linear_to_srgb(float c) {
    float neg = c < 0.0f ? -1.0f : 1.0f;
    float a = d2d_fabs(c);
    float s = (a <= 0.0031308f) ? (a * 12.92f) : (1.055f * d2d_pow_pos(a, 1.0f / 2.4f) - 0.055f);
    return neg * s;
}

static float d2d_point_seg_dist(float px, float py, float ax, float ay, float bx, float by) {
    float vx = bx - ax;
    float vy = by - ay;
    float len_sq = vx * vx + vy * vy;
    float t = 0.0f;
    if (len_sq > 1e-12f) {
        t = d2d_clamp(((px - ax) * vx + (py - ay) * vy) / len_sq, 0.0f, 1.0f);
    }
    return d2d_hypot(px - (ax + vx * t), py - (ay + vy * t));
}

/* ---- 3x2 Affine Matrix exports (d2d1.h / d2d1helper.h) ---- */

WASM_EXPORT
void D2D1MatrixIdentity(D2D1_MATRIX_3X2_F *out) {
    if (!out) return;
    out->m11 = 1.0f;
    out->m12 = 0.0f;
    out->m21 = 0.0f;
    out->m22 = 1.0f;
    out->dx  = 0.0f;
    out->dy  = 0.0f;
}

WASM_EXPORT
void D2D1MatrixTranslation(float dx, float dy, D2D1_MATRIX_3X2_F *out) {
    if (!out) return;
    out->m11 = 1.0f;
    out->m12 = 0.0f;
    out->m21 = 0.0f;
    out->m22 = 1.0f;
    out->dx  = dx;
    out->dy  = dy;
}

WASM_EXPORT
void D2D1MatrixScale(float sx, float sy, float cx, float cy, D2D1_MATRIX_3X2_F *out) {
    if (!out) return;
    out->m11 = sx;
    out->m12 = 0.0f;
    out->m21 = 0.0f;
    out->m22 = sy;
    out->dx  = cx - sx * cx;
    out->dy  = cy - sy * cy;
}

WASM_EXPORT
void D2D1MakeRotateMatrix(float angle_deg, float cx, float cy, D2D1_MATRIX_3X2_F *out) {
    if (!out) return;
    float s = 0.0f, c = 1.0f;
    d2d_sincos_deg(angle_deg, &s, &c);
    out->m11 = c;
    out->m12 = s;
    out->m21 = -s;
    out->m22 = c;
    out->dx  = cx - cx * c + cy * s;
    out->dy  = cy - cx * s - cy * c;
}

WASM_EXPORT
void D2D1MatrixRotation(float angle_deg, float cx, float cy, D2D1_MATRIX_3X2_F *out) {
    D2D1MakeRotateMatrix(angle_deg, cx, cy, out);
}

WASM_EXPORT
HRESULT D2D1MakeSkewMatrix(float angle_x_deg, float angle_y_deg, float cx, float cy, D2D1_MATRIX_3X2_F *out) {
    if (!out) return E_POINTER;
    float sx = 0.0f, cx_a = 1.0f;
    float sy = 0.0f, cy_a = 1.0f;
    d2d_sincos_deg(angle_x_deg, &sx, &cx_a);
    d2d_sincos_deg(angle_y_deg, &sy, &cy_a);
    if (d2d_fabs(cx_a) < 1e-6f || d2d_fabs(cy_a) < 1e-6f) {
        return E_INVALIDARG;
    }
    float tx = sx / cx_a;
    float ty = sy / cy_a;
    out->m11 = 1.0f;
    out->m12 = ty;
    out->m21 = tx;
    out->m22 = 1.0f;
    out->dx  = -cy * tx;
    out->dy  = -cx * ty;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1MatrixSkew(float angle_x_deg, float angle_y_deg, float cx, float cy, D2D1_MATRIX_3X2_F *out) {
    return D2D1MakeSkewMatrix(angle_x_deg, angle_y_deg, cx, cy, out);
}

WASM_EXPORT
void D2D1MatrixMultiply(const D2D1_MATRIX_3X2_F *a, const D2D1_MATRIX_3X2_F *b, D2D1_MATRIX_3X2_F *out) {
    if (!a || !b || !out) return;
    D2D1_MATRIX_3X2_F r;
    r.m11 = a->m11 * b->m11 + a->m12 * b->m21;
    r.m12 = a->m11 * b->m12 + a->m12 * b->m22;
    r.m21 = a->m21 * b->m11 + a->m22 * b->m21;
    r.m22 = a->m21 * b->m12 + a->m22 * b->m22;
    r.dx  = a->dx  * b->m11 + a->dy  * b->m21 + b->dx;
    r.dy  = a->dx  * b->m12 + a->dy  * b->m22 + b->dy;
    d2d_copy_matrix(out, &r);
}

WASM_EXPORT
float D2D1MatrixDeterminant(const D2D1_MATRIX_3X2_F *m) {
    if (!m) return 0.0f;
    return m->m11 * m->m22 - m->m12 * m->m21;
}

WASM_EXPORT
INT32 D2D1IsMatrixInvertible(const D2D1_MATRIX_3X2_F *m) {
    if (!m) return 0;
    float det = D2D1MatrixDeterminant(m);
    return (d2d_is_finite(det) && d2d_fabs(det) > 1e-12f) ? 1 : 0;
}

WASM_EXPORT
INT32 D2D1MatrixIsIdentity(const D2D1_MATRIX_3X2_F *m) {
    if (!m) return 0;
    return (m->m11 == 1.0f && m->m12 == 0.0f &&
            m->m21 == 0.0f && m->m22 == 1.0f &&
            m->dx  == 0.0f && m->dy  == 0.0f) ? 1 : 0;
}

WASM_EXPORT
HRESULT D2D1MatrixInvert(const D2D1_MATRIX_3X2_F *m, D2D1_MATRIX_3X2_F *out) {
    if (!m || !out) return E_POINTER;
    float det = D2D1MatrixDeterminant(m);
    if (!d2d_is_finite(det) || d2d_fabs(det) <= 1e-12f) {
        return E_INVALIDARG;
    }
    float inv_det = 1.0f / det;
    D2D1_MATRIX_3X2_F r;
    r.m11 =  m->m22 * inv_det;
    r.m12 = -m->m12 * inv_det;
    r.m21 = -m->m21 * inv_det;
    r.m22 =  m->m11 * inv_det;
    r.dx  = -(m->dx * r.m11 + m->dy * r.m21);
    r.dy  = -(m->dx * r.m12 + m->dy * r.m22);
    d2d_copy_matrix(out, &r);
    return S_OK;
}

WASM_EXPORT
INT32 D2D1InvertMatrix(D2D1_MATRIX_3X2_F *m) {
    return (D2D1MatrixInvert(m, m) == S_OK) ? 1 : 0;
}

static void d2d_transform_pt(const D2D1_MATRIX_3X2_F *m, float x, float y, float *ox, float *oy) {
    if (!m) {
        *ox = x;
        *oy = y;
        return;
    }
    *ox = x * m->m11 + y * m->m21 + m->dx;
    *oy = x * m->m12 + y * m->m22 + m->dy;
}

WASM_EXPORT
void D2D1MatrixTransformPoint(const D2D1_MATRIX_3X2_F *m, float x, float y, D2D1_POINT_2F *out) {
    if (!out) return;
    d2d_transform_pt(m, x, y, &out->x, &out->y);
}

WASM_EXPORT
void D2D1MatrixTransformVector(const D2D1_MATRIX_3X2_F *m, float vx, float vy, D2D1_POINT_2F *out) {
    if (!out) return;
    if (!m) {
        out->x = vx;
        out->y = vy;
        return;
    }
    out->x = vx * m->m11 + vy * m->m21;
    out->y = vx * m->m12 + vy * m->m22;
}

WASM_EXPORT
void D2D1MatrixTransformRect(const D2D1_MATRIX_3X2_F *m, const D2D1_RECT_F *in_rect, D2D1_RECT_F *out_rect) {
    if (!in_rect || !out_rect) return;
    float xs[4], ys[4];
    d2d_transform_pt(m, in_rect->left,  in_rect->top,    &xs[0], &ys[0]);
    d2d_transform_pt(m, in_rect->right, in_rect->top,    &xs[1], &ys[1]);
    d2d_transform_pt(m, in_rect->right, in_rect->bottom, &xs[2], &ys[2]);
    d2d_transform_pt(m, in_rect->left,  in_rect->bottom, &xs[3], &ys[3]);
    float minx = xs[0], maxx = xs[0], miny = ys[0], maxy = ys[0];
    for (UINT32 i = 1; i < 4; ++i) {
        minx = d2d_fmin(minx, xs[i]);
        maxx = d2d_fmax(maxx, xs[i]);
        miny = d2d_fmin(miny, ys[i]);
        maxy = d2d_fmax(maxy, ys[i]);
    }
    out_rect->left   = minx;
    out_rect->top    = miny;
    out_rect->right  = maxx;
    out_rect->bottom = maxy;
}

/* ---- Color helpers (D2D1_COLOR_F, sRGB <-> scRGB, gradient sampling) ---- */

WASM_EXPORT
void D2D1ColorFromRgba8(BYTE r, BYTE g, BYTE b, BYTE a, D2D1_COLOR_F *out) {
    if (!out) return;
    out->r = (float)r / 255.0f;
    out->g = (float)g / 255.0f;
    out->b = (float)b / 255.0f;
    out->a = (float)a / 255.0f;
}

WASM_EXPORT
void D2D1ColorFromRgbU32(UINT32 rgb, float alpha, D2D1_COLOR_F *out) {
    if (!out) return;
    out->r = (float)((rgb >> 16) & 0xFFu) / 255.0f;
    out->g = (float)((rgb >> 8)  & 0xFFu) / 255.0f;
    out->b = (float)(rgb & 0xFFu) / 255.0f;
    out->a = d2d_clamp(alpha, 0.0f, 1.0f);
}

WASM_EXPORT
UINT32 D2D1ColorPackRgba8(const D2D1_COLOR_F *c) {
    if (!c) return 0u;
    UINT32 r = (UINT32)d2d_round(d2d_clamp(c->r, 0.0f, 1.0f) * 255.0f);
    UINT32 g = (UINT32)d2d_round(d2d_clamp(c->g, 0.0f, 1.0f) * 255.0f);
    UINT32 b = (UINT32)d2d_round(d2d_clamp(c->b, 0.0f, 1.0f) * 255.0f);
    UINT32 a = (UINT32)d2d_round(d2d_clamp(c->a, 0.0f, 1.0f) * 255.0f);
    return (r & 0xFFu) | ((g & 0xFFu) << 8) | ((b & 0xFFu) << 16) | ((a & 0xFFu) << 24);
}

WASM_EXPORT
void D2D1ColorLerp(const D2D1_COLOR_F *a, const D2D1_COLOR_F *b, float t, D2D1_COLOR_F *out) {
    if (!a || !b || !out) return;
    float u = d2d_clamp(t, 0.0f, 1.0f);
    out->r = a->r + (b->r - a->r) * u;
    out->g = a->g + (b->g - a->g) * u;
    out->b = a->b + (b->b - a->b) * u;
    out->a = a->a + (b->a - a->a) * u;
}

WASM_EXPORT
void D2D1ColorPremultiply(const D2D1_COLOR_F *c, D2D1_COLOR_F *out) {
    if (!c || !out) return;
    float a = d2d_clamp(c->a, 0.0f, 1.0f);
    out->r = c->r * a;
    out->g = c->g * a;
    out->b = c->b * a;
    out->a = a;
}

WASM_EXPORT
void D2D1ColorUnpremultiply(const D2D1_COLOR_F *c, D2D1_COLOR_F *out) {
    if (!c || !out) return;
    float a = d2d_clamp(c->a, 0.0f, 1.0f);
    if (a <= 1e-6f) {
        out->r = 0.0f;
        out->g = 0.0f;
        out->b = 0.0f;
        out->a = 0.0f;
        return;
    }
    out->r = c->r / a;
    out->g = c->g / a;
    out->b = c->b / a;
    out->a = a;
}

WASM_EXPORT
void D2D1ColorBlendSourceOver(const D2D1_COLOR_F *src, const D2D1_COLOR_F *dst, D2D1_COLOR_F *out) {
    if (!src || !dst || !out) return;
    float sa = d2d_clamp(src->a, 0.0f, 1.0f);
    float da = d2d_clamp(dst->a, 0.0f, 1.0f);
    float out_a = sa + da * (1.0f - sa);
    if (out_a <= 1e-6f) {
        out->r = 0.0f;
        out->g = 0.0f;
        out->b = 0.0f;
        out->a = 0.0f;
        return;
    }
    out->r = (src->r * sa + dst->r * da * (1.0f - sa)) / out_a;
    out->g = (src->g * sa + dst->g * da * (1.0f - sa)) / out_a;
    out->b = (src->b * sa + dst->b * da * (1.0f - sa)) / out_a;
    out->a = d2d_clamp(out_a, 0.0f, 1.0f);
}

WASM_EXPORT
HRESULT D2D1ConvertColorSpace(UINT32 src_space, UINT32 dst_space, const D2D1_COLOR_F *src, D2D1_COLOR_F *out) {
    if (!src || !out) return E_POINTER;
    if (src_space == dst_space) {
        d2d_copy_color(out, src);
        return S_OK;
    }
    if (src_space == D2D1_COLOR_SPACE_SRGB && dst_space == D2D1_COLOR_SPACE_SCRGB) {
        out->r = d2d_srgb_to_linear(src->r);
        out->g = d2d_srgb_to_linear(src->g);
        out->b = d2d_srgb_to_linear(src->b);
        out->a = src->a;
        return S_OK;
    }
    if (src_space == D2D1_COLOR_SPACE_SCRGB && dst_space == D2D1_COLOR_SPACE_SRGB) {
        out->r = d2d_linear_to_srgb(src->r);
        out->g = d2d_linear_to_srgb(src->g);
        out->b = d2d_linear_to_srgb(src->b);
        out->a = src->a;
        return S_OK;
    }
    return E_INVALIDARG;
}

static float d2d_apply_extend(float t, UINT32 extend_mode) {
    if (extend_mode == D2D1_EXTEND_MODE_WRAP) {
        float f = t - d2d_floor(t);
        return f < 0.0f ? f + 1.0f : f;
    }
    if (extend_mode == D2D1_EXTEND_MODE_MIRROR) {
        float m = t - 2.0f * d2d_floor(t * 0.5f);
        return m > 1.0f ? (2.0f - m) : m;
    }
    return d2d_clamp(t, 0.0f, 1.0f);
}

WASM_EXPORT
HRESULT D2D1SampleGradientStops(
    const D2D1_GRADIENT_STOP *stops,
    UINT32 stop_count,
    float t,
    UINT32 extend_mode,
    D2D1_COLOR_F *out
) {
    if (!out) return E_POINTER;
    if (!stops || stop_count == 0u) {
        out->r = 0.0f;
        out->g = 0.0f;
        out->b = 0.0f;
        out->a = 0.0f;
        return S_OK;
    }
    float u = d2d_apply_extend(t, extend_mode);
    if (stop_count == 1u || u <= stops[0].position) {
        d2d_copy_color(out, &stops[0].color);
        return S_OK;
    }
    for (UINT32 i = 0; i + 1u < stop_count; ++i) {
        const D2D1_GRADIENT_STOP *a = &stops[i];
        const D2D1_GRADIENT_STOP *b = &stops[i + 1u];
        if (u <= b->position) {
            float span = b->position - a->position;
            float frac = (span > 1e-6f) ? (u - a->position) / span : 0.0f;
            D2D1ColorLerp(&a->color, &b->color, frac, out);
            return S_OK;
        }
    }
    d2d_copy_color(out, &stops[stop_count - 1u].color);
    return S_OK;
}

/* ---- Rect, RoundedRect, and Ellipse helpers ---- */

WASM_EXPORT
float D2D1RectWidth(const D2D1_RECT_F *r) {
    if (!r) return 0.0f;
    return d2d_fmax(r->right - r->left, 0.0f);
}

WASM_EXPORT
float D2D1RectHeight(const D2D1_RECT_F *r) {
    if (!r) return 0.0f;
    return d2d_fmax(r->bottom - r->top, 0.0f);
}

WASM_EXPORT
INT32 D2D1RectIsEmpty(const D2D1_RECT_F *r) {
    if (!r) return 1;
    return (r->right <= r->left || r->bottom <= r->top) ? 1 : 0;
}

WASM_EXPORT
void D2D1RectNormalize(const D2D1_RECT_F *r, D2D1_RECT_F *out) {
    if (!r || !out) return;
    float l = d2d_fmin(r->left, r->right);
    float rt = d2d_fmax(r->left, r->right);
    float t = d2d_fmin(r->top, r->bottom);
    float b = d2d_fmax(r->top, r->bottom);
    out->left   = l;
    out->top    = t;
    out->right  = rt;
    out->bottom = b;
}

WASM_EXPORT
void D2D1RectInflate(const D2D1_RECT_F *r, float dx, float dy, D2D1_RECT_F *out) {
    if (!r || !out) return;
    out->left   = r->left   - dx;
    out->top    = r->top    - dy;
    out->right  = r->right  + dx;
    out->bottom = r->bottom + dy;
}

WASM_EXPORT
void D2D1RectUnion(const D2D1_RECT_F *a, const D2D1_RECT_F *b, D2D1_RECT_F *out) {
    if (!a || !b || !out) return;
    if (D2D1RectIsEmpty(a)) {
        d2d_copy_rect(out, b);
        return;
    }
    if (D2D1RectIsEmpty(b)) {
        d2d_copy_rect(out, a);
        return;
    }
    out->left   = d2d_fmin(a->left,   b->left);
    out->top    = d2d_fmin(a->top,    b->top);
    out->right  = d2d_fmax(a->right,  b->right);
    out->bottom = d2d_fmax(a->bottom, b->bottom);
}

WASM_EXPORT
INT32 D2D1RectIntersect(const D2D1_RECT_F *a, const D2D1_RECT_F *b, D2D1_RECT_F *out) {
    if (!a || !b || !out) return 0;
    float l = d2d_fmax(a->left,   b->left);
    float t = d2d_fmax(a->top,    b->top);
    float r = d2d_fmin(a->right,  b->right);
    float bt = d2d_fmin(a->bottom, b->bottom);
    out->left   = l;
    out->top    = t;
    out->right  = d2d_fmax(r, l);
    out->bottom = d2d_fmax(bt, t);
    return (r > l && bt > t) ? 1 : 0;
}

WASM_EXPORT
INT32 D2D1RectContainsPoint(const D2D1_RECT_F *r, float px, float py) {
    if (!r) return 0;
    return (px >= r->left && px < r->right && py >= r->top && py < r->bottom) ? 1 : 0;
}

WASM_EXPORT
INT32 D2D1RectContainsRect(const D2D1_RECT_F *outer, const D2D1_RECT_F *inner) {
    if (!outer || !inner) return 0;
    if (D2D1RectIsEmpty(inner)) return 1;
    return (inner->left >= outer->left && inner->right <= outer->right &&
            inner->top  >= outer->top  && inner->bottom <= outer->bottom) ? 1 : 0;
}

WASM_EXPORT
INT32 D2D1RectIntersectsRect(const D2D1_RECT_F *a, const D2D1_RECT_F *b) {
    if (!a || !b) return 0;
    return (a->left < b->right && a->right > b->left &&
            a->top < b->bottom && a->bottom > b->top) ? 1 : 0;
}

WASM_EXPORT
void D2D1RoundedRectBounds(const D2D1_ROUNDED_RECT *rr, D2D1_RECT_F *out) {
    if (!rr || !out) return;
    D2D1RectNormalize(&rr->rect, out);
}

WASM_EXPORT
float D2D1RoundedRectSdf(const D2D1_ROUNDED_RECT *rr, float px, float py) {
    if (!rr) return 1e30f;
    float cx = (rr->rect.left + rr->rect.right) * 0.5f;
    float cy = (rr->rect.top  + rr->rect.bottom) * 0.5f;
    float hx = d2d_fmax(D2D1RectWidth(&rr->rect) * 0.5f, 0.0f);
    float hy = d2d_fmax(D2D1RectHeight(&rr->rect) * 0.5f, 0.0f);
    float r = d2d_fmax(d2d_fmin(d2d_fmin(rr->radiusX, rr->radiusY), d2d_fmin(hx, hy)), 0.0f);
    float qx = d2d_fabs(px - cx) - (hx - r);
    float qy = d2d_fabs(py - cy) - (hy - r);
    return d2d_hypot(d2d_fmax(qx, 0.0f), d2d_fmax(qy, 0.0f)) + d2d_fmin(d2d_fmax(qx, qy), 0.0f) - r;
}

WASM_EXPORT
INT32 D2D1RoundedRectContainsPoint(const D2D1_ROUNDED_RECT *rr, float px, float py) {
    if (!rr || D2D1RectIsEmpty(&rr->rect)) return 0;
    return (D2D1RoundedRectSdf(rr, px, py) <= 0.0f) ? 1 : 0;
}

WASM_EXPORT
void D2D1EllipseBounds(const D2D1_ELLIPSE *e, D2D1_RECT_F *out) {
    if (!e || !out) return;
    float rx = d2d_fabs(e->radiusX);
    float ry = d2d_fabs(e->radiusY);
    out->left   = e->point.x - rx;
    out->top    = e->point.y - ry;
    out->right  = e->point.x + rx;
    out->bottom = e->point.y + ry;
}

WASM_EXPORT
INT32 D2D1EllipseContainsPoint(const D2D1_ELLIPSE *e, float px, float py) {
    if (!e) return 0;
    float rx = d2d_fabs(e->radiusX);
    float ry = d2d_fabs(e->radiusY);
    if (rx <= 1e-6f || ry <= 1e-6f) return 0;
    float nx = (px - e->point.x) / rx;
    float ny = (py - e->point.y) / ry;
    return (nx * nx + ny * ny <= 1.0f) ? 1 : 0;
}

/* ---- Quadratic & Cubic Bezier evaluation, adaptive flattening & length ---- */

WASM_EXPORT
void D2D1QuadBezierEval(
    float p0x, float p0y,
    float p1x, float p1y,
    float p2x, float p2y,
    float t,
    D2D1_POINT_2F *out
) {
    if (!out) return;
    float mt = 1.0f - t;
    out->x = mt * mt * p0x + 2.0f * mt * t * p1x + t * t * p2x;
    out->y = mt * mt * p0y + 2.0f * mt * t * p1y + t * t * p2y;
}

WASM_EXPORT
void D2D1CubicBezierEval(
    float p0x, float p0y,
    float p1x, float p1y,
    float p2x, float p2y,
    float p3x, float p3y,
    float t,
    D2D1_POINT_2F *out
) {
    if (!out) return;
    float mt = 1.0f - t;
    float mt2 = mt * mt;
    float t2 = t * t;
    out->x = mt2 * mt * p0x + 3.0f * mt2 * t * p1x + 3.0f * mt * t2 * p2x + t2 * t * p3x;
    out->y = mt2 * mt * p0y + 3.0f * mt2 * t * p1y + 3.0f * mt * t2 * p2y + t2 * t * p3y;
}

typedef struct {
    D2D1_POINT_2F *pts;
    UINT32 count;
    UINT32 max_pts;
    float length;
    float tol;
} FlattenCtx;

static void flatten_emit(FlattenCtx *ctx, float prev_x, float prev_y, float x, float y) {
    ctx->length += d2d_hypot(x - prev_x, y - prev_y);
    if (ctx->pts && ctx->count < ctx->max_pts) {
        ctx->pts[ctx->count].x = x;
        ctx->pts[ctx->count].y = y;
    }
    ctx->count++;
}

static void flatten_quad_rec(
    FlattenCtx *ctx,
    float x0, float y0,
    float x1, float y1,
    float x2, float y2,
    UINT32 depth
) {
    float dev = d2d_point_seg_dist(x1, y1, x0, y0, x2, y2);
    if (depth >= BEZIER_MAX_DEPTH || dev <= ctx->tol) {
        flatten_emit(ctx, x0, y0, x2, y2);
        return;
    }
    float x01 = (x0 + x1) * 0.5f, y01 = (y0 + y1) * 0.5f;
    float x12 = (x1 + x2) * 0.5f, y12 = (y1 + y2) * 0.5f;
    float x012 = (x01 + x12) * 0.5f, y012 = (y01 + y12) * 0.5f;
    flatten_quad_rec(ctx, x0, y0, x01, y01, x012, y012, depth + 1u);
    flatten_quad_rec(ctx, x012, y012, x12, y12, x2, y2, depth + 1u);
}

static void flatten_cubic_rec(
    FlattenCtx *ctx,
    float x0, float y0,
    float x1, float y1,
    float x2, float y2,
    float x3, float y3,
    UINT32 depth
) {
    float d1 = d2d_point_seg_dist(x1, y1, x0, y0, x3, y3);
    float d2 = d2d_point_seg_dist(x2, y2, x0, y0, x3, y3);
    float dev = d2d_fmax(d1, d2);
    if (depth >= BEZIER_MAX_DEPTH || dev <= ctx->tol) {
        flatten_emit(ctx, x0, y0, x3, y3);
        return;
    }
    float x01 = (x0 + x1) * 0.5f, y01 = (y0 + y1) * 0.5f;
    float x12 = (x1 + x2) * 0.5f, y12 = (y1 + y2) * 0.5f;
    float x23 = (x2 + x3) * 0.5f, y23 = (y2 + y3) * 0.5f;
    float x012 = (x01 + x12) * 0.5f, y012 = (y01 + y12) * 0.5f;
    float x123 = (x12 + x23) * 0.5f, y123 = (y12 + y23) * 0.5f;
    float x0123 = (x012 + x123) * 0.5f, y0123 = (y012 + y123) * 0.5f;
    flatten_cubic_rec(ctx, x0, y0, x01, y01, x012, y012, x0123, y0123, depth + 1u);
    flatten_cubic_rec(ctx, x0123, y0123, x123, y123, x23, y23, x3, y3, depth + 1u);
}

WASM_EXPORT
UINT32 D2D1QuadBezierFlatten(
    float p0x, float p0y,
    float p1x, float p1y,
    float p2x, float p2y,
    float tolerance,
    D2D1_POINT_2F *out_pts,
    UINT32 max_pts
) {
    FlattenCtx ctx;
    ctx.pts = out_pts;
    ctx.count = 0u;
    ctx.max_pts = max_pts;
    ctx.length = 0.0f;
    ctx.tol = tolerance > 1e-4f ? tolerance : DEFAULT_TOLERANCE;
    flatten_quad_rec(&ctx, p0x, p0y, p1x, p1y, p2x, p2y, 0u);
    return ctx.count;
}

WASM_EXPORT
float D2D1QuadBezierLength(
    float p0x, float p0y,
    float p1x, float p1y,
    float p2x, float p2y,
    float tolerance
) {
    FlattenCtx ctx;
    ctx.pts = (D2D1_POINT_2F *)0;
    ctx.count = 0u;
    ctx.max_pts = 0u;
    ctx.length = 0.0f;
    ctx.tol = tolerance > 1e-4f ? tolerance : DEFAULT_TOLERANCE;
    flatten_quad_rec(&ctx, p0x, p0y, p1x, p1y, p2x, p2y, 0u);
    return ctx.length;
}

WASM_EXPORT
UINT32 D2D1CubicBezierFlatten(
    float p0x, float p0y,
    float p1x, float p1y,
    float p2x, float p2y,
    float p3x, float p3y,
    float tolerance,
    D2D1_POINT_2F *out_pts,
    UINT32 max_pts
) {
    FlattenCtx ctx;
    ctx.pts = out_pts;
    ctx.count = 0u;
    ctx.max_pts = max_pts;
    ctx.length = 0.0f;
    ctx.tol = tolerance > 1e-4f ? tolerance : DEFAULT_TOLERANCE;
    flatten_cubic_rec(&ctx, p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y, 0u);
    return ctx.count;
}

WASM_EXPORT
float D2D1CubicBezierLength(
    float p0x, float p0y,
    float p1x, float p1y,
    float p2x, float p2y,
    float p3x, float p3y,
    float tolerance
) {
    FlattenCtx ctx;
    ctx.pts = (D2D1_POINT_2F *)0;
    ctx.count = 0u;
    ctx.max_pts = 0u;
    ctx.length = 0.0f;
    ctx.tol = tolerance > 1e-4f ? tolerance : DEFAULT_TOLERANCE;
    flatten_cubic_rec(&ctx, p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y, 0u);
    return ctx.length;
}

/* ---- Static pools ---- */

typedef struct {
    BYTE in_use;
    UINT32 ref_count;
    UINT32 factory_type;
    float dpi_x;
    float dpi_y;
} D2D1FactorySlot;

typedef struct {
    D2D1_MATRIX_3X2_F transform;
    UINT32 aa_mode;
    UINT32 text_aa_mode;
    UINT32 unit_mode;
    UINT32 primitive_blend;
    UINT64 tag1;
    UINT64 tag2;
} D2D1DrawingState;

typedef struct {
    UINT32 layer_handle;
    D2D1_RECT_F content_bounds;
    float opacity;
} D2D1ActiveLayer;

typedef struct {
    BYTE in_use;
    UINT32 ref_count;
    UINT32 factory_handle;
    UINT32 width;
    UINT32 height;
    float dpi_x;
    float dpi_y;
    BYTE drawing;
    D2D1DrawingState state;
    D2D1DrawingState state_stack[MAX_STATE_STACK];
    UINT32 state_sp;
    D2D1_RECT_F clip_stack[MAX_CLIP_STACK];
    UINT32 clip_sp;
    D2D1ActiveLayer layer_stack[MAX_LAYER_STACK];
    UINT32 layer_sp;
    D2D1_COLOR_F last_clear;
    UINT32 draw_calls;
} D2D1RenderTargetSlot;

typedef struct {
    BYTE in_use;
    UINT32 ref_count;
    UINT32 rt_handle;
    D2D1_COLOR_F color;
    float opacity;
    D2D1_MATRIX_3X2_F transform;
} D2D1BrushSlot;

typedef struct {
    BYTE in_use;
    UINT32 ref_count;
    UINT32 rt_handle;
    float width;
    float height;
    BYTE active;
} D2D1LayerSlot;

typedef struct {
    BYTE kind;
    D2D1_POINT_2F p1;
    D2D1_POINT_2F p2;
    D2D1_POINT_2F end;
} D2D1SegmentRec;

typedef struct {
    D2D1_POINT_2F start;
    UINT32 seg_offset;
    UINT32 seg_count;
    BYTE filled;
    BYTE closed;
} D2D1FigureRec;

typedef struct {
    UINT32 start;
    UINT32 count;
    BYTE filled;
    BYTE closed;
} D2D1FlatSpan;

typedef struct {
    BYTE in_use;
    UINT32 ref_count;
    UINT32 fill_mode;
    BYTE in_figure;
    BYTE closed;
    D2D1FigureRec figures[MAX_FIGURES_PER_GEOM];
    UINT32 fig_count;
    D2D1SegmentRec segments[MAX_SEGMENTS_PER_GEOM];
    UINT32 seg_count;
    D2D1_POINT_2F flat_pts[MAX_FLAT_PTS_PER_GEOM];
    D2D1FlatSpan flat_spans[MAX_FIGURES_PER_GEOM];
    UINT32 flat_pt_count;
    UINT32 flat_span_count;
} D2D1GeometrySlot;

static D2D1FactorySlot      g_factories[MAX_FACTORIES];
static D2D1RenderTargetSlot g_targets[MAX_RENDER_TARGETS];
static D2D1BrushSlot        g_brushes[MAX_BRUSHES];
static D2D1LayerSlot        g_layers[MAX_LAYERS];
static D2D1GeometrySlot     g_geometries[MAX_GEOMETRIES];
static BYTE                 g_scratch[SCRATCH_BYTES];

/* Handles are 1-based so 0 is always invalid/null. */
static D2D1FactorySlot *get_factory(UINT32 h) {
    if (h == 0u || h > MAX_FACTORIES) return (D2D1FactorySlot *)0;
    D2D1FactorySlot *s = &g_factories[h - 1u];
    return s->in_use ? s : (D2D1FactorySlot *)0;
}

static D2D1RenderTargetSlot *get_rt(UINT32 h) {
    if (h == 0u || h > MAX_RENDER_TARGETS) return (D2D1RenderTargetSlot *)0;
    D2D1RenderTargetSlot *s = &g_targets[h - 1u];
    return s->in_use ? s : (D2D1RenderTargetSlot *)0;
}

static D2D1BrushSlot *get_brush(UINT32 h) {
    if (h == 0u || h > MAX_BRUSHES) return (D2D1BrushSlot *)0;
    D2D1BrushSlot *s = &g_brushes[h - 1u];
    return s->in_use ? s : (D2D1BrushSlot *)0;
}

static D2D1LayerSlot *get_layer(UINT32 h) {
    if (h == 0u || h > MAX_LAYERS) return (D2D1LayerSlot *)0;
    D2D1LayerSlot *s = &g_layers[h - 1u];
    return s->in_use ? s : (D2D1LayerSlot *)0;
}

static D2D1GeometrySlot *get_geom(UINT32 h) {
    if (h == 0u || h > MAX_GEOMETRIES) return (D2D1GeometrySlot *)0;
    D2D1GeometrySlot *s = &g_geometries[h - 1u];
    return s->in_use ? s : (D2D1GeometrySlot *)0;
}

WASM_EXPORT
BYTE *D2D1GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT
UINT32 D2D1GetScratchSize(void) {
    return SCRATCH_BYTES;
}

WASM_EXPORT
void D2D1ResetAll(void) {
    d2d_memzero(g_factories, sizeof(g_factories));
    d2d_memzero(g_targets, sizeof(g_targets));
    d2d_memzero(g_brushes, sizeof(g_brushes));
    d2d_memzero(g_layers, sizeof(g_layers));
    d2d_memzero(g_geometries, sizeof(g_geometries));
}

WASM_EXPORT
void D2D1GetPoolStats(UINT32 *out_stats5) {
    if (!out_stats5) return;
    UINT32 nf = 0u, nt = 0u, nb = 0u, nl = 0u, ng = 0u;
    for (UINT32 i = 0; i < MAX_FACTORIES; ++i)      if (g_factories[i].in_use)  nf++;
    for (UINT32 i = 0; i < MAX_RENDER_TARGETS; ++i) if (g_targets[i].in_use)    nt++;
    for (UINT32 i = 0; i < MAX_BRUSHES; ++i)        if (g_brushes[i].in_use)    nb++;
    for (UINT32 i = 0; i < MAX_LAYERS; ++i)         if (g_layers[i].in_use)     nl++;
    for (UINT32 i = 0; i < MAX_GEOMETRIES; ++i)     if (g_geometries[i].in_use) ng++;
    out_stats5[0] = nf;
    out_stats5[1] = nt;
    out_stats5[2] = nb;
    out_stats5[3] = nl;
    out_stats5[4] = ng;
}

/* ---- Path Geometry Builder, Flattening & Hit-Testing ---- */

WASM_EXPORT
HRESULT D2D1CreatePathGeometry(UINT32 *out_handle) {
    if (!out_handle) return E_POINTER;
    for (UINT32 i = 0; i < MAX_GEOMETRIES; ++i) {
        if (!g_geometries[i].in_use) {
            D2D1GeometrySlot *g = &g_geometries[i];
            d2d_memzero(g, sizeof(*g));
            g->in_use = 1u;
            g->ref_count = 1u;
            g->fill_mode = D2D1_FILL_MODE_ALTERNATE;
            *out_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT
UINT32 D2D1PathAddRef(UINT32 handle) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return 0u;
    return ++g->ref_count;
}

WASM_EXPORT
UINT32 D2D1PathRelease(UINT32 handle) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return 0u;
    if (g->ref_count > 1u) {
        return --g->ref_count;
    }
    d2d_memzero(g, sizeof(*g));
    return 0u;
}

WASM_EXPORT
HRESULT D2D1PathSetFillMode(UINT32 handle, UINT32 fill_mode) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    if (fill_mode != D2D1_FILL_MODE_ALTERNATE && fill_mode != D2D1_FILL_MODE_WINDING) {
        return E_INVALIDARG;
    }
    g->fill_mode = fill_mode;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathBeginFigure(UINT32 handle, float sx, float sy, UINT32 figure_begin) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    if (g->closed) return D2DERR_WRONG_STATE;
    if (g->in_figure) return D2DERR_WRONG_STATE;
    if (g->fig_count >= MAX_FIGURES_PER_GEOM) return E_OUTOFMEMORY;
    D2D1FigureRec *f = &g->figures[g->fig_count];
    f->start.x = sx;
    f->start.y = sy;
    f->seg_offset = g->seg_count;
    f->seg_count = 0u;
    f->filled = (figure_begin == D2D1_FIGURE_BEGIN_FILLED) ? 1u : 0u;
    f->closed = 0u;
    g->in_figure = 1u;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathAddLine(UINT32 handle, float x, float y) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    if (g->closed || !g->in_figure) return D2DERR_WRONG_STATE;
    if (g->seg_count >= MAX_SEGMENTS_PER_GEOM) return E_OUTOFMEMORY;
    D2D1SegmentRec *s = &g->segments[g->seg_count++];
    s->kind = D2D1_SEG_LINE;
    s->end.x = x;
    s->end.y = y;
    g->figures[g->fig_count].seg_count++;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathAddQuadraticBezier(UINT32 handle, float cx, float cy, float ex, float ey) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    if (g->closed || !g->in_figure) return D2DERR_WRONG_STATE;
    if (g->seg_count >= MAX_SEGMENTS_PER_GEOM) return E_OUTOFMEMORY;
    D2D1SegmentRec *s = &g->segments[g->seg_count++];
    s->kind = D2D1_SEG_QUAD_BEZIER;
    s->p1.x = cx;
    s->p1.y = cy;
    s->end.x = ex;
    s->end.y = ey;
    g->figures[g->fig_count].seg_count++;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathAddCubicBezier(
    UINT32 handle,
    float c1x, float c1y,
    float c2x, float c2y,
    float ex, float ey
) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    if (g->closed || !g->in_figure) return D2DERR_WRONG_STATE;
    if (g->seg_count >= MAX_SEGMENTS_PER_GEOM) return E_OUTOFMEMORY;
    D2D1SegmentRec *s = &g->segments[g->seg_count++];
    s->kind = D2D1_SEG_CUBIC_BEZIER;
    s->p1.x = c1x;
    s->p1.y = c1y;
    s->p2.x = c2x;
    s->p2.y = c2y;
    s->end.x = ex;
    s->end.y = ey;
    g->figures[g->fig_count].seg_count++;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathEndFigure(UINT32 handle, UINT32 figure_end) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    if (g->closed || !g->in_figure) return D2DERR_WRONG_STATE;
    g->figures[g->fig_count].closed = (figure_end == D2D1_FIGURE_END_CLOSED) ? 1u : 0u;
    g->fig_count++;
    g->in_figure = 0u;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathClose(UINT32 handle) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    if (g->in_figure) {
        g->figures[g->fig_count].closed = 0u;
        g->fig_count++;
        g->in_figure = 0u;
    }
    g->closed = 1u;
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1PathGetFigureCount(UINT32 handle) {
    D2D1GeometrySlot *g = get_geom(handle);
    return g ? g->fig_count : 0u;
}

WASM_EXPORT
UINT32 D2D1PathGetSegmentCount(UINT32 handle) {
    D2D1GeometrySlot *g = get_geom(handle);
    return g ? g->seg_count : 0u;
}

static HRESULT geom_flatten_internal(
    D2D1GeometrySlot *g,
    const D2D1_MATRIX_3X2_F *world,
    float tolerance
) {
    float tol = tolerance > 1e-4f ? tolerance : DEFAULT_TOLERANCE;
    g->flat_pt_count = 0u;
    g->flat_span_count = 0u;
    for (UINT32 fi = 0; fi < g->fig_count; ++fi) {
        const D2D1FigureRec *fig = &g->figures[fi];
        D2D1FlatSpan *span = &g->flat_spans[g->flat_span_count++];
        span->start = g->flat_pt_count;
        span->filled = fig->filled;
        span->closed = fig->closed;

        float cx, cy;
        d2d_transform_pt(world, fig->start.x, fig->start.y, &cx, &cy);
        if (g->flat_pt_count < MAX_FLAT_PTS_PER_GEOM) {
            g->flat_pts[g->flat_pt_count].x = cx;
            g->flat_pts[g->flat_pt_count].y = cy;
            g->flat_pt_count++;
        }

        for (UINT32 si = 0; si < fig->seg_count; ++si) {
            const D2D1SegmentRec *seg = &g->segments[fig->seg_offset + si];
            if (seg->kind == D2D1_SEG_LINE) {
                float ex, ey;
                d2d_transform_pt(world, seg->end.x, seg->end.y, &ex, &ey);
                if (g->flat_pt_count < MAX_FLAT_PTS_PER_GEOM) {
                    g->flat_pts[g->flat_pt_count].x = ex;
                    g->flat_pts[g->flat_pt_count].y = ey;
                    g->flat_pt_count++;
                }
                cx = ex;
                cy = ey;
            } else if (seg->kind == D2D1_SEG_QUAD_BEZIER) {
                float p1x, p1y, ex, ey;
                d2d_transform_pt(world, seg->p1.x, seg->p1.y, &p1x, &p1y);
                d2d_transform_pt(world, seg->end.x, seg->end.y, &ex, &ey);
                FlattenCtx ctx;
                ctx.pts = &g->flat_pts[g->flat_pt_count];
                ctx.count = 0u;
                ctx.max_pts = MAX_FLAT_PTS_PER_GEOM - g->flat_pt_count;
                ctx.length = 0.0f;
                ctx.tol = tol;
                flatten_quad_rec(&ctx, cx, cy, p1x, p1y, ex, ey, 0u);
                UINT32 added = ctx.count <= ctx.max_pts ? ctx.count : ctx.max_pts;
                g->flat_pt_count += added;
                cx = ex;
                cy = ey;
            } else {
                float p1x, p1y, p2x, p2y, ex, ey;
                d2d_transform_pt(world, seg->p1.x, seg->p1.y, &p1x, &p1y);
                d2d_transform_pt(world, seg->p2.x, seg->p2.y, &p2x, &p2y);
                d2d_transform_pt(world, seg->end.x, seg->end.y, &ex, &ey);
                FlattenCtx ctx;
                ctx.pts = &g->flat_pts[g->flat_pt_count];
                ctx.count = 0u;
                ctx.max_pts = MAX_FLAT_PTS_PER_GEOM - g->flat_pt_count;
                ctx.length = 0.0f;
                ctx.tol = tol;
                flatten_cubic_rec(&ctx, cx, cy, p1x, p1y, p2x, p2y, ex, ey, 0u);
                UINT32 added = ctx.count <= ctx.max_pts ? ctx.count : ctx.max_pts;
                g->flat_pt_count += added;
                cx = ex;
                cy = ey;
            }
        }
        span->count = g->flat_pt_count - span->start;
    }
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathFlatten(
    UINT32 handle,
    const D2D1_MATRIX_3X2_F *world,
    float tolerance,
    D2D1_POINT_2F *out_pts,
    UINT32 max_pts,
    UINT32 *out_count
) {
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    geom_flatten_internal(g, world, tolerance);
    UINT32 n = g->flat_pt_count;
    if (out_pts && max_pts > 0u) {
        UINT32 copy_n = n < max_pts ? n : max_pts;
        for (UINT32 i = 0; i < copy_n; ++i) {
            out_pts[i].x = g->flat_pts[i].x;
            out_pts[i].y = g->flat_pts[i].y;
        }
    }
    if (out_count) *out_count = n;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathGetBounds(
    UINT32 handle,
    const D2D1_MATRIX_3X2_F *world,
    float tolerance,
    D2D1_RECT_F *out_rect
) {
    if (!out_rect) return E_POINTER;
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    geom_flatten_internal(g, world, tolerance);
    if (g->flat_pt_count == 0u) {
        out_rect->left = 0.0f;
        out_rect->top = 0.0f;
        out_rect->right = 0.0f;
        out_rect->bottom = 0.0f;
        return S_OK;
    }
    float minx = g->flat_pts[0].x, maxx = minx;
    float miny = g->flat_pts[0].y, maxy = miny;
    for (UINT32 i = 1u; i < g->flat_pt_count; ++i) {
        minx = d2d_fmin(minx, g->flat_pts[i].x);
        maxx = d2d_fmax(maxx, g->flat_pts[i].x);
        miny = d2d_fmin(miny, g->flat_pts[i].y);
        maxy = d2d_fmax(maxy, g->flat_pts[i].y);
    }
    out_rect->left   = minx;
    out_rect->top    = miny;
    out_rect->right  = maxx;
    out_rect->bottom = maxy;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathComputeLength(
    UINT32 handle,
    const D2D1_MATRIX_3X2_F *world,
    float tolerance,
    float *out_length
) {
    if (!out_length) return E_POINTER;
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    geom_flatten_internal(g, world, tolerance);
    float total = 0.0f;
    for (UINT32 si = 0; si < g->flat_span_count; ++si) {
        const D2D1FlatSpan *sp = &g->flat_spans[si];
        if (sp->count < 2u) continue;
        for (UINT32 i = 0; i + 1u < sp->count; ++i) {
            D2D1_POINT_2F a = g->flat_pts[sp->start + i];
            D2D1_POINT_2F b = g->flat_pts[sp->start + i + 1u];
            total += d2d_hypot(b.x - a.x, b.y - a.y);
        }
        if (sp->closed) {
            D2D1_POINT_2F a = g->flat_pts[sp->start + sp->count - 1u];
            D2D1_POINT_2F b = g->flat_pts[sp->start];
            total += d2d_hypot(b.x - a.x, b.y - a.y);
        }
    }
    *out_length = total;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathComputeArea(
    UINT32 handle,
    const D2D1_MATRIX_3X2_F *world,
    float tolerance,
    float *out_area
) {
    if (!out_area) return E_POINTER;
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    geom_flatten_internal(g, world, tolerance);
    float area2 = 0.0f;
    for (UINT32 si = 0; si < g->flat_span_count; ++si) {
        const D2D1FlatSpan *sp = &g->flat_spans[si];
        if (!sp->filled || sp->count < 3u) continue;
        float span_area2 = 0.0f;
        for (UINT32 i = 0; i < sp->count; ++i) {
            UINT32 j = (i + 1u) % sp->count;
            D2D1_POINT_2F a = g->flat_pts[sp->start + i];
            D2D1_POINT_2F b = g->flat_pts[sp->start + j];
            span_area2 += (a.x * b.y - b.x * a.y);
        }
        area2 += span_area2;
    }
    *out_area = d2d_fabs(area2) * 0.5f;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathFillContainsPoint(
    UINT32 handle,
    float px,
    float py,
    const D2D1_MATRIX_3X2_F *world,
    float tolerance,
    INT32 *out_contains
) {
    if (!out_contains) return E_POINTER;
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    geom_flatten_internal(g, world, tolerance);

    INT32 winding = 0;
    INT32 crossings = 0;
    for (UINT32 si = 0; si < g->flat_span_count; ++si) {
        const D2D1FlatSpan *sp = &g->flat_spans[si];
        if (!sp->filled || sp->count < 3u) continue;
        for (UINT32 i = 0; i < sp->count; ++i) {
            UINT32 j = (i + 1u) % sp->count;
            D2D1_POINT_2F a = g->flat_pts[sp->start + i];
            D2D1_POINT_2F b = g->flat_pts[sp->start + j];
            if (a.y <= py) {
                if (b.y > py) {
                    float is_left = (b.x - a.x) * (py - a.y) - (px - a.x) * (b.y - a.y);
                    if (is_left > 0.0f) {
                        winding++;
                        crossings++;
                    }
                }
            } else {
                if (b.y <= py) {
                    float is_left = (b.x - a.x) * (py - a.y) - (px - a.x) * (b.y - a.y);
                    if (is_left < 0.0f) {
                        winding--;
                        crossings++;
                    }
                }
            }
        }
    }
    if (g->fill_mode == D2D1_FILL_MODE_WINDING) {
        *out_contains = (winding != 0) ? 1 : 0;
    } else {
        *out_contains = ((crossings & 1) != 0) ? 1 : 0;
    }
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1PathStrokeContainsPoint(
    UINT32 handle,
    float px,
    float py,
    float stroke_width,
    const D2D1_MATRIX_3X2_F *world,
    float tolerance,
    INT32 *out_contains
) {
    if (!out_contains) return E_POINTER;
    D2D1GeometrySlot *g = get_geom(handle);
    if (!g) return E_HANDLE;
    geom_flatten_internal(g, world, tolerance);
    float half_w = d2d_fmax(stroke_width, 0.0f) * 0.5f;
    for (UINT32 si = 0; si < g->flat_span_count; ++si) {
        const D2D1FlatSpan *sp = &g->flat_spans[si];
        if (sp->count < 2u) continue;
        for (UINT32 i = 0; i + 1u < sp->count; ++i) {
            D2D1_POINT_2F a = g->flat_pts[sp->start + i];
            D2D1_POINT_2F b = g->flat_pts[sp->start + i + 1u];
            if (d2d_point_seg_dist(px, py, a.x, a.y, b.x, b.y) <= half_w) {
                *out_contains = 1;
                return S_OK;
            }
        }
        if (sp->closed) {
            D2D1_POINT_2F a = g->flat_pts[sp->start + sp->count - 1u];
            D2D1_POINT_2F b = g->flat_pts[sp->start];
            if (d2d_point_seg_dist(px, py, a.x, a.y, b.x, b.y) <= half_w) {
                *out_contains = 1;
                return S_OK;
            }
        }
    }
    *out_contains = 0;
    return S_OK;
}

/* ---- Factory lifecycle ---- */

WASM_EXPORT
HRESULT D2D1CreateFactory(UINT32 factory_type, UINT32 *out_handle) {
    if (!out_handle) return E_POINTER;
    if (factory_type != D2D1_FACTORY_TYPE_SINGLE_THREADED &&
        factory_type != D2D1_FACTORY_TYPE_MULTI_THREADED) {
        return E_INVALIDARG;
    }
    for (UINT32 i = 0; i < MAX_FACTORIES; ++i) {
        if (!g_factories[i].in_use) {
            D2D1FactorySlot *f = &g_factories[i];
            f->in_use = 1u;
            f->ref_count = 1u;
            f->factory_type = factory_type;
            f->dpi_x = 96.0f;
            f->dpi_y = 96.0f;
            *out_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT
UINT32 D2D1FactoryAddRef(UINT32 handle) {
    D2D1FactorySlot *f = get_factory(handle);
    if (!f) return 0u;
    return ++f->ref_count;
}

WASM_EXPORT
UINT32 D2D1FactoryRelease(UINT32 handle) {
    D2D1FactorySlot *f = get_factory(handle);
    if (!f) return 0u;
    if (f->ref_count > 1u) return --f->ref_count;
    d2d_memzero(f, sizeof(*f));
    return 0u;
}

WASM_EXPORT
HRESULT D2D1FactoryGetDesktopDpi(UINT32 handle, float *out_dpi_x, float *out_dpi_y) {
    D2D1FactorySlot *f = get_factory(handle);
    if (!f) return E_HANDLE;
    if (!out_dpi_x || !out_dpi_y) return E_POINTER;
    *out_dpi_x = f->dpi_x;
    *out_dpi_y = f->dpi_y;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1FactorySetDesktopDpi(UINT32 handle, float dpi_x, float dpi_y) {
    D2D1FactorySlot *f = get_factory(handle);
    if (!f) return E_HANDLE;
    if (dpi_x <= 0.0f || dpi_y <= 0.0f) return E_INVALIDARG;
    f->dpi_x = dpi_x;
    f->dpi_y = dpi_y;
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1FactoryGetType(UINT32 handle) {
    D2D1FactorySlot *f = get_factory(handle);
    return f ? f->factory_type : 0xFFFFFFFFu;
}

/* ---- RenderTarget lifecycle & state stack ---- */

WASM_EXPORT
HRESULT D2D1CreateRenderTarget(
    UINT32 factory_handle,
    UINT32 width,
    UINT32 height,
    float dpi_x,
    float dpi_y,
    UINT32 *out_handle
) {
    if (!out_handle) return E_POINTER;
    D2D1FactorySlot *f = get_factory(factory_handle);
    if (!f) return E_HANDLE;
    if (width == 0u || height == 0u) return E_INVALIDARG;
    for (UINT32 i = 0; i < MAX_RENDER_TARGETS; ++i) {
        if (!g_targets[i].in_use) {
            D2D1RenderTargetSlot *rt = &g_targets[i];
            d2d_memzero(rt, sizeof(*rt));
            rt->in_use = 1u;
            rt->ref_count = 1u;
            rt->factory_handle = factory_handle;
            rt->width = width;
            rt->height = height;
            rt->dpi_x = dpi_x > 0.0f ? dpi_x : f->dpi_x;
            rt->dpi_y = dpi_y > 0.0f ? dpi_y : f->dpi_y;
            D2D1MatrixIdentity(&rt->state.transform);
            rt->state.aa_mode = D2D1_ANTIALIAS_MODE_PER_PRIMITIVE;
            rt->state.text_aa_mode = D2D1_TEXT_ANTIALIAS_MODE_DEFAULT;
            rt->state.unit_mode = D2D1_UNIT_MODE_DIPS;
            rt->state.primitive_blend = D2D1_PRIMITIVE_BLEND_SOURCE_OVER;
            *out_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT
UINT32 D2D1RenderTargetAddRef(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return 0u;
    return ++rt->ref_count;
}

WASM_EXPORT
UINT32 D2D1RenderTargetRelease(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return 0u;
    if (rt->ref_count > 1u) return --rt->ref_count;
    d2d_memzero(rt, sizeof(*rt));
    return 0u;
}

WASM_EXPORT
HRESULT D2D1RenderTargetGetPixelSize(UINT32 rt_h, UINT32 *out_w, UINT32 *out_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!out_w || !out_h) return E_POINTER;
    *out_w = rt->width;
    *out_h = rt->height;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetGetSize(UINT32 rt_h, float *out_w, float *out_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!out_w || !out_h) return E_POINTER;
    *out_w = (float)rt->width * 96.0f / rt->dpi_x;
    *out_h = (float)rt->height * 96.0f / rt->dpi_y;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetSetDpi(UINT32 rt_h, float dpi_x, float dpi_y) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (dpi_x <= 0.0f || dpi_y <= 0.0f) return E_INVALIDARG;
    rt->dpi_x = dpi_x;
    rt->dpi_y = dpi_y;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetGetDpi(UINT32 rt_h, float *out_dpi_x, float *out_dpi_y) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!out_dpi_x || !out_dpi_y) return E_POINTER;
    *out_dpi_x = rt->dpi_x;
    *out_dpi_y = rt->dpi_y;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetBeginDraw(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (rt->drawing) return D2DERR_WRONG_STATE;
    rt->drawing = 1u;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetEndDraw(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!rt->drawing) return D2DERR_WRONG_STATE;
    HRESULT status = S_OK;
    if (rt->clip_sp != 0u || rt->layer_sp != 0u) {
        status = D2DERR_PUSH_POP_UNBALANCED;
    }
    while (rt->layer_sp > 0u) {
        rt->layer_sp--;
        D2D1LayerSlot *ls = get_layer(rt->layer_stack[rt->layer_sp].layer_handle);
        if (ls) ls->active = 0u;
    }
    rt->clip_sp = 0u;
    rt->drawing = 0u;
    return status;
}

WASM_EXPORT
INT32 D2D1RenderTargetIsDrawing(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    return (rt && rt->drawing) ? 1 : 0;
}

WASM_EXPORT
HRESULT D2D1RenderTargetClear(UINT32 rt_h, const D2D1_COLOR_F *color) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!rt->drawing) return D2DERR_WRONG_STATE;
    if (color) {
        d2d_copy_color(&rt->last_clear, color);
    } else {
        rt->last_clear.r = 0.0f;
        rt->last_clear.g = 0.0f;
        rt->last_clear.b = 0.0f;
        rt->last_clear.a = 0.0f;
    }
    rt->draw_calls++;
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1RenderTargetGetDrawCallCount(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    return rt ? rt->draw_calls : 0u;
}

WASM_EXPORT
HRESULT D2D1RenderTargetSetTransform(UINT32 rt_h, const D2D1_MATRIX_3X2_F *m) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!m) return E_POINTER;
    d2d_copy_matrix(&rt->state.transform, m);
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetGetTransform(UINT32 rt_h, D2D1_MATRIX_3X2_F *out_m) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!out_m) return E_POINTER;
    d2d_copy_matrix(out_m, &rt->state.transform);
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetSetAntialiasMode(UINT32 rt_h, UINT32 mode) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (mode > D2D1_ANTIALIAS_MODE_ALIASED) return E_INVALIDARG;
    rt->state.aa_mode = mode;
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1RenderTargetGetAntialiasMode(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    return rt ? rt->state.aa_mode : 0u;
}

WASM_EXPORT
HRESULT D2D1RenderTargetSetTextAntialiasMode(UINT32 rt_h, UINT32 mode) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (mode > D2D1_TEXT_ANTIALIAS_MODE_ALIASED) return E_INVALIDARG;
    rt->state.text_aa_mode = mode;
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1RenderTargetGetTextAntialiasMode(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    return rt ? rt->state.text_aa_mode : 0u;
}

WASM_EXPORT
HRESULT D2D1RenderTargetSetUnitMode(UINT32 rt_h, UINT32 mode) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (mode > D2D1_UNIT_MODE_PIXELS) return E_INVALIDARG;
    rt->state.unit_mode = mode;
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1RenderTargetGetUnitMode(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    return rt ? rt->state.unit_mode : 0u;
}

WASM_EXPORT
HRESULT D2D1RenderTargetSetPrimitiveBlend(UINT32 rt_h, UINT32 mode) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (mode > D2D1_PRIMITIVE_BLEND_MAX) return E_INVALIDARG;
    rt->state.primitive_blend = mode;
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1RenderTargetGetPrimitiveBlend(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    return rt ? rt->state.primitive_blend : 0u;
}

WASM_EXPORT
HRESULT D2D1RenderTargetSetTags(UINT32 rt_h, UINT64 tag1, UINT64 tag2) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    rt->state.tag1 = tag1;
    rt->state.tag2 = tag2;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetGetTags(UINT32 rt_h, UINT64 *out_tag1, UINT64 *out_tag2) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (out_tag1) *out_tag1 = rt->state.tag1;
    if (out_tag2) *out_tag2 = rt->state.tag2;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetSaveState(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (rt->state_sp >= MAX_STATE_STACK) return E_OUTOFMEMORY;
    D2D1DrawingState *dst = &rt->state_stack[rt->state_sp++];
    d2d_copy_matrix(&dst->transform, &rt->state.transform);
    dst->aa_mode = rt->state.aa_mode;
    dst->text_aa_mode = rt->state.text_aa_mode;
    dst->unit_mode = rt->state.unit_mode;
    dst->primitive_blend = rt->state.primitive_blend;
    dst->tag1 = rt->state.tag1;
    dst->tag2 = rt->state.tag2;
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetRestoreState(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (rt->state_sp == 0u) return D2DERR_POP_CALL_DID_NOT_MATCH_PUSH;
    D2D1DrawingState *src = &rt->state_stack[--rt->state_sp];
    d2d_copy_matrix(&rt->state.transform, &src->transform);
    rt->state.aa_mode = src->aa_mode;
    rt->state.text_aa_mode = src->text_aa_mode;
    rt->state.unit_mode = src->unit_mode;
    rt->state.primitive_blend = src->primitive_blend;
    rt->state.tag1 = src->tag1;
    rt->state.tag2 = src->tag2;
    return S_OK;
}

static void rt_full_rect(const D2D1RenderTargetSlot *rt, D2D1_RECT_F *out) {
    out->left = 0.0f;
    out->top = 0.0f;
    out->right = (float)rt->width * 96.0f / rt->dpi_x;
    out->bottom = (float)rt->height * 96.0f / rt->dpi_y;
}

WASM_EXPORT
HRESULT D2D1RenderTargetGetEffectiveClip(UINT32 rt_h, D2D1_RECT_F *out_rect) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!out_rect) return E_POINTER;
    D2D1_RECT_F full;
    rt_full_rect(rt, &full);
    if (rt->clip_sp == 0u) {
        d2d_copy_rect(out_rect, &full);
        return S_OK;
    }
    D2D1RectIntersect(&rt->clip_stack[rt->clip_sp - 1u], &full, out_rect);
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetPushAxisAlignedClip(UINT32 rt_h, const D2D1_RECT_F *rect) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (!rect) return E_POINTER;
    if (rt->clip_sp >= MAX_CLIP_STACK) return E_OUTOFMEMORY;
    D2D1_RECT_F xformed;
    D2D1MatrixTransformRect(&rt->state.transform, rect, &xformed);
    D2D1_RECT_F cur;
    D2D1RenderTargetGetEffectiveClip(rt_h, &cur);
    D2D1_RECT_F next;
    D2D1RectIntersect(&cur, &xformed, &next);
    d2d_copy_rect(&rt->clip_stack[rt->clip_sp++], &next);
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetPopAxisAlignedClip(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (rt->clip_sp == 0u) return D2DERR_POP_CALL_DID_NOT_MATCH_PUSH;
    rt->clip_sp--;
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1RenderTargetGetClipStackDepth(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    return rt ? rt->clip_sp : 0u;
}

/* ---- SolidColorBrush lifecycle ---- */

WASM_EXPORT
HRESULT D2D1CreateSolidColorBrush(
    UINT32 rt_h,
    const D2D1_COLOR_F *color,
    float opacity,
    const D2D1_MATRIX_3X2_F *transform_opt,
    UINT32 *out_handle
) {
    if (!out_handle || !color) return E_POINTER;
    if (!get_rt(rt_h)) return E_HANDLE;
    for (UINT32 i = 0; i < MAX_BRUSHES; ++i) {
        if (!g_brushes[i].in_use) {
            D2D1BrushSlot *b = &g_brushes[i];
            d2d_memzero(b, sizeof(*b));
            b->in_use = 1u;
            b->ref_count = 1u;
            b->rt_handle = rt_h;
            d2d_copy_color(&b->color, color);
            b->opacity = d2d_clamp(opacity, 0.0f, 1.0f);
            if (transform_opt) {
                d2d_copy_matrix(&b->transform, transform_opt);
            } else {
                D2D1MatrixIdentity(&b->transform);
            }
            *out_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT
UINT32 D2D1BrushAddRef(UINT32 brush_h) {
    D2D1BrushSlot *b = get_brush(brush_h);
    if (!b) return 0u;
    return ++b->ref_count;
}

WASM_EXPORT
UINT32 D2D1BrushRelease(UINT32 brush_h) {
    D2D1BrushSlot *b = get_brush(brush_h);
    if (!b) return 0u;
    if (b->ref_count > 1u) return --b->ref_count;
    d2d_memzero(b, sizeof(*b));
    return 0u;
}

WASM_EXPORT
HRESULT D2D1SolidBrushSetColor(UINT32 brush_h, const D2D1_COLOR_F *color) {
    D2D1BrushSlot *b = get_brush(brush_h);
    if (!b) return E_HANDLE;
    if (!color) return E_POINTER;
    d2d_copy_color(&b->color, color);
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1SolidBrushGetColor(UINT32 brush_h, D2D1_COLOR_F *out_color) {
    D2D1BrushSlot *b = get_brush(brush_h);
    if (!b) return E_HANDLE;
    if (!out_color) return E_POINTER;
    d2d_copy_color(out_color, &b->color);
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1BrushSetOpacity(UINT32 brush_h, float opacity) {
    D2D1BrushSlot *b = get_brush(brush_h);
    if (!b) return E_HANDLE;
    b->opacity = d2d_clamp(opacity, 0.0f, 1.0f);
    return S_OK;
}

WASM_EXPORT
float D2D1BrushGetOpacity(UINT32 brush_h) {
    D2D1BrushSlot *b = get_brush(brush_h);
    return b ? b->opacity : 0.0f;
}

WASM_EXPORT
HRESULT D2D1BrushSetTransform(UINT32 brush_h, const D2D1_MATRIX_3X2_F *m) {
    D2D1BrushSlot *b = get_brush(brush_h);
    if (!b) return E_HANDLE;
    if (!m) return E_POINTER;
    d2d_copy_matrix(&b->transform, m);
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1BrushGetTransform(UINT32 brush_h, D2D1_MATRIX_3X2_F *out_m) {
    D2D1BrushSlot *b = get_brush(brush_h);
    if (!b) return E_HANDLE;
    if (!out_m) return E_POINTER;
    d2d_copy_matrix(out_m, &b->transform);
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1BrushGetEffectiveColor(UINT32 brush_h, D2D1_COLOR_F *out_color) {
    D2D1BrushSlot *b = get_brush(brush_h);
    if (!b) return E_HANDLE;
    if (!out_color) return E_POINTER;
    out_color->r = b->color.r;
    out_color->g = b->color.g;
    out_color->b = b->color.b;
    out_color->a = d2d_clamp(b->color.a * b->opacity, 0.0f, 1.0f);
    return S_OK;
}

/* ---- Layer lifecycle & push/pop ---- */

WASM_EXPORT
HRESULT D2D1CreateLayer(UINT32 rt_h, float width, float height, UINT32 *out_handle) {
    if (!out_handle) return E_POINTER;
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    for (UINT32 i = 0; i < MAX_LAYERS; ++i) {
        if (!g_layers[i].in_use) {
            D2D1LayerSlot *l = &g_layers[i];
            d2d_memzero(l, sizeof(*l));
            l->in_use = 1u;
            l->ref_count = 1u;
            l->rt_handle = rt_h;
            l->width = width > 0.0f ? width : (float)rt->width * 96.0f / rt->dpi_x;
            l->height = height > 0.0f ? height : (float)rt->height * 96.0f / rt->dpi_y;
            *out_handle = i + 1u;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT
UINT32 D2D1LayerAddRef(UINT32 layer_h) {
    D2D1LayerSlot *l = get_layer(layer_h);
    if (!l) return 0u;
    return ++l->ref_count;
}

WASM_EXPORT
UINT32 D2D1LayerRelease(UINT32 layer_h) {
    D2D1LayerSlot *l = get_layer(layer_h);
    if (!l) return 0u;
    if (l->active) return l->ref_count;
    if (l->ref_count > 1u) return --l->ref_count;
    d2d_memzero(l, sizeof(*l));
    return 0u;
}

WASM_EXPORT
HRESULT D2D1LayerGetSize(UINT32 layer_h, float *out_w, float *out_h) {
    D2D1LayerSlot *l = get_layer(layer_h);
    if (!l) return E_HANDLE;
    if (!out_w || !out_h) return E_POINTER;
    *out_w = l->width;
    *out_h = l->height;
    return S_OK;
}

WASM_EXPORT
INT32 D2D1LayerIsActive(UINT32 layer_h) {
    D2D1LayerSlot *l = get_layer(layer_h);
    return (l && l->active) ? 1 : 0;
}

WASM_EXPORT
HRESULT D2D1RenderTargetPushLayer(
    UINT32 rt_h,
    const D2D1_RECT_F *content_bounds,
    float opacity,
    UINT32 layer_h
) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (rt->layer_sp >= MAX_LAYER_STACK) return E_OUTOFMEMORY;
    D2D1LayerSlot *l = (D2D1LayerSlot *)0;
    if (layer_h != 0u) {
        l = get_layer(layer_h);
        if (!l) return E_HANDLE;
        if (l->rt_handle != rt_h) return D2DERR_WRONG_RESOURCE_DOMAIN;
        if (l->active) return D2DERR_LAYER_ALREADY_IN_USE;
        l->active = 1u;
    }
    D2D1ActiveLayer *al = &rt->layer_stack[rt->layer_sp++];
    al->layer_handle = layer_h;
    al->opacity = d2d_clamp(opacity, 0.0f, 1.0f);
    if (content_bounds) {
        d2d_copy_rect(&al->content_bounds, content_bounds);
    } else {
        rt_full_rect(rt, &al->content_bounds);
    }
    return S_OK;
}

WASM_EXPORT
HRESULT D2D1RenderTargetPopLayer(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    if (!rt) return E_HANDLE;
    if (rt->layer_sp == 0u) return D2DERR_POP_CALL_DID_NOT_MATCH_PUSH;
    rt->layer_sp--;
    UINT32 lh = rt->layer_stack[rt->layer_sp].layer_handle;
    if (lh != 0u) {
        D2D1LayerSlot *l = get_layer(lh);
        if (l) l->active = 0u;
    }
    return S_OK;
}

WASM_EXPORT
UINT32 D2D1RenderTargetGetLayerStackDepth(UINT32 rt_h) {
    D2D1RenderTargetSlot *rt = get_rt(rt_h);
    return rt ? rt->layer_sp : 0u;
}
