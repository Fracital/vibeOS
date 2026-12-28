/*
 * Standalone freestanding C -> WASM port of NT 5.1 seclist.exe
 * ("Windows NT Fat sector list tool").
 *
 * NOTE: Despite the module name, NT 5.1 base/fs/utils/seclist/seclist.cxx
 * is a FAT sector list utility (not a security-descriptor list tool).
 * This port implements the real logic from seclist.cxx and ufat FAT helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/seclist/seclist.cxx
 *   base/fs/utils/seclist/seclist.rc
 *   base/fs/utils/ufat/inc/fat.hxx  (FirstDiskCluster, FAT::IsEndOfChain)
 *   base/fs/utils/ufat/src/fat.cxx  (_low_end_of_chain, _end_of_chain)
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from base/fs/utils/ufat/inc/fat.hxx and src/fat.cxx */
#define FIRST_DISK_CLUSTER          2u

#define FAT12_LOW_END_OF_CHAIN      0x00000FF8u
#define FAT12_END_OF_CHAIN          0x00000FFFu
#define FAT12_BAD_CLUSTER           0x00000FF7u

#define FAT16_LOW_END_OF_CHAIN      0x0000FFF8u
#define FAT16_END_OF_CHAIN          0x0000FFFFu
#define FAT16_BAD_CLUSTER           0x0000FFF7u

#define FAT32_LOW_END_OF_CHAIN      0x0FFFFFF8u
#define FAT32_END_OF_CHAIN          0x0FFFFFFFu
#define FAT32_BAD_CLUSTER           0x0FFFFFF7u
#define FAT32_ENTRY_MASK            0x0FFFFFFFu

/* FAT format identifiers */
#define FAT_BITS_12                 12u
#define FAT_BITS_16                 16u
#define FAT_BITS_32                 32u

/* Status codes matching seclist.cxx exit/result paths */
#define SECLIST_OK                  0u
#define SECLIST_ERR_USAGE           1u
#define SECLIST_ERR_NO_DRIVE        2u
#define SECLIST_ERR_BAD_PATH        3u
#define SECLIST_ERR_NTFS_UNSUP      4u
#define SECLIST_ERR_UNKNOWN_FS      5u
#define SECLIST_ERR_FILE_NOT_FOUND  6u
#define SECLIST_ERR_NOT_CONFIGURED  7u
#define SECLIST_ERR_BAD_CLUSTER     8u
#define SECLIST_ERR_CHAIN_LOOP      9u
#define SECLIST_ERR_OUTPUT_FULL     10u
#define SECLIST_ERR_BAD_GEOMETRY    11u

/* Filesystem types recognized by seclist.cxx main() */
#define SECLIST_FS_UNKNOWN          0u
#define SECLIST_FS_FAT              1u
#define SECLIST_FS_NTFS             2u

/* Stat IDs for seclist_get_stat */
#define STAT_RUNS                   0u
#define STAT_SECTORS_EMITTED        1u
#define STAT_CLUSTERS_WALKED        2u
#define STAT_FILES_NOT_FOUND        3u
#define STAT_ZERO_LENGTH_FILES      4u
#define STAT_NTFS_REJECTED          5u
#define STAT_CHAIN_LOOPS            6u
#define STAT_INVALID_CLUSTERS       7u

/* Static buffers (avoid blowing the 64 KiB wasm stack) */
#define INPUT_CAP                   1024u
#define OUTPUT_CAP                  16384u
#define FAT_BUF_CAP                 16384u
#define MAX_TRACKED_CLUSTERS        4096u
#define VISITED_BYTES               (MAX_TRACKED_CLUSTERS / 8u)
#define MAX_CHAIN_STEPS             4096u

static uint8_t g_input[INPUT_CAP];
static uint8_t g_output[OUTPUT_CAP];
static uint32_t g_output_len;

static uint8_t g_fat[FAT_BUF_CAP];
static uint32_t g_fat_bytes;
static uint32_t g_fat_bits;
static uint32_t g_sectors_per_cluster;
static uint32_t g_start_data_lbn;
static uint32_t g_num_entries;
static uint32_t g_configured;

