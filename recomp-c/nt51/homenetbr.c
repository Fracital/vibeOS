/*
 * homenetbr.c - Windows XP SP1 HomeNet MAC Bridge subsystem (bridge.sys)
 *
 * Freestanding C->WASM port of real NT 5.1 bridge.sys components:
 *   - sys/brdgcach.h : Direct-mapped hit/miss cache (CACHE, CACHE_ENTRY,
 *                      CACHE_INDEX, BrdgProbeCache, BrdgUpdateCache)
 *   - sys/brdghash.h : Chained hash table (HASH_TABLE, HASH_TABLE_ENTRY)
 *   - sys/brdgtbl.h  : DEFAULT_MAX_TBL_AGE (300000 ms), BrdgTblReadTable
 *   - sys/brdgtbl.c  : NUM_HASH_BUCKETS (256), BrdgTblHashAddress,
 *                      BrdgTblNoteAddress, BrdgTblFindTargetAdapter
 *   - sys/brdgfwd.h  : Forwarding engine state, bridging toggle, statistics
 *                      (gStatTransmittedFrames, gStatIndicatedDroppedFrames,
 *                      gStatReceivedFrames, gStatReceivedBytes, etc.)
 *   - sys/brdgctl.h  : IOCTL dispatch and adapter change notifications
 *   - sys/bridge.h   : ETHERNET_HEADER_SIZE (14), MAX_PACKET_SIZE (1514),
 *                      BrdgDeltaSafe rollover-safe elapsed time helper
 *   - inc/bioctl.h   : PORT_STATE, BRIDGE_NOTIFICATION_TYPE, BRIDGE_IOCTL_*
 *
 * ABI rules:
 *   - All exported parameters use uint32_t (no signext i8 parameters).
 *   - Static buffers avoid overflowing the 64 KiB wasm32 stack.
 *   - Manual byte loops avoid emitting libc memcpy/memset imports.
 *   - 32-bit counters avoid 64-bit helpers (__multi3).
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 bridge.sys constants                                        */
/* ------------------------------------------------------------------ */

/* bridge.h / bioctl.h */
#define ETH_LENGTH_OF_ADDRESS      6u
#define ETHERNET_HEADER_SIZE       ((2u * ETH_LENGTH_OF_ADDRESS) + 2u) /* 14 */
#define MAX_PACKET_SIZE            1514u
#define BRIDGE_MAX_ADAPTERS        32u

/* brdgtbl.h / brdgtbl.c */
#define DEFAULT_MAX_TBL_AGE        (300u * 1000u)
#define NUM_HASH_BUCKETS           256u
#define MAC_TABLE_MAX_ENTRIES      256u
#define INVALID_INDEX              0xFFFFu
#define INVALID_ADAPT_ID           0xFFFFFFFFu

/* brdgcach.h: 2^shiftFactor entries (64 entries) */
#define CACHE_SHIFT_FACTOR         6u
#define CACHE_NUM_ENTRIES          (1u << CACHE_SHIFT_FACTOR)
#define CACHE_INDEX(k)             ((k) & ((1u << CACHE_SHIFT_FACTOR) - 1u))

/* bioctl.h: PORT_STATE */
#define PORT_STATE_DISABLED        0u
#define PORT_STATE_BLOCKING        1u
#define PORT_STATE_LISTENING       2u
#define PORT_STATE_LEARNING        3u
#define PORT_STATE_FORWARDING      4u

/* bioctl.h: BRIDGE_NOTIFICATION_TYPE */
#define BRDG_NOTIFY_ENUMERATE      0u
#define BRDG_NOTIFY_ADD_ADAPTER    1u
#define BRDG_NOTIFY_REMOVE_ADAPTER 2u
#define BRDG_NOTIFY_LINK_SPEED     3u
#define BRDG_NOTIFY_MEDIA_STATE    4u
#define BRDG_NOTIFY_ADAPTER_STATE  5u

/* bioctl.h: CTL_CODE(FILE_DEVICE_NETWORK=0x12, fn, METHOD_BUFFERED=0, 0) */
#define BRDG_CTL_CODE(fn)          ((0x12u << 16) | ((fn) << 2))
#define BRIDGE_IOCTL_REQUEST_NOTIFY           BRDG_CTL_CODE(0x800u)
#define BRIDGE_IOCTL_GET_ADAPTERS             BRDG_CTL_CODE(0x801u)
#define BRIDGE_IOCTL_GET_ADAPT_DEVICE_NAME    BRDG_CTL_CODE(0x802u)
#define BRIDGE_IOCTL_GET_ADAPT_FRIENDLY_NAME  BRDG_CTL_CODE(0x803u)
#define BRIDGE_IOCTL_GET_MAC_ADDRESS          BRDG_CTL_CODE(0x804u)
#define BRIDGE_IOCTL_GET_PACKET_STATS         BRDG_CTL_CODE(0x805u)
#define BRIDGE_IOCTL_GET_ADAPTER_PACKET_STATS BRDG_CTL_CODE(0x806u)
#define BRIDGE_IOCTL_GET_BUFFER_STATS         BRDG_CTL_CODE(0x807u)
#define BRIDGE_IOCTL_RETAIN_PACKETS           BRDG_CTL_CODE(0x808u)
#define BRIDGE_IOCTL_NO_RETAIN_PACKETS        BRDG_CTL_CODE(0x809u)
#define BRIDGE_IOCTL_GET_TABLE_ENTRIES        BRDG_CTL_CODE(0x80Au)
#define BRIDGE_IOCTL_GET_ADAPTER_STA_INFO     BRDG_CTL_CODE(0x80Bu)
#define BRIDGE_IOCTL_GET_GLOBAL_STA_INFO      BRDG_CTL_CODE(0x80Cu)

