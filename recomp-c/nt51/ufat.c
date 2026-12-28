/*
 * NT 5.1 ufat.dll FAT12/FAT16/FAT32 utility helpers
 * Ported to freestanding C for WebAssembly (no imports, no libc).
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/ufat/:
 *   inc/fat.hxx      - FirstDiskCluster, MaxNumClusForSmallFat, MinNumClusForFat32,
 *                      fFat12/fFat16/fFat32, FAT inline accessors & classifiers
 *   src/fat.cxx      - FAT::Initialize, Index12, Set12, Query*Clusters,
 *                      QueryNthCluster, QueryLengthOfChain
 *   src/fatsa.cxx    - CSEC_FAT*, MIN_CLUS_BIG, MAX_CLUS_BIG, MIN_CLUS_FAT32,
 *                      FAT_SA::ComputeSecClus, FAT_SA::IsValidString
 *   src/rfatsa.cxx   - MAX_CLUS_SMALL/BIG/BIG32, sigSUPERSEC1/2, NUMBER_OF_FATS,
 *                      RoundUpDiv, MapSectorToCluster, REAL_FAT_SA::ComputeSecClus
 *   inc/fatdent.hxx  - SHORT_FAT_DIRENT, LONG_FAT_DIRENT, LONG_DIRENT_TYPE_*
 *   src/fatdent.cxx  - FAT_DIRENT::QueryChecksum, IsWellTerminatedLongNameEntry,
 *                      TimeStampsAreValid, IsValidLongName
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

/* Constants from inc/fat.hxx */
#define FIRST_DISK_CLUSTER        2u
#define MAX_NUM_CLUS_SMALL_FAT    4086u
#define MIN_NUM_CLUS_FAT32        65526u
#define FAT_BITS_12               12u
#define FAT_BITS_16               16u
#define FAT_BITS_32               32u

/* Constants from src/fatsa.cxx */
#define CSEC_FAT32MEG             65536u
#define CSEC_FAT16BIT             32680u
#define CSEC_FAT32BIT             (1024u * 1024u)
#define MIN_CLUS_BIG              4085u
#define MAX_CLUS_BIG              65525u
#define MIN_CLUS_FAT32            65536u

/* Constants from src/rfatsa.cxx */
#define MAX_CLUS_SMALL            4086u
#define MAX_CLUS_ENT_SMALL        4087u
#define MIN_CLUS_BIG_RFAT         4087u
#define MAX_CLUS_BIG_RFAT         65526u
#define MAX_CLUS_ENT_BIG          65527u
#define MIN_CLUS_BIG32            65527u
#define MAX_CLUS_BIG32            0x0FFFFFF6u
#define MAX_CLUS_ENT_BIG32        0x0FFFFFF7u
#define SIG_SUPERSEC1             0x55u
#define SIG_SUPERSEC2             0xAAu
#define NUMBER_OF_FATS            2u

/* Media type codes matching NT MEDIA_TYPE values used in ComputeSecClus */
#define MEDIA_CODE_UNKNOWN        0u
#define MEDIA_CODE_F5_320_512     1u
#define MEDIA_CODE_F5_360_512     2u
#define MEDIA_CODE_F3_720_512     3u
#define MEDIA_CODE_F3_2PT88_512   4u
#define MEDIA_CODE_F3_20PT8_512   5u
#define MEDIA_CODE_F5_640_512     6u
#define MEDIA_CODE_F3_640_512     7u
#define MEDIA_CODE_F5_720_512     8u
#define MEDIA_CODE_F3_128MB_512   9u
#define MEDIA_CODE_F8_256_128     10u
#define MEDIA_CODE_F3_230MB_512   11u

/* Constants from inc/fatdent.hxx */
#define LONG_DIRENT_TYPE_NAME     0u
#define LONG_DIRENT_TYPE_CLASS    1u
#define DIRENT_ATTR_LONG_NAME     0x0Fu
#define DIRENT_ERASED             0xE5u
#define DIRENT_LAST_LONG_FLAG     0x40u
#define DIRENT_SIZE               32u

#define FAT_BUF_SIZE              4096u
#define DIRENT_BUF_SIZE           512u
#define BPB_BUF_SIZE              512u
#define NAME_BUF_SIZE             256u

