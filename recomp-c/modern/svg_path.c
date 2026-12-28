/*
 * W3C SVG 1.1/2 path 'd' parser, F.6 endpoint-to-center elliptical arc to
 * cubic Bezier converter, 2D affine transform parser/stack, de Casteljau
 * Bezier flattener, polyline length, and exact analytical bounding box
 * calculator, ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - W3C SVG 1.1 (Second Edition) Section 8.3 (Paths) and Appendix F.6
 *     (Elliptical arc implementation notes).
 *   - W3C SVG 2 Section 9 (Paths) and CSS Transforms Module Level 1
 *     (2D affine transform syntax and matrix composition).
 *   - Paul de Casteljau subdivision algorithm for quadratic/cubic Bezier
 *     flattening with chord-deviation tolerance.
 *   - Self-contained IEEE-754 double-precision math routines: sqrt, sin,
 *     cos, tan, atan, atan2, acos, floor, ceil, fmod (zero libm imports).
 *
 * Notes on standalone behavior:
 *   - Static buffers only (zero malloc, zero libc calls, zero imports).
 *   - All 8-bit character/byte ABI parameters use uint8_t to avoid wasm32
 *     signed char sign-extension bugs when called from JS.
 *   - Explicit non-recursive subdivision stack keeps wasm32 stack usage well
 *     under the 64 KiB limit.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Version and limits ---- */

#define SVG_VERSION          0x00010000u
#define SVG_INPUT_CAP        65536u
#define SVG_MAX_CMDS         4096u
#define SVG_MAX_PTS          16384u
#define SVG_MAX_SUBPATHS     1024u
#define SVG_MAX_XFORM_STACK  64u
#define SVG_MAX_FLAT_STACK   64u
#define SVG_MAX_FLAT_DEPTH   12u

/* ---- Normalized command opcodes (ASCII uppercase) ---- */

#define SVG_CMD_M            77u /* x, y */
#define SVG_CMD_L            76u /* x, y */
#define SVG_CMD_C            67u /* x1, y1, x2, y2, x, y */
#define SVG_CMD_Q            81u /* x1, y1, x, y */
#define SVG_CMD_Z            90u /* (no args) */

/* ---- Status codes ---- */

#define SVG_OK                0
#define SVG_ERR_INVALID     (-1)
#define SVG_ERR_OVERFLOW    (-2)
#define SVG_ERR_EMPTY       (-3)
#define SVG_ERR_SINGULAR    (-4)
#define SVG_ERR_UNDERFLOW   (-5)

/* ---- Math constants ---- */

#define SVG_PI               3.14159265358979323846
#define SVG_HALF_PI          1.57079632679489661923
#define SVG_QUARTER_PI       0.78539816339744830962
#define SVG_TWO_PI           6.28318530717958647692
#define SVG_SQRT3            1.73205080756887729353
#define SVG_TAN_PI_12        0.26794919243112270647
#define SVG_PI_6             0.52359877559829887308
#define SVG_PI2_HI           1.57079632673412561417
#define SVG_PI2_LO           6.07710050650619224932e-11
#define SVG_EPS              1e-12

/* ---- Structures ---- */

typedef struct {
    uint32_t op;
    uint32_t pad;
    double   a[6];
} svg_cmd_t;

typedef struct {
    double x;
    double y;
} svg_pt_t;

typedef struct {
    uint32_t start;
    uint32_t count;
    uint8_t  closed;
    uint8_t  pad[3];
} svg_subpath_t;

/* 2D affine matrix: [a c e; b d f; 0 0 1] */
typedef struct {
    double a, b, c, d, e, f;
} svg_mat_t;

typedef struct {
    double min_x;
    double min_y;
    double max_x;
    double max_y;
    uint8_t valid;
    uint8_t pad[7];
} svg_bbox_t;

/* ---- Static buffers (keep wasm32 stack tiny) ---- */

static uint8_t       g_input[SVG_INPUT_CAP];
static svg_cmd_t     g_cmds[SVG_MAX_CMDS];
static uint32_t      g_cmd_count;

static svg_pt_t      g_pts[SVG_MAX_PTS];
static uint32_t      g_pt_count;

static svg_subpath_t g_subpaths[SVG_MAX_SUBPATHS];
static uint32_t      g_subpath_count;

static svg_mat_t     g_xform_stack[SVG_MAX_XFORM_STACK];
static uint32_t      g_xform_top; /* index of current active matrix */

static svg_bbox_t    g_bbox;
static double        g_last_length;
static int32_t       g_last_err;

/* Iterative de Casteljau subdivision stack */
typedef struct {
    double   p[8]; /* cubic: 4 pts (8 doubles), quad: 3 pts (6 doubles) */
    uint32_t depth;
} svg_flat_item_t;

static svg_flat_item_t g_flat_stack[SVG_MAX_FLAT_STACK];

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void svg_memzero_u8(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        ((volatile uint8_t *)dst)[i] = 0u;
    }
}

/* ---- Freestanding IEEE-754 double math ---- */

typedef union {
    double   d;
    uint64_t u;
} svg_f64_bits_t;

INTERNAL double svg_make_nan(void) {
    svg_f64_bits_t b;
    b.u = 0x7ff8000000000000ULL;
    return b.d;
}

INTERNAL double svg_make_inf(int neg) {
    svg_f64_bits_t b;
    b.u = neg ? 0xfff0000000000000ULL : 0x7ff0000000000000ULL;
    return b.d;
}

INTERNAL int svg_is_nan(double x) {
    svg_f64_bits_t b;
    b.d = x;
    return ((b.u & 0x7ff0000000000000ULL) == 0x7ff0000000000000ULL) &&
           ((b.u & 0x000fffffffffffffULL) != 0ULL);
}

INTERNAL int svg_is_inf(double x) {
    svg_f64_bits_t b;
    b.d = x;
    return ((b.u & 0x7fffffffffffffffULL) == 0x7ff0000000000000ULL);
}

INTERNAL int svg_is_finite(double x) {
    svg_f64_bits_t b;
    b.d = x;
    return (b.u & 0x7ff0000000000000ULL) != 0x7ff0000000000000ULL;
}

INTERNAL int svg_signbit(double x) {
    svg_f64_bits_t b;
    b.d = x;
    return (int)(b.u >> 63);
}

INTERNAL double svg_fabs(double x) {
    svg_f64_bits_t b;
    b.d = x;
    b.u &= 0x7fffffffffffffffULL;
    return b.d;
}

INTERNAL double svg_fmin(double a, double b) {
    return (a < b) ? a : b;
}

INTERNAL double svg_fmax(double a, double b) {
    return (a > b) ? a : b;
}

