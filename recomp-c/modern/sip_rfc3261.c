/*
 * Modern RFC 3261 SIP message parser, builder, compact header normalizer,
 * and RFC 2617/7616 Digest authentication parameter parser ported to
 * standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF RFC 3261 (SIP: Session Initiation Protocol):
 *       Section 7.1:   Request-Line (INVITE, ACK, BYE, CANCEL, REGISTER, OPTIONS)
 *       Section 7.2:   Status-Line (SIP/2.0 1xx..6xx)
 *       Section 7.3:   Header field folding, parsing, compact forms (7.3.3 / 20)
 *       Section 19.1:  SIP and SIPS URI syntax
 *       Section 20:    Via, From, To, Contact, CSeq, Call-ID, Max-Forwards,
 *                      Content-Length, tag=, branch= parameters
 *   - IETF RFC 2976 (INFO), RFC 3428 (MESSAGE), RFC 6665 (SUBSCRIBE, NOTIFY)
 *   - IETF RFC 2617 / RFC 7616 (HTTP Digest Access Authentication):
 *       WWW-Authenticate / Proxy-Authenticate challenge parsing
 *       Authorization / Proxy-Authorization response parsing and formatting
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define SIP_ABI_VERSION          0x00010000u
#define SIP_SCRATCH_SIZE         8192u
#define SIP_MSG_BUF_SIZE         8192u
#define SIP_STR_BUF_SIZE         1024u

static BYTE  g_sip_scratch[SIP_SCRATCH_SIZE];
static BYTE  g_sip_msg_buf[SIP_MSG_BUF_SIZE];
static BYTE  g_sip_str_buf[SIP_STR_BUF_SIZE];
static DWORD g_sip_builder_len = 0u;
static int32_t g_sip_last_error = 0;

/* ---- Status / error codes ---- */

#define SIP_OK                    0
#define SIP_DONE                  1
#define SIP_MORE                  2
#define SIP_ERR_INVALID          -1
#define SIP_ERR_BUFFER_SMALL     -2
#define SIP_ERR_TRUNCATED        -3
#define SIP_ERR_BAD_START_LINE   -4
#define SIP_ERR_BAD_METHOD       -5
#define SIP_ERR_BAD_VERSION      -6
#define SIP_ERR_BAD_STATUS       -7
#define SIP_ERR_BAD_HEADER       -8
#define SIP_ERR_BAD_URI          -9
#define SIP_ERR_BAD_PARAM       -10
#define SIP_ERR_BAD_AUTH        -11
#define SIP_ERR_NOT_FOUND       -12
#define SIP_ERR_OVERFLOW        -13
#define SIP_ERR_NO_CRLF         -14
#define SIP_ERR_BAD_CSEQ        -15
#define SIP_ERR_BAD_VIA         -16
#define SIP_ERR_BAD_ADDR        -17

/* ---- SIP Method IDs ---- */

#define SIP_METHOD_UNKNOWN        0u
#define SIP_METHOD_INVITE         1u
#define SIP_METHOD_ACK            2u
#define SIP_METHOD_BYE            3u
#define SIP_METHOD_CANCEL         4u
#define SIP_METHOD_REGISTER       5u
#define SIP_METHOD_OPTIONS        6u
#define SIP_METHOD_INFO           7u
#define SIP_METHOD_MESSAGE        8u
#define SIP_METHOD_SUBSCRIBE      9u
#define SIP_METHOD_NOTIFY        10u

/* ---- Digest algorithm IDs (RFC 2617 / RFC 7616) ---- */

#define SIP_ALG_UNKNOWN           0u
#define SIP_ALG_MD5               1u
#define SIP_ALG_MD5_SESS          2u
#define SIP_ALG_SHA256            3u
#define SIP_ALG_SHA256_SESS       4u
#define SIP_ALG_SHA512_256        5u
#define SIP_ALG_SHA512_256_SESS   6u

/* ---- Digest qop bitmask ---- */

#define SIP_QOP_NONE              0u
#define SIP_QOP_AUTH              1u
#define SIP_QOP_AUTH_INT          2u

/* ---- Internal freestanding helpers ---- */

INTERNAL int32_t sip_fail(int32_t code) {
    g_sip_last_error = code;
    return code;
}

INTERNAL void s_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void s_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL DWORD s_cstr_len(const char *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL BYTE s_tolower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL BYTE s_toupper(BYTE c) {
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (BYTE)(c - 32u);
    }
    return c;
}

INTERNAL int s_is_lws(BYTE c) {
    return c == (BYTE)' ' || c == (BYTE)'\t';
}

INTERNAL int s_is_digit(BYTE c) {
    return c >= (BYTE)'0' && c <= (BYTE)'9';
}

INTERNAL int s_is_alpha(BYTE c) {
    return (c >= (BYTE)'A' && c <= (BYTE)'Z') ||
           (c >= (BYTE)'a' && c <= (BYTE)'z');
}

INTERNAL int s_is_hex(BYTE c) {
    return s_is_digit(c) ||
           (c >= (BYTE)'A' && c <= (BYTE)'F') ||
           (c >= (BYTE)'a' && c <= (BYTE)'f');
}

INTERNAL int s_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (int)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return (int)(c - (BYTE)'A' + 10);
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return (int)(c - (BYTE)'a' + 10);
    }
    return -1;
}

/* RFC 3261 Section 25.1: token = 1*(alphanum / "-" / "." / "!" / "%" / "*" / "_" / "+" / "`" / "'" / "~") */
INTERNAL int s_is_token_char(BYTE c) {
    if (s_is_alpha(c) || s_is_digit(c)) {
        return 1;
    }
    switch (c) {
        case (BYTE)'-':
        case (BYTE)'.':
        case (BYTE)'!':
        case (BYTE)'%':
        case (BYTE)'*':
        case (BYTE)'_':
        case (BYTE)'+':
        case (BYTE)'`':
        case (BYTE)'\'':
        case (BYTE)'~':
            return 1;
        default:
            return 0;
    }
}

