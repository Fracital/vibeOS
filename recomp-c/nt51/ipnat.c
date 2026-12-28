/*
 * nt51-ipnat.c - Windows XP SP1 IP NAT Driver (ipnat.sys)
 * Freestanding C->WASM port of core mapping table, direct-mapped lookup cache,
 * RFC 1624 incremental ones-complement checksum updates, ephemeral port
 * allocator, and IPv4 TCP/UDP header translation helpers.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ip/nat/):
 *   entry.h   - DEFAULT_TCP_TIMEOUT (24 * 60 * 60), DEFAULT_UDP_TIMEOUT (60),
 *               DEFAULT_START_PORT (NTOHS(1025)), DEFAULT_END_PORT (NTOHS(3000))
 *   cache.h   - CACHE_SHIFT (4), CACHE_SIZE (16), CACHE_INDEX,
 *               ProbeCache / UpdateCache / ClearCache
 *   mapping.h - NAT_DYNAMIC_MAPPING, NAT_MAPPING_FLAG_*, MAKE_MAPPING_KEY,
 *               MAPPING_PROTOCOL / MAPPING_PORT / MAPPING_ADDRESS
 *   pool.h    - NAT_USED_ADDRESS (StartPort, EndPort, NextPortToTry)
 *   prot.h    - IP_DATA_OFFSET, TCP_FLAG_FIN/SYN/RST
 *   xlate.h   - CHECKSUM_FOLD, CHECKSUM_LONG, CHECKSUM_XFER, CHECKSUM_UPDATE,
 *               UDP zero-checksum preservation
 *
 * All exported parameters use uint32_t to avoid wasm32 signext i8 issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals or 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 ipnat.sys constants                                         */
/* ------------------------------------------------------------------ */

/* IP protocol numbers (NAT_PROTOCOL_*, xlate.h / prot.h) */
#define NAT_PROTOCOL_ICMP              1u
#define NAT_PROTOCOL_TCP               6u
#define NAT_PROTOCOL_UDP               17u

/* Mapping flags (mapping.h) */
#define NAT_MAPPING_FLAG_EXPIRED       0x00000001u
#define NAT_MAPPING_FLAG_FWD_SYN       0x00000002u
#define NAT_MAPPING_FLAG_REV_SYN       0x00000004u
#define NAT_MAPPING_FLAG_FWD_FIN       0x00000008u
#define NAT_MAPPING_FLAG_REV_FIN       0x00000010u
#define NAT_MAPPING_FLAG_INBOUND       0x00000020u
#define NAT_MAPPING_FLAG_NO_TIMEOUT    0x00000040u
#define NAT_MAPPING_FLAG_UNIDIRECTIONAL 0x00000080u
#define NAT_MAPPING_FLAG_TCP_OPEN      0x00000200u
#define NAT_MAPPING_FLAG_CLEAR_DF_BIT  0x00000800u
#define NAT_MAPPING_FLAG_DELETED       0x80000000u

#define NAT_MAPPING_FIN_BOTH (NAT_MAPPING_FLAG_FWD_FIN | NAT_MAPPING_FLAG_REV_FIN)

/* entry.h defaults (ports stored in host order here for caller clarity) */
#define DEFAULT_TCP_TIMEOUT            (24u * 60u * 60u)
#define DEFAULT_UDP_TIMEOUT            60u
#define DEFAULT_ICMP_TIMEOUT           60u
#define DEFAULT_START_PORT_HOST        1025u
#define DEFAULT_END_PORT_HOST          3000u

/* cache.h direct-mapped cache sizing */
#define CACHE_SHIFT                    4u
#define CACHE_SIZE                     (1u << (8u - CACHE_SHIFT))
#define CACHE_INDEX(k)                 ((uint32_t)(k) & (0xFFu >> CACHE_SHIFT))

/* Fixed-size static table and scratch buffer */
#define NAT_MAX_MAPPINGS               64u
#define NAT_INVALID_INDEX              0xFFFFFFFFu
#define NAT_WORK_BUF_SIZE              256u

/* Direction constants */
#define NAT_DIR_OUTBOUND               0u
#define NAT_DIR_INBOUND                1u

/* Translation error codes */
#define NAT_XLATE_ERR_INVALID_PKT      (-1)
#define NAT_XLATE_ERR_UNSUPPORTED_PROTO (-2)
#define NAT_XLATE_ERR_NO_MAPPING       (-3)

/* TCP flags in big-endian TCP header byte offset 13 */
#define TCP_BYTE_FIN                   0x01u
#define TCP_BYTE_SYN                   0x02u
#define TCP_BYTE_RST                   0x04u

