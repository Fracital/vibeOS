/*
 * Standalone freestanding C -> WASM port of NT 5.1 Disk Defragmenter for FAT
 * (dfrgfat.exe) volume bitmap scanning, contiguous free-space placement,
 * multi-pass FAT defragmentation planner, boot-optimize file list validator
 * and ordering planner, and volume fragmentation metrics.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/dfrg/dfrgfat/dfrgfat.cpp
 *   base/fs/utils/dfrg/dfrgfat/bootoptimizefat.cpp
 *   base/fs/utils/dfrg/defragcommon.cpp
 *   base/fs/utils/dfrg/inc/dfrgcmn.h
 *   base/fs/utils/dfrg/inc/bootoptimizefat.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Engine state constants from base/fs/utils/dfrg/inc/dfrgcmn.h */
#define ENGINE_STATE_NULL             0u
#define ENGINE_STATE_IDLE             1u
#define ENGINE_STATE_RUNNING          2u

/* Defrag mode constants from base/fs/utils/dfrg/inc/dfrgcmn.h */
#define DEFRAG_MODE_NONE              0u
#define DEFRAG_MODE_ANALYZE           1u
#define DEFRAG_MODE_DEFRAG            2u
#define DEFRAG_FAILED                 0x10000000u

/* Defrag state constants from base/fs/utils/dfrg/inc/dfrgcmn.h */
#define DEFRAG_STATE_NONE             0u
#define DEFRAG_STATE_USER_STOPPED     1u
#define DEFRAG_STATE_ANALYZING        2u
#define DEFRAG_STATE_ANALYZED         3u
#define DEFRAG_STATE_REANALYZING      4u
#define DEFRAG_STATE_DEFRAGMENTING    5u
#define DEFRAG_STATE_DEFRAGMENTED     6u
#define DEFRAG_STATE_ENGINE_DEAD      7u
#define DEFRAG_STATE_BOOT_OPTIMIZING  8u

/* Engine error codes from base/fs/utils/dfrg/inc/dfrgcmn.h */
#define ENG_NOERR                     0u
#define ENG_USER_CANCELLED            1u
#define ENGERR_BAD_PARAM              2u
#define ENGERR_UNKNOWN                3u
#define ENGERR_NOMEM                  4u
#define ENGERR_GENERAL                5u
#define ENGERR_SYSTEM                 6u
#define ENGERR_LOW_FREESPACE          7u
#define ENGERR_CORRUPT_MFT            8u
#define ENGERR_RETRY                  9u

/* Pass and move flags matching DefragFat / DefragFatInitializePass */
#define PASS_COUNT                    5u
#define PASS6_MAX_REPS                5u

#define DIR_FORWARD                   0u
#define DIR_BACKWARD                  1u

#define MOVE_CONTIGUOUS               0x00000001u
#define MOVE_FRAGMENTED               0x00000002u

#define FIND_EARLIER                  0u
#define FIND_FIRST_FIT                1u
#define FIND_LAST_FIT                 2u

/* FILE_LIST_ENTRY flags matching dfrgfat.cpp */
#define FLE_NEXT_PASS                 0x80000000u
#define FLE_FRAGMENTED                0x00000001u
#define FLE_DIRECTORY                 0x00000002u
#define FLE_PAGEFILE                  0x00000004u
#define FLE_EXCLUDED                  0x00000008u

/* Bitmap bit addressing matching bootoptimizefat.cpp / defragcommon.cpp */
#define DIVIDE_BY_32(num)             ((num) >> 5)
#define MODULUS_BY_32(num)            ((num) & 0x1Fu)

/* Static freestanding capacities (keep wasm stack well under 64 KiB) */
#define DFRG_MAX_CLUSTERS             65536u
#define DFRG_BITMAP_WORDS             (DFRG_MAX_CLUSTERS / 32u)
#define DFRG_MAX_FILES                512u
#define DFRG_MAX_BOOT_FILES           256u
#define DFRG_MAX_PATH_BYTES           260u

/* FILE_LIST_ENTRY equivalent for FAT moveable files (dfrgfat.cpp) */
typedef struct {
    uint32_t frn;
    uint32_t start_lcn;
    uint32_t cluster_count;
    uint32_t extent_count;
    uint32_t flags;
} dfrg_file_entry_t;

/* BOOT_OPTIMIZE_LIST equivalent (bootoptimizefat.cpp) */
typedef struct {
    uint32_t path_hash;
    uint32_t location_lcn;
    uint32_t cluster_count;
    uint32_t flags;
} dfrg_boot_entry_t;

/* Static globals */
static uint32_t g_bitmap[DFRG_BITMAP_WORDS];
static uint32_t g_scratch_bitmap[DFRG_BITMAP_WORDS];
static dfrg_file_entry_t g_files[DFRG_MAX_FILES];
static dfrg_boot_entry_t g_boot_files[DFRG_MAX_BOOT_FILES];
static uint8_t g_path_buf[DFRG_MAX_PATH_BYTES + 4u];

static uint32_t g_total_clusters = 0u;
static uint32_t g_bytes_per_sector = 512u;
static uint32_t g_sectors_per_cluster = 8u;
static uint32_t g_bytes_per_cluster = 4096u;

