/*
 * NT 5.1 TCP/IP driver common pool helpers ported to freestanding C/WASM.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/common/fsbpool.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/inc/fsbpool.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/common/pplasl.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/driver/inc/pplasl.h
 *
 * Covers:
 *   - Fixed-Size Block (FSB) pool allocator, free, scavenging, and stats.
 *   - Per-processor lookaside list (PPL) allocator, free, and depth tuning.
 *
 * Freestanding constraints:
 *   - All exported parameters and return values use uint32_t.
 *   - Large buffers live in static BSS (WASM stack is 64 KiB).
 *   - Explicit byte loops avoid compiler-emitted memcpy/memset imports.
 *   - Pure 32-bit arithmetic avoids 64-bit compiler-rt helpers.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define TCPCOMMON_EXPORT __attribute__((visibility("default")))

/* Constants from fsbpool.c */
#define FSB_SCAVENGE_PERIOD_IN_SECONDS       30U
#define FSB_MINIMUM_PAGE_LIFETIME_IN_SECONDS 20U
#define FSB_MAX_CACHE_LINE_SIZE              64U
#define FSB_PAGE_SIZE                        4096U
#define FSB_PAGE_MASK                        (FSB_PAGE_SIZE - 1U)
#define FSB_POOL_TAG_HEADER                  0x20627346U /* ' bsF' */
#define FSB_DEFAULT_TIME_INCREMENT_HNS       156250U     /* 15.625 ms in 100ns units */
#define FSB_MAX_CONVERT_SECONDS              430U        /* ASSERT(Seconds < 430) in fsbpool.c */

/* NT 5.1 x86 FSB_PAGE_HEADER is 32 bytes (4+8+2+2+8+8) */
#define FSB_PAGE_HEADER_SIZE                 32U

/* Static arena bounds */
#define TCPCOMMON_MAX_CPUS                   8U
#define FSB_MAX_POOLS                        8U
#define FSB_MAX_PAGES                        64U
#define FSB_NULL_LINK                        0xFFFFFFFFU

/* Stat IDs for fsb_get_stat */
#define FSB_STAT_TAG                         0U
#define FSB_STAT_CALLER_BLOCK_SIZE           1U
#define FSB_STAT_ALIGNED_BLOCK_SIZE          2U
#define FSB_STAT_BLOCKS_PER_PAGE             3U
#define FSB_STAT_FREE_LINK_OFFSET            4U
#define FSB_STAT_TOTAL_BLOCKS_ALLOCATED      5U
#define FSB_STAT_TOTAL_BLOCKS_FREED          6U
#define FSB_STAT_PEAK_BLOCKS_IN_USE          7U
#define FSB_STAT_TOTAL_PAGES_ALLOCATED       8U
#define FSB_STAT_TOTAL_PAGES_FREED           9U
#define FSB_STAT_PEAK_PAGES_IN_USE           10U
#define FSB_STAT_NEXT_SCAVENGE_TICK          11U
#define FSB_STAT_ACTIVE_PAGES_NORMAL         12U
#define FSB_STAT_ACTIVE_PAGES_USED           13U

/* Constants for pplasl.c */
#define PPL_MAX_POOLS                        8U
#define PPL_MAX_LISTS_PER_POOL               (TCPCOMMON_MAX_CPUS + 1U)
#define PPL_DEFAULT_MINIMUM_DEPTH            4U
#define PPL_DEFAULT_MAXIMUM_DEPTH            256U
#define PPL_MAX_BACKING_SLOTS                512U
#define PPL_MAX_ENTRY_SIZE                   256U
#define PPL_NULL_INDEX                       0xFFFFFFFFU

/* Stat IDs for ppl_get_stat */
#define PPL_STAT_DEPTH                       0U
#define PPL_STAT_MAX_DEPTH                   1U
#define PPL_STAT_CURRENT_DEPTH               2U
#define PPL_STAT_TOTAL_ALLOCATES             3U
#define PPL_STAT_ALLOCATE_MISSES             4U
#define PPL_STAT_TOTAL_FREES                 5U
#define PPL_STAT_FREE_MISSES                 6U
#define PPL_STAT_BACKING_ALLOCS              7U
#define PPL_STAT_BACKING_FREES               8U
#define PPL_STAT_ENTRY_SIZE                  9U
#define PPL_STAT_TAG                         10U
#define PPL_STAT_FLAGS                       11U
#define PPL_STAT_LIST_COUNT                  12U

/* Simulated kernel state */
static uint32_t g_num_cpus = 1U;
static uint32_t g_current_cpu = 0U;
static uint32_t g_tick_count = 1U;
static uint32_t g_time_increment_hns = FSB_DEFAULT_TIME_INCREMENT_HNS;

/* --------------------------------------------------------------------------
 * FSB pool structures (mirroring fsbpool.c)
 * -------------------------------------------------------------------------- */

typedef struct fsb_cpu_pool {
    uint32_t page_list_head;
    uint32_t page_list_tail;
    uint32_t used_list_head;
    uint32_t used_list_tail;
    uint32_t next_scavenge_tick;
    uint32_t owner_cpu;
    uint32_t total_blocks_allocated;
    uint32_t total_blocks_freed;
    uint32_t peak_blocks_in_use;
    uint32_t total_pages_allocated;
    uint32_t total_pages_freed;
    uint32_t peak_pages_in_use;
} fsb_cpu_pool_t;

