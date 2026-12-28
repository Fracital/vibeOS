/*
 * Standalone wasm32 audio DSP filter, dynamics, resampling, and synthesis core
 * (backing xaudio2.dll / mmdevapi.dll).
 *
 * Specifications implemented:
 * - Self-contained IEEE-754 double math: sin, cos, sqrt, exp, ln, log10, pow
 *   (zero libm imports)
 * - dB <-> linear amplitude and power conversion helpers
 * - Robert Bristow-Johnson (RBJ) Audio EQ Cookbook biquad designers:
 *   LPF, HPF, BPF (constant skirt gain), BPF (constant 0 dB peak), Notch,
 *   Peaking EQ, Low Shelf, High Shelf, All-Pass
 * - Direct Form II Transposed biquad processor (sample and block)
 * - Complex frequency-response magnitude |H(e^(j*w))| and dB magnitude
 * - First-order DC blocker: y[n] = x[n] - x[n-1] + R * y[n-1]
 * - Soft-knee RMS/peak dynamics compressor with exponential attack/release
 * - Hard peak limiter
 * - 4-point cubic Hermite (Catmull-Rom) fractional resampler
 * - Phase-accumulating oscillator (sine, sawtooth, square, triangle)
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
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

/* ---- ABI version, status codes, and limits ---- */

#define ADSP_ABI_VERSION   0x00010000u
#define ADSP_MAX_FRAMES    4096u

#define ADSP_OK            0
#define ADSP_ERR_NULL      -1
#define ADSP_ERR_RANGE     -2
#define ADSP_ERR_TYPE      -3
#define ADSP_ERR_CAPACITY  -4

/* Biquad filter types */
#define ADSP_BQ_LPF        0u
#define ADSP_BQ_HPF        1u
#define ADSP_BQ_BPF_SKIRT  2u
#define ADSP_BQ_BPF_PEAK   3u
#define ADSP_BQ_NOTCH      4u
#define ADSP_BQ_PEAKING    5u
#define ADSP_BQ_LOW_SHELF  6u
#define ADSP_BQ_HIGH_SHELF 7u
#define ADSP_BQ_ALLPASS    8u

/* Compressor detector modes */
#define ADSP_DET_PEAK      0u
#define ADSP_DET_RMS       1u

/* Oscillator waveforms */
#define ADSP_WAVE_SINE     0u
#define ADSP_WAVE_SAW      1u
#define ADSP_WAVE_SQUARE   2u
#define ADSP_WAVE_TRIANGLE 3u

/* Math constants */
#define ADSP_PI            3.14159265358979323846
#define ADSP_TWO_PI        6.28318530717958647692
#define ADSP_HALF_PI       1.57079632679489661923
#define ADSP_LN2           0.69314718055994530942
#define ADSP_INV_LN2       1.44269504088896340736
#define ADSP_LN10          2.30258509299404568402
#define ADSP_INV_LN10      0.43429448190325182765
#define ADSP_SQRT2         1.41421356237309504880
#define ADSP_INV_SQRT2     0.70710678118654752440
#define ADSP_DB_FLOOR      (-240.0)
#define ADSP_LIN_FLOOR     1.0e-12

/* ---- Static buffers and DSP state ---- */

static float  adsp_in_buf[ADSP_MAX_FRAMES];
static float  adsp_out_buf[ADSP_MAX_FRAMES];
static double adsp_coeff_buf[5]; /* b0, b1, b2, a1, a2 */
static double adsp_state_buf[2]; /* z1, z2 */

/* DC blocker state */
static double adsp_dc_r = 0.995;
static double adsp_dc_x1 = 0.0;
static double adsp_dc_y1 = 0.0;

/* Compressor state */
static double   adsp_comp_fs = 48000.0;
static double   adsp_comp_thresh_db = -18.0;
static double   adsp_comp_ratio = 4.0;
static double   adsp_comp_knee_db = 6.0;
static double   adsp_comp_attack_coeff = 0.0;
static double   adsp_comp_release_coeff = 0.0;
static double   adsp_comp_makeup_lin = 1.0;
static double   adsp_comp_rms_coeff = 0.0;
static double   adsp_comp_env_db = 0.0;
static double   adsp_comp_rms_sq = 0.0;
static double   adsp_comp_last_gr_db = 0.0;
static uint32_t adsp_comp_mode = ADSP_DET_PEAK;

/* Hard limiter ceiling */
static double adsp_lim_ceiling_lin = 1.0;

/* Oscillator state */
static uint32_t adsp_osc_wave = ADSP_WAVE_SINE;
static double   adsp_osc_fs = 48000.0;
static double   adsp_osc_freq = 440.0;
static double   adsp_osc_amp = 1.0;
static double   adsp_osc_phase = 0.0;
static double   adsp_osc_inc = 440.0 / 48000.0;

/* ---- ABI and buffer accessors ---- */

WASM_EXPORT uint32_t adsp_abi_version(void) {
    return ADSP_ABI_VERSION;
}

WASM_EXPORT float *adsp_get_in_ptr(void) {
    return adsp_in_buf;
}

