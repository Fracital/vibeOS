/*
 * NT 5.1 (Windows XP SP1) Cache Manager (Cc) core routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/inc/cache.h:
 *       VACB_MAPPING_GRANULARITY (0x40000), VACB_OFFSET_SHIFT (18),
 *       PIN_WAIT, PIN_EXCLUSIVE, PIN_NO_READ, PIN_IF_BCB, MAP_WAIT
 *   - base/ntos/cache/cc.h:
 *       CACHE_NTC_SHARED_CACHE_MAP (0x2FF), CACHE_NTC_PRIVATE_CACHE_MAP (0x2FE),
 *       CACHE_NTC_BCB (0x2FD), DEFAULT_CREATE_MODULO, DEFAULT_EXTEND_MODULO,
 *       SEQUENTIAL_MAP_LIMIT, MAX_READ_AHEAD, NOISE_BITS, VACB_LEVEL_SHIFT,
 *       VACB_SIZE_OF_FIRST_LEVEL, VACB_NUMBER_OF_LEVELS,
 *       DISABLE_READ_AHEAD, DISABLE_WRITE_BEHIND,
 *       PRIVATE_CACHE_MAP_READ_AHEAD_ACTIVE, PRIVATE_CACHE_MAP_READ_AHEAD_ENABLED,
 *       VACB, PRIVATE_CACHE_MAP, SHARED_CACHE_MAP, BCB layouts
 *   - base/ntos/cache/vacbsup.c:
 *       CcGetVirtualAddress, CcGetVirtualAddressIfMapped, CcFreeVirtualAddress,
 *       CcUnmapVacb, LRU reuse list and free list management
 *   - base/ntos/cache/pinsup.c:
 *       CcPinRead, CcUnpinData, BCB search/insert descending by FileOffset
 *   - base/ntos/cache/cachesub.c:
 *       CcSetDirtyPinnedData, CcRepinBcb, CcUnpinRepinnedBcb,
 *       CcFlushCache, CcScheduleReadAhead
 *   - base/ntos/cache/fssup.c:
 *       CcInitializeCacheMap, CcUninitializeCacheMap, CcSetFileSizes,
 *       CcIsFileCached
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

/* ---- NT 5.1 Cache Manager constants ---- */

#define PAGE_SIZE                        0x1000U
#define PAGE_SHIFT                       12U

#define VACB_MAPPING_GRANULARITY         0x40000U
#define VACB_OFFSET_SHIFT                18U
#define VACB_OFFSET_MASK                 (VACB_MAPPING_GRANULARITY - 1U)

#define VACB_LEVEL_SHIFT                 7U
#define VACB_LAST_INDEX_FOR_LEVEL        ((1U << VACB_LEVEL_SHIFT) - 1U)
#define VACB_SIZE_OF_FIRST_LEVEL         (1U << (VACB_OFFSET_SHIFT + VACB_LEVEL_SHIFT))
#define VACB_NUMBER_OF_LEVELS            (((63U - VACB_OFFSET_SHIFT) / VACB_LEVEL_SHIFT) + 1U)

#define DEFAULT_CREATE_MODULO            0x00100000U
#define DEFAULT_EXTEND_MODULO            0x00100000U
#define SEQUENTIAL_MAP_LIMIT             0x00080000U
#define MAX_READ_AHEAD                   (8U * 1024U * 1024U)
#define DEFAULT_READ_AHEAD_GRANULARITY   0x10000U
#define NOISE_BITS                       0x7U

#define CACHE_NTC_SHARED_CACHE_MAP       0x2FFU
#define CACHE_NTC_PRIVATE_CACHE_MAP      0x2FEU
#define CACHE_NTC_BCB                    0x2FDU

/* SHARED_CACHE_MAP flags (base/ntos/cache/cc.h) */
#define DISABLE_READ_AHEAD               0x0001U
#define DISABLE_WRITE_BEHIND             0x0002U
#define MODIFIED_WRITE_DISABLED          0x0004U
#define READ_AHEAD_ENABLED               0x0008U

/* PRIVATE_CACHE_MAP flags (base/ntos/cache/cc.h) */
#define PRIVATE_CACHE_MAP_READ_AHEAD_ACTIVE   0x00010000U
#define PRIVATE_CACHE_MAP_READ_AHEAD_ENABLED  0x00020000U

/* FileObject flags relevant to read-ahead (ntioapi.h) */
#define FO_SEQUENTIAL_ONLY               0x00000004U
#define FO_RANDOM_ACCESS                 0x00000800U

/* Pin / Map flags (base/ntos/inc/cache.h) */
#define PIN_WAIT                         0x00000001U
#define PIN_EXCLUSIVE                    0x00000002U
#define PIN_NO_READ                      0x00000004U
#define PIN_IF_BCB                       0x00000008U
#define MAP_WAIT                         0x00000001U

/* Synthetic virtual base for mapped VACB slots */
#define CC_VACB_VA_BASE                  0xC0000000U

/* Static pool capacities */
#define CC_MAX_SHARED_MAPS               16U
#define CC_MAX_PRIVATE_MAPS              32U
#define CC_MAX_VACBS                     64U
#define CC_MAX_BCBS                      128U

#define CC_INVALID_INDEX                 0xFFFFFFFFU

/* ---- Internal structures ---- */

typedef struct _CC_VACB {
    uint32_t base_address;
    uint32_t scm_idx;         /* 0-based index, or CC_INVALID_INDEX if unmapped */
    int64_t  file_offset;     /* multiple of VACB_MAPPING_GRANULARITY */
    uint32_t active_count;    /* refcount of active users */
    uint32_t lru_prev;        /* CC_INVALID_INDEX if head or not in list */
    uint32_t lru_next;        /* CC_INVALID_INDEX if tail or not in list */
    BYTE     in_reuse_list;   /* 1 if linked in g_lru_* */
    BYTE     in_free_list;    /* 1 if linked in g_free_* */
    BYTE     dirty;           /* 1 if any BCB/write dirtied this window */
    BYTE     reserved;
} CC_VACB;

typedef struct _CC_SHARED_CACHE_MAP {
    uint16_t node_type_code;
    uint16_t node_byte_size;
    BYTE     in_use;
    BYTE     reserved[3];
    uint32_t file_id;
    uint32_t open_count;
    uint32_t flags;
    uint32_t dirty_pages;
    uint32_t vacb_active_count;
    uint32_t bcb_head;        /* descending by file_offset */
    int64_t  file_size;
    int64_t  section_size;
    int64_t  valid_data_length;
    int64_t  valid_data_goal;
} CC_SHARED_CACHE_MAP;

typedef struct _CC_PRIVATE_CACHE_MAP {
    uint16_t node_type_code;
    uint16_t reserved;
    BYTE     in_use;
    BYTE     pad[3];
    uint32_t scm_idx;
    uint32_t file_flags;      /* FO_SEQUENTIAL_ONLY, FO_RANDOM_ACCESS */
    uint32_t ulong_flags;     /* PRIVATE_CACHE_MAP_READ_AHEAD_* */
    uint32_t read_ahead_mask; /* granularity - 1 */
    int64_t  file_offset1;
    int64_t  beyond_last_byte1;
    int64_t  file_offset2;
    int64_t  beyond_last_byte2;
    int64_t  read_ahead_offset[2];
    uint32_t read_ahead_length[2];
} CC_PRIVATE_CACHE_MAP;

