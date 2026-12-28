/*
 * Standalone freestanding C -> WASM port of NT 5.1 doskey.exe command-line
 * switch parser, macro definition/table engine, macrofile parser, and
 * command history state/bounds tracker.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/doskey/doskey.cxx
 *   base/fs/utils/doskey/sources.inc
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Console history mode values used in doskey.cxx main() */
#define CONSOLE_INSERT              0u
#define CONSOLE_OVERSTRIKE          1u

/* Switch bitmask matching argument objects in doskey.cxx main() */
#define DOSKEY_FLAG_HELP            0x00000001u /* /? */
#define DOSKEY_FLAG_REINSTALL       0x00000002u /* /reinstall */
#define DOSKEY_FLAG_BUFSIZE         0x00000004u /* /bufsize=* */
#define DOSKEY_FLAG_LISTSIZE        0x00000008u /* /listsize=* */
#define DOSKEY_FLAG_MACROS_PLUS     0x00000010u /* /macros:* */
#define DOSKEY_FLAG_M_PLUS          0x00000020u /* /m:* */
#define DOSKEY_FLAG_MACROS          0x00000040u /* /macros */
#define DOSKEY_FLAG_M               0x00000080u /* /m */
#define DOSKEY_FLAG_HISTORY         0x00000100u /* /history */
#define DOSKEY_FLAG_H               0x00000200u /* /h */
#define DOSKEY_FLAG_INSERT          0x00000400u /* /insert */
#define DOSKEY_FLAG_OVERSTRIKE      0x00000800u /* /overstrike */
#define DOSKEY_FLAG_EXENAME         0x00001000u /* /exename=* */
#define DOSKEY_FLAG_MACROFILE       0x00002000u /* /macrofile=* */
#define DOSKEY_FLAG_MACRO           0x00004000u /* rest-of-line macro */
#define DOSKEY_FLAG_MACROS_ALL      0x00008000u /* /macros:all or /m:all */

/* Status / message IDs matching MSG_* in doskey.cxx */
#define DOSKEY_OK                               0u
#define DOSKEY_MSG_INVALID_PARAMETER            1u
#define DOSKEY_MSG_DOSKEY_CANT_DO_BUFSIZE       2u
#define DOSKEY_MSG_DOSKEY_HELP                  3u
#define DOSKEY_MSG_INCOMPATIBLE_PARAMETERS      4u
#define DOSKEY_MSG_DOSKEY_CANT_SIZE_LIST        5u
#define DOSKEY_MSG_DOSKEY_INVALID_MACRO_DEF     6u
#define DOSKEY_MSG_ATTRIB_FILE_NOT_FOUND        7u
#define DOSKEY_MSG_CHK_NO_MEMORY                8u
#define DOSKEY_MSG_TABLE_FULL                   9u

/* Static buffer and table capacities */
#define DOSKEY_INPUT_CAP            1024u
#define DOSKEY_OUTPUT_CAP           2048u
#define DOSKEY_EXE_CAP              64u
#define DOSKEY_NAME_CAP             64u
#define DOSKEY_VAL_CAP              256u
#define DOSKEY_PATH_CAP             256u
#define DOSKEY_MACRO_MAX            64u
#define DOSKEY_HISTORY_MAX          64u
#define DOSKEY_HISTORY_LINE_CAP     128u
#define DOSKEY_DEFAULT_LISTSIZE     50u
#define DOSKEY_MAX_LISTSIZE_ARG     4096u

typedef struct {
    uint8_t used;
    uint8_t exe_len;
    uint8_t name_len;
    uint8_t pad;
    uint32_t val_len;
    uint8_t exe[DOSKEY_EXE_CAP];
    uint8_t name[DOSKEY_NAME_CAP];
    uint8_t val[DOSKEY_VAL_CAP];
} DoskeyMacroEntry;

typedef struct {
    uint32_t len;
    uint8_t text[DOSKEY_HISTORY_LINE_CAP];
} DoskeyHistoryEntry;

/* Static I/O buffers (keep off 64 KiB wasm stack) */
static uint8_t g_in_buf[DOSKEY_INPUT_CAP];
static uint8_t g_out_buf[DOSKEY_OUTPUT_CAP];
static uint32_t g_out_len;

