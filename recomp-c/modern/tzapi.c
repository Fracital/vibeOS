/*
 * Modern Windows tzres / timezoneapi core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Time Zone API SDK contracts:
 *       timezoneapi.h (TIME_ZONE_INFORMATION, DYNAMIC_TIME_ZONE_INFORMATION,
 *                      TIME_ZONE_ID_UNKNOWN/STANDARD/DAYLIGHT/INVALID,
 *                      SystemTimeToTzSpecificLocalTime,
 *                      TzSpecificLocalTimeToSystemTime,
 *                      SystemTimeToTzSpecificLocalTimeEx,
 *                      TzSpecificLocalTimeToSystemTimeEx,
 *                      GetTimeZoneInformation, SetTimeZoneInformation,
 *                      GetDynamicTimeZoneInformation,
 *                      SetDynamicTimeZoneInformation,
 *                      GetTimeZoneInformationForYear,
 *                      EnumDynamicTimeZoneInformation,
 *                      FileTimeToSystemTime, SystemTimeToFileTime)
 *       winbase.h     (FILETIME, SYSTEMTIME, CompareFileTime)
 *       winerror.h    (ERROR_SUCCESS, ERROR_INVALID_PARAMETER,
 *                      ERROR_INSUFFICIENT_BUFFER, ERROR_NO_MORE_ITEMS,
 *                      ERROR_NOT_FOUND)
 *   - Proleptic Gregorian calendar arithmetic (civil-from-days and
 *     days-from-civil, 4/100/400 leap year rules, 1601-01-01 FILETIME epoch
 *     and 1970-01-01 Unix epoch).
 *   - Built-in Windows registry-compatible time zone rules for:
 *       UTC, EST, CST, MST, PST, CET, JST, AEST.
 *
 * Zero imports, static pools, no malloc, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#define TZ_TRUE  1
#define TZ_FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS             0u
#define ERROR_INVALID_PARAMETER   87u
#define ERROR_INSUFFICIENT_BUFFER 122u
#define ERROR_NO_MORE_ITEMS       259u
#define ERROR_NOT_FOUND           1168u

/* ---- Time zone IDs (timezoneapi.h) ---- */

#define TIME_ZONE_ID_UNKNOWN  0u
#define TIME_ZONE_ID_STANDARD 1u
#define TIME_ZONE_ID_DAYLIGHT 2u
#define TIME_ZONE_ID_INVALID  0xFFFFFFFFu

/* ---- Epoch and unit constants ---- */

#define TZ_TICKS_PER_MS          10000LL
#define TZ_TICKS_PER_SEC         10000000LL
#define TZ_TICKS_PER_MIN         600000000LL
#define TZ_TICKS_PER_HOUR        36000000000LL
#define TZ_TICKS_PER_DAY         864000000000LL

#define TZ_MS_PER_SEC            1000LL
#define TZ_SEC_PER_MIN           60LL
#define TZ_SEC_PER_HOUR          3600LL
#define TZ_SEC_PER_DAY           86400LL

/* Days from 1601-01-01 (Monday) to 1970-01-01 (Thursday) = 134774 days */
#define TZ_EPOCH_DIFF_DAYS       134774LL
#define TZ_EPOCH_DIFF_SEC        (TZ_EPOCH_DIFF_DAYS * TZ_SEC_PER_DAY)
#define TZ_EPOCH_DIFF_MS         (TZ_EPOCH_DIFF_SEC * TZ_MS_PER_SEC)
#define TZ_EPOCH_DIFF_TICKS      (TZ_EPOCH_DIFF_DAYS * TZ_TICKS_PER_DAY)

/* Win32 FILETIME valid year range */
#define TZ_MIN_YEAR              1601u
#define TZ_MAX_YEAR              30827u

/* Maximum ticks representable in signed 64-bit for valid FILETIME years */
#define TZ_MAX_VALID_DAYS        ((int64_t)10675198)

/* ---- Win32 structs (exact ABI layout) ---- */

typedef struct {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} FILETIME;

typedef struct {
    WORD wYear;
    WORD wMonth;
    WORD wDayOfWeek;
    WORD wDay;
    WORD wHour;
    WORD wMinute;
    WORD wSecond;
    WORD wMilliseconds;
} SYSTEMTIME;

typedef struct {
    LONG       Bias;
    WCHAR      StandardName[32];
    SYSTEMTIME StandardDate;
    LONG       StandardBias;
    WCHAR      DaylightName[32];
    SYSTEMTIME DaylightDate;
    LONG       DaylightBias;
} TIME_ZONE_INFORMATION;

typedef struct {
    LONG       Bias;
    WCHAR      StandardName[32];
    SYSTEMTIME StandardDate;
    LONG       StandardBias;
    WCHAR      DaylightName[32];
    SYSTEMTIME DaylightDate;
    LONG       DaylightBias;
    WCHAR      TimeZoneKeyName[128];
    BYTE       DynamicDaylightTimeDisabled;
    BYTE       _pad[3];
} DYNAMIC_TIME_ZONE_INFORMATION;

_Static_assert(sizeof(FILETIME) == 8, "FILETIME must be 8 bytes");
_Static_assert(sizeof(SYSTEMTIME) == 16, "SYSTEMTIME must be 16 bytes");
_Static_assert(sizeof(TIME_ZONE_INFORMATION) == 172,
               "TIME_ZONE_INFORMATION must be 172 bytes");
_Static_assert(sizeof(DYNAMIC_TIME_ZONE_INFORMATION) == 432,
               "DYNAMIC_TIME_ZONE_INFORMATION must be 432 bytes");

/* ---- Built-in time zone descriptor ---- */

typedef struct {
    const char *abbr;
    const char *key_name;
    const char *std_name;
    const char *dst_name;
    LONG        bias;
    LONG        std_bias;
    LONG        dst_bias;
    SYSTEMTIME  std_date;
    SYSTEMTIME  dst_date;
    BYTE        dynamic_dst_disabled;
} TZ_BUILTIN_ENTRY;

#define TZ_BUILTIN_COUNT 8u
#define TZ_SCRATCH_SIZE  1024u

