/*
 * Modern Windows winhttp.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/winhttp.h:
 *       SYSTEMTIME, URL_COMPONENTSW, INTERNET_SCHEME_*, ICU_*,
 *       WINHTTP_TIME_FORMAT_BUFSIZE, ERROR_WINHTTP_*
 *   - inetcore/winhttp/v5.1/dll/winhttp.def:
 *       Export names (WinHttpCheckPlatform, WinHttpTimeFromSystemTime,
 *       WinHttpTimeToSystemTime, WinHttpCrackUrl, WinHttpCreateUrl)
 *   - inetcore/winhttp/v5.1/http/httptime.cxx and httptime.h:
 *       MapDayMonthToDword, FInternalParseHttpDate,
 *       WinHttpTimeFromSystemTime, WinHttpTimeToSystemTime
 *   - inetcore/winhttp/v5.1/api/parseurl.cxx:
 *       SafetyList[94], UrlSchemeList, URL cracking/creation,
 *       percent-escape and percent-decode rules
 *   - inetcore/winhttp/v5.1/http/chunkflt.cxx:
 *       g_bChunkTokenTable[128], g_eMapChunkTokenToNextState,
 *       ChunkFilter::Reset, ChunkFilter::Decode
 *
 * Additional pure HTTP parsing helpers follow RFC 7230 / WinHTTP v5.1
 * semantics: status line parsing, header line splitting, case-insensitive
 * header lookup, and decimal integer parsing.
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / WinHTTP base types ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef uint16_t  WORD;
typedef uint16_t  WCHAR;
typedef uint32_t  DWORD;
typedef uint32_t *LPDWORD;
typedef int32_t   INT;
typedef uint32_t  UINT;
typedef WCHAR    *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef BYTE     *LPBYTE;
typedef const BYTE *LPCBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 & WinHTTP constants (public/sdk/inc/winhttp.h) ---- */

#define ERROR_SUCCESS                      0u
#define ERROR_INVALID_PARAMETER            87u
#define ERROR_INSUFFICIENT_BUFFER          122u

#define WINHTTP_ERROR_BASE                 12000u
#define ERROR_WINHTTP_INTERNAL_ERROR       (WINHTTP_ERROR_BASE + 4u)
#define ERROR_WINHTTP_INVALID_URL          (WINHTTP_ERROR_BASE + 5u)
#define ERROR_WINHTTP_UNRECOGNIZED_SCHEME  (WINHTTP_ERROR_BASE + 6u)
#define ERROR_WINHTTP_INVALID_SERVER_RESPONSE (WINHTTP_ERROR_BASE + 152u)

#define INTERNET_DEFAULT_PORT              0u
#define INTERNET_DEFAULT_HTTP_PORT         80u
#define INTERNET_DEFAULT_HTTPS_PORT        443u

#define INTERNET_SCHEME_DEFAULT            0
#define INTERNET_SCHEME_HTTP               1
#define INTERNET_SCHEME_HTTPS              2

#define WINHTTP_TIME_FORMAT_BUFSIZE        62u

#define ICU_ESCAPE                         0x80000000u
#define ICU_NO_ENCODE                      0x20000000u
#define ICU_DECODE                         0x10000000u
#define ICU_NO_META                        0x08000000u
#define ICU_ENCODE_SPACES_ONLY             0x04000000u
#define ICU_BROWSER_MODE                   0x02000000u
#define ICU_ENCODE_PERCENT                 0x00001000u

/* Safety flags from inetcore/winhttp/v5.1/api/parseurl.cxx */
#define URL_SAFE           0x00u
#define URL_UNSAFE         0x01u
#define URL_SCHEME_HTTP    0x02u
#define URL_SCHEME_GOPHER  0x04u
#define URL_HOSTNAME       0x08u
#define URL_RESERVED       URL_SAFE

/* HTTP date parser tokens (inetcore/winhttp/v5.1/http/httptime.h) */
#define DATE_INDEX_DAY_OF_WEEK  0
#define DATE_1123_INDEX_DAY     1
#define DATE_1123_INDEX_MONTH   2
#define DATE_1123_INDEX_YEAR    3
#define DATE_1123_INDEX_HRS     4
#define DATE_1123_INDEX_MINS    5
#define DATE_1123_INDEX_SECS    6
#define DATE_ANSI_INDEX_MONTH   1
#define DATE_ANSI_INDEX_DAY     2
#define DATE_ANSI_INDEX_HRS     3
#define DATE_ANSI_INDEX_MINS    4
#define DATE_ANSI_INDEX_SECS    5
#define DATE_ANSI_INDEX_YEAR    6
#define DATE_INDEX_TZ           7
#define MAX_DATE_ENTRIES        8

#define DATE_TOKEN_JANUARY      1u
#define DATE_TOKEN_FEBRUARY     2u
#define DATE_TOKEN_MARCH        3u
#define DATE_TOKEN_APRIL        4u
#define DATE_TOKEN_MAY          5u
#define DATE_TOKEN_JUNE         6u
#define DATE_TOKEN_JULY         7u
#define DATE_TOKEN_AUGUST       8u
#define DATE_TOKEN_SEPTEMBER    9u
#define DATE_TOKEN_OCTOBER      10u
#define DATE_TOKEN_NOVEMBER     11u
#define DATE_TOKEN_DECEMBER     12u

#define DATE_TOKEN_SUNDAY       0u
#define DATE_TOKEN_MONDAY       1u
#define DATE_TOKEN_TUESDAY      2u
#define DATE_TOKEN_WEDNESDAY    3u
#define DATE_TOKEN_THURSDAY     4u
#define DATE_TOKEN_FRIDAY       5u
#define DATE_TOKEN_SATURDAY     6u

#define DATE_TOKEN_GMT          0xFFFFFFFDu
#define DATE_TOKEN_ERROR        0xFFFFFFFEu

/* Chunk decoder tokens & states (inetcore/winhttp/v5.1/http/chunkflt.cxx) */
#define CHUNK_TOKEN_DIGIT       0u
#define CHUNK_TOKEN_CR          1u
#define CHUNK_TOKEN_LF          2u
#define CHUNK_TOKEN_COLON       3u
#define CHUNK_TOKEN_DATA        4u
#define CHUNK_TOKEN_LAST        4u

#define CHUNK_DECODE_STATE_START        0u
#define CHUNK_DECODE_STATE_SIZE         1u
#define CHUNK_DECODE_STATE_SIZE_CRLF    2u
#define CHUNK_DECODE_STATE_EXT          3u
#define CHUNK_DECODE_STATE_DATA         4u
#define CHUNK_DECODE_STATE_DATA_CRLF    5u
#define CHUNK_DECODE_STATE_FOOTER_NAME  6u
#define CHUNK_DECODE_STATE_FOOTER_VALUE 7u
#define CHUNK_DECODE_STATE_FOOTER_CRLF  8u
#define CHUNK_DECODE_STATE_FINAL_CRLF   9u
#define CHUNK_DECODE_STATE_QUOTED_DATA  10u
#define CHUNK_DECODE_STATE_ERROR        11u
#define CHUNK_DECODE_STATE_FINISHED     12u
#define CHUNK_DECODE_STATE_LAST         12u

/* ---- Win32 structs ---- */

typedef struct {
    WORD wYear;
    WORD wMonth;
    WORD wDayOfWeek;
    WORD wDay;
    WORD wHour;
    WORD wMinute;
    WORD wSecond;
    WORD wMilliseconds;
} SYSTEMTIME, *LPSYSTEMTIME;

typedef int32_t INTERNET_SCHEME;
typedef WORD INTERNET_PORT;

