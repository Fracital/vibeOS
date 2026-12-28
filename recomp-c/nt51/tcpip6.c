/*
 * NT 5.1 (Windows XP) tcpip6.sys core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tcpip/tpipv6/inc/ip6.h:
 *       IPv6Header, IPV6_ADDRESS_LENGTH, MAX_IPv6_PAYLOAD, IPv6_MINIMUM_MTU,
 *       IP_VERSION, IP_PROTOCOL_* constants, IsExtensionHeader,
 *       IPv6OptionsHeader, IPv6RoutingHeader, FragmentHeader, OPT6_*
 *   - net/tcpip/tpipv6/tcpip6/inc/ip6def.h:
 *       ADE_UNICAST/ANYCAST/MULTICAST, ADE_*_SCOPE, INET6_ADDRSTRLEN,
 *       IsUnspecified, IsLoopback, IsGlobal, IsMulticast, IsLinkLocal,
 *       IsLinkLocalMulticast, IsInterfaceLocalMulticast, IsSiteLocal,
 *       IsSiteLocalMulticast, Is6to4, IsISATAP, ExtractV4Address,
 *       Extract6to4Address, MulticastAddressScope, IsV4*
 *   - net/tcpip/tpipv6/tcpip6/ip6/subr.c:
 *       ChecksumPacket, CreateSolicitedNodeMulticastAddress, IP6_ADDR_LTEQ,
 *       IsV4Compatible, CreateV4Compatible, IsV4Mapped, CreateV4Mapped,
 *       IsSolicitedNodeMulticast, IsEUI64Address, IsSubnetRouterAnycast,
 *       IsSubnetReservedAnycast, IsKnownAnycast, IsInvalidSourceAddress,
 *       IsNotManualAddress, V4AddressScope, UnicastAddressScope,
 *       AddressScope, DetermineScopeId, HasPrefix, CopyPrefix,
 *       CommonPrefixLength, IntersectPrefix, FormatV6Address
 *   - net/tcpip/tpipv6/tcpip6/inc/icmp.h and ip6/icmp.c:
 *       ICMPv6 header layout and Echo Request/Reply construction
 *   - net/tcpip/tpipv6/tcpip6/ip6/neighbor.h:
 *       Neighbor Discovery message types and option layout
 *   - public/sdk/inc/iprtrmib.h:
 *       ICMP6_TYPE enum (ICMP6_DST_UNREACH..ND_REDIRECT)
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit exported parameters use BYTE (uint8_t) to avoid wasm32
 * signed-char sign extension mismatches when called from JS.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types (wasm32 ILP32 matches Win32 32-bit layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;

/* ---- NT 5.1 IPv6 constants (ip6.h, ip6def.h, iprtrmib.h) ---- */

#define IPV6_ADDRESS_LENGTH         128u
#define IPV6_ID_LENGTH              64u
#define IPV6_ADDR_BYTES             16u
#define IPV6_HEADER_SIZE            40u
#define IPV6_MINIMUM_MTU            1280u
#define MAX_IPv6_PAYLOAD            65535u
#define INET6_ADDRSTRLEN            46u

#define IP_PROTOCOL_HOP_BY_HOP      0u
#define IP_PROTOCOL_ICMPv4          1u
#define IP_PROTOCOL_TCP             6u
#define IP_PROTOCOL_UDP             17u
#define IP_PROTOCOL_V6              41u
#define IP_PROTOCOL_ROUTING         43u
#define IP_PROTOCOL_FRAGMENT        44u
#define IP_PROTOCOL_ESP             50u
#define IP_PROTOCOL_AH              51u
#define IP_PROTOCOL_ICMPv6          58u
#define IP_PROTOCOL_NONE            59u
#define IP_PROTOCOL_DEST_OPTS       60u

#define ADE_UNICAST                 0x00u
#define ADE_ANYCAST                 0x01u
#define ADE_MULTICAST               0x02u

#define ADE_SMALLEST_SCOPE          0x00u
#define ADE_INTERFACE_LOCAL         0x01u
#define ADE_LINK_LOCAL              0x02u
#define ADE_SUBNET_LOCAL            0x03u
#define ADE_ADMIN_LOCAL             0x04u
#define ADE_SITE_LOCAL              0x05u
#define ADE_ORG_LOCAL               0x08u
#define ADE_GLOBAL                  0x0eu
#define ADE_LARGEST_SCOPE           0x0fu
#define ADE_NUM_SCOPES              16u

/* ICMPv6 types (iprtrmib.h) */
#define ICMP6_DST_UNREACH           1u
#define ICMP6_PACKET_TOO_BIG        2u
#define ICMP6_TIME_EXCEEDED         3u
#define ICMP6_PARAM_PROB            4u
#define ICMP6_ECHO_REQUEST          128u
#define ICMP6_ECHO_REPLY            129u
#define ICMP6_MEMBERSHIP_QUERY      130u
#define ICMP6_MEMBERSHIP_REPORT     131u
#define ICMP6_MEMBERSHIP_REDUCTION  132u
#define ND_ROUTER_SOLICIT           133u
#define ND_ROUTER_ADVERT            134u
#define ND_NEIGHBOR_SOLICIT         135u
#define ND_NEIGHBOR_ADVERT          136u
#define ND_REDIRECT                 137u

/* ND option types (RFC 2461) */
#define ND_OPT_SOURCE_LINKADDR      1u
#define ND_OPT_TARGET_LINKADDR      2u

/* Address classification flag bits returned by tcpip6_classify_addr */
#define IP6_FLAG_UNSPECIFIED        (1u << 0)
#define IP6_FLAG_LOOPBACK           (1u << 1)
#define IP6_FLAG_GLOBAL             (1u << 2)
#define IP6_FLAG_MULTICAST          (1u << 3)
#define IP6_FLAG_LINK_LOCAL         (1u << 4)
#define IP6_FLAG_LINK_LOCAL_MC      (1u << 5)
#define IP6_FLAG_IF_LOCAL_MC        (1u << 6)
#define IP6_FLAG_SOLICITED_NODE_MC  (1u << 7)
#define IP6_FLAG_SITE_LOCAL         (1u << 8)
#define IP6_FLAG_SITE_LOCAL_MC      (1u << 9)
#define IP6_FLAG_V4_COMPATIBLE      (1u << 10)
#define IP6_FLAG_V4_MAPPED          (1u << 11)
#define IP6_FLAG_6TO4               (1u << 12)
#define IP6_FLAG_ISATAP             (1u << 13)
#define IP6_FLAG_EUI64              (1u << 14)
#define IP6_FLAG_KNOWN_ANYCAST      (1u << 15)
#define IP6_FLAG_INVALID_SOURCE     (1u << 16)
#define IP6_FLAG_NOT_MANUAL         (1u << 17)

