/*
 * Standalone freestanding C->WASM port of NT 5.1 Routing Table Manager API
 * helpers from:
 *   net/tcpip/apis/routetab/routetab.h
 *   net/tcpip/apis/routetab/routetab.c
 *   net/tcpip/apis/routetab/entry.c
 *   net/tcpip/apis/routetab/rtdefs.h
 *
 * Uses static storage and explicit byte loops so freestanding wasm32 builds
 * have zero imports (no memcpy, memset, or 64-bit compiler-rt helpers).
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define RT_EXPORT __attribute__((used, visibility("default")))

/* Error codes matching Win32 / NT routetab.c return conventions. */
#define RT_NO_ERROR                 0u
#define RT_ERROR_NOT_ENOUGH_MEMORY  8u
#define RT_ERROR_INVALID_PARAMETER  87u
#define RT_ERROR_NOT_FOUND          1168u

/* Route entry types (routetab.h: IRE_TYPE_*). */
#define IRE_TYPE_OTHER              1u
#define IRE_TYPE_INVALID            2u
#define IRE_TYPE_DIRECT             3u
#define IRE_TYPE_INDIRECT           4u

/* Route protocol values (routetab.h: IRE_PROTO_*). */
#define IRE_PROTO_OTHER             1u
#define IRE_PROTO_LOCAL             2u
#define IRE_PROTO_NETMGMT           3u
#define IRE_PROTO_ICMP              4u
#define IRE_PROTO_EGP               5u
#define IRE_PROTO_GGP               6u
#define IRE_PROTO_HELLO             7u
#define IRE_PROTO_RIP               8u
#define IRE_PROTO_IS_IS             9u
#define IRE_PROTO_ES_IS             10u
#define IRE_PROTO_CISCO             11u
#define IRE_PROTO_BBN               12u
#define IRE_PROTO_OSPF              13u
#define IRE_PROTO_BGP               14u

/* Unused metric sentinel (routetab.h: IRE_METRIC_UNUSED). */
#define IRE_METRIC_UNUSED           0xFFFFFFFFu

/* Interface constants (routetab.h). */
#define MAX_PHYSADDR_SIZE           8u
#define MAX_IFDESCR_LEN             256u

#define IF_TYPE_OTHER               1u
#define IF_TYPE_ETHERNET            6u
#define IF_TYPE_TOKENRING           9u
#define IF_TYPE_FDDI                15u
#define IF_TYPE_PPP                 23u
#define IF_TYPE_LOOPBACK            24u
#define IF_TYPE_SLIP                28u

#define IF_STATUS_UP                1u
#define IF_STATUS_DOWN              2u
#define IF_STATUS_TESTING           3u

/* Classful network masks and switch constants (rtdefs.h). */
#define CLASS_A_MASK                0x000000FFu
#define CLASS_B_MASK                0x0000FFFFu
#define CLASS_C_MASK                0x00FFFFFFu
#define CLASS_SHIFT                 5u
#define CLA0                        0u
#define CLA1                        1u
#define CLA2                        2u
#define CLA3                        3u
#define CLB0                        4u
#define CLB1                        5u
#define CLC                         6u
#define CLI                         7u

/* Table capacities kept static for the 64 KiB wasm stack. */
#define RT_MAX_INTERFACES           16u
#define RT_MAX_ADDRESSES            32u
#define RT_MAX_ROUTES               64u

#define RT_INVALID_INDEX            0xFFFFFFFFu

/* Field selectors for rt_get_if_entry_field. */
#define RT_IF_FIELD_INDEX           0u
#define RT_IF_FIELD_TYPE            1u
#define RT_IF_FIELD_MTU             2u
#define RT_IF_FIELD_SPEED           3u
#define RT_IF_FIELD_ADMIN_STATUS    4u
#define RT_IF_FIELD_OPER_STATUS     5u
#define RT_IF_FIELD_IN_OCTETS       6u
#define RT_IF_FIELD_IN_UCAST_PKTS   7u
#define RT_IF_FIELD_IN_ERRORS       8u
#define RT_IF_FIELD_OUT_OCTETS      9u
#define RT_IF_FIELD_OUT_UCAST_PKTS  10u
#define RT_IF_FIELD_OUT_ERRORS      11u