typedef struct {
    DWORD           dwStructSize;
    LPWSTR          lpszScheme;
    DWORD           dwSchemeLength;
    INTERNET_SCHEME nScheme;
    LPWSTR          lpszHostName;
    DWORD           dwHostNameLength;
    INTERNET_PORT   nPort;
    LPWSTR          lpszUserName;
    DWORD           dwUserNameLength;
    LPWSTR          lpszPassword;
    DWORD           dwPasswordLength;
    LPWSTR          lpszUrlPath;
    DWORD           dwUrlPathLength;
    LPWSTR          lpszExtraInfo;
    DWORD           dwExtraInfoLength;
} URL_COMPONENTSW, *LPURL_COMPONENTSW;

typedef struct {
    DWORD dwState;
    DWORD dwQuoteExitState;
    DWORD dwParsedSize;
} WINHTTP_CHUNK_CTX;

/* ---- Single-thread wasm error slot ---- */

static DWORD g_last_error = ERROR_SUCCESS;

WASM_EXPORT DWORD WinHttpGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void WinHttpSetLastError(DWORD err) {
    g_last_error = err;
}

/* ---- Freestanding memory/string helpers ---- */

static void wh_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = val;
    }
}

static void wh_memmove(BYTE *dst, const BYTE *src, size_t n) {
    if (dst == src || n == 0) {
        return;
    }
    if (dst < src) {
        for (size_t i = 0; i < n; i++) {
            dst[i] = src[i];
        }
    } else {
        for (size_t i = n; i > 0; i--) {
            dst[i - 1] = src[i - 1];
        }
    }
}

