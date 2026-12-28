/*
 * Standalone freestanding wasm32 ISO 8601 / RFC 3339 / RFC 7231 HTTP-date
 * and Windows FILETIME / SYSTEMTIME calendar conversion core.
 *
 * Backing libraries:
 *   - kernel32.dll (SystemTimeToFileTime, FileTimeToSystemTime, CompareFileTime,
 *                   FileTimeToLocalFileTime / LocalFileTimeToFileTime offset core)
 *   - winhttp.dll  (WinHttpTimeToSystemTime, WinHttpTimeFromSystemTime / RFC 7231)
 *   - tzapi        (fixed UTC offset / bias application core)
 *
 * Specifications:
 *   - Proleptic Gregorian calendar (Howard Hinnant days_from_civil / civil_from_days)
 *   - ISO 8601 / RFC 3339 date-time format and parse (Z, +HH:MM, -HH:MM, +HHMM, -HHMM,
 *     fractional seconds up to 100ns ticks)
 *   - RFC 7231 Section 7.1.1.1 IMF-fixdate ("Day, DD Mon YYYY HH:MM:SS GMT")
 *   - Windows FILETIME (100ns intervals since 1601-01-01T00:00:00Z,
 *     epoch offset 116444736000000000ULL from Unix epoch 1970-01-01T00:00:00Z)
 *   - Windows SYSTEMTIME validation and conversion (1601..30827)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - All 8-bit character parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

/* ---- Status / error codes ---- */

#define DT_OK                   0
#define DT_ERR_INVALID         -1
#define DT_ERR_BUFFER_SMALL    -2
#define DT_ERR_BAD_FORMAT      -3
#define DT_ERR_OUT_OF_RANGE    -4
#define DT_ERR_BAD_WEEKDAY     -5
#define DT_ERR_OVERFLOW        -6
#define DT_ERR_BAD_OFFSET      -7

/* ---- Format / parse flags ---- */

#define DT_FMT_UTC_Z            0x00u
#define DT_FMT_OFFSET           0x01u
#define DT_FMT_SPACE_SEP        0x02u

#define DT_PARSE_STRICT         0x00u
#define DT_PARSE_IGNORE_DOW     0x01u
#define DT_PARSE_ALLOW_SPACE    0x02u

/* ---- Constants ---- */

#define DT_TICKS_PER_MS         10000ULL
#define DT_TICKS_PER_SEC        10000000ULL
#define DT_TICKS_PER_MIN        600000000ULL
#define DT_TICKS_PER_HOUR       36000000000ULL
#define DT_TICKS_PER_DAY        864000000000ULL

#define DT_SECS_PER_DAY         86400LL
#define DT_MS_PER_SEC           1000LL
#define DT_MS_PER_DAY           86400000LL

/* Days between 1601-01-01 and 1970-01-01 = 134774 */
#define DT_EPOCH_DIFF_DAYS      134774LL
#define DT_EPOCH_DIFF_SECS      11644473600LL
#define DT_EPOCH_DIFF_MS        11644473600000LL
#define DT_EPOCH_DIFF_TICKS     116444736000000000ULL

/* Win32 SYSTEMTIME valid year bounds */
#define DT_WIN32_YEAR_MIN       1601
#define DT_WIN32_YEAR_MAX       30827

/* Signed 64-bit FILETIME upper bound (Win32 positive FILETIME limit) */
#define DT_FILETIME_MAX_SIGNED  0x7FFFFFFFFFFFFFFFULL

/* Maximum valid UTC offset in minutes (+/- 23:59) */
#define DT_OFFSET_MIN_MINUTES   (-1439)
#define DT_OFFSET_MAX_MINUTES   1439

/* IMF-fixdate exact length: "Sun, 06 Nov 1994 08:49:37 GMT" */
#define DT_HTTP_DATE_LEN        29u

/* ---- Structures (Win32 binary layout) ---- */

typedef struct DT_SYSTEMTIME {
    WORD wYear;
    WORD wMonth;
    WORD wDayOfWeek;    /* 0 = Sunday .. 6 = Saturday */
    WORD wDay;
    WORD wHour;
    WORD wMinute;
    WORD wSecond;
    WORD wMilliseconds;
} DT_SYSTEMTIME;

typedef struct DT_FILETIME {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} DT_FILETIME;

typedef struct DT_DATETIME {
    LONG year;          /* Proleptic Gregorian year (e.g. 1601, 1970, 2026) */
    BYTE month;         /* 1..12 */
    BYTE day;           /* 1..31 */
    BYTE hour;          /* 0..23 */
    BYTE minute;        /* 0..59 */
    BYTE second;        /* 0..59 */
    BYTE dow;           /* 0=Sun..6=Sat */
    WORD pad;
    DWORD ticks_100ns;  /* 0..9999999 (sub-second 100ns ticks) */
    LONG offset_min;    /* UTC offset in minutes (-1439..+1439), 0 for UTC */
} DT_DATETIME;

/* ---- Static scratch buffers ---- */

#define DT_IN_CAP   256u
#define DT_OUT_CAP  256u

static BYTE g_in_buf[DT_IN_CAP];
static BYTE g_out_buf[DT_OUT_CAP];
static DT_SYSTEMTIME g_st_buf;
static DT_FILETIME   g_ft_buf;
static DT_DATETIME   g_dt_buf;
static LONG g_last_error = DT_OK;

/* ---- Name tables ---- */

static const BYTE g_dow_names[7][3] = {
    { 'S', 'u', 'n' },
    { 'M', 'o', 'n' },
    { 'T', 'u', 'e' },
    { 'W', 'e', 'd' },
    { 'T', 'h', 'u' },
    { 'F', 'r', 'i' },
    { 'S', 'a', 't' }
};

static const BYTE g_mon_names[12][3] = {
    { 'J', 'a', 'n' },
    { 'F', 'e', 'b' },
    { 'M', 'a', 'r' },
    { 'A', 'p', 'r' },
    { 'M', 'a', 'y' },
    { 'J', 'u', 'n' },
    { 'J', 'u', 'l' },
    { 'A', 'u', 'g' },
    { 'S', 'e', 'p' },
    { 'O', 'c', 't' },
    { 'N', 'o', 'v' },
    { 'D', 'e', 'c' }
};