INTERNAL int s_eq_exact(const BYTE *a, DWORD a_len, const char *lit) {
    DWORD lit_len = s_cstr_len(lit);
    DWORD i;
    if (a_len != lit_len) {
        return 0;
    }
    for (i = 0u; i < lit_len; i++) {
        if (a[i] != (BYTE)lit[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int s_eq_ci(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return 0;
    }
    for (i = 0u; i < a_len; i++) {
        if (s_tolower(a[i]) != s_tolower(b[i])) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int s_eq_ci_lit(const BYTE *a, DWORD a_len, const char *lit) {
    DWORD lit_len = s_cstr_len(lit);
    DWORD i;
    if (a_len != lit_len) {
        return 0;
    }
    for (i = 0u; i < lit_len; i++) {
        if (s_tolower(a[i]) != s_tolower((BYTE)lit[i])) {
            return 0;
        }
    }
    return 1;
}

INTERNAL void s_trim(const BYTE *in, DWORD in_len, DWORD *off_out, DWORD *len_out) {
    DWORD s = 0u;
    DWORD e = in_len;
    while (s < e && s_is_lws(in[s])) {
        s++;
    }
    while (e > s && s_is_lws(in[e - 1u])) {
        e--;
    }
    *off_out = s;
    *len_out = e - s;
}

INTERNAL int32_t s_write_bytes(BYTE *out, DWORD cap, DWORD *pos_io, const BYTE *src, DWORD len) {
    DWORD pos = *pos_io;
    if (len > cap || pos > cap - len) {
        return SIP_ERR_BUFFER_SMALL;
    }
    if (len > 0u) {
        s_copy(out + pos, src, len);
    }
    *pos_io = pos + len;
    return SIP_OK;
}

INTERNAL int32_t s_write_byte(BYTE *out, DWORD cap, DWORD *pos_io, BYTE b) {
    if (*pos_io >= cap) {
        return SIP_ERR_BUFFER_SMALL;
    }
    out[*pos_io] = b;
    *pos_io = *pos_io + 1u;
    return SIP_OK;
}

INTERNAL int32_t s_write_cstr(BYTE *out, DWORD cap, DWORD *pos_io, const char *lit) {
    DWORD len = s_cstr_len(lit);
    return s_write_bytes(out, cap, pos_io, (const BYTE *)lit, len);
}

INTERNAL int32_t s_write_u32(BYTE *out, DWORD cap, DWORD *pos_io, DWORD val) {
    BYTE tmp[16];
    DWORD n = 0u;
    DWORD i;
    if (val == 0u) {
        return s_write_byte(out, cap, pos_io, (BYTE)'0');
    }
    while (val > 0u && n < sizeof(tmp)) {
        tmp[n++] = (BYTE)((val % 10u) + (DWORD)'0');
        val /= 10u;
    }
    for (i = 0u; i < n; i++) {
        int32_t rc = s_write_byte(out, cap, pos_io, tmp[n - 1u - i]);
        if (rc != SIP_OK) {
            return rc;
        }
    }
    return SIP_OK;
}

INTERNAL int32_t s_parse_u32(const BYTE *s, DWORD len, DWORD *out_val) {
    DWORD i;
    DWORD acc = 0u;
    if (len == 0u) {
        return SIP_ERR_INVALID;
    }
    for (i = 0u; i < len; i++) {
        DWORD d;
        if (!s_is_digit(s[i])) {
            return SIP_ERR_INVALID;
        }
        d = (DWORD)(s[i] - (BYTE)'0');
        if (acc > (0xFFFFFFFFu - d) / 10u) {
            return SIP_ERR_OVERFLOW;
        }
        acc = acc * 10u + d;
    }
    *out_val = acc;
    return SIP_OK;
}

INTERNAL int32_t s_write_quoted(BYTE *out, DWORD cap, DWORD *pos_io, const BYTE *val, DWORD len) {
    DWORD i;
    int32_t rc = s_write_byte(out, cap, pos_io, (BYTE)'"');
    if (rc != SIP_OK) {
        return rc;
    }
    for (i = 0u; i < len; i++) {
        if (val[i] == (BYTE)'"' || val[i] == (BYTE)'\\') {
            rc = s_write_byte(out, cap, pos_io, (BYTE)'\\');
            if (rc != SIP_OK) {
                return rc;
            }
        }
        rc = s_write_byte(out, cap, pos_io, val[i]);
        if (rc != SIP_OK) {
            return rc;
        }
    }
    return s_write_byte(out, cap, pos_io, (BYTE)'"');
}

INTERNAL int32_t s_copy_out(BYTE *out, DWORD out_cap, const BYTE *src, DWORD src_len, DWORD *out_len) {
    if (out_len != NULL) {
        *out_len = src_len;
    }
    if (out == NULL) {
        return SIP_OK;
    }
    if (src_len > out_cap) {
        return SIP_ERR_BUFFER_SMALL;
    }
    if (src_len > 0u) {
        s_copy(out, src, src_len);
    }
    if (src_len < out_cap) {
        out[src_len] = 0u;
    }
    return SIP_OK;
}

INTERNAL int32_t s_find_crlf(const BYTE *buf, DWORD len, DWORD start, DWORD *out_pos) {
    DWORD i;
    if (start >= len) {
        return SIP_ERR_NO_CRLF;
    }
    for (i = start; i + 1u < len; i++) {
        if (buf[i] == (BYTE)'\r' && buf[i + 1u] == (BYTE)'\n') {
            *out_pos = i;
            return SIP_OK;
        }
    }
    return SIP_ERR_NO_CRLF;
}

/* ---- Compact header mapping table (RFC 3261 Section 7.3.3 & 20) ---- */

INTERNAL const char *s_compact_expand_lit(BYTE ch) {
    switch (s_tolower(ch)) {
        case (BYTE)'f': return "From";
        case (BYTE)'t': return "To";
        case (BYTE)'v': return "Via";
        case (BYTE)'i': return "Call-ID";
        case (BYTE)'l': return "Content-Length";
        case (BYTE)'m': return "Contact";
        case (BYTE)'c': return "Content-Type";
        case (BYTE)'k': return "Supported";
        case (BYTE)'s': return "Subject";
        case (BYTE)'e': return "Content-Encoding";
        default:        return NULL;
    }
}

INTERNAL const char *s_method_to_lit(DWORD method) {
    switch (method) {
        case SIP_METHOD_INVITE:    return "INVITE";
        case SIP_METHOD_ACK:       return "ACK";
        case SIP_METHOD_BYE:       return "BYE";
        case SIP_METHOD_CANCEL:    return "CANCEL";
        case SIP_METHOD_REGISTER:  return "REGISTER";
        case SIP_METHOD_OPTIONS:   return "OPTIONS";
        case SIP_METHOD_INFO:      return "INFO";
        case SIP_METHOD_MESSAGE:   return "MESSAGE";
        case SIP_METHOD_SUBSCRIBE: return "SUBSCRIBE";
        case SIP_METHOD_NOTIFY:    return "NOTIFY";
        default:                   return NULL;
    }
}

INTERNAL const char *s_reason_default_lit(DWORD status) {
    switch (status) {
        case 100u: return "Trying";
        case 180u: return "Ringing";
        case 181u: return "Call Is Being Forwarded";
        case 182u: return "Queued";
        case 183u: return "Session Progress";
        case 200u: return "OK";
        case 202u: return "Accepted";
        case 300u: return "Multiple Choices";
        case 301u: return "Moved Permanently";
        case 302u: return "Moved Temporarily";
        case 305u: return "Use Proxy";
        case 380u: return "Alternative Service";
        case 400u: return "Bad Request";
        case 401u: return "Unauthorized";
        case 402u: return "Payment Required";
        case 403u: return "Forbidden";
        case 404u: return "Not Found";
        case 405u: return "Method Not Allowed";
        case 406u: return "Not Acceptable";
        case 407u: return "Proxy Authentication Required";
        case 408u: return "Request Timeout";
        case 410u: return "Gone";
        case 413u: return "Request Entity Too Large";
        case 414u: return "Request-URI Too Long";
        case 415u: return "Unsupported Media Type";
        case 420u: return "Bad Extension";
        case 423u: return "Interval Too Brief";
        case 480u: return "Temporarily Unavailable";
        case 481u: return "Call/Transaction Does Not Exist";
        case 482u: return "Loop Detected";
        case 483u: return "Too Many Hops";
        case 484u: return "Address Incomplete";
        case 485u: return "Ambiguous";
        case 486u: return "Busy Here";
        case 487u: return "Request Terminated";
        case 488u: return "Not Acceptable Here";
        case 491u: return "Request Pending";
        case 500u: return "Server Internal Error";
        case 501u: return "Not Implemented";
        case 502u: return "Bad Gateway";
        case 503u: return "Service Unavailable";
        case 504u: return "Server Time-out";
        case 505u: return "Version Not Supported";
        case 513u: return "Message Too Large";
        case 600u: return "Busy Everywhere";
        case 603u: return "Decline";
        case 604u: return "Does Not Exist Anywhere";
        case 606u: return "Not Acceptable";
        default:   return "Unknown";
    }
}

INTERNAL DWORD s_parse_alg_id(const BYTE *val, DWORD len) {
    if (len == 0u || s_eq_ci_lit(val, len, "MD5")) {
        return SIP_ALG_MD5;
    }
    if (s_eq_ci_lit(val, len, "MD5-sess")) {
        return SIP_ALG_MD5_SESS;
    }
    if (s_eq_ci_lit(val, len, "SHA-256")) {
        return SIP_ALG_SHA256;
    }
    if (s_eq_ci_lit(val, len, "SHA-256-sess")) {
        return SIP_ALG_SHA256_SESS;
    }
    if (s_eq_ci_lit(val, len, "SHA-512-256")) {
        return SIP_ALG_SHA512_256;
    }
    if (s_eq_ci_lit(val, len, "SHA-512-256-sess")) {
        return SIP_ALG_SHA512_256_SESS;
    }
    return SIP_ALG_UNKNOWN;
}

INTERNAL DWORD s_parse_qop_mask(const BYTE *val, DWORD len) {
    DWORD mask = SIP_QOP_NONE;
    DWORD i = 0u;
    while (i < len) {
        DWORD start;
        DWORD end;
        DWORD t_off;
        DWORD t_len;
        while (i < len && (s_is_lws(val[i]) || val[i] == (BYTE)',')) {
            i++;
        }
        start = i;
        while (i < len && val[i] != (BYTE)',') {
            i++;
        }
        end = i;
        s_trim(val + start, end - start, &t_off, &t_len);
        if (s_eq_ci_lit(val + start + t_off, t_len, "auth")) {
            mask |= SIP_QOP_AUTH;
        } else if (s_eq_ci_lit(val + start + t_off, t_len, "auth-int")) {
            mask |= SIP_QOP_AUTH_INT;
        }
        if (i < len && val[i] == (BYTE)',') {
            i++;
        }
    }
    return mask;
}

INTERNAL int32_t s_parse_hex_u32(const BYTE *s, DWORD len, DWORD *out_val) {
    DWORD i;
    DWORD acc = 0u;
    if (len == 0u || len > 8u) {
        return SIP_ERR_BAD_AUTH;
    }
    for (i = 0u; i < len; i++) {
        int hv = s_hex_val(s[i]);
        if (hv < 0) {
            return SIP_ERR_BAD_AUTH;
        }
        acc = (acc << 4) | (DWORD)hv;
    }
    *out_val = acc;
    return SIP_OK;
}

/* ---- Exported ABI / buffer helpers ---- */

WASM_EXPORT DWORD sip_abi_version(void) {
    return SIP_ABI_VERSION;
}

WASM_EXPORT BYTE *sip_scratch_ptr(void) {
    return g_sip_scratch;
}

WASM_EXPORT DWORD sip_scratch_size(void) {
    return SIP_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *sip_msg_buf_ptr(void) {
    return g_sip_msg_buf;
}

WASM_EXPORT DWORD sip_msg_buf_size(void) {
    return SIP_MSG_BUF_SIZE;
}

WASM_EXPORT BYTE *sip_str_buf_ptr(void) {
    return g_sip_str_buf;
}

WASM_EXPORT DWORD sip_str_buf_size(void) {
    return SIP_STR_BUF_SIZE;
}

WASM_EXPORT int32_t sip_last_error(void) {
    return g_sip_last_error;
}

WASM_EXPORT void sip_reset(void) {
    s_zero(g_sip_scratch, SIP_SCRATCH_SIZE);
    s_zero(g_sip_msg_buf, SIP_MSG_BUF_SIZE);
    s_zero(g_sip_str_buf, SIP_STR_BUF_SIZE);
    g_sip_builder_len = 0u;
    g_sip_last_error = SIP_OK;
}

/* ---- Token, method, reason phrase helpers ---- */

WASM_EXPORT DWORD sip_is_valid_token(const BYTE *s, DWORD len) {
    DWORD i;
    if (s == NULL || len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (!s_is_token_char(s[i])) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT DWORD sip_method_from_name(const BYTE *name, DWORD len) {
    if (name == NULL || len == 0u) {
        return SIP_METHOD_UNKNOWN;
    }
    if (s_eq_exact(name, len, "INVITE"))    return SIP_METHOD_INVITE;
    if (s_eq_exact(name, len, "ACK"))       return SIP_METHOD_ACK;
    if (s_eq_exact(name, len, "BYE"))       return SIP_METHOD_BYE;
    if (s_eq_exact(name, len, "CANCEL"))    return SIP_METHOD_CANCEL;
    if (s_eq_exact(name, len, "REGISTER"))  return SIP_METHOD_REGISTER;
    if (s_eq_exact(name, len, "OPTIONS"))   return SIP_METHOD_OPTIONS;
    if (s_eq_exact(name, len, "INFO"))      return SIP_METHOD_INFO;
    if (s_eq_exact(name, len, "MESSAGE"))   return SIP_METHOD_MESSAGE;
    if (s_eq_exact(name, len, "SUBSCRIBE")) return SIP_METHOD_SUBSCRIBE;
    if (s_eq_exact(name, len, "NOTIFY"))    return SIP_METHOD_NOTIFY;
    return SIP_METHOD_UNKNOWN;
}

WASM_EXPORT int32_t sip_method_name(DWORD method, BYTE *out, DWORD out_cap) {
    const char *lit = s_method_to_lit(method);
    DWORD len;
    if (lit == NULL) {
        return sip_fail(SIP_ERR_BAD_METHOD);
    }
    len = s_cstr_len(lit);
    if (out != NULL) {
        if (len > out_cap) {
            return sip_fail(SIP_ERR_BUFFER_SMALL);
        }
        s_copy(out, (const BYTE *)lit, len);
        if (len < out_cap) {
            out[len] = 0u;
        }
    }
    g_sip_last_error = SIP_OK;
    return (int32_t)len;
}

WASM_EXPORT int32_t sip_status_reason_default(DWORD status_code, BYTE *out, DWORD out_cap) {
    const char *lit = s_reason_default_lit(status_code);
    DWORD len = s_cstr_len(lit);
    if (status_code < 100u || status_code > 699u) {
        return sip_fail(SIP_ERR_BAD_STATUS);
    }
    if (out != NULL) {
        if (len > out_cap) {
            return sip_fail(SIP_ERR_BUFFER_SMALL);
        }
        s_copy(out, (const BYTE *)lit, len);
        if (len < out_cap) {
            out[len] = 0u;
        }
    }
    g_sip_last_error = SIP_OK;
    return (int32_t)len;
}

/* ---- Compact header normalization ---- */

WASM_EXPORT int32_t sip_expand_compact_header(const BYTE *name, DWORD name_len, BYTE *out, DWORD out_cap) {
    const char *expanded = NULL;
    DWORD len;
    if (name == NULL || name_len == 0u) {
        return sip_fail(SIP_ERR_BAD_HEADER);
    }
    if (name_len == 1u) {
        expanded = s_compact_expand_lit(name[0]);
    }
    if (expanded != NULL) {
        len = s_cstr_len(expanded);
        if (out != NULL) {
            if (len > out_cap) {
                return sip_fail(SIP_ERR_BUFFER_SMALL);
            }
            s_copy(out, (const BYTE *)expanded, len);
            if (len < out_cap) {
                out[len] = 0u;
            }
        }
        g_sip_last_error = SIP_OK;
        return (int32_t)len;
    }
    if (out != NULL) {
        if (name_len > out_cap) {
            return sip_fail(SIP_ERR_BUFFER_SMALL);
        }
        s_copy(out, name, name_len);
        if (name_len < out_cap) {
            out[name_len] = 0u;
        }
    }
    g_sip_last_error = SIP_OK;
    return (int32_t)name_len;
}

WASM_EXPORT DWORD sip_header_name_eq(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    const BYTE *ea = a;
    DWORD ea_len = a_len;
    const BYTE *eb = b;
    DWORD eb_len = b_len;
    const char *lit;

    if (a == NULL || b == NULL || a_len == 0u || b_len == 0u) {
        return 0u;
    }
    if (a_len == 1u) {
        lit = s_compact_expand_lit(a[0]);
        if (lit != NULL) {
            ea = (const BYTE *)lit;
            ea_len = s_cstr_len(lit);
        }
    }
    if (b_len == 1u) {
        lit = s_compact_expand_lit(b[0]);
        if (lit != NULL) {
            eb = (const BYTE *)lit;
            eb_len = s_cstr_len(lit);
        }
    }
    return s_eq_ci(ea, ea_len, eb, eb_len) ? 1u : 0u;
}

/* ---- Message framing & start-line parsing / formatting ---- */

/* Returns byte offset of the message body (just after \r\n\r\n), or 0 if incomplete. */
WASM_EXPORT DWORD sip_find_header_end(const BYTE *msg, DWORD msg_len) {
    DWORD i;
    if (msg == NULL || msg_len < 4u) {
        return 0u;
    }
    for (i = 0u; i + 3u < msg_len; i++) {
        if (msg[i] == (BYTE)'\r' && msg[i + 1u] == (BYTE)'\n' &&
            msg[i + 2u] == (BYTE)'\r' && msg[i + 3u] == (BYTE)'\n') {
            return i + 4u;
        }
    }
    return 0u;
}

INTERNAL int32_t s_parse_sip_version(const BYTE *s, DWORD len, DWORD *major_out, DWORD *minor_out) {
    DWORD slash = 0u;
    DWORD dot = 0u;
    DWORD i;
    DWORD maj = 0u;
    DWORD min = 0u;

    if (len < 7u) {
        return SIP_ERR_BAD_VERSION;
    }
    if (s_tolower(s[0]) != (BYTE)'s' || s_tolower(s[1]) != (BYTE)'i' ||
        s_tolower(s[2]) != (BYTE)'p' || s[3] != (BYTE)'/') {
        return SIP_ERR_BAD_VERSION;
    }
    slash = 3u;
    dot = slash + 1u;
    for (i = slash + 1u; i < len; i++) {
        if (s[i] == (BYTE)'.') {
            dot = i;
            break;
        }
    }
    if (dot <= slash + 1u || dot + 1u >= len) {
        return SIP_ERR_BAD_VERSION;
    }
    if (s_parse_u32(s + slash + 1u, dot - (slash + 1u), &maj) != SIP_OK) {
        return SIP_ERR_BAD_VERSION;
    }
    if (s_parse_u32(s + dot + 1u, len - (dot + 1u), &min) != SIP_OK) {
        return SIP_ERR_BAD_VERSION;
    }
    if (major_out != NULL) *major_out = maj;
    if (minor_out != NULL) *minor_out = min;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_parse_start_line(
    const BYTE *line,
    DWORD line_len,
    DWORD *out_is_response,
    DWORD *out_method_or_status,
    DWORD *out_ver_major,
    DWORD *out_ver_minor,
    DWORD *out_arg_off,
    DWORD *out_arg_len
) {
    DWORD sp1 = 0u;
    DWORD sp2 = 0u;
    DWORD i;
    int found_sp1 = 0;
    int found_sp2 = 0;
    DWORD maj = 0u;
    DWORD min = 0u;

    if (line == NULL || line_len == 0u) {
        return sip_fail(SIP_ERR_BAD_START_LINE);
    }
    /* Strip trailing CRLF if caller passed full line including terminator. */
    if (line_len >= 2u && line[line_len - 2u] == (BYTE)'\r' && line[line_len - 1u] == (BYTE)'\n') {
        line_len -= 2u;
    }

    for (i = 0u; i < line_len; i++) {
        if (line[i] == (BYTE)' ') {
            sp1 = i;
            found_sp1 = 1;
            break;
        }
    }
    if (!found_sp1 || sp1 == 0u) {
        return sip_fail(SIP_ERR_BAD_START_LINE);
    }
    for (i = sp1 + 1u; i < line_len; i++) {
        if (line[i] == (BYTE)' ') {
            sp2 = i;
            found_sp2 = 1;
            break;
        }
    }
    if (!found_sp2 || sp2 <= sp1 + 1u) {
        return sip_fail(SIP_ERR_BAD_START_LINE);
    }

    /* Status-Line: SIP/2.0 SP Status-Code SP Reason-Phrase */
    if (s_parse_sip_version(line, sp1, &maj, &min) == SIP_OK) {
        DWORD status_len = sp2 - (sp1 + 1u);
        DWORD status = 0u;
        if (maj != 2u || min != 0u) {
            return sip_fail(SIP_ERR_BAD_VERSION);
        }
        if (status_len != 3u || s_parse_u32(line + sp1 + 1u, status_len, &status) != SIP_OK) {
            return sip_fail(SIP_ERR_BAD_STATUS);
        }
        if (status < 100u || status > 699u) {
            return sip_fail(SIP_ERR_BAD_STATUS);
        }
        if (out_is_response != NULL) *out_is_response = 1u;
        if (out_method_or_status != NULL) *out_method_or_status = status;
        if (out_ver_major != NULL) *out_ver_major = maj;
        if (out_ver_minor != NULL) *out_ver_minor = min;
        if (out_arg_off != NULL) *out_arg_off = sp2 + 1u;
        if (out_arg_len != NULL) *out_arg_len = line_len - (sp2 + 1u);
        g_sip_last_error = SIP_OK;
        return SIP_OK;
    }

    /* Request-Line: Method SP Request-URI SP SIP/2.0 */
    {
        DWORD uri_off = sp1 + 1u;
        DWORD uri_len = sp2 - uri_off;
        DWORD ver_off = sp2 + 1u;
        DWORD ver_len = line_len - ver_off;
        DWORD method_id;

        if (!sip_is_valid_token(line, sp1)) {
            return sip_fail(SIP_ERR_BAD_METHOD);
        }
        if (s_parse_sip_version(line + ver_off, ver_len, &maj, &min) != SIP_OK) {
            return sip_fail(SIP_ERR_BAD_VERSION);
        }
        if (maj != 2u || min != 0u) {
            return sip_fail(SIP_ERR_BAD_VERSION);
        }
        if (uri_len == 0u) {
            return sip_fail(SIP_ERR_BAD_URI);
        }
        method_id = sip_method_from_name(line, sp1);
        if (out_is_response != NULL) *out_is_response = 0u;
        if (out_method_or_status != NULL) *out_method_or_status = method_id;
        if (out_ver_major != NULL) *out_ver_major = maj;
        if (out_ver_minor != NULL) *out_ver_minor = min;
        if (out_arg_off != NULL) *out_arg_off = uri_off;
        if (out_arg_len != NULL) *out_arg_len = uri_len;
        g_sip_last_error = SIP_OK;
        return SIP_OK;
    }
}

WASM_EXPORT int32_t sip_parse_request_line(
    const BYTE *msg,
    DWORD msg_len,
    BYTE *method_out,
    DWORD method_cap,
    DWORD *method_len_out,
    BYTE *uri_out,
    DWORD uri_cap,
    DWORD *uri_len_out,
    DWORD *method_id_out
) {
    DWORD line_end = msg_len;
    DWORD crlf;
    DWORD is_resp = 0u;
    DWORD method_id = 0u;
    DWORD arg_off = 0u;
    DWORD arg_len = 0u;
    DWORD sp1 = 0u;
    DWORD i;
    int32_t rc;

    if (msg == NULL || msg_len == 0u) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if (s_find_crlf(msg, msg_len, 0u, &crlf) == SIP_OK) {
        line_end = crlf;
    }
    rc = sip_parse_start_line(msg, line_end, &is_resp, &method_id, NULL, NULL, &arg_off, &arg_len);
    if (rc != SIP_OK) {
        return rc;
    }
    if (is_resp != 0u) {
        return sip_fail(SIP_ERR_BAD_START_LINE);
    }
    for (i = 0u; i < line_end; i++) {
        if (msg[i] == (BYTE)' ') {
            sp1 = i;
            break;
        }
    }
    rc = s_copy_out(method_out, method_cap, msg, sp1, method_len_out);
    if (rc != SIP_OK) {
        return sip_fail(rc);
    }
    rc = s_copy_out(uri_out, uri_cap, msg + arg_off, arg_len, uri_len_out);
    if (rc != SIP_OK) {
        return sip_fail(rc);
    }
    if (method_id_out != NULL) {
        *method_id_out = method_id;
    }
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_parse_status_line(
    const BYTE *msg,
    DWORD msg_len,
    DWORD *status_out,
    BYTE *reason_out,
    DWORD reason_cap,
    DWORD *reason_len_out
) {
    DWORD line_end = msg_len;
    DWORD crlf;
    DWORD is_resp = 0u;
    DWORD status = 0u;
    DWORD arg_off = 0u;
    DWORD arg_len = 0u;
    int32_t rc;

    if (msg == NULL || msg_len == 0u) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if (s_find_crlf(msg, msg_len, 0u, &crlf) == SIP_OK) {
        line_end = crlf;
    }
    rc = sip_parse_start_line(msg, line_end, &is_resp, &status, NULL, NULL, &arg_off, &arg_len);
    if (rc != SIP_OK) {
        return rc;
    }
    if (is_resp == 0u) {
        return sip_fail(SIP_ERR_BAD_START_LINE);
    }
    if (status_out != NULL) {
        *status_out = status;
    }
    rc = s_copy_out(reason_out, reason_cap, msg + arg_off, arg_len, reason_len_out);
    if (rc != SIP_OK) {
        return sip_fail(rc);
    }
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_parse_message_summary(
    const BYTE *msg,
    DWORD msg_len,
    DWORD *is_resp_out,
    DWORD *method_or_status_out,
    DWORD *hdr_block_off_out,
    DWORD *hdr_block_len_out,
    DWORD *body_off_out,
    DWORD *body_len_out
) {
    DWORD crlf;
    DWORD body_off;
    DWORD hdr_off;
    DWORD hdr_len;
    int32_t rc;

    if (msg == NULL || msg_len == 0u) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if (s_find_crlf(msg, msg_len, 0u, &crlf) != SIP_OK) {
        return sip_fail(SIP_ERR_NO_CRLF);
    }
    rc = sip_parse_start_line(msg, crlf, is_resp_out, method_or_status_out, NULL, NULL, NULL, NULL);
    if (rc != SIP_OK) {
        return rc;
    }
    body_off = sip_find_header_end(msg, msg_len);
    hdr_off = crlf + 2u;
    if (body_off == 0u) {
        hdr_len = msg_len - hdr_off;
        if (hdr_block_off_out != NULL) *hdr_block_off_out = hdr_off;
        if (hdr_block_len_out != NULL) *hdr_block_len_out = hdr_len;
        if (body_off_out != NULL) *body_off_out = 0u;
        if (body_len_out != NULL) *body_len_out = 0u;
        g_sip_last_error = SIP_MORE;
        return SIP_MORE;
    }
    hdr_len = (body_off >= hdr_off + 2u) ? (body_off - 2u - hdr_off) : 0u;
    if (hdr_block_off_out != NULL) *hdr_block_off_out = hdr_off;
    if (hdr_block_len_out != NULL) *hdr_block_len_out = hdr_len;
    if (body_off_out != NULL) *body_off_out = body_off;
    if (body_len_out != NULL) *body_len_out = msg_len - body_off;
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_format_request_line(
    DWORD method_id,
    const BYTE *method_opt,
    DWORD method_opt_len,
    const BYTE *uri,
    DWORD uri_len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 0u;
    const char *m_lit = NULL;
    int32_t rc;

    if (uri == NULL || uri_len == 0u || out == NULL) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if (method_id != SIP_METHOD_UNKNOWN) {
        m_lit = s_method_to_lit(method_id);
        if (m_lit == NULL) {
            return sip_fail(SIP_ERR_BAD_METHOD);
        }
        rc = s_write_cstr(out, out_cap, &pos, m_lit);
    } else {
        if (method_opt == NULL || !sip_is_valid_token(method_opt, method_opt_len)) {
            return sip_fail(SIP_ERR_BAD_METHOD);
        }
        rc = s_write_bytes(out, out_cap, &pos, method_opt, method_opt_len);
    }
    if (rc != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_byte(out, out_cap, &pos, (BYTE)' ')) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_bytes(out, out_cap, &pos, uri, uri_len)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_cstr(out, out_cap, &pos, " SIP/2.0\r\n")) != SIP_OK) return sip_fail(rc);
    if (pos < out_cap) out[pos] = 0u;
    g_sip_last_error = SIP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t sip_format_status_line(
    DWORD status_code,
    const BYTE *reason_opt,
    DWORD reason_opt_len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 0u;
    int32_t rc;

    if (out == NULL || status_code < 100u || status_code > 699u) {
        return sip_fail(SIP_ERR_BAD_STATUS);
    }
    if ((rc = s_write_cstr(out, out_cap, &pos, "SIP/2.0 ")) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_u32(out, out_cap, &pos, status_code)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_byte(out, out_cap, &pos, (BYTE)' ')) != SIP_OK) return sip_fail(rc);
    if (reason_opt != NULL && reason_opt_len > 0u) {
        rc = s_write_bytes(out, out_cap, &pos, reason_opt, reason_opt_len);
    } else {
        rc = s_write_cstr(out, out_cap, &pos, s_reason_default_lit(status_code));
    }
    if (rc != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_cstr(out, out_cap, &pos, "\r\n")) != SIP_OK) return sip_fail(rc);
    if (pos < out_cap) out[pos] = 0u;
    g_sip_last_error = SIP_OK;
    return (int32_t)pos;
}

/* ---- Header iterator (compact-form expansion + obs-fold unfolding) ---- */

WASM_EXPORT int32_t sip_header_next(
    const BYTE *msg,
    DWORD msg_len,
    DWORD *cursor_io,
    BYTE *name_out,
    DWORD name_cap,
    DWORD *name_len_out,
    BYTE *val_out,
    DWORD val_cap,
    DWORD *val_len_out
) {
    DWORD cur;
    DWORD line_end;
    DWORD colon;
    DWORD name_off;
    DWORD name_len;
    DWORD val_pos = 0u;
    DWORD v_start;
    DWORD v_end;
    DWORD t_off;
    DWORD t_len;
    int found_colon = 0;
    int32_t rc;

    if (msg == NULL || cursor_io == NULL) {
        return sip_fail(SIP_ERR_INVALID);
    }
    cur = *cursor_io;
    if (cur >= msg_len) {
        return SIP_DONE;
    }
    /* Empty line marks end of header block. */
    if (cur + 1u < msg_len && msg[cur] == (BYTE)'\r' && msg[cur + 1u] == (BYTE)'\n') {
        *cursor_io = cur + 2u;
        return SIP_DONE;
    }
    if (s_find_crlf(msg, msg_len, cur, &line_end) != SIP_OK) {
        return sip_fail(SIP_ERR_TRUNCATED);
    }
    for (colon = cur; colon < line_end; colon++) {
        if (msg[colon] == (BYTE)':') {
            found_colon = 1;
            break;
        }
    }
    if (!found_colon) {
        return sip_fail(SIP_ERR_BAD_HEADER);
    }

    s_trim(msg + cur, colon - cur, &t_off, &t_len);
    name_off = cur + t_off;
    name_len = t_len;
    if (name_len == 0u || !sip_is_valid_token(msg + name_off, name_len)) {
        return sip_fail(SIP_ERR_BAD_HEADER);
    }

    rc = sip_expand_compact_header(msg + name_off, name_len, name_out, name_cap);
    if (rc < 0) {
        return rc;
    }
    if (name_len_out != NULL) {
        *name_len_out = (DWORD)rc;
    }

    /* Copy initial header value. */
    v_start = colon + 1u;
    v_end = line_end;
    s_trim(msg + v_start, v_end - v_start, &t_off, &t_len);
    if (val_out != NULL && t_len > 0u) {
        rc = s_write_bytes(val_out, val_cap, &val_pos, msg + v_start + t_off, t_len);
        if (rc != SIP_OK) {
            return sip_fail(rc);
        }
    } else {
        val_pos += t_len;
    }
    cur = line_end + 2u;

    /* Unfold RFC 3261 obs-fold continuation lines starting with SP or HTAB. */
    while (cur < msg_len && s_is_lws(msg[cur])) {
        if (s_find_crlf(msg, msg_len, cur, &line_end) != SIP_OK) {
            return sip_fail(SIP_ERR_TRUNCATED);
        }
        s_trim(msg + cur, line_end - cur, &t_off, &t_len);
        if (t_len > 0u) {
            if (val_pos > 0u) {
                if (val_out != NULL) {
                    rc = s_write_byte(val_out, val_cap, &val_pos, (BYTE)' ');
                    if (rc != SIP_OK) return sip_fail(rc);
                } else {
                    val_pos += 1u;
                }
            }
            if (val_out != NULL) {
                rc = s_write_bytes(val_out, val_cap, &val_pos, msg + cur + t_off, t_len);
                if (rc != SIP_OK) return sip_fail(rc);
            } else {
                val_pos += t_len;
            }
        }
        cur = line_end + 2u;
    }

    if (val_out != NULL && val_pos < val_cap) {
        val_out[val_pos] = 0u;
    }
    if (val_len_out != NULL) {
        *val_len_out = val_pos;
    }
    *cursor_io = cur;
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_header_find(
    const BYTE *msg,
    DWORD msg_len,
    const BYTE *target_name,
    DWORD target_len,
    DWORD index,
    BYTE *val_out,
    DWORD val_cap,
    DWORD *val_len_out
) {
    DWORD cur = 0u;
    DWORD crlf;
    DWORD match = 0u;
    BYTE name_buf[128];
    DWORD name_len = 0u;
    DWORD v_len = 0u;
    int32_t rc;

    if (msg == NULL || target_name == NULL || target_len == 0u) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if (s_find_crlf(msg, msg_len, 0u, &crlf) != SIP_OK) {
        return sip_fail(SIP_ERR_NO_CRLF);
    }
    cur = crlf + 2u;

    for (;;) {
        DWORD saved_cur = cur;
        rc = sip_header_next(msg, msg_len, &cur, name_buf, sizeof(name_buf), &name_len, NULL, 0u, &v_len);
        if (rc == SIP_DONE) {
            break;
        }
        if (rc != SIP_OK) {
            return rc;
        }
        if (sip_header_name_eq(name_buf, name_len, target_name, target_len)) {
            if (match == index) {
                cur = saved_cur;
                return sip_header_next(msg, msg_len, &cur, name_buf, sizeof(name_buf), &name_len, val_out, val_cap, val_len_out);
            }
            match++;
        }
    }
    return sip_fail(SIP_ERR_NOT_FOUND);
}

WASM_EXPORT int32_t sip_header_append(
    BYTE *buf,
    DWORD buf_cap,
    DWORD *pos_io,
    const BYTE *name,
    DWORD name_len,
    const BYTE *val,
    DWORD val_len
) {
    int32_t rc;
    if (buf == NULL || pos_io == NULL || name == NULL || name_len == 0u) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if ((rc = s_write_bytes(buf, buf_cap, pos_io, name, name_len)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_cstr(buf, buf_cap, pos_io, ": ")) != SIP_OK) return sip_fail(rc);
    if (val != NULL && val_len > 0u) {
        if ((rc = s_write_bytes(buf, buf_cap, pos_io, val, val_len)) != SIP_OK) return sip_fail(rc);
    }
    if ((rc = s_write_cstr(buf, buf_cap, pos_io, "\r\n")) != SIP_OK) return sip_fail(rc);
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

/* ---- Generic semicolon parameter extractor (;tag=..., ;branch=...) ---- */

WASM_EXPORT int32_t sip_param_get(
    const BYTE *val,
    DWORD val_len,
    const BYTE *param_name,
    DWORD param_len,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD i = 0u;
    int in_quotes = 0;
    int angle_depth = 0;

    if (val == NULL || param_name == NULL || param_len == 0u) {
        return sip_fail(SIP_ERR_INVALID);
    }

    while (i < val_len) {
        BYTE c = val[i];
        if (in_quotes) {
            if (c == (BYTE)'\\' && i + 1u < val_len) {
                i += 2u;
                continue;
            }
            if (c == (BYTE)'"') {
                in_quotes = 0;
            }
            i++;
            continue;
        }
        if (c == (BYTE)'"') {
            in_quotes = 1;
            i++;
            continue;
        }
        if (c == (BYTE)'<') {
            angle_depth++;
            i++;
            continue;
        }
        if (c == (BYTE)'>' && angle_depth > 0) {
            angle_depth--;
            i++;
            continue;
        }
        if (c == (BYTE)';' && angle_depth == 0) {
            DWORD k_start;
            DWORD k_end;
            DWORD v_start;
            DWORD v_end;
            DWORD t_off;
            DWORD t_len;
            DWORD pos = 0u;

            i++;
            while (i < val_len && s_is_lws(val[i])) {
                i++;
            }
            k_start = i;
            while (i < val_len && val[i] != (BYTE)'=' && val[i] != (BYTE)';') {
                i++;
            }
            k_end = i;
            s_trim(val + k_start, k_end - k_start, &t_off, &t_len);
            if (s_eq_ci(val + k_start + t_off, t_len, param_name, param_len)) {
                if (i >= val_len || val[i] == (BYTE)';') {
                    if (out != NULL && out_cap > 0u) out[0] = 0u;
                    if (out_len != NULL) *out_len = 0u;
                    g_sip_last_error = SIP_OK;
                    return SIP_OK;
                }
                i++; /* skip '=' */
                while (i < val_len && s_is_lws(val[i])) {
                    i++;
                }
                if (i < val_len && val[i] == (BYTE)'"') {
                    i++;
                    while (i < val_len && val[i] != (BYTE)'"') {
                        BYTE ch = val[i];
                        if (ch == (BYTE)'\\' && i + 1u < val_len) {
                            i++;
                            ch = val[i];
                        }
                        if (out != NULL) {
                            int32_t rc = s_write_byte(out, out_cap, &pos, ch);
                            if (rc != SIP_OK) return sip_fail(rc);
                        } else {
                            pos++;
                        }
                        i++;
                    }
                    if (out != NULL && pos < out_cap) out[pos] = 0u;
                    if (out_len != NULL) *out_len = pos;
                    g_sip_last_error = SIP_OK;
                    return SIP_OK;
                }
                v_start = i;
                while (i < val_len && val[i] != (BYTE)';') {
                    i++;
                }
                v_end = i;
                s_trim(val + v_start, v_end - v_start, &t_off, &t_len);
                {
                    int32_t rc = s_copy_out(out, out_cap, val + v_start + t_off, t_len, out_len);
                    if (rc != SIP_OK) return sip_fail(rc);
                }
                g_sip_last_error = SIP_OK;
                return SIP_OK;
            }
            continue;
        }
        i++;
    }
    return sip_fail(SIP_ERR_NOT_FOUND);
}

/* ---- SIP/SIPS URI parser ---- */

WASM_EXPORT int32_t sip_uri_parse(
    const BYTE *uri,
    DWORD uri_len,
    BYTE *scheme_out,
    DWORD scheme_cap,
    DWORD *scheme_len_out,
    BYTE *user_out,
    DWORD user_cap,
    DWORD *user_len_out,
    BYTE *host_out,
    DWORD host_cap,
    DWORD *host_len_out,
    DWORD *port_out
) {
    DWORD i;
    DWORD colon = 0u;
    DWORD auth_start;
    DWORD auth_end;
    DWORD at_pos = 0u;
    int has_at = 0;
    DWORD host_start;
    DWORD host_end;
    DWORD port = 0u;
    int32_t rc;

    if (uri == NULL || uri_len == 0u) {
        return sip_fail(SIP_ERR_BAD_URI);
    }
    for (i = 0u; i < uri_len; i++) {
        if (uri[i] == (BYTE)':') {
            colon = i;
            break;
        }
    }
    if (colon == 0u || colon + 1u >= uri_len) {
        return sip_fail(SIP_ERR_BAD_URI);
    }
    if (!s_eq_ci_lit(uri, colon, "sip") && !s_eq_ci_lit(uri, colon, "sips")) {
        return sip_fail(SIP_ERR_BAD_URI);
    }
    rc = s_copy_out(scheme_out, scheme_cap, uri, colon, scheme_len_out);
    if (rc != SIP_OK) return sip_fail(rc);

    auth_start = colon + 1u;
    auth_end = uri_len;
    for (i = auth_start; i < uri_len; i++) {
        if (uri[i] == (BYTE)';' || uri[i] == (BYTE)'?') {
            auth_end = i;
            break;
        }
        if (uri[i] == (BYTE)'@') {
            at_pos = i;
            has_at = 1;
        }
    }
    if (has_at) {
        DWORD user_end = at_pos;
        for (i = auth_start; i < at_pos; i++) {
            if (uri[i] == (BYTE)':') {
                user_end = i;
                break;
            }
        }
        rc = s_copy_out(user_out, user_cap, uri + auth_start, user_end - auth_start, user_len_out);
        if (rc != SIP_OK) return sip_fail(rc);
        host_start = at_pos + 1u;
    } else {
        if (user_out != NULL && user_cap > 0u) user_out[0] = 0u;
        if (user_len_out != NULL) *user_len_out = 0u;
        host_start = auth_start;
    }
    if (host_start >= auth_end) {
        return sip_fail(SIP_ERR_BAD_URI);
    }
    if (uri[host_start] == (BYTE)'[') {
        DWORD rb = 0u;
        int found = 0;
        for (i = host_start + 1u; i < auth_end; i++) {
            if (uri[i] == (BYTE)']') {
                rb = i;
                found = 1;
                break;
            }
        }
        if (!found) {
            return sip_fail(SIP_ERR_BAD_URI);
        }
        host_end = rb + 1u;
        if (rb + 1u < auth_end && uri[rb + 1u] == (BYTE)':') {
            if (s_parse_u32(uri + rb + 2u, auth_end - (rb + 2u), &port) != SIP_OK || port > 65535u) {
                return sip_fail(SIP_ERR_BAD_URI);
            }
        }
    } else {
        host_end = auth_end;
        for (i = host_start; i < auth_end; i++) {
            if (uri[i] == (BYTE)':') {
                host_end = i;
                if (s_parse_u32(uri + i + 1u, auth_end - (i + 1u), &port) != SIP_OK || port > 65535u) {
                    return sip_fail(SIP_ERR_BAD_URI);
                }
                break;
            }
        }
    }
    rc = s_copy_out(host_out, host_cap, uri + host_start, host_end - host_start, host_len_out);
    if (rc != SIP_OK) return sip_fail(rc);
    if (port_out != NULL) {
        *port_out = port;
    }
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

/* ---- Via / From / To / Contact / CSeq / Call-ID / Max-Forwards / Content-Length ---- */

WASM_EXPORT int32_t sip_parse_via(
    const BYTE *val,
    DWORD val_len,
    BYTE *host_out,
    DWORD host_cap,
    DWORD *host_len_out,
    DWORD *port_out,
    BYTE *transport_out,
    DWORD transport_cap,
    DWORD *transport_len_out,
    BYTE *branch_out,
    DWORD branch_cap,
    DWORD *branch_len_out
) {
    DWORD i = 0u;
    DWORD s1 = 0u;
    DWORD s2 = 0u;
    DWORD tr_start;
    DWORD tr_end;
    DWORD hp_start;
    DWORD hp_end;
    DWORD host_start;
    DWORD host_end;
    DWORD port = 0u;
    DWORD t_off;
    DWORD t_len;
    int32_t rc;

    if (val == NULL || val_len == 0u) {
        return sip_fail(SIP_ERR_BAD_VIA);
    }
    s_trim(val, val_len, &t_off, &t_len);
    val += t_off;
    val_len = t_len;

    /* Expect SIP/2.0/<transport> <sent-by>[;params] */
    while (i < val_len && val[i] != (BYTE)'/') i++;
    if (i >= val_len || !s_eq_ci_lit(val, i, "SIP")) {
        return sip_fail(SIP_ERR_BAD_VIA);
    }
    s1 = i + 1u;
    i = s1;
    while (i < val_len && val[i] != (BYTE)'/') i++;
    if (i >= val_len) {
        return sip_fail(SIP_ERR_BAD_VIA);
    }
    if (!s_eq_exact(val + s1, i - s1, "2.0")) {
        return sip_fail(SIP_ERR_BAD_VERSION);
    }
    s2 = i + 1u;
    tr_start = s2;
    i = s2;
    while (i < val_len && !s_is_lws(val[i])) i++;
    tr_end = i;
    if (tr_end <= tr_start) {
        return sip_fail(SIP_ERR_BAD_VIA);
    }
    rc = s_copy_out(transport_out, transport_cap, val + tr_start, tr_end - tr_start, transport_len_out);
    if (rc != SIP_OK) return sip_fail(rc);

    while (i < val_len && s_is_lws(val[i])) i++;
    hp_start = i;
    while (i < val_len && val[i] != (BYTE)';' && val[i] != (BYTE)',') i++;
    hp_end = i;
    s_trim(val + hp_start, hp_end - hp_start, &t_off, &t_len);
    hp_start += t_off;
    hp_end = hp_start + t_len;
    if (hp_end <= hp_start) {
        return sip_fail(SIP_ERR_BAD_VIA);
    }

    host_start = hp_start;
    if (val[host_start] == (BYTE)'[') {
        DWORD rb = 0u;
        int found = 0;
        for (i = host_start + 1u; i < hp_end; i++) {
            if (val[i] == (BYTE)']') {
                rb = i;
                found = 1;
                break;
            }
        }
        if (!found) {
            return sip_fail(SIP_ERR_BAD_VIA);
        }
        host_end = rb + 1u;
        if (rb + 1u < hp_end && val[rb + 1u] == (BYTE)':') {
            if (s_parse_u32(val + rb + 2u, hp_end - (rb + 2u), &port) != SIP_OK || port > 65535u) {
                return sip_fail(SIP_ERR_BAD_VIA);
            }
        }
    } else {
        host_end = hp_end;
        for (i = host_start; i < hp_end; i++) {
            if (val[i] == (BYTE)':') {
                host_end = i;
                if (s_parse_u32(val + i + 1u, hp_end - (i + 1u), &port) != SIP_OK || port > 65535u) {
                    return sip_fail(SIP_ERR_BAD_VIA);
                }
                break;
            }
        }
    }

    rc = s_copy_out(host_out, host_cap, val + host_start, host_end - host_start, host_len_out);
    if (rc != SIP_OK) return sip_fail(rc);
    if (port_out != NULL) {
        *port_out = port;
    }

    if (branch_out != NULL || branch_len_out != NULL) {
        rc = sip_param_get(val + hp_end, val_len - hp_end, (const BYTE *)"branch", 6u, branch_out, branch_cap, branch_len_out);
        if (rc == SIP_ERR_NOT_FOUND) {
            if (branch_out != NULL && branch_cap > 0u) branch_out[0] = 0u;
            if (branch_len_out != NULL) *branch_len_out = 0u;
        } else if (rc != SIP_OK) {
            return rc;
        }
    }
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_parse_name_addr(
    const BYTE *val,
    DWORD val_len,
    BYTE *display_out,
    DWORD display_cap,
    DWORD *display_len_out,
    BYTE *uri_out,
    DWORD uri_cap,
    DWORD *uri_len_out,
    BYTE *tag_out,
    DWORD tag_cap,
    DWORD *tag_len_out
) {
    DWORD t_off;
    DWORD t_len;
    DWORD lt = 0u;
    DWORD gt = 0u;
    int has_angle = 0;
    int in_quotes = 0;
    DWORD i;
    int32_t rc;

    if (val == NULL || val_len == 0u) {
        return sip_fail(SIP_ERR_BAD_ADDR);
    }
    s_trim(val, val_len, &t_off, &t_len);
    val += t_off;
    val_len = t_len;
    if (val_len == 0u) {
        return sip_fail(SIP_ERR_BAD_ADDR);
    }

    /* Wildcard Contact: * */
    if (val_len == 1u && val[0] == (BYTE)'*') {
        if (display_out != NULL && display_cap > 0u) display_out[0] = 0u;
        if (display_len_out != NULL) *display_len_out = 0u;
        rc = s_copy_out(uri_out, uri_cap, val, 1u, uri_len_out);
        if (rc != SIP_OK) return sip_fail(rc);
        if (tag_out != NULL && tag_cap > 0u) tag_out[0] = 0u;
        if (tag_len_out != NULL) *tag_len_out = 0u;
        g_sip_last_error = SIP_OK;
        return SIP_OK;
    }

    for (i = 0u; i < val_len; i++) {
        BYTE c = val[i];
        if (in_quotes) {
            if (c == (BYTE)'\\' && i + 1u < val_len) {
                i++;
                continue;
            }
            if (c == (BYTE)'"') in_quotes = 0;
            continue;
        }
        if (c == (BYTE)'"') {
            in_quotes = 1;
            continue;
        }
        if (c == (BYTE)'<' && !has_angle) {
            lt = i;
            has_angle = 1;
        } else if (c == (BYTE)'>' && has_angle) {
            gt = i;
            break;
        }
    }

    if (has_angle) {
        DWORD d_off;
        DWORD d_len;
        if (gt <= lt + 1u) {
            return sip_fail(SIP_ERR_BAD_ADDR);
        }
        s_trim(val, lt, &d_off, &d_len);
        if (d_len >= 2u && val[d_off] == (BYTE)'"' && val[d_off + d_len - 1u] == (BYTE)'"') {
            d_off += 1u;
            d_len -= 2u;
        }
        rc = s_copy_out(display_out, display_cap, val + d_off, d_len, display_len_out);
        if (rc != SIP_OK) return sip_fail(rc);

        s_trim(val + lt + 1u, gt - (lt + 1u), &t_off, &t_len);
        rc = s_copy_out(uri_out, uri_cap, val + lt + 1u + t_off, t_len, uri_len_out);
        if (rc != SIP_OK) return sip_fail(rc);

        if (tag_out != NULL || tag_len_out != NULL) {
            rc = sip_param_get(val + gt + 1u, val_len - (gt + 1u), (const BYTE *)"tag", 3u, tag_out, tag_cap, tag_len_out);
            if (rc == SIP_ERR_NOT_FOUND) {
                if (tag_out != NULL && tag_cap > 0u) tag_out[0] = 0u;
                if (tag_len_out != NULL) *tag_len_out = 0u;
            } else if (rc != SIP_OK) {
                return rc;
            }
        }
    } else {
        DWORD semi = val_len;
        for (i = 0u; i < val_len; i++) {
            if (val[i] == (BYTE)';') {
                semi = i;
                break;
            }
        }
        if (display_out != NULL && display_cap > 0u) display_out[0] = 0u;
        if (display_len_out != NULL) *display_len_out = 0u;
        s_trim(val, semi, &t_off, &t_len);
        rc = s_copy_out(uri_out, uri_cap, val + t_off, t_len, uri_len_out);
        if (rc != SIP_OK) return sip_fail(rc);

        if (tag_out != NULL || tag_len_out != NULL) {
            rc = sip_param_get(val + semi, val_len - semi, (const BYTE *)"tag", 3u, tag_out, tag_cap, tag_len_out);
            if (rc == SIP_ERR_NOT_FOUND) {
                if (tag_out != NULL && tag_cap > 0u) tag_out[0] = 0u;
                if (tag_len_out != NULL) *tag_len_out = 0u;
            } else if (rc != SIP_OK) {
                return rc;
            }
        }
    }
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_parse_cseq(
    const BYTE *val,
    DWORD val_len,
    DWORD *seq_out,
    BYTE *method_out,
    DWORD method_cap,
    DWORD *method_len_out,
    DWORD *method_id_out
) {
    DWORD t_off;
    DWORD t_len;
    DWORD i = 0u;
    DWORD num_end;
    DWORD seq = 0u;
    DWORD m_off;
    DWORD m_len;
    int32_t rc;

    if (val == NULL || val_len == 0u) {
        return sip_fail(SIP_ERR_BAD_CSEQ);
    }
    s_trim(val, val_len, &t_off, &t_len);
    val += t_off;
    val_len = t_len;

    while (i < val_len && s_is_digit(val[i])) {
        i++;
    }
    num_end = i;
    if (num_end == 0u || s_parse_u32(val, num_end, &seq) != SIP_OK) {
        return sip_fail(SIP_ERR_BAD_CSEQ);
    }
    while (i < val_len && s_is_lws(val[i])) {
        i++;
    }
    if (i >= val_len) {
        return sip_fail(SIP_ERR_BAD_CSEQ);
    }
    m_off = i;
    m_len = val_len - m_off;
    if (!sip_is_valid_token(val + m_off, m_len)) {
        return sip_fail(SIP_ERR_BAD_CSEQ);
    }
    if (seq_out != NULL) *seq_out = seq;
    rc = s_copy_out(method_out, method_cap, val + m_off, m_len, method_len_out);
    if (rc != SIP_OK) return sip_fail(rc);
    if (method_id_out != NULL) {
        *method_id_out = sip_method_from_name(val + m_off, m_len);
    }
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_parse_call_id(const BYTE *msg, DWORD msg_len, BYTE *out, DWORD out_cap, DWORD *out_len) {
    return sip_header_find(msg, msg_len, (const BYTE *)"Call-ID", 7u, 0u, out, out_cap, out_len);
}

WASM_EXPORT int32_t sip_parse_max_forwards(const BYTE *msg, DWORD msg_len, DWORD *out_val) {
    BYTE buf[32];
    DWORD len = 0u;
    int32_t rc = sip_header_find(msg, msg_len, (const BYTE *)"Max-Forwards", 12u, 0u, buf, sizeof(buf), &len);
    if (rc != SIP_OK) {
        return rc;
    }
    if (s_parse_u32(buf, len, out_val) != SIP_OK) {
        return sip_fail(SIP_ERR_BAD_HEADER);
    }
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_parse_content_length(const BYTE *msg, DWORD msg_len, DWORD *out_val) {
    BYTE buf[32];
    DWORD len = 0u;
    int32_t rc = sip_header_find(msg, msg_len, (const BYTE *)"Content-Length", 14u, 0u, buf, sizeof(buf), &len);
    if (rc != SIP_OK) {
        return rc;
    }
    if (s_parse_u32(buf, len, out_val) != SIP_OK) {
        return sip_fail(SIP_ERR_BAD_HEADER);
    }
    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_get_from_tag(const BYTE *msg, DWORD msg_len, BYTE *tag_out, DWORD tag_cap, DWORD *tag_len_out) {
    BYTE buf[512];
    DWORD len = 0u;
    int32_t rc = sip_header_find(msg, msg_len, (const BYTE *)"From", 4u, 0u, buf, sizeof(buf), &len);
    if (rc != SIP_OK) return rc;
    return sip_parse_name_addr(buf, len, NULL, 0u, NULL, NULL, 0u, NULL, tag_out, tag_cap, tag_len_out);
}

WASM_EXPORT int32_t sip_get_to_tag(const BYTE *msg, DWORD msg_len, BYTE *tag_out, DWORD tag_cap, DWORD *tag_len_out) {
    BYTE buf[512];
    DWORD len = 0u;
    int32_t rc = sip_header_find(msg, msg_len, (const BYTE *)"To", 2u, 0u, buf, sizeof(buf), &len);
    if (rc != SIP_OK) return rc;
    return sip_parse_name_addr(buf, len, NULL, 0u, NULL, NULL, 0u, NULL, tag_out, tag_cap, tag_len_out);
}

WASM_EXPORT int32_t sip_get_via_branch(const BYTE *msg, DWORD msg_len, BYTE *branch_out, DWORD branch_cap, DWORD *branch_len_out) {
    BYTE buf[512];
    DWORD len = 0u;
    int32_t rc = sip_header_find(msg, msg_len, (const BYTE *)"Via", 3u, 0u, buf, sizeof(buf), &len);
    if (rc != SIP_OK) return rc;
    return sip_parse_via(buf, len, NULL, 0u, NULL, NULL, NULL, 0u, NULL, branch_out, branch_cap, branch_len_out);
}

WASM_EXPORT int32_t sip_format_via(
    const BYTE *transport,
    DWORD transport_len,
    const BYTE *host,
    DWORD host_len,
    DWORD port,
    const BYTE *branch,
    DWORD branch_len,
    DWORD include_rport,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 0u;
    int32_t rc;
    if (transport == NULL || transport_len == 0u || host == NULL || host_len == 0u || out == NULL) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if ((rc = s_write_cstr(out, out_cap, &pos, "SIP/2.0/")) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_bytes(out, out_cap, &pos, transport, transport_len)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_byte(out, out_cap, &pos, (BYTE)' ')) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_bytes(out, out_cap, &pos, host, host_len)) != SIP_OK) return sip_fail(rc);
    if (port > 0u) {
        if (port > 65535u) return sip_fail(SIP_ERR_BAD_VIA);
        if ((rc = s_write_byte(out, out_cap, &pos, (BYTE)':')) != SIP_OK) return sip_fail(rc);
        if ((rc = s_write_u32(out, out_cap, &pos, port)) != SIP_OK) return sip_fail(rc);
    }
    if (branch != NULL && branch_len > 0u) {
        if ((rc = s_write_cstr(out, out_cap, &pos, ";branch=")) != SIP_OK) return sip_fail(rc);
        if ((rc = s_write_bytes(out, out_cap, &pos, branch, branch_len)) != SIP_OK) return sip_fail(rc);
    }
    if (include_rport != 0u) {
        if ((rc = s_write_cstr(out, out_cap, &pos, ";rport")) != SIP_OK) return sip_fail(rc);
    }
    if (pos < out_cap) out[pos] = 0u;
    g_sip_last_error = SIP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t sip_format_name_addr(
    const BYTE *display,
    DWORD display_len,
    const BYTE *uri,
    DWORD uri_len,
    const BYTE *tag,
    DWORD tag_len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 0u;
    int32_t rc;
    if (uri == NULL || uri_len == 0u || out == NULL) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if (display != NULL && display_len > 0u) {
        if ((rc = s_write_quoted(out, out_cap, &pos, display, display_len)) != SIP_OK) return sip_fail(rc);
        if ((rc = s_write_byte(out, out_cap, &pos, (BYTE)' ')) != SIP_OK) return sip_fail(rc);
    }
    if ((rc = s_write_byte(out, out_cap, &pos, (BYTE)'<')) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_bytes(out, out_cap, &pos, uri, uri_len)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_byte(out, out_cap, &pos, (BYTE)'>')) != SIP_OK) return sip_fail(rc);
    if (tag != NULL && tag_len > 0u) {
        if ((rc = s_write_cstr(out, out_cap, &pos, ";tag=")) != SIP_OK) return sip_fail(rc);
        if ((rc = s_write_bytes(out, out_cap, &pos, tag, tag_len)) != SIP_OK) return sip_fail(rc);
    }
    if (pos < out_cap) out[pos] = 0u;
    g_sip_last_error = SIP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t sip_format_cseq(
    DWORD seq,
    DWORD method_id,
    const BYTE *method_opt,
    DWORD method_opt_len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return sip_fail(SIP_ERR_INVALID);
    }
    if ((rc = s_write_u32(out, out_cap, &pos, seq)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_byte(out, out_cap, &pos, (BYTE)' ')) != SIP_OK) return sip_fail(rc);
    if (method_id != SIP_METHOD_UNKNOWN) {
        const char *lit = s_method_to_lit(method_id);
        if (lit == NULL) return sip_fail(SIP_ERR_BAD_METHOD);
        rc = s_write_cstr(out, out_cap, &pos, lit);
    } else {
        if (method_opt == NULL || !sip_is_valid_token(method_opt, method_opt_len)) {
            return sip_fail(SIP_ERR_BAD_METHOD);
        }
        rc = s_write_bytes(out, out_cap, &pos, method_opt, method_opt_len);
    }
    if (rc != SIP_OK) return sip_fail(rc);
    if (pos < out_cap) out[pos] = 0u;
    g_sip_last_error = SIP_OK;
    return (int32_t)pos;
}

/* ---- Message builder using static g_sip_msg_buf ---- */

WASM_EXPORT void sip_builder_reset(void) {
    g_sip_builder_len = 0u;
    g_sip_msg_buf[0] = 0u;
    g_sip_last_error = SIP_OK;
}

WASM_EXPORT DWORD sip_builder_len(void) {
    return g_sip_builder_len;
}

WASM_EXPORT BYTE *sip_builder_ptr(void) {
    return g_sip_msg_buf;
}

WASM_EXPORT int32_t sip_builder_start_request(DWORD method_id, const BYTE *uri, DWORD uri_len) {
    int32_t n;
    g_sip_builder_len = 0u;
    n = sip_format_request_line(method_id, NULL, 0u, uri, uri_len, g_sip_msg_buf, SIP_MSG_BUF_SIZE);
    if (n < 0) return n;
    g_sip_builder_len = (DWORD)n;
    return n;
}

WASM_EXPORT int32_t sip_builder_start_response(DWORD status_code, const BYTE *reason_opt, DWORD reason_opt_len) {
    int32_t n;
    g_sip_builder_len = 0u;
    n = sip_format_status_line(status_code, reason_opt, reason_opt_len, g_sip_msg_buf, SIP_MSG_BUF_SIZE);
    if (n < 0) return n;
    g_sip_builder_len = (DWORD)n;
    return n;
}

WASM_EXPORT int32_t sip_builder_add_header(const BYTE *name, DWORD name_len, const BYTE *val, DWORD val_len) {
    int32_t rc = sip_header_append(g_sip_msg_buf, SIP_MSG_BUF_SIZE, &g_sip_builder_len, name, name_len, val, val_len);
    if (rc != SIP_OK) return rc;
    return (int32_t)g_sip_builder_len;
}

WASM_EXPORT int32_t sip_builder_add_u32_header(const BYTE *name, DWORD name_len, DWORD value) {
    BYTE num[16];
    DWORD pos = 0u;
    int32_t rc = s_write_u32(num, sizeof(num), &pos, value);
    if (rc != SIP_OK) return sip_fail(rc);
    return sip_builder_add_header(name, name_len, num, pos);
}

WASM_EXPORT int32_t sip_builder_finish(const BYTE *body, DWORD body_len) {
    int32_t rc;
    rc = sip_builder_add_u32_header((const BYTE *)"Content-Length", 14u, body_len);
    if (rc < 0) return rc;
    rc = s_write_cstr(g_sip_msg_buf, SIP_MSG_BUF_SIZE, &g_sip_builder_len, "\r\n");
    if (rc != SIP_OK) return sip_fail(rc);
    if (body != NULL && body_len > 0u) {
        rc = s_write_bytes(g_sip_msg_buf, SIP_MSG_BUF_SIZE, &g_sip_builder_len, body, body_len);
        if (rc != SIP_OK) return sip_fail(rc);
    }
    if (g_sip_builder_len < SIP_MSG_BUF_SIZE) {
        g_sip_msg_buf[g_sip_builder_len] = 0u;
    }
    g_sip_last_error = SIP_OK;
    return (int32_t)g_sip_builder_len;
}

/* ---- RFC 2617 / RFC 7616 Digest authentication parser & formatter ---- */

INTERNAL DWORD s_digest_skip_scheme(const BYTE *val, DWORD len) {
    DWORD t_off;
    DWORD t_len;
    DWORD i;
    s_trim(val, len, &t_off, &t_len);
    if (t_len >= 7u && s_eq_ci_lit(val + t_off, 6u, "Digest") && s_is_lws(val[t_off + 6u])) {
        i = t_off + 6u;
        while (i < t_off + t_len && s_is_lws(val[i])) {
            i++;
        }
        return i;
    }
    return t_off;
}

WASM_EXPORT DWORD sip_digest_is_scheme(const BYTE *hdr_val, DWORD hdr_len) {
    DWORD t_off;
    DWORD t_len;
    if (hdr_val == NULL || hdr_len == 0u) {
        return 0u;
    }
    s_trim(hdr_val, hdr_len, &t_off, &t_len);
    if (t_len >= 6u && s_eq_ci_lit(hdr_val + t_off, 6u, "Digest")) {
        if (t_len == 6u || s_is_lws(hdr_val[t_off + 6u])) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT int32_t sip_digest_get_param(
    const BYTE *hdr_val,
    DWORD hdr_len,
    const BYTE *key,
    DWORD key_len,
    BYTE *out,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD i;
    if (hdr_val == NULL || key == NULL || key_len == 0u) {
        return sip_fail(SIP_ERR_BAD_AUTH);
    }
    i = s_digest_skip_scheme(hdr_val, hdr_len);

    while (i < hdr_len) {
        DWORD k_start;
        DWORD k_end;
        DWORD t_off;
        DWORD t_len;
        int matched;

        while (i < hdr_len && (s_is_lws(hdr_val[i]) || hdr_val[i] == (BYTE)',')) {
            i++;
        }
        if (i >= hdr_len) {
            break;
        }
        k_start = i;
        while (i < hdr_len && hdr_val[i] != (BYTE)'=' && hdr_val[i] != (BYTE)',') {
            i++;
        }
        k_end = i;
        if (i >= hdr_len || hdr_val[i] != (BYTE)'=') {
            return sip_fail(SIP_ERR_BAD_AUTH);
        }
        s_trim(hdr_val + k_start, k_end - k_start, &t_off, &t_len);
        matched = s_eq_ci(hdr_val + k_start + t_off, t_len, key, key_len);
        i++; /* skip '=' */
        while (i < hdr_len && s_is_lws(hdr_val[i])) {
            i++;
        }
        if (i < hdr_len && hdr_val[i] == (BYTE)'"') {
            DWORD pos = 0u;
            i++; /* skip opening quote */
            while (i < hdr_len && hdr_val[i] != (BYTE)'"') {
                BYTE ch = hdr_val[i];
                if (ch == (BYTE)'\\' && i + 1u < hdr_len) {
                    i++;
                    ch = hdr_val[i];
                }
                if (matched) {
                    if (out != NULL) {
                        int32_t rc = s_write_byte(out, out_cap, &pos, ch);
                        if (rc != SIP_OK) return sip_fail(rc);
                    } else {
                        pos++;
                    }
                }
                i++;
            }
            if (i >= hdr_len || hdr_val[i] != (BYTE)'"') {
                return sip_fail(SIP_ERR_BAD_AUTH);
            }
            i++; /* skip closing quote */
            if (matched) {
                if (out != NULL && pos < out_cap) out[pos] = 0u;
                if (out_len != NULL) *out_len = pos;
                g_sip_last_error = SIP_OK;
                return SIP_OK;
            }
        } else {
            DWORD v_start = i;
            DWORD v_end;
            while (i < hdr_len && hdr_val[i] != (BYTE)',') {
                i++;
            }
            v_end = i;
            if (matched) {
                int32_t rc;
                s_trim(hdr_val + v_start, v_end - v_start, &t_off, &t_len);
                rc = s_copy_out(out, out_cap, hdr_val + v_start + t_off, t_len, out_len);
                if (rc != SIP_OK) return sip_fail(rc);
                g_sip_last_error = SIP_OK;
                return SIP_OK;
            }
        }
    }
    return sip_fail(SIP_ERR_NOT_FOUND);
}

WASM_EXPORT int32_t sip_digest_parse_challenge(
    const BYTE *hdr_val,
    DWORD hdr_len,
    DWORD *out_stale,
    DWORD *out_alg_id,
    DWORD *out_qop_mask,
    BYTE *realm_out,
    DWORD realm_cap,
    DWORD *realm_len_out,
    BYTE *nonce_out,
    DWORD nonce_cap,
    DWORD *nonce_len_out,
    BYTE *opaque_out,
    DWORD opaque_cap,
    DWORD *opaque_len_out
) {
    BYTE tmp[64];
    DWORD tmp_len = 0u;
    int32_t rc;

    if (hdr_val == NULL || !sip_digest_is_scheme(hdr_val, hdr_len)) {
        return sip_fail(SIP_ERR_BAD_AUTH);
    }

    rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"realm", 5u, realm_out, realm_cap, realm_len_out);
    if (rc != SIP_OK) return rc;

    rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"nonce", 5u, nonce_out, nonce_cap, nonce_len_out);
    if (rc != SIP_OK) return rc;

    if (opaque_out != NULL || opaque_len_out != NULL) {
        rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"opaque", 6u, opaque_out, opaque_cap, opaque_len_out);
        if (rc == SIP_ERR_NOT_FOUND) {
            if (opaque_out != NULL && opaque_cap > 0u) opaque_out[0] = 0u;
            if (opaque_len_out != NULL) *opaque_len_out = 0u;
        } else if (rc != SIP_OK) {
            return rc;
        }
    }

    if (out_stale != NULL) {
        *out_stale = 0u;
        rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"stale", 5u, tmp, sizeof(tmp), &tmp_len);
        if (rc == SIP_OK && s_eq_ci_lit(tmp, tmp_len, "true")) {
            *out_stale = 1u;
        }
    }

    if (out_alg_id != NULL) {
        *out_alg_id = SIP_ALG_MD5;
        rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"algorithm", 9u, tmp, sizeof(tmp), &tmp_len);
        if (rc == SIP_OK) {
            *out_alg_id = s_parse_alg_id(tmp, tmp_len);
        }
    }

    if (out_qop_mask != NULL) {
        *out_qop_mask = SIP_QOP_NONE;
        rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"qop", 3u, tmp, sizeof(tmp), &tmp_len);
        if (rc == SIP_OK) {
            *out_qop_mask = s_parse_qop_mask(tmp, tmp_len);
        }
    }

    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_digest_parse_response(
    const BYTE *hdr_val,
    DWORD hdr_len,
    DWORD *out_alg_id,
    DWORD *out_qop_mask,
    DWORD *out_nc,
    BYTE *user_out,
    DWORD user_cap,
    DWORD *user_len_out,
    BYTE *realm_out,
    DWORD realm_cap,
    DWORD *realm_len_out,
    BYTE *nonce_out,
    DWORD nonce_cap,
    DWORD *nonce_len_out,
    BYTE *uri_out,
    DWORD uri_cap,
    DWORD *uri_len_out,
    BYTE *response_out,
    DWORD response_cap,
    DWORD *response_len_out,
    BYTE *cnonce_out,
    DWORD cnonce_cap,
    DWORD *cnonce_len_out
) {
    BYTE tmp[64];
    DWORD tmp_len = 0u;
    int32_t rc;

    if (hdr_val == NULL || !sip_digest_is_scheme(hdr_val, hdr_len)) {
        return sip_fail(SIP_ERR_BAD_AUTH);
    }

    rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"username", 8u, user_out, user_cap, user_len_out);
    if (rc != SIP_OK) return rc;
    rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"realm", 5u, realm_out, realm_cap, realm_len_out);
    if (rc != SIP_OK) return rc;
    rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"nonce", 5u, nonce_out, nonce_cap, nonce_len_out);
    if (rc != SIP_OK) return rc;
    rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"uri", 3u, uri_out, uri_cap, uri_len_out);
    if (rc != SIP_OK) return rc;
    rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"response", 8u, response_out, response_cap, response_len_out);
    if (rc != SIP_OK) return rc;

    if (cnonce_out != NULL || cnonce_len_out != NULL) {
        rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"cnonce", 6u, cnonce_out, cnonce_cap, cnonce_len_out);
        if (rc == SIP_ERR_NOT_FOUND) {
            if (cnonce_out != NULL && cnonce_cap > 0u) cnonce_out[0] = 0u;
            if (cnonce_len_out != NULL) *cnonce_len_out = 0u;
        } else if (rc != SIP_OK) {
            return rc;
        }
    }

    if (out_alg_id != NULL) {
        *out_alg_id = SIP_ALG_MD5;
        rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"algorithm", 9u, tmp, sizeof(tmp), &tmp_len);
        if (rc == SIP_OK) {
            *out_alg_id = s_parse_alg_id(tmp, tmp_len);
        }
    }

    if (out_qop_mask != NULL) {
        *out_qop_mask = SIP_QOP_NONE;
        rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"qop", 3u, tmp, sizeof(tmp), &tmp_len);
        if (rc == SIP_OK) {
            *out_qop_mask = s_parse_qop_mask(tmp, tmp_len);
        }
    }

    if (out_nc != NULL) {
        *out_nc = 0u;
        rc = sip_digest_get_param(hdr_val, hdr_len, (const BYTE *)"nc", 2u, tmp, sizeof(tmp), &tmp_len);
        if (rc == SIP_OK) {
            rc = s_parse_hex_u32(tmp, tmp_len, out_nc);
            if (rc != SIP_OK) return sip_fail(rc);
        }
    }

    g_sip_last_error = SIP_OK;
    return SIP_OK;
}

WASM_EXPORT int32_t sip_digest_format_authorization(
    const BYTE *username,
    DWORD user_len,
    const BYTE *realm,
    DWORD realm_len,
    const BYTE *nonce,
    DWORD nonce_len,
    const BYTE *uri,
    DWORD uri_len,
    const BYTE *response,
    DWORD resp_len,
    const BYTE *algorithm,
    DWORD alg_len,
    const BYTE *qop,
    DWORD qop_len,
    DWORD nc,
    const BYTE *cnonce,
    DWORD cnonce_len,
    const BYTE *opaque,
    DWORD opaque_len,
    BYTE *out,
    DWORD out_cap
) {
    DWORD pos = 0u;
    int32_t rc;

    if (out == NULL || username == NULL || realm == NULL || nonce == NULL || uri == NULL || response == NULL) {
        return sip_fail(SIP_ERR_BAD_AUTH);
    }

    if ((rc = s_write_cstr(out, out_cap, &pos, "Digest username=")) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_quoted(out, out_cap, &pos, username, user_len)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_cstr(out, out_cap, &pos, ", realm=")) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_quoted(out, out_cap, &pos, realm, realm_len)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_cstr(out, out_cap, &pos, ", nonce=")) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_quoted(out, out_cap, &pos, nonce, nonce_len)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_cstr(out, out_cap, &pos, ", uri=")) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_quoted(out, out_cap, &pos, uri, uri_len)) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_cstr(out, out_cap, &pos, ", response=")) != SIP_OK) return sip_fail(rc);
    if ((rc = s_write_quoted(out, out_cap, &pos, response, resp_len)) != SIP_OK) return sip_fail(rc);

    if (algorithm != NULL && alg_len > 0u) {
        if ((rc = s_write_cstr(out, out_cap, &pos, ", algorithm=")) != SIP_OK) return sip_fail(rc);
        if ((rc = s_write_bytes(out, out_cap, &pos, algorithm, alg_len)) != SIP_OK) return sip_fail(rc);
    }
    if (qop != NULL && qop_len > 0u) {
        BYTE hex_nc[8];
        DWORD shift;
        static const char hex_digits[] = "0123456789abcdef";
        if ((rc = s_write_cstr(out, out_cap, &pos, ", qop=")) != SIP_OK) return sip_fail(rc);
        if ((rc = s_write_bytes(out, out_cap, &pos, qop, qop_len)) != SIP_OK) return sip_fail(rc);
        if ((rc = s_write_cstr(out, out_cap, &pos, ", nc=")) != SIP_OK) return sip_fail(rc);
        for (shift = 0u; shift < 8u; shift++) {
            DWORD nibble = (nc >> ((7u - shift) * 4u)) & 0xFu;
            hex_nc[shift] = (BYTE)hex_digits[nibble];
        }
        if ((rc = s_write_bytes(out, out_cap, &pos, hex_nc, 8u)) != SIP_OK) return sip_fail(rc);
        if (cnonce != NULL && cnonce_len > 0u) {
            if ((rc = s_write_cstr(out, out_cap, &pos, ", cnonce=")) != SIP_OK) return sip_fail(rc);
            if ((rc = s_write_quoted(out, out_cap, &pos, cnonce, cnonce_len)) != SIP_OK) return sip_fail(rc);
        }
    }
    if (opaque != NULL && opaque_len > 0u) {
        if ((rc = s_write_cstr(out, out_cap, &pos, ", opaque=")) != SIP_OK) return sip_fail(rc);
        if ((rc = s_write_quoted(out, out_cap, &pos, opaque, opaque_len)) != SIP_OK) return sip_fail(rc);
    }
    if (pos < out_cap) out[pos] = 0u;
    g_sip_last_error = SIP_OK;
    return (int32_t)pos;
}