/* Field selectors for rt_get_ip_address_field. */
#define RT_ADDR_FIELD_ADDRESS       0u
#define RT_ADDR_FIELD_INDEX         1u
#define RT_ADDR_FIELD_NETMASK       2u
#define RT_ADDR_FIELD_BCAST         3u
#define RT_ADDR_FIELD_REASM_SIZE    4u
#define RT_ADDR_FIELD_CONTEXT       5u

/* Field selectors for rt_get_route_field. */
#define RT_ROUTE_FIELD_DEST         0u
#define RT_ROUTE_FIELD_INDEX        1u
#define RT_ROUTE_FIELD_METRIC1      2u
#define RT_ROUTE_FIELD_NEXTHOP      3u
#define RT_ROUTE_FIELD_TYPE         4u
#define RT_ROUTE_FIELD_PROTO        5u
#define RT_ROUTE_FIELD_AGE          6u
#define RT_ROUTE_FIELD_MASK         7u
#define RT_ROUTE_FIELD_METRIC2      8u
#define RT_ROUTE_FIELD_METRIC3      9u
#define RT_ROUTE_FIELD_METRIC4      10u
#define RT_ROUTE_FIELD_METRIC5      11u
#define RT_ROUTE_FIELD_CONTEXT      12u

/* Stat selectors for rt_get_stat. */
#define RT_STAT_ROUTE_ADDS          0u
#define RT_STAT_ROUTE_UPDATES       1u
#define RT_STAT_ROUTE_DELETES       2u
#define RT_STAT_ROUTE_LOOKUPS       3u
#define RT_STAT_LOOKUP_HITS         4u
#define RT_STAT_LOOKUP_MISSES       5u
#define RT_STAT_INVALID_PARAMS      6u
#define RT_STAT_REFRESHES           7u
#define RT_STAT_NOTIFY_SIGNALS      8u
#define RT_STAT_ACTIVE_ROUTES       9u
#define RT_STAT_ACTIVE_IFS          10u
#define RT_STAT_ACTIVE_ADDRS        11u
#define RT_STAT_TABLE_FULL          12u

/* Mirrors IF_ENTRY in routetab.h. */
typedef struct {
    uint32_t in_use;
    uint32_t ife_index;
    uint32_t ife_type;
    uint32_t ife_mtu;
    uint32_t ife_speed;
    uint32_t ife_physaddrlen;
    uint8_t  ife_physaddr[MAX_PHYSADDR_SIZE];
    uint32_t ife_adminstatus;
    uint32_t ife_operstatus;
    uint32_t ife_lastchange;
    uint32_t ife_inoctets;
    uint32_t ife_inucastpkts;
    uint32_t ife_innucastpkts;
    uint32_t ife_indiscards;
    uint32_t ife_inerrors;
    uint32_t ife_inunknownprotos;
    uint32_t ife_outoctets;
    uint32_t ife_outucastpkts;
    uint32_t ife_outnucastpkts;
    uint32_t ife_outdiscards;
    uint32_t ife_outerrors;
    uint32_t ife_outqlen;
} rt_if_entry_t;

/* Mirrors IPADDRESS_ENTRY in routetab.h. */
typedef struct {
    uint32_t in_use;
    uint32_t iae_address;
    uint32_t iae_index;
    uint32_t iae_netmask;
    uint32_t iae_bcastaddr;
    uint32_t iae_reasmsize;
    uint32_t iae_context;
} rt_ipaddress_entry_t;

/* Mirrors IPROUTE_ENTRY in routetab.h. */
typedef struct {
    uint32_t in_use;
    uint32_t ire_dest;
    uint32_t ire_index;
    uint32_t ire_metric1;
    uint32_t ire_metric2;
    uint32_t ire_metric3;
    uint32_t ire_metric4;
    uint32_t ire_nexthop;
    uint32_t ire_type;
    uint32_t ire_proto;
    uint32_t ire_age;
    uint32_t ire_mask;
    uint32_t ire_metric5;
    uint32_t ire_context;
} rt_iproute_entry_t;

/* Mirrors GLOBAL_STRUCT in rtdefs.h with embedded static tables and stats. */
typedef struct {
    uint32_t started;
    uint32_t user_notify_event;
    uint32_t if_count;
    uint32_t addr_count;
    uint32_t route_count;
    uint32_t stat_route_adds;
    uint32_t stat_route_updates;
    uint32_t stat_route_deletes;
    uint32_t stat_route_lookups;
    uint32_t stat_lookup_hits;
    uint32_t stat_lookup_misses;
    uint32_t stat_invalid_params;
    uint32_t stat_refreshes;
    uint32_t stat_notify_signals;
    uint32_t stat_table_full;
    rt_if_entry_t        if_table[RT_MAX_INTERFACES];
    rt_ipaddress_entry_t addr_table[RT_MAX_ADDRESSES];
    rt_iproute_entry_t   route_table[RT_MAX_ROUTES];
} rt_global_state_t;

