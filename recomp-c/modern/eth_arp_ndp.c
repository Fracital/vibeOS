/*
 * Standalone freestanding wasm32 IEEE 802.3 Ethernet II, IEEE 802.1Q VLAN,
 * RFC 826 ARP (IPv4 over Ethernet), and RFC 4861 IPv6 NDP (RS/RA/NS/NA +
 * options) wire codec with a static 64-entry IPv4/IPv6 neighbor cache.
 *
 * Specifications:
 *   - IEEE 802.3 Ethernet II framing (14-byte header, EtherTypes).
 *   - IEEE 802.1Q VLAN tagging (4-byte TPID/TCI: PCP 3b, DEI 1b, VID 12b).
 *   - IEEE 802.1ad QinQ TPID recognition (0x88A8).
 *   - RFC 826 ARP for IPv4 over Ethernet (28-byte fixed packet, REQ/REPLY).
 *   - RFC 5227 IPv4 Address Conflict Detection (ARP probe / gratuitous ARP).
 *   - RFC 4443 / RFC 8200 ICMPv6 pseudo-header checksum.
 *   - RFC 4861 IPv6 Neighbor Discovery Protocol:
 *       Type 133: Router Solicitation (RS)
 *       Type 134: Router Advertisement (RA)
 *       Type 135: Neighbor Solicitation (NS)
 *       Type 136: Neighbor Advertisement (NA)
 *       Options:
 *         Type 1: Source Link-Layer Address (SLLAO)
 *         Type 2: Target Link-Layer Address (TLLAO)
 *         Type 3: Prefix Information (PIO)
 *         Type 4: Redirected Header (RH)
 *         Type 5: MTU
 *   - Static 64-entry dual-stack IPv4/IPv6 neighbor cache with TTL expiry.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin + volatile).
 *   - All 8-bit ABI parameters use BYTE (uint8_t), never signed char.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI and static scratch buffers ---- */

#define ETH_ABI_VERSION             0x00010000u
#define ETH_SCRATCH_SIZE            8192u
#define ETH_FRAME_BUF_SIZE          2048u

static BYTE g_scratch[ETH_SCRATCH_SIZE];
static BYTE g_frame_buf[ETH_FRAME_BUF_SIZE];

/* ---- Status / error codes ---- */

#define ETH_OK                      0
#define ETH_ERR_NULL                (-1)
#define ETH_ERR_SIZE                (-2)
#define ETH_ERR_FORMAT              (-3)
#define ETH_ERR_PROTO               (-4)
#define ETH_ERR_TYPE                (-5)
#define ETH_ERR_VLAN                (-6)
#define ETH_ERR_OPT_LEN             (-7)
#define ETH_ERR_CHECKSUM            (-8)
#define ETH_ERR_NOT_FOUND           (-9)
#define ETH_ERR_FULL                (-10)
#define ETH_ERR_INDEX               (-11)
#define ETH_ERR_CODE                (-12)
#define ETH_ERR_FAMILY              (-13)
#define ETH_ERR_CAPACITY            (-14)

/* ---- Ethernet II and IEEE 802.1Q constants ---- */

#define ETH_MAC_LEN                 6u
#define ETH_IPV4_LEN                4u
#define ETH_IPV6_LEN                16u
#define ETH_HDR_LEN                 14u
#define ETH_VLAN_TAG_LEN            4u
#define ETH_VLAN_HDR_LEN            18u
#define ETH_MIN_PAYLOAD             46u
#define ETH_MAX_PAYLOAD             1500u
#define ETH_MIN_FRAME_LEN           60u
#define ETH_MAX_FRAME_LEN           1514u
#define ETH_MAX_VLAN_FRAME_LEN      1518u

#define ETH_TYPE_IPV4               0x0800u
#define ETH_TYPE_WOL                0x0842u
#define ETH_TYPE_ARP                0x0806u
#define ETH_TYPE_VLAN_8021Q         0x8100u
#define ETH_TYPE_IPV6               0x86DDu
#define ETH_TYPE_QINQ_8021AD        0x88A8u
#define ETH_TYPE_EAPOL              0x888Eu
#define ETH_TYPE_LLDP               0x88CCu

#define ETH_VLAN_ID_MAX             4095u
#define ETH_VLAN_ID_VALID_MAX       4094u
#define ETH_VLAN_PCP_MAX            7u

/* MAC classification bit flags */
#define ETH_MAC_FLAG_UNICAST        0x01u
#define ETH_MAC_FLAG_MULTICAST      0x02u
#define ETH_MAC_FLAG_BROADCAST      0x04u
#define ETH_MAC_FLAG_LOCAL          0x08u
#define ETH_MAC_FLAG_UNIVERSAL      0x10u
#define ETH_MAC_FLAG_ZERO           0x20u
#define ETH_MAC_FLAG_IPV4_MCAST     0x40u
#define ETH_MAC_FLAG_IPV6_MCAST     0x80u

/* MAC format styles */
#define ETH_MAC_FMT_COLON_LOWER     0u
#define ETH_MAC_FMT_COLON_UPPER     1u
#define ETH_MAC_FMT_HYPHEN_LOWER    2u
#define ETH_MAC_FMT_HYPHEN_UPPER    3u
#define ETH_MAC_FMT_DOT_LOWER       4u
#define ETH_MAC_FMT_DOT_UPPER       5u

/* ---- RFC 826 ARP constants ---- */

#define ARP_PKT_LEN                 28u
#define ARP_HTYPE_ETHERNET          1u
#define ARP_PTYPE_IPV4              0x0800u
#define ARP_OPER_REQUEST            1u
#define ARP_OPER_REPLY              2u
#define ARP_OPER_RARP_REQUEST       3u
#define ARP_OPER_RARP_REPLY         4u

/* ---- RFC 4861 IPv6 NDP constants ---- */

#define ICMPV6_NEXT_HEADER          58u

#define NDP_TYPE_RS                 133u
#define NDP_TYPE_RA                 134u
#define NDP_TYPE_NS                 135u
#define NDP_TYPE_NA                 136u
#define NDP_TYPE_REDIRECT           137u

#define NDP_RS_HDR_LEN              8u
#define NDP_RA_HDR_LEN              16u
#define NDP_NS_HDR_LEN              24u
#define NDP_NA_HDR_LEN              24u
#define NDP_OPT_UNIT                8u

/* RA flags */
#define NDP_RA_FLAG_M               0x80u
#define NDP_RA_FLAG_O               0x40u
#define NDP_RA_FLAG_H               0x20u
#define NDP_RA_FLAG_PRF_MASK        0x18u
#define NDP_RA_FLAG_P               0x04u

/* NA flags */
#define NDP_NA_FLAG_R               0x80u
#define NDP_NA_FLAG_S               0x40u
#define NDP_NA_FLAG_O               0x20u

/* NDP option types */
#define NDP_OPT_SLLAO               1u
#define NDP_OPT_TLLAO               2u
#define NDP_OPT_PREFIX_INFO         3u
#define NDP_OPT_REDIRECTED_HDR      4u
#define NDP_OPT_MTU                 5u

/* NDP option wire lengths */
#define NDP_OPT_LLAO_LEN            8u
#define NDP_OPT_PREFIX_LEN          32u
#define NDP_OPT_MTU_LEN             8u

/* Prefix Info flags */
#define NDP_PIO_FLAG_L              0x80u
#define NDP_PIO_FLAG_A              0x40u

/* ---- Static 64-entry Neighbor Cache constants ---- */

#define NC_CAPACITY                 64u
#define NC_FAMILY_NONE              0u
#define NC_FAMILY_IPV4              4u
#define NC_FAMILY_IPV6              6u

#define NC_STATE_EMPTY              0u
#define NC_STATE_INCOMPLETE         1u
#define NC_STATE_REACHABLE          2u
#define NC_STATE_STALE              3u
#define NC_STATE_DELAY              4u
#define NC_STATE_PROBE              5u
#define NC_STATE_PERMANENT          6u

/* ---- Wire structures (in-memory ABI structs, explicit layout) ---- */

typedef struct eth_hdr_s {
    BYTE dst[ETH_MAC_LEN];
    BYTE src[ETH_MAC_LEN];
    WORD tpid;          /* 0 if untagged, 0x8100 or 0x88A8 if tagged */
    WORD ethertype;     /* Inner EtherType */
    WORD vlan_id;       /* 0..4095 */
    BYTE pcp;           /* 0..7 */
    BYTE dei;           /* 0..1 */
    BYTE has_vlan;      /* 0 or 1 */
    BYTE pad[3];
} eth_hdr_t;

