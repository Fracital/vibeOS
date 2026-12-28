/*
 * Standalone freestanding C -> WASM port of NT 5.1 attrib.exe parser,
 * switch conflict validator, attribute mask engine, and line formatter.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/attrib/attrib.hxx
 *   base/fs/utils/attrib/attrib.cxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Win32 / FSN_ATTRIBUTE flags used by attrib.cxx */
#define FILE_ATTRIBUTE_READONLY     0x00000001u
#define FILE_ATTRIBUTE_HIDDEN       0x00000002u
#define FILE_ATTRIBUTE_SYSTEM       0x00000004u
#define FILE_ATTRIBUTE_DIRECTORY    0x00000010u
#define FILE_ATTRIBUTE_ARCHIVE      0x00000020u
#define FILE_ATTRIBUTE_NORMAL       0x00000080u

/* Win32 error code checked in ATTRIB::ChangeFileAttributes (attrib.cxx) */
#define ERROR_ACCESS_DENIED         5u

/* Switch bitmask corresponding to FLAG_ARGUMENT members in class ATTRIB (attrib.hxx) */
#define ATTRIB_FLAG_ADD_SYSTEM      0x00000001u
#define ATTRIB_FLAG_REMOVE_SYSTEM   0x00000002u
#define ATTRIB_FLAG_ADD_HIDDEN      0x00000004u
#define ATTRIB_FLAG_REMOVE_HIDDEN   0x00000008u
#define ATTRIB_FLAG_ADD_READONLY    0x00000010u
#define ATTRIB_FLAG_REMOVE_READONLY 0x00000020u
#define ATTRIB_FLAG_ADD_ARCHIVE     0x00000040u
#define ATTRIB_FLAG_REMOVE_ARCHIVE  0x00000080u
#define ATTRIB_FLAG_RECURSE         0x00000100u
#define ATTRIB_FLAG_ACT_ON_DIRS     0x00000200u
#define ATTRIB_FLAG_HELP            0x00000400u
#define ATTRIB_FLAG_HAS_FILENAME    0x00000800u

/* Message / status IDs matching MSG_ATTRIB_* in attrib.cxx */
#define ATTRIB_OK                               0u
#define ATTRIB_MSG_PARAMETER_NOT_CORRECT        1u
#define ATTRIB_MSG_INVALID_SWITCH               2u
#define ATTRIB_MSG_INVALID_COMBINATION          3u
#define ATTRIB_MSG_PATH_NOT_FOUND               4u
#define ATTRIB_MSG_FILE_NOT_FOUND               5u
#define ATTRIB_MSG_HELP_MESSAGE                 6u
#define ATTRIB_MSG_NOT_RESETTING_HIDDEN_FILE    7u
#define ATTRIB_MSG_NOT_RESETTING_SYS_FILE       8u
#define ATTRIB_MSG_ACCESS_DENIED                9u
#define ATTRIB_MSG_UNABLE_TO_CHANGE_ATTRIBUTE   10u
#define ATTRIB_MSG_CHANGED                      11u
#define ATTRIB_MSG_DISPLAY                      12u
#define ATTRIB_MSG_SKIPPED_DIR                  13u

/* Exact prefix width of "%lc  %lc%lc%lc     " in ATTRIB::DisplayFileAttribute */
#define ATTRIB_PREFIX_LEN           11u

#define ATTRIB_INPUT_CAP            1024u
#define ATTRIB_OUTPUT_CAP           1024u
#define ATTRIB_PATH_CAP             260u
#define ATTRIB_INVALID_CAP          128u

/* Static buffers to stay well under the 64 KiB wasm stack. */
static uint8_t g_input_buf[ATTRIB_INPUT_CAP];
static uint8_t g_output_buf[ATTRIB_OUTPUT_CAP];
static uint8_t g_path_buf[ATTRIB_PATH_CAP];
static uint8_t g_invalid_buf[ATTRIB_INVALID_CAP];

static uint32_t g_flags;
static uint32_t g_make_mask;
static uint32_t g_reset_mask;
static uint32_t g_print_attrib_info;
static uint32_t g_act_on_directory;
static uint32_t g_found_file;
static uint32_t g_last_status;
static uint32_t g_path_len;
static uint32_t g_invalid_len;
static uint32_t g_last_new_attrs;

/* Evaluation statistics */
static uint32_t g_stat_seen_files;
static uint32_t g_stat_seen_dirs;
static uint32_t g_stat_changed;
static uint32_t g_stat_displayed;
static uint32_t g_stat_skipped_hidden;
static uint32_t g_stat_skipped_system;
static uint32_t g_stat_skipped_dirs;
static uint32_t g_stat_errors;