static rt_global_state_t g_rt;

static void rt_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

/* Convert network-order IPv4 uint32_t (little-endian memory bytes) to host order. */
static uint32_t rt_ntohl(uint32_t n) {
    return ((n & 0x000000FFu) << 24) |
           ((n & 0x0000FF00u) << 8)  |
           ((n & 0x00FF0000u) >> 8)  |
           ((n & 0xFF000000u) >> 24);
}

/* Compute prefix length 0..32 for a contiguous network-order IPv4 mask.
 * Returns RT_INVALID_INDEX if the mask is non-contiguous. */
static uint32_t rt_mask_prefix_len(uint32_t mask_net) {
    uint32_t h = rt_ntohl(mask_net);
    uint32_t prefix = 0u;
    uint32_t seen_zero = 0u;
    uint32_t bit;

    for (bit = 0u; bit < 32u; bit++) {
        if ((h & (0x80000000u >> bit)) != 0u) {
            if (seen_zero != 0u) {
                return RT_INVALID_INDEX;
            }
            prefix++;
        } else {
            seen_zero = 1u;
        }
    }
    return prefix;
}

static uint32_t rt_valid_proto(uint32_t proto) {
    return (proto >= IRE_PROTO_OTHER && proto <= IRE_PROTO_BGP) ? 1u : 0u;
}

static uint32_t rt_valid_route_type(uint32_t type) {
    return (type >= IRE_TYPE_OTHER && type <= IRE_TYPE_INDIRECT) ? 1u : 0u;
}

static uint32_t rt_valid_if_status(uint32_t status) {
    return (status >= IF_STATUS_UP && status <= IF_STATUS_TESTING) ? 1u : 0u;
}

static uint32_t rt_find_if_slot(uint32_t if_index) {
    uint32_t i;
    for (i = 0u; i < RT_MAX_INTERFACES; i++) {
        if (g_rt.if_table[i].in_use != 0u &&
            g_rt.if_table[i].ife_index == if_index) {
            return i;
        }
    }
    return RT_INVALID_INDEX;
}

static uint32_t rt_find_free_if_slot(void) {
    uint32_t i;
    for (i = 0u; i < RT_MAX_INTERFACES; i++) {
        if (g_rt.if_table[i].in_use == 0u) {
            return i;
        }
    }
    return RT_INVALID_INDEX;
}

static uint32_t rt_if_is_usable(uint32_t if_index) {
    uint32_t slot = rt_find_if_slot(if_index);
    if (slot == RT_INVALID_INDEX) {
        /* If no interface entry was registered, treat route as usable so
         * callers can test pure route-table operations standalone. */
        return 1u;
    }
    return (g_rt.if_table[slot].ife_operstatus == IF_STATUS_UP) ? 1u : 0u;
}

static uint32_t rt_find_addr_slot(uint32_t addr, uint32_t if_index) {
    uint32_t i;
    for (i = 0u; i < RT_MAX_ADDRESSES; i++) {
        if (g_rt.addr_table[i].in_use != 0u &&
            g_rt.addr_table[i].iae_address == addr &&
            g_rt.addr_table[i].iae_index == if_index) {
            return i;
        }
    }
    return RT_INVALID_INDEX;
}

static uint32_t rt_find_free_addr_slot(void) {
    uint32_t i;
    for (i = 0u; i < RT_MAX_ADDRESSES; i++) {
        if (g_rt.addr_table[i].in_use == 0u) {
            return i;
        }
    }
    return RT_INVALID_INDEX;
}

static uint32_t rt_find_route_slot(uint32_t if_index, uint32_t dest,
                                   uint32_t mask, uint32_t nexthop) {
    uint32_t i;
    for (i = 0u; i < RT_MAX_ROUTES; i++) {
        if (g_rt.route_table[i].in_use != 0u &&
            g_rt.route_table[i].ire_type != IRE_TYPE_INVALID &&
            g_rt.route_table[i].ire_index == if_index &&
            g_rt.route_table[i].ire_dest == dest &&
            g_rt.route_table[i].ire_mask == mask &&
            g_rt.route_table[i].ire_nexthop == nexthop) {
            return i;
        }
    }
    return RT_INVALID_INDEX;
}

