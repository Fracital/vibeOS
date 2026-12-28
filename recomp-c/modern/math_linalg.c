/*
 * Standalone 3D linear algebra core (DirectXMath / GLM compatible Vec2, Vec3,
 * Vec4, Quat, and Mat4x4) for wasm32-freestanding.
 *
 * Backs modern Windows d3d11 / d3d12 / d3dx9 transform, camera, and quaternion
 * math without libm or host imports.
 *
 * Origins and specifications:
 *   - Microsoft DirectXMath / D3DX9 matrix and quaternion conventions
 *     (left-handed and right-handed LookAt, Perspective, Orthographic).
 *   - GLM (OpenGL Mathematics) column-major storage and vector/quaternion ops.
 *   - Shoemake, K. (1985), "Animating Rotation with Quaternion Curves",
 *     Computer Graphics (SIGGRAPH '85), 19(3): 245-254 (SLERP, quat-to-mat4).
 *   - Exact 4x4 Laplace cofactor expansion via 2x2 sub-determinants for
 *     determinant and adjugate matrix inverse.
 *   - IEEE Std 754-2008 binary64 floating-point math with Cody-Waite split
 *     range reduction for sin/cos/tan, Newton-Raphson sqrt, and rational
 *     arctan/atan2/acos/asin (zero libm imports).
 *
 * Storage layout:
 *   - Matrices are column-major double[16]: element (row, col) is m[col*4+row].
 *     Translation resides at m[12], m[13], m[14]. Matrix-vector multiplication
 *     computes out = M * v for column vector v.
 *     Use la_mat4_transpose to convert between column-major and row-major.
 *   - Quaternions are stored as double[4] = { x, y, z, w }.
 *   - Vectors are stored as double[2], double[3], or double[4].
 *
 * Notes on standalone behavior:
 *   - Static buffers only (no heap, no large wasm32 stack frames).
 *   - Zero imports, zero libm dependencies, zero warnings, plain ASCII only.
 *   - Uses uint32_t/int32_t/double ABI types (no signed char exports).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Return codes ---- */

#define LA_OK           ((int32_t)0)
#define LA_ERR_ARG      ((int32_t)-1)
#define LA_ERR_ZERO_LEN ((int32_t)-2)
#define LA_ERR_SINGULAR ((int32_t)-3)

/* ---- Mathematical constants (binary64) ---- */

#define LA_PI       3.141592653589793238462643383279502884
#define LA_TWO_PI   6.283185307179586476925286766559005768
#define LA_HALF_PI  1.570796326794896619231321691639751442
#define LA_INV_PI_2 0.636619772367581343075535053490057448
#define LA_PI_6     0.523598775598298873077107230546583814
#define LA_SQRT3    1.732050807568877293527446341505872367
#define LA_TAN_PI12 0.267949192431122706472553658494127633 /* 2 - sqrt(3) */
#define LA_EPS      1e-12

/* Cody-Waite split constants for pi/2 */
#define LA_PIO2_HI  1.57079632673412561417      /* 0x3ff921fb54400000 */
#define LA_PIO2_MID 6.07710050630396597660e-11  /* 0x3dd0b4611a600000 */
#define LA_PIO2_LO  2.02226624879595063154e-21  /* 0x3ba3198a2e037073 */

/* ---- Static scratch buffers for host/JS convenience ---- */

static double g_vec_a[4];
static double g_vec_b[4];
static double g_vec_c[4];
static double g_vec_out[4];
static double g_quat_a[4];
static double g_quat_b[4];
static double g_quat_out[4];
static double g_mat_a[16];
static double g_mat_b[16];
static double g_mat_out[16];
static double g_mat_aux[16];

WASM_EXPORT uint32_t la_get_vec_a(void)      { return (uint32_t)(uintptr_t)g_vec_a; }
WASM_EXPORT uint32_t la_get_vec_b(void)      { return (uint32_t)(uintptr_t)g_vec_b; }
WASM_EXPORT uint32_t la_get_vec_c(void)      { return (uint32_t)(uintptr_t)g_vec_c; }
WASM_EXPORT uint32_t la_get_vec_out(void)    { return (uint32_t)(uintptr_t)g_vec_out; }
WASM_EXPORT uint32_t la_get_quat_a(void)     { return (uint32_t)(uintptr_t)g_quat_a; }
WASM_EXPORT uint32_t la_get_quat_b(void)     { return (uint32_t)(uintptr_t)g_quat_b; }
WASM_EXPORT uint32_t la_get_quat_out(void)   { return (uint32_t)(uintptr_t)g_quat_out; }
WASM_EXPORT uint32_t la_get_mat_a(void)      { return (uint32_t)(uintptr_t)g_mat_a; }
WASM_EXPORT uint32_t la_get_mat_b(void)      { return (uint32_t)(uintptr_t)g_mat_b; }
WASM_EXPORT uint32_t la_get_mat_out(void)    { return (uint32_t)(uintptr_t)g_mat_out; }
WASM_EXPORT uint32_t la_get_mat_aux(void)    { return (uint32_t)(uintptr_t)g_mat_aux; }

WASM_EXPORT uint32_t la_get_scratch_bytes(void) {
    return (uint32_t)((7u * 4u + 4u * 16u) * sizeof(double));
}

/* ---- Internal copy/zero helpers (no memcpy/memset imports) ---- */

INTERNAL void copy_f64(double *dst, const double *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; ++i) {
        dst[i] = src[i];
    }
}

INTERNAL void zero_f64(double *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; ++i) {
        dst[i] = 0.0;
    }
}

/* ---- Self-contained IEEE-754 binary64 math ---- */

WASM_EXPORT double la_bits_to_f64(uint64_t u) {
    union {
        uint64_t u;
        double d;
    } v;
    v.u = u;
    return v.d;
}

WASM_EXPORT uint64_t la_f64_to_bits(double d) {
    union {
        uint64_t u;
        double d;
    } v;
    v.d = d;
    return v.u;
}

