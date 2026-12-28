/*
 * Standalone freestanding C -> WASM port of NT 5.1 find.exe text search
 * engine: command-line switch parser (/V /C /N /I /OFF /OFFLINE /?),
 * DOS5 filename compatibility check, backward substring line matcher with
 * ASCII case-folding and invert mode, line numbering and count formatting,
 * offline file skipping, exit codes (0/1/2), and search statistics.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/find/find.hxx
 *   base/fs/utils/find/find.cxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* MAX_LINE_LEN from base/fs/utils/find/find.cxx */
#define MAX_LINE_LEN                1024u

/* CompareString equality return value checked in FIND::SearchStream (== 2) */
#define CSTR_EQUAL                  2u

/* Win32 CompareString / file attribute flags referenced in find.cxx */
#define NORM_IGNORECASE             0x00000001u
#define FILE_ATTRIBUTE_OFFLINE      0x00001000u

/* Process exit codes (_ErrorLevel) from base/fs/utils/find/find.cxx */
#define FIND_EXIT_MATCH             0u
#define FIND_EXIT_NO_MATCH          1u
#define FIND_EXIT_ERROR             2u

/* Option bitmask for find_set_options / find_get_flags */
#define FIND_OPT_CASE_INSENSITIVE   0x00000001u /* /I */
#define FIND_OPT_NEGATIVE_SEARCH    0x00000002u /* /V */
#define FIND_OPT_COUNT_LINES        0x00000004u /* /C */
#define FIND_OPT_DISPLAY_NUMBERS    0x00000008u /* /N */
#define FIND_OPT_INCLUDE_OFFLINE    0x00000010u /* /OFF or /OFFLINE */
#define FIND_OPT_DISPLAY_HELP       0x00000020u /* /? */

/* Message IDs matching DisplayMessage / DisplayMessageAndExit in find.cxx */
#define MSG_FIND_NONE                   0u
#define MSG_FIND_USAGE                  1u
#define MSG_FIND_INVALID_SWITCH         2u
#define MSG_FIND_INVALID_FORMAT         3u
#define MSG_FIND_FILE_NOT_FOUND         4u
#define MSG_FIND_UNABLE_TO_READ_FILE    5u
#define MSG_FIND_OUT_OF_MEMORY          6u
#define MSG_FIND_OFFLINE_FILES_SKIPPED  7u
#define MSG_ACCESS_DENIED               8u
#define MSG_FIND_BANNER                 9u
#define MSG_FIND_COUNT_BANNER           10u
#define MSG_FIND_COUNT                  11u
#define MSG_FIND_LINE_AND_NUMBER        12u
#define MSG_FIND_LINEONLY               13u

/* Static buffer limits (kept static for 64 KiB wasm stack). */
#define MAX_CMD_BUF                 1024u
#define MAX_DATA_BUF                65536u
#define MAX_OUT_BUF                 8192u
#define MAX_PATH_BUF                260u
#define MAX_PATHS                   16u
#define MAX_MATCH_RECORDS           256u

typedef struct {
    uint32_t line_number;
    uint32_t line_len;
    uint32_t match_pos;
} FindMatchRecord;

/* State mirroring class FIND in base/fs/utils/find/find.hxx */
static uint32_t g_case_sensitive;           /* _CaseSensitive */
static uint32_t g_lines_containing_pattern; /* _LinesContainingPattern */
static uint32_t g_output_lines;             /* _OutputLines */
static uint32_t g_output_line_numbers;      /* _OutputLineNumbers */
static uint32_t g_skip_offline_files;       /* _SkipOfflineFiles */
static uint32_t g_display_help;             /* FlagDisplayHelp */
static uint32_t g_pattern_set;              /* StringPattern.IsValueSet() */
static uint32_t g_error_level;              /* _ErrorLevel */
static uint32_t g_last_msg_id;
static uint32_t g_print_skip_warning;       /* PrintSkipWarning in SearchFiles */

static uint32_t g_pattern_len;
static uint8_t g_pattern[MAX_LINE_LEN];

static uint32_t g_path_count;
static uint32_t g_path_lens[MAX_PATHS];
static uint8_t g_paths[MAX_PATHS][MAX_PATH_BUF];

