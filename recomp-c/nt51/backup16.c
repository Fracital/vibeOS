/*
 * NT 5.1 (Windows XP SP1) DOS BACKUP core helpers
 * ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/backup/dirs, sources.inc, makefile.sub,
 *     usa/sources, usa/makefile.inc (MVDM bin86 build metadata; no .c/.asm
 *     sources ship in the NT 5.1 tree for backup).
 *   - base/mvdm/dos/v86/cmd/backup/usa/backup.exe (36092 bytes, MS Run-Time
 *     Library 1988, MS-DOS 3.3+/4.0+ BACKUP):
 *       Signature: "BACKUP  " (8 bytes, space-padded)
 *       Control/data names: CONTROL.xxx, BACKUP.xxx, BACKUPID.@@@
 *       Default log file: BACKUP.LOG
 *       Switches: /S, /M, /A, /F[:size], /D:date, /T:time,
 *                 /L[:[drive:][path]logfile], /?
 *       /F:size table strings in backup.exe:
 *         160 / 160K / 160KB
 *         180 / 180K / 180KB
 *         320 / 320K / 320KB
 *         360 / 360K / 360KB
 *         720 / 720K / 720KB
 *         1200 / 1200K / 1200KB
 *         1.2 / 1.2M / 1.2MB
 *         1440 / 1440K / 1440KB
 *         1.44 / 1.44M / 1.44MB
 *         2880 / 2880K / 2880KB
 *         2.88 / 2.88M / 2.88MB
 *
 * MS-DOS 3.3+ CONTROL.xxx binary layout:
 *   Disk Header (139 bytes):
 *     offset   0, len   1: header length (139 = 0x8B)
 *     offset   1, len   8: signature "BACKUP  "
 *     offset   9, len   1: disk sequence number (1..255)
 *     offset  10, len 128: reserved (zero-filled)
 *     offset 138, len   1: last disk flag (0xFF = last, 0x00 = more follow)
 *
 *   Directory Block (70 bytes):
 *     offset   0, len   1: header length (70 = 0x46)
 *     offset   1, len  63: directory path (ASCII, NUL-padded)
 *     offset  64, len   2: num_files (uint16 LE)
 *     offset  66, len   4: next_dir_off (uint32 LE; 0xFFFFFFFF = end of chain)
 *
 *   File Header (34 bytes):
 *     offset   0, len   1: header length (34 = 0x22)
 *     offset   1, len  12: filename (8.3 ASCII, NUL-padded)
 *     offset  13, len   1: flags (bit 0: complete, bit 1: extended)
 *     offset  14, len   4: total_size (uint32 LE)
 *     offset  18, len   2: part_seq (uint16 LE, 1-based)
 *     offset  20, len   4: part_offset (uint32 LE)
 *     offset  24, len   4: part_len (uint32 LE)
 *     offset  28, len   2: attrib (uint16 LE, DOS file attributes)
 *     offset  30, len   2: time (uint16 LE, DOS packed time)
 *     offset  32, len   2: date (uint16 LE, DOS packed date)
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* CONTROL.xxx record sizes */
#define BACKUP_DISK_HDR_LEN     139u
#define BACKUP_DISK_SIG_LEN     8u
#define BACKUP_DISK_RSVD_LEN    128u
#define BACKUP_DISK_LAST_FLAG   0xFFu
#define BACKUP_DISK_MORE_FLAG   0x00u

#define BACKUP_DIR_HDR_LEN      70u
#define BACKUP_DIR_PATH_LEN     63u
#define BACKUP_DIR_END_CHAIN    0xFFFFFFFFu

#define BACKUP_FILE_HDR_LEN     34u
#define BACKUP_FILE_NAME_LEN    12u

/* File header flags */
#define BACKUP_FH_FLAG_COMPLETE 0x01u
#define BACKUP_FH_FLAG_EXTENDED 0x02u
#define BACKUP_FH_FLAG_MASK     0x03u

/* Switch bitmask */
#define BACKUP_SW_SUBDIRS       0x0001u /* /S */
#define BACKUP_SW_MODIFIED      0x0002u /* /M */
#define BACKUP_SW_APPEND        0x0004u /* /A */
#define BACKUP_SW_FORMAT        0x0008u /* /F[:size] */
#define BACKUP_SW_DATE          0x0010u /* /D:date */
#define BACKUP_SW_TIME          0x0020u /* /T:time */
#define BACKUP_SW_LOG           0x0040u /* /L[:logfile] */
#define BACKUP_SW_HELP          0x0080u /* /? */

