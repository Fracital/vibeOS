/*
 * NT 5.1 cufat.dll (FAT-to-NTFS Conversion Utility) freestanding C->WASM port.
 *
 * Source references:
 *   base/fs/utils/cufat/inc/convfat.hxx
 *   base/fs/utils/cufat/inc/fatntfs.hxx
 *   base/fs/utils/cufat/src/convfat.cxx
 *   base/fs/utils/cufat/src/fatntfs.cxx
 *   base/fs/utils/cufat/src/cufat.def
 *   base/fs/utils/ulib/inc/ifsentry.hxx
 *   base/fs/utils/ifsutil/inc/untfs2.hxx
 *   base/fs/utils/untfs/inc/untfs.hxx
 *   base/fs/utils/ufat/inc/fat.hxx
 *   base/fs/utils/ufat/inc/rfatsa.hxx
 */

#include <stdint.h>

#define CUFAT_EXPORT __attribute__((visibility("default")))

/* CONVERT_STATUS enum from base/fs/utils/ulib/inc/ifsentry.hxx */
#define CONVERT_STATUS_CONVERTED               0U
#define CONVERT_STATUS_INVALID_FILESYSTEM      1U
#define CONVERT_STATUS_CONVERSION_NOT_AVAIL    2U
#define CONVERT_STATUS_CANNOT_LOCK_DRIVE       3U
#define CONVERT_STATUS_ERROR                   4U
#define CONVERT_STATUS_INSUFFICIENT_SPACE      5U
#define CONVERT_STATUS_NTFS_RESERVED_NAMES     6U
#define CONVERT_STATUS_DRIVE_IS_DIRTY          7U
#define CONVERT_STATUS_INSUFFICIENT_FREE_SPACE 8U
#define CONVERT_STATUS_WRITE_PROTECTED         9U

/* Convert option flags from base/fs/utils/ulib/inc/ifsentry.hxx */
#define CONVERT_VERBOSE_FLAG                   0x00000001U
#define CONVERT_NOCHKDSK_FLAG                  0x00000002U
#define CONVERT_FORCE_DISMOUNT_FLAG            0x00000004U
#define CONVERT_PAUSE_FLAG                     0x00000008U
#define CONVERT_NOSECURITY_FLAG                0x00000010U

/* FileSystemMap[] indices from base/fs/utils/cufat/src/convfat.cxx */
#define CUFAT_FS_NTFS                          0U
#define CUFAT_FS_HPFS                          1U
#define CUFAT_FS_FAT                           2U
#define CUFAT_FS_CDFS                          3U
#define CUFAT_FS_FAT32                         4U

/* Geometry and NTFS layout constants from fatntfs.cxx, untfs.hxx, untfs2.hxx, fat.hxx */
#define MAX_NTFS_CLUSTER_SIZE                  (1024U * 4U)
#define BYTES_IN_BOOT_AREA                     0x2000U
#define SMALL_FRS_SIZE                         1024U
#define FIRST_USER_FILE_NUMBER                 16U
#define REFLECTED_MFT_SEGMENTS                 4U
#define FIRST_DISK_CLUSTER                     2U
#define BYTES_PER_DIRENT                       32U
#define AVERAGE_BYTES_PER_INDEX_ENTRY          128U
#define NAMEBUFFERSIZE                         255U

/* FAT BPB dirty flags from base/fs/utils/ufat/inc/rfatsa.hxx */
#define FAT_BPB_RESERVED_DIRTY                 0x01U
#define FAT_BPB_RESERVED_TEST_SURFACE          0x02U

/* Cache sizing constants from ConvertFATVolume in convfat.cxx */
#define CACHE_RESERVE_BYTES                    (32U * 1024U * 1024U)
#define CACHE_SMALL_RAM_THRESHOLD              (64U * 1024U * 1024U)
#define CACHE_SMALL_MAX_BYTES                  (4U * 1024U * 1024U)
#define CACHE_LARGE_MAX_BYTES                  (256U * 1024U * 1024U)

