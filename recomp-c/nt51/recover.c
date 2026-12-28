/*
 * Standalone freestanding C -> WASM port of NT 5.1 recover.exe
 * command-line parser, drive/filesystem validator, and sector-recovery tracker.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/recover/recover.cxx
 *   base/fs/utils/ulib/inc/ifsentry.hxx
 *   base/fs/utils/ifsutil/inc/drive.hxx
 *   base/fs/utils/ulib/src/rtmsg.mc
 *   base/fs/utils/ufat/src/entry.cxx
 *   base/fs/utils/untfs/src/entry.cxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* enum DRIVE_TYPE from base/fs/utils/ulib/inc/ifsentry.hxx and ifsutil/inc/drive.hxx */
#define RECOVER_DRIVE_UNKNOWN       0u
#define RECOVER_DRIVE_REMOVABLE     1u
#define RECOVER_DRIVE_FIXED         2u
#define RECOVER_DRIVE_REMOTE        3u
#define RECOVER_DRIVE_CDROM         4u
#define RECOVER_DRIVE_RAMDISK       5u

/* NTSTATUS checked in recover.cxx main() */
#define RECOVER_STATUS_SUCCESS          0x00000000u
#define RECOVER_STATUS_ACCESS_DENIED    0xC0000022u

/* Message IDs from base/fs/utils/ulib/src/rtmsg.mc */
#define MSG_NONE                    0u
#define MSG_BLANK_LINE              1049u
#define MSG_FMT_NO_MEMORY           2049u
#define MSG_FILE_SYSTEM_TYPE        3015u
#define MSG_FS_NOT_SUPPORTED        3018u
#define MSG_FS_NOT_DETERMINED       3019u
#define MSG_INVALID_PARAMETER       3026u
#define MSG_DASD_ACCESS_DENIED      3029u
#define MSG_RECOV_FILE_NOT_FOUND    15000u
#define MSG_RECOV_CANT_NETWORK      15004u
#define MSG_RECOV_BYTES_RECOVERED   15006u
#define MSG_RECOV_BEGIN             15007u
#define MSG_RECOV_CANT_READ_FAT     15008u
#define MSG_RECOV_CANT_WRITE_FAT    15009u
#define MSG_RECOV_INFO              15011u
#define MSG_RECOV_USAGE             15012u
#define MSG_RECOV_INFO2             15014u
#define MSG_RECOV_WRITE_ERROR       15017u
#define MSG_RECOV_INTERNAL_ERROR    15018u
#define MSG_RECOV_READ_ERROR        15019u
#define MSG_RECOV_NOT_SUPPORTED     15020u

/* Filesystem IDs for recover_run_preflight() */
#define RECOVER_FS_UNKNOWN          0u
#define RECOVER_FS_FAT              1u
#define RECOVER_FS_FAT32            2u
#define RECOVER_FS_NTFS             3u
#define RECOVER_FS_CDFS             4u
#define RECOVER_FS_UDF              5u
#define RECOVER_FS_OTHER            6u

/* Static buffer capacities (kept well under the 64 KiB wasm stack). */
#define RECOVER_INPUT_CAP           1024u
#define RECOVER_OUTPUT_CAP          1024u
#define RECOVER_PATH_CAP            260u
#define RECOVER_INVALID_CAP         128u
#define RECOVER_NTDRIVE_CAP         16u
#define RECOVER_LIBNAME_CAP         32u
#define RECOVER_BAD_RANGE_CAP       64u

static uint8_t g_input_buf[RECOVER_INPUT_CAP];
static uint8_t g_output_buf[RECOVER_OUTPUT_CAP];
static uint8_t g_path_buf[RECOVER_PATH_CAP];
static uint8_t g_invalid_buf[RECOVER_INVALID_CAP];
static uint8_t g_ntdrive_buf[RECOVER_NTDRIVE_CAP];
static uint8_t g_libname_buf[RECOVER_LIBNAME_CAP];

static uint32_t g_bad_range_start[RECOVER_BAD_RANGE_CAP];
static uint32_t g_bad_range_len[RECOVER_BAD_RANGE_CAP];
static uint32_t g_bad_range_count;

