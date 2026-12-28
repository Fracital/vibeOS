/*
 * Standalone freestanding wasm32 Internet Checksum core.
 *
 * Implements:
 *   - RFC 1071 16-bit one's complement checksum (even & odd lengths,
 *     one-shot and incremental streaming with odd-byte carry tracking)
 *   - RFC 1624 incremental checksum update (16-bit, 32-bit, and arbitrary
 *     buffer field edits, plus IPv4 TTL decrement and NAT address helpers)
 *   - IPv4 header checksum compute / verify / write
 *   - IPv4 TCP / UDP pseudo-header checksum compute / verify / write
 *     (including full-packet wrappers and RFC 768 UDP zero->0xFFFF rule)
 *   - IPv6 TCP / UDP / ICMPv6 pseudo-header checksum compute / verify / write
 *     (RFC 8200 Section 8.1; UDP wire checksum 0x0000 rejected on IPv6)
 *   - ICMPv4 checksum compute / verify / write
 *
 * Backing Windows DLLs / components:
 *   - ws2_32.dll, iphlpapi.dll, virtual NIC checksum offload paths
 *
 * Byte-order convention:
 *   - All 16-bit checksum values returned by this module are big-endian
 *     (network wire order) values: ((hi_byte << 8) | lo_byte).
 *   - All 32-bit IPv4 addresses passed by value are big-endian host integers
 *     (e.g. 192.168.1.1 is 0xC0A80101u).
 *   - Buffer-based helpers read and write bytes directly in network order.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Large buffers are static (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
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

/* ---- Constants ---- */

#define NETCK_VERSION          0x00010000u

#define NETCK_PROTO_ICMPV4     1u
#define NETCK_PROTO_TCP        6u
#define NETCK_PROTO_UDP        17u
#define NETCK_PROTO_ICMPV6     58u

#define NETCK_IPV4_HDR_MIN     20u
#define NETCK_IPV4_HDR_MAX     60u
#define NETCK_IPV4_CSUM_OFF    10u
#define NETCK_IPV4_TTL_OFF     8u
#define NETCK_IPV4_PROTO_OFF   9u
#define NETCK_IPV4_SRC_OFF     12u
#define NETCK_IPV4_DST_OFF     16u

#define NETCK_TCP_HDR_MIN      20u
#define NETCK_TCP_CSUM_OFF     16u
#define NETCK_UDP_HDR_MIN      8u
#define NETCK_UDP_CSUM_OFF     6u
#define NETCK_ICMPV4_HDR_MIN   4u
#define NETCK_ICMPV4_CSUM_OFF  2u
#define NETCK_ICMPV6_HDR_MIN   4u
#define NETCK_ICMPV6_CSUM_OFF  2u

#define NETCK_ERR_BAD_ARG      (-1)
#define NETCK_ERR_SHORT_BUF    (-2)
#define NETCK_ERR_BAD_HDR      (-3)
#define NETCK_ERR_BAD_PROTO    (-4)

/* ---- Scratch buffer for JS/wasm interop ---- */

#define NETCK_SCRATCH_CAP      65536u
static BYTE g_scratch[NETCK_SCRATCH_CAP];

/* ---- Incremental streaming context ---- */

typedef struct {
    DWORD sum;
    BYTE  carry_byte;
    BYTE  has_carry;
    BYTE  pad[2];
} netck_ctx_t;

static netck_ctx_t g_ctx;

/* ---- Internal helpers ---- */

INTERNAL WORD netck_load_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL void netck_store_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v >> 8);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD netck_load_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24)
         | ((DWORD)p[1] << 16)
         | ((DWORD)p[2] << 8)
         | ((DWORD)p[3]);
}

INTERNAL void netck_store_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v >> 24);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL WORD netck_fold16(DWORD sum) {
    while (sum >> 16) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (WORD)sum;
}

INTERNAL DWORD netck_sum_bytes_raw(DWORD sum, const BYTE *data, DWORD len) {
    DWORD i = 0u;
    while (i + 1u < len) {
        sum += ((DWORD)data[i] << 8) | (DWORD)data[i + 1u];
        i += 2u;
    }
    if (i < len) {
        sum += (DWORD)data[i] << 8;
    }
    return sum;
}

