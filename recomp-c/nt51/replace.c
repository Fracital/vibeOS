/*
 * Standalone freestanding C -> WASM port of NT 5.1 replace.exe command-line
 * parser, switch conflict validator, file replace/add decision engine,
 * wildcard matcher, exit-code logic, and statistics formatter.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/replace/replace.hxx
 *   base/fs/utils/replace/argument.cxx
 *   base/fs/utils/replace/replace.cxx
 *   base/fs/utils/replace/support.cxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Exit codes from base/fs/utils/replace/replace.hxx */
#define EXIT_NORMAL                 0u
#define EXIT_FILE_NOT_FOUND         2u
#define EXIT_PATH_NOT_FOUND         3u
#define EXIT_ACCESS_DENIED          5u
#define EXIT_NO_MEMORY              8u
#define EXIT_COMMAND_LINE_ERROR     11u
#define EXIT_INVALID_DRIVE          15u

/* Win32 / FSN_ATTRIBUTE flags used in base/fs/utils/replace/replace.cxx */
#define FILE_ATTRIBUTE_READONLY     0x00000001u
#define FILE_ATTRIBUTE_DIRECTORY    0x00000010u

/* CTRL_C character from base/fs/utils/replace/replace.cxx */
#define CTRL_C                      3u

/* INITIAL_PATHSTRING_BUFFER_SIZE (MAX_PATH) from replace.cxx */
#define INITIAL_PATHSTRING_BUFFER_SIZE  260u

/* Switch bitmask matching class REPLACE flags in replace.hxx / argument.cxx */
#define REPLACE_FLAG_ADD            0x00000001u  /* /A (_AddSwitch) */
#define REPLACE_FLAG_PROMPT         0x00000002u  /* /P (_PromptSwitch) */
#define REPLACE_FLAG_READONLY       0x00000004u  /* /R (_ReadOnlySwitch) */
#define REPLACE_FLAG_SUBDIR         0x00000008u  /* /S (_SubdirSwitch) */
#define REPLACE_FLAG_COMPARE_TIME   0x00000010u  /* /U (_CompareTimeSwitch) */
#define REPLACE_FLAG_WAIT           0x00000020u  /* /W (_WaitSwitch) */
#define REPLACE_FLAG_HELP           0x00000040u  /* /? (HelpSwitch) */

/* Message / error IDs corresponding to REPLACE_* ids in argument.cxx / replace.cxx / support.cxx */
#define REPLACE_MSG_NONE                            0u
#define REPLACE_MSG_USAGE                           1u
#define REPLACE_MSG_ADDING                          2u
#define REPLACE_MSG_REPLACING                       3u
#define REPLACE_MSG_ADD_YES_NO                      4u
#define REPLACE_MSG_REPLACE_YES_NO                  5u
#define REPLACE_MSG_FILES_ADDED                     6u
#define REPLACE_MSG_NO_FILES_ADDED                  7u
#define REPLACE_MSG_FILES_REPLACED                  8u
#define REPLACE_MSG_NO_FILES_REPLACED               9u
#define REPLACE_MSG_PRESS_ANY_KEY                   10u
#define REPLACE_ERROR_NO_MEMORY                     11u
#define REPLACE_ERROR_PARSE                         12u
#define REPLACE_ERROR_INVALID_SWITCH                13u
#define REPLACE_ERROR_SOURCE_PATH_REQUIRED          14u
#define REPLACE_ERROR_INVALID_PARAMETER_COMBINATION 15u
#define REPLACE_ERROR_PATH_NOT_FOUND                16u
#define REPLACE_ERROR_NO_FILES_FOUND                17u
#define REPLACE_ERROR_ACCESS_DENIED                 18u
#define REPLACE_ERROR_EXTENDED                      19u

/* Action codes returned by replace_decide() */
#define REPLACE_ACTION_SKIP_DIR         0u
#define REPLACE_ACTION_SKIP_EXISTS      1u  /* /A when destination already exists */
#define REPLACE_ACTION_SKIP_MISSING     2u  /* replace mode when destination missing */
#define REPLACE_ACTION_SKIP_NOT_OLDER   3u  /* /U when !(dst_time < src_time) */
#define REPLACE_ACTION_SKIP_PROMPT      4u  /* /P declined */
#define REPLACE_ACTION_ADD              5u  /* AddFiles(): copy new file */
#define REPLACE_ACTION_REPLACE          6u  /* ReplaceFiles(): overwrite file */
#define REPLACE_ACTION_ACCESS_DENIED    7u  /* read-only dst without /R */

