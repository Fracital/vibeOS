/*
 * Microsoft exFAT filesystem parser and helper module for standalone
 * wasm32-freestanding.
 *
 * Specification and repository origins:
 *   - Microsoft exFAT File System Specification (2019-06-03):
 *       * 512-byte main/backup boot sector layout ("EXFAT   " OEM name,
 *         53-byte MustBeZero region, partition/volume/FAT/heap geometry,
 *         shifts, numFats, percentInUse, 0x55AA boot signature).
 *       * Boot region checksum across sectors 0..10, skipping bytes
 *         106, 107 (VolumeFlags), and 112 (PercentInUse), and sector 11
 *         verification.
 *       * 32-byte directory entry set layout: Allocation Bitmap (0x81),
 *         Up-case Table (0x82), Volume Label (0x83), File (0x85),
 *         Stream Extension (0xC0), and File Name (0xC1).
 *       * 16-bit rotate-right-1 entry-set checksum skipping bytes 2..3
 *         of the primary File entry, and 16-bit name hash over UTF-16LE
 *         code units.
 *       * Cluster-to-sector mapping, 32-bit FAT entry helpers, and
 *         allocation bitmap helpers (bit 0 = cluster 2).
 *   - rust/crates/vibe-kernel/src/nt/virt_storage_fs_drivers/filesystems.rs
 *     (ExFatVbr, ExFatDirEntry, ExFatDriver).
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

#define EXFAT_OK                    0
#define EXFAT_STATUS_END_DIR        1
#define EXFAT_STATUS_UNUSED         2
#define EXFAT_STATUS_BITMAP         3
#define EXFAT_STATUS_UPCASE         4
#define EXFAT_STATUS_VOLUME_LABEL   5

#define EXFAT_ERR_PARAM             (-1)
#define EXFAT_ERR_SIGNATURE         (-2)
#define EXFAT_ERR_FORMAT            (-3)
#define EXFAT_ERR_OVERFLOW          (-4)
#define EXFAT_ERR_CHECKSUM          (-5)
#define EXFAT_ERR_SEQUENCE          (-6)
#define EXFAT_ERR_BAD_CLUSTER       (-7)
#define EXFAT_ERR_LOOP              (-8)
#define EXFAT_ERR_BOUNDS            (-9)
#define EXFAT_ERR_UNINIT            (-10)
#define EXFAT_ERR_FULL              (-11)

/* ---- exFAT constants ---- */

#define EXFAT_SECTOR_MIN_SHIFT      9u
#define EXFAT_SECTOR_MAX_SHIFT      12u
#define EXFAT_CLUSTER_MAX_SHIFT_SUM 25u
#define EXFAT_FIRST_DATA_CLUSTER    2u
#define EXFAT_BOOT_SECTORS_HASHED   11u
#define EXFAT_BOOT_CHECKSUM_SECTOR  11u
#define EXFAT_ENTRY_SIZE            32u

#define EXFAT_FAT_FREE              0x00000000u
#define EXFAT_FAT_MEDIA             0xFFFFFFF8u
#define EXFAT_FAT_BAD_CLUSTER       0xFFFFFFF7u
#define EXFAT_FAT_EOC_MIN           0xFFFFFFF8u
#define EXFAT_FAT_EOC_MARKER        0xFFFFFFFFu

/* ---- Directory entry types ---- */

#define EXFAT_ENTRY_END             0x00u
#define EXFAT_ENTRY_ALLOC_BITMAP    0x81u
#define EXFAT_ENTRY_UPCASE_TABLE    0x82u
#define EXFAT_ENTRY_VOLUME_LABEL    0x83u
#define EXFAT_ENTRY_FILE            0x85u
#define EXFAT_ENTRY_STREAM_EXT      0xC0u
#define EXFAT_ENTRY_FILE_NAME       0xC1u
#define EXFAT_ENTRY_IN_USE_BIT      0x80u

/* ---- Stream Extension GeneralSecondaryFlags ---- */

#define EXFAT_FLAG_ALLOC_POSSIBLE   0x01u
#define EXFAT_FLAG_NO_FAT_CHAIN     0x02u

/* ---- FileAttributes ---- */

#define EXFAT_ATTR_READ_ONLY        0x0001u
#define EXFAT_ATTR_HIDDEN           0x0002u
#define EXFAT_ATTR_SYSTEM           0x0004u
#define EXFAT_ATTR_DIRECTORY        0x0010u
#define EXFAT_ATTR_ARCHIVE          0x0020u

/* ---- Limits and static buffer sizes ---- */

#define EXFAT_MAX_NAME_UNITS        255u
#define EXFAT_MAX_SECONDARY         18u /* 1 stream ext + up to 17 filename entries */
#define EXFAT_NAME_BUF_SIZE         1024u
#define EXFAT_SCRATCH_SIZE          65536u
#define EXFAT_BITMAP_BUF_SIZE       65536u
#define EXFAT_CHAIN_MAX             4096u
#define EXFAT_MAX_PARSED_ENTRIES    64u

/* ---- Structures exposed in linear memory ---- */

typedef struct {
    uint32_t valid;
    uint32_t bytes_per_sector_shift;
    uint32_t sectors_per_cluster_shift;
    uint32_t bytes_per_sector;
    uint32_t sectors_per_cluster;
    uint32_t bytes_per_cluster;
    uint32_t num_fats;
    uint32_t drive_select;
    uint32_t percent_in_use;
    uint32_t fs_revision;
    uint32_t volume_flags;
    uint32_t fat_offset;
    uint32_t fat_length;
    uint32_t cluster_heap_offset;
    uint32_t cluster_count;
    uint32_t first_cluster_of_root;
    uint32_t volume_serial_number;
    uint64_t partition_offset;
    uint64_t volume_length;
} ExFatBootSector;