typedef struct fsb_pool {
    uint32_t in_use;
    uint32_t tag;
    uint16_t caller_block_size;
    uint16_t aligned_block_size;
    uint16_t blocks_per_page;
    uint16_t free_block_link_offset;
    uint32_t num_cpus;
    fsb_cpu_pool_t cpus[TCPCOMMON_MAX_CPUS];
} fsb_pool_t;

typedef struct fsb_page_meta {
    uint32_t in_use;
    uint32_t pool_idx;
    uint32_t owner_cpu;
    uint32_t prev_link;
    uint32_t next_link;
    uint16_t blocks_built;
    uint16_t on_used_page_list;
    uint32_t free_list_head;
    uint32_t free_list_depth;
    uint32_t last_used_tick;
} fsb_page_meta_t;

static fsb_pool_t g_fsb_pools[FSB_MAX_POOLS];
static fsb_page_meta_t g_fsb_pages[FSB_MAX_PAGES];
static uint8_t __attribute__((aligned(4096))) g_fsb_page_mem[FSB_MAX_PAGES][FSB_PAGE_SIZE];

/* --------------------------------------------------------------------------
 * PPL structures (mirroring pplasl.c)
 * -------------------------------------------------------------------------- */

typedef struct ppl_lookaside {
    uint32_t list_head;
    uint16_t current_depth;
    uint16_t depth;
    uint16_t max_depth;
    uint16_t pad;
    uint32_t total_allocates;
    uint32_t allocate_misses;
    uint32_t total_frees;
    uint32_t free_misses;
    uint32_t last_total_allocates;
    uint32_t last_allocate_misses;
    uint32_t backing_allocs;
    uint32_t backing_frees;
} ppl_lookaside_t;

typedef struct ppl_pool {
    uint32_t in_use;
    uint32_t flags;
    uint32_t size;
    uint32_t aligned_size;
    uint32_t tag;
    uint32_t num_cpus;
    uint32_t num_lists;
    uint32_t last_from_list;
    uint32_t backing_free_head;
    uint32_t backing_used_count;
    uint32_t max_slots;
    ppl_lookaside_t lists[PPL_MAX_LISTS_PER_POOL];
} ppl_pool_t;

static ppl_pool_t g_ppl_pools[PPL_MAX_POOLS];
static uint8_t __attribute__((aligned(16)))
    g_ppl_slots[PPL_MAX_POOLS][PPL_MAX_BACKING_SLOTS][PPL_MAX_ENTRY_SIZE];

/* --------------------------------------------------------------------------
 * Freestanding utility helpers
 * -------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t align_up_pow2(uint32_t val, uint32_t align) {
    uint32_t mask = align - 1U;
    return (val + mask) & ~mask;
}

static uint32_t read_u32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8U) |
           ((uint32_t)p[2] << 16U) |
           ((uint32_t)p[3] << 24U);
}

static void write_u32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8U) & 0xFFU);
    p[2] = (uint8_t)((v >> 16U) & 0xFFU);
    p[3] = (uint8_t)((v >> 24U) & 0xFFU);
}

/* ConvertSecondsToTicks from fsbpool.c (pure 32-bit for seconds < 430) */
static uint32_t convert_seconds_to_ticks(uint32_t seconds) {
    uint32_t inc = g_time_increment_hns;
    if (inc == 0U) {
        inc = FSB_DEFAULT_TIME_INCREMENT_HNS;
    }
    if (seconds >= FSB_MAX_CONVERT_SECONDS) {
        seconds = FSB_MAX_CONVERT_SECONDS - 1U;
    }
    return (seconds * 10000000U) / inc;
}

/* --------------------------------------------------------------------------
 * Doubly-linked list helpers for FSB pages
 * -------------------------------------------------------------------------- */

static void fsb_list_remove(uint32_t *head, uint32_t *tail, uint32_t page_idx) {
    fsb_page_meta_t *p = &g_fsb_pages[page_idx];
    uint32_t prev = p->prev_link;
    uint32_t next = p->next_link;

    if (prev != FSB_NULL_LINK) {
        g_fsb_pages[prev].next_link = next;
    } else {
        *head = next;
    }

    if (next != FSB_NULL_LINK) {
        g_fsb_pages[next].prev_link = prev;
    } else {
        *tail = prev;
    }

    p->prev_link = FSB_NULL_LINK;
    p->next_link = FSB_NULL_LINK;
}

static void fsb_list_insert_head(uint32_t *head, uint32_t *tail, uint32_t page_idx) {
    fsb_page_meta_t *p = &g_fsb_pages[page_idx];
    uint32_t old_head = *head;

    p->prev_link = FSB_NULL_LINK;
    p->next_link = old_head;

    if (old_head != FSB_NULL_LINK) {
        g_fsb_pages[old_head].prev_link = page_idx;
    } else {
        *tail = page_idx;
    }

    *head = page_idx;
}

static void fsb_list_insert_tail(uint32_t *head, uint32_t *tail, uint32_t page_idx) {
    fsb_page_meta_t *p = &g_fsb_pages[page_idx];
    uint32_t old_tail = *tail;

    p->prev_link = old_tail;
    p->next_link = FSB_NULL_LINK;

    if (old_tail != FSB_NULL_LINK) {
        g_fsb_pages[old_tail].next_link = page_idx;
    } else {
        *head = page_idx;
    }

    *tail = page_idx;
}

static uint32_t fsb_list_count(uint32_t head) {
    uint32_t count = 0U;
    uint32_t cur = head;
    while (cur != FSB_NULL_LINK && count < FSB_MAX_PAGES) {
        count++;
        cur = g_fsb_pages[cur].next_link;
    }
    return count;
}

