/*
 * NT 5.1 SRV heap manager, byte-range lock, and timer helpers.
 * Freestanding C to WASM port of algorithms and constants from:
 *   base/fs/srv/heapmgr.c
 *   base/fs/srv/blklock.c
 *   base/fs/srv/blktimer.c
 *   base/fs/srv/srvblock.h
 *   base/fs/srv/srvconst.h
 *
 * Plain freestanding C: no libc, no 64-bit multiplies, no struct copies
 * or bulk zeroing that emit memcpy/memset, all large state static.
 */

#include <stdint.h>

/* --------------------------------------------------------------------------
 * Real NT 5.1 SRV constants (base/fs/srv/srvblock.h, srvconst.h, heapmgr.c)
 * -------------------------------------------------------------------------- */

#define SRV_BLOCK_TYPE_GARBAGE              0x00u
#define SRV_BLOCK_TYPE_BUFFER               0x01u
#define SRV_BLOCK_TYPE_CONNECTION           0x02u
#define SRV_BLOCK_TYPE_ENDPOINT             0x03u
#define SRV_BLOCK_TYPE_LFCB                 0x04u
#define SRV_BLOCK_TYPE_MFCB                 0x05u
#define SRV_BLOCK_TYPE_RFCB                 0x06u
#define SRV_BLOCK_TYPE_SEARCH               0x07u
#define SRV_BLOCK_TYPE_SEARCH_CORE          0x08u
#define SRV_BLOCK_TYPE_BYTE_RANGE_LOCK      0x09u
#define SRV_BLOCK_TYPE_SESSION              0x0Au
#define SRV_BLOCK_TYPE_SHARE                0x0Bu
#define SRV_BLOCK_TYPE_TRANSACTION          0x0Cu
#define SRV_BLOCK_TYPE_TREE_CONNECT         0x0Du
#define SRV_BLOCK_TYPE_WAIT_OPLOCK_BREAK    0x0Eu
#define SRV_BLOCK_TYPE_COMM_DEVICE          0x0Fu
#define SRV_BLOCK_TYPE_WORK_CTX_INITIAL     0x10u
#define SRV_BLOCK_TYPE_WORK_CTX_NORMAL      0x11u
#define SRV_BLOCK_TYPE_WORK_CTX_RAW         0x12u
#define SRV_BLOCK_TYPE_WORK_CTX_SPECIAL     0x13u
#define SRV_BLOCK_TYPE_CACHED_DIRECTORY     0x14u
#define SRV_BLOCK_TYPE_DATA_BUFFER          0x15u
#define SRV_BLOCK_TYPE_TABLE                0x16u
#define SRV_BLOCK_TYPE_NONPAGED_HEADER      0x17u
#define SRV_BLOCK_TYPE_PAGED_CONNECTION     0x18u
#define SRV_BLOCK_TYPE_PAGED_RFCB           0x19u
#define SRV_BLOCK_TYPE_NONPAGED_MFCB        0x1Au
#define SRV_BLOCK_TYPE_TIMER                0x1Bu
#define SRV_BLOCK_TYPE_ADMIN_CHECK          0x1Cu
#define SRV_BLOCK_TYPE_WORK_QUEUE           0x1Du
#define SRV_BLOCK_TYPE_DFS                  0x1Eu
#define SRV_BLOCK_TYPE_LARGE_READ_X         0x1Fu
#define SRV_BLOCK_TYPE_ADAPTER_STATUS       0x20u
#define SRV_BLOCK_TYPE_SHARE_REMARK         0x21u
#define SRV_BLOCK_TYPE_SHARE_SD             0x22u
#define SRV_BLOCK_TYPE_VOLUME_INFO          0x23u
#define SRV_BLOCK_TYPE_FS_NAME              0x24u
#define SRV_BLOCK_TYPE_NAME_INFO            0x25u
#define SRV_BLOCK_TYPE_DIR_INFO             0x26u
#define SRV_BLOCK_TYPE_DIR_CACHE            0x27u
#define SRV_BLOCK_TYPE_MISC                 0x28u
#define SRV_BLOCK_TYPE_SNAPSHOT             0x29u
#define SRV_BLOCK_TYPE_PERSISTENT_STATE     0x2Au
#define SRV_BLOCK_TYPE_PERSISTENT_BITMAP    0x2Bu
#define SRV_BLOCK_TYPE_PERSIST_SHARE_STATE  0x2Cu
#define SRV_BLOCK_TYPE_MAX                  0x2Du

/* base/fs/srv/srvblock.h:111-118 */
#define SRV_BLOCK_STATE_DEAD                0x00u
#define SRV_BLOCK_STATE_INITIALIZING        0x01u
#define SRV_BLOCK_STATE_ACTIVE              0x02u
#define SRV_BLOCK_STATE_CLOSING             0x03u
#define SRV_BLOCK_STATE_MAX                 0x04u

/* base/fs/srv/srvconst.h:67,76 */
#define SRV_LOOK_ASIDE_MAX_ELEMENTS         4u
#define SRV_LOOK_ASIDE_SWITCHOVER           32u

/* base/fs/srv/heapmgr.c:21, 314, 513 */
#define SRV_LOW_PRIORITY_RETRY_TIME_MS      15u
#define SRV_LOW_PRIORITY_THRESHOLD          (2u * 4096u)