/* Static pool sizes */
#define PREFIX_TABLE_MAX            64u
#define SCRATCH_BUF_SIZE            4096u

/* ---- Freestanding memory helpers ---- */

static void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

static void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v >> 8);
    p[1] = (BYTE)(v & 0xffu);
}

static DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) | ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) | (DWORD)p[3];
}

static void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v >> 24);
    p[1] = (BYTE)((v >> 16) & 0xffu);
    p[2] = (BYTE)((v >> 8) & 0xffu);
    p[3] = (BYTE)(v & 0xffu);
}

/* ---- Static well-known IPv6 addresses (ip6def.h) ---- */

static const BYTE g_unspecified[16] = {
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
};

static const BYTE g_loopback[16] = {
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1
};

static const BYTE g_all_nodes_node_local[16] = {
    0xff, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x01
};

static const BYTE g_all_nodes_link_local[16] = {
    0xff, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x01
};

static const BYTE g_all_routers_link_local[16] = {
    0xff, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x02
};

static const BYTE g_link_local_prefix[16] = {
    0xfe, 0x80, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
};

static const BYTE g_site_local_prefix[16] = {
    0xfe, 0xc0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
};

static const BYTE g_6to4_prefix[16] = {
    0x20, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
};

static const BYTE g_v4_mapped_prefix[16] = {
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 0, 0
};

/* ---- Static pools ---- */

typedef struct PrefixEntry {
    BYTE  prefix[16];
    DWORD prefix_len;
    DWORD value;
    BYTE  in_use;
} PrefixEntry;

static PrefixEntry g_prefix_table[PREFIX_TABLE_MAX];
static DWORD g_prefix_count = 0;

static char g_format_buf[INET6_ADDRSTRLEN];
static BYTE g_scratch[SCRATCH_BUF_SIZE];

/* ---- Basic module info & scratch access ---- */

WASM_EXPORT
DWORD tcpip6_get_version(void) {
    return 0x05010006u;
}

WASM_EXPORT
BYTE *tcpip6_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT
DWORD tcpip6_scratch_size(void) {
    return SCRATCH_BUF_SIZE;
}

/* ---- Well-known address getters ---- */

WASM_EXPORT
void tcpip6_get_unspecified_addr(BYTE *out16) {
    if (out16) mem_copy(out16, g_unspecified, 16);
}

WASM_EXPORT
void tcpip6_get_loopback_addr(BYTE *out16) {
    if (out16) mem_copy(out16, g_loopback, 16);
}

WASM_EXPORT
void tcpip6_get_all_nodes_node_local(BYTE *out16) {
    if (out16) mem_copy(out16, g_all_nodes_node_local, 16);
}

WASM_EXPORT
void tcpip6_get_all_nodes_link_local(BYTE *out16) {
    if (out16) mem_copy(out16, g_all_nodes_link_local, 16);
}

WASM_EXPORT
void tcpip6_get_all_routers_link_local(BYTE *out16) {
    if (out16) mem_copy(out16, g_all_routers_link_local, 16);
}

WASM_EXPORT
void tcpip6_get_link_local_prefix(BYTE *out16) {
    if (out16) mem_copy(out16, g_link_local_prefix, 16);
}

WASM_EXPORT
void tcpip6_get_site_local_prefix(BYTE *out16) {
    if (out16) mem_copy(out16, g_site_local_prefix, 16);
}

WASM_EXPORT
void tcpip6_get_6to4_prefix(BYTE *out16) {
    if (out16) mem_copy(out16, g_6to4_prefix, 16);
}

WASM_EXPORT
void tcpip6_get_v4_mapped_prefix(BYTE *out16) {
    if (out16) mem_copy(out16, g_v4_mapped_prefix, 16);
}

/* ---- Comparison & address construction (ip6def.h, subr.c) ---- */

WASM_EXPORT
INT tcpip6_addr_equal(const BYTE *a16, const BYTE *b16) {
    DWORD i;
    if (!a16 || !b16) return 0;
    for (i = 0; i < 16; i++) {
        if (a16[i] != b16[i]) return 0;
    }
    return 1;
}

WASM_EXPORT
INT tcpip6_addr_lteq(const BYTE *a16, const BYTE *b16) {
    DWORD i;
    if (!a16 || !b16) return 0;
    for (i = 0; i < 16; i++) {
        if (a16[i] < b16[i]) return 1;
        if (a16[i] > b16[i]) return 0;
    }
    return 1;
}

WASM_EXPORT
void tcpip6_create_v4_compatible(BYTE *out16, DWORD v4_addr_nbo) {
    if (!out16) return;
    mem_zero(out16, 12);
    /* Store the raw 32-bit network-order IPv4 value as little-endian bytes
     * matching Win32 IPAddr layout (first octet in low byte). */
    out16[12] = (BYTE)(v4_addr_nbo & 0xffu);
    out16[13] = (BYTE)((v4_addr_nbo >> 8) & 0xffu);
    out16[14] = (BYTE)((v4_addr_nbo >> 16) & 0xffu);
    out16[15] = (BYTE)((v4_addr_nbo >> 24) & 0xffu);
}

WASM_EXPORT
void tcpip6_create_v4_mapped(BYTE *out16, DWORD v4_addr_nbo) {
    if (!out16) return;
    mem_zero(out16, 10);
    out16[10] = 0xffu;
    out16[11] = 0xffu;
    out16[12] = (BYTE)(v4_addr_nbo & 0xffu);
    out16[13] = (BYTE)((v4_addr_nbo >> 8) & 0xffu);
    out16[14] = (BYTE)((v4_addr_nbo >> 16) & 0xffu);
    out16[15] = (BYTE)((v4_addr_nbo >> 24) & 0xffu);
}

WASM_EXPORT
DWORD tcpip6_extract_v4_addr(const BYTE *addr16) {
    if (!addr16) return 0;
    return (DWORD)addr16[12] |
           ((DWORD)addr16[13] << 8) |
           ((DWORD)addr16[14] << 16) |
           ((DWORD)addr16[15] << 24);
}

WASM_EXPORT
DWORD tcpip6_extract_6to4_addr(const BYTE *addr16) {
    if (!addr16) return 0;
    return (DWORD)addr16[2] |
           ((DWORD)addr16[3] << 8) |
           ((DWORD)addr16[4] << 16) |
           ((DWORD)addr16[5] << 24);
}

WASM_EXPORT
void tcpip6_create_solicited_node_mcast(const BYTE *addr16, BYTE *out_mcast16) {
    if (!addr16 || !out_mcast16) return;
    mem_zero(out_mcast16, 16);
    out_mcast16[0]  = 0xffu;
    out_mcast16[1]  = (BYTE)ADE_LINK_LOCAL;
    out_mcast16[11] = 0x01u;
    out_mcast16[12] = 0xffu;
    out_mcast16[13] = addr16[13];
    out_mcast16[14] = addr16[14];
    out_mcast16[15] = addr16[15];
}