INTERNAL double svg_clamp(double x, double lo, double hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

INTERNAL double svg_trunc(double x) {
    svg_f64_bits_t b;
    int exp;
    uint64_t frac_mask;
    if (!svg_is_finite(x)) return x;
    b.d = x;
    exp = (int)((b.u >> 52) & 0x7ffu) - 1023;
    if (exp < 0) {
        b.u &= 0x8000000000000000ULL;
        return b.d;
    }
    if (exp >= 52) {
        return x;
    }
    frac_mask = (1ULL << (52 - exp)) - 1ULL;
    b.u &= ~frac_mask;
    return b.d;
}

INTERNAL double svg_floor(double x) {
    double t = svg_trunc(x);
    if (x < 0.0 && t != x && svg_is_finite(x)) {
        return t - 1.0;
    }
    return t;
}

INTERNAL double svg_ceil(double x) {
    double t = svg_trunc(x);
    if (x > 0.0 && t != x && svg_is_finite(x)) {
        return t + 1.0;
    }
    return t;
}

INTERNAL double svg_rint(double x) {
    if (!svg_is_finite(x)) return x;
    if (x >= 0.0) return svg_floor(x + 0.5);
    return svg_ceil(x - 0.5);
}

INTERNAL double svg_fmod(double x, double y) {
    double q;
    if (!svg_is_finite(x) || y == 0.0 || svg_is_nan(y)) {
        return svg_make_nan();
    }
    if (svg_is_inf(y)) return x;
    q = svg_trunc(x / y);
    return x - q * y;
}

WASM_EXPORT double svg_sqrt(double x) {
    svg_f64_bits_t b;
    double g;
    int i;
    if (svg_is_nan(x)) return x;
    if (x < 0.0) return svg_make_nan();
    if (x == 0.0 || svg_is_inf(x)) return x;

    /* Handle subnormals by scaling up by 2^54 */
    double scale = 1.0;
    b.d = x;
    if ((b.u & 0x7ff0000000000000ULL) == 0ULL) {
        x *= 18014398509481984.0; /* 2^54 */
        scale = 7.450580596923828125e-9; /* 2^-27 */
        b.d = x;
    }

    /* IEEE-754 bit-level initial estimate (works for x < 1 and x >= 1) */
    b.u = (b.u >> 1) + 0x1ff8000000000000ULL;
    g = b.d;

    /* 5 Newton-Raphson iterations reach full 53-bit precision */
    for (i = 0; i < 5; i++) {
        g = 0.5 * (g + x / g);
    }
    return g * scale;
}

INTERNAL double svg_poly_sin(double r) {
    double r2 = r * r;
    double p = -1.0 / 6227020800.0; /* 1/13! */
    p = p * r2 + 1.0 / 39916800.0;  /* 1/11! */
    p = p * r2 - 1.0 / 362880.0;    /* 1/9! */
    p = p * r2 + 1.0 / 5040.0;      /* 1/7! */
    p = p * r2 - 1.0 / 120.0;       /* 1/5! */
    p = p * r2 + 1.0 / 6.0;         /* 1/3! */
    return r - r * r2 * p;
}

INTERNAL double svg_poly_cos(double r) {
    double r2 = r * r;
    double p = 1.0 / 87178291200.0; /* 1/14! */
    p = p * r2 - 1.0 / 479001600.0; /* 1/12! */
    p = p * r2 + 1.0 / 3628800.0;   /* 1/10! */
    p = p * r2 - 1.0 / 40320.0;     /* 1/8! */
    p = p * r2 + 1.0 / 720.0;       /* 1/6! */
    p = p * r2 - 1.0 / 24.0;        /* 1/4! */
    p = p * r2 + 0.5;               /* 1/2! */
    return 1.0 - r2 * p;
}

INTERNAL void svg_sincos_reduce(double x, double *out_r, int *out_q) {
    double fn;
    double r;
    int64_t qi;
    if (svg_fabs(x) > 1e6) {
        x = svg_fmod(x, SVG_TWO_PI);
    }
    fn = svg_rint(x / SVG_HALF_PI);
    qi = (int64_t)fn;
    r = (x - fn * SVG_PI2_HI) - fn * SVG_PI2_LO;
    *out_r = r;
    *out_q = (int)(qi & 3);
}

WASM_EXPORT double svg_sin(double x) {
    double r;
    int q;
    if (!svg_is_finite(x)) return svg_make_nan();
    if (x == 0.0) return x;
    svg_sincos_reduce(x, &r, &q);
    switch (q) {
        case 0: return  svg_poly_sin(r);
        case 1: return  svg_poly_cos(r);
        case 2: return -svg_poly_sin(r);
        default: return -svg_poly_cos(r);
    }
}

WASM_EXPORT double svg_cos(double x) {
    double r;
    int q;
    if (!svg_is_finite(x)) return svg_make_nan();
    svg_sincos_reduce(x, &r, &q);
    switch (q) {
        case 0: return  svg_poly_cos(r);
        case 1: return -svg_poly_sin(r);
        case 2: return -svg_poly_cos(r);
        default: return  svg_poly_sin(r);
    }
}

WASM_EXPORT double svg_tan(double x) {
    double s, c;
    if (!svg_is_finite(x)) return svg_make_nan();
    s = svg_sin(x);
    c = svg_cos(x);
    if (c == 0.0) {
        return svg_make_inf(svg_signbit(s));
    }
    return s / c;
}

INTERNAL double svg_atan_pos_reduced(double u) {
    /* |u| <= tan(pi/12) ~= 0.26795; odd Taylor series to u^17/17 */
    double u2 = u * u;
    double p = 1.0 / 17.0;
    p = p * (-u2) + 1.0 / 15.0;
    p = p * (-u2) + 1.0 / 13.0;
    p = p * (-u2) + 1.0 / 11.0;
    p = p * (-u2) + 1.0 / 9.0;
    p = p * (-u2) + 1.0 / 7.0;
    p = p * (-u2) + 1.0 / 5.0;
    p = p * (-u2) + 1.0 / 3.0;
    return u - u * u2 * p;
}

INTERNAL double svg_atan(double x) {
    int neg = 0;
    int inv = 0;
    int shift = 0;
    double res;
    if (svg_is_nan(x)) return x;
    if (x < 0.0) {
        neg = 1;
        x = -x;
    }
    if (svg_is_inf(x)) {
        return neg ? -SVG_HALF_PI : SVG_HALF_PI;
    }
    if (x > 1.0) {
        inv = 1;
        x = 1.0 / x;
    }
    if (x > SVG_TAN_PI_12) {
        shift = 1;
        x = (SVG_SQRT3 * x - 1.0) / (SVG_SQRT3 + x);
    }
    res = svg_atan_pos_reduced(x);
    if (shift) res += SVG_PI_6;
    if (inv)   res = SVG_HALF_PI - res;
    return neg ? -res : res;
}

WASM_EXPORT double svg_atan2(double y, double x) {
    if (svg_is_nan(y) || svg_is_nan(x)) return svg_make_nan();
    if (svg_is_inf(y)) {
        if (svg_is_inf(x)) {
            if (x > 0.0) return (y > 0.0) ? SVG_QUARTER_PI : -SVG_QUARTER_PI;
            return (y > 0.0) ? (3.0 * SVG_QUARTER_PI) : (-3.0 * SVG_QUARTER_PI);
        }
        return (y > 0.0) ? SVG_HALF_PI : -SVG_HALF_PI;
    }
    if (svg_is_inf(x)) {
        if (x > 0.0) return svg_signbit(y) ? -0.0 : 0.0;
        return svg_signbit(y) ? -SVG_PI : SVG_PI;
    }
    if (x > 0.0) {
        return svg_atan(y / x);
    }
    if (x < 0.0) {
        if (y > 0.0) return svg_atan(y / x) + SVG_PI;
        if (y < 0.0) return svg_atan(y / x) - SVG_PI;
        return svg_signbit(y) ? -SVG_PI : SVG_PI;
    }
    /* x == 0 */
    if (y > 0.0) return SVG_HALF_PI;
    if (y < 0.0) return -SVG_HALF_PI;
    if (svg_signbit(x)) return svg_signbit(y) ? -SVG_PI : SVG_PI;
    return svg_signbit(y) ? -0.0 : 0.0;
}

WASM_EXPORT double svg_acos(double x) {
    if (svg_is_nan(x) || x < -1.0 || x > 1.0) return svg_make_nan();
    if (x == 1.0)  return 0.0;
    if (x == -1.0) return SVG_PI;
    return svg_atan2(svg_sqrt(1.0 - x * x), x);
}

/* ---- 2D Affine Transform helpers ---- */

INTERNAL svg_mat_t svg_mat_ident_val(void) {
    svg_mat_t m;
    m.a = 1.0; m.b = 0.0;
    m.c = 0.0; m.d = 1.0;
    m.e = 0.0; m.f = 0.0;
    return m;
}

INTERNAL svg_mat_t svg_mat_mul_val(svg_mat_t lhs, svg_mat_t rhs) {
    svg_mat_t r;
    r.a = lhs.a * rhs.a + lhs.c * rhs.b;
    r.b = lhs.b * rhs.a + lhs.d * rhs.b;
    r.c = lhs.a * rhs.c + lhs.c * rhs.d;
    r.d = lhs.b * rhs.c + lhs.d * rhs.d;
    r.e = lhs.a * rhs.e + lhs.c * rhs.f + lhs.e;
    r.f = lhs.b * rhs.e + lhs.d * rhs.f + lhs.f;
    return r;
}

INTERNAL void svg_ensure_xform_init(void) {
    /* Zero-initialized matrix has a=0,b=0,c=0,d=0,e=0,f=0 on fresh instance */
    if (g_xform_top == 0u &&
        g_xform_stack[0].a == 0.0 && g_xform_stack[0].b == 0.0 &&
        g_xform_stack[0].c == 0.0 && g_xform_stack[0].d == 0.0 &&
        g_xform_stack[0].e == 0.0 && g_xform_stack[0].f == 0.0) {
        g_xform_stack[0] = svg_mat_ident_val();
    }
}

INTERNAL double svg_apply_x(svg_mat_t m, double x, double y) {
    return m.a * x + m.c * y + m.e;
}

INTERNAL double svg_apply_y(svg_mat_t m, double x, double y) {
    return m.b * x + m.d * y + m.f;
}

WASM_EXPORT void svg_xform_reset(void) {
    g_xform_top = 0u;
    g_xform_stack[0] = svg_mat_ident_val();
}

WASM_EXPORT int32_t svg_xform_push(void) {
    svg_ensure_xform_init();
    if (g_xform_top + 1u >= SVG_MAX_XFORM_STACK) {
        g_last_err = SVG_ERR_OVERFLOW;
        return SVG_ERR_OVERFLOW;
    }
    g_xform_stack[g_xform_top + 1u] = g_xform_stack[g_xform_top];
    g_xform_top++;
    return (int32_t)g_xform_top;
}

WASM_EXPORT int32_t svg_xform_pop(void) {
    svg_ensure_xform_init();
    if (g_xform_top == 0u) {
        g_last_err = SVG_ERR_UNDERFLOW;
        return SVG_ERR_UNDERFLOW;
    }
    g_xform_top--;
    return (int32_t)g_xform_top;
}

WASM_EXPORT uint32_t svg_xform_depth(void) {
    svg_ensure_xform_init();
    return g_xform_top + 1u;
}

WASM_EXPORT void svg_xform_set(double a, double b, double c, double d, double e, double f) {
    svg_ensure_xform_init();
    g_xform_stack[g_xform_top].a = a;
    g_xform_stack[g_xform_top].b = b;
    g_xform_stack[g_xform_top].c = c;
    g_xform_stack[g_xform_top].d = d;
    g_xform_stack[g_xform_top].e = e;
    g_xform_stack[g_xform_top].f = f;
}

WASM_EXPORT void svg_xform_concat(double a, double b, double c, double d, double e, double f) {
    svg_mat_t rhs;
    svg_ensure_xform_init();
    rhs.a = a; rhs.b = b; rhs.c = c; rhs.d = d; rhs.e = e; rhs.f = f;
    g_xform_stack[g_xform_top] = svg_mat_mul_val(g_xform_stack[g_xform_top], rhs);
}

WASM_EXPORT double svg_xform_get(uint32_t idx) {
    svg_mat_t m;
    svg_ensure_xform_init();
    m = g_xform_stack[g_xform_top];
    switch (idx) {
        case 0u: return m.a;
        case 1u: return m.b;
        case 2u: return m.c;
        case 3u: return m.d;
        case 4u: return m.e;
        case 5u: return m.f;
        default: return 0.0;
    }
}

WASM_EXPORT double svg_xform_det(void) {
    svg_mat_t m;
    svg_ensure_xform_init();
    m = g_xform_stack[g_xform_top];
    return m.a * m.d - m.b * m.c;
}

WASM_EXPORT int32_t svg_xform_invert(void) {
    svg_mat_t m, inv;
    double det, inv_det;
    svg_ensure_xform_init();
    m = g_xform_stack[g_xform_top];
    det = m.a * m.d - m.b * m.c;
    if (svg_fabs(det) < 1e-18) {
        g_last_err = SVG_ERR_SINGULAR;
        return SVG_ERR_SINGULAR;
    }
    inv_det = 1.0 / det;
    inv.a =  m.d * inv_det;
    inv.b = -m.b * inv_det;
    inv.c = -m.c * inv_det;
    inv.d =  m.a * inv_det;
    inv.e = (m.c * m.f - m.d * m.e) * inv_det;
    inv.f = (m.b * m.e - m.a * m.f) * inv_det;
    g_xform_stack[g_xform_top] = inv;
    return SVG_OK;
}

WASM_EXPORT double svg_xform_apply_x(double x, double y) {
    svg_ensure_xform_init();
    return svg_apply_x(g_xform_stack[g_xform_top], x, y);
}

WASM_EXPORT double svg_xform_apply_y(double x, double y) {
    svg_ensure_xform_init();
    return svg_apply_y(g_xform_stack[g_xform_top], x, y);
}

WASM_EXPORT void svg_xform_translate(double tx, double ty) {
    svg_xform_concat(1.0, 0.0, 0.0, 1.0, tx, ty);
}

WASM_EXPORT void svg_xform_scale(double sx, double sy) {
    svg_xform_concat(sx, 0.0, 0.0, sy, 0.0, 0.0);
}

WASM_EXPORT void svg_xform_rotate(double deg) {
    double rad = deg * (SVG_PI / 180.0);
    double c = svg_cos(rad);
    double s = svg_sin(rad);
    svg_xform_concat(c, s, -s, c, 0.0, 0.0);
}

WASM_EXPORT void svg_xform_rotate_about(double deg, double cx, double cy) {
    svg_xform_translate(cx, cy);
    svg_xform_rotate(deg);
    svg_xform_translate(-cx, -cy);
}

WASM_EXPORT void svg_xform_skew_x(double deg) {
    double t = svg_tan(deg * (SVG_PI / 180.0));
    svg_xform_concat(1.0, 0.0, t, 1.0, 0.0, 0.0);
}

WASM_EXPORT void svg_xform_skew_y(double deg) {
    double t = svg_tan(deg * (SVG_PI / 180.0));
    svg_xform_concat(1.0, t, 0.0, 1.0, 0.0, 0.0);
}

/* ---- Lexer helpers ---- */

INTERNAL int svg_is_wsp(uint8_t ch) {
    return ch == 0x20u || ch == 0x09u || ch == 0x0Au || ch == 0x0Du || ch == 0x0Cu;
}

INTERNAL int svg_is_digit(uint8_t ch) {
    return ch >= 0x30u && ch <= 0x39u;
}

INTERNAL int svg_is_cmd_char(uint8_t ch) {
    switch (ch) {
        case 'M': case 'm': case 'L': case 'l':
        case 'H': case 'h': case 'V': case 'v':
        case 'C': case 'c': case 'S': case 's':
        case 'Q': case 'q': case 'T': case 't':
        case 'A': case 'a': case 'Z': case 'z':
            return 1;
        default:
            return 0;
    }
}

INTERNAL void svg_skip_wsp(const uint8_t *s, uint32_t len, uint32_t *pos) {
    while (*pos < len && svg_is_wsp(s[*pos])) {
        (*pos)++;
    }
}

INTERNAL int svg_skip_comma_wsp(const uint8_t *s, uint32_t len, uint32_t *pos) {
    uint32_t start = *pos;
    svg_skip_wsp(s, len, pos);
    if (*pos < len && s[*pos] == ',') {
        (*pos)++;
        svg_skip_wsp(s, len, pos);
        return 1;
    }
    return (*pos != start);
}

INTERNAL int svg_parse_number(const uint8_t *s, uint32_t len, uint32_t *pos, double *out) {
    uint32_t p = *pos;
    int neg = 0;
    double val = 0.0;
    int has_digits = 0;
    int exp_val = 0;
    int exp_neg = 0;

    if (p >= len) return 0;

    if (s[p] == '-') {
        neg = 1;
        p++;
    } else if (s[p] == '+') {
        p++;
    }

    while (p < len && svg_is_digit(s[p])) {
        val = val * 10.0 + (double)(s[p] - '0');
        has_digits = 1;
        p++;
    }

    if (p < len && s[p] == '.') {
        double frac = 0.0;
        double scale = 0.1;
        p++;
        while (p < len && svg_is_digit(s[p])) {
            frac += (double)(s[p] - '0') * scale;
            scale *= 0.1;
            has_digits = 1;
            p++;
        }
        val += frac;
    }

    if (!has_digits) return 0;

    if (p < len && (s[p] == 'e' || s[p] == 'E')) {
        uint32_t ep = p + 1u;
        int has_exp_digits = 0;
        if (ep < len && s[ep] == '-') {
            exp_neg = 1;
            ep++;
        } else if (ep < len && s[ep] == '+') {
            ep++;
        }
        while (ep < len && svg_is_digit(s[ep])) {
            if (exp_val < 400) {
                exp_val = exp_val * 10 + (int)(s[ep] - '0');
            }
            has_exp_digits = 1;
            ep++;
        }
        if (has_exp_digits) {
            p = ep;
        }
    }

    if (exp_val != 0) {
        double pow10 = 1.0;
        double base = 10.0;
        int e = exp_val;
        while (e > 0) {
            if (e & 1) pow10 *= base;
            e >>= 1;
            if (e > 0) base *= base;
        }
        if (exp_neg) {
            val /= pow10;
        } else {
            val *= pow10;
        }
    }

    if (neg) val = -val;
    *pos = p;
    *out = val;
    return 1;
}

INTERNAL int svg_parse_flag(const uint8_t *s, uint32_t len, uint32_t *pos, int *out) {
    if (*pos >= len) return 0;
    if (s[*pos] == '0') {
        *out = 0;
        (*pos)++;
        return 1;
    }
    if (s[*pos] == '1') {
        *out = 1;
        (*pos)++;
        return 1;
    }
    return 0;
}

INTERNAL int svg_match_ascii(const uint8_t *s, uint32_t len, uint32_t pos, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (pos + i >= len) return 0;
        if (s[pos + i] != (uint8_t)lit[i]) return 0;
        i++;
    }
    return (int)i;
}