/* Pool classes */
#define SRV_POOL_NONPAGED                   0u
#define SRV_POOL_PAGED                      1u
#define SRV_POOL_COUNT                      2u

/* Static table capacities */
#define SRV_MAX_POOL_SLOTS                  128u
#define SRV_MAX_BYTE_LOCKS                  64u
#define SRV_MAX_TIMERS                      32u

/* Default limits when reset is passed 0 */
#define SRV_DEFAULT_MAX_NONPAGED            (1024u * 1024u)
#define SRV_DEFAULT_MAX_PAGED               (2u * 1024u * 1024u)
#define SRV_DEFAULT_LOOKASIDE_MAX           4096u

/* Synthetic block sizes for pool accounting */
#define SRV_BYTELOCK_SIZE                   48u
#define SRV_TIMER_SIZE                      128u

/* Pool stat selector IDs for srvlock_get_pool_stat */
#define SRV_PSTAT_CURRENT_USAGE             0u
#define SRV_PSTAT_PEAK_USAGE                1u
#define SRV_PSTAT_MAX_USAGE                 2u
#define SRV_PSTAT_FAILURES                  3u
#define SRV_PSTAT_LIMIT_HIT_COUNT           4u
#define SRV_PSTAT_LOOKASIDE_HIT             5u
#define SRV_PSTAT_LOOKASIDE_MISS            6u
#define SRV_PSTAT_LOW_PRIORITY_COUNT        7u
#define SRV_PSTAT_ALLOC_COUNT               8u
#define SRV_PSTAT_FREE_COUNT                9u

/* Global stat selector IDs for srvlock_get_stat */
#define SRV_STAT_ACTIVE_LOCKS               0u
#define SRV_STAT_LOCK_CONFLICTS             1u
#define SRV_STAT_LOCK_ALLOCS                2u
#define SRV_STAT_LOCK_CLOSES                3u
#define SRV_STAT_LOCK_FREES                 4u
#define SRV_STAT_ACTIVE_TIMERS              5u
#define SRV_STAT_ARMED_TIMERS               6u
#define SRV_STAT_FIRED_TIMERS               7u
#define SRV_STAT_CANCELLED_TIMERS           8u
#define SRV_STAT_TIMER_FREELIST_DEPTH       9u
#define SRV_STAT_TICK_MS                    10u
#define SRV_STAT_RETRY_TIME_MS              11u

/* Timer state values */
#define SRV_TIMER_STATE_FREE                0u
#define SRV_TIMER_STATE_ALLOCATED           1u
#define SRV_TIMER_STATE_ARMED               2u
#define SRV_TIMER_STATE_FIRED               3u
#define SRV_TIMER_STATE_CANCELLED           4u

/* Pack 4 ASCII chars in NT little-endian pool tag order (e.g. 'fbSL') */
#define NT_TAG(a, b, c, d) \
    (((uint32_t)(uint8_t)(a)) | \
     ((uint32_t)(uint8_t)(b) << 8) | \
     ((uint32_t)(uint8_t)(c) << 16) | \
     ((uint32_t)(uint8_t)(d) << 24))

