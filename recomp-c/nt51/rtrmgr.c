/*
 * nt51-rtrmgr.c - Windows XP SP1 IP Router Manager (iprtrmgr.dll)
 * Freestanding C->WASM port of IPv4 CIDR / subnet mask validation,
 * longest-prefix-match (LPM) forwarding table, MIB_IPFORWARDROW codec
 * and validator, route precedence comparator, interface forwarding state
 * flags, cache staleness check, and route age-out helper.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/rtrmgr/ & public/sdk/inc/):
 *   defs.h      - CLASSA/B/C/E masks, GetClassMask, IsValidIpAddress,
 *                 INET_CMP, IP_VALID_ROUTE (0x01), IP_STACK_ROUTE (0x02),
 *                 IP_P2P_ROUTE (0x04), ALL_ONES_BROADCAST, ALL_ONES_MASK,
 *                 LOCAL_NET_MULTICAST, IPFORWARDCACHE_TIMEOUT (1000 ms),
 *                 ARPENTCACHE_TIMEOUT (300000 ms)
 *   compare.c   - IpForwardCmp (dest, proto, policy, next_hop)
 *   cache.c     - UpdateCache staleness test:
 *                 (last_update == 0) || ((now - last_update) >= timeout)
 *   route.c     - AddSingleRoute validation ((dest & mask) == dest,
 *                 reject Class D/E except 224.0.0.0 and 255.255.255.255),
 *                 DeleteAllRoutes (flush by if_index, optional static-only)
 *   iprtrmgr.h  - IF_OPER_STATUS_* / IF_ADMIN_STATUS_* state names
 *   iprtrmib.h  - MIB_IPFORWARDROW (14 DWORDs = 56 bytes),
 *                 MIB_IPROUTE_TYPE_OTHER (1), INVALID (2), DIRECT (3),
 *                 INDIRECT (4), MIB_IPROUTE_METRIC_UNUSED (-1)
 *   routprot.h  - PROTO_IP_OTHER (1), LOCAL (2), NETMGMT (3), ICMP (4),
 *                 EGP (5), RIP (8), IS_IS (9), OSPF (13), BGP (14),
 *                 NT_AUTOSTATIC (10002), NT_STATIC (10006),
 *                 NT_STATIC_NON_DOD (10007)
 *
 * ABI notes:
 *   All exported scalar parameters use uint32_t / uint8_t to avoid wasm32
 *   signext i8 bugs. No libc imports: no memcpy/memset, no 64-bit multiplies,
 *   all large buffers are static to fit the 64 KiB wasm32 stack limit.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 constants (defs.h, iprtrmib.h, routprot.h, iprtrmgr.h)      */
/* ------------------------------------------------------------------ */

#define NO_ERROR                    0u
#define ERROR_NOT_ENOUGH_MEMORY     8u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_NOT_FOUND             1168u

#define RTRMGR_MAX_ROUTES           64u
#define RTRMGR_MAX_INTERFACES       16u
#define RTRMGR_INVALID_INDEX        0xFFFFFFFFu

#define ALL_ONES_BROADCAST          0xFFFFFFFFu
#define ALL_ONES_MASK               0xFFFFFFFFu
#define LOCAL_NET_MULTICAST_HOST    0xE0000000u /* 224.0.0.0 host order */
#define LOCAL_NET_MULTICAST_NET     0x000000E0u /* 224.0.0.0 net order (defs.h) */

#define CLASSA_MASK_NET             0x000000FFu
#define CLASSB_MASK_NET             0x0000FFFFu
#define CLASSC_MASK_NET             0x00FFFFFFu
#define CLASSE_MASK_NET             0xFFFFFFFFu

/* MIB_IPROUTE_TYPE_* (iprtrmib.h) */
#define MIB_IPROUTE_TYPE_OTHER      1u
#define MIB_IPROUTE_TYPE_INVALID    2u
#define MIB_IPROUTE_TYPE_DIRECT     3u
#define MIB_IPROUTE_TYPE_INDIRECT   4u
#define MIB_IPROUTE_METRIC_UNUSED   0xFFFFFFFFu