/* --------------------------------------------------------------------------
 * FSB internal helpers (mirroring Fsbp* in fsbpool.c)
 * -------------------------------------------------------------------------- */

static uint32_t fsbp_alloc_page_slot(void) {
    uint32_t i;
    for (i = 0U; i < FSB_MAX_PAGES; i++) {
        if (!g_fsb_pages[i].in_use) {
            return i;
        }
    }
    return FSB_NULL_LINK;
}

static uint32_t fsbp_build_next_block(const fsb_pool_t *pool, uint32_t page_idx) {
    fsb_page_meta_t *page = &g_fsb_pages[page_idx];
    uint32_t offset;
    uint8_t *blk;

    if (page->blocks_built >= pool->blocks_per_page) {
        return 0U;
    }

    offset = FSB_PAGE_HEADER_SIZE +
             ((uint32_t)page->blocks_built * (uint32_t)pool->aligned_block_size);
    blk = &g_fsb_page_mem[page_idx][offset];
    zero_bytes(blk, (uint32_t)pool->aligned_block_size);
    page->blocks_built++;

    return (uint32_t)(unsigned long)blk;
}

static uint32_t fsbp_allocate_new_page_and_build_one_block(
    uint32_t pool_idx,
    fsb_pool_t *pool,
    fsb_cpu_pool_t *cpu_pool
) {
    uint32_t page_idx = fsbp_alloc_page_slot();
    fsb_page_meta_t *page;
    uint32_t pages_in_use;

    if (page_idx == FSB_NULL_LINK) {
        return 0U;
    }

    page = &g_fsb_pages[page_idx];
    zero_bytes((uint8_t *)page, (uint32_t)sizeof(fsb_page_meta_t));
    page->in_use = 1U;
    page->pool_idx = pool_idx;
    page->owner_cpu = cpu_pool->owner_cpu;
    page->prev_link = FSB_NULL_LINK;
    page->next_link = FSB_NULL_LINK;
    page->free_list_head = FSB_NULL_LINK;
    page->free_list_depth = 0U;
    page->blocks_built = 0U;
    page->on_used_page_list = 0U;
    page->last_used_tick = g_tick_count;

    fsb_list_insert_head(&cpu_pool->page_list_head, &cpu_pool->page_list_tail, page_idx);
    cpu_pool->total_pages_allocated++;

    pages_in_use = cpu_pool->total_pages_allocated - cpu_pool->total_pages_freed;
    if (pages_in_use > cpu_pool->peak_pages_in_use) {
        cpu_pool->peak_pages_in_use = pages_in_use;
    }

    return fsbp_build_next_block(pool, page_idx);
}

static void fsbp_free_page(fsb_cpu_pool_t *cpu_pool, uint32_t page_idx) {
    fsb_page_meta_t *page = &g_fsb_pages[page_idx];
    page->in_use = 0U;
    page->prev_link = FSB_NULL_LINK;
    page->next_link = FSB_NULL_LINK;
    page->free_list_head = FSB_NULL_LINK;
    page->free_list_depth = 0U;
    page->blocks_built = 0U;
    page->on_used_page_list = 0U;
    cpu_pool->total_pages_freed++;
}

static uint32_t fsbp_scavenge_pool(fsb_pool_t *pool, fsb_cpu_pool_t *cpu_pool) {
    uint32_t now = g_tick_count;
    uint32_t scavenge_delta = convert_seconds_to_ticks(FSB_SCAVENGE_PERIOD_IN_SECONDS);
    uint32_t lifetime_delta = convert_seconds_to_ticks(FSB_MINIMUM_PAGE_LIFETIME_IN_SECONDS);
    uint32_t cutoff;
    uint32_t scan;
    uint32_t next;
    uint32_t freed = 0U;

    cpu_pool->next_scavenge_tick = now + scavenge_delta;
    cutoff = (now > lifetime_delta) ? (now - lifetime_delta) : 0U;

    scan = cpu_pool->page_list_head;
    while (scan != FSB_NULL_LINK) {
        fsb_page_meta_t *page = &g_fsb_pages[scan];
        next = page->next_link;

        if ((page->free_list_depth == (uint32_t)pool->blocks_per_page) &&
            (cutoff > page->last_used_tick)) {
            fsb_list_remove(&cpu_pool->page_list_head, &cpu_pool->page_list_tail, scan);
            fsbp_free_page(cpu_pool, scan);
            freed++;
        }

        scan = next;
    }

    /* Un-orphan pages on UsedPageList that have regained free blocks */
    scan = cpu_pool->used_list_head;
    while (scan != FSB_NULL_LINK) {
        fsb_page_meta_t *page = &g_fsb_pages[scan];
        next = page->next_link;

        if (page->free_list_depth != 0U) {
            fsb_list_remove(&cpu_pool->used_list_head, &cpu_pool->used_list_tail, scan);
            page->on_used_page_list = 0U;
            fsb_list_insert_tail(&cpu_pool->page_list_head, &cpu_pool->page_list_tail, scan);
        }

        scan = next;
    }

    return freed;
}

/* --------------------------------------------------------------------------
 * Global state & kernel-time simulation exports
 * -------------------------------------------------------------------------- */