static uint32_t g_hex_output;
static uint8_t g_drive_letter;
static uint32_t g_path_offset;
static uint32_t g_path_len;

static uint8_t g_visited[VISITED_BYTES];

static uint32_t g_stat_runs;
static uint32_t g_stat_sectors_emitted;
static uint32_t g_stat_clusters_walked;
static uint32_t g_stat_files_not_found;
static uint32_t g_stat_zero_length_files;
static uint32_t g_stat_ntfs_rejected;
static uint32_t g_stat_chain_loops;
static uint32_t g_stat_invalid_clusters;

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint8_t to_upper(uint8_t c) {
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(c - ('a' - 'A'));
    }
    return c;
}

static uint32_t is_alpha(uint8_t c) {
    uint8_t u = to_upper(c);
    return (u >= 'A' && u <= 'Z') ? 1u : 0u;
}

static void out_clear(void) {
    g_output_len = 0u;
    g_output[0] = 0u;
}

static uint32_t out_putc(uint8_t c) {
    if (g_output_len + 1u >= OUTPUT_CAP) {
        return 0u;
    }
    g_output[g_output_len] = c;
    g_output_len++;
    g_output[g_output_len] = 0u;
    return 1u;
}

static uint32_t out_puts(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        if (!out_putc((uint8_t)s[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static uint32_t out_dec(uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        return out_putc('0');
    }
    while (val > 0u && n < 12u) {
        tmp[n] = (uint8_t)('0' + (val % 10u));
        val = val / 10u;
        n++;
    }
    while (n > 0u) {
        n--;
        if (!out_putc(tmp[n])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t out_hex(uint32_t val) {
    static const char hex_digits[] = "0123456789abcdef";
    uint8_t tmp[8];
    uint32_t n = 0u;
    if (!out_puts("0x")) {
        return 0u;
    }
    if (val == 0u) {
        return out_putc('0');
    }
    while (val > 0u && n < 8u) {
        tmp[n] = (uint8_t)hex_digits[val & 0xFu];
        val = val >> 4u;
        n++;
    }
    while (n > 0u) {
        n--;
        if (!out_putc(tmp[n])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t str_ieq_lit(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (i < len && lit[i] != '\0') {
        if (to_upper(buf[i]) != to_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static uint32_t low_end_of_chain(uint32_t fat_bits) {
    if (fat_bits == FAT_BITS_12) {
        return FAT12_LOW_END_OF_CHAIN;
    }
    if (fat_bits == FAT_BITS_16) {
        return FAT16_LOW_END_OF_CHAIN;
    }
    if (fat_bits == FAT_BITS_32) {
        return FAT32_LOW_END_OF_CHAIN;
    }
    return 0u;
}

static uint32_t is_bad_cluster(uint32_t fat_bits, uint32_t val) {
    if (fat_bits == FAT_BITS_12) {
        return (val == FAT12_BAD_CLUSTER) ? 1u : 0u;
    }
    if (fat_bits == FAT_BITS_16) {
        return (val == FAT16_BAD_CLUSTER) ? 1u : 0u;
    }
    if (fat_bits == FAT_BITS_32) {
        return ((val & FAT32_ENTRY_MASK) == FAT32_BAD_CLUSTER) ? 1u : 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t seclist_version(void) {
    /* NT 5.1 XPSP1 seclist.exe */
    return 0x05010001u;
}

WASM_EXPORT void seclist_reset(void) {
    out_clear();
    g_fat_bytes = 0u;
    g_fat_bits = 0u;
    g_sectors_per_cluster = 0u;
    g_start_data_lbn = 0u;
    g_num_entries = 0u;
    g_configured = 0u;
    g_hex_output = 0u;
    g_drive_letter = 0u;
    g_path_offset = 0u;
    g_path_len = 0u;
    zero_bytes(g_visited, VISITED_BYTES);
    g_stat_runs = 0u;
    g_stat_sectors_emitted = 0u;
    g_stat_clusters_walked = 0u;
    g_stat_files_not_found = 0u;
    g_stat_zero_length_files = 0u;
    g_stat_ntfs_rejected = 0u;
    g_stat_chain_loops = 0u;
    g_stat_invalid_clusters = 0u;
}

WASM_EXPORT uint32_t seclist_get_input_ptr(void) {
    return (uint32_t)(&g_input[0]);
}

WASM_EXPORT uint32_t seclist_get_input_cap(void) {
    return INPUT_CAP;
}

WASM_EXPORT uint32_t seclist_get_output_ptr(void) {
    return (uint32_t)(&g_output[0]);
}

WASM_EXPORT uint32_t seclist_get_output_len(void) {
    return g_output_len;
}

WASM_EXPORT uint32_t seclist_get_output_cap(void) {
    return OUTPUT_CAP;
}

WASM_EXPORT uint32_t seclist_get_fat_ptr(void) {
    return (uint32_t)(&g_fat[0]);
}

WASM_EXPORT uint32_t seclist_get_fat_cap(void) {
    return FAT_BUF_CAP;
}

WASM_EXPORT uint32_t seclist_get_hex_output(void) {
    return g_hex_output;
}

WASM_EXPORT uint32_t seclist_get_drive_letter(void) {
    return (uint32_t)g_drive_letter;
}

WASM_EXPORT uint32_t seclist_get_path_offset(void) {
    return g_path_offset;
}

WASM_EXPORT uint32_t seclist_get_path_len(void) {
    return g_path_len;
}

/*
 * Parse command line matching seclist.cxx main(argc, argv):
 *   argv[0] = program name
 *   argv[1] = full-path (must contain a drive prefix like "C:\...")
 *   argv[2] = optional "-x" to enable HexOutput
 */
WASM_EXPORT uint32_t seclist_parse_args(uint32_t cmdline_len) {
    uint32_t pos = 0u;
    uint32_t arg_index = 0u;
    uint32_t arg1_start = 0u;
    uint32_t arg1_len = 0u;
    uint32_t arg2_start = 0u;
    uint32_t arg2_len = 0u;

    out_clear();
    g_hex_output = 0u;
    g_drive_letter = 0u;
    g_path_offset = 0u;
    g_path_len = 0u;

    if (cmdline_len > INPUT_CAP) {
        cmdline_len = INPUT_CAP;
    }

    while (pos < cmdline_len) {
        uint32_t start;
        uint32_t end;
        while (pos < cmdline_len && is_space(g_input[pos])) {
            pos++;
        }
        if (pos >= cmdline_len) {
            break;
        }
        start = pos;
        while (pos < cmdline_len && !is_space(g_input[pos])) {
            pos++;
        }
        end = pos;
        if (arg_index == 1u) {
            arg1_start = start;
            arg1_len = end - start;
        } else if (arg_index == 2u) {
            arg2_start = start;
            arg2_len = end - start;
        }
        arg_index++;
    }

    if (arg_index < 2u || arg1_len == 0u) {
        out_puts("usage: seclist full-path [-x]\n");
        return SECLIST_ERR_USAGE;
    }

    /* Match seclist.cxx: argv[2][0] == '-' && argv[2][1] == 'x' */
    if (arg_index >= 3u && arg2_len >= 2u &&
        g_input[arg2_start] == '-' && g_input[arg2_start + 1u] == 'x') {
        g_hex_output = 1u;
    }

    if (arg1_len >= 512u) {
        out_puts("Unable to initialize path object.\n");
        return SECLIST_ERR_BAD_PATH;
    }

    /* Require DOS drive prefix matching Path.QueryDevice() in seclist.cxx */
    if (arg1_len < 2u || !is_alpha(g_input[arg1_start]) ||
        g_input[arg1_start + 1u] != ':') {
        out_puts("Cannot get drive from path.\n");
        return SECLIST_ERR_NO_DRIVE;
    }

    g_drive_letter = to_upper(g_input[arg1_start]);
    g_path_offset = arg1_start;
    g_path_len = arg1_len;
    return SECLIST_OK;
}

/*
 * Check filesystem name matching FsName.Stricmp checks in seclist.cxx main().
 */
WASM_EXPORT uint32_t seclist_check_fs(uint32_t fs_name_len) {
    out_clear();
    if (fs_name_len > INPUT_CAP) {
        fs_name_len = INPUT_CAP;
    }
    if (str_ieq_lit(g_input, fs_name_len, "FAT")) {
        return SECLIST_FS_FAT;
    }
    if (str_ieq_lit(g_input, fs_name_len, "NTFS")) {
        g_stat_ntfs_rejected++;
        out_puts("NTFS is not supported.\n");
        return SECLIST_FS_NTFS;
    }
    return SECLIST_FS_UNKNOWN;
}

/*
 * Configure FAT table geometry and bounds for subsequent queries and walks.
 */
WASM_EXPORT uint32_t seclist_configure_fat(
    uint32_t fat_bits,
    uint32_t sectors_per_cluster,
    uint32_t start_data_lbn,
    uint32_t num_entries,
    uint32_t fat_bytes
) {
    uint32_t required_bytes;

    if (fat_bits != FAT_BITS_12 && fat_bits != FAT_BITS_16 && fat_bits != FAT_BITS_32) {
        return SECLIST_ERR_BAD_GEOMETRY;
    }
    if (sectors_per_cluster == 0u || sectors_per_cluster > 128u) {
        return SECLIST_ERR_BAD_GEOMETRY;
    }
    if (num_entries <= FIRST_DISK_CLUSTER || fat_bytes > FAT_BUF_CAP) {
        return SECLIST_ERR_BAD_GEOMETRY;
    }

    if (fat_bits == FAT_BITS_12) {
        required_bytes = (num_entries * 3u + 1u) / 2u;
    } else if (fat_bits == FAT_BITS_16) {
        required_bytes = num_entries * 2u;
    } else {
        required_bytes = num_entries * 4u;
    }
    if (fat_bytes < required_bytes) {
        return SECLIST_ERR_BAD_GEOMETRY;
    }

    g_fat_bits = fat_bits;
    g_sectors_per_cluster = sectors_per_cluster;
    g_start_data_lbn = start_data_lbn;
    g_num_entries = num_entries;
    g_fat_bytes = fat_bytes;
    g_configured = 1u;
    return SECLIST_OK;
}

/*
 * FAT::IsEndOfChain from base/fs/utils/ufat/inc/fat.hxx.
 */
WASM_EXPORT uint32_t seclist_is_end_of_chain(uint32_t fat_bits, uint32_t cluster) {
    uint32_t low = low_end_of_chain(fat_bits);
    if (low == 0u) {
        return 0u;
    }
    if (fat_bits == FAT_BITS_32) {
        cluster = cluster & FAT32_ENTRY_MASK;
    }
    return (cluster >= low) ? 1u : 0u;
}

/*
 * Query a FAT12/FAT16/FAT32 table entry from the static g_fat buffer.
 */
WASM_EXPORT uint32_t seclist_query_entry(uint32_t cluster) {
    if (!g_configured || cluster >= g_num_entries) {
        return 0u;
    }
    if (g_fat_bits == FAT_BITS_12) {
        uint32_t off = (cluster * 3u) / 2u;
        uint32_t raw;
        if (off + 1u >= g_fat_bytes) {
            return 0u;
        }
        raw = (uint32_t)g_fat[off] | ((uint32_t)g_fat[off + 1u] << 8u);
        if ((cluster & 1u) != 0u) {
            return (raw >> 4u) & 0x0FFFu;
        }
        return raw & 0x0FFFu;
    }
    if (g_fat_bits == FAT_BITS_16) {
        uint32_t off = cluster * 2u;
        if (off + 1u >= g_fat_bytes) {
            return 0u;
        }
        return (uint32_t)g_fat[off] | ((uint32_t)g_fat[off + 1u] << 8u);
    }
    if (g_fat_bits == FAT_BITS_32) {
        uint32_t off = cluster * 4u;
        uint32_t raw;
        if (off + 3u >= g_fat_bytes) {
            return 0u;
        }
        raw = (uint32_t)g_fat[off]
            | ((uint32_t)g_fat[off + 1u] << 8u)
            | ((uint32_t)g_fat[off + 2u] << 16u)
            | ((uint32_t)g_fat[off + 3u] << 24u);
        return raw & FAT32_ENTRY_MASK;
    }
    return 0u;
}

/*
 * Cluster-to-LBN formula from FatSecList in seclist.cxx:
 *   Sector = (Cluster - FirstDiskCluster) * SectorsPerCluster + StartDataLbn
 */
WASM_EXPORT uint32_t seclist_cluster_to_lbn(
    uint32_t cluster,
    uint32_t sectors_per_cluster,
    uint32_t start_data_lbn
) {
    if (cluster < FIRST_DISK_CLUSTER) {
        return 0u;
    }
    return (cluster - FIRST_DISK_CLUSTER) * sectors_per_cluster + start_data_lbn;
}

/*
 * Walk a FAT cluster chain and emit sector numbers matching FatSecList()
 * in base/fs/utils/seclist/seclist.cxx.
 */
WASM_EXPORT uint32_t seclist_walk_chain(uint32_t start_cluster, uint32_t hex_output) {
    uint32_t cluster = start_cluster;
    uint32_t steps = 0u;

    out_clear();
    g_stat_runs++;

    if (!g_configured) {
        return SECLIST_ERR_NOT_CONFIGURED;
    }

    /* Match seclist.cxx: Cluster == 1 || Cluster == 0xFFFF -> File not found */
    if (cluster == 1u || cluster == FAT16_END_OF_CHAIN) {
        g_stat_files_not_found++;
        out_puts("File not found.\n");
        return SECLIST_ERR_FILE_NOT_FOUND;
    }

    /* Match seclist.cxx: Cluster == 0 -> Zero-length file */
    if (cluster == 0u) {
        g_stat_zero_length_files++;
        return SECLIST_OK;
    }

    zero_bytes(g_visited, VISITED_BYTES);

    while (1) {
        uint32_t sector;
        uint32_t i;
        uint32_t next;

        if (cluster < FIRST_DISK_CLUSTER || cluster >= g_num_entries) {
            g_stat_invalid_clusters++;
            return SECLIST_ERR_BAD_CLUSTER;
        }

        if (cluster < MAX_TRACKED_CLUSTERS) {
            uint32_t byte_idx = cluster >> 3u;
            uint8_t mask = (uint8_t)(1u << (cluster & 7u));
            if ((g_visited[byte_idx] & mask) != 0u) {
                g_stat_chain_loops++;
                return SECLIST_ERR_CHAIN_LOOP;
            }
            g_visited[byte_idx] = (uint8_t)(g_visited[byte_idx] | mask);
        }

        if (steps >= MAX_CHAIN_STEPS) {
            g_stat_chain_loops++;
            return SECLIST_ERR_CHAIN_LOOP;
        }
        steps++;
        g_stat_clusters_walked++;

        sector = seclist_cluster_to_lbn(
            cluster, g_sectors_per_cluster, g_start_data_lbn
        );

        for (i = 0u; i < g_sectors_per_cluster; i++) {
            uint32_t ok;
            if (hex_output != 0u) {
                ok = out_hex(sector + i);
            } else {
                ok = out_dec(sector + i);
            }
            if (!ok || !out_putc('\n')) {
                return SECLIST_ERR_OUTPUT_FULL;
            }
            g_stat_sectors_emitted++;
        }

        next = seclist_query_entry(cluster);
        if (seclist_is_end_of_chain(g_fat_bits, next)) {
            break;
        }
        if (is_bad_cluster(g_fat_bits, next) || next < FIRST_DISK_CLUSTER) {
            g_stat_invalid_clusters++;
            return SECLIST_ERR_BAD_CLUSTER;
        }
        cluster = next;
    }

    return SECLIST_OK;
}

WASM_EXPORT uint32_t seclist_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case STAT_RUNS:
            return g_stat_runs;
        case STAT_SECTORS_EMITTED:
            return g_stat_sectors_emitted;
        case STAT_CLUSTERS_WALKED:
            return g_stat_clusters_walked;
        case STAT_FILES_NOT_FOUND:
            return g_stat_files_not_found;
        case STAT_ZERO_LENGTH_FILES:
            return g_stat_zero_length_files;
        case STAT_NTFS_REJECTED:
            return g_stat_ntfs_rejected;
        case STAT_CHAIN_LOOPS:
            return g_stat_chain_loops;
        case STAT_INVALID_CLUSTERS:
            return g_stat_invalid_clusters;
        default:
            return 0u;
    }
}
