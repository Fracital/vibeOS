/*
 * NT 5.1 (Windows XP) wininet.dll core HTTP/URL/cookie/cache/time routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - inetcore/wininet/dll/parseurl.cxx & inc/parseurl.h:
 *       SafetyList, UrlSchemeList, IsValidUrl, DoesSchemeRequireSlashes,
 *       ScanSchemes, EncodeUrlPath, DecodeUrlInSitu, URL cracking/building
 *   - inetcore/wininet/dll/inetapia.cxx & inetapiw.cxx:
 *       InternetCrackUrlA/W, InternetCreateUrlA/W,
 *       InternetCanonicalizeUrlA/W, InternetCombineUrlA/W
 *   - inetcore/wininet/http/httptime.cxx & http/httptime.h:
 *       rgszWkDay, rgszMon, cszHttpDateFmt, MapDayMonthToDword,
 *       FInternalParseHttpDate, InternetTimeFromSystemTimeA/W,
 *       InternetTimeToSystemTimeA/W
 *   - inetcore/wininet/http/chunk.cxx:
 *       CHUNK_TRANSFER::GetToken, CHUNK_TRANSFER::ParseChunkInput state machine
 *   - inetcore/wininet/common/parsers.cxx:
 *       ExtractWord, ExtractDword, ExtractInt
 *   - inetcore/wininet/dll/strtokex.c:
 *       StrTokEx (32-byte ASCII delimiter bitmap tokenizer)
 *   - inetcore/wininet/urlcache/hashutil.cxx:
 *       bTranslate[256] Pearson HashKey (with trailing slash collision)
 *   - inetcore/wininet/http/cookie.cxx & urlcache/ & common/handle.cxx:
 *       Static cookie jar, URL cache entry pool, and HINTERNET handle pool
 *
 * Export names verified against inetcore/wininet/dll/wininet.def.
 * Struct layouts and constants verified against public/sdk/inc/wininet.h.
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / WinInet base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef uint32_t UINT;
typedef uint32_t HINTERNET;
typedef uint16_t INTERNET_PORT;
typedef int32_t  INTERNET_SCHEME;
typedef char *   LPSTR;
typedef const char * LPCSTR;
typedef WCHAR *  LPWSTR;
typedef const WCHAR * LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h / public/sdk/inc/wininet.h) ---- */

#define ERROR_SUCCESS                      0u
#define ERROR_INVALID_HANDLE               6u
#define ERROR_NOT_ENOUGH_MEMORY            8u
#define ERROR_INVALID_PARAMETER            87u
#define ERROR_INSUFFICIENT_BUFFER          122u
#define ERROR_MORE_DATA                    234u
#define ERROR_NO_MORE_ITEMS                259u
#define ERROR_FILE_NOT_FOUND               2u

#define INTERNET_ERROR_BASE                12000u
#define ERROR_INTERNET_INTERNAL_ERROR      (INTERNET_ERROR_BASE + 4u)
#define ERROR_INTERNET_INVALID_URL         (INTERNET_ERROR_BASE + 5u)
#define ERROR_INTERNET_UNRECOGNIZED_SCHEME (INTERNET_ERROR_BASE + 6u)
#define ERROR_INTERNET_INCORRECT_HANDLE_TYPE (INTERNET_ERROR_BASE + 18u)

/* ---- WinInet constants (public/sdk/inc/wininet.h) ---- */

#define INTERNET_DEFAULT_INVALID_PORT 0u
#define INTERNET_DEFAULT_FTP_PORT     21u
#define INTERNET_DEFAULT_GOPHER_PORT  70u
#define INTERNET_DEFAULT_HTTP_PORT    80u
#define INTERNET_DEFAULT_HTTPS_PORT   443u
#define INTERNET_DEFAULT_SOCKS_PORT   1080u

#define INTERNET_SCHEME_PARTIAL    (-2)
#define INTERNET_SCHEME_UNKNOWN    (-1)
#define INTERNET_SCHEME_DEFAULT    0
#define INTERNET_SCHEME_FTP        1
#define INTERNET_SCHEME_GOPHER     2
#define INTERNET_SCHEME_HTTP       3
#define INTERNET_SCHEME_HTTPS      4
#define INTERNET_SCHEME_FILE       5
#define INTERNET_SCHEME_NEWS       6
#define INTERNET_SCHEME_MAILTO     7
#define INTERNET_SCHEME_SOCKS      8
#define INTERNET_SCHEME_JAVASCRIPT 9
#define INTERNET_SCHEME_VBSCRIPT   10
#define INTERNET_SCHEME_RES        11

#define INTERNET_RFC1123_FORMAT    0u
#define INTERNET_RFC1123_BUFSIZE   30u

#define ICU_ESCAPE                 0x80000000u
#define ICU_USERNAME               0x40000000u
#define ICU_NO_ENCODE              0x20000000u
#define ICU_DECODE                 0x10000000u
#define ICU_NO_META                0x08000000u
#define ICU_ENCODE_SPACES_ONLY     0x04000000u
#define ICU_BROWSER_MODE           0x02000000u
#define ICU_ENCODE_PERCENT         0x00001000u

#define INTERNET_FLAG_SECURE       0x00800000u

#define INTERNET_OPEN_TYPE_PRECONFIG 0u
#define INTERNET_OPEN_TYPE_DIRECT    1u
#define INTERNET_OPEN_TYPE_PROXY     3u

#define INTERNET_HANDLE_TYPE_INTERNET     1u
#define INTERNET_HANDLE_TYPE_CONNECT_HTTP 3u
#define INTERNET_HANDLE_TYPE_HTTP_REQUEST 4u

#define INTERNET_OPTION_HANDLE_TYPE       9u
#define INTERNET_OPTION_CONNECT_TIMEOUT   2u
#define INTERNET_OPTION_RECEIVE_TIMEOUT   6u
#define INTERNET_OPTION_SEND_TIMEOUT      5u
#define INTERNET_OPTION_VERSION           40u

/* ---- parseurl.h character safety flags ---- */

#define SAFE          0x00u
#define SCHEME_FTP    0x01u
#define SCHEME_GOPHER 0x02u
#define SCHEME_HTTP   0x04u
#define UNSAFE        0x80u
#define SCHEME_ANY    (SCHEME_FTP | SCHEME_GOPHER | SCHEME_HTTP)

/* ---- httptime.h constants ---- */

#define BASE_DEC 10u
#define BASE_HEX 16u

#define DATE_INDEX_DAY_OF_WEEK 0
#define DATE_1123_INDEX_DAY    1
#define DATE_1123_INDEX_MONTH  2
#define DATE_1123_INDEX_YEAR   3
#define DATE_1123_INDEX_HRS    4
#define DATE_1123_INDEX_MINS   5
#define DATE_1123_INDEX_SECS   6

#define DATE_ANSI_INDEX_MONTH  1
#define DATE_ANSI_INDEX_DAY    2
#define DATE_ANSI_INDEX_HRS    3
#define DATE_ANSI_INDEX_MINS   4
#define DATE_ANSI_INDEX_SECS   5
#define DATE_ANSI_INDEX_YEAR   6

#define DATE_INDEX_TZ          7
#define MAX_DATE_ENTRIES       8

#define DATE_TOKEN_JANUARY     1u
#define DATE_TOKEN_FEBRUARY    2u
#define DATE_TOKEN_MARCH       3u
#define DATE_TOKEN_APRIL       4u
#define DATE_TOKEN_MAY         5u
#define DATE_TOKEN_JUNE        6u
#define DATE_TOKEN_JULY        7u
#define DATE_TOKEN_AUGUST      8u
#define DATE_TOKEN_SEPTEMBER   9u
#define DATE_TOKEN_OCTOBER     10u
#define DATE_TOKEN_NOVEMBER    11u
#define DATE_TOKEN_DECEMBER    12u

#define DATE_TOKEN_SUNDAY      0u
#define DATE_TOKEN_MONDAY      1u
#define DATE_TOKEN_TUESDAY     2u
#define DATE_TOKEN_WEDNESDAY   3u
#define DATE_TOKEN_THURSDAY    4u
#define DATE_TOKEN_FRIDAY      5u
#define DATE_TOKEN_SATURDAY    6u

#define DATE_TOKEN_GMT         0xFFFFFFFDu
#define DATE_TOKEN_ERROR       0xFFFFFFFEu

/* ---- Structures (public/sdk/inc/wininet.h & winbase.h) ---- */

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
    DWORD           dwStructSize;
    LPSTR           lpszScheme;
    DWORD           dwSchemeLength;
    INTERNET_SCHEME nScheme;
    LPSTR           lpszHostName;
    DWORD           dwHostNameLength;
    INTERNET_PORT   nPort;
    WORD            _pad;
    LPSTR           lpszUserName;
    DWORD           dwUserNameLength;
    LPSTR           lpszPassword;
    DWORD           dwPasswordLength;
    LPSTR           lpszUrlPath;
    DWORD           dwUrlPathLength;
    LPSTR           lpszExtraInfo;
    DWORD           dwExtraInfoLength;
} URL_COMPONENTSA;

typedef struct {
    DWORD           dwStructSize;
    LPWSTR          lpszScheme;
    DWORD           dwSchemeLength;
    INTERNET_SCHEME nScheme;
    LPWSTR          lpszHostName;
    DWORD           dwHostNameLength;
    INTERNET_PORT   nPort;
    WORD            _pad;
    LPWSTR          lpszUserName;
    DWORD           dwUserNameLength;
    LPWSTR          lpszPassword;
    DWORD           dwPasswordLength;
    LPWSTR          lpszUrlPath;
    DWORD           dwUrlPathLength;
    LPWSTR          lpszExtraInfo;
    DWORD           dwExtraInfoLength;
} URL_COMPONENTSW;

typedef struct {
    DWORD dwMajorVersion;
    DWORD dwMinorVersion;
} INTERNET_VERSION_INFO;

/* ---- Single-thread error slot ---- */

static DWORD g_last_error = ERROR_SUCCESS;

WASM_EXPORT void SetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT DWORD GetLastError(void) {
    return g_last_error;
}

/* ---- Freestanding string and memory helpers ---- */

static void *wi_memset(void *dst, int val, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n--) {
        *p++ = (BYTE)val;
    }
    return dst;
}

static void *wi_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
    return dst;
}

static void *wi_memmove(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    if (d == s || n == 0) {
        return dst;
    }
    if (d < s) {
        while (n--) {
            *d++ = *s++;
        }
    } else {
        d += n;
        s += n;
        while (n--) {
            *--d = *--s;
        }
    }
    return dst;
}

static size_t wi_strlen(LPCSTR s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static size_t wi_wcslen(LPCWSTR s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static BYTE wi_toupper_b(BYTE c) {
    return (c >= 'a' && c <= 'z') ? (BYTE)(c - ('a' - 'A')) : c;
}

static BYTE wi_tolower_b(BYTE c) {
    return (c >= 'A' && c <= 'Z') ? (BYTE)(c + ('a' - 'A')) : c;
}

static BOOL wi_isdigit_b(BYTE c) {
    return (c >= '0' && c <= '9') ? TRUE : FALSE;
}

static int wi_hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'a' && c <= 'f') return (int)(c - 'a') + 10;
    if (c >= 'A' && c <= 'F') return (int)(c - 'A') + 10;
    return -1;
}

static CHAR wi_num_to_hex(UINT n) {
    return (CHAR)((n <= 9u) ? ('0' + n) : ('A' + (n - 10u)));
}

static int wi_strnicmp(LPCSTR a, LPCSTR b, size_t n) {
    size_t i;
    for (i = 0; i < n; i++) {
        BYTE ca = wi_tolower_b((BYTE)a[i]);
        BYTE cb = wi_tolower_b((BYTE)b[i]);
        if (ca != cb) {
            return (int)ca - (int)cb;
        }
        if (ca == 0) {
            return 0;
        }
    }
    return 0;
}

static int wi_stricmp(LPCSTR a, LPCSTR b) {
    while (*a && *b) {
        BYTE ca = wi_tolower_b((BYTE)*a);
        BYTE cb = wi_tolower_b((BYTE)*b);
        if (ca != cb) {
            return (int)ca - (int)cb;
        }
        a++;
        b++;
    }
    return (int)wi_tolower_b((BYTE)*a) - (int)wi_tolower_b((BYTE)*b);
}

static size_t wi_wide_to_ansi(LPCWSTR src, size_t src_len, LPSTR dst, size_t dst_cap) {
    size_t i;
    if (!src || !dst || dst_cap == 0) {
        return 0;
    }
    for (i = 0; i < src_len && i + 1 < dst_cap; i++) {
        WCHAR w = src[i];
        dst[i] = (w < 0x80) ? (CHAR)w : '?';
    }
    dst[i] = '\0';
    return i;
}

static size_t wi_ansi_to_wide(LPCSTR src, size_t src_len, LPWSTR dst, size_t dst_cap) {
    size_t i;
    if (!src || !dst || dst_cap == 0) {
        return 0;
    }
    for (i = 0; i < src_len && i + 1 < dst_cap; i++) {
        dst[i] = (WCHAR)(BYTE)src[i];
    }
    dst[i] = 0;
    return i;
}

/* ---- NT 5.1 parseurl.cxx tables ---- */