/* Manual byte loops avoid emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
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

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_alpha_ascii(uint8_t c) {
    uint8_t u = to_upper_ascii(c);
    return (u >= (uint8_t)'A' && u <= (uint8_t)'Z') ? 1u : 0u;
}

static uint32_t has_wildcard(const uint8_t *s, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (s[i] == (uint8_t)'*' || s[i] == (uint8_t)'?') {
            return 1u;
        }
    }
    return 0u;
}

static void set_default_path(void) {
    g_path_buf[0] = (uint8_t)'*';
    g_path_buf[1] = (uint8_t)'.';
    g_path_buf[2] = (uint8_t)'*';
    g_path_buf[3] = 0;
    g_path_len = 3u;
}

static void record_invalid(const uint8_t *tok, uint32_t len) {
    uint32_t n = len;
    if (n >= ATTRIB_INVALID_CAP) {
        n = ATTRIB_INVALID_CAP - 1u;
    }
    copy_bytes(g_invalid_buf, tok, n);
    g_invalid_buf[n] = 0;
    g_invalid_len = n;
}

static void record_path(const uint8_t *tok, uint32_t len) {
    uint32_t n = len;
    if (n >= ATTRIB_PATH_CAP) {
        n = ATTRIB_PATH_CAP - 1u;
    }
    copy_bytes(g_path_buf, tok, n);
    g_path_buf[n] = 0;
    g_path_len = n;
}

static void update_masks_from_flags(void) {
    uint32_t mod_mask =
        ATTRIB_FLAG_ADD_SYSTEM | ATTRIB_FLAG_REMOVE_SYSTEM |
        ATTRIB_FLAG_ADD_HIDDEN | ATTRIB_FLAG_REMOVE_HIDDEN |
        ATTRIB_FLAG_ADD_READONLY | ATTRIB_FLAG_REMOVE_READONLY |
        ATTRIB_FLAG_ADD_ARCHIVE | ATTRIB_FLAG_REMOVE_ARCHIVE;

    if ((g_flags & mod_mask) != 0u) {
        g_print_attrib_info = 0u;
        g_reset_mask = 0xFFFFFFFFu;
        if ((g_flags & ATTRIB_FLAG_REMOVE_SYSTEM) != 0u) {
            g_reset_mask &= ~FILE_ATTRIBUTE_SYSTEM;
        }
        if ((g_flags & ATTRIB_FLAG_REMOVE_HIDDEN) != 0u) {
            g_reset_mask &= ~FILE_ATTRIBUTE_HIDDEN;
        }
        if ((g_flags & ATTRIB_FLAG_REMOVE_READONLY) != 0u) {
            g_reset_mask &= ~FILE_ATTRIBUTE_READONLY;
        }
        if ((g_flags & ATTRIB_FLAG_REMOVE_ARCHIVE) != 0u) {
            g_reset_mask &= ~FILE_ATTRIBUTE_ARCHIVE;
        }

        g_make_mask = 0u;
        if ((g_flags & ATTRIB_FLAG_ADD_SYSTEM) != 0u) {
            g_make_mask |= FILE_ATTRIBUTE_SYSTEM;
        }
        if ((g_flags & ATTRIB_FLAG_ADD_HIDDEN) != 0u) {
            g_make_mask |= FILE_ATTRIBUTE_HIDDEN;
        }
        if ((g_flags & ATTRIB_FLAG_ADD_READONLY) != 0u) {
            g_make_mask |= FILE_ATTRIBUTE_READONLY;
        }
        if ((g_flags & ATTRIB_FLAG_ADD_ARCHIVE) != 0u) {
            g_make_mask |= FILE_ATTRIBUTE_ARCHIVE;
        }
    } else {
        g_print_attrib_info = 1u;
        g_reset_mask = 0xFFFFFFFFu;
        g_make_mask = 0u;
    }
}

/* Matches ATTRIB::Initialize() ActOnDirectory rule (attrib.cxx). */
static void update_act_on_directory(void) {
    if ((g_flags & ATTRIB_FLAG_RECURSE) != 0u ||
        (g_flags & ATTRIB_FLAG_HAS_FILENAME) == 0u ||
        has_wildcard(g_path_buf, g_path_len) != 0u) {
        g_act_on_directory = ((g_flags & ATTRIB_FLAG_ACT_ON_DIRS) != 0u) ? 1u : 0u;
    } else {
        g_act_on_directory = 1u;
    }
}

