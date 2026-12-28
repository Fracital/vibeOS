/*
 * Standalone YAML 1.2 block+flow subset parser, validator, and dotted-path
 * key lookup core for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - YAML Ain't Markup Language (YAML) Version 1.2.2 (https://yaml.org/spec/1.2.2/):
 *     document markers (--- / ...), comments, indentation-scoped block mappings
 *     and block sequences (rejecting tabs for indentation), single-quoted and
 *     double-quoted scalars with escape sequences, literal (|) and folded (>)
 *     block scalars with chomping (-/+) and explicit indent indicators (1-9),
 *     flow sequences ([...]) and flow mappings ({...}), duplicate-key rejection,
 *     and YAML 1.2 Core Schema scalar typing (null/~/bool/int/hex/oct/float/string).
 *   - RFC 3629 UTF-8 encoding and Unicode scalar value range checks
 *     (excluding UTF-16 surrogates U+D800..U+DFFF and > U+10FFFF).
 *
 * Build constraints:
 *   - Static pools only, zero malloc, zero imports, zero warnings under
 *     -Wall -Wextra -Werror.
 *   - All 8-bit character/byte ABI parameters use BYTE (uint8_t).
 *   - Large buffers live in static storage (64 KiB wasm32 stack limit).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef int32_t  BOOL;

#define TRUE  1
#define FALSE 0

/* ---- Node types (YAML 1.2 Core Schema) ---- */

#define YAML_NONE    0u
#define YAML_NULL    1u
#define YAML_BOOL    2u
#define YAML_INT     3u
#define YAML_FLOAT   4u
#define YAML_STRING  5u
#define YAML_SEQ     6u
#define YAML_MAP     7u

/* ---- Int subtypes ---- */

#define YAML_INT_DEC 0u
#define YAML_INT_HEX 1u
#define YAML_INT_OCT 2u

/* ---- Float subtypes ---- */

#define YAML_FLOAT_NORMAL  0u
#define YAML_FLOAT_INF     1u
#define YAML_FLOAT_NEG_INF 2u
#define YAML_FLOAT_NAN     3u

/* ---- Status / error codes ---- */

#define YAML_OK                0
#define YAML_ERR_PARAM         (-1)
#define YAML_ERR_SYNTAX        (-2)
#define YAML_ERR_TAB_INDENT    (-3)
#define YAML_ERR_INDENT        (-4)
#define YAML_ERR_ESCAPE        (-5)
#define YAML_ERR_UNICODE       (-6)
#define YAML_ERR_UNTERM_STR    (-7)
#define YAML_ERR_UNTERM_FLOW   (-8)
#define YAML_ERR_DUPLICATE_KEY (-9)
#define YAML_ERR_BLOCK_SCALAR  (-10)
#define YAML_ERR_TRAILING      (-11)
#define YAML_ERR_DEPTH         (-12)
#define YAML_ERR_CAPACITY      (-13)
#define YAML_ERR_NOT_FOUND     (-14)
#define YAML_ERR_TYPE          (-15)
#define YAML_ERR_OVERFLOW      (-16)

/* ---- Static pool capacities ---- */

#define YAML_MAX_NODES         4096u
#define YAML_MAX_ENTRIES       4096u
#define YAML_MAX_SEQ_ITEMS     4096u
#define YAML_STR_ARENA_SIZE    131072u
#define YAML_INPUT_BUF_SIZE    131072u
#define YAML_OUT_BUF_SIZE      16384u
#define YAML_PATH_BUF_SIZE     1024u
#define YAML_ERR_MSG_SIZE      128u
#define YAML_MAX_NEST_DEPTH    32u
#define YAML_KEY_TEMP_SIZE     4096u

#define YAML_NO_INDEX          0xFFFFFFFFu

/* ---- Data structures ---- */

typedef struct {
    DWORD    type;
    DWORD    subtype;     /* YAML_INT_* or YAML_FLOAT_* */
    DWORD    str_off;     /* offset in g_str_arena */
    DWORD    str_len;     /* byte length in g_str_arena */
    DWORD    first_child; /* head in g_entries (map) or g_seq_items (seq) */
    DWORD    last_child;  /* tail in g_entries or g_seq_items */
    DWORD    child_count;
    DWORD    line;
    BOOL     quoted;      /* TRUE for quoted or block scalars */
    BOOL     bool_val;
    int64_t  int_val;
    double   float_val;
} YamlNode;

typedef struct {
    DWORD key_off;
    DWORD key_len;
    DWORD val_idx;
    DWORD next;
} YamlEntry;

typedef struct {
    DWORD val_idx;
    DWORD next;
} YamlSeqItem;

/* ---- Static global pools ---- */

static BYTE        g_input_buf[YAML_INPUT_BUF_SIZE];
static BYTE        g_path_buf[YAML_PATH_BUF_SIZE];
static BYTE        g_out_buf[YAML_OUT_BUF_SIZE];
static BYTE        g_err_msg[YAML_ERR_MSG_SIZE];
static BYTE        g_str_arena[YAML_STR_ARENA_SIZE];
static BYTE        g_key_temp[YAML_KEY_TEMP_SIZE];

static YamlNode    g_nodes[YAML_MAX_NODES];
static YamlEntry   g_entries[YAML_MAX_ENTRIES];
static YamlSeqItem g_seq_items[YAML_MAX_SEQ_ITEMS];

static DWORD g_node_count;
static DWORD g_entry_count;
static DWORD g_seq_item_count;
static DWORD g_str_used;

static INT   g_root_idx;
static BOOL  g_has_doc_start;
static BOOL  g_has_doc_end;
static INT   g_last_err;
static DWORD g_err_len;
static DWORD g_err_line;
static DWORD g_err_col;

/* ---- Parser state ---- */

static const BYTE *g_src;
static DWORD       g_len;
static DWORD       g_pos;
static DWORD       g_line;
static DWORD       g_col;
static DWORD       g_depth;
static BOOL        g_doc_ended;

/* ---- Freestanding memory/string helpers (avoid libc imports) ---- */

INTERNAL void y_memset(BYTE *dst, BYTE val, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = val;
    }
}

INTERNAL void y_memcpy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL BOOL y_bytes_eq(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return FALSE;
    }
    for (i = 0u; i < alen; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL DWORD y_cstr_len(const BYTE *s, DWORD cap) {
    DWORD i = 0u;
    while (i < cap && s[i] != 0u) {
        i++;
    }
    return i;
}

INTERNAL BOOL y_is_space(BYTE c) {
    return c == ' ' || c == '\t';
}

INTERNAL BOOL y_is_digit(BYTE c) {
    return c >= '0' && c <= '9';
}

INTERNAL BOOL y_is_oct_digit(BYTE c) {
    return c >= '0' && c <= '7';
}

INTERNAL INT y_hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (INT)(c - '0');
    if (c >= 'a' && c <= 'f') return (INT)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (INT)(c - 'A' + 10);
    return -1;
}

INTERNAL BOOL y_is_flow_delim(BYTE c) {
    return c == ',' || c == '[' || c == ']' || c == '{' || c == '}';
}

/* ---- Error recording ---- */

INTERNAL INT y_set_err(INT code, const char *msg) {
    DWORD i = 0u;
    if (g_last_err == YAML_OK) {
        g_last_err = code;
        g_err_line = g_line;
        g_err_col  = g_col;
        while (msg[i] != '\0' && i + 1u < YAML_ERR_MSG_SIZE) {
            g_err_msg[i] = (BYTE)msg[i];
            i++;
        }
        g_err_msg[i] = 0u;
        g_err_len = i;
    }
    return code;
}

/* ---- Pool allocators ---- */

INTERNAL INT y_alloc_node(DWORD type) {
    DWORD idx;
    YamlNode *n;
    if (g_node_count >= YAML_MAX_NODES) {
        return y_set_err(YAML_ERR_CAPACITY, "node pool exhausted");
    }
    idx = g_node_count++;
    n = &g_nodes[idx];
    n->type        = type;
    n->subtype     = 0u;
    n->str_off     = 0u;
    n->str_len     = 0u;
    n->first_child = YAML_NO_INDEX;
    n->last_child  = YAML_NO_INDEX;
    n->child_count = 0u;
    n->line        = g_line;
    n->quoted      = FALSE;
    n->bool_val    = FALSE;
    n->int_val     = 0;
    n->float_val   = 0.0;
    return (INT)idx;
}

INTERNAL INT y_str_append_byte(BYTE b) {
    if (g_str_used >= YAML_STR_ARENA_SIZE) {
        return y_set_err(YAML_ERR_CAPACITY, "string arena exhausted");
    }
    g_str_arena[g_str_used++] = b;
    return YAML_OK;
}

INTERNAL INT y_str_append_bytes(const BYTE *src, DWORD n) {
    if (n > YAML_STR_ARENA_SIZE - g_str_used) {
        return y_set_err(YAML_ERR_CAPACITY, "string arena exhausted");
    }
    y_memcpy(&g_str_arena[g_str_used], src, n);
    g_str_used += n;
    return YAML_OK;
}

INTERNAL INT y_str_append_utf8(DWORD cp) {
    if (cp > 0x10FFFFu || (cp >= 0xD800u && cp <= 0xDFFFu)) {
        return y_set_err(YAML_ERR_UNICODE, "invalid unicode scalar value");
    }
    if (cp <= 0x7Fu) {
        return y_str_append_byte((BYTE)cp);
    } else if (cp <= 0x7FFu) {
        if (y_str_append_byte((BYTE)(0xC0u | (cp >> 6))) != YAML_OK) return g_last_err;
        return y_str_append_byte((BYTE)(0x80u | (cp & 0x3Fu)));
    } else if (cp <= 0xFFFFu) {
        if (y_str_append_byte((BYTE)(0xE0u | (cp >> 12))) != YAML_OK) return g_last_err;
        if (y_str_append_byte((BYTE)(0x80u | ((cp >> 6) & 0x3Fu))) != YAML_OK) return g_last_err;
        return y_str_append_byte((BYTE)(0x80u | (cp & 0x3Fu)));
    } else {
        if (y_str_append_byte((BYTE)(0xF0u | (cp >> 18))) != YAML_OK) return g_last_err;
        if (y_str_append_byte((BYTE)(0x80u | ((cp >> 12) & 0x3Fu))) != YAML_OK) return g_last_err;
        if (y_str_append_byte((BYTE)(0x80u | ((cp >> 6) & 0x3Fu))) != YAML_OK) return g_last_err;
        return y_str_append_byte((BYTE)(0x80u | (cp & 0x3Fu)));
    }
}