static uint32_t rt_find_free_route_slot(void) {
    uint32_t i;
    for (i = 0u; i < RT_MAX_ROUTES; i++) {
        if (g_rt.route_table[i].in_use == 0u ||
            g_rt.route_table[i].ire_type == IRE_TYPE_INVALID) {
            return i;
        }
    }
    return RT_INVALID_INDEX;
}

/* Returns 1 if candidate route entry is strictly better than current best.
 * Ordering: longest prefix, lowest metric1, direct over indirect, lowest if_index. */
static uint32_t rt_is_better_route(uint32_t cand_slot, uint32_t cand_prefix,
                                   uint32_t best_slot, uint32_t best_prefix) {
    const rt_iproute_entry_t *cand = &g_rt.route_table[cand_slot];
    const rt_iproute_entry_t *best = &g_rt.route_table[best_slot];

    if (cand_prefix != best_prefix) {
        return (cand_prefix > best_prefix) ? 1u : 0u;
    }
    if (cand->ire_metric1 != best->ire_metric1) {
        return (cand->ire_metric1 < best->ire_metric1) ? 1u : 0u;
    }
    if (cand->ire_type != best->ire_type) {
        if (cand->ire_type == IRE_TYPE_DIRECT) {
            return 1u;
        }
        if (best->ire_type == IRE_TYPE_DIRECT) {
            return 0u;
        }
    }
    if (cand->ire_index != best->ire_index) {
        return (cand->ire_index < best->ire_index) ? 1u : 0u;
    }
    return 0u;
}

RT_EXPORT void rt_reset(void) {
    rt_zero_bytes((uint8_t *)&g_rt, (uint32_t)sizeof(g_rt));
}

/* Mirrors RTStartup in entry.c. */
RT_EXPORT uint32_t rt_startup(uint32_t notify_event) {
    rt_reset();
    g_rt.started = 1u;
    g_rt.user_notify_event = notify_event;
    return RT_NO_ERROR;
}

/* Mirrors RTShutdown / RTCleanUp in entry.c. */
RT_EXPORT uint32_t rt_shutdown(void) {
    rt_reset();
    return RT_NO_ERROR;
}

/* Mirrors SetAddrChangeNotifyEvent in routetab.c. */
RT_EXPORT uint32_t rt_set_addr_change_notify_event(uint32_t event_id) {
    g_rt.user_notify_event = event_id;
    return RT_NO_ERROR;
}

RT_EXPORT uint32_t rt_get_addr_change_notify_event(void) {
    return g_rt.user_notify_event;
}

/* Add or update an interface entry mirroring IF_ENTRY in routetab.h. */
RT_EXPORT uint32_t rt_add_interface(uint32_t if_index, uint32_t if_type, uint32_t mtu,
                          uint32_t speed, uint32_t admin_status,
                          uint32_t oper_status) {
    uint32_t slot;
    rt_if_entry_t *ife;

    if (rt_valid_if_status(admin_status) == 0u ||
        rt_valid_if_status(oper_status) == 0u) {
        g_rt.stat_invalid_params++;
        return RT_ERROR_INVALID_PARAMETER;
    }

    slot = rt_find_if_slot(if_index);
    if (slot == RT_INVALID_INDEX) {
        slot = rt_find_free_if_slot();
        if (slot == RT_INVALID_INDEX) {
            g_rt.stat_table_full++;
            return RT_ERROR_NOT_ENOUGH_MEMORY;
        }
        ife = &g_rt.if_table[slot];
        rt_zero_bytes((uint8_t *)ife, (uint32_t)sizeof(*ife));
        ife->in_use = 1u;
        ife->ife_index = if_index;
        g_rt.if_count++;
    } else {
        ife = &g_rt.if_table[slot];
    }

    ife->ife_type = if_type;
    ife->ife_mtu = mtu;
    ife->ife_speed = speed;
    ife->ife_adminstatus = admin_status;
    ife->ife_operstatus = oper_status;
    return RT_NO_ERROR;
}

