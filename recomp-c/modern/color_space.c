/*
 * Standalone wasm32 W3C / IEC 61966-2-1 color-space conversion, Porter-Duff
 * SrcOver alpha compositing, CSS hex parser/formatter, and WCAG 2.1 contrast
 * ratio core (backing d2d1.dll / icm32.dll).
 *
 * Specifications implemented:
 * - IEC 61966-2-1 sRGB <-> linear RGB piecewise transfer function
 * - W3C CSS Color 4 RGB <-> HSL and RGB <-> HSV conversions
 * - RGB <-> CMYK conversion (with exact black-key handling)
 * - sRGB <-> CIE XYZ (D65, 2-degree observer) <-> CIELAB (D65)
 * - sRGB <-> OKLab / OKLCH (Bjorn Ottosson matrices)
 * - CIE76 Delta-E color difference
 * - WCAG 2.1 relative luminance, contrast ratio, and AA/AAA check helpers
 * - CSS hex color parser and formatter (#rgb, #rgba, #rrggbb, #rrggbbaa)
 * - Porter-Duff SrcOver RGBA alpha compositing (straight and premultiplied)
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Self-contained IEEE-754 double math (cbrt, ln, exp, pow, sin, cos, atan, atan2)
 *   so zero libm imports are emitted.
 * - Static scratch buffers only (64 KiB wasm32 stack limit).
 * - No signed char ABI parameters (uint8_t / BYTE only).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and constants ---- */

#define CS_ABI_VERSION  0x00010000u
#define CS_IO_BUF_SIZE  16384u
#define CS_HEX_BUF_SIZE 16u

#define CS_OK           0
#define CS_ERR_NULL     -1
#define CS_ERR_LENGTH   -2
#define CS_ERR_HEX      -3
#define CS_ERR_RANGE    -4

#define CS_PI           3.14159265358979323846
#define CS_TWO_PI       6.28318530717958647692
#define CS_HALF_PI      1.57079632679489661923
#define CS_INV_PI       0.31830988618379067154
#define CS_DEG_TO_RAD   0.01745329251994329577
#define CS_RAD_TO_DEG   57.29577951308232087680
#define CS_LN2          0.69314718055994530942
#define CS_INV_LN2      1.44269504088896340736
#define CS_SQRT2        1.41421356237309504880
#define CS_INV_SQRT2    0.70710678118654752440

/* CIE 1931 2-degree D65 white point (Y = 1.0) */
#define CS_D65_X        0.95047
#define CS_D65_Y        1.00000
#define CS_D65_Z        1.08883

/* CIE L*a*b* exact rational constants */
#define CS_LAB_DELTA    (6.0 / 29.0)
#define CS_LAB_EPSILON  (216.0 / 24389.0)
#define CS_LAB_KAPPA    (24389.0 / 27.0)

/* ---- Static buffers ---- */

static double   cs_out[4];
static uint32_t cs_u8_out[4];
static BYTE     cs_hex_buf[CS_HEX_BUF_SIZE];
static uint32_t cs_hex_len;
static BYTE     cs_io_buf[CS_IO_BUF_SIZE];

/* ---- ABI and buffer accessors ---- */

WASM_EXPORT uint32_t cs_abi_version(void) {
    return CS_ABI_VERSION;
}

WASM_EXPORT double cs_get_out(uint32_t idx) {
    if (idx >= 4u) {
        return 0.0;
    }
    return cs_out[idx];
}

WASM_EXPORT uint32_t cs_get_u8_out(uint32_t idx) {
    if (idx >= 4u) {
        return 0u;
    }
    return cs_u8_out[idx];
}

WASM_EXPORT BYTE *cs_get_hex_ptr(void) {
    return cs_hex_buf;
}

WASM_EXPORT uint32_t cs_get_hex_len(void) {
    return cs_hex_len;
}

WASM_EXPORT BYTE *cs_get_io_ptr(void) {
    return cs_io_buf;
}

WASM_EXPORT uint32_t cs_get_io_size(void) {
    return CS_IO_BUF_SIZE;
}

/* ---- Internal IEEE-754 double math (zero libm imports) ---- */

static uint64_t cs_f64_to_bits(double x) {
    union {
        double d;
        uint64_t u;
    } v;
    v.d = x;
    return v.u;
}

static double cs_bits_to_f64(uint64_t u) {
    union {
        uint64_t u;
        double d;
    } v;
    v.u = u;
    return v.d;
}

static double cs_fmin(double a, double b) {
    return (a < b) ? a : b;
}

static double cs_fmax(double a, double b) {
    return (a > b) ? a : b;
}

static double cs_clamp(double x, double lo, double hi) {
    if (x < lo) {
        return lo;
    }
    if (x > hi) {
        return hi;
    }
    return x;
}

static double cs_sqrt(double x) {
    if (x <= 0.0) {
        return 0.0;
    }
    return __builtin_sqrt(x);
}

static double cs_floor(double x) {
    return __builtin_floor(x);
}

static double cs_ldexp(double x, int32_t exp) {
    if (x == 0.0) {
        return x;
    }
    while (exp > 512) {
        x *= cs_bits_to_f64(((uint64_t)(1023 + 512)) << 52);
        exp -= 512;
    }
    while (exp < -512) {
        x *= cs_bits_to_f64(((uint64_t)(1023 - 512)) << 52);
        exp += 512;
    }
    if (exp >= -1022 && exp <= 1023) {
        return x * cs_bits_to_f64(((uint64_t)(1023 + exp)) << 52);
    }
    return 0.0;
}

static double cs_frexp_norm(double x, int32_t *out_exp) {
    uint64_t bits = cs_f64_to_bits(x);
    int32_t biased = (int32_t)((bits >> 52) & 0x7ffULL);
    int32_t e = 0;

    if (x == 0.0) {
        *out_exp = 0;
        return 0.0;
    }

    if (biased == 0) {
        /* Subnormal: scale up into normal range first. */
        x *= 18014398509481984.0; /* 2^54 */
        bits = cs_f64_to_bits(x);
        biased = (int32_t)((bits >> 52) & 0x7ffULL);
        e = -54;
    }

    e += biased - 1023;
    bits = (bits & 0x800fffffffffffffULL) | (1023ULL << 52);
    *out_exp = e;
    return cs_bits_to_f64(bits); /* in [1.0, 2.0) */
}

static double cs_wrap_deg(double deg) {
    double r = deg - 360.0 * cs_floor(deg / 360.0);
    if (r >= 360.0 || r < 0.0) {
        r = 0.0;
    }
    return r;
}