TCPCOMMON_EXPORT void tcpcommon_reset(void) {
    uint32_t i;
    uint32_t j;

    g_num_cpus = 1U;
    g_current_cpu = 0U;
    g_tick_count = 1U;
    g_time_increment_hns = FSB_DEFAULT_TIME_INCREMENT_HNS;

    zero_bytes((uint8_t *)g_fsb_pools, (uint32_t)sizeof(g_fsb_pools));
    zero_bytes((uint8_t *)g_fsb_pages, (uint32_t)sizeof(g_fsb_pages));
    zero_bytes((uint8_t *)g_ppl_pools, (uint32_t)sizeof(g_ppl_pools));

    for (i = 0U; i < FSB_MAX_PAGES; i++) {
        g_fsb_pages[i].prev_link = FSB_NULL_LINK;
        g_fsb_pages[i].next_link = FSB_NULL_LINK;
        g_fsb_pages[i].free_list_head = FSB_NULL_LINK;
    }

    for (i = 0U; i < PPL_MAX_POOLS; i++) {
        g_ppl_pools[i].backing_free_head = PPL_NULL_INDEX;
        for (j = 0U; j < PPL_MAX_LISTS_PER_POOL; j++) {
            g_ppl_pools[i].lists[j].list_head = PPL_NULL_INDEX;
        }
    }
}

TCPCOMMON_EXPORT uint32_t tcpcommon_set_cpus(uint32_t num_cpus) {
    if (num_cpus == 0U) {
        num_cpus = 1U;
    } else if (num_cpus > TCPCOMMON_MAX_CPUS) {
        num_cpus = TCPCOMMON_MAX_CPUS;
    }
    g_num_cpus = num_cpus;
    if (g_current_cpu >= g_num_cpus) {
        g_current_cpu = 0U;
    }
    return g_num_cpus;
}

TCPCOMMON_EXPORT uint32_t tcpcommon_set_cpu(uint32_t cpu) {
    if (cpu >= g_num_cpus) {
        cpu = cpu % g_num_cpus;
    }
    g_current_cpu = cpu;
    return g_current_cpu;
}

TCPCOMMON_EXPORT uint32_t tcpcommon_set_tick(uint32_t tick) {
    g_tick_count = tick;
    return g_tick_count;
}

TCPCOMMON_EXPORT uint32_t tcpcommon_advance_ticks(uint32_t delta) {
    g_tick_count += delta;
    return g_tick_count;
}

TCPCOMMON_EXPORT uint32_t tcpcommon_set_time_increment(uint32_t hns) {
    if (hns == 0U) {
        hns = FSB_DEFAULT_TIME_INCREMENT_HNS;
    }
    g_time_increment_hns = hns;
    return g_time_increment_hns;
}

TCPCOMMON_EXPORT uint32_t tcpcommon_seconds_to_ticks(uint32_t seconds) {
    return convert_seconds_to_ticks(seconds);
}

/* --------------------------------------------------------------------------
 * FSB pool exports (mirroring Fsb* in fsbpool.c)
 * -------------------------------------------------------------------------- */

TCPCOMMON_EXPORT uint32_t fsb_page_size(void) {
    return FSB_PAGE_SIZE;
}

TCPCOMMON_EXPORT uint32_t fsb_create_pool(
    uint32_t block_size,
    uint32_t free_block_link_offset,
    uint32_t tag
) {
    uint32_t pool_idx;
    uint32_t aligned_block_size;
    uint32_t blocks_per_page;
    uint32_t i;
    fsb_pool_t *pool;

    /* Per fsbpool.c: require space for a link pointer and < PAGE_SIZE / 8 */
    if (block_size < free_block_link_offset + 4U) {
        return 0U;
    }
    if (block_size >= FSB_PAGE_SIZE / 8U) {
        return 0U;
    }
    /* Keep link offset 4-byte aligned for clean 32-bit link access */
    if ((free_block_link_offset & 3U) != 0U) {
        return 0U;
    }

    aligned_block_size = align_up_pow2(block_size, 8U);
    blocks_per_page = (FSB_PAGE_SIZE - FSB_PAGE_HEADER_SIZE) / aligned_block_size;
    if (blocks_per_page == 0U) {
        return 0U;
    }

    for (pool_idx = 0U; pool_idx < FSB_MAX_POOLS; pool_idx++) {
        if (!g_fsb_pools[pool_idx].in_use) {
            break;
        }
    }
    if (pool_idx >= FSB_MAX_POOLS) {
        return 0U;
    }

    pool = &g_fsb_pools[pool_idx];
    zero_bytes((uint8_t *)pool, (uint32_t)sizeof(fsb_pool_t));
    pool->in_use = 1U;
    pool->tag = (tag != 0U) ? tag : FSB_POOL_TAG_HEADER;
    pool->caller_block_size = (uint16_t)block_size;
    pool->aligned_block_size = (uint16_t)aligned_block_size;
    pool->blocks_per_page = (uint16_t)blocks_per_page;
    pool->free_block_link_offset = (uint16_t)free_block_link_offset;
    pool->num_cpus = g_num_cpus;

    for (i = 0U; i < g_num_cpus; i++) {
        fsb_cpu_pool_t *cp = &pool->cpus[i];
        cp->page_list_head = FSB_NULL_LINK;
        cp->page_list_tail = FSB_NULL_LINK;
        cp->used_list_head = FSB_NULL_LINK;
        cp->used_list_tail = FSB_NULL_LINK;
        cp->next_scavenge_tick = 0U;
        cp->owner_cpu = i;
    }

    return pool_idx + 1U;
}