/* PROTO_IP_* (routprot.h) */
#define PROTO_IP_OTHER              1u
#define PROTO_IP_LOCAL              2u
#define PROTO_IP_NETMGMT            3u
#define PROTO_IP_ICMP               4u
#define PROTO_IP_EGP                5u
#define PROTO_IP_GGP                6u
#define PROTO_IP_HELLO              7u
#define PROTO_IP_RIP                8u
#define PROTO_IP_IS_IS              9u
#define PROTO_IP_ES_IS              10u
#define PROTO_IP_CISCO              11u
#define PROTO_IP_BBN                12u
#define PROTO_IP_OSPF               13u
#define PROTO_IP_BGP                14u
#define PROTO_IP_NT_AUTOSTATIC      10002u
#define PROTO_IP_NT_STATIC          10006u
#define PROTO_IP_NT_STATIC_NON_DOD  10007u

/* Route flags (defs.h) */
#define IP_VALID_ROUTE              0x00000001u
#define IP_STACK_ROUTE              0x00000002u
#define IP_P2P_ROUTE                0x00000004u

/* Interface state constants (iprtrmgr.h / iprtrmib.h) */
#define IF_ADMIN_STATUS_UP          1u
#define IF_ADMIN_STATUS_DOWN        2u

#define IF_OPER_STATUS_NON_OPER     0u
#define IF_OPER_STATUS_UNREACHABLE  1u
#define IF_OPER_STATUS_DISCONNECTED 2u
#define IF_OPER_STATUS_CONNECTING   3u
#define IF_OPER_STATUS_CONNECTED    4u
#define IF_OPER_STATUS_OPERATIONAL  5u

/* Forwarding / ARP flags for interface table */
#define RTRMGR_IF_FLAG_FORWARDING   0x00000001u
#define RTRMGR_IF_FLAG_ARP_ENABLED  0x00000002u
#define RTRMGR_IF_FLAG_P2P          0x00000004u
#define RTRMGR_IF_FLAG_LOOPBACK     0x00000008u

/* Cache IDs and timeouts in ms (defs.h) */
#define IPADDRCACHE                 0u
#define IPFORWARDCACHE              1u
#define IPNETCACHE                  2u
#define TCPCACHE                    3u
#define UDPCACHE                    4u
#define ARPENTCACHE                 5u

#define IPADDRCACHE_TIMEOUT         1000u
#define IPFORWARDCACHE_TIMEOUT      1000u
#define IPNETCACHE_TIMEOUT          1000u
#define TCPCACHE_TIMEOUT            1000u
#define UDPCACHE_TIMEOUT            1000u
#define ARPENTCACHE_TIMEOUT         (300u * IPNETCACHE_TIMEOUT)

/*
 * Real NT 5.1 MIB_IPFORWARDROW in iprtrmib.h has 14 DWORDs (56 bytes):
 *   0:  dwForwardDest      20: dwForwardType       40: dwForwardMetric2
 *   4:  dwForwardMask      24: dwForwardProto      44: dwForwardMetric3
 *   8:  dwForwardPolicy    28: dwForwardAge        48: dwForwardMetric4
 *   12: dwForwardNextHop   32: dwForwardNextHopAS  52: dwForwardMetric5
 *   16: dwForwardIfIndex   36: dwForwardMetric1
 * Compact 48-byte form omits dwForwardMetric4 and dwForwardMetric5.
 */
#define MIB_IPFORWARDROW_SIZE_48    48u
#define MIB_IPFORWARDROW_SIZE_56    56u

