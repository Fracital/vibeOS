/*
 * Standalone freestanding C -> WASM port of Windows NT 5.1 subst.exe
 * drive-letter substitution utility.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/subst/subst.hxx
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/subst/subst.cxx
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/subst/sources.inc
 */

#include <stdint.h>

#ifdef __wasm__
#define SUBST_EXPORT __attribute__((used, visibility("default")))
#else
#define SUBST_EXPORT
#endif

/* Constants from subst.hxx */
#define MAXIMUM_SUBST_ARGS 3u
#define MAXIMUM_DRIVES     26u

/* Buffer sizing from subst.cxx: WCHAR Buffer[ MAX_PATH + 8 ] */
#define SUBST_MAX_PATH        260u
#define SUBST_LINK_BUF_CHARS  (SUBST_MAX_PATH + 8u)
#define SUBST_MAX_CMDLINE     512u
#define SUBST_MAX_TOKENS      8u
#define SUBST_MAX_TOKEN_LEN   268u
#define SUBST_DUMP_BUF_LEN    8192u

/* Win32 DefineDosDevice flags used in subst.cxx */
#define SUBST_DDD_RAW_TARGET_PATH   0x00000001u
#define SUBST_DDD_REMOVE_DEFINITION 0x00000002u

/* Win32 error codes checked in subst.cxx */
#define SUBST_ERROR_SUCCESS           0u
#define SUBST_ERROR_FILE_NOT_FOUND    2u
#define SUBST_ERROR_ACCESS_DENIED     5u
#define SUBST_ERROR_INVALID_PARAMETER 87u
#define SUBST_ERROR_IS_SUBSTED        135u

/* Message IDs matching rtmsg.h usage in subst.cxx */
#define SUBST_MSG_NONE                0u
#define SUBST_MSG_INFO                1u /* MSG_SUBST_INFO */
#define SUBST_MSG_USAGE               2u /* MSG_SUBST_USAGE */
#define SUBST_MSG_SUBSTED_DRIVE       3u /* MSG_SUBST_SUBSTED_DRIVE */
#define SUBST_MSG_INVALID_PARAMETER   4u /* MSG_SUBST_INVALID_PARAMETER */
#define SUBST_MSG_TOO_MANY_PARAMETERS 5u /* MSG_SUBST_TOO_MANY_PARAMETERS */
#define SUBST_MSG_PATH_NOT_FOUND      6u /* MSG_SUBST_PATH_NOT_FOUND */
#define SUBST_MSG_ACCESS_DENIED       7u /* MSG_SUBST_ACCESS_DENIED */
#define SUBST_MSG_ALREADY_SUBSTED     8u /* MSG_SUBST_ALREADY_SUBSTED */

/* Command modes parsed in subst.cxx main() */
#define SUBST_MODE_DUMP   0u
#define SUBST_MODE_HELP   1u
#define SUBST_MODE_ADD    2u
#define SUBST_MODE_DELETE 3u
#define SUBST_MODE_ERROR  4u

/* Drive table entry flags */
#define SUBST_ENTRY_EMPTY       0u
#define SUBST_ENTRY_ACTIVE      1u
#define SUBST_ENTRY_NON_DOS     2u /* Exists in \??\ namespace without \??\ target prefix */
#define SUBST_ENTRY_READONLY    4u /* Simulates ERROR_ACCESS_DENIED on Query/DefineDosDevice */
#define SUBST_ENTRY_RAW_TARGET  8u /* Added with DDD_RAW_TARGET_PATH */

typedef struct {
    uint32_t flags;
    uint32_t target_len;
    uint8_t  target[SUBST_LINK_BUF_CHARS];
} SubstEntry;

typedef struct {
    uint32_t mode;
    uint32_t msg_id;
    uint32_t exit_code;
    uint32_t lexeme_count;
    uint32_t has_delete_flag;
    uint32_t has_help_flag;
    uint32_t has_virtual_drive;
    uint32_t has_physical_path;
    uint32_t virtual_drive_num;
    uint32_t physical_len;
    uint32_t bad_arg_len;
    uint8_t  physical_path[SUBST_LINK_BUF_CHARS];
    uint8_t  bad_arg[SUBST_MAX_TOKEN_LEN];
} SubstParseResult;

typedef struct {
    uint32_t total_adds;
    uint32_t total_add_ok;
    uint32_t total_deletes;
    uint32_t total_delete_ok;
    uint32_t total_queries;
    uint32_t total_dumps;
    uint32_t total_parses;
    uint32_t total_conflicts;
    uint32_t total_invalid_args;
    uint32_t total_access_denied;
} SubstStats;

static SubstEntry       g_drives[MAXIMUM_DRIVES];
static SubstParseResult g_parse;
static SubstStats       g_stats;
static uint32_t         g_last_error = SUBST_ERROR_SUCCESS;
static uint32_t         g_last_msg   = SUBST_MSG_NONE;
static uint32_t         g_last_ddd_flags = 0u;

