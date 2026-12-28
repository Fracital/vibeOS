/*
 * Standalone iterative Cooley-Tukey Radix-2 FFT / IFFT, window functions,
 * magnitude/power spectrum (linear and dB), peak frequency estimator, and
 * FFT-based 1D real convolution DSP core for wasm32-freestanding.
 *
 * Backs modern Windows xaudio2 / mmdevapi signal processing without libm.
 *
 * Origins and specifications:
 *   - Cooley, J. W. and Tukey, J. W. (1965), "An Algorithm for the Machine
 *     Calculation of Complex Fourier Series", Mathematics of Computation.
 *   - Harris, F. J. (1978), "On the Use of Windows for Harmonic Analysis
 *     with the Discrete Fourier Transform", Proc. IEEE 66(1): 51-83
 *     (Hann, Hamming, and Blackman 3-term windows).
 *   - Oppenheim, A. V. and Schafer, R. W., Discrete-Time Signal Processing
 *     (Parseval's theorem, FFT linear convolution via zero-padding).
 *   - IEEE Std 754-2008 binary64 floating-point representation for
 *     self-contained sin, cos, sqrt, ln, and log10.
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

/* ---- Limits and return codes ---- */

#define FFT_MAX_N ((uint32_t)4096u)

#define FFT_OK           ((int32_t)0)
#define FFT_ERR_SIZE     ((int32_t)-1)
#define FFT_ERR_ARG      ((int32_t)-2)
#define FFT_ERR_OVERFLOW ((int32_t)-3)

/* Window type IDs */
#define FFT_WIN_RECT     ((uint32_t)0u)
#define FFT_WIN_HANN     ((uint32_t)1u)
#define FFT_WIN_HAMMING  ((uint32_t)2u)
#define FFT_WIN_BLACKMAN ((uint32_t)3u)

/* Mathematical constants (binary64) */
#define FFT_PI        3.141592653589793238462643383279502884
#define FFT_TWO_PI    6.283185307179586476925286766559005768
#define FFT_INV_PI_2  0.636619772367581343075535053490057448
#define FFT_LN2       0.693147180559945309417232121458176568
#define FFT_INV_LN10  0.434294481903251827651128918916605082
#define FFT_SQRT_HALF 0.707106781186547524400844362104849039
#define FFT_SQRT2     1.414213562373095048801688724209698079

/* Cody-Waite split constants for pi/2 */
#define FFT_PIO2_HI  1.57079632673412561417   /* 0x3ff921fb54400000 */
#define FFT_PIO2_MID 6.07710050630396597660e-11 /* 0x3dd0b4611a600000 */
#define FFT_PIO2_LO  2.02226624879595063154e-21 /* 0x3ba3198a2e037073 */

/* ---- Static scratch and I/O buffers (avoids 64 KiB wasm32 stack limit) ---- */

static double g_re_buf[FFT_MAX_N];
static double g_im_buf[FFT_MAX_N];
static double g_win_buf[FFT_MAX_N];
static double g_spec_buf[FFT_MAX_N];
static double g_conv_a_re[FFT_MAX_N];
static double g_conv_a_im[FFT_MAX_N];
static double g_conv_b_re[FFT_MAX_N];
static double g_conv_b_im[FFT_MAX_N];

/* ---- IEEE-754 binary64 helpers ---- */

INTERNAL double math_bits_to_f64(uint64_t u) {
    union {
        uint64_t u;
        double d;
    } v;
    v.u = u;
    return v.d;
}

INTERNAL uint64_t math_f64_to_bits(double d) {
    union {
        uint64_t u;
        double d;
    } v;
    v.d = d;
    return v.u;
}

INTERNAL double math_nan(void) {
    return math_bits_to_f64(0x7ff8000000000000ULL);
}

INTERNAL double math_inf(uint32_t neg) {
    return math_bits_to_f64(neg ? 0xfff0000000000000ULL : 0x7ff0000000000000ULL);
}

INTERNAL int32_t math_isnan(double x) {
    uint64_t u = math_f64_to_bits(x);
    return ((u & 0x7ff0000000000000ULL) == 0x7ff0000000000000ULL) &&
           ((u & 0x000fffffffffffffULL) != 0ULL);
}

INTERNAL int32_t math_isinf(double x) {
    uint64_t u = math_f64_to_bits(x);
    return (u & 0x7fffffffffffffffULL) == 0x7ff0000000000000ULL;
}