typedef struct _CC_BCB {
    uint16_t node_type_code;
    BYTE     dirty;
    BYTE     in_use;
    uint32_t scm_idx;
    uint32_t vacb_idx;
    uint32_t byte_length;
    uint32_t pin_count;
    uint32_t repin_count;
    uint32_t next_in_scm;     /* descending file_offset order */
    uint32_t prev_in_scm;
    int64_t  file_offset;
    int64_t  beyond_last_byte;
    int64_t  oldest_lsn;
    int64_t  newest_lsn;
} CC_BCB;

/* ---- Static pools and global state ---- */

static CC_SHARED_CACHE_MAP  g_scms[CC_MAX_SHARED_MAPS];
static CC_PRIVATE_CACHE_MAP g_pcms[CC_MAX_PRIVATE_MAPS];
static CC_VACB              g_vacbs[CC_MAX_VACBS];
static CC_BCB               g_bcbs[CC_MAX_BCBS];

static uint32_t g_free_head = CC_INVALID_INDEX;
static uint32_t g_free_tail = CC_INVALID_INDEX;
static uint32_t g_lru_head  = CC_INVALID_INDEX;
static uint32_t g_lru_tail  = CC_INVALID_INDEX;

static uint32_t g_initialized     = 0U;
static uint32_t g_vacb_hits       = 0U;
static uint32_t g_vacb_misses     = 0U;
static uint32_t g_vacb_evictions  = 0U;
static uint32_t g_dirty_evictions = 0U;
static uint32_t g_dirty_pages     = 0U;
static uint32_t g_active_bcbs     = 0U;

/* ---- Freestanding helpers ---- */

static void cc_zero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0U; i < n; i++) {
        p[i] = 0U;
    }
}

static uint32_t cc_round_to_pages_u32(uint32_t length) {
    return (length + (PAGE_SIZE - 1U)) & ~(PAGE_SIZE - 1U);
}

static int64_t cc_align_up_i64(int64_t value, uint32_t modulo) {
    uint64_t m;
    uint64_t v;
    if (value <= 0) {
        return 0;
    }
    if (modulo <= 1U) {
        return value;
    }
    m = (uint64_t)modulo;
    v = (uint64_t)value;
    return (int64_t)(((v + m - 1ULL) / m) * m);
}

static int64_t cc_vacb_base_offset_i64(int64_t file_offset) {
    if (file_offset < 0) {
        return 0;
    }
    return (int64_t)((uint64_t)file_offset & ~(uint64_t)VACB_OFFSET_MASK);
}

/* ---- Free / LRU list manipulation (vacbsup.c) ---- */

static void cc_free_list_push_tail(uint32_t idx) {
    CC_VACB *v = &g_vacbs[idx];
    v->lru_prev = g_free_tail;
    v->lru_next = CC_INVALID_INDEX;
    if (g_free_tail != CC_INVALID_INDEX) {
        g_vacbs[g_free_tail].lru_next = idx;
    } else {
        g_free_head = idx;
    }
    g_free_tail = idx;
    v->in_free_list = 1U;
}

static void cc_free_list_remove(uint32_t idx) {
    CC_VACB *v = &g_vacbs[idx];
    if (!v->in_free_list) {
        return;
    }
    if (v->lru_prev != CC_INVALID_INDEX) {
        g_vacbs[v->lru_prev].lru_next = v->lru_next;
    } else {
        g_free_head = v->lru_next;
    }
    if (v->lru_next != CC_INVALID_INDEX) {
        g_vacbs[v->lru_next].lru_prev = v->lru_prev;
    } else {
        g_free_tail = v->lru_prev;
    }
    v->lru_prev = CC_INVALID_INDEX;
    v->lru_next = CC_INVALID_INDEX;
    v->in_free_list = 0U;
}

static void cc_lru_push_tail(uint32_t idx) {
    CC_VACB *v = &g_vacbs[idx];
    v->lru_prev = g_lru_tail;
    v->lru_next = CC_INVALID_INDEX;
    if (g_lru_tail != CC_INVALID_INDEX) {
        g_vacbs[g_lru_tail].lru_next = idx;
    } else {
        g_lru_head = idx;
    }
    g_lru_tail = idx;
    v->in_reuse_list = 1U;
}

static void cc_lru_remove(uint32_t idx) {
    CC_VACB *v = &g_vacbs[idx];
    if (!v->in_reuse_list) {
        return;
    }
    if (v->lru_prev != CC_INVALID_INDEX) {
        g_vacbs[v->lru_prev].lru_next = v->lru_next;
    } else {
        g_lru_head = v->lru_next;
    }
    if (v->lru_next != CC_INVALID_INDEX) {
        g_vacbs[v->lru_next].lru_prev = v->lru_prev;
    } else {
        g_lru_tail = v->lru_prev;
    }
    v->lru_prev = CC_INVALID_INDEX;
    v->lru_next = CC_INVALID_INDEX;
    v->in_reuse_list = 0U;
}

static void cc_ensure_init(void) {
    uint32_t i;
    if (g_initialized) {
        return;
    }
    cc_zero(g_scms, sizeof(g_scms));
    cc_zero(g_pcms, sizeof(g_pcms));
    cc_zero(g_vacbs, sizeof(g_vacbs));
    cc_zero(g_bcbs, sizeof(g_bcbs));

    g_free_head = CC_INVALID_INDEX;
    g_free_tail = CC_INVALID_INDEX;
    g_lru_head  = CC_INVALID_INDEX;
    g_lru_tail  = CC_INVALID_INDEX;

    for (i = 0U; i < CC_MAX_VACBS; i++) {
        g_vacbs[i].base_address = CC_VACB_VA_BASE + (i * VACB_MAPPING_GRANULARITY);
        g_vacbs[i].scm_idx = CC_INVALID_INDEX;
        g_vacbs[i].lru_prev = CC_INVALID_INDEX;
        g_vacbs[i].lru_next = CC_INVALID_INDEX;
        cc_free_list_push_tail(i);
    }

    g_vacb_hits       = 0U;
    g_vacb_misses     = 0U;
    g_vacb_evictions  = 0U;
    g_dirty_evictions = 0U;
    g_dirty_pages     = 0U;
    g_active_bcbs     = 0U;
    g_initialized     = 1U;
}

/* ---- Internal lookup & validation helpers ---- */

static uint32_t cc_valid_scm(uint32_t scm_handle) {
    uint32_t idx;
    cc_ensure_init();
    if (scm_handle == 0U || scm_handle > CC_MAX_SHARED_MAPS) {
        return CC_INVALID_INDEX;
    }
    idx = scm_handle - 1U;
    if (!g_scms[idx].in_use) {
        return CC_INVALID_INDEX;
    }
    return idx;
}

static uint32_t cc_valid_pcm(uint32_t pcm_handle) {
    uint32_t idx;
    cc_ensure_init();
    if (pcm_handle == 0U || pcm_handle > CC_MAX_PRIVATE_MAPS) {
        return CC_INVALID_INDEX;
    }
    idx = pcm_handle - 1U;
    if (!g_pcms[idx].in_use) {
        return CC_INVALID_INDEX;
    }
    return idx;
}