INTERNAL double la_nan(void) {
    return la_bits_to_f64(0x7ff8000000000000ULL);
}

INTERNAL double la_inf(uint32_t neg) {
    return la_bits_to_f64(neg ? 0xfff0000000000000ULL : 0x7ff0000000000000ULL);
}

WASM_EXPORT int32_t la_isnan(double x) {
    uint64_t u = la_f64_to_bits(x);
    return ((u & 0x7ff0000000000000ULL) == 0x7ff0000000000000ULL) &&
           ((u & 0x000fffffffffffffULL) != 0ULL);
}

WASM_EXPORT int32_t la_isinf(double x) {
    uint64_t u = la_f64_to_bits(x);
    return (u & 0x7fffffffffffffffULL) == 0x7ff0000000000000ULL;
}

WASM_EXPORT double la_fabs(double x) {
    return la_bits_to_f64(la_f64_to_bits(x) & 0x7fffffffffffffffULL);
}

WASM_EXPORT double la_copysign(double x, double y) {
    uint64_t ux = la_f64_to_bits(x) & 0x7fffffffffffffffULL;
    uint64_t uy = la_f64_to_bits(y) & 0x8000000000000000ULL;
    return la_bits_to_f64(ux | uy);
}

WASM_EXPORT double la_min(double a, double b) {
    return (a < b) ? a : b;
}

WASM_EXPORT double la_max(double a, double b) {
    return (a > b) ? a : b;
}

