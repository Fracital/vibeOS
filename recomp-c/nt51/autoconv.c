/*
 * Standalone freestanding C -> WASM port of NT 5.1 autoconv.exe boot-time
 * FAT-to-NTFS converter command parser, boot-execute classifier, preflight
 * validator, and status/exit mapper.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/autoconv/autoconv.cxx
 *   base/fs/utils/autoconv/sources.inc
 *   base/fs/utils/ulib/inc/ifsentry.hxx
 *   base/fs/utils/ifsutil/inc/drive.hxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* CONVERT_STATUS enum from ulib/inc/ifsentry.hxx */
#define CONVERT_STATUS_CONVERTED                0u
#define CONVERT_STATUS_INVALID_FILESYSTEM       1u
#define CONVERT_STATUS_CONVERSION_NOT_AVAILABLE 2u
#define CONVERT_STATUS_CANNOT_LOCK_DRIVE        3u
#define CONVERT_STATUS_ERROR                    4u
#define CONVERT_STATUS_INSUFFICIENT_SPACE       5u
#define CONVERT_STATUS_NTFS_RESERVED_NAMES      6u
#define CONVERT_STATUS_DRIVE_IS_DIRTY           7u
#define CONVERT_STATUS_INSUFFICIENT_FREE_SPACE  8u
#define CONVERT_STATUS_WRITE_PROTECTED          9u

/* CONVERT_*_FLAG option flags from ulib/inc/ifsentry.hxx */
#define CONVERT_VERBOSE_FLAG                    0x00000001u
#define CONVERT_NOCHKDSK_FLAG                   0x00000002u
#define CONVERT_FORCE_DISMOUNT_FLAG             0x00000004u
#define CONVERT_PAUSE_FLAG                      0x00000008u
#define CONVERT_NOSECURITY_FLAG                 0x00000010u

/* DRIVE_TYPE enum from ifsutil/inc/drive.hxx */
#define DRIVE_TYPE_UNKNOWN                      0u
#define DRIVE_TYPE_REMOVABLE                    1u
#define DRIVE_TYPE_FIXED                        2u
#define DRIVE_TYPE_REMOTE                       3u
#define DRIVE_TYPE_CDROM                        4u
#define DRIVE_TYPE_RAMDISK                      5u

/* Setup settle delay in autoconv.cxx: RtlConvertLongToLargeInteger(-30000000) */
#define AUTOCONV_SETUP_DELAY_MS                 3000u

/* Parsed switch option bits mirroring main() booleans in autoconv.cxx */
#define AUTOCONV_OPT_VERBOSE                    0x00000001u /* /V */
#define AUTOCONV_OPT_SETUP                      0x00000002u /* /S */
#define AUTOCONV_OPT_PAUSE                      0x00000004u /* /O */
#define AUTOCONV_OPT_NOCHKDSK                   0x00000008u /* /NoChkdsk */
#define AUTOCONV_OPT_NOSECURITY                 0x00000010u /* /NoSecurity */
#define AUTOCONV_OPT_HAS_FS                     0x00000020u /* /FS:<fs> */
#define AUTOCONV_OPT_HAS_CVTAREA                0x00000040u /* /CvtArea:<name> */
#define AUTOCONV_OPT_UNIQUENESS                 0x00000080u /* /Uniqueness (tracked) */

/* Parser error codes */
#define AUTOCONV_OK                             0u
#define AUTOCONV_ERR_TOO_FEW_ARGS               1u /* argc < 3 */
#define AUTOCONV_ERR_EMPTY_DRIVE                2u
#define AUTOCONV_ERR_NO_FS                      3u
#define AUTOCONV_ERR_DUP_FS                     4u
#define AUTOCONV_ERR_EMPTY_FS                   5u
#define AUTOCONV_ERR_DUP_CVTAREA                6u
#define AUTOCONV_ERR_EMPTY_CVTAREA              7u
#define AUTOCONV_ERR_DRIVE_TOO_LONG             8u
#define AUTOCONV_ERR_FS_TOO_LONG                9u
#define AUTOCONV_ERR_CVTAREA_TOO_LONG           10u
#define AUTOCONV_ERR_UNKNOWN_SWITCH             11u

/* Target drive format classification */
#define TARGET_NONE                             0u
#define TARGET_NT_DRIVE_LETTER                  1u /* \??\X: */
#define TARGET_NT_GUID_VOLUME                   2u /* \??\Volume{...} */
#define TARGET_DOS_DRIVE_LETTER                 3u /* X: */
#define TARGET_OTHER_VOLUME                     4u

/* Filesystem type codes matching autoconv.cxx string comparisons */
#define FS_UNKNOWN                              0u
#define FS_FAT                                  1u
#define FS_FAT32                                2u
#define FS_NTFS                                 3u
#define FS_OFS                                  4u
#define FS_UNSUPPORTED                          5u

