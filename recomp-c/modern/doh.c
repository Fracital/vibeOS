/*
 * Modern DoH / EDNS0 helper core ported to standalone C for wasm32-freestanding.
 *
 * Verified references and specifications:
 *   - IETF RFC 4648 Section 5  (Base 64 Encoding with URL and Filename Safe Alphabet, unpadded)
 *   - IETF RFC 8484            (DNS Queries over HTTPS (DoH): GET ?dns= URI, application/dns-message)
 *   - IETF RFC 1035            (Domain Names: 12-byte header, labels, compression pointers, question)
 *   - IETF RFC 6891            (Extension Mechanisms for DNS (EDNS(0)): OPT pseudo-RR, ext-RCODE, TLVs)
 *   - IETF RFC 4035 / RFC 3225 (DO / AD / CD flags in DNS header and EDNS0 TTL)
 *   - IETF RFC 7830            (EDNS(0) Padding Option, code 12)
 *   - IETF RFC 8914            (Extended DNS Errors Option, code 15)
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings, static pools.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 * Plain ASCII only. No fake stubs or placeholders.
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

/* ---- Status / error codes ---- */

#define DOH_OK                  0
#define DOH_ERR_INVALID        -1
#define DOH_ERR_BUFFER_SMALL   -2
#define DOH_ERR_BAD_BASE64     -3
#define DOH_ERR_BAD_URI        -4
#define DOH_ERR_BAD_NAME       -5
#define DOH_ERR_BAD_HEADER     -6
#define DOH_ERR_BAD_OPT        -7
#define DOH_ERR_MULTIPLE_OPT   -8
#define DOH_ERR_BAD_VERSION    -9
#define DOH_ERR_TRUNCATED      -10
#define DOH_ERR_NOT_FOUND      -11
#define DOH_ERR_LOOP           -12
#define DOH_ERR_BAD_OPTION     -13
#define DOH_ERR_ID_MISMATCH    -14
#define DOH_ERR_NOT_RESPONSE   -15
#define DOH_ERR_OPCODE         -16
#define DOH_ERR_RCODE          -17

/* ---- RFC 1035 / RFC 4035 / RFC 6891 constants ---- */

#define DNS_HEADER_LEN          12u
#define DNS_MAX_LABEL_LEN       63u
#define DNS_MAX_NAME_LEN        255u
#define DNS_MAX_POINTER_JUMPS   16u
#define DNS_MIN_MSG_LEN         12u
#define DNS_MAX_UDP_PAYLOAD     65535u
#define DNS_STD_UDP_PAYLOAD     512u
#define DNS_EDNS_SAFE_PAYLOAD   1232u
#define DNS_EDNS_DEF_PAYLOAD    4096u

/* Header flag bits (big-endian 16-bit flags field) */
#define DNS_FLAG_QR             0x8000u
#define DNS_FLAG_OPCODE_MASK    0x7800u
#define DNS_FLAG_OPCODE_SHIFT   11u
#define DNS_FLAG_AA             0x0400u
#define DNS_FLAG_TC             0x0200u
#define DNS_FLAG_RD             0x0100u
#define DNS_FLAG_RA             0x0080u
#define DNS_FLAG_Z              0x0040u
#define DNS_FLAG_AD             0x0020u
#define DNS_FLAG_CD             0x0010u
#define DNS_FLAG_RCODE_MASK     0x000Fu

/* Common DNS RR types */
#define DNS_TYPE_A              1u
#define DNS_TYPE_NS             2u
#define DNS_TYPE_CNAME          5u
#define DNS_TYPE_SOA            6u
#define DNS_TYPE_PTR            12u
#define DNS_TYPE_MX             15u
#define DNS_TYPE_TXT            16u
#define DNS_TYPE_AAAA           28u
#define DNS_TYPE_SRV            33u
#define DNS_TYPE_OPT            41u
#define DNS_TYPE_DS             43u
#define DNS_TYPE_RRSIG          46u
#define DNS_TYPE_DNSKEY         48u
#define DNS_TYPE_SVCB           64u
#define DNS_TYPE_HTTPS          65u
#define DNS_TYPE_ANY            255u

/* Common DNS classes */
#define DNS_CLASS_IN            1u
#define DNS_CLASS_CH            3u
#define DNS_CLASS_HS            4u
#define DNS_CLASS_ANY           255u

/* DNS RCODEs (low 4 bits in header + upper 8 bits in EDNS0 OPT TTL) */
#define DNS_RCODE_NOERROR       0u
#define DNS_RCODE_FORMERR       1u
#define DNS_RCODE_SERVFAIL      2u
#define DNS_RCODE_NXDOMAIN      3u
#define DNS_RCODE_NOTIMP        4u
#define DNS_RCODE_REFUSED       5u
#define DNS_RCODE_BADVERS       16u

/* EDNS0 OPT TTL fields */
#define EDNS_OPT_FIXED_LEN      11u /* root(1) + type(2) + class(2) + ttl(4) + rdlen(2) */
#define EDNS_VERSION_0          0u
#define EDNS_FLAG_DO            0x8000u

/* Common EDNS0 option codes */
#define EDNS_OPT_NSID           3u
#define EDNS_OPT_ECS            8u
#define EDNS_OPT_COOKIE         10u
#define EDNS_OPT_TCP_KEEPALIVE  11u
#define EDNS_OPT_PADDING        12u
#define EDNS_OPT_EDE            15u

/* Static scratch pools for zero-allocation wasm calls */
#define DOH_SCRATCH_CAP         4096u

static BYTE g_dns_buf[DOH_SCRATCH_CAP];
static BYTE g_uri_buf[DOH_SCRATCH_CAP];
static BYTE g_tmp_buf[DOH_SCRATCH_CAP];

/* ---- Freestanding helpers ---- */