static const TZ_BUILTIN_ENTRY g_tz_builtins[TZ_BUILTIN_COUNT] = {
    /* 0: UTC (no DST) */
    {
        "UTC",
        "UTC",
        "Coordinated Universal Time",
        "Coordinated Universal Time",
        0, 0, 0,
        { 0, 0, 0, 0, 0, 0, 0, 0 },
        { 0, 0, 0, 0, 0, 0, 0, 0 },
        1u
    },
    /* 1: EST/EDT (UTC-5 / UTC-4, US rule since 2007) */
    {
        "EST",
        "Eastern Standard Time",
        "Eastern Standard Time",
        "Eastern Daylight Time",
        300, 0, -60,
        { 0, 11, 0, 1, 2, 0, 0, 0 }, /* 1st Sunday in November at 02:00 */
        { 0,  3, 0, 2, 2, 0, 0, 0 }, /* 2nd Sunday in March at 02:00 */
        0u
    },
    /* 2: CST/CDT (UTC-6 / UTC-5, US rule since 2007) */
    {
        "CST",
        "Central Standard Time",
        "Central Standard Time",
        "Central Daylight Time",
        360, 0, -60,
        { 0, 11, 0, 1, 2, 0, 0, 0 }, /* 1st Sunday in November at 02:00 */
        { 0,  3, 0, 2, 2, 0, 0, 0 }, /* 2nd Sunday in March at 02:00 */
        0u
    },
    /* 3: MST/MDT (UTC-7 / UTC-6, US rule since 2007) */
    {
        "MST",
        "Mountain Standard Time",
        "Mountain Standard Time",
        "Mountain Daylight Time",
        420, 0, -60,
        { 0, 11, 0, 1, 2, 0, 0, 0 }, /* 1st Sunday in November at 02:00 */
        { 0,  3, 0, 2, 2, 0, 0, 0 }, /* 2nd Sunday in March at 02:00 */
        0u
    },
    /* 4: PST/PDT (UTC-8 / UTC-7, US rule since 2007) */
    {
        "PST",
        "Pacific Standard Time",
        "Pacific Standard Time",
        "Pacific Daylight Time",
        480, 0, -60,
        { 0, 11, 0, 1, 2, 0, 0, 0 }, /* 1st Sunday in November at 02:00 */
        { 0,  3, 0, 2, 2, 0, 0, 0 }, /* 2nd Sunday in March at 02:00 */
        0u
    },
    /* 5: CET/CEST (UTC+1 / UTC+2, EU rule) */
    {
        "CET",
        "W. Europe Standard Time",
        "W. Europe Standard Time",
        "W. Europe Daylight Time",
        -60, 0, -60,
        { 0, 10, 0, 5, 3, 0, 0, 0 }, /* Last Sunday in October at 03:00 */
        { 0,  3, 0, 5, 2, 0, 0, 0 }, /* Last Sunday in March at 02:00 */
        0u
    },
    /* 6: JST (UTC+9, no DST) */
    {
        "JST",
        "Tokyo Standard Time",
        "Tokyo Standard Time",
        "Tokyo Daylight Time",
        -540, 0, 0,
        { 0, 0, 0, 0, 0, 0, 0, 0 },
        { 0, 0, 0, 0, 0, 0, 0, 0 },
        1u
    },
    /* 7: AEST/AEDT (UTC+10 / UTC+11, Southern Hemisphere DST) */
    {
        "AEST",
        "AUS Eastern Standard Time",
        "AUS Eastern Standard Time",
        "AUS Eastern Daylight Time",
        -600, 0, -60,
        { 0,  4, 0, 1, 3, 0, 0, 0 }, /* 1st Sunday in April at 03:00 */
        { 0, 10, 0, 1, 2, 0, 0, 0 }, /* 1st Sunday in October at 02:00 */
        0u
    }
};

/* ---- Static state pools ---- */

static DYNAMIC_TIME_ZONE_INFORMATION g_active_dtzi;
static DWORD                         g_active_builtin_idx;
static DWORD                         g_last_error;
static BYTE                          g_initialized;
static BYTE                          g_scratch[TZ_SCRATCH_SIZE];

/* ---- Freestanding memory and string helpers ---- */

INTERNAL void tz_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void tz_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL void tz_copy_ascii_to_utf16(WCHAR *dst, size_t cap, const char *src) {
    size_t i = 0;
    if (!dst || cap == 0u) {
        return;
    }
    if (src) {
        while (src[i] != '\0' && i + 1u < cap) {
            dst[i] = (WCHAR)(BYTE)src[i];
            i++;
        }
    }
    while (i < cap) {
        dst[i] = 0u;
        i++;
    }
}

INTERNAL BYTE tz_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL int tz_ascii_eq_ci(const char *a, const char *b) {
    size_t i = 0;
    if (!a || !b) {
        return 0;
    }
    while (a[i] != '\0' && b[i] != '\0') {
        if (tz_ascii_lower((BYTE)a[i]) != tz_ascii_lower((BYTE)b[i])) {
            return 0;
        }
        i++;
    }
    return (a[i] == '\0' && b[i] == '\0') ? 1 : 0;
}

INTERNAL void tz_fill_dtzi_from_entry(const TZ_BUILTIN_ENTRY *entry,
                                      DYNAMIC_TIME_ZONE_INFORMATION *dtzi) {
    tz_zero(dtzi, sizeof(*dtzi));
    dtzi->Bias = entry->bias;
    dtzi->StandardBias = entry->std_bias;
    dtzi->DaylightBias = entry->dst_bias;
    tz_copy(&dtzi->StandardDate, &entry->std_date, sizeof(SYSTEMTIME));
    tz_copy(&dtzi->DaylightDate, &entry->dst_date, sizeof(SYSTEMTIME));
    tz_copy_ascii_to_utf16(dtzi->StandardName, 32u, entry->std_name);
    tz_copy_ascii_to_utf16(dtzi->DaylightName, 32u, entry->dst_name);
    tz_copy_ascii_to_utf16(dtzi->TimeZoneKeyName, 128u, entry->key_name);
    dtzi->DynamicDaylightTimeDisabled = entry->dynamic_dst_disabled;
}

INTERNAL void tz_dtzi_to_tzi(const DYNAMIC_TIME_ZONE_INFORMATION *dtzi,
                             TIME_ZONE_INFORMATION *tzi) {
    tz_copy(tzi, dtzi, sizeof(TIME_ZONE_INFORMATION));
}

INTERNAL void tz_ensure_init(void) {
    if (!g_initialized) {
        tz_fill_dtzi_from_entry(&g_tz_builtins[0], &g_active_dtzi);
        g_active_builtin_idx = 0u;
        g_last_error = ERROR_SUCCESS;
        g_initialized = 1u;
    }
}