/* ------------------------------------------------------------------ */
/* Data structures                                                    */
/* ------------------------------------------------------------------ */

typedef struct {
    uint8_t in_use;
    uint8_t proto;
    uint16_t private_port;
    uint16_t public_port;
    uint16_t remote_port;
    uint32_t private_ip;
    uint32_t public_ip;
    uint32_t remote_ip;
    uint32_t flags;
    uint32_t timestamp;
    uint32_t packets_fwd;
    uint32_t packets_rev;
} NatMapping;

/* Simple direct-mapped cache modeled on cache.h CACHE_ENTRY */
typedef struct {
    uint32_t valid;
    uint32_t key;
    uint32_t index;
    uint32_t hits;
    uint32_t misses;
} NatCacheEntry;

/* Static storage (no large stack allocations under 64 KiB wasm32 stack) */
static NatMapping g_mappings[NAT_MAX_MAPPINGS];
static NatCacheEntry g_fwd_cache[CACHE_SIZE];
static NatCacheEntry g_rev_cache[CACHE_SIZE];
static uint32_t g_port_min = DEFAULT_START_PORT_HOST;
static uint32_t g_port_max = DEFAULT_END_PORT_HOST;
static uint32_t g_port_next = DEFAULT_START_PORT_HOST;
static uint32_t g_initialized = 0u;
static uint8_t g_work_buf[NAT_WORK_BUF_SIZE];

/* ------------------------------------------------------------------ */
/* Internal freestanding helpers                                      */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* Fold carry bits per xlate.h CHECKSUM_FOLD */
static uint32_t checksum_fold_impl(uint32_t sum) {
    sum = (sum & 0xFFFFu) + (sum >> 16);
    sum += (sum >> 16);
    return sum & 0xFFFFu;
}

static uint32_t cache_hash(uint32_t proto, uint32_t ip, uint32_t port) {
    uint32_t h = ip ^ (ip >> 16);
    h ^= (port << 5) ^ (port >> 3);
    h ^= (proto * 2654435761u);
    return h ^ (h >> 8);
}

static void cache_clear_all(void) {
    uint32_t i;
    for (i = 0u; i < CACHE_SIZE; i++) {
        g_fwd_cache[i].valid = 0u;
        g_fwd_cache[i].key = 0u;
        g_fwd_cache[i].index = NAT_INVALID_INDEX;
        g_fwd_cache[i].hits = 0u;
        g_fwd_cache[i].misses = 0u;
        g_rev_cache[i].valid = 0u;
        g_rev_cache[i].key = 0u;
        g_rev_cache[i].index = NAT_INVALID_INDEX;
        g_rev_cache[i].hits = 0u;
        g_rev_cache[i].misses = 0u;
    }
}

static void cache_invalidate_index(uint32_t idx) {
    uint32_t i;
    for (i = 0u; i < CACHE_SIZE; i++) {
        if (g_fwd_cache[i].valid && g_fwd_cache[i].index == idx) {
            g_fwd_cache[i].valid = 0u;
            g_fwd_cache[i].index = NAT_INVALID_INDEX;
        }
        if (g_rev_cache[i].valid && g_rev_cache[i].index == idx) {
            g_rev_cache[i].valid = 0u;
            g_rev_cache[i].index = NAT_INVALID_INDEX;
        }
    }
}

static int mapping_is_active(const NatMapping *m) {
    if (!m->in_use) {
        return 0;
    }
    if (m->flags & (NAT_MAPPING_FLAG_DELETED | NAT_MAPPING_FLAG_EXPIRED)) {
        return 0;
    }
    return 1;
}

static void ensure_init(void) {
    if (!g_initialized) {
        uint32_t i;
        for (i = 0u; i < NAT_MAX_MAPPINGS; i++) {
            zero_bytes((uint8_t *)&g_mappings[i], (uint32_t)sizeof(NatMapping));
        }
        cache_clear_all();
        g_port_min = DEFAULT_START_PORT_HOST;
        g_port_max = DEFAULT_END_PORT_HOST;
        g_port_next = DEFAULT_START_PORT_HOST;
        g_initialized = 1u;
    }
}

static int port_in_use(uint32_t proto, uint32_t public_ip, uint32_t port) {
    uint32_t i;
    for (i = 0u; i < NAT_MAX_MAPPINGS; i++) {
        const NatMapping *m = &g_mappings[i];
        if (!mapping_is_active(m)) {
            continue;
        }
        if ((uint32_t)m->proto == proto &&
            m->public_ip == public_ip &&
            (uint32_t)m->public_port == port) {
            return 1;
        }
    }
    return 0;
}