INTERNAL void doh_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void doh_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL DWORD doh_strnlen(const char *s, DWORD max_len) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (n < max_len && s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           (DWORD)p[3];
}

INTERNAL void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* ---- Static pool accessors for JS ---- */

WASM_EXPORT BYTE *doh_get_dns_buf(void) {
    return g_dns_buf;
}

WASM_EXPORT BYTE *doh_get_uri_buf(void) {
    return g_uri_buf;
}

WASM_EXPORT BYTE *doh_get_tmp_buf(void) {
    return g_tmp_buf;
}

WASM_EXPORT DWORD doh_get_buf_cap(void) {
    return DOH_SCRATCH_CAP;
}

WASM_EXPORT void doh_reset_buffers(void) {
    doh_zero(g_dns_buf, DOH_SCRATCH_CAP);
    doh_zero(g_uri_buf, DOH_SCRATCH_CAP);
    doh_zero(g_tmp_buf, DOH_SCRATCH_CAP);
}

/* ---- RFC 4648 Section 5: unpadded base64url ---- */

static const char B64URL_ALPHA[65] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

INTERNAL LONG b64url_val(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (LONG)(c - (BYTE)'A');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (LONG)(c - (BYTE)'a' + 26u);
    }
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (LONG)(c - (BYTE)'0' + 52u);
    }
    if (c == (BYTE)'-') {
        return 62;
    }
    if (c == (BYTE)'_') {
        return 63;
    }
    return -1;
}

WASM_EXPORT DWORD doh_base64url_encoded_len(DWORD raw_len) {
    DWORD full = raw_len / 3u;
    DWORD rem  = raw_len % 3u;
    DWORD out  = full * 4u;
    if (rem == 1u) {
        out += 2u;
    } else if (rem == 2u) {
        out += 3u;
    }
    return out;
}

WASM_EXPORT LONG doh_base64url_encode(
    const BYTE *src,
    DWORD src_len,
    BYTE *dst,
    DWORD dst_cap
) {
    DWORD need;
    DWORD i = 0u;
    DWORD o = 0u;

    if (!dst || (!src && src_len > 0u)) {
        return DOH_ERR_INVALID;
    }
    /* Guard overflow on src_len */
    if (src_len > 0x3FFFFFFFu) {
        return DOH_ERR_BUFFER_SMALL;
    }
    need = doh_base64url_encoded_len(src_len);
    if (dst_cap < need) {
        return DOH_ERR_BUFFER_SMALL;
    }

    while (i + 3u <= src_len) {
        DWORD v = ((DWORD)src[i] << 16) | ((DWORD)src[i + 1u] << 8) | (DWORD)src[i + 2u];
        dst[o++] = (BYTE)B64URL_ALPHA[(v >> 18) & 0x3Fu];
        dst[o++] = (BYTE)B64URL_ALPHA[(v >> 12) & 0x3Fu];
        dst[o++] = (BYTE)B64URL_ALPHA[(v >> 6)  & 0x3Fu];
        dst[o++] = (BYTE)B64URL_ALPHA[v & 0x3Fu];
        i += 3u;
    }

    if (i < src_len) {
        DWORD rem = src_len - i;
        if (rem == 1u) {
            DWORD v = (DWORD)src[i] << 16;
            dst[o++] = (BYTE)B64URL_ALPHA[(v >> 18) & 0x3Fu];
            dst[o++] = (BYTE)B64URL_ALPHA[(v >> 12) & 0x3Fu];
        } else {
            DWORD v = ((DWORD)src[i] << 16) | ((DWORD)src[i + 1u] << 8);
            dst[o++] = (BYTE)B64URL_ALPHA[(v >> 18) & 0x3Fu];
            dst[o++] = (BYTE)B64URL_ALPHA[(v >> 12) & 0x3Fu];
            dst[o++] = (BYTE)B64URL_ALPHA[(v >> 6)  & 0x3Fu];
        }
    }

    return (LONG)o;
}

WASM_EXPORT LONG doh_base64url_decode(
    const BYTE *src,
    DWORD src_len,
    BYTE *dst,
    DWORD dst_cap
) {
    DWORD rem;
    DWORD out_len;
    DWORD i = 0u;
    DWORD o = 0u;

    if (!dst || (!src && src_len > 0u)) {
        return DOH_ERR_INVALID;
    }
    if (src_len == 0u) {
        return 0;
    }

    rem = src_len % 4u;
    /* RFC 4648 unpadded base64url never has remainder 1 */
    if (rem == 1u) {
        return DOH_ERR_BAD_BASE64;
    }

    out_len = (src_len / 4u) * 3u;
    if (rem == 2u) {
        out_len += 1u;
    } else if (rem == 3u) {
        out_len += 2u;
    }
    if (dst_cap < out_len) {
        return DOH_ERR_BUFFER_SMALL;
    }

    while (i + 4u <= src_len) {
        LONG a = b64url_val(src[i]);
        LONG b = b64url_val(src[i + 1u]);
        LONG c = b64url_val(src[i + 2u]);
        LONG d = b64url_val(src[i + 3u]);
        DWORD v;
        if (a < 0 || b < 0 || c < 0 || d < 0) {
            return DOH_ERR_BAD_BASE64;
        }
        v = ((DWORD)a << 18) | ((DWORD)b << 12) | ((DWORD)c << 6) | (DWORD)d;
        dst[o++] = (BYTE)((v >> 16) & 0xFFu);
        dst[o++] = (BYTE)((v >> 8)  & 0xFFu);
        dst[o++] = (BYTE)(v & 0xFFu);
        i += 4u;
    }

    if (rem == 2u) {
        LONG a = b64url_val(src[i]);
        LONG b = b64url_val(src[i + 1u]);
        if (a < 0 || b < 0) {
            return DOH_ERR_BAD_BASE64;
        }
        /* Non-canonical trailing bits must be zero */
        if (((DWORD)b & 0x0Fu) != 0u) {
            return DOH_ERR_BAD_BASE64;
        }
        dst[o++] = (BYTE)(((DWORD)a << 2) | ((DWORD)b >> 4));
    } else if (rem == 3u) {
        LONG a = b64url_val(src[i]);
        LONG b = b64url_val(src[i + 1u]);
        LONG c = b64url_val(src[i + 2u]);
        DWORD v;
        if (a < 0 || b < 0 || c < 0) {
            return DOH_ERR_BAD_BASE64;
        }
        /* Non-canonical trailing bits must be zero */
        if (((DWORD)c & 0x03u) != 0u) {
            return DOH_ERR_BAD_BASE64;
        }
        v = ((DWORD)a << 12) | ((DWORD)b << 6) | (DWORD)c;
        dst[o++] = (BYTE)((v >> 10) & 0xFFu);
        dst[o++] = (BYTE)((v >> 2)  & 0xFFu);
    }

    return (LONG)o;
}