#define ROUND_UP_DIV(num, div)    (((num) / (div)) + (((num) % (div)) ? 1u : 0u))

#define UFAT_EXPORT __attribute__((used, visibility("default")))

/* Static buffers to stay well under the 64 KiB wasm stack */
static uint8_t g_fat_buf[FAT_BUF_SIZE];
static uint8_t g_dirent_buf[DIRENT_BUF_SIZE];
static uint8_t g_bpb_buf[BPB_BUF_SIZE];
static uint8_t g_name_buf[NAME_BUF_SIZE];

/* Active FAT table state (mirrors class FAT fields in inc/fat.hxx) */
static uint32_t g_num_entries = 0u;
static uint32_t g_low_eoc = 0u;
static uint32_t g_eoc = 0u;
static uint32_t g_bad_cluster = 0u;
static uint32_t g_low_reserved = 0u;
static uint32_t g_high_reserved = 0u;
static uint32_t g_fat_bits = 0u;
static uint32_t g_allocated_cache = 0xFFFFFFFFu;

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static uint32_t is_power_of_two(uint32_t v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

/* Buffer pointer exports for host inspection and test setup */
UFAT_EXPORT uint32_t ufat_get_fat_buf(void) {
    return (uint32_t)(unsigned long)g_fat_buf;
}

UFAT_EXPORT uint32_t ufat_get_dirent_buf(void) {
    return (uint32_t)(unsigned long)g_dirent_buf;
}

UFAT_EXPORT uint32_t ufat_get_bpb_buf(void) {
    return (uint32_t)(unsigned long)g_bpb_buf;
}

UFAT_EXPORT uint32_t ufat_get_name_buf(void) {
    return (uint32_t)(unsigned long)g_name_buf;
}

UFAT_EXPORT uint32_t ufat_get_fat_bits(void) {
    return g_fat_bits;
}

UFAT_EXPORT uint32_t ufat_get_num_entries(void) {
    return g_num_entries;
}

/* FAT::Initialize bit-width classification (src/fat.cxx) */
UFAT_EXPORT uint32_t ufat_fat_bits_for_entries(uint32_t num_entries) {
    if (num_entries < FIRST_DISK_CLUSTER + MAX_NUM_CLUS_SMALL_FAT) {
        return FAT_BITS_12;
    } else if (num_entries < FIRST_DISK_CLUSTER + MIN_NUM_CLUS_FAT32) {
        return FAT_BITS_16;
    } else {
        return FAT_BITS_32;
    }
}

UFAT_EXPORT uint32_t ufat_eoc_marker(uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) return 0x0FFFFFFFu;
    if (fat_bits == FAT_BITS_16) return 0xFFFFu;
    return 0x0FFFu;
}

UFAT_EXPORT uint32_t ufat_low_eoc_marker(uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) return 0x0FFFFFF8u;
    if (fat_bits == FAT_BITS_16) return 0xFFF8u;
    return 0x0FF8u;
}

UFAT_EXPORT uint32_t ufat_bad_marker(uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) return 0x0FFFFFF7u;
    if (fat_bits == FAT_BITS_16) return 0xFFF7u;
    return 0x0FF7u;
}

UFAT_EXPORT uint32_t ufat_reserved_low(uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) return 0x0FFFFFF0u;
    if (fat_bits == FAT_BITS_16) return 0xFFF0u;
    return 0x0FF0u;
}

UFAT_EXPORT uint32_t ufat_reserved_high(uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) return 0x0FFFFFF6u;
    if (fat_bits == FAT_BITS_16) return 0xFFF6u;
    return 0x0FF6u;
}