WASM_EXPORT double la_clamp(double x, double lo, double hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

INTERNAL double la_round_nearest(double x) {
    if (la_fabs(x) >= 4503599627370496.0) { /* 2^52 */
        return x;
    }
    if (x >= 0.0) {
        int64_t i = (int64_t)(x + 0.5);
        return (double)i;
    }
    {
        int64_t i = (int64_t)(x - 0.5);
        return (double)i;
    }
}

WASM_EXPORT double la_sqrt(double x) {
    uint64_t u;
    int32_t exp;
    double m, y;
    int32_t i;

    if (la_isnan(x)) return x;
    if (x < 0.0) return la_nan();
    if (x == 0.0 || la_isinf(x)) return x;

    u = la_f64_to_bits(x);
    exp = (int32_t)((u >> 52) & 0x7ffu) - 1023;
    if (exp == -1023) {
        /* Normalize subnormal input into [1, 2) range. */
        x *= 18014398509481984.0; /* 2^54 */
        u = la_f64_to_bits(x);
        exp = (int32_t)((u >> 52) & 0x7ffu) - 1023 - 54;
    }

    m = la_bits_to_f64((u & 0x000fffffffffffffULL) | 0x3ff0000000000000ULL);
    if (exp & 1) {
        m *= 2.0;
        exp -= 1;
    }

    /* Initial linear estimate for m in [1, 4). */
    y = 0.5 * (m + 1.0);
    for (i = 0; i < 6; ++i) {
        y = 0.5 * (y + m / y);
    }

    /* Multiply by 2^(exp/2) via IEEE-754 exponent adjustment. */
    {
        int32_t half_exp = exp >> 1;
        uint64_t yu = la_f64_to_bits(y);
        int32_t yexp = (int32_t)((yu >> 52) & 0x7ffu) + half_exp;
        if (yexp <= 0) {
            return y * la_bits_to_f64((uint64_t)(1023 + half_exp) << 52);
        }
        return la_bits_to_f64((yu & 0x800fffffffffffffULL) |
                              ((uint64_t)yexp << 52));
    }
}

INTERNAL double la_sin_kernel(double x) {
    /* Odd Taylor polynomial on [-pi/4, pi/4], full binary64 accuracy (< 1e-16). */
    double x2 = x * x;
    double p = -1.0 / 355687428096000.0;        /* -1/17! */
    p = p * x2 + 1.0 / 1307674368000.0;         /* +1/15! */
    p = p * x2 - 1.0 / 6227020800.0;            /* -1/13! */
    p = p * x2 + 1.0 / 39916800.0;              /* +1/11! */
    p = p * x2 - 1.0 / 362880.0;                /* -1/9!  */
    p = p * x2 + 1.0 / 5040.0;                  /* +1/7!  */
    p = p * x2 - 1.0 / 120.0;                   /* -1/5!  */
    p = p * x2 + 1.0 / 6.0;                     /* +1/3!  */
    return x - x * x2 * p;
}

INTERNAL double la_cos_kernel(double x) {
    /* Even Taylor polynomial on [-pi/4, pi/4], full binary64 accuracy (< 1e-16). */
    double x2 = x * x;
    double p = 1.0 / 20922789888000.0;          /* +1/16! */
    p = p * x2 - 1.0 / 87178291200.0;           /* -1/14! */
    p = p * x2 + 1.0 / 479001600.0;             /* +1/12! */
    p = p * x2 - 1.0 / 3628800.0;               /* -1/10! */
    p = p * x2 + 1.0 / 40320.0;                 /* +1/8!  */
    p = p * x2 - 1.0 / 720.0;                   /* -1/6!  */
    p = p * x2 + 1.0 / 24.0;                    /* +1/4!  */
    return 1.0 - 0.5 * x2 + x2 * x2 * p;
}

INTERNAL int32_t la_reduce_pio2(double x, double *r_out) {
    /* Cody-Waite reduction modulo 2*pi using 3-part pi/2. */
    double k_f = la_round_nearest(x * LA_INV_PI_2);
    double r = ((x - k_f * LA_PIO2_HI) - k_f * LA_PIO2_MID) - k_f * LA_PIO2_LO;
    int64_t k = (int64_t)k_f;
    *r_out = r;
    return (int32_t)(k & 3);
}

WASM_EXPORT double la_sin(double x) {
    double r;
    int32_t q;
    if (la_isnan(x) || la_isinf(x)) return la_nan();
    if (x == 0.0) return x;
    q = la_reduce_pio2(x, &r);
    switch (q) {
        case 0:  return  la_sin_kernel(r);
        case 1:  return  la_cos_kernel(r);
        case 2:  return -la_sin_kernel(r);
        default: return -la_cos_kernel(r);
    }
}

WASM_EXPORT double la_cos(double x) {
    double r;
    int32_t q;
    if (la_isnan(x) || la_isinf(x)) return la_nan();
    if (x == 0.0) return 1.0;
    q = la_reduce_pio2(x, &r);
    switch (q) {
        case 0:  return  la_cos_kernel(r);
        case 1:  return -la_sin_kernel(r);
        case 2:  return -la_cos_kernel(r);
        default: return  la_sin_kernel(r);
    }
}

WASM_EXPORT double la_tan(double x) {
    double s = la_sin(x);
    double c = la_cos(x);
    if (la_isnan(s) || la_isnan(c)) return la_nan();
    if (c == 0.0) return la_inf((la_f64_to_bits(s) >> 63) != 0u);
    return s / c;
}

INTERNAL double la_atan_unit(double x) {
    /*
     * Argument reduction onto [0, tan(pi/12)] = [0, 2 - sqrt(3)] where
     * the odd Taylor series converges to < 1e-16 in 11 terms.
     */
    double ax = la_fabs(x);
    int32_t invert = 0;
    int32_t shift = 0;
    double y, y2, res;

    if (ax > 1.0) {
        ax = 1.0 / ax;
        invert = 1;
    }
    if (ax > LA_TAN_PI12) {
        ax = (ax * LA_SQRT3 - 1.0) / (LA_SQRT3 + ax);
        shift = 1;
    }

    y = ax;
    y2 = y * y;
    /* Odd polynomial sum_{k=0}^{10} (-1)^k * y^(2k+1) / (2k+1) via Horner. */
    res = -1.0 / 21.0;
    res = res * y2 + 1.0 / 19.0;
    res = res * y2 - 1.0 / 17.0;
    res = res * y2 + 1.0 / 15.0;
    res = res * y2 - 1.0 / 13.0;
    res = res * y2 + 1.0 / 11.0;
    res = res * y2 - 1.0 / 9.0;
    res = res * y2 + 1.0 / 7.0;
    res = res * y2 - 1.0 / 5.0;
    res = res * y2 + 1.0 / 3.0;
    res = res * y2;
    res = y - y * res;

    if (shift) {
        res += LA_PI_6;
    }
    if (invert) {
        res = LA_HALF_PI - res;
    }
    return (x < 0.0) ? -res : res;
}

WASM_EXPORT double la_atan(double x) {
    if (la_isnan(x)) return x;
    if (la_isinf(x)) return (x < 0.0) ? -LA_HALF_PI : LA_HALF_PI;
    return la_atan_unit(x);
}

WASM_EXPORT double la_atan2(double y, double x) {
    if (la_isnan(x) || la_isnan(y)) return la_nan();
    if (x > 0.0) {
        return la_atan_unit(y / x);
    }
    if (x < 0.0) {
        if (y >= 0.0) {
            return la_atan_unit(y / x) + LA_PI;
        }
        return la_atan_unit(y / x) - LA_PI;
    }
    /* x == 0 */
    if (y > 0.0) return LA_HALF_PI;
    if (y < 0.0) return -LA_HALF_PI;
    return 0.0;
}

WASM_EXPORT double la_acos(double x) {
    if (la_isnan(x) || x < -1.0 || x > 1.0) return la_nan();
    if (x == 1.0) return 0.0;
    if (x == -1.0) return LA_PI;
    return la_atan2(la_sqrt(1.0 - x * x), x);
}

WASM_EXPORT double la_asin(double x) {
    if (la_isnan(x) || x < -1.0 || x > 1.0) return la_nan();
    if (x == 1.0) return LA_HALF_PI;
    if (x == -1.0) return -LA_HALF_PI;
    return la_atan2(x, la_sqrt(1.0 - x * x));
}

/* ---- Vec2 operations (double[2]) ---- */

WASM_EXPORT double la_vec2_dot(const double *a, const double *b) {
    return a[0] * b[0] + a[1] * b[1];
}

WASM_EXPORT double la_vec2_length_sq(const double *a) {
    return a[0] * a[0] + a[1] * a[1];
}

WASM_EXPORT double la_vec2_length(const double *a) {
    return la_sqrt(a[0] * a[0] + a[1] * a[1]);
}

WASM_EXPORT void la_vec2_add(const double *a, const double *b, double *out) {
    out[0] = a[0] + b[0];
    out[1] = a[1] + b[1];
}

WASM_EXPORT void la_vec2_sub(const double *a, const double *b, double *out) {
    out[0] = a[0] - b[0];
    out[1] = a[1] - b[1];
}

WASM_EXPORT void la_vec2_scale(const double *a, double s, double *out) {
    out[0] = a[0] * s;
    out[1] = a[1] * s;
}

WASM_EXPORT void la_vec2_lerp(const double *a, const double *b, double t, double *out) {
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
}

WASM_EXPORT int32_t la_vec2_normalize(const double *a, double *out) {
    double len = la_sqrt(a[0] * a[0] + a[1] * a[1]);
    if (len == 0.0 || la_isnan(len)) {
        out[0] = 0.0;
        out[1] = 0.0;
        return LA_ERR_ZERO_LEN;
    }
    double inv = 1.0 / len;
    out[0] = a[0] * inv;
    out[1] = a[1] * inv;
    return LA_OK;
}

/* ---- Vec3 operations (double[3]) ---- */

WASM_EXPORT void la_vec3_add(const double *a, const double *b, double *out) {
    out[0] = a[0] + b[0];
    out[1] = a[1] + b[1];
    out[2] = a[2] + b[2];
}

WASM_EXPORT void la_vec3_sub(const double *a, const double *b, double *out) {
    out[0] = a[0] - b[0];
    out[1] = a[1] - b[1];
    out[2] = a[2] - b[2];
}

WASM_EXPORT void la_vec3_scale(const double *a, double s, double *out) {
    out[0] = a[0] * s;
    out[1] = a[1] * s;
    out[2] = a[2] * s;
}

WASM_EXPORT double la_vec3_dot(const double *a, const double *b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

WASM_EXPORT void la_vec3_cross(const double *a, const double *b, double *out) {
    double x = a[1] * b[2] - a[2] * b[1];
    double y = a[2] * b[0] - a[0] * b[2];
    double z = a[0] * b[1] - a[1] * b[0];
    out[0] = x;
    out[1] = y;
    out[2] = z;
}

WASM_EXPORT double la_vec3_length_sq(const double *a) {
    return a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
}

WASM_EXPORT double la_vec3_length(const double *a) {
    return la_sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
}

WASM_EXPORT double la_vec3_distance(const double *a, const double *b) {
    double dx = a[0] - b[0];
    double dy = a[1] - b[1];
    double dz = a[2] - b[2];
    return la_sqrt(dx * dx + dy * dy + dz * dz);
}

WASM_EXPORT int32_t la_vec3_normalize(const double *a, double *out) {
    double len = la_sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
    if (len == 0.0 || la_isnan(len)) {
        out[0] = 0.0;
        out[1] = 0.0;
        out[2] = 0.0;
        return LA_ERR_ZERO_LEN;
    }
    double inv = 1.0 / len;
    out[0] = a[0] * inv;
    out[1] = a[1] * inv;
    out[2] = a[2] * inv;
    return LA_OK;
}

WASM_EXPORT void la_vec3_lerp(const double *a, const double *b, double t, double *out) {
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    out[2] = a[2] + (b[2] - a[2]) * t;
}

WASM_EXPORT void la_vec3_reflect(const double *v, const double *n, double *out) {
    /* r = v - 2 * dot(v, n) * n (assumes n is unit length). */
    double d = 2.0 * (v[0] * n[0] + v[1] * n[1] + v[2] * n[2]);
    out[0] = v[0] - d * n[0];
    out[1] = v[1] - d * n[1];
    out[2] = v[2] - d * n[2];
}

WASM_EXPORT int32_t la_vec3_project(const double *v, const double *onto, double *out) {
    double denom = onto[0] * onto[0] + onto[1] * onto[1] + onto[2] * onto[2];
    if (denom == 0.0 || la_isnan(denom)) {
        out[0] = 0.0;
        out[1] = 0.0;
        out[2] = 0.0;
        return LA_ERR_ZERO_LEN;
    }
    double s = (v[0] * onto[0] + v[1] * onto[1] + v[2] * onto[2]) / denom;
    out[0] = onto[0] * s;
    out[1] = onto[1] * s;
    out[2] = onto[2] * s;
    return LA_OK;
}

WASM_EXPORT void la_vec3_min(const double *a, const double *b, double *out) {
    out[0] = la_min(a[0], b[0]);
    out[1] = la_min(a[1], b[1]);
    out[2] = la_min(a[2], b[2]);
}

WASM_EXPORT void la_vec3_max(const double *a, const double *b, double *out) {
    out[0] = la_max(a[0], b[0]);
    out[1] = la_max(a[1], b[1]);
    out[2] = la_max(a[2], b[2]);
}

/* ---- Vec4 operations (double[4]) ---- */

WASM_EXPORT void la_vec4_add(const double *a, const double *b, double *out) {
    out[0] = a[0] + b[0];
    out[1] = a[1] + b[1];
    out[2] = a[2] + b[2];
    out[3] = a[3] + b[3];
}

WASM_EXPORT void la_vec4_sub(const double *a, const double *b, double *out) {
    out[0] = a[0] - b[0];
    out[1] = a[1] - b[1];
    out[2] = a[2] - b[2];
    out[3] = a[3] - b[3];
}

WASM_EXPORT void la_vec4_scale(const double *a, double s, double *out) {
    out[0] = a[0] * s;
    out[1] = a[1] * s;
    out[2] = a[2] * s;
    out[3] = a[3] * s;
}

WASM_EXPORT double la_vec4_dot(const double *a, const double *b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}

WASM_EXPORT double la_vec4_length_sq(const double *a) {
    return a[0] * a[0] + a[1] * a[1] + a[2] * a[2] + a[3] * a[3];
}

WASM_EXPORT double la_vec4_length(const double *a) {
    return la_sqrt(la_vec4_length_sq(a));
}

WASM_EXPORT int32_t la_vec4_normalize(const double *a, double *out) {
    double len = la_sqrt(la_vec4_length_sq(a));
    if (len == 0.0 || la_isnan(len)) {
        zero_f64(out, 4u);
        return LA_ERR_ZERO_LEN;
    }
    double inv = 1.0 / len;
    out[0] = a[0] * inv;
    out[1] = a[1] * inv;
    out[2] = a[2] * inv;
    out[3] = a[3] * inv;
    return LA_OK;
}

WASM_EXPORT void la_vec4_lerp(const double *a, const double *b, double t, double *out) {
    out[0] = a[0] + (b[0] - a[0]) * t;
    out[1] = a[1] + (b[1] - a[1]) * t;
    out[2] = a[2] + (b[2] - a[2]) * t;
    out[3] = a[3] + (b[3] - a[3]) * t;
}

/* ---- Quaternion operations (double[4] = { x, y, z, w }) ---- */

WASM_EXPORT void la_quat_identity(double *out) {
    out[0] = 0.0;
    out[1] = 0.0;
    out[2] = 0.0;
    out[3] = 1.0;
}

WASM_EXPORT double la_quat_dot(const double *a, const double *b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}

WASM_EXPORT double la_quat_norm_sq(const double *q) {
    return q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3];
}

WASM_EXPORT double la_quat_length(const double *q) {
    return la_sqrt(la_quat_norm_sq(q));
}

WASM_EXPORT int32_t la_quat_normalize(const double *q, double *out) {
    double len = la_sqrt(la_quat_norm_sq(q));
    if (len == 0.0 || la_isnan(len)) {
        la_quat_identity(out);
        return LA_ERR_ZERO_LEN;
    }
    double inv = 1.0 / len;
    out[0] = q[0] * inv;
    out[1] = q[1] * inv;
    out[2] = q[2] * inv;
    out[3] = q[3] * inv;
    return LA_OK;
}

WASM_EXPORT void la_quat_mul(const double *a, const double *b, double *out) {
    double x = a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1];
    double y = a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0];
    double z = a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3];
    double w = a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2];
    out[0] = x;
    out[1] = y;
    out[2] = z;
    out[3] = w;
}