static const BYTE g_days_in_month_tbl[12] = {
    31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31
};

/* ---- Internal non-libcall helpers ---- */

INTERNAL void dt_zero_bytes(BYTE *dst, size_t n) {
    volatile BYTE *p = dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL LONG dt_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? 1 : 0;
}

INTERNAL LONG dt_parse_u_fixed(const BYTE *s, size_t n, DWORD *out) {
    DWORD val = 0u;
    size_t i;
    for (i = 0; i < n; i++) {
        if (!dt_is_digit(s[i])) {
            return DT_ERR_BAD_FORMAT;
        }
        val = val * 10u + (DWORD)(s[i] - (BYTE)'0');
    }
    *out = val;
    return DT_OK;
}

INTERNAL void dt_write_2(BYTE *dst, DWORD v) {
    dst[0] = (BYTE)('0' + ((v / 10u) % 10u));
    dst[1] = (BYTE)('0' + (v % 10u));
}

INTERNAL void dt_write_4(BYTE *dst, DWORD v) {
    dst[0] = (BYTE)('0' + ((v / 1000u) % 10u));
    dst[1] = (BYTE)('0' + ((v / 100u) % 10u));
    dst[2] = (BYTE)('0' + ((v / 10u) % 10u));
    dst[3] = (BYTE)('0' + (v % 10u));
}

INTERNAL LONG dt_eq3_exact(const BYTE *a, const BYTE *b) {
    return (a[0] == b[0] && a[1] == b[1] && a[2] == b[2]) ? 1 : 0;
}

INTERNAL LONG dt_parse_dow3(const BYTE *s) {
    LONG i;
    for (i = 0; i < 7; i++) {
        if (dt_eq3_exact(s, g_dow_names[i])) {
            return i;
        }
    }
    return -1;
}

INTERNAL LONG dt_parse_mon3(const BYTE *s) {
    LONG i;
    for (i = 0; i < 12; i++) {
        if (dt_eq3_exact(s, g_mon_names[i])) {
            return i + 1;
        }
    }
    return -1;
}

/* ---- Buffer / status exports ---- */

WASM_EXPORT BYTE *dt_get_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD dt_get_in_cap(void) {
    return DT_IN_CAP;
}

WASM_EXPORT BYTE *dt_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD dt_get_out_cap(void) {
    return DT_OUT_CAP;
}

WASM_EXPORT DT_SYSTEMTIME *dt_get_st_buf(void) {
    return &g_st_buf;
}

WASM_EXPORT DT_FILETIME *dt_get_ft_buf(void) {
    return &g_ft_buf;
}

WASM_EXPORT DT_DATETIME *dt_get_dt_buf(void) {
    return &g_dt_buf;
}

WASM_EXPORT LONG dt_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void dt_reset(void) {
    dt_zero_bytes(g_in_buf, DT_IN_CAP);
    dt_zero_bytes(g_out_buf, DT_OUT_CAP);
    dt_zero_bytes((BYTE *)&g_st_buf, sizeof(g_st_buf));
    dt_zero_bytes((BYTE *)&g_ft_buf, sizeof(g_ft_buf));
    dt_zero_bytes((BYTE *)&g_dt_buf, sizeof(g_dt_buf));
    g_last_error = DT_OK;
}

/* ---- Proleptic Gregorian calendar primitives ---- */

WASM_EXPORT LONG dt_is_leap_year(LONG year) {
    /* Exact Gregorian rule: divisible by 4, except centuries not divisible by 400. */
    if ((year % 4) != 0) {
        return 0;
    }
    if ((year % 100) != 0) {
        return 1;
    }
    return ((year % 400) == 0) ? 1 : 0;
}

WASM_EXPORT LONG dt_days_in_month(LONG year, DWORD month) {
    if (month < 1u || month > 12u) {
        return 0;
    }
    if (month == 2u && dt_is_leap_year(year)) {
        return 29;
    }
    return (LONG)g_days_in_month_tbl[month - 1u];
}

WASM_EXPORT LONG dt_days_in_year(LONG year) {
    return dt_is_leap_year(year) ? 366 : 365;
}

WASM_EXPORT LONG dt_day_of_year(LONG year, DWORD month, DWORD day) {
    LONG total = 0;
    DWORD m;
    LONG dim;
    if (month < 1u || month > 12u) {
        return DT_ERR_OUT_OF_RANGE;
    }
    dim = dt_days_in_month(year, month);
    if (day < 1u || (LONG)day > dim) {
        return DT_ERR_OUT_OF_RANGE;
    }
    for (m = 1u; m < month; m++) {
        total += dt_days_in_month(year, m);
    }
    return total + (LONG)day;
}

/*
 * Howard Hinnant's days_from_civil:
 * Returns days since 1970-01-01 (negative for earlier dates).
 * For example: 1970-01-01 -> 0, 1601-01-01 -> -134774.
 */
WASM_EXPORT LONGLONG dt_days_from_civil(LONG year, DWORD month, DWORD day) {
    LONGLONG y = (LONGLONG)year - (month <= 2u ? 1LL : 0LL);
    LONGLONG era = (y >= 0LL ? y : y - 399LL) / 400LL;
    ULONGLONG yoe = (ULONGLONG)(y - era * 400LL);
    ULONGLONG m = (ULONGLONG)month;
    ULONGLONG d = (ULONGLONG)day;
    ULONGLONG doy = (153ULL * (m > 2ULL ? m - 3ULL : m + 9ULL) + 2ULL) / 5ULL + d - 1ULL;
    ULONGLONG doe = yoe * 365ULL + yoe / 4ULL - yoe / 100ULL + doy;
    return era * 146097LL + (LONGLONG)doe - 719468LL;
}

/*
 * Howard Hinnant's civil_from_days:
 * Converts days since 1970-01-01 into proleptic Gregorian (year, month, day).
 */