/* ---- Embedded IPv4 helpers (ip6def.h) ---- */

static INT is_v4_multicast(DWORD addr) {
    return (addr & 0x000000f0u) == 0x000000e0u;
}

static INT is_v4_broadcast(DWORD addr) {
    return addr == 0xffffffffu;
}

static INT is_v4_loopback(DWORD addr) {
    return (addr & 0x000000ffu) == 0x0000007fu;
}

static INT is_v4_unspecified(DWORD addr) {
    return (addr & 0x000000ffu) == 0x00000000u;
}

/* ---- Address classification (ip6def.h, subr.c) ---- */

WASM_EXPORT
INT tcpip6_is_unspecified(const BYTE *addr16) {
    return tcpip6_addr_equal(addr16, g_unspecified);
}

WASM_EXPORT
INT tcpip6_is_loopback(const BYTE *addr16) {
    return tcpip6_addr_equal(addr16, g_loopback);
}

WASM_EXPORT
INT tcpip6_is_global(const BYTE *addr16) {
    DWORD high;
    if (!addr16) return 0;
    high = (DWORD)(addr16[0] & 0xf0u);
    return (high != 0u) && (high != 0xf0u);
}

WASM_EXPORT
INT tcpip6_is_multicast(const BYTE *addr16) {
    if (!addr16) return 0;
    return addr16[0] == 0xffu;
}

WASM_EXPORT
INT tcpip6_is_link_local(const BYTE *addr16) {
    if (!addr16) return 0;
    return (addr16[0] == 0xfeu) && ((addr16[1] & 0xc0u) == 0x80u);
}

WASM_EXPORT
INT tcpip6_is_link_local_multicast(const BYTE *addr16) {
    if (!addr16) return 0;
    return tcpip6_is_multicast(addr16) && ((addr16[1] & 0x0fu) == ADE_LINK_LOCAL);
}

WASM_EXPORT
INT tcpip6_is_interface_local_multicast(const BYTE *addr16) {
    if (!addr16) return 0;
    return tcpip6_is_multicast(addr16) && ((addr16[1] & 0x0fu) == ADE_INTERFACE_LOCAL);
}

WASM_EXPORT
INT tcpip6_is_solicited_node_multicast(const BYTE *addr16) {
    if (!addr16) return 0;
    return (addr16[0] == 0xffu) &&
           (addr16[1] == (BYTE)ADE_LINK_LOCAL) &&
           (read_be16(addr16 + 2) == 0) &&
           (read_be16(addr16 + 4) == 0) &&
           (read_be16(addr16 + 6) == 0) &&
           (read_be16(addr16 + 8) == 0) &&
           (addr16[10] == 0x00u) &&
           (addr16[11] == 0x01u) &&
           (addr16[12] == 0xffu);
}

WASM_EXPORT
INT tcpip6_is_site_local(const BYTE *addr16) {
    if (!addr16) return 0;
    return (addr16[0] == 0xfeu) && ((addr16[1] & 0xc0u) == 0xc0u);
}

WASM_EXPORT
INT tcpip6_is_site_local_multicast(const BYTE *addr16) {
    if (!addr16) return 0;
    return tcpip6_is_multicast(addr16) && ((addr16[1] & 0x0fu) == ADE_SITE_LOCAL);
}

WASM_EXPORT
INT tcpip6_is_eui64(const BYTE *addr16) {
    if (!addr16) return 0;
    return ((addr16[0] & 0xe0u) != 0) && !tcpip6_is_multicast(addr16);
}

WASM_EXPORT
INT tcpip6_is_subnet_router_anycast(const BYTE *addr16) {
    if (!addr16) return 0;
    return tcpip6_is_eui64(addr16) &&
           (read_be16(addr16 + 8) == 0) &&
           (read_be16(addr16 + 10) == 0) &&
           (read_be16(addr16 + 12) == 0) &&
           (read_be16(addr16 + 14) == 0);
}

WASM_EXPORT
INT tcpip6_is_subnet_reserved_anycast(const BYTE *addr16) {
    if (!addr16) return 0;
    /* In NT 5.1 subr.c (little-endian s6_words), s6_words[4] == 0xfffd
     * corresponds to network bytes fd ff, and s6_words[7] & 0x80ff == 0x80ff
     * corresponds to byte[14] == 0xff && (byte[15] & 0x80) == 0x80 (RFC 2526). */
    return tcpip6_is_eui64(addr16) &&
           (addr16[8] == 0xfdu) && (addr16[9] == 0xffu) &&
           (addr16[10] == 0xffu) && (addr16[11] == 0xffu) &&
           (addr16[12] == 0xffu) && (addr16[13] == 0xffu) &&
           (addr16[14] == 0xffu) && ((addr16[15] & 0x80u) == 0x80u);
}

WASM_EXPORT
INT tcpip6_is_known_anycast(const BYTE *addr16) {
    return tcpip6_is_subnet_router_anycast(addr16) ||
           tcpip6_is_subnet_reserved_anycast(addr16);
}

WASM_EXPORT
INT tcpip6_is_v4_compatible(const BYTE *addr16) {
    if (!addr16) return 0;
    return (read_be32(addr16) == 0) &&
           (read_be32(addr16 + 4) == 0) &&
           (read_be32(addr16 + 8) == 0) &&
           (addr16[12] != 0);
}

WASM_EXPORT
INT tcpip6_is_v4_mapped(const BYTE *addr16) {
    if (!addr16) return 0;
    return (read_be32(addr16) == 0) &&
           (read_be32(addr16 + 4) == 0) &&
           (addr16[8] == 0) && (addr16[9] == 0) &&
           (addr16[10] == 0xffu) && (addr16[11] == 0xffu);
}

WASM_EXPORT
INT tcpip6_is_6to4(const BYTE *addr16) {
    if (!addr16) return 0;
    /* NT 5.1 s6_words[0] == 0x0220 in LE => network bytes 0x20, 0x02. */
    return (addr16[0] == 0x20u) && (addr16[1] == 0x02u);
}

WASM_EXPORT
INT tcpip6_is_isatap(const BYTE *addr16) {
    if (!addr16) return 0;
    /* NT 5.1: (s6_words[4] & 0xFFFD) == 0x0000 && s6_words[5] == 0xfe5e in LE
     * => bytes 8..11 are (0x00 or 0x02), 0x00, 0x5e, 0xfe. */
    return ((addr16[8] & 0xfdu) == 0x00u) &&
           (addr16[9] == 0x00u) &&
           (addr16[10] == 0x5eu) &&
           (addr16[11] == 0xfeu);
}