/* FAT_SA::ComputeSecClus / REAL_FAT_SA::ComputeSecClus (src/fatsa.cxx, src/rfatsa.cxx) */
UFAT_EXPORT uint32_t ufat_compute_sec_clus(uint32_t sectors, uint32_t fat_bits, uint32_t media_code) {
    uint32_t sec_per_clus;
    uint32_t threshold;

    if (fat_bits == FAT_BITS_32) {
        if (sectors >= 64u * 1024u * 1024u) {
            return 64u; /* over 32GB -> 32K */
        } else if (sectors >= 32u * 1024u * 1024u) {
            return 32u; /* up to 32GB -> 16K */
        } else if (sectors >= 16u * 1024u * 1024u) {
            return 16u; /* up to 16GB -> 8K */
        } else {
            return 8u;  /* up to 8GB -> 4K */
        }
    }

    if (fat_bits == FAT_BITS_12) {
        threshold = MIN_CLUS_BIG;
        sec_per_clus = 1u;
    } else {
        threshold = MAX_CLUS_BIG;
        sec_per_clus = 1u;
    }

    while (sectors >= threshold && sec_per_clus < 128u && threshold <= 0x7FFFFFFFu) {
        sec_per_clus *= 2u;
        threshold *= 2u;
    }

    switch (media_code) {
        case MEDIA_CODE_F5_320_512:
        case MEDIA_CODE_F5_360_512:
        case MEDIA_CODE_F3_720_512:
        case MEDIA_CODE_F3_2PT88_512:
        case MEDIA_CODE_F5_640_512:
        case MEDIA_CODE_F3_640_512:
        case MEDIA_CODE_F5_720_512:
            sec_per_clus = 2u;
            break;
        case MEDIA_CODE_F3_20PT8_512:
        case MEDIA_CODE_F3_128MB_512:
        case MEDIA_CODE_F8_256_128:
            sec_per_clus = 4u;
            break;
        case MEDIA_CODE_F3_230MB_512:
            sec_per_clus = 8u;
            break;
        default:
            break;
    }

    return sec_per_clus;
}

/* FAT sector count calculation from FAT::Initialize (src/fat.cxx) */
UFAT_EXPORT uint32_t ufat_fat_sectors_for_entries(uint32_t num_entries, uint32_t sector_size, uint32_t fat_bits) {
    uint32_t bytes;
    if (sector_size == 0u || num_entries == 0u) {
        return 0u;
    }
    if (fat_bits == FAT_BITS_32) {
        bytes = num_entries * 4u;
    } else if (fat_bits == FAT_BITS_16) {
        bytes = num_entries * 2u;
    } else {
        bytes = ((num_entries * 3u) + 1u) / 2u;
    }
    return (bytes + (sector_size - 1u)) / sector_size;
}

/* Maximum FAT entries supported by num_sectors from FAT::Initialize (src/fat.cxx) */
UFAT_EXPORT uint32_t ufat_max_entries_for_sectors(uint32_t num_sectors, uint32_t sector_size, uint32_t fat_bits) {
    uint32_t total_bytes;
    if (num_sectors == 0u || sector_size == 0u) {
        return 0u;
    }
    total_bytes = num_sectors * sector_size;
    if (fat_bits == FAT_BITS_32) {
        return total_bytes / 4u;
    } else if (fat_bits == FAT_BITS_16) {
        return total_bytes / 2u;
    } else {
        return (total_bytes * 2u) / 3u;
    }
}

/* MapSectorToCluster macro from src/rfatsa.cxx */
UFAT_EXPORT uint32_t ufat_map_sector_to_cluster(uint32_t sector, uint32_t sec_per_clus, uint32_t start_data_lbn) {
    if (sec_per_clus == 0u || sector < start_data_lbn) {
        return 0u;
    }
    return ((sector - start_data_lbn) / sec_per_clus) + FIRST_DISK_CLUSTER;
}

static uint32_t fat_max_entries_in_buf(uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) {
        return FAT_BUF_SIZE / 4u;
    } else if (fat_bits == FAT_BITS_16) {
        return FAT_BUF_SIZE / 2u;
    }
    return (FAT_BUF_SIZE * 2u) / 3u;
}

