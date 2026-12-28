/*
 * Standalone freestanding C -> WASM port of NT 5.1 diskedit.exe
 * FAT/NTFS disk structure inspector helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/diskedit/bootedit.hxx
 *   base/fs/utils/diskedit/bootedit.cxx
 *   base/fs/utils/diskedit/nbedit.cxx
 *   base/fs/utils/diskedit/attrio.hxx
 *   base/fs/utils/diskedit/attrio.cxx
 *   base/fs/utils/diskedit/chainio.hxx
 *   base/fs/utils/diskedit/chainio.cxx
 *   base/fs/utils/diskedit/secedit.cxx
 *   base/fs/utils/diskedit/io.hxx
 *   base/fs/utils/diskedit/diskedit.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Menu / command IDs from base/fs/utils/diskedit/diskedit.h */
#define IDM_ABOUT                   100u
#define IDM_OPEN                    200u
#define IDM_READ_SECTORS            300u
#define IDM_READ_FRS                400u
#define IDM_READ_ATTRIBUTE          450u
#define IDM_VIEW_BYTES              500u
#define IDM_VIEW_FRS                600u
#define IDM_EXIT                    700u
#define IDM_WRITE_IT                800u
#define IDM_READ_ROOT               900u
#define IDM_READ_CHAIN              1000u
#define IDM_READ_LOG_RECORD         1050u
#define IDM_VIEW_FAT_BOOT           1100u
#define IDM_VIEW_NTFS_BOOT          1200u
#define IDM_READ_PREVIOUS           1300u
#define IDM_READ_NEXT               1400u
#define IDM_READ_REMOVE             1500u
#define IDM_VIEW_LAST               1600u
#define IDM_CRACK_NTFS              1700u
#define IDM_CRACK_FAT               1800u
#define IDM_CRACK_LSN               1850u
#define IDM_CRACK_NEXT_LSN          1875u
#define IDM_VIEW_NTFS_INDEX         1900u
#define IDM_VIEW_NTFS_SECURITY_ID   1950u
#define IDM_VIEW_NTFS_SECURITY_HASH 1951u
#define IDM_VIEW_NTFS_SECURITY_STRM 1952u
#define IDM_BACKTRACK_FRS           2000u
#define IDM_RELOCATE_SECTORS        2100u
#define IDM_RELOCATE_FRS            2200u
#define IDM_RELOCATE_ROOT           2300u
#define IDM_RELOCATE_CHAIN          2400u
#define IDM_READ_FILE               2600u
#define IDM_RELOCATE_FILE           2700u
#define IDM_READ_CLUSTERS           2800u
#define IDM_RELOCATE_CLUSTERS       2900u
#define IDM_VIEW_PARTITION_TABLE    3000u
#define IDM_VIEW_GPT                3050u
#define IDM_VIEW_RESTART_AREA       3100u
#define IDM_VIEW_RECORD_PAGE        3200u
#define IDM_VIEW_LOG_RECORD         3300u
#define IDM_VIEW_SPLIT              3400u
#define IDM_VIEW_ATTR_LIST          3500u

/* Command / IO object classifications */
#define DISKEDIT_CMD_UNKNOWN        0u
#define DISKEDIT_CMD_IO_OBJECT      1u
#define DISKEDIT_CMD_EDIT_VIEW      2u
#define DISKEDIT_CMD_RELOCATE       3u
#define DISKEDIT_CMD_CRACK          4u
#define DISKEDIT_CMD_HISTORY        5u
#define DISKEDIT_CMD_CONTROL        6u

/* IO object kinds matching subclasses of IO_OBJECT (io.hxx) */
#define DISKEDIT_IO_NONE            0u
#define DISKEDIT_IO_SECTORS         1u
#define DISKEDIT_IO_FRS             2u
#define DISKEDIT_IO_ATTR            3u
#define DISKEDIT_IO_ROOT            4u
#define DISKEDIT_IO_CHAIN           5u
#define DISKEDIT_IO_LOG_RECORD      6u
#define DISKEDIT_IO_FILE            7u
#define DISKEDIT_IO_CLUSTERS        8u

/* Boot sector filesystem kinds (bootedit.cxx / nbedit.cxx) */
#define DISKEDIT_FS_UNKNOWN         0u
#define DISKEDIT_FS_FAT12           1u
#define DISKEDIT_FS_FAT16           2u
#define DISKEDIT_FS_FAT32           3u
#define DISKEDIT_FS_NTFS            4u

/* Minimum buffer length checked in DOS_BOOT_EDIT::Paint and NTFS_BOOT_EDIT::Paint */
#define DISKEDIT_BOOT_MIN_SIZE      128u
#define DISKEDIT_SECTOR_SIZE        512u
#define DISKEDIT_BOOT_SIG_OFFSET    510u
#define DISKEDIT_BOOT_SIG_LO        0x55u
#define DISKEDIT_BOOT_SIG_HI        0xAAu

/* BPB validation error flags */
#define BPB_ERR_TOO_SMALL           0x0001u
#define BPB_ERR_BAD_BYTES_PER_SEC   0x0002u
#define BPB_ERR_BAD_SEC_PER_CLUS    0x0004u
#define BPB_ERR_BAD_FATS            0x0008u
#define BPB_ERR_BAD_MEDIA           0x0010u
#define BPB_ERR_BAD_SIGNATURE       0x0020u
#define BPB_ERR_BAD_OEM             0x0040u
#define BPB_ERR_BAD_MFT_LCN         0x0080u

/* FAT type constants for CHAIN_IO cluster follower (chainio.cxx) */
#define FAT_TYPE_12                 12u
#define FAT_TYPE_16                 16u
#define FAT_TYPE_32                 32u

