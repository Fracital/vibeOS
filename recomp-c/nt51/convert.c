/*
 * Standalone freestanding C -> WASM port of NT 5.1 convert.exe
 * FAT-to-NTFS conversion utility parser, validator, and planning engine.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/convert/convert.hxx      (EXIT_*, CONVERT class members)
 *   base/fs/utils/convert/convert.cxx      (ParseCommandLine, ParseArguments,
 *                                           Convert, Schedule, exit mapping)
 *   base/fs/utils/ulib/inc/ifsentry.hxx    (CONVERT_STATUS, CONVERT_*_FLAG)
 *   base/fs/utils/cufat/src/convfat.cxx    (ConvertFAT cache sizing,
 *                                           write-protect/reserved-name checks)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Exit codes from base/fs/utils/convert/convert.hxx */
#define CONV_EXIT_SUCCESS       0u  /* Volume Converted */
#define CONV_EXIT_SCHEDULED     1u  /* Conversion scheduled for next reboot */
#define CONV_EXIT_NOCANDO       2u  /* Specified conversion not available */
#define CONV_EXIT_UNKNOWN       3u  /* Unknown file system */
#define CONV_EXIT_ERROR         4u  /* Conversion error */
#define CONV_EXIT_NOFREESPACE   5u  /* Insufficient free space for conversion */

/* Scheduling status codes from base/fs/utils/convert/convert.cxx */
#define CONV_STATUS_NONE        0u
#define CONV_STATUS_SCHEDULED   1u

/* CONVERT_STATUS enum from base/fs/utils/ulib/inc/ifsentry.hxx */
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

/* Convert option flags from base/fs/utils/ulib/inc/ifsentry.hxx */
#define CONVERT_VERBOSE_FLAG            0x00000001u
#define CONVERT_NOCHKDSK_FLAG           0x00000002u
#define CONVERT_FORCE_DISMOUNT_FLAG     0x00000004u
#define CONVERT_PAUSE_FLAG              0x00000008u
#define CONVERT_NOSECURITY_FLAG         0x00000010u

/* Drive types matching NT/ULIB DRIVE_TYPE used in convert.cxx */
#define CONV_DRIVE_UNKNOWN      0u
#define CONV_DRIVE_REMOVABLE    1u
#define CONV_DRIVE_FIXED        2u
#define CONV_DRIVE_REMOTE       3u
#define CONV_DRIVE_CDROM        4u
#define CONV_DRIVE_RAMDISK      5u

/* Filesystem identifiers for eligibility checks */
#define CONV_FS_UNKNOWN         0u
#define CONV_FS_FAT12           1u
#define CONV_FS_FAT16           2u
#define CONV_FS_FAT32           3u
#define CONV_FS_NTFS            4u

/* Diagnostic error codes for parser/validator reporting */
#define CONV_ERR_NONE               0u
#define CONV_ERR_INVALID_PARAM      1u
#define CONV_ERR_INVALID_DRIVE      2u
#define CONV_ERR_NO_FILESYSTEM      3u
#define CONV_ERR_CANT_CDROM         4u
#define CONV_ERR_CANT_NETWORK       5u
#define CONV_ERR_ARC_SYSTEM_PART    6u
#define CONV_ERR_ALREADY_CONVERTED  7u
#define CONV_ERR_FS_NOT_SUPPORTED   8u
#define CONV_ERR_WRONG_LABEL        9u
#define CONV_ERR_BUFFER_OVERFLOW    10u
#define CONV_ERR_INVALID_CVTAREA    11u

/* Static buffer limits (kept well off the 64 KiB wasm stack) */
#define CONV_IN_BUF_CAP         1024u
#define CONV_OUT_BUF_CAP        1024u
#define CONV_DRIVE_CAP          128u
#define CONV_FS_CAP             32u
#define CONV_CVTAREA_CAP        260u

/* Stat indices for nt51_convert_get_stat() */
#define CONV_STAT_PARSES            0u
#define CONV_STAT_ELIGIBLE          1u
#define CONV_STAT_SCHEDULED         2u
#define CONV_STAT_REJECTED          3u
#define CONV_STAT_LAST_EXIT         4u
#define CONV_STAT_LAST_STATUS       5u
#define CONV_STAT_LAST_REQ_KIB      6u
#define CONV_STAT_LAST_CACHE_KIB    7u
#define CONV_STAT_LAST_ERROR        8u
#define CONV_STAT_LAST_FREE_OK      9u