/* base/fs/srv/heapmgr.c:30-77 SrvPoolTags[BlockTypeMax - 1] */
static const uint32_t srv_pool_tags[SRV_BLOCK_TYPE_MAX - 1u] = {
    NT_TAG('L', 'S', 'b', 'f'), /* BlockTypeBuffer              'fbSL' */
    NT_TAG('L', 'S', 'c', 'n'), /* BlockTypeConnection          'ncSL' */
    NT_TAG('L', 'S', 'e', 'p'), /* BlockTypeEndpoint            'peSL' */
    NT_TAG('L', 'S', 'l', 'f'), /* BlockTypeLfcb                'flSL' */
    NT_TAG('L', 'S', 'm', 'f'), /* BlockTypeMfcb                'fmSL' */
    NT_TAG('L', 'S', 'r', 'f'), /* BlockTypeRfcb                'frSL' */
    NT_TAG('L', 'S', 's', 'r'), /* BlockTypeSearch              'rsSL' */
    NT_TAG('L', 'S', 's', 'c'), /* BlockTypeSearchCore          'csSL' */
    NT_TAG('L', 'S', 'b', 'l'), /* BlockTypeByteRangeLock       'lbSL' */
    NT_TAG('L', 'S', 's', 's'), /* BlockTypeSession             'ssSL' */
    NT_TAG('L', 'S', 's', 'h'), /* BlockTypeShare               'hsSL' */
    NT_TAG('L', 'S', 't', 'r'), /* BlockTypeTransaction         'rtSL' */
    NT_TAG('L', 'S', 't', 'c'), /* BlockTypeTreeConnect         'ctSL' */
    NT_TAG('L', 'S', 'o', 'p'), /* BlockTypeOplockBreak         'poSL' */
    NT_TAG('L', 'S', 'c', 'd'), /* BlockTypeCommDevice          'dcSL' */
    NT_TAG('L', 'S', 'w', 'i'), /* BlockTypeWorkContextInitial  'iwSL' */
    NT_TAG('L', 'S', 'w', 'n'), /* BlockTypeWorkContextNormal   'nwSL' */
    NT_TAG('L', 'S', 'w', 'r'), /* BlockTypeWorkContextRaw      'rwSL' */
    NT_TAG('L', 'S', 'w', 's'), /* BlockTypeWorkContextSpecial  'swSL' */
    NT_TAG('L', 'S', 'c', 'd'), /* BlockTypeCachedDirectory     'dcSL' */
    NT_TAG('L', 'S', 'd', 'b'), /* BlockTypeDataBuffer          'bdSL' */
    NT_TAG('L', 'S', 't', 'b'), /* BlockTypeTable               'btSL' */
    NT_TAG('L', 'S', 'n', 'h'), /* BlockTypeNonpagedHeader      'hnSL' */
    NT_TAG('L', 'S', 'p', 'c'), /* BlockTypePagedConnection     'cpSL' */
    NT_TAG('L', 'S', 'p', 'r'), /* BlockTypePagedRfcb           'rpSL' */
    NT_TAG('L', 'S', 'p', 'm'), /* BlockTypePagedMfcb           'mpSL' */
    NT_TAG('L', 'S', 't', 'i'), /* BlockTypeTimer               'itSL' */
    NT_TAG('L', 'S', 'a', 'c'), /* BlockTypeAdminCheck          'caSL' */
    NT_TAG('L', 'S', 'w', 'q'), /* BlockTypeWorkQueue           'qwSL' */
    NT_TAG('L', 'S', 's', 'f'), /* BlockTypeDfs                 'fsSL' */
    NT_TAG('L', 'S', 'l', 'r'), /* BlockTypeLargeReadX          'rlSL' */
    NT_TAG('L', 'S', 'a', 's'), /* BlockTypeAdapterStatus       'saSL' */
    NT_TAG('L', 'S', 's', 'r'), /* BlockTypeShareRemark         'rsSL' */
    NT_TAG('L', 'S', 's', 'd'), /* BlockTypeShareSecurityDescr  'dsSL' */
    NT_TAG('L', 'S', 'v', 'i'), /* BlockTypeVolumeInformation   'ivSL' */
    NT_TAG('L', 'S', 'f', 'n'), /* BlockTypeFSName              'nfSL' */
    NT_TAG('L', 'S', 'n', 'i'), /* BlockTypeNameInfo            'inSL' */
    NT_TAG('L', 'S', 'd', 'i'), /* BlockTypeDirectoryInfo       'idSL' */
    NT_TAG('L', 'S', 'd', 'c'), /* BlockTypeDirCache            'cdSL' */
    NT_TAG('L', 'S', 'm', 'i'), /* BlockTypeMisc                'imSL' */
    NT_TAG('L', 'S', 's', 'n'), /* BlockTypeSnapShot            'nsSL' */
    NT_TAG('L', 'S', 'p', 's'), /* BlockTypePersistentState     'spSL' */
    NT_TAG('L', 'S', 'p', 'b'), /* BlockTypePersistentBitMap    'bpSL' */
    NT_TAG('L', 'S', 'p', 'h')  /* BlockTypePersistShareState   'hpSL' */
};

/* --------------------------------------------------------------------------
 * Static structures (zero heap, zero libc, safe for 64 KiB wasm stack)
 * -------------------------------------------------------------------------- */

typedef struct {
    uint32_t requested_size;
    uint32_t tag;
    uint8_t  pool_class;
    uint8_t  block_type;
    uint8_t  in_use;        /* 1 = allocated to caller, 2 = cached in lookaside */
    uint8_t  is_large_list; /* 1 = LargeFreeList, 0 = SmallFreeList, 2 = none */
} srv_pool_slot_t;

typedef struct {
    uint32_t small_list[SRV_LOOK_ASIDE_MAX_ELEMENTS]; /* 1-based slot id or 0 */
    uint32_t large_list[SRV_LOOK_ASIDE_MAX_ELEMENTS]; /* 1-based slot id or 0 */
    uint32_t max_size;
    uint32_t alloc_hit;
    uint32_t alloc_miss;
} srv_lookaside_t;

typedef struct {
    uint32_t current_usage;
    uint32_t peak_usage;
    uint32_t max_usage;
    uint32_t failures;
    uint32_t limit_hit_count;
    uint32_t low_priority_count;
    uint32_t alloc_count;
    uint32_t free_count;
    srv_lookaside_t lookaside;
} srv_pool_state_t;

typedef struct {
    uint32_t rfcb_id;
    uint32_t offset;
    uint32_t length;
    uint32_t ref_count;
    uint32_t pool_handle;
    uint8_t  block_type;
    uint8_t  block_state;
    uint8_t  exclusive;
    uint8_t  reserved;
} srv_bytelock_t;

typedef struct {
    uint32_t deadline_ms;
    uint32_t handler_id;
    uint32_t context_id;
    uint32_t pool_handle;
    uint8_t  state;
    uint8_t  event_signaled;
    uint8_t  in_freelist;
    uint8_t  pending_pop;
} srv_timer_t;

static srv_pool_slot_t  g_pool_slots[SRV_MAX_POOL_SLOTS];
static srv_pool_state_t g_pools[SRV_POOL_COUNT];
static srv_bytelock_t   g_locks[SRV_MAX_BYTE_LOCKS];
static srv_timer_t      g_timers[SRV_MAX_TIMERS];
static uint32_t         g_timer_freelist[SRV_MAX_TIMERS];
static uint32_t         g_timer_freelist_top;
static uint32_t         g_timer_count;