WASM_EXPORT void la_quat_conjugate(const double *q, double *out) {
    out[0] = -q[0];
    out[1] = -q[1];
    out[2] = -q[2];
    out[3] =  q[3];
}

WASM_EXPORT int32_t la_quat_inverse(const double *q, double *out) {
    double n2 = la_quat_norm_sq(q);
    if (n2 == 0.0 || la_isnan(n2)) {
        la_quat_identity(out);
        return LA_ERR_ZERO_LEN;
    }
    double inv = 1.0 / n2;
    out[0] = -q[0] * inv;
    out[1] = -q[1] * inv;
    out[2] = -q[2] * inv;
    out[3] =  q[3] * inv;
    return LA_OK;
}

WASM_EXPORT int32_t la_quat_from_axis_angle(const double *axis, double angle_rad, double *out) {
    double ax[3];
    if (la_vec3_normalize(axis, ax) != LA_OK) {
        la_quat_identity(out);
        return LA_ERR_ZERO_LEN;
    }
    double half = 0.5 * angle_rad;
    double s = la_sin(half);
    double c = la_cos(half);
    out[0] = ax[0] * s;
    out[1] = ax[1] * s;
    out[2] = ax[2] * s;
    out[3] = c;
    return LA_OK;
}

WASM_EXPORT void la_quat_from_euler(double pitch_x, double yaw_y, double roll_z, double *out) {
    /*
     * Tait-Bryan intrinsic ZYX (extrinsic XYZ): q = qz(roll) * qy(yaw) * qx(pitch).
     */
    double hx = 0.5 * pitch_x;
    double hy = 0.5 * yaw_y;
    double hz = 0.5 * roll_z;
    double cx = la_cos(hx), sx = la_sin(hx);
    double cy = la_cos(hy), sy = la_sin(hy);
    double cz = la_cos(hz), sz = la_sin(hz);

    out[0] = sx * cy * cz - cx * sy * sz;
    out[1] = cx * sy * cz + sx * cy * sz;
    out[2] = cx * cy * sz - sx * sy * cz;
    out[3] = cx * cy * cz + sx * sy * sz;
}