/* Error codes */
#define BACKUP_OK               0u
#define BACKUP_ERR_NULL         1u
#define BACKUP_ERR_TRUNCATED    2u
#define BACKUP_ERR_BAD_LEN      3u
#define BACKUP_ERR_BAD_SIG      4u
#define BACKUP_ERR_BAD_SEQ      5u
#define BACKUP_ERR_BAD_FLAG     6u
#define BACKUP_ERR_BAD_OFFSET   7u
#define BACKUP_ERR_BAD_SIZE     8u
#define BACKUP_ERR_BAD_SWITCH   9u
#define BACKUP_ERR_BAD_FORMAT   10u
#define BACKUP_ERR_BAD_DATE     11u
#define BACKUP_ERR_BAD_TIME     12u
#define BACKUP_ERR_BAD_LOG      13u
#define BACKUP_ERR_CONFLICT     14u
#define BACKUP_ERR_OVERFLOW     15u
#define BACKUP_ERR_BAD_INDEX    16u
#define BACKUP_ERR_CHAIN_CYCLE  17u

/* Shared scratch buffer for host I/O (static to stay off wasm32 stack) */
#define BACKUP_SCRATCH_SIZE     4096u
static uint8_t g_scratch[BACKUP_SCRATCH_SIZE];

/* Decoded Disk Header state */
static uint8_t g_disk_seq;
static uint8_t g_disk_last;

/* Decoded Directory Block state */
static uint8_t g_dir_path[BACKUP_DIR_PATH_LEN + 1u];
static uint32_t g_dir_num_files;
static uint32_t g_dir_next_off;

/* Decoded File Header state */
static uint8_t g_file_name[BACKUP_FILE_NAME_LEN + 1u];
static uint8_t g_file_flags;
static uint32_t g_file_total_size;
static uint32_t g_file_part_seq;
static uint32_t g_file_part_offset;
static uint32_t g_file_part_len;
static uint32_t g_file_attrib;
static uint32_t g_file_time;
static uint32_t g_file_date;

/* Switch parser state */
static uint32_t g_sw_flags;
static uint32_t g_sw_format_kb;
static uint32_t g_sw_dos_date;
static uint32_t g_sw_dos_time;
static uint8_t g_sw_log_path[128];

/* Multi-part split calculator state */
static uint32_t g_split_file_size;
static uint32_t g_split_first_free;
static uint32_t g_split_subseq_cap;
static uint32_t g_split_parts;
static uint32_t g_split_part_offset;
static uint32_t g_split_part_len;
static uint32_t g_split_part_seq;
static uint32_t g_split_part_last;

/* CONTROL.xxx stream walker state */
static uint32_t g_walk_disk_seq;
static uint32_t g_walk_disk_last;
static uint32_t g_walk_dir_count;
static uint32_t g_walk_file_count;
static uint32_t g_walk_total_bytes_lo;
static uint32_t g_walk_total_bytes_hi;
static uint32_t g_walk_bytes_consumed;
static uint32_t g_walk_err_offset;

/* Floppy capacity table matching backup.exe /F:size strings */
typedef struct {
    const char *token;
    uint32_t kb;
} floppy_entry_t;

static const floppy_entry_t g_floppy_table[] = {
    { "160",    160u },
    { "160K",   160u },
    { "160KB",  160u },
    { "180",    180u },
    { "180K",   180u },
    { "180KB",  180u },
    { "320",    320u },
    { "320K",   320u },
    { "320KB",  320u },
    { "360",    360u },
    { "360K",   360u },
    { "360KB",  360u },
    { "720",    720u },
    { "720K",   720u },
    { "720KB",  720u },
    { "1200",   1200u },
    { "1200K",  1200u },
    { "1200KB", 1200u },
    { "1.2",    1200u },
    { "1.2M",   1200u },
    { "1.2MB",  1200u },
    { "1440",   1440u },
    { "1440K",  1440u },
    { "1440KB", 1440u },
    { "1.44",   1440u },
    { "1.44M",  1440u },
    { "1.44MB", 1440u },
    { "2880",   2880u },
    { "2880K",  2880u },
    { "2880KB", 2880u },
    { "2.88",   2880u },
    { "2.88M",  2880u },
    { "2.88MB", 2880u },
    { 0, 0u }
};

