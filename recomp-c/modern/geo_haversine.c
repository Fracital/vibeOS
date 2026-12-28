/*
 * Standalone WGS-84 geodesy, Haversine great-circle math, Geohash Base32, and
 * Web Mercator (EPSG:3857) / slippy map tile conversion core for
 * wasm32-freestanding.
 *
 * Backs modern Windows locationapi.dll and Windows Maps coordinate transforms
 * without libm or host imports.
 *
 * Origins and specifications:
 *   - WGS-84 ellipsoid parameters (NIMA TR8350.2 / EPSG:4326):
 *       a = 6378137.0 m, 1/f = 298.257223563, mean R = 6371008.8 m (IUGG).
 *   - Haversine great-circle formula (Sinnott, 1984, Sky & Telescope 68(2):159).
 *   - Forward/reverse spherical azimuth and destination projection (Veness).
 *   - Geohash Base32 encoding and canonical neighbor/border lookup tables
 *     (Gustavo Niemeyer, 2008; alphabet 0123456789bcdefghjkmnpqrstuvwxyz,
 *     precisions 1..12).
 *   - Web Mercator EPSG:3857 spherical projection (R = 6378137.0 m, latitude
 *     clamped to +/-85.05112878 deg) and OpenStreetMap slippy map tile X/Y/Z
 *     plus Microsoft Bing/Windows Maps quadkey encoding.
 *   - Self-contained IEEE Std 754-2008 binary64 sin/cos/tan/asin/acos/atan2/
 *     sqrt/ln/exp using Cody-Waite split range reduction and high-order
 *     polynomials (zero libm imports).
 *
 * Notes on standalone behavior:
 *   - Static buffers only (no heap, no large wasm32 stack frames).
 *   - Zero imports, zero libm dependencies, zero warnings, plain ASCII only.
 *   - Uses uint8_t/uint32_t/int32_t/double ABI types (no signed char exports).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Return codes ---- */

#define GEO_OK            ((int32_t)0)
#define GEO_ERR_ARG       ((int32_t)-1)
#define GEO_ERR_PRECISION ((int32_t)-2)
#define GEO_ERR_FORMAT    ((int32_t)-3)
#define GEO_ERR_ZOOM      ((int32_t)-4)
#define GEO_ERR_RANGE     ((int32_t)-5)

/* ---- Mathematical constants (binary64) ---- */

#define GEO_PI          3.141592653589793238462643383279502884
#define GEO_TWO_PI      6.283185307179586476925286766559005768
#define GEO_HALF_PI     1.570796326794896619231321691639751442
#define GEO_QUARTER_PI  0.785398163397448309615660845819875721
#define GEO_INV_PI_2    0.636619772367581343075535053490057448
#define GEO_PI_6        0.523598775598298873077107230546583814
#define GEO_SQRT2       1.414213562373095048801688724209698079
#define GEO_SQRT3       1.732050807568877293527446341505872367
#define GEO_TAN_PI12    0.267949192431122706472553658494127633 /* 2 - sqrt(3) */
#define GEO_LN2         0.693147180559945309417232121458176568
#define GEO_INV_LN2     1.442695040888963407359924681001892137
#define GEO_DEG_TO_RAD  0.017453292519943295769236907684886127
#define GEO_RAD_TO_DEG  57.295779513082320876798154814105170332

/* Cody-Waite split constants for pi/2 */
#define GEO_PIO2_HI     1.57079632673412561417      /* 0x3ff921fb54400000 */
#define GEO_PIO2_MID    6.07710050630396597660e-11  /* 0x3dd0b4611a600000 */
#define GEO_PIO2_LO     2.02226624879595063154e-21  /* 0x3ba3198a2e037073 */

/* Cody-Waite split constants for ln(2) */
#define GEO_LN2_HI      0.69314718036912381649      /* 0x3fe62e42fee00000 */
#define GEO_LN2_LO      1.90821492927058770002e-10  /* 0x3dea39ef35793c76 */

/* ---- Geodetic constants ---- */

#define GEO_WGS84_A          6378137.0
#define GEO_WGS84_B          6356752.314245179
#define GEO_WGS84_INV_F      298.257223563
#define GEO_EARTH_MEAN_R_M   6371008.8
#define GEO_MERCATOR_MAX_LAT 85.05112878
#define GEO_MERCATOR_MAX_M   20037508.342789244 /* pi * 6378137.0 */

#define GEO_GEOHASH_MIN_PREC 1u
#define GEO_GEOHASH_MAX_PREC 12u
#define GEO_NEIGHBOR_STRIDE  16u
#define GEO_TILE_MAX_ZOOM    30u
#define GEO_QUADKEY_MAX_LEN  24u
#define GEO_MAX_BATCH_PTS    256u

/* ---- Static scratch buffers for host/JS convenience ---- */

static uint8_t g_str_buf[64];
static uint8_t g_neighbors_buf[8u * GEO_NEIGHBOR_STRIDE];
static uint8_t g_quadkey_buf[GEO_QUADKEY_MAX_LEN + 8u];
static double  g_out4_buf[4];
static int32_t g_i32_buf[4];
static double  g_pts_lat[GEO_MAX_BATCH_PTS];
static double  g_pts_lon[GEO_MAX_BATCH_PTS];

WASM_EXPORT uint32_t geo_get_str_buf(void)       { return (uint32_t)(uintptr_t)g_str_buf; }
WASM_EXPORT uint32_t geo_get_neighbors_buf(void) { return (uint32_t)(uintptr_t)g_neighbors_buf; }
WASM_EXPORT uint32_t geo_get_quadkey_buf(void)   { return (uint32_t)(uintptr_t)g_quadkey_buf; }
WASM_EXPORT uint32_t geo_get_out4_buf(void)      { return (uint32_t)(uintptr_t)g_out4_buf; }
WASM_EXPORT uint32_t geo_get_i32_buf(void)       { return (uint32_t)(uintptr_t)g_i32_buf; }
WASM_EXPORT uint32_t geo_get_pts_lat_buf(void)   { return (uint32_t)(uintptr_t)g_pts_lat; }
WASM_EXPORT uint32_t geo_get_pts_lon_buf(void)   { return (uint32_t)(uintptr_t)g_pts_lon; }

/* ---- IEEE-754 binary64 bit helpers ---- */

typedef union {
    double   f;
    uint64_t u;
} geo_f64_bits_t;

INTERNAL double geo_bits_to_f64(uint64_t u) {
    geo_f64_bits_t b;
    b.u = u;
    return b.f;
}

INTERNAL uint64_t geo_f64_to_bits(double f) {
    geo_f64_bits_t b;
    b.f = f;
    return b.u;
}

INTERNAL double geo_nan(void) {
    return geo_bits_to_f64(0x7ff8000000000000ULL);
}