/* ---- Transform string parser ---- */

INTERNAL int32_t svg_parse_transform_impl(const uint8_t *s, uint32_t len) {
    uint32_t pos = 0u;
    int count = 0;

    svg_ensure_xform_init();

    while (1) {
        uint32_t mlen = 0u;
        int kind = 0; /* 1=matrix,2=translate,3=scale,4=rotate,5=skewX,6=skewY */
        double args[6];
        int nargs = 0;

        svg_skip_comma_wsp(s, len, &pos);
        if (pos >= len) break;

        if ((mlen = (uint32_t)svg_match_ascii(s, len, pos, "matrix")) > 0u) {
            kind = 1;
        } else if ((mlen = (uint32_t)svg_match_ascii(s, len, pos, "translate")) > 0u) {
            kind = 2;
        } else if ((mlen = (uint32_t)svg_match_ascii(s, len, pos, "scale")) > 0u) {
            kind = 3;
        } else if ((mlen = (uint32_t)svg_match_ascii(s, len, pos, "rotate")) > 0u) {
            kind = 4;
        } else if ((mlen = (uint32_t)svg_match_ascii(s, len, pos, "skewX")) > 0u) {
            kind = 5;
        } else if ((mlen = (uint32_t)svg_match_ascii(s, len, pos, "skewY")) > 0u) {
            kind = 6;
        } else {
            g_last_err = SVG_ERR_INVALID;
            return SVG_ERR_INVALID;
        }

        pos += mlen;
        svg_skip_wsp(s, len, &pos);
        if (pos >= len || s[pos] != '(') {
            g_last_err = SVG_ERR_INVALID;
            return SVG_ERR_INVALID;
        }
        pos++;

        while (1) {
            svg_skip_wsp(s, len, &pos);
            if (pos >= len) {
                g_last_err = SVG_ERR_INVALID;
                return SVG_ERR_INVALID;
            }
            if (s[pos] == ')') {
                pos++;
                break;
            }
            if (nargs > 0) {
                svg_skip_comma_wsp(s, len, &pos);
                if (pos >= len) {
                    g_last_err = SVG_ERR_INVALID;
                    return SVG_ERR_INVALID;
                }
            }
            if (nargs >= 6 || !svg_parse_number(s, len, &pos, &args[nargs])) {
                g_last_err = SVG_ERR_INVALID;
                return SVG_ERR_INVALID;
            }
            nargs++;
        }

        switch (kind) {
            case 1:
                if (nargs != 6) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_xform_concat(args[0], args[1], args[2], args[3], args[4], args[5]);
                break;
            case 2:
                if (nargs != 1 && nargs != 2) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_xform_translate(args[0], (nargs == 2) ? args[1] : 0.0);
                break;
            case 3:
                if (nargs != 1 && nargs != 2) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_xform_scale(args[0], (nargs == 2) ? args[1] : args[0]);
                break;
            case 4:
                if (nargs == 1) {
                    svg_xform_rotate(args[0]);
                } else if (nargs == 3) {
                    svg_xform_rotate_about(args[0], args[1], args[2]);
                } else {
                    g_last_err = SVG_ERR_INVALID;
                    return SVG_ERR_INVALID;
                }
                break;
            case 5:
                if (nargs != 1) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_xform_skew_x(args[0]);
                break;
            case 6:
                if (nargs != 1) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_xform_skew_y(args[0]);
                break;
            default:
                break;
        }
        count++;
    }

    g_last_err = SVG_OK;
    return count;
}