INTERNAL INT y_map_add_entry(DWORD map_idx, DWORD key_off, DWORD key_len, DWORD val_idx) {
    YamlNode *m = &g_nodes[map_idx];
    DWORD e = m->first_child;
    const BYTE *new_key = &g_str_arena[key_off];
    while (e != YAML_NO_INDEX) {
        if (y_bytes_eq(&g_str_arena[g_entries[e].key_off],
                       g_entries[e].key_len, new_key, key_len)) {
            return y_set_err(YAML_ERR_DUPLICATE_KEY, "duplicate mapping key");
        }
        e = g_entries[e].next;
    }
    if (g_entry_count >= YAML_MAX_ENTRIES) {
        return y_set_err(YAML_ERR_CAPACITY, "entry pool exhausted");
    }
    e = g_entry_count++;
    g_entries[e].key_off = key_off;
    g_entries[e].key_len = key_len;
    g_entries[e].val_idx = val_idx;
    g_entries[e].next    = YAML_NO_INDEX;
    if (m->last_child == YAML_NO_INDEX) {
        m->first_child = e;
        m->last_child  = e;
    } else {
        g_entries[m->last_child].next = e;
        m->last_child = e;
    }
    m->child_count++;
    return YAML_OK;
}

INTERNAL INT y_seq_add_item(DWORD seq_idx, DWORD val_idx) {
    YamlNode *s = &g_nodes[seq_idx];
    DWORD it;
    if (g_seq_item_count >= YAML_MAX_SEQ_ITEMS) {
        return y_set_err(YAML_ERR_CAPACITY, "sequence item pool exhausted");
    }
    it = g_seq_item_count++;
    g_seq_items[it].val_idx = val_idx;
    g_seq_items[it].next    = YAML_NO_INDEX;
    if (s->last_child == YAML_NO_INDEX) {
        s->first_child = it;
        s->last_child  = it;
    } else {
        g_seq_items[s->last_child].next = it;
        s->last_child = it;
    }
    s->child_count++;
    return YAML_OK;
}

/* ---- Cursor primitives ---- */

INTERNAL BOOL y_eof(void) {
    return g_pos >= g_len;
}

INTERNAL BYTE y_peek(DWORD off) {
    if (g_pos + off >= g_len) {
        return 0u;
    }
    return g_src[g_pos + off];
}

INTERNAL BYTE y_adv(void) {
    BYTE c;
    if (g_pos >= g_len) {
        return 0u;
    }
    c = g_src[g_pos++];
    if (c == '\r') {
        if (g_pos < g_len && g_src[g_pos] == '\n') {
            g_pos++;
        }
        g_line++;
        g_col = 0u;
        return '\n';
    }
    if (c == '\n') {
        g_line++;
        g_col = 0u;
        return '\n';
    }
    g_col++;
    return c;
}

INTERNAL BOOL y_is_eol_at(DWORD pos) {
    return pos >= g_len || g_src[pos] == '\n' || g_src[pos] == '\r';
}

INTERNAL void y_skip_newline(void) {
    if (g_pos < g_len && (g_src[g_pos] == '\r' || g_src[g_pos] == '\n')) {
        (void)y_adv();
    }
}

INTERNAL void y_skip_to_eol(void) {
    while (g_pos < g_len && g_src[g_pos] != '\n' && g_src[g_pos] != '\r') {
        g_pos++;
        g_col++;
    }
}

INTERNAL void y_skip_hws(void) {
    while (g_pos < g_len && (g_src[g_pos] == ' ' || g_src[g_pos] == '\t')) {
        g_pos++;
        g_col++;
    }
}

INTERNAL void y_skip_spaces(void) {
    while (g_pos < g_len && g_src[g_pos] == ' ') {
        g_pos++;
        g_col++;
    }
}

/* Check for "---" or "..." document marker at start of line (col == 0). */
INTERNAL BOOL y_at_doc_marker(BYTE ch) {
    if (g_col != 0u) return FALSE;
    if (g_pos + 3u > g_len) return FALSE;
    if (g_src[g_pos] != ch || g_src[g_pos + 1u] != ch || g_src[g_pos + 2u] != ch) {
        return FALSE;
    }
    if (g_pos + 3u == g_len) return TRUE;
    {
        BYTE nxt = g_src[g_pos + 3u];
        return nxt == ' ' || nxt == '\t' || nxt == '\n' || nxt == '\r';
    }
}

/*
 * Measure leading indentation of the current line (starting at col 0).
 * Advances cursor past blank and comment-only lines.
 * Returns:
 *   >= 0 : indentation in spaces of the next non-blank, non-comment line
 *   -1   : EOF or document end marker ("...") reached
 *   < -1 : error (e.g. YAML_ERR_TAB_INDENT)
 */
INTERNAL INT y_peek_next_indent(void) {
    for (;;) {
        DWORD save_pos  = g_pos;
        DWORD save_line = g_line;
        DWORD save_col  = g_col;
        DWORD indent    = 0u;
        BOOL  saw_tab   = FALSE;

        while (g_pos < g_len && (g_src[g_pos] == ' ' || g_src[g_pos] == '\t')) {
            if (g_src[g_pos] == '\t') {
                saw_tab = TRUE;
            }
            indent++;
            g_pos++;
            g_col++;
        }

        if (y_eof()) {
            return -1;
        }
        if (y_is_eol_at(g_pos)) {
            y_skip_newline();
            continue;
        }
        if (g_src[g_pos] == '#') {
            y_skip_to_eol();
            y_skip_newline();
            continue;
        }
        if (indent == 0u && y_at_doc_marker('.')) {
            g_doc_ended = TRUE;
            g_has_doc_end = TRUE;
            return -1;
        }
        if (indent == 0u && y_at_doc_marker('-')) {
            g_doc_ended = TRUE;
            return -1;
        }
        if (saw_tab) {
            return y_set_err(YAML_ERR_TAB_INDENT, "tab character used for indentation");
        }

        /* Restore to start of this content line so caller sees exact indent. */
        g_pos  = save_pos;
        g_line = save_line;
        g_col  = save_col;
        return (INT)indent;
    }
}

/* Advance cursor across spaces expecting no tabs; checks trailing comment/EOL. */
INTERNAL INT y_consume_indent_checked(DWORD count) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        if (g_pos >= g_len) break;
        if (g_src[g_pos] == '\t') {
            return y_set_err(YAML_ERR_TAB_INDENT, "tab character used for indentation");
        }
        if (g_src[g_pos] != ' ') break;
        g_pos++;
        g_col++;
    }
    return YAML_OK;
}

INTERNAL INT y_skip_trailing_comment_and_eol(void) {
    y_skip_hws();
    if (y_eof()) {
        return YAML_OK;
    }
    if (y_is_eol_at(g_pos)) {
        y_skip_newline();
        return YAML_OK;
    }
    if (g_src[g_pos] == '#') {
        y_skip_to_eol();
        y_skip_newline();
        return YAML_OK;
    }
    return y_set_err(YAML_ERR_TRAILING, "unexpected trailing content on line");
}

/* ---- Core Schema scalar typing ---- */

INTERNAL BOOL y_is_null_str(const BYTE *s, DWORD n) {
    if (n == 0u) return TRUE;
    if (n == 1u && s[0] == '~') return TRUE;
    if (n == 4u) {
        if (y_bytes_eq(s, 4u, (const BYTE *)"null", 4u)) return TRUE;
        if (y_bytes_eq(s, 4u, (const BYTE *)"Null", 4u)) return TRUE;
        if (y_bytes_eq(s, 4u, (const BYTE *)"NULL", 4u)) return TRUE;
    }
    return FALSE;
}

INTERNAL BOOL y_try_bool(const BYTE *s, DWORD n, BOOL *out) {
    if (n == 4u) {
        if (y_bytes_eq(s, 4u, (const BYTE *)"true", 4u) ||
            y_bytes_eq(s, 4u, (const BYTE *)"True", 4u) ||
            y_bytes_eq(s, 4u, (const BYTE *)"TRUE", 4u)) {
            *out = TRUE;
            return TRUE;
        }
    } else if (n == 5u) {
        if (y_bytes_eq(s, 5u, (const BYTE *)"false", 5u) ||
            y_bytes_eq(s, 5u, (const BYTE *)"False", 5u) ||
            y_bytes_eq(s, 5u, (const BYTE *)"FALSE", 5u)) {
            *out = FALSE;
            return TRUE;
        }
    }
    return FALSE;
}

INTERNAL BOOL y_try_int(const BYTE *s, DWORD n, int64_t *out, DWORD *subtype) {
    DWORD i = 0u;
    BOOL neg = FALSE;
    uint64_t acc = 0u;
    uint64_t limit;

    if (n == 0u) return FALSE;

    /* Hex: 0x[0-9a-fA-F]+ (unsigned in YAML 1.2 Core Schema) */
    if (n >= 3u && s[0] == '0' && s[1] == 'x') {
        for (i = 2u; i < n; i++) {
            INT d = y_hex_val(s[i]);
            if (d < 0) return FALSE;
            if (acc > (0x7FFFFFFFFFFFFFFFULL >> 4)) return FALSE;
            acc = (acc << 4) | (uint64_t)d;
        }
        *out = (int64_t)acc;
        *subtype = YAML_INT_HEX;
        return TRUE;
    }

    /* Octal: 0o[0-7]+ (unsigned in YAML 1.2 Core Schema) */
    if (n >= 3u && s[0] == '0' && s[1] == 'o') {
        for (i = 2u; i < n; i++) {
            if (!y_is_oct_digit(s[i])) return FALSE;
            if (acc > (0x7FFFFFFFFFFFFFFFULL >> 3)) return FALSE;
            acc = (acc << 3) | (uint64_t)(s[i] - '0');
        }
        *out = (int64_t)acc;
        *subtype = YAML_INT_OCT;
        return TRUE;
    }

    /* Decimal: [-+]?[0-9]+ */
    if (s[0] == '-') {
        neg = TRUE;
        i = 1u;
    } else if (s[0] == '+') {
        i = 1u;
    }
    if (i >= n) return FALSE;

    limit = neg ? 0x8000000000000000ULL : 0x7FFFFFFFFFFFFFFFULL;
    for (; i < n; i++) {
        uint64_t d;
        if (!y_is_digit(s[i])) return FALSE;
        d = (uint64_t)(s[i] - '0');
        if (acc > (limit - d) / 10u) return FALSE;
        acc = acc * 10u + d;
    }

    if (neg) {
        if (acc == 0x8000000000000000ULL) {
            *out = (int64_t)0x8000000000000000ULL;
        } else {
            *out = -(int64_t)acc;
        }
    } else {
        *out = (int64_t)acc;
    }
    *subtype = YAML_INT_DEC;
    return TRUE;
}