INTERNAL double geo_inf(int32_t neg) {
    return geo_bits_to_f64(neg ? 0xfff0000000000000ULL : 0x7ff0000000000000ULL);
}

INTERNAL int32_t geo_isnan(double x) {
    uint64_t u = geo_f64_to_bits(x) & 0x7fffffffffffffffULL;
    return u > 0x7ff0000000000000ULL;
}

INTERNAL int32_t geo_isinf(double x) {
    uint64_t u = geo_f64_to_bits(x) & 0x7fffffffffffffffULL;
    return u == 0x7ff0000000000000ULL;
}

INTERNAL int32_t geo_isfinite(double x) {
    uint64_t u = geo_f64_to_bits(x) & 0x7fffffffffffffffULL;
    return u < 0x7ff0000000000000ULL;
}

INTERNAL double geo_fabs(double x) {
    return geo_bits_to_f64(geo_f64_to_bits(x) & 0x7fffffffffffffffULL);
}

INTERNAL double geo_copysign(double mag, double sgn) {
    uint64_t m = geo_f64_to_bits(mag) & 0x7fffffffffffffffULL;
    uint64_t s = geo_f64_to_bits(sgn) & 0x8000000000000000ULL;
    return geo_bits_to_f64(m | s);
}

INTERNAL double geo_clamp(double x, double lo, double hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

INTERNAL double geo_ldexp(double x, int32_t exp) {
    if (x == 0.0 || !geo_isfinite(x)) return x;
    int32_t e = exp;
    double r = x;
    while (e > 1022) {
        r *= geo_bits_to_f64(0x7fd0000000000000ULL); /* 2^1022 */
        e -= 1022;
    }
    while (e < -1022) {
        r *= geo_bits_to_f64(0x0010000000000000ULL); /* 2^-1022 */
        e += 1022;
    }
    uint64_t scale_bits = (uint64_t)(e + 1023) << 52;
    return r * geo_bits_to_f64(scale_bits);
}

INTERNAL double geo_frexp(double x, int32_t *out_exp) {
    if (x == 0.0 || !geo_isfinite(x)) {
        *out_exp = 0;
        return x;
    }
    uint64_t u = geo_f64_to_bits(x);
    int32_t e = (int32_t)((u >> 52) & 0x7ffU);
    if (e == 0) {
        /* Subnormal: normalize by multiplying by 2^54. */
        double sx = x * geo_bits_to_f64(0x4350000000000000ULL);
        u = geo_f64_to_bits(sx);
        e = (int32_t)((u >> 52) & 0x7ffU) - 54;
    }
    *out_exp = e - 1022;
    u = (u & 0x800fffffffffffffULL) | 0x3fe0000000000000ULL;
    return geo_bits_to_f64(u);
}

INTERNAL double geo_trunc(double x) {
    if (!geo_isfinite(x)) return x;
    double ax = geo_fabs(x);
    if (ax >= 4503599627370496.0) return x; /* 2^52: already integer */
    int64_t i = (int64_t)x;
    return (double)i;
}

INTERNAL double geo_floor(double x) {
    if (!geo_isfinite(x)) return x;
    double t = geo_trunc(x);
    if (t > x) return t - 1.0;
    return t;
}

INTERNAL double geo_round_even(double x) {
    if (!geo_isfinite(x)) return x;
    double ax = geo_fabs(x);
    if (ax >= 4503599627370496.0) return x;
    double t = geo_floor(ax);
    double frac = ax - t;
    if (frac > 0.5 || (frac == 0.5 && (geo_f64_to_bits(t * 0.5) != geo_f64_to_bits(geo_floor(t * 0.5))))) {
        t += 1.0;
    }
    return geo_copysign(t, x);
}

INTERNAL double geo_fmod(double x, double y) {
    if (!geo_isfinite(x) || y == 0.0 || geo_isnan(y)) return geo_nan();
    if (geo_isinf(y)) return x;
    double q = geo_trunc(x / y);
    double r = x - q * y;
    if (r == 0.0) return geo_copysign(0.0, x);
    return r;
}

/* ---- Core IEEE-754 elementary functions (zero libm) ---- */

INTERNAL double geo_sqrt(double x) {
    if (geo_isnan(x) || x < 0.0) return geo_nan();
    if (x == 0.0 || geo_isinf(x)) return x;

    int32_t e = 0;
    double m = geo_frexp(x, &e); /* m in [0.5, 1.0) */
    if ((e & 1) != 0) {
        m *= 2.0;
        e -= 1;
    }
    /* Initial linear estimate on [0.5, 2.0). */
    double y = 0.41731 + 0.59016 * m;
    /* 4 Newton-Raphson iterations give full 53-bit precision. */
    y = 0.5 * (y + m / y);
    y = 0.5 * (y + m / y);
    y = 0.5 * (y + m / y);
    y = 0.5 * (y + m / y);
    return geo_ldexp(y, e / 2);
}

/* sin(r) on |r| <= pi/4 using degree-15 Taylor polynomial. */
INTERNAL double geo_kernel_sin(double r) {
    double r2 = r * r;
    double p = -1.0 / 1307674368000.0;                 /* -1/15! */
    p = p * r2 + (1.0 / 6227020800.0);                 /* +1/13! */
    p = p * r2 + (-1.0 / 39916800.0);                  /* -1/11! */
    p = p * r2 + (1.0 / 362880.0);                     /* +1/9!  */
    p = p * r2 + (-1.0 / 5040.0);                      /* -1/7!  */
    p = p * r2 + (1.0 / 120.0);                        /* +1/5!  */
    p = p * r2 + (-1.0 / 6.0);                         /* -1/3!  */
    return r + r * r2 * p;
}

/* cos(r) on |r| <= pi/4 using degree-14 Taylor polynomial. */
INTERNAL double geo_kernel_cos(double r) {
    double r2 = r * r;
    double p = -1.0 / 87178291200.0;                   /* -1/14! */
    p = p * r2 + (1.0 / 479001600.0);                  /* +1/12! */
    p = p * r2 + (-1.0 / 3628800.0);                   /* -1/10! */
    p = p * r2 + (1.0 / 40320.0);                      /* +1/8!  */
    p = p * r2 + (-1.0 / 720.0);                       /* -1/6!  */
    p = p * r2 + (1.0 / 24.0);                         /* +1/4!  */
    p = p * r2 + (-0.5);                               /* -1/2!  */
    return 1.0 + r2 * p;
}

/* Reduce x to r in [-pi/4, pi/4], returning quadrant k mod 4. */
INTERNAL int32_t geo_rem_pio2(double x, double *out_r) {
    double w = x;
    if (geo_fabs(w) > 3.0e6) {
        w = geo_fmod(w, GEO_TWO_PI);
    }
    double k_f = geo_round_even(w * GEO_INV_PI_2);
    double r = ((w - k_f * GEO_PIO2_HI) - k_f * GEO_PIO2_MID) - k_f * GEO_PIO2_LO;
    *out_r = r;
    int64_t k = (int64_t)k_f;
    return (int32_t)(k & 3);
}

INTERNAL double geo_sin(double x) {
    if (!geo_isfinite(x)) return geo_nan();
    if (x == 0.0) return x;
    double r = 0.0;
    int32_t q = geo_rem_pio2(x, &r);
    switch (q) {
        case 0: return  geo_kernel_sin(r);
        case 1: return  geo_kernel_cos(r);
        case 2: return -geo_kernel_sin(r);
        default: return -geo_kernel_cos(r);
    }
}

INTERNAL double geo_cos(double x) {
    if (!geo_isfinite(x)) return geo_nan();
    double r = 0.0;
    int32_t q = geo_rem_pio2(x, &r);
    switch (q) {
        case 0: return  geo_kernel_cos(r);
        case 1: return -geo_kernel_sin(r);
        case 2: return -geo_kernel_cos(r);
        default: return  geo_kernel_sin(r);
    }
}

INTERNAL double geo_tan(double x) {
    if (!geo_isfinite(x)) return geo_nan();
    double r = 0.0;
    int32_t q = geo_rem_pio2(x, &r);
    double s = geo_kernel_sin(r);
    double c = geo_kernel_cos(r);
    if ((q & 1) == 0) return s / c;
    return -c / s;
}

/* atan(x) via reduction to [0, tan(pi/12)] and odd degree-21 Taylor series. */
INTERNAL double geo_atan(double x) {
    if (geo_isnan(x)) return x;
    double neg = 0.0;
    if (x < 0.0) {
        neg = 1.0;
        x = -x;
    }
    if (geo_isinf(x)) return neg ? -GEO_HALF_PI : GEO_HALF_PI;

    int32_t inv = 0;
    if (x > 1.0) {
        x = 1.0 / x;
        inv = 1;
    }
    int32_t shift = 0;
    if (x > GEO_TAN_PI12) {
        x = (x * GEO_SQRT3 - 1.0) / (GEO_SQRT3 + x);
        shift = 1;
    }
    double x2 = x * x;
    double p = 1.0 / 21.0;
    p = p * x2 + (-1.0 / 19.0);
    p = p * x2 + ( 1.0 / 17.0);
    p = p * x2 + (-1.0 / 15.0);
    p = p * x2 + ( 1.0 / 13.0);
    p = p * x2 + (-1.0 / 11.0);
    p = p * x2 + ( 1.0 / 9.0);
    p = p * x2 + (-1.0 / 7.0);
    p = p * x2 + ( 1.0 / 5.0);
    p = p * x2 + (-1.0 / 3.0);
    double res = x + x * x2 * p;
    if (shift) res += GEO_PI_6;
    if (inv) res = GEO_HALF_PI - res;
    return neg ? -res : res;
}

INTERNAL double geo_atan2(double y, double x) {
    if (geo_isnan(y) || geo_isnan(x)) return geo_nan();
    if (y == 0.0) {
        int32_t y_neg = (geo_f64_to_bits(y) >> 63) != 0;
        int32_t x_neg = (geo_f64_to_bits(x) >> 63) != 0;
        if (x > 0.0 || (!x_neg && x == 0.0)) return y;
        return y_neg ? -GEO_PI : GEO_PI;
    }
    if (x == 0.0) return y > 0.0 ? GEO_HALF_PI : -GEO_HALF_PI;
    if (geo_isinf(x)) {
        if (geo_isinf(y)) {
            double a = (x > 0.0) ? GEO_QUARTER_PI : (3.0 * GEO_QUARTER_PI);
            return y > 0.0 ? a : -a;
        }
        if (x > 0.0) return geo_copysign(0.0, y);
        return y > 0.0 ? GEO_PI : -GEO_PI;
    }
    if (geo_isinf(y)) return y > 0.0 ? GEO_HALF_PI : -GEO_HALF_PI;

    if (x > 0.0) return geo_atan(y / x);
    double a = geo_atan(y / x);
    return (y >= 0.0) ? (a + GEO_PI) : (a - GEO_PI);
}

INTERNAL double geo_asin(double x) {
    if (geo_isnan(x) || x < -1.0 || x > 1.0) return geo_nan();
    if (x == 1.0) return GEO_HALF_PI;
    if (x == -1.0) return -GEO_HALF_PI;
    return geo_atan2(x, geo_sqrt(1.0 - x * x));
}

INTERNAL double geo_acos(double x) {
    if (geo_isnan(x) || x < -1.0 || x > 1.0) return geo_nan();
    if (x == 1.0) return 0.0;
    if (x == -1.0) return GEO_PI;
    return geo_atan2(geo_sqrt(1.0 - x * x), x);
}

INTERNAL double geo_exp(double x) {
    if (geo_isnan(x)) return x;
    if (x > 709.78271289338397) return geo_inf(0);
    if (x < -745.13321910194122) return 0.0;
    if (x == 0.0) return 1.0;

    double kf = geo_round_even(x * GEO_INV_LN2);
    double r = (x - kf * GEO_LN2_HI) - kf * GEO_LN2_LO;
    /* Degree-12 Taylor polynomial on |r| <= ln(2)/2. */
    double p = 1.0 / 479001600.0;      /* 1/12! */
    p = p * r + (1.0 / 39916800.0);    /* 1/11! */
    p = p * r + (1.0 / 3628800.0);     /* 1/10! */
    p = p * r + (1.0 / 362880.0);      /* 1/9!  */
    p = p * r + (1.0 / 40320.0);       /* 1/8!  */
    p = p * r + (1.0 / 5040.0);        /* 1/7!  */
    p = p * r + (1.0 / 720.0);         /* 1/6!  */
    p = p * r + (1.0 / 120.0);         /* 1/5!  */
    p = p * r + (1.0 / 24.0);          /* 1/4!  */
    p = p * r + (1.0 / 6.0);           /* 1/3!  */
    p = p * r + 0.5;                   /* 1/2!  */
    p = p * r + 1.0;                   /* 1/1!  */
    double er = 1.0 + r * p;
    return geo_ldexp(er, (int32_t)kf);
}

INTERNAL double geo_ln(double x) {
    if (geo_isnan(x) || x < 0.0) return geo_nan();
    if (x == 0.0) return geo_inf(1);
    if (geo_isinf(x)) return x;
    if (x == 1.0) return 0.0;

    int32_t e = 0;
    double m = geo_frexp(x, &e); /* m in [0.5, 1.0) */
    if (m < 0.70710678118654752440) { /* 1/sqrt(2) */
        m *= 2.0;
        e -= 1;
    }
    /* m in [1/sqrt(2), sqrt(2)], so |t| <= (sqrt(2)-1)/(sqrt(2)+1) < 0.1716. */
    double t = (m - 1.0) / (m + 1.0);
    double t2 = t * t;
    double p = 1.0 / 19.0;
    p = p * t2 + (1.0 / 17.0);
    p = p * t2 + (1.0 / 15.0);
    p = p * t2 + (1.0 / 13.0);
    p = p * t2 + (1.0 / 11.0);
    p = p * t2 + (1.0 / 9.0);
    p = p * t2 + (1.0 / 7.0);
    p = p * t2 + (1.0 / 5.0);
    p = p * t2 + (1.0 / 3.0);
    double ln_m = 2.0 * (t + t * t2 * p);
    double ef = (double)e;
    return (ef * GEO_LN2_HI) + (ln_m + ef * GEO_LN2_LO);
}

/* ---- Exported self-contained IEEE-754 math entry points ---- */

WASM_EXPORT double geo_math_sin(double x)            { return geo_sin(x); }
WASM_EXPORT double geo_math_cos(double x)            { return geo_cos(x); }
WASM_EXPORT double geo_math_tan(double x)            { return geo_tan(x); }
WASM_EXPORT double geo_math_asin(double x)           { return geo_asin(x); }
WASM_EXPORT double geo_math_acos(double x)           { return geo_acos(x); }
WASM_EXPORT double geo_math_atan2(double y, double x){ return geo_atan2(y, x); }
WASM_EXPORT double geo_math_sqrt(double x)           { return geo_sqrt(x); }
WASM_EXPORT double geo_math_ln(double x)             { return geo_ln(x); }
WASM_EXPORT double geo_math_exp(double x)            { return geo_exp(x); }

/* ---- Angle normalization helpers ---- */

INTERNAL double geo_norm_lon(double lon_deg) {
    double l = geo_fmod(lon_deg + 180.0, 360.0);
    if (l < 0.0) l += 360.0;
    return l - 180.0;
}

INTERNAL double geo_norm_bearing(double deg) {
    double b = geo_fmod(deg, 360.0);
    if (b < 0.0) b += 360.0;
    return b;
}

/* ---- WGS-84 Haversine great-circle operations ---- */

WASM_EXPORT double geo_haversine_radius_m(double lat1, double lon1,
                                          double lat2, double lon2,
                                          double radius_m) {
    double p1 = lat1 * GEO_DEG_TO_RAD;
    double p2 = lat2 * GEO_DEG_TO_RAD;
    double dp = (lat2 - lat1) * GEO_DEG_TO_RAD;
    double dl = (lon2 - lon1) * GEO_DEG_TO_RAD;

    double sdp = geo_sin(dp * 0.5);
    double sdl = geo_sin(dl * 0.5);
    double a = sdp * sdp + geo_cos(p1) * geo_cos(p2) * sdl * sdl;
    a = geo_clamp(a, 0.0, 1.0);
    double c = 2.0 * geo_atan2(geo_sqrt(a), geo_sqrt(1.0 - a));
    return radius_m * c;
}

WASM_EXPORT double geo_haversine_m(double lat1, double lon1,
                                   double lat2, double lon2) {
    return geo_haversine_radius_m(lat1, lon1, lat2, lon2, GEO_EARTH_MEAN_R_M);
}

WASM_EXPORT double geo_haversine_km(double lat1, double lon1,
                                    double lat2, double lon2) {
    return geo_haversine_radius_m(lat1, lon1, lat2, lon2, GEO_EARTH_MEAN_R_M * 0.001);
}

WASM_EXPORT double geo_initial_bearing_deg(double lat1, double lon1,
                                           double lat2, double lon2) {
    double p1 = lat1 * GEO_DEG_TO_RAD;
    double p2 = lat2 * GEO_DEG_TO_RAD;
    double dl = (lon2 - lon1) * GEO_DEG_TO_RAD;
    double y = geo_sin(dl) * geo_cos(p2);
    double x = geo_cos(p1) * geo_sin(p2) - geo_sin(p1) * geo_cos(p2) * geo_cos(dl);
    return geo_norm_bearing(geo_atan2(y, x) * GEO_RAD_TO_DEG);
}

WASM_EXPORT double geo_final_bearing_deg(double lat1, double lon1,
                                         double lat2, double lon2) {
    double rev = geo_initial_bearing_deg(lat2, lon2, lat1, lon1);
    return geo_norm_bearing(rev + 180.0);
}

WASM_EXPORT int32_t geo_destination(double lat1, double lon1,
                                    double bearing_deg, double distance_m,
                                    double *out_lat, double *out_lon) {
    if (!out_lat || !out_lon) return GEO_ERR_ARG;
    if (!geo_isfinite(lat1) || !geo_isfinite(lon1) ||
        !geo_isfinite(bearing_deg) || !geo_isfinite(distance_m)) {
        return GEO_ERR_RANGE;
    }
    double p1 = lat1 * GEO_DEG_TO_RAD;
    double l1 = lon1 * GEO_DEG_TO_RAD;
    double brng = bearing_deg * GEO_DEG_TO_RAD;
    double ad = distance_m / GEO_EARTH_MEAN_R_M;

    double sin_p1 = geo_sin(p1);
    double cos_p1 = geo_cos(p1);
    double sin_ad = geo_sin(ad);
    double cos_ad = geo_cos(ad);

    double sin_p2 = geo_clamp(sin_p1 * cos_ad + cos_p1 * sin_ad * geo_cos(brng), -1.0, 1.0);
    double p2 = geo_asin(sin_p2);
    double y = geo_sin(brng) * sin_ad * cos_p1;
    double x = cos_ad - sin_p1 * sin_p2;
    double l2 = l1 + geo_atan2(y, x);

    *out_lat = geo_clamp(p2 * GEO_RAD_TO_DEG, -90.0, 90.0);
    *out_lon = geo_norm_lon(l2 * GEO_RAD_TO_DEG);
    return GEO_OK;
}

WASM_EXPORT int32_t geo_midpoint(double lat1, double lon1,
                                 double lat2, double lon2,
                                 double *out_lat, double *out_lon) {
    if (!out_lat || !out_lon) return GEO_ERR_ARG;
    double p1 = lat1 * GEO_DEG_TO_RAD;
    double l1 = lon1 * GEO_DEG_TO_RAD;
    double p2 = lat2 * GEO_DEG_TO_RAD;
    double dl = (lon2 - lon1) * GEO_DEG_TO_RAD;

    double cos_p2 = geo_cos(p2);
    double bx = cos_p2 * geo_cos(dl);
    double by = cos_p2 * geo_sin(dl);
    double cos_p1 = geo_cos(p1);

    double y = geo_sin(p1) + geo_sin(p2);
    double x = geo_sqrt((cos_p1 + bx) * (cos_p1 + bx) + by * by);
    double pm = geo_atan2(y, x);
    double lm = l1 + geo_atan2(by, cos_p1 + bx);

    *out_lat = pm * GEO_RAD_TO_DEG;
    *out_lon = geo_norm_lon(lm * GEO_RAD_TO_DEG);
    return GEO_OK;
}

/* Compute bounding box [min_lat, min_lon, max_lat, max_lon] around (lat, lon)
 * for a spherical radius in meters. */
WASM_EXPORT int32_t geo_bounding_box(double lat, double lon, double radius_m,
                                     double *out_bbox4) {
    if (!out_bbox4) return GEO_ERR_ARG;
    if (!geo_isfinite(lat) || !geo_isfinite(lon) || !geo_isfinite(radius_m) || radius_m < 0.0) {
        return GEO_ERR_RANGE;
    }
    double rad_dist = radius_m / GEO_EARTH_MEAN_R_M;
    double p = geo_clamp(lat, -90.0, 90.0) * GEO_DEG_TO_RAD;
    double l = geo_norm_lon(lon) * GEO_DEG_TO_RAD;

    double min_lat = p - rad_dist;
    double max_lat = p + rad_dist;
    double min_lon;
    double max_lon;

    if (min_lat > -GEO_HALF_PI && max_lat < GEO_HALF_PI) {
        double sin_r = geo_sin(rad_dist);
        double cos_p = geo_cos(p);
        double dlon = (cos_p > 1e-12) ? geo_asin(geo_clamp(sin_r / cos_p, -1.0, 1.0)) : GEO_PI;
        min_lon = l - dlon;
        max_lon = l + dlon;
        if (min_lon < -GEO_PI) min_lon += GEO_TWO_PI;
        if (max_lon >  GEO_PI) max_lon -= GEO_TWO_PI;
    } else {
        /* Box touches or wraps a pole: longitude spans the whole globe. */
        min_lat = geo_clamp(min_lat, -GEO_HALF_PI, GEO_HALF_PI);
        max_lat = geo_clamp(max_lat, -GEO_HALF_PI, GEO_HALF_PI);
        min_lon = -GEO_PI;
        max_lon =  GEO_PI;
    }

    out_bbox4[0] = min_lat * GEO_RAD_TO_DEG;
    out_bbox4[1] = min_lon * GEO_RAD_TO_DEG;
    out_bbox4[2] = max_lat * GEO_RAD_TO_DEG;
    out_bbox4[3] = max_lon * GEO_RAD_TO_DEG;
    return GEO_OK;
}

WASM_EXPORT int32_t geo_bbox_from_points(const double *lats, const double *lons,
                                         uint32_t count, double *out_bbox4) {
    if (!lats || !lons || !out_bbox4 || count == 0u) return GEO_ERR_ARG;
    double min_lat = lats[0], max_lat = lats[0];
    double min_lon = lons[0], max_lon = lons[0];
    for (uint32_t i = 1u; i < count; i++) {
        if (lats[i] < min_lat) min_lat = lats[i];
        if (lats[i] > max_lat) max_lat = lats[i];
        if (lons[i] < min_lon) min_lon = lons[i];
        if (lons[i] > max_lon) max_lon = lons[i];
    }
    out_bbox4[0] = min_lat;
    out_bbox4[1] = min_lon;
    out_bbox4[2] = max_lat;
    out_bbox4[3] = max_lon;
    return GEO_OK;
}

WASM_EXPORT int32_t geo_point_in_radius(double lat1, double lon1,
                                        double lat2, double lon2,
                                        double radius_m) {
    double d = geo_haversine_m(lat1, lon1, lat2, lon2);
    return (d <= radius_m) ? 1 : 0;
}

/* ---- Geohash Base32 (precisions 1..12) ---- */

static const uint8_t k_geohash_alpha[33] = "0123456789bcdefghjkmnpqrstuvwxyz";

/* Reverse lookup table: ASCII byte -> 0..31, or -1 if invalid. */
static const int8_t k_geohash_rev[128] = {
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
     0, 1, 2, 3, 4, 5, 6, 7, 8, 9,-1,-1,-1,-1,-1,-1, /* '0'..'9' */
    -1,-1,10,11,12,13,14,15,16,-1,17,18,-1,19,20,-1, /* 'B'..'O' */
    21,22,23,24,25,26,27,28,29,30,31,-1,-1,-1,-1,-1, /* 'P'..'Z' */
    -1,-1,10,11,12,13,14,15,16,-1,17,18,-1,19,20,-1, /* 'b'..'o' */
    21,22,23,24,25,26,27,28,29,30,31,-1,-1,-1,-1,-1  /* 'p'..'z' */
};

/* Canonical Niemeyer Geohash neighbor and border tables indexed by:
 *   dir: 0 = N (top), 1 = S (bottom), 2 = E (right), 3 = W (left)
 *   parity: 0 = even length, 1 = odd length. */
static const uint8_t k_gh_neighbor[4][2][33] = {
    /* N (top) */
    { "p0r21436x8zb9dcf5h7kjnmqesgutwvy", "bc01fg45238967deuvhjyznpkmstqrwx" },
    /* S (bottom) */
    { "14365h7k9dcfesgujnmqp0r2twvyx8zb", "238967debc01fg45kmstqrwxuvhjyznp" },
    /* E (right) */
    { "bc01fg45238967deuvhjyznpkmstqrwx", "p0r21436x8zb9dcf5h7kjnmqesgutwvy" },
    /* W (left) */
    { "238967debc01fg45kmstqrwxuvhjyznp", "14365h7k9dcfesgujnmqp0r2twvyx8zb" }
};

static const uint8_t k_gh_border[4][2][9] = {
    /* N (top) */
    { "prxz",     "bcfguvyz" },
    /* S (bottom) */
    { "028b",     "0145hjnp" },
    /* E (right) */
    { "bcfguvyz", "prxz"     },
    /* W (left) */
    { "0145hjnp", "028b"     }
};

INTERNAL int32_t geo_gh_char_val(uint8_t c) {
    if (c >= 128u) return -1;
    return (int32_t)k_geohash_rev[c];
}

INTERNAL uint8_t geo_gh_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') return (uint8_t)(c + 32u);
    return c;
}

