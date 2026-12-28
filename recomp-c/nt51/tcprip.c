/*
 * Standalone freestanding C -> WASM port of the NT 5.1 TCP/IP RIP Listener
 * (iprip) route table/map engine.
 *
 * Source references in /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/services/rip/:
 *   - map.h:     IRE_TYPE_*, IRE_PROTO_*, IRE_METRIC_UNUSED, IPROUTE_ENTRY,
 *                AddRoute / DeleteRoute validation rules.
 *   - map.c:     AddRoute upsert semantics (ERROR_ALREADY_EXISTS fallback to
 *                SetIpForwardEntry) and DeleteRoute.
 *   - rip.h:     HASH_TABLE_SIZE (101), HASH_VALUE, CLASSA/B/C/D/E masks,
 *                IP_LOOPBACK_ADDR, IS_BROADCAST_ADDR, RIP_REQUEST, RIP_RESPONSE,
 *                RIP_PORT (520), METRIC_INFINITE (16), RIP_MULTIADDR,
 *                RIP_MESSAGE_SIZE (512), RIP_AUTHTYPE_*, ADDRFAMILY_AUTHENT,
 *                NEW_ENTRY/TIMEOUT_TIMER/GARBAGE_TIMER/ROUTE_CHANGE/ROUTE_UPDATE/
 *                ROUTE_ZOMBIE/ROUTE_HOST, DEF_* and MIN_* / MAX_* timers.
 *   - tables.c:  InitializeRouteTable, GetRouteTableEntry, RouteTableEntryExists,
 *                route timeout -> garbage-collect -> delete state machine.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* map.h: route entry types */
#define IRE_TYPE_OTHER      1u
#define IRE_TYPE_INVALID    2u
#define IRE_TYPE_DIRECT     3u
#define IRE_TYPE_INDIRECT   4u

/* map.h: routing protocol types */
#define IRE_PROTO_OTHER     1u
#define IRE_PROTO_LOCAL     2u
#define IRE_PROTO_NETMGMT   3u
#define IRE_PROTO_ICMP      4u
#define IRE_PROTO_EGP       5u
#define IRE_PROTO_GGP       6u
#define IRE_PROTO_HELLO     7u
#define IRE_PROTO_RIP       8u
#define IRE_PROTO_IS_IS     9u
#define IRE_PROTO_ES_IS     10u
#define IRE_PROTO_CISCO     11u
#define IRE_PROTO_BBN       12u
#define IRE_PROTO_OSPF      13u
#define IRE_PROTO_BGP       14u

#define IRE_METRIC_UNUSED   0xffffffffu

/* Win32 status codes returned by map.c */
#define NO_ERROR_CODE              0u
#define ERROR_INVALID_PARAM_CODE   87u
#define ERROR_NOT_ENOUGH_MEM_CODE  8u
#define ERROR_NOT_FOUND_CODE       1168u

/* rip.h: address classification (network order stored in LE uint32_t) */
#define CLASSA_MASK     0x000000ffu
#define CLASSB_MASK     0x0000ffffu
#define CLASSC_MASK     0x00ffffffu
#define CLASSD_MASK     0x000000e0u
#define CLASSE_MASK     0xffffffffu
#define HOSTADDR_MASK   0xffffffffu
#define INADDR_BCAST    0xffffffffu

#define FIRST_OCTET(a)  ((a) & 0xffu)
#define CLASSA_ADDR(a)  ((FIRST_OCTET(a) & 0x80u) == 0u)
#define CLASSB_ADDR(a)  ((FIRST_OCTET(a) & 0xc0u) == 0x80u)
#define CLASSC_ADDR(a)  ((FIRST_OCTET(a) & 0xe0u) == 0xc0u)
#define CLASSD_ADDR(a)  ((FIRST_OCTET(a) & 0xf0u) == 0xe0u)
#define CLASSE_ADDR(a)  (((FIRST_OCTET(a) & 0xf0u) == 0xf0u) && ((a) != INADDR_BCAST))

#define IP_LOOPBACK_ADDR(x) (FIRST_OCTET(x) == 0x7fu)

#define NETCLASS_MASK(a) \
    (CLASSA_ADDR(a) ? CLASSA_MASK : \
    (CLASSB_ADDR(a) ? CLASSB_MASK : \
    (CLASSC_ADDR(a) ? CLASSC_MASK : \
    (CLASSD_ADDR(a) ? CLASSD_MASK : CLASSE_MASK))))