/* FAT::Initialize + FAT::SetEarlyEntries (inc/fat.hxx, src/fat.cxx) */
UFAT_EXPORT uint32_t ufat_init_table(uint32_t num_entries, uint32_t fat_bits, uint32_t media_byte) {
    uint32_t max_entries;

    if (fat_bits != FAT_BITS_12 && fat_bits != FAT_BITS_16 && fat_bits != FAT_BITS_32) {
        fat_bits = ufat_fat_bits_for_entries(num_entries);
    }
    max_entries = fat_max_entries_in_buf(fat_bits);
    if (num_entries < FIRST_DISK_CLUSTER + 1u || num_entries > max_entries) {
        return 0u;
    }

    zero_bytes(g_fat_buf, FAT_BUF_SIZE);
    g_fat_bits = fat_bits;
    g_num_entries = num_entries;
    g_low_eoc = ufat_low_eoc_marker(fat_bits);
    g_eoc = ufat_eoc_marker(fat_bits);
    g_bad_cluster = ufat_bad_marker(fat_bits);
    g_low_reserved = ufat_reserved_low(fat_bits);
    g_high_reserved = ufat_reserved_high(fat_bits);
    g_allocated_cache = 0xFFFFFFFFu;

    g_fat_buf[0] = (uint8_t)(media_byte & 0xFFu);
    g_fat_buf[1] = 0xFFu;
    g_fat_buf[2] = 0xFFu;
    if (fat_bits == FAT_BITS_32) {
        g_fat_buf[3] = 0x0Fu;
        g_fat_buf[4] = 0xFFu;
        g_fat_buf[5] = 0xFFu;
        g_fat_buf[6] = 0xFFu;
        g_fat_buf[7] = 0x0Fu;
    } else if (fat_bits == FAT_BITS_16) {
        g_fat_buf[3] = 0xFFu;
    }

    return g_num_entries;
}

/* FAT::QueryMediaByte (inc/fat.hxx) */
UFAT_EXPORT uint32_t ufat_query_media_byte(void) {
    if (g_fat_bits == 0u) {
        return 0u;
    }
    if (g_fat_buf[2] == 0xFFu && g_fat_buf[1] == 0xFFu &&
        ((g_fat_bits != FAT_BITS_12) ? ((g_fat_buf[3] & 0x0Fu) == 0x0Fu) : 1u)) {
        return (uint32_t)g_fat_buf[0];
    }
    return 0u;
}

/* FAT::Index12 (src/fat.cxx) */
UFAT_EXPORT uint32_t ufat_index12(uint32_t cluster) {
    uint32_t n = cluster * 3u;
    uint32_t idx = n / 2u;
    if (idx + 1u >= FAT_BUF_SIZE) {
        return 0u;
    }
    if (n & 1u) {
        return ((uint32_t)g_fat_buf[idx] >> 4) | ((uint32_t)g_fat_buf[idx + 1u] << 4);
    }
    return (uint32_t)g_fat_buf[idx] | (((uint32_t)g_fat_buf[idx + 1u] & 0x0Fu) << 8);
}

/* FAT::Set12 (src/fat.cxx) */
UFAT_EXPORT void ufat_set12(uint32_t cluster, uint32_t value) {
    uint32_t n = cluster * 3u;
    uint32_t idx = n / 2u;
    if (idx + 1u >= FAT_BUF_SIZE) {
        return;
    }
    if (n & 1u) {
        g_fat_buf[idx] = (uint8_t)((g_fat_buf[idx] & 0x0Fu) | ((value & 0x000Fu) << 4));
        g_fat_buf[idx + 1u] = (uint8_t)((value & 0x0FF0u) >> 4);
    } else {
        g_fat_buf[idx] = (uint8_t)(value & 0x00FFu);
        g_fat_buf[idx + 1u] = (uint8_t)((g_fat_buf[idx + 1u] & 0xF0u) | ((value & 0x0F00u) >> 8));
    }
    g_allocated_cache = 0xFFFFFFFFu;
}

UFAT_EXPORT uint32_t ufat_is_in_range(uint32_t cluster) {
    return (cluster >= FIRST_DISK_CLUSTER && cluster < g_num_entries) ? 1u : 0u;
}

UFAT_EXPORT uint32_t ufat_get_entry(uint32_t cluster) {
    uint32_t off;
    if (g_fat_bits == FAT_BITS_12) {
        return ufat_index12(cluster);
    } else if (g_fat_bits == FAT_BITS_16) {
        off = cluster * 2u;
        if (off + 1u >= FAT_BUF_SIZE) return 0u;
        return (uint32_t)read_u16_le(&g_fat_buf[off]);
    } else if (g_fat_bits == FAT_BITS_32) {
        off = cluster * 4u;
        if (off + 3u >= FAT_BUF_SIZE) return 0u;
        return read_u32_le(&g_fat_buf[off]) & 0x0FFFFFFFu;
    }
    return 0u;
}