WASM_EXPORT
INT tcpip6_is_invalid_source(const BYTE *addr16) {
    DWORD v4_addr;
    if (!addr16) return 1;

    if (tcpip6_is_multicast(addr16)) {
        return 1;
    }

    if (tcpip6_is_isatap(addr16) ||
        tcpip6_is_v4_compatible(addr16) ||
        tcpip6_is_v4_mapped(addr16) ||
        ((read_be32(addr16) == 0) && (read_be32(addr16 + 4) == 0) &&
         (addr16[8] == 0xffu) && (addr16[9] == 0xffu) &&
         (addr16[10] == 0x00u) && (addr16[11] == 0x00u))) {
        v4_addr = tcpip6_extract_v4_addr(addr16);
    } else if (tcpip6_is_6to4(addr16)) {
        v4_addr = tcpip6_extract_6to4_addr(addr16);
    } else {
        return 0;
    }

    return is_v4_multicast(v4_addr) || is_v4_broadcast(v4_addr) ||
           is_v4_loopback(v4_addr) || is_v4_unspecified(v4_addr);
}

WASM_EXPORT
WORD tcpip6_v4_addr_scope(DWORD v4_addr_nbo) {
    if ((v4_addr_nbo & 0x0000ffffu) == 0x0000fea9u) return (WORD)ADE_LINK_LOCAL;
    if ((v4_addr_nbo & 0x000000ffu) == 0x0000000au) return (WORD)ADE_SITE_LOCAL;
    if ((v4_addr_nbo & 0x0000f0ffu) == 0x000010acu) return (WORD)ADE_SITE_LOCAL;
    if ((v4_addr_nbo & 0x0000ffffu) == 0x0000a8c0u) return (WORD)ADE_SITE_LOCAL;
    if ((v4_addr_nbo & 0x000000ffu) == 0x0000007fu) return (WORD)ADE_LINK_LOCAL;
    return (WORD)ADE_GLOBAL;
}

WASM_EXPORT
INT tcpip6_is_not_manual(const BYTE *addr16) {
    if (!addr16) return 1;
    return tcpip6_is_multicast(addr16) ||
           tcpip6_is_unspecified(addr16) ||
           tcpip6_is_loopback(addr16) ||
           (tcpip6_is_v4_compatible(addr16) &&
            (tcpip6_v4_addr_scope(tcpip6_extract_v4_addr(addr16)) != ADE_GLOBAL)) ||
           (tcpip6_is_6to4(addr16) &&
            (tcpip6_v4_addr_scope(tcpip6_extract_6to4_addr(addr16)) != ADE_GLOBAL));
}

WASM_EXPORT
WORD tcpip6_multicast_scope(const BYTE *addr16) {
    if (!addr16) return 0;
    return (WORD)(addr16[1] & 0x0fu);
}

WASM_EXPORT
WORD tcpip6_unicast_scope(const BYTE *addr16) {
    if (!addr16) return (WORD)ADE_GLOBAL;
    if (tcpip6_is_link_local(addr16)) return (WORD)ADE_LINK_LOCAL;
    if (tcpip6_is_site_local(addr16)) return (WORD)ADE_SITE_LOCAL;
    if (tcpip6_is_loopback(addr16))   return (WORD)ADE_LINK_LOCAL;
    return (WORD)ADE_GLOBAL;
}

WASM_EXPORT
WORD tcpip6_addr_scope(const BYTE *addr16) {
    if (!addr16) return 0;
    if (tcpip6_is_multicast(addr16)) return tcpip6_multicast_scope(addr16);
    return tcpip6_unicast_scope(addr16);
}

WASM_EXPORT
WORD tcpip6_addr_type(const BYTE *addr16) {
    if (!addr16) return (WORD)ADE_UNICAST;
    if (tcpip6_is_multicast(addr16)) return (WORD)ADE_MULTICAST;
    if (tcpip6_is_known_anycast(addr16)) return (WORD)ADE_ANYCAST;
    return (WORD)ADE_UNICAST;
}

WASM_EXPORT
DWORD tcpip6_classify_addr(const BYTE *addr16) {
    DWORD flags = 0;
    if (!addr16) return 0;
    if (tcpip6_is_unspecified(addr16))               flags |= IP6_FLAG_UNSPECIFIED;
    if (tcpip6_is_loopback(addr16))                  flags |= IP6_FLAG_LOOPBACK;
    if (tcpip6_is_global(addr16))                    flags |= IP6_FLAG_GLOBAL;
    if (tcpip6_is_multicast(addr16))                 flags |= IP6_FLAG_MULTICAST;
    if (tcpip6_is_link_local(addr16))                flags |= IP6_FLAG_LINK_LOCAL;
    if (tcpip6_is_link_local_multicast(addr16))      flags |= IP6_FLAG_LINK_LOCAL_MC;
    if (tcpip6_is_interface_local_multicast(addr16)) flags |= IP6_FLAG_IF_LOCAL_MC;
    if (tcpip6_is_solicited_node_multicast(addr16))  flags |= IP6_FLAG_SOLICITED_NODE_MC;
    if (tcpip6_is_site_local(addr16))                flags |= IP6_FLAG_SITE_LOCAL;
    if (tcpip6_is_site_local_multicast(addr16))      flags |= IP6_FLAG_SITE_LOCAL_MC;
    if (tcpip6_is_v4_compatible(addr16))             flags |= IP6_FLAG_V4_COMPATIBLE;
    if (tcpip6_is_v4_mapped(addr16))                 flags |= IP6_FLAG_V4_MAPPED;
    if (tcpip6_is_6to4(addr16))                      flags |= IP6_FLAG_6TO4;
    if (tcpip6_is_isatap(addr16))                    flags |= IP6_FLAG_ISATAP;
    if (tcpip6_is_eui64(addr16))                     flags |= IP6_FLAG_EUI64;
    if (tcpip6_is_known_anycast(addr16))             flags |= IP6_FLAG_KNOWN_ANYCAST;
    if (tcpip6_is_invalid_source(addr16))            flags |= IP6_FLAG_INVALID_SOURCE;
    if (tcpip6_is_not_manual(addr16))                flags |= IP6_FLAG_NOT_MANUAL;
    return flags;
}

WASM_EXPORT
DWORD tcpip6_determine_scope_id(
    const BYTE *addr16,
    DWORD is_loop_if,
    const DWORD *zone_indices16)
{
    WORD scope;
    if (!addr16 || !zone_indices16) return 0;
    if (tcpip6_is_loopback(addr16) && is_loop_if) return 0;
    scope = tcpip6_addr_scope(addr16);
    if (scope == ADE_GLOBAL) return 0;
    if (scope >= ADE_NUM_SCOPES) return 0;
    return zone_indices16[scope];
}

/* ---- Prefix operations (subr.c) ---- */

