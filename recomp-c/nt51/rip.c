/*
 * nt51-rip.c - Windows XP SP1 IP RIPv1/v2 Service (net/tcpip/services/rip)
 * Freestanding C->WASM port of RFC 1058 / RFC 2453 packet codec, packet
 * walker, simple password authentication entry, in-memory route table with
 * Bellman-Ford updates and aging, longest-prefix match, and split-horizon /
 * poisoned-reverse export filter.
 *
 * Source references (NT 5.1 XPSP1, net/tcpip/services/rip/):
 *   rip.h    - RIP_REQUEST (1), RIP_RESPONSE (2), RIP_PORT (520),
 *              METRIC_INFINITE (16), RIP_MULTIADDR (224.0.0.9),
 *              RIP_MESSAGE_SIZE (512), RIP_MAX_AUTHKEY_SIZE (16),
 *              RIP_AUTHTYPE_NONE (1), RIP_AUTHTYPE_SIMPLE_PASSWORD (2),
 *              RIP_AUTHTYPE_MD5 (3), ADDRFAMILY_AUTHENT (0xFFFF),
 *              RIP_HEADER, RIP_ENTRY, RIP_AUTHENT_ENTRY,
 *              NEW_ENTRY, TIMEOUT_TIMER, GARBAGE_TIMER, ROUTE_CHANGE,
 *              ROUTE_UPDATE, ROUTE_ZOMBIE, ROUTE_HOST,
 *              DEF_ROUTETIMEOUT (180000 ms), DEF_GARBAGETIMEOUT (120000 ms),
 *              DEF_SPLITHORIZON (1), DEF_POISONREVERSE (1)
 *   map.h    - IRE_PROTO_LOCAL (2), IRE_PROTO_NETMGMT (3), IRE_PROTO_RIP (8)
 *   rip.c    - ProcessRIPRequest, ProcessRIPResponse, ProcessRIPEntry
 *   tables.c - TransmitRouteTableContents (split-horizon / poisoned reverse)
 *
 * ABI notes:
 *   All exported scalar parameters use uint32_t to avoid wasm32 signext i8.
 *   No libc imports: no memcpy/memset, no 64-bit multiplies, large buffers
 *   are static to respect the 64 KiB wasm32 stack limit.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 net/tcpip/services/rip constants                            */
/* ------------------------------------------------------------------ */

/* rip.h */
#define RIP_REQUEST                     1u
#define RIP_RESPONSE                    2u
#define RIP_VERSION_1                   1u
#define RIP_VERSION_2                   2u
#define RIP_PORT                        520u
#define METRIC_INFINITE                 16u
#define RIP_MULTIADDR_HOST              0xE0000009u /* 224.0.0.9 */

#define RIP_HEADER_SIZE                 4u
#define RIP_RTE_SIZE                    20u
#define RIP_MAX_RTES                    25u
#define RIP_MAX_PACKET_SIZE             (RIP_HEADER_SIZE + RIP_MAX_RTES * RIP_RTE_SIZE) /* 504 */
#define RIP_MESSAGE_SIZE                512u

#define AF_UNSPEC                       0u
#define AF_INET                         2u
#define ADDRFAMILY_AUTHENT              0xFFFFu

#define RIP_MAX_AUTHKEY_SIZE            16u
#define RIP_AUTHTYPE_NONE               1u
#define RIP_AUTHTYPE_SIMPLE_PASSWORD    2u
#define RIP_AUTHTYPE_MD5                3u

/* Route flags (rip.h) */
#define NEW_ENTRY                       0x0001u
#define TIMEOUT_TIMER                   0x0002u
#define GARBAGE_TIMER                   0x0004u
#define ROUTE_CHANGE                    0x0008u
#define ROUTE_UPDATE                    0x0010u
#define ROUTE_ZOMBIE                    0x0020u
#define ROUTE_HOST                      0x0040u

/* Default timers in ms (rip.h) */
#define DEF_ROUTETIMEOUT                180000u
#define DEF_GARBAGETIMEOUT              120000u
#define DEF_SPLITHORIZON                1u
#define DEF_POISONREVERSE               1u

/* Protocol types (map.h) */
#define IRE_PROTO_LOCAL                 2u
#define IRE_PROTO_NETMGMT               3u
#define IRE_PROTO_RIP                   8u