UFAT_EXPORT void ufat_set_entry(uint32_t cluster, uint32_t value) {
    uint32_t off;
    uint32_t cur;
    if (g_fat_bits == FAT_BITS_12) {
        ufat_set12(cluster, value);
    } else if (g_fat_bits == FAT_BITS_16) {
        off = cluster * 2u;
        if (off + 1u >= FAT_BUF_SIZE) return;
        g_fat_buf[off] = (uint8_t)(value & 0xFFu);
        g_fat_buf[off + 1u] = (uint8_t)((value >> 8) & 0xFFu);
        g_allocated_cache = 0xFFFFFFFFu;
    } else if (g_fat_bits == FAT_BITS_32) {
        off = cluster * 4u;
        if (off + 3u >= FAT_BUF_SIZE) return;
        /* Preserve top 4 reserved bits per FAT::Set32 (inc/fat.hxx) */
        cur = read_u32_le(&g_fat_buf[off]) & 0xF0000000u;
        cur |= (value & 0x0FFFFFFFu);
        g_fat_buf[off] = (uint8_t)(cur & 0xFFu);
        g_fat_buf[off + 1u] = (uint8_t)((cur >> 8) & 0xFFu);
        g_fat_buf[off + 2u] = (uint8_t)((cur >> 16) & 0xFFu);
        g_fat_buf[off + 3u] = (uint8_t)((cur >> 24) & 0xFFu);
        g_allocated_cache = 0xFFFFFFFFu;
    }
}

UFAT_EXPORT uint32_t ufat_is_free_value(uint32_t val) {
    return (val == 0u) ? 1u : 0u;
}

UFAT_EXPORT uint32_t ufat_is_eoc_value(uint32_t val, uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) val &= 0x0FFFFFFFu;
    return (val >= ufat_low_eoc_marker(fat_bits)) ? 1u : 0u;
}

UFAT_EXPORT uint32_t ufat_is_bad_value(uint32_t val, uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) val &= 0x0FFFFFFFu;
    return (val == ufat_bad_marker(fat_bits)) ? 1u : 0u;
}

UFAT_EXPORT uint32_t ufat_is_reserved_value(uint32_t val, uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_32) val &= 0x0FFFFFFFu;
    return (val >= ufat_reserved_low(fat_bits) && val <= ufat_reserved_high(fat_bits)) ? 1u : 0u;
}

UFAT_EXPORT uint32_t ufat_is_cluster_free(uint32_t cluster) {
    return (ufat_get_entry(cluster) == 0u) ? 1u : 0u;
}

UFAT_EXPORT uint32_t ufat_is_cluster_eoc(uint32_t cluster) {
    return (ufat_get_entry(cluster) >= g_low_eoc) ? 1u : 0u;
}

UFAT_EXPORT uint32_t ufat_is_cluster_bad(uint32_t cluster) {
    return (ufat_get_entry(cluster) == g_bad_cluster) ? 1u : 0u;
}

UFAT_EXPORT uint32_t ufat_is_cluster_reserved(uint32_t cluster) {
    uint32_t v = ufat_get_entry(cluster);
    return (v >= g_low_reserved && v <= g_high_reserved) ? 1u : 0u;
}

/* FAT::QueryFreeClusters / Bad / Reserved / Allocated (src/fat.cxx) */
UFAT_EXPORT uint32_t ufat_query_free_clusters(void) {
    uint32_t i, count = 0u;
    for (i = FIRST_DISK_CLUSTER; i < g_num_entries; i++) {
        if (ufat_is_cluster_free(i)) count++;
    }
    return count;
}

UFAT_EXPORT uint32_t ufat_query_bad_clusters(void) {
    uint32_t i, count = 0u;
    for (i = FIRST_DISK_CLUSTER; i < g_num_entries; i++) {
        if (ufat_is_cluster_bad(i)) count++;
    }
    return count;
}

UFAT_EXPORT uint32_t ufat_query_reserved_clusters(void) {
    uint32_t i, count = 0u;
    for (i = FIRST_DISK_CLUSTER; i < g_num_entries; i++) {
        if (ufat_is_cluster_reserved(i)) count++;
    }
    return count;
}

