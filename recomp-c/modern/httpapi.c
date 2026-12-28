/*
 * Modern Windows httpapi.dll / webio.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows HTTP Server API SDK contract (http.h, winerror.h):
 *       HTTPAPI_VERSION, HTTP_INITIALIZE_SERVER / CONFIG,
 *       HTTP_ENABLED_STATE, HTTP_URL_FLAG_REMOVE_ALL,
 *       HTTP_VERB enum (0..19), HTTP_HEADER_ID enum (common 0..19,
 *       request 20..40, response 20..29),
 *       ServerSession / UrlGroup / RequestQueue handle lifecycle,
 *       HttpAddUrlToUrlGroup / HttpRemoveUrlFromUrlGroup,
 *       HTTP.sys UrlPrefix syntax (scheme://host:port/path/, + and * wildcards),
 *       HTTP.sys routing precedence (strong wildcard '+' > explicit host >
 *       weak wildcard '*', longest relative URI prefix wins).
 *   - RFC 3986 (URI Generic Syntax):
 *       scheme, IP-literal / IPv4address / reg-name host validation,
 *       percent-encoding validation, dot-segment rejection for UrlPrefix.
 *   - RFC 9110 (HTTP Semantics) and RFC 9112 (HTTP/1.1):
 *       tchar token validation, request-line and status-line parsing,
 *       header field parsing, OWS trimming, Host validation,
 *       Content-Length / Transfer-Encoding framing, status reason phrases,
 *       HTTP/1.1 request and response serialization.
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / HTTP.sys types (wasm32 ILP32 ABI) ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef uint16_t  WORD;
typedef uint32_t  DWORD;
typedef uint32_t  ULONG;
typedef uint64_t  ULONGLONG;
typedef ULONGLONG HTTP_OPAQUE_ID;
typedef HTTP_OPAQUE_ID HTTP_SERVER_SESSION_ID;
typedef HTTP_OPAQUE_ID HTTP_URL_GROUP_ID;
typedef HTTP_OPAQUE_ID HTTP_REQUEST_ID;
typedef HTTP_OPAQUE_ID HTTP_URL_CONTEXT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define NO_ERROR                    0u
#define ERROR_SUCCESS               0u
#define ERROR_FILE_NOT_FOUND        2u
#define ERROR_TOO_MANY_OPEN_FILES   4u
#define ERROR_INVALID_HANDLE        6u
#define ERROR_NOT_ENOUGH_MEMORY     8u
#define ERROR_INVALID_DATA          13u
#define ERROR_SHARING_VIOLATION     32u
#define ERROR_NOT_SUPPORTED         50u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_INSUFFICIENT_BUFFER   122u
#define ERROR_INVALID_NAME          123u
#define ERROR_ALREADY_EXISTS        183u
#define ERROR_MORE_DATA             234u
#define ERROR_NO_MORE_ITEMS         259u
#define ERROR_NOT_FOUND             1168u
#define ERROR_REVISION_MISMATCH     1306u

/* ---- HTTP Server API constants (http.h) ---- */

#define HTTP_INITIALIZE_SERVER      0x00000001u
#define HTTP_INITIALIZE_CONFIG      0x00000002u

#define HTTP_CREATE_REQUEST_QUEUE_FLAG_OPEN_EXISTING 0x00000001u
#define HTTP_CREATE_REQUEST_QUEUE_FLAG_CONTROLLER    0x00000002u

#define HTTP_URL_FLAG_REMOVE_ALL    0x00000001u

#define HTTP_ENABLED_STATE_ACTIVE   0u
#define HTTP_ENABLED_STATE_INACTIVE 1u

#define HTTP_SCHEME_UNKNOWN         0u
#define HTTP_SCHEME_HTTP            1u
#define HTTP_SCHEME_HTTPS           2u

#define HTTP_HOST_INVALID           0u
#define HTTP_HOST_STRONG_WILDCARD   1u
#define HTTP_HOST_WEAK_WILDCARD     2u
#define HTTP_HOST_IPV6              3u
#define HTTP_HOST_IPV4              4u
#define HTTP_HOST_HOSTNAME          5u

#define HTTP_MATCH_TIER_NONE        0u
#define HTTP_MATCH_TIER_WEAK        1u
#define HTTP_MATCH_TIER_EXPLICIT    2u
#define HTTP_MATCH_TIER_STRONG      3u

/* ---- Static pool limits ---- */

#define HTTP_MAX_SESSIONS           16u
#define HTTP_MAX_URL_GROUPS         32u
#define HTTP_MAX_REQUEST_QUEUES     16u
#define HTTP_MAX_URL_BINDINGS       128u
#define HTTP_MAX_QUEUED_SLOTS       32u

#define HTTP_MAX_URL_LEN            512u
#define HTTP_MAX_HOST_LEN           256u
#define HTTP_MAX_PATH_LEN           512u
#define HTTP_MAX_QUEUE_NAME_LEN     64u
#define HTTP_MAX_RAW_REQUEST_LEN    2048u

#define HTTP_SCRATCH_SIZE           65536u

/* ---- HTTP_VERB (http.h) ---- */

#define HTTP_VERB_UNPARSED          0u
#define HTTP_VERB_UNKNOWN           1u
#define HTTP_VERB_INVALID           2u
#define HTTP_VERB_OPTIONS           3u
#define HTTP_VERB_GET               4u
#define HTTP_VERB_HEAD              5u
#define HTTP_VERB_POST              6u
#define HTTP_VERB_PUT               7u
#define HTTP_VERB_DELETE            8u
#define HTTP_VERB_TRACE             9u
#define HTTP_VERB_CONNECT           10u
#define HTTP_VERB_TRACK             11u
#define HTTP_VERB_MOVE              12u
#define HTTP_VERB_COPY              13u
#define HTTP_VERB_PROPFIND          14u
#define HTTP_VERB_PROPPATCH         15u
#define HTTP_VERB_MKCOL             16u
#define HTTP_VERB_LOCK              17u
#define HTTP_VERB_UNLOCK            18u
#define HTTP_VERB_SEARCH            19u
#define HTTP_VERB_MAXIMUM           20u

/* ---- HTTP_HEADER_ID (http.h) ---- */

#define HTTP_HEADER_UNKNOWN         0xFFFFFFFFu

#define HTTP_HEADER_COMMON_COUNT    20u
#define HTTP_HEADER_REQUEST_MAX     41u
#define HTTP_HEADER_RESPONSE_MAX    30u

/* ---- Request/Response flags ---- */

#define HTTP_REQ_FLAG_CHUNKED       0x00000001u
#define HTTP_REQ_FLAG_KEEP_ALIVE    0x00000002u
#define HTTP_REQ_FLAG_CLOSE         0x00000004u
#define HTTP_REQ_FLAG_HAS_CTLEN     0x00000008u
#define HTTP_REQ_FLAG_HAS_HOST      0x00000010u

/* ---- URI forms (RFC 9112 section 3.2) ---- */

#define HTTP_URI_FORM_INVALID       0u
#define HTTP_URI_FORM_ORIGIN        1u
#define HTTP_URI_FORM_ABSOLUTE      2u
#define HTTP_URI_FORM_AUTHORITY     3u
#define HTTP_URI_FORM_ASTERISK      4u

/* ---- Public structs (explicit ILP32 alignment) ---- */

typedef struct {
    DWORD scheme;        /* HTTP_SCHEME_HTTP / HTTP_SCHEME_HTTPS */
    DWORD host_type;     /* HTTP_HOST_* */
    DWORD port;          /* 1..65535 */
    DWORD host_off;
    DWORD host_len;
    DWORD path_off;
    DWORD path_len;
} HTTP_PARSED_URL_PREFIX;

typedef struct {
    DWORD form;          /* HTTP_URI_FORM_* */
    DWORD scheme;        /* HTTP_SCHEME_* (0 if omitted) */
    DWORD host_type;     /* HTTP_HOST_* (0 if omitted) */
    DWORD port;          /* 0 if omitted */
    DWORD host_off;
    DWORD host_len;
    DWORD path_off;
    DWORD path_len;
    DWORD query_off;
    DWORD query_len;
} HTTP_PARSED_REQUEST_URI;

typedef struct {
    DWORD matched;             /* 1 if matched, 0 otherwise */
    DWORD match_tier;          /* HTTP_MATCH_TIER_* */
    DWORD matched_prefix_len;  /* length of winning binding path */
    DWORD binding_index;       /* slot index in binding pool */
    DWORD queue_handle;        /* RequestQueue handle (0 if none) */
    DWORD reserved;
    HTTP_URL_GROUP_ID group_id;
    HTTP_URL_CONTEXT url_context;
} HTTP_MATCH_RESULT;

typedef struct {
    DWORD method_off;
    DWORD method_len;
    DWORD verb_id;       /* HTTP_VERB_* */
    DWORD target_off;
    DWORD target_len;
    DWORD major;
    DWORD minor;
    DWORD consumed;      /* bytes including trailing CRLF (or LF) */
} HTTP_REQUEST_LINE_INFO;

typedef struct {
    DWORD major;
    DWORD minor;
    DWORD status_code;
    DWORD reason_off;
    DWORD reason_len;
    DWORD consumed;
} HTTP_STATUS_LINE_INFO;

typedef struct {
    DWORD name_off;
    DWORD name_len;
    DWORD value_off;
    DWORD value_len;
    DWORD header_id;     /* HTTP_HEADER_ID or HTTP_HEADER_UNKNOWN */
} HTTP_HEADER_ENTRY;

typedef struct {
    DWORD verb_id;
    DWORD major;
    DWORD minor;
    DWORD target_off;
    DWORD target_len;
    DWORD host_off;
    DWORD host_len;
    DWORD header_count;
    DWORD body_off;
    DWORD flags;         /* HTTP_REQ_FLAG_* */
    DWORD reserved;
    ULONGLONG content_length;
} HTTP_PARSED_REQUEST;

/* ---- Internal static pool records ---- */

typedef struct {
    BOOL in_use;
    WORD major;
    WORD minor;
    HTTP_SERVER_SESSION_ID id;
} HTTP_SESSION_SLOT;

typedef struct {
    BOOL in_use;
    DWORD enabled_state;
    DWORD queue_handle;
    DWORD entity_body_timeout;
    DWORD drain_timeout;
    DWORD request_queue_timeout;
    DWORD idle_connection_timeout;
    DWORD header_wait_timeout;
    HTTP_SERVER_SESSION_ID session_id;
    HTTP_URL_GROUP_ID id;
} HTTP_URL_GROUP_SLOT;

typedef struct {
    BOOL in_use;
    DWORD handle;
    DWORD flags;
    DWORD name_len;
    BYTE name[HTTP_MAX_QUEUE_NAME_LEN];
} HTTP_QUEUE_SLOT;