/* FAT_NTFS::Convert phase machine from base/fs/utils/cufat/src/fatntfs.cxx */
#define CUFAT_PHASE_IDLE                       0U
#define CUFAT_PHASE_INIT                       1U
#define CUFAT_PHASE_CHECK_SPACE_AND_HOLES      2U
#define CUFAT_PHASE_CREATE_BITMAPS             3U
#define CUFAT_PHASE_CREATE_ELEMENTARY          4U
#define CUFAT_PHASE_CONVERT_FILE_SYSTEM        5U
#define CUFAT_PHASE_FREE_RESERVED_SECTORS      6U
#define CUFAT_PHASE_WRITE_BOOT                 7U
#define CUFAT_PHASE_DONE                       8U
#define CUFAT_PHASE_FAILED                     9U

#define CUFAT_MAX_HOLES                        2U
#define CUFAT_STR_BUF_SIZE                     256U

/* Static state to keep the 64 KiB wasm stack clear */
typedef struct {
    uint32_t initialized;
    uint32_t phase;
    uint32_t status;
    uint32_t flags;

    /* FAT volume parameters */
    uint32_t total_sectors;
    uint32_t free_sectors;
    uint32_t sector_size;
    uint32_t sectors_per_cluster;
    uint32_t start_data_lbn;
    uint32_t reserved_sectors;
    uint32_t num_fats;
    uint32_t sectors_per_fat;
    uint32_t root_entries;
    uint32_t is_fat32;
    uint32_t is_data_aligned;
    uint32_t volume_flags;
    uint32_t cvt_zone_clusters;

    /* Computed NTFS conversion parameters */
    uint32_t cluster_factor;
    uint32_t cluster_ratio;
    uint32_t frs_size;
    uint32_t clusters_in_boot;
    uint32_t data_area_start_lcn;

    /* Needed holes: [0] = boot backup sector, [1] = contiguous MFT + mirror */
    uint32_t hole_start[CUFAT_MAX_HOLES];
    uint32_t hole_size[CUFAT_MAX_HOLES];
    uint32_t hole_count;

    /* Census and space estimation */
    uint32_t num_files;
    uint32_t num_dirs;
    uint32_t ea_clusters;
    uint32_t sectors_needed;
    uint32_t kbytes_total;
    uint32_t kbytes_free;
    uint32_t kbytes_needed;

    /* Reserved bitmap range and FAT root cleanup range */
    uint32_t reserved_start_lcn;
    uint32_t reserved_count_lcn;
    uint32_t root_cleanup_start_lcn;
    uint32_t root_cleanup_count_lcn;

    /* Conversion step counters */
    uint32_t steps_completed;
    uint32_t fat_cleanup_sectors;
} cufat_state_t;

static cufat_state_t g_state;
static uint8_t g_str_buf[CUFAT_STR_BUF_SIZE];

/*
 * Exact NTFSResvdNames[] table from CheckForNTFSReserveNames in convfat.cxx.
 */
static const char *const k_ntfs_reserved_names[12] = {
    "\\$Mft",
    "\\$MftMirr",
    "\\$LogFile",
    "\\$Volume",
    "\\$AttrDef",
    "\\$BitMap",
    "\\$Boot",
    "\\$BadClus",
    "\\$Secure",
    "\\$UpCase",
    "\\$Extend",
    "\\$Quota"
};

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t ceil_div_u32(uint32_t num, uint32_t den) {
    uint32_t q;
    uint32_t r;
    if (den == 0U) {
        return 0U;
    }
    q = num / den;
    r = num % den;
    return (r != 0U) ? (q + 1U) : q;
}

static uint32_t sat_add_u32(uint32_t a, uint32_t b) {
    uint32_t s = a + b;
    return (s < a) ? 0xFFFFFFFFU : s;
}