/* ------------------------------------------------------------------ */
/* Freestanding byte/endian helpers (no memcpy/memset imports)        */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t count)
{
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_u32_le(const uint8_t *p)
{
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t bswap32(uint32_t v)
{
    return ((v & 0x000000FFu) << 24)
         | ((v & 0x0000FF00u) << 8)
         | ((v & 0x00FF0000u) >> 8)
         | ((v & 0xFF000000u) >> 24);
}

/* ------------------------------------------------------------------ */
/* CIDR / subnet mask / address validation helpers                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rtrmgr_is_valid_mask(uint32_t mask_host)
{
    uint32_t inv;
    if (mask_host == 0u) {
        return 1u; /* 0.0.0.0 (/0 default route mask) is valid */
    }
    inv = ~mask_host;
    return ((inv & (inv + 1u)) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t rtrmgr_is_valid_mask_net(uint32_t mask_net)
{
    return rtrmgr_is_valid_mask(bswap32(mask_net));
}

WASM_EXPORT uint32_t rtrmgr_mask_to_prefix_len(uint32_t mask_host)
{
    uint32_t len = 0u;
    uint32_t bit = 0x80000000u;

    if (!rtrmgr_is_valid_mask(mask_host)) {
        return RTRMGR_INVALID_INDEX;
    }
    while (bit != 0u && (mask_host & bit) != 0u) {
        len++;
        bit >>= 1;
    }
    return len;
}

WASM_EXPORT uint32_t rtrmgr_prefix_len_to_mask(uint32_t prefix_len)
{
    if (prefix_len == 0u) {
        return 0u;
    }
    if (prefix_len > 32u) {
        return 0u;
    }
    if (prefix_len == 32u) {
        return 0xFFFFFFFFu;
    }
    return 0xFFFFFFFFu << (32u - prefix_len);
}

/* Matches IsValidIpAddress(a) in net/rras/ip/rtrmgr/defs.h (network order). */
WASM_EXPORT uint32_t rtrmgr_is_valid_ip_addr(uint32_t addr_net)
{
    uint32_t first = addr_net & 0xFFu;
    return (first < 0xE0u && first != 0u) ? 1u : 0u;
}

/* Matches GetClassMask(a) in net/rras/ip/rtrmgr/defs.h (network order). */
WASM_EXPORT uint32_t rtrmgr_get_class_mask(uint32_t addr_net)
{
    uint32_t first = addr_net & 0xFFu;
    if ((first & 0x80u) == 0u) {
        return CLASSA_MASK_NET;
    }
    if ((first & 0xC0u) == 0x80u) {
        return CLASSB_MASK_NET;
    }
    if ((first & 0xE0u) == 0xC0u) {
        return CLASSC_MASK_NET;
    }
    return CLASSE_MASK_NET;
}

/* Matches INET_CMP in net/rras/ip/rtrmgr/defs.h (network order byte compare). */
WASM_EXPORT int32_t rtrmgr_inet_cmp(uint32_t a_net, uint32_t b_net)
{
    uint32_t i;
    for (i = 0u; i < 4u; i++) {
        uint32_t ba = (a_net >> (i * 8u)) & 0xFFu;
        uint32_t bb = (b_net >> (i * 8u)) & 0xFFu;
        if (ba != bb) {
            return (ba < bb) ? -1 : 1;
        }
    }
    return 0;
}

/* Matches IpForwardCmp in net/rras/ip/rtrmgr/compare.c. */
WASM_EXPORT int32_t rtrmgr_ip_forward_cmp(
    uint32_t dest1_net,
    uint32_t proto1,
    uint32_t policy1,
    uint32_t nh1_net,
    uint32_t dest2_net,
    uint32_t proto2,
    uint32_t policy2,
    uint32_t nh2_net)
{
    int32_t r = rtrmgr_inet_cmp(dest1_net, dest2_net);
    if (r != 0) {
        return r;
    }
    if (proto1 != proto2) {
        return (proto1 < proto2) ? -1 : 1;
    }
    if (policy1 != policy2) {
        return (policy1 < policy2) ? -1 : 1;
    }
    return rtrmgr_inet_cmp(nh1_net, nh2_net);
}

/*
 * Protocol preference rank (lower value = higher preference).
 * Mirrors Windows XP routing precedence: directly connected LOCAL routes
 * beat NETMGMT/static routes, which beat ICMP redirects and dynamic IGPs/EGPs.
 */
WASM_EXPORT uint32_t rtrmgr_proto_preference(uint32_t proto)
{
    switch (proto) {
    case PROTO_IP_LOCAL:
        return 0u;
    case PROTO_IP_NETMGMT:
    case PROTO_IP_NT_STATIC:
    case PROTO_IP_NT_STATIC_NON_DOD:
        return 1u;
    case PROTO_IP_NT_AUTOSTATIC:
        return 2u;
    case PROTO_IP_ICMP:
        return 5u;
    case PROTO_IP_OSPF:
        return 10u;
    case PROTO_IP_IS_IS:
    case PROTO_IP_ES_IS:
        return 15u;
    case PROTO_IP_RIP:
        return 20u;
    case PROTO_IP_EGP:
    case PROTO_IP_GGP:
    case PROTO_IP_HELLO:
    case PROTO_IP_CISCO:
    case PROTO_IP_BBN:
        return 25u;
    case PROTO_IP_BGP:
        return 30u;
    default:
        return 100u;
    }
}

/*
 * Route precedence comparator (longest prefix > lower metric > protocol pref).
 * Returns <0 if route 1 wins, >0 if route 2 wins, 0 if equal.
 */
WASM_EXPORT int32_t rtrmgr_route_compare_precedence(
    uint32_t mask1_host,
    uint32_t metric1,
    uint32_t proto1,
    uint32_t mask2_host,
    uint32_t metric2,
    uint32_t proto2)
{
    uint32_t len1 = rtrmgr_mask_to_prefix_len(mask1_host);
    uint32_t len2 = rtrmgr_mask_to_prefix_len(mask2_host);
    uint32_t pref1;
    uint32_t pref2;

    if (len1 == RTRMGR_INVALID_INDEX) {
        len1 = 0u;
    }
    if (len2 == RTRMGR_INVALID_INDEX) {
        len2 = 0u;
    }
    if (len1 != len2) {
        return (len1 > len2) ? -1 : 1;
    }
    if (metric1 != metric2) {
        return (metric1 < metric2) ? -1 : 1;
    }
    pref1 = rtrmgr_proto_preference(proto1);
    pref2 = rtrmgr_proto_preference(proto2);
    if (pref1 != pref2) {
        return (pref1 < pref2) ? -1 : 1;
    }
    return 0;
}

static uint32_t is_static_proto(uint32_t proto)
{
    return (proto == PROTO_IP_LOCAL ||
            proto == PROTO_IP_NETMGMT ||
            proto == PROTO_IP_NT_STATIC ||
            proto == PROTO_IP_NT_STATIC_NON_DOD ||
            proto == PROTO_IP_NT_AUTOSTATIC) ? 1u : 0u;
}

static uint32_t is_valid_dest_host(uint32_t dest_host)
{
    uint32_t first = (dest_host >> 24) & 0xFFu;
    /* AddSingleRoute (route.c): reject Class D/E except 224.0.0.0 and 255.255.255.255 */
    if (first >= 0xE0u &&
        dest_host != ALL_ONES_BROADCAST &&
        dest_host != LOCAL_NET_MULTICAST_HOST) {
        return 0u;
    }
    return 1u;
}

static uint32_t is_valid_route_type(uint32_t route_type)
{
    return (route_type >= MIB_IPROUTE_TYPE_OTHER &&
            route_type <= MIB_IPROUTE_TYPE_INDIRECT) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* Static forwarding table and interface state                        */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t used;
    uint32_t dest;
    uint32_t mask;
    uint32_t policy;
    uint32_t next_hop;
    uint32_t if_index;
    uint32_t type;
    uint32_t proto;
    uint32_t age;
    uint32_t next_hop_as;
    uint32_t metric1;
    uint32_t flags;
} rtrmgr_route_t;

typedef struct {
    uint32_t used;
    uint32_t if_index;
    uint32_t admin_state;
    uint32_t oper_state;
    uint32_t flags;
} rtrmgr_if_t;

static rtrmgr_route_t g_routes[RTRMGR_MAX_ROUTES];
static rtrmgr_if_t g_interfaces[RTRMGR_MAX_INTERFACES];
static uint32_t g_route_count = 0u;
static uint32_t g_last_error = NO_ERROR;
static uint8_t g_scratch[512];

WASM_EXPORT uint32_t rtrmgr_scratch_ptr(void)
{
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t rtrmgr_scratch_size(void)
{
    return (uint32_t)sizeof(g_scratch);
}

WASM_EXPORT uint32_t rtrmgr_last_error(void)
{
    return g_last_error;
}

WASM_EXPORT void rtrmgr_table_reset(void)
{
    zero_bytes((uint8_t *)g_routes, (uint32_t)sizeof(g_routes));
    zero_bytes((uint8_t *)g_interfaces, (uint32_t)sizeof(g_interfaces));
    g_route_count = 0u;
    g_last_error = NO_ERROR;
}

WASM_EXPORT uint32_t rtrmgr_route_count(void)
{
    return g_route_count;
}

/* ------------------------------------------------------------------ */
/* LPM IPv4 routing table operations                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rtrmgr_route_add(
    uint32_t dest_host,
    uint32_t mask_host,
    uint32_t next_hop_host,
    uint32_t if_index,
    uint32_t metric1,
    uint32_t proto,
    uint32_t route_type)
{
    uint32_t i;
    uint32_t free_slot = RTRMGR_INVALID_INDEX;

    if (!rtrmgr_is_valid_mask(mask_host) ||
        ((dest_host & mask_host) != dest_host) ||
        !is_valid_dest_host(dest_host) ||
        !is_valid_route_type(route_type) ||
        proto == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < RTRMGR_MAX_ROUTES; i++) {
        if (g_routes[i].used) {
            if (g_routes[i].dest == dest_host &&
                g_routes[i].mask == mask_host &&
                g_routes[i].next_hop == next_hop_host &&
                g_routes[i].if_index == if_index &&
                g_routes[i].proto == proto) {
                g_routes[i].metric1 = metric1;
                g_routes[i].type = route_type;
                g_routes[i].age = 0u;
                g_routes[i].flags = IP_VALID_ROUTE | IP_STACK_ROUTE;
                g_last_error = NO_ERROR;
                return NO_ERROR;
            }
        } else if (free_slot == RTRMGR_INVALID_INDEX) {
            free_slot = i;
        }
    }

    if (free_slot == RTRMGR_INVALID_INDEX) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    g_routes[free_slot].used = 1u;
    g_routes[free_slot].dest = dest_host;
    g_routes[free_slot].mask = mask_host;
    g_routes[free_slot].policy = 0u;
    g_routes[free_slot].next_hop = next_hop_host;
    g_routes[free_slot].if_index = if_index;
    g_routes[free_slot].type = route_type;
    g_routes[free_slot].proto = proto;
    g_routes[free_slot].age = 0u;
    g_routes[free_slot].next_hop_as = 0u;
    g_routes[free_slot].metric1 = metric1;
    g_routes[free_slot].flags = IP_VALID_ROUTE | IP_STACK_ROUTE;
    g_route_count++;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t rtrmgr_route_delete(
    uint32_t dest_host,
    uint32_t mask_host,
    uint32_t next_hop_host,
    uint32_t if_index,
    uint32_t proto)
{
    uint32_t i;

    for (i = 0u; i < RTRMGR_MAX_ROUTES; i++) {
        if (g_routes[i].used &&
            g_routes[i].dest == dest_host &&
            g_routes[i].mask == mask_host &&
            g_routes[i].next_hop == next_hop_host &&
            g_routes[i].if_index == if_index &&
            g_routes[i].proto == proto) {
            zero_bytes((uint8_t *)&g_routes[i], (uint32_t)sizeof(rtrmgr_route_t));
            g_route_count--;
            g_last_error = NO_ERROR;
            return NO_ERROR;
        }
    }

    g_last_error = ERROR_NOT_FOUND;
    return ERROR_NOT_FOUND;
}

/* Matches DeleteAllRoutes in net/rras/ip/rtrmgr/route.c. Returns deleted count. */
WASM_EXPORT uint32_t rtrmgr_route_flush_by_if(uint32_t if_index, uint32_t static_only)
{
    uint32_t i;
    uint32_t deleted = 0u;

    for (i = 0u; i < RTRMGR_MAX_ROUTES; i++) {
        if (!g_routes[i].used || g_routes[i].if_index != if_index) {
            continue;
        }
        if (static_only != 0u && !is_static_proto(g_routes[i].proto)) {
            continue;
        }
        zero_bytes((uint8_t *)&g_routes[i], (uint32_t)sizeof(rtrmgr_route_t));
        g_route_count--;
        deleted++;
    }

    g_last_error = NO_ERROR;
    return deleted;
}

WASM_EXPORT uint32_t rtrmgr_route_lookup_index(uint32_t dest_host)
{
    uint32_t i;
    uint32_t best = RTRMGR_INVALID_INDEX;

    for (i = 0u; i < RTRMGR_MAX_ROUTES; i++) {
        const rtrmgr_route_t *r = &g_routes[i];
        if (!r->used || (r->flags & IP_VALID_ROUTE) == 0u) {
            continue;
        }
        if ((dest_host & r->mask) != r->dest) {
            continue;
        }
        if (best == RTRMGR_INVALID_INDEX) {
            best = i;
        } else {
            const rtrmgr_route_t *b = &g_routes[best];
            if (rtrmgr_route_compare_precedence(
                    r->mask, r->metric1, r->proto,
                    b->mask, b->metric1, b->proto) < 0) {
                best = i;
            }
        }
    }

    return best;
}

WASM_EXPORT uint32_t rtrmgr_route_lookup_next_hop(uint32_t dest_host)
{
    uint32_t idx = rtrmgr_route_lookup_index(dest_host);
    if (idx == RTRMGR_INVALID_INDEX) {
        return 0u;
    }
    return g_routes[idx].next_hop;
}

WASM_EXPORT uint32_t rtrmgr_route_lookup_if_index(uint32_t dest_host)
{
    uint32_t idx = rtrmgr_route_lookup_index(dest_host);
    if (idx == RTRMGR_INVALID_INDEX) {
        return RTRMGR_INVALID_INDEX;
    }
    return g_routes[idx].if_index;
}

WASM_EXPORT uint32_t rtrmgr_route_lookup_metric(uint32_t dest_host)
{
    uint32_t idx = rtrmgr_route_lookup_index(dest_host);
    if (idx == RTRMGR_INVALID_INDEX) {
        return MIB_IPROUTE_METRIC_UNUSED;
    }
    return g_routes[idx].metric1;
}

/* ------------------------------------------------------------------ */
/* MIB_IPFORWARDROW encode / decode / validate (48B compact and 56B)  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rtrmgr_mib_row_size(void)
{
    return MIB_IPFORWARDROW_SIZE_56;
}

WASM_EXPORT uint32_t rtrmgr_mib_row48_size(void)
{
    return MIB_IPFORWARDROW_SIZE_48;
}

WASM_EXPORT uint32_t rtrmgr_mib_row_encode(
    uint32_t out_ptr,
    uint32_t out_len,
    uint32_t dest_host,
    uint32_t mask_host,
    uint32_t next_hop_host,
    uint32_t if_index,
    uint32_t route_type,
    uint32_t proto,
    uint32_t metric1,
    uint32_t age,
    uint32_t policy,
    uint32_t next_hop_as)
{
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;

    if (p == 0 || out_len < MIB_IPFORWARDROW_SIZE_48) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    write_u32_le(p + 0u,  dest_host);
    write_u32_le(p + 4u,  mask_host);
    write_u32_le(p + 8u,  policy);
    write_u32_le(p + 12u, next_hop_host);
    write_u32_le(p + 16u, if_index);
    write_u32_le(p + 20u, route_type);
    write_u32_le(p + 24u, proto);
    write_u32_le(p + 28u, age);
    write_u32_le(p + 32u, next_hop_as);
    write_u32_le(p + 36u, metric1);
    write_u32_le(p + 40u, MIB_IPROUTE_METRIC_UNUSED); /* dwForwardMetric2 */
    write_u32_le(p + 44u, MIB_IPROUTE_METRIC_UNUSED); /* dwForwardMetric3 */
    if (out_len >= MIB_IPFORWARDROW_SIZE_56) {
        write_u32_le(p + 48u, MIB_IPROUTE_METRIC_UNUSED); /* dwForwardMetric4 */
        write_u32_le(p + 52u, MIB_IPROUTE_METRIC_UNUSED); /* dwForwardMetric5 */
    }

    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t rtrmgr_mib_row_decode_field(
    uint32_t in_ptr,
    uint32_t in_len,
    uint32_t field_index)
{
    const uint8_t *p = (const uint8_t *)(uintptr_t)in_ptr;
    uint32_t offset = field_index * 4u;

    if (p == 0 || in_len < MIB_IPFORWARDROW_SIZE_48 || (offset + 4u) > in_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    g_last_error = NO_ERROR;
    return read_u32_le(p + offset);
}

WASM_EXPORT uint32_t rtrmgr_mib_row_validate(uint32_t in_ptr, uint32_t in_len)
{
    const uint8_t *p = (const uint8_t *)(uintptr_t)in_ptr;
    uint32_t dest;
    uint32_t mask;
    uint32_t route_type;
    uint32_t proto;

    if (p == 0 || in_len < MIB_IPFORWARDROW_SIZE_48) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    dest = read_u32_le(p + 0u);
    mask = read_u32_le(p + 4u);
    route_type = read_u32_le(p + 20u);
    proto = read_u32_le(p + 24u);

    if (!rtrmgr_is_valid_mask(mask)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if ((dest & mask) != dest) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (!is_valid_dest_host(dest)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (!is_valid_route_type(route_type)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (proto == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t rtrmgr_mib_row_add(uint32_t in_ptr, uint32_t in_len)
{
    const uint8_t *p = (const uint8_t *)(uintptr_t)in_ptr;
    uint32_t err;

    err = rtrmgr_mib_row_validate(in_ptr, in_len);
    if (err != NO_ERROR) {
        return err;
    }

    return rtrmgr_route_add(
        read_u32_le(p + 0u),   /* dwForwardDest */
        read_u32_le(p + 4u),   /* dwForwardMask */
        read_u32_le(p + 12u),  /* dwForwardNextHop */
        read_u32_le(p + 16u),  /* dwForwardIfIndex */
        read_u32_le(p + 36u),  /* dwForwardMetric1 */
        read_u32_le(p + 24u),  /* dwForwardProto */
        read_u32_le(p + 20u)); /* dwForwardType */
}

WASM_EXPORT uint32_t rtrmgr_route_get_row(
    uint32_t slot_index,
    uint32_t out_ptr,
    uint32_t out_len)
{
    const rtrmgr_route_t *r;

    if (slot_index >= RTRMGR_MAX_ROUTES || !g_routes[slot_index].used) {
        g_last_error = ERROR_NOT_FOUND;
        return ERROR_NOT_FOUND;
    }

    r = &g_routes[slot_index];
    return rtrmgr_mib_row_encode(
        out_ptr,
        out_len,
        r->dest,
        r->mask,
        r->next_hop,
        r->if_index,
        r->type,
        r->proto,
        r->metric1,
        r->age,
        r->policy,
        r->next_hop_as);
}

/* ------------------------------------------------------------------ */
/* Interface forwarding/ARP flags, cache staleness, route age-out     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rtrmgr_if_set_state(
    uint32_t if_index,
    uint32_t admin_state,
    uint32_t oper_state,
    uint32_t flags)
{
    uint32_t i;
    uint32_t free_slot = RTRMGR_INVALID_INDEX;

    for (i = 0u; i < RTRMGR_MAX_INTERFACES; i++) {
        if (g_interfaces[i].used) {
            if (g_interfaces[i].if_index == if_index) {
                g_interfaces[i].admin_state = admin_state;
                g_interfaces[i].oper_state = oper_state;
                g_interfaces[i].flags = flags;
                g_last_error = NO_ERROR;
                return NO_ERROR;
            }
        } else if (free_slot == RTRMGR_INVALID_INDEX) {
            free_slot = i;
        }
    }

    if (free_slot == RTRMGR_INVALID_INDEX) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    g_interfaces[free_slot].used = 1u;
    g_interfaces[free_slot].if_index = if_index;
    g_interfaces[free_slot].admin_state = admin_state;
    g_interfaces[free_slot].oper_state = oper_state;
    g_interfaces[free_slot].flags = flags;
    g_last_error = NO_ERROR;
    return NO_ERROR;
}

WASM_EXPORT uint32_t rtrmgr_if_get_flags(uint32_t if_index)
{
    uint32_t i;
    for (i = 0u; i < RTRMGR_MAX_INTERFACES; i++) {
        if (g_interfaces[i].used && g_interfaces[i].if_index == if_index) {
            return g_interfaces[i].flags;
        }
    }
    return 0u;
}

/* Matches admin/oper gating in mcmisc.c and nat.c (UP and >= CONNECTED). */
WASM_EXPORT uint32_t rtrmgr_if_can_forward(uint32_t if_index)
{
    uint32_t i;
    for (i = 0u; i < RTRMGR_MAX_INTERFACES; i++) {
        const rtrmgr_if_t *iface = &g_interfaces[i];
        if (iface->used && iface->if_index == if_index) {
            if (iface->admin_state == IF_ADMIN_STATUS_UP &&
                iface->oper_state >= IF_OPER_STATUS_CONNECTED &&
                (iface->flags & RTRMGR_IF_FLAG_FORWARDING) != 0u) {
                return 1u;
            }
            return 0u;
        }
    }
    return 0u;
}

/* Ages non-static routes by delta_sec; deletes entries with age >= max_age_sec. */
WASM_EXPORT uint32_t rtrmgr_route_age_tick(uint32_t delta_sec, uint32_t max_age_sec)
{
    uint32_t i;
    uint32_t expired = 0u;

    for (i = 0u; i < RTRMGR_MAX_ROUTES; i++) {
        rtrmgr_route_t *r = &g_routes[i];
        if (!r->used) {
            continue;
        }
        if (is_static_proto(r->proto)) {
            continue;
        }
        if (r->age > (0xFFFFFFFFu - delta_sec)) {
            r->age = 0xFFFFFFFFu;
        } else {
            r->age += delta_sec;
        }
        if (max_age_sec != 0u && r->age >= max_age_sec) {
            zero_bytes((uint8_t *)r, (uint32_t)sizeof(rtrmgr_route_t));
            g_route_count--;
            expired++;
        }
    }

    return expired;
}

/* Matches UpdateCache in net/rras/ip/rtrmgr/cache.c. */
WASM_EXPORT uint32_t rtrmgr_cache_is_stale(
    uint32_t last_update_ms,
    uint32_t now_ms,
    uint32_t timeout_ms)
{
    if (last_update_ms == 0u) {
        return 1u;
    }
    return ((now_ms - last_update_ms) >= timeout_ms) ? 1u : 0u;
}

WASM_EXPORT uint32_t rtrmgr_cache_timeout_ms(uint32_t cache_id)
{
    switch (cache_id) {
    case IPADDRCACHE:
        return IPADDRCACHE_TIMEOUT;
    case IPFORWARDCACHE:
        return IPFORWARDCACHE_TIMEOUT;
    case IPNETCACHE:
        return IPNETCACHE_TIMEOUT;
    case TCPCACHE:
        return TCPCACHE_TIMEOUT;
    case UDPCACHE:
        return UDPCACHE_TIMEOUT;
    case ARPENTCACHE:
        return ARPENTCACHE_TIMEOUT;
    default:
        return 0u;
    }
}