typedef struct arp_pkt_s {
    WORD htype;
    WORD ptype;
    BYTE hlen;
    BYTE plen;
    WORD oper;
    BYTE sha[ETH_MAC_LEN];
    BYTE spa[ETH_IPV4_LEN];
    BYTE tha[ETH_MAC_LEN];
    BYTE tpa[ETH_IPV4_LEN];
} arp_pkt_t;

typedef struct ndp_rs_s {
    BYTE type;
    BYTE code;
    WORD checksum;
    DWORD reserved;
} ndp_rs_t;

typedef struct ndp_ra_s {
    BYTE type;
    BYTE code;
    WORD checksum;
    BYTE cur_hop_limit;
    BYTE flags;
    WORD router_lifetime;
    DWORD reachable_time;
    DWORD retrans_timer;
} ndp_ra_t;

typedef struct ndp_ns_s {
    BYTE type;
    BYTE code;
    WORD checksum;
    DWORD reserved;
    BYTE target[ETH_IPV6_LEN];
} ndp_ns_t;

typedef struct ndp_na_s {
    BYTE type;
    BYTE code;
    WORD checksum;
    BYTE flags;
    BYTE reserved[3];
    BYTE target[ETH_IPV6_LEN];
} ndp_na_t;

typedef struct ndp_opt_walker_s {
    const BYTE *buf;
    DWORD len;
    DWORD offset;
} ndp_opt_walker_t;

typedef struct ndp_opt_view_s {
    BYTE type;
    BYTE len_units;
    WORD byte_len;
    DWORD offset;
    DWORD payload_offset;
    DWORD payload_len;
} ndp_opt_view_t;

typedef struct ndp_prefix_info_s {
    BYTE prefix_len;
    BYTE flags;
    WORD reserved1;
    DWORD valid_lifetime;
    DWORD preferred_lifetime;
    DWORD reserved2;
    BYTE prefix[ETH_IPV6_LEN];
} ndp_prefix_info_t;

typedef struct nc_entry_s {
    BYTE used;
    BYTE family;
    BYTE state;
    BYTE is_router;
    WORD vlan_id;
    BYTE mac[ETH_MAC_LEN];
    BYTE ip[ETH_IPV6_LEN];
    DWORD created_ms;
    DWORD updated_ms;
    DWORD expires_ms;
} nc_entry_t;

static nc_entry_t g_nc[NC_CAPACITY];

/* ---- Internal freestanding memory helpers (no libc imports) ---- */

INTERNAL void mem_zero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; ++i) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy(void *dst, const void *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    DWORD i;
    for (i = 0u; i < n; ++i) {
        d[i] = s[i];
    }
}