static uint32_t g_engine_state = DEFRAG_STATE_NONE;
static uint32_t g_pass = 0u;
static uint32_t g_pass6_rep = 0u;
static uint32_t g_process_direction = DIR_BACKWARD;
static uint32_t g_move_flags = 0u;
static uint32_t g_last_starting_lcn = 0u;
static uint32_t g_last_found_start = 0u;
static uint32_t g_last_found_len = 0u;
static uint32_t g_last_error = ENG_NOERR;

static uint32_t g_file_count = 0u;
static uint32_t g_files_moved = 0u;
static uint32_t g_files_moved_last_pass = 0u;

static uint32_t g_frag_moves_attempted[PASS_COUNT];
static uint32_t g_frag_moves_succeeded[PASS_COUNT];
static uint32_t g_frag_moves_failed[PASS_COUNT];
static uint32_t g_contig_moves_attempted[PASS_COUNT];
static uint32_t g_contig_moves_succeeded[PASS_COUNT];
static uint32_t g_contig_moves_failed[PASS_COUNT];

static uint32_t g_boot_count = 0u;
static uint32_t g_boot_lcn_start = 0u;
static uint32_t g_boot_lcn_end = 0u;
static uint32_t g_boot_exclude_start = 0u;
static uint32_t g_boot_exclude_end = 0u;

/* Avoid libc memset/memcpy emission on wasm32 */
static void zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static void zero_u8(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static void copy_u32(uint32_t *dst, const uint32_t *src, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint32_t str_eq_ascii(const uint8_t *a, uint32_t a_len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= a_len || a[i] != (uint8_t)lit[i]) {
            return 0u;
        }
        i++;
    }
    return (i == a_len) ? 1u : 0u;
}