/* ------------------------------------------------------------------ */
/* Scratch buffer exports                                             */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nat_work_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_work_buf;
}

WASM_EXPORT uint32_t nat_work_buf_size(void) {
    return NAT_WORK_BUF_SIZE;
}

/* ------------------------------------------------------------------ */
/* RFC 1624 incremental ones-complement checksum helpers (xlate.h)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nat_checksum_fold(uint32_t sum) {
    return checksum_fold_impl(sum);
}

/*
 * Standard ones-complement checksum over a buffer in linear memory.
 * Returns negated 16-bit network-order checksum.
 */
WASM_EXPORT uint32_t nat_checksum_full(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t sum = 0u;
    uint32_t i = 0u;

    while (i + 1u < len) {
        sum += ((uint32_t)buf[i] << 8) | (uint32_t)buf[i + 1u];
        i += 2u;
    }
    if (i < len) {
        sum += (uint32_t)buf[i] << 8;
    }
    sum = checksum_fold_impl(sum);
    return (~sum) & 0xFFFFu;
}

/*
 * RFC 1624 Eq. (3): HC' = ~(~HC + ~m + m')
 * Updates a 16-bit header checksum for one changed 16-bit word.
 * old_cksum, old_word, and new_word must share the same byte order.
 * Converts 0xFFFF (-0) to 0x0000 (+0) per ones-complement arithmetic.
 */
WASM_EXPORT uint32_t nat_checksum_update16(uint32_t old_cksum,
                                           uint32_t old_word,
                                           uint32_t new_word) {
    uint32_t hc = (~old_cksum) & 0xFFFFu;
    uint32_t m_inv = (~old_word) & 0xFFFFu;
    uint32_t m_new = new_word & 0xFFFFu;
    uint32_t sum = checksum_fold_impl(hc + m_inv + m_new);
    uint32_t result = (~sum) & 0xFFFFu;
    if (result == 0xFFFFu) {
        result = 0x0000u;
    }
    return result;
}

/*
 * RFC 1624 incremental update for a 32-bit IPv4 address change.
 * Uses CHECKSUM_LONG style splitting into high/low 16-bit words.
 */
WASM_EXPORT uint32_t nat_checksum_update32(uint32_t old_cksum,
                                           uint32_t old_addr,
                                           uint32_t new_addr) {
    uint32_t hc = (~old_cksum) & 0xFFFFu;
    uint32_t old_hi = (old_addr >> 16) & 0xFFFFu;
    uint32_t old_lo = old_addr & 0xFFFFu;
    uint32_t new_hi = (new_addr >> 16) & 0xFFFFu;
    uint32_t new_lo = new_addr & 0xFFFFu;
    uint32_t sum = hc +
                   ((~old_hi) & 0xFFFFu) +
                   ((~old_lo) & 0xFFFFu) +
                   new_hi +
                   new_lo;
    uint32_t result;
    sum = checksum_fold_impl(sum);
    result = (~sum) & 0xFFFFu;
    if (result == 0xFFFFu) {
        result = 0x0000u;
    }
    return result;
}

/*
 * UDP checksum update (16-bit word).
 * Per xlate.h (if (!UdpHeader->Checksum) UpdateXsum = FALSE):
 * preserves 0x0000 (checksum disabled). If non-zero checksum updates to
 * 0x0000, emits 0xFFFF per RFC 768.
 */
WASM_EXPORT uint32_t nat_checksum_update_udp16(uint32_t old_cksum,
                                               uint32_t old_word,
                                               uint32_t new_word) {
    uint32_t updated;
    if ((old_cksum & 0xFFFFu) == 0u) {
        return 0u;
    }
    updated = nat_checksum_update16(old_cksum, old_word, new_word);
    return (updated == 0u) ? 0xFFFFu : updated;
}

/*
 * UDP checksum update (32-bit IPv4 address).
 * Preserves 0x0000; emits 0xFFFF if a non-zero checksum folds to 0x0000.
 */
WASM_EXPORT uint32_t nat_checksum_update_udp32(uint32_t old_cksum,
                                               uint32_t old_addr,
                                               uint32_t new_addr) {
    uint32_t updated;
    if ((old_cksum & 0xFFFFu) == 0u) {
        return 0u;
    }
    updated = nat_checksum_update32(old_cksum, old_addr, new_addr);
    return (updated == 0u) ? 0xFFFFu : updated;
}