WASM_EXPORT void la_quat_to_mat4(const double *q, double *out) {
    double qn[4];
    double x, y, z, w;
    double xx, yy, zz, xy, xz, yz, wx, wy, wz;

    la_quat_normalize(q, qn);
    x = qn[0];
    y = qn[1];
    z = qn[2];
    w = qn[3];

    xx = x * x; yy = y * y; zz = z * z;
    xy = x * y; xz = x * z; yz = y * z;
    wx = w * x; wy = w * y; wz = w * z;

    /* Column-major */
    out[0]  = 1.0 - 2.0 * (yy + zz);
    out[1]  = 2.0 * (xy + wz);
    out[2]  = 2.0 * (xz - wy);
    out[3]  = 0.0;

    out[4]  = 2.0 * (xy - wz);
    out[5]  = 1.0 - 2.0 * (xx + zz);
    out[6]  = 2.0 * (yz + wx);
    out[7]  = 0.0;

    out[8]  = 2.0 * (xz + wy);
    out[9]  = 2.0 * (yz - wx);
    out[10] = 1.0 - 2.0 * (xx + yy);
    out[11] = 0.0;

    out[12] = 0.0;
    out[13] = 0.0;
    out[14] = 0.0;
    out[15] = 1.0;
}

WASM_EXPORT void la_quat_slerp(const double *a, const double *b, double t, double *out) {
    double qa[4], qb[4];
    double dot, theta, sin_theta, wa, wb;

    la_quat_normalize(a, qa);
    la_quat_normalize(b, qb);
    dot = la_quat_dot(qa, qb);

    /* Ensure shortest arc on S^3. */
    if (dot < 0.0) {
        dot = -dot;
        qb[0] = -qb[0];
        qb[1] = -qb[1];
        qb[2] = -qb[2];
        qb[3] = -qb[3];
    }

    if (dot > 1.0 - 1e-12) {
        /* Nearly identical: use normalized linear interpolation to avoid 0/0. */
        double tmp[4];
        tmp[0] = qa[0] + (qb[0] - qa[0]) * t;
        tmp[1] = qa[1] + (qb[1] - qa[1]) * t;
        tmp[2] = qa[2] + (qb[2] - qa[2]) * t;
        tmp[3] = qa[3] + (qb[3] - qa[3]) * t;
        la_quat_normalize(tmp, out);
        return;
    }

    dot = la_clamp(dot, -1.0, 1.0);
    theta = la_acos(dot);
    sin_theta = la_sin(theta);
    wa = la_sin((1.0 - t) * theta) / sin_theta;
    wb = la_sin(t * theta) / sin_theta;

    out[0] = wa * qa[0] + wb * qb[0];
    out[1] = wa * qa[1] + wb * qb[1];
    out[2] = wa * qa[2] + wb * qb[2];
    out[3] = wa * qa[3] + wb * qb[3];
}

