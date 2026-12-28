/*
 * Standalone freestanding C->WASM port of NT 5.1 chkdsk.exe
 * command-line parser, validator, FMIFS/IFS flag mapper, log-file size
 * checker, and exit-code engine.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/chkdsk/chkdsk.cxx
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/ulib/inc/ifsentry.hxx
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/ifsutil/inc/supera.hxx
 *
 * Freestanding constraints: no libc, no imports, no 64-bit math, no large
 * stack buffers, no struct copies that emit memcpy/memset. All exported
 * parameters use uint32_t or uint8_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/*
 * Exit codes from base/fs/utils/ifsutil/inc/supera.hxx (lines 50-56).
 * Precedence order (highest first): 3 > 1 > 2 > 0.
 */
#define CHKDSK_EXIT_SUCCESS         0u
#define CHKDSK_EXIT_ERRS_FIXED      1u
#define CHKDSK_EXIT_MINOR_ERRS      2u
#define CHKDSK_EXIT_CLEANUP_WORK    2u
#define CHKDSK_EXIT_COULD_NOT_CHK   3u
#define CHKDSK_EXIT_ERRS_NOT_FIXED  3u
#define CHKDSK_EXIT_COULD_NOT_FIX   3u

/*
 * CHKDSKEX_FN_PARAM flag bits from base/fs/utils/ulib/inc/ifsentry.hxx
 * (lines 47-90).
 */
#define CHKDSK_VERBOSE              0x00000001u
#define CHKDSK_RECOVER_FREE_SPACE   0x00000002u
#define CHKDSK_RECOVER_ALLOC_SPACE  0x00000004u
#define CHKDSK_RECOVER              (CHKDSK_RECOVER_FREE_SPACE | CHKDSK_RECOVER_ALLOC_SPACE)
#define CHKDSK_EXTEND               0x00000008u
#define CHKDSK_DOWNGRADE            0x00000010u
#define CHKDSK_ENABLE_UPGRADE       0x00000020u
#define CHKDSK_RESIZE_LOGFILE       0x00000040u
#define CHKDSK_CHECK_IF_DIRTY       0x00000080u
#define CHKDSK_FORCE                0x00000100u
#define CHKDSK_SKIP_INDEX_SCAN      0x00000200u
#define CHKDSK_SKIP_CYCLE_SCAN      0x00000400u
#define CHKDSK_ALGORITHM_SPECIFIED  0x00000800u

/* base/fs/utils/ulib/inc/ifsentry.hxx line 95 */
#define CHKDSK_MAX_ALGORITHM_VALUE  50u

/* base/fs/utils/chkdsk/chkdsk.cxx lines 505, 532-533 */
#define CHKDSK_PARAM_MAJOR          1u
#define CHKDSK_PARAM_MINOR          1u
#define CHKDSK_MAX_LOGFILE_KB       (0xFFFFFFFFu / 1024u)

/* DRIVE_TYPE enum from base/fs/utils/ulib/inc/ifsentry.hxx (lines 35-42) */
#define CHKDSK_DRIVE_UNKNOWN        0u
#define CHKDSK_DRIVE_REMOVABLE      1u
#define CHKDSK_DRIVE_FIXED          2u
#define CHKDSK_DRIVE_REMOTE         3u
#define CHKDSK_DRIVE_CDROM          4u
#define CHKDSK_DRIVE_RAMDISK        5u

/* Normalized file-system identifiers (chkdsk.cxx lines 373-390) */
#define CHKDSK_FS_UNKNOWN           0u
#define CHKDSK_FS_FAT               1u
#define CHKDSK_FS_FAT32             2u
#define CHKDSK_FS_NTFS              3u
#define CHKDSK_FS_OTHER             4u

/* Diagnostic error codes corresponding to MSG_CHK_* paths in chkdsk.cxx */
#define CHKDSK_ERR_NONE                         0u
#define CHKDSK_ERR_HELP_REQUESTED               1u
#define CHKDSK_ERR_INVALID_PARAMETER            2u
#define CHKDSK_ERR_BAD_DRIVE_PATH_FILENAME      3u
#define CHKDSK_ERR_CANT_NETWORK                 4u
#define CHKDSK_ERR_CANT_LOCK_FLOPPY             5u
#define CHKDSK_ERR_ALGORITHM_AND_SKIP_INDEX     6u
#define CHKDSK_ERR_INCORRECT_ALGORITHM          7u
#define CHKDSK_ERR_SKIP_INDEX_NOT_NTFS          8u
#define CHKDSK_ERR_SKIP_CYCLE_NOT_NTFS          9u
#define CHKDSK_ERR_LOGFILE_NOT_NTFS             10u
#define CHKDSK_ERR_WONT_ZERO_LOGFILE            11u
#define CHKDSK_ERR_LOGFILE_TOO_BIG              12u
#define CHKDSK_ERR_FS_NOT_SUPPORTED             13u
#define CHKDSK_ERR_NEGATIVE_LOGFILE             14u