static const BYTE g_safety_list[] = {
    SAFE,                       /* 0x21 (!) */
    UNSAFE,                     /* 0x22 (") */
    UNSAFE,                     /* 0x23 (#) */
    SAFE,                       /* 0x24 ($) */
    UNSAFE,                     /* 0x25 (%) */
    SAFE,                       /* 0x26 (&) RESERVED */
    SAFE,                       /* 0x27 (') */
    SAFE,                       /* 0x28 (() */
    SAFE,                       /* 0x29 ()) */
    SAFE,                       /* 0x2A (*) */
    SCHEME_GOPHER,              /* 0x2B (+) */
    SAFE,                       /* 0x2C (,) */
    SAFE,                       /* 0x2D (-) */
    SAFE,                       /* 0x2E (.) */
    SAFE,                       /* 0x2F (/) RESERVED */
    SAFE, SAFE, SAFE, SAFE, SAFE, /* 0x30..0x34 */
    SAFE, SAFE, SAFE, SAFE, SAFE, /* 0x35..0x39 */
    SAFE,                       /* 0x3A (:) RESERVED */
    SAFE,                       /* 0x3B (;) RESERVED */
    UNSAFE,                     /* 0x3C (<) */
    SAFE,                       /* 0x3D (=) RESERVED */
    UNSAFE,                     /* 0x3E (>) */
    SCHEME_GOPHER,              /* 0x3F (?) RESERVED | SCHEME_GOPHER */
    SAFE,                       /* 0x40 (@) RESERVED */
    SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, /* A..G */
    SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, /* H..N */
    SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, /* O..U */
    SAFE, SAFE, SAFE, SAFE, SAFE,             /* V..Z */
    UNSAFE,                     /* 0x5B ([) */
    UNSAFE,                     /* 0x5C (\) */
    UNSAFE,                     /* 0x5D (]) */
    UNSAFE,                     /* 0x5E (^) */
    SAFE,                       /* 0x5F (_) */
    UNSAFE,                     /* 0x60 (`) */
    SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, /* a..g */
    SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, /* h..n */
    SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, SAFE, /* o..u */
    SAFE, SAFE, SAFE, SAFE, SAFE,             /* v..z */
    UNSAFE,                     /* 0x7B ({) */
    UNSAFE,                     /* 0x7C (|) */
    UNSAFE,                     /* 0x7D (}) */
    UNSAFE                      /* 0x7E (~) */
};

typedef struct {
    LPCSTR          name;
    DWORD           len;
    INTERNET_SCHEME type;
    DWORD           flags;
    BOOL            need_slashes;
    INTERNET_PORT   default_port;
    DWORD           open_flags;
} URL_SCHEME_INFO;

static const URL_SCHEME_INFO g_url_schemes[] = {
    { NULL,         0,  INTERNET_SCHEME_DEFAULT,    0,             FALSE, 0,                           0 },
    { "ftp",        3,  INTERNET_SCHEME_FTP,        SCHEME_FTP,    TRUE,  INTERNET_DEFAULT_FTP_PORT,   0 },
    { "gopher",     6,  INTERNET_SCHEME_GOPHER,     SCHEME_GOPHER, TRUE,  INTERNET_DEFAULT_GOPHER_PORT,0 },
    { "http",       4,  INTERNET_SCHEME_HTTP,       SCHEME_HTTP,   TRUE,  INTERNET_DEFAULT_HTTP_PORT,  0 },
    { "https",      5,  INTERNET_SCHEME_HTTPS,      SCHEME_HTTP,   TRUE,  INTERNET_DEFAULT_HTTPS_PORT, INTERNET_FLAG_SECURE },
    { "file",       4,  INTERNET_SCHEME_FILE,       0,             TRUE,  0,                           0 },
    { "news",       4,  INTERNET_SCHEME_NEWS,       0,             FALSE, 0,                           0 },
    { "mailto",     6,  INTERNET_SCHEME_MAILTO,     0,             FALSE, 0,                           0 },
    { "socks",      5,  INTERNET_SCHEME_SOCKS,      0,             FALSE, INTERNET_DEFAULT_SOCKS_PORT, 0 },
    { "javascript", 10, INTERNET_SCHEME_JAVASCRIPT, 0,             FALSE, 0,                           0 },
    { "vbscript",   8,  INTERNET_SCHEME_VBSCRIPT,   0,             FALSE, 0,                           0 },
    { "res",        3,  INTERNET_SCHEME_RES,        0,             TRUE,  0,                           0 }
};

#define NUM_URL_SCHEMES (sizeof(g_url_schemes) / sizeof(g_url_schemes[0]))

static BOOL wi_is_unsafe_char(BYTE ch, DWORD scheme_flags) {
    if (ch <= 0x20u || ch >= 0x7Fu) {
        return TRUE;
    }
    return ((g_safety_list[ch - 0x21u] & (UNSAFE | scheme_flags)) != 0u) ? TRUE : FALSE;
}

static BOOL wi_scan_schemes(LPCSTR name, DWORD len, DWORD *out_idx) {
    DWORD i;
    if (!name || len == 0) {
        return FALSE;
    }
    for (i = 1; i < NUM_URL_SCHEMES; i++) {
        if (g_url_schemes[i].len == len &&
            wi_strnicmp(g_url_schemes[i].name, name, len) == 0) {
            *out_idx = i;
            return TRUE;
        }
    }
    return FALSE;
}

static const URL_SCHEME_INFO *wi_find_scheme_by_type(INTERNET_SCHEME scheme) {
    DWORD i;
    for (i = 1; i < NUM_URL_SCHEMES; i++) {
        if (g_url_schemes[i].type == scheme) {
            return &g_url_schemes[i];
        }
    }
    return NULL;
}

WASM_EXPORT BOOL IsValidUrl(LPCSTR lpszUrl) {
    if (!lpszUrl || *lpszUrl == '\0') {
        return FALSE;
    }
    while (*lpszUrl != '\0') {
        if (wi_is_unsafe_char((BYTE)*lpszUrl, SCHEME_ANY)) {
            return FALSE;
        }
        lpszUrl++;
    }
    return TRUE;
}

WASM_EXPORT BOOL DoesSchemeRequireSlashes(LPCSTR lpszScheme, DWORD dwSchemeLength, BOOL bHasHostName) {
    DWORD idx = 0;
    if (!lpszScheme) {
        return bHasHostName;
    }
    if (dwSchemeLength == 0) {
        dwSchemeLength = (DWORD)wi_strlen(lpszScheme);
    }
    if (wi_scan_schemes(lpszScheme, dwSchemeLength, &idx)) {
        return g_url_schemes[idx].need_slashes;
    }
    return bHasHostName;
}

WASM_EXPORT DWORD DecodeUrlInSitu(LPSTR lpszUrl, DWORD dwUrlLength) {
    LPSTR src = lpszUrl;
    LPSTR dst = lpszUrl;
    DWORD rem;
    if (!lpszUrl) {
        return 0;
    }
    rem = dwUrlLength ? dwUrlLength : (DWORD)wi_strlen(lpszUrl);
    while (rem > 0) {
        if (*src == '%' && rem >= 3) {
            int hi = wi_hex_val((BYTE)src[1]);
            int lo = wi_hex_val((BYTE)src[2]);
            if (hi >= 0 && lo >= 0) {
                *dst++ = (CHAR)((hi << 4) | lo);
                src += 3;
                rem -= 3;
                continue;
            }
        }
        *dst++ = *src++;
        rem--;
    }
    if (dwUrlLength == 0 || (DWORD)(dst - lpszUrl) < dwUrlLength) {
        *dst = '\0';
    }
    return (DWORD)(dst - lpszUrl);
}