static uint32_t sectors_to_kbytes_u32(uint32_t sectors, uint32_t sector_size) {
    /*
     * Avoid 64-bit multiplication (__multi3) by scaling sector_size relative
     * to 1024 bytes when possible.
     */
    if (sector_size >= 1024U) {
        return sectors * (sector_size / 1024U);
    }
    if (sector_size == 512U) {
        return sectors >> 1U;
    }
    if (sector_size == 256U) {
        return sectors >> 2U;
    }
    if (sector_size == 0U) {
        return 0U;
    }
    return (sectors / 1024U) * sector_size +
           ((sectors % 1024U) * sector_size) / 1024U;
}

static uint8_t to_lower_ascii(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32U);
    }
    return c;
}

CUFAT_EXPORT void cufat_reset(void) {
    zero_bytes((uint8_t *)&g_state, (uint32_t)sizeof(g_state));
    zero_bytes(g_str_buf, CUFAT_STR_BUF_SIZE);
    g_state.phase = CUFAT_PHASE_IDLE;
    g_state.status = CONVERT_STATUS_ERROR;
}

CUFAT_EXPORT uint32_t cufat_get_string_buf(void) {
    return (uint32_t)(uintptr_t)g_str_buf;
}

/*
 * Mirrors IsConversionAvailable / FileSystemMap[] in convfat.cxx.
 * Only NTFS (index 0) has a non-NULL handler.
 * Returns index (0) when supported, 0xFFFFFFFF (-1) otherwise.
 */
CUFAT_EXPORT uint32_t cufat_is_conversion_available(uint32_t fs_id) {
    if (fs_id == CUFAT_FS_NTFS) {
        return 0U;
    }
    return 0xFFFFFFFFU;
}

/*
 * Mirrors CheckForNTFSReserveNames in convfat.cxx.
 * Compares the ASCII string in g_str_buf[0..name_len) case-insensitively
 * against the 12 reserved NTFS root names. Accepts an optional leading '\\'.
 */
CUFAT_EXPORT uint32_t cufat_is_ntfs_reserved_name(uint32_t name_len) {
    uint32_t start = 0U;
    uint32_t eff_len;
    uint32_t i;
    uint32_t j;

    if (name_len == 0U || name_len > CUFAT_STR_BUF_SIZE) {
        return 0U;
    }
    if (g_str_buf[0] == (uint8_t)'\\') {
        start = 1U;
    }
    eff_len = name_len - start;
    if (eff_len == 0U) {
        return 0U;
    }

    for (i = 0U; i < 12U; i++) {
        const char *ref = k_ntfs_reserved_names[i] + 1; /* skip leading '\\' */
        j = 0U;
        while (ref[j] != '\0' && j < eff_len) {
            if (to_lower_ascii(g_str_buf[start + j]) != to_lower_ascii((uint8_t)ref[j])) {
                break;
            }
            j++;
        }
        if (ref[j] == '\0' && j == eff_len) {
            return 1U;
        }
    }
    return 0U;
}

/*
 * Mirrors FAT_NTFS::CheckGeometryMatch in fatntfs.cxx.
 * Checks that BPB BytesPerSector matches the drive sector size.
 */
CUFAT_EXPORT uint32_t cufat_check_geometry_match(
    uint32_t bpb_sector_size,
    uint32_t drive_sector_size
) {
    if (bpb_sector_size == 0U || drive_sector_size == 0U) {
        return 0U;
    }
    return (bpb_sector_size == drive_sector_size) ? 1U : 0U;
}

/*
 * Mirrors cache block sizing in ConvertFATVolume (convfat.cxx).
 * Reserves 32 MiB for FAT + bitmaps, halves the remainder, clamps to
 * 4 MiB (<= 64 MiB remaining) or 256 MiB (> 64 MiB remaining), and
 * converts to sector blocks.
 */