#define CHKDSK_BUFFER_CAP           1024u

typedef struct {
    uint32_t help;
    uint32_t force;
    uint32_t fix_flag;
    uint32_t effective_fix;
    uint32_t verbose;
    uint32_t recover;
    uint32_t skip_index;
    uint32_t skip_cycle;
    uint32_t algorithm_set;
    uint32_t algorithm_negative;
    uint32_t algorithm_overflow;
    uint32_t algorithm_bad_syntax;
    uint32_t algorithm;
    uint32_t resize_flag;
    uint32_t resize_long_set;
    uint32_t logfile_negative;
    uint32_t logfile_overflow;
    uint32_t logfile_bad_syntax;
    uint32_t logfile_size_kb;
    uint32_t logfile_size_bytes;
    uint32_t flags;
    uint32_t drive_letter;
    uint32_t has_drive;
    uint32_t has_path;
    uint32_t is_guid_vol;
    uint32_t lock_warning;
    uint32_t switch_count;
    uint32_t last_error;
    uint32_t last_exit_status;
    uint32_t invalid_arg_offset;
    uint32_t invalid_arg_len;
    uint32_t stats_parses;
    uint32_t stats_valid_runs;
    uint32_t stats_errors;
} chkdsk_state_t;

static chkdsk_state_t g_state;
static uint8_t g_io_buf[CHKDSK_BUFFER_CAP];
static const uint8_t g_dll_ufat[]  = { 'U', 'F', 'A', 'T', 0 };
static const uint8_t g_dll_untfs[] = { 'U', 'N', 'T', 'F', 'S', 0 };
static const uint8_t g_dll_empty[] = { 0 };

static void chk_zero_u32_fields(void) {
    g_state.help = 0u;
    g_state.force = 0u;
    g_state.fix_flag = 0u;
    g_state.effective_fix = 0u;
    g_state.verbose = 0u;
    g_state.recover = 0u;
    g_state.skip_index = 0u;
    g_state.skip_cycle = 0u;
    g_state.algorithm_set = 0u;
    g_state.algorithm_negative = 0u;
    g_state.algorithm_overflow = 0u;
    g_state.algorithm_bad_syntax = 0u;
    g_state.algorithm = 0u;
    g_state.resize_flag = 0u;
    g_state.resize_long_set = 0u;
    g_state.logfile_negative = 0u;
    g_state.logfile_overflow = 0u;
    g_state.logfile_bad_syntax = 0u;
    g_state.logfile_size_kb = 0u;
    g_state.logfile_size_bytes = 0u;
    g_state.flags = 0u;
    g_state.drive_letter = 0u;
    g_state.has_drive = 0u;
    g_state.has_path = 0u;
    g_state.is_guid_vol = 0u;
    g_state.lock_warning = 0u;
    g_state.switch_count = 0u;
    g_state.last_error = CHKDSK_ERR_NONE;
    g_state.last_exit_status = CHKDSK_EXIT_SUCCESS;
    g_state.invalid_arg_offset = 0u;
    g_state.invalid_arg_len = 0u;
}

static uint8_t chk_to_upper(uint8_t c) {
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(c - ('a' - 'A'));
    }
    return c;
}

static uint32_t chk_is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t chk_is_alpha(uint8_t c) {
    uint8_t u = chk_to_upper(c);
    return (u >= 'A' && u <= 'Z') ? 1u : 0u;
}

static uint32_t chk_is_digit(uint8_t c) {
    return (c >= '0' && c <= '9') ? 1u : 0u;
}

/*
 * Parse a decimal integer after "/I:" or "/L:".
 * Returns 1 on valid digits, 0 on bad syntax.
 * Sets *out_neg if a leading '-' is seen, *out_ovf if value > 0xFFFFFFFFu.
 */