WASM_EXPORT void la_quat_rotate_vec3(const double *q, const double *v, double *out) {
    /*
     * Fast rotation of v by unit quaternion q = (u, w):
     *   t = 2 * (u x v)
     *   v' = v + w * t + (u x t)
     */
    double u[3], t[3], c[3];
    u[0] = q[0];
    u[1] = q[1];
    u[2] = q[2];
    la_vec3_cross(u, v, t);
    t[0] *= 2.0;
    t[1] *= 2.0;
    t[2] *= 2.0;
    la_vec3_cross(u, t, c);
    out[0] = v[0] + q[3] * t[0] + c[0];
    out[1] = v[1] + q[3] * t[1] + c[1];
    out[2] = v[2] + q[3] * t[2] + c[2];
}

/* ---- Mat4x4 operations (column-major double[16]) ---- */

WASM_EXPORT void la_mat4_identity(double *out) {
    zero_f64(out, 16u);
    out[0]  = 1.0;
    out[5]  = 1.0;
    out[10] = 1.0;
    out[15] = 1.0;
}

WASM_EXPORT void la_mat4_copy(const double *src, double *out) {
    if (src != out) {
        copy_f64(out, src, 16u);
    }
}

WASM_EXPORT void la_mat4_mul(const double *a, const double *b, double *out) {
    double r[16];
    uint32_t col, row, k;
    for (col = 0u; col < 4u; ++col) {
        for (row = 0u; row < 4u; ++row) {
            double sum = 0.0;
            for (k = 0u; k < 4u; ++k) {
                sum += a[k * 4u + row] * b[col * 4u + k];
            }
            r[col * 4u + row] = sum;
        }
    }
    copy_f64(out, r, 16u);
}

WASM_EXPORT void la_mat4_transpose(const double *m, double *out) {
    double r[16];
    uint32_t col, row;
    for (col = 0u; col < 4u; ++col) {
        for (row = 0u; row < 4u; ++row) {
            r[col * 4u + row] = m[row * 4u + col];
        }
    }
    copy_f64(out, r, 16u);
}

WASM_EXPORT double la_mat4_determinant(const double *m) {
    /* Exact 4x4 determinant via 2x2 sub-determinant (Laplace) expansion. */
    double s0 = m[0]  * m[5]  - m[4]  * m[1];
    double s1 = m[0]  * m[6]  - m[4]  * m[2];
    double s2 = m[0]  * m[7]  - m[4]  * m[3];
    double s3 = m[1]  * m[6]  - m[5]  * m[2];
    double s4 = m[1]  * m[7]  - m[5]  * m[3];
    double s5 = m[2]  * m[7]  - m[6]  * m[3];

    double c5 = m[10] * m[15] - m[14] * m[11];
    double c4 = m[9]  * m[15] - m[13] * m[11];
    double c3 = m[9]  * m[14] - m[13] * m[10];
    double c2 = m[8]  * m[15] - m[12] * m[11];
    double c1 = m[8]  * m[14] - m[12] * m[10];
    double c0 = m[8]  * m[13] - m[12] * m[9];

    return s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0;
}

WASM_EXPORT int32_t la_mat4_inverse(const double *m, double *out) {
    /* Exact 4x4 inverse via adjugate / cofactor expansion. */
    double s0 = m[0]  * m[5]  - m[4]  * m[1];
    double s1 = m[0]  * m[6]  - m[4]  * m[2];
    double s2 = m[0]  * m[7]  - m[4]  * m[3];
    double s3 = m[1]  * m[6]  - m[5]  * m[2];
    double s4 = m[1]  * m[7]  - m[5]  * m[3];
    double s5 = m[2]  * m[7]  - m[6]  * m[3];

    double c5 = m[10] * m[15] - m[14] * m[11];
    double c4 = m[9]  * m[15] - m[13] * m[11];
    double c3 = m[9]  * m[14] - m[13] * m[10];
    double c2 = m[8]  * m[15] - m[12] * m[11];
    double c1 = m[8]  * m[14] - m[12] * m[10];
    double c0 = m[8]  * m[13] - m[12] * m[9];

    double det = s0 * c5 - s1 * c4 + s2 * c3 + s3 * c2 - s4 * c1 + s5 * c0;
    double inv_det;
    double r[16];

    if (det == 0.0 || la_isnan(det) || la_isinf(det)) {
        zero_f64(out, 16u);
        return LA_ERR_SINGULAR;
    }

    inv_det = 1.0 / det;

    /* Column 0 of adjugate */
    r[0]  = ( m[5] * c5 - m[6] * c4 + m[7] * c3) * inv_det;
    r[1]  = (-m[1] * c5 + m[2] * c4 - m[3] * c3) * inv_det;
    r[2]  = ( m[13] * s5 - m[14] * s4 + m[15] * s3) * inv_det;
    r[3]  = (-m[9]  * s5 + m[10] * s4 - m[11] * s3) * inv_det;

    /* Column 1 of adjugate */
    r[4]  = (-m[4] * c5 + m[6] * c2 - m[7] * c1) * inv_det;
    r[5]  = ( m[0] * c5 - m[2] * c2 + m[3] * c1) * inv_det;
    r[6]  = (-m[12] * s5 + m[14] * s2 - m[15] * s1) * inv_det;
    r[7]  = ( m[8]  * s5 - m[10] * s2 + m[11] * s1) * inv_det;

    /* Column 2 of adjugate */
    r[8]  = ( m[4] * c4 - m[5] * c2 + m[7] * c0) * inv_det;
    r[9]  = (-m[0] * c4 + m[1] * c2 - m[3] * c0) * inv_det;
    r[10] = ( m[12] * s4 - m[13] * s2 + m[15] * s0) * inv_det;
    r[11] = (-m[8]  * s4 + m[9]  * s2 - m[11] * s0) * inv_det;

    /* Column 3 of adjugate */
    r[12] = (-m[4] * c3 + m[5] * c1 - m[6] * c0) * inv_det;
    r[13] = ( m[0] * c3 - m[1] * c1 + m[2] * c0) * inv_det;
    r[14] = (-m[12] * s3 + m[13] * s1 - m[14] * s0) * inv_det;
    r[15] = ( m[8]  * s3 - m[9]  * s1 + m[10] * s0) * inv_det;

    copy_f64(out, r, 16u);
    return LA_OK;
}