static uint32_t cs_round_u8(double x) {
    double c = cs_clamp(x, 0.0, 1.0);
    return (uint32_t)(c * 255.0 + 0.5);
}

/*
 * Cube root using IEEE-754 exponent division as initial guess followed by
 * 4 Halley iterations for full 53-bit double precision.
 */
static double cs_cbrt_impl(double x) {
    double neg = 1.0;
    double y;
    uint64_t bits;
    int32_t e;
    uint32_t i;

    if (x == 0.0) {
        return x;
    }
    if (x < 0.0) {
        neg = -1.0;
        x = -x;
    }

    bits = cs_f64_to_bits(x);
    if (((bits >> 52) & 0x7ffULL) == 0ULL) {
        x *= 18014398509481984.0; /* 2^54 */
        neg *= (1.0 / 262144.0);  /* 2^-18 */
        bits = cs_f64_to_bits(x);
    }

    e = (int32_t)((bits >> 52) & 0x7ffULL) - 1023;
    y = cs_bits_to_f64(((uint64_t)(1023 + e / 3)) << 52);

    /* Initial linear fit for mantissa in [0.5, 4.0] */
    {
        double m = x / (y * y * y);
        y *= 0.35 + 0.65 * m / (0.35 * m + 0.65);
    }

    /* Halley's method: y_{n+1} = y * (y^3 + 2x) / (2y^3 + x) */
    for (i = 0; i < 4u; i++) {
        double y3 = y * y * y;
        y = y * (y3 + 2.0 * x) / (2.0 * y3 + x);
    }

    return neg * y;
}

/*
 * Natural logarithm via range reduction to [sqrt(0.5), sqrt(2)] and
 * atanh series in t^2 up to t^19.
 */
static double cs_ln_impl(double x) {
    int32_t e;
    double m;
    double t;
    double t2;
    double p;

    if (x <= 0.0) {
        return -1.0e300;
    }

    m = cs_frexp_norm(x, &e); /* [1.0, 2.0) */
    if (m > CS_SQRT2) {
        m *= 0.5;
        e += 1;
    }

    t = (m - 1.0) / (m + 1.0);
    t2 = t * t;

    p = 1.0 / 19.0;
    p = p * t2 + 1.0 / 17.0;
    p = p * t2 + 1.0 / 15.0;
    p = p * t2 + 1.0 / 13.0;
    p = p * t2 + 1.0 / 11.0;
    p = p * t2 + 1.0 / 9.0;
    p = p * t2 + 1.0 / 7.0;
    p = p * t2 + 1.0 / 5.0;
    p = p * t2 + 1.0 / 3.0;
    p = p * t2 + 1.0;

    return 2.0 * t * p + (double)e * CS_LN2;
}

/*
 * Exponential via range reduction x = k * ln(2) + r (|r| <= ln(2)/2) and
 * degree-13 Horner polynomial.
 */
static double cs_exp_impl(double x) {
    int32_t k;
    double r;
    double p;

    if (x > 709.0) {
        return 1.7976931348623157e+308;
    }
    if (x < -745.0) {
        return 0.0;
    }

    k = (int32_t)cs_floor(x * CS_INV_LN2 + 0.5);
    r = x - (double)k * CS_LN2;

    p = 1.0 / 6227020800.0; /* 1/13! */
    p = p * r + 1.0 / 479001600.0;
    p = p * r + 1.0 / 39916800.0;
    p = p * r + 1.0 / 3628800.0;
    p = p * r + 1.0 / 362880.0;
    p = p * r + 1.0 / 40320.0;
    p = p * r + 1.0 / 5040.0;
    p = p * r + 1.0 / 720.0;
    p = p * r + 1.0 / 120.0;
    p = p * r + 1.0 / 24.0;
    p = p * r + 1.0 / 6.0;
    p = p * r + 0.5;
    p = p * r + 1.0;
    p = p * r + 1.0;

    return cs_ldexp(p, k);
}

static double cs_pow_impl(double base, double exp) {
    if (exp == 0.0) {
        return 1.0;
    }
    if (exp == 1.0) {
        return base;
    }
    if (base == 0.0) {
        return (exp > 0.0) ? 0.0 : 1.0e300;
    }
    if (base == 1.0) {
        return 1.0;
    }
    if (base < 0.0) {
        return 0.0;
    }
    return cs_exp_impl(exp * cs_ln_impl(base));
}

/* Kernel sin/cos on |r| <= pi/4. */
static double cs_sin_kernel(double r) {
    double r2 = r * r;
    double p = -1.0 / 6227020800.0; /* -1/13! */
    p = p * r2 + 1.0 / 39916800.0;  /* +1/11! */
    p = p * r2 - 1.0 / 362880.0;    /* -1/9!  */
    p = p * r2 + 1.0 / 5040.0;      /* +1/7!  */
    p = p * r2 - 1.0 / 120.0;       /* -1/5!  */
    p = p * r2 + 1.0 / 6.0;         /* +1/3!  */
    return r - r * r2 * p;
}

static double cs_cos_kernel(double r) {
    double r2 = r * r;
    double p = 1.0 / 479001600.0;   /* +1/12! */
    p = p * r2 - 1.0 / 3628800.0;   /* -1/10! */
    p = p * r2 + 1.0 / 40320.0;     /* +1/8!  */
    p = p * r2 - 1.0 / 720.0;       /* -1/6!  */
    p = p * r2 + 1.0 / 24.0;        /* +1/4!  */
    p = p * r2 - 0.5;               /* -1/2!  */
    return 1.0 + r2 * p;
}

static double cs_sin_impl(double x) {
    int32_t q;
    double r;
    double s;

    q = (int32_t)cs_floor(x * (2.0 * CS_INV_PI) + 0.5);
    r = x - (double)q * CS_HALF_PI;

    switch (q & 3) {
        case 0: s = cs_sin_kernel(r); break;
        case 1: s = cs_cos_kernel(r); break;
        case 2: s = -cs_sin_kernel(r); break;
        default: s = -cs_cos_kernel(r); break;
    }
    return s;
}

static double cs_cos_impl(double x) {
    int32_t q;
    double r;
    double c;

    q = (int32_t)cs_floor(x * (2.0 * CS_INV_PI) + 0.5);
    r = x - (double)q * CS_HALF_PI;

    switch (q & 3) {
        case 0: c = cs_cos_kernel(r); break;
        case 1: c = -cs_sin_kernel(r); break;
        case 2: c = -cs_cos_kernel(r); break;
        default: c = cs_sin_kernel(r); break;
    }
    return c;
}

