/*
 * Standalone freestanding C -> WASM port of NT 5.1 autofmt.exe boot-time
 * format command parser, NT volume path validator, cluster-size checker,
 * drive/FS validation pipeline, DeRegister builder, and exit/status mapper.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/autofmt/autofmt.cxx
 *   base/fs/utils/ulib/inc/ifsentry.hxx
 *   base/fs/utils/ifsutil/inc/volume.hxx
 *   base/fs/utils/ulib/src/rtmsg.mc
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* enum DRIVE_TYPE from base/fs/utils/ulib/inc/ifsentry.hxx */
#define DRIVE_UNKNOWN                   0u /* UnknownDrive */
#define DRIVE_REMOVABLE                 1u /* RemovableDrive */
#define DRIVE_FIXED                     2u /* FixedDrive */
#define DRIVE_REMOTE                    3u /* RemoteDrive */
#define DRIVE_CDROM                     4u /* CdRomDrive */
#define DRIVE_RAMDISK                   5u /* RamDiskDrive */

/* enum FORMAT_ERROR_CODE from base/fs/utils/ifsutil/inc/volume.hxx */
#define FMT_ERR_GENERAL                 0u /* GeneralError */
#define FMT_ERR_NO_ERROR                1u /* NoError */
#define FMT_ERR_LOCK                    2u /* LockError */

/* FORMAT_* flags from base/fs/utils/ulib/inc/ifsentry.hxx */
#define FORMAT_QUICK                    0x00000001u
#define FORMAT_BACKWARD_COMPATIBLE      0x00000002u
#define FORMAT_FORCE                    0x00000004u
#define FORMAT_YES                      0x80000000u

/* Message IDs from base/fs/utils/ulib/src/rtmsg.mc used in autofmt.cxx */
#define MSG_NONE                        0u
#define MSG_FORMAT_NO_NETWORK           2012u
#define MSG_UNSUPPORTED_PARAMETER       2013u
#define MSG_FORMATTING_MB               2054u
#define MSG_QUICKFORMATTING_MB          2063u
#define MSG_FORMAT_NO_RAMDISK           2084u
#define MSG_FMT_INSTALL_FILE_SYSTEM     2089u
#define MSG_FMT_FILE_SYSTEM_INSTALLED   2090u
#define MSG_FMT_CANT_INSTALL_FS         2091u
#define MSG_FMT_NO_NTFS_ALLOWED         2224u
#define MSG_FS_NOT_SUPPORTED            3018u
#define MSG_FS_NOT_DETERMINED           3019u
#define MSG_NONEXISTENT_DRIVE           3025u
#define MSG_COMPRESSION_NOT_AVAILABLE   3037u
#define MSG_CANNOT_ENABLE_COMPRESSION   3038u

/* Message output class selection from autofmt.cxx:202-209 */
#define MSG_CLASS_AUTOCHECK             0u /* AUTOCHECK_MESSAGE */
#define MSG_CLASS_SP_AUTOCHECK          1u /* SP_AUTOCHECK_MESSAGE (/S) */
#define MSG_CLASS_TM_AUTOCHECK          2u /* TM_AUTOCHECK_MESSAGE (/T) */

/* Parsed option flags mirroring main() booleans in autofmt.cxx */
#define AUTOFMT_OPT_QUICK               0x00000001u /* /Q or -Q */
#define AUTOFMT_OPT_COMPRESS            0x00000002u /* /C or -C */
#define AUTOFMT_OPT_SETUP_OUTPUT        0x00000004u /* /S or -S */
#define AUTOFMT_OPT_TEXTMODE_OUTPUT     0x00000008u /* /T or -T */
#define AUTOFMT_OPT_HAS_FS              0x00000010u /* /FS: or -FS: */
#define AUTOFMT_OPT_HAS_LABEL           0x00000020u /* /V: or -V: */
#define AUTOFMT_OPT_HAS_CLUSTER_SIZE    0x00000040u /* /A: or -A: */

/* Filesystem classification matching autofmt.cxx:243-246 */
#define FS_UNKNOWN                      0u
#define FS_FAT                          1u
#define FS_FAT32                        2u
#define FS_NTFS                         3u
#define FS_UNSUPPORTED                  4u

/* Volume NT path classification */
#define PATH_INVALID                    0u
#define PATH_NT_DRIVE_LETTER            1u /* \??\X: */
#define PATH_NT_GUID_VOLUME             2u /* \??\Volume{...} */
#define PATH_NT_DEVICE                  3u /* \Device\... */
#define PATH_DOS_DRIVE_LETTER           4u /* X: */

