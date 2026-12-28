/*
 * ipprio.c - Windows XP SP1 IP Route Priority Helper (iprtprio.dll)
 * Freestanding C->WASM port of the protocol preference table, default
 * NT 5.1 RRAS protocol priorities, and route selection tie-breaker.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rras/ip/priority/priority.h  - HASH_TABLE_SIZE (17),
 *                                      RoutingProtocolBlock, HashTable,
 *                                      NumProtocols
 *   net/rras/ip/priority/priority.c  - InitHashTable, ComputeRouteMetric,
 *                                      SetPriorityInfo, GetPriorityInfo
 *   net/rras/ip/priority/iprtprio.def- Exported DLL entry points
 *   net/rras/inc/iprtprio.h          - ComputeRouteMetric prototype
 *   net/rras/inc/priopriv.h          - SetPriorityInfo, GetPriorityInfo
 *   net/inc/iprtinfo.h               - IP_PRIORITY_MAX_METRIC (255),
 *                                      IP_PRIORITY_DEFAULT_METRIC (127),
 *                                      PROTOCOL_METRIC, PRIORITY_INFO,
 *                                      SIZEOF_PRIORITY_INFO
 *   public/sdk/inc/routprot.h        - PROTO_IP_* constants, IPRTRMGR_PID
 *   net/rras/netsh/ip/ipmon/info.c   - default NT 5.1 priority table (7 entries)
 *   net/rras/netsh/ip/ipmon/iphandle.c - defaultProtocolMetrics &
 *                                        defaultProtocolMetricsNT4
 *
 * All exported parameters use uint32_t / int32_t to avoid wasm32 signext i8.
 * Zero libc imports: static pools, explicit loops, no memcpy/memset/__multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 iprtinfo.h / priority.h constants                           */
/* ------------------------------------------------------------------ */

#define HASH_TABLE_SIZE              17u
#define IP_PRIORITY_MAX_METRIC       255u
#define IP_PRIORITY_DEFAULT_METRIC   127u

#define IPPRIO_MAX_ENTRIES           32u
#define IPPRIO_NO_INDEX              0xFFFFFFFFu
#define IPPRIO_INVALID_MASK          0xFFFFFFFFu
#define IPPRIO_WORK_BUF_SIZE         1024u

/* Win32 error codes returned by SetPriorityInfo / GetPriorityInfo */
#define IPPRIO_NO_ERROR              0u
#define IPPRIO_ERROR_NOT_ENOUGH_MEM  8u
#define IPPRIO_ERROR_INVALID_PARAM   87u
#define IPPRIO_ERROR_INSUFFICIENT    122u
#define IPPRIO_ERROR_NOT_FOUND       1168u

/* ------------------------------------------------------------------ */
/* NT 5.1 public/sdk/inc/routprot.h protocol identifiers              */
/* ------------------------------------------------------------------ */

#define PROTO_IP_OTHER               1u
#define PROTO_IP_LOCAL               2u
#define PROTO_IP_NETMGMT             3u
#define PROTO_IP_ICMP                4u
#define PROTO_IP_EGP                 5u
#define PROTO_IP_GGP                 6u
#define PROTO_IP_HELLO               7u
#define PROTO_IP_RIP                 8u
#define PROTO_IP_IS_IS               9u
#define PROTO_IP_ES_IS               10u
#define PROTO_IP_CISCO               11u
#define PROTO_IP_BBN                 12u
#define PROTO_IP_OSPF                13u
#define PROTO_IP_BGP                 14u

/* Multicast protocol IDs (routprot.h lines 234-236) */
#define PROTO_IP_MSDP                9u
#define PROTO_IP_IGMP                10u
#define PROTO_IP_BGMP                11u

/* Microsoft / NT RRAS protocol IDs (routprot.h lines 239-255) */
#define PROTO_IP_VRRP                112u
#define PROTO_IP_BOOTP               9999u
#define IPRTRMGR_PID                 10000u
#define PROTO_IP_NT_AUTOSTATIC       10002u
#define PROTO_IP_DNS_PROXY           10003u
#define PROTO_IP_DHCP_ALLOCATOR      10004u
#define PROTO_IP_NAT                 10005u
#define PROTO_IP_NT_STATIC           10006u
#define PROTO_IP_NT_STATIC_NON_DOD   10007u
#define PROTO_IP_DIFFSERV            10008u
#define PROTO_IP_MGM                 10009u
#define PROTO_IP_H323                10011u
#define PROTO_IP_FTP                 10012u
#define PROTO_IP_ALG                 10013u