#define IS_BROADCAST_ADDR(a) \
    (((a) == INADDR_BCAST) || \
     (CLASSA_ADDR(a) && (((a) & ~CLASSA_MASK) == ~CLASSA_MASK)) || \
     (CLASSB_ADDR(a) && (((a) & ~CLASSB_MASK) == ~CLASSB_MASK)) || \
     (CLASSC_ADDR(a) && (((a) & ~CLASSC_MASK) == ~CLASSC_MASK)))

/* rip.h: hash table and entry flags */
#define HASH_TABLE_SIZE     101u
#define MAX_ROUTE_SLOTS     256u

#define NEW_ENTRY           0x0001u
#define TIMEOUT_TIMER       0x0002u
#define GARBAGE_TIMER       0x0004u
#define ROUTE_CHANGE        0x0008u
#define ROUTE_UPDATE        0x0010u
#define ROUTE_ZOMBIE        0x0020u
#define ROUTE_HOST          0x0040u

/* rip.h: wire format constants */
#define RIP_MESSAGE_SIZE                512u
#define RIP_HEADER_SIZE                 4u
#define RIP_ENTRY_SIZE                  20u
#define RIP_REQUEST                     1u
#define RIP_RESPONSE                    2u
#define RIP_PORT                        520u
#define METRIC_INFINITE                 16u
#define RIP_MULTIADDR                   0x090000E0u
#define RIP_MAX_AUTHKEY_SIZE            16u
#define RIP_AUTHTYPE_NONE               1u
#define RIP_AUTHTYPE_SIMPLE_PASSWORD    2u
#define RIP_AUTHTYPE_MD5                3u
#define ADDRFAMILY_AUTHENT              0xFFFFu
#define AF_INET_WIRE                    2u

/* rip.h: timer defaults and bounds (milliseconds) */
#define DEF_SPLITHORIZON        1u
#define DEF_POISONREVERSE       1u
#define DEF_ACCEPT_HOST         0u
#define DEF_ANNOUNCE_HOST       0u
#define DEF_ACCEPT_DEFAULT      0u
#define DEF_ANNOUNCE_DEFAULT    0u
#define DEF_OVERWRITESTATIC     0u
#define DEF_ROUTETIMEOUT        (180u * 1000u)
#define DEF_LOCALROUTETIMEOUT   (90u * 1000u)
#define DEF_GARBAGETIMEOUT      (120u * 1000u)
#define DEF_UPDATEFREQUENCY     (30u * 1000u)
#define DEF_TRIGGERFREQUENCY    (5u * 1000u)

#define MIN_ROUTETIMEOUT        (15u * 1000u)
#define MIN_GARBAGETIMEOUT      (15u * 1000u)
#define MIN_UPDATEFREQUENCY     (15u * 1000u)
#define MIN_TRIGGERFREQUENCY    (1u * 1000u)

#define MAX_ROUTETIMEOUT        (60u * 60u * 24u * 3u * 1000u)
#define MAX_GARBAGETIMEOUT      (60u * 60u * 24u * 3u * 1000u)
#define MAX_UPDATEFREQUENCY     (60u * 60u * 24u * 1000u)
#define MAX_TRIGGERFREQUENCY    (60u * 60u * 24u * 1000u)

/* Slot index sentinel */
#define INVALID_SLOT 0xffffffffu

/* Combined HASH_TABLE_ENTRY (rip.h) + IPROUTE_ENTRY metadata (map.h) */
typedef struct {
    uint32_t next;        /* next slot index in hash bucket, or INVALID_SLOT */
    uint32_t prev;        /* prev slot index in hash bucket, or INVALID_SLOT */
    uint32_t in_use;      /* 1 when allocated */
    uint32_t if_index;    /* ire_index / dwIndex */
    uint32_t dest;        /* ire_dest / dwDestaddr (network order) */
    uint32_t mask;        /* ire_mask / dwNetmask (network order) */
    uint32_t nexthop;     /* ire_nexthop / dwNexthop (network order) */
    uint32_t type;        /* IRE_TYPE_* */
    uint32_t proto;       /* IRE_PROTO_* */
    uint32_t metric;      /* host order (1..16) */
    uint32_t flags;       /* NEW_ENTRY, TIMEOUT_TIMER, GARBAGE_TIMER, ... */
    int32_t  timeout_ms;  /* remaining timeout or garbage timer in ms */
} RipRouteSlot;

/* RIP_PARAMETERS (rip.h) */
typedef struct {
    uint32_t accept_host;
    uint32_t announce_host;
    uint32_t accept_default;
    uint32_t announce_default;
    uint32_t split_horizon;
    uint32_t poison_reverse;
    uint32_t route_timeout_ms;
    uint32_t garbage_timeout_ms;
    uint32_t update_freq_ms;
    uint32_t trigger_freq_ms;
    uint32_t overwrite_static;
} RipParams;