/* Freestanding byte helpers (avoid clang emitting memcpy/memset calls) */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_le16(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_leap_year(uint32_t year) {
    if ((year % 400u) == 0u) {
        return 1u;
    }
    if ((year % 100u) == 0u) {
        return 0u;
    }
    return ((year % 4u) == 0u) ? 1u : 0u;
}

static uint32_t days_in_month(uint32_t year, uint32_t month) {
    switch (month) {
        case 1u: case 3u: case 5u: case 7u: case 8u: case 10u: case 12u:
            return 31u;
        case 4u: case 6u: case 9u: case 11u:
            return 30u;
        case 2u:
            return is_leap_year(year) ? 29u : 28u;
        default:
            return 0u;
    }
}

static uint32_t sig_matches_backup(const uint8_t *p) {
    static const uint8_t sig[BACKUP_DISK_SIG_LEN] = {
        'B', 'A', 'C', 'K', 'U', 'P', ' ', ' '
    };
    uint32_t i;
    for (i = 0u; i < BACKUP_DISK_SIG_LEN; i++) {
        if (p[i] != sig[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t token_eq_ci(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        uint8_t lc = (uint8_t)lit[i];
        if (lc == 0u) {
            return 0u;
        }
        if (ascii_upper(s[i]) != ascii_upper(lc)) {
            return 0u;
        }
    }
    return (lit[len] == '\0') ? 1u : 0u;
}

/* Scratch buffer accessors */
WASM_EXPORT uint8_t *backup16_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t backup16_scratch_size(void) {
    return BACKUP_SCRATCH_SIZE;
}

/* =========================================================================
 * Disk Header (139 bytes)
 * ========================================================================= */

WASM_EXPORT uint32_t backup16_encode_disk_header(
    uint8_t *out,
    uint32_t out_len,
    uint8_t disk_seq,
    uint8_t is_last
) {
    static const uint8_t sig[BACKUP_DISK_SIG_LEN] = {
        'B', 'A', 'C', 'K', 'U', 'P', ' ', ' '
    };
    if (out == 0) {
        return BACKUP_ERR_NULL;
    }
    if (out_len < BACKUP_DISK_HDR_LEN) {
        return BACKUP_ERR_TRUNCATED;
    }
    if (disk_seq == 0u) {
        return BACKUP_ERR_BAD_SEQ;
    }
    out[0] = (uint8_t)BACKUP_DISK_HDR_LEN;
    copy_bytes(out + 1u, sig, BACKUP_DISK_SIG_LEN);
    out[9] = disk_seq;
    zero_bytes(out + 10u, BACKUP_DISK_RSVD_LEN);
    out[138] = (is_last != 0u) ? (uint8_t)BACKUP_DISK_LAST_FLAG
                               : (uint8_t)BACKUP_DISK_MORE_FLAG;
    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_validate_disk_header(
    const uint8_t *buf,
    uint32_t len
) {
    if (buf == 0) {
        return BACKUP_ERR_NULL;
    }
    if (len < BACKUP_DISK_HDR_LEN) {
        return BACKUP_ERR_TRUNCATED;
    }
    if (buf[0] != BACKUP_DISK_HDR_LEN) {
        return BACKUP_ERR_BAD_LEN;
    }
    if (!sig_matches_backup(buf + 1u)) {
        return BACKUP_ERR_BAD_SIG;
    }
    if (buf[9] == 0u) {
        return BACKUP_ERR_BAD_SEQ;
    }
    if (buf[138] != BACKUP_DISK_MORE_FLAG && buf[138] != BACKUP_DISK_LAST_FLAG) {
        return BACKUP_ERR_BAD_FLAG;
    }
    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_decode_disk_header(
    const uint8_t *buf,
    uint32_t len
) {
    uint32_t rc = backup16_validate_disk_header(buf, len);
    if (rc != BACKUP_OK) {
        return rc;
    }
    g_disk_seq = buf[9];
    g_disk_last = (buf[138] == BACKUP_DISK_LAST_FLAG) ? 1u : 0u;
    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_get_disk_seq(void) {
    return (uint32_t)g_disk_seq;
}

WASM_EXPORT uint32_t backup16_get_disk_last(void) {
    return (uint32_t)g_disk_last;
}

/* =========================================================================
 * Directory Block (70 bytes)
 * ========================================================================= */

WASM_EXPORT uint32_t backup16_encode_dir_block(
    uint8_t *out,
    uint32_t out_len,
    const uint8_t *path,
    uint32_t path_len,
    uint32_t num_files,
    uint32_t next_dir_off
) {
    uint32_t copy_len;
    if (out == 0) {
        return BACKUP_ERR_NULL;
    }
    if (out_len < BACKUP_DIR_HDR_LEN) {
        return BACKUP_ERR_TRUNCATED;
    }
    if (path == 0 && path_len > 0u) {
        return BACKUP_ERR_NULL;
    }
    if (path_len > BACKUP_DIR_PATH_LEN) {
        return BACKUP_ERR_BAD_SIZE;
    }
    if (num_files > 0xFFFFu) {
        return BACKUP_ERR_BAD_SIZE;
    }
    out[0] = (uint8_t)BACKUP_DIR_HDR_LEN;
    zero_bytes(out + 1u, BACKUP_DIR_PATH_LEN);
    copy_len = path_len;
    if (copy_len > 0u) {
        copy_bytes(out + 1u, path, copy_len);
    }
    write_le16(out + 64u, num_files);
    write_le32(out + 66u, next_dir_off);
    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_validate_dir_block(
    const uint8_t *buf,
    uint32_t len
) {
    if (buf == 0) {
        return BACKUP_ERR_NULL;
    }
    if (len < BACKUP_DIR_HDR_LEN) {
        return BACKUP_ERR_TRUNCATED;
    }
    if (buf[0] != BACKUP_DIR_HDR_LEN) {
        return BACKUP_ERR_BAD_LEN;
    }
    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_decode_dir_block(
    const uint8_t *buf,
    uint32_t len
) {
    uint32_t rc = backup16_validate_dir_block(buf, len);
    uint32_t i;
    if (rc != BACKUP_OK) {
        return rc;
    }
    for (i = 0u; i < BACKUP_DIR_PATH_LEN; i++) {
        uint8_t c = buf[1u + i];
        g_dir_path[i] = c;
        if (c == 0u) {
            break;
        }
    }
    for (; i <= BACKUP_DIR_PATH_LEN; i++) {
        g_dir_path[i] = 0u;
    }
    g_dir_num_files = (uint32_t)read_le16(buf + 64u);
    g_dir_next_off = read_le32(buf + 66u);
    return BACKUP_OK;
}

WASM_EXPORT const uint8_t *backup16_get_dir_path(void) {
    return g_dir_path;
}

WASM_EXPORT uint32_t backup16_get_dir_num_files(void) {
    return g_dir_num_files;
}

WASM_EXPORT uint32_t backup16_get_dir_next_off(void) {
    return g_dir_next_off;
}

/* =========================================================================
 * File Header (34 bytes)
 * ========================================================================= */

WASM_EXPORT uint32_t backup16_encode_file_header(
    uint8_t *out,
    uint32_t out_len,
    const uint8_t *name,
    uint32_t name_len,
    uint8_t flags,
    uint32_t total_size,
    uint32_t part_seq,
    uint32_t part_offset,
    uint32_t part_len,
    uint32_t attrib,
    uint32_t dos_time,
    uint32_t dos_date
) {
    if (out == 0) {
        return BACKUP_ERR_NULL;
    }
    if (out_len < BACKUP_FILE_HDR_LEN) {
        return BACKUP_ERR_TRUNCATED;
    }
    if (name == 0 || name_len == 0u || name_len > BACKUP_FILE_NAME_LEN) {
        return BACKUP_ERR_BAD_SIZE;
    }
    if ((flags & ~BACKUP_FH_FLAG_MASK) != 0u) {
        return BACKUP_ERR_BAD_FLAG;
    }
    if (part_seq == 0u || part_seq > 0xFFFFu) {
        return BACKUP_ERR_BAD_SEQ;
    }
    if (part_offset > total_size || part_len > (total_size - part_offset)) {
        return BACKUP_ERR_BAD_SIZE;
    }
    if (attrib > 0xFFFFu || dos_time > 0xFFFFu || dos_date > 0xFFFFu) {
        return BACKUP_ERR_BAD_SIZE;
    }
    out[0] = (uint8_t)BACKUP_FILE_HDR_LEN;
    zero_bytes(out + 1u, BACKUP_FILE_NAME_LEN);
    copy_bytes(out + 1u, name, name_len);
    out[13] = flags;
    write_le32(out + 14u, total_size);
    write_le16(out + 18u, part_seq);
    write_le32(out + 20u, part_offset);
    write_le32(out + 24u, part_len);
    write_le16(out + 28u, attrib);
    write_le16(out + 30u, dos_time);
    write_le16(out + 32u, dos_date);
    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_validate_file_header(
    const uint8_t *buf,
    uint32_t len
) {
    uint8_t flags;
    uint32_t total_size;
    uint32_t part_seq;
    uint32_t part_offset;
    uint32_t part_len;

    if (buf == 0) {
        return BACKUP_ERR_NULL;
    }
    if (len < BACKUP_FILE_HDR_LEN) {
        return BACKUP_ERR_TRUNCATED;
    }
    if (buf[0] != BACKUP_FILE_HDR_LEN) {
        return BACKUP_ERR_BAD_LEN;
    }
    if (buf[1] == 0u) {
        return BACKUP_ERR_BAD_SIZE;
    }
    flags = buf[13];
    if ((flags & ~BACKUP_FH_FLAG_MASK) != 0u) {
        return BACKUP_ERR_BAD_FLAG;
    }
    total_size = read_le32(buf + 14u);
    part_seq = (uint32_t)read_le16(buf + 18u);
    part_offset = read_le32(buf + 20u);
    part_len = read_le32(buf + 24u);
    if (part_seq == 0u) {
        return BACKUP_ERR_BAD_SEQ;
    }
    if (part_offset > total_size || part_len > (total_size - part_offset)) {
        return BACKUP_ERR_BAD_SIZE;
    }
    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_decode_file_header(
    const uint8_t *buf,
    uint32_t len
) {
    uint32_t rc = backup16_validate_file_header(buf, len);
    uint32_t i;
    if (rc != BACKUP_OK) {
        return rc;
    }
    for (i = 0u; i < BACKUP_FILE_NAME_LEN; i++) {
        uint8_t c = buf[1u + i];
        g_file_name[i] = c;
        if (c == 0u) {
            break;
        }
    }
    for (; i <= BACKUP_FILE_NAME_LEN; i++) {
        g_file_name[i] = 0u;
    }
    g_file_flags = buf[13];
    g_file_total_size = read_le32(buf + 14u);
    g_file_part_seq = (uint32_t)read_le16(buf + 18u);
    g_file_part_offset = read_le32(buf + 20u);
    g_file_part_len = read_le32(buf + 24u);
    g_file_attrib = (uint32_t)read_le16(buf + 28u);
    g_file_time = (uint32_t)read_le16(buf + 30u);
    g_file_date = (uint32_t)read_le16(buf + 32u);
    return BACKUP_OK;
}

WASM_EXPORT const uint8_t *backup16_get_file_name(void) {
    return g_file_name;
}

WASM_EXPORT uint32_t backup16_get_file_flags(void) {
    return (uint32_t)g_file_flags;
}

WASM_EXPORT uint32_t backup16_get_file_total_size(void) {
    return g_file_total_size;
}

WASM_EXPORT uint32_t backup16_get_file_part_seq(void) {
    return g_file_part_seq;
}

WASM_EXPORT uint32_t backup16_get_file_part_offset(void) {
    return g_file_part_offset;
}

WASM_EXPORT uint32_t backup16_get_file_part_len(void) {
    return g_file_part_len;
}

WASM_EXPORT uint32_t backup16_get_file_attrib(void) {
    return g_file_attrib;
}

WASM_EXPORT uint32_t backup16_get_file_time(void) {
    return g_file_time;
}

WASM_EXPORT uint32_t backup16_get_file_date(void) {
    return g_file_date;
}

/* =========================================================================
 * Switch parser and validator
 * ========================================================================= */

static uint32_t parse_u32_range(
    const uint8_t *s,
    uint32_t len,
    uint32_t *pos,
    uint32_t min_digits,
    uint32_t max_digits,
    uint32_t *out_val
) {
    uint32_t v = 0u;
    uint32_t count = 0u;
    while (*pos < len && is_digit(s[*pos]) && count < max_digits) {
        v = v * 10u + (uint32_t)(s[*pos] - (uint8_t)'0');
        (*pos)++;
        count++;
    }
    if (count < min_digits) {
        return 0u;
    }
    *out_val = v;
    return 1u;
}

WASM_EXPORT uint32_t backup16_parse_floppy_size(
    const uint8_t *s,
    uint32_t len
) {
    uint32_t i;
    if (s == 0 || len == 0u) {
        return 0u;
    }
    for (i = 0u; g_floppy_table[i].token != 0; i++) {
        if (token_eq_ci(s, len, g_floppy_table[i].token)) {
            return g_floppy_table[i].kb;
        }
    }
    return 0u;
}

/* Parse date in MM-DD-YYYY, MM/DD/YYYY, MM-DD-YY, or MM/DD/YY format.
 * Returns packed DOS date (YYYYYYYMMMMDDDDD, year relative to 1980) or 0 on error.
 */
WASM_EXPORT uint32_t backup16_parse_dos_date(
    const uint8_t *s,
    uint32_t len
) {
    uint32_t pos = 0u;
    uint32_t mm = 0u;
    uint32_t dd = 0u;
    uint32_t yy = 0u;
    uint32_t year_start;
    uint32_t year_digits;
    uint8_t sep;

    if (s == 0 || len == 0u) {
        return 0u;
    }
    if (!parse_u32_range(s, len, &pos, 1u, 2u, &mm)) {
        return 0u;
    }
    if (pos >= len || (s[pos] != (uint8_t)'-' && s[pos] != (uint8_t)'/')) {
        return 0u;
    }
    sep = s[pos++];
    if (!parse_u32_range(s, len, &pos, 1u, 2u, &dd)) {
        return 0u;
    }
    if (pos >= len || s[pos] != sep) {
        return 0u;
    }
    pos++;
    year_start = pos;
    if (!parse_u32_range(s, len, &pos, 2u, 4u, &yy)) {
        return 0u;
    }
    year_digits = pos - year_start;
    if (pos != len) {
        return 0u;
    }
    if (year_digits == 2u) {
        yy = (yy >= 80u) ? (1900u + yy) : (2000u + yy);
    } else if (year_digits != 4u) {
        return 0u;
    }
    if (yy < 1980u || yy > 2107u) {
        return 0u;
    }
    if (mm < 1u || mm > 12u) {
        return 0u;
    }
    if (dd < 1u || dd > days_in_month(yy, mm)) {
        return 0u;
    }
    return ((yy - 1980u) << 9) | (mm << 5) | dd;
}

/* Parse time in HH:MM or HH:MM:SS (24-hour clock).
 * Returns packed DOS time (HHHHHMMMMMMSSSSS) or 0xFFFFFFFFu on error.
 * (0x0000 is valid for 00:00:00.)
 */
WASM_EXPORT uint32_t backup16_parse_dos_time(
    const uint8_t *s,
    uint32_t len
) {
    uint32_t pos = 0u;
    uint32_t hh = 0u;
    uint32_t mm = 0u;
    uint32_t ss = 0u;

    if (s == 0 || len == 0u) {
        return 0xFFFFFFFFu;
    }
    if (!parse_u32_range(s, len, &pos, 1u, 2u, &hh)) {
        return 0xFFFFFFFFu;
    }
    if (pos >= len || s[pos] != (uint8_t)':') {
        return 0xFFFFFFFFu;
    }
    pos++;
    if (!parse_u32_range(s, len, &pos, 1u, 2u, &mm)) {
        return 0xFFFFFFFFu;
    }
    if (pos < len) {
        if (s[pos] != (uint8_t)':') {
            return 0xFFFFFFFFu;
        }
        pos++;
        if (!parse_u32_range(s, len, &pos, 1u, 2u, &ss)) {
            return 0xFFFFFFFFu;
        }
    }
    if (pos != len) {
        return 0xFFFFFFFFu;
    }
    if (hh > 23u || mm > 59u || ss > 59u) {
        return 0xFFFFFFFFu;
    }
    return (hh << 11) | (mm << 5) | (ss >> 1);
}

WASM_EXPORT uint32_t backup16_parse_switches(
    const uint8_t *cmdline,
    uint32_t len
) {
    static const uint8_t default_log[11] = {
        '\\', 'B', 'A', 'C', 'K', 'U', 'P', '.', 'L', 'O', 'G'
    };
    uint32_t i = 0u;

    g_sw_flags = 0u;
    g_sw_format_kb = 0u;
    g_sw_dos_date = 0u;
    g_sw_dos_time = 0u;
    zero_bytes(g_sw_log_path, 128u);

    if (cmdline == 0 && len > 0u) {
        return BACKUP_ERR_NULL;
    }

    while (i < len) {
        uint8_t sw;
        uint32_t val_start;
        uint32_t val_len;
        uint32_t parsed;

        while (i < len && is_space(cmdline[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        if (cmdline[i] != (uint8_t)'/') {
            return BACKUP_ERR_BAD_SWITCH;
        }
        i++;
        if (i >= len) {
            return BACKUP_ERR_BAD_SWITCH;
        }
        sw = ascii_upper(cmdline[i]);
        i++;

        switch (sw) {
            case (uint8_t)'S':
                if ((g_sw_flags & BACKUP_SW_SUBDIRS) != 0u) {
                    return BACKUP_ERR_CONFLICT;
                }
                if (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                    return BACKUP_ERR_BAD_SWITCH;
                }
                g_sw_flags |= BACKUP_SW_SUBDIRS;
                break;

            case (uint8_t)'M':
                if ((g_sw_flags & BACKUP_SW_MODIFIED) != 0u) {
                    return BACKUP_ERR_CONFLICT;
                }
                if (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                    return BACKUP_ERR_BAD_SWITCH;
                }
                g_sw_flags |= BACKUP_SW_MODIFIED;
                break;

            case (uint8_t)'A':
                if ((g_sw_flags & BACKUP_SW_APPEND) != 0u) {
                    return BACKUP_ERR_CONFLICT;
                }
                if (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                    return BACKUP_ERR_BAD_SWITCH;
                }
                g_sw_flags |= BACKUP_SW_APPEND;
                break;

            case (uint8_t)'?':
                g_sw_flags |= BACKUP_SW_HELP;
                if (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                    return BACKUP_ERR_BAD_SWITCH;
                }
                break;

            case (uint8_t)'F':
                if ((g_sw_flags & BACKUP_SW_FORMAT) != 0u) {
                    return BACKUP_ERR_CONFLICT;
                }
                if (i < len && cmdline[i] == (uint8_t)':') {
                    i++;
                    val_start = i;
                    while (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                        i++;
                    }
                    val_len = i - val_start;
                    parsed = backup16_parse_floppy_size(cmdline + val_start, val_len);
                    if (parsed == 0u) {
                        return BACKUP_ERR_BAD_FORMAT;
                    }
                    g_sw_format_kb = parsed;
                } else if (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                    return BACKUP_ERR_BAD_SWITCH;
                }
                g_sw_flags |= BACKUP_SW_FORMAT;
                break;

            case (uint8_t)'D':
                if ((g_sw_flags & BACKUP_SW_DATE) != 0u) {
                    return BACKUP_ERR_CONFLICT;
                }
                if (i >= len || cmdline[i] != (uint8_t)':') {
                    return BACKUP_ERR_BAD_DATE;
                }
                i++;
                val_start = i;
                while (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                    i++;
                }
                val_len = i - val_start;
                parsed = backup16_parse_dos_date(cmdline + val_start, val_len);
                if (parsed == 0u) {
                    return BACKUP_ERR_BAD_DATE;
                }
                g_sw_dos_date = parsed;
                g_sw_flags |= BACKUP_SW_DATE;
                break;

            case (uint8_t)'T':
                if ((g_sw_flags & BACKUP_SW_TIME) != 0u) {
                    return BACKUP_ERR_CONFLICT;
                }
                if (i >= len || cmdline[i] != (uint8_t)':') {
                    return BACKUP_ERR_BAD_TIME;
                }
                i++;
                val_start = i;
                while (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                    i++;
                }
                val_len = i - val_start;
                parsed = backup16_parse_dos_time(cmdline + val_start, val_len);
                if (parsed == 0xFFFFFFFFu) {
                    return BACKUP_ERR_BAD_TIME;
                }
                g_sw_dos_time = parsed;
                g_sw_flags |= BACKUP_SW_TIME;
                break;

            case (uint8_t)'L':
                if ((g_sw_flags & BACKUP_SW_LOG) != 0u) {
                    return BACKUP_ERR_CONFLICT;
                }
                if (i < len && cmdline[i] == (uint8_t)':') {
                    i++;
                    val_start = i;
                    while (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                        i++;
                    }
                    val_len = i - val_start;
                    if (val_len == 0u || val_len > 127u) {
                        return BACKUP_ERR_BAD_LOG;
                    }
                    copy_bytes(g_sw_log_path, cmdline + val_start, val_len);
                    g_sw_log_path[val_len] = 0u;
                } else if (i < len && !is_space(cmdline[i]) && cmdline[i] != (uint8_t)'/') {
                    return BACKUP_ERR_BAD_SWITCH;
                } else {
                    copy_bytes(g_sw_log_path, default_log, 11u);
                    g_sw_log_path[11] = 0u;
                }
                g_sw_flags |= BACKUP_SW_LOG;
                break;

            default:
                return BACKUP_ERR_BAD_SWITCH;
        }
    }

    /* /T:time requires /D:date per backup.exe usage: [/D:date[/T:time]] */
    if ((g_sw_flags & BACKUP_SW_TIME) != 0u && (g_sw_flags & BACKUP_SW_DATE) == 0u) {
        return BACKUP_ERR_CONFLICT;
    }

    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_get_sw_flags(void) {
    return g_sw_flags;
}

WASM_EXPORT uint32_t backup16_get_sw_format_kb(void) {
    return g_sw_format_kb;
}

WASM_EXPORT uint32_t backup16_get_sw_dos_date(void) {
    return g_sw_dos_date;
}

WASM_EXPORT uint32_t backup16_get_sw_dos_time(void) {
    return g_sw_dos_time;
}

WASM_EXPORT const uint8_t *backup16_get_sw_log_path(void) {
    return g_sw_log_path;
}

/* =========================================================================
 * Multi-part split calculator
 * ========================================================================= */

/* Calculates how many diskettes are required to store file_size given
 * first_disk_free bytes left on the current diskette and subseq_disk_cap
 * usable bytes on each subsequent diskette.
 * Returns number of parts (>= 1), or 0 if continuation is required and
 * subseq_disk_cap == 0.
 */
WASM_EXPORT uint32_t backup16_calc_split(
    uint32_t file_size,
    uint32_t first_disk_free,
    uint32_t subseq_disk_cap
) {
    uint32_t remaining;
    uint32_t extra_parts;

    g_split_file_size = file_size;
    g_split_first_free = first_disk_free;
    g_split_subseq_cap = subseq_disk_cap;
    g_split_parts = 0u;
    g_split_part_offset = 0u;
    g_split_part_len = 0u;
    g_split_part_seq = 0u;
    g_split_part_last = 0u;

    /* 0-byte files occupy one complete record */
    if (file_size == 0u) {
        g_split_parts = 1u;
        return 1u;
    }

    if (first_disk_free >= file_size) {
        g_split_parts = 1u;
        return 1u;
    }

    if (subseq_disk_cap == 0u) {
        return 0u;
    }

    if (first_disk_free == 0u) {
        /* Nothing fits on current disk; spill entirely onto subsequent disks */
        extra_parts = (file_size - 1u) / subseq_disk_cap + 1u;
        g_split_parts = extra_parts;
        return extra_parts;
    }

    remaining = file_size - first_disk_free;
    extra_parts = (remaining - 1u) / subseq_disk_cap + 1u;
    if (extra_parts == 0xFFFFFFFFu) {
        return 0u;
    }
    g_split_parts = 1u + extra_parts;
    return g_split_parts;
}

WASM_EXPORT uint32_t backup16_get_split_part(uint32_t part_index) {
    uint32_t offset;
    uint32_t avail;
    uint32_t remaining;
    uint32_t len;

    if (g_split_parts == 0u || part_index >= g_split_parts) {
        return BACKUP_ERR_BAD_INDEX;
    }

    if (g_split_file_size == 0u) {
        g_split_part_offset = 0u;
        g_split_part_len = 0u;
        g_split_part_seq = 1u;
        g_split_part_last = 1u;
        return BACKUP_OK;
    }

    if (g_split_first_free == 0u) {
        offset = part_index * g_split_subseq_cap;
        avail = g_split_subseq_cap;
    } else if (part_index == 0u) {
        offset = 0u;
        avail = g_split_first_free;
    } else {
        offset = g_split_first_free + (part_index - 1u) * g_split_subseq_cap;
        avail = g_split_subseq_cap;
    }

    if (offset >= g_split_file_size) {
        return BACKUP_ERR_BAD_OFFSET;
    }
    remaining = g_split_file_size - offset;
    len = (remaining < avail) ? remaining : avail;

    g_split_part_offset = offset;
    g_split_part_len = len;
    g_split_part_seq = part_index + 1u;
    g_split_part_last = (part_index + 1u == g_split_parts) ? 1u : 0u;
    return BACKUP_OK;
}

WASM_EXPORT uint32_t backup16_get_split_part_offset(void) {
    return g_split_part_offset;
}

WASM_EXPORT uint32_t backup16_get_split_part_len(void) {
    return g_split_part_len;
}

WASM_EXPORT uint32_t backup16_get_split_part_seq(void) {
    return g_split_part_seq;
}

WASM_EXPORT uint32_t backup16_get_split_part_last(void) {
    return g_split_part_last;
}

/* =========================================================================
 * CONTROL.xxx stream walker
 * ========================================================================= */

WASM_EXPORT uint32_t backup16_walk_control(
    const uint8_t *buf,
    uint32_t buf_len
) {
    uint32_t rc;
    uint32_t pos;
    uint32_t max_end = 0u;

    g_walk_disk_seq = 0u;
    g_walk_disk_last = 0u;
    g_walk_dir_count = 0u;
    g_walk_file_count = 0u;
    g_walk_total_bytes_lo = 0u;
    g_walk_total_bytes_hi = 0u;
    g_walk_bytes_consumed = 0u;
    g_walk_err_offset = 0u;

    rc = backup16_validate_disk_header(buf, buf_len);
    if (rc != BACKUP_OK) {
        g_walk_err_offset = 0u;
        return rc;
    }

    g_walk_disk_seq = (uint32_t)buf[9];
    g_walk_disk_last = (buf[138] == BACKUP_DISK_LAST_FLAG) ? 1u : 0u;
    pos = BACKUP_DISK_HDR_LEN;
    max_end = pos;

    /* Empty disk with only a disk header is valid if buf_len == 139 */
    if (pos == buf_len) {
        g_walk_bytes_consumed = pos;
        return BACKUP_OK;
    }

    for (;;) {
        uint32_t dir_start = pos;
        uint32_t num_files;
        uint32_t next_off;
        uint32_t f;

        if (dir_start > buf_len || (buf_len - dir_start) < BACKUP_DIR_HDR_LEN) {
            g_walk_err_offset = dir_start;
            return BACKUP_ERR_TRUNCATED;
        }
        rc = backup16_validate_dir_block(buf + dir_start, buf_len - dir_start);
        if (rc != BACKUP_OK) {
            g_walk_err_offset = dir_start;
            return rc;
        }

        num_files = (uint32_t)read_le16(buf + dir_start + 64u);
        next_off = read_le32(buf + dir_start + 66u);
        pos = dir_start + BACKUP_DIR_HDR_LEN;
        g_walk_dir_count++;

        for (f = 0u; f < num_files; f++) {
            uint32_t part_len;
            uint32_t prev_lo;

            if (pos > buf_len || (buf_len - pos) < BACKUP_FILE_HDR_LEN) {
                g_walk_err_offset = pos;
                return BACKUP_ERR_TRUNCATED;
            }
            rc = backup16_validate_file_header(buf + pos, buf_len - pos);
            if (rc != BACKUP_OK) {
                g_walk_err_offset = pos;
                return rc;
            }
            part_len = read_le32(buf + pos + 24u);
            prev_lo = g_walk_total_bytes_lo;
            g_walk_total_bytes_lo += part_len;
            if (g_walk_total_bytes_lo < prev_lo) {
                g_walk_total_bytes_hi++;
            }
            g_walk_file_count++;
            pos += BACKUP_FILE_HDR_LEN;
        }

        if (pos > max_end) {
            max_end = pos;
        }

        if (next_off == BACKUP_DIR_END_CHAIN) {
            g_walk_bytes_consumed = max_end;
            return BACKUP_OK;
        }

        /* Enforce strictly forward chain offset to prevent loops */
        if (next_off <= dir_start || next_off < pos) {
            g_walk_err_offset = dir_start + 66u;
            return BACKUP_ERR_CHAIN_CYCLE;
        }
        if (next_off >= buf_len) {
            g_walk_err_offset = dir_start + 66u;
            return BACKUP_ERR_BAD_OFFSET;
        }
        pos = next_off;
    }
}

WASM_EXPORT uint32_t backup16_get_walk_disk_seq(void) {
    return g_walk_disk_seq;
}

WASM_EXPORT uint32_t backup16_get_walk_disk_last(void) {
    return g_walk_disk_last;
}

WASM_EXPORT uint32_t backup16_get_walk_dir_count(void) {
    return g_walk_dir_count;
}

WASM_EXPORT uint32_t backup16_get_walk_file_count(void) {
    return g_walk_file_count;
}

WASM_EXPORT uint32_t backup16_get_walk_total_bytes_lo(void) {
    return g_walk_total_bytes_lo;
}

WASM_EXPORT uint32_t backup16_get_walk_total_bytes_hi(void) {
    return g_walk_total_bytes_hi;
}

WASM_EXPORT uint32_t backup16_get_walk_bytes_consumed(void) {
    return g_walk_bytes_consumed;
}

WASM_EXPORT uint32_t backup16_get_walk_err_offset(void) {
    return g_walk_err_offset;
}