RT_EXPORT uint32_t rt_set_if_status(uint32_t if_index, uint32_t admin_status,
                          uint32_t oper_status) {
    uint32_t slot;

    if (rt_valid_if_status(admin_status) == 0u ||
        rt_valid_if_status(oper_status) == 0u) {
        g_rt.stat_invalid_params++;
        return RT_ERROR_INVALID_PARAMETER;
    }

    slot = rt_find_if_slot(if_index);
    if (slot == RT_INVALID_INDEX) {
        return RT_ERROR_NOT_FOUND;
    }

    g_rt.if_table[slot].ife_adminstatus = admin_status;
    g_rt.if_table[slot].ife_operstatus = oper_status;
    return RT_NO_ERROR;
}

RT_EXPORT uint32_t rt_update_if_counters(uint32_t if_index, uint32_t in_octets,
                               uint32_t in_pkts, uint32_t out_octets,
                               uint32_t out_pkts, uint32_t errors) {
    uint32_t slot = rt_find_if_slot(if_index);
    rt_if_entry_t *ife;

    if (slot == RT_INVALID_INDEX) {
        return RT_ERROR_NOT_FOUND;
    }

    ife = &g_rt.if_table[slot];
    ife->ife_inoctets += in_octets;
    ife->ife_inucastpkts += in_pkts;
    ife->ife_outoctets += out_octets;
    ife->ife_outucastpkts += out_pkts;
    ife->ife_inerrors += errors;
    return RT_NO_ERROR;
}

/* Mirrors GetIfEntry lookup by dwIfIndex in routetab.c. */
RT_EXPORT uint32_t rt_get_if_entry_field(uint32_t if_index, uint32_t field_id) {
    uint32_t slot = rt_find_if_slot(if_index);
    const rt_if_entry_t *ife;

    if (slot == RT_INVALID_INDEX) {
        return RT_INVALID_INDEX;
    }

    ife = &g_rt.if_table[slot];
    switch (field_id) {
        case RT_IF_FIELD_INDEX:          return ife->ife_index;
        case RT_IF_FIELD_TYPE:           return ife->ife_type;
        case RT_IF_FIELD_MTU:            return ife->ife_mtu;
        case RT_IF_FIELD_SPEED:          return ife->ife_speed;
        case RT_IF_FIELD_ADMIN_STATUS:   return ife->ife_adminstatus;
        case RT_IF_FIELD_OPER_STATUS:    return ife->ife_operstatus;
        case RT_IF_FIELD_IN_OCTETS:      return ife->ife_inoctets;
        case RT_IF_FIELD_IN_UCAST_PKTS:  return ife->ife_inucastpkts;
        case RT_IF_FIELD_IN_ERRORS:      return ife->ife_inerrors;
        case RT_IF_FIELD_OUT_OCTETS:     return ife->ife_outoctets;
        case RT_IF_FIELD_OUT_UCAST_PKTS: return ife->ife_outucastpkts;
        case RT_IF_FIELD_OUT_ERRORS:     return ife->ife_outerrors;
        default:                         return RT_INVALID_INDEX;
    }
}

RT_EXPORT uint32_t rt_get_if_count(void) {
    return g_rt.if_count;
}

/* Add or update an IPADDRESS_ENTRY mirroring routetab.h. */
RT_EXPORT uint32_t rt_add_ip_address(uint32_t addr, uint32_t if_index, uint32_t netmask,
                           uint32_t bcast_addr, uint32_t reasm_size,
                           uint32_t context) {
    uint32_t slot;
    rt_ipaddress_entry_t *iae;

    if (rt_mask_prefix_len(netmask) == RT_INVALID_INDEX) {
        g_rt.stat_invalid_params++;
        return RT_ERROR_INVALID_PARAMETER;
    }

    slot = rt_find_addr_slot(addr, if_index);
    if (slot == RT_INVALID_INDEX) {
        slot = rt_find_free_addr_slot();
        if (slot == RT_INVALID_INDEX) {
            g_rt.stat_table_full++;
            return RT_ERROR_NOT_ENOUGH_MEMORY;
        }
        iae = &g_rt.addr_table[slot];
        iae->in_use = 1u;
        iae->iae_address = addr;
        iae->iae_index = if_index;
        g_rt.addr_count++;
    } else {
        iae = &g_rt.addr_table[slot];
    }

    iae->iae_netmask = netmask;
    iae->iae_bcastaddr = bcast_addr;
    iae->iae_reasmsize = reasm_size;
    iae->iae_context = context;

    if (g_rt.user_notify_event != 0u) {
        g_rt.stat_notify_signals++;
    }
    return RT_NO_ERROR;
}