/* RIP_STATISTICS / RIP_ADDRESS_STATISTICS (rip.h) */
typedef struct {
    uint32_t route_count;
    uint32_t routes_added;
    uint32_t routes_deleted;
    uint32_t add_failures;
    uint32_t delete_failures;
    uint32_t bad_packets;
    uint32_t bad_entries;
    uint32_t requests_rx;
    uint32_t responses_rx;
    uint32_t route_changes;
    uint32_t zombies_expired;
} RipStats;

/* All large state is static to stay well inside the 64 KiB wasm stack. */
static uint32_t     g_buckets[HASH_TABLE_SIZE];
static RipRouteSlot g_slots[MAX_ROUTE_SLOTS];
static uint8_t      g_pkt_buf[RIP_MESSAGE_SIZE];
static RipParams    g_params;
static RipStats     g_stats;

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t clamp_u32(uint32_t val, uint32_t min_val, uint32_t max_val) {
    if (val < min_val) {
        return min_val;
    }
    if (val > max_val) {
        return max_val;
    }
    return val;
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xffu);
    p[1] = (uint8_t)(v & 0xffu);
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xffu);
    p[1] = (uint8_t)((v >> 16) & 0xffu);
    p[2] = (uint8_t)((v >> 8) & 0xffu);
    p[3] = (uint8_t)(v & 0xffu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

static void write_net32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
    p[2] = (uint8_t)((v >> 16) & 0xffu);
    p[3] = (uint8_t)((v >> 24) & 0xffu);
}

static uint32_t read_net32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint32_t hash_value_internal(uint32_t addr) {
    /* Exact HASH_VALUE(ad) macro from rip.h */
    uint32_t sum = (addr & 0xffu) +
                   ((addr >> 8) & 0xffu) +
                   ((addr >> 16) & 0xffu) +
                   ((addr >> 24) & 0xffu);
    return sum % HASH_TABLE_SIZE;
}

static uint32_t is_valid_type(uint32_t type) {
    return (type >= IRE_TYPE_OTHER && type <= IRE_TYPE_INDIRECT) ? 1u : 0u;
}

static uint32_t is_valid_proto(uint32_t proto) {
    return (proto >= IRE_PROTO_OTHER && proto <= IRE_PROTO_BGP) ? 1u : 0u;
}

static uint32_t alloc_slot(void) {
    uint32_t i;
    for (i = 0u; i < MAX_ROUTE_SLOTS; i++) {
        if (g_slots[i].in_use == 0u) {
            zero_bytes((uint8_t *)&g_slots[i], (uint32_t)sizeof(RipRouteSlot));
            g_slots[i].next = INVALID_SLOT;
            g_slots[i].prev = INVALID_SLOT;
            g_slots[i].in_use = 1u;
            return i;
        }
    }
    return INVALID_SLOT;
}

static void unlink_and_free_slot(uint32_t bucket, uint32_t slot) {
    uint32_t prev = g_slots[slot].prev;
    uint32_t next = g_slots[slot].next;

    if (prev != INVALID_SLOT) {
        g_slots[prev].next = next;
    } else {
        g_buckets[bucket] = next;
    }
    if (next != INVALID_SLOT) {
        g_slots[next].prev = prev;
    }

    zero_bytes((uint8_t *)&g_slots[slot], (uint32_t)sizeof(RipRouteSlot));
    g_slots[slot].next = INVALID_SLOT;
    g_slots[slot].prev = INVALID_SLOT;
    if (g_stats.route_count > 0u) {
        g_stats.route_count--;
    }
}

static uint32_t find_slot(uint32_t dest, uint32_t mask, uint32_t if_index, uint32_t match_if) {
    uint32_t bucket = hash_value_internal(dest);
    uint32_t cur = g_buckets[bucket];
    while (cur != INVALID_SLOT) {
        if (g_slots[cur].in_use != 0u &&
            g_slots[cur].dest == dest &&
            g_slots[cur].mask == mask &&
            (match_if == 0u || g_slots[cur].if_index == if_index)) {
            return cur;
        }
        cur = g_slots[cur].next;
    }
    return INVALID_SLOT;
}

