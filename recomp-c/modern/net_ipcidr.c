/*
 * Modern IPv4/IPv6 CIDR address, subnet mask, classification, and
 * longest-prefix-match (LPM) routing table core ported to standalone C for
 * wasm32-freestanding (backing iphlpapi.dll / ws2_32.dll / fwpuclnt.dll).
 *
 * Verified references and specifications:
 *   - IETF RFC 791  (Internet Protocol, IPv4 addressing)
 *   - IETF RFC 1122 (0.0.0.0/8 "this network")
 *   - IETF RFC 1918 (Private IPv4: 10/8, 172.16/12, 192.168/16)
 *   - IETF RFC 2544 (Benchmarking: 198.18.0.0/15)
 *   - IETF RFC 3021 (Using 31-bit prefixes on IPv4 point-to-point links)
 *   - IETF RFC 3849 (IPv6 documentation prefix: 2001:db8::/32)
 *   - IETF RFC 3927 (IPv4 link-local: 169.254.0.0/16)
 *   - IETF RFC 4193 (IPv6 Unique Local Addresses: fc00::/7)
 *   - IETF RFC 4291 (IPv6 addressing architecture & IPv4-mapped ::ffff:0:0/96)
 *   - IETF RFC 4632 (Classless Inter-domain Routing, CIDR)
 *   - IETF RFC 5737 (IPv4 documentation: 192.0.2/24, 198.51.100/24, 203.0.113/24)
 *   - IETF RFC 5771 (IPv4 multicast: 224.0.0.0/4)
 *   - IETF RFC 5952 (Canonical IPv6 text representation)
 *   - IETF RFC 6598 (Shared Address Space / CGNAT: 100.64.0.0/10)
 *   - IETF RFC 6890 (Special-purpose IP address registries)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (uint8_t / uint32_t / int32_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version & static sizing ---- */

#define NET_ABI_VERSION         0x00010000u
#define NET_SCRATCH_SIZE        4096u
#define NET_MAX_ROUTES_V4       256u
#define NET_MAX_ROUTES_V6       128u
#define NET_ANY_IF_INDEX        0xFFFFFFFFu

/* ---- Address families ---- */

#define NET_AF_INET             4u
#define NET_AF_INET6            6u

/* ---- Status / error codes ---- */

#define NET_OK                   0
#define NET_ERR_INVALID         -1
#define NET_ERR_BUFFER_SMALL    -2
#define NET_ERR_BAD_SYNTAX      -3
#define NET_ERR_BAD_PREFIX      -4
#define NET_ERR_NON_CONTIG_MASK -5
#define NET_ERR_NOT_FOUND       -6
#define NET_ERR_TABLE_FULL      -7
#define NET_ERR_BAD_FAMILY      -8

/* ---- Classification / scope bitmask flags ---- */

#define NET_FLAG_UNSPECIFIED    (1u << 0)
#define NET_FLAG_LOOPBACK       (1u << 1)
#define NET_FLAG_PRIVATE        (1u << 2)
#define NET_FLAG_CGNAT          (1u << 3)
#define NET_FLAG_LINK_LOCAL     (1u << 4)
#define NET_FLAG_MULTICAST      (1u << 5)
#define NET_FLAG_ULA            (1u << 6)
#define NET_FLAG_DOC            (1u << 7)
#define NET_FLAG_BROADCAST      (1u << 8)
#define NET_FLAG_RESERVED       (1u << 9)
#define NET_FLAG_BENCHMARK      (1u << 10)
#define NET_FLAG_IPV4_MAPPED    (1u << 11)
#define NET_FLAG_GLOBAL         (1u << 12)
#define NET_FLAG_THIS_NET       (1u << 13)

/* ---- Static route table entry types ---- */

typedef struct {
    uint8_t  prefix[4];
    uint8_t  next_hop[4];
    uint8_t  prefix_len;
    uint8_t  active;
    uint16_t pad;
    uint32_t if_index;
    uint32_t metric;
} NetRouteV4;

typedef struct {
    uint8_t  prefix[16];
    uint8_t  next_hop[16];
    uint8_t  prefix_len;
    uint8_t  active;
    uint16_t pad;
    uint32_t if_index;
    uint32_t metric;
} NetRouteV6;

/* ---- Static module state (BSS, no stack pressure) ---- */

static uint8_t    g_scratch[NET_SCRATCH_SIZE];
static NetRouteV4 g_routes_v4[NET_MAX_ROUTES_V4];
static NetRouteV6 g_routes_v6[NET_MAX_ROUTES_V6];

/* ---- Freestanding byte/char helpers (no libc imports) ---- */