INTERNAL void dt_civil_from_days_internal(LONGLONG z, LONG *out_year, BYTE *out_month, BYTE *out_day) {
    LONGLONG zz = z + 719468LL;
    LONGLONG era = (zz >= 0LL ? zz : zz - 146096LL) / 146097LL;
    ULONGLONG doe = (ULONGLONG)(zz - era * 146097LL);
    ULONGLONG yoe = (doe - doe / 1460ULL + doe / 36524ULL - doe / 146096ULL) / 365ULL;
    LONGLONG y = (LONGLONG)yoe + era * 400LL;
    ULONGLONG doy = doe - (365ULL * yoe + yoe / 4ULL - yoe / 100ULL);
    ULONGLONG mp = (5ULL * doy + 2ULL) / 153ULL;
    ULONGLONG d = doy - (153ULL * mp + 2ULL) / 5ULL + 1ULL;
    ULONGLONG m = mp < 10ULL ? mp + 3ULL : mp - 9ULL;
    if (m <= 2ULL) {
        y += 1LL;
    }
    *out_year = (LONG)y;
    *out_month = (BYTE)m;
    *out_day = (BYTE)d;
}

WASM_EXPORT LONG dt_day_of_week_from_days(LONGLONG days_since_1970) {
    /* 1970-01-01 was Thursday (4). Returns 0=Sun..6=Sat. */
    if (days_since_1970 >= -4LL) {
        return (LONG)((days_since_1970 + 4LL) % 7LL);
    }
    return (LONG)(((days_since_1970 + 5LL) % 7LL) + 6LL);
}

WASM_EXPORT LONG dt_day_of_week_ymd(LONG year, DWORD month, DWORD day) {
    if (month < 1u || month > 12u) {
        return DT_ERR_OUT_OF_RANGE;
    }
    if (day < 1u || (LONG)day > dt_days_in_month(year, month)) {
        return DT_ERR_OUT_OF_RANGE;
    }
    return dt_day_of_week_from_days(dt_days_from_civil(year, month, day));
}