WASM_EXPORT float *adsp_get_out_ptr(void) {
    return adsp_out_buf;
}

WASM_EXPORT uint32_t adsp_get_max_frames(void) {
    return ADSP_MAX_FRAMES;
}

WASM_EXPORT double *adsp_get_coeff_ptr(void) {
    return adsp_coeff_buf;
}

WASM_EXPORT double adsp_get_coeff(uint32_t idx) {
    if (idx >= 5u) {
        return 0.0;
    }
    return adsp_coeff_buf[idx];
}

WASM_EXPORT double *adsp_get_state_ptr(void) {
    return adsp_state_buf;
}

WASM_EXPORT double adsp_get_state(uint32_t idx) {
    if (idx >= 2u) {
        return 0.0;
    }
    return adsp_state_buf[idx];
}

/* ---- Self-contained IEEE-754 double math (zero libm imports) ---- */

static uint64_t adsp_f64_to_bits(double x) {
    union {
        double d;
        uint64_t u;
    } v;
    v.d = x;
    return v.u;
}

static double adsp_bits_to_f64(uint64_t u) {
    union {
        double d;
        uint64_t u;
    } v;
    v.u = u;
    return v.d;
}

static double adsp_fabs(double x) {
    return adsp_bits_to_f64(adsp_f64_to_bits(x) & 0x7fffffffffffffffULL);
}

static int adsp_isnan(double x) {
    uint64_t u = adsp_f64_to_bits(x);
    return ((u & 0x7ff0000000000000ULL) == 0x7ff0000000000000ULL) &&
           ((u & 0x000fffffffffffffULL) != 0ULL);
}

static int adsp_isinf(double x) {
    uint64_t u = adsp_f64_to_bits(x);
    return (u & 0x7fffffffffffffffULL) == 0x7ff0000000000000ULL;
}

static int adsp_isfinite(double x) {
    uint64_t u = adsp_f64_to_bits(x);
    return (u & 0x7ff0000000000000ULL) != 0x7ff0000000000000ULL;
}

static double adsp_clamp(double x, double lo, double hi) {
    if (x < lo) {
        return lo;
    }
    if (x > hi) {
        return hi;
    }
    return x;
}

static double adsp_floor_impl(double x) {
    if (!adsp_isfinite(x)) {
        return x;
    }
    if (x >= 4503599627370496.0 || x <= -4503599627370496.0) {
        return x;
    }
    int64_t i = (int64_t)x;
    double d = (double)i;
    if (d > x) {
        return d - 1.0;
    }
    return d;
}

static double adsp_ldexp2(double x, int32_t exp2_val) {
    if (x == 0.0 || !adsp_isfinite(x)) {
        return x;
    }
    while (exp2_val > 1000) {
        x *= adsp_bits_to_f64(((uint64_t)(1023 + 1000)) << 52);
        exp2_val -= 1000;
    }
    while (exp2_val < -1000) {
        x *= adsp_bits_to_f64(((uint64_t)(1023 - 1000)) << 52);
        exp2_val += 1000;
    }
    double scale = adsp_bits_to_f64(((uint64_t)(1023 + exp2_val)) << 52);
    return x * scale;
}

static double adsp_sqrt_impl(double x) {
    if (adsp_isnan(x) || x < 0.0) {
        return adsp_bits_to_f64(0x7ff8000000000000ULL);
    }
    if (x == 0.0 || adsp_isinf(x)) {
        return x;
    }
    int32_t shift = 0;
    double scaled = x;
    while (scaled < 0.5) {
        scaled *= 4.0;
        shift -= 1;
    }
    while (scaled >= 2.0) {
        scaled *= 0.25;
        shift += 1;
    }
    /* Initial guess from linear fit on [0.5, 2.0] */
    double y = 0.5 * (1.0 + scaled);
    /* 6 Newton-Raphson iterations give full 53-bit precision */
    for (int i = 0; i < 6; i++) {
        y = 0.5 * (y + scaled / y);
    }
    return adsp_ldexp2(y, shift);
}

static double adsp_sin_poly(double x) {
    double x2 = x * x;
    /* Odd Taylor series up to x^13 on |x| <= pi/4 */
    double p = 1.0 / 6227020800.0; /* 1 / 13! */
    p = p * x2 - (1.0 / 39916800.0); /* 1 / 11! */
    p = p * x2 + (1.0 / 362880.0);   /* 1 / 9! */
    p = p * x2 - (1.0 / 5040.0);     /* 1 / 7! */
    p = p * x2 + (1.0 / 120.0);      /* 1 / 5! */
    p = p * x2 - (1.0 / 6.0);        /* 1 / 3! */
    p = p * x2 + 1.0;
    return x * p;
}

static double adsp_cos_poly(double x) {
    double x2 = x * x;
    /* Even Taylor series up to x^14 on |x| <= pi/4 */
    double p = -1.0 / 87178291200.0; /* -1 / 14! */
    p = p * x2 + (1.0 / 479001600.0); /* 1 / 12! */
    p = p * x2 - (1.0 / 3628800.0);   /* 1 / 10! */
    p = p * x2 + (1.0 / 40320.0);     /* 1 / 8! */
    p = p * x2 - (1.0 / 720.0);       /* 1 / 6! */
    p = p * x2 + (1.0 / 24.0);        /* 1 / 4! */
    p = p * x2 - 0.5;                 /* 1 / 2! */
    p = p * x2 + 1.0;
    return p;
}