CUFAT_EXPORT uint32_t cufat_compute_cache_blocks(
    uint32_t avail_pages,
    uint32_t page_size,
    uint32_t sector_size
) {
    uint32_t reserve_pages;
    uint32_t small_thresh_pages;
    uint32_t cap_pages;
    uint32_t vm_pages;
    uint32_t sectors_per_page;

    if (page_size == 0U || sector_size == 0U) {
        return 0U;
    }
    reserve_pages = CACHE_RESERVE_BYTES / page_size;
    if (avail_pages <= reserve_pages) {
        return 0U;
    }

    vm_pages = (avail_pages - reserve_pages) / 2U;
    small_thresh_pages = CACHE_SMALL_RAM_THRESHOLD / page_size;
    if (vm_pages <= small_thresh_pages) {
        cap_pages = CACHE_SMALL_MAX_BYTES / page_size;
    } else {
        cap_pages = CACHE_LARGE_MAX_BYTES / page_size;
    }
    if (vm_pages > cap_pages) {
        vm_pages = cap_pages;
    }

    sectors_per_page = page_size / sector_size;
    if (sectors_per_page == 0U) {
        return 0U;
    }
    return vm_pages * sectors_per_page;
}

/*
 * Mirrors FAT_NTFS::Initialize in fatntfs.cxx.
 * Computes _ClusterFactor, _ClusterRatio, _FrsSize, and CLUSTERS_IN_BOOT.
 */
CUFAT_EXPORT uint32_t cufat_init(
    uint32_t total_sectors,
    uint32_t free_sectors,
    uint32_t sector_size,
    uint32_t sectors_per_cluster,
    uint32_t start_data_lbn,
    uint32_t reserved_sectors,
    uint32_t num_fats,
    uint32_t sectors_per_fat,
    uint32_t root_entries,
    uint32_t is_fat32,
    uint32_t is_data_aligned,
    uint32_t volume_flags,
    uint32_t cvt_zone_clusters,
    uint32_t flags
) {
    uint32_t fat_cluster_size;
    uint32_t max_factor;
    uint32_t ntfs_cluster_bytes;

    cufat_reset();

    if (sector_size == 0U || sectors_per_cluster == 0U || total_sectors <= start_data_lbn) {
        g_state.status = CONVERT_STATUS_ERROR;
        g_state.phase = CUFAT_PHASE_FAILED;
        return 0U;
    }

    if (free_sectors > total_sectors) {
        g_state.status = CONVERT_STATUS_ERROR;
        g_state.phase = CUFAT_PHASE_FAILED;
        return 0U;
    }

    g_state.total_sectors = total_sectors;
    g_state.free_sectors = free_sectors;
    g_state.sector_size = sector_size;
    g_state.sectors_per_cluster = sectors_per_cluster;
    g_state.start_data_lbn = start_data_lbn;
    g_state.reserved_sectors = reserved_sectors;
    g_state.num_fats = num_fats;
    g_state.sectors_per_fat = sectors_per_fat;
    g_state.root_entries = root_entries;
    g_state.is_fat32 = (is_fat32 != 0U) ? 1U : 0U;
    g_state.is_data_aligned = (is_data_aligned != 0U) ? 1U : 0U;
    g_state.volume_flags = volume_flags;
    g_state.cvt_zone_clusters = cvt_zone_clusters;
    g_state.flags = flags;

    fat_cluster_size = sectors_per_cluster * sector_size;

    if (g_state.is_data_aligned) {
        max_factor = MAX_NTFS_CLUSTER_SIZE / sector_size;
        if (max_factor == 0U) {
            max_factor = 1U;
        }
        g_state.cluster_factor = (sectors_per_cluster < max_factor)
            ? sectors_per_cluster
            : max_factor;
        g_state.cluster_ratio = fat_cluster_size / MAX_NTFS_CLUSTER_SIZE;
        if (g_state.cluster_ratio == 0U) {
            g_state.cluster_ratio = 1U;
        }
    } else {
        g_state.cluster_factor = 1U;
        g_state.cluster_ratio = sectors_per_cluster;
    }

    g_state.frs_size = (SMALL_FRS_SIZE >= sector_size) ? SMALL_FRS_SIZE : sector_size;
    ntfs_cluster_bytes = g_state.cluster_factor * sector_size;
    g_state.clusters_in_boot = ceil_div_u32(BYTES_IN_BOOT_AREA, ntfs_cluster_bytes);
    g_state.data_area_start_lcn = start_data_lbn / g_state.cluster_factor;

    g_state.initialized = 1U;
    g_state.phase = CUFAT_PHASE_INIT;
    g_state.status = CONVERT_STATUS_CONVERTED;
    return 1U;
}