INTERNAL void tz_set_error(DWORD err) {
    g_last_error = err;
}

/* ---- Proleptic Gregorian calendar helpers ---- */

WASM_EXPORT BOOL tz_is_leap_year(WORD year) {
    DWORD y = (DWORD)year;
    if ((y % 4u) != 0u) {
        return TZ_FALSE;
    }
    if ((y % 100u) != 0u) {
        return TZ_TRUE;
    }
    return ((y % 400u) == 0u) ? TZ_TRUE : TZ_FALSE;
}

WASM_EXPORT WORD tz_days_in_month(WORD year, WORD month) {
    static const BYTE days_table[12] = {
        31u, 28u, 31u, 30u, 31u, 30u,
        31u, 31u, 30u, 31u, 30u, 31u
    };
    if (month < 1u || month > 12u) {
        return 0u;
    }
    if (month == 2u && tz_is_leap_year(year)) {
        return 29u;
    }
    return (WORD)days_table[month - 1u];
}

/*
 * Days relative to 1970-01-01 using Howard Hinnant's civil-to-days formula.
 * Positive for dates after 1970-01-01, negative before.
 */
INTERNAL int64_t tz_days_from_civil_1970(int64_t y, uint32_t m, uint32_t d) {
    int64_t era;
    uint32_t yoe;
    uint32_t mp;
    uint32_t doy;
    uint32_t doe;
    y -= (m <= 2u) ? 1 : 0;
    era = (y >= 0 ? y : y - 399) / 400;
    yoe = (uint32_t)(y - era * 400);
    mp = m + (m > 2u ? (uint32_t)(-3) : 9u);
    doy = (153u * mp + 2u) / 5u + d - 1u;
    doe = yoe * 365u + yoe / 4u - yoe / 100u + doy;
    return era * 146097LL + (int64_t)doe - 719468LL;
}

/*
 * Inverse: converts days relative to 1970-01-01 back to proleptic Gregorian
 * year/month/day and day of week (0=Sunday..6=Saturday).
 */
INTERNAL void tz_civil_from_days_1970(int64_t z,
                                      int64_t *out_y,
                                      WORD *out_m,
                                      WORD *out_d,
                                      WORD *out_dow) {
    int64_t z_adj;
    int64_t era;
    uint32_t doe;
    uint32_t yoe;
    int64_t y;
    uint32_t doy;
    uint32_t mp;
    uint32_t d;
    uint32_t m;
    int64_t dow;

    z_adj = z + 719468LL;
    era = (z_adj >= 0 ? z_adj : z_adj - 146096LL) / 146097LL;
    doe = (uint32_t)(z_adj - era * 146097LL);
    yoe = (doe - doe / 1460u + doe / 36524u - doe / 146096u) / 365u;
    y = (int64_t)yoe + era * 400LL;
    doy = doe - (365u * yoe + yoe / 4u - yoe / 100u);
    mp = (5u * doy + 2u) / 153u;
    d = doy - (153u * mp + 2u) / 5u + 1u;
    m = mp + (mp < 10u ? 3u : (uint32_t)(-9));
    y += (m <= 2u) ? 1 : 0;

    /* 1970-01-01 was Thursday (4) */
    dow = (z + 4LL) % 7LL;
    if (dow < 0) {
        dow += 7LL;
    }

    *out_y = y;
    *out_m = (WORD)m;
    *out_d = (WORD)d;
    *out_dow = (WORD)dow;
}

/* Days since 1601-01-01 */
INTERNAL int64_t tz_days_from_1601(WORD year, WORD month, WORD day) {
    return tz_days_from_civil_1970((int64_t)year, (uint32_t)month, (uint32_t)day)
           + TZ_EPOCH_DIFF_DAYS;
}

INTERNAL BOOL tz_validate_systemtime(const SYSTEMTIME *st) {
    WORD dim;
    if (!st) {
        return TZ_FALSE;
    }
    if (st->wYear < TZ_MIN_YEAR || st->wYear > TZ_MAX_YEAR) {
        return TZ_FALSE;
    }
    if (st->wMonth < 1u || st->wMonth > 12u) {
        return TZ_FALSE;
    }
    dim = tz_days_in_month(st->wYear, st->wMonth);
    if (st->wDay < 1u || st->wDay > dim) {
        return TZ_FALSE;
    }
    if (st->wHour > 23u || st->wMinute > 59u ||
        st->wSecond > 59u || st->wMilliseconds > 999u) {
        return TZ_FALSE;
    }
    return TZ_TRUE;
}

INTERNAL uint64_t tz_ft_to_u64(const FILETIME *ft) {
    return ((uint64_t)ft->dwHighDateTime << 32) | (uint64_t)ft->dwLowDateTime;
}

INTERNAL void tz_u64_to_ft(uint64_t val, FILETIME *ft) {
    ft->dwLowDateTime = (DWORD)(val & 0xFFFFFFFFu);
    ft->dwHighDateTime = (DWORD)(val >> 32);
}

INTERNAL BOOL tz_systemtime_to_ticks(const SYSTEMTIME *st, uint64_t *out_ticks) {
    int64_t days;
    uint64_t tod_ticks;
    if (!tz_validate_systemtime(st) || !out_ticks) {
        return TZ_FALSE;
    }
    days = tz_days_from_1601(st->wYear, st->wMonth, st->wDay);
    if (days < 0) {
        return TZ_FALSE;
    }
    tod_ticks = (uint64_t)st->wHour * (uint64_t)TZ_TICKS_PER_HOUR +
                (uint64_t)st->wMinute * (uint64_t)TZ_TICKS_PER_MIN +
                (uint64_t)st->wSecond * (uint64_t)TZ_TICKS_PER_SEC +
                (uint64_t)st->wMilliseconds * (uint64_t)TZ_TICKS_PER_MS;
    *out_ticks = (uint64_t)days * (uint64_t)TZ_TICKS_PER_DAY + tod_ticks;
    return TZ_TRUE;
}