INTERNAL int32_t geo_gh_in_str(const uint8_t *s, uint8_t c) {
    for (uint32_t i = 0u; s[i] != 0u; i++) {
        if (s[i] == c) return 1;
    }
    return 0;
}

WASM_EXPORT int32_t geo_geohash_encode(double lat, double lon,
                                       uint32_t precision, uint8_t *out_buf) {
    if (!out_buf) return GEO_ERR_ARG;
    if (precision < GEO_GEOHASH_MIN_PREC || precision > GEO_GEOHASH_MAX_PREC) {
        return GEO_ERR_PRECISION;
    }
    if (!geo_isfinite(lat) || !geo_isfinite(lon)) return GEO_ERR_RANGE;

    double clat = geo_clamp(lat, -90.0, 90.0);
    double clon = geo_norm_lon(lon);

    double lat_lo = -90.0, lat_hi = 90.0;
    double lon_lo = -180.0, lon_hi = 180.0;

    uint32_t bit = 0u;
    uint32_t ch = 0u;
    uint32_t idx = 0u;
    uint32_t is_lon = 1u;

    while (idx < precision) {
        if (is_lon) {
            double mid = 0.5 * (lon_lo + lon_hi);
            if (clon >= mid) {
                ch = (ch << 1) | 1u;
                lon_lo = mid;
            } else {
                ch = ch << 1;
                lon_hi = mid;
            }
        } else {
            double mid = 0.5 * (lat_lo + lat_hi);
            if (clat >= mid) {
                ch = (ch << 1) | 1u;
                lat_lo = mid;
            } else {
                ch = ch << 1;
                lat_hi = mid;
            }
        }
        is_lon ^= 1u;
        bit++;
        if (bit == 5u) {
            out_buf[idx++] = k_geohash_alpha[ch & 31u];
            bit = 0u;
            ch = 0u;
        }
    }
    out_buf[precision] = 0u;
    return GEO_OK;
}