/* Sum data while treating bytes [skip_off, skip_off + 2) as zero. */
INTERNAL DWORD netck_sum_bytes_skip2(DWORD sum, const BYTE *data, DWORD len, DWORD skip_off) {
    DWORD i = 0u;
    while (i + 1u < len) {
        if (i == skip_off) {
            /* Exact aligned 16-bit checksum field: contribute 0. */
        } else if (i + 1u == skip_off) {
            /* High byte is real, low byte is first byte of skipped field. */
            sum += (DWORD)data[i] << 8;
        } else if (i == skip_off + 1u) {
            /* High byte is second byte of skipped field, low byte is real. */
            sum += (DWORD)data[i + 1u];
        } else {
            sum += ((DWORD)data[i] << 8) | (DWORD)data[i + 1u];
        }
        i += 2u;
    }
    if (i < len) {
        if (i != skip_off && i != skip_off + 1u) {
            sum += (DWORD)data[i] << 8;
        }
    }
    return sum;
}

INTERNAL LONG netck_l4_csum_off(BYTE proto, DWORD len, DWORD *out_off) {
    if (proto == NETCK_PROTO_TCP) {
        if (len < NETCK_TCP_HDR_MIN) {
            return NETCK_ERR_SHORT_BUF;
        }
        *out_off = NETCK_TCP_CSUM_OFF;
        return 0;
    }
    if (proto == NETCK_PROTO_UDP) {
        if (len < NETCK_UDP_HDR_MIN) {
            return NETCK_ERR_SHORT_BUF;
        }
        *out_off = NETCK_UDP_CSUM_OFF;
        return 0;
    }
    if (proto == NETCK_PROTO_ICMPV6) {
        if (len < NETCK_ICMPV6_HDR_MIN) {
            return NETCK_ERR_SHORT_BUF;
        }
        *out_off = NETCK_ICMPV6_CSUM_OFF;
        return 0;
    }
    return NETCK_ERR_BAD_PROTO;
}

/* ---- Module metadata and scratch buffer exports ---- */

WASM_EXPORT DWORD netck_version(void) {
    return NETCK_VERSION;
}

WASM_EXPORT BYTE *netck_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD netck_get_scratch_cap(void) {
    return NETCK_SCRATCH_CAP;
}

/* ---- RFC 1071 primitives ---- */

WASM_EXPORT WORD netck_fold(DWORD sum) {
    return netck_fold16(sum);
}

WASM_EXPORT WORD netck_finalize(DWORD sum) {
    return (WORD)(~netck_fold16(sum) & 0xFFFFu);
}

WASM_EXPORT DWORD netck_add_u16(DWORD sum, WORD value_be) {
    return sum + (DWORD)value_be;
}

WASM_EXPORT DWORD netck_add_u32(DWORD sum, DWORD value_be) {
    return sum + (value_be >> 16) + (value_be & 0xFFFFu);
}

WASM_EXPORT DWORD netck_sum_bytes(DWORD init_sum, const BYTE *data, DWORD len) {
    if (!data && len > 0u) {
        return init_sum;
    }
    return netck_sum_bytes_raw(init_sum, data, len);
}

WASM_EXPORT WORD netck_compute(const BYTE *data, DWORD len) {
    DWORD sum;
    if (!data || len == 0u) {
        return 0xFFFFu;
    }
    sum = netck_sum_bytes_raw(0u, data, len);
    return (WORD)(~netck_fold16(sum) & 0xFFFFu);
}

WASM_EXPORT LONG netck_verify(const BYTE *data, DWORD len) {
    DWORD sum;
    if (!data || len == 0u) {
        return 0;
    }
    sum = netck_sum_bytes_raw(0u, data, len);
    return (netck_fold16(sum) == 0xFFFFu) ? 1 : 0;
}

/* ---- Streaming RFC 1071 context (handles arbitrary chunk splits) ---- */

WASM_EXPORT void netck_ctx_reset(void) {
    g_ctx.sum = 0u;
    g_ctx.carry_byte = 0u;
    g_ctx.has_carry = 0u;
}