/*
 * Check conflicting switch pairs from ATTRIB::Initialize() (attrib.cxx):
 *   /D without /S -> MSG_ATTRIB_INVALID_COMBINATION
 *   +S -S, +H -H, +R -R, +A -A -> MSG_ATTRIB_PARAMETER_NOT_CORRECT
 */
WASM_EXPORT
uint32_t attrib_validate_flags(uint32_t flags) {
    if ((flags & ATTRIB_FLAG_ACT_ON_DIRS) != 0u &&
        (flags & ATTRIB_FLAG_RECURSE) == 0u) {
        return ATTRIB_MSG_INVALID_COMBINATION;
    }
    if (((flags & ATTRIB_FLAG_REMOVE_SYSTEM) != 0u &&
         (flags & ATTRIB_FLAG_ADD_SYSTEM) != 0u) ||
        ((flags & ATTRIB_FLAG_REMOVE_HIDDEN) != 0u &&
         (flags & ATTRIB_FLAG_ADD_HIDDEN) != 0u) ||
        ((flags & ATTRIB_FLAG_REMOVE_READONLY) != 0u &&
         (flags & ATTRIB_FLAG_ADD_READONLY) != 0u) ||
        ((flags & ATTRIB_FLAG_REMOVE_ARCHIVE) != 0u &&
         (flags & ATTRIB_FLAG_ADD_ARCHIVE) != 0u)) {
        return ATTRIB_MSG_PARAMETER_NOT_CORRECT;
    }
    return ATTRIB_OK;
}

WASM_EXPORT
void attrib_reset_stats(void) {
    g_stat_seen_files = 0u;
    g_stat_seen_dirs = 0u;
    g_stat_changed = 0u;
    g_stat_displayed = 0u;
    g_stat_skipped_hidden = 0u;
    g_stat_skipped_system = 0u;
    g_stat_skipped_dirs = 0u;
    g_stat_errors = 0u;
    g_found_file = 0u;
    g_last_new_attrs = 0u;
}

WASM_EXPORT
void attrib_reset(void) {
    g_flags = 0u;
    g_make_mask = 0u;
    g_reset_mask = 0xFFFFFFFFu;
    g_print_attrib_info = 1u;
    g_act_on_directory = 0u;
    g_last_status = ATTRIB_OK;
    g_invalid_len = 0u;
    g_invalid_buf[0] = 0;
    zero_bytes(g_output_buf, ATTRIB_OUTPUT_CAP);
    set_default_path();
    attrib_reset_stats();
}

WASM_EXPORT
uint32_t attrib_get_input_buf(void) {
    return (uint32_t)(unsigned long)g_input_buf;
}

WASM_EXPORT
uint32_t attrib_get_output_buf(void) {
    return (uint32_t)(unsigned long)g_output_buf;
}

WASM_EXPORT
uint32_t attrib_get_path_buf(void) {
    return (uint32_t)(unsigned long)g_path_buf;
}

WASM_EXPORT
uint32_t attrib_get_invalid_buf(void) {
    return (uint32_t)(unsigned long)g_invalid_buf;
}

WASM_EXPORT
uint32_t attrib_get_flags(void) {
    return g_flags;
}

WASM_EXPORT
uint32_t attrib_get_make_mask(void) {
    return g_make_mask;
}

WASM_EXPORT
uint32_t attrib_get_reset_mask(void) {
    return g_reset_mask;
}

WASM_EXPORT
uint32_t attrib_get_print_mode(void) {
    return g_print_attrib_info;
}

WASM_EXPORT
uint32_t attrib_get_act_on_directory(void) {
    return g_act_on_directory;
}

WASM_EXPORT
uint32_t attrib_get_path_len(void) {
    return g_path_len;
}

WASM_EXPORT
uint32_t attrib_get_invalid_len(void) {
    return g_invalid_len;
}

WASM_EXPORT
uint32_t attrib_get_last_status(void) {
    return g_last_status;
}

WASM_EXPORT
uint32_t attrib_get_last_new_attrs(void) {
    return g_last_new_attrs;
}

WASM_EXPORT
uint32_t attrib_get_found_file(void) {
    return g_found_file;
}

/*
 * Parse a command-line argument string stored at input_buf[0..len].
 * Skips nothing automatically; call with arguments after "attrib"
 * (or set skip_prog=1 to skip the first token as ProgramNameArgument).
 */