INTERNAL BOOL tz_ticks_to_systemtime(uint64_t ticks, SYSTEMTIME *out_st) {
    uint64_t days_u64;
    uint64_t rem;
    uint64_t hours;
    uint64_t minutes;
    uint64_t seconds;
    uint64_t ms;
    int64_t days_1970;
    int64_t y;
    WORD m;
    WORD d;
    WORD dow;

    if (!out_st) {
        return TZ_FALSE;
    }
    days_u64 = ticks / (uint64_t)TZ_TICKS_PER_DAY;
    rem = ticks % (uint64_t)TZ_TICKS_PER_DAY;
    if (days_u64 > (uint64_t)TZ_MAX_VALID_DAYS) {
        return TZ_FALSE;
    }
    days_1970 = (int64_t)days_u64 - TZ_EPOCH_DIFF_DAYS;
    tz_civil_from_days_1970(days_1970, &y, &m, &d, &dow);
    if (y < (int64_t)TZ_MIN_YEAR || y > (int64_t)TZ_MAX_YEAR) {
        return TZ_FALSE;
    }
    hours = rem / (uint64_t)TZ_TICKS_PER_HOUR;
    rem %= (uint64_t)TZ_TICKS_PER_HOUR;
    minutes = rem / (uint64_t)TZ_TICKS_PER_MIN;
    rem %= (uint64_t)TZ_TICKS_PER_MIN;
    seconds = rem / (uint64_t)TZ_TICKS_PER_SEC;
    rem %= (uint64_t)TZ_TICKS_PER_SEC;
    ms = rem / (uint64_t)TZ_TICKS_PER_MS;

    out_st->wYear = (WORD)y;
    out_st->wMonth = m;
    out_st->wDayOfWeek = dow;
    out_st->wDay = d;
    out_st->wHour = (WORD)hours;
    out_st->wMinute = (WORD)minutes;
    out_st->wSecond = (WORD)seconds;
    out_st->wMilliseconds = (WORD)ms;
    return TZ_TRUE;
}

/*
 * Signed tick arithmetic helper: adds signed delta ticks to unsigned ticks
 * without undefined overflow.
 */
INTERNAL BOOL tz_add_signed_ticks(uint64_t base, int64_t delta, uint64_t *out) {
    if (delta >= 0) {
        uint64_t d = (uint64_t)delta;
        if (base > (uint64_t)0xFFFFFFFFFFFFFFFFULL - d) {
            return TZ_FALSE;
        }
        *out = base + d;
        return TZ_TRUE;
    } else {
        uint64_t mag = (uint64_t)(-(delta + 1)) + 1ULL;
        if (base < mag) {
            return TZ_FALSE;
        }
        *out = base - mag;
        return TZ_TRUE;
    }
}

/* Floor division for signed 64-bit integer by positive divisor */
INTERNAL int64_t tz_floor_div(int64_t a, int64_t b) {
    int64_t q = a / b;
    int64_t r = a % b;
    if (r < 0) {
        q -= 1;
    }
    return q;
}

/* ---- Day of week helper ---- */

WASM_EXPORT WORD tz_day_of_week(WORD year, WORD month, WORD day) {
    int64_t days_1970;
    int64_t dow;
    if (year < TZ_MIN_YEAR || year > TZ_MAX_YEAR ||
        month < 1u || month > 12u ||
        day < 1u || day > tz_days_in_month(year, month)) {
        return 0xFFFFu;
    }
    days_1970 = tz_days_from_civil_1970((int64_t)year, (uint32_t)month, (uint32_t)day);
    dow = (days_1970 + 4LL) % 7LL;
    if (dow < 0) {
        dow += 7LL;
    }
    return (WORD)dow;
}

/* ---- FILETIME <-> SYSTEMTIME <-> CompareFileTime ---- */