static uint32_t cc_valid_vacb(uint32_t vacb_handle) {
    cc_ensure_init();
    if (vacb_handle == 0U || vacb_handle > CC_MAX_VACBS) {
        return CC_INVALID_INDEX;
    }
    return vacb_handle - 1U;
}

static uint32_t cc_valid_bcb(uint32_t bcb_handle) {
    uint32_t idx;
    cc_ensure_init();
    if (bcb_handle == 0U || bcb_handle > CC_MAX_BCBS) {
        return CC_INVALID_INDEX;
    }
    idx = bcb_handle - 1U;
    if (!g_bcbs[idx].in_use) {
        return CC_INVALID_INDEX;
    }
    return idx;
}

static uint32_t cc_find_vacb(uint32_t scm_idx, int64_t base_offset) {
    uint32_t i;
    for (i = 0U; i < CC_MAX_VACBS; i++) {
        if (g_vacbs[i].scm_idx == scm_idx && g_vacbs[i].file_offset == base_offset) {
            return i;
        }
    }
    return CC_INVALID_INDEX;
}

static uint32_t cc_vacb_has_dirty_bcb(uint32_t vacb_idx) {
    uint32_t i;
    for (i = 0U; i < CC_MAX_BCBS; i++) {
        if (g_bcbs[i].in_use && g_bcbs[i].vacb_idx == vacb_idx && g_bcbs[i].dirty) {
            return 1U;
        }
    }
    return 0U;
}

static void cc_bcb_unlink(uint32_t bcb_idx) {
    CC_BCB *b = &g_bcbs[bcb_idx];
    CC_SHARED_CACHE_MAP *scm = &g_scms[b->scm_idx];
    if (b->prev_in_scm != CC_INVALID_INDEX) {
        g_bcbs[b->prev_in_scm].next_in_scm = b->next_in_scm;
    } else {
        scm->bcb_head = b->next_in_scm;
    }
    if (b->next_in_scm != CC_INVALID_INDEX) {
        g_bcbs[b->next_in_scm].prev_in_scm = b->prev_in_scm;
    }
    b->prev_in_scm = CC_INVALID_INDEX;
    b->next_in_scm = CC_INVALID_INDEX;
}

/* Insert into SharedCacheMap->BcbList ordered by descending FileOffset. */
static void cc_bcb_insert_descending(uint32_t scm_idx, uint32_t bcb_idx) {
    CC_SHARED_CACHE_MAP *scm = &g_scms[scm_idx];
    CC_BCB *b = &g_bcbs[bcb_idx];
    uint32_t cur = scm->bcb_head;
    uint32_t prev = CC_INVALID_INDEX;

    while (cur != CC_INVALID_INDEX && g_bcbs[cur].file_offset > b->file_offset) {
        prev = cur;
        cur = g_bcbs[cur].next_in_scm;
    }
    b->prev_in_scm = prev;
    b->next_in_scm = cur;
    if (prev != CC_INVALID_INDEX) {
        g_bcbs[prev].next_in_scm = bcb_idx;
    } else {
        scm->bcb_head = bcb_idx;
    }
    if (cur != CC_INVALID_INDEX) {
        g_bcbs[cur].prev_in_scm = bcb_idx;
    }
}

static void cc_vacb_release_internal(uint32_t vacb_idx) {
    CC_VACB *v = &g_vacbs[vacb_idx];
    if (v->active_count == 0U) {
        return;
    }
    v->active_count -= 1U;
    if (v->active_count == 0U) {
        if (v->scm_idx != CC_INVALID_INDEX) {
            CC_SHARED_CACHE_MAP *scm = &g_scms[v->scm_idx];
            if (scm->vacb_active_count > 0U) {
                scm->vacb_active_count -= 1U;
            }
            cc_lru_push_tail(vacb_idx);
        } else {
            cc_free_list_push_tail(vacb_idx);
        }
    }
}

static uint32_t cc_vacb_acquire_internal(uint32_t scm_idx, int64_t file_offset) {
    int64_t base_offset = cc_vacb_base_offset_i64(file_offset);
    uint32_t idx = cc_find_vacb(scm_idx, base_offset);
    uint32_t scan;
    uint32_t victim;
    CC_VACB *v;

    if (idx != CC_INVALID_INDEX) {
        v = &g_vacbs[idx];
        g_vacb_hits += 1U;
        if (v->active_count == 0U) {
            cc_lru_remove(idx);
            g_scms[scm_idx].vacb_active_count += 1U;
        }
        v->active_count += 1U;
        return idx;
    }

    g_vacb_misses += 1U;

    /* Prefer an unused free VACB first. */
    if (g_free_head != CC_INVALID_INDEX) {
        idx = g_free_head;
        cc_free_list_remove(idx);
    } else {
        /* Evict oldest clean unreferenced VACB from LRU head first. */
        victim = CC_INVALID_INDEX;
        scan = g_lru_head;
        while (scan != CC_INVALID_INDEX) {
            if (g_vacbs[scan].active_count == 0U && !g_vacbs[scan].dirty) {
                victim = scan;
                break;
            }
            scan = g_vacbs[scan].lru_next;
        }
        /* Fall back to oldest unreferenced dirty VACB if no clean victim exists. */
        if (victim == CC_INVALID_INDEX && g_lru_head != CC_INVALID_INDEX) {
            victim = g_lru_head;
            g_dirty_evictions += 1U;
        }
        if (victim == CC_INVALID_INDEX) {
            return CC_INVALID_INDEX;
        }
        idx = victim;
        cc_lru_remove(idx);
        g_vacb_evictions += 1U;
    }

    v = &g_vacbs[idx];
    v->scm_idx = scm_idx;
    v->file_offset = base_offset;
    v->active_count = 1U;
    v->dirty = 0U;
    g_scms[scm_idx].vacb_active_count += 1U;
    return idx;
}

static void cc_bcb_free_internal(uint32_t bcb_idx) {
    CC_BCB *b = &g_bcbs[bcb_idx];
    uint32_t vacb_idx = b->vacb_idx;
    cc_bcb_unlink(bcb_idx);
    b->in_use = 0U;
    b->dirty = 0U;
    b->pin_count = 0U;
    b->repin_count = 0U;
    b->oldest_lsn = 0;
    b->newest_lsn = 0;
    b->vacb_idx = CC_INVALID_INDEX;
    if (g_active_bcbs > 0U) {
        g_active_bcbs -= 1U;
    }
    if (vacb_idx != CC_INVALID_INDEX) {
        cc_vacb_release_internal(vacb_idx);
    }
}