/* Classification codes returned by ipprio_proto_class() */
#define IPPRIO_CLASS_UNKNOWN         0u
#define IPPRIO_CLASS_LOCAL           1u
#define IPPRIO_CLASS_STATIC          2u
#define IPPRIO_CLASS_AUTOSTATIC      3u
#define IPPRIO_CLASS_DYNAMIC         4u
#define IPPRIO_CLASS_CONTROL         5u
#define IPPRIO_CLASS_NT_INTERNAL     6u

/* Route record layout (20 bytes = 5 x uint32_t LE) */
#define IPPRIO_ROUTE_SIZE            20u

/* ------------------------------------------------------------------ */
/* Static protocol->priority hash table (mirrors priority.c)          */
/* ------------------------------------------------------------------ */

struct ProtoMetricEntry {
    uint32_t proto_id;
    uint32_t priority;
    uint32_t in_use;
    uint32_t next_slot; /* IPPRIO_NO_INDEX = end of bucket chain */
};

static struct ProtoMetricEntry g_entries[IPPRIO_MAX_ENTRIES];
static uint32_t g_hash_head[HASH_TABLE_SIZE];
static uint32_t g_num_protocols = 0u;
static uint32_t g_initialized = 0u;

static uint8_t g_work_buf[IPPRIO_WORK_BUF_SIZE];

/* Default NT 5.1 preference table from net/rras/netsh/ip/ipmon/info.c */
#define IPPRIO_DEFAULT_COUNT 7u

static const uint32_t g_default_proto[IPPRIO_DEFAULT_COUNT] = {
    PROTO_IP_LOCAL,             /* 2     -> 1   */
    PROTO_IP_NT_STATIC,         /* 10006 -> 3   */
    PROTO_IP_NT_STATIC_NON_DOD, /* 10007 -> 5   */
    PROTO_IP_NT_AUTOSTATIC,     /* 10002 -> 7   */
    PROTO_IP_NETMGMT,           /* 3     -> 10  */
    PROTO_IP_OSPF,              /* 13    -> 110 */
    PROTO_IP_RIP                /* 8     -> 120 */
};

static const uint32_t g_default_prio[IPPRIO_DEFAULT_COUNT] = {
    1u,
    3u,
    5u,
    7u,
    10u,
    110u,
    120u
};

/* ------------------------------------------------------------------ */
/* Internal helpers                                                   */
/* ------------------------------------------------------------------ */

static uint32_t hash_bucket(uint32_t proto_id) {
    return proto_id % HASH_TABLE_SIZE;
}

static void init_hash_table(void) {
    uint32_t i;
    for (i = 0u; i < HASH_TABLE_SIZE; i++) {
        g_hash_head[i] = IPPRIO_NO_INDEX;
    }
    for (i = 0u; i < IPPRIO_MAX_ENTRIES; i++) {
        g_entries[i].proto_id = 0u;
        g_entries[i].priority = 0u;
        g_entries[i].in_use = 0u;
        g_entries[i].next_slot = IPPRIO_NO_INDEX;
    }
    g_num_protocols = 0u;
}

static uint32_t find_slot(uint32_t proto_id) {
    uint32_t slot = g_hash_head[hash_bucket(proto_id)];
    while (slot != IPPRIO_NO_INDEX) {
        if (g_entries[slot].in_use && g_entries[slot].proto_id == proto_id) {
            return slot;
        }
        slot = g_entries[slot].next_slot;
    }
    return IPPRIO_NO_INDEX;
}

static uint32_t alloc_slot(void) {
    uint32_t i;
    for (i = 0u; i < IPPRIO_MAX_ENTRIES; i++) {
        if (!g_entries[i].in_use) {
            return i;
        }
    }
    return IPPRIO_NO_INDEX;
}