WASM_EXPORT
uint32_t attrib_parse_cmdline(uint32_t len, uint32_t skip_prog) {
    uint32_t i = 0u;
    uint32_t tok_index = 0u;
    uint32_t valid;

    if (len > ATTRIB_INPUT_CAP) {
        len = ATTRIB_INPUT_CAP;
    }

    attrib_reset();

    while (i < len) {
        uint8_t tok[ATTRIB_PATH_CAP];
        uint32_t tlen = 0u;
        uint32_t quoted = 0u;

        while (i < len && is_space(g_input_buf[i]) != 0u) {
            i++;
        }
        if (i >= len) {
            break;
        }

        while (i < len) {
            uint8_t c = g_input_buf[i];
            if (c == (uint8_t)'"') {
                quoted = quoted ? 0u : 1u;
                i++;
                continue;
            }
            if (quoted == 0u && is_space(c) != 0u) {
                break;
            }
            if (tlen < ATTRIB_PATH_CAP - 1u) {
                tok[tlen++] = c;
            }
            i++;
        }
        tok[tlen] = 0;

        if (skip_prog != 0u && tok_index == 0u) {
            tok_index++;
            continue;
        }
        tok_index++;

        if (tlen == 0u) {
            continue;
        }

        if (tok[0] == (uint8_t)'+' && tlen == 2u) {
            uint8_t u = to_upper_ascii(tok[1]);
            if (u == (uint8_t)'S') {
                g_flags |= ATTRIB_FLAG_ADD_SYSTEM;
            } else if (u == (uint8_t)'H') {
                g_flags |= ATTRIB_FLAG_ADD_HIDDEN;
            } else if (u == (uint8_t)'R') {
                g_flags |= ATTRIB_FLAG_ADD_READONLY;
            } else if (u == (uint8_t)'A') {
                g_flags |= ATTRIB_FLAG_ADD_ARCHIVE;
            } else {
                record_invalid(tok, tlen);
                g_last_status = ATTRIB_MSG_INVALID_SWITCH;
                return g_last_status;
            }
        } else if (tok[0] == (uint8_t)'-' && tlen == 2u) {
            uint8_t u = to_upper_ascii(tok[1]);
            if (u == (uint8_t)'S') {
                g_flags |= ATTRIB_FLAG_REMOVE_SYSTEM;
            } else if (u == (uint8_t)'H') {
                g_flags |= ATTRIB_FLAG_REMOVE_HIDDEN;
            } else if (u == (uint8_t)'R') {
                g_flags |= ATTRIB_FLAG_REMOVE_READONLY;
            } else if (u == (uint8_t)'A') {
                g_flags |= ATTRIB_FLAG_REMOVE_ARCHIVE;
            } else {
                record_invalid(tok, tlen);
                g_last_status = ATTRIB_MSG_INVALID_SWITCH;
                return g_last_status;
            }
        } else if (tok[0] == (uint8_t)'/' && tlen == 2u) {
            uint8_t u = to_upper_ascii(tok[1]);
            if (u == (uint8_t)'S') {
                g_flags |= ATTRIB_FLAG_RECURSE;
            } else if (u == (uint8_t)'D') {
                g_flags |= ATTRIB_FLAG_ACT_ON_DIRS;
            } else if (u == (uint8_t)'?') {
                g_flags |= ATTRIB_FLAG_HELP;
            } else {
                record_invalid(tok, tlen);
                g_last_status = ATTRIB_MSG_INVALID_SWITCH;
                return g_last_status;
            }
        } else if (tok[0] == (uint8_t)'+' || tok[0] == (uint8_t)'-' || tok[0] == (uint8_t)'/') {
            record_invalid(tok, tlen);
            g_last_status = ATTRIB_MSG_INVALID_SWITCH;
            return g_last_status;
        } else {
            if ((g_flags & ATTRIB_FLAG_HAS_FILENAME) != 0u) {
                g_last_status = ATTRIB_MSG_PARAMETER_NOT_CORRECT;
                return g_last_status;
            }
            g_flags |= ATTRIB_FLAG_HAS_FILENAME;
            record_path(tok, tlen);
        }
    }

    valid = attrib_validate_flags(g_flags);
    if (valid != ATTRIB_OK) {
        g_last_status = valid;
        return valid;
    }

    if ((g_flags & ATTRIB_FLAG_HELP) != 0u) {
        g_last_status = ATTRIB_MSG_HELP_MESSAGE;
        return g_last_status;
    }

    update_masks_from_flags();
    update_act_on_directory();
    g_last_status = ATTRIB_OK;
    return ATTRIB_OK;
}