static uint32_t g_output_len;
static uint32_t g_path_len;
static uint32_t g_dirs_and_name_len;
static uint32_t g_invalid_len;
static uint32_t g_ntdrive_len;
static uint32_t g_libname_len;
static uint32_t g_drive_letter;
static uint32_t g_has_wildcard;
static uint32_t g_flag_help;
static uint32_t g_flag_path_set;
static uint32_t g_last_msg;
static uint32_t g_exit_code;

/* Sector-range recovery tracking state (32-bit saturating byte count). */
static uint32_t g_sec_start;
static uint32_t g_sec_count;
static uint32_t g_bytes_per_sector;
static uint32_t g_sec_scanned;
static uint32_t g_sec_good;
static uint32_t g_sec_bad;
static uint32_t g_write_errors;
static uint32_t g_bytes_recovered;

/* Manual byte loops avoid emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void zero_u32s(uint32_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_alpha_ascii(uint8_t c) {
    uint8_t u = to_upper_ascii(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t is_sep(uint8_t c) {
    /* recover.cxx: arglex.PutSeparators(" \t") */
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_slash(uint8_t c) {
    return (c == (uint8_t)'\\' || c == (uint8_t)'/') ? 1u : 0u;
}

static uint32_t append_cstr(uint8_t *dst, uint32_t cap, uint32_t pos, const char *s) {
    while (*s != '\0' && pos < cap) {
        dst[pos++] = (uint8_t)(*s);
        s++;
    }
    return pos;
}

static uint32_t append_u32_dec(uint8_t *dst, uint32_t cap, uint32_t pos, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0;
    if (val == 0) {
        if (pos < cap) {
            dst[pos++] = (uint8_t)'0';
        }
        return pos;
    }
    while (val > 0 && n < 12u) {
        uint32_t q = val / 10u;
        uint32_t r = val - q * 10u;
        tmp[n++] = (uint8_t)('0' + r);
        val = q;
    }
    while (n > 0 && pos < cap) {
        dst[pos++] = tmp[--n];
    }
    return pos;
}