static uint32_t g_tick_ms;
static uint32_t g_lock_conflicts;
static uint32_t g_lock_allocs;
static uint32_t g_lock_closes;
static uint32_t g_lock_frees;
static uint32_t g_timers_fired;
static uint32_t g_timers_cancelled;
static uint8_t  g_initialized;

/* Zero memory without emitting libc memset. */
static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void ensure_init(void) {
    uint32_t i;
    if (g_initialized) {
        return;
    }
    zero_bytes(g_pool_slots, (uint32_t)sizeof(g_pool_slots));
    zero_bytes(g_pools, (uint32_t)sizeof(g_pools));
    zero_bytes(g_locks, (uint32_t)sizeof(g_locks));
    zero_bytes(g_timers, (uint32_t)sizeof(g_timers));
    for (i = 0u; i < SRV_MAX_TIMERS; i++) {
        g_timer_freelist[i] = 0u;
    }
    g_pools[SRV_POOL_NONPAGED].max_usage = SRV_DEFAULT_MAX_NONPAGED;
    g_pools[SRV_POOL_NONPAGED].lookaside.max_size = SRV_DEFAULT_LOOKASIDE_MAX;
    g_pools[SRV_POOL_PAGED].max_usage = SRV_DEFAULT_MAX_PAGED;
    g_pools[SRV_POOL_PAGED].lookaside.max_size = SRV_DEFAULT_LOOKASIDE_MAX;
    g_timer_freelist_top = 0u;
    g_timer_count = 0u;
    g_tick_ms = 0u;
    g_lock_conflicts = 0u;
    g_lock_allocs = 0u;
    g_lock_closes = 0u;
    g_lock_frees = 0u;
    g_timers_fired = 0u;
    g_timers_cancelled = 0u;
    g_initialized = 1u;
}

/* Overflow-safe half-open interval overlap test for [off_a, off_a + len_a)
 * and [off_b, off_b + len_b) using 32-bit arithmetic only. Zero-length
 * ranges do not overlap any range. */
static uint32_t ranges_overlap(
    uint32_t off_a,
    uint32_t len_a,
    uint32_t off_b,
    uint32_t len_b
) {
    if (len_a == 0u || len_b == 0u) {
        return 0u;
    }
    if (off_a < off_b) {
        return (off_b - off_a) < len_a ? 1u : 0u;
    }
    return (off_a - off_b) < len_b ? 1u : 0u;
}

static uint32_t pool_alloc_internal(uint32_t pool_class, uint32_t size, uint32_t block_type) {
    srv_pool_state_t *pool;
    uint32_t *list;
    uint32_t i;
    uint32_t use_lookaside;
    uint32_t is_large;
    uint32_t slot_id;
    uint32_t new_usage;

    if (pool_class >= SRV_POOL_COUNT || size == 0u) {
        return 0u;
    }
    if (block_type == SRV_BLOCK_TYPE_GARBAGE || block_type >= SRV_BLOCK_TYPE_MAX) {
        return 0u;
    }

    pool = &g_pools[pool_class];
    use_lookaside = (size <= pool->lookaside.max_size) ? 1u : 0u;
    is_large = (size > SRV_LOOK_ASIDE_SWITCHOVER) ? 1u : 0u;

    /* SrvInterlockedAllocate: check lookaside list before accounting new pool. */
    if (use_lookaside) {
        list = is_large ? pool->lookaside.large_list : pool->lookaside.small_list;
        for (i = 0u; i < SRV_LOOK_ASIDE_MAX_ELEMENTS; i++) {
            slot_id = list[i];
            if (slot_id == 0u) {
                continue;
            }
            if (g_pool_slots[slot_id - 1u].requested_size >= size) {
                list[i] = 0u;
                g_pool_slots[slot_id - 1u].in_use = 1u;
                g_pool_slots[slot_id - 1u].block_type = (uint8_t)block_type;
                g_pool_slots[slot_id - 1u].tag = srv_pool_tags[block_type - 1u];
                pool->lookaside.alloc_hit++;
                pool->alloc_count++;
                return slot_id;
            }
        }
        pool->lookaside.alloc_miss++;
    }

    /* Quota check and peak high-water mark tracking (overflow-safe). */
    if (size > pool->max_usage || pool->current_usage > pool->max_usage - size) {
        pool->limit_hit_count++;
        pool->failures++;
        return 0u;
    }

    slot_id = 0u;
    for (i = 0u; i < SRV_MAX_POOL_SLOTS; i++) {
        if (g_pool_slots[i].in_use == 0u) {
            slot_id = i + 1u;
            break;
        }
    }
    if (slot_id == 0u) {
        pool->failures++;
        return 0u;
    }

    new_usage = pool->current_usage + size;
    pool->current_usage = new_usage;
    if (new_usage > pool->peak_usage) {
        pool->peak_usage = new_usage;
    }
    if (size > SRV_LOW_PRIORITY_THRESHOLD) {
        pool->low_priority_count++;
    }

    g_pool_slots[slot_id - 1u].requested_size = size;
    g_pool_slots[slot_id - 1u].tag = srv_pool_tags[block_type - 1u];
    g_pool_slots[slot_id - 1u].pool_class = (uint8_t)pool_class;
    g_pool_slots[slot_id - 1u].block_type = (uint8_t)block_type;
    g_pool_slots[slot_id - 1u].in_use = 1u;
    g_pool_slots[slot_id - 1u].is_large_list = use_lookaside ? (uint8_t)is_large : 2u;

    pool->alloc_count++;
    return slot_id;
}