/*
 * Mirrors FAT_NTFS::FatClusterToLcn in fatntfs.hxx (returns LBN in sectors).
 */
CUFAT_EXPORT uint32_t cufat_fat_cluster_to_lcn(uint32_t cluster) {
    if (!g_state.initialized || cluster < FIRST_DISK_CLUSTER) {
        return 0U;
    }
    return g_state.start_data_lbn +
           (cluster - FIRST_DISK_CLUSTER) * g_state.sectors_per_cluster;
}

CUFAT_EXPORT uint32_t cufat_fat_cluster_to_ntfs_lcn(uint32_t cluster) {
    if (!g_state.initialized || cluster < FIRST_DISK_CLUSTER || g_state.cluster_factor == 0U) {
        return 0U;
    }
    return cufat_fat_cluster_to_lcn(cluster) / g_state.cluster_factor;
}

/*
 * Mirrors FAT_NTFS::QueryNeededHoles in fatntfs.cxx.
 * Hole 0: boot backup sector at (total_sectors - 1, size 1).
 * Hole 1: contiguous MFT + MFT mirror immediately before boot backup.
 */
CUFAT_EXPORT uint32_t cufat_query_needed_holes(void) {
    uint32_t mft_sectors;
    uint32_t mirror_sectors;
    uint32_t hole_size;
    uint32_t hole_start;

    if (!g_state.initialized || g_state.total_sectors < 2U) {
        g_state.status = CONVERT_STATUS_ERROR;
        return 0U;
    }

    g_state.hole_start[0] = g_state.total_sectors - 1U;
    g_state.hole_size[0] = 1U;

    mft_sectors = ceil_div_u32(g_state.frs_size * FIRST_USER_FILE_NUMBER, g_state.sector_size);
    mirror_sectors = ceil_div_u32(g_state.frs_size * REFLECTED_MFT_SEGMENTS, g_state.sector_size);
    hole_size = sat_add_u32(mft_sectors, mirror_sectors);

    if (hole_size >= g_state.hole_start[0]) {
        g_state.status = CONVERT_STATUS_ERROR;
        return 0U;
    }

    hole_start = g_state.hole_start[0] - hole_size;
    if (hole_start < g_state.start_data_lbn) {
        g_state.status = CONVERT_STATUS_ERROR;
        return 0U;
    }

    g_state.hole_start[1] = hole_start;
    g_state.hole_size[1] = hole_size;
    g_state.hole_count = 2U;
    return 1U;
}

/*
 * Mirrors FAT_NTFS::QuerySectorsNeededForConversion in fatntfs.cxx.
 */
