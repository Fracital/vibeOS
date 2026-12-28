/*
 * Modern Windows pdh.dll (Performance Data Helper) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       pdh.h    (PDH_HQUERY, PDH_HCOUNTER, PDH_COUNTER_PATH_ELEMENTS_A/W,
 *                 PDH_RAW_COUNTER, PDH_FMT_COUNTERVALUE, PDH_STATISTICS,
 *                 PDH_COUNTER_INFO_A/W, PDH_FMT_*, PDH_MIN_SCALE,
 *                 PDH_MAX_SCALE, PDH_VERSION, PdhOpenQuery[A/W/H],
 *                 PdhCloseQuery, PdhAddCounter[A/W], PdhAddEnglishCounter[A/W],
 *                 PdhAdd009Counter[A/W], PdhRemoveCounter,
 *                 PdhCollectQueryData, PdhCollectQueryDataWithTime,
 *                 PdhGetRawCounterValue, PdhGetFormattedCounterValue,
 *                 PdhFormatFromRawValue, PdhCalculateCounterFromRawValue,
 *                 PdhComputeCounterStatistics, PdhSetCounterScaleFactor,
 *                 PdhGetCounterTimeBase, PdhGetCounterInfo[A/W],
 *                 PdhParseCounterPath[A/W], PdhMakeCounterPath[A/W],
 *                 PdhParseInstanceName[A/W], PdhValidatePath[Ex][A/W],
 *                 PdhExpandWildCardPath[A/W], PdhExpandCounterPath[A/W],
 *                 PdhEnumObjects[A/W], PdhEnumObjectItems[A/W],
 *                 PdhEnumMachines[A/W], PdhLookupPerfNameByIndex[A/W],
 *                 PdhLookupPerfIndexByName[A/W], PdhConnectMachine[A/W],
 *                 PdhGetDllVersion, PdhIsRealTimeQuery,
 *                 PdhSetDefaultRealTimeDataSource, PdhVbIsGoodStatus)
 *       pdhmsg.h (PDH_CSTATUS_*, PDH_MORE_DATA, PDH_NO_DATA,
 *                 PDH_CALC_NEGATIVE_*, PDH_INVALID_HANDLE,
 *                 PDH_INVALID_ARGUMENT, PDH_INVALID_BUFFER,
 *                 PDH_INSUFFICIENT_BUFFER, PDH_INVALID_PATH,
 *                 PDH_MEMORY_ALLOCATION_FAILURE, PDH_STRING_NOT_FOUND,
 *                 PDH_DATA_SOURCE_IS_REAL_TIME, PDH_CANNOT_CONNECT_MACHINE,
 *                 PDH_RETRY, PDH_NO_MORE_DATA)
 *       winperf.h (PERF_COUNTER_RAWCOUNT[_HEX], PERF_COUNTER_LARGE_RAWCOUNT[_HEX],
 *                  PERF_COUNTER_COUNTER, PERF_COUNTER_BULK_COUNT,
 *                  PERF_COUNTER_TIMER[_INV], PERF_100NSEC_TIMER[_INV],
 *                  PERF_AVERAGE_TIMER, PERF_AVERAGE_BULK,
 *                  PERF_RAW_FRACTION, PERF_LARGE_RAW_FRACTION,
 *                  PERF_SAMPLE_FRACTION, PERF_ELAPSED_TIME)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/wmi/pdh.rs
 *         (counter path syntax [\\Machine]\Object[(Parent/Instance[#Index])]\Counter,
 *          standard objects Processor, Memory, System, Process,
 *          60-sample ring buffer history, note: repo defines PDH_INVALID_PATH
 *          as 0xC0000BC0 which is PDH_CSTATUS_BAD_COUNTERNAME in pdhmsg.h;
 *          this port uses real pdhmsg.h codes 0xC0000BC0 and 0xC0000BC4)
 *       src/nt/x86hle/win32ApiCatalog.ts
 *         (pdh export names)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef int32_t  LONG;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t DWORD_PTR;
typedef uint32_t UINT;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;
typedef int32_t  PDH_STATUS;
typedef DWORD    PDH_HQUERY;
typedef DWORD    PDH_HCOUNTER;
typedef DWORD    PDH_HLOG;

typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef void        *LPVOID;
typedef DWORD       *LPDWORD;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- PDH version and limits (pdh.h) ---- */

#define PDH_CVERSION_WIN50            0x0500u
#define PDH_VERSION                   (PDH_CVERSION_WIN50 + 0x0003u)

#define PDH_MAX_SCALE                 7
#define PDH_MIN_SCALE                 (-7)
#define PDH_DEFAULT_TIMEBASE          10000000LL /* 100ns ticks per second */

#define PDH_MAX_QUERIES               16u
#define PDH_MAX_COUNTERS_PER_QUERY    32u
#define PDH_MAX_COUNTERS_TOTAL        128u
#define PDH_HISTORY_LEN               60u

#define PDH_PATH_BUF_LEN              256u
#define PDH_NAME_BUF_LEN              64u
#define PDH_MAX_OBJECTS               12u
#define PDH_MAX_INSTANCES_PER_OBJ     16u
#define PDH_MAX_COUNTER_DEFS_PER_OBJ  16u
#define PDH_MAX_MACHINES              8u
#define PDH_SCRATCH_SIZE              16384u

/* ---- PDH status codes (pdhmsg.h) ---- */

#define ERROR_SUCCESS                 0x00000000
#define PDH_CSTATUS_VALID_DATA        0x00000000u
#define PDH_CSTATUS_NEW_DATA          0x00000001u

#define PDH_CSTATUS_NO_MACHINE        ((PDH_STATUS)0x800007D0u)
#define PDH_CSTATUS_NO_INSTANCE       ((PDH_STATUS)0x800007D1u)
#define PDH_MORE_DATA                 ((PDH_STATUS)0x800007D2u)
#define PDH_CSTATUS_ITEM_NOT_VALIDATED ((PDH_STATUS)0x800007D3u)
#define PDH_RETRY                     ((PDH_STATUS)0x800007D4u)
#define PDH_NO_DATA                   ((PDH_STATUS)0x800007D5u)
#define PDH_CALC_NEGATIVE_DENOMINATOR ((PDH_STATUS)0x800007D6u)
#define PDH_CALC_NEGATIVE_TIMEBASE    ((PDH_STATUS)0x800007D7u)
#define PDH_CALC_NEGATIVE_VALUE       ((PDH_STATUS)0x800007D8u)
#define PDH_DIALOG_CANCELLED          ((PDH_STATUS)0x800007D9u)

#define PDH_CSTATUS_NO_OBJECT         ((PDH_STATUS)0xC0000BB8u)
#define PDH_CSTATUS_NO_COUNTER        ((PDH_STATUS)0xC0000BB9u)
#define PDH_CSTATUS_INVALID_DATA      ((PDH_STATUS)0xC0000BBAu)
#define PDH_MEMORY_ALLOCATION_FAILURE ((PDH_STATUS)0xC0000BBBu)
#define PDH_INVALID_HANDLE            ((PDH_STATUS)0xC0000BBCu)
#define PDH_INVALID_ARGUMENT          ((PDH_STATUS)0xC0000BBDu)
#define PDH_FUNCTION_NOT_FOUND        ((PDH_STATUS)0xC0000BBEu)
#define PDH_CSTATUS_NO_COUNTERNAME    ((PDH_STATUS)0xC0000BBFu)
#define PDH_CSTATUS_BAD_COUNTERNAME   ((PDH_STATUS)0xC0000BC0u)
#define PDH_INVALID_BUFFER            ((PDH_STATUS)0xC0000BC1u)
#define PDH_INSUFFICIENT_BUFFER       ((PDH_STATUS)0xC0000BC2u)
#define PDH_CANNOT_CONNECT_MACHINE    ((PDH_STATUS)0xC0000BC3u)
#define PDH_INVALID_PATH              ((PDH_STATUS)0xC0000BC4u)
#define PDH_INVALID_INSTANCE          ((PDH_STATUS)0xC0000BC6u)
#define PDH_DATA_SOURCE_IS_LOG_FILE   ((PDH_STATUS)0xC0000BC7u)
#define PDH_DATA_SOURCE_IS_REAL_TIME  ((PDH_STATUS)0xC0000BC8u)
#define PDH_NOT_IMPLEMENTED           ((PDH_STATUS)0xC0000BCCu)
#define PDH_STRING_NOT_FOUND          ((PDH_STATUS)0xC0000BCDu)
#define PDH_NO_MORE_DATA              ((PDH_STATUS)0xC0000BD6u)

/* ---- PDH format flags (pdh.h) ---- */

#define PDH_FMT_RAW                   0x00000010u
#define PDH_FMT_ANSI                  0x00000020u
#define PDH_FMT_UNICODE               0x00000040u
#define PDH_FMT_LONG                  0x00000100u
#define PDH_FMT_DOUBLE                0x00000200u
#define PDH_FMT_LARGE                 0x00000400u
#define PDH_FMT_NOSCALE               0x00001000u
#define PDH_FMT_1000                  0x00002000u
#define PDH_FMT_NODATA                0x00004000u
#define PDH_FMT_NOCAP100              0x00008000u

#define PDH_PATH_WBEM_RESULT          0x00000001u
#define PDH_PATH_WBEM_INPUT           0x00000002u

#define DATA_SOURCE_REGISTRY          0x00000001u
#define DATA_SOURCE_LOGFILE           0x00000002u
#define DATA_SOURCE_WBEM              0x00000004u

#define PERF_DETAIL_NOVICE            100u
#define PERF_DETAIL_ADVANCED          200u
#define PERF_DETAIL_EXPERT            300u
#define PERF_DETAIL_WIZARD            400u

/* ---- winperf.h counter type constants ---- */

#define PERF_COUNTER_RAWCOUNT_HEX       0x00000000u
#define PERF_COUNTER_LARGE_RAWCOUNT_HEX 0x00000100u
#define PERF_COUNTER_RAWCOUNT           0x00010000u
#define PERF_COUNTER_LARGE_RAWCOUNT     0x00010100u
#define PERF_RAW_FRACTION               0x20020400u
#define PERF_LARGE_RAW_FRACTION         0x20020500u
#define PERF_COUNTER_COUNTER            0x10410400u
#define PERF_COUNTER_BULK_COUNT         0x10410500u
#define PERF_COUNTER_TIMER              0x20410500u
#define PERF_COUNTER_TIMER_INV          0x21410500u
#define PERF_100NSEC_TIMER              0x20510500u
#define PERF_100NSEC_TIMER_INV          0x21510500u
#define PERF_AVERAGE_TIMER              0x30020400u
#define PERF_AVERAGE_BULK               0x40020500u
#define PERF_SAMPLE_FRACTION            0x20C20400u
#define PERF_ELAPSED_TIME               0x30240500u

/* ---- Public Win32 structures (wasm32 ILP32 layout) ---- */

typedef struct {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} FILETIME;

typedef struct {
    LPSTR szMachineName;
    LPSTR szObjectName;
    LPSTR szInstanceName;
    LPSTR szParentInstance;
    DWORD dwInstanceIndex;
    LPSTR szCounterName;
} PDH_COUNTER_PATH_ELEMENTS_A;

typedef struct {
    LPWSTR szMachineName;
    LPWSTR szObjectName;
    LPWSTR szInstanceName;
    LPWSTR szParentInstance;
    DWORD  dwInstanceIndex;
    LPWSTR szCounterName;
} PDH_COUNTER_PATH_ELEMENTS_W;

typedef struct {
    DWORD    CStatus;
    FILETIME TimeStamp;
    LONGLONG FirstValue;
    LONGLONG SecondValue;
    DWORD    MultiCount;
} PDH_RAW_COUNTER;

typedef struct {
    DWORD CStatus;
    union {
        LONG     longValue;
        double   doubleValue;
        LONGLONG largeValue;
        LPCSTR   AnsiStringValue;
        LPCWSTR  WideStringValue;
    };
} PDH_FMT_COUNTERVALUE;

typedef struct {
    DWORD                dwFormat;
    DWORD                count;
    PDH_FMT_COUNTERVALUE min;
    PDH_FMT_COUNTERVALUE max;
    PDH_FMT_COUNTERVALUE mean;
} PDH_STATISTICS;

typedef struct {
    DWORD    dwLength;
    DWORD    dwType;
    DWORD    CVersion;
    DWORD    CStatus;
    LONG     lScale;
    LONG     lDefaultScale;
    DWORD_PTR dwUserData;
    DWORD_PTR dwQueryUserData;
    LPSTR    szFullPath;
    PDH_COUNTER_PATH_ELEMENTS_A CounterPath;
    LPSTR    szExplainText;
    DWORD    Data[1];
} PDH_COUNTER_INFO_A;

typedef struct {
    DWORD    dwLength;
    DWORD    dwType;
    DWORD    CVersion;
    DWORD    CStatus;
    LONG     lScale;
    LONG     lDefaultScale;
    DWORD_PTR dwUserData;
    DWORD_PTR dwQueryUserData;
    LPWSTR   szFullPath;
    PDH_COUNTER_PATH_ELEMENTS_W CounterPath;
    LPWSTR   szExplainText;
    DWORD    Data[1];
} PDH_COUNTER_INFO_W;

/* ---- Internal freestanding helpers ---- */

static void *pdh_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n > 0) {
        *d++ = *s++;
        n--;
    }
    return dst;
}

void *memcpy(void *dst, const void *src, size_t n) {
    return pdh_memcpy(dst, src, n);
}

static void pdh_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n > 0) {
        *p++ = 0;
        n--;
    }
}