INTERNAL void net_zero(uint8_t *dst, uint32_t len) {
    for (uint32_t i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void net_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    for (uint32_t i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL int32_t net_cmp(const uint8_t *a, const uint8_t *b, uint32_t len) {
    for (uint32_t i = 0; i < len; i++) {
        if (a[i] < b[i]) return -1;
        if (a[i] > b[i]) return 1;
    }
    return 0;
}

INTERNAL int32_t net_is_digit(uint8_t c) {
    return (c >= '0' && c <= '9') ? 1 : 0;
}

INTERNAL int32_t net_hex_val(uint8_t c) {
    if (c >= '0' && c <= '9') return (int32_t)(c - '0');
    if (c >= 'a' && c <= 'f') return (int32_t)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int32_t)(c - 'A' + 10);
    return -1;
}

INTERNAL uint8_t net_hex_digit(uint32_t v) {
    static const uint8_t hex_lut[16] = {
        '0', '1', '2', '3', '4', '5', '6', '7',
        '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'
    };
    return hex_lut[v & 0x0Fu];
}

INTERNAL uint32_t net_write_u32_dec(uint32_t val, uint8_t *out) {
    uint8_t tmp[10];
    uint32_t n = 0;
    if (val == 0u) {
        out[0] = '0';
        return 1u;
    }
    while (val > 0u) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    for (uint32_t i = 0; i < n; i++) {
        out[i] = tmp[n - 1u - i];
    }
    return n;
}

INTERNAL uint32_t net_write_u16_hex_min(uint16_t val, uint8_t *out) {
    uint8_t tmp[4];
    uint32_t n = 0;
    if (val == 0u) {
        out[0] = '0';
        return 1u;
    }
    while (val > 0u) {
        tmp[n++] = net_hex_digit((uint32_t)(val & 0x0Fu));
        val = (uint16_t)(val >> 4);
    }
    for (uint32_t i = 0; i < n; i++) {
        out[i] = tmp[n - 1u - i];
    }
    return n;
}

INTERNAL uint32_t net_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

INTERNAL void net_write_be32(uint32_t v, uint8_t *p) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8)  & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

INTERNAL uint16_t net_read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL uint32_t net_mask_v4_u32(uint32_t prefix_len) {
    if (prefix_len == 0u) return 0u;
    if (prefix_len >= 32u) return 0xFFFFFFFFu;
    return 0xFFFFFFFFu << (32u - prefix_len);
}

INTERNAL int32_t net_parse_prefix_num(const uint8_t *str, uint32_t len, uint32_t max_val, uint32_t *out_val) {
    if (str == NULL || len == 0u || len > 3u || out_val == NULL) {
        return NET_ERR_BAD_PREFIX;
    }
    if (len > 1u && str[0] == '0') {
        return NET_ERR_BAD_PREFIX;
    }
    uint32_t val = 0u;
    for (uint32_t i = 0; i < len; i++) {
        if (!net_is_digit(str[i])) {
            return NET_ERR_BAD_PREFIX;
        }
        val = val * 10u + (uint32_t)(str[i] - '0');
    }
    if (val > max_val) {
        return NET_ERR_BAD_PREFIX;
    }
    *out_val = val;
    return NET_OK;
}

INTERNAL int32_t net_parse_ipv4_internal(const uint8_t *str, uint32_t len, uint8_t *out4) {
    if (str == NULL || len < 7u || len > 15u || out4 == NULL) {
        return NET_ERR_BAD_SYNTAX;
    }
    uint32_t pos = 0u;
    for (uint32_t oct = 0u; oct < 4u; oct++) {
        if (pos >= len) {
            return NET_ERR_BAD_SYNTAX;
        }
        uint32_t start = pos;
        uint32_t val = 0u;
        while (pos < len && net_is_digit(str[pos])) {
            if (pos - start >= 3u) {
                return NET_ERR_BAD_SYNTAX;
            }
            val = val * 10u + (uint32_t)(str[pos] - '0');
            pos++;
        }
        uint32_t digits = pos - start;
        if (digits == 0u) {
            return NET_ERR_BAD_SYNTAX;
        }
        /* Reject leading zeros such as "01" or "00" */
        if (digits > 1u && str[start] == '0') {
            return NET_ERR_BAD_SYNTAX;
        }
        if (val > 255u) {
            return NET_ERR_BAD_SYNTAX;
        }
        out4[oct] = (uint8_t)val;
        if (oct < 3u) {
            if (pos >= len || str[pos] != '.') {
                return NET_ERR_BAD_SYNTAX;
            }
            pos++;
        }
    }
    if (pos != len) {
        return NET_ERR_BAD_SYNTAX;
    }
    return NET_OK;
}

INTERNAL int32_t net_is_ipv4_mapped_internal(const uint8_t *addr16) {
    for (uint32_t i = 0u; i < 10u; i++) {
        if (addr16[i] != 0u) return 0;
    }
    return (addr16[10] == 0xFFu && addr16[11] == 0xFFu) ? 1 : 0;
}

INTERNAL void net_mask_bytes(uint8_t *dst, const uint8_t *src, uint32_t nbytes, uint32_t prefix_len) {
    uint32_t full_bytes = prefix_len / 8u;
    uint32_t rem_bits = prefix_len % 8u;
    for (uint32_t i = 0u; i < nbytes; i++) {
        if (i < full_bytes) {
            dst[i] = src[i];
        } else if (i == full_bytes && rem_bits > 0u) {
            uint8_t mask = (uint8_t)(0xFFu << (8u - rem_bits));
            dst[i] = (uint8_t)(src[i] & mask);
        } else {
            dst[i] = 0u;
        }
    }
}

INTERNAL int32_t net_prefix_match_bytes(const uint8_t *prefix, const uint8_t *addr, uint32_t prefix_len) {
    uint32_t full_bytes = prefix_len / 8u;
    uint32_t rem_bits = prefix_len % 8u;
    for (uint32_t i = 0u; i < full_bytes; i++) {
        if (prefix[i] != addr[i]) return 0;
    }
    if (rem_bits > 0u) {
        uint8_t mask = (uint8_t)(0xFFu << (8u - rem_bits));
        if ((prefix[full_bytes] & mask) != (addr[full_bytes] & mask)) {
            return 0;
        }
    }
    return 1;
}

/* ---- Module & scratch exports ---- */

WASM_EXPORT uint32_t NetIpCidr_GetAbiVersion(void) {
    return NET_ABI_VERSION;
}

WASM_EXPORT uint8_t *NetIpCidr_GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t NetIpCidr_GetScratchSize(void) {
    return NET_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t NetIpCidr_GetMaxRoutesV4(void) {
    return NET_MAX_ROUTES_V4;
}

WASM_EXPORT uint32_t NetIpCidr_GetMaxRoutesV6(void) {
    return NET_MAX_ROUTES_V6;
}

/* ---- IPv4 parse & format ---- */

WASM_EXPORT int32_t NetIpCidr_ParseIPv4(const uint8_t *str, uint32_t len, uint8_t *out4) {
    if (str == NULL || out4 == NULL) return NET_ERR_INVALID;
    return net_parse_ipv4_internal(str, len, out4);
}

WASM_EXPORT int32_t NetIpCidr_ParseIPv4HostU32(const uint8_t *str, uint32_t len, uint32_t *out_host) {
    uint8_t b[4];
    if (str == NULL || out_host == NULL) return NET_ERR_INVALID;
    int32_t rc = net_parse_ipv4_internal(str, len, b);
    if (rc != NET_OK) return rc;
    *out_host = net_read_be32(b);
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_FormatIPv4(const uint8_t *addr4, uint8_t *out, uint32_t out_cap) {
    if (addr4 == NULL || out == NULL) return NET_ERR_INVALID;
    uint8_t tmp[16];
    uint32_t pos = 0u;
    for (uint32_t i = 0u; i < 4u; i++) {
        pos += net_write_u32_dec((uint32_t)addr4[i], tmp + pos);
        if (i < 3u) {
            tmp[pos++] = '.';
        }
    }
    if (pos + 1u > out_cap) return NET_ERR_BUFFER_SMALL;
    net_copy(out, tmp, pos);
    out[pos] = 0u;
    return (int32_t)pos;
}

/* ---- IPv6 parse & RFC 5952 format ---- */

WASM_EXPORT int32_t NetIpCidr_ParseIPv6(const uint8_t *str, uint32_t len, uint8_t *out16) {
    if (str == NULL || out16 == NULL) return NET_ERR_INVALID;
    if (len < 2u || len > 45u) return NET_ERR_BAD_SYNTAX;

    uint16_t head[8];
    uint16_t tail[8];
    uint32_t head_count = 0u;
    uint32_t tail_count = 0u;
    uint32_t seen_compress = 0u;
    uint32_t pos = 0u;

    /* Check leading "::" or reject leading single ":" */
    if (str[0] == ':') {
        if (len < 2u || str[1] != ':') {
            return NET_ERR_BAD_SYNTAX;
        }
        seen_compress = 1u;
        pos = 2u;
        if (pos == len) {
            net_zero(out16, 16u);
            return NET_OK;
        }
    }

    while (pos < len) {
        /* Scan one token up to ':' or end, checking if it contains '.' for embedded IPv4 */
        uint32_t start = pos;
        uint32_t has_dot = 0u;
        while (pos < len && str[pos] != ':') {
            if (str[pos] == '.') has_dot = 1u;
            pos++;
        }
        uint32_t tok_len = pos - start;
        if (tok_len == 0u) {
            return NET_ERR_BAD_SYNTAX;
        }

        if (has_dot) {
            /* Embedded IPv4 must be the final token */
            if (pos != len) return NET_ERR_BAD_SYNTAX;
            uint8_t v4[4];
            if (net_parse_ipv4_internal(str + start, tok_len, v4) != NET_OK) {
                return NET_ERR_BAD_SYNTAX;
            }
            uint16_t hi = (uint16_t)(((uint16_t)v4[0] << 8) | (uint16_t)v4[1]);
            uint16_t lo = (uint16_t)(((uint16_t)v4[2] << 8) | (uint16_t)v4[3]);
            if (!seen_compress) {
                if (head_count + 2u > 8u) return NET_ERR_BAD_SYNTAX;
                head[head_count++] = hi;
                head[head_count++] = lo;
            } else {
                if (head_count + tail_count + 2u > 8u) return NET_ERR_BAD_SYNTAX;
                tail[tail_count++] = hi;
                tail[tail_count++] = lo;
            }
            break;
        }

        if (tok_len > 4u) return NET_ERR_BAD_SYNTAX;
        uint32_t val = 0u;
        for (uint32_t i = 0u; i < tok_len; i++) {
            int32_t hv = net_hex_val(str[start + i]);
            if (hv < 0) return NET_ERR_BAD_SYNTAX;
            val = (val << 4) | (uint32_t)hv;
        }

        if (!seen_compress) {
            if (head_count >= 8u) return NET_ERR_BAD_SYNTAX;
            head[head_count++] = (uint16_t)val;
        } else {
            if (head_count + tail_count >= 8u) return NET_ERR_BAD_SYNTAX;
            tail[tail_count++] = (uint16_t)val;
        }

        if (pos == len) break;

        /* Consume ':' */
        pos++;
        if (pos == len) {
            /* Trailing single ':' is invalid */
            return NET_ERR_BAD_SYNTAX;
        }
        if (str[pos] == ':') {
            if (seen_compress) return NET_ERR_BAD_SYNTAX;
            seen_compress = 1u;
            pos++;
            if (pos == len) break;
        }
    }

    if (seen_compress) {
        if (head_count + tail_count >= 8u) {
            return NET_ERR_BAD_SYNTAX;
        }
    } else {
        if (head_count != 8u) {
            return NET_ERR_BAD_SYNTAX;
        }
    }

    uint16_t words[8];
    for (uint32_t i = 0u; i < 8u; i++) words[i] = 0u;
    for (uint32_t i = 0u; i < head_count; i++) {
        words[i] = head[i];
    }
    uint32_t tail_start = 8u - tail_count;
    for (uint32_t i = 0u; i < tail_count; i++) {
        words[tail_start + i] = tail[i];
    }

    for (uint32_t i = 0u; i < 8u; i++) {
        out16[i * 2u]      = (uint8_t)((words[i] >> 8) & 0xFFu);
        out16[i * 2u + 1u] = (uint8_t)(words[i] & 0xFFu);
    }
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_FormatIPv6(const uint8_t *addr16, uint8_t *out, uint32_t out_cap) {
    if (addr16 == NULL || out == NULL) return NET_ERR_INVALID;

    uint8_t tmp[48];
    uint32_t pos = 0u;

    /* RFC 5952 / RFC 4291: format IPv4-mapped ::ffff:0:0/96 as ::ffff:a.b.c.d */
    if (net_is_ipv4_mapped_internal(addr16)) {
        static const uint8_t prefix[7] = { ':', ':', 'f', 'f', 'f', 'f', ':' };
        net_copy(tmp, prefix, 7u);
        pos = 7u;
        for (uint32_t i = 0u; i < 4u; i++) {
            pos += net_write_u32_dec((uint32_t)addr16[12u + i], tmp + pos);
            if (i < 3u) tmp[pos++] = '.';
        }
        if (pos + 1u > out_cap) return NET_ERR_BUFFER_SMALL;
        net_copy(out, tmp, pos);
        out[pos] = 0u;
        return (int32_t)pos;
    }

    uint16_t w[8];
    for (uint32_t i = 0u; i < 8u; i++) {
        w[i] = net_read_be16(addr16 + i * 2u);
    }

    /* RFC 5952 Section 4.2: longest run of >= 2 zero 16-bit fields; first wins on tie */
    int32_t best_start = -1;
    uint32_t best_len = 0u;
    uint32_t cur_start = 0u;
    uint32_t cur_len = 0u;
    for (uint32_t i = 0u; i < 8u; i++) {
        if (w[i] == 0u) {
            if (cur_len == 0u) cur_start = i;
            cur_len++;
            if (cur_len > best_len) {
                best_len = cur_len;
                best_start = (int32_t)cur_start;
            }
        } else {
            cur_len = 0u;
        }
    }
    if (best_len < 2u) {
        best_start = -1;
        best_len = 0u;
    }

    uint32_t i = 0u;
    while (i < 8u) {
        if ((int32_t)i == best_start) {
            tmp[pos++] = ':';
            tmp[pos++] = ':';
            i += best_len;
            continue;
        }
        if (i > 0u && tmp[pos - 1u] != ':') {
            tmp[pos++] = ':';
        }
        pos += net_write_u16_hex_min(w[i], tmp + pos);
        i++;
    }

    if (pos + 1u > out_cap) return NET_ERR_BUFFER_SMALL;
    net_copy(out, tmp, pos);
    out[pos] = 0u;
    return (int32_t)pos;
}

WASM_EXPORT int32_t NetIpCidr_FormatIPv6Full(const uint8_t *addr16, uint8_t *out, uint32_t out_cap) {
    if (addr16 == NULL || out == NULL) return NET_ERR_INVALID;
    if (out_cap < 40u) return NET_ERR_BUFFER_SMALL;

    uint32_t pos = 0u;
    for (uint32_t i = 0u; i < 8u; i++) {
        uint16_t v = net_read_be16(addr16 + i * 2u);
        out[pos++] = net_hex_digit((uint32_t)(v >> 12));
        out[pos++] = net_hex_digit((uint32_t)(v >> 8));
        out[pos++] = net_hex_digit((uint32_t)(v >> 4));
        out[pos++] = net_hex_digit((uint32_t)v);
        if (i < 7u) out[pos++] = ':';
    }
    out[pos] = 0u;
    return (int32_t)pos;
}

WASM_EXPORT int32_t NetIpCidr_IsIPv4Mapped(const uint8_t *addr16) {
    if (addr16 == NULL) return NET_ERR_INVALID;
    return net_is_ipv4_mapped_internal(addr16);
}

WASM_EXPORT int32_t NetIpCidr_ExtractIPv4Mapped(const uint8_t *addr16, uint8_t *out4) {
    if (addr16 == NULL || out4 == NULL) return NET_ERR_INVALID;
    if (!net_is_ipv4_mapped_internal(addr16)) return NET_ERR_INVALID;
    net_copy(out4, addr16 + 12u, 4u);
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_MakeIPv4Mapped(const uint8_t *addr4, uint8_t *out16) {
    if (addr4 == NULL || out16 == NULL) return NET_ERR_INVALID;
    net_zero(out16, 10u);
    out16[10] = 0xFFu;
    out16[11] = 0xFFu;
    net_copy(out16 + 12u, addr4, 4u);
    return NET_OK;
}

/* ---- Generic IP parse / format ---- */

WASM_EXPORT int32_t NetIpCidr_ParseIP(const uint8_t *str, uint32_t len, uint8_t *out16, uint32_t *out_family) {
    if (str == NULL || out16 == NULL || out_family == NULL) return NET_ERR_INVALID;
    uint32_t has_colon = 0u;
    for (uint32_t i = 0u; i < len; i++) {
        if (str[i] == ':') {
            has_colon = 1u;
            break;
        }
    }
    if (has_colon) {
        int32_t rc = NetIpCidr_ParseIPv6(str, len, out16);
        if (rc != NET_OK) return rc;
        *out_family = NET_AF_INET6;
        return NET_OK;
    }
    net_zero(out16, 16u);
    int32_t rc = net_parse_ipv4_internal(str, len, out16);
    if (rc != NET_OK) return rc;
    *out_family = NET_AF_INET;
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_FormatIP(uint32_t family, const uint8_t *addr, uint8_t *out, uint32_t out_cap) {
    if (family == NET_AF_INET) {
        return NetIpCidr_FormatIPv4(addr, out, out_cap);
    }
    if (family == NET_AF_INET6) {
        return NetIpCidr_FormatIPv6(addr, out, out_cap);
    }
    return NET_ERR_BAD_FAMILY;
}

/* ---- CIDR prefix parse / validate / format ---- */

WASM_EXPORT int32_t NetIpCidr_ValidatePrefixLen(uint32_t family, uint32_t prefix_len) {
    if (family == NET_AF_INET) {
        return (prefix_len <= 32u) ? NET_OK : NET_ERR_BAD_PREFIX;
    }
    if (family == NET_AF_INET6) {
        return (prefix_len <= 128u) ? NET_OK : NET_ERR_BAD_PREFIX;
    }
    return NET_ERR_BAD_FAMILY;
}

WASM_EXPORT int32_t NetIpCidr_ParseCIDRv4(const uint8_t *str, uint32_t len, uint8_t *out_addr4, uint32_t *out_prefix_len) {
    if (str == NULL || out_addr4 == NULL || out_prefix_len == NULL) return NET_ERR_INVALID;
    int32_t slash = -1;
    for (uint32_t i = 0u; i < len; i++) {
        if (str[i] == '/') {
            slash = (int32_t)i;
            break;
        }
    }
    if (slash <= 0 || (uint32_t)slash + 1u >= len) return NET_ERR_BAD_SYNTAX;
    int32_t rc = net_parse_ipv4_internal(str, (uint32_t)slash, out_addr4);
    if (rc != NET_OK) return rc;
    uint32_t pfx = 0u;
    rc = net_parse_prefix_num(str + slash + 1, len - (uint32_t)slash - 1u, 32u, &pfx);
    if (rc != NET_OK) return rc;
    *out_prefix_len = pfx;
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_ParseCIDRv6(const uint8_t *str, uint32_t len, uint8_t *out_addr16, uint32_t *out_prefix_len) {
    if (str == NULL || out_addr16 == NULL || out_prefix_len == NULL) return NET_ERR_INVALID;
    int32_t slash = -1;
    for (uint32_t i = 0u; i < len; i++) {
        if (str[i] == '/') {
            slash = (int32_t)i;
            break;
        }
    }
    if (slash <= 0 || (uint32_t)slash + 1u >= len) return NET_ERR_BAD_SYNTAX;
    int32_t rc = NetIpCidr_ParseIPv6(str, (uint32_t)slash, out_addr16);
    if (rc != NET_OK) return rc;
    uint32_t pfx = 0u;
    rc = net_parse_prefix_num(str + slash + 1, len - (uint32_t)slash - 1u, 128u, &pfx);
    if (rc != NET_OK) return rc;
    *out_prefix_len = pfx;
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_FormatCIDRv4(const uint8_t *addr4, uint32_t prefix_len, uint8_t *out, uint32_t out_cap) {
    if (addr4 == NULL || out == NULL) return NET_ERR_INVALID;
    if (prefix_len > 32u) return NET_ERR_BAD_PREFIX;
    uint8_t tmp[24];
    int32_t n = NetIpCidr_FormatIPv4(addr4, tmp, sizeof(tmp));
    if (n < 0) return n;
    uint32_t pos = (uint32_t)n;
    tmp[pos++] = '/';
    pos += net_write_u32_dec(prefix_len, tmp + pos);
    if (pos + 1u > out_cap) return NET_ERR_BUFFER_SMALL;
    net_copy(out, tmp, pos);
    out[pos] = 0u;
    return (int32_t)pos;
}

WASM_EXPORT int32_t NetIpCidr_FormatCIDRv6(const uint8_t *addr16, uint32_t prefix_len, uint8_t *out, uint32_t out_cap) {
    if (addr16 == NULL || out == NULL) return NET_ERR_INVALID;
    if (prefix_len > 128u) return NET_ERR_BAD_PREFIX;
    uint8_t tmp[56];
    int32_t n = NetIpCidr_FormatIPv6(addr16, tmp, sizeof(tmp));
    if (n < 0) return n;
    uint32_t pos = (uint32_t)n;
    tmp[pos++] = '/';
    pos += net_write_u32_dec(prefix_len, tmp + pos);
    if (pos + 1u > out_cap) return NET_ERR_BUFFER_SMALL;
    net_copy(out, tmp, pos);
    out[pos] = 0u;
    return (int32_t)pos;
}

/* ---- Network / broadcast / netmask / wildcard / containment ---- */

WASM_EXPORT int32_t NetIpCidr_PrefixToNetmaskV4(uint32_t prefix_len, uint8_t *out_mask4) {
    if (out_mask4 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 32u) return NET_ERR_BAD_PREFIX;
    net_write_be32(net_mask_v4_u32(prefix_len), out_mask4);
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_PrefixToWildcardV4(uint32_t prefix_len, uint8_t *out_wc4) {
    if (out_wc4 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 32u) return NET_ERR_BAD_PREFIX;
    net_write_be32(~net_mask_v4_u32(prefix_len), out_wc4);
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_NetmaskToPrefixV4(const uint8_t *mask4, uint32_t *out_prefix_len) {
    if (mask4 == NULL || out_prefix_len == NULL) return NET_ERR_INVALID;
    uint32_t m = net_read_be32(mask4);
    uint32_t inv = ~m;
    /* Valid contiguous netmask iff (~m) is of the form (2^k - 1) */
    if ((inv & (inv + 1u)) != 0u) {
        return NET_ERR_NON_CONTIG_MASK;
    }
    uint32_t pfx = 0u;
    while (m != 0u) {
        if ((m & 0x80000000u) == 0u) {
            return NET_ERR_NON_CONTIG_MASK;
        }
        pfx++;
        m <<= 1;
    }
    *out_prefix_len = pfx;
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_NetworkV4(const uint8_t *addr4, uint32_t prefix_len, uint8_t *out_net4) {
    if (addr4 == NULL || out_net4 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 32u) return NET_ERR_BAD_PREFIX;
    uint32_t net = net_read_be32(addr4) & net_mask_v4_u32(prefix_len);
    net_write_be32(net, out_net4);
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_BroadcastV4(const uint8_t *addr4, uint32_t prefix_len, uint8_t *out_bcast4) {
    if (addr4 == NULL || out_bcast4 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 32u) return NET_ERR_BAD_PREFIX;
    uint32_t mask = net_mask_v4_u32(prefix_len);
    uint32_t bcast = (net_read_be32(addr4) & mask) | (~mask);
    net_write_be32(bcast, out_bcast4);
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_ContainsV4(const uint8_t *prefix4, uint32_t prefix_len, const uint8_t *addr4) {
    if (prefix4 == NULL || addr4 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 32u) return NET_ERR_BAD_PREFIX;
    uint32_t mask = net_mask_v4_u32(prefix_len);
    return ((net_read_be32(prefix4) & mask) == (net_read_be32(addr4) & mask)) ? 1 : 0;
}

WASM_EXPORT int32_t NetIpCidr_PrefixOverlapV4(const uint8_t *a4, uint32_t ap, const uint8_t *b4, uint32_t bp) {
    if (a4 == NULL || b4 == NULL) return NET_ERR_INVALID;
    if (ap > 32u || bp > 32u) return NET_ERR_BAD_PREFIX;
    uint32_t min_p = (ap < bp) ? ap : bp;
    uint32_t mask = net_mask_v4_u32(min_p);
    return ((net_read_be32(a4) & mask) == (net_read_be32(b4) & mask)) ? 1 : 0;
}

WASM_EXPORT uint32_t NetIpCidr_HostCountV4(uint32_t prefix_len) {
    if (prefix_len > 32u) return 0u;
    if (prefix_len == 32u) return 1u;
    if (prefix_len == 31u) return 2u; /* RFC 3021 point-to-point */
    if (prefix_len == 0u) return 0xFFFFFFFFu;
    uint32_t total = 1u << (32u - prefix_len);
    return total - 2u;
}

WASM_EXPORT int32_t NetIpCidr_PrefixToNetmaskV6(uint32_t prefix_len, uint8_t *out_mask16) {
    if (out_mask16 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 128u) return NET_ERR_BAD_PREFIX;
    uint32_t full = prefix_len / 8u;
    uint32_t rem = prefix_len % 8u;
    for (uint32_t i = 0u; i < 16u; i++) {
        if (i < full) {
            out_mask16[i] = 0xFFu;
        } else if (i == full && rem > 0u) {
            out_mask16[i] = (uint8_t)(0xFFu << (8u - rem));
        } else {
            out_mask16[i] = 0x00u;
        }
    }
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_PrefixToWildcardV6(uint32_t prefix_len, uint8_t *out_wc16) {
    if (out_wc16 == NULL) return NET_ERR_INVALID;
    int32_t rc = NetIpCidr_PrefixToNetmaskV6(prefix_len, out_wc16);
    if (rc != NET_OK) return rc;
    for (uint32_t i = 0u; i < 16u; i++) {
        out_wc16[i] = (uint8_t)(~out_wc16[i]);
    }
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_NetmaskToPrefixV6(const uint8_t *mask16, uint32_t *out_prefix_len) {
    if (mask16 == NULL || out_prefix_len == NULL) return NET_ERR_INVALID;
    uint32_t pfx = 0u;
    uint32_t seen_zero = 0u;
    for (uint32_t i = 0u; i < 16u; i++) {
        uint8_t b = mask16[i];
        for (int32_t bit = 7; bit >= 0; bit--) {
            uint32_t is_one = (b >> bit) & 1u;
            if (is_one) {
                if (seen_zero) return NET_ERR_NON_CONTIG_MASK;
                pfx++;
            } else {
                seen_zero = 1u;
            }
        }
    }
    *out_prefix_len = pfx;
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_NetworkV6(const uint8_t *addr16, uint32_t prefix_len, uint8_t *out_net16) {
    if (addr16 == NULL || out_net16 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 128u) return NET_ERR_BAD_PREFIX;
    net_mask_bytes(out_net16, addr16, 16u, prefix_len);
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_LastAddrV6(const uint8_t *addr16, uint32_t prefix_len, uint8_t *out_last16) {
    if (addr16 == NULL || out_last16 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 128u) return NET_ERR_BAD_PREFIX;
    uint8_t wc[16];
    net_mask_bytes(out_last16, addr16, 16u, prefix_len);
    NetIpCidr_PrefixToWildcardV6(prefix_len, wc);
    for (uint32_t i = 0u; i < 16u; i++) {
        out_last16[i] = (uint8_t)(out_last16[i] | wc[i]);
    }
    return NET_OK;
}

WASM_EXPORT int32_t NetIpCidr_ContainsV6(const uint8_t *prefix16, uint32_t prefix_len, const uint8_t *addr16) {
    if (prefix16 == NULL || addr16 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 128u) return NET_ERR_BAD_PREFIX;
    return net_prefix_match_bytes(prefix16, addr16, prefix_len);
}

WASM_EXPORT int32_t NetIpCidr_PrefixOverlapV6(const uint8_t *a16, uint32_t ap, const uint8_t *b16, uint32_t bp) {
    if (a16 == NULL || b16 == NULL) return NET_ERR_INVALID;
    if (ap > 128u || bp > 128u) return NET_ERR_BAD_PREFIX;
    uint32_t min_p = (ap < bp) ? ap : bp;
    return net_prefix_match_bytes(a16, b16, min_p);
}

WASM_EXPORT int32_t NetIpCidr_CompareIPv4(const uint8_t *a4, const uint8_t *b4) {
    if (a4 == NULL || b4 == NULL) return NET_ERR_INVALID;
    return net_cmp(a4, b4, 4u);
}

WASM_EXPORT int32_t NetIpCidr_CompareIPv6(const uint8_t *a16, const uint8_t *b16) {
    if (a16 == NULL || b16 == NULL) return NET_ERR_INVALID;
    return net_cmp(a16, b16, 16u);
}

/* ---- Address classification / scope flags ---- */

WASM_EXPORT uint32_t NetIpCidr_ClassifyV4(const uint8_t *addr4) {
    if (addr4 == NULL) return 0u;
    uint32_t a = net_read_be32(addr4);
    uint32_t flags = 0u;

    if (a == 0u) {
        flags |= NET_FLAG_UNSPECIFIED | NET_FLAG_THIS_NET;
    } else if ((a & 0xFF000000u) == 0x00000000u) {
        /* 0.0.0.0/8 (RFC 1122) */
        flags |= NET_FLAG_THIS_NET | NET_FLAG_RESERVED;
    }

    if (a == 0xFFFFFFFFu) {
        flags |= NET_FLAG_BROADCAST;
    } else if ((a & 0xF0000000u) == 0xF0000000u) {
        /* 240.0.0.0/4 reserved */
        flags |= NET_FLAG_RESERVED;
    }

    /* 127.0.0.0/8 loopback */
    if ((a & 0xFF000000u) == 0x7F000000u) {
        flags |= NET_FLAG_LOOPBACK;
    }

    /* RFC 1918 private: 10/8, 172.16/12, 192.168/16 */
    if ((a & 0xFF000000u) == 0x0A000000u ||
        (a & 0xFFF00000u) == 0xAC100000u ||
        (a & 0xFFFF0000u) == 0xC0A80000u) {
        flags |= NET_FLAG_PRIVATE;
    }

    /* RFC 6598 CGNAT: 100.64.0.0/10 */
    if ((a & 0xFFC00000u) == 0x64400000u) {
        flags |= NET_FLAG_CGNAT;
    }

    /* RFC 3927 link-local: 169.254.0.0/16 */
    if ((a & 0xFFFF0000u) == 0xA9FE0000u) {
        flags |= NET_FLAG_LINK_LOCAL;
    }

    /* RFC 5771 multicast: 224.0.0.0/4 */
    if ((a & 0xF0000000u) == 0xE0000000u) {
        flags |= NET_FLAG_MULTICAST;
    }

    /* RFC 5737 documentation TEST-NET-1, TEST-NET-2, TEST-NET-3 */
    if ((a & 0xFFFFFF00u) == 0xC0000200u || /* 192.0.2.0/24 */
        (a & 0xFFFFFF00u) == 0xC6336400u || /* 198.51.100.0/24 */
        (a & 0xFFFFFF00u) == 0xCB007100u) { /* 203.0.113.0/24 */
        flags |= NET_FLAG_DOC;
    }

    /* RFC 2544 benchmarking: 198.18.0.0/15 */
    if ((a & 0xFFFE0000u) == 0xC6120000u) {
        flags |= NET_FLAG_BENCHMARK;
    }

    if (flags == 0u) {
        flags |= NET_FLAG_GLOBAL;
    }
    return flags;
}

WASM_EXPORT uint32_t NetIpCidr_ClassifyV6(const uint8_t *addr16) {
    if (addr16 == NULL) return 0u;
    uint32_t flags = 0u;

    uint32_t all_zero = 1u;
    for (uint32_t i = 0u; i < 16u; i++) {
        if (addr16[i] != 0u) {
            all_zero = 0u;
            break;
        }
    }
    if (all_zero) {
        return NET_FLAG_UNSPECIFIED;
    }

    uint32_t is_loopback = 1u;
    for (uint32_t i = 0u; i < 15u; i++) {
        if (addr16[i] != 0u) {
            is_loopback = 0u;
            break;
        }
    }
    if (is_loopback && addr16[15] == 1u) {
        return NET_FLAG_LOOPBACK;
    }

    /* IPv4-mapped ::ffff:0:0/96 */
    if (net_is_ipv4_mapped_internal(addr16)) {
        flags |= NET_FLAG_IPV4_MAPPED;
        uint32_t v4flags = NetIpCidr_ClassifyV4(addr16 + 12u);
        /* Propagate non-global IPv4 classification flags */
        flags |= (v4flags & ~NET_FLAG_GLOBAL);
        if (v4flags & NET_FLAG_GLOBAL) {
            flags |= NET_FLAG_GLOBAL;
        }
        return flags;
    }

    /* Link-local unicast fe80::/10 */
    if (addr16[0] == 0xFEu && (addr16[1] & 0xC0u) == 0x80u) {
        flags |= NET_FLAG_LINK_LOCAL;
    }

    /* Multicast ff00::/8 */
    if (addr16[0] == 0xFFu) {
        flags |= NET_FLAG_MULTICAST;
    }

    /* Unique Local Address fc00::/7 (RFC 4193) */
    if ((addr16[0] & 0xFEu) == 0xFCu) {
        flags |= NET_FLAG_ULA | NET_FLAG_PRIVATE;
    }

    /* Documentation 2001:db8::/32 (RFC 3849) */
    if (addr16[0] == 0x20u && addr16[1] == 0x01u &&
        addr16[2] == 0x0Du && addr16[3] == 0xB8u) {
        flags |= NET_FLAG_DOC;
    }

    if (flags == 0u) {
        flags |= NET_FLAG_GLOBAL;
    }
    return flags;
}

WASM_EXPORT uint32_t NetIpCidr_ClassfulV4(const uint8_t *addr4) {
    if (addr4 == NULL) return 0u;
    uint8_t first = addr4[0];
    if ((first & 0x80u) == 0x00u) return 'A';
    if ((first & 0xC0u) == 0x80u) return 'B';
    if ((first & 0xE0u) == 0xC0u) return 'C';
    if ((first & 0xF0u) == 0xE0u) return 'D';
    return 'E';
}

/* ---- Static IPv4 LPM route table ---- */

WASM_EXPORT void NetIpCidr_RouteV4Clear(void) {
    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V4; i++) {
        g_routes_v4[i].active = 0u;
    }
}

WASM_EXPORT uint32_t NetIpCidr_RouteV4Count(void) {
    uint32_t count = 0u;
    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V4; i++) {
        if (g_routes_v4[i].active) count++;
    }
    return count;
}

WASM_EXPORT int32_t NetIpCidr_RouteV4Add(
    const uint8_t *prefix4,
    uint32_t prefix_len,
    const uint8_t *next_hop4,
    uint32_t if_index,
    uint32_t metric
) {
    if (prefix4 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 32u) return NET_ERR_BAD_PREFIX;

    uint8_t canon[4];
    net_mask_bytes(canon, prefix4, 4u, prefix_len);
    uint8_t nh[4] = { 0u, 0u, 0u, 0u };
    if (next_hop4 != NULL) {
        net_copy(nh, next_hop4, 4u);
    }

    int32_t free_slot = -1;
    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V4; i++) {
        NetRouteV4 *r = &g_routes_v4[i];
        if (!r->active) {
            if (free_slot < 0) free_slot = (int32_t)i;
            continue;
        }
        if (r->prefix_len == (uint8_t)prefix_len &&
            r->if_index == if_index &&
            net_cmp(r->prefix, canon, 4u) == 0 &&
            net_cmp(r->next_hop, nh, 4u) == 0) {
            r->metric = metric;
            return (int32_t)i;
        }
    }

    if (free_slot < 0) return NET_ERR_TABLE_FULL;
    NetRouteV4 *dst = &g_routes_v4[free_slot];
    net_copy(dst->prefix, canon, 4u);
    net_copy(dst->next_hop, nh, 4u);
    dst->prefix_len = (uint8_t)prefix_len;
    dst->if_index = if_index;
    dst->metric = metric;
    dst->pad = 0u;
    dst->active = 1u;
    return free_slot;
}

WASM_EXPORT int32_t NetIpCidr_RouteV4Delete(const uint8_t *prefix4, uint32_t prefix_len, uint32_t if_index) {
    if (prefix4 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 32u) return NET_ERR_BAD_PREFIX;

    uint8_t canon[4];
    net_mask_bytes(canon, prefix4, 4u, prefix_len);
    int32_t deleted = 0;

    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V4; i++) {
        NetRouteV4 *r = &g_routes_v4[i];
        if (!r->active) continue;
        if (r->prefix_len == (uint8_t)prefix_len &&
            (if_index == NET_ANY_IF_INDEX || r->if_index == if_index) &&
            net_cmp(r->prefix, canon, 4u) == 0) {
            r->active = 0u;
            deleted++;
        }
    }
    return (deleted > 0) ? deleted : NET_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t NetIpCidr_RouteV4Lookup(
    const uint8_t *dst4,
    uint8_t *out_next_hop4,
    uint32_t *out_if_index,
    uint32_t *out_prefix_len,
    uint32_t *out_metric
) {
    if (dst4 == NULL) return NET_ERR_INVALID;
    uint32_t dst_u32 = net_read_be32(dst4);
    int32_t best_idx = -1;
    uint32_t best_len = 0u;
    uint32_t best_metric = 0xFFFFFFFFu;

    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V4; i++) {
        const NetRouteV4 *r = &g_routes_v4[i];
        if (!r->active) continue;
        uint32_t mask = net_mask_v4_u32((uint32_t)r->prefix_len);
        if ((net_read_be32(r->prefix) & mask) != (dst_u32 & mask)) {
            continue;
        }
        uint32_t plen = (uint32_t)r->prefix_len;
        if (best_idx < 0 || plen > best_len || (plen == best_len && r->metric < best_metric)) {
            best_idx = (int32_t)i;
            best_len = plen;
            best_metric = r->metric;
        }
    }

    if (best_idx < 0) return NET_ERR_NOT_FOUND;
    const NetRouteV4 *best = &g_routes_v4[best_idx];
    if (out_next_hop4 != NULL) net_copy(out_next_hop4, best->next_hop, 4u);
    if (out_if_index != NULL) *out_if_index = best->if_index;
    if (out_prefix_len != NULL) *out_prefix_len = (uint32_t)best->prefix_len;
    if (out_metric != NULL) *out_metric = best->metric;
    return best_idx;
}

WASM_EXPORT int32_t NetIpCidr_RouteV4Get(
    uint32_t index,
    uint8_t *out_prefix4,
    uint32_t *out_prefix_len,
    uint8_t *out_next_hop4,
    uint32_t *out_if_index,
    uint32_t *out_metric
) {
    if (index >= NET_MAX_ROUTES_V4) return NET_ERR_INVALID;
    const NetRouteV4 *r = &g_routes_v4[index];
    if (!r->active) return NET_ERR_NOT_FOUND;
    if (out_prefix4 != NULL) net_copy(out_prefix4, r->prefix, 4u);
    if (out_prefix_len != NULL) *out_prefix_len = (uint32_t)r->prefix_len;
    if (out_next_hop4 != NULL) net_copy(out_next_hop4, r->next_hop, 4u);
    if (out_if_index != NULL) *out_if_index = r->if_index;
    if (out_metric != NULL) *out_metric = r->metric;
    return NET_OK;
}

/* ---- Static IPv6 LPM route table ---- */

WASM_EXPORT void NetIpCidr_RouteV6Clear(void) {
    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V6; i++) {
        g_routes_v6[i].active = 0u;
    }
}

WASM_EXPORT uint32_t NetIpCidr_RouteV6Count(void) {
    uint32_t count = 0u;
    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V6; i++) {
        if (g_routes_v6[i].active) count++;
    }
    return count;
}

WASM_EXPORT int32_t NetIpCidr_RouteV6Add(
    const uint8_t *prefix16,
    uint32_t prefix_len,
    const uint8_t *next_hop16,
    uint32_t if_index,
    uint32_t metric
) {
    if (prefix16 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 128u) return NET_ERR_BAD_PREFIX;

    uint8_t canon[16];
    net_mask_bytes(canon, prefix16, 16u, prefix_len);
    uint8_t nh[16];
    net_zero(nh, 16u);
    if (next_hop16 != NULL) {
        net_copy(nh, next_hop16, 16u);
    }

    int32_t free_slot = -1;
    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V6; i++) {
        NetRouteV6 *r = &g_routes_v6[i];
        if (!r->active) {
            if (free_slot < 0) free_slot = (int32_t)i;
            continue;
        }
        if (r->prefix_len == (uint8_t)prefix_len &&
            r->if_index == if_index &&
            net_cmp(r->prefix, canon, 16u) == 0 &&
            net_cmp(r->next_hop, nh, 16u) == 0) {
            r->metric = metric;
            return (int32_t)i;
        }
    }

    if (free_slot < 0) return NET_ERR_TABLE_FULL;
    NetRouteV6 *dst = &g_routes_v6[free_slot];
    net_copy(dst->prefix, canon, 16u);
    net_copy(dst->next_hop, nh, 16u);
    dst->prefix_len = (uint8_t)prefix_len;
    dst->if_index = if_index;
    dst->metric = metric;
    dst->pad = 0u;
    dst->active = 1u;
    return free_slot;
}

WASM_EXPORT int32_t NetIpCidr_RouteV6Delete(const uint8_t *prefix16, uint32_t prefix_len, uint32_t if_index) {
    if (prefix16 == NULL) return NET_ERR_INVALID;
    if (prefix_len > 128u) return NET_ERR_BAD_PREFIX;

    uint8_t canon[16];
    net_mask_bytes(canon, prefix16, 16u, prefix_len);
    int32_t deleted = 0;

    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V6; i++) {
        NetRouteV6 *r = &g_routes_v6[i];
        if (!r->active) continue;
        if (r->prefix_len == (uint8_t)prefix_len &&
            (if_index == NET_ANY_IF_INDEX || r->if_index == if_index) &&
            net_cmp(r->prefix, canon, 16u) == 0) {
            r->active = 0u;
            deleted++;
        }
    }
    return (deleted > 0) ? deleted : NET_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t NetIpCidr_RouteV6Lookup(
    const uint8_t *dst16,
    uint8_t *out_next_hop16,
    uint32_t *out_if_index,
    uint32_t *out_prefix_len,
    uint32_t *out_metric
) {
    if (dst16 == NULL) return NET_ERR_INVALID;
    int32_t best_idx = -1;
    uint32_t best_len = 0u;
    uint32_t best_metric = 0xFFFFFFFFu;

    for (uint32_t i = 0u; i < NET_MAX_ROUTES_V6; i++) {
        const NetRouteV6 *r = &g_routes_v6[i];
        if (!r->active) continue;
        if (!net_prefix_match_bytes(r->prefix, dst16, (uint32_t)r->prefix_len)) {
            continue;
        }
        uint32_t plen = (uint32_t)r->prefix_len;
        if (best_idx < 0 || plen > best_len || (plen == best_len && r->metric < best_metric)) {
            best_idx = (int32_t)i;
            best_len = plen;
            best_metric = r->metric;
        }
    }

    if (best_idx < 0) return NET_ERR_NOT_FOUND;
    const NetRouteV6 *best = &g_routes_v6[best_idx];
    if (out_next_hop16 != NULL) net_copy(out_next_hop16, best->next_hop, 16u);
    if (out_if_index != NULL) *out_if_index = best->if_index;
    if (out_prefix_len != NULL) *out_prefix_len = (uint32_t)best->prefix_len;
    if (out_metric != NULL) *out_metric = best->metric;
    return best_idx;
}

WASM_EXPORT int32_t NetIpCidr_RouteV6Get(
    uint32_t index,
    uint8_t *out_prefix16,
    uint32_t *out_prefix_len,
    uint8_t *out_next_hop16,
    uint32_t *out_if_index,
    uint32_t *out_metric
) {
    if (index >= NET_MAX_ROUTES_V6) return NET_ERR_INVALID;
    const NetRouteV6 *r = &g_routes_v6[index];
    if (!r->active) return NET_ERR_NOT_FOUND;
    if (out_prefix16 != NULL) net_copy(out_prefix16, r->prefix, 16u);
    if (out_prefix_len != NULL) *out_prefix_len = (uint32_t)r->prefix_len;
    if (out_next_hop16 != NULL) net_copy(out_next_hop16, r->next_hop, 16u);
    if (out_if_index != NULL) *out_if_index = r->if_index;
    if (out_metric != NULL) *out_metric = r->metric;
    return NET_OK;
}