/* Validation status codes */
#define AUTOFMT_OK                      0u
#define AUTOFMT_ERR_NO_ARGS             1u
#define AUTOFMT_ERR_BAD_DRIVE_PATH      2u
#define AUTOFMT_ERR_FS_NOT_DETERMINED   3u
#define AUTOFMT_ERR_FS_NOT_SUPPORTED    4u
#define AUTOFMT_ERR_COMPRESS_NON_NTFS   5u
#define AUTOFMT_ERR_FLOPPY_REFUSED      6u
#define AUTOFMT_ERR_UNKNOWN_DRIVE       7u
#define AUTOFMT_ERR_REMOTE_DRIVE        8u
#define AUTOFMT_ERR_RAMDISK_DRIVE       9u
#define AUTOFMT_ERR_CDROM_NTFS          10u
#define AUTOFMT_ERR_BAD_CLUSTER_SIZE    11u
#define AUTOFMT_ERR_BAD_SECTOR_SIZE     12u
#define AUTOFMT_ERR_BAD_CLUSTER_ARG     13u
#define AUTOFMT_ERR_BUFFER_OVERFLOW     14u
#define AUTOFMT_ERR_INSTALL_FS          15u
#define AUTOFMT_ERR_ENABLE_COMPRESS     16u
#define AUTOFMT_ERR_FORMAT_FAILED       17u

/* Pre-format delay from autofmt.cxx:269: RtlConvertLongToLargeInteger(-30000000) */
#define AUTOFMT_DELAY_MS                3000u

/* Static buffer capacities (kept off the 64 KiB wasm stack) */
#define AUTOFMT_INPUT_CAP               1024u
#define AUTOFMT_DRIVE_CAP               128u
#define AUTOFMT_FS_CAP                  32u
#define AUTOFMT_LABEL_CAP               64u
#define AUTOFMT_DEREG_CAP               512u
#define AUTOFMT_MAX_ARGS                16u
#define AUTOFMT_ARG_LEN_CAP             128u

static uint8_t g_input_buf[AUTOFMT_INPUT_CAP];
static uint8_t g_drive_buf[AUTOFMT_DRIVE_CAP];
static uint8_t g_fs_buf[AUTOFMT_FS_CAP];
static uint8_t g_label_buf[AUTOFMT_LABEL_CAP];
static uint8_t g_dereg1_buf[AUTOFMT_DEREG_CAP];
static uint8_t g_dereg2_buf[AUTOFMT_DEREG_CAP];
static uint8_t g_args_buf[AUTOFMT_MAX_ARGS][AUTOFMT_ARG_LEN_CAP];
static uint32_t g_args_len[AUTOFMT_MAX_ARGS];

static uint32_t g_drive_len;
static uint32_t g_fs_len;
static uint32_t g_label_len;
static uint32_t g_dereg1_len;
static uint32_t g_dereg2_len;
static uint32_t g_arg_count;

static uint32_t g_flags;
static uint32_t g_cluster_size;
static uint32_t g_fs_code;
static uint32_t g_effective_fs_code;
static uint32_t g_path_kind;
static uint32_t g_format_flags;
static uint32_t g_last_msg_id;
static uint32_t g_last_status;
static uint32_t g_exit_code;

static uint32_t g_parse_count;
static uint32_t g_validate_count;
static uint32_t g_error_count;

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - (uint8_t)('a' - 'A'));
    }
    return c;
}

