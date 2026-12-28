/*
 * Standalone freestanding C->WASM port of NT 5.1 dfrgntfs.exe
 * NTFS defragmenter phase planner, MFT zone and fragmentation metrics,
 * free-space extent coalescing/move planner, and boot-optimize layout.ini
 * validator/ordering helpers.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/dfrg/dfrgntfs/dfrgntfs.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/dfrg/dfrgntfs/mftdefrag.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/dfrg/dfrgntfs/bootoptimizentfs.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/dfrg/inc/dfrgcmn.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/dfrg/inc/sysstruc.h
 *
 * Freestanding constraints: no libc, no imports, no 64-bit math, no large
 * stack buffers, no struct copies or zeroing that emit memcpy/memset.
 * All exported parameters use uint32_t or uint8_t to avoid signext i8 ABI.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Module version tag: NT 5.1 SP1 dfrgntfs */
#define DFRGNTFS_VERSION_TAG                     0x05010100u

/* DEFRAG_STATE_* constants from base/fs/utils/dfrg/inc/dfrgcmn.h:47-55 */
#define DEFRAG_STATE_NONE                        0u
#define DEFRAG_STATE_USER_STOPPED                1u
#define DEFRAG_STATE_ANALYZING                   2u
#define DEFRAG_STATE_ANALYZED                    3u
#define DEFRAG_STATE_REANALYZING                 4u
#define DEFRAG_STATE_DEFRAGMENTING               5u
#define DEFRAG_STATE_DEFRAGMENTED                6u
#define DEFRAG_STATE_ENGINE_DEAD                 7u
#define DEFRAG_STATE_BOOT_OPTIMIZING             8u

/* FILE_RECORD_SEGMENT_IN_USE from base/fs/utils/dfrg/inc/sysstruc.h:143 */
#define FILE_RECORD_SEGMENT_IN_USE               0x0001u

/*
 * MFT defrag constants from base/fs/utils/dfrg/dfrgntfs/mftdefrag.cpp:113,193
 * The first 16 MFT records are pinned and excluded from MFT relocation.
 */
#define MFT_FIRST_EXTENT_RECORDS                 16u
#define MFT_INITIAL_RETRIEVAL_POINTERS           256u

/*
 * Boot optimize constants from
 * base/fs/utils/dfrg/dfrgntfs/bootoptimizentfs.cpp:67-72
 */
#define BOOT_OPTIMIZE_MAX_FILE_SIZE_BYTES        (32u * 1024u * 1024u)
#define BOOT_OPTIMIZE_MAX_ZONE_SIZE_MB           (4u * 1024u)
#define BOOT_OPTIMIZE_MAX_ZONE_SIZE_PERCENT      50u
#define BOOT_OPTIMIZE_ZONE_EXTEND_PERCENT        150u
#define BOOT_OPTIMISE_ZONE_RELOCATE_THRESHOLD    90u
#define BOOT_OPTIMIZE_ZONE_EXTEND_MIN_SIZE_BYTES (100u * 1024u * 1024u)

/* Default desperation factor used by DefragNtfs (dfrgntfs.cpp:4260,4288) */
#define DEFRAG_DEFAULT_DESPERATION_FACTOR        75u
#define DEFRAG_MFT_DESPERATION_FACTOR            100u

/* Action bitmask returned by dfrgntfs_plan_pass */
#define PASS_ACT_STOP                            0x01u
#define PASS_ACT_CONSOLIDATE                     0x02u
#define PASS_ACT_DEFRAG_MFT_ZONE                 0x04u
#define PASS_ACT_MOVE_FORWARD                    0x08u
#define PASS_ACT_CONSOLIDATE_PROGRESS            0x10u

/* Constant query IDs for dfrgntfs_get_constant */
#define CONST_BOOT_OPT_MAX_FILE_BYTES            1u
#define CONST_BOOT_OPT_MAX_ZONE_MB               2u
#define CONST_BOOT_OPT_MAX_ZONE_PERCENT          3u
#define CONST_BOOT_OPT_ZONE_EXTEND_PERCENT       4u
#define CONST_BOOT_OPT_RELOCATE_THRESHOLD        5u
#define CONST_BOOT_OPT_EXTEND_MIN_BYTES          6u
#define CONST_MFT_FIRST_EXTENT_RECORDS           7u
#define CONST_MFT_INIT_RETRIEVAL_PTRS            8u
#define CONST_DEFRAG_DEFAULT_DESPERATION         9u
#define CONST_DEFRAG_MAX_STATE                   10u