static uint32_t str_contains_ascii(const uint8_t *hay, uint32_t hay_len, const char *needle) {
    uint32_t n_len = 0u;
    uint32_t i;
    uint32_t j;
    while (needle[n_len] != '\0') {
        n_len++;
    }
    if (n_len == 0u || n_len > hay_len) {
        return 0u;
    }
    for (i = 0u; i <= hay_len - n_len; i++) {
        uint32_t match = 1u;
        for (j = 0u; j < n_len; j++) {
            if (hay[i + j] != (uint8_t)needle[j]) {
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

/* Reset all static state without calling memset */
WASM_EXPORT void dfrgfat_reset(void) {
    uint32_t i;
    zero_u32(g_bitmap, DFRG_BITMAP_WORDS);
    zero_u32(g_scratch_bitmap, DFRG_BITMAP_WORDS);
    for (i = 0u; i < DFRG_MAX_FILES; i++) {
        g_files[i].frn = 0u;
        g_files[i].start_lcn = 0u;
        g_files[i].cluster_count = 0u;
        g_files[i].extent_count = 0u;
        g_files[i].flags = 0u;
    }
    for (i = 0u; i < DFRG_MAX_BOOT_FILES; i++) {
        g_boot_files[i].path_hash = 0u;
        g_boot_files[i].location_lcn = 0u;
        g_boot_files[i].cluster_count = 0u;
        g_boot_files[i].flags = 0u;
    }
    zero_u8(g_path_buf, DFRG_MAX_PATH_BYTES + 4u);
    zero_u32(g_frag_moves_attempted, PASS_COUNT);
    zero_u32(g_frag_moves_succeeded, PASS_COUNT);
    zero_u32(g_frag_moves_failed, PASS_COUNT);
    zero_u32(g_contig_moves_attempted, PASS_COUNT);
    zero_u32(g_contig_moves_succeeded, PASS_COUNT);
    zero_u32(g_contig_moves_failed, PASS_COUNT);

    g_total_clusters = 0u;
    g_bytes_per_sector = 512u;
    g_sectors_per_cluster = 8u;
    g_bytes_per_cluster = 4096u;
    g_engine_state = DEFRAG_STATE_NONE;
    g_pass = 0u;
    g_pass6_rep = 0u;
    g_process_direction = DIR_BACKWARD;
    g_move_flags = 0u;
    g_last_starting_lcn = 0u;
    g_last_found_start = 0u;
    g_last_found_len = 0u;
    g_last_error = ENG_NOERR;
    g_file_count = 0u;
    g_files_moved = 0u;
    g_files_moved_last_pass = 0u;
    g_boot_count = 0u;
    g_boot_lcn_start = 0u;
    g_boot_lcn_end = 0u;
    g_boot_exclude_start = 0u;
    g_boot_exclude_end = 0u;
}

/* Initialize FAT volume geometry */
WASM_EXPORT uint32_t dfrgfat_init_volume(
    uint32_t total_clusters,
    uint32_t bytes_per_sector,
    uint32_t sectors_per_cluster
) {
    if (total_clusters == 0u || total_clusters > DFRG_MAX_CLUSTERS) {
        g_last_error = ENGERR_BAD_PARAM;
        return ENGERR_BAD_PARAM;
    }
    if (bytes_per_sector == 0u || (bytes_per_sector & (bytes_per_sector - 1u)) != 0u) {
        g_last_error = ENGERR_BAD_PARAM;
        return ENGERR_BAD_PARAM;
    }
    if (sectors_per_cluster == 0u || (sectors_per_cluster & (sectors_per_cluster - 1u)) != 0u) {
        g_last_error = ENGERR_BAD_PARAM;
        return ENGERR_BAD_PARAM;
    }
    dfrgfat_reset();
    g_total_clusters = total_clusters;
    g_bytes_per_sector = bytes_per_sector;
    g_sectors_per_cluster = sectors_per_cluster;
    g_bytes_per_cluster = bytes_per_sector * sectors_per_cluster;
    g_engine_state = DEFRAG_STATE_ANALYZED;
    g_last_error = ENG_NOERR;
    return ENG_NOERR;
}

/*
 * Mark a range of clusters used (1) or free (0) using 32-bit word operations
 * matching MarkBitMapforNTFS in base/fs/utils/dfrg/defragcommon.cpp.
 */
static void bitmap_mark_range(uint32_t *bmp, uint32_t start_lcn, uint32_t end_lcn, uint32_t used) {
    uint32_t cluster;
    if (end_lcn > g_total_clusters) {
        end_lcn = g_total_clusters;
    }
    if (end_lcn <= start_lcn) {
        return;
    }
    cluster = start_lcn;
    while (MODULUS_BY_32(cluster) != 0u && cluster < end_lcn) {
        uint32_t bit = 1u << MODULUS_BY_32(cluster);
        if (used) {
            bmp[DIVIDE_BY_32(cluster)] |= bit;
        } else {
            bmp[DIVIDE_BY_32(cluster)] &= ~bit;
        }
        cluster++;
    }
    while (end_lcn - cluster >= 32u) {
        bmp[DIVIDE_BY_32(cluster)] = used ? 0xFFFFFFFFu : 0u;
        cluster += 32u;
    }
    while (cluster < end_lcn) {
        uint32_t bit = 1u << MODULUS_BY_32(cluster);
        if (used) {
            bmp[DIVIDE_BY_32(cluster)] |= bit;
        } else {
            bmp[DIVIDE_BY_32(cluster)] &= ~bit;
        }
        cluster++;
    }
}

WASM_EXPORT uint32_t dfrgfat_bitmap_set_range(uint32_t start_lcn, uint32_t count, uint8_t used) {
    uint32_t end_lcn;
    if (start_lcn >= g_total_clusters || count == 0u) {
        return ENGERR_BAD_PARAM;
    }
    end_lcn = (count > g_total_clusters - start_lcn) ? g_total_clusters : (start_lcn + count);
    bitmap_mark_range(g_bitmap, start_lcn, end_lcn, (uint32_t)(used != 0u));
    return ENG_NOERR;
}

static uint32_t bitmap_test_bit(const uint32_t *bmp, uint32_t lcn) {
    return (bmp[DIVIDE_BY_32(lcn)] >> MODULUS_BY_32(lcn)) & 1u;
}

WASM_EXPORT uint32_t dfrgfat_bitmap_is_used(uint32_t lcn) {
    if (lcn >= g_total_clusters) {
        return 1u;
    }
    return bitmap_test_bit(g_bitmap, lcn);
}

WASM_EXPORT uint32_t dfrgfat_bitmap_count_used(void) {
    uint32_t i;
    uint32_t used = 0u;
    for (i = 0u; i < g_total_clusters; i++) {
        if (bitmap_test_bit(g_bitmap, i)) {
            used++;
        }
    }
    return used;
}

WASM_EXPORT uint32_t dfrgfat_bitmap_count_free(void) {
    uint32_t used = dfrgfat_bitmap_count_used();
    return (g_total_clusters >= used) ? (g_total_clusters - used) : 0u;
}

WASM_EXPORT uint32_t dfrgfat_bitmap_count_free_extents(void) {
    uint32_t i;
    uint32_t in_free = 0u;
    uint32_t runs = 0u;
    for (i = 0u; i < g_total_clusters; i++) {
        if (!bitmap_test_bit(g_bitmap, i)) {
            if (!in_free) {
                runs++;
                in_free = 1u;
            }
        } else {
            in_free = 0u;
        }
    }
    return runs;
}

/*
 * Find next contiguous free run in [search_start, range_end).
 * Updates g_last_found_start and g_last_found_len. Returns next search cursor.
 */
static uint32_t find_free_extent_internal(
    const uint32_t *bmp,
    uint32_t range_end,
    uint32_t search_start,
    uint32_t *out_start,
    uint32_t *out_len
) {
    uint32_t c = search_start;
    uint32_t start = 0u;
    uint32_t len = 0u;

    if (range_end > g_total_clusters) {
        range_end = g_total_clusters;
    }
    while (c < range_end && bitmap_test_bit(bmp, c)) {
        c++;
    }
    if (c < range_end) {
        start = c;
        while (c < range_end && !bitmap_test_bit(bmp, c)) {
            c++;
            len++;
        }
    }
    *out_start = start;
    *out_len = len;
    return c;
}

WASM_EXPORT uint32_t dfrgfat_find_free_extent(uint32_t search_start_lcn, uint32_t end_lcn) {
    uint32_t start = 0u;
    uint32_t len = 0u;
    uint32_t next_cursor;
    if (end_lcn == 0u || end_lcn > g_total_clusters) {
        end_lcn = g_total_clusters;
    }
    next_cursor = find_free_extent_internal(g_bitmap, end_lcn, search_start_lcn, &start, &len);
    g_last_found_start = start;
    g_last_found_len = len;
    return next_cursor;
}

/*
 * Port of FindFreeSpaceChunk from base/fs/utils/dfrg/defragcommon.cpp.
 * Optionally masks out an NTFS MFT zone before scanning for a free run
 * of at least needed_clusters. Returns starting LCN (0 if not found).
 */
WASM_EXPORT uint32_t dfrgfat_find_free_space_chunk(
    uint32_t needed_clusters,
    uint32_t is_ntfs,
    uint32_t mft_zone_start,
    uint32_t mft_zone_end
) {
    uint32_t search_lcn = 0u;
    uint32_t free_start = 0u;
    uint32_t free_count = 0u;

    if (needed_clusters == 0u || g_total_clusters == 0u) {
        g_last_found_start = 0u;
        g_last_found_len = 0u;
        return 0u;
    }

    copy_u32(g_scratch_bitmap, g_bitmap, DIVIDE_BY_32(g_total_clusters + 31u));
    if (is_ntfs && mft_zone_end > mft_zone_start) {
        bitmap_mark_range(g_scratch_bitmap, mft_zone_start, mft_zone_end, 1u);
    }

    while (free_count < needed_clusters && search_lcn < g_total_clusters) {
        search_lcn = find_free_extent_internal(
            g_scratch_bitmap,
            g_total_clusters,
            search_lcn,
            &free_start,
            &free_count
        );
        if (free_count >= needed_clusters) {
            g_last_found_start = free_start;
            g_last_found_len = free_count;
            return free_start;
        }
    }

    g_last_found_start = 0u;
    g_last_found_len = 0u;
    return 0u;
}

/*
 * Free-space finder matching FindFreeSpace(EARLIER | FIRST_FIT | LAST_FIT)
 * in base/fs/utils/dfrg/dfrgfat/dfrgfat.cpp.
 * Returns 1 if a suitable contiguous run was found (stored in g_last_found_*).
 */
WASM_EXPORT uint32_t dfrgfat_find_free_space(
    uint32_t strategy,
    uint32_t file_len,
    uint32_t current_lcn
) {
    uint32_t search_lcn = 0u;
    uint32_t range_end = g_total_clusters;
    uint32_t found = 0u;
    uint32_t best_start = 0u;
    uint32_t best_len = 0u;

    g_last_found_start = 0u;
    g_last_found_len = 0u;

    if (file_len == 0u || g_total_clusters == 0u) {
        return 0u;
    }

    if (strategy == FIND_EARLIER) {
        range_end = (current_lcn < g_total_clusters) ? current_lcn : g_total_clusters;
    } else if (strategy == FIND_LAST_FIT) {
        search_lcn = g_total_clusters / 2u;
    }

    while (search_lcn < range_end) {
        uint32_t start = 0u;
        uint32_t len = 0u;
        search_lcn = find_free_extent_internal(g_bitmap, range_end, search_lcn, &start, &len);
        if (len == 0u) {
            break;
        }
        /* Skip the boot optimize excluded region when set */
        if (g_boot_exclude_end > g_boot_exclude_start) {
            if (start < g_boot_exclude_end && (start + len) > g_boot_exclude_start) {
                continue;
            }
        }
        if (len >= file_len) {
            if (strategy == FIND_LAST_FIT) {
                best_start = start;
                best_len = len;
                found = 1u;
            } else {
                g_last_found_start = start;
                g_last_found_len = len;
                return 1u;
            }
        }
    }

    if (found) {
        g_last_found_start = best_start;
        g_last_found_len = best_len;
        return 1u;
    }
    return 0u;
}

/*
 * Exact port of IsAValidFile from base/fs/utils/dfrg/dfrgfat/bootoptimizefat.cpp.
 * Validates an OptimalLayout file entry against the boot drive letter and the
 * NT 5.1 unmovable system file exclusion list.
 */
WASM_EXPORT uint32_t dfrgfat_boot_is_valid_filename(
    const uint8_t *name_ptr,
    uint32_t name_len,
    uint32_t boot_drive_ascii
) {
    uint32_t i;
    uint32_t last_slash = 0xFFFFFFFFu;
    const uint8_t *base;
    uint32_t base_len;
    uint8_t upper_drive;

    if (name_ptr == 0 || name_len == 0u) {
        return 0u;
    }
    if (name_len > DFRG_MAX_PATH_BYTES) {
        name_len = DFRG_MAX_PATH_BYTES;
    }
    for (i = 0u; i < name_len; i++) {
        g_path_buf[i] = to_upper_ascii(name_ptr[i]);
    }
    g_path_buf[name_len] = 0u;

    /* Ignore group header and version lines */
    if (str_contains_ascii(g_path_buf, name_len, "[OPTIMALLAYOUTFILE]")) {
        return 0u;
    }
    if (str_contains_ascii(g_path_buf, name_len, "VERSION=")) {
        return 0u;
    }

    upper_drive = to_upper_ascii((uint8_t)(boot_drive_ascii & 0xFFu));
    if (g_path_buf[0] != upper_drive) {
        return 0u;
    }

    for (i = 0u; i < name_len; i++) {
        if (g_path_buf[i] == (uint8_t)'\\') {
            last_slash = i;
        }
    }
    if (last_slash == 0xFFFFFFFFu) {
        return 0u;
    }

    base = &g_path_buf[last_slash + 1u];
    base_len = name_len - (last_slash + 1u);
    if (base_len == 0u) {
        /* Trailing backslash indicates directory */
        return 1u;
    }

    if (str_eq_ascii(base, base_len, "BOOTSECT.DOS")) return 0u;
    if (str_eq_ascii(base, base_len, "SAFEBOOT.FS"))  return 0u;
    if (str_eq_ascii(base, base_len, "SAFEBOOT.CSV")) return 0u;
    if (str_eq_ascii(base, base_len, "SAFEBOOT.RSV")) return 0u;
    if (str_eq_ascii(base, base_len, "HIBERFIL.SYS")) return 0u;
    if (str_eq_ascii(base, base_len, "MEMORY.DMP"))   return 0u;
    if (str_eq_ascii(base, base_len, "PAGEFILE.SYS")) return 0u;

    return 1u;
}

/*
 * Port of CountNumberofRecordsinFile sizing heuristic from
 * base/fs/utils/dfrg/dfrgfat/bootoptimizefat.cpp.
 * Minimum 100 entries, then tripled to account for NTFS alternate streams.
 */
WASM_EXPORT uint32_t dfrgfat_boot_estimate_records(uint32_t raw_line_count) {
    if (raw_line_count < 100u) {
        raw_line_count = 100u;
    }
    return raw_line_count * 3u;
}

WASM_EXPORT void dfrgfat_boot_clear_list(void) {
    uint32_t i;
    for (i = 0u; i < DFRG_MAX_BOOT_FILES; i++) {
        g_boot_files[i].path_hash = 0u;
        g_boot_files[i].location_lcn = 0u;
        g_boot_files[i].cluster_count = 0u;
        g_boot_files[i].flags = 0u;
    }
    g_boot_count = 0u;
}

/*
 * Add an entry to the boot optimize list matching LoadOptimizeFileList:
 * on FAT volumes (is_ntfs == 0), directories are skipped because they
 * cannot be moved.
 */
WASM_EXPORT uint32_t dfrgfat_boot_add_file(
    uint32_t path_hash,
    uint32_t lcn,
    uint32_t cluster_count,
    uint8_t is_directory,
    uint8_t is_ntfs
) {
    if (g_boot_count >= DFRG_MAX_BOOT_FILES) {
        return ENGERR_NOMEM;
    }
    if (!is_ntfs && is_directory) {
        return ENG_NOERR;
    }
    g_boot_files[g_boot_count].path_hash = path_hash;
    g_boot_files[g_boot_count].location_lcn = lcn;
    g_boot_files[g_boot_count].cluster_count = cluster_count;
    g_boot_files[g_boot_count].flags = is_directory ? FLE_DIRECTORY : 0u;
    g_boot_count++;
    return ENG_NOERR;
}

/* Port of GetSizeInformationAboutFiles from bootoptimizefat.cpp */
WASM_EXPORT uint32_t dfrgfat_boot_total_clusters(void) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0u; i < g_boot_count; i++) {
        total += g_boot_files[i].cluster_count;
    }
    return total;
}

/*
 * Port of BootOptimize placement planning from bootoptimizefat.cpp.
 * Shrinks candidate free chunk size in steps of (total / 8) down to (total / 8)
 * unless files are already placed (lcn_start != 0).
 */
WASM_EXPORT uint32_t dfrgfat_boot_plan_optimize(
    uint32_t prev_start_lcn,
    uint32_t prev_end_lcn,
    uint8_t timestamp_changed,
    uint8_t is_boot_volume
) {
    uint32_t total_size;
    uint32_t step;
    uint32_t target_size;
    uint32_t found_lcn = 0u;
    uint32_t cursor;
    uint32_t i;

    if (!is_boot_volume) {
        g_last_error = ENGERR_BAD_PARAM;
        return ENGERR_BAD_PARAM;
    }

    if (timestamp_changed) {
        prev_start_lcn = 0u;
        prev_end_lcn = 0u;
    }

    total_size = dfrgfat_boot_total_clusters();
    if (total_size == 0u) {
        g_last_error = ENGERR_BAD_PARAM;
        return ENGERR_BAD_PARAM;
    }

    if (prev_end_lcn < prev_start_lcn || total_size != (prev_end_lcn - prev_start_lcn)) {
        prev_start_lcn = 0u;
        prev_end_lcn = 0u;
    }

    step = total_size / 8u;
    if (step == 0u) {
        step = 1u;
    }

    target_size = total_size;
    for (;;) {
        found_lcn = dfrgfat_find_free_space_chunk(target_size, 0u, 0u, 0u);
        if (found_lcn != 0u) {
            break;
        }
        if (prev_start_lcn != 0u) {
            break;
        }
        if (target_size <= step) {
            break;
        }
        target_size -= step;
    }

    if (found_lcn == 0u) {
        g_last_error = ENGERR_LOW_FREESPACE;
        return ENGERR_LOW_FREESPACE;
    }

    if (prev_start_lcn != 0u && found_lcn > prev_start_lcn) {
        g_last_error = ENGERR_LOW_FREESPACE;
        return ENGERR_LOW_FREESPACE;
    }

    /* Assign ordered contiguous placement matching MoveFilesInOrder */
    cursor = found_lcn;
    for (i = 0u; i < g_boot_count; i++) {
        uint32_t sz = g_boot_files[i].cluster_count;
        if (cursor + sz > found_lcn + target_size) {
            break;
        }
        g_boot_files[i].location_lcn = cursor;
        cursor += sz;
    }

    g_boot_lcn_start = found_lcn;
    g_boot_lcn_end = found_lcn + target_size;
    g_boot_exclude_start = g_boot_lcn_start;
    g_boot_exclude_end = g_boot_lcn_end;
    g_engine_state = DEFRAG_STATE_BOOT_OPTIMIZING;
    g_last_error = ENG_NOERR;
    return ENG_NOERR;
}

WASM_EXPORT uint32_t dfrgfat_boot_get_start_lcn(void) {
    return g_boot_lcn_start;
}

WASM_EXPORT uint32_t dfrgfat_boot_get_end_lcn(void) {
    return g_boot_lcn_end;
}

WASM_EXPORT uint32_t dfrgfat_boot_get_count(void) {
    return g_boot_count;
}

WASM_EXPORT void dfrgfat_file_clear(void) {
    uint32_t i;
    for (i = 0u; i < DFRG_MAX_FILES; i++) {
        g_files[i].frn = 0u;
        g_files[i].start_lcn = 0u;
        g_files[i].cluster_count = 0u;
        g_files[i].extent_count = 0u;
        g_files[i].flags = 0u;
    }
    g_file_count = 0u;
    g_files_moved = 0u;
    g_files_moved_last_pass = 0u;
}

WASM_EXPORT uint32_t dfrgfat_file_add(
    uint32_t frn,
    uint32_t start_lcn,
    uint32_t cluster_count,
    uint32_t extent_count,
    uint8_t is_directory,
    uint8_t is_pagefile,
    uint8_t is_excluded
) {
    uint32_t flags = 0u;
    if (g_file_count >= DFRG_MAX_FILES || frn == 0u) {
        return ENGERR_BAD_PARAM;
    }
    if (extent_count == 0u && cluster_count > 0u) {
        extent_count = 1u;
    }
    if (extent_count > 1u) {
        flags |= FLE_FRAGMENTED;
    }
    if (is_directory) {
        flags |= FLE_DIRECTORY;
    }
    if (is_pagefile) {
        flags |= FLE_PAGEFILE;
    }
    if (is_excluded) {
        flags |= FLE_EXCLUDED;
    }
    g_files[g_file_count].frn = frn;
    g_files[g_file_count].start_lcn = start_lcn;
    g_files[g_file_count].cluster_count = cluster_count;
    g_files[g_file_count].extent_count = extent_count;
    g_files[g_file_count].flags = flags;
    g_file_count++;
    return ENG_NOERR;
}

static uint32_t count_fragmented_files(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < g_file_count; i++) {
        if ((g_files[i].flags & FLE_FRAGMENTED) != 0u) {
            n++;
        }
    }
    return n;
}

/*
 * Port of DefragFatInitializePass from base/fs/utils/dfrg/dfrgfat/dfrgfat.cpp.
 */
WASM_EXPORT uint32_t dfrgfat_init_pass(uint32_t pass_num) {
    uint32_t i;
    if (pass_num < 1u || pass_num > PASS_COUNT) {
        g_last_error = ENGERR_BAD_PARAM;
        return ENGERR_BAD_PARAM;
    }

    for (i = 0u; i < g_file_count; i++) {
        g_files[i].flags &= ~FLE_NEXT_PASS;
    }

    g_pass = pass_num;
    g_files_moved_last_pass = 0u;
    g_engine_state = DEFRAG_STATE_DEFRAGMENTING;

    switch (pass_num) {
    case 1u:
        g_process_direction = DIR_BACKWARD;
        g_move_flags = MOVE_CONTIGUOUS;
        break;
    case 2u:
    case 4u:
        g_process_direction = DIR_FORWARD;
        g_move_flags = MOVE_FRAGMENTED;
        break;
    case 3u:
    case 5u:
        g_process_direction = DIR_BACKWARD;
        g_move_flags = MOVE_FRAGMENTED | MOVE_CONTIGUOUS;
        break;
    default:
        return ENGERR_BAD_PARAM;
    }

    g_last_starting_lcn = (g_process_direction == DIR_FORWARD) ? 0u : g_total_clusters;
    return ENG_NOERR;
}

/*
 * Select the next candidate file matching g_move_flags in g_process_direction
 * and attempt to move it using the NT 5.1 pass strategy.
 * Returns 1 if a file was processed, 0 if the pass has no remaining candidates.
 */
WASM_EXPORT uint32_t dfrgfat_step_file_move(void) {
    uint32_t i;
    uint32_t chosen = 0xFFFFFFFFu;
    uint32_t chosen_lcn = 0u;
    uint32_t is_frag;
    uint32_t moved = 0u;
    uint32_t pass_idx;

    if (g_pass < 1u || g_pass > PASS_COUNT) {
        return 0u;
    }
    pass_idx = g_pass - 1u;

    for (i = 0u; i < g_file_count; i++) {
        uint32_t fl = g_files[i].flags;
        uint32_t match = 0u;
        if ((fl & FLE_NEXT_PASS) != 0u || (fl & FLE_EXCLUDED) != 0u) {
            continue;
        }
        if ((fl & FLE_DIRECTORY) != 0u || g_files[i].cluster_count == 0u) {
            continue;
        }
        if ((fl & FLE_FRAGMENTED) != 0u) {
            match = (g_move_flags & MOVE_FRAGMENTED) != 0u;
        } else {
            match = (g_move_flags & MOVE_CONTIGUOUS) != 0u;
        }
        if (!match) {
            continue;
        }

        if (chosen == 0xFFFFFFFFu) {
            chosen = i;
            chosen_lcn = g_files[i].start_lcn;
        } else if (g_process_direction == DIR_FORWARD) {
            if (g_files[i].start_lcn < chosen_lcn) {
                chosen = i;
                chosen_lcn = g_files[i].start_lcn;
            }
        } else {
            if (g_files[i].start_lcn > chosen_lcn) {
                chosen = i;
                chosen_lcn = g_files[i].start_lcn;
            }
        }
    }

    if (chosen == 0xFFFFFFFFu) {
        return 0u;
    }

    g_files[chosen].flags |= FLE_NEXT_PASS;
    is_frag = (g_files[chosen].flags & FLE_FRAGMENTED) != 0u;
    g_last_starting_lcn = g_files[chosen].start_lcn;

    if (g_pass == 1u) {
        if (!is_frag) {
            g_contig_moves_attempted[pass_idx]++;
            if (dfrgfat_find_free_space(FIND_EARLIER, g_files[chosen].cluster_count, g_files[chosen].start_lcn)) {
                moved = 1u;
            }
        }
    } else if (g_pass == 2u || g_pass == 4u) {
        if (is_frag) {
            g_frag_moves_attempted[pass_idx]++;
            if (dfrgfat_find_free_space(FIND_EARLIER, g_files[chosen].cluster_count, g_files[chosen].start_lcn)) {
                moved = 1u;
            } else if (dfrgfat_find_free_space(FIND_FIRST_FIT, g_files[chosen].cluster_count, g_files[chosen].start_lcn)) {
                moved = 1u;
            }
        }
    } else {
        /* Passes 3 and 5: move both contiguous and fragmented files earlier */
        if (is_frag) {
            g_frag_moves_attempted[pass_idx]++;
        } else {
            g_contig_moves_attempted[pass_idx]++;
        }
        if (dfrgfat_find_free_space(FIND_EARLIER, g_files[chosen].cluster_count, g_files[chosen].start_lcn)) {
            moved = 1u;
        }
    }

    if (moved) {
        uint32_t old_start = g_files[chosen].start_lcn;
        uint32_t count = g_files[chosen].cluster_count;
        uint32_t new_start = g_last_found_start;

        if (!is_frag) {
            bitmap_mark_range(g_bitmap, old_start, old_start + count, 0u);
        }
        bitmap_mark_range(g_bitmap, new_start, new_start + count, 1u);

        g_files[chosen].start_lcn = new_start;
        g_files[chosen].extent_count = 1u;
        g_files[chosen].flags &= ~FLE_FRAGMENTED;

        g_files_moved++;
        g_files_moved_last_pass++;
        if (is_frag) {
            g_frag_moves_succeeded[pass_idx]++;
        } else {
            g_contig_moves_succeeded[pass_idx]++;
        }
    } else {
        if (is_frag) {
            g_frag_moves_failed[pass_idx]++;
        } else {
            g_contig_moves_failed[pass_idx]++;
        }
    }

    return 1u;
}

/*
 * Port of DefragFat 6-pass loop from base/fs/utils/dfrg/dfrgfat/dfrgfat.cpp.
 * Skips passes 2 and 4 when NumFraggedFiles == 0; repeats pass 5 up to 5 times
 * while FilesMovedInLastPass > 0.
 */
WASM_EXPORT uint32_t dfrgfat_run_defrag(void) {
    uint32_t pass;
    g_pass6_rep = 0u;
    g_files_moved = 0u;
    g_engine_state = DEFRAG_STATE_DEFRAGMENTING;

    for (pass = 1u; pass <= 6u; pass++) {
        if (pass == 2u || pass == 4u) {
            if (count_fragmented_files() == 0u) {
                pass++;
            }
        } else if (pass == 6u) {
            if (g_files_moved_last_pass == 0u || g_pass6_rep > PASS6_MAX_REPS) {
                g_engine_state = DEFRAG_STATE_DEFRAGMENTED;
                return ENG_NOERR;
            }
            pass = 5u;
            g_pass6_rep++;
        }

        if (dfrgfat_init_pass(pass) != ENG_NOERR) {
            return g_last_error;
        }
        while (dfrgfat_step_file_move()) {
            /* Advance through all candidate files in this pass */
        }
    }

    g_engine_state = DEFRAG_STATE_DEFRAGMENTED;
    return ENG_NOERR;
}

/*
 * Return FAT volume and pass statistics matching DisplayFatVolumeStats
 * in base/fs/utils/dfrg/dfrgfat/dfrgfat.cpp.
 */
WASM_EXPORT uint32_t dfrgfat_get_stats(uint32_t stat_id) {
    uint32_t i;
    switch (stat_id) {
    case 0u:
        return g_total_clusters;
    case 1u:
        return dfrgfat_bitmap_count_used();
    case 2u:
        return dfrgfat_bitmap_count_free();
    case 3u:
        return dfrgfat_bitmap_count_free_extents();
    case 4u: {
        uint32_t free_clusters = dfrgfat_bitmap_count_free();
        uint32_t free_runs = dfrgfat_bitmap_count_free_extents();
        if (free_clusters == 0u) {
            return 0u;
        }
        return (100u * free_runs) / free_clusters;
    }
    case 5u: {
        uint32_t total_files = 0u;
        for (i = 0u; i < g_file_count; i++) {
            if ((g_files[i].flags & FLE_DIRECTORY) == 0u) {
                total_files++;
            }
        }
        return total_files;
    }
    case 6u:
        return count_fragmented_files();
    case 7u: {
        uint32_t excess = 0u;
        for (i = 0u; i < g_file_count; i++) {
            if ((g_files[i].flags & FLE_DIRECTORY) == 0u && g_files[i].extent_count > 1u) {
                excess += (g_files[i].extent_count - 1u);
            }
        }
        return excess;
    }
    case 8u: {
        uint32_t dirs = 0u;
        for (i = 0u; i < g_file_count; i++) {
            if ((g_files[i].flags & FLE_DIRECTORY) != 0u) {
                dirs++;
            }
        }
        return dirs;
    }
    case 9u: {
        uint32_t frag_dirs = 0u;
        for (i = 0u; i < g_file_count; i++) {
            if ((g_files[i].flags & FLE_DIRECTORY) != 0u && (g_files[i].flags & FLE_FRAGMENTED) != 0u) {
                frag_dirs++;
            }
        }
        return frag_dirs;
    }
    case 10u: {
        uint32_t excess_dirs = 0u;
        for (i = 0u; i < g_file_count; i++) {
            if ((g_files[i].flags & FLE_DIRECTORY) != 0u && g_files[i].extent_count > 1u) {
                excess_dirs += (g_files[i].extent_count - 1u);
            }
        }
        return excess_dirs;
    }
    case 11u: {
        uint32_t used = dfrgfat_bitmap_count_used();
        uint32_t frag_clusters = 0u;
        if (used == 0u) {
            return 0u;
        }
        for (i = 0u; i < g_file_count; i++) {
            if ((g_files[i].flags & FLE_FRAGMENTED) != 0u) {
                frag_clusters += g_files[i].cluster_count;
            }
        }
        return (100u * frag_clusters) / used;
    }
    case 12u:
        return g_files_moved;
    case 13u:
        return g_files_moved_last_pass;
    case 14u:
        return g_pass;
    case 15u:
        return g_pass6_rep;
    case 16u:
        return g_engine_state;
    case 17u:
        return g_last_error;
    case 18u:
        return g_last_found_start;
    case 19u:
        return g_last_found_len;
    case 20u: {
        uint32_t sum = 0u;
        for (i = 0u; i < PASS_COUNT; i++) {
            sum += g_frag_moves_attempted[i];
        }
        return sum;
    }
    case 21u: {
        uint32_t sum = 0u;
        for (i = 0u; i < PASS_COUNT; i++) {
            sum += g_frag_moves_succeeded[i];
        }
        return sum;
    }
    case 22u: {
        uint32_t sum = 0u;
        for (i = 0u; i < PASS_COUNT; i++) {
            sum += g_contig_moves_attempted[i];
        }
        return sum;
    }
    case 23u: {
        uint32_t sum = 0u;
        for (i = 0u; i < PASS_COUNT; i++) {
            sum += g_contig_moves_succeeded[i];
        }
        return sum;
    }
    case 24u:
        return g_bytes_per_cluster;
    case 25u: {
        uint32_t pf_clusters = 0u;
        for (i = 0u; i < g_file_count; i++) {
            if ((g_files[i].flags & FLE_PAGEFILE) != 0u) {
                pf_clusters += g_files[i].cluster_count;
            }
        }
        return pf_clusters;
    }
    case 26u: {
        uint32_t pf_frags = 0u;
        for (i = 0u; i < g_file_count; i++) {
            if ((g_files[i].flags & FLE_PAGEFILE) != 0u) {
                pf_frags += g_files[i].extent_count;
            }
        }
        return pf_frags;
    }
    default:
        return 0u;
    }
}