WASM_EXPORT void netck_ctx_update(const BYTE *data, DWORD len) {
    DWORD i = 0u;
    if (!data || len == 0u) {
        return;
    }
    if (g_ctx.has_carry) {
        g_ctx.sum += ((DWORD)g_ctx.carry_byte << 8) | (DWORD)data[0];
        g_ctx.has_carry = 0u;
        i = 1u;
    }
    while (i + 1u < len) {
        g_ctx.sum += ((DWORD)data[i] << 8) | (DWORD)data[i + 1u];
        i += 2u;
    }
    if (i < len) {
        g_ctx.carry_byte = data[i];
        g_ctx.has_carry = 1u;
    }
}

WASM_EXPORT WORD netck_ctx_finalize(void) {
    DWORD sum = g_ctx.sum;
    if (g_ctx.has_carry) {
        sum += (DWORD)g_ctx.carry_byte << 8;
    }
    return (WORD)(~netck_fold16(sum) & 0xFFFFu);
}

WASM_EXPORT DWORD netck_ctx_get_raw_sum(void) {
    DWORD sum = g_ctx.sum;
    if (g_ctx.has_carry) {
        sum += (DWORD)g_ctx.carry_byte << 8;
    }
    return sum;
}

/* ---- RFC 1624 incremental checksum update ---- */

/*
 * RFC 1624 Equation 3:
 *   HC' = ~(~HC + ~m + m')
 * Avoids the -0 representation pitfall for 16-bit header updates.
 */
WASM_EXPORT WORD netck_update16(WORD old_csum, WORD old_val, WORD new_val) {
    DWORD sum = (~(DWORD)old_csum & 0xFFFFu)
              + (~(DWORD)old_val & 0xFFFFu)
              + ((DWORD)new_val & 0xFFFFu);
    return (WORD)(~netck_fold16(sum) & 0xFFFFu);
}

WASM_EXPORT WORD netck_update32(WORD old_csum, DWORD old_val_be, DWORD new_val_be) {
    DWORD old_hi = (old_val_be >> 16) & 0xFFFFu;
    DWORD old_lo = old_val_be & 0xFFFFu;
    DWORD new_hi = (new_val_be >> 16) & 0xFFFFu;
    DWORD new_lo = new_val_be & 0xFFFFu;
    DWORD sum = (~(DWORD)old_csum & 0xFFFFu)
              + (~old_hi & 0xFFFFu)
              + (~old_lo & 0xFFFFu)
              + new_hi
              + new_lo;
    return (WORD)(~netck_fold16(sum) & 0xFFFFu);
}

/*
 * RFC 1624 incremental update for an arbitrary byte range (e.g. IPv6 address).
 * Both buffers must have the same byte length len.
 */
WASM_EXPORT WORD netck_update_buf(WORD old_csum, const BYTE *old_data, const BYTE *new_data, DWORD len) {
    DWORD sum = (~(DWORD)old_csum & 0xFFFFu);
    DWORD i = 0u;
    if ((!old_data || !new_data) && len > 0u) {
        return old_csum;
    }
    while (i + 1u < len) {
        DWORD m_old = ((DWORD)old_data[i] << 8) | (DWORD)old_data[i + 1u];
        DWORD m_new = ((DWORD)new_data[i] << 8) | (DWORD)new_data[i + 1u];
        sum += (~m_old & 0xFFFFu) + m_new;
        i += 2u;
    }
    if (i < len) {
        DWORD m_old = (DWORD)old_data[i] << 8;
        DWORD m_new = (DWORD)new_data[i] << 8;
        sum += (~m_old & 0xFFFFu) + m_new;
    }
    return (WORD)(~netck_fold16(sum) & 0xFFFFu);
}

/* ---- IPv4 header checksum ---- */

INTERNAL LONG netck_ipv4_ihl_bytes(const BYTE *pkt, DWORD len, DWORD *out_ihl) {
    BYTE ver;
    DWORD ihl_bytes;
    if (!pkt) {
        return NETCK_ERR_BAD_ARG;
    }
    if (len < NETCK_IPV4_HDR_MIN) {
        return NETCK_ERR_SHORT_BUF;
    }
    ver = (BYTE)(pkt[0] >> 4);
    ihl_bytes = (DWORD)(pkt[0] & 0x0Fu) * 4u;
    if (ver != 4u || ihl_bytes < NETCK_IPV4_HDR_MIN || ihl_bytes > NETCK_IPV4_HDR_MAX) {
        return NETCK_ERR_BAD_HDR;
    }
    if (ihl_bytes > len) {
        return NETCK_ERR_SHORT_BUF;
    }
    *out_ihl = ihl_bytes;
    return 0;
}