WASM_EXPORT int32_t svg_xform_parse_concat(const uint8_t *ptr, uint32_t len) {
    if (!ptr && len > 0u) {
        g_last_err = SVG_ERR_INVALID;
        return SVG_ERR_INVALID;
    }
    return svg_parse_transform_impl(ptr, len);
}

WASM_EXPORT int32_t svg_xform_parse_buf(uint32_t len) {
    if (len > SVG_INPUT_CAP) {
        g_last_err = SVG_ERR_OVERFLOW;
        return SVG_ERR_OVERFLOW;
    }
    return svg_parse_transform_impl(g_input, len);
}

/* ---- Command emitter ---- */

INTERNAL int32_t svg_emit_cmd(uint32_t op, double a0, double a1, double a2,
                              double a3, double a4, double a5) {
    svg_cmd_t *c;
    if (g_cmd_count >= SVG_MAX_CMDS) {
        g_last_err = SVG_ERR_OVERFLOW;
        return SVG_ERR_OVERFLOW;
    }
    c = &g_cmds[g_cmd_count++];
    c->op = op;
    c->pad = 0u;
    c->a[0] = a0;
    c->a[1] = a1;
    c->a[2] = a2;
    c->a[3] = a3;
    c->a[4] = a4;
    c->a[5] = a5;
    return SVG_OK;
}

/* ---- W3C SVG Appendix F.6: Elliptical arc to cubic Beziers ---- */

INTERNAL double svg_vec_angle(double ux, double uy, double vx, double vy) {
    double dot = ux * vx + uy * vy;
    double det = ux * vy - uy * vx;
    return svg_atan2(det, dot);
}