UFAT_EXPORT uint32_t ufat_query_allocated_clusters(void) {
    uint32_t i, count = 0u;
    if (g_allocated_cache != 0xFFFFFFFFu) {
        return g_allocated_cache;
    }
    for (i = FIRST_DISK_CLUSTER; i < g_num_entries; i++) {
        if (!ufat_is_cluster_reserved(i) && !ufat_is_cluster_bad(i) && !ufat_is_cluster_free(i)) {
            count++;
        }
    }
    g_allocated_cache = count;
    return count;
}

/* FAT::QueryNthCluster (src/fat.cxx) */
UFAT_EXPORT uint32_t ufat_query_nth_cluster(uint32_t start_cluster, uint32_t index) {
    uint32_t cur = start_cluster;
    uint32_t i;
    for (i = 0u; i < index; i++) {
        if (!ufat_is_in_range(cur)) {
            return 0u;
        }
        cur = ufat_get_entry(cur);
    }
    return cur;
}

/* FAT::QueryLengthOfChain (src/fat.cxx) with cycle bound */
UFAT_EXPORT uint32_t ufat_query_chain_length(uint32_t start_cluster) {
    uint32_t cur = start_cluster;
    uint32_t len = 1u;
    if (start_cluster == 0u || !ufat_is_in_range(start_cluster)) {
        return 0u;
    }
    while (ufat_is_in_range(cur) && !ufat_is_cluster_eoc(cur) && len <= g_num_entries) {
        cur = ufat_get_entry(cur);
        len++;
    }
    return len;
}

/* Allocate a chain of length free clusters in g_fat_buf */
UFAT_EXPORT uint32_t ufat_alloc_chain(uint32_t length) {
    uint32_t first = 0u;
    uint32_t prev = 0u;
    uint32_t needed = length;
    uint32_t i;

    if (length == 0u) {
        return 0u;
    }
    for (i = FIRST_DISK_CLUSTER; i < g_num_entries && needed > 0u; i++) {
        if (ufat_is_cluster_free(i)) {
            if (first == 0u) {
                first = i;
            } else {
                ufat_set_entry(prev, i);
            }
            prev = i;
            needed--;
        }
    }
    if (needed > 0u) {
        /* Roll back partial allocation */
        if (first != 0u) {
            uint32_t cur = first;
            while (cur != 0u && ufat_is_in_range(cur)) {
                uint32_t next = ufat_get_entry(cur);
                ufat_set_entry(cur, 0u);
                if (cur == prev) break;
                cur = next;
            }
        }
        return 0u;
    }
    ufat_set_entry(prev, g_eoc);
    return first;
}

/* Free a chain starting at start_cluster */
UFAT_EXPORT uint32_t ufat_free_chain(uint32_t start_cluster) {
    uint32_t cur = start_cluster;
    uint32_t freed = 0u;
    while (ufat_is_in_range(cur) && freed < g_num_entries) {
        uint32_t next = ufat_get_entry(cur);
        uint32_t is_end = (next >= g_low_eoc) ? 1u : 0u;
        ufat_set_entry(cur, 0u);
        freed++;
        if (is_end || next == 0u) {
            break;
        }
        cur = next;
    }
    return freed;
}

/* RotateCharRight used in FAT_DIRENT::QueryChecksum (src/fatdent.cxx) */
static uint8_t rotate_char_right(uint8_t ch, uint32_t shift) {
    uint32_t i;
    for (i = 0u; i < shift; i++) {
        if (ch & 1u) {
            ch = (uint8_t)((ch >> 1) | 0x80u);
        } else {
            ch = (uint8_t)(ch >> 1);
        }
    }
    return ch;
}

/* Compute 8.3 short-name checksum for 11 bytes in g_name_buf[offset..offset+10] */
UFAT_EXPORT uint32_t ufat_short_name_checksum(uint32_t name_offset) {
    uint32_t i;
    uint8_t sum = 0u;
    if (name_offset + 11u > NAME_BUF_SIZE) {
        return 0u;
    }
    for (i = 0u; i < 11u; i++) {
        sum = (uint8_t)(rotate_char_right(sum, 1u) + g_name_buf[name_offset + i]);
    }
    return (uint32_t)sum;
}