TCPCOMMON_EXPORT uint32_t fsb_destroy_pool(uint32_t pool_handle) {
    fsb_pool_t *pool;
    uint32_t i;
    uint32_t live = 0U;

    if (pool_handle == 0U || pool_handle > FSB_MAX_POOLS) {
        return 1U;
    }

    pool = &g_fsb_pools[pool_handle - 1U];
    if (!pool->in_use) {
        return 1U;
    }

    for (i = 0U; i < pool->num_cpus; i++) {
        fsb_cpu_pool_t *cp = &pool->cpus[i];
        uint32_t scan = cp->page_list_head;
        uint32_t next;

        if (cp->total_blocks_allocated != cp->total_blocks_freed) {
            live++;
        }

        while (scan != FSB_NULL_LINK) {
            next = g_fsb_pages[scan].next_link;
            fsb_list_remove(&cp->page_list_head, &cp->page_list_tail, scan);
            fsbp_free_page(cp, scan);
            scan = next;
        }

        scan = cp->used_list_head;
        while (scan != FSB_NULL_LINK) {
            next = g_fsb_pages[scan].next_link;
            fsb_list_remove(&cp->used_list_head, &cp->used_list_tail, scan);
            fsbp_free_page(cp, scan);
            scan = next;
        }
    }

    pool->in_use = 0U;
    return (live != 0U) ? 2U : 0U;
}

TCPCOMMON_EXPORT uint32_t fsb_blocks_per_page(uint32_t pool_handle) {
    if (pool_handle == 0U || pool_handle > FSB_MAX_POOLS) {
        return 0U;
    }
    if (!g_fsb_pools[pool_handle - 1U].in_use) {
        return 0U;
    }
    return (uint32_t)g_fsb_pools[pool_handle - 1U].blocks_per_page;
}

TCPCOMMON_EXPORT uint32_t fsb_allocate(uint32_t pool_handle) {
    uint32_t pool_idx;
    fsb_pool_t *pool;
    fsb_cpu_pool_t *cpu_pool;
    uint32_t block_addr = 0U;
    uint32_t blocks_in_use;

    if (pool_handle == 0U || pool_handle > FSB_MAX_POOLS) {
        return 0U;
    }

    pool_idx = pool_handle - 1U;
    pool = &g_fsb_pools[pool_idx];
    if (!pool->in_use) {
        return 0U;
    }

    cpu_pool = &pool->cpus[g_current_cpu % pool->num_cpus];

    if (g_tick_count > cpu_pool->next_scavenge_tick) {
        fsbp_scavenge_pool(pool, cpu_pool);
    }

    if (cpu_pool->page_list_head != FSB_NULL_LINK) {
        uint32_t page_idx = cpu_pool->page_list_head;
        fsb_page_meta_t *page = &g_fsb_pages[page_idx];

        if (page->free_list_head != FSB_NULL_LINK) {
            uint32_t link_addr = page->free_list_head;
            uint8_t *link_ptr = (uint8_t *)(unsigned long)link_addr;
            page->free_list_head = read_u32(link_ptr);
            page->free_list_depth--;
            block_addr = link_addr - (uint32_t)pool->free_block_link_offset;
        } else {
            block_addr = fsbp_build_next_block(pool, page_idx);
        }

        if (block_addr != 0U &&
            page->free_list_depth == 0U &&
            page->blocks_built == pool->blocks_per_page) {
            fsb_list_remove(&cpu_pool->page_list_head, &cpu_pool->page_list_tail, page_idx);
            fsb_list_insert_tail(&cpu_pool->used_list_head, &cpu_pool->used_list_tail, page_idx);
            page->on_used_page_list = 1U;
        }
    } else {
        block_addr = fsbp_allocate_new_page_and_build_one_block(pool_idx, pool, cpu_pool);
    }

    if (block_addr != 0U) {
        uint8_t *link_ptr;
        cpu_pool->total_blocks_allocated++;
        blocks_in_use = cpu_pool->total_blocks_allocated - cpu_pool->total_blocks_freed;
        if (blocks_in_use > cpu_pool->peak_blocks_in_use) {
            cpu_pool->peak_blocks_in_use = blocks_in_use;
        }
        /* Clear Next link per fsbpool.c */
        link_ptr = (uint8_t *)(unsigned long)(block_addr + (uint32_t)pool->free_block_link_offset);
        write_u32(link_ptr, 0U);
    }

    return block_addr;
}

TCPCOMMON_EXPORT uint32_t fsb_free(uint32_t block_addr) {
    uint32_t base = (uint32_t)(unsigned long)&g_fsb_page_mem[0][0];
    uint32_t end = base + (FSB_MAX_PAGES * FSB_PAGE_SIZE);
    uint32_t page_idx;
    fsb_page_meta_t *page;
    fsb_pool_t *pool;
    fsb_cpu_pool_t *cpu_pool;
    uint32_t scavenge = 0U;
    uint32_t on_used;
    uint32_t link_addr;
    uint8_t *link_ptr;

    if (block_addr < base || block_addr >= end) {
        return 1U;
    }

    page_idx = (block_addr - base) / FSB_PAGE_SIZE;
    page = &g_fsb_pages[page_idx];
    if (!page->in_use) {
        return 1U;
    }

    pool = &g_fsb_pools[page->pool_idx];
    cpu_pool = &pool->cpus[page->owner_cpu];

    if (g_tick_count > cpu_pool->next_scavenge_tick) {
        scavenge = 1U;
    }

    if (page->free_list_depth == (uint32_t)(pool->blocks_per_page - 1U)) {
        page->last_used_tick = g_tick_count;
    }

    on_used = (uint32_t)page->on_used_page_list;
    cpu_pool->total_blocks_freed++;

    link_addr = block_addr + (uint32_t)pool->free_block_link_offset;
    link_ptr = (uint8_t *)(unsigned long)link_addr;
    write_u32(link_ptr, page->free_list_head);
    page->free_list_head = link_addr;
    page->free_list_depth++;

    if ((on_used || scavenge) && (g_current_cpu == cpu_pool->owner_cpu)) {
        if (on_used && page->on_used_page_list) {
            fsb_list_remove(&cpu_pool->used_list_head, &cpu_pool->used_list_tail, page_idx);
            page->on_used_page_list = 0U;
            fsb_list_insert_tail(&cpu_pool->page_list_head, &cpu_pool->page_list_tail, page_idx);
        }
        if (scavenge) {
            fsbp_scavenge_pool(pool, cpu_pool);
        }
    }

    return 0U;
}