WASM_EXPORT void tcprip_reset(void) {
    uint32_t i;
    for (i = 0u; i < HASH_TABLE_SIZE; i++) {
        g_buckets[i] = INVALID_SLOT;
    }
    for (i = 0u; i < MAX_ROUTE_SLOTS; i++) {
        zero_bytes((uint8_t *)&g_slots[i], (uint32_t)sizeof(RipRouteSlot));
        g_slots[i].next = INVALID_SLOT;
        g_slots[i].prev = INVALID_SLOT;
    }
    zero_bytes(g_pkt_buf, RIP_MESSAGE_SIZE);
    zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(RipStats));

    g_params.accept_host = DEF_ACCEPT_HOST;
    g_params.announce_host = DEF_ANNOUNCE_HOST;
    g_params.accept_default = DEF_ACCEPT_DEFAULT;
    g_params.announce_default = DEF_ANNOUNCE_DEFAULT;
    g_params.split_horizon = DEF_SPLITHORIZON;
    g_params.poison_reverse = DEF_POISONREVERSE;
    g_params.route_timeout_ms = DEF_ROUTETIMEOUT;
    g_params.garbage_timeout_ms = DEF_GARBAGETIMEOUT;
    g_params.update_freq_ms = DEF_UPDATEFREQUENCY;
    g_params.trigger_freq_ms = DEF_TRIGGERFREQUENCY;
    g_params.overwrite_static = DEF_OVERWRITESTATIC;
}

WASM_EXPORT uint32_t tcprip_hash_value(uint32_t addr) {
    return hash_value_internal(addr);
}

WASM_EXPORT uint32_t tcprip_netclass_mask(uint32_t addr) {
    return NETCLASS_MASK(addr);
}

WASM_EXPORT uint32_t tcprip_is_broadcast(uint32_t addr) {
    return IS_BROADCAST_ADDR(addr) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcprip_is_loopback(uint32_t addr) {
    return IP_LOOPBACK_ADDR(addr) ? 1u : 0u;
}

WASM_EXPORT void tcprip_set_params(
    uint32_t split_horizon,
    uint32_t poison_reverse,
    uint32_t route_timeout_ms,
    uint32_t garbage_timeout_ms,
    uint32_t update_freq_ms,
    uint32_t trigger_freq_ms
) {
    g_params.split_horizon = split_horizon ? 1u : 0u;
    g_params.poison_reverse = poison_reverse ? 1u : 0u;
    g_params.route_timeout_ms = clamp_u32(route_timeout_ms, MIN_ROUTETIMEOUT, MAX_ROUTETIMEOUT);
    g_params.garbage_timeout_ms = clamp_u32(garbage_timeout_ms, MIN_GARBAGETIMEOUT, MAX_GARBAGETIMEOUT);
    g_params.update_freq_ms = clamp_u32(update_freq_ms, MIN_UPDATEFREQUENCY, MAX_UPDATEFREQUENCY);
    g_params.trigger_freq_ms = clamp_u32(trigger_freq_ms, MIN_TRIGGERFREQUENCY, MAX_TRIGGERFREQUENCY);
}

WASM_EXPORT void tcprip_set_policy(
    uint32_t accept_host,
    uint32_t announce_host,
    uint32_t accept_default,
    uint32_t announce_default,
    uint32_t overwrite_static
) {
    g_params.accept_host = accept_host ? 1u : 0u;
    g_params.announce_host = announce_host ? 1u : 0u;
    g_params.accept_default = accept_default ? 1u : 0u;
    g_params.announce_default = announce_default ? 1u : 0u;
    g_params.overwrite_static = overwrite_static ? 1u : 0u;
}

WASM_EXPORT uint32_t tcprip_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_pkt_buf;
}

WASM_EXPORT uint32_t tcprip_get_buf_size(void) {
    return RIP_MESSAGE_SIZE;
}

WASM_EXPORT uint32_t tcprip_pkt_init(uint32_t command, uint32_t version) {
    if ((command != RIP_REQUEST && command != RIP_RESPONSE) ||
        (version != 1u && version != 2u)) {
        return 0u;
    }
    zero_bytes(g_pkt_buf, RIP_MESSAGE_SIZE);
    g_pkt_buf[0] = (uint8_t)command;
    g_pkt_buf[1] = (uint8_t)version;
    g_pkt_buf[2] = 0u;
    g_pkt_buf[3] = 0u;
    return RIP_HEADER_SIZE;
}