typedef struct {
    uint32_t valid;
    uint32_t secondary_count;
    uint32_t set_checksum;
    uint32_t computed_checksum;
    uint32_t checksum_ok;
    uint32_t attributes;
    uint32_t create_timestamp;
    uint32_t last_modified_timestamp;
    uint32_t last_accessed_timestamp;
    uint32_t create_10ms;
    uint32_t last_modified_10ms;
    uint32_t create_utc_offset;
    uint32_t last_modified_utc_offset;
    uint32_t last_accessed_utc_offset;
    uint32_t general_secondary_flags;
    uint32_t no_fat_chain;
    uint32_t name_length;
    uint32_t name_hash;
    uint32_t first_cluster;
    uint64_t valid_data_length;
    uint64_t data_length;
    uint32_t utf8_len;
} ExFatDirEntryInfo;

typedef struct {
    uint32_t year;
    uint32_t month;
    uint32_t day;
    uint32_t hour;
    uint32_t minute;
    uint32_t second;
} ExFatDateTime;

typedef struct {
    uint32_t entry_type;
    uint32_t bitmap_flags;
    uint32_t first_cluster;
    uint32_t checksum;
    uint64_t data_length;
    uint32_t label_char_count;
} ExFatMetaEntry;

/* ---- Static state (avoid wasm32 64 KiB stack limit) ---- */

static uint8_t g_scratch[EXFAT_SCRATCH_SIZE];
static uint8_t g_bitmap[EXFAT_BITMAP_BUF_SIZE];
static uint8_t g_name_utf8[EXFAT_NAME_BUF_SIZE];
static uint16_t g_name_utf16[EXFAT_MAX_NAME_UNITS + 1u];
static uint32_t g_chain[EXFAT_CHAIN_MAX];
static ExFatBootSector g_vbr;
static ExFatDirEntryInfo g_entry;
static ExFatMetaEntry g_meta;
static ExFatDateTime g_dt;
static uint32_t g_last_count;

/* ---- Internal little-endian and byte helpers ---- */

static uint16_t rd_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t rd_le32(const uint8_t *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8)
        | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

static uint64_t rd_le64(const uint8_t *p) {
    uint64_t lo = (uint64_t)rd_le32(p);
    uint64_t hi = (uint64_t)rd_le32(p + 4u);
    return lo | (hi << 32);
}