WASM_EXPORT int32_t geo_geohash_decode_bbox(const uint8_t *hash, uint32_t len,
                                            double *out_bbox4) {
    if (!hash || !out_bbox4) return GEO_ERR_ARG;
    if (len < GEO_GEOHASH_MIN_PREC || len > GEO_GEOHASH_MAX_PREC) {
        return GEO_ERR_PRECISION;
    }

    double lat_lo = -90.0, lat_hi = 90.0;
    double lon_lo = -180.0, lon_hi = 180.0;
    uint32_t is_lon = 1u;

    for (uint32_t i = 0u; i < len; i++) {
        int32_t v = geo_gh_char_val(hash[i]);
        if (v < 0) return GEO_ERR_FORMAT;
        for (int32_t b = 4; b >= 0; b--) {
            int32_t mask = (v >> b) & 1;
            if (is_lon) {
                double mid = 0.5 * (lon_lo + lon_hi);
                if (mask) lon_lo = mid;
                else      lon_hi = mid;
            } else {
                double mid = 0.5 * (lat_lo + lat_hi);
                if (mask) lat_lo = mid;
                else      lat_hi = mid;
            }
            is_lon ^= 1u;
        }
    }
    out_bbox4[0] = lat_lo;
    out_bbox4[1] = lon_lo;
    out_bbox4[2] = lat_hi;
    out_bbox4[3] = lon_hi;
    return GEO_OK;
}

