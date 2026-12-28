/*
 * Standalone freestanding C -> WASM port of NT 5.1 more.com pager engine.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/more/more.hxx
 *   base/fs/utils/more/more.cxx
 *   base/fs/utils/more/pager.hxx
 *   base/fs/utils/more/pager.cxx
 *   base/fs/utils/more/argument.cxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Character constants from more.hxx, more.cxx, and pager.cxx */
#define CARRIAGERETURN          0x0Du
#define LINEFEED                0x0Au
#define FORMFEED                0x0Cu
#define TAB_ASCII               0x09u
#define SPACE_ASCII             0x20u
#define NULL_CHARACTER          0x00u
#define CTRLC_CHARACTER         0x03u

/* Defaults from more.cxx and more.hxx */
#define DEFAULT_TABEXP          8u
#define EXIT_NORMAL             0u
#define EXIT_ERROR              1u
#define STRING_BUFFER_SIZE      128u
#define INVALID_CHNUM           0xFFFFFFFFu

/* Default console geometry (matches standard DOS/NT text console) */
#define DEFAULT_ROWS_IN_PAGE    25u
#define DEFAULT_COLS_IN_PAGE    80u

/* Switch bitmask matching MORE class members in more.hxx */
#define MORE_FLAG_EXTENDED          0x00000001u /* /E */
#define MORE_FLAG_CLEAR_SCREEN      0x00000002u /* /C */
#define MORE_FLAG_EXPAND_FF         0x00000004u /* /P */
#define MORE_FLAG_SQUEEZE_BLANKS    0x00000008u /* /S */
#define MORE_FLAG_HELP              0x00000010u /* /? or /H */
#define MORE_FLAG_START_SET         0x00000020u /* +n */
#define MORE_FLAG_TAB_SET           0x00000040u /* /Tn */
#define MORE_FLAG_HAS_FILES         0x00000080u /* file list present */

/* Status codes matching MORE::CheckArgumentConsistency and ParseArguments */
#define MORE_STATUS_OK              0u
#define MORE_STATUS_HELP            1u
#define MORE_STATUS_TOO_MANY_ARGS   2u /* MORE_ERROR_TOO_MANY_ARGUMENTS */
#define MORE_STATUS_INVALID_PARAM   3u /* MSG_INVALID_PARAMETER */
#define MORE_STATUS_OVERFLOW        4u

/* Option codes matching MORE::DoOption in more.cxx */
#define MORE_OPT_NONE               0u
#define MORE_OPT_CTRL_C             1u
#define MORE_OPT_NEXT_LINE          2u /* Enter */
#define MORE_OPT_NEXT_PAGE          3u /* Space or any key in non-extended mode */
#define MORE_OPT_DISPLAY_LINES      4u /* P */
#define MORE_OPT_SKIP_LINES         5u /* S */
#define MORE_OPT_NEXT_FILE          6u /* F */
#define MORE_OPT_QUIT               7u /* Q */
#define MORE_OPT_SHOW_LINE          8u /* = */
#define MORE_OPT_HELP               9u /* ? */

/* Static buffer capacities (kept static to stay well inside 64 KiB wasm stack) */
#define MORE_CMD_CAP                1024u
#define MORE_INPUT_CAP              16384u
#define MORE_LINE_CAP               4096u
#define MORE_OUTPUT_CAP             32768u
#define MORE_FILES_CAP              1024u
#define MORE_INVALID_CAP            STRING_BUFFER_SIZE

/* Static buffers */
static uint8_t g_cmd_buf[MORE_CMD_CAP];
static uint8_t g_input_buf[MORE_INPUT_CAP];
static uint8_t g_line_buf[MORE_LINE_CAP];
static uint8_t g_output_buf[MORE_OUTPUT_CAP];
static uint8_t g_files_buf[MORE_FILES_CAP];
static uint8_t g_invalid_buf[MORE_INVALID_CAP];

/* MORE argument state (more.hxx) */
static uint32_t g_flags;
static uint32_t g_status;
static uint32_t g_start_at_line;
static uint32_t g_tab_exp;
static uint32_t g_file_count;
static uint32_t g_files_len;
static uint32_t g_invalid_len;
static uint32_t g_extensions_enabled;

