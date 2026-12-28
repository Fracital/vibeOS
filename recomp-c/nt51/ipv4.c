/*
 * NT 5.1 (Windows XP) tcpip.sys IPv4 core ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/inc/ip.h:
 *       IPHeader, NULL_IP_ADDR, IP_LOOPBACK_ADDR, CLASSD_ADDR
 *   - net/tcpip/driver/ipv4/ipdef.h:
 *       CLASSA_ADDR, CLASSB_ADDR, CLASSC_ADDR, CLASSE_ADDR,
 *       CLASSA_MASK..CLASSE_MASK, MCAST_DEST, IP_OPT_COPIED,
 *       IP_OPT_TYPE..IP_OPT_DATA, MIN_RT_PTR, MIN_TS_PTR,
 *       OPT_SSRR..OPT_ROUTER_ALERT, ROUTER_ALERT_SIZE, MAX_OPT_SIZE,
 *       MAX_HDR_SIZE, MAX_TOTAL_LENGTH, MAX_DATA_LENGTH, DEFAULT_VERLEN,
 *       IP_VERSION, IP_VER_FLAG, IP_RSVD_FLAG, IP_DF_FLAG, IP_MF_FLAG,
 *       IP_OFFSET_MASK, ReassemblyHeader, RABufDesc, OptIndex
 *   - net/tcpip/driver/ipv4/iprcv.c:
 *       ParseRcvdOptions, CheckLocalOptions, ReassembleFragment, FindRH
 *   - net/tcpip/driver/ipv4/ipxmit.c:
 *       IPFragment, CopyOptions, fragment offset/MF/DF math
 *   - net/tcpip/driver/ipv4/arpdef.h and net/tcpip/driver/ipv4/arp.c:
 *       ARP_TABLE_SIZE, ARP_HASH, ARP_RESOLVING_LOCAL,
 *       ARP_RESOLVING_GLOBAL, ARP_GOOD, ARP_BAD, ARP_802_ADDR_LENGTH,
 *       ALWAYS_VALID, ARP_MIN_VALID_TIMEOUT
 *   - net/tcpip/driver/ipv4/iproute.c:
 *       Longest-prefix match route lookup with metric tie-breaking
 *   - public/sdk/inc/ipexport.h:
 *       IP_OPT_EOL, IP_OPT_NOP, IP_OPT_SECURITY, IP_OPT_LSRR,
 *       IP_OPT_SSRR, IP_OPT_RR, IP_OPT_TS, IP_OPT_SID,
 *       IP_OPT_ROUTER_ALERT, IP_STATUS codes
 *   - RFC 791 (IPv4), RFC 1071 (checksum), RFC 1624 (incremental update)
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit exported parameters use BYTE (uint8_t) to avoid wasm32
 * signed-char sign extension mismatches when called from JS.
 * All IPv4 addresses (IPAddr) are 32-bit network byte order in memory
 * (octet 0 in bits 0..7 on little-endian wasm32), matching NT 5.1.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t IPAddr;
typedef uint32_t IPMask;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- IPv4 protocol constants (ipdef.h, ip.h, ipexport.h) ---- */

#define IPV4_VERSION_NUM        4u
#define IP_VERSION              0x40u
#define IP_VER_FLAG             0xF0u
#define DEFAULT_VERLEN          0x45u

#define IPV4_MIN_HDR_SIZE       20u
#define MAX_OPT_SIZE            40u
#define MAX_HDR_SIZE            (IPV4_MIN_HDR_SIZE + MAX_OPT_SIZE)
#define MAX_TOTAL_LENGTH        0xFFFFu
#define MAX_DATA_LENGTH         (MAX_TOTAL_LENGTH - IPV4_MIN_HDR_SIZE)

/* Flags in host-order 3-bit field (bit 2=RSVD, bit 1=DF, bit 0=MF) */
#define IPV4_FLAG_RSVD          0x4u
#define IPV4_FLAG_DF            0x2u
#define IPV4_FLAG_MF            0x1u

/* Network-order masks for iph_offset (little-endian uint16_t, per ipdef.h) */
#define IP_RSVD_FLAG_NET        0x0080u
#define IP_DF_FLAG_NET          0x0040u
#define IP_MF_FLAG_NET          0x0020u
#define IP_OFFSET_MASK_NET      ((uint16_t)(~0x00E0u))

/* Option constants (ipexport.h, ipdef.h) */
#define IP_OPT_EOL              0u
#define IP_OPT_NOP              1u
#define IP_OPT_SECURITY         0x82u
#define IP_OPT_LSRR             0x83u
#define IP_OPT_SSRR             0x89u
#define IP_OPT_RR               0x07u
#define IP_OPT_TS               0x44u
#define IP_OPT_SID              0x88u
#define IP_OPT_ROUTER_ALERT     0x94u

#define IP_OPT_COPIED           0x80u
#define IP_OPT_TYPE             0u
#define IP_OPT_LENGTH           1u
#define IP_OPT_DATA             2u
#define MIN_RT_PTR              4u
#define MIN_TS_PTR              5u
#define ROUTER_ALERT_SIZE       4u

/* Class masks (ipdef.h, network byte order on little-endian) */
#define CLASSA_MASK             0x000000FFu
#define CLASSB_MASK             0x0000FFFFu
#define CLASSC_MASK             0x00FFFFFFu
#define CLASSD_MASK             0x000000F0u
#define CLASSE_MASK             0xFFFFFFFFu

/* Return / error codes */
#define IPV4_OK                 0
#define IPV4_ERR_INVALID_ARG   -1
#define IPV4_ERR_TOO_SHORT     -2
#define IPV4_ERR_BAD_VERSION   -3
#define IPV4_ERR_BAD_IHL       -4
#define IPV4_ERR_BAD_LENGTH    -5
#define IPV4_ERR_BAD_CHECKSUM  -6
#define IPV4_ERR_DF_SET        -7
#define IPV4_ERR_BUF_TOO_SMALL -8
#define IPV4_ERR_NO_SPACE      -9
#define IPV4_ERR_BAD_MASK      -10
#define IPV4_ERR_BAD_OPT       -11
#define IPV4_ERR_OVERLAP       -12
#define IPV4_ERR_EXPIRED       -13
#define IPV4_ERR_NOT_FOUND     -14

/* Reassembly pool sizing */
#define REASS_MAX_HEADERS       16u
#define REASS_MAX_HOLES         16u
#define REASS_MAX_DATA          8192u
#define REASS_DEFAULT_TTL       60u
#define REASS_MAX_OVERLAPS      32u

/* ARP pool sizing and states (arpdef.h) */
#define ARP_TABLE_SIZE          64u
#define ARP_RESOLVING_LOCAL     0u
#define ARP_RESOLVING_GLOBAL    1u
#define ARP_GOOD                2u
#define ARP_BAD                 3u
#define ARP_MAX_HW_ADDR         16u
#define ARP_802_ADDR_LENGTH     6u
#define ALWAYS_VALID            0xFFFFFFFFu
#define ARP_DEFAULT_VALID_SEC   600u

/* Route table sizing */
#define ROUTE_TABLE_SIZE        64u