WASM_EXPORT int32_t geo_geohash_decode(const uint8_t *hash, uint32_t len,
                                       double *out_lat, double *out_lon,
                                       double *out_lat_err, double *out_lon_err) {
    if (!out_lat || !out_lon) return GEO_ERR_ARG;
    double bbox[4];
    int32_t rc = geo_geohash_decode_bbox(hash, len, bbox);
    if (rc != GEO_OK) return rc;
    *out_lat = 0.5 * (bbox[0] + bbox[2]);
    *out_lon = 0.5 * (bbox[1] + bbox[3]);
    if (out_lat_err) *out_lat_err = 0.5 * (bbox[2] - bbox[0]);
    if (out_lon_err) *out_lon_err = 0.5 * (bbox[3] - bbox[1]);
    return GEO_OK;
}

/* Cardinal adjacent geohash: dir in {0:N, 1:S, 2:E, 3:W}.
 * Recursive implementation matches Niemeyer's canonical algorithm; max depth
 * is GEO_GEOHASH_MAX_PREC (12), well within the wasm32 stack limit. */
INTERNAL int32_t geo_gh_adjacent_cardinal(const uint8_t *src, uint32_t len,
                                          uint32_t dir, uint8_t *dst) {
    if (len == 0u || dir > 3u) return GEO_ERR_FORMAT;
    uint8_t last = geo_gh_lower(src[len - 1u]);
    int32_t last_val = geo_gh_char_val(last);
    if (last_val < 0) return GEO_ERR_FORMAT;

    uint32_t parity = len & 1u;

    /* Copy prefix into dst (may recurse in place on prefix). */
    for (uint32_t i = 0u; i + 1u < len; i++) {
        uint8_t c = geo_gh_lower(src[i]);
        if (geo_gh_char_val(c) < 0) return GEO_ERR_FORMAT;
        dst[i] = c;
    }

    if (len > 1u && geo_gh_in_str(k_gh_border[dir][parity], last)) {
        uint8_t parent[GEO_GEOHASH_MAX_PREC + 1u];
        int32_t rc = geo_gh_adjacent_cardinal(dst, len - 1u, dir, parent);
        if (rc != GEO_OK) return rc;
        for (uint32_t i = 0u; i + 1u < len; i++) {
            dst[i] = parent[i];
        }
    }

    /* Map last char index in neighbor table back to alphabet char. */
    const uint8_t *tbl = k_gh_neighbor[dir][parity];
    int32_t pos = -1;
    for (int32_t i = 0; i < 32; i++) {
        if (tbl[i] == last) {
            pos = i;
            break;
        }
    }
    if (pos < 0) return GEO_ERR_FORMAT;
    dst[len - 1u] = k_geohash_alpha[pos];
    dst[len] = 0u;
    return GEO_OK;
}

