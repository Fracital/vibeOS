/*
 * RFC 9110 / RFC 9112 HTTP/1.x wire-format request/response parser,
 * header table, chunked transfer-encoding codec, keep-alive decision
 * helper, smuggling/framing conflict validator, and status phrase table
 * ported to standalone wasm32 C.
 *
 * Backs:
 *   - winhttp.dll  (WinHttpSendRequest / WinHttpReceiveResponse / QueryHeaders)
 *   - wininet.dll  (HttpOpenRequest / HttpSendRequest / HttpQueryInfo)
 *   - httpapi.dll  (HttpReceiveHttpRequest / HttpSendHttpResponse)
 *
 * Verified specification origins:
 *   - RFC 9110 Section 5    : Field syntax (field-name, field-value, OWS)
 *   - RFC 9110 Section 5.6.2: Tokens (tchar)
 *   - RFC 9110 Section 9.1  : Request methods
 *   - RFC 9110 Section 15   : Status codes and reason phrases (1xx to 5xx)
 *   - RFC 9112 Section 2.2  : Message parsing (strict CRLF, no bare CR/LF)
 *   - RFC 9112 Section 3    : Request line (method SP target SP HTTP/1.x CRLF)
 *   - RFC 9112 Section 4    : Status line (HTTP/1.x SP code [SP reason] CRLF)
 *   - RFC 9112 Section 5    : Field line parsing (no space before ':', no obs-fold)
 *   - RFC 9112 Section 6.1  : Transfer-Encoding
 *   - RFC 9112 Section 6.3  : Message body length and CL/TE conflict checks
 *   - RFC 9112 Section 7.1  : Chunked transfer coding (hex size, ext, trailers)
 *   - RFC 9112 Section 9.3  : Persistence (keep-alive decision rules)
 *
 * Zero imports, static buffers, plain ASCII only.
 * All 8-bit character/byte parameters use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef int32_t  BOOL;

#define TRUE  1
#define FALSE 0

/* ---- Status / error codes ---- */

#define HTTP1_OK                   0
#define HTTP1_MORE                 1
#define HTTP1_DONE                 2

#define HTTP1_ERR_PARAM            (-1)
#define HTTP1_ERR_BUF_SMALL        (-2)
#define HTTP1_ERR_SYNTAX           (-3)
#define HTTP1_ERR_SMUGGLE          (-4)
#define HTTP1_ERR_VERSION          (-5)
#define HTTP1_ERR_STATUS           (-6)
#define HTTP1_ERR_TOO_MANY_HEADERS (-7)
#define HTTP1_ERR_CONFLICT         (-8)
#define HTTP1_ERR_CHUNK            (-9)
#define HTTP1_ERR_OVERFLOW         (-10)
#define HTTP1_ERR_NOT_FOUND        (-11)

/* ---- Framing modes ---- */

#define HTTP1_FRAMING_NONE         0
#define HTTP1_FRAMING_CL           1
#define HTTP1_FRAMING_CHUNKED      2

/* ---- Chunked decoder states ---- */

#define CHUNK_ST_SIZE              0u
#define CHUNK_ST_EXT               1u
#define CHUNK_ST_SIZE_LF           2u
#define CHUNK_ST_DATA              3u
#define CHUNK_ST_DATA_CR           4u
#define CHUNK_ST_DATA_LF           5u
#define CHUNK_ST_TRAILER           6u
#define CHUNK_ST_DONE              7u
#define CHUNK_ST_ERROR             8u

/* ---- Limits & static buffer capacities ---- */

#define HTTP1_MAX_HEADERS          128u
#define HTTP1_SCRATCH_SIZE         16384u
#define HTTP1_TRAILER_BUF_SIZE     8192u
#define HTTP1_MAX_CHUNK_EXT        4096u
#define HTTP1_MAX_MSG_LEN          65536u
#define HTTP1_MAX_UINT64           ((uint64_t)0xFFFFFFFFFFFFFFFFULL)

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void h1_memset(void *dst, BYTE val, DWORD len) {
    BYTE *p = (BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        p[i] = val;
        __asm__ volatile("" : : : "memory");
    }
}

INTERNAL void h1_memcpy(void *dst, const void *src, DWORD len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
        __asm__ volatile("" : : : "memory");
    }
}

INTERNAL BYTE h1_tolower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL INT h1_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (INT)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return (INT)(c - (BYTE)'a' + 10);
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return (INT)(c - (BYTE)'A' + 10);
    }
    return -1;
}