/* NTSTATUS return values used by BrdgCtlHandleIoDeviceControl */
#define STATUS_SUCCESS             0x00000000u
#define STATUS_BUFFER_OVERFLOW     0x80000005u
#define STATUS_INVALID_PARAMETER   0xC000000Du
#define STATUS_INVALID_DEV_REQ     0xC0000010u
#define STATUS_NOT_FOUND           0xC0000225u

/* Forwarding decision codes returned by homenetbr_fwd_decide */
#define FWD_DECISION_FORWARD_MASK  0x000000FFu
#define FWD_DECISION_FORWARD       0x10000000u
#define FWD_DECISION_FLOOD_LOCAL   0x20000000u
#define FWD_DECISION_STA_LOCAL     0x30000000u
#define FWD_DECISION_DROP_LEN      0x40000001u
#define FWD_DECISION_DROP_PORT     0x40000002u
#define FWD_DECISION_DROP_SAME     0x40000003u
#define FWD_DECISION_DROP_TARGET   0x40000004u
#define FWD_DECISION_DROP_LEARN    0x40000005u
#define FWD_DECISION_DROP_DISABLED 0x40000006u

/* Notification ring capacity */
#define NOTIFY_QUEUE_CAP           64u

/* Statistic IDs mapped to brdgfwd.h globals */
#define STAT_TX_FRAMES             0u
#define STAT_TX_ERROR_FRAMES       1u
#define STAT_TX_BYTES              2u
#define STAT_DIR_TX_FRAMES         3u
#define STAT_MC_TX_FRAMES          4u
#define STAT_BC_TX_FRAMES          5u
#define STAT_INDICATED_FRAMES      6u
#define STAT_INDICATED_DROPPED     7u
#define STAT_INDICATED_BYTES       8u
#define STAT_RX_FRAMES             9u
#define STAT_RX_BYTES              10u
#define STAT_RX_COPY_FRAMES        11u
#define STAT_RX_NOCOPY_FRAMES      12u

/* Static scratch buffer for JS callers */
#define WORK_BUF_SIZE              512u

/* ------------------------------------------------------------------ */
/* Static state structures                                            */
/* ------------------------------------------------------------------ */

/* brdgcach.h: CACHE_ENTRY */
typedef struct {
    uint32_t key;
    uint32_t data;
    uint32_t hits;
    uint32_t misses;
} cache_entry_t;

/* brdgtbl.c / brdghash.h: MAC_FWDTABLE_ENTRY */
typedef struct {
    uint16_t next;
    uint8_t  used;
    uint8_t  pad;
    uint32_t last_seen;
    uint8_t  key[ETH_LENGTH_OF_ADDRESS];
    uint16_t pad2;
    uint32_t adapt_id;
} mac_entry_t;

/* bridge.h: ADAPT subset */
typedef struct {
    uint8_t  active;
    uint8_t  media_connected;
    uint8_t  mac[ETH_LENGTH_OF_ADDRESS];
    uint32_t adapt_id;
    uint32_t state;
    uint32_t link_speed;
    uint32_t sent_frames;
    uint32_t sent_bytes;
    uint32_t sent_local_frames;
    uint32_t sent_local_bytes;
    uint32_t recv_frames;
    uint32_t recv_bytes;
} adapt_t;

/* bioctl.h: BRIDGE_NOTIFY_HEADER subset */
typedef struct {
    uint32_t notify_type;
    uint32_t adapt_id;
} notify_item_t;

static cache_entry_t g_cache_entries[CACHE_NUM_ENTRIES];
static uint32_t      g_cache_hits = 0u;
static uint32_t      g_cache_misses = 0u;

static uint16_t      g_hash_buckets[NUM_HASH_BUCKETS];
static mac_entry_t   g_mac_pool[MAC_TABLE_MAX_ENTRIES];
static uint32_t      g_mac_count = 0u;
static uint32_t      g_mac_timeout_ms = DEFAULT_MAX_TBL_AGE;

static adapt_t       g_adapters[BRIDGE_MAX_ADAPTERS];
static uint8_t       g_bridge_mac[ETH_LENGTH_OF_ADDRESS] = {
    0x02u, 0xBFu, 0x00u, 0x00u, 0x00u, 0x01u
};
static uint32_t      g_bridging_networks = 1u;
static uint32_t      g_retain_nic_packets = 0u;