INTERNAL int32_t svg_emit_arc_as_cubics(double x1, double y1,
                                        double rx, double ry,
                                        double x_axis_rot_deg,
                                        int large_arc_flag,
                                        int sweep_flag,
                                        double x2, double y2) {
    double dx2, dy2, phi, cos_phi, sin_phi;
    double x1p, y1p, rx2, ry2, x1p2, y1p2, lambda;
    double num, den, sq, coef, cxp, cyp;
    double cx, cy;
    double ux, uy, vx, vy, theta1, dtheta;
    int segs, i;
    double dt, t, alpha;

    /* F.6.2: If endpoints are identical, skip the arc. */
    if (svg_fabs(x1 - x2) < SVG_EPS && svg_fabs(y1 - y2) < SVG_EPS) {
        return SVG_OK;
    }

    /* F.6.6: Ensure radii are non-negative; if either is zero, draw line. */
    rx = svg_fabs(rx);
    ry = svg_fabs(ry);
    if (rx < SVG_EPS || ry < SVG_EPS) {
        return svg_emit_cmd(SVG_CMD_L, x2, y2, 0.0, 0.0, 0.0, 0.0);
    }

    phi = svg_fmod(x_axis_rot_deg, 360.0) * (SVG_PI / 180.0);
    cos_phi = svg_cos(phi);
    sin_phi = svg_sin(phi);

    /* Step 1: Compute (x1', y1') */
    dx2 = 0.5 * (x1 - x2);
    dy2 = 0.5 * (y1 - y2);
    x1p =  cos_phi * dx2 + sin_phi * dy2;
    y1p = -sin_phi * dx2 + cos_phi * dy2;

    /* F.6.6 Step 3: Ensure radii are large enough */
    x1p2 = x1p * x1p;
    y1p2 = y1p * y1p;
    rx2 = rx * rx;
    ry2 = ry * ry;
    lambda = x1p2 / rx2 + y1p2 / ry2;
    if (lambda > 1.0) {
        double s = svg_sqrt(lambda);
        rx *= s;
        ry *= s;
        rx2 = rx * rx;
        ry2 = ry * ry;
    }

    /* Step 2: Compute (cx', cy') */
    num = rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2;
    den = rx2 * y1p2 + ry2 * x1p2;
    if (den < 1e-24) {
        return svg_emit_cmd(SVG_CMD_L, x2, y2, 0.0, 0.0, 0.0, 0.0);
    }
    sq = num / den;
    if (sq < 0.0) sq = 0.0;
    coef = svg_sqrt(sq);
    if (large_arc_flag == sweep_flag) {
        coef = -coef;
    }
    cxp =  coef * (rx * y1p) / ry;
    cyp = -coef * (ry * x1p) / rx;

    /* Step 3: Compute (cx, cy) from (cx', cy') */
    cx = cos_phi * cxp - sin_phi * cyp + 0.5 * (x1 + x2);
    cy = sin_phi * cxp + cos_phi * cyp + 0.5 * (y1 + y2);

    /* Step 4: Compute theta1 and dtheta */
    ux = (x1p - cxp) / rx;
    uy = (y1p - cyp) / ry;
    vx = (-x1p - cxp) / rx;
    vy = (-y1p - cyp) / ry;

    theta1 = svg_vec_angle(1.0, 0.0, ux, uy);
    dtheta = svg_vec_angle(ux, uy, vx, vy);

    if (!sweep_flag && dtheta > 0.0) {
        dtheta -= SVG_TWO_PI;
    } else if (sweep_flag && dtheta < 0.0) {
        dtheta += SVG_TWO_PI;
    }

    /* Split into segments <= pi/2 for accurate cubic approximation */
    segs = (int)svg_ceil(svg_fabs(dtheta) / (SVG_HALF_PI + 1e-9));
    if (segs < 1) segs = 1;
    if (segs > 8) segs = 8;

    dt = dtheta / (double)segs;
    t = svg_tan(dt * 0.5);
    alpha = svg_sin(dt) * (svg_sqrt(4.0 + 3.0 * t * t) - 1.0) / 3.0;

    for (i = 0; i < segs; i++) {
        double a1 = theta1 + (double)i * dt;
        double a2 = a1 + dt;
        double c1 = svg_cos(a1), s1 = svg_sin(a1);
        double c2 = svg_cos(a2), s2 = svg_sin(a2);

        double p1x = c1 - alpha * s1;
        double p1y = s1 + alpha * c1;
        double p2x = c2 + alpha * s2;
        double p2y = s2 - alpha * c2;
        double ex  = c2;
        double ey  = s2;

        double ax1 = rx * p1x, ay1 = ry * p1y;
        double ax2 = rx * p2x, ay2 = ry * p2y;
        double aex = rx * ex,  aey = ry * ey;

        double q1x = cos_phi * ax1 - sin_phi * ay1 + cx;
        double q1y = sin_phi * ax1 + cos_phi * ay1 + cy;
        double q2x = cos_phi * ax2 - sin_phi * ay2 + cx;
        double q2y = sin_phi * ax2 + cos_phi * ay2 + cy;
        double qex = (i == segs - 1) ? x2 : (cos_phi * aex - sin_phi * aey + cx);
        double qey = (i == segs - 1) ? y2 : (sin_phi * aex + cos_phi * aey + cy);

        int32_t rc = svg_emit_cmd(SVG_CMD_C, q1x, q1y, q2x, q2y, qex, qey);
        if (rc != SVG_OK) return rc;
    }
    return SVG_OK;
}

/* Public standalone arc-to-cubic helper (clears command buffer first) */
WASM_EXPORT int32_t svg_arc_to_cubics(double x1, double y1,
                                      double rx, double ry,
                                      double x_axis_rot_deg,
                                      uint32_t large_arc_flag,
                                      uint32_t sweep_flag,
                                      double x2, double y2) {
    int32_t rc;
    g_cmd_count = 0u;
    rc = svg_emit_cmd(SVG_CMD_M, x1, y1, 0.0, 0.0, 0.0, 0.0);
    if (rc != SVG_OK) {
        g_last_err = rc;
        return rc;
    }
    rc = svg_emit_arc_as_cubics(x1, y1, rx, ry, x_axis_rot_deg,
                                large_arc_flag ? 1 : 0,
                                sweep_flag ? 1 : 0,
                                x2, y2);
    if (rc != SVG_OK) {
        g_last_err = rc;
        return rc;
    }
    g_last_err = SVG_OK;
    return (int32_t)g_cmd_count;
}

/* ---- W3C SVG 1.1/2 path 'd' parser ---- */

INTERNAL int32_t svg_parse_path_impl(const uint8_t *s, uint32_t len) {
    uint32_t pos = 0u;
    uint8_t cur_cmd = 0u;
    uint8_t prev_cmd = 0u;
    double cx = 0.0, cy = 0.0;
    double sx = 0.0, sy = 0.0;
    double last_cx = 0.0, last_cy = 0.0;
    int first_cmd = 1;
    int32_t rc;

    g_cmd_count = 0u;
    g_pt_count = 0u;
    g_subpath_count = 0u;
    g_bbox.valid = 0u;
    g_last_length = 0.0;

    while (1) {
        int rel = 0;
        svg_skip_wsp(s, len, &pos);
        if (pos >= len) break;

        if (svg_is_cmd_char(s[pos])) {
            cur_cmd = s[pos++];
            /* Per W3C spec, the first command in a path must be M or m. */
            if (first_cmd && cur_cmd != 'M' && cur_cmd != 'm') {
                g_last_err = SVG_ERR_INVALID;
                return SVG_ERR_INVALID;
            }
            first_cmd = 0;
        } else if (cur_cmd == 0u) {
            g_last_err = SVG_ERR_INVALID;
            return SVG_ERR_INVALID;
        }

        rel = (cur_cmd >= 'a' && cur_cmd <= 'z');

        switch (cur_cmd) {
            case 'M':
            case 'm': {
                double x, y;
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x)) {
                    g_last_err = SVG_ERR_INVALID;
                    return SVG_ERR_INVALID;
                }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y)) {
                    g_last_err = SVG_ERR_INVALID;
                    return SVG_ERR_INVALID;
                }
                if (rel) {
                    x += cx;
                    y += cy;
                }
                rc = svg_emit_cmd(SVG_CMD_M, x, y, 0.0, 0.0, 0.0, 0.0);
                if (rc != SVG_OK) return rc;
                cx = x; cy = y;
                sx = x; sy = y;
                last_cx = x; last_cy = y;
                prev_cmd = cur_cmd;
                /* Subsequent implicit pairs after M/m are treated as L/l */
                cur_cmd = rel ? (uint8_t)'l' : (uint8_t)'L';
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'L':
            case 'l': {
                double x, y;
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x)) {
                    g_last_err = SVG_ERR_INVALID;
                    return SVG_ERR_INVALID;
                }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y)) {
                    g_last_err = SVG_ERR_INVALID;
                    return SVG_ERR_INVALID;
                }
                if (rel) {
                    x += cx;
                    y += cy;
                }
                rc = svg_emit_cmd(SVG_CMD_L, x, y, 0.0, 0.0, 0.0, 0.0);
                if (rc != SVG_OK) return rc;
                cx = x; cy = y;
                last_cx = x; last_cy = y;
                prev_cmd = cur_cmd;
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'H':
            case 'h': {
                double x;
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x)) {
                    g_last_err = SVG_ERR_INVALID;
                    return SVG_ERR_INVALID;
                }
                if (rel) x += cx;
                rc = svg_emit_cmd(SVG_CMD_L, x, cy, 0.0, 0.0, 0.0, 0.0);
                if (rc != SVG_OK) return rc;
                cx = x;
                last_cx = cx; last_cy = cy;
                prev_cmd = cur_cmd;
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'V':
            case 'v': {
                double y;
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y)) {
                    g_last_err = SVG_ERR_INVALID;
                    return SVG_ERR_INVALID;
                }
                if (rel) y += cy;
                rc = svg_emit_cmd(SVG_CMD_L, cx, y, 0.0, 0.0, 0.0, 0.0);
                if (rc != SVG_OK) return rc;
                cy = y;
                last_cx = cx; last_cy = cy;
                prev_cmd = cur_cmd;
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'C':
            case 'c': {
                double x1, y1, x2, y2, x, y;
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x1)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y1)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x2)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y2)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x))  { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y))  { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                if (rel) {
                    x1 += cx; y1 += cy;
                    x2 += cx; y2 += cy;
                    x  += cx; y  += cy;
                }
                rc = svg_emit_cmd(SVG_CMD_C, x1, y1, x2, y2, x, y);
                if (rc != SVG_OK) return rc;
                last_cx = x2; last_cy = y2;
                cx = x; cy = y;
                prev_cmd = cur_cmd;
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'S':
            case 's': {
                double x1, y1, x2, y2, x, y;
                if (prev_cmd == 'C' || prev_cmd == 'c' || prev_cmd == 'S' || prev_cmd == 's') {
                    x1 = 2.0 * cx - last_cx;
                    y1 = 2.0 * cy - last_cy;
                } else {
                    x1 = cx;
                    y1 = cy;
                }
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x2)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y2)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x))  { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y))  { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                if (rel) {
                    x2 += cx; y2 += cy;
                    x  += cx; y  += cy;
                }
                rc = svg_emit_cmd(SVG_CMD_C, x1, y1, x2, y2, x, y);
                if (rc != SVG_OK) return rc;
                last_cx = x2; last_cy = y2;
                cx = x; cy = y;
                prev_cmd = cur_cmd;
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'Q':
            case 'q': {
                double x1, y1, x, y;
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x1)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y1)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x))  { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y))  { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                if (rel) {
                    x1 += cx; y1 += cy;
                    x  += cx; y  += cy;
                }
                rc = svg_emit_cmd(SVG_CMD_Q, x1, y1, x, y, 0.0, 0.0);
                if (rc != SVG_OK) return rc;
                last_cx = x1; last_cy = y1;
                cx = x; cy = y;
                prev_cmd = cur_cmd;
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'T':
            case 't': {
                double x1, y1, x, y;
                if (prev_cmd == 'Q' || prev_cmd == 'q' || prev_cmd == 'T' || prev_cmd == 't') {
                    x1 = 2.0 * cx - last_cx;
                    y1 = 2.0 * cy - last_cy;
                } else {
                    x1 = cx;
                    y1 = cy;
                }
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                if (rel) {
                    x += cx; y += cy;
                }
                rc = svg_emit_cmd(SVG_CMD_Q, x1, y1, x, y, 0.0, 0.0);
                if (rc != SVG_OK) return rc;
                last_cx = x1; last_cy = y1;
                cx = x; cy = y;
                prev_cmd = cur_cmd;
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'A':
            case 'a': {
                double rx, ry, rot, x, y;
                int laf, sf;
                svg_skip_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &rx))  { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &ry))  { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &rot)) { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_flag(s, len, &pos, &laf))   { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_flag(s, len, &pos, &sf))    { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &x))   { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                svg_skip_comma_wsp(s, len, &pos);
                if (!svg_parse_number(s, len, &pos, &y))   { g_last_err = SVG_ERR_INVALID; return SVG_ERR_INVALID; }
                if (rel) {
                    x += cx; y += cy;
                }
                rc = svg_emit_arc_as_cubics(cx, cy, rx, ry, rot, laf, sf, x, y);
                if (rc != SVG_OK) return rc;
                cx = x; cy = y;
                last_cx = x; last_cy = y;
                prev_cmd = cur_cmd;
                svg_skip_comma_wsp(s, len, &pos);
                break;
            }

            case 'Z':
            case 'z': {
                rc = svg_emit_cmd(SVG_CMD_Z, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
                if (rc != SVG_OK) return rc;
                cx = sx; cy = sy;
                last_cx = cx; last_cy = cy;
                prev_cmd = cur_cmd;
                cur_cmd = 0u; /* Z takes no parameters */
                break;
            }

            default:
                g_last_err = SVG_ERR_INVALID;
                return SVG_ERR_INVALID;
        }
    }

    g_last_err = SVG_OK;
    return (int32_t)g_cmd_count;
}