/* Boot-execute command classification */
#define BOOTEXEC_OTHER                          0u
#define BOOTEXEC_AUTOCONV                       1u /* autoconv ... */
#define BOOTEXEC_AUTOCHECK_AUTOCONV             2u /* autocheck autoconv ... */
#define BOOTEXEC_AUTOCHK                        3u /* autocheck autochk ... / autochk ... */

/* Logical message IDs matching MSG_* branches in autoconv.cxx */
#define MSG_ID_NONE                             0u
#define MSG_ID_CONV_NO_MEMORY                   1u
#define MSG_ID_CONV_ARC_SYSTEM_PARTITION        2u
#define MSG_ID_FS_NOT_DETERMINED                3u
#define MSG_ID_FILE_SYSTEM_TYPE                 4u
#define MSG_ID_CONVERT_FS_NOT_ENABLED           5u
#define MSG_ID_CONV_CONVERSION_NOT_AVAILABLE    6u
#define MSG_ID_CONV_CONVERSION_FAILED           7u
#define MSG_ID_CONV_INVALID_DRIVE_SPEC          8u
#define MSG_ID_CONV_CANT_CDROM                  9u
#define MSG_ID_CONV_CANT_NETWORK                10u
#define MSG_ID_CONV_CANNOT_AUTOCHK              11u
#define MSG_ID_CONV_CONVERTING                  12u
#define MSG_ID_FS_NOT_SUPPORTED                 13u
#define MSG_ID_CONV_CONVERSION_COMPLETE         14u
#define MSG_ID_CONV_CONVERSION_MAYHAVE_FAILED   15u
#define MSG_ID_CONV_INVALID_FILESYSTEM          16u
#define MSG_ID_CONV_NTFS_RESERVED_NAMES         17u
#define MSG_ID_CONV_WRITE_PROTECTED             18u

/* Preflight validation outcomes */
#define VALIDATE_READY_TO_CONVERT               0u
#define VALIDATE_ALREADY_TARGET_FS              1u
#define VALIDATE_ARC_SYSTEM_PARTITION           2u
#define VALIDATE_FS_NOT_DETERMINED              3u
#define VALIDATE_TARGET_FS_NOT_ENABLED          4u
#define VALIDATE_SOURCE_FS_UNSUPPORTED          5u
#define VALIDATE_CONVERSION_NOT_AVAILABLE       6u
#define VALIDATE_INVALID_DRIVE_SPEC             7u
#define VALIDATE_CANT_CDROM                     8u
#define VALIDATE_CANT_NETWORK                   9u
#define VALIDATE_CANNOT_AUTOCHK                 10u
#define VALIDATE_INVALID_TARGET_FS              11u
#define VALIDATE_PC98_BAD_SECTOR_SIZE           12u

/* Statistics slot IDs for autoconv_get_stat() */
#define STAT_PARSES                             0u
#define STAT_PARSE_ERRORS                       1u
#define STAT_VALIDATIONS                        2u
#define STAT_READY                              3u
#define STAT_ALREADY_CONVERTED                  4u
#define STAT_SKIPPED_CHKDSK                     5u
#define STAT_CONVERTED_OK                       6u
#define STAT_CONVERTED_FAIL                     7u
#define STAT_DEREGISTER_BUILDS                  8u
#define STAT_BOOTEX_BUILDS                      9u
#define STAT_COUNT                              10u

/* Buffer sizes (all static to stay clear of the 64 KiB wasm stack) */
#define IO_BUF_CAP                              2048u
#define DRIVE_CAP                               128u
#define FS_CAP                                  32u
#define CVTAREA_CAP                             256u
#define CMD_CAP                                 512u
#define MAX_TOKENS                              24u

static uint8_t  g_io_buf[IO_BUF_CAP];
static uint8_t  g_drive[DRIVE_CAP];
static uint8_t  g_stripped_drive[DRIVE_CAP];
static uint8_t  g_fs[FS_CAP];
static uint8_t  g_cvtarea[CVTAREA_CAP];
static uint8_t  g_dereg_primary[CMD_CAP];
static uint8_t  g_dereg_secondary[CMD_CAP];
static uint8_t  g_bootex_path[CMD_CAP];

static uint32_t g_drive_len;
static uint32_t g_stripped_drive_len;
static uint32_t g_fs_len;
static uint32_t g_cvtarea_len;
static uint32_t g_dereg_primary_len;
static uint32_t g_dereg_secondary_len;
static uint32_t g_bootex_path_len;

static uint32_t g_opts;
static uint32_t g_convert_flags;
static uint32_t g_parse_err;
static uint32_t g_logging_enabled;
static uint32_t g_last_msg_id;
static uint32_t g_last_exit_code;
static uint32_t g_argc;