static size_t wh_wcslen(LPCWSTR s) {
    size_t n = 0;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static BYTE wh_upper_ascii(BYTE c) {
    if (c >= 'a' && c <= 'z') {
        return (BYTE)(c - ('a' - 'A'));
    }
    return c;
}

static int wh_hex_val(WCHAR c) {
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
    if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
    return -1;
}

static WCHAR wh_hex_digit(UINT n) {
    return (n <= 9u) ? (WCHAR)('0' + n) : (WCHAR)('A' + (n - 10u));
}

static BOOL wh_is_ows(BYTE c) {
    return (c == ' ' || c == '\t');
}

/* ---- Platform check (winhttp.def) ---- */

WASM_EXPORT BOOL WinHttpCheckPlatform(void) {
    return TRUE;
}

/* ---- Calendar helpers for RFC 1123 formatting ---- */

static BOOL wh_is_leap_year(DWORD year) {
    return ((year % 4u == 0u) && (year % 100u != 0u)) || (year % 400u == 0u);
}

static DWORD wh_days_in_month(DWORD year, DWORD month) {
    static const BYTE mdays[12] = {
        31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31
    };
    if (month < 1u || month > 12u) {
        return 0u;
    }
    if (month == 2u && wh_is_leap_year(year)) {
        return 29u;
    }
    return mdays[month - 1u];
}

/* Computes weekday (0 = Sun .. 6 = Sat) for a valid Gregorian date. */
static WORD wh_compute_day_of_week(DWORD year, DWORD month, DWORD day) {
    static const BYTE t[12] = { 0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4 };
    DWORD y = year;
    if (month < 3u) {
        y -= 1u;
    }
    return (WORD)((y + y / 4u - y / 100u + y / 400u + t[month - 1u] + day) % 7u);
}

/* ---- HTTP Date/Time (inetcore/winhttp/v5.1/http/httptime.cxx) ---- */

static const char *const g_wkdays[7] = {
    "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"
};

static const char *const g_months[12] = {
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
};

static DWORD wh_map_day_month_token(const BYTE *s, size_t remaining) {
    BYTE c0 = (remaining > 0) ? wh_upper_ascii(s[0]) : 0;
    BYTE c1 = (remaining > 1) ? wh_upper_ascii(s[1]) : 0;
    BYTE c2 = (remaining > 2) ? wh_upper_ascii(s[2]) : 0;

    switch (c0) {
        case 'A':
            if (c1 == 'P') return DATE_TOKEN_APRIL;
            if (c1 == 'U') return DATE_TOKEN_AUGUST;
            return DATE_TOKEN_ERROR;
        case 'D':
            return DATE_TOKEN_DECEMBER;
        case 'F':
            if (c1 == 'R') return DATE_TOKEN_FRIDAY;
            if (c1 == 'E') return DATE_TOKEN_FEBRUARY;
            return DATE_TOKEN_ERROR;
        case 'G':
            return DATE_TOKEN_GMT;
        case 'M':
            if (c1 == 'O') return DATE_TOKEN_MONDAY;
            if (c1 == 'A') {
                if (c2 == 'R') return DATE_TOKEN_MARCH;
                if (c2 == 'Y') return DATE_TOKEN_MAY;
            }
            return DATE_TOKEN_ERROR;
        case 'N':
            return DATE_TOKEN_NOVEMBER;
        case 'J':
            if (c1 == 'A') return DATE_TOKEN_JANUARY;
            if (c1 == 'U') {
                if (c2 == 'N') return DATE_TOKEN_JUNE;
                if (c2 == 'L') return DATE_TOKEN_JULY;
            }
            return DATE_TOKEN_ERROR;
        case 'O':
            return DATE_TOKEN_OCTOBER;
        case 'S':
            if (c1 == 'A') return DATE_TOKEN_SATURDAY;
            if (c1 == 'U') return DATE_TOKEN_SUNDAY;
            if (c1 == 'E') return DATE_TOKEN_SEPTEMBER;
            return DATE_TOKEN_ERROR;
        case 'T':
            if (c1 == 'U') return DATE_TOKEN_TUESDAY;
            if (c1 == 'H') return DATE_TOKEN_THURSDAY;
            return DATE_TOKEN_ERROR;
        case 'U':
            return DATE_TOKEN_GMT;
        case 'W':
            return DATE_TOKEN_WEDNESDAY;
        default:
            return DATE_TOKEN_ERROR;
    }
}

static void wh_write_digits(LPWSTR out, DWORD val, UINT width) {
    for (UINT i = width; i > 0u; i--) {
        out[i - 1u] = (WCHAR)('0' + (val % 10u));
        val /= 10u;
    }
}

/*
 * WinHttpTimeFromSystemTime: formats SYSTEMTIME into RFC 1123 GMT string:
 * "Sat, 29 Oct 1994 19:43:00 GMT" (29 chars + NUL = 60 bytes <= 62 bytes).
 */
WASM_EXPORT BOOL WinHttpTimeFromSystemTime(const SYSTEMTIME *pst, LPWSTR lpszTime) {
    if (!pst || !lpszTime) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (pst->wYear < 1601u || pst->wYear > 30827u ||
        pst->wMonth < 1u || pst->wMonth > 12u ||
        pst->wDay < 1u || pst->wDay > wh_days_in_month(pst->wYear, pst->wMonth) ||
        pst->wHour > 23u || pst->wMinute > 59u ||
        pst->wSecond > 59u || pst->wMilliseconds > 999u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    WORD dow = wh_compute_day_of_week(pst->wYear, pst->wMonth, pst->wDay);
    const char *wk = g_wkdays[dow];
    const char *mo = g_months[pst->wMonth - 1u];

    DWORD pos = 0;
    lpszTime[pos++] = (WCHAR)wk[0];
    lpszTime[pos++] = (WCHAR)wk[1];
    lpszTime[pos++] = (WCHAR)wk[2];
    lpszTime[pos++] = (WCHAR)',';
    lpszTime[pos++] = (WCHAR)' ';
    wh_write_digits(lpszTime + pos, pst->wDay, 2u); pos += 2u;
    lpszTime[pos++] = (WCHAR)' ';
    lpszTime[pos++] = (WCHAR)mo[0];
    lpszTime[pos++] = (WCHAR)mo[1];
    lpszTime[pos++] = (WCHAR)mo[2];
    lpszTime[pos++] = (WCHAR)' ';
    wh_write_digits(lpszTime + pos, pst->wYear, 4u); pos += 4u;
    lpszTime[pos++] = (WCHAR)' ';
    wh_write_digits(lpszTime + pos, pst->wHour, 2u); pos += 2u;
    lpszTime[pos++] = (WCHAR)':';
    wh_write_digits(lpszTime + pos, pst->wMinute, 2u); pos += 2u;
    lpszTime[pos++] = (WCHAR)':';
    wh_write_digits(lpszTime + pos, pst->wSecond, 2u); pos += 2u;
    lpszTime[pos++] = (WCHAR)' ';
    lpszTime[pos++] = (WCHAR)'G';
    lpszTime[pos++] = (WCHAR)'M';
    lpszTime[pos++] = (WCHAR)'T';
    lpszTime[pos] = 0;

    return TRUE;
}

/*
 * WinHttpTimeToSystemTime: parses RFC 1123, RFC 850, and ANSI asctime
 * HTTP date strings per inetcore/winhttp/v5.1/http/httptime.cxx.
 */
WASM_EXPORT BOOL WinHttpTimeToSystemTime(LPCWSTR lpcszTimeString, LPSYSTEMTIME lpSysTime) {
    if (!lpcszTimeString || !lpSysTime) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    BYTE buf[128];
    size_t len = 0;
    while (lpcszTimeString[len] != 0 && len < sizeof(buf) - 1) {
        WCHAR wc = lpcszTimeString[len];
        if (wc > 0x7Fu) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        buf[len] = (BYTE)wc;
        len++;
    }
    buf[len] = 0;

    DWORD tokens[MAX_DATE_ENTRIES];
    wh_memset(tokens, 0, sizeof(tokens));

    int count = 0;
    int last_lettered = -1;
    BOOL is_ansi = FALSE;
    size_t p = 0;

    while (p < len && count < MAX_DATE_ENTRIES) {
        BYTE c = buf[p];
        if (c >= '0' && c <= '9') {
            DWORD val = 0;
            do {
                val = val * 10u + (DWORD)(buf[p] - '0');
                p++;
            } while (p < len && buf[p] >= '0' && buf[p] <= '9');
            tokens[count++] = val;
        } else if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) {
            DWORD tok = wh_map_day_month_token(buf + p, len - p);
            tokens[count] = tok;
            last_lettered = count;

            if (tok == DATE_TOKEN_ERROR && !(is_ansi && count == DATE_ANSI_INDEX_YEAR)) {
                g_last_error = ERROR_INVALID_PARAMETER;
                return FALSE;
            }
            if (count == DATE_ANSI_INDEX_MONTH) {
                is_ansi = TRUE;
            }
            do {
                p++;
            } while (p < len &&
                     ((buf[p] >= 'A' && buf[p] <= 'Z') ||
                      (buf[p] >= 'a' && buf[p] <= 'z')));
            count++;
        } else {
            p++;
        }
    }

    if (count < 4) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    SYSTEMTIME st;
    st.wDayOfWeek = (WORD)tokens[DATE_INDEX_DAY_OF_WEEK];
    st.wMilliseconds = 0;

    if (is_ansi) {
        st.wMonth  = (WORD)tokens[DATE_ANSI_INDEX_MONTH];
        st.wDay    = (WORD)tokens[DATE_ANSI_INDEX_DAY];
        st.wHour   = (WORD)tokens[DATE_ANSI_INDEX_HRS];
        st.wMinute = (WORD)tokens[DATE_ANSI_INDEX_MINS];
        st.wSecond = (WORD)tokens[DATE_ANSI_INDEX_SECS];
        if (last_lettered != DATE_ANSI_INDEX_YEAR) {
            st.wYear = (WORD)tokens[DATE_ANSI_INDEX_YEAR];
        } else {
            st.wYear = (WORD)tokens[DATE_INDEX_TZ];
        }
    } else {
        st.wDay    = (WORD)tokens[DATE_1123_INDEX_DAY];
        st.wMonth  = (WORD)tokens[DATE_1123_INDEX_MONTH];
        st.wYear   = (WORD)tokens[DATE_1123_INDEX_YEAR];
        st.wHour   = (WORD)tokens[DATE_1123_INDEX_HRS];
        st.wMinute = (WORD)tokens[DATE_1123_INDEX_MINS];
        st.wSecond = (WORD)tokens[DATE_1123_INDEX_SECS];
    }

    /* Y2K normalization from httptime.cxx */
    if (st.wYear < 100u) {
        st.wYear = (WORD)(st.wYear + ((st.wYear < 80u) ? 2000u : 1900u));
    }

    if (st.wMonth < 1u || st.wMonth > 12u ||
        st.wDay < 1u || st.wDay > 31u ||
        st.wHour > 23u || st.wMinute > 59u || st.wSecond > 59u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    *lpSysTime = st;
    return TRUE;
}

/* ---- URL cracking and creation (inetcore/winhttp/v5.1/api/parseurl.cxx) ---- */

/* Exact SafetyList table for ASCII 0x21..0x7E from parseurl.cxx */
static const BYTE g_safety_list[94] = {
    URL_SAFE | URL_HOSTNAME,                         /* 0x21 (!) */
    URL_UNSAFE,                                      /* 0x22 (") */
    URL_UNSAFE,                                      /* 0x23 (#) */
    URL_SAFE | URL_HOSTNAME,                         /* 0x24 ($) */
    URL_UNSAFE,                                      /* 0x25 (%) */
    URL_RESERVED | URL_HOSTNAME,                     /* 0x26 (&) */
    URL_SAFE | URL_HOSTNAME,                         /* 0x27 (') */
    URL_SAFE | URL_HOSTNAME,                         /* 0x28 (() */
    URL_SAFE | URL_HOSTNAME,                         /* 0x29 ()) */
    URL_SAFE | URL_HOSTNAME,                         /* 0x2A (*) */
    URL_SCHEME_GOPHER | URL_HOSTNAME,                /* 0x2B (+) */
    URL_SAFE | URL_HOSTNAME,                         /* 0x2C (,) */
    URL_SAFE,                                        /* 0x2D (-) */
    URL_SAFE,                                        /* 0x2E (.) */
    URL_RESERVED | URL_HOSTNAME,                     /* 0x2F (/) */
    URL_SAFE,                                        /* 0x30 (0) */
    URL_SAFE,                                        /* 0x31 (1) */
    URL_SAFE,                                        /* 0x32 (2) */
    URL_SAFE,                                        /* 0x33 (3) */
    URL_SAFE,                                        /* 0x34 (4) */
    URL_SAFE,                                        /* 0x35 (5) */
    URL_SAFE,                                        /* 0x36 (6) */
    URL_SAFE,                                        /* 0x37 (7) */
    URL_SAFE,                                        /* 0x38 (8) */
    URL_SAFE,                                        /* 0x39 (9) */
    URL_RESERVED | URL_HOSTNAME,                     /* 0x3A (:) */
    URL_RESERVED | URL_HOSTNAME,                     /* 0x3B (;) */
    URL_UNSAFE,                                      /* 0x3C (<) */
    URL_RESERVED | URL_HOSTNAME,                     /* 0x3D (=) */
    URL_UNSAFE,                                      /* 0x3E (>) */
    URL_RESERVED | URL_SCHEME_GOPHER | URL_HOSTNAME, /* 0x3F (?) */
    URL_RESERVED | URL_HOSTNAME,                     /* 0x40 (@) */
    URL_SAFE,                                        /* 0x41 (A) */
    URL_SAFE,                                        /* 0x42 (B) */
    URL_SAFE,                                        /* 0x43 (C) */
    URL_SAFE,                                        /* 0x44 (D) */
    URL_SAFE,                                        /* 0x45 (E) */
    URL_SAFE,                                        /* 0x46 (F) */
    URL_SAFE,                                        /* 0x47 (G) */
    URL_SAFE,                                        /* 0x48 (H) */
    URL_SAFE,                                        /* 0x49 (I) */
    URL_SAFE,                                        /* 0x4A (J) */
    URL_SAFE,                                        /* 0x4B (K) */
    URL_SAFE,                                        /* 0x4C (L) */
    URL_SAFE,                                        /* 0x4D (M) */
    URL_SAFE,                                        /* 0x4E (N) */
    URL_SAFE,                                        /* 0x4F (O) */
    URL_SAFE,                                        /* 0x50 (P) */
    URL_SAFE,                                        /* 0x51 (Q) */
    URL_SAFE,                                        /* 0x52 (R) */
    URL_SAFE,                                        /* 0x53 (S) */
    URL_SAFE,                                        /* 0x54 (T) */
    URL_SAFE,                                        /* 0x55 (U) */
    URL_SAFE,                                        /* 0x56 (V) */
    URL_SAFE,                                        /* 0x57 (W) */
    URL_SAFE,                                        /* 0x58 (X) */
    URL_SAFE,                                        /* 0x59 (Y) */
    URL_SAFE,                                        /* 0x5A (Z) */
    URL_UNSAFE,                                      /* 0x5B ([) */
    URL_UNSAFE,                                      /* 0x5C (\) */
    URL_UNSAFE,                                      /* 0x5D (]) */
    URL_UNSAFE,                                      /* 0x5E (^) */
    URL_SAFE,                                        /* 0x5F (_) */
    URL_UNSAFE,                                      /* 0x60 (`) */
    URL_SAFE,                                        /* 0x61 (a) */
    URL_SAFE,                                        /* 0x62 (b) */
    URL_SAFE,                                        /* 0x63 (c) */
    URL_SAFE,                                        /* 0x64 (d) */
    URL_SAFE,                                        /* 0x65 (e) */
    URL_SAFE,                                        /* 0x66 (f) */
    URL_SAFE,                                        /* 0x67 (g) */
    URL_SAFE,                                        /* 0x68 (h) */
    URL_SAFE,                                        /* 0x69 (i) */
    URL_SAFE,                                        /* 0x6A (j) */
    URL_SAFE,                                        /* 0x6B (k) */
    URL_SAFE,                                        /* 0x6C (l) */
    URL_SAFE,                                        /* 0x6D (m) */
    URL_SAFE,                                        /* 0x6E (n) */
    URL_SAFE,                                        /* 0x6F (o) */
    URL_SAFE,                                        /* 0x70 (p) */
    URL_SAFE,                                        /* 0x71 (q) */
    URL_SAFE,                                        /* 0x72 (r) */
    URL_SAFE,                                        /* 0x73 (s) */
    URL_SAFE,                                        /* 0x74 (t) */
    URL_SAFE,                                        /* 0x75 (u) */
    URL_SAFE,                                        /* 0x76 (v) */
    URL_SAFE,                                        /* 0x77 (w) */
    URL_SAFE,                                        /* 0x78 (x) */
    URL_SAFE,                                        /* 0x79 (y) */
    URL_SAFE,                                        /* 0x7A (z) */
    URL_UNSAFE,                                      /* 0x7B ({) */
    URL_UNSAFE,                                      /* 0x7C (|) */
    URL_UNSAFE,                                      /* 0x7D (}) */
    URL_UNSAFE                                       /* 0x7E (~) */
};

static BOOL wh_is_unsafe_wchar(WCHAR wc, BYTE mask) {
    if (wc <= 0x0020u || wc >= 0x007Fu) {
        return TRUE;
    }
    return (g_safety_list[wc - 0x0021u] & (URL_UNSAFE | mask)) != 0;
}

static BOOL wh_eq_ascii_i_w(LPCWSTR s, DWORD len, const char *lit) {
    DWORD i = 0;
    while (lit[i] != 0) {
        if (i >= len || s[i] > 0x7Fu) {
            return FALSE;
        }
        if (wh_upper_ascii((BYTE)s[i]) != wh_upper_ascii((BYTE)lit[i])) {
            return FALSE;
        }
        i++;
    }
    return i == len;
}

static INTERNET_SCHEME wh_match_scheme(LPCWSTR scheme, DWORD len, INTERNET_PORT *default_port) {
    if (wh_eq_ascii_i_w(scheme, len, "http")) {
        *default_port = INTERNET_DEFAULT_HTTP_PORT;
        return INTERNET_SCHEME_HTTP;
    }
    if (wh_eq_ascii_i_w(scheme, len, "https")) {
        *default_port = INTERNET_DEFAULT_HTTPS_PORT;
        return INTERNET_SCHEME_HTTPS;
    }
    *default_port = INTERNET_DEFAULT_PORT;
    return INTERNET_SCHEME_DEFAULT;
}

static BOOL wh_decode_component_w(LPCWSTR src, DWORD src_len, LPWSTR dst, DWORD dst_cap, DWORD *out_len) {
    DWORD w = 0;
    for (DWORD i = 0; i < src_len; i++) {
        WCHAR ch = src[i];
        if (ch == '%' && i + 2u < src_len) {
            int hi = wh_hex_val(src[i + 1u]);
            int lo = wh_hex_val(src[i + 2u]);
            if (hi >= 0 && lo >= 0) {
                ch = (WCHAR)((hi << 4) | lo);
                i += 2u;
            }
        }
        if (dst && w + 1u < dst_cap) {
            dst[w] = ch;
        }
        w++;
    }
    if (dst) {
        if (w + 1u > dst_cap) {
            *out_len = w + 1u;
            return FALSE;
        }
        dst[w] = 0;
    }
    *out_len = w;
    return TRUE;
}

static BOOL wh_escape_component_w(LPCWSTR src, DWORD src_len, DWORD flags, LPWSTR dst, DWORD dst_cap, DWORD *out_len) {
    BYTE mask = URL_SCHEME_HTTP;
    DWORD w = 0;
    for (DWORD i = 0; i < src_len; i++) {
        WCHAR ch = src[i];
        BOOL need_esc = FALSE;
        if (flags & ICU_ENCODE_SPACES_ONLY) {
            need_esc = (ch == ' ');
        } else if (ch == '%') {
            need_esc = ((flags & ICU_ENCODE_PERCENT) != 0);
        } else {
            need_esc = wh_is_unsafe_wchar(ch, mask);
        }

        if (need_esc && ch <= 0xFFu) {
            if (dst && w + 3u < dst_cap) {
                dst[w]      = '%';
                dst[w + 1u] = wh_hex_digit((ch >> 4) & 0xFu);
                dst[w + 2u] = wh_hex_digit(ch & 0xFu);
            }
            w += 3u;
        } else {
            if (dst && w + 1u < dst_cap) {
                dst[w] = ch;
            }
            w++;
        }
    }
    if (dst) {
        if (w + 1u > dst_cap) {
            *out_len = w + 1u;
            return FALSE;
        }
        dst[w] = 0;
    }
    *out_len = w;
    return TRUE;
}

static BOOL wh_store_component(
    LPCWSTR src, DWORD src_len,
    LPWSTR *field_ptr, LPDWORD field_len,
    DWORD flags, BOOL allow_codec
) {
    if (*field_ptr == NULL && *field_len == 0u) {
        return TRUE;
    }
    if (*field_ptr == NULL) {
        *field_ptr = (LPWSTR)src;
        *field_len = src_len;
        return TRUE;
    }

    DWORD cap = *field_len;
    DWORD out_len = 0;
    if (allow_codec && (flags & ICU_DECODE)) {
        if (!wh_decode_component_w(src, src_len, *field_ptr, cap, &out_len)) {
            *field_len = out_len;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        *field_len = out_len;
        return TRUE;
    }
    if (allow_codec && (flags & ICU_ESCAPE)) {
        if (!wh_escape_component_w(src, src_len, flags, *field_ptr, cap, &out_len)) {
            *field_len = out_len;
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        *field_len = out_len;
        return TRUE;
    }
    if (src_len + 1u > cap) {
        *field_len = src_len + 1u;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    for (DWORD i = 0; i < src_len; i++) {
        (*field_ptr)[i] = src[i];
    }
    (*field_ptr)[src_len] = 0;
    *field_len = src_len;
    return TRUE;
}

WASM_EXPORT BOOL WinHttpEscapeUrlW(
    LPCWSTR src, DWORD src_len, DWORD flags, LPWSTR dst, LPDWORD dst_len
) {
    if (!src || !dst_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (src_len == 0u) {
        src_len = (DWORD)wh_wcslen(src);
    }
    DWORD out_len = 0;
    DWORD cap = dst ? *dst_len : 0u;
    if (!wh_escape_component_w(src, src_len, flags, dst, cap, &out_len)) {
        *dst_len = out_len;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    *dst_len = dst ? out_len : (out_len + 1u);
    return TRUE;
}

WASM_EXPORT BOOL WinHttpUnescapeUrlW(
    LPCWSTR src, DWORD src_len, LPWSTR dst, LPDWORD dst_len
) {
    if (!src || !dst_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (src_len == 0u) {
        src_len = (DWORD)wh_wcslen(src);
    }
    DWORD out_len = 0;
    DWORD cap = dst ? *dst_len : 0u;
    if (!wh_decode_component_w(src, src_len, dst, cap, &out_len)) {
        *dst_len = out_len;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    *dst_len = dst ? out_len : (out_len + 1u);
    return TRUE;
}

/*
 * WinHttpCrackUrl: cracks an HTTP or HTTPS URL into URL_COMPONENTSW.
 * Follows winhttp.h pointer/length contract and parseurl.cxx scheme table.
 */
WASM_EXPORT BOOL WinHttpCrackUrl(
    LPCWSTR pwszUrl, DWORD dwUrlLength, DWORD dwFlags, LPURL_COMPONENTSW lpUrlComponents
) {
    if (!pwszUrl || !lpUrlComponents || lpUrlComponents->dwStructSize != sizeof(URL_COMPONENTSW)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dwFlags & ICU_ESCAPE) && (dwFlags & ICU_DECODE)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    DWORD len = (dwUrlLength == 0u) ? (DWORD)wh_wcslen(pwszUrl) : dwUrlLength;
    if (len == 0u) {
        g_last_error = ERROR_WINHTTP_INVALID_URL;
        return FALSE;
    }

    /* Locate "://" scheme separator */
    DWORD scheme_len = 0;
    BOOL found_sep = FALSE;
    for (DWORD i = 0; i < len; i++) {
        if (pwszUrl[i] == ':') {
            if (i + 2u < len && pwszUrl[i + 1u] == '/' && pwszUrl[i + 2u] == '/') {
                scheme_len = i;
                found_sep = TRUE;
            }
            break;
        }
    }
    if (!found_sep || scheme_len == 0u) {
        g_last_error = ERROR_WINHTTP_UNRECOGNIZED_SCHEME;
        return FALSE;
    }

    INTERNET_PORT port = INTERNET_DEFAULT_PORT;
    INTERNET_SCHEME scheme = wh_match_scheme(pwszUrl, scheme_len, &port);
    if (scheme == INTERNET_SCHEME_DEFAULT) {
        g_last_error = ERROR_WINHTTP_UNRECOGNIZED_SCHEME;
        return FALSE;
    }

    DWORD pos = scheme_len + 3u;
    /* Find end of authority */
    DWORD auth_end = pos;
    while (auth_end < len &&
           pwszUrl[auth_end] != '/' &&
           pwszUrl[auth_end] != '?' &&
           pwszUrl[auth_end] != '#') {
        auth_end++;
    }
    if (auth_end == pos) {
        g_last_error = ERROR_WINHTTP_INVALID_URL;
        return FALSE;
    }

    /* Optional userinfo: user[:pass]@ */
    DWORD user_pos = pos, user_len = 0;
    DWORD pass_pos = pos, pass_len = 0;
    DWORD host_start = pos;
    for (DWORD i = auth_end; i > pos; i--) {
        if (pwszUrl[i - 1u] == '@') {
            DWORD ui_end = i - 1u;
            DWORD colon = ui_end;
            for (DWORD j = pos; j < ui_end; j++) {
                if (pwszUrl[j] == ':') {
                    colon = j;
                    break;
                }
            }
            user_len = colon - pos;
            if (colon < ui_end) {
                pass_pos = colon + 1u;
                pass_len = ui_end - pass_pos;
            }
            host_start = i;
            break;
        }
    }
    if (host_start >= auth_end) {
        g_last_error = ERROR_WINHTTP_INVALID_URL;
        return FALSE;
    }

    /* Host and optional :port (handles bracketed IPv6 literals) */
    DWORD host_len = 0;
    DWORD port_pos = auth_end;
    if (pwszUrl[host_start] == '[') {
        DWORD close_br = host_start + 1u;
        while (close_br < auth_end && pwszUrl[close_br] != ']') {
            close_br++;
        }
        if (close_br >= auth_end || close_br == host_start + 1u) {
            g_last_error = ERROR_WINHTTP_INVALID_URL;
            return FALSE;
        }
        host_len = (close_br - host_start) + 1u;
        if (close_br + 1u < auth_end) {
            if (pwszUrl[close_br + 1u] != ':') {
                g_last_error = ERROR_WINHTTP_INVALID_URL;
                return FALSE;
            }
            port_pos = close_br + 2u;
        }
    } else {
        DWORD colon = auth_end;
        for (DWORD i = host_start; i < auth_end; i++) {
            if (pwszUrl[i] == ':') {
                colon = i;
                break;
            }
        }
        host_len = colon - host_start;
        if (colon < auth_end) {
            port_pos = colon + 1u;
        }
    }
    if (host_len == 0u) {
        g_last_error = ERROR_WINHTTP_INVALID_URL;
        return FALSE;
    }

    if (port_pos < auth_end) {
        DWORD pval = 0;
        for (DWORD i = port_pos; i < auth_end; i++) {
            if (pwszUrl[i] < '0' || pwszUrl[i] > '9') {
                g_last_error = ERROR_WINHTTP_INVALID_URL;
                return FALSE;
            }
            pval = pval * 10u + (DWORD)(pwszUrl[i] - '0');
            if (pval > 65535u) {
                g_last_error = ERROR_WINHTTP_INVALID_URL;
                return FALSE;
            }
        }
        if (pval == 0u) {
            g_last_error = ERROR_WINHTTP_INVALID_URL;
            return FALSE;
        }
        port = (INTERNET_PORT)pval;
    }

    /* Path and extra info (?query or #fragment) */
    DWORD path_pos = auth_end;
    DWORD extra_pos = len;
    for (DWORD i = auth_end; i < len; i++) {
        if (pwszUrl[i] == '?' || pwszUrl[i] == '#') {
            extra_pos = i;
            break;
        }
    }
    DWORD path_len = extra_pos - path_pos;
    DWORD extra_len = len - extra_pos;

    lpUrlComponents->nScheme = scheme;
    lpUrlComponents->nPort = port;

    if (!wh_store_component(pwszUrl, scheme_len,
            &lpUrlComponents->lpszScheme, &lpUrlComponents->dwSchemeLength, dwFlags, FALSE)) {
        return FALSE;
    }
    if (!wh_store_component(pwszUrl + host_start, host_len,
            &lpUrlComponents->lpszHostName, &lpUrlComponents->dwHostNameLength, dwFlags, FALSE)) {
        return FALSE;
    }
    if (!wh_store_component(pwszUrl + user_pos, user_len,
            &lpUrlComponents->lpszUserName, &lpUrlComponents->dwUserNameLength, dwFlags, TRUE)) {
        return FALSE;
    }
    if (!wh_store_component(pwszUrl + pass_pos, pass_len,
            &lpUrlComponents->lpszPassword, &lpUrlComponents->dwPasswordLength, dwFlags, TRUE)) {
        return FALSE;
    }
    if (!wh_store_component(pwszUrl + path_pos, path_len,
            &lpUrlComponents->lpszUrlPath, &lpUrlComponents->dwUrlPathLength, dwFlags, TRUE)) {
        return FALSE;
    }
    if (!wh_store_component(pwszUrl + extra_pos, extra_len,
            &lpUrlComponents->lpszExtraInfo, &lpUrlComponents->dwExtraInfoLength, dwFlags, TRUE)) {
        return FALSE;
    }

    return TRUE;
}

static DWORD wh_comp_len(LPCWSTR s, DWORD len) {
    if (!s) return 0u;
    return (len == 0u) ? (DWORD)wh_wcslen(s) : len;
}

static void wh_append_w(LPWSTR dst, DWORD cap, DWORD *pos, LPCWSTR src, DWORD len) {
    for (DWORD i = 0; i < len; i++) {
        if (dst && *pos < cap) {
            dst[*pos] = src[i];
        }
        (*pos)++;
    }
}

static void wh_append_ascii(LPWSTR dst, DWORD cap, DWORD *pos, const char *lit) {
    for (DWORD i = 0; lit[i] != 0; i++) {
        if (dst && *pos < cap) {
            dst[*pos] = (WCHAR)lit[i];
        }
        (*pos)++;
    }
}

/*
 * WinHttpCreateUrl: assembles URL_COMPONENTSW into a URL string.
 */
WASM_EXPORT BOOL WinHttpCreateUrl(
    LPURL_COMPONENTSW lpUrlComponents, DWORD dwFlags, LPWSTR pwszUrl, LPDWORD pdwUrlLength
) {
    if (!lpUrlComponents || !pdwUrlLength || lpUrlComponents->dwStructSize != sizeof(URL_COMPONENTSW)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    const char *scheme_lit = NULL;
    DWORD scheme_len = wh_comp_len(lpUrlComponents->lpszScheme, lpUrlComponents->dwSchemeLength);
    INTERNET_PORT default_port = INTERNET_DEFAULT_PORT;

    if (lpUrlComponents->lpszScheme && scheme_len > 0u) {
        wh_match_scheme(lpUrlComponents->lpszScheme, scheme_len, &default_port);
    } else if (lpUrlComponents->nScheme == INTERNET_SCHEME_HTTP) {
        scheme_lit = "http";
        default_port = INTERNET_DEFAULT_HTTP_PORT;
    } else if (lpUrlComponents->nScheme == INTERNET_SCHEME_HTTPS) {
        scheme_lit = "https";
        default_port = INTERNET_DEFAULT_HTTPS_PORT;
    } else {
        g_last_error = ERROR_WINHTTP_UNRECOGNIZED_SCHEME;
        return FALSE;
    }

    DWORD host_len = wh_comp_len(lpUrlComponents->lpszHostName, lpUrlComponents->dwHostNameLength);
    if (!lpUrlComponents->lpszHostName || host_len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    DWORD user_len = wh_comp_len(lpUrlComponents->lpszUserName, lpUrlComponents->dwUserNameLength);
    DWORD pass_len = wh_comp_len(lpUrlComponents->lpszPassword, lpUrlComponents->dwPasswordLength);
    DWORD path_len = wh_comp_len(lpUrlComponents->lpszUrlPath, lpUrlComponents->dwUrlPathLength);
    DWORD extra_len = wh_comp_len(lpUrlComponents->lpszExtraInfo, lpUrlComponents->dwExtraInfoLength);

    BOOL host_has_colon = FALSE;
    for (DWORD i = 0; i < host_len; i++) {
        if (lpUrlComponents->lpszHostName[i] == ':') {
            host_has_colon = TRUE;
            break;
        }
    }
    BOOL need_brackets = host_has_colon && lpUrlComponents->lpszHostName[0] != '[';

    BOOL emit_port = (lpUrlComponents->nPort != INTERNET_DEFAULT_PORT &&
                      lpUrlComponents->nPort != default_port);

    DWORD cap = (pwszUrl && *pdwUrlLength > 0u) ? (*pdwUrlLength - 1u) : 0u;
    DWORD pos = 0;
    LPWSTR dst = pwszUrl;

    if (scheme_lit) {
        wh_append_ascii(dst, cap, &pos, scheme_lit);
    } else {
        wh_append_w(dst, cap, &pos, lpUrlComponents->lpszScheme, scheme_len);
    }
    wh_append_ascii(dst, cap, &pos, "://");

    if (user_len > 0u) {
        wh_append_w(dst, cap, &pos, lpUrlComponents->lpszUserName, user_len);
        if (pass_len > 0u) {
            wh_append_ascii(dst, cap, &pos, ":");
            wh_append_w(dst, cap, &pos, lpUrlComponents->lpszPassword, pass_len);
        }
        wh_append_ascii(dst, cap, &pos, "@");
    }

    if (need_brackets) wh_append_ascii(dst, cap, &pos, "[");
    wh_append_w(dst, cap, &pos, lpUrlComponents->lpszHostName, host_len);
    if (need_brackets) wh_append_ascii(dst, cap, &pos, "]");

    if (emit_port) {
        char pbuf[8];
        DWORD pval = lpUrlComponents->nPort;
        int idx = 0;
        do {
            pbuf[idx++] = (char)('0' + (pval % 10u));
            pval /= 10u;
        } while (pval > 0u);
        wh_append_ascii(dst, cap, &pos, ":");
        while (idx > 0) {
            WCHAR wc = (WCHAR)pbuf[--idx];
            if (dst && pos < cap) {
                dst[pos] = wc;
            }
            pos++;
        }
    }

    if (path_len > 0u) {
        if (lpUrlComponents->lpszUrlPath[0] != '/') {
            wh_append_ascii(dst, cap, &pos, "/");
        }
        if (dwFlags & ICU_ESCAPE) {
            DWORD esc_len = 0;
            DWORD rem = (dst && pos < cap) ? (cap - pos + 1u) : 0u;
            LPWSTR esc_dst = (dst && pos < cap) ? (dst + pos) : NULL;
            BOOL ok = wh_escape_component_w(lpUrlComponents->lpszUrlPath, path_len, dwFlags, esc_dst, rem, &esc_len);
            if (esc_dst && !ok && esc_len > 0u) {
                esc_len -= 1u;
            }
            pos += esc_len;
        } else {
            wh_append_w(dst, cap, &pos, lpUrlComponents->lpszUrlPath, path_len);
        }
    } else if (extra_len > 0u) {
        wh_append_ascii(dst, cap, &pos, "/");
    }

    if (extra_len > 0u) {
        wh_append_w(dst, cap, &pos, lpUrlComponents->lpszExtraInfo, extra_len);
    }

    if (!pwszUrl || *pdwUrlLength < pos + 1u) {
        *pdwUrlLength = pos + 1u;
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }

    pwszUrl[pos] = 0;
    *pdwUrlLength = pos;
    return TRUE;
}

/* ---- Chunked transfer decoder (inetcore/winhttp/v5.1/http/chunkflt.cxx) ---- */

static const BYTE g_chunk_token_table[128] = {
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_LF,    CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_CR,    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,

    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,

    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,

    CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT,
    CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT,
    CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_COLON, CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,

    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT,
    CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,

    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,

    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT,
    CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DIGIT, CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,

    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,
    CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA,  CHUNK_TOKEN_DATA
};

static const BYTE g_chunk_next_state[CHUNK_DECODE_STATE_LAST + 1][CHUNK_TOKEN_LAST + 1] = {
    /* START */
    { CHUNK_DECODE_STATE_SIZE, CHUNK_DECODE_STATE_SIZE, CHUNK_DECODE_STATE_SIZE, CHUNK_DECODE_STATE_SIZE, CHUNK_DECODE_STATE_SIZE },
    /* SIZE */
    { CHUNK_DECODE_STATE_SIZE, CHUNK_DECODE_STATE_SIZE_CRLF, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_EXT, CHUNK_DECODE_STATE_EXT },
    /* SIZE_CRLF */
    { CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_SIZE_CRLF, CHUNK_DECODE_STATE_DATA, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR },
    /* EXT */
    { CHUNK_DECODE_STATE_EXT, CHUNK_DECODE_STATE_SIZE_CRLF, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_EXT, CHUNK_DECODE_STATE_EXT },
    /* DATA */
    { CHUNK_DECODE_STATE_SIZE, CHUNK_DECODE_STATE_DATA_CRLF, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_DATA, CHUNK_DECODE_STATE_ERROR },
    /* DATA_CRLF */
    { CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_DATA_CRLF, CHUNK_DECODE_STATE_SIZE, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR },
    /* FOOTER_NAME */
    { CHUNK_DECODE_STATE_FOOTER_NAME, CHUNK_DECODE_STATE_FINAL_CRLF, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_FOOTER_VALUE, CHUNK_DECODE_STATE_FOOTER_NAME },
    /* FOOTER_VALUE */
    { CHUNK_DECODE_STATE_FOOTER_VALUE, CHUNK_DECODE_STATE_FOOTER_CRLF, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_FOOTER_VALUE, CHUNK_DECODE_STATE_FOOTER_VALUE },
    /* FOOTER_CRLF */
    { CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_FINAL_CRLF, CHUNK_DECODE_STATE_FOOTER_NAME, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR },
    /* FINAL_CRLF */
    { CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_FINAL_CRLF, CHUNK_DECODE_STATE_FINISHED, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR },
    /* QUOTED_DATA */
    { CHUNK_DECODE_STATE_QUOTED_DATA, CHUNK_DECODE_STATE_QUOTED_DATA, CHUNK_DECODE_STATE_QUOTED_DATA, CHUNK_DECODE_STATE_QUOTED_DATA, CHUNK_DECODE_STATE_QUOTED_DATA },
    /* ERROR */
    { CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR },
    /* FINISHED */
    { CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR, CHUNK_DECODE_STATE_ERROR }
};

WASM_EXPORT void WinHttpChunkReset(WINHTTP_CHUNK_CTX *ctx) {
    if (!ctx) return;
    ctx->dwState = CHUNK_DECODE_STATE_START;
    ctx->dwQuoteExitState = CHUNK_DECODE_STATE_START;
    ctx->dwParsedSize = 0u;
}

WASM_EXPORT DWORD WinHttpChunkGetState(const WINHTTP_CHUNK_CTX *ctx) {
    return ctx ? ctx->dwState : CHUNK_DECODE_STATE_ERROR;
}

WASM_EXPORT BOOL WinHttpChunkIsFinished(const WINHTTP_CHUNK_CTX *ctx) {
    return (ctx && ctx->dwState == CHUNK_DECODE_STATE_FINISHED) ? TRUE : FALSE;
}

WASM_EXPORT DWORD WinHttpChunkDecode(
    WINHTTP_CHUNK_CTX *ctx,
    LPBYTE pInBuffer,
    DWORD dwInBufSize,
    LPDWORD pdwBytesRead,
    LPDWORD pdwBytesWritten
) {
    if (!ctx || !pInBuffer || !pdwBytesRead || !pdwBytesWritten) {
        return ERROR_INVALID_PARAMETER;
    }

    *pdwBytesRead = 0u;
    *pdwBytesWritten = 0u;

    LPBYTE cur = pInBuffer;
    LPBYTE out_pos = pInBuffer;

    while (*pdwBytesRead < dwInBufSize && ctx->dwState != CHUNK_DECODE_STATE_ERROR) {
        BYTE ch = *cur;
        BYTE tok = (ch & 0x80u) ? CHUNK_TOKEN_DATA : g_chunk_token_table[ch];
        DWORD prev_state = ctx->dwState;
        BOOL use_matrix = FALSE;

        switch (ctx->dwState) {
            case CHUNK_DECODE_STATE_START:
                WinHttpChunkReset(ctx);
                ctx->dwState = CHUNK_DECODE_STATE_SIZE;
                prev_state = CHUNK_DECODE_STATE_SIZE;
                /* fall through */
            case CHUNK_DECODE_STATE_SIZE:
                if (tok == CHUNK_TOKEN_DIGIT) {
                    if (ctx->dwParsedSize & 0xF0000000u) {
                        ctx->dwState = CHUNK_DECODE_STATE_ERROR;
                        break;
                    }
                    DWORD digit = (DWORD)(ch - (ch & 0xF0u) + ((ch & 0x40u) ? 9u : 0u));
                    ctx->dwParsedSize = (ctx->dwParsedSize << 4) + digit;
                } else {
                    use_matrix = TRUE;
                }
                break;

            case CHUNK_DECODE_STATE_SIZE_CRLF:
                if (ctx->dwParsedSize == 0u && tok == CHUNK_TOKEN_LF) {
                    ctx->dwState = CHUNK_DECODE_STATE_FOOTER_NAME;
                } else {
                    use_matrix = TRUE;
                }
                break;

            case CHUNK_DECODE_STATE_DATA: {
                DWORD rem = dwInBufSize - (DWORD)(cur - pInBuffer);
                if (ctx->dwParsedSize <= rem) {
                    DWORD chunk_sz = ctx->dwParsedSize;
                    if (out_pos != cur) {
                        wh_memmove(out_pos, cur, chunk_sz);
                    }
                    cur += chunk_sz - 1u;
                    *pdwBytesRead += chunk_sz - 1u;
                    *pdwBytesWritten += chunk_sz;
                    out_pos += chunk_sz;
                    ctx->dwParsedSize = 0u;
                    ctx->dwState = CHUNK_DECODE_STATE_DATA_CRLF;
                } else {
                    if (out_pos != cur) {
                        wh_memmove(out_pos, cur, rem);
                    }
                    *pdwBytesWritten += rem;
                    ctx->dwParsedSize -= rem;
                    *pdwBytesRead += rem - 1u;
                    cur = pInBuffer + dwInBufSize - 1u;
                }
                break;
            }

            case CHUNK_DECODE_STATE_EXT:
            case CHUNK_DECODE_STATE_FOOTER_VALUE:
                if (ch == '"') {
                    ctx->dwQuoteExitState = ctx->dwState;
                    ctx->dwState = CHUNK_DECODE_STATE_QUOTED_DATA;
                } else {
                    use_matrix = TRUE;
                }
                break;

            case CHUNK_DECODE_STATE_QUOTED_DATA:
                if (ch == '"') {
                    ctx->dwState = ctx->dwQuoteExitState;
                } else {
                    use_matrix = TRUE;
                }
                break;

            default:
                use_matrix = TRUE;
                break;
        }

        if (use_matrix) {
            ctx->dwState = g_chunk_next_state[prev_state][tok];
        }

        (*pdwBytesRead)++;
        cur++;
    }

    if (ctx->dwState == CHUNK_DECODE_STATE_ERROR) {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
    }
    return ERROR_SUCCESS;
}

/* ---- HTTP status line & header parsers ---- */

WASM_EXPORT BOOL WinHttpParseUint32A(
    LPCBYTE buf, DWORD len, LPDWORD out_val, LPDWORD consumed
) {
    if (!buf || !out_val) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD i = 0;
    DWORD val = 0;
    BOOL any = FALSE;
    while (i < len && buf[i] >= '0' && buf[i] <= '9') {
        DWORD d = (DWORD)(buf[i] - '0');
        if (val > (0xFFFFFFFFu - d) / 10u) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        val = val * 10u + d;
        any = TRUE;
        i++;
    }
    if (!any) {
        return FALSE;
    }
    *out_val = val;
    if (consumed) {
        *consumed = i;
    }
    return TRUE;
}

WASM_EXPORT BOOL WinHttpHeaderNameEqualI(
    LPCBYTE a, DWORD a_len, LPCBYTE b, DWORD b_len
) {
    if (!a || !b || a_len != b_len) {
        return FALSE;
    }
    for (DWORD i = 0; i < a_len; i++) {
        if (wh_upper_ascii(a[i]) != wh_upper_ascii(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL WinHttpParseStatusLine(
    LPCBYTE buf,
    DWORD len,
    LPDWORD major_ver,
    LPDWORD minor_ver,
    LPDWORD status_code,
    LPDWORD reason_offset,
    LPDWORD reason_len
) {
    if (!buf || len < 12u || !major_ver || !minor_ver || !status_code) {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return FALSE;
    }
    /* Expect "HTTP/<major>.<minor> <3-digit code>[ <reason>][\r\n]" */
    if (wh_upper_ascii(buf[0]) != 'H' ||
        wh_upper_ascii(buf[1]) != 'T' ||
        wh_upper_ascii(buf[2]) != 'T' ||
        wh_upper_ascii(buf[3]) != 'P' ||
        buf[4] != '/') {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return FALSE;
    }

    DWORD pos = 5u;
    DWORD maj = 0, min = 0, c1 = 0, c2 = 0;
    if (!WinHttpParseUint32A(buf + pos, len - pos, &maj, &c1)) {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return FALSE;
    }
    pos += c1;
    if (pos >= len || buf[pos] != '.') {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return FALSE;
    }
    pos++;
    if (!WinHttpParseUint32A(buf + pos, len - pos, &min, &c2)) {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return FALSE;
    }
    pos += c2;

    if (pos >= len || buf[pos] != ' ') {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return FALSE;
    }
    while (pos < len && buf[pos] == ' ') {
        pos++;
    }

    if (pos + 3u > len ||
        buf[pos] < '0' || buf[pos] > '9' ||
        buf[pos + 1u] < '0' || buf[pos + 1u] > '9' ||
        buf[pos + 2u] < '0' || buf[pos + 2u] > '9') {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return FALSE;
    }
    DWORD code = (DWORD)(buf[pos] - '0') * 100u +
                 (DWORD)(buf[pos + 1u] - '0') * 10u +
                 (DWORD)(buf[pos + 2u] - '0');
    pos += 3u;

    while (pos < len && buf[pos] == ' ') {
        pos++;
    }
    DWORD r_off = pos;
    while (pos < len && buf[pos] != '\r' && buf[pos] != '\n') {
        pos++;
    }
    DWORD r_end = pos;
    while (r_end > r_off && wh_is_ows(buf[r_end - 1u])) {
        r_end--;
    }

    *major_ver = maj;
    *minor_ver = min;
    *status_code = code;
    if (reason_offset) *reason_offset = r_off;
    if (reason_len) *reason_len = r_end - r_off;
    return TRUE;
}

WASM_EXPORT BOOL WinHttpParseHeaderLine(
    LPCBYTE buf,
    DWORD len,
    LPDWORD name_offset,
    LPDWORD name_len,
    LPDWORD value_offset,
    LPDWORD value_len,
    LPDWORD line_consumed
) {
    if (!buf || !name_offset || !name_len || !value_offset || !value_len || !line_consumed) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    DWORD end = 0;
    while (end < len && buf[end] != '\r' && buf[end] != '\n') {
        end++;
    }
    DWORD next = end;
    if (next < len && buf[next] == '\r') next++;
    if (next < len && buf[next] == '\n') next++;
    *line_consumed = next;

    /* Empty line marks end of header section */
    if (end == 0u) {
        *name_offset = 0u;
        *name_len = 0u;
        *value_offset = 0u;
        *value_len = 0u;
        return FALSE;
    }

    DWORD colon = end;
    for (DWORD i = 0; i < end; i++) {
        if (buf[i] == ':') {
            colon = i;
            break;
        }
    }
    if (colon == 0u || colon >= end) {
        g_last_error = ERROR_WINHTTP_INVALID_SERVER_RESPONSE;
        return FALSE;
    }

    DWORD n_end = colon;
    while (n_end > 0u && wh_is_ows(buf[n_end - 1u])) {
        n_end--;
    }
    DWORD v_start = colon + 1u;
    while (v_start < end && wh_is_ows(buf[v_start])) {
        v_start++;
    }
    DWORD v_end = end;
    while (v_end > v_start && wh_is_ows(buf[v_end - 1u])) {
        v_end--;
    }

    *name_offset = 0u;
    *name_len = n_end;
    *value_offset = v_start;
    *value_len = v_end - v_start;
    return TRUE;
}

WASM_EXPORT BOOL WinHttpFindHeaderValueA(
    LPCBYTE headers,
    DWORD headers_len,
    LPCBYTE name,
    DWORD name_len,
    LPDWORD value_offset,
    LPDWORD value_len
) {
    if (!headers || !name || name_len == 0u || !value_offset || !value_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    DWORD pos = 0;
    while (pos < headers_len) {
        DWORD n_off = 0, n_len = 0, v_off = 0, v_len = 0, consumed = 0;
        if (!WinHttpParseHeaderLine(headers + pos, headers_len - pos,
                &n_off, &n_len, &v_off, &v_len, &consumed)) {
            if (consumed == 0u) break;
            pos += consumed;
            continue;
        }
        if (WinHttpHeaderNameEqualI(headers + pos + n_off, n_len, name, name_len)) {
            *value_offset = pos + v_off;
            *value_len = v_len;
            return TRUE;
        }
        if (consumed == 0u) break;
        pos += consumed;
    }
    return FALSE;
}