/* ------------------------------------------------------------------ */
/* Ephemeral port allocator (pool.h / entry.h)                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nat_port_set_range(uint32_t min_port, uint32_t max_port) {
    ensure_init();
    if (min_port == 0u || max_port > 65535u || min_port > max_port) {
        return 0u;
    }
    g_port_min = min_port;
    g_port_max = max_port;
    g_port_next = min_port;
    return 1u;
}

WASM_EXPORT uint32_t nat_port_get_min(void) {
    ensure_init();
    return g_port_min;
}

WASM_EXPORT uint32_t nat_port_get_max(void) {
    ensure_init();
    return g_port_max;
}

WASM_EXPORT uint32_t nat_port_get_next(void) {
    ensure_init();
    return g_port_next;
}

/*
 * Allocates next free ephemeral port in [g_port_min, g_port_max],
 * wrapping cleanly and skipping ports in use for (proto, public_ip).
 * Returns 0 if the entire range is exhausted.
 */
WASM_EXPORT uint32_t nat_port_alloc(uint32_t proto, uint32_t public_ip) {
    uint32_t span;
    uint32_t candidate;
    uint32_t step;

    ensure_init();
    span = (g_port_max - g_port_min) + 1u;
    candidate = g_port_next;
    if (candidate < g_port_min || candidate > g_port_max) {
        candidate = g_port_min;
    }

    for (step = 0u; step < span; step++) {
        if (!port_in_use(proto & 0xFFu, public_ip, candidate)) {
            g_port_next = (candidate == g_port_max) ? g_port_min : (candidate + 1u);
            return candidate;
        }
        candidate = (candidate == g_port_max) ? g_port_min : (candidate + 1u);
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* Mapping table lifecycle and lookup (mapping.h / cache.h)           */
/* ------------------------------------------------------------------ */

WASM_EXPORT void nat_init(void) {
    g_initialized = 0u;
    ensure_init();
}

WASM_EXPORT void nat_clear(void) {
    uint32_t i;
    ensure_init();
    for (i = 0u; i < NAT_MAX_MAPPINGS; i++) {
        zero_bytes((uint8_t *)&g_mappings[i], (uint32_t)sizeof(NatMapping));
    }
    cache_clear_all();
}

WASM_EXPORT uint32_t nat_mapping_capacity(void) {
    return NAT_MAX_MAPPINGS;
}

WASM_EXPORT uint32_t nat_mapping_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    ensure_init();
    for (i = 0u; i < NAT_MAX_MAPPINGS; i++) {
        if (mapping_is_active(&g_mappings[i])) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t nat_mapping_create(uint32_t proto,
                                        uint32_t private_ip,
                                        uint32_t private_port,
                                        uint32_t public_ip,
                                        uint32_t public_port,
                                        uint32_t remote_ip,
                                        uint32_t remote_port,
                                        uint32_t flags,
                                        uint32_t now) {
    uint32_t i;
    uint32_t free_idx = NAT_INVALID_INDEX;
    uint32_t p = proto & 0xFFu;
    uint32_t priv_p = private_port & 0xFFFFu;
    uint32_t pub_p = public_port & 0xFFFFu;
    uint32_t rem_p = remote_port & 0xFFFFu;

    ensure_init();

    /* Reject duplicate active outbound tuple and update in place */
    for (i = 0u; i < NAT_MAX_MAPPINGS; i++) {
        NatMapping *m = &g_mappings[i];
        if (!mapping_is_active(m)) {
            if (free_idx == NAT_INVALID_INDEX) {
                free_idx = i;
            }
            continue;
        }
        if ((uint32_t)m->proto == p &&
            m->private_ip == private_ip &&
            (uint32_t)m->private_port == priv_p &&
            m->remote_ip == remote_ip &&
            (uint32_t)m->remote_port == rem_p) {
            m->public_ip = public_ip;
            if (pub_p != 0u) {
                m->public_port = (uint16_t)pub_p;
            }
            m->flags = flags;
            m->timestamp = now;
            cache_invalidate_index(i);
            return i;
        }
    }

    if (free_idx == NAT_INVALID_INDEX) {
        return NAT_INVALID_INDEX;
    }

    if (pub_p == 0u) {
        pub_p = nat_port_alloc(p, public_ip);
        if (pub_p == 0u) {
            return NAT_INVALID_INDEX;
        }
    }

    zero_bytes((uint8_t *)&g_mappings[free_idx], (uint32_t)sizeof(NatMapping));
    g_mappings[free_idx].in_use = 1u;
    g_mappings[free_idx].proto = (uint8_t)p;
    g_mappings[free_idx].private_ip = private_ip;
    g_mappings[free_idx].private_port = (uint16_t)priv_p;
    g_mappings[free_idx].public_ip = public_ip;
    g_mappings[free_idx].public_port = (uint16_t)pub_p;
    g_mappings[free_idx].remote_ip = remote_ip;
    g_mappings[free_idx].remote_port = (uint16_t)rem_p;
    g_mappings[free_idx].flags = flags & ~(NAT_MAPPING_FLAG_DELETED | NAT_MAPPING_FLAG_EXPIRED);
    g_mappings[free_idx].timestamp = now;
    g_mappings[free_idx].packets_fwd = 0u;
    g_mappings[free_idx].packets_rev = 0u;

    cache_invalidate_index(free_idx);
    return free_idx;
}

WASM_EXPORT uint32_t nat_mapping_lookup_outbound(uint32_t proto,
                                                 uint32_t private_ip,
                                                 uint32_t private_port,
                                                 uint32_t remote_ip,
                                                 uint32_t remote_port) {
    uint32_t p = proto & 0xFFu;
    uint32_t priv_p = private_port & 0xFFFFu;
    uint32_t rem_p = remote_port & 0xFFFFu;
    uint32_t key = cache_hash(p, private_ip, priv_p);
    uint32_t slot = CACHE_INDEX(key);
    uint32_t wildcard_idx = NAT_INVALID_INDEX;
    uint32_t i;

    ensure_init();

    /* Probe direct-mapped cache (cache.h ProbeCache pattern) */
    if (g_fwd_cache[slot].valid && g_fwd_cache[slot].key == key) {
        uint32_t ci = g_fwd_cache[slot].index;
        if (ci < NAT_MAX_MAPPINGS) {
            const NatMapping *m = &g_mappings[ci];
            if (mapping_is_active(m) &&
                (uint32_t)m->proto == p &&
                m->private_ip == private_ip &&
                (uint32_t)m->private_port == priv_p &&
                m->remote_ip == remote_ip &&
                (uint32_t)m->remote_port == rem_p) {
                g_fwd_cache[slot].hits++;
                return ci;
            }
        }
    }
    g_fwd_cache[slot].misses++;

    for (i = 0u; i < NAT_MAX_MAPPINGS; i++) {
        const NatMapping *m = &g_mappings[i];
        if (!mapping_is_active(m)) {
            continue;
        }
        if ((uint32_t)m->proto != p ||
            m->private_ip != private_ip ||
            (uint32_t)m->private_port != priv_p) {
            continue;
        }
        if (m->remote_ip == remote_ip && (uint32_t)m->remote_port == rem_p) {
            if (g_fwd_cache[slot].hits <
                (g_fwd_cache[slot].misses - (g_fwd_cache[slot].misses >> 2)) ||
                !g_fwd_cache[slot].valid) {
                g_fwd_cache[slot].valid = 1u;
                g_fwd_cache[slot].key = key;
                g_fwd_cache[slot].index = i;
                g_fwd_cache[slot].hits = 0u;
                g_fwd_cache[slot].misses = 0u;
            }
            return i;
        }
        if (m->remote_ip == 0u && m->remote_port == 0u && wildcard_idx == NAT_INVALID_INDEX) {
            wildcard_idx = i;
        }
    }

    return wildcard_idx;
}

WASM_EXPORT uint32_t nat_mapping_lookup_inbound(uint32_t proto,
                                                uint32_t public_ip,
                                                uint32_t public_port,
                                                uint32_t remote_ip,
                                                uint32_t remote_port) {
    uint32_t p = proto & 0xFFu;
    uint32_t pub_p = public_port & 0xFFFFu;
    uint32_t rem_p = remote_port & 0xFFFFu;
    uint32_t key = cache_hash(p, public_ip, pub_p);
    uint32_t slot = CACHE_INDEX(key);
    uint32_t wildcard_idx = NAT_INVALID_INDEX;
    uint32_t i;

    ensure_init();

    if (g_rev_cache[slot].valid && g_rev_cache[slot].key == key) {
        uint32_t ci = g_rev_cache[slot].index;
        if (ci < NAT_MAX_MAPPINGS) {
            const NatMapping *m = &g_mappings[ci];
            if (mapping_is_active(m) &&
                (uint32_t)m->proto == p &&
                m->public_ip == public_ip &&
                (uint32_t)m->public_port == pub_p &&
                m->remote_ip == remote_ip &&
                (uint32_t)m->remote_port == rem_p) {
                g_rev_cache[slot].hits++;
                return ci;
            }
        }
    }
    g_rev_cache[slot].misses++;

    for (i = 0u; i < NAT_MAX_MAPPINGS; i++) {
        const NatMapping *m = &g_mappings[i];
        if (!mapping_is_active(m)) {
            continue;
        }
        if ((uint32_t)m->proto != p ||
            m->public_ip != public_ip ||
            (uint32_t)m->public_port != pub_p) {
            continue;
        }
        if (m->remote_ip == remote_ip && (uint32_t)m->remote_port == rem_p) {
            if (g_rev_cache[slot].hits <
                (g_rev_cache[slot].misses - (g_rev_cache[slot].misses >> 2)) ||
                !g_rev_cache[slot].valid) {
                g_rev_cache[slot].valid = 1u;
                g_rev_cache[slot].key = key;
                g_rev_cache[slot].index = i;
                g_rev_cache[slot].hits = 0u;
                g_rev_cache[slot].misses = 0u;
            }
            return i;
        }
        if (m->remote_ip == 0u && m->remote_port == 0u && wildcard_idx == NAT_INVALID_INDEX) {
            wildcard_idx = i;
        }
    }

    return wildcard_idx;
}

WASM_EXPORT uint32_t nat_mapping_touch(uint32_t idx,
                                       uint32_t now,
                                       uint32_t tcp_flags,
                                       uint32_t is_reverse) {
    NatMapping *m;
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) {
        return 0u;
    }
    m = &g_mappings[idx];
    m->timestamp = now;
    if (is_reverse) {
        m->packets_rev++;
    } else {
        m->packets_fwd++;
    }
    if ((uint32_t)m->proto == NAT_PROTOCOL_TCP) {
        if (tcp_flags & TCP_BYTE_SYN) {
            m->flags |= is_reverse ? NAT_MAPPING_FLAG_REV_SYN : NAT_MAPPING_FLAG_FWD_SYN;
            if ((m->flags & (NAT_MAPPING_FLAG_FWD_SYN | NAT_MAPPING_FLAG_REV_SYN)) ==
                (NAT_MAPPING_FLAG_FWD_SYN | NAT_MAPPING_FLAG_REV_SYN)) {
                m->flags |= NAT_MAPPING_FLAG_TCP_OPEN;
            }
        }
        if (tcp_flags & (TCP_BYTE_FIN | TCP_BYTE_RST)) {
            m->flags |= is_reverse ? NAT_MAPPING_FLAG_REV_FIN : NAT_MAPPING_FLAG_FWD_FIN;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t nat_mapping_delete(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !g_mappings[idx].in_use) {
        return 0u;
    }
    cache_invalidate_index(idx);
    zero_bytes((uint8_t *)&g_mappings[idx], (uint32_t)sizeof(NatMapping));
    return 1u;
}

/*
 * Expires stale mappings against tcp_timeout / udp_timeout / icmp_timeout.
 * Passing 0 for a timeout falls back to NT 5.1 entry.h defaults.
 * Mappings with NAT_MAPPING_FLAG_NO_TIMEOUT (static) are never expired.
 * Returns number of mappings removed.
 */
WASM_EXPORT uint32_t nat_mapping_expire(uint32_t now,
                                        uint32_t tcp_timeout,
                                        uint32_t udp_timeout,
                                        uint32_t icmp_timeout) {
    uint32_t i;
    uint32_t removed = 0u;
    uint32_t t_tcp = tcp_timeout ? tcp_timeout : DEFAULT_TCP_TIMEOUT;
    uint32_t t_udp = udp_timeout ? udp_timeout : DEFAULT_UDP_TIMEOUT;
    uint32_t t_icmp = icmp_timeout ? icmp_timeout : DEFAULT_ICMP_TIMEOUT;

    ensure_init();
    for (i = 0u; i < NAT_MAX_MAPPINGS; i++) {
        NatMapping *m = &g_mappings[i];
        uint32_t age;
        uint32_t limit;
        if (!m->in_use) {
            continue;
        }
        if (m->flags & NAT_MAPPING_FLAG_NO_TIMEOUT) {
            continue;
        }
        if ((uint32_t)m->proto == NAT_PROTOCOL_TCP) {
            if ((m->flags & NAT_MAPPING_FIN_BOTH) == NAT_MAPPING_FIN_BOTH) {
                limit = t_udp;
            } else {
                limit = t_tcp;
            }
        } else if ((uint32_t)m->proto == NAT_PROTOCOL_ICMP) {
            limit = t_icmp;
        } else {
            limit = t_udp;
        }
        age = (now >= m->timestamp) ? (now - m->timestamp) : 0u;
        if (age >= limit) {
            m->flags |= NAT_MAPPING_FLAG_EXPIRED;
            cache_invalidate_index(i);
            zero_bytes((uint8_t *)m, (uint32_t)sizeof(NatMapping));
            removed++;
        }
    }
    return removed;
}

/* Mapping field accessors */
WASM_EXPORT uint32_t nat_mapping_get_proto(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return (uint32_t)g_mappings[idx].proto;
}

WASM_EXPORT uint32_t nat_mapping_get_private_ip(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return g_mappings[idx].private_ip;
}

WASM_EXPORT uint32_t nat_mapping_get_private_port(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return (uint32_t)g_mappings[idx].private_port;
}

WASM_EXPORT uint32_t nat_mapping_get_public_ip(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return g_mappings[idx].public_ip;
}

WASM_EXPORT uint32_t nat_mapping_get_public_port(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return (uint32_t)g_mappings[idx].public_port;
}

WASM_EXPORT uint32_t nat_mapping_get_remote_ip(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return g_mappings[idx].remote_ip;
}

WASM_EXPORT uint32_t nat_mapping_get_remote_port(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return (uint32_t)g_mappings[idx].remote_port;
}

WASM_EXPORT uint32_t nat_mapping_get_flags(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return g_mappings[idx].flags;
}

WASM_EXPORT uint32_t nat_mapping_get_timestamp(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return g_mappings[idx].timestamp;
}

WASM_EXPORT uint32_t nat_mapping_get_packets_fwd(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return g_mappings[idx].packets_fwd;
}

WASM_EXPORT uint32_t nat_mapping_get_packets_rev(uint32_t idx) {
    ensure_init();
    if (idx >= NAT_MAX_MAPPINGS || !mapping_is_active(&g_mappings[idx])) return 0u;
    return g_mappings[idx].packets_rev;
}

/* ------------------------------------------------------------------ */
/* IPv4 TCP/UDP header rewrite helper (xlate.h)                       */
/* ------------------------------------------------------------------ */

/*
 * Rewrites an IPv4 TCP or UDP packet in place using RFC 1624 incremental
 * checksum updates for both IPv4 header and L4 header.
 *
 * direction == 0 (outbound/SNAT): rewrites src IP and L4 src port.
 * direction == 1 (inbound/DNAT):  rewrites dst IP and L4 dst port.
 *
 * Returns 1 on success, or negative NAT_XLATE_ERR_* code.
 */
WASM_EXPORT int32_t nat_rewrite_ipv4_packet(uint32_t pkt_ptr,
                                            uint32_t pkt_len,
                                            uint32_t direction,
                                            uint32_t new_ip,
                                            uint32_t new_port) {
    uint8_t *pkt = (uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t ver_ihl;
    uint32_t ihl;
    uint32_t proto;
    uint32_t ip_off;
    uint32_t port_off;
    uint32_t old_ip;
    uint16_t old_port;
    uint16_t new_port16 = (uint16_t)(new_port & 0xFFFFu);
    uint16_t ip_cksum;

    if (pkt_ptr == 0u || pkt_len < 20u) {
        return NAT_XLATE_ERR_INVALID_PKT;
    }

    ver_ihl = pkt[0];
    if ((ver_ihl >> 4) != 4u) {
        return NAT_XLATE_ERR_INVALID_PKT;
    }
    ihl = (ver_ihl & 0x0Fu) << 2;
    if (ihl < 20u || pkt_len < ihl) {
        return NAT_XLATE_ERR_INVALID_PKT;
    }

    proto = pkt[9];
    if (proto == NAT_PROTOCOL_TCP) {
        if (pkt_len < ihl + 20u) {
            return NAT_XLATE_ERR_INVALID_PKT;
        }
    } else if (proto == NAT_PROTOCOL_UDP) {
        if (pkt_len < ihl + 8u) {
            return NAT_XLATE_ERR_INVALID_PKT;
        }
    } else {
        return NAT_XLATE_ERR_UNSUPPORTED_PROTO;
    }

    if (direction == NAT_DIR_OUTBOUND) {
        ip_off = 12u;
        port_off = ihl + 0u;
    } else {
        ip_off = 16u;
        port_off = ihl + 2u;
    }

    old_ip = read_be32(pkt + ip_off);
    old_port = read_be16(pkt + port_off);

    /* Rewrite IPv4 address and update IPv4 header checksum */
    write_be32(pkt + ip_off, new_ip);
    ip_cksum = read_be16(pkt + 10u);
    ip_cksum = (uint16_t)nat_checksum_update32((uint32_t)ip_cksum, old_ip, new_ip);
    write_be16(pkt + 10u, ip_cksum);

    /* Rewrite L4 port and update L4 checksum incrementally */
    write_be16(pkt + port_off, new_port16);
    if (proto == NAT_PROTOCOL_TCP) {
        uint16_t tcp_cksum = read_be16(pkt + ihl + 16u);
        tcp_cksum = (uint16_t)nat_checksum_update32((uint32_t)tcp_cksum, old_ip, new_ip);
        tcp_cksum = (uint16_t)nat_checksum_update16((uint32_t)tcp_cksum, (uint32_t)old_port, (uint32_t)new_port16);
        write_be16(pkt + ihl + 16u, tcp_cksum);
    } else {
        /* UDP: preserve 0x0000 (checksum disabled) per xlate.h */
        uint16_t udp_cksum = read_be16(pkt + ihl + 6u);
        if (udp_cksum != 0u) {
            udp_cksum = (uint16_t)nat_checksum_update_udp32((uint32_t)udp_cksum, old_ip, new_ip);
            udp_cksum = (uint16_t)nat_checksum_update_udp16((uint32_t)udp_cksum, (uint32_t)old_port, (uint32_t)new_port16);
            write_be16(pkt + ihl + 6u, udp_cksum);
        }
    }

    return 1;
}

/*
 * Looks up a mapping for an IPv4 TCP/UDP packet, updates TCP state/counters,
 * and translates the packet headers in place.
 *
 * Returns mapping index (>= 0) on success, or negative NAT_XLATE_ERR_* code.
 */
WASM_EXPORT int32_t nat_translate_packet(uint32_t pkt_ptr,
                                         uint32_t pkt_len,
                                         uint32_t direction,
                                         uint32_t now) {
    const uint8_t *pkt = (const uint8_t *)(uintptr_t)pkt_ptr;
    uint32_t ihl;
    uint32_t proto;
    uint32_t src_ip;
    uint32_t dst_ip;
    uint32_t src_port;
    uint32_t dst_port;
    uint32_t tcp_flags = 0u;
    uint32_t idx;
    uint32_t new_ip;
    uint32_t new_port;
    int32_t rc;

    ensure_init();
    if (pkt_ptr == 0u || pkt_len < 20u) {
        return NAT_XLATE_ERR_INVALID_PKT;
    }
    if ((pkt[0] >> 4) != 4u) {
        return NAT_XLATE_ERR_INVALID_PKT;
    }
    ihl = (pkt[0] & 0x0Fu) << 2;
    if (ihl < 20u || pkt_len < ihl) {
        return NAT_XLATE_ERR_INVALID_PKT;
    }
    proto = pkt[9];
    if (proto == NAT_PROTOCOL_TCP) {
        if (pkt_len < ihl + 20u) {
            return NAT_XLATE_ERR_INVALID_PKT;
        }
        tcp_flags = pkt[ihl + 13u];
    } else if (proto == NAT_PROTOCOL_UDP) {
        if (pkt_len < ihl + 8u) {
            return NAT_XLATE_ERR_INVALID_PKT;
        }
    } else {
        return NAT_XLATE_ERR_UNSUPPORTED_PROTO;
    }

    src_ip = read_be32(pkt + 12u);
    dst_ip = read_be32(pkt + 16u);
    src_port = (uint32_t)read_be16(pkt + ihl + 0u);
    dst_port = (uint32_t)read_be16(pkt + ihl + 2u);

    if (direction == NAT_DIR_OUTBOUND) {
        idx = nat_mapping_lookup_outbound(proto, src_ip, src_port, dst_ip, dst_port);
        if (idx == NAT_INVALID_INDEX) {
            return NAT_XLATE_ERR_NO_MAPPING;
        }
        new_ip = g_mappings[idx].public_ip;
        new_port = (uint32_t)g_mappings[idx].public_port;
    } else {
        idx = nat_mapping_lookup_inbound(proto, dst_ip, dst_port, src_ip, src_port);
        if (idx == NAT_INVALID_INDEX) {
            return NAT_XLATE_ERR_NO_MAPPING;
        }
        new_ip = g_mappings[idx].private_ip;
        new_port = (uint32_t)g_mappings[idx].private_port;
    }

    rc = nat_rewrite_ipv4_packet(pkt_ptr, pkt_len, direction, new_ip, new_port);
    if (rc < 0) {
        return rc;
    }
    nat_mapping_touch(idx, now, tcp_flags, direction);
    return (int32_t)idx;
}