WASM_EXPORT void la_mat4_translate(double tx, double ty, double tz, double *out) {
    la_mat4_identity(out);
    out[12] = tx;
    out[13] = ty;
    out[14] = tz;
}

WASM_EXPORT void la_mat4_scale(double sx, double sy, double sz, double *out) {
    zero_f64(out, 16u);
    out[0]  = sx;
    out[5]  = sy;
    out[10] = sz;
    out[15] = 1.0;
}

WASM_EXPORT void la_mat4_rotate_x(double angle_rad, double *out) {
    double c = la_cos(angle_rad);
    double s = la_sin(angle_rad);
    la_mat4_identity(out);
    out[5]  =  c;
    out[6]  =  s;
    out[9]  = -s;
    out[10] =  c;
}

WASM_EXPORT void la_mat4_rotate_y(double angle_rad, double *out) {
    double c = la_cos(angle_rad);
    double s = la_sin(angle_rad);
    la_mat4_identity(out);
    out[0]  =  c;
    out[2]  = -s;
    out[8]  =  s;
    out[10] =  c;
}

WASM_EXPORT void la_mat4_rotate_z(double angle_rad, double *out) {
    double c = la_cos(angle_rad);
    double s = la_sin(angle_rad);
    la_mat4_identity(out);
    out[0] =  c;
    out[1] =  s;
    out[4] = -s;
    out[5] =  c;
}

WASM_EXPORT int32_t la_mat4_rotate_axis_angle(const double *axis, double angle_rad, double *out) {
    double q[4];
    int32_t rc = la_quat_from_axis_angle(axis, angle_rad, q);
    if (rc != LA_OK) {
        la_mat4_identity(out);
        return rc;
    }
    la_quat_to_mat4(q, out);
    return LA_OK;
}

WASM_EXPORT void la_mat4_compose_trs(const double *t, const double *q_rot, const double *s, double *out) {
    /*
     * Compute M = T(t) * R(q_rot) * S(s) directly in column-major form.
     */
    double r[16];
    la_quat_to_mat4(q_rot, r);

    out[0]  = r[0] * s[0];
    out[1]  = r[1] * s[0];
    out[2]  = r[2] * s[0];
    out[3]  = 0.0;

    out[4]  = r[4] * s[1];
    out[5]  = r[5] * s[1];
    out[6]  = r[6] * s[1];
    out[7]  = 0.0;

    out[8]  = r[8]  * s[2];
    out[9]  = r[9]  * s[2];
    out[10] = r[10] * s[2];
    out[11] = 0.0;

    out[12] = t[0];
    out[13] = t[1];
    out[14] = t[2];
    out[15] = 1.0;
}

WASM_EXPORT int32_t la_mat4_look_at_rh(const double *eye, const double *center, const double *up, double *out) {
    double diff[3], f[3], s[3], u[3];
    la_vec3_sub(center, eye, diff);
    if (la_vec3_normalize(diff, f) != LA_OK) {
        la_mat4_identity(out);
        return LA_ERR_ZERO_LEN;
    }
    la_vec3_cross(f, up, s);
    if (la_vec3_normalize(s, s) != LA_OK) {
        la_mat4_identity(out);
        return LA_ERR_ZERO_LEN;
    }
    la_vec3_cross(s, f, u);

    out[0]  =  s[0];
    out[1]  =  u[0];
    out[2]  = -f[0];
    out[3]  =  0.0;

    out[4]  =  s[1];
    out[5]  =  u[1];
    out[6]  = -f[1];
    out[7]  =  0.0;

    out[8]  =  s[2];
    out[9]  =  u[2];
    out[10] = -f[2];
    out[11] =  0.0;

    out[12] = -la_vec3_dot(s, eye);
    out[13] = -la_vec3_dot(u, eye);
    out[14] =  la_vec3_dot(f, eye);
    out[15] =  1.0;
    return LA_OK;
}

WASM_EXPORT int32_t la_mat4_look_at_lh(const double *eye, const double *center, const double *up, double *out) {
    double diff[3], f[3], s[3], u[3];
    la_vec3_sub(center, eye, diff);
    if (la_vec3_normalize(diff, f) != LA_OK) {
        la_mat4_identity(out);
        return LA_ERR_ZERO_LEN;
    }
    la_vec3_cross(up, f, s);
    if (la_vec3_normalize(s, s) != LA_OK) {
        la_mat4_identity(out);
        return LA_ERR_ZERO_LEN;
    }
    la_vec3_cross(f, s, u);

    out[0]  = s[0];
    out[1]  = u[0];
    out[2]  = f[0];
    out[3]  = 0.0;

    out[4]  = s[1];
    out[5]  = u[1];
    out[6]  = f[1];
    out[7]  = 0.0;

    out[8]  = s[2];
    out[9]  = u[2];
    out[10] = f[2];
    out[11] = 0.0;

    out[12] = -la_vec3_dot(s, eye);
    out[13] = -la_vec3_dot(u, eye);
    out[14] = -la_vec3_dot(f, eye);
    out[15] =  1.0;
    return LA_OK;
}

WASM_EXPORT int32_t la_mat4_perspective_rh(double fovy_rad, double aspect, double znear, double zfar, double *out) {
    /* Right-handed OpenGL clip space: z in [-1, 1]. */
    double t, f;
    if (aspect == 0.0 || zfar == znear) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    t = la_tan(0.5 * fovy_rad);
    if (t == 0.0 || la_isnan(t)) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    f = 1.0 / t;
    zero_f64(out, 16u);
    out[0]  = f / aspect;
    out[5]  = f;
    out[10] = -(zfar + znear) / (zfar - znear);
    out[11] = -1.0;
    out[14] = -(2.0 * zfar * znear) / (zfar - znear);
    return LA_OK;
}