INTERNAL double y_pow10(int32_t exp) {
    double res = 1.0;
    double base = 10.0;
    BOOL neg = FALSE;
    uint32_t e;
    if (exp < 0) {
        neg = TRUE;
        e = (uint32_t)(-exp);
    } else {
        e = (uint32_t)exp;
    }
    while (e > 0u) {
        if (e & 1u) res *= base;
        e >>= 1u;
        if (e > 0u) base *= base;
    }
    return neg ? (1.0 / res) : res;
}

INTERNAL BOOL y_try_float(const BYTE *s, DWORD n, double *out, DWORD *subtype) {
    DWORD i = 0u;
    BOOL neg = FALSE;
    BOOL has_dot = FALSE;
    BOOL has_exp = FALSE;
    DWORD int_digits = 0u;
    DWORD frac_digits = 0u;
    double val = 0.0;
    double frac = 0.0;
    double frac_scale = 0.1;
    int32_t exp_val = 0;

    if (n == 0u) return FALSE;

    if (s[0] == '-') {
        neg = TRUE;
        i = 1u;
    } else if (s[0] == '+') {
        i = 1u;
    }

    /* Special values: .inf / .Inf / .INF and .nan / .NaN / .NAN */
    if (n - i == 4u && s[i] == '.') {
        if (y_bytes_eq(&s[i], 4u, (const BYTE *)".inf", 4u) ||
            y_bytes_eq(&s[i], 4u, (const BYTE *)".Inf", 4u) ||
            y_bytes_eq(&s[i], 4u, (const BYTE *)".INF", 4u)) {
            double inf = __builtin_huge_val();
            *out = neg ? -inf : inf;
            *subtype = neg ? YAML_FLOAT_NEG_INF : YAML_FLOAT_INF;
            return TRUE;
        }
        if (i == 0u &&
            (y_bytes_eq(&s[i], 4u, (const BYTE *)".nan", 4u) ||
             y_bytes_eq(&s[i], 4u, (const BYTE *)".NaN", 4u) ||
             y_bytes_eq(&s[i], 4u, (const BYTE *)".NAN", 4u))) {
            *out = __builtin_nan("");
            *subtype = YAML_FLOAT_NAN;
            return TRUE;
        }
    }

    while (i < n && y_is_digit(s[i])) {
        val = val * 10.0 + (double)(s[i] - '0');
        int_digits++;
        i++;
    }
    if (i < n && s[i] == '.') {
        has_dot = TRUE;
        i++;
        while (i < n && y_is_digit(s[i])) {
            frac += (double)(s[i] - '0') * frac_scale;
            frac_scale *= 0.1;
            frac_digits++;
            i++;
        }
    }
    if (int_digits == 0u && frac_digits == 0u) return FALSE;

    if (i < n && (s[i] == 'e' || s[i] == 'E')) {
        BOOL exp_neg = FALSE;
        DWORD exp_digits = 0u;
        has_exp = TRUE;
        i++;
        if (i < n && s[i] == '-') {
            exp_neg = TRUE;
            i++;
        } else if (i < n && s[i] == '+') {
            i++;
        }
        while (i < n && y_is_digit(s[i])) {
            if (exp_val < 400) {
                exp_val = exp_val * 10 + (int32_t)(s[i] - '0');
            }
            exp_digits++;
            i++;
        }
        if (exp_digits == 0u) return FALSE;
        if (exp_neg) exp_val = -exp_val;
    }

    if (i != n) return FALSE;
    if (!has_dot && !has_exp) return FALSE;

    val += frac;
    if (has_exp && exp_val != 0) {
        if (exp_val > 308) {
            val = __builtin_huge_val();
        } else if (exp_val < -324) {
            val = 0.0;
        } else {
            val *= y_pow10(exp_val);
        }
    }
    *out = neg ? -val : val;
    *subtype = YAML_FLOAT_NORMAL;
    return TRUE;
}

INTERNAL INT y_make_plain_scalar(DWORD str_off, DWORD str_len) {
    const BYTE *s = &g_str_arena[str_off];
    BOOL bval = FALSE;
    int64_t ival = 0;
    double fval = 0.0;
    DWORD subtype = 0u;
    INT idx;

    if (y_is_null_str(s, str_len)) {
        idx = y_alloc_node(YAML_NULL);
        if (idx < 0) return idx;
        g_nodes[idx].str_off = str_off;
        g_nodes[idx].str_len = str_len;
        return idx;
    }
    if (y_try_bool(s, str_len, &bval)) {
        idx = y_alloc_node(YAML_BOOL);
        if (idx < 0) return idx;
        g_nodes[idx].bool_val = bval;
        g_nodes[idx].str_off  = str_off;
        g_nodes[idx].str_len  = str_len;
        return idx;
    }
    if (y_try_int(s, str_len, &ival, &subtype)) {
        idx = y_alloc_node(YAML_INT);
        if (idx < 0) return idx;
        g_nodes[idx].int_val = ival;
        g_nodes[idx].subtype = subtype;
        g_nodes[idx].str_off = str_off;
        g_nodes[idx].str_len = str_len;
        return idx;
    }
    if (y_try_float(s, str_len, &fval, &subtype)) {
        idx = y_alloc_node(YAML_FLOAT);
        if (idx < 0) return idx;
        g_nodes[idx].float_val = fval;
        g_nodes[idx].subtype   = subtype;
        g_nodes[idx].str_off   = str_off;
        g_nodes[idx].str_len   = str_len;
        return idx;
    }
    idx = y_alloc_node(YAML_STRING);
    if (idx < 0) return idx;
    g_nodes[idx].str_off = str_off;
    g_nodes[idx].str_len = str_len;
    return idx;
}

INTERNAL INT y_make_null_node(void) {
    return y_alloc_node(YAML_NULL);
}

INTERNAL INT y_make_string_node(DWORD str_off, DWORD str_len, BOOL quoted) {
    INT idx = y_alloc_node(YAML_STRING);
    if (idx < 0) return idx;
    g_nodes[idx].str_off = str_off;
    g_nodes[idx].str_len = str_len;
    g_nodes[idx].quoted  = quoted;
    return idx;
}

/* ---- Quoted scalar parsing ---- */

INTERNAL INT y_parse_single_quoted(DWORD *out_off, DWORD *out_len) {
    DWORD start = g_str_used;
    if (y_peek(0u) != '\'') {
        return y_set_err(YAML_ERR_SYNTAX, "expected single quote");
    }
    (void)y_adv();

    for (;;) {
        BYTE c;
        if (y_eof()) {
            return y_set_err(YAML_ERR_UNTERM_STR, "unterminated single-quoted string");
        }
        c = g_src[g_pos];
        if (c == '\'') {
            if (y_peek(1u) == '\'') {
                (void)y_adv();
                (void)y_adv();
                if (y_str_append_byte('\'') != YAML_OK) return g_last_err;
                continue;
            }
            (void)y_adv();
            break;
        }
        if (c == '\n' || c == '\r') {
            DWORD nl_count = 0u;
            /* Trim trailing horizontal whitespace before line break. */
            while (g_str_used > start &&
                   (g_str_arena[g_str_used - 1u] == ' ' ||
                    g_str_arena[g_str_used - 1u] == '\t')) {
                g_str_used--;
            }
            while (g_pos < g_len && (g_src[g_pos] == '\n' || g_src[g_pos] == '\r')) {
                (void)y_adv();
                nl_count++;
                y_skip_hws();
            }
            if (nl_count == 1u) {
                if (y_str_append_byte(' ') != YAML_OK) return g_last_err;
            } else {
                DWORD k;
                for (k = 1u; k < nl_count; k++) {
                    if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                }
            }
            continue;
        }
        (void)y_adv();
        if (y_str_append_byte(c) != YAML_OK) return g_last_err;
    }

    *out_off = start;
    *out_len = g_str_used - start;
    return YAML_OK;
}

INTERNAL INT y_read_hex_digits(DWORD count, DWORD *out_cp) {
    DWORD i;
    DWORD cp = 0u;
    for (i = 0u; i < count; i++) {
        INT v;
        if (y_eof()) {
            return y_set_err(YAML_ERR_ESCAPE, "truncated unicode/hex escape");
        }
        v = y_hex_val(y_adv());
        if (v < 0) {
            return y_set_err(YAML_ERR_ESCAPE, "invalid hex digit in escape");
        }
        cp = (cp << 4) | (DWORD)v;
    }
    *out_cp = cp;
    return YAML_OK;
}