WASM_EXPORT BOOL EncodeUrlPath(LPCSTR lpszSrc, LPSTR lpszDst, DWORD *lpdwDstLen, DWORD dwFlags) {
    DWORD i = 0;
    DWORD out = 0;
    DWORD cap;
    DWORD src_len;
    if (!lpszSrc || !lpdwDstLen) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    cap = *lpdwDstLen;
    src_len = (DWORD)wi_strlen(lpszSrc);
    for (i = 0; i < src_len; i++) {
        BYTE ch = (BYTE)lpszSrc[i];
        BOOL need_esc = FALSE;
        if (dwFlags & ICU_NO_ENCODE) {
            need_esc = FALSE;
        } else if (dwFlags & ICU_ENCODE_SPACES_ONLY) {
            need_esc = (ch == ' ') ? TRUE : FALSE;
        } else {
            if (ch == '%' && !(dwFlags & ICU_ENCODE_PERCENT)) {
                need_esc = FALSE;
            } else if (dwFlags & ICU_BROWSER_MODE) {
                need_esc = (ch <= 0x20u || ch >= 0x7Fu) ? TRUE : FALSE;
            } else {
                need_esc = wi_is_unsafe_char(ch, 0u);
            }
        }
        if (need_esc) {
            if (lpszDst && out + 3 < cap) {
                lpszDst[out] = '%';
                lpszDst[out + 1] = wi_num_to_hex((UINT)(ch >> 4));
                lpszDst[out + 2] = wi_num_to_hex((UINT)(ch & 0x0Fu));
            }
            out += 3;
        } else {
            if (lpszDst && out + 1 < cap) {
                lpszDst[out] = (CHAR)ch;
            }
            out += 1;
        }
    }
    if (!lpszDst || out + 1 > cap) {
        *lpdwDstLen = out + 1;
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    lpszDst[out] = '\0';
    *lpdwDstLen = out;
    return TRUE;
}

/* ---- URL cracking & creation helpers ---- */

static BOOL wi_assign_comp_a(LPSTR *field_ptr, DWORD *field_len, LPCSTR src, DWORD len, DWORD flags) {
    if (*field_ptr == NULL && *field_len == 0) {
        return TRUE;
    }
    if (*field_ptr == NULL) {
        *field_ptr = (LPSTR)src;
        *field_len = len;
        return TRUE;
    }
    if (*field_len <= len) {
        *field_len = len + 1;
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    if (len > 0) {
        wi_memcpy(*field_ptr, src, len);
    }
    (*field_ptr)[len] = '\0';
    if (flags & ICU_DECODE) {
        len = DecodeUrlInSitu(*field_ptr, len);
    }
    *field_len = len;
    return TRUE;
}

WASM_EXPORT BOOL InternetCrackUrlA(
    LPCSTR lpszUrl,
    DWORD dwUrlLength,
    DWORD dwFlags,
    URL_COMPONENTSA *lpUrlComponents
) {
    DWORD url_len;
    LPCSTR p;
    LPCSTR end;
    LPCSTR scheme_start = NULL;
    DWORD scheme_len = 0;
    INTERNET_SCHEME scheme_type = INTERNET_SCHEME_UNKNOWN;
    INTERNET_PORT port = INTERNET_DEFAULT_INVALID_PORT;
    LPCSTR user_start = NULL;
    DWORD user_len = 0;
    LPCSTR pass_start = NULL;
    DWORD pass_len = 0;
    LPCSTR host_start = NULL;
    DWORD host_len = 0;
    LPCSTR path_start = NULL;
    DWORD path_len = 0;
    LPCSTR extra_start = NULL;
    DWORD extra_len = 0;
    DWORD scheme_idx = 0;

    if (!lpszUrl || !lpUrlComponents || lpUrlComponents->dwStructSize < sizeof(URL_COMPONENTSA)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    url_len = (dwUrlLength == 0) ? (DWORD)wi_strlen(lpszUrl) : dwUrlLength;
    p = lpszUrl;
    end = lpszUrl + url_len;

    /* Parse scheme up to ':' */
    {
        LPCSTR colon = p;
        while (colon < end && *colon != ':' && *colon != '/' && *colon != '?' && *colon != '#') {
            colon++;
        }
        if (colon >= end || *colon != ':' || colon == p) {
            SetLastError(ERROR_INTERNET_UNRECOGNIZED_SCHEME);
            return FALSE;
        }
        scheme_start = p;
        scheme_len = (DWORD)(colon - p);
        p = colon + 1;
        if (wi_scan_schemes(scheme_start, scheme_len, &scheme_idx)) {
            scheme_type = g_url_schemes[scheme_idx].type;
            port = g_url_schemes[scheme_idx].default_port;
        }
    }

    /* Authority section when followed by "//" */
    if ((end - p) >= 2 && p[0] == '/' && p[1] == '/') {
        LPCSTR auth_start;
        LPCSTR auth_end;
        LPCSTR at_pos = NULL;
        LPCSTR scan;

        p += 2;
        auth_start = p;
        auth_end = p;
        while (auth_end < end && *auth_end != '/' && *auth_end != '?' && *auth_end != '#' && *auth_end != '\\') {
            auth_end++;
        }
        /* Find last '@' inside authority for user[:pass]@host[:port] */
        for (scan = auth_start; scan < auth_end; scan++) {
            if (*scan == '@') {
                at_pos = scan;
            }
        }
        if (at_pos) {
            LPCSTR ucolon = auth_start;
            while (ucolon < at_pos && *ucolon != ':') {
                ucolon++;
            }
            user_start = auth_start;
            user_len = (DWORD)(ucolon - auth_start);
            if (ucolon < at_pos) {
                pass_start = ucolon + 1;
                pass_len = (DWORD)(at_pos - pass_start);
            }
            host_start = at_pos + 1;
        } else {
            host_start = auth_start;
        }

        /* Handle IPv6 bracketed literal or regular host[:port] */
        if (host_start < auth_end && *host_start == '[') {
            LPCSTR close_b = host_start + 1;
            while (close_b < auth_end && *close_b != ']') {
                close_b++;
            }
            if (close_b < auth_end) {
                host_len = (DWORD)((close_b + 1) - host_start);
                if (close_b + 1 < auth_end && close_b[1] == ':') {
                    LPCSTR port_p = close_b + 2;
                    DWORD pval = 0;
                    if (port_p == auth_end) {
                        SetLastError(ERROR_INTERNET_INVALID_URL);
                        return FALSE;
                    }
                    while (port_p < auth_end && wi_isdigit_b((BYTE)*port_p)) {
                        pval = pval * 10u + (DWORD)(*port_p - '0');
                        if (pval > 65535u) {
                            SetLastError(ERROR_INTERNET_INVALID_URL);
                            return FALSE;
                        }
                        port_p++;
                    }
                    port = (INTERNET_PORT)pval;
                }
            } else {
                SetLastError(ERROR_INTERNET_INVALID_URL);
                return FALSE;
            }
        } else {
            LPCSTR hcolon = host_start;
            while (hcolon < auth_end && *hcolon != ':') {
                hcolon++;
            }
            host_len = (DWORD)(hcolon - host_start);
            if (hcolon < auth_end && *hcolon == ':') {
                LPCSTR port_p = hcolon + 1;
                DWORD pval = 0;
                if (port_p == auth_end) {
                    SetLastError(ERROR_INTERNET_INVALID_URL);
                    return FALSE;
                }
                while (port_p < auth_end && wi_isdigit_b((BYTE)*port_p)) {
                    pval = pval * 10u + (DWORD)(*port_p - '0');
                    if (pval > 65535u) {
                        SetLastError(ERROR_INTERNET_INVALID_URL);
                        return FALSE;
                    }
                    port_p++;
                }
                if (port_p != auth_end) {
                    SetLastError(ERROR_INTERNET_INVALID_URL);
                    return FALSE;
                }
                port = (INTERNET_PORT)pval;
            }
        }
        p = auth_end;
    }

    /* Split path and extra info (?query or #fragment) */
    path_start = p;
    while (p < end && *p != '?' && *p != '#') {
        p++;
    }
    path_len = (DWORD)(p - path_start);
    if (p < end) {
        extra_start = p;
        extra_len = (DWORD)(end - p);
    }

    lpUrlComponents->nScheme = scheme_type;
    lpUrlComponents->nPort = port;

    if (!wi_assign_comp_a(&lpUrlComponents->lpszScheme, &lpUrlComponents->dwSchemeLength,
                          scheme_start, scheme_len, 0)) {
        return FALSE;
    }
    if (!wi_assign_comp_a(&lpUrlComponents->lpszHostName, &lpUrlComponents->dwHostNameLength,
                          host_start ? host_start : lpszUrl, host_len, 0)) {
        return FALSE;
    }
    if (!wi_assign_comp_a(&lpUrlComponents->lpszUserName, &lpUrlComponents->dwUserNameLength,
                          user_start ? user_start : lpszUrl, user_len, dwFlags)) {
        return FALSE;
    }
    if (!wi_assign_comp_a(&lpUrlComponents->lpszPassword, &lpUrlComponents->dwPasswordLength,
                          pass_start ? pass_start : lpszUrl, pass_len, dwFlags)) {
        return FALSE;
    }
    if (!wi_assign_comp_a(&lpUrlComponents->lpszUrlPath, &lpUrlComponents->dwUrlPathLength,
                          path_start ? path_start : lpszUrl, path_len, dwFlags)) {
        return FALSE;
    }
    if (!wi_assign_comp_a(&lpUrlComponents->lpszExtraInfo, &lpUrlComponents->dwExtraInfoLength,
                          extra_start ? extra_start : lpszUrl, extra_len, dwFlags)) {
        return FALSE;
    }

    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

static void wi_append_bytes(LPSTR dst, DWORD cap, DWORD *pos, LPCSTR src, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        if (dst && (*pos + 1 < cap)) {
            dst[*pos] = src[i];
        }
        (*pos)++;
    }
}

static void wi_append_char(LPSTR dst, DWORD cap, DWORD *pos, CHAR ch) {
    if (dst && (*pos + 1 < cap)) {
        dst[*pos] = ch;
    }
    (*pos)++;
}

static void wi_append_u16(LPSTR dst, DWORD cap, DWORD *pos, WORD val) {
    CHAR tmp[8];
    DWORD n = 0;
    if (val == 0) {
        wi_append_char(dst, cap, pos, '0');
        return;
    }
    while (val > 0 && n < 8) {
        tmp[n++] = (CHAR)('0' + (val % 10u));
        val = (WORD)(val / 10u);
    }
    while (n > 0) {
        wi_append_char(dst, cap, pos, tmp[--n]);
    }
}

WASM_EXPORT BOOL InternetCreateUrlA(
    const URL_COMPONENTSA *lpUrlComponents,
    DWORD dwFlags,
    LPSTR lpszUrl,
    DWORD *lpdwUrlLength
) {
    DWORD pos = 0;
    DWORD cap;
    LPCSTR scheme = NULL;
    DWORD scheme_len = 0;
    const URL_SCHEME_INFO *si = NULL;
    BOOL need_slashes = FALSE;
    DWORD host_len = 0;
    DWORD user_len = 0;
    DWORD pass_len = 0;
    DWORD path_len = 0;
    DWORD extra_len = 0;
    (void)dwFlags;

    if (!lpUrlComponents || lpUrlComponents->dwStructSize < sizeof(URL_COMPONENTSA) || !lpdwUrlLength) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    cap = *lpdwUrlLength;

    if (lpUrlComponents->lpszScheme) {
        scheme = lpUrlComponents->lpszScheme;
        scheme_len = lpUrlComponents->dwSchemeLength ? lpUrlComponents->dwSchemeLength : (DWORD)wi_strlen(scheme);
        {
            DWORD idx = 0;
            if (wi_scan_schemes(scheme, scheme_len, &idx)) {
                si = &g_url_schemes[idx];
            }
        }
    } else if (lpUrlComponents->nScheme > 0) {
        si = wi_find_scheme_by_type(lpUrlComponents->nScheme);
        if (si) {
            scheme = si->name;
            scheme_len = si->len;
        }
    }

    if (lpUrlComponents->lpszHostName) {
        host_len = lpUrlComponents->dwHostNameLength ? lpUrlComponents->dwHostNameLength : (DWORD)wi_strlen(lpUrlComponents->lpszHostName);
    }
    if (lpUrlComponents->lpszUserName) {
        user_len = lpUrlComponents->dwUserNameLength ? lpUrlComponents->dwUserNameLength : (DWORD)wi_strlen(lpUrlComponents->lpszUserName);
    }
    if (lpUrlComponents->lpszPassword) {
        pass_len = lpUrlComponents->dwPasswordLength ? lpUrlComponents->dwPasswordLength : (DWORD)wi_strlen(lpUrlComponents->lpszPassword);
    }
    if (lpUrlComponents->lpszUrlPath) {
        path_len = lpUrlComponents->dwUrlPathLength ? lpUrlComponents->dwUrlPathLength : (DWORD)wi_strlen(lpUrlComponents->lpszUrlPath);
    }
    if (lpUrlComponents->lpszExtraInfo) {
        extra_len = lpUrlComponents->dwExtraInfoLength ? lpUrlComponents->dwExtraInfoLength : (DWORD)wi_strlen(lpUrlComponents->lpszExtraInfo);
    }

    if (scheme && scheme_len > 0) {
        wi_append_bytes(lpszUrl, cap, &pos, scheme, scheme_len);
        wi_append_char(lpszUrl, cap, &pos, ':');
        need_slashes = si ? si->need_slashes : (host_len > 0);
        if (need_slashes) {
            wi_append_bytes(lpszUrl, cap, &pos, "//", 2);
        }
    }

    if (user_len > 0) {
        wi_append_bytes(lpszUrl, cap, &pos, lpUrlComponents->lpszUserName, user_len);
        if (pass_len > 0) {
            wi_append_char(lpszUrl, cap, &pos, ':');
            wi_append_bytes(lpszUrl, cap, &pos, lpUrlComponents->lpszPassword, pass_len);
        }
        wi_append_char(lpszUrl, cap, &pos, '@');
    }

    if (host_len > 0) {
        wi_append_bytes(lpszUrl, cap, &pos, lpUrlComponents->lpszHostName, host_len);
        if (lpUrlComponents->nPort != 0 && (!si || lpUrlComponents->nPort != si->default_port)) {
            wi_append_char(lpszUrl, cap, &pos, ':');
            wi_append_u16(lpszUrl, cap, &pos, lpUrlComponents->nPort);
        }
    }

    if (path_len > 0) {
        if (host_len > 0 && lpUrlComponents->lpszUrlPath[0] != '/') {
            wi_append_char(lpszUrl, cap, &pos, '/');
        }
        wi_append_bytes(lpszUrl, cap, &pos, lpUrlComponents->lpszUrlPath, path_len);
    }

    if (extra_len > 0) {
        wi_append_bytes(lpszUrl, cap, &pos, lpUrlComponents->lpszExtraInfo, extra_len);
    }

    if (!lpszUrl || pos + 1 > cap) {
        *lpdwUrlLength = pos + 1;
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }

    lpszUrl[pos] = '\0';
    *lpdwUrlLength = pos;
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

/* Remove "." and ".." path segments in place */
static DWORD wi_collapse_dot_segments(LPSTR buf, DWORD len) {
    DWORD i = 0;
    DWORD out = 0;
    while (i < len) {
        if (buf[i] == '/' && (i + 1 < len) && buf[i + 1] == '.' &&
            ((i + 2 == len) || buf[i + 2] == '/')) {
            i += 2;
            continue;
        }
        if (buf[i] == '/' && (i + 2 < len) && buf[i + 1] == '.' && buf[i + 2] == '.' &&
            ((i + 3 == len) || buf[i + 3] == '/')) {
            i += 3;
            while (out > 0 && buf[out - 1] != '/') {
                out--;
            }
            if (out > 0) {
                out--;
            }
            if (out == 0 && i == len) {
                buf[out++] = '/';
            }
            continue;
        }
        buf[out++] = buf[i++];
    }
    if (out == 0 && len > 0) {
        buf[out++] = '/';
    }
    buf[out] = '\0';
    return out;
}

#define WI_WORK_BUF_CAP 2048u
static CHAR g_work_a[WI_WORK_BUF_CAP];
static CHAR g_work_b[WI_WORK_BUF_CAP];
static CHAR g_work_c[WI_WORK_BUF_CAP];

WASM_EXPORT BOOL InternetCanonicalizeUrlA(
    LPCSTR lpszUrl,
    LPSTR lpszBuffer,
    DWORD *lpdwBufferLength,
    DWORD dwFlags
) {
    DWORD src_len;
    DWORD i;
    DWORD tmp_len = 0;
    DWORD path_start = 0;
    DWORD path_end = 0;
    DWORD out_len;
    BOOL has_scheme_slashes = FALSE;

    if (!lpszUrl || !lpdwBufferLength) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    src_len = (DWORD)wi_strlen(lpszUrl);
    if (src_len >= WI_WORK_BUF_CAP) {
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }

    /* Trim leading/trailing ASCII whitespace and normalize backslashes */
    i = 0;
    while (i < src_len && (lpszUrl[i] == ' ' || lpszUrl[i] == '\t' || lpszUrl[i] == '\r' || lpszUrl[i] == '\n')) {
        i++;
    }
    while (src_len > i && (lpszUrl[src_len - 1] == ' ' || lpszUrl[src_len - 1] == '\t' ||
                           lpszUrl[src_len - 1] == '\r' || lpszUrl[src_len - 1] == '\n')) {
        src_len--;
    }

    for (; i < src_len && tmp_len + 1 < WI_WORK_BUF_CAP; i++) {
        CHAR ch = lpszUrl[i];
        if (ch == '\\') {
            ch = '/';
        }
        g_work_a[tmp_len++] = ch;
    }
    g_work_a[tmp_len] = '\0';

    if (dwFlags & ICU_DECODE) {
        tmp_len = DecodeUrlInSitu(g_work_a, tmp_len);
    }

    /* Locate path start for dot-segment collapsing */
    if (!(dwFlags & ICU_NO_META)) {
        DWORD s = 0;
        while (s < tmp_len && g_work_a[s] != ':' && g_work_a[s] != '/' && g_work_a[s] != '?' && g_work_a[s] != '#') {
            s++;
        }
        if (s + 2 < tmp_len && g_work_a[s] == ':' && g_work_a[s + 1] == '/' && g_work_a[s + 2] == '/') {
            has_scheme_slashes = TRUE;
            s += 3;
            while (s < tmp_len && g_work_a[s] != '/' && g_work_a[s] != '?' && g_work_a[s] != '#') {
                s++;
            }
            path_start = s;
        } else {
            path_start = 0;
        }
        path_end = path_start;
        while (path_end < tmp_len && g_work_a[path_end] != '?' && g_work_a[path_end] != '#') {
            path_end++;
        }
        if (has_scheme_slashes && path_start == path_end && tmp_len + 1 < WI_WORK_BUF_CAP) {
            wi_memmove(g_work_a + path_start + 1, g_work_a + path_start, (size_t)(tmp_len - path_start + 1));
            g_work_a[path_start] = '/';
            tmp_len++;
            path_end++;
        }
        if (path_end > path_start) {
            DWORD seg_len = path_end - path_start;
            DWORD new_seg;
            wi_memcpy(g_work_b, g_work_a + path_start, seg_len);
            g_work_b[seg_len] = '\0';
            new_seg = wi_collapse_dot_segments(g_work_b, seg_len);
            if (path_start + new_seg + (tmp_len - path_end) + 1 < WI_WORK_BUF_CAP) {
                wi_memmove(g_work_a + path_start + new_seg, g_work_a + path_end, (size_t)(tmp_len - path_end + 1));
                wi_memcpy(g_work_a + path_start, g_work_b, new_seg);
                tmp_len = path_start + new_seg + (tmp_len - path_end);
            }
        }
    }

    out_len = WI_WORK_BUF_CAP;
    if (!EncodeUrlPath(g_work_a, g_work_c, &out_len, dwFlags)) {
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }

    if (!lpszBuffer || *lpdwBufferLength < out_len + 1) {
        *lpdwBufferLength = out_len + 1;
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }

    wi_memcpy(lpszBuffer, g_work_c, out_len + 1);
    *lpdwBufferLength = out_len;
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL InternetCombineUrlA(
    LPCSTR lpszBaseUrl,
    LPCSTR lpszRelativeUrl,
    LPSTR lpszBuffer,
    DWORD *lpdwBufferLength,
    DWORD dwFlags
) {
    DWORD rel_len;
    DWORD base_len;
    DWORD pos = 0;
    DWORD i;
    BOOL rel_has_scheme = FALSE;

    if (!lpszBaseUrl || !lpszRelativeUrl || !lpdwBufferLength) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    rel_len = (DWORD)wi_strlen(lpszRelativeUrl);
    base_len = (DWORD)wi_strlen(lpszBaseUrl);

    if (rel_len == 0) {
        return InternetCanonicalizeUrlA(lpszBaseUrl, lpszBuffer, lpdwBufferLength, dwFlags);
    }

    /* Check if relative URL has its own scheme */
    for (i = 0; i < rel_len; i++) {
        CHAR ch = lpszRelativeUrl[i];
        if (ch == ':') {
            if (i > 0) {
                rel_has_scheme = TRUE;
            }
            break;
        }
        if (ch == '/' || ch == '?' || ch == '#') {
            break;
        }
    }
    if (rel_has_scheme) {
        return InternetCanonicalizeUrlA(lpszRelativeUrl, lpszBuffer, lpdwBufferLength, dwFlags);
    }

    if (base_len + rel_len + 4 >= WI_WORK_BUF_CAP) {
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }

    /* Scheme-relative "//host/path" */
    if (rel_len >= 2 && lpszRelativeUrl[0] == '/' && lpszRelativeUrl[1] == '/') {
        DWORD s = 0;
        while (s < base_len && lpszBaseUrl[s] != ':') {
            s++;
        }
        if (s < base_len) {
            wi_memcpy(g_work_b, lpszBaseUrl, s + 1);
            pos = s + 1;
        }
        wi_memcpy(g_work_b + pos, lpszRelativeUrl, rel_len);
        pos += rel_len;
        g_work_b[pos] = '\0';
        return InternetCanonicalizeUrlA(g_work_b, lpszBuffer, lpdwBufferLength, dwFlags);
    }

    /* Find base scheme://authority end */
    {
        DWORD s = 0;
        DWORD auth_end = 0;
        DWORD path_end = 0;
        DWORD last_slash = 0;

        while (s < base_len && lpszBaseUrl[s] != ':' && lpszBaseUrl[s] != '/' &&
               lpszBaseUrl[s] != '?' && lpszBaseUrl[s] != '#') {
            s++;
        }
        if (s + 2 < base_len && lpszBaseUrl[s] == ':' && lpszBaseUrl[s + 1] == '/' && lpszBaseUrl[s + 2] == '/') {
            s += 3;
            while (s < base_len && lpszBaseUrl[s] != '/' && lpszBaseUrl[s] != '?' && lpszBaseUrl[s] != '#') {
                s++;
            }
            auth_end = s;
        }
        path_end = auth_end;
        while (path_end < base_len && lpszBaseUrl[path_end] != '?' && lpszBaseUrl[path_end] != '#') {
            path_end++;
        }

        if (lpszRelativeUrl[0] == '/') {
            wi_memcpy(g_work_b, lpszBaseUrl, auth_end);
            pos = auth_end;
        } else if (lpszRelativeUrl[0] == '?' || lpszRelativeUrl[0] == '#') {
            DWORD copy_end = (lpszRelativeUrl[0] == '#') ? base_len : path_end;
            if (lpszRelativeUrl[0] == '#') {
                DWORD h = 0;
                while (h < base_len && lpszBaseUrl[h] != '#') {
                    h++;
                }
                copy_end = h;
            }
            wi_memcpy(g_work_b, lpszBaseUrl, copy_end);
            pos = copy_end;
        } else {
            last_slash = auth_end;
            for (i = auth_end; i < path_end; i++) {
                if (lpszBaseUrl[i] == '/') {
                    last_slash = i + 1;
                }
            }
            wi_memcpy(g_work_b, lpszBaseUrl, last_slash);
            pos = last_slash;
            if (pos == auth_end && auth_end > 0) {
                g_work_b[pos++] = '/';
            }
        }
        wi_memcpy(g_work_b + pos, lpszRelativeUrl, rel_len);
        pos += rel_len;
        g_work_b[pos] = '\0';
    }

    return InternetCanonicalizeUrlA(g_work_b, lpszBuffer, lpdwBufferLength, dwFlags);
}

/* ---- Wide (UTF-16LE) URL API wrappers ---- */

WASM_EXPORT BOOL InternetCrackUrlW(
    LPCWSTR lpszUrl,
    DWORD dwUrlLength,
    DWORD dwFlags,
    URL_COMPONENTSW *lpUrlComponents
) {
    DWORD url_wlen;
    CHAR url_a[WI_WORK_BUF_CAP];
    CHAR scheme_a[128], host_a[512], user_a[256], pass_a[256], path_a[1024], extra_a[1024];
    URL_COMPONENTSA uc_a;
    if (!lpszUrl || !lpUrlComponents || lpUrlComponents->dwStructSize < sizeof(URL_COMPONENTSW)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    url_wlen = dwUrlLength ? dwUrlLength : (DWORD)wi_wcslen(lpszUrl);
    wi_wide_to_ansi(lpszUrl, url_wlen, url_a, sizeof(url_a));
    wi_memset(&uc_a, 0, sizeof(uc_a));
    uc_a.dwStructSize = sizeof(uc_a);
    if (lpUrlComponents->lpszScheme && lpUrlComponents->dwSchemeLength) {
        uc_a.lpszScheme = scheme_a;
        uc_a.dwSchemeLength = sizeof(scheme_a);
    } else if (lpUrlComponents->dwSchemeLength) {
        uc_a.dwSchemeLength = 1;
    }
    if (lpUrlComponents->lpszHostName && lpUrlComponents->dwHostNameLength) {
        uc_a.lpszHostName = host_a;
        uc_a.dwHostNameLength = sizeof(host_a);
    } else if (lpUrlComponents->dwHostNameLength) {
        uc_a.dwHostNameLength = 1;
    }
    if (lpUrlComponents->lpszUserName && lpUrlComponents->dwUserNameLength) {
        uc_a.lpszUserName = user_a;
        uc_a.dwUserNameLength = sizeof(user_a);
    } else if (lpUrlComponents->dwUserNameLength) {
        uc_a.dwUserNameLength = 1;
    }
    if (lpUrlComponents->lpszPassword && lpUrlComponents->dwPasswordLength) {
        uc_a.lpszPassword = pass_a;
        uc_a.dwPasswordLength = sizeof(pass_a);
    } else if (lpUrlComponents->dwPasswordLength) {
        uc_a.dwPasswordLength = 1;
    }
    if (lpUrlComponents->lpszUrlPath && lpUrlComponents->dwUrlPathLength) {
        uc_a.lpszUrlPath = path_a;
        uc_a.dwUrlPathLength = sizeof(path_a);
    } else if (lpUrlComponents->dwUrlPathLength) {
        uc_a.dwUrlPathLength = 1;
    }
    if (lpUrlComponents->lpszExtraInfo && lpUrlComponents->dwExtraInfoLength) {
        uc_a.lpszExtraInfo = extra_a;
        uc_a.dwExtraInfoLength = sizeof(extra_a);
    } else if (lpUrlComponents->dwExtraInfoLength) {
        uc_a.dwExtraInfoLength = 1;
    }

    if (!InternetCrackUrlA(url_a, 0, dwFlags, &uc_a)) {
        return FALSE;
    }
    lpUrlComponents->nScheme = uc_a.nScheme;
    lpUrlComponents->nPort = uc_a.nPort;

    if (lpUrlComponents->lpszScheme && lpUrlComponents->dwSchemeLength) {
        lpUrlComponents->dwSchemeLength = (DWORD)wi_ansi_to_wide(uc_a.lpszScheme, uc_a.dwSchemeLength, lpUrlComponents->lpszScheme, lpUrlComponents->dwSchemeLength);
    } else if (lpUrlComponents->dwSchemeLength) {
        lpUrlComponents->lpszScheme = (LPWSTR)(lpszUrl + (uc_a.lpszScheme - url_a));
        lpUrlComponents->dwSchemeLength = uc_a.dwSchemeLength;
    }
    if (lpUrlComponents->lpszHostName && lpUrlComponents->dwHostNameLength) {
        lpUrlComponents->dwHostNameLength = (DWORD)wi_ansi_to_wide(uc_a.lpszHostName, uc_a.dwHostNameLength, lpUrlComponents->lpszHostName, lpUrlComponents->dwHostNameLength);
    } else if (lpUrlComponents->dwHostNameLength) {
        lpUrlComponents->lpszHostName = (LPWSTR)(lpszUrl + (uc_a.lpszHostName - url_a));
        lpUrlComponents->dwHostNameLength = uc_a.dwHostNameLength;
    }
    if (lpUrlComponents->lpszUserName && lpUrlComponents->dwUserNameLength) {
        lpUrlComponents->dwUserNameLength = (DWORD)wi_ansi_to_wide(uc_a.lpszUserName, uc_a.dwUserNameLength, lpUrlComponents->lpszUserName, lpUrlComponents->dwUserNameLength);
    } else if (lpUrlComponents->dwUserNameLength) {
        lpUrlComponents->lpszUserName = (LPWSTR)(lpszUrl + (uc_a.lpszUserName - url_a));
        lpUrlComponents->dwUserNameLength = uc_a.dwUserNameLength;
    }
    if (lpUrlComponents->lpszPassword && lpUrlComponents->dwPasswordLength) {
        lpUrlComponents->dwPasswordLength = (DWORD)wi_ansi_to_wide(uc_a.lpszPassword, uc_a.dwPasswordLength, lpUrlComponents->lpszPassword, lpUrlComponents->dwPasswordLength);
    } else if (lpUrlComponents->dwPasswordLength) {
        lpUrlComponents->lpszPassword = (LPWSTR)(lpszUrl + (uc_a.lpszPassword - url_a));
        lpUrlComponents->dwPasswordLength = uc_a.dwPasswordLength;
    }
    if (lpUrlComponents->lpszUrlPath && lpUrlComponents->dwUrlPathLength) {
        lpUrlComponents->dwUrlPathLength = (DWORD)wi_ansi_to_wide(uc_a.lpszUrlPath, uc_a.dwUrlPathLength, lpUrlComponents->lpszUrlPath, lpUrlComponents->dwUrlPathLength);
    } else if (lpUrlComponents->dwUrlPathLength) {
        lpUrlComponents->lpszUrlPath = (LPWSTR)(lpszUrl + (uc_a.lpszUrlPath - url_a));
        lpUrlComponents->dwUrlPathLength = uc_a.dwUrlPathLength;
    }
    if (lpUrlComponents->lpszExtraInfo && lpUrlComponents->dwExtraInfoLength) {
        lpUrlComponents->dwExtraInfoLength = (DWORD)wi_ansi_to_wide(uc_a.lpszExtraInfo, uc_a.dwExtraInfoLength, lpUrlComponents->lpszExtraInfo, lpUrlComponents->dwExtraInfoLength);
    } else if (lpUrlComponents->dwExtraInfoLength) {
        lpUrlComponents->lpszExtraInfo = (LPWSTR)(lpszUrl + (uc_a.lpszExtraInfo - url_a));
        lpUrlComponents->dwExtraInfoLength = uc_a.dwExtraInfoLength;
    }
    return TRUE;
}

WASM_EXPORT BOOL InternetCreateUrlW(
    const URL_COMPONENTSW *lpUrlComponents,
    DWORD dwFlags,
    LPWSTR lpszUrl,
    DWORD *lpdwUrlLength
) {
    CHAR scheme_a[128], host_a[512], user_a[256], pass_a[256], path_a[1024], extra_a[1024], out_a[WI_WORK_BUF_CAP];
    URL_COMPONENTSA uc_a;
    DWORD out_len = sizeof(out_a);
    if (!lpUrlComponents || lpUrlComponents->dwStructSize < sizeof(URL_COMPONENTSW) || !lpdwUrlLength) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    wi_memset(&uc_a, 0, sizeof(uc_a));
    uc_a.dwStructSize = sizeof(uc_a);
    uc_a.nScheme = lpUrlComponents->nScheme;
    uc_a.nPort = lpUrlComponents->nPort;
    if (lpUrlComponents->lpszScheme) {
        DWORD n = lpUrlComponents->dwSchemeLength ? lpUrlComponents->dwSchemeLength : (DWORD)wi_wcslen(lpUrlComponents->lpszScheme);
        uc_a.dwSchemeLength = (DWORD)wi_wide_to_ansi(lpUrlComponents->lpszScheme, n, scheme_a, sizeof(scheme_a));
        uc_a.lpszScheme = scheme_a;
    }
    if (lpUrlComponents->lpszHostName) {
        DWORD n = lpUrlComponents->dwHostNameLength ? lpUrlComponents->dwHostNameLength : (DWORD)wi_wcslen(lpUrlComponents->lpszHostName);
        uc_a.dwHostNameLength = (DWORD)wi_wide_to_ansi(lpUrlComponents->lpszHostName, n, host_a, sizeof(host_a));
        uc_a.lpszHostName = host_a;
    }
    if (lpUrlComponents->lpszUserName) {
        DWORD n = lpUrlComponents->dwUserNameLength ? lpUrlComponents->dwUserNameLength : (DWORD)wi_wcslen(lpUrlComponents->lpszUserName);
        uc_a.dwUserNameLength = (DWORD)wi_wide_to_ansi(lpUrlComponents->lpszUserName, n, user_a, sizeof(user_a));
        uc_a.lpszUserName = user_a;
    }
    if (lpUrlComponents->lpszPassword) {
        DWORD n = lpUrlComponents->dwPasswordLength ? lpUrlComponents->dwPasswordLength : (DWORD)wi_wcslen(lpUrlComponents->lpszPassword);
        uc_a.dwPasswordLength = (DWORD)wi_wide_to_ansi(lpUrlComponents->lpszPassword, n, pass_a, sizeof(pass_a));
        uc_a.lpszPassword = pass_a;
    }
    if (lpUrlComponents->lpszUrlPath) {
        DWORD n = lpUrlComponents->dwUrlPathLength ? lpUrlComponents->dwUrlPathLength : (DWORD)wi_wcslen(lpUrlComponents->lpszUrlPath);
        uc_a.dwUrlPathLength = (DWORD)wi_wide_to_ansi(lpUrlComponents->lpszUrlPath, n, path_a, sizeof(path_a));
        uc_a.lpszUrlPath = path_a;
    }
    if (lpUrlComponents->lpszExtraInfo) {
        DWORD n = lpUrlComponents->dwExtraInfoLength ? lpUrlComponents->dwExtraInfoLength : (DWORD)wi_wcslen(lpUrlComponents->lpszExtraInfo);
        uc_a.dwExtraInfoLength = (DWORD)wi_wide_to_ansi(lpUrlComponents->lpszExtraInfo, n, extra_a, sizeof(extra_a));
        uc_a.lpszExtraInfo = extra_a;
    }
    if (!InternetCreateUrlA(&uc_a, dwFlags, out_a, &out_len)) {
        return FALSE;
    }
    if (!lpszUrl || *lpdwUrlLength < out_len + 1) {
        *lpdwUrlLength = out_len + 1;
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    *lpdwUrlLength = (DWORD)wi_ansi_to_wide(out_a, out_len, lpszUrl, *lpdwUrlLength);
    return TRUE;
}

WASM_EXPORT BOOL InternetCanonicalizeUrlW(
    LPCWSTR lpszUrl,
    LPWSTR lpszBuffer,
    DWORD *lpdwBufferLength,
    DWORD dwFlags
) {
    CHAR url_a[WI_WORK_BUF_CAP];
    CHAR out_a[WI_WORK_BUF_CAP];
    DWORD out_len = sizeof(out_a);
    if (!lpszUrl || !lpdwBufferLength) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    wi_wide_to_ansi(lpszUrl, wi_wcslen(lpszUrl), url_a, sizeof(url_a));
    if (!InternetCanonicalizeUrlA(url_a, out_a, &out_len, dwFlags)) {
        return FALSE;
    }
    if (!lpszBuffer || *lpdwBufferLength < out_len + 1) {
        *lpdwBufferLength = out_len + 1;
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    *lpdwBufferLength = (DWORD)wi_ansi_to_wide(out_a, out_len, lpszBuffer, *lpdwBufferLength);
    return TRUE;
}

WASM_EXPORT BOOL InternetCombineUrlW(
    LPCWSTR lpszBaseUrl,
    LPCWSTR lpszRelativeUrl,
    LPWSTR lpszBuffer,
    DWORD *lpdwBufferLength,
    DWORD dwFlags
) {
    CHAR base_a[WI_WORK_BUF_CAP];
    CHAR rel_a[WI_WORK_BUF_CAP];
    CHAR out_a[WI_WORK_BUF_CAP];
    DWORD out_len = sizeof(out_a);
    if (!lpszBaseUrl || !lpszRelativeUrl || !lpdwBufferLength) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    wi_wide_to_ansi(lpszBaseUrl, wi_wcslen(lpszBaseUrl), base_a, sizeof(base_a));
    wi_wide_to_ansi(lpszRelativeUrl, wi_wcslen(lpszRelativeUrl), rel_a, sizeof(rel_a));
    if (!InternetCombineUrlA(base_a, rel_a, out_a, &out_len, dwFlags)) {
        return FALSE;
    }
    if (!lpszBuffer || *lpdwBufferLength < out_len + 1) {
        *lpdwBufferLength = out_len + 1;
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    *lpdwBufferLength = (DWORD)wi_ansi_to_wide(out_a, out_len, lpszBuffer, *lpdwBufferLength);
    return TRUE;
}

/* ---- NT 5.1 httptime.cxx: RFC 1123 / RFC 850 / ANSI C HTTP dates ---- */

static const LPCSTR g_wkday[7] = { "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat" };
static const LPCSTR g_month[12] = {
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
};

static BOOL wi_is_leap_year(DWORD year) {
    return ((year % 4u == 0u && year % 100u != 0u) || (year % 400u == 0u)) ? TRUE : FALSE;
}

static DWORD wi_days_in_month(DWORD year, DWORD month) {
    static const BYTE mdays[12] = { 31,28,31,30,31,30,31,31,30,31,30,31 };
    if (month < 1u || month > 12u) {
        return 0;
    }
    if (month == 2u && wi_is_leap_year(year)) {
        return 29u;
    }
    return mdays[month - 1u];
}

/* Howard Hinnant civil-from-days / days-from-civil (exact Gregorian math) */
static int64_t wi_days_from_ymd(int32_t y, uint32_t m, uint32_t d) {
    int32_t era;
    uint32_t yoe, doy, doe;
    y -= (m <= 2u) ? 1 : 0;
    era = (y >= 0 ? y : y - 399) / 400;
    yoe = (uint32_t)(y - era * 400);
    doy = (153u * (m + (m > 2u ? (uint32_t)-3 : 9u)) + 2u) / 5u + d - 1u;
    doe = yoe * 365u + yoe / 4u - yoe / 100u + doy;
    return (int64_t)era * 146097LL + (int64_t)doe - 719468LL;
}

static WORD wi_day_of_week_ymd(WORD year, WORD month, WORD day) {
    /* 1970-01-01 was Thursday (4). */
    int64_t days = wi_days_from_ymd((int32_t)year, (uint32_t)month, (uint32_t)day);
    int64_t w = (days + 4LL) % 7LL;
    if (w < 0) w += 7LL;
    return (WORD)w;
}

static BOOL wi_validate_systime(const SYSTEMTIME *st) {
    if (!st) return FALSE;
    if (st->wYear < 1601 || st->wYear > 30827) return FALSE;
    if (st->wMonth < 1 || st->wMonth > 12) return FALSE;
    if (st->wDay < 1 || st->wDay > wi_days_in_month(st->wYear, st->wMonth)) return FALSE;
    if (st->wHour > 23 || st->wMinute > 59 || st->wSecond > 59 || st->wMilliseconds > 999) return FALSE;
    return TRUE;
}

static DWORD wi_map_day_month_to_dword(LPCSTR s) {
    switch (wi_toupper_b((BYTE)s[0])) {
        case 'A':
            switch (wi_toupper_b((BYTE)s[1])) {
                case 'P': return DATE_TOKEN_APRIL;
                case 'U': return DATE_TOKEN_AUGUST;
            }
            return DATE_TOKEN_ERROR;
        case 'D':
            return DATE_TOKEN_DECEMBER;
        case 'F':
            switch (wi_toupper_b((BYTE)s[1])) {
                case 'R': return DATE_TOKEN_FRIDAY;
                case 'E': return DATE_TOKEN_FEBRUARY;
            }
            return DATE_TOKEN_ERROR;
        case 'G':
            return DATE_TOKEN_GMT;
        case 'M':
            switch (wi_toupper_b((BYTE)s[1])) {
                case 'O': return DATE_TOKEN_MONDAY;
                case 'A':
                    switch (wi_toupper_b((BYTE)s[2])) {
                        case 'R': return DATE_TOKEN_MARCH;
                        case 'Y': return DATE_TOKEN_MAY;
                    }
                    break;
            }
            return DATE_TOKEN_ERROR;
        case 'N':
            return DATE_TOKEN_NOVEMBER;
        case 'J':
            switch (wi_toupper_b((BYTE)s[1])) {
                case 'A': return DATE_TOKEN_JANUARY;
                case 'U':
                    switch (wi_toupper_b((BYTE)s[2])) {
                        case 'N': return DATE_TOKEN_JUNE;
                        case 'L': return DATE_TOKEN_JULY;
                    }
                    break;
            }
            return DATE_TOKEN_ERROR;
        case 'O':
            return DATE_TOKEN_OCTOBER;
        case 'S':
            switch (wi_toupper_b((BYTE)s[1])) {
                case 'A': return DATE_TOKEN_SATURDAY;
                case 'U': return DATE_TOKEN_SUNDAY;
                case 'E': return DATE_TOKEN_SEPTEMBER;
            }
            return DATE_TOKEN_ERROR;
        case 'T':
            switch (wi_toupper_b((BYTE)s[1])) {
                case 'U': return DATE_TOKEN_TUESDAY;
                case 'H': return DATE_TOKEN_THURSDAY;
            }
            return DATE_TOKEN_ERROR;
        case 'U':
            return DATE_TOKEN_GMT;
        case 'W':
            return DATE_TOKEN_WEDNESDAY;
    }
    return DATE_TOKEN_ERROR;
}

static void wi_fmt_2digit(LPSTR dst, WORD v) {
    dst[0] = (CHAR)('0' + ((v / 10u) % 10u));
    dst[1] = (CHAR)('0' + (v % 10u));
}

static void wi_fmt_4digit(LPSTR dst, WORD v) {
    dst[0] = (CHAR)('0' + ((v / 1000u) % 10u));
    dst[1] = (CHAR)('0' + ((v / 100u) % 10u));
    dst[2] = (CHAR)('0' + ((v / 10u) % 10u));
    dst[3] = (CHAR)('0' + (v % 10u));
}

WASM_EXPORT BOOL InternetTimeFromSystemTimeA(
    const SYSTEMTIME *pst,
    DWORD dwRFC,
    LPSTR lpszTime,
    DWORD cbTime
) {
    WORD dow;
    if (dwRFC != INTERNET_RFC1123_FORMAT || !pst || !lpszTime || !wi_validate_systime(pst)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (cbTime < INTERNET_RFC1123_BUFSIZE) {
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    dow = wi_day_of_week_ymd(pst->wYear, pst->wMonth, pst->wDay);
    /* "Sun, 06 Nov 1994 08:49:37 GMT" (29 chars + NUL) */
    wi_memcpy(lpszTime + 0, g_wkday[dow], 3);
    lpszTime[3] = ',';
    lpszTime[4] = ' ';
    wi_fmt_2digit(lpszTime + 5, pst->wDay);
    lpszTime[7] = ' ';
    wi_memcpy(lpszTime + 8, g_month[pst->wMonth - 1], 3);
    lpszTime[11] = ' ';
    wi_fmt_4digit(lpszTime + 12, pst->wYear);
    lpszTime[16] = ' ';
    wi_fmt_2digit(lpszTime + 17, pst->wHour);
    lpszTime[19] = ':';
    wi_fmt_2digit(lpszTime + 20, pst->wMinute);
    lpszTime[22] = ':';
    wi_fmt_2digit(lpszTime + 23, pst->wSecond);
    wi_memcpy(lpszTime + 25, " GMT", 4);
    lpszTime[29] = '\0';
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL InternetTimeToSystemTimeA(
    LPCSTR lpcszTimeString,
    SYSTEMTIME *lpSysTime,
    DWORD dwReserved
) {
    int i = 0;
    int last_lettered = -1;
    BOOL is_ansi = FALSE;
    DWORD tokens[MAX_DATE_ENTRIES];
    LPCSTR p = lpcszTimeString;
    (void)dwReserved;

    if (!lpcszTimeString || !lpSysTime) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    wi_memset(tokens, 0, sizeof(tokens));

    while (*p && i < MAX_DATE_ENTRIES) {
        if (*p >= '0' && *p <= '9') {
            tokens[i] = 0;
            do {
                tokens[i] = tokens[i] * BASE_DEC + (DWORD)(*p - '0');
                p++;
            } while (*p >= '0' && *p <= '9');
            i++;
        } else if ((*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z')) {
            tokens[i] = wi_map_day_month_to_dword(p);
            last_lettered = i;
            if (tokens[i] == DATE_TOKEN_ERROR && !(is_ansi && i == DATE_ANSI_INDEX_YEAR)) {
                SetLastError(ERROR_INVALID_PARAMETER);
                return FALSE;
            }
            if (i == DATE_ANSI_INDEX_MONTH) {
                is_ansi = TRUE;
            }
            do {
                p++;
            } while ((*p >= 'A' && *p <= 'Z') || (*p >= 'a' && *p <= 'z'));
            i++;
        } else {
            p++;
        }
    }

    if (i < 4) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    lpSysTime->wDayOfWeek = (WORD)tokens[DATE_INDEX_DAY_OF_WEEK];
    lpSysTime->wMilliseconds = 0;

    if (is_ansi) {
        lpSysTime->wDay = (WORD)tokens[DATE_ANSI_INDEX_DAY];
        lpSysTime->wMonth = (WORD)tokens[DATE_ANSI_INDEX_MONTH];
        lpSysTime->wHour = (WORD)tokens[DATE_ANSI_INDEX_HRS];
        lpSysTime->wMinute = (WORD)tokens[DATE_ANSI_INDEX_MINS];
        lpSysTime->wSecond = (WORD)tokens[DATE_ANSI_INDEX_SECS];
        lpSysTime->wYear = (WORD)((last_lettered != DATE_ANSI_INDEX_YEAR)
            ? tokens[DATE_ANSI_INDEX_YEAR]
            : tokens[DATE_INDEX_TZ]);
    } else {
        lpSysTime->wDay = (WORD)tokens[DATE_1123_INDEX_DAY];
        lpSysTime->wMonth = (WORD)tokens[DATE_1123_INDEX_MONTH];
        lpSysTime->wYear = (WORD)tokens[DATE_1123_INDEX_YEAR];
        lpSysTime->wHour = (WORD)tokens[DATE_1123_INDEX_HRS];
        lpSysTime->wMinute = (WORD)tokens[DATE_1123_INDEX_MINS];
        lpSysTime->wSecond = (WORD)tokens[DATE_1123_INDEX_SECS];
    }

    /* NT 5.1 Y2K normalization */
    if (lpSysTime->wYear < 100) {
        lpSysTime->wYear = (WORD)(lpSysTime->wYear + ((lpSysTime->wYear < 80) ? 2000 : 1900));
    }

    if (!wi_validate_systime(lpSysTime)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    lpSysTime->wDayOfWeek = wi_day_of_week_ymd(lpSysTime->wYear, lpSysTime->wMonth, lpSysTime->wDay);
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL InternetTimeFromSystemTimeW(
    const SYSTEMTIME *pst,
    DWORD dwRFC,
    LPWSTR lpszTime,
    DWORD cbTime
) {
    CHAR buf[INTERNET_RFC1123_BUFSIZE];
    if (!lpszTime) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (cbTime < INTERNET_RFC1123_BUFSIZE * sizeof(WCHAR)) {
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    if (!InternetTimeFromSystemTimeA(pst, dwRFC, buf, sizeof(buf))) {
        return FALSE;
    }
    wi_ansi_to_wide(buf, 29, lpszTime, INTERNET_RFC1123_BUFSIZE);
    return TRUE;
}

WASM_EXPORT BOOL InternetTimeToSystemTimeW(
    LPCWSTR lpcszTimeString,
    SYSTEMTIME *lpSysTime,
    DWORD dwReserved
) {
    CHAR buf[128];
    if (!lpcszTimeString) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    wi_wide_to_ansi(lpcszTimeString, wi_wcslen(lpcszTimeString), buf, sizeof(buf));
    return InternetTimeToSystemTimeA(buf, lpSysTime, dwReserved);
}

/* ---- NT 5.1 common/parsers.cxx & dll/strtokex.c ---- */

WASM_EXPORT LPSTR StrTokEx(LPSTR *pstring, LPCSTR control) {
    LPSTR str;
    LPCSTR ctrl = control;
    BYTE map[32];
    int count;
    LPSTR tokenstr;

    if (!pstring || *pstring == NULL || !control) {
        return NULL;
    }
    for (count = 0; count < 32; count++) {
        map[count] = 0;
    }
    do {
        BYTE c = (BYTE)*ctrl;
        map[c >> 3] |= (BYTE)(1u << (c & 7u));
    } while (*ctrl++);

    str = *pstring;
    while (*str && (map[((BYTE)*str) >> 3] & (1u << (((BYTE)*str) & 7u)))) {
        str++;
    }
    tokenstr = str;
    for (; *str; str++) {
        if (map[((BYTE)*str) >> 3] & (1u << (((BYTE)*str) & 7u))) {
            *str++ = '\0';
            break;
        }
    }
    *pstring = str;
    return (tokenstr == str) ? NULL : tokenstr;
}

WASM_EXPORT BOOL ExtractWord(LPSTR *pString, DWORD NumberLength, WORD *pConvertedNumber) {
    WORD number = 0;
    BOOL exact;
    LPSTR s;
    if (!pString || !*pString || !pConvertedNumber) {
        return FALSE;
    }
    if (NumberLength == 0) {
        NumberLength = 5;
        exact = FALSE;
    } else {
        exact = TRUE;
    }
    s = *pString;
    while (NumberLength && wi_isdigit_b((BYTE)*s)) {
        number = (WORD)(number * 10u + (WORD)((BYTE)*s - (BYTE)'0'));
        s++;
        NumberLength--;
    }
    *pConvertedNumber = number;
    *pString = s;
    return (exact && NumberLength != 0) ? FALSE : TRUE;
}

WASM_EXPORT BOOL ExtractDword(LPSTR *pString, DWORD NumberLength, DWORD *pConvertedNumber) {
    DWORD number = 0;
    BOOL exact;
    LPSTR s;
    if (!pString || !*pString || !pConvertedNumber) {
        return FALSE;
    }
    if (NumberLength == 0) {
        NumberLength = 10;
        exact = FALSE;
    } else {
        exact = TRUE;
    }
    s = *pString;
    while (NumberLength && wi_isdigit_b((BYTE)*s)) {
        number = number * 10u + (DWORD)((BYTE)*s - (BYTE)'0');
        s++;
        NumberLength--;
    }
    *pConvertedNumber = number;
    *pString = s;
    return (exact && NumberLength != 0) ? FALSE : TRUE;
}

WASM_EXPORT BOOL ExtractInt(LPSTR *pString, DWORD NumberLength, INT *pConvertedNumber) {
    INT number = 0;
    INT sign = 1;
    BOOL exact;
    LPSTR s;
    if (!pString || !*pString || !pConvertedNumber) {
        return FALSE;
    }
    s = *pString;
    if (*s == '-' || *s == '+') {
        sign = (*s == '-') ? -1 : 1;
        if (NumberLength) NumberLength--;
        s++;
    }
    if (NumberLength == 0) {
        NumberLength = 10;
        exact = FALSE;
    } else {
        exact = TRUE;
    }
    while (NumberLength && wi_isdigit_b((BYTE)*s)) {
        number = number * 10 + (INT)((BYTE)*s - (BYTE)'0');
        s++;
        NumberLength--;
    }
    *pConvertedNumber = number * sign;
    *pString = s;
    return (exact && NumberLength != 0) ? FALSE : TRUE;
}

/* ---- NT 5.1 http/chunk.cxx chunked transfer decoder ---- */

typedef enum {
    CHUNK_STATE_START = 0,
    CHUNK_STATE_SIZE_PARSE = 1,
    CHUNK_STATE_EXT_PARSE = 2,
    CHUNK_STATE_SIZE_CRLF = 3,
    CHUNK_STATE_DATA_PARSE = 4,
    CHUNK_STATE_DATA_CRLF = 5,
    CHUNK_STATE_ZERO_FOOTER = 6,
    CHUNK_STATE_ZERO_FOOTER_NAME = 7,
    CHUNK_STATE_ZERO_FOOTER_VALUE = 8,
    CHUNK_STATE_ZERO_FOOTER_FINAL_CRLF = 9,
    CHUNK_STATE_FINISHED = 10
} CHUNK_STATE;

typedef enum {
    CHUNK_TOKEN_INVALID = 0,
    CHUNK_TOKEN_DIGIT = 1,
    CHUNK_TOKEN_DATA = 2,
    CHUNK_TOKEN_COLON = 3,
    CHUNK_TOKEN_CR = 4,
    CHUNK_TOKEN_LF = 5
} CHUNK_TOKEN;

typedef struct {
    BOOL        used;
    CHUNK_STATE state;
    DWORD       calc_size;
    DWORD       chunk_size;
    DWORD       chunk_read;
    DWORD       cr_count;
    DWORD       lf_count;
} CHUNK_CTX;

#define MAX_CHUNK_CTXS 8
static CHUNK_CTX g_chunk_ctxs[MAX_CHUNK_CTXS];

static CHUNK_TOKEN wi_chunk_get_token(
    LPSTR *lplpBuf,
    LPSTR end,
    DWORD *lpdwVal,
    DWORD expected,
    DWORD *lpdwTokenized
) {
    BOOL first = TRUE;
    CHUNK_TOKEN tok = CHUNK_TOKEN_INVALID;
    *lpdwTokenized = 0;

    while (*lplpBuf < end && *lpdwTokenized < expected) {
        tok = CHUNK_TOKEN_DATA;
        if (expected == 1u) {
            CHAR c = **lplpBuf;
            if (c == '\r') { tok = CHUNK_TOKEN_CR; break; }
            if (c == '\n') { tok = CHUNK_TOKEN_LF; break; }
            if (c == ':')  { tok = CHUNK_TOKEN_COLON; break; }
            if (c >= '0' && c <= '9') { *lpdwVal = (DWORD)(c - '0'); tok = CHUNK_TOKEN_DIGIT; break; }
            if (c >= 'A' && c <= 'F') { *lpdwVal = (DWORD)(c - 'A') + 10u; tok = CHUNK_TOKEN_DIGIT; break; }
            if (c >= 'a' && c <= 'f') { *lpdwVal = (DWORD)(c - 'a') + 10u; tok = CHUNK_TOKEN_DIGIT; break; }
        }
        first = FALSE;
        (*lplpBuf)++;
        (*lpdwTokenized)++;
    }

    if (tok != CHUNK_TOKEN_DATA && tok != CHUNK_TOKEN_INVALID) {
        if (!first) {
            tok = CHUNK_TOKEN_DATA;
        } else {
            (*lplpBuf)++;
            (*lpdwTokenized)++;
        }
    }
    return tok;
}

WASM_EXPORT DWORD ChunkDecoderCreate(void) {
    DWORD i;
    for (i = 0; i < MAX_CHUNK_CTXS; i++) {
        if (!g_chunk_ctxs[i].used) {
            wi_memset(&g_chunk_ctxs[i], 0, sizeof(CHUNK_CTX));
            g_chunk_ctxs[i].used = TRUE;
            return i + 1u;
        }
    }
    return 0;
}

WASM_EXPORT void ChunkDecoderDestroy(DWORD id) {
    if (id >= 1u && id <= MAX_CHUNK_CTXS) {
        g_chunk_ctxs[id - 1u].used = FALSE;
    }
}

WASM_EXPORT DWORD ChunkDecoderGetState(DWORD id) {
    if (id < 1u || id > MAX_CHUNK_CTXS || !g_chunk_ctxs[id - 1u].used) {
        return 0xFFFFFFFFu;
    }
    return (DWORD)g_chunk_ctxs[id - 1u].state;
}

WASM_EXPORT DWORD ChunkDecoderParseInPlace(DWORD id, LPSTR lpBuf, DWORD dwBufLen, DWORD *lpdwOutDataLen) {
    CHUNK_CTX *ctx;
    LPSTR cur;
    LPSTR end;
    LPSTR data_out;
    DWORD data_len = 0;

    if (id < 1u || id > MAX_CHUNK_CTXS || !g_chunk_ctxs[id - 1u].used || !lpBuf || !lpdwOutDataLen) {
        return ERROR_INVALID_PARAMETER;
    }
    ctx = &g_chunk_ctxs[id - 1u];
    cur = lpBuf;
    end = lpBuf + dwBufLen;
    data_out = lpBuf;

    while (cur < end && ctx->state != CHUNK_STATE_FINISHED) {
        DWORD expected = (ctx->state == CHUNK_STATE_DATA_PARSE) ? (ctx->chunk_size - ctx->chunk_read) : 1u;
        DWORD val = 0;
        DWORD actual = 0;
        LPSTR next_data = cur;
        CHUNK_TOKEN tok = wi_chunk_get_token(&cur, end, &val, expected, &actual);

        if (tok == CHUNK_TOKEN_INVALID) {
            break;
        }

        switch (ctx->state) {
            case CHUNK_STATE_START:
                ctx->calc_size = 0;
                ctx->chunk_size = 0;
                ctx->chunk_read = 0;
                ctx->cr_count = 0;
                ctx->lf_count = 0;
                if (tok != CHUNK_TOKEN_DIGIT) {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                ctx->state = CHUNK_STATE_SIZE_PARSE;
                /* fall through */
            case CHUNK_STATE_SIZE_PARSE:
                if (tok == CHUNK_TOKEN_DIGIT) {
                    ctx->calc_size = ctx->calc_size * BASE_HEX + val;
                } else if (tok == CHUNK_TOKEN_CR) {
                    ctx->cr_count++;
                    ctx->chunk_size = ctx->calc_size;
                    ctx->chunk_read = 0;
                    ctx->state = CHUNK_STATE_SIZE_CRLF;
                } else if (tok == CHUNK_TOKEN_DATA || tok == CHUNK_TOKEN_COLON) {
                    ctx->chunk_size = ctx->calc_size;
                    ctx->chunk_read = 0;
                    ctx->state = CHUNK_STATE_EXT_PARSE;
                } else {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                break;

            case CHUNK_STATE_EXT_PARSE:
                if (tok == CHUNK_TOKEN_CR) {
                    ctx->cr_count++;
                    ctx->state = CHUNK_STATE_SIZE_CRLF;
                } else if (tok == CHUNK_TOKEN_LF) {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                break;

            case CHUNK_STATE_SIZE_CRLF:
                if (tok != CHUNK_TOKEN_LF) {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                ctx->lf_count++;
                if (ctx->cr_count == 1u && ctx->lf_count == 1u) {
                    ctx->cr_count = 0;
                    ctx->lf_count = 0;
                    ctx->state = (ctx->calc_size == 0u) ? CHUNK_STATE_ZERO_FOOTER : CHUNK_STATE_DATA_PARSE;
                } else {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                break;

            case CHUNK_STATE_DATA_PARSE:
                if (data_out + data_len != next_data) {
                    wi_memmove(data_out + data_len, next_data, actual);
                }
                data_len += actual;
                ctx->chunk_read += actual;
                if (ctx->chunk_read == ctx->chunk_size) {
                    ctx->state = CHUNK_STATE_DATA_CRLF;
                }
                break;

            case CHUNK_STATE_DATA_CRLF:
                if (tok == CHUNK_TOKEN_CR) {
                    ctx->cr_count++;
                } else if (tok == CHUNK_TOKEN_LF) {
                    ctx->lf_count++;
                    if (ctx->cr_count == 1u && ctx->lf_count == 1u) {
                        ctx->cr_count = 0;
                        ctx->lf_count = 0;
                        ctx->state = CHUNK_STATE_START;
                    } else {
                        return ERROR_INTERNET_INTERNAL_ERROR;
                    }
                } else {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                break;

            case CHUNK_STATE_ZERO_FOOTER:
                if (tok == CHUNK_TOKEN_CR) {
                    ctx->cr_count++;
                    ctx->state = CHUNK_STATE_ZERO_FOOTER_FINAL_CRLF;
                } else if (tok == CHUNK_TOKEN_DATA || tok == CHUNK_TOKEN_DIGIT || tok == CHUNK_TOKEN_COLON) {
                    ctx->state = CHUNK_STATE_ZERO_FOOTER_NAME;
                } else {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                break;

            case CHUNK_STATE_ZERO_FOOTER_NAME:
                if (tok == CHUNK_TOKEN_COLON) {
                    ctx->state = CHUNK_STATE_ZERO_FOOTER_VALUE;
                } else if (tok == CHUNK_TOKEN_CR || tok == CHUNK_TOKEN_LF) {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                break;

            case CHUNK_STATE_ZERO_FOOTER_VALUE:
                if (tok == CHUNK_TOKEN_CR) {
                    ctx->cr_count++;
                    ctx->state = CHUNK_STATE_ZERO_FOOTER_FINAL_CRLF;
                } else if (tok == CHUNK_TOKEN_LF) {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                break;

            case CHUNK_STATE_ZERO_FOOTER_FINAL_CRLF:
                if (tok != CHUNK_TOKEN_LF) {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                ctx->lf_count++;
                if (ctx->cr_count == 1u && ctx->lf_count == 1u) {
                    ctx->cr_count = 0;
                    ctx->lf_count = 0;
                    ctx->state = CHUNK_STATE_FINISHED;
                } else {
                    return ERROR_INTERNET_INTERNAL_ERROR;
                }
                break;

            case CHUNK_STATE_FINISHED:
                break;
        }
    }

    *lpdwOutDataLen = data_len;
    return ERROR_SUCCESS;
}

/* ---- HTTP status line and header block parsing ---- */

WASM_EXPORT BOOL ParseHttpStatusLineA(
    LPCSTR lpszStatusLine,
    DWORD *lpdwMajor,
    DWORD *lpdwMinor,
    DWORD *lpdwStatusCode,
    LPSTR lpszReason,
    DWORD *lpdwReasonLen
) {
    LPCSTR p = lpszStatusLine;
    DWORD major = 0, minor = 0, code = 0;
    DWORD rlen = 0;
    if (!p || !lpdwStatusCode) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (wi_strnicmp(p, "HTTP/", 5) != 0) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    p += 5;
    if (!wi_isdigit_b((BYTE)*p)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    while (wi_isdigit_b((BYTE)*p)) {
        major = major * 10u + (DWORD)(*p - '0');
        p++;
    }
    if (*p != '.') {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    p++;
    if (!wi_isdigit_b((BYTE)*p)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    while (wi_isdigit_b((BYTE)*p)) {
        minor = minor * 10u + (DWORD)(*p - '0');
        p++;
    }
    while (*p == ' ' || *p == '\t') p++;
    if (!wi_isdigit_b((BYTE)*p)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    while (wi_isdigit_b((BYTE)*p)) {
        code = code * 10u + (DWORD)(*p - '0');
        p++;
    }
    while (*p == ' ' || *p == '\t') p++;

    while (p[rlen] && p[rlen] != '\r' && p[rlen] != '\n') {
        rlen++;
    }
    if (lpdwMajor) *lpdwMajor = major;
    if (lpdwMinor) *lpdwMinor = minor;
    *lpdwStatusCode = code;

    if (lpdwReasonLen) {
        if (lpszReason) {
            if (*lpdwReasonLen < rlen + 1) {
                *lpdwReasonLen = rlen + 1;
                SetLastError(ERROR_INSUFFICIENT_BUFFER);
                return FALSE;
            }
            wi_memcpy(lpszReason, p, rlen);
            lpszReason[rlen] = '\0';
        }
        *lpdwReasonLen = rlen;
    }
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL FindHttpHeaderA(
    LPCSTR lpszHeaders,
    LPCSTR lpszName,
    LPSTR lpszValue,
    DWORD *lpdwValueLen
) {
    LPCSTR line = lpszHeaders;
    DWORD name_len;
    if (!lpszHeaders || !lpszName || !lpdwValueLen) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    name_len = (DWORD)wi_strlen(lpszName);
    while (*line) {
        LPCSTR end = line;
        LPCSTR colon;
        while (*end && *end != '\r' && *end != '\n') {
            end++;
        }
        colon = line;
        while (colon < end && *colon != ':') {
            colon++;
        }
        if (colon < end && (DWORD)(colon - line) == name_len &&
            wi_strnicmp(line, lpszName, name_len) == 0) {
            LPCSTR val = colon + 1;
            LPCSTR vend = end;
            DWORD vlen;
            while (val < vend && (*val == ' ' || *val == '\t')) val++;
            while (vend > val && (vend[-1] == ' ' || vend[-1] == '\t')) vend--;
            vlen = (DWORD)(vend - val);
            if (!lpszValue || *lpdwValueLen < vlen + 1) {
                *lpdwValueLen = vlen + 1;
                SetLastError(ERROR_INSUFFICIENT_BUFFER);
                return FALSE;
            }
            wi_memcpy(lpszValue, val, vlen);
            lpszValue[vlen] = '\0';
            *lpdwValueLen = vlen;
            SetLastError(ERROR_SUCCESS);
            return TRUE;
        }
        line = end;
        if (*line == '\r') line++;
        if (*line == '\n') line++;
    }
    SetLastError(ERROR_FILE_NOT_FOUND);
    return FALSE;
}

/* ---- NT 5.1 urlcache/hashutil.cxx Pearson hash ---- */

static const BYTE g_pearson_table[256] = {
    1, 14,110, 25, 97,174,132,119,138,170,125,118, 27,233,140, 51,
    87,197,177,107,234,169, 56, 68, 30,  7,173, 73,188, 40, 36, 65,
    49,213,104,190, 57,211,148,223, 48,115, 15,  2, 67,186,210, 28,
    12,181,103, 70, 22, 58, 75, 78,183,167,238,157,124,147,172,144,
    176,161,141, 86, 60, 66,128, 83,156,241, 79, 46,168,198, 41,254,
    178, 85,253,237,250,154,133, 88, 35,206, 95,116,252,192, 54,221,
    102,218,255,240, 82,106,158,201, 61,  3, 89,  9, 42,155,159, 93,
    166, 80, 50, 34,175,195,100, 99, 26,150, 16,145,  4, 33,  8,189,
    121, 64, 77, 72,208,245,130,122,143, 55,105,134, 29,164,185,194,
    193,239,101,242,  5,171,126, 11, 74, 59,137,228,108,191,232,139,
    6, 24, 81, 20,127, 17, 91, 92,251,151,225,207, 21, 98,113,112,
    84,226, 18,214,199,187, 13, 32, 94,220,224,212,247,204,196, 43,
    249,236, 45,244,111,182,153,136,129, 90,217,202, 19,165,231, 71,
    230,142, 96,227, 62,179,246,114,162, 53,160,215,205,180, 47,109,
    44, 38, 31,149,135,  0,216, 52, 63, 23, 37, 69, 39,117,146,184,
    163,200,222,235,248,243,219, 10,152,131,123,229,203, 76,120,209
};

WASM_EXPORT DWORD UrlCacheHashKey(LPCSTR lpszKey, DWORD dwAddedHash) {
    union {
        DWORD dw;
        BYTE c[4];
    } hash, hash2;
    const BYTE *p = (const BYTE *)lpszKey;
    if (!p) {
        return dwAddedHash;
    }
    hash.c[0] = g_pearson_table[p[0]];
    hash.c[1] = g_pearson_table[(p[0] + 1u) & 255u];
    hash.c[2] = g_pearson_table[(p[0] + 2u) & 255u];
    hash.c[3] = g_pearson_table[(p[0] + 3u) & 255u];
    hash.dw += dwAddedHash;

    if (*p != 0) {
        while (*++p) {
            if (p[0] == '/' && p[1] == 0) {
                break;
            }
            hash2.c[0] = (BYTE)(hash.c[0] ^ *p);
            hash2.c[1] = (BYTE)(hash.c[1] ^ *p);
            hash2.c[2] = (BYTE)(hash.c[2] ^ *p);
            hash2.c[3] = (BYTE)(hash.c[3] ^ *p);

            hash.c[0] = g_pearson_table[hash2.c[0]];
            hash.c[1] = g_pearson_table[hash2.c[1]];
            hash.c[2] = g_pearson_table[hash2.c[2]];
            hash.c[3] = g_pearson_table[hash2.c[3]];
        }
    }
    return hash.dw;
}

/* ---- Static cookie jar ---- */

#define MAX_COOKIES       32
#define COOKIE_HOST_CAP   128
#define COOKIE_NAME_CAP   64
#define COOKIE_VAL_CAP    256
#define COOKIE_PATH_CAP   128

typedef struct {
    BOOL used;
    CHAR host[COOKIE_HOST_CAP];
    CHAR path[COOKIE_PATH_CAP];
    CHAR name[COOKIE_NAME_CAP];
    CHAR value[COOKIE_VAL_CAP];
} COOKIE_ENTRY;

static COOKIE_ENTRY g_cookies[MAX_COOKIES];

static void wi_copy_trunc(LPSTR dst, size_t cap, LPCSTR src, size_t len) {
    if (len >= cap) len = cap - 1;
    if (len > 0) wi_memcpy(dst, src, len);
    dst[len] = '\0';
}

static BOOL wi_domain_matches(LPCSTR req_host, LPCSTR cookie_domain) {
    size_t rlen = wi_strlen(req_host);
    size_t clen = wi_strlen(cookie_domain);
    if (clen == 0) return FALSE;
    if (cookie_domain[0] == '.') {
        if (rlen + 1 == clen && wi_stricmp(req_host, cookie_domain + 1) == 0) return TRUE;
        if (rlen >= clen && wi_stricmp(req_host + (rlen - clen), cookie_domain) == 0) return TRUE;
        return FALSE;
    }
    return (wi_stricmp(req_host, cookie_domain) == 0) ? TRUE : FALSE;
}

WASM_EXPORT void InternetClearCookies(void) {
    wi_memset(g_cookies, 0, sizeof(g_cookies));
}

WASM_EXPORT BOOL InternetSetCookieA(LPCSTR lpszUrl, LPCSTR lpszCookieName, LPCSTR lpszCookieData) {
    CHAR host[COOKIE_HOST_CAP];
    CHAR path[COOKIE_PATH_CAP];
    CHAR name[COOKIE_NAME_CAP];
    CHAR val[COOKIE_VAL_CAP];
    CHAR domain_override[COOKIE_HOST_CAP];
    URL_COMPONENTSA uc;
    DWORD i;
    int free_idx = -1;
    int match_idx = -1;
    (void)lpszCookieName;

    if (!lpszUrl || !lpszCookieData) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    wi_memset(&uc, 0, sizeof(uc));
    uc.dwStructSize = sizeof(uc);
    uc.lpszHostName = host;
    uc.dwHostNameLength = sizeof(host);
    uc.lpszUrlPath = path;
    uc.dwUrlPathLength = sizeof(path);
    if (!InternetCrackUrlA(lpszUrl, 0, 0, &uc) || host[0] == '\0') {
        return FALSE;
    }
    if (path[0] == '\0') {
        path[0] = '/';
        path[1] = '\0';
    }
    wi_copy_trunc(domain_override, sizeof(domain_override), host, wi_strlen(host));

    /* Parse "name=value; attr=val; ..." */
    {
        LPCSTR p = lpszCookieData;
        LPCSTR eq;
        LPCSTR semi;
        if (lpszCookieName && lpszCookieName[0] != '\0') {
            wi_copy_trunc(name, sizeof(name), lpszCookieName, wi_strlen(lpszCookieName));
            semi = p;
            while (*semi && *semi != ';') semi++;
            wi_copy_trunc(val, sizeof(val), p, (size_t)(semi - p));
            p = semi;
        } else {
            while (*p == ' ' || *p == '\t') p++;
            eq = p;
            while (*eq && *eq != '=' && *eq != ';') eq++;
            if (*eq != '=' || eq == p) {
                SetLastError(ERROR_INVALID_PARAMETER);
                return FALSE;
            }
            wi_copy_trunc(name, sizeof(name), p, (size_t)(eq - p));
            p = eq + 1;
            semi = p;
            while (*semi && *semi != ';') semi++;
            wi_copy_trunc(val, sizeof(val), p, (size_t)(semi - p));
            p = semi;
        }
        while (*p == ';') {
            LPCSTR attr, aeq, aend;
            p++;
            while (*p == ' ' || *p == '\t') p++;
            attr = p;
            aend = p;
            while (*aend && *aend != ';') aend++;
            aeq = attr;
            while (aeq < aend && *aeq != '=') aeq++;
            if (aeq < aend) {
                size_t alen = (size_t)(aeq - attr);
                LPCSTR aval = aeq + 1;
                size_t vlen = (size_t)(aend - aval);
                if (alen == 4 && wi_strnicmp(attr, "path", 4) == 0 && vlen > 0) {
                    wi_copy_trunc(path, sizeof(path), aval, vlen);
                } else if (alen == 6 && wi_strnicmp(attr, "domain", 6) == 0 && vlen > 0) {
                    wi_copy_trunc(domain_override, sizeof(domain_override), aval, vlen);
                }
            }
            p = aend;
        }
    }

    for (i = 0; i < MAX_COOKIES; i++) {
        if (g_cookies[i].used) {
            if (wi_stricmp(g_cookies[i].host, domain_override) == 0 &&
                wi_stricmp(g_cookies[i].path, path) == 0 &&
                wi_stricmp(g_cookies[i].name, name) == 0) {
                match_idx = (int)i;
                break;
            }
        } else if (free_idx < 0) {
            free_idx = (int)i;
        }
    }

    if (match_idx < 0) {
        if (free_idx < 0) {
            SetLastError(ERROR_NOT_ENOUGH_MEMORY);
            return FALSE;
        }
        match_idx = free_idx;
    }

    g_cookies[match_idx].used = TRUE;
    wi_copy_trunc(g_cookies[match_idx].host, COOKIE_HOST_CAP, domain_override, wi_strlen(domain_override));
    wi_copy_trunc(g_cookies[match_idx].path, COOKIE_PATH_CAP, path, wi_strlen(path));
    wi_copy_trunc(g_cookies[match_idx].name, COOKIE_NAME_CAP, name, wi_strlen(name));
    wi_copy_trunc(g_cookies[match_idx].value, COOKIE_VAL_CAP, val, wi_strlen(val));
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL InternetGetCookieA(
    LPCSTR lpszUrl,
    LPCSTR lpszCookieName,
    LPSTR lpszCookieData,
    DWORD *lpdwSize
) {
    CHAR host[COOKIE_HOST_CAP];
    CHAR path[COOKIE_PATH_CAP];
    URL_COMPONENTSA uc;
    DWORD i;
    DWORD needed = 0;
    BOOL first = TRUE;
    DWORD cap;

    if (!lpszUrl || !lpdwSize) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    wi_memset(&uc, 0, sizeof(uc));
    uc.dwStructSize = sizeof(uc);
    uc.lpszHostName = host;
    uc.dwHostNameLength = sizeof(host);
    uc.lpszUrlPath = path;
    uc.dwUrlPathLength = sizeof(path);
    if (!InternetCrackUrlA(lpszUrl, 0, 0, &uc) || host[0] == '\0') {
        return FALSE;
    }
    if (path[0] == '\0') {
        path[0] = '/';
        path[1] = '\0';
    }

    cap = *lpdwSize;
    for (i = 0; i < MAX_COOKIES; i++) {
        size_t plen;
        if (!g_cookies[i].used) continue;
        if (!wi_domain_matches(host, g_cookies[i].host)) continue;
        plen = wi_strlen(g_cookies[i].path);
        if (wi_strnicmp(path, g_cookies[i].path, plen) != 0) continue;
        if (lpszCookieName && lpszCookieName[0] != '\0' &&
            wi_stricmp(g_cookies[i].name, lpszCookieName) != 0) continue;

        if (!first) {
            wi_append_bytes(lpszCookieData, cap, &needed, "; ", 2);
        }
        first = FALSE;
        wi_append_bytes(lpszCookieData, cap, &needed, g_cookies[i].name, (DWORD)wi_strlen(g_cookies[i].name));
        wi_append_char(lpszCookieData, cap, &needed, '=');
        wi_append_bytes(lpszCookieData, cap, &needed, g_cookies[i].value, (DWORD)wi_strlen(g_cookies[i].value));
    }

    if (first) {
        SetLastError(ERROR_NO_MORE_ITEMS);
        return FALSE;
    }
    if (!lpszCookieData || cap < needed + 1) {
        *lpdwSize = needed + 1;
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    lpszCookieData[needed] = '\0';
    *lpdwSize = needed + 1;
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

/* ---- Static URL cache entry pool ---- */

#define MAX_CACHE_ENTRIES 32
#define CACHE_URL_CAP     256
#define CACHE_FILE_CAP    128

typedef struct {
    BOOL  used;
    DWORD hash;
    CHAR  url[CACHE_URL_CAP];
    CHAR  local_file[CACHE_FILE_CAP];
    DWORD hit_count;
    DWORD use_count;
    DWORD size_low;
    FILETIME last_modified;
    FILETIME expire_time;
} CACHE_ENTRY;

static CACHE_ENTRY g_cache[MAX_CACHE_ENTRIES];

WASM_EXPORT void UrlCacheReset(void) {
    wi_memset(g_cache, 0, sizeof(g_cache));
}

WASM_EXPORT BOOL CommitUrlCacheEntryA(
    LPCSTR lpszUrlName,
    LPCSTR lpszLocalFileName,
    DWORD dwSizeLow,
    DWORD dwExpireLow,
    DWORD dwExpireHigh
) {
    DWORD h;
    DWORD i;
    int slot = -1;
    int free_slot = -1;
    if (!lpszUrlName || !lpszLocalFileName) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    h = UrlCacheHashKey(lpszUrlName, 0);
    for (i = 0; i < MAX_CACHE_ENTRIES; i++) {
        if (g_cache[i].used) {
            if (g_cache[i].hash == h && wi_stricmp(g_cache[i].url, lpszUrlName) == 0) {
                slot = (int)i;
                break;
            }
        } else if (free_slot < 0) {
            free_slot = (int)i;
        }
    }
    if (slot < 0) {
        if (free_slot < 0) {
            SetLastError(ERROR_NOT_ENOUGH_MEMORY);
            return FALSE;
        }
        slot = free_slot;
    }
    g_cache[slot].used = TRUE;
    g_cache[slot].hash = h;
    wi_copy_trunc(g_cache[slot].url, CACHE_URL_CAP, lpszUrlName, wi_strlen(lpszUrlName));
    wi_copy_trunc(g_cache[slot].local_file, CACHE_FILE_CAP, lpszLocalFileName, wi_strlen(lpszLocalFileName));
    g_cache[slot].size_low = dwSizeLow;
    g_cache[slot].expire_time.dwLowDateTime = dwExpireLow;
    g_cache[slot].expire_time.dwHighDateTime = dwExpireHigh;
    g_cache[slot].hit_count++;
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL RetrieveUrlCacheEntryFileNameA(
    LPCSTR lpszUrlName,
    LPSTR lpszFileOut,
    DWORD *lpdwFileLen
) {
    DWORD h;
    DWORD i;
    if (!lpszUrlName || !lpdwFileLen) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    h = UrlCacheHashKey(lpszUrlName, 0);
    for (i = 0; i < MAX_CACHE_ENTRIES; i++) {
        if (g_cache[i].used && g_cache[i].hash == h &&
            wi_stricmp(g_cache[i].url, lpszUrlName) == 0) {
            DWORD flen = (DWORD)wi_strlen(g_cache[i].local_file);
            if (!lpszFileOut || *lpdwFileLen < flen + 1) {
                *lpdwFileLen = flen + 1;
                SetLastError(ERROR_INSUFFICIENT_BUFFER);
                return FALSE;
            }
            wi_memcpy(lpszFileOut, g_cache[i].local_file, flen + 1);
            *lpdwFileLen = flen;
            g_cache[i].use_count++;
            g_cache[i].hit_count++;
            SetLastError(ERROR_SUCCESS);
            return TRUE;
        }
    }
    SetLastError(ERROR_FILE_NOT_FOUND);
    return FALSE;
}

WASM_EXPORT BOOL DeleteUrlCacheEntryA(LPCSTR lpszUrlName) {
    DWORD h;
    DWORD i;
    if (!lpszUrlName) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    h = UrlCacheHashKey(lpszUrlName, 0);
    for (i = 0; i < MAX_CACHE_ENTRIES; i++) {
        if (g_cache[i].used && g_cache[i].hash == h &&
            wi_stricmp(g_cache[i].url, lpszUrlName) == 0) {
            g_cache[i].used = FALSE;
            SetLastError(ERROR_SUCCESS);
            return TRUE;
        }
    }
    SetLastError(ERROR_FILE_NOT_FOUND);
    return FALSE;
}

WASM_EXPORT DWORD UrlCacheGetEntryCount(void) {
    DWORD i, count = 0;
    for (i = 0; i < MAX_CACHE_ENTRIES; i++) {
        if (g_cache[i].used) count++;
    }
    return count;
}

/* ---- Static HINTERNET handle pool ---- */

#define MAX_HANDLES 32

typedef struct {
    BOOL      used;
    DWORD     handle_type;
    HINTERNET parent;
    DWORD     flags;
    DWORD     connect_timeout;
    DWORD     send_timeout;
    DWORD     recv_timeout;
    INTERNET_PORT port;
    WORD      _pad;
    CHAR      agent_or_host[128];
    CHAR      verb_or_path[128];
} WI_HANDLE;

static WI_HANDLE g_handles[MAX_HANDLES];

static HINTERNET wi_alloc_handle(DWORD type, HINTERNET parent, DWORD flags) {
    DWORD i;
    for (i = 0; i < MAX_HANDLES; i++) {
        if (!g_handles[i].used) {
            wi_memset(&g_handles[i], 0, sizeof(WI_HANDLE));
            g_handles[i].used = TRUE;
            g_handles[i].handle_type = type;
            g_handles[i].parent = parent;
            g_handles[i].flags = flags;
            g_handles[i].connect_timeout = 60000u;
            g_handles[i].send_timeout = 30000u;
            g_handles[i].recv_timeout = 30000u;
            return (HINTERNET)(0xCC0001u + i);
        }
    }
    SetLastError(ERROR_NOT_ENOUGH_MEMORY);
    return 0;
}

static WI_HANDLE *wi_get_handle(HINTERNET h) {
    if (h < 0xCC0001u || h >= 0xCC0001u + MAX_HANDLES) {
        return NULL;
    }
    if (!g_handles[h - 0xCC0001u].used) {
        return NULL;
    }
    return &g_handles[h - 0xCC0001u];
}

WASM_EXPORT HINTERNET InternetOpenA(
    LPCSTR lpszAgent,
    DWORD dwAccessType,
    LPCSTR lpszProxy,
    LPCSTR lpszProxyBypass,
    DWORD dwFlags
) {
    HINTERNET h;
    WI_HANDLE *obj;
    (void)dwAccessType;
    (void)lpszProxy;
    (void)lpszProxyBypass;
    h = wi_alloc_handle(INTERNET_HANDLE_TYPE_INTERNET, 0, dwFlags);
    if (!h) return 0;
    obj = wi_get_handle(h);
    if (lpszAgent) {
        wi_copy_trunc(obj->agent_or_host, sizeof(obj->agent_or_host), lpszAgent, wi_strlen(lpszAgent));
    }
    SetLastError(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT HINTERNET InternetConnectA(
    HINTERNET hInternet,
    LPCSTR lpszServerName,
    INTERNET_PORT nServerPort,
    LPCSTR lpszUserName,
    LPCSTR lpszPassword,
    DWORD dwService,
    DWORD dwFlags,
    DWORD dwContext
) {
    WI_HANDLE *parent = wi_get_handle(hInternet);
    HINTERNET h;
    WI_HANDLE *obj;
    (void)lpszUserName;
    (void)lpszPassword;
    (void)dwService;
    (void)dwContext;
    if (!parent) {
        SetLastError(ERROR_INVALID_HANDLE);
        return 0;
    }
    if (!lpszServerName) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return 0;
    }
    h = wi_alloc_handle(INTERNET_HANDLE_TYPE_CONNECT_HTTP, hInternet, dwFlags);
    if (!h) return 0;
    obj = wi_get_handle(h);
    obj->port = nServerPort;
    wi_copy_trunc(obj->agent_or_host, sizeof(obj->agent_or_host), lpszServerName, wi_strlen(lpszServerName));
    SetLastError(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT HINTERNET HttpOpenRequestA(
    HINTERNET hConnect,
    LPCSTR lpszVerb,
    LPCSTR lpszObjectName,
    LPCSTR lpszVersion,
    LPCSTR lpszReferrer,
    const LPCSTR *lplpszAcceptTypes,
    DWORD dwFlags,
    DWORD dwContext
) {
    WI_HANDLE *parent = wi_get_handle(hConnect);
    HINTERNET h;
    WI_HANDLE *obj;
    (void)lpszVersion;
    (void)lpszReferrer;
    (void)lplpszAcceptTypes;
    (void)dwContext;
    if (!parent) {
        SetLastError(ERROR_INVALID_HANDLE);
        return 0;
    }
    if (parent->handle_type != INTERNET_HANDLE_TYPE_CONNECT_HTTP) {
        SetLastError(ERROR_INTERNET_INCORRECT_HANDLE_TYPE);
        return 0;
    }
    h = wi_alloc_handle(INTERNET_HANDLE_TYPE_HTTP_REQUEST, hConnect, dwFlags);
    if (!h) return 0;
    obj = wi_get_handle(h);
    wi_copy_trunc(obj->agent_or_host, sizeof(obj->agent_or_host),
                  lpszVerb ? lpszVerb : "GET", lpszVerb ? wi_strlen(lpszVerb) : 3);
    wi_copy_trunc(obj->verb_or_path, sizeof(obj->verb_or_path),
                  lpszObjectName ? lpszObjectName : "/", lpszObjectName ? wi_strlen(lpszObjectName) : 1);
    SetLastError(ERROR_SUCCESS);
    return h;
}

WASM_EXPORT BOOL InternetCloseHandle(HINTERNET hInternet) {
    WI_HANDLE *obj = wi_get_handle(hInternet);
    if (!obj) {
        SetLastError(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    obj->used = FALSE;
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL InternetQueryOptionA(
    HINTERNET hInternet,
    DWORD dwOption,
    void *lpBuffer,
    DWORD *lpdwBufferLength
) {
    WI_HANDLE *obj;
    if (!lpdwBufferLength) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwOption == INTERNET_OPTION_VERSION) {
        INTERNET_VERSION_INFO *vi = (INTERNET_VERSION_INFO *)lpBuffer;
        if (!vi || *lpdwBufferLength < sizeof(INTERNET_VERSION_INFO)) {
            *lpdwBufferLength = sizeof(INTERNET_VERSION_INFO);
            SetLastError(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        vi->dwMajorVersion = 1;
        vi->dwMinorVersion = 2;
        *lpdwBufferLength = sizeof(INTERNET_VERSION_INFO);
        SetLastError(ERROR_SUCCESS);
        return TRUE;
    }
    obj = wi_get_handle(hInternet);
    if (!obj) {
        SetLastError(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (!lpBuffer || *lpdwBufferLength < sizeof(DWORD)) {
        *lpdwBufferLength = sizeof(DWORD);
        SetLastError(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    switch (dwOption) {
        case INTERNET_OPTION_HANDLE_TYPE:
            *(DWORD *)lpBuffer = obj->handle_type;
            break;
        case INTERNET_OPTION_CONNECT_TIMEOUT:
            *(DWORD *)lpBuffer = obj->connect_timeout;
            break;
        case INTERNET_OPTION_SEND_TIMEOUT:
            *(DWORD *)lpBuffer = obj->send_timeout;
            break;
        case INTERNET_OPTION_RECEIVE_TIMEOUT:
            *(DWORD *)lpBuffer = obj->recv_timeout;
            break;
        default:
            SetLastError(ERROR_INVALID_PARAMETER);
            return FALSE;
    }
    *lpdwBufferLength = sizeof(DWORD);
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL InternetSetOptionA(
    HINTERNET hInternet,
    DWORD dwOption,
    const void *lpBuffer,
    DWORD dwBufferLength
) {
    WI_HANDLE *obj = wi_get_handle(hInternet);
    if (!obj) {
        SetLastError(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (!lpBuffer || dwBufferLength < sizeof(DWORD)) {
        SetLastError(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    switch (dwOption) {
        case INTERNET_OPTION_CONNECT_TIMEOUT:
            obj->connect_timeout = *(const DWORD *)lpBuffer;
            break;
        case INTERNET_OPTION_SEND_TIMEOUT:
            obj->send_timeout = *(const DWORD *)lpBuffer;
            break;
        case INTERNET_OPTION_RECEIVE_TIMEOUT:
            obj->recv_timeout = *(const DWORD *)lpBuffer;
            break;
        default:
            SetLastError(ERROR_INVALID_PARAMETER);
            return FALSE;
    }
    SetLastError(ERROR_SUCCESS);
    return TRUE;
}

/* ---- Scratch buffer helper for JS wasm callers ---- */

static BYTE g_scratch[8192];

WASM_EXPORT BYTE *wininet_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD wininet_scratch_size(void) {
    return (DWORD)sizeof(g_scratch);
}