/* PAGER state (pager.hxx) */
static uint32_t g_input_len;
static uint32_t g_stream_pos;
static uint32_t g_current_line_number;
static uint32_t g_rows_in_page;
static uint32_t g_cols_in_page;
static uint32_t g_cols_in_screen;
static uint32_t g_has_screen;
static uint32_t g_line_len;
static uint32_t g_line_pos;       /* _Position, INVALID_CHNUM when empty */
static uint32_t g_output_len;
static uint32_t g_ignore_blank_line;
static uint32_t g_output_truncated;

/* Pager statistics */
static uint32_t g_stat_lines_emitted;
static uint32_t g_stat_lines_skipped;
static uint32_t g_stat_blanks_squeezed;
static uint32_t g_stat_formfeeds;
static uint32_t g_stat_wraps;
static uint32_t g_stat_tabs_expanded;
static uint32_t g_stat_screen_clears;
static uint32_t g_stat_pages;

/* Manual byte loops prevent emitting memcpy/memset imports. */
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

static uint32_t is_space_or_tab(uint8_t c) {
    return (c == SPACE_ASCII || c == TAB_ASCII) ? 1u : 0u;
}

static uint32_t is_digit_ascii(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static void set_invalid(const uint8_t *src, uint32_t len) {
    if (len >= MORE_INVALID_CAP) {
        len = MORE_INVALID_CAP - 1u;
    }
    copy_bytes(g_invalid_buf, src, len);
    g_invalid_buf[len] = 0;
    g_invalid_len = len;
}

static uint32_t append_file_arg(const uint8_t *src, uint32_t len) {
    if (g_files_len + len + 1u > MORE_FILES_CAP) {
        return 0u;
    }
    copy_bytes(&g_files_buf[g_files_len], src, len);
    g_files_len += len;
    g_files_buf[g_files_len++] = 0;
    g_file_count++;
    g_flags |= MORE_FLAG_HAS_FILES;
    return 1u;
}

static uint32_t parse_decimal_u32(const uint8_t *src, uint32_t len, uint32_t *out_val) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        uint8_t c = src[i];
        uint32_t d;
        if (!is_digit_ascii(c)) {
            return 0u;
        }
        d = (uint32_t)(c - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
    }
    *out_val = val;
    return 1u;
}

/*
 * Parse switches from a string buffer following MORE::ParseArguments
 * in base/fs/utils/more/argument.cxx:
 *   ArgLex.PutMultipleSwitch( "/ECPSH?" );
 *   ArgLex.PutSwitches( "/" );
 *   ArgLex.PutSeparators( " /\t" );
 *   ArgLex.SetCaseSensitive( FALSE );
 *   ArgLex.PutStartQuotes( "\"" );
 *   ArgLex.PutEndQuotes( "\"" );
 *
 * When allow_files is 0, behaves like MORE::GetArgumentsMore (MORE env var),
 * where file arguments are not permitted.
 * When skip_program_name is non-zero, skips the first non-switch token.
 */