INTERNAL INT y_parse_double_quoted(DWORD *out_off, DWORD *out_len) {
    DWORD start = g_str_used;
    if (y_peek(0u) != '"') {
        return y_set_err(YAML_ERR_SYNTAX, "expected double quote");
    }
    (void)y_adv();

    for (;;) {
        BYTE c;
        if (y_eof()) {
            return y_set_err(YAML_ERR_UNTERM_STR, "unterminated double-quoted string");
        }
        c = g_src[g_pos];
        if (c == '"') {
            (void)y_adv();
            break;
        }
        if (c == '\\') {
            BYTE esc;
            (void)y_adv();
            if (y_eof()) {
                return y_set_err(YAML_ERR_ESCAPE, "unterminated escape sequence");
            }
            esc = g_src[g_pos];
            if (esc == '\n' || esc == '\r') {
                (void)y_adv();
                y_skip_hws();
                continue;
            }
            (void)y_adv();
            switch (esc) {
            case '0':  if (y_str_append_byte(0x00u) != YAML_OK) return g_last_err; break;
            case 'a':  if (y_str_append_byte(0x07u) != YAML_OK) return g_last_err; break;
            case 'b':  if (y_str_append_byte(0x08u) != YAML_OK) return g_last_err; break;
            case 't':
            case '\t': if (y_str_append_byte(0x09u) != YAML_OK) return g_last_err; break;
            case 'n':  if (y_str_append_byte(0x0Au) != YAML_OK) return g_last_err; break;
            case 'v':  if (y_str_append_byte(0x0Bu) != YAML_OK) return g_last_err; break;
            case 'f':  if (y_str_append_byte(0x0Cu) != YAML_OK) return g_last_err; break;
            case 'r':  if (y_str_append_byte(0x0Du) != YAML_OK) return g_last_err; break;
            case 'e':  if (y_str_append_byte(0x1Bu) != YAML_OK) return g_last_err; break;
            case ' ':  if (y_str_append_byte(' ') != YAML_OK) return g_last_err; break;
            case '"':  if (y_str_append_byte('"') != YAML_OK) return g_last_err; break;
            case '/':  if (y_str_append_byte('/') != YAML_OK) return g_last_err; break;
            case '\\': if (y_str_append_byte('\\') != YAML_OK) return g_last_err; break;
            case 'N':  if (y_str_append_utf8(0x0085u) != YAML_OK) return g_last_err; break;
            case '_':  if (y_str_append_utf8(0x00A0u) != YAML_OK) return g_last_err; break;
            case 'L':  if (y_str_append_utf8(0x2028u) != YAML_OK) return g_last_err; break;
            case 'P':  if (y_str_append_utf8(0x2029u) != YAML_OK) return g_last_err; break;
            case 'x': {
                DWORD cp = 0u;
                if (y_read_hex_digits(2u, &cp) != YAML_OK) return g_last_err;
                if (y_str_append_utf8(cp) != YAML_OK) return g_last_err;
                break;
            }
            case 'u': {
                DWORD cp = 0u;
                if (y_read_hex_digits(4u, &cp) != YAML_OK) return g_last_err;
                if (y_str_append_utf8(cp) != YAML_OK) return g_last_err;
                break;
            }
            case 'U': {
                DWORD cp = 0u;
                if (y_read_hex_digits(8u, &cp) != YAML_OK) return g_last_err;
                if (y_str_append_utf8(cp) != YAML_OK) return g_last_err;
                break;
            }
            default:
                return y_set_err(YAML_ERR_ESCAPE, "invalid escape character");
            }
            continue;
        }
        if (c == '\n' || c == '\r') {
            DWORD nl_count = 0u;
            while (g_str_used > start &&
                   (g_str_arena[g_str_used - 1u] == ' ' ||
                    g_str_arena[g_str_used - 1u] == '\t')) {
                g_str_used--;
            }
            while (g_pos < g_len && (g_src[g_pos] == '\n' || g_src[g_pos] == '\r')) {
                (void)y_adv();
                nl_count++;
                y_skip_hws();
            }
            if (nl_count == 1u) {
                if (y_str_append_byte(' ') != YAML_OK) return g_last_err;
            } else {
                DWORD k;
                for (k = 1u; k < nl_count; k++) {
                    if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                }
            }
            continue;
        }
        (void)y_adv();
        if (y_str_append_byte(c) != YAML_OK) return g_last_err;
    }

    *out_off = start;
    *out_len = g_str_used - start;
    return YAML_OK;
}

/* ---- Block scalar (| and >) parsing ---- */

INTERNAL INT y_parse_block_scalar(DWORD parent_indent, INT *out_idx) {
    BYTE style = y_adv(); /* '|' or '>' */
    BYTE chomp = 0u;      /* 0 = clip, 1 = strip ('-'), 2 = keep ('+') */
    INT  explicit_indent = -1;
    DWORD start = g_str_used;
    INT  block_indent = -1;
    DWORD trailing_blank_nls = 0u;
    BOOL has_content = FALSE;
    BOOL prev_more_indented = FALSE;
    BOOL prev_was_empty = FALSE;

    /* Parse optional chomping and explicit indent indicators in either order. */
    while (g_pos < g_len) {
        BYTE c = g_src[g_pos];
        if (c == '-' || c == '+') {
            if (chomp != 0u) {
                return y_set_err(YAML_ERR_BLOCK_SCALAR, "duplicate chomping indicator");
            }
            chomp = (c == '-') ? 1u : 2u;
            (void)y_adv();
        } else if (c >= '1' && c <= '9') {
            if (explicit_indent >= 0) {
                return y_set_err(YAML_ERR_BLOCK_SCALAR, "duplicate indent indicator");
            }
            explicit_indent = (INT)(c - '0');
            (void)y_adv();
        } else if (c == '0') {
            return y_set_err(YAML_ERR_BLOCK_SCALAR, "block scalar indent indicator cannot be 0");
        } else {
            break;
        }
    }

    /* Optional trailing comment after header. */
    {
        DWORD ws = 0u;
        while (g_pos < g_len && (g_src[g_pos] == ' ' || g_src[g_pos] == '\t')) {
            ws++;
            g_pos++;
            g_col++;
        }
        if (!y_eof() && !y_is_eol_at(g_pos)) {
            if (g_src[g_pos] == '#' && ws > 0u) {
                y_skip_to_eol();
            } else {
                return y_set_err(YAML_ERR_BLOCK_SCALAR, "invalid block scalar header");
            }
        }
        y_skip_newline();
    }

    if (explicit_indent > 0) {
        block_indent = (INT)parent_indent + explicit_indent;
    }

    for (;;) {
        DWORD save_pos  = g_pos;
        DWORD save_line = g_line;
        DWORD save_col  = g_col;
        DWORD sp = 0u;
        BOOL  is_empty = FALSE;

        if (y_eof()) {
            break;
        }

        while (g_pos < g_len && g_src[g_pos] == ' ') {
            sp++;
            g_pos++;
            g_col++;
        }

        if (g_pos < g_len && g_src[g_pos] == '\t') {
            if (block_indent < 0 || (INT)sp < block_indent) {
                /* A tab inside indentation before block_indent is forbidden. */
                g_pos  = save_pos;
                g_line = save_line;
                g_col  = save_col;
                return y_set_err(YAML_ERR_TAB_INDENT, "tab in block scalar indentation");
            }
        }

        if (y_eof() || y_is_eol_at(g_pos)) {
            is_empty = TRUE;
        }

        if (is_empty) {
            if (block_indent < 0) {
                if (has_content) trailing_blank_nls++;
                else trailing_blank_nls++;
            } else if ((INT)sp > block_indent) {
                /* Spaces beyond block_indent on a blank line are literal content. */
                DWORD extra = sp - (DWORD)block_indent;
                DWORD k;
                if (style == '>' && has_content && prev_was_empty) {
                    if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                }
                if (has_content && style == '|') {
                    if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                } else if (has_content && style == '>' && !prev_was_empty) {
                    if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                }
                for (k = 0u; k < extra; k++) {
                    if (y_str_append_byte(' ') != YAML_OK) return g_last_err;
                }
                has_content = TRUE;
                trailing_blank_nls = 0u;
                prev_more_indented = TRUE;
                prev_was_empty = FALSE;
            } else {
                trailing_blank_nls++;
                prev_was_empty = TRUE;
            }
            if (!y_eof()) {
                y_skip_newline();
            }
            continue;
        }

        /* Non-empty line. */
        if (block_indent < 0) {
            if (sp <= parent_indent) {
                /* No indented content lines belong to this block scalar. */
                g_pos  = save_pos;
                g_line = save_line;
                g_col  = save_col;
                break;
            }
            block_indent = (INT)sp;
        } else if ((INT)sp < block_indent) {
            g_pos  = save_pos;
            g_line = save_line;
            g_col  = save_col;
            break;
        }

        /* Emit separator before this content line. */
        if (has_content) {
            BOOL cur_more_indented = ((INT)sp > block_indent);
            if (style == '|') {
                DWORD k;
                if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                for (k = 0u; k < trailing_blank_nls; k++) {
                    if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                }
            } else {
                /* Folded ('>'). */
                if (trailing_blank_nls > 0u) {
                    DWORD k;
                    if (!prev_more_indented && !cur_more_indented) {
                        /* One newline for the blank line separator. */
                        for (k = 0u; k < trailing_blank_nls; k++) {
                            if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                        }
                    } else {
                        if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                        for (k = 0u; k < trailing_blank_nls; k++) {
                            if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                        }
                    }
                } else if (prev_more_indented || cur_more_indented) {
                    if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
                } else {
                    if (y_str_append_byte(' ') != YAML_OK) return g_last_err;
                }
            }
            prev_more_indented = cur_more_indented;
        } else {
            /* Leading blank lines before the first content line. */
            DWORD k;
            for (k = 0u; k < trailing_blank_nls; k++) {
                if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
            }
            prev_more_indented = ((INT)sp > block_indent);
        }

        trailing_blank_nls = 0u;
        prev_was_empty = FALSE;
        has_content = TRUE;

        /* Rewind to block_indent so extra leading spaces remain in content. */
        if ((INT)sp > block_indent) {
            DWORD extra = sp - (DWORD)block_indent;
            DWORD k;
            for (k = 0u; k < extra; k++) {
                if (y_str_append_byte(' ') != YAML_OK) return g_last_err;
            }
        }

        while (g_pos < g_len && !y_is_eol_at(g_pos)) {
            if (y_str_append_byte(g_src[g_pos]) != YAML_OK) return g_last_err;
            g_pos++;
            g_col++;
        }
        y_skip_newline();
    }

    /* Apply chomping to trailing line breaks. */
    if (chomp == 1u) {
        /* strip: no trailing newline */
    } else if (chomp == 2u) {
        /* keep: trailing newline for content plus all trailing blank lines */
        DWORD k;
        if (has_content) {
            if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
        }
        for (k = 0u; k < trailing_blank_nls; k++) {
            if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
        }
    } else {
        /* clip (default): single trailing newline if content exists */
        if (has_content) {
            if (y_str_append_byte('\n') != YAML_OK) return g_last_err;
        }
    }

    *out_idx = y_make_string_node(start, g_str_used - start, TRUE);
    return (*out_idx < 0) ? *out_idx : YAML_OK;
}