INTERNAL double math_fabs(double x) {
    return math_bits_to_f64(math_f64_to_bits(x) & 0x7fffffffffffffffULL);
}

INTERNAL double math_round_nearest(double x) {
    /* Round to nearest integer without relying on libm or FP rounding traps. */
    if (math_fabs(x) >= 4503599627370496.0) { /* 2^52 */
        return x;
    }
    if (x >= 0.0) {
        int64_t i = (int64_t)(x + 0.5);
        return (double)i;
    } else {
        int64_t i = (int64_t)(x - 0.5);
        return (double)i;
    }
}

/* Kernel sin(r) for |r| <= pi/4 (degree 15 odd Taylor polynomial). */
INTERNAL double math_kernel_sin(double r) {
    double r2 = r * r;
    double p = -1.0 / 1307674368000.0; /* 1 / 15! */
    p = p * r2 + 1.0 / 6227020800.0;   /* 1 / 13! */
    p = p * r2 - 1.0 / 39916800.0;     /* 1 / 11! */
    p = p * r2 + 1.0 / 362880.0;       /* 1 / 9!  */
    p = p * r2 - 1.0 / 5040.0;         /* 1 / 7!  */
    p = p * r2 + 1.0 / 120.0;          /* 1 / 5!  */
    p = p * r2 - 1.0 / 6.0;            /* 1 / 3!  */
    return r + r * r2 * p;
}

/* Kernel cos(r) for |r| <= pi/4 (degree 14 even Taylor polynomial). */
INTERNAL double math_kernel_cos(double r) {
    double r2 = r * r;
    double p = -1.0 / 87178291200.0;   /* 1 / 14! */
    p = p * r2 + 1.0 / 479001600.0;    /* 1 / 12! */
    p = p * r2 - 1.0 / 3628800.0;      /* 1 / 10! */
    p = p * r2 + 1.0 / 40320.0;        /* 1 / 8!  */
    p = p * r2 - 1.0 / 720.0;          /* 1 / 6!  */
    p = p * r2 + 1.0 / 24.0;           /* 1 / 4!  */
    p = p * r2 - 0.5;                  /* 1 / 2!  */
    return 1.0 + r2 * p;
}

/* Range-reduced sin(x) and cos(x) using Cody-Waite pi/2 reduction. */
INTERNAL void math_sincos(double x, double *out_sin, double *out_cos) {
    double k_d;
    int64_t k;
    uint32_t q;
    double r;
    double s;
    double c;

    if (math_isnan(x) || math_isinf(x)) {
        double n = math_nan();
        if (out_sin) *out_sin = n;
        if (out_cos) *out_cos = n;
        return;
    }

    if (math_fabs(x) > 1.0e14) {
        /* Keep quadrant reduction bounded for extreme magnitudes. */
        double wraps = math_round_nearest(x / FFT_TWO_PI);
        x = x - wraps * FFT_TWO_PI;
    }

    k_d = math_round_nearest(x * FFT_INV_PI_2);
    k = (int64_t)k_d;
    r = (x - k_d * FFT_PIO2_HI) - k_d * FFT_PIO2_MID - k_d * FFT_PIO2_LO;

    q = (uint32_t)((uint64_t)k & 3ULL);
    s = math_kernel_sin(r);
    c = math_kernel_cos(r);

    switch (q) {
        case 0u:
            if (out_sin) *out_sin = s;
            if (out_cos) *out_cos = c;
            break;
        case 1u:
            if (out_sin) *out_sin = c;
            if (out_cos) *out_cos = -s;
            break;
        case 2u:
            if (out_sin) *out_sin = -s;
            if (out_cos) *out_cos = -c;
            break;
        default:
            if (out_sin) *out_sin = -c;
            if (out_cos) *out_cos = s;
            break;
    }
}

INTERNAL double math_sin(double x) {
    double s = 0.0;
    math_sincos(x, &s, (double *)0);
    return s;
}

INTERNAL double math_cos(double x) {
    double c = 0.0;
    math_sincos(x, (double *)0, &c);
    return c;
}