static uint32_t pool_free_internal(uint32_t handle) {
    srv_pool_slot_t *slot;
    srv_pool_state_t *pool;
    uint32_t *list;
    uint32_t i;

    if (handle == 0u || handle > SRV_MAX_POOL_SLOTS) {
        return 0u;
    }
    slot = &g_pool_slots[handle - 1u];
    if (slot->in_use != 1u) {
        return 0u;
    }
    pool = &g_pools[slot->pool_class];

    /* SrvInterlockedFree: stash in lookaside if there is an empty slot. */
    if (slot->is_large_list < 2u) {
        list = slot->is_large_list ? pool->lookaside.large_list : pool->lookaside.small_list;
        for (i = 0u; i < SRV_LOOK_ASIDE_MAX_ELEMENTS; i++) {
            if (list[i] == 0u) {
                list[i] = handle;
                slot->in_use = 2u;
                pool->free_count++;
                return 1u;
            }
        }
    }

    if (pool->current_usage >= slot->requested_size) {
        pool->current_usage -= slot->requested_size;
    } else {
        pool->current_usage = 0u;
    }
    slot->requested_size = 0u;
    slot->tag = 0u;
    slot->pool_class = 0u;
    slot->block_type = SRV_BLOCK_TYPE_GARBAGE;
    slot->in_use = 0u;
    slot->is_large_list = 2u;
    pool->free_count++;
    return 1u;
}

/* --------------------------------------------------------------------------
 * Exported WASM API (uint32_t params/returns to avoid signext i8 ABI quirks)
 * -------------------------------------------------------------------------- */

__attribute__((export_name("srvlock_reset")))
void srvlock_reset(uint32_t max_nonpaged, uint32_t max_paged, uint32_t lookaside_max_size) {
    g_initialized = 0u;
    ensure_init();
    if (max_nonpaged != 0u) {
        g_pools[SRV_POOL_NONPAGED].max_usage = max_nonpaged;
    }
    if (max_paged != 0u) {
        g_pools[SRV_POOL_PAGED].max_usage = max_paged;
    }
    if (lookaside_max_size != 0u) {
        g_pools[SRV_POOL_NONPAGED].lookaside.max_size = lookaside_max_size;
        g_pools[SRV_POOL_PAGED].lookaside.max_size = lookaside_max_size;
    }
}

__attribute__((export_name("srvlock_pool_tag")))
uint32_t srvlock_pool_tag(uint32_t block_type) {
    if (block_type == SRV_BLOCK_TYPE_GARBAGE || block_type >= SRV_BLOCK_TYPE_MAX) {
        return 0u;
    }
    return srv_pool_tags[block_type - 1u];
}

__attribute__((export_name("srvlock_pool_alloc")))
uint32_t srvlock_pool_alloc(uint32_t pool_class, uint32_t size, uint32_t block_type) {
    ensure_init();
    return pool_alloc_internal(pool_class, size, block_type);
}

__attribute__((export_name("srvlock_pool_free")))
uint32_t srvlock_pool_free(uint32_t handle) {
    ensure_init();
    return pool_free_internal(handle);
}

/* SrvClearLookAsideList (base/fs/srv/heapmgr.c:188-226) */
__attribute__((export_name("srvlock_pool_clear_lookaside")))
uint32_t srvlock_pool_clear_lookaside(uint32_t pool_class) {
    srv_pool_state_t *pool;
    srv_pool_slot_t *slot;
    uint32_t i;
    uint32_t handle;
    uint32_t flushed = 0u;

    ensure_init();
    if (pool_class >= SRV_POOL_COUNT) {
        return 0u;
    }
    pool = &g_pools[pool_class];

    for (i = 0u; i < SRV_LOOK_ASIDE_MAX_ELEMENTS; i++) {
        handle = pool->lookaside.large_list[i];
        if (handle != 0u && handle <= SRV_MAX_POOL_SLOTS) {
            pool->lookaside.large_list[i] = 0u;
            slot = &g_pool_slots[handle - 1u];
            if (pool->current_usage >= slot->requested_size) {
                pool->current_usage -= slot->requested_size;
            } else {
                pool->current_usage = 0u;
            }
            slot->requested_size = 0u;
            slot->tag = 0u;
            slot->pool_class = 0u;
            slot->block_type = SRV_BLOCK_TYPE_GARBAGE;
            slot->in_use = 0u;
            slot->is_large_list = 2u;
            flushed++;
        }
        handle = pool->lookaside.small_list[i];
        if (handle != 0u && handle <= SRV_MAX_POOL_SLOTS) {
            pool->lookaside.small_list[i] = 0u;
            slot = &g_pool_slots[handle - 1u];
            if (pool->current_usage >= slot->requested_size) {
                pool->current_usage -= slot->requested_size;
            } else {
                pool->current_usage = 0u;
            }
            slot->requested_size = 0u;
            slot->tag = 0u;
            slot->pool_class = 0u;
            slot->block_type = SRV_BLOCK_TYPE_GARBAGE;
            slot->in_use = 0u;
            slot->is_large_list = 2u;
            flushed++;
        }
    }
    return flushed;
}