/* ---- Forward declarations ---- */

INTERNAL INT y_parse_flow_node(void);
INTERNAL INT y_parse_block_node(DWORD min_indent, BOOL allow_seq_at_min);

/* ---- Flow context helpers ---- */

INTERNAL void y_skip_flow_ws(void) {
    for (;;) {
        if (y_eof()) return;
        {
            BYTE c = g_src[g_pos];
            if (c == ' ' || c == '\t') {
                g_pos++;
                g_col++;
            } else if (c == '\n' || c == '\r') {
                (void)y_adv();
            } else if (c == '#') {
                y_skip_to_eol();
            } else {
                return;
            }
        }
    }
}

INTERNAL INT y_parse_flow_plain(DWORD *out_off, DWORD *out_len) {
    DWORD start = g_str_used;
    while (!y_eof()) {
        BYTE c = g_src[g_pos];
        if (y_is_flow_delim(c)) break;
        if (c == '\n' || c == '\r') break;
        if (c == ':' && (g_pos + 1u >= g_len ||
                         y_is_space(g_src[g_pos + 1u]) ||
                         y_is_eol_at(g_pos + 1u) ||
                         y_is_flow_delim(g_src[g_pos + 1u]))) {
            break;
        }
        if (c == '#' && g_str_used > start &&
            y_is_space(g_str_arena[g_str_used - 1u])) {
            break;
        }
        (void)y_adv();
        if (y_str_append_byte(c) != YAML_OK) return g_last_err;
    }
    while (g_str_used > start &&
           (g_str_arena[g_str_used - 1u] == ' ' ||
            g_str_arena[g_str_used - 1u] == '\t')) {
        g_str_used--;
    }
    *out_off = start;
    *out_len = g_str_used - start;
    return YAML_OK;
}

INTERNAL INT y_parse_flow_seq(void) {
    INT seq_idx;
    if (g_depth >= YAML_MAX_NEST_DEPTH) {
        return y_set_err(YAML_ERR_DEPTH, "maximum nesting depth exceeded");
    }
    g_depth++;
    (void)y_adv(); /* '[' */
    seq_idx = y_alloc_node(YAML_SEQ);
    if (seq_idx < 0) {
        g_depth--;
        return seq_idx;
    }

    for (;;) {
        INT item_idx;
        y_skip_flow_ws();
        if (y_eof()) {
            g_depth--;
            return y_set_err(YAML_ERR_UNTERM_FLOW, "unterminated flow sequence");
        }
        if (g_src[g_pos] == ']') {
            (void)y_adv();
            break;
        }
        item_idx = y_parse_flow_node();
        if (item_idx < 0) {
            g_depth--;
            return item_idx;
        }
        if (y_seq_add_item((DWORD)seq_idx, (DWORD)item_idx) != YAML_OK) {
            g_depth--;
            return g_last_err;
        }
        y_skip_flow_ws();
        if (y_eof()) {
            g_depth--;
            return y_set_err(YAML_ERR_UNTERM_FLOW, "unterminated flow sequence");
        }
        if (g_src[g_pos] == ',') {
            (void)y_adv();
            continue;
        }
        if (g_src[g_pos] == ']') {
            (void)y_adv();
            break;
        }
        g_depth--;
        return y_set_err(YAML_ERR_SYNTAX, "expected ',' or ']' in flow sequence");
    }

    g_depth--;
    return seq_idx;
}

INTERNAL INT y_parse_flow_map(void) {
    INT map_idx;
    if (g_depth >= YAML_MAX_NEST_DEPTH) {
        return y_set_err(YAML_ERR_DEPTH, "maximum nesting depth exceeded");
    }
    g_depth++;
    (void)y_adv(); /* '{' */
    map_idx = y_alloc_node(YAML_MAP);
    if (map_idx < 0) {
        g_depth--;
        return map_idx;
    }

    for (;;) {
        DWORD key_off = 0u;
        DWORD key_len = 0u;
        INT val_idx;
        y_skip_flow_ws();
        if (y_eof()) {
            g_depth--;
            return y_set_err(YAML_ERR_UNTERM_FLOW, "unterminated flow mapping");
        }
        if (g_src[g_pos] == '}') {
            (void)y_adv();
            break;
        }
        if (g_src[g_pos] == '\'') {
            if (y_parse_single_quoted(&key_off, &key_len) != YAML_OK) {
                g_depth--;
                return g_last_err;
            }
        } else if (g_src[g_pos] == '"') {
            if (y_parse_double_quoted(&key_off, &key_len) != YAML_OK) {
                g_depth--;
                return g_last_err;
            }
        } else {
            if (y_parse_flow_plain(&key_off, &key_len) != YAML_OK) {
                g_depth--;
                return g_last_err;
            }
            if (key_len == 0u) {
                g_depth--;
                return y_set_err(YAML_ERR_SYNTAX, "expected key in flow mapping");
            }
        }

        y_skip_flow_ws();
        if (y_eof()) {
            g_depth--;
            return y_set_err(YAML_ERR_UNTERM_FLOW, "unterminated flow mapping");
        }
        if (g_src[g_pos] == ':') {
            (void)y_adv();
            y_skip_flow_ws();
            if (y_eof()) {
                g_depth--;
                return y_set_err(YAML_ERR_UNTERM_FLOW, "unterminated flow mapping");
            }
            if (g_src[g_pos] == ',' || g_src[g_pos] == '}') {
                val_idx = y_make_null_node();
            } else {
                val_idx = y_parse_flow_node();
            }
            if (val_idx < 0) {
                g_depth--;
                return val_idx;
            }
        } else {
            val_idx = y_make_null_node();
            if (val_idx < 0) {
                g_depth--;
                return val_idx;
            }
        }

        if (y_map_add_entry((DWORD)map_idx, key_off, key_len, (DWORD)val_idx) != YAML_OK) {
            g_depth--;
            return g_last_err;
        }

        y_skip_flow_ws();
        if (y_eof()) {
            g_depth--;
            return y_set_err(YAML_ERR_UNTERM_FLOW, "unterminated flow mapping");
        }
        if (g_src[g_pos] == ',') {
            (void)y_adv();
            continue;
        }
        if (g_src[g_pos] == '}') {
            (void)y_adv();
            break;
        }
        g_depth--;
        return y_set_err(YAML_ERR_SYNTAX, "expected ',' or '}' in flow mapping");
    }

    g_depth--;
    return map_idx;
}

INTERNAL INT y_parse_flow_node(void) {
    BYTE c;
    y_skip_flow_ws();
    if (y_eof()) {
        return y_set_err(YAML_ERR_UNTERM_FLOW, "unexpected EOF in flow context");
    }
    c = g_src[g_pos];
    if (c == '[') {
        return y_parse_flow_seq();
    }
    if (c == '{') {
        return y_parse_flow_map();
    }
    if (c == '\'') {
        DWORD off = 0u, len = 0u;
        if (y_parse_single_quoted(&off, &len) != YAML_OK) return g_last_err;
        return y_make_string_node(off, len, TRUE);
    }
    if (c == '"') {
        DWORD off = 0u, len = 0u;
        if (y_parse_double_quoted(&off, &len) != YAML_OK) return g_last_err;
        return y_make_string_node(off, len, TRUE);
    }
    {
        DWORD off = 0u, len = 0u;
        if (y_parse_flow_plain(&off, &len) != YAML_OK) return g_last_err;
        if (len == 0u) {
            return y_set_err(YAML_ERR_SYNTAX, "unexpected character in flow context");
        }
        return y_make_plain_scalar(off, len);
    }
}

/* ---- Block context helpers ---- */

/* True if cursor points at a block sequence indicator: '-' followed by space, tab, or EOL/EOF. */
INTERNAL BOOL y_at_seq_entry(void) {
    if (y_eof() || g_src[g_pos] != '-') return FALSE;
    if (g_pos + 1u >= g_len) return TRUE;
    {
        BYTE nxt = g_src[g_pos + 1u];
        return nxt == ' ' || nxt == '\t' || nxt == '\n' || nxt == '\r';
    }
}

/*
 * Check whether the current line (at current cursor position) contains a
 * block mapping key ':' followed by whitespace/EOL/EOF.
 * Does not modify cursor state.
 */
INTERNAL BOOL y_line_is_mapping(void) {
    DWORD p = g_pos;
    if (p >= g_len) return FALSE;
    if (y_at_seq_entry()) return FALSE;

    if (g_src[p] == '\'' || g_src[p] == '"') {
        BYTE q = g_src[p++];
        while (p < g_len) {
            if (g_src[p] == '\\' && q == '"') {
                p += 2u;
                continue;
            }
            if (g_src[p] == q) {
                if (q == '\'' && p + 1u < g_len && g_src[p + 1u] == '\'') {
                    p += 2u;
                    continue;
                }
                p++;
                break;
            }
            if (g_src[p] == '\n' || g_src[p] == '\r') return FALSE;
            p++;
        }
        while (p < g_len && (g_src[p] == ' ' || g_src[p] == '\t')) p++;
        if (p < g_len && g_src[p] == ':') {
            return (p + 1u >= g_len ||
                    y_is_space(g_src[p + 1u]) ||
                    y_is_eol_at(p + 1u));
        }
        return FALSE;
    }

    if (g_src[p] == '[' || g_src[p] == '{' || g_src[p] == '|' || g_src[p] == '>') {
        return FALSE;
    }

    while (p < g_len && g_src[p] != '\n' && g_src[p] != '\r') {
        BYTE c = g_src[p];
        if (c == ':' && (p + 1u >= g_len ||
                         y_is_space(g_src[p + 1u]) ||
                         y_is_eol_at(p + 1u))) {
            return TRUE;
        }
        if (c == '#' && p > g_pos && y_is_space(g_src[p - 1u])) {
            return FALSE;
        }
        p++;
    }
    return FALSE;
}