WASM_EXPORT LONG netck_ipv4_hdr_compute(const BYTE *pkt, DWORD len) {
    DWORD ihl_bytes = 0u;
    LONG rc = netck_ipv4_ihl_bytes(pkt, len, &ihl_bytes);
    DWORD sum;
    if (rc < 0) {
        return rc;
    }
    sum = netck_sum_bytes_skip2(0u, pkt, ihl_bytes, NETCK_IPV4_CSUM_OFF);
    return (LONG)(~netck_fold16(sum) & 0xFFFFu);
}

WASM_EXPORT LONG netck_ipv4_hdr_verify(const BYTE *pkt, DWORD len) {
    DWORD ihl_bytes = 0u;
    LONG rc = netck_ipv4_ihl_bytes(pkt, len, &ihl_bytes);
    DWORD sum;
    if (rc < 0) {
        return 0;
    }
    sum = netck_sum_bytes_raw(0u, pkt, ihl_bytes);
    return (netck_fold16(sum) == 0xFFFFu) ? 1 : 0;
}

WASM_EXPORT LONG netck_ipv4_hdr_write(BYTE *pkt, DWORD len) {
    LONG csum = netck_ipv4_hdr_compute(pkt, len);
    if (csum < 0) {
        return csum;
    }
    netck_store_be16(pkt + NETCK_IPV4_CSUM_OFF, (WORD)csum);
    return csum;
}

/*
 * Decrement IPv4 TTL in place and incrementally update the IPv4 header checksum
 * via RFC 1624. Returns the new checksum (0..0xFFFF), or < 0 if malformed/TTL=0.
 */
WASM_EXPORT LONG netck_ipv4_dec_ttl(BYTE *pkt, DWORD len) {
    DWORD ihl_bytes = 0u;
    LONG rc = netck_ipv4_ihl_bytes(pkt, len, &ihl_bytes);
    WORD old_word;
    WORD new_word;
    WORD old_csum;
    WORD new_csum;
    (void)ihl_bytes;
    if (rc < 0) {
        return rc;
    }
    if (pkt[NETCK_IPV4_TTL_OFF] == 0u) {
        return NETCK_ERR_BAD_HDR;
    }
    old_word = netck_load_be16(pkt + NETCK_IPV4_TTL_OFF);
    pkt[NETCK_IPV4_TTL_OFF] = (BYTE)(pkt[NETCK_IPV4_TTL_OFF] - 1u);
    new_word = netck_load_be16(pkt + NETCK_IPV4_TTL_OFF);
    old_csum = netck_load_be16(pkt + NETCK_IPV4_CSUM_OFF);
    new_csum = netck_update16(old_csum, old_word, new_word);
    netck_store_be16(pkt + NETCK_IPV4_CSUM_OFF, new_csum);
    return (LONG)new_csum;
}

/* ---- IPv4 pseudo-header and L4 (TCP / UDP) checksum ---- */

WASM_EXPORT DWORD netck_ipv4_pseudo_sum(DWORD src_ip_be, DWORD dst_ip_be, BYTE proto, WORD seg_len) {
    DWORD sum = 0u;
    sum += (src_ip_be >> 16) & 0xFFFFu;
    sum += src_ip_be & 0xFFFFu;
    sum += (dst_ip_be >> 16) & 0xFFFFu;
    sum += dst_ip_be & 0xFFFFu;
    sum += (DWORD)proto;
    sum += (DWORD)seg_len;
    return sum;
}

WASM_EXPORT LONG netck_ipv4_l4_compute(
    DWORD src_ip_be,
    DWORD dst_ip_be,
    BYTE proto,
    const BYTE *seg,
    DWORD seg_len
) {
    DWORD csum_off = 0u;
    DWORD sum;
    WORD csum;
    LONG rc;
    if (!seg) {
        return NETCK_ERR_BAD_ARG;
    }
    if (seg_len > 0xFFFFu) {
        return NETCK_ERR_BAD_ARG;
    }
    if (proto != NETCK_PROTO_TCP && proto != NETCK_PROTO_UDP) {
        return NETCK_ERR_BAD_PROTO;
    }
    rc = netck_l4_csum_off(proto, seg_len, &csum_off);
    if (rc < 0) {
        return rc;
    }
    sum = netck_ipv4_pseudo_sum(src_ip_be, dst_ip_be, proto, (WORD)seg_len);
    sum = netck_sum_bytes_skip2(sum, seg, seg_len, csum_off);
    csum = (WORD)(~netck_fold16(sum) & 0xFFFFu);
    if (proto == NETCK_PROTO_UDP && csum == 0u) {
        csum = 0xFFFFu;
    }
    return (LONG)csum;
}