/* Buffer capacities (static globals keep wasm stack tiny). */
#define REPLACE_INPUT_CAP           1024u
#define REPLACE_PATH_CAP            INITIAL_PATHSTRING_BUFFER_SIZE
#define REPLACE_INVALID_CAP         128u
#define REPLACE_SUMMARY_CAP         128u

static uint8_t g_input_buf[REPLACE_INPUT_CAP];
static uint8_t g_src_path[REPLACE_PATH_CAP];
static uint8_t g_dst_path[REPLACE_PATH_CAP];
static uint8_t g_invalid_arg[REPLACE_INVALID_CAP];
static uint8_t g_summary_buf[REPLACE_SUMMARY_CAP];

static uint32_t g_flags;
static uint32_t g_src_len;
static uint32_t g_dst_len;
static uint32_t g_invalid_len;
static uint32_t g_summary_len;
static uint32_t g_has_src;
static uint32_t g_has_dst;
static uint32_t g_exit_code;
static uint32_t g_msg_id;
static uint32_t g_need_reset_ro;

/* Counters from class REPLACE in replace.hxx */
static uint32_t g_files_added;
static uint32_t g_files_replaced;
static uint32_t g_files_skipped;

/* Manual byte loops avoid emitting memcpy/memset imports. */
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

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_sep(uint8_t c) {
    /* ArgLex.PutSeparators( " /\t" ) in argument.cxx; also treat \r/\n as ws */
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_switch_prefix(uint8_t c) {
    /* _Switches.Initialize( L"/-" ) in argument.cxx */
    return (c == (uint8_t)'/' || c == (uint8_t)'-') ? 1u : 0u;
}

static uint32_t switch_char_to_flag(uint8_t c) {
    /* _MultipleSwitch.Initialize( L"/APRSUW?" ) in argument.cxx */
    uint8_t u = to_upper_ascii(c);
    if (u == (uint8_t)'A') return REPLACE_FLAG_ADD;
    if (u == (uint8_t)'P') return REPLACE_FLAG_PROMPT;
    if (u == (uint8_t)'R') return REPLACE_FLAG_READONLY;
    if (u == (uint8_t)'S') return REPLACE_FLAG_SUBDIR;
    if (u == (uint8_t)'U') return REPLACE_FLAG_COMPARE_TIME;
    if (u == (uint8_t)'W') return REPLACE_FLAG_WAIT;
    if (u == (uint8_t)'?') return REPLACE_FLAG_HELP;
    return 0u;
}

static uint32_t buf_has_wildcard(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (buf[i] == (uint8_t)'*' || buf[i] == (uint8_t)'?') {
            return 1u;
        }
    }
    return 0u;
}

static void set_invalid_arg(const uint8_t *src, uint32_t len) {
    if (len >= REPLACE_INVALID_CAP) {
        len = REPLACE_INVALID_CAP - 1u;
    }
    copy_bytes(g_invalid_arg, src, len);
    g_invalid_arg[len] = 0u;
    g_invalid_len = len;
}

static void set_error(uint32_t msg_id, uint32_t exit_code) {
    g_msg_id = msg_id;
    g_exit_code = exit_code;
}

static uint32_t append_str(uint8_t *dst, uint32_t pos, uint32_t cap, const uint8_t *s) {
    uint32_t i = 0u;
    while (s[i] != 0u && pos + 1u < cap) {
        dst[pos++] = s[i++];
    }
    return pos;
}

static uint32_t append_u32_dec(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t val) {
    uint8_t digits[12];
    uint32_t n = 0u;
    if (val == 0u) {
        if (pos + 1u < cap) {
            dst[pos++] = (uint8_t)'0';
        }
        return pos;
    }
    while (val > 0u && n < 12u) {
        uint32_t q = val / 10u;
        uint32_t r = val - q * 10u;
        digits[n++] = (uint8_t)((uint8_t)'0' + (uint8_t)r);
        val = q;
    }
    while (n > 0u && pos + 1u < cap) {
        dst[pos++] = digits[--n];
    }
    return pos;
}

/*
 * CheckArgumentConsistency() from base/fs/utils/replace/argument.cxx.
 */