/* Parse a plain scalar on the current line (up to trailing comment or EOL). */
INTERNAL INT y_parse_block_plain(DWORD *out_off, DWORD *out_len, DWORD parent_indent) {
    DWORD start = g_str_used;
    while (!y_eof()) {
        BYTE c = g_src[g_pos];
        if (c == '\n' || c == '\r') break;
        if (c == '#' && g_str_used > start &&
            y_is_space(g_str_arena[g_str_used - 1u])) {
            break;
        }
        (void)y_adv();
        if (y_str_append_byte(c) != YAML_OK) return g_last_err;
    }
    while (g_str_used > start &&
           (g_str_arena[g_str_used - 1u] == ' ' ||
            g_str_arena[g_str_used - 1u] == '\t')) {
        g_str_used--;
    }
    y_skip_to_eol();
    y_skip_newline();

    /* Fold simple multi-line plain scalar continuations indented > parent_indent. */
    for (;;) {
        INT next_ind = y_peek_next_indent();
        DWORD save_pos, save_line, save_col;
        if (next_ind < 0) break;
        if ((DWORD)next_ind <= parent_indent) break;

        save_pos  = g_pos;
        save_line = g_line;
        save_col  = g_col;
        if (y_consume_indent_checked((DWORD)next_ind) != YAML_OK) return g_last_err;
        if (y_at_seq_entry() || y_line_is_mapping()) {
            g_pos  = save_pos;
            g_line = save_line;
            g_col  = save_col;
            break;
        }
        if (y_str_append_byte(' ') != YAML_OK) return g_last_err;
        while (!y_eof()) {
            BYTE c = g_src[g_pos];
            if (c == '\n' || c == '\r') break;
            if (c == '#' && g_str_used > start &&
                y_is_space(g_str_arena[g_str_used - 1u])) {
                break;
            }
            (void)y_adv();
            if (y_str_append_byte(c) != YAML_OK) return g_last_err;
        }
        while (g_str_used > start &&
               (g_str_arena[g_str_used - 1u] == ' ' ||
                g_str_arena[g_str_used - 1u] == '\t')) {
            g_str_used--;
        }
        y_skip_to_eol();
        y_skip_newline();
    }

    *out_off = start;
    *out_len = g_str_used - start;
    return YAML_OK;
}

/* Parse a plain mapping key up to ':' followed by space/tab/EOL/EOF. */
INTERNAL INT y_parse_plain_key(DWORD *out_off, DWORD *out_len) {
    DWORD start = g_str_used;
    while (!y_eof()) {
        BYTE c = g_src[g_pos];
        if (c == '\n' || c == '\r') break;
        if (c == ':' && (g_pos + 1u >= g_len ||
                         y_is_space(g_src[g_pos + 1u]) ||
                         y_is_eol_at(g_pos + 1u))) {
            break;
        }
        (void)y_adv();
        if (y_str_append_byte(c) != YAML_OK) return g_last_err;
    }
    while (g_str_used > start &&
           (g_str_arena[g_str_used - 1u] == ' ' ||
            g_str_arena[g_str_used - 1u] == '\t')) {
        g_str_used--;
    }
    *out_off = start;
    *out_len = g_str_used - start;
    return YAML_OK;
}

/* Parse a value on the same line or on subsequent indented lines. */
INTERNAL INT y_parse_value_after_key(DWORD parent_indent, BOOL is_seq_value) {
    y_skip_hws();

    /* Comment or end-of-line: value must be on subsequent lines (or null). */
    if (y_eof() || y_is_eol_at(g_pos) || g_src[g_pos] == '#') {
        INT next_ind;
        if (!y_eof() && g_src[g_pos] == '#') {
            y_skip_to_eol();
        }
        y_skip_newline();

        next_ind = y_peek_next_indent();
        if (next_ind == -1) {
            return y_make_null_node();
        }
        if (next_ind < -1) {
            return next_ind;
        }
        if ((DWORD)next_ind < parent_indent) {
            return y_make_null_node();
        }
        if ((DWORD)next_ind == parent_indent) {
            if (!is_seq_value) {
                /* Only a block sequence may align at the same indent as its parent mapping. */
                DWORD save_pos  = g_pos;
                DWORD save_line = g_line;
                DWORD save_col  = g_col;
                BOOL is_seq = FALSE;
                if (y_consume_indent_checked((DWORD)next_ind) != YAML_OK) return g_last_err;
                is_seq = y_at_seq_entry();
                g_pos  = save_pos;
                g_line = save_line;
                g_col  = save_col;
                if (!is_seq) {
                    return y_make_null_node();
                }
                return y_parse_block_node((DWORD)next_ind, TRUE);
            }
            return y_make_null_node();
        }
        return y_parse_block_node((DWORD)next_ind, TRUE);
    }

    /* Inline value on the same line. */
    {
        BYTE c = g_src[g_pos];
        if (c == '|' || c == '>') {
            INT idx = -1;
            if (y_parse_block_scalar(parent_indent, &idx) != YAML_OK) return g_last_err;
            return idx;
        }
        if (c == '[') {
            INT idx = y_parse_flow_seq();
            if (idx < 0) return idx;
            if (y_skip_trailing_comment_and_eol() != YAML_OK) return g_last_err;
            return idx;
        }
        if (c == '{') {
            INT idx = y_parse_flow_map();
            if (idx < 0) return idx;
            if (y_skip_trailing_comment_and_eol() != YAML_OK) return g_last_err;
            return idx;
        }
        if (c == '\'') {
            DWORD off = 0u, len = 0u;
            if (y_parse_single_quoted(&off, &len) != YAML_OK) return g_last_err;
            if (y_skip_trailing_comment_and_eol() != YAML_OK) return g_last_err;
            return y_make_string_node(off, len, TRUE);
        }
        if (c == '"') {
            DWORD off = 0u, len = 0u;
            if (y_parse_double_quoted(&off, &len) != YAML_OK) return g_last_err;
            if (y_skip_trailing_comment_and_eol() != YAML_OK) return g_last_err;
            return y_make_string_node(off, len, TRUE);
        }
        {
            DWORD off = 0u, len = 0u;
            if (y_parse_block_plain(&off, &len, parent_indent) != YAML_OK) return g_last_err;
            return y_make_plain_scalar(off, len);
        }
    }
}

INTERNAL INT y_parse_block_seq_at(DWORD seq_indent, BOOL already_indented) {
    INT seq_idx;
    if (g_depth >= YAML_MAX_NEST_DEPTH) {
        return y_set_err(YAML_ERR_DEPTH, "maximum nesting depth exceeded");
    }
    g_depth++;
    seq_idx = y_alloc_node(YAML_SEQ);
    if (seq_idx < 0) {
        g_depth--;
        return seq_idx;
    }

    for (;;) {
        INT next_ind;
        DWORD item_indent;
        INT item_idx;

        if (!already_indented) {
            DWORD save_pos;
            DWORD save_line;
            DWORD save_col;
            next_ind = y_peek_next_indent();
            if (next_ind == -1) break;
            if (next_ind < -1) {
                g_depth--;
                return next_ind;
            }
            if ((DWORD)next_ind < seq_indent) break;
            if ((DWORD)next_ind > seq_indent) {
                g_depth--;
                return y_set_err(YAML_ERR_INDENT, "unexpected indentation in block sequence");
            }
            save_pos  = g_pos;
            save_line = g_line;
            save_col  = g_col;
            if (y_consume_indent_checked(seq_indent) != YAML_OK) {
                g_depth--;
                return g_last_err;
            }
            if (!y_at_seq_entry()) {
                /* A sibling mapping key at the same indent ends a flush sequence. */
                g_pos  = save_pos;
                g_line = save_line;
                g_col  = save_col;
                break;
            }
        }
        already_indented = FALSE;
        (void)y_adv(); /* '-' */

        /* Measure optional spaces after '-' for compact nested block collections. */
        while (g_pos < g_len && g_src[g_pos] == ' ') {
            g_pos++;
            g_col++;
        }
        if (g_pos < g_len && g_src[g_pos] == '\t') {
            if (!y_is_eol_at(g_pos + 1u) && g_src[g_pos + 1u] != '#') {
                g_pos++;
                g_col++;
            }
        }
        item_indent = g_col;

        if (y_eof() || y_is_eol_at(g_pos) || g_src[g_pos] == '#') {
            if (!y_eof() && g_src[g_pos] == '#') {
                y_skip_to_eol();
            }
            y_skip_newline();
            next_ind = y_peek_next_indent();
            if (next_ind == -1) {
                item_idx = y_make_null_node();
            } else if (next_ind < -1) {
                g_depth--;
                return next_ind;
            } else if ((DWORD)next_ind <= seq_indent) {
                item_idx = y_make_null_node();
            } else {
                item_idx = y_parse_block_node((DWORD)next_ind, TRUE);
            }
        } else if (y_at_seq_entry()) {
            /* Compact nested sequence: "- - a" */
            item_idx = y_parse_block_seq_at(item_indent, TRUE);
        } else if (y_line_is_mapping()) {
            /* Compact nested mapping: "- key: val" */
            item_idx = y_parse_block_node(item_indent, FALSE);
        } else {
            item_idx = y_parse_value_after_key(seq_indent, TRUE);
        }

        if (item_idx < 0) {
            g_depth--;
            return item_idx;
        }
        if (y_seq_add_item((DWORD)seq_idx, (DWORD)item_idx) != YAML_OK) {
            g_depth--;
            return g_last_err;
        }
    }

    g_depth--;
    return seq_idx;
}