static uint32_t insert_or_update(uint32_t proto_id, uint32_t priority) {
    uint32_t slot;
    uint32_t bucket;

    if (priority > IP_PRIORITY_MAX_METRIC) {
        return IPPRIO_ERROR_INVALID_PARAM;
    }

    slot = find_slot(proto_id);
    if (slot != IPPRIO_NO_INDEX) {
        g_entries[slot].priority = priority;
        return IPPRIO_NO_ERROR;
    }

    slot = alloc_slot();
    if (slot == IPPRIO_NO_INDEX) {
        return IPPRIO_ERROR_NOT_ENOUGH_MEM;
    }

    bucket = hash_bucket(proto_id);
    g_entries[slot].proto_id = proto_id;
    g_entries[slot].priority = priority;
    g_entries[slot].in_use = 1u;
    g_entries[slot].next_slot = IPPRIO_NO_INDEX;

    if (g_hash_head[bucket] == IPPRIO_NO_INDEX) {
        g_hash_head[bucket] = slot;
    } else {
        /* Append to bucket tail to match InsertTailList in priority.c */
        uint32_t tail = g_hash_head[bucket];
        while (g_entries[tail].next_slot != IPPRIO_NO_INDEX) {
            tail = g_entries[tail].next_slot;
        }
        g_entries[tail].next_slot = slot;
    }

    g_num_protocols++;
    return IPPRIO_NO_ERROR;
}

static void load_defaults_internal(void) {
    uint32_t i;
    init_hash_table();
    for (i = 0u; i < IPPRIO_DEFAULT_COUNT; i++) {
        (void)insert_or_update(g_default_proto[i], g_default_prio[i]);
    }
    g_initialized = 1u;
}