/* FAT_DIRENT::QueryChecksum (src/fatdent.cxx) on 32-byte entry in g_dirent_buf */
UFAT_EXPORT uint32_t ufat_dirent_query_checksum(uint32_t dirent_offset) {
    uint32_t i;
    uint8_t sum = 0u;
    if (dirent_offset + DIRENT_SIZE > DIRENT_BUF_SIZE) {
        return 0u;
    }
    if ((g_dirent_buf[dirent_offset + 11u] & DIRENT_ATTR_LONG_NAME) == DIRENT_ATTR_LONG_NAME) {
        return (uint32_t)g_dirent_buf[dirent_offset + 13u];
    }
    for (i = 0u; i < 11u; i++) {
        sum = (uint8_t)(rotate_char_right(sum, 1u) + g_dirent_buf[dirent_offset + i]);
    }
    return (uint32_t)sum;
}

/* FAT_DIRENT::IsWellTerminatedLongNameEntry (src/fatdent.cxx) */
UFAT_EXPORT uint32_t ufat_is_well_terminated_lfn(uint32_t dirent_offset) {
    uint16_t chars[13];
    uint32_t i;
    const uint8_t *d;
    if (dirent_offset + DIRENT_SIZE > DIRENT_BUF_SIZE) {
        return 0u;
    }
    d = &g_dirent_buf[dirent_offset];
    if (d[0] == DIRENT_ERASED) {
        return 0u;
    }
    if (d[11] != DIRENT_ATTR_LONG_NAME || d[12] != LONG_DIRENT_TYPE_NAME) {
        return 0u;
    }
    if ((d[0] & DIRENT_LAST_LONG_FLAG) == 0u) {
        return 1u;
    }
    for (i = 0u; i < 5u; i++) {
        chars[i] = read_u16_le(&d[1u + i * 2u]);
    }
    for (i = 0u; i < 6u; i++) {
        chars[5u + i] = read_u16_le(&d[14u + i * 2u]);
    }
    chars[11] = read_u16_le(&d[28u]);
    chars[12] = read_u16_le(&d[30u]);

    for (i = 0u; i < 13u; i++) {
        if (chars[i] == 0u) {
            break;
        }
    }
    if (i < 13u) {
        i++;
    }
    for (; i < 13u; i++) {
        if (chars[i] != 0xFFFFu) {
            return 0u;
        }
    }
    return 1u;
}

/* FAT_DIRENT::TimeStampsAreValid (src/fatdent.cxx) */
UFAT_EXPORT uint32_t ufat_validate_timestamp(uint32_t dos_time, uint32_t dos_date) {
    uint32_t tmp;
    uint32_t t = dos_time & 0xFFFFu;
    uint32_t d = dos_date & 0xFFFFu;

    if (t != 0u) {
        tmp = t & 0x001Fu;         /* 2-second increments */
        if (tmp > 29u) return 0u;
        tmp = (t & 0x07E0u) >> 5;  /* Minutes */
        if (tmp > 59u) return 0u;
        tmp = (t & 0xF800u) >> 11; /* Hours */
        if (tmp > 23u) return 0u;
    }
    if (d != 0u) {
        tmp = d & 0x001Fu;         /* Day of month */
        if (tmp < 1u || tmp > 31u) return 0u;
        tmp = (d & 0x01E0u) >> 5;  /* Month */
        if (tmp < 1u || tmp > 12u) return 0u;
    }
    return 1u;
}

/* FAT_SA::IsValidString (src/fatsa.cxx) on ASCII bytes in g_name_buf */
UFAT_EXPORT uint32_t ufat_is_valid_short_string(uint32_t offset, uint32_t len) {
    uint32_t i;
    if (offset + len > NAME_BUF_SIZE) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = g_name_buf[offset + i];
        if (c < 32u) return 0u;
        switch (c) {
            case '*': case '?': case '/': case '\\': case '|':
            case ',': case ';': case ':': case '+': case '=':
            case '<': case '>': case '[': case ']': case '"':
            case '.':
                return 0u;
            default:
                break;
        }
    }
    return 1u;
}

/* FAT_DIRENT::IsValidLongName (src/fatdent.cxx) on ASCII bytes in g_name_buf */
UFAT_EXPORT uint32_t ufat_is_valid_long_name(uint32_t offset, uint32_t len) {
    uint32_t i;
    if (len == 0u || offset + len > NAME_BUF_SIZE) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = g_name_buf[offset + i];
        switch (c) {
            case '*': case '?': case '/': case '\\': case '|':
            case ':': case '<': case '>': case '"':
                return 0u;
            default:
                break;
        }
    }
    return 1u;
}