INTERNAL INT y_parse_block_map_at(DWORD map_indent, BOOL already_indented) {
    INT map_idx;
    if (g_depth >= YAML_MAX_NEST_DEPTH) {
        return y_set_err(YAML_ERR_DEPTH, "maximum nesting depth exceeded");
    }
    g_depth++;
    map_idx = y_alloc_node(YAML_MAP);
    if (map_idx < 0) {
        g_depth--;
        return map_idx;
    }

    for (;;) {
        DWORD key_off = 0u;
        DWORD key_len = 0u;
        INT val_idx;

        if (!already_indented) {
            INT next_ind = y_peek_next_indent();
            if (next_ind == -1) break;
            if (next_ind < -1) {
                g_depth--;
                return next_ind;
            }
            if ((DWORD)next_ind < map_indent) break;
            if ((DWORD)next_ind > map_indent) {
                g_depth--;
                return y_set_err(YAML_ERR_INDENT, "unexpected indentation in block mapping");
            }
            if (y_consume_indent_checked(map_indent) != YAML_OK) {
                g_depth--;
                return g_last_err;
            }
        }
        already_indented = FALSE;

        if (y_at_seq_entry()) {
            g_depth--;
            return y_set_err(YAML_ERR_SYNTAX, "unexpected sequence entry in block mapping");
        }
        if (!y_line_is_mapping()) {
            g_depth--;
            return y_set_err(YAML_ERR_SYNTAX, "expected mapping key ':'");
        }

        if (g_src[g_pos] == '\'') {
            if (y_parse_single_quoted(&key_off, &key_len) != YAML_OK) {
                g_depth--;
                return g_last_err;
            }
        } else if (g_src[g_pos] == '"') {
            if (y_parse_double_quoted(&key_off, &key_len) != YAML_OK) {
                g_depth--;
                return g_last_err;
            }
        } else {
            if (y_parse_plain_key(&key_off, &key_len) != YAML_OK) {
                g_depth--;
                return g_last_err;
            }
        }

        y_skip_hws();
        if (y_eof() || g_src[g_pos] != ':') {
            g_depth--;
            return y_set_err(YAML_ERR_SYNTAX, "expected ':' after mapping key");
        }
        (void)y_adv(); /* ':' */

        val_idx = y_parse_value_after_key(map_indent, FALSE);
        if (val_idx < 0) {
            g_depth--;
            return val_idx;
        }
        if (y_map_add_entry((DWORD)map_idx, key_off, key_len, (DWORD)val_idx) != YAML_OK) {
            g_depth--;
            return g_last_err;
        }
    }

    g_depth--;
    return map_idx;
}

INTERNAL INT y_parse_block_node(DWORD indent, BOOL from_line_start) {
    DWORD save_pos  = g_pos;
    DWORD save_line = g_line;
    DWORD save_col  = g_col;

    if (from_line_start) {
        if (y_consume_indent_checked(indent) != YAML_OK) return g_last_err;
    }

    if (y_at_seq_entry()) {
        g_pos  = save_pos;
        g_line = save_line;
        g_col  = save_col;
        return y_parse_block_seq_at(indent, FALSE);
    }

    if (y_line_is_mapping()) {
        return y_parse_block_map_at(indent, TRUE);
    }

    {
        BYTE c = g_src[g_pos];
        if (c == '|' || c == '>') {
            INT idx = -1;
            if (y_parse_block_scalar(indent, &idx) != YAML_OK) return g_last_err;
            return idx;
        }
        if (c == '[') {
            INT idx = y_parse_flow_seq();
            if (idx < 0) return idx;
            if (y_skip_trailing_comment_and_eol() != YAML_OK) return g_last_err;
            return idx;
        }
        if (c == '{') {
            INT idx = y_parse_flow_map();
            if (idx < 0) return idx;
            if (y_skip_trailing_comment_and_eol() != YAML_OK) return g_last_err;
            return idx;
        }
        if (c == '\'') {
            DWORD off = 0u, len = 0u;
            if (y_parse_single_quoted(&off, &len) != YAML_OK) return g_last_err;
            if (y_skip_trailing_comment_and_eol() != YAML_OK) return g_last_err;
            return y_make_string_node(off, len, TRUE);
        }
        if (c == '"') {
            DWORD off = 0u, len = 0u;
            if (y_parse_double_quoted(&off, &len) != YAML_OK) return g_last_err;
            if (y_skip_trailing_comment_and_eol() != YAML_OK) return g_last_err;
            return y_make_string_node(off, len, TRUE);
        }
        {
            DWORD off = 0u, len = 0u;
            if (y_parse_block_plain(&off, &len, indent) != YAML_OK) return g_last_err;
            return y_make_plain_scalar(off, len);
        }
    }
}

/* ---- Dotted-path lookup ---- */

INTERNAL INT y_map_find_entry(DWORD map_idx, const BYTE *key, DWORD key_len) {
    DWORD e;
    if (map_idx >= g_node_count || g_nodes[map_idx].type != YAML_MAP) {
        return YAML_ERR_TYPE;
    }
    e = g_nodes[map_idx].first_child;
    while (e != YAML_NO_INDEX) {
        if (y_bytes_eq(&g_str_arena[g_entries[e].key_off],
                       g_entries[e].key_len, key, key_len)) {
            return (INT)g_entries[e].val_idx;
        }
        e = g_entries[e].next;
    }
    return YAML_ERR_NOT_FOUND;
}

INTERNAL INT y_seq_find_item(DWORD seq_idx, DWORD index) {
    DWORD it;
    DWORD i = 0u;
    if (seq_idx >= g_node_count || g_nodes[seq_idx].type != YAML_SEQ) {
        return YAML_ERR_TYPE;
    }
    it = g_nodes[seq_idx].first_child;
    while (it != YAML_NO_INDEX) {
        if (i == index) {
            return (INT)g_seq_items[it].val_idx;
        }
        it = g_seq_items[it].next;
        i++;
    }
    return YAML_ERR_NOT_FOUND;
}

INTERNAL BOOL y_parse_u32_strict(const BYTE *s, DWORD n, DWORD *out) {
    DWORD i;
    DWORD v = 0u;
    if (n == 0u) return FALSE;
    for (i = 0u; i < n; i++) {
        DWORD d;
        if (!y_is_digit(s[i])) return FALSE;
        d = (DWORD)(s[i] - '0');
        if (v > (0xFFFFFFFFu - d) / 10u) return FALSE;
        v = v * 10u + d;
    }
    *out = v;
    return TRUE;
}

INTERNAL INT y_lookup_path_impl(const BYTE *path, DWORD path_len) {
    DWORD cur;
    DWORD i = 0u;

    if (g_root_idx < 0) {
        return YAML_ERR_NOT_FOUND;
    }
    cur = (DWORD)g_root_idx;
    if (path_len == 0u) {
        return (INT)cur;
    }

    while (i < path_len) {
        DWORD seg_len = 0u;
        BOOL is_bracket = FALSE;

        if (path[i] == '.') {
            i++;
            if (i >= path_len) return YAML_ERR_PARAM;
        }

        if (path[i] == '[') {
            is_bracket = TRUE;
            i++;
            while (i < path_len && path[i] != ']') {
                if (seg_len >= YAML_KEY_TEMP_SIZE) return YAML_ERR_PARAM;
                g_key_temp[seg_len++] = path[i++];
            }
            if (i >= path_len || path[i] != ']') return YAML_ERR_PARAM;
            i++;
        } else {
            while (i < path_len && path[i] != '.' && path[i] != '[') {
                if (seg_len >= YAML_KEY_TEMP_SIZE) return YAML_ERR_PARAM;
                g_key_temp[seg_len++] = path[i++];
            }
        }

        if (seg_len == 0u) return YAML_ERR_PARAM;

        if (g_nodes[cur].type == YAML_SEQ) {
            DWORD idx = 0u;
            INT next;
            if (!y_parse_u32_strict(g_key_temp, seg_len, &idx)) {
                return YAML_ERR_TYPE;
            }
            next = y_seq_find_item(cur, idx);
            if (next < 0) return next;
            cur = (DWORD)next;
        } else if (g_nodes[cur].type == YAML_MAP && !is_bracket) {
            INT next = y_map_find_entry(cur, g_key_temp, seg_len);
            if (next < 0) return next;
            cur = (DWORD)next;
        } else {
            return YAML_ERR_TYPE;
        }
    }

    return (INT)cur;
}

/* ---- Exported API ---- */

WASM_EXPORT BYTE *yaml_input_buf(void) {
    return g_input_buf;
}

WASM_EXPORT DWORD yaml_input_cap(void) {
    return YAML_INPUT_BUF_SIZE;
}

WASM_EXPORT BYTE *yaml_path_buf(void) {
    return g_path_buf;
}

WASM_EXPORT DWORD yaml_path_cap(void) {
    return YAML_PATH_BUF_SIZE;
}

WASM_EXPORT BYTE *yaml_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD yaml_out_cap(void) {
    return YAML_OUT_BUF_SIZE;
}

WASM_EXPORT const BYTE *yaml_err_msg(void) {
    return g_err_msg;
}

WASM_EXPORT DWORD yaml_err_len(void) {
    return g_err_len;
}

WASM_EXPORT DWORD yaml_err_line(void) {
    return g_err_line;
}

WASM_EXPORT DWORD yaml_err_col(void) {
    return g_err_col;
}

WASM_EXPORT const BYTE *yaml_str_arena(void) {
    return g_str_arena;
}

WASM_EXPORT void yaml_reset(void) {
    g_node_count     = 0u;
    g_entry_count    = 0u;
    g_seq_item_count = 0u;
    g_str_used       = 0u;
    g_root_idx       = -1;
    g_has_doc_start  = FALSE;
    g_has_doc_end    = FALSE;
    g_last_err       = YAML_OK;
    g_err_len        = 0u;
    g_err_line       = 1u;
    g_err_col        = 0u;
    g_err_msg[0]     = 0u;
    g_src            = g_input_buf;
    g_len            = 0u;
    g_pos            = 0u;
    g_line           = 1u;
    g_col            = 0u;
    g_depth          = 0u;
    g_doc_ended      = FALSE;
}