INTERNAL double math_sqrt(double x) {
    uint64_t bits;
    double scale = 1.0;
    double y;
    uint32_t i;

    if (math_isnan(x) || x < 0.0) {
        return math_nan();
    }
    if (x == 0.0 || math_isinf(x)) {
        return x;
    }

    bits = math_f64_to_bits(x);
    if ((bits >> 52) == 0ULL) {
        /* Subnormal: scale up by 2^54, sqrt, then scale down by 2^-27. */
        x *= 18014398509481984.0;
        scale = 1.0 / 134217728.0;
        bits = math_f64_to_bits(x);
    }

    /* Initial IEEE-754 estimate by halving the biased exponent. */
    y = math_bits_to_f64(((bits >> 1) + 0x1ff8000000000000ULL) & 0x7fffffffffffffffULL);
    if (y <= 0.0) {
        y = x;
    }

    /* 6 Newton-Raphson iterations converge to full 53-bit binary64 accuracy. */
    for (i = 0u; i < 6u; i++) {
        y = 0.5 * (y + x / y);
    }
    return y * scale;
}

INTERNAL double math_ln(double x) {
    uint64_t bits;
    int32_t exp_val;
    double m;
    double t;
    double t2;
    double p;
    double ln_m;

    if (math_isnan(x) || x < 0.0) {
        return math_nan();
    }
    if (x == 0.0) {
        return math_inf(1u);
    }
    if (math_isinf(x)) {
        return x;
    }

    bits = math_f64_to_bits(x);
    exp_val = (int32_t)((bits >> 52) & 0x7ffULL) - 1023;

    if (exp_val == -1023) {
        /* Subnormal: normalize by multiplying by 2^54. */
        x *= 18014398509481984.0;
        bits = math_f64_to_bits(x);
        exp_val = (int32_t)((bits >> 52) & 0x7ffULL) - 1023 - 54;
    }

    m = math_bits_to_f64((bits & 0x000fffffffffffffULL) | 0x3ff0000000000000ULL);
    if (m > FFT_SQRT2) {
        m *= 0.5;
        exp_val += 1;
    } else if (m < FFT_SQRT_HALF) {
        m *= 2.0;
        exp_val -= 1;
    }

    /* Now m is in [sqrt(0.5), sqrt(2)], so |t| <= 0.1716. */
    t = (m - 1.0) / (m + 1.0);
    t2 = t * t;
    p = 1.0 / 17.0;
    p = p * t2 + 1.0 / 15.0;
    p = p * t2 + 1.0 / 13.0;
    p = p * t2 + 1.0 / 11.0;
    p = p * t2 + 1.0 / 9.0;
    p = p * t2 + 1.0 / 7.0;
    p = p * t2 + 1.0 / 5.0;
    p = p * t2 + 1.0 / 3.0;
    p = p * t2 + 1.0;
    ln_m = 2.0 * t * p;

    return (double)exp_val * FFT_LN2 + ln_m;
}

INTERNAL double math_log10(double x) {
    return math_ln(x) * FFT_INV_LN10;
}

INTERNAL uint32_t is_pow2_internal(uint32_t n) {
    return (n >= 2u) && (n <= FFT_MAX_N) && ((n & (n - 1u)) == 0u);
}

INTERNAL uint32_t log2_exact_internal(uint32_t n) {
    uint32_t bits = 0u;
    while ((n >> bits) > 1u) {
        bits++;
    }
    return bits;
}

INTERNAL void zero_f64(double *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0.0;
    }
}