CUFAT_EXPORT uint32_t cufat_estimate_sectors_needed(
    uint32_t file_count,
    uint32_t dir_count,
    uint32_t ea_clusters,
    uint32_t elementary_sectors
) {
    uint32_t total_entries;
    uint32_t sectors_per_frs;
    uint32_t sectors_required;
    uint32_t bytes_per_entry_x2;
    uint32_t idx_sectors;
    uint32_t ea_sectors_per_file;
    uint32_t effective_free;

    if (!g_state.initialized) {
        return 0U;
    }

    g_state.num_files = file_count;
    g_state.num_dirs = dir_count;
    g_state.ea_clusters = ea_clusters;

    total_entries = sat_add_u32(file_count, dir_count);
    sectors_per_frs = ceil_div_u32(g_state.frs_size, g_state.sector_size);

    /* Baseline when caller does not supply NTFS_SA::QuerySectorsInElementaryStructures */
    if (elementary_sectors == 0U) {
        uint32_t mft_base = (FIRST_USER_FILE_NUMBER + REFLECTED_MFT_SEGMENTS) * sectors_per_frs;
        elementary_sectors = sat_add_u32(g_state.clusters_in_boot * g_state.cluster_factor, mft_base);
    }

    sectors_required = sat_add_u32(elementary_sectors, total_entries * sectors_per_frs);

    /* Index allocation estimate: 2 * AverageBytesPerIndexEntry (128) per entry */
    bytes_per_entry_x2 = AVERAGE_BYTES_PER_INDEX_ENTRY * 2U;
    if (g_state.sector_size <= bytes_per_entry_x2) {
        idx_sectors = total_entries * (bytes_per_entry_x2 / g_state.sector_size);
    } else {
        uint32_t entries_per_sector = g_state.sector_size / bytes_per_entry_x2;
        idx_sectors = (entries_per_sector > 0U) ? (total_entries / entries_per_sector) : 0U;
    }
    sectors_required = sat_add_u32(sectors_required, idx_sectors);

    /* Extended attributes estimate from fatntfs.cxx */
    if (ea_clusters != 0U && file_count != 0U) {
        sectors_required = sat_add_u32(sectors_required, file_count * sectors_per_frs);
        ea_sectors_per_file = ea_clusters * g_state.sectors_per_cluster;
        ea_sectors_per_file = ceil_div_u32(ea_sectors_per_file, file_count);
        if (ea_sectors_per_file == 0U) {
            ea_sectors_per_file = 1U;
        }
        sectors_required = sat_add_u32(sectors_required, ea_sectors_per_file * file_count);
    }

    /* 0.1% reserve for unreported bad sectors */
    sectors_required = sat_add_u32(sectors_required, g_state.total_sectors / 1000U);

    effective_free = sat_add_u32(
        g_state.free_sectors,
        g_state.cvt_zone_clusters * g_state.sectors_per_cluster
    );

    g_state.sectors_needed = sectors_required;
    g_state.kbytes_total = sectors_to_kbytes_u32(g_state.total_sectors, g_state.sector_size);
    g_state.kbytes_free = sectors_to_kbytes_u32(effective_free, g_state.sector_size);
    g_state.kbytes_needed = sectors_to_kbytes_u32(sectors_required, g_state.sector_size);

    return sectors_required;
}

/*
 * Advances the FAT_NTFS::Convert phase state machine by one step.
 * Returns the new phase id.
 */