INTERNAL INT h1_cstr_len(const char *s) {
    INT n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL BOOL h1_eq_ci_cstr(const BYTE *buf, DWORD len, const char *lit) {
    DWORD i;
    for (i = 0; i < len; i++) {
        BYTE lc = (BYTE)lit[i];
        if (lc == 0u) {
            return FALSE;
        }
        if (h1_tolower(buf[i]) != h1_tolower(lc)) {
            return FALSE;
        }
    }
    return lit[len] == '\0' ? TRUE : FALSE;
}

INTERNAL BOOL h1_is_ows(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t') ? TRUE : FALSE;
}

/* ---- RFC 9110 character classification ---- */

WASM_EXPORT BOOL http1_is_tchar(BYTE c) {
    /* tchar = "!" / "#" / "$" / "%" / "&" / "'" / "*" / "+" / "-" / "." /
               "^" / "_" / "`" / "|" / "~" / DIGIT / ALPHA */
    if (c >= (BYTE)'a' && c <= (BYTE)'z') return TRUE;
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') return TRUE;
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return TRUE;
    switch (c) {
        case '!': case '#': case '$': case '%': case '&':
        case '\'': case '*': case '+': case '-': case '.':
        case '^': case '_': case '`': case '|': case '~':
            return TRUE;
        default:
            return FALSE;
    }
}

WASM_EXPORT BOOL http1_is_token(const BYTE *buf, DWORD len) {
    DWORD i;
    if (buf == NULL || len == 0u) {
        return FALSE;
    }
    for (i = 0; i < len; i++) {
        if (!http1_is_tchar(buf[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL http1_is_valid_header_name(const BYTE *name, DWORD len) {
    return http1_is_token(name, len);
}

WASM_EXPORT BOOL http1_is_valid_header_value(const BYTE *val, DWORD len) {
    /* Reject NUL, CR, LF, DEL, and CTL bytes other than HTAB.
       obs-text (0x80..0xFF) is allowed by RFC 9110 Section 5.5. */
    DWORD i;
    if (val == NULL && len > 0u) {
        return FALSE;
    }
    for (i = 0; i < len; i++) {
        BYTE c = val[i];
        if (c == 0x09u) {
            continue;
        }
        if (c < 0x20u || c == 0x7Fu) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL http1_is_valid_request_target(const BYTE *target, DWORD len) {
    /* Printable ASCII only (VCHAR: 0x21..0x7E); no SP, HTAB, CTL, CR, LF. */
    DWORD i;
    if (target == NULL || len == 0u) {
        return FALSE;
    }
    for (i = 0; i < len; i++) {
        BYTE c = target[i];
        if (c <= 0x20u || c >= 0x7Fu) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL http1_is_valid_reason_phrase(const BYTE *phrase, DWORD len) {
    /* RFC 9112 Section 4: reason-phrase = 1*( HTAB / SP / VCHAR / obs-text ) */
    DWORD i;
    if (phrase == NULL && len > 0u) {
        return FALSE;
    }
    for (i = 0; i < len; i++) {
        BYTE c = phrase[i];
        if (c == 0x09u || c == 0x20u) {
            continue;
        }
        if (c < 0x20u || c == 0x7Fu) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT INT http1_ascii_icmp(const BYTE *a, DWORD a_len,
                                 const BYTE *b, DWORD b_len) {
    DWORD min_len = a_len < b_len ? a_len : b_len;
    DWORD i;
    if (a == NULL && a_len > 0u) return -1;
    if (b == NULL && b_len > 0u) return 1;
    for (i = 0; i < min_len; i++) {
        BYTE ca = h1_tolower(a[i]);
        BYTE cb = h1_tolower(b[i]);
        if (ca < cb) return -1;
        if (ca > cb) return 1;
    }
    if (a_len < b_len) return -1;
    if (a_len > b_len) return 1;
    return 0;
}

/* ---- Static scratch buffer & message context ---- */

typedef struct {
    DWORD name_off;
    DWORD name_len;
    DWORD val_off;
    DWORD val_len;
} Http1Header;

typedef struct {
    INT         is_request;
    DWORD       major;
    DWORD       minor;
    DWORD       status;
    DWORD       method_off;
    DWORD       method_len;
    DWORD       target_off;
    DWORD       target_len;
    DWORD       reason_off;
    DWORD       reason_len;
    DWORD       header_count;
    INT         has_cl;
    INT         cl_conflict;
    uint64_t    content_length;
    INT         has_te;
    INT         te_is_chunked;
    INT         te_chunked_count;
    INT         te_malformed;
    INT         conn_close;
    INT         conn_keep_alive;
    INT         framing_mode;
    Http1Header headers[HTTP1_MAX_HEADERS];
} Http1Msg;

typedef struct {
    DWORD       state;
    uint64_t    chunk_rem;
    uint64_t    total_payload;
    DWORD       size_digits;
    DWORD       ext_len;
    DWORD       trailer_len;
    DWORD       trailer_count;
    DWORD       trailer_line_start;
    BOOL        saw_cr;
    Http1Header trailers[HTTP1_MAX_HEADERS];
} Http1ChunkDec;

static BYTE          g_scratch[HTTP1_SCRATCH_SIZE];
static Http1Msg      g_msg;
static Http1ChunkDec g_chunk_dec;
static BYTE          g_trailer_buf[HTTP1_TRAILER_BUF_SIZE];

WASM_EXPORT BYTE *http1_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD http1_get_scratch_size(void) {
    return HTTP1_SCRATCH_SIZE;
}

/* ---- Status code reason phrase table (RFC 9110 Section 15) ---- */

typedef struct {
    DWORD       code;
    const char *phrase;
} Http1StatusEntry;

static const Http1StatusEntry g_status_table[] = {
    { 100u, "Continue" },
    { 101u, "Switching Protocols" },
    { 102u, "Processing" },
    { 103u, "Early Hints" },
    { 200u, "OK" },
    { 201u, "Created" },
    { 202u, "Accepted" },
    { 203u, "Non-Authoritative Information" },
    { 204u, "No Content" },
    { 205u, "Reset Content" },
    { 206u, "Partial Content" },
    { 207u, "Multi-Status" },
    { 208u, "Already Reported" },
    { 226u, "IM Used" },
    { 300u, "Multiple Choices" },
    { 301u, "Moved Permanently" },
    { 302u, "Found" },
    { 303u, "See Other" },
    { 304u, "Not Modified" },
    { 305u, "Use Proxy" },
    { 307u, "Temporary Redirect" },
    { 308u, "Permanent Redirect" },
    { 400u, "Bad Request" },
    { 401u, "Unauthorized" },
    { 402u, "Payment Required" },
    { 403u, "Forbidden" },
    { 404u, "Not Found" },
    { 405u, "Method Not Allowed" },
    { 406u, "Not Acceptable" },
    { 407u, "Proxy Authentication Required" },
    { 408u, "Request Timeout" },
    { 409u, "Conflict" },
    { 410u, "Gone" },
    { 411u, "Length Required" },
    { 412u, "Precondition Failed" },
    { 413u, "Content Too Large" },
    { 414u, "URI Too Long" },
    { 415u, "Unsupported Media Type" },
    { 416u, "Range Not Satisfiable" },
    { 417u, "Expectation Failed" },
    { 418u, "I'm a teapot" },
    { 421u, "Misdirected Request" },
    { 422u, "Unprocessable Content" },
    { 423u, "Locked" },
    { 424u, "Failed Dependency" },
    { 425u, "Too Early" },
    { 426u, "Upgrade Required" },
    { 428u, "Precondition Required" },
    { 429u, "Too Many Requests" },
    { 431u, "Request Header Fields Too Large" },
    { 451u, "Unavailable For Legal Reasons" },
    { 500u, "Internal Server Error" },
    { 501u, "Not Implemented" },
    { 502u, "Bad Gateway" },
    { 503u, "Service Unavailable" },
    { 504u, "Gateway Timeout" },
    { 505u, "HTTP Version Not Supported" },
    { 506u, "Variant Also Negotiates" },
    { 507u, "Insufficient Storage" },
    { 508u, "Loop Detected" },
    { 510u, "Not Extended" },
    { 511u, "Network Authentication Required" },
};

#define HTTP1_STATUS_TABLE_COUNT \
    ((DWORD)(sizeof(g_status_table) / sizeof(g_status_table[0])))

INTERNAL const char *h1_find_status_phrase(DWORD code) {
    DWORD lo = 0u;
    DWORD hi = HTTP1_STATUS_TABLE_COUNT;
    while (lo < hi) {
        DWORD mid = lo + (hi - lo) / 2u;
        DWORD mc = g_status_table[mid].code;
        if (mc == code) {
            return g_status_table[mid].phrase;
        }
        if (mc < code) {
            lo = mid + 1u;
        } else {
            hi = mid;
        }
    }
    return NULL;
}

WASM_EXPORT const BYTE *http1_status_phrase_ptr(DWORD code) {
    return (const BYTE *)h1_find_status_phrase(code);
}

WASM_EXPORT DWORD http1_status_phrase_len(DWORD code) {
    const char *p = h1_find_status_phrase(code);
    if (p == NULL) {
        return 0u;
    }
    return (DWORD)h1_cstr_len(p);
}

WASM_EXPORT INT http1_status_phrase_copy(DWORD code, BYTE *out, DWORD out_cap,
                                         DWORD *out_len) {
    const char *p = h1_find_status_phrase(code);
    DWORD n;
    if (p == NULL) {
        return HTTP1_ERR_NOT_FOUND;
    }
    n = (DWORD)h1_cstr_len(p);
    if (out_len != NULL) {
        *out_len = n;
    }
    if (out == NULL || out_cap < n) {
        return HTTP1_ERR_BUF_SMALL;
    }
    h1_memcpy(out, p, n);
    return HTTP1_OK;
}

/* ---- HTTP version parse / format ---- */

WASM_EXPORT INT http1_parse_version(const BYTE *buf, DWORD len,
                                    DWORD *out_major, DWORD *out_minor) {
    if (buf == NULL || out_major == NULL || out_minor == NULL) {
        return HTTP1_ERR_PARAM;
    }
    if (len != 8u) {
        return HTTP1_ERR_VERSION;
    }
    if (buf[0] != 'H' || buf[1] != 'T' || buf[2] != 'T' ||
        buf[3] != 'P' || buf[4] != '/' || buf[6] != '.') {
        return HTTP1_ERR_VERSION;
    }
    if (buf[5] != '1' || (buf[7] != '0' && buf[7] != '1')) {
        return HTTP1_ERR_VERSION;
    }
    *out_major = (DWORD)(buf[5] - '0');
    *out_minor = (DWORD)(buf[7] - '0');
    return HTTP1_OK;
}

WASM_EXPORT INT http1_format_version(DWORD major, DWORD minor,
                                     BYTE *out, DWORD out_cap, DWORD *out_len) {
    if (major != 1u || (minor != 0u && minor != 1u)) {
        return HTTP1_ERR_VERSION;
    }
    if (out_len != NULL) {
        *out_len = 8u;
    }
    if (out == NULL || out_cap < 8u) {
        return HTTP1_ERR_BUF_SMALL;
    }
    out[0] = 'H';
    out[1] = 'T';
    out[2] = 'T';
    out[3] = 'P';
    out[4] = '/';
    out[5] = (BYTE)('0' + major);
    out[6] = '.';
    out[7] = (BYTE)('0' + minor);
    return HTTP1_OK;
}

/* ---- Line scanner: finds strict CRLF, rejects bare CR or bare LF ---- */

INTERNAL INT h1_find_crlf(const BYTE *buf, DWORD start, DWORD len,
                          DWORD *out_line_end, DWORD *out_next) {
    DWORD i;
    for (i = start; i < len; i++) {
        BYTE c = buf[i];
        if (c == '\r') {
            if (i + 1u >= len) {
                return HTTP1_MORE;
            }
            if (buf[i + 1u] != '\n') {
                return HTTP1_ERR_SMUGGLE;
            }
            *out_line_end = i;
            *out_next = i + 2u;
            return HTTP1_OK;
        }
        if (c == '\n') {
            return HTTP1_ERR_SMUGGLE;
        }
    }
    return HTTP1_MORE;
}

/* ---- Request-line parse / format (RFC 9112 Section 3) ---- */

WASM_EXPORT INT http1_parse_request_line(const BYTE *buf, DWORD len,
                                         DWORD *out_method_off,
                                         DWORD *out_method_len,
                                         DWORD *out_target_off,
                                         DWORD *out_target_len,
                                         DWORD *out_major,
                                         DWORD *out_minor,
                                         DWORD *out_consumed) {
    DWORD line_end = 0u;
    DWORD next = 0u;
    DWORD sp1 = 0u;
    DWORD sp2 = 0u;
    DWORD i;
    DWORD major = 0u;
    DWORD minor = 0u;
    INT rc;

    if (buf == NULL || out_method_off == NULL || out_method_len == NULL ||
        out_target_off == NULL || out_target_len == NULL ||
        out_major == NULL || out_minor == NULL || out_consumed == NULL) {
        return HTTP1_ERR_PARAM;
    }

    rc = h1_find_crlf(buf, 0u, len, &line_end, &next);
    if (rc != HTTP1_OK) {
        return rc;
    }
    if (line_end == 0u) {
        return HTTP1_ERR_SYNTAX;
    }

    /* Find first single SP */
    for (i = 0u; i < line_end; i++) {
        if (buf[i] == ' ') {
            sp1 = i;
            break;
        }
        if (buf[i] == '\t') {
            return HTTP1_ERR_SMUGGLE;
        }
    }
    if (sp1 == 0u || i >= line_end) {
        return HTTP1_ERR_SYNTAX;
    }
    if (!http1_is_token(buf, sp1)) {
        return HTTP1_ERR_SYNTAX;
    }

    /* Find second single SP */
    sp2 = 0u;
    for (i = sp1 + 1u; i < line_end; i++) {
        if (buf[i] == ' ') {
            sp2 = i;
            break;
        }
        if (buf[i] == '\t') {
            return HTTP1_ERR_SMUGGLE;
        }
    }
    if (sp2 <= sp1 + 1u || sp2 >= line_end) {
        return HTTP1_ERR_SYNTAX;
    }
    if (!http1_is_valid_request_target(buf + sp1 + 1u, sp2 - (sp1 + 1u))) {
        return HTTP1_ERR_SYNTAX;
    }

    /* Parse strict HTTP/1.0 or HTTP/1.1 */
    rc = http1_parse_version(buf + sp2 + 1u, line_end - (sp2 + 1u),
                             &major, &minor);
    if (rc != HTTP1_OK) {
        return rc;
    }

    *out_method_off = 0u;
    *out_method_len = sp1;
    *out_target_off = sp1 + 1u;
    *out_target_len = sp2 - (sp1 + 1u);
    *out_major = major;
    *out_minor = minor;
    *out_consumed = next;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_format_request_line(const BYTE *method, DWORD method_len,
                                          const BYTE *target, DWORD target_len,
                                          DWORD major, DWORD minor,
                                          BYTE *out, DWORD out_cap,
                                          DWORD *out_len) {
    DWORD need;
    DWORD pos = 0u;
    if (!http1_is_token(method, method_len)) {
        return HTTP1_ERR_SYNTAX;
    }
    if (!http1_is_valid_request_target(target, target_len)) {
        return HTTP1_ERR_SYNTAX;
    }
    if (major != 1u || (minor != 0u && minor != 1u)) {
        return HTTP1_ERR_VERSION;
    }
    /* method + SP + target + SP + "HTTP/1.x" + CRLF */
    if (method_len > HTTP1_MAX_MSG_LEN || target_len > HTTP1_MAX_MSG_LEN) {
        return HTTP1_ERR_OVERFLOW;
    }
    need = method_len + 1u + target_len + 1u + 8u + 2u;
    if (out_len != NULL) {
        *out_len = need;
    }
    if (out == NULL || out_cap < need) {
        return HTTP1_ERR_BUF_SMALL;
    }
    h1_memcpy(out + pos, method, method_len);
    pos += method_len;
    out[pos++] = ' ';
    h1_memcpy(out + pos, target, target_len);
    pos += target_len;
    out[pos++] = ' ';
    out[pos++] = 'H';
    out[pos++] = 'T';
    out[pos++] = 'T';
    out[pos++] = 'P';
    out[pos++] = '/';
    out[pos++] = (BYTE)('0' + major);
    out[pos++] = '.';
    out[pos++] = (BYTE)('0' + minor);
    out[pos++] = '\r';
    out[pos++] = '\n';
    return HTTP1_OK;
}

/* ---- Status-line parse / format (RFC 9112 Section 4) ---- */

WASM_EXPORT INT http1_parse_status_line(const BYTE *buf, DWORD len,
                                        DWORD *out_major,
                                        DWORD *out_minor,
                                        DWORD *out_status,
                                        DWORD *out_reason_off,
                                        DWORD *out_reason_len,
                                        DWORD *out_consumed) {
    DWORD line_end = 0u;
    DWORD next = 0u;
    DWORD major = 0u;
    DWORD minor = 0u;
    DWORD code = 0u;
    DWORD reason_off = 0u;
    DWORD reason_len = 0u;
    INT rc;

    if (buf == NULL || out_major == NULL || out_minor == NULL ||
        out_status == NULL || out_reason_off == NULL ||
        out_reason_len == NULL || out_consumed == NULL) {
        return HTTP1_ERR_PARAM;
    }

    rc = h1_find_crlf(buf, 0u, len, &line_end, &next);
    if (rc != HTTP1_OK) {
        return rc;
    }
    /* Minimum: "HTTP/1.1 200" = 12 bytes */
    if (line_end < 12u) {
        return HTTP1_ERR_SYNTAX;
    }
    rc = http1_parse_version(buf, 8u, &major, &minor);
    if (rc != HTTP1_OK) {
        return rc;
    }
    if (buf[8] != ' ') {
        return HTTP1_ERR_SYNTAX;
    }
    if (buf[9] < '0' || buf[9] > '9' ||
        buf[10] < '0' || buf[10] > '9' ||
        buf[11] < '0' || buf[11] > '9') {
        return HTTP1_ERR_STATUS;
    }
    code = (DWORD)(buf[9] - '0') * 100u +
           (DWORD)(buf[10] - '0') * 10u +
           (DWORD)(buf[11] - '0');
    if (code < 100u || code > 599u) {
        return HTTP1_ERR_STATUS;
    }
    if (line_end > 12u) {
        if (buf[12] != ' ') {
            return HTTP1_ERR_SYNTAX;
        }
        reason_off = 13u;
        reason_len = line_end - 13u;
        if (!http1_is_valid_reason_phrase(buf + reason_off, reason_len)) {
            return HTTP1_ERR_SMUGGLE;
        }
    } else {
        reason_off = 12u;
        reason_len = 0u;
    }

    *out_major = major;
    *out_minor = minor;
    *out_status = code;
    *out_reason_off = reason_off;
    *out_reason_len = reason_len;
    *out_consumed = next;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_format_status_line(DWORD major, DWORD minor, DWORD status,
                                         const BYTE *reason, DWORD reason_len,
                                         BYTE *out, DWORD out_cap,
                                         DWORD *out_len) {
    const BYTE *phrase = reason;
    DWORD phrase_len = reason_len;
    DWORD need;
    DWORD pos = 0u;

    if (major != 1u || (minor != 0u && minor != 1u)) {
        return HTTP1_ERR_VERSION;
    }
    if (status < 100u || status > 599u) {
        return HTTP1_ERR_STATUS;
    }
    if (phrase == NULL && phrase_len == 0u) {
        const char *std_p = h1_find_status_phrase(status);
        if (std_p != NULL) {
            phrase = (const BYTE *)std_p;
            phrase_len = (DWORD)h1_cstr_len(std_p);
        }
    }
    if (phrase_len > 0u && !http1_is_valid_reason_phrase(phrase, phrase_len)) {
        return HTTP1_ERR_SMUGGLE;
    }
    if (phrase_len > HTTP1_MAX_MSG_LEN) {
        return HTTP1_ERR_OVERFLOW;
    }
    /* "HTTP/1.x" + SP + "NNN" + SP + phrase + CRLF */
    need = 8u + 1u + 3u + 1u + phrase_len + 2u;
    if (out_len != NULL) {
        *out_len = need;
    }
    if (out == NULL || out_cap < need) {
        return HTTP1_ERR_BUF_SMALL;
    }
    out[pos++] = 'H';
    out[pos++] = 'T';
    out[pos++] = 'T';
    out[pos++] = 'P';
    out[pos++] = '/';
    out[pos++] = (BYTE)('0' + major);
    out[pos++] = '.';
    out[pos++] = (BYTE)('0' + minor);
    out[pos++] = ' ';
    out[pos++] = (BYTE)('0' + (status / 100u) % 10u);
    out[pos++] = (BYTE)('0' + (status / 10u) % 10u);
    out[pos++] = (BYTE)('0' + (status % 10u));
    out[pos++] = ' ';
    if (phrase_len > 0u) {
        h1_memcpy(out + pos, phrase, phrase_len);
        pos += phrase_len;
    }
    out[pos++] = '\r';
    out[pos++] = '\n';
    return HTTP1_OK;
}

/* ---- Header formatting (anti-smuggling) ---- */

WASM_EXPORT INT http1_format_header(const BYTE *name, DWORD name_len,
                                    const BYTE *val, DWORD val_len,
                                    BYTE *out, DWORD out_cap, DWORD *out_len) {
    DWORD need;
    DWORD pos = 0u;
    if (!http1_is_valid_header_name(name, name_len)) {
        return HTTP1_ERR_SMUGGLE;
    }
    if (!http1_is_valid_header_value(val, val_len)) {
        return HTTP1_ERR_SMUGGLE;
    }
    if (name_len > HTTP1_MAX_MSG_LEN || val_len > HTTP1_MAX_MSG_LEN) {
        return HTTP1_ERR_OVERFLOW;
    }
    need = name_len + 2u + val_len + 2u; /* name ": " val "\r\n" */
    if (out_len != NULL) {
        *out_len = need;
    }
    if (out == NULL || out_cap < need) {
        return HTTP1_ERR_BUF_SMALL;
    }
    h1_memcpy(out + pos, name, name_len);
    pos += name_len;
    out[pos++] = ':';
    out[pos++] = ' ';
    if (val_len > 0u) {
        h1_memcpy(out + pos, val, val_len);
        pos += val_len;
    }
    out[pos++] = '\r';
    out[pos++] = '\n';
    return HTTP1_OK;
}

/* ---- Content-Length parser & framing conflict checks ---- */

INTERNAL INT h1_parse_u64_dec(const BYTE *buf, DWORD len, uint64_t *out_val) {
    DWORD i;
    uint64_t acc = 0u;
    if (buf == NULL || len == 0u || out_val == NULL) {
        return HTTP1_ERR_SYNTAX;
    }
    for (i = 0u; i < len; i++) {
        BYTE c = buf[i];
        uint64_t d;
        if (c < '0' || c > '9') {
            return HTTP1_ERR_SYNTAX;
        }
        d = (uint64_t)(c - '0');
        if (acc > (HTTP1_MAX_UINT64 - d) / 10u) {
            return HTTP1_ERR_OVERFLOW;
        }
        acc = acc * 10u + d;
    }
    *out_val = acc;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_parse_content_length(const BYTE *buf, DWORD len,
                                           uint64_t *out_cl) {
    /* Supports comma-separated identical values (RFC 9110 Section 8.6);
       rejects differing values or non-digit tokens. */
    DWORD i = 0u;
    BOOL have_val = FALSE;
    uint64_t first_val = 0u;

    if (buf == NULL || len == 0u || out_cl == NULL) {
        return HTTP1_ERR_PARAM;
    }
    while (i <= len) {
        DWORD start;
        DWORD end;
        uint64_t v = 0u;
        INT rc;

        while (i < len && h1_is_ows(buf[i])) {
            i++;
        }
        start = i;
        while (i < len && buf[i] != ',') {
            i++;
        }
        end = i;
        while (end > start && h1_is_ows(buf[end - 1u])) {
            end--;
        }
        if (end == start) {
            return HTTP1_ERR_CONFLICT;
        }
        rc = h1_parse_u64_dec(buf + start, end - start, &v);
        if (rc != HTTP1_OK) {
            return HTTP1_ERR_CONFLICT;
        }
        if (!have_val) {
            first_val = v;
            have_val = TRUE;
        } else if (v != first_val) {
            return HTTP1_ERR_CONFLICT;
        }
        if (i == len) {
            break;
        }
        i++; /* skip ',' */
    }
    if (!have_val) {
        return HTTP1_ERR_CONFLICT;
    }
    *out_cl = first_val;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_validate_framing(INT has_cl, uint64_t cl_val,
                                       INT cl_conflict, INT has_te,
                                       INT te_is_chunked,
                                       INT te_chunked_count,
                                       INT is_request) {
    (void)cl_val;
    if (cl_conflict) {
        return HTTP1_ERR_CONFLICT;
    }
    /* RFC 9112 Section 6.3 rule 3: Transfer-Encoding and Content-Length together */
    if (has_te && has_cl) {
        return HTTP1_ERR_CONFLICT;
    }
    if (has_te) {
        if (te_chunked_count > 1) {
            return HTTP1_ERR_CONFLICT;
        }
        if (is_request && !te_is_chunked) {
            return HTTP1_ERR_CONFLICT;
        }
        if (te_is_chunked) {
            return HTTP1_FRAMING_CHUNKED;
        }
    }
    if (has_cl) {
        return HTTP1_FRAMING_CL;
    }
    return HTTP1_FRAMING_NONE;
}

/* ---- Single field-line parser (RFC 9112 Section 5) ---- */

INTERNAL INT h1_parse_field_line(const BYTE *buf, DWORD start, DWORD end,
                                 DWORD *out_name_off, DWORD *out_name_len,
                                 DWORD *out_val_off, DWORD *out_val_len) {
    DWORD i;
    DWORD colon = 0u;
    DWORD val_start;
    DWORD val_end;

    if (start >= end) {
        return HTTP1_ERR_SYNTAX;
    }
    /* Reject obs-fold (leading SP or HTAB) */
    if (h1_is_ows(buf[start])) {
        return HTTP1_ERR_SMUGGLE;
    }
    for (i = start; i < end; i++) {
        BYTE c = buf[i];
        if (c == ':') {
            colon = i;
            break;
        }
        if (h1_is_ows(c)) {
            /* Whitespace between field-name and colon is a smuggling vector */
            return HTTP1_ERR_SMUGGLE;
        }
        if (!http1_is_tchar(c)) {
            return HTTP1_ERR_SYNTAX;
        }
    }
    if (colon <= start || i >= end) {
        return HTTP1_ERR_SYNTAX;
    }

    val_start = colon + 1u;
    while (val_start < end && h1_is_ows(buf[val_start])) {
        val_start++;
    }
    val_end = end;
    while (val_end > val_start && h1_is_ows(buf[val_end - 1u])) {
        val_end--;
    }
    if (!http1_is_valid_header_value(buf + val_start, val_end - val_start)) {
        return HTTP1_ERR_SMUGGLE;
    }

    *out_name_off = start;
    *out_name_len = colon - start;
    *out_val_off = val_start;
    *out_val_len = val_end - val_start;
    return HTTP1_OK;
}

/* ---- Comma-separated token matching helper ---- */

INTERNAL BOOL h1_val_has_token(const BYTE *val, DWORD val_len,
                               const char *tok) {
    DWORD i = 0u;
    while (i <= val_len) {
        DWORD s;
        DWORD e;
        while (i < val_len && h1_is_ows(val[i])) {
            i++;
        }
        s = i;
        while (i < val_len && val[i] != ',') {
            i++;
        }
        e = i;
        while (e > s && h1_is_ows(val[e - 1u])) {
            e--;
        }
        if (e > s && h1_eq_ci_cstr(val + s, e - s, tok)) {
            return TRUE;
        }
        if (i == val_len) {
            break;
        }
        i++;
    }
    return FALSE;
}

INTERNAL void h1_inspect_header(Http1Msg *msg, const BYTE *src,
                                const Http1Header *h) {
    const BYTE *name = src + h->name_off;
    const BYTE *val = src + h->val_off;
    DWORD nlen = h->name_len;
    DWORD vlen = h->val_len;

    if (h1_eq_ci_cstr(name, nlen, "content-length")) {
        uint64_t cl = 0u;
        INT rc = http1_parse_content_length(val, vlen, &cl);
        if (rc != HTTP1_OK) {
            msg->cl_conflict = TRUE;
        } else if (msg->has_cl && msg->content_length != cl) {
            msg->cl_conflict = TRUE;
        } else {
            msg->content_length = cl;
        }
        msg->has_cl = TRUE;
    } else if (h1_eq_ci_cstr(name, nlen, "transfer-encoding")) {
        DWORD i = 0u;
        BOOL last_chunked = FALSE;
        DWORD count = 0u;
        msg->has_te = TRUE;
        while (i <= vlen) {
            DWORD s;
            DWORD e;
            while (i < vlen && h1_is_ows(val[i])) {
                i++;
            }
            s = i;
            while (i < vlen && val[i] != ',') {
                i++;
            }
            e = i;
            while (e > s && h1_is_ows(val[e - 1u])) {
                e--;
            }
            if (e > s) {
                if (!http1_is_token(val + s, e - s)) {
                    msg->te_malformed = TRUE;
                }
                count++;
                if (h1_eq_ci_cstr(val + s, e - s, "chunked")) {
                    msg->te_chunked_count++;
                    last_chunked = TRUE;
                } else {
                    last_chunked = FALSE;
                }
            }
            if (i == vlen) {
                break;
            }
            i++;
        }
        if (count == 0u) {
            msg->te_malformed = TRUE;
        }
        msg->te_is_chunked = last_chunked ? TRUE : FALSE;
    } else if (h1_eq_ci_cstr(name, nlen, "connection")) {
        if (h1_val_has_token(val, vlen, "close")) {
            msg->conn_close = TRUE;
        }
        if (h1_val_has_token(val, vlen, "keep-alive")) {
            msg->conn_keep_alive = TRUE;
        }
    }
}

INTERNAL INT h1_parse_headers_loop(Http1Msg *msg, const BYTE *buf,
                                   DWORD start, DWORD len,
                                   DWORD *out_consumed) {
    DWORD pos = start;
    while (pos < len) {
        DWORD line_end = 0u;
        DWORD next = 0u;
        INT rc = h1_find_crlf(buf, pos, len, &line_end, &next);
        if (rc != HTTP1_OK) {
            return rc;
        }
        if (line_end == pos) {
            /* Empty line terminates headers */
            *out_consumed = next;
            return HTTP1_OK;
        }
        if (msg->header_count >= HTTP1_MAX_HEADERS) {
            return HTTP1_ERR_TOO_MANY_HEADERS;
        }
        {
            Http1Header *h = &msg->headers[msg->header_count];
            rc = h1_parse_field_line(buf, pos, line_end,
                                     &h->name_off, &h->name_len,
                                     &h->val_off, &h->val_len);
            if (rc != HTTP1_OK) {
                return rc;
            }
            h1_inspect_header(msg, buf, h);
            msg->header_count++;
        }
        pos = next;
    }
    return HTTP1_MORE;
}

/* ---- Full request / response / headers-only parsers ---- */

WASM_EXPORT INT http1_parse_request(const BYTE *buf, DWORD len,
                                    DWORD *out_consumed) {
    DWORD sl_consumed = 0u;
    DWORD total_consumed = 0u;
    INT framing;
    INT rc;

    if (buf == NULL || out_consumed == NULL) {
        return HTTP1_ERR_PARAM;
    }
    h1_memset(&g_msg, 0, (DWORD)sizeof(g_msg));
    g_msg.is_request = TRUE;

    rc = http1_parse_request_line(buf, len,
                                  &g_msg.method_off, &g_msg.method_len,
                                  &g_msg.target_off, &g_msg.target_len,
                                  &g_msg.major, &g_msg.minor,
                                  &sl_consumed);
    if (rc != HTTP1_OK) {
        return rc;
    }
    rc = h1_parse_headers_loop(&g_msg, buf, sl_consumed, len, &total_consumed);
    if (rc != HTTP1_OK) {
        return rc;
    }
    if (g_msg.te_malformed) {
        return HTTP1_ERR_CONFLICT;
    }
    framing = http1_validate_framing(g_msg.has_cl, g_msg.content_length,
                                     g_msg.cl_conflict, g_msg.has_te,
                                     g_msg.te_is_chunked,
                                     g_msg.te_chunked_count, TRUE);
    if (framing < 0) {
        return framing;
    }
    g_msg.framing_mode = framing;
    *out_consumed = total_consumed;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_parse_response(const BYTE *buf, DWORD len,
                                     DWORD *out_consumed) {
    DWORD sl_consumed = 0u;
    DWORD total_consumed = 0u;
    INT framing;
    INT rc;

    if (buf == NULL || out_consumed == NULL) {
        return HTTP1_ERR_PARAM;
    }
    h1_memset(&g_msg, 0, (DWORD)sizeof(g_msg));
    g_msg.is_request = FALSE;

    rc = http1_parse_status_line(buf, len,
                                 &g_msg.major, &g_msg.minor,
                                 &g_msg.status,
                                 &g_msg.reason_off, &g_msg.reason_len,
                                 &sl_consumed);
    if (rc != HTTP1_OK) {
        return rc;
    }
    rc = h1_parse_headers_loop(&g_msg, buf, sl_consumed, len, &total_consumed);
    if (rc != HTTP1_OK) {
        return rc;
    }
    if (g_msg.te_malformed) {
        return HTTP1_ERR_CONFLICT;
    }
    framing = http1_validate_framing(g_msg.has_cl, g_msg.content_length,
                                     g_msg.cl_conflict, g_msg.has_te,
                                     g_msg.te_is_chunked,
                                     g_msg.te_chunked_count, FALSE);
    if (framing < 0) {
        return framing;
    }
    g_msg.framing_mode = framing;
    *out_consumed = total_consumed;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_parse_headers_only(const BYTE *buf, DWORD len,
                                         DWORD *out_consumed) {
    INT rc;
    if (buf == NULL || out_consumed == NULL) {
        return HTTP1_ERR_PARAM;
    }
    h1_memset(&g_msg, 0, (DWORD)sizeof(g_msg));
    rc = h1_parse_headers_loop(&g_msg, buf, 0u, len, out_consumed);
    if (rc != HTTP1_OK) {
        return rc;
    }
    return HTTP1_OK;
}

/* ---- Message accessors & case-insensitive header table ---- */

WASM_EXPORT INT http1_msg_is_request(void) {
    return g_msg.is_request;
}

WASM_EXPORT DWORD http1_msg_version_major(void) {
    return g_msg.major;
}

WASM_EXPORT DWORD http1_msg_version_minor(void) {
    return g_msg.minor;
}

WASM_EXPORT DWORD http1_msg_status(void) {
    return g_msg.status;
}

WASM_EXPORT INT http1_msg_method(DWORD *out_off, DWORD *out_len) {
    if (out_off == NULL || out_len == NULL) return HTTP1_ERR_PARAM;
    *out_off = g_msg.method_off;
    *out_len = g_msg.method_len;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_msg_target(DWORD *out_off, DWORD *out_len) {
    if (out_off == NULL || out_len == NULL) return HTTP1_ERR_PARAM;
    *out_off = g_msg.target_off;
    *out_len = g_msg.target_len;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_msg_reason(DWORD *out_off, DWORD *out_len) {
    if (out_off == NULL || out_len == NULL) return HTTP1_ERR_PARAM;
    *out_off = g_msg.reason_off;
    *out_len = g_msg.reason_len;
    return HTTP1_OK;
}

WASM_EXPORT DWORD http1_msg_header_count(void) {
    return g_msg.header_count;
}

WASM_EXPORT INT http1_msg_header_at(DWORD idx,
                                    DWORD *out_name_off, DWORD *out_name_len,
                                    DWORD *out_val_off, DWORD *out_val_len) {
    if (idx >= g_msg.header_count) {
        return HTTP1_ERR_NOT_FOUND;
    }
    if (out_name_off == NULL || out_name_len == NULL ||
        out_val_off == NULL || out_val_len == NULL) {
        return HTTP1_ERR_PARAM;
    }
    *out_name_off = g_msg.headers[idx].name_off;
    *out_name_len = g_msg.headers[idx].name_len;
    *out_val_off = g_msg.headers[idx].val_off;
    *out_val_len = g_msg.headers[idx].val_len;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_msg_header_find(const BYTE *src,
                                      const BYTE *name, DWORD name_len,
                                      DWORD start_idx,
                                      DWORD *out_val_off, DWORD *out_val_len) {
    DWORD i;
    if (src == NULL || name == NULL || name_len == 0u ||
        out_val_off == NULL || out_val_len == NULL) {
        return HTTP1_ERR_PARAM;
    }
    for (i = start_idx; i < g_msg.header_count; i++) {
        const Http1Header *h = &g_msg.headers[i];
        if (http1_ascii_icmp(src + h->name_off, h->name_len,
                             name, name_len) == 0) {
            *out_val_off = h->val_off;
            *out_val_len = h->val_len;
            return (INT)i;
        }
    }
    return HTTP1_ERR_NOT_FOUND;
}

WASM_EXPORT BOOL http1_msg_has_header_token(const BYTE *src,
                                            const BYTE *name, DWORD name_len,
                                            const BYTE *token, DWORD token_len) {
    DWORD idx = 0u;
    if (src == NULL || name == NULL || name_len == 0u ||
        token == NULL || token_len == 0u) {
        return FALSE;
    }
    while (idx < g_msg.header_count) {
        const Http1Header *h = &g_msg.headers[idx];
        if (http1_ascii_icmp(src + h->name_off, h->name_len,
                             name, name_len) == 0) {
            const BYTE *val = src + h->val_off;
            DWORD vlen = h->val_len;
            DWORD i = 0u;
            while (i <= vlen) {
                DWORD s;
                DWORD e;
                while (i < vlen && h1_is_ows(val[i])) i++;
                s = i;
                while (i < vlen && val[i] != ',') i++;
                e = i;
                while (e > s && h1_is_ows(val[e - 1u])) e--;
                if (e > s && http1_ascii_icmp(val + s, e - s,
                                              token, token_len) == 0) {
                    return TRUE;
                }
                if (i == vlen) break;
                i++;
            }
        }
        idx++;
    }
    return FALSE;
}

WASM_EXPORT INT http1_msg_content_length(uint64_t *out_cl) {
    if (out_cl == NULL) return HTTP1_ERR_PARAM;
    if (g_msg.cl_conflict) return HTTP1_ERR_CONFLICT;
    if (!g_msg.has_cl) return 0;
    *out_cl = g_msg.content_length;
    return 1;
}

WASM_EXPORT BOOL http1_msg_is_chunked(void) {
    return (g_msg.framing_mode == HTTP1_FRAMING_CHUNKED) ? TRUE : FALSE;
}

WASM_EXPORT INT http1_msg_framing_mode(void) {
    return g_msg.framing_mode;
}

WASM_EXPORT INT http1_msg_check_smuggling(void) {
    if (g_msg.te_malformed) {
        return HTTP1_ERR_CONFLICT;
    }
    return http1_validate_framing(g_msg.has_cl, g_msg.content_length,
                                  g_msg.cl_conflict, g_msg.has_te,
                                  g_msg.te_is_chunked,
                                  g_msg.te_chunked_count,
                                  g_msg.is_request);
}

/* ---- Keep-alive decision helper (RFC 9112 Section 9.3) ---- */

WASM_EXPORT BOOL http1_check_keep_alive(DWORD major, DWORD minor,
                                        INT has_conn_close,
                                        INT has_conn_keep_alive) {
    if (has_conn_close) {
        return FALSE;
    }
    if (major > 1u || (major == 1u && minor >= 1u)) {
        return TRUE;
    }
    if (major == 1u && minor == 0u && has_conn_keep_alive) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOL http1_msg_keep_alive(void) {
    return http1_check_keep_alive(g_msg.major, g_msg.minor,
                                  g_msg.conn_close, g_msg.conn_keep_alive);
}

/* ---- RFC 9112 Section 7.1 Chunked Transfer-Encoding Encoder ---- */

INTERNAL DWORD h1_format_hex(DWORD val, BYTE *out) {
    static const BYTE digits[16] = "0123456789abcdef";
    BYTE tmp[8];
    DWORD n = 0u;
    DWORD i;
    if (val == 0u) {
        out[0] = '0';
        return 1u;
    }
    while (val > 0u) {
        tmp[n++] = digits[val & 0xFu];
        val >>= 4u;
    }
    for (i = 0u; i < n; i++) {
        out[i] = tmp[n - 1u - i];
    }
    return n;
}

WASM_EXPORT INT http1_chunk_encode_ext(const BYTE *in, DWORD in_len,
                                       const BYTE *ext, DWORD ext_len,
                                       BYTE *out, DWORD out_cap,
                                       DWORD *out_len) {
    BYTE hex[8];
    DWORD hlen;
    DWORD i;
    DWORD need;
    DWORD pos = 0u;

    if ((in == NULL && in_len > 0u) || (ext == NULL && ext_len > 0u)) {
        return HTTP1_ERR_PARAM;
    }
    if (ext_len > 0u) {
        for (i = 0u; i < ext_len; i++) {
            BYTE c = ext[i];
            if (c < 0x20u && c != '\t') {
                return HTTP1_ERR_SMUGGLE;
            }
            if (c == 0x7Fu) {
                return HTTP1_ERR_SMUGGLE;
            }
        }
    }
    hlen = h1_format_hex(in_len, hex);
    if (in_len > 0u) {
        need = hlen + (ext_len > 0u ? (1u + ext_len) : 0u) + 2u + in_len + 2u;
    } else {
        need = hlen + (ext_len > 0u ? (1u + ext_len) : 0u) + 4u; /* 0[;ext]\r\n\r\n */
    }
    if (out_len != NULL) {
        *out_len = need;
    }
    if (out == NULL || out_cap < need) {
        return HTTP1_ERR_BUF_SMALL;
    }
    h1_memcpy(out + pos, hex, hlen);
    pos += hlen;
    if (ext_len > 0u) {
        out[pos++] = ';';
        h1_memcpy(out + pos, ext, ext_len);
        pos += ext_len;
    }
    out[pos++] = '\r';
    out[pos++] = '\n';
    if (in_len > 0u) {
        h1_memcpy(out + pos, in, in_len);
        pos += in_len;
    }
    out[pos++] = '\r';
    out[pos++] = '\n';
    return HTTP1_OK;
}

WASM_EXPORT INT http1_chunk_encode(const BYTE *in, DWORD in_len,
                                   BYTE *out, DWORD out_cap, DWORD *out_len) {
    return http1_chunk_encode_ext(in, in_len, NULL, 0u, out, out_cap, out_len);
}

WASM_EXPORT INT http1_chunk_encode_final(const BYTE *trailers,
                                         DWORD trailers_len,
                                         BYTE *out, DWORD out_cap,
                                         DWORD *out_len) {
    DWORD need;
    DWORD pos = 0u;
    if (trailers == NULL && trailers_len > 0u) {
        return HTTP1_ERR_PARAM;
    }
    if (trailers_len > 0u) {
        /* Validate every trailer field line strictly */
        DWORD p = 0u;
        while (p < trailers_len) {
            DWORD line_end = 0u;
            DWORD next = 0u;
            DWORD no, nl, vo, vl;
            INT rc = h1_find_crlf(trailers, p, trailers_len, &line_end, &next);
            if (rc != HTTP1_OK) {
                return HTTP1_ERR_SMUGGLE;
            }
            if (line_end == p) {
                /* Must not embed empty line inside trailers block */
                return HTTP1_ERR_SMUGGLE;
            }
            rc = h1_parse_field_line(trailers, p, line_end, &no, &nl, &vo, &vl);
            if (rc != HTTP1_OK) {
                return rc;
            }
            p = next;
        }
    }
    need = 3u + trailers_len + 2u; /* "0\r\n" + trailers + "\r\n" */
    if (out_len != NULL) {
        *out_len = need;
    }
    if (out == NULL || out_cap < need) {
        return HTTP1_ERR_BUF_SMALL;
    }
    out[pos++] = '0';
    out[pos++] = '\r';
    out[pos++] = '\n';
    if (trailers_len > 0u) {
        h1_memcpy(out + pos, trailers, trailers_len);
        pos += trailers_len;
    }
    out[pos++] = '\r';
    out[pos++] = '\n';
    return HTTP1_OK;
}

/* ---- RFC 9112 Section 7.1 Streaming Chunked Decoder ---- */

WASM_EXPORT void http1_chunk_dec_reset(void) {
    h1_memset(&g_chunk_dec, 0, (DWORD)sizeof(g_chunk_dec));
    g_chunk_dec.state = CHUNK_ST_SIZE;
}

WASM_EXPORT DWORD http1_chunk_dec_state(void) {
    return g_chunk_dec.state;
}

WASM_EXPORT uint64_t http1_chunk_dec_total_bytes(void) {
    return g_chunk_dec.total_payload;
}

WASM_EXPORT DWORD http1_chunk_dec_trailer_count(void) {
    return g_chunk_dec.trailer_count;
}

WASM_EXPORT const BYTE *http1_chunk_dec_trailer_buf_ptr(void) {
    return g_trailer_buf;
}

WASM_EXPORT INT http1_chunk_dec_trailer_at(DWORD idx,
                                           DWORD *out_name_off,
                                           DWORD *out_name_len,
                                           DWORD *out_val_off,
                                           DWORD *out_val_len) {
    if (idx >= g_chunk_dec.trailer_count) {
        return HTTP1_ERR_NOT_FOUND;
    }
    if (out_name_off == NULL || out_name_len == NULL ||
        out_val_off == NULL || out_val_len == NULL) {
        return HTTP1_ERR_PARAM;
    }
    *out_name_off = g_chunk_dec.trailers[idx].name_off;
    *out_name_len = g_chunk_dec.trailers[idx].name_len;
    *out_val_off = g_chunk_dec.trailers[idx].val_off;
    *out_val_len = g_chunk_dec.trailers[idx].val_len;
    return HTTP1_OK;
}

WASM_EXPORT INT http1_chunk_dec_trailer_find(const BYTE *name, DWORD name_len,
                                             DWORD start_idx,
                                             DWORD *out_val_off,
                                             DWORD *out_val_len) {
    DWORD i;
    if (name == NULL || name_len == 0u ||
        out_val_off == NULL || out_val_len == NULL) {
        return HTTP1_ERR_PARAM;
    }
    for (i = start_idx; i < g_chunk_dec.trailer_count; i++) {
        const Http1Header *h = &g_chunk_dec.trailers[i];
        if (http1_ascii_icmp(g_trailer_buf + h->name_off, h->name_len,
                             name, name_len) == 0) {
            *out_val_off = h->val_off;
            *out_val_len = h->val_len;
            return (INT)i;
        }
    }
    return HTTP1_ERR_NOT_FOUND;
}

WASM_EXPORT INT http1_chunk_dec_feed(const BYTE *in, DWORD in_len,
                                     DWORD *out_consumed,
                                     BYTE *out, DWORD out_cap,
                                     DWORD *out_written) {
    DWORD in_pos = 0u;
    DWORD out_pos = 0u;

    if (out_consumed == NULL || out_written == NULL) {
        return HTTP1_ERR_PARAM;
    }
    if ((in == NULL && in_len > 0u) || (out == NULL && out_cap > 0u)) {
        return HTTP1_ERR_PARAM;
    }

    *out_consumed = 0u;
    *out_written = 0u;

    if (g_chunk_dec.state == CHUNK_ST_DONE) {
        return HTTP1_DONE;
    }
    if (g_chunk_dec.state == CHUNK_ST_ERROR) {
        return HTTP1_ERR_CHUNK;
    }

    while (in_pos < in_len) {
        BYTE c = in[in_pos];

        switch (g_chunk_dec.state) {
            case CHUNK_ST_SIZE: {
                INT hv = h1_hex_val(c);
                if (hv >= 0) {
                    uint64_t digit = (uint64_t)hv;
                    if (g_chunk_dec.chunk_rem >
                        (HTTP1_MAX_UINT64 - digit) / 16u) {
                        g_chunk_dec.state = CHUNK_ST_ERROR;
                        *out_consumed = in_pos;
                        *out_written = out_pos;
                        return HTTP1_ERR_OVERFLOW;
                    }
                    g_chunk_dec.chunk_rem = (g_chunk_dec.chunk_rem << 4u) | digit;
                    g_chunk_dec.size_digits++;
                    in_pos++;
                } else if (c == ';') {
                    if (g_chunk_dec.size_digits == 0u) {
                        g_chunk_dec.state = CHUNK_ST_ERROR;
                        *out_consumed = in_pos;
                        *out_written = out_pos;
                        return HTTP1_ERR_CHUNK;
                    }
                    g_chunk_dec.ext_len = 0u;
                    g_chunk_dec.state = CHUNK_ST_EXT;
                    in_pos++;
                } else if (c == '\r') {
                    if (g_chunk_dec.size_digits == 0u) {
                        g_chunk_dec.state = CHUNK_ST_ERROR;
                        *out_consumed = in_pos;
                        *out_written = out_pos;
                        return HTTP1_ERR_CHUNK;
                    }
                    g_chunk_dec.state = CHUNK_ST_SIZE_LF;
                    in_pos++;
                } else {
                    g_chunk_dec.state = CHUNK_ST_ERROR;
                    *out_consumed = in_pos;
                    *out_written = out_pos;
                    return HTTP1_ERR_CHUNK;
                }
                break;
            }

            case CHUNK_ST_EXT:
                if (c == '\r') {
                    g_chunk_dec.state = CHUNK_ST_SIZE_LF;
                    in_pos++;
                } else if ((c < 0x20u && c != '\t') || c == 0x7Fu) {
                    g_chunk_dec.state = CHUNK_ST_ERROR;
                    *out_consumed = in_pos;
                    *out_written = out_pos;
                    return HTTP1_ERR_SMUGGLE;
                } else {
                    if (g_chunk_dec.ext_len >= HTTP1_MAX_CHUNK_EXT) {
                        g_chunk_dec.state = CHUNK_ST_ERROR;
                        *out_consumed = in_pos;
                        *out_written = out_pos;
                        return HTTP1_ERR_OVERFLOW;
                    }
                    g_chunk_dec.ext_len++;
                    in_pos++;
                }
                break;

            case CHUNK_ST_SIZE_LF:
                if (c != '\n') {
                    g_chunk_dec.state = CHUNK_ST_ERROR;
                    *out_consumed = in_pos;
                    *out_written = out_pos;
                    return HTTP1_ERR_SMUGGLE;
                }
                in_pos++;
                if (g_chunk_dec.chunk_rem == 0u) {
                    g_chunk_dec.trailer_len = 0u;
                    g_chunk_dec.trailer_count = 0u;
                    g_chunk_dec.trailer_line_start = 0u;
                    g_chunk_dec.saw_cr = FALSE;
                    g_chunk_dec.state = CHUNK_ST_TRAILER;
                } else {
                    g_chunk_dec.state = CHUNK_ST_DATA;
                }
                break;

            case CHUNK_ST_DATA: {
                DWORD avail_in = in_len - in_pos;
                DWORD avail_out = out_cap - out_pos;
                DWORD take;
                if (avail_out == 0u) {
                    *out_consumed = in_pos;
                    *out_written = out_pos;
                    return HTTP1_MORE;
                }
                take = avail_in < avail_out ? avail_in : avail_out;
                if ((uint64_t)take > g_chunk_dec.chunk_rem) {
                    take = (DWORD)g_chunk_dec.chunk_rem;
                }
                h1_memcpy(out + out_pos, in + in_pos, take);
                in_pos += take;
                out_pos += take;
                g_chunk_dec.chunk_rem -= take;
                g_chunk_dec.total_payload += take;
                if (g_chunk_dec.chunk_rem == 0u) {
                    g_chunk_dec.state = CHUNK_ST_DATA_CR;
                }
                break;
            }

            case CHUNK_ST_DATA_CR:
                if (c != '\r') {
                    g_chunk_dec.state = CHUNK_ST_ERROR;
                    *out_consumed = in_pos;
                    *out_written = out_pos;
                    return HTTP1_ERR_CHUNK;
                }
                g_chunk_dec.state = CHUNK_ST_DATA_LF;
                in_pos++;
                break;

            case CHUNK_ST_DATA_LF:
                if (c != '\n') {
                    g_chunk_dec.state = CHUNK_ST_ERROR;
                    *out_consumed = in_pos;
                    *out_written = out_pos;
                    return HTTP1_ERR_SMUGGLE;
                }
                g_chunk_dec.chunk_rem = 0u;
                g_chunk_dec.size_digits = 0u;
                g_chunk_dec.ext_len = 0u;
                g_chunk_dec.state = CHUNK_ST_SIZE;
                in_pos++;
                break;

            case CHUNK_ST_TRAILER:
                if (g_chunk_dec.saw_cr) {
                    if (c != '\n') {
                        g_chunk_dec.state = CHUNK_ST_ERROR;
                        *out_consumed = in_pos;
                        *out_written = out_pos;
                        return HTTP1_ERR_SMUGGLE;
                    }
                    g_chunk_dec.saw_cr = FALSE;
                    in_pos++;
                    if (g_chunk_dec.trailer_len ==
                        g_chunk_dec.trailer_line_start) {
                        /* Empty CRLF terminates chunked stream */
                        g_chunk_dec.state = CHUNK_ST_DONE;
                        *out_consumed = in_pos;
                        *out_written = out_pos;
                        return HTTP1_DONE;
                    }
                    if (g_chunk_dec.trailer_count >= HTTP1_MAX_HEADERS) {
                        g_chunk_dec.state = CHUNK_ST_ERROR;
                        *out_consumed = in_pos;
                        *out_written = out_pos;
                        return HTTP1_ERR_TOO_MANY_HEADERS;
                    }
                    {
                        Http1Header *th =
                            &g_chunk_dec.trailers[g_chunk_dec.trailer_count];
                        INT rc = h1_parse_field_line(
                            g_trailer_buf,
                            g_chunk_dec.trailer_line_start,
                            g_chunk_dec.trailer_len,
                            &th->name_off, &th->name_len,
                            &th->val_off, &th->val_len);
                        if (rc != HTTP1_OK) {
                            g_chunk_dec.state = CHUNK_ST_ERROR;
                            *out_consumed = in_pos;
                            *out_written = out_pos;
                            return rc;
                        }
                        g_chunk_dec.trailer_count++;
                        g_chunk_dec.trailer_line_start =
                            g_chunk_dec.trailer_len;
                    }
                } else if (c == '\r') {
                    g_chunk_dec.saw_cr = TRUE;
                    in_pos++;
                } else if (c == '\n') {
                    g_chunk_dec.state = CHUNK_ST_ERROR;
                    *out_consumed = in_pos;
                    *out_written = out_pos;
                    return HTTP1_ERR_SMUGGLE;
                } else {
                    if (g_chunk_dec.trailer_len >= HTTP1_TRAILER_BUF_SIZE) {
                        g_chunk_dec.state = CHUNK_ST_ERROR;
                        *out_consumed = in_pos;
                        *out_written = out_pos;
                        return HTTP1_ERR_OVERFLOW;
                    }
                    g_trailer_buf[g_chunk_dec.trailer_len++] = c;
                    in_pos++;
                }
                break;

            default:
                g_chunk_dec.state = CHUNK_ST_ERROR;
                *out_consumed = in_pos;
                *out_written = out_pos;
                return HTTP1_ERR_CHUNK;
        }
    }

    *out_consumed = in_pos;
    *out_written = out_pos;
    return HTTP1_MORE;
}