__attribute__((export_name("srvlock_get_pool_stat")))
uint32_t srvlock_get_pool_stat(uint32_t pool_class, uint32_t stat_id) {
    srv_pool_state_t *pool;
    ensure_init();
    if (pool_class >= SRV_POOL_COUNT) {
        return 0u;
    }
    pool = &g_pools[pool_class];
    switch (stat_id) {
        case SRV_PSTAT_CURRENT_USAGE:      return pool->current_usage;
        case SRV_PSTAT_PEAK_USAGE:         return pool->peak_usage;
        case SRV_PSTAT_MAX_USAGE:          return pool->max_usage;
        case SRV_PSTAT_FAILURES:           return pool->failures;
        case SRV_PSTAT_LIMIT_HIT_COUNT:    return pool->limit_hit_count;
        case SRV_PSTAT_LOOKASIDE_HIT:      return pool->lookaside.alloc_hit;
        case SRV_PSTAT_LOOKASIDE_MISS:     return pool->lookaside.alloc_miss;
        case SRV_PSTAT_LOW_PRIORITY_COUNT: return pool->low_priority_count;
        case SRV_PSTAT_ALLOC_COUNT:        return pool->alloc_count;
        case SRV_PSTAT_FREE_COUNT:         return pool->free_count;
        default:                           return 0u;
    }
}

/* --------------------------------------------------------------------------
 * Byte-range lock block table (base/fs/srv/blklock.c)
 * -------------------------------------------------------------------------- */

static uint32_t lock_check_conflict_internal(
    uint32_t rfcb_id,
    uint32_t offset,
    uint32_t length,
    uint32_t exclusive
) {
    uint32_t i;
    srv_bytelock_t *l;
    for (i = 0u; i < SRV_MAX_BYTE_LOCKS; i++) {
        l = &g_locks[i];
        if (l->block_state != SRV_BLOCK_STATE_ACTIVE) {
            continue;
        }
        if (l->rfcb_id != rfcb_id) {
            continue;
        }
        if (!ranges_overlap(l->offset, l->length, offset, length)) {
            continue;
        }
        if (exclusive != 0u || l->exclusive != 0u) {
            return 1u;
        }
    }
    return 0u;
}

__attribute__((export_name("srvlock_lock_check_conflict")))
uint32_t srvlock_lock_check_conflict(
    uint32_t rfcb_id,
    uint32_t offset,
    uint32_t length,
    uint32_t exclusive
) {
    ensure_init();
    if (rfcb_id == 0u) {
        return 0u;
    }
    return lock_check_conflict_internal(rfcb_id, offset, length, exclusive);
}

/* SrvAllocateLock (base/fs/srv/blklock.c:39-125): ref_count starts at 2
 * (Active status + caller reference). */
__attribute__((export_name("srvlock_lock_allocate")))
uint32_t srvlock_lock_allocate(
    uint32_t rfcb_id,
    uint32_t offset,
    uint32_t length,
    uint32_t exclusive
) {
    uint32_t i;
    uint32_t slot_id = 0u;
    uint32_t pool_handle;
    srv_bytelock_t *l;

    ensure_init();
    if (rfcb_id == 0u) {
        return 0u;
    }
    if (lock_check_conflict_internal(rfcb_id, offset, length, exclusive)) {
        g_lock_conflicts++;
        return 0u;
    }

    for (i = 0u; i < SRV_MAX_BYTE_LOCKS; i++) {
        if (g_locks[i].block_state == SRV_BLOCK_STATE_DEAD) {
            slot_id = i + 1u;
            break;
        }
    }
    if (slot_id == 0u) {
        return 0u;
    }

    pool_handle = pool_alloc_internal(
        SRV_POOL_PAGED,
        SRV_BYTELOCK_SIZE,
        SRV_BLOCK_TYPE_BYTE_RANGE_LOCK
    );
    if (pool_handle == 0u) {
        return 0u;
    }

    l = &g_locks[slot_id - 1u];
    l->rfcb_id = rfcb_id;
    l->offset = offset;
    l->length = length;
    l->ref_count = 2u;
    l->pool_handle = pool_handle;
    l->block_type = SRV_BLOCK_TYPE_BYTE_RANGE_LOCK;
    l->block_state = SRV_BLOCK_STATE_ACTIVE;
    l->exclusive = exclusive ? 1u : 0u;
    l->reserved = 0u;

    g_lock_allocs++;
    return slot_id;
}