/*
 * Arctangent via reciprocal reduction + half-angle identity so |t| <= tan(pi/8)
 * (~0.4142), followed by degree-19 alternating polynomial in t^2.
 */
static double cs_atan_impl(double x) {
    double sign = 1.0;
    double recip = 0.0;
    double t;
    double t2;
    double p;

    if (x < 0.0) {
        sign = -1.0;
        x = -x;
    }
    if (x > 1.0) {
        recip = 1.0;
        x = 1.0 / x;
    }

    t = x / (1.0 + cs_sqrt(1.0 + x * x));
    t2 = t * t;

    p = -1.0 / 35.0;
    p = p * t2 + 1.0 / 33.0;
    p = p * t2 - 1.0 / 31.0;
    p = p * t2 + 1.0 / 29.0;
    p = p * t2 - 1.0 / 27.0;
    p = p * t2 + 1.0 / 25.0;
    p = p * t2 - 1.0 / 23.0;
    p = p * t2 + 1.0 / 21.0;
    p = p * t2 - 1.0 / 19.0;
    p = p * t2 + 1.0 / 17.0;
    p = p * t2 - 1.0 / 15.0;
    p = p * t2 + 1.0 / 13.0;
    p = p * t2 - 1.0 / 11.0;
    p = p * t2 + 1.0 / 9.0;
    p = p * t2 - 1.0 / 7.0;
    p = p * t2 + 1.0 / 5.0;
    p = p * t2 - 1.0 / 3.0;
    p = p * t2 + 1.0;

    p = 2.0 * t * p;
    if (recip > 0.0) {
        p = CS_HALF_PI - p;
    }
    return sign * p;
}

static double cs_atan2_impl(double y, double x) {
    if (x > 0.0) {
        return cs_atan_impl(y / x);
    }
    if (x < 0.0) {
        if (y >= 0.0) {
            return cs_atan_impl(y / x) + CS_PI;
        }
        return cs_atan_impl(y / x) - CS_PI;
    }
    if (y > 0.0) {
        return CS_HALF_PI;
    }
    if (y < 0.0) {
        return -CS_HALF_PI;
    }
    return 0.0;
}

/* ---- Exported self-contained math helpers ---- */

WASM_EXPORT double cs_math_cbrt(double x) {
    return cs_cbrt_impl(x);
}

WASM_EXPORT double cs_math_ln(double x) {
    return cs_ln_impl(x);
}

WASM_EXPORT double cs_math_exp(double x) {
    return cs_exp_impl(x);
}

WASM_EXPORT double cs_math_pow(double base, double exp) {
    return cs_pow_impl(base, exp);
}

WASM_EXPORT double cs_math_sin(double x) {
    return cs_sin_impl(x);
}

WASM_EXPORT double cs_math_cos(double x) {
    return cs_cos_impl(x);
}

WASM_EXPORT double cs_math_atan2(double y, double x) {
    return cs_atan2_impl(y, x);
}

/* ---- 1. sRGB <-> Linear RGB (exact IEC 61966-2-1 piecewise transfer) ---- */

static double cs_srgb_to_linear_impl(double c) {
    double neg = 1.0;
    if (c < 0.0) {
        neg = -1.0;
        c = -c;
    }
    if (c <= 0.04045) {
        return neg * (c / 12.92);
    }
    return neg * cs_pow_impl((c + 0.055) / 1.055, 2.4);
}

static double cs_linear_to_srgb_impl(double c) {
    double neg = 1.0;
    if (c < 0.0) {
        neg = -1.0;
        c = -c;
    }
    if (c <= 0.0031308) {
        return neg * (12.92 * c);
    }
    return neg * (1.055 * cs_pow_impl(c, 1.0 / 2.4) - 0.055);
}

WASM_EXPORT double cs_srgb_to_linear(double c) {
    return cs_srgb_to_linear_impl(c);
}

WASM_EXPORT double cs_linear_to_srgb(double c) {
    return cs_linear_to_srgb_impl(c);
}