TCPCOMMON_EXPORT uint32_t fsb_scavenge_pool(uint32_t pool_handle, uint32_t cpu) {
    fsb_pool_t *pool;
    if (pool_handle == 0U || pool_handle > FSB_MAX_POOLS) {
        return 0U;
    }
    pool = &g_fsb_pools[pool_handle - 1U];
    if (!pool->in_use || cpu >= pool->num_cpus) {
        return 0U;
    }
    return fsbp_scavenge_pool(pool, &pool->cpus[cpu]);
}

TCPCOMMON_EXPORT uint32_t fsb_get_stat(uint32_t pool_handle, uint32_t cpu, uint32_t stat_id) {
    fsb_pool_t *pool;
    fsb_cpu_pool_t *cp;

    if (pool_handle == 0U || pool_handle > FSB_MAX_POOLS) {
        return 0U;
    }
    pool = &g_fsb_pools[pool_handle - 1U];
    if (!pool->in_use) {
        return 0U;
    }
    if (cpu >= pool->num_cpus) {
        cpu = 0U;
    }
    cp = &pool->cpus[cpu];

    switch (stat_id) {
        case FSB_STAT_TAG:                    return pool->tag;
        case FSB_STAT_CALLER_BLOCK_SIZE:      return (uint32_t)pool->caller_block_size;
        case FSB_STAT_ALIGNED_BLOCK_SIZE:     return (uint32_t)pool->aligned_block_size;
        case FSB_STAT_BLOCKS_PER_PAGE:        return (uint32_t)pool->blocks_per_page;
        case FSB_STAT_FREE_LINK_OFFSET:       return (uint32_t)pool->free_block_link_offset;
        case FSB_STAT_TOTAL_BLOCKS_ALLOCATED: return cp->total_blocks_allocated;
        case FSB_STAT_TOTAL_BLOCKS_FREED:     return cp->total_blocks_freed;
        case FSB_STAT_PEAK_BLOCKS_IN_USE:     return cp->peak_blocks_in_use;
        case FSB_STAT_TOTAL_PAGES_ALLOCATED:  return cp->total_pages_allocated;
        case FSB_STAT_TOTAL_PAGES_FREED:      return cp->total_pages_freed;
        case FSB_STAT_PEAK_PAGES_IN_USE:      return cp->peak_pages_in_use;
        case FSB_STAT_NEXT_SCAVENGE_TICK:     return cp->next_scavenge_tick;
        case FSB_STAT_ACTIVE_PAGES_NORMAL:    return fsb_list_count(cp->page_list_head);
        case FSB_STAT_ACTIVE_PAGES_USED:      return fsb_list_count(cp->used_list_head);
        default:                              return 0U;
    }
}

/* --------------------------------------------------------------------------
 * Per-processor lookaside list (PPL) exports (mirroring pplasl.c)
 * -------------------------------------------------------------------------- */

static uint32_t ppl_backing_alloc(uint32_t pool_idx) {
    ppl_pool_t *pool = &g_ppl_pools[pool_idx];
    uint32_t slot;
    uint8_t *ptr;

    if (pool->backing_free_head != PPL_NULL_INDEX) {
        slot = pool->backing_free_head;
        ptr = &g_ppl_slots[pool_idx][slot][0];
        pool->backing_free_head = read_u32(ptr);
        pool->backing_used_count++;
        return slot;
    }

    if (pool->backing_used_count >= pool->max_slots) {
        return PPL_NULL_INDEX;
    }

    slot = pool->backing_used_count;
    pool->backing_used_count++;
    return slot;
}

static void ppl_backing_free(uint32_t pool_idx, uint32_t slot) {
    ppl_pool_t *pool = &g_ppl_pools[pool_idx];
    uint8_t *ptr = &g_ppl_slots[pool_idx][slot][0];

    write_u32(ptr, pool->backing_free_head);
    pool->backing_free_head = slot;
    if (pool->backing_used_count > 0U) {
        pool->backing_used_count--;
    }
}

static uint32_t ppl_slist_pop(uint32_t pool_idx, ppl_lookaside_t *list) {
    uint32_t slot = list->list_head;
    uint8_t *ptr;

    if (slot == PPL_NULL_INDEX) {
        return PPL_NULL_INDEX;
    }

    ptr = &g_ppl_slots[pool_idx][slot][0];
    list->list_head = read_u32(ptr);
    if (list->current_depth > 0U) {
        list->current_depth--;
    }
    return slot;
}

static void ppl_slist_push(uint32_t pool_idx, ppl_lookaside_t *list, uint32_t slot) {
    uint8_t *ptr = &g_ppl_slots[pool_idx][slot][0];

    write_u32(ptr, list->list_head);
    list->list_head = slot;
    list->current_depth++;
}