CUFAT_EXPORT uint32_t cufat_step_phase(void) {
    uint32_t effective_free;
    uint32_t root_offset_sec;
    uint32_t root_size_sec;

    if (!g_state.initialized) {
        g_state.status = CONVERT_STATUS_ERROR;
        g_state.phase = CUFAT_PHASE_FAILED;
        return g_state.phase;
    }

    switch (g_state.phase) {
    case CUFAT_PHASE_INIT:
        /* Step 1: CheckSpaceAndCreateHoles */
        if ((g_state.volume_flags & (FAT_BPB_RESERVED_DIRTY | FAT_BPB_RESERVED_TEST_SURFACE)) != 0U) {
            g_state.status = CONVERT_STATUS_DRIVE_IS_DIRTY;
            g_state.phase = CUFAT_PHASE_FAILED;
            return g_state.phase;
        }
        if (!cufat_query_needed_holes()) {
            g_state.phase = CUFAT_PHASE_FAILED;
            return g_state.phase;
        }
        if (g_state.sectors_needed == 0U) {
            cufat_estimate_sectors_needed(g_state.num_files, g_state.num_dirs, g_state.ea_clusters, 0U);
        }
        effective_free = sat_add_u32(
            g_state.free_sectors,
            g_state.cvt_zone_clusters * g_state.sectors_per_cluster
        );
        if (effective_free < g_state.sectors_needed) {
            g_state.status = CONVERT_STATUS_INSUFFICIENT_FREE_SPACE;
            g_state.phase = CUFAT_PHASE_FAILED;
            return g_state.phase;
        }
        g_state.phase = CUFAT_PHASE_CHECK_SPACE_AND_HOLES;
        g_state.steps_completed++;
        break;

    case CUFAT_PHASE_CHECK_SPACE_AND_HOLES:
        /* Step 2: CreateBitmaps (reserve CLUSTERS_IN_BOOT..DataAreaStart) */
        g_state.reserved_start_lcn = g_state.clusters_in_boot;
        if (g_state.data_area_start_lcn > g_state.clusters_in_boot) {
            g_state.reserved_count_lcn = g_state.data_area_start_lcn - g_state.clusters_in_boot;
        } else {
            g_state.reserved_count_lcn = 0U;
        }
        g_state.phase = CUFAT_PHASE_CREATE_BITMAPS;
        g_state.steps_completed++;
        break;

    case CUFAT_PHASE_CREATE_BITMAPS:
        /* Step 3: CreateElementary */
        g_state.phase = CUFAT_PHASE_CREATE_ELEMENTARY;
        g_state.steps_completed++;
        break;

    case CUFAT_PHASE_CREATE_ELEMENTARY:
        /* Step 4: ConvertFileSystem */
        g_state.phase = CUFAT_PHASE_CONVERT_FILE_SYSTEM;
        g_state.steps_completed++;
        break;

    case CUFAT_PHASE_CONVERT_FILE_SYSTEM:
        /* Step 5: FreeReservedSectors (mirror FAT32 vs FAT12/16 cleanup in fatntfs.cxx) */
        if (g_state.is_fat32) {
            uint32_t fat32_cleanup_end = ceil_div_u32(32U, g_state.cluster_factor);
            g_state.root_cleanup_start_lcn = g_state.clusters_in_boot;
            if (fat32_cleanup_end > g_state.clusters_in_boot) {
                g_state.root_cleanup_count_lcn = fat32_cleanup_end - g_state.clusters_in_boot;
            } else {
                g_state.root_cleanup_count_lcn = 0U;
            }
            g_state.fat_cleanup_sectors = 32U;
        } else {
            root_offset_sec = sat_add_u32(
                g_state.reserved_sectors,
                g_state.num_fats * g_state.sectors_per_fat
            );
            root_size_sec = ceil_div_u32(
                g_state.root_entries * BYTES_PER_DIRENT,
                g_state.sector_size
            );
            g_state.root_cleanup_start_lcn = root_offset_sec / g_state.cluster_factor;
            g_state.root_cleanup_count_lcn = root_size_sec / g_state.cluster_factor;
            g_state.fat_cleanup_sectors = root_size_sec;
        }
        g_state.phase = CUFAT_PHASE_FREE_RESERVED_SECTORS;
        g_state.steps_completed++;
        break;

    case CUFAT_PHASE_FREE_RESERVED_SECTORS:
        /* Step 6: WriteBoot */
        g_state.phase = CUFAT_PHASE_WRITE_BOOT;
        g_state.steps_completed++;
        break;

    case CUFAT_PHASE_WRITE_BOOT:
        g_state.status = CONVERT_STATUS_CONVERTED;
        g_state.phase = CUFAT_PHASE_DONE;
        g_state.steps_completed++;
        break;

    case CUFAT_PHASE_DONE:
    case CUFAT_PHASE_FAILED:
    default:
        break;
    }

    return g_state.phase;
}