/*
 * Check if path is a bare drive ("C:") and normalize to "C:\" per
 * ATTRIB::Initialize() (attrib.cxx:322-343).
 * Writes result into g_output_buf and returns byte length.
 */
WASM_EXPORT
uint32_t attrib_normalize_drive_prefix(uint32_t path_ptr, uint32_t path_len) {
    const uint8_t *src = (const uint8_t *)(unsigned long)path_ptr;
    uint32_t n = path_len;

    if (n >= ATTRIB_OUTPUT_CAP - 1u) {
        n = ATTRIB_OUTPUT_CAP - 2u;
    }
    copy_bytes(g_output_buf, src, n);

    if (n == 2u && is_alpha_ascii(g_output_buf[0]) != 0u &&
        g_output_buf[1] == (uint8_t)':') {
        g_output_buf[2] = (uint8_t)'\\';
        n = 3u;
    }
    g_output_buf[n] = 0;
    return n;
}

/* Pure helper: compute new attributes given current attrs and masks. */
WASM_EXPORT
uint32_t attrib_apply_masks(uint32_t current_attrs, uint32_t reset_mask, uint32_t make_mask) {
    return (current_attrs & reset_mask) | make_mask;
}

/* Map Win32 error to NT 5.1 attrib message ID (attrib.cxx). */
WASM_EXPORT
uint32_t attrib_map_win32_error(uint32_t win32_err) {
    if (win32_err == ERROR_ACCESS_DENIED) {
        return ATTRIB_MSG_ACCESS_DENIED;
    }
    return ATTRIB_MSG_UNABLE_TO_CHANGE_ATTRIBUTE;
}

/*
 * Decide whether ATTRIB::ChangeFileAttributes (attrib.cxx:571-647) allows
 * changing attributes on a file with `current_attrs` under `flags`.
 * Returns ATTRIB_OK if allowed, or MSG_ATTRIB_NOT_RESETTING_HIDDEN_FILE /
 * MSG_ATTRIB_NOT_RESETTING_SYS_FILE if refused.
 */
WASM_EXPORT
uint32_t attrib_check_change_allowed(uint32_t flags, uint32_t current_attrs) {
    uint32_t touch_sys = ((flags & (ATTRIB_FLAG_ADD_SYSTEM | ATTRIB_FLAG_REMOVE_SYSTEM)) != 0u) ? 1u : 0u;
    uint32_t touch_hid = ((flags & (ATTRIB_FLAG_ADD_HIDDEN | ATTRIB_FLAG_REMOVE_HIDDEN)) != 0u) ? 1u : 0u;

    if (touch_sys != 0u && touch_hid != 0u) {
        return ATTRIB_OK;
    }
    if (touch_hid == 0u && (current_attrs & FILE_ATTRIBUTE_HIDDEN) != 0u) {
        return ATTRIB_MSG_NOT_RESETTING_HIDDEN_FILE;
    }
    if (touch_sys == 0u && (current_attrs & FILE_ATTRIBUTE_SYSTEM) != 0u) {
        return ATTRIB_MSG_NOT_RESETTING_SYS_FILE;
    }
    return ATTRIB_OK;
}

/*
 * Format the 11-byte attribute prefix from ATTRIB::DisplayFileAttribute:
 *   "%lc  %lc%lc%lc     " -> e.g. "A  SHR     "
 */
WASM_EXPORT
uint32_t attrib_format_prefix(uint32_t attrs, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(unsigned long)out_ptr;
    if (out_cap < ATTRIB_PREFIX_LEN) {
        return 0u;
    }
    out[0] = ((attrs & FILE_ATTRIBUTE_ARCHIVE) != 0u)  ? (uint8_t)'A' : (uint8_t)' ';
    out[1] = (uint8_t)' ';
    out[2] = (uint8_t)' ';
    out[3] = ((attrs & FILE_ATTRIBUTE_SYSTEM) != 0u)   ? (uint8_t)'S' : (uint8_t)' ';
    out[4] = ((attrs & FILE_ATTRIBUTE_HIDDEN) != 0u)   ? (uint8_t)'H' : (uint8_t)' ';
    out[5] = ((attrs & FILE_ATTRIBUTE_READONLY) != 0u) ? (uint8_t)'R' : (uint8_t)' ';
    out[6] = (uint8_t)' ';
    out[7] = (uint8_t)' ';
    out[8] = (uint8_t)' ';
    out[9] = (uint8_t)' ';
    out[10] = (uint8_t)' ';
    if (out_cap > ATTRIB_PREFIX_LEN) {
        out[ATTRIB_PREFIX_LEN] = 0;
    }
    return ATTRIB_PREFIX_LEN;
}