RT_EXPORT uint32_t rt_delete_ip_address(uint32_t addr, uint32_t if_index) {
    uint32_t slot = rt_find_addr_slot(addr, if_index);
    if (slot == RT_INVALID_INDEX) {
        return RT_ERROR_NOT_FOUND;
    }

    rt_zero_bytes((uint8_t *)&g_rt.addr_table[slot],
                  (uint32_t)sizeof(g_rt.addr_table[slot]));
    g_rt.addr_count--;

    if (g_rt.user_notify_event != 0u) {
        g_rt.stat_notify_signals++;
    }
    return RT_NO_ERROR;
}

RT_EXPORT uint32_t rt_get_ip_address_count(void) {
    return g_rt.addr_count;
}

RT_EXPORT uint32_t rt_get_ip_address_field(uint32_t slot, uint32_t field_id) {
    const rt_ipaddress_entry_t *iae;
    if (slot >= RT_MAX_ADDRESSES || g_rt.addr_table[slot].in_use == 0u) {
        return RT_INVALID_INDEX;
    }

    iae = &g_rt.addr_table[slot];
    switch (field_id) {
        case RT_ADDR_FIELD_ADDRESS:    return iae->iae_address;
        case RT_ADDR_FIELD_INDEX:      return iae->iae_index;
        case RT_ADDR_FIELD_NETMASK:    return iae->iae_netmask;
        case RT_ADDR_FIELD_BCAST:      return iae->iae_bcastaddr;
        case RT_ADDR_FIELD_REASM_SIZE: return iae->iae_reasmsize;
        case RT_ADDR_FIELD_CONTEXT:    return iae->iae_context;
        default:                       return RT_INVALID_INDEX;
    }
}

/* Mirrors RefreshAddresses in routetab.c. */
RT_EXPORT uint32_t rt_refresh_addresses(void) {
    uint32_t i;
    uint32_t removed = 0u;

    g_rt.stat_refreshes++;
    if (g_rt.if_count == 0u) {
        return RT_NO_ERROR;
    }

    for (i = 0u; i < RT_MAX_ADDRESSES; i++) {
        if (g_rt.addr_table[i].in_use != 0u &&
            rt_find_if_slot(g_rt.addr_table[i].iae_index) == RT_INVALID_INDEX) {
            rt_zero_bytes((uint8_t *)&g_rt.addr_table[i],
                          (uint32_t)sizeof(g_rt.addr_table[i]));
            g_rt.addr_count--;
            removed++;
        }
    }

    if (removed != 0u && g_rt.user_notify_event != 0u) {
        g_rt.stat_notify_signals++;
    }
    return RT_NO_ERROR;
}

/* Mirrors AddRoute / UpdateRoute in routetab.c.
 * Per routetab.h, fails with ERROR_INVALID_PARAMETER if (dest & ~mask) != 0. */
RT_EXPORT uint32_t rt_add_route(uint32_t proto, uint32_t type, uint32_t if_index,
                      uint32_t dest, uint32_t mask, uint32_t nexthop,
                      uint32_t metric) {
    uint32_t slot;
    rt_iproute_entry_t *ire;

    if (rt_valid_proto(proto) == 0u ||
        rt_valid_route_type(type) == 0u ||
        rt_mask_prefix_len(mask) == RT_INVALID_INDEX ||
        (dest & (~mask)) != 0u) {
        g_rt.stat_invalid_params++;
        return RT_ERROR_INVALID_PARAMETER;
    }

    slot = rt_find_route_slot(if_index, dest, mask, nexthop);
    if (slot != RT_INVALID_INDEX) {
        ire = &g_rt.route_table[slot];
        ire->ire_proto = proto;
        ire->ire_type = type;
        ire->ire_metric1 = metric;
        ire->ire_metric2 = IRE_METRIC_UNUSED;
        ire->ire_metric3 = IRE_METRIC_UNUSED;
        ire->ire_metric4 = IRE_METRIC_UNUSED;
        ire->ire_metric5 = IRE_METRIC_UNUSED;
        ire->ire_age = 0u;
        g_rt.stat_route_updates++;
        return RT_NO_ERROR;
    }

    slot = rt_find_free_route_slot();
    if (slot == RT_INVALID_INDEX) {
        g_rt.stat_table_full++;
        return RT_ERROR_NOT_ENOUGH_MEMORY;
    }

    ire = &g_rt.route_table[slot];
    ire->in_use = 1u;
    ire->ire_dest = dest;
    ire->ire_index = if_index;
    ire->ire_metric1 = metric;
    ire->ire_metric2 = IRE_METRIC_UNUSED;
    ire->ire_metric3 = IRE_METRIC_UNUSED;
    ire->ire_metric4 = IRE_METRIC_UNUSED;
    ire->ire_nexthop = nexthop;
    ire->ire_type = type;
    ire->ire_proto = proto;
    ire->ire_age = 0u;
    ire->ire_mask = mask;
    ire->ire_metric5 = IRE_METRIC_UNUSED;
    ire->ire_context = 0u;

    g_rt.route_count++;
    g_rt.stat_route_adds++;
    return RT_NO_ERROR;
}