WASM_EXPORT int32_t svg_parse_path(const uint8_t *ptr, uint32_t len) {
    if (!ptr && len > 0u) {
        g_last_err = SVG_ERR_INVALID;
        return SVG_ERR_INVALID;
    }
    return svg_parse_path_impl(ptr, len);
}

WASM_EXPORT int32_t svg_parse_path_buf(uint32_t len) {
    if (len > SVG_INPUT_CAP) {
        g_last_err = SVG_ERR_OVERFLOW;
        return SVG_ERR_OVERFLOW;
    }
    return svg_parse_path_impl(g_input, len);
}

/* ---- de Casteljau Bezier flattening and polyline length ---- */

INTERNAL int32_t svg_push_pt(double x, double y) {
    if (g_pt_count >= SVG_MAX_PTS) {
        g_last_err = SVG_ERR_OVERFLOW;
        return SVG_ERR_OVERFLOW;
    }
    g_pts[g_pt_count].x = x;
    g_pts[g_pt_count].y = y;
    g_pt_count++;
    return SVG_OK;
}

INTERNAL double svg_dist_pt_line_sq(double px, double py,
                                    double ax, double ay,
                                    double bx, double by) {
    double vx = bx - ax;
    double vy = by - ay;
    double wx = px - ax;
    double wy = py - ay;
    double len2 = vx * vx + vy * vy;
    double cross, t, dx, dy;
    if (len2 < 1e-24) {
        return wx * wx + wy * wy;
    }
    t = (wx * vx + wy * vy) / len2;
    if (t >= 0.0 && t <= 1.0) {
        cross = wx * vy - wy * vx;
        return (cross * cross) / len2;
    }
    if (t < 0.0) {
        return wx * wx + wy * wy;
    }
    dx = px - bx;
    dy = py - by;
    return dx * dx + dy * dy;
}

INTERNAL int32_t svg_flatten_quad(double x0, double y0,
                                  double x1, double y1,
                                  double x2, double y2,
                                  double tol_sq) {
    uint32_t sp = 0u;
    g_flat_stack[sp].p[0] = x0; g_flat_stack[sp].p[1] = y0;
    g_flat_stack[sp].p[2] = x1; g_flat_stack[sp].p[3] = y1;
    g_flat_stack[sp].p[4] = x2; g_flat_stack[sp].p[5] = y2;
    g_flat_stack[sp].depth = 0u;
    sp++;

    while (sp > 0u) {
        svg_flat_item_t item = g_flat_stack[--sp];
        double d1 = svg_dist_pt_line_sq(item.p[2], item.p[3],
                                        item.p[0], item.p[1],
                                        item.p[4], item.p[5]);
        if (d1 <= tol_sq || item.depth >= SVG_MAX_FLAT_DEPTH || sp + 2u >= SVG_MAX_FLAT_STACK) {
            int32_t rc = svg_push_pt(item.p[4], item.p[5]);
            if (rc != SVG_OK) return rc;
        } else {
            double p01x = 0.5 * (item.p[0] + item.p[2]);
            double p01y = 0.5 * (item.p[1] + item.p[3]);
            double p12x = 0.5 * (item.p[2] + item.p[4]);
            double p12y = 0.5 * (item.p[3] + item.p[5]);
            double p012x = 0.5 * (p01x + p12x);
            double p012y = 0.5 * (p01y + p12y);
            uint32_t nd = item.depth + 1u;

            /* Push right half first so left half is popped first (in order) */
            g_flat_stack[sp].p[0] = p012x; g_flat_stack[sp].p[1] = p012y;
            g_flat_stack[sp].p[2] = p12x;  g_flat_stack[sp].p[3] = p12y;
            g_flat_stack[sp].p[4] = item.p[4]; g_flat_stack[sp].p[5] = item.p[5];
            g_flat_stack[sp].depth = nd;
            sp++;

            g_flat_stack[sp].p[0] = item.p[0]; g_flat_stack[sp].p[1] = item.p[1];
            g_flat_stack[sp].p[2] = p01x;  g_flat_stack[sp].p[3] = p01y;
            g_flat_stack[sp].p[4] = p012x; g_flat_stack[sp].p[5] = p012y;
            g_flat_stack[sp].depth = nd;
            sp++;
        }
    }
    return SVG_OK;
}