/* ---- RFC 8484: DoH GET ?dns= URI builder / parser ---- */

WASM_EXPORT const char *doh_content_type(void) {
    return "application/dns-message";
}

WASM_EXPORT LONG doh_build_get_uri(
    const BYTE *base_uri,
    DWORD base_len,
    const BYTE *dns_msg,
    DWORD dns_len,
    BYTE *out_uri,
    DWORD out_cap
) {
    DWORD enc_len;
    DWORD i;
    DWORD has_query = 0u;
    DWORD needs_sep = 0u;
    DWORD pos = 0u;
    LONG written;

    if (!base_uri || !dns_msg || !out_uri || dns_len < DNS_MIN_MSG_LEN) {
        return DOH_ERR_INVALID;
    }

    for (i = 0u; i < base_len; i++) {
        if (base_uri[i] == (BYTE)'?') {
            has_query = 1u;
            break;
        }
    }
    if (has_query && base_len > 0u) {
        BYTE last = base_uri[base_len - 1u];
        if (last != (BYTE)'?' && last != (BYTE)'&') {
            needs_sep = 1u;
        }
    }

    enc_len = doh_base64url_encoded_len(dns_len);
    /* base + ('?' or '&' if needed) + "dns=" (4) + encoded + '\0' */
    if (base_len > out_cap || enc_len > out_cap) {
        return DOH_ERR_BUFFER_SMALL;
    }
    if (base_len + 1u + 4u + enc_len + 1u > out_cap) {
        return DOH_ERR_BUFFER_SMALL;
    }

    doh_copy(out_uri, base_uri, base_len);
    pos = base_len;
    if (!has_query) {
        out_uri[pos++] = (BYTE)'?';
    } else if (needs_sep) {
        out_uri[pos++] = (BYTE)'&';
    }
    out_uri[pos++] = (BYTE)'d';
    out_uri[pos++] = (BYTE)'n';
    out_uri[pos++] = (BYTE)'s';
    out_uri[pos++] = (BYTE)'=';

    written = doh_base64url_encode(dns_msg, dns_len, out_uri + pos, out_cap - pos - 1u);
    if (written < 0) {
        return written;
    }
    pos += (DWORD)written;
    out_uri[pos] = 0u;
    return (LONG)pos;
}

WASM_EXPORT LONG doh_parse_get_uri(
    const BYTE *uri,
    DWORD uri_len,
    BYTE *out_dns,
    DWORD out_cap
) {
    DWORD i = 0u;
    DWORD qstart = 0u;
    DWORD found_q = 0u;
    DWORD param_start = 0u;
    DWORD param_len = 0u;
    DWORD found_dns = 0u;
    LONG dec_len;

    if (!uri || !out_dns || uri_len == 0u) {
        return DOH_ERR_INVALID;
    }

    while (i < uri_len) {
        if (uri[i] == (BYTE)'#') {
            uri_len = i;
            break;
        }
        if (uri[i] == (BYTE)'?' && !found_q) {
            qstart = i + 1u;
            found_q = 1u;
        }
        i++;
    }

    if (!found_q) {
        return DOH_ERR_BAD_URI;
    }

    i = qstart;
    while (i < uri_len) {
        DWORD seg_start = i;
        DWORD seg_end = i;
        while (seg_end < uri_len && uri[seg_end] != (BYTE)'&') {
            seg_end++;
        }
        if (seg_end - seg_start >= 4u &&
            uri[seg_start]      == (BYTE)'d' &&
            uri[seg_start + 1u] == (BYTE)'n' &&
            uri[seg_start + 2u] == (BYTE)'s' &&
            uri[seg_start + 3u] == (BYTE)'=') {
            if (found_dns) {
                /* Reject duplicate dns= parameter */
                return DOH_ERR_BAD_URI;
            }
            param_start = seg_start + 4u;
            param_len   = seg_end - param_start;
            found_dns   = 1u;
        }
        i = seg_end + 1u;
    }

    if (!found_dns || param_len == 0u) {
        return DOH_ERR_BAD_URI;
    }

    dec_len = doh_base64url_decode(uri + param_start, param_len, out_dns, out_cap);
    if (dec_len < 0) {
        return dec_len;
    }
    if ((DWORD)dec_len < DNS_MIN_MSG_LEN) {
        return DOH_ERR_BAD_HEADER;
    }
    return dec_len;
}

/* ---- RFC 1035: DNS wire header helpers ---- */