static uint32_t g_invalid_switch_len;
static uint8_t g_invalid_switch[MAX_PATH_BUF];

/* Search statistics and bounded match record table */
static uint32_t g_total_lines;
static uint32_t g_total_matches;
static uint32_t g_files_searched;
static uint32_t g_files_skipped_offline;
static uint32_t g_match_record_count;
static FindMatchRecord g_match_records[MAX_MATCH_RECORDS];

/* Static I/O buffers */
static uint8_t g_cmd_buf[MAX_CMD_BUF];
static uint8_t g_data_buf[MAX_DATA_BUF];
static uint8_t g_out_buf[MAX_OUT_BUF];
static uint32_t g_out_len;
static uint8_t g_line_buf[MAX_LINE_LEN];

/* Byte helpers avoid emitting memcpy/memset under freestanding wasm32. */
static void zero_bytes(volatile uint8_t *dst, uint32_t len) {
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

static uint8_t ascii_toupper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint8_t ascii_tolower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint32_t is_sep(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t bytes_eq_ci(const uint8_t *a, uint32_t a_len,
                            const char *lit, uint32_t lit_len) {
    uint32_t i;
    if (a_len != lit_len) {
        return 0u;
    }
    for (i = 0u; i < lit_len; i++) {
        if (ascii_toupper(a[i]) != ascii_toupper((uint8_t)lit[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void out_byte(uint8_t c) {
    if (g_out_len < MAX_OUT_BUF) {
        g_out_buf[g_out_len++] = c;
    }
}

static void out_bytes(const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        out_byte(src[i]);
    }
}

static void out_cstr(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        out_byte((uint8_t)s[i]);
        i++;
    }
}

static void out_upper_bytes(const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        out_byte(ascii_toupper(src[i]));
    }
}

static void out_u32_dec(uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        out_byte((uint8_t)'0');
        return;
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)((uint8_t)'0' + (uint8_t)(val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        n--;
        out_byte(tmp[n]);
    }
}

/*
 * Compare two slices with optional NORM_IGNORECASE.
 * Mirrors CompareString(...) == 2 (CSTR_EQUAL) in FIND::SearchStream.
 */
static uint32_t compare_span(const uint8_t *pat, const uint8_t *txt,
                             uint32_t len, uint32_t compare_flags) {
    uint32_t i;
    uint32_t ignore_case = (compare_flags & NORM_IGNORECASE) ? 1u : 0u;
    for (i = 0u; i < len; i++) {
        uint8_t a = pat[i];
        uint8_t b = txt[i];
        if (ignore_case) {
            a = ascii_tolower(a);
            b = ascii_tolower(b);
        }
        if (a != b) {
            return (a < b) ? 1u : 3u;
        }
    }
    return CSTR_EQUAL;
}

/*
 * Backward substring search mirroring FIND::SearchStream in find.cxx:
 *   - A 0-length pattern ("") never matches a line.
 *   - Starts at LastPosInLine = LineLen - PatternLen and walks down to 0.
 * Returns (match_pos + 1) if found, or 0 if not found.
 */
static uint32_t find_match_line_internal(const uint8_t *line, uint32_t line_len,
                                         const uint8_t *pat, uint32_t pat_len,
                                         uint32_t case_sensitive) {
    uint32_t compare_flags;
    uint32_t pos;

    if (pat_len == 0u || line_len < pat_len) {
        return 0u;
    }

    compare_flags = case_sensitive ? 0u : NORM_IGNORECASE;
    pos = line_len - pat_len;
    for (;;) {
        if (compare_span(pat, line + pos, pat_len, compare_flags) == CSTR_EQUAL) {
            return pos + 1u;
        }
        if (pos == 0u) {
            break;
        }
        pos--;
    }
    return 0u;
}

static void record_match(uint32_t line_number, uint32_t line_len, uint32_t match_pos) {
    if (g_match_record_count < MAX_MATCH_RECORDS) {
        g_match_records[g_match_record_count].line_number = line_number;
        g_match_records[g_match_record_count].line_len = line_len;
        g_match_records[g_match_record_count].match_pos = match_pos;
        g_match_record_count++;
    }
}

static void reset_search_stats(void) {
    g_total_lines = 0u;
    g_total_matches = 0u;
    g_files_searched = 0u;
    g_files_skipped_offline = 0u;
    g_print_skip_warning = 0u;
    g_match_record_count = 0u;
    g_out_len = 0u;
    g_error_level = FIND_EXIT_NO_MATCH;
    g_last_msg_id = MSG_FIND_NONE;
}

WASM_EXPORT void find_reset(void) {
    g_case_sensitive = 1u;
    g_lines_containing_pattern = 1u;
    g_output_lines = 1u;
    g_output_line_numbers = 0u;
    g_skip_offline_files = 1u;
    g_display_help = 0u;
    g_pattern_set = 0u;
    g_pattern_len = 0u;
    g_path_count = 0u;
    g_invalid_switch_len = 0u;

    zero_bytes((volatile uint8_t *)g_pattern, MAX_LINE_LEN);
    zero_bytes((volatile uint8_t *)g_invalid_switch, MAX_PATH_BUF);
    reset_search_stats();
}

WASM_EXPORT uint32_t find_get_cmd_buf(void) {
    return (uint32_t)(&g_cmd_buf[0]);
}

WASM_EXPORT uint32_t find_get_cmd_cap(void) {
    return MAX_CMD_BUF;
}

WASM_EXPORT uint32_t find_get_data_buf(void) {
    return (uint32_t)(&g_data_buf[0]);
}

WASM_EXPORT uint32_t find_get_data_cap(void) {
    return MAX_DATA_BUF;
}

WASM_EXPORT uint32_t find_get_out_buf(void) {
    return (uint32_t)(&g_out_buf[0]);
}

WASM_EXPORT uint32_t find_get_out_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t find_get_exit_code(void) {
    return g_error_level;
}

WASM_EXPORT uint32_t find_get_last_msg_id(void) {
    return g_last_msg_id;
}

WASM_EXPORT uint32_t find_get_flags(void) {
    uint32_t flags = 0u;
    if (!g_case_sensitive) {
        flags |= FIND_OPT_CASE_INSENSITIVE;
    }
    if (!g_lines_containing_pattern) {
        flags |= FIND_OPT_NEGATIVE_SEARCH;
    }
    if (!g_output_lines) {
        flags |= FIND_OPT_COUNT_LINES;
    }
    if (g_output_line_numbers) {
        flags |= FIND_OPT_DISPLAY_NUMBERS;
    }
    if (!g_skip_offline_files) {
        flags |= FIND_OPT_INCLUDE_OFFLINE;
    }
    if (g_display_help) {
        flags |= FIND_OPT_DISPLAY_HELP;
    }
    return flags;
}

WASM_EXPORT uint32_t find_set_options(uint32_t flags) {
    g_case_sensitive = (flags & FIND_OPT_CASE_INSENSITIVE) ? 0u : 1u;
    g_lines_containing_pattern = (flags & FIND_OPT_NEGATIVE_SEARCH) ? 0u : 1u;
    g_output_lines = (flags & FIND_OPT_COUNT_LINES) ? 0u : 1u;
    g_output_line_numbers = (flags & FIND_OPT_DISPLAY_NUMBERS) ? 1u : 0u;
    g_skip_offline_files = (flags & FIND_OPT_INCLUDE_OFFLINE) ? 0u : 1u;
    g_display_help = (flags & FIND_OPT_DISPLAY_HELP) ? 1u : 0u;
    return find_get_flags();
}

WASM_EXPORT uint32_t find_get_case_sensitive(void) {
    return g_case_sensitive;
}

WASM_EXPORT uint32_t find_get_lines_containing_pattern(void) {
    return g_lines_containing_pattern;
}

WASM_EXPORT uint32_t find_get_output_lines(void) {
    return g_output_lines;
}

WASM_EXPORT uint32_t find_get_output_line_numbers(void) {
    return g_output_line_numbers;
}

WASM_EXPORT uint32_t find_get_skip_offline_files(void) {
    return g_skip_offline_files;
}

WASM_EXPORT uint32_t find_get_display_help(void) {
    return g_display_help;
}

WASM_EXPORT uint32_t find_get_pattern_len(void) {
    return g_pattern_len;
}

WASM_EXPORT uint32_t find_get_path_count(void) {
    return g_path_count;
}

WASM_EXPORT uint32_t find_get_total_lines(void) {
    return g_total_lines;
}

WASM_EXPORT uint32_t find_get_total_matches(void) {
    return g_total_matches;
}

WASM_EXPORT uint32_t find_get_files_searched(void) {
    return g_files_searched;
}

WASM_EXPORT uint32_t find_get_files_skipped_offline(void) {
    return g_files_skipped_offline;
}

WASM_EXPORT uint32_t find_get_skip_warning(void) {
    return g_print_skip_warning;
}

WASM_EXPORT uint32_t find_get_match_count(void) {
    return g_match_record_count;
}

WASM_EXPORT uint32_t find_get_match_line_number(uint32_t index) {
    if (index >= g_match_record_count) {
        return 0u;
    }
    return g_match_records[index].line_number;
}

WASM_EXPORT uint32_t find_get_match_pos(uint32_t index) {
    if (index >= g_match_record_count) {
        return 0u;
    }
    return g_match_records[index].match_pos;
}

WASM_EXPORT uint32_t find_get_match_line_len(uint32_t index) {
    if (index >= g_match_record_count) {
        return 0u;
    }
    return g_match_records[index].line_len;
}

/*
 * Mirrors FIND::IsDos5CompatibleFileName in base/fs/utils/find/find.cxx:
 * returns 0 if path starts with '"', 1 otherwise.
 */
WASM_EXPORT uint32_t find_is_dos5_compatible_path(uint32_t offset, uint32_t len) {
    if (offset >= MAX_DATA_BUF || len == 0u) {
        return 1u;
    }
    if (g_data_buf[offset] == (uint8_t)'"') {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t find_set_pattern(uint32_t offset, uint32_t len) {
    uint32_t clamped;
    if (offset > MAX_DATA_BUF) {
        g_last_msg_id = MSG_FIND_INVALID_FORMAT;
        g_error_level = FIND_EXIT_ERROR;
        return FIND_EXIT_ERROR;
    }
    if (len > MAX_DATA_BUF - offset) {
        len = MAX_DATA_BUF - offset;
    }
    clamped = (len >= MAX_LINE_LEN) ? (MAX_LINE_LEN - 1u) : len;
    copy_bytes(g_pattern, g_data_buf + offset, clamped);
    g_pattern[clamped] = 0u;
    g_pattern_len = clamped;
    g_pattern_set = 1u;
    return 0u;
}

/*
 * Parse NT 5.1 FIND command line arguments stored in g_cmd_buf[0..cmd_len).
 * Supports /I, /V, /C, /N, /OFF, /OFFLINE, /?, quoted "string" with ""
 * escaping for literal double quote, and optional file path arguments.
 * Mirrors FIND::Initialize in base/fs/utils/find/find.cxx.
 */
WASM_EXPORT uint32_t find_parse_cmdline(uint32_t cmd_len) {
    uint32_t pos = 0u;
    uint32_t flag_i = 0u;
    uint32_t flag_v = 0u;
    uint32_t flag_c = 0u;
    uint32_t flag_n = 0u;
    uint32_t flag_off = 0u;
    uint32_t flag_help = 0u;

    find_reset();

    if (cmd_len > MAX_CMD_BUF) {
        cmd_len = MAX_CMD_BUF;
    }

    while (pos < cmd_len) {
        uint8_t c;

        while (pos < cmd_len && is_sep(g_cmd_buf[pos])) {
            pos++;
        }
        if (pos >= cmd_len) {
            break;
        }

        c = g_cmd_buf[pos];
        if (c == (uint8_t)'/') {
            uint32_t sw_start = pos;
            uint32_t sw_len;
            const uint8_t *sw_name;

            pos++;
            while (pos < cmd_len && !is_sep(g_cmd_buf[pos]) &&
                   g_cmd_buf[pos] != (uint8_t)'/' &&
                   g_cmd_buf[pos] != (uint8_t)'"') {
                pos++;
            }
            sw_name = g_cmd_buf + sw_start + 1u;
            sw_len = pos - (sw_start + 1u);

            if (bytes_eq_ci(sw_name, sw_len, "I", 1u)) {
                flag_i = 1u;
            } else if (bytes_eq_ci(sw_name, sw_len, "V", 1u)) {
                flag_v = 1u;
            } else if (bytes_eq_ci(sw_name, sw_len, "C", 1u)) {
                flag_c = 1u;
            } else if (bytes_eq_ci(sw_name, sw_len, "N", 1u)) {
                flag_n = 1u;
            } else if (bytes_eq_ci(sw_name, sw_len, "OFF", 3u) ||
                       bytes_eq_ci(sw_name, sw_len, "OFFLINE", 7u)) {
                flag_off = 1u;
            } else if (bytes_eq_ci(sw_name, sw_len, "?", 1u)) {
                flag_help = 1u;
            } else {
                uint32_t copy_len = (sw_len + 1u < MAX_PATH_BUF) ? (sw_len + 1u) : (MAX_PATH_BUF - 1u);
                copy_bytes(g_invalid_switch, g_cmd_buf + sw_start, copy_len);
                g_invalid_switch[copy_len] = 0u;
                g_invalid_switch_len = copy_len;
                g_last_msg_id = MSG_FIND_INVALID_SWITCH;
                g_error_level = FIND_EXIT_ERROR;
                return FIND_EXIT_ERROR;
            }
        } else if (c == (uint8_t)'"') {
            if (g_pattern_set) {
                g_last_msg_id = MSG_FIND_INVALID_FORMAT;
                g_error_level = FIND_EXIT_ERROR;
                return FIND_EXIT_ERROR;
            }
            pos++;
            g_pattern_len = 0u;
            for (;;) {
                if (pos >= cmd_len) {
                    /* Unterminated quoted string. */
                    g_last_msg_id = MSG_FIND_INVALID_FORMAT;
                    g_error_level = FIND_EXIT_ERROR;
                    return FIND_EXIT_ERROR;
                }
                if (g_cmd_buf[pos] == (uint8_t)'"') {
                    if (pos + 1u < cmd_len && g_cmd_buf[pos + 1u] == (uint8_t)'"') {
                        /* Doubled quote inside string produces one literal quote. */
                        if (g_pattern_len < MAX_LINE_LEN - 1u) {
                            g_pattern[g_pattern_len++] = (uint8_t)'"';
                        }
                        pos += 2u;
                        continue;
                    }
                    pos++;
                    break;
                }
                if (g_pattern_len < MAX_LINE_LEN - 1u) {
                    g_pattern[g_pattern_len++] = g_cmd_buf[pos];
                }
                pos++;
            }
            g_pattern[g_pattern_len] = 0u;
            g_pattern_set = 1u;
        } else {
            uint32_t tok_start = pos;
            uint32_t tok_len;
            while (pos < cmd_len && !is_sep(g_cmd_buf[pos])) {
                pos++;
            }
            tok_len = pos - tok_start;
            if (!g_pattern_set) {
                /* Pattern must precede path arguments and be double-quoted. */
                g_last_msg_id = MSG_FIND_INVALID_FORMAT;
                g_error_level = FIND_EXIT_ERROR;
                return FIND_EXIT_ERROR;
            }
            if (g_path_count < MAX_PATHS) {
                uint32_t clamped = (tok_len < MAX_PATH_BUF) ? tok_len : (MAX_PATH_BUF - 1u);
                copy_bytes(g_paths[g_path_count], g_cmd_buf + tok_start, clamped);
                g_paths[g_path_count][clamped] = 0u;
                g_path_lens[g_path_count] = clamped;
                g_path_count++;
            }
        }
    }

    if (flag_help) {
        g_display_help = 1u;
        g_last_msg_id = MSG_FIND_USAGE;
        g_error_level = FIND_EXIT_MATCH;
        return FIND_EXIT_MATCH;
    }

    if (!g_pattern_set) {
        g_last_msg_id = MSG_FIND_INVALID_FORMAT;
        g_error_level = FIND_EXIT_ERROR;
        return FIND_EXIT_ERROR;
    }

    g_case_sensitive = flag_i ? 0u : 1u;
    g_lines_containing_pattern = flag_v ? 0u : 1u;
    g_output_lines = flag_c ? 0u : 1u;
    g_output_line_numbers = flag_n ? 1u : 0u;
    g_skip_offline_files = flag_off ? 0u : 1u;
    g_error_level = FIND_EXIT_NO_MATCH;
    g_last_msg_id = MSG_FIND_NONE;
    return 0u;
}

WASM_EXPORT uint32_t find_match_line(uint32_t line_off, uint32_t line_len,
                                     uint32_t pat_off, uint32_t pat_len,
                                     uint32_t case_sensitive) {
    if (line_off > MAX_DATA_BUF || pat_off > MAX_DATA_BUF) {
        return 0u;
    }
    if (line_len > MAX_DATA_BUF - line_off) {
        line_len = MAX_DATA_BUF - line_off;
    }
    if (pat_len > MAX_DATA_BUF - pat_off) {
        pat_len = MAX_DATA_BUF - pat_off;
    }
    return find_match_line_internal(g_data_buf + line_off, line_len,
                                    g_data_buf + pat_off, pat_len,
                                    case_sensitive);
}

static uint32_t search_stream_internal(const uint8_t *data, uint32_t data_len) {
    uint32_t pos = 0u;
    uint32_t line_count = 0u;
    uint32_t found_count = 0u;

    while (pos < data_len) {
        uint32_t line_len = 0u;
        uint32_t raw_start = pos;
        uint32_t raw_len;
        uint32_t match_ret;
        uint32_t found;
        uint32_t selected;

        while (pos < data_len && data[pos] != (uint8_t)'\n') {
            pos++;
        }
        raw_len = pos - raw_start;
        if (pos < data_len && data[pos] == (uint8_t)'\n') {
            pos++;
        }

        if (raw_len > 0u && data[raw_start + raw_len - 1u] == (uint8_t)'\r') {
            raw_len--;
        }

        line_len = (raw_len >= MAX_LINE_LEN) ? (MAX_LINE_LEN - 1u) : raw_len;
        copy_bytes(g_line_buf, data + raw_start, line_len);
        g_line_buf[line_len] = 0u;

        line_count++;
        match_ret = find_match_line_internal(g_line_buf, line_len,
                                             g_pattern, g_pattern_len,
                                             g_case_sensitive);
        found = (match_ret != 0u) ? 1u : 0u;
        selected = ((g_lines_containing_pattern && found) ||
                    (!g_lines_containing_pattern && !found)) ? 1u : 0u;

        if (selected) {
            found_count++;
            record_match(line_count, line_len, found ? (match_ret - 1u) : 0u);
            if (g_output_lines) {
                if (g_output_line_numbers) {
                    out_byte((uint8_t)'[');
                    out_u32_dec(line_count);
                    out_byte((uint8_t)']');
                    g_last_msg_id = MSG_FIND_LINE_AND_NUMBER;
                } else {
                    g_last_msg_id = MSG_FIND_LINEONLY;
                }
                out_bytes(g_line_buf, line_len);
                out_byte((uint8_t)'\r');
                out_byte((uint8_t)'\n');
            }
        }
    }

    g_total_lines += line_count;
    g_total_matches += found_count;
    g_files_searched++;

    if (found_count > 0u) {
        /* Set _ErrorLevel to 0 to indicate at least one match was found. */
        g_error_level = FIND_EXIT_MATCH;
    }

    return found_count;
}

WASM_EXPORT uint32_t find_search_stdin(uint32_t data_len) {
    uint32_t found_count;
    if (data_len > MAX_DATA_BUF) {
        data_len = MAX_DATA_BUF;
    }
    if (!g_pattern_set) {
        g_last_msg_id = MSG_FIND_INVALID_FORMAT;
        g_error_level = FIND_EXIT_ERROR;
        return 0u;
    }

    reset_search_stats();
    found_count = search_stream_internal(g_data_buf, data_len);

    if (!g_output_lines) {
        out_u32_dec(found_count);
        out_byte((uint8_t)'\r');
        out_byte((uint8_t)'\n');
        g_last_msg_id = MSG_FIND_COUNT;
    }
    return found_count;
}

WASM_EXPORT uint32_t find_search_file(uint32_t name_off, uint32_t name_len,
                                      uint32_t data_off, uint32_t data_len,
                                      uint32_t file_attrs) {
    uint32_t found_count;
    if (name_off > MAX_DATA_BUF || data_off > MAX_DATA_BUF) {
        g_last_msg_id = MSG_FIND_FILE_NOT_FOUND;
        g_error_level = FIND_EXIT_ERROR;
        return 0u;
    }
    if (name_len > MAX_DATA_BUF - name_off) {
        name_len = MAX_DATA_BUF - name_off;
    }
    if (data_len > MAX_DATA_BUF - data_off) {
        data_len = MAX_DATA_BUF - data_off;
    }
    if (!g_pattern_set) {
        g_last_msg_id = MSG_FIND_INVALID_FORMAT;
        g_error_level = FIND_EXIT_ERROR;
        return 0u;
    }

    if (find_is_dos5_compatible_path(name_off, name_len) == 0u) {
        g_last_msg_id = MSG_FIND_INVALID_FORMAT;
        g_error_level = FIND_EXIT_ERROR;
        return 0u;
    }

    if ((file_attrs & FILE_ATTRIBUTE_OFFLINE) != 0u && g_skip_offline_files) {
        g_files_skipped_offline++;
        g_print_skip_warning = 1u;
        g_last_msg_id = MSG_FIND_OFFLINE_FILES_SKIPPED;
        return 0u;
    }

    if (g_output_lines) {
        out_cstr("\r\n---------- ");
        out_upper_bytes(g_data_buf + name_off, name_len);
        out_cstr("\r\n");
        g_last_msg_id = MSG_FIND_BANNER;
    }

    found_count = search_stream_internal(g_data_buf + data_off, data_len);

    if (!g_output_lines) {
        out_cstr("\r\n---------- ");
        out_upper_bytes(g_data_buf + name_off, name_len);
        out_cstr(": ");
        out_u32_dec(found_count);
        out_cstr("\r\n");
        g_last_msg_id = MSG_FIND_COUNT_BANNER;
    }

    return found_count;
}

WASM_EXPORT uint32_t find_selftest(void) {
    uint32_t mask = 0u;
    const char *cmd1 = "/I /N \"foo\" test.txt";
    const char *sample = "alpha\r\nFOO bar foo\r\nbaz\r\n";
    uint32_t i;
    uint32_t n;

    /* Bit 0: switch parser (/I /N "foo" test.txt) */
    for (i = 0u; cmd1[i] != '\0'; i++) {
        g_cmd_buf[i] = (uint8_t)cmd1[i];
    }
    if (find_parse_cmdline(i) == 0u &&
        g_case_sensitive == 0u &&
        g_output_line_numbers == 1u &&
        g_output_lines == 1u &&
        g_lines_containing_pattern == 1u &&
        g_pattern_len == 3u &&
        g_path_count == 1u) {
        mask |= 0x01u;
    }

    /* Bit 1: backward search with case-folding */
    for (i = 0u; sample[i] != '\0'; i++) {
        g_data_buf[i] = (uint8_t)sample[i];
    }
    n = find_search_stdin(i);
    if (n == 1u && g_error_level == FIND_EXIT_MATCH &&
        g_match_record_count == 1u &&
        g_match_records[0].line_number == 2u &&
        g_match_records[0].match_pos == 8u) {
        mask |= 0x02u;
    }

    /* Bit 2: empty pattern never matches, /V selects all lines */
    find_reset();
    g_pattern_set = 1u;
    g_pattern_len = 0u;
    g_lines_containing_pattern = 0u;
    n = find_search_stdin(i);
    if (n == 3u && g_error_level == FIND_EXIT_MATCH) {
        mask |= 0x04u;
    }

    /* Bit 3: invalid switch returns exit code 2 */
    g_cmd_buf[0] = (uint8_t)'/';
    g_cmd_buf[1] = (uint8_t)'Z';
    if (find_parse_cmdline(2u) == FIND_EXIT_ERROR &&
        g_last_msg_id == MSG_FIND_INVALID_SWITCH) {
        mask |= 0x08u;
    }

    find_reset();
    return mask;
}