INTERNAL int32_t svg_flatten_cubic(double x0, double y0,
                                   double x1, double y1,
                                   double x2, double y2,
                                   double x3, double y3,
                                   double tol_sq) {
    uint32_t sp = 0u;
    g_flat_stack[sp].p[0] = x0; g_flat_stack[sp].p[1] = y0;
    g_flat_stack[sp].p[2] = x1; g_flat_stack[sp].p[3] = y1;
    g_flat_stack[sp].p[4] = x2; g_flat_stack[sp].p[5] = y2;
    g_flat_stack[sp].p[6] = x3; g_flat_stack[sp].p[7] = y3;
    g_flat_stack[sp].depth = 0u;
    sp++;

    while (sp > 0u) {
        svg_flat_item_t item = g_flat_stack[--sp];
        double d1 = svg_dist_pt_line_sq(item.p[2], item.p[3],
                                        item.p[0], item.p[1],
                                        item.p[6], item.p[7]);
        double d2 = svg_dist_pt_line_sq(item.p[4], item.p[5],
                                        item.p[0], item.p[1],
                                        item.p[6], item.p[7]);
        double dmax = svg_fmax(d1, d2);
        if (dmax <= tol_sq || item.depth >= SVG_MAX_FLAT_DEPTH || sp + 2u >= SVG_MAX_FLAT_STACK) {
            int32_t rc = svg_push_pt(item.p[6], item.p[7]);
            if (rc != SVG_OK) return rc;
        } else {
            double p01x = 0.5 * (item.p[0] + item.p[2]);
            double p01y = 0.5 * (item.p[1] + item.p[3]);
            double p12x = 0.5 * (item.p[2] + item.p[4]);
            double p12y = 0.5 * (item.p[3] + item.p[5]);
            double p23x = 0.5 * (item.p[4] + item.p[6]);
            double p23y = 0.5 * (item.p[5] + item.p[7]);
            double p012x = 0.5 * (p01x + p12x);
            double p012y = 0.5 * (p01y + p12y);
            double p123x = 0.5 * (p12x + p23x);
            double p123y = 0.5 * (p12y + p23y);
            double p0123x = 0.5 * (p012x + p123x);
            double p0123y = 0.5 * (p012y + p123y);
            uint32_t nd = item.depth + 1u;

            g_flat_stack[sp].p[0] = p0123x; g_flat_stack[sp].p[1] = p0123y;
            g_flat_stack[sp].p[2] = p123x;  g_flat_stack[sp].p[3] = p123y;
            g_flat_stack[sp].p[4] = p23x;   g_flat_stack[sp].p[5] = p23y;
            g_flat_stack[sp].p[6] = item.p[6]; g_flat_stack[sp].p[7] = item.p[7];
            g_flat_stack[sp].depth = nd;
            sp++;

            g_flat_stack[sp].p[0] = item.p[0]; g_flat_stack[sp].p[1] = item.p[1];
            g_flat_stack[sp].p[2] = p01x;   g_flat_stack[sp].p[3] = p01y;
            g_flat_stack[sp].p[4] = p012x;  g_flat_stack[sp].p[5] = p012y;
            g_flat_stack[sp].p[6] = p0123x; g_flat_stack[sp].p[7] = p0123y;
            g_flat_stack[sp].depth = nd;
            sp++;
        }
    }
    return SVG_OK;
}

WASM_EXPORT int32_t svg_flatten_path(double tolerance, uint32_t use_xform) {
    uint32_t i;
    double tol = (tolerance > 1e-6) ? tolerance : 1e-6;
    double tol_sq = tol * tol;
    svg_mat_t m;
    double cx = 0.0, cy = 0.0;
    double sx = 0.0, sy = 0.0;
    int in_sub = 0;
    int32_t rc;

    svg_ensure_xform_init();
    m = use_xform ? g_xform_stack[g_xform_top] : svg_mat_ident_val();

    g_pt_count = 0u;
    g_subpath_count = 0u;

    for (i = 0u; i < g_cmd_count; i++) {
        const svg_cmd_t *c = &g_cmds[i];
        switch (c->op) {
            case SVG_CMD_M: {
                double x = svg_apply_x(m, c->a[0], c->a[1]);
                double y = svg_apply_y(m, c->a[0], c->a[1]);
                if (in_sub && g_subpath_count > 0u) {
                    g_subpaths[g_subpath_count - 1u].count =
                        g_pt_count - g_subpaths[g_subpath_count - 1u].start;
                }
                if (g_subpath_count >= SVG_MAX_SUBPATHS) {
                    g_last_err = SVG_ERR_OVERFLOW;
                    return SVG_ERR_OVERFLOW;
                }
                g_subpaths[g_subpath_count].start = g_pt_count;
                g_subpaths[g_subpath_count].count = 0u;
                g_subpaths[g_subpath_count].closed = 0u;
                g_subpath_count++;
                in_sub = 1;
                rc = svg_push_pt(x, y);
                if (rc != SVG_OK) return rc;
                cx = x; cy = y;
                sx = x; sy = y;
                break;
            }
            case SVG_CMD_L: {
                double x = svg_apply_x(m, c->a[0], c->a[1]);
                double y = svg_apply_y(m, c->a[0], c->a[1]);
                rc = svg_push_pt(x, y);
                if (rc != SVG_OK) return rc;
                cx = x; cy = y;
                break;
            }
            case SVG_CMD_Q: {
                double x1 = svg_apply_x(m, c->a[0], c->a[1]);
                double y1 = svg_apply_y(m, c->a[0], c->a[1]);
                double x2 = svg_apply_x(m, c->a[2], c->a[3]);
                double y2 = svg_apply_y(m, c->a[2], c->a[3]);
                rc = svg_flatten_quad(cx, cy, x1, y1, x2, y2, tol_sq);
                if (rc != SVG_OK) return rc;
                cx = x2; cy = y2;
                break;
            }
            case SVG_CMD_C: {
                double x1 = svg_apply_x(m, c->a[0], c->a[1]);
                double y1 = svg_apply_y(m, c->a[0], c->a[1]);
                double x2 = svg_apply_x(m, c->a[2], c->a[3]);
                double y2 = svg_apply_y(m, c->a[2], c->a[3]);
                double x3 = svg_apply_x(m, c->a[4], c->a[5]);
                double y3 = svg_apply_y(m, c->a[4], c->a[5]);
                rc = svg_flatten_cubic(cx, cy, x1, y1, x2, y2, x3, y3, tol_sq);
                if (rc != SVG_OK) return rc;
                cx = x3; cy = y3;
                break;
            }
            case SVG_CMD_Z: {
                if (in_sub && g_subpath_count > 0u) {
                    if (svg_fabs(cx - sx) > SVG_EPS || svg_fabs(cy - sy) > SVG_EPS) {
                        rc = svg_push_pt(sx, sy);
                        if (rc != SVG_OK) return rc;
                    }
                    g_subpaths[g_subpath_count - 1u].closed = 1u;
                    g_subpaths[g_subpath_count - 1u].count =
                        g_pt_count - g_subpaths[g_subpath_count - 1u].start;
                    in_sub = 0;
                    cx = sx; cy = sy;
                }
                break;
            }
            default:
                break;
        }
    }

    if (in_sub && g_subpath_count > 0u) {
        g_subpaths[g_subpath_count - 1u].count =
            g_pt_count - g_subpaths[g_subpath_count - 1u].start;
    }

    g_last_err = SVG_OK;
    return (int32_t)g_pt_count;
}

WASM_EXPORT double svg_polyline_length(void) {
    uint32_t s, i;
    double total = 0.0;
    for (s = 0u; s < g_subpath_count; s++) {
        uint32_t start = g_subpaths[s].start;
        uint32_t count = g_subpaths[s].count;
        for (i = 1u; i < count; i++) {
            double dx = g_pts[start + i].x - g_pts[start + i - 1u].x;
            double dy = g_pts[start + i].y - g_pts[start + i - 1u].y;
            total += svg_sqrt(dx * dx + dy * dy);
        }
    }
    g_last_length = total;
    return total;
}

/* ---- Exact analytical Bezier bounding box ---- */

INTERNAL void svg_bbox_include(double x, double y) {
    if (!g_bbox.valid) {
        g_bbox.min_x = x; g_bbox.max_x = x;
        g_bbox.min_y = y; g_bbox.max_y = y;
        g_bbox.valid = 1u;
        return;
    }
    if (x < g_bbox.min_x) g_bbox.min_x = x;
    if (x > g_bbox.max_x) g_bbox.max_x = x;
    if (y < g_bbox.min_y) g_bbox.min_y = y;
    if (y > g_bbox.max_y) g_bbox.max_y = y;
}

INTERNAL double svg_eval_quad_1d(double p0, double p1, double p2, double t) {
    double u = 1.0 - t;
    return u * u * p0 + 2.0 * u * t * p1 + t * t * p2;
}

INTERNAL double svg_eval_cubic_1d(double p0, double p1, double p2, double p3, double t) {
    double u = 1.0 - t;
    return u * u * u * p0 + 3.0 * u * u * t * p1 +
           3.0 * u * t * t * p2 + t * t * t * p3;
}