/* In-memory route table size */
#define RIP_RT_MAX_ROUTES               64u
#define RIP_RT_NONE                     0xFFFFFFFFu

/* Return / error codes */
#define RIP_OK                          1
#define RIP_ERR_NULL                    (-1)
#define RIP_ERR_LEN                     (-2)
#define RIP_ERR_CMD                     (-3)
#define RIP_ERR_VERSION                 (-4)
#define RIP_ERR_RESERVED                (-5)
#define RIP_ERR_FAMILY                  (-6)
#define RIP_ERR_METRIC                  (-7)
#define RIP_ERR_ADDR                    (-8)
#define RIP_ERR_AUTH_TYPE               (-9)
#define RIP_ERR_TABLE_FULL              (-10)
#define RIP_ERR_INDEX                   (-11)

/* Route update action codes */
#define RIP_RT_UNCHANGED                0
#define RIP_RT_ADDED                    1
#define RIP_RT_UPDATED                  2
#define RIP_RT_POISONED                 3

/* ------------------------------------------------------------------ */
/* Static state (avoid large wasm32 stack frames)                     */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t dest;        /* host byte order */
    uint32_t mask;        /* host byte order */
    uint32_t nexthop;     /* host byte order */
    uint32_t metric;      /* 1..16 */
    uint32_t if_index;    /* learned interface index */
    uint32_t protocol;    /* IRE_PROTO_* */
    uint32_t flags;       /* NEW_ENTRY, TIMEOUT_TIMER, GARBAGE_TIMER, ... */
    uint32_t last_ms;     /* timestamp of last refresh or garbage start */
    uint8_t  valid;
    uint8_t  pad[3];
} rip_route_t;

static rip_route_t g_routes[RIP_RT_MAX_ROUTES];
static uint8_t     g_work_buf[RIP_MESSAGE_SIZE];

/* ------------------------------------------------------------------ */
/* Freestanding byte and endian helpers (no libc imports)             */
/* ------------------------------------------------------------------ */

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* Host-order IPv4 validation matching rip.c ProcessRIPEntry */
static int is_invalid_route_ip(uint32_t ip) {
    uint32_t first_octet = (ip >> 24) & 0xFFu;
    /* Reject loopback (127.0.0.0/8) */
    if (first_octet == 127u) {
        return 1;
    }
    /* Reject Class D (224.0.0.0/4) and Class E (240.0.0.0/4) */
    if ((first_octet & 0xE0u) == 0xE0u && first_octet >= 224u) {
        return 1;
    }
    return 0;
}

static uint32_t mask_prefix_len(uint32_t mask) {
    uint32_t bits = 0u;
    uint32_t bit = 0x80000000u;
    while (bit != 0u && (mask & bit) != 0u) {
        bits++;
        bit >>= 1;
    }
    return bits;
}

/* ------------------------------------------------------------------ */
/* Buffer and constant exports                                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint8_t *rip_work_buf(void) {
    return g_work_buf;
}

WASM_EXPORT uint32_t rip_work_buf_size(void) {
    return RIP_MESSAGE_SIZE;
}

WASM_EXPORT uint32_t rip_header_size(void) {
    return RIP_HEADER_SIZE;
}

WASM_EXPORT uint32_t rip_rte_size(void) {
    return RIP_RTE_SIZE;
}

WASM_EXPORT uint32_t rip_max_rtes(void) {
    return RIP_MAX_RTES;
}

WASM_EXPORT uint32_t rip_max_packet_size(void) {
    return RIP_MAX_PACKET_SIZE;
}

WASM_EXPORT uint32_t rip_max_routes(void) {
    return RIP_RT_MAX_ROUTES;
}

WASM_EXPORT uint32_t rip_metric_infinite(void) {
    return METRIC_INFINITE;
}

WASM_EXPORT uint32_t rip_port(void) {
    return RIP_PORT;
}

WASM_EXPORT uint32_t rip_multiaddr(void) {
    return RIP_MULTIADDR_HOST;
}

/* ------------------------------------------------------------------ */
/* 4-byte RIP Header encode / decode / validate (rip.h: RIP_HEADER)   */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t rip_header_encode(uint8_t *buf, uint32_t cmd, uint32_t version) {
    if (!buf) {
        return RIP_ERR_NULL;
    }
    if (cmd != RIP_REQUEST && cmd != RIP_RESPONSE) {
        return RIP_ERR_CMD;
    }
    if (version != RIP_VERSION_1 && version != RIP_VERSION_2) {
        return RIP_ERR_VERSION;
    }
    buf[0] = (uint8_t)cmd;
    buf[1] = (uint8_t)version;
    buf[2] = 0u;
    buf[3] = 0u;
    return (int32_t)RIP_HEADER_SIZE;
}