WASM_EXPORT INT yaml_parse(DWORD len) {
    INT root;
    INT first_ind;

    yaml_reset();
    if (len > YAML_INPUT_BUF_SIZE) {
        return y_set_err(YAML_ERR_PARAM, "input exceeds buffer capacity");
    }

    g_src = g_input_buf;
    g_len = len;

    /* Skip UTF-8 BOM if present. */
    if (g_len >= 3u &&
        g_src[0] == 0xEFu && g_src[1] == 0xBBu && g_src[2] == 0xBFu) {
        g_pos = 3u;
    }

    /* Skip leading blank lines, comments, and directives before "---". */
    for (;;) {
        DWORD save_pos  = g_pos;
        DWORD save_line = g_line;
        DWORD save_col  = g_col;
        DWORD sp = 0u;
        BOOL saw_tab = FALSE;

        while (g_pos < g_len && (g_src[g_pos] == ' ' || g_src[g_pos] == '\t')) {
            if (g_src[g_pos] == '\t') saw_tab = TRUE;
            sp++;
            g_pos++;
            g_col++;
        }
        if (y_eof()) {
            g_root_idx = y_make_null_node();
            return (g_root_idx < 0) ? g_root_idx : YAML_OK;
        }
        if (y_is_eol_at(g_pos)) {
            y_skip_newline();
            continue;
        }
        if (g_src[g_pos] == '#' || (sp == 0u && g_src[g_pos] == '%')) {
            y_skip_to_eol();
            y_skip_newline();
            continue;
        }
        if (sp == 0u && y_at_doc_marker('-')) {
            g_has_doc_start = TRUE;
            g_pos += 3u;
            g_col += 3u;
            y_skip_hws();
            if (!y_eof() && !y_is_eol_at(g_pos) && g_src[g_pos] != '#') {
                /* Inline root value right after "--- ". */
                root = y_parse_value_after_key(0u, TRUE);
                if (root < 0) return root;
                g_root_idx = root;
                goto check_trailing;
            }
            if (!y_eof() && g_src[g_pos] == '#') {
                y_skip_to_eol();
            }
            y_skip_newline();
            break;
        }
        if (sp == 0u && y_at_doc_marker('.')) {
            g_has_doc_end = TRUE;
            g_doc_ended = TRUE;
            g_root_idx = y_make_null_node();
            return (g_root_idx < 0) ? g_root_idx : YAML_OK;
        }
        if (saw_tab) {
            return y_set_err(YAML_ERR_TAB_INDENT, "tab character used for indentation");
        }
        g_pos  = save_pos;
        g_line = save_line;
        g_col  = save_col;
        break;
    }

    first_ind = y_peek_next_indent();
    if (first_ind == -1) {
        g_root_idx = y_make_null_node();
        return (g_root_idx < 0) ? g_root_idx : YAML_OK;
    }
    if (first_ind < -1) {
        return first_ind;
    }

    root = y_parse_block_node((DWORD)first_ind, TRUE);
    if (root < 0) {
        return root;
    }
    g_root_idx = root;

check_trailing:
    if (!g_doc_ended) {
        INT next_ind = y_peek_next_indent();
        if (next_ind < -1) {
            return next_ind;
        }
        if (next_ind >= 0 && !g_doc_ended) {
            return y_set_err(YAML_ERR_TRAILING, "unexpected trailing content after document");
        }
    }
    return YAML_OK;
}

WASM_EXPORT INT yaml_parse_buf(void) {
    return yaml_parse(y_cstr_len(g_input_buf, YAML_INPUT_BUF_SIZE));
}

WASM_EXPORT INT yaml_validate(DWORD len) {
    return yaml_parse(len);
}

WASM_EXPORT DWORD yaml_node_count(void) {
    return g_node_count;
}

WASM_EXPORT INT yaml_root_node(void) {
    return g_root_idx;
}

WASM_EXPORT BOOL yaml_has_doc_start(void) {
    return g_has_doc_start;
}

WASM_EXPORT BOOL yaml_has_doc_end(void) {
    return g_has_doc_end;
}

WASM_EXPORT INT yaml_last_error(void) {
    return g_last_err;
}

WASM_EXPORT INT yaml_lookup_path(DWORD path_len) {
    if (path_len > YAML_PATH_BUF_SIZE) {
        return YAML_ERR_PARAM;
    }
    return y_lookup_path_impl(g_path_buf, path_len);
}

WASM_EXPORT INT yaml_lookup_path_cstr(void) {
    return y_lookup_path_impl(g_path_buf, y_cstr_len(g_path_buf, YAML_PATH_BUF_SIZE));
}

WASM_EXPORT INT yaml_lookup_type(DWORD path_len) {
    INT idx = yaml_lookup_path(path_len);
    if (idx < 0) return idx;
    return (INT)g_nodes[idx].type;
}

WASM_EXPORT INT yaml_node_copy_str(DWORD idx) {
    DWORD n;
    if (idx >= g_node_count) return YAML_ERR_PARAM;
    n = g_nodes[idx].str_len;
    if (n >= YAML_OUT_BUF_SIZE) n = YAML_OUT_BUF_SIZE - 1u;
    y_memcpy(g_out_buf, &g_str_arena[g_nodes[idx].str_off], n);
    g_out_buf[n] = 0u;
    return (INT)n;
}

WASM_EXPORT INT yaml_lookup_string(DWORD path_len) {
    INT idx = yaml_lookup_path(path_len);
    if (idx < 0) return idx;
    return yaml_node_copy_str((DWORD)idx);
}

WASM_EXPORT INT yaml_lookup_bool(DWORD path_len) {
    INT idx = yaml_lookup_path(path_len);
    if (idx < 0) return idx;
    if (g_nodes[idx].type != YAML_BOOL) return YAML_ERR_TYPE;
    return g_nodes[idx].bool_val ? 1 : 0;
}

WASM_EXPORT DWORD yaml_lookup_int_lo(DWORD path_len) {
    INT idx = yaml_lookup_path(path_len);
    if (idx < 0 || g_nodes[idx].type != YAML_INT) return 0u;
    return (DWORD)((uint64_t)g_nodes[idx].int_val & 0xFFFFFFFFu);
}

WASM_EXPORT INT yaml_lookup_int_hi(DWORD path_len) {
    INT idx = yaml_lookup_path(path_len);
    if (idx < 0 || g_nodes[idx].type != YAML_INT) return 0;
    return (INT)(((uint64_t)g_nodes[idx].int_val >> 32) & 0xFFFFFFFFu);
}

WASM_EXPORT double yaml_lookup_float(DWORD path_len) {
    INT idx = yaml_lookup_path(path_len);
    if (idx < 0) return 0.0;
    if (g_nodes[idx].type == YAML_FLOAT) return g_nodes[idx].float_val;
    if (g_nodes[idx].type == YAML_INT) return (double)g_nodes[idx].int_val;
    return 0.0;
}

WASM_EXPORT DWORD yaml_node_type(DWORD idx) {
    if (idx >= g_node_count) return YAML_NONE;
    return g_nodes[idx].type;
}

WASM_EXPORT DWORD yaml_node_subtype(DWORD idx) {
    if (idx >= g_node_count) return 0u;
    return g_nodes[idx].subtype;
}

WASM_EXPORT INT yaml_node_bool(DWORD idx) {
    if (idx >= g_node_count || g_nodes[idx].type != YAML_BOOL) return YAML_ERR_TYPE;
    return g_nodes[idx].bool_val ? 1 : 0;
}

WASM_EXPORT DWORD yaml_node_int_lo(DWORD idx) {
    if (idx >= g_node_count || g_nodes[idx].type != YAML_INT) return 0u;
    return (DWORD)((uint64_t)g_nodes[idx].int_val & 0xFFFFFFFFu);
}

WASM_EXPORT INT yaml_node_int_hi(DWORD idx) {
    if (idx >= g_node_count || g_nodes[idx].type != YAML_INT) return 0;
    return (INT)(((uint64_t)g_nodes[idx].int_val >> 32) & 0xFFFFFFFFu);
}

WASM_EXPORT double yaml_node_float(DWORD idx) {
    if (idx >= g_node_count) return 0.0;
    if (g_nodes[idx].type == YAML_FLOAT) return g_nodes[idx].float_val;
    if (g_nodes[idx].type == YAML_INT) return (double)g_nodes[idx].int_val;
    return 0.0;
}

WASM_EXPORT DWORD yaml_node_str_off(DWORD idx) {
    if (idx >= g_node_count) return 0u;
    return g_nodes[idx].str_off;
}

WASM_EXPORT DWORD yaml_node_str_len(DWORD idx) {
    if (idx >= g_node_count) return 0u;
    return g_nodes[idx].str_len;
}

WASM_EXPORT DWORD yaml_node_child_count(DWORD idx) {
    if (idx >= g_node_count) return 0u;
    return g_nodes[idx].child_count;
}

WASM_EXPORT DWORD yaml_node_line(DWORD idx) {
    if (idx >= g_node_count) return 0u;
    return g_nodes[idx].line;
}

WASM_EXPORT BOOL yaml_node_quoted(DWORD idx) {
    if (idx >= g_node_count) return FALSE;
    return g_nodes[idx].quoted;
}

WASM_EXPORT INT yaml_map_get(DWORD map_idx, DWORD key_len) {
    if (key_len > YAML_PATH_BUF_SIZE) return YAML_ERR_PARAM;
    return y_map_find_entry(map_idx, g_path_buf, key_len);
}

WASM_EXPORT DWORD yaml_map_entry_key_off(DWORD map_idx, DWORD entry_i) {
    DWORD e, i = 0u;
    if (map_idx >= g_node_count || g_nodes[map_idx].type != YAML_MAP) return 0u;
    e = g_nodes[map_idx].first_child;
    while (e != YAML_NO_INDEX) {
        if (i == entry_i) return g_entries[e].key_off;
        e = g_entries[e].next;
        i++;
    }
    return 0u;
}

WASM_EXPORT DWORD yaml_map_entry_key_len(DWORD map_idx, DWORD entry_i) {
    DWORD e, i = 0u;
    if (map_idx >= g_node_count || g_nodes[map_idx].type != YAML_MAP) return 0u;
    e = g_nodes[map_idx].first_child;
    while (e != YAML_NO_INDEX) {
        if (i == entry_i) return g_entries[e].key_len;
        e = g_entries[e].next;
        i++;
    }
    return 0u;
}

WASM_EXPORT INT yaml_map_entry_val_idx(DWORD map_idx, DWORD entry_i) {
    DWORD e, i = 0u;
    if (map_idx >= g_node_count || g_nodes[map_idx].type != YAML_MAP) return YAML_ERR_TYPE;
    e = g_nodes[map_idx].first_child;
    while (e != YAML_NO_INDEX) {
        if (i == entry_i) return (INT)g_entries[e].val_idx;
        e = g_entries[e].next;
        i++;
    }
    return YAML_ERR_NOT_FOUND;
}

WASM_EXPORT INT yaml_seq_get(DWORD seq_idx, DWORD item_i) {
    return y_seq_find_item(seq_idx, item_i);
}