static void adsp_sincos_reduce(double x, double *r_out, int32_t *quad_out) {
    /* Reduce x to k * (pi/2) + r with |r| <= pi/4 */
    const double two_over_pi = 0.63661977236758134308;
    const double half_pi_hi = 1.57079632679489655800;
    const double half_pi_lo = 6.12323399573676603587e-17;
    double kd = adsp_floor_impl(x * two_over_pi + 0.5);
    int64_t k = (int64_t)kd;
    double r = (x - kd * half_pi_hi) - kd * half_pi_lo;
    *r_out = r;
    *quad_out = (int32_t)(k & 3LL);
}

static double adsp_sin_impl(double x) {
    if (!adsp_isfinite(x)) {
        return adsp_bits_to_f64(0x7ff8000000000000ULL);
    }
    if (x == 0.0) {
        return x;
    }
    double r = 0.0;
    int32_t q = 0;
    adsp_sincos_reduce(x, &r, &q);
    switch (q) {
        case 0:  return  adsp_sin_poly(r);
        case 1:  return  adsp_cos_poly(r);
        case 2:  return -adsp_sin_poly(r);
        default: return -adsp_cos_poly(r);
    }
}

static double adsp_cos_impl(double x) {
    if (!adsp_isfinite(x)) {
        return adsp_bits_to_f64(0x7ff8000000000000ULL);
    }
    if (x == 0.0) {
        return 1.0;
    }
    double r = 0.0;
    int32_t q = 0;
    adsp_sincos_reduce(x, &r, &q);
    switch (q) {
        case 0:  return  adsp_cos_poly(r);
        case 1:  return -adsp_sin_poly(r);
        case 2:  return -adsp_cos_poly(r);
        default: return  adsp_sin_poly(r);
    }
}

static double adsp_exp_impl(double x) {
    if (adsp_isnan(x)) {
        return x;
    }
    if (x > 709.782712893384) {
        return adsp_bits_to_f64(0x7ff0000000000000ULL);
    }
    if (x < -745.1332191019412) {
        return 0.0;
    }
    double kd = adsp_floor_impl(x * ADSP_INV_LN2 + 0.5);
    int32_t k = (int32_t)kd;
    const double ln2_hi = 0.69314718055994528623;
    const double ln2_lo = 2.31904681384629955842e-17;
    double r = (x - kd * ln2_hi) - kd * ln2_lo;
    /* Degree-12 Taylor polynomial on |r| <= ln(2)/2 */
    double p = 1.0 / 479001600.0;
    p = p * r + (1.0 / 39916800.0);
    p = p * r + (1.0 / 3628800.0);
    p = p * r + (1.0 / 362880.0);
    p = p * r + (1.0 / 40320.0);
    p = p * r + (1.0 / 5040.0);
    p = p * r + (1.0 / 720.0);
    p = p * r + (1.0 / 120.0);
    p = p * r + (1.0 / 24.0);
    p = p * r + (1.0 / 6.0);
    p = p * r + 0.5;
    p = p * r + 1.0;
    p = p * r + 1.0;
    return adsp_ldexp2(p, k);
}

static double adsp_ln_impl(double x) {
    if (adsp_isnan(x) || x < 0.0) {
        return adsp_bits_to_f64(0x7ff8000000000000ULL);
    }
    if (x == 0.0) {
        return adsp_bits_to_f64(0xfff0000000000000ULL);
    }
    if (adsp_isinf(x)) {
        return x;
    }
    uint64_t u = adsp_f64_to_bits(x);
    int32_t e = (int32_t)((u >> 52) & 0x7ffULL) - 1023;
    double m = adsp_bits_to_f64((u & 0x000fffffffffffffULL) | 0x3ff0000000000000ULL);
    if (e == -1023) {
        /* Normalize subnormal input */
        m = x * adsp_bits_to_f64(((uint64_t)(1023 + 64)) << 52);
        e = -64;
        u = adsp_f64_to_bits(m);
        e += (int32_t)((u >> 52) & 0x7ffULL) - 1023;
        m = adsp_bits_to_f64((u & 0x000fffffffffffffULL) | 0x3ff0000000000000ULL);
    }
    if (m > ADSP_SQRT2) {
        m *= 0.5;
        e += 1;
    }
    double t = (m - 1.0) / (m + 1.0);
    double t2 = t * t;
    /* Odd atanh series: 2 * t * (1 + t^2/3 + t^4/5 + ... + t^18/19) */
    double s = 1.0 / 19.0;
    s = s * t2 + (1.0 / 17.0);
    s = s * t2 + (1.0 / 15.0);
    s = s * t2 + (1.0 / 13.0);
    s = s * t2 + (1.0 / 11.0);
    s = s * t2 + (1.0 / 9.0);
    s = s * t2 + (1.0 / 7.0);
    s = s * t2 + (1.0 / 5.0);
    s = s * t2 + (1.0 / 3.0);
    s = s * t2 + 1.0;
    return (2.0 * t * s) + (double)e * ADSP_LN2;
}