WASM_EXPORT uint32_t tcprip_pkt_add_entry(
    uint32_t offset,
    uint32_t addr_family,
    uint32_t route_tag,
    uint32_t ip_addr,
    uint32_t subnet_mask,
    uint32_t next_hop,
    uint32_t metric
) {
    uint8_t *p;
    if (offset < RIP_HEADER_SIZE ||
        offset + RIP_ENTRY_SIZE > RIP_MESSAGE_SIZE ||
        ((offset - RIP_HEADER_SIZE) % RIP_ENTRY_SIZE) != 0u) {
        return 0u;
    }
    p = g_pkt_buf + offset;
    write_be16(p + 0, addr_family);
    write_be16(p + 2, route_tag);
    write_net32(p + 4, ip_addr);
    write_net32(p + 8, subnet_mask);
    write_net32(p + 12, next_hop);
    write_be32(p + 16, metric);
    return offset + RIP_ENTRY_SIZE;
}

WASM_EXPORT uint32_t tcprip_pkt_add_auth(
    uint32_t offset,
    uint32_t auth_type,
    uint32_t key_ptr,
    uint32_t key_len
) {
    uint8_t *p;
    uint32_t n;
    if (offset != RIP_HEADER_SIZE || offset + RIP_ENTRY_SIZE > RIP_MESSAGE_SIZE) {
        return 0u;
    }
    if (auth_type != RIP_AUTHTYPE_NONE &&
        auth_type != RIP_AUTHTYPE_SIMPLE_PASSWORD &&
        auth_type != RIP_AUTHTYPE_MD5) {
        return 0u;
    }
    p = g_pkt_buf + offset;
    zero_bytes(p, RIP_ENTRY_SIZE);
    write_be16(p + 0, ADDRFAMILY_AUTHENT);
    write_be16(p + 2, auth_type);
    n = key_len;
    if (n > RIP_MAX_AUTHKEY_SIZE) {
        n = RIP_MAX_AUTHKEY_SIZE;
    }
    if (n > 0u && key_ptr != 0u) {
        copy_bytes(p + 4, (const uint8_t *)(uintptr_t)key_ptr, n);
    }
    return offset + RIP_ENTRY_SIZE;
}

WASM_EXPORT uint32_t tcprip_pkt_parse_header(uint32_t pkt_ptr, uint32_t pkt_len) {
    const uint8_t *p;
    uint32_t cmd;
    uint32_t ver;
    uint32_t count;

    if (pkt_ptr == 0u || pkt_len < RIP_HEADER_SIZE || pkt_len > RIP_MESSAGE_SIZE ||
        ((pkt_len - RIP_HEADER_SIZE) % RIP_ENTRY_SIZE) != 0u) {
        g_stats.bad_packets++;
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)pkt_ptr;
    cmd = (uint32_t)p[0];
    ver = (uint32_t)p[1];
    if ((cmd != RIP_REQUEST && cmd != RIP_RESPONSE) || (ver != 1u && ver != 2u)) {
        g_stats.bad_packets++;
        return 0u;
    }
    if (cmd == RIP_REQUEST) {
        g_stats.requests_rx++;
    } else {
        g_stats.responses_rx++;
    }
    count = (pkt_len - RIP_HEADER_SIZE) / RIP_ENTRY_SIZE;
    return (count << 16) | (ver << 8) | cmd;
}

WASM_EXPORT uint32_t tcprip_pkt_read_entry_field(
    uint32_t pkt_ptr,
    uint32_t entry_index,
    uint32_t field_id
) {
    uint32_t off;
    const uint8_t *p;
    if (pkt_ptr == 0u) {
        return 0u;
    }
    off = RIP_HEADER_SIZE + entry_index * RIP_ENTRY_SIZE;
    if (off + RIP_ENTRY_SIZE > RIP_MESSAGE_SIZE) {
        return 0u;
    }
    p = (const uint8_t *)(uintptr_t)pkt_ptr + off;
    switch (field_id) {
        case 0u: return read_be16(p + 0);   /* wAddrFamily */
        case 1u: return read_be16(p + 2);   /* wRoutetag / wAuthType */
        case 2u: return read_net32(p + 4);  /* dwAddress */
        case 3u: return read_net32(p + 8);  /* dwSubnetmask */
        case 4u: return read_net32(p + 12); /* dwNexthop */
        case 5u: return read_be32(p + 16);  /* dwMetric */
        default: return 0u;
    }
}

