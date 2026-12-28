/*
 * Standalone freestanding C -> WASM port of NT 5.1 comp.exe binary file-compare
 * utility: switch parser, case-insensitive/binary byte comparator with
 * MAX_DIFF (10) limit, offset/line mismatch recording, formatter, and exit codes.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/comp/comp.hxx
 *   base/fs/utils/comp/comp.cxx
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* enum OUTPUT_TYPE from base/fs/utils/comp/comp.hxx */
#define OUTPUT_HEX              0u
#define OUTPUT_DECIMAL          1u
#define OUTPUT_ASCII            2u

/* Maximum number of comparison errors from base/fs/utils/comp/comp.hxx */
#define MAX_DIFF                10u

/* Error levels (Errlev) from base/fs/utils/comp/comp.hxx */
#define NO_ERRORS               0u
#define NO_MEM_AVAIL            1u
#define CANT_OPEN_FILE          2u
#define CANT_READ_FILE          3u
#define SYNT_ERR                4u
#define BAD_NUMERIC_ARG         5u
#define DIFFERENT_SIZES         16u
#define NEED_DELIM_CHAR         17u
#define COULD_NOT_EXP           20u
#define TEN_MISM                32u
#define INCORRECT_DOS_VER       33u
#define UNEXP_EOF               34u
#define INV_SWITCH              35u
#define FILE1_LINES             36u
#define FILE2_LINES             37u
#define FILES_SKIPPED           41u
#define INTERNAL_ERROR          99u

/* Process exit codes (CompResult) from base/fs/utils/comp/comp.hxx */
#define FILES_ARE_EQUAL         0u
#define FILES_ARE_DIFFERENT     1u
#define CANNOT_COMPARE_FILES    2u

/* Stream buffer size used by _ByteStream1/_ByteStream2 in comp.cxx */
#define BYTESTREAM_BUFFER_SIZE  1024u

/* Win32 attribute checked in COMP::IsOffline() in comp.cxx */
#define FILE_ATTRIBUTE_OFFLINE  0x00001000u

/* Internal static buffer limits (kept static for 64 KiB wasm stack). */
#define MAX_PATH_BUF            260u
#define MAX_CMD_BUF             1024u
#define MAX_DATA_BUF            65536u
#define MAX_OUT_BUF             4096u

typedef struct {
    uint32_t offset;
    uint32_t line;
    uint8_t byte1;
    uint8_t byte2;
    uint8_t pad0;
    uint8_t pad1;
} CompMismatch;

/* COMP state fields mirroring class COMP in comp.hxx */
static uint32_t g_case_insensitive;
static uint32_t g_limited;
static uint32_t g_numbered;
static uint32_t g_skip_offline;
static uint32_t g_options_found;
static uint32_t g_warn_numeric_format;
static uint32_t g_request_help;
static uint32_t g_number_of_lines;
static uint32_t g_mode;

static uint32_t g_errlev;
static uint32_t g_comp_result;
static uint32_t g_diff_count;
static uint32_t g_bytes_compared;
static uint32_t g_lines_seen;
static uint32_t g_eof_lines;

static uint8_t g_input_path1[MAX_PATH_BUF];
static uint32_t g_input_path1_len;
static uint8_t g_input_path2[MAX_PATH_BUF];
static uint32_t g_input_path2_len;
static uint8_t g_invalid_switch[MAX_PATH_BUF];
static uint32_t g_invalid_switch_len;

static CompMismatch g_mismatches[MAX_DIFF];

static uint8_t g_cmd_buf[MAX_CMD_BUF];
static uint8_t g_file1_buf[MAX_DATA_BUF];
static uint8_t g_file2_buf[MAX_DATA_BUF];
static uint8_t g_out_buf[MAX_OUT_BUF];
static uint32_t g_out_len;