static void ensure_initialized(void) {
    if (!g_initialized) {
        load_defaults_internal();
    }
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ------------------------------------------------------------------ */
/* Core iprtprio.dll exports                                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ipprio_init(void) {
    load_defaults_internal();
    return g_num_protocols;
}

WASM_EXPORT
uint32_t ipprio_reset_defaults(void) {
    load_defaults_internal();
    return g_num_protocols;
}

WASM_EXPORT
void ipprio_clear(void) {
    init_hash_table();
    g_initialized = 1u;
}

WASM_EXPORT
uint32_t ipprio_count(void) {
    ensure_initialized();
    return g_num_protocols;
}

WASM_EXPORT
uint32_t ipprio_capacity(void) {
    return IPPRIO_MAX_ENTRIES;
}

WASM_EXPORT
uint32_t ipprio_hash_table_size(void) {
    return HASH_TABLE_SIZE;
}

WASM_EXPORT
uint32_t ipprio_hash_bucket(uint32_t proto_id) {
    return hash_bucket(proto_id);
}

WASM_EXPORT
uint32_t ipprio_max_metric(void) {
    return IP_PRIORITY_MAX_METRIC;
}

WASM_EXPORT
uint32_t ipprio_default_metric(void) {
    return IP_PRIORITY_DEFAULT_METRIC;
}

WASM_EXPORT
uint32_t ipprio_route_struct_size(void) {
    return IPPRIO_ROUTE_SIZE;
}

WASM_EXPORT
uint32_t ipprio_work_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_work_buf[0];
}

WASM_EXPORT
uint32_t ipprio_work_buf_size(void) {
    return IPPRIO_WORK_BUF_SIZE;
}

/* Matches ComputeRouteMetric(dwProtoId) in priority.c */
WASM_EXPORT
uint32_t ipprio_compute_route_metric(uint32_t proto_id) {
    uint32_t slot;
    ensure_initialized();
    slot = find_slot(proto_id);
    if (slot != IPPRIO_NO_INDEX) {
        return g_entries[slot].priority;
    }
    return IP_PRIORITY_DEFAULT_METRIC;
}

WASM_EXPORT
uint32_t ipprio_get(uint32_t proto_id) {
    return ipprio_compute_route_metric(proto_id);
}

WASM_EXPORT
uint32_t ipprio_has(uint32_t proto_id) {
    ensure_initialized();
    return (find_slot(proto_id) != IPPRIO_NO_INDEX) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ipprio_set(uint32_t proto_id, uint32_t priority) {
    ensure_initialized();
    return insert_or_update(proto_id, priority);
}

WASM_EXPORT
uint32_t ipprio_delete(uint32_t proto_id) {
    uint32_t bucket;
    uint32_t prev;
    uint32_t cur;

    ensure_initialized();
    bucket = hash_bucket(proto_id);
    prev = IPPRIO_NO_INDEX;
    cur = g_hash_head[bucket];

    while (cur != IPPRIO_NO_INDEX) {
        if (g_entries[cur].in_use && g_entries[cur].proto_id == proto_id) {
            if (prev == IPPRIO_NO_INDEX) {
                g_hash_head[bucket] = g_entries[cur].next_slot;
            } else {
                g_entries[prev].next_slot = g_entries[cur].next_slot;
            }
            g_entries[cur].proto_id = 0u;
            g_entries[cur].priority = 0u;
            g_entries[cur].in_use = 0u;
            g_entries[cur].next_slot = IPPRIO_NO_INDEX;
            if (g_num_protocols > 0u) {
                g_num_protocols--;
            }
            return IPPRIO_NO_ERROR;
        }
        prev = cur;
        cur = g_entries[cur].next_slot;
    }

    return IPPRIO_ERROR_NOT_FOUND;
}

/* Enumerate active entries by logical index (0..count-1) */
static uint32_t nth_active_slot(uint32_t index) {
    uint32_t i;
    uint32_t seen = 0u;
    for (i = 0u; i < IPPRIO_MAX_ENTRIES; i++) {
        if (g_entries[i].in_use) {
            if (seen == index) {
                return i;
            }
            seen++;
        }
    }
    return IPPRIO_NO_INDEX;
}

WASM_EXPORT
uint32_t ipprio_get_entry_proto(uint32_t index) {
    uint32_t slot;
    ensure_initialized();
    slot = nth_active_slot(index);
    if (slot == IPPRIO_NO_INDEX) {
        return 0u;
    }
    return g_entries[slot].proto_id;
}

WASM_EXPORT
uint32_t ipprio_get_entry_priority(uint32_t index) {
    uint32_t slot;
    ensure_initialized();
    slot = nth_active_slot(index);
    if (slot == IPPRIO_NO_INDEX) {
        return IP_PRIORITY_DEFAULT_METRIC;
    }
    return g_entries[slot].priority;
}

/*
 * Binary PRIORITY_INFO codec matching iprtinfo.h:
 *   offset 0: dwNumProtocols (uint32_t LE)
 *   offset 4 + i*8: dwProtocolId (uint32_t LE)
 *   offset 8 + i*8: dwMetric (uint32_t LE)
 */
WASM_EXPORT
uint32_t ipprio_set_priority_info_buf(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t num;
    uint32_t i;
    uint32_t rc;

    if (ptr == 0u || len == 0u) {
        /* Matches SetPriorityInfo when pToc->InfoSize == 0: clear table */
        ipprio_clear();
        return IPPRIO_NO_ERROR;
    }
    if (len < 4u) {
        return IPPRIO_ERROR_INVALID_PARAM;
    }

    num = read_u32_le(buf);
    if (num > IPPRIO_MAX_ENTRIES) {
        return IPPRIO_ERROR_NOT_ENOUGH_MEM;
    }
    if (len < 4u + (num * 8u)) {
        return IPPRIO_ERROR_INVALID_PARAM;
    }

    init_hash_table();
    g_initialized = 1u;

    for (i = 0u; i < num; i++) {
        uint32_t proto = read_u32_le(buf + 4u + (i * 8u));
        uint32_t metric = read_u32_le(buf + 8u + (i * 8u));
        rc = insert_or_update(proto, metric);
        if (rc != IPPRIO_NO_ERROR) {
            return rc;
        }
    }

    return IPPRIO_NO_ERROR;
}

/* Writes PRIORITY_INFO into buf; returns bytes written, or 0xFFFFFFFF on small buffer */
WASM_EXPORT
uint32_t ipprio_get_priority_info_buf(uint32_t ptr, uint32_t max_len) {
    uint8_t *buf = (uint8_t *)(uintptr_t)ptr;
    uint32_t required;
    uint32_t i;
    uint32_t out_idx = 0u;

    ensure_initialized();
    required = 4u + (g_num_protocols * 8u);
    if (ptr == 0u || max_len < required) {
        return IPPRIO_NO_INDEX;
    }

    write_u32_le(buf, g_num_protocols);
    for (i = 0u; i < IPPRIO_MAX_ENTRIES; i++) {
        if (g_entries[i].in_use) {
            write_u32_le(buf + 4u + (out_idx * 8u), g_entries[i].proto_id);
            write_u32_le(buf + 8u + (out_idx * 8u), g_entries[i].priority);
            out_idx++;
        }
    }
    return required;
}

/* ------------------------------------------------------------------ */
/* Default NT 5.1 / NT 4 preference lookup & protocol classifiers     */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ipprio_get_default_priority(uint32_t proto_id) {
    uint32_t i;
    for (i = 0u; i < IPPRIO_DEFAULT_COUNT; i++) {
        if (g_default_proto[i] == proto_id) {
            return g_default_prio[i];
        }
    }
    return IP_PRIORITY_DEFAULT_METRIC;
}

/* Matches defaultProtocolMetricsNT4 in net/rras/netsh/ip/ipmon/iphandle.c */
WASM_EXPORT
uint32_t ipprio_get_nt4_default_priority(uint32_t proto_id) {
    switch (proto_id) {
        case PROTO_IP_LOCAL:   return 1u;
        case PROTO_IP_NETMGMT: return 2u;
        case PROTO_IP_OSPF:    return 3u;
        case PROTO_IP_RIP:     return 4u;
        case PROTO_IP_IGMP:    return 5u;
        default:               return IP_PRIORITY_DEFAULT_METRIC;
    }
}

WASM_EXPORT
uint32_t ipprio_is_local_proto(uint32_t proto_id) {
    return (proto_id == PROTO_IP_LOCAL) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ipprio_is_static_proto(uint32_t proto_id) {
    return (proto_id == PROTO_IP_LOCAL ||
            proto_id == PROTO_IP_NETMGMT ||
            proto_id == PROTO_IP_NT_STATIC ||
            proto_id == PROTO_IP_NT_STATIC_NON_DOD ||
            proto_id == PROTO_IP_NT_AUTOSTATIC) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ipprio_is_autostatic_proto(uint32_t proto_id) {
    return (proto_id == PROTO_IP_NT_AUTOSTATIC) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ipprio_is_dynamic_proto(uint32_t proto_id) {
    return (proto_id == PROTO_IP_EGP ||
            proto_id == PROTO_IP_GGP ||
            proto_id == PROTO_IP_HELLO ||
            proto_id == PROTO_IP_RIP ||
            proto_id == PROTO_IP_IS_IS ||
            proto_id == PROTO_IP_ES_IS ||
            proto_id == PROTO_IP_CISCO ||
            proto_id == PROTO_IP_BBN ||
            proto_id == PROTO_IP_OSPF ||
            proto_id == PROTO_IP_BGP ||
            proto_id == PROTO_IP_VRRP ||
            proto_id == PROTO_IP_BOOTP) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ipprio_is_multicast_proto(uint32_t proto_id) {
    return (proto_id == PROTO_IP_MSDP ||
            proto_id == PROTO_IP_IGMP ||
            proto_id == PROTO_IP_BGMP ||
            proto_id == PROTO_IP_MGM) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ipprio_is_nt_internal_proto(uint32_t proto_id) {
    return (proto_id >= PROTO_IP_BOOTP && proto_id <= PROTO_IP_ALG) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ipprio_is_known_proto(uint32_t proto_id) {
    if (proto_id >= PROTO_IP_OTHER && proto_id <= PROTO_IP_BGP) {
        return 1u;
    }
    if (proto_id == PROTO_IP_VRRP) {
        return 1u;
    }
    if (proto_id >= PROTO_IP_BOOTP && proto_id <= PROTO_IP_ALG &&
        proto_id != 10001u && proto_id != 10010u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT
uint32_t ipprio_proto_class(uint32_t proto_id) {
    if (proto_id == PROTO_IP_LOCAL) {
        return IPPRIO_CLASS_LOCAL;
    }
    if (proto_id == PROTO_IP_NT_AUTOSTATIC) {
        return IPPRIO_CLASS_AUTOSTATIC;
    }
    if (proto_id == PROTO_IP_NETMGMT ||
        proto_id == PROTO_IP_NT_STATIC ||
        proto_id == PROTO_IP_NT_STATIC_NON_DOD) {
        return IPPRIO_CLASS_STATIC;
    }
    if (ipprio_is_dynamic_proto(proto_id)) {
        return IPPRIO_CLASS_DYNAMIC;
    }
    if (proto_id == PROTO_IP_OTHER || proto_id == PROTO_IP_ICMP) {
        return IPPRIO_CLASS_CONTROL;
    }
    if (ipprio_is_nt_internal_proto(proto_id)) {
        return IPPRIO_CLASS_NT_INTERNAL;
    }
    return IPPRIO_CLASS_UNKNOWN;
}

/* ------------------------------------------------------------------ */
/* IPv4 prefix helpers & route selection comparator / ranker          */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ipprio_prefix_len_to_mask(uint32_t prefix_len) {
    if (prefix_len == 0u) {
        return 0u;
    }
    if (prefix_len >= 32u) {
        return 0xFFFFFFFFu;
    }
    return 0xFFFFFFFFu << (32u - prefix_len);
}

WASM_EXPORT
uint32_t ipprio_mask_to_prefix_len(uint32_t mask) {
    uint32_t len = 0u;
    uint32_t bit = 0x80000000u;

    while (bit != 0u && (mask & bit) != 0u) {
        len++;
        bit >>= 1;
    }
    /* Non-contiguous mask check: remaining bits must all be zero */
    while (bit != 0u) {
        if ((mask & bit) != 0u) {
            return IPPRIO_INVALID_MASK;
        }
        bit >>= 1;
    }
    return len;
}

WASM_EXPORT
uint32_t ipprio_route_matches(uint32_t packet_dest, uint32_t route_dest, uint32_t prefix_len) {
    uint32_t mask;
    if (prefix_len > 32u) {
        return 0u;
    }
    mask = ipprio_prefix_len_to_mask(prefix_len);
    return ((packet_dest & mask) == (route_dest & mask)) ? 1u : 0u;
}

/*
 * Explicit-preference route comparator.
 * Returns -1 if route A is preferred over B, +1 if B is preferred over A, 0 if equal.
 * Tie-break order: longest prefix > lowest protocol preference > lowest metric > lowest next-hop.
 */
WASM_EXPORT
int32_t ipprio_compare_routes_with_pref(
    uint32_t prefix_a, uint32_t pref_a, uint32_t metric_a, uint32_t nexthop_a,
    uint32_t prefix_b, uint32_t pref_b, uint32_t metric_b, uint32_t nexthop_b
) {
    if (prefix_a != prefix_b) {
        return (prefix_a > prefix_b) ? -1 : 1;
    }
    if (pref_a != pref_b) {
        return (pref_a < pref_b) ? -1 : 1;
    }
    if (metric_a != metric_b) {
        return (metric_a < metric_b) ? -1 : 1;
    }
    if (nexthop_a != nexthop_b) {
        return (nexthop_a < nexthop_b) ? -1 : 1;
    }
    return 0;
}

/*
 * Route comparator using the active iprtprio preference table.
 * Returns -1 if route A wins, +1 if route B wins, 0 if equal.
 */
WASM_EXPORT
int32_t ipprio_compare_routes(
    uint32_t prefix_a, uint32_t proto_a, uint32_t metric_a, uint32_t nexthop_a,
    uint32_t prefix_b, uint32_t proto_b, uint32_t metric_b, uint32_t nexthop_b
) {
    uint32_t pref_a = ipprio_compute_route_metric(proto_a);
    uint32_t pref_b = ipprio_compute_route_metric(proto_b);
    return ipprio_compare_routes_with_pref(
        prefix_a, pref_a, metric_a, nexthop_a,
        prefix_b, pref_b, metric_b, nexthop_b
    );
}

static int32_t compare_route_records(const uint8_t *a, const uint8_t *b) {
    uint32_t prefix_a  = read_u32_le(a + 4u);
    uint32_t proto_a   = read_u32_le(a + 8u);
    uint32_t metric_a  = read_u32_le(a + 12u);
    uint32_t nexthop_a = read_u32_le(a + 16u);

    uint32_t prefix_b  = read_u32_le(b + 4u);
    uint32_t proto_b   = read_u32_le(b + 8u);
    uint32_t metric_b  = read_u32_le(b + 12u);
    uint32_t nexthop_b = read_u32_le(b + 16u);

    return ipprio_compare_routes(
        prefix_a, proto_a, metric_a, nexthop_a,
        prefix_b, proto_b, metric_b, nexthop_b
    );
}

/*
 * Selects the best route index among `count` 20-byte route entries at `routes_ptr`.
 * Returns index (0..count-1), or 0xFFFFFFFF if empty/invalid.
 */
WASM_EXPORT
uint32_t ipprio_select_best_route(uint32_t routes_ptr, uint32_t count) {
    const uint8_t *base = (const uint8_t *)(uintptr_t)routes_ptr;
    uint32_t best = 0u;
    uint32_t i;

    if (routes_ptr == 0u || count == 0u) {
        return IPPRIO_NO_INDEX;
    }

    ensure_initialized();
    for (i = 1u; i < count; i++) {
        const uint8_t *cand = base + (i * IPPRIO_ROUTE_SIZE);
        const uint8_t *cur = base + (best * IPPRIO_ROUTE_SIZE);
        if (compare_route_records(cand, cur) < 0) {
            best = i;
        }
    }
    return best;
}

/*
 * Selects the best matching route index for `packet_dest` among `count`
 * 20-byte route entries at `routes_ptr`. Returns 0xFFFFFFFF if no match.
 */
WASM_EXPORT
uint32_t ipprio_select_best_route_for_dest(uint32_t packet_dest, uint32_t routes_ptr, uint32_t count) {
    const uint8_t *base = (const uint8_t *)(uintptr_t)routes_ptr;
    uint32_t best = IPPRIO_NO_INDEX;
    uint32_t i;

    if (routes_ptr == 0u || count == 0u) {
        return IPPRIO_NO_INDEX;
    }

    ensure_initialized();
    for (i = 0u; i < count; i++) {
        const uint8_t *cand = base + (i * IPPRIO_ROUTE_SIZE);
        uint32_t dest = read_u32_le(cand + 0u);
        uint32_t prefix_len = read_u32_le(cand + 4u);
        if (!ipprio_route_matches(packet_dest, dest, prefix_len)) {
            continue;
        }
        if (best == IPPRIO_NO_INDEX) {
            best = i;
        } else {
            const uint8_t *cur = base + (best * IPPRIO_ROUTE_SIZE);
            if (compare_route_records(cand, cur) < 0) {
                best = i;
            }
        }
    }
    return best;
}

/*
 * Ranks `count` 20-byte route entries from best to worst using insertion sort.
 * Writes sorted indices (uint32_t LE) into `out_indices_ptr`.
 * Returns `count` on success, or 0 on invalid pointer/count.
 */
WASM_EXPORT
uint32_t ipprio_rank_routes(uint32_t routes_ptr, uint32_t count, uint32_t out_indices_ptr) {
    const uint8_t *base = (const uint8_t *)(uintptr_t)routes_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_indices_ptr;
    uint32_t i;

    if (routes_ptr == 0u || out_indices_ptr == 0u || count == 0u) {
        return 0u;
    }

    ensure_initialized();

    for (i = 0u; i < count; i++) {
        write_u32_le(out + (i * 4u), i);
    }

    for (i = 1u; i < count; i++) {
        uint32_t key_idx = read_u32_le(out + (i * 4u));
        const uint8_t *key_rec = base + (key_idx * IPPRIO_ROUTE_SIZE);
        uint32_t j = i;
        while (j > 0u) {
            uint32_t prev_idx = read_u32_le(out + ((j - 1u) * 4u));
            const uint8_t *prev_rec = base + (prev_idx * IPPRIO_ROUTE_SIZE);
            if (compare_route_records(key_rec, prev_rec) < 0) {
                write_u32_le(out + (j * 4u), prev_idx);
                j--;
            } else {
                break;
            }
        }
        write_u32_le(out + (j * 4u), key_idx);
    }

    return count;
}