static uint32_t is_alpha(uint8_t c) {
    uint8_t u = ascii_upper(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_hex_digit(uint8_t c) {
    uint8_t u = ascii_upper(c);
    if (is_digit(u)) {
        return 1u;
    }
    return (u >= (uint8_t)'A' && u <= (uint8_t)'F') ? 1u : 0u;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_power_of_two(uint32_t v) {
    if (v == 0u) {
        return 0u;
    }
    return ((v & (v - 1u)) == 0u) ? 1u : 0u;
}

static uint32_t str_eq_ci_lit(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ascii_upper(buf[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len) ? 1u : 0u;
}

static uint32_t str_starts_ci_lit(const uint8_t *buf, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (ascii_upper(buf[i]) != ascii_upper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static uint32_t append_bytes(uint8_t *dst, uint32_t *pos, uint32_t cap,
                             const uint8_t *src, uint32_t n) {
    uint32_t i;
    if (*pos + n >= cap) {
        return 0u;
    }
    for (i = 0u; i < n; i++) {
        dst[*pos + i] = src[i];
    }
    *pos += n;
    dst[*pos] = 0u;
    return 1u;
}

static uint32_t append_lit(uint8_t *dst, uint32_t *pos, uint32_t cap, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (*pos + 1u >= cap) {
            return 0u;
        }
        dst[*pos] = (uint8_t)lit[i];
        (*pos)++;
        i++;
    }
    dst[*pos] = 0u;
    return 1u;
}

static uint32_t parse_u32_decimal(const uint8_t *buf, uint32_t len, uint32_t *out) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = buf[i];
        uint32_t digit;
        if (!is_digit(c)) {
            return 0u;
        }
        digit = (uint32_t)(c - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && digit > 5u)) {
            return 0u;
        }
        val = val * 10u + digit;
    }
    *out = val;
    return 1u;
}

static uint32_t classify_fs_buf(const uint8_t *buf, uint32_t len) {
    if (len == 0u) {
        return FS_UNKNOWN;
    }
    if (str_eq_ci_lit(buf, len, "FAT")) {
        return FS_FAT;
    }
    if (str_eq_ci_lit(buf, len, "FAT32")) {
        return FS_FAT32;
    }
    if (str_eq_ci_lit(buf, len, "NTFS")) {
        return FS_NTFS;
    }
    return FS_UNSUPPORTED;
}

/* Validate standard 8-4-4-4-12 GUID characters inside { ... }. */
static uint32_t is_guid_body(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    if (len != 36u) {
        return 0u;
    }
    for (i = 0u; i < 36u; i++) {
        if (i == 8u || i == 13u || i == 18u || i == 23u) {
            if (buf[i] != (uint8_t)'-') {
                return 0u;
            }
        } else {
            if (!is_hex_digit(buf[i])) {
                return 0u;
            }
        }
    }
    return 1u;
}

static uint32_t classify_path_buf(const uint8_t *buf, uint32_t len) {
    if (len == 0u) {
        return PATH_INVALID;
    }
    /* DOS drive letter form: X: or X:\ */
    if (len == 2u && is_alpha(buf[0]) && buf[1] == (uint8_t)':') {
        return PATH_DOS_DRIVE_LETTER;
    }
    if (len == 3u && is_alpha(buf[0]) && buf[1] == (uint8_t)':' && buf[2] == (uint8_t)'\\') {
        return PATH_DOS_DRIVE_LETTER;
    }
    /* NT object namespace drive letter: \??\X: or \??\X:\ */
    if (str_starts_ci_lit(buf, len, "\\??\\")) {
        if (len == 6u && is_alpha(buf[4]) && buf[5] == (uint8_t)':') {
            return PATH_NT_DRIVE_LETTER;
        }
        if (len == 7u && is_alpha(buf[4]) && buf[5] == (uint8_t)':' && buf[6] == (uint8_t)'\\') {
            return PATH_NT_DRIVE_LETTER;
        }
        /* NT volume GUID path: \??\Volume{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx} */
        if (str_starts_ci_lit(buf + 4u, len - 4u, "Volume{")) {
            uint32_t body_off = 11u;
            if ((len == 48u || (len == 49u && buf[48] == (uint8_t)'\\')) &&
                buf[47] == (uint8_t)'}' &&
                is_guid_body(buf + body_off, 36u)) {
                return PATH_NT_GUID_VOLUME;
            }
        }
        return PATH_INVALID;
    }
    /* NT device path: \Device\<non-empty> */
    if (str_starts_ci_lit(buf, len, "\\Device\\") && len > 8u) {
        return PATH_NT_DEVICE;
    }
    return PATH_INVALID;
}

static uint32_t set_error(uint32_t status, uint32_t msg_id) {
    g_last_status = status;
    g_last_msg_id = msg_id;
    g_exit_code = 1u;
    g_error_count++;
    return status;
}

WASM_EXPORT void autofmt_reset(void) {
    uint32_t i;
    zero_bytes(g_input_buf, AUTOFMT_INPUT_CAP);
    zero_bytes(g_drive_buf, AUTOFMT_DRIVE_CAP);
    zero_bytes(g_fs_buf, AUTOFMT_FS_CAP);
    zero_bytes(g_label_buf, AUTOFMT_LABEL_CAP);
    zero_bytes(g_dereg1_buf, AUTOFMT_DEREG_CAP);
    zero_bytes(g_dereg2_buf, AUTOFMT_DEREG_CAP);
    for (i = 0u; i < AUTOFMT_MAX_ARGS; i++) {
        g_args_len[i] = 0u;
    }
    g_drive_len = 0u;
    g_fs_len = 0u;
    g_label_len = 0u;
    g_dereg1_len = 0u;
    g_dereg2_len = 0u;
    g_arg_count = 0u;
    g_flags = 0u;
    g_cluster_size = 0u;
    g_fs_code = FS_UNKNOWN;
    g_effective_fs_code = FS_UNKNOWN;
    g_path_kind = PATH_INVALID;
    g_format_flags = 0u;
    g_last_msg_id = MSG_NONE;
    g_last_status = AUTOFMT_OK;
    g_exit_code = 0u;
    g_parse_count = 0u;
    g_validate_count = 0u;
    g_error_count = 0u;
}

WASM_EXPORT uint8_t *autofmt_get_input_buf(void) { return g_input_buf; }
WASM_EXPORT uint32_t autofmt_get_input_cap(void) { return AUTOFMT_INPUT_CAP; }
WASM_EXPORT uint8_t *autofmt_get_drive_buf(void) { return g_drive_buf; }
WASM_EXPORT uint32_t autofmt_get_drive_len(void) { return g_drive_len; }
WASM_EXPORT uint8_t *autofmt_get_fs_buf(void) { return g_fs_buf; }
WASM_EXPORT uint32_t autofmt_get_fs_len(void) { return g_fs_len; }
WASM_EXPORT uint8_t *autofmt_get_label_buf(void) { return g_label_buf; }
WASM_EXPORT uint32_t autofmt_get_label_len(void) { return g_label_len; }
WASM_EXPORT uint8_t *autofmt_get_dereg1_buf(void) { return g_dereg1_buf; }
WASM_EXPORT uint32_t autofmt_get_dereg1_len(void) { return g_dereg1_len; }
WASM_EXPORT uint8_t *autofmt_get_dereg2_buf(void) { return g_dereg2_buf; }
WASM_EXPORT uint32_t autofmt_get_dereg2_len(void) { return g_dereg2_len; }

WASM_EXPORT uint32_t autofmt_get_arg_count(void) { return g_arg_count; }
WASM_EXPORT uint32_t autofmt_get_flags(void) { return g_flags; }
WASM_EXPORT uint32_t autofmt_get_cluster_size(void) { return g_cluster_size; }
WASM_EXPORT uint32_t autofmt_get_fs_code(void) { return g_fs_code; }
WASM_EXPORT uint32_t autofmt_get_effective_fs_code(void) { return g_effective_fs_code; }
WASM_EXPORT uint32_t autofmt_get_path_kind(void) { return g_path_kind; }
WASM_EXPORT uint32_t autofmt_get_format_flags(void) { return g_format_flags; }
WASM_EXPORT uint32_t autofmt_get_last_msg_id(void) { return g_last_msg_id; }
WASM_EXPORT uint32_t autofmt_get_last_status(void) { return g_last_status; }
WASM_EXPORT uint32_t autofmt_get_exit_code(void) { return g_exit_code; }
WASM_EXPORT uint32_t autofmt_get_delay_ms(void) { return AUTOFMT_DELAY_MS; }
WASM_EXPORT uint32_t autofmt_get_parse_count(void) { return g_parse_count; }
WASM_EXPORT uint32_t autofmt_get_validate_count(void) { return g_validate_count; }
WASM_EXPORT uint32_t autofmt_get_error_count(void) { return g_error_count; }

/* Message class selection from autofmt.cxx:202-209. */
WASM_EXPORT uint32_t autofmt_get_message_class(void) {
    if ((g_flags & AUTOFMT_OPT_TEXTMODE_OUTPUT) != 0u) {
        return MSG_CLASS_TM_AUTOCHECK;
    }
    if ((g_flags & AUTOFMT_OPT_SETUP_OUTPUT) != 0u) {
        return MSG_CLASS_SP_AUTOCHECK;
    }
    return MSG_CLASS_AUTOCHECK;
}

WASM_EXPORT uint32_t autofmt_classify_drive_path(uint32_t len) {
    if (len > AUTOFMT_INPUT_CAP) {
        return PATH_INVALID;
    }
    return classify_path_buf(g_input_buf, len);
}

/*
 * Parse command line mirroring autofmt.cxx:140-199:
 *   AUTOFMT drive-name /FS:target-fs [/V:label] [/Q] [/A:size] [/C] [/S] [/T]
 * Accepts either full command line (leading autofmt/autofmt.exe skipped) or
 * arguments starting at drive-name.
 */
WASM_EXPORT uint32_t autofmt_parse_cmdline(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t i;
    uint32_t start_idx = 0u;

    g_parse_count++;
    g_drive_len = 0u;
    g_fs_len = 0u;
    g_label_len = 0u;
    g_dereg1_len = 0u;
    g_dereg2_len = 0u;
    g_arg_count = 0u;
    g_flags = 0u;
    g_cluster_size = 0u;
    g_fs_code = FS_UNKNOWN;
    g_effective_fs_code = FS_UNKNOWN;
    g_path_kind = PATH_INVALID;
    g_format_flags = 0u;
    g_last_msg_id = MSG_NONE;
    g_last_status = AUTOFMT_OK;
    g_exit_code = 0u;

    if (len > AUTOFMT_INPUT_CAP) {
        return set_error(AUTOFMT_ERR_BUFFER_OVERFLOW, MSG_UNSUPPORTED_PARAMETER);
    }

    while (pos < len) {
        uint32_t tok_start;
        uint32_t tok_len;
        while (pos < len && is_space(g_input_buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        if (g_arg_count >= AUTOFMT_MAX_ARGS) {
            return set_error(AUTOFMT_ERR_BUFFER_OVERFLOW, MSG_UNSUPPORTED_PARAMETER);
        }
        tok_start = pos;
        while (pos < len && !is_space(g_input_buf[pos])) {
            pos++;
        }
        tok_len = pos - tok_start;
        if (tok_len >= AUTOFMT_ARG_LEN_CAP) {
            return set_error(AUTOFMT_ERR_BUFFER_OVERFLOW, MSG_UNSUPPORTED_PARAMETER);
        }
        copy_bytes(g_args_buf[g_arg_count], g_input_buf + tok_start, tok_len);
        g_args_buf[g_arg_count][tok_len] = 0u;
        g_args_len[g_arg_count] = tok_len;
        g_arg_count++;
    }

    if (g_arg_count == 0u) {
        return set_error(AUTOFMT_ERR_NO_ARGS, MSG_NONE);
    }

    if (str_eq_ci_lit(g_args_buf[0], g_args_len[0], "autofmt") ||
        str_eq_ci_lit(g_args_buf[0], g_args_len[0], "autofmt.exe")) {
        start_idx = 1u;
    }

    if (start_idx >= g_arg_count) {
        return set_error(AUTOFMT_ERR_NO_ARGS, MSG_NONE);
    }

    /* First non-program argument is drive-name (autofmt.cxx:147-151). */
    if (g_args_len[start_idx] >= AUTOFMT_DRIVE_CAP) {
        return set_error(AUTOFMT_ERR_BUFFER_OVERFLOW, MSG_UNSUPPORTED_PARAMETER);
    }
    copy_bytes(g_drive_buf, g_args_buf[start_idx], g_args_len[start_idx]);
    g_drive_len = g_args_len[start_idx];
    g_drive_buf[g_drive_len] = 0u;
    g_path_kind = classify_path_buf(g_drive_buf, g_drive_len);

    /* Remaining arguments are flags (autofmt.cxx:155-199). */
    for (i = start_idx + 1u; i < g_arg_count; i++) {
        const uint8_t *arg = g_args_buf[i];
        uint32_t alen = g_args_len[i];

        if (alen >= 4u &&
            (arg[0] == (uint8_t)'/' || arg[0] == (uint8_t)'-') &&
            ascii_upper(arg[1]) == (uint8_t)'F' &&
            ascii_upper(arg[2]) == (uint8_t)'S' &&
            arg[3] == (uint8_t)':') {
            uint32_t vlen = alen - 4u;
            uint32_t j;
            if (vlen >= AUTOFMT_FS_CAP) {
                return set_error(AUTOFMT_ERR_BUFFER_OVERFLOW, MSG_UNSUPPORTED_PARAMETER);
            }
            for (j = 0u; j < vlen; j++) {
                g_fs_buf[j] = ascii_upper(arg[4u + j]);
            }
            g_fs_len = vlen;
            g_fs_buf[g_fs_len] = 0u;
            g_flags |= AUTOFMT_OPT_HAS_FS;
            continue;
        }
        if (alen >= 3u &&
            (arg[0] == (uint8_t)'/' || arg[0] == (uint8_t)'-') &&
            ascii_upper(arg[1]) == (uint8_t)'V' &&
            arg[2] == (uint8_t)':') {
            uint32_t vlen = alen - 3u;
            if (vlen >= AUTOFMT_LABEL_CAP) {
                return set_error(AUTOFMT_ERR_BUFFER_OVERFLOW, MSG_UNSUPPORTED_PARAMETER);
            }
            copy_bytes(g_label_buf, arg + 3u, vlen);
            g_label_len = vlen;
            g_label_buf[g_label_len] = 0u;
            g_flags |= AUTOFMT_OPT_HAS_LABEL;
            continue;
        }
        if (alen >= 3u &&
            (arg[0] == (uint8_t)'/' || arg[0] == (uint8_t)'-') &&
            ascii_upper(arg[1]) == (uint8_t)'A' &&
            arg[2] == (uint8_t)':') {
            uint32_t parsed_cs = 0u;
            if (!parse_u32_decimal(arg + 3u, alen - 3u, &parsed_cs)) {
                return set_error(AUTOFMT_ERR_BAD_CLUSTER_ARG, MSG_UNSUPPORTED_PARAMETER);
            }
            g_cluster_size = parsed_cs;
            g_flags |= AUTOFMT_OPT_HAS_CLUSTER_SIZE;
            continue;
        }
        if (str_eq_ci_lit(arg, alen, "/Q") || str_eq_ci_lit(arg, alen, "-Q")) {
            g_flags |= AUTOFMT_OPT_QUICK;
            continue;
        }
        if (str_eq_ci_lit(arg, alen, "/C") || str_eq_ci_lit(arg, alen, "-C")) {
            g_flags |= AUTOFMT_OPT_COMPRESS;
            continue;
        }
        if (str_eq_ci_lit(arg, alen, "/S") || str_eq_ci_lit(arg, alen, "-S")) {
            g_flags |= AUTOFMT_OPT_SETUP_OUTPUT;
            continue;
        }
        if (str_eq_ci_lit(arg, alen, "/T") || str_eq_ci_lit(arg, alen, "-T")) {
            g_flags |= AUTOFMT_OPT_TEXTMODE_OUTPUT;
            continue;
        }
    }

    g_fs_code = classify_fs_buf(g_fs_buf, g_fs_len);
    g_effective_fs_code = g_fs_code;
    return AUTOFMT_OK;
}

/* Legacy #if 0 cluster size whitelist from autofmt.cxx:217-227. */
WASM_EXPORT uint32_t autofmt_is_legacy_cluster_size(uint32_t size) {
    if (size == 0u || size == 512u || size == 1024u ||
        size == 2048u || size == 4096u) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t autofmt_validate_cluster_size(uint32_t size,
                                                   uint32_t sector_size,
                                                   uint32_t fs_code) {
    if (!is_power_of_two(sector_size) || sector_size < 512u || sector_size > 4096u) {
        return AUTOFMT_ERR_BAD_SECTOR_SIZE;
    }
    if (size == 0u) {
        return AUTOFMT_OK;
    }
    if (!is_power_of_two(size) || size < sector_size || size > 65536u) {
        return AUTOFMT_ERR_BAD_CLUSTER_SIZE;
    }
    if (fs_code == FS_NTFS && size < 512u) {
        return AUTOFMT_ERR_BAD_CLUSTER_SIZE;
    }
    if (fs_code == FS_FAT && size > 65536u) {
        return AUTOFMT_ERR_BAD_CLUSTER_SIZE;
    }
    if (fs_code == FS_FAT32 && size > 65536u) {
        return AUTOFMT_ERR_BAD_CLUSTER_SIZE;
    }
    return AUTOFMT_OK;
}

/*
 * Default cluster size table for NT 5.1 volume sizing using 32-bit MB input
 * (avoids 64-bit integer helpers in freestanding wasm32).
 */
WASM_EXPORT uint32_t autofmt_default_cluster_size(uint32_t volume_mb, uint32_t fs_code) {
    if (fs_code == FS_NTFS) {
        if (volume_mb <= 512u) {
            return 512u;
        }
        if (volume_mb <= 1024u) {
            return 1024u;
        }
        if (volume_mb <= 2048u) {
            return 2048u;
        }
        return 4096u;
    }
    if (fs_code == FS_FAT32) {
        if (volume_mb <= 8192u) {
            return 4096u;
        }
        if (volume_mb <= 16384u) {
            return 8192u;
        }
        if (volume_mb <= 32768u) {
            return 16384u;
        }
        return 32768u;
    }
    if (fs_code == FS_FAT) {
        if (volume_mb <= 32u) {
            return 512u;
        }
        if (volume_mb <= 64u) {
            return 1024u;
        }
        if (volume_mb <= 128u) {
            return 2048u;
        }
        if (volume_mb <= 256u) {
            return 4096u;
        }
        if (volume_mb <= 512u) {
            return 8192u;
        }
        if (volume_mb <= 1024u) {
            return 16384u;
        }
        if (volume_mb <= 2048u) {
            return 32768u;
        }
        return 65536u;
    }
    return 0u;
}

/* Compute (sectors * sector_size) / 1048576 without 64-bit arithmetic. */
WASM_EXPORT uint32_t autofmt_get_volume_mb(uint32_t sectors, uint32_t sector_size) {
    uint32_t shift = 0u;
    uint32_t tmp = sector_size;
    if (!is_power_of_two(sector_size)) {
        return 0u;
    }
    while (tmp > 1u) {
        tmp >>= 1u;
        shift++;
    }
    if (shift >= 20u) {
        return sectors << (shift - 20u);
    }
    return sectors >> (20u - shift);
}

/*
 * Run the autofmt.cxx pre-format validation sequence:
 *   1. Drive path check (NT \??\X:, \??\Volume{...}, \Device\..., or X:)
 *   2. Filesystem resolution (use detected_fs_code if /FS: omitted)
 *   3. Compression requires NTFS (autofmt.cxx:257-263)
 *   4. Floppy refusal (autofmt.cxx:279-283)
 *   5. Drive type rejection (Unknown/Remote/RamDisk, autofmt.cxx:284-304)
 *   6. Filesystem support check (FAT, FAT32, NTFS only)
 *   7. CdRom + NTFS rejection (autofmt.cxx:352-357)
 *   8. Cluster size check
 */
WASM_EXPORT uint32_t autofmt_validate_plan(uint32_t drive_type,
                                           uint32_t is_floppy,
                                           uint32_t sector_size,
                                           uint32_t detected_fs_code) {
    uint32_t fs_code;
    uint32_t cs_status;

    g_validate_count++;
    g_last_msg_id = MSG_NONE;
    g_last_status = AUTOFMT_OK;
    g_format_flags = 0u;
    g_exit_code = 0u;

    if (g_drive_len == 0u) {
        return set_error(AUTOFMT_ERR_NO_ARGS, MSG_NONE);
    }
    if (g_path_kind == PATH_INVALID) {
        return set_error(AUTOFMT_ERR_BAD_DRIVE_PATH, MSG_NONEXISTENT_DRIVE);
    }

    fs_code = g_fs_code;
    if (fs_code == FS_UNKNOWN) {
        if (detected_fs_code == FS_UNKNOWN) {
            return set_error(AUTOFMT_ERR_FS_NOT_DETERMINED, MSG_FS_NOT_DETERMINED);
        }
        fs_code = detected_fs_code;
    }
    g_effective_fs_code = fs_code;

    if ((g_flags & AUTOFMT_OPT_COMPRESS) != 0u && fs_code != FS_NTFS) {
        return set_error(AUTOFMT_ERR_COMPRESS_NON_NTFS, MSG_COMPRESSION_NOT_AVAILABLE);
    }

    if (is_floppy != 0u) {
        return set_error(AUTOFMT_ERR_FLOPPY_REFUSED, MSG_NONE);
    }

    if (drive_type == DRIVE_UNKNOWN) {
        return set_error(AUTOFMT_ERR_UNKNOWN_DRIVE, MSG_NONEXISTENT_DRIVE);
    }
    if (drive_type == DRIVE_REMOTE) {
        return set_error(AUTOFMT_ERR_REMOTE_DRIVE, MSG_FORMAT_NO_NETWORK);
    }
    if (drive_type == DRIVE_RAMDISK) {
        return set_error(AUTOFMT_ERR_RAMDISK_DRIVE, MSG_FORMAT_NO_RAMDISK);
    }

    if (fs_code != FS_FAT && fs_code != FS_FAT32 && fs_code != FS_NTFS) {
        return set_error(AUTOFMT_ERR_FS_NOT_SUPPORTED, MSG_FS_NOT_SUPPORTED);
    }

    if (fs_code == FS_NTFS && drive_type == DRIVE_CDROM) {
        return set_error(AUTOFMT_ERR_CDROM_NTFS, MSG_FMT_NO_NTFS_ALLOWED);
    }

    cs_status = autofmt_validate_cluster_size(g_cluster_size, sector_size, fs_code);
    if (cs_status != AUTOFMT_OK) {
        return set_error(cs_status, MSG_UNSUPPORTED_PARAMETER);
    }

    /* Match autofmt.cxx:330-343 and ifsentry.hxx FORMAT_* flags. */
    if ((g_flags & AUTOFMT_OPT_QUICK) != 0u) {
        g_format_flags |= FORMAT_QUICK;
        g_last_msg_id = MSG_QUICKFORMATTING_MB;
    } else {
        g_last_msg_id = MSG_FORMATTING_MB;
    }
    if (fs_code == FS_FAT) {
        g_format_flags |= FORMAT_BACKWARD_COMPATIBLE;
    }

    return AUTOFMT_OK;
}

/*
 * Map post-format checks matching autofmt.cxx:386-421:
 *   - Truncate FAT32 back to FAT for IsFileSystemEnabled/EnableFileSystem
 *   - Enable filesystem driver if missing
 *   - Enable volume compression if /C was specified
 *   - Return (success != NoError)
 */
WASM_EXPORT uint32_t autofmt_map_format_exit(uint32_t format_error_code,
                                             uint32_t fs_enabled,
                                             uint32_t enable_fs_ok,
                                             uint32_t enable_comp_ok) {
    if (g_effective_fs_code == FS_FAT32) {
        /* autofmt.cxx:386-391 */
        g_effective_fs_code = FS_FAT;
    }

    if (fs_enabled == 0u) {
        if (enable_fs_ok == 0u) {
            set_error(AUTOFMT_ERR_INSTALL_FS, MSG_FMT_CANT_INSTALL_FS);
            return 1u;
        }
        g_last_msg_id = MSG_FMT_FILE_SYSTEM_INSTALLED;
    }

    if ((g_flags & AUTOFMT_OPT_COMPRESS) != 0u && enable_comp_ok == 0u) {
        set_error(AUTOFMT_ERR_ENABLE_COMPRESS, MSG_CANNOT_ENABLE_COMPRESSION);
        return 1u;
    }

    if (format_error_code != FMT_ERR_NO_ERROR) {
        set_error(AUTOFMT_ERR_FORMAT_FAILED, g_last_msg_id);
        return 1u;
    }

    g_last_status = AUTOFMT_OK;
    g_exit_code = 0u;
    return 0u;
}

/*
 * Reconstruct DeRegister() strings from autofmt.cxx:454-488:
 *   CommandLineString1 = "autofmt arg1 arg2..."
 *   CommandLineString2 = "autocheck autofmt arg1 arg2..."
 */
WASM_EXPORT uint32_t autofmt_build_deregister(void) {
    uint32_t pos1 = 0u;
    uint32_t pos2 = 0u;
    uint32_t start_idx = 0u;
    uint32_t i;

    g_dereg1_len = 0u;
    g_dereg2_len = 0u;
    g_dereg1_buf[0] = 0u;
    g_dereg2_buf[0] = 0u;

    if (g_arg_count == 0u) {
        return 0u;
    }
    if (str_eq_ci_lit(g_args_buf[0], g_args_len[0], "autofmt") ||
        str_eq_ci_lit(g_args_buf[0], g_args_len[0], "autofmt.exe")) {
        start_idx = 1u;
    }

    if (!append_lit(g_dereg1_buf, &pos1, AUTOFMT_DEREG_CAP, "autofmt")) {
        return 0u;
    }
    for (i = start_idx; i < g_arg_count; i++) {
        if (!append_lit(g_dereg1_buf, &pos1, AUTOFMT_DEREG_CAP, " ") ||
            !append_bytes(g_dereg1_buf, &pos1, AUTOFMT_DEREG_CAP, g_args_buf[i], g_args_len[i])) {
            return 0u;
        }
    }
    g_dereg1_len = pos1;

    if (!append_lit(g_dereg2_buf, &pos2, AUTOFMT_DEREG_CAP, "autocheck ") ||
        !append_bytes(g_dereg2_buf, &pos2, AUTOFMT_DEREG_CAP, g_dereg1_buf, g_dereg1_len)) {
        return 0u;
    }
    g_dereg2_len = pos2;
    return 1u;
}