/* Parsed command-line state */
static uint32_t g_flags;
static uint32_t g_status;
static uint32_t g_warn_bufsize;
static uint32_t g_bufsize;
static uint32_t g_listsize_arg;
static uint8_t g_target_exe[DOSKEY_EXE_CAP];
static uint32_t g_target_exe_len;
static uint8_t g_macros_exe[DOSKEY_EXE_CAP];
static uint32_t g_macros_exe_len;
static uint8_t g_macrofile[DOSKEY_PATH_CAP];
static uint32_t g_macrofile_len;
static uint8_t g_macro_src[DOSKEY_NAME_CAP];
static uint32_t g_macro_src_len;
static uint8_t g_macro_dst[DOSKEY_VAL_CAP];
static uint32_t g_macro_dst_len;
static uint8_t g_invalid_arg[DOSKEY_NAME_CAP];
static uint32_t g_invalid_arg_len;

/* Macro table (models Win32 console alias table per target exe) */
static DoskeyMacroEntry g_macros[DOSKEY_MACRO_MAX];
static uint32_t g_macro_count;

/* Command history state (models console command history buffer) */
static DoskeyHistoryEntry g_history[DOSKEY_HISTORY_MAX];
static uint32_t g_history_mode;
static uint32_t g_history_limit;
static uint32_t g_history_count;
static uint32_t g_history_head;

/* Scratch buffers to avoid stack arrays */
static uint8_t g_line_buf[DOSKEY_VAL_CAP + DOSKEY_NAME_CAP];
static uint8_t g_cur_exe[DOSKEY_EXE_CAP];
static uint8_t g_tmp_src[DOSKEY_NAME_CAP];
static uint8_t g_tmp_dst[DOSKEY_VAL_CAP];
static uint8_t g_seen_exes[DOSKEY_MACRO_MAX][DOSKEY_EXE_CAP];
static uint32_t g_seen_exe_lens[DOSKEY_MACRO_MAX];

/* Freestanding byte helpers (no libc memcpy/memset emitted) */
static void bytes_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t bytes_copy_capped(uint8_t *dst, uint32_t cap,
                                  const uint8_t *src, uint32_t len) {
    uint32_t i;
    uint32_t n = len < cap ? len : cap;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
    return n;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t is_space_char(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t') ? 1u : 0u;
}

static uint32_t str_eq_ci(const uint8_t *a, uint32_t alen,
                          const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t str_eq_lit_ci(const uint8_t *a, uint32_t alen,
                              const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= alen) {
            return 0u;
        }
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == alen) ? 1u : 0u;
}

static uint32_t str_starts_lit_ci(const uint8_t *a, uint32_t alen,
                                  const char *prefix) {
    uint32_t i = 0u;
    while (prefix[i] != '\0') {
        if (i >= alen) {
            return 0u;
        }
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)prefix[i])) {
            return 0u;
        }
        i++;
    }
    return i;
}

/* StripQuotesFromString (doskey.cxx): removes matching outer double quotes */
static uint32_t strip_quotes_slice(const uint8_t *src, uint32_t len,
                                   uint32_t *out_off, uint32_t *out_len) {
    if (len >= 2u && src[0] == (uint8_t)'"' && src[len - 1u] == (uint8_t)'"') {
        *out_off = 1u;
        *out_len = len - 2u;
        return 1u;
    }
    *out_off = 0u;
    *out_len = len;
    return 0u;
}

static uint32_t parse_uint32_decimal(const uint8_t *s, uint32_t len,
                                     uint32_t *out_val) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0u;
        }
        if (val > 429496729u) {
            return 0u;
        }
        val = val * 10u + (uint32_t)(c - (uint8_t)'0');
    }
    *out_val = val;
    return 1u;
}

static uint32_t out_append_byte(uint8_t b) {
    if (g_out_len >= DOSKEY_OUTPUT_CAP) {
        return 0u;
    }
    g_out_buf[g_out_len++] = b;
    return 1u;
}