typedef struct {
    uint32_t flags;
    uint32_t help;
    uint32_t schedule_state;
    uint32_t drive_len;
    uint32_t fs_len;
    uint32_t cvtarea_len;
    uint32_t is_guid_vol;
    uint32_t last_error;
    uint32_t last_exit;
    uint32_t last_status;
    uint32_t last_req_kib;
    uint32_t last_cache_kib;
    uint32_t last_free_ok;
    uint32_t parse_count;
    uint32_t eligible_count;
    uint32_t scheduled_count;
    uint32_t rejected_count;
    uint32_t last_out_len;
} conv_state_t;

static uint8_t g_in_buf[CONV_IN_BUF_CAP];
static uint8_t g_out_buf[CONV_OUT_BUF_CAP];
static uint8_t g_drive[CONV_DRIVE_CAP];
static uint8_t g_fs[CONV_FS_CAP];
static uint8_t g_cvtarea[CONV_CVTAREA_CAP];
static conv_state_t g_state;

/* Static byte helpers to avoid compiler-emitted memcpy/memset imports. */
static void conv_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static uint32_t conv_copy_bytes(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (len >= dst_cap) {
        return 0u;
    }
    for (i = 0u; i < len; ++i) {
        dst[i] = src[i];
    }
    dst[len] = 0u;
    return 1u;
}

static uint32_t conv_append_bytes(uint8_t *dst, uint32_t *pos, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t p = *pos;
    if (p > cap || len >= (cap - p)) {
        return 0u;
    }
    for (i = 0u; i < len; ++i) {
        dst[p + i] = src[i];
    }
    p += len;
    dst[p] = 0u;
    *pos = p;
    return 1u;
}

static uint32_t conv_append_cstr(uint8_t *dst, uint32_t *pos, uint32_t cap, const char *s) {
    uint32_t len = 0u;
    while (s[len] != '\0') {
        ++len;
    }
    return conv_append_bytes(dst, pos, cap, (const uint8_t *)s, len);
}