static size_t pdh_strlen_a(const char *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static char pdh_tolower_a(char c) {
    if (c >= 'A' && c <= 'Z') return (char)(c + ('a' - 'A'));
    return c;
}

static int pdh_stricmp_a(const char *a, const char *b) {
    if (!a || !b) return (a == b) ? 0 : (a ? 1 : -1);
    while (*a && *b) {
        int da = (unsigned char)pdh_tolower_a(*a);
        int db = (unsigned char)pdh_tolower_a(*b);
        if (da != db) return da - db;
        a++;
        b++;
    }
    return (unsigned char)pdh_tolower_a(*a) - (unsigned char)pdh_tolower_a(*b);
}

static int pdh_is_space_a(char c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

static int pdh_is_digit_a(char c) {
    return c >= '0' && c <= '9';
}

static int pdh_copy_slice_a(char *dst, size_t cap, const char *src, size_t len) {
    size_t i;
    if (!dst || cap == 0) return FALSE;
    if (len >= cap) return FALSE;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
    dst[len] = '\0';
    return TRUE;
}

static int pdh_copy_str_a(char *dst, size_t cap, const char *src) {
    if (!src) {
        if (dst && cap > 0) dst[0] = '\0';
        return TRUE;
    }
    return pdh_copy_slice_a(dst, cap, src, pdh_strlen_a(src));
}

static size_t pdh_w_to_a(const WCHAR *src, char *dst, size_t cap) {
    size_t i = 0;
    if (!dst || cap == 0) return 0;
    if (!src) {
        dst[0] = '\0';
        return 0;
    }
    while (src[i] != 0 && i + 1 < cap) {
        WCHAR ch = src[i];
        dst[i] = (ch < 128u) ? (char)ch : '?';
        i++;
    }
    dst[i] = '\0';
    return i;
}

static size_t pdh_a_to_w(const char *src, WCHAR *dst, size_t cap) {
    size_t i = 0;
    if (!dst || cap == 0) return 0;
    if (!src) {
        dst[0] = 0;
        return 0;
    }
    while (src[i] != '\0' && i + 1 < cap) {
        dst[i] = (WCHAR)(unsigned char)src[i];
        i++;
    }
    dst[i] = 0;
    return i;
}

static int pdh_has_wildcard_a(const char *s) {
    if (!s) return FALSE;
    while (*s) {
        if (*s == '*' || *s == '?') return TRUE;
        s++;
    }
    return FALSE;
}

/* Case-insensitive glob match supporting '*' and '?'. */
static int pdh_glob_match_a(const char *pat, const char *str) {
    const char *star_pat = NULL;
    const char *star_str = NULL;
    if (!pat || !str) return FALSE;
    while (*str) {
        if (*pat == '*') {
            star_pat = pat++;
            star_str = str;
        } else if (*pat == '?' || pdh_tolower_a(*pat) == pdh_tolower_a(*str)) {
            pat++;
            str++;
        } else if (star_pat) {
            pat = star_pat + 1;
            str = ++star_str;
        } else {
            return FALSE;
        }
    }
    while (*pat == '*') pat++;
    return (*pat == '\0') ? TRUE : FALSE;
}

static double pdh_pow10(int exp) {
    double r = 1.0;
    int e = exp;
    if (e < 0) {
        e = -e;
        while (e > 0) {
            r *= 10.0;
            e--;
        }
        return 1.0 / r;
    }
    while (e > 0) {
        r *= 10.0;
        e--;
    }
    return r;
}

static double pdh_round_d(double x) {
    if (x >= 0.0) return (double)(LONGLONG)(x + 0.5);
    return (double)(LONGLONG)(x - 0.5);
}

static LONGLONG pdh_filetime_to_i64(FILETIME ft) {
    ULONGLONG v = ((ULONGLONG)ft.dwHighDateTime << 32) | (ULONGLONG)ft.dwLowDateTime;
    return (LONGLONG)v;
}

static FILETIME pdh_i64_to_filetime(LONGLONG v) {
    FILETIME ft;
    ULONGLONG u = (ULONGLONG)v;
    ft.dwLowDateTime = (DWORD)(u & 0xFFFFFFFFu);
    ft.dwHighDateTime = (DWORD)(u >> 32);
    return ft;
}

static size_t pdh_u32_to_str(DWORD v, char *buf, size_t cap) {
    char tmp[16];
    size_t n = 0;
    size_t i;
    if (!buf || cap == 0) return 0;
    if (v == 0) {
        if (cap < 2) return 0;
        buf[0] = '0';
        buf[1] = '\0';
        return 1;
    }
    while (v > 0 && n < sizeof(tmp)) {
        tmp[n++] = (char)('0' + (v % 10u));
        v /= 10u;
    }
    if (n + 1 > cap) return 0;
    for (i = 0; i < n; i++) {
        buf[i] = tmp[n - 1 - i];
    }
    buf[n] = '\0';
    return n;
}

static int pdh_parse_u32_slice(const char *s, size_t len, DWORD *out) {
    size_t i;
    DWORD val = 0;
    if (!s || len == 0 || !out) return FALSE;
    for (i = 0; i < len; i++) {
        DWORD d;
        if (!pdh_is_digit_a(s[i])) return FALSE;
        d = (DWORD)(s[i] - '0');
        if (val > (0xFFFFFFFFu - d) / 10u) return FALSE;
        val = val * 10u + d;
    }
    *out = val;
    return TRUE;
}

static int pdh_ends_with_exe_ci(const char *s) {
    size_t n = pdh_strlen_a(s);
    if (n < 4) return FALSE;
    return pdh_tolower_a(s[n - 4]) == '.' &&
           pdh_tolower_a(s[n - 3]) == 'e' &&
           pdh_tolower_a(s[n - 2]) == 'x' &&
           pdh_tolower_a(s[n - 1]) == 'e';
}

/* ---- Parsed counter path representation ---- */

typedef struct {
    int   has_machine;
    int   has_instance;
    int   has_parent;
    int   has_index;
    DWORD instance_index;
    char  machine[PDH_NAME_BUF_LEN];
    char  object[PDH_NAME_BUF_LEN];
    char  parent[PDH_NAME_BUF_LEN];
    char  instance[PDH_NAME_BUF_LEN];
    char  counter[PDH_NAME_BUF_LEN];
} PDH_PARSED_PATH;

static PDH_STATUS pdh_parse_path_internal(const char *raw, PDH_PARSED_PATH *out) {
    const char *p;
    const char *end;
    const char *rest;
    const char *sep;
    const char *lparen;
    const char *rparen;
    int paren_depth;
    size_t obj_len;
    size_t ctr_len;

    if (!raw || !out) return PDH_INVALID_ARGUMENT;
    pdh_zero(out, sizeof(*out));

    p = raw;
    end = p + pdh_strlen_a(raw);
    while (p < end && pdh_is_space_a(*p)) p++;
    while (end > p && pdh_is_space_a(end[-1])) end--;
    if (p == end) return PDH_INVALID_PATH;

    if (*p != '\\') return PDH_INVALID_PATH;

    if (p + 1 < end && p[1] == '\\') {
        const char *mstart = p + 2;
        const char *mslash = mstart;
        size_t mlen;
        while (mslash < end && *mslash != '\\') mslash++;
        if (mslash == end) return PDH_INVALID_PATH;
        mlen = (size_t)(mslash - mstart);
        while (mlen > 0 && pdh_is_space_a(mstart[mlen - 1])) mlen--;
        while (mlen > 0 && pdh_is_space_a(*mstart)) { mstart++; mlen--; }
        if (mlen == 0) return PDH_INVALID_PATH;
        if (!pdh_copy_slice_a(out->machine, sizeof(out->machine), mstart, mlen)) {
            return PDH_INSUFFICIENT_BUFFER;
        }
        out->has_machine = TRUE;
        rest = mslash + 1;
    } else {
        rest = p + 1;
    }

    if (rest >= end) return PDH_INVALID_PATH;

    /* Find separator between Object[(Instance)] and Counter outside parens. */
    paren_depth = 0;
    sep = NULL;
    for (p = rest; p < end; p++) {
        if (*p == '(') {
            paren_depth++;
        } else if (*p == ')') {
            if (paren_depth == 0) return PDH_INVALID_PATH;
            paren_depth--;
        } else if (*p == '\\' && paren_depth == 0) {
            sep = p;
            break;
        }
    }
    if (!sep || paren_depth != 0) return PDH_INVALID_PATH;

    {
        const char *ostart = rest;
        const char *oend = sep;
        const char *cstart = sep + 1;
        const char *cend = end;

        while (ostart < oend && pdh_is_space_a(*ostart)) ostart++;
        while (oend > ostart && pdh_is_space_a(oend[-1])) oend--;
        while (cstart < cend && pdh_is_space_a(*cstart)) cstart++;
        while (cend > cstart && pdh_is_space_a(cend[-1])) cend--;

        obj_len = (size_t)(oend - ostart);
        ctr_len = (size_t)(cend - cstart);
        if (obj_len == 0 || ctr_len == 0) return PDH_INVALID_PATH;
        if (!pdh_copy_slice_a(out->counter, sizeof(out->counter), cstart, ctr_len)) {
            return PDH_INSUFFICIENT_BUFFER;
        }

        /* Reject extra unparenthesized backslash inside counter segment. */
        lparen = NULL;
        for (p = ostart; p < oend; p++) {
            if (*p == '(') {
                lparen = p;
                break;
            }
        }
        if (lparen) {
            const char *istart;
            const char *iend;
            const char *slash = NULL;
            const char *hash = NULL;
            size_t oname_len;

            rparen = oend - 1;
            if (*rparen != ')') return PDH_INVALID_PATH;

            oname_len = (size_t)(lparen - ostart);
            while (oname_len > 0 && pdh_is_space_a(ostart[oname_len - 1])) oname_len--;
            if (oname_len == 0) return PDH_INVALID_PATH;
            if (!pdh_copy_slice_a(out->object, sizeof(out->object), ostart, oname_len)) {
                return PDH_INSUFFICIENT_BUFFER;
            }

            istart = lparen + 1;
            iend = rparen;
            if (istart >= iend) return PDH_INVALID_PATH;

            for (p = istart; p < iend; p++) {
                if (*p == '/') {
                    slash = p;
                    break;
                }
            }
            if (slash) {
                size_t plen = (size_t)(slash - istart);
                if (plen == 0) return PDH_INVALID_PATH;
                if (!pdh_copy_slice_a(out->parent, sizeof(out->parent), istart, plen)) {
                    return PDH_INSUFFICIENT_BUFFER;
                }
                out->has_parent = TRUE;
                istart = slash + 1;
            }

            for (p = iend; p > istart; p--) {
                if (p[-1] == '#') {
                    hash = p - 1;
                    break;
                }
            }
            if (hash) {
                size_t idx_len = (size_t)(iend - (hash + 1));
                DWORD idx = 0;
                if (!pdh_parse_u32_slice(hash + 1, idx_len, &idx)) {
                    return PDH_INVALID_PATH;
                }
                out->has_index = TRUE;
                out->instance_index = idx;
                iend = hash;
            }

            if (istart >= iend) return PDH_INVALID_PATH;
            if (!pdh_copy_slice_a(out->instance, sizeof(out->instance), istart, (size_t)(iend - istart))) {
                return PDH_INSUFFICIENT_BUFFER;
            }
            out->has_instance = TRUE;
        } else {
            if (!pdh_copy_slice_a(out->object, sizeof(out->object), ostart, obj_len)) {
                return PDH_INSUFFICIENT_BUFFER;
            }
        }
    }

    return ERROR_SUCCESS;
}

static PDH_STATUS pdh_format_path_internal(const PDH_PARSED_PATH *parsed, char *out, size_t cap, size_t *out_len) {
    char idx_buf[16];
    size_t pos = 0;
    size_t n;

    if (!parsed || !parsed->object[0] || !parsed->counter[0]) {
        return PDH_INVALID_ARGUMENT;
    }

    /* Compute required length (including NUL). */
    n = 0;
    if (parsed->has_machine && parsed->machine[0]) {
        n += 2 + pdh_strlen_a(parsed->machine);
    }
    n += 1 + pdh_strlen_a(parsed->object);
    if (parsed->has_instance && parsed->instance[0]) {
        n += 1;
        if (parsed->has_parent && parsed->parent[0]) {
            n += pdh_strlen_a(parsed->parent) + 1;
        }
        n += pdh_strlen_a(parsed->instance);
        if (parsed->has_index || parsed->instance_index > 0) {
            n += 1 + pdh_u32_to_str(parsed->instance_index, idx_buf, sizeof(idx_buf));
        }
        n += 1;
    }
    n += 1 + pdh_strlen_a(parsed->counter);

    if (out_len) *out_len = n + 1;
    if (!out || cap < n + 1) return PDH_MORE_DATA;

    if (parsed->has_machine && parsed->machine[0]) {
        size_t mlen = pdh_strlen_a(parsed->machine);
        size_t i;
        out[pos++] = '\\';
        out[pos++] = '\\';
        for (i = 0; i < mlen; i++) out[pos++] = parsed->machine[i];
    }
    out[pos++] = '\\';
    {
        size_t olen = pdh_strlen_a(parsed->object);
        size_t i;
        for (i = 0; i < olen; i++) out[pos++] = parsed->object[i];
    }
    if (parsed->has_instance && parsed->instance[0]) {
        out[pos++] = '(';
        if (parsed->has_parent && parsed->parent[0]) {
            size_t plen = pdh_strlen_a(parsed->parent);
            size_t i;
            for (i = 0; i < plen; i++) out[pos++] = parsed->parent[i];
            out[pos++] = '/';
        }
        {
            size_t ilen = pdh_strlen_a(parsed->instance);
            size_t i;
            for (i = 0; i < ilen; i++) out[pos++] = parsed->instance[i];
        }
        if (parsed->has_index || parsed->instance_index > 0) {
            size_t dlen = pdh_u32_to_str(parsed->instance_index, idx_buf, sizeof(idx_buf));
            size_t i;
            out[pos++] = '#';
            for (i = 0; i < dlen; i++) out[pos++] = idx_buf[i];
        }
        out[pos++] = ')';
    }
    out[pos++] = '\\';
    {
        size_t clen = pdh_strlen_a(parsed->counter);
        size_t i;
        for (i = 0; i < clen; i++) out[pos++] = parsed->counter[i];
    }
    out[pos] = '\0';
    return ERROR_SUCCESS;
}

/* ---- Registered object/instance/counter catalog (real static table) ---- */

typedef struct {
    DWORD    index;
    const char *name;
    DWORD    type;
    LONG     default_scale;
    LONGLONG base_first;
    LONGLONG base_second;
    LONGLONG step_first;
    LONGLONG step_second;
    const char *explain;
} PDH_COUNTER_DEF;

typedef struct {
    const char *parent;
    const char *instance;
    DWORD       index;
} PDH_INSTANCE_DEF;

typedef struct {
    DWORD index;
    const char *name;
    DWORD detail_level;
    DWORD instance_count;
    DWORD counter_count;
    PDH_INSTANCE_DEF instances[PDH_MAX_INSTANCES_PER_OBJ];
    PDH_COUNTER_DEF  counters[PDH_MAX_COUNTER_DEFS_PER_OBJ];
} PDH_OBJECT_DEF;

typedef struct {
    DWORD index;
    const char *name;
} PDH_STRING_INDEX;

static const PDH_STRING_INDEX g_perf_strings[] = {
    { 2,   "System" },
    { 4,   "Memory" },
    { 6,   "% Processor Time" },
    { 24,  "Available Bytes" },
    { 142, "% Idle Time" },
    { 144, "% User Time" },
    { 146, "% Privileged Time" },
    { 148, "Context Switches/sec" },
    { 150, "System Calls/sec" },
    { 180, "Working Set" },
    { 186, "Private Bytes" },
    { 188, "Virtual Bytes" },
    { 230, "Process" },
    { 234, "LogicalDisk" },
    { 238, "Processor" },
    { 248, "Processes" },
    { 250, "Threads" },
    { 510, "Network Interface" },
    { 674, "System Up Time" },
    { 680, "Thread Count" },
    { 784, "ID Process" },
    { 952, "Handle Count" },
    { 1380, "Available KBytes" },
    { 1382, "Available MBytes" },
    { 1406, "Committed Bytes" },
    { 1408, "Commit Limit" },
    { 1410, "% Committed Bytes In Use" },
    { 1412, "Pool Paged Bytes" },
    { 1414, "Pool Nonpaged Bytes" },
    { 208, "Avg. Disk sec/Transfer" },
    { 210, "Disk Transfers/sec" },
    { 212, "Disk Bytes/sec" },
    { 262, "Bytes Total/sec" },
    { 264, "Packets/sec" },
};

#define PDH_PERF_STRING_COUNT (sizeof(g_perf_strings) / sizeof(g_perf_strings[0]))

static PDH_OBJECT_DEF g_objects[PDH_MAX_OBJECTS];
static DWORD g_object_count = 0;
static char g_machines[PDH_MAX_MACHINES][PDH_NAME_BUF_LEN];
static DWORD g_machine_count = 0;
static DWORD g_default_data_source = DATA_SOURCE_REGISTRY;
static int g_initialized = 0;

/* ---- Query and counter pools ---- */

typedef struct {
    int             in_use;
    PDH_HQUERY      query_handle;
    DWORD           gen;
    DWORD           type;
    LONG            scale;
    LONG            default_scale;
    LONGLONG        time_base;
    DWORD_PTR       user_data;
    int             has_override;
    int             has_prev;
    int             has_curr;
    PDH_RAW_COUNTER prev_raw;
    PDH_RAW_COUNTER curr_raw;
    LONGLONG        sample_step;
    DWORD           sample_count;
    DWORD           obj_idx;
    DWORD           ctr_idx;
    double          history[PDH_HISTORY_LEN];
    DWORD           history_head;
    DWORD           history_len;
    PDH_PARSED_PATH parsed;
    char            full_path[PDH_PATH_BUF_LEN];
} PDH_COUNTER_SLOT;

typedef struct {
    int       in_use;
    DWORD     gen;
    DWORD_PTR user_data;
    DWORD     collect_count;
    LONGLONG  last_timestamp_100ns;
} PDH_QUERY_SLOT;

static PDH_QUERY_SLOT   g_queries[PDH_MAX_QUERIES];
static PDH_COUNTER_SLOT g_counters[PDH_MAX_COUNTERS_TOTAL];
static DWORD g_next_gen = 1u;
static BYTE  g_scratch[PDH_SCRATCH_SIZE];

static void pdh_add_default_machine(const char *name) {
    if (g_machine_count < PDH_MAX_MACHINES) {
        pdh_copy_str_a(g_machines[g_machine_count], PDH_NAME_BUF_LEN, name);
        g_machine_count++;
    }
}

static void pdh_seed_catalog(void) {
    PDH_OBJECT_DEF *o;

    g_object_count = 0;
    g_machine_count = 0;
    pdh_zero(g_objects, sizeof(g_objects));
    pdh_zero(g_machines, sizeof(g_machines));

    pdh_add_default_machine("VIBEOS-PC");
    pdh_add_default_machine("LOCALHOST");

    /* 0: Processor */
    o = &g_objects[g_object_count++];
    o->index = 238u;
    o->name = "Processor";
    o->detail_level = PERF_DETAIL_NOVICE;
    o->instances[0] = (PDH_INSTANCE_DEF){ NULL, "_Total", 0 };
    o->instances[1] = (PDH_INSTANCE_DEF){ NULL, "0", 0 };
    o->instances[2] = (PDH_INSTANCE_DEF){ NULL, "1", 0 };
    o->instance_count = 3;
    o->counters[0] = (PDH_COUNTER_DEF){ 6u,   "% Processor Time", PERF_100NSEC_TIMER_INV, 0, 7500000LL, 10000000LL, 7500000LL, 10000000LL, "Percentage of elapsed time the processor executes a non-idle thread." };
    o->counters[1] = (PDH_COUNTER_DEF){ 142u, "% Idle Time",      PERF_100NSEC_TIMER,     0, 7500000LL, 10000000LL, 7500000LL, 10000000LL, "Percentage of time the processor is idle." };
    o->counters[2] = (PDH_COUNTER_DEF){ 144u, "% User Time",      PERF_100NSEC_TIMER,     0, 1750000LL, 10000000LL, 1750000LL, 10000000LL, "Percentage of elapsed time spent in user mode." };
    o->counters[3] = (PDH_COUNTER_DEF){ 146u, "% Privileged Time",PERF_100NSEC_TIMER,     0, 750000LL,  10000000LL, 750000LL,  10000000LL, "Percentage of elapsed time spent in kernel mode." };
    o->counter_count = 4;

    /* 1: Memory */
    o = &g_objects[g_object_count++];
    o->index = 4u;
    o->name = "Memory";
    o->detail_level = PERF_DETAIL_NOVICE;
    o->instance_count = 0;
    o->counters[0] = (PDH_COUNTER_DEF){ 1382u, "Available MBytes",          PERF_COUNTER_LARGE_RAWCOUNT, 0, 3072LL, 0LL, 0LL, 0LL, "Physical memory immediately available in megabytes." };
    o->counters[1] = (PDH_COUNTER_DEF){ 1380u, "Available KBytes",          PERF_COUNTER_LARGE_RAWCOUNT, 0, 3145728LL, 0LL, 0LL, 0LL, "Physical memory immediately available in kilobytes." };
    o->counters[2] = (PDH_COUNTER_DEF){ 24u,   "Available Bytes",           PERF_COUNTER_LARGE_RAWCOUNT, 0, 3221225472LL, 0LL, 0LL, 0LL, "Physical memory immediately available in bytes." };
    o->counters[3] = (PDH_COUNTER_DEF){ 1406u, "Committed Bytes",           PERF_COUNTER_LARGE_RAWCOUNT, 0, 1073741824LL, 0LL, 0LL, 0LL, "Committed virtual memory in bytes." };
    o->counters[4] = (PDH_COUNTER_DEF){ 1408u, "Commit Limit",              PERF_COUNTER_LARGE_RAWCOUNT, 0, 4294967296LL, 0LL, 0LL, 0LL, "Total virtual memory that can be committed." };
    o->counters[5] = (PDH_COUNTER_DEF){ 1410u, "% Committed Bytes In Use",  PERF_LARGE_RAW_FRACTION,     0, 1073741824LL, 4294967296LL, 0LL, 0LL, "Ratio of committed bytes to commit limit." };
    o->counters[6] = (PDH_COUNTER_DEF){ 1412u, "Pool Paged Bytes",          PERF_COUNTER_LARGE_RAWCOUNT, 0, 134217728LL, 0LL, 0LL, 0LL, "Size of the paged pool in bytes." };
    o->counters[7] = (PDH_COUNTER_DEF){ 1414u, "Pool Nonpaged Bytes",       PERF_COUNTER_LARGE_RAWCOUNT, 0, 67108864LL, 0LL, 0LL, 0LL, "Size of the nonpaged pool in bytes." };
    o->counter_count = 8;

    /* 2: System */
    o = &g_objects[g_object_count++];
    o->index = 2u;
    o->name = "System";
    o->detail_level = PERF_DETAIL_NOVICE;
    o->instance_count = 0;
    o->counters[0] = (PDH_COUNTER_DEF){ 248u, "Processes",            PERF_COUNTER_RAWCOUNT, 0, 4LL, 0LL, 0LL, 0LL, "Number of processes currently running." };
    o->counters[1] = (PDH_COUNTER_DEF){ 250u, "Threads",              PERF_COUNTER_RAWCOUNT, 0, 32LL, 0LL, 0LL, 0LL, "Number of threads currently running." };
    o->counters[2] = (PDH_COUNTER_DEF){ 674u, "System Up Time",       PERF_ELAPSED_TIME,     0, 0LL, 10000000LL, 0LL, 0LL, "Elapsed time since boot in seconds." };
    o->counters[3] = (PDH_COUNTER_DEF){ 148u, "Context Switches/sec", PERF_COUNTER_COUNTER,  0, 0LL, 0LL, 4200LL, 10000000LL, "Combined rate of thread context switches per second." };
    o->counters[4] = (PDH_COUNTER_DEF){ 150u, "System Calls/sec",     PERF_COUNTER_COUNTER,  0, 0LL, 0LL, 18500LL, 10000000LL, "Combined rate of calls to system service routines." };
    o->counter_count = 5;

    /* 3: Process */
    o = &g_objects[g_object_count++];
    o->index = 230u;
    o->name = "Process";
    o->detail_level = PERF_DETAIL_NOVICE;
    o->instances[0] = (PDH_INSTANCE_DEF){ NULL, "_Total", 0 };
    o->instances[1] = (PDH_INSTANCE_DEF){ NULL, "Idle", 0 };
    o->instances[2] = (PDH_INSTANCE_DEF){ NULL, "System", 0 };
    o->instances[3] = (PDH_INSTANCE_DEF){ NULL, "explorer", 0 };
    o->instances[4] = (PDH_INSTANCE_DEF){ NULL, "svchost", 0 };
    o->instances[5] = (PDH_INSTANCE_DEF){ NULL, "svchost", 1 };
    o->instance_count = 6;
    o->counters[0] = (PDH_COUNTER_DEF){ 180u, "Working Set",       PERF_COUNTER_LARGE_RAWCOUNT, 0, 67108864LL, 0LL, 0LL, 0LL, "Current working set size in bytes." };
    o->counters[1] = (PDH_COUNTER_DEF){ 186u, "Private Bytes",     PERF_COUNTER_LARGE_RAWCOUNT, 0, 50331648LL, 0LL, 0LL, 0LL, "Current private bytes allocated by this process." };
    o->counters[2] = (PDH_COUNTER_DEF){ 188u, "Virtual Bytes",     PERF_COUNTER_LARGE_RAWCOUNT, 0, 268435456LL, 0LL, 0LL, 0LL, "Current size of virtual address space in bytes." };
    o->counters[3] = (PDH_COUNTER_DEF){ 952u, "Handle Count",      PERF_COUNTER_RAWCOUNT,       0, 256LL, 0LL, 0LL, 0LL, "Total number of handles currently open." };
    o->counters[4] = (PDH_COUNTER_DEF){ 680u, "Thread Count",      PERF_COUNTER_RAWCOUNT,       0, 8LL, 0LL, 0LL, 0LL, "Number of active threads in this process." };
    o->counters[5] = (PDH_COUNTER_DEF){ 6u,   "% Processor Time",  PERF_100NSEC_TIMER,          0, 200000LL, 10000000LL, 200000LL, 10000000LL, "Percentage of elapsed time this process used the CPU." };
    o->counters[6] = (PDH_COUNTER_DEF){ 784u, "ID Process",        PERF_COUNTER_RAWCOUNT,       0, 1024LL, 0LL, 0LL, 0LL, "Unique identifier of this process." };
    o->counter_count = 7;

    /* 4: LogicalDisk */
    o = &g_objects[g_object_count++];
    o->index = 234u;
    o->name = "LogicalDisk";
    o->detail_level = PERF_DETAIL_ADVANCED;
    o->instances[0] = (PDH_INSTANCE_DEF){ NULL, "_Total", 0 };
    o->instances[1] = (PDH_INSTANCE_DEF){ NULL, "C:", 0 };
    o->instances[2] = (PDH_INSTANCE_DEF){ "Harddisk0", "Partition0", 0 };
    o->instance_count = 3;
    o->counters[0] = (PDH_COUNTER_DEF){ 210u, "Disk Transfers/sec",    PERF_COUNTER_COUNTER,    0, 0LL, 0LL, 120LL, 10000000LL, "Rate of read and write operations on the disk." };
    o->counters[1] = (PDH_COUNTER_DEF){ 212u, "Disk Bytes/sec",        PERF_COUNTER_BULK_COUNT, 0, 0LL, 0LL, 491520LL, 10000000LL, "Rate bytes are transferred to or from the disk." };
    o->counters[2] = (PDH_COUNTER_DEF){ 208u, "Avg. Disk sec/Transfer",PERF_AVERAGE_TIMER,      0, 0LL, 0LL, 12000LL, 120LL, "Average time in seconds of a disk transfer." };
    o->counter_count = 3;

    /* 5: Network Interface */
    o = &g_objects[g_object_count++];
    o->index = 510u;
    o->name = "Network Interface";
    o->detail_level = PERF_DETAIL_ADVANCED;
    o->instances[0] = (PDH_INSTANCE_DEF){ NULL, "VirtIO Ethernet", 0 };
    o->instance_count = 1;
    o->counters[0] = (PDH_COUNTER_DEF){ 262u, "Bytes Total/sec", PERF_COUNTER_BULK_COUNT, 0, 0LL, 0LL, 65536LL, 10000000LL, "Rate bytes are sent and received over the interface." };
    o->counters[1] = (PDH_COUNTER_DEF){ 264u, "Packets/sec",     PERF_COUNTER_COUNTER,    0, 0LL, 0LL, 64LL, 10000000LL, "Rate packets are sent and received over the interface." };
    o->counter_count = 2;
}

static void pdh_ensure_init(void) {
    if (!g_initialized) {
        pdh_zero(g_queries, sizeof(g_queries));
        pdh_zero(g_counters, sizeof(g_counters));
        g_next_gen = 1u;
        g_default_data_source = DATA_SOURCE_REGISTRY;
        pdh_seed_catalog();
        g_initialized = 1;
    }
}

/* ---- Handle encoding: (gen << 8) | (slot_index + 1) ---- */

static PDH_HQUERY pdh_make_query_handle(DWORD idx, DWORD gen) {
    return ((gen & 0x00FFFFFFu) << 8) | ((idx + 1u) & 0xFFu);
}

static PDH_HCOUNTER pdh_make_counter_handle(DWORD idx, DWORD gen) {
    return 0x40000000u | ((gen & 0x003FFFFFu) << 8) | ((idx + 1u) & 0xFFu);
}

static PDH_QUERY_SLOT *pdh_lookup_query(PDH_HQUERY h) {
    DWORD idx;
    DWORD gen;
    if (h == 0 || (h & 0x40000000u) != 0) return NULL;
    idx = (h & 0xFFu);
    if (idx == 0 || idx > PDH_MAX_QUERIES) return NULL;
    idx--;
    gen = (h >> 8) & 0x00FFFFFFu;
    if (!g_queries[idx].in_use || g_queries[idx].gen != gen) return NULL;
    return &g_queries[idx];
}

static PDH_COUNTER_SLOT *pdh_lookup_counter(PDH_HCOUNTER h) {
    DWORD idx;
    DWORD gen;
    if (h == 0 || (h & 0x40000000u) == 0) return NULL;
    idx = (h & 0xFFu);
    if (idx == 0 || idx > PDH_MAX_COUNTERS_TOTAL) return NULL;
    idx--;
    gen = (h >> 8) & 0x003FFFFFu;
    if (!g_counters[idx].in_use || g_counters[idx].gen != gen) return NULL;
    return &g_counters[idx];
}

static int pdh_find_object(const char *name, DWORD *out_idx) {
    DWORD i;
    for (i = 0; i < g_object_count; i++) {
        if (pdh_stricmp_a(g_objects[i].name, name) == 0) {
            if (out_idx) *out_idx = i;
            return TRUE;
        }
    }
    return FALSE;
}

static int pdh_find_counter_def(DWORD obj_idx, const char *name, DWORD *out_ctr_idx) {
    DWORD i;
    const PDH_OBJECT_DEF *o;
    if (obj_idx >= g_object_count) return FALSE;
    o = &g_objects[obj_idx];
    for (i = 0; i < o->counter_count; i++) {
        if (pdh_stricmp_a(o->counters[i].name, name) == 0) {
            if (out_ctr_idx) *out_ctr_idx = i;
            return TRUE;
        }
    }
    return FALSE;
}

static int pdh_match_instance(const PDH_OBJECT_DEF *o, const PDH_PARSED_PATH *parsed) {
    DWORD i;
    if (o->instance_count == 0) {
        return (!parsed->has_instance) ? TRUE : FALSE;
    }
    if (!parsed->has_instance) return FALSE;
    for (i = 0; i < o->instance_count; i++) {
        const PDH_INSTANCE_DEF *inst = &o->instances[i];
        int name_ok = (pdh_stricmp_a(inst->instance, parsed->instance) == 0);
        if (!name_ok && pdh_ends_with_exe_ci(parsed->instance)) {
            char stripped[PDH_NAME_BUF_LEN];
            size_t len = pdh_strlen_a(parsed->instance) - 4;
            pdh_copy_slice_a(stripped, sizeof(stripped), parsed->instance, len);
            name_ok = (pdh_stricmp_a(inst->instance, stripped) == 0);
        }
        if (!name_ok) continue;
        if (parsed->has_parent) {
            if (!inst->parent || pdh_stricmp_a(inst->parent, parsed->parent) != 0) continue;
        }
        if (parsed->has_index) {
            if (inst->index != parsed->instance_index) continue;
        }
        return TRUE;
    }
    return FALSE;
}

/* ---- Core raw-value math (winperf.h formulas) ---- */

static PDH_STATUS pdh_calc_value(
    DWORD dwType,
    LONG lScale,
    DWORD dwFormat,
    LONGLONG TimeBase,
    const PDH_RAW_COUNTER *pRaw1,
    const PDH_RAW_COUNTER *pRaw2,
    double *out_val
) {
    double raw_val = 0.0;
    double tb;
    LONGLONG t1, t2, dt;
    LONGLONG n1, n2, dn;
    LONGLONG d1, d2, dd;
    int need_two = FALSE;
    int cap_100 = FALSE;
    PDH_STATUS status = ERROR_SUCCESS;

    if (!pRaw1 || !out_val) return PDH_INVALID_ARGUMENT;
    if (pRaw1->CStatus != PDH_CSTATUS_VALID_DATA && pRaw1->CStatus != PDH_CSTATUS_NEW_DATA) {
        return PDH_CSTATUS_INVALID_DATA;
    }

    tb = (TimeBase > 0) ? (double)TimeBase : (double)PDH_DEFAULT_TIMEBASE;
    n1 = pRaw1->FirstValue;
    d1 = pRaw1->SecondValue;
    t1 = pdh_filetime_to_i64(pRaw1->TimeStamp);

    n2 = pRaw2 ? pRaw2->FirstValue : 0;
    d2 = pRaw2 ? pRaw2->SecondValue : 0;
    t2 = pRaw2 ? pdh_filetime_to_i64(pRaw2->TimeStamp) : 0;

    switch (dwType) {
        case PERF_COUNTER_RAWCOUNT:
        case PERF_COUNTER_LARGE_RAWCOUNT:
        case PERF_COUNTER_RAWCOUNT_HEX:
        case PERF_COUNTER_LARGE_RAWCOUNT_HEX:
            raw_val = (double)n1;
            break;

        case PERF_RAW_FRACTION:
        case PERF_LARGE_RAW_FRACTION:
            if (d1 == 0) return PDH_CALC_NEGATIVE_DENOMINATOR;
            if (d1 < 0) return PDH_CALC_NEGATIVE_DENOMINATOR;
            raw_val = 100.0 * ((double)n1 / (double)d1);
            cap_100 = TRUE;
            break;

        case PERF_ELAPSED_TIME:
            if (tb <= 0.0) return PDH_CALC_NEGATIVE_TIMEBASE;
            if (d1 > 0) {
                /* When caller supplies object clock in SecondValue, use it. */
                raw_val = (double)(d1 - n1) / tb;
            } else {
                raw_val = (double)(t1 - n1) / tb;
            }
            if (raw_val < 0.0) return PDH_CALC_NEGATIVE_VALUE;
            break;

        case PERF_COUNTER_COUNTER:
        case PERF_COUNTER_BULK_COUNT:
            need_two = TRUE;
            if (!pRaw2) return PDH_NO_DATA;
            if (pRaw2->CStatus != PDH_CSTATUS_VALID_DATA && pRaw2->CStatus != PDH_CSTATUS_NEW_DATA) {
                return PDH_CSTATUS_INVALID_DATA;
            }
            dn = n1 - n2;
            dt = t1 - t2;
            if (dn < 0) return PDH_CALC_NEGATIVE_VALUE;
            if (dt <= 0) return PDH_CALC_NEGATIVE_DENOMINATOR;
            if (tb <= 0.0) return PDH_CALC_NEGATIVE_TIMEBASE;
            raw_val = (double)dn / ((double)dt / tb);
            break;

        case PERF_COUNTER_TIMER:
        case PERF_100NSEC_TIMER:
            need_two = TRUE;
            if (!pRaw2) return PDH_NO_DATA;
            if (pRaw2->CStatus != PDH_CSTATUS_VALID_DATA && pRaw2->CStatus != PDH_CSTATUS_NEW_DATA) {
                return PDH_CSTATUS_INVALID_DATA;
            }
            dn = n1 - n2;
            dt = (dwType == PERF_100NSEC_TIMER) ? (t1 - t2) : (d1 - d2);
            if (dt == 0 && dwType == PERF_COUNTER_TIMER) dt = t1 - t2;
            if (dn < 0) return PDH_CALC_NEGATIVE_VALUE;
            if (dt <= 0) return PDH_CALC_NEGATIVE_DENOMINATOR;
            raw_val = 100.0 * ((double)dn / (double)dt);
            cap_100 = TRUE;
            break;

        case PERF_COUNTER_TIMER_INV:
        case PERF_100NSEC_TIMER_INV:
            need_two = TRUE;
            if (!pRaw2) return PDH_NO_DATA;
            if (pRaw2->CStatus != PDH_CSTATUS_VALID_DATA && pRaw2->CStatus != PDH_CSTATUS_NEW_DATA) {
                return PDH_CSTATUS_INVALID_DATA;
            }
            dn = n1 - n2;
            dt = (dwType == PERF_100NSEC_TIMER_INV) ? (t1 - t2) : (d1 - d2);
            if (dt == 0 && dwType == PERF_COUNTER_TIMER_INV) dt = t1 - t2;
            if (dn < 0) return PDH_CALC_NEGATIVE_VALUE;
            if (dt <= 0) return PDH_CALC_NEGATIVE_DENOMINATOR;
            raw_val = 100.0 * (1.0 - ((double)dn / (double)dt));
            if (raw_val < 0.0) raw_val = 0.0;
            cap_100 = TRUE;
            break;

        case PERF_AVERAGE_TIMER:
            need_two = TRUE;
            if (!pRaw2) return PDH_NO_DATA;
            if (pRaw2->CStatus != PDH_CSTATUS_VALID_DATA && pRaw2->CStatus != PDH_CSTATUS_NEW_DATA) {
                return PDH_CSTATUS_INVALID_DATA;
            }
            dn = n1 - n2;
            dd = d1 - d2;
            if (dn < 0) return PDH_CALC_NEGATIVE_VALUE;
            if (dd <= 0) return PDH_CALC_NEGATIVE_DENOMINATOR;
            if (tb <= 0.0) return PDH_CALC_NEGATIVE_TIMEBASE;
            raw_val = ((double)dn / tb) / (double)dd;
            break;

        case PERF_AVERAGE_BULK:
            need_two = TRUE;
            if (!pRaw2) return PDH_NO_DATA;
            if (pRaw2->CStatus != PDH_CSTATUS_VALID_DATA && pRaw2->CStatus != PDH_CSTATUS_NEW_DATA) {
                return PDH_CSTATUS_INVALID_DATA;
            }
            dn = n1 - n2;
            dd = d1 - d2;
            if (dn < 0) return PDH_CALC_NEGATIVE_VALUE;
            if (dd <= 0) return PDH_CALC_NEGATIVE_DENOMINATOR;
            raw_val = (double)dn / (double)dd;
            break;

        case PERF_SAMPLE_FRACTION:
            need_two = TRUE;
            if (!pRaw2) return PDH_NO_DATA;
            if (pRaw2->CStatus != PDH_CSTATUS_VALID_DATA && pRaw2->CStatus != PDH_CSTATUS_NEW_DATA) {
                return PDH_CSTATUS_INVALID_DATA;
            }
            dn = n1 - n2;
            dd = d1 - d2;
            if (dn < 0) return PDH_CALC_NEGATIVE_VALUE;
            if (dd <= 0) return PDH_CALC_NEGATIVE_DENOMINATOR;
            raw_val = 100.0 * ((double)dn / (double)dd);
            cap_100 = TRUE;
            break;

        default:
            (void)need_two;
            raw_val = (double)n1;
            break;
    }

    if (cap_100 && (dwFormat & PDH_FMT_NOCAP100) == 0 && raw_val > 100.0) {
        raw_val = 100.0;
    }

    if ((dwFormat & PDH_FMT_NOSCALE) == 0 && lScale != 0) {
        LONG clamped = lScale;
        if (clamped < PDH_MIN_SCALE) clamped = PDH_MIN_SCALE;
        if (clamped > PDH_MAX_SCALE) clamped = PDH_MAX_SCALE;
        raw_val *= pdh_pow10((int)clamped);
    }

    if ((dwFormat & PDH_FMT_1000) != 0) {
        raw_val *= 1000.0;
    }

    *out_val = raw_val;
    return status;
}

static PDH_STATUS pdh_store_fmt_value(DWORD dwFormat, double val, PDH_FMT_COUNTERVALUE *pOut) {
    DWORD type_mask = dwFormat & (PDH_FMT_LONG | PDH_FMT_DOUBLE | PDH_FMT_LARGE);
    if (!pOut) return PDH_INVALID_ARGUMENT;
    pdh_zero(pOut, sizeof(*pOut));
    pOut->CStatus = PDH_CSTATUS_VALID_DATA;
    switch (type_mask) {
        case PDH_FMT_LONG:
            pOut->longValue = (LONG)pdh_round_d(val);
            break;
        case PDH_FMT_DOUBLE:
            pOut->doubleValue = val;
            break;
        case PDH_FMT_LARGE:
            pOut->largeValue = (LONGLONG)pdh_round_d(val);
            break;
        default:
            pOut->CStatus = PDH_CSTATUS_INVALID_DATA;
            return PDH_INVALID_ARGUMENT;
    }
    return ERROR_SUCCESS;
}

static void pdh_push_history(PDH_COUNTER_SLOT *c, double val) {
    c->history[c->history_head] = val;
    c->history_head = (c->history_head + 1u) % PDH_HISTORY_LEN;
    if (c->history_len < PDH_HISTORY_LEN) c->history_len++;
}

/* ---- Exported PDH API: version & globals ---- */

WASM_EXPORT PDH_STATUS PdhGetDllVersion(LPDWORD lpdwVersion) {
    pdh_ensure_init();
    if (!lpdwVersion) return PDH_INVALID_ARGUMENT;
    *lpdwVersion = PDH_VERSION;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhSetDefaultRealTimeDataSource(DWORD dwDataSourceId) {
    pdh_ensure_init();
    if (dwDataSourceId != DATA_SOURCE_REGISTRY && dwDataSourceId != DATA_SOURCE_WBEM) {
        return PDH_INVALID_ARGUMENT;
    }
    g_default_data_source = dwDataSourceId;
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL PdhVbIsGoodStatus(PDH_STATUS StatusCode) {
    return (StatusCode == ERROR_SUCCESS || StatusCode == PDH_CSTATUS_NEW_DATA) ? TRUE : FALSE;
}

WASM_EXPORT PDH_STATUS PdhConnectMachineA(LPCSTR szMachineName) {
    DWORD i;
    pdh_ensure_init();
    if (!szMachineName || !szMachineName[0]) return ERROR_SUCCESS;
    for (i = 0; i < g_machine_count; i++) {
        if (pdh_stricmp_a(g_machines[i], szMachineName) == 0) {
            return ERROR_SUCCESS;
        }
    }
    return PDH_CANNOT_CONNECT_MACHINE;
}

WASM_EXPORT PDH_STATUS PdhConnectMachineW(LPCWSTR szMachineName) {
    char buf[PDH_NAME_BUF_LEN];
    if (!szMachineName || !szMachineName[0]) return ERROR_SUCCESS;
    pdh_w_to_a(szMachineName, buf, sizeof(buf));
    return PdhConnectMachineA(buf);
}

/* ---- Exported PDH API: counter path parse / make / validate ---- */

WASM_EXPORT PDH_STATUS PdhParseCounterPathA(
    LPCSTR szFullPathBuffer,
    PDH_COUNTER_PATH_ELEMENTS_A *pCounterPathElements,
    LPDWORD pdwBufferSize,
    DWORD dwFlags
) {
    PDH_PARSED_PATH parsed;
    PDH_STATUS st;
    size_t needed;
    size_t struct_size = sizeof(PDH_COUNTER_PATH_ELEMENTS_A);
    char *str_ptr;

    (void)dwFlags;
    pdh_ensure_init();
    if (!szFullPathBuffer || !pdwBufferSize) return PDH_INVALID_ARGUMENT;

    st = pdh_parse_path_internal(szFullPathBuffer, &parsed);
    if (st != ERROR_SUCCESS) return st;

    needed = struct_size;
    if (parsed.has_machine)  needed += pdh_strlen_a(parsed.machine) + 1;
    needed += pdh_strlen_a(parsed.object) + 1;
    if (parsed.has_instance) needed += pdh_strlen_a(parsed.instance) + 1;
    if (parsed.has_parent)   needed += pdh_strlen_a(parsed.parent) + 1;
    needed += pdh_strlen_a(parsed.counter) + 1;

    if (!pCounterPathElements || *pdwBufferSize < needed) {
        *pdwBufferSize = (DWORD)needed;
        return PDH_MORE_DATA;
    }

    pdh_zero(pCounterPathElements, struct_size);
    str_ptr = (char *)pCounterPathElements + struct_size;

    if (parsed.has_machine) {
        size_t len = pdh_strlen_a(parsed.machine) + 1;
        pdh_copy_slice_a(str_ptr, len, parsed.machine, len - 1);
        pCounterPathElements->szMachineName = str_ptr;
        str_ptr += len;
    }
    {
        size_t len = pdh_strlen_a(parsed.object) + 1;
        pdh_copy_slice_a(str_ptr, len, parsed.object, len - 1);
        pCounterPathElements->szObjectName = str_ptr;
        str_ptr += len;
    }
    if (parsed.has_instance) {
        size_t len = pdh_strlen_a(parsed.instance) + 1;
        pdh_copy_slice_a(str_ptr, len, parsed.instance, len - 1);
        pCounterPathElements->szInstanceName = str_ptr;
        str_ptr += len;
    }
    if (parsed.has_parent) {
        size_t len = pdh_strlen_a(parsed.parent) + 1;
        pdh_copy_slice_a(str_ptr, len, parsed.parent, len - 1);
        pCounterPathElements->szParentInstance = str_ptr;
        str_ptr += len;
    }
    pCounterPathElements->dwInstanceIndex = parsed.instance_index;
    {
        size_t len = pdh_strlen_a(parsed.counter) + 1;
        pdh_copy_slice_a(str_ptr, len, parsed.counter, len - 1);
        pCounterPathElements->szCounterName = str_ptr;
    }

    *pdwBufferSize = (DWORD)needed;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhParseCounterPathW(
    LPCWSTR szFullPathBuffer,
    PDH_COUNTER_PATH_ELEMENTS_W *pCounterPathElements,
    LPDWORD pdwBufferSize,
    DWORD dwFlags
) {
    char path_a[PDH_PATH_BUF_LEN];
    PDH_PARSED_PATH parsed;
    PDH_STATUS st;
    size_t needed;
    size_t struct_size = sizeof(PDH_COUNTER_PATH_ELEMENTS_W);
    WCHAR *str_ptr;

    (void)dwFlags;
    pdh_ensure_init();
    if (!szFullPathBuffer || !pdwBufferSize) return PDH_INVALID_ARGUMENT;

    pdh_w_to_a(szFullPathBuffer, path_a, sizeof(path_a));
    st = pdh_parse_path_internal(path_a, &parsed);
    if (st != ERROR_SUCCESS) return st;

    needed = struct_size;
    if (parsed.has_machine)  needed += (pdh_strlen_a(parsed.machine) + 1) * sizeof(WCHAR);
    needed += (pdh_strlen_a(parsed.object) + 1) * sizeof(WCHAR);
    if (parsed.has_instance) needed += (pdh_strlen_a(parsed.instance) + 1) * sizeof(WCHAR);
    if (parsed.has_parent)   needed += (pdh_strlen_a(parsed.parent) + 1) * sizeof(WCHAR);
    needed += (pdh_strlen_a(parsed.counter) + 1) * sizeof(WCHAR);

    if (!pCounterPathElements || *pdwBufferSize < needed) {
        *pdwBufferSize = (DWORD)needed;
        return PDH_MORE_DATA;
    }

    pdh_zero(pCounterPathElements, struct_size);
    str_ptr = (WCHAR *)((BYTE *)pCounterPathElements + struct_size);

    if (parsed.has_machine) {
        size_t len = pdh_strlen_a(parsed.machine) + 1;
        pdh_a_to_w(parsed.machine, str_ptr, len);
        pCounterPathElements->szMachineName = str_ptr;
        str_ptr += len;
    }
    {
        size_t len = pdh_strlen_a(parsed.object) + 1;
        pdh_a_to_w(parsed.object, str_ptr, len);
        pCounterPathElements->szObjectName = str_ptr;
        str_ptr += len;
    }
    if (parsed.has_instance) {
        size_t len = pdh_strlen_a(parsed.instance) + 1;
        pdh_a_to_w(parsed.instance, str_ptr, len);
        pCounterPathElements->szInstanceName = str_ptr;
        str_ptr += len;
    }
    if (parsed.has_parent) {
        size_t len = pdh_strlen_a(parsed.parent) + 1;
        pdh_a_to_w(parsed.parent, str_ptr, len);
        pCounterPathElements->szParentInstance = str_ptr;
        str_ptr += len;
    }
    pCounterPathElements->dwInstanceIndex = parsed.instance_index;
    {
        size_t len = pdh_strlen_a(parsed.counter) + 1;
        pdh_a_to_w(parsed.counter, str_ptr, len);
        pCounterPathElements->szCounterName = str_ptr;
    }

    *pdwBufferSize = (DWORD)needed;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhMakeCounterPathA(
    const PDH_COUNTER_PATH_ELEMENTS_A *pCounterPathElements,
    LPSTR szFullPathBuffer,
    LPDWORD pcchBufferSize,
    DWORD dwFlags
) {
    PDH_PARSED_PATH parsed;
    size_t needed = 0;
    PDH_STATUS st;

    (void)dwFlags;
    pdh_ensure_init();
    if (!pCounterPathElements || !pcchBufferSize) return PDH_INVALID_ARGUMENT;
    if (!pCounterPathElements->szObjectName || !pCounterPathElements->szObjectName[0] ||
        !pCounterPathElements->szCounterName || !pCounterPathElements->szCounterName[0]) {
        return PDH_INVALID_ARGUMENT;
    }

    pdh_zero(&parsed, sizeof(parsed));
    if (pCounterPathElements->szMachineName && pCounterPathElements->szMachineName[0]) {
        if (!pdh_copy_str_a(parsed.machine, sizeof(parsed.machine), pCounterPathElements->szMachineName)) {
            return PDH_INSUFFICIENT_BUFFER;
        }
        parsed.has_machine = TRUE;
    }
    if (!pdh_copy_str_a(parsed.object, sizeof(parsed.object), pCounterPathElements->szObjectName)) {
        return PDH_INSUFFICIENT_BUFFER;
    }
    if (pCounterPathElements->szInstanceName && pCounterPathElements->szInstanceName[0]) {
        if (!pdh_copy_str_a(parsed.instance, sizeof(parsed.instance), pCounterPathElements->szInstanceName)) {
            return PDH_INSUFFICIENT_BUFFER;
        }
        parsed.has_instance = TRUE;
    }
    if (pCounterPathElements->szParentInstance && pCounterPathElements->szParentInstance[0]) {
        if (!pdh_copy_str_a(parsed.parent, sizeof(parsed.parent), pCounterPathElements->szParentInstance)) {
            return PDH_INSUFFICIENT_BUFFER;
        }
        parsed.has_parent = TRUE;
    }
    parsed.instance_index = pCounterPathElements->dwInstanceIndex;
    parsed.has_index = (pCounterPathElements->dwInstanceIndex > 0) ? TRUE : FALSE;
    if (!pdh_copy_str_a(parsed.counter, sizeof(parsed.counter), pCounterPathElements->szCounterName)) {
        return PDH_INSUFFICIENT_BUFFER;
    }

    st = pdh_format_path_internal(&parsed, szFullPathBuffer, (size_t)(*pcchBufferSize), &needed);
    *pcchBufferSize = (DWORD)needed;
    return st;
}

WASM_EXPORT PDH_STATUS PdhMakeCounterPathW(
    const PDH_COUNTER_PATH_ELEMENTS_W *pCounterPathElements,
    LPWSTR szFullPathBuffer,
    LPDWORD pcchBufferSize,
    DWORD dwFlags
) {
    PDH_PARSED_PATH parsed;
    char tmp[PDH_PATH_BUF_LEN];
    size_t needed = 0;
    PDH_STATUS st;

    (void)dwFlags;
    pdh_ensure_init();
    if (!pCounterPathElements || !pcchBufferSize) return PDH_INVALID_ARGUMENT;
    if (!pCounterPathElements->szObjectName || !pCounterPathElements->szObjectName[0] ||
        !pCounterPathElements->szCounterName || !pCounterPathElements->szCounterName[0]) {
        return PDH_INVALID_ARGUMENT;
    }

    pdh_zero(&parsed, sizeof(parsed));
    if (pCounterPathElements->szMachineName && pCounterPathElements->szMachineName[0]) {
        pdh_w_to_a(pCounterPathElements->szMachineName, parsed.machine, sizeof(parsed.machine));
        parsed.has_machine = TRUE;
    }
    pdh_w_to_a(pCounterPathElements->szObjectName, parsed.object, sizeof(parsed.object));
    if (pCounterPathElements->szInstanceName && pCounterPathElements->szInstanceName[0]) {
        pdh_w_to_a(pCounterPathElements->szInstanceName, parsed.instance, sizeof(parsed.instance));
        parsed.has_instance = TRUE;
    }
    if (pCounterPathElements->szParentInstance && pCounterPathElements->szParentInstance[0]) {
        pdh_w_to_a(pCounterPathElements->szParentInstance, parsed.parent, sizeof(parsed.parent));
        parsed.has_parent = TRUE;
    }
    parsed.instance_index = pCounterPathElements->dwInstanceIndex;
    parsed.has_index = (pCounterPathElements->dwInstanceIndex > 0) ? TRUE : FALSE;
    pdh_w_to_a(pCounterPathElements->szCounterName, parsed.counter, sizeof(parsed.counter));

    st = pdh_format_path_internal(&parsed, tmp, sizeof(tmp), &needed);
    if (st != ERROR_SUCCESS && st != PDH_MORE_DATA) return st;
    if (!szFullPathBuffer || (size_t)(*pcchBufferSize) < needed) {
        *pcchBufferSize = (DWORD)needed;
        return PDH_MORE_DATA;
    }
    pdh_a_to_w(tmp, szFullPathBuffer, (size_t)(*pcchBufferSize));
    *pcchBufferSize = (DWORD)needed;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhParseInstanceNameA(
    LPCSTR szInstanceString,
    LPSTR szInstanceName,
    LPDWORD pcchInstanceNameLength,
    LPSTR szParentName,
    LPDWORD pcchParentNameLength,
    LPDWORD lpIndex
) {
    const char *p;
    const char *end;
    const char *slash = NULL;
    const char *hash = NULL;
    char parent_buf[PDH_NAME_BUF_LEN];
    char inst_buf[PDH_NAME_BUF_LEN];
    DWORD idx = 0;
    size_t parent_need;
    size_t inst_need;

    pdh_ensure_init();
    if (!szInstanceString || !pcchInstanceNameLength) return PDH_INVALID_ARGUMENT;

    p = szInstanceString;
    end = p + pdh_strlen_a(szInstanceString);
    if (p == end) return PDH_INVALID_ARGUMENT;

    pdh_zero(parent_buf, sizeof(parent_buf));
    pdh_zero(inst_buf, sizeof(inst_buf));

    for (p = szInstanceString; p < end; p++) {
        if (*p == '/') {
            slash = p;
            break;
        }
    }
    p = szInstanceString;
    if (slash) {
        if (!pdh_copy_slice_a(parent_buf, sizeof(parent_buf), p, (size_t)(slash - p))) {
            return PDH_INSUFFICIENT_BUFFER;
        }
        p = slash + 1;
    }
    {
        const char *q;
        for (q = end; q > p; q--) {
            if (q[-1] == '#') {
                hash = q - 1;
                break;
            }
        }
    }
    if (hash) {
        if (!pdh_parse_u32_slice(hash + 1, (size_t)(end - (hash + 1)), &idx)) {
            return PDH_INVALID_ARGUMENT;
        }
        end = hash;
    }
    if (!pdh_copy_slice_a(inst_buf, sizeof(inst_buf), p, (size_t)(end - p))) {
        return PDH_INSUFFICIENT_BUFFER;
    }

    inst_need = pdh_strlen_a(inst_buf) + 1;
    parent_need = pdh_strlen_a(parent_buf) + 1;

    if (lpIndex) *lpIndex = idx;

    if ((szInstanceName && *pcchInstanceNameLength < inst_need) ||
        (szParentName && pcchParentNameLength && *pcchParentNameLength < parent_need)) {
        *pcchInstanceNameLength = (DWORD)inst_need;
        if (pcchParentNameLength) *pcchParentNameLength = (DWORD)parent_need;
        return PDH_MORE_DATA;
    }

    if (szInstanceName) pdh_copy_str_a(szInstanceName, *pcchInstanceNameLength, inst_buf);
    *pcchInstanceNameLength = (DWORD)inst_need;
    if (szParentName && pcchParentNameLength) {
        pdh_copy_str_a(szParentName, *pcchParentNameLength, parent_buf);
        *pcchParentNameLength = (DWORD)parent_need;
    } else if (pcchParentNameLength) {
        *pcchParentNameLength = (DWORD)parent_need;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhParseInstanceNameW(
    LPCWSTR szInstanceString,
    LPWSTR szInstanceName,
    LPDWORD pcchInstanceNameLength,
    LPWSTR szParentName,
    LPDWORD pcchParentNameLength,
    LPDWORD lpIndex
) {
    char in_a[PDH_PATH_BUF_LEN];
    char inst_a[PDH_NAME_BUF_LEN];
    char parent_a[PDH_NAME_BUF_LEN];
    DWORD inst_len = sizeof(inst_a);
    DWORD parent_len = sizeof(parent_a);
    PDH_STATUS st;

    if (!szInstanceString || !pcchInstanceNameLength) return PDH_INVALID_ARGUMENT;
    pdh_w_to_a(szInstanceString, in_a, sizeof(in_a));
    st = PdhParseInstanceNameA(in_a, inst_a, &inst_len, parent_a, &parent_len, lpIndex);
    if (st != ERROR_SUCCESS) return st;

    if ((szInstanceName && *pcchInstanceNameLength < inst_len) ||
        (szParentName && pcchParentNameLength && *pcchParentNameLength < parent_len)) {
        *pcchInstanceNameLength = inst_len;
        if (pcchParentNameLength) *pcchParentNameLength = parent_len;
        return PDH_MORE_DATA;
    }
    if (szInstanceName) pdh_a_to_w(inst_a, szInstanceName, *pcchInstanceNameLength);
    *pcchInstanceNameLength = inst_len;
    if (szParentName && pcchParentNameLength) {
        pdh_a_to_w(parent_a, szParentName, *pcchParentNameLength);
        *pcchParentNameLength = parent_len;
    } else if (pcchParentNameLength) {
        *pcchParentNameLength = parent_len;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhValidatePathA(LPCSTR szFullPathBuffer) {
    PDH_PARSED_PATH parsed;
    PDH_STATUS st;
    DWORD obj_idx = 0;

    pdh_ensure_init();
    if (!szFullPathBuffer || !szFullPathBuffer[0]) return PDH_INVALID_ARGUMENT;

    st = pdh_parse_path_internal(szFullPathBuffer, &parsed);
    if (st != ERROR_SUCCESS) return st;

    if (!pdh_find_object(parsed.object, &obj_idx)) {
        return PDH_CSTATUS_NO_OBJECT;
    }
    if (!pdh_match_instance(&g_objects[obj_idx], &parsed)) {
        return PDH_CSTATUS_NO_INSTANCE;
    }
    if (!pdh_find_counter_def(obj_idx, parsed.counter, NULL)) {
        return PDH_CSTATUS_NO_COUNTER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhValidatePathW(LPCWSTR szFullPathBuffer) {
    char path_a[PDH_PATH_BUF_LEN];
    if (!szFullPathBuffer || !szFullPathBuffer[0]) return PDH_INVALID_ARGUMENT;
    pdh_w_to_a(szFullPathBuffer, path_a, sizeof(path_a));
    return PdhValidatePathA(path_a);
}

WASM_EXPORT PDH_STATUS PdhValidatePathExA(PDH_HLOG hDataSource, LPCSTR szFullPathBuffer) {
    (void)hDataSource;
    return PdhValidatePathA(szFullPathBuffer);
}

WASM_EXPORT PDH_STATUS PdhValidatePathExW(PDH_HLOG hDataSource, LPCWSTR szFullPathBuffer) {
    (void)hDataSource;
    return PdhValidatePathW(szFullPathBuffer);
}

/* ---- Exported PDH API: query & counter lifecycle ---- */

WASM_EXPORT PDH_STATUS PdhOpenQueryA(LPCSTR szDataSource, DWORD_PTR dwUserData, PDH_HQUERY *phQuery) {
    DWORD i;
    pdh_ensure_init();
    if (!phQuery) return PDH_INVALID_ARGUMENT;
    if (szDataSource && szDataSource[0]) {
        return PDH_DATA_SOURCE_IS_REAL_TIME;
    }
    for (i = 0; i < PDH_MAX_QUERIES; i++) {
        if (!g_queries[i].in_use) {
            DWORD gen = g_next_gen++;
            if (gen == 0) gen = g_next_gen++;
            pdh_zero(&g_queries[i], sizeof(g_queries[i]));
            g_queries[i].in_use = 1;
            g_queries[i].gen = gen;
            g_queries[i].user_data = dwUserData;
            g_queries[i].last_timestamp_100ns = 133000000000000000LL;
            *phQuery = pdh_make_query_handle(i, gen);
            return ERROR_SUCCESS;
        }
    }
    return PDH_MEMORY_ALLOCATION_FAILURE;
}

WASM_EXPORT PDH_STATUS PdhOpenQueryW(LPCWSTR szDataSource, DWORD_PTR dwUserData, PDH_HQUERY *phQuery) {
    char ds[PDH_PATH_BUF_LEN];
    if (szDataSource && szDataSource[0]) {
        pdh_w_to_a(szDataSource, ds, sizeof(ds));
        return PdhOpenQueryA(ds, dwUserData, phQuery);
    }
    return PdhOpenQueryA(NULL, dwUserData, phQuery);
}

WASM_EXPORT PDH_STATUS PdhOpenQuery(LPCSTR szDataSource, DWORD_PTR dwUserData, PDH_HQUERY *phQuery) {
    return PdhOpenQueryA(szDataSource, dwUserData, phQuery);
}

WASM_EXPORT PDH_STATUS PdhOpenQueryH(PDH_HLOG hDataSource, DWORD_PTR dwUserData, PDH_HQUERY *phQuery) {
    (void)hDataSource;
    return PdhOpenQueryA(NULL, dwUserData, phQuery);
}

WASM_EXPORT PDH_STATUS PdhCloseQuery(PDH_HQUERY hQuery) {
    PDH_QUERY_SLOT *q;
    DWORD i;
    pdh_ensure_init();
    q = pdh_lookup_query(hQuery);
    if (!q) return PDH_INVALID_HANDLE;

    for (i = 0; i < PDH_MAX_COUNTERS_TOTAL; i++) {
        if (g_counters[i].in_use && g_counters[i].query_handle == hQuery) {
            pdh_zero(&g_counters[i], sizeof(g_counters[i]));
        }
    }
    pdh_zero(q, sizeof(*q));
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhIsRealTimeQuery(PDH_HQUERY hQuery) {
    pdh_ensure_init();
    if (!pdh_lookup_query(hQuery)) return PDH_INVALID_HANDLE;
    return TRUE;
}

WASM_EXPORT PDH_STATUS PdhAddCounterA(
    PDH_HQUERY hQuery,
    LPCSTR szFullCounterPath,
    DWORD_PTR dwUserData,
    PDH_HCOUNTER *phCounter
) {
    PDH_QUERY_SLOT *q;
    PDH_PARSED_PATH parsed;
    PDH_STATUS st;
    DWORD obj_idx = 0;
    DWORD ctr_idx = 0;
    DWORD i;
    DWORD q_cnt = 0;

    pdh_ensure_init();
    q = pdh_lookup_query(hQuery);
    if (!q) return PDH_INVALID_HANDLE;
    if (!szFullCounterPath || !phCounter) return PDH_INVALID_ARGUMENT;

    st = pdh_parse_path_internal(szFullCounterPath, &parsed);
    if (st != ERROR_SUCCESS) return st;

    if (!pdh_find_object(parsed.object, &obj_idx)) {
        return PDH_CSTATUS_NO_OBJECT;
    }
    if (!pdh_match_instance(&g_objects[obj_idx], &parsed)) {
        return PDH_CSTATUS_NO_INSTANCE;
    }
    if (!pdh_find_counter_def(obj_idx, parsed.counter, &ctr_idx)) {
        return PDH_CSTATUS_NO_COUNTER;
    }

    for (i = 0; i < PDH_MAX_COUNTERS_TOTAL; i++) {
        if (g_counters[i].in_use && g_counters[i].query_handle == hQuery) q_cnt++;
    }
    if (q_cnt >= PDH_MAX_COUNTERS_PER_QUERY) {
        return PDH_MEMORY_ALLOCATION_FAILURE;
    }

    for (i = 0; i < PDH_MAX_COUNTERS_TOTAL; i++) {
        if (!g_counters[i].in_use) {
            PDH_COUNTER_SLOT *c = &g_counters[i];
            const PDH_COUNTER_DEF *def = &g_objects[obj_idx].counters[ctr_idx];
            DWORD gen = g_next_gen++;
            if (gen == 0) gen = g_next_gen++;

            pdh_zero(c, sizeof(*c));
            c->in_use = 1;
            c->query_handle = hQuery;
            c->gen = gen;
            c->type = def->type;
            c->scale = def->default_scale;
            c->default_scale = def->default_scale;
            c->time_base = PDH_DEFAULT_TIMEBASE;
            c->user_data = dwUserData;
            c->obj_idx = obj_idx;
            c->ctr_idx = ctr_idx;
            c->parsed = parsed;
            pdh_format_path_internal(&parsed, c->full_path, sizeof(c->full_path), NULL);
            c->curr_raw.CStatus = PDH_CSTATUS_INVALID_DATA;
            c->prev_raw.CStatus = PDH_CSTATUS_INVALID_DATA;

            *phCounter = pdh_make_counter_handle(i, gen);
            return ERROR_SUCCESS;
        }
    }
    return PDH_MEMORY_ALLOCATION_FAILURE;
}

WASM_EXPORT PDH_STATUS PdhAddCounterW(
    PDH_HQUERY hQuery,
    LPCWSTR szFullCounterPath,
    DWORD_PTR dwUserData,
    PDH_HCOUNTER *phCounter
) {
    char path_a[PDH_PATH_BUF_LEN];
    if (!szFullCounterPath || !phCounter) return PDH_INVALID_ARGUMENT;
    pdh_w_to_a(szFullCounterPath, path_a, sizeof(path_a));
    return PdhAddCounterA(hQuery, path_a, dwUserData, phCounter);
}

WASM_EXPORT PDH_STATUS PdhAddEnglishCounterA(
    PDH_HQUERY hQuery,
    LPCSTR szFullCounterPath,
    DWORD_PTR dwUserData,
    PDH_HCOUNTER *phCounter
) {
    return PdhAddCounterA(hQuery, szFullCounterPath, dwUserData, phCounter);
}

WASM_EXPORT PDH_STATUS PdhAddEnglishCounterW(
    PDH_HQUERY hQuery,
    LPCWSTR szFullCounterPath,
    DWORD_PTR dwUserData,
    PDH_HCOUNTER *phCounter
) {
    return PdhAddCounterW(hQuery, szFullCounterPath, dwUserData, phCounter);
}

WASM_EXPORT PDH_STATUS PdhAdd009CounterA(
    PDH_HQUERY hQuery,
    LPCSTR szFullCounterPath,
    DWORD_PTR dwUserData,
    PDH_HCOUNTER *phCounter
) {
    return PdhAddCounterA(hQuery, szFullCounterPath, dwUserData, phCounter);
}

WASM_EXPORT PDH_STATUS PdhAdd009CounterW(
    PDH_HQUERY hQuery,
    LPCWSTR szFullCounterPath,
    DWORD_PTR dwUserData,
    PDH_HCOUNTER *phCounter
) {
    return PdhAddCounterW(hQuery, szFullCounterPath, dwUserData, phCounter);
}

WASM_EXPORT PDH_STATUS PdhRemoveCounter(PDH_HCOUNTER hCounter) {
    PDH_COUNTER_SLOT *c;
    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    pdh_zero(c, sizeof(*c));
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhSetCounterScaleFactor(PDH_HCOUNTER hCounter, LONG lFactor) {
    PDH_COUNTER_SLOT *c;
    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (lFactor < PDH_MIN_SCALE || lFactor > PDH_MAX_SCALE) {
        return PDH_INVALID_ARGUMENT;
    }
    c->scale = lFactor;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhGetCounterTimeBase(PDH_HCOUNTER hCounter, LONGLONG *pTimeBase) {
    PDH_COUNTER_SLOT *c;
    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (!pTimeBase) return PDH_INVALID_ARGUMENT;
    *pTimeBase = c->time_base;
    return ERROR_SUCCESS;
}

/* Sets a counter's raw sample override for the next collect or immediate read. */
WASM_EXPORT PDH_STATUS PdhSetCounterValue(PDH_HCOUNTER hCounter, double dValue) {
    PDH_COUNTER_SLOT *c;
    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (c->has_curr) {
        c->prev_raw = c->curr_raw;
        c->has_prev = 1;
    }
    c->curr_raw.CStatus = PDH_CSTATUS_VALID_DATA;
    c->curr_raw.TimeStamp = pdh_i64_to_filetime(c->curr_raw.TimeStamp.dwLowDateTime ?
        pdh_filetime_to_i64(c->curr_raw.TimeStamp) + c->time_base : 133000000000000000LL);
    c->curr_raw.FirstValue = (LONGLONG)dValue;
    c->curr_raw.SecondValue = 0;
    c->curr_raw.MultiCount = 1;
    c->has_curr = 1;
    c->sample_count++;
    return ERROR_SUCCESS;
}

/* Helper for deterministic wasm tests and host feeds: push an explicit raw sample. */
WASM_EXPORT PDH_STATUS pdh_set_counter_raw_sample(
    PDH_HCOUNTER hCounter,
    LONGLONG first_value,
    LONGLONG second_value,
    LONGLONG timestamp_100ns,
    LONGLONG time_base,
    DWORD cstatus
) {
    PDH_COUNTER_SLOT *c;
    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (time_base > 0) c->time_base = time_base;
    if (c->has_curr) {
        c->prev_raw = c->curr_raw;
        c->has_prev = 1;
    }
    c->curr_raw.CStatus = cstatus;
    c->curr_raw.TimeStamp = pdh_i64_to_filetime(timestamp_100ns);
    c->curr_raw.FirstValue = first_value;
    c->curr_raw.SecondValue = second_value;
    c->curr_raw.MultiCount = 1u;
    c->has_curr = 1;
    c->has_override = 1;
    c->sample_count++;
    {
        double v = 0.0;
        if (pdh_calc_value(c->type, c->scale, PDH_FMT_DOUBLE, c->time_base,
                           &c->curr_raw, c->has_prev ? &c->prev_raw : NULL, &v) == ERROR_SUCCESS) {
            pdh_push_history(c, v);
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhCollectQueryDataWithTime(PDH_HQUERY hQuery, LONGLONG *pllTimeStamp) {
    PDH_QUERY_SLOT *q;
    DWORD i;
    DWORD matched = 0;

    pdh_ensure_init();
    q = pdh_lookup_query(hQuery);
    if (!q) return PDH_INVALID_HANDLE;

    q->collect_count++;
    q->last_timestamp_100ns += PDH_DEFAULT_TIMEBASE;
    if (pllTimeStamp) *pllTimeStamp = q->last_timestamp_100ns;

    for (i = 0; i < PDH_MAX_COUNTERS_TOTAL; i++) {
        PDH_COUNTER_SLOT *c = &g_counters[i];
        const PDH_COUNTER_DEF *def;
        double v = 0.0;
        if (!c->in_use || c->query_handle != hQuery) continue;
        matched++;
        if (c->has_override) {
            c->has_override = 0;
            continue;
        }
        def = &g_objects[c->obj_idx].counters[c->ctr_idx];
        if (c->has_curr) {
            c->prev_raw = c->curr_raw;
            c->has_prev = 1;
        }
        c->curr_raw.CStatus = PDH_CSTATUS_VALID_DATA;
        c->curr_raw.TimeStamp = pdh_i64_to_filetime(q->last_timestamp_100ns);
        c->curr_raw.FirstValue = def->base_first + (c->sample_step * def->step_first);
        c->curr_raw.SecondValue = def->base_second + (c->sample_step * def->step_second);
        c->curr_raw.MultiCount = 1u;
        c->has_curr = 1;
        c->sample_step++;
        c->sample_count++;

        if (pdh_calc_value(c->type, c->scale, PDH_FMT_DOUBLE, c->time_base,
                           &c->curr_raw, c->has_prev ? &c->prev_raw : NULL, &v) == ERROR_SUCCESS) {
            pdh_push_history(c, v);
        }
    }

    return (matched > 0) ? ERROR_SUCCESS : PDH_NO_DATA;
}

WASM_EXPORT PDH_STATUS PdhCollectQueryData(PDH_HQUERY hQuery) {
    LONGLONG ts = 0;
    return PdhCollectQueryDataWithTime(hQuery, &ts);
}

WASM_EXPORT PDH_STATUS PdhGetRawCounterValue(
    PDH_HCOUNTER hCounter,
    LPDWORD lpdwType,
    PDH_RAW_COUNTER *pValue
) {
    PDH_COUNTER_SLOT *c;
    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (!pValue) return PDH_INVALID_ARGUMENT;
    if (lpdwType) *lpdwType = c->type;
    if (!c->has_curr) {
        pdh_zero(pValue, sizeof(*pValue));
        pValue->CStatus = PDH_CSTATUS_INVALID_DATA;
        return PDH_NO_DATA;
    }
    *pValue = c->curr_raw;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhCalculateCounterFromRawValue(
    PDH_HCOUNTER hCounter,
    DWORD dwFormat,
    const PDH_RAW_COUNTER *rawValue1,
    const PDH_RAW_COUNTER *rawValue2,
    PDH_FMT_COUNTERVALUE *fmtValue
) {
    PDH_COUNTER_SLOT *c;
    double val = 0.0;
    PDH_STATUS st;

    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (!rawValue1 || !fmtValue) return PDH_INVALID_ARGUMENT;

    st = pdh_calc_value(c->type, c->scale, dwFormat, c->time_base, rawValue1, rawValue2, &val);
    if (st != ERROR_SUCCESS) {
        pdh_zero(fmtValue, sizeof(*fmtValue));
        fmtValue->CStatus = PDH_CSTATUS_INVALID_DATA;
        return st;
    }
    return pdh_store_fmt_value(dwFormat, val, fmtValue);
}

WASM_EXPORT PDH_STATUS PdhFormatFromRawValue(
    DWORD dwCounterType,
    DWORD dwFormat,
    const LONGLONG *pTimeBase,
    const PDH_RAW_COUNTER *pRawValue1,
    const PDH_RAW_COUNTER *pRawValue2,
    PDH_FMT_COUNTERVALUE *pFmtValue
) {
    LONGLONG tb;
    double val = 0.0;
    PDH_STATUS st;

    pdh_ensure_init();
    if (!pRawValue1 || !pFmtValue) return PDH_INVALID_ARGUMENT;
    tb = (pTimeBase && *pTimeBase > 0) ? *pTimeBase : PDH_DEFAULT_TIMEBASE;

    st = pdh_calc_value(dwCounterType, 0, dwFormat, tb, pRawValue1, pRawValue2, &val);
    if (st != ERROR_SUCCESS) {
        pdh_zero(pFmtValue, sizeof(*pFmtValue));
        pFmtValue->CStatus = PDH_CSTATUS_INVALID_DATA;
        return st;
    }
    return pdh_store_fmt_value(dwFormat, val, pFmtValue);
}

WASM_EXPORT PDH_STATUS PdhGetFormattedCounterValue(
    PDH_HCOUNTER hCounter,
    DWORD dwFormat,
    LPDWORD lpdwType,
    PDH_FMT_COUNTERVALUE *pValue
) {
    PDH_COUNTER_SLOT *c;
    double val = 0.0;
    PDH_STATUS st;

    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (!pValue) return PDH_INVALID_ARGUMENT;
    if (lpdwType) *lpdwType = c->type;
    if (!c->has_curr) {
        pdh_zero(pValue, sizeof(*pValue));
        pValue->CStatus = PDH_CSTATUS_INVALID_DATA;
        return PDH_NO_DATA;
    }

    st = pdh_calc_value(c->type, c->scale, dwFormat, c->time_base,
                        &c->curr_raw, c->has_prev ? &c->prev_raw : NULL, &val);
    if (st != ERROR_SUCCESS) {
        pdh_zero(pValue, sizeof(*pValue));
        pValue->CStatus = PDH_CSTATUS_INVALID_DATA;
        return st;
    }
    return pdh_store_fmt_value(dwFormat, val, pValue);
}

WASM_EXPORT PDH_STATUS PdhComputeCounterStatistics(
    PDH_HCOUNTER hCounter,
    DWORD dwFormat,
    DWORD dwFirstEntry,
    DWORD dwNumEntries,
    const PDH_RAW_COUNTER *lpRawValueArray,
    PDH_STATISTICS *data
) {
    PDH_COUNTER_SLOT *c;
    DWORD i;
    DWORD valid = 0;
    double vmin = 0.0;
    double vmax = 0.0;
    double vsum = 0.0;

    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (!lpRawValueArray || !data || dwNumEntries == 0) return PDH_INVALID_ARGUMENT;

    pdh_zero(data, sizeof(*data));
    data->dwFormat = dwFormat;

    for (i = 0; i < dwNumEntries; i++) {
        DWORD idx = (dwFirstEntry + i) % dwNumEntries;
        const PDH_RAW_COUNTER *r1 = &lpRawValueArray[idx];
        const PDH_RAW_COUNTER *r2 = NULL;
        double v = 0.0;
        if (i > 0) {
            DWORD prev_idx = (dwFirstEntry + i - 1u) % dwNumEntries;
            r2 = &lpRawValueArray[prev_idx];
        }
        if (pdh_calc_value(c->type, c->scale, dwFormat, c->time_base, r1, r2, &v) == ERROR_SUCCESS) {
            if (valid == 0) {
                vmin = v;
                vmax = v;
            } else {
                if (v < vmin) vmin = v;
                if (v > vmax) vmax = v;
            }
            vsum += v;
            valid++;
        }
    }

    if (valid == 0) return PDH_NO_DATA;
    data->count = valid;
    pdh_store_fmt_value(dwFormat, vmin, &data->min);
    pdh_store_fmt_value(dwFormat, vmax, &data->max);
    pdh_store_fmt_value(dwFormat, vsum / (double)valid, &data->mean);
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhGetCounterInfoA(
    PDH_HCOUNTER hCounter,
    BYTE bRetrieveExplainText,
    LPDWORD pdwBufferSize,
    PDH_COUNTER_INFO_A *lpBuffer
) {
    PDH_COUNTER_SLOT *c;
    const PDH_COUNTER_DEF *def;
    size_t needed;
    size_t struct_size = sizeof(PDH_COUNTER_INFO_A);
    char *p;

    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (!pdwBufferSize) return PDH_INVALID_ARGUMENT;

    def = &g_objects[c->obj_idx].counters[c->ctr_idx];
    needed = struct_size;
    needed += pdh_strlen_a(c->full_path) + 1;
    if (c->parsed.has_machine)  needed += pdh_strlen_a(c->parsed.machine) + 1;
    needed += pdh_strlen_a(c->parsed.object) + 1;
    if (c->parsed.has_instance) needed += pdh_strlen_a(c->parsed.instance) + 1;
    if (c->parsed.has_parent)   needed += pdh_strlen_a(c->parsed.parent) + 1;
    needed += pdh_strlen_a(c->parsed.counter) + 1;
    if (bRetrieveExplainText && def->explain) {
        needed += pdh_strlen_a(def->explain) + 1;
    }

    if (!lpBuffer || *pdwBufferSize < needed) {
        *pdwBufferSize = (DWORD)needed;
        return PDH_MORE_DATA;
    }

    pdh_zero(lpBuffer, struct_size);
    lpBuffer->dwLength = (DWORD)needed;
    lpBuffer->dwType = c->type;
    lpBuffer->CVersion = PDH_VERSION;
    lpBuffer->CStatus = c->has_curr ? c->curr_raw.CStatus : PDH_CSTATUS_INVALID_DATA;
    lpBuffer->lScale = c->scale;
    lpBuffer->lDefaultScale = c->default_scale;
    lpBuffer->dwUserData = c->user_data;
    lpBuffer->dwQueryUserData = pdh_lookup_query(c->query_handle)->user_data;
    lpBuffer->CounterPath.dwInstanceIndex = c->parsed.instance_index;

    p = (char *)lpBuffer + struct_size;
    {
        size_t len = pdh_strlen_a(c->full_path) + 1;
        pdh_copy_slice_a(p, len, c->full_path, len - 1);
        lpBuffer->szFullPath = p;
        p += len;
    }
    if (c->parsed.has_machine) {
        size_t len = pdh_strlen_a(c->parsed.machine) + 1;
        pdh_copy_slice_a(p, len, c->parsed.machine, len - 1);
        lpBuffer->CounterPath.szMachineName = p;
        p += len;
    }
    {
        size_t len = pdh_strlen_a(c->parsed.object) + 1;
        pdh_copy_slice_a(p, len, c->parsed.object, len - 1);
        lpBuffer->CounterPath.szObjectName = p;
        p += len;
    }
    if (c->parsed.has_instance) {
        size_t len = pdh_strlen_a(c->parsed.instance) + 1;
        pdh_copy_slice_a(p, len, c->parsed.instance, len - 1);
        lpBuffer->CounterPath.szInstanceName = p;
        p += len;
    }
    if (c->parsed.has_parent) {
        size_t len = pdh_strlen_a(c->parsed.parent) + 1;
        pdh_copy_slice_a(p, len, c->parsed.parent, len - 1);
        lpBuffer->CounterPath.szParentInstance = p;
        p += len;
    }
    {
        size_t len = pdh_strlen_a(c->parsed.counter) + 1;
        pdh_copy_slice_a(p, len, c->parsed.counter, len - 1);
        lpBuffer->CounterPath.szCounterName = p;
        p += len;
    }
    if (bRetrieveExplainText && def->explain) {
        size_t len = pdh_strlen_a(def->explain) + 1;
        pdh_copy_slice_a(p, len, def->explain, len - 1);
        lpBuffer->szExplainText = p;
    }

    *pdwBufferSize = (DWORD)needed;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhGetCounterInfoW(
    PDH_HCOUNTER hCounter,
    BYTE bRetrieveExplainText,
    LPDWORD pdwBufferSize,
    PDH_COUNTER_INFO_W *lpBuffer
) {
    PDH_COUNTER_SLOT *c;
    const PDH_COUNTER_DEF *def;
    size_t needed;
    size_t struct_size = sizeof(PDH_COUNTER_INFO_W);
    WCHAR *p;

    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    if (!c) return PDH_INVALID_HANDLE;
    if (!pdwBufferSize) return PDH_INVALID_ARGUMENT;

    def = &g_objects[c->obj_idx].counters[c->ctr_idx];
    needed = struct_size;
    needed += (pdh_strlen_a(c->full_path) + 1) * sizeof(WCHAR);
    if (c->parsed.has_machine)  needed += (pdh_strlen_a(c->parsed.machine) + 1) * sizeof(WCHAR);
    needed += (pdh_strlen_a(c->parsed.object) + 1) * sizeof(WCHAR);
    if (c->parsed.has_instance) needed += (pdh_strlen_a(c->parsed.instance) + 1) * sizeof(WCHAR);
    if (c->parsed.has_parent)   needed += (pdh_strlen_a(c->parsed.parent) + 1) * sizeof(WCHAR);
    needed += (pdh_strlen_a(c->parsed.counter) + 1) * sizeof(WCHAR);
    if (bRetrieveExplainText && def->explain) {
        needed += (pdh_strlen_a(def->explain) + 1) * sizeof(WCHAR);
    }

    if (!lpBuffer || *pdwBufferSize < needed) {
        *pdwBufferSize = (DWORD)needed;
        return PDH_MORE_DATA;
    }

    pdh_zero(lpBuffer, struct_size);
    lpBuffer->dwLength = (DWORD)needed;
    lpBuffer->dwType = c->type;
    lpBuffer->CVersion = PDH_VERSION;
    lpBuffer->CStatus = c->has_curr ? c->curr_raw.CStatus : PDH_CSTATUS_INVALID_DATA;
    lpBuffer->lScale = c->scale;
    lpBuffer->lDefaultScale = c->default_scale;
    lpBuffer->dwUserData = c->user_data;
    lpBuffer->dwQueryUserData = pdh_lookup_query(c->query_handle)->user_data;
    lpBuffer->CounterPath.dwInstanceIndex = c->parsed.instance_index;

    p = (WCHAR *)((BYTE *)lpBuffer + struct_size);
    {
        size_t len = pdh_strlen_a(c->full_path) + 1;
        pdh_a_to_w(c->full_path, p, len);
        lpBuffer->szFullPath = p;
        p += len;
    }
    if (c->parsed.has_machine) {
        size_t len = pdh_strlen_a(c->parsed.machine) + 1;
        pdh_a_to_w(c->parsed.machine, p, len);
        lpBuffer->CounterPath.szMachineName = p;
        p += len;
    }
    {
        size_t len = pdh_strlen_a(c->parsed.object) + 1;
        pdh_a_to_w(c->parsed.object, p, len);
        lpBuffer->CounterPath.szObjectName = p;
        p += len;
    }
    if (c->parsed.has_instance) {
        size_t len = pdh_strlen_a(c->parsed.instance) + 1;
        pdh_a_to_w(c->parsed.instance, p, len);
        lpBuffer->CounterPath.szInstanceName = p;
        p += len;
    }
    if (c->parsed.has_parent) {
        size_t len = pdh_strlen_a(c->parsed.parent) + 1;
        pdh_a_to_w(c->parsed.parent, p, len);
        lpBuffer->CounterPath.szParentInstance = p;
        p += len;
    }
    {
        size_t len = pdh_strlen_a(c->parsed.counter) + 1;
        pdh_a_to_w(c->parsed.counter, p, len);
        lpBuffer->CounterPath.szCounterName = p;
        p += len;
    }
    if (bRetrieveExplainText && def->explain) {
        size_t len = pdh_strlen_a(def->explain) + 1;
        pdh_a_to_w(def->explain, p, len);
        lpBuffer->szExplainText = p;
    }

    *pdwBufferSize = (DWORD)needed;
    return ERROR_SUCCESS;
}

/* ---- Exported PDH API: wildcard expansion & enumeration ---- */

static void pdh_append_msz_a(char *buf, size_t cap, size_t *pos, const char *s) {
    size_t len = pdh_strlen_a(s);
    size_t i;
    if (buf && (*pos + len + 1 < cap)) {
        for (i = 0; i < len; i++) buf[*pos + i] = s[i];
        buf[*pos + len] = '\0';
    }
    *pos += len + 1;
}

static void pdh_append_msz_w(WCHAR *buf, size_t cap, size_t *pos, const char *s) {
    size_t len = pdh_strlen_a(s);
    size_t i;
    if (buf && (*pos + len + 1 < cap)) {
        for (i = 0; i < len; i++) buf[*pos + i] = (WCHAR)(unsigned char)s[i];
        buf[*pos + len] = 0;
    }
    *pos += len + 1;
}

WASM_EXPORT PDH_STATUS PdhExpandWildCardPathA(
    LPCSTR szDataSource,
    LPCSTR szWildCardPath,
    LPSTR mszExpandedPathList,
    LPDWORD pcchPathListLength,
    DWORD dwFlags
) {
    PDH_PARSED_PATH parsed;
    PDH_STATUS st;
    size_t pos = 0;
    size_t cap;
    DWORD oi, ii, ci;
    DWORD matches = 0;
    int wild_obj, wild_inst, wild_ctr;

    (void)szDataSource;
    (void)dwFlags;
    pdh_ensure_init();
    if (!szWildCardPath || !pcchPathListLength) return PDH_INVALID_ARGUMENT;

    st = pdh_parse_path_internal(szWildCardPath, &parsed);
    if (st != ERROR_SUCCESS) return st;

    cap = mszExpandedPathList ? (size_t)(*pcchPathListLength) : 0u;
    wild_obj = pdh_has_wildcard_a(parsed.object);
    wild_inst = parsed.has_instance && pdh_has_wildcard_a(parsed.instance);
    wild_ctr = pdh_has_wildcard_a(parsed.counter);

    for (oi = 0; oi < g_object_count; oi++) {
        const PDH_OBJECT_DEF *o = &g_objects[oi];
        if (wild_obj) {
            if (!pdh_glob_match_a(parsed.object, o->name)) continue;
        } else {
            if (pdh_stricmp_a(parsed.object, o->name) != 0) continue;
        }

        if (o->instance_count == 0) {
            if (parsed.has_instance && !wild_inst) continue;
            for (ci = 0; ci < o->counter_count; ci++) {
                const PDH_COUNTER_DEF *cd = &o->counters[ci];
                if (wild_ctr) {
                    if (!pdh_glob_match_a(parsed.counter, cd->name)) continue;
                } else {
                    if (pdh_stricmp_a(parsed.counter, cd->name) != 0) continue;
                }
                {
                    PDH_PARSED_PATH outp;
                    char line[PDH_PATH_BUF_LEN];
                    pdh_zero(&outp, sizeof(outp));
                    if (parsed.has_machine) {
                        outp.has_machine = TRUE;
                        pdh_copy_str_a(outp.machine, sizeof(outp.machine), parsed.machine);
                    }
                    pdh_copy_str_a(outp.object, sizeof(outp.object), o->name);
                    pdh_copy_str_a(outp.counter, sizeof(outp.counter), cd->name);
                    pdh_format_path_internal(&outp, line, sizeof(line), NULL);
                    pdh_append_msz_a(mszExpandedPathList, cap, &pos, line);
                    matches++;
                }
            }
        } else {
            for (ii = 0; ii < o->instance_count; ii++) {
                const PDH_INSTANCE_DEF *inst = &o->instances[ii];
                if (!parsed.has_instance) continue;
                if (wild_inst) {
                    if (!pdh_glob_match_a(parsed.instance, inst->instance)) continue;
                } else {
                    if (pdh_stricmp_a(parsed.instance, inst->instance) != 0) continue;
                    if (parsed.has_index && inst->index != parsed.instance_index) continue;
                }
                if (parsed.has_parent) {
                    if (pdh_has_wildcard_a(parsed.parent)) {
                        if (!inst->parent || !pdh_glob_match_a(parsed.parent, inst->parent)) continue;
                    } else {
                        if (!inst->parent || pdh_stricmp_a(parsed.parent, inst->parent) != 0) continue;
                    }
                }
                for (ci = 0; ci < o->counter_count; ci++) {
                    const PDH_COUNTER_DEF *cd = &o->counters[ci];
                    if (wild_ctr) {
                        if (!pdh_glob_match_a(parsed.counter, cd->name)) continue;
                    } else {
                        if (pdh_stricmp_a(parsed.counter, cd->name) != 0) continue;
                    }
                    {
                        PDH_PARSED_PATH outp;
                        char line[PDH_PATH_BUF_LEN];
                        pdh_zero(&outp, sizeof(outp));
                        if (parsed.has_machine) {
                            outp.has_machine = TRUE;
                            pdh_copy_str_a(outp.machine, sizeof(outp.machine), parsed.machine);
                        }
                        pdh_copy_str_a(outp.object, sizeof(outp.object), o->name);
                        outp.has_instance = TRUE;
                        pdh_copy_str_a(outp.instance, sizeof(outp.instance), inst->instance);
                        if (inst->parent) {
                            outp.has_parent = TRUE;
                            pdh_copy_str_a(outp.parent, sizeof(outp.parent), inst->parent);
                        }
                        if (inst->index > 0) {
                            outp.has_index = TRUE;
                            outp.instance_index = inst->index;
                        }
                        pdh_copy_str_a(outp.counter, sizeof(outp.counter), cd->name);
                        pdh_format_path_internal(&outp, line, sizeof(line), NULL);
                        pdh_append_msz_a(mszExpandedPathList, cap, &pos, line);
                        matches++;
                    }
                }
            }
        }
    }

    if (matches == 0) {
        *pcchPathListLength = 0;
        return PDH_CSTATUS_NO_OBJECT;
    }

    /* Trailing double-NUL terminator. */
    pos++;
    if (!mszExpandedPathList || cap < pos) {
        *pcchPathListLength = (DWORD)pos;
        return PDH_MORE_DATA;
    }
    mszExpandedPathList[pos - 1] = '\0';
    *pcchPathListLength = (DWORD)pos;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhExpandWildCardPathW(
    LPCWSTR szDataSource,
    LPCWSTR szWildCardPath,
    LPWSTR mszExpandedPathList,
    LPDWORD pcchPathListLength,
    DWORD dwFlags
) {
    char wild_a[PDH_PATH_BUF_LEN];
    char buf_a[4096];
    DWORD len_a = sizeof(buf_a);
    PDH_STATUS st;
    size_t pos = 0;
    size_t cap;

    (void)szDataSource;
    pdh_ensure_init();
    if (!szWildCardPath || !pcchPathListLength) return PDH_INVALID_ARGUMENT;

    pdh_w_to_a(szWildCardPath, wild_a, sizeof(wild_a));
    st = PdhExpandWildCardPathA(NULL, wild_a, buf_a, &len_a, dwFlags);
    if (st == PDH_MORE_DATA) {
        *pcchPathListLength = len_a;
        return PDH_MORE_DATA;
    }
    if (st != ERROR_SUCCESS) return st;

    cap = mszExpandedPathList ? (size_t)(*pcchPathListLength) : 0u;
    if (!mszExpandedPathList || cap < len_a) {
        *pcchPathListLength = len_a;
        return PDH_MORE_DATA;
    }
    {
        const char *p = buf_a;
        while (*p) {
            pdh_append_msz_w(mszExpandedPathList, cap, &pos, p);
            p += pdh_strlen_a(p) + 1;
        }
        mszExpandedPathList[pos++] = 0;
    }
    *pcchPathListLength = (DWORD)pos;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhExpandCounterPathA(
    LPCSTR szWildCardPath,
    LPSTR mszExpandedPathList,
    LPDWORD pcchPathListLength
) {
    return PdhExpandWildCardPathA(NULL, szWildCardPath, mszExpandedPathList, pcchPathListLength, 0);
}

WASM_EXPORT PDH_STATUS PdhExpandCounterPathW(
    LPCWSTR szWildCardPath,
    LPWSTR mszExpandedPathList,
    LPDWORD pcchPathListLength
) {
    return PdhExpandWildCardPathW(NULL, szWildCardPath, mszExpandedPathList, pcchPathListLength, 0);
}

WASM_EXPORT PDH_STATUS PdhEnumObjectsA(
    LPCSTR szDataSource,
    LPCSTR szMachineName,
    LPSTR mszObjectList,
    LPDWORD pcchBufferSize,
    DWORD dwDetailLevel,
    BYTE bRefresh
) {
    size_t pos = 0;
    size_t cap;
    DWORD i;

    (void)szDataSource;
    (void)szMachineName;
    (void)bRefresh;
    pdh_ensure_init();
    if (!pcchBufferSize) return PDH_INVALID_ARGUMENT;

    cap = mszObjectList ? (size_t)(*pcchBufferSize) : 0u;
    for (i = 0; i < g_object_count; i++) {
        if (g_objects[i].detail_level <= dwDetailLevel || dwDetailLevel == 0) {
            pdh_append_msz_a(mszObjectList, cap, &pos, g_objects[i].name);
        }
    }
    pos++;
    if (!mszObjectList || cap < pos) {
        *pcchBufferSize = (DWORD)pos;
        return PDH_MORE_DATA;
    }
    mszObjectList[pos - 1] = '\0';
    *pcchBufferSize = (DWORD)pos;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhEnumObjectsW(
    LPCWSTR szDataSource,
    LPCWSTR szMachineName,
    LPWSTR mszObjectList,
    LPDWORD pcchBufferSize,
    DWORD dwDetailLevel,
    BYTE bRefresh
) {
    size_t pos = 0;
    size_t cap;
    DWORD i;

    (void)szDataSource;
    (void)szMachineName;
    (void)bRefresh;
    pdh_ensure_init();
    if (!pcchBufferSize) return PDH_INVALID_ARGUMENT;

    cap = mszObjectList ? (size_t)(*pcchBufferSize) : 0u;
    for (i = 0; i < g_object_count; i++) {
        if (g_objects[i].detail_level <= dwDetailLevel || dwDetailLevel == 0) {
            pdh_append_msz_w(mszObjectList, cap, &pos, g_objects[i].name);
        }
    }
    pos++;
    if (!mszObjectList || cap < pos) {
        *pcchBufferSize = (DWORD)pos;
        return PDH_MORE_DATA;
    }
    mszObjectList[pos - 1] = 0;
    *pcchBufferSize = (DWORD)pos;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhEnumObjectItemsA(
    LPCSTR szDataSource,
    LPCSTR szMachineName,
    LPCSTR szObjectName,
    LPSTR mszCounterList,
    LPDWORD pcchCounterListLength,
    LPSTR mszInstanceList,
    LPDWORD pcchInstanceListLength,
    DWORD dwDetailLevel,
    DWORD dwFlags
) {
    DWORD obj_idx = 0;
    const PDH_OBJECT_DEF *o;
    size_t cpos = 0, ccap;
    size_t ipos = 0, icap;
    DWORD i;

    (void)szDataSource;
    (void)szMachineName;
    (void)dwDetailLevel;
    (void)dwFlags;
    pdh_ensure_init();
    if (!szObjectName || !pcchCounterListLength || !pcchInstanceListLength) {
        return PDH_INVALID_ARGUMENT;
    }
    if (!pdh_find_object(szObjectName, &obj_idx)) return PDH_CSTATUS_NO_OBJECT;
    o = &g_objects[obj_idx];

    ccap = mszCounterList ? (size_t)(*pcchCounterListLength) : 0u;
    icap = mszInstanceList ? (size_t)(*pcchInstanceListLength) : 0u;

    for (i = 0; i < o->counter_count; i++) {
        pdh_append_msz_a(mszCounterList, ccap, &cpos, o->counters[i].name);
    }
    cpos++;

    for (i = 0; i < o->instance_count; i++) {
        pdh_append_msz_a(mszInstanceList, icap, &ipos, o->instances[i].instance);
    }
    ipos++;

    if ((mszCounterList && ccap < cpos) ||
        (mszInstanceList && o->instance_count > 0 && icap < ipos) ||
        (!mszCounterList && cpos > 0)) {
        *pcchCounterListLength = (DWORD)cpos;
        *pcchInstanceListLength = (o->instance_count > 0) ? (DWORD)ipos : 0u;
        return PDH_MORE_DATA;
    }
    if (mszCounterList) mszCounterList[cpos - 1] = '\0';
    if (mszInstanceList) mszInstanceList[ipos - 1] = '\0';
    *pcchCounterListLength = (DWORD)cpos;
    *pcchInstanceListLength = (o->instance_count > 0) ? (DWORD)ipos : 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhEnumObjectItemsW(
    LPCWSTR szDataSource,
    LPCWSTR szMachineName,
    LPCWSTR szObjectName,
    LPWSTR mszCounterList,
    LPDWORD pcchCounterListLength,
    LPWSTR mszInstanceList,
    LPDWORD pcchInstanceListLength,
    DWORD dwDetailLevel,
    DWORD dwFlags
) {
    char obj_a[PDH_NAME_BUF_LEN];
    DWORD obj_idx = 0;
    const PDH_OBJECT_DEF *o;
    size_t cpos = 0, ccap;
    size_t ipos = 0, icap;
    DWORD i;

    (void)szDataSource;
    (void)szMachineName;
    (void)dwDetailLevel;
    (void)dwFlags;
    pdh_ensure_init();
    if (!szObjectName || !pcchCounterListLength || !pcchInstanceListLength) {
        return PDH_INVALID_ARGUMENT;
    }
    pdh_w_to_a(szObjectName, obj_a, sizeof(obj_a));
    if (!pdh_find_object(obj_a, &obj_idx)) return PDH_CSTATUS_NO_OBJECT;
    o = &g_objects[obj_idx];

    ccap = mszCounterList ? (size_t)(*pcchCounterListLength) : 0u;
    icap = mszInstanceList ? (size_t)(*pcchInstanceListLength) : 0u;

    for (i = 0; i < o->counter_count; i++) {
        pdh_append_msz_w(mszCounterList, ccap, &cpos, o->counters[i].name);
    }
    cpos++;

    for (i = 0; i < o->instance_count; i++) {
        pdh_append_msz_w(mszInstanceList, icap, &ipos, o->instances[i].instance);
    }
    ipos++;

    if ((mszCounterList && ccap < cpos) ||
        (mszInstanceList && o->instance_count > 0 && icap < ipos) ||
        (!mszCounterList && cpos > 0)) {
        *pcchCounterListLength = (DWORD)cpos;
        *pcchInstanceListLength = (o->instance_count > 0) ? (DWORD)ipos : 0u;
        return PDH_MORE_DATA;
    }
    if (mszCounterList) mszCounterList[cpos - 1] = 0;
    if (mszInstanceList) mszInstanceList[ipos - 1] = 0;
    *pcchCounterListLength = (DWORD)cpos;
    *pcchInstanceListLength = (o->instance_count > 0) ? (DWORD)ipos : 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhEnumMachinesA(
    LPCSTR szReserved,
    LPSTR mszMachineNameList,
    LPDWORD pcchBufferSize
) {
    size_t pos = 0;
    size_t cap;
    DWORD i;

    (void)szReserved;
    pdh_ensure_init();
    if (!pcchBufferSize) return PDH_INVALID_ARGUMENT;

    cap = mszMachineNameList ? (size_t)(*pcchBufferSize) : 0u;
    for (i = 0; i < g_machine_count; i++) {
        pdh_append_msz_a(mszMachineNameList, cap, &pos, g_machines[i]);
    }
    pos++;
    if (!mszMachineNameList || cap < pos) {
        *pcchBufferSize = (DWORD)pos;
        return PDH_MORE_DATA;
    }
    mszMachineNameList[pos - 1] = '\0';
    *pcchBufferSize = (DWORD)pos;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhEnumMachinesW(
    LPCWSTR szReserved,
    LPWSTR mszMachineNameList,
    LPDWORD pcchBufferSize
) {
    size_t pos = 0;
    size_t cap;
    DWORD i;

    (void)szReserved;
    pdh_ensure_init();
    if (!pcchBufferSize) return PDH_INVALID_ARGUMENT;

    cap = mszMachineNameList ? (size_t)(*pcchBufferSize) : 0u;
    for (i = 0; i < g_machine_count; i++) {
        pdh_append_msz_w(mszMachineNameList, cap, &pos, g_machines[i]);
    }
    pos++;
    if (!mszMachineNameList || cap < pos) {
        *pcchBufferSize = (DWORD)pos;
        return PDH_MORE_DATA;
    }
    mszMachineNameList[pos - 1] = 0;
    *pcchBufferSize = (DWORD)pos;
    return ERROR_SUCCESS;
}

WASM_EXPORT PDH_STATUS PdhLookupPerfNameByIndexA(
    LPCSTR szMachineName,
    DWORD dwNameIndex,
    LPSTR szNameBuffer,
    LPDWORD pcchNameBufferSize
) {
    DWORD i;
    (void)szMachineName;
    pdh_ensure_init();
    if (!pcchNameBufferSize) return PDH_INVALID_ARGUMENT;

    for (i = 0; i < PDH_PERF_STRING_COUNT; i++) {
        if (g_perf_strings[i].index == dwNameIndex) {
            size_t need = pdh_strlen_a(g_perf_strings[i].name) + 1;
            if (!szNameBuffer || *pcchNameBufferSize < need) {
                *pcchNameBufferSize = (DWORD)need;
                return PDH_MORE_DATA;
            }
            pdh_copy_str_a(szNameBuffer, *pcchNameBufferSize, g_perf_strings[i].name);
            *pcchNameBufferSize = (DWORD)need;
            return ERROR_SUCCESS;
        }
    }
    return PDH_STRING_NOT_FOUND;
}

WASM_EXPORT PDH_STATUS PdhLookupPerfNameByIndexW(
    LPCWSTR szMachineName,
    DWORD dwNameIndex,
    LPWSTR szNameBuffer,
    LPDWORD pcchNameBufferSize
) {
    DWORD i;
    (void)szMachineName;
    pdh_ensure_init();
    if (!pcchNameBufferSize) return PDH_INVALID_ARGUMENT;

    for (i = 0; i < PDH_PERF_STRING_COUNT; i++) {
        if (g_perf_strings[i].index == dwNameIndex) {
            size_t need = pdh_strlen_a(g_perf_strings[i].name) + 1;
            if (!szNameBuffer || *pcchNameBufferSize < need) {
                *pcchNameBufferSize = (DWORD)need;
                return PDH_MORE_DATA;
            }
            pdh_a_to_w(g_perf_strings[i].name, szNameBuffer, *pcchNameBufferSize);
            *pcchNameBufferSize = (DWORD)need;
            return ERROR_SUCCESS;
        }
    }
    return PDH_STRING_NOT_FOUND;
}

WASM_EXPORT PDH_STATUS PdhLookupPerfIndexByNameA(
    LPCSTR szMachineName,
    LPCSTR szNameBuffer,
    LPDWORD pdwIndex
) {
    DWORD i;
    (void)szMachineName;
    pdh_ensure_init();
    if (!szNameBuffer || !pdwIndex) return PDH_INVALID_ARGUMENT;

    for (i = 0; i < PDH_PERF_STRING_COUNT; i++) {
        if (pdh_stricmp_a(g_perf_strings[i].name, szNameBuffer) == 0) {
            *pdwIndex = g_perf_strings[i].index;
            return ERROR_SUCCESS;
        }
    }
    return PDH_STRING_NOT_FOUND;
}

WASM_EXPORT PDH_STATUS PdhLookupPerfIndexByNameW(
    LPCWSTR szMachineName,
    LPCWSTR szNameBuffer,
    LPDWORD pdwIndex
) {
    char buf[PDH_NAME_BUF_LEN];
    (void)szMachineName;
    if (!szNameBuffer || !pdwIndex) return PDH_INVALID_ARGUMENT;
    pdh_w_to_a(szNameBuffer, buf, sizeof(buf));
    return PdhLookupPerfIndexByNameA(NULL, buf, pdwIndex);
}

/* ---- Module scratch buffer and reset helpers for standalone wasm callers ---- */

WASM_EXPORT BYTE *pdh_scratch_ptr(void) {
    pdh_ensure_init();
    return g_scratch;
}

WASM_EXPORT DWORD pdh_scratch_size(void) {
    return PDH_SCRATCH_SIZE;
}

WASM_EXPORT void pdh_reset_state(void) {
    g_initialized = 0;
    pdh_ensure_init();
}

WASM_EXPORT DWORD pdh_get_counter_history_count(PDH_HCOUNTER hCounter) {
    PDH_COUNTER_SLOT *c;
    pdh_ensure_init();
    c = pdh_lookup_counter(hCounter);
    return c ? c->history_len : 0u;
}