#define DFRG_IO_BUF_SIZE                         4096u
#define DFRG_MAX_MFT_EXTENTS                     256u
#define DFRG_MAX_FREE_EXTENTS                    256u
#define DFRG_MAX_BOOTOPT_ENTRIES                 64u
#define DFRG_INVALID_LCN                         0xFFFFFFFFu

/* Static buffers (keep wasm 64 KiB stack free of large arrays) */
static uint8_t  g_io_buf[DFRG_IO_BUF_SIZE];

/* Engine state */
static uint32_t g_engine_state;
static uint32_t g_defrag_pct;
static uint32_t g_consolidate_pct;
static uint32_t g_percent_done;

/* MFT extent table (mftdefrag.cpp) */
static uint32_t g_mft_ext_lcn[DFRG_MAX_MFT_EXTENTS];
static uint32_t g_mft_ext_next_vcn[DFRG_MAX_MFT_EXTENTS];
static uint32_t g_mft_ext_count;
static uint32_t g_mft_zone_start;
static uint32_t g_mft_zone_end;
static uint32_t g_mft_clusters_per_frs;
static uint32_t g_mft_volume_clusters;
static uint32_t g_mft_fragments;
static uint32_t g_mft_starting_vcn;
static uint32_t g_mft_movable_clusters;

/* Free-space extent table (dfrgntfs.cpp) */
static uint32_t g_free_start[DFRG_MAX_FREE_EXTENTS];
static uint32_t g_free_len[DFRG_MAX_FREE_EXTENTS];
static uint32_t g_free_count;

/* Boot-optimize table (bootoptimizentfs.cpp) */
static uint32_t g_bo_frn[DFRG_MAX_BOOTOPT_ENTRIES];
static uint32_t g_bo_lcn[DFRG_MAX_BOOTOPT_ENTRIES];
static uint32_t g_bo_clusters[DFRG_MAX_BOOTOPT_ENTRIES];
static uint32_t g_bo_count;