TCPCOMMON_EXPORT uint32_t ppl_create_pool(
    uint32_t flags,
    uint32_t size,
    uint32_t tag,
    uint32_t depth
) {
    uint32_t pool_idx;
    uint32_t num_lists;
    uint32_t max_depth;
    uint32_t initial_depth;
    uint32_t i;
    ppl_pool_t *pool;

    if (size < 4U || size > PPL_MAX_ENTRY_SIZE) {
        return 0U;
    }

    for (pool_idx = 0U; pool_idx < PPL_MAX_POOLS; pool_idx++) {
        if (!g_ppl_pools[pool_idx].in_use) {
            break;
        }
    }
    if (pool_idx >= PPL_MAX_POOLS) {
        return 0U;
    }

    /* Per pplasl.c: 1 list for UP, NumberProcessors + 1 for SMP (0 = overflow) */
    num_lists = g_num_cpus;
    if (g_num_cpus > 1U) {
        num_lists++;
    }

    /* Per pplasl.c: ExInitializeNPagedLookasideList default, override MaximumDepth when Depth != 0 */
    max_depth = (depth != 0U) ? depth : PPL_DEFAULT_MAXIMUM_DEPTH;
    if (max_depth > PPL_MAX_BACKING_SLOTS) {
        max_depth = PPL_MAX_BACKING_SLOTS;
    }
    initial_depth = (max_depth < PPL_DEFAULT_MINIMUM_DEPTH)
                        ? max_depth
                        : PPL_DEFAULT_MINIMUM_DEPTH;

    pool = &g_ppl_pools[pool_idx];
    zero_bytes((uint8_t *)pool, (uint32_t)sizeof(ppl_pool_t));
    pool->in_use = 1U;
    pool->flags = flags;
    pool->size = size;
    pool->aligned_size = align_up_pow2(size, 8U);
    pool->tag = tag;
    pool->num_cpus = g_num_cpus;
    pool->num_lists = num_lists;
    pool->last_from_list = 0U;
    pool->backing_free_head = PPL_NULL_INDEX;
    pool->backing_used_count = 0U;
    pool->max_slots = PPL_MAX_BACKING_SLOTS;

    for (i = 0U; i < num_lists; i++) {
        ppl_lookaside_t *list = &pool->lists[i];
        list->list_head = PPL_NULL_INDEX;
        list->current_depth = 0U;
        list->depth = (uint16_t)initial_depth;
        list->max_depth = (uint16_t)max_depth;
    }

    return pool_idx + 1U;
}

TCPCOMMON_EXPORT uint32_t ppl_destroy_pool(uint32_t pool_handle) {
    uint32_t pool_idx;
    ppl_pool_t *pool;
    uint32_t i;

    if (pool_handle == 0U || pool_handle > PPL_MAX_POOLS) {
        return 1U;
    }

    pool_idx = pool_handle - 1U;
    pool = &g_ppl_pools[pool_idx];
    if (!pool->in_use) {
        return 1U;
    }

    for (i = 0U; i < pool->num_lists; i++) {
        ppl_lookaside_t *list = &pool->lists[i];
        uint32_t slot;
        while ((slot = ppl_slist_pop(pool_idx, list)) != PPL_NULL_INDEX) {
            ppl_backing_free(pool_idx, slot);
            list->backing_frees++;
        }
    }

    pool->in_use = 0U;
    return 0U;
}

TCPCOMMON_EXPORT uint32_t ppl_list_count(uint32_t pool_handle) {
    if (pool_handle == 0U || pool_handle > PPL_MAX_POOLS) {
        return 0U;
    }
    if (!g_ppl_pools[pool_handle - 1U].in_use) {
        return 0U;
    }
    return g_ppl_pools[pool_handle - 1U].num_lists;
}

TCPCOMMON_EXPORT uint32_t ppl_allocate(uint32_t pool_handle) {
    uint32_t pool_idx;
    ppl_pool_t *pool;
    ppl_lookaside_t *list;
    uint32_t slot = PPL_NULL_INDEX;

    if (pool_handle == 0U || pool_handle > PPL_MAX_POOLS) {
        return 0U;
    }

    pool_idx = pool_handle - 1U;
    pool = &g_ppl_pools[pool_idx];
    if (!pool->in_use) {
        return 0U;
    }

    pool->last_from_list = 1U;

    /* SMP: try per-processor list first (index cpu + 1) */
    if (pool->num_cpus > 1U) {
        uint32_t cpu_list = (g_current_cpu % pool->num_cpus) + 1U;
        list = &pool->lists[cpu_list];
        list->total_allocates++;
        slot = ppl_slist_pop(pool_idx, list);
        if (slot == PPL_NULL_INDEX) {
            list->allocate_misses++;
        }
    }

    /* Single processor or missed per-processor: try overflow list (index 0) */
    if (slot == PPL_NULL_INDEX) {
        list = &pool->lists[0];
        list->total_allocates++;
        slot = ppl_slist_pop(pool_idx, list);
        if (slot == PPL_NULL_INDEX) {
            list->allocate_misses++;
            slot = ppl_backing_alloc(pool_idx);
            if (slot == PPL_NULL_INDEX) {
                pool->last_from_list = 0U;
                return 0U;
            }
            list->backing_allocs++;
            pool->last_from_list = 0U;
        }
    }

    return (uint32_t)(unsigned long)&g_ppl_slots[pool_idx][slot][0];
}

