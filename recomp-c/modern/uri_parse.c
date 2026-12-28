/*
 * RFC 3986 URI parser, normalizer, relative reference resolver,
 * IPv4/IPv6 host validator, and query-string extractor ported to
 * standalone wasm32 C.
 *
 * Backs:
 *   - urlmon.dll  (IUri / CreateUri / CoInternetCombineUrl / ParseUrl)
 *   - shlwapi.dll (UrlCombine / UrlCanonicalize / UrlGetPart / ParseURL)
 *   - winhttp.dll (WinHttpCrackUrl / WinHttpCreateUrl)
 *
 * Verified specification origins:
 *   - RFC 3986 Section 3    : Syntax components (scheme, authority,
 *                             userinfo, host, port, path, query, fragment)
 *   - RFC 3986 Section 3.2.2: IPv4address, IPv6address (incl. :: and
 *                             embedded IPv4), IPvFuture, reg-name
 *   - RFC 3986 Section 5.2  : Relative resolution (transform + merge)
 *   - RFC 3986 Section 5.2.4: remove_dot_segments
 *   - RFC 3986 Section 5.3  : Component recomposition
 *   - RFC 3986 Section 6.2.2: Syntax-based normalization (case, %XX, dot)
 *   - RFC 3986 Section 6.2.3: Scheme-based normalization (default ports,
 *                             empty port, empty path for http/https/ws/wss/ftp)
 *   - application/x-www-form-urlencoded query pair splitting (&, =, +)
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

/* ---- Status codes ---- */

#define URI_OK              0
#define URI_ERR_PARAM       (-1)
#define URI_ERR_BUF_SMALL   (-2)
#define URI_ERR_SYNTAX      (-3)
#define URI_ERR_PORT        (-4)
#define URI_ERR_HOST        (-5)
#define URI_ERR_NOT_FOUND   (-6)

/* ---- Component IDs for getters ---- */

#define URI_PART_SCHEME     0u
#define URI_PART_AUTHORITY  1u
#define URI_PART_USERINFO   2u
#define URI_PART_HOST       3u
#define URI_PART_PORT       4u
#define URI_PART_PATH       5u
#define URI_PART_QUERY      6u
#define URI_PART_FRAGMENT   7u

/* ---- Host kinds ---- */

#define URI_HOST_NONE       0
#define URI_HOST_REGNAME    1
#define URI_HOST_IPV4       2
#define URI_HOST_IPV6       3
#define URI_HOST_IPVFUTURE  4

/* ---- Static buffer capacities (no malloc, keep wasm32 stack tiny) ---- */

#define URI_SCRATCH_SIZE    16384u
#define URI_MAX_LEN         8192u

/* ---- Parsed URI component record ---- */

typedef struct {
    DWORD scheme_off;
    DWORD scheme_len;
    DWORD authority_off;
    DWORD authority_len;
    DWORD userinfo_off;
    DWORD userinfo_len;
    DWORD host_off;
    DWORD host_len;
    DWORD port_off;
    DWORD port_len;
    DWORD path_off;
    DWORD path_len;
    DWORD query_off;
    DWORD query_len;
    DWORD fragment_off;
    DWORD fragment_len;

    INT   port_num;       /* 0..65535 when has_port, else -1 */
    INT   host_kind;      /* URI_HOST_* */

    BYTE  has_scheme;
    BYTE  has_authority;
    BYTE  has_userinfo;
    BYTE  has_port;
    BYTE  has_query;
    BYTE  has_fragment;
    BYTE  pad[2];
} UriParts;

/* ---- Query iterator state ---- */

typedef struct {
    const BYTE *src;
    DWORD       len;
    DWORD       pos;
    DWORD       key_off;
    DWORD       key_len;
    DWORD       val_off;
    DWORD       val_len;
    BYTE        has_eq;
    BYTE        pad[3];
} UriQueryIter;

/* ---- Static module state ---- */

static BYTE         g_input_buf[URI_SCRATCH_SIZE];
static BYTE         g_base_buf[URI_SCRATCH_SIZE];
static BYTE         g_output_buf[URI_SCRATCH_SIZE];

static BYTE         g_parsed_src[URI_MAX_LEN];
static DWORD        g_parsed_len = 0u;
static UriParts     g_parsed;

static BYTE         g_merge_buf[URI_MAX_LEN];
static BYTE         g_dot_in_buf[URI_MAX_LEN];
static BYTE         g_dot_out_buf[URI_MAX_LEN];
static BYTE         g_norm_tmp_buf[URI_MAX_LEN];
static BYTE         g_norm_path_buf[URI_MAX_LEN];
static BYTE         g_recomp_buf[URI_MAX_LEN];
static BYTE         g_query_key_tmp[URI_MAX_LEN];
static BYTE         g_query_src_buf[URI_MAX_LEN];

static UriParts     g_base_parts;
static UriParts     g_ref_parts;
static UriParts     g_target_parts;
static UriParts     g_norm_parts;
static UriQueryIter g_qiter;

static INT          g_last_error = URI_OK;

/* ---- Freestanding byte helpers (no libc memcpy/memset) ---- */

INTERNAL void uri_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void uri_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = src[i];
    }
}

INTERNAL void uri_zero_parts(UriParts *p) {
    volatile BYTE *raw = (volatile BYTE *)p;
    DWORD i;
    for (i = 0u; i < (DWORD)sizeof(UriParts); i++) {
        raw[i] = 0u;
    }
    p->port_num = -1;
    p->host_kind = URI_HOST_NONE;
}

INTERNAL BOOL uri_is_alpha(BYTE c) {
    return ((c >= (BYTE)'A' && c <= (BYTE)'Z') ||
            (c >= (BYTE)'a' && c <= (BYTE)'z')) ? TRUE : FALSE;
}

INTERNAL BOOL uri_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? TRUE : FALSE;
}

INTERNAL BOOL uri_is_hexdig(BYTE c) {
    return (uri_is_digit(c) ||
            (c >= (BYTE)'A' && c <= (BYTE)'F') ||
            (c >= (BYTE)'a' && c <= (BYTE)'f')) ? TRUE : FALSE;
}

INTERNAL INT uri_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (INT)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return (INT)(c - (BYTE)'A') + 10;
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return (INT)(c - (BYTE)'a') + 10;
    }
    return -1;
}

INTERNAL BYTE uri_hex_upper(DWORD v) {
    static const BYTE hex[16] = {
        (BYTE)'0', (BYTE)'1', (BYTE)'2', (BYTE)'3',
        (BYTE)'4', (BYTE)'5', (BYTE)'6', (BYTE)'7',
        (BYTE)'8', (BYTE)'9', (BYTE)'A', (BYTE)'B',
        (BYTE)'C', (BYTE)'D', (BYTE)'E', (BYTE)'F'
    };
    return hex[v & 0xFu];
}