/*
 * Format a complete output line matching ATTRIB::DisplayFileAttribute:
 *   "A  SHR     C:\\path\\to\\file\r\n"
 * Returns total byte length written (excluding trailing NUL).
 */
WASM_EXPORT
uint32_t attrib_format_line(uint32_t attrs, uint32_t path_ptr, uint32_t path_len,
                            uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(unsigned long)out_ptr;
    const uint8_t *path = (const uint8_t *)(unsigned long)path_ptr;
    uint32_t need = ATTRIB_PREFIX_LEN + path_len + 2u;

    if (out_cap < need) {
        return 0u;
    }
    attrib_format_prefix(attrs, out_ptr, out_cap);
    copy_bytes(out + ATTRIB_PREFIX_LEN, path, path_len);
    out[ATTRIB_PREFIX_LEN + path_len] = (uint8_t)'\r';
    out[ATTRIB_PREFIX_LEN + path_len + 1u] = (uint8_t)'\n';
    if (out_cap > need) {
        out[need] = 0;
    }
    return need;
}

/*
 * Evaluate one filesystem node against the parsed attrib state.
 * Updates statistics and g_last_new_attrs.
 * Returns one of ATTRIB_MSG_*.
 */
WASM_EXPORT
uint32_t attrib_eval_entry(uint32_t current_attrs, uint32_t win32_err) {
    uint32_t is_dir = ((current_attrs & FILE_ATTRIBUTE_DIRECTORY) != 0u) ? 1u : 0u;
    uint32_t check;

    if (is_dir != 0u && g_act_on_directory == 0u) {
        g_stat_skipped_dirs++;
        g_last_status = ATTRIB_MSG_SKIPPED_DIR;
        return g_last_status;
    }

    if (is_dir != 0u) {
        g_stat_seen_dirs++;
    } else {
        g_stat_seen_files++;
    }
    g_found_file = 1u;

    if (g_print_attrib_info != 0u) {
        g_last_new_attrs = current_attrs;
        g_stat_displayed++;
        g_last_status = ATTRIB_MSG_DISPLAY;
        return g_last_status;
    }

    check = attrib_check_change_allowed(g_flags, current_attrs);
    if (check == ATTRIB_MSG_NOT_RESETTING_HIDDEN_FILE) {
        g_stat_skipped_hidden++;
        g_last_new_attrs = current_attrs;
        g_last_status = check;
        return check;
    }
    if (check == ATTRIB_MSG_NOT_RESETTING_SYS_FILE) {
        g_stat_skipped_system++;
        g_last_new_attrs = current_attrs;
        g_last_status = check;
        return check;
    }

    if (win32_err != 0u) {
        g_stat_errors++;
        g_last_new_attrs = current_attrs;
        g_last_status = attrib_map_win32_error(win32_err);
        return g_last_status;
    }

    g_last_new_attrs = attrib_apply_masks(current_attrs, g_reset_mask, g_make_mask);
    g_stat_changed++;
    g_last_status = ATTRIB_MSG_CHANGED;
    return g_last_status;
}

/*
 * Check ATTRIB::DisplayFileNotFoundMessage() condition (attrib.cxx:490-516).
 */
WASM_EXPORT
uint32_t attrib_finalize_status(void) {
    if (g_found_file == 0u) {
        g_last_status = ATTRIB_MSG_FILE_NOT_FOUND;
        return ATTRIB_MSG_FILE_NOT_FOUND;
    }
    g_last_status = ATTRIB_OK;
    return ATTRIB_OK;
}

/*
 * Retrieve evaluation statistics:
 *   0: seen_files, 1: seen_dirs, 2: changed, 3: displayed,
 *   4: skipped_hidden, 5: skipped_system, 6: skipped_dirs, 7: errors
 */
WASM_EXPORT
uint32_t attrib_get_stat(uint32_t index) {
    switch (index) {
        case 0u: return g_stat_seen_files;
        case 1u: return g_stat_seen_dirs;
        case 2u: return g_stat_changed;
        case 3u: return g_stat_displayed;
        case 4u: return g_stat_skipped_hidden;
        case 5u: return g_stat_skipped_system;
        case 6u: return g_stat_skipped_dirs;
        case 7u: return g_stat_errors;
        default: return 0u;
    }
}