static double adsp_log10_impl(double x) {
    return adsp_ln_impl(x) * ADSP_INV_LN10;
}

static double adsp_pow_impl(double base, double exp_val) {
    if (exp_val == 0.0) {
        return 1.0;
    }
    if (base == 1.0) {
        return 1.0;
    }
    if (adsp_isnan(base) || adsp_isnan(exp_val)) {
        return adsp_bits_to_f64(0x7ff8000000000000ULL);
    }
    if (base == 0.0) {
        if (exp_val > 0.0) {
            return 0.0;
        }
        return adsp_bits_to_f64(0x7ff0000000000000ULL);
    }
    if (base < 0.0) {
        double fl = adsp_floor_impl(exp_val);
        if (fl != exp_val) {
            return adsp_bits_to_f64(0x7ff8000000000000ULL);
        }
        double mag = adsp_exp_impl(exp_val * adsp_ln_impl(-base));
        int64_t k = (int64_t)fl;
        return (k & 1LL) ? -mag : mag;
    }
    return adsp_exp_impl(exp_val * adsp_ln_impl(base));
}

/* Exported math helpers for verification */

WASM_EXPORT double adsp_math_sqrt(double x) {
    return adsp_sqrt_impl(x);
}

WASM_EXPORT double adsp_math_sin(double x) {
    return adsp_sin_impl(x);
}

WASM_EXPORT double adsp_math_cos(double x) {
    return adsp_cos_impl(x);
}

WASM_EXPORT double adsp_math_exp(double x) {
    return adsp_exp_impl(x);
}

WASM_EXPORT double adsp_math_ln(double x) {
    return adsp_ln_impl(x);
}

WASM_EXPORT double adsp_math_log10(double x) {
    return adsp_log10_impl(x);
}

WASM_EXPORT double adsp_math_pow(double base, double exp_val) {
    return adsp_pow_impl(base, exp_val);
}

/* ---- dB <-> linear helpers ---- */

WASM_EXPORT double adsp_db_to_linear(double db) {
    return adsp_pow_impl(10.0, db * 0.05);
}

WASM_EXPORT double adsp_linear_to_db(double lin) {
    double a = adsp_fabs(lin);
    if (a <= ADSP_LIN_FLOOR) {
        return ADSP_DB_FLOOR;
    }
    return 20.0 * adsp_log10_impl(a);
}

WASM_EXPORT double adsp_db_to_power(double db) {
    return adsp_pow_impl(10.0, db * 0.1);
}

WASM_EXPORT double adsp_power_to_db(double pwr) {
    if (pwr <= 1.0e-24) {
        return ADSP_DB_FLOOR;
    }
    return 10.0 * adsp_log10_impl(pwr);
}

/* ---- RBJ Audio EQ Cookbook biquad filters ---- */