WASM_EXPORT int32_t rip_header_validate(const uint8_t *buf, uint32_t len) {
    uint32_t cmd;
    uint32_t version;
    uint32_t reserved;
    if (!buf) {
        return RIP_ERR_NULL;
    }
    if (len < RIP_HEADER_SIZE) {
        return RIP_ERR_LEN;
    }
    cmd = (uint32_t)buf[0];
    version = (uint32_t)buf[1];
    reserved = read_be16(buf + 2);
    if (cmd != RIP_REQUEST && cmd != RIP_RESPONSE) {
        return RIP_ERR_CMD;
    }
    if (version != RIP_VERSION_1 && version != RIP_VERSION_2) {
        return RIP_ERR_VERSION;
    }
    if (reserved != 0u) {
        return RIP_ERR_RESERVED;
    }
    return RIP_OK;
}

WASM_EXPORT uint32_t rip_header_get_cmd(const uint8_t *buf) {
    if (!buf) {
        return 0u;
    }
    return (uint32_t)buf[0];
}

WASM_EXPORT uint32_t rip_header_get_version(const uint8_t *buf) {
    if (!buf) {
        return 0u;
    }
    return (uint32_t)buf[1];
}

WASM_EXPORT uint32_t rip_header_get_reserved(const uint8_t *buf) {
    if (!buf) {
        return 0u;
    }
    return read_be16(buf + 2);
}

/* ------------------------------------------------------------------ */
/* 20-byte RIP RTE encode / decode / validate (rip.h: RIP_ENTRY)      */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t rip_rte_encode(
    uint8_t *buf,
    uint32_t addr_family,
    uint32_t route_tag,
    uint32_t ip,
    uint32_t subnet_mask,
    uint32_t next_hop,
    uint32_t metric
) {
    if (!buf) {
        return RIP_ERR_NULL;
    }
    if (addr_family != AF_INET && addr_family != AF_UNSPEC) {
        return RIP_ERR_FAMILY;
    }
    if (metric < 1u || metric > METRIC_INFINITE) {
        return RIP_ERR_METRIC;
    }
    write_be16(buf + 0, addr_family);
    write_be16(buf + 2, route_tag);
    write_be32(buf + 4, ip);
    write_be32(buf + 8, subnet_mask);
    write_be32(buf + 12, next_hop);
    write_be32(buf + 16, metric);
    return (int32_t)RIP_RTE_SIZE;
}

WASM_EXPORT int32_t rip_rte_validate(const uint8_t *buf, uint32_t version) {
    uint32_t family;
    uint32_t tag;
    uint32_t ip;
    uint32_t mask;
    uint32_t nexthop;
    uint32_t metric;
    if (!buf) {
        return RIP_ERR_NULL;
    }
    if (version != RIP_VERSION_1 && version != RIP_VERSION_2) {
        return RIP_ERR_VERSION;
    }
    family = read_be16(buf + 0);
    tag = read_be16(buf + 2);
    ip = read_be32(buf + 4);
    mask = read_be32(buf + 8);
    nexthop = read_be32(buf + 12);
    metric = read_be32(buf + 16);

    if (family != AF_INET) {
        return RIP_ERR_FAMILY;
    }
    if (version == RIP_VERSION_1 && (tag != 0u || mask != 0u || nexthop != 0u)) {
        /* rip.c ProcessRIPResponse: RIPv1 requires reserved fields to be 0 */
        return RIP_ERR_RESERVED;
    }
    if (metric < 1u || metric > METRIC_INFINITE) {
        return RIP_ERR_METRIC;
    }
    if (is_invalid_route_ip(ip)) {
        return RIP_ERR_ADDR;
    }
    return RIP_OK;
}