WASM_EXPORT LONG netck_ipv4_l4_verify(
    DWORD src_ip_be,
    DWORD dst_ip_be,
    BYTE proto,
    const BYTE *seg,
    DWORD seg_len
) {
    DWORD csum_off = 0u;
    DWORD sum;
    LONG rc;
    if (!seg || seg_len > 0xFFFFu) {
        return 0;
    }
    if (proto != NETCK_PROTO_TCP && proto != NETCK_PROTO_UDP) {
        return 0;
    }
    rc = netck_l4_csum_off(proto, seg_len, &csum_off);
    if (rc < 0) {
        return 0;
    }
    /* RFC 768: UDP checksum 0x0000 means checksum disabled on IPv4. */
    if (proto == NETCK_PROTO_UDP && netck_load_be16(seg + csum_off) == 0u) {
        return 1;
    }
    sum = netck_ipv4_pseudo_sum(src_ip_be, dst_ip_be, proto, (WORD)seg_len);
    sum = netck_sum_bytes_raw(sum, seg, seg_len);
    return (netck_fold16(sum) == 0xFFFFu) ? 1 : 0;
}

WASM_EXPORT LONG netck_ipv4_l4_write(
    DWORD src_ip_be,
    DWORD dst_ip_be,
    BYTE proto,
    BYTE *seg,
    DWORD seg_len
) {
    DWORD csum_off = 0u;
    LONG csum = netck_ipv4_l4_compute(src_ip_be, dst_ip_be, proto, seg, seg_len);
    if (csum < 0) {
        return csum;
    }
    (void)netck_l4_csum_off(proto, seg_len, &csum_off);
    netck_store_be16(seg + csum_off, (WORD)csum);
    return csum;
}

WASM_EXPORT LONG netck_ipv4_tcp_compute(DWORD src_ip_be, DWORD dst_ip_be, const BYTE *seg, DWORD seg_len) {
    return netck_ipv4_l4_compute(src_ip_be, dst_ip_be, NETCK_PROTO_TCP, seg, seg_len);
}

WASM_EXPORT LONG netck_ipv4_tcp_verify(DWORD src_ip_be, DWORD dst_ip_be, const BYTE *seg, DWORD seg_len) {
    return netck_ipv4_l4_verify(src_ip_be, dst_ip_be, NETCK_PROTO_TCP, seg, seg_len);
}

WASM_EXPORT LONG netck_ipv4_tcp_write(DWORD src_ip_be, DWORD dst_ip_be, BYTE *seg, DWORD seg_len) {
    return netck_ipv4_l4_write(src_ip_be, dst_ip_be, NETCK_PROTO_TCP, seg, seg_len);
}

WASM_EXPORT LONG netck_ipv4_udp_compute(DWORD src_ip_be, DWORD dst_ip_be, const BYTE *seg, DWORD seg_len) {
    return netck_ipv4_l4_compute(src_ip_be, dst_ip_be, NETCK_PROTO_UDP, seg, seg_len);
}

WASM_EXPORT LONG netck_ipv4_udp_verify(DWORD src_ip_be, DWORD dst_ip_be, const BYTE *seg, DWORD seg_len) {
    return netck_ipv4_l4_verify(src_ip_be, dst_ip_be, NETCK_PROTO_UDP, seg, seg_len);
}

WASM_EXPORT LONG netck_ipv4_udp_write(DWORD src_ip_be, DWORD dst_ip_be, BYTE *seg, DWORD seg_len) {
    return netck_ipv4_l4_write(src_ip_be, dst_ip_be, NETCK_PROTO_UDP, seg, seg_len);
}

/*
 * Rewrite IPv4 src (is_dst == 0) or dst (is_dst != 0) address in an IPv4 packet
 * and incrementally update both the IPv4 header checksum and TCP/UDP checksum
 * (if present and unfragmented) using RFC 1624.
 */