WASM_EXPORT LONG dns_header_write(
    BYTE *buf,
    DWORD cap,
    WORD id,
    WORD flags,
    WORD qdcount,
    WORD ancount,
    WORD nscount,
    WORD arcount
) {
    if (!buf || cap < DNS_HEADER_LEN) {
        return DOH_ERR_BUFFER_SMALL;
    }
    write_be16(buf + 0u,  id);
    write_be16(buf + 2u,  flags);
    write_be16(buf + 4u,  qdcount);
    write_be16(buf + 6u,  ancount);
    write_be16(buf + 8u,  nscount);
    write_be16(buf + 10u, arcount);
    return (LONG)DNS_HEADER_LEN;
}

WASM_EXPORT WORD dns_header_get_id(const BYTE *buf, DWORD len) {
    if (!buf || len < DNS_HEADER_LEN) {
        return 0u;
    }
    return read_be16(buf + 0u);
}

WASM_EXPORT WORD dns_header_get_flags(const BYTE *buf, DWORD len) {
    if (!buf || len < DNS_HEADER_LEN) {
        return 0u;
    }
    return read_be16(buf + 2u);
}

WASM_EXPORT WORD dns_header_get_qdcount(const BYTE *buf, DWORD len) {
    if (!buf || len < DNS_HEADER_LEN) {
        return 0u;
    }
    return read_be16(buf + 4u);
}

WASM_EXPORT WORD dns_header_get_ancount(const BYTE *buf, DWORD len) {
    if (!buf || len < DNS_HEADER_LEN) {
        return 0u;
    }
    return read_be16(buf + 6u);
}

WASM_EXPORT WORD dns_header_get_nscount(const BYTE *buf, DWORD len) {
    if (!buf || len < DNS_HEADER_LEN) {
        return 0u;
    }
    return read_be16(buf + 8u);
}

WASM_EXPORT WORD dns_header_get_arcount(const BYTE *buf, DWORD len) {
    if (!buf || len < DNS_HEADER_LEN) {
        return 0u;
    }
    return read_be16(buf + 10u);
}

WASM_EXPORT BYTE dns_header_get_qr(const BYTE *buf, DWORD len) {
    return (BYTE)((dns_header_get_flags(buf, len) & DNS_FLAG_QR) ? 1u : 0u);
}

WASM_EXPORT BYTE dns_header_get_opcode(const BYTE *buf, DWORD len) {
    return (BYTE)((dns_header_get_flags(buf, len) & DNS_FLAG_OPCODE_MASK) >> DNS_FLAG_OPCODE_SHIFT);
}

WASM_EXPORT BYTE dns_header_get_aa(const BYTE *buf, DWORD len) {
    return (BYTE)((dns_header_get_flags(buf, len) & DNS_FLAG_AA) ? 1u : 0u);
}

WASM_EXPORT BYTE dns_header_get_tc(const BYTE *buf, DWORD len) {
    return (BYTE)((dns_header_get_flags(buf, len) & DNS_FLAG_TC) ? 1u : 0u);
}

WASM_EXPORT BYTE dns_header_get_rd(const BYTE *buf, DWORD len) {
    return (BYTE)((dns_header_get_flags(buf, len) & DNS_FLAG_RD) ? 1u : 0u);
}

WASM_EXPORT BYTE dns_header_get_ra(const BYTE *buf, DWORD len) {
    return (BYTE)((dns_header_get_flags(buf, len) & DNS_FLAG_RA) ? 1u : 0u);
}

WASM_EXPORT BYTE dns_header_get_ad(const BYTE *buf, DWORD len) {
    return (BYTE)((dns_header_get_flags(buf, len) & DNS_FLAG_AD) ? 1u : 0u);
}

WASM_EXPORT BYTE dns_header_get_cd(const BYTE *buf, DWORD len) {
    return (BYTE)((dns_header_get_flags(buf, len) & DNS_FLAG_CD) ? 1u : 0u);
}

WASM_EXPORT BYTE dns_header_get_rcode(const BYTE *buf, DWORD len) {
    return (BYTE)(dns_header_get_flags(buf, len) & DNS_FLAG_RCODE_MASK);
}

WASM_EXPORT WORD dns_make_query_flags(BYTE rd, BYTE cd, BYTE ad) {
    WORD flags = 0u;
    if (rd) {
        flags |= DNS_FLAG_RD;
    }
    if (cd) {
        flags |= DNS_FLAG_CD;
    }
    if (ad) {
        flags |= DNS_FLAG_AD;
    }
    return flags;
}

/* ---- RFC 1035: Domain name wire encode / decode / skip ---- */

WASM_EXPORT LONG dns_encode_name(
    const BYTE *name,
    DWORD name_len,
    BYTE *dst,
    DWORD dst_cap
) {
    DWORD i = 0u;
    DWORD o = 0u;

    if (!dst || (!name && name_len > 0u)) {
        return DOH_ERR_INVALID;
    }

    /* Empty string or "." represents root label 0x00 */
    if (name_len == 0u || (name_len == 1u && name[0] == (BYTE)'.')) {
        if (dst_cap < 1u) {
            return DOH_ERR_BUFFER_SMALL;
        }
        dst[0] = 0u;
        return 1;
    }

    /* Strip single trailing dot if present */
    if (name[name_len - 1u] == (BYTE)'.') {
        name_len--;
    }
    if (name_len == 0u) {
        return DOH_ERR_BAD_NAME;
    }

    while (i < name_len) {
        DWORD label_start = i;
        DWORD label_len;
        while (i < name_len && name[i] != (BYTE)'.') {
            BYTE ch = name[i];
            if (ch == 0u || ch <= 0x20u || ch >= 0x7Fu) {
                return DOH_ERR_BAD_NAME;
            }
            i++;
        }
        label_len = i - label_start;
        if (label_len == 0u || label_len > DNS_MAX_LABEL_LEN) {
            return DOH_ERR_BAD_NAME;
        }
        if (o + 1u + label_len + 1u > dst_cap || o + 1u + label_len + 1u > DNS_MAX_NAME_LEN) {
            return DOH_ERR_BUFFER_SMALL;
        }
        dst[o++] = (BYTE)label_len;
        doh_copy(dst + o, name + label_start, label_len);
        o += label_len;
        if (i < name_len && name[i] == (BYTE)'.') {
            i++;
            if (i == name_len) {
                /* trailing empty label already stripped above */
                return DOH_ERR_BAD_NAME;
            }
        }
    }

    if (o + 1u > dst_cap || o + 1u > DNS_MAX_NAME_LEN) {
        return DOH_ERR_BUFFER_SMALL;
    }
    dst[o++] = 0u;
    return (LONG)o;
}