static uint32_t chk_parse_dec(const uint8_t *s, uint32_t start, uint32_t end,
                              uint32_t *out_val, uint32_t *out_neg, uint32_t *out_ovf) {
    uint32_t i = start;
    uint32_t neg = 0u;
    uint32_t val = 0u;
    uint32_t ovf = 0u;
    uint32_t digits = 0u;

    *out_val = 0u;
    *out_neg = 0u;
    *out_ovf = 0u;

    if (i >= end) {
        return 0u;
    }
    if (s[i] == '-') {
        neg = 1u;
        i++;
    } else if (s[i] == '+') {
        i++;
    }
    if (i >= end) {
        return 0u;
    }

    while (i < end) {
        uint8_t c = s[i];
        uint32_t d;
        if (!chk_is_digit(c)) {
            return 0u;
        }
        d = (uint32_t)(c - '0');
        if (!ovf) {
            if (val > 429496729u || (val == 429496729u && d > 5u)) {
                ovf = 1u;
                val = 0xFFFFFFFFu;
            } else {
                val = val * 10u + d;
            }
        }
        digits++;
        i++;
    }

    if (digits == 0u) {
        return 0u;
    }
    *out_val = val;
    *out_neg = neg;
    *out_ovf = ovf;
    return 1u;
}

static uint32_t chk_eq_ci_lit(const uint8_t *s, uint32_t len, const uint8_t *lit, uint32_t lit_len) {
    uint32_t i;
    if (len != lit_len) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (chk_to_upper(s[i]) != chk_to_upper(lit[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t chk_starts_with_guid_vol(const uint8_t *s, uint32_t start, uint32_t len) {
    /* Match "\\?\Volume{" prefix (11 bytes) used in NT 5.1 GUID volume names. */
    static const uint8_t prefix[11] = {
        '\\', '\\', '?', '\\', 'V', 'O', 'L', 'U', 'M', 'E', '{'
    };
    uint32_t i;
    if (len < 11u) {
        return 0u;
    }
    for (i = 0u; i < 11u; i++) {
        if (chk_to_upper(s[start + i]) != prefix[i]) {
            return 0u;
        }
    }
    return 1u;
}

/* Exit-code constants and helpers (supera.hxx lines 47-66) */

WASM_EXPORT uint32_t chkdsk_exit_success(void) {
    return CHKDSK_EXIT_SUCCESS;
}

WASM_EXPORT uint32_t chkdsk_exit_errs_fixed(void) {
    return CHKDSK_EXIT_ERRS_FIXED;
}

WASM_EXPORT uint32_t chkdsk_exit_minor_errs(void) {
    return CHKDSK_EXIT_MINOR_ERRS;
}

WASM_EXPORT uint32_t chkdsk_exit_could_not_chk(void) {
    return CHKDSK_EXIT_COULD_NOT_CHK;
}

WASM_EXPORT uint32_t chkdsk_max_algorithm_value(void) {
    return CHKDSK_MAX_ALGORITHM_VALUE;
}

WASM_EXPORT uint32_t chkdsk_max_logfile_kb(void) {
    return CHKDSK_MAX_LOGFILE_KB;
}

WASM_EXPORT uint32_t chkdsk_param_version(void) {
    return (CHKDSK_PARAM_MAJOR << 8) | CHKDSK_PARAM_MINOR;
}

/*
 * Precedence from supera.hxx comment: 3 > 1 > 2 > 0.
 */
WASM_EXPORT uint32_t chkdsk_exit_precedence(uint32_t exit_code) {
    if (exit_code == CHKDSK_EXIT_COULD_NOT_CHK) {
        return 3u;
    }
    if (exit_code == CHKDSK_EXIT_ERRS_FIXED) {
        return 2u;
    }
    if (exit_code == CHKDSK_EXIT_MINOR_ERRS) {
        return 1u;
    }
    if (exit_code == CHKDSK_EXIT_SUCCESS) {
        return 0u;
    }
    return 3u;
}

WASM_EXPORT uint32_t chkdsk_merge_exit_status(uint32_t current, uint32_t next) {
    if (chkdsk_exit_precedence(next) > chkdsk_exit_precedence(current)) {
        return next;
    }
    return current;
}

/*
 * Mirrors UPDATE_EXIT_STATUS_FIXED(x, y) in supera.hxx lines 63-66.
 */
WASM_EXPORT uint32_t chkdsk_update_exit_status_fixed(uint32_t stage_status, uint32_t current_exit) {
    if (stage_status != CHKDSK_EXIT_SUCCESS && current_exit != CHKDSK_EXIT_ERRS_NOT_FIXED) {
        return CHKDSK_EXIT_ERRS_FIXED;
    }
    return current_exit;
}

/*
 * Mirrors chkdsk.cxx lines 595-597: read-only mode cannot report ERRS_FIXED.
 */
WASM_EXPORT uint32_t chkdsk_finalize_exit_status(uint32_t raw_exit_status, uint32_t fix) {
    if (raw_exit_status == CHKDSK_EXIT_ERRS_FIXED && fix == 0u) {
        return CHKDSK_EXIT_ERRS_NOT_FIXED;
    }
    return raw_exit_status;
}

/* Shared scratch buffer for passing strings from JS without malloc. */

WASM_EXPORT uint32_t chkdsk_get_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t chkdsk_get_buffer_cap(void) {
    return CHKDSK_BUFFER_CAP;
}

WASM_EXPORT void chkdsk_reset(void) {
    uint32_t i;
    chk_zero_u32_fields();
    g_state.stats_parses = 0u;
    g_state.stats_valid_runs = 0u;
    g_state.stats_errors = 0u;
    for (i = 0u; i < CHKDSK_BUFFER_CAP; i++) {
        g_io_buf[i] = 0u;
    }
}

/*
 * File system classification and normalization (chkdsk.cxx lines 373-390).
 */
WASM_EXPORT uint32_t chkdsk_classify_fs(uint32_t ptr, uint32_t len) {
    static const uint8_t s_fat[3]   = { 'F', 'A', 'T' };
    static const uint8_t s_fat32[5] = { 'F', 'A', 'T', '3', '2' };
    static const uint8_t s_ntfs[4]  = { 'N', 'T', 'F', 'S' };
    const uint8_t *s;

    if (len == 0u || len > CHKDSK_BUFFER_CAP) {
        return CHKDSK_FS_UNKNOWN;
    }
    s = (const uint8_t *)(uintptr_t)ptr;
    if (chk_eq_ci_lit(s, len, s_ntfs, 4u)) {
        return CHKDSK_FS_NTFS;
    }
    if (chk_eq_ci_lit(s, len, s_fat32, 5u)) {
        return CHKDSK_FS_FAT32;
    }
    if (chk_eq_ci_lit(s, len, s_fat, 3u)) {
        return CHKDSK_FS_FAT;
    }
    return CHKDSK_FS_OTHER;
}

WASM_EXPORT uint32_t chkdsk_normalize_fs(uint32_t fs_id) {
    /* FAT32 maps to FAT / UFAT.DLL (chkdsk.cxx lines 387-389). */
    if (fs_id == CHKDSK_FS_FAT32) {
        return CHKDSK_FS_FAT;
    }
    return fs_id;
}

WASM_EXPORT uint32_t chkdsk_get_ifs_dll_ptr(uint32_t fs_id) {
    uint32_t norm = chkdsk_normalize_fs(fs_id);
    if (norm == CHKDSK_FS_FAT) {
        return (uint32_t)(uintptr_t)g_dll_ufat;
    }
    if (norm == CHKDSK_FS_NTFS) {
        return (uint32_t)(uintptr_t)g_dll_untfs;
    }
    return (uint32_t)(uintptr_t)g_dll_empty;
}

WASM_EXPORT uint32_t chkdsk_get_ifs_dll_len(uint32_t fs_id) {
    uint32_t norm = chkdsk_normalize_fs(fs_id);
    if (norm == CHKDSK_FS_FAT) {
        return 4u;
    }
    if (norm == CHKDSK_FS_NTFS) {
        return 5u;
    }
    return 0u;
}

/*
 * Drive type check from chkdsk.cxx lines 301-320.
 * RemoteDrive (3) is rejected with CHKDSK_ERR_CANT_NETWORK.
 */
WASM_EXPORT uint32_t chkdsk_validate_drive_type(uint32_t drive_type) {
    if (drive_type == CHKDSK_DRIVE_REMOTE) {
        return CHKDSK_ERR_CANT_NETWORK;
    }
    return CHKDSK_ERR_NONE;
}

/*
 * Log-file size helpers (chkdsk.cxx lines 488-514).
 */
WASM_EXPORT uint32_t chkdsk_clamp_logfile_kb(uint32_t kb) {
    if (kb > CHKDSK_MAX_LOGFILE_KB) {
        return CHKDSK_MAX_LOGFILE_KB;
    }
    return kb;
}

WASM_EXPORT uint32_t chkdsk_logfile_kb_to_bytes(uint32_t kb) {
    if (kb == 0u) {
        return 0u;
    }
    if (kb > CHKDSK_MAX_LOGFILE_KB) {
        return 0xFFFFFFFFu;
    }
    return kb * 1024u;
}

WASM_EXPORT uint32_t chkdsk_validate_logfile_kb(uint32_t kb, uint32_t is_ntfs) {
    if (is_ntfs == 0u) {
        return CHKDSK_ERR_LOGFILE_NOT_NTFS;
    }
    if (kb == 0u) {
        return CHKDSK_ERR_WONT_ZERO_LOGFILE;
    }
    if (kb > CHKDSK_MAX_LOGFILE_KB) {
        return CHKDSK_ERR_LOGFILE_TOO_BIG;
    }
    return CHKDSK_ERR_NONE;
}

/*
 * Map switch character to CHKDSKEX_FN_PARAM.Flags bit from ifsentry.hxx.
 */
WASM_EXPORT uint32_t chkdsk_switch_to_flag(uint8_t switch_char) {
    uint8_t u = chk_to_upper(switch_char);
    switch (u) {
        case 'V': return CHKDSK_VERBOSE;
        case 'R': return CHKDSK_RECOVER;
        case 'X': return CHKDSK_FORCE;
        case 'L': return CHKDSK_RESIZE_LOGFILE;
        case 'I': return CHKDSK_SKIP_INDEX_SCAN;
        case 'C': return CHKDSK_SKIP_CYCLE_SCAN;
        case 'A': return CHKDSK_ALGORITHM_SPECIFIED;
        default:  return 0u;
    }
}

/*
 * Build CHKDSKEX_FN_PARAM.Flags from the currently parsed state
 * (chkdsk.cxx lines 534-540).
 */
static uint32_t chk_build_flags(void) {
    uint32_t f = 0u;
    if (g_state.verbose) {
        f |= CHKDSK_VERBOSE;
    }
    if (g_state.recover) {
        f |= CHKDSK_RECOVER;
    }
    if (g_state.force) {
        f |= CHKDSK_FORCE;
    }
    if (g_state.resize_flag) {
        f |= CHKDSK_RESIZE_LOGFILE;
    }
    if (g_state.skip_index) {
        f |= CHKDSK_SKIP_INDEX_SCAN;
    }
    if (g_state.skip_cycle) {
        f |= CHKDSK_SKIP_CYCLE_SCAN;
    }
    if (g_state.algorithm_set) {
        f |= CHKDSK_ALGORITHM_SPECIFIED;
    }
    return f;
}

/*
 * Parse a chkdsk command line (without program name prefix, or callers may
 * pass only arguments). Case-insensitive, matching chkdsk.cxx lines 134-160.
 *
 * Returns CHKDSK_ERR_NONE on syntactic success, CHKDSK_ERR_HELP_REQUESTED
 * if /? was present, or CHKDSK_ERR_INVALID_PARAMETER on unknown switch.
 */
WASM_EXPORT uint32_t chkdsk_parse_cmdline(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = 0u;
    uint32_t path_seen = 0u;

    chk_zero_u32_fields();
    g_state.stats_parses++;

    if (len > CHKDSK_BUFFER_CAP) {
        g_state.last_error = CHKDSK_ERR_INVALID_PARAMETER;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        g_state.stats_errors++;
        return CHKDSK_ERR_INVALID_PARAMETER;
    }

    while (i < len) {
        uint32_t tok_start;
        uint32_t tok_end;
        uint32_t tok_len;

        while (i < len && chk_is_space(s[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }

        tok_start = i;
        if (s[i] == '"') {
            i++;
            tok_start = i;
            while (i < len && s[i] != '"') {
                i++;
            }
            tok_end = i;
            if (i < len && s[i] == '"') {
                i++;
            }
        } else {
            while (i < len && !chk_is_space(s[i])) {
                i++;
            }
            tok_end = i;
        }

        tok_len = tok_end - tok_start;
        if (tok_len == 0u) {
            continue;
        }

        if (s[tok_start] == '/') {
            uint8_t sw;
            if (tok_len < 2u) {
                g_state.last_error = CHKDSK_ERR_INVALID_PARAMETER;
                g_state.invalid_arg_offset = tok_start;
                g_state.invalid_arg_len = tok_len;
                g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
                g_state.stats_errors++;
                return CHKDSK_ERR_INVALID_PARAMETER;
            }
            sw = chk_to_upper(s[tok_start + 1u]);
            g_state.switch_count++;

            if (sw == '?' && tok_len == 2u) {
                g_state.help = 1u;
            } else if (sw == 'X' && tok_len == 2u) {
                g_state.force = 1u;
            } else if (sw == 'F' && tok_len == 2u) {
                g_state.fix_flag = 1u;
            } else if (sw == 'V' && tok_len == 2u) {
                g_state.verbose = 1u;
            } else if (sw == 'R' && tok_len == 2u) {
                g_state.recover = 1u;
            } else if (sw == 'C' && tok_len == 2u) {
                g_state.skip_cycle = 1u;
            } else if (sw == 'I' && tok_len == 2u) {
                g_state.skip_index = 1u;
            } else if (sw == 'I' && tok_len >= 3u && s[tok_start + 2u] == ':') {
                uint32_t val = 0u;
                uint32_t neg = 0u;
                uint32_t ovf = 0u;
                g_state.algorithm_set = 1u;
                if (!chk_parse_dec(s, tok_start + 3u, tok_end, &val, &neg, &ovf)) {
                    g_state.algorithm_bad_syntax = 1u;
                    g_state.last_error = CHKDSK_ERR_INVALID_PARAMETER;
                    g_state.invalid_arg_offset = tok_start;
                    g_state.invalid_arg_len = tok_len;
                    g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
                    g_state.stats_errors++;
                    return CHKDSK_ERR_INVALID_PARAMETER;
                }
                g_state.algorithm_negative = neg;
                g_state.algorithm_overflow = ovf;
                g_state.algorithm = val;
            } else if (sw == 'L' && tok_len == 2u) {
                g_state.resize_flag = 1u;
            } else if (sw == 'L' && tok_len >= 3u && s[tok_start + 2u] == ':') {
                uint32_t val = 0u;
                uint32_t neg = 0u;
                uint32_t ovf = 0u;
                g_state.resize_flag = 1u;
                g_state.resize_long_set = 1u;
                if (!chk_parse_dec(s, tok_start + 3u, tok_end, &val, &neg, &ovf)) {
                    g_state.logfile_bad_syntax = 1u;
                    g_state.last_error = CHKDSK_ERR_INVALID_PARAMETER;
                    g_state.invalid_arg_offset = tok_start;
                    g_state.invalid_arg_len = tok_len;
                    g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
                    g_state.stats_errors++;
                    return CHKDSK_ERR_INVALID_PARAMETER;
                }
                g_state.logfile_negative = neg;
                g_state.logfile_overflow = ovf;
                g_state.logfile_size_kb = val;
            } else {
                g_state.last_error = CHKDSK_ERR_INVALID_PARAMETER;
                g_state.invalid_arg_offset = tok_start;
                g_state.invalid_arg_len = tok_len;
                g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
                g_state.stats_errors++;
                return CHKDSK_ERR_INVALID_PARAMETER;
            }
        } else {
            /* Only one path argument is accepted by ArgumentPath in chkdsk.cxx. */
            if (path_seen) {
                g_state.last_error = CHKDSK_ERR_INVALID_PARAMETER;
                g_state.invalid_arg_offset = tok_start;
                g_state.invalid_arg_len = tok_len;
                g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
                g_state.stats_errors++;
                return CHKDSK_ERR_INVALID_PARAMETER;
            }
            path_seen = 1u;

            if (chk_starts_with_guid_vol(s, tok_start, tok_len)) {
                g_state.is_guid_vol = 1u;
                g_state.has_drive = 1u;
                g_state.has_path = 0u;
            } else if (tok_len >= 2u && chk_is_alpha(s[tok_start]) && s[tok_start + 1u] == ':') {
                g_state.has_drive = 1u;
                g_state.drive_letter = (uint32_t)chk_to_upper(s[tok_start]);
                if (tok_len == 2u) {
                    g_state.has_path = 0u;
                } else if (tok_len == 3u && (s[tok_start + 2u] == '\\' || s[tok_start + 2u] == '/')) {
                    g_state.has_path = 0u;
                } else {
                    g_state.has_path = 1u;
                }
            } else {
                g_state.has_path = 1u;
            }
        }
    }

    /* /R ==> /F, /X ==> /F (chkdsk.cxx lines 327-332) */
    g_state.effective_fix = (g_state.fix_flag || g_state.force || g_state.recover) ? 1u : 0u;
    g_state.flags = chk_build_flags();

    if (g_state.help) {
        g_state.last_error = CHKDSK_ERR_HELP_REQUESTED;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        return CHKDSK_ERR_HELP_REQUESTED;
    }

    return CHKDSK_ERR_NONE;
}

/*
 * Run semantic validation against the parsed state and target volume,
 * matching chkdsk.cxx lines 301-546.
 *
 * Returns CHKDSK_EXIT_SUCCESS (0) when ready to dispatch ChkdskEx, or
 * CHKDSK_EXIT_COULD_NOT_CHK (3) on any validation failure. Use
 * chkdsk_get_last_error() for the exact diagnostic code.
 */
WASM_EXPORT uint32_t chkdsk_validate_and_build_param(uint32_t fs_id,
                                                     uint32_t drive_type,
                                                     uint8_t current_drive_letter) {
    uint32_t norm_fs = chkdsk_normalize_fs(fs_id);
    uint32_t cur_drv = (uint32_t)chk_to_upper(current_drive_letter);
    uint32_t target_drv = g_state.has_drive ? g_state.drive_letter : cur_drv;

    g_state.lock_warning = 0u;
    g_state.logfile_size_bytes = 0u;

    if (g_state.help) {
        g_state.last_error = CHKDSK_ERR_HELP_REQUESTED;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        return CHKDSK_EXIT_COULD_NOT_CHK;
    }

    if (g_state.last_error != CHKDSK_ERR_NONE) {
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        return CHKDSK_EXIT_COULD_NOT_CHK;
    }

    /* Drive type check (chkdsk.cxx line 303) */
    if (drive_type == CHKDSK_DRIVE_REMOTE) {
        g_state.last_error = CHKDSK_ERR_CANT_NETWORK;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        g_state.stats_errors++;
        return CHKDSK_EXIT_COULD_NOT_CHK;
    }

    /* NTFS rejects file-name arguments (chkdsk.cxx lines 367-370) */
    if (norm_fs == CHKDSK_FS_NTFS && g_state.has_path) {
        g_state.last_error = CHKDSK_ERR_BAD_DRIVE_PATH_FILENAME;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        g_state.stats_errors++;
        return CHKDSK_EXIT_COULD_NOT_CHK;
    }

    /* Current-drive lock warning and A:/B: refusal (chkdsk.cxx lines 411-443) */
    if (g_state.effective_fix && !g_state.is_guid_vol && cur_drv != 0u && target_drv == cur_drv) {
        g_state.lock_warning = 1u;
        if (target_drv == 'A' || target_drv == 'B') {
            g_state.last_error = CHKDSK_ERR_CANT_LOCK_FLOPPY;
            g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
            g_state.stats_errors++;
            return CHKDSK_EXIT_COULD_NOT_CHK;
        }
    }

    /* /I:<n> and /I are mutually exclusive (chkdsk.cxx lines 445-450) */
    if (g_state.algorithm_set && g_state.skip_index) {
        g_state.last_error = CHKDSK_ERR_ALGORITHM_AND_SKIP_INDEX;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        g_state.stats_errors++;
        return CHKDSK_EXIT_COULD_NOT_CHK;
    }

    /* /I:<n> range check (chkdsk.cxx lines 452-463) */
    if (g_state.algorithm_set) {
        if (g_state.algorithm_negative || g_state.algorithm_overflow ||
            g_state.algorithm > CHKDSK_MAX_ALGORITHM_VALUE) {
            g_state.last_error = CHKDSK_ERR_INCORRECT_ALGORITHM;
            g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
            g_state.stats_errors++;
            return CHKDSK_EXIT_COULD_NOT_CHK;
        }
    }

    /* /I and /I:<n> require NTFS (chkdsk.cxx lines 465-472) */
    if ((g_state.skip_index || g_state.algorithm_set) && norm_fs != CHKDSK_FS_NTFS) {
        g_state.last_error = CHKDSK_ERR_SKIP_INDEX_NOT_NTFS;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        g_state.stats_errors++;
        return CHKDSK_EXIT_COULD_NOT_CHK;
    }

    /* /C requires NTFS (chkdsk.cxx lines 474-481) */
    if (g_state.skip_cycle && norm_fs != CHKDSK_FS_NTFS) {
        g_state.last_error = CHKDSK_ERR_SKIP_CYCLE_NOT_NTFS;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        g_state.stats_errors++;
        return CHKDSK_EXIT_COULD_NOT_CHK;
    }

    /* /L and /L:<size> validation (chkdsk.cxx lines 488-514) */
    if (g_state.resize_flag) {
        if (norm_fs != CHKDSK_FS_NTFS) {
            g_state.last_error = CHKDSK_ERR_LOGFILE_NOT_NTFS;
            g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
            g_state.stats_errors++;
            return CHKDSK_EXIT_COULD_NOT_CHK;
        }
        if (g_state.resize_long_set) {
            if (g_state.logfile_negative) {
                g_state.last_error = CHKDSK_ERR_NEGATIVE_LOGFILE;
                g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
                g_state.stats_errors++;
                return CHKDSK_EXIT_COULD_NOT_CHK;
            }
            if (g_state.logfile_size_kb == 0u) {
                g_state.last_error = CHKDSK_ERR_WONT_ZERO_LOGFILE;
                g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
                g_state.stats_errors++;
                return CHKDSK_EXIT_COULD_NOT_CHK;
            }
            if (g_state.logfile_overflow || g_state.logfile_size_kb > CHKDSK_MAX_LOGFILE_KB) {
                g_state.last_error = CHKDSK_ERR_LOGFILE_TOO_BIG;
                g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
                g_state.stats_errors++;
                return CHKDSK_EXIT_COULD_NOT_CHK;
            }
            g_state.logfile_size_bytes = g_state.logfile_size_kb * 1024u;
        } else {
            g_state.logfile_size_bytes = 0u;
        }
    }

    /* Only FAT (including normalized FAT32) and NTFS have U<FS>.DLL in NT 5.1. */
    if (norm_fs != CHKDSK_FS_FAT && norm_fs != CHKDSK_FS_NTFS) {
        g_state.last_error = CHKDSK_ERR_FS_NOT_SUPPORTED;
        g_state.last_exit_status = CHKDSK_EXIT_COULD_NOT_CHK;
        g_state.stats_errors++;
        return CHKDSK_EXIT_COULD_NOT_CHK;
    }

    g_state.flags = chk_build_flags();
    g_state.last_error = CHKDSK_ERR_NONE;
    g_state.last_exit_status = CHKDSK_EXIT_SUCCESS;
    g_state.stats_valid_runs++;
    return CHKDSK_EXIT_SUCCESS;
}

/* State and statistics accessors */

WASM_EXPORT uint32_t chkdsk_get_flags(void) {
    return g_state.flags;
}

WASM_EXPORT uint32_t chkdsk_get_effective_fix(void) {
    return g_state.effective_fix;
}

WASM_EXPORT uint32_t chkdsk_get_algorithm(void) {
    return g_state.algorithm;
}

WASM_EXPORT uint32_t chkdsk_get_logfile_size_kb(void) {
    return g_state.logfile_size_kb;
}

WASM_EXPORT uint32_t chkdsk_get_logfile_size_bytes(void) {
    return g_state.logfile_size_bytes;
}

WASM_EXPORT uint32_t chkdsk_get_drive_letter(void) {
    return g_state.drive_letter;
}

WASM_EXPORT uint32_t chkdsk_get_has_path(void) {
    return g_state.has_path;
}

WASM_EXPORT uint32_t chkdsk_get_lock_warning(void) {
    return g_state.lock_warning;
}

WASM_EXPORT uint32_t chkdsk_get_switch_count(void) {
    return g_state.switch_count;
}

WASM_EXPORT uint32_t chkdsk_get_last_error(void) {
    return g_state.last_error;
}

WASM_EXPORT uint32_t chkdsk_get_last_exit_status(void) {
    return g_state.last_exit_status;
}

WASM_EXPORT uint32_t chkdsk_get_invalid_arg_offset(void) {
    return g_state.invalid_arg_offset;
}

WASM_EXPORT uint32_t chkdsk_get_invalid_arg_len(void) {
    return g_state.invalid_arg_len;
}

WASM_EXPORT uint32_t chkdsk_get_stats_parses(void) {
    return g_state.stats_parses;
}

WASM_EXPORT uint32_t chkdsk_get_stats_valid_runs(void) {
    return g_state.stats_valid_runs;
}

WASM_EXPORT uint32_t chkdsk_get_stats_errors(void) {
    return g_state.stats_errors;
}