WASM_EXPORT uint32_t rip_rte_get_family(const uint8_t *buf) {
    return buf ? read_be16(buf + 0) : 0u;
}

WASM_EXPORT uint32_t rip_rte_get_tag(const uint8_t *buf) {
    return buf ? read_be16(buf + 2) : 0u;
}

WASM_EXPORT uint32_t rip_rte_get_ip(const uint8_t *buf) {
    return buf ? read_be32(buf + 4) : 0u;
}

WASM_EXPORT uint32_t rip_rte_get_mask(const uint8_t *buf) {
    return buf ? read_be32(buf + 8) : 0u;
}

WASM_EXPORT uint32_t rip_rte_get_nexthop(const uint8_t *buf) {
    return buf ? read_be32(buf + 12) : 0u;
}

WASM_EXPORT uint32_t rip_rte_get_metric(const uint8_t *buf) {
    return buf ? read_be32(buf + 16) : 0u;
}

/* rip.c ProcessRIPRequest: whole routing table request check */
WASM_EXPORT uint32_t rip_is_full_table_request(const uint8_t *buf, uint32_t len) {
    const uint8_t *rte;
    if (!buf || len != RIP_HEADER_SIZE + RIP_RTE_SIZE) {
        return 0u;
    }
    if (rip_header_validate(buf, len) != RIP_OK) {
        return 0u;
    }
    if ((uint32_t)buf[0] != RIP_REQUEST) {
        return 0u;
    }
    rte = buf + RIP_HEADER_SIZE;
    if (read_be16(rte + 0) == AF_UNSPEC &&
        read_be32(rte + 16) == METRIC_INFINITE) {
        return 1u;
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* RIPv2 simple password authentication (rip.h: RIP_AUTHENT_ENTRY)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t rip_auth_encode(
    uint8_t *buf,
    uint32_t auth_type,
    const uint8_t *key,
    uint32_t key_len
) {
    uint32_t copy_len;
    if (!buf) {
        return RIP_ERR_NULL;
    }
    if (auth_type != RIP_AUTHTYPE_SIMPLE_PASSWORD) {
        return RIP_ERR_AUTH_TYPE;
    }
    if (key_len > RIP_MAX_AUTHKEY_SIZE) {
        return RIP_ERR_LEN;
    }
    byte_zero(buf, RIP_RTE_SIZE);
    write_be16(buf + 0, ADDRFAMILY_AUTHENT);
    write_be16(buf + 2, auth_type);
    if (key && key_len > 0u) {
        copy_len = key_len;
        byte_copy(buf + 4, key, copy_len);
    }
    return (int32_t)RIP_RTE_SIZE;
}

WASM_EXPORT int32_t rip_auth_validate(const uint8_t *buf) {
    uint32_t family;
    uint32_t auth_type;
    if (!buf) {
        return RIP_ERR_NULL;
    }
    family = read_be16(buf + 0);
    if (family != ADDRFAMILY_AUTHENT) {
        return RIP_ERR_FAMILY;
    }
    auth_type = read_be16(buf + 2);
    if (auth_type != RIP_AUTHTYPE_SIMPLE_PASSWORD) {
        return RIP_ERR_AUTH_TYPE;
    }
    return (int32_t)auth_type;
}

WASM_EXPORT int32_t rip_auth_decode_key(const uint8_t *buf, uint8_t *out_key, uint32_t out_max) {
    int32_t rc;
    uint32_t n;
    if (!buf || !out_key) {
        return RIP_ERR_NULL;
    }
    rc = rip_auth_validate(buf);
    if (rc < 0) {
        return rc;
    }
    n = (out_max < RIP_MAX_AUTHKEY_SIZE) ? out_max : RIP_MAX_AUTHKEY_SIZE;
    byte_copy(out_key, buf + 4, n);
    return (int32_t)n;
}

WASM_EXPORT int32_t rip_auth_verify_simple(
    const uint8_t *buf,
    const uint8_t *expected,
    uint32_t expected_len
) {
    uint32_t i;
    uint8_t want;
    uint8_t diff = 0u;
    int32_t rc;
    if (!buf || (!expected && expected_len > 0u)) {
        return RIP_ERR_NULL;
    }
    if (expected_len > RIP_MAX_AUTHKEY_SIZE) {
        return RIP_ERR_LEN;
    }
    rc = rip_auth_validate(buf);
    if (rc < 0) {
        return rc;
    }
    for (i = 0; i < RIP_MAX_AUTHKEY_SIZE; i++) {
        want = (i < expected_len) ? expected[i] : 0u;
        diff |= (uint8_t)(buf[4u + i] ^ want);
    }
    return (diff == 0u) ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/* Packet walker (4 + N*20 length, max 25 RTEs per 504B packet)       */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t rip_packet_rte_count(const uint8_t *buf, uint32_t len) {
    uint32_t body_len;
    uint32_t count;
    int32_t rc;
    rc = rip_header_validate(buf, len);
    if (rc < 0) {
        return rc;
    }
    body_len = len - RIP_HEADER_SIZE;
    if ((body_len % RIP_RTE_SIZE) != 0u) {
        return RIP_ERR_LEN;
    }
    count = body_len / RIP_RTE_SIZE;
    if (count > RIP_MAX_RTES) {
        return RIP_ERR_LEN;
    }
    return (int32_t)count;
}

WASM_EXPORT uint32_t rip_packet_has_auth(const uint8_t *buf, uint32_t len) {
    int32_t count = rip_packet_rte_count(buf, len);
    if (count < 1) {
        return 0u;
    }
    if ((uint32_t)buf[1] != RIP_VERSION_2) {
        return 0u;
    }
    return (read_be16(buf + RIP_HEADER_SIZE) == ADDRFAMILY_AUTHENT) ? 1u : 0u;
}

WASM_EXPORT int32_t rip_packet_validate(const uint8_t *buf, uint32_t len) {
    int32_t total;
    int32_t i = 0;
    int32_t route_entries = 0;
    uint32_t version;
    uint32_t cmd;
    const uint8_t *rte;
    int32_t rc;

    total = rip_packet_rte_count(buf, len);
    if (total < 0) {
        return total;
    }
    cmd = (uint32_t)buf[0];
    version = (uint32_t)buf[1];

    /* Special case: whole routing table request (RFC 1058/2453) */
    if (cmd == RIP_REQUEST && total == 1) {
        rte = buf + RIP_HEADER_SIZE;
        if (read_be16(rte + 0) == AF_UNSPEC &&
            read_be32(rte + 16) == METRIC_INFINITE) {
            return 1;
        }
    }

    /* RIPv2 optional leading authentication entry */
    if (version == RIP_VERSION_2 && total >= 1) {
        rte = buf + RIP_HEADER_SIZE;
        if (read_be16(rte + 0) == ADDRFAMILY_AUTHENT) {
            rc = rip_auth_validate(rte);
            if (rc < 0) {
                return rc;
            }
            i = 1;
        }
    }

    for (; i < total; i++) {
        rte = buf + RIP_HEADER_SIZE + (uint32_t)i * RIP_RTE_SIZE;
        rc = rip_rte_validate(rte, version);
        if (rc < 0) {
            return rc;
        }
        route_entries++;
    }
    return route_entries;
}

WASM_EXPORT const uint8_t *rip_packet_rte_ptr(const uint8_t *buf, uint32_t len, uint32_t index) {
    int32_t total = rip_packet_rte_count(buf, len);
    if (total < 0 || index >= (uint32_t)total) {
        return (const uint8_t *)0;
    }
    return buf + RIP_HEADER_SIZE + index * RIP_RTE_SIZE;
}

/* ------------------------------------------------------------------ */
/* In-memory RIP route table (up to 64 routes)                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT void rip_rt_reset(void) {
    uint32_t i;
    for (i = 0; i < RIP_RT_MAX_ROUTES; i++) {
        g_routes[i].dest = 0u;
        g_routes[i].mask = 0u;
        g_routes[i].nexthop = 0u;
        g_routes[i].metric = 0u;
        g_routes[i].if_index = 0u;
        g_routes[i].protocol = 0u;
        g_routes[i].flags = 0u;
        g_routes[i].last_ms = 0u;
        g_routes[i].valid = 0u;
    }
}

WASM_EXPORT uint32_t rip_rt_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0; i < RIP_RT_MAX_ROUTES; i++) {
        if (g_routes[i].valid) {
            count++;
        }
    }
    return count;
}

static uint32_t find_route_exact(uint32_t dest, uint32_t mask) {
    uint32_t i;
    for (i = 0; i < RIP_RT_MAX_ROUTES; i++) {
        if (g_routes[i].valid && g_routes[i].dest == dest && g_routes[i].mask == mask) {
            return i;
        }
    }
    return RIP_RT_NONE;
}

static uint32_t find_free_slot(void) {
    uint32_t i;
    for (i = 0; i < RIP_RT_MAX_ROUTES; i++) {
        if (!g_routes[i].valid) {
            return i;
        }
    }
    return RIP_RT_NONE;
}

/*
 * Bellman-Ford route update matching rip.c ProcessRIPEntry semantics:
 *   - New metric is min(metric + 1, METRIC_INFINITE) for RIP-learned routes,
 *     or exact metric for local/static (IRE_PROTO_LOCAL / IRE_PROTO_NETMGMT).
 *   - Existing route is updated if:
 *       * learned from same nexthop (refresh timer; metric may increase to 16)
 *       * strictly better metric (new_metric < existing.metric)
 *       * existing route is already poisoned (GARBAGE_TIMER) and new_metric < 16
 */
WASM_EXPORT int32_t rip_rt_add_or_update(
    uint32_t dest,
    uint32_t mask,
    uint32_t nexthop,
    uint32_t metric,
    uint32_t if_index,
    uint32_t protocol,
    uint32_t now_ms
) {
    uint32_t effective_dest;
    uint32_t new_metric;
    uint32_t idx;
    uint32_t slot;
    rip_route_t *r;

    if (metric < 1u || metric > METRIC_INFINITE) {
        return RIP_ERR_METRIC;
    }
    if (is_invalid_route_ip(dest)) {
        return RIP_ERR_ADDR;
    }
    effective_dest = dest & mask;
    if (protocol == IRE_PROTO_RIP) {
        new_metric = (metric >= METRIC_INFINITE) ? METRIC_INFINITE : (metric + 1u);
    } else {
        new_metric = metric;
    }

    idx = find_route_exact(effective_dest, mask);
    if (idx != RIP_RT_NONE) {
        r = &g_routes[idx];
        if (nexthop == r->nexthop && if_index == r->if_index) {
            if (new_metric == METRIC_INFINITE) {
                if (r->metric != METRIC_INFINITE) {
                    r->metric = METRIC_INFINITE;
                    r->flags = (r->flags & ~TIMEOUT_TIMER) | GARBAGE_TIMER | ROUTE_CHANGE;
                    r->last_ms = now_ms;
                    return RIP_RT_POISONED;
                }
                return RIP_RT_UNCHANGED;
            }
            if (r->metric != new_metric) {
                r->metric = new_metric;
                r->flags = (r->flags & ~GARBAGE_TIMER) | TIMEOUT_TIMER | ROUTE_CHANGE | ROUTE_UPDATE;
                r->last_ms = now_ms;
                return RIP_RT_UPDATED;
            }
            /* Same metric from same nexthop: refresh timeout timer */
            r->flags = (r->flags & ~GARBAGE_TIMER) | TIMEOUT_TIMER | ROUTE_UPDATE;
            r->last_ms = now_ms;
            return RIP_RT_UNCHANGED;
        }
        if (new_metric < r->metric) {
            r->nexthop = nexthop;
            r->if_index = if_index;
            r->metric = new_metric;
            r->protocol = protocol;
            r->flags = (r->flags & ~GARBAGE_TIMER) | TIMEOUT_TIMER | ROUTE_CHANGE | ROUTE_UPDATE;
            r->last_ms = now_ms;
            return RIP_RT_UPDATED;
        }
        return RIP_RT_UNCHANGED;
    }

    /* Do not insert brand-new unreachable (infinite) routes */
    if (new_metric >= METRIC_INFINITE) {
        return RIP_RT_UNCHANGED;
    }
    slot = find_free_slot();
    if (slot == RIP_RT_NONE) {
        return RIP_ERR_TABLE_FULL;
    }
    r = &g_routes[slot];
    r->dest = effective_dest;
    r->mask = mask;
    r->nexthop = nexthop;
    r->metric = new_metric;
    r->if_index = if_index;
    r->protocol = protocol;
    r->flags = NEW_ENTRY | TIMEOUT_TIMER | ROUTE_CHANGE;
    if (mask == 0xFFFFFFFFu) {
        r->flags |= ROUTE_HOST;
    }
    r->last_ms = now_ms;
    r->valid = 1u;
    return RIP_RT_ADDED;
}

/* Longest-prefix match returning route index or RIP_RT_NONE (0xFFFFFFFF) */
WASM_EXPORT uint32_t rip_rt_lookup(uint32_t dest) {
    uint32_t i;
    uint32_t best_idx = RIP_RT_NONE;
    uint32_t best_plen = 0u;
    uint32_t best_metric = METRIC_INFINITE;
    uint32_t plen;

    for (i = 0; i < RIP_RT_MAX_ROUTES; i++) {
        if (!g_routes[i].valid) {
            continue;
        }
        if (g_routes[i].metric >= METRIC_INFINITE) {
            continue;
        }
        if ((dest & g_routes[i].mask) != g_routes[i].dest) {
            continue;
        }
        plen = mask_prefix_len(g_routes[i].mask);
        if (best_idx == RIP_RT_NONE || plen > best_plen ||
            (plen == best_plen && g_routes[i].metric < best_metric)) {
            best_idx = i;
            best_plen = plen;
            best_metric = g_routes[i].metric;
        }
    }
    return best_idx;
}

WASM_EXPORT uint32_t rip_rt_get_dest(uint32_t idx) {
    return (idx < RIP_RT_MAX_ROUTES && g_routes[idx].valid) ? g_routes[idx].dest : 0u;
}

WASM_EXPORT uint32_t rip_rt_get_mask(uint32_t idx) {
    return (idx < RIP_RT_MAX_ROUTES && g_routes[idx].valid) ? g_routes[idx].mask : 0u;
}

WASM_EXPORT uint32_t rip_rt_get_nexthop(uint32_t idx) {
    return (idx < RIP_RT_MAX_ROUTES && g_routes[idx].valid) ? g_routes[idx].nexthop : 0u;
}

WASM_EXPORT uint32_t rip_rt_get_metric(uint32_t idx) {
    return (idx < RIP_RT_MAX_ROUTES && g_routes[idx].valid) ? g_routes[idx].metric : 0u;
}

WASM_EXPORT uint32_t rip_rt_get_if_index(uint32_t idx) {
    return (idx < RIP_RT_MAX_ROUTES && g_routes[idx].valid) ? g_routes[idx].if_index : 0u;
}

WASM_EXPORT uint32_t rip_rt_get_flags(uint32_t idx) {
    return (idx < RIP_RT_MAX_ROUTES && g_routes[idx].valid) ? g_routes[idx].flags : 0u;
}

WASM_EXPORT uint32_t rip_rt_get_protocol(uint32_t idx) {
    return (idx < RIP_RT_MAX_ROUTES && g_routes[idx].valid) ? g_routes[idx].protocol : 0u;
}

/*
 * Age-out pass:
 *   - Active RIP routes older than timeout_ms transition to METRIC_INFINITE
 *     with GARBAGE_TIMER set.
 *   - Poisoned routes older than garbage_ms are removed from the table.
 * Returns count of routes poisoned or removed.
 */
WASM_EXPORT uint32_t rip_rt_age(uint32_t now_ms, uint32_t timeout_ms, uint32_t garbage_ms) {
    uint32_t i;
    uint32_t changed = 0u;
    uint32_t elapsed;
    rip_route_t *r;

    for (i = 0; i < RIP_RT_MAX_ROUTES; i++) {
        r = &g_routes[i];
        if (!r->valid || r->protocol != IRE_PROTO_RIP) {
            continue;
        }
        elapsed = now_ms - r->last_ms;
        if ((r->flags & GARBAGE_TIMER) != 0u) {
            if (elapsed >= garbage_ms) {
                r->valid = 0u;
                r->metric = 0u;
                r->flags = 0u;
                changed++;
            }
        } else {
            if (elapsed >= timeout_ms) {
                r->metric = METRIC_INFINITE;
                r->flags = (r->flags & ~TIMEOUT_TIMER) | GARBAGE_TIMER | ROUTE_CHANGE;
                r->last_ms = now_ms;
                changed++;
            }
        }
    }
    return changed;
}

/*
 * Export up to 25 routes into a RIP RESPONSE packet with NT 5.1
 * split-horizon and poisoned-reverse filtering (tables.c
 * TransmitRouteTableContents).
 */
WASM_EXPORT int32_t rip_rt_export_packet(
    uint8_t *out_buf,
    uint32_t out_max,
    uint32_t version,
    uint32_t out_if_index,
    uint32_t split_horizon,
    uint32_t poison_reverse
) {
    uint32_t i;
    uint32_t written = 0u;
    uint32_t pos = RIP_HEADER_SIZE;
    uint32_t adv_metric;
    uint32_t adv_mask;
    uint32_t adv_nexthop;
    int32_t rc;
    rip_route_t *r;

    if (!out_buf) {
        return RIP_ERR_NULL;
    }
    if (out_max < RIP_HEADER_SIZE) {
        return RIP_ERR_LEN;
    }
    rc = rip_header_encode(out_buf, RIP_RESPONSE, version);
    if (rc < 0) {
        return rc;
    }

    for (i = 0; i < RIP_RT_MAX_ROUTES && written < RIP_MAX_RTES; i++) {
        r = &g_routes[i];
        if (!r->valid || (r->flags & ROUTE_ZOMBIE) != 0u) {
            continue;
        }
        adv_metric = r->metric;
        if (split_horizon != 0u && r->protocol == IRE_PROTO_RIP && r->if_index == out_if_index) {
            if (poison_reverse == 0u) {
                /* Split horizon: omit route learned from outgoing interface */
                continue;
            }
            /* Poisoned reverse: advertise with metric 16 */
            adv_metric = METRIC_INFINITE;
        }
        if (pos + RIP_RTE_SIZE > out_max) {
            break;
        }
        if (version == RIP_VERSION_1) {
            adv_mask = 0u;
            adv_nexthop = 0u;
        } else {
            adv_mask = r->mask;
            adv_nexthop = 0u;
        }
        rip_rte_encode(out_buf + pos, AF_INET, 0u, r->dest, adv_mask, adv_nexthop, adv_metric);
        pos += RIP_RTE_SIZE;
        written++;
    }
    return (int32_t)pos;
}

/*
 * Import a validated RIP RESPONSE packet into the in-memory route table.
 * Returns count of routes added/updated/poisoned, or negative error code.
 */
WASM_EXPORT int32_t rip_rt_import_packet(
    const uint8_t *buf,
    uint32_t len,
    uint32_t src_ip,
    uint32_t if_index,
    uint32_t now_ms
) {
    int32_t total;
    int32_t i = 0;
    int32_t rc;
    int32_t changed = 0;
    uint32_t version;
    const uint8_t *rte;
    uint32_t ip;
    uint32_t mask;
    uint32_t nh;
    uint32_t metric;

    rc = rip_packet_validate(buf, len);
    if (rc < 0) {
        return rc;
    }
    if ((uint32_t)buf[0] != RIP_RESPONSE) {
        return RIP_ERR_CMD;
    }
    total = rip_packet_rte_count(buf, len);
    version = (uint32_t)buf[1];
    if (version == RIP_VERSION_2 && total >= 1) {
        if (read_be16(buf + RIP_HEADER_SIZE) == ADDRFAMILY_AUTHENT) {
            i = 1;
        }
    }
    for (; i < total; i++) {
        rte = buf + RIP_HEADER_SIZE + (uint32_t)i * RIP_RTE_SIZE;
        ip = read_be32(rte + 4);
        mask = (version == RIP_VERSION_2) ? read_be32(rte + 8) : 0xFFFFFF00u;
        nh = (version == RIP_VERSION_2) ? read_be32(rte + 12) : 0u;
        if (nh == 0u) {
            nh = src_ip;
        }
        metric = read_be32(rte + 16);
        rc = rip_rt_add_or_update(ip, mask, nh, metric, if_index, IRE_PROTO_RIP, now_ms);
        if (rc > 0) {
            changed++;
        }
    }
    return changed;
}