WASM_EXPORT int32_t adsp_biquad_design(
    uint32_t type,
    double fs,
    double fc,
    double q,
    double gain_db,
    double *out_coeffs
) {
    if (out_coeffs == NULL) {
        return ADSP_ERR_NULL;
    }
    if (type > ADSP_BQ_ALLPASS) {
        return ADSP_ERR_TYPE;
    }
    if (fs <= 0.0 || fc <= 0.0 || fc >= (0.5 * fs) || q <= 0.0) {
        return ADSP_ERR_RANGE;
    }
    double A = adsp_pow_impl(10.0, gain_db * 0.025);
    double w0 = ADSP_TWO_PI * fc / fs;
    double cos_w0 = adsp_cos_impl(w0);
    double sin_w0 = adsp_sin_impl(w0);
    double alpha = sin_w0 / (2.0 * q);
    double two_sqrt_a_alpha = 2.0 * adsp_sqrt_impl(A) * alpha;

    double b0 = 1.0, b1 = 0.0, b2 = 0.0;
    double a0 = 1.0, a1 = 0.0, a2 = 0.0;

    switch (type) {
        case ADSP_BQ_LPF:
            b0 = (1.0 - cos_w0) * 0.5;
            b1 =  1.0 - cos_w0;
            b2 = (1.0 - cos_w0) * 0.5;
            a0 =  1.0 + alpha;
            a1 = -2.0 * cos_w0;
            a2 =  1.0 - alpha;
            break;
        case ADSP_BQ_HPF:
            b0 =  (1.0 + cos_w0) * 0.5;
            b1 = -(1.0 + cos_w0);
            b2 =  (1.0 + cos_w0) * 0.5;
            a0 =   1.0 + alpha;
            a1 =  -2.0 * cos_w0;
            a2 =   1.0 - alpha;
            break;
        case ADSP_BQ_BPF_SKIRT:
            b0 =  sin_w0 * 0.5;
            b1 =  0.0;
            b2 = -sin_w0 * 0.5;
            a0 =  1.0 + alpha;
            a1 = -2.0 * cos_w0;
            a2 =  1.0 - alpha;
            break;
        case ADSP_BQ_BPF_PEAK:
            b0 =  alpha;
            b1 =  0.0;
            b2 = -alpha;
            a0 =  1.0 + alpha;
            a1 = -2.0 * cos_w0;
            a2 =  1.0 - alpha;
            break;
        case ADSP_BQ_NOTCH:
            b0 =  1.0;
            b1 = -2.0 * cos_w0;
            b2 =  1.0;
            a0 =  1.0 + alpha;
            a1 = -2.0 * cos_w0;
            a2 =  1.0 - alpha;
            break;
        case ADSP_BQ_PEAKING:
            b0 =  1.0 + alpha * A;
            b1 = -2.0 * cos_w0;
            b2 =  1.0 - alpha * A;
            a0 =  1.0 + alpha / A;
            a1 = -2.0 * cos_w0;
            a2 =  1.0 - alpha / A;
            break;
        case ADSP_BQ_LOW_SHELF:
            b0 =  A * ((A + 1.0) - (A - 1.0) * cos_w0 + two_sqrt_a_alpha);
            b1 =  2.0 * A * ((A - 1.0) - (A + 1.0) * cos_w0);
            b2 =  A * ((A + 1.0) - (A - 1.0) * cos_w0 - two_sqrt_a_alpha);
            a0 =  (A + 1.0) + (A - 1.0) * cos_w0 + two_sqrt_a_alpha;
            a1 = -2.0 * ((A - 1.0) + (A + 1.0) * cos_w0);
            a2 =  (A + 1.0) + (A - 1.0) * cos_w0 - two_sqrt_a_alpha;
            break;
        case ADSP_BQ_HIGH_SHELF:
            b0 =  A * ((A + 1.0) + (A - 1.0) * cos_w0 + two_sqrt_a_alpha);
            b1 = -2.0 * A * ((A - 1.0) + (A + 1.0) * cos_w0);
            b2 =  A * ((A + 1.0) + (A - 1.0) * cos_w0 - two_sqrt_a_alpha);
            a0 =  (A + 1.0) - (A - 1.0) * cos_w0 + two_sqrt_a_alpha;
            a1 =  2.0 * ((A - 1.0) - (A + 1.0) * cos_w0);
            a2 =  (A + 1.0) - (A - 1.0) * cos_w0 - two_sqrt_a_alpha;
            break;
        case ADSP_BQ_ALLPASS:
            b0 =  1.0 - alpha;
            b1 = -2.0 * cos_w0;
            b2 =  1.0 + alpha;
            a0 =  1.0 + alpha;
            a1 = -2.0 * cos_w0;
            a2 =  1.0 - alpha;
            break;
        default:
            return ADSP_ERR_TYPE;
    }

    if (a0 == 0.0) {
        return ADSP_ERR_RANGE;
    }
    double inv_a0 = 1.0 / a0;
    out_coeffs[0] = b0 * inv_a0;
    out_coeffs[1] = b1 * inv_a0;
    out_coeffs[2] = b2 * inv_a0;
    out_coeffs[3] = a1 * inv_a0;
    out_coeffs[4] = a2 * inv_a0;
    return ADSP_OK;
}

WASM_EXPORT int32_t adsp_biquad_design_static(
    uint32_t type,
    double fs,
    double fc,
    double q,
    double gain_db
) {
    return adsp_biquad_design(type, fs, fc, q, gain_db, adsp_coeff_buf);
}

WASM_EXPORT void adsp_biquad_reset(double *state) {
    if (state != NULL) {
        state[0] = 0.0;
        state[1] = 0.0;
    }
}

WASM_EXPORT void adsp_biquad_reset_static(void) {
    adsp_state_buf[0] = 0.0;
    adsp_state_buf[1] = 0.0;
}

/* Direct Form II Transposed single-sample step */
WASM_EXPORT double adsp_biquad_process_sample(
    double x,
    const double *coeffs,
    double *state
) {
    if (coeffs == NULL || state == NULL) {
        return x;
    }
    double b0 = coeffs[0];
    double b1 = coeffs[1];
    double b2 = coeffs[2];
    double a1 = coeffs[3];
    double a2 = coeffs[4];
    double z1 = state[0];
    double z2 = state[1];

    double y = b0 * x + z1;
    state[0] = b1 * x - a1 * y + z2;
    state[1] = b2 * x - a2 * y;
    return y;
}

WASM_EXPORT int32_t adsp_biquad_process_block(
    const float *in,
    float *out,
    uint32_t frames,
    const double *coeffs,
    double *state
) {
    if (in == NULL || out == NULL || coeffs == NULL || state == NULL) {
        return ADSP_ERR_NULL;
    }
    double b0 = coeffs[0];
    double b1 = coeffs[1];
    double b2 = coeffs[2];
    double a1 = coeffs[3];
    double a2 = coeffs[4];
    double z1 = state[0];
    double z2 = state[1];

    for (uint32_t i = 0; i < frames; i++) {
        double x = (double)in[i];
        double y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        out[i] = (float)y;
    }
    state[0] = z1;
    state[1] = z2;
    return ADSP_OK;
}