static uint8_t conv_to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t conv_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t conv_is_alpha(uint8_t c) {
    uint8_t u = conv_to_upper(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t conv_str_eq_ci(const uint8_t *a, uint32_t a_len, const char *b) {
    uint32_t i = 0u;
    while (i < a_len && b[i] != '\0') {
        if (conv_to_upper(a[i]) != conv_to_upper((uint8_t)b[i])) {
            return 0u;
        }
        ++i;
    }
    return (i == a_len && b[i] == '\0') ? 1u : 0u;
}

static uint32_t conv_starts_with_ci(const uint8_t *a, uint32_t a_len, const char *prefix) {
    uint32_t i = 0u;
    while (prefix[i] != '\0') {
        if (i >= a_len) {
            return 0u;
        }
        if (conv_to_upper(a[i]) != conv_to_upper((uint8_t)prefix[i])) {
            return 0u;
        }
        ++i;
    }
    return 1u;
}

static uint32_t conv_validate_drive_spec(const uint8_t *s, uint32_t len, uint32_t *out_is_guid) {
    *out_is_guid = 0u;
    /* Standard drive letter form: "C:" */
    if (len == 2u && conv_is_alpha(s[0]) && s[1] == (uint8_t)':') {
        return 1u;
    }
    /* Volume GUID path form accepted by convert.cxx: "\\?\Volume{...}\" */
    if (len >= 12u &&
        s[0] == (uint8_t)'\\' && s[1] == (uint8_t)'\\' &&
        s[2] == (uint8_t)'?' && s[3] == (uint8_t)'\\' &&
        conv_starts_with_ci(s + 4u, len - 4u, "Volume{")) {
        *out_is_guid = 1u;
        return 1u;
    }
    return 0u;
}

static uint32_t conv_validate_cvtarea_name(const uint8_t *s, uint32_t len) {
    uint32_t i;
    if (len == 0u || len >= CONV_CVTAREA_CAP) {
        return 0u;
    }
    for (i = 0u; i < len; ++i) {
        uint8_t c = s[i];
        /* Disallow path separators and reserved NTFS wildcard characters in filename */
        if (c == 0u || c == (uint8_t)'<' || c == (uint8_t)'>' ||
            c == (uint8_t)':' || c == (uint8_t)'"' || c == (uint8_t)'|' ||
            c == (uint8_t)'?' || c == (uint8_t)'*') {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t conv_classify_fs_token(const uint8_t *s, uint32_t len) {
    if (conv_str_eq_ci(s, len, "FAT")) {
        return CONV_FS_FAT16;
    }
    if (conv_str_eq_ci(s, len, "FAT12")) {
        return CONV_FS_FAT12;
    }
    if (conv_str_eq_ci(s, len, "FAT16")) {
        return CONV_FS_FAT16;
    }
    if (conv_str_eq_ci(s, len, "FAT32")) {
        return CONV_FS_FAT32;
    }
    if (conv_str_eq_ci(s, len, "NTFS")) {
        return CONV_FS_NTFS;
    }
    return CONV_FS_UNKNOWN;
}

WASM_EXPORT
uint32_t nt51_convert_get_in_buf(void) {
    return (uint32_t)(uintptr_t)&g_in_buf[0];
}

WASM_EXPORT
uint32_t nt51_convert_get_out_buf(void) {
    return (uint32_t)(uintptr_t)&g_out_buf[0];
}

WASM_EXPORT
uint32_t nt51_convert_get_state_buf(void) {
    return (uint32_t)(uintptr_t)&g_state;
}

WASM_EXPORT
void nt51_convert_reset(void) {
    conv_zero_bytes(g_drive, CONV_DRIVE_CAP);
    conv_zero_bytes(g_fs, CONV_FS_CAP);
    conv_zero_bytes(g_cvtarea, CONV_CVTAREA_CAP);
    conv_zero_bytes(g_out_buf, CONV_OUT_BUF_CAP);
    conv_zero_bytes((uint8_t *)&g_state, (uint32_t)sizeof(g_state));
}

/*
 * Parse a convert.exe command line from g_in_buf[0..cmd_len].
 * Mirrors CONVERT::ParseCommandLine() and basic checks in
 * CONVERT::ParseArguments() from base/fs/utils/convert/convert.cxx:
 *   drive:              Drive letter (e.g. C:) or GUID volume path
 *   /FS:fsname          Target file system (case-insensitive)
 *   /V                  Verbose mode (CONVERT_VERBOSE_FLAG)
 *   /NoSecurity         Allow everyone access (CONVERT_NOSECURITY_FLAG)
 *   /NoChkdsk           Skip chkdsk (CONVERT_NOCHKDSK_FLAG)
 *   /X                  Force dismount (CONVERT_FORCE_DISMOUNT_FLAG)
 *   /?                  Help
 *   /CVTAREA:filename   Convert zone placeholder file
 */
WASM_EXPORT
uint32_t nt51_convert_parse_cmdline(uint32_t cmd_len) {
    uint32_t pos = 0u;
    uint32_t saw_drive = 0u;
    uint32_t saw_fs = 0u;
    uint32_t i;

    if (cmd_len >= CONV_IN_BUF_CAP) {
        g_state.last_error = CONV_ERR_BUFFER_OVERFLOW;
        g_state.last_exit = CONV_EXIT_ERROR;
        g_state.rejected_count += 1u;
        return CONV_EXIT_ERROR;
    }

    conv_zero_bytes(g_drive, CONV_DRIVE_CAP);
    conv_zero_bytes(g_fs, CONV_FS_CAP);
    conv_zero_bytes(g_cvtarea, CONV_CVTAREA_CAP);
    g_state.flags = 0u;
    g_state.help = 0u;
    g_state.schedule_state = CONV_STATUS_NONE;
    g_state.drive_len = 0u;
    g_state.fs_len = 0u;
    g_state.cvtarea_len = 0u;
    g_state.is_guid_vol = 0u;
    g_state.last_error = CONV_ERR_NONE;
    g_state.parse_count += 1u;

    while (pos < cmd_len) {
        uint32_t start;
        uint32_t end;
        uint32_t tok_len;
        const uint8_t *tok;

        while (pos < cmd_len && conv_is_space(g_in_buf[pos])) {
            ++pos;
        }
        if (pos >= cmd_len) {
            break;
        }

        if (g_in_buf[pos] == (uint8_t)'"') {
            ++pos;
            start = pos;
            while (pos < cmd_len && g_in_buf[pos] != (uint8_t)'"') {
                ++pos;
            }
            end = pos;
            if (pos < cmd_len && g_in_buf[pos] == (uint8_t)'"') {
                ++pos;
            }
        } else {
            start = pos;
            while (pos < cmd_len && !conv_is_space(g_in_buf[pos])) {
                ++pos;
            }
            end = pos;
        }

        tok = &g_in_buf[start];
        tok_len = end - start;
        if (tok_len == 0u) {
            continue;
        }

        /* Skip optional program name token like "convert" or "convert.exe". */
        if (saw_drive == 0u &&
            (conv_str_eq_ci(tok, tok_len, "convert") ||
             conv_str_eq_ci(tok, tok_len, "convert.exe"))) {
            continue;
        }

        if (tok[0] == (uint8_t)'/') {
            if (conv_str_eq_ci(tok, tok_len, "/?")) {
                g_state.help = 1u;
            } else if (conv_str_eq_ci(tok, tok_len, "/V")) {
                g_state.flags |= CONVERT_VERBOSE_FLAG;
            } else if (conv_str_eq_ci(tok, tok_len, "/NOSECURITY")) {
                g_state.flags |= CONVERT_NOSECURITY_FLAG;
            } else if (conv_str_eq_ci(tok, tok_len, "/NOCHKDSK")) {
                g_state.flags |= CONVERT_NOCHKDSK_FLAG;
            } else if (conv_str_eq_ci(tok, tok_len, "/X")) {
                g_state.flags |= CONVERT_FORCE_DISMOUNT_FLAG;
            } else if (conv_starts_with_ci(tok, tok_len, "/FS:")) {
                const uint8_t *val = tok + 4u;
                uint32_t val_len = tok_len - 4u;
                if (val_len == 0u || !conv_copy_bytes(g_fs, CONV_FS_CAP, val, val_len)) {
                    g_state.last_error = CONV_ERR_INVALID_PARAM;
                    g_state.last_exit = CONV_EXIT_ERROR;
                    g_state.rejected_count += 1u;
                    return CONV_EXIT_ERROR;
                }
                for (i = 0u; i < val_len; ++i) {
                    g_fs[i] = conv_to_upper(g_fs[i]);
                }
                g_state.fs_len = val_len;
                saw_fs = 1u;
            } else if (conv_starts_with_ci(tok, tok_len, "/CVTAREA:")) {
                const uint8_t *val = tok + 9u;
                uint32_t val_len = tok_len - 9u;
                if (!conv_validate_cvtarea_name(val, val_len) ||
                    !conv_copy_bytes(g_cvtarea, CONV_CVTAREA_CAP, val, val_len)) {
                    g_state.last_error = CONV_ERR_INVALID_CVTAREA;
                    g_state.last_exit = CONV_EXIT_ERROR;
                    g_state.rejected_count += 1u;
                    return CONV_EXIT_ERROR;
                }
                g_state.cvtarea_len = val_len;
            } else {
                g_state.last_error = CONV_ERR_INVALID_PARAM;
                g_state.last_exit = CONV_EXIT_ERROR;
                g_state.rejected_count += 1u;
                return CONV_EXIT_ERROR;
            }
        } else {
            uint32_t is_guid = 0u;
            if (saw_drive != 0u || !conv_validate_drive_spec(tok, tok_len, &is_guid)) {
                g_state.last_error = CONV_ERR_INVALID_DRIVE;
                g_state.last_exit = CONV_EXIT_ERROR;
                g_state.rejected_count += 1u;
                return CONV_EXIT_ERROR;
            }
            if (!conv_copy_bytes(g_drive, CONV_DRIVE_CAP, tok, tok_len)) {
                g_state.last_error = CONV_ERR_BUFFER_OVERFLOW;
                g_state.last_exit = CONV_EXIT_ERROR;
                g_state.rejected_count += 1u;
                return CONV_EXIT_ERROR;
            }
            if (is_guid == 0u && tok_len == 2u) {
                g_drive[0] = conv_to_upper(g_drive[0]);
            }
            g_state.drive_len = tok_len;
            g_state.is_guid_vol = is_guid;
            saw_drive = 1u;
        }
    }

    if (g_state.help != 0u) {
        g_state.last_exit = CONV_EXIT_SUCCESS;
        return CONV_EXIT_SUCCESS;
    }

    if (saw_drive == 0u) {
        g_state.last_error = CONV_ERR_INVALID_DRIVE;
        g_state.last_exit = CONV_EXIT_ERROR;
        g_state.rejected_count += 1u;
        return CONV_EXIT_ERROR;
    }

    if (saw_fs == 0u) {
        g_state.last_error = CONV_ERR_NO_FILESYSTEM;
        g_state.last_exit = CONV_EXIT_ERROR;
        g_state.rejected_count += 1u;
        return CONV_EXIT_ERROR;
    }

    g_state.last_exit = CONV_EXIT_SUCCESS;
    return CONV_EXIT_SUCCESS;
}

WASM_EXPORT
uint32_t nt51_convert_get_flags(void) {
    return g_state.flags;
}

WASM_EXPORT
uint32_t nt51_convert_is_help(void) {
    return g_state.help;
}

WASM_EXPORT
uint32_t nt51_convert_get_drive_len(void) {
    return g_state.drive_len;
}

WASM_EXPORT
uint32_t nt51_convert_get_fs_len(void) {
    return g_state.fs_len;
}

WASM_EXPORT
uint32_t nt51_convert_get_cvtarea_len(void) {
    return g_state.cvtarea_len;
}

WASM_EXPORT
uint32_t nt51_convert_classify_parsed_fs(void) {
    return conv_classify_fs_token(g_fs, g_state.fs_len);
}

WASM_EXPORT
uint32_t nt51_convert_validate_drive_type(uint32_t drive_type) {
    /* Mirrors switch in CONVERT::ParseArguments() (convert.cxx). */
    switch (drive_type) {
        case CONV_DRIVE_UNKNOWN:
            g_state.last_error = CONV_ERR_INVALID_DRIVE;
            return CONV_EXIT_ERROR;
        case CONV_DRIVE_CDROM:
            g_state.last_error = CONV_ERR_CANT_CDROM;
            return CONV_EXIT_ERROR;
        case CONV_DRIVE_REMOTE:
            g_state.last_error = CONV_ERR_CANT_NETWORK;
            return CONV_EXIT_ERROR;
        case CONV_DRIVE_REMOVABLE:
        case CONV_DRIVE_FIXED:
        case CONV_DRIVE_RAMDISK:
            g_state.last_error = CONV_ERR_NONE;
            return CONV_EXIT_SUCCESS;
        default:
            g_state.last_error = CONV_ERR_INVALID_DRIVE;
            return CONV_EXIT_ERROR;
    }
}

/*
 * Check FAT12/FAT16/FAT32 -> NTFS conversion availability.
 * Returns CONVERT_STATUS_CONVERTED when eligible, otherwise the
 * corresponding CONVERT_STATUS_* error code.
 */
WASM_EXPORT
uint32_t nt51_convert_is_fs_supported(uint32_t src_fs, uint32_t dst_fs) {
    if (src_fs == CONV_FS_UNKNOWN) {
        g_state.last_error = CONV_ERR_FS_NOT_SUPPORTED;
        return CONVERT_STATUS_ERROR;
    }
    if (src_fs == dst_fs) {
        g_state.last_error = CONV_ERR_ALREADY_CONVERTED;
        return CONVERT_STATUS_ERROR;
    }
    if (src_fs != CONV_FS_FAT12 && src_fs != CONV_FS_FAT16 && src_fs != CONV_FS_FAT32) {
        g_state.last_error = CONV_ERR_FS_NOT_SUPPORTED;
        return CONVERT_STATUS_CONVERSION_NOT_AVAILABLE;
    }
    if (dst_fs == CONV_FS_UNKNOWN) {
        return CONVERT_STATUS_INVALID_FILESYSTEM;
    }
    if (dst_fs != CONV_FS_NTFS) {
        return CONVERT_STATUS_CONVERSION_NOT_AVAILABLE;
    }
    g_state.last_error = CONV_ERR_NONE;
    return CONVERT_STATUS_CONVERTED;
}

/*
 * Full eligibility check mirroring CONVERT::Convert() in convert.cxx
 * and early guards in ConvertFAT() in cufat/src/convfat.cxx.
 */
WASM_EXPORT
uint32_t nt51_convert_check_eligibility(
    uint32_t src_fs,
    uint32_t dst_fs,
    uint32_t drive_type,
    uint32_t is_arc_sys,
    uint32_t is_write_protected,
    uint32_t is_dirty,
    uint32_t has_reserved_names,
    uint32_t can_lock,
    uint32_t label_matches
) {
    uint32_t status;

    if (is_arc_sys != 0u) {
        g_state.last_error = CONV_ERR_ARC_SYSTEM_PART;
        g_state.last_status = CONVERT_STATUS_ERROR;
        g_state.rejected_count += 1u;
        return CONVERT_STATUS_ERROR;
    }

    if (nt51_convert_validate_drive_type(drive_type) != CONV_EXIT_SUCCESS) {
        g_state.last_status = CONVERT_STATUS_ERROR;
        g_state.rejected_count += 1u;
        return CONVERT_STATUS_ERROR;
    }

    status = nt51_convert_is_fs_supported(src_fs, dst_fs);
    if (status != CONVERT_STATUS_CONVERTED) {
        g_state.last_status = status;
        g_state.rejected_count += 1u;
        return status;
    }

    /* Non-removable volumes require matching label prompt confirmation. */
    if (drive_type != CONV_DRIVE_REMOVABLE && label_matches == 0u) {
        g_state.last_error = CONV_ERR_WRONG_LABEL;
        g_state.last_status = CONVERT_STATUS_ERROR;
        g_state.rejected_count += 1u;
        return CONVERT_STATUS_ERROR;
    }

    if (is_write_protected != 0u) {
        g_state.last_status = CONVERT_STATUS_WRITE_PROTECTED;
        g_state.rejected_count += 1u;
        return CONVERT_STATUS_WRITE_PROTECTED;
    }

    if (has_reserved_names != 0u) {
        g_state.last_status = CONVERT_STATUS_NTFS_RESERVED_NAMES;
        g_state.rejected_count += 1u;
        return CONVERT_STATUS_NTFS_RESERVED_NAMES;
    }

    if (is_dirty != 0u) {
        g_state.last_status = CONVERT_STATUS_DRIVE_IS_DIRTY;
        g_state.rejected_count += 1u;
        return CONVERT_STATUS_DRIVE_IS_DIRTY;
    }

    if (can_lock == 0u) {
        g_state.last_status = CONVERT_STATUS_CANNOT_LOCK_DRIVE;
        return CONVERT_STATUS_CANNOT_LOCK_DRIVE;
    }

    g_state.last_error = CONV_ERR_NONE;
    g_state.last_status = CONVERT_STATUS_CONVERTED;
    g_state.eligible_count += 1u;
    return CONVERT_STATUS_CONVERTED;
}

/*
 * Map CONVERT_STATUS and post-convert results to convert.exe EXIT_* code.
 * Mirrors the switch block in CONVERT::Convert() (base/fs/utils/convert/convert.cxx).
 */
WASM_EXPORT
uint32_t nt51_convert_map_status_to_exit(
    uint32_t convert_status,
    uint32_t result_ok,
    uint32_t scheduled_ok,
    uint32_t sce_ok,
    uint32_t notify_ok,
    uint32_t uninstall_ok
) {
    uint32_t exit_code;

    g_state.last_status = convert_status;

    if (result_ok != 0u) {
        if (sce_ok != 0u && notify_ok != 0u && uninstall_ok != 0u) {
            exit_code = CONV_EXIT_SUCCESS;
        } else {
            exit_code = CONV_EXIT_ERROR;
        }
        g_state.last_exit = exit_code;
        return exit_code;
    }

    switch (convert_status) {
        case CONVERT_STATUS_CONVERTED:
            /* Inconsistent state: failure returned with CONVERTED status. */
            exit_code = CONV_EXIT_ERROR;
            break;
        case CONVERT_STATUS_INVALID_FILESYSTEM:
            exit_code = CONV_EXIT_UNKNOWN;
            break;
        case CONVERT_STATUS_CONVERSION_NOT_AVAILABLE:
            exit_code = CONV_EXIT_NOCANDO;
            break;
        case CONVERT_STATUS_CANNOT_LOCK_DRIVE:
            if (scheduled_ok != 0u && sce_ok != 0u && uninstall_ok != 0u) {
                g_state.schedule_state = CONV_STATUS_SCHEDULED;
                g_state.scheduled_count += 1u;
                exit_code = CONV_EXIT_SCHEDULED;
            } else {
                exit_code = CONV_EXIT_ERROR;
            }
            break;
        case CONVERT_STATUS_INSUFFICIENT_FREE_SPACE:
            exit_code = CONV_EXIT_NOFREESPACE;
            break;
        case CONVERT_STATUS_NTFS_RESERVED_NAMES:
        case CONVERT_STATUS_WRITE_PROTECTED:
        case CONVERT_STATUS_DRIVE_IS_DIRTY:
        case CONVERT_STATUS_INSUFFICIENT_SPACE:
        case CONVERT_STATUS_ERROR:
        default:
            exit_code = CONV_EXIT_ERROR;
            break;
    }

    g_state.last_exit = exit_code;
    return exit_code;
}

/*
 * Estimate required free space in KiB for converting FAT to NTFS.
 * Accounts for $MFT (~1 KiB per file, min 2048 KiB), $LogFile (2 MiB on
 * small volumes scaling up to 64 MiB), volume bitmap (1 bit per cluster),
 * boot/metadata reserve, and optional /CVTAREA placeholder file.
 * Uses pure 32-bit KiB arithmetic (no 64-bit multiplies).
 */
WASM_EXPORT
uint32_t nt51_convert_estimate_free_space_kib(
    uint32_t vol_size_mib,
    uint32_t free_kib,
    uint32_t file_count,
    uint32_t cluster_bytes,
    uint32_t cvtarea_kib
) {
    uint32_t mft_kib;
    uint32_t logfile_kib;
    uint32_t bitmap_kib;
    uint32_t reserve_kib;
    uint32_t req_kib;
    uint32_t cluster_kib;
    uint32_t clusters;

    if (cluster_bytes < 512u) {
        cluster_bytes = 512u;
    }
    if (cluster_bytes > 65536u) {
        cluster_bytes = 65536u;
    }

    /* $MFT estimate: 1 KiB record per file plus 2048 KiB minimum base. */
    mft_kib = file_count;
    if (mft_kib < 2048u) {
        mft_kib = 2048u;
    }

    /* $LogFile estimate scaled to volume size (2 MiB .. 64 MiB). */
    if (vol_size_mib <= 512u) {
        logfile_kib = 2048u;
    } else if (vol_size_mib <= 4096u) {
        logfile_kib = 4096u;
    } else if (vol_size_mib <= 16384u) {
        logfile_kib = 16384u;
    } else {
        logfile_kib = 65536u;
    }

    /* Volume bitmap: 1 bit per cluster -> vol_kib / (cluster_kib * 8). */
    cluster_kib = cluster_bytes >> 10;
    if (cluster_kib == 0u) {
        /* 512-byte clusters: 2 clusters per KiB -> 1 byte per 4 KiB. */
        clusters = (vol_size_mib > 2047u) ? 0xFFFFFFFFu : (vol_size_mib * 2048u);
    } else {
        uint32_t vol_kib = (vol_size_mib > 4194303u) ? 0xFFFFFFFFu : (vol_size_mib * 1024u);
        clusters = vol_kib / cluster_kib;
    }
    bitmap_kib = (clusters >> 13) + 16u;

    /* Additional metadata / safety reserve (~1% of volume + 1 MiB, capped at 128 MiB). */
    reserve_kib = (vol_size_mib * 10u) + 1024u;
    if (reserve_kib > 131072u) {
        reserve_kib = 131072u;
    }

    /* If /CVTAREA is already allocated, it offsets MFT+LogFile+bitmap demand. */
    req_kib = mft_kib + logfile_kib + bitmap_kib + reserve_kib;
    if (cvtarea_kib >= req_kib) {
        req_kib = reserve_kib;
    } else {
        req_kib -= cvtarea_kib;
    }

    g_state.last_req_kib = req_kib;
    g_state.last_free_ok = (free_kib >= req_kib) ? 1u : 0u;
    if (g_state.last_free_ok == 0u) {
        g_state.last_status = CONVERT_STATUS_INSUFFICIENT_FREE_SPACE;
    }
    return req_kib;
}

/*
 * Cache sizing from ConvertFAT() in base/fs/utils/cufat/src/convfat.cxx:
 *   Reserve 32 MiB for FAT (up to 16 MiB) + two bitmaps (8 MiB each).
 *   Halve remaining RAM; cap at 4 MiB when remaining <= 64 MiB, else 256 MiB.
 * Returns cache size in KiB aligned down to sector_bytes.
 */
WASM_EXPORT
uint32_t nt51_convert_estimate_cache_kib(uint32_t avail_ram_mib, uint32_t sector_bytes) {
    uint32_t rem_mib;
    uint32_t cache_mib;
    uint32_t cache_kib;
    uint32_t sec_kib;

    if (avail_ram_mib <= 32u) {
        g_state.last_cache_kib = 0u;
        return 0u;
    }
    rem_mib = (avail_ram_mib - 32u) >> 1;
    if (rem_mib <= 64u) {
        cache_mib = (rem_mib < 4u) ? rem_mib : 4u;
    } else {
        cache_mib = (rem_mib < 256u) ? rem_mib : 256u;
    }
    cache_kib = cache_mib * 1024u;
    if (sector_bytes >= 1024u) {
        sec_kib = sector_bytes >> 10;
        if (sec_kib > 0u) {
            cache_kib = (cache_kib / sec_kib) * sec_kib;
        }
    }
    g_state.last_cache_kib = cache_kib;
    return cache_kib;
}

/*
 * Build the BootExecute command string in g_out_buf, mirroring
 * CONVERT::Schedule() in base/fs/utils/convert/convert.cxx.
 * Deliberately omits /X because /X is convert.exe-only.
 */
WASM_EXPORT
uint32_t nt51_convert_build_autoconv_cmd(void) {
    uint32_t pos = 0u;

    conv_zero_bytes(g_out_buf, CONV_OUT_BUF_CAP);
    if (g_state.drive_len == 0u || g_state.fs_len == 0u) {
        g_state.last_out_len = 0u;
        return 0u;
    }

    if (!conv_append_cstr(g_out_buf, &pos, CONV_OUT_BUF_CAP, "autocheck autoconv ") ||
        !conv_append_bytes(g_out_buf, &pos, CONV_OUT_BUF_CAP, g_drive, g_state.drive_len) ||
        !conv_append_cstr(g_out_buf, &pos, CONV_OUT_BUF_CAP, " /FS:") ||
        !conv_append_bytes(g_out_buf, &pos, CONV_OUT_BUF_CAP, g_fs, g_state.fs_len)) {
        g_state.last_error = CONV_ERR_BUFFER_OVERFLOW;
        g_state.last_out_len = 0u;
        return 0u;
    }

    if (g_state.cvtarea_len > 0u) {
        if (!conv_append_cstr(g_out_buf, &pos, CONV_OUT_BUF_CAP, " /CVTAREA:") ||
            !conv_append_bytes(g_out_buf, &pos, CONV_OUT_BUF_CAP, g_cvtarea, g_state.cvtarea_len)) {
            g_state.last_error = CONV_ERR_BUFFER_OVERFLOW;
            g_state.last_out_len = 0u;
            return 0u;
        }
    }

    if ((g_state.flags & CONVERT_NOCHKDSK_FLAG) != 0u) {
        if (!conv_append_cstr(g_out_buf, &pos, CONV_OUT_BUF_CAP, " /NoChkdsk")) {
            g_state.last_error = CONV_ERR_BUFFER_OVERFLOW;
            g_state.last_out_len = 0u;
            return 0u;
        }
    }

    if ((g_state.flags & CONVERT_VERBOSE_FLAG) != 0u) {
        if (!conv_append_cstr(g_out_buf, &pos, CONV_OUT_BUF_CAP, " /V")) {
            g_state.last_error = CONV_ERR_BUFFER_OVERFLOW;
            g_state.last_out_len = 0u;
            return 0u;
        }
    }

    if ((g_state.flags & CONVERT_NOSECURITY_FLAG) != 0u) {
        if (!conv_append_cstr(g_out_buf, &pos, CONV_OUT_BUF_CAP, " /NoSecurity")) {
            g_state.last_error = CONV_ERR_BUFFER_OVERFLOW;
            g_state.last_out_len = 0u;
            return 0u;
        }
    }

    g_state.last_out_len = pos;
    return pos;
}

WASM_EXPORT
uint32_t nt51_convert_copy_drive_to_out(void) {
    if (!conv_copy_bytes(g_out_buf, CONV_OUT_BUF_CAP, g_drive, g_state.drive_len)) {
        return 0u;
    }
    return g_state.drive_len;
}

WASM_EXPORT
uint32_t nt51_convert_copy_fs_to_out(void) {
    if (!conv_copy_bytes(g_out_buf, CONV_OUT_BUF_CAP, g_fs, g_state.fs_len)) {
        return 0u;
    }
    return g_state.fs_len;
}

WASM_EXPORT
uint32_t nt51_convert_copy_cvtarea_to_out(void) {
    if (!conv_copy_bytes(g_out_buf, CONV_OUT_BUF_CAP, g_cvtarea, g_state.cvtarea_len)) {
        return 0u;
    }
    return g_state.cvtarea_len;
}

WASM_EXPORT
uint32_t nt51_convert_get_stat(uint32_t index) {
    switch (index) {
        case CONV_STAT_PARSES:          return g_state.parse_count;
        case CONV_STAT_ELIGIBLE:        return g_state.eligible_count;
        case CONV_STAT_SCHEDULED:       return g_state.scheduled_count;
        case CONV_STAT_REJECTED:        return g_state.rejected_count;
        case CONV_STAT_LAST_EXIT:       return g_state.last_exit;
        case CONV_STAT_LAST_STATUS:     return g_state.last_status;
        case CONV_STAT_LAST_REQ_KIB:    return g_state.last_req_kib;
        case CONV_STAT_LAST_CACHE_KIB:  return g_state.last_cache_kib;
        case CONV_STAT_LAST_ERROR:      return g_state.last_error;
        case CONV_STAT_LAST_FREE_OK:    return g_state.last_free_ok;
        default:                        return 0u;
    }
}
