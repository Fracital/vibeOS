/*
 * Microsoft FAT12/FAT16/FAT32 BPB boot sector parser, cluster-chain reader,
 * 8.3 short directory entry parser, DOS date/time unpacker, and VFAT LFN
 * (UCS-2LE/UTF-16LE + checksum) parser for standalone wasm32-freestanding.
 *
 * Specification and repository origins:
 *   - Microsoft FAT32 File System Specification (fatgen103):
 *       * BPB / EBPB offsets, 0x55AA boot signature, cluster-count type
 *         thresholds (<4085 FAT12, <65525 FAT16, else FAT32).
 *       * FAT12 12-bit packed entries, FAT16 16-bit entries, FAT32 28-bit
 *         masked entries (high 4 bits reserved).
 *       * 8.3 short entry format, DOS packed date/time bitfields, VFAT LFN
 *         32-byte slot layout (5 + 6 + 2 UCS-2LE units) and ror1 checksum.
 *   - rust/crates/vibe-kernel/src/nt/fs_drivers/fat_cdfs.rs
 *   - rust/crates/vibe-dos330-wasm/src/bpb.rs
 *   - rust/crates/vibe-dev/src/virtual_fat.rs
 *
 * Zero imports, static buffers, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error and status codes ---- */

#define FAT_OK                  0
#define FAT_STATUS_END_DIR      1
#define FAT_STATUS_DELETED      2
#define FAT_STATUS_LFN          3
#define FAT_STATUS_VOLUME_ID    4
#define FAT_STATUS_SHORT_ONLY   10

#define FAT_ERR_PARAM           (-1)
#define FAT_ERR_SIGNATURE       (-2)
#define FAT_ERR_FORMAT          (-3)
#define FAT_ERR_OVERFLOW        (-4)
#define FAT_ERR_CHECKSUM        (-5)
#define FAT_ERR_SEQUENCE        (-6)
#define FAT_ERR_BAD_CLUSTER     (-7)
#define FAT_ERR_LOOP            (-8)
#define FAT_ERR_BOUNDS          (-9)
#define FAT_ERR_UNINIT          (-10)

/* ---- FAT types and thresholds (Microsoft fatgen103) ---- */

#define FAT_TYPE_UNKNOWN        0u
#define FAT_TYPE_12             12u
#define FAT_TYPE_16             16u
#define FAT_TYPE_32             32u

#define FAT12_MAX_CLUSTERS      4084u
#define FAT16_MAX_CLUSTERS      65524u

#define FAT12_BAD_CLUSTER       0x0FF7u
#define FAT12_EOC_MIN           0x0FF8u
#define FAT12_EOC_MARKER        0x0FFFu

#define FAT16_BAD_CLUSTER       0xFFF7u
#define FAT16_EOC_MIN           0xFFF8u
#define FAT16_EOC_MARKER        0xFFFFu

#define FAT32_MASK              0x0FFFFFFFu
#define FAT32_BAD_CLUSTER       0x0FFFFFF7u
#define FAT32_EOC_MIN           0x0FFFFFF8u
#define FAT32_EOC_MARKER        0x0FFFFFFFu

/* ---- Directory entry attribute flags ---- */

#define FAT_ATTR_READ_ONLY      0x01u
#define FAT_ATTR_HIDDEN         0x02u
#define FAT_ATTR_SYSTEM         0x04u
#define FAT_ATTR_VOLUME_ID      0x08u
#define FAT_ATTR_DIRECTORY      0x10u
#define FAT_ATTR_ARCHIVE        0x20u
#define FAT_ATTR_LONG_NAME      0x0Fu
#define FAT_ATTR_LONG_NAME_MASK 0x3Fu

#define LFN_LAST_LONG_ENTRY     0x40u
#define LFN_SEQ_MASK            0x1Fu
#define LFN_CHARS_PER_ENTRY     13u
#define LFN_MAX_ENTRIES         20u
#define LFN_MAX_CHARS           (LFN_MAX_ENTRIES * LFN_CHARS_PER_ENTRY)

/* ---- NT lowercase flags for 8.3 short names ---- */

#define FAT_NT_LOWER_BASE       0x08u
#define FAT_NT_LOWER_EXT        0x10u

/* ---- Static buffer sizes ---- */

#define FAT_SCRATCH_SIZE        65536u
#define FAT_NAME_BUF_SIZE       512u
#define FAT_CHAIN_MAX           4096u

/* ---- Structures exposed in linear memory ---- */

typedef struct {
    uint32_t valid;
    uint32_t fat_type;
    uint32_t bytes_per_sec;
    uint32_t sec_per_clus;
    uint32_t rsvd_sec_cnt;
    uint32_t num_fats;
    uint32_t root_ent_cnt;
    uint32_t tot_sec_16;
    uint32_t media;
    uint32_t fat_sz_16;
    uint32_t sec_per_trk;
    uint32_t num_heads;
    uint32_t hidd_sec;
    uint32_t tot_sec_32;
    uint32_t fat_sz;
    uint32_t tot_sec;
    uint32_t root_dir_sectors;
    uint32_t first_fat_sector;
    uint32_t first_root_dir_sector;
    uint32_t first_data_sector;
    uint32_t data_sec;
    uint32_t count_of_clusters;
    uint32_t ext_flags;
    uint32_t fs_ver;
    uint32_t root_clus;
    uint32_t fs_info;
    uint32_t bk_boot_sec;
    uint32_t drv_num;
    uint32_t boot_sig;
    uint32_t vol_id;
    BYTE     oem_name[8];
    BYTE     vol_lab[11];
    BYTE     fil_sys_type[8];
    BYTE     _pad[1];
} FatBpb;