/* Stats indices (matching NT 5.1 IPSInfo subset) */
#define STAT_IN_RECEIVES        0u
#define STAT_IN_HDR_ERRORS      1u
#define STAT_IN_ADDR_ERRORS     2u
#define STAT_REASM_REQDS        3u
#define STAT_REASM_OKS          4u
#define STAT_REASM_FAILS        5u
#define STAT_FRAG_OKS           6u
#define STAT_FRAG_FAILS         7u
#define STAT_FRAG_CREATES       8u
#define STAT_OUT_REQUESTS       9u
#define STAT_COUNT              10u

/* Scratch buffer size for JS interop */
#define SCRATCH_SIZE            4096u

/* ---- Internal freestanding memory helpers ---- */

static void ipv4_memzero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void ipv4_memcopy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

static uint16_t read_be16(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void write_be16(BYTE *p, uint16_t v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static uint32_t read_le32(const BYTE *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* ---- Static state pools ---- */

typedef struct {
    uint16_t first;
    uint16_t last;
    BYTE     used;
    BYTE     pad[3];
} ReassHole;

typedef struct {
    BYTE      active;
    BYTE      protocol;
    BYTE      ttl;
    BYTE      got_last;
    IPAddr    src;
    IPAddr    dst;
    uint16_t  id;
    uint16_t  hdr_len;
    uint16_t  data_size;
    uint16_t  data_rcvd;
    uint16_t  num_overlaps;
    uint16_t  pad;
    BYTE      header[MAX_HDR_SIZE];
    BYTE      data[REASS_MAX_DATA];
    ReassHole holes[REASS_MAX_HOLES];
} ReassEntry;

typedef struct {
    BYTE     used;
    BYTE     state;
    BYTE     mac_len;
    BYTE     pad;
    IPAddr   ip;
    uint32_t ttl_sec;
    BYTE     mac[ARP_MAX_HW_ADDR];
} ArpEntry;

typedef struct {
    BYTE     used;
    BYTE     prefix_len;
    BYTE     pad[2];
    IPAddr   dest;
    IPMask   mask;
    IPAddr   next_hop;
    uint32_t if_index;
    uint32_t metric;
} RouteEntry;

static BYTE       g_scratch[SCRATCH_SIZE];
static uint32_t   g_stats[STAT_COUNT];
static uint16_t   g_next_id = 1u;
static ReassEntry g_reass[REASS_MAX_HEADERS];
static ArpEntry   g_arp[ARP_TABLE_SIZE];
static RouteEntry g_routes[ROUTE_TABLE_SIZE];

/* ---- Endian conversions ---- */

WASM_EXPORT uint16_t ipv4_htons(uint16_t v) {
    return (uint16_t)((v >> 8) | (v << 8));
}

WASM_EXPORT uint16_t ipv4_ntohs(uint16_t v) {
    return (uint16_t)((v >> 8) | (v << 8));
}

WASM_EXPORT uint32_t ipv4_htonl(uint32_t v) {
    return ((v & 0x000000FFu) << 24) |
           ((v & 0x0000FF00u) << 8)  |
           ((v & 0x00FF0000u) >> 8)  |
           ((v & 0xFF000000u) >> 24);
}

WASM_EXPORT uint32_t ipv4_ntohl(uint32_t v) {
    return ipv4_htonl(v);
}

/* ---- Scratch, stats, ID, reset ---- */

WASM_EXPORT BYTE *ipv4_get_scratch(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t ipv4_get_scratch_size(void) {
    return SCRATCH_SIZE;
}

WASM_EXPORT uint16_t ipv4_next_id(void) {
    uint16_t id = g_next_id;
    g_next_id = (uint16_t)(g_next_id + 1u);
    if (g_next_id == 0u) {
        g_next_id = 1u;
    }
    return id;
}

WASM_EXPORT uint32_t ipv4_get_stat(uint32_t index) {
    if (index >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[index];
}

WASM_EXPORT void ipv4_get_stats(uint32_t *out_stats) {
    uint32_t i;
    if (!out_stats) {
        return;
    }
    for (i = 0u; i < STAT_COUNT; i++) {
        out_stats[i] = g_stats[i];
    }
}

WASM_EXPORT void ipv4_reass_reset(void) {
    ipv4_memzero(g_reass, (uint32_t)sizeof(g_reass));
}

WASM_EXPORT void ipv4_arp_reset(void) {
    ipv4_memzero(g_arp, (uint32_t)sizeof(g_arp));
}

WASM_EXPORT void ipv4_route_reset(void) {
    ipv4_memzero(g_routes, (uint32_t)sizeof(g_routes));
}

WASM_EXPORT void ipv4_reset(void) {
    ipv4_memzero(g_stats, (uint32_t)sizeof(g_stats));
    g_next_id = 1u;
    ipv4_reass_reset();
    ipv4_arp_reset();
    ipv4_route_reset();
}

/* ---- RFC 1071 Checksum (NT 5.1 tcpxsum / xsum) ---- */

WASM_EXPORT uint32_t ipv4_checksum_partial(uint32_t seed, const BYTE *buf, uint32_t len) {
    uint32_t sum = seed;
    uint32_t i = 0u;
    if (!buf && len > 0u) {
        return seed;
    }
    while (i + 1u < len) {
        uint16_t word = (uint16_t)(((uint16_t)buf[i] << 8) | (uint16_t)buf[i + 1u]);
        sum += (uint32_t)word;
        i += 2u;
    }
    if (i < len) {
        sum += (uint32_t)((uint16_t)buf[i] << 8);
    }
    while (sum >> 16) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return sum;
}

WASM_EXPORT uint16_t ipv4_checksum_fold(uint32_t sum) {
    while (sum >> 16) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (uint16_t)(~sum & 0xFFFFu);
}

WASM_EXPORT uint16_t ipv4_checksum(const BYTE *buf, uint32_t len) {
    uint32_t sum = ipv4_checksum_partial(0u, buf, len);
    return ipv4_checksum_fold(sum);
}

WASM_EXPORT uint32_t ipv4_checksum_verify(const BYTE *buf, uint32_t len) {
    uint32_t sum = ipv4_checksum_partial(0u, buf, len);
    while (sum >> 16) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (sum == 0xFFFFu) ? 1u : 0u;
}

/* RFC 1624 incremental update: HC' = ~(~HC + ~m + m') */
WASM_EXPORT uint16_t ipv4_checksum_incremental(uint16_t old_cksum, uint16_t old_word, uint16_t new_word) {
    uint32_t sum = (uint32_t)(~old_cksum & 0xFFFFu) +
                   (uint32_t)(~old_word & 0xFFFFu) +
                   (uint32_t)new_word;
    return ipv4_checksum_fold(sum);
}

WASM_EXPORT uint16_t ipv4_header_checksum_update(BYTE *hdr) {
    uint32_t hlen;
    uint16_t cksum;
    if (!hdr) {
        return 0u;
    }
    hlen = (uint32_t)(hdr[0] & 0x0Fu) << 2;
    if (hlen < IPV4_MIN_HDR_SIZE || hlen > MAX_HDR_SIZE) {
        return 0u;
    }
    hdr[10] = 0u;
    hdr[11] = 0u;
    cksum = ipv4_checksum(hdr, hlen);
    write_be16(&hdr[10], cksum);
    return cksum;
}

/* ---- Address classification, Subnet, Class, CIDR (ipdef.h, ip.h) ---- */

WASM_EXPORT IPAddr ipv4_make_addr(BYTE a, BYTE b, BYTE c, BYTE d) {
    return ((IPAddr)a) |
           ((IPAddr)b << 8) |
           ((IPAddr)c << 16) |
           ((IPAddr)d << 24);
}

WASM_EXPORT uint32_t ipv4_is_class_a(IPAddr addr) {
    BYTE b0 = (BYTE)(addr & 0xFFu);
    return ((b0 & 0x80u) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ipv4_is_class_b(IPAddr addr) {
    BYTE b0 = (BYTE)(addr & 0xFFu);
    return ((b0 & 0xC0u) == 0x80u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ipv4_is_class_c(IPAddr addr) {
    BYTE b0 = (BYTE)(addr & 0xFFu);
    return ((b0 & 0xE0u) == 0xC0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ipv4_is_multicast(IPAddr addr) {
    BYTE b0 = (BYTE)(addr & 0xFFu);
    return ((b0 & 0xF0u) == 0xE0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t ipv4_is_class_e(IPAddr addr) {
    BYTE b0 = (BYTE)(addr & 0xFFu);
    return (((b0 & 0xF0u) == 0xF0u) && (addr != 0xFFFFFFFFu)) ? 1u : 0u;
}

/* Returns 1=A, 2=B, 3=C, 4=D (multicast), 5=E (reserved), 0=broadcast/other */
WASM_EXPORT uint32_t ipv4_get_class(IPAddr addr) {
    if (ipv4_is_class_a(addr))   return 1u;
    if (ipv4_is_class_b(addr))   return 2u;
    if (ipv4_is_class_c(addr))   return 3u;
    if (ipv4_is_multicast(addr)) return 4u;
    if (ipv4_is_class_e(addr))   return 5u;
    return 0u;
}

WASM_EXPORT uint32_t ipv4_is_loopback(IPAddr addr) {
    return ((addr & 0xFFu) == 0x7Fu) ? 1u : 0u;
}

WASM_EXPORT IPMask ipv4_default_mask(IPAddr addr) {
    if (ipv4_is_class_a(addr)) return CLASSA_MASK;
    if (ipv4_is_class_b(addr)) return CLASSB_MASK;
    if (ipv4_is_class_c(addr)) return CLASSC_MASK;
    return 0u;
}

WASM_EXPORT IPMask ipv4_prefix_to_mask(BYTE prefix_len) {
    uint32_t host_mask;
    if (prefix_len == 0u) {
        return 0u;
    }
    if (prefix_len >= 32u) {
        return 0xFFFFFFFFu;
    }
    host_mask = 0xFFFFFFFFu << (32u - (uint32_t)prefix_len);
    return ipv4_htonl(host_mask);
}

WASM_EXPORT int32_t ipv4_mask_to_prefix(IPMask mask) {
    uint32_t h = ipv4_ntohl(mask);
    uint32_t prefix = 0u;
    int seen_zero = 0;
    int i;
    for (i = 31; i >= 0; i--) {
        if ((h >> (uint32_t)i) & 1u) {
            if (seen_zero) {
                return IPV4_ERR_BAD_MASK;
            }
            prefix++;
        } else {
            seen_zero = 1;
        }
    }
    return (int32_t)prefix;
}

WASM_EXPORT uint32_t ipv4_is_valid_mask(IPMask mask) {
    return (ipv4_mask_to_prefix(mask) >= 0) ? 1u : 0u;
}

WASM_EXPORT IPAddr ipv4_network_addr(IPAddr addr, IPMask mask) {
    return addr & mask;
}

WASM_EXPORT IPAddr ipv4_broadcast_addr(IPAddr addr, IPMask mask) {
    return (addr & mask) | (~mask);
}

WASM_EXPORT uint32_t ipv4_subnet_match(IPAddr addr, IPAddr net, IPMask mask) {
    return ((addr & mask) == (net & mask)) ? 1u : 0u;
}

WASM_EXPORT uint32_t ipv4_is_broadcast(IPAddr addr, IPMask mask) {
    if (addr == 0xFFFFFFFFu) {
        return 1u;
    }
    if (mask != 0u && mask != 0xFFFFFFFFu) {
        if ((addr & ~mask) == (~mask)) {
            return 1u;
        }
    }
    return 0u;
}

/* ---- IPv4 Options walk (port of NT 5.1 ParseRcvdOptions in iprcv.c) ---- */

/*
 * Walks IPv4 options buffer.
 * out_index receives 5 bytes matching NT 5.1 OptIndex:
 *   [0] oi_srindex (LSRR/SSRR offset, or MAX_OPT_SIZE=40)
 *   [1] oi_rrindex (RR offset, or 40)
 *   [2] oi_tsindex (TS offset, or 40)
 *   [3] oi_srtype  (IP_OPT_LSRR or IP_OPT_SSRR, or 0)
 *   [4] oi_rtrindex (Router Alert offset, or 40)
 * Returns MAX_OPT_SIZE (40) on success, or offending option byte offset.
 */
WASM_EXPORT uint32_t ipv4_options_parse(const BYTE *opts, uint32_t opt_len, BYTE *out_index) {
    uint32_t i = 0u;
    BYTE length;
    BYTE pointer;

    if (out_index) {
        out_index[0] = (BYTE)MAX_OPT_SIZE;
        out_index[1] = (BYTE)MAX_OPT_SIZE;
        out_index[2] = (BYTE)MAX_OPT_SIZE;
        out_index[3] = 0u;
        out_index[4] = (BYTE)MAX_OPT_SIZE;
    }
    if (!opts || opt_len == 0u) {
        return MAX_OPT_SIZE;
    }
    if (opt_len > MAX_OPT_SIZE) {
        return IP_OPT_LENGTH;
    }

    while (i < opt_len && opts[i] != IP_OPT_EOL) {
        BYTE opt_type = opts[i];
        if (opt_type == IP_OPT_NOP) {
            i++;
            continue;
        }
        if (i + 1u >= opt_len) {
            return i + IP_OPT_LENGTH;
        }
        length = opts[i + IP_OPT_LENGTH];
        if (length < 2u || (i + (uint32_t)length) > opt_len) {
            return i + IP_OPT_LENGTH;
        }

        if (opt_type == IP_OPT_TS) {
            if (length < (MIN_TS_PTR - 1u) || i + IP_OPT_DATA >= opt_len) {
                return i + IP_OPT_LENGTH;
            }
            pointer = (BYTE)(opts[i + IP_OPT_DATA] - 1u);
            if ((pointer > length) || ((uint32_t)pointer + 1u < MIN_TS_PTR) ||
                ((pointer % ROUTER_ALERT_SIZE) != 0u)) {
                return i + IP_OPT_LENGTH;
            }
            if (out_index) {
                out_index[2] = (BYTE)i;
            }
        } else if (opt_type == IP_OPT_LSRR || opt_type == IP_OPT_SSRR) {
            if (length < (MIN_RT_PTR - 1u) || i + IP_OPT_DATA >= opt_len) {
                return i + IP_OPT_LENGTH;
            }
            pointer = (BYTE)(opts[i + IP_OPT_DATA] - 1u);
            if ((pointer > length) || ((uint32_t)pointer + 1u < MIN_RT_PTR) ||
                (((uint32_t)pointer + 1u) % ROUTER_ALERT_SIZE != 0u)) {
                return i + IP_OPT_LENGTH;
            }
            if (pointer < length) {
                if ((uint32_t)(length - pointer) < 4u) {
                    return i + IP_OPT_LENGTH;
                }
                if (out_index) {
                    out_index[0] = (BYTE)i;
                    out_index[3] = opt_type;
                }
            }
        } else if (opt_type == IP_OPT_RR) {
            if (length < (MIN_RT_PTR - 1u) || i + IP_OPT_DATA >= opt_len) {
                return i + IP_OPT_LENGTH;
            }
            pointer = (BYTE)(opts[i + IP_OPT_DATA] - 1u);
            if ((pointer > length) || ((uint32_t)pointer + 1u < MIN_RT_PTR) ||
                (((uint32_t)pointer + 1u) % ROUTER_ALERT_SIZE != 0u)) {
                return i + IP_OPT_LENGTH;
            }
            if (out_index) {
                out_index[1] = (BYTE)i;
            }
        } else if (opt_type == IP_OPT_ROUTER_ALERT) {
            if (length < ROUTER_ALERT_SIZE) {
                return i + IP_OPT_LENGTH;
            }
            if (out_index) {
                out_index[4] = (BYTE)i;
            }
        }

        i += (uint32_t)length;
    }

    return MAX_OPT_SIZE;
}

/*
 * Copies options that have the RFC 791 / IP_OPT_COPIED (0x80) bit set
 * into dst_opts for non-first IPv4 fragments. Pads to a 4-byte boundary.
 * Returns padded copied option length (0..40) or negative error.
 */
WASM_EXPORT int32_t ipv4_options_copy_for_frag(const BYTE *src_opts, uint32_t src_len,
                                               BYTE *dst_opts, uint32_t dst_cap) {
    uint32_t i = 0u;
    uint32_t out_len = 0u;

    if (!src_opts || src_len == 0u) {
        return 0;
    }
    if (src_len > MAX_OPT_SIZE) {
        return IPV4_ERR_BAD_OPT;
    }
    if (!dst_opts) {
        return IPV4_ERR_INVALID_ARG;
    }

    while (i < src_len && src_opts[i] != IP_OPT_EOL) {
        BYTE opt_type = src_opts[i];
        if (opt_type == IP_OPT_NOP) {
            i++;
            continue;
        }
        if (i + 1u >= src_len) {
            return IPV4_ERR_BAD_OPT;
        }
        uint32_t len = (uint32_t)src_opts[i + 1u];
        if (len < 2u || i + len > src_len) {
            return IPV4_ERR_BAD_OPT;
        }
        if (opt_type & IP_OPT_COPIED) {
            if (out_len + len > dst_cap || out_len + len > MAX_OPT_SIZE) {
                return IPV4_ERR_BUF_TOO_SMALL;
            }
            ipv4_memcopy(dst_opts + out_len, src_opts + i, len);
            out_len += len;
        }
        i += len;
    }

    while ((out_len & 3u) != 0u) {
        if (out_len >= dst_cap) {
            return IPV4_ERR_BUF_TOO_SMALL;
        }
        dst_opts[out_len++] = IP_OPT_EOL;
    }

    return (int32_t)out_len;
}

/* ---- IPv4 Header Pack / Validate / Parse / TTL update ---- */

WASM_EXPORT int32_t ipv4_hdr_pack(BYTE *out, uint32_t out_cap,
                                  BYTE tos, uint16_t payload_len,
                                  uint16_t id, BYTE flags,
                                  uint16_t frag_off_bytes,
                                  BYTE ttl, BYTE protocol,
                                  IPAddr src, IPAddr dst,
                                  const BYTE *opts, uint32_t opt_len) {
    uint32_t padded_opt = 0u;
    uint32_t hdr_len;
    uint32_t total_len;
    uint16_t flags_off;
    uint16_t cksum;

    if (!out) {
        return IPV4_ERR_INVALID_ARG;
    }
    if (opt_len > MAX_OPT_SIZE) {
        return IPV4_ERR_BAD_OPT;
    }
    if ((frag_off_bytes & 7u) != 0u) {
        return IPV4_ERR_INVALID_ARG;
    }
    if (opt_len > 0u) {
        if (!opts) {
            return IPV4_ERR_INVALID_ARG;
        }
        padded_opt = (opt_len + 3u) & ~3u;
    }

    hdr_len = IPV4_MIN_HDR_SIZE + padded_opt;
    if (out_cap < hdr_len) {
        return IPV4_ERR_BUF_TOO_SMALL;
    }
    total_len = hdr_len + (uint32_t)payload_len;
    if (total_len > MAX_TOTAL_LENGTH) {
        return IPV4_ERR_BAD_LENGTH;
    }

    out[0] = (BYTE)(IP_VERSION | ((hdr_len >> 2) & 0x0Fu));
    out[1] = tos;
    write_be16(&out[2], (uint16_t)total_len);
    write_be16(&out[4], id);

    flags_off = (uint16_t)((((uint16_t)flags & 0x7u) << 13) |
                           ((frag_off_bytes >> 3) & 0x1FFFu));
    write_be16(&out[6], flags_off);

    out[8] = ttl;
    out[9] = protocol;
    out[10] = 0u;
    out[11] = 0u;
    write_le32(&out[12], src);
    write_le32(&out[16], dst);

    if (opt_len > 0u) {
        ipv4_memcopy(out + IPV4_MIN_HDR_SIZE, opts, opt_len);
        if (padded_opt > opt_len) {
            ipv4_memzero(out + IPV4_MIN_HDR_SIZE + opt_len, padded_opt - opt_len);
        }
    }

    cksum = ipv4_checksum(out, hdr_len);
    write_be16(&out[10], cksum);
    return (int32_t)hdr_len;
}

WASM_EXPORT int32_t ipv4_hdr_validate(const BYTE *buf, uint32_t len) {
    uint32_t version;
    uint32_t hdr_len;
    uint32_t total_len;

    if (!buf) {
        g_stats[STAT_IN_HDR_ERRORS]++;
        return IPV4_ERR_INVALID_ARG;
    }
    if (len < IPV4_MIN_HDR_SIZE) {
        g_stats[STAT_IN_HDR_ERRORS]++;
        return IPV4_ERR_TOO_SHORT;
    }

    version = (uint32_t)(buf[0] >> 4);
    if (version != IPV4_VERSION_NUM) {
        g_stats[STAT_IN_HDR_ERRORS]++;
        return IPV4_ERR_BAD_VERSION;
    }

    hdr_len = (uint32_t)(buf[0] & 0x0Fu) << 2;
    if (hdr_len < IPV4_MIN_HDR_SIZE || hdr_len > MAX_HDR_SIZE) {
        g_stats[STAT_IN_HDR_ERRORS]++;
        return IPV4_ERR_BAD_IHL;
    }
    if (len < hdr_len) {
        g_stats[STAT_IN_HDR_ERRORS]++;
        return IPV4_ERR_TOO_SHORT;
    }

    total_len = (uint32_t)read_be16(&buf[2]);
    if (total_len < hdr_len || total_len > len) {
        g_stats[STAT_IN_HDR_ERRORS]++;
        return IPV4_ERR_BAD_LENGTH;
    }

    if (!ipv4_checksum_verify(buf, hdr_len)) {
        g_stats[STAT_IN_HDR_ERRORS]++;
        return IPV4_ERR_BAD_CHECKSUM;
    }

    return IPV4_OK;
}

/*
 * Validates and parses header into out_fields[11]:
 *   [0] version   [1] hdr_len   [2] tos        [3] total_len
 *   [4] id        [5] flags     [6] frag_off   [7] ttl
 *   [8] protocol  [9] src       [10] dst
 */
WASM_EXPORT int32_t ipv4_hdr_parse(const BYTE *buf, uint32_t len, uint32_t *out_fields) {
    int32_t rc = ipv4_hdr_validate(buf, len);
    uint16_t flags_off;

    if (rc != IPV4_OK) {
        return rc;
    }
    if (!out_fields) {
        return IPV4_ERR_INVALID_ARG;
    }

    flags_off = read_be16(&buf[6]);
    out_fields[0]  = (uint32_t)(buf[0] >> 4);
    out_fields[1]  = (uint32_t)(buf[0] & 0x0Fu) << 2;
    out_fields[2]  = (uint32_t)buf[1];
    out_fields[3]  = (uint32_t)read_be16(&buf[2]);
    out_fields[4]  = (uint32_t)read_be16(&buf[4]);
    out_fields[5]  = (uint32_t)((flags_off >> 13) & 0x7u);
    out_fields[6]  = (uint32_t)((flags_off & 0x1FFFu) << 3);
    out_fields[7]  = (uint32_t)buf[8];
    out_fields[8]  = (uint32_t)buf[9];
    out_fields[9]  = read_le32(&buf[12]);
    out_fields[10] = read_le32(&buf[16]);

    g_stats[STAT_IN_RECEIVES]++;
    return IPV4_OK;
}

/*
 * Decrements TTL and updates header checksum incrementally (RFC 1624).
 * Returns new TTL (>0) or 0 if TTL expired (<=1), or negative on error.
 */
WASM_EXPORT int32_t ipv4_hdr_dec_ttl(BYTE *hdr, uint32_t len) {
    uint16_t old_word;
    uint16_t new_word;
    uint16_t old_cksum;
    uint16_t new_cksum;

    if (!hdr) {
        return IPV4_ERR_INVALID_ARG;
    }
    if (len < IPV4_MIN_HDR_SIZE) {
        return IPV4_ERR_TOO_SHORT;
    }
    if (hdr[8] <= 1u) {
        return 0;
    }

    old_word = read_be16(&hdr[8]);
    hdr[8] = (BYTE)(hdr[8] - 1u);
    new_word = read_be16(&hdr[8]);
    old_cksum = read_be16(&hdr[10]);
    new_cksum = ipv4_checksum_incremental(old_cksum, old_word, new_word);
    write_be16(&hdr[10], new_cksum);
    return (int32_t)hdr[8];
}

/* ---- IPv4 Fragmentation (port of NT 5.1 IPFragment math in ipxmit.c) ---- */

WASM_EXPORT uint32_t ipv4_frag_calc_max_payload(uint32_t mtu, uint32_t hdr_len) {
    if (hdr_len < IPV4_MIN_HDR_SIZE || hdr_len > MAX_HDR_SIZE) {
        return 0u;
    }
    if (mtu < hdr_len + 8u) {
        return 0u;
    }
    return (mtu - hdr_len) & ~7u;
}

WASM_EXPORT int32_t ipv4_frag_count(uint32_t payload_len, uint32_t mtu,
                                    uint32_t hdr_len, uint32_t copied_opt_len) {
    uint32_t first_max;
    uint32_t next_max;
    uint32_t remaining;
    uint32_t count = 1u;
    uint32_t next_hdr;

    if (hdr_len < IPV4_MIN_HDR_SIZE || hdr_len > MAX_HDR_SIZE) {
        return IPV4_ERR_BAD_IHL;
    }
    if (copied_opt_len > MAX_OPT_SIZE || (copied_opt_len & 3u) != 0u) {
        return IPV4_ERR_BAD_OPT;
    }
    if (payload_len + hdr_len <= mtu) {
        return 1;
    }

    first_max = ipv4_frag_calc_max_payload(mtu, hdr_len);
    next_hdr = IPV4_MIN_HDR_SIZE + copied_opt_len;
    next_max = ipv4_frag_calc_max_payload(mtu, next_hdr);
    if (first_max == 0u || next_max == 0u) {
        return IPV4_ERR_BUF_TOO_SMALL;
    }

    remaining = payload_len - first_max;
    count += (remaining + next_max - 1u) / next_max;
    return (int32_t)count;
}

/*
 * Splits a complete or already-fragmented IPv4 packet into MTU-sized fragments.
 * Writes fragments sequentially to out_buf, storing byte offset and length
 * for each fragment in out_offsets[] and out_lengths[].
 * Returns number of fragments emitted, or negative error code.
 */
WASM_EXPORT int32_t ipv4_frag_split(const BYTE *pkt, uint32_t pkt_len, uint32_t mtu,
                                    BYTE *out_buf, uint32_t out_cap,
                                    uint32_t *out_offsets, uint32_t *out_lengths,
                                    uint32_t max_frags) {
    int32_t rc = ipv4_hdr_validate(pkt, pkt_len);
    uint32_t hdr_len;
    uint32_t total_len;
    uint32_t data_len;
    uint16_t flags_off;
    uint32_t orig_df;
    uint32_t orig_mf;
    uint32_t orig_off;
    BYTE     frag_opts[MAX_OPT_SIZE];
    int32_t  frag_opt_len = 0;
    uint32_t out_pos = 0u;
    uint32_t data_pos = 0u;
    uint32_t frag_idx = 0u;

    if (rc != IPV4_OK) {
        g_stats[STAT_FRAG_FAILS]++;
        return rc;
    }
    if (!out_buf || !out_offsets || !out_lengths || max_frags == 0u) {
        g_stats[STAT_FRAG_FAILS]++;
        return IPV4_ERR_INVALID_ARG;
    }

    hdr_len = (uint32_t)(pkt[0] & 0x0Fu) << 2;
    total_len = (uint32_t)read_be16(&pkt[2]);
    data_len = total_len - hdr_len;
    flags_off = read_be16(&pkt[6]);
    orig_df = (flags_off & 0x4000u) ? 1u : 0u;
    orig_mf = (flags_off & 0x2000u) ? 1u : 0u;
    orig_off = (uint32_t)((flags_off & 0x1FFFu) << 3);

    /* Fits in MTU without fragmentation */
    if (total_len <= mtu) {
        if (out_cap < total_len) {
            g_stats[STAT_FRAG_FAILS]++;
            return IPV4_ERR_BUF_TOO_SMALL;
        }
        ipv4_memcopy(out_buf, pkt, total_len);
        out_offsets[0] = 0u;
        out_lengths[0] = total_len;
        g_stats[STAT_OUT_REQUESTS]++;
        return 1;
    }

    if (orig_df) {
        g_stats[STAT_FRAG_FAILS]++;
        return IPV4_ERR_DF_SET;
    }

    if (hdr_len > IPV4_MIN_HDR_SIZE) {
        frag_opt_len = ipv4_options_copy_for_frag(pkt + IPV4_MIN_HDR_SIZE,
                                                  hdr_len - IPV4_MIN_HDR_SIZE,
                                                  frag_opts, MAX_OPT_SIZE);
        if (frag_opt_len < 0) {
            g_stats[STAT_FRAG_FAILS]++;
            return frag_opt_len;
        }
    }

    while (data_pos < data_len) {
        uint32_t cur_hdr_len = (frag_idx == 0u) ? hdr_len : (IPV4_MIN_HDR_SIZE + (uint32_t)frag_opt_len);
        uint32_t remaining = data_len - data_pos;
        uint32_t max_chunk = ipv4_frag_calc_max_payload(mtu, cur_hdr_len);
        uint32_t chunk;
        uint32_t mf;
        BYTE     flags;
        uint16_t cur_off;
        int32_t  packed;

        if (max_chunk == 0u) {
            g_stats[STAT_FRAG_FAILS]++;
            return IPV4_ERR_BUF_TOO_SMALL;
        }
        if (frag_idx >= max_frags) {
            g_stats[STAT_FRAG_FAILS]++;
            return IPV4_ERR_NO_SPACE;
        }

        if (cur_hdr_len + remaining <= mtu) {
            chunk = remaining;
            mf = orig_mf;
        } else {
            chunk = max_chunk;
            mf = 1u;
        }

        if (out_pos + cur_hdr_len + chunk > out_cap) {
            g_stats[STAT_FRAG_FAILS]++;
            return IPV4_ERR_BUF_TOO_SMALL;
        }

        cur_off = (uint16_t)(orig_off + data_pos);
        flags = (BYTE)(mf ? IPV4_FLAG_MF : 0u);

        if (frag_idx == 0u) {
            packed = ipv4_hdr_pack(out_buf + out_pos, out_cap - out_pos,
                                   pkt[1], (uint16_t)chunk,
                                   read_be16(&pkt[4]), flags, cur_off,
                                   pkt[8], pkt[9],
                                   read_le32(&pkt[12]), read_le32(&pkt[16]),
                                   (hdr_len > IPV4_MIN_HDR_SIZE) ? (pkt + IPV4_MIN_HDR_SIZE) : NULL,
                                   hdr_len - IPV4_MIN_HDR_SIZE);
        } else {
            packed = ipv4_hdr_pack(out_buf + out_pos, out_cap - out_pos,
                                   pkt[1], (uint16_t)chunk,
                                   read_be16(&pkt[4]), flags, cur_off,
                                   pkt[8], pkt[9],
                                   read_le32(&pkt[12]), read_le32(&pkt[16]),
                                   (frag_opt_len > 0) ? frag_opts : NULL,
                                   (uint32_t)frag_opt_len);
        }

        if (packed < 0) {
            g_stats[STAT_FRAG_FAILS]++;
            return packed;
        }

        ipv4_memcopy(out_buf + out_pos + cur_hdr_len, pkt + hdr_len + data_pos, chunk);

        out_offsets[frag_idx] = out_pos;
        out_lengths[frag_idx] = cur_hdr_len + chunk;
        out_pos += cur_hdr_len + chunk;
        data_pos += chunk;
        frag_idx++;
        g_stats[STAT_FRAG_CREATES]++;
    }

    g_stats[STAT_FRAG_OKS]++;
    g_stats[STAT_OUT_REQUESTS]++;
    return (int32_t)frag_idx;
}

/* ---- Reassembly Hole-List State Machine (port of iprcv.c / RFC 815) ---- */

static int32_t reass_find_slot(IPAddr dst, IPAddr src, uint16_t id, BYTE proto) {
    uint32_t i;
    for (i = 0u; i < REASS_MAX_HEADERS; i++) {
        if (g_reass[i].active &&
            g_reass[i].dst == dst &&
            g_reass[i].src == src &&
            g_reass[i].id == id &&
            g_reass[i].protocol == proto) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t reass_alloc_slot(IPAddr dst, IPAddr src, uint16_t id, BYTE proto, BYTE ttl) {
    uint32_t i;
    for (i = 0u; i < REASS_MAX_HEADERS; i++) {
        if (!g_reass[i].active) {
            ReassEntry *e = &g_reass[i];
            ipv4_memzero(e, (uint32_t)sizeof(*e));
            e->active = 1u;
            e->dst = dst;
            e->src = src;
            e->id = id;
            e->protocol = proto;
            e->ttl = (ttl < REASS_DEFAULT_TTL) ? REASS_DEFAULT_TTL : (BYTE)((ttl > 120u) ? 120u : ttl);
            e->data_size = MAX_TOTAL_LENGTH;
            e->holes[0].used = 1u;
            e->holes[0].first = 0u;
            e->holes[0].last = MAX_TOTAL_LENGTH;
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t reass_add_hole(ReassEntry *e, uint16_t first, uint16_t last) {
    uint32_t i;
    for (i = 0u; i < REASS_MAX_HOLES; i++) {
        if (!e->holes[i].used) {
            e->holes[i].used = 1u;
            e->holes[i].first = first;
            e->holes[i].last = last;
            return 0;
        }
    }
    return IPV4_ERR_NO_SPACE;
}

static uint32_t reass_holes_empty(const ReassEntry *e) {
    uint32_t i;
    if (!e->got_last) {
        return 0u;
    }
    for (i = 0u; i < REASS_MAX_HOLES; i++) {
        if (e->holes[i].used) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Inserts an IPv4 fragment into the static reassembly table.
 * Returns:
 *   0  - fragment accepted, datagram still incomplete (*out_slot set)
 *   1  - datagram complete, call ipv4_reass_take(*out_slot, ...)
 *  <0  - error code
 */
WASM_EXPORT int32_t ipv4_reass_insert(const BYTE *frag, uint32_t frag_len, uint32_t *out_slot) {
    int32_t rc = ipv4_hdr_validate(frag, frag_len);
    uint32_t hdr_len;
    uint32_t total_len;
    uint32_t data_len;
    uint16_t flags_off;
    uint32_t mf;
    uint32_t frag_first;
    uint32_t frag_last;
    IPAddr   src, dst;
    uint16_t id;
    BYTE     proto, ttl;
    int32_t  slot;
    ReassEntry *e;
    uint32_t i;
    uint32_t matched_any = 0u;

    if (rc != IPV4_OK) {
        g_stats[STAT_REASM_FAILS]++;
        return rc;
    }

    g_stats[STAT_REASM_REQDS]++;

    hdr_len = (uint32_t)(frag[0] & 0x0Fu) << 2;
    total_len = (uint32_t)read_be16(&frag[2]);
    data_len = total_len - hdr_len;
    flags_off = read_be16(&frag[6]);
    mf = (flags_off & 0x2000u) ? 1u : 0u;
    frag_first = (uint32_t)((flags_off & 0x1FFFu) << 3);

    if (data_len == 0u && mf) {
        g_stats[STAT_REASM_FAILS]++;
        return IPV4_ERR_BAD_LENGTH;
    }
    if (frag_first + data_len > REASS_MAX_DATA) {
        g_stats[STAT_REASM_FAILS]++;
        return IPV4_ERR_NO_SPACE;
    }

    id    = read_be16(&frag[4]);
    ttl   = frag[8];
    proto = frag[9];
    src   = read_le32(&frag[12]);
    dst   = read_le32(&frag[16]);

    slot = reass_find_slot(dst, src, id, proto);
    if (slot < 0) {
        slot = reass_alloc_slot(dst, src, id, proto, ttl);
        if (slot < 0) {
            g_stats[STAT_REASM_FAILS]++;
            return IPV4_ERR_NO_SPACE;
        }
    }
    e = &g_reass[slot];

    if (frag_first == 0u && e->hdr_len == 0u) {
        e->hdr_len = (uint16_t)hdr_len;
        ipv4_memcopy(e->header, frag, hdr_len);
    }

    if (data_len == 0u) {
        if (!mf) {
            e->got_last = 1u;
            e->data_size = (uint16_t)frag_first;
        }
        if (out_slot) *out_slot = (uint32_t)slot;
        if (reass_holes_empty(e)) {
            g_stats[STAT_REASM_OKS]++;
            return 1;
        }
        return 0;
    }

    frag_last = frag_first + data_len - 1u;

    /* Copy fragment payload into data buffer */
    ipv4_memcopy(e->data + frag_first, frag + hdr_len, data_len);

    /* Update hole list (RFC 815) */
    for (i = 0u; i < REASS_MAX_HOLES; i++) {
        uint16_t hf, hl;
        if (!e->holes[i].used) {
            continue;
        }
        hf = e->holes[i].first;
        hl = e->holes[i].last;

        if (frag_first > hl || frag_last < hf) {
            continue;
        }

        matched_any = 1u;
        e->holes[i].used = 0u;

        if (frag_first > hf) {
            if (reass_add_hole(e, hf, (uint16_t)(frag_first - 1u)) != 0) {
                e->active = 0u;
                g_stats[STAT_REASM_FAILS]++;
                return IPV4_ERR_NO_SPACE;
            }
        }
        if (frag_last < hl && mf) {
            if (reass_add_hole(e, (uint16_t)(frag_last + 1u), hl) != 0) {
                e->active = 0u;
                g_stats[STAT_REASM_FAILS]++;
                return IPV4_ERR_NO_SPACE;
            }
        } else if (frag_last < hl && !mf) {
            /* Last fragment closes the trailing open hole */
            e->got_last = 1u;
            e->data_size = (uint16_t)(frag_last + 1u);
        }
    }

    if (!matched_any) {
        e->num_overlaps++;
        if (e->num_overlaps > REASS_MAX_OVERLAPS) {
            e->active = 0u;
            g_stats[STAT_REASM_FAILS]++;
            return IPV4_ERR_OVERLAP;
        }
    }

    if (!mf) {
        e->got_last = 1u;
        e->data_size = (uint16_t)(frag_last + 1u);
        /* Trim any holes strictly past data_size */
        for (i = 0u; i < REASS_MAX_HOLES; i++) {
            if (e->holes[i].used && e->holes[i].first >= e->data_size) {
                e->holes[i].used = 0u;
            }
        }
    }

    if (out_slot) {
        *out_slot = (uint32_t)slot;
    }

    if (reass_holes_empty(e) && e->hdr_len >= IPV4_MIN_HDR_SIZE) {
        g_stats[STAT_REASM_OKS]++;
        return 1;
    }
    return 0;
}

WASM_EXPORT int32_t ipv4_reass_take(uint32_t slot, BYTE *out_buf, uint32_t out_cap) {
    ReassEntry *e;
    uint32_t total_len;

    if (slot >= REASS_MAX_HEADERS || !out_buf) {
        return IPV4_ERR_INVALID_ARG;
    }
    e = &g_reass[slot];
    if (!e->active || !reass_holes_empty(e) || e->hdr_len < IPV4_MIN_HDR_SIZE) {
        return IPV4_ERR_NOT_FOUND;
    }

    total_len = (uint32_t)e->hdr_len + (uint32_t)e->data_size;
    if (out_cap < total_len) {
        return IPV4_ERR_BUF_TOO_SMALL;
    }

    ipv4_memcopy(out_buf, e->header, e->hdr_len);
    write_be16(&out_buf[2], (uint16_t)total_len);
    write_be16(&out_buf[6], 0u);
    ipv4_header_checksum_update(out_buf);
    ipv4_memcopy(out_buf + e->hdr_len, e->data, e->data_size);

    e->active = 0u;
    return (int32_t)total_len;
}

WASM_EXPORT uint32_t ipv4_reass_tick(uint32_t elapsed_sec) {
    uint32_t i;
    uint32_t expired = 0u;
    for (i = 0u; i < REASS_MAX_HEADERS; i++) {
        if (!g_reass[i].active) {
            continue;
        }
        if (elapsed_sec >= (uint32_t)g_reass[i].ttl) {
            g_reass[i].active = 0u;
            g_stats[STAT_REASM_FAILS]++;
            expired++;
        } else {
            g_reass[i].ttl = (BYTE)((uint32_t)g_reass[i].ttl - elapsed_sec);
        }
    }
    return expired;
}

WASM_EXPORT uint32_t ipv4_reass_active_count(void) {
    uint32_t i, count = 0u;
    for (i = 0u; i < REASS_MAX_HEADERS; i++) {
        if (g_reass[i].active) {
            count++;
        }
    }
    return count;
}

/* ---- Static ARP Cache (port of NT 5.1 arp.c / arpdef.h) ---- */

WASM_EXPORT uint32_t ipv4_arp_hash(IPAddr ip) {
    BYTE b0 = (BYTE)(ip & 0xFFu);
    BYTE b1 = (BYTE)((ip >> 8) & 0xFFu);
    BYTE b2 = (BYTE)((ip >> 16) & 0xFFu);
    BYTE b3 = (BYTE)((ip >> 24) & 0xFFu);
    return ((uint32_t)b3 + (uint32_t)b2 + (uint32_t)b1 + (uint32_t)b0) % ARP_TABLE_SIZE;
}

static int32_t arp_find_slot(IPAddr ip) {
    uint32_t start = ipv4_arp_hash(ip);
    uint32_t i;
    for (i = 0u; i < ARP_TABLE_SIZE; i++) {
        uint32_t idx = (start + i) % ARP_TABLE_SIZE;
        if (g_arp[idx].used && g_arp[idx].ip == ip) {
            return (int32_t)idx;
        }
    }
    return -1;
}

WASM_EXPORT int32_t ipv4_arp_update(IPAddr ip, const BYTE *mac, BYTE mac_len,
                                    uint32_t ttl_sec, BYTE state) {
    int32_t slot;
    uint32_t start, i;

    if (mac_len > ARP_MAX_HW_ADDR || (mac_len > 0u && !mac)) {
        return IPV4_ERR_INVALID_ARG;
    }

    slot = arp_find_slot(ip);
    if (slot < 0) {
        start = ipv4_arp_hash(ip);
        for (i = 0u; i < ARP_TABLE_SIZE; i++) {
            uint32_t idx = (start + i) % ARP_TABLE_SIZE;
            if (!g_arp[idx].used) {
                slot = (int32_t)idx;
                break;
            }
        }
    }
    if (slot < 0) {
        return IPV4_ERR_NO_SPACE;
    }

    g_arp[slot].used = 1u;
    g_arp[slot].ip = ip;
    g_arp[slot].state = state;
    g_arp[slot].mac_len = mac_len;
    g_arp[slot].ttl_sec = (ttl_sec == 0u) ? ARP_DEFAULT_VALID_SEC : ttl_sec;
    ipv4_memzero(g_arp[slot].mac, ARP_MAX_HW_ADDR);
    if (mac_len > 0u) {
        ipv4_memcopy(g_arp[slot].mac, mac, mac_len);
    }
    return slot;
}

WASM_EXPORT int32_t ipv4_arp_resolve_begin(IPAddr ip) {
    int32_t slot = arp_find_slot(ip);
    if (slot >= 0) {
        if (g_arp[slot].state == ARP_GOOD) {
            return slot;
        }
        g_arp[slot].state = ARP_RESOLVING_GLOBAL;
        return slot;
    }
    return ipv4_arp_update(ip, NULL, 0u, 10u, ARP_RESOLVING_GLOBAL);
}

WASM_EXPORT uint32_t ipv4_arp_lookup(IPAddr ip, BYTE *out_mac,
                                     BYTE *out_mac_len, BYTE *out_state) {
    int32_t slot = arp_find_slot(ip);
    if (slot < 0) {
        return 0u;
    }
    if (out_mac_len) {
        *out_mac_len = g_arp[slot].mac_len;
    }
    if (out_state) {
        *out_state = g_arp[slot].state;
    }
    if (out_mac && g_arp[slot].mac_len > 0u) {
        ipv4_memcopy(out_mac, g_arp[slot].mac, g_arp[slot].mac_len);
    }
    return 1u;
}

WASM_EXPORT uint32_t ipv4_arp_delete(IPAddr ip) {
    int32_t slot = arp_find_slot(ip);
    if (slot < 0) {
        return 0u;
    }
    ipv4_memzero(&g_arp[slot], (uint32_t)sizeof(g_arp[slot]));
    return 1u;
}

WASM_EXPORT uint32_t ipv4_arp_tick(uint32_t elapsed_sec) {
    uint32_t i, expired = 0u;
    for (i = 0u; i < ARP_TABLE_SIZE; i++) {
        if (!g_arp[i].used || g_arp[i].ttl_sec == ALWAYS_VALID) {
            continue;
        }
        if (elapsed_sec >= g_arp[i].ttl_sec) {
            ipv4_memzero(&g_arp[i], (uint32_t)sizeof(g_arp[i]));
            expired++;
        } else {
            g_arp[i].ttl_sec -= elapsed_sec;
        }
    }
    return expired;
}

WASM_EXPORT uint32_t ipv4_arp_count(void) {
    uint32_t i, count = 0u;
    for (i = 0u; i < ARP_TABLE_SIZE; i++) {
        if (g_arp[i].used) {
            count++;
        }
    }
    return count;
}

/* ---- Route Table with Longest-Prefix Match (iproute.c) ---- */

WASM_EXPORT int32_t ipv4_route_add(IPAddr dest, IPMask mask, IPAddr next_hop,
                                   uint32_t if_index, uint32_t metric) {
    int32_t prefix = ipv4_mask_to_prefix(mask);
    IPAddr masked_dest;
    uint32_t i;
    int32_t free_slot = -1;

    if (prefix < 0) {
        return IPV4_ERR_BAD_MASK;
    }
    masked_dest = dest & mask;

    for (i = 0u; i < ROUTE_TABLE_SIZE; i++) {
        if (g_routes[i].used) {
            if (g_routes[i].dest == masked_dest && g_routes[i].mask == mask) {
                g_routes[i].next_hop = next_hop;
                g_routes[i].if_index = if_index;
                g_routes[i].metric = metric;
                g_routes[i].prefix_len = (BYTE)prefix;
                return (int32_t)i;
            }
        } else if (free_slot < 0) {
            free_slot = (int32_t)i;
        }
    }

    if (free_slot < 0) {
        return IPV4_ERR_NO_SPACE;
    }

    g_routes[free_slot].used = 1u;
    g_routes[free_slot].prefix_len = (BYTE)prefix;
    g_routes[free_slot].dest = masked_dest;
    g_routes[free_slot].mask = mask;
    g_routes[free_slot].next_hop = next_hop;
    g_routes[free_slot].if_index = if_index;
    g_routes[free_slot].metric = metric;
    return free_slot;
}

WASM_EXPORT uint32_t ipv4_route_delete(IPAddr dest, IPMask mask) {
    IPAddr masked_dest = dest & mask;
    uint32_t i;
    for (i = 0u; i < ROUTE_TABLE_SIZE; i++) {
        if (g_routes[i].used && g_routes[i].dest == masked_dest && g_routes[i].mask == mask) {
            ipv4_memzero(&g_routes[i], (uint32_t)sizeof(g_routes[i]));
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t ipv4_route_lookup(IPAddr dst_ip, IPAddr *out_next_hop,
                                       uint32_t *out_if_index, uint32_t *out_metric,
                                       uint32_t *out_prefix_len) {
    uint32_t i;
    int32_t best = -1;
    int32_t best_prefix = -1;
    uint32_t best_metric = 0xFFFFFFFFu;

    for (i = 0u; i < ROUTE_TABLE_SIZE; i++) {
        if (!g_routes[i].used) {
            continue;
        }
        if ((dst_ip & g_routes[i].mask) == g_routes[i].dest) {
            int32_t plen = (int32_t)g_routes[i].prefix_len;
            if (plen > best_prefix ||
                (plen == best_prefix && g_routes[i].metric < best_metric)) {
                best = (int32_t)i;
                best_prefix = plen;
                best_metric = g_routes[i].metric;
            }
        }
    }

    if (best < 0) {
        return 0u;
    }
    if (out_next_hop)   *out_next_hop   = g_routes[best].next_hop;
    if (out_if_index)   *out_if_index   = g_routes[best].if_index;
    if (out_metric)     *out_metric     = g_routes[best].metric;
    if (out_prefix_len) *out_prefix_len = (uint32_t)g_routes[best].prefix_len;
    return 1u;
}

WASM_EXPORT uint32_t ipv4_route_count(void) {
    uint32_t i, count = 0u;
    for (i = 0u; i < ROUTE_TABLE_SIZE; i++) {
        if (g_routes[i].used) {
            count++;
        }
    }
    return count;
}
