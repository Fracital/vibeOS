/*
 * Modern Windows locationapi.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Location API SDK contracts:
 *       locationapi.h (LOCATION_REPORT_STATUS, LOCATION_DESIRED_ACCURACY,
 *                      ILocation, ILatLongReport, ICivicAddressReport,
 *                      ILocationReport, CLSID_Location, IID_* constants)
 *       winerror.h    (S_OK, S_FALSE, E_FAIL, E_INVALIDARG, E_POINTER,
 *                      E_OUTOFMEMORY, E_ACCESSDENIED, E_HANDLE, E_NOTIMPL,
 *                      E_UNEXPECTED, HRESULT_FROM_WIN32(ERROR_NOT_FOUND))
 *   - WGS-84 ellipsoid parameters (NIMA TR8350.2 / NGA.STND.0036_1.0.0_WGS84):
 *       a = 6378137.0 m, 1/f = 298.257223563, b = 6356752.314245179 m,
 *       mean radius R_1 = (2a + b) / 3 = 6371008.7714150598 m
 *   - Spherical geodesic formulas (Haversine great-circle distance,
 *     initial/final bearing, destination point, midpoint)
 *   - Repo reference:
 *       rust/crates/vibe-win/src/wireless_bt/winusb_wpd_sensors.rs
 *
 * Zero imports, static pools, honest unavailable default (REPORT_NOT_SUPPORTED
 * and E_ELEMENT_NOT_FOUND when no report is staged), no fake GPS coordinates,
 * plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / Location API types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t BOOL;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint64_t FILETIME64;

#define LOC_TRUE  1u
#define LOC_FALSE 0u

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                 ((HRESULT)0x00000000)
#define S_FALSE              ((HRESULT)0x00000001)
#define E_NOTIMPL            ((HRESULT)0x80004001)
#define E_POINTER            ((HRESULT)0x80004003)
#define E_FAIL               ((HRESULT)0x80004005)
#define E_UNEXPECTED         ((HRESULT)0x8000FFFF)
#define E_ACCESSDENIED       ((HRESULT)0x80070005)
#define E_HANDLE             ((HRESULT)0x80070006)
#define E_OUTOFMEMORY        ((HRESULT)0x8007000E)
#define E_INVALIDARG         ((HRESULT)0x80070057)
#define E_ELEMENT_NOT_FOUND  ((HRESULT)0x80070490) /* HRESULT_FROM_WIN32(1168) */
#define E_INSUFFICIENT_BUF   ((HRESULT)0x8007007A) /* HRESULT_FROM_WIN32(122)  */

/* ---- LOCATION_REPORT_STATUS (locationapi.h) ---- */

#define REPORT_NOT_SUPPORTED 0u
#define REPORT_ERROR         1u
#define REPORT_ACCESS_DENIED 2u
#define REPORT_INITIALIZING  3u
#define REPORT_RUNNING       4u

/* ---- LOCATION_DESIRED_ACCURACY (locationapi.h) ---- */

#define LOCATION_DESIRED_ACCURACY_DEFAULT 0u
#define LOCATION_DESIRED_ACCURACY_HIGH    1u

/* ---- Civic address field IDs (ICivicAddressReport) ---- */

#define CIVIC_FIELD_ADDRESS_LINE_1  1u
#define CIVIC_FIELD_ADDRESS_LINE_2  2u
#define CIVIC_FIELD_CITY            3u
#define CIVIC_FIELD_STATE_PROVINCE  4u
#define CIVIC_FIELD_POSTAL_CODE     5u
#define CIVIC_FIELD_COUNTRY_REGION  6u

/* ---- WGS-84 & mathematical constants ---- */

#define LOC_PI              3.14159265358979323846
#define LOC_HALF_PI         1.57079632679489661923
#define LOC_TWO_PI          6.28318530717958647692
#define LOC_DEG_TO_RAD      (LOC_PI / 180.0)
#define LOC_RAD_TO_DEG      (180.0 / LOC_PI)

#define WGS84_SEMI_MAJOR_M  6378137.0
#define WGS84_INV_FLAT      298.257223563
#define WGS84_FLATTENING    (1.0 / WGS84_INV_FLAT)
#define WGS84_SEMI_MINOR_M  6356752.314245179
#define WGS84_ECCENTRICITY2 0.0066943799901413165
#define WGS84_MEAN_RADIUS_M 6371008.7714150598

#define LOC_METERS_PER_MILE 1609.344
#define LOC_METERS_PER_NM   1852.0

/* ---- Static pool capacities ---- */

#define LOC_MAX_SESSIONS        16u
#define LOC_MAX_LATLONG_REPORTS 32u
#define LOC_MAX_CIVIC_REPORTS   32u
#define LOC_CIVIC_FIELD_MAX     64u
#define LOC_SCRATCH_SIZE        1024u

#define LOC_SESSION_HANDLE_BASE 0x1000u
#define LOC_LATLONG_HANDLE_BASE 0x2000u
#define LOC_CIVIC_HANDLE_BASE   0x3000u

/* ---- Freestanding memory & string helpers ---- */