/* SrvFindAndReferenceLock (base/fs/srv/blklock.c:130-209) */
__attribute__((export_name("srvlock_lock_find_ref")))
uint32_t srvlock_lock_find_ref(
    uint32_t rfcb_id,
    uint32_t offset,
    uint32_t length,
    uint32_t exclusive
) {
    uint32_t i;
    uint8_t excl = exclusive ? 1u : 0u;
    srv_bytelock_t *l;

    ensure_init();
    if (rfcb_id == 0u) {
        return 0u;
    }
    for (i = 0u; i < SRV_MAX_BYTE_LOCKS; i++) {
        l = &g_locks[i];
        if (l->block_state == SRV_BLOCK_STATE_ACTIVE &&
            l->rfcb_id == rfcb_id &&
            l->offset == offset &&
            l->length == length &&
            l->exclusive == excl) {
            l->ref_count++;
            return i + 1u;
        }
    }
    return 0u;
}

/* SrvDereferenceLock (base/fs/srv/blklock.c:340-405) */
__attribute__((export_name("srvlock_lock_deref")))
uint32_t srvlock_lock_deref(uint32_t handle) {
    srv_bytelock_t *l;
    ensure_init();
    if (handle == 0u || handle > SRV_MAX_BYTE_LOCKS) {
        return 0u;
    }
    l = &g_locks[handle - 1u];
    if (l->block_type != SRV_BLOCK_TYPE_BYTE_RANGE_LOCK || l->ref_count == 0u) {
        return 0u;
    }
    l->ref_count--;
    if (l->ref_count == 0u) {
        if (l->pool_handle != 0u) {
            pool_free_internal(l->pool_handle);
            l->pool_handle = 0u;
        }
        l->rfcb_id = 0u;
        l->offset = 0u;
        l->length = 0u;
        l->block_type = SRV_BLOCK_TYPE_GARBAGE;
        l->block_state = SRV_BLOCK_STATE_DEAD;
        l->exclusive = 0u;
        g_lock_frees++;
        return 0u;
    }
    return l->ref_count;
}

/* SrvCloseLock (base/fs/srv/blklock.c:215-282) */
__attribute__((export_name("srvlock_lock_close")))
uint32_t srvlock_lock_close(uint32_t handle) {
    srv_bytelock_t *l;
    ensure_init();
    if (handle == 0u || handle > SRV_MAX_BYTE_LOCKS) {
        return 0u;
    }
    l = &g_locks[handle - 1u];
    if (l->block_state != SRV_BLOCK_STATE_ACTIVE) {
        return 0u;
    }
    l->block_state = SRV_BLOCK_STATE_CLOSING;
    l->rfcb_id = 0u;
    g_lock_closes++;
    srvlock_lock_deref(handle);
    return 1u;
}

/* SrvCloseLocksOnRfcb (base/fs/srv/blklock.c:287-335) */
__attribute__((export_name("srvlock_lock_close_rfcb")))
uint32_t srvlock_lock_close_rfcb(uint32_t rfcb_id) {
    uint32_t i;
    uint32_t closed = 0u;
    ensure_init();
    if (rfcb_id == 0u) {
        return 0u;
    }
    for (i = 0u; i < SRV_MAX_BYTE_LOCKS; i++) {
        if (g_locks[i].block_state == SRV_BLOCK_STATE_ACTIVE &&
            g_locks[i].rfcb_id == rfcb_id) {
            srvlock_lock_close(i + 1u);
            closed++;
        }
    }
    return closed;
}

/* --------------------------------------------------------------------------
 * Timer pool and queue state (base/fs/srv/blktimer.c)
 * -------------------------------------------------------------------------- */

/* SrvAllocateTimer (base/fs/srv/blktimer.c:35-72) */
__attribute__((export_name("srvlock_timer_alloc")))
uint32_t srvlock_timer_alloc(void) {
    uint32_t handle;
    uint32_t pool_handle;
    srv_timer_t *t;

    ensure_init();
    if (g_timer_freelist_top > 0u) {
        g_timer_freelist_top--;
        handle = g_timer_freelist[g_timer_freelist_top];
        g_timer_freelist[g_timer_freelist_top] = 0u;
        if (handle != 0u && handle <= SRV_MAX_TIMERS) {
            t = &g_timers[handle - 1u];
            t->in_freelist = 0u;
            t->state = SRV_TIMER_STATE_ALLOCATED;
            t->event_signaled = 0u;
            t->pending_pop = 0u;
            return handle;
        }
    }

    if (g_timer_count >= SRV_MAX_TIMERS) {
        return 0u;
    }
    pool_handle = pool_alloc_internal(
        SRV_POOL_NONPAGED,
        SRV_TIMER_SIZE,
        SRV_BLOCK_TYPE_TIMER
    );
    if (pool_handle == 0u) {
        return 0u;
    }
    handle = g_timer_count + 1u;
    g_timer_count++;
    t = &g_timers[handle - 1u];
    t->deadline_ms = 0u;
    t->handler_id = 0u;
    t->context_id = 0u;
    t->pool_handle = pool_handle;
    t->state = SRV_TIMER_STATE_ALLOCATED;
    t->event_signaled = 0u;
    t->in_freelist = 0u;
    t->pending_pop = 0u;
    return handle;
}

/* SrvSetTimer (base/fs/srv/blktimer.c:130-177) */
__attribute__((export_name("srvlock_timer_set")))
uint32_t srvlock_timer_set(
    uint32_t handle,
    uint32_t timeout_ms,
    uint32_t handler_id,
    uint32_t context_id
) {
    srv_timer_t *t;
    ensure_init();
    if (handle == 0u || handle > g_timer_count) {
        return 0u;
    }
    t = &g_timers[handle - 1u];
    if (t->in_freelist) {
        return 0u;
    }
    t->deadline_ms = g_tick_ms + timeout_ms;
    t->handler_id = handler_id;
    t->context_id = context_id;
    t->event_signaled = 0u;
    t->pending_pop = 0u;
    t->state = SRV_TIMER_STATE_ARMED;
    return 1u;
}