static uint32_t cc_bcb_clear_dirty_internal(uint32_t bcb_idx) {
    CC_BCB *b = &g_bcbs[bcb_idx];
    CC_SHARED_CACHE_MAP *scm;
    uint32_t pages;
    if (!b->dirty) {
        return 0U;
    }
    pages = cc_round_to_pages_u32(b->byte_length) >> PAGE_SHIFT;
    if (pages == 0U) {
        pages = 1U;
    }
    b->dirty = 0U;
    b->oldest_lsn = 0;
    b->newest_lsn = 0;
    scm = &g_scms[b->scm_idx];
    if (scm->dirty_pages >= pages) {
        scm->dirty_pages -= pages;
    } else {
        scm->dirty_pages = 0U;
    }
    if (g_dirty_pages >= pages) {
        g_dirty_pages -= pages;
    } else {
        g_dirty_pages = 0U;
    }
    if (b->vacb_idx != CC_INVALID_INDEX && !cc_vacb_has_dirty_bcb(b->vacb_idx)) {
        g_vacbs[b->vacb_idx].dirty = 0U;
    }
    return pages;
}

static void cc_unmap_scm_vacbs_beyond(uint32_t scm_idx, int64_t new_size) {
    uint32_t i;
    for (i = 0U; i < CC_MAX_VACBS; i++) {
        CC_VACB *v = &g_vacbs[i];
        if (v->scm_idx == scm_idx && v->file_offset >= new_size && v->active_count == 0U) {
            cc_lru_remove(i);
            v->scm_idx = CC_INVALID_INDEX;
            v->file_offset = 0;
            v->dirty = 0U;
            cc_free_list_push_tail(i);
        }
    }
}

static void cc_truncate_scm_bcbs_beyond(uint32_t scm_idx, int64_t new_size) {
    uint32_t cur = g_scms[scm_idx].bcb_head;
    while (cur != CC_INVALID_INDEX) {
        uint32_t next = g_bcbs[cur].next_in_scm;
        if (g_bcbs[cur].file_offset >= new_size && g_bcbs[cur].pin_count == 0U) {
            if (g_bcbs[cur].dirty) {
                cc_bcb_clear_dirty_internal(cur);
            }
            cc_bcb_free_internal(cur);
        }
        cur = next;
    }
}

/* ---- Exported VACB 256 KiB window math ---- */

WASM_EXPORT uint32_t CcVacbGranularity(void) {
    return VACB_MAPPING_GRANULARITY;
}

WASM_EXPORT uint32_t CcVacbOffsetShift(void) {
    return VACB_OFFSET_SHIFT;
}

WASM_EXPORT int64_t CcVacbBaseOffset(int64_t file_offset) {
    return cc_vacb_base_offset_i64(file_offset);
}

WASM_EXPORT uint32_t CcVacbWindowOffset(int64_t file_offset) {
    if (file_offset < 0) {
        return 0U;
    }
    return (uint32_t)((uint64_t)file_offset & VACB_OFFSET_MASK);
}

WASM_EXPORT uint32_t CcVacbWindowIndex(int64_t file_offset) {
    if (file_offset < 0) {
        return 0U;
    }
    return (uint32_t)((uint64_t)file_offset >> VACB_OFFSET_SHIFT);
}

WASM_EXPORT uint32_t CcVacbLevelIndex(int64_t file_offset, uint32_t level) {
    uint32_t shift;
    if (file_offset < 0 || level >= VACB_NUMBER_OF_LEVELS) {
        return 0U;
    }
    shift = VACB_OFFSET_SHIFT + (level * VACB_LEVEL_SHIFT);
    if (shift >= 64U) {
        return 0U;
    }
    return (uint32_t)(((uint64_t)file_offset >> shift) & VACB_LAST_INDEX_FOR_LEVEL);
}

WASM_EXPORT uint32_t CcVacbSpanCount(int64_t file_offset, uint32_t length) {
    uint64_t first;
    uint64_t last;
    if (file_offset < 0 || length == 0U) {
        return 0U;
    }
    first = (uint64_t)file_offset >> VACB_OFFSET_SHIFT;
    last = ((uint64_t)file_offset + (uint64_t)(length - 1U)) >> VACB_OFFSET_SHIFT;
    return (uint32_t)(last - first + 1ULL);
}

WASM_EXPORT uint32_t CcVacbClampedLength(int64_t file_offset, uint32_t length) {
    uint32_t within;
    uint32_t avail;
    if (file_offset < 0 || length == 0U) {
        return 0U;
    }
    within = (uint32_t)((uint64_t)file_offset & VACB_OFFSET_MASK);
    avail = VACB_MAPPING_GRANULARITY - within;
    return (length < avail) ? length : avail;
}

WASM_EXPORT uint32_t CcRoundToPages(uint32_t length) {
    return cc_round_to_pages_u32(length);
}

WASM_EXPORT int64_t CcAlignSectionSize(int64_t size, uint32_t modulo) {
    return cc_align_up_i64(size, modulo);
}

/* ---- Exported pool lifecycle and telemetry ---- */

WASM_EXPORT void CcReset(void) {
    g_initialized = 0U;
    cc_ensure_init();
}

WASM_EXPORT uint32_t CcGetVacbPoolSize(void) {
    return CC_MAX_VACBS;
}

WASM_EXPORT uint32_t CcGetVacbFreeCount(void) {
    uint32_t count = 0U;
    uint32_t cur;
    cc_ensure_init();
    cur = g_free_head;
    while (cur != CC_INVALID_INDEX) {
        count += 1U;
        cur = g_vacbs[cur].lru_next;
    }
    return count;
}

WASM_EXPORT uint32_t CcGetVacbActiveCount(void) {
    uint32_t i;
    uint32_t count = 0U;
    cc_ensure_init();
    for (i = 0U; i < CC_MAX_VACBS; i++) {
        if (g_vacbs[i].active_count > 0U) {
            count += 1U;
        }
    }
    return count;
}

WASM_EXPORT uint32_t CcGetVacbReclaimableCount(void) {
    uint32_t count = 0U;
    uint32_t cur;
    cc_ensure_init();
    cur = g_lru_head;
    while (cur != CC_INVALID_INDEX) {
        count += 1U;
        cur = g_vacbs[cur].lru_next;
    }
    return count;
}

WASM_EXPORT uint32_t CcGetVacbHitCount(void) {
    cc_ensure_init();
    return g_vacb_hits;
}

WASM_EXPORT uint32_t CcGetVacbMissCount(void) {
    cc_ensure_init();
    return g_vacb_misses;
}

WASM_EXPORT uint32_t CcGetVacbEvictionCount(void) {
    cc_ensure_init();
    return g_vacb_evictions;
}

WASM_EXPORT uint32_t CcGetVacbDirtyEvictionCount(void) {
    cc_ensure_init();
    return g_dirty_evictions;
}

WASM_EXPORT uint32_t CcGetDirtyPageCount(void) {
    cc_ensure_init();
    return g_dirty_pages;
}

WASM_EXPORT uint32_t CcGetTotalBcbCount(void) {
    cc_ensure_init();
    return g_active_bcbs;
}

/* ---- Exported SHARED_CACHE_MAP / PRIVATE_CACHE_MAP (fssup.c) ---- */