static uint32_t g_tok_off[MAX_TOKENS];
static uint32_t g_tok_len[MAX_TOKENS];

static uint32_t g_stats[STAT_COUNT];

/* Freestanding byte helpers (avoid clang emitting memset/memcpy imports) */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_alpha(uint8_t c) {
    uint8_t l = ascii_lower(c);
    return (l >= (uint8_t)'a' && l <= (uint8_t)'z') ? 1u : 0u;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_switch_prefix(uint8_t c) {
    return (c == (uint8_t)'/' || c == (uint8_t)'-') ? 1u : 0u;
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t eq_icase(const uint8_t *s, uint32_t slen, const char *lit) {
    uint32_t i;
    uint32_t llen = cstr_len(lit);
    if (slen != llen) {
        return 0u;
    }
    for (i = 0; i < slen; i++) {
        if (ascii_lower(s[i]) != ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t starts_icase(const uint8_t *s, uint32_t slen, const char *lit) {
    uint32_t i;
    uint32_t llen = cstr_len(lit);
    if (slen < llen) {
        return 0u;
    }
    for (i = 0; i < llen; i++) {
        if (ascii_lower(s[i]) != ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t eq_icase_buf(const uint8_t *a, uint32_t alen,
                             const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

/* Split command line in g_io_buf[0..len) into g_tok_off/g_tok_len */
static uint32_t tokenize(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    while (pos < len && count < MAX_TOKENS) {
        uint32_t start;
        while (pos < len && is_space(buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        start = pos;
        while (pos < len && !is_space(buf[pos])) {
            pos++;
        }
        g_tok_off[count] = start;
        g_tok_len[count] = pos - start;
        count++;
    }
    return count;
}

static uint32_t classify_target_bytes(const uint8_t *s, uint32_t len) {
    if (len == 0u) {
        return TARGET_NONE;
    }
    /* NT drive letter: \??\X: */
    if (len == 6u &&
        s[0] == (uint8_t)'\\' && s[1] == (uint8_t)'?' &&
        s[2] == (uint8_t)'?' && s[3] == (uint8_t)'\\' &&
        is_alpha(s[4]) && s[5] == (uint8_t)':') {
        return TARGET_NT_DRIVE_LETTER;
    }
    /* NT GUID volume: \??\Volume{...} */
    if (len >= 12u && starts_icase(s, len, "\\??\\Volume{") &&
        s[len - 1u] == (uint8_t)'}') {
        return TARGET_NT_GUID_VOLUME;
    }
    /* DOS drive letter: X: */
    if (len == 2u && is_alpha(s[0]) && s[1] == (uint8_t)':') {
        return TARGET_DOS_DRIVE_LETTER;
    }
    return TARGET_OTHER_VOLUME;
}

static uint32_t classify_fs_bytes(const uint8_t *s, uint32_t len) {
    if (len == 0u) {
        return FS_UNKNOWN;
    }
    if (eq_icase(s, len, "FAT")) {
        return FS_FAT;
    }
    if (eq_icase(s, len, "FAT32")) {
        return FS_FAT32;
    }
    if (eq_icase(s, len, "NTFS")) {
        return FS_NTFS;
    }
    if (eq_icase(s, len, "OFS")) {
        return FS_OFS;
    }
    return FS_UNSUPPORTED;
}

static void strip_drive_internal(const uint8_t *src, uint32_t len) {
    /* Mirrors IFS_SYSTEM::NtDriveNameToDosDriveName() fallback in autoconv.cxx */
    if (classify_target_bytes(src, len) == TARGET_NT_DRIVE_LETTER) {
        g_stripped_drive[0] = ascii_upper(src[4]);
        g_stripped_drive[1] = (uint8_t)':';
        g_stripped_drive_len = 2u;
        return;
    }
    if (len > DRIVE_CAP) {
        len = DRIVE_CAP;
    }
    copy_bytes(g_stripped_drive, src, len);
    g_stripped_drive_len = len;
}

static void append_bytes(uint8_t *dst, uint32_t *pos, uint32_t cap,
                         const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n && *pos < cap; i++) {
        dst[*pos] = src[i];
        (*pos)++;
    }
}

static void append_cstr(uint8_t *dst, uint32_t *pos, uint32_t cap, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && *pos < cap) {
        dst[*pos] = (uint8_t)s[i];
        (*pos)++;
        i++;
    }
}

static void reset_parse_state(void) {
    zero_bytes(g_drive, DRIVE_CAP);
    zero_bytes(g_stripped_drive, DRIVE_CAP);
    zero_bytes(g_fs, FS_CAP);
    zero_bytes(g_cvtarea, CVTAREA_CAP);
    g_drive_len = 0u;
    g_stripped_drive_len = 0u;
    g_fs_len = 0u;
    g_cvtarea_len = 0u;
    g_opts = 0u;
    g_convert_flags = 0u;
    g_parse_err = AUTOCONV_OK;
    g_logging_enabled = 1u;
    g_last_msg_id = MSG_ID_NONE;
    g_last_exit_code = 1u;
    g_argc = 0u;
}

WASM_EXPORT void autoconv_reset(void) {
    uint32_t i;
    zero_bytes(g_io_buf, IO_BUF_CAP);
    zero_bytes(g_dereg_primary, CMD_CAP);
    zero_bytes(g_dereg_secondary, CMD_CAP);
    zero_bytes(g_bootex_path, CMD_CAP);
    g_dereg_primary_len = 0u;
    g_dereg_secondary_len = 0u;
    g_bootex_path_len = 0u;
    reset_parse_state();
    for (i = 0; i < STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
}

WASM_EXPORT uint32_t autoconv_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_io_buf[0];
}

WASM_EXPORT uint32_t autoconv_get_buf_cap(void) {
    return IO_BUF_CAP;
}

/*
 * Parse an autoconv command line stored at g_io_buf[0..len).
 * Matches base/fs/utils/autoconv/autoconv.cxx main():
 *   AUTOCONV drive-name /FS:target-fs [/V] [/S] [/O] [/CvtArea:name]
 *            [/NoChkdsk] [/NoSecurity] [/Uniqueness]
 * Accepts optional leading "autoconv" token (argv[0]).
 * Returns AUTOCONV_OK (0) or AUTOCONV_ERR_*.
 */
WASM_EXPORT uint32_t autoconv_parse_cmdline(uint32_t len) {
    uint32_t ntok;
    uint32_t start_idx = 0u;
    uint32_t i;

    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    reset_parse_state();
    g_stats[STAT_PARSES]++;

    ntok = tokenize(g_io_buf, len);
    if (ntok == 0u) {
        g_parse_err = AUTOCONV_ERR_TOO_FEW_ARGS;
        g_stats[STAT_PARSE_ERRORS]++;
        return g_parse_err;
    }

    /* Skip optional argv[0] ("autoconv" or "autoconv.exe") */
    if (eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autoconv") ||
        eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autoconv.exe")) {
        start_idx = 1u;
    }

    g_argc = (ntok - start_idx) + 1u;
    if (g_argc < 3u) {
        g_parse_err = AUTOCONV_ERR_TOO_FEW_ARGS;
        g_stats[STAT_PARSE_ERRORS]++;
        return g_parse_err;
    }

    /* First non-program argument is the NT drive name */
    {
        uint32_t doff = g_tok_off[start_idx];
        uint32_t dlen = g_tok_len[start_idx];
        if (dlen == 0u) {
            g_parse_err = AUTOCONV_ERR_EMPTY_DRIVE;
            g_stats[STAT_PARSE_ERRORS]++;
            return g_parse_err;
        }
        if (dlen > DRIVE_CAP) {
            g_parse_err = AUTOCONV_ERR_DRIVE_TOO_LONG;
            g_stats[STAT_PARSE_ERRORS]++;
            return g_parse_err;
        }
        copy_bytes(g_drive, &g_io_buf[doff], dlen);
        g_drive_len = dlen;
        strip_drive_internal(g_drive, g_drive_len);
    }

    /* Parse flags (argv[2..]) matching autoconv.cxx */
    for (i = start_idx + 1u; i < ntok; i++) {
        const uint8_t *arg = &g_io_buf[g_tok_off[i]];
        uint32_t alen = g_tok_len[i];

        if (alen >= 4u && is_switch_prefix(arg[0]) && starts_icase(arg + 1u, alen - 1u, "fs:")) {
            uint32_t vlen = alen - 4u;
            uint32_t j;
            if ((g_opts & AUTOCONV_OPT_HAS_FS) != 0u) {
                g_parse_err = AUTOCONV_ERR_DUP_FS;
                g_stats[STAT_PARSE_ERRORS]++;
                return g_parse_err;
            }
            if (vlen == 0u) {
                g_parse_err = AUTOCONV_ERR_EMPTY_FS;
                g_stats[STAT_PARSE_ERRORS]++;
                return g_parse_err;
            }
            if (vlen > FS_CAP) {
                g_parse_err = AUTOCONV_ERR_FS_TOO_LONG;
                g_stats[STAT_PARSE_ERRORS]++;
                return g_parse_err;
            }
            /* autoconv.cxx calls FileSystemName.Strupr() */
            for (j = 0u; j < vlen; j++) {
                g_fs[j] = ascii_upper(arg[4u + j]);
            }
            g_fs_len = vlen;
            g_opts |= AUTOCONV_OPT_HAS_FS;
        } else if (alen == 2u && is_switch_prefix(arg[0]) && ascii_lower(arg[1]) == (uint8_t)'v') {
            g_opts |= AUTOCONV_OPT_VERBOSE;
        } else if (alen == 2u && is_switch_prefix(arg[0]) && ascii_lower(arg[1]) == (uint8_t)'s') {
            g_opts |= AUTOCONV_OPT_SETUP;
        } else if (alen == 2u && is_switch_prefix(arg[0]) && ascii_lower(arg[1]) == (uint8_t)'o') {
            g_opts |= AUTOCONV_OPT_PAUSE;
        } else if (alen >= 9u && is_switch_prefix(arg[0]) &&
                   starts_icase(arg + 1u, alen - 1u, "cvtarea:")) {
            uint32_t vlen = alen - 9u;
            if ((g_opts & AUTOCONV_OPT_HAS_CVTAREA) != 0u) {
                g_parse_err = AUTOCONV_ERR_DUP_CVTAREA;
                g_stats[STAT_PARSE_ERRORS]++;
                return g_parse_err;
            }
            if (vlen == 0u) {
                g_parse_err = AUTOCONV_ERR_EMPTY_CVTAREA;
                g_stats[STAT_PARSE_ERRORS]++;
                return g_parse_err;
            }
            if (vlen > CVTAREA_CAP) {
                g_parse_err = AUTOCONV_ERR_CVTAREA_TOO_LONG;
                g_stats[STAT_PARSE_ERRORS]++;
                return g_parse_err;
            }
            copy_bytes(g_cvtarea, arg + 9u, vlen);
            g_cvtarea_len = vlen;
            g_opts |= AUTOCONV_OPT_HAS_CVTAREA;
        } else if (alen >= 9u && is_switch_prefix(arg[0]) &&
                   starts_icase(arg + 1u, alen - 1u, "nochkdsk")) {
            g_opts |= AUTOCONV_OPT_NOCHKDSK;
        } else if (alen >= 11u && is_switch_prefix(arg[0]) &&
                   starts_icase(arg + 1u, alen - 1u, "nosecurity")) {
            g_opts |= AUTOCONV_OPT_NOSECURITY;
        } else if (alen >= 11u && is_switch_prefix(arg[0]) &&
                   starts_icase(arg + 1u, alen - 1u, "uniqueness")) {
            g_opts |= AUTOCONV_OPT_UNIQUENESS;
        } else {
            g_parse_err = AUTOCONV_ERR_UNKNOWN_SWITCH;
            g_stats[STAT_PARSE_ERRORS]++;
            return g_parse_err;
        }
    }

    if ((g_opts & AUTOCONV_OPT_HAS_FS) == 0u || g_fs_len == 0u) {
        g_parse_err = AUTOCONV_ERR_NO_FS;
        g_stats[STAT_PARSE_ERRORS]++;
        return g_parse_err;
    }

    /* Build ConvertFATVolume() flags mirroring autoconv.cxx lines 652-654 */
    g_convert_flags = 0u;
    if ((g_opts & AUTOCONV_OPT_VERBOSE) != 0u) {
        g_convert_flags |= CONVERT_VERBOSE_FLAG;
    }
    if ((g_opts & AUTOCONV_OPT_PAUSE) != 0u) {
        g_convert_flags |= CONVERT_PAUSE_FLAG;
    }
    if ((g_opts & AUTOCONV_OPT_NOSECURITY) != 0u) {
        g_convert_flags |= CONVERT_NOSECURITY_FLAG;
    }
    if ((g_opts & AUTOCONV_OPT_NOCHKDSK) != 0u) {
        g_stats[STAT_SKIPPED_CHKDSK]++;
    }

    g_parse_err = AUTOCONV_OK;
    return AUTOCONV_OK;
}

/* Classify a BootExecute registry entry stored at g_io_buf[0..len) */
WASM_EXPORT uint32_t autoconv_classify_boot_exec(uint32_t len) {
    uint32_t ntok;
    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    ntok = tokenize(g_io_buf, len);
    if (ntok == 0u) {
        return BOOTEXEC_OTHER;
    }
    if (eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autoconv") ||
        eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autoconv.exe")) {
        return BOOTEXEC_AUTOCONV;
    }
    if (eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autocheck")) {
        if (ntok >= 2u &&
            (eq_icase(&g_io_buf[g_tok_off[1]], g_tok_len[1], "autoconv") ||
             eq_icase(&g_io_buf[g_tok_off[1]], g_tok_len[1], "autoconv.exe"))) {
            return BOOTEXEC_AUTOCHECK_AUTOCONV;
        }
        return BOOTEXEC_AUTOCHK;
    }
    if (eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autochk") ||
        eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autochk.exe")) {
        return BOOTEXEC_AUTOCHK;
    }
    return BOOTEXEC_OTHER;
}

WASM_EXPORT uint32_t autoconv_classify_target(uint32_t len) {
    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    return classify_target_bytes(g_io_buf, len);
}

WASM_EXPORT uint32_t autoconv_classify_fs(uint32_t len) {
    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    return classify_fs_bytes(g_io_buf, len);
}

WASM_EXPORT uint32_t autoconv_strip_drive_name(uint32_t len) {
    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    strip_drive_internal(g_io_buf, len);
    return g_stripped_drive_len;
}

/* Validate drive type matching DP_DRIVE switch in autoconv.cxx */
WASM_EXPORT uint32_t autoconv_validate_drive_type(uint32_t drive_type) {
    switch (drive_type) {
        case DRIVE_TYPE_UNKNOWN:
            return MSG_ID_CONV_INVALID_DRIVE_SPEC;
        case DRIVE_TYPE_CDROM:
            return MSG_ID_CONV_CANT_CDROM;
        case DRIVE_TYPE_REMOTE:
            return MSG_ID_CONV_CANT_NETWORK;
        case DRIVE_TYPE_REMOVABLE:
        case DRIVE_TYPE_FIXED:
        case DRIVE_TYPE_RAMDISK:
            return MSG_ID_NONE;
        default:
            return MSG_ID_CONV_INVALID_DRIVE_SPEC;
    }
}

/*
 * Preflight conversion validation mirroring main() checks in autoconv.cxx.
 *   is_arc_sys_part: 1 if ARC system partition
 *   current_fs:      FS_* code (FS_UNKNOWN if QueryFileSystemName failed)
 *   target_fs:       FS_* code
 *   fs_enabled:      1 if IFS_SYSTEM::IsFileSystemEnabled(&FileSystemName)
 *   conv_avail:      1 if conversion is available
 *   drive_type:      DRIVE_TYPE_* enum value
 *   chkdsk_ok:       1 if FAT_VOL::ChkDsk passed (ignored if /NoChkdsk set)
 *   phys_sector_sz:  physical sector size in bytes (e.g. 512, 2048 for PC-98)
 */
WASM_EXPORT uint32_t autoconv_validate_conversion(
    uint32_t is_arc_sys_part,
    uint32_t current_fs,
    uint32_t target_fs,
    uint32_t fs_enabled,
    uint32_t conv_avail,
    uint32_t drive_type,
    uint32_t chkdsk_ok,
    uint32_t phys_sector_sz
) {
    g_stats[STAT_VALIDATIONS]++;

    if (is_arc_sys_part != 0u) {
        g_last_msg_id = MSG_ID_CONV_ARC_SYSTEM_PARTITION;
        g_last_exit_code = 1u;
        return VALIDATE_ARC_SYSTEM_PARTITION;
    }
    if (current_fs == FS_UNKNOWN) {
        g_last_msg_id = MSG_ID_FS_NOT_DETERMINED;
        g_last_exit_code = 1u;
        return VALIDATE_FS_NOT_DETERMINED;
    }
    /* PC-98 safeguard in autoconv.cxx: reject 2048-byte physical sectors */
    if (phys_sector_sz == 2048u) {
        g_last_msg_id = MSG_ID_CONV_CONVERSION_FAILED;
        g_last_exit_code = 1u;
        return VALIDATE_PC98_BAD_SECTOR_SIZE;
    }
    if (target_fs == FS_UNKNOWN || target_fs == FS_UNSUPPORTED) {
        g_last_msg_id = MSG_ID_CONV_INVALID_FILESYSTEM;
        g_last_exit_code = 1u;
        return VALIDATE_INVALID_TARGET_FS;
    }
    if (current_fs == target_fs) {
        /* autoconv.cxx disables logging and returns 0 when already converted */
        g_logging_enabled = 0u;
        g_last_msg_id = MSG_ID_NONE;
        g_last_exit_code = 0u;
        g_stats[STAT_ALREADY_CONVERTED]++;
        return VALIDATE_ALREADY_TARGET_FS;
    }
    if (fs_enabled == 0u) {
        g_last_msg_id = MSG_ID_CONVERT_FS_NOT_ENABLED;
        g_last_exit_code = 1u;
        return VALIDATE_TARGET_FS_NOT_ENABLED;
    }
    if (current_fs != FS_FAT && current_fs != FS_FAT32) {
        g_last_msg_id = MSG_ID_FS_NOT_SUPPORTED;
        g_last_exit_code = 1u;
        return VALIDATE_SOURCE_FS_UNSUPPORTED;
    }
    if (conv_avail == 0u) {
        g_last_msg_id = MSG_ID_CONV_CONVERSION_NOT_AVAILABLE;
        g_last_exit_code = 1u;
        return VALIDATE_CONVERSION_NOT_AVAILABLE;
    }
    if (drive_type == DRIVE_TYPE_UNKNOWN) {
        g_last_msg_id = MSG_ID_CONV_INVALID_DRIVE_SPEC;
        g_last_exit_code = 1u;
        return VALIDATE_INVALID_DRIVE_SPEC;
    }
    if (drive_type == DRIVE_TYPE_CDROM) {
        g_last_msg_id = MSG_ID_CONV_CANT_CDROM;
        g_last_exit_code = 1u;
        return VALIDATE_CANT_CDROM;
    }
    if (drive_type == DRIVE_TYPE_REMOTE) {
        g_last_msg_id = MSG_ID_CONV_CANT_NETWORK;
        g_last_exit_code = 1u;
        return VALIDATE_CANT_NETWORK;
    }
    if ((g_opts & AUTOCONV_OPT_NOCHKDSK) == 0u && chkdsk_ok == 0u) {
        g_last_msg_id = MSG_ID_CONV_CANNOT_AUTOCHK;
        g_last_exit_code = 1u;
        return VALIDATE_CANNOT_AUTOCHK;
    }

    g_last_msg_id = MSG_ID_CONV_CONVERTING;
    g_last_exit_code = 0u;
    g_stats[STAT_READY]++;
    return VALIDATE_READY_TO_CONVERT;
}

/* Map CONVERT_STATUS + Converted boolean to MSG_ID_* matching autoconv.cxx */
WASM_EXPORT uint32_t autoconv_map_status_to_msg(uint32_t converted, uint32_t status) {
    if (converted != 0u) {
        return MSG_ID_CONV_CONVERSION_COMPLETE;
    }
    switch (status) {
        case CONVERT_STATUS_CONVERTED:
            return MSG_ID_CONV_CONVERSION_MAYHAVE_FAILED;
        case CONVERT_STATUS_INVALID_FILESYSTEM:
            return MSG_ID_CONV_INVALID_FILESYSTEM;
        case CONVERT_STATUS_CONVERSION_NOT_AVAILABLE:
            return MSG_ID_CONV_CONVERSION_NOT_AVAILABLE;
        case CONVERT_STATUS_NTFS_RESERVED_NAMES:
            return MSG_ID_CONV_NTFS_RESERVED_NAMES;
        case CONVERT_STATUS_WRITE_PROTECTED:
            return MSG_ID_CONV_WRITE_PROTECTED;
        case CONVERT_STATUS_INSUFFICIENT_FREE_SPACE:
        case CONVERT_STATUS_CANNOT_LOCK_DRIVE:
        case CONVERT_STATUS_DRIVE_IS_DIRTY:
        case CONVERT_STATUS_INSUFFICIENT_SPACE:
        case CONVERT_STATUS_ERROR:
        default:
            return MSG_ID_CONV_CONVERSION_FAILED;
    }
}

/* autoconv.cxx returns 0 when Converted is TRUE, 1 otherwise */
WASM_EXPORT uint32_t autoconv_map_status_to_exit(uint32_t converted, uint32_t status) {
    (void)status;
    return (converted != 0u) ? 0u : 1u;
}

WASM_EXPORT uint32_t autoconv_record_result(uint32_t converted, uint32_t status) {
    uint32_t msg = autoconv_map_status_to_msg(converted, status);
    uint32_t rc = autoconv_map_status_to_exit(converted, status);
    g_last_msg_id = msg;
    g_last_exit_code = rc;
    if (converted != 0u) {
        g_stats[STAT_CONVERTED_OK]++;
    } else {
        g_stats[STAT_CONVERTED_FAIL]++;
    }
    return rc;
}

/*
 * Reconstruct DeRegister() strings from autoconv.cxx:
 *   primary:   "autoconv arg1 arg2..."
 *   secondary: "autocheck autoconv arg1 arg2..."
 * Args are read from g_io_buf[0..len).
 * Returns length of primary string.
 */
WASM_EXPORT uint32_t autoconv_build_deregister_cmd(uint32_t len) {
    uint32_t ntok;
    uint32_t start_idx = 0u;
    uint32_t ppos = 0u;
    uint32_t spos = 0u;
    uint32_t i;

    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    ntok = tokenize(g_io_buf, len);
    if (ntok > 0u &&
        (eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autoconv") ||
         eq_icase(&g_io_buf[g_tok_off[0]], g_tok_len[0], "autoconv.exe"))) {
        start_idx = 1u;
    }

    append_cstr(g_dereg_primary, &ppos, CMD_CAP, "autoconv");
    for (i = start_idx; i < ntok; i++) {
        append_cstr(g_dereg_primary, &ppos, CMD_CAP, " ");
        append_bytes(g_dereg_primary, &ppos, CMD_CAP,
                     &g_io_buf[g_tok_off[i]], g_tok_len[i]);
    }
    g_dereg_primary_len = ppos;

    append_cstr(g_dereg_secondary, &spos, CMD_CAP, "autocheck ");
    append_bytes(g_dereg_secondary, &spos, CMD_CAP, g_dereg_primary, g_dereg_primary_len);
    g_dereg_secondary_len = spos;

    g_stats[STAT_DEREGISTER_BUILDS]++;
    return g_dereg_primary_len;
}

/* Reconstruct SaveMessageLog() target "<DriveName>\BOOTEX.LOG" */
WASM_EXPORT uint32_t autoconv_build_bootex_path(uint32_t len) {
    uint32_t pos = 0u;
    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    if (g_logging_enabled == 0u) {
        g_bootex_path_len = 0u;
        return 0u;
    }
    if (len > 0u) {
        append_bytes(g_bootex_path, &pos, CMD_CAP, g_io_buf, len);
    } else if (g_drive_len > 0u) {
        append_bytes(g_bootex_path, &pos, CMD_CAP, g_drive, g_drive_len);
    } else {
        g_bootex_path_len = 0u;
        return 0u;
    }
    append_cstr(g_bootex_path, &pos, CMD_CAP, "\\BOOTEX.LOG");
    g_bootex_path_len = pos;
    g_stats[STAT_BOOTEX_BUILDS]++;
    return pos;
}

/*
 * Copy an internal string buffer into g_io_buf for host reads.
 * which: 0=drive, 1=stripped_drive, 2=fs, 3=cvtarea,
 *        4=dereg_primary, 5=dereg_secondary, 6=bootex_path
 */
WASM_EXPORT uint32_t autoconv_copy_out(uint32_t which) {
    const uint8_t *src = 0;
    uint32_t slen = 0u;
    switch (which) {
        case 0u: src = g_drive;           slen = g_drive_len;           break;
        case 1u: src = g_stripped_drive;  slen = g_stripped_drive_len;  break;
        case 2u: src = g_fs;              slen = g_fs_len;              break;
        case 3u: src = g_cvtarea;         slen = g_cvtarea_len;         break;
        case 4u: src = g_dereg_primary;   slen = g_dereg_primary_len;   break;
        case 5u: src = g_dereg_secondary; slen = g_dereg_secondary_len; break;
        case 6u: src = g_bootex_path;     slen = g_bootex_path_len;     break;
        default: return 0u;
    }
    if (slen > IO_BUF_CAP) {
        slen = IO_BUF_CAP;
    }
    copy_bytes(g_io_buf, src, slen);
    return slen;
}

WASM_EXPORT uint32_t autoconv_get_flags(void)              { return g_opts; }
WASM_EXPORT uint32_t autoconv_get_convert_flags(void)      { return g_convert_flags; }
WASM_EXPORT uint32_t autoconv_get_parse_err(void)          { return g_parse_err; }
WASM_EXPORT uint32_t autoconv_get_argc(void)               { return g_argc; }
WASM_EXPORT uint32_t autoconv_get_drive_len(void)          { return g_drive_len; }
WASM_EXPORT uint32_t autoconv_get_stripped_drive_len(void) { return g_stripped_drive_len; }
WASM_EXPORT uint32_t autoconv_get_fs_len(void)             { return g_fs_len; }
WASM_EXPORT uint32_t autoconv_get_cvtarea_len(void)        { return g_cvtarea_len; }
WASM_EXPORT uint32_t autoconv_get_dereg_primary_len(void)  { return g_dereg_primary_len; }
WASM_EXPORT uint32_t autoconv_get_dereg_secondary_len(void){ return g_dereg_secondary_len; }
WASM_EXPORT uint32_t autoconv_get_bootex_path_len(void)    { return g_bootex_path_len; }
WASM_EXPORT uint32_t autoconv_get_logging_enabled(void)    { return g_logging_enabled; }
WASM_EXPORT uint32_t autoconv_get_last_msg_id(void)        { return g_last_msg_id; }
WASM_EXPORT uint32_t autoconv_get_last_exit_code(void)     { return g_last_exit_code; }
WASM_EXPORT uint32_t autoconv_get_delay_ms(void)           { return AUTOCONV_SETUP_DELAY_MS; }

WASM_EXPORT uint32_t autoconv_get_stat(uint32_t slot) {
    if (slot >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[slot];
}

/* Helper to keep eq_icase_buf referenced when unused by optional builds */
WASM_EXPORT uint32_t autoconv_fs_matches(uint32_t len) {
    if (len > IO_BUF_CAP) {
        len = IO_BUF_CAP;
    }
    return eq_icase_buf(g_io_buf, len, g_fs, g_fs_len);
}