INTERNAL BYTE uri_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL BOOL uri_eq_ci_lit(const BYTE *s, DWORD len, const BYTE *lit, DWORD lit_len) {
    DWORD i;
    if (len != lit_len) {
        return FALSE;
    }
    for (i = 0u; i < len; i++) {
        if (uri_ascii_lower(s[i]) != uri_ascii_lower(lit[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL BOOL uri_eq_ci(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return FALSE;
    }
    for (i = 0u; i < a_len; i++) {
        if (uri_ascii_lower(a[i]) != uri_ascii_lower(b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL BOOL uri_eq_exact(const BYTE *a, DWORD a_len, const BYTE *b, DWORD b_len) {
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

/* RFC 3986 Section 2.3: unreserved = ALPHA / DIGIT / "-" / "." / "_" / "~" */
INTERNAL BOOL uri_is_unreserved(BYTE c) {
    return (uri_is_alpha(c) || uri_is_digit(c) ||
            c == (BYTE)'-' || c == (BYTE)'.' ||
            c == (BYTE)'_' || c == (BYTE)'~') ? TRUE : FALSE;
}

/* RFC 3986 Section 2.2: sub-delims */
INTERNAL BOOL uri_is_sub_delim(BYTE c) {
    return (c == (BYTE)'!' || c == (BYTE)'$' || c == (BYTE)'&' ||
            c == (BYTE)'\'' || c == (BYTE)'(' || c == (BYTE)')' ||
            c == (BYTE)'*' || c == (BYTE)'+' || c == (BYTE)',' ||
            c == (BYTE)';' || c == (BYTE)'=') ? TRUE : FALSE;
}

/* RFC 3986 Section 3.1: scheme = ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) */
INTERNAL BOOL uri_is_scheme_char(BYTE c) {
    return (uri_is_alpha(c) || uri_is_digit(c) ||
            c == (BYTE)'+' || c == (BYTE)'-' || c == (BYTE)'.') ? TRUE : FALSE;
}

INTERNAL BOOL uri_buf_append(BYTE *out, DWORD out_cap, DWORD *pos, BYTE c) {
    if (*pos >= out_cap) {
        return FALSE;
    }
    out[*pos] = c;
    (*pos)++;
    return TRUE;
}

INTERNAL BOOL uri_buf_append_slice(BYTE *out, DWORD out_cap, DWORD *pos,
                                   const BYTE *src, DWORD len) {
    if (*pos + len > out_cap || (*pos + len) < *pos) {
        return FALSE;
    }
    uri_copy(out + *pos, src, len);
    *pos += len;
    return TRUE;
}

/* ---- IPv4 validation (RFC 3986 Section 3.2.2) ---- */

INTERNAL BOOL uri_parse_ipv4_internal(const BYTE *s, DWORD len, BYTE *out4) {
    DWORD i = 0u;
    DWORD oct = 0u;

    if (s == NULL || len < 7u || len > 15u) {
        return FALSE;
    }

    for (oct = 0u; oct < 4u; oct++) {
        DWORD start = i;
        DWORD val = 0u;
        DWORD digits = 0u;

        while (i < len && uri_is_digit(s[i])) {
            val = val * 10u + (DWORD)(s[i] - (BYTE)'0');
            digits++;
            i++;
            if (digits > 3u || val > 255u) {
                return FALSE;
            }
        }

        if (digits == 0u) {
            return FALSE;
        }
        /* Reject leading zeros: "00", "01", etc. */
        if (digits > 1u && s[start] == (BYTE)'0') {
            return FALSE;
        }

        if (out4 != NULL) {
            out4[oct] = (BYTE)val;
        }

        if (oct < 3u) {
            if (i >= len || s[i] != (BYTE)'.') {
                return FALSE;
            }
            i++;
        }
    }

    return (i == len) ? TRUE : FALSE;
}

/* ---- IPv6 validation (RFC 3986 Section 3.2.2) ---- */

INTERNAL BOOL uri_parse_ipv6_bare_internal(const BYTE *s, DWORD len, BYTE *out16) {
    WORD head[8];
    WORD tail[8];
    DWORD head_count = 0u;
    DWORD tail_count = 0u;
    BOOL seen_dc = FALSE;
    BOOL has_ipv4 = FALSE;
    BYTE v4[4];
    DWORD i = 0u;
    DWORD k;

    if (s == NULL || len < 2u || len > 45u) {
        return FALSE;
    }

    for (k = 0u; k < 8u; k++) {
        head[k] = 0u;
        tail[k] = 0u;
    }
    uri_zero(v4, 4u);

    /* Leading "::" */
    if (s[0] == (BYTE)':') {
        if (len < 2u || s[1] != (BYTE)':') {
            return FALSE;
        }
        seen_dc = TRUE;
        i = 2u;
        if (i == len) {
            /* Exact "::" */
            if (out16 != NULL) {
                uri_zero(out16, 16u);
            }
            return TRUE;
        }
    }

    while (i < len) {
        DWORD g_start = i;
        DWORD g_digits = 0u;
        DWORD g_val = 0u;
        BOOL is_dot = FALSE;

        /* Scan potential hex group or IPv4 start */
        while (i < len && s[i] != (BYTE)':' && s[i] != (BYTE)'.') {
            INT hv = uri_hex_val(s[i]);
            if (hv < 0) {
                return FALSE;
            }
            g_val = (g_val << 4) | (DWORD)hv;
            g_digits++;
            i++;
            if (g_digits > 4u) {
                return FALSE;
            }
        }

        if (i < len && s[i] == (BYTE)'.') {
            is_dot = TRUE;
        }

        if (is_dot) {
            /* Trailing embedded IPv4 address */
            if (!uri_parse_ipv4_internal(s + g_start, len - g_start, v4)) {
                return FALSE;
            }
            has_ipv4 = TRUE;
            i = len;
            break;
        }

        if (g_digits == 0u) {
            return FALSE;
        }

        if (!seen_dc) {
            if (head_count >= 8u) {
                return FALSE;
            }
            head[head_count++] = (WORD)g_val;
        } else {
            if (tail_count >= 8u) {
                return FALSE;
            }
            tail[tail_count++] = (WORD)g_val;
        }

        if (i == len) {
            break;
        }

        /* Must be ':' */
        if (s[i] != (BYTE)':') {
            return FALSE;
        }
        i++;

        if (i == len) {
            /* Trailing single ':' is invalid */
            return FALSE;
        }

        if (s[i] == (BYTE)':') {
            if (seen_dc) {
                /* Multiple "::" is invalid */
                return FALSE;
            }
            seen_dc = TRUE;
            i++;
            if (i == len) {
                break;
            }
        }
    }

    {
        DWORD ipv4_groups = has_ipv4 ? 2u : 0u;
        DWORD total_explicit = head_count + tail_count + ipv4_groups;

        if (seen_dc) {
            if (total_explicit >= 8u) {
                /* "::" must represent at least one 16-bit group */
                return FALSE;
            }
        } else {
            if (total_explicit != 8u) {
                return FALSE;
            }
        }

        if (out16 != NULL) {
            WORD final_groups[8];
            DWORD zeros = 8u - total_explicit;
            DWORD idx = 0u;
            for (k = 0u; k < head_count; k++) {
                final_groups[idx++] = head[k];
            }
            for (k = 0u; k < zeros; k++) {
                final_groups[idx++] = 0u;
            }
            for (k = 0u; k < tail_count; k++) {
                final_groups[idx++] = tail[k];
            }
            if (has_ipv4) {
                final_groups[idx++] = (WORD)(((DWORD)v4[0] << 8) | (DWORD)v4[1]);
                final_groups[idx++] = (WORD)(((DWORD)v4[2] << 8) | (DWORD)v4[3]);
            }
            for (k = 0u; k < 8u; k++) {
                out16[k * 2u] = (BYTE)((final_groups[k] >> 8) & 0xFFu);
                out16[k * 2u + 1u] = (BYTE)(final_groups[k] & 0xFFu);
            }
        }
    }

    return TRUE;
}

/* RFC 3986 Section 3.2.2: IPvFuture = "v" 1*HEXDIG "." 1*( unreserved / sub-delims / ":" ) */
INTERNAL BOOL uri_validate_ipvfuture(const BYTE *s, DWORD len) {
    DWORD i = 1u;
    DWORD ver_digits = 0u;
    DWORD rest_len = 0u;

    if (s == NULL || len < 4u || (s[0] != (BYTE)'v' && s[0] != (BYTE)'V')) {
        return FALSE;
    }
    while (i < len && uri_is_hexdig(s[i])) {
        ver_digits++;
        i++;
    }
    if (ver_digits == 0u || i >= len || s[i] != (BYTE)'.') {
        return FALSE;
    }
    i++;
    while (i < len) {
        BYTE c = s[i];
        if (!uri_is_unreserved(c) && !uri_is_sub_delim(c) && c != (BYTE)':') {
            return FALSE;
        }
        rest_len++;
        i++;
    }
    return (rest_len > 0u) ? TRUE : FALSE;
}

INTERNAL INT uri_classify_host_internal(const BYTE *s, DWORD len) {
    DWORD i;
    if (s == NULL || len == 0u) {
        return URI_HOST_NONE;
    }

    if (s[0] == (BYTE)'[') {
        if (len < 4u || s[len - 1u] != (BYTE)']') {
            return URI_ERR_HOST;
        }
        if (uri_parse_ipv6_bare_internal(s + 1u, len - 2u, NULL)) {
            return URI_HOST_IPV6;
        }
        if (uri_validate_ipvfuture(s + 1u, len - 2u)) {
            return URI_HOST_IPVFUTURE;
        }
        return URI_ERR_HOST;
    }

    if (uri_parse_ipv4_internal(s, len, NULL)) {
        return URI_HOST_IPV4;
    }

    /* Validate reg-name = *( unreserved / pct-encoded / sub-delims ) */
    i = 0u;
    while (i < len) {
        BYTE c = s[i];
        if (c == (BYTE)'%') {
            if (i + 2u >= len || !uri_is_hexdig(s[i + 1u]) || !uri_is_hexdig(s[i + 2u])) {
                return URI_ERR_HOST;
            }
            i += 3u;
        } else if (uri_is_unreserved(c) || uri_is_sub_delim(c)) {
            i++;
        } else {
            return URI_ERR_HOST;
        }
    }

    return URI_HOST_REGNAME;
}

/* ---- Default port lookup ---- */

INTERNAL DWORD uri_default_port_internal(const BYTE *scheme, DWORD len) {
    static const BYTE s_http[]  = { 'h', 't', 't', 'p' };
    static const BYTE s_https[] = { 'h', 't', 't', 'p', 's' };
    static const BYTE s_ws[]    = { 'w', 's' };
    static const BYTE s_wss[]   = { 'w', 's', 's' };
    static const BYTE s_ftp[]   = { 'f', 't', 'p' };
    static const BYTE s_ssh[]   = { 's', 's', 'h' };

    if (scheme == NULL || len == 0u) {
        return 0u;
    }
    if (uri_eq_ci_lit(scheme, len, s_http, 4u))  return 80u;
    if (uri_eq_ci_lit(scheme, len, s_https, 5u)) return 443u;
    if (uri_eq_ci_lit(scheme, len, s_ws, 2u))    return 80u;
    if (uri_eq_ci_lit(scheme, len, s_wss, 3u))   return 443u;
    if (uri_eq_ci_lit(scheme, len, s_ftp, 3u))   return 21u;
    if (uri_eq_ci_lit(scheme, len, s_ssh, 3u))   return 22u;
    return 0u;
}

INTERNAL BOOL uri_scheme_prefers_root_slash(const BYTE *scheme, DWORD len) {
    DWORD dp = uri_default_port_internal(scheme, len);
    return (dp == 80u || dp == 443u || dp == 21u) ? TRUE : FALSE;
}

/* ---- Core RFC 3986 Section 3 parser ---- */

INTERNAL INT uri_parse_into(const BYTE *src, DWORD len, UriParts *out) {
    DWORD i = 0u;
    DWORD auth_start = 0u;
    DWORD auth_end = 0u;
    DWORD path_start = 0u;
    DWORD end = len;
    DWORD q_pos = len;
    DWORD f_pos = len;
    DWORD j;

    uri_zero_parts(out);
    if (src == NULL && len > 0u) {
        return URI_ERR_PARAM;
    }

    /* Find first '#' (fragment) and first '?' before '#' (query) */
    for (j = 0u; j < len; j++) {
        if (src[j] == (BYTE)'#') {
            f_pos = j;
            break;
        }
        if (src[j] == (BYTE)'?' && q_pos == len) {
            q_pos = j;
        }
    }

    if (f_pos < len) {
        out->has_fragment = 1u;
        out->fragment_off = f_pos + 1u;
        out->fragment_len = len - (f_pos + 1u);
        end = f_pos;
    }

    if (q_pos < end) {
        out->has_query = 1u;
        out->query_off = q_pos + 1u;
        out->query_len = end - (q_pos + 1u);
        end = q_pos;
    }

    /* Scheme: ALPHA *( ALPHA / DIGIT / "+" / "-" / "." ) ":" */
    if (end > 0u && uri_is_alpha(src[0])) {
        j = 1u;
        while (j < end && uri_is_scheme_char(src[j])) {
            j++;
        }
        if (j < end && src[j] == (BYTE)':') {
            out->has_scheme = 1u;
            out->scheme_off = 0u;
            out->scheme_len = j;
            i = j + 1u;
        }
    }

    /* Authority: "//" followed by authority until "/" or end */
    if (i + 1u < end && src[i] == (BYTE)'/' && src[i + 1u] == (BYTE)'/') {
        DWORD at_pos = end;
        DWORD host_start;
        DWORD host_end;
        DWORD port_start;
        DWORD port_end;
        BOOL has_colon = FALSE;

        out->has_authority = 1u;
        auth_start = i + 2u;
        auth_end = auth_start;
        while (auth_end < end && src[auth_end] != (BYTE)'/') {
            auth_end++;
        }
        out->authority_off = auth_start;
        out->authority_len = auth_end - auth_start;

        /* Find last '@' inside authority for userinfo */
        for (j = auth_start; j < auth_end; j++) {
            if (src[j] == (BYTE)'@') {
                at_pos = j;
            }
        }
        if (at_pos < auth_end) {
            out->has_userinfo = 1u;
            out->userinfo_off = auth_start;
            out->userinfo_len = at_pos - auth_start;
            host_start = at_pos + 1u;
        } else {
            host_start = auth_start;
        }

        host_end = auth_end;
        port_start = auth_end;
        port_end = auth_end;

        if (host_start < auth_end && src[host_start] == (BYTE)'[') {
            /* IP-literal host */
            DWORD rb = host_start + 1u;
            while (rb < auth_end && src[rb] != (BYTE)']') {
                rb++;
            }
            if (rb >= auth_end) {
                return URI_ERR_HOST;
            }
            host_end = rb + 1u;
            if (host_end < auth_end) {
                if (src[host_end] != (BYTE)':') {
                    return URI_ERR_SYNTAX;
                }
                has_colon = TRUE;
                port_start = host_end + 1u;
                port_end = auth_end;
            }
        } else {
            /* IPv4 or reg-name: find last ':' */
            DWORD colon = auth_end;
            for (j = host_start; j < auth_end; j++) {
                if (src[j] == (BYTE)':') {
                    colon = j;
                }
            }
            if (colon < auth_end) {
                has_colon = TRUE;
                host_end = colon;
                port_start = colon + 1u;
                port_end = auth_end;
            }
        }

        out->host_off = host_start;
        out->host_len = host_end - host_start;
        out->host_kind = uri_classify_host_internal(src + host_start, out->host_len);

        if (has_colon) {
            DWORD p_len = port_end - port_start;
            out->has_port = 1u;
            out->port_off = port_start;
            out->port_len = p_len;
            if (p_len > 0u) {
                DWORD pval = 0u;
                for (j = port_start; j < port_end; j++) {
                    if (!uri_is_digit(src[j])) {
                        return URI_ERR_PORT;
                    }
                    pval = pval * 10u + (DWORD)(src[j] - (BYTE)'0');
                    if (pval > 65535u) {
                        return URI_ERR_PORT;
                    }
                }
                out->port_num = (INT)pval;
            } else {
                out->port_num = -1;
            }
        }

        path_start = auth_end;
    } else {
        path_start = i;
    }

    out->path_off = path_start;
    out->path_len = end - path_start;
    return URI_OK;
}

/* ---- RFC 3986 Section 5.2.4 remove_dot_segments ---- */

INTERNAL INT uri_remove_dot_segments_internal(const BYTE *in, DWORD in_len,
                                              BYTE *out, DWORD out_cap) {
    DWORD in_pos = 0u;
    DWORD out_len = 0u;
    DWORD rem;

    if (in_len > URI_MAX_LEN) {
        return URI_ERR_BUF_SMALL;
    }
    if (in_len > 0u) {
        uri_copy(g_dot_in_buf, in, in_len);
    }

    while (in_pos < in_len) {
        rem = in_len - in_pos;

        /* A. If the input buffer begins with a prefix of "../" or "./", remove it. */
        if (rem >= 3u && g_dot_in_buf[in_pos] == (BYTE)'.' &&
            g_dot_in_buf[in_pos + 1u] == (BYTE)'.' &&
            g_dot_in_buf[in_pos + 2u] == (BYTE)'/') {
            in_pos += 3u;
            continue;
        }
        if (rem >= 2u && g_dot_in_buf[in_pos] == (BYTE)'.' &&
            g_dot_in_buf[in_pos + 1u] == (BYTE)'/') {
            in_pos += 2u;
            continue;
        }

        /* B. If the input buffer begins with "/./" or "/." (complete), replace with "/". */
        if (rem >= 3u && g_dot_in_buf[in_pos] == (BYTE)'/' &&
            g_dot_in_buf[in_pos + 1u] == (BYTE)'.' &&
            g_dot_in_buf[in_pos + 2u] == (BYTE)'/') {
            in_pos += 2u;
            g_dot_in_buf[in_pos] = (BYTE)'/';
            continue;
        }
        if (rem == 2u && g_dot_in_buf[in_pos] == (BYTE)'/' &&
            g_dot_in_buf[in_pos + 1u] == (BYTE)'.') {
            in_pos += 1u;
            g_dot_in_buf[in_pos] = (BYTE)'/';
            continue;
        }

        /* C. If the input buffer begins with "/../" or "/.." (complete), replace with "/"
         *    and remove the last segment and its preceding "/" from the output buffer. */
        if (rem >= 4u && g_dot_in_buf[in_pos] == (BYTE)'/' &&
            g_dot_in_buf[in_pos + 1u] == (BYTE)'.' &&
            g_dot_in_buf[in_pos + 2u] == (BYTE)'.' &&
            g_dot_in_buf[in_pos + 3u] == (BYTE)'/') {
            in_pos += 3u;
            g_dot_in_buf[in_pos] = (BYTE)'/';
            while (out_len > 0u && g_dot_out_buf[out_len - 1u] != (BYTE)'/') {
                out_len--;
            }
            if (out_len > 0u) {
                out_len--;
            }
            continue;
        }
        if (rem == 3u && g_dot_in_buf[in_pos] == (BYTE)'/' &&
            g_dot_in_buf[in_pos + 1u] == (BYTE)'.' &&
            g_dot_in_buf[in_pos + 2u] == (BYTE)'.') {
            in_pos += 2u;
            g_dot_in_buf[in_pos] = (BYTE)'/';
            while (out_len > 0u && g_dot_out_buf[out_len - 1u] != (BYTE)'/') {
                out_len--;
            }
            if (out_len > 0u) {
                out_len--;
            }
            continue;
        }

        /* D. If the input buffer consists only of "." or "..", remove it. */
        if (rem == 1u && g_dot_in_buf[in_pos] == (BYTE)'.') {
            in_pos += 1u;
            continue;
        }
        if (rem == 2u && g_dot_in_buf[in_pos] == (BYTE)'.' &&
            g_dot_in_buf[in_pos + 1u] == (BYTE)'.') {
            in_pos += 2u;
            continue;
        }

        /* E. Move the first path segment (including initial '/' if any) to output. */
        {
            DWORD seg_start = in_pos;
            if (g_dot_in_buf[in_pos] == (BYTE)'/') {
                in_pos++;
            }
            while (in_pos < in_len && g_dot_in_buf[in_pos] != (BYTE)'/') {
                in_pos++;
            }
            if (!uri_buf_append_slice(g_dot_out_buf, URI_MAX_LEN, &out_len,
                                      g_dot_in_buf + seg_start, in_pos - seg_start)) {
                return URI_ERR_BUF_SMALL;
            }
        }
    }

    if (out_len > out_cap) {
        return URI_ERR_BUF_SMALL;
    }
    if (out_len > 0u) {
        uri_copy(out, g_dot_out_buf, out_len);
    }
    return (INT)out_len;
}

/* ---- RFC 3986 Section 5.3 recomposition helper ---- */

INTERNAL INT uri_recompose_parts(const BYTE *scheme_src, DWORD scheme_len, BOOL has_scheme,
                                 const BYTE *auth_src, DWORD auth_len, BOOL has_auth,
                                 const BYTE *path_src, DWORD path_len,
                                 const BYTE *query_src, DWORD query_len, BOOL has_query,
                                 const BYTE *frag_src, DWORD frag_len, BOOL has_frag,
                                 BYTE *out, DWORD out_cap) {
    DWORD pos = 0u;

    if (has_scheme) {
        if (!uri_buf_append_slice(out, out_cap, &pos, scheme_src, scheme_len) ||
            !uri_buf_append(out, out_cap, &pos, (BYTE)':')) {
            return URI_ERR_BUF_SMALL;
        }
    }
    if (has_auth) {
        if (!uri_buf_append(out, out_cap, &pos, (BYTE)'/') ||
            !uri_buf_append(out, out_cap, &pos, (BYTE)'/') ||
            !uri_buf_append_slice(out, out_cap, &pos, auth_src, auth_len)) {
            return URI_ERR_BUF_SMALL;
        }
    }
    if (path_len > 0u) {
        if (!uri_buf_append_slice(out, out_cap, &pos, path_src, path_len)) {
            return URI_ERR_BUF_SMALL;
        }
    }
    if (has_query) {
        if (!uri_buf_append(out, out_cap, &pos, (BYTE)'?') ||
            !uri_buf_append_slice(out, out_cap, &pos, query_src, query_len)) {
            return URI_ERR_BUF_SMALL;
        }
    }
    if (has_frag) {
        if (!uri_buf_append(out, out_cap, &pos, (BYTE)'#') ||
            !uri_buf_append_slice(out, out_cap, &pos, frag_src, frag_len)) {
            return URI_ERR_BUF_SMALL;
        }
    }
    return (INT)pos;
}

/* ---- Percent-encoding normalization (RFC 3986 Section 6.2.2.1 & 6.2.2.2) ---- */

INTERNAL INT uri_normalize_pct_slice(const BYTE *src, DWORD len,
                                     BYTE *out, DWORD out_cap,
                                     BOOL lowercase_plain) {
    DWORD i = 0u;
    DWORD pos = 0u;

    while (i < len) {
        BYTE c = src[i];
        if (c == (BYTE)'%' && i + 2u < len &&
            uri_is_hexdig(src[i + 1u]) && uri_is_hexdig(src[i + 2u])) {
            INT hi = uri_hex_val(src[i + 1u]);
            INT lo = uri_hex_val(src[i + 2u]);
            BYTE decoded = (BYTE)(((DWORD)hi << 4) | (DWORD)lo);
            if (uri_is_unreserved(decoded)) {
                if (lowercase_plain) {
                    decoded = uri_ascii_lower(decoded);
                }
                if (!uri_buf_append(out, out_cap, &pos, decoded)) {
                    return URI_ERR_BUF_SMALL;
                }
            } else {
                if (!uri_buf_append(out, out_cap, &pos, (BYTE)'%') ||
                    !uri_buf_append(out, out_cap, &pos, uri_hex_upper((DWORD)hi)) ||
                    !uri_buf_append(out, out_cap, &pos, uri_hex_upper((DWORD)lo))) {
                    return URI_ERR_BUF_SMALL;
                }
            }
            i += 3u;
        } else {
            if (lowercase_plain) {
                c = uri_ascii_lower(c);
            }
            if (!uri_buf_append(out, out_cap, &pos, c)) {
                return URI_ERR_BUF_SMALL;
            }
            i++;
        }
    }
    return (INT)pos;
}

/* ---- Percent encode / decode helpers ---- */

INTERNAL INT uri_percent_decode_internal(const BYTE *src, DWORD len,
                                         BYTE *out, DWORD out_cap,
                                         BOOL plus_is_space) {
    DWORD i = 0u;
    DWORD pos = 0u;

    while (i < len) {
        BYTE c = src[i];
        if (c == (BYTE)'%' && i + 2u < len &&
            uri_is_hexdig(src[i + 1u]) && uri_is_hexdig(src[i + 2u])) {
            INT hi = uri_hex_val(src[i + 1u]);
            INT lo = uri_hex_val(src[i + 2u]);
            if (!uri_buf_append(out, out_cap, &pos, (BYTE)(((DWORD)hi << 4) | (DWORD)lo))) {
                return URI_ERR_BUF_SMALL;
            }
            i += 3u;
        } else if (plus_is_space && c == (BYTE)'+') {
            if (!uri_buf_append(out, out_cap, &pos, (BYTE)' ')) {
                return URI_ERR_BUF_SMALL;
            }
            i++;
        } else {
            if (!uri_buf_append(out, out_cap, &pos, c)) {
                return URI_ERR_BUF_SMALL;
            }
            i++;
        }
    }
    return (INT)pos;
}

INTERNAL INT uri_percent_encode_internal(const BYTE *src, DWORD len,
                                         BYTE *out, DWORD out_cap,
                                         BOOL space_as_plus) {
    DWORD i = 0u;
    DWORD pos = 0u;

    for (i = 0u; i < len; i++) {
        BYTE c = src[i];
        if (uri_is_unreserved(c)) {
            if (!uri_buf_append(out, out_cap, &pos, c)) {
                return URI_ERR_BUF_SMALL;
            }
        } else if (space_as_plus && c == (BYTE)' ') {
            if (!uri_buf_append(out, out_cap, &pos, (BYTE)'+')) {
                return URI_ERR_BUF_SMALL;
            }
        } else {
            if (!uri_buf_append(out, out_cap, &pos, (BYTE)'%') ||
                !uri_buf_append(out, out_cap, &pos, uri_hex_upper((DWORD)(c >> 4))) ||
                !uri_buf_append(out, out_cap, &pos, uri_hex_upper((DWORD)(c & 0x0Fu)))) {
                return URI_ERR_BUF_SMALL;
            }
        }
    }
    return (INT)pos;
}

/* ---- Exported buffer accessors ---- */

WASM_EXPORT BYTE *uri_get_input_buf(void) {
    return g_input_buf;
}

WASM_EXPORT BYTE *uri_get_base_buf(void) {
    return g_base_buf;
}

WASM_EXPORT BYTE *uri_get_output_buf(void) {
    return g_output_buf;
}

WASM_EXPORT DWORD uri_get_scratch_size(void) {
    return URI_SCRATCH_SIZE;
}

WASM_EXPORT DWORD uri_get_version(void) {
    return 0x00010000u;
}

WASM_EXPORT INT uri_get_last_error(void) {
    return g_last_error;
}

/* ---- Exported parsing & component access ---- */

WASM_EXPORT INT uri_parse_buf(const BYTE *src, DWORD len) {
    INT rc;
    if (len > URI_MAX_LEN) {
        g_last_error = URI_ERR_BUF_SMALL;
        return URI_ERR_BUF_SMALL;
    }
    if (src == NULL && len > 0u) {
        g_last_error = URI_ERR_PARAM;
        return URI_ERR_PARAM;
    }
    if (len > 0u) {
        uri_copy(g_parsed_src, src, len);
    }
    g_parsed_len = len;
    rc = uri_parse_into(g_parsed_src, len, &g_parsed);
    g_last_error = rc;
    return rc;
}

WASM_EXPORT DWORD uri_comp_present(DWORD part_id) {
    switch (part_id) {
        case URI_PART_SCHEME:    return (DWORD)g_parsed.has_scheme;
        case URI_PART_AUTHORITY: return (DWORD)g_parsed.has_authority;
        case URI_PART_USERINFO:  return (DWORD)g_parsed.has_userinfo;
        case URI_PART_HOST:      return (g_parsed.host_len > 0u) ? 1u : 0u;
        case URI_PART_PORT:      return (DWORD)g_parsed.has_port;
        case URI_PART_PATH:      return 1u;
        case URI_PART_QUERY:     return (DWORD)g_parsed.has_query;
        case URI_PART_FRAGMENT:  return (DWORD)g_parsed.has_fragment;
        default:                 return 0u;
    }
}

WASM_EXPORT DWORD uri_comp_off(DWORD part_id) {
    switch (part_id) {
        case URI_PART_SCHEME:    return g_parsed.scheme_off;
        case URI_PART_AUTHORITY: return g_parsed.authority_off;
        case URI_PART_USERINFO:  return g_parsed.userinfo_off;
        case URI_PART_HOST:      return g_parsed.host_off;
        case URI_PART_PORT:      return g_parsed.port_off;
        case URI_PART_PATH:      return g_parsed.path_off;
        case URI_PART_QUERY:     return g_parsed.query_off;
        case URI_PART_FRAGMENT:  return g_parsed.fragment_off;
        default:                 return 0u;
    }
}

WASM_EXPORT DWORD uri_comp_len(DWORD part_id) {
    switch (part_id) {
        case URI_PART_SCHEME:    return g_parsed.scheme_len;
        case URI_PART_AUTHORITY: return g_parsed.authority_len;
        case URI_PART_USERINFO:  return g_parsed.userinfo_len;
        case URI_PART_HOST:      return g_parsed.host_len;
        case URI_PART_PORT:      return g_parsed.port_len;
        case URI_PART_PATH:      return g_parsed.path_len;
        case URI_PART_QUERY:     return g_parsed.query_len;
        case URI_PART_FRAGMENT:  return g_parsed.fragment_len;
        default:                 return 0u;
    }
}

WASM_EXPORT INT uri_comp_copy(DWORD part_id, BYTE *out, DWORD out_cap) {
    DWORD off = uri_comp_off(part_id);
    DWORD len = uri_comp_len(part_id);
    if (out == NULL) {
        return URI_ERR_PARAM;
    }
    if (len > out_cap) {
        return URI_ERR_BUF_SMALL;
    }
    if (len > 0u) {
        uri_copy(out, g_parsed_src + off, len);
    }
    return (INT)len;
}

WASM_EXPORT INT uri_get_host_kind(void) {
    return g_parsed.host_kind;
}

WASM_EXPORT INT uri_get_port(void) {
    return g_parsed.port_num;
}

WASM_EXPORT DWORD uri_get_effective_port(void) {
    if (g_parsed.port_num >= 0) {
        return (DWORD)g_parsed.port_num;
    }
    if (g_parsed.has_scheme) {
        return uri_default_port_internal(g_parsed_src + g_parsed.scheme_off,
                                         g_parsed.scheme_len);
    }
    return 0u;
}

WASM_EXPORT DWORD uri_is_absolute(void) {
    return (g_parsed.has_scheme && !g_parsed.has_fragment) ? 1u : 0u;
}

WASM_EXPORT DWORD uri_default_port(const BYTE *scheme, DWORD scheme_len) {
    return uri_default_port_internal(scheme, scheme_len);
}

WASM_EXPORT DWORD uri_is_default_port(const BYTE *scheme, DWORD scheme_len, DWORD port) {
    DWORD dp = uri_default_port_internal(scheme, scheme_len);
    return (dp != 0u && dp == port) ? 1u : 0u;
}

/* ---- Exported host validators ---- */

WASM_EXPORT DWORD uri_validate_ipv4(const BYTE *s, DWORD len) {
    return uri_parse_ipv4_internal(s, len, NULL) ? 1u : 0u;
}

WASM_EXPORT DWORD uri_parse_ipv4(const BYTE *s, DWORD len, BYTE *out4) {
    if (out4 == NULL) {
        return 0u;
    }
    return uri_parse_ipv4_internal(s, len, out4) ? 1u : 0u;
}

WASM_EXPORT DWORD uri_validate_ipv6_bare(const BYTE *s, DWORD len) {
    return uri_parse_ipv6_bare_internal(s, len, NULL) ? 1u : 0u;
}

WASM_EXPORT DWORD uri_validate_ipv6_literal(const BYTE *s, DWORD len) {
    if (s == NULL || len < 4u || s[0] != (BYTE)'[' || s[len - 1u] != (BYTE)']') {
        return 0u;
    }
    return uri_parse_ipv6_bare_internal(s + 1u, len - 2u, NULL) ? 1u : 0u;
}

WASM_EXPORT DWORD uri_parse_ipv6_bare(const BYTE *s, DWORD len, BYTE *out16) {
    if (out16 == NULL) {
        return 0u;
    }
    return uri_parse_ipv6_bare_internal(s, len, out16) ? 1u : 0u;
}

WASM_EXPORT INT uri_validate_host(const BYTE *s, DWORD len) {
    return uri_classify_host_internal(s, len);
}

/* ---- Exported dot-segment removal & relative resolution ---- */

WASM_EXPORT INT uri_remove_dot_segments(const BYTE *in, DWORD in_len,
                                        BYTE *out, DWORD out_cap) {
    INT rc;
    if ((in == NULL && in_len > 0u) || out == NULL) {
        g_last_error = URI_ERR_PARAM;
        return URI_ERR_PARAM;
    }
    rc = uri_remove_dot_segments_internal(in, in_len, out, out_cap);
    g_last_error = (rc < 0) ? rc : URI_OK;
    return rc;
}

WASM_EXPORT INT uri_resolve(const BYTE *base, DWORD base_len,
                            const BYTE *ref, DWORD ref_len,
                            BYTE *out, DWORD out_cap,
                            DWORD strict) {
    INT rc;
    BOOL r_has_scheme;
    const BYTE *t_scheme_src = NULL;
    DWORD t_scheme_len = 0u;
    BOOL t_has_scheme = FALSE;
    const BYTE *t_auth_src = NULL;
    DWORD t_auth_len = 0u;
    BOOL t_has_auth = FALSE;
    const BYTE *t_path_src = NULL;
    DWORD t_path_len = 0u;
    const BYTE *t_query_src = NULL;
    DWORD t_query_len = 0u;
    BOOL t_has_query = FALSE;
    const BYTE *t_frag_src = NULL;
    DWORD t_frag_len = 0u;
    BOOL t_has_frag = FALSE;

    if ((base == NULL && base_len > 0u) || (ref == NULL && ref_len > 0u) || out == NULL) {
        g_last_error = URI_ERR_PARAM;
        return URI_ERR_PARAM;
    }

    rc = uri_parse_into(base, base_len, &g_base_parts);
    if (rc != URI_OK) {
        g_last_error = rc;
        return rc;
    }
    rc = uri_parse_into(ref, ref_len, &g_ref_parts);
    if (rc != URI_OK) {
        g_last_error = rc;
        return rc;
    }

    uri_zero_parts(&g_target_parts);

    r_has_scheme = g_ref_parts.has_scheme ? TRUE : FALSE;
    if (strict == 0u && r_has_scheme && g_base_parts.has_scheme) {
        if (uri_eq_ci(ref + g_ref_parts.scheme_off, g_ref_parts.scheme_len,
                      base + g_base_parts.scheme_off, g_base_parts.scheme_len)) {
            r_has_scheme = FALSE;
        }
    }

    if (r_has_scheme) {
        t_has_scheme = TRUE;
        t_scheme_src = ref + g_ref_parts.scheme_off;
        t_scheme_len = g_ref_parts.scheme_len;

        t_has_auth = g_ref_parts.has_authority ? TRUE : FALSE;
        t_auth_src = ref + g_ref_parts.authority_off;
        t_auth_len = g_ref_parts.authority_len;

        rc = uri_remove_dot_segments_internal(ref + g_ref_parts.path_off,
                                              g_ref_parts.path_len,
                                              g_norm_path_buf, URI_MAX_LEN);
        if (rc < 0) {
            g_last_error = rc;
            return rc;
        }
        t_path_src = g_norm_path_buf;
        t_path_len = (DWORD)rc;

        t_has_query = g_ref_parts.has_query ? TRUE : FALSE;
        t_query_src = ref + g_ref_parts.query_off;
        t_query_len = g_ref_parts.query_len;
    } else {
        if (g_ref_parts.has_authority) {
            t_has_auth = TRUE;
            t_auth_src = ref + g_ref_parts.authority_off;
            t_auth_len = g_ref_parts.authority_len;

            rc = uri_remove_dot_segments_internal(ref + g_ref_parts.path_off,
                                                  g_ref_parts.path_len,
                                                  g_norm_path_buf, URI_MAX_LEN);
            if (rc < 0) {
                g_last_error = rc;
                return rc;
            }
            t_path_src = g_norm_path_buf;
            t_path_len = (DWORD)rc;

            t_has_query = g_ref_parts.has_query ? TRUE : FALSE;
            t_query_src = ref + g_ref_parts.query_off;
            t_query_len = g_ref_parts.query_len;
        } else {
            if (g_ref_parts.path_len == 0u) {
                t_path_src = base + g_base_parts.path_off;
                t_path_len = g_base_parts.path_len;
                if (g_ref_parts.has_query) {
                    t_has_query = TRUE;
                    t_query_src = ref + g_ref_parts.query_off;
                    t_query_len = g_ref_parts.query_len;
                } else {
                    t_has_query = g_base_parts.has_query ? TRUE : FALSE;
                    t_query_src = base + g_base_parts.query_off;
                    t_query_len = g_base_parts.query_len;
                }
            } else {
                if (ref[g_ref_parts.path_off] == (BYTE)'/') {
                    rc = uri_remove_dot_segments_internal(ref + g_ref_parts.path_off,
                                                          g_ref_parts.path_len,
                                                          g_norm_path_buf, URI_MAX_LEN);
                    if (rc < 0) {
                        g_last_error = rc;
                        return rc;
                    }
                    t_path_src = g_norm_path_buf;
                    t_path_len = (DWORD)rc;
                } else {
                    /* RFC 3986 Section 5.2.3 merge */
                    DWORD mlen = 0u;
                    if (g_base_parts.has_authority && g_base_parts.path_len == 0u) {
                        if (!uri_buf_append(g_merge_buf, URI_MAX_LEN, &mlen, (BYTE)'/')) {
                            g_last_error = URI_ERR_BUF_SMALL;
                            return URI_ERR_BUF_SMALL;
                        }
                    } else {
                        DWORD bp_len = g_base_parts.path_len;
                        const BYTE *bp = base + g_base_parts.path_off;
                        DWORD last_slash = bp_len;
                        DWORD k;
                        for (k = 0u; k < bp_len; k++) {
                            if (bp[k] == (BYTE)'/') {
                                last_slash = k;
                            }
                        }
                        if (last_slash < bp_len) {
                            if (!uri_buf_append_slice(g_merge_buf, URI_MAX_LEN, &mlen,
                                                      bp, last_slash + 1u)) {
                                g_last_error = URI_ERR_BUF_SMALL;
                                return URI_ERR_BUF_SMALL;
                            }
                        }
                    }
                    if (!uri_buf_append_slice(g_merge_buf, URI_MAX_LEN, &mlen,
                                              ref + g_ref_parts.path_off,
                                              g_ref_parts.path_len)) {
                        g_last_error = URI_ERR_BUF_SMALL;
                        return URI_ERR_BUF_SMALL;
                    }
                    rc = uri_remove_dot_segments_internal(g_merge_buf, mlen,
                                                          g_norm_path_buf, URI_MAX_LEN);
                    if (rc < 0) {
                        g_last_error = rc;
                        return rc;
                    }
                    t_path_src = g_norm_path_buf;
                    t_path_len = (DWORD)rc;
                }
                t_has_query = g_ref_parts.has_query ? TRUE : FALSE;
                t_query_src = ref + g_ref_parts.query_off;
                t_query_len = g_ref_parts.query_len;
            }
            t_has_auth = g_base_parts.has_authority ? TRUE : FALSE;
            t_auth_src = base + g_base_parts.authority_off;
            t_auth_len = g_base_parts.authority_len;
        }
        t_has_scheme = g_base_parts.has_scheme ? TRUE : FALSE;
        t_scheme_src = base + g_base_parts.scheme_off;
        t_scheme_len = g_base_parts.scheme_len;
    }

    t_has_frag = g_ref_parts.has_fragment ? TRUE : FALSE;
    t_frag_src = ref + g_ref_parts.fragment_off;
    t_frag_len = g_ref_parts.fragment_len;

    rc = uri_recompose_parts(t_scheme_src, t_scheme_len, t_has_scheme,
                             t_auth_src, t_auth_len, t_has_auth,
                             t_path_src, t_path_len,
                             t_query_src, t_query_len, t_has_query,
                             t_frag_src, t_frag_len, t_has_frag,
                             out, out_cap);
    g_last_error = (rc < 0) ? rc : URI_OK;
    return rc;
}

/* ---- Exported normalization & percent coding ---- */

WASM_EXPORT INT uri_normalize(const BYTE *src, DWORD len, BYTE *out, DWORD out_cap) {
    INT rc;
    DWORD pos = 0u;
    DWORD dp = 0u;
    DWORD k;

    if ((src == NULL && len > 0u) || out == NULL) {
        g_last_error = URI_ERR_PARAM;
        return URI_ERR_PARAM;
    }
    if (len > URI_MAX_LEN) {
        g_last_error = URI_ERR_BUF_SMALL;
        return URI_ERR_BUF_SMALL;
    }

    rc = uri_parse_into(src, len, &g_norm_parts);
    if (rc != URI_OK) {
        g_last_error = rc;
        return rc;
    }

    /* 1. Lowercase scheme */
    if (g_norm_parts.has_scheme) {
        dp = uri_default_port_internal(src + g_norm_parts.scheme_off,
                                       g_norm_parts.scheme_len);
        for (k = 0u; k < g_norm_parts.scheme_len; k++) {
            if (!uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos,
                                uri_ascii_lower(src[g_norm_parts.scheme_off + k]))) {
                g_last_error = URI_ERR_BUF_SMALL;
                return URI_ERR_BUF_SMALL;
            }
        }
        if (!uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos, (BYTE)':')) {
            g_last_error = URI_ERR_BUF_SMALL;
            return URI_ERR_BUF_SMALL;
        }
    }

    /* 2. Authority: userinfo (pct-norm), host (lowercase + pct-norm), port (omit empty/default) */
    if (g_norm_parts.has_authority) {
        if (!uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos, (BYTE)'/') ||
            !uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos, (BYTE)'/')) {
            g_last_error = URI_ERR_BUF_SMALL;
            return URI_ERR_BUF_SMALL;
        }
        if (g_norm_parts.has_userinfo) {
            rc = uri_normalize_pct_slice(src + g_norm_parts.userinfo_off,
                                         g_norm_parts.userinfo_len,
                                         g_recomp_buf + pos, URI_MAX_LEN - pos,
                                         FALSE);
            if (rc < 0) {
                g_last_error = rc;
                return rc;
            }
            pos += (DWORD)rc;
            if (!uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos, (BYTE)'@')) {
                g_last_error = URI_ERR_BUF_SMALL;
                return URI_ERR_BUF_SMALL;
            }
        }
        if (g_norm_parts.host_len > 0u) {
            BOOL lc_host = (g_norm_parts.host_kind == URI_HOST_REGNAME ||
                            g_norm_parts.host_kind == URI_HOST_IPV6) ? TRUE : FALSE;
            rc = uri_normalize_pct_slice(src + g_norm_parts.host_off,
                                         g_norm_parts.host_len,
                                         g_recomp_buf + pos, URI_MAX_LEN - pos,
                                         lc_host);
            if (rc < 0) {
                g_last_error = rc;
                return rc;
            }
            pos += (DWORD)rc;
        }
        if (g_norm_parts.has_port && g_norm_parts.port_len > 0u) {
            BOOL is_def = (dp != 0u && g_norm_parts.port_num >= 0 &&
                           (DWORD)g_norm_parts.port_num == dp) ? TRUE : FALSE;
            if (!is_def) {
                if (!uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos, (BYTE)':')) {
                    g_last_error = URI_ERR_BUF_SMALL;
                    return URI_ERR_BUF_SMALL;
                }
                /* Strip leading zeros from numeric port if valid */
                if (g_norm_parts.port_num >= 0) {
                    BYTE pbuf[8];
                    DWORD plen = 0u;
                    DWORD pv = (DWORD)g_norm_parts.port_num;
                    if (pv == 0u) {
                        pbuf[plen++] = (BYTE)'0';
                    } else {
                        BYTE rev[8];
                        DWORD rlen = 0u;
                        while (pv > 0u) {
                            rev[rlen++] = (BYTE)((BYTE)'0' + (BYTE)(pv % 10u));
                            pv /= 10u;
                        }
                        while (rlen > 0u) {
                            pbuf[plen++] = rev[--rlen];
                        }
                    }
                    if (!uri_buf_append_slice(g_recomp_buf, URI_MAX_LEN, &pos, pbuf, plen)) {
                        g_last_error = URI_ERR_BUF_SMALL;
                        return URI_ERR_BUF_SMALL;
                    }
                }
            }
        }
    }

    /* 3. Path: pct-norm + remove_dot_segments (+ default "/" for http/https/ws/wss/ftp) */
    {
        INT pnorm_len = uri_normalize_pct_slice(src + g_norm_parts.path_off,
                                                g_norm_parts.path_len,
                                                g_norm_tmp_buf, URI_MAX_LEN,
                                                FALSE);
        if (pnorm_len < 0) {
            g_last_error = pnorm_len;
            return pnorm_len;
        }
        rc = uri_remove_dot_segments_internal(g_norm_tmp_buf, (DWORD)pnorm_len,
                                              g_norm_path_buf, URI_MAX_LEN);
        if (rc < 0) {
            g_last_error = rc;
            return rc;
        }
        if (rc == 0 && g_norm_parts.has_authority && g_norm_parts.has_scheme &&
            uri_scheme_prefers_root_slash(src + g_norm_parts.scheme_off,
                                          g_norm_parts.scheme_len)) {
            if (!uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos, (BYTE)'/')) {
                g_last_error = URI_ERR_BUF_SMALL;
                return URI_ERR_BUF_SMALL;
            }
        } else if (rc > 0) {
            if (!uri_buf_append_slice(g_recomp_buf, URI_MAX_LEN, &pos,
                                      g_norm_path_buf, (DWORD)rc)) {
                g_last_error = URI_ERR_BUF_SMALL;
                return URI_ERR_BUF_SMALL;
            }
        }
    }

    /* 4. Query: pct-norm */
    if (g_norm_parts.has_query) {
        if (!uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos, (BYTE)'?')) {
            g_last_error = URI_ERR_BUF_SMALL;
            return URI_ERR_BUF_SMALL;
        }
        rc = uri_normalize_pct_slice(src + g_norm_parts.query_off,
                                     g_norm_parts.query_len,
                                     g_recomp_buf + pos, URI_MAX_LEN - pos,
                                     FALSE);
        if (rc < 0) {
            g_last_error = rc;
            return rc;
        }
        pos += (DWORD)rc;
    }

    /* 5. Fragment: pct-norm */
    if (g_norm_parts.has_fragment) {
        if (!uri_buf_append(g_recomp_buf, URI_MAX_LEN, &pos, (BYTE)'#')) {
            g_last_error = URI_ERR_BUF_SMALL;
            return URI_ERR_BUF_SMALL;
        }
        rc = uri_normalize_pct_slice(src + g_norm_parts.fragment_off,
                                     g_norm_parts.fragment_len,
                                     g_recomp_buf + pos, URI_MAX_LEN - pos,
                                     FALSE);
        if (rc < 0) {
            g_last_error = rc;
            return rc;
        }
        pos += (DWORD)rc;
    }

    if (pos > out_cap) {
        g_last_error = URI_ERR_BUF_SMALL;
        return URI_ERR_BUF_SMALL;
    }
    if (pos > 0u) {
        uri_copy(out, g_recomp_buf, pos);
    }
    g_last_error = URI_OK;
    return (INT)pos;
}

WASM_EXPORT INT uri_percent_encode(const BYTE *src, DWORD len,
                                   BYTE *out, DWORD out_cap,
                                   DWORD space_as_plus) {
    INT rc;
    if ((src == NULL && len > 0u) || out == NULL) {
        g_last_error = URI_ERR_PARAM;
        return URI_ERR_PARAM;
    }
    rc = uri_percent_encode_internal(src, len, out, out_cap, space_as_plus ? TRUE : FALSE);
    g_last_error = (rc < 0) ? rc : URI_OK;
    return rc;
}

WASM_EXPORT INT uri_percent_decode(const BYTE *src, DWORD len,
                                   BYTE *out, DWORD out_cap,
                                   DWORD plus_is_space) {
    INT rc;
    if ((src == NULL && len > 0u) || out == NULL) {
        g_last_error = URI_ERR_PARAM;
        return URI_ERR_PARAM;
    }
    rc = uri_percent_decode_internal(src, len, out, out_cap, plus_is_space ? TRUE : FALSE);
    g_last_error = (rc < 0) ? rc : URI_OK;
    return rc;
}

/* ---- Exported query-string key/value iterator ---- */

WASM_EXPORT INT uri_query_iter_init(const BYTE *query, DWORD query_len) {
    DWORD start = 0u;
    if (query == NULL && query_len > 0u) {
        g_last_error = URI_ERR_PARAM;
        return URI_ERR_PARAM;
    }
    if (query_len > URI_MAX_LEN) {
        g_last_error = URI_ERR_BUF_SMALL;
        return URI_ERR_BUF_SMALL;
    }
    if (query_len > 0u && query[0] == (BYTE)'?') {
        start = 1u;
    }
    if (query_len > start) {
        uri_copy(g_query_src_buf, query + start, query_len - start);
    }
    g_qiter.src = g_query_src_buf;
    g_qiter.len = query_len - start;
    g_qiter.pos = 0u;
    g_qiter.key_off = 0u;
    g_qiter.key_len = 0u;
    g_qiter.val_off = 0u;
    g_qiter.val_len = 0u;
    g_qiter.has_eq = 0u;
    g_last_error = URI_OK;
    return URI_OK;
}

WASM_EXPORT DWORD uri_query_iter_next(void) {
    DWORD seg_start;
    DWORD seg_end;
    DWORD eq_pos;
    DWORD j;

    while (g_qiter.pos < g_qiter.len) {
        seg_start = g_qiter.pos;
        seg_end = seg_start;
        while (seg_end < g_qiter.len && g_qiter.src[seg_end] != (BYTE)'&') {
            seg_end++;
        }
        g_qiter.pos = (seg_end < g_qiter.len) ? (seg_end + 1u) : seg_end;

        if (seg_end == seg_start) {
            /* Skip empty segments such as "&&" or trailing "&" */
            continue;
        }

        eq_pos = seg_end;
        for (j = seg_start; j < seg_end; j++) {
            if (g_qiter.src[j] == (BYTE)'=') {
                eq_pos = j;
                break;
            }
        }

        g_qiter.key_off = seg_start;
        g_qiter.key_len = eq_pos - seg_start;
        if (eq_pos < seg_end) {
            g_qiter.has_eq = 1u;
            g_qiter.val_off = eq_pos + 1u;
            g_qiter.val_len = seg_end - (eq_pos + 1u);
        } else {
            g_qiter.has_eq = 0u;
            g_qiter.val_off = seg_end;
            g_qiter.val_len = 0u;
        }
        return 1u;
    }

    return 0u;
}

WASM_EXPORT DWORD uri_query_key_off(void) { return g_qiter.key_off; }
WASM_EXPORT DWORD uri_query_key_len(void) { return g_qiter.key_len; }
WASM_EXPORT DWORD uri_query_val_off(void) { return g_qiter.val_off; }
WASM_EXPORT DWORD uri_query_val_len(void) { return g_qiter.val_len; }
WASM_EXPORT DWORD uri_query_has_eq(void)  { return (DWORD)g_qiter.has_eq; }

WASM_EXPORT INT uri_query_copy_key(BYTE *out, DWORD out_cap, DWORD decode) {
    if (out == NULL) {
        return URI_ERR_PARAM;
    }
    if (decode) {
        return uri_percent_decode_internal(g_qiter.src + g_qiter.key_off,
                                           g_qiter.key_len,
                                           out, out_cap, TRUE);
    }
    if (g_qiter.key_len > out_cap) {
        return URI_ERR_BUF_SMALL;
    }
    if (g_qiter.key_len > 0u) {
        uri_copy(out, g_qiter.src + g_qiter.key_off, g_qiter.key_len);
    }
    return (INT)g_qiter.key_len;
}

WASM_EXPORT INT uri_query_copy_val(BYTE *out, DWORD out_cap, DWORD decode) {
    if (out == NULL) {
        return URI_ERR_PARAM;
    }
    if (decode) {
        return uri_percent_decode_internal(g_qiter.src + g_qiter.val_off,
                                           g_qiter.val_len,
                                           out, out_cap, TRUE);
    }
    if (g_qiter.val_len > out_cap) {
        return URI_ERR_BUF_SMALL;
    }
    if (g_qiter.val_len > 0u) {
        uri_copy(out, g_qiter.src + g_qiter.val_off, g_qiter.val_len);
    }
    return (INT)g_qiter.val_len;
}

WASM_EXPORT INT uri_query_get(const BYTE *query, DWORD query_len,
                              const BYTE *key, DWORD key_len,
                              BYTE *out, DWORD out_cap,
                              DWORD decode) {
    INT rc;
    if ((query == NULL && query_len > 0u) || (key == NULL && key_len > 0u) || out == NULL) {
        return URI_ERR_PARAM;
    }
    rc = uri_query_iter_init(query, query_len);
    if (rc != URI_OK) {
        return rc;
    }
    while (uri_query_iter_next()) {
        INT klen;
        if (decode) {
            klen = uri_query_copy_key(g_query_key_tmp, URI_MAX_LEN, 1u);
            if (klen < 0) {
                return klen;
            }
            if (uri_eq_exact(g_query_key_tmp, (DWORD)klen, key, key_len)) {
                return uri_query_copy_val(out, out_cap, 1u);
            }
        } else {
            if (uri_eq_exact(g_qiter.src + g_qiter.key_off, g_qiter.key_len,
                             key, key_len)) {
                return uri_query_copy_val(out, out_cap, 0u);
            }
        }
    }
    return URI_ERR_NOT_FOUND;
}