WASM_EXPORT uint32_t CcInitializeCacheMap(
    uint32_t file_id,
    int64_t  file_size,
    int64_t  allocation_size,
    int64_t  valid_data_length,
    BYTE     pin_access,
    uint32_t file_flags
) {
    uint32_t i;
    uint32_t scm_idx = CC_INVALID_INDEX;
    CC_SHARED_CACHE_MAP *scm;

    (void)pin_access;
    (void)file_flags;
    cc_ensure_init();

    if (file_size < 0 || allocation_size < 0 || valid_data_length < 0) {
        return 0U;
    }

    for (i = 0U; i < CC_MAX_SHARED_MAPS; i++) {
        if (g_scms[i].in_use && g_scms[i].file_id == file_id) {
            scm_idx = i;
            break;
        }
    }

    if (scm_idx != CC_INVALID_INDEX) {
        g_scms[scm_idx].open_count += 1U;
        return scm_idx + 1U;
    }

    for (i = 0U; i < CC_MAX_SHARED_MAPS; i++) {
        if (!g_scms[i].in_use) {
            scm_idx = i;
            break;
        }
    }
    if (scm_idx == CC_INVALID_INDEX) {
        return 0U;
    }

    scm = &g_scms[scm_idx];
    cc_zero(scm, sizeof(*scm));
    scm->node_type_code = (uint16_t)CACHE_NTC_SHARED_CACHE_MAP;
    scm->node_byte_size = (uint16_t)sizeof(CC_SHARED_CACHE_MAP);
    scm->in_use = 1U;
    scm->file_id = file_id;
    scm->open_count = 1U;
    scm->bcb_head = CC_INVALID_INDEX;
    scm->file_size = file_size;
    scm->valid_data_length = (valid_data_length <= file_size) ? valid_data_length : file_size;
    scm->valid_data_goal = scm->valid_data_length;
    scm->section_size = cc_align_up_i64(
        (allocation_size > file_size) ? allocation_size : file_size,
        DEFAULT_CREATE_MODULO
    );
    if (scm->section_size == 0) {
        scm->section_size = (int64_t)DEFAULT_CREATE_MODULO;
    }
    return scm_idx + 1U;
}