/* Compute neighbor in direction (dir_lat, dir_lon) where each is in {-1, 0, 1}. */
WASM_EXPORT int32_t geo_geohash_neighbor(const uint8_t *hash, uint32_t len,
                                         int32_t dir_lat, int32_t dir_lon,
                                         uint8_t *out_buf) {
    if (!hash || !out_buf) return GEO_ERR_ARG;
    if (len < GEO_GEOHASH_MIN_PREC || len > GEO_GEOHASH_MAX_PREC) {
        return GEO_ERR_PRECISION;
    }
    if (dir_lat < -1 || dir_lat > 1 || dir_lon < -1 || dir_lon > 1) {
        return GEO_ERR_ARG;
    }

    /* Validate and copy normalized lowercase hash first. */
    uint8_t cur[GEO_GEOHASH_MAX_PREC + 1u];
    uint8_t tmp[GEO_GEOHASH_MAX_PREC + 1u];
    for (uint32_t i = 0u; i < len; i++) {
        uint8_t c = geo_gh_lower(hash[i]);
        if (geo_gh_char_val(c) < 0) return GEO_ERR_FORMAT;
        cur[i] = c;
    }
    cur[len] = 0u;

    int32_t rc = GEO_OK;
    if (dir_lat == 1) {
        rc = geo_gh_adjacent_cardinal(cur, len, 0u, tmp);
        if (rc != GEO_OK) return rc;
        for (uint32_t i = 0u; i <= len; i++) cur[i] = tmp[i];
    } else if (dir_lat == -1) {
        rc = geo_gh_adjacent_cardinal(cur, len, 1u, tmp);
        if (rc != GEO_OK) return rc;
        for (uint32_t i = 0u; i <= len; i++) cur[i] = tmp[i];
    }

    if (dir_lon == 1) {
        rc = geo_gh_adjacent_cardinal(cur, len, 2u, tmp);
        if (rc != GEO_OK) return rc;
        for (uint32_t i = 0u; i <= len; i++) cur[i] = tmp[i];
    } else if (dir_lon == -1) {
        rc = geo_gh_adjacent_cardinal(cur, len, 3u, tmp);
        if (rc != GEO_OK) return rc;
        for (uint32_t i = 0u; i <= len; i++) cur[i] = tmp[i];
    }

    for (uint32_t i = 0u; i <= len; i++) out_buf[i] = cur[i];
    return GEO_OK;
}