TCPCOMMON_EXPORT uint32_t ppl_last_from_list(uint32_t pool_handle) {
    if (pool_handle == 0U || pool_handle > PPL_MAX_POOLS) {
        return 0U;
    }
    if (!g_ppl_pools[pool_handle - 1U].in_use) {
        return 0U;
    }
    return g_ppl_pools[pool_handle - 1U].last_from_list;
}

TCPCOMMON_EXPORT uint32_t ppl_free(uint32_t pool_handle, uint32_t entry_addr) {
    uint32_t pool_idx;
    ppl_pool_t *pool;
    ppl_lookaside_t *list;
    uint32_t base;
    uint32_t end;
    uint32_t offset;
    uint32_t slot;

    if (pool_handle == 0U || pool_handle > PPL_MAX_POOLS) {
        return 1U;
    }

    pool_idx = pool_handle - 1U;
    pool = &g_ppl_pools[pool_idx];
    if (!pool->in_use) {
        return 1U;
    }

    base = (uint32_t)(unsigned long)&g_ppl_slots[pool_idx][0][0];
    end = base + (PPL_MAX_BACKING_SLOTS * PPL_MAX_ENTRY_SIZE);
    if (entry_addr < base || entry_addr >= end) {
        return 1U;
    }

    offset = entry_addr - base;
    if ((offset % PPL_MAX_ENTRY_SIZE) != 0U) {
        return 1U;
    }
    slot = offset / PPL_MAX_ENTRY_SIZE;

    /* SMP: try per-processor list first (index cpu + 1) */
    if (pool->num_cpus > 1U) {
        uint32_t cpu_list = (g_current_cpu % pool->num_cpus) + 1U;
        list = &pool->lists[cpu_list];
        list->total_frees++;
        if (list->current_depth < list->depth) {
            ppl_slist_push(pool_idx, list, slot);
            return 0U;
        }
        list->free_misses++;
    }

    /* Single processor or missed per-processor: try overflow list (index 0) */
    list = &pool->lists[0];
    list->total_frees++;
    if (list->current_depth < list->depth) {
        ppl_slist_push(pool_idx, list, slot);
    } else {
        list->free_misses++;
        ppl_backing_free(pool_idx, slot);
        list->backing_frees++;
    }

    return 0U;
}

/*
 * Adjust lookaside depth from recent allocate/miss deltas (modeled on NT 5.1
 * ExAdjustLookasideDepth behavior).
 */
TCPCOMMON_EXPORT uint32_t ppl_tune_depth(uint32_t pool_handle, uint32_t list_idx) {
    ppl_pool_t *pool;
    ppl_lookaside_t *list;
    uint32_t alloc_delta;
    uint32_t miss_delta;

    if (pool_handle == 0U || pool_handle > PPL_MAX_POOLS) {
        return 0U;
    }
    pool = &g_ppl_pools[pool_handle - 1U];
    if (!pool->in_use || list_idx >= pool->num_lists) {
        return 0U;
    }

    list = &pool->lists[list_idx];
    alloc_delta = list->total_allocates - list->last_total_allocates;
    miss_delta = list->allocate_misses - list->last_allocate_misses;
    list->last_total_allocates = list->total_allocates;
    list->last_allocate_misses = list->allocate_misses;

    if (alloc_delta > 0U) {
        /* Grow depth when miss rate > 2%, shrink when idle/low miss rate */
        if (miss_delta * 50U > alloc_delta) {
            uint32_t target = (uint32_t)list->depth + 2U;
            if (target > (uint32_t)list->max_depth) {
                target = (uint32_t)list->max_depth;
            }
            list->depth = (uint16_t)target;
        } else if (miss_delta == 0U && list->depth > PPL_DEFAULT_MINIMUM_DEPTH) {
            list->depth--;
        }
    } else if (list->depth > PPL_DEFAULT_MINIMUM_DEPTH) {
        list->depth--;
    }

    return (uint32_t)list->depth;
}

TCPCOMMON_EXPORT uint32_t ppl_get_stat(uint32_t pool_handle, uint32_t list_idx, uint32_t stat_id) {
    ppl_pool_t *pool;
    ppl_lookaside_t *list;

    if (pool_handle == 0U || pool_handle > PPL_MAX_POOLS) {
        return 0U;
    }
    pool = &g_ppl_pools[pool_handle - 1U];
    if (!pool->in_use) {
        return 0U;
    }
    if (list_idx >= pool->num_lists) {
        list_idx = 0U;
    }
    list = &pool->lists[list_idx];

    switch (stat_id) {
        case PPL_STAT_DEPTH:           return (uint32_t)list->depth;
        case PPL_STAT_MAX_DEPTH:       return (uint32_t)list->max_depth;
        case PPL_STAT_CURRENT_DEPTH:   return (uint32_t)list->current_depth;
        case PPL_STAT_TOTAL_ALLOCATES: return list->total_allocates;
        case PPL_STAT_ALLOCATE_MISSES: return list->allocate_misses;
        case PPL_STAT_TOTAL_FREES:     return list->total_frees;
        case PPL_STAT_FREE_MISSES:     return list->free_misses;
        case PPL_STAT_BACKING_ALLOCS:  return list->backing_allocs;
        case PPL_STAT_BACKING_FREES:   return list->backing_frees;
        case PPL_STAT_ENTRY_SIZE:      return pool->size;
        case PPL_STAT_TAG:             return pool->tag;
        case PPL_STAT_FLAGS:           return pool->flags;
        case PPL_STAT_LIST_COUNT:      return pool->num_lists;
        default:                       return 0U;
    }
}