/* Avoid memcpy/memset emission with explicit byte loops. */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint8_t ascii_toupper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t str_eq_ci(const uint8_t *s, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (i < len && lit[i] != '\0') {
        if (ascii_toupper(s[i]) != ascii_toupper((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static void copy_path(uint8_t *dst, uint32_t *dst_len, const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t start = 0u;
    uint32_t end = len;

    /* StripQuotesFromString() in comp.cxx */
    if (len >= 2u && src[0] == (uint8_t)'"' && src[len - 1u] == (uint8_t)'"') {
        start = 1u;
        end = len - 1u;
    }
    if (end - start >= MAX_PATH_BUF) {
        end = start + (MAX_PATH_BUF - 1u);
    }
    for (i = 0u; i < (end - start); i++) {
        dst[i] = src[start + i];
    }
    dst[i] = 0u;
    *dst_len = i;
}

static void set_invalid_switch(const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (len >= MAX_PATH_BUF) {
        len = MAX_PATH_BUF - 1u;
    }
    for (i = 0u; i < len; i++) {
        g_invalid_switch[i] = src[i];
    }
    g_invalid_switch[i] = 0u;
    g_invalid_switch_len = i;
}

static void clear_mismatches(void) {
    uint32_t i;
    for (i = 0u; i < MAX_DIFF; i++) {
        g_mismatches[i].offset = 0u;
        g_mismatches[i].line = 0u;
        g_mismatches[i].byte1 = 0u;
        g_mismatches[i].byte2 = 0u;
        g_mismatches[i].pad0 = 0u;
        g_mismatches[i].pad1 = 0u;
    }
}

WASM_EXPORT
void comp_reset(void) {
    g_case_insensitive = 0u;
    g_limited = 0u;
    g_numbered = 0u;
    g_skip_offline = 1u;
    g_options_found = 0u;
    g_warn_numeric_format = 0u;
    g_request_help = 0u;
    g_number_of_lines = 0u;
    g_mode = OUTPUT_HEX;

    g_errlev = NO_ERRORS;
    g_comp_result = FILES_ARE_EQUAL;
    g_diff_count = 0u;
    g_bytes_compared = 0u;
    g_lines_seen = 1u;
    g_eof_lines = 0u;

    zero_bytes(g_input_path1, MAX_PATH_BUF);
    g_input_path1_len = 0u;
    zero_bytes(g_input_path2, MAX_PATH_BUF);
    g_input_path2_len = 0u;
    zero_bytes(g_invalid_switch, MAX_PATH_BUF);
    g_invalid_switch_len = 0u;
    clear_mismatches();
    g_out_len = 0u;
}

/* Parse unsigned decimal integer for /N=<number>. Rejects +/- and overflow. */
static uint32_t parse_number(const uint8_t *s, uint32_t len, uint32_t *out) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    if (s[0] == (uint8_t)'+' || s[0] == (uint8_t)'-') {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        uint32_t d;
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0u;
        }
        d = (uint32_t)(c - (uint8_t)'0');
        /* Keep within signed 31-bit LONG matching QueryLong() in comp.cxx. */
        if (val > 214748364u || (val == 214748364u && d > 7u)) {
            return 0u;
        }
        val = val * 10u + d;
    }
    *out = val;
    return 1u;
}

/*
 * Parse command line following COMP::Initialize() in base/fs/utils/comp/comp.cxx.
 * Does not expect argv[0]; pass only arguments (paths and /switches).
 * Returns 1 on success, 0 on error or /?.
 */
WASM_EXPORT
uint32_t comp_parse_cmdline(uint32_t cmd_len) {
    uint32_t pos = 0u;
    uint32_t flag_d = 0u;
    uint32_t flag_a = 0u;
    uint32_t flag_l = 0u;
    uint32_t flag_c = 0u;
    uint32_t flag_off = 0u;
    uint32_t flag_n_eq = 0u;
    uint32_t path_count = 0u;

    comp_reset();

    if (cmd_len > MAX_CMD_BUF) {
        g_errlev = SYNT_ERR;
        return 0u;
    }

    while (pos < cmd_len) {
        uint32_t start;
        uint32_t tok_len;
        uint8_t in_quote = 0u;

        while (pos < cmd_len && is_space(g_cmd_buf[pos])) {
            pos++;
        }
        if (pos >= cmd_len) {
            break;
        }

        start = pos;
        if (g_cmd_buf[pos] == (uint8_t)'/') {
            /* Switch token ends at whitespace or next '/'. */
            pos++;
            while (pos < cmd_len && !is_space(g_cmd_buf[pos]) && g_cmd_buf[pos] != (uint8_t)'/') {
                pos++;
            }
            tok_len = pos - start;

            if (tok_len == 2u && g_cmd_buf[start + 1u] == (uint8_t)'?') {
                g_request_help = 1u;
                return 0u;
            } else if (str_eq_ci(&g_cmd_buf[start], tok_len, "/OFFLINE") ||
                       str_eq_ci(&g_cmd_buf[start], tok_len, "/OFF")) {
                flag_off = 1u;
            } else if (tok_len == 2u && ascii_toupper(g_cmd_buf[start + 1u]) == (uint8_t)'N') {
                /* FlagWrongNumber ("/N") in comp.cxx emits MSG_COMP_NUMERIC_FORMAT. */
                g_warn_numeric_format = 1u;
            } else if (tok_len >= 3u &&
                       ascii_toupper(g_cmd_buf[start + 1u]) == (uint8_t)'N' &&
                       g_cmd_buf[start + 2u] == (uint8_t)'=') {
                uint32_t num = 0u;
                if (!parse_number(&g_cmd_buf[start + 3u], tok_len - 3u, &num)) {
                    set_invalid_switch(&g_cmd_buf[start], tok_len);
                    g_errlev = INV_SWITCH;
                    return 0u;
                }
                flag_n_eq = 1u;
                g_number_of_lines = num;
            } else if (tok_len >= 2u) {
                /* ArgLex.PutMultipleSwitch("acdl") in comp.cxx */
                uint32_t j;
                for (j = 1u; j < tok_len; j++) {
                    uint8_t ch = ascii_toupper(g_cmd_buf[start + j]);
                    if (ch == (uint8_t)'A') {
                        flag_a = 1u;
                    } else if (ch == (uint8_t)'C') {
                        flag_c = 1u;
                    } else if (ch == (uint8_t)'D') {
                        flag_d = 1u;
                    } else if (ch == (uint8_t)'L') {
                        flag_l = 1u;
                    } else {
                        set_invalid_switch(&g_cmd_buf[start], tok_len);
                        g_errlev = INV_SWITCH;
                        return 0u;
                    }
                }
            } else {
                set_invalid_switch(&g_cmd_buf[start], tok_len);
                g_errlev = INV_SWITCH;
                return 0u;
            }
        } else {
            /* Path token (supports surrounding quotes and stops before unquoted '/'). */
            while (pos < cmd_len) {
                uint8_t ch = g_cmd_buf[pos];
                if (ch == (uint8_t)'"') {
                    in_quote = (in_quote == 0u) ? 1u : 0u;
                    pos++;
                } else if (!in_quote && (is_space(ch) || ch == (uint8_t)'/')) {
                    break;
                } else {
                    pos++;
                }
            }
            tok_len = pos - start;
            if (path_count == 0u) {
                copy_path(g_input_path1, &g_input_path1_len, &g_cmd_buf[start], tok_len);
                path_count = 1u;
            } else if (path_count == 1u) {
                copy_path(g_input_path2, &g_input_path2_len, &g_cmd_buf[start], tok_len);
                path_count = 2u;
            } else {
                g_errlev = SYNT_ERR;
                return 0u;
            }
        }
    }

    /* Output mode precedence from comp.cxx lines 318-324 */
    if (flag_a) {
        g_mode = OUTPUT_ASCII;
    } else if (flag_d) {
        g_mode = OUTPUT_DECIMAL;
    } else {
        g_mode = OUTPUT_HEX;
    }

    if (flag_n_eq) {
        if (g_number_of_lines != 0u) {
            g_numbered = 1u;
            g_limited = 1u;
        }
    } else {
        g_numbered = flag_l;
        g_limited = 0u;
    }

    g_case_insensitive = flag_c;
    g_skip_offline = flag_off ? 0u : 1u;

    if (flag_d || flag_a || flag_l || flag_c || flag_off || flag_n_eq || path_count == 2u) {
        g_options_found = 1u;
    } else {
        g_options_found = 0u;
    }

    return 1u;
}

/* Direct configuration for programmatic calls without command-line parsing. */
WASM_EXPORT
void comp_set_options(uint32_t mode, uint32_t numbered, uint32_t case_insensitive,
                      uint32_t limited, uint32_t number_of_lines, uint32_t skip_offline) {
    g_mode = (mode <= OUTPUT_ASCII) ? mode : OUTPUT_HEX;
    g_numbered = numbered ? 1u : 0u;
    g_case_insensitive = case_insensitive ? 1u : 0u;
    g_limited = (limited && number_of_lines != 0u) ? 1u : 0u;
    g_number_of_lines = number_of_lines;
    if (g_limited) {
        g_numbered = 1u;
    }
    g_skip_offline = skip_offline ? 1u : 0u;
}

/* Mirrors COMP::IsOffline() in base/fs/utils/comp/comp.cxx. */
WASM_EXPORT
uint32_t comp_is_offline(uint32_t file_attributes) {
    if (file_attributes != 0xFFFFFFFFu && (file_attributes & FILE_ATTRIBUTE_OFFLINE) != 0u) {
        return 1u;
    }
    return 0u;
}

/*
 * Mirrors COMP::BinaryCompare() in base/fs/utils/comp/comp.cxx.
 * Compares g_file1_buf[0..len1) against g_file2_buf[0..len2).
 * Returns process exit code: FILES_ARE_EQUAL (0), FILES_ARE_DIFFERENT (1),
 * or CANNOT_COMPARE_FILES (2).
 */
WASM_EXPORT
uint32_t comp_compare(uint32_t len1, uint32_t len2) {
    uint32_t offset = 0u;
    uint32_t line_count = 1u;
    uint32_t diffs = 0u;

    g_errlev = NO_ERRORS;
    g_comp_result = FILES_ARE_EQUAL;
    g_diff_count = 0u;
    g_bytes_compared = 0u;
    g_lines_seen = 1u;
    g_eof_lines = 0u;
    clear_mismatches();

    if (len1 > MAX_DATA_BUF || len2 > MAX_DATA_BUF) {
        g_errlev = CANT_READ_FILE;
        return CANNOT_COMPARE_FILES;
    }

    if (!g_limited) {
        if (len1 != len2) {
            g_errlev = DIFFERENT_SIZES;
            g_comp_result = FILES_ARE_DIFFERENT;
            return FILES_ARE_DIFFERENT;
        }
    }

    for (offset = 0u; ; offset++) {
        uint8_t b1;
        uint8_t b2;
        uint8_t c1;
        uint8_t c2;

        if (offset >= len1) {
            if (offset >= len2) {
                break;
            }
            g_errlev = FILE1_LINES;
            g_eof_lines = (line_count > 0u) ? (line_count - 1u) : 0u;
            g_bytes_compared = offset;
            g_lines_seen = line_count;
            return CANNOT_COMPARE_FILES;
        }
        if (offset >= len2) {
            g_errlev = FILE2_LINES;
            g_eof_lines = (line_count > 0u) ? (line_count - 1u) : 0u;
            g_bytes_compared = offset;
            g_lines_seen = line_count;
            return CANNOT_COMPARE_FILES;
        }

        b1 = g_file1_buf[offset];
        b2 = g_file2_buf[offset];
        c1 = g_case_insensitive ? ascii_toupper(b1) : b1;
        c2 = g_case_insensitive ? ascii_toupper(b2) : b2;

        if (c1 != c2) {
            g_mismatches[diffs].offset = offset;
            g_mismatches[diffs].line = line_count;
            g_mismatches[diffs].byte1 = b1;
            g_mismatches[diffs].byte2 = b2;
            diffs++;
            g_diff_count = diffs;
            if (diffs == MAX_DIFF) {
                g_errlev = TEN_MISM;
                g_comp_result = FILES_ARE_DIFFERENT;
                g_bytes_compared = offset + 1u;
                g_lines_seen = line_count;
                return FILES_ARE_DIFFERENT;
            }
        }

        /* comp.cxx line 1277: <CR> in File1 increments LineCount. */
        if (b1 == (uint8_t)'\r') {
            line_count++;
        }
        if (g_limited && line_count > g_number_of_lines) {
            offset++;
            break;
        }
    }

    g_bytes_compared = offset;
    g_lines_seen = line_count;

    if (diffs == 0u) {
        g_comp_result = FILES_ARE_EQUAL;
    } else {
        g_comp_result = FILES_ARE_DIFFERENT;
    }
    return g_comp_result;
}

/* Formatting helpers writing into g_out_buf. */
static void out_reset(void) {
    g_out_len = 0u;
}

static void out_char(uint8_t c) {
    if (g_out_len + 1u < MAX_OUT_BUF) {
        g_out_buf[g_out_len++] = c;
        g_out_buf[g_out_len] = 0u;
    }
}

static void out_str(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        out_char((uint8_t)s[i]);
        i++;
    }
}

static void out_bytes(const uint8_t *s, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        out_char(s[i]);
    }
}

static void out_u32_dec(uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        out_char((uint8_t)'0');
        return;
    }
    while (val > 0u) {
        tmp[n++] = (uint8_t)((uint8_t)'0' + (uint8_t)(val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        out_char(tmp[--n]);
    }
}

static void out_u32_hex(uint32_t val) {
    static const char hex[] = "0123456789ABCDEF";
    uint8_t tmp[8];
    uint32_t n = 0u;
    if (val == 0u) {
        out_char((uint8_t)'0');
        return;
    }
    while (val > 0u) {
        tmp[n++] = (uint8_t)hex[val & 0xFu];
        val >>= 4u;
    }
    while (n > 0u) {
        out_char(tmp[--n]);
    }
}

static void out_val(uint8_t b) {
    if (g_mode == OUTPUT_HEX) {
        out_u32_hex((uint32_t)b);
    } else if (g_mode == OUTPUT_DECIMAL) {
        out_u32_dec((uint32_t)b);
    } else {
        out_char(b);
    }
}

static void format_one_mismatch(const CompMismatch *m) {
    out_str("Compare error at ");
    if (g_numbered) {
        out_str("LINE ");
        out_u32_dec(m->line);
    } else {
        out_str("OFFSET ");
        out_u32_hex(m->offset);
    }
    out_str("\nfile1 = ");
    out_val(m->byte1);
    out_str("\nfile2 = ");
    out_val(m->byte2);
    out_char((uint8_t)'\n');
}

WASM_EXPORT
uint32_t comp_format_mismatch(uint32_t index) {
    out_reset();
    if (index >= g_diff_count) {
        return 0u;
    }
    format_one_mismatch(&g_mismatches[index]);
    return g_out_len;
}

WASM_EXPORT
uint32_t comp_format_report(void) {
    uint32_t i;
    out_reset();

    if (g_errlev == INV_SWITCH) {
        out_str("Invalid switch - ");
        out_bytes(g_invalid_switch, g_invalid_switch_len);
        out_char((uint8_t)'\n');
        return g_out_len;
    }
    if (g_errlev == SYNT_ERR) {
        out_str("Bad command line.\n");
        return g_out_len;
    }
    if (g_errlev == DIFFERENT_SIZES) {
        out_str("Files are different sizes.\n");
        return g_out_len;
    }
    if (g_errlev == FILE1_LINES) {
        out_str("File1 has only ");
        out_u32_dec(g_eof_lines);
        out_str(" lines.\n");
        return g_out_len;
    }
    if (g_errlev == FILE2_LINES) {
        out_str("File2 has only ");
        out_u32_dec(g_eof_lines);
        out_str(" lines.\n");
        return g_out_len;
    }

    for (i = 0u; i < g_diff_count; i++) {
        format_one_mismatch(&g_mismatches[i]);
    }

    if (g_errlev == TEN_MISM) {
        out_str("10 Mismatches - ending compare\n");
    } else if (g_diff_count == 0u && g_errlev == NO_ERRORS) {
        out_str("Files compare OK\n");
    }
    return g_out_len;
}

/* Exit code logic from main() in base/fs/utils/comp/comp.cxx lines 1396-1400. */
WASM_EXPORT
uint32_t comp_exit_code(void) {
    if (g_errlev == NO_ERRORS || g_errlev == TEN_MISM || g_errlev == DIFFERENT_SIZES) {
        return g_comp_result;
    }
    return CANNOT_COMPARE_FILES;
}

/* Buffer pointer exports for host JS/WASM callers. */
WASM_EXPORT uint32_t comp_cmd_buf_ptr(void)   { return (uint32_t)(unsigned long)g_cmd_buf; }
WASM_EXPORT uint32_t comp_cmd_buf_cap(void)   { return MAX_CMD_BUF; }
WASM_EXPORT uint32_t comp_file1_buf_ptr(void) { return (uint32_t)(unsigned long)g_file1_buf; }
WASM_EXPORT uint32_t comp_file2_buf_ptr(void) { return (uint32_t)(unsigned long)g_file2_buf; }
WASM_EXPORT uint32_t comp_file_buf_cap(void)  { return MAX_DATA_BUF; }
WASM_EXPORT uint32_t comp_out_buf_ptr(void)   { return (uint32_t)(unsigned long)g_out_buf; }
WASM_EXPORT uint32_t comp_out_buf_len(void)   { return g_out_len; }
WASM_EXPORT uint32_t comp_path1_ptr(void)     { return (uint32_t)(unsigned long)g_input_path1; }
WASM_EXPORT uint32_t comp_path1_len(void)     { return g_input_path1_len; }
WASM_EXPORT uint32_t comp_path2_ptr(void)     { return (uint32_t)(unsigned long)g_input_path2; }
WASM_EXPORT uint32_t comp_path2_len(void)     { return g_input_path2_len; }

/* State/stats getter exports. */
WASM_EXPORT uint32_t comp_get_mode(void)             { return g_mode; }
WASM_EXPORT uint32_t comp_get_numbered(void)         { return g_numbered; }
WASM_EXPORT uint32_t comp_get_case_insensitive(void) { return g_case_insensitive; }
WASM_EXPORT uint32_t comp_get_limited(void)          { return g_limited; }
WASM_EXPORT uint32_t comp_get_num_lines(void)        { return g_number_of_lines; }
WASM_EXPORT uint32_t comp_get_skip_offline(void)     { return g_skip_offline; }
WASM_EXPORT uint32_t comp_get_options_found(void)    { return g_options_found; }
WASM_EXPORT uint32_t comp_get_warn_n_format(void)    { return g_warn_numeric_format; }
WASM_EXPORT uint32_t comp_get_request_help(void)     { return g_request_help; }
WASM_EXPORT uint32_t comp_get_errlev(void)           { return g_errlev; }
WASM_EXPORT uint32_t comp_get_result(void)           { return g_comp_result; }
WASM_EXPORT uint32_t comp_get_diff_count(void)       { return g_diff_count; }
WASM_EXPORT uint32_t comp_get_bytes_compared(void)   { return g_bytes_compared; }
WASM_EXPORT uint32_t comp_get_lines_seen(void)       { return g_lines_seen; }
WASM_EXPORT uint32_t comp_get_eof_lines(void)        { return g_eof_lines; }

WASM_EXPORT
uint32_t comp_get_mismatch_offset(uint32_t index) {
    return (index < g_diff_count) ? g_mismatches[index].offset : 0u;
}

WASM_EXPORT
uint32_t comp_get_mismatch_line(uint32_t index) {
    return (index < g_diff_count) ? g_mismatches[index].line : 0u;
}

WASM_EXPORT
uint32_t comp_get_mismatch_byte1(uint32_t index) {
    return (index < g_diff_count) ? (uint32_t)g_mismatches[index].byte1 : 0u;
}

WASM_EXPORT
uint32_t comp_get_mismatch_byte2(uint32_t index) {
    return (index < g_diff_count) ? (uint32_t)g_mismatches[index].byte2 : 0u;
}

WASM_EXPORT
uint32_t comp_get_constant(uint32_t which) {
    if (which == 0u) return MAX_DIFF;
    if (which == 1u) return BYTESTREAM_BUFFER_SIZE;
    if (which == 2u) return FILE_ATTRIBUTE_OFFLINE;
    return 0u;
}