INTERNAL void loc_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL size_t loc_strlen(const char *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL HRESULT loc_copy_str(char *dst, DWORD dst_len, const char *src) {
    size_t slen;
    size_t i;
    if (!dst || !src) {
        return E_POINTER;
    }
    slen = loc_strlen(src);
    if (dst_len == 0u || (size_t)dst_len <= slen) {
        if (dst_len > 0u) {
            dst[0] = '\0';
        }
        return E_INSUFFICIENT_BUF;
    }
    for (i = 0; i < slen; i++) {
        dst[i] = src[i];
    }
    dst[slen] = '\0';
    return S_OK;
}

INTERNAL void loc_copy_str_trunc(char *dst, size_t dst_len, const char *src) {
    size_t i = 0;
    if (!dst || dst_len == 0) {
        return;
    }
    if (!src) {
        dst[0] = '\0';
        return;
    }
    while (i + 1 < dst_len && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

/* ---- Freestanding IEEE-754 double math (no libm / no builtins) ---- */

typedef union {
    double   d;
    uint64_t u;
} loc_d64;

INTERNAL int loc_isnan(double x) {
    loc_d64 v;
    v.d = x;
    return ((v.u & 0x7FF0000000000000ULL) == 0x7FF0000000000000ULL) &&
           ((v.u & 0x000FFFFFFFFFFFFFULL) != 0ULL);
}

INTERNAL int loc_isinf(double x) {
    loc_d64 v;
    v.d = x;
    return (v.u & 0x7FFFFFFFFFFFFFFFULL) == 0x7FF0000000000000ULL;
}

INTERNAL int loc_isfinite(double x) {
    loc_d64 v;
    v.d = x;
    return (v.u & 0x7FF0000000000000ULL) != 0x7FF0000000000000ULL;
}

INTERNAL double loc_fabs(double x) {
    loc_d64 v;
    v.d = x;
    v.u &= 0x7FFFFFFFFFFFFFFFULL;
    return v.d;
}

INTERNAL double loc_trunc(double x) {
    loc_d64 v;
    uint64_t sign;
    int64_t exp;
    uint64_t frac_mask;

    v.d = x;
    exp = (int64_t)((v.u >> 52) & 0x7FFULL) - 1023;
    if (exp < 0) {
        sign = v.u & 0x8000000000000000ULL;
        v.u = sign;
        return v.d;
    }
    if (exp >= 52) {
        return x;
    }
    frac_mask = (1ULL << (52 - exp)) - 1ULL;
    v.u &= ~frac_mask;
    return v.d;
}

INTERNAL double loc_floor(double x) {
    double t;
    if (!loc_isfinite(x)) {
        return x;
    }
    t = loc_trunc(x);
    if (x < t) {
        return t - 1.0;
    }
    return t;
}

INTERNAL double loc_fmod(double x, double y) {
    double q;
    if (!loc_isfinite(x) || loc_isnan(y) || y == 0.0) {
        loc_d64 nan_v;
        nan_v.u = 0x7FF8000000000000ULL;
        return nan_v.d;
    }
    if (!loc_isfinite(y)) {
        return x;
    }
    q = loc_trunc(x / y);
    return x - q * y;
}

INTERNAL double loc_sqrt(double x) {
    loc_d64 v;
    double g;
    int i;

    if (loc_isnan(x) || x < 0.0) {
        v.u = 0x7FF8000000000000ULL;
        return v.d;
    }
    if (x == 0.0 || loc_isinf(x)) {
        return x;
    }

    /* Initial guess by halving the IEEE-754 exponent. */
    v.d = x;
    v.u = (v.u >> 1) + 0x1FF8000000000000ULL;
    g = v.d;

    /* 7 Newton-Raphson iterations converge to full 53-bit precision. */
    for (i = 0; i < 7; i++) {
        g = 0.5 * (g + x / g);
    }
    return g;
}

/* Kernel sin(r) for r in [-pi/4, pi/4]. */
INTERNAL double loc_sin_kernel(double r) {
    double r2 = r * r;
    double term = r;
    double sum = r;
    int k;
    for (k = 1; k <= 9; k++) {
        term *= -r2 / (double)((2 * k) * (2 * k + 1));
        sum += term;
    }
    return sum;
}

/* Kernel cos(r) for r in [-pi/4, pi/4]. */
INTERNAL double loc_cos_kernel(double r) {
    double r2 = r * r;
    double term = 1.0;
    double sum = 1.0;
    int k;
    for (k = 1; k <= 9; k++) {
        term *= -r2 / (double)((2 * k - 1) * (2 * k));
        sum += term;
    }
    return sum;
}

INTERNAL void loc_sincos(double x, double *out_s, double *out_c) {
    double k_real;
    int64_t k;
    int quad;
    double r;
    double s, c;

    if (!loc_isfinite(x)) {
        loc_d64 nan_v;
        nan_v.u = 0x7FF8000000000000ULL;
        *out_s = nan_v.d;
        *out_c = nan_v.d;
        return;
    }

    /* Reduce to [-pi/4, pi/4] using quadrants of pi/2. */
    k_real = loc_floor(x / LOC_HALF_PI + 0.5);
    r = x - k_real * LOC_HALF_PI;
    k = (int64_t)loc_fmod(k_real, 4.0);
    quad = (int)((k + 4) & 3);

    s = loc_sin_kernel(r);
    c = loc_cos_kernel(r);

    if (quad == 0) {
        *out_s = s;
        *out_c = c;
    } else if (quad == 1) {
        *out_s = c;
        *out_c = -s;
    } else if (quad == 2) {
        *out_s = -s;
        *out_c = -c;
    } else {
        *out_s = -c;
        *out_c = s;
    }
}

INTERNAL double loc_sin(double x) {
    double s, c;
    loc_sincos(x, &s, &c);
    return s;
}

INTERNAL double loc_cos(double x) {
    double s, c;
    loc_sincos(x, &s, &c);
    return c;
}

/* Kernel atan(x) for |x| <= 1, reduced further at tan(pi/12) for fast convergence. */
INTERNAL double loc_atan_unit(double x) {
    static const double TAN_PI_12 = 0.26794919243112270647;
    static const double TAN_PI_6  = 0.57735026918962576451;
    static const double PI_6      = 0.52359877559829887308;
    int neg = 0;
    int shifted = 0;
    double x2, term, sum;
    int k;

    if (x < 0.0) {
        neg = 1;
        x = -x;
    }
    if (x > TAN_PI_12) {
        x = (x - TAN_PI_6) / (1.0 + x * TAN_PI_6);
        shifted = 1;
    }

    x2 = x * x;
    term = x;
    sum = x;
    for (k = 1; k <= 14; k++) {
        term *= -x2;
        sum += term / (double)(2 * k + 1);
    }

    if (shifted) {
        sum += PI_6;
    }
    return neg ? -sum : sum;
}

INTERNAL double loc_atan(double x) {
    if (loc_isnan(x)) {
        return x;
    }
    if (x > 1.0) {
        return LOC_HALF_PI - loc_atan_unit(1.0 / x);
    }
    if (x < -1.0) {
        return -LOC_HALF_PI - loc_atan_unit(1.0 / x);
    }
    return loc_atan_unit(x);
}

INTERNAL double loc_atan2(double y, double x) {
    if (loc_isnan(y) || loc_isnan(x)) {
        loc_d64 nan_v;
        nan_v.u = 0x7FF8000000000000ULL;
        return nan_v.d;
    }
    if (x > 0.0) {
        return loc_atan(y / x);
    }
    if (x < 0.0) {
        if (y >= 0.0) {
            return loc_atan(y / x) + LOC_PI;
        }
        return loc_atan(y / x) - LOC_PI;
    }
    if (y > 0.0) {
        return LOC_HALF_PI;
    }
    if (y < 0.0) {
        return -LOC_HALF_PI;
    }
    return 0.0;
}

INTERNAL double loc_asin(double x) {
    double denom;
    if (loc_isnan(x) || x < -1.0 || x > 1.0) {
        loc_d64 nan_v;
        nan_v.u = 0x7FF8000000000000ULL;
        return nan_v.d;
    }
    if (x == 1.0) {
        return LOC_HALF_PI;
    }
    if (x == -1.0) {
        return -LOC_HALF_PI;
    }
    denom = loc_sqrt(1.0 - x * x);
    return loc_atan2(x, denom);
}

/* ---- Static state pools ---- */

typedef struct {
    BYTE  in_use;
    DWORD status;
    DWORD desired_accuracy;
    DWORD report_interval_ms;
    DWORD default_latlong_handle;
    DWORD default_civic_handle;
} loc_session_t;

typedef struct {
    BYTE       in_use;
    DWORD      session_handle;
    double     latitude;
    double     longitude;
    double     error_radius_m;
    double     altitude_m;
    double     altitude_error_m;
    double     heading_deg;
    double     speed_mps;
    BYTE       has_motion;
    FILETIME64 timestamp_ft;
} loc_latlong_report_t;

typedef struct {
    BYTE       in_use;
    DWORD      session_handle;
    FILETIME64 timestamp_ft;
    char       address_line1[LOC_CIVIC_FIELD_MAX];
    char       address_line2[LOC_CIVIC_FIELD_MAX];
    char       city[LOC_CIVIC_FIELD_MAX];
    char       state_province[LOC_CIVIC_FIELD_MAX];
    char       postal_code[LOC_CIVIC_FIELD_MAX];
    char       country_region[LOC_CIVIC_FIELD_MAX];
} loc_civic_report_t;

static loc_session_t        g_sessions[LOC_MAX_SESSIONS];
static loc_latlong_report_t g_latlong_reports[LOC_MAX_LATLONG_REPORTS];
static loc_civic_report_t   g_civic_reports[LOC_MAX_CIVIC_REPORTS];
static BYTE                 g_scratch[LOC_SCRATCH_SIZE];

INTERNAL loc_session_t *loc_lookup_session(DWORD handle) {
    DWORD idx;
    if (handle < LOC_SESSION_HANDLE_BASE) {
        return NULL;
    }
    idx = handle - LOC_SESSION_HANDLE_BASE;
    if (idx >= LOC_MAX_SESSIONS || !g_sessions[idx].in_use) {
        return NULL;
    }
    return &g_sessions[idx];
}

INTERNAL loc_latlong_report_t *loc_lookup_latlong(DWORD handle) {
    DWORD idx;
    if (handle < LOC_LATLONG_HANDLE_BASE) {
        return NULL;
    }
    idx = handle - LOC_LATLONG_HANDLE_BASE;
    if (idx >= LOC_MAX_LATLONG_REPORTS || !g_latlong_reports[idx].in_use) {
        return NULL;
    }
    return &g_latlong_reports[idx];
}

INTERNAL loc_civic_report_t *loc_lookup_civic(DWORD handle) {
    DWORD idx;
    if (handle < LOC_CIVIC_HANDLE_BASE) {
        return NULL;
    }
    idx = handle - LOC_CIVIC_HANDLE_BASE;
    if (idx >= LOC_MAX_CIVIC_REPORTS || !g_civic_reports[idx].in_use) {
        return NULL;
    }
    return &g_civic_reports[idx];
}

INTERNAL char *loc_civic_field_ptr(loc_civic_report_t *r, DWORD field_id) {
    switch (field_id) {
        case CIVIC_FIELD_ADDRESS_LINE_1: return r->address_line1;
        case CIVIC_FIELD_ADDRESS_LINE_2: return r->address_line2;
        case CIVIC_FIELD_CITY:           return r->city;
        case CIVIC_FIELD_STATE_PROVINCE: return r->state_province;
        case CIVIC_FIELD_POSTAL_CODE:    return r->postal_code;
        case CIVIC_FIELD_COUNTRY_REGION: return r->country_region;
        default:                         return NULL;
    }
}

/* ---- Exported scratch & constant accessors ---- */

WASM_EXPORT BYTE *Location_GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD Location_GetScratchSize(void) {
    return LOC_SCRATCH_SIZE;
}

WASM_EXPORT double Location_GetWgs84SemiMajorMeters(void) {
    return WGS84_SEMI_MAJOR_M;
}

WASM_EXPORT double Location_GetWgs84SemiMinorMeters(void) {
    return WGS84_SEMI_MINOR_M;
}

WASM_EXPORT double Location_GetWgs84Flattening(void) {
    return WGS84_FLATTENING;
}

WASM_EXPORT double Location_GetWgs84MeanRadiusMeters(void) {
    return WGS84_MEAN_RADIUS_M;
}

/* ---- Validation & normalization helpers ---- */

WASM_EXPORT BOOL Location_IsValidLatitude(double lat) {
    return (loc_isfinite(lat) && lat >= -90.0 && lat <= 90.0) ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidLongitude(double lon) {
    return (loc_isfinite(lon) && lon >= -180.0 && lon <= 180.0) ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidLatLong(double lat, double lon) {
    return (Location_IsValidLatitude(lat) && Location_IsValidLongitude(lon))
        ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidErrorRadius(double radius_m) {
    return (loc_isfinite(radius_m) && radius_m >= 0.0) ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidAltitude(double alt_m) {
    return loc_isfinite(alt_m) ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidAltitudeError(double alt_err_m) {
    return (loc_isfinite(alt_err_m) && alt_err_m >= 0.0) ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidHeading(double heading_deg) {
    return (loc_isfinite(heading_deg) && heading_deg >= 0.0 && heading_deg <= 360.0)
        ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidSpeed(double speed_mps) {
    return (loc_isfinite(speed_mps) && speed_mps >= 0.0) ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidReportStatus(DWORD status) {
    return (status <= REPORT_RUNNING) ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT BOOL Location_IsValidDesiredAccuracy(DWORD accuracy) {
    return (accuracy <= LOCATION_DESIRED_ACCURACY_HIGH) ? LOC_TRUE : LOC_FALSE;
}

WASM_EXPORT double Location_NormalizeLongitude(double lon) {
    double r;
    if (!loc_isfinite(lon)) {
        return lon;
    }
    r = loc_fmod(lon + 180.0, 360.0);
    if (r < 0.0) {
        r += 360.0;
    }
    r -= 180.0;
    if (r == -180.0 && lon > 0.0) {
        r = 180.0;
    }
    return r;
}

WASM_EXPORT double Location_NormalizeBearing(double deg) {
    double r;
    if (!loc_isfinite(deg)) {
        return deg;
    }
    r = loc_fmod(deg, 360.0);
    if (r < 0.0) {
        r += 360.0;
    }
    if (r >= 360.0) {
        r = 0.0;
    }
    return r;
}

WASM_EXPORT double Location_ClampLatitude(double lat) {
    if (!loc_isfinite(lat)) {
        return lat;
    }
    if (lat < -90.0) {
        return -90.0;
    }
    if (lat > 90.0) {
        return 90.0;
    }
    return lat;
}

/* ---- WGS-84 geodesic helpers ---- */

WASM_EXPORT double Location_HaversineDistanceMeters(
    double lat1, double lon1,
    double lat2, double lon2)
{
    double phi1, phi2, dphi, dlam;
    double sp, sl, a, c;

    if (!Location_IsValidLatLong(lat1, lon1) || !Location_IsValidLatLong(lat2, lon2)) {
        return -1.0;
    }

    phi1 = lat1 * LOC_DEG_TO_RAD;
    phi2 = lat2 * LOC_DEG_TO_RAD;
    dphi = (lat2 - lat1) * LOC_DEG_TO_RAD;
    dlam = (lon2 - lon1) * LOC_DEG_TO_RAD;

    sp = loc_sin(dphi * 0.5);
    sl = loc_sin(dlam * 0.5);
    a = sp * sp + loc_cos(phi1) * loc_cos(phi2) * sl * sl;
    if (a < 0.0) {
        a = 0.0;
    } else if (a > 1.0) {
        a = 1.0;
    }
    c = 2.0 * loc_atan2(loc_sqrt(a), loc_sqrt(1.0 - a));
    return WGS84_MEAN_RADIUS_M * c;
}

WASM_EXPORT double Location_HaversineDistanceKm(
    double lat1, double lon1,
    double lat2, double lon2)
{
    double m = Location_HaversineDistanceMeters(lat1, lon1, lat2, lon2);
    return (m < 0.0) ? -1.0 : (m * 0.001);
}

WASM_EXPORT double Location_HaversineDistanceMiles(
    double lat1, double lon1,
    double lat2, double lon2)
{
    double m = Location_HaversineDistanceMeters(lat1, lon1, lat2, lon2);
    return (m < 0.0) ? -1.0 : (m / LOC_METERS_PER_MILE);
}

WASM_EXPORT double Location_HaversineDistanceNauticalMiles(
    double lat1, double lon1,
    double lat2, double lon2)
{
    double m = Location_HaversineDistanceMeters(lat1, lon1, lat2, lon2);
    return (m < 0.0) ? -1.0 : (m / LOC_METERS_PER_NM);
}

WASM_EXPORT double Location_InitialBearingDeg(
    double lat1, double lon1,
    double lat2, double lon2)
{
    double phi1, phi2, dlam;
    double y, x, theta;

    if (!Location_IsValidLatLong(lat1, lon1) || !Location_IsValidLatLong(lat2, lon2)) {
        return -1.0;
    }

    phi1 = lat1 * LOC_DEG_TO_RAD;
    phi2 = lat2 * LOC_DEG_TO_RAD;
    dlam = (lon2 - lon1) * LOC_DEG_TO_RAD;

    y = loc_sin(dlam) * loc_cos(phi2);
    x = loc_cos(phi1) * loc_sin(phi2) -
        loc_sin(phi1) * loc_cos(phi2) * loc_cos(dlam);
    theta = loc_atan2(y, x) * LOC_RAD_TO_DEG;
    return Location_NormalizeBearing(theta);
}

WASM_EXPORT double Location_FinalBearingDeg(
    double lat1, double lon1,
    double lat2, double lon2)
{
    double rev = Location_InitialBearingDeg(lat2, lon2, lat1, lon1);
    if (rev < 0.0) {
        return -1.0;
    }
    return Location_NormalizeBearing(rev + 180.0);
}

WASM_EXPORT HRESULT Location_DestinationPoint(
    double lat, double lon,
    double bearing_deg, double dist_m,
    double *out_lat, double *out_lon)
{
    double phi1, lam1, brng, dr;
    double sin_p1, cos_p1, sin_dr, cos_dr;
    double sin_p2, phi2, lam2;

    if (!out_lat || !out_lon) {
        return E_POINTER;
    }
    if (!Location_IsValidLatLong(lat, lon) || !loc_isfinite(bearing_deg) ||
        !loc_isfinite(dist_m) || dist_m < 0.0) {
        return E_INVALIDARG;
    }

    phi1 = lat * LOC_DEG_TO_RAD;
    lam1 = lon * LOC_DEG_TO_RAD;
    brng = bearing_deg * LOC_DEG_TO_RAD;
    dr = dist_m / WGS84_MEAN_RADIUS_M;

    loc_sincos(phi1, &sin_p1, &cos_p1);
    loc_sincos(dr, &sin_dr, &cos_dr);

    sin_p2 = sin_p1 * cos_dr + cos_p1 * sin_dr * loc_cos(brng);
    if (sin_p2 > 1.0) {
        sin_p2 = 1.0;
    } else if (sin_p2 < -1.0) {
        sin_p2 = -1.0;
    }
    phi2 = loc_asin(sin_p2);
    lam2 = lam1 + loc_atan2(loc_sin(brng) * sin_dr * cos_p1, cos_dr - sin_p1 * sin_p2);

    *out_lat = phi2 * LOC_RAD_TO_DEG;
    *out_lon = Location_NormalizeLongitude(lam2 * LOC_RAD_TO_DEG);
    return S_OK;
}

WASM_EXPORT HRESULT Location_Midpoint(
    double lat1, double lon1,
    double lat2, double lon2,
    double *out_lat, double *out_lon)
{
    double phi1, lam1, phi2, dlam;
    double cos_p2, bx, by, phi3, lam3;

    if (!out_lat || !out_lon) {
        return E_POINTER;
    }
    if (!Location_IsValidLatLong(lat1, lon1) || !Location_IsValidLatLong(lat2, lon2)) {
        return E_INVALIDARG;
    }

    phi1 = lat1 * LOC_DEG_TO_RAD;
    lam1 = lon1 * LOC_DEG_TO_RAD;
    phi2 = lat2 * LOC_DEG_TO_RAD;
    dlam = (lon2 - lon1) * LOC_DEG_TO_RAD;

    cos_p2 = loc_cos(phi2);
    bx = cos_p2 * loc_cos(dlam);
    by = cos_p2 * loc_sin(dlam);

    phi3 = loc_atan2(loc_sin(phi1) + loc_sin(phi2),
                     loc_sqrt((loc_cos(phi1) + bx) * (loc_cos(phi1) + bx) + by * by));
    lam3 = lam1 + loc_atan2(by, loc_cos(phi1) + bx);

    *out_lat = phi3 * LOC_RAD_TO_DEG;
    *out_lon = Location_NormalizeLongitude(lam3 * LOC_RAD_TO_DEG);
    return S_OK;
}

WASM_EXPORT double Location_Wgs84MeridionalRadius(double lat_deg) {
    double s, t, d;
    if (!Location_IsValidLatitude(lat_deg)) {
        return -1.0;
    }
    s = loc_sin(lat_deg * LOC_DEG_TO_RAD);
    t = 1.0 - WGS84_ECCENTRICITY2 * s * s;
    d = t * loc_sqrt(t);
    return WGS84_SEMI_MAJOR_M * (1.0 - WGS84_ECCENTRICITY2) / d;
}

WASM_EXPORT double Location_Wgs84PrimeVerticalRadius(double lat_deg) {
    double s;
    if (!Location_IsValidLatitude(lat_deg)) {
        return -1.0;
    }
    s = loc_sin(lat_deg * LOC_DEG_TO_RAD);
    return WGS84_SEMI_MAJOR_M / loc_sqrt(1.0 - WGS84_ECCENTRICITY2 * s * s);
}

WASM_EXPORT double Location_Wgs84GeocentricRadius(double lat_deg) {
    double phi, c, s, a2, b2, num, den;
    if (!Location_IsValidLatitude(lat_deg)) {
        return -1.0;
    }
    phi = lat_deg * LOC_DEG_TO_RAD;
    loc_sincos(phi, &s, &c);
    a2 = WGS84_SEMI_MAJOR_M * WGS84_SEMI_MAJOR_M;
    b2 = WGS84_SEMI_MINOR_M * WGS84_SEMI_MINOR_M;
    num = (a2 * c) * (a2 * c) + (b2 * s) * (b2 * s);
    den = (WGS84_SEMI_MAJOR_M * c) * (WGS84_SEMI_MAJOR_M * c) +
          (WGS84_SEMI_MINOR_M * s) * (WGS84_SEMI_MINOR_M * s);
    return loc_sqrt(num / den);
}

WASM_EXPORT BOOL Location_IsWithinRadius(
    double lat1, double lon1,
    double lat2, double lon2,
    double radius_m)
{
    double d;
    if (!Location_IsValidErrorRadius(radius_m)) {
        return LOC_FALSE;
    }
    d = Location_HaversineDistanceMeters(lat1, lon1, lat2, lon2);
    if (d < 0.0) {
        return LOC_FALSE;
    }
    return (d <= radius_m) ? LOC_TRUE : LOC_FALSE;
}

/* ---- DD <-> DMS conversion ---- */

WASM_EXPORT HRESULT Location_DdToDms(
    double dd,
    int32_t *out_deg,
    int32_t *out_min,
    double *out_sec,
    int32_t *out_sign)
{
    double abs_dd, rem_min, sec;
    int32_t sign, deg, min;

    if (!out_deg || !out_min || !out_sec || !out_sign) {
        return E_POINTER;
    }
    if (!loc_isfinite(dd) || dd < -180.0 || dd > 180.0) {
        return E_INVALIDARG;
    }

    sign = (dd < 0.0) ? -1 : 1;
    abs_dd = loc_fabs(dd);

    deg = (int32_t)loc_floor(abs_dd);
    rem_min = (abs_dd - (double)deg) * 60.0;
    min = (int32_t)loc_floor(rem_min);
    sec = (rem_min - (double)min) * 60.0;

    if (sec >= 60.0 - 1e-12) {
        sec = 0.0;
        min++;
    }
    if (min >= 60) {
        min = 0;
        deg++;
    }

    *out_deg = deg;
    *out_min = min;
    *out_sec = sec;
    *out_sign = sign;
    return S_OK;
}

WASM_EXPORT HRESULT Location_DmsToDd(
    int32_t deg,
    int32_t min,
    double sec,
    int32_t sign,
    double *out_dd)
{
    double abs_dd;

    if (!out_dd) {
        return E_POINTER;
    }
    if (deg < 0 || deg > 180 || min < 0 || min >= 60 ||
        !loc_isfinite(sec) || sec < 0.0 || sec >= 60.0) {
        return E_INVALIDARG;
    }
    if (sign != 1 && sign != -1) {
        return E_INVALIDARG;
    }

    abs_dd = (double)deg + ((double)min / 60.0) + (sec / 3600.0);
    if (abs_dd > 180.0) {
        return E_INVALIDARG;
    }

    *out_dd = (sign < 0) ? -abs_dd : abs_dd;
    return S_OK;
}

INTERNAL char *loc_append_uint(char *p, uint32_t v, uint32_t min_digits) {
    char tmp[16];
    uint32_t n = 0;
    if (v == 0u) {
        tmp[n++] = '0';
    } else {
        while (v > 0u) {
            tmp[n++] = (char)('0' + (v % 10u));
            v /= 10u;
        }
    }
    while (n < min_digits) {
        tmp[n++] = '0';
    }
    while (n > 0u) {
        *p++ = tmp[--n];
    }
    return p;
}

WASM_EXPORT HRESULT Location_FormatDmsAscii(
    double dd,
    BYTE is_lat,
    char *out_buf,
    DWORD buf_len)
{
    int32_t deg, min, sign;
    double sec;
    uint32_t sec_int, sec_frac;
    double rounded;
    char tmp[48];
    char *p = tmp;
    char hemi;
    HRESULT hr;

    if (!out_buf) {
        return E_POINTER;
    }
    if (is_lat != 0u) {
        if (!Location_IsValidLatitude(dd)) {
            return E_INVALIDARG;
        }
    } else {
        if (!Location_IsValidLongitude(dd)) {
            return E_INVALIDARG;
        }
    }

    hr = Location_DdToDms(dd, &deg, &min, &sec, &sign);
    if (hr != S_OK) {
        return hr;
    }

    /* Round seconds to two decimal places with carry. */
    rounded = loc_floor(sec * 100.0 + 0.5);
    sec_int = (uint32_t)(rounded / 100.0);
    sec_frac = (uint32_t)(rounded - (double)sec_int * 100.0);
    if (sec_int >= 60u) {
        sec_int = 0u;
        sec_frac = 0u;
        min++;
        if (min >= 60) {
            min = 0;
            deg++;
        }
    }

    hemi = (is_lat != 0u) ? ((sign < 0) ? 'S' : 'N') : ((sign < 0) ? 'W' : 'E');
    p = loc_append_uint(p, (uint32_t)deg, 1u);
    *p++ = 'd';
    p = loc_append_uint(p, (uint32_t)min, 2u);
    *p++ = '\'';
    p = loc_append_uint(p, sec_int, 2u);
    *p++ = '.';
    p = loc_append_uint(p, sec_frac, 2u);
    *p++ = '"';
    *p++ = hemi;
    *p = '\0';

    return loc_copy_str(out_buf, buf_len, tmp);
}

/* ---- LOCATION_REPORT_STATUS state machine ---- */

WASM_EXPORT BOOL Location_CanTransitionStatus(DWORD from_status, DWORD to_status) {
    if (!Location_IsValidReportStatus(from_status) ||
        !Location_IsValidReportStatus(to_status)) {
        return LOC_FALSE;
    }
    if (from_status == to_status) {
        return LOC_TRUE;
    }
    switch (from_status) {
        case REPORT_NOT_SUPPORTED:
            return (to_status == REPORT_INITIALIZING ||
                    to_status == REPORT_ACCESS_DENIED ||
                    to_status == REPORT_ERROR) ? LOC_TRUE : LOC_FALSE;
        case REPORT_ERROR:
            return (to_status == REPORT_INITIALIZING ||
                    to_status == REPORT_NOT_SUPPORTED ||
                    to_status == REPORT_ACCESS_DENIED) ? LOC_TRUE : LOC_FALSE;
        case REPORT_ACCESS_DENIED:
            return (to_status == REPORT_INITIALIZING ||
                    to_status == REPORT_NOT_SUPPORTED) ? LOC_TRUE : LOC_FALSE;
        case REPORT_INITIALIZING:
            return (to_status == REPORT_RUNNING ||
                    to_status == REPORT_ERROR ||
                    to_status == REPORT_ACCESS_DENIED ||
                    to_status == REPORT_NOT_SUPPORTED) ? LOC_TRUE : LOC_FALSE;
        case REPORT_RUNNING:
            return (to_status == REPORT_INITIALIZING ||
                    to_status == REPORT_ERROR ||
                    to_status == REPORT_ACCESS_DENIED ||
                    to_status == REPORT_NOT_SUPPORTED) ? LOC_TRUE : LOC_FALSE;
        default:
            return LOC_FALSE;
    }
}

WASM_EXPORT HRESULT Location_StatusToStringA(DWORD status, char *out_buf, DWORD buf_len) {
    const char *name;
    switch (status) {
        case REPORT_NOT_SUPPORTED: name = "REPORT_NOT_SUPPORTED"; break;
        case REPORT_ERROR:         name = "REPORT_ERROR";         break;
        case REPORT_ACCESS_DENIED: name = "REPORT_ACCESS_DENIED"; break;
        case REPORT_INITIALIZING:  name = "REPORT_INITIALIZING";  break;
        case REPORT_RUNNING:       name = "REPORT_RUNNING";       break;
        default:                   return E_INVALIDARG;
    }
    return loc_copy_str(out_buf, buf_len, name);
}

/* ---- Session & report pool lifecycle ---- */

WASM_EXPORT void Location_ResetAll(void) {
    loc_zero(g_sessions, sizeof(g_sessions));
    loc_zero(g_latlong_reports, sizeof(g_latlong_reports));
    loc_zero(g_civic_reports, sizeof(g_civic_reports));
    loc_zero(g_scratch, sizeof(g_scratch));
}

WASM_EXPORT HRESULT Location_CreateSession(DWORD *out_handle) {
    DWORD i;
    if (!out_handle) {
        return E_POINTER;
    }
    for (i = 0; i < LOC_MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use) {
            loc_zero(&g_sessions[i], sizeof(g_sessions[i]));
            g_sessions[i].in_use = 1u;
            /* Honest unavailable default: no physical location provider attached. */
            g_sessions[i].status = REPORT_NOT_SUPPORTED;
            g_sessions[i].desired_accuracy = LOCATION_DESIRED_ACCURACY_DEFAULT;
            g_sessions[i].report_interval_ms = 1000u;
            *out_handle = LOC_SESSION_HANDLE_BASE + i;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT Location_CloseSession(DWORD handle) {
    loc_session_t *s = loc_lookup_session(handle);
    DWORD i;
    if (!s) {
        return E_HANDLE;
    }
    for (i = 0; i < LOC_MAX_LATLONG_REPORTS; i++) {
        if (g_latlong_reports[i].in_use && g_latlong_reports[i].session_handle == handle) {
            loc_zero(&g_latlong_reports[i], sizeof(g_latlong_reports[i]));
        }
    }
    for (i = 0; i < LOC_MAX_CIVIC_REPORTS; i++) {
        if (g_civic_reports[i].in_use && g_civic_reports[i].session_handle == handle) {
            loc_zero(&g_civic_reports[i], sizeof(g_civic_reports[i]));
        }
    }
    loc_zero(s, sizeof(*s));
    return S_OK;
}

WASM_EXPORT DWORD Location_GetActiveSessionCount(void) {
    DWORD i, count = 0u;
    for (i = 0; i < LOC_MAX_SESSIONS; i++) {
        if (g_sessions[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT HRESULT Location_GetReportStatus(DWORD handle, DWORD *out_status) {
    loc_session_t *s;
    if (!out_status) {
        return E_POINTER;
    }
    s = loc_lookup_session(handle);
    if (!s) {
        return E_HANDLE;
    }
    *out_status = s->status;
    return S_OK;
}

WASM_EXPORT HRESULT Location_SetReportStatus(DWORD handle, DWORD new_status) {
    loc_session_t *s = loc_lookup_session(handle);
    if (!s) {
        return E_HANDLE;
    }
    if (!Location_IsValidReportStatus(new_status)) {
        return E_INVALIDARG;
    }
    if (!Location_CanTransitionStatus(s->status, new_status)) {
        return E_FAIL;
    }
    s->status = new_status;
    return S_OK;
}

WASM_EXPORT HRESULT Location_GetDesiredAccuracy(DWORD handle, DWORD *out_accuracy) {
    loc_session_t *s;
    if (!out_accuracy) {
        return E_POINTER;
    }
    s = loc_lookup_session(handle);
    if (!s) {
        return E_HANDLE;
    }
    *out_accuracy = s->desired_accuracy;
    return S_OK;
}

WASM_EXPORT HRESULT Location_SetDesiredAccuracy(DWORD handle, DWORD accuracy) {
    loc_session_t *s = loc_lookup_session(handle);
    if (!s) {
        return E_HANDLE;
    }
    if (!Location_IsValidDesiredAccuracy(accuracy)) {
        return E_INVALIDARG;
    }
    s->desired_accuracy = accuracy;
    return S_OK;
}

WASM_EXPORT HRESULT Location_GetReportInterval(DWORD handle, DWORD *out_interval_ms) {
    loc_session_t *s;
    if (!out_interval_ms) {
        return E_POINTER;
    }
    s = loc_lookup_session(handle);
    if (!s) {
        return E_HANDLE;
    }
    *out_interval_ms = s->report_interval_ms;
    return S_OK;
}

WASM_EXPORT HRESULT Location_SetReportInterval(DWORD handle, DWORD interval_ms) {
    loc_session_t *s = loc_lookup_session(handle);
    if (!s) {
        return E_HANDLE;
    }
    s->report_interval_ms = interval_ms;
    return S_OK;
}

/* ---- LatLong report pool ---- */

WASM_EXPORT HRESULT Location_GetDefaultLatLongReport(
    DWORD session_handle,
    DWORD *out_report_handle)
{
    loc_session_t *s;
    if (!out_report_handle) {
        return E_POINTER;
    }
    s = loc_lookup_session(session_handle);
    if (!s) {
        return E_HANDLE;
    }
    if (s->default_latlong_handle == 0u ||
        !loc_lookup_latlong(s->default_latlong_handle)) {
        *out_report_handle = 0u;
        return E_ELEMENT_NOT_FOUND;
    }
    *out_report_handle = s->default_latlong_handle;
    return S_OK;
}

WASM_EXPORT HRESULT Location_CreateLatLongReport(
    DWORD session_handle,
    double lat,
    double lon,
    double error_radius_m,
    double altitude_m,
    double altitude_error_m,
    FILETIME64 timestamp_ft,
    DWORD *out_report_handle)
{
    loc_session_t *s;
    DWORD i;
    if (!out_report_handle) {
        return E_POINTER;
    }
    s = loc_lookup_session(session_handle);
    if (!s) {
        return E_HANDLE;
    }
    if (!Location_IsValidLatLong(lat, lon) ||
        !Location_IsValidErrorRadius(error_radius_m) ||
        !Location_IsValidAltitude(altitude_m) ||
        !Location_IsValidAltitudeError(altitude_error_m)) {
        return E_INVALIDARG;
    }
    for (i = 0; i < LOC_MAX_LATLONG_REPORTS; i++) {
        if (!g_latlong_reports[i].in_use) {
            DWORD handle = LOC_LATLONG_HANDLE_BASE + i;
            loc_zero(&g_latlong_reports[i], sizeof(g_latlong_reports[i]));
            g_latlong_reports[i].in_use = 1u;
            g_latlong_reports[i].session_handle = session_handle;
            g_latlong_reports[i].latitude = lat;
            g_latlong_reports[i].longitude = lon;
            g_latlong_reports[i].error_radius_m = error_radius_m;
            g_latlong_reports[i].altitude_m = altitude_m;
            g_latlong_reports[i].altitude_error_m = altitude_error_m;
            g_latlong_reports[i].timestamp_ft = timestamp_ft;
            s->default_latlong_handle = handle;
            *out_report_handle = handle;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT Location_GetLatLongReportFields(
    DWORD report_handle,
    double *out_lat,
    double *out_lon,
    double *out_err_m,
    double *out_alt_m,
    double *out_alt_err_m,
    FILETIME64 *out_timestamp_ft)
{
    loc_latlong_report_t *r = loc_lookup_latlong(report_handle);
    if (!r) {
        return E_HANDLE;
    }
    if (out_lat)          *out_lat = r->latitude;
    if (out_lon)          *out_lon = r->longitude;
    if (out_err_m)        *out_err_m = r->error_radius_m;
    if (out_alt_m)        *out_alt_m = r->altitude_m;
    if (out_alt_err_m)    *out_alt_err_m = r->altitude_error_m;
    if (out_timestamp_ft) *out_timestamp_ft = r->timestamp_ft;
    return S_OK;
}

WASM_EXPORT HRESULT Location_SetLatLongMotion(
    DWORD report_handle,
    double heading_deg,
    double speed_mps)
{
    loc_latlong_report_t *r = loc_lookup_latlong(report_handle);
    if (!r) {
        return E_HANDLE;
    }
    if (!Location_IsValidHeading(heading_deg) || !Location_IsValidSpeed(speed_mps)) {
        return E_INVALIDARG;
    }
    r->heading_deg = heading_deg;
    r->speed_mps = speed_mps;
    r->has_motion = 1u;
    return S_OK;
}

WASM_EXPORT HRESULT Location_GetLatLongMotion(
    DWORD report_handle,
    double *out_heading_deg,
    double *out_speed_mps)
{
    loc_latlong_report_t *r = loc_lookup_latlong(report_handle);
    if (!r) {
        return E_HANDLE;
    }
    if (!out_heading_deg || !out_speed_mps) {
        return E_POINTER;
    }
    if (!r->has_motion) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_heading_deg = r->heading_deg;
    *out_speed_mps = r->speed_mps;
    return S_OK;
}

WASM_EXPORT HRESULT Location_ReleaseLatLongReport(DWORD report_handle) {
    loc_latlong_report_t *r = loc_lookup_latlong(report_handle);
    loc_session_t *s;
    if (!r) {
        return E_HANDLE;
    }
    s = loc_lookup_session(r->session_handle);
    if (s && s->default_latlong_handle == report_handle) {
        s->default_latlong_handle = 0u;
    }
    loc_zero(r, sizeof(*r));
    return S_OK;
}

WASM_EXPORT DWORD Location_GetActiveLatLongReportCount(void) {
    DWORD i, count = 0u;
    for (i = 0; i < LOC_MAX_LATLONG_REPORTS; i++) {
        if (g_latlong_reports[i].in_use) {
            count++;
        }
    }
    return count;
}

/* ---- CivicAddress report pool ---- */

WASM_EXPORT HRESULT Location_GetDefaultCivicAddressReport(
    DWORD session_handle,
    DWORD *out_report_handle)
{
    loc_session_t *s;
    if (!out_report_handle) {
        return E_POINTER;
    }
    s = loc_lookup_session(session_handle);
    if (!s) {
        return E_HANDLE;
    }
    if (s->default_civic_handle == 0u ||
        !loc_lookup_civic(s->default_civic_handle)) {
        *out_report_handle = 0u;
        return E_ELEMENT_NOT_FOUND;
    }
    *out_report_handle = s->default_civic_handle;
    return S_OK;
}

WASM_EXPORT HRESULT Location_CreateCivicAddressReport(
    DWORD session_handle,
    FILETIME64 timestamp_ft,
    DWORD *out_report_handle)
{
    loc_session_t *s;
    DWORD i;
    if (!out_report_handle) {
        return E_POINTER;
    }
    s = loc_lookup_session(session_handle);
    if (!s) {
        return E_HANDLE;
    }
    for (i = 0; i < LOC_MAX_CIVIC_REPORTS; i++) {
        if (!g_civic_reports[i].in_use) {
            DWORD handle = LOC_CIVIC_HANDLE_BASE + i;
            loc_zero(&g_civic_reports[i], sizeof(g_civic_reports[i]));
            g_civic_reports[i].in_use = 1u;
            g_civic_reports[i].session_handle = session_handle;
            g_civic_reports[i].timestamp_ft = timestamp_ft;
            s->default_civic_handle = handle;
            *out_report_handle = handle;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT Location_SetCivicAddressFieldA(
    DWORD report_handle,
    DWORD field_id,
    const char *value)
{
    loc_civic_report_t *r = loc_lookup_civic(report_handle);
    char *field;
    if (!r) {
        return E_HANDLE;
    }
    if (!value) {
        return E_POINTER;
    }
    field = loc_civic_field_ptr(r, field_id);
    if (!field) {
        return E_INVALIDARG;
    }
    loc_copy_str_trunc(field, LOC_CIVIC_FIELD_MAX, value);
    return S_OK;
}

WASM_EXPORT HRESULT Location_GetCivicAddressFieldA(
    DWORD report_handle,
    DWORD field_id,
    char *out_buf,
    DWORD buf_len)
{
    loc_civic_report_t *r = loc_lookup_civic(report_handle);
    char *field;
    if (!r) {
        return E_HANDLE;
    }
    if (!out_buf) {
        return E_POINTER;
    }
    field = loc_civic_field_ptr(r, field_id);
    if (!field) {
        return E_INVALIDARG;
    }
    return loc_copy_str(out_buf, buf_len, field);
}

WASM_EXPORT HRESULT Location_GetCivicAddressTimestamp(
    DWORD report_handle,
    FILETIME64 *out_timestamp_ft)
{
    loc_civic_report_t *r = loc_lookup_civic(report_handle);
    if (!r) {
        return E_HANDLE;
    }
    if (!out_timestamp_ft) {
        return E_POINTER;
    }
    *out_timestamp_ft = r->timestamp_ft;
    return S_OK;
}

WASM_EXPORT HRESULT Location_ReleaseCivicAddressReport(DWORD report_handle) {
    loc_civic_report_t *r = loc_lookup_civic(report_handle);
    loc_session_t *s;
    if (!r) {
        return E_HANDLE;
    }
    s = loc_lookup_session(r->session_handle);
    if (s && s->default_civic_handle == report_handle) {
        s->default_civic_handle = 0u;
    }
    loc_zero(r, sizeof(*r));
    return S_OK;
}

WASM_EXPORT DWORD Location_GetActiveCivicAddressReportCount(void) {
    DWORD i, count = 0u;
    for (i = 0; i < LOC_MAX_CIVIC_REPORTS; i++) {
        if (g_civic_reports[i].in_use) {
            count++;
        }
    }
    return count;
}