WASM_EXPORT int32_t la_mat4_perspective_rh_zo(double fovy_rad, double aspect, double znear, double zfar, double *out) {
    /* Right-handed Direct3D/Vulkan clip space: z in [0, 1]. */
    double t, f;
    if (aspect == 0.0 || zfar == znear) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    t = la_tan(0.5 * fovy_rad);
    if (t == 0.0 || la_isnan(t)) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    f = 1.0 / t;
    zero_f64(out, 16u);
    out[0]  = f / aspect;
    out[5]  = f;
    out[10] = -zfar / (zfar - znear);
    out[11] = -1.0;
    out[14] = -(zfar * znear) / (zfar - znear);
    return LA_OK;
}

WASM_EXPORT int32_t la_mat4_perspective_lh(double fovy_rad, double aspect, double znear, double zfar, double *out) {
    /* Left-handed Direct3D clip space: z in [0, 1]. */
    double t, f;
    if (aspect == 0.0 || zfar == znear) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    t = la_tan(0.5 * fovy_rad);
    if (t == 0.0 || la_isnan(t)) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    f = 1.0 / t;
    zero_f64(out, 16u);
    out[0]  = f / aspect;
    out[5]  = f;
    out[10] = zfar / (zfar - znear);
    out[11] = 1.0;
    out[14] = -(zfar * znear) / (zfar - znear);
    return LA_OK;
}

WASM_EXPORT int32_t la_mat4_ortho_rh(double left, double right, double bottom, double top,
                                     double znear, double zfar, double *out) {
    /* Right-handed OpenGL orthographic: z in [-1, 1]. */
    double rl = right - left;
    double tb = top - bottom;
    double fn = zfar - znear;
    if (rl == 0.0 || tb == 0.0 || fn == 0.0) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    zero_f64(out, 16u);
    out[0]  =  2.0 / rl;
    out[5]  =  2.0 / tb;
    out[10] = -2.0 / fn;
    out[12] = -(right + left) / rl;
    out[13] = -(top + bottom) / tb;
    out[14] = -(zfar + znear) / fn;
    out[15] =  1.0;
    return LA_OK;
}

WASM_EXPORT int32_t la_mat4_ortho_rh_zo(double left, double right, double bottom, double top,
                                        double znear, double zfar, double *out) {
    /* Right-handed Direct3D/Vulkan orthographic: z in [0, 1]. */
    double rl = right - left;
    double tb = top - bottom;
    double fn = zfar - znear;
    if (rl == 0.0 || tb == 0.0 || fn == 0.0) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    zero_f64(out, 16u);
    out[0]  =  2.0 / rl;
    out[5]  =  2.0 / tb;
    out[10] = -1.0 / fn;
    out[12] = -(right + left) / rl;
    out[13] = -(top + bottom) / tb;
    out[14] = -znear / fn;
    out[15] =  1.0;
    return LA_OK;
}

WASM_EXPORT int32_t la_mat4_ortho_lh(double left, double right, double bottom, double top,
                                     double znear, double zfar, double *out) {
    /* Left-handed Direct3D orthographic: z in [0, 1]. */
    double rl = right - left;
    double tb = top - bottom;
    double fn = zfar - znear;
    if (rl == 0.0 || tb == 0.0 || fn == 0.0) {
        zero_f64(out, 16u);
        return LA_ERR_ARG;
    }
    zero_f64(out, 16u);
    out[0]  =  2.0 / rl;
    out[5]  =  2.0 / tb;
    out[10] =  1.0 / fn;
    out[12] = -(right + left) / rl;
    out[13] = -(top + bottom) / tb;
    out[14] = -znear / fn;
    out[15] =  1.0;
    return LA_OK;
}

WASM_EXPORT void la_mat4_transform_vec4(const double *m, const double *v, double *out) {
    double x = m[0] * v[0] + m[4] * v[1] + m[8]  * v[2] + m[12] * v[3];
    double y = m[1] * v[0] + m[5] * v[1] + m[9]  * v[2] + m[13] * v[3];
    double z = m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * v[3];
    double w = m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * v[3];
    out[0] = x;
    out[1] = y;
    out[2] = z;
    out[3] = w;
}

WASM_EXPORT int32_t la_mat4_transform_point(const double *m, const double *p, double *out) {
    double x = m[0] * p[0] + m[4] * p[1] + m[8]  * p[2] + m[12];
    double y = m[1] * p[0] + m[5] * p[1] + m[9]  * p[2] + m[13];
    double z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
    double w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    if (w == 0.0 || la_isnan(w)) {
        out[0] = x;
        out[1] = y;
        out[2] = z;
        return LA_ERR_SINGULAR;
    }
    if (w != 1.0) {
        double inv_w = 1.0 / w;
        out[0] = x * inv_w;
        out[1] = y * inv_w;
        out[2] = z * inv_w;
    } else {
        out[0] = x;
        out[1] = y;
        out[2] = z;
    }
    return LA_OK;
}

WASM_EXPORT void la_mat4_transform_vector(const double *m, const double *v, double *out) {
    double x = m[0] * v[0] + m[4] * v[1] + m[8]  * v[2];
    double y = m[1] * v[0] + m[5] * v[1] + m[9]  * v[2];
    double z = m[2] * v[0] + m[6] * v[1] + m[10] * v[2];
    out[0] = x;
    out[1] = y;
    out[2] = z;
}

WASM_EXPORT double la_mat4_max_abs_diff(const double *a, const double *b) {
    double best = 0.0;
    uint32_t i;
    for (i = 0u; i < 16u; ++i) {
        double d = la_fabs(a[i] - b[i]);
        if (d > best) best = d;
    }
    return best;
}

WASM_EXPORT int32_t la_mat4_is_identity(const double *m, double eps) {
    uint32_t i;
    for (i = 0u; i < 16u; ++i) {
        double target = (i == 0u || i == 5u || i == 10u || i == 15u) ? 1.0 : 0.0;
        if (la_fabs(m[i] - target) > eps) {
            return 0;
        }
    }
    return 1;
}