/* Cluster chain walk status codes */
#define CHAIN_OK_EOC                0u
#define CHAIN_ERR_INVALID_START     1u
#define CHAIN_ERR_FREE_CLUSTER      2u
#define CHAIN_ERR_BAD_CLUSTER       3u
#define CHAIN_ERR_LOOP_DETECTED     4u
#define CHAIN_ERR_MAX_STEPS         5u
#define CHAIN_ERR_OUT_OF_RANGE      6u
#define CHAIN_ERR_BAD_FAT_TYPE      7u

/* NTFS attribute type codes referenced in attrio.cxx ($ATTRIBUTE_LIST, $DATA, etc.) */
#define NTFS_ATTR_STANDARD_INFO     0x10u
#define NTFS_ATTR_ATTRIBUTE_LIST    0x20u
#define NTFS_ATTR_FILE_NAME         0x30u
#define NTFS_ATTR_OBJECT_ID         0x40u
#define NTFS_ATTR_SECURITY_DESC     0x50u
#define NTFS_ATTR_VOLUME_NAME       0x60u
#define NTFS_ATTR_VOLUME_INFO       0x70u
#define NTFS_ATTR_DATA              0x80u
#define NTFS_ATTR_INDEX_ROOT        0x90u
#define NTFS_ATTR_INDEX_ALLOCATION  0xA0u
#define NTFS_ATTR_BITMAP            0xB0u
#define NTFS_ATTR_REPARSE_POINT     0xC0u
#define NTFS_ATTR_EA_INFORMATION    0xD0u
#define NTFS_ATTR_EA                0xE0u
#define NTFS_ATTR_LOGGED_UTILITY    0x100u

/* ATTR_IO::Setup fallback clamp limit (4 * 1024 * 1024 bytes in attrio.cxx) */
#define ATTR_IO_REDUCED_MAX_BYTES   (4u * 1024u * 1024u)

/* Static buffer capacities (kept static to respect the 64 KiB wasm stack) */
#define INPUT_BUF_CAP               4096u
#define FAT_BUF_CAP                 16384u
#define OUTPUT_BUF_CAP              4096u
#define HEADER_BUF_CAP              96u
#define NAME_BUF_CAP                32u
#define CHAIN_VISITED_CLUSTERS      8192u
#define CHAIN_VISITED_BYTES         (CHAIN_VISITED_CLUSTERS / 8u)
#define CHAIN_LIST_CAP              1024u

/* Static working memory */
static uint8_t g_input_buf[INPUT_BUF_CAP];
static uint8_t g_fat_buf[FAT_BUF_CAP];
static uint8_t g_output_buf[OUTPUT_BUF_CAP];
static uint8_t g_header_buf[HEADER_BUF_CAP];
static uint8_t g_attr_name_buf[NAME_BUF_CAP];
static uint8_t g_visited_bits[CHAIN_VISITED_BYTES];
static uint32_t g_chain_clusters[CHAIN_LIST_CAP];

/* Decoded BPB / boot sector fields (bootedit.cxx / nbedit.cxx) */
static uint32_t g_boot_fs_type;
static uint32_t g_boot_err_flags;
static uint32_t g_boot_bytes_per_sector;
static uint32_t g_boot_sectors_per_cluster;
static uint32_t g_boot_reserved_sectors;
static uint32_t g_boot_fats;
static uint32_t g_boot_root_entries;
static uint32_t g_boot_small_sectors;
static uint32_t g_boot_media;
static uint32_t g_boot_sectors_per_fat;
static uint32_t g_boot_big_sectors_per_fat;
static uint32_t g_boot_sectors_per_track;
static uint32_t g_boot_heads;
static uint32_t g_boot_hidden_sectors;
static uint32_t g_boot_large_sectors;
static uint32_t g_boot_ext_flags;
static uint32_t g_boot_fs_version;
static uint32_t g_boot_root_dir_cluster;
static uint32_t g_boot_fs_info_sec;
static uint32_t g_boot_bkup_boot_sec;
static uint32_t g_boot_physical_drive;
static uint32_t g_boot_current_head;
static uint32_t g_boot_ext_sig;
static uint32_t g_boot_serial_lo;
static uint32_t g_boot_serial_hi;
static uint32_t g_boot_ntfs_sectors_lo;
static uint32_t g_boot_ntfs_sectors_hi;
static uint32_t g_boot_mft_lcn_lo;
static uint32_t g_boot_mft_lcn_hi;
static uint32_t g_boot_mft2_lcn_lo;
static uint32_t g_boot_mft2_lcn_hi;
static uint32_t g_boot_clus_per_frs;
static uint32_t g_boot_clus_per_idx;
static uint32_t g_boot_checksum;
static uint32_t g_boot_has_55aa;

/* Chain follower state */
static uint32_t g_chain_status;
static uint32_t g_chain_length;
static uint32_t g_chain_start;
static uint32_t g_chain_last;
static uint32_t g_chain_loop_at;
static uint32_t g_chain_byte_size;

/* ATTR_IO state */
static uint32_t g_attr_is_list_io;
static uint32_t g_attr_reduced;
static uint32_t g_attr_effective_len;

/* Output lengths */
static uint32_t g_output_len;
static uint32_t g_header_len;

/* Cumulative inspector stats */
static uint32_t g_stat_boot_decodes;
static uint32_t g_stat_boot_valid;
static uint32_t g_stat_boot_invalid;
static uint32_t g_stat_chain_walks;
static uint32_t g_stat_chain_loops;
static uint32_t g_stat_chain_bad_clusters;
static uint32_t g_stat_dump_lines;
static uint32_t g_stat_attr_queries;
static uint32_t g_stat_cmd_classified;

static uint32_t read_u16_le(const uint8_t *p, uint32_t off) {
    return (uint32_t)p[off] | ((uint32_t)p[off + 1u] << 8u);
}