static uint32_t str_eq_ci_range(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0;
    while (i < len && lit[i] != '\0') {
        if (to_upper_ascii(s[i]) != to_upper_ascii((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static void set_invalid_token(const uint8_t *tok, uint32_t len) {
    if (len >= RECOVER_INVALID_CAP) {
        len = RECOVER_INVALID_CAP - 1u;
    }
    zero_bytes(g_invalid_buf, RECOVER_INVALID_CAP);
    if (len > 0) {
        copy_bytes(g_invalid_buf, tok, len);
    }
    g_invalid_len = len;
}

static uint32_t build_nt_drive(uint32_t letter_ascii) {
    uint8_t u = to_upper_ascii((uint8_t)letter_ascii);
    zero_bytes(g_ntdrive_buf, RECOVER_NTDRIVE_CAP);
    if (!is_alpha_ascii(u)) {
        g_ntdrive_len = 0;
        return 0u;
    }
    /* Equivalent of IFS_SYSTEM::DosDriveNameToNtDriveName("X:", &ntdrive) */
    g_ntdrive_buf[0] = (uint8_t)'\\';
    g_ntdrive_buf[1] = (uint8_t)'?';
    g_ntdrive_buf[2] = (uint8_t)'?';
    g_ntdrive_buf[3] = (uint8_t)'\\';
    g_ntdrive_buf[4] = u;
    g_ntdrive_buf[5] = (uint8_t)':';
    g_ntdrive_len = 6u;
    return 6u;
}

static uint32_t is_supported_fs_name(const uint8_t *name, uint32_t len) {
    /* recover.cxx builds "U" + FsName and queries entry point "Recover". */
    if (str_eq_ci_range(name, len, "FAT")) {
        return 1u;
    }
    if (str_eq_ci_range(name, len, "FAT32")) {
        return 1u;
    }
    if (str_eq_ci_range(name, len, "NTFS")) {
        return 1u;
    }
    return 0u;
}

static void build_lib_name(const uint8_t *fs_name, uint32_t len) {
    uint32_t i;
    uint32_t out = 0;
    zero_bytes(g_libname_buf, RECOVER_LIBNAME_CAP);
    /* recover.cxx: LibraryName.Initialize("U"); LibraryName.Strcat(&FsName); */
    g_libname_buf[out++] = (uint8_t)'U';
    for (i = 0; i < len && out < RECOVER_LIBNAME_CAP - 1u; i++) {
        g_libname_buf[out++] = to_upper_ascii(fs_name[i]);
    }
    g_libname_len = out;
}

static void add_saturating_u32(uint32_t *acc, uint32_t delta) {
    uint32_t cur = *acc;
    if (0xFFFFFFFFu - cur < delta) {
        *acc = 0xFFFFFFFFu;
    } else {
        *acc = cur + delta;
    }
}

WASM_EXPORT void recover_reset(void) {
    zero_bytes(g_input_buf, RECOVER_INPUT_CAP);
    zero_bytes(g_output_buf, RECOVER_OUTPUT_CAP);
    zero_bytes(g_path_buf, RECOVER_PATH_CAP);
    zero_bytes(g_invalid_buf, RECOVER_INVALID_CAP);
    zero_bytes(g_ntdrive_buf, RECOVER_NTDRIVE_CAP);
    zero_bytes(g_libname_buf, RECOVER_LIBNAME_CAP);
    zero_u32s(g_bad_range_start, RECOVER_BAD_RANGE_CAP);
    zero_u32s(g_bad_range_len, RECOVER_BAD_RANGE_CAP);
    g_bad_range_count = 0;
    g_output_len = 0;
    g_path_len = 0;
    g_dirs_and_name_len = 0;
    g_invalid_len = 0;
    g_ntdrive_len = 0;
    g_libname_len = 0;
    g_drive_letter = 0;
    g_has_wildcard = 0;
    g_flag_help = 0;
    g_flag_path_set = 0;
    g_last_msg = MSG_NONE;
    g_exit_code = 0;
    g_sec_start = 0;
    g_sec_count = 0;
    g_bytes_per_sector = 512u;
    g_sec_scanned = 0;
    g_sec_good = 0;
    g_sec_bad = 0;
    g_write_errors = 0;
    g_bytes_recovered = 0;
}

WASM_EXPORT uint32_t recover_get_input_ptr(void) {
    return (uint32_t)(unsigned long)g_input_buf;
}

WASM_EXPORT uint32_t recover_get_input_cap(void) {
    return RECOVER_INPUT_CAP;
}

WASM_EXPORT uint32_t recover_get_output_ptr(void) {
    return (uint32_t)(unsigned long)g_output_buf;
}

WASM_EXPORT uint32_t recover_get_output_cap(void) {
    return RECOVER_OUTPUT_CAP;
}

WASM_EXPORT uint32_t recover_get_output_len(void) {
    return g_output_len;
}

WASM_EXPORT uint32_t recover_get_path_ptr(void) {
    return (uint32_t)(unsigned long)g_path_buf;
}

WASM_EXPORT uint32_t recover_get_path_len(void) {
    return g_path_len;
}

WASM_EXPORT uint32_t recover_get_invalid_ptr(void) {
    return (uint32_t)(unsigned long)g_invalid_buf;
}

WASM_EXPORT uint32_t recover_get_invalid_len(void) {
    return g_invalid_len;
}

WASM_EXPORT uint32_t recover_get_ntdrive_ptr(void) {
    return (uint32_t)(unsigned long)g_ntdrive_buf;
}

WASM_EXPORT uint32_t recover_get_ntdrive_len(void) {
    return g_ntdrive_len;
}

WASM_EXPORT uint32_t recover_get_libname_ptr(void) {
    return (uint32_t)(unsigned long)g_libname_buf;
}

WASM_EXPORT uint32_t recover_get_libname_len(void) {
    return g_libname_len;
}

WASM_EXPORT uint32_t recover_get_drive_letter(void) {
    return g_drive_letter;
}

WASM_EXPORT uint32_t recover_has_wildcard(void) {
    return g_has_wildcard;
}

WASM_EXPORT uint32_t recover_get_last_msg(void) {
    return g_last_msg;
}

WASM_EXPORT uint32_t recover_get_exit_code(void) {
    return g_exit_code;
}

WASM_EXPORT uint32_t recover_format_nt_drive(uint32_t drive_letter_ascii) {
    return build_nt_drive(drive_letter_ascii);
}

/*
 * Parse command line in g_input_buf[0..len] using recover.cxx rules:
 *   progname("*") [/?] [path_arg("*")]
 * Separators: " \t", quotes: '"', case-insensitive switches.
 * Returns 0 on success (valid command or /?), 1 on error.
 */
WASM_EXPORT uint32_t recover_parse_cmdline(uint32_t len) {
    uint32_t pos = 0;
    uint32_t arg_index = 0;
    uint8_t tok_buf[RECOVER_PATH_CAP];

    if (len > RECOVER_INPUT_CAP) {
        len = RECOVER_INPUT_CAP;
    }

    zero_bytes(g_path_buf, RECOVER_PATH_CAP);
    zero_bytes(g_invalid_buf, RECOVER_INVALID_CAP);
    zero_bytes(g_ntdrive_buf, RECOVER_NTDRIVE_CAP);
    g_path_len = 0;
    g_dirs_and_name_len = 0;
    g_invalid_len = 0;
    g_ntdrive_len = 0;
    g_drive_letter = 0;
    g_has_wildcard = 0;
    g_flag_help = 0;
    g_flag_path_set = 0;
    g_last_msg = MSG_NONE;
    g_exit_code = 0;

    while (pos < len) {
        uint32_t tok_len = 0;
        uint32_t in_quote = 0;

        while (pos < len && is_sep(g_input_buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }

        while (pos < len) {
            uint8_t c = g_input_buf[pos];
            if (c == (uint8_t)'"') {
                in_quote = in_quote ? 0u : 1u;
                pos++;
                continue;
            }
            if (!in_quote && is_sep(c)) {
                break;
            }
            if (tok_len < RECOVER_PATH_CAP - 1u) {
                tok_buf[tok_len++] = c;
            }
            pos++;
        }

        if (arg_index == 0) {
            /* progname wildcard argument */
            arg_index++;
            continue;
        }
        arg_index++;

        /* Check /? help flag before treating as path_arg. */
        if (tok_len == 2u && tok_buf[0] == (uint8_t)'/' && tok_buf[1] == (uint8_t)'?') {
            g_flag_help = 1u;
            continue;
        }

        /* Any other switch starting with '/' is invalid in recover.cxx. */
        if (tok_len >= 1u && tok_buf[0] == (uint8_t)'/') {
            set_invalid_token(tok_buf, tok_len);
            g_last_msg = MSG_INVALID_PARAMETER;
            g_exit_code = 1u;
            return 1u;
        }

        if (g_flag_path_set) {
            /* Extra positional argument: MSG_INVALID_PARAMETER */
            set_invalid_token(tok_buf, tok_len);
            g_last_msg = MSG_INVALID_PARAMETER;
            g_exit_code = 1u;
            return 1u;
        }

        copy_bytes(g_path_buf, tok_buf, tok_len);
        g_path_len = tok_len;
        g_flag_path_set = 1u;
    }

    if (g_flag_help) {
        g_last_msg = MSG_RECOV_USAGE;
        g_exit_code = 0;
        return 0;
    }

    if (!g_flag_path_set || g_path_len == 0) {
        g_last_msg = MSG_RECOV_USAGE;
        g_exit_code = 1u;
        return 1u;
    }

    /* Check for drive prefix "X:" and compute DirsAndName length. */
    {
        uint32_t offset = 0;
        uint32_t i;
        if (g_path_len >= 2u && is_alpha_ascii(g_path_buf[0]) && g_path_buf[1] == (uint8_t)':') {
            g_drive_letter = (uint32_t)to_upper_ascii(g_path_buf[0]);
            build_nt_drive(g_drive_letter);
            offset = 2u;
        }

        /* Count non-trailing-slash remainder for DirsAndName check. */
        if (offset < g_path_len) {
            uint32_t rem = g_path_len - offset;
            if (rem == 1u && is_slash(g_path_buf[offset])) {
                /* Bare root like "C:\" has no file name. */
                g_dirs_and_name_len = 0;
            } else {
                g_dirs_and_name_len = rem;
            }
        } else {
            /* Bare drive like "C:" has no file name. */
            g_dirs_and_name_len = 0;
        }

        for (i = offset; i < g_path_len; i++) {
            if (g_path_buf[i] == (uint8_t)'*' || g_path_buf[i] == (uint8_t)'?') {
                g_has_wildcard = 1u;
                break;
            }
        }
    }

    /* recover.cxx: if (!DirsAndName || DirsAndName->QueryChCount() == 0) -> MSG_RECOV_NOT_SUPPORTED */
    if (g_dirs_and_name_len == 0) {
        g_last_msg = MSG_RECOV_NOT_SUPPORTED;
        g_exit_code = 1u;
        return 1u;
    }

    g_last_msg = MSG_NONE;
    g_exit_code = 0;
    return 0;
}

/*
 * Validate drive type against DRIVE_TYPE enum from ifsentry.hxx.
 * recover.cxx rejects RemoteDrive with MSG_RECOV_CANT_NETWORK.
 */
WASM_EXPORT uint32_t recover_validate_drive_type(uint32_t drive_type) {
    if (drive_type == RECOVER_DRIVE_REMOTE) {
        g_last_msg = MSG_RECOV_CANT_NETWORK;
        g_exit_code = 1u;
        return 1u;
    }
    if (drive_type == RECOVER_DRIVE_UNKNOWN || drive_type > RECOVER_DRIVE_RAMDISK) {
        g_last_msg = MSG_FS_NOT_DETERMINED;
        g_exit_code = 1u;
        return 1u;
    }
    g_last_msg = MSG_NONE;
    g_exit_code = 0;
    return 0;
}

/*
 * Validate filesystem name stored in g_input_buf[0..fs_name_len]
 * and NTSTATUS from IFS_SYSTEM::QueryFileSystemName().
 */
WASM_EXPORT uint32_t recover_validate_fs(uint32_t fs_name_len, uint32_t nt_status) {
    if (fs_name_len > RECOVER_INPUT_CAP) {
        fs_name_len = RECOVER_INPUT_CAP;
    }

    if (nt_status == RECOVER_STATUS_ACCESS_DENIED) {
        g_last_msg = MSG_DASD_ACCESS_DENIED;
        g_exit_code = 1u;
        return 1u;
    }
    if (nt_status != RECOVER_STATUS_SUCCESS || fs_name_len == 0) {
        g_last_msg = MSG_FS_NOT_DETERMINED;
        g_exit_code = 1u;
        return 1u;
    }

    build_lib_name(g_input_buf, fs_name_len);
    if (!is_supported_fs_name(g_input_buf, fs_name_len)) {
        g_last_msg = MSG_FS_NOT_SUPPORTED;
        g_exit_code = 1u;
        return 1u;
    }

    g_last_msg = MSG_RECOV_BEGIN;
    g_exit_code = 0;
    return 0;
}

/*
 * Run the full recover.cxx main() validation sequence using:
 *   g_input_buf[0..cmd_len] = command line
 *   drive_type              = DRIVE_TYPE enum
 *   fs_id                   = RECOVER_FS_*
 *   nt_status               = NTSTATUS from QueryFileSystemName
 * Returns exact recover.exe exit code (0 or 1).
 */
WASM_EXPORT uint32_t recover_run_preflight(uint32_t cmd_len,
                                           uint32_t drive_type,
                                           uint32_t fs_id,
                                           uint32_t nt_status) {
    const char *fs_name = "";
    uint32_t fs_len = 0;

    if (recover_parse_cmdline(cmd_len) != 0) {
        return 1u;
    }
    if (g_flag_help) {
        return 0;
    }
    if (recover_validate_drive_type(drive_type) != 0) {
        return 1u;
    }

    if (nt_status == RECOVER_STATUS_ACCESS_DENIED) {
        g_last_msg = MSG_DASD_ACCESS_DENIED;
        g_exit_code = 1u;
        return 1u;
    }
    if (nt_status != RECOVER_STATUS_SUCCESS) {
        g_last_msg = MSG_FS_NOT_DETERMINED;
        g_exit_code = 1u;
        return 1u;
    }

    if (fs_id == RECOVER_FS_FAT) {
        fs_name = "FAT";
        fs_len = 3u;
    } else if (fs_id == RECOVER_FS_FAT32) {
        fs_name = "FAT32";
        fs_len = 5u;
    } else if (fs_id == RECOVER_FS_NTFS) {
        fs_name = "NTFS";
        fs_len = 4u;
    } else if (fs_id == RECOVER_FS_CDFS) {
        fs_name = "CDFS";
        fs_len = 4u;
    } else if (fs_id == RECOVER_FS_UDF) {
        fs_name = "UDF";
        fs_len = 3u;
    } else {
        g_last_msg = MSG_FS_NOT_DETERMINED;
        g_exit_code = 1u;
        return 1u;
    }

    {
        uint8_t tmp[8];
        uint32_t i;
        for (i = 0; i < fs_len; i++) {
            tmp[i] = (uint8_t)fs_name[i];
        }
        build_lib_name(tmp, fs_len);
        if (!is_supported_fs_name(tmp, fs_len)) {
            g_last_msg = MSG_FS_NOT_SUPPORTED;
            g_exit_code = 1u;
            return 1u;
        }
    }

    g_last_msg = MSG_RECOV_BEGIN;
    g_exit_code = 0;
    return 0;
}

/* Sector-range recovery tracking & bad-sector counters. */
WASM_EXPORT void recover_sector_begin(uint32_t start_sector,
                                      uint32_t sector_count,
                                      uint32_t bytes_per_sector) {
    zero_u32s(g_bad_range_start, RECOVER_BAD_RANGE_CAP);
    zero_u32s(g_bad_range_len, RECOVER_BAD_RANGE_CAP);
    g_bad_range_count = 0;
    g_sec_start = start_sector;
    g_sec_count = sector_count;
    g_bytes_per_sector = (bytes_per_sector == 0) ? 512u : bytes_per_sector;
    g_sec_scanned = 0;
    g_sec_good = 0;
    g_sec_bad = 0;
    g_write_errors = 0;
    g_bytes_recovered = 0;
    g_last_msg = MSG_RECOV_BEGIN;
}

WASM_EXPORT uint32_t recover_sector_record(uint32_t sector_lba, uint32_t ok) {
    g_sec_scanned++;
    if (ok) {
        g_sec_good++;
        add_saturating_u32(&g_bytes_recovered, g_bytes_per_sector);
        return 0;
    }

    g_sec_bad++;
    /* Coalesce contiguous bad sectors into ranges. */
    if (g_bad_range_count > 0) {
        uint32_t last = g_bad_range_count - 1u;
        if (g_bad_range_start[last] + g_bad_range_len[last] == sector_lba) {
            g_bad_range_len[last]++;
            g_last_msg = MSG_RECOV_READ_ERROR;
            return 1u;
        }
    }
    if (g_bad_range_count < RECOVER_BAD_RANGE_CAP) {
        g_bad_range_start[g_bad_range_count] = sector_lba;
        g_bad_range_len[g_bad_range_count] = 1u;
        g_bad_range_count++;
    }
    g_last_msg = MSG_RECOV_READ_ERROR;
    return 1u;
}

WASM_EXPORT void recover_sector_record_write_error(void) {
    g_write_errors++;
    g_last_msg = MSG_RECOV_WRITE_ERROR;
}

WASM_EXPORT uint32_t recover_sector_finish(void) {
    if (g_write_errors > 0) {
        g_last_msg = MSG_RECOV_WRITE_ERROR;
        g_exit_code = 1u;
        return 1u;
    }
    g_last_msg = MSG_RECOV_BYTES_RECOVERED;
    g_exit_code = 0;
    return 0;
}

WASM_EXPORT uint32_t recover_get_sectors_scanned(void) {
    return g_sec_scanned;
}

WASM_EXPORT uint32_t recover_get_sectors_good(void) {
    return g_sec_good;
}

WASM_EXPORT uint32_t recover_get_sectors_bad(void) {
    return g_sec_bad;
}

WASM_EXPORT uint32_t recover_get_write_errors(void) {
    return g_write_errors;
}

WASM_EXPORT uint32_t recover_get_bytes_recovered(void) {
    return g_bytes_recovered;
}

WASM_EXPORT uint32_t recover_get_bad_range_count(void) {
    return g_bad_range_count;
}

WASM_EXPORT uint32_t recover_get_bad_range_start(uint32_t index) {
    if (index >= g_bad_range_count) {
        return 0;
    }
    return g_bad_range_start[index];
}

WASM_EXPORT uint32_t recover_get_bad_range_len(uint32_t index) {
    if (index >= g_bad_range_count) {
        return 0;
    }
    return g_bad_range_len[index];
}

WASM_EXPORT uint32_t recover_format_msg_tag(uint32_t msg_id) {
    const char *tag = "MSG_UNKNOWN";
    uint32_t pos = 0;
    switch (msg_id) {
        case MSG_BLANK_LINE:            tag = "MSG_BLANK_LINE"; break;
        case MSG_FMT_NO_MEMORY:         tag = "MSG_FMT_NO_MEMORY"; break;
        case MSG_FILE_SYSTEM_TYPE:      tag = "MSG_FILE_SYSTEM_TYPE"; break;
        case MSG_FS_NOT_SUPPORTED:      tag = "MSG_FS_NOT_SUPPORTED"; break;
        case MSG_FS_NOT_DETERMINED:     tag = "MSG_FS_NOT_DETERMINED"; break;
        case MSG_INVALID_PARAMETER:     tag = "MSG_INVALID_PARAMETER"; break;
        case MSG_DASD_ACCESS_DENIED:    tag = "MSG_DASD_ACCESS_DENIED"; break;
        case MSG_RECOV_FILE_NOT_FOUND:  tag = "MSG_RECOV_FILE_NOT_FOUND"; break;
        case MSG_RECOV_CANT_NETWORK:    tag = "MSG_RECOV_CANT_NETWORK"; break;
        case MSG_RECOV_BYTES_RECOVERED: tag = "MSG_RECOV_BYTES_RECOVERED"; break;
        case MSG_RECOV_BEGIN:           tag = "MSG_RECOV_BEGIN"; break;
        case MSG_RECOV_CANT_READ_FAT:   tag = "MSG_RECOV_CANT_READ_FAT"; break;
        case MSG_RECOV_CANT_WRITE_FAT:  tag = "MSG_RECOV_CANT_WRITE_FAT"; break;
        case MSG_RECOV_INFO:            tag = "MSG_RECOV_INFO"; break;
        case MSG_RECOV_USAGE:           tag = "MSG_RECOV_USAGE"; break;
        case MSG_RECOV_INFO2:           tag = "MSG_RECOV_INFO2"; break;
        case MSG_RECOV_WRITE_ERROR:     tag = "MSG_RECOV_WRITE_ERROR"; break;
        case MSG_RECOV_INTERNAL_ERROR:  tag = "MSG_RECOV_INTERNAL_ERROR"; break;
        case MSG_RECOV_READ_ERROR:      tag = "MSG_RECOV_READ_ERROR"; break;
        case MSG_RECOV_NOT_SUPPORTED:   tag = "MSG_RECOV_NOT_SUPPORTED"; break;
        default: break;
    }
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, tag);
    g_output_len = pos;
    return pos;
}

WASM_EXPORT uint32_t recover_get_stats_json(void) {
    uint32_t pos = 0;
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, "{\"start\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_sec_start);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"count\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_sec_count);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"scanned\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_sec_scanned);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"good\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_sec_good);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"bad\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_sec_bad);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"bad_ranges\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_bad_range_count);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"write_errors\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_write_errors);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"bytes\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_bytes_recovered);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"msg\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_last_msg);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, ",\"exit\":");
    pos = append_u32_dec(g_output_buf, RECOVER_OUTPUT_CAP, pos, g_exit_code);
    pos = append_cstr(g_output_buf, RECOVER_OUTPUT_CAP, pos, "}");
    g_output_len = pos;
    return pos;
}