WASM_EXPORT
INT tcpip6_has_prefix(const BYTE *addr16, const BYTE *prefix16, DWORD prefix_len) {
    DWORD i = 0;
    if (!addr16 || !prefix16 || prefix_len > 128u) return 0;

    while (prefix_len > 8u) {
        if (addr16[i] != prefix16[i]) return 0;
        i++;
        prefix_len -= 8u;
    }

    if (prefix_len > 0u) {
        BYTE shift = (BYTE)(8u - prefix_len);
        if ((addr16[i] >> shift) != (prefix16[i] >> shift)) return 0;
    }
    return 1;
}

WASM_EXPORT
void tcpip6_copy_prefix(BYTE *out16, const BYTE *prefix16, DWORD prefix_len) {
    DWORD pl_bytes, pl_rem, i;
    if (!out16 || !prefix16) return;
    if (prefix_len > 128u) prefix_len = 128u;

    pl_bytes = prefix_len / 8u;
    pl_rem = prefix_len % 8u;
    for (i = 0; i < 16u; i++) {
        if (i < pl_bytes) {
            out16[i] = prefix16[i];
        } else {
            out16[i] = 0;
        }
    }
    if (pl_rem != 0u) {
        out16[pl_bytes] = (BYTE)(prefix16[pl_bytes] & (BYTE)(0xffu << (8u - pl_rem)));
    }
}

WASM_EXPORT
void tcpip6_prefix_mask(BYTE *out16, DWORD prefix_len) {
    DWORD pl_bytes, pl_rem, i;
    if (!out16) return;
    if (prefix_len > 128u) prefix_len = 128u;

    pl_bytes = prefix_len / 8u;
    pl_rem = prefix_len % 8u;
    for (i = 0; i < 16u; i++) {
        if (i < pl_bytes) {
            out16[i] = 0xffu;
        } else {
            out16[i] = 0;
        }
    }
    if (pl_rem != 0u) {
        out16[pl_bytes] = (BYTE)(0xffu << (8u - pl_rem));
    }
}

WASM_EXPORT
DWORD tcpip6_common_prefix_len(const BYTE *a16, const BYTE *b16) {
    DWORD i, j;
    if (!a16 || !b16) return 0;

    for (i = 0; i < 16u; i++) {
        if (a16[i] != b16[i]) {
            for (j = 0; j < 8u; j++) {
                BYTE mask = (BYTE)(1u << (7u - j));
                if ((a16[i] & mask) != (b16[i] & mask)) {
                    return i * 8u + j;
                }
            }
        }
    }
    return 128u;
}

WASM_EXPORT
INT tcpip6_intersect_prefix(
    const BYTE *p1_16, DWORD len1,
    const BYTE *p2_16, DWORD len2)
{
    DWORD min_len = (len1 < len2) ? len1 : len2;
    return tcpip6_has_prefix(p1_16, p2_16, min_len);
}

WASM_EXPORT
INT tcpip6_is_extension_header(BYTE next_header) {
    return (next_header == IP_PROTOCOL_HOP_BY_HOP) ||
           (next_header == IP_PROTOCOL_ROUTING) ||
           (next_header == IP_PROTOCOL_FRAGMENT) ||
           (next_header == IP_PROTOCOL_DEST_OPTS) ||
           (next_header == IP_PROTOCOL_ESP) ||
           (next_header == IP_PROTOCOL_AH);
}

/* ---- Static Longest-Prefix Match (LPM) table ---- */

WASM_EXPORT
void tcpip6_prefix_table_reset(void) {
    mem_zero(g_prefix_table, sizeof(g_prefix_table));
    g_prefix_count = 0;
}

WASM_EXPORT
DWORD tcpip6_prefix_table_count(void) {
    return g_prefix_count;
}

WASM_EXPORT
INT tcpip6_prefix_table_add(const BYTE *prefix16, DWORD prefix_len, DWORD value) {
    DWORD i;
    if (!prefix16 || prefix_len > 128u) return -1;

    /* Update existing identical prefix if present. */
    for (i = 0; i < PREFIX_TABLE_MAX; i++) {
        if (g_prefix_table[i].in_use &&
            g_prefix_table[i].prefix_len == prefix_len &&
            tcpip6_has_prefix(g_prefix_table[i].prefix, prefix16, prefix_len)) {
            g_prefix_table[i].value = value;
            return (INT)i;
        }
    }

    for (i = 0; i < PREFIX_TABLE_MAX; i++) {
        if (!g_prefix_table[i].in_use) {
            tcpip6_copy_prefix(g_prefix_table[i].prefix, prefix16, prefix_len);
            g_prefix_table[i].prefix_len = prefix_len;
            g_prefix_table[i].value = value;
            g_prefix_table[i].in_use = 1u;
            g_prefix_count++;
            return (INT)i;
        }
    }
    return -1;
}

WASM_EXPORT
INT tcpip6_prefix_table_lookup(
    const BYTE *addr16,
    DWORD *out_value,
    DWORD *out_match_len)
{
    DWORD i;
    INT best_idx = -1;
    INT best_len = -1;
    if (!addr16) return -1;

    for (i = 0; i < PREFIX_TABLE_MAX; i++) {
        if (!g_prefix_table[i].in_use) continue;
        if ((INT)g_prefix_table[i].prefix_len > best_len &&
            tcpip6_has_prefix(addr16, g_prefix_table[i].prefix, g_prefix_table[i].prefix_len)) {
            best_len = (INT)g_prefix_table[i].prefix_len;
            best_idx = (INT)i;
        }
    }

    if (best_idx >= 0) {
        if (out_value) *out_value = g_prefix_table[best_idx].value;
        if (out_match_len) *out_match_len = (DWORD)best_len;
    }
    return best_idx;
}

/* ---- RFC 4291 / RFC 5952 IPv6 string parsing & formatting ---- */