typedef struct {
    BYTE     raw_name[11];
    BYTE     attr;
    BYTE     nt_res;
    BYTE     crt_time_tenth;
    BYTE     lfn_checksum;
    uint16_t crt_time;
    uint16_t crt_date;
    uint16_t lst_acc_date;
    uint16_t fst_clus_hi;
    uint16_t wrt_time;
    uint16_t wrt_date;
    uint16_t fst_clus_lo;
    uint32_t first_cluster;
    uint32_t file_size;
    uint32_t flags;
} FatDirEntry;

/* ---- Static workspace (keeps wasm32 stack usage minimal) ---- */

static BYTE        g_scratch[FAT_SCRATCH_SIZE];
static BYTE        g_name_buf[FAT_NAME_BUF_SIZE];
static uint32_t    g_chain_buf[FAT_CHAIN_MAX];
static uint16_t    g_lfn_u16[LFN_MAX_CHARS];
static FatBpb      g_bpb;
static FatDirEntry g_dirent;

static uint32_t    g_lfn_active = 0u;
static uint32_t    g_lfn_total = 0u;
static uint32_t    g_lfn_mask = 0u;
static BYTE        g_lfn_checksum = 0u;

/* ---- Freestanding helpers (prevent clang memcpy/memset imports) ---- */

static void fat_zero_bytes(BYTE *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
        __asm__ volatile("" : : : "memory");
    }
}

static void fat_copy_bytes(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
        __asm__ volatile("" : : : "memory");
    }
}

static uint16_t rd_u16_le(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8u));
}

static uint32_t rd_u32_le(const BYTE *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8u)
        | ((uint32_t)p[2] << 16u)
        | ((uint32_t)p[3] << 24u);
}

static int is_power_of_two_u32(uint32_t v) {
    return v != 0u && ((v & (v - 1u)) == 0u);
}

static BYTE ascii_to_lower(BYTE b) {
    if (b >= (BYTE)'A' && b <= (BYTE)'Z') {
        return (BYTE)(b + 32u);
    }
    return b;
}

/* ---- Buffer and struct pointer exports ---- */

WASM_EXPORT BYTE *fat_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t fat_get_scratch_size(void) {
    return FAT_SCRATCH_SIZE;
}

WASM_EXPORT const FatBpb *fat_get_bpb_ptr(void) {
    return &g_bpb;
}

WASM_EXPORT const FatDirEntry *fat_get_dirent_ptr(void) {
    return &g_dirent;
}

WASM_EXPORT BYTE *fat_get_name_buf_ptr(void) {
    return g_name_buf;
}

WASM_EXPORT uint32_t *fat_get_chain_buf_ptr(void) {
    return g_chain_buf;
}

WASM_EXPORT uint16_t *fat_get_lfn_buf_ptr(void) {
    return g_lfn_u16;
}

/* ---- FAT type classification (Microsoft fatgen103) ---- */

WASM_EXPORT uint32_t fat_classify_type(uint32_t count_of_clusters) {
    if (count_of_clusters < 4085u) {
        return FAT_TYPE_12;
    }
    if (count_of_clusters < 65525u) {
        return FAT_TYPE_16;
    }
    return FAT_TYPE_32;
}

/* ---- BPB and EBPB parser ---- */

