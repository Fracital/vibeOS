/*
 * NT 5.1 (Windows XP) urlmon.dll core URL moniker, MIME sniffing, security
 * zone manager, security ID comparison, protocol/media type, and session/binding
 * routines ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - inetcore/urlmon/trans/transapi.cxx:
 *       IsValidURL, CoInternetParseUrl, IsHierarchicalScheme,
 *       IsHierarchicalUrl, CoInternetGetSecurityUrl, CoInternetCombineUrl,
 *       CoInternetCompareUrl, CoInternetQueryInfo, CoInternetGetProtocolFlags
 *   - inetcore/urlmon/trans/datasnif.cxx & datasnif.hxx:
 *       CContentAnalyzer (SampleData, IsBMP, MatchDWordAtOffset,
 *       CheckTextHeaders, CheckBinaryHeaders, FindMimeFromData),
 *       exact magic numbers and MIME type strings
 *   - inetcore/urlmon/iapp/cnet.cxx:
 *       IsKnown2ndSubstring, SecurityIdsMatch, SecurityIdContainsScheme,
 *       CompareSecurityIds
 *   - inetcore/urlmon/zones/secmgr.cxx & zonemgr.cxx:
 *       ScanByte, ScanRange, ReadIPRule, inet_addr,
 *       zone policy/attribute/mapping tables, MapUrlToZone, ProcessUrlAction
 *   - inetcore/urlmon/mon/urldll.cxx:
 *       UrlMkBuildVersion
 *
 * Export names verified against inetcore/urlmon/dll/urlmon.def.
 * Constants and enums verified against inetcore/published/inc/urlmon.idl.
 * Zero imports, static pools, no stubs or placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / COM / URLMON base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  INT;
typedef uint32_t UINT;
typedef int32_t  HRESULT;
typedef uint16_t CLIPFORMAT;
typedef char *   LPSTR;
typedef const char * LPCSTR;
typedef WCHAR *  LPWSTR;
typedef const WCHAR * LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h / urlmon.idl) ---- */

#define S_OK                    ((HRESULT)0x00000000L)
#define S_FALSE                 ((HRESULT)0x00000001L)
#define E_NOTIMPL               ((HRESULT)0x80004001L)
#define E_FAIL                  ((HRESULT)0x80004005L)
#define E_UNEXPECTED            ((HRESULT)0x8000FFFFL)
#define E_OUTOFMEMORY           ((HRESULT)0x8007000EL)
#define E_INVALIDARG            ((HRESULT)0x80070057L)
#define E_POINTER               ((HRESULT)0x80004003L)
#define INET_E_DEFAULT_ACTION   ((HRESULT)0x800C0011L)
#define INET_E_UNKNOWN_PROTOCOL ((HRESULT)0x800C000DL)
#define INET_E_INVALID_URL      ((HRESULT)0x800C0002L)
#define HRESULT_FROM_WIN32_INSUFFICIENT_BUFFER ((HRESULT)0x8007007AL)

/* ---- URL scheme constants (shlwapi.h) ---- */

#define URL_SCHEME_INVALID     (-1)
#define URL_SCHEME_UNKNOWN     0
#define URL_SCHEME_FTP         1
#define URL_SCHEME_HTTP        2
#define URL_SCHEME_GOPHER      3
#define URL_SCHEME_MAILTO      4
#define URL_SCHEME_NEWS        5
#define URL_SCHEME_NNTP        6
#define URL_SCHEME_TELNET      7
#define URL_SCHEME_WAIS        8
#define URL_SCHEME_FILE        9
#define URL_SCHEME_MK          10
#define URL_SCHEME_HTTPS       11
#define URL_SCHEME_SHELL       12
#define URL_SCHEME_SNEWS       13
#define URL_SCHEME_LOCAL       14
#define URL_SCHEME_JAVASCRIPT  15
#define URL_SCHEME_VBSCRIPT    16
#define URL_SCHEME_ABOUT       17
#define URL_SCHEME_RES         18
#define URL_SCHEME_MAXVALUE    19

/* ---- PARSEACTION / PSUACTION / QUERYOPTION (urlmon.idl) ---- */

#define PARSE_CANONICALIZE     1
#define PARSE_FRIENDLY         2
#define PARSE_SECURITY_URL     3
#define PARSE_ROOTDOCUMENT     4
#define PARSE_DOCUMENT         5
#define PARSE_ANCHOR           6
#define PARSE_ENCODE           7
#define PARSE_DECODE           8
#define PARSE_PATH_FROM_URL    9
#define PARSE_URL_FROM_PATH    10
#define PARSE_MIME             11
#define PARSE_SERVER           12
#define PARSE_SCHEMA           13
#define PARSE_SITE             14
#define PARSE_DOMAIN           15
#define PARSE_LOCATION         16
#define PARSE_SECURITY_DOMAIN  17
#define PARSE_ESCAPE           18
#define PARSE_UNESCAPE         19

#define PSU_DEFAULT            1
#define PSU_SECURITY_URL_ONLY  2

#define QUERY_EXPIRATION_DATE     1
#define QUERY_TIME_OF_LAST_CHANGE 2
#define QUERY_CONTENT_ENCODING    3
#define QUERY_CONTENT_TYPE        4
#define QUERY_REFRESH             5
#define QUERY_RECOMBINE           6
#define QUERY_CAN_NAVIGATE        7
#define QUERY_USES_NETWORK        8
#define QUERY_IS_CACHED           9
#define QUERY_IS_INSTALLEDENTRY   10
#define QUERY_IS_CACHED_OR_MAPPED 11
#define QUERY_USES_CACHE          12
#define QUERY_IS_SECURE           13
#define QUERY_IS_SAFE             14

/* CoInternetCompareUrl flags */
#define CF_INGNORE_SLASH       0x00000001u

/* FindMimeFromData flags */
#define FMFD_DEFAULT             0x00000000u
#define FMFD_URLASFILENAME       0x00000001u
#define FMFD_ENABLEMIMESNIFFING  0x00000002u
#define FMFD_IGNOREMIMETEXTPLAIN 0x00000004u

/* CreateURLMonikerEx flags */
#define URL_MK_LEGACY            0x00000000u
#define URL_MK_UNIFORM           0x00000001u
#define URL_MK_NO_CANONICALIZE   0x00000002u

/* UrlMkSetSessionOption / UrlMkGetSessionOption keys */
#define URLMON_OPTION_USERAGENT           0x10000001u
#define URLMON_OPTION_USERAGENT_REFRESH   0x10000002u
#define URLMON_OPTION_URL_ENCODING        0x10000004u

/* ---- URL Zones & Policies (urlmon.idl) ---- */

#define URLZONE_PREDEFINED_MIN  0u
#define URLZONE_LOCAL_MACHINE   0u
#define URLZONE_INTRANET        1u
#define URLZONE_TRUSTED         2u
#define URLZONE_INTERNET        3u
#define URLZONE_UNTRUSTED       4u
#define URLZONE_PREDEFINED_MAX  999u
#define URLZONE_USER_MIN        1000u
#define URLZONE_USER_MAX        10000u

#define URLTEMPLATE_CUSTOM      0x000000u
#define URLTEMPLATE_LOW         0x010000u
#define URLTEMPLATE_MEDLOW      0x010500u
#define URLTEMPLATE_MEDIUM      0x011000u
#define URLTEMPLATE_HIGH        0x012000u

#define ZAFLAGS_CUSTOM_EDIT            0x00000001u
#define ZAFLAGS_ADD_SITES              0x00000002u
#define ZAFLAGS_REQUIRE_VERIFICATION   0x00000004u
#define ZAFLAGS_INCLUDE_PROXY_OVERRIDE 0x00000008u
#define ZAFLAGS_INCLUDE_INTRANET_SITES 0x00000010u
#define ZAFLAGS_NO_UI                  0x00000020u
#define ZAFLAGS_SUPPORTS_VERIFICATION  0x00000040u
#define ZAFLAGS_UNC_AS_INTRANET        0x00000080u

#define URLPOLICY_ALLOW                0x00u
#define URLPOLICY_QUERY                0x01u
#define URLPOLICY_DISALLOW             0x03u
#define URLPOLICY_MASK_PERMISSIONS     0x0Fu

#define URLACTION_DOWNLOAD_SIGNED_ACTIVEX     0x00001001u
#define URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX   0x00001004u
#define URLACTION_ACTIVEX_RUN                 0x00001200u
#define URLACTION_ACTIVEX_OVERRIDE_OBJECT_SAFETY 0x00001201u
#define URLACTION_ACTIVEX_CONFIRM_NOOBJECTSAFETY 0x00001204u
#define URLACTION_ACTIVEX_TREATASUNTRUSTED    0x00001205u
#define URLACTION_SCRIPT_RUN                  0x00001400u
#define URLACTION_SCRIPT_OVERRIDE_SAFETY      0x00001401u
#define URLACTION_SCRIPT_JAVA_USE             0x00001402u
#define URLACTION_SCRIPT_SAFE_ACTIVEX         0x00001405u
#define URLACTION_CROSS_DOMAIN_DATA           0x00001406u
#define URLACTION_SCRIPT_PASTE                0x00001407u
#define URLACTION_HTML_SUBMIT_FORMS           0x00001601u
#define URLACTION_HTML_FONT_DOWNLOAD          0x00001604u
#define URLACTION_HTML_JAVA_RUN               0x00001605u
#define URLACTION_HTML_USERDATA_SAVE          0x00001606u
#define URLACTION_HTML_SUBFRAME_NAVIGATE      0x00001607u
#define URLACTION_HTML_META_REFRESH           0x00001608u
#define URLACTION_HTML_MIXED_CONTENT          0x00001609u
#define URLACTION_SHELL_INSTALL_DTITEMS       0x00001800u
#define URLACTION_SHELL_MOVE_OR_COPY          0x00001802u
#define URLACTION_SHELL_FILE_DOWNLOAD         0x00001803u
#define URLACTION_SHELL_SHELLEXECUTE          0x00001806u
#define URLACTION_CREDENTIALS_USE             0x00001A00u
#define URLACTION_AUTHENTICATE_CLIENT         0x00001A01u
#define URLACTION_COOKIES                     0x00001A02u
#define URLACTION_COOKIES_SESSION             0x00001A03u
#define URLACTION_CLIENT_CERT_PROMPT          0x00001A04u
#define URLACTION_COOKIES_THIRD_PARTY         0x00001A05u
#define URLACTION_COOKIES_SESSION_THIRD_PARTY 0x00001A06u
#define URLACTION_COOKIES_ENABLED             0x00001A10u
#define URLACTION_JAVA_PERMISSIONS            0x00001C00u

#define URLPOLICY_CREDENTIALS_SILENT_LOGON_OK     0x00000000u
#define URLPOLICY_CREDENTIALS_MUST_PROMPT_USER    0x00010000u
#define URLPOLICY_CREDENTIALS_CONDITIONAL_PROMPT  0x00020000u
#define URLPOLICY_CREDENTIALS_ANONYMOUS_ONLY      0x00030000u

#define URLPOLICY_JAVA_PROHIBIT 0x00000000u
#define URLPOLICY_JAVA_HIGH     0x00010000u
#define URLPOLICY_JAVA_MEDIUM   0x00020000u
#define URLPOLICY_JAVA_LOW      0x00030000u

#define PUAF_DEFAULT            0x00000000u
#define PUAF_NOUI               0x00000001u
#define PUAF_ISFILE             0x00000002u
#define PUAF_WARN_IF_DENIED     0x00000004u
#define PUAF_FORCEUI_FOREGROUND 0x00000008u
#define PUAF_CHECK_TIFS         0x00000010u

#define SZM_CREATE              0x00000000u
#define SZM_DELETE              0x00000001u

#define MAX_URL_LEN             2048u
#define SAMPLE_SIZE             256
#define SZMIMESIZE_MAX          128u
#define DATAFORMAT_UNKNOWN      0u
#define DATAFORMAT_BINARY       1u
#define DATAFORMAT_TEXT         2u
#define DATAFORMAT_TEXTORBINARY 3u
#define DATAFORMAT_AMBIGUOUS    4u

/* Magic header words from inetcore/urlmon/trans/datasnif.cxx */
#define AU_SUN_MAGIC     0x2e736e64u
#define AU_SUN_INV_MAGIC 0x646e732eu
#define AU_DEC_MAGIC     0x2e736400u
#define AU_DEC_INV_MAGIC 0x0064732eu
#define AIFF_MAGIC       0x464f524du
#define AIFF_INV_MAGIC   0x4d524f46u
#define AIFF_MAGIC_1     0x41494646u /* 'AIFF' */
#define AIFF_MAGIC_2     0x41494643u /* 'AIFC' */
#define RIFF_MAGIC       0x52494646u
#define AVI_MAGIC        0x41564920u
#define WAV_MAGIC        0x57415645u
#define JAVA_MAGIC       0xcafebabeu
#define MPEG_MAGIC       0x000001b3u
#define MPEG_MAGIC_2     0x000001bau
#define EMF_MAGIC_1      0x01000000u
#define EMF_MAGIC_2      0x20454d46u
#define WMF_MAGIC        0xd7cdc69au
#define JPEG_MAGIC_1     0xFFu
#define JPEG_MAGIC_2     0xD8u