static uint32_t check_argument_consistency(uint32_t dst_is_file) {
    if ((g_flags & REPLACE_FLAG_HELP) != 0u) {
        set_error(REPLACE_MSG_USAGE, EXIT_NORMAL);
        return EXIT_NORMAL;
    }

    if (g_has_src == 0u || g_src_len == 0u) {
        set_error(REPLACE_ERROR_SOURCE_PATH_REQUIRED, EXIT_COMMAND_LINE_ERROR);
        return EXIT_COMMAND_LINE_ERROR;
    }

    /* /A cannot be combined with /S or /U */
    if ((g_flags & REPLACE_FLAG_ADD) != 0u &&
        ((g_flags & (REPLACE_FLAG_SUBDIR | REPLACE_FLAG_COMPARE_TIME)) != 0u)) {
        set_error(REPLACE_ERROR_INVALID_PARAMETER_COMBINATION, EXIT_COMMAND_LINE_ERROR);
        return EXIT_COMMAND_LINE_ERROR;
    }

    /* Default destination path is CURRENT_DIRECTORY (".") */
    if (g_has_dst == 0u || g_dst_len == 0u) {
        g_dst_path[0] = (uint8_t)'.';
        g_dst_path[1] = 0u;
        g_dst_len = 1u;
        g_has_dst = 1u;
    } else if (buf_has_wildcard(g_dst_path, g_dst_len) != 0u || dst_is_file != 0u) {
        set_error(REPLACE_ERROR_PATH_NOT_FOUND, EXIT_PATH_NOT_FOUND);
        return EXIT_PATH_NOT_FOUND;
    }

    set_error(REPLACE_MSG_NONE, EXIT_NORMAL);
    return EXIT_NORMAL;
}

WASM_EXPORT void replace_reset_stats(void) {
    g_files_added = 0u;
    g_files_replaced = 0u;
    g_files_skipped = 0u;
    g_need_reset_ro = 0u;
}

WASM_EXPORT void replace_reset(void) {
    zero_bytes(g_src_path, REPLACE_PATH_CAP);
    zero_bytes(g_dst_path, REPLACE_PATH_CAP);
    zero_bytes(g_invalid_arg, REPLACE_INVALID_CAP);
    zero_bytes(g_summary_buf, REPLACE_SUMMARY_CAP);
    g_flags = 0u;
    g_src_len = 0u;
    g_dst_len = 0u;
    g_invalid_len = 0u;
    g_summary_len = 0u;
    g_has_src = 0u;
    g_has_dst = 0u;
    g_exit_code = EXIT_NORMAL;
    g_msg_id = REPLACE_MSG_NONE;
    replace_reset_stats();
}

WASM_EXPORT uint8_t *replace_input_ptr(void) {
    return g_input_buf;
}

WASM_EXPORT uint32_t replace_input_cap(void) {
    return REPLACE_INPUT_CAP;
}

WASM_EXPORT uint8_t *replace_src_ptr(void) {
    return g_src_path;
}

WASM_EXPORT uint32_t replace_src_len(void) {
    return g_src_len;
}

WASM_EXPORT uint8_t *replace_dst_ptr(void) {
    return g_dst_path;
}

WASM_EXPORT uint32_t replace_dst_len(void) {
    return g_dst_len;
}

WASM_EXPORT uint8_t *replace_invalid_ptr(void) {
    return g_invalid_arg;
}

WASM_EXPORT uint32_t replace_invalid_len(void) {
    return g_invalid_len;
}

WASM_EXPORT uint8_t *replace_summary_ptr(void) {
    return g_summary_buf;
}

WASM_EXPORT uint32_t replace_summary_len(void) {
    return g_summary_len;
}

WASM_EXPORT uint32_t replace_get_flags(void) {
    return g_flags;
}

WASM_EXPORT uint32_t replace_get_exit_code(void) {
    return g_exit_code;
}

WASM_EXPORT uint32_t replace_get_msg_id(void) {
    return g_msg_id;
}