WASM_EXPORT BOOL SystemTimeToFileTime(const SYSTEMTIME *lpSystemTime,
                                      FILETIME *lpFileTime) {
    uint64_t ticks = 0;
    tz_ensure_init();
    if (!lpSystemTime || !lpFileTime) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!tz_systemtime_to_ticks(lpSystemTime, &ticks)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_u64_to_ft(ticks, lpFileTime);
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL FileTimeToSystemTime(const FILETIME *lpFileTime,
                                      SYSTEMTIME *lpSystemTime) {
    uint64_t ticks;
    tz_ensure_init();
    if (!lpFileTime || !lpSystemTime) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    ticks = tz_ft_to_u64(lpFileTime);
    if (ticks > (uint64_t)0x7FFFFFFFFFFFFFFFULL) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!tz_ticks_to_systemtime(ticks, lpSystemTime)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT LONG CompareFileTime(const FILETIME *lpFileTime1,
                                 const FILETIME *lpFileTime2) {
    uint64_t a;
    uint64_t b;
    if (!lpFileTime1 || !lpFileTime2) {
        return 0;
    }
    a = tz_ft_to_u64(lpFileTime1);
    b = tz_ft_to_u64(lpFileTime2);
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

/* ---- FILETIME / SYSTEMTIME <-> Unix epoch (1970-01-01T00:00:00Z) ---- */

WASM_EXPORT BOOL FileTimeToUnixSeconds(const FILETIME *ft, int64_t *outSec) {
    uint64_t ticks;
    int64_t diff_ticks;
    if (!ft || !outSec) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    ticks = tz_ft_to_u64(ft);
    if (ticks > (uint64_t)0x7FFFFFFFFFFFFFFFULL) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    diff_ticks = (int64_t)ticks - TZ_EPOCH_DIFF_TICKS;
    *outSec = tz_floor_div(diff_ticks, TZ_TICKS_PER_SEC);
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL UnixSecondsToFileTime(int64_t unixSec, FILETIME *outFt) {
    int64_t sec_since_1601;
    if (!outFt) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    sec_since_1601 = unixSec + TZ_EPOCH_DIFF_SEC;
    if (sec_since_1601 < 0) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if ((uint64_t)sec_since_1601 >
        ((uint64_t)0x7FFFFFFFFFFFFFFFULL / (uint64_t)TZ_TICKS_PER_SEC)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_u64_to_ft((uint64_t)sec_since_1601 * (uint64_t)TZ_TICKS_PER_SEC, outFt);
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL FileTimeToUnixMs(const FILETIME *ft, int64_t *outMs) {
    uint64_t ticks;
    int64_t diff_ticks;
    if (!ft || !outMs) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    ticks = tz_ft_to_u64(ft);
    if (ticks > (uint64_t)0x7FFFFFFFFFFFFFFFULL) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    diff_ticks = (int64_t)ticks - TZ_EPOCH_DIFF_TICKS;
    *outMs = tz_floor_div(diff_ticks, TZ_TICKS_PER_MS);
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL UnixMsToFileTime(int64_t unixMs, FILETIME *outFt) {
    int64_t ms_since_1601;
    if (!outFt) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    ms_since_1601 = unixMs + TZ_EPOCH_DIFF_MS;
    if (ms_since_1601 < 0) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if ((uint64_t)ms_since_1601 >
        ((uint64_t)0x7FFFFFFFFFFFFFFFULL / (uint64_t)TZ_TICKS_PER_MS)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_u64_to_ft((uint64_t)ms_since_1601 * (uint64_t)TZ_TICKS_PER_MS, outFt);
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL SystemTimeToUnixSeconds(const SYSTEMTIME *st, int64_t *outSec) {
    FILETIME ft;
    if (!st || !outSec) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!SystemTimeToFileTime(st, &ft)) {
        return TZ_FALSE;
    }
    return FileTimeToUnixSeconds(&ft, outSec);
}

WASM_EXPORT BOOL UnixSecondsToSystemTime(int64_t unixSec, SYSTEMTIME *outSt) {
    FILETIME ft;
    if (!outSt) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!UnixSecondsToFileTime(unixSec, &ft)) {
        return TZ_FALSE;
    }
    return FileTimeToSystemTime(&ft, outSt);
}

WASM_EXPORT BOOL SystemTimeToUnixMs(const SYSTEMTIME *st, int64_t *outMs) {
    FILETIME ft;
    if (!st || !outMs) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!SystemTimeToFileTime(st, &ft)) {
        return TZ_FALSE;
    }
    return FileTimeToUnixMs(&ft, outMs);
}

WASM_EXPORT BOOL UnixMsToSystemTime(int64_t unixMs, SYSTEMTIME *outSt) {
    FILETIME ft;
    if (!outSt) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!UnixMsToFileTime(unixMs, &ft)) {
        return TZ_FALSE;
    }
    return FileTimeToSystemTime(&ft, outSt);
}

/* Scalar helpers convenient for direct JS calls without struct marshaling */

WASM_EXPORT int64_t tz_filetime_to_unix_sec(DWORD ftLow, DWORD ftHigh) {
    FILETIME ft;
    int64_t sec = 0;
    ft.dwLowDateTime = ftLow;
    ft.dwHighDateTime = ftHigh;
    if (!FileTimeToUnixSeconds(&ft, &sec)) {
        return 0;
    }
    return sec;
}

WASM_EXPORT DWORD tz_unix_sec_to_filetime_low(int64_t unixSec) {
    FILETIME ft;
    if (!UnixSecondsToFileTime(unixSec, &ft)) {
        return 0u;
    }
    return ft.dwLowDateTime;
}

WASM_EXPORT DWORD tz_unix_sec_to_filetime_high(int64_t unixSec) {
    FILETIME ft;
    if (!UnixSecondsToFileTime(unixSec, &ft)) {
        return 0u;
    }
    return ft.dwHighDateTime;
}

/* ---- DST transition date resolver ---- */

/*
 * Resolves a TIME_ZONE_INFORMATION StandardDate/DaylightDate rule into an
 * absolute SYSTEMTIME for targetYear.
 *
 * Rules:
 *   - rule->wMonth == 0: no transition (returns TZ_FALSE).
 *   - rule->wYear != 0: absolute date rule (returns a copy if valid).
 *   - rule->wYear == 0: relative nth-weekday-of-month rule:
 *       rule->wMonth in 1..12
 *       rule->wDayOfWeek in 0..6 (0=Sunday..6=Saturday)
 *       rule->wDay in 1..5 (1=first, 2=second, 3=third, 4=fourth, 5=last)
 */
WASM_EXPORT BOOL tz_resolve_transition_date(WORD targetYear,
                                            const SYSTEMTIME *rule,
                                            SYSTEMTIME *outAbs) {
    WORD dim;
    WORD first_dow;
    WORD first_match_day;
    WORD day;
    if (!rule || !outAbs) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (rule->wMonth == 0u) {
        return TZ_FALSE;
    }
    if (rule->wYear != 0u) {
        if (!tz_validate_systemtime(rule)) {
            tz_set_error(ERROR_INVALID_PARAMETER);
            return TZ_FALSE;
        }
        tz_copy(outAbs, rule, sizeof(SYSTEMTIME));
        outAbs->wDayOfWeek = tz_day_of_week(rule->wYear, rule->wMonth, rule->wDay);
        tz_set_error(ERROR_SUCCESS);
        return TZ_TRUE;
    }

    if (targetYear < TZ_MIN_YEAR || targetYear > TZ_MAX_YEAR) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (rule->wMonth < 1u || rule->wMonth > 12u ||
        rule->wDayOfWeek > 6u ||
        rule->wDay < 1u || rule->wDay > 5u ||
        rule->wHour > 23u || rule->wMinute > 59u ||
        rule->wSecond > 59u || rule->wMilliseconds > 999u) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }

    dim = tz_days_in_month(targetYear, rule->wMonth);
    first_dow = tz_day_of_week(targetYear, rule->wMonth, 1u);
    first_match_day = (WORD)(1u + ((rule->wDayOfWeek + 7u - first_dow) % 7u));

    if (rule->wDay == 5u) {
        day = first_match_day;
        while ((WORD)(day + 7u) <= dim) {
            day = (WORD)(day + 7u);
        }
    } else {
        day = (WORD)(first_match_day + (rule->wDay - 1u) * 7u);
        if (day > dim) {
            /* Clamp to last occurrence if a rule asks for 4th/5th beyond month end */
            day = (WORD)(day - 7u);
        }
    }

    outAbs->wYear = targetYear;
    outAbs->wMonth = rule->wMonth;
    outAbs->wDayOfWeek = rule->wDayOfWeek;
    outAbs->wDay = day;
    outAbs->wHour = rule->wHour;
    outAbs->wMinute = rule->wMinute;
    outAbs->wSecond = rule->wSecond;
    outAbs->wMilliseconds = rule->wMilliseconds;
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL tz_resolve_transition_ticks(WORD targetYear,
                                             const SYSTEMTIME *rule,
                                             uint64_t *outLocalTicks) {
    SYSTEMTIME abs_st;
    if (!outLocalTicks) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!tz_resolve_transition_date(targetYear, rule, &abs_st)) {
        return TZ_FALSE;
    }
    return tz_systemtime_to_ticks(&abs_st, outLocalTicks);
}

/* ---- Core DST evaluation & offset computation ---- */

INTERNAL BOOL tz_has_dst(const TIME_ZONE_INFORMATION *tzi) {
    if (!tzi) {
        return TZ_FALSE;
    }
    if (tzi->StandardDate.wMonth == 0u || tzi->DaylightDate.wMonth == 0u) {
        return TZ_FALSE;
    }
    return TZ_TRUE;
}

/*
 * Evaluates whether a UTC tick instant in calendar year utcYear falls in
 * STANDARD or DAYLIGHT time according to tzi.
 * Returns TIME_ZONE_ID_UNKNOWN (no DST), TIME_ZONE_ID_STANDARD,
 * TIME_ZONE_ID_DAYLIGHT, or TIME_ZONE_ID_INVALID.
 */
INTERNAL DWORD tz_classify_utc_ticks(const TIME_ZONE_INFORMATION *tzi,
                                     WORD utcYear,
                                     uint64_t utcTicks,
                                     int64_t *outOffsetTicks) {
    int64_t std_offset_ticks;
    int64_t dst_offset_ticks;
    uint64_t std_local_ticks = 0;
    uint64_t dst_local_ticks = 0;
    uint64_t std_utc_ticks = 0;
    uint64_t dst_utc_ticks = 0;
    WORD std_year;
    WORD dst_year;
    BOOL in_dst;

    if (!tzi || !outOffsetTicks) {
        return TIME_ZONE_ID_INVALID;
    }

    std_offset_ticks = ((int64_t)tzi->Bias + (int64_t)tzi->StandardBias) * TZ_TICKS_PER_MIN;
    dst_offset_ticks = ((int64_t)tzi->Bias + (int64_t)tzi->DaylightBias) * TZ_TICKS_PER_MIN;

    if (!tz_has_dst(tzi)) {
        *outOffsetTicks = (int64_t)tzi->Bias * TZ_TICKS_PER_MIN;
        return TIME_ZONE_ID_UNKNOWN;
    }

    std_year = (tzi->StandardDate.wYear != 0u) ? tzi->StandardDate.wYear : utcYear;
    dst_year = (tzi->DaylightDate.wYear != 0u) ? tzi->DaylightDate.wYear : utcYear;

    if (!tz_resolve_transition_ticks(std_year, &tzi->StandardDate, &std_local_ticks) ||
        !tz_resolve_transition_ticks(dst_year, &tzi->DaylightDate, &dst_local_ticks)) {
        *outOffsetTicks = std_offset_ticks;
        return TIME_ZONE_ID_INVALID;
    }

    /*
     * StandardDate is expressed in local daylight time (transition out of DST).
     * DaylightDate is expressed in local standard time (transition into DST).
     */
    if (!tz_add_signed_ticks(std_local_ticks, dst_offset_ticks, &std_utc_ticks) ||
        !tz_add_signed_ticks(dst_local_ticks, std_offset_ticks, &dst_utc_ticks)) {
        *outOffsetTicks = std_offset_ticks;
        return TIME_ZONE_ID_INVALID;
    }

    if (dst_utc_ticks < std_utc_ticks) {
        /* Northern Hemisphere: DST spans [dst_utc_ticks, std_utc_ticks) */
        in_dst = (utcTicks >= dst_utc_ticks && utcTicks < std_utc_ticks)
                     ? TZ_TRUE
                     : TZ_FALSE;
    } else if (dst_utc_ticks > std_utc_ticks) {
        /* Southern Hemisphere: DST wraps year boundary */
        in_dst = (utcTicks >= dst_utc_ticks || utcTicks < std_utc_ticks)
                     ? TZ_TRUE
                     : TZ_FALSE;
    } else {
        in_dst = TZ_FALSE;
    }

    if (in_dst) {
        *outOffsetTicks = dst_offset_ticks;
        return TIME_ZONE_ID_DAYLIGHT;
    }
    *outOffsetTicks = std_offset_ticks;
    return TIME_ZONE_ID_STANDARD;
}

WASM_EXPORT DWORD tz_evaluate_tz_id(const TIME_ZONE_INFORMATION *tzi,
                                    const SYSTEMTIME *utcSt) {
    uint64_t utc_ticks = 0;
    int64_t offset_ticks = 0;
    tz_ensure_init();
    if (!utcSt || !tz_systemtime_to_ticks(utcSt, &utc_ticks)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TIME_ZONE_ID_INVALID;
    }
    if (!tzi) {
        tzi = (const TIME_ZONE_INFORMATION *)&g_active_dtzi;
    }
    return tz_classify_utc_ticks(tzi, utcSt->wYear, utc_ticks, &offset_ticks);
}

/* ---- SystemTimeToTzSpecificLocalTime / TzSpecificLocalTimeToSystemTime ---- */

WASM_EXPORT BOOL SystemTimeToTzSpecificLocalTime(
    const TIME_ZONE_INFORMATION *lpTimeZoneInformation,
    const SYSTEMTIME *lpUniversalTime,
    SYSTEMTIME *lpLocalTime) {
    const TIME_ZONE_INFORMATION *tzi;
    uint64_t utc_ticks = 0;
    uint64_t local_ticks = 0;
    int64_t offset_ticks = 0;
    DWORD zone_id;

    tz_ensure_init();
    if (!lpUniversalTime || !lpLocalTime) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!tz_systemtime_to_ticks(lpUniversalTime, &utc_ticks)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }

    tzi = lpTimeZoneInformation
              ? lpTimeZoneInformation
              : (const TIME_ZONE_INFORMATION *)&g_active_dtzi;

    zone_id = tz_classify_utc_ticks(tzi, lpUniversalTime->wYear,
                                    utc_ticks, &offset_ticks);
    if (zone_id == TIME_ZONE_ID_INVALID) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }

    /* local = utc - offset (since Windows defines UTC = local + effectiveBias) */
    if (!tz_add_signed_ticks(utc_ticks, -offset_ticks, &local_ticks)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!tz_ticks_to_systemtime(local_ticks, lpLocalTime)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL TzSpecificLocalTimeToSystemTime(
    const TIME_ZONE_INFORMATION *lpTimeZoneInformation,
    const SYSTEMTIME *lpLocalTime,
    SYSTEMTIME *lpUniversalTime) {
    const TIME_ZONE_INFORMATION *tzi;
    uint64_t local_ticks = 0;
    uint64_t cand_std_utc = 0;
    uint64_t cand_dst_utc = 0;
    uint64_t chosen_utc;
    SYSTEMTIME cand_st;
    int64_t std_offset_ticks;
    int64_t dst_offset_ticks;
    int64_t dummy_offset = 0;
    DWORD std_check;
    DWORD dst_check;

    tz_ensure_init();
    if (!lpLocalTime || !lpUniversalTime) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!tz_systemtime_to_ticks(lpLocalTime, &local_ticks)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }

    tzi = lpTimeZoneInformation
              ? lpTimeZoneInformation
              : (const TIME_ZONE_INFORMATION *)&g_active_dtzi;

    if (!tz_has_dst(tzi)) {
        int64_t base_offset = (int64_t)tzi->Bias * TZ_TICKS_PER_MIN;
        if (!tz_add_signed_ticks(local_ticks, base_offset, &chosen_utc) ||
            !tz_ticks_to_systemtime(chosen_utc, lpUniversalTime)) {
            tz_set_error(ERROR_INVALID_PARAMETER);
            return TZ_FALSE;
        }
        tz_set_error(ERROR_SUCCESS);
        return TZ_TRUE;
    }

    std_offset_ticks = ((int64_t)tzi->Bias + (int64_t)tzi->StandardBias) * TZ_TICKS_PER_MIN;
    dst_offset_ticks = ((int64_t)tzi->Bias + (int64_t)tzi->DaylightBias) * TZ_TICKS_PER_MIN;

    if (!tz_add_signed_ticks(local_ticks, std_offset_ticks, &cand_std_utc)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (!tz_ticks_to_systemtime(cand_std_utc, &cand_st)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }

    std_check = tz_classify_utc_ticks(tzi, cand_st.wYear,
                                      cand_std_utc, &dummy_offset);
    if (std_check == TIME_ZONE_ID_STANDARD) {
        /* Matches standard time (also wins on ambiguous fall-back hour) */
        tz_copy(lpUniversalTime, &cand_st, sizeof(SYSTEMTIME));
        tz_set_error(ERROR_SUCCESS);
        return TZ_TRUE;
    }

    if (tz_add_signed_ticks(local_ticks, dst_offset_ticks, &cand_dst_utc) &&
        tz_ticks_to_systemtime(cand_dst_utc, &cand_st)) {
        dst_check = tz_classify_utc_ticks(tzi, cand_st.wYear,
                                          cand_dst_utc, &dummy_offset);
        if (dst_check == TIME_ZONE_ID_DAYLIGHT) {
            tz_copy(lpUniversalTime, &cand_st, sizeof(SYSTEMTIME));
            tz_set_error(ERROR_SUCCESS);
            return TZ_TRUE;
        }
    }

    /* Non-existent spring-forward gap: fall back to standard offset */
    if (!tz_ticks_to_systemtime(cand_std_utc, lpUniversalTime)) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL SystemTimeToTzSpecificLocalTimeEx(
    const DYNAMIC_TIME_ZONE_INFORMATION *lpTimeZoneInformation,
    const SYSTEMTIME *lpUniversalTime,
    SYSTEMTIME *lpLocalTime) {
    if (!lpTimeZoneInformation) {
        return SystemTimeToTzSpecificLocalTime(NULL, lpUniversalTime, lpLocalTime);
    }
    if (lpTimeZoneInformation->DynamicDaylightTimeDisabled) {
        TIME_ZONE_INFORMATION flat;
        tz_dtzi_to_tzi(lpTimeZoneInformation, &flat);
        flat.StandardDate.wMonth = 0u;
        flat.DaylightDate.wMonth = 0u;
        flat.StandardBias = 0;
        flat.DaylightBias = 0;
        return SystemTimeToTzSpecificLocalTime(&flat, lpUniversalTime, lpLocalTime);
    }
    return SystemTimeToTzSpecificLocalTime(
        (const TIME_ZONE_INFORMATION *)lpTimeZoneInformation,
        lpUniversalTime, lpLocalTime);
}

WASM_EXPORT BOOL TzSpecificLocalTimeToSystemTimeEx(
    const DYNAMIC_TIME_ZONE_INFORMATION *lpTimeZoneInformation,
    const SYSTEMTIME *lpLocalTime,
    SYSTEMTIME *lpUniversalTime) {
    if (!lpTimeZoneInformation) {
        return TzSpecificLocalTimeToSystemTime(NULL, lpLocalTime, lpUniversalTime);
    }
    if (lpTimeZoneInformation->DynamicDaylightTimeDisabled) {
        TIME_ZONE_INFORMATION flat;
        tz_dtzi_to_tzi(lpTimeZoneInformation, &flat);
        flat.StandardDate.wMonth = 0u;
        flat.DaylightDate.wMonth = 0u;
        flat.StandardBias = 0;
        flat.DaylightBias = 0;
        return TzSpecificLocalTimeToSystemTime(&flat, lpLocalTime, lpUniversalTime);
    }
    return TzSpecificLocalTimeToSystemTime(
        (const TIME_ZONE_INFORMATION *)lpTimeZoneInformation,
        lpLocalTime, lpUniversalTime);
}

/* ---- Active time zone state and enumeration ---- */

WASM_EXPORT DWORD GetTimeZoneInformation(
    TIME_ZONE_INFORMATION *lpTimeZoneInformation) {
    tz_ensure_init();
    if (!lpTimeZoneInformation) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TIME_ZONE_ID_INVALID;
    }
    tz_dtzi_to_tzi(&g_active_dtzi, lpTimeZoneInformation);
    tz_set_error(ERROR_SUCCESS);
    return tz_has_dst(lpTimeZoneInformation)
               ? TIME_ZONE_ID_STANDARD
               : TIME_ZONE_ID_UNKNOWN;
}

WASM_EXPORT BOOL SetTimeZoneInformation(
    const TIME_ZONE_INFORMATION *lpTimeZoneInformation) {
    tz_ensure_init();
    if (!lpTimeZoneInformation) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_zero(&g_active_dtzi, sizeof(g_active_dtzi));
    tz_copy(&g_active_dtzi, lpTimeZoneInformation, sizeof(TIME_ZONE_INFORMATION));
    g_active_builtin_idx = 0xFFFFFFFFu;
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT DWORD GetDynamicTimeZoneInformation(
    DYNAMIC_TIME_ZONE_INFORMATION *lpTimeZoneInformation) {
    tz_ensure_init();
    if (!lpTimeZoneInformation) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TIME_ZONE_ID_INVALID;
    }
    tz_copy(lpTimeZoneInformation, &g_active_dtzi, sizeof(g_active_dtzi));
    tz_set_error(ERROR_SUCCESS);
    return tz_has_dst((const TIME_ZONE_INFORMATION *)&g_active_dtzi)
               ? TIME_ZONE_ID_STANDARD
               : TIME_ZONE_ID_UNKNOWN;
}

WASM_EXPORT BOOL SetDynamicTimeZoneInformation(
    const DYNAMIC_TIME_ZONE_INFORMATION *lpTimeZoneInformation) {
    tz_ensure_init();
    if (!lpTimeZoneInformation) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_copy(&g_active_dtzi, lpTimeZoneInformation, sizeof(g_active_dtzi));
    g_active_builtin_idx = 0xFFFFFFFFu;
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT DWORD EnumDynamicTimeZoneInformation(
    DWORD dwIndex,
    DYNAMIC_TIME_ZONE_INFORMATION *lpTimeZoneInformation) {
    tz_ensure_init();
    if (!lpTimeZoneInformation) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return ERROR_INVALID_PARAMETER;
    }
    if (dwIndex >= TZ_BUILTIN_COUNT) {
        tz_set_error(ERROR_NO_MORE_ITEMS);
        return ERROR_NO_MORE_ITEMS;
    }
    tz_fill_dtzi_from_entry(&g_tz_builtins[dwIndex], lpTimeZoneInformation);
    tz_set_error(ERROR_SUCCESS);
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL GetTimeZoneInformationForYear(
    WORD wYear,
    DYNAMIC_TIME_ZONE_INFORMATION *pdtzi,
    TIME_ZONE_INFORMATION *ptzi) {
    const DYNAMIC_TIME_ZONE_INFORMATION *src;
    tz_ensure_init();
    if (!ptzi) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    if (wYear < TZ_MIN_YEAR || wYear > TZ_MAX_YEAR) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    src = pdtzi ? pdtzi : &g_active_dtzi;
    tz_dtzi_to_tzi(src, ptzi);
    if (src->DynamicDaylightTimeDisabled) {
        ptzi->StandardDate.wMonth = 0u;
        ptzi->DaylightDate.wMonth = 0u;
        ptzi->StandardBias = 0;
        ptzi->DaylightBias = 0;
    }
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

/* ---- Built-in table helpers and diagnostics ---- */

WASM_EXPORT DWORD tz_get_builtin_count(void) {
    return TZ_BUILTIN_COUNT;
}

WASM_EXPORT BOOL tz_get_builtin_tzi(DWORD index, TIME_ZONE_INFORMATION *outTzi) {
    DYNAMIC_TIME_ZONE_INFORMATION dtzi;
    if (!outTzi || index >= TZ_BUILTIN_COUNT) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_fill_dtzi_from_entry(&g_tz_builtins[index], &dtzi);
    tz_dtzi_to_tzi(&dtzi, outTzi);
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT BOOL tz_get_builtin_dtzi(DWORD index,
                                     DYNAMIC_TIME_ZONE_INFORMATION *outDtzi) {
    if (!outDtzi || index >= TZ_BUILTIN_COUNT) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_fill_dtzi_from_entry(&g_tz_builtins[index], outDtzi);
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT DWORD tz_find_builtin_by_abbr(const char *abbrAscii) {
    DWORD i;
    if (!abbrAscii) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return 0xFFFFFFFFu;
    }
    for (i = 0; i < TZ_BUILTIN_COUNT; i++) {
        if (tz_ascii_eq_ci(g_tz_builtins[i].abbr, abbrAscii)) {
            tz_set_error(ERROR_SUCCESS);
            return i;
        }
    }
    tz_set_error(ERROR_NOT_FOUND);
    return 0xFFFFFFFFu;
}

WASM_EXPORT DWORD tz_find_builtin_by_key(const char *keyAscii) {
    DWORD i;
    if (!keyAscii) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return 0xFFFFFFFFu;
    }
    for (i = 0; i < TZ_BUILTIN_COUNT; i++) {
        if (tz_ascii_eq_ci(g_tz_builtins[i].key_name, keyAscii)) {
            tz_set_error(ERROR_SUCCESS);
            return i;
        }
    }
    tz_set_error(ERROR_NOT_FOUND);
    return 0xFFFFFFFFu;
}

WASM_EXPORT BOOL tz_set_active_builtin(DWORD index) {
    tz_ensure_init();
    if (index >= TZ_BUILTIN_COUNT) {
        tz_set_error(ERROR_INVALID_PARAMETER);
        return TZ_FALSE;
    }
    tz_fill_dtzi_from_entry(&g_tz_builtins[index], &g_active_dtzi);
    g_active_builtin_idx = index;
    tz_set_error(ERROR_SUCCESS);
    return TZ_TRUE;
}

WASM_EXPORT DWORD tz_get_active_builtin(void) {
    tz_ensure_init();
    return g_active_builtin_idx;
}

WASM_EXPORT DWORD tz_get_last_error(void) {
    tz_ensure_init();
    return g_last_error;
}

WASM_EXPORT void tz_set_last_error(DWORD err) {
    tz_ensure_init();
    g_last_error = err;
}

WASM_EXPORT void tz_reset_state(void) {
    tz_fill_dtzi_from_entry(&g_tz_builtins[0], &g_active_dtzi);
    g_active_builtin_idx = 0u;
    g_last_error = ERROR_SUCCESS;
    g_initialized = 1u;
    tz_zero(g_scratch, sizeof(g_scratch));
}

WASM_EXPORT BYTE *tz_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD tz_scratch_size(void) {
    return TZ_SCRATCH_SIZE;
}

WASM_EXPORT DWORD tz_sizeof_filetime(void) {
    return (DWORD)sizeof(FILETIME);
}

WASM_EXPORT DWORD tz_sizeof_systemtime(void) {
    return (DWORD)sizeof(SYSTEMTIME);
}

WASM_EXPORT DWORD tz_sizeof_tzi(void) {
    return (DWORD)sizeof(TIME_ZONE_INFORMATION);
}

WASM_EXPORT DWORD tz_sizeof_dtzi(void) {
    return (DWORD)sizeof(DYNAMIC_TIME_ZONE_INFORMATION);
}