WASM_EXPORT int32_t adsp_biquad_process_static(uint32_t frames) {
    if (frames > ADSP_MAX_FRAMES) {
        return ADSP_ERR_CAPACITY;
    }
    return adsp_biquad_process_block(
        adsp_in_buf, adsp_out_buf, frames, adsp_coeff_buf, adsp_state_buf
    );
}

WASM_EXPORT double adsp_biquad_mag_response(
    const double *coeffs,
    double fs,
    double freq_hz
) {
    if (coeffs == NULL || fs <= 0.0 || freq_hz < 0.0) {
        return 0.0;
    }
    double w = ADSP_TWO_PI * freq_hz / fs;
    double c1 = adsp_cos_impl(w);
    double s1 = adsp_sin_impl(w);
    double c2 = adsp_cos_impl(2.0 * w);
    double s2 = adsp_sin_impl(2.0 * w);

    double nr = coeffs[0] + coeffs[1] * c1 + coeffs[2] * c2;
    double ni = -(coeffs[1] * s1 + coeffs[2] * s2);
    double dr = 1.0 + coeffs[3] * c1 + coeffs[4] * c2;
    double di = -(coeffs[3] * s1 + coeffs[4] * s2);

    double num2 = nr * nr + ni * ni;
    double den2 = dr * dr + di * di;
    if (den2 <= 1.0e-30) {
        return 0.0;
    }
    return adsp_sqrt_impl(num2 / den2);
}

WASM_EXPORT double adsp_biquad_mag_response_db(
    const double *coeffs,
    double fs,
    double freq_hz
) {
    return adsp_linear_to_db(adsp_biquad_mag_response(coeffs, fs, freq_hz));
}

WASM_EXPORT double adsp_biquad_mag_response_static(double fs, double freq_hz) {
    return adsp_biquad_mag_response(adsp_coeff_buf, fs, freq_hz);
}

WASM_EXPORT double adsp_biquad_mag_response_db_static(double fs, double freq_hz) {
    return adsp_biquad_mag_response_db(adsp_coeff_buf, fs, freq_hz);
}

/* ---- DC blocker ---- */

WASM_EXPORT int32_t adsp_dc_init(double fs, double cutoff_hz) {
    if (fs <= 0.0 || cutoff_hz <= 0.0) {
        return ADSP_ERR_RANGE;
    }
    double r = 1.0 - (ADSP_TWO_PI * cutoff_hz / fs);
    adsp_dc_r = adsp_clamp(r, 0.5, 0.99999);
    adsp_dc_x1 = 0.0;
    adsp_dc_y1 = 0.0;
    return ADSP_OK;
}

WASM_EXPORT void adsp_dc_reset(void) {
    adsp_dc_x1 = 0.0;
    adsp_dc_y1 = 0.0;
}

WASM_EXPORT double adsp_dc_get_r(void) {
    return adsp_dc_r;
}

WASM_EXPORT double adsp_dc_process_sample(double x) {
    double y = x - adsp_dc_x1 + adsp_dc_r * adsp_dc_y1;
    adsp_dc_x1 = x;
    adsp_dc_y1 = y;
    return y;
}

WASM_EXPORT int32_t adsp_dc_process_block(
    const float *in,
    float *out,
    uint32_t frames
) {
    if (in == NULL || out == NULL) {
        return ADSP_ERR_NULL;
    }
    double r = adsp_dc_r;
    double x1 = adsp_dc_x1;
    double y1 = adsp_dc_y1;
    for (uint32_t i = 0; i < frames; i++) {
        double x = (double)in[i];
        double y = x - x1 + r * y1;
        x1 = x;
        y1 = y;
        out[i] = (float)y;
    }
    adsp_dc_x1 = x1;
    adsp_dc_y1 = y1;
    return ADSP_OK;
}

WASM_EXPORT int32_t adsp_dc_process_static(uint32_t frames) {
    if (frames > ADSP_MAX_FRAMES) {
        return ADSP_ERR_CAPACITY;
    }
    return adsp_dc_process_block(adsp_in_buf, adsp_out_buf, frames);
}

/* ---- Soft-knee RMS/peak compressor and hard limiter ---- */

static double adsp_time_coeff(double fs, double ms) {
    if (ms <= 0.0 || fs <= 0.0) {
        return 0.0;
    }
    return adsp_exp_impl(-1.0 / (fs * ms * 0.001));
}

WASM_EXPORT int32_t adsp_comp_configure(
    double fs,
    double threshold_db,
    double ratio,
    double knee_db,
    double attack_ms,
    double release_ms,
    double makeup_db,
    uint32_t mode,
    double rms_window_ms
) {
    if (fs <= 0.0 || ratio < 1.0 || knee_db < 0.0 || attack_ms < 0.0 || release_ms < 0.0) {
        return ADSP_ERR_RANGE;
    }
    if (mode > ADSP_DET_RMS) {
        return ADSP_ERR_TYPE;
    }
    adsp_comp_fs = fs;
    adsp_comp_thresh_db = threshold_db;
    adsp_comp_ratio = ratio;
    adsp_comp_knee_db = knee_db;
    adsp_comp_attack_coeff = adsp_time_coeff(fs, attack_ms);
    adsp_comp_release_coeff = adsp_time_coeff(fs, release_ms);
    adsp_comp_makeup_lin = adsp_db_to_linear(makeup_db);
    adsp_comp_mode = mode;
    adsp_comp_rms_coeff = adsp_time_coeff(adsp_comp_fs, rms_window_ms > 0.0 ? rms_window_ms : 10.0);
    return ADSP_OK;
}