/* map.h / map.c AddRoute equivalent with upsert on existing destination/mask/if */
WASM_EXPORT uint32_t tcprip_route_add(
    uint32_t proto,
    uint32_t type,
    uint32_t if_index,
    uint32_t dest,
    uint32_t mask,
    uint32_t nexthop,
    uint32_t metric
) {
    uint32_t slot;
    uint32_t bucket;
    uint32_t effective_metric;

    if (is_valid_proto(proto) == 0u || is_valid_type(type) == 0u) {
        g_stats.add_failures++;
        return ERROR_INVALID_PARAM_CODE;
    }
    /* map.h: fails if (dwDestVal & ~dwMaskVal) is non-zero */
    if ((dest & ~mask) != 0u) {
        g_stats.add_failures++;
        return ERROR_INVALID_PARAM_CODE;
    }

    effective_metric = (metric == IRE_METRIC_UNUSED) ? 1u : metric;
    if (effective_metric > METRIC_INFINITE) {
        effective_metric = METRIC_INFINITE;
    }

    slot = find_slot(dest, mask, if_index, 1u);
    if (slot != INVALID_SLOT) {
        /* map.c: ERROR_ALREADY_EXISTS falls back to SetIpForwardEntry */
        g_slots[slot].proto = proto;
        g_slots[slot].type = type;
        g_slots[slot].nexthop = nexthop;
        g_slots[slot].metric = effective_metric;
        g_slots[slot].flags = (g_slots[slot].flags & ~(GARBAGE_TIMER | ROUTE_ZOMBIE)) |
                              ROUTE_UPDATE | ROUTE_CHANGE | TIMEOUT_TIMER;
        if (mask == HOSTADDR_MASK) {
            g_slots[slot].flags |= ROUTE_HOST;
        }
        g_slots[slot].timeout_ms = (int32_t)g_params.route_timeout_ms;
        if (effective_metric == METRIC_INFINITE) {
            g_slots[slot].flags = (g_slots[slot].flags & ~TIMEOUT_TIMER) | GARBAGE_TIMER | ROUTE_ZOMBIE;
            g_slots[slot].timeout_ms = (int32_t)g_params.garbage_timeout_ms;
        }
        g_stats.route_changes++;
        return NO_ERROR_CODE;
    }

    slot = alloc_slot();
    if (slot == INVALID_SLOT) {
        g_stats.add_failures++;
        return ERROR_NOT_ENOUGH_MEM_CODE;
    }

    bucket = hash_value_internal(dest);
    g_slots[slot].if_index = if_index;
    g_slots[slot].dest = dest;
    g_slots[slot].mask = mask;
    g_slots[slot].nexthop = nexthop;
    g_slots[slot].type = type;
    g_slots[slot].proto = proto;
    g_slots[slot].metric = effective_metric;
    g_slots[slot].flags = NEW_ENTRY | ROUTE_CHANGE | TIMEOUT_TIMER;
    if (mask == HOSTADDR_MASK) {
        g_slots[slot].flags |= ROUTE_HOST;
    }
    g_slots[slot].timeout_ms = (int32_t)g_params.route_timeout_ms;
    if (effective_metric == METRIC_INFINITE) {
        g_slots[slot].flags = (g_slots[slot].flags & ~TIMEOUT_TIMER) | GARBAGE_TIMER | ROUTE_ZOMBIE;
        g_slots[slot].timeout_ms = (int32_t)g_params.garbage_timeout_ms;
    }

    g_slots[slot].prev = INVALID_SLOT;
    g_slots[slot].next = g_buckets[bucket];
    if (g_buckets[bucket] != INVALID_SLOT) {
        g_slots[g_buckets[bucket]].prev = slot;
    }
    g_buckets[bucket] = slot;

    g_stats.route_count++;
    g_stats.routes_added++;
    g_stats.route_changes++;
    return NO_ERROR_CODE;
}

/* map.c DeleteRoute equivalent */
WASM_EXPORT uint32_t tcprip_route_delete(
    uint32_t if_index,
    uint32_t dest,
    uint32_t mask,
    uint32_t nexthop
) {
    uint32_t bucket = hash_value_internal(dest);
    uint32_t cur = g_buckets[bucket];

    while (cur != INVALID_SLOT) {
        if (g_slots[cur].in_use != 0u &&
            g_slots[cur].if_index == if_index &&
            g_slots[cur].dest == dest &&
            g_slots[cur].mask == mask &&
            (nexthop == 0u || g_slots[cur].nexthop == nexthop)) {
            unlink_and_free_slot(bucket, cur);
            g_stats.routes_deleted++;
            g_stats.route_changes++;
            return NO_ERROR_CODE;
        }
        cur = g_slots[cur].next;
    }

    g_stats.delete_failures++;
    return ERROR_NOT_FOUND_CODE;
}

/* Returns 1-based slot index when found, or 0 when absent. */
WASM_EXPORT uint32_t tcprip_route_lookup(uint32_t dest, uint32_t mask, uint32_t if_index) {
    uint32_t slot = find_slot(dest, mask, if_index, (if_index != 0xffffffffu) ? 1u : 0u);
    if (slot == INVALID_SLOT) {
        return 0u;
    }
    return slot + 1u;
}