WASM_EXPORT int32_t fat_parse_bpb(const BYTE *sector, uint32_t sector_len) {
    uint32_t bps;
    uint32_t spc;
    uint32_t rsvd;
    uint32_t nfats;
    uint32_t root_ent;
    uint32_t tot16;
    uint32_t tot32;
    uint32_t fat16;
    uint32_t fat_sz;
    uint32_t tot_sec;
    uint32_t root_dir_sectors;
    uint32_t first_data;
    uint32_t data_sec;
    uint32_t clusters;
    uint32_t fat_type;
    uint64_t fats_total;

    if (sector == NULL || sector_len < 512u) {
        return FAT_ERR_PARAM;
    }

    if (sector[510] != 0x55u || sector[511] != 0xAAu) {
        return FAT_ERR_SIGNATURE;
    }

    bps = (uint32_t)rd_u16_le(sector + 11);
    if (bps != 512u && bps != 1024u && bps != 2048u && bps != 4096u) {
        return FAT_ERR_FORMAT;
    }

    spc = (uint32_t)sector[13];
    if (!is_power_of_two_u32(spc) || spc > 128u) {
        return FAT_ERR_FORMAT;
    }

    rsvd = (uint32_t)rd_u16_le(sector + 14);
    if (rsvd == 0u) {
        return FAT_ERR_FORMAT;
    }

    nfats = (uint32_t)sector[16];
    if (nfats == 0u) {
        return FAT_ERR_FORMAT;
    }

    root_ent = (uint32_t)rd_u16_le(sector + 17);
    tot16 = (uint32_t)rd_u16_le(sector + 19);
    fat16 = (uint32_t)rd_u16_le(sector + 22);
    tot32 = rd_u32_le(sector + 32);

    fat_sz = (fat16 != 0u) ? fat16 : rd_u32_le(sector + 36);
    if (fat_sz == 0u) {
        return FAT_ERR_FORMAT;
    }

    tot_sec = (tot16 != 0u) ? tot16 : tot32;
    if (tot_sec == 0u) {
        return FAT_ERR_FORMAT;
    }

    fats_total = (uint64_t)nfats * (uint64_t)fat_sz;
    if (fats_total > (uint64_t)0xFFFFFFFFu) {
        return FAT_ERR_OVERFLOW;
    }

    root_dir_sectors = ((root_ent * 32u) + (bps - 1u)) / bps;
    if ((uint64_t)rsvd + fats_total + (uint64_t)root_dir_sectors >= (uint64_t)tot_sec) {
        return FAT_ERR_FORMAT;
    }

    first_data = rsvd + (uint32_t)fats_total + root_dir_sectors;
    data_sec = tot_sec - first_data;
    clusters = data_sec / spc;
    fat_type = fat_classify_type(clusters);

    if (fat_type == FAT_TYPE_32) {
        if (root_ent != 0u || fat16 != 0u) {
            return FAT_ERR_FORMAT;
        }
        if (rd_u32_le(sector + 44) < 2u) {
            return FAT_ERR_FORMAT;
        }
    }

    fat_zero_bytes((BYTE *)&g_bpb, (uint32_t)sizeof(g_bpb));
    g_bpb.valid = 1u;
    g_bpb.fat_type = fat_type;
    g_bpb.bytes_per_sec = bps;
    g_bpb.sec_per_clus = spc;
    g_bpb.rsvd_sec_cnt = rsvd;
    g_bpb.num_fats = nfats;
    g_bpb.root_ent_cnt = root_ent;
    g_bpb.tot_sec_16 = tot16;
    g_bpb.media = (uint32_t)sector[21];
    g_bpb.fat_sz_16 = fat16;
    g_bpb.sec_per_trk = (uint32_t)rd_u16_le(sector + 24);
    g_bpb.num_heads = (uint32_t)rd_u16_le(sector + 26);
    g_bpb.hidd_sec = rd_u32_le(sector + 28);
    g_bpb.tot_sec_32 = tot32;
    g_bpb.fat_sz = fat_sz;
    g_bpb.tot_sec = tot_sec;
    g_bpb.root_dir_sectors = root_dir_sectors;
    g_bpb.first_fat_sector = rsvd;
    g_bpb.first_root_dir_sector = rsvd + (uint32_t)fats_total;
    g_bpb.first_data_sector = first_data;
    g_bpb.data_sec = data_sec;
    g_bpb.count_of_clusters = clusters;

    fat_copy_bytes(g_bpb.oem_name, sector + 3, 8u);

    if (fat_type == FAT_TYPE_32) {
        g_bpb.ext_flags = (uint32_t)rd_u16_le(sector + 40);
        g_bpb.fs_ver = (uint32_t)rd_u16_le(sector + 42);
        g_bpb.root_clus = rd_u32_le(sector + 44);
        g_bpb.fs_info = (uint32_t)rd_u16_le(sector + 48);
        g_bpb.bk_boot_sec = (uint32_t)rd_u16_le(sector + 50);
        g_bpb.drv_num = (uint32_t)sector[64];
        g_bpb.boot_sig = (uint32_t)sector[66];
        g_bpb.vol_id = rd_u32_le(sector + 67);
        fat_copy_bytes(g_bpb.vol_lab, sector + 71, 11u);
        fat_copy_bytes(g_bpb.fil_sys_type, sector + 82, 8u);
    } else {
        g_bpb.drv_num = (uint32_t)sector[36];
        g_bpb.boot_sig = (uint32_t)sector[38];
        g_bpb.vol_id = rd_u32_le(sector + 39);
        fat_copy_bytes(g_bpb.vol_lab, sector + 43, 11u);
        fat_copy_bytes(g_bpb.fil_sys_type, sector + 54, 8u);
    }

    return (int32_t)fat_type;
}

/* ---- BPB field getters ---- */

WASM_EXPORT uint32_t fat_bpb_type(void) { return g_bpb.fat_type; }
WASM_EXPORT uint32_t fat_bpb_bytes_per_sec(void) { return g_bpb.bytes_per_sec; }
WASM_EXPORT uint32_t fat_bpb_sec_per_clus(void) { return g_bpb.sec_per_clus; }
WASM_EXPORT uint32_t fat_bpb_rsvd_sec_cnt(void) { return g_bpb.rsvd_sec_cnt; }
WASM_EXPORT uint32_t fat_bpb_num_fats(void) { return g_bpb.num_fats; }
WASM_EXPORT uint32_t fat_bpb_root_ent_cnt(void) { return g_bpb.root_ent_cnt; }
WASM_EXPORT uint32_t fat_bpb_fat_sz(void) { return g_bpb.fat_sz; }
WASM_EXPORT uint32_t fat_bpb_tot_sec(void) { return g_bpb.tot_sec; }
WASM_EXPORT uint32_t fat_bpb_root_dir_sectors(void) { return g_bpb.root_dir_sectors; }
WASM_EXPORT uint32_t fat_bpb_first_fat_sector(void) { return g_bpb.first_fat_sector; }
WASM_EXPORT uint32_t fat_bpb_first_root_dir_sector(void) { return g_bpb.first_root_dir_sector; }
WASM_EXPORT uint32_t fat_bpb_first_data_sector(void) { return g_bpb.first_data_sector; }
WASM_EXPORT uint32_t fat_bpb_count_of_clusters(void) { return g_bpb.count_of_clusters; }
WASM_EXPORT uint32_t fat_bpb_root_clus(void) { return g_bpb.root_clus; }
WASM_EXPORT uint32_t fat_bpb_hidd_sec(void) { return g_bpb.hidd_sec; }
WASM_EXPORT uint32_t fat_bpb_vol_id(void) { return g_bpb.vol_id; }

WASM_EXPORT uint32_t fat_bpb_bytes_per_cluster(void) {
    return g_bpb.bytes_per_sec * g_bpb.sec_per_clus;
}

/* ---- Cluster-to-LBA and FAT offset math ---- */