typedef struct {
    BOOL in_use;
    DWORD scheme;
    DWORD host_type;
    DWORD port;
    DWORD host_len;
    DWORD path_len;
    DWORD full_len;
    HTTP_URL_GROUP_ID group_id;
    HTTP_URL_CONTEXT url_context;
    BYTE host[HTTP_MAX_HOST_LEN];
    BYTE path[HTTP_MAX_PATH_LEN];
    BYTE full[HTTP_MAX_URL_LEN];
} HTTP_URL_BINDING_SLOT;

typedef struct {
    BOOL in_use;
    DWORD queue_handle;
    DWORD verb_id;
    DWORD raw_len;
    HTTP_REQUEST_ID request_id;
    HTTP_URL_CONTEXT url_context;
    BYTE raw[HTTP_MAX_RAW_REQUEST_LEN];
} HTTP_QUEUED_REQ_SLOT;

/* ---- Global state ---- */

static DWORD g_last_error = NO_ERROR;
static DWORD g_init_server_refs = 0u;
static DWORD g_init_config_refs = 0u;
static ULONGLONG g_next_session_id = 0x1000000000000001ULL;
static ULONGLONG g_next_group_id = 0x2000000000000001ULL;
static ULONGLONG g_next_request_id = 0x3000000000000001ULL;
static DWORD g_next_queue_handle = 1u;

static HTTP_SESSION_SLOT g_sessions[HTTP_MAX_SESSIONS];
static HTTP_URL_GROUP_SLOT g_groups[HTTP_MAX_URL_GROUPS];
static HTTP_QUEUE_SLOT g_queues[HTTP_MAX_REQUEST_QUEUES];
static HTTP_URL_BINDING_SLOT g_bindings[HTTP_MAX_URL_BINDINGS];
static HTTP_QUEUED_REQ_SLOT g_req_slots[HTTP_MAX_QUEUED_SLOTS];

static BYTE g_scratch[HTTP_SCRATCH_SIZE];

/* ---- Freestanding utility helpers ---- */

static void http_memset(void *dst, BYTE val, DWORD len) {
    BYTE *p = (BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = val;
    }
}

static void http_memcpy(void *dst, const void *src, DWORD len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

static DWORD http_cstr_len(const char *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static BYTE http_to_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + ((BYTE)'a' - (BYTE)'A'));
    }
    return c;
}

static BOOL http_is_alpha(BYTE c) {
    return (c >= (BYTE)'A' && c <= (BYTE)'Z') ||
           (c >= (BYTE)'a' && c <= (BYTE)'z');
}

static BOOL http_is_digit(BYTE c) {
    return c >= (BYTE)'0' && c <= (BYTE)'9';
}

static BOOL http_is_hexdig(BYTE c) {
    return http_is_digit(c) ||
           (c >= (BYTE)'A' && c <= (BYTE)'F') ||
           (c >= (BYTE)'a' && c <= (BYTE)'f');
}

static BOOL http_is_ows(BYTE c) {
    return c == (BYTE)' ' || c == (BYTE)'\t';
}

/* RFC 9110 section 5.6.2 token character (tchar) */
static BOOL http_is_tchar(BYTE c) {
    if (http_is_alpha(c) || http_is_digit(c)) {
        return TRUE;
    }
    switch (c) {
        case '!': case '#': case '$': case '%': case '&': case '\'':
        case '*': case '+': case '-': case '.': case '^': case '_':
        case '`': case '|': case '~':
            return TRUE;
        default:
            return FALSE;
    }
}

/* RFC 3986 unreserved / sub-delims / pchar helpers */
static BOOL http_is_unreserved(BYTE c) {
    return http_is_alpha(c) || http_is_digit(c) ||
           c == (BYTE)'-' || c == (BYTE)'.' ||
           c == (BYTE)'_' || c == (BYTE)'~';
}

static BOOL http_is_sub_delim(BYTE c) {
    switch (c) {
        case '!': case '$': case '&': case '\'': case '(': case ')':
        case '*': case '+': case ',': case ';': case '=':
            return TRUE;
        default:
            return FALSE;
    }
}

static BOOL http_is_reg_name_char(BYTE c) {
    return http_is_unreserved(c) || http_is_sub_delim(c);
}