WASM_EXPORT uint32_t tcprip_route_get_field(uint32_t slot_1based, uint32_t field_id) {
    uint32_t slot;
    if (slot_1based == 0u || slot_1based > MAX_ROUTE_SLOTS) {
        return 0u;
    }
    slot = slot_1based - 1u;
    if (g_slots[slot].in_use == 0u) {
        return 0u;
    }
    switch (field_id) {
        case 0u: return g_slots[slot].dest;
        case 1u: return g_slots[slot].mask;
        case 2u: return g_slots[slot].nexthop;
        case 3u: return g_slots[slot].if_index;
        case 4u: return g_slots[slot].type;
        case 5u: return g_slots[slot].proto;
        case 6u: return g_slots[slot].metric;
        case 7u: return g_slots[slot].flags;
        case 8u: return (uint32_t)(g_slots[slot].timeout_ms > 0 ? g_slots[slot].timeout_ms : 0);
        default: return 0u;
    }
}

WASM_EXPORT uint32_t tcprip_route_count(void) {
    return g_stats.route_count;
}

/*
 * Advance RIP route aging timers by elapsed_ms.
 * Transitions active IRE_PROTO_RIP routes:
 *   TIMEOUT_TIMER -> expired -> GARBAGE_TIMER | ROUTE_ZOMBIE | ROUTE_CHANGE
 *                               with METRIC_INFINITE (16)
 *   GARBAGE_TIMER -> expired -> removed from hash table
 */
WASM_EXPORT uint32_t tcprip_route_age_tick(uint32_t elapsed_ms) {
    uint32_t bucket;
    uint32_t events = 0u;
    int32_t delta = (elapsed_ms > 0x7fffffffu) ? 0x7fffffff : (int32_t)elapsed_ms;

    for (bucket = 0u; bucket < HASH_TABLE_SIZE; bucket++) {
        uint32_t cur = g_buckets[bucket];
        while (cur != INVALID_SLOT) {
            uint32_t next = g_slots[cur].next;
            if (g_slots[cur].in_use != 0u && g_slots[cur].proto == IRE_PROTO_RIP) {
                g_slots[cur].timeout_ms -= delta;
                if (g_slots[cur].timeout_ms <= 0) {
                    if ((g_slots[cur].flags & GARBAGE_TIMER) != 0u) {
                        unlink_and_free_slot(bucket, cur);
                        g_stats.routes_deleted++;
                        g_stats.zombies_expired++;
                        events++;
                    } else {
                        g_slots[cur].flags = (g_slots[cur].flags & ~TIMEOUT_TIMER) |
                                             GARBAGE_TIMER | ROUTE_CHANGE | ROUTE_ZOMBIE;
                        g_slots[cur].metric = METRIC_INFINITE;
                        g_slots[cur].timeout_ms = (int32_t)g_params.garbage_timeout_ms;
                        g_stats.route_changes++;
                        events++;
                    }
                }
            }
            cur = next;
        }
    }
    return events;
}

/*
 * Split-horizon / poisoned-reverse check for advertising slot_1based on out_if_index.
 * Returns: 0 = suppress, 1 = announce normal metric, 2 = announce METRIC_INFINITE (16).
 */
WASM_EXPORT uint32_t tcprip_should_announce(uint32_t slot_1based, uint32_t out_if_index) {
    uint32_t slot;
    if (slot_1based == 0u || slot_1based > MAX_ROUTE_SLOTS) {
        return 0u;
    }
    slot = slot_1based - 1u;
    if (g_slots[slot].in_use == 0u) {
        return 0u;
    }
    if (g_slots[slot].dest == 0u && g_slots[slot].mask == 0u && g_params.announce_default == 0u) {
        return 0u;
    }
    if (g_slots[slot].mask == HOSTADDR_MASK && g_params.announce_host == 0u) {
        return 0u;
    }
    if (g_slots[slot].proto == IRE_PROTO_RIP && g_slots[slot].if_index == out_if_index) {
        if (g_params.split_horizon != 0u) {
            if (g_params.poison_reverse != 0u) {
                return 2u;
            }
            return 0u;
        }
    }
    if (g_slots[slot].metric >= METRIC_INFINITE || (g_slots[slot].flags & GARBAGE_TIMER) != 0u) {
        return 2u;
    }
    return 1u;
}

/*
 * Process one incoming RIP route entry.
 * Returns: 0 = ignored, 1 = added, 2 = updated, 3 = marked unreachable, 4 = bad entry.
 */