/* Static byte/word helpers to avoid libc calls */
static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t mem_ieq(const uint8_t *a, uint32_t alen, const char *b) {
    uint32_t blen = cstr_len(b);
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_upper(a[i]) != ascii_upper((uint8_t)b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t mem_contains_ci(const uint8_t *hay, uint32_t hlen, const char *needle) {
    uint32_t nlen = cstr_len(needle);
    uint32_t i;
    uint32_t j;
    if (nlen == 0u || hlen < nlen) {
        return 0u;
    }
    for (i = 0u; i + nlen <= hlen; i++) {
        uint32_t match = 1u;
        for (j = 0u; j < nlen; j++) {
            if (ascii_upper(hay[i + j]) != ascii_upper((uint8_t)needle[j])) {
                match = 0u;
                break;
            }
        }
        if (match) {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t sat_add_u32(uint32_t a, uint32_t b) {
    uint32_t r = a + b;
    if (r < a) {
        return 0xFFFFFFFFu;
    }
    return r;
}

/* Saturating (a * pct) / 100 without 64-bit math */
static uint32_t mul_pct_u32(uint32_t a, uint32_t pct) {
    uint32_t q = a / 100u;
    uint32_t r = a % 100u;
    uint32_t hi = (q > (0xFFFFFFFFu / (pct ? pct : 1u))) ? 0xFFFFFFFFu : (q * pct);
    uint32_t lo = (r * pct) / 100u;
    return sat_add_u32(hi, lo);
}

/* FNV-1a 32-bit hash for normalized path keys */
static uint32_t hash_path_ci(const uint8_t *p, uint32_t len) {
    uint32_t h = 2166136261u;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        h ^= (uint32_t)ascii_upper(p[i]);
        h *= 16777619u;
    }
    return h;
}

/* Clear MFT extent table */
WASM_EXPORT
void dfrgntfs_mft_clear(void) {
    uint32_t i;
    g_mft_ext_count = 0u;
    g_mft_fragments = 0u;
    g_mft_starting_vcn = 0u;
    g_mft_movable_clusters = 0u;
    for (i = 0u; i < DFRG_MAX_MFT_EXTENTS; i++) {
        g_mft_ext_lcn[i] = 0u;
        g_mft_ext_next_vcn[i] = 0u;
    }
}

/* Clear free-space extent table */
WASM_EXPORT
void dfrgntfs_free_clear(void) {
    uint32_t i;
    g_free_count = 0u;
    for (i = 0u; i < DFRG_MAX_FREE_EXTENTS; i++) {
        g_free_start[i] = 0u;
        g_free_len[i] = 0u;
    }
}

/* Clear boot-optimize file table */
WASM_EXPORT
void dfrgntfs_bootopt_clear(void) {
    uint32_t i;
    g_bo_count = 0u;
    for (i = 0u; i < DFRG_MAX_BOOTOPT_ENTRIES; i++) {
        g_bo_frn[i] = 0u;
        g_bo_lcn[i] = 0u;
        g_bo_clusters[i] = 0u;
    }
}

/* Reset all module state */
WASM_EXPORT
void dfrgntfs_reset(void) {
    uint32_t i;
    g_engine_state = DEFRAG_STATE_NONE;
    g_defrag_pct = 0u;
    g_consolidate_pct = 0u;
    g_percent_done = 0u;
    g_mft_zone_start = 0u;
    g_mft_zone_end = 0u;
    g_mft_clusters_per_frs = 1u;
    g_mft_volume_clusters = 0u;
    for (i = 0u; i < DFRG_IO_BUF_SIZE; i++) {
        g_io_buf[i] = 0u;
    }
    dfrgntfs_mft_clear();
    dfrgntfs_free_clear();
    dfrgntfs_bootopt_clear();
}

WASM_EXPORT
uint32_t dfrgntfs_get_version_tag(void) {
    return DFRGNTFS_VERSION_TAG;
}

WASM_EXPORT
uint32_t dfrgntfs_get_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)&g_io_buf[0];
}

WASM_EXPORT
uint32_t dfrgntfs_get_buffer_cap(void) {
    return DFRG_IO_BUF_SIZE;
}

WASM_EXPORT
uint32_t dfrgntfs_get_constant(uint32_t id) {
    switch (id) {
        case CONST_BOOT_OPT_MAX_FILE_BYTES:      return BOOT_OPTIMIZE_MAX_FILE_SIZE_BYTES;
        case CONST_BOOT_OPT_MAX_ZONE_MB:         return BOOT_OPTIMIZE_MAX_ZONE_SIZE_MB;
        case CONST_BOOT_OPT_MAX_ZONE_PERCENT:    return BOOT_OPTIMIZE_MAX_ZONE_SIZE_PERCENT;
        case CONST_BOOT_OPT_ZONE_EXTEND_PERCENT: return BOOT_OPTIMIZE_ZONE_EXTEND_PERCENT;
        case CONST_BOOT_OPT_RELOCATE_THRESHOLD:  return BOOT_OPTIMISE_ZONE_RELOCATE_THRESHOLD;
        case CONST_BOOT_OPT_EXTEND_MIN_BYTES:    return BOOT_OPTIMIZE_ZONE_EXTEND_MIN_SIZE_BYTES;
        case CONST_MFT_FIRST_EXTENT_RECORDS:     return MFT_FIRST_EXTENT_RECORDS;
        case CONST_MFT_INIT_RETRIEVAL_PTRS:      return MFT_INITIAL_RETRIEVAL_POINTERS;
        case CONST_DEFRAG_DEFAULT_DESPERATION:   return DEFRAG_DEFAULT_DESPERATION_FACTOR;
        case CONST_DEFRAG_MAX_STATE:             return DEFRAG_STATE_BOOT_OPTIMIZING;
        default:                                 return 0u;
    }
}

/* Engine phase state machine (dfrgcmn.h DEFRAG_STATE_*) */
WASM_EXPORT
uint32_t dfrgntfs_set_state(uint32_t state) {
    if (state > DEFRAG_STATE_BOOT_OPTIMIZING) {
        return 0u;
    }
    g_engine_state = state;
    return 1u;
}

WASM_EXPORT
uint32_t dfrgntfs_get_state(void) {
    return g_engine_state;
}

WASM_EXPORT
uint32_t dfrgntfs_set_progress(uint32_t defrag_pct, uint32_t consolidate_pct) {
    if (defrag_pct > 100u) {
        defrag_pct = 100u;
    }
    if (consolidate_pct > 100u) {
        consolidate_pct = 100u;
    }
    g_defrag_pct = defrag_pct;
    g_consolidate_pct = consolidate_pct;
    g_percent_done = (defrag_pct + consolidate_pct) / 2u;
    return g_percent_done;
}

WASM_EXPORT
uint32_t dfrgntfs_get_percent_done(void) {
    return g_percent_done;
}

/* Exact pass rule from dfrgntfs.cpp:4255 */
WASM_EXPORT
uint32_t dfrgntfs_should_consolidate_progress(uint32_t pass_count) {
    return ((pass_count < 10u) && ((pass_count & 1u) != 0u)) ? 1u : 0u;
}

/*
 * Pass planner mirroring DefragNtfs() in dfrgntfs.cpp:4201-4315.
 * Returns bitmask of PASS_ACT_* flags for the current loop iteration.
 */
WASM_EXPORT
uint32_t dfrgntfs_plan_pass(
    uint32_t num_fragmented,
    uint32_t prev_fragmented,
    uint32_t pass_count,
    uint32_t b_done,
    uint32_t b_mft_zone_defragged
) {
    uint32_t actions = 0u;
    if (g_engine_state == DEFRAG_STATE_USER_STOPPED ||
        g_engine_state == DEFRAG_STATE_ENGINE_DEAD) {
        return PASS_ACT_STOP;
    }
    if (b_done != 0u) {
        if (b_mft_zone_defragged == 0u) {
            actions |= PASS_ACT_DEFRAG_MFT_ZONE;
        }
        actions |= PASS_ACT_MOVE_FORWARD;
        actions |= PASS_ACT_STOP;
        return actions;
    }
    if (num_fragmented == prev_fragmented) {
        actions |= PASS_ACT_MOVE_FORWARD;
        actions |= PASS_ACT_STOP;
        return actions;
    }
    actions |= PASS_ACT_CONSOLIDATE;
    if (dfrgntfs_should_consolidate_progress(pass_count) != 0u) {
        actions |= PASS_ACT_CONSOLIDATE_PROGRESS;
    }
    if (b_mft_zone_defragged == 0u) {
        actions |= PASS_ACT_DEFRAG_MFT_ZONE;
    }
    return actions;
}

/* MFT zone and record fragmentation helpers (mftdefrag.cpp) */
WASM_EXPORT
uint32_t dfrgntfs_mft_add_extent(uint32_t lcn, uint32_t next_vcn) {
    if (g_mft_ext_count >= DFRG_MAX_MFT_EXTENTS) {
        return 0u;
    }
    if (g_mft_ext_count > 0u && next_vcn <= g_mft_ext_next_vcn[g_mft_ext_count - 1u]) {
        return 0u;
    }
    if (g_mft_ext_count == 0u && next_vcn == 0u) {
        return 0u;
    }
    g_mft_ext_lcn[g_mft_ext_count] = lcn;
    g_mft_ext_next_vcn[g_mft_ext_count] = next_vcn;
    g_mft_ext_count++;
    return g_mft_ext_count;
}

WASM_EXPORT
uint32_t dfrgntfs_mft_set_zone(
    uint32_t zone_start,
    uint32_t zone_end,
    uint32_t clusters_per_frs,
    uint32_t total_clusters
) {
    if (zone_end < zone_start) {
        return 0u;
    }
    if (clusters_per_frs == 0u) {
        clusters_per_frs = 1u;
    }
    g_mft_zone_start = zone_start;
    g_mft_zone_end = zone_end;
    g_mft_clusters_per_frs = clusters_per_frs;
    g_mft_volume_clusters = total_clusters;
    return 1u;
}

/*
 * Implements GetMFTSize() + MFTDefrag() eligibility check
 * (mftdefrag.cpp:113-135, 275-295).
 * Returns 1 if the MFT is fragmented and its first extent covers more than
 * the first 16 records, making extents[1..n-1] eligible for relocation.
 */
WASM_EXPORT
uint32_t dfrgntfs_mft_analyze(void) {
    uint32_t i;
    uint32_t start_vcn;
    uint32_t movable = 0u;
    uint32_t min_first_extent;

    g_mft_fragments = g_mft_ext_count;
    if (g_mft_ext_count == 0u) {
        g_mft_starting_vcn = 0u;
        g_mft_movable_clusters = 0u;
        return 0u;
    }

    g_mft_starting_vcn = g_mft_ext_next_vcn[0];
    start_vcn = g_mft_starting_vcn;
    for (i = 1u; i < g_mft_ext_count; i++) {
        uint32_t delta = g_mft_ext_next_vcn[i] - start_vcn;
        movable = sat_add_u32(movable, delta);
        start_vcn = g_mft_ext_next_vcn[i];
    }
    g_mft_movable_clusters = movable;

    min_first_extent = g_mft_clusters_per_frs * MFT_FIRST_EXTENT_RECORDS;
    if (g_mft_starting_vcn > min_first_extent && g_mft_fragments > 1u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT
uint32_t dfrgntfs_mft_get_fragments(void) {
    return g_mft_fragments;
}

WASM_EXPORT
uint32_t dfrgntfs_mft_get_starting_vcn(void) {
    return g_mft_starting_vcn;
}

WASM_EXPORT
uint32_t dfrgntfs_mft_get_movable_clusters(void) {
    return g_mft_movable_clusters;
}

WASM_EXPORT
uint32_t dfrgntfs_mft_zone_utilization_pct(uint32_t mft_clusters_in_zone) {
    uint32_t zone_len;
    if (g_mft_zone_end <= g_mft_zone_start) {
        return 0u;
    }
    zone_len = g_mft_zone_end - g_mft_zone_start;
    if (mft_clusters_in_zone >= zone_len) {
        return 100u;
    }
    if (mft_clusters_in_zone > (0xFFFFFFFFu / 100u)) {
        return (mft_clusters_in_zone / (zone_len / 100u));
    }
    return (mft_clusters_in_zone * 100u) / zone_len;
}

WASM_EXPORT
uint32_t dfrgntfs_mft_frs_in_use(uint32_t flags) {
    return ((flags & FILE_RECORD_SEGMENT_IN_USE) != 0u) ? 1u : 0u;
}

/* Free-space extent coalescing and move planner (dfrgntfs.cpp) */
WASM_EXPORT
uint32_t dfrgntfs_free_add(uint32_t start_lcn, uint32_t cluster_count) {
    if (cluster_count == 0u || g_free_count >= DFRG_MAX_FREE_EXTENTS) {
        return 0u;
    }
    g_free_start[g_free_count] = start_lcn;
    g_free_len[g_free_count] = cluster_count;
    g_free_count++;
    return g_free_count;
}

/* Sort free extents by start LCN and merge adjacent/overlapping runs */
WASM_EXPORT
uint32_t dfrgntfs_free_coalesce(void) {
    uint32_t i;
    uint32_t j;
    uint32_t out = 0u;

    if (g_free_count <= 1u) {
        return g_free_count;
    }

    /* Insertion sort by start_lcn ascending */
    for (i = 1u; i < g_free_count; i++) {
        uint32_t key_s = g_free_start[i];
        uint32_t key_l = g_free_len[i];
        j = i;
        while (j > 0u && g_free_start[j - 1u] > key_s) {
            g_free_start[j] = g_free_start[j - 1u];
            g_free_len[j] = g_free_len[j - 1u];
            j--;
        }
        g_free_start[j] = key_s;
        g_free_len[j] = key_l;
    }

    /* Merge overlapping or adjacent intervals */
    for (i = 1u; i < g_free_count; i++) {
        uint32_t cur_end = sat_add_u32(g_free_start[out], g_free_len[out]);
        uint32_t nxt_start = g_free_start[i];
        uint32_t nxt_end = sat_add_u32(nxt_start, g_free_len[i]);
        if (nxt_start <= cur_end) {
            if (nxt_end > cur_end) {
                g_free_len[out] = nxt_end - g_free_start[out];
            }
        } else {
            out++;
            g_free_start[out] = nxt_start;
            g_free_len[out] = g_free_len[i];
        }
    }

    g_free_count = out + 1u;
    return g_free_count;
}

WASM_EXPORT
uint32_t dfrgntfs_free_count(void) {
    return g_free_count;
}

WASM_EXPORT
uint32_t dfrgntfs_free_get_start(uint32_t index) {
    if (index >= g_free_count) {
        return DFRG_INVALID_LCN;
    }
    return g_free_start[index];
}

WASM_EXPORT
uint32_t dfrgntfs_free_get_len(uint32_t index) {
    if (index >= g_free_count) {
        return 0u;
    }
    return g_free_len[index];
}

/*
 * Find first free chunk of at least min_clusters.
 * Mirrors FindFreeSpaceChunk() call in MFTDefrag (mftdefrag.cpp:118-119):
 * when skip_mft_zone is nonzero, chunks overlapping [mft_zone_start, mft_zone_end)
 * are skipped unless a sub-range outside the zone satisfies min_clusters.
 */
WASM_EXPORT
uint32_t dfrgntfs_free_find_chunk(
    uint32_t min_clusters,
    uint32_t skip_mft_zone,
    uint32_t mft_zone_start,
    uint32_t mft_zone_end
) {
    uint32_t i;
    if (min_clusters == 0u) {
        return DFRG_INVALID_LCN;
    }
    for (i = 0u; i < g_free_count; i++) {
        uint32_t s = g_free_start[i];
        uint32_t len = g_free_len[i];
        uint32_t e = sat_add_u32(s, len);
        if (len < min_clusters) {
            continue;
        }
        if (skip_mft_zone == 0u || mft_zone_end <= mft_zone_start) {
            return s;
        }
        /* Case 1: entire run fits before MFT zone */
        if (s < mft_zone_start) {
            uint32_t before_end = (e < mft_zone_start) ? e : mft_zone_start;
            if (before_end - s >= min_clusters) {
                return s;
            }
        }
        /* Case 2: tail after MFT zone fits min_clusters */
        if (e > mft_zone_end) {
            uint32_t after_start = (s > mft_zone_end) ? s : mft_zone_end;
            if (e - after_start >= min_clusters) {
                return after_start;
            }
        }
    }
    return DFRG_INVALID_LCN;
}

WASM_EXPORT
uint32_t dfrgntfs_free_largest(void) {
    uint32_t i;
    uint32_t best = 0u;
    for (i = 0u; i < g_free_count; i++) {
        if (g_free_len[i] > best) {
            best = g_free_len[i];
        }
    }
    return best;
}

/*
 * Check whether a candidate consolidation region meets the desperation factor
 * threshold (FindRegionToConsolidate in dfrgntfs.cpp:3412-3475).
 * Returns 1 if percent in use <= desperation_factor, else 0.
 */
WASM_EXPORT
uint32_t dfrgntfs_consolidate_region_ok(
    uint32_t clusters_in_use,
    uint32_t region_len_clusters,
    uint32_t desperation_factor
) {
    uint32_t pct;
    if (region_len_clusters == 0u) {
        return 0u;
    }
    if (clusters_in_use >= region_len_clusters) {
        pct = 100u;
    } else if (clusters_in_use > (0xFFFFFFFFu / 100u)) {
        pct = clusters_in_use / (region_len_clusters / 100u);
    } else {
        pct = (clusters_in_use * 100u) / region_len_clusters;
    }
    return (pct <= desperation_factor) ? 1u : 0u;
}

WASM_EXPORT
uint32_t dfrgntfs_frag_ratio_pct(uint32_t total_files, uint32_t fragmented_files) {
    if (total_files == 0u) {
        return 0u;
    }
    if (fragmented_files >= total_files) {
        return 100u;
    }
    if (fragmented_files > (0xFFFFFFFFu / 100u)) {
        return fragmented_files / (total_files / 100u);
    }
    return (fragmented_files * 100u) / total_files;
}

/* Boot-optimize layout.ini validator & ordering (bootoptimizentfs.cpp) */
static uint32_t is_excluded_boot_filename(const uint8_t *name, uint32_t nlen) {
    /* Exact exclusion list from bootoptimizentfs.cpp:686-712 */
    if (mem_ieq(name, nlen, "BOOTSECT.DOS")) return 1u;
    if (mem_ieq(name, nlen, "SAFEBOOT.FS"))  return 1u;
    if (mem_ieq(name, nlen, "SAFEBOOT.CSV")) return 1u;
    if (mem_ieq(name, nlen, "SAFEBOOT.RSV")) return 1u;
    if (mem_ieq(name, nlen, "HIBERFIL.SYS")) return 1u;
    if (mem_ieq(name, nlen, "MEMORY.DMP"))   return 1u;
    if (mem_ieq(name, nlen, "PAGEFILE.SYS")) return 1u;
    return 0u;
}

static uint32_t validate_layout_line(
    const uint8_t *p,
    uint32_t len,
    uint8_t boot_drive,
    uint32_t file_size_bytes
) {
    uint32_t i;
    uint32_t last_slash = 0xFFFFFFFFu;
    uint8_t drive_upper = ascii_upper(boot_drive);

    /* Trim trailing CR/LF/spaces */
    while (len > 0u && (p[len - 1u] == '\r' || p[len - 1u] == '\n' || p[len - 1u] == ' ' || p[len - 1u] == '\t')) {
        len--;
    }
    /* Trim leading spaces */
    while (len > 0u && (p[0] == ' ' || p[0] == '\t')) {
        p++;
        len--;
    }
    if (len < 4u) {
        return 0u;
    }
    /* Skip INI headers and version metadata (bootoptimizentfs.cpp:656-663) */
    if (mem_contains_ci(p, len, "[OptimalLayoutFile]") != 0u) {
        return 0u;
    }
    if (mem_contains_ci(p, len, "Version=") != 0u) {
        return 0u;
    }
    /* Drive letter match and "X:\" prefix check (bootoptimizentfs.cpp:666-674) */
    if (ascii_upper(p[0]) != drive_upper || p[1] != ':' || p[2] != '\\') {
        return 0u;
    }
    /* Find basename after final backslash */
    for (i = 0u; i < len; i++) {
        if (p[i] == '\\') {
            last_slash = i;
        }
    }
    if (last_slash == 0xFFFFFFFFu || last_slash + 1u >= len) {
        return 0u;
    }
    if (is_excluded_boot_filename(p + last_slash + 1u, len - last_slash - 1u) != 0u) {
        return 0u;
    }
    /* Max file size check (bootoptimizentfs.cpp:67,745) */
    if (file_size_bytes > BOOT_OPTIMIZE_MAX_FILE_SIZE_BYTES) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT
uint32_t dfrgntfs_bootopt_is_valid_entry(
    uint32_t path_ptr,
    uint32_t path_len,
    uint8_t boot_drive,
    uint32_t file_size_bytes
) {
    const uint8_t *p = (const uint8_t *)(uintptr_t)path_ptr;
    if (path_ptr == 0u || path_len == 0u) {
        return 0u;
    }
    return validate_layout_line(p, path_len, boot_drive, file_size_bytes);
}

WASM_EXPORT
uint32_t dfrgntfs_bootopt_add_file(uint32_t frn, uint32_t start_lcn, uint32_t cluster_count) {
    if (cluster_count == 0u || g_bo_count >= DFRG_MAX_BOOTOPT_ENTRIES) {
        return 0u;
    }
    g_bo_frn[g_bo_count] = frn;
    g_bo_lcn[g_bo_count] = start_lcn;
    g_bo_clusters[g_bo_count] = cluster_count;
    g_bo_count++;
    return g_bo_count;
}

/*
 * Parse ASCII layout.ini lines into the boot-optimize table.
 * Each accepted line gets a deterministic FNV-1a hash as its synthetic FRN
 * key, sequential order index as initial LCN key, and 1 cluster default size.
 * Returns count of accepted entries.
 */
WASM_EXPORT
uint32_t dfrgntfs_bootopt_parse_layout_buf(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint8_t boot_drive
) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t pos = 0u;
    uint32_t accepted = 0u;

    dfrgntfs_bootopt_clear();
    if (buf_ptr == 0u || buf_len == 0u) {
        return 0u;
    }

    while (pos < buf_len) {
        uint32_t start = pos;
        uint32_t line_len;
        while (pos < buf_len && buf[pos] != '\n') {
            pos++;
        }
        line_len = pos - start;
        if (pos < buf_len && buf[pos] == '\n') {
            pos++;
        }
        if (validate_layout_line(buf + start, line_len, boot_drive, 0u) != 0u) {
            uint32_t h = hash_path_ci(buf + start, line_len);
            if (dfrgntfs_bootopt_add_file(h, accepted, 1u) != 0u) {
                accepted++;
            } else {
                break;
            }
        }
    }
    return accepted;
}

/*
 * Sort boot-optimize table.
 * by_lcn != 0: ascending StartingLcn (BootOptimiseStartLcnCompareRoutine)
 * by_lcn == 0: ascending FileRecordNumber (BootOptimiseFrnCompareRoutine)
 */
WASM_EXPORT
uint32_t dfrgntfs_bootopt_sort(uint32_t by_lcn) {
    uint32_t i;
    uint32_t j;
    if (g_bo_count <= 1u) {
        return g_bo_count;
    }
    for (i = 1u; i < g_bo_count; i++) {
        uint32_t kf = g_bo_frn[i];
        uint32_t kl = g_bo_lcn[i];
        uint32_t kc = g_bo_clusters[i];
        j = i;
        while (j > 0u) {
            uint32_t swap = 0u;
            if (by_lcn != 0u) {
                if (g_bo_lcn[j - 1u] > kl) {
                    swap = 1u;
                }
            } else {
                if (g_bo_frn[j - 1u] > kf) {
                    swap = 1u;
                }
            }
            if (!swap) {
                break;
            }
            g_bo_frn[j] = g_bo_frn[j - 1u];
            g_bo_lcn[j] = g_bo_lcn[j - 1u];
            g_bo_clusters[j] = g_bo_clusters[j - 1u];
            j--;
        }
        g_bo_frn[j] = kf;
        g_bo_lcn[j] = kl;
        g_bo_clusters[j] = kc;
    }
    return g_bo_count;
}

WASM_EXPORT
uint32_t dfrgntfs_bootopt_count(void) {
    return g_bo_count;
}

WASM_EXPORT
uint32_t dfrgntfs_bootopt_get_frn(uint32_t index) {
    if (index >= g_bo_count) {
        return 0u;
    }
    return g_bo_frn[index];
}

WASM_EXPORT
uint32_t dfrgntfs_bootopt_get_lcn(uint32_t index) {
    if (index >= g_bo_count) {
        return DFRG_INVALID_LCN;
    }
    return g_bo_lcn[index];
}

WASM_EXPORT
uint32_t dfrgntfs_bootopt_get_clusters(uint32_t index) {
    if (index >= g_bo_count) {
        return 0u;
    }
    return g_bo_clusters[index];
}

WASM_EXPORT
uint32_t dfrgntfs_bootopt_get_total_clusters(void) {
    uint32_t i;
    uint32_t sum = 0u;
    for (i = 0u; i < g_bo_count; i++) {
        sum = sat_add_u32(sum, g_bo_clusters[i]);
    }
    return sum;
}

/*
 * Check whether the boot-optimize zone needs to be extended/relocated.
 * Uses BOOT_OPTIMISE_ZONE_RELOCATE_THRESHOLD (90%) from bootoptimizentfs.cpp:71.
 */
WASM_EXPORT
uint32_t dfrgntfs_bootopt_should_extend_zone(
    uint32_t used_clusters,
    uint32_t zone_clusters
) {
    uint32_t threshold_clusters;
    if (zone_clusters == 0u) {
        return 1u;
    }
    threshold_clusters = mul_pct_u32(zone_clusters, BOOT_OPTIMISE_ZONE_RELOCATE_THRESHOLD);
    return (used_clusters >= threshold_clusters) ? 1u : 0u;
}

/*
 * Compute target boot-optimize zone size in clusters using NT 5.1 caps
 * from bootoptimizentfs.cpp:68-72:
 *   target = max(required * 150%, 100 MiB)
 *   cap    = min(volume_clusters * 50%, 4096 MiB)
 */
WASM_EXPORT
uint32_t dfrgntfs_bootopt_calc_zone_clusters(
    uint32_t required_clusters,
    uint32_t volume_clusters,
    uint32_t bytes_per_cluster
) {
    uint32_t target;
    uint32_t min_extend;
    uint32_t max_pct_clusters;
    uint32_t max_mb_clusters;
    uint32_t cap;

    if (bytes_per_cluster == 0u) {
        bytes_per_cluster = 4096u;
    }

    target = mul_pct_u32(required_clusters, BOOT_OPTIMIZE_ZONE_EXTEND_PERCENT);
    min_extend = BOOT_OPTIMIZE_ZONE_EXTEND_MIN_SIZE_BYTES / bytes_per_cluster;
    if (target < min_extend) {
        target = min_extend;
    }

    max_pct_clusters = mul_pct_u32(volume_clusters, BOOT_OPTIMIZE_MAX_ZONE_SIZE_PERCENT);
    /* 4096 MiB / bytes_per_cluster without 64-bit math */
    if (bytes_per_cluster >= 1024u) {
        max_mb_clusters = (BOOT_OPTIMIZE_MAX_ZONE_SIZE_MB * 1024u) / (bytes_per_cluster / 1024u);
    } else {
        max_mb_clusters = 0xFFFFFFFFu;
    }

    cap = (max_pct_clusters < max_mb_clusters) ? max_pct_clusters : max_mb_clusters;
    if (target > cap) {
        target = cap;
    }
    return target;
}