WASM_EXPORT LONG dns_skip_name(const BYTE *msg, DWORD msg_len, DWORD offset) {
    DWORD pos = offset;
    DWORD jumps = 0u;

    if (!msg || offset >= msg_len) {
        return DOH_ERR_BAD_NAME;
    }

    while (pos < msg_len) {
        BYTE b = msg[pos];
        if (b == 0u) {
            return (LONG)(pos + 1u);
        }
        if ((b & 0xC0u) == 0xC0u) {
            if (pos + 1u >= msg_len) {
                return DOH_ERR_TRUNCATED;
            }
            return (LONG)(pos + 2u);
        }
        if ((b & 0xC0u) != 0u) {
            return DOH_ERR_BAD_NAME;
        }
        if (b > DNS_MAX_LABEL_LEN || pos + 1u + (DWORD)b > msg_len) {
            return DOH_ERR_TRUNCATED;
        }
        pos += 1u + (DWORD)b;
        jumps++;
        if (jumps > 128u) {
            return DOH_ERR_LOOP;
        }
    }

    return DOH_ERR_TRUNCATED;
}

WASM_EXPORT LONG dns_decode_name(
    const BYTE *msg,
    DWORD msg_len,
    DWORD offset,
    BYTE *out_name,
    DWORD out_cap,
    DWORD *out_next_offset
) {
    DWORD pos = offset;
    DWORD out_pos = 0u;
    DWORD jumps = 0u;
    DWORD followed = 0u;
    DWORD next_off = 0u;
    DWORD total_wire = 0u;

    if (!msg || !out_name || offset >= msg_len || out_cap == 0u) {
        return DOH_ERR_INVALID;
    }

    while (1) {
        BYTE b;
        if (pos >= msg_len) {
            return DOH_ERR_TRUNCATED;
        }
        b = msg[pos];
        if (b == 0u) {
            if (!followed) {
                next_off = pos + 1u;
            }
            break;
        }
        if ((b & 0xC0u) == 0xC0u) {
            DWORD ptr;
            if (pos + 1u >= msg_len) {
                return DOH_ERR_TRUNCATED;
            }
            ptr = (((DWORD)b & 0x3Fu) << 8) | (DWORD)msg[pos + 1u];
            if (ptr >= msg_len || ptr == pos) {
                return DOH_ERR_LOOP;
            }
            if (!followed) {
                next_off = pos + 2u;
                followed = 1u;
            }
            jumps++;
            if (jumps > DNS_MAX_POINTER_JUMPS) {
                return DOH_ERR_LOOP;
            }
            pos = ptr;
            continue;
        }
        if ((b & 0xC0u) != 0u) {
            return DOH_ERR_BAD_NAME;
        }
        if (b > DNS_MAX_LABEL_LEN || pos + 1u + (DWORD)b > msg_len) {
            return DOH_ERR_TRUNCATED;
        }
        total_wire += 1u + (DWORD)b;
        if (total_wire >= DNS_MAX_NAME_LEN) {
            return DOH_ERR_BAD_NAME;
        }
        if (out_pos > 0u) {
            if (out_pos + 1u >= out_cap) {
                return DOH_ERR_BUFFER_SMALL;
            }
            out_name[out_pos++] = (BYTE)'.';
        }
        if (out_pos + (DWORD)b >= out_cap) {
            return DOH_ERR_BUFFER_SMALL;
        }
        doh_copy(out_name + out_pos, msg + pos + 1u, (DWORD)b);
        out_pos += (DWORD)b;
        pos += 1u + (DWORD)b;
    }

    if (out_pos == 0u) {
        if (out_cap < 2u) {
            return DOH_ERR_BUFFER_SMALL;
        }
        out_name[0] = (BYTE)'.';
        out_pos = 1u;
    }
    out_name[out_pos] = 0u;
    if (out_next_offset) {
        *out_next_offset = next_off;
    }
    return (LONG)out_pos;
}

/* ---- RFC 6891: EDNS0 OPT pseudo-RR pack / parse / validate ---- */

WASM_EXPORT DWORD edns_pack_ttl(BYTE ext_rcode, BYTE version, BYTE do_flag) {
    WORD z_flags = do_flag ? EDNS_FLAG_DO : 0u;
    return ((DWORD)ext_rcode << 24) |
           ((DWORD)version   << 16) |
           (DWORD)z_flags;
}

WASM_EXPORT BYTE edns_ttl_ext_rcode(DWORD ttl) {
    return (BYTE)((ttl >> 24) & 0xFFu);
}

WASM_EXPORT BYTE edns_ttl_version(DWORD ttl) {
    return (BYTE)((ttl >> 16) & 0xFFu);
}

WASM_EXPORT BYTE edns_ttl_do(DWORD ttl) {
    return (BYTE)((ttl & EDNS_FLAG_DO) ? 1u : 0u);
}

WASM_EXPORT WORD edns_combine_rcode(BYTE header_rcode, BYTE ext_rcode) {
    return (WORD)(((WORD)ext_rcode << 4) | ((WORD)header_rcode & 0x0Fu));
}