INTERNAL void bit_reverse_internal(double *re, double *im, uint32_t n) {
    uint32_t i;
    uint32_t j = 0u;
    for (i = 0u; i < n; i++) {
        uint32_t bit;
        if (i < j) {
            double tr = re[i];
            double ti = im[i];
            re[i] = re[j];
            im[i] = im[j];
            re[j] = tr;
            im[j] = ti;
        }
        bit = n >> 1;
        while (bit != 0u && (j & bit) != 0u) {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
    }
}

/*
 * Iterative in-place Radix-2 Cooley-Tukey FFT.
 * inverse == 0: forward transform, exp(-2*pi*i*k*n/N)
 * inverse != 0: inverse transform, exp(+2*pi*i*k*n/N) scaled by 1/N
 */
INTERNAL int32_t fft_exec_internal(double *re, double *im, uint32_t n, uint32_t inverse) {
    uint32_t len;
    double sign;

    if (re == (double *)0 || im == (double *)0) {
        return FFT_ERR_ARG;
    }
    if (!is_pow2_internal(n)) {
        return FFT_ERR_SIZE;
    }

    bit_reverse_internal(re, im, n);
    sign = inverse ? 1.0 : -1.0;

    for (len = 2u; len <= n; len <<= 1) {
        uint32_t half = len >> 1;
        double ang = sign * FFT_TWO_PI / (double)len;
        double wlen_re = math_cos(ang);
        double wlen_im = math_sin(ang);
        uint32_t i;

        for (i = 0u; i < n; i += len) {
            uint32_t j;
            /*
             * Periodically recompute twiddle factors from angle to avoid
             * cumulative rounding drift across long stages (up to 4096).
             */
            double w_re = 1.0;
            double w_im = 0.0;
            for (j = 0u; j < half; j++) {
                double u_re;
                double u_im;
                double v_re;
                double v_im;
                double next_re;
                double next_im;

                if (j > 0u && (j & 63u) == 0u) {
                    double cur_ang = ang * (double)j;
                    math_sincos(cur_ang, &w_im, &w_re);
                }

                u_re = re[i + j];
                u_im = im[i + j];
                v_re = re[i + j + half] * w_re - im[i + j + half] * w_im;
                v_im = re[i + j + half] * w_im + im[i + j + half] * w_re;

                re[i + j] = u_re + v_re;
                im[i + j] = u_im + v_im;
                re[i + j + half] = u_re - v_re;
                im[i + j + half] = u_im - v_im;

                next_re = w_re * wlen_re - w_im * wlen_im;
                next_im = w_re * wlen_im + w_im * wlen_re;
                w_re = next_re;
                w_im = next_im;
            }
        }
    }

    if (inverse) {
        double inv_n = 1.0 / (double)n;
        uint32_t i;
        for (i = 0u; i < n; i++) {
            re[i] *= inv_n;
            im[i] *= inv_n;
        }
    }

    return FFT_OK;
}

INTERNAL double window_coeff_internal(uint32_t win_type, uint32_t idx, uint32_t n) {
    double x;
    if (n <= 1u) {
        return 1.0;
    }
    x = FFT_TWO_PI * (double)idx / (double)(n - 1u);
    switch (win_type) {
        case FFT_WIN_RECT:
            return 1.0;
        case FFT_WIN_HANN:
            return 0.5 * (1.0 - math_cos(x));
        case FFT_WIN_HAMMING:
            return 0.54 - 0.46 * math_cos(x);
        case FFT_WIN_BLACKMAN:
            return 0.42 - 0.5 * math_cos(x) + 0.08 * math_cos(2.0 * x);
        default:
            return math_nan();
    }
}

/* ---- Exported buffer accessors ---- */

WASM_EXPORT uint32_t fft_get_max_n(void) {
    return FFT_MAX_N;
}

WASM_EXPORT double *fft_get_re_buf(void) {
    return g_re_buf;
}

WASM_EXPORT double *fft_get_im_buf(void) {
    return g_im_buf;
}

WASM_EXPORT double *fft_get_win_buf(void) {
    return g_win_buf;
}

WASM_EXPORT double *fft_get_spec_buf(void) {
    return g_spec_buf;
}

WASM_EXPORT double *fft_get_conv_a_buf(void) {
    return g_conv_a_re;
}

WASM_EXPORT double *fft_get_conv_b_buf(void) {
    return g_conv_b_re;
}

/* ---- Exported math primitives ---- */

WASM_EXPORT double fft_sin(double x) {
    return math_sin(x);
}

WASM_EXPORT double fft_cos(double x) {
    return math_cos(x);
}

WASM_EXPORT double fft_sqrt(double x) {
    return math_sqrt(x);
}

WASM_EXPORT double fft_log10(double x) {
    return math_log10(x);
}

/* ---- Exported size helpers ---- */

WASM_EXPORT uint32_t fft_is_pow2(uint32_t n) {
    return is_pow2_internal(n);
}

WASM_EXPORT uint32_t fft_next_pow2(uint32_t n) {
    uint32_t p = 2u;
    if (n > FFT_MAX_N) {
        return 0u;
    }
    while (p < n) {
        p <<= 1;
    }
    return p;
}

/* ---- Exported FFT / IFFT API ---- */

WASM_EXPORT int32_t fft_bit_reverse(double *re, double *im, uint32_t n) {
    if (re == (double *)0 || im == (double *)0) {
        return FFT_ERR_ARG;
    }
    if (!is_pow2_internal(n)) {
        return FFT_ERR_SIZE;
    }
    bit_reverse_internal(re, im, n);
    return FFT_OK;
}

WASM_EXPORT int32_t fft_forward(double *re, double *im, uint32_t n) {
    return fft_exec_internal(re, im, n, 0u);
}

WASM_EXPORT int32_t fft_inverse(double *re, double *im, uint32_t n) {
    return fft_exec_internal(re, im, n, 1u);
}

WASM_EXPORT int32_t fft_real_forward(const double *in, double *re_out, double *im_out, uint32_t n) {
    uint32_t i;
    if (in == (const double *)0 || re_out == (double *)0 || im_out == (double *)0) {
        return FFT_ERR_ARG;
    }
    if (!is_pow2_internal(n)) {
        return FFT_ERR_SIZE;
    }
    for (i = 0u; i < n; i++) {
        re_out[i] = in[i];
        im_out[i] = 0.0;
    }
    return fft_exec_internal(re_out, im_out, n, 0u);
}

/* ---- Exported window functions ---- */

WASM_EXPORT double fft_window_coeff(uint32_t win_type, uint32_t idx, uint32_t n) {
    if (n == 0u || idx >= n || win_type > FFT_WIN_BLACKMAN) {
        return math_nan();
    }
    return window_coeff_internal(win_type, idx, n);
}

WASM_EXPORT int32_t fft_window_generate(double *out, uint32_t n, uint32_t win_type) {
    uint32_t i;
    if (out == (double *)0 || n == 0u || n > FFT_MAX_N || win_type > FFT_WIN_BLACKMAN) {
        return FFT_ERR_ARG;
    }
    for (i = 0u; i < n; i++) {
        out[i] = window_coeff_internal(win_type, i, n);
    }
    return FFT_OK;
}

WASM_EXPORT int32_t fft_window_apply(double *data, uint32_t n, uint32_t win_type) {
    uint32_t i;
    if (data == (double *)0 || n == 0u || n > FFT_MAX_N || win_type > FFT_WIN_BLACKMAN) {
        return FFT_ERR_ARG;
    }
    if (win_type == FFT_WIN_RECT) {
        return FFT_OK;
    }
    for (i = 0u; i < n; i++) {
        data[i] *= window_coeff_internal(win_type, i, n);
    }
    return FFT_OK;
}

WASM_EXPORT double fft_window_coherent_gain(uint32_t n, uint32_t win_type) {
    uint32_t i;
    double sum = 0.0;
    if (n == 0u || n > FFT_MAX_N || win_type > FFT_WIN_BLACKMAN) {
        return math_nan();
    }
    for (i = 0u; i < n; i++) {
        sum += window_coeff_internal(win_type, i, n);
    }
    return sum / (double)n;
}

/* ---- Exported spectrum and energy analysis ---- */

WASM_EXPORT int32_t fft_magnitude_spectrum(const double *re, const double *im, double *mag_out, uint32_t n) {
    uint32_t i;
    if (re == (const double *)0 || im == (const double *)0 || mag_out == (double *)0) {
        return FFT_ERR_ARG;
    }
    if (n == 0u || n > FFT_MAX_N) {
        return FFT_ERR_SIZE;
    }
    for (i = 0u; i < n; i++) {
        double p = re[i] * re[i] + im[i] * im[i];
        mag_out[i] = math_sqrt(p);
    }
    return FFT_OK;
}

WASM_EXPORT int32_t fft_power_spectrum(const double *re, const double *im, double *pwr_out, uint32_t n) {
    uint32_t i;
    if (re == (const double *)0 || im == (const double *)0 || pwr_out == (double *)0) {
        return FFT_ERR_ARG;
    }
    if (n == 0u || n > FFT_MAX_N) {
        return FFT_ERR_SIZE;
    }
    for (i = 0u; i < n; i++) {
        pwr_out[i] = re[i] * re[i] + im[i] * im[i];
    }
    return FFT_OK;
}

WASM_EXPORT int32_t fft_power_spectrum_db(const double *re, const double *im, double *db_out, uint32_t n, double floor_db) {
    uint32_t i;
    if (re == (const double *)0 || im == (const double *)0 || db_out == (double *)0) {
        return FFT_ERR_ARG;
    }
    if (n == 0u || n > FFT_MAX_N) {
        return FFT_ERR_SIZE;
    }
    for (i = 0u; i < n; i++) {
        double p = re[i] * re[i] + im[i] * im[i];
        if (p <= 0.0) {
            db_out[i] = floor_db;
        } else {
            double db = 10.0 * math_log10(p);
            db_out[i] = (db < floor_db) ? floor_db : db;
        }
    }
    return FFT_OK;
}

WASM_EXPORT double fft_energy_time(const double *re, const double *im, uint32_t n) {
    uint32_t i;
    double sum = 0.0;
    if (re == (const double *)0 || im == (const double *)0 || n == 0u || n > FFT_MAX_N) {
        return math_nan();
    }
    for (i = 0u; i < n; i++) {
        sum += re[i] * re[i] + im[i] * im[i];
    }
    return sum;
}

WASM_EXPORT double fft_energy_freq(const double *re, const double *im, uint32_t n) {
    uint32_t i;
    double sum = 0.0;
    if (re == (const double *)0 || im == (const double *)0 || n == 0u || n > FFT_MAX_N) {
        return math_nan();
    }
    for (i = 0u; i < n; i++) {
        sum += re[i] * re[i] + im[i] * im[i];
    }
    return sum / (double)n;
}

/* ---- Exported dominant bin and peak frequency estimator ---- */

WASM_EXPORT int32_t fft_dominant_bin(const double *mag, uint32_t n, uint32_t half_only) {
    uint32_t limit;
    uint32_t best_bin = 0u;
    double best_val;
    uint32_t i;

    if (mag == (const double *)0 || n == 0u || n > FFT_MAX_N) {
        return FFT_ERR_ARG;
    }

    limit = half_only ? ((n >> 1) + 1u) : n;
    if (limit > n) {
        limit = n;
    }

    best_val = mag[0];
    for (i = 1u; i < limit; i++) {
        if (mag[i] > best_val) {
            best_val = mag[i];
            best_bin = i;
        }
    }
    return (int32_t)best_bin;
}

WASM_EXPORT double fft_peak_frequency(const double *mag, uint32_t n, double sample_rate, uint32_t use_parabolic) {
    int32_t bin_i;
    uint32_t bin;
    double half_n;
    double frac = 0.0;

    if (mag == (const double *)0 || !is_pow2_internal(n) || sample_rate <= 0.0) {
        return math_nan();
    }

    bin_i = fft_dominant_bin(mag, n, 1u);
    if (bin_i < 0) {
        return math_nan();
    }
    bin = (uint32_t)bin_i;
    half_n = (double)(n >> 1);

    if (use_parabolic && bin > 0u && (double)bin < half_n) {
        double alpha = mag[bin - 1u];
        double beta = mag[bin];
        double gamma = mag[bin + 1u];
        double denom = alpha - 2.0 * beta + gamma;
        if (math_fabs(denom) > 1.0e-18) {
            frac = 0.5 * (alpha - gamma) / denom;
            if (frac > 0.5) frac = 0.5;
            if (frac < -0.5) frac = -0.5;
        }
    }

    return ((double)bin + frac) * sample_rate / (double)n;
}

/* ---- Exported FFT-based 1D real convolution ---- */

WASM_EXPORT int32_t fft_convolve_real(
    const double *a,
    uint32_t a_len,
    const double *b,
    uint32_t b_len,
    double *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t total_len;
    uint32_t n;
    uint32_t i;
    int32_t rc;

    if (a == (const double *)0 || b == (const double *)0 || out == (double *)0) {
        return FFT_ERR_ARG;
    }
    if (a_len == 0u || b_len == 0u) {
        return FFT_ERR_ARG;
    }
    if (a_len > FFT_MAX_N || b_len > FFT_MAX_N) {
        return FFT_ERR_OVERFLOW;
    }

    total_len = a_len + b_len - 1u;
    if (total_len > out_cap) {
        return FFT_ERR_OVERFLOW;
    }

    n = fft_next_pow2(total_len);
    if (n == 0u) {
        return FFT_ERR_OVERFLOW;
    }

    if (a != g_conv_a_re) {
        for (i = 0u; i < a_len; i++) {
            g_conv_a_re[i] = a[i];
        }
    }
    if (b != g_conv_b_re) {
        for (i = 0u; i < b_len; i++) {
            g_conv_b_re[i] = b[i];
        }
    }
    if (n > a_len) {
        zero_f64(g_conv_a_re + a_len, n - a_len);
    }
    if (n > b_len) {
        zero_f64(g_conv_b_re + b_len, n - b_len);
    }
    zero_f64(g_conv_a_im, n);
    zero_f64(g_conv_b_im, n);

    rc = fft_exec_internal(g_conv_a_re, g_conv_a_im, n, 0u);
    if (rc != FFT_OK) {
        return rc;
    }
    rc = fft_exec_internal(g_conv_b_re, g_conv_b_im, n, 0u);
    if (rc != FFT_OK) {
        return rc;
    }

    /* Pointwise complex product A[k] * B[k]. */
    for (i = 0u; i < n; i++) {
        double ar = g_conv_a_re[i];
        double ai = g_conv_a_im[i];
        double br = g_conv_b_re[i];
        double bi = g_conv_b_im[i];
        g_conv_a_re[i] = ar * br - ai * bi;
        g_conv_a_im[i] = ar * bi + ai * br;
    }

    rc = fft_exec_internal(g_conv_a_re, g_conv_a_im, n, 1u);
    if (rc != FFT_OK) {
        return rc;
    }

    for (i = 0u; i < total_len; i++) {
        out[i] = g_conv_a_re[i];
    }
    if (out_len != (uint32_t *)0) {
        *out_len = total_len;
    }
    return FFT_OK;
}

WASM_EXPORT int32_t fft_convolve_real_ret_len(
    const double *a,
    uint32_t a_len,
    const double *b,
    uint32_t b_len,
    double *out,
    uint32_t out_cap
) {
    uint32_t out_len = 0u;
    int32_t rc = fft_convolve_real(a, a_len, b, b_len, out, out_cap, &out_len);
    if (rc != FFT_OK) {
        return rc;
    }
    return (int32_t)out_len;
}

/* ---- Exported built-in self-test ---- */

WASM_EXPORT int32_t fft_selftest(void) {
    const uint32_t n = 64u;
    uint32_t i;
    double e_time;
    double e_freq;
    int32_t peak;
    uint32_t conv_len = 0u;
    const double a[4] = { 1.0, -2.0, 3.0, 0.5 };
    const double b[3] = { 2.0, 1.0, -1.0 };
    const double expect[6] = { 2.0, -3.0, 3.0, 6.0, -2.5, -0.5 };

    /* 1. Single sine tone at bin 7 + Parseval + peak bin detection */
    for (i = 0u; i < n; i++) {
        g_re_buf[i] = math_sin(FFT_TWO_PI * 7.0 * (double)i / (double)n);
        g_im_buf[i] = 0.0;
    }
    e_time = fft_energy_time(g_re_buf, g_im_buf, n);
    if (fft_forward(g_re_buf, g_im_buf, n) != FFT_OK) {
        return -10;
    }
    e_freq = fft_energy_freq(g_re_buf, g_im_buf, n);
    if (math_fabs(e_time - e_freq) > 1.0e-11) {
        return -11;
    }
    if (fft_magnitude_spectrum(g_re_buf, g_im_buf, g_spec_buf, n) != FFT_OK) {
        return -12;
    }
    peak = fft_dominant_bin(g_spec_buf, n, 1u);
    if (peak != 7) {
        return -13;
    }
    if (fft_inverse(g_re_buf, g_im_buf, n) != FFT_OK) {
        return -14;
    }
    for (i = 0u; i < n; i++) {
        double orig = math_sin(FFT_TWO_PI * 7.0 * (double)i / (double)n);
        if (math_fabs(g_re_buf[i] - orig) > 1.0e-11 || math_fabs(g_im_buf[i]) > 1.0e-11) {
            return -15;
        }
    }

    /* 2. Real 1D convolution vs analytic result */
    if (fft_convolve_real(a, 4u, b, 3u, g_spec_buf, FFT_MAX_N, &conv_len) != FFT_OK) {
        return -20;
    }
    if (conv_len != 6u) {
        return -21;
    }
    for (i = 0u; i < 6u; i++) {
        if (math_fabs(g_spec_buf[i] - expect[i]) > 1.0e-11) {
            return -22;
        }
    }

    (void)log2_exact_internal(n);
    return FFT_OK;
}
