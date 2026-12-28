/*
 * nt51-fltrdrvr.c - Windows XP SP1 IP Packet Filter Driver (ipfltdrv.sys)
 * Freestanding C->WASM port of core 5-tuple filter rule matcher, action
 * evaluator, default interface policy, 5-tuple decision cache, and CIDR /
 * port-range validator helpers.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/fltrdrvr/):
 *   filter.h    - MINIMUM_FRAGMENT_OFFSET, INADDR_SPECIFIC,
 *                 FILTER_FLAGS_INFILTER/OLDFILTER/SRCWILD/DSTWILD/PORTWILD/
 *                 NOSYN/LOGALL, _FILTER, _FILTER_INTERFACE, _FILTER_INCACHE,
 *                 _FILTER_OUTCACHE
 *   cache.h     - CACHE_INDEX(k1,k2), _CACHE_ENTRY, InitializeCache,
 *                 CleanCache, ProbeCache, UpdateCache (hit/miss hysteresis)
 *   defs.h      - IN_FILTER_SET, OUT_FILTER_SET, MCASTSTART, MCASTEND,
 *                 BCASTADDR, ICMP_DEST_UNREACH, ICMP_REDIRECT
 *   driver.c    - g_dwNumHitsDefaultIn, g_dwNumHitsDefaultOut,
 *                 g_FragThresholdSize
 *   match.c     - MatchFilter, MatchFilterp
 *   ipfltinf.w  - FORWARD_ACTION (FORWARD=0, DROP=1, ICMP_ON_DROP=2)
 *
 * All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 * Zero libc imports: no memcpy/memset, large tables are static, and no
 * 64-bit multiplies that could emit __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 ipfltdrv.sys constants                                      */
/* ------------------------------------------------------------------ */

/* ipfirewall.w / ipfltinf.w: FORWARD_ACTION enum */
#define FLTR_ACTION_FORWARD         0u
#define FLTR_ACTION_DROP            1u
#define FLTR_ACTION_ICMP_ON_DROP    2u

/* defs.h: Filter set direction indices */
#define IN_FILTER_SET               0u
#define OUT_FILTER_SET              1u

/* filter.h: Fragment protection threshold */
#define MINIMUM_FRAGMENT_OFFSET     2u
#define INADDR_SPECIFIC             0xFFFFFFFFu

/* filter.h: _FILTER dwFlags */
#define FILTER_FLAGS_INFILTER       0x80000000u
#define FILTER_FLAGS_OLDFILTER      0x40000000u
#define FILTER_FLAGS_SRCWILD        0x20000000u
#define FILTER_FLAGS_DSTWILD        0x10000000u
#define FILTER_FLAGS_PORTWILD       0x08000000u
#define FILTER_FLAGS_NOSYN          0x00000001u
#define FILTER_FLAGS_LOGALL         0x00000002u

/* defs.h: Protocol and address classification constants */
#define FLTR_PROTO_ANY              0u
#define FLTR_PROTO_ICMP             1u
#define FLTR_PROTO_TCP              6u
#define FLTR_PROTO_UDP              17u
#define ICMP_DEST_UNREACH           3u
#define ICMP_REDIRECT               5u
#define MCASTSTART                  224u
#define MCASTEND                    239u
#define BCASTADDR                   0xFFFFFFFFu

/* ICMP wildcard sentinel (0..255 are valid 8-bit type/code values) */
#define FLTR_ICMP_ANY               0xFFu

/* Table sizes (fixed static storage for freestanding WASM) */
#define FLTR_MAX_RULES              64u
#define FLTR_CACHE_SIZE             64u
#define FLTR_CACHE_MASK             (FLTR_CACHE_SIZE - 1u)
#define FLTR_NO_RULE                0xFFFFFFFFu
#define FLTR_INVALID_SLOT           0xFFFFFFFFu
#define FLTR_INVALID_PREFIX         0xFFFFFFFFu

/* cache.h: Two-key interface cache hash index folded to 64 slots */
#define NT_CACHE_INDEX(k1, k2) \
    (((((uint32_t)(k1)) & 0x0Fu) | ((((uint32_t)(k2)) & 0x0Fu) << 4)) & FLTR_CACHE_MASK)