WASM_EXPORT uint32_t fat_cluster_to_lba_ex(
    uint32_t cluster,
    uint32_t first_data_sector,
    uint32_t sec_per_clus
) {
    uint64_t lba;
    if (cluster < 2u || sec_per_clus == 0u) {
        return 0xFFFFFFFFu;
    }
    lba = (uint64_t)first_data_sector + (uint64_t)(cluster - 2u) * (uint64_t)sec_per_clus;
    if (lba >= 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    return (uint32_t)lba;
}

WASM_EXPORT uint32_t fat_cluster_to_lba(uint32_t cluster) {
    if (!g_bpb.valid || cluster < 2u) {
        return 0xFFFFFFFFu;
    }
    if (cluster >= g_bpb.count_of_clusters + 2u) {
        return 0xFFFFFFFFu;
    }
    return fat_cluster_to_lba_ex(cluster, g_bpb.first_data_sector, g_bpb.sec_per_clus);
}

WASM_EXPORT uint64_t fat_cluster_to_byte_offset(uint32_t cluster) {
    uint32_t lba = fat_cluster_to_lba(cluster);
    if (lba == 0xFFFFFFFFu) {
        return 0xFFFFFFFFFFFFFFFFull;
    }
    return (uint64_t)lba * (uint64_t)g_bpb.bytes_per_sec;
}

WASM_EXPORT uint32_t fat_lba_to_cluster(uint32_t lba) {
    if (!g_bpb.valid || lba < g_bpb.first_data_sector || g_bpb.sec_per_clus == 0u) {
        return 0u;
    }
    return 2u + ((lba - g_bpb.first_data_sector) / g_bpb.sec_per_clus);
}

static uint32_t fat_byte_offset(uint32_t cluster, uint32_t fat_type) {
    if (fat_type == FAT_TYPE_12) {
        return cluster + (cluster >> 1u);
    }
    if (fat_type == FAT_TYPE_16) {
        return cluster << 1u;
    }
    if (fat_type == FAT_TYPE_32) {
        return cluster << 2u;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t fat_entry_sector(uint32_t cluster) {
    uint32_t off;
    if (!g_bpb.valid || g_bpb.bytes_per_sec == 0u) {
        return 0xFFFFFFFFu;
    }
    off = fat_byte_offset(cluster, g_bpb.fat_type);
    if (off == 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    return g_bpb.rsvd_sec_cnt + (off / g_bpb.bytes_per_sec);
}

WASM_EXPORT uint32_t fat_entry_offset_in_sector(uint32_t cluster) {
    uint32_t off;
    if (!g_bpb.valid || g_bpb.bytes_per_sec == 0u) {
        return 0xFFFFFFFFu;
    }
    off = fat_byte_offset(cluster, g_bpb.fat_type);
    if (off == 0xFFFFFFFFu) {
        return 0xFFFFFFFFu;
    }
    return off % g_bpb.bytes_per_sec;
}

/* ---- FAT12/16/28-bit entry reader and classifiers ---- */

WASM_EXPORT uint32_t fat_read_entry(
    const BYTE *fat_buf,
    uint32_t fat_len,
    uint32_t cluster,
    uint32_t fat_type
) {
    uint32_t off;
    if (fat_buf == NULL) {
        return 0xFFFFFFFFu;
    }
    if (fat_type == FAT_TYPE_12) {
        uint16_t raw;
        off = cluster + (cluster >> 1u);
        if (off >= fat_len || (off + 1u) >= fat_len) {
            return 0xFFFFFFFFu;
        }
        raw = rd_u16_le(fat_buf + off);
        return (cluster & 1u) ? (uint32_t)(raw >> 4u) : (uint32_t)(raw & 0x0FFFu);
    }
    if (fat_type == FAT_TYPE_16) {
        if (cluster > (0xFFFFFFFFu >> 1u)) {
            return 0xFFFFFFFFu;
        }
        off = cluster << 1u;
        if (off >= fat_len || (off + 1u) >= fat_len) {
            return 0xFFFFFFFFu;
        }
        return (uint32_t)rd_u16_le(fat_buf + off);
    }
    if (fat_type == FAT_TYPE_32) {
        if (cluster > (0xFFFFFFFFu >> 2u)) {
            return 0xFFFFFFFFu;
        }
        off = cluster << 2u;
        if (off >= fat_len || (off + 3u) >= fat_len) {
            return 0xFFFFFFFFu;
        }
        return rd_u32_le(fat_buf + off) & FAT32_MASK;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t fat_is_free(uint32_t entry, uint32_t fat_type) {
    if (fat_type == FAT_TYPE_32) {
        return (entry & FAT32_MASK) == 0u;
    }
    if (fat_type == FAT_TYPE_16 || fat_type == FAT_TYPE_12) {
        return entry == 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t fat_is_bad(uint32_t entry, uint32_t fat_type) {
    if (fat_type == FAT_TYPE_12) {
        return entry == FAT12_BAD_CLUSTER;
    }
    if (fat_type == FAT_TYPE_16) {
        return entry == FAT16_BAD_CLUSTER;
    }
    if (fat_type == FAT_TYPE_32) {
        return (entry & FAT32_MASK) == FAT32_BAD_CLUSTER;
    }
    return 0u;
}

WASM_EXPORT uint32_t fat_is_eof(uint32_t entry, uint32_t fat_type) {
    if (fat_type == FAT_TYPE_12) {
        return entry >= FAT12_EOC_MIN && entry <= FAT12_EOC_MARKER;
    }
    if (fat_type == FAT_TYPE_16) {
        return entry >= FAT16_EOC_MIN && entry <= FAT16_EOC_MARKER;
    }
    if (fat_type == FAT_TYPE_32) {
        uint32_t v = entry & FAT32_MASK;
        return v >= FAT32_EOC_MIN;
    }
    return 0u;
}

WASM_EXPORT uint32_t fat_is_reserved(uint32_t entry, uint32_t fat_type) {
    if (fat_type == FAT_TYPE_12) {
        return entry == 1u || (entry >= 0x0FF0u && entry <= 0x0FF6u);
    }
    if (fat_type == FAT_TYPE_16) {
        return entry == 1u || (entry >= 0xFFF0u && entry <= 0xFFF6u);
    }
    if (fat_type == FAT_TYPE_32) {
        uint32_t v = entry & FAT32_MASK;
        return v == 1u || (v >= 0x0FFFFFF0u && v <= 0x0FFFFFF6u);
    }
    return 0u;
}

WASM_EXPORT uint32_t fat_is_valid_cluster(uint32_t entry, uint32_t fat_type) {
    uint32_t v = (fat_type == FAT_TYPE_32) ? (entry & FAT32_MASK) : entry;
    if (v < 2u) {
        return 0u;
    }
    if (fat_type == FAT_TYPE_12) {
        return v < 0x0FF0u;
    }
    if (fat_type == FAT_TYPE_16) {
        return v < 0xFFF0u;
    }
    if (fat_type == FAT_TYPE_32) {
        return v < 0x0FFFFFF0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t fat_eoc_marker(uint32_t fat_type) {
    if (fat_type == FAT_TYPE_12) {
        return FAT12_EOC_MARKER;
    }
    if (fat_type == FAT_TYPE_16) {
        return FAT16_EOC_MARKER;
    }
    if (fat_type == FAT_TYPE_32) {
        return FAT32_EOC_MARKER;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT int32_t fat_walk_chain(
    const BYTE *fat_buf,
    uint32_t fat_len,
    uint32_t start_cluster,
    uint32_t fat_type,
    uint32_t *out_clusters,
    uint32_t max_clusters
) {
    uint32_t cur;
    uint32_t slow;
    uint32_t count = 0u;
    uint32_t step = 0u;

    if (fat_buf == NULL || out_clusters == NULL || max_clusters == 0u) {
        return FAT_ERR_PARAM;
    }
    if (fat_type != FAT_TYPE_12 && fat_type != FAT_TYPE_16 && fat_type != FAT_TYPE_32) {
        return FAT_ERR_PARAM;
    }
    if (!fat_is_valid_cluster(start_cluster, fat_type)) {
        return FAT_ERR_BOUNDS;
    }

    cur = start_cluster;
    slow = start_cluster;

    for (;;) {
        uint32_t next;
        if (count >= max_clusters) {
            return FAT_ERR_OVERFLOW;
        }
        out_clusters[count++] = cur;

        next = fat_read_entry(fat_buf, fat_len, cur, fat_type);
        if (next == 0xFFFFFFFFu) {
            return FAT_ERR_BOUNDS;
        }
        if (fat_is_eof(next, fat_type)) {
            return (int32_t)count;
        }
        if (fat_is_bad(next, fat_type)) {
            return FAT_ERR_BAD_CLUSTER;
        }
        if (!fat_is_valid_cluster(next, fat_type)) {
            return FAT_ERR_FORMAT;
        }

        cur = next;
        step++;
        if ((step & 1u) == 0u) {
            uint32_t snext = fat_read_entry(fat_buf, fat_len, slow, fat_type);
            if (snext == 0xFFFFFFFFu) {
                return FAT_ERR_BOUNDS;
            }
            slow = snext;
        }
        if (cur == slow) {
            return FAT_ERR_LOOP;
        }
    }
}

/* ---- VFAT LFN checksum ---- */

WASM_EXPORT BYTE fat_lfn_checksum(const BYTE *short_name11) {
    BYTE sum = 0u;
    uint32_t i;
    if (short_name11 == NULL) {
        return 0u;
    }
    for (i = 0u; i < 11u; i++) {
        sum = (BYTE)(((sum & 1u) ? 0x80u : 0u) + (BYTE)(sum >> 1u) + short_name11[i]);
    }
    return sum;
}

/* ---- 8.3 short directory entry parser & DOS date/time unpack ---- */

WASM_EXPORT int32_t fat_parse_short_entry(const BYTE *entry32) {
    BYTE first;
    BYTE attr;

    if (entry32 == NULL) {
        return FAT_ERR_PARAM;
    }

    fat_zero_bytes((BYTE *)&g_dirent, (uint32_t)sizeof(g_dirent));
    first = entry32[0];
    attr = entry32[11];

    if (first == 0x00u) {
        g_dirent.flags = 1u;
        return FAT_STATUS_END_DIR;
    }
    if (first == 0xE5u) {
        g_dirent.flags = 2u;
        return FAT_STATUS_DELETED;
    }
    if ((attr & FAT_ATTR_LONG_NAME_MASK) == FAT_ATTR_LONG_NAME) {
        g_dirent.attr = attr;
        g_dirent.lfn_checksum = entry32[13];
        g_dirent.flags = 3u;
        return FAT_STATUS_LFN;
    }

    fat_copy_bytes(g_dirent.raw_name, entry32, 11u);
    g_dirent.attr = attr;
    g_dirent.nt_res = entry32[12];
    g_dirent.crt_time_tenth = entry32[13];
    g_dirent.crt_time = rd_u16_le(entry32 + 14);
    g_dirent.crt_date = rd_u16_le(entry32 + 16);
    g_dirent.lst_acc_date = rd_u16_le(entry32 + 18);
    g_dirent.fst_clus_hi = rd_u16_le(entry32 + 20);
    g_dirent.wrt_time = rd_u16_le(entry32 + 22);
    g_dirent.wrt_date = rd_u16_le(entry32 + 24);
    g_dirent.fst_clus_lo = rd_u16_le(entry32 + 26);
    g_dirent.first_cluster = ((uint32_t)g_dirent.fst_clus_hi << 16u) | (uint32_t)g_dirent.fst_clus_lo;
    g_dirent.file_size = rd_u32_le(entry32 + 28);
    g_dirent.lfn_checksum = fat_lfn_checksum(g_dirent.raw_name);

    if ((attr & FAT_ATTR_VOLUME_ID) != 0u) {
        g_dirent.flags = 4u;
        return FAT_STATUS_VOLUME_ID;
    }
    return FAT_OK;
}

WASM_EXPORT uint32_t fat_dirent_attr(void) { return (uint32_t)g_dirent.attr; }
WASM_EXPORT uint32_t fat_dirent_nt_res(void) { return (uint32_t)g_dirent.nt_res; }
WASM_EXPORT uint32_t fat_dirent_first_cluster(void) { return g_dirent.first_cluster; }
WASM_EXPORT uint32_t fat_dirent_file_size(void) { return g_dirent.file_size; }
WASM_EXPORT uint32_t fat_dirent_crt_time_tenth(void) { return (uint32_t)g_dirent.crt_time_tenth; }
WASM_EXPORT uint32_t fat_dirent_crt_time(void) { return (uint32_t)g_dirent.crt_time; }
WASM_EXPORT uint32_t fat_dirent_crt_date(void) { return (uint32_t)g_dirent.crt_date; }
WASM_EXPORT uint32_t fat_dirent_lst_acc_date(void) { return (uint32_t)g_dirent.lst_acc_date; }
WASM_EXPORT uint32_t fat_dirent_wrt_time(void) { return (uint32_t)g_dirent.wrt_time; }
WASM_EXPORT uint32_t fat_dirent_wrt_date(void) { return (uint32_t)g_dirent.wrt_date; }
WASM_EXPORT BYTE fat_dirent_checksum(void) { return g_dirent.lfn_checksum; }

WASM_EXPORT int32_t fat_format_short_name(
    const BYTE *raw11,
    BYTE nt_res,
    BYTE *out_utf8,
    uint32_t out_cap
) {
    uint32_t base_len = 8u;
    uint32_t ext_len = 3u;
    uint32_t pos = 0u;
    uint32_t i;
    int lower_base = (nt_res & FAT_NT_LOWER_BASE) != 0u;
    int lower_ext = (nt_res & FAT_NT_LOWER_EXT) != 0u;

    if (raw11 == NULL || out_utf8 == NULL || out_cap == 0u) {
        return FAT_ERR_PARAM;
    }

    while (base_len > 0u && raw11[base_len - 1u] == (BYTE)' ') {
        base_len--;
    }
    while (ext_len > 0u && raw11[8u + ext_len - 1u] == (BYTE)' ') {
        ext_len--;
    }

    for (i = 0u; i < base_len; i++) {
        BYTE c = raw11[i];
        if (i == 0u && c == 0x05u) {
            c = 0xE5u;
        }
        if (lower_base) {
            c = ascii_to_lower(c);
        }
        if (pos + 1u >= out_cap) {
            out_utf8[pos] = 0u;
            return FAT_ERR_OVERFLOW;
        }
        out_utf8[pos++] = c;
    }

    if (ext_len > 0u) {
        if (pos + 1u >= out_cap) {
            out_utf8[pos] = 0u;
            return FAT_ERR_OVERFLOW;
        }
        out_utf8[pos++] = (BYTE)'.';
        for (i = 0u; i < ext_len; i++) {
            BYTE c = raw11[8u + i];
            if (lower_ext) {
                c = ascii_to_lower(c);
            }
            if (pos + 1u >= out_cap) {
                out_utf8[pos] = 0u;
                return FAT_ERR_OVERFLOW;
            }
            out_utf8[pos++] = c;
        }
    }

    out_utf8[pos] = 0u;
    return (int32_t)pos;
}

/* ---- DOS packed date/time unpack ---- */

WASM_EXPORT uint32_t fat_dos_date_year(uint16_t dos_date) {
    return 1980u + (uint32_t)((dos_date >> 9u) & 0x7Fu);
}

WASM_EXPORT uint32_t fat_dos_date_month(uint16_t dos_date) {
    return (uint32_t)((dos_date >> 5u) & 0x0Fu);
}

WASM_EXPORT uint32_t fat_dos_date_day(uint16_t dos_date) {
    return (uint32_t)(dos_date & 0x1Fu);
}

WASM_EXPORT uint32_t fat_dos_time_hour(uint16_t dos_time) {
    return (uint32_t)((dos_time >> 11u) & 0x1Fu);
}

WASM_EXPORT uint32_t fat_dos_time_minute(uint16_t dos_time) {
    return (uint32_t)((dos_time >> 5u) & 0x3Fu);
}

WASM_EXPORT uint32_t fat_dos_time_second(uint16_t dos_time, BYTE crt_time_tenth) {
    return (uint32_t)((dos_time & 0x1Fu) * 2u) + (uint32_t)(crt_time_tenth / 100u);
}

WASM_EXPORT int32_t fat_unpack_dos_datetime(
    uint16_t dos_date,
    uint16_t dos_time,
    BYTE crt_time_tenth,
    uint32_t *out_parts
) {
    if (out_parts == NULL) {
        return FAT_ERR_PARAM;
    }
    out_parts[0] = fat_dos_date_year(dos_date);
    out_parts[1] = fat_dos_date_month(dos_date);
    out_parts[2] = fat_dos_date_day(dos_date);
    out_parts[3] = fat_dos_time_hour(dos_time);
    out_parts[4] = fat_dos_time_minute(dos_time);
    out_parts[5] = fat_dos_time_second(dos_time, crt_time_tenth);
    out_parts[6] = (uint32_t)(crt_time_tenth % 100u) * 10u;
    return FAT_OK;
}

/* ---- UTF-16LE / UCS-2LE -> UTF-8 converter ---- */

static int32_t encode_utf8_cp(uint32_t cp, BYTE *out, uint32_t pos, uint32_t cap) {
    if (cp <= 0x7Fu) {
        if (pos + 1u >= cap) {
            return FAT_ERR_OVERFLOW;
        }
        out[pos++] = (BYTE)cp;
        return (int32_t)pos;
    }
    if (cp <= 0x7FFu) {
        if (pos + 2u >= cap) {
            return FAT_ERR_OVERFLOW;
        }
        out[pos++] = (BYTE)(0xC0u | (cp >> 6u));
        out[pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return (int32_t)pos;
    }
    if (cp <= 0xFFFFu) {
        if (pos + 3u >= cap) {
            return FAT_ERR_OVERFLOW;
        }
        out[pos++] = (BYTE)(0xE0u | (cp >> 12u));
        out[pos++] = (BYTE)(0x80u | ((cp >> 6u) & 0x3Fu));
        out[pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return (int32_t)pos;
    }
    if (cp <= 0x10FFFFu) {
        if (pos + 4u >= cap) {
            return FAT_ERR_OVERFLOW;
        }
        out[pos++] = (BYTE)(0xF0u | (cp >> 18u));
        out[pos++] = (BYTE)(0x80u | ((cp >> 12u) & 0x3Fu));
        out[pos++] = (BYTE)(0x80u | ((cp >> 6u) & 0x3Fu));
        out[pos++] = (BYTE)(0x80u | (cp & 0x3Fu));
        return (int32_t)pos;
    }
    return FAT_ERR_FORMAT;
}

static int32_t utf16_units_to_utf8(
    const uint16_t *units,
    uint32_t unit_count,
    BYTE *out_utf8,
    uint32_t out_cap
) {
    uint32_t i = 0u;
    uint32_t pos = 0u;

    if (units == NULL || out_utf8 == NULL || out_cap == 0u) {
        return FAT_ERR_PARAM;
    }

    while (i < unit_count) {
        uint32_t u = (uint32_t)units[i++];
        uint32_t cp;
        int32_t next_pos;

        if (u == 0x0000u) {
            break;
        }
        if (u == 0xFFFFu) {
            continue;
        }
        if (u >= 0xD800u && u <= 0xDBFFu) {
            if (i < unit_count) {
                uint32_t lo = (uint32_t)units[i];
                if (lo >= 0xDC00u && lo <= 0xDFFFu) {
                    i++;
                    cp = 0x10000u + (((u - 0xD800u) << 10u) | (lo - 0xDC00u));
                } else {
                    cp = 0xFFFDu;
                }
            } else {
                cp = 0xFFFDu;
            }
        } else if (u >= 0xDC00u && u <= 0xDFFFu) {
            cp = 0xFFFDu;
        } else {
            cp = u;
        }

        next_pos = encode_utf8_cp(cp, out_utf8, pos, out_cap);
        if (next_pos < 0) {
            out_utf8[pos] = 0u;
            return next_pos;
        }
        pos = (uint32_t)next_pos;
    }

    out_utf8[pos] = 0u;
    return (int32_t)pos;
}

WASM_EXPORT int32_t fat_utf16le_to_utf8(
    const BYTE *src,
    uint32_t unit_count,
    BYTE *out_utf8,
    uint32_t out_cap
) {
    uint32_t i;
    uint32_t n;
    if (src == NULL || out_utf8 == NULL || out_cap == 0u) {
        return FAT_ERR_PARAM;
    }
    n = (unit_count > LFN_MAX_CHARS) ? LFN_MAX_CHARS : unit_count;
    for (i = 0u; i < n; i++) {
        g_lfn_u16[i] = rd_u16_le(src + (i << 1u));
    }
    return utf16_units_to_utf8(g_lfn_u16, n, out_utf8, out_cap);
}

/* ---- VFAT LFN reassembler ---- */

static void extract_lfn_slot_u16(const BYTE *entry32, uint16_t *dst13) {
    uint32_t i;
    for (i = 0u; i < 5u; i++) {
        dst13[i] = rd_u16_le(entry32 + 1u + (i << 1u));
    }
    for (i = 0u; i < 6u; i++) {
        dst13[5u + i] = rd_u16_le(entry32 + 14u + (i << 1u));
    }
    for (i = 0u; i < 2u; i++) {
        dst13[11u + i] = rd_u16_le(entry32 + 28u + (i << 1u));
    }
}

WASM_EXPORT void fat_lfn_reset(void) {
    uint32_t i;
    g_lfn_active = 0u;
    g_lfn_total = 0u;
    g_lfn_mask = 0u;
    g_lfn_checksum = 0u;
    for (i = 0u; i < LFN_MAX_CHARS; i++) {
        g_lfn_u16[i] = 0u;
        __asm__ volatile("" : : : "memory");
    }
}

WASM_EXPORT int32_t fat_lfn_push_entry(const BYTE *entry32) {
    BYTE ord;
    BYTE attr;
    BYTE chksum;
    uint32_t seq;
    uint32_t is_last;

    if (entry32 == NULL) {
        return FAT_ERR_PARAM;
    }

    attr = entry32[11];
    if ((attr & FAT_ATTR_LONG_NAME_MASK) != FAT_ATTR_LONG_NAME) {
        fat_lfn_reset();
        return FAT_ERR_FORMAT;
    }
    if (entry32[12] != 0u) {
        fat_lfn_reset();
        return FAT_ERR_FORMAT;
    }

    ord = entry32[0];
    seq = (uint32_t)(ord & LFN_SEQ_MASK);
    is_last = (ord & LFN_LAST_LONG_ENTRY) != 0u;
    chksum = entry32[13];

    if (seq == 0u || seq > LFN_MAX_ENTRIES) {
        fat_lfn_reset();
        return FAT_ERR_SEQUENCE;
    }

    if (is_last) {
        fat_lfn_reset();
        g_lfn_active = 1u;
        g_lfn_total = seq;
        g_lfn_checksum = chksum;
    } else {
        if (!g_lfn_active || chksum != g_lfn_checksum || seq > g_lfn_total) {
            fat_lfn_reset();
            return FAT_ERR_SEQUENCE;
        }
    }

    extract_lfn_slot_u16(entry32, &g_lfn_u16[(seq - 1u) * LFN_CHARS_PER_ENTRY]);
    g_lfn_mask |= (1u << (seq - 1u));
    return (int32_t)seq;
}

WASM_EXPORT int32_t fat_lfn_finalize(
    BYTE expected_checksum,
    BYTE *out_utf8,
    uint32_t out_cap
) {
    uint32_t expected_mask;
    uint32_t unit_count;

    if (out_utf8 == NULL || out_cap == 0u) {
        return FAT_ERR_PARAM;
    }
    if (!g_lfn_active || g_lfn_total == 0u || g_lfn_total > LFN_MAX_ENTRIES) {
        fat_lfn_reset();
        return FAT_ERR_SEQUENCE;
    }
    if (g_lfn_checksum != expected_checksum) {
        fat_lfn_reset();
        return FAT_ERR_CHECKSUM;
    }

    expected_mask = (g_lfn_total == 32u) ? 0xFFFFFFFFu : ((1u << g_lfn_total) - 1u);
    if ((g_lfn_mask & expected_mask) != expected_mask) {
        fat_lfn_reset();
        return FAT_ERR_SEQUENCE;
    }

    unit_count = g_lfn_total * LFN_CHARS_PER_ENTRY;
    {
        int32_t len = utf16_units_to_utf8(g_lfn_u16, unit_count, out_utf8, out_cap);
        fat_lfn_reset();
        return len;
    }
}

WASM_EXPORT int32_t fat_decode_lfn_sequence(
    const BYTE *entries,
    uint32_t entry_count,
    const BYTE *short_name11,
    BYTE *out_utf8,
    uint32_t out_cap
) {
    uint32_t i;
    BYTE expected;

    if (entries == NULL || short_name11 == NULL || out_utf8 == NULL || out_cap == 0u) {
        return FAT_ERR_PARAM;
    }
    if (entry_count == 0u || entry_count > LFN_MAX_ENTRIES) {
        return FAT_ERR_SEQUENCE;
    }

    expected = fat_lfn_checksum(short_name11);
    fat_lfn_reset();

    for (i = 0u; i < entry_count; i++) {
        const BYTE *e = entries + (i * 32u);
        uint32_t expected_seq = entry_count - i;
        BYTE expected_ord = (BYTE)(expected_seq | ((i == 0u) ? LFN_LAST_LONG_ENTRY : 0u));
        int32_t rc;
        if (e[0] != expected_ord) {
            fat_lfn_reset();
            return FAT_ERR_SEQUENCE;
        }
        rc = fat_lfn_push_entry(e);
        if (rc < 0) {
            return rc;
        }
    }

    return fat_lfn_finalize(expected, out_utf8, out_cap);
}

WASM_EXPORT int32_t fat_decode_dir_entry(
    const BYTE *dir_buf,
    uint32_t dir_len,
    uint32_t entry_index
) {
    uint32_t byte_off;
    int32_t rc;
    uint32_t lfn_count = 0u;
    uint32_t back_idx;

    if (dir_buf == NULL) {
        return FAT_ERR_PARAM;
    }
    if (entry_index > (0xFFFFFFFFu >> 5u)) {
        return FAT_ERR_BOUNDS;
    }
    byte_off = entry_index << 5u;
    if (byte_off >= dir_len || (dir_len - byte_off) < 32u) {
        return FAT_ERR_BOUNDS;
    }

    g_name_buf[0] = 0u;
    rc = fat_parse_short_entry(dir_buf + byte_off);
    if (rc != FAT_OK) {
        return rc;
    }

    /* Scan backwards for contiguous VFAT LFN entries immediately preceding this slot. */
    back_idx = entry_index;
    while (back_idx > 0u && lfn_count < LFN_MAX_ENTRIES) {
        const BYTE *prev = dir_buf + ((back_idx - 1u) << 5u);
        if (prev[0] == 0xE5u || prev[0] == 0x00u) {
            break;
        }
        if ((prev[11] & FAT_ATTR_LONG_NAME_MASK) != FAT_ATTR_LONG_NAME) {
            break;
        }
        lfn_count++;
        back_idx--;
        if ((prev[0] & LFN_LAST_LONG_ENTRY) != 0u) {
            break;
        }
    }

    if (lfn_count > 0u) {
        int32_t lfn_rc = fat_decode_lfn_sequence(
            dir_buf + (back_idx << 5u),
            lfn_count,
            g_dirent.raw_name,
            g_name_buf,
            FAT_NAME_BUF_SIZE
        );
        if (lfn_rc >= 0) {
            return FAT_OK;
        }
    }

    {
        int32_t short_rc = fat_format_short_name(
            g_dirent.raw_name,
            g_dirent.nt_res,
            g_name_buf,
            FAT_NAME_BUF_SIZE
        );
        if (short_rc < 0) {
            return short_rc;
        }
        return FAT_STATUS_SHORT_ONLY;
    }
}