/* brdgfwd.h global statistics (32-bit counters) */
static uint32_t g_stat_tx_frames = 0u;
static uint32_t g_stat_tx_error_frames = 0u;
static uint32_t g_stat_tx_bytes = 0u;
static uint32_t g_stat_dir_tx_frames = 0u;
static uint32_t g_stat_mc_tx_frames = 0u;
static uint32_t g_stat_bc_tx_frames = 0u;
static uint32_t g_stat_indicated_frames = 0u;
static uint32_t g_stat_indicated_dropped = 0u;
static uint32_t g_stat_indicated_bytes = 0u;
static uint32_t g_stat_rx_frames = 0u;
static uint32_t g_stat_rx_bytes = 0u;
static uint32_t g_stat_rx_copy_frames = 0u;
static uint32_t g_stat_rx_nocopy_frames = 0u;

static notify_item_t g_notify_q[NOTIFY_QUEUE_CAP];
static uint32_t      g_notify_head = 0u;
static uint32_t      g_notify_tail = 0u;

static uint8_t       g_work_buf[WORK_BUF_SIZE];

/* ------------------------------------------------------------------ */
/* Freestanding byte and helper routines                              */
/* ------------------------------------------------------------------ */

static void byte_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static void write_u32_le(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)(v & 0xFFu);
    dst[1] = (uint8_t)((v >> 8) & 0xFFu);
    dst[2] = (uint8_t)((v >> 16) & 0xFFu);
    dst[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t mac_equal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0u; i < ETH_LENGTH_OF_ADDRESS; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t is_multicast_mac(const uint8_t *mac) {
    return (uint32_t)(mac[0] & 1u);
}

static uint32_t is_broadcast_mac(const uint8_t *mac) {
    uint32_t i;
    for (i = 0u; i < ETH_LENGTH_OF_ADDRESS; i++) {
        if (mac[i] != 0xFFu) {
            return 0u;
        }
    }
    return 1u;
}

/* bridge.h: BrdgDeltaSafe rollover-safe elapsed time calculation */
static uint32_t brdg_delta_safe(uint32_t prev_time, uint32_t now_time) {
    if (now_time >= prev_time) {
        return now_time - prev_time;
    }
    return (0xFFFFFFFFu - prev_time) + now_time + 1u;
}

/* brdgtbl.c: BrdgTblHashAddress uses lower bits of byte #4 */
static uint32_t hash_mac_internal(const uint8_t *mac) {
    return ((uint32_t)mac[ETH_LENGTH_OF_ADDRESS - 2u]) & (NUM_HASH_BUCKETS - 1u);
}

static void push_notify(uint32_t notify_type, uint32_t adapt_id) {
    uint32_t next_tail = (g_notify_tail + 1u) & (NOTIFY_QUEUE_CAP - 1u);
    if (next_tail == g_notify_head) {
        g_notify_head = (g_notify_head + 1u) & (NOTIFY_QUEUE_CAP - 1u);
    }
    g_notify_q[g_notify_tail].notify_type = notify_type;
    g_notify_q[g_notify_tail].adapt_id = adapt_id;
    g_notify_tail = next_tail;
}

static int32_t find_adapt_slot(uint32_t adapt_id) {
    uint32_t i;
    for (i = 0u; i < BRIDGE_MAX_ADAPTERS; i++) {
        if (g_adapters[i].active && g_adapters[i].adapt_id == adapt_id) {
            return (int32_t)i;
        }
    }
    return -1;
}

static void clear_cache_internal(void) {
    uint32_t i;
    for (i = 0u; i < CACHE_NUM_ENTRIES; i++) {
        g_cache_entries[i].key = 0u;
        g_cache_entries[i].data = 0u;
        g_cache_entries[i].hits = 0u;
        g_cache_entries[i].misses = 0u;
    }
    g_cache_hits = 0u;
    g_cache_misses = 0u;
}

static void scrub_all_internal(void) {
    uint32_t i;
    for (i = 0u; i < NUM_HASH_BUCKETS; i++) {
        g_hash_buckets[i] = INVALID_INDEX;
    }
    for (i = 0u; i < MAC_TABLE_MAX_ENTRIES; i++) {
        g_mac_pool[i].next = INVALID_INDEX;
        g_mac_pool[i].used = 0u;
        g_mac_pool[i].pad = 0u;
        g_mac_pool[i].last_seen = 0u;
        byte_zero(g_mac_pool[i].key, ETH_LENGTH_OF_ADDRESS);
        g_mac_pool[i].pad2 = 0u;
        g_mac_pool[i].adapt_id = INVALID_ADAPT_ID;
    }
    g_mac_count = 0u;
}

static void scrub_adapter_internal(uint32_t adapt_id) {
    uint32_t b;
    for (b = 0u; b < NUM_HASH_BUCKETS; b++) {
        uint16_t cur = g_hash_buckets[b];
        uint16_t prev = INVALID_INDEX;
        while (cur != INVALID_INDEX) {
            uint16_t nxt = g_mac_pool[cur].next;
            if (g_mac_pool[cur].adapt_id == adapt_id) {
                if (prev == INVALID_INDEX) {
                    g_hash_buckets[b] = nxt;
                } else {
                    g_mac_pool[prev].next = nxt;
                }
                g_mac_pool[cur].used = 0u;
                g_mac_pool[cur].next = INVALID_INDEX;
                if (g_mac_count > 0u) {
                    g_mac_count--;
                }
            } else {
                prev = cur;
            }
            cur = nxt;
        }
    }
}

static void note_addr_internal(const uint8_t *mac, uint32_t adapt_id, uint32_t now_ms) {
    uint32_t bucket;
    uint16_t cur;
    uint32_t i;
    uint16_t free_idx = INVALID_INDEX;
    uint16_t oldest_idx = 0u;
    uint32_t oldest_age = 0u;

    /* brdgtbl.c: Refuse to record non-unicast addresses */
    if (is_multicast_mac(mac)) {
        return;
    }

    bucket = hash_mac_internal(mac);
    cur = g_hash_buckets[bucket];
    while (cur != INVALID_INDEX) {
        if (mac_equal(g_mac_pool[cur].key, mac)) {
            g_mac_pool[cur].adapt_id = adapt_id;
            g_mac_pool[cur].last_seen = now_ms;
            return;
        }
        cur = g_mac_pool[cur].next;
    }

    for (i = 0u; i < MAC_TABLE_MAX_ENTRIES; i++) {
        if (!g_mac_pool[i].used) {
            free_idx = (uint16_t)i;
            break;
        }
        uint32_t age = brdg_delta_safe(g_mac_pool[i].last_seen, now_ms);
        if (age >= oldest_age) {
            oldest_age = age;
            oldest_idx = (uint16_t)i;
        }
    }

    if (free_idx == INVALID_INDEX) {
        /* Evict oldest entry from its bucket before reusing slot */
        uint32_t ob = hash_mac_internal(g_mac_pool[oldest_idx].key);
        uint16_t oc = g_hash_buckets[ob];
        uint16_t op = INVALID_INDEX;
        while (oc != INVALID_INDEX) {
            if (oc == oldest_idx) {
                if (op == INVALID_INDEX) {
                    g_hash_buckets[ob] = g_mac_pool[oc].next;
                } else {
                    g_mac_pool[op].next = g_mac_pool[oc].next;
                }
                break;
            }
            op = oc;
            oc = g_mac_pool[oc].next;
        }
        free_idx = oldest_idx;
        if (g_mac_count > 0u) {
            g_mac_count--;
        }
    }

    g_mac_pool[free_idx].used = 1u;
    g_mac_pool[free_idx].last_seen = now_ms;
    byte_copy(g_mac_pool[free_idx].key, mac, ETH_LENGTH_OF_ADDRESS);
    g_mac_pool[free_idx].adapt_id = adapt_id;
    g_mac_pool[free_idx].next = g_hash_buckets[bucket];
    g_hash_buckets[bucket] = free_idx;
    g_mac_count++;
}

static uint32_t find_target_internal(const uint8_t *mac, uint32_t now_ms) {
    uint32_t bucket = hash_mac_internal(mac);
    uint16_t cur = g_hash_buckets[bucket];
    uint16_t prev = INVALID_INDEX;

    while (cur != INVALID_INDEX) {
        uint16_t nxt = g_mac_pool[cur].next;
        uint32_t age = brdg_delta_safe(g_mac_pool[cur].last_seen, now_ms);
        if (age > g_mac_timeout_ms) {
            /* Expired entry: unlink lazily */
            if (prev == INVALID_INDEX) {
                g_hash_buckets[bucket] = nxt;
            } else {
                g_mac_pool[prev].next = nxt;
            }
            g_mac_pool[cur].used = 0u;
            g_mac_pool[cur].next = INVALID_INDEX;
            if (g_mac_count > 0u) {
                g_mac_count--;
            }
            cur = nxt;
            continue;
        }
        if (mac_equal(g_mac_pool[cur].key, mac)) {
            return g_mac_pool[cur].adapt_id;
        }
        prev = cur;
        cur = nxt;
    }
    return INVALID_ADAPT_ID;
}

static uint32_t is_sta_group_internal(const uint8_t *mac) {
    /* bridge.h: IEEE reserved 01:80:C2:00:00:0x (never relayed) */
    if (mac[0] == 0x01u && mac[1] == 0x80u && mac[2] == 0xC2u &&
        mac[3] == 0x00u && mac[4] == 0x00u && (mac[5] & 0xF0u) == 0x00u) {
        return 1u;
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* Exported WASM API                                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t homenetbr_get_work_buf(void) {
    return (uint32_t)(uintptr_t)g_work_buf;
}

WASM_EXPORT void homenetbr_reset(void) {
    uint32_t i;
    clear_cache_internal();
    scrub_all_internal();
    g_mac_timeout_ms = DEFAULT_MAX_TBL_AGE;
    g_bridging_networks = 1u;
    g_retain_nic_packets = 0u;

    for (i = 0u; i < BRIDGE_MAX_ADAPTERS; i++) {
        g_adapters[i].active = 0u;
        g_adapters[i].media_connected = 0u;
        byte_zero(g_adapters[i].mac, ETH_LENGTH_OF_ADDRESS);
        g_adapters[i].adapt_id = INVALID_ADAPT_ID;
        g_adapters[i].state = PORT_STATE_DISABLED;
        g_adapters[i].link_speed = 0u;
        g_adapters[i].sent_frames = 0u;
        g_adapters[i].sent_bytes = 0u;
        g_adapters[i].sent_local_frames = 0u;
        g_adapters[i].sent_local_bytes = 0u;
        g_adapters[i].recv_frames = 0u;
        g_adapters[i].recv_bytes = 0u;
    }

    g_stat_tx_frames = 0u;
    g_stat_tx_error_frames = 0u;
    g_stat_tx_bytes = 0u;
    g_stat_dir_tx_frames = 0u;
    g_stat_mc_tx_frames = 0u;
    g_stat_bc_tx_frames = 0u;
    g_stat_indicated_frames = 0u;
    g_stat_indicated_dropped = 0u;
    g_stat_indicated_bytes = 0u;
    g_stat_rx_frames = 0u;
    g_stat_rx_bytes = 0u;
    g_stat_rx_copy_frames = 0u;
    g_stat_rx_nocopy_frames = 0u;

    g_notify_head = 0u;
    g_notify_tail = 0u;
}

/* --- brdgcach.h direct-mapped cache --- */

WASM_EXPORT void homenetbr_cache_clear(void) {
    clear_cache_internal();
}

WASM_EXPORT uint32_t homenetbr_cache_probe(uint32_t key) {
    uint32_t idx = CACHE_INDEX(key);
    cache_entry_t *e = &g_cache_entries[idx];
    if (e->key == key) {
        e->hits++;
        g_cache_hits++;
        return e->data;
    }
    e->misses++;
    g_cache_misses++;
    return 0u;
}

WASM_EXPORT uint32_t homenetbr_cache_update(uint32_t key, uint32_t data) {
    uint32_t idx = CACHE_INDEX(key);
    cache_entry_t *e = &g_cache_entries[idx];
    if (e->key != key && e->hits < e->misses) {
        e->key = key;
        e->data = data;
        e->hits = 0u;
        e->misses = 0u;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t homenetbr_cache_get_hits(void) {
    return g_cache_hits;
}

WASM_EXPORT uint32_t homenetbr_cache_get_misses(void) {
    return g_cache_misses;
}

/* --- brdgtbl.h / brdgtbl.c MAC forwarding hash table --- */

WASM_EXPORT uint32_t homenetbr_tbl_hash_mac(uint32_t mac_ptr) {
    if (mac_ptr == 0u) {
        return 0u;
    }
    return hash_mac_internal((const uint8_t *)(uintptr_t)mac_ptr);
}

WASM_EXPORT void homenetbr_tbl_set_timeout(uint32_t timeout_ms) {
    g_mac_timeout_ms = timeout_ms;
}

WASM_EXPORT void homenetbr_tbl_revert_timeout(void) {
    g_mac_timeout_ms = DEFAULT_MAX_TBL_AGE;
}

WASM_EXPORT uint32_t homenetbr_tbl_get_timeout(void) {
    return g_mac_timeout_ms;
}

WASM_EXPORT void homenetbr_tbl_note_addr(uint32_t mac_ptr, uint32_t adapt_id, uint32_t now_ms) {
    if (mac_ptr == 0u) {
        return;
    }
    note_addr_internal((const uint8_t *)(uintptr_t)mac_ptr, adapt_id, now_ms);
}

WASM_EXPORT uint32_t homenetbr_tbl_find_target(uint32_t mac_ptr, uint32_t now_ms) {
    if (mac_ptr == 0u) {
        return INVALID_ADAPT_ID;
    }
    return find_target_internal((const uint8_t *)(uintptr_t)mac_ptr, now_ms);
}

WASM_EXPORT uint32_t homenetbr_tbl_expire(uint32_t now_ms) {
    uint32_t b;
    uint32_t removed = 0u;
    for (b = 0u; b < NUM_HASH_BUCKETS; b++) {
        uint16_t cur = g_hash_buckets[b];
        uint16_t prev = INVALID_INDEX;
        while (cur != INVALID_INDEX) {
            uint16_t nxt = g_mac_pool[cur].next;
            uint32_t age = brdg_delta_safe(g_mac_pool[cur].last_seen, now_ms);
            if (age > g_mac_timeout_ms) {
                if (prev == INVALID_INDEX) {
                    g_hash_buckets[b] = nxt;
                } else {
                    g_mac_pool[prev].next = nxt;
                }
                g_mac_pool[cur].used = 0u;
                g_mac_pool[cur].next = INVALID_INDEX;
                if (g_mac_count > 0u) {
                    g_mac_count--;
                }
                removed++;
            } else {
                prev = cur;
            }
            cur = nxt;
        }
    }
    return removed;
}

WASM_EXPORT void homenetbr_tbl_scrub_adapter(uint32_t adapt_id) {
    scrub_adapter_internal(adapt_id);
}

WASM_EXPORT void homenetbr_tbl_scrub_all(void) {
    scrub_all_internal();
}

WASM_EXPORT uint32_t homenetbr_tbl_count(void) {
    return g_mac_count;
}

WASM_EXPORT uint32_t homenetbr_tbl_read_adapter(uint32_t adapt_id, uint32_t out_ptr, uint32_t buf_len) {
    uint32_t required = 0u;
    uint32_t written = 0u;
    uint32_t b;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;

    for (b = 0u; b < NUM_HASH_BUCKETS; b++) {
        uint16_t cur = g_hash_buckets[b];
        while (cur != INVALID_INDEX) {
            if (g_mac_pool[cur].adapt_id == adapt_id) {
                if (out_ptr != 0u && written + ETH_LENGTH_OF_ADDRESS <= buf_len) {
                    byte_copy(out + written, g_mac_pool[cur].key, ETH_LENGTH_OF_ADDRESS);
                    written += ETH_LENGTH_OF_ADDRESS;
                }
                required += ETH_LENGTH_OF_ADDRESS;
            }
            cur = g_mac_pool[cur].next;
        }
    }
    return required;
}

/* --- brdgfwd.h adapter management and forwarding engine --- */

WASM_EXPORT uint32_t homenetbr_adapter_add(
    uint32_t adapt_id,
    uint32_t mac_ptr,
    uint32_t media_connected,
    uint32_t link_speed,
    uint32_t state
) {
    uint32_t i;
    int32_t slot = find_adapt_slot(adapt_id);
    if (slot < 0) {
        for (i = 0u; i < BRIDGE_MAX_ADAPTERS; i++) {
            if (!g_adapters[i].active) {
                slot = (int32_t)i;
                break;
            }
        }
    }
    if (slot < 0 || state > PORT_STATE_FORWARDING) {
        return STATUS_INVALID_PARAMETER;
    }

    g_adapters[slot].active = 1u;
    g_adapters[slot].adapt_id = adapt_id;
    g_adapters[slot].media_connected = media_connected ? 1u : 0u;
    g_adapters[slot].link_speed = link_speed;
    g_adapters[slot].state = state;
    if (mac_ptr != 0u) {
        byte_copy(g_adapters[slot].mac, (const uint8_t *)(uintptr_t)mac_ptr, ETH_LENGTH_OF_ADDRESS);
    } else {
        byte_zero(g_adapters[slot].mac, ETH_LENGTH_OF_ADDRESS);
    }
    g_adapters[slot].sent_frames = 0u;
    g_adapters[slot].sent_bytes = 0u;
    g_adapters[slot].sent_local_frames = 0u;
    g_adapters[slot].sent_local_bytes = 0u;
    g_adapters[slot].recv_frames = 0u;
    g_adapters[slot].recv_bytes = 0u;
    push_notify(BRDG_NOTIFY_ADD_ADAPTER, adapt_id);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t homenetbr_adapter_remove(uint32_t adapt_id) {
    int32_t slot = find_adapt_slot(adapt_id);
    if (slot < 0) {
        return STATUS_NOT_FOUND;
    }
    scrub_adapter_internal(adapt_id);
    g_adapters[slot].active = 0u;
    g_adapters[slot].state = PORT_STATE_DISABLED;
    push_notify(BRDG_NOTIFY_REMOVE_ADAPTER, adapt_id);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t homenetbr_adapter_set_state(uint32_t adapt_id, uint32_t state) {
    int32_t slot = find_adapt_slot(adapt_id);
    if (slot < 0 || state > PORT_STATE_FORWARDING) {
        return STATUS_INVALID_PARAMETER;
    }
    g_adapters[slot].state = state;
    if (state == PORT_STATE_DISABLED || state == PORT_STATE_BLOCKING || state == PORT_STATE_LISTENING) {
        scrub_adapter_internal(adapt_id);
    }
    push_notify(BRDG_NOTIFY_ADAPTER_STATE, adapt_id);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t homenetbr_adapter_get_state(uint32_t adapt_id) {
    int32_t slot = find_adapt_slot(adapt_id);
    if (slot < 0) {
        return INVALID_ADAPT_ID;
    }
    return g_adapters[slot].state;
}

WASM_EXPORT void homenetbr_fwd_set_bridging(uint32_t enabled) {
    g_bridging_networks = enabled ? 1u : 0u;
}

WASM_EXPORT uint32_t homenetbr_fwd_is_bridging(void) {
    return g_bridging_networks;
}

WASM_EXPORT uint32_t homenetbr_fwd_is_sta_group(uint32_t mac_ptr) {
    if (mac_ptr == 0u) {
        return 0u;
    }
    return is_sta_group_internal((const uint8_t *)(uintptr_t)mac_ptr);
}

WASM_EXPORT uint32_t homenetbr_fwd_decide(
    uint32_t src_adapt_id,
    uint32_t dst_mac_ptr,
    uint32_t src_mac_ptr,
    uint32_t frame_len,
    uint32_t now_ms
) {
    int32_t src_slot = find_adapt_slot(src_adapt_id);
    const uint8_t *dst_mac = (const uint8_t *)(uintptr_t)dst_mac_ptr;
    const uint8_t *src_mac = (const uint8_t *)(uintptr_t)src_mac_ptr;
    uint32_t dst_adapt_id;
    int32_t dst_slot;

    if (dst_mac_ptr == 0u || src_mac_ptr == 0u ||
        frame_len < ETHERNET_HEADER_SIZE || frame_len > MAX_PACKET_SIZE) {
        g_stat_indicated_dropped++;
        return FWD_DECISION_DROP_LEN;
    }
    if (src_slot < 0 || !g_adapters[src_slot].media_connected) {
        g_stat_indicated_dropped++;
        return FWD_DECISION_DROP_PORT;
    }

    g_stat_rx_frames++;
    g_stat_rx_bytes += frame_len;
    if (g_retain_nic_packets) {
        g_stat_rx_nocopy_frames++;
    } else {
        g_stat_rx_copy_frames++;
    }
    g_adapters[src_slot].recv_frames++;
    g_adapters[src_slot].recv_bytes += frame_len;

    if (g_adapters[src_slot].state == PORT_STATE_DISABLED ||
        g_adapters[src_slot].state == PORT_STATE_BLOCKING ||
        g_adapters[src_slot].state == PORT_STATE_LISTENING) {
        g_stat_indicated_dropped++;
        return FWD_DECISION_DROP_PORT;
    }

    /* STA reserved group frames are never relayed by the bridge */
    if (is_sta_group_internal(dst_mac)) {
        g_stat_indicated_frames++;
        g_stat_indicated_bytes += frame_len;
        return FWD_DECISION_STA_LOCAL;
    }

    /* Learning and Forwarding ports update the forwarding table */
    note_addr_internal(src_mac, src_adapt_id, now_ms);

    if (g_adapters[src_slot].state == PORT_STATE_LEARNING) {
        return FWD_DECISION_DROP_LEARN;
    }

    if (!g_bridging_networks) {
        g_stat_indicated_frames++;
        g_stat_indicated_bytes += frame_len;
        return FWD_DECISION_DROP_DISABLED;
    }

    if (is_broadcast_mac(dst_mac)) {
        g_stat_tx_frames++;
        g_stat_tx_bytes += frame_len;
        g_stat_bc_tx_frames++;
        g_stat_indicated_frames++;
        g_stat_indicated_bytes += frame_len;
        return FWD_DECISION_FLOOD_LOCAL;
    }

    if (is_multicast_mac(dst_mac)) {
        g_stat_tx_frames++;
        g_stat_tx_bytes += frame_len;
        g_stat_mc_tx_frames++;
        g_stat_indicated_frames++;
        g_stat_indicated_bytes += frame_len;
        return FWD_DECISION_FLOOD_LOCAL;
    }

    dst_adapt_id = find_target_internal(dst_mac, now_ms);
    if (dst_adapt_id == INVALID_ADAPT_ID) {
        g_stat_tx_frames++;
        g_stat_tx_bytes += frame_len;
        g_stat_dir_tx_frames++;
        g_stat_indicated_frames++;
        g_stat_indicated_bytes += frame_len;
        return FWD_DECISION_FLOOD_LOCAL;
    }

    if (dst_adapt_id == src_adapt_id) {
        g_stat_indicated_dropped++;
        return FWD_DECISION_DROP_SAME;
    }

    dst_slot = find_adapt_slot(dst_adapt_id);
    if (dst_slot < 0 || !g_adapters[dst_slot].media_connected ||
        g_adapters[dst_slot].state != PORT_STATE_FORWARDING) {
        g_stat_indicated_dropped++;
        return FWD_DECISION_DROP_TARGET;
    }

    g_stat_tx_frames++;
    g_stat_tx_bytes += frame_len;
    g_stat_dir_tx_frames++;
    g_adapters[dst_slot].sent_frames++;
    g_adapters[dst_slot].sent_bytes += frame_len;
    return FWD_DECISION_FORWARD | (dst_adapt_id & FWD_DECISION_FORWARD_MASK);
}

WASM_EXPORT uint32_t homenetbr_stats_get(uint32_t stat_id) {
    switch (stat_id) {
        case STAT_TX_FRAMES:         return g_stat_tx_frames;
        case STAT_TX_ERROR_FRAMES:   return g_stat_tx_error_frames;
        case STAT_TX_BYTES:          return g_stat_tx_bytes;
        case STAT_DIR_TX_FRAMES:     return g_stat_dir_tx_frames;
        case STAT_MC_TX_FRAMES:      return g_stat_mc_tx_frames;
        case STAT_BC_TX_FRAMES:      return g_stat_bc_tx_frames;
        case STAT_INDICATED_FRAMES:  return g_stat_indicated_frames;
        case STAT_INDICATED_DROPPED: return g_stat_indicated_dropped;
        case STAT_INDICATED_BYTES:   return g_stat_indicated_bytes;
        case STAT_RX_FRAMES:         return g_stat_rx_frames;
        case STAT_RX_BYTES:          return g_stat_rx_bytes;
        case STAT_RX_COPY_FRAMES:    return g_stat_rx_copy_frames;
        case STAT_RX_NOCOPY_FRAMES:  return g_stat_rx_nocopy_frames;
        default:                     return 0u;
    }
}

/* --- brdgctl.h IOCTL dispatch and notification queue --- */

WASM_EXPORT uint32_t homenetbr_ctl_ioctl(
    uint32_t ioctl_code,
    uint32_t adapt_id,
    uint32_t out_ptr,
    uint32_t out_len
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t i;

    switch (ioctl_code) {
        case BRIDGE_IOCTL_GET_ADAPTERS:
            for (i = 0u; i < BRIDGE_MAX_ADAPTERS; i++) {
                if (g_adapters[i].active) {
                    push_notify(BRDG_NOTIFY_ENUMERATE, g_adapters[i].adapt_id);
                }
            }
            return STATUS_SUCCESS;

        case BRIDGE_IOCTL_GET_MAC_ADDRESS:
            if (out_ptr == 0u || out_len < ETH_LENGTH_OF_ADDRESS) {
                return STATUS_BUFFER_OVERFLOW;
            }
            byte_copy(out, g_bridge_mac, ETH_LENGTH_OF_ADDRESS);
            return STATUS_SUCCESS;

        case BRIDGE_IOCTL_GET_PACKET_STATS:
            if (out_ptr == 0u || out_len < 52u) {
                return STATUS_BUFFER_OVERFLOW;
            }
            write_u32_le(out + 0u,  g_stat_tx_frames);
            write_u32_le(out + 4u,  g_stat_tx_error_frames);
            write_u32_le(out + 8u,  g_stat_tx_bytes);
            write_u32_le(out + 12u, g_stat_dir_tx_frames);
            write_u32_le(out + 16u, g_stat_mc_tx_frames);
            write_u32_le(out + 20u, g_stat_bc_tx_frames);
            write_u32_le(out + 24u, g_stat_indicated_frames);
            write_u32_le(out + 28u, g_stat_indicated_dropped);
            write_u32_le(out + 32u, g_stat_indicated_bytes);
            write_u32_le(out + 36u, g_stat_rx_frames);
            write_u32_le(out + 40u, g_stat_rx_bytes);
            write_u32_le(out + 44u, g_stat_rx_copy_frames);
            write_u32_le(out + 48u, g_stat_rx_nocopy_frames);
            return STATUS_SUCCESS;

        case BRIDGE_IOCTL_GET_ADAPTER_PACKET_STATS: {
            int32_t slot = find_adapt_slot(adapt_id);
            if (slot < 0) {
                return STATUS_NOT_FOUND;
            }
            if (out_ptr == 0u || out_len < 24u) {
                return STATUS_BUFFER_OVERFLOW;
            }
            write_u32_le(out + 0u,  g_adapters[slot].sent_frames);
            write_u32_le(out + 4u,  g_adapters[slot].sent_bytes);
            write_u32_le(out + 8u,  g_adapters[slot].sent_local_frames);
            write_u32_le(out + 12u, g_adapters[slot].sent_local_bytes);
            write_u32_le(out + 16u, g_adapters[slot].recv_frames);
            write_u32_le(out + 20u, g_adapters[slot].recv_bytes);
            return STATUS_SUCCESS;
        }

        case BRIDGE_IOCTL_RETAIN_PACKETS:
            g_retain_nic_packets = 1u;
            return STATUS_SUCCESS;

        case BRIDGE_IOCTL_NO_RETAIN_PACKETS:
            g_retain_nic_packets = 0u;
            return STATUS_SUCCESS;

        case BRIDGE_IOCTL_GET_TABLE_ENTRIES: {
            uint32_t req = homenetbr_tbl_read_adapter(adapt_id, out_ptr, out_len);
            if (req > out_len) {
                return STATUS_BUFFER_OVERFLOW;
            }
            return STATUS_SUCCESS;
        }

        default:
            return STATUS_INVALID_DEV_REQ;
    }
}

WASM_EXPORT uint32_t homenetbr_ctl_pop_notify(uint32_t out_ptr, uint32_t out_len) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (g_notify_head == g_notify_tail) {
        return 0u;
    }
    if (out_ptr == 0u || out_len < 8u) {
        return 0u;
    }
    write_u32_le(out + 0u, g_notify_q[g_notify_head].notify_type);
    write_u32_le(out + 4u, g_notify_q[g_notify_head].adapt_id);
    g_notify_head = (g_notify_head + 1u) & (NOTIFY_QUEUE_CAP - 1u);
    return 1u;
}