static uint32_t read_u32_le(const uint8_t *p, uint32_t off) {
    return (uint32_t)p[off]
         | ((uint32_t)p[off + 1u] << 8u)
         | ((uint32_t)p[off + 2u] << 16u)
         | ((uint32_t)p[off + 3u] << 24u);
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t is_power_of_two(uint32_t v) {
    return (v != 0u) && ((v & (v - 1u)) == 0u);
}

static uint32_t is_valid_media_byte(uint32_t m) {
    return (m == 0xF0u) || (m >= 0xF8u && m <= 0xFFu);
}

static uint32_t is_ntfs_oem(const uint8_t *p) {
    return p[3] == 'N' && p[4] == 'T' && p[5] == 'F' && p[6] == 'S'
        && p[7] == ' ' && p[8] == ' ' && p[9] == ' ' && p[10] == ' ';
}

static uint8_t hex_digit(uint32_t v) {
    v &= 0xFu;
    return (v < 10u) ? (uint8_t)('0' + v) : (uint8_t)('A' + (v - 10u));
}

static uint32_t out_push_char(uint32_t pos, uint8_t ch) {
    if (pos < OUTPUT_BUF_CAP) {
        g_output_buf[pos] = ch;
        return pos + 1u;
    }
    return pos;
}

static uint32_t out_push_str(uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && pos < OUTPUT_BUF_CAP) {
        g_output_buf[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

static uint32_t out_push_bytes(uint32_t pos, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n && pos < OUTPUT_BUF_CAP; i++) {
        uint8_t c = src[i];
        g_output_buf[pos++] = (c >= 0x20u && c <= 0x7Eu) ? c : (uint8_t)'.';
    }
    return pos;
}

static uint32_t out_push_hex32(uint32_t pos, uint32_t v, uint32_t min_digits) {
    uint32_t started = 0u;
    uint32_t shift;
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        uint32_t digits_left = 8u - i;
        shift = (7u - i) * 4u;
        uint32_t nib = (v >> shift) & 0xFu;
        if (nib != 0u || started || digits_left <= min_digits) {
            started = 1u;
            pos = out_push_char(pos, hex_digit(nib));
        }
    }
    return pos;
}

static uint32_t out_push_hex_kv(uint32_t pos, const char *label, uint32_t val) {
    pos = out_push_str(pos, label);
    pos = out_push_hex32(pos, val, 1u);
    pos = out_push_char(pos, '\n');
    return pos;
}

static uint32_t hdr_push_char(uint32_t pos, uint8_t ch) {
    if (pos + 1u < HEADER_BUF_CAP) {
        g_header_buf[pos] = ch;
        return pos + 1u;
    }
    return pos;
}

static uint32_t hdr_push_str(uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && pos + 1u < HEADER_BUF_CAP) {
        g_header_buf[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

static uint32_t hdr_push_hex32(uint32_t pos, uint32_t v) {
    uint32_t started = 0u;
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        uint32_t nib = (v >> ((7u - i) * 4u)) & 0xFu;
        if (nib != 0u || started || i == 7u) {
            started = 1u;
            pos = hdr_push_char(pos, hex_digit(nib));
        }
    }
    return pos;
}

static void reset_boot_fields(void) {
    g_boot_fs_type = DISKEDIT_FS_UNKNOWN;
    g_boot_err_flags = 0u;
    g_boot_bytes_per_sector = 0u;
    g_boot_sectors_per_cluster = 0u;
    g_boot_reserved_sectors = 0u;
    g_boot_fats = 0u;
    g_boot_root_entries = 0u;
    g_boot_small_sectors = 0u;
    g_boot_media = 0u;
    g_boot_sectors_per_fat = 0u;
    g_boot_big_sectors_per_fat = 0u;
    g_boot_sectors_per_track = 0u;
    g_boot_heads = 0u;
    g_boot_hidden_sectors = 0u;
    g_boot_large_sectors = 0u;
    g_boot_ext_flags = 0u;
    g_boot_fs_version = 0u;
    g_boot_root_dir_cluster = 0u;
    g_boot_fs_info_sec = 0u;
    g_boot_bkup_boot_sec = 0u;
    g_boot_physical_drive = 0u;
    g_boot_current_head = 0u;
    g_boot_ext_sig = 0u;
    g_boot_serial_lo = 0u;
    g_boot_serial_hi = 0u;
    g_boot_ntfs_sectors_lo = 0u;
    g_boot_ntfs_sectors_hi = 0u;
    g_boot_mft_lcn_lo = 0u;
    g_boot_mft_lcn_hi = 0u;
    g_boot_mft2_lcn_lo = 0u;
    g_boot_mft2_lcn_hi = 0u;
    g_boot_clus_per_frs = 0u;
    g_boot_clus_per_idx = 0u;
    g_boot_checksum = 0u;
    g_boot_has_55aa = 0u;
}

/* Buffer accessors for host integration */
WASM_EXPORT uint32_t diskedit_input_ptr(void) {
    return (uint32_t)g_input_buf;
}

WASM_EXPORT uint32_t diskedit_input_cap(void) {
    return INPUT_BUF_CAP;
}

WASM_EXPORT uint32_t diskedit_fat_ptr(void) {
    return (uint32_t)g_fat_buf;
}

WASM_EXPORT uint32_t diskedit_fat_cap(void) {
    return FAT_BUF_CAP;
}

WASM_EXPORT uint32_t diskedit_output_ptr(void) {
    return (uint32_t)g_output_buf;
}

WASM_EXPORT uint32_t diskedit_output_len(void) {
    return g_output_len;
}

WASM_EXPORT uint32_t diskedit_header_ptr(void) {
    return (uint32_t)g_header_buf;
}

WASM_EXPORT uint32_t diskedit_header_len(void) {
    return g_header_len;
}

WASM_EXPORT uint32_t diskedit_attr_name_ptr(void) {
    return (uint32_t)g_attr_name_buf;
}

WASM_EXPORT uint32_t diskedit_attr_name_cap(void) {
    return NAME_BUF_CAP;
}

WASM_EXPORT uint32_t diskedit_chain_ptr(void) {
    return (uint32_t)g_chain_clusters;
}

WASM_EXPORT void diskedit_reset(void) {
    reset_boot_fields();
    g_chain_status = CHAIN_OK_EOC;
    g_chain_length = 0u;
    g_chain_start = 0u;
    g_chain_last = 0u;
    g_chain_loop_at = 0u;
    g_chain_byte_size = 0u;
    g_attr_is_list_io = 0u;
    g_attr_reduced = 0u;
    g_attr_effective_len = 0u;
    g_output_len = 0u;
    g_header_len = 0u;
    g_header_buf[0] = 0u;
    g_stat_boot_decodes = 0u;
    g_stat_boot_valid = 0u;
    g_stat_boot_invalid = 0u;
    g_stat_chain_walks = 0u;
    g_stat_chain_loops = 0u;
    g_stat_chain_bad_clusters = 0u;
    g_stat_dump_lines = 0u;
    g_stat_attr_queries = 0u;
    g_stat_cmd_classified = 0u;
}

/*
 * Decode a FAT12/16/32 or NTFS boot sector from g_input_buf[0..size).
 * Mirrors field layout and >= 128-byte guard from DOS_BOOT_EDIT::Paint
 * (bootedit.cxx) and NTFS_BOOT_EDIT::Paint (nbedit.cxx).
 * Returns error bitmask (0 means valid).
 */
WASM_EXPORT uint32_t diskedit_decode_boot(uint32_t size) {
    const uint8_t *p = g_input_buf;
    uint32_t err = 0u;
    uint32_t pos = 0u;
    uint32_t is_ntfs;

    g_stat_boot_decodes++;
    reset_boot_fields();
    g_output_len = 0u;

    if (size < DISKEDIT_BOOT_MIN_SIZE || size > INPUT_BUF_CAP) {
        g_boot_err_flags = BPB_ERR_TOO_SMALL;
        g_stat_boot_invalid++;
        return BPB_ERR_TOO_SMALL;
    }

    is_ntfs = is_ntfs_oem(p);

    /* Common packed BPB offsets (0x0B..0x23) */
    g_boot_bytes_per_sector = read_u16_le(p, 0x0Bu);
    g_boot_sectors_per_cluster = (uint32_t)p[0x0Du];
    g_boot_reserved_sectors = read_u16_le(p, 0x0Eu);
    g_boot_fats = (uint32_t)p[0x10u];
    g_boot_root_entries = read_u16_le(p, 0x11u);
    g_boot_small_sectors = read_u16_le(p, 0x13u);
    g_boot_media = (uint32_t)p[0x15u];
    g_boot_sectors_per_fat = read_u16_le(p, 0x16u);
    g_boot_sectors_per_track = read_u16_le(p, 0x18u);
    g_boot_heads = read_u16_le(p, 0x1Au);
    g_boot_hidden_sectors = read_u32_le(p, 0x1Cu);
    g_boot_large_sectors = read_u32_le(p, 0x20u);

    if (g_boot_bytes_per_sector < 512u ||
        g_boot_bytes_per_sector > 4096u ||
        !is_power_of_two(g_boot_bytes_per_sector)) {
        err |= BPB_ERR_BAD_BYTES_PER_SEC;
    }
    if (g_boot_sectors_per_cluster == 0u ||
        g_boot_sectors_per_cluster > 128u ||
        !is_power_of_two(g_boot_sectors_per_cluster)) {
        err |= BPB_ERR_BAD_SEC_PER_CLUS;
    }
    if (!is_valid_media_byte(g_boot_media)) {
        err |= BPB_ERR_BAD_MEDIA;
    }

    if (size >= DISKEDIT_SECTOR_SIZE) {
        if (p[DISKEDIT_BOOT_SIG_OFFSET] == DISKEDIT_BOOT_SIG_LO &&
            p[DISKEDIT_BOOT_SIG_OFFSET + 1u] == DISKEDIT_BOOT_SIG_HI) {
            g_boot_has_55aa = 1u;
        } else {
            err |= BPB_ERR_BAD_SIGNATURE;
        }
    }

    if (is_ntfs) {
        g_boot_fs_type = DISKEDIT_FS_NTFS;
        /* NTFS PACKED_BOOT_SECTOR extended fields (nbedit.cxx) */
        g_boot_physical_drive = (uint32_t)p[0x24u];
        g_boot_ntfs_sectors_lo = read_u32_le(p, 0x28u);
        g_boot_ntfs_sectors_hi = read_u32_le(p, 0x2Cu);
        g_boot_mft_lcn_lo = read_u32_le(p, 0x30u);
        g_boot_mft_lcn_hi = read_u32_le(p, 0x34u);
        g_boot_mft2_lcn_lo = read_u32_le(p, 0x38u);
        g_boot_mft2_lcn_hi = read_u32_le(p, 0x3Cu);
        g_boot_clus_per_frs = (uint32_t)p[0x40u];
        g_boot_clus_per_idx = (uint32_t)p[0x44u];
        g_boot_serial_lo = read_u32_le(p, 0x48u);
        g_boot_serial_hi = read_u32_le(p, 0x4Cu);
        g_boot_checksum = read_u32_le(p, 0x50u);

        if (g_boot_mft_lcn_lo == 0u && g_boot_mft_lcn_hi == 0u) {
            err |= BPB_ERR_BAD_MFT_LCN;
        }
    } else {
        if (g_boot_fats == 0u || g_boot_fats > 4u) {
            err |= BPB_ERR_BAD_FATS;
        }

        if (g_boot_sectors_per_fat == 0u) {
            /* FAT32 extended BPB fields (bootedit.cxx: !bios.Bpb.SectorsPerFat) */
            g_boot_fs_type = DISKEDIT_FS_FAT32;
            g_boot_big_sectors_per_fat = read_u32_le(p, 0x24u);
            g_boot_ext_flags = read_u16_le(p, 0x28u);
            g_boot_fs_version = read_u16_le(p, 0x2Au);
            g_boot_root_dir_cluster = read_u32_le(p, 0x2Cu);
            g_boot_fs_info_sec = read_u16_le(p, 0x30u);
            g_boot_bkup_boot_sec = read_u16_le(p, 0x32u);
            g_boot_physical_drive = (uint32_t)p[0x40u];
            g_boot_current_head = (uint32_t)p[0x41u];
            g_boot_ext_sig = (uint32_t)p[0x42u];
            g_boot_serial_lo = read_u32_le(p, 0x43u);
        } else {
            /* FAT12 vs FAT16 cluster count heuristic */
            uint32_t total_sec = g_boot_small_sectors != 0u
                ? g_boot_small_sectors : g_boot_large_sectors;
            uint32_t root_dir_sec = 0u;
            uint32_t data_sec = 0u;
            uint32_t clusters = 0u;
            if (g_boot_bytes_per_sector != 0u) {
                root_dir_sec = (g_boot_root_entries * 32u + g_boot_bytes_per_sector - 1u)
                             / g_boot_bytes_per_sector;
            }
            uint32_t meta_sec = g_boot_reserved_sectors
                              + g_boot_fats * g_boot_sectors_per_fat
                              + root_dir_sec;
            if (total_sec > meta_sec && g_boot_sectors_per_cluster != 0u) {
                data_sec = total_sec - meta_sec;
                clusters = data_sec / g_boot_sectors_per_cluster;
            }
            g_boot_fs_type = (clusters < 4085u) ? DISKEDIT_FS_FAT12 : DISKEDIT_FS_FAT16;
            g_boot_physical_drive = (uint32_t)p[0x24u];
            g_boot_current_head = (uint32_t)p[0x25u];
            g_boot_ext_sig = (uint32_t)p[0x26u];
            g_boot_serial_lo = read_u32_le(p, 0x27u);
        }
    }

    g_boot_err_flags = err;
    if (err == 0u) {
        g_stat_boot_valid++;
    } else {
        g_stat_boot_invalid++;
    }

    /* Format text lines matching bootedit.cxx / nbedit.cxx labels */
    pos = out_push_str(pos, "OEM String:                      ");
    pos = out_push_bytes(pos, &p[3], 8u);
    pos = out_push_char(pos, '\n');
    pos = out_push_hex_kv(pos, "Bytes per sector:                ", g_boot_bytes_per_sector);
    pos = out_push_hex_kv(pos, "Sectors per cluster:             ", g_boot_sectors_per_cluster);
    pos = out_push_hex_kv(pos, "Reserved Sectors:                ", g_boot_reserved_sectors);
    pos = out_push_hex_kv(pos, "Number of fats:                  ", g_boot_fats);
    pos = out_push_hex_kv(pos, "Root entries:                    ", g_boot_root_entries);
    pos = out_push_hex_kv(pos, "Small sector count:              ", g_boot_small_sectors);
    pos = out_push_hex_kv(pos, "Media byte:                      ", g_boot_media);
    pos = out_push_hex_kv(pos, "Sectors per fat:                 ", g_boot_sectors_per_fat);
    if (g_boot_fs_type == DISKEDIT_FS_FAT32) {
        pos = out_push_hex_kv(pos, "Large sectors per fat:           ", g_boot_big_sectors_per_fat);
    }
    pos = out_push_hex_kv(pos, "Sectors per track:               ", g_boot_sectors_per_track);
    pos = out_push_hex_kv(pos, "Number of heads:                 ", g_boot_heads);
    pos = out_push_hex_kv(pos, "Number of hidden sectors:        ", g_boot_hidden_sectors);
    pos = out_push_hex_kv(pos, "Large number of sectors:         ", g_boot_large_sectors);
    if (g_boot_fs_type == DISKEDIT_FS_FAT32) {
        pos = out_push_hex_kv(pos, "Extended flags:                  ", g_boot_ext_flags);
        pos = out_push_hex_kv(pos, "File system version:             ", g_boot_fs_version);
        pos = out_push_hex_kv(pos, "Root directory start cluster:    ", g_boot_root_dir_cluster);
        pos = out_push_hex_kv(pos, "File system info sector number:  ", g_boot_fs_info_sec);
        pos = out_push_hex_kv(pos, "Backup boot sector:              ", g_boot_bkup_boot_sec);
    } else if (g_boot_fs_type == DISKEDIT_FS_NTFS) {
        pos = out_push_hex_kv(pos, "NTFS number of sectors:          ", g_boot_ntfs_sectors_lo);
        pos = out_push_hex_kv(pos, "MFT starting cluster:            ", g_boot_mft_lcn_lo);
        pos = out_push_hex_kv(pos, "MFT mirror starting cluster:     ", g_boot_mft2_lcn_lo);
        pos = out_push_hex_kv(pos, "Clusters per file record:        ", g_boot_clus_per_frs);
        pos = out_push_hex_kv(pos, "Clusters per index block:        ", g_boot_clus_per_idx);
        pos = out_push_str(pos, "SerialNumber:                    ");
        pos = out_push_hex32(pos, g_boot_serial_hi, 8u);
        pos = out_push_hex32(pos, g_boot_serial_lo, 8u);
        pos = out_push_char(pos, '\n');
        pos = out_push_hex_kv(pos, "Checksum:                        ", g_boot_checksum);
    } else {
        pos = out_push_hex_kv(pos, "Physical drive:                  ", g_boot_physical_drive);
        pos = out_push_hex_kv(pos, "Current head:                    ", g_boot_current_head);
        pos = out_push_hex_kv(pos, "Extended boot signature:         ", g_boot_ext_sig);
        pos = out_push_hex_kv(pos, "Serial number:                   ", g_boot_serial_lo);
    }
    g_output_len = pos;
    return err;
}

WASM_EXPORT uint32_t diskedit_boot_field(uint32_t field_id) {
    switch (field_id) {
        case 0u:  return g_boot_fs_type;
        case 1u:  return g_boot_err_flags;
        case 2u:  return g_boot_bytes_per_sector;
        case 3u:  return g_boot_sectors_per_cluster;
        case 4u:  return g_boot_reserved_sectors;
        case 5u:  return g_boot_fats;
        case 6u:  return g_boot_root_entries;
        case 7u:  return g_boot_small_sectors;
        case 8u:  return g_boot_media;
        case 9u:  return g_boot_sectors_per_fat;
        case 10u: return g_boot_big_sectors_per_fat;
        case 11u: return g_boot_sectors_per_track;
        case 12u: return g_boot_heads;
        case 13u: return g_boot_hidden_sectors;
        case 14u: return g_boot_large_sectors;
        case 15u: return g_boot_root_dir_cluster;
        case 16u: return g_boot_fs_info_sec;
        case 17u: return g_boot_bkup_boot_sec;
        case 18u: return g_boot_physical_drive;
        case 19u: return g_boot_ext_sig;
        case 20u: return g_boot_serial_lo;
        case 21u: return g_boot_serial_hi;
        case 22u: return g_boot_ntfs_sectors_lo;
        case 23u: return g_boot_mft_lcn_lo;
        case 24u: return g_boot_mft2_lcn_lo;
        case 25u: return g_boot_clus_per_frs;
        case 26u: return g_boot_clus_per_idx;
        case 27u: return g_boot_checksum;
        case 28u: return g_boot_has_55aa;
        default:  return 0u;
    }
}

/* Read one FAT12/16/32 entry from g_fat_buf[0..fat_bytes). */
static uint32_t fat_read_entry(uint32_t fat_type, uint32_t fat_bytes,
                               uint32_t cluster, uint32_t *out_val) {
    if (fat_type == FAT_TYPE_12) {
        uint32_t off = cluster + (cluster >> 1u);
        uint32_t pair;
        if (off + 1u >= fat_bytes) {
            return 0u;
        }
        pair = (uint32_t)g_fat_buf[off] | ((uint32_t)g_fat_buf[off + 1u] << 8u);
        *out_val = (cluster & 1u) ? (pair >> 4u) : (pair & 0x0FFFu);
        return 1u;
    }
    if (fat_type == FAT_TYPE_16) {
        uint32_t off = cluster * 2u;
        if (off + 1u >= fat_bytes) {
            return 0u;
        }
        *out_val = read_u16_le(g_fat_buf, off);
        return 1u;
    }
    if (fat_type == FAT_TYPE_32) {
        uint32_t off = cluster * 4u;
        if (off + 3u >= fat_bytes) {
            return 0u;
        }
        *out_val = read_u32_le(g_fat_buf, off) & 0x0FFFFFFFu;
        return 1u;
    }
    return 0u;
}

/*
 * Follow a FAT cluster chain in g_fat_buf with loop guard and bounds check.
 * Mirrors CHAIN_IO::Setup byte-size and header computation (chainio.cxx):
 *   _buffer_size = sectors_per_cluster * bytes_per_sector * chain_length
 *   "DiskEdit - Starting Cluster 0x%X"
 * Returns CHAIN_* status code.
 */
WASM_EXPORT uint32_t diskedit_follow_chain(
    uint32_t fat_type,
    uint32_t fat_bytes,
    uint32_t start_cluster,
    uint32_t max_steps,
    uint32_t sectors_per_cluster,
    uint32_t bytes_per_sector
) {
    uint32_t cur;
    uint32_t steps = 0u;
    uint32_t hpos = 0u;

    g_stat_chain_walks++;
    g_chain_status = CHAIN_OK_EOC;
    g_chain_length = 0u;
    g_chain_start = start_cluster;
    g_chain_last = start_cluster;
    g_chain_loop_at = 0u;
    g_chain_byte_size = 0u;

    /* Format header matching chainio.cxx */
    hpos = hdr_push_str(hpos, "DiskEdit - Starting Cluster 0x");
    hpos = hdr_push_hex32(hpos, start_cluster);
    g_header_buf[hpos] = 0u;
    g_header_len = hpos;

    if (fat_type != FAT_TYPE_12 && fat_type != FAT_TYPE_16 && fat_type != FAT_TYPE_32) {
        g_chain_status = CHAIN_ERR_BAD_FAT_TYPE;
        return g_chain_status;
    }
    if (start_cluster < 2u || fat_bytes == 0u || fat_bytes > FAT_BUF_CAP) {
        g_chain_status = CHAIN_ERR_INVALID_START;
        return g_chain_status;
    }
    if (max_steps == 0u || max_steps > CHAIN_LIST_CAP) {
        max_steps = CHAIN_LIST_CAP;
    }

    zero_bytes(g_visited_bits, CHAIN_VISITED_BYTES);
    cur = start_cluster;

    while (steps < max_steps) {
        uint32_t next = 0u;

        if (cur < CHAIN_VISITED_CLUSTERS) {
            uint32_t byte_idx = cur >> 3u;
            uint8_t mask = (uint8_t)(1u << (cur & 7u));
            if ((g_visited_bits[byte_idx] & mask) != 0u) {
                g_chain_status = CHAIN_ERR_LOOP_DETECTED;
                g_chain_loop_at = cur;
                g_stat_chain_loops++;
                break;
            }
            g_visited_bits[byte_idx] |= mask;
        }

        g_chain_clusters[steps] = cur;
        g_chain_last = cur;
        steps++;

        if (!fat_read_entry(fat_type, fat_bytes, cur, &next)) {
            g_chain_status = CHAIN_ERR_OUT_OF_RANGE;
            break;
        }

        if (next == 0u) {
            g_chain_status = CHAIN_ERR_FREE_CLUSTER;
            break;
        }

        if (fat_type == FAT_TYPE_12) {
            if (next == 0xFF7u) {
                g_chain_status = CHAIN_ERR_BAD_CLUSTER;
                g_stat_chain_bad_clusters++;
                break;
            }
            if (next >= 0xFF8u) {
                g_chain_status = CHAIN_OK_EOC;
                break;
            }
        } else if (fat_type == FAT_TYPE_16) {
            if (next == 0xFFF7u) {
                g_chain_status = CHAIN_ERR_BAD_CLUSTER;
                g_stat_chain_bad_clusters++;
                break;
            }
            if (next >= 0xFFF8u) {
                g_chain_status = CHAIN_OK_EOC;
                break;
            }
        } else {
            if (next == 0x0FFFFFF7u) {
                g_chain_status = CHAIN_ERR_BAD_CLUSTER;
                g_stat_chain_bad_clusters++;
                break;
            }
            if (next >= 0x0FFFFFF8u) {
                g_chain_status = CHAIN_OK_EOC;
                break;
            }
        }

        if (next < 2u) {
            g_chain_status = CHAIN_ERR_OUT_OF_RANGE;
            break;
        }
        cur = next;
        if (steps == max_steps) {
            g_chain_status = CHAIN_ERR_MAX_STEPS;
        }
    }

    g_chain_length = steps;
    g_chain_byte_size = sectors_per_cluster * bytes_per_sector * steps;
    return g_chain_status;
}

WASM_EXPORT uint32_t diskedit_chain_info(uint32_t field_id) {
    switch (field_id) {
        case 0u: return g_chain_status;
        case 1u: return g_chain_length;
        case 2u: return g_chain_start;
        case 3u: return g_chain_last;
        case 4u: return g_chain_loop_at;
        case 5u: return g_chain_byte_size;
        default: return 0u;
    }
}

/*
 * Format hex/ASCII dump lines from g_input_buf[offset..offset + row_count*16).
 * Matches SECTOR_EDIT::Paint layout in base/fs/utils/diskedit/secedit.cxx:
 *   "0000  XX XX XX XX XX XX XX XX  XX XX XX XX XX XX XX XX  ................\n"
 * Returns number of bytes written to g_output_buf.
 */
WASM_EXPORT uint32_t diskedit_format_hex_dump(
    uint32_t buf_size,
    uint32_t start_offset,
    uint32_t row_count
) {
    uint32_t pos = 0u;
    uint32_t row;

    g_output_len = 0u;
    if (buf_size > INPUT_BUF_CAP) {
        buf_size = INPUT_BUF_CAP;
    }

    for (row = 0u; row < row_count; row++) {
        uint32_t off = start_offset + row * 16u;
        uint32_t j;
        if (off >= buf_size) {
            break;
        }
        if (pos + 74u > OUTPUT_BUF_CAP) {
            break;
        }

        pos = out_push_hex32(pos, off, 4u);
        pos = out_push_char(pos, ' ');
        pos = out_push_char(pos, ' ');

        for (j = 0u; j < 16u; j++) {
            if (j == 8u) {
                pos = out_push_char(pos, ' ');
            }
            if (off + j < buf_size) {
                uint8_t b = g_input_buf[off + j];
                pos = out_push_char(pos, hex_digit(b >> 4u));
                pos = out_push_char(pos, hex_digit(b));
            } else {
                pos = out_push_char(pos, ' ');
                pos = out_push_char(pos, ' ');
            }
            pos = out_push_char(pos, ' ');
        }

        pos = out_push_char(pos, ' ');

        for (j = 0u; j < 16u; j++) {
            if (off + j < buf_size) {
                uint8_t b = g_input_buf[off + j];
                pos = out_push_char(pos, (b >= 0x20u && b <= 0x7Eu) ? b : (uint8_t)'.');
            } else {
                pos = out_push_char(pos, ' ');
            }
        }

        pos = out_push_char(pos, '\n');
        g_stat_dump_lines++;
    }

    g_output_len = pos;
    return pos;
}

/*
 * Classify a menu/command ID from base/fs/utils/diskedit/diskedit.h.
 */
WASM_EXPORT uint32_t diskedit_classify_command(uint32_t cmd_id) {
    g_stat_cmd_classified++;
    switch (cmd_id) {
        case IDM_READ_SECTORS:
        case IDM_READ_FRS:
        case IDM_READ_ATTRIBUTE:
        case IDM_READ_ROOT:
        case IDM_READ_CHAIN:
        case IDM_READ_LOG_RECORD:
        case IDM_READ_FILE:
        case IDM_READ_CLUSTERS:
            return DISKEDIT_CMD_IO_OBJECT;

        case IDM_VIEW_BYTES:
        case IDM_VIEW_FRS:
        case IDM_VIEW_FAT_BOOT:
        case IDM_VIEW_NTFS_BOOT:
        case IDM_VIEW_NTFS_INDEX:
        case IDM_VIEW_NTFS_SECURITY_ID:
        case IDM_VIEW_NTFS_SECURITY_HASH:
        case IDM_VIEW_NTFS_SECURITY_STRM:
        case IDM_VIEW_PARTITION_TABLE:
        case IDM_VIEW_GPT:
        case IDM_VIEW_RESTART_AREA:
        case IDM_VIEW_RECORD_PAGE:
        case IDM_VIEW_LOG_RECORD:
        case IDM_VIEW_SPLIT:
        case IDM_VIEW_ATTR_LIST:
            return DISKEDIT_CMD_EDIT_VIEW;

        case IDM_RELOCATE_SECTORS:
        case IDM_RELOCATE_FRS:
        case IDM_RELOCATE_ROOT:
        case IDM_RELOCATE_CHAIN:
        case IDM_RELOCATE_FILE:
        case IDM_RELOCATE_CLUSTERS:
            return DISKEDIT_CMD_RELOCATE;

        case IDM_CRACK_NTFS:
        case IDM_CRACK_FAT:
        case IDM_CRACK_LSN:
        case IDM_CRACK_NEXT_LSN:
            return DISKEDIT_CMD_CRACK;

        case IDM_READ_PREVIOUS:
        case IDM_READ_NEXT:
        case IDM_READ_REMOVE:
        case IDM_VIEW_LAST:
        case IDM_BACKTRACK_FRS:
            return DISKEDIT_CMD_HISTORY;

        case IDM_ABOUT:
        case IDM_OPEN:
        case IDM_EXIT:
        case IDM_WRITE_IT:
            return DISKEDIT_CMD_CONTROL;

        default:
            return DISKEDIT_CMD_UNKNOWN;
    }
}

/* Map an IDM_READ_* command ID to its IO_OBJECT subclass kind (io.hxx). */
WASM_EXPORT uint32_t diskedit_io_kind(uint32_t cmd_id) {
    switch (cmd_id) {
        case IDM_READ_SECTORS:    return DISKEDIT_IO_SECTORS;
        case IDM_READ_FRS:        return DISKEDIT_IO_FRS;
        case IDM_READ_ATTRIBUTE:  return DISKEDIT_IO_ATTR;
        case IDM_READ_ROOT:       return DISKEDIT_IO_ROOT;
        case IDM_READ_CHAIN:      return DISKEDIT_IO_CHAIN;
        case IDM_READ_LOG_RECORD: return DISKEDIT_IO_LOG_RECORD;
        case IDM_READ_FILE:       return DISKEDIT_IO_FILE;
        case IDM_READ_CLUSTERS:   return DISKEDIT_IO_CLUSTERS;
        default:                  return DISKEDIT_IO_NONE;
    }
}

/*
 * Prepare ATTR_IO metadata and header text matching ATTR_IO::Setup (attrio.cxx).
 * Uses g_attr_name_buf[0..name_len) for the attribute name.
 * Sets is_list_io when attr_type == $ATTRIBUTE_LIST (0x20).
 * Clamps allocation length to 4 MiB when alloc_failed != 0.
 * Returns 1 if attr_type is a known NTFS attribute type, 0 otherwise.
 */
WASM_EXPORT uint32_t diskedit_prepare_attr_io(
    uint32_t file_number,
    uint32_t attr_type,
    uint32_t name_len,
    uint32_t length,
    uint32_t alloc_failed
) {
    const char *type_name = "$UNKNOWN";
    uint32_t known = 1u;
    uint32_t hpos = 0u;
    uint32_t opos = 0u;
    uint32_t i;

    g_stat_attr_queries++;
    if (name_len > NAME_BUF_CAP) {
        name_len = NAME_BUF_CAP;
    }

    switch (attr_type) {
        case NTFS_ATTR_STANDARD_INFO:    type_name = "$STANDARD_INFORMATION"; break;
        case NTFS_ATTR_ATTRIBUTE_LIST:   type_name = "$ATTRIBUTE_LIST"; break;
        case NTFS_ATTR_FILE_NAME:        type_name = "$FILE_NAME"; break;
        case NTFS_ATTR_OBJECT_ID:        type_name = "$OBJECT_ID"; break;
        case NTFS_ATTR_SECURITY_DESC:    type_name = "$SECURITY_DESCRIPTOR"; break;
        case NTFS_ATTR_VOLUME_NAME:      type_name = "$VOLUME_NAME"; break;
        case NTFS_ATTR_VOLUME_INFO:      type_name = "$VOLUME_INFORMATION"; break;
        case NTFS_ATTR_DATA:             type_name = "$DATA"; break;
        case NTFS_ATTR_INDEX_ROOT:       type_name = "$INDEX_ROOT"; break;
        case NTFS_ATTR_INDEX_ALLOCATION: type_name = "$INDEX_ALLOCATION"; break;
        case NTFS_ATTR_BITMAP:           type_name = "$BITMAP"; break;
        case NTFS_ATTR_REPARSE_POINT:    type_name = "$REPARSE_POINT"; break;
        case NTFS_ATTR_EA_INFORMATION:   type_name = "$EA_INFORMATION"; break;
        case NTFS_ATTR_EA:               type_name = "$EA"; break;
        case NTFS_ATTR_LOGGED_UTILITY:   type_name = "$LOGGED_UTILITY_STREAM"; break;
        default:                         known = 0u; break;
    }

    g_attr_is_list_io = (attr_type == NTFS_ATTR_ATTRIBUTE_LIST) ? 1u : 0u;
    if (alloc_failed != 0u) {
        g_attr_reduced = 1u;
        g_attr_effective_len = (length > ATTR_IO_REDUCED_MAX_BYTES)
            ? ATTR_IO_REDUCED_MAX_BYTES : length;
        hpos = hdr_push_str(hpos, "DiskEdit - Reduced Size Attribute ");
    } else {
        g_attr_reduced = 0u;
        g_attr_effective_len = length;
        hpos = hdr_push_str(hpos, "DiskEdit - Attribute ");
    }

    hpos = hdr_push_hex32(hpos, file_number);
    hpos = hdr_push_str(hpos, ", ");
    hpos = hdr_push_hex32(hpos, attr_type);
    hpos = hdr_push_str(hpos, ", \"");
    for (i = 0u; i < name_len; i++) {
        uint8_t c = g_attr_name_buf[i];
        if (c == 0u) {
            break;
        }
        hpos = hdr_push_char(hpos, (c >= 0x20u && c <= 0x7Eu) ? c : (uint8_t)'?');
    }
    hpos = hdr_push_str(hpos, "\" ");
    g_header_buf[hpos] = 0u;
    g_header_len = hpos;

    opos = out_push_str(opos, type_name);
    g_output_len = opos;
    return known;
}

WASM_EXPORT uint32_t diskedit_attr_info(uint32_t field_id) {
    switch (field_id) {
        case 0u: return g_attr_is_list_io;
        case 1u: return g_attr_reduced;
        case 2u: return g_attr_effective_len;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t diskedit_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case 0u: return g_stat_boot_decodes;
        case 1u: return g_stat_boot_valid;
        case 2u: return g_stat_boot_invalid;
        case 3u: return g_stat_chain_walks;
        case 4u: return g_stat_chain_loops;
        case 5u: return g_stat_chain_bad_clusters;
        case 6u: return g_stat_dump_lines;
        case 7u: return g_stat_attr_queries;
        case 8u: return g_stat_cmd_classified;
        default: return 0u;
    }
}