/* Protocol flags */
#define URLMON_PF_HIERARCHICAL  0x00000001u
#define URLMON_PF_NETWORK       0x00000002u
#define URLMON_PF_SECURE        0x00000004u
#define URLMON_PF_SAFE          0x00000008u
#define URLMON_PF_USES_CACHE    0x00000010u
#define URLMON_PF_CAN_NAVIGATE  0x00000020u

/* ---- Freestanding utility helpers ---- */

static BYTE um_lower_b(BYTE c) {
    return (c >= (BYTE)'A' && c <= (BYTE)'Z') ? (BYTE)(c + 32u) : c;
}

static WCHAR um_lower_w(WCHAR c) {
    return (c >= (WCHAR)'A' && c <= (WCHAR)'Z') ? (WCHAR)(c + 32u) : c;
}

static int um_isdigit_w(WCHAR c) {
    return c >= (WCHAR)'0' && c <= (WCHAR)'9';
}

static int um_isxdigit_w(WCHAR c) {
    return (c >= (WCHAR)'0' && c <= (WCHAR)'9') ||
           (c >= (WCHAR)'a' && c <= (WCHAR)'f') ||
           (c >= (WCHAR)'A' && c <= (WCHAR)'F');
}

static int um_hexval_w(WCHAR c) {
    if (c >= (WCHAR)'0' && c <= (WCHAR)'9') return (int)(c - '0');
    if (c >= (WCHAR)'a' && c <= (WCHAR)'f') return (int)(c - 'a' + 10);
    if (c >= (WCHAR)'A' && c <= (WCHAR)'F') return (int)(c - 'A' + 10);
    return -1;
}

static int um_isspace_w(WCHAR c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f' || c == '\v';
}

static int um_isalpha_w(WCHAR c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
}

static DWORD um_strlen_a(const char *s) {
    DWORD n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

static DWORD um_wcslen(const WCHAR *s) {
    DWORD n = 0;
    if (!s) return 0;
    while (s[n]) n++;
    return n;
}

static void um_copy_a_to_a(char *dst, const char *src, DWORD cap) {
    DWORD i = 0;
    if (!dst || cap == 0) return;
    if (!src) { dst[0] = '\0'; return; }
    while (src[i] && i + 1u < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static void um_copy_a_to_w(WCHAR *dst, const char *src, DWORD cap) {
    DWORD i = 0;
    if (!dst || cap == 0) return;
    if (!src) { dst[0] = 0; return; }
    while (src[i] && i + 1u < cap) {
        dst[i] = (WCHAR)(BYTE)src[i];
        i++;
    }
    dst[i] = 0;
}

static void um_copy_w_to_w(WCHAR *dst, const WCHAR *src, DWORD cap) {
    DWORD i = 0;
    if (!dst || cap == 0) return;
    if (!src) { dst[0] = 0; return; }
    while (src[i] && i + 1u < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
}

static void um_copy_w_to_w_n(WCHAR *dst, const WCHAR *src, DWORD n, DWORD cap) {
    DWORD i = 0;
    if (!dst || cap == 0) return;
    if (!src) { dst[0] = 0; return; }
    while (i < n && src[i] && i + 1u < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
}

static int um_strncmp_b(const BYTE *a, const char *b, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        BYTE cb = (BYTE)b[i];
        if (a[i] != cb) return (int)a[i] - (int)cb;
        if (cb == 0) return 0;
    }
    return 0;
}

static int um_strnicmp_b(const BYTE *a, const char *b, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        BYTE ca = um_lower_b(a[i]);
        BYTE cb = um_lower_b((BYTE)b[i]);
        if (ca != cb) return (int)ca - (int)cb;
        if (cb == 0) return 0;
    }
    return 0;
}

static int um_stricmp_a(const char *a, const char *b) {
    DWORD i = 0;
    while (a[i] && b[i]) {
        BYTE ca = um_lower_b((BYTE)a[i]);
        BYTE cb = um_lower_b((BYTE)b[i]);
        if (ca != cb) return (int)ca - (int)cb;
        i++;
    }
    return (int)um_lower_b((BYTE)a[i]) - (int)um_lower_b((BYTE)b[i]);
}

static int um_wcsicmp(const WCHAR *a, const WCHAR *b) {
    DWORD i = 0;
    if (!a && !b) return 0;
    if (!a) return -1;
    if (!b) return 1;
    while (a[i] && b[i]) {
        WCHAR ca = um_lower_w(a[i]);
        WCHAR cb = um_lower_w(b[i]);
        if (ca != cb) return (int)ca - (int)cb;
        i++;
    }
    return (int)um_lower_w(a[i]) - (int)um_lower_w(b[i]);
}

static int um_wcsicmp_a(const WCHAR *w, const char *a) {
    DWORD i = 0;
    if (!w && !a) return 0;
    if (!w) return -1;
    if (!a) return 1;
    while (w[i] && a[i]) {
        WCHAR cw = um_lower_w(w[i]);
        WCHAR ca = (WCHAR)um_lower_b((BYTE)a[i]);
        if (cw != ca) return (int)cw - (int)ca;
        i++;
    }
    return (int)um_lower_w(w[i]) - (int)um_lower_b((BYTE)a[i]);
}

static int um_wcscmp(const WCHAR *a, const WCHAR *b) {
    DWORD i = 0;
    while (a[i] && b[i]) {
        if (a[i] != b[i]) return (int)a[i] - (int)b[i];
        i++;
    }
    return (int)a[i] - (int)b[i];
}

static void um_zero(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) dst[i] = 0;
}

static void um_copy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) dst[i] = src[i];
}

/* ---- Static scratch buffer for JS interop ---- */

#define UM_IO_BUF_SIZE 65536u
static BYTE g_io_buf[UM_IO_BUF_SIZE] __attribute__((aligned(16)));

WASM_EXPORT BYTE *urlmon_io_buffer(void) {
    return g_io_buf;
}

WASM_EXPORT DWORD urlmon_io_buffer_size(void) {
    return UM_IO_BUF_SIZE;
}

/* ---- Version (inetcore/urlmon/mon/urldll.cxx:890) ---- */

WASM_EXPORT DWORD UrlMkBuildVersion(void) {
    WORD wLowWord = 1u;
    WORD wHighWord = 23u;
    return ((DWORD)wLowWord) | (((DWORD)wHighWord) << 16);
}

/* ---- Scheme table and protocol helpers ---- */

typedef struct {
    const char *name;
    int32_t     scheme;
    WORD        default_port;
    BYTE        hierarchical;
    BYTE        network;
    BYTE        secure;
    BYTE        safe;
    BYTE        uses_cache;
    BYTE        can_navigate;
} UM_SCHEME_INFO;

static const UM_SCHEME_INFO g_schemes[] = {
    { "http",       URL_SCHEME_HTTP,       80u,  1, 1, 0, 0, 1, 1 },
    { "https",      URL_SCHEME_HTTPS,      443u, 1, 1, 1, 0, 1, 1 },
    { "ftp",        URL_SCHEME_FTP,        21u,  1, 1, 0, 0, 1, 1 },
    { "gopher",     URL_SCHEME_GOPHER,     70u,  1, 1, 0, 0, 1, 1 },
    { "file",       URL_SCHEME_FILE,       0u,   0, 0, 0, 1, 0, 1 },
    { "mailto",     URL_SCHEME_MAILTO,     0u,   0, 1, 0, 0, 0, 0 },
    { "news",       URL_SCHEME_NEWS,       119u, 1, 1, 0, 0, 1, 1 },
    { "nntp",       URL_SCHEME_NNTP,       119u, 1, 1, 0, 0, 1, 1 },
    { "snews",      URL_SCHEME_SNEWS,      563u, 1, 1, 1, 0, 1, 1 },
    { "telnet",     URL_SCHEME_TELNET,     23u,  1, 1, 0, 0, 0, 1 },
    { "wais",       URL_SCHEME_WAIS,       210u, 0, 1, 0, 0, 1, 1 },
    { "mk",         URL_SCHEME_MK,         0u,   0, 0, 0, 1, 0, 1 },
    { "shell",      URL_SCHEME_SHELL,      0u,   0, 0, 0, 1, 0, 1 },
    { "local",      URL_SCHEME_LOCAL,      0u,   0, 0, 0, 1, 0, 1 },
    { "javascript", URL_SCHEME_JAVASCRIPT, 0u,   0, 0, 0, 0, 0, 0 },
    { "vbscript",   URL_SCHEME_VBSCRIPT,   0u,   0, 0, 0, 0, 0, 0 },
    { "about",      URL_SCHEME_ABOUT,      0u,   0, 0, 0, 1, 0, 1 },
    { "res",        URL_SCHEME_RES,        0u,   0, 0, 0, 1, 0, 1 },
};

#define NUM_SCHEMES (sizeof(g_schemes) / sizeof(g_schemes[0]))

static const UM_SCHEME_INFO *um_find_scheme_by_id(int32_t scheme) {
    DWORD i;
    for (i = 0; i < (DWORD)NUM_SCHEMES; i++) {
        if (g_schemes[i].scheme == scheme) return &g_schemes[i];
    }
    return NULL;
}

static const UM_SCHEME_INFO *um_find_scheme_by_name_w(const WCHAR *name, DWORD len) {
    DWORD i, j;
    for (i = 0; i < (DWORD)NUM_SCHEMES; i++) {
        const char *s = g_schemes[i].name;
        for (j = 0; j < len && s[j]; j++) {
            if (um_lower_w(name[j]) != (WCHAR)um_lower_b((BYTE)s[j])) break;
        }
        if (j == len && s[j] == '\0') return &g_schemes[i];
    }
    return NULL;
}

/* Parse scheme prefix before ':'. Returns scheme length, or 0 if none. */
static DWORD um_split_scheme_w(const WCHAR *url, int32_t *out_scheme) {
    DWORD i = 0;
    if (!url || !um_isalpha_w(url[0])) {
        if (out_scheme) *out_scheme = URL_SCHEME_INVALID;
        return 0;
    }
    while (url[i]) {
        WCHAR c = url[i];
        if (c == ':') {
            const UM_SCHEME_INFO *info;
            if (i == 1 && (url[1] == ':') && (url[2] == '\\' || url[2] == '/')) {
                if (out_scheme) *out_scheme = URL_SCHEME_FILE;
                return 0;
            }
            info = um_find_scheme_by_name_w(url, i);
            if (out_scheme) *out_scheme = info ? info->scheme : URL_SCHEME_UNKNOWN;
            return i;
        }
        if (!um_isalpha_w(c) && !um_isdigit_w(c) && c != '+' && c != '-' && c != '.') {
            break;
        }
        i++;
    }
    if (out_scheme) *out_scheme = URL_SCHEME_INVALID;
    return 0;
}