INTERNAL void svg_bbox_include_quad_1d(double p0, double p1, double p2,
                                       double *min_v, double *max_v) {
    double den = p0 - 2.0 * p1 + p2;
    if (svg_fabs(den) > 1e-18) {
        double t = (p0 - p1) / den;
        if (t > 0.0 && t < 1.0) {
            double v = svg_eval_quad_1d(p0, p1, p2, t);
            if (v < *min_v) *min_v = v;
            if (v > *max_v) *max_v = v;
        }
    }
}

INTERNAL void svg_bbox_include_cubic_1d(double p0, double p1, double p2, double p3,
                                        double *min_v, double *max_v) {
    /* Derivative: A*t^2 + B*t + C = 0 (divided by 3) */
    double a = -p0 + 3.0 * p1 - 3.0 * p2 + p3;
    double b = 2.0 * (p0 - 2.0 * p1 + p2);
    double c = p1 - p0;
    if (svg_fabs(a) < 1e-15) {
        if (svg_fabs(b) > 1e-15) {
            double t = -c / b;
            if (t > 0.0 && t < 1.0) {
                double v = svg_eval_cubic_1d(p0, p1, p2, p3, t);
                if (v < *min_v) *min_v = v;
                if (v > *max_v) *max_v = v;
            }
        }
        return;
    }
    double disc = b * b - 4.0 * a * c;
    if (disc < 0.0) return;
    double s = svg_sqrt(disc);
    double inv_2a = 0.5 / a;
    double t1 = (-b - s) * inv_2a;
    double t2 = (-b + s) * inv_2a;
    if (t1 > 0.0 && t1 < 1.0) {
        double v = svg_eval_cubic_1d(p0, p1, p2, p3, t1);
        if (v < *min_v) *min_v = v;
        if (v > *max_v) *max_v = v;
    }
    if (t2 > 0.0 && t2 < 1.0) {
        double v = svg_eval_cubic_1d(p0, p1, p2, p3, t2);
        if (v < *min_v) *min_v = v;
        if (v > *max_v) *max_v = v;
    }
}

WASM_EXPORT int32_t svg_path_bbox(uint32_t use_xform) {
    uint32_t i;
    svg_mat_t m;
    double cx = 0.0, cy = 0.0;
    double sx = 0.0, sy = 0.0;

    svg_ensure_xform_init();
    m = use_xform ? g_xform_stack[g_xform_top] : svg_mat_ident_val();

    g_bbox.min_x = 0.0; g_bbox.min_y = 0.0;
    g_bbox.max_x = 0.0; g_bbox.max_y = 0.0;
    g_bbox.valid = 0u;

    for (i = 0u; i < g_cmd_count; i++) {
        const svg_cmd_t *c = &g_cmds[i];
        switch (c->op) {
            case SVG_CMD_M: {
                double x = svg_apply_x(m, c->a[0], c->a[1]);
                double y = svg_apply_y(m, c->a[0], c->a[1]);
                svg_bbox_include(x, y);
                cx = x; cy = y;
                sx = x; sy = y;
                break;
            }
            case SVG_CMD_L: {
                double x = svg_apply_x(m, c->a[0], c->a[1]);
                double y = svg_apply_y(m, c->a[0], c->a[1]);
                svg_bbox_include(x, y);
                cx = x; cy = y;
                break;
            }
            case SVG_CMD_Q: {
                double x1 = svg_apply_x(m, c->a[0], c->a[1]);
                double y1 = svg_apply_y(m, c->a[0], c->a[1]);
                double x2 = svg_apply_x(m, c->a[2], c->a[3]);
                double y2 = svg_apply_y(m, c->a[2], c->a[3]);
                svg_bbox_include(cx, cy);
                svg_bbox_include(x2, y2);
                svg_bbox_include_quad_1d(cx, x1, x2, &g_bbox.min_x, &g_bbox.max_x);
                svg_bbox_include_quad_1d(cy, y1, y2, &g_bbox.min_y, &g_bbox.max_y);
                cx = x2; cy = y2;
                break;
            }
            case SVG_CMD_C: {
                double x1 = svg_apply_x(m, c->a[0], c->a[1]);
                double y1 = svg_apply_y(m, c->a[0], c->a[1]);
                double x2 = svg_apply_x(m, c->a[2], c->a[3]);
                double y2 = svg_apply_y(m, c->a[2], c->a[3]);
                double x3 = svg_apply_x(m, c->a[4], c->a[5]);
                double y3 = svg_apply_y(m, c->a[4], c->a[5]);
                svg_bbox_include(cx, cy);
                svg_bbox_include(x3, y3);
                svg_bbox_include_cubic_1d(cx, x1, x2, x3, &g_bbox.min_x, &g_bbox.max_x);
                svg_bbox_include_cubic_1d(cy, y1, y2, y3, &g_bbox.min_y, &g_bbox.max_y);
                cx = x3; cy = y3;
                break;
            }
            case SVG_CMD_Z:
                cx = sx; cy = sy;
                break;
            default:
                break;
        }
    }

    if (!g_bbox.valid) {
        g_last_err = SVG_ERR_EMPTY;
        return SVG_ERR_EMPTY;
    }
    g_last_err = SVG_OK;
    return SVG_OK;
}

/* ---- Inspection and buffer accessor exports ---- */

WASM_EXPORT uint32_t svg_version(void) {
    return SVG_VERSION;
}

WASM_EXPORT void svg_reset(void) {
    g_cmd_count = 0u;
    g_pt_count = 0u;
    g_subpath_count = 0u;
    g_bbox.min_x = 0.0; g_bbox.min_y = 0.0;
    g_bbox.max_x = 0.0; g_bbox.max_y = 0.0;
    g_bbox.valid = 0u;
    g_last_length = 0.0;
    g_last_err = SVG_OK;
    svg_xform_reset();
    svg_memzero_u8(g_input, 16u);
}

WASM_EXPORT uint8_t *svg_input_ptr(void) {
    return g_input;
}

WASM_EXPORT uint32_t svg_input_cap(void) {
    return SVG_INPUT_CAP;
}

WASM_EXPORT int32_t svg_last_err(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t svg_cmd_count(void) {
    return g_cmd_count;
}

WASM_EXPORT uint32_t svg_cmd_op(uint32_t idx) {
    if (idx >= g_cmd_count) return 0u;
    return g_cmds[idx].op;
}

WASM_EXPORT double svg_cmd_arg(uint32_t idx, uint32_t arg_idx) {
    if (idx >= g_cmd_count || arg_idx >= 6u) return 0.0;
    return g_cmds[idx].a[arg_idx];
}

WASM_EXPORT uint32_t svg_pt_count(void) {
    return g_pt_count;
}

WASM_EXPORT double svg_pt_x(uint32_t idx) {
    if (idx >= g_pt_count) return 0.0;
    return g_pts[idx].x;
}

WASM_EXPORT double svg_pt_y(uint32_t idx) {
    if (idx >= g_pt_count) return 0.0;
    return g_pts[idx].y;
}

WASM_EXPORT uint32_t svg_subpath_count(void) {
    return g_subpath_count;
}

WASM_EXPORT uint32_t svg_subpath_start(uint32_t idx) {
    if (idx >= g_subpath_count) return 0u;
    return g_subpaths[idx].start;
}

WASM_EXPORT uint32_t svg_subpath_len(uint32_t idx) {
    if (idx >= g_subpath_count) return 0u;
    return g_subpaths[idx].count;
}

WASM_EXPORT uint32_t svg_subpath_closed(uint32_t idx) {
    if (idx >= g_subpath_count) return 0u;
    return (uint32_t)g_subpaths[idx].closed;
}

WASM_EXPORT uint32_t svg_bbox_valid(void) {
    return (uint32_t)g_bbox.valid;
}

WASM_EXPORT double svg_bbox_min_x(void) { return g_bbox.min_x; }
WASM_EXPORT double svg_bbox_min_y(void) { return g_bbox.min_y; }
WASM_EXPORT double svg_bbox_max_x(void) { return g_bbox.max_x; }
WASM_EXPORT double svg_bbox_max_y(void) { return g_bbox.max_y; }
WASM_EXPORT double svg_bbox_width(void) { return g_bbox.valid ? (g_bbox.max_x - g_bbox.min_x) : 0.0; }
WASM_EXPORT double svg_bbox_height(void) { return g_bbox.valid ? (g_bbox.max_y - g_bbox.min_y) : 0.0; }
WASM_EXPORT double svg_last_length(void) { return g_last_length; }