CUFAT_EXPORT uint32_t cufat_run_all(void) {
    uint32_t guard = 0U;
    while (g_state.phase != CUFAT_PHASE_DONE &&
           g_state.phase != CUFAT_PHASE_FAILED &&
           guard < 16U) {
        cufat_step_phase();
        guard++;
    }
    return g_state.status;
}

/* Maps CONVERT_STATUS_* to a severity bucket (0=ok, 1=precondition, 2=space, 3=error). */
CUFAT_EXPORT uint32_t cufat_status_severity(uint32_t status) {
    switch (status) {
    case CONVERT_STATUS_CONVERTED:
        return 0U;
    case CONVERT_STATUS_INVALID_FILESYSTEM:
    case CONVERT_STATUS_CONVERSION_NOT_AVAIL:
    case CONVERT_STATUS_CANNOT_LOCK_DRIVE:
    case CONVERT_STATUS_NTFS_RESERVED_NAMES:
    case CONVERT_STATUS_DRIVE_IS_DIRTY:
    case CONVERT_STATUS_WRITE_PROTECTED:
        return 1U;
    case CONVERT_STATUS_INSUFFICIENT_SPACE:
    case CONVERT_STATUS_INSUFFICIENT_FREE_SPACE:
        return 2U;
    default:
        return 3U;
    }
}

/* Getters for state and statistics */
CUFAT_EXPORT uint32_t cufat_get_status(void) { return g_state.status; }
CUFAT_EXPORT uint32_t cufat_get_phase(void) { return g_state.phase; }
CUFAT_EXPORT uint32_t cufat_get_cluster_factor(void) { return g_state.cluster_factor; }
CUFAT_EXPORT uint32_t cufat_get_cluster_ratio(void) { return g_state.cluster_ratio; }
CUFAT_EXPORT uint32_t cufat_get_frs_size(void) { return g_state.frs_size; }
CUFAT_EXPORT uint32_t cufat_get_clusters_in_boot(void) { return g_state.clusters_in_boot; }
CUFAT_EXPORT uint32_t cufat_get_hole_count(void) { return g_state.hole_count; }
CUFAT_EXPORT uint32_t cufat_get_hole_start(uint32_t idx) {
    return (idx < CUFAT_MAX_HOLES) ? g_state.hole_start[idx] : 0U;
}
CUFAT_EXPORT uint32_t cufat_get_hole_size(uint32_t idx) {
    return (idx < CUFAT_MAX_HOLES) ? g_state.hole_size[idx] : 0U;
}
CUFAT_EXPORT uint32_t cufat_get_sectors_needed(void) { return g_state.sectors_needed; }
CUFAT_EXPORT uint32_t cufat_get_kbytes_total(void) { return g_state.kbytes_total; }
CUFAT_EXPORT uint32_t cufat_get_kbytes_free(void) { return g_state.kbytes_free; }
CUFAT_EXPORT uint32_t cufat_get_kbytes_needed(void) { return g_state.kbytes_needed; }
CUFAT_EXPORT uint32_t cufat_get_reserved_start_lcn(void) { return g_state.reserved_start_lcn; }
CUFAT_EXPORT uint32_t cufat_get_reserved_count_lcn(void) { return g_state.reserved_count_lcn; }
CUFAT_EXPORT uint32_t cufat_get_root_cleanup_start_lcn(void) { return g_state.root_cleanup_start_lcn; }
CUFAT_EXPORT uint32_t cufat_get_root_cleanup_count_lcn(void) { return g_state.root_cleanup_count_lcn; }
CUFAT_EXPORT uint32_t cufat_get_steps_completed(void) { return g_state.steps_completed; }
CUFAT_EXPORT uint32_t cufat_get_fat_cleanup_sectors(void) { return g_state.fat_cleanup_sectors; }