WASM_EXPORT LONG netck_ipv4_nat_addr(BYTE *pkt, DWORD len, BYTE is_dst, DWORD new_ip_be) {
    DWORD ihl_bytes = 0u;
    DWORD addr_off;
    DWORD old_ip_be;
    WORD old_ip_csum;
    WORD new_ip_csum;
    DWORD total_len;
    DWORD frag_field;
    BYTE proto;
    LONG rc = netck_ipv4_ihl_bytes(pkt, len, &ihl_bytes);
    if (rc < 0) {
        return rc;
    }
    addr_off = is_dst ? NETCK_IPV4_DST_OFF : NETCK_IPV4_SRC_OFF;
    old_ip_be = netck_load_be32(pkt + addr_off);
    netck_store_be32(pkt + addr_off, new_ip_be);

    old_ip_csum = netck_load_be16(pkt + NETCK_IPV4_CSUM_OFF);
    new_ip_csum = netck_update32(old_ip_csum, old_ip_be, new_ip_be);
    netck_store_be16(pkt + NETCK_IPV4_CSUM_OFF, new_ip_csum);

    total_len = (DWORD)netck_load_be16(pkt + 2u);
    frag_field = (DWORD)netck_load_be16(pkt + 6u);
    proto = pkt[NETCK_IPV4_PROTO_OFF];

    /* Only update L4 checksum when packet is non-fragmented (MF=0, offset=0). */
    if ((frag_field & 0x3FFFu) == 0u && total_len <= len && total_len > ihl_bytes) {
        DWORD seg_len = total_len - ihl_bytes;
        DWORD csum_off = 0u;
        if ((proto == NETCK_PROTO_TCP || proto == NETCK_PROTO_UDP)
            && netck_l4_csum_off(proto, seg_len, &csum_off) == 0) {
            BYTE *seg = pkt + ihl_bytes;
            WORD old_l4 = netck_load_be16(seg + csum_off);
            if (!(proto == NETCK_PROTO_UDP && old_l4 == 0u)) {
                WORD new_l4 = netck_update32(old_l4, old_ip_be, new_ip_be);
                if (proto == NETCK_PROTO_UDP && new_l4 == 0u) {
                    new_l4 = 0xFFFFu;
                }
                netck_store_be16(seg + csum_off, new_l4);
            }
        }
    }
    return (LONG)new_ip_csum;
}

/* ---- IPv6 pseudo-header and L4 (TCP / UDP / ICMPv6) checksum ---- */

WASM_EXPORT DWORD netck_ipv6_pseudo_sum(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    BYTE next_hdr,
    DWORD upper_len
) {
    DWORD sum = 0u;
    if (!src_ip6 || !dst_ip6) {
        return 0u;
    }
    sum = netck_sum_bytes_raw(sum, src_ip6, 16u);
    sum = netck_sum_bytes_raw(sum, dst_ip6, 16u);
    sum += (upper_len >> 16) & 0xFFFFu;
    sum += upper_len & 0xFFFFu;
    sum += (DWORD)next_hdr;
    return sum;
}

WASM_EXPORT LONG netck_ipv6_l4_compute(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    BYTE next_hdr,
    const BYTE *seg,
    DWORD upper_len
) {
    DWORD csum_off = 0u;
    DWORD sum;
    WORD csum;
    LONG rc;
    if (!src_ip6 || !dst_ip6 || !seg) {
        return NETCK_ERR_BAD_ARG;
    }
    rc = netck_l4_csum_off(next_hdr, upper_len, &csum_off);
    if (rc < 0) {
        return rc;
    }
    sum = netck_ipv6_pseudo_sum(src_ip6, dst_ip6, next_hdr, upper_len);
    sum = netck_sum_bytes_skip2(sum, seg, upper_len, csum_off);
    csum = (WORD)(~netck_fold16(sum) & 0xFFFFu);
    if (next_hdr == NETCK_PROTO_UDP && csum == 0u) {
        csum = 0xFFFFu;
    }
    return (LONG)csum;
}