static uint32_t parse_args_internal(uint32_t len, uint32_t allow_files, uint32_t skip_program_name) {
    uint32_t pos = 0u;
    uint32_t first_token = skip_program_name ? 1u : 0u;

    if (len > MORE_CMD_CAP) {
        len = MORE_CMD_CAP;
    }

    while (pos < len) {
        /* Skip whitespace separators */
        while (pos < len && is_space_or_tab(g_cmd_buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            break;
        }

        if (g_cmd_buf[pos] == (uint8_t)'/') {
            uint32_t sw_start = pos;
            uint8_t ch;
            pos++;
            if (pos >= len || is_space_or_tab(g_cmd_buf[pos])) {
                set_invalid(&g_cmd_buf[sw_start], pos - sw_start);
                g_status = MORE_STATUS_INVALID_PARAM;
                return g_status;
            }
            ch = to_upper_ascii(g_cmd_buf[pos]);
            if (ch == (uint8_t)'T') {
                /* /t* (TabExpArgument) */
                uint32_t num_start;
                uint32_t val = 0u;
                pos++;
                num_start = pos;
                while (pos < len && !is_space_or_tab(g_cmd_buf[pos]) && g_cmd_buf[pos] != (uint8_t)'/') {
                    pos++;
                }
                if (!parse_decimal_u32(&g_cmd_buf[num_start], pos - num_start, &val)) {
                    set_invalid(&g_cmd_buf[sw_start], pos - sw_start);
                    g_status = MORE_STATUS_INVALID_PARAM;
                    return g_status;
                }
                g_tab_exp = val;
                g_flags |= MORE_FLAG_TAB_SET;
            } else {
                /* Combined or single flag switches from "/ECPSH?" */
                while (pos < len && !is_space_or_tab(g_cmd_buf[pos]) && g_cmd_buf[pos] != (uint8_t)'/') {
                    uint8_t sc = to_upper_ascii(g_cmd_buf[pos]);
                    if (sc == (uint8_t)'E') {
                        g_flags |= MORE_FLAG_EXTENDED;
                    } else if (sc == (uint8_t)'C') {
                        g_flags |= MORE_FLAG_CLEAR_SCREEN;
                    } else if (sc == (uint8_t)'P') {
                        g_flags |= MORE_FLAG_EXPAND_FF;
                    } else if (sc == (uint8_t)'S') {
                        g_flags |= MORE_FLAG_SQUEEZE_BLANKS;
                    } else if (sc == (uint8_t)'H' || sc == (uint8_t)'?') {
                        g_flags |= MORE_FLAG_HELP;
                    } else {
                        set_invalid(&g_cmd_buf[sw_start], pos + 1u - sw_start);
                        g_status = MORE_STATUS_INVALID_PARAM;
                        return g_status;
                    }
                    pos++;
                }
            }
            first_token = 0u;
        } else if (g_cmd_buf[pos] == (uint8_t)'+' && !first_token) {
            /* +* (StartAtLineArgument) */
            uint32_t tok_start = pos;
            uint32_t num_start;
            uint32_t val = 0u;
            pos++;
            num_start = pos;
            while (pos < len && !is_space_or_tab(g_cmd_buf[pos]) && g_cmd_buf[pos] != (uint8_t)'/') {
                pos++;
            }
            if (!parse_decimal_u32(&g_cmd_buf[num_start], pos - num_start, &val)) {
                set_invalid(&g_cmd_buf[tok_start], pos - tok_start);
                g_status = MORE_STATUS_INVALID_PARAM;
                return g_status;
            }
            g_start_at_line = val;
            g_flags |= MORE_FLAG_START_SET;
        } else {
            /* Quoted or unquoted token (program name or file path) */
            uint32_t tok_start;
            uint32_t tok_end;
            if (g_cmd_buf[pos] == (uint8_t)'"') {
                pos++;
                tok_start = pos;
                while (pos < len && g_cmd_buf[pos] != (uint8_t)'"') {
                    pos++;
                }
                tok_end = pos;
                if (pos < len && g_cmd_buf[pos] == (uint8_t)'"') {
                    pos++;
                }
            } else {
                tok_start = pos;
                while (pos < len && !is_space_or_tab(g_cmd_buf[pos]) && g_cmd_buf[pos] != (uint8_t)'/') {
                    pos++;
                }
                tok_end = pos;
            }

            if (first_token) {
                first_token = 0u;
            } else if (allow_files) {
                if (!append_file_arg(&g_cmd_buf[tok_start], tok_end - tok_start)) {
                    g_status = MORE_STATUS_OVERFLOW;
                    return g_status;
                }
            } else {
                set_invalid(&g_cmd_buf[tok_start], tok_end - tok_start);
                g_status = MORE_STATUS_INVALID_PARAM;
                return g_status;
            }
        }
    }

    return MORE_STATUS_OK;
}

/*
 * CheckArgumentConsistency from base/fs/utils/more/argument.cxx.
 * If extended mode is not enabled (neither /E nor registry EnableExtensions),
 * no extended switches or files are allowed.
 */
static uint32_t check_argument_consistency(void) {
    uint32_t extended_switches;

    if (g_status != MORE_STATUS_OK) {
        return g_status;
    }

    if (g_flags & MORE_FLAG_HELP) {
        g_status = MORE_STATUS_HELP;
        return g_status;
    }

    extended_switches =
        ((g_flags & MORE_FLAG_CLEAR_SCREEN) != 0u) ||
        ((g_flags & MORE_FLAG_EXPAND_FF) != 0u) ||
        ((g_flags & MORE_FLAG_SQUEEZE_BLANKS) != 0u) ||
        ((g_flags & MORE_FLAG_TAB_SET) != 0u) ||
        (g_start_at_line > 0u) ||
        (g_file_count > 0u);

    if (((g_flags & MORE_FLAG_EXTENDED) == 0u) && extended_switches) {
        g_status = MORE_STATUS_TOO_MANY_ARGS;
        return g_status;
    }

    g_status = MORE_STATUS_OK;
    return g_status;
}

static uint32_t effective_tab_exp(uint32_t tab_exp) {
    /*
     * Matches PAGER::DisplayPage and PAGER::SkipLines in pager.cxx:
     *   if ( TabExp > (ULONG)( _ColumnsInPage - 1 ) ) {
     *       TabExp = _ColumnsInPage - 1;
     *   }
     */
    if (g_has_screen && g_cols_in_page > 1u && tab_exp > g_cols_in_page - 1u) {
        return g_cols_in_page - 1u;
    }
    return tab_exp;
}

static void emit_byte(uint8_t b) {
    if (g_output_len < MORE_OUTPUT_CAP) {
        g_output_buf[g_output_len++] = b;
    } else {
        g_output_truncated = 1u;
    }
}

static void emit_crlf(void) {
    emit_byte((uint8_t)CARRIAGERETURN);
    emit_byte((uint8_t)LINEFEED);
}

/*
 * PAGER::DisplayBlankLine in pager.cxx:
 * Emits blank lines terminated by CR+LF.
 */
static void display_blank_lines(uint32_t lines) {
    uint32_t i;
    for (i = 0; i < lines; i++) {
        emit_crlf();
    }
}

/*
 * PAGER::ReadNextString in base/fs/utils/more/pager.cxx:
 * Reads one logical line from g_input_buf into g_line_buf, expanding TAB_ASCII.
 *   - If tab_exp > 0: expand tab at index idx to (tab_exp - (idx % tab_exp)) spaces.
 *   - If tab_exp == 0: eliminate the tab (0 spaces) without advancing idx.
 */
static uint32_t read_next_string(uint32_t tab_exp) {
    uint32_t out_idx = 0u;

    if (g_line_pos != INVALID_CHNUM) {
        return 1u;
    }

    if (g_stream_pos >= g_input_len) {
        return 0u;
    }

    g_current_line_number++;

    while (g_stream_pos < g_input_len) {
        uint8_t c = g_input_buf[g_stream_pos++];
        if (c == (uint8_t)CARRIAGERETURN) {
            if (g_stream_pos < g_input_len && g_input_buf[g_stream_pos] == (uint8_t)LINEFEED) {
                g_stream_pos++;
            }
            break;
        }
        if (c == (uint8_t)LINEFEED) {
            break;
        }
        if (c == (uint8_t)TAB_ASCII) {
            g_stat_tabs_expanded++;
            if (tab_exp > 0u) {
                uint32_t spaces = tab_exp - (out_idx % tab_exp);
                uint32_t k;
                for (k = 0; k < spaces; k++) {
                    if (out_idx < MORE_LINE_CAP) {
                        g_line_buf[out_idx++] = (uint8_t)SPACE_ASCII;
                    }
                }
            }
            /* When tab_exp == 0, tab is dropped and out_idx does not advance. */
        } else {
            if (out_idx < MORE_LINE_CAP) {
                g_line_buf[out_idx++] = c;
            }
        }
    }

    g_line_len = out_idx;
    g_line_pos = 0u;
    return 1u;
}

/*
 * Check whether g_line_buf[start..g_line_len) consists only of BLANKCHARACTERS (" \t").
 * Mirrors _String->Strspn( _Blanks, _Position ) == INVALID_CHNUM in pager.cxx.
 */
static uint32_t is_blank_from(uint32_t start) {
    uint32_t i;
    for (i = start; i < g_line_len; i++) {
        if (!is_space_or_tab(g_line_buf[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t find_formfeed_from(uint32_t start) {
    uint32_t i;
    for (i = start; i < g_line_len; i++) {
        if (g_line_buf[i] == (uint8_t)FORMFEED) {
            return i;
        }
    }
    return INVALID_CHNUM;
}

static uint32_t there_is_more_to_page(void) {
    return (g_stream_pos < g_input_len) ? 1u : 0u;
}

/* ========================================================================
 * Exported WASM API (uint32_t params only to avoid signext i8 ABI issues)
 * ======================================================================== */

WASM_EXPORT void more_reset(void) {
    g_flags = 0u;
    g_status = MORE_STATUS_OK;
    g_start_at_line = 0u;
    g_tab_exp = DEFAULT_TABEXP;
    g_file_count = 0u;
    g_files_len = 0u;
    g_invalid_len = 0u;
    g_extensions_enabled = 0u;

    g_input_len = 0u;
    g_stream_pos = 0u;
    g_current_line_number = 0u;
    g_rows_in_page = DEFAULT_ROWS_IN_PAGE;
    g_cols_in_page = DEFAULT_COLS_IN_PAGE;
    g_cols_in_screen = DEFAULT_COLS_IN_PAGE;
    g_has_screen = 1u;
    g_line_len = 0u;
    g_line_pos = INVALID_CHNUM;
    g_output_len = 0u;
    g_ignore_blank_line = 0u;
    g_output_truncated = 0u;

    g_stat_lines_emitted = 0u;
    g_stat_lines_skipped = 0u;
    g_stat_blanks_squeezed = 0u;
    g_stat_formfeeds = 0u;
    g_stat_wraps = 0u;
    g_stat_tabs_expanded = 0u;
    g_stat_screen_clears = 0u;
    g_stat_pages = 0u;

    zero_bytes(g_files_buf, 16u);
    zero_bytes(g_invalid_buf, 16u);
}

WASM_EXPORT void more_reset_args(void) {
    g_flags = 0u;
    g_status = MORE_STATUS_OK;
    g_start_at_line = 0u;
    g_tab_exp = DEFAULT_TABEXP;
    g_file_count = 0u;
    g_files_len = 0u;
    g_invalid_len = 0u;
    if (g_extensions_enabled) {
        g_flags |= MORE_FLAG_EXTENDED;
    }
}

/* Corresponds to MORE::GetRegistryInfo reading EnableExtensions */
WASM_EXPORT void more_set_extensions_enabled(uint32_t enabled) {
    g_extensions_enabled = enabled ? 1u : 0u;
    if (g_extensions_enabled) {
        g_flags |= MORE_FLAG_EXTENDED;
    }
}

WASM_EXPORT uint32_t more_cmd_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_cmd_buf;
}

WASM_EXPORT uint32_t more_cmd_buf_cap(void) {
    return MORE_CMD_CAP;
}

WASM_EXPORT uint32_t more_input_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_input_buf;
}

WASM_EXPORT uint32_t more_input_buf_cap(void) {
    return MORE_INPUT_CAP;
}

WASM_EXPORT uint32_t more_output_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_output_buf;
}

WASM_EXPORT uint32_t more_output_buf_cap(void) {
    return MORE_OUTPUT_CAP;
}

WASM_EXPORT uint32_t more_files_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_files_buf;
}

WASM_EXPORT uint32_t more_files_buf_len(void) {
    return g_files_len;
}

WASM_EXPORT uint32_t more_invalid_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_invalid_buf;
}

WASM_EXPORT uint32_t more_invalid_buf_len(void) {
    return g_invalid_len;
}

/* Parse MORE environment variable (no file list allowed) */
WASM_EXPORT uint32_t more_parse_env(uint32_t len) {
    return parse_args_internal(len, 0u, 0u);
}

/* Parse command line arguments and run CheckArgumentConsistency */
WASM_EXPORT uint32_t more_parse_cmdline(uint32_t len, uint32_t skip_program_name) {
    uint32_t rc = parse_args_internal(len, 1u, skip_program_name);
    if (rc != MORE_STATUS_OK) {
        return rc;
    }
    if (g_extensions_enabled) {
        g_flags |= MORE_FLAG_EXTENDED;
    }
    return check_argument_consistency();
}

/* Set pager geometry (PAGER::Initialize / QueryScreenSize) */
WASM_EXPORT void more_set_screen(uint32_t has_screen, uint32_t rows, uint32_t cols) {
    g_has_screen = has_screen ? 1u : 0u;
    if (!g_has_screen) {
        g_rows_in_page = INVALID_CHNUM;
        g_cols_in_page = INVALID_CHNUM;
        g_cols_in_screen = INVALID_CHNUM;
    } else {
        g_rows_in_page = (rows > 0u) ? rows : DEFAULT_ROWS_IN_PAGE;
        g_cols_in_page = (cols > 0u) ? cols : DEFAULT_COLS_IN_PAGE;
        g_cols_in_screen = g_cols_in_page;
    }
}

/* Initialize stream position for g_input_buf[0..input_len) */
WASM_EXPORT void more_pager_init(uint32_t input_len) {
    if (input_len > MORE_INPUT_CAP) {
        input_len = MORE_INPUT_CAP;
    }
    g_input_len = input_len;
    g_stream_pos = 0u;
    g_current_line_number = 0u;
    g_line_len = 0u;
    g_line_pos = INVALID_CHNUM;
    g_output_len = 0u;
    g_ignore_blank_line = 0u;
    g_output_truncated = 0u;

    g_stat_lines_emitted = 0u;
    g_stat_lines_skipped = 0u;
    g_stat_blanks_squeezed = 0u;
    g_stat_formfeeds = 0u;
    g_stat_wraps = 0u;
    g_stat_tabs_expanded = 0u;
    g_stat_screen_clears = 0u;
    g_stat_pages = 0u;
}

/* PAGER::SkipLines in base/fs/utils/more/pager.cxx */
WASM_EXPORT uint32_t more_skip_lines(uint32_t lines_to_skip, uint32_t tab_exp) {
    uint32_t eff_tab = effective_tab_exp(tab_exp);
    while (lines_to_skip > 0u && there_is_more_to_page()) {
        lines_to_skip--;
        if (!read_next_string(eff_tab)) {
            return 0u;
        }
        g_line_pos = INVALID_CHNUM;
        g_stat_lines_skipped++;
    }
    return 1u;
}

/*
 * PAGER::DisplayPage in base/fs/utils/more/pager.cxx.
 * Formats up to lines_in_page visual rows into g_output_buf.
 * Wrapped long lines emit CR+LF so callers inspecting g_output_buf see each visual row.
 */
WASM_EXPORT uint32_t more_display_page(
    uint32_t lines_in_page,
    uint32_t clear_screen,
    uint32_t squeeze_blank_lines,
    uint32_t expand_form_feed,
    uint32_t tab_exp
) {
    uint32_t lines_left = lines_in_page;
    uint32_t eff_tab = effective_tab_exp(tab_exp);

    g_output_len = 0u;
    g_output_truncated = 0u;
    g_ignore_blank_line = 0u;
    g_stat_pages++;

    if (clear_screen && g_has_screen) {
        g_stat_screen_clears++;
    }

    while (lines_left > 0u && (there_is_more_to_page() || g_line_pos != INVALID_CHNUM)) {
        uint32_t length;
        uint32_t ff_at;
        uint32_t i;

        if (!read_next_string(eff_tab)) {
            break;
        }

        length = g_line_len - g_line_pos;

        if (squeeze_blank_lines) {
            if (is_blank_from(g_line_pos)) {
                if (g_ignore_blank_line) {
                    g_line_pos = INVALID_CHNUM;
                    g_stat_blanks_squeezed++;
                    continue;
                } else {
                    display_blank_lines(1u);
                    g_line_pos = INVALID_CHNUM;
                    g_ignore_blank_line = 1u;
                    continue;
                }
            } else if (g_ignore_blank_line) {
                lines_left--;
                g_ignore_blank_line = 0u;
                continue;
            }
        }

        if (expand_form_feed) {
            ff_at = find_formfeed_from(g_line_pos);
            if (ff_at != INVALID_CHNUM) {
                if (ff_at == g_line_pos) {
                    g_stat_formfeeds++;
                    if (squeeze_blank_lines) {
                        if (!g_ignore_blank_line) {
                            display_blank_lines(1u);
                            lines_left--;
                            g_ignore_blank_line = 1u;
                        }
                    } else {
                        display_blank_lines(lines_left);
                        lines_left = 0u;
                    }
                    g_line_pos++;
                    if (g_line_pos >= g_line_len) {
                        g_line_pos = INVALID_CHNUM;
                    }
                    continue;
                }
                length = ff_at - g_line_pos;
            }
        }

        if (g_has_screen && length > g_cols_in_page) {
            length = g_cols_in_page;
            g_stat_wraps++;
        }

        for (i = 0; i < length; i++) {
            emit_byte(g_line_buf[g_line_pos + i]);
        }
        g_line_pos += length;
        if (g_line_pos >= g_line_len) {
            g_line_pos = INVALID_CHNUM;
        }
        emit_crlf();

        g_ignore_blank_line = 0u;
        g_stat_lines_emitted++;
        lines_left--;
    }

    return g_output_len;
}

/* Classify an interactive key in MORE::DoOption (more.cxx) */
WASM_EXPORT uint32_t more_classify_option(uint32_t ch, uint32_t extended_mode) {
    uint8_t c = (uint8_t)(ch & 0xFFu);
    uint8_t u;

    if (c == (uint8_t)CTRLC_CHARACTER) {
        return MORE_OPT_CTRL_C;
    }
    if (!extended_mode) {
        return MORE_OPT_NEXT_PAGE;
    }

    u = to_upper_ascii(c);
    if (c == (uint8_t)CARRIAGERETURN) {
        return MORE_OPT_NEXT_LINE;
    }
    if (c == (uint8_t)SPACE_ASCII) {
        return MORE_OPT_NEXT_PAGE;
    }
    if (u == (uint8_t)'P') {
        return MORE_OPT_DISPLAY_LINES;
    }
    if (u == (uint8_t)'S') {
        return MORE_OPT_SKIP_LINES;
    }
    if (u == (uint8_t)'F') {
        return MORE_OPT_NEXT_FILE;
    }
    if (u == (uint8_t)'Q') {
        return MORE_OPT_QUIT;
    }
    if (c == (uint8_t)'=') {
        return MORE_OPT_SHOW_LINE;
    }
    if (c == (uint8_t)'?') {
        return MORE_OPT_HELP;
    }
    return MORE_OPT_NONE;
}

/*
 * Computes (current_byte * 100) / file_size as in MORE::Prompt (more.cxx)
 * without using 64-bit arithmetic.
 */
WASM_EXPORT uint32_t more_get_percent(void) {
    if (g_input_len == 0u || g_stream_pos >= g_input_len) {
        return 100u;
    }
    return (g_stream_pos * 100u) / g_input_len;
}

/* State and statistics getters */
WASM_EXPORT uint32_t more_get_flags(void) { return g_flags; }
WASM_EXPORT uint32_t more_get_status(void) { return g_status; }
WASM_EXPORT uint32_t more_get_start_line(void) { return g_start_at_line; }
WASM_EXPORT uint32_t more_get_tab_exp(void) { return g_tab_exp; }
WASM_EXPORT uint32_t more_get_file_count(void) { return g_file_count; }
WASM_EXPORT uint32_t more_get_current_line(void) { return g_current_line_number; }
WASM_EXPORT uint32_t more_get_current_byte(void) { return g_stream_pos; }
WASM_EXPORT uint32_t more_get_lines_per_page(void) { return g_rows_in_page; }
WASM_EXPORT uint32_t more_get_output_len(void) { return g_output_len; }
WASM_EXPORT uint32_t more_get_output_truncated(void) { return g_output_truncated; }
WASM_EXPORT uint32_t more_has_more(void) {
    return (there_is_more_to_page() || g_line_pos != INVALID_CHNUM) ? 1u : 0u;
}

WASM_EXPORT uint32_t more_get_stat_lines_emitted(void) { return g_stat_lines_emitted; }
WASM_EXPORT uint32_t more_get_stat_lines_skipped(void) { return g_stat_lines_skipped; }
WASM_EXPORT uint32_t more_get_stat_blanks_squeezed(void) { return g_stat_blanks_squeezed; }
WASM_EXPORT uint32_t more_get_stat_formfeeds(void) { return g_stat_formfeeds; }
WASM_EXPORT uint32_t more_get_stat_wraps(void) { return g_stat_wraps; }
WASM_EXPORT uint32_t more_get_stat_tabs_expanded(void) { return g_stat_tabs_expanded; }
WASM_EXPORT uint32_t more_get_stat_screen_clears(void) { return g_stat_screen_clears; }
WASM_EXPORT uint32_t more_get_stat_pages(void) { return g_stat_pages; }