/* Mirrors DeleteRoute in routetab.c (marks IRE_TYPE_INVALID and releases slot). */
RT_EXPORT uint32_t rt_delete_route(uint32_t if_index, uint32_t dest, uint32_t mask,
                         uint32_t nexthop) {
    uint32_t slot = rt_find_route_slot(if_index, dest, mask, nexthop);
    rt_iproute_entry_t *ire;

    if (slot == RT_INVALID_INDEX) {
        return RT_ERROR_NOT_FOUND;
    }

    ire = &g_rt.route_table[slot];
    ire->ire_type = IRE_TYPE_INVALID;
    ire->ire_proto = IRE_PROTO_OTHER;
    ire->ire_metric1 = IRE_METRIC_UNUSED;
    ire->in_use = 0u;

    g_rt.route_count--;
    g_rt.stat_route_deletes++;
    return RT_NO_ERROR;
}

/* Longest-prefix match lookup with metric1 and direct-route tie-breaking. */
RT_EXPORT uint32_t rt_lookup_route(uint32_t dest) {
    uint32_t i;
    uint32_t best_slot = RT_INVALID_INDEX;
    uint32_t best_prefix = 0u;

    g_rt.stat_route_lookups++;

    for (i = 0u; i < RT_MAX_ROUTES; i++) {
        const rt_iproute_entry_t *ire = &g_rt.route_table[i];
        uint32_t prefix;

        if (ire->in_use == 0u || ire->ire_type == IRE_TYPE_INVALID) {
            continue;
        }
        if ((dest & ire->ire_mask) != ire->ire_dest) {
            continue;
        }
        if (rt_if_is_usable(ire->ire_index) == 0u) {
            continue;
        }

        prefix = rt_mask_prefix_len(ire->ire_mask);
        if (prefix == RT_INVALID_INDEX) {
            continue;
        }
        if (best_slot == RT_INVALID_INDEX ||
            rt_is_better_route(i, prefix, best_slot, best_prefix) != 0u) {
            best_slot = i;
            best_prefix = prefix;
        }
    }

    if (best_slot != RT_INVALID_INDEX) {
        g_rt.stat_lookup_hits++;
    } else {
        g_rt.stat_lookup_misses++;
    }
    return best_slot;
}

RT_EXPORT uint32_t rt_lookup_nexthop(uint32_t dest) {
    uint32_t slot = rt_lookup_route(dest);
    if (slot == RT_INVALID_INDEX) {
        return 0u;
    }
    return g_rt.route_table[slot].ire_nexthop;
}

RT_EXPORT uint32_t rt_lookup_if_index(uint32_t dest) {
    uint32_t slot = rt_lookup_route(dest);
    if (slot == RT_INVALID_INDEX) {
        return RT_INVALID_INDEX;
    }
    return g_rt.route_table[slot].ire_index;
}

RT_EXPORT uint32_t rt_get_route_count(void) {
    return g_rt.route_count;
}