WASM_EXPORT uint32_t replace_is_help(void) {
    return ((g_flags & REPLACE_FLAG_HELP) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t replace_get_files_added(void) {
    return g_files_added;
}

WASM_EXPORT uint32_t replace_get_files_replaced(void) {
    return g_files_replaced;
}

WASM_EXPORT uint32_t replace_get_files_skipped(void) {
    return g_files_skipped;
}

WASM_EXPORT uint32_t replace_get_need_reset_ro(void) {
    return g_need_reset_ro;
}

WASM_EXPORT uint32_t replace_has_wildcard(const uint8_t *ptr, uint32_t len) {
    return buf_has_wildcard(ptr, len);
}

/*
 * Parses a command line in g_input_buf[0..len) following argument.cxx:
 *   - First positional token (or quoted string) is ProgramNameArgument, skipped.
 *   - Switches start with '/' or '-' and accept combined letters from "APRSUW?".
 *   - Separators are space, tab, '\r', '\n', and '/' before another switch.
 *   - Next two positional arguments are SourcePathArgument and DestinationPathArgument.
 *   - Extra positional arguments or unknown switches return EXIT_COMMAND_LINE_ERROR (11).
 *   - Unclosed quotes return REPLACE_ERROR_PARSE with EXIT_COMMAND_LINE_ERROR (11).
 */
WASM_EXPORT uint32_t replace_parse_cmdline(uint32_t len, uint32_t dst_is_file) {
    uint32_t pos = 0u;
    uint32_t positional_count = 0u;
    uint8_t tok[REPLACE_PATH_CAP];
    uint32_t tok_len;

    replace_reset();
    if (len > REPLACE_INPUT_CAP) {
        len = REPLACE_INPUT_CAP;
    }

    while (pos < len) {
        uint32_t is_sw = 0u;
        uint32_t in_quote = 0u;

        while (pos < len && is_sep(g_input_buf[pos]) != 0u) {
            pos++;
        }
        if (pos >= len) {
            break;
        }

        if (is_switch_prefix(g_input_buf[pos]) != 0u) {
            is_sw = 1u;
            tok_len = 0u;
            /* Capture switch token up to separator or another '/' switch prefix. */
            if (tok_len + 1u < REPLACE_PATH_CAP) {
                tok[tok_len++] = g_input_buf[pos];
            }
            pos++;
            while (pos < len && is_sep(g_input_buf[pos]) == 0u && g_input_buf[pos] != (uint8_t)'/') {
                if (tok_len + 1u < REPLACE_PATH_CAP) {
                    tok[tok_len++] = g_input_buf[pos];
                }
                pos++;
            }
            tok[tok_len] = 0u;

            if (tok_len < 2u) {
                set_invalid_arg(tok, tok_len);
                set_error(REPLACE_ERROR_INVALID_SWITCH, EXIT_COMMAND_LINE_ERROR);
                return EXIT_COMMAND_LINE_ERROR;
            }
            {
                uint32_t j;
                for (j = 1u; j < tok_len; j++) {
                    uint32_t bit = switch_char_to_flag(tok[j]);
                    if (bit == 0u) {
                        set_invalid_arg(tok, tok_len);
                        set_error(REPLACE_ERROR_INVALID_SWITCH, EXIT_COMMAND_LINE_ERROR);
                        return EXIT_COMMAND_LINE_ERROR;
                    }
                    g_flags |= bit;
                }
            }
            (void)is_sw;
            continue;
        }

        /* Positional token (supports double quotes as in PutStartQuotes/PutEndQuotes). */
        tok_len = 0u;
        while (pos < len) {
            uint8_t c = g_input_buf[pos];
            if (in_quote != 0u) {
                if (c == (uint8_t)'"') {
                    in_quote = 0u;
                    pos++;
                } else {
                    if (tok_len + 1u < REPLACE_PATH_CAP) {
                        tok[tok_len++] = c;
                    }
                    pos++;
                }
            } else {
                if (is_sep(c) != 0u || c == (uint8_t)'/') {
                    break;
                }
                if (c == (uint8_t)'"') {
                    in_quote = 1u;
                    pos++;
                } else {
                    if (tok_len + 1u < REPLACE_PATH_CAP) {
                        tok[tok_len++] = c;
                    }
                    pos++;
                }
            }
        }
        tok[tok_len] = 0u;

        if (in_quote != 0u) {
            set_error(REPLACE_ERROR_PARSE, EXIT_COMMAND_LINE_ERROR);
            return EXIT_COMMAND_LINE_ERROR;
        }

        if (positional_count == 0u) {
            /* ProgramNameArgument */
            positional_count = 1u;
        } else if (positional_count == 1u) {
            /* SourcePathArgument */
            copy_bytes(g_src_path, tok, tok_len + 1u);
            g_src_len = tok_len;
            g_has_src = 1u;
            positional_count = 2u;
        } else if (positional_count == 2u) {
            /* DestinationPathArgument */
            copy_bytes(g_dst_path, tok, tok_len + 1u);
            g_dst_len = tok_len;
            g_has_dst = 1u;
            positional_count = 3u;
        } else {
            /* Too many positional arguments */
            set_invalid_arg(tok, tok_len);
            set_error(REPLACE_ERROR_INVALID_SWITCH, EXIT_COMMAND_LINE_ERROR);
            return EXIT_COMMAND_LINE_ERROR;
        }
    }

    return check_argument_consistency(dst_is_file);
}

/*
 * Validates source and destination directory/file states matching
 * GetDirectoryAndPattern() and GetDirectory() in base/fs/utils/replace/replace.cxx.
 */
WASM_EXPORT uint32_t replace_validate_paths(
    uint32_t src_is_dir,
    uint32_t src_dir_exists,
    uint32_t dst_exists,
    uint32_t dst_is_dir,
    uint32_t dst_has_wildcard
) {
    if (src_is_dir != 0u) {
        set_error(REPLACE_ERROR_NO_FILES_FOUND, EXIT_FILE_NOT_FOUND);
        return EXIT_FILE_NOT_FOUND;
    }
    if (src_dir_exists == 0u) {
        set_error(REPLACE_ERROR_PATH_NOT_FOUND, EXIT_PATH_NOT_FOUND);
        return EXIT_PATH_NOT_FOUND;
    }
    if (dst_has_wildcard != 0u || dst_exists == 0u || dst_is_dir == 0u) {
        set_error(REPLACE_ERROR_PATH_NOT_FOUND, EXIT_PATH_NOT_FOUND);
        return EXIT_PATH_NOT_FOUND;
    }
    set_error(REPLACE_MSG_NONE, EXIT_NORMAL);
    return EXIT_NORMAL;
}

/*
 * Wait switch (/W) Ctrl-C check from REPLACE::DoReplace() in replace.cxx.
 */
WASM_EXPORT uint32_t replace_apply_wait_char(uint32_t ch) {
    if (ch == CTRL_C) {
        set_error(REPLACE_MSG_NONE, EXIT_PATH_NOT_FOUND);
        return EXIT_PATH_NOT_FOUND;
    }
    return EXIT_NORMAL;
}

/*
 * Per-file decision engine mirroring REPLACE::AddFiles() and REPLACE::ReplaceFiles()
 * in base/fs/utils/replace/replace.cxx.
 *
 * File timestamps are passed as split (hi, lo) uint32_t pairs (no 64-bit ops).
 * Updates g_files_added, g_files_replaced, g_files_skipped, g_need_reset_ro,
 * g_msg_id, and g_exit_code.
 */
WASM_EXPORT uint32_t replace_decide(
    uint32_t dst_exists,
    uint32_t dst_attrs,
    uint32_t src_attrs,
    uint32_t dst_time_hi,
    uint32_t dst_time_lo,
    uint32_t src_time_hi,
    uint32_t src_time_lo,
    uint32_t prompt_yes
) {
    g_need_reset_ro = 0u;

    /* GetFileArray() excludes FILE_ATTRIBUTE_DIRECTORY entries. */
    if ((src_attrs & FILE_ATTRIBUTE_DIRECTORY) != 0u) {
        g_files_skipped++;
        return REPLACE_ACTION_SKIP_DIR;
    }

    if ((g_flags & REPLACE_FLAG_ADD) != 0u) {
        /* AddFiles(): add only when target does not already exist. */
        if (dst_exists != 0u) {
            g_files_skipped++;
            return REPLACE_ACTION_SKIP_EXISTS;
        }
        if ((g_flags & REPLACE_FLAG_PROMPT) != 0u && prompt_yes == 0u) {
            g_files_skipped++;
            g_msg_id = REPLACE_MSG_ADD_YES_NO;
            return REPLACE_ACTION_SKIP_PROMPT;
        }
        g_files_added++;
        g_msg_id = REPLACE_MSG_ADDING;
        return REPLACE_ACTION_ADD;
    }

    /* ReplaceFiles(): replace only when target exists. */
    if (dst_exists == 0u) {
        g_files_skipped++;
        return REPLACE_ACTION_SKIP_MISSING;
    }

    /* /U (_CompareTimeSwitch): proceed only when *TimeDst < *TimeSrc. */
    if ((g_flags & REPLACE_FLAG_COMPARE_TIME) != 0u) {
        uint32_t dst_older = 0u;
        if (dst_time_hi < src_time_hi) {
            dst_older = 1u;
        } else if (dst_time_hi == src_time_hi && dst_time_lo < src_time_lo) {
            dst_older = 1u;
        }
        if (dst_older == 0u) {
            g_files_skipped++;
            return REPLACE_ACTION_SKIP_NOT_OLDER;
        }
    }

    /* Read-only destination requires /R (_ReadOnlySwitch), else EXIT_ACCESS_DENIED (5). */
    if ((dst_attrs & FILE_ATTRIBUTE_READONLY) != 0u) {
        if ((g_flags & REPLACE_FLAG_READONLY) == 0u) {
            set_error(REPLACE_ERROR_ACCESS_DENIED, EXIT_ACCESS_DENIED);
            return REPLACE_ACTION_ACCESS_DENIED;
        }
        g_need_reset_ro = 1u;
    }

    if ((g_flags & REPLACE_FLAG_PROMPT) != 0u && prompt_yes == 0u) {
        g_need_reset_ro = 0u;
        g_files_skipped++;
        g_msg_id = REPLACE_MSG_REPLACE_YES_NO;
        return REPLACE_ACTION_SKIP_PROMPT;
    }

    g_files_replaced++;
    g_msg_id = REPLACE_MSG_REPLACING;
    return REPLACE_ACTION_REPLACE;
}

/*
 * Case-insensitive wildcard matcher for filename patterns ('*' and '?').
 */
WASM_EXPORT uint32_t replace_match_pattern(
    const uint8_t *pat,
    uint32_t pat_len,
    const uint8_t *name,
    uint32_t name_len
) {
    uint32_t pi = 0u;
    uint32_t ni = 0u;
    uint32_t star_p = 0xffffffffu;
    uint32_t star_n = 0u;

    while (ni < name_len) {
        if (pi < pat_len &&
            (pat[pi] == (uint8_t)'?' || to_upper_ascii(pat[pi]) == to_upper_ascii(name[ni]))) {
            pi++;
            ni++;
        } else if (pi < pat_len && pat[pi] == (uint8_t)'*') {
            star_p = pi++;
            star_n = ni;
        } else if (star_p != 0xffffffffu) {
            pi = star_p + 1u;
            ni = ++star_n;
        } else {
            return 0u;
        }
    }

    while (pi < pat_len && pat[pi] == (uint8_t)'*') {
        pi++;
    }
    return (pi == pat_len) ? 1u : 0u;
}

/*
 * Formats summary line mirroring DisplayMessageAndExit() in base/fs/utils/replace/support.cxx.
 */
WASM_EXPORT uint32_t replace_format_summary(void) {
    uint32_t pos = 0u;

    zero_bytes(g_summary_buf, REPLACE_SUMMARY_CAP);
    if ((g_flags & REPLACE_FLAG_ADD) != 0u) {
        if (g_files_added == 0u) {
            pos = append_str(g_summary_buf, pos, REPLACE_SUMMARY_CAP, (const uint8_t *)"No files added");
            g_msg_id = REPLACE_MSG_NO_FILES_ADDED;
        } else {
            pos = append_u32_dec(g_summary_buf, pos, REPLACE_SUMMARY_CAP, g_files_added);
            pos = append_str(g_summary_buf, pos, REPLACE_SUMMARY_CAP, (const uint8_t *)" file(s) added");
            g_msg_id = REPLACE_MSG_FILES_ADDED;
        }
    } else {
        if (g_files_replaced == 0u) {
            pos = append_str(g_summary_buf, pos, REPLACE_SUMMARY_CAP, (const uint8_t *)"No files replaced");
            g_msg_id = REPLACE_MSG_NO_FILES_REPLACED;
        } else {
            pos = append_u32_dec(g_summary_buf, pos, REPLACE_SUMMARY_CAP, g_files_replaced);
            pos = append_str(g_summary_buf, pos, REPLACE_SUMMARY_CAP, (const uint8_t *)" file(s) replaced");
            g_msg_id = REPLACE_MSG_FILES_REPLACED;
        }
    }
    g_summary_buf[pos] = 0u;
    g_summary_len = pos;
    return pos;
}