static INT hex_digit_value(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static INT parse_ipv4_dotted(const char *s, const char **end_out, BYTE out4[4]) {
    DWORD octet_idx;
    for (octet_idx = 0; octet_idx < 4u; octet_idx++) {
        DWORD val = 0;
        DWORD digits = 0;
        if (*s < '0' || *s > '9') return 0;
        /* Reject leading zeros like "01" */
        if (*s == '0' && s[1] >= '0' && s[1] <= '9') return 0;
        while (*s >= '0' && *s <= '9') {
            val = val * 10u + (DWORD)(*s - '0');
            if (val > 255u) return 0;
            digits++;
            s++;
        }
        if (digits == 0u) return 0;
        out4[octet_idx] = (BYTE)val;
        if (octet_idx < 3u) {
            if (*s != '.') return 0;
            s++;
        }
    }
    *end_out = s;
    return 1;
}

static INT parse_v6_core(const char *str, const char **end_out, BYTE *out16) {
    WORD words[8];
    DWORD count = 0;
    INT compress_pos = -1;
    const char *s = str;
    DWORD i, tail_count;

    if (!str || !out16) return 0;
    mem_zero(words, sizeof(words));

    /* Handle leading "::" */
    if (s[0] == ':') {
        if (s[1] != ':') return 0;
        compress_pos = 0;
        s += 2;
        if (*s == '\0' || *s == '%' || *s == '/') {
            mem_zero(out16, 16);
            if (end_out) *end_out = s;
            return 1;
        }
    }

    while (count < 8u) {
        const char *group_start = s;
        DWORD val = 0;
        DWORD digits = 0;
        INT d;

        /* Try reading hex digits */
        while ((d = hex_digit_value(*s)) >= 0) {
            val = (val << 4) | (DWORD)d;
            digits++;
            if (digits > 4u) return 0;
            s++;
        }

        /* Embedded IPv4 dotted-quad (allowed only at end, filling 2 words) */
        if (*s == '.') {
            BYTE v4[4];
            const char *v4_end = NULL;
            if (count > 6u) return 0;
            if (!parse_ipv4_dotted(group_start, &v4_end, v4)) return 0;
            words[count++] = (WORD)(((WORD)v4[0] << 8) | (WORD)v4[1]);
            words[count++] = (WORD)(((WORD)v4[2] << 8) | (WORD)v4[3]);
            s = v4_end;
            break;
        }

        if (digits == 0u) return 0;
        words[count++] = (WORD)val;

        if (*s == '\0' || *s == '%' || *s == '/') {
            break;
        }
        if (*s != ':') return 0;
        s++;

        if (*s == ':') {
            if (compress_pos >= 0) return 0; /* Only one "::" allowed */
            compress_pos = (INT)count;
            s++;
            if (*s == '\0' || *s == '%' || *s == '/') {
                break;
            }
        }
    }

    if (compress_pos >= 0) {
        if (count >= 8u) return 0; /* "::" must replace at least one 16-bit group */
        tail_count = count - (DWORD)compress_pos;
        /* Shift tail to end of 8-word array and zero the gap */
        for (i = 0; i < tail_count; i++) {
            words[7u - i] = words[count - 1u - i];
        }
        for (i = (DWORD)compress_pos; i < 8u - tail_count; i++) {
            words[i] = 0;
        }
    } else {
        if (count != 8u) return 0;
    }

    for (i = 0; i < 8u; i++) {
        write_be16(out16 + (i * 2u), words[i]);
    }
    if (end_out) *end_out = s;
    return 1;
}

WASM_EXPORT
INT tcpip6_parse_addr(const char *str, BYTE *out16) {
    const char *end = NULL;
    if (!parse_v6_core(str, &end, out16)) return 0;
    return (*end == '\0') ? 1 : 0;
}

WASM_EXPORT
INT tcpip6_parse_addr_zone(const char *str, BYTE *out16, DWORD *out_zone) {
    const char *end = NULL;
    DWORD zone = 0;
    if (!parse_v6_core(str, &end, out16)) return 0;
    if (*end == '%') {
        const char *z = end + 1;
        DWORD digits = 0;
        if (*z == '\0') return 0;
        while (*z >= '0' && *z <= '9') {
            DWORD next = zone * 10u + (DWORD)(*z - '0');
            if (next < zone) return 0;
            zone = next;
            digits++;
            z++;
        }
        if (digits == 0u || *z != '\0') return 0;
    } else if (*end != '\0') {
        return 0;
    }
    if (out_zone) *out_zone = zone;
    return 1;
}

WASM_EXPORT
INT tcpip6_parse_cidr(const char *str, BYTE *out16, DWORD *out_prefix_len) {
    const char *end = NULL;
    DWORD plen = 0;
    DWORD digits = 0;
    const char *p;
    if (!parse_v6_core(str, &end, out16)) return 0;
    if (*end != '/') return 0;
    p = end + 1;
    if (*p < '0' || *p > '9') return 0;
    while (*p >= '0' && *p <= '9') {
        plen = plen * 10u + (DWORD)(*p - '0');
        if (plen > 128u) return 0;
        digits++;
        p++;
    }
    if (digits == 0u || *p != '\0') return 0;
    if (out_prefix_len) *out_prefix_len = plen;
    return 1;
}

static DWORD write_hex_group(char *dst, WORD v, INT pad4) {
    static const char hex[] = "0123456789abcdef";
    DWORD n = 0;
    INT started = pad4;
    INT shift;
    for (shift = 12; shift >= 0; shift -= 4) {
        DWORD nibble = (v >> shift) & 0x0fu;
        if (nibble != 0u || started || shift == 0) {
            dst[n++] = hex[nibble];
            started = 1;
        }
    }
    return n;
}

static DWORD write_dec_u32(char *dst, DWORD v) {
    char rev[12];
    DWORD rn = 0;
    DWORD n = 0;
    if (v == 0u) {
        dst[0] = '0';
        return 1u;
    }
    while (v > 0u) {
        rev[rn++] = (char)('0' + (v % 10u));
        v /= 10u;
    }
    while (rn > 0u) {
        dst[n++] = rev[--rn];
    }
    return n;
}

static DWORD format_v6_rfc5952(const BYTE *addr16, char *out_buf, DWORD out_len) {
    WORD words[8];
    char tmp[INET6_ADDRSTRLEN];
    DWORD pos = 0;
    INT best_start = -1;
    INT best_len = 0;
    INT cur_start = -1;
    INT cur_len = 0;
    INT i;
    INT is_mapped;

    if (!addr16 || !out_buf || out_len == 0u) return 0u;

    for (i = 0; i < 8; i++) {
        words[i] = read_be16(addr16 + (DWORD)(i * 2));
    }

    is_mapped = tcpip6_is_v4_mapped(addr16);
    if (is_mapped) {
        /* Canonical IPv4-mapped IPv6 form: ::ffff:a.b.c.d */
        const char prefix[] = "::ffff:";
        for (i = 0; i < 7; i++) tmp[pos++] = prefix[i];
        pos += write_dec_u32(tmp + pos, addr16[12]);
        tmp[pos++] = '.';
        pos += write_dec_u32(tmp + pos, addr16[13]);
        tmp[pos++] = '.';
        pos += write_dec_u32(tmp + pos, addr16[14]);
        tmp[pos++] = '.';
        pos += write_dec_u32(tmp + pos, addr16[15]);
        tmp[pos] = '\0';
    } else {
        /* RFC 5952 section 4.2: find longest run of zero 16-bit fields (>= 2).
         * Ties keep the leftmost run (strict >). */
        for (i = 0; i < 8; i++) {
            if (words[i] == 0u) {
                if (cur_start < 0) {
                    cur_start = i;
                    cur_len = 1;
                } else {
                    cur_len++;
                }
                if (cur_len > best_len) {
                    best_start = cur_start;
                    best_len = cur_len;
                }
            } else {
                cur_start = -1;
                cur_len = 0;
            }
        }
        if (best_len < 2) {
            best_start = -1;
            best_len = 0;
        }

        i = 0;
        while (i < 8) {
            if (i == best_start) {
                tmp[pos++] = ':';
                tmp[pos++] = ':';
                i += best_len;
                continue;
            }
            if (i > 0 && !(i == best_start + best_len && best_start >= 0)) {
                tmp[pos++] = ':';
            }
            pos += write_hex_group(tmp + pos, words[i], 0);
            i++;
        }
        tmp[pos] = '\0';
    }

    if (pos + 1u > out_len) return 0u;
    mem_copy(out_buf, tmp, pos + 1u);
    return pos;
}

WASM_EXPORT
DWORD tcpip6_format_addr(const BYTE *addr16, char *out_buf, DWORD out_len) {
    return format_v6_rfc5952(addr16, out_buf, out_len);
}

WASM_EXPORT
DWORD tcpip6_format_addr_zone(
    const BYTE *addr16,
    DWORD zone_id,
    char *out_buf,
    DWORD out_len)
{
    DWORD n;
    char zbuf[16];
    DWORD zn = 0;
    if (!addr16 || !out_buf || out_len == 0u) return 0u;

    n = format_v6_rfc5952(addr16, out_buf, out_len);
    if (n == 0u) return 0u;
    if (zone_id == 0u) return n;

    zbuf[zn++] = '%';
    zn += write_dec_u32(zbuf + zn, zone_id);
    if (n + zn + 1u > out_len) return 0u;
    mem_copy(out_buf + n, zbuf, zn);
    out_buf[n + zn] = '\0';
    return n + zn;
}

WASM_EXPORT
DWORD tcpip6_format_addr_full(const BYTE *addr16, char *out_buf, DWORD out_len) {
    DWORD i;
    DWORD pos = 0;
    if (!addr16 || !out_buf || out_len < 40u) return 0u;

    for (i = 0; i < 8u; i++) {
        if (i > 0u) out_buf[pos++] = ':';
        pos += write_hex_group(out_buf + pos, read_be16(addr16 + i * 2u), 1);
    }
    out_buf[pos] = '\0';
    return pos;
}

WASM_EXPORT
char *tcpip6_format_addr_static(const BYTE *addr16) {
    if (!addr16) {
        g_format_buf[0] = '\0';
        return g_format_buf;
    }
    if (format_v6_rfc5952(addr16, g_format_buf, INET6_ADDRSTRLEN) == 0u) {
        g_format_buf[0] = '\0';
    }
    return g_format_buf;
}

/* ---- IPv6 40-byte header pack / parse / validate (ip6.h) ---- */

WASM_EXPORT
DWORD tcpip6_pack_header(
    BYTE *out40,
    BYTE traffic_class,
    DWORD flow_label,
    WORD payload_len,
    BYTE next_header,
    BYTE hop_limit,
    const BYTE *src16,
    const BYTE *dst16)
{
    DWORD vcf;
    if (!out40 || !src16 || !dst16) return 0u;

    vcf = (6u << 28) | ((DWORD)traffic_class << 20) | (flow_label & 0x000fffffu);
    write_be32(out40, vcf);
    write_be16(out40 + 4, payload_len);
    out40[6] = next_header;
    out40[7] = hop_limit;
    mem_copy(out40 + 8, src16, 16);
    mem_copy(out40 + 24, dst16, 16);
    return IPV6_HEADER_SIZE;
}

WASM_EXPORT
INT tcpip6_parse_header(
    const BYTE *hdr40,
    DWORD hdr_len,
    BYTE *out_version,
    BYTE *out_traffic_class,
    DWORD *out_flow_label,
    WORD *out_payload_len,
    BYTE *out_next_header,
    BYTE *out_hop_limit,
    BYTE *out_src16,
    BYTE *out_dst16)
{
    DWORD vcf;
    BYTE ver;
    if (!hdr40 || hdr_len < IPV6_HEADER_SIZE) return 0;

    vcf = read_be32(hdr40);
    ver = (BYTE)((vcf >> 28) & 0x0fu);
    if (ver != 6u) return 0;

    if (out_version)       *out_version = ver;
    if (out_traffic_class) *out_traffic_class = (BYTE)((vcf >> 20) & 0xffu);
    if (out_flow_label)    *out_flow_label = vcf & 0x000fffffu;
    if (out_payload_len)   *out_payload_len = read_be16(hdr40 + 4);
    if (out_next_header)   *out_next_header = hdr40[6];
    if (out_hop_limit)     *out_hop_limit = hdr40[7];
    if (out_src16)         mem_copy(out_src16, hdr40 + 8, 16);
    if (out_dst16)         mem_copy(out_dst16, hdr40 + 24, 16);
    return 1;
}

WASM_EXPORT
INT tcpip6_validate_header(const BYTE *pkt, DWORD pkt_len) {
    DWORD vcf;
    WORD payload_len;
    if (!pkt) return -1;
    if (pkt_len < IPV6_HEADER_SIZE) return -2;

    vcf = read_be32(pkt);
    if (((vcf >> 28) & 0x0fu) != 6u) return -3;

    payload_len = read_be16(pkt + 4);
    if (IPV6_HEADER_SIZE + (DWORD)payload_len > pkt_len) return -4;

    if (tcpip6_is_multicast(pkt + 8)) return -5;
    return 0;
}

/* ---- RFC 2460 pseudo-header checksum (subr.c ChecksumPacket) ---- */

static WORD fold_checksum(DWORD sum) {
    sum = (sum >> 16) + (sum & 0xffffu);
    sum += (sum >> 16);
    return (WORD)(~sum & 0xffffu);
}

static DWORD sum_bytes_be(const BYTE *data, DWORD len, DWORD sum) {
    DWORD i = 0;
    while (i + 1u < len) {
        sum += ((DWORD)data[i] << 8) | (DWORD)data[i + 1u];
        i += 2u;
    }
    if (i < len) {
        sum += ((DWORD)data[i] << 8);
    }
    return sum;
}

WASM_EXPORT
DWORD tcpip6_ones_comp_sum(const BYTE *data, DWORD len, DWORD initial_sum) {
    if (!data || len == 0u) return initial_sum;
    return sum_bytes_be(data, len, initial_sum);
}

static DWORD pseudo_header_sum(
    const BYTE *src16,
    const BYTE *dst16,
    DWORD upper_layer_len,
    BYTE next_header)
{
    DWORD sum = 0;
    sum = sum_bytes_be(src16, 16u, sum);
    sum = sum_bytes_be(dst16, 16u, sum);
    sum += (upper_layer_len >> 16) & 0xffffu;
    sum += upper_layer_len & 0xffffu;
    sum += (DWORD)next_header;
    return sum;
}

WASM_EXPORT
WORD tcpip6_pseudo_header_checksum(
    const BYTE *src16,
    const BYTE *dst16,
    DWORD upper_layer_len,
    BYTE next_header,
    const BYTE *payload,
    DWORD payload_len)
{
    DWORD sum;
    WORD cksum;
    if (!src16 || !dst16) return 0u;
    if (payload_len > 0u && !payload) return 0u;

    sum = pseudo_header_sum(src16, dst16, upper_layer_len, next_header);
    sum = sum_bytes_be(payload, payload_len, sum);
    cksum = fold_checksum(sum);
    if (cksum == 0u) cksum = 0xffffu;
    return cksum;
}

WASM_EXPORT
INT tcpip6_verify_checksum(
    const BYTE *src16,
    const BYTE *dst16,
    BYTE next_header,
    const BYTE *payload,
    DWORD payload_len)
{
    DWORD sum;
    if (!src16 || !dst16 || !payload || payload_len == 0u) return 0;

    sum = pseudo_header_sum(src16, dst16, payload_len, next_header);
    sum = sum_bytes_be(payload, payload_len, sum);
    sum = (sum >> 16) + (sum & 0xffffu);
    sum += (sum >> 16);
    return ((WORD)(sum & 0xffffu) == 0xffffu) ? 1 : 0;
}

/* ---- ICMPv6 Echo & Neighbor Discovery builders (icmp.c, neighbor.h) ---- */

WASM_EXPORT
DWORD tcpip6_build_icmpv6_echo(
    BYTE *out_buf,
    DWORD out_cap,
    BYTE type,
    const BYTE *src16,
    const BYTE *dst16,
    WORD id,
    WORD seq,
    const BYTE *data,
    DWORD data_len)
{
    DWORD total_len = 8u + data_len;
    WORD cksum;

    if (!out_buf || !src16 || !dst16) return 0u;
    if (data_len > 0u && !data) return 0u;
    if (type != ICMP6_ECHO_REQUEST && type != ICMP6_ECHO_REPLY) return 0u;
    if (out_cap < total_len) return 0u;

    out_buf[0] = type;
    out_buf[1] = 0u; /* code */
    out_buf[2] = 0u; /* checksum placeholder */
    out_buf[3] = 0u;
    write_be16(out_buf + 4, id);
    write_be16(out_buf + 6, seq);
    if (data_len > 0u) {
        mem_copy(out_buf + 8, data, data_len);
    }

    cksum = tcpip6_pseudo_header_checksum(
        src16, dst16, total_len, IP_PROTOCOL_ICMPv6, out_buf, total_len);
    write_be16(out_buf + 2, cksum);
    return total_len;
}

WASM_EXPORT
DWORD tcpip6_build_neighbor_solicitation(
    BYTE *out_buf,
    DWORD out_cap,
    const BYTE *src16,
    const BYTE *dst16,
    const BYTE *target16,
    const BYTE *src_mac6)
{
    DWORD total_len = src_mac6 ? 32u : 24u;
    WORD cksum;

    if (!out_buf || !src16 || !dst16 || !target16) return 0u;
    if (out_cap < total_len) return 0u;
    /* RFC 2461 section 4.3: target must not be multicast. */
    if (tcpip6_is_multicast(target16)) return 0u;

    out_buf[0] = (BYTE)ND_NEIGHBOR_SOLICIT;
    out_buf[1] = 0u; /* code */
    out_buf[2] = 0u; /* checksum placeholder */
    out_buf[3] = 0u;
    write_be32(out_buf + 4, 0u); /* reserved */
    mem_copy(out_buf + 8, target16, 16u);

    if (src_mac6) {
        out_buf[24] = (BYTE)ND_OPT_SOURCE_LINKADDR;
        out_buf[25] = 1u; /* length in 8-octet units */
        mem_copy(out_buf + 26, src_mac6, 6u);
    }

    cksum = tcpip6_pseudo_header_checksum(
        src16, dst16, total_len, IP_PROTOCOL_ICMPv6, out_buf, total_len);
    write_be16(out_buf + 2, cksum);
    return total_len;
}

WASM_EXPORT
DWORD tcpip6_build_neighbor_advertisement(
    BYTE *out_buf,
    DWORD out_cap,
    const BYTE *src16,
    const BYTE *dst16,
    DWORD flags,
    const BYTE *target16,
    const BYTE *target_mac6)
{
    DWORD total_len = target_mac6 ? 32u : 24u;
    WORD cksum;

    if (!out_buf || !src16 || !dst16 || !target16) return 0u;
    if (out_cap < total_len) return 0u;
    if (tcpip6_is_multicast(target16)) return 0u;

    out_buf[0] = (BYTE)ND_NEIGHBOR_ADVERT;
    out_buf[1] = 0u; /* code */
    out_buf[2] = 0u; /* checksum placeholder */
    out_buf[3] = 0u;
    /* Only R/S/O high 3 bits are defined; mask reserved bits to zero. */
    write_be32(out_buf + 4, flags & 0xe0000000u);
    mem_copy(out_buf + 8, target16, 16u);

    if (target_mac6) {
        out_buf[24] = (BYTE)ND_OPT_TARGET_LINKADDR;
        out_buf[25] = 1u; /* length in 8-octet units */
        mem_copy(out_buf + 26, target_mac6, 6u);
    }

    cksum = tcpip6_pseudo_header_checksum(
        src16, dst16, total_len, IP_PROTOCOL_ICMPv6, out_buf, total_len);
    write_be16(out_buf + 2, cksum);
    return total_len;
}

WASM_EXPORT
DWORD tcpip6_build_icmpv6_packet(
    BYTE *out_buf,
    DWORD out_cap,
    const BYTE *src16,
    const BYTE *dst16,
    BYTE hop_limit,
    BYTE icmp_type,
    BYTE icmp_code,
    DWORD body_word,
    const BYTE *payload,
    DWORD payload_len)
{
    DWORD icmp_len = 8u + payload_len;
    DWORD total_len = IPV6_HEADER_SIZE + icmp_len;
    BYTE *icmp;
    WORD cksum;

    if (!out_buf || !src16 || !dst16) return 0u;
    if (payload_len > 0u && !payload) return 0u;
    if (icmp_len > MAX_IPv6_PAYLOAD) return 0u;
    if (out_cap < total_len) return 0u;

    tcpip6_pack_header(
        out_buf, 0u, 0u, (WORD)icmp_len,
        (BYTE)IP_PROTOCOL_ICMPv6, hop_limit, src16, dst16);

    icmp = out_buf + IPV6_HEADER_SIZE;
    icmp[0] = icmp_type;
    icmp[1] = icmp_code;
    icmp[2] = 0u;
    icmp[3] = 0u;
    write_be32(icmp + 4, body_word);
    if (payload_len > 0u) {
        mem_copy(icmp + 8, payload, payload_len);
    }

    cksum = tcpip6_pseudo_header_checksum(
        src16, dst16, icmp_len, IP_PROTOCOL_ICMPv6, icmp, icmp_len);
    write_be16(icmp + 2, cksum);
    return total_len;
}