WASM_EXPORT void adsp_comp_reset(void) {
    adsp_comp_env_db = 0.0;
    adsp_comp_rms_sq = 0.0;
    adsp_comp_last_gr_db = 0.0;
}

WASM_EXPORT double adsp_comp_gain_db(double input_db) {
    double over = input_db - adsp_comp_thresh_db;
    double half_k = adsp_comp_knee_db * 0.5;
    double inv_ratio = 1.0 / adsp_comp_ratio;
    double out_db = input_db;

    if (adsp_comp_knee_db > 0.0 && over > -half_k && over < half_k) {
        double t = over + half_k;
        out_db = input_db + (inv_ratio - 1.0) * (t * t) / (2.0 * adsp_comp_knee_db);
    } else if (over >= half_k) {
        out_db = adsp_comp_thresh_db + over * inv_ratio;
    }
    return out_db - input_db; /* <= 0.0 dB gain change */
}

WASM_EXPORT double adsp_comp_get_gain_reduction_db(void) {
    return adsp_comp_last_gr_db;
}

WASM_EXPORT double adsp_comp_process_sample(double x) {
    double level = 0.0;
    if (adsp_comp_mode == ADSP_DET_RMS) {
        double sq = x * x;
        adsp_comp_rms_sq = adsp_comp_rms_coeff * adsp_comp_rms_sq +
                           (1.0 - adsp_comp_rms_coeff) * sq;
        level = adsp_sqrt_impl(adsp_comp_rms_sq);
    } else {
        level = adsp_fabs(x);
    }

    double in_db = adsp_linear_to_db(level);
    double target_gain_db = adsp_comp_gain_db(in_db);
    /* Smooth in dB domain: more negative gain change is attack */
    double coeff = (target_gain_db < adsp_comp_env_db)
                   ? adsp_comp_attack_coeff
                   : adsp_comp_release_coeff;
    adsp_comp_env_db = coeff * adsp_comp_env_db + (1.0 - coeff) * target_gain_db;
    adsp_comp_last_gr_db = -adsp_comp_env_db;

    double gain_lin = adsp_db_to_linear(adsp_comp_env_db) * adsp_comp_makeup_lin;
    return x * gain_lin;
}

WASM_EXPORT int32_t adsp_comp_process_block(
    const float *in,
    float *out,
    uint32_t frames
) {
    if (in == NULL || out == NULL) {
        return ADSP_ERR_NULL;
    }
    for (uint32_t i = 0; i < frames; i++) {
        out[i] = (float)adsp_comp_process_sample((double)in[i]);
    }
    return ADSP_OK;
}

WASM_EXPORT int32_t adsp_comp_process_static(uint32_t frames) {
    if (frames > ADSP_MAX_FRAMES) {
        return ADSP_ERR_CAPACITY;
    }
    return adsp_comp_process_block(adsp_in_buf, adsp_out_buf, frames);
}

WASM_EXPORT void adsp_limiter_configure(double ceiling_db) {
    adsp_lim_ceiling_lin = adsp_db_to_linear(ceiling_db);
}

WASM_EXPORT double adsp_limiter_process_sample(double x) {
    double c = adsp_lim_ceiling_lin;
    if (x > c) {
        return c;
    }
    if (x < -c) {
        return -c;
    }
    return x;
}

WASM_EXPORT int32_t adsp_limiter_process_block(
    const float *in,
    float *out,
    uint32_t frames,
    double ceiling_db
) {
    if (in == NULL || out == NULL) {
        return ADSP_ERR_NULL;
    }
    double c = adsp_db_to_linear(ceiling_db);
    adsp_lim_ceiling_lin = c;
    for (uint32_t i = 0; i < frames; i++) {
        double x = (double)in[i];
        if (x > c) {
            x = c;
        } else if (x < -c) {
            x = -c;
        }
        out[i] = (float)x;
    }
    return ADSP_OK;
}

WASM_EXPORT int32_t adsp_limiter_process_static(uint32_t frames, double ceiling_db) {
    if (frames > ADSP_MAX_FRAMES) {
        return ADSP_ERR_CAPACITY;
    }
    return adsp_limiter_process_block(adsp_in_buf, adsp_out_buf, frames, ceiling_db);
}

/* ---- 4-point cubic Hermite (Catmull-Rom) fractional resampler ---- */

WASM_EXPORT double adsp_hermite_interp(
    double y0,
    double y1,
    double y2,
    double y3,
    double frac
) {
    double c0 = y1;
    double c1 = 0.5 * (y2 - y0);
    double c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    double c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * frac + c2) * frac + c1) * frac + c0;
}