static uint32_t out_append_bytes(const uint8_t *s, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (!out_append_byte(s[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void set_default_target_exe(void) {
    static const char def_exe[] = "cmd.exe";
    uint32_t i;
    for (i = 0u; i < 7u; i++) {
        g_target_exe[i] = (uint8_t)def_exe[i];
    }
    g_target_exe_len = 7u;
}

/*
 * QuerySourceAndTarget (doskey.cxx):
 * Isolates a single non-space token before '=', skips whitespace around '=',
 * and returns source and target substrings. Empty target is valid (deletes
 * an existing macro when passed to AddConsoleAlias).
 */
static uint32_t query_source_and_target(const uint8_t *line, uint32_t n,
                                        uint32_t *src_off, uint32_t *src_len,
                                        uint32_t *dst_off, uint32_t *dst_len) {
    uint32_t i = 0u;
    uint32_t s_start;
    uint32_t s_end;
    uint8_t w = 0u;

    while (i < n && is_space_char(line[i])) {
        i++;
    }
    s_start = i;

    while (i < n) {
        w = line[i];
        if (is_space_char(w) || w == (uint8_t)'=') {
            break;
        }
        i++;
    }
    s_end = i;

    if (s_start == s_end) {
        return 0u;
    }

    w = 0u;
    while (i < n) {
        w = line[i];
        if (!is_space_char(w)) {
            break;
        }
        i++;
    }

    if (i >= n || w != (uint8_t)'=') {
        return 0u;
    }
    i++;

    while (i < n && is_space_char(line[i])) {
        i++;
    }

    *src_off = s_start;
    *src_len = s_end - s_start;
    *dst_off = i;
    *dst_len = n - i;
    return 1u;
}

static uint32_t macro_add_internal(const uint8_t *exe, uint32_t exe_len,
                                   const uint8_t *name, uint32_t name_len,
                                   const uint8_t *val, uint32_t val_len) {
    uint32_t i;
    uint32_t free_idx = DOSKEY_MACRO_MAX;

    if (exe_len == 0u || name_len == 0u) {
        return DOSKEY_MSG_DOSKEY_INVALID_MACRO_DEF;
    }

    for (i = 0u; i < DOSKEY_MACRO_MAX; i++) {
        if (g_macros[i].used) {
            if (str_eq_ci(g_macros[i].exe, g_macros[i].exe_len, exe, exe_len) &&
                str_eq_ci(g_macros[i].name, g_macros[i].name_len, name, name_len)) {
                if (val_len == 0u) {
                    /* AddConsoleAlias(source, NULL, target_exe) deletes macro */
                    g_macros[i].used = 0u;
                    g_macros[i].exe_len = 0u;
                    g_macros[i].name_len = 0u;
                    g_macros[i].val_len = 0u;
                    if (g_macro_count > 0u) {
                        g_macro_count--;
                    }
                    return DOSKEY_OK;
                }
                g_macros[i].val_len = bytes_copy_capped(g_macros[i].val,
                                                        DOSKEY_VAL_CAP,
                                                        val, val_len);
                return DOSKEY_OK;
            }
        } else if (free_idx == DOSKEY_MACRO_MAX) {
            free_idx = i;
        }
    }

    if (val_len == 0u) {
        /* Deleting a non-existent macro is a no-op */
        return DOSKEY_OK;
    }

    if (free_idx == DOSKEY_MACRO_MAX) {
        return DOSKEY_MSG_TABLE_FULL;
    }

    g_macros[free_idx].used = 1u;
    g_macros[free_idx].exe_len = (uint8_t)bytes_copy_capped(g_macros[free_idx].exe,
                                                            DOSKEY_EXE_CAP,
                                                            exe, exe_len);
    g_macros[free_idx].name_len = (uint8_t)bytes_copy_capped(g_macros[free_idx].name,
                                                             DOSKEY_NAME_CAP,
                                                             name, name_len);
    g_macros[free_idx].val_len = bytes_copy_capped(g_macros[free_idx].val,
                                                   DOSKEY_VAL_CAP,
                                                   val, val_len);
    g_macro_count++;
    return DOSKEY_OK;
}

static uint32_t history_set_limit_internal(uint32_t limit) {
    if (limit == 0u || limit > DOSKEY_MAX_LISTSIZE_ARG) {
        return DOSKEY_MSG_DOSKEY_CANT_SIZE_LIST;
    }
    if (limit > DOSKEY_HISTORY_MAX) {
        limit = DOSKEY_HISTORY_MAX;
    }
    g_history_limit = limit;
    if (g_history_count > g_history_limit) {
        g_history_count = g_history_limit;
    }
    return DOSKEY_OK;
}

static void history_reinstall_internal(void) {
    uint32_t i;
    for (i = 0u; i < DOSKEY_HISTORY_MAX; i++) {
        g_history[i].len = 0u;
    }
    g_history_count = 0u;
    g_history_head = 0u;
}

static void parse_state_reset(void) {
    g_flags = 0u;
    g_status = DOSKEY_OK;
    g_warn_bufsize = 0u;
    g_bufsize = 0u;
    g_listsize_arg = 0u;
    set_default_target_exe();
    g_macros_exe_len = 0u;
    g_macrofile_len = 0u;
    g_macro_src_len = 0u;
    g_macro_dst_len = 0u;
    g_invalid_arg_len = 0u;
}

/* Read next whitespace-separated token, respecting double quotes (arglex) */
static uint32_t next_token(const uint8_t *buf, uint32_t len, uint32_t *pos,
                           uint32_t *tok_off, uint32_t *tok_len) {
    uint32_t i = *pos;
    uint32_t in_quote = 0u;

    while (i < len && is_space_char(buf[i])) {
        i++;
    }
    if (i >= len) {
        *pos = i;
        return 0u;
    }
    *tok_off = i;
    while (i < len) {
        uint8_t c = buf[i];
        if (c == (uint8_t)'"') {
            in_quote = in_quote ? 0u : 1u;
        } else if (!in_quote && is_space_char(c)) {
            break;
        }
        i++;
    }
    *tok_len = i - *tok_off;
    *pos = i;
    return 1u;
}

/* Exported buffer accessors */
WASM_EXPORT uint32_t doskey_in_ptr(void) {
    return (uint32_t)g_in_buf;
}

WASM_EXPORT uint32_t doskey_in_cap(void) {
    return DOSKEY_INPUT_CAP;
}

WASM_EXPORT uint32_t doskey_out_ptr(void) {
    return (uint32_t)g_out_buf;
}

WASM_EXPORT uint32_t doskey_out_len(void) {
    return g_out_len;
}

WASM_EXPORT void doskey_reset(void) {
    uint32_t i;
    parse_state_reset();
    for (i = 0u; i < DOSKEY_MACRO_MAX; i++) {
        g_macros[i].used = 0u;
        g_macros[i].exe_len = 0u;
        g_macros[i].name_len = 0u;
        g_macros[i].val_len = 0u;
    }
    g_macro_count = 0u;
    g_history_mode = CONSOLE_INSERT;
    g_history_limit = DOSKEY_DEFAULT_LISTSIZE;
    history_reinstall_internal();
    g_out_len = 0u;
}

/*
 * Parse command line stored in g_in_buf[0..in_len).
 * Matches switch table and validation order in doskey.cxx main().
 * Returns DOSKEY_OK or DOSKEY_MSG_*.
 */
WASM_EXPORT uint32_t doskey_parse_cmdline(uint32_t in_len) {
    uint32_t pos = 0u;
    uint32_t tok_off = 0u;
    uint32_t tok_len = 0u;
    uint32_t pfx;
    uint32_t val;
    uint32_t q_off;
    uint32_t q_len;
    uint32_t saw_macro = 0u;

    if (in_len > DOSKEY_INPUT_CAP) {
        in_len = DOSKEY_INPUT_CAP;
    }
    parse_state_reset();

    while (next_token(g_in_buf, in_len, &pos, &tok_off, &tok_len)) {
        const uint8_t *tok = g_in_buf + tok_off;

        if (tok_len > 0u && tok[0] == (uint8_t)'/') {
            if (str_eq_lit_ci(tok, tok_len, "/?")) {
                g_flags |= DOSKEY_FLAG_HELP;
            } else if (str_eq_lit_ci(tok, tok_len, "/reinstall")) {
                g_flags |= DOSKEY_FLAG_REINSTALL;
            } else if (str_eq_lit_ci(tok, tok_len, "/macros")) {
                g_flags |= DOSKEY_FLAG_MACROS;
            } else if (str_eq_lit_ci(tok, tok_len, "/m")) {
                g_flags |= DOSKEY_FLAG_M;
            } else if (str_eq_lit_ci(tok, tok_len, "/history")) {
                g_flags |= DOSKEY_FLAG_HISTORY;
            } else if (str_eq_lit_ci(tok, tok_len, "/h")) {
                g_flags |= DOSKEY_FLAG_H;
            } else if (str_eq_lit_ci(tok, tok_len, "/insert")) {
                g_flags |= DOSKEY_FLAG_INSERT;
            } else if (str_eq_lit_ci(tok, tok_len, "/overstrike")) {
                g_flags |= DOSKEY_FLAG_OVERSTRIKE;
            } else if ((pfx = str_starts_lit_ci(tok, tok_len, "/bufsize=")) > 0u) {
                if (!parse_uint32_decimal(tok + pfx, tok_len - pfx, &val)) {
                    g_invalid_arg_len = bytes_copy_capped(g_invalid_arg,
                                                          DOSKEY_NAME_CAP,
                                                          tok, tok_len);
                    g_status = DOSKEY_MSG_INVALID_PARAMETER;
                    return g_status;
                }
                g_flags |= DOSKEY_FLAG_BUFSIZE;
                g_bufsize = val;
                g_warn_bufsize = 1u;
            } else if ((pfx = str_starts_lit_ci(tok, tok_len, "/listsize=")) > 0u) {
                if (!parse_uint32_decimal(tok + pfx, tok_len - pfx, &val)) {
                    g_invalid_arg_len = bytes_copy_capped(g_invalid_arg,
                                                          DOSKEY_NAME_CAP,
                                                          tok, tok_len);
                    g_status = DOSKEY_MSG_INVALID_PARAMETER;
                    return g_status;
                }
                g_flags |= DOSKEY_FLAG_LISTSIZE;
                g_listsize_arg = val;
            } else if ((pfx = str_starts_lit_ci(tok, tok_len, "/macros:")) > 0u) {
                strip_quotes_slice(tok + pfx, tok_len - pfx, &q_off, &q_len);
                if (q_len == 0u) {
                    g_invalid_arg_len = bytes_copy_capped(g_invalid_arg,
                                                          DOSKEY_NAME_CAP,
                                                          tok, tok_len);
                    g_status = DOSKEY_MSG_INVALID_PARAMETER;
                    return g_status;
                }
                g_flags |= DOSKEY_FLAG_MACROS_PLUS;
                g_macros_exe_len = bytes_copy_capped(g_macros_exe,
                                                     DOSKEY_EXE_CAP,
                                                     tok + pfx + q_off, q_len);
                if (str_eq_lit_ci(g_macros_exe, g_macros_exe_len, "all")) {
                    g_flags |= DOSKEY_FLAG_MACROS_ALL;
                }
            } else if ((pfx = str_starts_lit_ci(tok, tok_len, "/m:")) > 0u) {
                strip_quotes_slice(tok + pfx, tok_len - pfx, &q_off, &q_len);
                if (q_len == 0u) {
                    g_invalid_arg_len = bytes_copy_capped(g_invalid_arg,
                                                          DOSKEY_NAME_CAP,
                                                          tok, tok_len);
                    g_status = DOSKEY_MSG_INVALID_PARAMETER;
                    return g_status;
                }
                g_flags |= DOSKEY_FLAG_M_PLUS;
                g_macros_exe_len = bytes_copy_capped(g_macros_exe,
                                                     DOSKEY_EXE_CAP,
                                                     tok + pfx + q_off, q_len);
                if (str_eq_lit_ci(g_macros_exe, g_macros_exe_len, "all")) {
                    g_flags |= DOSKEY_FLAG_MACROS_ALL;
                }
            } else if ((pfx = str_starts_lit_ci(tok, tok_len, "/exename=")) > 0u) {
                strip_quotes_slice(tok + pfx, tok_len - pfx, &q_off, &q_len);
                if (q_len == 0u) {
                    g_invalid_arg_len = bytes_copy_capped(g_invalid_arg,
                                                          DOSKEY_NAME_CAP,
                                                          tok, tok_len);
                    g_status = DOSKEY_MSG_INVALID_PARAMETER;
                    return g_status;
                }
                g_flags |= DOSKEY_FLAG_EXENAME;
                g_target_exe_len = bytes_copy_capped(g_target_exe,
                                                     DOSKEY_EXE_CAP,
                                                     tok + pfx + q_off, q_len);
            } else if ((pfx = str_starts_lit_ci(tok, tok_len, "/macrofile=")) > 0u) {
                strip_quotes_slice(tok + pfx, tok_len - pfx, &q_off, &q_len);
                if (q_len == 0u) {
                    g_invalid_arg_len = bytes_copy_capped(g_invalid_arg,
                                                          DOSKEY_NAME_CAP,
                                                          tok, tok_len);
                    g_status = DOSKEY_MSG_INVALID_PARAMETER;
                    return g_status;
                }
                g_flags |= DOSKEY_FLAG_MACROFILE;
                g_macrofile_len = bytes_copy_capped(g_macrofile,
                                                    DOSKEY_PATH_CAP,
                                                    tok + pfx + q_off, q_len);
            } else {
                g_invalid_arg_len = bytes_copy_capped(g_invalid_arg,
                                                      DOSKEY_NAME_CAP,
                                                      tok, tok_len);
                g_status = DOSKEY_MSG_INVALID_PARAMETER;
                return g_status;
            }
        } else {
            /* REST_OF_LINE_ARGUMENT macro definition */
            uint32_t rest_off = tok_off;
            uint32_t rest_len = in_len - tok_off;
            uint32_t src_off = 0u;
            uint32_t src_len = 0u;
            uint32_t dst_off = 0u;
            uint32_t dst_len = 0u;
            g_flags |= DOSKEY_FLAG_MACRO;
            saw_macro = 1u;
            if (!query_source_and_target(g_in_buf + rest_off, rest_len,
                                         &src_off, &src_len,
                                         &dst_off, &dst_len)) {
                g_status = DOSKEY_MSG_DOSKEY_INVALID_MACRO_DEF;
            } else {
                g_macro_src_len = bytes_copy_capped(g_macro_src,
                                                    DOSKEY_NAME_CAP,
                                                    g_in_buf + rest_off + src_off,
                                                    src_len);
                g_macro_dst_len = bytes_copy_capped(g_macro_dst,
                                                    DOSKEY_VAL_CAP,
                                                    g_in_buf + rest_off + dst_off,
                                                    dst_len);
            }
            break;
        }
    }

    if (g_flags & DOSKEY_FLAG_HELP) {
        g_status = DOSKEY_MSG_DOSKEY_HELP;
        return g_status;
    }

    /*
     * Incompatible switch check (doskey.cxx main()):
     *   ((m || macros) && (macros_plus || m_plus)) || (macros_plus && m_plus)
     */
    {
        uint32_t has_plain_m = (g_flags & (DOSKEY_FLAG_M | DOSKEY_FLAG_MACROS)) ? 1u : 0u;
        uint32_t has_plus_m = (g_flags & (DOSKEY_FLAG_M_PLUS | DOSKEY_FLAG_MACROS_PLUS)) ? 1u : 0u;
        uint32_t has_both_plus = ((g_flags & DOSKEY_FLAG_MACROS_PLUS) &&
                                  (g_flags & DOSKEY_FLAG_M_PLUS)) ? 1u : 0u;
        if ((has_plain_m && has_plus_m) || has_both_plus) {
            g_status = DOSKEY_MSG_INCOMPATIBLE_PARAMETERS;
            return g_status;
        }
    }

    if (g_flags & DOSKEY_FLAG_LISTSIZE) {
        uint32_t rc = history_set_limit_internal(g_listsize_arg);
        if (rc != DOSKEY_OK) {
            g_status = rc;
            return g_status;
        }
    }

    if (g_flags & DOSKEY_FLAG_REINSTALL) {
        history_reinstall_internal();
    }

    if (g_flags & DOSKEY_FLAG_INSERT) {
        g_history_mode = CONSOLE_INSERT;
    }
    if (g_flags & DOSKEY_FLAG_OVERSTRIKE) {
        g_history_mode = CONSOLE_OVERSTRIKE;
    }

    if (saw_macro && g_status == DOSKEY_OK) {
        uint32_t rc = macro_add_internal(g_target_exe, g_target_exe_len,
                                         g_macro_src, g_macro_src_len,
                                         g_macro_dst, g_macro_dst_len);
        if (rc != DOSKEY_OK) {
            g_status = rc;
            return g_status;
        }
    }

    return g_status;
}

/* Parsed state getters */
WASM_EXPORT uint32_t doskey_get_flags(void) { return g_flags; }
WASM_EXPORT uint32_t doskey_get_status(void) { return g_status; }
WASM_EXPORT uint32_t doskey_get_warn_bufsize(void) { return g_warn_bufsize; }
WASM_EXPORT uint32_t doskey_get_bufsize(void) { return g_bufsize; }
WASM_EXPORT uint32_t doskey_get_listsize_arg(void) { return g_listsize_arg; }

WASM_EXPORT uint32_t doskey_get_target_exe(void) {
    g_out_len = bytes_copy_capped(g_out_buf, DOSKEY_OUTPUT_CAP,
                                  g_target_exe, g_target_exe_len);
    return g_out_len;
}

WASM_EXPORT uint32_t doskey_get_macros_exe(void) {
    g_out_len = bytes_copy_capped(g_out_buf, DOSKEY_OUTPUT_CAP,
                                  g_macros_exe, g_macros_exe_len);
    return g_out_len;
}

WASM_EXPORT uint32_t doskey_get_macro_src(void) {
    g_out_len = bytes_copy_capped(g_out_buf, DOSKEY_OUTPUT_CAP,
                                  g_macro_src, g_macro_src_len);
    return g_out_len;
}

WASM_EXPORT uint32_t doskey_get_macro_dst(void) {
    g_out_len = bytes_copy_capped(g_out_buf, DOSKEY_OUTPUT_CAP,
                                  g_macro_dst, g_macro_dst_len);
    return g_out_len;
}

/*
 * Parse macro line "name=value" in g_in_buf[0..in_len) and store it
 * for the current target exe (or delete if value is empty).
 */
WASM_EXPORT uint32_t doskey_add_macro_line(uint32_t in_len) {
    uint32_t src_off = 0u;
    uint32_t src_len = 0u;
    uint32_t dst_off = 0u;
    uint32_t dst_len = 0u;

    if (in_len > DOSKEY_INPUT_CAP) {
        in_len = DOSKEY_INPUT_CAP;
    }
    if (!query_source_and_target(g_in_buf, in_len,
                                 &src_off, &src_len, &dst_off, &dst_len)) {
        return DOSKEY_MSG_DOSKEY_INVALID_MACRO_DEF;
    }
    return macro_add_internal(g_target_exe, g_target_exe_len,
                              g_in_buf + src_off, src_len,
                              g_in_buf + dst_off, dst_len);
}

/*
 * ReadInMacrosFromFile (doskey.cxx):
 * Parses multi-line macro file text from g_in_buf[0..in_len).
 * Lines of form "[exe]" switch the active target exe.
 * Blank lines are skipped. Returns number of invalid lines encountered.
 */
WASM_EXPORT uint32_t doskey_load_macrofile_buf(uint32_t in_len) {
    uint32_t pos = 0u;
    uint32_t invalid = 0u;
    uint32_t cur_exe_len;

    if (in_len > DOSKEY_INPUT_CAP) {
        in_len = DOSKEY_INPUT_CAP;
    }
    cur_exe_len = bytes_copy_capped(g_cur_exe, DOSKEY_EXE_CAP,
                                    g_target_exe, g_target_exe_len);

    while (pos < in_len) {
        uint32_t line_len = 0u;
        uint32_t i;
        uint32_t close_idx = DOSKEY_VAL_CAP + DOSKEY_NAME_CAP;

        while (pos < in_len && g_in_buf[pos] != (uint8_t)'\n') {
            uint8_t c = g_in_buf[pos++];
            if (c != (uint8_t)'\r' && line_len < (DOSKEY_VAL_CAP + DOSKEY_NAME_CAP)) {
                g_line_buf[line_len++] = c;
            }
        }
        if (pos < in_len && g_in_buf[pos] == (uint8_t)'\n') {
            pos++;
        }

        if (line_len == 0u) {
            continue;
        }

        if (g_line_buf[0] == (uint8_t)'[') {
            for (i = 1u; i < line_len; i++) {
                if (g_line_buf[i] == (uint8_t)']') {
                    close_idx = i;
                    break;
                }
            }
            if (close_idx < line_len && close_idx > 1u) {
                cur_exe_len = bytes_copy_capped(g_cur_exe, DOSKEY_EXE_CAP,
                                                g_line_buf + 1u, close_idx - 1u);
                continue;
            }
        }

        {
            uint32_t src_off = 0u;
            uint32_t src_len = 0u;
            uint32_t dst_off = 0u;
            uint32_t dst_len = 0u;
            uint32_t rc;
            if (!query_source_and_target(g_line_buf, line_len,
                                         &src_off, &src_len,
                                         &dst_off, &dst_len)) {
                invalid++;
                continue;
            }
            bytes_zero(g_tmp_src, DOSKEY_NAME_CAP);
            bytes_zero(g_tmp_dst, DOSKEY_VAL_CAP);
            src_len = bytes_copy_capped(g_tmp_src, DOSKEY_NAME_CAP,
                                        g_line_buf + src_off, src_len);
            dst_len = bytes_copy_capped(g_tmp_dst, DOSKEY_VAL_CAP,
                                        g_line_buf + dst_off, dst_len);
            rc = macro_add_internal(g_cur_exe, cur_exe_len,
                                    g_tmp_src, src_len, g_tmp_dst, dst_len);
            if (rc != DOSKEY_OK) {
                invalid++;
            }
        }
    }

    return invalid;
}

WASM_EXPORT uint32_t doskey_macro_count(void) {
    return g_macro_count;
}

static uint32_t format_macros_for_exe(const uint8_t *exe, uint32_t exe_len,
                                      uint32_t indent) {
    uint32_t i;
    uint32_t count = 0u;
    static const uint8_t pad4[4] = { ' ', ' ', ' ', ' ' };

    for (i = 0u; i < DOSKEY_MACRO_MAX; i++) {
        if (!g_macros[i].used) {
            continue;
        }
        if (!str_eq_ci(g_macros[i].exe, g_macros[i].exe_len, exe, exe_len)) {
            continue;
        }
        if (indent) {
            out_append_bytes(pad4, 4u);
        }
        out_append_bytes(g_macros[i].name, g_macros[i].name_len);
        out_append_byte((uint8_t)'=');
        out_append_bytes(g_macros[i].val, g_macros[i].val_len);
        out_append_byte((uint8_t)'\n');
        count++;
    }
    return count;
}

/* DisplayMacros (doskey.cxx): formats macros for exe in g_in_buf[0..exe_len) */
WASM_EXPORT uint32_t doskey_format_macros(uint32_t exe_len, uint32_t indent) {
    g_out_len = 0u;
    if (exe_len == 0u) {
        format_macros_for_exe(g_target_exe, g_target_exe_len, indent);
    } else {
        if (exe_len > DOSKEY_EXE_CAP) {
            exe_len = DOSKEY_EXE_CAP;
        }
        format_macros_for_exe(g_in_buf, exe_len, indent);
    }
    return g_out_len;
}

/* DisplayAllMacros (doskey.cxx): formats "[exe]\n    name=val\n\n" blocks */
WASM_EXPORT uint32_t doskey_format_all_macros(void) {
    uint32_t seen_count = 0u;
    uint32_t i;
    uint32_t j;

    g_out_len = 0u;
    for (i = 0u; i < DOSKEY_MACRO_MAX; i++) {
        uint32_t dup = 0u;
        if (!g_macros[i].used) {
            continue;
        }
        for (j = 0u; j < seen_count; j++) {
            if (str_eq_ci(g_seen_exes[j], g_seen_exe_lens[j],
                          g_macros[i].exe, g_macros[i].exe_len)) {
                dup = 1u;
                break;
            }
        }
        if (dup) {
            continue;
        }
        g_seen_exe_lens[seen_count] = bytes_copy_capped(g_seen_exes[seen_count],
                                                        DOSKEY_EXE_CAP,
                                                        g_macros[i].exe,
                                                        g_macros[i].exe_len);
        out_append_byte((uint8_t)'[');
        out_append_bytes(g_macros[i].exe, g_macros[i].exe_len);
        out_append_byte((uint8_t)']');
        out_append_byte((uint8_t)'\n');
        format_macros_for_exe(g_macros[i].exe, g_macros[i].exe_len, 1u);
        out_append_byte((uint8_t)'\n');
        seen_count++;
    }
    return g_out_len;
}

/* History buffer APIs matching console history calls in doskey.cxx */
WASM_EXPORT uint32_t doskey_history_set_mode(uint32_t mode) {
    g_history_mode = mode ? CONSOLE_OVERSTRIKE : CONSOLE_INSERT;
    return g_history_mode;
}

WASM_EXPORT uint32_t doskey_history_get_mode(void) {
    return g_history_mode;
}

WASM_EXPORT uint32_t doskey_history_set_size(uint32_t limit) {
    return history_set_limit_internal(limit);
}

WASM_EXPORT uint32_t doskey_history_get_size(void) {
    return g_history_limit;
}

WASM_EXPORT uint32_t doskey_history_get_count(void) {
    return g_history_count;
}

WASM_EXPORT void doskey_history_reinstall(void) {
    history_reinstall_internal();
}

WASM_EXPORT uint32_t doskey_history_add(uint32_t in_len) {
    uint32_t idx;
    if (in_len == 0u || g_history_limit == 0u) {
        return 0u;
    }
    if (in_len > DOSKEY_HISTORY_LINE_CAP) {
        in_len = DOSKEY_HISTORY_LINE_CAP;
    }
    idx = (g_history_head + g_history_count) % g_history_limit;
    if (g_history_count < g_history_limit) {
        g_history_count++;
    } else {
        g_history_head = (g_history_head + 1u) % g_history_limit;
    }
    g_history[idx].len = bytes_copy_capped(g_history[idx].text,
                                           DOSKEY_HISTORY_LINE_CAP,
                                           g_in_buf, in_len);
    return g_history_count;
}

WASM_EXPORT uint32_t doskey_history_format(void) {
    uint32_t i;
    g_out_len = 0u;
    for (i = 0u; i < g_history_count; i++) {
        uint32_t idx = (g_history_head + i) % g_history_limit;
        out_append_bytes(g_history[idx].text, g_history[idx].len);
        out_append_byte((uint8_t)'\n');
    }
    return g_out_len;
}

WASM_EXPORT uint32_t doskey_history_total_bytes(void) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0u; i < g_history_count; i++) {
        uint32_t idx = (g_history_head + i) % g_history_limit;
        total += g_history[idx].len;
    }
    return total;
}

/* StripQuotesFromString exposed for direct unit testing */
WASM_EXPORT uint32_t doskey_strip_quotes(uint32_t in_len) {
    uint32_t q_off = 0u;
    uint32_t q_len = 0u;
    if (in_len > DOSKEY_INPUT_CAP) {
        in_len = DOSKEY_INPUT_CAP;
    }
    strip_quotes_slice(g_in_buf, in_len, &q_off, &q_len);
    g_out_len = bytes_copy_capped(g_out_buf, DOSKEY_OUTPUT_CAP,
                                  g_in_buf + q_off, q_len);
    return g_out_len;
}