static BOOL http_mem_eq_ci(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return FALSE;
    }
    for (i = 0u; i < a_len; i++) {
        if (http_to_lower(a[i]) != http_to_lower(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL http_cstr_eq_ci(const BYTE *a, DWORD a_len, const char *lit) {
    DWORD b_len = http_cstr_len(lit);
    return http_mem_eq_ci(a, a_len, (const BYTE *)lit, b_len);
}

static BOOL http_mem_eq_cs(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return FALSE;
    }
    for (i = 0u; i < a_len; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL http_cstr_eq_cs(const BYTE *a, DWORD a_len, const char *lit) {
    DWORD b_len = http_cstr_len(lit);
    return http_mem_eq_cs(a, a_len, (const BYTE *)lit, b_len);
}

static DWORD http_copy_out(const BYTE *src, DWORD src_len,
                           BYTE *dst, DWORD dst_cap, DWORD *out_len) {
    if (out_len) {
        *out_len = src_len;
    }
    if (!dst || dst_cap < src_len) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (src_len > 0u) {
        http_memcpy(dst, src, src_len);
    }
    return NO_ERROR;
}

static DWORD http_copy_cstr_out(const char *s, BYTE *dst, DWORD dst_cap,
                                DWORD *out_len) {
    DWORD n = http_cstr_len(s);
    return http_copy_out((const BYTE *)s, n, dst, dst_cap, out_len);
}

static BOOL http_append_bytes(BYTE *dst, DWORD cap, DWORD *pos,
                              const BYTE *src, DWORD src_len) {
    if (*pos + src_len > cap || *pos + src_len < *pos) {
        return FALSE;
    }
    if (src_len > 0u) {
        http_memcpy(dst + *pos, src, src_len);
        *pos += src_len;
    }
    return TRUE;
}

static BOOL http_append_cstr(BYTE *dst, DWORD cap, DWORD *pos, const char *s) {
    return http_append_bytes(dst, cap, pos, (const BYTE *)s, http_cstr_len(s));
}

static BOOL http_append_u64(BYTE *dst, DWORD cap, DWORD *pos, ULONGLONG v) {
    BYTE tmp[24];
    DWORD n = 0u;
    DWORD i;
    if (v == 0ULL) {
        tmp[n++] = (BYTE)'0';
    } else {
        while (v > 0ULL) {
            tmp[n++] = (BYTE)((BYTE)'0' + (BYTE)(v % 10ULL));
            v /= 10ULL;
        }
    }
    if (*pos + n > cap || *pos + n < *pos) {
        return FALSE;
    }
    for (i = 0u; i < n; i++) {
        dst[*pos + i] = tmp[n - 1u - i];
    }
    *pos += n;
    return TRUE;
}

/* ---- Known header tables (http.h) ---- */

static const char *const g_request_header_names[HTTP_HEADER_REQUEST_MAX] = {
    /* 0..19 common headers */
    "Cache-Control",
    "Connection",
    "Date",
    "Keep-Alive",
    "Pragma",
    "Trailer",
    "Transfer-Encoding",
    "Upgrade",
    "Via",
    "Warning",
    "Allow",
    "Content-Length",
    "Content-Type",
    "Content-Encoding",
    "Content-Language",
    "Content-Location",
    "Content-MD5",
    "Content-Range",
    "Expires",
    "Last-Modified",
    /* 20..40 request-only headers */
    "Accept",
    "Accept-Charset",
    "Accept-Encoding",
    "Accept-Language",
    "Authorization",
    "Cookie",
    "Expect",
    "From",
    "Host",
    "If-Match",
    "If-Modified-Since",
    "If-None-Match",
    "If-Range",
    "If-Unmodified-Since",
    "Max-Forwards",
    "Proxy-Authorization",
    "Referer",
    "Range",
    "TE",
    "Translate",
    "User-Agent"
};

static const char *const g_response_header_names[10] = {
    /* 20..29 response-only headers */
    "Accept-Ranges",
    "Age",
    "ETag",
    "Location",
    "Proxy-Authenticate",
    "Retry-After",
    "Server",
    "Set-Cookie",
    "Vary",
    "WWW-Authenticate"
};

/* ---- HTTP_VERB table (http.h) ---- */

static const char *const g_verb_names[HTTP_VERB_MAXIMUM] = {
    "",          /* 0: Unparsed */
    "",          /* 1: Unknown */
    "",          /* 2: Invalid */
    "OPTIONS",   /* 3 */
    "GET",       /* 4 */
    "HEAD",      /* 5 */
    "POST",      /* 6 */
    "PUT",       /* 7 */
    "DELETE",    /* 8 */
    "TRACE",     /* 9 */
    "CONNECT",   /* 10 */
    "TRACK",     /* 11 */
    "MOVE",      /* 12 */
    "COPY",      /* 13 */
    "PROPFIND",  /* 14 */
    "PROPPATCH", /* 15 */
    "MKCOL",     /* 16 */
    "LOCK",      /* 17 */
    "UNLOCK",    /* 18 */
    "SEARCH"     /* 19 */
};

/* ---- Scratch / error / reset exports ---- */

WASM_EXPORT BYTE *HttpApiScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD HttpApiScratchSize(void) {
    return HTTP_SCRATCH_SIZE;
}

WASM_EXPORT DWORD HttpApiGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void HttpApiSetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT void HttpApiReset(void) {
    g_last_error = NO_ERROR;
    g_init_server_refs = 0u;
    g_init_config_refs = 0u;
    g_next_session_id = 0x1000000000000001ULL;
    g_next_group_id = 0x2000000000000001ULL;
    g_next_request_id = 0x3000000000000001ULL;
    g_next_queue_handle = 1u;
    http_memset(g_sessions, 0, (DWORD)sizeof(g_sessions));
    http_memset(g_groups, 0, (DWORD)sizeof(g_groups));
    http_memset(g_queues, 0, (DWORD)sizeof(g_queues));
    http_memset(g_bindings, 0, (DWORD)sizeof(g_bindings));
    http_memset(g_req_slots, 0, (DWORD)sizeof(g_req_slots));
}

/* ---- Initialization exports ---- */

static BOOL http_version_supported(WORD major, WORD minor) {
    return (major == 1u && minor == 0u) || (major == 2u && minor == 0u);
}

WASM_EXPORT DWORD HttpInitialize(WORD major, WORD minor, DWORD flags) {
    if (!http_version_supported(major, minor)) {
        g_last_error = ERROR_REVISION_MISMATCH;
        return ERROR_REVISION_MISMATCH;
    }
    if (flags == 0u ||
        (flags & ~(HTTP_INITIALIZE_SERVER | HTTP_INITIALIZE_CONFIG)) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (flags & HTTP_INITIALIZE_SERVER) {
        g_init_server_refs++;
    }
    if (flags & HTTP_INITIALIZE_CONFIG) {
        g_init_config_refs++;
    }
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpTerminate(DWORD flags) {
    if (flags == 0u ||
        (flags & ~(HTTP_INITIALIZE_SERVER | HTTP_INITIALIZE_CONFIG)) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (flags & HTTP_INITIALIZE_SERVER) {
        if (g_init_server_refs > 0u) {
            g_init_server_refs--;
        }
    }
    if (flags & HTTP_INITIALIZE_CONFIG) {
        if (g_init_config_refs > 0u) {
            g_init_config_refs--;
        }
    }
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT BOOL HttpIsInitialized(DWORD flags) {
    if ((flags & HTTP_INITIALIZE_SERVER) && g_init_server_refs == 0u) {
        return FALSE;
    }
    if ((flags & HTTP_INITIALIZE_CONFIG) && g_init_config_refs == 0u) {
        return FALSE;
    }
    return TRUE;
}

/* ---- Host & URI validation helpers (RFC 3986 / HTTP.sys) ---- */

static BOOL http_validate_ipv4(const BYTE *s, DWORD len) {
    DWORD i = 0u;
    DWORD octets = 0u;
    if (len < 7u || len > 15u) {
        return FALSE;
    }
    while (i < len) {
        DWORD val = 0u;
        DWORD digits = 0u;
        if (octets >= 4u) {
            return FALSE;
        }
        while (i < len && http_is_digit(s[i])) {
            /* Disallow leading zeros such as "01" in strict IPv4 literals. */
            if (digits == 1u && val == 0u) {
                return FALSE;
            }
            val = val * 10u + (DWORD)(s[i] - (BYTE)'0');
            if (val > 255u) {
                return FALSE;
            }
            digits++;
            i++;
        }
        if (digits == 0u) {
            return FALSE;
        }
        octets++;
        if (octets < 4u) {
            if (i >= len || s[i] != (BYTE)'.') {
                return FALSE;
            }
            i++;
            if (i >= len) {
                return FALSE;
            }
        }
    }
    return octets == 4u;
}

/* Validates bracketed IPv6 literal content (without '[' and ']'). */
static BOOL http_validate_ipv6_inner(const BYTE *s, DWORD len) {
    DWORD i = 0u;
    DWORD groups = 0u;
    BOOL has_double_colon = FALSE;

    if (len < 2u || len > 45u) {
        return FALSE;
    }
    if (s[0] == (BYTE)':') {
        if (len < 2u || s[1] != (BYTE)':') {
            return FALSE;
        }
        has_double_colon = TRUE;
        i = 2u;
        if (i == len) {
            return TRUE; /* "::" */
        }
    }
    while (i < len) {
        DWORD seg_start = i;
        DWORD hex_digits = 0u;
        BOOL has_dot = FALSE;

        while (i < len && s[i] != (BYTE)':') {
            if (s[i] == (BYTE)'.') {
                has_dot = TRUE;
                break;
            }
            if (!http_is_hexdig(s[i])) {
                return FALSE;
            }
            hex_digits++;
            if (hex_digits > 4u) {
                return FALSE;
            }
            i++;
        }
        if (has_dot) {
            /* IPv4-mapped / IPv4-embedded tail must be at the end. */
            if (!http_validate_ipv4(s + seg_start, len - seg_start)) {
                return FALSE;
            }
            groups += 2u;
            i = len;
            break;
        }
        if (hex_digits == 0u) {
            return FALSE;
        }
        groups++;
        if (groups > 8u) {
            return FALSE;
        }
        if (i == len) {
            break;
        }
        /* s[i] == ':' */
        i++;
        if (i == len) {
            return FALSE; /* trailing single ':' */
        }
        if (s[i] == (BYTE)':') {
            if (has_double_colon) {
                return FALSE; /* at most one "::" */
            }
            has_double_colon = TRUE;
            i++;
            if (i == len) {
                break;
            }
        }
    }
    if (has_double_colon) {
        return groups < 8u;
    }
    return groups == 8u;
}

static BOOL http_validate_hostname(const BYTE *s, DWORD len) {
    DWORD i;
    DWORD label_len = 0u;
    BYTE prev = 0u;

    if (len == 0u || len > 253u) {
        return FALSE;
    }
    for (i = 0u; i < len; i++) {
        BYTE c = s[i];
        if (c == (BYTE)'.') {
            if (label_len == 0u || prev == (BYTE)'-') {
                return FALSE;
            }
            label_len = 0u;
        } else if (http_is_alpha(c) || http_is_digit(c) || c == (BYTE)'-') {
            if (label_len == 0u && c == (BYTE)'-') {
                return FALSE;
            }
            label_len++;
            if (label_len > 63u) {
                return FALSE;
            }
        } else if (c == (BYTE)'%') {
            if (i + 2u >= len || !http_is_hexdig(s[i + 1u]) ||
                !http_is_hexdig(s[i + 2u])) {
                return FALSE;
            }
            i += 2u;
            label_len += 3u;
        } else if (!http_is_reg_name_char(c)) {
            return FALSE;
        } else {
            label_len++;
        }
        prev = c;
    }
    if (label_len == 0u || prev == (BYTE)'-') {
        return FALSE;
    }
    return TRUE;
}

static DWORD http_classify_host(const BYTE *host, DWORD len, BOOL allow_wildcards) {
    if (!host || len == 0u || len >= HTTP_MAX_HOST_LEN) {
        return HTTP_HOST_INVALID;
    }
    if (len == 1u && host[0] == (BYTE)'+') {
        return allow_wildcards ? HTTP_HOST_STRONG_WILDCARD : HTTP_HOST_INVALID;
    }
    if (len == 1u && host[0] == (BYTE)'*') {
        return allow_wildcards ? HTTP_HOST_WEAK_WILDCARD : HTTP_HOST_INVALID;
    }
    if (host[0] == (BYTE)'[') {
        if (len < 4u || host[len - 1u] != (BYTE)']') {
            return HTTP_HOST_INVALID;
        }
        if (!http_validate_ipv6_inner(host + 1u, len - 2u)) {
            return HTTP_HOST_INVALID;
        }
        return HTTP_HOST_IPV6;
    }
    if (http_validate_ipv4(host, len)) {
        return HTTP_HOST_IPV4;
    }
    /* Reject malformed all-numeric dotted literals such as 256.1.1.1 or 01.2.3.4. */
    {
        DWORD i;
        BOOL all_digits_dots = TRUE;
        for (i = 0u; i < len; i++) {
            if (!http_is_digit(host[i]) && host[i] != (BYTE)'.') {
                all_digits_dots = FALSE;
                break;
            }
        }
        if (all_digits_dots) {
            return HTTP_HOST_INVALID;
        }
    }
    if (http_validate_hostname(host, len)) {
        return HTTP_HOST_HOSTNAME;
    }
    return HTTP_HOST_INVALID;
}

static BOOL http_parse_port_digits(const BYTE *s, DWORD len, DWORD *out_port) {
    DWORD i;
    DWORD val = 0u;
    if (len == 0u || len > 5u) {
        return FALSE;
    }
    for (i = 0u; i < len; i++) {
        if (!http_is_digit(s[i])) {
            return FALSE;
        }
        val = val * 10u + (DWORD)(s[i] - (BYTE)'0');
        if (val > 65535u) {
            return FALSE;
        }
    }
    if (val == 0u) {
        return FALSE;
    }
    *out_port = val;
    return TRUE;
}

static BOOL http_validate_prefix_path(const BYTE *path, DWORD len) {
    DWORD i = 0u;
    DWORD seg_start;

    if (!path || len == 0u || len >= HTTP_MAX_PATH_LEN) {
        return FALSE;
    }
    /* HTTP.sys UrlPrefix path must start and end with '/'. */
    if (path[0] != (BYTE)'/' || path[len - 1u] != (BYTE)'/') {
        return FALSE;
    }
    seg_start = 1u;
    for (i = 1u; i < len; i++) {
        BYTE c = path[i];
        if (c <= 0x20u || c == 0x7Fu || c == (BYTE)'\\' ||
            c == (BYTE)'?' || c == (BYTE)'#') {
            return FALSE;
        }
        if (c == (BYTE)'%') {
            if (i + 2u >= len || !http_is_hexdig(path[i + 1u]) ||
                !http_is_hexdig(path[i + 2u])) {
                return FALSE;
            }
            i += 2u;
            continue;
        }
        if (c == (BYTE)'/') {
            DWORD seg_len = i - seg_start;
            /* Reject empty double slashes and dot segments in UrlPrefix. */
            if (seg_len == 0u) {
                return FALSE;
            }
            if (seg_len == 1u && path[seg_start] == (BYTE)'.') {
                return FALSE;
            }
            if (seg_len == 2u && path[seg_start] == (BYTE)'.' &&
                path[seg_start + 1u] == (BYTE)'.') {
                return FALSE;
            }
            seg_start = i + 1u;
        }
    }
    return TRUE;
}

/* ---- URL Prefix parser / validator / normalizer ---- */

WASM_EXPORT DWORD HttpParseUrlPrefixA(const BYTE *url, DWORD url_len,
                                      HTTP_PARSED_URL_PREFIX *out) {
    DWORD pos = 0u;
    DWORD scheme = HTTP_SCHEME_UNKNOWN;
    DWORD host_start, host_len, host_type;
    DWORD port_start, port_len, port = 0u;
    DWORD path_start, path_len;

    if (!url || !out || url_len < 12u || url_len >= HTTP_MAX_URL_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    http_memset(out, 0, (DWORD)sizeof(*out));

    /* Scheme: "http://" or "https://" (case-insensitive) */
    if (url_len >= 7u && http_cstr_eq_ci(url, 7u, "http://")) {
        scheme = HTTP_SCHEME_HTTP;
        pos = 7u;
    } else if (url_len >= 8u && http_cstr_eq_ci(url, 8u, "https://")) {
        scheme = HTTP_SCHEME_HTTPS;
        pos = 8u;
    } else {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }

    /* Host: bracketed IPv6 or up to ':' */
    host_start = pos;
    if (pos < url_len && url[pos] == (BYTE)'[') {
        while (pos < url_len && url[pos] != (BYTE)']') {
            pos++;
        }
        if (pos >= url_len) {
            g_last_error = ERROR_INVALID_NAME;
            return ERROR_INVALID_NAME;
        }
        pos++; /* include ']' */
        host_len = pos - host_start;
    } else {
        while (pos < url_len && url[pos] != (BYTE)':' && url[pos] != (BYTE)'/') {
            pos++;
        }
        host_len = pos - host_start;
    }

    host_type = http_classify_host(url + host_start, host_len, TRUE);
    if (host_type == HTTP_HOST_INVALID) {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }

    /* Explicit :port is mandatory in HTTP.sys UrlPrefix strings. */
    if (pos >= url_len || url[pos] != (BYTE)':') {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }
    pos++;
    port_start = pos;
    while (pos < url_len && url[pos] != (BYTE)'/') {
        pos++;
    }
    port_len = pos - port_start;
    if (!http_parse_port_digits(url + port_start, port_len, &port)) {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }

    /* Relative URI path must start and end with '/'. */
    path_start = pos;
    path_len = url_len - path_start;
    if (!http_validate_prefix_path(url + path_start, path_len)) {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }

    out->scheme = scheme;
    out->host_type = host_type;
    out->port = port;
    out->host_off = host_start;
    out->host_len = host_len;
    out->path_off = path_start;
    out->path_len = path_len;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT BOOL HttpValidateUrlPrefixA(const BYTE *url, DWORD url_len) {
    HTTP_PARSED_URL_PREFIX p;
    return HttpParseUrlPrefixA(url, url_len, &p) == NO_ERROR;
}

static DWORD http_build_normalized_prefix(const BYTE *url, DWORD url_len,
                                          const HTTP_PARSED_URL_PREFIX *p,
                                          BYTE *out_buf, DWORD out_cap,
                                          DWORD *out_len) {
    DWORD pos = 0u;
    DWORD i;
    BYTE tmp[HTTP_MAX_URL_LEN];

    (void)url_len;
    if (!http_append_cstr(tmp, HTTP_MAX_URL_LEN, &pos,
                          p->scheme == HTTP_SCHEME_HTTPS ? "https://" : "http://")) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (pos + p->host_len > HTTP_MAX_URL_LEN) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    for (i = 0u; i < p->host_len; i++) {
        tmp[pos + i] = http_to_lower(url[p->host_off + i]);
    }
    pos += p->host_len;
    if (!http_append_cstr(tmp, HTTP_MAX_URL_LEN, &pos, ":")) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (!http_append_u64(tmp, HTTP_MAX_URL_LEN, &pos, (ULONGLONG)p->port)) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (!http_append_bytes(tmp, HTTP_MAX_URL_LEN, &pos,
                           url + p->path_off, p->path_len)) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    return http_copy_out(tmp, pos, out_buf, out_cap, out_len);
}

WASM_EXPORT DWORD HttpNormalizeUrlPrefixA(const BYTE *url, DWORD url_len,
                                          BYTE *out_buf, DWORD out_cap,
                                          DWORD *out_len) {
    HTTP_PARSED_URL_PREFIX p;
    DWORD err = HttpParseUrlPrefixA(url, url_len, &p);
    if (err != NO_ERROR) {
        return err;
    }
    err = http_build_normalized_prefix(url, url_len, &p, out_buf, out_cap, out_len);
    g_last_error = err;
    return err;
}

WASM_EXPORT BOOL HttpUrlPrefixesEqualA(const BYTE *a, DWORD a_len,
                                       const BYTE *b, DWORD b_len) {
    BYTE na[HTTP_MAX_URL_LEN];
    BYTE nb[HTTP_MAX_URL_LEN];
    DWORD na_len = 0u, nb_len = 0u;
    if (HttpNormalizeUrlPrefixA(a, a_len, na, HTTP_MAX_URL_LEN, &na_len) != NO_ERROR) {
        return FALSE;
    }
    if (HttpNormalizeUrlPrefixA(b, b_len, nb, HTTP_MAX_URL_LEN, &nb_len) != NO_ERROR) {
        return FALSE;
    }
    return http_mem_eq_cs(na, na_len, nb, nb_len);
}

/* ---- Request URI parser (RFC 9112 section 3.2) ---- */

WASM_EXPORT DWORD HttpParseRequestUriA(const BYTE *uri, DWORD uri_len,
                                       HTTP_PARSED_REQUEST_URI *out) {
    DWORD pos = 0u;
    DWORD i;

    if (!uri || !out || uri_len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    http_memset(out, 0, (DWORD)sizeof(*out));

    /* Basic character check: no CTLs or whitespace in request target. */
    for (i = 0u; i < uri_len; i++) {
        if (uri[i] <= 0x20u || uri[i] == 0x7Fu) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
    }

    /* asterisk-form: "*" */
    if (uri_len == 1u && uri[0] == (BYTE)'*') {
        out->form = HTTP_URI_FORM_ASTERISK;
        out->path_off = 0u;
        out->path_len = 1u;
        g_last_error = NO_ERROR;
        return NO_ERROR;
    }

    /* origin-form: "/path[?query]" */
    if (uri[0] == (BYTE)'/') {
        DWORD qpos = uri_len;
        for (i = 0u; i < uri_len; i++) {
            if (uri[i] == (BYTE)'?') {
                qpos = i;
                break;
            }
            if (uri[i] == (BYTE)'#') {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
        }
        out->form = HTTP_URI_FORM_ORIGIN;
        out->path_off = 0u;
        out->path_len = qpos;
        if (qpos < uri_len) {
            out->query_off = qpos + 1u;
            out->query_len = uri_len - (qpos + 1u);
        }
        g_last_error = NO_ERROR;
        return NO_ERROR;
    }

    /* absolute-form: "http://host[:port][/path][?query]" */
    if ((uri_len >= 7u && http_cstr_eq_ci(uri, 7u, "http://")) ||
        (uri_len >= 8u && http_cstr_eq_ci(uri, 8u, "https://"))) {
        DWORD host_start, host_len, host_type, port = 0u;
        DWORD path_start, qpos;

        if (uri_len >= 8u && http_cstr_eq_ci(uri, 8u, "https://")) {
            out->scheme = HTTP_SCHEME_HTTPS;
            port = 443u;
            pos = 8u;
        } else {
            out->scheme = HTTP_SCHEME_HTTP;
            port = 80u;
            pos = 7u;
        }
        host_start = pos;
        if (pos < uri_len && uri[pos] == (BYTE)'[') {
            while (pos < uri_len && uri[pos] != (BYTE)']') {
                pos++;
            }
            if (pos >= uri_len) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
            pos++;
            host_len = pos - host_start;
        } else {
            while (pos < uri_len && uri[pos] != (BYTE)':' &&
                   uri[pos] != (BYTE)'/' && uri[pos] != (BYTE)'?') {
                pos++;
            }
            host_len = pos - host_start;
        }
        host_type = http_classify_host(uri + host_start, host_len, FALSE);
        if (host_type == HTTP_HOST_INVALID) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        if (pos < uri_len && uri[pos] == (BYTE)':') {
            DWORD port_start = pos + 1u;
            pos = port_start;
            while (pos < uri_len && uri[pos] != (BYTE)'/' && uri[pos] != (BYTE)'?') {
                pos++;
            }
            if (!http_parse_port_digits(uri + port_start, pos - port_start, &port)) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
        }
        path_start = pos;
        qpos = uri_len;
        for (i = path_start; i < uri_len; i++) {
            if (uri[i] == (BYTE)'?') {
                qpos = i;
                break;
            }
            if (uri[i] == (BYTE)'#') {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
        }
        out->form = HTTP_URI_FORM_ABSOLUTE;
        out->host_type = host_type;
        out->port = port;
        out->host_off = host_start;
        out->host_len = host_len;
        out->path_off = path_start;
        out->path_len = qpos - path_start;
        if (qpos < uri_len) {
            out->query_off = qpos + 1u;
            out->query_len = uri_len - (qpos + 1u);
        }
        g_last_error = NO_ERROR;
        return NO_ERROR;
    }

    /* authority-form: "host:port" (used by CONNECT) */
    {
        DWORD host_start = 0u, host_len, host_type, port = 0u;
        if (uri[0] == (BYTE)'[') {
            while (pos < uri_len && uri[pos] != (BYTE)']') {
                pos++;
            }
            if (pos >= uri_len) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
            pos++;
            host_len = pos - host_start;
        } else {
            while (pos < uri_len && uri[pos] != (BYTE)':') {
                pos++;
            }
            host_len = pos - host_start;
        }
        if (pos >= uri_len || uri[pos] != (BYTE)':') {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        host_type = http_classify_host(uri + host_start, host_len, FALSE);
        if (host_type == HTTP_HOST_INVALID) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        pos++;
        if (!http_parse_port_digits(uri + pos, uri_len - pos, &port)) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        out->form = HTTP_URI_FORM_AUTHORITY;
        out->host_type = host_type;
        out->port = port;
        out->host_off = host_start;
        out->host_len = host_len;
        g_last_error = NO_ERROR;
        return NO_ERROR;
    }
}

/* ---- Internal pool lookup helpers ---- */

static HTTP_SESSION_SLOT *http_find_session(HTTP_SERVER_SESSION_ID id) {
    DWORD i;
    if (id == 0ULL) {
        return NULL;
    }
    for (i = 0u; i < HTTP_MAX_SESSIONS; i++) {
        if (g_sessions[i].in_use && g_sessions[i].id == id) {
            return &g_sessions[i];
        }
    }
    return NULL;
}

static HTTP_URL_GROUP_SLOT *http_find_group(HTTP_URL_GROUP_ID id) {
    DWORD i;
    if (id == 0ULL) {
        return NULL;
    }
    for (i = 0u; i < HTTP_MAX_URL_GROUPS; i++) {
        if (g_groups[i].in_use && g_groups[i].id == id) {
            return &g_groups[i];
        }
    }
    return NULL;
}

static HTTP_QUEUE_SLOT *http_find_queue(DWORD handle) {
    DWORD i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < HTTP_MAX_REQUEST_QUEUES; i++) {
        if (g_queues[i].in_use && g_queues[i].handle == handle) {
            return &g_queues[i];
        }
    }
    return NULL;
}

static void http_remove_bindings_for_group(HTTP_URL_GROUP_ID group_id) {
    DWORD i;
    for (i = 0u; i < HTTP_MAX_URL_BINDINGS; i++) {
        if (g_bindings[i].in_use && g_bindings[i].group_id == group_id) {
            http_memset(&g_bindings[i], 0, (DWORD)sizeof(g_bindings[i]));
        }
    }
}

/* ---- ServerSession / UrlGroup / RequestQueue exports ---- */

WASM_EXPORT DWORD HttpCreateServerSession(WORD major, WORD minor,
                                          HTTP_SERVER_SESSION_ID *out_id) {
    DWORD i;
    if (!out_id) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    *out_id = 0ULL;
    if (!http_version_supported(major, minor)) {
        g_last_error = ERROR_REVISION_MISMATCH;
        return ERROR_REVISION_MISMATCH;
    }
    for (i = 0u; i < HTTP_MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use) {
            g_sessions[i].in_use = TRUE;
            g_sessions[i].major = major;
            g_sessions[i].minor = minor;
            g_sessions[i].id = g_next_session_id++;
            *out_id = g_sessions[i].id;
            g_last_error = NO_ERROR;
            return NO_ERROR;
        }
    }
    g_last_error = ERROR_TOO_MANY_OPEN_FILES;
    return ERROR_TOO_MANY_OPEN_FILES;
}

WASM_EXPORT DWORD HttpCloseServerSession(HTTP_SERVER_SESSION_ID session_id) {
    HTTP_SESSION_SLOT *s = http_find_session(session_id);
    DWORD i;
    if (!s) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < HTTP_MAX_URL_GROUPS; i++) {
        if (g_groups[i].in_use && g_groups[i].session_id == session_id) {
            http_remove_bindings_for_group(g_groups[i].id);
            http_memset(&g_groups[i], 0, (DWORD)sizeof(g_groups[i]));
        }
    }
    http_memset(s, 0, (DWORD)sizeof(*s));
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpCreateUrlGroup(HTTP_SERVER_SESSION_ID session_id,
                                     HTTP_URL_GROUP_ID *out_group_id) {
    DWORD i;
    if (!out_group_id) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    *out_group_id = 0ULL;
    if (!http_find_session(session_id)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < HTTP_MAX_URL_GROUPS; i++) {
        if (!g_groups[i].in_use) {
            g_groups[i].in_use = TRUE;
            g_groups[i].enabled_state = HTTP_ENABLED_STATE_ACTIVE;
            g_groups[i].queue_handle = 0u;
            /* Default HTTP.sys timeouts in seconds. */
            g_groups[i].entity_body_timeout = 120u;
            g_groups[i].drain_timeout = 120u;
            g_groups[i].request_queue_timeout = 120u;
            g_groups[i].idle_connection_timeout = 120u;
            g_groups[i].header_wait_timeout = 120u;
            g_groups[i].session_id = session_id;
            g_groups[i].id = g_next_group_id++;
            *out_group_id = g_groups[i].id;
            g_last_error = NO_ERROR;
            return NO_ERROR;
        }
    }
    g_last_error = ERROR_TOO_MANY_OPEN_FILES;
    return ERROR_TOO_MANY_OPEN_FILES;
}

WASM_EXPORT DWORD HttpCloseUrlGroup(HTTP_URL_GROUP_ID group_id) {
    HTTP_URL_GROUP_SLOT *g = http_find_group(group_id);
    if (!g) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    http_remove_bindings_for_group(group_id);
    http_memset(g, 0, (DWORD)sizeof(*g));
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpSetUrlGroupState(HTTP_URL_GROUP_ID group_id,
                                       DWORD enabled_state) {
    HTTP_URL_GROUP_SLOT *g = http_find_group(group_id);
    if (!g) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (enabled_state != HTTP_ENABLED_STATE_ACTIVE &&
        enabled_state != HTTP_ENABLED_STATE_INACTIVE) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    g->enabled_state = enabled_state;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpGetUrlGroupState(HTTP_URL_GROUP_ID group_id,
                                       DWORD *out_state) {
    HTTP_URL_GROUP_SLOT *g = http_find_group(group_id);
    if (!g || !out_state) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    *out_state = g->enabled_state;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpSetUrlGroupPropertyQueue(HTTP_URL_GROUP_ID group_id,
                                               DWORD queue_handle) {
    HTTP_URL_GROUP_SLOT *g = http_find_group(group_id);
    if (!g) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (queue_handle != 0u && !http_find_queue(queue_handle)) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    g->queue_handle = queue_handle;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpGetUrlGroupPropertyQueue(HTTP_URL_GROUP_ID group_id,
                                               DWORD *out_queue_handle) {
    HTTP_URL_GROUP_SLOT *g = http_find_group(group_id);
    if (!g || !out_queue_handle) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    *out_queue_handle = g->queue_handle;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpSetUrlGroupTimeout(HTTP_URL_GROUP_ID group_id,
                                         DWORD entity_body_sec,
                                         DWORD drain_sec,
                                         DWORD req_queue_sec,
                                         DWORD idle_conn_sec,
                                         DWORD header_wait_sec) {
    HTTP_URL_GROUP_SLOT *g = http_find_group(group_id);
    if (!g) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    g->entity_body_timeout = entity_body_sec;
    g->drain_timeout = drain_sec;
    g->request_queue_timeout = req_queue_sec;
    g->idle_connection_timeout = idle_conn_sec;
    g->header_wait_timeout = header_wait_sec;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpCreateRequestQueue(WORD major, WORD minor,
                                         const BYTE *name, DWORD name_len,
                                         DWORD flags,
                                         DWORD *out_queue_handle) {
    DWORD i;
    DWORD valid_flags = HTTP_CREATE_REQUEST_QUEUE_FLAG_OPEN_EXISTING |
                        HTTP_CREATE_REQUEST_QUEUE_FLAG_CONTROLLER;

    if (!out_queue_handle) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    *out_queue_handle = 0u;
    if (!http_version_supported(major, minor)) {
        g_last_error = ERROR_REVISION_MISMATCH;
        return ERROR_REVISION_MISMATCH;
    }
    if ((flags & ~valid_flags) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (name_len >= HTTP_MAX_QUEUE_NAME_LEN) {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }
    if (name && name_len > 0u) {
        for (i = 0u; i < HTTP_MAX_REQUEST_QUEUES; i++) {
            if (g_queues[i].in_use &&
                http_mem_eq_ci(g_queues[i].name, g_queues[i].name_len, name, name_len)) {
                if (flags & HTTP_CREATE_REQUEST_QUEUE_FLAG_OPEN_EXISTING) {
                    *out_queue_handle = g_queues[i].handle;
                    g_last_error = NO_ERROR;
                    return NO_ERROR;
                }
                g_last_error = ERROR_ALREADY_EXISTS;
                return ERROR_ALREADY_EXISTS;
            }
        }
        if (flags & HTTP_CREATE_REQUEST_QUEUE_FLAG_OPEN_EXISTING) {
            g_last_error = ERROR_FILE_NOT_FOUND;
            return ERROR_FILE_NOT_FOUND;
        }
    } else if (flags & HTTP_CREATE_REQUEST_QUEUE_FLAG_OPEN_EXISTING) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < HTTP_MAX_REQUEST_QUEUES; i++) {
        if (!g_queues[i].in_use) {
            g_queues[i].in_use = TRUE;
            g_queues[i].handle = g_next_queue_handle++;
            g_queues[i].flags = flags;
            g_queues[i].name_len = name ? name_len : 0u;
            if (name && name_len > 0u) {
                http_memcpy(g_queues[i].name, name, name_len);
            }
            *out_queue_handle = g_queues[i].handle;
            g_last_error = NO_ERROR;
            return NO_ERROR;
        }
    }
    g_last_error = ERROR_TOO_MANY_OPEN_FILES;
    return ERROR_TOO_MANY_OPEN_FILES;
}

WASM_EXPORT DWORD HttpCloseRequestQueue(DWORD queue_handle) {
    HTTP_QUEUE_SLOT *q = http_find_queue(queue_handle);
    DWORD i;
    if (!q) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    for (i = 0u; i < HTTP_MAX_URL_GROUPS; i++) {
        if (g_groups[i].in_use && g_groups[i].queue_handle == queue_handle) {
            g_groups[i].queue_handle = 0u;
        }
    }
    for (i = 0u; i < HTTP_MAX_QUEUED_SLOTS; i++) {
        if (g_req_slots[i].in_use && g_req_slots[i].queue_handle == queue_handle) {
            http_memset(&g_req_slots[i], 0, (DWORD)sizeof(g_req_slots[i]));
        }
    }
    http_memset(q, 0, (DWORD)sizeof(*q));
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpGetSessionCount(void) {
    DWORD i, n = 0u;
    for (i = 0u; i < HTTP_MAX_SESSIONS; i++) {
        if (g_sessions[i].in_use) n++;
    }
    return n;
}

WASM_EXPORT DWORD HttpGetUrlGroupCount(void) {
    DWORD i, n = 0u;
    for (i = 0u; i < HTTP_MAX_URL_GROUPS; i++) {
        if (g_groups[i].in_use) n++;
    }
    return n;
}

WASM_EXPORT DWORD HttpGetRequestQueueCount(void) {
    DWORD i, n = 0u;
    for (i = 0u; i < HTTP_MAX_REQUEST_QUEUES; i++) {
        if (g_queues[i].in_use) n++;
    }
    return n;
}

WASM_EXPORT DWORD HttpGetUrlBindingCount(void) {
    DWORD i, n = 0u;
    for (i = 0u; i < HTTP_MAX_URL_BINDINGS; i++) {
        if (g_bindings[i].in_use) n++;
    }
    return n;
}

/* ---- URL registration, conflict detection, and longest-prefix routing ---- */

WASM_EXPORT DWORD HttpAddUrlToUrlGroup(HTTP_URL_GROUP_ID group_id,
                                       const BYTE *url, DWORD url_len,
                                       HTTP_URL_CONTEXT url_context) {
    HTTP_PARSED_URL_PREFIX p;
    BYTE norm[HTTP_MAX_URL_LEN];
    DWORD norm_len = 0u;
    DWORD i;
    DWORD free_idx = HTTP_MAX_URL_BINDINGS;
    DWORD err;

    if (!http_find_group(group_id)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    err = HttpParseUrlPrefixA(url, url_len, &p);
    if (err != NO_ERROR) {
        return err;
    }
    err = http_build_normalized_prefix(url, url_len, &p,
                                       norm, HTTP_MAX_URL_LEN, &norm_len);
    if (err != NO_ERROR) {
        g_last_error = err;
        return err;
    }

    for (i = 0u; i < HTTP_MAX_URL_BINDINGS; i++) {
        if (g_bindings[i].in_use) {
            if (http_mem_eq_cs(g_bindings[i].full, g_bindings[i].full_len,
                               norm, norm_len)) {
                g_last_error = ERROR_ALREADY_EXISTS;
                return ERROR_ALREADY_EXISTS;
            }
        } else if (free_idx == HTTP_MAX_URL_BINDINGS) {
            free_idx = i;
        }
    }

    if (free_idx == HTTP_MAX_URL_BINDINGS) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    {
        HTTP_URL_BINDING_SLOT *b = &g_bindings[free_idx];
        http_memset(b, 0, (DWORD)sizeof(*b));
        b->in_use = TRUE;
        b->scheme = p.scheme;
        b->host_type = p.host_type;
        b->port = p.port;
        b->host_len = p.host_len;
        b->path_len = p.path_len;
        b->full_len = norm_len;
        b->group_id = group_id;
        b->url_context = url_context;
        for (i = 0u; i < p.host_len; i++) {
            b->host[i] = http_to_lower(url[p.host_off + i]);
        }
        http_memcpy(b->path, url + p.path_off, p.path_len);
        http_memcpy(b->full, norm, norm_len);
    }

    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpRemoveUrlFromUrlGroup(HTTP_URL_GROUP_ID group_id,
                                            const BYTE *url, DWORD url_len,
                                            DWORD flags) {
    BYTE norm[HTTP_MAX_URL_LEN];
    DWORD norm_len = 0u;
    DWORD i;
    DWORD err;

    if (!http_find_group(group_id)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if ((flags & ~HTTP_URL_FLAG_REMOVE_ALL) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (flags & HTTP_URL_FLAG_REMOVE_ALL) {
        http_remove_bindings_for_group(group_id);
        g_last_error = NO_ERROR;
        return NO_ERROR;
    }
    err = HttpNormalizeUrlPrefixA(url, url_len, norm, HTTP_MAX_URL_LEN, &norm_len);
    if (err != NO_ERROR) {
        return err;
    }
    for (i = 0u; i < HTTP_MAX_URL_BINDINGS; i++) {
        if (g_bindings[i].in_use &&
            g_bindings[i].group_id == group_id &&
            http_mem_eq_cs(g_bindings[i].full, g_bindings[i].full_len,
                           norm, norm_len)) {
            http_memset(&g_bindings[i], 0, (DWORD)sizeof(g_bindings[i]));
            g_last_error = NO_ERROR;
            return NO_ERROR;
        }
    }
    g_last_error = ERROR_FILE_NOT_FOUND;
    return ERROR_FILE_NOT_FOUND;
}

static BOOL http_path_matches_prefix(const BYTE *prefix, DWORD prefix_len,
                                     const BYTE *req_path, DWORD req_len) {
    DWORD i;
    if (prefix_len == 0u || req_len < prefix_len) {
        return FALSE;
    }
    for (i = 0u; i < prefix_len; i++) {
        if (prefix[i] != req_path[i]) {
            return FALSE;
        }
    }
    /* Binding prefixes always end with '/', so prefix match is segment-safe. */
    return prefix[prefix_len - 1u] == (BYTE)'/';
}

/*
 * HTTP.sys routing precedence:
 *   1. Scheme and port must match exactly.
 *   2. Host tier:
 *        Strong wildcard '+'  (HTTP_MATCH_TIER_STRONG = 3)
 *      > Explicit host / IP   (HTTP_MATCH_TIER_EXPLICIT = 2)
 *      > Weak wildcard '*'    (HTTP_MATCH_TIER_WEAK = 1)
 *   3. Within the same tier, longest matching path prefix wins.
 */
WASM_EXPORT DWORD HttpMatchUrlA(DWORD scheme,
                                const BYTE *host, DWORD host_len,
                                DWORD port,
                                const BYTE *path, DWORD path_len,
                                HTTP_MATCH_RESULT *out) {
    DWORD i;
    DWORD best_tier = HTTP_MATCH_TIER_NONE;
    DWORD best_len = 0u;
    DWORD best_idx = HTTP_MAX_URL_BINDINGS;
    DWORD best_queue = 0u;
    HTTP_URL_GROUP_ID best_group = 0ULL;
    HTTP_URL_CONTEXT best_ctx = 0ULL;

    if (!out || !host || host_len == 0u || !path || path_len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (scheme != HTTP_SCHEME_HTTP && scheme != HTTP_SCHEME_HTTPS) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (port == 0u || port > 65535u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    http_memset(out, 0, (DWORD)sizeof(*out));

    for (i = 0u; i < HTTP_MAX_URL_BINDINGS; i++) {
        const HTTP_URL_BINDING_SLOT *b = &g_bindings[i];
        HTTP_URL_GROUP_SLOT *g;
        DWORD tier = HTTP_MATCH_TIER_NONE;

        if (!b->in_use) {
            continue;
        }
        if (b->scheme != scheme || b->port != port) {
            continue;
        }
        g = http_find_group(b->group_id);
        if (!g || g->enabled_state != HTTP_ENABLED_STATE_ACTIVE) {
            continue;
        }

        if (b->host_type == HTTP_HOST_STRONG_WILDCARD) {
            tier = HTTP_MATCH_TIER_STRONG;
        } else if (b->host_type == HTTP_HOST_WEAK_WILDCARD) {
            tier = HTTP_MATCH_TIER_WEAK;
        } else {
            if (http_mem_eq_ci(b->host, b->host_len, host, host_len)) {
                tier = HTTP_MATCH_TIER_EXPLICIT;
            }
        }
        if (tier == HTTP_MATCH_TIER_NONE) {
            continue;
        }
        if (!http_path_matches_prefix(b->path, b->path_len, path, path_len)) {
            continue;
        }

        if (tier > best_tier ||
            (tier == best_tier && b->path_len > best_len)) {
            best_tier = tier;
            best_len = b->path_len;
            best_idx = i;
            best_queue = g->queue_handle;
            best_group = b->group_id;
            best_ctx = b->url_context;
        }
    }

    if (best_idx == HTTP_MAX_URL_BINDINGS) {
        g_last_error = ERROR_NOT_FOUND;
        return ERROR_NOT_FOUND;
    }

    out->matched = 1u;
    out->match_tier = best_tier;
    out->matched_prefix_len = best_len;
    out->binding_index = best_idx;
    out->queue_handle = best_queue;
    out->group_id = best_group;
    out->url_context = best_ctx;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpMatchRequestUrlA(const BYTE *full_url, DWORD full_url_len,
                                       HTTP_MATCH_RESULT *out) {
    HTTP_PARSED_REQUEST_URI uri;
    const BYTE *path_ptr;
    DWORD path_len;
    BYTE root_slash = (BYTE)'/';
    DWORD err;

    err = HttpParseRequestUriA(full_url, full_url_len, &uri);
    if (err != NO_ERROR) {
        return err;
    }
    if (uri.form != HTTP_URI_FORM_ABSOLUTE) {
        g_last_error = ERROR_INVALID_NAME;
        return ERROR_INVALID_NAME;
    }
    if (uri.path_len == 0u) {
        path_ptr = &root_slash;
        path_len = 1u;
    } else {
        path_ptr = full_url + uri.path_off;
        path_len = uri.path_len;
    }
    return HttpMatchUrlA(uri.scheme,
                         full_url + uri.host_off, uri.host_len,
                         uri.port,
                         path_ptr, path_len,
                         out);
}

/* ---- Known header ID table exports ---- */

WASM_EXPORT DWORD HttpGetRequestHeaderIdA(const BYTE *name, DWORD name_len) {
    DWORD i;
    if (!name || name_len == 0u) {
        return HTTP_HEADER_UNKNOWN;
    }
    for (i = 0u; i < HTTP_HEADER_REQUEST_MAX; i++) {
        if (http_cstr_eq_ci(name, name_len, g_request_header_names[i])) {
            return i;
        }
    }
    return HTTP_HEADER_UNKNOWN;
}

WASM_EXPORT DWORD HttpGetResponseHeaderIdA(const BYTE *name, DWORD name_len) {
    DWORD i;
    if (!name || name_len == 0u) {
        return HTTP_HEADER_UNKNOWN;
    }
    for (i = 0u; i < HTTP_HEADER_COMMON_COUNT; i++) {
        if (http_cstr_eq_ci(name, name_len, g_request_header_names[i])) {
            return i;
        }
    }
    for (i = 0u; i < 10u; i++) {
        if (http_cstr_eq_ci(name, name_len, g_response_header_names[i])) {
            return HTTP_HEADER_COMMON_COUNT + i;
        }
    }
    return HTTP_HEADER_UNKNOWN;
}

WASM_EXPORT DWORD HttpGetRequestHeaderNameA(DWORD header_id, BYTE *out_buf,
                                            DWORD out_cap, DWORD *out_len) {
    if (header_id >= HTTP_HEADER_REQUEST_MAX) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    return http_copy_cstr_out(g_request_header_names[header_id],
                              out_buf, out_cap, out_len);
}

WASM_EXPORT DWORD HttpGetResponseHeaderNameA(DWORD header_id, BYTE *out_buf,
                                             DWORD out_cap, DWORD *out_len) {
    if (header_id >= HTTP_HEADER_RESPONSE_MAX) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (header_id < HTTP_HEADER_COMMON_COUNT) {
        return http_copy_cstr_out(g_request_header_names[header_id],
                                  out_buf, out_cap, out_len);
    }
    return http_copy_cstr_out(g_response_header_names[header_id - HTTP_HEADER_COMMON_COUNT],
                              out_buf, out_cap, out_len);
}

WASM_EXPORT BOOL HttpIsKnownHeaderId(BOOL is_response, DWORD header_id) {
    if (is_response) {
        return header_id < HTTP_HEADER_RESPONSE_MAX;
    }
    return header_id < HTTP_HEADER_REQUEST_MAX;
}

/* ---- HTTP_VERB exports ---- */

WASM_EXPORT DWORD HttpParseVerbA(const BYTE *verb, DWORD verb_len) {
    DWORD i;
    if (!verb || verb_len == 0u) {
        return HTTP_VERB_INVALID;
    }
    for (i = 0u; i < verb_len; i++) {
        if (!http_is_tchar(verb[i])) {
            return HTTP_VERB_INVALID;
        }
    }
    for (i = HTTP_VERB_OPTIONS; i < HTTP_VERB_MAXIMUM; i++) {
        if (http_cstr_eq_cs(verb, verb_len, g_verb_names[i])) {
            return i;
        }
    }
    return HTTP_VERB_UNKNOWN;
}

WASM_EXPORT DWORD HttpGetVerbNameA(DWORD verb_id, BYTE *out_buf,
                                   DWORD out_cap, DWORD *out_len) {
    if (verb_id < HTTP_VERB_OPTIONS || verb_id >= HTTP_VERB_MAXIMUM) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    return http_copy_cstr_out(g_verb_names[verb_id], out_buf, out_cap, out_len);
}

/* ---- HTTP/1.1 parsing & validation exports (RFC 9110 / RFC 9112) ---- */

WASM_EXPORT DWORD HttpValidateContentLengthA(const BYTE *val, DWORD val_len,
                                             ULONGLONG *out_len) {
    DWORD i;
    ULONGLONG acc = 0ULL;
    ULONGLONG max_div10 = 1844674407370955161ULL;

    if (!val || !out_len || val_len == 0u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    for (i = 0u; i < val_len; i++) {
        ULONGLONG d;
        if (!http_is_digit(val[i])) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        d = (ULONGLONG)(val[i] - (BYTE)'0');
        if (acc > max_div10 || (acc == max_div10 && d > 5ULL)) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        acc = acc * 10ULL + d;
    }
    *out_len = acc;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

static BOOL http_find_line_end(const BYTE *buf, DWORD len,
                               DWORD *out_line_len, DWORD *out_consumed) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        if (buf[i] == (BYTE)'\r') {
            if (i + 1u < len && buf[i + 1u] == (BYTE)'\n') {
                *out_line_len = i;
                *out_consumed = i + 2u;
                return TRUE;
            }
            /* Bare CR without LF is invalid. */
            return FALSE;
        }
        if (buf[i] == (BYTE)'\n') {
            *out_line_len = i;
            *out_consumed = i + 1u;
            return TRUE;
        }
    }
    /* Single line with no trailing newline. */
    *out_line_len = len;
    *out_consumed = len;
    return TRUE;
}

static BOOL http_parse_version(const BYTE *s, DWORD len,
                               DWORD *out_major, DWORD *out_minor) {
    if (len != 8u) {
        return FALSE;
    }
    if (!http_cstr_eq_cs(s, 5u, "HTTP/")) {
        return FALSE;
    }
    if (!http_is_digit(s[5]) || s[6] != (BYTE)'.' || !http_is_digit(s[7])) {
        return FALSE;
    }
    *out_major = (DWORD)(s[5] - (BYTE)'0');
    *out_minor = (DWORD)(s[7] - (BYTE)'0');
    return TRUE;
}

WASM_EXPORT DWORD HttpParseRequestLineA(const BYTE *buf, DWORD len,
                                        HTTP_REQUEST_LINE_INFO *out) {
    DWORD line_len = 0u, consumed = 0u;
    DWORD sp1 = 0u, sp2 = 0u;
    DWORD verb_id;
    DWORD major = 0u, minor = 0u;
    DWORD i;

    if (!buf || !out || len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    http_memset(out, 0, (DWORD)sizeof(*out));

    if (!http_find_line_end(buf, len, &line_len, &consumed)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if (line_len < 12u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    /* Method SP request-target SP HTTP/major.minor */
    while (sp1 < line_len && buf[sp1] != (BYTE)' ') {
        sp1++;
    }
    if (sp1 == 0u || sp1 >= line_len) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    verb_id = HttpParseVerbA(buf, sp1);
    if (verb_id == HTTP_VERB_INVALID) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    sp2 = sp1 + 1u;
    while (sp2 < line_len && buf[sp2] != (BYTE)' ') {
        if (buf[sp2] < 0x21u || buf[sp2] == 0x7Fu) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        sp2++;
    }
    if (sp2 <= sp1 + 1u || sp2 >= line_len) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    /* Reject extra spaces in version field. */
    for (i = sp2 + 1u; i < line_len; i++) {
        if (buf[i] == (BYTE)' ') {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
    }
    if (!http_parse_version(buf + sp2 + 1u, line_len - (sp2 + 1u),
                            &major, &minor)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    out->method_off = 0u;
    out->method_len = sp1;
    out->verb_id = verb_id;
    out->target_off = sp1 + 1u;
    out->target_len = sp2 - (sp1 + 1u);
    out->major = major;
    out->minor = minor;
    out->consumed = consumed;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpParseStatusLineA(const BYTE *buf, DWORD len,
                                       HTTP_STATUS_LINE_INFO *out) {
    DWORD line_len = 0u, consumed = 0u;
    DWORD major = 0u, minor = 0u;
    DWORD code;
    DWORD reason_off, reason_len;

    if (!buf || !out || len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    http_memset(out, 0, (DWORD)sizeof(*out));

    if (!http_find_line_end(buf, len, &line_len, &consumed)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    /* Minimum: "HTTP/1.1 200" (12 chars) or "HTTP/1.1 200 OK" */
    if (line_len < 12u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if (!http_parse_version(buf, 8u, &major, &minor)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if (buf[8] != (BYTE)' ') {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if (!http_is_digit(buf[9]) || !http_is_digit(buf[10]) || !http_is_digit(buf[11])) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    code = (DWORD)(buf[9] - (BYTE)'0') * 100u +
           (DWORD)(buf[10] - (BYTE)'0') * 10u +
           (DWORD)(buf[11] - (BYTE)'0');
    if (code < 100u || code > 599u) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    if (line_len == 12u) {
        reason_off = 12u;
        reason_len = 0u;
    } else if (buf[12] == (BYTE)' ') {
        reason_off = 13u;
        reason_len = line_len - 13u;
    } else {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    out->major = major;
    out->minor = minor;
    out->status_code = code;
    out->reason_off = reason_off;
    out->reason_len = reason_len;
    out->consumed = consumed;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpParseHeaderBlockA(const BYTE *buf, DWORD len,
                                        BOOL is_response,
                                        HTTP_HEADER_ENTRY *entries,
                                        DWORD max_entries,
                                        DWORD *out_count,
                                        DWORD *out_body_off) {
    DWORD pos = 0u;
    DWORD count = 0u;

    if (!buf || !out_count || !out_body_off) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    *out_count = 0u;
    *out_body_off = 0u;

    while (pos < len) {
        DWORD line_len = 0u;
        DWORD consumed = 0u;
        DWORD colon = 0u;
        DWORD i;
        DWORD val_start, val_end;

        if (buf[pos] == (BYTE)'\r') {
            if (pos + 1u < len && buf[pos + 1u] == (BYTE)'\n') {
                *out_count = count;
                *out_body_off = pos + 2u;
                g_last_error = NO_ERROR;
                return NO_ERROR;
            }
            g_last_error = ERROR_MORE_DATA;
            return ERROR_MORE_DATA;
        }
        if (buf[pos] == (BYTE)'\n') {
            *out_count = count;
            *out_body_off = pos + 1u;
            g_last_error = NO_ERROR;
            return NO_ERROR;
        }

        if (!http_find_line_end(buf + pos, len - pos, &line_len, &consumed)) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        /* Reject missing line terminator in header block. */
        if (consumed == line_len) {
            g_last_error = ERROR_MORE_DATA;
            return ERROR_MORE_DATA;
        }
        /* Reject obs-fold (line starting with SP or HTAB). */
        if (http_is_ows(buf[pos])) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }

        while (colon < line_len && buf[pos + colon] != (BYTE)':') {
            if (!http_is_tchar(buf[pos + colon])) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
            colon++;
        }
        if (colon == 0u || colon >= line_len) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }

        val_start = colon + 1u;
        while (val_start < line_len && http_is_ows(buf[pos + val_start])) {
            val_start++;
        }
        val_end = line_len;
        while (val_end > val_start && http_is_ows(buf[pos + val_end - 1u])) {
            val_end--;
        }
        for (i = val_start; i < val_end; i++) {
            BYTE c = buf[pos + i];
            if ((c < 0x20u && c != (BYTE)'\t') || c == 0x7Fu) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
        }

        if (entries) {
            if (count >= max_entries) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return ERROR_INSUFFICIENT_BUFFER;
            }
            entries[count].name_off = pos;
            entries[count].name_len = colon;
            entries[count].value_off = pos + val_start;
            entries[count].value_len = val_end - val_start;
            entries[count].header_id = is_response
                ? HttpGetResponseHeaderIdA(buf + pos, colon)
                : HttpGetRequestHeaderIdA(buf + pos, colon);
        }
        count++;
        pos += consumed;
    }

    g_last_error = ERROR_MORE_DATA;
    return ERROR_MORE_DATA;
}

WASM_EXPORT DWORD HttpParseRequestHeadA(const BYTE *buf, DWORD len,
                                        HTTP_PARSED_REQUEST *out) {
    HTTP_REQUEST_LINE_INFO rline;
    HTTP_HEADER_ENTRY entries[64];
    DWORD count = 0u;
    DWORD hdr_body_off = 0u;
    DWORD err;
    DWORD i;

    if (!buf || !out || len == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    http_memset(out, 0, (DWORD)sizeof(*out));

    err = HttpParseRequestLineA(buf, len, &rline);
    if (err != NO_ERROR) {
        return err;
    }
    if (rline.consumed >= len) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }

    err = HttpParseHeaderBlockA(buf + rline.consumed, len - rline.consumed,
                                FALSE, entries, 64u, &count, &hdr_body_off);
    if (err != NO_ERROR) {
        return err;
    }

    out->verb_id = rline.verb_id;
    out->major = rline.major;
    out->minor = rline.minor;
    out->target_off = rline.target_off;
    out->target_len = rline.target_len;
    out->header_count = count;
    out->body_off = rline.consumed + hdr_body_off;

    /* Default persistence: HTTP/1.1 keeps alive unless Connection: close. */
    if (rline.major == 1u && rline.minor >= 1u) {
        out->flags |= HTTP_REQ_FLAG_KEEP_ALIVE;
    }

    for (i = 0u; i < count; i++) {
        const BYTE *val = buf + rline.consumed + entries[i].value_off;
        DWORD vlen = entries[i].value_len;
        DWORD hid = entries[i].header_id;

        if (hid == 28u) { /* Host */
            if (out->flags & HTTP_REQ_FLAG_HAS_HOST) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
            out->flags |= HTTP_REQ_FLAG_HAS_HOST;
            out->host_off = rline.consumed + entries[i].value_off;
            out->host_len = vlen;
        } else if (hid == 11u) { /* Content-Length */
            ULONGLONG cl = 0ULL;
            if (HttpValidateContentLengthA(val, vlen, &cl) != NO_ERROR) {
                return ERROR_INVALID_DATA;
            }
            if ((out->flags & HTTP_REQ_FLAG_HAS_CTLEN) &&
                out->content_length != cl) {
                g_last_error = ERROR_INVALID_DATA;
                return ERROR_INVALID_DATA;
            }
            out->flags |= HTTP_REQ_FLAG_HAS_CTLEN;
            out->content_length = cl;
        } else if (hid == 6u) { /* Transfer-Encoding */
            if (http_cstr_eq_ci(val, vlen, "chunked")) {
                out->flags |= HTTP_REQ_FLAG_CHUNKED;
            }
        } else if (hid == 1u) { /* Connection */
            if (http_cstr_eq_ci(val, vlen, "close")) {
                out->flags |= HTTP_REQ_FLAG_CLOSE;
                out->flags &= ~HTTP_REQ_FLAG_KEEP_ALIVE;
            } else if (http_cstr_eq_ci(val, vlen, "keep-alive")) {
                out->flags |= HTTP_REQ_FLAG_KEEP_ALIVE;
                out->flags &= ~HTTP_REQ_FLAG_CLOSE;
            }
        }
    }

    /* RFC 9112 section 3.2: HTTP/1.1 requests must include a Host header. */
    if (out->major == 1u && out->minor >= 1u &&
        !(out->flags & HTTP_REQ_FLAG_HAS_HOST)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    /* Reject conflicting Transfer-Encoding + Content-Length. */
    if ((out->flags & HTTP_REQ_FLAG_CHUNKED) &&
        (out->flags & HTTP_REQ_FLAG_HAS_CTLEN)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    g_last_error = NO_ERROR;
    return NO_ERROR;
}

/* ---- Status reason phrase table (RFC 9110) ---- */

static const char *http_status_reason_ptr(WORD status_code) {
    switch (status_code) {
        case 100u: return "Continue";
        case 101u: return "Switching Protocols";
        case 200u: return "OK";
        case 201u: return "Created";
        case 202u: return "Accepted";
        case 204u: return "No Content";
        case 206u: return "Partial Content";
        case 301u: return "Moved Permanently";
        case 302u: return "Found";
        case 304u: return "Not Modified";
        case 307u: return "Temporary Redirect";
        case 308u: return "Permanent Redirect";
        case 400u: return "Bad Request";
        case 401u: return "Unauthorized";
        case 403u: return "Forbidden";
        case 404u: return "Not Found";
        case 405u: return "Method Not Allowed";
        case 408u: return "Request Timeout";
        case 409u: return "Conflict";
        case 411u: return "Length Required";
        case 413u: return "Content Too Large";
        case 414u: return "URI Too Long";
        case 415u: return "Unsupported Media Type";
        case 429u: return "Too Many Requests";
        case 500u: return "Internal Server Error";
        case 501u: return "Not Implemented";
        case 502u: return "Bad Gateway";
        case 503u: return "Service Unavailable";
        case 504u: return "Gateway Timeout";
        case 505u: return "HTTP Version Not Supported";
        default:   return "Unknown";
    }
}

WASM_EXPORT DWORD HttpFormatStatusReasonA(WORD status_code, BYTE *out_buf,
                                          DWORD out_cap, DWORD *out_len) {
    return http_copy_cstr_out(http_status_reason_ptr(status_code),
                              out_buf, out_cap, out_len);
}

/* ---- HTTP/1.1 request & response framing / serialization ---- */

WASM_EXPORT DWORD HttpFormatRequestA(DWORD verb_id,
                                     const BYTE *target, DWORD target_len,
                                     const BYTE *host, DWORD host_len,
                                     const BYTE *content_type, DWORD ct_len,
                                     const BYTE *body, DWORD body_len,
                                     BYTE *out_buf, DWORD out_cap,
                                     DWORD *out_len) {
    DWORD pos = 0u;
    const char *verb;

    if (!target || target_len == 0u || !host || host_len == 0u ||
        !out_buf || !out_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (verb_id < HTTP_VERB_OPTIONS || verb_id >= HTTP_VERB_MAXIMUM) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    verb = g_verb_names[verb_id];

    if (!http_append_cstr(out_buf, out_cap, &pos, verb) ||
        !http_append_cstr(out_buf, out_cap, &pos, " ") ||
        !http_append_bytes(out_buf, out_cap, &pos, target, target_len) ||
        !http_append_cstr(out_buf, out_cap, &pos, " HTTP/1.1\r\nHost: ") ||
        !http_append_bytes(out_buf, out_cap, &pos, host, host_len) ||
        !http_append_cstr(out_buf, out_cap, &pos, "\r\n")) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (content_type && ct_len > 0u) {
        if (!http_append_cstr(out_buf, out_cap, &pos, "Content-Type: ") ||
            !http_append_bytes(out_buf, out_cap, &pos, content_type, ct_len) ||
            !http_append_cstr(out_buf, out_cap, &pos, "\r\n")) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return ERROR_INSUFFICIENT_BUFFER;
        }
    }
    if (body_len > 0u || verb_id == HTTP_VERB_POST || verb_id == HTTP_VERB_PUT) {
        if (!http_append_cstr(out_buf, out_cap, &pos, "Content-Length: ") ||
            !http_append_u64(out_buf, out_cap, &pos, (ULONGLONG)body_len) ||
            !http_append_cstr(out_buf, out_cap, &pos, "\r\n")) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return ERROR_INSUFFICIENT_BUFFER;
        }
    }
    if (!http_append_cstr(out_buf, out_cap, &pos, "\r\n")) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (body_len > 0u) {
        if (!body || !http_append_bytes(out_buf, out_cap, &pos, body, body_len)) {
            g_last_error = body ? ERROR_INSUFFICIENT_BUFFER : ERROR_INVALID_PARAMETER;
            return g_last_error;
        }
    }

    *out_len = pos;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpFormatResponseA(WORD status_code,
                                      const BYTE *reason, DWORD reason_len,
                                      const BYTE *content_type, DWORD ct_len,
                                      const BYTE *body, DWORD body_len,
                                      BYTE *out_buf, DWORD out_cap,
                                      DWORD *out_len) {
    DWORD pos = 0u;

    if (!out_buf || !out_len || status_code < 100u || status_code > 599u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (!http_append_cstr(out_buf, out_cap, &pos, "HTTP/1.1 ") ||
        !http_append_u64(out_buf, out_cap, &pos, (ULONGLONG)status_code) ||
        !http_append_cstr(out_buf, out_cap, &pos, " ")) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (reason && reason_len > 0u) {
        if (!http_append_bytes(out_buf, out_cap, &pos, reason, reason_len)) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return ERROR_INSUFFICIENT_BUFFER;
        }
    } else {
        if (!http_append_cstr(out_buf, out_cap, &pos,
                              http_status_reason_ptr(status_code))) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return ERROR_INSUFFICIENT_BUFFER;
        }
    }
    if (!http_append_cstr(out_buf, out_cap, &pos, "\r\n")) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (content_type && ct_len > 0u) {
        if (!http_append_cstr(out_buf, out_cap, &pos, "Content-Type: ") ||
            !http_append_bytes(out_buf, out_cap, &pos, content_type, ct_len) ||
            !http_append_cstr(out_buf, out_cap, &pos, "\r\n")) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return ERROR_INSUFFICIENT_BUFFER;
        }
    }
    if (!http_append_cstr(out_buf, out_cap, &pos, "Content-Length: ") ||
        !http_append_u64(out_buf, out_cap, &pos, (ULONGLONG)body_len) ||
        !http_append_cstr(out_buf, out_cap, &pos, "\r\n\r\n")) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (body_len > 0u) {
        if (!body || !http_append_bytes(out_buf, out_cap, &pos, body, body_len)) {
            g_last_error = body ? ERROR_INSUFFICIENT_BUFFER : ERROR_INVALID_PARAMETER;
            return g_last_error;
        }
    }

    *out_len = pos;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

/* ---- Request Queue dispatch / receive / respond exports ---- */

WASM_EXPORT DWORD HttpDispatchRawRequestA(DWORD scheme, DWORD default_port,
                                          const BYTE *raw, DWORD raw_len,
                                          HTTP_REQUEST_ID *out_request_id,
                                          DWORD *out_queue_handle) {
    HTTP_PARSED_REQUEST req;
    HTTP_MATCH_RESULT match;
    const BYTE *host_hdr;
    DWORD host_hdr_len;
    DWORD host_len;
    DWORD port = default_port;
    const BYTE *target;
    DWORD target_len;
    DWORD path_len;
    DWORD i;
    DWORD free_idx = HTTP_MAX_QUEUED_SLOTS;
    DWORD err;

    if (!raw || raw_len == 0u || raw_len > HTTP_MAX_RAW_REQUEST_LEN ||
        !out_request_id || !out_queue_handle) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    *out_request_id = 0ULL;
    *out_queue_handle = 0u;

    err = HttpParseRequestHeadA(raw, raw_len, &req);
    if (err != NO_ERROR) {
        return err;
    }
    if (!(req.flags & HTTP_REQ_FLAG_HAS_HOST)) {
        g_last_error = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }

    /* Strip optional :port from Host header. */
    host_hdr = raw + req.host_off;
    host_hdr_len = req.host_len;
    host_len = host_hdr_len;
    if (host_hdr_len > 0u && host_hdr[0] == (BYTE)'[') {
        for (i = 0u; i < host_hdr_len; i++) {
            if (host_hdr[i] == (BYTE)']') {
                host_len = i + 1u;
                if (host_len < host_hdr_len && host_hdr[host_len] == (BYTE)':') {
                    if (!http_parse_port_digits(host_hdr + host_len + 1u,
                                                host_hdr_len - (host_len + 1u),
                                                &port)) {
                        g_last_error = ERROR_INVALID_DATA;
                        return ERROR_INVALID_DATA;
                    }
                }
                break;
            }
        }
    } else {
        for (i = 0u; i < host_hdr_len; i++) {
            if (host_hdr[i] == (BYTE)':') {
                host_len = i;
                if (!http_parse_port_digits(host_hdr + i + 1u,
                                            host_hdr_len - (i + 1u),
                                            &port)) {
                    g_last_error = ERROR_INVALID_DATA;
                    return ERROR_INVALID_DATA;
                }
                break;
            }
        }
    }
    if (port == 0u) {
        port = (scheme == HTTP_SCHEME_HTTPS) ? 443u : 80u;
    }

    /* Strip ?query from request target for prefix matching. */
    target = raw + req.target_off;
    target_len = req.target_len;
    path_len = target_len;
    for (i = 0u; i < target_len; i++) {
        if (target[i] == (BYTE)'?') {
            path_len = i;
            break;
        }
    }

    err = HttpMatchUrlA(scheme, host_hdr, host_len, port, target, path_len, &match);
    if (err != NO_ERROR) {
        return err;
    }
    if (match.queue_handle == 0u || !http_find_queue(match.queue_handle)) {
        g_last_error = ERROR_NOT_FOUND;
        return ERROR_NOT_FOUND;
    }

    for (i = 0u; i < HTTP_MAX_QUEUED_SLOTS; i++) {
        if (!g_req_slots[i].in_use) {
            free_idx = i;
            break;
        }
    }
    if (free_idx == HTTP_MAX_QUEUED_SLOTS) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    g_req_slots[free_idx].in_use = TRUE;
    g_req_slots[free_idx].queue_handle = match.queue_handle;
    g_req_slots[free_idx].verb_id = req.verb_id;
    g_req_slots[free_idx].raw_len = raw_len;
    g_req_slots[free_idx].request_id = g_next_request_id++;
    g_req_slots[free_idx].url_context = match.url_context;
    http_memcpy(g_req_slots[free_idx].raw, raw, raw_len);

    *out_request_id = g_req_slots[free_idx].request_id;
    *out_queue_handle = match.queue_handle;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpReceiveHttpRequestA(DWORD queue_handle,
                                          HTTP_REQUEST_ID *out_request_id,
                                          HTTP_URL_CONTEXT *out_url_context,
                                          DWORD *out_verb_id,
                                          BYTE *out_buf, DWORD out_cap,
                                          DWORD *out_len) {
    DWORD i;
    DWORD best_idx = HTTP_MAX_QUEUED_SLOTS;
    HTTP_REQUEST_ID oldest_id = 0xFFFFFFFFFFFFFFFFULL;

    if (!http_find_queue(queue_handle)) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (!out_request_id || !out_url_context || !out_verb_id || !out_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < HTTP_MAX_QUEUED_SLOTS; i++) {
        if (g_req_slots[i].in_use &&
            g_req_slots[i].queue_handle == queue_handle &&
            g_req_slots[i].request_id < oldest_id) {
            oldest_id = g_req_slots[i].request_id;
            best_idx = i;
        }
    }
    if (best_idx == HTTP_MAX_QUEUED_SLOTS) {
        g_last_error = ERROR_NO_MORE_ITEMS;
        return ERROR_NO_MORE_ITEMS;
    }

    *out_len = g_req_slots[best_idx].raw_len;
    if (!out_buf || out_cap < g_req_slots[best_idx].raw_len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }

    *out_request_id = g_req_slots[best_idx].request_id;
    *out_url_context = g_req_slots[best_idx].url_context;
    *out_verb_id = g_req_slots[best_idx].verb_id;
    http_memcpy(out_buf, g_req_slots[best_idx].raw, g_req_slots[best_idx].raw_len);
    http_memset(&g_req_slots[best_idx], 0, (DWORD)sizeof(g_req_slots[best_idx]));
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT DWORD HttpSendHttpResponseA(DWORD queue_handle,
                                        HTTP_REQUEST_ID request_id,
                                        WORD status_code,
                                        const BYTE *content_type, DWORD ct_len,
                                        const BYTE *body, DWORD body_len,
                                        BYTE *out_buf, DWORD out_cap,
                                        DWORD *out_len) {
    if (!http_find_queue(queue_handle)) {
        g_last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (request_id == 0ULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    return HttpFormatResponseA(status_code, NULL, 0u,
                               content_type, ct_len,
                               body, body_len,
                               out_buf, out_cap, out_len);
}