/* Write all 8 neighbors in order [N, NE, E, SE, S, SW, W, NW] into out_buf
 * with fixed stride GEO_NEIGHBOR_STRIDE (16 bytes each, total 128 bytes). */
WASM_EXPORT int32_t geo_geohash_neighbors8(const uint8_t *hash, uint32_t len,
                                           uint8_t *out_buf) {
    static const int8_t k_dirs[8][2] = {
        {  1,  0 }, /* N  */
        {  1,  1 }, /* NE */
        {  0,  1 }, /* E  */
        { -1,  1 }, /* SE */
        { -1,  0 }, /* S  */
        { -1, -1 }, /* SW */
        {  0, -1 }, /* W  */
        {  1, -1 }  /* NW */
    };
    if (!hash || !out_buf) return GEO_ERR_ARG;
    for (uint32_t i = 0u; i < 8u * GEO_NEIGHBOR_STRIDE; i++) out_buf[i] = 0u;
    for (uint32_t d = 0u; d < 8u; d++) {
        int32_t rc = geo_geohash_neighbor(hash, len, (int32_t)k_dirs[d][0],
                                          (int32_t)k_dirs[d][1],
                                          out_buf + d * GEO_NEIGHBOR_STRIDE);
        if (rc != GEO_OK) return rc;
    }
    return GEO_OK;
}

WASM_EXPORT int32_t geo_geohash_cell_size_m(uint32_t precision, double at_lat,
                                            double *out_height_m, double *out_width_m) {
    if (!out_height_m || !out_width_m) return GEO_ERR_ARG;
    if (precision < GEO_GEOHASH_MIN_PREC || precision > GEO_GEOHASH_MAX_PREC) {
        return GEO_ERR_PRECISION;
    }
    uint32_t total_bits = precision * 5u;
    uint32_t lon_bits = (total_bits + 1u) / 2u;
    uint32_t lat_bits = total_bits / 2u;
    double dlat = 180.0 / geo_ldexp(1.0, (int32_t)lat_bits);
    double dlon = 360.0 / geo_ldexp(1.0, (int32_t)lon_bits);
    double clat = geo_clamp(at_lat, -90.0, 90.0);
    *out_height_m = GEO_EARTH_MEAN_R_M * (dlat * GEO_DEG_TO_RAD);
    *out_width_m  = GEO_EARTH_MEAN_R_M * geo_cos(clat * GEO_DEG_TO_RAD) * (dlon * GEO_DEG_TO_RAD);
    return GEO_OK;
}

/* ---- Web Mercator (EPSG:3857) & Slippy Map Tile X/Y/Z ---- */

WASM_EXPORT double geo_mercator_clamp_lat(double lat) {
    return geo_clamp(lat, -GEO_MERCATOR_MAX_LAT, GEO_MERCATOR_MAX_LAT);
}

WASM_EXPORT int32_t geo_mercator_from_latlon(double lat, double lon,
                                             double *out_x, double *out_y) {
    if (!out_x || !out_y) return GEO_ERR_ARG;
    if (!geo_isfinite(lat) || !geo_isfinite(lon)) return GEO_ERR_RANGE;

    double clat = geo_mercator_clamp_lat(lat);
    double clon = geo_clamp(lon, -180.0, 180.0);
    double phi = clat * GEO_DEG_TO_RAD;
    double x = GEO_WGS84_A * (clon * GEO_DEG_TO_RAD);
    double y = GEO_WGS84_A * geo_ln(geo_tan(GEO_QUARTER_PI + 0.5 * phi));

    *out_x = geo_clamp(x, -GEO_MERCATOR_MAX_M, GEO_MERCATOR_MAX_M);
    *out_y = geo_clamp(y, -GEO_MERCATOR_MAX_M, GEO_MERCATOR_MAX_M);
    return GEO_OK;
}

WASM_EXPORT int32_t geo_mercator_to_latlon(double x, double y,
                                           double *out_lat, double *out_lon) {
    if (!out_lat || !out_lon) return GEO_ERR_ARG;
    if (!geo_isfinite(x) || !geo_isfinite(y)) return GEO_ERR_RANGE;

    double cx = geo_clamp(x, -GEO_MERCATOR_MAX_M, GEO_MERCATOR_MAX_M);
    double cy = geo_clamp(y, -GEO_MERCATOR_MAX_M, GEO_MERCATOR_MAX_M);

    double lon = (cx / GEO_WGS84_A) * GEO_RAD_TO_DEG;
    double lat = (2.0 * geo_atan(geo_exp(cy / GEO_WGS84_A)) - GEO_HALF_PI) * GEO_RAD_TO_DEG;

    *out_lat = geo_mercator_clamp_lat(lat);
    *out_lon = geo_clamp(lon, -180.0, 180.0);
    return GEO_OK;
}

WASM_EXPORT int32_t geo_tile_from_latlon_frac(double lat, double lon, uint32_t zoom,
                                              double *out_fx, double *out_fy) {
    if (!out_fx || !out_fy) return GEO_ERR_ARG;
    if (zoom > GEO_TILE_MAX_ZOOM) return GEO_ERR_ZOOM;
    if (!geo_isfinite(lat) || !geo_isfinite(lon)) return GEO_ERR_RANGE;

    double clat = geo_mercator_clamp_lat(lat);
    double clon = geo_norm_lon(lon);
    double phi = clat * GEO_DEG_TO_RAD;
    double n = geo_ldexp(1.0, (int32_t)zoom);

    double fx = ((clon + 180.0) / 360.0) * n;
    double sin_phi = geo_sin(phi);
    double cos_phi = geo_cos(phi);
    double fy = (1.0 - geo_ln(sin_phi / cos_phi + 1.0 / cos_phi) / GEO_PI) * 0.5 * n;

    *out_fx = geo_clamp(fx, 0.0, n);
    *out_fy = geo_clamp(fy, 0.0, n);
    return GEO_OK;
}