/* Validate BPB stored at g_bpb_buf[bpb_offset..bpb_offset+511].
 * Returns 12, 16, or 32 for valid FAT12/FAT16/FAT32 BPB, or 0 if invalid. */
static uint32_t parse_bpb_stats(uint32_t bpb_offset, uint32_t out_stats[11]) {
    const uint8_t *b;
    uint32_t bytes_per_sec, sec_per_clus, rsvd_sec, num_fats;
    uint32_t root_ent_cnt, tot_sec16, tot_sec32, tot_sec;
    uint32_t fat_sz16, fat_sz32, fat_sz;
    uint32_t root_dir_secs, first_data_sec, data_sec, clus_cnt, fat_bits;

    if (bpb_offset + BPB_BUF_SIZE > BPB_BUF_SIZE) {
        return 0u;
    }
    b = &g_bpb_buf[bpb_offset];

    if (b[510] != SIG_SUPERSEC1 || b[511] != SIG_SUPERSEC2) {
        return 0u;
    }

    bytes_per_sec = (uint32_t)read_u16_le(&b[11]);
    sec_per_clus = (uint32_t)b[13];
    rsvd_sec = (uint32_t)read_u16_le(&b[14]);
    num_fats = (uint32_t)b[16];
    root_ent_cnt = (uint32_t)read_u16_le(&b[17]);
    tot_sec16 = (uint32_t)read_u16_le(&b[19]);
    fat_sz16 = (uint32_t)read_u16_le(&b[22]);
    tot_sec32 = read_u32_le(&b[32]);

    if (bytes_per_sec < 512u || bytes_per_sec > 4096u || !is_power_of_two(bytes_per_sec)) {
        return 0u;
    }
    if (sec_per_clus == 0u || sec_per_clus > 128u || !is_power_of_two(sec_per_clus)) {
        return 0u;
    }
    if (rsvd_sec == 0u || num_fats == 0u || num_fats > NUMBER_OF_FATS) {
        return 0u;
    }

    tot_sec = (tot_sec16 != 0u) ? tot_sec16 : tot_sec32;
    if (tot_sec == 0u) {
        return 0u;
    }

    if (fat_sz16 != 0u) {
        fat_sz = fat_sz16;
    } else {
        fat_sz32 = read_u32_le(&b[36]);
        fat_sz = fat_sz32;
    }
    if (fat_sz == 0u) {
        return 0u;
    }

    root_dir_secs = ROUND_UP_DIV(root_ent_cnt * DIRENT_SIZE, bytes_per_sec);
    first_data_sec = rsvd_sec + (num_fats * fat_sz) + root_dir_secs;
    if (first_data_sec >= tot_sec) {
        return 0u;
    }

    data_sec = tot_sec - first_data_sec;
    clus_cnt = data_sec / sec_per_clus;
    if (clus_cnt < MIN_CLUS_BIG) {
        fat_bits = FAT_BITS_12;
    } else if (clus_cnt < MAX_CLUS_BIG) {
        fat_bits = FAT_BITS_16;
    } else {
        fat_bits = FAT_BITS_32;
    }

    if (fat_bits == FAT_BITS_32 && root_ent_cnt != 0u) {
        return 0u;
    }

    if (out_stats != 0) {
        out_stats[0] = bytes_per_sec;
        out_stats[1] = sec_per_clus;
        out_stats[2] = rsvd_sec;
        out_stats[3] = num_fats;
        out_stats[4] = root_dir_secs;
        out_stats[5] = fat_sz;
        out_stats[6] = tot_sec;
        out_stats[7] = data_sec;
        out_stats[8] = clus_cnt;
        out_stats[9] = first_data_sec;
        out_stats[10] = fat_bits;
    }
    return fat_bits;
}

UFAT_EXPORT uint32_t ufat_validate_bpb(uint32_t bpb_offset) {
    return parse_bpb_stats(bpb_offset, 0);
}

UFAT_EXPORT uint32_t ufat_bpb_stats(uint32_t bpb_offset, uint32_t stat_id) {
    uint32_t stats[11];
    if (stat_id >= 11u) {
        return 0u;
    }
    if (parse_bpb_stats(bpb_offset, stats) == 0u) {
        return 0u;
    }
    return stats[stat_id];
}