WASM_EXPORT LONG edns_write_option_tlv(
    BYTE *buf,
    DWORD cap,
    WORD code,
    const BYTE *data,
    WORD data_len
) {
    DWORD need = 4u + (DWORD)data_len;
    if (!buf || (data_len > 0u && !data)) {
        return DOH_ERR_INVALID;
    }
    if (cap < need) {
        return DOH_ERR_BUFFER_SMALL;
    }
    write_be16(buf + 0u, code);
    write_be16(buf + 2u, data_len);
    if (data_len > 0u) {
        doh_copy(buf + 4u, data, (DWORD)data_len);
    }
    return (LONG)need;
}

WASM_EXPORT LONG edns_append_opt(
    BYTE *msg,
    DWORD msg_len,
    DWORD msg_cap,
    WORD udp_payload,
    BYTE ext_rcode,
    BYTE version,
    BYTE do_flag,
    const BYTE *rdata,
    WORD rdlen
) {
    DWORD pos;
    DWORD need;
    WORD arcount;

    if (!msg || msg_len < DNS_HEADER_LEN || (rdlen > 0u && !rdata)) {
        return DOH_ERR_INVALID;
    }
    need = EDNS_OPT_FIXED_LEN + (DWORD)rdlen;
    if (msg_len + need > msg_cap) {
        return DOH_ERR_BUFFER_SMALL;
    }

    pos = msg_len;
    msg[pos++] = 0u; /* root name */
    write_be16(msg + pos, (WORD)DNS_TYPE_OPT);
    pos += 2u;
    write_be16(msg + pos, udp_payload);
    pos += 2u;
    write_be32(msg + pos, edns_pack_ttl(ext_rcode, version, do_flag));
    pos += 4u;
    write_be16(msg + pos, rdlen);
    pos += 2u;
    if (rdlen > 0u) {
        doh_copy(msg + pos, rdata, (DWORD)rdlen);
        pos += (DWORD)rdlen;
    }

    arcount = read_be16(msg + 10u);
    write_be16(msg + 10u, (WORD)(arcount + 1u));
    return (LONG)pos;
}

WASM_EXPORT LONG edns_append_opt_padding(
    BYTE *msg,
    DWORD msg_len,
    DWORD msg_cap,
    WORD udp_payload,
    BYTE do_flag,
    WORD block_size
) {
    DWORD base_len;
    DWORD rem;
    DWORD pad_data_len;
    BYTE tlv_hdr[4];
    DWORD pos;
    WORD arcount;

    if (!msg || msg_len < DNS_HEADER_LEN || block_size == 0u) {
        return DOH_ERR_INVALID;
    }
    /* RFC 7830 / RFC 8467 recommended padding block size (e.g. 128 for queries, 468 for responses) */
    base_len = msg_len + EDNS_OPT_FIXED_LEN + 4u;
    rem = base_len % (DWORD)block_size;
    pad_data_len = (rem == 0u) ? 0u : ((DWORD)block_size - rem);
    if (pad_data_len > 0xFFFFu || msg_len + EDNS_OPT_FIXED_LEN + 4u + pad_data_len > msg_cap) {
        return DOH_ERR_BUFFER_SMALL;
    }

    write_be16(tlv_hdr + 0u, (WORD)EDNS_OPT_PADDING);
    write_be16(tlv_hdr + 2u, (WORD)pad_data_len);

    pos = msg_len;
    msg[pos++] = 0u;
    write_be16(msg + pos, (WORD)DNS_TYPE_OPT);
    pos += 2u;
    write_be16(msg + pos, udp_payload);
    pos += 2u;
    write_be32(msg + pos, edns_pack_ttl(0u, EDNS_VERSION_0, do_flag));
    pos += 4u;
    write_be16(msg + pos, (WORD)(4u + pad_data_len));
    pos += 2u;
    doh_copy(msg + pos, tlv_hdr, 4u);
    pos += 4u;
    if (pad_data_len > 0u) {
        doh_zero(msg + pos, pad_data_len);
        pos += pad_data_len;
    }

    arcount = read_be16(msg + 10u);
    write_be16(msg + 10u, (WORD)(arcount + 1u));
    return (LONG)pos;
}

/* ---- DNS query builder (RFC 1035 + RFC 8484 + RFC 6891) ---- */

WASM_EXPORT LONG dns_build_query(
    BYTE *msg,
    DWORD msg_cap,
    WORD id,
    const BYTE *qname,
    DWORD qname_len,
    WORD qtype,
    WORD qclass,
    BYTE rd,
    BYTE enable_edns,
    WORD udp_payload,
    BYTE do_flag
) {
    LONG name_wire_len;
    DWORD pos;
    WORD flags;

    if (!msg || !qname || msg_cap < DNS_HEADER_LEN) {
        return DOH_ERR_INVALID;
    }

    flags = dns_make_query_flags(rd, 0u, 0u);
    if (dns_header_write(msg, msg_cap, id, flags, 1u, 0u, 0u, 0u) < 0) {
        return DOH_ERR_BUFFER_SMALL;
    }
    pos = DNS_HEADER_LEN;

    name_wire_len = dns_encode_name(qname, qname_len, msg + pos, msg_cap - pos);
    if (name_wire_len < 0) {
        return name_wire_len;
    }
    pos += (DWORD)name_wire_len;

    if (pos + 4u > msg_cap) {
        return DOH_ERR_BUFFER_SMALL;
    }
    write_be16(msg + pos, qtype);
    pos += 2u;
    write_be16(msg + pos, qclass);
    pos += 2u;

    if (enable_edns) {
        WORD payload = udp_payload ? udp_payload : (WORD)DNS_EDNS_SAFE_PAYLOAD;
        return edns_append_opt(msg, pos, msg_cap, payload, 0u, EDNS_VERSION_0, do_flag, NULL, 0u);
    }

    return (LONG)pos;
}