INTERNAL LONG mem_eq(const void *a, const void *b, DWORD n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    DWORD i;
    for (i = 0u; i < n; ++i) {
        if (pa[i] != pb[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL WORD rd_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL void wr_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL DWORD rd_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void wr_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL LONG hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (LONG)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return (LONG)(c - (BYTE)'a' + 10u);
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return (LONG)(c - (BYTE)'A' + 10u);
    }
    return -1;
}

INTERNAL BYTE hex_digit(BYTE v, LONG upper) {
    static const BYTE k_lower[16] = {
        '0','1','2','3','4','5','6','7','8','9','a','b','c','d','e','f'
    };
    static const BYTE k_upper[16] = {
        '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'
    };
    return upper ? k_upper[v & 0x0Fu] : k_lower[v & 0x0Fu];
}

INTERNAL LONG mac_is_all(const BYTE *mac, BYTE val) {
    DWORD i;
    for (i = 0u; i < ETH_MAC_LEN; ++i) {
        if (mac[i] != val) {
            return 0;
        }
    }
    return 1;
}

INTERNAL LONG time_expired(DWORD now_ms, DWORD expires_ms) {
    return ((int32_t)(now_ms - expires_ms) >= 0) ? 1 : 0;
}

INTERNAL DWORD csum_add_bytes(DWORD sum, const BYTE *data, DWORD len) {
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

INTERNAL WORD csum_fold(DWORD sum) {
    WORD res;
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    res = (WORD)(~sum & 0xFFFFu);
    return res;
}

/* ============================================================================
 * Module ABI & scratch exports
 * ============================================================================ */

WASM_EXPORT DWORD eth_abi_version(void) {
    return ETH_ABI_VERSION;
}

WASM_EXPORT BYTE *eth_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD eth_scratch_size(void) {
    return ETH_SCRATCH_SIZE;
}

WASM_EXPORT void eth_reset_scratch(void) {
    mem_zero(g_scratch, ETH_SCRATCH_SIZE);
}

WASM_EXPORT BYTE *eth_frame_buf_ptr(void) {
    return g_frame_buf;
}

WASM_EXPORT DWORD eth_frame_buf_size(void) {
    return ETH_FRAME_BUF_SIZE;
}

WASM_EXPORT DWORD eth_hdr_struct_size(void) {
    return (DWORD)sizeof(eth_hdr_t);
}

WASM_EXPORT DWORD arp_pkt_struct_size(void) {
    return (DWORD)sizeof(arp_pkt_t);
}

WASM_EXPORT DWORD ndp_rs_struct_size(void) {
    return (DWORD)sizeof(ndp_rs_t);
}

WASM_EXPORT DWORD ndp_ra_struct_size(void) {
    return (DWORD)sizeof(ndp_ra_t);
}

WASM_EXPORT DWORD ndp_ns_struct_size(void) {
    return (DWORD)sizeof(ndp_ns_t);
}

WASM_EXPORT DWORD ndp_na_struct_size(void) {
    return (DWORD)sizeof(ndp_na_t);
}

WASM_EXPORT DWORD ndp_opt_walker_struct_size(void) {
    return (DWORD)sizeof(ndp_opt_walker_t);
}

WASM_EXPORT DWORD ndp_opt_view_struct_size(void) {
    return (DWORD)sizeof(ndp_opt_view_t);
}

WASM_EXPORT DWORD ndp_prefix_info_struct_size(void) {
    return (DWORD)sizeof(ndp_prefix_info_t);
}

WASM_EXPORT DWORD nc_entry_struct_size(void) {
    return (DWORD)sizeof(nc_entry_t);
}

WASM_EXPORT DWORD nc_capacity(void) {
    return NC_CAPACITY;
}

WASM_EXPORT WORD eth_read_be16(const BYTE *p) {
    if (!p) {
        return 0u;
    }
    return rd_be16(p);
}

WASM_EXPORT void eth_write_be16(BYTE *p, WORD v) {
    if (!p) {
        return;
    }
    wr_be16(p, v);
}

WASM_EXPORT DWORD eth_read_be32(const BYTE *p) {
    if (!p) {
        return 0u;
    }
    return rd_be32(p);
}

WASM_EXPORT void eth_write_be32(BYTE *p, DWORD v) {
    if (!p) {
        return;
    }
    wr_be32(p, v);
}

/* ============================================================================
 * MAC address parse / format / classify / derive
 * ============================================================================ */

WASM_EXPORT LONG eth_mac_parse(const BYTE *str, DWORD len, BYTE *out_mac) {
    DWORD i;
    if (!str || !out_mac) {
        return ETH_ERR_NULL;
    }

    /* Colon or hyphen form: xx:xx:xx:xx:xx:xx (17 bytes) */
    if (len == 17u) {
        BYTE sep = str[2];
        if (sep != (BYTE)':' && sep != (BYTE)'-') {
            return ETH_ERR_FORMAT;
        }
        for (i = 0u; i < 6u; ++i) {
            DWORD base = i * 3u;
            LONG hi = hex_val(str[base]);
            LONG lo = hex_val(str[base + 1u]);
            if (hi < 0 || lo < 0) {
                return ETH_ERR_FORMAT;
            }
            if (i < 5u && str[base + 2u] != sep) {
                return ETH_ERR_FORMAT;
            }
            out_mac[i] = (BYTE)((hi << 4) | lo);
        }
        return ETH_OK;
    }

    /* Cisco dot form: xxxx.xxxx.xxxx (14 bytes) */
    if (len == 14u) {
        if (str[4] != (BYTE)'.' || str[9] != (BYTE)'.') {
            return ETH_ERR_FORMAT;
        }
        for (i = 0u; i < 6u; ++i) {
            DWORD base = i * 2u + (i / 2u);
            LONG hi = hex_val(str[base]);
            LONG lo = hex_val(str[base + 1u]);
            if (hi < 0 || lo < 0) {
                return ETH_ERR_FORMAT;
            }
            out_mac[i] = (BYTE)((hi << 4) | lo);
        }
        return ETH_OK;
    }

    /* Compact hex form: xxxxxxxxxxxx (12 bytes) */
    if (len == 12u) {
        for (i = 0u; i < 6u; ++i) {
            LONG hi = hex_val(str[i * 2u]);
            LONG lo = hex_val(str[i * 2u + 1u]);
            if (hi < 0 || lo < 0) {
                return ETH_ERR_FORMAT;
            }
            out_mac[i] = (BYTE)((hi << 4) | lo);
        }
        return ETH_OK;
    }

    return ETH_ERR_FORMAT;
}

WASM_EXPORT LONG eth_mac_format(
    const BYTE *mac,
    BYTE style,
    BYTE *out_buf,
    DWORD out_cap
) {
    LONG upper = 0;
    BYTE sep = (BYTE)':';
    DWORD i;
    DWORD pos = 0u;

    if (!mac || !out_buf) {
        return ETH_ERR_NULL;
    }

    if (style == ETH_MAC_FMT_DOT_LOWER || style == ETH_MAC_FMT_DOT_UPPER) {
        if (out_cap < 15u) {
            return ETH_ERR_CAPACITY;
        }
        upper = (style == ETH_MAC_FMT_DOT_UPPER) ? 1 : 0;
        for (i = 0u; i < 6u; ++i) {
            out_buf[pos++] = hex_digit((BYTE)(mac[i] >> 4), upper);
            out_buf[pos++] = hex_digit((BYTE)(mac[i] & 0x0Fu), upper);
            if (i == 1u || i == 3u) {
                out_buf[pos++] = (BYTE)'.';
            }
        }
        out_buf[pos] = 0u;
        return (LONG)pos;
    }

    if (style == ETH_MAC_FMT_COLON_UPPER || style == ETH_MAC_FMT_HYPHEN_UPPER) {
        upper = 1;
    }
    if (style == ETH_MAC_FMT_HYPHEN_LOWER || style == ETH_MAC_FMT_HYPHEN_UPPER) {
        sep = (BYTE)'-';
    }
    if (style > ETH_MAC_FMT_DOT_UPPER) {
        return ETH_ERR_FORMAT;
    }
    if (out_cap < 18u) {
        return ETH_ERR_CAPACITY;
    }

    for (i = 0u; i < 6u; ++i) {
        out_buf[pos++] = hex_digit((BYTE)(mac[i] >> 4), upper);
        out_buf[pos++] = hex_digit((BYTE)(mac[i] & 0x0Fu), upper);
        if (i < 5u) {
            out_buf[pos++] = sep;
        }
    }
    out_buf[pos] = 0u;
    return (LONG)pos;
}

WASM_EXPORT DWORD eth_mac_classify(const BYTE *mac) {
    DWORD flags = 0u;
    if (!mac) {
        return 0u;
    }

    if ((mac[0] & 0x01u) == 0u) {
        flags |= ETH_MAC_FLAG_UNICAST;
    } else {
        flags |= ETH_MAC_FLAG_MULTICAST;
    }

    if (mac_is_all(mac, 0xFFu)) {
        flags |= ETH_MAC_FLAG_BROADCAST;
    }
    if (mac_is_all(mac, 0x00u)) {
        flags |= ETH_MAC_FLAG_ZERO;
    }

    if ((mac[0] & 0x02u) != 0u) {
        flags |= ETH_MAC_FLAG_LOCAL;
    } else {
        flags |= ETH_MAC_FLAG_UNIVERSAL;
    }

    if (mac[0] == 0x01u && mac[1] == 0x00u && mac[2] == 0x5Eu &&
        (mac[3] & 0x80u) == 0u) {
        flags |= ETH_MAC_FLAG_IPV4_MCAST;
    }
    if (mac[0] == 0x33u && mac[1] == 0x33u) {
        flags |= ETH_MAC_FLAG_IPV6_MCAST;
    }

    return flags;
}

WASM_EXPORT LONG eth_mac_is_unicast(const BYTE *mac) {
    return (mac && ((mac[0] & 0x01u) == 0u)) ? 1 : 0;
}

WASM_EXPORT LONG eth_mac_is_multicast(const BYTE *mac) {
    return (mac && ((mac[0] & 0x01u) != 0u)) ? 1 : 0;
}

WASM_EXPORT LONG eth_mac_is_broadcast(const BYTE *mac) {
    return (mac && mac_is_all(mac, 0xFFu)) ? 1 : 0;
}

WASM_EXPORT LONG eth_mac_is_local(const BYTE *mac) {
    return (mac && ((mac[0] & 0x02u) != 0u)) ? 1 : 0;
}

WASM_EXPORT LONG eth_mac_is_zero(const BYTE *mac) {
    return (mac && mac_is_all(mac, 0x00u)) ? 1 : 0;
}

WASM_EXPORT LONG eth_mac_equal(const BYTE *a, const BYTE *b) {
    if (!a || !b) {
        return 0;
    }
    return mem_eq(a, b, ETH_MAC_LEN);
}

WASM_EXPORT LONG eth_ipv4_multicast_mac(const BYTE *ip4, BYTE *out_mac) {
    if (!ip4 || !out_mac) {
        return ETH_ERR_NULL;
    }
    /* RFC 1112: 224.0.0.0/4 -> 01:00:5e:0x:xx:xx (low 23 bits) */
    if ((ip4[0] & 0xF0u) != 0xE0u) {
        return ETH_ERR_PROTO;
    }
    out_mac[0] = 0x01u;
    out_mac[1] = 0x00u;
    out_mac[2] = 0x5Eu;
    out_mac[3] = (BYTE)(ip4[1] & 0x7Fu);
    out_mac[4] = ip4[2];
    out_mac[5] = ip4[3];
    return ETH_OK;
}

WASM_EXPORT LONG eth_ipv6_multicast_mac(const BYTE *ip6, BYTE *out_mac) {
    if (!ip6 || !out_mac) {
        return ETH_ERR_NULL;
    }
    /* RFC 2464: ff00::/8 -> 33:33:xx:xx:xx:xx (low 32 bits) */
    if (ip6[0] != 0xFFu) {
        return ETH_ERR_PROTO;
    }
    out_mac[0] = 0x33u;
    out_mac[1] = 0x33u;
    out_mac[2] = ip6[12];
    out_mac[3] = ip6[13];
    out_mac[4] = ip6[14];
    out_mac[5] = ip6[15];
    return ETH_OK;
}

WASM_EXPORT LONG eth_ipv6_solicited_node_mac(const BYTE *ip6, BYTE *out_mac) {
    if (!ip6 || !out_mac) {
        return ETH_ERR_NULL;
    }
    /* RFC 4291 / 2464: ff02::1:ffXX:XXXX -> 33:33:ff:XX:XX:XX */
    out_mac[0] = 0x33u;
    out_mac[1] = 0x33u;
    out_mac[2] = 0xFFu;
    out_mac[3] = ip6[13];
    out_mac[4] = ip6[14];
    out_mac[5] = ip6[15];
    return ETH_OK;
}

/* ============================================================================
 * IEEE 802.3 Ethernet II + IEEE 802.1Q VLAN header encode / decode
 * ============================================================================ */

WASM_EXPORT WORD eth_vlan_pack_tci(BYTE pcp, BYTE dei, WORD vid) {
    return (WORD)((((WORD)(pcp & 0x07u)) << 13) |
                  (((WORD)(dei & 0x01u)) << 12) |
                  (vid & 0x0FFFu));
}

WASM_EXPORT BYTE eth_vlan_tci_pcp(WORD tci) {
    return (BYTE)((tci >> 13) & 0x07u);
}

WASM_EXPORT BYTE eth_vlan_tci_dei(WORD tci) {
    return (BYTE)((tci >> 12) & 0x01u);
}

WASM_EXPORT WORD eth_vlan_tci_vid(WORD tci) {
    return (WORD)(tci & 0x0FFFu);
}

WASM_EXPORT LONG eth_hdr_decode(
    const BYTE *frame,
    DWORD len,
    eth_hdr_t *out_hdr
) {
    WORD et;
    if (!frame || !out_hdr) {
        return ETH_ERR_NULL;
    }
    if (len < ETH_HDR_LEN) {
        return ETH_ERR_SIZE;
    }

    mem_zero(out_hdr, (DWORD)sizeof(eth_hdr_t));
    mem_copy(out_hdr->dst, frame, ETH_MAC_LEN);
    mem_copy(out_hdr->src, frame + ETH_MAC_LEN, ETH_MAC_LEN);
    et = rd_be16(frame + 12u);

    if (et == ETH_TYPE_VLAN_8021Q || et == ETH_TYPE_QINQ_8021AD) {
        WORD tci;
        if (len < ETH_VLAN_HDR_LEN) {
            return ETH_ERR_SIZE;
        }
        tci = rd_be16(frame + 14u);
        out_hdr->tpid = et;
        out_hdr->pcp = eth_vlan_tci_pcp(tci);
        out_hdr->dei = eth_vlan_tci_dei(tci);
        out_hdr->vlan_id = eth_vlan_tci_vid(tci);
        out_hdr->ethertype = rd_be16(frame + 16u);
        out_hdr->has_vlan = 1u;
        return (LONG)ETH_VLAN_HDR_LEN;
    }

    out_hdr->tpid = 0u;
    out_hdr->ethertype = et;
    out_hdr->has_vlan = 0u;
    return (LONG)ETH_HDR_LEN;
}

WASM_EXPORT LONG eth_hdr_encode(
    const eth_hdr_t *hdr,
    BYTE *out_buf,
    DWORD out_cap
) {
    if (!hdr || !out_buf) {
        return ETH_ERR_NULL;
    }

    if (hdr->has_vlan) {
        WORD tpid;
        WORD tci;
        if (hdr->vlan_id > ETH_VLAN_ID_MAX || hdr->pcp > ETH_VLAN_PCP_MAX || hdr->dei > 1u) {
            return ETH_ERR_VLAN;
        }
        if (out_cap < ETH_VLAN_HDR_LEN) {
            return ETH_ERR_CAPACITY;
        }
        tpid = (hdr->tpid == ETH_TYPE_QINQ_8021AD) ? ETH_TYPE_QINQ_8021AD : ETH_TYPE_VLAN_8021Q;
        tci = eth_vlan_pack_tci(hdr->pcp, hdr->dei, hdr->vlan_id);
        mem_copy(out_buf, hdr->dst, ETH_MAC_LEN);
        mem_copy(out_buf + ETH_MAC_LEN, hdr->src, ETH_MAC_LEN);
        wr_be16(out_buf + 12u, tpid);
        wr_be16(out_buf + 14u, tci);
        wr_be16(out_buf + 16u, hdr->ethertype);
        return (LONG)ETH_VLAN_HDR_LEN;
    }

    if (out_cap < ETH_HDR_LEN) {
        return ETH_ERR_CAPACITY;
    }
    mem_copy(out_buf, hdr->dst, ETH_MAC_LEN);
    mem_copy(out_buf + ETH_MAC_LEN, hdr->src, ETH_MAC_LEN);
    wr_be16(out_buf + 12u, hdr->ethertype);
    return (LONG)ETH_HDR_LEN;
}

WASM_EXPORT LONG eth_frame_build(
    const BYTE *dst_mac,
    const BYTE *src_mac,
    WORD ethertype,
    BYTE has_vlan,
    BYTE pcp,
    BYTE dei,
    WORD vid,
    const BYTE *payload,
    DWORD payload_len,
    BYTE pad_to_min,
    BYTE *out_buf,
    DWORD out_cap
) {
    eth_hdr_t h;
    LONG hdr_len;
    DWORD total;
    DWORD min_len;

    if (!dst_mac || !src_mac || !out_buf) {
        return ETH_ERR_NULL;
    }
    if (payload_len > 0u && !payload) {
        return ETH_ERR_NULL;
    }

    mem_zero(&h, (DWORD)sizeof(eth_hdr_t));
    mem_copy(h.dst, dst_mac, ETH_MAC_LEN);
    mem_copy(h.src, src_mac, ETH_MAC_LEN);
    h.ethertype = ethertype;
    h.has_vlan = has_vlan ? 1u : 0u;
    h.tpid = has_vlan ? ETH_TYPE_VLAN_8021Q : 0u;
    h.pcp = pcp;
    h.dei = dei;
    h.vlan_id = vid;

    hdr_len = eth_hdr_encode(&h, out_buf, out_cap);
    if (hdr_len < 0) {
        return hdr_len;
    }

    total = (DWORD)hdr_len + payload_len;
    if (total > out_cap) {
        return ETH_ERR_CAPACITY;
    }
    if (payload_len > 0u) {
        mem_copy(out_buf + (DWORD)hdr_len, payload, payload_len);
    }

    min_len = has_vlan ? (ETH_MIN_FRAME_LEN + ETH_VLAN_TAG_LEN) : ETH_MIN_FRAME_LEN;
    if (pad_to_min && total < min_len) {
        if (min_len > out_cap) {
            return ETH_ERR_CAPACITY;
        }
        mem_zero(out_buf + total, min_len - total);
        total = min_len;
    }

    return (LONG)total;
}

/* ============================================================================
 * RFC 826 ARP (IPv4 over Ethernet) encode / decode / frame builders
 * ============================================================================ */

WASM_EXPORT LONG arp_decode(
    const BYTE *pkt,
    DWORD len,
    arp_pkt_t *out_arp
) {
    if (!pkt || !out_arp) {
        return ETH_ERR_NULL;
    }
    if (len < ARP_PKT_LEN) {
        return ETH_ERR_SIZE;
    }

    out_arp->htype = rd_be16(pkt + 0u);
    out_arp->ptype = rd_be16(pkt + 2u);
    out_arp->hlen = pkt[4];
    out_arp->plen = pkt[5];
    out_arp->oper = rd_be16(pkt + 6u);

    if (out_arp->htype != ARP_HTYPE_ETHERNET ||
        out_arp->ptype != ARP_PTYPE_IPV4 ||
        out_arp->hlen != ETH_MAC_LEN ||
        out_arp->plen != ETH_IPV4_LEN) {
        return ETH_ERR_PROTO;
    }
    if (out_arp->oper != ARP_OPER_REQUEST &&
        out_arp->oper != ARP_OPER_REPLY &&
        out_arp->oper != ARP_OPER_RARP_REQUEST &&
        out_arp->oper != ARP_OPER_RARP_REPLY) {
        return ETH_ERR_TYPE;
    }

    mem_copy(out_arp->sha, pkt + 8u, ETH_MAC_LEN);
    mem_copy(out_arp->spa, pkt + 14u, ETH_IPV4_LEN);
    mem_copy(out_arp->tha, pkt + 18u, ETH_MAC_LEN);
    mem_copy(out_arp->tpa, pkt + 22u, ETH_IPV4_LEN);
    return (LONG)ARP_PKT_LEN;
}

WASM_EXPORT LONG arp_encode(
    const arp_pkt_t *arp,
    BYTE *out_buf,
    DWORD out_cap
) {
    if (!arp || !out_buf) {
        return ETH_ERR_NULL;
    }
    if (out_cap < ARP_PKT_LEN) {
        return ETH_ERR_CAPACITY;
    }
    if (arp->htype != ARP_HTYPE_ETHERNET ||
        arp->ptype != ARP_PTYPE_IPV4 ||
        arp->hlen != ETH_MAC_LEN ||
        arp->plen != ETH_IPV4_LEN) {
        return ETH_ERR_PROTO;
    }
    if (arp->oper != ARP_OPER_REQUEST &&
        arp->oper != ARP_OPER_REPLY &&
        arp->oper != ARP_OPER_RARP_REQUEST &&
        arp->oper != ARP_OPER_RARP_REPLY) {
        return ETH_ERR_TYPE;
    }

    wr_be16(out_buf + 0u, arp->htype);
    wr_be16(out_buf + 2u, arp->ptype);
    out_buf[4] = arp->hlen;
    out_buf[5] = arp->plen;
    wr_be16(out_buf + 6u, arp->oper);
    mem_copy(out_buf + 8u, arp->sha, ETH_MAC_LEN);
    mem_copy(out_buf + 14u, arp->spa, ETH_IPV4_LEN);
    mem_copy(out_buf + 18u, arp->tha, ETH_MAC_LEN);
    mem_copy(out_buf + 22u, arp->tpa, ETH_IPV4_LEN);
    return (LONG)ARP_PKT_LEN;
}

WASM_EXPORT LONG arp_build_request_frame(
    const BYTE *src_mac,
    const BYTE *src_ip4,
    const BYTE *target_ip4,
    BYTE has_vlan,
    WORD vid,
    BYTE *out_buf,
    DWORD out_cap
) {
    static const BYTE k_bcast[ETH_MAC_LEN] = { 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu, 0xFFu };
    BYTE pkt[ARP_PKT_LEN];
    arp_pkt_t a;

    if (!src_mac || !src_ip4 || !target_ip4 || !out_buf) {
        return ETH_ERR_NULL;
    }

    mem_zero(&a, (DWORD)sizeof(arp_pkt_t));
    a.htype = ARP_HTYPE_ETHERNET;
    a.ptype = ARP_PTYPE_IPV4;
    a.hlen = ETH_MAC_LEN;
    a.plen = ETH_IPV4_LEN;
    a.oper = ARP_OPER_REQUEST;
    mem_copy(a.sha, src_mac, ETH_MAC_LEN);
    mem_copy(a.spa, src_ip4, ETH_IPV4_LEN);
    mem_copy(a.tpa, target_ip4, ETH_IPV4_LEN);

    if (arp_encode(&a, pkt, ARP_PKT_LEN) < 0) {
        return ETH_ERR_PROTO;
    }

    return eth_frame_build(
        k_bcast, src_mac, ETH_TYPE_ARP,
        has_vlan, 0u, 0u, vid,
        pkt, ARP_PKT_LEN, 1u,
        out_buf, out_cap
    );
}

WASM_EXPORT LONG arp_build_reply_frame(
    const BYTE *src_mac,
    const BYTE *src_ip4,
    const BYTE *dst_mac,
    const BYTE *dst_ip4,
    BYTE has_vlan,
    WORD vid,
    BYTE *out_buf,
    DWORD out_cap
) {
    BYTE pkt[ARP_PKT_LEN];
    arp_pkt_t a;

    if (!src_mac || !src_ip4 || !dst_mac || !dst_ip4 || !out_buf) {
        return ETH_ERR_NULL;
    }

    mem_zero(&a, (DWORD)sizeof(arp_pkt_t));
    a.htype = ARP_HTYPE_ETHERNET;
    a.ptype = ARP_PTYPE_IPV4;
    a.hlen = ETH_MAC_LEN;
    a.plen = ETH_IPV4_LEN;
    a.oper = ARP_OPER_REPLY;
    mem_copy(a.sha, src_mac, ETH_MAC_LEN);
    mem_copy(a.spa, src_ip4, ETH_IPV4_LEN);
    mem_copy(a.tha, dst_mac, ETH_MAC_LEN);
    mem_copy(a.tpa, dst_ip4, ETH_IPV4_LEN);

    if (arp_encode(&a, pkt, ARP_PKT_LEN) < 0) {
        return ETH_ERR_PROTO;
    }

    return eth_frame_build(
        dst_mac, src_mac, ETH_TYPE_ARP,
        has_vlan, 0u, 0u, vid,
        pkt, ARP_PKT_LEN, 1u,
        out_buf, out_cap
    );
}

WASM_EXPORT LONG arp_build_gratuitous_frame(
    const BYTE *src_mac,
    const BYTE *ip4,
    BYTE has_vlan,
    WORD vid,
    BYTE *out_buf,
    DWORD out_cap
) {
    return arp_build_request_frame(src_mac, ip4, ip4, has_vlan, vid, out_buf, out_cap);
}

WASM_EXPORT LONG arp_build_probe_frame(
    const BYTE *src_mac,
    const BYTE *target_ip4,
    BYTE has_vlan,
    WORD vid,
    BYTE *out_buf,
    DWORD out_cap
) {
    static const BYTE k_zero_ip[ETH_IPV4_LEN] = { 0u, 0u, 0u, 0u };
    return arp_build_request_frame(src_mac, k_zero_ip, target_ip4, has_vlan, vid, out_buf, out_cap);
}

/* ============================================================================
 * ICMPv6 pseudo-header checksum (RFC 4443 / RFC 8200)
 * ============================================================================ */

WASM_EXPORT WORD ndp_icmpv6_checksum(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    const BYTE *icmp_msg,
    DWORD icmp_len
) {
    BYTE pseudo[40];
    DWORD sum = 0u;
    WORD saved;
    WORD csum;

    if (!src_ip6 || !dst_ip6 || !icmp_msg || icmp_len < 4u) {
        return 0u;
    }

    mem_zero(pseudo, 40u);
    mem_copy(pseudo + 0u, src_ip6, ETH_IPV6_LEN);
    mem_copy(pseudo + 16u, dst_ip6, ETH_IPV6_LEN);
    wr_be32(pseudo + 32u, icmp_len);
    pseudo[39] = ICMPV6_NEXT_HEADER;

    sum = csum_add_bytes(sum, pseudo, 40u);
    /* Sum message with checksum field treated as zero */
    saved = rd_be16(icmp_msg + 2u);
    sum = csum_add_bytes(sum, icmp_msg, icmp_len);
    sum -= (DWORD)saved;
    /* Adjust for borrow if sum wrapped below 0 (unreachable since saved <= 0xFFFF and checksum is at [2..3] inside icmp_msg) */
    csum = csum_fold(sum);
    return csum;
}

WASM_EXPORT LONG ndp_write_checksum(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    BYTE *icmp_msg,
    DWORD icmp_len
) {
    WORD csum;
    if (!src_ip6 || !dst_ip6 || !icmp_msg) {
        return ETH_ERR_NULL;
    }
    if (icmp_len < 4u) {
        return ETH_ERR_SIZE;
    }
    wr_be16(icmp_msg + 2u, 0u);
    csum = ndp_icmpv6_checksum(src_ip6, dst_ip6, icmp_msg, icmp_len);
    wr_be16(icmp_msg + 2u, csum);
    return ETH_OK;
}

WASM_EXPORT LONG ndp_verify_checksum(
    const BYTE *src_ip6,
    const BYTE *dst_ip6,
    const BYTE *icmp_msg,
    DWORD icmp_len
) {
    WORD expected;
    WORD actual;
    if (!src_ip6 || !dst_ip6 || !icmp_msg) {
        return ETH_ERR_NULL;
    }
    if (icmp_len < 4u) {
        return ETH_ERR_SIZE;
    }
    actual = rd_be16(icmp_msg + 2u);
    expected = ndp_icmpv6_checksum(src_ip6, dst_ip6, icmp_msg, icmp_len);
    return (actual == expected) ? ETH_OK : ETH_ERR_CHECKSUM;
}

/* ============================================================================
 * RFC 4861 IPv6 NDP message parsers and builders (RS / RA / NS / NA)
 * ============================================================================ */

WASM_EXPORT LONG ndp_hdr_len_for_type(BYTE type) {
    switch (type) {
        case NDP_TYPE_RS: return (LONG)NDP_RS_HDR_LEN;
        case NDP_TYPE_RA: return (LONG)NDP_RA_HDR_LEN;
        case NDP_TYPE_NS: return (LONG)NDP_NS_HDR_LEN;
        case NDP_TYPE_NA: return (LONG)NDP_NA_HDR_LEN;
        default:          return ETH_ERR_TYPE;
    }
}

WASM_EXPORT LONG ndp_parse_rs(
    const BYTE *msg,
    DWORD len,
    ndp_rs_t *out_rs
) {
    if (!msg || !out_rs) {
        return ETH_ERR_NULL;
    }
    if (len < NDP_RS_HDR_LEN) {
        return ETH_ERR_SIZE;
    }
    if (msg[0] != NDP_TYPE_RS) {
        return ETH_ERR_TYPE;
    }
    if (msg[1] != 0u) {
        return ETH_ERR_CODE;
    }
    out_rs->type = msg[0];
    out_rs->code = msg[1];
    out_rs->checksum = rd_be16(msg + 2u);
    out_rs->reserved = rd_be32(msg + 4u);
    return (LONG)NDP_RS_HDR_LEN;
}

WASM_EXPORT LONG ndp_parse_ra(
    const BYTE *msg,
    DWORD len,
    ndp_ra_t *out_ra
) {
    if (!msg || !out_ra) {
        return ETH_ERR_NULL;
    }
    if (len < NDP_RA_HDR_LEN) {
        return ETH_ERR_SIZE;
    }
    if (msg[0] != NDP_TYPE_RA) {
        return ETH_ERR_TYPE;
    }
    if (msg[1] != 0u) {
        return ETH_ERR_CODE;
    }
    out_ra->type = msg[0];
    out_ra->code = msg[1];
    out_ra->checksum = rd_be16(msg + 2u);
    out_ra->cur_hop_limit = msg[4];
    out_ra->flags = msg[5];
    out_ra->router_lifetime = rd_be16(msg + 6u);
    out_ra->reachable_time = rd_be32(msg + 8u);
    out_ra->retrans_timer = rd_be32(msg + 12u);
    return (LONG)NDP_RA_HDR_LEN;
}

WASM_EXPORT LONG ndp_parse_ns(
    const BYTE *msg,
    DWORD len,
    ndp_ns_t *out_ns
) {
    if (!msg || !out_ns) {
        return ETH_ERR_NULL;
    }
    if (len < NDP_NS_HDR_LEN) {
        return ETH_ERR_SIZE;
    }
    if (msg[0] != NDP_TYPE_NS) {
        return ETH_ERR_TYPE;
    }
    if (msg[1] != 0u) {
        return ETH_ERR_CODE;
    }
    out_ns->type = msg[0];
    out_ns->code = msg[1];
    out_ns->checksum = rd_be16(msg + 2u);
    out_ns->reserved = rd_be32(msg + 4u);
    mem_copy(out_ns->target, msg + 8u, ETH_IPV6_LEN);
    return (LONG)NDP_NS_HDR_LEN;
}

WASM_EXPORT LONG ndp_parse_na(
    const BYTE *msg,
    DWORD len,
    ndp_na_t *out_na
) {
    if (!msg || !out_na) {
        return ETH_ERR_NULL;
    }
    if (len < NDP_NA_HDR_LEN) {
        return ETH_ERR_SIZE;
    }
    if (msg[0] != NDP_TYPE_NA) {
        return ETH_ERR_TYPE;
    }
    if (msg[1] != 0u) {
        return ETH_ERR_CODE;
    }
    out_na->type = msg[0];
    out_na->code = msg[1];
    out_na->checksum = rd_be16(msg + 2u);
    out_na->flags = msg[4];
    out_na->reserved[0] = msg[5];
    out_na->reserved[1] = msg[6];
    out_na->reserved[2] = msg[7];
    mem_copy(out_na->target, msg + 8u, ETH_IPV6_LEN);
    return (LONG)NDP_NA_HDR_LEN;
}

WASM_EXPORT LONG ndp_build_rs(BYTE *out_buf, DWORD out_cap) {
    if (!out_buf) {
        return ETH_ERR_NULL;
    }
    if (out_cap < NDP_RS_HDR_LEN) {
        return ETH_ERR_CAPACITY;
    }
    mem_zero(out_buf, NDP_RS_HDR_LEN);
    out_buf[0] = NDP_TYPE_RS;
    out_buf[1] = 0u;
    return (LONG)NDP_RS_HDR_LEN;
}

WASM_EXPORT LONG ndp_build_ra(
    BYTE cur_hop_limit,
    BYTE flags,
    WORD router_lifetime,
    DWORD reachable_time,
    DWORD retrans_timer,
    BYTE *out_buf,
    DWORD out_cap
) {
    if (!out_buf) {
        return ETH_ERR_NULL;
    }
    if (out_cap < NDP_RA_HDR_LEN) {
        return ETH_ERR_CAPACITY;
    }
    mem_zero(out_buf, NDP_RA_HDR_LEN);
    out_buf[0] = NDP_TYPE_RA;
    out_buf[1] = 0u;
    out_buf[4] = cur_hop_limit;
    out_buf[5] = flags;
    wr_be16(out_buf + 6u, router_lifetime);
    wr_be32(out_buf + 8u, reachable_time);
    wr_be32(out_buf + 12u, retrans_timer);
    return (LONG)NDP_RA_HDR_LEN;
}

WASM_EXPORT LONG ndp_build_ns(
    const BYTE *target_ip6,
    BYTE *out_buf,
    DWORD out_cap
) {
    if (!target_ip6 || !out_buf) {
        return ETH_ERR_NULL;
    }
    if (out_cap < NDP_NS_HDR_LEN) {
        return ETH_ERR_CAPACITY;
    }
    mem_zero(out_buf, NDP_NS_HDR_LEN);
    out_buf[0] = NDP_TYPE_NS;
    out_buf[1] = 0u;
    mem_copy(out_buf + 8u, target_ip6, ETH_IPV6_LEN);
    return (LONG)NDP_NS_HDR_LEN;
}

WASM_EXPORT LONG ndp_build_na(
    BYTE flags,
    const BYTE *target_ip6,
    BYTE *out_buf,
    DWORD out_cap
) {
    if (!target_ip6 || !out_buf) {
        return ETH_ERR_NULL;
    }
    if (out_cap < NDP_NA_HDR_LEN) {
        return ETH_ERR_CAPACITY;
    }
    mem_zero(out_buf, NDP_NA_HDR_LEN);
    out_buf[0] = NDP_TYPE_NA;
    out_buf[1] = 0u;
    out_buf[4] = (BYTE)(flags & (NDP_NA_FLAG_R | NDP_NA_FLAG_S | NDP_NA_FLAG_O));
    mem_copy(out_buf + 8u, target_ip6, ETH_IPV6_LEN);
    return (LONG)NDP_NA_HDR_LEN;
}

/* ============================================================================
 * RFC 4861 NDP options walker and builders
 * ============================================================================ */

WASM_EXPORT LONG ndp_opt_walk_init(
    const BYTE *msg,
    DWORD msg_len,
    ndp_opt_walker_t *walker
) {
    LONG hdr_len;
    if (!msg || !walker) {
        return ETH_ERR_NULL;
    }
    if (msg_len < 4u) {
        return ETH_ERR_SIZE;
    }
    hdr_len = ndp_hdr_len_for_type(msg[0]);
    if (hdr_len < 0) {
        return hdr_len;
    }
    if (msg_len < (DWORD)hdr_len) {
        return ETH_ERR_SIZE;
    }
    walker->buf = msg;
    walker->len = msg_len;
    walker->offset = (DWORD)hdr_len;
    return ETH_OK;
}

WASM_EXPORT LONG ndp_opt_walk_next(
    ndp_opt_walker_t *walker,
    ndp_opt_view_t *out_opt
) {
    BYTE type;
    BYTE len_units;
    DWORD byte_len;

    if (!walker || !walker->buf || !out_opt) {
        return ETH_ERR_NULL;
    }
    if (walker->offset >= walker->len) {
        return 0; /* end of options */
    }
    if (walker->len - walker->offset < 2u) {
        return ETH_ERR_OPT_LEN;
    }

    type = walker->buf[walker->offset];
    len_units = walker->buf[walker->offset + 1u];
    if (len_units == 0u) {
        /* RFC 4861 Section 4.6: length == 0 is invalid and must be rejected */
        return ETH_ERR_OPT_LEN;
    }
    byte_len = (DWORD)len_units * NDP_OPT_UNIT;
    if (byte_len > walker->len - walker->offset) {
        return ETH_ERR_OPT_LEN;
    }

    out_opt->type = type;
    out_opt->len_units = len_units;
    out_opt->byte_len = (WORD)byte_len;
    out_opt->offset = walker->offset;
    out_opt->payload_offset = walker->offset + 2u;
    out_opt->payload_len = byte_len - 2u;

    walker->offset += byte_len;
    return 1;
}

WASM_EXPORT LONG ndp_opt_find(
    const BYTE *msg,
    DWORD msg_len,
    BYTE target_type,
    ndp_opt_view_t *out_opt
) {
    ndp_opt_walker_t w;
    LONG rc = ndp_opt_walk_init(msg, msg_len, &w);
    if (rc < 0) {
        return rc;
    }
    for (;;) {
        rc = ndp_opt_walk_next(&w, out_opt);
        if (rc <= 0) {
            return (rc == 0) ? ETH_ERR_NOT_FOUND : rc;
        }
        if (out_opt->type == target_type) {
            return ETH_OK;
        }
    }
}

WASM_EXPORT LONG ndp_opt_parse_llao(
    const BYTE *msg,
    const ndp_opt_view_t *opt,
    BYTE *out_mac
) {
    if (!msg || !opt || !out_mac) {
        return ETH_ERR_NULL;
    }
    if (opt->type != NDP_OPT_SLLAO && opt->type != NDP_OPT_TLLAO) {
        return ETH_ERR_TYPE;
    }
    if (opt->byte_len != NDP_OPT_LLAO_LEN || opt->payload_len < ETH_MAC_LEN) {
        return ETH_ERR_OPT_LEN;
    }
    mem_copy(out_mac, msg + opt->payload_offset, ETH_MAC_LEN);
    return ETH_OK;
}

WASM_EXPORT LONG ndp_opt_parse_prefix_info(
    const BYTE *msg,
    const ndp_opt_view_t *opt,
    ndp_prefix_info_t *out_pi
) {
    const BYTE *p;
    if (!msg || !opt || !out_pi) {
        return ETH_ERR_NULL;
    }
    if (opt->type != NDP_OPT_PREFIX_INFO) {
        return ETH_ERR_TYPE;
    }
    if (opt->byte_len != NDP_OPT_PREFIX_LEN) {
        return ETH_ERR_OPT_LEN;
    }
    p = msg + opt->offset;
    out_pi->prefix_len = p[2];
    out_pi->flags = p[3];
    out_pi->reserved1 = 0u;
    out_pi->valid_lifetime = rd_be32(p + 4u);
    out_pi->preferred_lifetime = rd_be32(p + 8u);
    out_pi->reserved2 = rd_be32(p + 12u);
    mem_copy(out_pi->prefix, p + 16u, ETH_IPV6_LEN);
    return ETH_OK;
}

WASM_EXPORT LONG ndp_opt_parse_mtu(
    const BYTE *msg,
    const ndp_opt_view_t *opt,
    DWORD *out_mtu
) {
    if (!msg || !opt || !out_mtu) {
        return ETH_ERR_NULL;
    }
    if (opt->type != NDP_OPT_MTU) {
        return ETH_ERR_TYPE;
    }
    if (opt->byte_len != NDP_OPT_MTU_LEN) {
        return ETH_ERR_OPT_LEN;
    }
    *out_mtu = rd_be32(msg + opt->offset + 4u);
    return ETH_OK;
}

WASM_EXPORT LONG ndp_opt_append_llao(
    BYTE *msg,
    DWORD cur_len,
    DWORD cap,
    BYTE opt_type,
    const BYTE *mac
) {
    if (!msg || !mac) {
        return ETH_ERR_NULL;
    }
    if (opt_type != NDP_OPT_SLLAO && opt_type != NDP_OPT_TLLAO) {
        return ETH_ERR_TYPE;
    }
    if (cap < cur_len || cap - cur_len < NDP_OPT_LLAO_LEN) {
        return ETH_ERR_CAPACITY;
    }
    msg[cur_len + 0u] = opt_type;
    msg[cur_len + 1u] = 1u; /* 1 * 8 = 8 bytes */
    mem_copy(msg + cur_len + 2u, mac, ETH_MAC_LEN);
    return (LONG)(cur_len + NDP_OPT_LLAO_LEN);
}

WASM_EXPORT LONG ndp_opt_append_prefix_info(
    BYTE *msg,
    DWORD cur_len,
    DWORD cap,
    BYTE prefix_len,
    BYTE flags,
    DWORD valid_lifetime,
    DWORD preferred_lifetime,
    const BYTE *prefix_ip6
) {
    BYTE *p;
    if (!msg || !prefix_ip6) {
        return ETH_ERR_NULL;
    }
    if (cap < cur_len || cap - cur_len < NDP_OPT_PREFIX_LEN) {
        return ETH_ERR_CAPACITY;
    }
    p = msg + cur_len;
    mem_zero(p, NDP_OPT_PREFIX_LEN);
    p[0] = NDP_OPT_PREFIX_INFO;
    p[1] = 4u; /* 4 * 8 = 32 bytes */
    p[2] = prefix_len;
    p[3] = (BYTE)(flags & (NDP_PIO_FLAG_L | NDP_PIO_FLAG_A));
    wr_be32(p + 4u, valid_lifetime);
    wr_be32(p + 8u, preferred_lifetime);
    mem_copy(p + 16u, prefix_ip6, ETH_IPV6_LEN);
    return (LONG)(cur_len + NDP_OPT_PREFIX_LEN);
}

WASM_EXPORT LONG ndp_opt_append_redirected_hdr(
    BYTE *msg,
    DWORD cur_len,
    DWORD cap,
    const BYTE *ip_pkt,
    DWORD ip_pkt_len
) {
    DWORD total_opt;
    DWORD padded_data;
    BYTE *p;

    if (!msg || (ip_pkt_len > 0u && !ip_pkt)) {
        return ETH_ERR_NULL;
    }
    /* Header is 8 bytes (type + len + 6 reserved), data padded up to 8-byte boundary */
    padded_data = (ip_pkt_len + 7u) & ~7u;
    total_opt = NDP_OPT_UNIT + padded_data;
    if (total_opt / NDP_OPT_UNIT > 255u) {
        return ETH_ERR_OPT_LEN;
    }
    if (cap < cur_len || cap - cur_len < total_opt) {
        return ETH_ERR_CAPACITY;
    }
    p = msg + cur_len;
    mem_zero(p, total_opt);
    p[0] = NDP_OPT_REDIRECTED_HDR;
    p[1] = (BYTE)(total_opt / NDP_OPT_UNIT);
    if (ip_pkt_len > 0u) {
        mem_copy(p + NDP_OPT_UNIT, ip_pkt, ip_pkt_len);
    }
    return (LONG)(cur_len + total_opt);
}

WASM_EXPORT LONG ndp_opt_append_mtu(
    BYTE *msg,
    DWORD cur_len,
    DWORD cap,
    DWORD mtu
) {
    BYTE *p;
    if (!msg) {
        return ETH_ERR_NULL;
    }
    if (cap < cur_len || cap - cur_len < NDP_OPT_MTU_LEN) {
        return ETH_ERR_CAPACITY;
    }
    p = msg + cur_len;
    mem_zero(p, NDP_OPT_MTU_LEN);
    p[0] = NDP_OPT_MTU;
    p[1] = 1u; /* 1 * 8 = 8 bytes */
    wr_be32(p + 4u, mtu);
    return (LONG)(cur_len + NDP_OPT_MTU_LEN);
}

/* ============================================================================
 * Static 64-entry IPv4 / IPv6 Neighbor Cache
 * ============================================================================ */

WASM_EXPORT void nc_clear(void) {
    mem_zero(g_nc, (DWORD)sizeof(g_nc));
}

WASM_EXPORT DWORD nc_count(void) {
    DWORD i;
    DWORD n = 0u;
    for (i = 0u; i < NC_CAPACITY; ++i) {
        if (g_nc[i].used) {
            ++n;
        }
    }
    return n;
}

WASM_EXPORT DWORD nc_expire(DWORD now_ms) {
    DWORD i;
    DWORD removed = 0u;
    for (i = 0u; i < NC_CAPACITY; ++i) {
        if (g_nc[i].used && g_nc[i].state != NC_STATE_PERMANENT) {
            if (time_expired(now_ms, g_nc[i].expires_ms)) {
                mem_zero(&g_nc[i], (DWORD)sizeof(nc_entry_t));
                ++removed;
            }
        }
    }
    return removed;
}

INTERNAL LONG nc_find_slot(BYTE family, const BYTE *ip_key, WORD vlan_id) {
    DWORD i;
    DWORD key_len = (family == NC_FAMILY_IPV4) ? ETH_IPV4_LEN : ETH_IPV6_LEN;
    for (i = 0u; i < NC_CAPACITY; ++i) {
        if (g_nc[i].used &&
            g_nc[i].family == family &&
            g_nc[i].vlan_id == vlan_id &&
            mem_eq(g_nc[i].ip, ip_key, key_len)) {
            return (LONG)i;
        }
    }
    return -1;
}

INTERNAL LONG nc_alloc_slot(DWORD now_ms) {
    DWORD i;
    LONG oldest = -1;
    DWORD oldest_age = 0u;

    for (i = 0u; i < NC_CAPACITY; ++i) {
        if (!g_nc[i].used) {
            return (LONG)i;
        }
    }

    /* Try expiring dead entries first */
    (void)nc_expire(now_ms);
    for (i = 0u; i < NC_CAPACITY; ++i) {
        if (!g_nc[i].used) {
            return (LONG)i;
        }
    }

    /* Evict oldest non-permanent entry */
    for (i = 0u; i < NC_CAPACITY; ++i) {
        if (g_nc[i].state == NC_STATE_PERMANENT) {
            continue;
        }
        DWORD age = now_ms - g_nc[i].updated_ms;
        if (oldest < 0 || age >= oldest_age) {
            oldest = (LONG)i;
            oldest_age = age;
        }
    }
    return oldest;
}

INTERNAL LONG nc_insert_impl(
    BYTE family,
    const BYTE *ip_ptr,
    const BYTE *mac_ptr,
    WORD vlan_id,
    BYTE state,
    BYTE is_router,
    DWORD ttl_ms,
    DWORD now_ms
) {
    BYTE key[ETH_IPV6_LEN];
    DWORD key_len;
    LONG idx;
    nc_entry_t *e;

    if (!ip_ptr) {
        return ETH_ERR_NULL;
    }
    if (family != NC_FAMILY_IPV4 && family != NC_FAMILY_IPV6) {
        return ETH_ERR_FAMILY;
    }
    if (vlan_id > ETH_VLAN_ID_MAX) {
        return ETH_ERR_VLAN;
    }

    key_len = (family == NC_FAMILY_IPV4) ? ETH_IPV4_LEN : ETH_IPV6_LEN;
    mem_zero(key, ETH_IPV6_LEN);
    mem_copy(key, ip_ptr, key_len);

    idx = nc_find_slot(family, key, vlan_id);
    if (idx < 0) {
        idx = nc_alloc_slot(now_ms);
        if (idx < 0) {
            return ETH_ERR_FULL;
        }
        mem_zero(&g_nc[idx], (DWORD)sizeof(nc_entry_t));
        g_nc[idx].used = 1u;
        g_nc[idx].family = family;
        g_nc[idx].vlan_id = vlan_id;
        g_nc[idx].created_ms = now_ms;
        mem_copy(g_nc[idx].ip, key, ETH_IPV6_LEN);
    }

    e = &g_nc[idx];
    e->state = state;
    e->is_router = is_router ? 1u : 0u;
    if (mac_ptr) {
        mem_copy(e->mac, mac_ptr, ETH_MAC_LEN);
    } else {
        mem_zero(e->mac, ETH_MAC_LEN);
    }
    e->updated_ms = now_ms;
    e->expires_ms = (state == NC_STATE_PERMANENT) ? 0u : (now_ms + ttl_ms);
    return idx;
}

WASM_EXPORT LONG nc_insert_v4(
    const BYTE *ip4,
    const BYTE *mac,
    WORD vlan_id,
    BYTE state,
    DWORD ttl_ms,
    DWORD now_ms
) {
    return nc_insert_impl(NC_FAMILY_IPV4, ip4, mac, vlan_id, state, 0u, ttl_ms, now_ms);
}

WASM_EXPORT LONG nc_insert_v6(
    const BYTE *ip6,
    const BYTE *mac,
    WORD vlan_id,
    BYTE state,
    BYTE is_router,
    DWORD ttl_ms,
    DWORD now_ms
) {
    return nc_insert_impl(NC_FAMILY_IPV6, ip6, mac, vlan_id, state, is_router, ttl_ms, now_ms);
}

INTERNAL LONG nc_lookup_impl(
    BYTE family,
    const BYTE *ip_ptr,
    WORD vlan_id,
    DWORD now_ms,
    BYTE *out_mac
) {
    LONG idx;
    nc_entry_t *e;

    if (!ip_ptr) {
        return ETH_ERR_NULL;
    }
    idx = nc_find_slot(family, ip_ptr, vlan_id);
    if (idx < 0) {
        return ETH_ERR_NOT_FOUND;
    }
    e = &g_nc[idx];
    if (e->state != NC_STATE_PERMANENT && time_expired(now_ms, e->expires_ms)) {
        mem_zero(e, (DWORD)sizeof(nc_entry_t));
        return ETH_ERR_NOT_FOUND;
    }
    if (out_mac) {
        mem_copy(out_mac, e->mac, ETH_MAC_LEN);
    }
    return idx;
}

WASM_EXPORT LONG nc_lookup_v4(
    const BYTE *ip4,
    WORD vlan_id,
    DWORD now_ms,
    BYTE *out_mac
) {
    return nc_lookup_impl(NC_FAMILY_IPV4, ip4, vlan_id, now_ms, out_mac);
}

WASM_EXPORT LONG nc_lookup_v6(
    const BYTE *ip6,
    WORD vlan_id,
    DWORD now_ms,
    BYTE *out_mac
) {
    return nc_lookup_impl(NC_FAMILY_IPV6, ip6, vlan_id, now_ms, out_mac);
}

WASM_EXPORT LONG nc_remove_v4(const BYTE *ip4, WORD vlan_id) {
    LONG idx;
    if (!ip4) {
        return ETH_ERR_NULL;
    }
    idx = nc_find_slot(NC_FAMILY_IPV4, ip4, vlan_id);
    if (idx < 0) {
        return ETH_ERR_NOT_FOUND;
    }
    mem_zero(&g_nc[idx], (DWORD)sizeof(nc_entry_t));
    return ETH_OK;
}

WASM_EXPORT LONG nc_remove_v6(const BYTE *ip6, WORD vlan_id) {
    LONG idx;
    if (!ip6) {
        return ETH_ERR_NULL;
    }
    idx = nc_find_slot(NC_FAMILY_IPV6, ip6, vlan_id);
    if (idx < 0) {
        return ETH_ERR_NOT_FOUND;
    }
    mem_zero(&g_nc[idx], (DWORD)sizeof(nc_entry_t));
    return ETH_OK;
}

WASM_EXPORT LONG nc_get_entry(DWORD index, nc_entry_t *out_entry) {
    if (!out_entry) {
        return ETH_ERR_NULL;
    }
    if (index >= NC_CAPACITY) {
        return ETH_ERR_INDEX;
    }
    mem_copy(out_entry, &g_nc[index], (DWORD)sizeof(nc_entry_t));
    return ETH_OK;
}

WASM_EXPORT LONG nc_learn_from_arp(
    const BYTE *arp_buf,
    DWORD arp_len,
    WORD vlan_id,
    DWORD ttl_ms,
    DWORD now_ms
) {
    arp_pkt_t a;
    LONG rc;
    static const BYTE k_zero_ip[ETH_IPV4_LEN] = { 0u, 0u, 0u, 0u };

    rc = arp_decode(arp_buf, arp_len, &a);
    if (rc < 0) {
        return rc;
    }
    /* Do not cache ARP probes with sender IP 0.0.0.0 */
    if (mem_eq(a.spa, k_zero_ip, ETH_IPV4_LEN)) {
        return ETH_OK;
    }
    if (mac_is_all(a.sha, 0x00u) || (a.sha[0] & 0x01u) != 0u) {
        return ETH_ERR_FORMAT;
    }
    return nc_insert_v4(a.spa, a.sha, vlan_id, NC_STATE_REACHABLE, ttl_ms, now_ms);
}

WASM_EXPORT LONG nc_learn_from_ndp(
    const BYTE *src_ip6,
    const BYTE *ndp_msg,
    DWORD ndp_len,
    WORD vlan_id,
    DWORD ttl_ms,
    DWORD now_ms
) {
    ndp_opt_view_t opt;
    BYTE mac[ETH_MAC_LEN];
    LONG rc;

    if (!src_ip6 || !ndp_msg) {
        return ETH_ERR_NULL;
    }
    if (ndp_len < 4u) {
        return ETH_ERR_SIZE;
    }

    if (ndp_msg[0] == NDP_TYPE_NS) {
        ndp_ns_t ns;
        rc = ndp_parse_ns(ndp_msg, ndp_len, &ns);
        if (rc < 0) {
            return rc;
        }
        rc = ndp_opt_find(ndp_msg, ndp_len, NDP_OPT_SLLAO, &opt);
        if (rc < 0) {
            return rc;
        }
        rc = ndp_opt_parse_llao(ndp_msg, &opt, mac);
        if (rc < 0) {
            return rc;
        }
        return nc_insert_v6(src_ip6, mac, vlan_id, NC_STATE_STALE, 0u, ttl_ms, now_ms);
    }

    if (ndp_msg[0] == NDP_TYPE_NA) {
        ndp_na_t na;
        BYTE is_router;
        BYTE state;
        rc = ndp_parse_na(ndp_msg, ndp_len, &na);
        if (rc < 0) {
            return rc;
        }
        is_router = (na.flags & NDP_NA_FLAG_R) ? 1u : 0u;
        state = (na.flags & NDP_NA_FLAG_S) ? NC_STATE_REACHABLE : NC_STATE_STALE;
        rc = ndp_opt_find(ndp_msg, ndp_len, NDP_OPT_TLLAO, &opt);
        if (rc < 0) {
            return rc;
        }
        rc = ndp_opt_parse_llao(ndp_msg, &opt, mac);
        if (rc < 0) {
            return rc;
        }
        return nc_insert_v6(na.target, mac, vlan_id, state, is_router, ttl_ms, now_ms);
    }

    if (ndp_msg[0] == NDP_TYPE_RA) {
        ndp_ra_t ra;
        rc = ndp_parse_ra(ndp_msg, ndp_len, &ra);
        if (rc < 0) {
            return rc;
        }
        rc = ndp_opt_find(ndp_msg, ndp_len, NDP_OPT_SLLAO, &opt);
        if (rc < 0) {
            return rc;
        }
        rc = ndp_opt_parse_llao(ndp_msg, &opt, mac);
        if (rc < 0) {
            return rc;
        }
        return nc_insert_v6(src_ip6, mac, vlan_id, NC_STATE_STALE, 1u, ttl_ms, now_ms);
    }

    return ETH_ERR_TYPE;
}