/* SrvCancelTimer (base/fs/srv/blktimer.c:77-125): returns 1 if cancelled
 * before firing, 0 if it had already fired or was not armed. */
__attribute__((export_name("srvlock_timer_cancel")))
uint32_t srvlock_timer_cancel(uint32_t handle) {
    srv_timer_t *t;
    ensure_init();
    if (handle == 0u || handle > g_timer_count) {
        return 0u;
    }
    t = &g_timers[handle - 1u];
    if (t->state == SRV_TIMER_STATE_ARMED) {
        t->state = SRV_TIMER_STATE_CANCELLED;
        t->event_signaled = 1u;
        t->pending_pop = 0u;
        g_timers_cancelled++;
        return 1u;
    }
    return 0u;
}

__attribute__((export_name("srvlock_timer_tick")))
uint32_t srvlock_timer_tick(uint32_t delta_ms) {
    uint32_t i;
    uint32_t fired = 0u;
    srv_timer_t *t;

    ensure_init();
    g_tick_ms += delta_ms;

    for (i = 0u; i < g_timer_count; i++) {
        t = &g_timers[i];
        if (t->state != SRV_TIMER_STATE_ARMED) {
            continue;
        }
        /* Wrap-safe deadline check: (int32_t)(g_tick_ms - deadline) >= 0 */
        if ((int32_t)(g_tick_ms - t->deadline_ms) >= 0) {
            t->state = SRV_TIMER_STATE_FIRED;
            t->event_signaled = 1u;
            t->pending_pop = 1u;
            g_timers_fired++;
            fired++;
        }
    }
    return fired;
}

__attribute__((export_name("srvlock_timer_pop_fired")))
uint32_t srvlock_timer_pop_fired(void) {
    uint32_t i;
    ensure_init();
    for (i = 0u; i < g_timer_count; i++) {
        if (g_timers[i].pending_pop) {
            g_timers[i].pending_pop = 0u;
            return i + 1u;
        }
    }
    return 0u;
}

__attribute__((export_name("srvlock_timer_free")))
uint32_t srvlock_timer_free(uint32_t handle) {
    srv_timer_t *t;
    ensure_init();
    if (handle == 0u || handle > g_timer_count) {
        return 0u;
    }
    t = &g_timers[handle - 1u];
    if (t->in_freelist || t->state == SRV_TIMER_STATE_ARMED) {
        return 0u;
    }
    if (g_timer_freelist_top >= SRV_MAX_TIMERS) {
        return 0u;
    }
    t->in_freelist = 1u;
    t->state = SRV_TIMER_STATE_FREE;
    t->pending_pop = 0u;
    g_timer_freelist[g_timer_freelist_top] = handle;
    g_timer_freelist_top++;
    return 1u;
}

__attribute__((export_name("srvlock_timer_get_state")))
uint32_t srvlock_timer_get_state(uint32_t handle) {
    ensure_init();
    if (handle == 0u || handle > g_timer_count) {
        return SRV_TIMER_STATE_FREE;
    }
    return g_timers[handle - 1u].state;
}

__attribute__((export_name("srvlock_get_stat")))
uint32_t srvlock_get_stat(uint32_t stat_id) {
    uint32_t i;
    uint32_t count = 0u;
    ensure_init();
    switch (stat_id) {
        case SRV_STAT_ACTIVE_LOCKS:
            for (i = 0u; i < SRV_MAX_BYTE_LOCKS; i++) {
                if (g_locks[i].block_state == SRV_BLOCK_STATE_ACTIVE) {
                    count++;
                }
            }
            return count;
        case SRV_STAT_LOCK_CONFLICTS:       return g_lock_conflicts;
        case SRV_STAT_LOCK_ALLOCS:          return g_lock_allocs;
        case SRV_STAT_LOCK_CLOSES:          return g_lock_closes;
        case SRV_STAT_LOCK_FREES:           return g_lock_frees;
        case SRV_STAT_ACTIVE_TIMERS:
            for (i = 0u; i < g_timer_count; i++) {
                if (!g_timers[i].in_freelist) {
                    count++;
                }
            }
            return count;
        case SRV_STAT_ARMED_TIMERS:
            for (i = 0u; i < g_timer_count; i++) {
                if (g_timers[i].state == SRV_TIMER_STATE_ARMED) {
                    count++;
                }
            }
            return count;
        case SRV_STAT_FIRED_TIMERS:         return g_timers_fired;
        case SRV_STAT_CANCELLED_TIMERS:     return g_timers_cancelled;
        case SRV_STAT_TIMER_FREELIST_DEPTH: return g_timer_freelist_top;
        case SRV_STAT_TICK_MS:              return g_tick_ms;
        case SRV_STAT_RETRY_TIME_MS:        return SRV_LOW_PRIORITY_RETRY_TIME_MS;
        default:                            return 0u;
    }
}