RT_EXPORT uint32_t rt_get_route_field(uint32_t slot, uint32_t field_id) {
    const rt_iproute_entry_t *ire;
    if (slot >= RT_MAX_ROUTES ||
        g_rt.route_table[slot].in_use == 0u ||
        g_rt.route_table[slot].ire_type == IRE_TYPE_INVALID) {
        return RT_INVALID_INDEX;
    }

    ire = &g_rt.route_table[slot];
    switch (field_id) {
        case RT_ROUTE_FIELD_DEST:    return ire->ire_dest;
        case RT_ROUTE_FIELD_INDEX:   return ire->ire_index;
        case RT_ROUTE_FIELD_METRIC1: return ire->ire_metric1;
        case RT_ROUTE_FIELD_NEXTHOP: return ire->ire_nexthop;
        case RT_ROUTE_FIELD_TYPE:    return ire->ire_type;
        case RT_ROUTE_FIELD_PROTO:   return ire->ire_proto;
        case RT_ROUTE_FIELD_AGE:     return ire->ire_age;
        case RT_ROUTE_FIELD_MASK:    return ire->ire_mask;
        case RT_ROUTE_FIELD_METRIC2: return ire->ire_metric2;
        case RT_ROUTE_FIELD_METRIC3: return ire->ire_metric3;
        case RT_ROUTE_FIELD_METRIC4: return ire->ire_metric4;
        case RT_ROUTE_FIELD_METRIC5: return ire->ire_metric5;
        case RT_ROUTE_FIELD_CONTEXT: return ire->ire_context;
        default:                     return RT_INVALID_INDEX;
    }
}

/* Enumerate active routes starting at cursor, optionally filtered by
 * proto_filter (0 = any) and if_filter (RT_INVALID_INDEX = any). */
RT_EXPORT uint32_t rt_enum_routes(uint32_t cursor, uint32_t proto_filter,
                        uint32_t if_filter) {
    uint32_t i;
    for (i = cursor; i < RT_MAX_ROUTES; i++) {
        const rt_iproute_entry_t *ire = &g_rt.route_table[i];
        if (ire->in_use == 0u || ire->ire_type == IRE_TYPE_INVALID) {
            continue;
        }
        if (proto_filter != 0u && ire->ire_proto != proto_filter) {
            continue;
        }
        if (if_filter != RT_INVALID_INDEX && ire->ire_index != if_filter) {
            continue;
        }
        return i;
    }
    return RT_INVALID_INDEX;
}

/* Classful network mask lookup matching CLASS_SHIFT switch in rtdefs.h. */
RT_EXPORT uint32_t rt_class_mask(uint32_t addr_net) {
    uint32_t cls = (addr_net & 0xFFu) >> CLASS_SHIFT;
    switch (cls) {
        case CLA0:
        case CLA1:
        case CLA2:
        case CLA3:
            return CLASS_A_MASK;
        case CLB0:
        case CLB1:
            return CLASS_B_MASK;
        case CLC:
            return CLASS_C_MASK;
        case CLI:
        default:
            return 0u;
    }
}

RT_EXPORT uint32_t rt_prefix_length(uint32_t mask_net) {
    return rt_mask_prefix_len(mask_net);
}

RT_EXPORT void rt_age_tick(uint32_t delta) {
    uint32_t i;
    for (i = 0u; i < RT_MAX_ROUTES; i++) {
        if (g_rt.route_table[i].in_use != 0u &&
            g_rt.route_table[i].ire_type != IRE_TYPE_INVALID) {
            g_rt.route_table[i].ire_age += delta;
        }
    }
}

RT_EXPORT uint32_t rt_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case RT_STAT_ROUTE_ADDS:     return g_rt.stat_route_adds;
        case RT_STAT_ROUTE_UPDATES:  return g_rt.stat_route_updates;
        case RT_STAT_ROUTE_DELETES:  return g_rt.stat_route_deletes;
        case RT_STAT_ROUTE_LOOKUPS:  return g_rt.stat_route_lookups;
        case RT_STAT_LOOKUP_HITS:    return g_rt.stat_lookup_hits;
        case RT_STAT_LOOKUP_MISSES:  return g_rt.stat_lookup_misses;
        case RT_STAT_INVALID_PARAMS: return g_rt.stat_invalid_params;
        case RT_STAT_REFRESHES:      return g_rt.stat_refreshes;
        case RT_STAT_NOTIFY_SIGNALS: return g_rt.stat_notify_signals;
        case RT_STAT_ACTIVE_ROUTES:  return g_rt.route_count;
        case RT_STAT_ACTIVE_IFS:     return g_rt.if_count;
        case RT_STAT_ACTIVE_ADDRS:   return g_rt.addr_count;
        case RT_STAT_TABLE_FULL:     return g_rt.stat_table_full;
        default:                     return RT_INVALID_INDEX;
    }
}