WASM_EXPORT int32_t geo_tile_from_latlon(double lat, double lon, uint32_t zoom,
                                         int32_t *out_x, int32_t *out_y) {
    if (!out_x || !out_y) return GEO_ERR_ARG;
    double fx = 0.0, fy = 0.0;
    int32_t rc = geo_tile_from_latlon_frac(lat, lon, zoom, &fx, &fy);
    if (rc != GEO_OK) return rc;
    uint32_t max_tile = (zoom == 0u) ? 0u : ((1u << zoom) - 1u);
    int32_t tx = (int32_t)geo_floor(fx);
    int32_t ty = (int32_t)geo_floor(fy);
    if (tx < 0) tx = 0;
    if ((uint32_t)tx > max_tile) tx = (int32_t)max_tile;
    if (ty < 0) ty = 0;
    if ((uint32_t)ty > max_tile) ty = (int32_t)max_tile;
    *out_x = tx;
    *out_y = ty;
    return GEO_OK;
}

WASM_EXPORT int32_t geo_tile_to_latlon(double x, double y, uint32_t zoom,
                                       double *out_lat, double *out_lon) {
    if (!out_lat || !out_lon) return GEO_ERR_ARG;
    if (zoom > GEO_TILE_MAX_ZOOM) return GEO_ERR_ZOOM;
    if (!geo_isfinite(x) || !geo_isfinite(y)) return GEO_ERR_RANGE;

    double n = geo_ldexp(1.0, (int32_t)zoom);
    double lon = (x / n) * 360.0 - 180.0;
    double merc_n = GEO_PI * (1.0 - 2.0 * (y / n));
    double lat = (2.0 * geo_atan(geo_exp(merc_n)) - GEO_HALF_PI) * GEO_RAD_TO_DEG;

    *out_lat = geo_mercator_clamp_lat(lat);
    *out_lon = geo_clamp(lon, -180.0, 180.0);
    return GEO_OK;
}

WASM_EXPORT int32_t geo_tile_bbox(int32_t x, int32_t y, uint32_t zoom,
                                  double *out_bbox4) {
    if (!out_bbox4) return GEO_ERR_ARG;
    double nw_lat = 0.0, nw_lon = 0.0;
    double se_lat = 0.0, se_lon = 0.0;
    int32_t rc = geo_tile_to_latlon((double)x, (double)y, zoom, &nw_lat, &nw_lon);
    if (rc != GEO_OK) return rc;
    rc = geo_tile_to_latlon((double)(x + 1), (double)(y + 1), zoom, &se_lat, &se_lon);
    if (rc != GEO_OK) return rc;
    out_bbox4[0] = se_lat; /* min_lat */
    out_bbox4[1] = nw_lon; /* min_lon */
    out_bbox4[2] = nw_lat; /* max_lat */
    out_bbox4[3] = se_lon; /* max_lon */
    return GEO_OK;
}

WASM_EXPORT int32_t geo_tile_pixel_from_latlon(double lat, double lon,
                                               uint32_t zoom, uint32_t tile_size,
                                               int32_t *out_tx, int32_t *out_ty,
                                               int32_t *out_px, int32_t *out_py) {
    if (!out_tx || !out_ty || !out_px || !out_py || tile_size == 0u) return GEO_ERR_ARG;
    double fx = 0.0, fy = 0.0;
    int32_t rc = geo_tile_from_latlon_frac(lat, lon, zoom, &fx, &fy);
    if (rc != GEO_OK) return rc;
    uint32_t max_tile = (zoom == 0u) ? 0u : ((1u << zoom) - 1u);
    double flx = geo_floor(fx);
    double fly = geo_floor(fy);
    int32_t tx = (int32_t)flx;
    int32_t ty = (int32_t)fly;
    int32_t px = (int32_t)geo_floor((fx - flx) * (double)tile_size);
    int32_t py = (int32_t)geo_floor((fy - fly) * (double)tile_size);
    if (tx < 0) tx = 0;
    if ((uint32_t)tx > max_tile) { tx = (int32_t)max_tile; px = (int32_t)tile_size - 1; }
    if (ty < 0) ty = 0;
    if ((uint32_t)ty > max_tile) { ty = (int32_t)max_tile; py = (int32_t)tile_size - 1; }
    if (px < 0) px = 0;
    if ((uint32_t)px >= tile_size) px = (int32_t)tile_size - 1;
    if (py < 0) py = 0;
    if ((uint32_t)py >= tile_size) py = (int32_t)tile_size - 1;
    *out_tx = tx;
    *out_ty = ty;
    *out_px = px;
    *out_py = py;
    return GEO_OK;
}

WASM_EXPORT double geo_tile_resolution_m(double lat, uint32_t zoom, uint32_t tile_size) {
    if (zoom > GEO_TILE_MAX_ZOOM || tile_size == 0u) return geo_nan();
    double clat = geo_mercator_clamp_lat(lat);
    double circ = GEO_TWO_PI * GEO_WGS84_A;
    double n = geo_ldexp(1.0, (int32_t)zoom);
    return (geo_cos(clat * GEO_DEG_TO_RAD) * circ) / ((double)tile_size * n);
}

WASM_EXPORT int32_t geo_tile_to_quadkey(int32_t x, int32_t y, uint32_t zoom,
                                        uint8_t *out_buf) {
    if (!out_buf) return GEO_ERR_ARG;
    if (zoom == 0u || zoom > GEO_QUADKEY_MAX_LEN) return GEO_ERR_ZOOM;
    if (x < 0 || y < 0) return GEO_ERR_RANGE;
    for (uint32_t i = zoom; i > 0u; i--) {
        uint8_t digit = (uint8_t)'0';
        int32_t mask = 1 << (i - 1u);
        if ((x & mask) != 0) digit = (uint8_t)(digit + 1u);
        if ((y & mask) != 0) digit = (uint8_t)(digit + 2u);
        out_buf[zoom - i] = digit;
    }
    out_buf[zoom] = 0u;
    return GEO_OK;
}

WASM_EXPORT int32_t geo_quadkey_to_tile(const uint8_t *quadkey, uint32_t len,
                                        int32_t *out_x, int32_t *out_y,
                                        uint32_t *out_zoom) {
    if (!quadkey || !out_x || !out_y || !out_zoom) return GEO_ERR_ARG;
    if (len == 0u || len > GEO_QUADKEY_MAX_LEN) return GEO_ERR_ZOOM;
    int32_t x = 0;
    int32_t y = 0;
    for (uint32_t i = len; i > 0u; i--) {
        uint8_t c = quadkey[len - i];
        int32_t mask = 1 << (i - 1u);
        switch (c) {
            case '0': break;
            case '1': x |= mask; break;
            case '2': y |= mask; break;
            case '3': x |= mask; y |= mask; break;
            default:  return GEO_ERR_FORMAT;
        }
    }
    *out_x = x;
    *out_y = y;
    *out_zoom = len;
    return GEO_OK;
}