WASM_EXPORT uint32_t CcUninitializeCacheMap(uint32_t scm_handle, int64_t truncate_size) {
    uint32_t scm_idx = cc_valid_scm(scm_handle);
    CC_SHARED_CACHE_MAP *scm;
    uint32_t cur;
    uint32_t i;

    if (scm_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    scm = &g_scms[scm_idx];

    if (truncate_size >= 0 && truncate_size < scm->file_size) {
        scm->file_size = truncate_size;
        if (scm->valid_data_length > truncate_size) {
            scm->valid_data_length = truncate_size;
        }
        if (scm->valid_data_goal > truncate_size) {
            scm->valid_data_goal = truncate_size;
        }
        cc_truncate_scm_bcbs_beyond(scm_idx, truncate_size);
        cc_unmap_scm_vacbs_beyond(scm_idx, truncate_size);
    }

    if (scm->open_count > 1U) {
        scm->open_count -= 1U;
        return 0U;
    }

    /* Tear down unpinned BCBs and unreferenced VACBs belonging to this map. */
    cur = scm->bcb_head;
    while (cur != CC_INVALID_INDEX) {
        uint32_t next = g_bcbs[cur].next_in_scm;
        if (g_bcbs[cur].pin_count == 0U) {
            if (g_bcbs[cur].dirty) {
                cc_bcb_clear_dirty_internal(cur);
            }
            cc_bcb_free_internal(cur);
        }
        cur = next;
    }

    for (i = 0U; i < CC_MAX_PRIVATE_MAPS; i++) {
        if (g_pcms[i].in_use && g_pcms[i].scm_idx == scm_idx) {
            g_pcms[i].in_use = 0U;
        }
    }

    cc_unmap_scm_vacbs_beyond(scm_idx, 0);

    scm->open_count = 0U;
    scm->in_use = 0U;
    scm->bcb_head = CC_INVALID_INDEX;
    return 1U;
}

WASM_EXPORT uint32_t CcIsFileCached(uint32_t file_id) {
    uint32_t i;
    cc_ensure_init();
    for (i = 0U; i < CC_MAX_SHARED_MAPS; i++) {
        if (g_scms[i].in_use && g_scms[i].file_id == file_id && g_scms[i].open_count > 0U) {
            return 1U;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t CcSetFileSizes(
    uint32_t scm_handle,
    int64_t  allocation_size,
    int64_t  file_size,
    int64_t  valid_data_length
) {
    uint32_t scm_idx = cc_valid_scm(scm_handle);
    CC_SHARED_CACHE_MAP *scm;
    int64_t old_size;
    int64_t target_section;

    if (scm_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    if (allocation_size < 0 || file_size < 0 || valid_data_length < 0) {
        return 0U;
    }

    scm = &g_scms[scm_idx];
    old_size = scm->file_size;

    scm->file_size = file_size;
    scm->valid_data_length = (valid_data_length <= file_size) ? valid_data_length : file_size;
    scm->valid_data_goal = scm->valid_data_length;

    target_section = (allocation_size > file_size) ? allocation_size : file_size;
    if (target_section > scm->section_size) {
        scm->section_size = cc_align_up_i64(target_section, DEFAULT_EXTEND_MODULO);
    }

    if (file_size < old_size) {
        cc_truncate_scm_bcbs_beyond(scm_idx, file_size);
        cc_unmap_scm_vacbs_beyond(scm_idx, file_size);
    }
    return 1U;
}

WASM_EXPORT int64_t CcGetSharedMapFileSize(uint32_t scm_handle) {
    uint32_t idx = cc_valid_scm(scm_handle);
    return (idx != CC_INVALID_INDEX) ? g_scms[idx].file_size : -1;
}

WASM_EXPORT int64_t CcGetSharedMapSectionSize(uint32_t scm_handle) {
    uint32_t idx = cc_valid_scm(scm_handle);
    return (idx != CC_INVALID_INDEX) ? g_scms[idx].section_size : -1;
}

WASM_EXPORT int64_t CcGetSharedMapValidDataLength(uint32_t scm_handle) {
    uint32_t idx = cc_valid_scm(scm_handle);
    return (idx != CC_INVALID_INDEX) ? g_scms[idx].valid_data_length : -1;
}

WASM_EXPORT uint32_t CcGetSharedMapOpenCount(uint32_t scm_handle) {
    uint32_t idx = cc_valid_scm(scm_handle);
    return (idx != CC_INVALID_INDEX) ? g_scms[idx].open_count : 0U;
}

WASM_EXPORT uint32_t CcGetSharedMapDirtyPages(uint32_t scm_handle) {
    uint32_t idx = cc_valid_scm(scm_handle);
    return (idx != CC_INVALID_INDEX) ? g_scms[idx].dirty_pages : 0U;
}

WASM_EXPORT uint32_t CcGetSharedMapFlags(uint32_t scm_handle) {
    uint32_t idx = cc_valid_scm(scm_handle);
    return (idx != CC_INVALID_INDEX) ? g_scms[idx].flags : 0U;
}

WASM_EXPORT uint32_t CcSetSharedMapFlags(uint32_t scm_handle, uint32_t flags) {
    uint32_t idx = cc_valid_scm(scm_handle);
    if (idx == CC_INVALID_INDEX) {
        return 0U;
    }
    g_scms[idx].flags = flags & (DISABLE_READ_AHEAD | DISABLE_WRITE_BEHIND |
                                 MODIFIED_WRITE_DISABLED | READ_AHEAD_ENABLED);
    return 1U;
}

WASM_EXPORT uint32_t CcOpenPrivateCacheMap(uint32_t scm_handle, uint32_t file_flags) {
    uint32_t scm_idx = cc_valid_scm(scm_handle);
    uint32_t i;
    CC_PRIVATE_CACHE_MAP *pcm;

    if (scm_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    for (i = 0U; i < CC_MAX_PRIVATE_MAPS; i++) {
        if (!g_pcms[i].in_use) {
            pcm = &g_pcms[i];
            cc_zero(pcm, sizeof(*pcm));
            pcm->node_type_code = (uint16_t)CACHE_NTC_PRIVATE_CACHE_MAP;
            pcm->in_use = 1U;
            pcm->scm_idx = scm_idx;
            pcm->file_flags = file_flags;
            pcm->read_ahead_mask = DEFAULT_READ_AHEAD_GRANULARITY - 1U;
            return i + 1U;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t CcClosePrivateCacheMap(uint32_t pcm_handle) {
    uint32_t idx = cc_valid_pcm(pcm_handle);
    if (idx == CC_INVALID_INDEX) {
        return 0U;
    }
    g_pcms[idx].in_use = 0U;
    return 1U;
}

WASM_EXPORT uint32_t CcSetReadAheadGranularity(uint32_t pcm_handle, uint32_t granularity) {
    uint32_t idx = cc_valid_pcm(pcm_handle);
    uint32_t g;
    if (idx == CC_INVALID_INDEX) {
        return 0U;
    }
    g = PAGE_SIZE;
    while (g < granularity && g < MAX_READ_AHEAD) {
        g <<= 1U;
    }
    if (g > MAX_READ_AHEAD) {
        g = MAX_READ_AHEAD;
    }
    g_pcms[idx].read_ahead_mask = g - 1U;
    return g;
}

/* ---- Exported VACB pool operations (vacbsup.c) ---- */

WASM_EXPORT uint32_t CcGetVirtualAddress(uint32_t scm_handle, int64_t file_offset) {
    uint32_t scm_idx = cc_valid_scm(scm_handle);
    uint32_t vacb_idx;
    if (scm_idx == CC_INVALID_INDEX || file_offset < 0) {
        return 0U;
    }
    vacb_idx = cc_vacb_acquire_internal(scm_idx, file_offset);
    return (vacb_idx != CC_INVALID_INDEX) ? (vacb_idx + 1U) : 0U;
}

WASM_EXPORT uint32_t CcGetVirtualAddressIfMapped(uint32_t scm_handle, int64_t file_offset) {
    uint32_t scm_idx = cc_valid_scm(scm_handle);
    int64_t base_offset;
    uint32_t vacb_idx;
    CC_VACB *v;
    if (scm_idx == CC_INVALID_INDEX || file_offset < 0) {
        return 0U;
    }
    base_offset = cc_vacb_base_offset_i64(file_offset);
    vacb_idx = cc_find_vacb(scm_idx, base_offset);
    if (vacb_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    v = &g_vacbs[vacb_idx];
    g_vacb_hits += 1U;
    if (v->active_count == 0U) {
        cc_lru_remove(vacb_idx);
        g_scms[scm_idx].vacb_active_count += 1U;
    }
    v->active_count += 1U;
    return vacb_idx + 1U;
}

WASM_EXPORT int32_t CcFreeVirtualAddress(uint32_t vacb_handle) {
    uint32_t vacb_idx = cc_valid_vacb(vacb_handle);
    if (vacb_idx == CC_INVALID_INDEX || g_vacbs[vacb_idx].active_count == 0U) {
        return -1;
    }
    cc_vacb_release_internal(vacb_idx);
    return (int32_t)g_vacbs[vacb_idx].active_count;
}

WASM_EXPORT uint32_t CcUnmapVacb(uint32_t vacb_handle) {
    uint32_t vacb_idx = cc_valid_vacb(vacb_handle);
    CC_VACB *v;
    if (vacb_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    v = &g_vacbs[vacb_idx];
    if (v->active_count != 0U || v->scm_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    cc_lru_remove(vacb_idx);
    v->scm_idx = CC_INVALID_INDEX;
    v->file_offset = 0;
    v->dirty = 0U;
    cc_free_list_push_tail(vacb_idx);
    return 1U;
}

WASM_EXPORT uint32_t CcMarkVacbDirty(uint32_t vacb_handle, BYTE dirty) {
    uint32_t vacb_idx = cc_valid_vacb(vacb_handle);
    if (vacb_idx == CC_INVALID_INDEX || g_vacbs[vacb_idx].scm_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    g_vacbs[vacb_idx].dirty = dirty ? 1U : 0U;
    return 1U;
}

WASM_EXPORT uint32_t CcGetVacbBaseAddress(uint32_t vacb_handle) {
    uint32_t idx = cc_valid_vacb(vacb_handle);
    return (idx != CC_INVALID_INDEX) ? g_vacbs[idx].base_address : 0U;
}

WASM_EXPORT int64_t CcGetVacbFileOffset(uint32_t vacb_handle) {
    uint32_t idx = cc_valid_vacb(vacb_handle);
    return (idx != CC_INVALID_INDEX) ? g_vacbs[idx].file_offset : -1;
}

WASM_EXPORT uint32_t CcGetVacbActiveCountByHandle(uint32_t vacb_handle) {
    uint32_t idx = cc_valid_vacb(vacb_handle);
    return (idx != CC_INVALID_INDEX) ? g_vacbs[idx].active_count : 0U;
}

WASM_EXPORT uint32_t CcGetVacbDirty(uint32_t vacb_handle) {
    uint32_t idx = cc_valid_vacb(vacb_handle);
    return (idx != CC_INVALID_INDEX) ? (uint32_t)g_vacbs[idx].dirty : 0U;
}

WASM_EXPORT uint32_t CcGetVacbOwner(uint32_t vacb_handle) {
    uint32_t idx = cc_valid_vacb(vacb_handle);
    if (idx == CC_INVALID_INDEX || g_vacbs[idx].scm_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    return g_vacbs[idx].scm_idx + 1U;
}

/* ---- Exported BCB pin/unpin/dirty/flush state machine ---- */

WASM_EXPORT uint32_t CcPinRead(
    uint32_t scm_handle,
    int64_t  file_offset,
    uint32_t length,
    uint32_t flags
) {
    uint32_t scm_idx = cc_valid_scm(scm_handle);
    int64_t beyond;
    uint32_t cur;
    uint32_t i;
    uint32_t bcb_idx = CC_INVALID_INDEX;
    uint32_t vacb_idx;
    CC_BCB *b;

    if (scm_idx == CC_INVALID_INDEX || file_offset < 0 || length == 0U) {
        return 0U;
    }
    beyond = file_offset + (int64_t)length;

    /* Search existing BCBs for this range (list is descending by FileOffset). */
    cur = g_scms[scm_idx].bcb_head;
    while (cur != CC_INVALID_INDEX) {
        b = &g_bcbs[cur];
        if (b->file_offset <= file_offset && b->beyond_last_byte >= beyond) {
            b->pin_count += 1U;
            return cur + 1U;
        }
        cur = b->next_in_scm;
    }

    if (flags & PIN_IF_BCB) {
        return 0U;
    }

    for (i = 0U; i < CC_MAX_BCBS; i++) {
        if (!g_bcbs[i].in_use) {
            bcb_idx = i;
            break;
        }
    }
    if (bcb_idx == CC_INVALID_INDEX) {
        return 0U;
    }

    vacb_idx = cc_vacb_acquire_internal(scm_idx, file_offset);
    if (vacb_idx == CC_INVALID_INDEX) {
        return 0U;
    }

    b = &g_bcbs[bcb_idx];
    cc_zero(b, sizeof(*b));
    b->node_type_code = (uint16_t)CACHE_NTC_BCB;
    b->in_use = 1U;
    b->dirty = 0U;
    b->scm_idx = scm_idx;
    b->vacb_idx = vacb_idx;
    b->file_offset = file_offset;
    b->byte_length = length;
    b->beyond_last_byte = beyond;
    b->pin_count = 1U;
    b->prev_in_scm = CC_INVALID_INDEX;
    b->next_in_scm = CC_INVALID_INDEX;

    cc_bcb_insert_descending(scm_idx, bcb_idx);
    g_active_bcbs += 1U;
    return bcb_idx + 1U;
}

WASM_EXPORT uint32_t CcSetDirtyPinnedData(uint32_t bcb_handle, int64_t lsn) {
    uint32_t bcb_idx = cc_valid_bcb(bcb_handle);
    CC_BCB *b;
    uint32_t pages;

    if (bcb_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    b = &g_bcbs[bcb_idx];

    if (!b->dirty) {
        pages = cc_round_to_pages_u32(b->byte_length) >> PAGE_SHIFT;
        if (pages == 0U) {
            pages = 1U;
        }
        b->dirty = 1U;
        if (lsn != 0) {
            b->oldest_lsn = lsn;
            b->newest_lsn = lsn;
        }
        g_scms[b->scm_idx].dirty_pages += pages;
        g_dirty_pages += pages;
        if (b->vacb_idx != CC_INVALID_INDEX) {
            g_vacbs[b->vacb_idx].dirty = 1U;
        }
    } else if (lsn != 0) {
        b->newest_lsn = lsn;
    }
    return 1U;
}

WASM_EXPORT int32_t CcUnpinData(uint32_t bcb_handle) {
    uint32_t bcb_idx = cc_valid_bcb(bcb_handle);
    CC_BCB *b;
    int32_t remaining;

    if (bcb_idx == CC_INVALID_INDEX) {
        return -1;
    }
    b = &g_bcbs[bcb_idx];
    if (b->pin_count == 0U) {
        return -1;
    }
    b->pin_count -= 1U;
    remaining = (int32_t)b->pin_count;

    /* Per NT 5.1 cc.h: BCB is freed only when PinCount reaches 0 and not Dirty. */
    if (b->pin_count == 0U && !b->dirty) {
        cc_bcb_free_internal(bcb_idx);
    }
    return remaining;
}

WASM_EXPORT uint32_t CcRepinBcb(uint32_t bcb_handle) {
    uint32_t bcb_idx = cc_valid_bcb(bcb_handle);
    if (bcb_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    g_bcbs[bcb_idx].pin_count += 1U;
    g_bcbs[bcb_idx].repin_count += 1U;
    return g_bcbs[bcb_idx].pin_count;
}

WASM_EXPORT int32_t CcUnpinRepinnedBcb(uint32_t bcb_handle, BYTE write_through) {
    uint32_t bcb_idx = cc_valid_bcb(bcb_handle);
    CC_BCB *b;
    int32_t remaining;

    if (bcb_idx == CC_INVALID_INDEX) {
        return -1;
    }
    b = &g_bcbs[bcb_idx];
    if (b->pin_count == 0U) {
        return -1;
    }
    b->pin_count -= 1U;
    remaining = (int32_t)b->pin_count;

    if (b->pin_count == 0U) {
        if (write_through && b->dirty) {
            cc_bcb_clear_dirty_internal(bcb_idx);
        }
        if (!b->dirty) {
            cc_bcb_free_internal(bcb_idx);
        }
    }
    return remaining;
}

WASM_EXPORT uint32_t CcFlushCache(
    uint32_t scm_handle,
    int64_t  file_offset,
    uint32_t length,
    BYTE     has_range
) {
    uint32_t scm_idx = cc_valid_scm(scm_handle);
    uint32_t cur;
    uint32_t flushed_pages = 0U;
    int64_t range_end;

    if (scm_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    if (has_range && (file_offset < 0 || length == 0U)) {
        return 0U;
    }
    range_end = file_offset + (int64_t)length;

    cur = g_scms[scm_idx].bcb_head;
    while (cur != CC_INVALID_INDEX) {
        uint32_t next = g_bcbs[cur].next_in_scm;
        CC_BCB *b = &g_bcbs[cur];
        uint32_t in_range = 1U;
        if (has_range) {
            if (b->beyond_last_byte <= file_offset || b->file_offset >= range_end) {
                in_range = 0U;
            }
        }
        if (in_range && b->dirty) {
            flushed_pages += cc_bcb_clear_dirty_internal(cur);
            if (b->pin_count == 0U) {
                cc_bcb_free_internal(cur);
            }
        }
        cur = next;
    }
    return flushed_pages;
}

WASM_EXPORT uint32_t CcGetBcbPinCount(uint32_t bcb_handle) {
    uint32_t idx = cc_valid_bcb(bcb_handle);
    return (idx != CC_INVALID_INDEX) ? g_bcbs[idx].pin_count : 0U;
}

WASM_EXPORT uint32_t CcGetBcbDirty(uint32_t bcb_handle) {
    uint32_t idx = cc_valid_bcb(bcb_handle);
    return (idx != CC_INVALID_INDEX) ? (uint32_t)g_bcbs[idx].dirty : 0U;
}

WASM_EXPORT int64_t CcGetBcbFileOffset(uint32_t bcb_handle) {
    uint32_t idx = cc_valid_bcb(bcb_handle);
    return (idx != CC_INVALID_INDEX) ? g_bcbs[idx].file_offset : -1;
}

WASM_EXPORT uint32_t CcGetBcbByteLength(uint32_t bcb_handle) {
    uint32_t idx = cc_valid_bcb(bcb_handle);
    return (idx != CC_INVALID_INDEX) ? g_bcbs[idx].byte_length : 0U;
}

WASM_EXPORT int64_t CcGetBcbOldestLsn(uint32_t bcb_handle) {
    uint32_t idx = cc_valid_bcb(bcb_handle);
    return (idx != CC_INVALID_INDEX) ? g_bcbs[idx].oldest_lsn : 0;
}

WASM_EXPORT int64_t CcGetBcbNewestLsn(uint32_t bcb_handle) {
    uint32_t idx = cc_valid_bcb(bcb_handle);
    return (idx != CC_INVALID_INDEX) ? g_bcbs[idx].newest_lsn : 0;
}

WASM_EXPORT uint32_t CcGetBcbVacb(uint32_t bcb_handle) {
    uint32_t idx = cc_valid_bcb(bcb_handle);
    if (idx == CC_INVALID_INDEX || g_bcbs[idx].vacb_idx == CC_INVALID_INDEX) {
        return 0U;
    }
    return g_bcbs[idx].vacb_idx + 1U;
}

/* ---- Exported sequential read-ahead heuristic (cachesub.c) ---- */

WASM_EXPORT uint32_t CcScheduleReadAhead(
    uint32_t pcm_handle,
    int64_t  file_offset,
    uint32_t length
) {
    uint32_t pcm_idx = cc_valid_pcm(pcm_handle);
    CC_PRIVATE_CACHE_MAP *pcm;
    CC_SHARED_CACHE_MAP *scm;
    int64_t new_offset;
    int64_t new_beyond;
    int64_t ra_offset1;
    int64_t ra_offset2;
    uint32_t ra_size;
    uint32_t changed = 0U;
    uint64_t mask;

    if (pcm_idx == CC_INVALID_INDEX || file_offset < 0 || length == 0U) {
        return 0U;
    }
    pcm = &g_pcms[pcm_idx];
    scm = &g_scms[pcm->scm_idx];

    if (!scm->in_use || (scm->flags & DISABLE_READ_AHEAD) ||
        (pcm->file_flags & FO_RANDOM_ACCESS)) {
        return 0U;
    }

    mask = (uint64_t)pcm->read_ahead_mask;
    new_offset = file_offset;
    new_beyond = file_offset + (int64_t)length;

    ra_size = (length + pcm->read_ahead_mask) & ~pcm->read_ahead_mask;
    if (ra_size > MAX_READ_AHEAD) {
        ra_size = MAX_READ_AHEAD;
    }
    ra_offset2 = (int64_t)((uint64_t)(new_beyond + (int64_t)ra_size) & ~mask);

    if (pcm->file_flags & FO_SEQUENTIAL_ONLY) {
        /* Case 0: FO_SEQUENTIAL_ONLY high-water mark */
        if (ra_offset2 >= pcm->read_ahead_offset[1]) {
            if (file_offset == 0 &&
                pcm->read_ahead_mask > (PAGE_SIZE - 1U) &&
                (length + PAGE_SIZE - 1U) <= pcm->read_ahead_mask) {
                ra_offset1 = (int64_t)cc_round_to_pages_u32(length);
                pcm->read_ahead_length[0] = ra_size - (uint32_t)ra_offset1;
                ra_offset2 = (int64_t)ra_size;
            } else {
                ra_offset1 = pcm->read_ahead_offset[1] + (int64_t)ra_size;
                if (ra_offset2 > ra_offset1) {
                    ra_offset1 = ra_offset2;
                }
                pcm->read_ahead_length[0] = ra_size;
                ra_offset2 = ra_offset1 + (int64_t)ra_size;
            }
            pcm->read_ahead_offset[0] = ra_offset1;
            pcm->read_ahead_offset[1] = ra_offset2;
            pcm->read_ahead_length[1] = ra_size;
            changed = 1U;
        }
    } else if ((((uint64_t)new_offset & ~(uint64_t)NOISE_BITS) ==
                ((uint64_t)pcm->beyond_last_byte2 & ~(uint64_t)NOISE_BITS)) &&
               (((uint64_t)pcm->file_offset2 & ~(uint64_t)NOISE_BITS) ==
                ((uint64_t)pcm->beyond_last_byte1 & ~(uint64_t)NOISE_BITS))) {
        /* Case 1: three sequential reads (or initial read at offset 0) */
        if (file_offset == 0 &&
            pcm->read_ahead_mask > (PAGE_SIZE - 1U) &&
            (length + PAGE_SIZE - 1U) <= pcm->read_ahead_mask) {
            ra_offset2 = (int64_t)cc_round_to_pages_u32(length);
        }
        if (ra_offset2 != pcm->read_ahead_offset[1]) {
            pcm->read_ahead_offset[1] = ra_offset2;
            pcm->read_ahead_length[1] = ra_size;
            changed = 1U;
        }
    } else if ((new_offset - pcm->file_offset2) == (pcm->file_offset2 - pcm->file_offset1)) {
        /* Case 2: constant stride (positive or negative) */
        int64_t pred = (new_offset * 2) - pcm->file_offset2;
        if (pred >= 0) {
            uint32_t adj_len = length + (uint32_t)((uint64_t)pred & (PAGE_SIZE - 1U));
            pred = (int64_t)((uint64_t)pred & ~(uint64_t)(PAGE_SIZE - 1U));
            pcm->read_ahead_offset[1] = pred;
            adj_len = cc_round_to_pages_u32(adj_len);
            if (adj_len > MAX_READ_AHEAD) {
                adj_len = MAX_READ_AHEAD;
            }
            pcm->read_ahead_length[1] = adj_len;
            changed = 1U;
        }
    }

    /* Advance read-ahead history window. */
    pcm->file_offset1 = pcm->file_offset2;
    pcm->beyond_last_byte1 = pcm->beyond_last_byte2;
    pcm->file_offset2 = new_offset;
    pcm->beyond_last_byte2 = new_beyond;

    /* Clamp scheduled read-ahead to file size if known. */
    if (changed && scm->file_size > 0) {
        if (pcm->read_ahead_offset[1] >= scm->file_size) {
            pcm->read_ahead_length[1] = 0U;
            changed = 0U;
        } else if (pcm->read_ahead_offset[1] + (int64_t)pcm->read_ahead_length[1] > scm->file_size) {
            pcm->read_ahead_length[1] = (uint32_t)(scm->file_size - pcm->read_ahead_offset[1]);
        }
    }

    if (!changed || (pcm->ulong_flags & PRIVATE_CACHE_MAP_READ_AHEAD_ACTIVE)) {
        return 0U;
    }
    pcm->ulong_flags |= (PRIVATE_CACHE_MAP_READ_AHEAD_ACTIVE | PRIVATE_CACHE_MAP_READ_AHEAD_ENABLED);
    return 1U;
}

WASM_EXPORT uint32_t CcCompleteReadAhead(uint32_t pcm_handle) {
    uint32_t idx = cc_valid_pcm(pcm_handle);
    if (idx == CC_INVALID_INDEX) {
        return 0U;
    }
    g_pcms[idx].ulong_flags &= ~PRIVATE_CACHE_MAP_READ_AHEAD_ACTIVE;
    return 1U;
}

WASM_EXPORT int64_t CcGetReadAheadOffset(uint32_t pcm_handle, uint32_t slot) {
    uint32_t idx = cc_valid_pcm(pcm_handle);
    if (idx == CC_INVALID_INDEX || slot > 1U) {
        return -1;
    }
    return g_pcms[idx].read_ahead_offset[slot];
}

WASM_EXPORT uint32_t CcGetReadAheadLength(uint32_t pcm_handle, uint32_t slot) {
    uint32_t idx = cc_valid_pcm(pcm_handle);
    if (idx == CC_INVALID_INDEX || slot > 1U) {
        return 0U;
    }
    return g_pcms[idx].read_ahead_length[slot];
}

WASM_EXPORT uint32_t CcGetReadAheadFlags(uint32_t pcm_handle) {
    uint32_t idx = cc_valid_pcm(pcm_handle);
    return (idx != CC_INVALID_INDEX) ? g_pcms[idx].ulong_flags : 0U;
}