/* ---- Internal section walker for OPT parsing ---- */

typedef struct {
    DWORD found;
    DWORD count;
    DWORD opt_offset;
    WORD  udp_payload;
    BYTE  ext_rcode;
    BYTE  version;
    BYTE  do_flag;
    WORD  z_flags;
    DWORD rdata_offset;
    WORD  rdlen;
} edns_opt_info_t;

static edns_opt_info_t g_last_opt;

INTERNAL LONG skip_questions(const BYTE *msg, DWORD msg_len, DWORD start, WORD qdcount) {
    DWORD pos = start;
    WORD i;
    for (i = 0u; i < qdcount; i++) {
        LONG next = dns_skip_name(msg, msg_len, pos);
        if (next < 0) {
            return next;
        }
        pos = (DWORD)next;
        if (pos + 4u > msg_len) {
            return DOH_ERR_TRUNCATED;
        }
        pos += 4u;
    }
    return (LONG)pos;
}

INTERNAL LONG skip_rrs(const BYTE *msg, DWORD msg_len, DWORD start, WORD count) {
    DWORD pos = start;
    WORD i;
    for (i = 0u; i < count; i++) {
        LONG next = dns_skip_name(msg, msg_len, pos);
        WORD rdlen;
        if (next < 0) {
            return next;
        }
        pos = (DWORD)next;
        if (pos + 10u > msg_len) {
            return DOH_ERR_TRUNCATED;
        }
        rdlen = read_be16(msg + pos + 8u);
        pos += 10u;
        if (pos + (DWORD)rdlen > msg_len) {
            return DOH_ERR_TRUNCATED;
        }
        pos += (DWORD)rdlen;
    }
    return (LONG)pos;
}

/* ---- EDNS0 OPT parse & validate ---- */

WASM_EXPORT LONG edns_parse_opt(const BYTE *msg, DWORD msg_len) {
    WORD qd, an, ns, ar, i;
    LONG sec;
    DWORD pos;

    doh_zero((BYTE *)&g_last_opt, (DWORD)sizeof(g_last_opt));

    if (!msg || msg_len < DNS_HEADER_LEN) {
        return DOH_ERR_BAD_HEADER;
    }

    qd = read_be16(msg + 4u);
    an = read_be16(msg + 6u);
    ns = read_be16(msg + 8u);
    ar = read_be16(msg + 10u);

    sec = skip_questions(msg, msg_len, DNS_HEADER_LEN, qd);
    if (sec < 0) {
        return sec;
    }
    sec = skip_rrs(msg, msg_len, (DWORD)sec, an);
    if (sec < 0) {
        return sec;
    }
    sec = skip_rrs(msg, msg_len, (DWORD)sec, ns);
    if (sec < 0) {
        return sec;
    }
    pos = (DWORD)sec;

    for (i = 0u; i < ar; i++) {
        DWORD rr_start = pos;
        LONG name_end = dns_skip_name(msg, msg_len, pos);
        WORD rr_type, rr_class, rdlen;
        DWORD ttl;
        if (name_end < 0) {
            return name_end;
        }
        pos = (DWORD)name_end;
        if (pos + 10u > msg_len) {
            return DOH_ERR_TRUNCATED;
        }
        rr_type  = read_be16(msg + pos + 0u);
        rr_class = read_be16(msg + pos + 2u);
        ttl      = read_be32(msg + pos + 4u);
        rdlen    = read_be16(msg + pos + 8u);
        pos += 10u;
        if (pos + (DWORD)rdlen > msg_len) {
            return DOH_ERR_TRUNCATED;
        }

        if (rr_type == (WORD)DNS_TYPE_OPT) {
            /* RFC 6891 Section 6.1.2: NAME MUST be 0 (root domain) */
            if (msg[rr_start] != 0u || (DWORD)name_end != rr_start + 1u) {
                return DOH_ERR_BAD_OPT;
            }
            g_last_opt.count++;
            if (g_last_opt.count > 1u) {
                return DOH_ERR_MULTIPLE_OPT;
            }
            g_last_opt.found        = 1u;
            g_last_opt.opt_offset   = rr_start;
            g_last_opt.udp_payload  = rr_class;
            g_last_opt.ext_rcode    = edns_ttl_ext_rcode(ttl);
            g_last_opt.version      = edns_ttl_version(ttl);
            g_last_opt.do_flag      = edns_ttl_do(ttl);
            g_last_opt.z_flags      = (WORD)(ttl & 0x7FFFu);
            g_last_opt.rdata_offset = pos;
            g_last_opt.rdlen        = rdlen;
        }
        pos += (DWORD)rdlen;
    }

    if (!g_last_opt.found) {
        return DOH_ERR_NOT_FOUND;
    }
    if (g_last_opt.version != EDNS_VERSION_0) {
        return DOH_ERR_BAD_VERSION;
    }
    return DOH_OK;
}

WASM_EXPORT BYTE edns_opt_found(void) {
    return (BYTE)(g_last_opt.found ? 1u : 0u);
}

WASM_EXPORT WORD edns_opt_udp_payload(void) {
    return g_last_opt.udp_payload;
}

WASM_EXPORT BYTE edns_opt_ext_rcode(void) {
    return g_last_opt.ext_rcode;
}

WASM_EXPORT BYTE edns_opt_version(void) {
    return g_last_opt.version;
}

WASM_EXPORT BYTE edns_opt_do(void) {
    return g_last_opt.do_flag;
}

WASM_EXPORT WORD edns_opt_z(void) {
    return g_last_opt.z_flags;
}

WASM_EXPORT DWORD edns_opt_rdata_offset(void) {
    return g_last_opt.rdata_offset;
}

WASM_EXPORT WORD edns_opt_rdlen(void) {
    return g_last_opt.rdlen;
}