WASM_EXPORT LONG dt_civil_from_days(LONGLONG days_since_1970, DT_DATETIME *out) {
    LONG y = 0;
    BYTE m = 0u, d = 0u;
    if (out == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    dt_civil_from_days_internal(days_since_1970, &y, &m, &d);
    out->year = y;
    out->month = m;
    out->day = d;
    out->dow = (BYTE)dt_day_of_week_from_days(days_since_1970);
    g_last_error = DT_OK;
    return DT_OK;
}

/* ---- Field validation ---- */

WASM_EXPORT LONG dt_validate_ymd_hms(
    LONG year,
    DWORD month,
    DWORD day,
    DWORD hour,
    DWORD minute,
    DWORD second,
    DWORD ticks_100ns
) {
    LONG dim;
    if (month < 1u || month > 12u) {
        return DT_ERR_OUT_OF_RANGE;
    }
    dim = dt_days_in_month(year, month);
    if (day < 1u || (LONG)day > dim) {
        return DT_ERR_OUT_OF_RANGE;
    }
    if (hour > 23u || minute > 59u || second > 59u) {
        return DT_ERR_OUT_OF_RANGE;
    }
    if (ticks_100ns >= 10000000u) {
        return DT_ERR_OUT_OF_RANGE;
    }
    return DT_OK;
}

WASM_EXPORT LONG dt_validate_systemtime(const DT_SYSTEMTIME *st) {
    LONG rc;
    if (st == NULL) {
        return DT_ERR_INVALID;
    }
    if (st->wYear < (WORD)DT_WIN32_YEAR_MIN || st->wYear > (WORD)DT_WIN32_YEAR_MAX) {
        return DT_ERR_OUT_OF_RANGE;
    }
    if (st->wMilliseconds > 999u) {
        return DT_ERR_OUT_OF_RANGE;
    }
    rc = dt_validate_ymd_hms(
        (LONG)st->wYear,
        (DWORD)st->wMonth,
        (DWORD)st->wDay,
        (DWORD)st->wHour,
        (DWORD)st->wMinute,
        (DWORD)st->wSecond,
        (DWORD)st->wMilliseconds * 10000u
    );
    return rc;
}

/* ---- FILETIME <-> 64-bit / Unix epoch helpers ---- */

INTERNAL ULONGLONG dt_ft_read(const DT_FILETIME *ft) {
    return ((ULONGLONG)ft->dwHighDateTime << 32) | (ULONGLONG)ft->dwLowDateTime;
}

INTERNAL void dt_ft_write(DT_FILETIME *ft, ULONGLONG v) {
    ft->dwLowDateTime = (DWORD)(v & 0xFFFFFFFFULL);
    ft->dwHighDateTime = (DWORD)(v >> 32);
}

WASM_EXPORT ULONGLONG dt_filetime_epoch_offset_ticks(void) {
    return DT_EPOCH_DIFF_TICKS;
}

WASM_EXPORT LONG dt_compare_filetime(const DT_FILETIME *a, const DT_FILETIME *b) {
    ULONGLONG va, vb;
    if (a == NULL || b == NULL) {
        return 0;
    }
    va = dt_ft_read(a);
    vb = dt_ft_read(b);
    if (va < vb) {
        return -1;
    }
    if (va > vb) {
        return 1;
    }
    return 0;
}

WASM_EXPORT LONG dt_unix_ms_to_filetime_u64(LONGLONG unix_ms, ULONGLONG *out_ft) {
    LONGLONG shifted;
    if (out_ft == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    /* Minimum unix_ms matching FILETIME 0 is -11644473600000LL (1601-01-01T00:00:00.000Z). */
    if (unix_ms < -DT_EPOCH_DIFF_MS) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }
    /* Check positive overflow against uint64 max ticks. */
    if (unix_ms > 0LL) {
        ULONGLONG max_ms_after_1601 = 1844674407370955ULL; /* floor(UINT64_MAX / 10000) */
        if ((ULONGLONG)unix_ms > max_ms_after_1601 - (ULONGLONG)DT_EPOCH_DIFF_MS) {
            g_last_error = DT_ERR_OVERFLOW;
            return DT_ERR_OVERFLOW;
        }
    }
    shifted = unix_ms + DT_EPOCH_DIFF_MS;
    *out_ft = (ULONGLONG)shifted * DT_TICKS_PER_MS;
    g_last_error = DT_OK;
    return DT_OK;
}

WASM_EXPORT ULONGLONG dt_unix_ms_to_filetime_val(LONGLONG unix_ms) {
    ULONGLONG ft = 0ULL;
    if (dt_unix_ms_to_filetime_u64(unix_ms, &ft) != DT_OK) {
        return 0ULL;
    }
    return ft;
}

WASM_EXPORT LONG dt_unix_ms_to_filetime(LONGLONG unix_ms, DT_FILETIME *out_ft) {
    ULONGLONG v = 0ULL;
    LONG rc;
    if (out_ft == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    rc = dt_unix_ms_to_filetime_u64(unix_ms, &v);
    if (rc != DT_OK) {
        return rc;
    }
    dt_ft_write(out_ft, v);
    return DT_OK;
}

WASM_EXPORT LONGLONG dt_filetime_to_unix_ms_val(ULONGLONG filetime) {
    /* Floor division to match calendar ms for dates before 1970-01-01. */
    if (filetime >= DT_EPOCH_DIFF_TICKS) {
        return (LONGLONG)((filetime - DT_EPOCH_DIFF_TICKS) / DT_TICKS_PER_MS);
    }
    {
        ULONGLONG diff = DT_EPOCH_DIFF_TICKS - filetime;
        ULONGLONG ms = (diff + (DT_TICKS_PER_MS - 1ULL)) / DT_TICKS_PER_MS;
        return -(LONGLONG)ms;
    }
}

WASM_EXPORT LONG dt_filetime_to_unix_ms(const DT_FILETIME *ft, LONGLONG *out_ms) {
    if (ft == NULL || out_ms == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    *out_ms = dt_filetime_to_unix_ms_val(dt_ft_read(ft));
    g_last_error = DT_OK;
    return DT_OK;
}

WASM_EXPORT LONG dt_unix_sec_to_filetime(LONGLONG unix_sec, DT_FILETIME *out_ft) {
    LONGLONG shifted;
    if (out_ft == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    if (unix_sec < -DT_EPOCH_DIFF_SECS) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }
    if (unix_sec > 0LL) {
        ULONGLONG max_sec_after_1601 = 1844674407370ULL; /* floor(UINT64_MAX / 10000000) */
        if ((ULONGLONG)unix_sec > max_sec_after_1601 - (ULONGLONG)DT_EPOCH_DIFF_SECS) {
            g_last_error = DT_ERR_OVERFLOW;
            return DT_ERR_OVERFLOW;
        }
    }
    shifted = unix_sec + DT_EPOCH_DIFF_SECS;
    dt_ft_write(out_ft, (ULONGLONG)shifted * DT_TICKS_PER_SEC);
    g_last_error = DT_OK;
    return DT_OK;
}

WASM_EXPORT LONGLONG dt_filetime_to_unix_sec_val(ULONGLONG filetime) {
    if (filetime >= DT_EPOCH_DIFF_TICKS) {
        return (LONGLONG)((filetime - DT_EPOCH_DIFF_TICKS) / DT_TICKS_PER_SEC);
    }
    {
        ULONGLONG diff = DT_EPOCH_DIFF_TICKS - filetime;
        ULONGLONG s = (diff + (DT_TICKS_PER_SEC - 1ULL)) / DT_TICKS_PER_SEC;
        return -(LONGLONG)s;
    }
}

/* ---- DT_DATETIME <-> FILETIME (internal) ---- */

INTERNAL LONG dt_datetime_utc_to_filetime_u64(const DT_DATETIME *dt, ULONGLONG *out_ft) {
    LONGLONG days_1970;
    LONGLONG days_1601;
    LONGLONG sec_of_day;
    ULONGLONG ticks;
    LONG rc;

    if (dt == NULL || out_ft == NULL) {
        return DT_ERR_INVALID;
    }
    if (dt->year < DT_WIN32_YEAR_MIN || dt->year > DT_WIN32_YEAR_MAX) {
        return DT_ERR_OUT_OF_RANGE;
    }
    if (dt->offset_min < DT_OFFSET_MIN_MINUTES || dt->offset_min > DT_OFFSET_MAX_MINUTES) {
        return DT_ERR_BAD_OFFSET;
    }
    rc = dt_validate_ymd_hms(
        dt->year,
        (DWORD)dt->month,
        (DWORD)dt->day,
        (DWORD)dt->hour,
        (DWORD)dt->minute,
        (DWORD)dt->second,
        dt->ticks_100ns
    );
    if (rc != DT_OK) {
        return rc;
    }

    days_1970 = dt_days_from_civil(dt->year, (DWORD)dt->month, (DWORD)dt->day);
    days_1601 = days_1970 + DT_EPOCH_DIFF_DAYS;
    if (days_1601 < 0LL) {
        return DT_ERR_OUT_OF_RANGE;
    }

    sec_of_day = (LONGLONG)dt->hour * 3600LL +
                 (LONGLONG)dt->minute * 60LL +
                 (LONGLONG)dt->second;

    ticks = (ULONGLONG)days_1601 * DT_TICKS_PER_DAY +
            (ULONGLONG)sec_of_day * DT_TICKS_PER_SEC +
            (ULONGLONG)dt->ticks_100ns;

    /* Subtract UTC offset to obtain UTC instant (e.g. +02:00 means UTC = local - 2h). */
    if (dt->offset_min > 0) {
        ULONGLONG adj = (ULONGLONG)dt->offset_min * DT_TICKS_PER_MIN;
        if (ticks < adj) {
            return DT_ERR_OUT_OF_RANGE;
        }
        ticks -= adj;
    } else if (dt->offset_min < 0) {
        ULONGLONG adj = (ULONGLONG)(-(LONGLONG)dt->offset_min) * DT_TICKS_PER_MIN;
        if (ticks > (0xFFFFFFFFFFFFFFFFULL - adj)) {
            return DT_ERR_OVERFLOW;
        }
        ticks += adj;
    }

    *out_ft = ticks;
    return DT_OK;
}

INTERNAL void dt_filetime_u64_to_datetime_utc(ULONGLONG ft, DT_DATETIME *out) {
    ULONGLONG days_1601 = ft / DT_TICKS_PER_DAY;
    ULONGLONG rem = ft % DT_TICKS_PER_DAY;
    LONGLONG days_1970 = (LONGLONG)days_1601 - DT_EPOCH_DIFF_DAYS;
    LONG y = 0;
    BYTE m = 0u, d = 0u;
    ULONGLONG hour, minute, second, ticks;

    dt_civil_from_days_internal(days_1970, &y, &m, &d);

    hour = rem / DT_TICKS_PER_HOUR;
    rem %= DT_TICKS_PER_HOUR;
    minute = rem / DT_TICKS_PER_MIN;
    rem %= DT_TICKS_PER_MIN;
    second = rem / DT_TICKS_PER_SEC;
    ticks = rem % DT_TICKS_PER_SEC;

    out->year = y;
    out->month = m;
    out->day = d;
    out->hour = (BYTE)hour;
    out->minute = (BYTE)minute;
    out->second = (BYTE)second;
    out->dow = (BYTE)dt_day_of_week_from_days(days_1970);
    out->pad = 0u;
    out->ticks_100ns = (DWORD)ticks;
    out->offset_min = 0;
}

/* ---- Win32 SYSTEMTIME <-> FILETIME exports ---- */

WASM_EXPORT LONG dt_systemtime_to_filetime(const DT_SYSTEMTIME *st, DT_FILETIME *out_ft) {
    DT_DATETIME dt;
    ULONGLONG v = 0ULL;
    LONG rc;

    if (st == NULL || out_ft == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    rc = dt_validate_systemtime(st);
    if (rc != DT_OK) {
        g_last_error = rc;
        return rc;
    }

    dt.year = (LONG)st->wYear;
    dt.month = (BYTE)st->wMonth;
    dt.day = (BYTE)st->wDay;
    dt.hour = (BYTE)st->wHour;
    dt.minute = (BYTE)st->wMinute;
    dt.second = (BYTE)st->wSecond;
    dt.dow = 0u;
    dt.pad = 0u;
    dt.ticks_100ns = (DWORD)st->wMilliseconds * 10000u;
    dt.offset_min = 0;

    rc = dt_datetime_utc_to_filetime_u64(&dt, &v);
    if (rc != DT_OK) {
        g_last_error = rc;
        return rc;
    }
    dt_ft_write(out_ft, v);
    g_last_error = DT_OK;
    return DT_OK;
}

WASM_EXPORT LONG dt_filetime_to_systemtime(const DT_FILETIME *ft, DT_SYSTEMTIME *out_st) {
    DT_DATETIME dt;
    ULONGLONG v;

    if (ft == NULL || out_st == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    v = dt_ft_read(ft);
    if (v > DT_FILETIME_MAX_SIGNED) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }

    dt_filetime_u64_to_datetime_utc(v, &dt);
    if (dt.year < DT_WIN32_YEAR_MIN || dt.year > DT_WIN32_YEAR_MAX) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }

    out_st->wYear = (WORD)dt.year;
    out_st->wMonth = (WORD)dt.month;
    out_st->wDayOfWeek = (WORD)dt.dow;
    out_st->wDay = (WORD)dt.day;
    out_st->wHour = (WORD)dt.hour;
    out_st->wMinute = (WORD)dt.minute;
    out_st->wSecond = (WORD)dt.second;
    out_st->wMilliseconds = (WORD)(dt.ticks_100ns / 10000u);
    g_last_error = DT_OK;
    return DT_OK;
}

/* ---- Fixed UTC offset helpers (tzapi core) ---- */

WASM_EXPORT LONG dt_apply_tz_offset_ft(
    const DT_FILETIME *utc_ft,
    LONG offset_min,
    DT_FILETIME *out_local_ft
) {
    ULONGLONG v;
    if (utc_ft == NULL || out_local_ft == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    if (offset_min < DT_OFFSET_MIN_MINUTES || offset_min > DT_OFFSET_MAX_MINUTES) {
        g_last_error = DT_ERR_BAD_OFFSET;
        return DT_ERR_BAD_OFFSET;
    }
    v = dt_ft_read(utc_ft);
    if (offset_min > 0) {
        ULONGLONG adj = (ULONGLONG)offset_min * DT_TICKS_PER_MIN;
        if (v > (0xFFFFFFFFFFFFFFFFULL - adj)) {
            g_last_error = DT_ERR_OVERFLOW;
            return DT_ERR_OVERFLOW;
        }
        v += adj;
    } else if (offset_min < 0) {
        ULONGLONG adj = (ULONGLONG)(-(LONGLONG)offset_min) * DT_TICKS_PER_MIN;
        if (v < adj) {
            g_last_error = DT_ERR_OUT_OF_RANGE;
            return DT_ERR_OUT_OF_RANGE;
        }
        v -= adj;
    }
    dt_ft_write(out_local_ft, v);
    g_last_error = DT_OK;
    return DT_OK;
}

/* ---- ISO 8601 / RFC 3339 format & parse ---- */

INTERNAL LONG dt_format_iso_internal(
    const DT_DATETIME *dt,
    DWORD frac_digits,
    DWORD flags,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 0u;
    DWORD need;
    BYTE sep = ((flags & DT_FMT_SPACE_SEP) != 0u) ? (BYTE)' ' : (BYTE)'T';
    LONG use_offset = ((flags & DT_FMT_OFFSET) != 0u) ? 1 : 0;

    if (dt == NULL || out == NULL) {
        return DT_ERR_INVALID;
    }
    if (dt->year < 0 || dt->year > 9999) {
        return DT_ERR_OUT_OF_RANGE;
    }
    if (frac_digits > 7u) {
        return DT_ERR_OUT_OF_RANGE;
    }
    if (dt->offset_min < DT_OFFSET_MIN_MINUTES || dt->offset_min > DT_OFFSET_MAX_MINUTES) {
        return DT_ERR_BAD_OFFSET;
    }
    if (dt_validate_ymd_hms(
            dt->year,
            (DWORD)dt->month,
            (DWORD)dt->day,
            (DWORD)dt->hour,
            (DWORD)dt->minute,
            (DWORD)dt->second,
            dt->ticks_100ns) != DT_OK) {
        return DT_ERR_OUT_OF_RANGE;
    }

    need = 19u + (frac_digits > 0u ? (1u + frac_digits) : 0u) + (use_offset ? 6u : 1u);
    if (out_cap < need) {
        return DT_ERR_BUFFER_SMALL;
    }

    dt_write_4(out + pos, (DWORD)dt->year); pos += 4u;
    out[pos++] = (BYTE)'-';
    dt_write_2(out + pos, (DWORD)dt->month); pos += 2u;
    out[pos++] = (BYTE)'-';
    dt_write_2(out + pos, (DWORD)dt->day); pos += 2u;
    out[pos++] = sep;
    dt_write_2(out + pos, (DWORD)dt->hour); pos += 2u;
    out[pos++] = (BYTE)':';
    dt_write_2(out + pos, (DWORD)dt->minute); pos += 2u;
    out[pos++] = (BYTE)':';
    dt_write_2(out + pos, (DWORD)dt->second); pos += 2u;

    if (frac_digits > 0u) {
        DWORD i;
        DWORD ticks = dt->ticks_100ns;
        DWORD div = 1000000u;
        out[pos++] = (BYTE)'.';
        for (i = 0u; i < frac_digits; i++) {
            out[pos++] = (BYTE)('0' + ((ticks / div) % 10u));
            div /= 10u;
        }
    }

    if (use_offset) {
        LONG off = dt->offset_min;
        DWORD abs_off;
        if (off >= 0) {
            out[pos++] = (BYTE)'+';
            abs_off = (DWORD)off;
        } else {
            out[pos++] = (BYTE)'-';
            abs_off = (DWORD)(-off);
        }
        dt_write_2(out + pos, abs_off / 60u); pos += 2u;
        out[pos++] = (BYTE)':';
        dt_write_2(out + pos, abs_off % 60u); pos += 2u;
    } else {
        out[pos++] = (BYTE)'Z';
    }

    if (pos < out_cap) {
        out[pos] = 0u;
    }
    return (LONG)pos;
}

/*
 * Format a FILETIME as ISO 8601 / RFC 3339 string in UTC (or shifted by offset_min).
 * Returns byte length written (excluding NUL), or negative DT_ERR_*.
 */
WASM_EXPORT LONG dt_format_iso8601_ft(
    ULONGLONG filetime,
    DWORD frac_digits,
    LONG offset_min,
    DWORD flags,
    BYTE *out,
    DWORD out_cap
) {
    DT_DATETIME dt;
    ULONGLONG local_ft = filetime;
    LONG rc;

    if (offset_min < DT_OFFSET_MIN_MINUTES || offset_min > DT_OFFSET_MAX_MINUTES) {
        g_last_error = DT_ERR_BAD_OFFSET;
        return DT_ERR_BAD_OFFSET;
    }

    if ((flags & DT_FMT_OFFSET) != 0u && offset_min != 0) {
        if (offset_min > 0) {
            ULONGLONG adj = (ULONGLONG)offset_min * DT_TICKS_PER_MIN;
            if (local_ft > (0xFFFFFFFFFFFFFFFFULL - adj)) {
                g_last_error = DT_ERR_OVERFLOW;
                return DT_ERR_OVERFLOW;
            }
            local_ft += adj;
        } else {
            ULONGLONG adj = (ULONGLONG)(-(LONGLONG)offset_min) * DT_TICKS_PER_MIN;
            if (local_ft < adj) {
                g_last_error = DT_ERR_OUT_OF_RANGE;
                return DT_ERR_OUT_OF_RANGE;
            }
            local_ft -= adj;
        }
    }

    dt_filetime_u64_to_datetime_utc(local_ft, &dt);
    dt.offset_min = ((flags & DT_FMT_OFFSET) != 0u) ? offset_min : 0;

    rc = dt_format_iso_internal(&dt, frac_digits, flags, out, out_cap);
    g_last_error = (rc >= 0) ? DT_OK : rc;
    return rc;
}

WASM_EXPORT LONG dt_format_iso8601_ms(
    LONGLONG unix_ms,
    DWORD frac_digits,
    BYTE *out,
    DWORD out_cap
) {
    ULONGLONG ft = 0ULL;
    LONG rc = dt_unix_ms_to_filetime_u64(unix_ms, &ft);
    if (rc != DT_OK) {
        return rc;
    }
    return dt_format_iso8601_ft(ft, frac_digits, 0, DT_FMT_UTC_Z, out, out_cap);
}

WASM_EXPORT LONG dt_format_iso8601_st(
    const DT_SYSTEMTIME *st,
    DWORD frac_digits,
    BYTE *out,
    DWORD out_cap
) {
    DT_DATETIME dt;
    LONG rc;
    if (st == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    rc = dt_validate_systemtime(st);
    if (rc != DT_OK) {
        g_last_error = rc;
        return rc;
    }
    dt.year = (LONG)st->wYear;
    dt.month = (BYTE)st->wMonth;
    dt.day = (BYTE)st->wDay;
    dt.hour = (BYTE)st->wHour;
    dt.minute = (BYTE)st->wMinute;
    dt.second = (BYTE)st->wSecond;
    dt.dow = (BYTE)dt_day_of_week_from_days(
        dt_days_from_civil((LONG)st->wYear, (DWORD)st->wMonth, (DWORD)st->wDay)
    );
    dt.pad = 0u;
    dt.ticks_100ns = (DWORD)st->wMilliseconds * 10000u;
    dt.offset_min = 0;

    rc = dt_format_iso_internal(&dt, frac_digits, DT_FMT_UTC_Z, out, out_cap);
    g_last_error = (rc >= 0) ? DT_OK : rc;
    return rc;
}

/*
 * Parse ISO 8601 / RFC 3339 string:
 *   YYYY-MM-DD[T|t| ]HH:MM:SS[.frac...](Z|z|+HH:MM|-HH:MM|+HHMM|-HHMM)
 * Also accepts fractional seconds of any length >= 1 (precision beyond 100ns truncated).
 */
WASM_EXPORT LONG dt_parse_iso8601(
    const BYTE *src,
    DWORD len,
    DWORD flags,
    DT_DATETIME *out
) {
    DWORD year = 0u, month = 0u, day = 0u;
    DWORD hour = 0u, minute = 0u, second = 0u;
    DWORD ticks = 0u;
    LONG offset_min = 0;
    DWORD pos = 0u;
    BYTE sep;

    if (src == NULL || out == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    if (len < 20u) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    if (dt_parse_u_fixed(src + 0u, 4u, &year) != DT_OK ||
        src[4u] != (BYTE)'-' ||
        dt_parse_u_fixed(src + 5u, 2u, &month) != DT_OK ||
        src[7u] != (BYTE)'-' ||
        dt_parse_u_fixed(src + 8u, 2u, &day) != DT_OK) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    sep = src[10u];
    if (sep != (BYTE)'T' && sep != (BYTE)'t') {
        if (!((flags & DT_PARSE_ALLOW_SPACE) != 0u && sep == (BYTE)' ')) {
            g_last_error = DT_ERR_BAD_FORMAT;
            return DT_ERR_BAD_FORMAT;
        }
    }

    if (dt_parse_u_fixed(src + 11u, 2u, &hour) != DT_OK ||
        src[13u] != (BYTE)':' ||
        dt_parse_u_fixed(src + 14u, 2u, &minute) != DT_OK ||
        src[16u] != (BYTE)':' ||
        dt_parse_u_fixed(src + 17u, 2u, &second) != DT_OK) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    pos = 19u;

    /* Optional fractional seconds */
    if (pos < len && src[pos] == (BYTE)'.') {
        DWORD digits = 0u;
        DWORD scale = 1000000u;
        pos++;
        while (pos < len && dt_is_digit(src[pos])) {
            DWORD d = (DWORD)(src[pos] - (BYTE)'0');
            if (digits < 7u) {
                ticks += d * scale;
                scale /= 10u;
            }
            digits++;
            pos++;
        }
        if (digits == 0u) {
            g_last_error = DT_ERR_BAD_FORMAT;
            return DT_ERR_BAD_FORMAT;
        }
    }

    /* Required timezone designator */
    if (pos >= len) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    if (src[pos] == (BYTE)'Z' || src[pos] == (BYTE)'z') {
        offset_min = 0;
        pos++;
    } else if (src[pos] == (BYTE)'+' || src[pos] == (BYTE)'-') {
        LONG sign = (src[pos] == (BYTE)'+') ? 1 : -1;
        DWORD oh = 0u, om = 0u;
        pos++;
        if (pos + 4u <= len &&
            dt_is_digit(src[pos]) && dt_is_digit(src[pos + 1u]) &&
            src[pos + 2u] == (BYTE)':' &&
            pos + 5u <= len) {
            if (dt_parse_u_fixed(src + pos, 2u, &oh) != DT_OK ||
                dt_parse_u_fixed(src + pos + 3u, 2u, &om) != DT_OK) {
                g_last_error = DT_ERR_BAD_OFFSET;
                return DT_ERR_BAD_OFFSET;
            }
            pos += 5u;
        } else if (pos + 4u <= len) {
            if (dt_parse_u_fixed(src + pos, 2u, &oh) != DT_OK ||
                dt_parse_u_fixed(src + pos + 2u, 2u, &om) != DT_OK) {
                g_last_error = DT_ERR_BAD_OFFSET;
                return DT_ERR_BAD_OFFSET;
            }
            pos += 4u;
        } else {
            g_last_error = DT_ERR_BAD_OFFSET;
            return DT_ERR_BAD_OFFSET;
        }
        if (oh > 23u || om > 59u) {
            g_last_error = DT_ERR_BAD_OFFSET;
            return DT_ERR_BAD_OFFSET;
        }
        offset_min = sign * (LONG)(oh * 60u + om);
    } else {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    if (pos != len) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    if (dt_validate_ymd_hms((LONG)year, month, day, hour, minute, second, ticks) != DT_OK) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }

    out->year = (LONG)year;
    out->month = (BYTE)month;
    out->day = (BYTE)day;
    out->hour = (BYTE)hour;
    out->minute = (BYTE)minute;
    out->second = (BYTE)second;
    out->dow = (BYTE)dt_day_of_week_from_days(dt_days_from_civil((LONG)year, month, day));
    out->pad = 0u;
    out->ticks_100ns = ticks;
    out->offset_min = offset_min;

    g_last_error = DT_OK;
    return DT_OK;
}

WASM_EXPORT LONG dt_parse_iso8601_to_ft(
    const BYTE *src,
    DWORD len,
    DWORD flags,
    DT_FILETIME *out_ft
) {
    DT_DATETIME dt;
    ULONGLONG v = 0ULL;
    LONG rc;
    if (out_ft == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    rc = dt_parse_iso8601(src, len, flags, &dt);
    if (rc != DT_OK) {
        return rc;
    }
    rc = dt_datetime_utc_to_filetime_u64(&dt, &v);
    if (rc != DT_OK) {
        g_last_error = rc;
        return rc;
    }
    dt_ft_write(out_ft, v);
    g_last_error = DT_OK;
    return DT_OK;
}

WASM_EXPORT LONG dt_parse_iso8601_to_ms(
    const BYTE *src,
    DWORD len,
    DWORD flags,
    LONGLONG *out_ms
) {
    DT_FILETIME ft;
    LONG rc;
    if (out_ms == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    rc = dt_parse_iso8601_to_ft(src, len, flags, &ft);
    if (rc != DT_OK) {
        return rc;
    }
    *out_ms = dt_filetime_to_unix_ms_val(dt_ft_read(&ft));
    g_last_error = DT_OK;
    return DT_OK;
}

/* ---- RFC 7231 IMF-fixdate HTTP-date format & parse ---- */

/*
 * Format as RFC 7231 IMF-fixdate: "Sun, 06 Nov 1994 08:49:37 GMT"
 * Returns 29 on success, or negative DT_ERR_*.
 */
WASM_EXPORT LONG dt_format_http_date_st(
    const DT_SYSTEMTIME *st,
    BYTE *out,
    DWORD out_cap
) {
    LONG dow;
    const BYTE *dn;
    const BYTE *mn;
    if (st == NULL || out == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    if (out_cap < DT_HTTP_DATE_LEN) {
        g_last_error = DT_ERR_BUFFER_SMALL;
        return DT_ERR_BUFFER_SMALL;
    }
    if (dt_validate_systemtime(st) != DT_OK) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }
    if (st->wYear > 9999u) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }

    dow = dt_day_of_week_from_days(
        dt_days_from_civil((LONG)st->wYear, (DWORD)st->wMonth, (DWORD)st->wDay)
    );
    dn = g_dow_names[dow];
    mn = g_mon_names[st->wMonth - 1u];

    out[0] = dn[0]; out[1] = dn[1]; out[2] = dn[2];
    out[3] = (BYTE)','; out[4] = (BYTE)' ';
    dt_write_2(out + 5, (DWORD)st->wDay);
    out[7] = (BYTE)' ';
    out[8] = mn[0]; out[9] = mn[1]; out[10] = mn[2];
    out[11] = (BYTE)' ';
    dt_write_4(out + 12, (DWORD)st->wYear);
    out[16] = (BYTE)' ';
    dt_write_2(out + 17, (DWORD)st->wHour);
    out[19] = (BYTE)':';
    dt_write_2(out + 20, (DWORD)st->wMinute);
    out[22] = (BYTE)':';
    dt_write_2(out + 23, (DWORD)st->wSecond);
    out[25] = (BYTE)' ';
    out[26] = (BYTE)'G'; out[27] = (BYTE)'M'; out[28] = (BYTE)'T';
    if (out_cap > DT_HTTP_DATE_LEN) {
        out[DT_HTTP_DATE_LEN] = 0u;
    }
    g_last_error = DT_OK;
    return (LONG)DT_HTTP_DATE_LEN;
}

WASM_EXPORT LONG dt_format_http_date_ft(
    ULONGLONG filetime,
    BYTE *out,
    DWORD out_cap
) {
    DT_FILETIME ft;
    DT_SYSTEMTIME st;
    LONG rc;
    dt_ft_write(&ft, filetime);
    rc = dt_filetime_to_systemtime(&ft, &st);
    if (rc != DT_OK) {
        return rc;
    }
    return dt_format_http_date_st(&st, out, out_cap);
}

WASM_EXPORT LONG dt_format_http_date_ms(
    LONGLONG unix_ms,
    BYTE *out,
    DWORD out_cap
) {
    ULONGLONG ft = 0ULL;
    LONG rc = dt_unix_ms_to_filetime_u64(unix_ms, &ft);
    if (rc != DT_OK) {
        return rc;
    }
    return dt_format_http_date_ft(ft, out, out_cap);
}

/*
 * Parse RFC 7231 IMF-fixdate: "Sun, 06 Nov 1994 08:49:37 GMT"
 * Strict mode (flags == 0) verifies the weekday matches the calendar date.
 * Pass DT_PARSE_IGNORE_DOW to skip weekday mismatch checks.
 */
WASM_EXPORT LONG dt_parse_http_date(
    const BYTE *src,
    DWORD len,
    DWORD flags,
    DT_SYSTEMTIME *out_st
) {
    LONG dow, calc_dow, mon;
    DWORD day = 0u, year = 0u, hour = 0u, minute = 0u, second = 0u;

    if (src == NULL || out_st == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    if (len != DT_HTTP_DATE_LEN) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    dow = dt_parse_dow3(src + 0u);
    if (dow < 0) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }
    if (src[3u] != (BYTE)',' || src[4u] != (BYTE)' ' ||
        src[7u] != (BYTE)' ' || src[11u] != (BYTE)' ' ||
        src[16u] != (BYTE)' ' || src[19u] != (BYTE)':' ||
        src[22u] != (BYTE)':' || src[25u] != (BYTE)' ' ||
        src[26u] != (BYTE)'G' || src[27u] != (BYTE)'M' || src[28u] != (BYTE)'T') {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    if (dt_parse_u_fixed(src + 5u, 2u, &day) != DT_OK) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }
    mon = dt_parse_mon3(src + 8u);
    if (mon < 0) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }
    if (dt_parse_u_fixed(src + 12u, 4u, &year) != DT_OK ||
        dt_parse_u_fixed(src + 17u, 2u, &hour) != DT_OK ||
        dt_parse_u_fixed(src + 20u, 2u, &minute) != DT_OK ||
        dt_parse_u_fixed(src + 23u, 2u, &second) != DT_OK) {
        g_last_error = DT_ERR_BAD_FORMAT;
        return DT_ERR_BAD_FORMAT;
    }

    if (year < (DWORD)DT_WIN32_YEAR_MIN || year > 9999u) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }
    if (dt_validate_ymd_hms((LONG)year, (DWORD)mon, day, hour, minute, second, 0u) != DT_OK) {
        g_last_error = DT_ERR_OUT_OF_RANGE;
        return DT_ERR_OUT_OF_RANGE;
    }

    calc_dow = dt_day_of_week_from_days(dt_days_from_civil((LONG)year, (DWORD)mon, day));
    if ((flags & DT_PARSE_IGNORE_DOW) == 0u && dow != calc_dow) {
        g_last_error = DT_ERR_BAD_WEEKDAY;
        return DT_ERR_BAD_WEEKDAY;
    }

    out_st->wYear = (WORD)year;
    out_st->wMonth = (WORD)mon;
    out_st->wDayOfWeek = (WORD)calc_dow;
    out_st->wDay = (WORD)day;
    out_st->wHour = (WORD)hour;
    out_st->wMinute = (WORD)minute;
    out_st->wSecond = (WORD)second;
    out_st->wMilliseconds = 0u;

    g_last_error = DT_OK;
    return DT_OK;
}

WASM_EXPORT LONG dt_parse_http_date_to_ft(
    const BYTE *src,
    DWORD len,
    DWORD flags,
    DT_FILETIME *out_ft
) {
    DT_SYSTEMTIME st;
    LONG rc;
    if (out_ft == NULL) {
        g_last_error = DT_ERR_INVALID;
        return DT_ERR_INVALID;
    }
    rc = dt_parse_http_date(src, len, flags, &st);
    if (rc != DT_OK) {
        return rc;
    }
    return dt_systemtime_to_filetime(&st, out_ft);
}