WASM_EXPORT LONG netck_ipv6_l4_verify(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    BYTE next_hdr,
    const BYTE *seg,
    DWORD upper_len
) {
    DWORD csum_off = 0u;
    DWORD sum;
    LONG rc;
    if (!src_ip6 || !dst_ip6 || !seg) {
        return 0;
    }
    rc = netck_l4_csum_off(next_hdr, upper_len, &csum_off);
    if (rc < 0) {
        return 0;
    }
    /* RFC 8200 Section 8.1: zero UDP checksum is invalid on IPv6. */
    if (next_hdr == NETCK_PROTO_UDP && netck_load_be16(seg + csum_off) == 0u) {
        return 0;
    }
    sum = netck_ipv6_pseudo_sum(src_ip6, dst_ip6, next_hdr, upper_len);
    sum = netck_sum_bytes_raw(sum, seg, upper_len);
    return (netck_fold16(sum) == 0xFFFFu) ? 1 : 0;
}

WASM_EXPORT LONG netck_ipv6_l4_write(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    BYTE next_hdr,
    BYTE *seg,
    DWORD upper_len
) {
    DWORD csum_off = 0u;
    LONG csum = netck_ipv6_l4_compute(src_ip6, dst_ip6, next_hdr, seg, upper_len);
    if (csum < 0) {
        return csum;
    }
    (void)netck_l4_csum_off(next_hdr, upper_len, &csum_off);
    netck_store_be16(seg + csum_off, (WORD)csum);
    return csum;
}

WASM_EXPORT LONG netck_ipv6_tcp_compute(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    const BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_compute(src_ip6, dst_ip6, NETCK_PROTO_TCP, seg, upper_len);
}

WASM_EXPORT LONG netck_ipv6_tcp_verify(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    const BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_verify(src_ip6, dst_ip6, NETCK_PROTO_TCP, seg, upper_len);
}

WASM_EXPORT LONG netck_ipv6_tcp_write(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_write(src_ip6, dst_ip6, NETCK_PROTO_TCP, seg, upper_len);
}

WASM_EXPORT LONG netck_ipv6_udp_compute(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    const BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_compute(src_ip6, dst_ip6, NETCK_PROTO_UDP, seg, upper_len);
}

WASM_EXPORT LONG netck_ipv6_udp_verify(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    const BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_verify(src_ip6, dst_ip6, NETCK_PROTO_UDP, seg, upper_len);
}

WASM_EXPORT LONG netck_ipv6_udp_write(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_write(src_ip6, dst_ip6, NETCK_PROTO_UDP, seg, upper_len);
}

WASM_EXPORT LONG netck_ipv6_icmpv6_compute(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    const BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_compute(src_ip6, dst_ip6, NETCK_PROTO_ICMPV6, seg, upper_len);
}

WASM_EXPORT LONG netck_ipv6_icmpv6_verify(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    const BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_verify(src_ip6, dst_ip6, NETCK_PROTO_ICMPV6, seg, upper_len);
}

WASM_EXPORT LONG netck_ipv6_icmpv6_write(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    BYTE *seg,
    DWORD upper_len
) {
    return netck_ipv6_l4_write(src_ip6, dst_ip6, NETCK_PROTO_ICMPV6, seg, upper_len);
}

/* ---- ICMPv4 checksum ---- */

WASM_EXPORT LONG netck_icmpv4_compute(const BYTE *msg, DWORD len) {
    DWORD sum;
    if (!msg) {
        return NETCK_ERR_BAD_ARG;
    }
    if (len < NETCK_ICMPV4_HDR_MIN) {
        return NETCK_ERR_SHORT_BUF;
    }
    sum = netck_sum_bytes_skip2(0u, msg, len, NETCK_ICMPV4_CSUM_OFF);
    return (LONG)(~netck_fold16(sum) & 0xFFFFu);
}

WASM_EXPORT LONG netck_icmpv4_verify(const BYTE *msg, DWORD len) {
    DWORD sum;
    if (!msg || len < NETCK_ICMPV4_HDR_MIN) {
        return 0;
    }
    sum = netck_sum_bytes_raw(0u, msg, len);
    return (netck_fold16(sum) == 0xFFFFu) ? 1 : 0;
}

WASM_EXPORT LONG netck_icmpv4_write(BYTE *msg, DWORD len) {
    LONG csum = netck_icmpv4_compute(msg, len);
    if (csum < 0) {
        return csum;
    }
    netck_store_be16(msg + NETCK_ICMPV4_CSUM_OFF, (WORD)csum);
    return csum;
}