WASM_EXPORT int32_t adsp_resample_block(
    const float *in,
    uint32_t in_frames,
    float *out,
    uint32_t max_out_frames,
    double ratio
) {
    if (in == NULL || out == NULL) {
        return ADSP_ERR_NULL;
    }
    if (in_frames == 0u || max_out_frames == 0u || ratio <= 0.0 || !adsp_isfinite(ratio)) {
        return ADSP_ERR_RANGE;
    }
    int32_t written = 0;
    double pos = 0.0;
    double max_pos = (double)(in_frames - 1u);
    uint32_t last = in_frames - 1u;

    while ((uint32_t)written < max_out_frames && pos <= max_pos) {
        uint32_t idx = (uint32_t)pos;
        double frac = pos - (double)idx;
        uint32_t i0 = (idx > 0u) ? (idx - 1u) : 0u;
        uint32_t i1 = idx;
        uint32_t i2 = (idx < last) ? (idx + 1u) : last;
        uint32_t i3 = (idx + 2u <= last) ? (idx + 2u) : last;

        double y = adsp_hermite_interp(
            (double)in[i0],
            (double)in[i1],
            (double)in[i2],
            (double)in[i3],
            frac
        );
        out[written] = (float)y;
        written += 1;
        pos += ratio;
    }
    return written;
}

WASM_EXPORT int32_t adsp_resample_static(
    uint32_t in_frames,
    uint32_t max_out_frames,
    double ratio
) {
    if (in_frames > ADSP_MAX_FRAMES || max_out_frames > ADSP_MAX_FRAMES) {
        return ADSP_ERR_CAPACITY;
    }
    return adsp_resample_block(adsp_in_buf, in_frames, adsp_out_buf, max_out_frames, ratio);
}

/* ---- Waveform generator (sine, sawtooth, square, triangle) ---- */

static double adsp_wrap_phase(double p) {
    if (!adsp_isfinite(p)) {
        return 0.0;
    }
    p = p - adsp_floor_impl(p);
    if (p < 0.0) {
        p += 1.0;
    }
    return p;
}

WASM_EXPORT int32_t adsp_osc_init(
    uint32_t waveform,
    double fs,
    double freq_hz,
    double amp,
    double phase
) {
    if (waveform > ADSP_WAVE_TRIANGLE) {
        return ADSP_ERR_TYPE;
    }
    if (fs <= 0.0 || freq_hz < 0.0) {
        return ADSP_ERR_RANGE;
    }
    adsp_osc_wave = waveform;
    adsp_osc_fs = fs;
    adsp_osc_freq = freq_hz;
    adsp_osc_amp = amp;
    adsp_osc_phase = adsp_wrap_phase(phase);
    adsp_osc_inc = freq_hz / fs;
    return ADSP_OK;
}

WASM_EXPORT void adsp_osc_set_freq(double freq_hz) {
    if (freq_hz >= 0.0 && adsp_osc_fs > 0.0) {
        adsp_osc_freq = freq_hz;
        adsp_osc_inc = freq_hz / adsp_osc_fs;
    }
}

WASM_EXPORT void adsp_osc_set_amp(double amp) {
    adsp_osc_amp = amp;
}

WASM_EXPORT int32_t adsp_osc_set_waveform(uint32_t waveform) {
    if (waveform > ADSP_WAVE_TRIANGLE) {
        return ADSP_ERR_TYPE;
    }
    adsp_osc_wave = waveform;
    return ADSP_OK;
}

WASM_EXPORT void adsp_osc_set_phase(double phase) {
    adsp_osc_phase = adsp_wrap_phase(phase);
}

WASM_EXPORT double adsp_osc_get_phase(void) {
    return adsp_osc_phase;
}

WASM_EXPORT double adsp_osc_next_sample(void) {
    double p = adsp_osc_phase;
    double y = 0.0;
    switch (adsp_osc_wave) {
        case ADSP_WAVE_SINE:
            y = adsp_sin_impl(ADSP_TWO_PI * p);
            break;
        case ADSP_WAVE_SAW:
            y = 2.0 * p - 1.0;
            break;
        case ADSP_WAVE_SQUARE:
            y = (p < 0.5) ? 1.0 : -1.0;
            break;
        case ADSP_WAVE_TRIANGLE:
            if (p < 0.25) {
                y = 4.0 * p;
            } else if (p < 0.75) {
                y = 2.0 - 4.0 * p;
            } else {
                y = 4.0 * p - 4.0;
            }
            break;
        default:
            y = 0.0;
            break;
    }
    adsp_osc_phase = adsp_wrap_phase(p + adsp_osc_inc);
    return y * adsp_osc_amp;
}

WASM_EXPORT int32_t adsp_osc_fill_block(float *out, uint32_t frames) {
    if (out == NULL) {
        return ADSP_ERR_NULL;
    }
    for (uint32_t i = 0; i < frames; i++) {
        out[i] = (float)adsp_osc_next_sample();
    }
    return ADSP_OK;
}

WASM_EXPORT int32_t adsp_osc_fill_static(uint32_t frames) {
    if (frames > ADSP_MAX_FRAMES) {
        return ADSP_ERR_CAPACITY;
    }
    return adsp_osc_fill_block(adsp_out_buf, frames);
}