/* Validate all option TLVs inside OPT RDATA */
WASM_EXPORT LONG edns_validate_options(const BYTE *rdata, WORD rdlen) {
    DWORD pos = 0u;
    DWORD count = 0u;

    if (rdlen > 0u && !rdata) {
        return DOH_ERR_INVALID;
    }

    while (pos < (DWORD)rdlen) {
        WORD opt_len;
        if (pos + 4u > (DWORD)rdlen) {
            return DOH_ERR_BAD_OPTION;
        }
        opt_len = read_be16(rdata + pos + 2u);
        pos += 4u;
        if (pos + (DWORD)opt_len > (DWORD)rdlen) {
            return DOH_ERR_BAD_OPTION;
        }
        pos += (DWORD)opt_len;
        count++;
    }
    return (LONG)count;
}

/* Find first option TLV matching opt_code; returns value offset inside rdata or DOH_ERR_NOT_FOUND */
WASM_EXPORT LONG edns_find_option(
    const BYTE *rdata,
    WORD rdlen,
    WORD opt_code,
    WORD *out_len
) {
    DWORD pos = 0u;
    if (rdlen > 0u && !rdata) {
        return DOH_ERR_INVALID;
    }
    while (pos < (DWORD)rdlen) {
        WORD code, opt_len;
        if (pos + 4u > (DWORD)rdlen) {
            return DOH_ERR_BAD_OPTION;
        }
        code    = read_be16(rdata + pos + 0u);
        opt_len = read_be16(rdata + pos + 2u);
        pos += 4u;
        if (pos + (DWORD)opt_len > (DWORD)rdlen) {
            return DOH_ERR_BAD_OPTION;
        }
        if (code == opt_code) {
            if (out_len) {
                *out_len = opt_len;
            }
            return (LONG)pos;
        }
        pos += (DWORD)opt_len;
    }
    return DOH_ERR_NOT_FOUND;
}

/* ---- DNS response validation ---- */

WASM_EXPORT LONG dns_validate_response(
    const BYTE *msg,
    DWORD msg_len,
    WORD expected_id,
    BYTE check_id,
    BYTE require_noerror
) {
    WORD id, flags, qd, an, ns, ar;
    BYTE qr, opcode, rcode;
    LONG sec;
    LONG opt_rc;
    WORD ext_rc;

    if (!msg || msg_len < DNS_HEADER_LEN) {
        return DOH_ERR_BAD_HEADER;
    }

    id    = read_be16(msg + 0u);
    flags = read_be16(msg + 2u);
    qd    = read_be16(msg + 4u);
    an    = read_be16(msg + 6u);
    ns    = read_be16(msg + 8u);
    ar    = read_be16(msg + 10u);

    qr     = (BYTE)((flags & DNS_FLAG_QR) ? 1u : 0u);
    opcode = (BYTE)((flags & DNS_FLAG_OPCODE_MASK) >> DNS_FLAG_OPCODE_SHIFT);
    rcode  = (BYTE)(flags & DNS_FLAG_RCODE_MASK);

    if (!qr) {
        return DOH_ERR_NOT_RESPONSE;
    }
    if (check_id && id != expected_id) {
        return DOH_ERR_ID_MISMATCH;
    }
    if (opcode != 0u) {
        return DOH_ERR_OPCODE;
    }

    /* Walk all sections to catch truncation/malformed lengths */
    sec = skip_questions(msg, msg_len, DNS_HEADER_LEN, qd);
    if (sec < 0) {
        return sec;
    }
    sec = skip_rrs(msg, msg_len, (DWORD)sec, an);
    if (sec < 0) {
        return sec;
    }
    sec = skip_rrs(msg, msg_len, (DWORD)sec, ns);
    if (sec < 0) {
        return sec;
    }
    sec = skip_rrs(msg, msg_len, (DWORD)sec, ar);
    if (sec < 0) {
        return sec;
    }

    /* Check EDNS0 OPT if present */
    opt_rc = edns_parse_opt(msg, msg_len);
    if (opt_rc == DOH_OK) {
        LONG tlv_rc = edns_validate_options(msg + g_last_opt.rdata_offset, g_last_opt.rdlen);
        if (tlv_rc < 0) {
            return tlv_rc;
        }
        ext_rc = edns_combine_rcode(rcode, g_last_opt.ext_rcode);
    } else if (opt_rc == DOH_ERR_NOT_FOUND) {
        ext_rc = (WORD)rcode;
    } else {
        return opt_rc;
    }

    if (flags & DNS_FLAG_TC) {
        return DOH_ERR_TRUNCATED;
    }
    if (require_noerror && ext_rc != DNS_RCODE_NOERROR) {
        return DOH_ERR_RCODE;
    }
    return (LONG)ext_rc;
}

/* ---- Convenience end-to-end helper using static pools ---- */

WASM_EXPORT LONG doh_build_query_uri(
    const BYTE *base_uri,
    DWORD base_len,
    const BYTE *qname,
    DWORD qname_len,
    WORD qtype,
    WORD qclass,
    BYTE rd,
    BYTE enable_edns,
    WORD udp_payload,
    BYTE do_flag
) {
    /* RFC 8484 Section 4.1 recommends ID=0 for HTTP caching */
    LONG dns_len = dns_build_query(
        g_dns_buf,
        DOH_SCRATCH_CAP,
        0u,
        qname,
        qname_len,
        qtype,
        qclass,
        rd,
        enable_edns,
        udp_payload,
        do_flag
    );
    if (dns_len < 0) {
        return dns_len;
    }
    return doh_build_get_uri(
        base_uri,
        base_len,
        g_dns_buf,
        (DWORD)dns_len,
        g_uri_buf,
        DOH_SCRATCH_CAP
    );
}