/* ------------------------------------------------------------------ */
/* Static state (avoid large wasm32 stack frames)                     */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t active;
    uint32_t direction;      /* IN_FILTER_SET (0) or OUT_FILTER_SET (1) */
    uint32_t src_ip;         /* Host-order IPv4 address */
    uint32_t src_mask;       /* Host-order IPv4 mask (0 = wildcard) */
    uint32_t dst_ip;         /* Host-order IPv4 address */
    uint32_t dst_mask;       /* Host-order IPv4 mask (0 = wildcard) */
    uint32_t proto;          /* 0 = ANY, 1 = ICMP, 6 = TCP, 17 = UDP, etc. */
    uint32_t src_port;       /* Port (or ICMP type when proto == 1) */
    uint32_t src_port_high;  /* High end of port range (0 = exact src_port) */
    uint32_t dst_port;       /* Port (or ICMP code when proto == 1) */
    uint32_t dst_port_high;  /* High end of port range (0 = exact dst_port) */
    uint32_t icmp_type;      /* 0..255 or FLTR_ICMP_ANY (0xFF) */
    uint32_t icmp_code;      /* 0..255 or FLTR_ICMP_ANY (0xFF) */
    uint32_t action;         /* FLTR_ACTION_FORWARD / DROP / ICMP_ON_DROP */
    uint32_t flags;          /* FILTER_FLAGS_* from filter.h */
    uint32_t hits;           /* Per-rule hit counter */
} fltr_rule_t;

typedef struct {
    uint32_t valid;
    uint32_t direction;
    uint32_t src_ip;
    uint32_t dst_ip;
    uint32_t proto;
    uint32_t src_port;
    uint32_t dst_port;
    uint32_t action;
    uint32_t rule_slot;      /* Matched slot index or FLTR_NO_RULE */
    uint32_t hits;
    uint32_t misses;
} fltr_cache_entry_t;

static fltr_rule_t        g_rules[FLTR_MAX_RULES];
static fltr_cache_entry_t g_cache[FLTR_CACHE_SIZE];

/* Default interface actions (FILTER_INTERFACE.eaInAction / eaOutAction) */
static uint32_t g_default_in_action  = FLTR_ACTION_FORWARD;
static uint32_t g_default_out_action = FLTR_ACTION_FORWARD;

/* driver.c default-policy hit counters */
static uint32_t g_dwNumHitsDefaultIn  = 0u;
static uint32_t g_dwNumHitsDefaultOut = 0u;
static uint32_t g_FragThresholdSize   = MINIMUM_FRAGMENT_OFFSET;

/* Diagnostics and cache statistics */
static uint32_t g_last_matched_rule   = FLTR_NO_RULE;
static uint32_t g_cache_hits          = 0u;
static uint32_t g_cache_misses        = 0u;
static uint32_t g_cache_inserts       = 0u;
static uint32_t g_cache_invalidations = 0u;

/* ------------------------------------------------------------------ */
/* Freestanding byte helper (no libc memset)                          */
/* ------------------------------------------------------------------ */

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Internal helpers                                                   */
/* ------------------------------------------------------------------ */

static void cache_clear_internal(void) {
    byte_zero((uint8_t *)g_cache, (uint32_t)sizeof(g_cache));
    g_cache_invalidations++;
}

static uint32_t cache_hash_5tuple(
    uint32_t direction,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port
) {
    /* Mix all 5-tuple fields + direction using 32-bit shift/xor/add only */
    uint32_t k1 = src_ip ^ (dst_ip << 7) ^ (dst_ip >> 25);
    uint32_t k2 = (proto & 0xFFu) ^ ((src_port & 0xFFFFu) << 8) ^
                  ((dst_port & 0xFFFFu) << 16) ^ ((direction & 1u) << 31);
    uint32_t h = k1 ^ k2;
    h ^= h >> 16;
    h ^= h >> 8;
    h ^= h >> 6;
    return h & FLTR_CACHE_MASK;
}

static uint32_t port_matches(uint32_t pkt_port, uint32_t rule_low, uint32_t rule_high) {
    uint32_t low = rule_low & 0xFFFFu;
    uint32_t high = rule_high & 0xFFFFu;
    uint32_t port = pkt_port & 0xFFFFu;

    /* Both 0 means wildcard any port (FILTER_FLAGS_PORTWILD) */
    if (low == 0u && high == 0u) {
        return 1u;
    }
    if (high == 0u || high == low) {
        return (port == low) ? 1u : 0u;
    }
    if (low > high) {
        return 0u;
    }
    return (port >= low && port <= high) ? 1u : 0u;
}