WASM_EXPORT BOOL IsHierarchicalScheme(DWORD dwScheme) {
    switch ((int32_t)dwScheme) {
        case URL_SCHEME_HTTP:
        case URL_SCHEME_FTP:
        case URL_SCHEME_HTTPS:
        case URL_SCHEME_NEWS:
        case URL_SCHEME_GOPHER:
        case URL_SCHEME_NNTP:
        case URL_SCHEME_TELNET:
        case URL_SCHEME_SNEWS:
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL IsHierarchicalUrl(LPCWSTR pwszUrl) {
    int32_t scheme = URL_SCHEME_INVALID;
    if (!pwszUrl) return FALSE;
    um_split_scheme_w(pwszUrl, &scheme);
    return IsHierarchicalScheme((DWORD)scheme);
}

WASM_EXPORT WORD UrlMonGetDefaultPort(DWORD dwScheme) {
    const UM_SCHEME_INFO *info = um_find_scheme_by_id((int32_t)dwScheme);
    return info ? info->default_port : 0u;
}

WASM_EXPORT HRESULT CoInternetGetProtocolFlags(LPCWSTR pwzUrl, DWORD *pdwFlags, DWORD dwReserved) {
    int32_t scheme = URL_SCHEME_INVALID;
    const UM_SCHEME_INFO *info;
    DWORD flags = 0;
    (void)dwReserved;
    if (!pwzUrl || !pdwFlags) return E_INVALIDARG;
    *pdwFlags = 0;
    um_split_scheme_w(pwzUrl, &scheme);
    info = um_find_scheme_by_id(scheme);
    if (!info) return INET_E_UNKNOWN_PROTOCOL;
    if (info->hierarchical) flags |= URLMON_PF_HIERARCHICAL;
    if (info->network)      flags |= URLMON_PF_NETWORK;
    if (info->secure)       flags |= URLMON_PF_SECURE;
    if (info->safe)         flags |= URLMON_PF_SAFE;
    if (info->uses_cache)   flags |= URLMON_PF_USES_CACHE;
    if (info->can_navigate) flags |= URLMON_PF_CAN_NAVIGATE;
    *pdwFlags = flags;
    return S_OK;
}

WASM_EXPORT HRESULT IsValidURL(DWORD pBC, LPCWSTR szURL, DWORD dwReserved) {
    int32_t scheme = URL_SCHEME_INVALID;
    DWORD slen;
    (void)pBC;
    (void)dwReserved;
    if (!szURL) return E_INVALIDARG;
    if (szURL[0] == 0) return S_FALSE;
    slen = um_split_scheme_w(szURL, &scheme);
    if (slen > 0 && scheme != URL_SCHEME_INVALID && scheme != URL_SCHEME_UNKNOWN) {
        return S_OK;
    }
    /* DOS drive path or UNC path */
    if (um_isalpha_w(szURL[0]) && szURL[1] == ':' && (szURL[2] == '\\' || szURL[2] == '/')) {
        return S_OK;
    }
    if ((szURL[0] == '\\' && szURL[1] == '\\') || (szURL[0] == '/' && szURL[1] == '/')) {
        return S_OK;
    }
    return S_FALSE;
}

/* ---- URL canonicalization, parsing, combining, comparing ---- */

static int um_needs_escape(WCHAR c) {
    if (c <= 0x20 || c >= 0x7F) return 1;
    if (c == '<' || c == '>' || c == '"' || c == '{' || c == '}' ||
        c == '|' || c == '\\' || c == '^' || c == '`' || c == '[' || c == ']') {
        return 1;
    }
    return 0;
}

static WCHAR um_to_hex(DWORD v) {
    return (WCHAR)(v < 10u ? ('0' + v) : ('A' + (v - 10u)));
}

static HRESULT um_escape_w(const WCHAR *in, WCHAR *out, DWORD cap, DWORD *pcchOut) {
    DWORD i = 0, o = 0;
    if (!in || !pcchOut) return E_INVALIDARG;
    while (in[i]) {
        WCHAR c = in[i];
        if (um_needs_escape(c) && c < 256u) {
            if (out && o + 3u < cap) {
                out[o++] = '%';
                out[o++] = um_to_hex((c >> 4) & 0xFu);
                out[o++] = um_to_hex(c & 0xFu);
            } else {
                o += 3u;
            }
        } else {
            if (out && o + 1u < cap) out[o] = c;
            o++;
        }
        i++;
    }
    if (!out || o + 1u > cap) {
        *pcchOut = o + 1u;
        return E_POINTER;
    }
    out[o] = 0;
    *pcchOut = o;
    return S_OK;
}

static HRESULT um_unescape_w(const WCHAR *in, WCHAR *out, DWORD cap, DWORD *pcchOut) {
    DWORD i = 0, o = 0;
    if (!in || !pcchOut) return E_INVALIDARG;
    while (in[i]) {
        WCHAR c = in[i];
        if (c == '%' && um_isxdigit_w(in[i + 1]) && um_isxdigit_w(in[i + 2])) {
            c = (WCHAR)((um_hexval_w(in[i + 1]) << 4) | um_hexval_w(in[i + 2]));
            i += 3;
        } else {
            i++;
        }
        if (out && o + 1u < cap) out[o] = c;
        o++;
    }
    if (!out || o + 1u > cap) {
        *pcchOut = o + 1u;
        return E_POINTER;
    }
    out[o] = 0;
    *pcchOut = o;
    return S_OK;
}

/* Collapse /./ and /../ in path portion starting at path_start. */
static void um_remove_dot_segments(WCHAR *buf, DWORD path_start) {
    WCHAR tmp[MAX_URL_LEN];
    DWORD src = path_start;
    DWORD dst = 0;
    DWORD end = um_wcslen(buf);
    DWORD suffix_start = end;
    DWORD i;

    for (i = path_start; i < end; i++) {
        if (buf[i] == '?' || buf[i] == '#') {
            suffix_start = i;
            break;
        }
    }

    while (src < suffix_start && dst + 1u < MAX_URL_LEN) {
        if (buf[src] == '/' && buf[src + 1] == '.' &&
            (src + 2 == suffix_start || buf[src + 2] == '/')) {
            src += 2;
            if (src == suffix_start) tmp[dst++] = '/';
            continue;
        }
        if (buf[src] == '/' && buf[src + 1] == '.' && buf[src + 2] == '.' &&
            (src + 3 == suffix_start || buf[src + 3] == '/')) {
            src += 3;
            while (dst > 0 && tmp[dst - 1] != '/') dst--;
            if (dst > 0 && tmp[dst - 1] == '/') dst--;
            if (src == suffix_start) tmp[dst++] = '/';
            continue;
        }
        tmp[dst++] = buf[src++];
    }

    while (src < end && dst + 1u < MAX_URL_LEN) {
        tmp[dst++] = buf[src++];
    }
    tmp[dst] = 0;

    if (path_start + dst + 1u <= MAX_URL_LEN) {
        um_copy_w_to_w(buf + path_start, tmp, MAX_URL_LEN - path_start);
    }
}

static HRESULT um_canonicalize_w(const WCHAR *url, WCHAR *out, DWORD cap, DWORD *pcchOut) {
    WCHAR tmp[MAX_URL_LEN];
    DWORD i = 0, o = 0;
    int32_t scheme = URL_SCHEME_INVALID;
    DWORD slen, path_start = 0;
    DWORD len;

    if (!url || !pcchOut) return E_INVALIDARG;

    /* Trim leading whitespace */
    while (um_isspace_w(url[i])) i++;

    /* Convert backslashes before query/fragment to '/' for hierarchical URLs */
    slen = um_split_scheme_w(url + i, &scheme);
    while (url[i] && o + 1u < MAX_URL_LEN) {
        WCHAR c = url[i++];
        if (c == '\r' || c == '\n' || c == '\t') continue;
        if (c == '\\' && IsHierarchicalScheme((DWORD)scheme)) {
            c = '/';
        }
        if (o < slen) {
            c = um_lower_w(c);
        }
        tmp[o++] = c;
    }
    tmp[o] = 0;

    /* Trim trailing whitespace */
    while (o > 0 && um_isspace_w(tmp[o - 1])) {
        tmp[--o] = 0;
    }

    /* Locate path start after scheme://host */
    if (slen > 0 && tmp[slen] == ':' && tmp[slen + 1] == '/' && tmp[slen + 2] == '/') {
        DWORD p = slen + 3;
        while (tmp[p] && tmp[p] != '/' && tmp[p] != '?' && tmp[p] != '#') {
            tmp[p] = um_lower_w(tmp[p]);
            p++;
        }
        path_start = p;
        if (tmp[p] == '/') {
            um_remove_dot_segments(tmp, path_start);
        } else if (tmp[p] == 0 && IsHierarchicalScheme((DWORD)scheme)) {
            if (p + 2u < MAX_URL_LEN) {
                tmp[p] = '/';
                tmp[p + 1] = 0;
            }
        }
    }

    len = um_wcslen(tmp);
    if (!out || len + 1u > cap) {
        *pcchOut = len + 1u;
        return E_POINTER;
    }
    um_copy_w_to_w(out, tmp, cap);
    *pcchOut = len;
    return S_OK;
}

static HRESULT um_get_host_w(const WCHAR *url, WCHAR *out, DWORD cap, DWORD *pcchOut) {
    int32_t scheme = URL_SCHEME_INVALID;
    DWORD slen, p, start, end, hlen;
    if (!url || !pcchOut) return E_INVALIDARG;
    slen = um_split_scheme_w(url, &scheme);
    if (slen == 0 || url[slen] != ':' || url[slen + 1] != '/' || url[slen + 2] != '/') {
        *pcchOut = 0;
        return E_FAIL;
    }
    p = slen + 3;
    start = p;
    /* Skip optional user:pass@ */
    while (url[p] && url[p] != '/' && url[p] != '?' && url[p] != '#') {
        if (url[p] == '@') {
            start = p + 1;
        }
        p++;
    }
    end = p;
    /* Strip optional :port */
    for (p = start; p < end; p++) {
        if (url[p] == ':') {
            end = p;
            break;
        }
    }
    hlen = end - start;
    if (hlen == 0) {
        *pcchOut = 0;
        return E_FAIL;
    }
    if (!out || hlen + 1u > cap) {
        *pcchOut = hlen + 1u;
        return E_POINTER;
    }
    um_copy_w_to_w_n(out, url + start, hlen, cap);
    *pcchOut = hlen;
    return S_OK;
}

static HRESULT um_write_out_w(const WCHAR *src, DWORD len, WCHAR *out, DWORD cap, DWORD *pcchOut) {
    if (!out || len + 1u > cap) {
        *pcchOut = len + 1u;
        return E_POINTER;
    }
    um_copy_w_to_w_n(out, src, len, cap);
    *pcchOut = len;
    return S_OK;
}

WASM_EXPORT HRESULT CoInternetParseUrl(
    LPCWSTR pwzUrl,
    DWORD   ParseAction,
    DWORD   dwFlags,
    LPWSTR  pszResult,
    DWORD   cchResult,
    DWORD  *pcchResult,
    DWORD   dwReserved
) {
    int32_t scheme = URL_SCHEME_INVALID;
    DWORD slen, len, i;
    (void)dwFlags;
    (void)dwReserved;

    if (!pwzUrl || !pcchResult) return E_INVALIDARG;
    *pcchResult = 0;

    switch (ParseAction) {
        case PARSE_CANONICALIZE:
            return um_canonicalize_w(pwzUrl, pszResult, cchResult, pcchResult);

        case PARSE_SCHEMA:
            slen = um_split_scheme_w(pwzUrl, &scheme);
            if (slen == 0) return E_FAIL;
            return um_write_out_w(pwzUrl, slen, pszResult, cchResult, pcchResult);

        case PARSE_DOMAIN:
        case PARSE_SERVER:
        case PARSE_SITE:
            return um_get_host_w(pwzUrl, pszResult, cchResult, pcchResult);

        case PARSE_ROOTDOCUMENT: {
            WCHAR host[MAX_URL_LEN];
            DWORD hlen = MAX_URL_LEN;
            WCHAR root[MAX_URL_LEN];
            DWORD rlen = 0;
            slen = um_split_scheme_w(pwzUrl, &scheme);
            if (slen == 0 || !IsHierarchicalScheme((DWORD)scheme)) return E_FAIL;
            if (um_get_host_w(pwzUrl, host, MAX_URL_LEN, &hlen) != S_OK) return E_FAIL;
            for (i = 0; i < slen && rlen + 1u < MAX_URL_LEN; i++) root[rlen++] = um_lower_w(pwzUrl[i]);
            if (rlen + 4u + hlen >= MAX_URL_LEN) return E_OUTOFMEMORY;
            root[rlen++] = ':';
            root[rlen++] = '/';
            root[rlen++] = '/';
            for (i = 0; i < hlen; i++) root[rlen++] = host[i];
            root[rlen] = 0;
            return um_write_out_w(root, rlen, pszResult, cchResult, pcchResult);
        }

        case PARSE_SECURITY_URL:
        case PARSE_SECURITY_DOMAIN: {
            WCHAR host[MAX_URL_LEN];
            DWORD hlen = MAX_URL_LEN;
            WCHAR sec[MAX_URL_LEN];
            DWORD rlen = 0;
            slen = um_split_scheme_w(pwzUrl, &scheme);
            if (slen == 0) return E_FAIL;
            for (i = 0; i < slen && rlen + 2u < MAX_URL_LEN; i++) sec[rlen++] = um_lower_w(pwzUrl[i]);
            sec[rlen++] = ':';
            if (um_get_host_w(pwzUrl, host, MAX_URL_LEN, &hlen) == S_OK && hlen > 0) {
                for (i = 0; i < hlen && rlen + 1u < MAX_URL_LEN; i++) sec[rlen++] = um_lower_w(host[i]);
            } else if (scheme == URL_SCHEME_FILE) {
                const char *f = "///";
                for (i = 0; f[i] && rlen + 1u < MAX_URL_LEN; i++) sec[rlen++] = (WCHAR)f[i];
            }
            sec[rlen] = 0;
            return um_write_out_w(sec, rlen, pszResult, cchResult, pcchResult);
        }

        case PARSE_DOCUMENT:
            len = um_wcslen(pwzUrl);
            for (i = 0; i < len; i++) {
                if (pwzUrl[i] == '#') {
                    len = i;
                    break;
                }
            }
            return um_write_out_w(pwzUrl, len, pszResult, cchResult, pcchResult);

        case PARSE_ANCHOR:
        case PARSE_LOCATION:
            for (i = 0; pwzUrl[i]; i++) {
                if (pwzUrl[i] == '#') {
                    const WCHAR *loc = (ParseAction == PARSE_LOCATION) ? (pwzUrl + i + 1) : (pwzUrl + i);
                    return um_write_out_w(loc, um_wcslen(loc), pszResult, cchResult, pcchResult);
                }
            }
            return E_FAIL;

        case PARSE_ENCODE:
        case PARSE_UNESCAPE:
            return um_unescape_w(pwzUrl, pszResult, cchResult, pcchResult);

        case PARSE_ESCAPE:
        case PARSE_DECODE:
            return um_escape_w(pwzUrl, pszResult, cchResult, pcchResult);

        case PARSE_PATH_FROM_URL: {
            WCHAR path[MAX_URL_LEN];
            DWORD p = 0, o = 0;
            slen = um_split_scheme_w(pwzUrl, &scheme);
            if (scheme != URL_SCHEME_FILE) return E_INVALIDARG;
            p = slen + 1;
            if (pwzUrl[p] == '/' && pwzUrl[p + 1] == '/') {
                p += 2;
                if (pwzUrl[p] == '/') p++;
            }
            while (pwzUrl[p] && pwzUrl[p] != '#' && pwzUrl[p] != '?' && o + 1u < MAX_URL_LEN) {
                WCHAR c = pwzUrl[p];
                if (c == '%' && um_isxdigit_w(pwzUrl[p + 1]) && um_isxdigit_w(pwzUrl[p + 2])) {
                    c = (WCHAR)((um_hexval_w(pwzUrl[p + 1]) << 4) | um_hexval_w(pwzUrl[p + 2]));
                    p += 3;
                } else {
                    if (c == '/') c = '\\';
                    p++;
                }
                path[o++] = c;
            }
            path[o] = 0;
            return um_write_out_w(path, o, pszResult, cchResult, pcchResult);
        }

        case PARSE_URL_FROM_PATH: {
            WCHAR out_url[MAX_URL_LEN];
            const char *prefix = "file:///";
            DWORD o = 0;
            for (i = 0; prefix[i]; i++) out_url[o++] = (WCHAR)prefix[i];
            for (i = 0; pwzUrl[i] && o + 1u < MAX_URL_LEN; i++) {
                WCHAR c = pwzUrl[i];
                if (c == '\\') c = '/';
                if (c == ' ' && o + 3u < MAX_URL_LEN) {
                    out_url[o++] = '%';
                    out_url[o++] = '2';
                    out_url[o++] = '0';
                } else {
                    out_url[o++] = c;
                }
            }
            out_url[o] = 0;
            return um_write_out_w(out_url, o, pszResult, cchResult, pcchResult);
        }

        default:
            return E_FAIL;
    }
}

WASM_EXPORT HRESULT CoInternetCombineUrl(
    LPCWSTR pwzBaseUrl,
    LPCWSTR pwzRelativeUrl,
    DWORD   dwFlags,
    LPWSTR  pszResult,
    DWORD   cchResult,
    DWORD  *pcchResult,
    DWORD   dwReserved
) {
    WCHAR combined[MAX_URL_LEN];
    int32_t rel_scheme = URL_SCHEME_INVALID;
    int32_t base_scheme = URL_SCHEME_INVALID;
    DWORD slen, blen, auth_end, last_slash, i, o;
    (void)dwFlags;
    (void)dwReserved;

    if (!pwzBaseUrl || !pwzRelativeUrl || !pcchResult) return E_INVALIDARG;

    /* Absolute relative URL wins outright */
    slen = um_split_scheme_w(pwzRelativeUrl, &rel_scheme);
    if (slen > 0 && rel_scheme != URL_SCHEME_INVALID) {
        return um_canonicalize_w(pwzRelativeUrl, pszResult, cchResult, pcchResult);
    }

    if (pwzRelativeUrl[0] == 0) {
        return um_canonicalize_w(pwzBaseUrl, pszResult, cchResult, pcchResult);
    }

    slen = um_split_scheme_w(pwzBaseUrl, &base_scheme);
    if (slen == 0 || pwzBaseUrl[slen] != ':' || pwzBaseUrl[slen + 1] != '/' || pwzBaseUrl[slen + 2] != '/') {
        return um_canonicalize_w(pwzRelativeUrl, pszResult, cchResult, pcchResult);
    }

    /* Protocol-relative: //host/path */
    if (pwzRelativeUrl[0] == '/' && pwzRelativeUrl[1] == '/') {
        o = 0;
        for (i = 0; i <= slen && o + 1u < MAX_URL_LEN; i++) combined[o++] = pwzBaseUrl[i];
        for (i = 0; pwzRelativeUrl[i] && o + 1u < MAX_URL_LEN; i++) combined[o++] = pwzRelativeUrl[i];
        combined[o] = 0;
        return um_canonicalize_w(combined, pszResult, cchResult, pcchResult);
    }

    /* Find end of authority */
    auth_end = slen + 3;
    while (pwzBaseUrl[auth_end] && pwzBaseUrl[auth_end] != '/' &&
           pwzBaseUrl[auth_end] != '?' && pwzBaseUrl[auth_end] != '#') {
        auth_end++;
    }

    o = 0;
    if (pwzRelativeUrl[0] == '/') {
        for (i = 0; i < auth_end && o + 1u < MAX_URL_LEN; i++) combined[o++] = pwzBaseUrl[i];
    } else if (pwzRelativeUrl[0] == '?') {
        for (i = 0; pwzBaseUrl[i] && pwzBaseUrl[i] != '?' && pwzBaseUrl[i] != '#' && o + 1u < MAX_URL_LEN; i++) {
            combined[o++] = pwzBaseUrl[i];
        }
    } else if (pwzRelativeUrl[0] == '#') {
        for (i = 0; pwzBaseUrl[i] && pwzBaseUrl[i] != '#' && o + 1u < MAX_URL_LEN; i++) {
            combined[o++] = pwzBaseUrl[i];
        }
    } else {
        blen = auth_end;
        last_slash = auth_end;
        while (pwzBaseUrl[blen] && pwzBaseUrl[blen] != '?' && pwzBaseUrl[blen] != '#') {
            if (pwzBaseUrl[blen] == '/') last_slash = blen + 1;
            blen++;
        }
        for (i = 0; i < last_slash && o + 1u < MAX_URL_LEN; i++) combined[o++] = pwzBaseUrl[i];
        if (last_slash == auth_end && o + 1u < MAX_URL_LEN) combined[o++] = '/';
    }

    for (i = 0; pwzRelativeUrl[i] && o + 1u < MAX_URL_LEN; i++) combined[o++] = pwzRelativeUrl[i];
    combined[o] = 0;

    return um_canonicalize_w(combined, pszResult, cchResult, pcchResult);
}

WASM_EXPORT HRESULT CoInternetCompareUrl(LPCWSTR pwzUrl1, LPCWSTR pwzUrl2, DWORD dwFlags) {
    WCHAR c1[MAX_URL_LEN], c2[MAX_URL_LEN];
    DWORD l1 = MAX_URL_LEN, l2 = MAX_URL_LEN;
    if (!pwzUrl1 || !pwzUrl2) return E_INVALIDARG;
    if (um_canonicalize_w(pwzUrl1, c1, MAX_URL_LEN, &l1) != S_OK) return S_FALSE;
    if (um_canonicalize_w(pwzUrl2, c2, MAX_URL_LEN, &l2) != S_OK) return S_FALSE;
    if (dwFlags & CF_INGNORE_SLASH) {
        if (l1 > 0 && c1[l1 - 1] == '/') c1[--l1] = 0;
        if (l2 > 0 && c2[l2 - 1] == '/') c2[--l2] = 0;
    }
    return (um_wcscmp(c1, c2) == 0) ? S_OK : S_FALSE;
}

WASM_EXPORT HRESULT CoInternetGetSecurityUrl(
    LPCWSTR  pwszUrl,
    LPWSTR  *ppwszSecUrl,
    DWORD    psuAction,
    DWORD    dwReserved
) {
    /* Standalone wasm variant: caller passes a WCHAR buffer pointer via ppwszSecUrl
     * or uses CoInternetParseUrl(PARSE_SECURITY_DOMAIN) directly. Here we write
     * into a dedicated static security URL slot and store its pointer. */
    static WCHAR s_sec_url[MAX_URL_LEN];
    DWORD len = MAX_URL_LEN;
    HRESULT hr;
    (void)dwReserved;
    if (!pwszUrl || !ppwszSecUrl) return E_INVALIDARG;
    if (psuAction != PSU_DEFAULT && psuAction != PSU_SECURITY_URL_ONLY) return E_NOTIMPL;
    hr = CoInternetParseUrl(
        pwszUrl,
        (psuAction == PSU_DEFAULT) ? PARSE_SECURITY_DOMAIN : PARSE_SECURITY_URL,
        0,
        s_sec_url,
        MAX_URL_LEN,
        &len,
        0
    );
    if (hr == S_OK) {
        *ppwszSecUrl = s_sec_url;
    } else {
        *ppwszSecUrl = NULL;
    }
    return hr;
}

WASM_EXPORT HRESULT CoInternetQueryInfo(
    LPCWSTR pwzUrl,
    DWORD   dwOptions,
    BYTE   *pvBuffer,
    DWORD   cbBuffer,
    DWORD  *pcbBuffer,
    DWORD   dwReserved
) {
    int32_t scheme = URL_SCHEME_INVALID;
    const UM_SCHEME_INFO *info;
    DWORD val = 0;
    (void)dwReserved;

    if (!pwzUrl || !pcbBuffer) return E_INVALIDARG;
    um_split_scheme_w(pwzUrl, &scheme);
    info = um_find_scheme_by_id(scheme);
    if (!info) return INET_E_UNKNOWN_PROTOCOL;

    switch (dwOptions) {
        case QUERY_CAN_NAVIGATE: val = info->can_navigate; break;
        case QUERY_USES_NETWORK: val = info->network; break;
        case QUERY_USES_CACHE:   val = info->uses_cache; break;
        case QUERY_IS_SECURE:    val = info->secure; break;
        case QUERY_IS_SAFE:      val = info->safe; break;
        case QUERY_IS_CACHED:
        case QUERY_IS_INSTALLEDENTRY:
        case QUERY_IS_CACHED_OR_MAPPED:
            val = info->safe ? 1u : 0u;
            break;
        default:
            return INET_E_DEFAULT_ACTION;
    }

    *pcbBuffer = sizeof(DWORD);
    if (!pvBuffer || cbBuffer < sizeof(DWORD)) return S_FALSE;
    *(DWORD *)pvBuffer = val;
    return S_OK;
}

/* ---- Security ID comparison (inetcore/urlmon/iapp/cnet.cxx) ---- */

static BOOL um_is_known_2nd_substring(const BYTE *pStart, const BYTE *pEnd) {
    static const DWORD s_special_domains[] = {
        0x00636f6du, /* "com" */
        0x00656475u, /* "edu" */
        0x006e6574u, /* "net" */
        0x006f7267u, /* "org" */
        0x00676f76u, /* "gov" */
        0x006d696cu, /* "mil" */
        0x00696e74u  /* "int" */
    };
    int nLen = (int)(pEnd - pStart + 1);
    if (nLen == 2 && um_strnicmp_b(pStart, "CO", 2) == 0) {
        return TRUE;
    }
    if (nLen == 3) {
        DWORD dwExt = ((DWORD)um_lower_b(pStart[0]) << 16) |
                      ((DWORD)um_lower_b(pStart[1]) << 8)  |
                      ((DWORD)um_lower_b(pStart[2]));
        DWORD i;
        for (i = 0; i < (DWORD)(sizeof(s_special_domains) / sizeof(s_special_domains[0])); i++) {
            if (dwExt == s_special_domains[i]) return TRUE;
        }
    }
    return FALSE;
}

static BOOL um_secid_contains_scheme(const BYTE *pb, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        if (pb[i] == (BYTE)':') return TRUE;
    }
    return FALSE;
}

/* Returns S_OK if matching (same-origin), S_FALSE if third-party. */
WASM_EXPORT HRESULT CompareSecurityIds(
    const BYTE *pbSecurityId1,
    DWORD       dwLen1,
    const BYTE *pbSecurityId2,
    DWORD       dwLen2,
    DWORD       dwReserved
) {
    const BYTE *pCurr1, *pCurr2, *pBase1, *pBase2;
    const BYTE *pSub2Start = NULL, *pSub2End = NULL;
    DWORD cbSub1 = 0;
    DWORD colon1 = 0, colon2 = 0;
    DWORD domLen1, domLen2;
    BYTE bLeft = 0, bRight = 0;
    int state = 1; /* seenZone=1, seen1Dot=2, seen2Dots=3, seen3Dots=4, domainSame=5 */
    (void)dwReserved;

    if (!pbSecurityId1 || !pbSecurityId2 || dwLen1 <= sizeof(DWORD) || dwLen2 <= sizeof(DWORD)) {
        return E_INVALIDARG;
    }
    if (!um_secid_contains_scheme(pbSecurityId1, dwLen1) ||
        !um_secid_contains_scheme(pbSecurityId2, dwLen2)) {
        return E_INVALIDARG;
    }

    while (colon1 < dwLen1 && pbSecurityId1[colon1] != ':') colon1++;
    while (colon2 < dwLen2 && pbSecurityId2[colon2] != ':') colon2++;
    domLen1 = dwLen1 - colon1;
    domLen2 = dwLen2 - colon2;

    if (domLen1 < domLen2) {
        pCurr1 = pbSecurityId1 + dwLen1 - 1 - sizeof(DWORD);
        pBase1 = pbSecurityId1;
        pCurr2 = pbSecurityId2 + dwLen2 - 1 - sizeof(DWORD);
        pBase2 = pbSecurityId2;
    } else {
        pCurr2 = pbSecurityId1 + dwLen1 - 1 - sizeof(DWORD);
        pBase2 = pbSecurityId1;
        pCurr1 = pbSecurityId2 + dwLen2 - 1 - sizeof(DWORD);
        pBase1 = pbSecurityId2;
    }

    while (pCurr1 > pBase1 && pCurr2 > pBase2) {
        bLeft = *pCurr1--;
        bRight = *pCurr2--;
        if (bLeft == bRight) {
            if (bLeft == '.' && state < 4) {
                state++;
                if (state == 2) pSub2End = pCurr1;
                else if (state == 3) pSub2Start = pCurr1 + 2;
            } else if (bLeft == ':') {
                state = 5;
                break;
            } else if (state == 1) {
                cbSub1++;
            }
        } else {
            break;
        }
    }

    switch (state) {
        case 1: /* seenZone */
            return S_FALSE;
        case 2: /* seen1Dot */
            if (bLeft != ':' || bRight != '.' ||
                (cbSub1 == 2 && pSub2End != NULL &&
                 um_is_known_2nd_substring(pCurr1 + 2, pSub2End))) {
                return S_FALSE;
            }
            break;
        case 3: /* seen2Dots */
            if (cbSub1 == 2 && pSub2Start != NULL && pSub2End != NULL &&
                um_is_known_2nd_substring(pSub2Start, pSub2End) &&
                (bLeft != ':' || bRight != '.')) {
                return S_FALSE;
            }
            break;
        case 4: /* seen3Dots */
        case 5: /* domainSame */
        default:
            break;
    }
    return S_OK;
}

/* ---- MIME sniffing (inetcore/urlmon/trans/datasnif.cxx) ---- */

typedef struct {
    int   cbSample;
    int   cbText;
    int   cbNL;
    int   cbCR;
    int   cbFF;
    int   cbCtrl;
    int   cbHigh;
    const BYTE *pBuf;
    BOOL  fBinary;
    BOOL  fFoundHTML;
    BOOL  fFoundXBitMap;
    BOOL  fFoundMacBinhex;
    BOOL  fFoundCDF;
    BOOL  fFoundTextScriptlet;
    BOOL  fFoundXML;
    const char *szMimeType;
} UM_ANALYZER;

static BOOL um_match_dword_at(const UM_ANALYZER *a, DWORD magic, int offset) {
    DWORD dw;
    if (offset < 0 || a->cbSample < offset + 4) return FALSE;
    dw = ((DWORD)a->pBuf[offset] << 24) |
         ((DWORD)a->pBuf[offset + 1] << 16) |
         ((DWORD)a->pBuf[offset + 2] << 8) |
         ((DWORD)a->pBuf[offset + 3]);
    return dw == magic;
}

static BOOL um_is_bmp(const UM_ANALYZER *a) {
    if (a->cbSample < 14) return FALSE;
    if (a->pBuf[0] != 'B' || a->pBuf[1] != 'M') return FALSE;
    /* bfReserved1 and bfReserved2 (bytes 6..9) must be 0 */
    if (a->pBuf[6] != 0 || a->pBuf[7] != 0 || a->pBuf[8] != 0 || a->pBuf[9] != 0) {
        return FALSE;
    }
    return TRUE;
}

static void um_sample_data(UM_ANALYZER *a) {
    BOOL fXbm1 = FALSE, fXbm2 = FALSE;
    int nHTMLConfidence = 0;
    int i;

    a->cbNL = a->cbCR = a->cbFF = a->cbText = a->cbCtrl = a->cbHigh = 0;

    for (i = 0; i < a->cbSample; i++) {
        BYTE b = a->pBuf[i];
        int rem = a->cbSample - i;
        BOOL fAscii = FALSE;

        if (b == '\n')      a->cbNL++;
        else if (b == '\r') a->cbCR++;
        else if (b == '\f') a->cbFF++;
        else if (b == '\t') a->cbText++;
        else if (b < 32)    a->cbCtrl++;
        else if (b < 128)   { a->cbText++; fAscii = TRUE; }
        else                a->cbHigh++;

        if (!fAscii) continue;

        if (b == '<' && rem >= 3) {
            const BYTE *q = a->pBuf + i + 1;
            int qrem = rem - 1;
            if (qrem >= 5 && um_strnicmp_b(q, "?XML", 4) == 0 &&
                (q[4] == ':' || q[4] == ' ' || q[4] == '\t')) {
                a->fFoundXML = TRUE;
            }
            if (qrem >= 9 && um_strnicmp_b(q, "SCRIPTLET", 9) == 0) {
                a->fFoundTextScriptlet = TRUE;
                break;
            }
            if ((qrem >= 4 && um_strnicmp_b(q, "HTML", 4) == 0) ||
                (qrem >= 4 && um_strnicmp_b(q, "HEAD", 4) == 0) ||
                (qrem >= 5 && um_strnicmp_b(q, "TITLE", 5) == 0) ||
                (qrem >= 4 && um_strnicmp_b(q, "BODY", 4) == 0) ||
                (qrem >= 6 && um_strnicmp_b(q, "SCRIPT", 6) == 0) ||
                (qrem >= 6 && um_strnicmp_b(q, "A HREF", 6) == 0) ||
                (qrem >= 3 && um_strnicmp_b(q, "PRE", 3) == 0) ||
                (qrem >= 3 && um_strnicmp_b(q, "IMG", 3) == 0) ||
                (qrem >= 9 && um_strnicmp_b(q, "PLAINTEXT", 9) == 0) ||
                (qrem >= 5 && um_strnicmp_b(q, "TABLE", 5) == 0)) {
                a->fFoundHTML = TRUE;
                break;
            }
            if ((qrem >= 2 && um_strnicmp_b(q, "HR", 2) == 0) ||
                (qrem >= 2 && um_strnicmp_b(q, "/A", 2) == 0) ||
                (qrem >= 2 && um_strnicmp_b(q, "/B", 2) == 0) ||
                (qrem >= 2 && um_strnicmp_b(q, "/P", 2) == 0) ||
                (qrem >= 3 && um_strnicmp_b(q, "!--", 3) == 0) ||
                (qrem >= 1 && (um_lower_b(q[0]) == 'a' || um_lower_b(q[0]) == 'b' || um_lower_b(q[0]) == 'p'))) {
                nHTMLConfidence += 50;
                if (nHTMLConfidence >= 100 && a->cbText >= (a->cbSample * 2) / 3) {
                    a->fFoundHTML = TRUE;
                    break;
                }
            }
            if (qrem >= 7 && um_strnicmp_b(q, "CHANNEL", 7) == 0) {
                a->fFoundCDF = TRUE;
                break;
            }
        } else if (b == '-' && rem >= 3 && um_strncmp_b(a->pBuf + i, "-->", 3) == 0) {
            nHTMLConfidence += 50;
            if (nHTMLConfidence >= 100 && a->cbText >= (a->cbSample * 2) / 3) {
                a->fFoundHTML = TRUE;
                break;
            }
        } else if (b == '#' && rem >= 7 && um_strncmp_b(a->pBuf + i + 1, "define", 6) == 0) {
            fXbm1 = TRUE;
        } else if (b == '_' && fXbm2 && rem >= 5 && um_strncmp_b(a->pBuf + i + 1, "bits", 4) == 0) {
            a->fFoundXBitMap = TRUE;
            break;
        } else if (b == '_' && fXbm1 && rem >= 6 && um_strncmp_b(a->pBuf + i + 1, "width", 5) == 0) {
            fXbm2 = TRUE;
        } else if (b == 'c' && rem >= 20 && um_strncmp_b(a->pBuf + i + 1, "onverted with BinHex", 19) == 0) {
            a->fFoundMacBinhex = TRUE;
            break;
        }
    }
}

static BOOL um_check_text_headers(UM_ANALYZER *a) {
    if (a->cbSample >= 4 && um_strncmp_b(a->pBuf, "%PDF", 4) == 0) {
        a->szMimeType = "application/pdf";
    } else if (a->cbSample >= 2 && um_strncmp_b(a->pBuf, "%!", 2) == 0) {
        a->szMimeType = "application/postscript";
    } else if (a->cbSample >= 5 && um_strncmp_b(a->pBuf, "{\\rtf", 5) == 0) {
        a->szMimeType = "text/richtext";
    } else if (a->cbSample >= 5 && um_strncmp_b(a->pBuf, "begin", 5) == 0) {
        a->szMimeType = "application/base64";
    } else {
        return FALSE;
    }
    return TRUE;
}

static BOOL um_check_binary_headers(UM_ANALYZER *a) {
    if (a->cbSample >= 5 &&
        (um_strnicmp_b(a->pBuf, "GIF87", 5) == 0 || um_strnicmp_b(a->pBuf, "GIF89", 5) == 0)) {
        a->szMimeType = "image/gif";
    } else if (a->cbSample >= 2 && a->pBuf[0] == JPEG_MAGIC_1 && a->pBuf[1] == JPEG_MAGIC_2) {
        a->szMimeType = "image/pjpeg";
    } else if (um_is_bmp(a)) {
        a->szMimeType = "image/bmp";
    } else if (um_match_dword_at(a, RIFF_MAGIC, 0) && um_match_dword_at(a, WAV_MAGIC, 8)) {
        a->szMimeType = "audio/wav";
    } else if (um_match_dword_at(a, AU_DEC_MAGIC, 0) ||
               um_match_dword_at(a, AU_SUN_MAGIC, 0) ||
               um_match_dword_at(a, AU_DEC_INV_MAGIC, 0) ||
               um_match_dword_at(a, AU_SUN_INV_MAGIC, 0)) {
        a->szMimeType = "audio/basic";
    } else if (a->cbSample >= 3 && a->pBuf[0] == 'M' && a->pBuf[1] == 'M' && a->pBuf[2] == 0) {
        a->szMimeType = "image/tiff";
    } else if (a->cbSample >= 2 && a->pBuf[0] == 'M' && a->pBuf[1] == 'Z') {
        a->szMimeType = "application/x-msdownload";
    } else if (a->cbSample >= 8 &&
               um_strncmp_b(a->pBuf, "\211PNG\r\n\032\n", 8) == 0) {
        a->szMimeType = "image/x-png";
    } else if (a->cbSample >= 5 && a->pBuf[0] == 'J' && a->pBuf[1] == 'G' &&
               a->pBuf[2] >= 3 && a->pBuf[2] <= 31 && a->pBuf[4] == 0) {
        a->szMimeType = "image/x-jg";
    } else if (um_match_dword_at(a, AIFF_INV_MAGIC, 0) ||
               (um_match_dword_at(a, AIFF_MAGIC, 0) &&
                (um_match_dword_at(a, AIFF_MAGIC_1, 8) || um_match_dword_at(a, AIFF_MAGIC_2, 8)))) {
        a->szMimeType = "audio/x-aiff";
    } else if (um_match_dword_at(a, RIFF_MAGIC, 0) && um_match_dword_at(a, AVI_MAGIC, 8)) {
        a->szMimeType = "video/avi";
    } else if (um_match_dword_at(a, MPEG_MAGIC, 0) || um_match_dword_at(a, MPEG_MAGIC_2, 0)) {
        a->szMimeType = "video/mpeg";
    } else if (um_match_dword_at(a, EMF_MAGIC_1, 0) && um_match_dword_at(a, EMF_MAGIC_2, 40)) {
        a->szMimeType = "image/x-emf";
    } else if (um_match_dword_at(a, WMF_MAGIC, 0)) {
        a->szMimeType = "image/x-wmf";
    } else if (um_match_dword_at(a, JAVA_MAGIC, 0)) {
        a->szMimeType = "application/java";
    } else if (a->cbSample >= 2 && a->pBuf[0] == 'P' && a->pBuf[1] == 'K') {
        a->szMimeType = "application/x-zip-compressed";
    } else if (a->cbSample >= 2 && a->pBuf[0] == 0x1Fu && a->pBuf[1] == 0x9Du) {
        a->szMimeType = "application/x-compressed";
    } else if (a->cbSample >= 2 && a->pBuf[0] == 0x1Fu && a->pBuf[1] == 0x8Bu) {
        a->szMimeType = "application/x-gzip-compressed";
    } else if (a->cbSample >= 4 && um_strncmp_b(a->pBuf, "MThd", 4) == 0) {
        a->szMimeType = "audio/mid";
    } else if (a->cbSample >= 4 && um_strncmp_b(a->pBuf, "%PDF", 4) == 0) {
        a->szMimeType = "application/pdf";
    } else {
        return FALSE;
    }
    return TRUE;
}

typedef struct {
    const char *ext;
    const char *mime;
} UM_EXT_MIME;

static const UM_EXT_MIME g_ext_mimes[] = {
    { ".htm",  "text/html" },
    { ".html", "text/html" },
    { ".hta",  "application/hta" },
    { ".htc",  "text/x-component" },
    { ".xml",  "text/xml" },
    { ".txt",  "text/plain" },
    { ".css",  "text/css" },
    { ".js",   "application/x-javascript" },
    { ".gif",  "image/gif" },
    { ".jpg",  "image/pjpeg" },
    { ".jpeg", "image/pjpeg" },
    { ".png",  "image/x-png" },
    { ".bmp",  "image/bmp" },
    { ".tif",  "image/tiff" },
    { ".tiff", "image/tiff" },
    { ".wav",  "audio/wav" },
    { ".au",   "audio/basic" },
    { ".aif",  "audio/x-aiff" },
    { ".mid",  "audio/mid" },
    { ".avi",  "video/avi" },
    { ".mpg",  "video/mpeg" },
    { ".mpeg", "video/mpeg" },
    { ".pdf",  "application/pdf" },
    { ".ps",   "application/postscript" },
    { ".rtf",  "text/richtext" },
    { ".zip",  "application/x-zip-compressed" },
    { ".gz",   "application/x-gzip-compressed" },
    { ".exe",  "application/x-msdownload" },
    { ".dll",  "application/x-msdownload" },
    { ".cab",  "application/vnd.ms-cab-compressed" },
    { ".class","application/java" },
};

static const char *um_mime_from_ext_w(LPCWSTR pwzUrl) {
    DWORD len, i;
    int dot = -1;
    WCHAR ext[16];
    DWORD elen = 0;

    if (!pwzUrl) return NULL;
    len = um_wcslen(pwzUrl);
    for (i = 0; i < len; i++) {
        if (pwzUrl[i] == '?' || pwzUrl[i] == '#') {
            len = i;
            break;
        }
    }
    for (i = len; i > 0; i--) {
        WCHAR c = pwzUrl[i - 1];
        if (c == '.') { dot = (int)(i - 1); break; }
        if (c == '/' || c == '\\') break;
    }
    if (dot < 0) return NULL;
    for (i = (DWORD)dot; i < len && elen + 1u < 16u; i++) {
        ext[elen++] = um_lower_w(pwzUrl[i]);
    }
    ext[elen] = 0;
    for (i = 0; i < (DWORD)(sizeof(g_ext_mimes) / sizeof(g_ext_mimes[0])); i++) {
        if (um_wcsicmp_a(ext, g_ext_mimes[i].ext) == 0) {
            return g_ext_mimes[i].mime;
        }
    }
    return NULL;
}

static WCHAR g_mime_out[SZMIMESIZE_MAX];

/* Standalone FindMimeFromData: writes result WCHAR string into g_mime_out
 * and stores its address in *ppwzMimeOut. */
WASM_EXPORT HRESULT FindMimeFromData(
    DWORD       pBC,
    LPCWSTR     pwzUrl,
    const BYTE *pBuffer,
    DWORD       cbSize,
    LPCWSTR     pwzMimeProposed,
    DWORD       dwMimeFlags,
    LPCWSTR    *ppwzMimeOut,
    DWORD       dwReserved
) {
    UM_ANALYZER a;
    const char *ext_mime = NULL;
    (void)pBC;
    (void)dwReserved;

    if (!ppwzMimeOut) return E_INVALIDARG;
    *ppwzMimeOut = NULL;

    if (!pBuffer && !pwzUrl && !pwzMimeProposed) return E_INVALIDARG;

    um_zero((BYTE *)&a, (DWORD)sizeof(a));
    a.pBuf = pBuffer;
    a.cbSample = (cbSize > (DWORD)SAMPLE_SIZE) ? SAMPLE_SIZE : (int)cbSize;

    /* .hta / .htc extension override from datasnif.cxx */
    if (pwzUrl) {
        ext_mime = um_mime_from_ext_w(pwzUrl);
        if (ext_mime && (um_stricmp_a(ext_mime, "application/hta") == 0 ||
                         um_stricmp_a(ext_mime, "text/x-component") == 0)) {
            um_copy_a_to_w(g_mime_out, ext_mime, SZMIMESIZE_MAX);
            *ppwzMimeOut = g_mime_out;
            return S_OK;
        }
    }

    if (!pBuffer || a.cbSample <= 0) {
        if (pwzMimeProposed && pwzMimeProposed[0]) {
            um_copy_w_to_w(g_mime_out, pwzMimeProposed, SZMIMESIZE_MAX);
            *ppwzMimeOut = g_mime_out;
            return S_OK;
        }
        if (ext_mime) {
            um_copy_a_to_w(g_mime_out, ext_mime, SZMIMESIZE_MAX);
            *ppwzMimeOut = g_mime_out;
            return S_OK;
        }
        return E_FAIL;
    }

    /* Fast path for proposed common MIME types */
    if (pwzMimeProposed && !(dwMimeFlags & FMFD_IGNOREMIMETEXTPLAIN)) {
        if (um_wcsicmp_a(pwzMimeProposed, "image/gif") == 0 && a.cbSample >= 5 &&
            (um_strnicmp_b(a.pBuf, "GIF87", 5) == 0 || um_strnicmp_b(a.pBuf, "GIF89", 5) == 0)) {
            um_copy_a_to_w(g_mime_out, "image/gif", SZMIMESIZE_MAX);
            *ppwzMimeOut = g_mime_out;
            return S_OK;
        }
        if ((um_wcsicmp_a(pwzMimeProposed, "image/jpeg") == 0 ||
             um_wcsicmp_a(pwzMimeProposed, "image/pjpeg") == 0) &&
            a.cbSample >= 2 && a.pBuf[0] == JPEG_MAGIC_1 && a.pBuf[1] == JPEG_MAGIC_2) {
            um_copy_a_to_w(g_mime_out, "image/pjpeg", SZMIMESIZE_MAX);
            *ppwzMimeOut = g_mime_out;
            return S_OK;
        }
    }

    um_sample_data(&a);

    if (a.fFoundCDF)                a.szMimeType = "application/x-cdf";
    else if (a.fFoundXML)           a.szMimeType = "text/xml";
    else if (a.fFoundHTML)          a.szMimeType = "text/html";
    else if (a.fFoundXBitMap)       a.szMimeType = "image/x-xbitmap";
    else if (a.fFoundMacBinhex)     a.szMimeType = "application/macbinhex40";
    else if (a.fFoundTextScriptlet) a.szMimeType = "text/scriptlet";
    else {
        if (!a.cbCtrl || a.cbText + a.cbFF >= 16 * (a.cbCtrl + a.cbHigh)) {
            a.fBinary = FALSE;
            if (!um_check_text_headers(&a) && !um_check_binary_headers(&a)) {
                a.szMimeType = ext_mime ? ext_mime : "text/plain";
            }
        } else {
            a.fBinary = TRUE;
            if (!um_check_binary_headers(&a) && !um_check_text_headers(&a)) {
                a.szMimeType = ext_mime ? ext_mime : "application/octet-stream";
            }
        }
    }

    um_copy_a_to_w(g_mime_out, a.szMimeType, SZMIMESIZE_MAX);
    *ppwzMimeOut = g_mime_out;
    return S_OK;
}

/* ---- IP rule parser (inetcore/urlmon/zones/secmgr.cxx) ---- */

static BOOL um_scan_byte(const WCHAR **ppsz, BYTE *bOut) {
    const WCHAR *psz = *ppsz;
    DWORD dw;
    if (*psz < '0' || *psz > '9') return FALSE;
    dw = (DWORD)(*psz++ - '0');
    if (*psz >= '0' && *psz <= '9') {
        dw = 10u * dw + (DWORD)(*psz++ - '0');
        if (*psz >= '0' && *psz <= '9') {
            dw = 10u * dw + (DWORD)(*psz++ - '0');
            if (dw > 255u) return FALSE;
        }
    }
    *bOut = (BYTE)dw;
    *ppsz = psz;
    return TRUE;
}

static BOOL um_scan_range(const WCHAR **ppsz, BYTE *pbLow, BYTE *pbHigh) {
    const WCHAR *psz = *ppsz;
    if (*psz == '*') {
        *pbLow = 0;
        *pbHigh = 255;
        *ppsz = psz + 1;
        return TRUE;
    }
    if (!um_scan_byte(&psz, pbLow)) return FALSE;
    while (*psz == ' ') psz++;
    if (*psz != '-') {
        *pbHigh = *pbLow;
        *ppsz = psz;
        return TRUE;
    }
    psz++;
    while (*psz == ' ') psz++;
    if (!um_scan_byte(&psz, pbHigh)) return FALSE;
    *ppsz = psz;
    return TRUE;
}

WASM_EXPORT BOOL UrlMonReadIPRule(LPCWSTR psz, BYTE *pbLow4, BYTE *pbHigh4) {
    const WCHAR *p = psz;
    if (!psz || !pbLow4 || !pbHigh4) return FALSE;
    return (um_scan_range(&p, &pbLow4[0], &pbHigh4[0]) && *p++ == '.' &&
            um_scan_range(&p, &pbLow4[1], &pbHigh4[1]) && *p++ == '.' &&
            um_scan_range(&p, &pbLow4[2], &pbHigh4[2]) && *p++ == '.' &&
            um_scan_range(&p, &pbLow4[3], &pbHigh4[3]) && *p == 0);
}

WASM_EXPORT DWORD UrlMonInetAddr(LPCWSTR cp) {
    DWORD val, base, n;
    WCHAR c;
    DWORD parts[4];
    int nparts = 0;
    const DWORD INADDR_NONE = 0xFFFFFFFFu;
    if (!cp || !*cp) return INADDR_NONE;

    for (;;) {
        val = 0;
        base = 10u;
        if (*cp == '0') {
            base = 8u;
            cp++;
            if (*cp == 'x' || *cp == 'X') {
                base = 16u;
                cp++;
            }
        }
        while ((c = *cp) != 0) {
            if (c >= '0' && c <= '9') {
                val = val * base + (DWORD)(c - '0');
                cp++;
                continue;
            }
            if (base == 16u && um_isxdigit_w(c)) {
                val = (val << 4) + (DWORD)um_hexval_w(c);
                cp++;
                continue;
            }
            break;
        }
        if (*cp == '.') {
            if (nparts >= 3) return INADDR_NONE;
            parts[nparts++] = val;
            cp++;
            continue;
        }
        if (*cp && !um_isspace_w(*cp)) return INADDR_NONE;
        parts[nparts++] = val;
        break;
    }

    n = (DWORD)nparts;
    switch (n) {
        case 1:
            val = parts[0];
            break;
        case 2:
            if (parts[0] > 0xFFu || parts[1] > 0xFFFFFFu) return INADDR_NONE;
            val = (parts[0] << 24) | parts[1];
            break;
        case 3:
            if (parts[0] > 0xFFu || parts[1] > 0xFFu || parts[2] > 0xFFFFu) return INADDR_NONE;
            val = (parts[0] << 24) | (parts[1] << 16) | parts[2];
            break;
        case 4:
            if (parts[0] > 0xFFu || parts[1] > 0xFFu || parts[2] > 0xFFu || parts[3] > 0xFFu) {
                return INADDR_NONE;
            }
            val = (parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3];
            break;
        default:
            return INADDR_NONE;
    }
    /* Return network byte order (big-endian bytes in little-endian wasm u32) */
    return ((val & 0x000000FFu) << 24) |
           ((val & 0x0000FF00u) << 8)  |
           ((val & 0x00FF0000u) >> 8)  |
           ((val & 0xFF000000u) >> 24);
}

/* ---- Zone Manager & Security Manager static pools ---- */

#define UM_MAX_ZONES        5u
#define UM_MAX_POLICIES     40u
#define UM_MAX_ZONE_RULES   64u
#define UM_RULE_PATTERN_MAX 128u

typedef struct {
    DWORD dwAction;
    DWORD dwPolicy;
} UM_POLICY_ENTRY;

typedef struct {
    DWORD dwZone;
    DWORD dwTemplateMin;
    DWORD dwTemplateRecommended;
    DWORD dwTemplateCurrent;
    DWORD dwFlags;
    char  szDisplayName[48];
    UM_POLICY_ENTRY policies[UM_MAX_POLICIES];
    DWORD nPolicies;
} UM_ZONE_ENTRY;

typedef struct {
    BYTE  used;
    BYTE  is_ip_range;
    BYTE  ip_low[4];
    BYTE  ip_high[4];
    DWORD dwZone;
    WCHAR pattern[UM_RULE_PATTERN_MAX];
} UM_ZONE_RULE;

static UM_ZONE_ENTRY g_zones[UM_MAX_ZONES];
static UM_ZONE_RULE  g_zone_rules[UM_MAX_ZONE_RULES];
static BOOL          g_zones_inited = FALSE;

static void um_zone_set_default_policy(UM_ZONE_ENTRY *z, DWORD action, DWORD policy) {
    DWORD i;
    for (i = 0; i < z->nPolicies; i++) {
        if (z->policies[i].dwAction == action) {
            z->policies[i].dwPolicy = policy;
            return;
        }
    }
    if (z->nPolicies < UM_MAX_POLICIES) {
        z->policies[z->nPolicies].dwAction = action;
        z->policies[z->nPolicies].dwPolicy = policy;
        z->nPolicies++;
    }
}

static void um_populate_zone_template(UM_ZONE_ENTRY *z, DWORD tmpl) {
    DWORD allow_signed, allow_unsigned, activex, script, paste, xdomain, forms, cookies, creds, java;
    z->nPolicies = 0;
    z->dwTemplateCurrent = tmpl;

    if (tmpl <= URLTEMPLATE_LOW) {
        allow_signed = URLPOLICY_ALLOW;
        allow_unsigned = URLPOLICY_QUERY;
        activex = URLPOLICY_ALLOW;
        script = URLPOLICY_ALLOW;
        paste = URLPOLICY_ALLOW;
        xdomain = URLPOLICY_ALLOW;
        forms = URLPOLICY_ALLOW;
        cookies = URLPOLICY_ALLOW;
        creds = URLPOLICY_CREDENTIALS_SILENT_LOGON_OK;
        java = URLPOLICY_JAVA_LOW;
    } else if (tmpl <= URLTEMPLATE_MEDLOW) {
        allow_signed = URLPOLICY_ALLOW;
        allow_unsigned = URLPOLICY_DISALLOW;
        activex = URLPOLICY_ALLOW;
        script = URLPOLICY_ALLOW;
        paste = URLPOLICY_ALLOW;
        xdomain = URLPOLICY_QUERY;
        forms = URLPOLICY_ALLOW;
        cookies = URLPOLICY_ALLOW;
        creds = URLPOLICY_CREDENTIALS_SILENT_LOGON_OK;
        java = URLPOLICY_JAVA_MEDIUM;
    } else if (tmpl <= URLTEMPLATE_MEDIUM) {
        allow_signed = URLPOLICY_QUERY;
        allow_unsigned = URLPOLICY_DISALLOW;
        activex = URLPOLICY_ALLOW;
        script = URLPOLICY_ALLOW;
        paste = URLPOLICY_ALLOW;
        xdomain = URLPOLICY_DISALLOW;
        forms = URLPOLICY_QUERY;
        cookies = URLPOLICY_ALLOW;
        creds = URLPOLICY_CREDENTIALS_CONDITIONAL_PROMPT;
        java = URLPOLICY_JAVA_HIGH;
    } else {
        allow_signed = URLPOLICY_DISALLOW;
        allow_unsigned = URLPOLICY_DISALLOW;
        activex = URLPOLICY_DISALLOW;
        script = URLPOLICY_DISALLOW;
        paste = URLPOLICY_DISALLOW;
        xdomain = URLPOLICY_DISALLOW;
        forms = URLPOLICY_QUERY;
        cookies = URLPOLICY_DISALLOW;
        creds = URLPOLICY_CREDENTIALS_ANONYMOUS_ONLY;
        java = URLPOLICY_JAVA_PROHIBIT;
    }

    um_zone_set_default_policy(z, URLACTION_DOWNLOAD_SIGNED_ACTIVEX,   allow_signed);
    um_zone_set_default_policy(z, URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX, allow_unsigned);
    um_zone_set_default_policy(z, URLACTION_ACTIVEX_RUN,               activex);
    um_zone_set_default_policy(z, URLACTION_ACTIVEX_OVERRIDE_OBJECT_SAFETY,
                               (tmpl <= URLTEMPLATE_LOW) ? URLPOLICY_ALLOW : URLPOLICY_DISALLOW);
    um_zone_set_default_policy(z, URLACTION_ACTIVEX_CONFIRM_NOOBJECTSAFETY,
                               (tmpl >= URLTEMPLATE_HIGH) ? URLPOLICY_DISALLOW : URLPOLICY_QUERY);
    um_zone_set_default_policy(z, URLACTION_ACTIVEX_TREATASUNTRUSTED,
                               (tmpl >= URLTEMPLATE_HIGH) ? URLPOLICY_DISALLOW : URLPOLICY_ALLOW);
    um_zone_set_default_policy(z, URLACTION_SCRIPT_RUN,                script);
    um_zone_set_default_policy(z, URLACTION_SCRIPT_SAFE_ACTIVEX,       activex);
    um_zone_set_default_policy(z, URLACTION_CROSS_DOMAIN_DATA,         xdomain);
    um_zone_set_default_policy(z, URLACTION_SCRIPT_PASTE,              paste);
    um_zone_set_default_policy(z, URLACTION_HTML_SUBMIT_FORMS,         forms);
    um_zone_set_default_policy(z, URLACTION_HTML_FONT_DOWNLOAD,
                               (tmpl >= URLTEMPLATE_HIGH) ? URLPOLICY_QUERY : URLPOLICY_ALLOW);
    um_zone_set_default_policy(z, URLACTION_HTML_JAVA_RUN,             java);
    um_zone_set_default_policy(z, URLACTION_HTML_USERDATA_SAVE,
                               (tmpl >= URLTEMPLATE_HIGH) ? URLPOLICY_DISALLOW : URLPOLICY_ALLOW);
    um_zone_set_default_policy(z, URLACTION_HTML_SUBFRAME_NAVIGATE,    script);
    um_zone_set_default_policy(z, URLACTION_HTML_META_REFRESH,
                               (tmpl >= URLTEMPLATE_HIGH) ? URLPOLICY_DISALLOW : URLPOLICY_ALLOW);
    um_zone_set_default_policy(z, URLACTION_HTML_MIXED_CONTENT,        URLPOLICY_QUERY);
    um_zone_set_default_policy(z, URLACTION_SHELL_FILE_DOWNLOAD,
                               (tmpl >= URLTEMPLATE_HIGH) ? URLPOLICY_DISALLOW : URLPOLICY_ALLOW);
    um_zone_set_default_policy(z, URLACTION_SHELL_SHELLEXECUTE,
                               (tmpl <= URLTEMPLATE_LOW) ? URLPOLICY_ALLOW : URLPOLICY_QUERY);
    um_zone_set_default_policy(z, URLACTION_CREDENTIALS_USE,           creds);
    um_zone_set_default_policy(z, URLACTION_COOKIES,                   cookies);
    um_zone_set_default_policy(z, URLACTION_COOKIES_SESSION,           cookies);
    um_zone_set_default_policy(z, URLACTION_COOKIES_THIRD_PARTY,
                               (tmpl >= URLTEMPLATE_MEDIUM) ? URLPOLICY_DISALLOW : URLPOLICY_ALLOW);
    um_zone_set_default_policy(z, URLACTION_COOKIES_ENABLED,           cookies);
    um_zone_set_default_policy(z, URLACTION_JAVA_PERMISSIONS,          java);
}

WASM_EXPORT HRESULT ZonesReInit(void) {
    DWORD i;
    um_zero((BYTE *)g_zones, (DWORD)sizeof(g_zones));
    um_zero((BYTE *)g_zone_rules, (DWORD)sizeof(g_zone_rules));

    g_zones[0].dwZone = URLZONE_LOCAL_MACHINE;
    um_copy_a_to_a(g_zones[0].szDisplayName, "My Computer", sizeof(g_zones[0].szDisplayName));
    g_zones[0].dwTemplateMin = URLTEMPLATE_LOW;
    g_zones[0].dwTemplateRecommended = URLTEMPLATE_LOW;
    g_zones[0].dwFlags = ZAFLAGS_CUSTOM_EDIT | ZAFLAGS_NO_UI;
    um_populate_zone_template(&g_zones[0], URLTEMPLATE_LOW);

    g_zones[1].dwZone = URLZONE_INTRANET;
    um_copy_a_to_a(g_zones[1].szDisplayName, "Local intranet", sizeof(g_zones[1].szDisplayName));
    g_zones[1].dwTemplateMin = URLTEMPLATE_LOW;
    g_zones[1].dwTemplateRecommended = URLTEMPLATE_MEDLOW;
    g_zones[1].dwFlags = ZAFLAGS_CUSTOM_EDIT | ZAFLAGS_ADD_SITES | ZAFLAGS_INCLUDE_INTRANET_SITES |
                         ZAFLAGS_INCLUDE_PROXY_OVERRIDE | ZAFLAGS_UNC_AS_INTRANET;
    um_populate_zone_template(&g_zones[1], URLTEMPLATE_MEDLOW);

    g_zones[2].dwZone = URLZONE_TRUSTED;
    um_copy_a_to_a(g_zones[2].szDisplayName, "Trusted sites", sizeof(g_zones[2].szDisplayName));
    g_zones[2].dwTemplateMin = URLTEMPLATE_LOW;
    g_zones[2].dwTemplateRecommended = URLTEMPLATE_LOW;
    g_zones[2].dwFlags = ZAFLAGS_CUSTOM_EDIT | ZAFLAGS_ADD_SITES | ZAFLAGS_SUPPORTS_VERIFICATION;
    um_populate_zone_template(&g_zones[2], URLTEMPLATE_LOW);

    g_zones[3].dwZone = URLZONE_INTERNET;
    um_copy_a_to_a(g_zones[3].szDisplayName, "Internet", sizeof(g_zones[3].szDisplayName));
    g_zones[3].dwTemplateMin = URLTEMPLATE_MEDIUM;
    g_zones[3].dwTemplateRecommended = URLTEMPLATE_MEDIUM;
    g_zones[3].dwFlags = ZAFLAGS_CUSTOM_EDIT;
    um_populate_zone_template(&g_zones[3], URLTEMPLATE_MEDIUM);

    g_zones[4].dwZone = URLZONE_UNTRUSTED;
    um_copy_a_to_a(g_zones[4].szDisplayName, "Restricted sites", sizeof(g_zones[4].szDisplayName));
    g_zones[4].dwTemplateMin = URLTEMPLATE_HIGH;
    g_zones[4].dwTemplateRecommended = URLTEMPLATE_HIGH;
    g_zones[4].dwFlags = ZAFLAGS_CUSTOM_EDIT | ZAFLAGS_ADD_SITES;
    um_populate_zone_template(&g_zones[4], URLTEMPLATE_HIGH);

    for (i = 0; i < UM_MAX_ZONES; i++) {
        g_zones[i].dwZone = i;
    }
    g_zones_inited = TRUE;
    return S_OK;
}

static void um_ensure_zones(void) {
    if (!g_zones_inited) ZonesReInit();
}

WASM_EXPORT HRESULT UrlZoneGetInfo(
    DWORD  dwZone,
    DWORD *pdwTemplateCurrent,
    DWORD *pdwTemplateRecommended,
    DWORD *pdwFlags
) {
    um_ensure_zones();
    if (dwZone >= UM_MAX_ZONES) return E_INVALIDARG;
    if (pdwTemplateCurrent)     *pdwTemplateCurrent = g_zones[dwZone].dwTemplateCurrent;
    if (pdwTemplateRecommended) *pdwTemplateRecommended = g_zones[dwZone].dwTemplateRecommended;
    if (pdwFlags)               *pdwFlags = g_zones[dwZone].dwFlags;
    return S_OK;
}

WASM_EXPORT HRESULT UrlZoneSetTemplate(DWORD dwZone, DWORD dwTemplate) {
    um_ensure_zones();
    if (dwZone >= UM_MAX_ZONES) return E_INVALIDARG;
    if (dwTemplate != URLTEMPLATE_LOW && dwTemplate != URLTEMPLATE_MEDLOW &&
        dwTemplate != URLTEMPLATE_MEDIUM && dwTemplate != URLTEMPLATE_HIGH) {
        return E_INVALIDARG;
    }
    um_populate_zone_template(&g_zones[dwZone], dwTemplate);
    return S_OK;
}

WASM_EXPORT HRESULT UrlZoneGetActionPolicy(DWORD dwZone, DWORD dwAction, DWORD *pdwPolicy) {
    DWORD i;
    um_ensure_zones();
    if (dwZone >= UM_MAX_ZONES || !pdwPolicy) return E_INVALIDARG;
    for (i = 0; i < g_zones[dwZone].nPolicies; i++) {
        if (g_zones[dwZone].policies[i].dwAction == dwAction) {
            *pdwPolicy = g_zones[dwZone].policies[i].dwPolicy;
            return S_OK;
        }
    }
    *pdwPolicy = URLPOLICY_DISALLOW;
    return E_FAIL;
}

WASM_EXPORT HRESULT UrlZoneSetActionPolicy(DWORD dwZone, DWORD dwAction, DWORD dwPolicy) {
    um_ensure_zones();
    if (dwZone >= UM_MAX_ZONES) return E_INVALIDARG;
    um_zone_set_default_policy(&g_zones[dwZone], dwAction, dwPolicy);
    g_zones[dwZone].dwTemplateCurrent = URLTEMPLATE_CUSTOM;
    return S_OK;
}

WASM_EXPORT HRESULT UrlSecSetZoneMapping(DWORD dwZone, LPCWSTR lpszPattern, DWORD dwFlags) {
    DWORD i;
    int free_idx = -1;
    BYTE ip_low[4], ip_high[4];
    BOOL is_ip;
    um_ensure_zones();
    if (!lpszPattern || !lpszPattern[0]) return E_INVALIDARG;
    if (dwZone >= UM_MAX_ZONES) return E_INVALIDARG;

    if (dwFlags == SZM_DELETE) {
        for (i = 0; i < UM_MAX_ZONE_RULES; i++) {
            if (g_zone_rules[i].used && g_zone_rules[i].dwZone == dwZone &&
                um_wcsicmp(g_zone_rules[i].pattern, lpszPattern) == 0) {
                g_zone_rules[i].used = 0;
                return S_OK;
            }
        }
        return E_FAIL;
    }

    if (dwFlags != SZM_CREATE) return E_INVALIDARG;

    for (i = 0; i < UM_MAX_ZONE_RULES; i++) {
        if (g_zone_rules[i].used && um_wcsicmp(g_zone_rules[i].pattern, lpszPattern) == 0) {
            return E_FAIL;
        }
        if (!g_zone_rules[i].used && free_idx < 0) free_idx = (int)i;
    }
    if (free_idx < 0) return E_OUTOFMEMORY;

    is_ip = UrlMonReadIPRule(lpszPattern, ip_low, ip_high);
    g_zone_rules[free_idx].used = 1;
    g_zone_rules[free_idx].is_ip_range = (BYTE)(is_ip ? 1 : 0);
    g_zone_rules[free_idx].dwZone = dwZone;
    um_copy_w_to_w(g_zone_rules[free_idx].pattern, lpszPattern, UM_RULE_PATTERN_MAX);
    if (is_ip) {
        um_copy(g_zone_rules[free_idx].ip_low, ip_low, 4);
        um_copy(g_zone_rules[free_idx].ip_high, ip_high, 4);
    }
    return S_OK;
}

static BOOL um_host_matches_pattern(const WCHAR *host, const WCHAR *pat) {
    DWORD hlen = um_wcslen(host);
    DWORD plen = um_wcslen(pat);
    if (pat[0] == '*' && pat[1] == '.') {
        const WCHAR *suffix = pat + 1; /* ".example.com" */
        DWORD slen = plen - 1;
        if (um_wcsicmp(host, pat + 2) == 0) return TRUE;
        if (hlen >= slen && um_wcsicmp(host + (hlen - slen), suffix) == 0) return TRUE;
        return FALSE;
    }
    return um_wcsicmp(host, pat) == 0;
}

WASM_EXPORT HRESULT UrlSecMapUrlToZone(LPCWSTR pwszUrl, DWORD *pdwZone, DWORD dwFlags) {
    int32_t scheme = URL_SCHEME_INVALID;
    WCHAR host[MAX_URL_LEN];
    DWORD hlen = MAX_URL_LEN;
    DWORD ip_net, i;
    BYTE b0, b1, b2, b3;
    BOOL has_ip = FALSE;
    (void)dwFlags;

    um_ensure_zones();
    if (!pwszUrl || !pdwZone) return E_INVALIDARG;

    um_split_scheme_w(pwszUrl, &scheme);
    if (scheme == URL_SCHEME_FILE || scheme == URL_SCHEME_LOCAL ||
        scheme == URL_SCHEME_ABOUT || scheme == URL_SCHEME_RES) {
        *pdwZone = URLZONE_LOCAL_MACHINE;
        return S_OK;
    }

    if (um_get_host_w(pwszUrl, host, MAX_URL_LEN, &hlen) != S_OK || hlen == 0) {
        *pdwZone = URLZONE_INTERNET;
        return S_OK;
    }

    ip_net = UrlMonInetAddr(host);
    if (ip_net != 0xFFFFFFFFu) {
        has_ip = TRUE;
        b0 = (BYTE)(ip_net & 0xFFu);
        b1 = (BYTE)((ip_net >> 8) & 0xFFu);
        b2 = (BYTE)((ip_net >> 16) & 0xFFu);
        b3 = (BYTE)((ip_net >> 24) & 0xFFu);
    }

    /* Check explicit zone mapping rules first */
    for (i = 0; i < UM_MAX_ZONE_RULES; i++) {
        const UM_ZONE_RULE *r = &g_zone_rules[i];
        if (!r->used) continue;
        if (r->is_ip_range && has_ip) {
            if (b0 >= r->ip_low[0] && b0 <= r->ip_high[0] &&
                b1 >= r->ip_low[1] && b1 <= r->ip_high[1] &&
                b2 >= r->ip_low[2] && b2 <= r->ip_high[2] &&
                b3 >= r->ip_low[3] && b3 <= r->ip_high[3]) {
                *pdwZone = r->dwZone;
                return S_OK;
            }
        } else if (!r->is_ip_range && um_host_matches_pattern(host, r->pattern)) {
            *pdwZone = r->dwZone;
            return S_OK;
        }
    }

    /* Loopback or dotless intranet hostname */
    if (um_wcsicmp_a(host, "localhost") == 0) {
        *pdwZone = URLZONE_INTRANET;
        return S_OK;
    }
    if (has_ip && b0 == 127u) {
        *pdwZone = URLZONE_INTRANET;
        return S_OK;
    }
    if (!has_ip) {
        BOOL has_dot = FALSE;
        for (i = 0; i < hlen; i++) {
            if (host[i] == '.') { has_dot = TRUE; break; }
        }
        if (!has_dot) {
            *pdwZone = URLZONE_INTRANET;
            return S_OK;
        }
    }

    *pdwZone = URLZONE_INTERNET;
    return S_OK;
}

WASM_EXPORT HRESULT UrlSecProcessUrlAction(
    LPCWSTR pwszUrl,
    DWORD   dwAction,
    DWORD  *pdwPolicy,
    DWORD   dwFlags
) {
    DWORD zone = URLZONE_INTERNET;
    DWORD policy = URLPOLICY_DISALLOW;
    HRESULT hr;
    if (!pwszUrl || !pdwPolicy) return E_INVALIDARG;
    hr = UrlSecMapUrlToZone(pwszUrl, &zone, dwFlags);
    if (hr != S_OK) return hr;
    hr = UrlZoneGetActionPolicy(zone, dwAction, &policy);
    *pdwPolicy = policy;
    if (hr != S_OK) return hr;
    return ((policy & URLPOLICY_MASK_PERMISSIONS) == URLPOLICY_ALLOW) ? S_OK : S_FALSE;
}

/* ---- Media type registration pool (RegisterMediaTypes / FindMediaType) ---- */

#define UM_MAX_MEDIA_TYPES 64u
#define UM_MEDIA_NAME_MAX  64u

typedef struct {
    BYTE       used;
    CLIPFORMAT cf;
    char       name[UM_MEDIA_NAME_MAX];
} UM_MEDIA_ENTRY;

static UM_MEDIA_ENTRY g_media_types[UM_MAX_MEDIA_TYPES];
static CLIPFORMAT     g_next_cf = 0xC000u;

WASM_EXPORT HRESULT RegisterMediaTypeSingle(LPCSTR szType, CLIPFORMAT *pcfOut) {
    DWORD i;
    int free_idx = -1;
    if (!szType || !szType[0] || !pcfOut) return E_INVALIDARG;
    for (i = 0; i < UM_MAX_MEDIA_TYPES; i++) {
        if (g_media_types[i].used && um_stricmp_a(g_media_types[i].name, szType) == 0) {
            *pcfOut = g_media_types[i].cf;
            return S_OK;
        }
        if (!g_media_types[i].used && free_idx < 0) free_idx = (int)i;
    }
    if (free_idx < 0) return E_OUTOFMEMORY;
    g_media_types[free_idx].used = 1;
    g_media_types[free_idx].cf = g_next_cf++;
    um_copy_a_to_a(g_media_types[free_idx].name, szType, UM_MEDIA_NAME_MAX);
    *pcfOut = g_media_types[free_idx].cf;
    return S_OK;
}

WASM_EXPORT HRESULT FindMediaType(LPCSTR rgszTypes, CLIPFORMAT *rgcfTypes) {
    if (!rgszTypes || !rgcfTypes) return E_INVALIDARG;
    return RegisterMediaTypeSingle(rgszTypes, rgcfTypes);
}

/* ---- Session options (User-Agent, URL encoding) ---- */

#define UM_UA_MAX 256u
static char  g_user_agent[UM_UA_MAX] = "Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)";
static DWORD g_url_encoding = 0u;

WASM_EXPORT HRESULT ObtainUserAgentString(DWORD dwOption, LPSTR pszUAOut, DWORD *cbSize) {
    DWORD needed = um_strlen_a(g_user_agent) + 1u;
    (void)dwOption;
    if (!cbSize) return E_INVALIDARG;
    if (!pszUAOut || *cbSize < needed) {
        *cbSize = needed;
        return HRESULT_FROM_WIN32_INSUFFICIENT_BUFFER;
    }
    um_copy_a_to_a(pszUAOut, g_user_agent, *cbSize);
    *cbSize = needed;
    return S_OK;
}

WASM_EXPORT HRESULT UrlMkSetSessionOption(DWORD dwOption, const BYTE *pBuffer, DWORD dwBufferLength, DWORD dwReserved) {
    (void)dwReserved;
    switch (dwOption) {
        case URLMON_OPTION_USERAGENT:
            if (!pBuffer || dwBufferLength == 0 || dwBufferLength >= UM_UA_MAX) return E_INVALIDARG;
            um_copy((BYTE *)g_user_agent, pBuffer, dwBufferLength);
            g_user_agent[dwBufferLength] = '\0';
            return S_OK;
        case URLMON_OPTION_URL_ENCODING:
            if (!pBuffer || dwBufferLength < sizeof(DWORD)) return E_INVALIDARG;
            g_url_encoding = *(const DWORD *)pBuffer;
            return S_OK;
        case URLMON_OPTION_USERAGENT_REFRESH:
            um_copy_a_to_a(g_user_agent, "Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)", UM_UA_MAX);
            return S_OK;
        default:
            return E_INVALIDARG;
    }
}

WASM_EXPORT HRESULT UrlMkGetSessionOption(DWORD dwOption, BYTE *pBuffer, DWORD dwBufferLength, DWORD *pdwBufferLength, DWORD dwReserved) {
    DWORD needed;
    (void)dwReserved;
    if (!pdwBufferLength) return E_INVALIDARG;
    switch (dwOption) {
        case URLMON_OPTION_USERAGENT:
            needed = um_strlen_a(g_user_agent) + 1u;
            *pdwBufferLength = needed;
            if (!pBuffer || dwBufferLength < needed) return E_OUTOFMEMORY;
            um_copy_a_to_a((char *)pBuffer, g_user_agent, dwBufferLength);
            return S_OK;
        case URLMON_OPTION_URL_ENCODING:
            *pdwBufferLength = sizeof(DWORD);
            if (!pBuffer || dwBufferLength < sizeof(DWORD)) return E_OUTOFMEMORY;
            *(DWORD *)pBuffer = g_url_encoding;
            return S_OK;
        default:
            return E_INVALIDARG;
    }
}

/* ---- Binding / URL moniker flag validation helpers ---- */

WASM_EXPORT BOOL UrlMonValidateCreateFlags(DWORD dwFlags) {
    DWORD valid = URL_MK_UNIFORM | URL_MK_NO_CANONICALIZE;
    return (dwFlags & ~valid) == 0u;
}

WASM_EXPORT BOOL UrlMonValidatePuafFlags(DWORD dwFlags) {
    DWORD valid = PUAF_NOUI | PUAF_ISFILE | PUAF_WARN_IF_DENIED |
                  PUAF_FORCEUI_FOREGROUND | PUAF_CHECK_TIFS;
    return (dwFlags & ~valid) == 0u;
}

WASM_EXPORT BOOL UrlMonValidateMimeFlags(DWORD dwFlags) {
    DWORD valid = FMFD_URLASFILENAME | FMFD_ENABLEMIMESNIFFING | FMFD_IGNOREMIMETEXTPLAIN;
    return (dwFlags & ~valid) == 0u;
}

WASM_EXPORT DWORD UrlMonGetZoneRuleCount(void) {
    DWORD i, count = 0;
    um_ensure_zones();
    for (i = 0; i < UM_MAX_ZONE_RULES; i++) {
        if (g_zone_rules[i].used) count++;
    }
    return count;
}