/* Static I/O buffers to keep wasm stack usage minimal (64 KiB stack limit) */
static uint8_t  g_in_buf[SUBST_MAX_CMDLINE];
static uint8_t  g_aux_buf[SUBST_LINK_BUF_CHARS];
static uint8_t  g_out_buf[SUBST_LINK_BUF_CHARS];
static uint8_t  g_dump_buf[SUBST_DUMP_BUF_LEN];
static uint8_t  g_tokens[SUBST_MAX_TOKENS][SUBST_MAX_TOKEN_LEN];
static uint32_t g_token_lens[SUBST_MAX_TOKENS];
static uint32_t g_token_quoted[SUBST_MAX_TOKENS];

static void subst_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t subst_copy_bytes(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t n;
    if (dst_cap == 0u) {
        return 0u;
    }
    n = len;
    if (n >= dst_cap) {
        n = dst_cap - 1u;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
    dst[n] = 0u;
    return n;
}

static uint32_t subst_ascii_upper(uint32_t ch) {
    if (ch >= (uint32_t)'a' && ch <= (uint32_t)'z') {
        return ch - 32u;
    }
    return ch;
}

static uint32_t subst_is_alpha(uint32_t ch) {
    uint32_t u = subst_ascii_upper(ch);
    return (u >= (uint32_t)'A' && u <= (uint32_t)'Z') ? 1u : 0u;
}

static uint32_t subst_is_space(uint32_t ch) {
    return (ch == (uint32_t)' ' || ch == (uint32_t)'\t' ||
            ch == (uint32_t)'\r' || ch == (uint32_t)'\n') ? 1u : 0u;
}

/*
 * Check NT DosDevices prefix "\??\" (4 bytes) used by QuerySubstedDrive in subst.cxx.
 */
static uint32_t subst_has_dos_prefix(const uint8_t *buf, uint32_t len) {
    if (len < 4u) {
        return 0u;
    }
    return (buf[0] == (uint8_t)'\\' &&
            buf[1] == (uint8_t)'?'  &&
            buf[2] == (uint8_t)'?'  &&
            buf[3] == (uint8_t)'\\') ? 1u : 0u;
}

static uint32_t subst_is_drive_colon(const uint8_t *buf, uint32_t len) {
    if (len != 2u) {
        return 0u;
    }
    if (!subst_is_alpha((uint32_t)buf[0])) {
        return 0u;
    }
    return (buf[1] == (uint8_t)':') ? 1u : 0u;
}

/*
 * Root path check from AddSubst in subst.cxx:
 *   wcslen(PhysicalDrive) == 3 && PhysicalDrive[1] == ':' && PhysicalDrive[2] == '\\'
 */
static uint32_t subst_is_drive_root(const uint8_t *buf, uint32_t len) {
    if (len != 3u) {
        return 0u;
    }
    if (!subst_is_alpha((uint32_t)buf[0])) {
        return 0u;
    }
    return (buf[1] == (uint8_t)':' && buf[2] == (uint8_t)'\\') ? 1u : 0u;
}

static uint32_t subst_drive_number_from_char(uint32_t ch) {
    uint32_t u = subst_ascii_upper(ch);
    if (u >= (uint32_t)'A' && u <= (uint32_t)'Z') {
        return u - (uint32_t)'@'; /* '@' == 64, matches subst.cxx */
    }
    return 0u;
}

static uint32_t subst_eq_ci_2(const uint8_t *buf, uint32_t len, uint32_t c0, uint32_t c1) {
    if (len != 2u) {
        return 0u;
    }
    return (subst_ascii_upper((uint32_t)buf[0]) == subst_ascii_upper(c0) &&
            subst_ascii_upper((uint32_t)buf[1]) == subst_ascii_upper(c1)) ? 1u : 0u;
}

static void subst_clear_parse(void) {
    subst_zero_bytes((uint8_t *)&g_parse, (uint32_t)sizeof(g_parse));
}

static void subst_clear_tokens(void) {
    uint32_t i;
    for (i = 0u; i < SUBST_MAX_TOKENS; i++) {
        g_token_lens[i] = 0u;
        g_token_quoted[i] = 0u;
        g_tokens[i][0] = 0u;
    }
}

/*
 * Format "\??\<path>" (or "\??\X:" for root paths "X:\" per AddSubst in subst.cxx).
 * Writes into g_out_buf and returns written length, or 0 on overflow/invalid input.
 */
static uint32_t subst_format_nt_target_internal(const uint8_t *src, uint32_t len, uint32_t *out_is_raw) {
    uint32_t i;
    uint32_t copy_len;

    if (len == 0u || len >= SUBST_LINK_BUF_CHARS - 4u) {
        return 0u;
    }

    if (subst_has_dos_prefix(src, len)) {
        copy_len = subst_copy_bytes(g_out_buf, SUBST_LINK_BUF_CHARS, src, len);
        if (out_is_raw != 0) {
            *out_is_raw = 0u;
        }
        return copy_len;
    }

    g_out_buf[0] = (uint8_t)'\\';
    g_out_buf[1] = (uint8_t)'?';
    g_out_buf[2] = (uint8_t)'?';
    g_out_buf[3] = (uint8_t)'\\';

    /*
     * Per AddSubst (subst.cxx): for "X:\", RtlDosPathNameToNtPathName_U produces
     * "\??\X:\" and subst strips the trailing backslash before DefineDosDevice(DDD_RAW_TARGET_PATH).
     */
    if (subst_is_drive_root(src, len)) {
        g_out_buf[4] = (uint8_t)subst_ascii_upper((uint32_t)src[0]);
        g_out_buf[5] = (uint8_t)':';
        g_out_buf[6] = 0u;
        if (out_is_raw != 0) {
            *out_is_raw = 1u;
        }
        return 6u;
    }

    for (i = 0u; i < len; i++) {
        g_out_buf[4u + i] = src[i];
    }
    g_out_buf[4u + len] = 0u;
    if (out_is_raw != 0) {
        *out_is_raw = 0u;
    }
    return 4u + len;
}

/*
 * Argument lexemizer matching subst.cxx main():
 *   Switches: "/"
 *   Quotes:   "\""
 *   Separators: " \t"
 *   Case-insensitive matching.
 */
static uint32_t subst_tokenize(const uint8_t *cmd, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t count = 0u;

    subst_clear_tokens();
    if (len > SUBST_MAX_CMDLINE) {
        len = SUBST_MAX_CMDLINE;
    }

    while (pos < len) {
        while (pos < len && subst_is_space((uint32_t)cmd[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        if (count >= SUBST_MAX_TOKENS) {
            count++;
            break;
        }

        if (cmd[pos] == (uint8_t)'"') {
            uint32_t tlen = 0u;
            g_token_quoted[count] = 1u;
            pos++;
            while (pos < len && cmd[pos] != (uint8_t)'"') {
                if (tlen + 1u < SUBST_MAX_TOKEN_LEN) {
                    g_tokens[count][tlen++] = cmd[pos];
                }
                pos++;
            }
            if (pos < len && cmd[pos] == (uint8_t)'"') {
                pos++;
            }
            g_tokens[count][tlen] = 0u;
            g_token_lens[count] = tlen;
            count++;
        } else {
            uint32_t tlen = 0u;
            g_token_quoted[count] = 0u;
            while (pos < len && !subst_is_space((uint32_t)cmd[pos])) {
                if (tlen + 1u < SUBST_MAX_TOKEN_LEN) {
                    g_tokens[count][tlen++] = cmd[pos];
                }
                pos++;
            }
            g_tokens[count][tlen] = 0u;
            g_token_lens[count] = tlen;
            count++;
        }
    }

    return count;
}

/*
 * QuerySubstedDrive equivalent from subst.cxx.
 * DriveNumber is 1..26 ('A'..'Z').
 */
static uint32_t subst_query_internal(uint32_t drive_num, uint8_t *out, uint32_t out_cap, uint32_t *dos_error) {
    SubstEntry *entry;
    uint32_t i;
    uint32_t stripped_len;

    g_stats.total_queries++;

    if (drive_num < 1u || drive_num > MAXIMUM_DRIVES) {
        if (dos_error != 0) {
            *dos_error = SUBST_ERROR_INVALID_PARAMETER;
        }
        return 0u;
    }

    entry = &g_drives[drive_num - 1u];
    if ((entry->flags & SUBST_ENTRY_ACTIVE) == 0u) {
        if ((entry->flags & SUBST_ENTRY_READONLY) != 0u) {
            if (dos_error != 0) {
                *dos_error = SUBST_ERROR_ACCESS_DENIED;
            }
            return 0u;
        }
        if (dos_error != 0) {
            *dos_error = SUBST_ERROR_FILE_NOT_FOUND;
        }
        return 0u;
    }

    if ((entry->flags & SUBST_ENTRY_NON_DOS) != 0u ||
        !subst_has_dos_prefix(entry->target, entry->target_len)) {
        /* This is not a Dos device (matches subst.cxx QuerySubstedDrive). */
        if (dos_error != 0) {
            *dos_error = SUBST_ERROR_INVALID_PARAMETER;
        }
        return 0u;
    }

    stripped_len = entry->target_len - 4u;
    if (out != 0 && out_cap > 0u) {
        if (stripped_len >= out_cap) {
            stripped_len = out_cap - 1u;
        }
        for (i = 0u; i < stripped_len; i++) {
            out[i] = entry->target[4u + i];
        }
        out[stripped_len] = 0u;
    }

    if (dos_error != 0) {
        *dos_error = SUBST_ERROR_SUCCESS;
    }
    return 1u;
}

/* ========================= Exported WASM API ========================= */

SUBST_EXPORT void subst_reset(void) {
    uint32_t i;
    for (i = 0u; i < MAXIMUM_DRIVES; i++) {
        subst_zero_bytes((uint8_t *)&g_drives[i], (uint32_t)sizeof(SubstEntry));
    }
    subst_clear_parse();
    subst_clear_tokens();
    subst_zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(SubstStats));
    subst_zero_bytes(g_in_buf, SUBST_MAX_CMDLINE);
    subst_zero_bytes(g_aux_buf, SUBST_LINK_BUF_CHARS);
    subst_zero_bytes(g_out_buf, SUBST_LINK_BUF_CHARS);
    subst_zero_bytes(g_dump_buf, SUBST_DUMP_BUF_LEN);
    g_last_error = SUBST_ERROR_SUCCESS;
    g_last_msg = SUBST_MSG_NONE;
    g_last_ddd_flags = 0u;
}

SUBST_EXPORT uint32_t subst_get_in_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

SUBST_EXPORT uint32_t subst_get_in_buf_cap(void) {
    return SUBST_MAX_CMDLINE;
}

SUBST_EXPORT uint32_t subst_get_aux_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_aux_buf;
}

SUBST_EXPORT uint32_t subst_get_aux_buf_cap(void) {
    return SUBST_LINK_BUF_CHARS;
}

SUBST_EXPORT uint32_t subst_get_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

SUBST_EXPORT uint32_t subst_get_out_buf_cap(void) {
    return SUBST_LINK_BUF_CHARS;
}

SUBST_EXPORT uint32_t subst_get_dump_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_dump_buf;
}

SUBST_EXPORT uint32_t subst_get_dump_buf_cap(void) {
    return SUBST_DUMP_BUF_LEN;
}

SUBST_EXPORT uint32_t subst_get_max_drives(void) {
    return MAXIMUM_DRIVES;
}

SUBST_EXPORT uint32_t subst_get_max_args(void) {
    return MAXIMUM_SUBST_ARGS;
}

SUBST_EXPORT uint32_t subst_get_max_path(void) {
    return SUBST_MAX_PATH;
}

SUBST_EXPORT uint32_t subst_get_last_error(void) {
    return g_last_error;
}

SUBST_EXPORT uint32_t subst_get_last_msg(void) {
    return g_last_msg;
}

SUBST_EXPORT uint32_t subst_get_last_ddd_flags(void) {
    return g_last_ddd_flags;
}

/*
 * Format drive number (1..26) as "X:" (trailing_slash == 0) or "X:\" (trailing_slash != 0)
 * into g_out_buf. Returns length (2 or 3), or 0 on invalid drive number.
 */
SUBST_EXPORT uint32_t subst_format_drive(uint32_t drive_num, uint32_t trailing_slash) {
    if (drive_num < 1u || drive_num > MAXIMUM_DRIVES) {
        g_out_buf[0] = 0u;
        return 0u;
    }
    g_out_buf[0] = (uint8_t)(drive_num + (uint32_t)'@');
    g_out_buf[1] = (uint8_t)':';
    if (trailing_slash != 0u) {
        g_out_buf[2] = (uint8_t)'\\';
        g_out_buf[3] = 0u;
        return 3u;
    }
    g_out_buf[2] = 0u;
    return 2u;
}

/*
 * Validate virtual drive string in g_in_buf (length len).
 * Per subst.cxx main(): MUST have format "<drive letter>:" (len == 2, char[1] == ':').
 * Returns drive number 1..26 on success, 0 if invalid.
 */
SUBST_EXPORT uint32_t subst_validate_virtual_drive(uint32_t len) {
    if (len > SUBST_MAX_CMDLINE) {
        return 0u;
    }
    if (!subst_is_drive_colon(g_in_buf, len)) {
        return 0u;
    }
    return subst_drive_number_from_char((uint32_t)g_in_buf[0]);
}

/*
 * Validate physical path string in g_aux_buf (length len).
 * Per subst.cxx main(): CANNOT be empty and CANNOT have format "<drive letter>:".
 * Returns 1 if valid, 0 if invalid.
 */
SUBST_EXPORT uint32_t subst_validate_physical_path(uint32_t len) {
    if (len == 0u || len >= SUBST_LINK_BUF_CHARS - 4u) {
        return 0u;
    }
    if (subst_is_drive_colon(g_aux_buf, len)) {
        return 0u;
    }
    return 1u;
}

/*
 * Public helper to format a path in g_aux_buf (length len) into its NT "\??\..." target
 * inside g_out_buf, applying the root-drive trailing-backslash strip rule from AddSubst.
 */
SUBST_EXPORT uint32_t subst_format_nt_target(uint32_t len) {
    uint32_t is_raw = 0u;
    uint32_t out_len;
    if (len > SUBST_LINK_BUF_CHARS) {
        g_last_ddd_flags = 0u;
        return 0u;
    }
    out_len = subst_format_nt_target_internal(g_aux_buf, len, &is_raw);
    g_last_ddd_flags = is_raw ? SUBST_DDD_RAW_TARGET_PATH : 0u;
    return out_len;
}

/*
 * Pre-populate a non-DOS device entry (e.g. "\Device\HarddiskVolume1") so tests can
 * exercise QuerySubstedDrive's ERROR_INVALID_PARAMETER branch and DeleteSubst checks.
 */
SUBST_EXPORT uint32_t subst_seed_non_dos_device(uint32_t drive_num, uint32_t path_len) {
    SubstEntry *entry;
    if (drive_num < 1u || drive_num > MAXIMUM_DRIVES ||
        path_len == 0u || path_len >= SUBST_LINK_BUF_CHARS) {
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    entry = &g_drives[drive_num - 1u];
    entry->flags = SUBST_ENTRY_ACTIVE | SUBST_ENTRY_NON_DOS;
    entry->target_len = subst_copy_bytes(entry->target, SUBST_LINK_BUF_CHARS, g_aux_buf, path_len);
    g_last_error = SUBST_ERROR_SUCCESS;
    return 1u;
}

/*
 * Toggle simulated read-only / access-denied protection on a drive slot.
 */
SUBST_EXPORT uint32_t subst_set_drive_readonly(uint32_t drive_num, uint32_t readonly) {
    SubstEntry *entry;
    if (drive_num < 1u || drive_num > MAXIMUM_DRIVES) {
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    entry = &g_drives[drive_num - 1u];
    if (readonly != 0u) {
        entry->flags |= SUBST_ENTRY_READONLY;
    } else {
        entry->flags &= ~SUBST_ENTRY_READONLY;
    }
    g_last_error = SUBST_ERROR_SUCCESS;
    return 1u;
}

/*
 * QuerySubstedDrive wrapper: writes stripped path (without "\??\") to g_out_buf.
 * Returns length of stripped path + 1? No, returns 1 on success and writes length
 * via subst_get_out_len() or g_out_buf NUL-terminated.
 */
SUBST_EXPORT uint32_t subst_query_drive(uint32_t drive_num) {
    uint32_t err = SUBST_ERROR_SUCCESS;
    uint32_t ok;
    g_out_buf[0] = 0u;
    ok = subst_query_internal(drive_num, g_out_buf, SUBST_LINK_BUF_CHARS, &err);
    g_last_error = err;
    if (ok != 0u) {
        g_last_msg = SUBST_MSG_SUBSTED_DRIVE;
        return 1u;
    }
    if (err == SUBST_ERROR_ACCESS_DENIED) {
        g_stats.total_access_denied++;
        g_last_msg = SUBST_MSG_ACCESS_DENIED;
    } else if (err == SUBST_ERROR_FILE_NOT_FOUND) {
        g_last_msg = SUBST_MSG_PATH_NOT_FOUND;
    } else {
        g_last_msg = SUBST_MSG_INVALID_PARAMETER;
    }
    return 0u;
}

/*
 * AddSubst equivalent from subst.cxx.
 * Takes drive_num (1..26) and reads physical path (length path_len) from g_aux_buf.
 * Returns 1 on success, 0 on error (check subst_get_last_error / subst_get_last_msg).
 */
SUBST_EXPORT uint32_t subst_add_drive(uint32_t drive_num, uint32_t path_len) {
    uint32_t err = SUBST_ERROR_SUCCESS;
    uint32_t is_raw = 0u;
    uint32_t target_len;
    SubstEntry *entry;

    g_stats.total_adds++;
    g_last_ddd_flags = 0u;

    if (drive_num < 1u || drive_num > MAXIMUM_DRIVES) {
        g_stats.total_invalid_args++;
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        g_last_msg = SUBST_MSG_INVALID_PARAMETER;
        return 0u;
    }

    if (!subst_validate_physical_path(path_len)) {
        g_stats.total_invalid_args++;
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        g_last_msg = SUBST_MSG_INVALID_PARAMETER;
        return 0u;
    }

    if (subst_query_internal(drive_num, g_out_buf, SUBST_LINK_BUF_CHARS, &err)) {
        err = SUBST_ERROR_IS_SUBSTED;
    } else if (err == SUBST_ERROR_FILE_NOT_FOUND) {
        target_len = subst_format_nt_target_internal(g_aux_buf, path_len, &is_raw);
        if (target_len == 0u) {
            err = SUBST_ERROR_INVALID_PARAMETER;
        } else {
            entry = &g_drives[drive_num - 1u];
            entry->flags = SUBST_ENTRY_ACTIVE | (is_raw ? SUBST_ENTRY_RAW_TARGET : 0u);
            entry->target_len = subst_copy_bytes(entry->target, SUBST_LINK_BUF_CHARS, g_out_buf, target_len);
            g_last_ddd_flags = is_raw ? SUBST_DDD_RAW_TARGET_PATH : 0u;
            err = SUBST_ERROR_SUCCESS;
        }
    }

    g_last_error = err;
    if (err == SUBST_ERROR_SUCCESS) {
        g_stats.total_add_ok++;
        g_last_msg = SUBST_MSG_NONE;
        return 1u;
    }
    if (err == SUBST_ERROR_IS_SUBSTED) {
        g_stats.total_conflicts++;
        g_last_msg = SUBST_MSG_ALREADY_SUBSTED;
    } else if (err == SUBST_ERROR_FILE_NOT_FOUND) {
        g_last_msg = SUBST_MSG_PATH_NOT_FOUND;
    } else if (err == SUBST_ERROR_ACCESS_DENIED) {
        g_stats.total_access_denied++;
        g_last_msg = SUBST_MSG_ACCESS_DENIED;
    } else {
        g_stats.total_invalid_args++;
        g_last_msg = SUBST_MSG_INVALID_PARAMETER;
    }
    return 0u;
}

/*
 * DeleteSubst equivalent from subst.cxx.
 * Takes drive_num (1..26).
 * Returns 1 on success, 0 on error.
 */
SUBST_EXPORT uint32_t subst_delete_drive(uint32_t drive_num) {
    uint32_t err = SUBST_ERROR_SUCCESS;
    SubstEntry *entry;

    g_stats.total_deletes++;
    g_last_ddd_flags = 0u;

    if (drive_num < 1u || drive_num > MAXIMUM_DRIVES) {
        g_stats.total_invalid_args++;
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        g_last_msg = SUBST_MSG_INVALID_PARAMETER;
        return 0u;
    }

    if (!subst_query_internal(drive_num, g_out_buf, SUBST_LINK_BUF_CHARS, &err)) {
        g_last_error = err;
        if (err == SUBST_ERROR_ACCESS_DENIED) {
            g_stats.total_access_denied++;
            g_last_msg = SUBST_MSG_ACCESS_DENIED;
        } else {
            g_stats.total_invalid_args++;
            g_last_msg = SUBST_MSG_INVALID_PARAMETER;
        }
        return 0u;
    }

    entry = &g_drives[drive_num - 1u];
    g_last_ddd_flags = SUBST_DDD_REMOVE_DEFINITION;
    if ((entry->flags & SUBST_ENTRY_READONLY) != 0u) {
        g_stats.total_access_denied++;
        g_last_error = SUBST_ERROR_ACCESS_DENIED;
        g_last_msg = SUBST_MSG_ACCESS_DENIED;
        return 0u;
    }

    subst_zero_bytes((uint8_t *)entry, (uint32_t)sizeof(SubstEntry));
    g_stats.total_delete_ok++;
    g_last_error = SUBST_ERROR_SUCCESS;
    g_last_msg = SUBST_MSG_NONE;
    return 1u;
}

/*
 * DumpSubstedDrives equivalent from subst.cxx.
 * Formats active DOS-device subst entries into g_dump_buf as "X:\: => <target>\n".
 * Per subst.cxx, if the stripped target has length 2 and target[1] == ':', appends '\'.
 * Returns the number of bytes written to g_dump_buf.
 */
SUBST_EXPORT uint32_t subst_dump_drives(void) {
    uint32_t i;
    uint32_t pos = 0u;
    uint32_t err = SUBST_ERROR_SUCCESS;

    g_stats.total_dumps++;
    g_dump_buf[0] = 0u;

    for (i = 1u; i <= MAXIMUM_DRIVES; i++) {
        if (subst_query_internal(i, g_out_buf, SUBST_LINK_BUF_CHARS, &err)) {
            uint32_t tlen = 0u;
            uint32_t j;
            while (tlen < SUBST_LINK_BUF_CHARS && g_out_buf[tlen] != 0u) {
                tlen++;
            }
            if (tlen == 2u && g_out_buf[1] == (uint8_t)':') {
                if (tlen + 1u < SUBST_LINK_BUF_CHARS) {
                    g_out_buf[2] = (uint8_t)'\\';
                    g_out_buf[3] = 0u;
                    tlen = 3u;
                }
            }
            if (pos + 8u + tlen + 1u >= SUBST_DUMP_BUF_LEN) {
                break;
            }
            g_dump_buf[pos++] = (uint8_t)(i + (uint32_t)'@');
            g_dump_buf[pos++] = (uint8_t)':';
            g_dump_buf[pos++] = (uint8_t)'\\';
            g_dump_buf[pos++] = (uint8_t)':';
            g_dump_buf[pos++] = (uint8_t)' ';
            g_dump_buf[pos++] = (uint8_t)'=';
            g_dump_buf[pos++] = (uint8_t)'>';
            g_dump_buf[pos++] = (uint8_t)' ';
            for (j = 0u; j < tlen; j++) {
                g_dump_buf[pos++] = g_out_buf[j];
            }
            g_dump_buf[pos++] = (uint8_t)'\n';
        }
    }

    g_dump_buf[pos] = 0u;
    g_last_error = SUBST_ERROR_SUCCESS;
    g_last_msg = SUBST_MSG_SUBSTED_DRIVE;
    return pos;
}

SUBST_EXPORT uint32_t subst_count_active_drives(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAXIMUM_DRIVES; i++) {
        if ((g_drives[i].flags & SUBST_ENTRY_ACTIVE) != 0u &&
            (g_drives[i].flags & SUBST_ENTRY_NON_DOS) == 0u &&
            subst_has_dos_prefix(g_drives[i].target, g_drives[i].target_len)) {
            count++;
        }
    }
    return count;
}

SUBST_EXPORT uint32_t subst_get_drive_flags(uint32_t drive_num) {
    if (drive_num < 1u || drive_num > MAXIMUM_DRIVES) {
        return 0u;
    }
    return g_drives[drive_num - 1u].flags;
}

SUBST_EXPORT uint32_t subst_get_drive_target_len(uint32_t drive_num) {
    if (drive_num < 1u || drive_num > MAXIMUM_DRIVES) {
        return 0u;
    }
    return g_drives[drive_num - 1u].target_len;
}

/*
 * Parse a subst command line in g_in_buf (length len).
 * Includes the program name as lexeme 0 when present (e.g. "subst Z: C:\\temp"
 * or "subst /D Z:" or "subst /?" or "subst").
 * Returns mode (SUBST_MODE_*).
 */
SUBST_EXPORT uint32_t subst_parse_cmdline(uint32_t len) {
    uint32_t count;
    uint32_t i;
    uint32_t has_bad = 0u;
    uint32_t bad_idx = 0u;
    uint32_t virt_idx = 0u;
    uint32_t phys_idx = 0u;

    g_stats.total_parses++;
    subst_clear_parse();

    if (len > SUBST_MAX_CMDLINE) {
        len = SUBST_MAX_CMDLINE;
    }

    count = subst_tokenize(g_in_buf, len);
    g_parse.lexeme_count = count;

    for (i = 1u; i < count; i++) {
        uint32_t tlen = g_token_lens[i];
        const uint8_t *tok = g_tokens[i];

        if (g_token_quoted[i] == 0u && tlen > 0u && tok[0] == (uint8_t)'/') {
            if (subst_eq_ci_2(tok, tlen, (uint32_t)'/', (uint32_t)'?')) {
                g_parse.has_help_flag = 1u;
            } else if (subst_eq_ci_2(tok, tlen, (uint32_t)'/', (uint32_t)'D')) {
                g_parse.has_delete_flag = 1u;
            } else {
                has_bad = 1u;
                bad_idx = i;
                break;
            }
        } else if (g_parse.has_virtual_drive == 0u) {
            g_parse.has_virtual_drive = 1u;
            virt_idx = i;
        } else if (g_parse.has_physical_path == 0u) {
            g_parse.has_physical_path = 1u;
            phys_idx = i;
        } else {
            has_bad = 1u;
            bad_idx = i;
            break;
        }
    }

    if (has_bad != 0u) {
        g_parse.mode = SUBST_MODE_ERROR;
        g_parse.exit_code = 1u;
        if (count > MAXIMUM_SUBST_ARGS) {
            g_parse.msg_id = SUBST_MSG_TOO_MANY_PARAMETERS;
            g_parse.bad_arg_len = subst_copy_bytes(g_parse.bad_arg, SUBST_MAX_TOKEN_LEN,
                                                   g_tokens[MAXIMUM_SUBST_ARGS],
                                                   g_token_lens[MAXIMUM_SUBST_ARGS]);
        } else {
            g_parse.msg_id = SUBST_MSG_INVALID_PARAMETER;
            g_parse.bad_arg_len = subst_copy_bytes(g_parse.bad_arg, SUBST_MAX_TOKEN_LEN,
                                                   g_tokens[bad_idx],
                                                   g_token_lens[bad_idx]);
        }
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        g_last_msg = g_parse.msg_id;
        return g_parse.mode;
    }

    if (g_parse.has_help_flag != 0u) {
        g_parse.mode = SUBST_MODE_HELP;
        g_parse.msg_id = SUBST_MSG_USAGE;
        g_parse.exit_code = 0u;
        g_last_error = SUBST_ERROR_SUCCESS;
        g_last_msg = g_parse.msg_id;
        return g_parse.mode;
    }

    if (g_parse.has_delete_flag != 0u &&
        g_parse.has_virtual_drive != 0u &&
        g_parse.has_physical_path != 0u) {
        g_parse.mode = SUBST_MODE_ERROR;
        g_parse.msg_id = SUBST_MSG_TOO_MANY_PARAMETERS;
        g_parse.exit_code = 1u;
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        g_last_msg = g_parse.msg_id;
        return g_parse.mode;
    }

    if (g_parse.has_delete_flag != 0u &&
        g_parse.has_virtual_drive == 0u &&
        g_parse.has_physical_path == 0u) {
        g_parse.mode = SUBST_MODE_ERROR;
        g_parse.msg_id = SUBST_MSG_INVALID_PARAMETER;
        g_parse.exit_code = 1u;
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        g_last_msg = g_parse.msg_id;
        return g_parse.mode;
    }

    if (g_parse.has_virtual_drive != 0u) {
        const uint8_t *vtok = g_tokens[virt_idx];
        uint32_t vlen = g_token_lens[virt_idx];
        if (!subst_is_drive_colon(vtok, vlen)) {
            g_parse.mode = SUBST_MODE_ERROR;
            g_parse.msg_id = SUBST_MSG_INVALID_PARAMETER;
            g_parse.exit_code = 1u;
            g_parse.bad_arg_len = subst_copy_bytes(g_parse.bad_arg, SUBST_MAX_TOKEN_LEN, vtok, vlen);
            g_last_error = SUBST_ERROR_INVALID_PARAMETER;
            g_last_msg = g_parse.msg_id;
            return g_parse.mode;
        }
        g_parse.virtual_drive_num = subst_drive_number_from_char((uint32_t)vtok[0]);
    }

    if (g_parse.has_physical_path != 0u) {
        const uint8_t *ptok = g_tokens[phys_idx];
        uint32_t plen = g_token_lens[phys_idx];
        if (subst_is_drive_colon(ptok, plen)) {
            g_parse.mode = SUBST_MODE_ERROR;
            g_parse.msg_id = SUBST_MSG_INVALID_PARAMETER;
            g_parse.exit_code = 1u;
            g_parse.bad_arg_len = subst_copy_bytes(g_parse.bad_arg, SUBST_MAX_TOKEN_LEN, ptok, plen);
            g_last_error = SUBST_ERROR_INVALID_PARAMETER;
            g_last_msg = g_parse.msg_id;
            return g_parse.mode;
        }
        g_parse.physical_len = subst_copy_bytes(g_parse.physical_path, SUBST_LINK_BUF_CHARS, ptok, plen);
    }

    if (g_parse.has_virtual_drive != 0u) {
        if (g_parse.has_delete_flag != 0u) {
            g_parse.mode = SUBST_MODE_DELETE;
            g_parse.msg_id = SUBST_MSG_NONE;
            g_parse.exit_code = 0u;
            g_last_error = SUBST_ERROR_SUCCESS;
            g_last_msg = SUBST_MSG_NONE;
            return g_parse.mode;
        }
        if (g_parse.has_physical_path != 0u) {
            g_parse.mode = SUBST_MODE_ADD;
            g_parse.msg_id = SUBST_MSG_NONE;
            g_parse.exit_code = 0u;
            g_last_error = SUBST_ERROR_SUCCESS;
            g_last_msg = SUBST_MSG_NONE;
            return g_parse.mode;
        }
        g_parse.mode = SUBST_MODE_ERROR;
        g_parse.msg_id = SUBST_MSG_INVALID_PARAMETER;
        g_parse.exit_code = 1u;
        g_parse.bad_arg_len = subst_copy_bytes(g_parse.bad_arg, SUBST_MAX_TOKEN_LEN,
                                               g_tokens[virt_idx], g_token_lens[virt_idx]);
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        g_last_msg = g_parse.msg_id;
        return g_parse.mode;
    }

    if (count > 1u) {
        g_parse.mode = SUBST_MODE_ERROR;
        g_parse.msg_id = SUBST_MSG_INVALID_PARAMETER;
        g_parse.exit_code = 1u;
        g_parse.bad_arg_len = subst_copy_bytes(g_parse.bad_arg, SUBST_MAX_TOKEN_LEN,
                                               g_tokens[1], g_token_lens[1]);
        g_last_error = SUBST_ERROR_INVALID_PARAMETER;
        g_last_msg = g_parse.msg_id;
        return g_parse.mode;
    }

    g_parse.mode = SUBST_MODE_DUMP;
    g_parse.msg_id = SUBST_MSG_SUBSTED_DRIVE;
    g_parse.exit_code = 0u;
    g_last_error = SUBST_ERROR_SUCCESS;
    g_last_msg = g_parse.msg_id;
    return g_parse.mode;
}

/*
 * Parse and immediately execute a subst command line in g_in_buf (length len).
 * Returns exit code (0 = success, 1 = error) matching subst.cxx main().
 */
SUBST_EXPORT uint32_t subst_exec_cmdline(uint32_t len) {
    uint32_t mode = subst_parse_cmdline(len);
    if (mode == SUBST_MODE_HELP) {
        return 0u;
    }
    if (mode == SUBST_MODE_DUMP) {
        subst_dump_drives();
        return 0u;
    }
    if (mode == SUBST_MODE_ADD) {
        subst_copy_bytes(g_aux_buf, SUBST_LINK_BUF_CHARS, g_parse.physical_path, g_parse.physical_len);
        return subst_add_drive(g_parse.virtual_drive_num, g_parse.physical_len) ? 0u : 1u;
    }
    if (mode == SUBST_MODE_DELETE) {
        return subst_delete_drive(g_parse.virtual_drive_num) ? 0u : 1u;
    }
    g_stats.total_invalid_args++;
    return 1u;
}

SUBST_EXPORT uint32_t subst_get_parse_field(uint32_t field_id) {
    switch (field_id) {
    case 0u: return g_parse.mode;
    case 1u: return g_parse.msg_id;
    case 2u: return g_parse.exit_code;
    case 3u: return g_parse.lexeme_count;
    case 4u: return g_parse.has_delete_flag;
    case 5u: return g_parse.has_help_flag;
    case 6u: return g_parse.virtual_drive_num;
    case 7u: return g_parse.physical_len;
    case 8u: return g_parse.bad_arg_len;
    default: return 0u;
    }
}

SUBST_EXPORT uint32_t subst_get_stat(uint32_t stat_id) {
    switch (stat_id) {
    case 0u: return g_stats.total_adds;
    case 1u: return g_stats.total_add_ok;
    case 2u: return g_stats.total_deletes;
    case 3u: return g_stats.total_delete_ok;
    case 4u: return g_stats.total_queries;
    case 5u: return g_stats.total_dumps;
    case 6u: return g_stats.total_parses;
    case 7u: return g_stats.total_conflicts;
    case 8u: return g_stats.total_invalid_args;
    case 9u: return g_stats.total_access_denied;
    default: return 0u;
    }
}