WASM_EXPORT void cs_srgb_rgb_to_linear(double r, double g, double b) {
    cs_out[0] = cs_srgb_to_linear_impl(r);
    cs_out[1] = cs_srgb_to_linear_impl(g);
    cs_out[2] = cs_srgb_to_linear_impl(b);
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_linear_rgb_to_srgb(double r, double g, double b) {
    cs_out[0] = cs_linear_to_srgb_impl(r);
    cs_out[1] = cs_linear_to_srgb_impl(g);
    cs_out[2] = cs_linear_to_srgb_impl(b);
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_srgb_u8_to_linear(uint32_t r, uint32_t g, uint32_t b) {
    cs_out[0] = cs_srgb_to_linear_impl((double)(r & 0xffu) / 255.0);
    cs_out[1] = cs_srgb_to_linear_impl((double)(g & 0xffu) / 255.0);
    cs_out[2] = cs_srgb_to_linear_impl((double)(b & 0xffu) / 255.0);
    cs_out[3] = 1.0;
}

WASM_EXPORT uint32_t cs_linear_to_srgb_u8(double r, double g, double b) {
    uint32_t ru = cs_round_u8(cs_linear_to_srgb_impl(r));
    uint32_t gu = cs_round_u8(cs_linear_to_srgb_impl(g));
    uint32_t bu = cs_round_u8(cs_linear_to_srgb_impl(b));
    cs_u8_out[0] = ru;
    cs_u8_out[1] = gu;
    cs_u8_out[2] = bu;
    cs_u8_out[3] = 255u;
    return (ru << 16) | (gu << 8) | bu;
}

/* ---- 2. RGB <-> HSL (W3C CSS Color 4) ---- */

WASM_EXPORT void cs_rgb_to_hsl(double r, double g, double b) {
    double max_c = cs_fmax(r, cs_fmax(g, b));
    double min_c = cs_fmin(r, cs_fmin(g, b));
    double d = max_c - min_c;
    double l = 0.5 * (max_c + min_c);
    double h = 0.0;
    double s = 0.0;

    if (d > 1.0e-12) {
        if (l > 0.0 && l < 1.0) {
            s = (max_c - l) / cs_fmin(l, 1.0 - l);
        }
        if (max_c == r) {
            h = 60.0 * ((g - b) / d);
        } else if (max_c == g) {
            h = 60.0 * ((b - r) / d + 2.0);
        } else {
            h = 60.0 * ((r - g) / d + 4.0);
        }
        h = cs_wrap_deg(h);
    }

    cs_out[0] = h;
    cs_out[1] = cs_clamp(s, 0.0, 1.0);
    cs_out[2] = cs_clamp(l, 0.0, 1.0);
    cs_out[3] = 1.0;
}

static double cs_hsl_channel(double h, double s, double l, double n) {
    double k = (n + h / 30.0);
    double a;
    k = k - 12.0 * cs_floor(k / 12.0);
    a = s * cs_fmin(l, 1.0 - l);
    return l - a * cs_fmax(-1.0, cs_fmin(k - 3.0, cs_fmin(9.0 - k, 1.0)));
}

WASM_EXPORT void cs_hsl_to_rgb(double h, double s, double l) {
    double hw = cs_wrap_deg(h);
    double sc = cs_clamp(s, 0.0, 1.0);
    double lc = cs_clamp(l, 0.0, 1.0);

    cs_out[0] = cs_clamp(cs_hsl_channel(hw, sc, lc, 0.0), 0.0, 1.0);
    cs_out[1] = cs_clamp(cs_hsl_channel(hw, sc, lc, 8.0), 0.0, 1.0);
    cs_out[2] = cs_clamp(cs_hsl_channel(hw, sc, lc, 4.0), 0.0, 1.0);
    cs_out[3] = 1.0;
}

/* ---- 3. RGB <-> HSV ---- */

WASM_EXPORT void cs_rgb_to_hsv(double r, double g, double b) {
    double max_c = cs_fmax(r, cs_fmax(g, b));
    double min_c = cs_fmin(r, cs_fmin(g, b));
    double d = max_c - min_c;
    double h = 0.0;
    double s = 0.0;
    double v = max_c;

    if (max_c > 1.0e-12) {
        s = d / max_c;
    }
    if (d > 1.0e-12) {
        if (max_c == r) {
            h = 60.0 * ((g - b) / d);
        } else if (max_c == g) {
            h = 60.0 * ((b - r) / d + 2.0);
        } else {
            h = 60.0 * ((r - g) / d + 4.0);
        }
        h = cs_wrap_deg(h);
    }

    cs_out[0] = h;
    cs_out[1] = cs_clamp(s, 0.0, 1.0);
    cs_out[2] = cs_clamp(v, 0.0, 1.0);
    cs_out[3] = 1.0;
}

static double cs_hsv_channel(double h, double s, double v, double n) {
    double k = n + h / 60.0;
    k = k - 6.0 * cs_floor(k / 6.0);
    return v - v * s * cs_fmax(0.0, cs_fmin(k, cs_fmin(4.0 - k, 1.0)));
}

WASM_EXPORT void cs_hsv_to_rgb(double h, double s, double v) {
    double hw = cs_wrap_deg(h);
    double sc = cs_clamp(s, 0.0, 1.0);
    double vc = cs_clamp(v, 0.0, 1.0);

    cs_out[0] = cs_clamp(cs_hsv_channel(hw, sc, vc, 5.0), 0.0, 1.0);
    cs_out[1] = cs_clamp(cs_hsv_channel(hw, sc, vc, 3.0), 0.0, 1.0);
    cs_out[2] = cs_clamp(cs_hsv_channel(hw, sc, vc, 1.0), 0.0, 1.0);
    cs_out[3] = 1.0;
}

/* ---- 4. RGB <-> CMYK ---- */

WASM_EXPORT void cs_rgb_to_cmyk(double r, double g, double b) {
    double rc = cs_clamp(r, 0.0, 1.0);
    double gc = cs_clamp(g, 0.0, 1.0);
    double bc = cs_clamp(b, 0.0, 1.0);
    double k = 1.0 - cs_fmax(rc, cs_fmax(gc, bc));
    double inv;

    if (k >= 1.0 - 1.0e-12) {
        cs_out[0] = 0.0;
        cs_out[1] = 0.0;
        cs_out[2] = 0.0;
        cs_out[3] = 1.0;
        return;
    }

    inv = 1.0 / (1.0 - k);
    cs_out[0] = (1.0 - rc - k) * inv;
    cs_out[1] = (1.0 - gc - k) * inv;
    cs_out[2] = (1.0 - bc - k) * inv;
    cs_out[3] = k;
}

WASM_EXPORT void cs_cmyk_to_rgb(double c, double m, double y, double k) {
    double cc = cs_clamp(c, 0.0, 1.0);
    double mc = cs_clamp(m, 0.0, 1.0);
    double yc = cs_clamp(y, 0.0, 1.0);
    double kc = cs_clamp(k, 0.0, 1.0);
    double inv_k = 1.0 - kc;

    cs_out[0] = (1.0 - cc) * inv_k;
    cs_out[1] = (1.0 - mc) * inv_k;
    cs_out[2] = (1.0 - yc) * inv_k;
    cs_out[3] = 1.0;
}

/* ---- 5. sRGB <-> XYZ (D65) <-> CIELAB (D65) ---- */

static double cs_lab_f(double t) {
    if (t > CS_LAB_EPSILON) {
        return cs_cbrt_impl(t);
    }
    return (CS_LAB_KAPPA * t + 16.0) / 116.0;
}

static double cs_lab_f_inv(double t) {
    if (t > CS_LAB_DELTA) {
        return t * t * t;
    }
    return (116.0 * t - 16.0) / CS_LAB_KAPPA;
}

static void cs_srgb_to_xyz_impl(double r, double g, double b,
                                double *ox, double *oy, double *oz) {
    double lr = cs_srgb_to_linear_impl(r);
    double lg = cs_srgb_to_linear_impl(g);
    double lb = cs_srgb_to_linear_impl(b);

    *ox = 0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb;
    *oy = 0.2126729 * lr + 0.7151522 * lg + 0.0721750 * lb;
    *oz = 0.0193339 * lr + 0.1191920 * lg + 0.9503041 * lb;
}

static void cs_xyz_to_srgb_impl(double x, double y, double z,
                                double *or_, double *og, double *ob) {
    double lr =  3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
    double lg = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
    double lb =  0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

    *or_ = cs_linear_to_srgb_impl(lr);
    *og  = cs_linear_to_srgb_impl(lg);
    *ob  = cs_linear_to_srgb_impl(lb);
}

static void cs_xyz_to_lab_impl(double x, double y, double z,
                               double *ol, double *oa, double *ob) {
    double fx = cs_lab_f(x / CS_D65_X);
    double fy = cs_lab_f(y / CS_D65_Y);
    double fz = cs_lab_f(z / CS_D65_Z);

    *ol = 116.0 * fy - 16.0;
    *oa = 500.0 * (fx - fy);
    *ob = 200.0 * (fy - fz);
}

static void cs_lab_to_xyz_impl(double l, double a, double b,
                               double *ox, double *oy, double *oz) {
    double fy = (l + 16.0) / 116.0;
    double fx = fy + a / 500.0;
    double fz = fy - b / 200.0;

    *ox = CS_D65_X * cs_lab_f_inv(fx);
    *oy = CS_D65_Y * cs_lab_f_inv(fy);
    *oz = CS_D65_Z * cs_lab_f_inv(fz);
}

WASM_EXPORT void cs_srgb_to_xyz(double r, double g, double b) {
    double x, y, z;
    cs_srgb_to_xyz_impl(r, g, b, &x, &y, &z);
    cs_out[0] = x;
    cs_out[1] = y;
    cs_out[2] = z;
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_xyz_to_srgb(double x, double y, double z) {
    double r, g, b;
    cs_xyz_to_srgb_impl(x, y, z, &r, &g, &b);
    cs_out[0] = r;
    cs_out[1] = g;
    cs_out[2] = b;
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_xyz_to_lab(double x, double y, double z) {
    double l, a, b;
    cs_xyz_to_lab_impl(x, y, z, &l, &a, &b);
    cs_out[0] = l;
    cs_out[1] = a;
    cs_out[2] = b;
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_lab_to_xyz(double l, double a, double b) {
    double x, y, z;
    cs_lab_to_xyz_impl(l, a, b, &x, &y, &z);
    cs_out[0] = x;
    cs_out[1] = y;
    cs_out[2] = z;
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_srgb_to_lab(double r, double g, double b) {
    double x, y, z, l, a, lb;
    cs_srgb_to_xyz_impl(r, g, b, &x, &y, &z);
    cs_xyz_to_lab_impl(x, y, z, &l, &a, &lb);
    cs_out[0] = l;
    cs_out[1] = a;
    cs_out[2] = lb;
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_lab_to_srgb(double l, double a, double b) {
    double x, y, z, r, g, sb;
    cs_lab_to_xyz_impl(l, a, b, &x, &y, &z);
    cs_xyz_to_srgb_impl(x, y, z, &r, &g, &sb);
    cs_out[0] = r;
    cs_out[1] = g;
    cs_out[2] = sb;
    cs_out[3] = 1.0;
}

/* ---- 6. sRGB <-> OKLab / OKLCH (Bjorn Ottosson matrix) ---- */

static void cs_srgb_to_oklab_impl(double r, double g, double b,
                                  double *ol, double *oa, double *ob) {
    double lr = cs_srgb_to_linear_impl(r);
    double lg = cs_srgb_to_linear_impl(g);
    double lb = cs_srgb_to_linear_impl(b);

    double l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
    double m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
    double s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

    double l_ = cs_cbrt_impl(l);
    double m_ = cs_cbrt_impl(m);
    double s_ = cs_cbrt_impl(s);

    *ol = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
    *oa = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
    *ob = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
}

static void cs_oklab_to_srgb_impl(double L, double a, double b,
                                  double *or_, double *og, double *ob) {
    double l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    double m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    double s_ = L - 0.0894841775 * a - 1.2914855480 * b;

    double l = l_ * l_ * l_;
    double m = m_ * m_ * m_;
    double s = s_ * s_ * s_;

    double lr =  4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    double lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    double lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;

    *or_ = cs_linear_to_srgb_impl(lr);
    *og  = cs_linear_to_srgb_impl(lg);
    *ob  = cs_linear_to_srgb_impl(lb);
}

WASM_EXPORT void cs_srgb_to_oklab(double r, double g, double b) {
    double L, a, ob;
    cs_srgb_to_oklab_impl(r, g, b, &L, &a, &ob);
    cs_out[0] = L;
    cs_out[1] = a;
    cs_out[2] = ob;
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_oklab_to_srgb(double L, double a, double b) {
    double r, g, sb;
    cs_oklab_to_srgb_impl(L, a, b, &r, &g, &sb);
    cs_out[0] = r;
    cs_out[1] = g;
    cs_out[2] = sb;
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_oklab_to_oklch(double L, double a, double b) {
    double C = cs_sqrt(a * a + b * b);
    double H = 0.0;
    if (C > 1.0e-12) {
        H = cs_wrap_deg(cs_atan2_impl(b, a) * CS_RAD_TO_DEG);
    }
    cs_out[0] = L;
    cs_out[1] = C;
    cs_out[2] = H;
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_oklch_to_oklab(double L, double C, double H) {
    double rad = H * CS_DEG_TO_RAD;
    cs_out[0] = L;
    cs_out[1] = C * cs_cos_impl(rad);
    cs_out[2] = C * cs_sin_impl(rad);
    cs_out[3] = 1.0;
}

WASM_EXPORT void cs_srgb_to_oklch(double r, double g, double b) {
    double L, a, ob;
    cs_srgb_to_oklab_impl(r, g, b, &L, &a, &ob);
    cs_oklab_to_oklch(L, a, ob);
}

WASM_EXPORT void cs_oklch_to_srgb(double L, double C, double H) {
    double rad = H * CS_DEG_TO_RAD;
    double a = C * cs_cos_impl(rad);
    double b = C * cs_sin_impl(rad);
    double r, g, sb;
    cs_oklab_to_srgb_impl(L, a, b, &r, &g, &sb);
    cs_out[0] = r;
    cs_out[1] = g;
    cs_out[2] = sb;
    cs_out[3] = 1.0;
}

/* ---- 7. CIE76 Delta-E ---- */

WASM_EXPORT double cs_delta_e76_lab(double l1, double a1, double b1,
                                    double l2, double a2, double b2) {
    double dl = l1 - l2;
    double da = a1 - a2;
    double db = b1 - b2;
    return cs_sqrt(dl * dl + da * da + db * db);
}

WASM_EXPORT double cs_delta_e76_srgb(double r1, double g1, double b1,
                                     double r2, double g2, double b2) {
    double x1, y1, z1, l1, a1, lb1;
    double x2, y2, z2, l2, a2, lb2;

    cs_srgb_to_xyz_impl(r1, g1, b1, &x1, &y1, &z1);
    cs_xyz_to_lab_impl(x1, y1, z1, &l1, &a1, &lb1);

    cs_srgb_to_xyz_impl(r2, g2, b2, &x2, &y2, &z2);
    cs_xyz_to_lab_impl(x2, y2, z2, &l2, &a2, &lb2);

    return cs_delta_e76_lab(l1, a1, lb1, l2, a2, lb2);
}

/* ---- 8. WCAG 2.1 relative luminance and contrast ratio ---- */

static double cs_wcag_luminance_impl(double r, double g, double b) {
    double rl = cs_srgb_to_linear_impl(cs_clamp(r, 0.0, 1.0));
    double gl = cs_srgb_to_linear_impl(cs_clamp(g, 0.0, 1.0));
    double bl = cs_srgb_to_linear_impl(cs_clamp(b, 0.0, 1.0));
    return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
}

static double cs_wcag_contrast_from_lum(double l1, double l2) {
    double hi = (l1 > l2) ? l1 : l2;
    double lo = (l1 > l2) ? l2 : l1;
    return (hi + 0.05) / (lo + 0.05);
}

WASM_EXPORT double cs_wcag_luminance_srgb(double r, double g, double b) {
    return cs_wcag_luminance_impl(r, g, b);
}

WASM_EXPORT double cs_wcag_luminance_u8(uint32_t r, uint32_t g, uint32_t b) {
    return cs_wcag_luminance_impl((double)(r & 0xffu) / 255.0,
                                  (double)(g & 0xffu) / 255.0,
                                  (double)(b & 0xffu) / 255.0);
}

WASM_EXPORT double cs_wcag_contrast_srgb(double r1, double g1, double b1,
                                         double r2, double g2, double b2) {
    double l1 = cs_wcag_luminance_impl(r1, g1, b1);
    double l2 = cs_wcag_luminance_impl(r2, g2, b2);
    return cs_wcag_contrast_from_lum(l1, l2);
}

WASM_EXPORT double cs_wcag_contrast_u8(uint32_t r1, uint32_t g1, uint32_t b1,
                                       uint32_t r2, uint32_t g2, uint32_t b2) {
    double l1 = cs_wcag_luminance_u8(r1, g1, b1);
    double l2 = cs_wcag_luminance_u8(r2, g2, b2);
    return cs_wcag_contrast_from_lum(l1, l2);
}

WASM_EXPORT double cs_wcag_contrast_rgba32(uint32_t fg_rgba, uint32_t bg_rgba) {
    uint32_t fr = (fg_rgba >> 24) & 0xffu;
    uint32_t fg = (fg_rgba >> 16) & 0xffu;
    uint32_t fb = (fg_rgba >> 8) & 0xffu;
    uint32_t br = (bg_rgba >> 24) & 0xffu;
    uint32_t bg = (bg_rgba >> 16) & 0xffu;
    uint32_t bb = (bg_rgba >> 8) & 0xffu;
    return cs_wcag_contrast_u8(fr, fg, fb, br, bg, bb);
}

WASM_EXPORT uint32_t cs_wcag_aa_normal(double ratio) {
    return (ratio >= 4.5) ? 1u : 0u;
}

WASM_EXPORT uint32_t cs_wcag_aa_large(double ratio) {
    return (ratio >= 3.0) ? 1u : 0u;
}

WASM_EXPORT uint32_t cs_wcag_aaa_normal(double ratio) {
    return (ratio >= 7.0) ? 1u : 0u;
}

WASM_EXPORT uint32_t cs_wcag_aaa_large(double ratio) {
    return (ratio >= 4.5) ? 1u : 0u;
}

/* Returns 0: fail, 1: AA large, 2: AA normal / AAA large, 3: AAA normal. */
WASM_EXPORT uint32_t cs_wcag_level(double ratio) {
    if (ratio >= 7.0) {
        return 3u;
    }
    if (ratio >= 4.5) {
        return 2u;
    }
    if (ratio >= 3.0) {
        return 1u;
    }
    return 0u;
}

/* ---- 9. CSS hex parser and formatter (#rgb, #rgba, #rrggbb, #rrggbbaa) ---- */

static int32_t cs_hex_digit(BYTE ch) {
    if (ch >= (BYTE)'0' && ch <= (BYTE)'9') {
        return (int32_t)(ch - (BYTE)'0');
    }
    if (ch >= (BYTE)'a' && ch <= (BYTE)'f') {
        return (int32_t)(ch - (BYTE)'a') + 10;
    }
    if (ch >= (BYTE)'A' && ch <= (BYTE)'F') {
        return (int32_t)(ch - (BYTE)'A') + 10;
    }
    return -1;
}

static BYTE cs_hex_char(uint32_t nibble, uint32_t uppercase) {
    uint32_t v = nibble & 0x0fu;
    if (v < 10u) {
        return (BYTE)('0' + v);
    }
    return (BYTE)((uppercase ? 'A' : 'a') + (v - 10u));
}

WASM_EXPORT int32_t cs_parse_css_hex(const BYTE *src, uint32_t len, uint32_t *out_rgba) {
    uint32_t off = 0u;
    uint32_t n;
    uint32_t r = 0u, g = 0u, b = 0u, a = 255u;
    int32_t d0, d1, d2, d3, d4, d5, d6, d7;

    if (src == NULL) {
        return CS_ERR_NULL;
    }
    if (len > 0u && src[0] == (BYTE)'#') {
        off = 1u;
    }
    n = len - off;

    if (n == 3u) {
        d0 = cs_hex_digit(src[off + 0u]);
        d1 = cs_hex_digit(src[off + 1u]);
        d2 = cs_hex_digit(src[off + 2u]);
        if (d0 < 0 || d1 < 0 || d2 < 0) {
            return CS_ERR_HEX;
        }
        r = (uint32_t)(d0 * 17);
        g = (uint32_t)(d1 * 17);
        b = (uint32_t)(d2 * 17);
    } else if (n == 4u) {
        d0 = cs_hex_digit(src[off + 0u]);
        d1 = cs_hex_digit(src[off + 1u]);
        d2 = cs_hex_digit(src[off + 2u]);
        d3 = cs_hex_digit(src[off + 3u]);
        if (d0 < 0 || d1 < 0 || d2 < 0 || d3 < 0) {
            return CS_ERR_HEX;
        }
        r = (uint32_t)(d0 * 17);
        g = (uint32_t)(d1 * 17);
        b = (uint32_t)(d2 * 17);
        a = (uint32_t)(d3 * 17);
    } else if (n == 6u) {
        d0 = cs_hex_digit(src[off + 0u]);
        d1 = cs_hex_digit(src[off + 1u]);
        d2 = cs_hex_digit(src[off + 2u]);
        d3 = cs_hex_digit(src[off + 3u]);
        d4 = cs_hex_digit(src[off + 4u]);
        d5 = cs_hex_digit(src[off + 5u]);
        if (d0 < 0 || d1 < 0 || d2 < 0 || d3 < 0 || d4 < 0 || d5 < 0) {
            return CS_ERR_HEX;
        }
        r = (uint32_t)((d0 << 4) | d1);
        g = (uint32_t)((d2 << 4) | d3);
        b = (uint32_t)((d4 << 4) | d5);
    } else if (n == 8u) {
        d0 = cs_hex_digit(src[off + 0u]);
        d1 = cs_hex_digit(src[off + 1u]);
        d2 = cs_hex_digit(src[off + 2u]);
        d3 = cs_hex_digit(src[off + 3u]);
        d4 = cs_hex_digit(src[off + 4u]);
        d5 = cs_hex_digit(src[off + 5u]);
        d6 = cs_hex_digit(src[off + 6u]);
        d7 = cs_hex_digit(src[off + 7u]);
        if (d0 < 0 || d1 < 0 || d2 < 0 || d3 < 0 ||
            d4 < 0 || d5 < 0 || d6 < 0 || d7 < 0) {
            return CS_ERR_HEX;
        }
        r = (uint32_t)((d0 << 4) | d1);
        g = (uint32_t)((d2 << 4) | d3);
        b = (uint32_t)((d4 << 4) | d5);
        a = (uint32_t)((d6 << 4) | d7);
    } else {
        return CS_ERR_LENGTH;
    }

    cs_u8_out[0] = r;
    cs_u8_out[1] = g;
    cs_u8_out[2] = b;
    cs_u8_out[3] = a;
    if (out_rgba != NULL) {
        *out_rgba = (r << 24) | (g << 16) | (b << 8) | a;
    }
    return CS_OK;
}

WASM_EXPORT int32_t cs_parse_css_hex_io(uint32_t len) {
    uint32_t packed = 0u;
    if (len > CS_IO_BUF_SIZE) {
        return CS_ERR_LENGTH;
    }
    return cs_parse_css_hex(cs_io_buf, len, &packed);
}

WASM_EXPORT uint32_t cs_format_css_hex(uint32_t r, uint32_t g, uint32_t b,
                                       uint32_t a, uint32_t include_alpha,
                                       uint32_t uppercase) {
    uint32_t ru = r & 0xffu;
    uint32_t gu = g & 0xffu;
    uint32_t bu = b & 0xffu;
    uint32_t au = a & 0xffu;
    uint32_t pos = 0u;

    cs_hex_buf[pos++] = (BYTE)'#';
    cs_hex_buf[pos++] = cs_hex_char(ru >> 4, uppercase);
    cs_hex_buf[pos++] = cs_hex_char(ru, uppercase);
    cs_hex_buf[pos++] = cs_hex_char(gu >> 4, uppercase);
    cs_hex_buf[pos++] = cs_hex_char(gu, uppercase);
    cs_hex_buf[pos++] = cs_hex_char(bu >> 4, uppercase);
    cs_hex_buf[pos++] = cs_hex_char(bu, uppercase);
    if (include_alpha) {
        cs_hex_buf[pos++] = cs_hex_char(au >> 4, uppercase);
        cs_hex_buf[pos++] = cs_hex_char(au, uppercase);
    }
    cs_hex_buf[pos] = 0u;
    cs_hex_len = pos;
    return pos;
}

WASM_EXPORT uint32_t cs_format_css_hex_short(uint32_t r, uint32_t g, uint32_t b,
                                             uint32_t a, uint32_t uppercase) {
    uint32_t ru = r & 0xffu;
    uint32_t gu = g & 0xffu;
    uint32_t bu = b & 0xffu;
    uint32_t au = a & 0xffu;
    uint32_t pos = 0u;
    int can_short = ((ru & 0x0fu) == (ru >> 4)) &&
                    ((gu & 0x0fu) == (gu >> 4)) &&
                    ((bu & 0x0fu) == (bu >> 4)) &&
                    ((au & 0x0fu) == (au >> 4));

    if (!can_short) {
        return cs_format_css_hex(ru, gu, bu, au, (au != 255u) ? 1u : 0u, uppercase);
    }

    cs_hex_buf[pos++] = (BYTE)'#';
    cs_hex_buf[pos++] = cs_hex_char(ru >> 4, uppercase);
    cs_hex_buf[pos++] = cs_hex_char(gu >> 4, uppercase);
    cs_hex_buf[pos++] = cs_hex_char(bu >> 4, uppercase);
    if (au != 255u) {
        cs_hex_buf[pos++] = cs_hex_char(au >> 4, uppercase);
    }
    cs_hex_buf[pos] = 0u;
    cs_hex_len = pos;
    return pos;
}

WASM_EXPORT int32_t cs_format_css_hex_to(uint32_t r, uint32_t g, uint32_t b,
                                         uint32_t a, uint32_t include_alpha,
                                         uint32_t uppercase, BYTE *dst,
                                         uint32_t cap) {
    uint32_t need = include_alpha ? 10u : 8u;
    uint32_t len;
    uint32_t i;

    if (dst == NULL) {
        return CS_ERR_NULL;
    }
    if (cap < need) {
        return CS_ERR_LENGTH;
    }
    len = cs_format_css_hex(r, g, b, a, include_alpha, uppercase);
    for (i = 0u; i <= len; i++) {
        dst[i] = cs_hex_buf[i];
    }
    return (int32_t)len;
}

/* ---- 10. Porter-Duff SrcOver RGBA alpha compositing ---- */

WASM_EXPORT void cs_src_over_f64(double sr, double sg, double sb, double sa,
                                 double dr, double dg, double db, double da) {
    double s_a = cs_clamp(sa, 0.0, 1.0);
    double d_a = cs_clamp(da, 0.0, 1.0);
    double inv_sa = 1.0 - s_a;
    double out_a = s_a + d_a * inv_sa;

    if (out_a <= 1.0e-12) {
        cs_out[0] = 0.0;
        cs_out[1] = 0.0;
        cs_out[2] = 0.0;
        cs_out[3] = 0.0;
        return;
    }

    cs_out[0] = cs_clamp((sr * s_a + dr * d_a * inv_sa) / out_a, 0.0, 1.0);
    cs_out[1] = cs_clamp((sg * s_a + dg * d_a * inv_sa) / out_a, 0.0, 1.0);
    cs_out[2] = cs_clamp((sb * s_a + db * d_a * inv_sa) / out_a, 0.0, 1.0);
    cs_out[3] = cs_clamp(out_a, 0.0, 1.0);
}

WASM_EXPORT void cs_src_over_premul_f64(double sr, double sg, double sb, double sa,
                                        double dr, double dg, double db, double da) {
    double s_a = cs_clamp(sa, 0.0, 1.0);
    double d_a = cs_clamp(da, 0.0, 1.0);
    double inv_sa = 1.0 - s_a;

    cs_out[0] = cs_clamp(sr + dr * inv_sa, 0.0, 1.0);
    cs_out[1] = cs_clamp(sg + dg * inv_sa, 0.0, 1.0);
    cs_out[2] = cs_clamp(sb + db * inv_sa, 0.0, 1.0);
    cs_out[3] = cs_clamp(s_a + d_a * inv_sa, 0.0, 1.0);
}

WASM_EXPORT uint32_t cs_src_over_rgba32(uint32_t src_rgba, uint32_t dst_rgba) {
    double sr = (double)((src_rgba >> 24) & 0xffu) / 255.0;
    double sg = (double)((src_rgba >> 16) & 0xffu) / 255.0;
    double sb = (double)((src_rgba >> 8) & 0xffu) / 255.0;
    double sa = (double)(src_rgba & 0xffu) / 255.0;

    double dr = (double)((dst_rgba >> 24) & 0xffu) / 255.0;
    double dg = (double)((dst_rgba >> 16) & 0xffu) / 255.0;
    double db = (double)((dst_rgba >> 8) & 0xffu) / 255.0;
    double da = (double)(dst_rgba & 0xffu) / 255.0;

    double inv_sa = 1.0 - sa;
    double out_a = sa + da * inv_sa;
    uint32_t r, g, b, a;

    if (out_a <= 1.0e-12) {
        cs_u8_out[0] = 0u;
        cs_u8_out[1] = 0u;
        cs_u8_out[2] = 0u;
        cs_u8_out[3] = 0u;
        return 0u;
    }

    r = cs_round_u8((sr * sa + dr * da * inv_sa) / out_a);
    g = cs_round_u8((sg * sa + dg * da * inv_sa) / out_a);
    b = cs_round_u8((sb * sa + db * da * inv_sa) / out_a);
    a = cs_round_u8(out_a);

    cs_u8_out[0] = r;
    cs_u8_out[1] = g;
    cs_u8_out[2] = b;
    cs_u8_out[3] = a;
    return (r << 24) | (g << 16) | (b << 8) | a;
}

WASM_EXPORT uint32_t cs_src_over_premul_rgba32(uint32_t src_rgba, uint32_t dst_rgba) {
    uint32_t sr = (src_rgba >> 24) & 0xffu;
    uint32_t sg = (src_rgba >> 16) & 0xffu;
    uint32_t sb = (src_rgba >> 8) & 0xffu;
    uint32_t sa = src_rgba & 0xffu;

    uint32_t dr = (dst_rgba >> 24) & 0xffu;
    uint32_t dg = (dst_rgba >> 16) & 0xffu;
    uint32_t db = (dst_rgba >> 8) & 0xffu;
    uint32_t da = dst_rgba & 0xffu;

    uint32_t inv_sa = 255u - sa;
    uint32_t r = sr + (dr * inv_sa + 127u) / 255u;
    uint32_t g = sg + (dg * inv_sa + 127u) / 255u;
    uint32_t b = sb + (db * inv_sa + 127u) / 255u;
    uint32_t a = sa + (da * inv_sa + 127u) / 255u;

    if (r > 255u) { r = 255u; }
    if (g > 255u) { g = 255u; }
    if (b > 255u) { b = 255u; }
    if (a > 255u) { a = 255u; }

    cs_u8_out[0] = r;
    cs_u8_out[1] = g;
    cs_u8_out[2] = b;
    cs_u8_out[3] = a;
    return (r << 24) | (g << 16) | (b << 8) | a;
}

WASM_EXPORT int32_t cs_src_over_buf(BYTE *dst, const BYTE *src, uint32_t pixel_count) {
    uint32_t i;
    if (dst == NULL || src == NULL) {
        return CS_ERR_NULL;
    }
    for (i = 0u; i < pixel_count; i++) {
        uint32_t off = i * 4u;
        uint32_t s = ((uint32_t)src[off + 0u] << 24) |
                     ((uint32_t)src[off + 1u] << 16) |
                     ((uint32_t)src[off + 2u] << 8) |
                     (uint32_t)src[off + 3u];
        uint32_t d = ((uint32_t)dst[off + 0u] << 24) |
                     ((uint32_t)dst[off + 1u] << 16) |
                     ((uint32_t)dst[off + 2u] << 8) |
                     (uint32_t)dst[off + 3u];
        uint32_t o = cs_src_over_rgba32(s, d);
        dst[off + 0u] = (BYTE)((o >> 24) & 0xffu);
        dst[off + 1u] = (BYTE)((o >> 16) & 0xffu);
        dst[off + 2u] = (BYTE)((o >> 8) & 0xffu);
        dst[off + 3u] = (BYTE)(o & 0xffu);
    }
    return (int32_t)pixel_count;
}

WASM_EXPORT int32_t cs_src_over_premul_buf(BYTE *dst, const BYTE *src, uint32_t pixel_count) {
    uint32_t i;
    if (dst == NULL || src == NULL) {
        return CS_ERR_NULL;
    }
    for (i = 0u; i < pixel_count; i++) {
        uint32_t off = i * 4u;
        uint32_t s = ((uint32_t)src[off + 0u] << 24) |
                     ((uint32_t)src[off + 1u] << 16) |
                     ((uint32_t)src[off + 2u] << 8) |
                     (uint32_t)src[off + 3u];
        uint32_t d = ((uint32_t)dst[off + 0u] << 24) |
                     ((uint32_t)dst[off + 1u] << 16) |
                     ((uint32_t)dst[off + 2u] << 8) |
                     (uint32_t)dst[off + 3u];
        uint32_t o = cs_src_over_premul_rgba32(s, d);
        dst[off + 0u] = (BYTE)((o >> 24) & 0xffu);
        dst[off + 1u] = (BYTE)((o >> 16) & 0xffu);
        dst[off + 2u] = (BYTE)((o >> 8) & 0xffu);
        dst[off + 3u] = (BYTE)(o & 0xffu);
    }
    return (int32_t)pixel_count;
}