static uint32_t rule_matches_packet(
    const fltr_rule_t *r,
    uint32_t direction,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t icmp_type,
    uint32_t icmp_code
) {
    if (!r->active) {
        return 0u;
    }
    if (r->direction != (direction & 1u)) {
        return 0u;
    }
    if ((src_ip & r->src_mask) != (r->src_ip & r->src_mask)) {
        return 0u;
    }
    if ((dst_ip & r->dst_mask) != (r->dst_ip & r->dst_mask)) {
        return 0u;
    }
    if (r->proto != FLTR_PROTO_ANY && r->proto != (proto & 0xFFu)) {
        return 0u;
    }
    if (r->proto == FLTR_PROTO_TCP || r->proto == FLTR_PROTO_UDP) {
        if (!port_matches(src_port, r->src_port, r->src_port_high)) {
            return 0u;
        }
        if (!port_matches(dst_port, r->dst_port, r->dst_port_high)) {
            return 0u;
        }
    } else if (r->proto == FLTR_PROTO_ICMP) {
        if (r->icmp_type != FLTR_ICMP_ANY && r->icmp_type != (icmp_type & 0xFFu)) {
            return 0u;
        }
        if (r->icmp_code != FLTR_ICMP_ANY && r->icmp_code != (icmp_code & 0xFFu)) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t compute_rule_flags(
    uint32_t direction,
    uint32_t src_mask,
    uint32_t dst_mask,
    uint32_t proto,
    uint32_t src_port,
    uint32_t src_port_high,
    uint32_t dst_port,
    uint32_t dst_port_high
) {
    uint32_t flags = 0u;
    if ((direction & 1u) == IN_FILTER_SET) {
        flags |= FILTER_FLAGS_INFILTER;
    }
    if (src_mask == 0u) {
        flags |= FILTER_FLAGS_SRCWILD;
    }
    if (dst_mask == 0u) {
        flags |= FILTER_FLAGS_DSTWILD;
    }
    if (proto == FLTR_PROTO_ANY ||
        ((proto == FLTR_PROTO_TCP || proto == FLTR_PROTO_UDP) &&
         src_port == 0u && src_port_high == 0u &&
         dst_port == 0u && dst_port_high == 0u)) {
        flags |= FILTER_FLAGS_PORTWILD;
    }
    return flags;
}

static uint32_t eval_internal(
    uint32_t direction,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t icmp_type,
    uint32_t icmp_code,
    uint32_t *out_slot
) {
    uint32_t i;
    uint32_t dir = direction & 1u;

    for (i = 0u; i < FLTR_MAX_RULES; i++) {
        if (rule_matches_packet(
                &g_rules[i],
                dir,
                src_ip,
                dst_ip,
                proto,
                src_port,
                dst_port,
                icmp_type,
                icmp_code)) {
            g_rules[i].hits++;
            g_last_matched_rule = i;
            if (out_slot) {
                *out_slot = i;
            }
            return g_rules[i].action;
        }
    }

    g_last_matched_rule = FLTR_NO_RULE;
    if (out_slot) {
        *out_slot = FLTR_NO_RULE;
    }
    if (dir == IN_FILTER_SET) {
        g_dwNumHitsDefaultIn++;
        return g_default_in_action;
    }
    g_dwNumHitsDefaultOut++;
    return g_default_out_action;
}

/* ------------------------------------------------------------------ */
/* Exported initialization and policy controls                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t fltr_reset(void) {
    byte_zero((uint8_t *)g_rules, (uint32_t)sizeof(g_rules));
    byte_zero((uint8_t *)g_cache, (uint32_t)sizeof(g_cache));
    g_default_in_action   = FLTR_ACTION_FORWARD;
    g_default_out_action  = FLTR_ACTION_FORWARD;
    g_dwNumHitsDefaultIn  = 0u;
    g_dwNumHitsDefaultOut = 0u;
    g_FragThresholdSize   = MINIMUM_FRAGMENT_OFFSET;
    g_last_matched_rule   = FLTR_NO_RULE;
    g_cache_hits          = 0u;
    g_cache_misses        = 0u;
    g_cache_inserts       = 0u;
    g_cache_invalidations = 0u;
    return 1u;
}

WASM_EXPORT uint32_t fltr_set_default_policy(uint32_t direction, uint32_t action) {
    if (action > FLTR_ACTION_ICMP_ON_DROP) {
        return 0u;
    }
    if ((direction & 1u) == IN_FILTER_SET) {
        g_default_in_action = action;
    } else {
        g_default_out_action = action;
    }
    cache_clear_internal();
    return 1u;
}

WASM_EXPORT uint32_t fltr_get_default_policy(uint32_t direction) {
    return ((direction & 1u) == IN_FILTER_SET)
        ? g_default_in_action
        : g_default_out_action;
}

WASM_EXPORT uint32_t fltr_get_default_hits(uint32_t direction) {
    return ((direction & 1u) == IN_FILTER_SET)
        ? g_dwNumHitsDefaultIn
        : g_dwNumHitsDefaultOut;
}

/* ------------------------------------------------------------------ */
/* Exported filter rule table API (64 slots)                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t fltr_rule_set_full(
    uint32_t slot,
    uint32_t direction,
    uint32_t src_ip,
    uint32_t src_mask,
    uint32_t dst_ip,
    uint32_t dst_mask,
    uint32_t proto,
    uint32_t src_port_low,
    uint32_t src_port_high,
    uint32_t dst_port_low,
    uint32_t dst_port_high,
    uint32_t icmp_type,
    uint32_t icmp_code,
    uint32_t action
) {
    fltr_rule_t *r;
    uint32_t dir = direction & 1u;
    uint32_t p = proto & 0xFFu;

    if (slot >= FLTR_MAX_RULES || action > FLTR_ACTION_ICMP_ON_DROP) {
        return 0u;
    }
    if (src_port_low > 65535u || src_port_high > 65535u ||
        dst_port_low > 65535u || dst_port_high > 65535u) {
        return 0u;
    }
    if (src_port_high != 0u && src_port_low > src_port_high) {
        return 0u;
    }
    if (dst_port_high != 0u && dst_port_low > dst_port_high) {
        return 0u;
    }

    r = &g_rules[slot];
    r->active        = 1u;
    r->direction     = dir;
    r->src_ip        = src_ip;
    r->src_mask      = src_mask;
    r->dst_ip        = dst_ip;
    r->dst_mask      = dst_mask;
    r->proto         = p;
    r->src_port      = src_port_low;
    r->src_port_high = src_port_high;
    r->dst_port      = dst_port_low;
    r->dst_port_high = dst_port_high;
    r->icmp_type     = icmp_type & 0xFFu;
    r->icmp_code     = icmp_code & 0xFFu;
    r->action        = action;
    r->flags         = compute_rule_flags(
                           dir,
                           src_mask,
                           dst_mask,
                           p,
                           src_port_low,
                           src_port_high,
                           dst_port_low,
                           dst_port_high);
    r->hits          = 0u;

    cache_clear_internal();
    return 1u;
}

WASM_EXPORT uint32_t fltr_rule_set(
    uint32_t slot,
    uint32_t direction,
    uint32_t src_ip,
    uint32_t src_mask,
    uint32_t dst_ip,
    uint32_t dst_mask,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t action
) {
    return fltr_rule_set_full(
        slot,
        direction,
        src_ip,
        src_mask,
        dst_ip,
        dst_mask,
        proto,
        src_port,
        0u,
        dst_port,
        0u,
        FLTR_ICMP_ANY,
        FLTR_ICMP_ANY,
        action);
}

WASM_EXPORT uint32_t fltr_rule_set_icmp(
    uint32_t slot,
    uint32_t direction,
    uint32_t src_ip,
    uint32_t src_mask,
    uint32_t dst_ip,
    uint32_t dst_mask,
    uint32_t icmp_type,
    uint32_t icmp_code,
    uint32_t action
) {
    return fltr_rule_set_full(
        slot,
        direction,
        src_ip,
        src_mask,
        dst_ip,
        dst_mask,
        FLTR_PROTO_ICMP,
        0u,
        0u,
        0u,
        0u,
        icmp_type,
        icmp_code,
        action);
}

WASM_EXPORT uint32_t fltr_rule_add(
    uint32_t direction,
    uint32_t src_ip,
    uint32_t src_mask,
    uint32_t dst_ip,
    uint32_t dst_mask,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t action
) {
    uint32_t i;
    for (i = 0u; i < FLTR_MAX_RULES; i++) {
        if (!g_rules[i].active) {
            if (!fltr_rule_set(i, direction, src_ip, src_mask, dst_ip, dst_mask,
                               proto, src_port, dst_port, action)) {
                return FLTR_INVALID_SLOT;
            }
            return i;
        }
    }
    return FLTR_INVALID_SLOT;
}

WASM_EXPORT uint32_t fltr_rule_delete(uint32_t slot) {
    if (slot >= FLTR_MAX_RULES || !g_rules[slot].active) {
        return 0u;
    }
    byte_zero((uint8_t *)&g_rules[slot], (uint32_t)sizeof(fltr_rule_t));
    cache_clear_internal();
    return 1u;
}

WASM_EXPORT uint32_t fltr_rule_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < FLTR_MAX_RULES; i++) {
        if (g_rules[i].active) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t fltr_rule_is_active(uint32_t slot) {
    if (slot >= FLTR_MAX_RULES) {
        return 0u;
    }
    return g_rules[slot].active;
}

WASM_EXPORT uint32_t fltr_rule_get_hits(uint32_t slot) {
    if (slot >= FLTR_MAX_RULES) {
        return 0u;
    }
    return g_rules[slot].hits;
}

WASM_EXPORT uint32_t fltr_rule_get_flags(uint32_t slot) {
    if (slot >= FLTR_MAX_RULES) {
        return 0u;
    }
    return g_rules[slot].flags;
}

WASM_EXPORT uint32_t fltr_rule_get_action(uint32_t slot) {
    if (slot >= FLTR_MAX_RULES || !g_rules[slot].active) {
        return FLTR_INVALID_SLOT;
    }
    return g_rules[slot].action;
}

WASM_EXPORT uint32_t fltr_get_last_matched_rule(void) {
    return g_last_matched_rule;
}

/* ------------------------------------------------------------------ */
/* Exported 5-tuple rule evaluator                                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t fltr_eval_packet(
    uint32_t direction,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port
) {
    return eval_internal(
        direction,
        src_ip,
        dst_ip,
        proto,
        src_port,
        dst_port,
        FLTR_ICMP_ANY,
        FLTR_ICMP_ANY,
        (uint32_t *)0);
}

WASM_EXPORT uint32_t fltr_eval_icmp(
    uint32_t direction,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t icmp_type,
    uint32_t icmp_code
) {
    return eval_internal(
        direction,
        src_ip,
        dst_ip,
        FLTR_PROTO_ICMP,
        0u,
        0u,
        icmp_type,
        icmp_code,
        (uint32_t *)0);
}

/* ------------------------------------------------------------------ */
/* Exported 64-entry hash-indexed 5-tuple decision cache              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t fltr_cache_lookup(
    uint32_t direction,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port
) {
    uint32_t dir = direction & 1u;
    uint32_t p = proto & 0xFFu;
    uint32_t sp = src_port & 0xFFFFu;
    uint32_t dp = dst_port & 0xFFFFu;
    uint32_t idx = cache_hash_5tuple(dir, src_ip, dst_ip, p, sp, dp);
    fltr_cache_entry_t *e = &g_cache[idx];

    if (e->valid &&
        e->direction == dir &&
        e->src_ip == src_ip &&
        e->dst_ip == dst_ip &&
        e->proto == p &&
        e->src_port == sp &&
        e->dst_port == dp) {
        e->hits++;
        g_cache_hits++;
        g_last_matched_rule = e->rule_slot;
        return e->action;
    }

    if (e->valid) {
        e->misses++;
    }
    g_cache_misses++;
    return FLTR_INVALID_SLOT;
}

WASM_EXPORT uint32_t fltr_cache_insert(
    uint32_t direction,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t action
) {
    uint32_t dir = direction & 1u;
    uint32_t p = proto & 0xFFu;
    uint32_t sp = src_port & 0xFFFFu;
    uint32_t dp = dst_port & 0xFFFFu;
    uint32_t idx;
    fltr_cache_entry_t *e;

    if (action > FLTR_ACTION_ICMP_ON_DROP) {
        return FLTR_INVALID_SLOT;
    }

    idx = cache_hash_5tuple(dir, src_ip, dst_ip, p, sp, dp);
    e = &g_cache[idx];
    e->valid     = 1u;
    e->direction = dir;
    e->src_ip    = src_ip;
    e->dst_ip    = dst_ip;
    e->proto     = p;
    e->src_port  = sp;
    e->dst_port  = dp;
    e->action    = action;
    e->rule_slot = g_last_matched_rule;
    e->hits      = 0u;
    e->misses    = 0u;
    g_cache_inserts++;
    return idx;
}

WASM_EXPORT uint32_t fltr_eval_packet_cached(
    uint32_t direction,
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t proto,
    uint32_t src_port,
    uint32_t dst_port
) {
    uint32_t cached = fltr_cache_lookup(direction, src_ip, dst_ip, proto, src_port, dst_port);
    uint32_t action;
    uint32_t slot = FLTR_NO_RULE;

    if (cached != FLTR_INVALID_SLOT) {
        return cached;
    }

    action = eval_internal(
        direction,
        src_ip,
        dst_ip,
        proto,
        src_port,
        dst_port,
        FLTR_ICMP_ANY,
        FLTR_ICMP_ANY,
        &slot);

    g_last_matched_rule = slot;
    fltr_cache_insert(direction, src_ip, dst_ip, proto, src_port, dst_port, action);
    return action;
}

WASM_EXPORT uint32_t fltr_cache_invalidate_all(void) {
    cache_clear_internal();
    return 1u;
}

WASM_EXPORT uint32_t fltr_cache_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < FLTR_CACHE_SIZE; i++) {
        if (g_cache[i].valid) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t fltr_cache_get_hits(void) {
    return g_cache_hits;
}

WASM_EXPORT uint32_t fltr_cache_get_misses(void) {
    return g_cache_misses;
}

WASM_EXPORT uint32_t fltr_cache_get_inserts(void) {
    return g_cache_inserts;
}

WASM_EXPORT uint32_t fltr_cache_get_invalidations(void) {
    return g_cache_invalidations;
}

WASM_EXPORT uint32_t fltr_cache_index(uint32_t k1, uint32_t k2) {
    /* Exposes NT 5.1 cache.h CACHE_INDEX(k1, k2) folded to 64 entries */
    return NT_CACHE_INDEX(k1, k2);
}

/* ------------------------------------------------------------------ */
/* Exported CIDR, mask contiguity, port-range, and IP helpers         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t fltr_mask_is_contiguous(uint32_t mask) {
    /*
     * A valid IPv4 subnet mask has all 1-bits contiguous from bit 31 down.
     * Inverting gives 0..0 followed by 1..1, so inv & (inv + 1) == 0.
     */
    uint32_t inv = ~mask;
    return ((inv & (inv + 1u)) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t fltr_mask_prefix_len(uint32_t mask) {
    uint32_t bits = 0u;
    uint32_t cur = mask;
    if (!fltr_mask_is_contiguous(mask)) {
        return FLTR_INVALID_PREFIX;
    }
    while (cur & 0x80000000u) {
        bits++;
        cur <<= 1;
    }
    return bits;
}

WASM_EXPORT uint32_t fltr_prefix_to_mask(uint32_t prefix_len) {
    if (prefix_len > 32u) {
        return FLTR_INVALID_PREFIX;
    }
    if (prefix_len == 0u) {
        return 0u;
    }
    return 0xFFFFFFFFu << (32u - prefix_len);
}

WASM_EXPORT uint32_t fltr_ip_matches_cidr(uint32_t ip, uint32_t net, uint32_t mask) {
    if (!fltr_mask_is_contiguous(mask)) {
        return 0u;
    }
    return ((ip & mask) == (net & mask)) ? 1u : 0u;
}

WASM_EXPORT uint32_t fltr_port_range_valid(uint32_t low, uint32_t high) {
    if (low > 65535u || high > 65535u) {
        return 0u;
    }
    return (low <= high) ? 1u : 0u;
}

WASM_EXPORT uint32_t fltr_is_multicast_or_broadcast(uint32_t ip) {
    uint32_t first_octet = (ip >> 24) & 0xFFu;
    if (ip == BCASTADDR) {
        return 1u;
    }
    if (first_octet >= MCASTSTART && first_octet <= MCASTEND) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t fltr_fragment_allowed(uint32_t frag_offset) {
    /* filter.h: offset 0 or >= MINIMUM_FRAGMENT_OFFSET (2) */
    if (frag_offset == 0u || frag_offset >= g_FragThresholdSize) {
        return 1u;
    }
    return 0u;
}