static void wr_zero_u8(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void clear_vbr(void) {
    wr_zero_u8((uint8_t *)&g_vbr, (uint32_t)sizeof(g_vbr));
}

static void clear_entry(void) {
    wr_zero_u8((uint8_t *)&g_entry, (uint32_t)sizeof(g_entry));
}

static void clear_meta(void) {
    wr_zero_u8((uint8_t *)&g_meta, (uint32_t)sizeof(g_meta));
}

static uint16_t exfat_ascii_upper_u16(uint16_t ch) {
    if (ch >= (uint16_t)'a' && ch <= (uint16_t)'z') {
        return (uint16_t)(ch - ((uint16_t)'a' - (uint16_t)'A'));
    }
    return ch;
}

/* ---- UTF-16LE -> UTF-8 encoder ---- */

static uint32_t encode_utf8_cp(uint32_t cp, uint8_t *out, uint32_t pos, uint32_t cap) {
    if (cp <= 0x7Fu) {
        if (pos + 1u <= cap) {
            out[pos] = (uint8_t)cp;
            return pos + 1u;
        }
        return pos;
    }
    if (cp <= 0x7FFu) {
        if (pos + 2u <= cap) {
            out[pos] = (uint8_t)(0xC0u | (cp >> 6));
            out[pos + 1u] = (uint8_t)(0x80u | (cp & 0x3Fu));
            return pos + 2u;
        }
        return pos;
    }
    if (cp <= 0xFFFFu) {
        if (pos + 3u <= cap) {
            out[pos] = (uint8_t)(0xE0u | (cp >> 12));
            out[pos + 1u] = (uint8_t)(0x80u | ((cp >> 6) & 0x3Fu));
            out[pos + 2u] = (uint8_t)(0x80u | (cp & 0x3Fu));
            return pos + 3u;
        }
        return pos;
    }
    if (cp <= 0x10FFFFu) {
        if (pos + 4u <= cap) {
            out[pos] = (uint8_t)(0xF0u | (cp >> 18));
            out[pos + 1u] = (uint8_t)(0x80u | ((cp >> 12) & 0x3Fu));
            out[pos + 2u] = (uint8_t)(0x80u | ((cp >> 6) & 0x3Fu));
            out[pos + 3u] = (uint8_t)(0x80u | (cp & 0x3Fu));
            return pos + 4u;
        }
        return pos;
    }
    return encode_utf8_cp(0xFFFDu, out, pos, cap);
}

static uint32_t utf16_units_to_utf8(const uint16_t *units, uint32_t count,
                                    uint8_t *out, uint32_t cap) {
    uint32_t i = 0u;
    uint32_t pos = 0u;
    uint32_t max_out;

    if (out == NULL || cap == 0u) {
        return 0u;
    }
    max_out = cap - 1u;

    while (i < count && pos < max_out) {
        uint32_t u = (uint32_t)units[i++];
        uint32_t cp;

        if (u >= 0xD800u && u <= 0xDBFFu) {
            if (i < count) {
                uint32_t lo = (uint32_t)units[i];
                if (lo >= 0xDC00u && lo <= 0xDFFFu) {
                    i++;
                    cp = 0x10000u + (((u - 0xD800u) << 10) | (lo - 0xDC00u));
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
        pos = encode_utf8_cp(cp, out, pos, max_out);
    }

    out[pos] = 0u;
    return pos;
}

/* ---- Buffer accessors ---- */

WASM_EXPORT uint8_t *exfat_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t exfat_get_scratch_size(void) {
    return EXFAT_SCRATCH_SIZE;
}

WASM_EXPORT uint8_t *exfat_get_bitmap_ptr(void) {
    return g_bitmap;
}

WASM_EXPORT uint32_t exfat_get_bitmap_size(void) {
    return EXFAT_BITMAP_BUF_SIZE;
}

WASM_EXPORT uint8_t *exfat_get_name_buf_ptr(void) {
    return g_name_utf8;
}

WASM_EXPORT uint32_t exfat_get_name_buf_size(void) {
    return EXFAT_NAME_BUF_SIZE;
}

WASM_EXPORT uint32_t *exfat_get_chain_buf_ptr(void) {
    return g_chain;
}

WASM_EXPORT uint32_t exfat_get_chain_buf_max(void) {
    return EXFAT_CHAIN_MAX;
}

WASM_EXPORT const ExFatBootSector *exfat_get_vbr_ptr(void) {
    return &g_vbr;
}

WASM_EXPORT const ExFatDirEntryInfo *exfat_get_entry_ptr(void) {
    return &g_entry;
}

WASM_EXPORT const ExFatMetaEntry *exfat_get_meta_ptr(void) {
    return &g_meta;
}

WASM_EXPORT const ExFatDateTime *exfat_get_datetime_ptr(void) {
    return &g_dt;
}

WASM_EXPORT uint32_t exfat_get_last_count(void) {
    return g_last_count;
}

/* ---- Boot sector parser / validator ---- */

WASM_EXPORT int32_t exfat_parse_boot_sector(const uint8_t *buf, uint32_t len) {
    static const uint8_t magic[8] = { 'E', 'X', 'F', 'A', 'T', ' ', ' ', ' ' };
    uint32_t i;
    uint32_t bps_shift;
    uint32_t spc_shift;
    uint32_t num_fats;
    uint32_t percent_in_use;
    uint32_t fat_offset;
    uint32_t fat_length;
    uint32_t heap_offset;
    uint32_t cluster_count;
    uint32_t root_cluster;
    uint64_t volume_length;
    uint64_t min_sectors;

    if (buf == NULL || len < 512u) {
        clear_vbr();
        return EXFAT_ERR_PARAM;
    }

    /* Bytes 3..10: FileSystemName must equal "EXFAT   " */
    for (i = 0u; i < 8u; i++) {
        if (buf[3u + i] != magic[i]) {
            clear_vbr();
            return EXFAT_ERR_SIGNATURE;
        }
    }

    /* Bytes 510..511: BootSignature must equal 0x55 0xAA */
    if (buf[510u] != 0x55u || buf[511u] != 0xAAu) {
        clear_vbr();
        return EXFAT_ERR_SIGNATURE;
    }

    /* Bytes 11..63: MustBeZero (53 bytes) */
    for (i = 11u; i < 64u; i++) {
        if (buf[i] != 0u) {
            clear_vbr();
            return EXFAT_ERR_FORMAT;
        }
    }

    bps_shift = (uint32_t)buf[108u];
    spc_shift = (uint32_t)buf[109u];
    num_fats = (uint32_t)buf[110u];
    percent_in_use = (uint32_t)buf[112u];

    if (bps_shift < EXFAT_SECTOR_MIN_SHIFT || bps_shift > EXFAT_SECTOR_MAX_SHIFT) {
        clear_vbr();
        return EXFAT_ERR_FORMAT;
    }
    if (bps_shift + spc_shift > EXFAT_CLUSTER_MAX_SHIFT_SUM) {
        clear_vbr();
        return EXFAT_ERR_FORMAT;
    }
    if (num_fats != 1u && num_fats != 2u) {
        clear_vbr();
        return EXFAT_ERR_FORMAT;
    }
    if (percent_in_use > 100u && percent_in_use != 0xFFu) {
        clear_vbr();
        return EXFAT_ERR_FORMAT;
    }

    volume_length = rd_le64(buf + 72u);
    fat_offset = rd_le32(buf + 80u);
    fat_length = rd_le32(buf + 84u);
    heap_offset = rd_le32(buf + 88u);
    cluster_count = rd_le32(buf + 92u);
    root_cluster = rd_le32(buf + 96u);

    if (fat_offset < 24u || fat_length == 0u || cluster_count == 0u) {
        clear_vbr();
        return EXFAT_ERR_FORMAT;
    }

    /* Check FAT fits before cluster heap and root cluster is in range. */
    if ((uint64_t)fat_offset + (uint64_t)fat_length * (uint64_t)num_fats > (uint64_t)heap_offset) {
        clear_vbr();
        return EXFAT_ERR_FORMAT;
    }
    if (root_cluster < EXFAT_FIRST_DATA_CLUSTER
        || root_cluster - EXFAT_FIRST_DATA_CLUSTER >= cluster_count) {
        clear_vbr();
        return EXFAT_ERR_FORMAT;
    }

    min_sectors = (uint64_t)heap_offset + ((uint64_t)cluster_count << spc_shift);
    if (volume_length != 0u && min_sectors > volume_length) {
        clear_vbr();
        return EXFAT_ERR_BOUNDS;
    }

    g_vbr.valid = 1u;
    g_vbr.bytes_per_sector_shift = bps_shift;
    g_vbr.sectors_per_cluster_shift = spc_shift;
    g_vbr.bytes_per_sector = 1u << bps_shift;
    g_vbr.sectors_per_cluster = 1u << spc_shift;
    g_vbr.bytes_per_cluster = 1u << (bps_shift + spc_shift);
    g_vbr.num_fats = num_fats;
    g_vbr.drive_select = (uint32_t)buf[111u];
    g_vbr.percent_in_use = percent_in_use;
    g_vbr.fs_revision = (uint32_t)rd_le16(buf + 104u);
    g_vbr.volume_flags = (uint32_t)rd_le16(buf + 106u);
    g_vbr.fat_offset = fat_offset;
    g_vbr.fat_length = fat_length;
    g_vbr.cluster_heap_offset = heap_offset;
    g_vbr.cluster_count = cluster_count;
    g_vbr.first_cluster_of_root = root_cluster;
    g_vbr.volume_serial_number = rd_le32(buf + 100u);
    g_vbr.partition_offset = rd_le64(buf + 64u);
    g_vbr.volume_length = volume_length;

    return EXFAT_OK;
}

/* ---- Boot sector field getters ---- */

WASM_EXPORT uint32_t exfat_vbr_is_valid(void) { return g_vbr.valid; }
WASM_EXPORT uint32_t exfat_vbr_bytes_per_sector(void) { return g_vbr.bytes_per_sector; }
WASM_EXPORT uint32_t exfat_vbr_sectors_per_cluster(void) { return g_vbr.sectors_per_cluster; }
WASM_EXPORT uint32_t exfat_vbr_bytes_per_cluster(void) { return g_vbr.bytes_per_cluster; }
WASM_EXPORT uint32_t exfat_vbr_bytes_per_sector_shift(void) { return g_vbr.bytes_per_sector_shift; }
WASM_EXPORT uint32_t exfat_vbr_sectors_per_cluster_shift(void) { return g_vbr.sectors_per_cluster_shift; }
WASM_EXPORT uint32_t exfat_vbr_num_fats(void) { return g_vbr.num_fats; }
WASM_EXPORT uint32_t exfat_vbr_percent_in_use(void) { return g_vbr.percent_in_use; }
WASM_EXPORT uint32_t exfat_vbr_fat_offset(void) { return g_vbr.fat_offset; }
WASM_EXPORT uint32_t exfat_vbr_fat_length(void) { return g_vbr.fat_length; }
WASM_EXPORT uint32_t exfat_vbr_cluster_heap_offset(void) { return g_vbr.cluster_heap_offset; }
WASM_EXPORT uint32_t exfat_vbr_cluster_count(void) { return g_vbr.cluster_count; }
WASM_EXPORT uint32_t exfat_vbr_first_cluster_of_root(void) { return g_vbr.first_cluster_of_root; }
WASM_EXPORT uint32_t exfat_vbr_volume_serial(void) { return g_vbr.volume_serial_number; }
WASM_EXPORT uint32_t exfat_vbr_volume_flags(void) { return g_vbr.volume_flags; }
WASM_EXPORT uint32_t exfat_vbr_fs_revision(void) { return g_vbr.fs_revision; }
WASM_EXPORT uint64_t exfat_vbr_partition_offset(void) { return g_vbr.partition_offset; }
WASM_EXPORT uint64_t exfat_vbr_volume_length(void) { return g_vbr.volume_length; }

/* ---- Boot region checksum (sectors 0..10) ---- */

WASM_EXPORT uint32_t exfat_boot_checksum(const uint8_t *sectors, uint32_t bytes_per_sector) {
    uint32_t num_bytes;
    uint32_t checksum = 0u;
    uint32_t i;

    if (sectors == NULL || bytes_per_sector < 512u || bytes_per_sector > 4096u) {
        return 0u;
    }

    num_bytes = bytes_per_sector * EXFAT_BOOT_SECTORS_HASHED;
    for (i = 0u; i < num_bytes; i++) {
        /* Skip VolumeFlags (106, 107) and PercentInUse (112). */
        if (i == 106u || i == 107u || i == 112u) {
            continue;
        }
        checksum = ((checksum & 1u) ? 0x80000000u : 0u) + (checksum >> 1) + (uint32_t)sectors[i];
    }
    return checksum;
}

WASM_EXPORT int32_t exfat_verify_boot_checksum(const uint8_t *region,
                                               uint32_t region_len,
                                               uint32_t bytes_per_sector) {
    uint32_t expected;
    uint32_t needed;
    uint32_t sec11_off;
    uint32_t i;

    if (region == NULL || bytes_per_sector < 512u || bytes_per_sector > 4096u) {
        return EXFAT_ERR_PARAM;
    }
    if ((bytes_per_sector & (bytes_per_sector - 1u)) != 0u) {
        return EXFAT_ERR_PARAM;
    }

    needed = bytes_per_sector * (EXFAT_BOOT_CHECKSUM_SECTOR + 1u);
    if (region_len < needed) {
        return EXFAT_ERR_BOUNDS;
    }

    expected = exfat_boot_checksum(region, bytes_per_sector);
    sec11_off = bytes_per_sector * EXFAT_BOOT_CHECKSUM_SECTOR;

    for (i = 0u; i < bytes_per_sector; i += 4u) {
        if (rd_le32(region + sec11_off + i) != expected) {
            return EXFAT_ERR_CHECKSUM;
        }
    }
    return EXFAT_OK;
}

WASM_EXPORT int32_t exfat_write_boot_checksum_sector(uint8_t *region,
                                                     uint32_t region_len,
                                                     uint32_t bytes_per_sector) {
    uint32_t checksum;
    uint32_t needed;
    uint32_t sec11_off;
    uint32_t i;

    if (region == NULL || bytes_per_sector < 512u || bytes_per_sector > 4096u) {
        return EXFAT_ERR_PARAM;
    }
    needed = bytes_per_sector * (EXFAT_BOOT_CHECKSUM_SECTOR + 1u);
    if (region_len < needed) {
        return EXFAT_ERR_BOUNDS;
    }

    checksum = exfat_boot_checksum(region, bytes_per_sector);
    sec11_off = bytes_per_sector * EXFAT_BOOT_CHECKSUM_SECTOR;

    for (i = 0u; i < bytes_per_sector; i += 4u) {
        region[sec11_off + i + 0u] = (uint8_t)(checksum & 0xFFu);
        region[sec11_off + i + 1u] = (uint8_t)((checksum >> 8) & 0xFFu);
        region[sec11_off + i + 2u] = (uint8_t)((checksum >> 16) & 0xFFu);
        region[sec11_off + i + 3u] = (uint8_t)((checksum >> 24) & 0xFFu);
    }
    return (int32_t)checksum;
}

/* ---- Entry-set checksum and name hash ---- */

WASM_EXPORT uint32_t exfat_entry_set_checksum(const uint8_t *entries, uint32_t num_entries) {
    uint32_t num_bytes;
    uint16_t checksum = 0u;
    uint32_t i;

    if (entries == NULL || num_entries == 0u || num_entries > (1u + EXFAT_MAX_SECONDARY)) {
        return 0u;
    }

    num_bytes = num_entries * EXFAT_ENTRY_SIZE;
    for (i = 0u; i < num_bytes; i++) {
        /* Skip SetChecksum field at bytes 2 and 3 of the primary entry. */
        if (i == 2u || i == 3u) {
            continue;
        }
        checksum = (uint16_t)((((checksum & 1u) ? 0x8000u : 0u)
                              + (checksum >> 1)
                              + (uint16_t)entries[i]) & 0xFFFFu);
    }
    return (uint32_t)checksum;
}

WASM_EXPORT uint32_t exfat_name_hash_utf16le(const uint8_t *utf16le, uint32_t num_chars) {
    uint16_t hash = 0u;
    uint32_t i;

    if (utf16le == NULL || num_chars == 0u) {
        return 0u;
    }
    if (num_chars > EXFAT_MAX_NAME_UNITS) {
        num_chars = EXFAT_MAX_NAME_UNITS;
    }

    for (i = 0u; i < num_chars; i++) {
        uint16_t ch = exfat_ascii_upper_u16(rd_le16(utf16le + i * 2u));
        uint8_t lo = (uint8_t)(ch & 0xFFu);
        uint8_t hi = (uint8_t)((ch >> 8) & 0xFFu);

        hash = (uint16_t)((((hash & 1u) ? 0x8000u : 0u) + (hash >> 1) + (uint16_t)lo) & 0xFFFFu);
        hash = (uint16_t)((((hash & 1u) ? 0x8000u : 0u) + (hash >> 1) + (uint16_t)hi) & 0xFFFFu);
    }
    return (uint32_t)hash;
}

/* ---- Timestamp unpacker ---- */

WASM_EXPORT void exfat_unpack_timestamp(uint32_t ts) {
    g_dt.second = (ts & 0x1Fu) * 2u;
    g_dt.minute = (ts >> 5) & 0x3Fu;
    g_dt.hour = (ts >> 11) & 0x1Fu;
    g_dt.day = (ts >> 16) & 0x1Fu;
    g_dt.month = (ts >> 21) & 0x0Fu;
    g_dt.year = ((ts >> 25) & 0x7Fu) + 1980u;
}

WASM_EXPORT uint32_t exfat_dt_year(void) { return g_dt.year; }
WASM_EXPORT uint32_t exfat_dt_month(void) { return g_dt.month; }
WASM_EXPORT uint32_t exfat_dt_day(void) { return g_dt.day; }
WASM_EXPORT uint32_t exfat_dt_hour(void) { return g_dt.hour; }
WASM_EXPORT uint32_t exfat_dt_minute(void) { return g_dt.minute; }
WASM_EXPORT uint32_t exfat_dt_second(void) { return g_dt.second; }

/* ---- Directory entry set decoder (0x85 / 0xC0 / 0xC1) ---- */

WASM_EXPORT int32_t exfat_parse_entry_set(const uint8_t *stream,
                                          uint32_t stream_len,
                                          uint32_t offset,
                                          BYTE verify_checksum) {
    const uint8_t *file_rec;
    const uint8_t *ext_rec;
    uint32_t entry_type;
    uint32_t secondary_count;
    uint32_t total_entries;
    uint32_t total_bytes;
    uint32_t set_checksum;
    uint32_t computed_checksum;
    uint32_t name_len;
    uint32_t units_read = 0u;
    uint32_t s;

    clear_entry();
    clear_meta();
    g_name_utf8[0] = 0u;

    if (stream == NULL || offset + EXFAT_ENTRY_SIZE > stream_len) {
        return EXFAT_ERR_BOUNDS;
    }

    file_rec = stream + offset;
    entry_type = (uint32_t)file_rec[0];

    if (entry_type == EXFAT_ENTRY_END) {
        return EXFAT_STATUS_END_DIR;
    }
    if ((entry_type & EXFAT_ENTRY_IN_USE_BIT) == 0u) {
        return EXFAT_STATUS_UNUSED;
    }

    if (entry_type == EXFAT_ENTRY_ALLOC_BITMAP) {
        g_meta.entry_type = entry_type;
        g_meta.bitmap_flags = (uint32_t)file_rec[1];
        g_meta.first_cluster = rd_le32(file_rec + 20u);
        g_meta.data_length = rd_le64(file_rec + 24u);
        return EXFAT_STATUS_BITMAP;
    }
    if (entry_type == EXFAT_ENTRY_UPCASE_TABLE) {
        g_meta.entry_type = entry_type;
        g_meta.checksum = rd_le32(file_rec + 4u);
        g_meta.first_cluster = rd_le32(file_rec + 20u);
        g_meta.data_length = rd_le64(file_rec + 24u);
        return EXFAT_STATUS_UPCASE;
    }
    if (entry_type == EXFAT_ENTRY_VOLUME_LABEL) {
        uint32_t ch_cnt = (uint32_t)file_rec[1];
        uint32_t k;
        if (ch_cnt > 11u) {
            return EXFAT_ERR_FORMAT;
        }
        g_meta.entry_type = entry_type;
        g_meta.label_char_count = ch_cnt;
        for (k = 0u; k < ch_cnt; k++) {
            g_name_utf16[k] = rd_le16(file_rec + 2u + k * 2u);
        }
        g_entry.utf8_len = utf16_units_to_utf8(g_name_utf16, ch_cnt,
                                               g_name_utf8, EXFAT_NAME_BUF_SIZE);
        return EXFAT_STATUS_VOLUME_LABEL;
    }

    if (entry_type != EXFAT_ENTRY_FILE) {
        return EXFAT_ERR_SEQUENCE;
    }

    secondary_count = (uint32_t)file_rec[1];
    if (secondary_count < 2u || secondary_count > EXFAT_MAX_SECONDARY) {
        return EXFAT_ERR_FORMAT;
    }

    total_entries = 1u + secondary_count;
    total_bytes = total_entries * EXFAT_ENTRY_SIZE;
    if (offset + total_bytes > stream_len) {
        return EXFAT_ERR_BOUNDS;
    }

    set_checksum = (uint32_t)rd_le16(file_rec + 2u);
    computed_checksum = exfat_entry_set_checksum(file_rec, total_entries);
    if (verify_checksum != 0u && computed_checksum != set_checksum) {
        g_entry.set_checksum = set_checksum;
        g_entry.computed_checksum = computed_checksum;
        g_entry.checksum_ok = 0u;
        return EXFAT_ERR_CHECKSUM;
    }

    ext_rec = file_rec + EXFAT_ENTRY_SIZE;
    if (ext_rec[0] != EXFAT_ENTRY_STREAM_EXT) {
        return EXFAT_ERR_SEQUENCE;
    }

    name_len = (uint32_t)ext_rec[3];
    if (name_len == 0u || name_len > EXFAT_MAX_NAME_UNITS) {
        return EXFAT_ERR_FORMAT;
    }

    for (s = 1u; s < secondary_count; s++) {
        const uint8_t *fn_rec = file_rec + (1u + s) * EXFAT_ENTRY_SIZE;
        uint32_t k;
        if (fn_rec[0] != EXFAT_ENTRY_FILE_NAME) {
            return EXFAT_ERR_SEQUENCE;
        }
        for (k = 0u; k < 15u && units_read < name_len; k++) {
            g_name_utf16[units_read++] = rd_le16(fn_rec + 2u + k * 2u);
        }
    }

    if (units_read < name_len) {
        return EXFAT_ERR_FORMAT;
    }

    g_entry.valid = 1u;
    g_entry.secondary_count = secondary_count;
    g_entry.set_checksum = set_checksum;
    g_entry.computed_checksum = computed_checksum;
    g_entry.checksum_ok = (computed_checksum == set_checksum) ? 1u : 0u;
    g_entry.attributes = (uint32_t)rd_le16(file_rec + 4u);
    g_entry.create_timestamp = rd_le32(file_rec + 8u);
    g_entry.last_modified_timestamp = rd_le32(file_rec + 12u);
    g_entry.last_accessed_timestamp = rd_le32(file_rec + 16u);
    g_entry.create_10ms = (uint32_t)file_rec[20u];
    g_entry.last_modified_10ms = (uint32_t)file_rec[21u];
    g_entry.create_utc_offset = (uint32_t)file_rec[22u];
    g_entry.last_modified_utc_offset = (uint32_t)file_rec[23u];
    g_entry.last_accessed_utc_offset = (uint32_t)file_rec[24u];

    g_entry.general_secondary_flags = (uint32_t)ext_rec[1u];
    g_entry.no_fat_chain = (g_entry.general_secondary_flags & EXFAT_FLAG_NO_FAT_CHAIN) ? 1u : 0u;
    g_entry.name_length = name_len;
    g_entry.name_hash = (uint32_t)rd_le16(ext_rec + 4u);
    g_entry.valid_data_length = rd_le64(ext_rec + 8u);
    g_entry.first_cluster = rd_le32(ext_rec + 20u);
    g_entry.data_length = rd_le64(ext_rec + 24u);

    g_entry.utf8_len = utf16_units_to_utf8(g_name_utf16, name_len,
                                           g_name_utf8, EXFAT_NAME_BUF_SIZE);
    return (int32_t)total_bytes;
}

WASM_EXPORT int32_t exfat_count_dir_entries(const uint8_t *stream,
                                            uint32_t stream_len,
                                            BYTE verify_checksum) {
    uint32_t off = 0u;
    uint32_t count = 0u;

    g_last_count = 0u;
    if (stream == NULL || (stream_len % EXFAT_ENTRY_SIZE) != 0u) {
        return EXFAT_ERR_PARAM;
    }

    while (off + EXFAT_ENTRY_SIZE <= stream_len) {
        int32_t rc = exfat_parse_entry_set(stream, stream_len, off, verify_checksum);
        if (rc == EXFAT_STATUS_END_DIR) {
            break;
        }
        if (rc == EXFAT_STATUS_UNUSED
            || rc == EXFAT_STATUS_BITMAP
            || rc == EXFAT_STATUS_UPCASE
            || rc == EXFAT_STATUS_VOLUME_LABEL) {
            off += EXFAT_ENTRY_SIZE;
            continue;
        }
        if (rc < 0) {
            return rc;
        }
        count++;
        off += (uint32_t)rc;
    }

    g_last_count = count;
    return (int32_t)count;
}

/* ---- Parsed directory entry getters ---- */

WASM_EXPORT uint32_t exfat_entry_is_valid(void) { return g_entry.valid; }
WASM_EXPORT uint32_t exfat_entry_attributes(void) { return g_entry.attributes; }
WASM_EXPORT uint32_t exfat_entry_first_cluster(void) { return g_entry.first_cluster; }
WASM_EXPORT uint64_t exfat_entry_data_length(void) { return g_entry.data_length; }
WASM_EXPORT uint64_t exfat_entry_valid_data_length(void) { return g_entry.valid_data_length; }
WASM_EXPORT uint32_t exfat_entry_name_length(void) { return g_entry.name_length; }
WASM_EXPORT uint32_t exfat_entry_name_hash(void) { return g_entry.name_hash; }
WASM_EXPORT uint32_t exfat_entry_utf8_len(void) { return g_entry.utf8_len; }
WASM_EXPORT uint32_t exfat_entry_set_checksum_val(void) { return g_entry.set_checksum; }
WASM_EXPORT uint32_t exfat_entry_computed_checksum(void) { return g_entry.computed_checksum; }
WASM_EXPORT uint32_t exfat_entry_checksum_ok(void) { return g_entry.checksum_ok; }
WASM_EXPORT uint32_t exfat_entry_no_fat_chain(void) { return g_entry.no_fat_chain; }
WASM_EXPORT uint32_t exfat_entry_secondary_count(void) { return g_entry.secondary_count; }
WASM_EXPORT uint32_t exfat_entry_create_timestamp(void) { return g_entry.create_timestamp; }
WASM_EXPORT uint32_t exfat_entry_modified_timestamp(void) { return g_entry.last_modified_timestamp; }
WASM_EXPORT uint32_t exfat_entry_accessed_timestamp(void) { return g_entry.last_accessed_timestamp; }

/* ---- Cluster-to-sector and FAT entry helpers ---- */

WASM_EXPORT uint64_t exfat_cluster_to_sector(uint32_t cluster) {
    uint64_t rel;
    if (!g_vbr.valid) {
        return 0u;
    }
    if (cluster < EXFAT_FIRST_DATA_CLUSTER
        || cluster - EXFAT_FIRST_DATA_CLUSTER >= g_vbr.cluster_count) {
        return 0u;
    }
    rel = (uint64_t)(cluster - EXFAT_FIRST_DATA_CLUSTER);
    return (uint64_t)g_vbr.cluster_heap_offset + (rel << g_vbr.sectors_per_cluster_shift);
}

WASM_EXPORT uint64_t exfat_cluster_to_byte_offset(uint32_t cluster) {
    uint64_t sec = exfat_cluster_to_sector(cluster);
    if (sec == 0u) {
        return 0u;
    }
    return sec << g_vbr.bytes_per_sector_shift;
}

WASM_EXPORT uint64_t exfat_fat_entry_byte_offset(uint32_t cluster) {
    if (!g_vbr.valid || cluster >= g_vbr.cluster_count + EXFAT_FIRST_DATA_CLUSTER) {
        return 0u;
    }
    return ((uint64_t)g_vbr.fat_offset << g_vbr.bytes_per_sector_shift)
         + ((uint64_t)cluster << 2);
}

WASM_EXPORT uint32_t exfat_read_fat_entry(const uint8_t *fat_buf,
                                          uint32_t fat_len,
                                          uint32_t cluster) {
    uint32_t off;
    if (fat_buf == NULL) {
        return EXFAT_FAT_BAD_CLUSTER;
    }
    if (cluster > (0xFFFFFFFFu / 4u)) {
        return EXFAT_FAT_BAD_CLUSTER;
    }
    off = cluster * 4u;
    if (off + 4u > fat_len) {
        return EXFAT_FAT_BAD_CLUSTER;
    }
    return rd_le32(fat_buf + off);
}

WASM_EXPORT uint32_t exfat_fat_is_free(uint32_t val) {
    return (val == EXFAT_FAT_FREE) ? 1u : 0u;
}

WASM_EXPORT uint32_t exfat_fat_is_bad(uint32_t val) {
    return (val == EXFAT_FAT_BAD_CLUSTER) ? 1u : 0u;
}

WASM_EXPORT uint32_t exfat_fat_is_eoc(uint32_t val) {
    return (val >= EXFAT_FAT_EOC_MIN) ? 1u : 0u;
}

WASM_EXPORT int32_t exfat_walk_cluster_chain(const uint8_t *fat_buf,
                                             uint32_t fat_len,
                                             uint32_t start_cluster,
                                             BYTE no_fat_chain,
                                             uint32_t contiguous_count,
                                             uint32_t max_clusters) {
    uint32_t count = 0u;
    uint32_t cur = start_cluster;
    uint32_t limit;

    g_last_count = 0u;
    if (!g_vbr.valid) {
        return EXFAT_ERR_UNINIT;
    }
    if (start_cluster < EXFAT_FIRST_DATA_CLUSTER
        || start_cluster - EXFAT_FIRST_DATA_CLUSTER >= g_vbr.cluster_count) {
        return EXFAT_ERR_BAD_CLUSTER;
    }

    limit = (max_clusters == 0u || max_clusters > EXFAT_CHAIN_MAX)
          ? EXFAT_CHAIN_MAX
          : max_clusters;

    if (no_fat_chain != 0u) {
        uint32_t n = contiguous_count;
        uint32_t i;
        if (n > limit) {
            return EXFAT_ERR_OVERFLOW;
        }
        if (n > g_vbr.cluster_count - (start_cluster - EXFAT_FIRST_DATA_CLUSTER)) {
            return EXFAT_ERR_BOUNDS;
        }
        for (i = 0u; i < n; i++) {
            g_chain[i] = start_cluster + i;
        }
        g_last_count = n;
        return (int32_t)n;
    }

    if (fat_buf == NULL) {
        return EXFAT_ERR_PARAM;
    }

    while (1) {
        uint32_t next;
        uint32_t i;

        if (count >= limit) {
            return EXFAT_ERR_OVERFLOW;
        }
        /* Loop detection against already visited clusters. */
        for (i = 0u; i < count; i++) {
            if (g_chain[i] == cur) {
                return EXFAT_ERR_LOOP;
            }
        }
        g_chain[count++] = cur;

        next = exfat_read_fat_entry(fat_buf, fat_len, cur);
        if (exfat_fat_is_eoc(next)) {
            break;
        }
        if (exfat_fat_is_bad(next) || exfat_fat_is_free(next)) {
            return EXFAT_ERR_BAD_CLUSTER;
        }
        if (next < EXFAT_FIRST_DATA_CLUSTER
            || next - EXFAT_FIRST_DATA_CLUSTER >= g_vbr.cluster_count) {
            return EXFAT_ERR_BOUNDS;
        }
        cur = next;
    }

    g_last_count = count;
    return (int32_t)count;
}

/* ---- Allocation bitmap helpers (bit 0 = cluster 2) ---- */

WASM_EXPORT void exfat_bitmap_reset(uint32_t byte_len) {
    if (byte_len > EXFAT_BITMAP_BUF_SIZE) {
        byte_len = EXFAT_BITMAP_BUF_SIZE;
    }
    wr_zero_u8(g_bitmap, byte_len);
}

WASM_EXPORT int32_t exfat_bitmap_get_buf(const uint8_t *bitmap,
                                         uint32_t bitmap_len,
                                         uint32_t cluster) {
    uint32_t bit;
    uint32_t byte_idx;
    if (bitmap == NULL || cluster < EXFAT_FIRST_DATA_CLUSTER) {
        return EXFAT_ERR_PARAM;
    }
    bit = cluster - EXFAT_FIRST_DATA_CLUSTER;
    byte_idx = bit >> 3;
    if (byte_idx >= bitmap_len) {
        return EXFAT_ERR_BOUNDS;
    }
    return ((bitmap[byte_idx] & (uint8_t)(1u << (bit & 7u))) != 0u) ? 1 : 0;
}

WASM_EXPORT int32_t exfat_bitmap_set_buf(uint8_t *bitmap,
                                         uint32_t bitmap_len,
                                         uint32_t cluster,
                                         BYTE allocated) {
    uint32_t bit;
    uint32_t byte_idx;
    uint8_t mask;
    if (bitmap == NULL || cluster < EXFAT_FIRST_DATA_CLUSTER) {
        return EXFAT_ERR_PARAM;
    }
    bit = cluster - EXFAT_FIRST_DATA_CLUSTER;
    byte_idx = bit >> 3;
    if (byte_idx >= bitmap_len) {
        return EXFAT_ERR_BOUNDS;
    }
    mask = (uint8_t)(1u << (bit & 7u));
    if (allocated != 0u) {
        bitmap[byte_idx] |= mask;
    } else {
        bitmap[byte_idx] &= (uint8_t)(~mask);
    }
    return EXFAT_OK;
}

WASM_EXPORT uint32_t exfat_bitmap_count_allocated(const uint8_t *bitmap,
                                                  uint32_t bitmap_len,
                                                  uint32_t cluster_count) {
    uint32_t used = 0u;
    uint32_t i;

    if (bitmap == NULL || cluster_count == 0u) {
        return 0u;
    }

    for (i = 0u; i < cluster_count; i++) {
        uint32_t byte_idx = i >> 3;
        if (byte_idx >= bitmap_len) {
            break;
        }
        if ((bitmap[byte_idx] & (uint8_t)(1u << (i & 7u))) != 0u) {
            used++;
        }
    }
    return used;
}

WASM_EXPORT int32_t exfat_bitmap_find_free(const uint8_t *bitmap,
                                           uint32_t bitmap_len,
                                           uint32_t cluster_count,
                                           uint32_t start_cluster) {
    uint32_t start_idx;
    uint32_t i;

    if (bitmap == NULL || cluster_count == 0u) {
        return EXFAT_ERR_PARAM;
    }
    if (start_cluster < EXFAT_FIRST_DATA_CLUSTER) {
        start_idx = 0u;
    } else {
        start_idx = start_cluster - EXFAT_FIRST_DATA_CLUSTER;
    }
    if (start_idx >= cluster_count) {
        return EXFAT_ERR_FULL;
    }

    for (i = start_idx; i < cluster_count; i++) {
        uint32_t byte_idx = i >> 3;
        if (byte_idx >= bitmap_len) {
            break;
        }
        if ((bitmap[byte_idx] & (uint8_t)(1u << (i & 7u))) == 0u) {
            return (int32_t)(i + EXFAT_FIRST_DATA_CLUSTER);
        }
    }
    return EXFAT_ERR_FULL;
}

WASM_EXPORT int32_t exfat_bitmap_alloc_internal(uint32_t cluster_count) {
    int32_t free_cl = exfat_bitmap_find_free(g_bitmap, EXFAT_BITMAP_BUF_SIZE,
                                             cluster_count, EXFAT_FIRST_DATA_CLUSTER);
    if (free_cl < 0) {
        return free_cl;
    }
    (void)exfat_bitmap_set_buf(g_bitmap, EXFAT_BITMAP_BUF_SIZE, (uint32_t)free_cl, 1u);
    return free_cl;
}

WASM_EXPORT int32_t exfat_bitmap_mark_internal(uint32_t cluster, BYTE allocated) {
    if (!g_vbr.valid) {
        return EXFAT_ERR_UNINIT;
    }
    if (cluster < EXFAT_FIRST_DATA_CLUSTER
        || cluster - EXFAT_FIRST_DATA_CLUSTER >= g_vbr.cluster_count) {
        return EXFAT_ERR_BOUNDS;
    }
    return exfat_bitmap_set_buf(g_bitmap, EXFAT_BITMAP_BUF_SIZE, cluster, allocated);
}

WASM_EXPORT int32_t exfat_bitmap_is_allocated_internal(uint32_t cluster) {
    if (!g_vbr.valid) {
        return EXFAT_ERR_UNINIT;
    }
    if (cluster < EXFAT_FIRST_DATA_CLUSTER
        || cluster - EXFAT_FIRST_DATA_CLUSTER >= g_vbr.cluster_count) {
        return EXFAT_ERR_BOUNDS;
    }
    return exfat_bitmap_get_buf(g_bitmap, EXFAT_BITMAP_BUF_SIZE, cluster);
}

WASM_EXPORT uint32_t exfat_bitmap_percent_in_use(const uint8_t *bitmap,
                                                 uint32_t bitmap_len,
                                                 uint32_t cluster_count) {
    uint32_t used;
    if (bitmap == NULL || cluster_count == 0u) {
        return 0u;
    }
    used = exfat_bitmap_count_allocated(bitmap, bitmap_len, cluster_count);
    return (uint32_t)(((uint64_t)used * 100u) / (uint64_t)cluster_count);
}