WASM_EXPORT uint32_t tcprip_process_entry(
    uint32_t if_index,
    uint32_t src_addr,
    uint32_t dest,
    uint32_t mask,
    uint32_t nexthop,
    uint32_t metric,
    uint32_t version
) {
    uint32_t eff_mask = mask;
    uint32_t eff_hop = (nexthop == 0u) ? src_addr : nexthop;
    uint32_t new_metric;
    uint32_t existing;

    if (metric == 0u || metric > METRIC_INFINITE || (version != 1u && version != 2u)) {
        g_stats.bad_entries++;
        return 4u;
    }
    if (IP_LOOPBACK_ADDR(dest) || CLASSD_ADDR(dest) || CLASSE_ADDR(dest) ||
        IS_BROADCAST_ADDR(dest)) {
        g_stats.bad_entries++;
        return 4u;
    }
    if (version == 1u || eff_mask == 0u) {
        eff_mask = (dest == 0u) ? 0u : NETCLASS_MASK(dest);
    }
    if ((dest & ~eff_mask) != 0u) {
        g_stats.bad_entries++;
        return 4u;
    }
    if (dest == 0u && eff_mask == 0u && g_params.accept_default == 0u) {
        return 0u;
    }
    if (eff_mask == HOSTADDR_MASK && g_params.accept_host == 0u) {
        return 0u;
    }

    new_metric = metric + 1u;
    if (new_metric > METRIC_INFINITE) {
        new_metric = METRIC_INFINITE;
    }

    existing = find_slot(dest, eff_mask, if_index, 0u);
    if (existing == INVALID_SLOT) {
        if (new_metric >= METRIC_INFINITE) {
            return 0u;
        }
        if (tcprip_route_add(IRE_PROTO_RIP, IRE_TYPE_INDIRECT, if_index,
                             dest, eff_mask, eff_hop, new_metric) == NO_ERROR_CODE) {
            return 1u;
        }
        return 0u;
    }

    if (g_slots[existing].proto != IRE_PROTO_RIP && g_params.overwrite_static == 0u) {
        return 0u;
    }

    if (g_slots[existing].nexthop == eff_hop && g_slots[existing].if_index == if_index) {
        if (new_metric >= METRIC_INFINITE) {
            if ((g_slots[existing].flags & GARBAGE_TIMER) == 0u) {
                g_slots[existing].metric = METRIC_INFINITE;
                g_slots[existing].flags = (g_slots[existing].flags & ~TIMEOUT_TIMER) |
                                          GARBAGE_TIMER | ROUTE_CHANGE | ROUTE_ZOMBIE;
                g_slots[existing].timeout_ms = (int32_t)g_params.garbage_timeout_ms;
                g_stats.route_changes++;
                return 3u;
            }
            return 0u;
        }
        g_slots[existing].metric = new_metric;
        g_slots[existing].flags = (g_slots[existing].flags & ~(GARBAGE_TIMER | ROUTE_ZOMBIE)) |
                                  TIMEOUT_TIMER | ROUTE_UPDATE;
        g_slots[existing].timeout_ms = (int32_t)g_params.route_timeout_ms;
        return 2u;
    }

    if (new_metric < g_slots[existing].metric) {
        g_slots[existing].if_index = if_index;
        g_slots[existing].nexthop = eff_hop;
        g_slots[existing].metric = new_metric;
        g_slots[existing].proto = IRE_PROTO_RIP;
        g_slots[existing].type = IRE_TYPE_INDIRECT;
        g_slots[existing].flags = (g_slots[existing].flags & ~(GARBAGE_TIMER | ROUTE_ZOMBIE)) |
                                  TIMEOUT_TIMER | ROUTE_UPDATE | ROUTE_CHANGE;
        g_slots[existing].timeout_ms = (int32_t)g_params.route_timeout_ms;
        g_stats.route_changes++;
        return 2u;
    }

    return 0u;
}

WASM_EXPORT uint32_t tcprip_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case 0u:  return g_stats.route_count;
        case 1u:  return g_stats.routes_added;
        case 2u:  return g_stats.routes_deleted;
        case 3u:  return g_stats.add_failures;
        case 4u:  return g_stats.delete_failures;
        case 5u:  return g_stats.bad_packets;
        case 6u:  return g_stats.bad_entries;
        case 7u:  return g_stats.requests_rx;
        case 8u:  return g_stats.responses_rx;
        case 9u:  return g_stats.route_changes;
        case 10u: return g_stats.zombies_expired;
        default:  return 0u;
    }
}
