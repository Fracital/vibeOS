/*
 * Standalone TOML v1.0.0 parser, validator, and dotted-path key lookup core
 * for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - TOML v1.0.0 Specification (https://toml.io/en/v1.0.0):
 *     comments, bare/quoted/dotted keys, basic strings with \b \t \n \f \r
 *     \" \\ \uXXXX \UXXXXXXXX escapes, literal strings, multiline basic and
 *     multiline literal strings, decimal/hex/oct/bin 64-bit signed integers
 *     with single underscores (no leading zeros), IEEE-754 floats with
 *     fractional/exponent parts and inf/nan, booleans, RFC 3339 datetimes
 *     (offset date-time, local date-time, local date, local time), inline
 *     arrays, inline tables, [table] headers, [[array.of.tables]] headers,
 *     and duplicate-key / table-redefinition rejection.
 *   - RFC 3339 date/time syntax and Gregorian calendar leap-year validation.
 *   - RFC 3629 UTF-8 encoding/validation and Unicode scalar value range
 *     checks (excluding UTF-16 surrogates U+D800..U+DFFF and > U+10FFFF).
 *
 * Build constraints:
 *   - Static pools only, zero malloc, zero imports, zero warnings under
 *     -Wall -Wextra -Werror.
 *   - All 8-bit character/byte ABI parameters use BYTE (uint8_t).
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

/* ---- Node types ---- */

#define TOML_NONE      0u
#define TOML_STRING    1u
#define TOML_INT       2u
#define TOML_FLOAT     3u
#define TOML_BOOL      4u
#define TOML_DATETIME  5u
#define TOML_ARRAY     6u
#define TOML_TABLE     7u

/* ---- Datetime subtypes ---- */

#define TOML_DT_NONE             0u
#define TOML_DT_OFFSET_DATETIME  1u
#define TOML_DT_LOCAL_DATETIME   2u
#define TOML_DT_LOCAL_DATE       3u
#define TOML_DT_LOCAL_TIME       4u

/* ---- Float kinds ---- */

#define TOML_FLOAT_NORMAL  0u
#define TOML_FLOAT_INF     1u
#define TOML_FLOAT_NEG_INF 2u
#define TOML_FLOAT_NAN     3u

/* ---- Table origin flags ---- */

#define TBL_ROOT      0u
#define TBL_EXPLICIT  1u
#define TBL_IMPLICIT  2u
#define TBL_INLINE    3u
#define TBL_DOTTED    4u
#define TBL_AOT_ELEM  5u

/* ---- Status / error codes ---- */

#define TOML_OK                 0
#define TOML_ERR_PARAM          (-1)
#define TOML_ERR_SYNTAX         (-2)
#define TOML_ERR_CONTROL_CHAR   (-3)
#define TOML_ERR_ESCAPE         (-4)
#define TOML_ERR_UNICODE        (-5)
#define TOML_ERR_UNTERM_STR     (-6)
#define TOML_ERR_NUMBER         (-7)
#define TOML_ERR_OVERFLOW       (-8)
#define TOML_ERR_DATETIME       (-9)
#define TOML_ERR_DUPLICATE_KEY  (-10)
#define TOML_ERR_REDEFINE       (-11)
#define TOML_ERR_INLINE_TABLE   (-12)
#define TOML_ERR_TRAILING       (-13)
#define TOML_ERR_UTF8           (-14)
#define TOML_ERR_CAPACITY       (-15)
#define TOML_ERR_DEPTH          (-16)
#define TOML_ERR_NOT_FOUND      (-17)
#define TOML_ERR_TYPE           (-18)

/* ---- Static pool capacities ---- */

#define TOML_MAX_NODES         4096u
#define TOML_MAX_ENTRIES       4096u
#define TOML_MAX_ARRAY_ITEMS   4096u
#define TOML_STR_ARENA_SIZE    131072u
#define TOML_MAX_PATH_PARTS    32u
#define TOML_MAX_NEST_DEPTH    32u
#define TOML_INPUT_BUF_SIZE    131072u
#define TOML_OUT_BUF_SIZE      16384u
#define TOML_PATH_BUF_SIZE     1024u
#define TOML_ERR_MSG_SIZE      128u
#define TOML_TEMP_KEY_SIZE     4096u
#define TOML_KEY_PART_CAP      256u

/* ---- Data structures ---- */

typedef struct {
    DWORD type;
    DWORD subtype;     /* TOML_DT_* for datetime, TOML_FLOAT_* for float */
    DWORD str_off;     /* Offset in g_str_arena for string/datetime text */
    DWORD str_len;     /* Byte length in g_str_arena */
    DWORD first_child; /* Head index into g_entries (table) or g_arr_items (array) */
    DWORD last_child;  /* Tail index into g_entries or g_arr_items */
    DWORD child_count;
    BYTE  tbl_kind;    /* TBL_* for TOML_TABLE */
    BYTE  is_aot;      /* 1 for [[array.of.tables]] array node */
    BYTE  bool_val;    /* 0 or 1 for TOML_BOOL */
    BYTE  defined_in_scope; /* For TBL_DOTTED scoping within current section */
    int64_t int_val;
    double  float_val;
} TomlNode;

typedef struct {
    DWORD key_off;
    DWORD key_len;
    DWORD node_id;
    DWORD next; /* UINT32_MAX if none */
} TomlEntry;

typedef struct {
    DWORD node_id;
    DWORD next; /* UINT32_MAX if none */
} TomlArrItem;

typedef struct {
    DWORD off;
    DWORD len;
} KeySlice;

typedef struct {
    DWORD   type;
    DWORD   subtype;
    DWORD   str_len;
    DWORD   child_count;
    int64_t int_val;
    double  float_val;
    DWORD   bool_val;
    DWORD   str_off;
} TomlNodeInfo;

/* ---- Parser state ---- */

typedef struct {
    const BYTE *src;
    DWORD len;
    DWORD pos;
    DWORD line;
    DWORD col;
    DWORD cur_table;
    DWORD depth;
    INT   err_code;
    DWORD err_line;
    DWORD err_col;
    DWORD err_pos;
    BYTE  err_msg[TOML_ERR_MSG_SIZE];
    DWORD err_msg_len;
} Parser;

/* ---- Static pools ---- */

static TomlNode    g_nodes[TOML_MAX_NODES];
static DWORD       g_node_count;

static TomlEntry   g_entries[TOML_MAX_ENTRIES];
static DWORD       g_entry_count;

static TomlArrItem g_arr_items[TOML_MAX_ARRAY_ITEMS];
static DWORD       g_arr_item_count;

static BYTE        g_str_arena[TOML_STR_ARENA_SIZE];
static DWORD       g_str_used;

static Parser      g_parser;

/* Static I/O scratch buffers exposed for convenient JS interop. */
static BYTE        g_input_buf[TOML_INPUT_BUF_SIZE];
static BYTE        g_out_buf[TOML_OUT_BUF_SIZE];
static BYTE        g_path_buf[TOML_PATH_BUF_SIZE];

/* Scratch arrays kept static to avoid wasm32 stack pressure. */
static KeySlice    g_hdr_parts[TOML_MAX_PATH_PARTS];
static KeySlice    g_key_parts[TOML_MAX_PATH_PARTS];
static KeySlice    g_inline_key_parts[TOML_MAX_NEST_DEPTH][TOML_MAX_PATH_PARTS];
static BYTE        g_key_buf[TOML_TEMP_KEY_SIZE];
static BYTE        g_inline_key_buf[TOML_MAX_NEST_DEPTH][TOML_KEY_PART_CAP * 2u];
static DWORD       g_dotted_scope[TOML_MAX_NODES];
static DWORD       g_dotted_scope_count;

#define INVALID_IDX 0xFFFFFFFFu

/* ---- Minimal freestanding helpers (no libc imports) ---- */

INTERNAL void copy_bytes(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL BOOL bytes_eq(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) return FALSE;
    for (i = 0; i < alen; i++) {
        if (a[i] != b[i]) return FALSE;
    }
    return TRUE;
}

INTERNAL DWORD cstr_len(const char *s) {
    DWORD n = 0;
    while (s[n] != '\0') n++;
    return n;
}

INTERNAL void set_err(Parser *p, INT code, const char *msg) {
    DWORD n;
    if (p->err_code != TOML_OK) return;
    p->err_code = code;
    p->err_line = p->line;
    p->err_col = p->col;
    p->err_pos = p->pos;
    n = cstr_len(msg);
    if (n >= TOML_ERR_MSG_SIZE) n = TOML_ERR_MSG_SIZE - 1u;
    copy_bytes(p->err_msg, (const BYTE *)msg, n);
    p->err_msg[n] = 0;
    p->err_msg_len = n;
}

INTERNAL BOOL is_ws(BYTE c) {
    return (c == ' ' || c == '\t');
}

INTERNAL BOOL is_digit(BYTE c) {
    return (c >= '0' && c <= '9');
}

INTERNAL BOOL is_hex(BYTE c) {
    return (c >= '0' && c <= '9') ||
           (c >= 'a' && c <= 'f') ||
           (c >= 'A' && c <= 'F');
}

INTERNAL BOOL is_oct(BYTE c) {
    return (c >= '0' && c <= '7');
}

INTERNAL BOOL is_bin(BYTE c) {
    return (c == '0' || c == '1');
}

INTERNAL BOOL is_bare_key_char(BYTE c) {
    return (c >= 'A' && c <= 'Z') ||
           (c >= 'a' && c <= 'z') ||
           (c >= '0' && c <= '9') ||
           (c == '_') || (c == '-');
}

INTERNAL DWORD hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (DWORD)(c - '0');
    if (c >= 'a' && c <= 'f') return (DWORD)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (DWORD)(c - 'A' + 10);
    return 0;
}

/* ---- UTF-8 validation & encoding ---- */

INTERNAL BOOL validate_utf8(Parser *p, const BYTE *src, DWORD len) {
    DWORD i = 0;
    while (i < len) {
        BYTE b0 = src[i];
        if (b0 < 0x80u) {
            i++;
        } else if ((b0 & 0xE0u) == 0xC0u) {
            if (i + 1u >= len) { set_err(p, TOML_ERR_UTF8, "truncated utf-8"); return FALSE; }
            BYTE b1 = src[i + 1u];
            if ((b1 & 0xC0u) != 0x80u) { set_err(p, TOML_ERR_UTF8, "invalid utf-8 continuation"); return FALSE; }
            DWORD cp = ((DWORD)(b0 & 0x1Fu) << 6) | (DWORD)(b1 & 0x3Fu);
            if (cp < 0x80u) { set_err(p, TOML_ERR_UTF8, "overlong utf-8"); return FALSE; }
            i += 2u;
        } else if ((b0 & 0xF0u) == 0xE0u) {
            if (i + 2u >= len) { set_err(p, TOML_ERR_UTF8, "truncated utf-8"); return FALSE; }
            BYTE b1 = src[i + 1u];
            BYTE b2 = src[i + 2u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
                set_err(p, TOML_ERR_UTF8, "invalid utf-8 continuation");
                return FALSE;
            }
            DWORD cp = ((DWORD)(b0 & 0x0Fu) << 12) |
                       ((DWORD)(b1 & 0x3Fu) << 6) |
                       (DWORD)(b2 & 0x3Fu);
            if (cp < 0x800u || (cp >= 0xD800u && cp <= 0xDFFFu)) {
                set_err(p, TOML_ERR_UTF8, "invalid utf-8 scalar");
                return FALSE;
            }
            i += 3u;
        } else if ((b0 & 0xF8u) == 0xF0u) {
            if (i + 3u >= len) { set_err(p, TOML_ERR_UTF8, "truncated utf-8"); return FALSE; }
            BYTE b1 = src[i + 1u];
            BYTE b2 = src[i + 2u];
            BYTE b3 = src[i + 3u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
                set_err(p, TOML_ERR_UTF8, "invalid utf-8 continuation");
                return FALSE;
            }
            DWORD cp = ((DWORD)(b0 & 0x07u) << 18) |
                       ((DWORD)(b1 & 0x3Fu) << 12) |
                       ((DWORD)(b2 & 0x3Fu) << 6) |
                       (DWORD)(b3 & 0x3Fu);
            if (cp < 0x10000u || cp > 0x10FFFFu) {
                set_err(p, TOML_ERR_UTF8, "utf-8 out of range");
                return FALSE;
            }
            i += 4u;
        } else {
            set_err(p, TOML_ERR_UTF8, "invalid utf-8 lead byte");
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL BOOL append_arena_byte(Parser *p, BYTE b) {
    if (g_str_used >= TOML_STR_ARENA_SIZE) {
        set_err(p, TOML_ERR_CAPACITY, "string arena full");
        return FALSE;
    }
    g_str_arena[g_str_used++] = b;
    return TRUE;
}

INTERNAL BOOL append_arena_bytes(Parser *p, const BYTE *src, DWORD n) {
    if (n > TOML_STR_ARENA_SIZE - g_str_used) {
        set_err(p, TOML_ERR_CAPACITY, "string arena full");
        return FALSE;
    }
    copy_bytes(g_str_arena + g_str_used, src, n);
    g_str_used += n;
    return TRUE;
}

INTERNAL BOOL append_utf8_cp(Parser *p, DWORD cp) {
    if (cp > 0x10FFFFu || (cp >= 0xD800u && cp <= 0xDFFFu)) {
        set_err(p, TOML_ERR_UNICODE, "invalid unicode scalar value");
        return FALSE;
    }
    if (cp < 0x80u) {
        return append_arena_byte(p, (BYTE)cp);
    } else if (cp < 0x800u) {
        BYTE out[2];
        out[0] = (BYTE)(0xC0u | (cp >> 6));
        out[1] = (BYTE)(0x80u | (cp & 0x3Fu));
        return append_arena_bytes(p, out, 2u);
    } else if (cp < 0x10000u) {
        BYTE out[3];
        out[0] = (BYTE)(0xE0u | (cp >> 12));
        out[1] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[2] = (BYTE)(0x80u | (cp & 0x3Fu));
        return append_arena_bytes(p, out, 3u);
    } else {
        BYTE out[4];
        out[0] = (BYTE)(0xF0u | (cp >> 18));
        out[1] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        out[2] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[3] = (BYTE)(0x80u | (cp & 0x3Fu));
        return append_arena_bytes(p, out, 4u);
    }
}

INTERNAL DWORD alloc_node(Parser *p, DWORD type) {
    DWORD id;
    TomlNode *nd;
    if (g_node_count >= TOML_MAX_NODES) {
        set_err(p, TOML_ERR_CAPACITY, "node pool full");
        return INVALID_IDX;
    }
    id = g_node_count++;
    nd = &g_nodes[id];
    nd->type = type;
    nd->subtype = 0u;
    nd->str_off = 0u;
    nd->str_len = 0u;
    nd->first_child = INVALID_IDX;
    nd->last_child = INVALID_IDX;
    nd->child_count = 0u;
    nd->tbl_kind = 0u;
    nd->is_aot = 0u;
    nd->bool_val = 0u;
    nd->defined_in_scope = 0u;
    nd->int_val = 0;
    nd->float_val = 0.0;
    return id;
}

INTERNAL DWORD table_find(DWORD table_id, const BYTE *key, DWORD key_len) {
    TomlNode *tbl = &g_nodes[table_id];
    DWORD e = tbl->first_child;
    while (e != INVALID_IDX) {
        TomlEntry *ent = &g_entries[e];
        if (bytes_eq(g_str_arena + ent->key_off, ent->key_len, key, key_len)) {
            return ent->node_id;
        }
        e = ent->next;
    }
    return INVALID_IDX;
}

INTERNAL BOOL table_insert(Parser *p, DWORD table_id, const BYTE *key, DWORD key_len, DWORD node_id) {
    TomlNode *tbl;
    DWORD k_off;
    DWORD e_id;
    TomlEntry *ent;

    if (table_find(table_id, key, key_len) != INVALID_IDX) {
        set_err(p, TOML_ERR_DUPLICATE_KEY, "duplicate key");
        return FALSE;
    }
    if (g_entry_count >= TOML_MAX_ENTRIES) {
        set_err(p, TOML_ERR_CAPACITY, "entry pool full");
        return FALSE;
    }
    k_off = g_str_used;
    if (!append_arena_bytes(p, key, key_len)) return FALSE;

    e_id = g_entry_count++;
    ent = &g_entries[e_id];
    ent->key_off = k_off;
    ent->key_len = key_len;
    ent->node_id = node_id;
    ent->next = INVALID_IDX;

    tbl = &g_nodes[table_id];
    if (tbl->last_child == INVALID_IDX) {
        tbl->first_child = e_id;
        tbl->last_child = e_id;
    } else {
        g_entries[tbl->last_child].next = e_id;
        tbl->last_child = e_id;
    }
    tbl->child_count++;
    return TRUE;
}

INTERNAL BOOL array_push(Parser *p, DWORD arr_id, DWORD node_id) {
    TomlNode *arr;
    DWORD i_id;
    TomlArrItem *item;
    if (g_arr_item_count >= TOML_MAX_ARRAY_ITEMS) {
        set_err(p, TOML_ERR_CAPACITY, "array item pool full");
        return FALSE;
    }
    i_id = g_arr_item_count++;
    item = &g_arr_items[i_id];
    item->node_id = node_id;
    item->next = INVALID_IDX;

    arr = &g_nodes[arr_id];
    if (arr->last_child == INVALID_IDX) {
        arr->first_child = i_id;
        arr->last_child = i_id;
    } else {
        g_arr_items[arr->last_child].next = i_id;
        arr->last_child = i_id;
    }
    arr->child_count++;
    return TRUE;
}

INTERNAL DWORD array_last(DWORD arr_id) {
    TomlNode *arr = &g_nodes[arr_id];
    if (arr->last_child == INVALID_IDX) return INVALID_IDX;
    return g_arr_items[arr->last_child].node_id;
}

INTERNAL void clear_dotted_scope(void) {
    DWORD i;
    for (i = 0; i < g_dotted_scope_count; i++) {
        g_nodes[g_dotted_scope[i]].defined_in_scope = 0u;
    }
    g_dotted_scope_count = 0u;
}

INTERNAL void mark_dotted_scope(DWORD tbl_id) {
    if (!g_nodes[tbl_id].defined_in_scope && g_dotted_scope_count < TOML_MAX_NODES) {
        g_nodes[tbl_id].defined_in_scope = 1u;
        g_dotted_scope[g_dotted_scope_count++] = tbl_id;
    }
}

/* ---- Cursor movement ---- */

INTERNAL BOOL at_eof(const Parser *p) {
    return p->pos >= p->len;
}

INTERNAL BYTE peek(const Parser *p) {
    if (p->pos >= p->len) return 0;
    return p->src[p->pos];
}

INTERNAL BYTE peek_at(const Parser *p, DWORD offset) {
    if (p->pos + offset >= p->len) return 0;
    return p->src[p->pos + offset];
}

INTERNAL void advance(Parser *p) {
    BYTE c;
    if (p->pos >= p->len) return;
    c = p->src[p->pos++];
    if (c == '\n') {
        p->line++;
        p->col = 1u;
    } else {
        p->col++;
    }
}

INTERNAL void skip_ws(Parser *p) {
    while (!at_eof(p) && is_ws(peek(p))) {
        advance(p);
    }
}

INTERNAL BOOL consume_newline(Parser *p) {
    if (at_eof(p)) return FALSE;
    if (peek(p) == '\r') {
        if (peek_at(p, 1u) != '\n') {
            set_err(p, TOML_ERR_CONTROL_CHAR, "bare CR not allowed");
            return FALSE;
        }
        advance(p);
        advance(p);
        return TRUE;
    }
    if (peek(p) == '\n') {
        advance(p);
        return TRUE;
    }
    return FALSE;
}

INTERNAL BOOL skip_comment(Parser *p) {
    if (peek(p) != '#') return TRUE;
    advance(p);
    while (!at_eof(p)) {
        BYTE c = peek(p);
        if (c == '\n') break;
        if (c == '\r') {
            if (peek_at(p, 1u) != '\n') {
                set_err(p, TOML_ERR_CONTROL_CHAR, "bare CR in comment");
                return FALSE;
            }
            break;
        }
        if ((c <= 0x08u) || (c >= 0x0Au && c <= 0x1Fu) || c == 0x7Fu) {
            set_err(p, TOML_ERR_CONTROL_CHAR, "control character in comment");
            return FALSE;
        }
        advance(p);
    }
    return TRUE;
}

INTERNAL BOOL skip_ws_comment_nl(Parser *p) {
    for (;;) {
        skip_ws(p);
        if (peek(p) == '#') {
            if (!skip_comment(p)) return FALSE;
        }
        if (consume_newline(p)) {
            continue;
        }
        if (p->err_code != TOML_OK) return FALSE;
        break;
    }
    return TRUE;
}

INTERNAL BOOL skip_line_end_or_eof(Parser *p) {
    skip_ws(p);
    if (peek(p) == '#') {
        if (!skip_comment(p)) return FALSE;
    }
    if (at_eof(p)) return TRUE;
    if (consume_newline(p)) return TRUE;
    if (p->err_code == TOML_OK) {
        set_err(p, TOML_ERR_TRAILING, "unexpected trailing content");
    }
    return FALSE;
}

/* ---- String parsing ---- */

INTERNAL BOOL parse_unicode_escape(Parser *p, DWORD digits) {
    DWORD i;
    DWORD cp = 0u;
    for (i = 0; i < digits; i++) {
        if (at_eof(p) || !is_hex(peek(p))) {
            set_err(p, TOML_ERR_UNICODE, "invalid unicode escape hex digit");
            return FALSE;
        }
        cp = (cp << 4) | hex_val(peek(p));
        advance(p);
    }
    return append_utf8_cp(p, cp);
}

INTERNAL BOOL parse_escape(Parser *p) {
    BYTE c;
    if (at_eof(p)) {
        set_err(p, TOML_ERR_ESCAPE, "unterminated escape");
        return FALSE;
    }
    c = peek(p);
    advance(p);
    switch (c) {
    case 'b':  return append_arena_byte(p, 0x08u);
    case 't':  return append_arena_byte(p, 0x09u);
    case 'n':  return append_arena_byte(p, 0x0Au);
    case 'f':  return append_arena_byte(p, 0x0Cu);
    case 'r':  return append_arena_byte(p, 0x0Du);
    case '"':  return append_arena_byte(p, '"');
    case '\\': return append_arena_byte(p, '\\');
    case 'u':  return parse_unicode_escape(p, 4u);
    case 'U':  return parse_unicode_escape(p, 8u);
    default:
        set_err(p, TOML_ERR_ESCAPE, "invalid escape sequence");
        return FALSE;
    }
}

INTERNAL BOOL is_illegal_basic_char(BYTE c) {
    return (c <= 0x08u) || (c >= 0x0Au && c <= 0x1Fu) || c == 0x7Fu;
}

INTERNAL BOOL parse_basic_string_to_arena(Parser *p, DWORD *out_off, DWORD *out_len) {
    DWORD start = g_str_used;
    if (peek(p) != '"') {
        set_err(p, TOML_ERR_SYNTAX, "expected double quote");
        return FALSE;
    }
    advance(p);
    while (!at_eof(p)) {
        BYTE c = peek(p);
        if (c == '"') {
            advance(p);
            *out_off = start;
            *out_len = g_str_used - start;
            return TRUE;
        }
        if (c == '\\') {
            advance(p);
            if (!parse_escape(p)) return FALSE;
            continue;
        }
        if (is_illegal_basic_char(c)) {
            set_err(p, TOML_ERR_CONTROL_CHAR, "illegal character in basic string");
            return FALSE;
        }
        if (!append_arena_byte(p, c)) return FALSE;
        advance(p);
    }
    set_err(p, TOML_ERR_UNTERM_STR, "unterminated basic string");
    return FALSE;
}

INTERNAL BOOL parse_literal_string_to_arena(Parser *p, DWORD *out_off, DWORD *out_len) {
    DWORD start = g_str_used;
    if (peek(p) != '\'') {
        set_err(p, TOML_ERR_SYNTAX, "expected single quote");
        return FALSE;
    }
    advance(p);
    while (!at_eof(p)) {
        BYTE c = peek(p);
        if (c == '\'') {
            advance(p);
            *out_off = start;
            *out_len = g_str_used - start;
            return TRUE;
        }
        if (is_illegal_basic_char(c)) {
            set_err(p, TOML_ERR_CONTROL_CHAR, "illegal character in literal string");
            return FALSE;
        }
        if (!append_arena_byte(p, c)) return FALSE;
        advance(p);
    }
    set_err(p, TOML_ERR_UNTERM_STR, "unterminated literal string");
    return FALSE;
}

INTERNAL BOOL parse_ml_basic_string_to_arena(Parser *p, DWORD *out_off, DWORD *out_len) {
    DWORD start = g_str_used;
    advance(p); advance(p); advance(p); /* consume opening """ */

    /* Immediate newline after opening delimiter is trimmed. */
    if (peek(p) == '\r' && peek_at(p, 1u) == '\n') {
        advance(p); advance(p);
    } else if (peek(p) == '\n') {
        advance(p);
    }

    while (!at_eof(p)) {
        BYTE c = peek(p);
        if (c == '"') {
            DWORD qcount = 0u;
            while (peek_at(p, qcount) == '"') qcount++;
            if (qcount >= 3u) {
                if (qcount >= 6u) {
                    set_err(p, TOML_ERR_SYNTAX, "too many quotes closing multiline string");
                    return FALSE;
                }
                /* qcount is 3, 4, or 5: emit (qcount - 3) quotes as content. */
                DWORD extra = qcount - 3u;
                DWORD i;
                for (i = 0; i < extra; i++) {
                    if (!append_arena_byte(p, '"')) return FALSE;
                }
                for (i = 0; i < qcount; i++) advance(p);
                *out_off = start;
                *out_len = g_str_used - start;
                return TRUE;
            }
            if (!append_arena_byte(p, '"')) return FALSE;
            advance(p);
            continue;
        }
        if (c == '\\') {
            advance(p);
            if (at_eof(p)) {
                set_err(p, TOML_ERR_ESCAPE, "unterminated escape in multiline string");
                return FALSE;
            }
            BYTE n = peek(p);
            /* Line-ending backslash trims newline and following whitespace/newlines. */
            if (n == ' ' || n == '\t' || n == '\n' || n == '\r') {
                DWORD saved_pos = p->pos;
                BOOL saw_nl = FALSE;
                while (!at_eof(p) && is_ws(peek(p))) advance(p);
                if (peek(p) == '\r') {
                    if (peek_at(p, 1u) != '\n') {
                        set_err(p, TOML_ERR_CONTROL_CHAR, "bare CR in multiline string");
                        return FALSE;
                    }
                    saw_nl = TRUE;
                    advance(p); advance(p);
                } else if (peek(p) == '\n') {
                    saw_nl = TRUE;
                    advance(p);
                }
                if (!saw_nl) {
                    p->pos = saved_pos;
                    set_err(p, TOML_ERR_ESCAPE, "invalid whitespace escape");
                    return FALSE;
                }
                while (!at_eof(p)) {
                    BYTE w = peek(p);
                    if (w == ' ' || w == '\t' || w == '\n') {
                        advance(p);
                    } else if (w == '\r') {
                        if (peek_at(p, 1u) != '\n') {
                            set_err(p, TOML_ERR_CONTROL_CHAR, "bare CR in multiline string");
                            return FALSE;
                        }
                        advance(p); advance(p);
                    } else {
                        break;
                    }
                }
                continue;
            }
            if (!parse_escape(p)) return FALSE;
            continue;
        }
        if (c == '\r') {
            if (peek_at(p, 1u) != '\n') {
                set_err(p, TOML_ERR_CONTROL_CHAR, "bare CR in multiline string");
                return FALSE;
            }
            if (!append_arena_byte(p, '\r') || !append_arena_byte(p, '\n')) return FALSE;
            advance(p); advance(p);
            continue;
        }
        if (c == '\n') {
            if (!append_arena_byte(p, '\n')) return FALSE;
            advance(p);
            continue;
        }
        if (is_illegal_basic_char(c)) {
            set_err(p, TOML_ERR_CONTROL_CHAR, "illegal character in multiline string");
            return FALSE;
        }
        if (!append_arena_byte(p, c)) return FALSE;
        advance(p);
    }
    set_err(p, TOML_ERR_UNTERM_STR, "unterminated multiline basic string");
    return FALSE;
}

INTERNAL BOOL parse_ml_literal_string_to_arena(Parser *p, DWORD *out_off, DWORD *out_len) {
    DWORD start = g_str_used;
    advance(p); advance(p); advance(p); /* consume opening ''' */

    /* Immediate newline after opening delimiter is trimmed. */
    if (peek(p) == '\r' && peek_at(p, 1u) == '\n') {
        advance(p); advance(p);
    } else if (peek(p) == '\n') {
        advance(p);
    }

    while (!at_eof(p)) {
        BYTE c = peek(p);
        if (c == '\'') {
            DWORD qcount = 0u;
            while (peek_at(p, qcount) == '\'') qcount++;
            if (qcount >= 3u) {
                if (qcount >= 6u) {
                    set_err(p, TOML_ERR_SYNTAX, "too many quotes closing multiline literal string");
                    return FALSE;
                }
                DWORD extra = qcount - 3u;
                DWORD i;
                for (i = 0; i < extra; i++) {
                    if (!append_arena_byte(p, '\'')) return FALSE;
                }
                for (i = 0; i < qcount; i++) advance(p);
                *out_off = start;
                *out_len = g_str_used - start;
                return TRUE;
            }
            if (!append_arena_byte(p, '\'')) return FALSE;
            advance(p);
            continue;
        }
        if (c == '\r') {
            if (peek_at(p, 1u) != '\n') {
                set_err(p, TOML_ERR_CONTROL_CHAR, "bare CR in multiline literal string");
                return FALSE;
            }
            if (!append_arena_byte(p, '\r') || !append_arena_byte(p, '\n')) return FALSE;
            advance(p); advance(p);
            continue;
        }
        if (c == '\n') {
            if (!append_arena_byte(p, '\n')) return FALSE;
            advance(p);
            continue;
        }
        if (is_illegal_basic_char(c)) {
            set_err(p, TOML_ERR_CONTROL_CHAR, "illegal character in multiline literal string");
            return FALSE;
        }
        if (!append_arena_byte(p, c)) return FALSE;
        advance(p);
    }
    set_err(p, TOML_ERR_UNTERM_STR, "unterminated multiline literal string");
    return FALSE;
}

/* ---- Key parsing ---- */

INTERNAL BOOL parse_single_key(Parser *p, BYTE *scratch, DWORD scratch_cap,
                               DWORD *scratch_used, KeySlice *out) {
    BYTE c = peek(p);
    if (c == '"') {
        if (peek_at(p, 1u) == '"' && peek_at(p, 2u) == '"') {
            set_err(p, TOML_ERR_SYNTAX, "multiline string not allowed as key");
            return FALSE;
        }
        DWORD saved_arena = g_str_used;
        DWORD off = 0u, len = 0u;
        if (!parse_basic_string_to_arena(p, &off, &len)) return FALSE;
        if (len > scratch_cap - *scratch_used) {
            g_str_used = saved_arena;
            set_err(p, TOML_ERR_CAPACITY, "key buffer full");
            return FALSE;
        }
        copy_bytes(scratch + *scratch_used, g_str_arena + off, len);
        out->off = *scratch_used;
        out->len = len;
        *scratch_used += len;
        g_str_used = saved_arena;
        return TRUE;
    }
    if (c == '\'') {
        if (peek_at(p, 1u) == '\'' && peek_at(p, 2u) == '\'') {
            set_err(p, TOML_ERR_SYNTAX, "multiline literal string not allowed as key");
            return FALSE;
        }
        DWORD saved_arena = g_str_used;
        DWORD off = 0u, len = 0u;
        if (!parse_literal_string_to_arena(p, &off, &len)) return FALSE;
        if (len > scratch_cap - *scratch_used) {
            g_str_used = saved_arena;
            set_err(p, TOML_ERR_CAPACITY, "key buffer full");
            return FALSE;
        }
        copy_bytes(scratch + *scratch_used, g_str_arena + off, len);
        out->off = *scratch_used;
        out->len = len;
        *scratch_used += len;
        g_str_used = saved_arena;
        return TRUE;
    }
    if (is_bare_key_char(c)) {
        DWORD start = *scratch_used;
        while (!at_eof(p) && is_bare_key_char(peek(p))) {
            if (*scratch_used >= scratch_cap) {
                set_err(p, TOML_ERR_CAPACITY, "key buffer full");
                return FALSE;
            }
            scratch[(*scratch_used)++] = peek(p);
            advance(p);
        }
        out->off = start;
        out->len = *scratch_used - start;
        return TRUE;
    }
    set_err(p, TOML_ERR_SYNTAX, "expected key");
    return FALSE;
}

INTERNAL BOOL parse_dotted_key(Parser *p, KeySlice *parts, DWORD max_parts,
                               DWORD *out_count, BYTE *scratch, DWORD scratch_cap) {
    DWORD count = 0u;
    DWORD used = 0u;
    for (;;) {
        if (count >= max_parts) {
            set_err(p, TOML_ERR_DEPTH, "too many dotted key segments");
            return FALSE;
        }
        if (!parse_single_key(p, scratch, scratch_cap, &used, &parts[count])) {
            return FALSE;
        }
        count++;
        skip_ws(p);
        if (peek(p) != '.') break;
        advance(p);
        skip_ws(p);
    }
    *out_count = count;
    return TRUE;
}

/* ---- Datetime parsing & validation ---- */

INTERNAL BOOL is_leap_year(DWORD y) {
    return (y % 4u == 0u && y % 100u != 0u) || (y % 400u == 0u);
}

INTERNAL DWORD days_in_month(DWORD y, DWORD m) {
    static const BYTE md[12] = {31,28,31,30,31,30,31,31,30,31,30,31};
    if (m < 1u || m > 12u) return 0u;
    if (m == 2u && is_leap_year(y)) return 29u;
    return (DWORD)md[m - 1u];
}

INTERNAL BOOL parse_fixed_digits(const BYTE *s, DWORD len, DWORD pos, DWORD count, DWORD *out) {
    DWORD i;
    DWORD v = 0u;
    if (pos + count > len) return FALSE;
    for (i = 0; i < count; i++) {
        BYTE c = s[pos + i];
        if (!is_digit(c)) return FALSE;
        v = v * 10u + (DWORD)(c - '0');
    }
    *out = v;
    return TRUE;
}

INTERNAL BOOL validate_time_slice(const BYTE *s, DWORD len, DWORD *io_pos) {
    DWORD pos = *io_pos;
    DWORD hh = 0u, mm = 0u, ss = 0u;
    if (!parse_fixed_digits(s, len, pos, 2u, &hh)) return FALSE;
    pos += 2u;
    if (pos >= len || s[pos] != ':') return FALSE;
    pos++;
    if (!parse_fixed_digits(s, len, pos, 2u, &mm)) return FALSE;
    pos += 2u;
    if (pos >= len || s[pos] != ':') return FALSE;
    pos++;
    if (!parse_fixed_digits(s, len, pos, 2u, &ss)) return FALSE;
    pos += 2u;
    if (hh > 23u || mm > 59u || ss > 60u) return FALSE;
    if (pos < len && s[pos] == '.') {
        pos++;
        if (pos >= len || !is_digit(s[pos])) return FALSE;
        while (pos < len && is_digit(s[pos])) pos++;
    }
    *io_pos = pos;
    return TRUE;
}

INTERNAL BOOL parse_datetime_token(const BYTE *s, DWORD len, DWORD *out_subtype) {
    DWORD pos = 0u;
    DWORD year = 0u, month = 0u, day = 0u;

    /* Local time: HH:MM:SS(.frac)? */
    if (len >= 8u && is_digit(s[0]) && is_digit(s[1]) && s[2] == ':') {
        if (!validate_time_slice(s, len, &pos)) return FALSE;
        if (pos != len) return FALSE;
        *out_subtype = TOML_DT_LOCAL_TIME;
        return TRUE;
    }

    /* Date: YYYY-MM-DD */
    if (len < 10u) return FALSE;
    if (!parse_fixed_digits(s, len, 0u, 4u, &year)) return FALSE;
    if (s[4] != '-') return FALSE;
    if (!parse_fixed_digits(s, len, 5u, 2u, &month)) return FALSE;
    if (s[7] != '-') return FALSE;
    if (!parse_fixed_digits(s, len, 8u, 2u, &day)) return FALSE;
    if (month < 1u || month > 12u) return FALSE;
    if (day < 1u || day > days_in_month(year, month)) return FALSE;
    pos = 10u;

    if (pos == len) {
        *out_subtype = TOML_DT_LOCAL_DATE;
        return TRUE;
    }

    /* Separator between date and time: T, t, or single space. */
    if (s[pos] != 'T' && s[pos] != 't' && s[pos] != ' ') return FALSE;
    pos++;

    if (!validate_time_slice(s, len, &pos)) return FALSE;
    if (pos == len) {
        *out_subtype = TOML_DT_LOCAL_DATETIME;
        return TRUE;
    }

    /* Offset: Z, z, or [+-]HH:MM */
    if (s[pos] == 'Z' || s[pos] == 'z') {
        pos++;
        if (pos != len) return FALSE;
        *out_subtype = TOML_DT_OFFSET_DATETIME;
        return TRUE;
    }
    if (s[pos] == '+' || s[pos] == '-') {
        DWORD oh = 0u, om = 0u;
        pos++;
        if (!parse_fixed_digits(s, len, pos, 2u, &oh)) return FALSE;
        pos += 2u;
        if (pos >= len || s[pos] != ':') return FALSE;
        pos++;
        if (!parse_fixed_digits(s, len, pos, 2u, &om)) return FALSE;
        pos += 2u;
        if (oh > 23u || om > 59u || pos != len) return FALSE;
        *out_subtype = TOML_DT_OFFSET_DATETIME;
        return TRUE;
    }
    return FALSE;
}

/* ---- Integer & float parsing ---- */

INTERNAL BOOL is_token_delim(BYTE c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' ||
           c == ',' || c == ']' || c == '}' || c == '#';
}

INTERNAL BOOL parse_prefixed_int(Parser *p, const BYTE *s, DWORD len, DWORD base,
                                 BOOL (*is_valid_digit)(BYTE), int64_t *out) {
    DWORD i;
    uint64_t acc = 0u;
    BOOL prev_underscore = FALSE;
    BOOL saw_digit = FALSE;

    if (len < 3u) {
        set_err(p, TOML_ERR_NUMBER, "incomplete prefixed integer");
        return FALSE;
    }
    for (i = 2u; i < len; i++) {
        BYTE c = s[i];
        if (c == '_') {
            if (!saw_digit || prev_underscore || i + 1u == len) {
                set_err(p, TOML_ERR_NUMBER, "invalid underscore in integer");
                return FALSE;
            }
            prev_underscore = TRUE;
            continue;
        }
        if (!is_valid_digit(c)) {
            set_err(p, TOML_ERR_NUMBER, "invalid digit in integer");
            return FALSE;
        }
        prev_underscore = FALSE;
        saw_digit = TRUE;
        uint64_t d = (uint64_t)hex_val(c);
        if (acc > ((uint64_t)INT64_MAX - d) / (uint64_t)base) {
            set_err(p, TOML_ERR_OVERFLOW, "integer overflow");
            return FALSE;
        }
        acc = acc * (uint64_t)base + d;
    }
    if (!saw_digit) {
        set_err(p, TOML_ERR_NUMBER, "missing digits in integer");
        return FALSE;
    }
    *out = (int64_t)acc;
    return TRUE;
}

INTERNAL BOOL parse_dec_int(Parser *p, const BYTE *s, DWORD len, int64_t *out) {
    DWORD i = 0u;
    BOOL neg = FALSE;
    uint64_t acc = 0u;
    uint64_t limit = (uint64_t)INT64_MAX;
    BOOL saw_digit = FALSE;
    BOOL prev_underscore = FALSE;
    DWORD digit_start;

    if (len == 0u) {
        set_err(p, TOML_ERR_NUMBER, "empty integer");
        return FALSE;
    }
    if (s[0] == '+' || s[0] == '-') {
        neg = (s[0] == '-');
        if (neg) limit = (uint64_t)INT64_MAX + 1u;
        i = 1u;
    }
    digit_start = i;
    if (i >= len) {
        set_err(p, TOML_ERR_NUMBER, "sign without digits");
        return FALSE;
    }
    if (s[digit_start] == '0' && digit_start + 1u < len) {
        set_err(p, TOML_ERR_NUMBER, "leading zeros not allowed");
        return FALSE;
    }
    for (; i < len; i++) {
        BYTE c = s[i];
        if (c == '_') {
            if (!saw_digit || prev_underscore || i + 1u == len) {
                set_err(p, TOML_ERR_NUMBER, "invalid underscore in integer");
                return FALSE;
            }
            prev_underscore = TRUE;
            continue;
        }
        if (!is_digit(c)) {
            set_err(p, TOML_ERR_NUMBER, "invalid digit in integer");
            return FALSE;
        }
        prev_underscore = FALSE;
        saw_digit = TRUE;
        uint64_t d = (uint64_t)(c - '0');
        if (acc > (limit - d) / 10u) {
            set_err(p, TOML_ERR_OVERFLOW, "integer overflow");
            return FALSE;
        }
        acc = acc * 10u + d;
    }
    if (!saw_digit) {
        set_err(p, TOML_ERR_NUMBER, "missing digits in integer");
        return FALSE;
    }
    if (neg) {
        if (acc == (uint64_t)INT64_MAX + 1u) {
            *out = INT64_MIN;
        } else {
            *out = -(int64_t)acc;
        }
    } else {
        *out = (int64_t)acc;
    }
    return TRUE;
}

INTERNAL double pow10_scaled(double v, int32_t exp) {
    /* Binary exponentiation with exact powers of 10 in IEEE-754 double. */
    static const double pos_pow10[9] = {
        1e1, 1e2, 1e4, 1e8, 1e16, 1e32, 1e64, 1e128, 1e256
    };
    static const double neg_pow10[9] = {
        1e-1, 1e-2, 1e-4, 1e-8, 1e-16, 1e-32, 1e-64, 1e-128, 1e-256
    };
    int32_t bit;
    if (exp == 0 || v == 0.0) return v;
    if (exp > 0) {
        if (exp > 309) return __builtin_inf();
        for (bit = 0; bit < 9 && exp > 0; bit++) {
            if (exp & 1) v *= pos_pow10[bit];
            exp >>= 1;
        }
        return v;
    } else {
        int32_t ae = -exp;
        if (exp < -350) return 0.0;
        for (bit = 0; bit < 9 && ae > 0; bit++) {
            if (ae & 1) v *= neg_pow10[bit];
            ae >>= 1;
        }
        return v;
    }
}

INTERNAL BOOL parse_float(Parser *p, const BYTE *s, DWORD len, double *out, DWORD *out_kind) {
    DWORD i = 0u;
    BOOL neg = FALSE;
    DWORD int_start;
    DWORD int_digits = 0u;
    DWORD frac_digits = 0u;
    DWORD exp_digits = 0u;
    BOOL saw_dot = FALSE;
    BOOL saw_exp = FALSE;
    BOOL prev_underscore = FALSE;
    BOOL exp_neg = FALSE;
    int32_t exp_val = 0;
    int32_t frac_shift = 0;
    double mant = 0.0;
    DWORD sig_digits = 0u;

    *out_kind = TOML_FLOAT_NORMAL;
    if (len == 0u) {
        set_err(p, TOML_ERR_NUMBER, "empty float");
        return FALSE;
    }
    if (s[0] == '+' || s[0] == '-') {
        neg = (s[0] == '-');
        i = 1u;
    }

    /* Special floats: inf / nan (lowercase only per TOML v1.0.0). */
    if (bytes_eq(s + i, len - i, (const BYTE *)"inf", 3u)) {
        *out = neg ? -__builtin_inf() : __builtin_inf();
        *out_kind = neg ? TOML_FLOAT_NEG_INF : TOML_FLOAT_INF;
        return TRUE;
    }
    if (bytes_eq(s + i, len - i, (const BYTE *)"nan", 3u)) {
        *out = neg ? -__builtin_nan("") : __builtin_nan("");
        *out_kind = TOML_FLOAT_NAN;
        return TRUE;
    }

    int_start = i;
    if (i >= len || !is_digit(s[i])) {
        set_err(p, TOML_ERR_NUMBER, "invalid float start");
        return FALSE;
    }

    /* Integer part */
    while (i < len && s[i] != '.' && s[i] != 'e' && s[i] != 'E') {
        BYTE c = s[i];
        if (c == '_') {
            if (int_digits == 0u || prev_underscore || i + 1u == len ||
                s[i + 1u] == '.' || s[i + 1u] == 'e' || s[i + 1u] == 'E') {
                set_err(p, TOML_ERR_NUMBER, "invalid underscore in float");
                return FALSE;
            }
            prev_underscore = TRUE;
            i++;
            continue;
        }
        if (!is_digit(c)) {
            set_err(p, TOML_ERR_NUMBER, "invalid character in float");
            return FALSE;
        }
        prev_underscore = FALSE;
        int_digits++;
        if (sig_digits < 19u) {
            if (!(sig_digits == 0u && c == '0')) {
                mant = mant * 10.0 + (double)(c - '0');
                sig_digits++;
            }
        } else {
            frac_shift++;
        }
        i++;
    }
    if (int_digits > 1u && s[int_start] == '0') {
        set_err(p, TOML_ERR_NUMBER, "leading zeros not allowed in float");
        return FALSE;
    }

    /* Fractional part */
    if (i < len && s[i] == '.') {
        saw_dot = TRUE;
        i++;
        if (i >= len || !is_digit(s[i])) {
            set_err(p, TOML_ERR_NUMBER, "float fractional part must start with digit");
            return FALSE;
        }
        prev_underscore = FALSE;
        while (i < len && s[i] != 'e' && s[i] != 'E') {
            BYTE c = s[i];
            if (c == '_') {
                if (frac_digits == 0u || prev_underscore || i + 1u == len ||
                    s[i + 1u] == 'e' || s[i + 1u] == 'E') {
                    set_err(p, TOML_ERR_NUMBER, "invalid underscore in float fraction");
                    return FALSE;
                }
                prev_underscore = TRUE;
                i++;
                continue;
            }
            if (!is_digit(c)) {
                set_err(p, TOML_ERR_NUMBER, "invalid character in float fraction");
                return FALSE;
            }
            prev_underscore = FALSE;
            frac_digits++;
            if (sig_digits < 19u) {
                mant = mant * 10.0 + (double)(c - '0');
                frac_shift--;
                if (!(sig_digits == 0u && c == '0')) {
                    sig_digits++;
                }
            }
            i++;
        }
    }

    /* Exponent part */
    if (i < len && (s[i] == 'e' || s[i] == 'E')) {
        saw_exp = TRUE;
        i++;
        if (i < len && (s[i] == '+' || s[i] == '-')) {
            exp_neg = (s[i] == '-');
            i++;
        }
        if (i >= len || !is_digit(s[i])) {
            set_err(p, TOML_ERR_NUMBER, "float exponent must have digits");
            return FALSE;
        }
        prev_underscore = FALSE;
        while (i < len) {
            BYTE c = s[i];
            if (c == '_') {
                if (exp_digits == 0u || prev_underscore || i + 1u == len) {
                    set_err(p, TOML_ERR_NUMBER, "invalid underscore in float exponent");
                    return FALSE;
                }
                prev_underscore = TRUE;
                i++;
                continue;
            }
            if (!is_digit(c)) {
                set_err(p, TOML_ERR_NUMBER, "invalid character in float exponent");
                return FALSE;
            }
            prev_underscore = FALSE;
            exp_digits++;
            if (exp_val < 10000) {
                exp_val = exp_val * 10 + (int32_t)(c - '0');
            }
            i++;
        }
    }

    if (!saw_dot && !saw_exp) {
        set_err(p, TOML_ERR_NUMBER, "not a float");
        return FALSE;
    }

    if (exp_neg) exp_val = -exp_val;
    int32_t total_exp = frac_shift + exp_val;
    double res = pow10_scaled(mant, total_exp);
    if (neg) res = -res;
    *out = res;
    if (res == __builtin_inf()) *out_kind = TOML_FLOAT_INF;
    else if (res == -__builtin_inf()) *out_kind = TOML_FLOAT_NEG_INF;
    return TRUE;
}

/* ---- Scalar / value parsing ---- */

INTERNAL DWORD parse_value(Parser *p);

INTERNAL DWORD parse_bare_value(Parser *p) {
    DWORD start = p->pos;
    DWORD len;
    const BYTE *tok;
    DWORD dt_sub = 0u;
    DWORD node_id;

    while (!at_eof(p) && !is_token_delim(peek(p))) {
        advance(p);
    }
    tok = p->src + start;
    len = p->pos - start;

    /* Handle RFC 3339 date-time with single space separator: YYYY-MM-DD HH:MM:SS... */
    if (len == 10u && !at_eof(p) && peek(p) == ' ' &&
        is_digit(peek_at(p, 1u)) && is_digit(peek_at(p, 2u)) &&
        peek_at(p, 3u) == ':') {
        DWORD saved_pos = p->pos;
        DWORD saved_col = p->col;
        DWORD saved_line = p->line;
        advance(p); /* consume single space */
        while (!at_eof(p) && !is_token_delim(peek(p))) {
            advance(p);
        }
        len = p->pos - start;
        if (!parse_datetime_token(tok, len, &dt_sub)) {
            p->pos = saved_pos;
            p->col = saved_col;
            p->line = saved_line;
            len = 10u;
        }
    }

    if (len == 0u) {
        set_err(p, TOML_ERR_SYNTAX, "expected value");
        return INVALID_IDX;
    }

    /* Booleans */
    if (bytes_eq(tok, len, (const BYTE *)"true", 4u)) {
        node_id = alloc_node(p, TOML_BOOL);
        if (node_id == INVALID_IDX) return INVALID_IDX;
        g_nodes[node_id].bool_val = 1u;
        return node_id;
    }
    if (bytes_eq(tok, len, (const BYTE *)"false", 5u)) {
        node_id = alloc_node(p, TOML_BOOL);
        if (node_id == INVALID_IDX) return INVALID_IDX;
        g_nodes[node_id].bool_val = 0u;
        return node_id;
    }

    /* Datetime check (before integer/float so 2024-01-01 isn't parsed as number). */
    if (dt_sub != 0u || parse_datetime_token(tok, len, &dt_sub)) {
        DWORD str_off = g_str_used;
        if (!append_arena_bytes(p, tok, len)) return INVALID_IDX;
        node_id = alloc_node(p, TOML_DATETIME);
        if (node_id == INVALID_IDX) return INVALID_IDX;
        g_nodes[node_id].subtype = dt_sub;
        g_nodes[node_id].str_off = str_off;
        g_nodes[node_id].str_len = len;
        return node_id;
    }

    /* Prefixed integers: 0x / 0o / 0b (lowercase only). */
    if (len >= 2u && tok[0] == '0' && (tok[1] == 'x' || tok[1] == 'o' || tok[1] == 'b')) {
        int64_t val = 0;
        BOOL ok = FALSE;
        if (tok[1] == 'x') ok = parse_prefixed_int(p, tok, len, 16u, is_hex, &val);
        else if (tok[1] == 'o') ok = parse_prefixed_int(p, tok, len, 8u, is_oct, &val);
        else ok = parse_prefixed_int(p, tok, len, 2u, is_bin, &val);
        if (!ok) return INVALID_IDX;
        node_id = alloc_node(p, TOML_INT);
        if (node_id == INVALID_IDX) return INVALID_IDX;
        g_nodes[node_id].int_val = val;
        return node_id;
    }

    /* Special floats: inf, +inf, -inf, nan, +nan, -nan */
    {
        DWORD s = (tok[0] == '+' || tok[0] == '-') ? 1u : 0u;
        if (bytes_eq(tok + s, len - s, (const BYTE *)"inf", 3u) ||
            bytes_eq(tok + s, len - s, (const BYTE *)"nan", 3u)) {
            double fval = 0.0;
            DWORD fkind = 0u;
            if (!parse_float(p, tok, len, &fval, &fkind)) return INVALID_IDX;
            node_id = alloc_node(p, TOML_FLOAT);
            if (node_id == INVALID_IDX) return INVALID_IDX;
            g_nodes[node_id].float_val = fval;
            g_nodes[node_id].subtype = fkind;
            return node_id;
        }
    }

    /* Distinguish float from decimal integer. */
    {
        BOOL is_float = FALSE;
        DWORD i;
        for (i = 0u; i < len; i++) {
            if (tok[i] == '.' || tok[i] == 'e' || tok[i] == 'E') {
                is_float = TRUE;
                break;
            }
        }
        if (is_float) {
            double fval = 0.0;
            DWORD fkind = 0u;
            if (!parse_float(p, tok, len, &fval, &fkind)) return INVALID_IDX;
            node_id = alloc_node(p, TOML_FLOAT);
            if (node_id == INVALID_IDX) return INVALID_IDX;
            g_nodes[node_id].float_val = fval;
            g_nodes[node_id].subtype = fkind;
            return node_id;
        } else {
            int64_t ival = 0;
            if (!parse_dec_int(p, tok, len, &ival)) return INVALID_IDX;
            node_id = alloc_node(p, TOML_INT);
            if (node_id == INVALID_IDX) return INVALID_IDX;
            g_nodes[node_id].int_val = ival;
            return node_id;
        }
    }
}

INTERNAL DWORD parse_array(Parser *p) {
    DWORD arr_id;
    if (p->depth >= TOML_MAX_NEST_DEPTH) {
        set_err(p, TOML_ERR_DEPTH, "maximum nesting depth exceeded");
        return INVALID_IDX;
    }
    p->depth++;
    arr_id = alloc_node(p, TOML_ARRAY);
    if (arr_id == INVALID_IDX) { p->depth--; return INVALID_IDX; }
    advance(p); /* consume '[' */

    if (!skip_ws_comment_nl(p)) { p->depth--; return INVALID_IDX; }
    if (peek(p) == ']') {
        advance(p);
        p->depth--;
        return arr_id;
    }

    for (;;) {
        DWORD elem;
        if (!skip_ws_comment_nl(p)) { p->depth--; return INVALID_IDX; }
        elem = parse_value(p);
        if (elem == INVALID_IDX) { p->depth--; return INVALID_IDX; }
        if (!array_push(p, arr_id, elem)) { p->depth--; return INVALID_IDX; }
        if (!skip_ws_comment_nl(p)) { p->depth--; return INVALID_IDX; }
        if (peek(p) == ',') {
            advance(p);
            if (!skip_ws_comment_nl(p)) { p->depth--; return INVALID_IDX; }
            if (peek(p) == ']') {
                advance(p);
                p->depth--;
                return arr_id;
            }
            continue;
        }
        if (peek(p) == ']') {
            advance(p);
            p->depth--;
            return arr_id;
        }
        set_err(p, TOML_ERR_SYNTAX, "expected ',' or ']' in array");
        p->depth--;
        return INVALID_IDX;
    }
}

INTERNAL BOOL insert_dotted_kv(Parser *p, DWORD root_tbl, const BYTE *scratch,
                               const KeySlice *parts, DWORD count, DWORD val_id,
                               BOOL is_inline_table) {
    DWORD cur = root_tbl;
    DWORD i;
    for (i = 0u; i + 1u < count; i++) {
        const BYTE *k = scratch + parts[i].off;
        DWORD klen = parts[i].len;
        DWORD existing = table_find(cur, k, klen);
        if (existing == INVALID_IDX) {
            DWORD nt = alloc_node(p, TOML_TABLE);
            if (nt == INVALID_IDX) return FALSE;
            g_nodes[nt].tbl_kind = is_inline_table ? TBL_INLINE : TBL_DOTTED;
            if (!is_inline_table) mark_dotted_scope(nt);
            if (!table_insert(p, cur, k, klen, nt)) return FALSE;
            cur = nt;
        } else {
            TomlNode *en = &g_nodes[existing];
            if (en->type != TOML_TABLE) {
                set_err(p, TOML_ERR_REDEFINE, "cannot extend non-table key");
                return FALSE;
            }
            if (is_inline_table) {
                if (en->tbl_kind != TBL_INLINE) {
                    set_err(p, TOML_ERR_INLINE_TABLE, "cannot extend non-inline table");
                    return FALSE;
                }
            } else {
                if (en->tbl_kind == TBL_INLINE) {
                    set_err(p, TOML_ERR_INLINE_TABLE, "cannot extend inline table");
                    return FALSE;
                }
                if (en->tbl_kind == TBL_EXPLICIT || en->tbl_kind == TBL_AOT_ELEM) {
                    set_err(p, TOML_ERR_REDEFINE, "cannot extend explicitly defined table via dotted key");
                    return FALSE;
                }
                if (en->tbl_kind == TBL_DOTTED && !en->defined_in_scope) {
                    set_err(p, TOML_ERR_REDEFINE, "cannot reopen dotted table from another scope");
                    return FALSE;
                }
                if (en->tbl_kind == TBL_IMPLICIT) {
                    set_err(p, TOML_ERR_REDEFINE, "cannot extend super-table via dotted key");
                    return FALSE;
                }
            }
            cur = existing;
        }
    }
    return table_insert(p, cur,
                        scratch + parts[count - 1u].off,
                        parts[count - 1u].len,
                        val_id);
}

INTERNAL DWORD parse_inline_table(Parser *p) {
    DWORD tbl_id;
    DWORD depth_idx;
    if (p->depth >= TOML_MAX_NEST_DEPTH) {
        set_err(p, TOML_ERR_DEPTH, "maximum nesting depth exceeded");
        return INVALID_IDX;
    }
    depth_idx = p->depth++;
    tbl_id = alloc_node(p, TOML_TABLE);
    if (tbl_id == INVALID_IDX) { p->depth--; return INVALID_IDX; }
    g_nodes[tbl_id].tbl_kind = TBL_INLINE;
    advance(p); /* consume '{' */

    skip_ws(p);
    if (peek(p) == '}') {
        advance(p);
        p->depth--;
        return tbl_id;
    }

    for (;;) {
        DWORD kcount = 0u;
        DWORD val_id;
        skip_ws(p);
        if (peek(p) == '\n' || peek(p) == '\r') {
            set_err(p, TOML_ERR_INLINE_TABLE, "newlines not allowed in inline table");
            p->depth--;
            return INVALID_IDX;
        }
        if (!parse_dotted_key(p, g_inline_key_parts[depth_idx], TOML_MAX_PATH_PARTS,
                              &kcount, g_inline_key_buf[depth_idx], TOML_KEY_PART_CAP * 2u)) {
            p->depth--;
            return INVALID_IDX;
        }
        skip_ws(p);
        if (peek(p) != '=') {
            set_err(p, TOML_ERR_SYNTAX, "expected '=' in inline table");
            p->depth--;
            return INVALID_IDX;
        }
        advance(p);
        skip_ws(p);
        if (peek(p) == '\n' || peek(p) == '\r') {
            set_err(p, TOML_ERR_INLINE_TABLE, "newlines not allowed in inline table");
            p->depth--;
            return INVALID_IDX;
        }
        val_id = parse_value(p);
        if (val_id == INVALID_IDX) { p->depth--; return INVALID_IDX; }
        if (!insert_dotted_kv(p, tbl_id, g_inline_key_buf[depth_idx],
                              g_inline_key_parts[depth_idx], kcount, val_id, TRUE)) {
            p->depth--;
            return INVALID_IDX;
        }
        skip_ws(p);
        if (peek(p) == ',') {
            advance(p);
            skip_ws(p);
            if (peek(p) == '}') {
                set_err(p, TOML_ERR_INLINE_TABLE, "trailing comma not allowed in inline table");
                p->depth--;
                return INVALID_IDX;
            }
            continue;
        }
        if (peek(p) == '}') {
            advance(p);
            p->depth--;
            return tbl_id;
        }
        if (peek(p) == '\n' || peek(p) == '\r') {
            set_err(p, TOML_ERR_INLINE_TABLE, "newlines not allowed in inline table");
        } else {
            set_err(p, TOML_ERR_SYNTAX, "expected ',' or '}' in inline table");
        }
        p->depth--;
        return INVALID_IDX;
    }
}

INTERNAL DWORD parse_value(Parser *p) {
    BYTE c = peek(p);
    if (c == '"') {
        DWORD off = 0u, len = 0u;
        DWORD node_id;
        if (peek_at(p, 1u) == '"' && peek_at(p, 2u) == '"') {
            if (!parse_ml_basic_string_to_arena(p, &off, &len)) return INVALID_IDX;
        } else {
            if (!parse_basic_string_to_arena(p, &off, &len)) return INVALID_IDX;
        }
        node_id = alloc_node(p, TOML_STRING);
        if (node_id == INVALID_IDX) return INVALID_IDX;
        g_nodes[node_id].str_off = off;
        g_nodes[node_id].str_len = len;
        return node_id;
    }
    if (c == '\'') {
        DWORD off = 0u, len = 0u;
        DWORD node_id;
        if (peek_at(p, 1u) == '\'' && peek_at(p, 2u) == '\'') {
            if (!parse_ml_literal_string_to_arena(p, &off, &len)) return INVALID_IDX;
        } else {
            if (!parse_literal_string_to_arena(p, &off, &len)) return INVALID_IDX;
        }
        node_id = alloc_node(p, TOML_STRING);
        if (node_id == INVALID_IDX) return INVALID_IDX;
        g_nodes[node_id].str_off = off;
        g_nodes[node_id].str_len = len;
        return node_id;
    }
    if (c == '[') {
        return parse_array(p);
    }
    if (c == '{') {
        return parse_inline_table(p);
    }
    return parse_bare_value(p);
}

/* ---- Table header parsing ---- */

INTERNAL BOOL parse_table_header(Parser *p) {
    BOOL is_aot = FALSE;
    DWORD count = 0u;
    DWORD cur = 0u; /* root table id */
    DWORD i;

    advance(p); /* consume first '[' */
    if (peek(p) == '[') {
        is_aot = TRUE;
        advance(p);
    }
    skip_ws(p);
    if (!parse_dotted_key(p, g_hdr_parts, TOML_MAX_PATH_PARTS, &count,
                          g_key_buf, TOML_TEMP_KEY_SIZE)) {
        return FALSE;
    }
    skip_ws(p);
    if (is_aot) {
        if (peek(p) != ']' || peek_at(p, 1u) != ']') {
            set_err(p, TOML_ERR_SYNTAX, "expected ']]'");
            return FALSE;
        }
        advance(p);
        advance(p);
    } else {
        if (peek(p) != ']') {
            set_err(p, TOML_ERR_SYNTAX, "expected ']'");
            return FALSE;
        }
        advance(p);
    }
    if (!skip_line_end_or_eof(p)) return FALSE;

    clear_dotted_scope();

    /* Walk intermediate segments. */
    for (i = 0u; i + 1u < count; i++) {
        const BYTE *k = g_key_buf + g_hdr_parts[i].off;
        DWORD klen = g_hdr_parts[i].len;
        DWORD existing = table_find(cur, k, klen);
        if (existing == INVALID_IDX) {
            DWORD nt = alloc_node(p, TOML_TABLE);
            if (nt == INVALID_IDX) return FALSE;
            g_nodes[nt].tbl_kind = TBL_IMPLICIT;
            if (!table_insert(p, cur, k, klen, nt)) return FALSE;
            cur = nt;
        } else {
            TomlNode *en = &g_nodes[existing];
            if (en->type == TOML_TABLE) {
                if (en->tbl_kind == TBL_INLINE) {
                    set_err(p, TOML_ERR_INLINE_TABLE, "cannot define table inside inline table");
                    return FALSE;
                }
                cur = existing;
            } else if (en->type == TOML_ARRAY && en->is_aot) {
                DWORD last = array_last(existing);
                if (last == INVALID_IDX) {
                    set_err(p, TOML_ERR_REDEFINE, "empty array of tables");
                    return FALSE;
                }
                cur = last;
            } else {
                set_err(p, TOML_ERR_REDEFINE, "table path collides with non-table value");
                return FALSE;
            }
        }
    }

    /* Final segment. */
    {
        const BYTE *k = g_key_buf + g_hdr_parts[count - 1u].off;
        DWORD klen = g_hdr_parts[count - 1u].len;
        DWORD existing = table_find(cur, k, klen);

        if (is_aot) {
            DWORD elem_tbl;
            if (existing == INVALID_IDX) {
                DWORD arr_id = alloc_node(p, TOML_ARRAY);
                if (arr_id == INVALID_IDX) return FALSE;
                g_nodes[arr_id].is_aot = 1u;
                if (!table_insert(p, cur, k, klen, arr_id)) return FALSE;
                existing = arr_id;
            } else {
                if (g_nodes[existing].type != TOML_ARRAY || !g_nodes[existing].is_aot) {
                    set_err(p, TOML_ERR_DUPLICATE_KEY, "array of tables collides with existing key");
                    return FALSE;
                }
            }
            elem_tbl = alloc_node(p, TOML_TABLE);
            if (elem_tbl == INVALID_IDX) return FALSE;
            g_nodes[elem_tbl].tbl_kind = TBL_AOT_ELEM;
            if (!array_push(p, existing, elem_tbl)) return FALSE;
            p->cur_table = elem_tbl;
        } else {
            if (existing == INVALID_IDX) {
                DWORD nt = alloc_node(p, TOML_TABLE);
                if (nt == INVALID_IDX) return FALSE;
                g_nodes[nt].tbl_kind = TBL_EXPLICIT;
                if (!table_insert(p, cur, k, klen, nt)) return FALSE;
                p->cur_table = nt;
            } else {
                TomlNode *en = &g_nodes[existing];
                if (en->type != TOML_TABLE) {
                    set_err(p, TOML_ERR_DUPLICATE_KEY, "table collides with existing key");
                    return FALSE;
                }
                if (en->tbl_kind != TBL_IMPLICIT) {
                    set_err(p, TOML_ERR_DUPLICATE_KEY, "table already defined");
                    return FALSE;
                }
                en->tbl_kind = TBL_EXPLICIT;
                p->cur_table = existing;
            }
        }
    }
    return TRUE;
}

/* ---- Lookup path parsing ---- */

INTERNAL BOOL parse_path_segment(const BYTE *path, DWORD len, DWORD *io_pos,
                                 BYTE *out, DWORD out_cap, DWORD *out_len) {
    DWORD pos = *io_pos;
    DWORD n = 0u;
    if (pos >= len) return FALSE;

    if (path[pos] == '"') {
        pos++;
        while (pos < len && path[pos] != '"') {
            BYTE c = path[pos++];
            if (c == '\\' && pos < len) {
                c = path[pos++];
                if (c == 'n') c = '\n';
                else if (c == 't') c = '\t';
                else if (c == 'r') c = '\r';
                else if (c == 'b') c = '\b';
                else if (c == 'f') c = '\f';
            }
            if (n >= out_cap) return FALSE;
            out[n++] = c;
        }
        if (pos >= len || path[pos] != '"') return FALSE;
        pos++;
    } else if (path[pos] == '\'') {
        pos++;
        while (pos < len && path[pos] != '\'') {
            if (n >= out_cap) return FALSE;
            out[n++] = path[pos++];
        }
        if (pos >= len || path[pos] != '\'') return FALSE;
        pos++;
    } else {
        while (pos < len && path[pos] != '.') {
            if (n >= out_cap) return FALSE;
            out[n++] = path[pos++];
        }
        if (n == 0u) return FALSE;
    }

    *io_pos = pos;
    *out_len = n;
    return TRUE;
}

INTERNAL BOOL parse_uint_index(const BYTE *s, DWORD len, DWORD *out) {
    DWORD i;
    DWORD v = 0u;
    if (len == 0u) return FALSE;
    for (i = 0u; i < len; i++) {
        if (!is_digit(s[i])) return FALSE;
        v = v * 10u + (DWORD)(s[i] - '0');
    }
    *out = v;
    return TRUE;
}

INTERNAL INT array_get_internal(DWORD arr_id, DWORD idx) {
    TomlNode *arr = &g_nodes[arr_id];
    DWORD cur;
    DWORD i = 0u;
    if (arr->type != TOML_ARRAY || idx >= arr->child_count) return TOML_ERR_NOT_FOUND;
    cur = arr->first_child;
    while (cur != INVALID_IDX) {
        if (i == idx) return (INT)g_arr_items[cur].node_id;
        cur = g_arr_items[cur].next;
        i++;
    }
    return TOML_ERR_NOT_FOUND;
}

INTERNAL BOOL valid_node_id(INT node_id) {
    return node_id >= 0 && (DWORD)node_id < g_node_count;
}

/* ---- Exported API ---- */

WASM_EXPORT void toml_reset(void) {
    g_node_count = 0u;
    g_entry_count = 0u;
    g_arr_item_count = 0u;
    g_str_used = 0u;
    g_dotted_scope_count = 0u;

    g_parser.src = NULL;
    g_parser.len = 0u;
    g_parser.pos = 0u;
    g_parser.line = 1u;
    g_parser.col = 1u;
    g_parser.cur_table = 0u;
    g_parser.depth = 0u;
    g_parser.err_code = TOML_OK;
    g_parser.err_line = 0u;
    g_parser.err_col = 0u;
    g_parser.err_pos = 0u;
    g_parser.err_msg[0] = 0;
    g_parser.err_msg_len = 0u;
}

WASM_EXPORT INT toml_parse(const BYTE *src, DWORD len) {
    Parser *p = &g_parser;
    DWORD root;

    toml_reset();
    if (!src && len > 0u) {
        set_err(p, TOML_ERR_PARAM, "null source pointer");
        return TOML_ERR_PARAM;
    }

    p->src = src;
    p->len = len;

    if (len > 0u && !validate_utf8(p, src, len)) {
        return p->err_code;
    }

    root = alloc_node(p, TOML_TABLE);
    if (root == INVALID_IDX) return p->err_code;
    g_nodes[root].tbl_kind = TBL_ROOT;
    p->cur_table = root;

    while (!at_eof(p)) {
        BYTE c;
        if (!skip_ws_comment_nl(p)) {
            return p->err_code;
        }
        if (at_eof(p)) break;
        c = peek(p);
        if (c == '[') {
            if (!parse_table_header(p)) {
                return p->err_code;
            }
        } else {
            DWORD kcount = 0u;
            DWORD val_id;
            if (!parse_dotted_key(p, g_key_parts, TOML_MAX_PATH_PARTS, &kcount,
                                  g_key_buf, TOML_TEMP_KEY_SIZE)) {
                return p->err_code;
            }
            skip_ws(p);
            if (peek(p) != '=') {
                set_err(p, TOML_ERR_SYNTAX, "expected '=' after key");
                return p->err_code;
            }
            advance(p);
            skip_ws(p);
            val_id = parse_value(p);
            if (val_id == INVALID_IDX) {
                return p->err_code;
            }
            if (!insert_dotted_kv(p, p->cur_table, g_key_buf, g_key_parts, kcount, val_id, FALSE)) {
                return p->err_code;
            }
            if (!skip_line_end_or_eof(p)) {
                return p->err_code;
            }
        }
    }

    return TOML_OK;
}

WASM_EXPORT INT toml_validate(const BYTE *src, DWORD len) {
    return (toml_parse(src, len) == TOML_OK) ? 1 : 0;
}

WASM_EXPORT INT toml_get_error_code(void) {
    return g_parser.err_code;
}

WASM_EXPORT DWORD toml_get_error_line(void) {
    return g_parser.err_line;
}

WASM_EXPORT DWORD toml_get_error_col(void) {
    return g_parser.err_col;
}

WASM_EXPORT DWORD toml_get_error_pos(void) {
    return g_parser.err_pos;
}

WASM_EXPORT DWORD toml_get_error_msg(BYTE *out, DWORD cap) {
    DWORD n = g_parser.err_msg_len;
    if (out && cap > 0u) {
        DWORD to_copy = (n < cap) ? n : (cap - 1u);
        copy_bytes(out, g_parser.err_msg, to_copy);
        out[to_copy] = 0;
        return to_copy;
    }
    return n;
}

WASM_EXPORT DWORD toml_get_node_count(void) {
    return g_node_count;
}

WASM_EXPORT INT toml_get_root(void) {
    return (g_node_count > 0u) ? 0 : TOML_ERR_NOT_FOUND;
}

WASM_EXPORT INT toml_lookup_child(INT node_id, const BYTE *key, DWORD key_len) {
    if (!valid_node_id(node_id) || !key) return TOML_ERR_PARAM;
    if (g_nodes[node_id].type != TOML_TABLE) return TOML_ERR_TYPE;
    DWORD found = table_find((DWORD)node_id, key, key_len);
    return (found == INVALID_IDX) ? TOML_ERR_NOT_FOUND : (INT)found;
}

WASM_EXPORT INT toml_lookup(const BYTE *path, DWORD path_len) {
    DWORD cur = 0u;
    DWORD pos = 0u;
    if (g_node_count == 0u) return TOML_ERR_NOT_FOUND;
    if (!path || path_len == 0u) return TOML_ERR_PARAM;

    while (pos < path_len) {
        BYTE seg[TOML_KEY_PART_CAP];
        DWORD seg_len = 0u;
        if (!parse_path_segment(path, path_len, &pos, seg, TOML_KEY_PART_CAP, &seg_len)) {
            return TOML_ERR_SYNTAX;
        }
        if (g_nodes[cur].type == TOML_TABLE) {
            DWORD next = table_find(cur, seg, seg_len);
            if (next == INVALID_IDX) return TOML_ERR_NOT_FOUND;
            cur = next;
        } else if (g_nodes[cur].type == TOML_ARRAY) {
            DWORD idx = 0u;
            INT elem;
            if (!parse_uint_index(seg, seg_len, &idx)) return TOML_ERR_NOT_FOUND;
            elem = array_get_internal(cur, idx);
            if (elem < 0) return elem;
            cur = (DWORD)elem;
        } else {
            return TOML_ERR_NOT_FOUND;
        }
        if (pos < path_len) {
            if (path[pos] != '.') return TOML_ERR_SYNTAX;
            pos++;
            if (pos >= path_len) return TOML_ERR_SYNTAX;
        }
    }
    return (INT)cur;
}

WASM_EXPORT DWORD toml_node_type(INT node_id) {
    if (!valid_node_id(node_id)) return TOML_NONE;
    return g_nodes[node_id].type;
}

WASM_EXPORT DWORD toml_node_datetime_kind(INT node_id) {
    if (!valid_node_id(node_id) || g_nodes[node_id].type != TOML_DATETIME) return TOML_DT_NONE;
    return g_nodes[node_id].subtype;
}

WASM_EXPORT DWORD toml_node_is_aot(INT node_id) {
    if (!valid_node_id(node_id) || g_nodes[node_id].type != TOML_ARRAY) return 0u;
    return (DWORD)g_nodes[node_id].is_aot;
}

WASM_EXPORT DWORD toml_node_child_count(INT node_id) {
    if (!valid_node_id(node_id)) return 0u;
    return g_nodes[node_id].child_count;
}

WASM_EXPORT INT toml_node_get_int(INT node_id, int64_t *out) {
    if (!valid_node_id(node_id) || !out) return TOML_ERR_PARAM;
    if (g_nodes[node_id].type != TOML_INT) return TOML_ERR_TYPE;
    *out = g_nodes[node_id].int_val;
    return TOML_OK;
}

WASM_EXPORT DWORD toml_node_get_int_lo(INT node_id) {
    if (!valid_node_id(node_id) || g_nodes[node_id].type != TOML_INT) return 0u;
    return (DWORD)((uint64_t)g_nodes[node_id].int_val & 0xFFFFFFFFu);
}

WASM_EXPORT INT toml_node_get_int_hi(INT node_id) {
    if (!valid_node_id(node_id) || g_nodes[node_id].type != TOML_INT) return 0;
    return (INT)((uint64_t)g_nodes[node_id].int_val >> 32);
}

WASM_EXPORT double toml_node_get_float(INT node_id) {
    if (!valid_node_id(node_id) || g_nodes[node_id].type != TOML_FLOAT) return 0.0;
    return g_nodes[node_id].float_val;
}

WASM_EXPORT INT toml_node_get_float_out(INT node_id, double *out) {
    if (!valid_node_id(node_id) || !out) return TOML_ERR_PARAM;
    if (g_nodes[node_id].type != TOML_FLOAT) return TOML_ERR_TYPE;
    *out = g_nodes[node_id].float_val;
    return TOML_OK;
}

WASM_EXPORT DWORD toml_node_get_float_kind(INT node_id) {
    if (!valid_node_id(node_id) || g_nodes[node_id].type != TOML_FLOAT) return TOML_FLOAT_NORMAL;
    return g_nodes[node_id].subtype;
}

WASM_EXPORT INT toml_node_get_bool(INT node_id) {
    if (!valid_node_id(node_id)) return TOML_ERR_PARAM;
    if (g_nodes[node_id].type != TOML_BOOL) return TOML_ERR_TYPE;
    return (INT)g_nodes[node_id].bool_val;
}

WASM_EXPORT DWORD toml_node_get_string_len(INT node_id) {
    if (!valid_node_id(node_id)) return 0u;
    if (g_nodes[node_id].type != TOML_STRING && g_nodes[node_id].type != TOML_DATETIME) return 0u;
    return g_nodes[node_id].str_len;
}

WASM_EXPORT const BYTE *toml_node_get_string_ptr(INT node_id) {
    if (!valid_node_id(node_id)) return NULL;
    if (g_nodes[node_id].type != TOML_STRING && g_nodes[node_id].type != TOML_DATETIME) return NULL;
    return g_str_arena + g_nodes[node_id].str_off;
}

WASM_EXPORT DWORD toml_node_get_string(INT node_id, BYTE *out, DWORD cap) {
    DWORD n;
    if (!valid_node_id(node_id)) return 0u;
    if (g_nodes[node_id].type != TOML_STRING && g_nodes[node_id].type != TOML_DATETIME) return 0u;
    n = g_nodes[node_id].str_len;
    if (out && cap > 0u) {
        DWORD to_copy = (n < cap) ? n : cap;
        copy_bytes(out, g_str_arena + g_nodes[node_id].str_off, to_copy);
        return to_copy;
    }
    return n;
}

WASM_EXPORT DWORD toml_table_key_at(INT table_id, DWORD idx, BYTE *out, DWORD cap) {
    DWORD cur;
    DWORD i = 0u;
    if (!valid_node_id(table_id) || g_nodes[table_id].type != TOML_TABLE) return 0u;
    if (idx >= g_nodes[table_id].child_count) return 0u;
    cur = g_nodes[table_id].first_child;
    while (cur != INVALID_IDX) {
        if (i == idx) {
            DWORD n = g_entries[cur].key_len;
            if (out && cap > 0u) {
                DWORD to_copy = (n < cap) ? n : cap;
                copy_bytes(out, g_str_arena + g_entries[cur].key_off, to_copy);
                return to_copy;
            }
            return n;
        }
        cur = g_entries[cur].next;
        i++;
    }
    return 0u;
}

WASM_EXPORT INT toml_table_val_at(INT table_id, DWORD idx) {
    DWORD cur;
    DWORD i = 0u;
    if (!valid_node_id(table_id) || g_nodes[table_id].type != TOML_TABLE) return TOML_ERR_TYPE;
    if (idx >= g_nodes[table_id].child_count) return TOML_ERR_NOT_FOUND;
    cur = g_nodes[table_id].first_child;
    while (cur != INVALID_IDX) {
        if (i == idx) return (INT)g_entries[cur].node_id;
        cur = g_entries[cur].next;
        i++;
    }
    return TOML_ERR_NOT_FOUND;
}

WASM_EXPORT INT toml_array_get(INT arr_id, DWORD idx) {
    if (!valid_node_id(arr_id) || g_nodes[arr_id].type != TOML_ARRAY) return TOML_ERR_TYPE;
    return array_get_internal((DWORD)arr_id, idx);
}

WASM_EXPORT INT toml_node_info(INT node_id, TomlNodeInfo *out) {
    TomlNode *nd;
    if (!valid_node_id(node_id) || !out) return TOML_ERR_PARAM;
    nd = &g_nodes[node_id];
    out->type = nd->type;
    out->subtype = nd->subtype;
    out->str_len = nd->str_len;
    out->child_count = nd->child_count;
    out->int_val = nd->int_val;
    out->float_val = nd->float_val;
    out->bool_val = (DWORD)nd->bool_val;
    out->str_off = nd->str_off;
    return TOML_OK;
}

WASM_EXPORT INT toml_lookup_info(const BYTE *path, DWORD path_len, TomlNodeInfo *out) {
    INT id = toml_lookup(path, path_len);
    if (id < 0) return id;
    return toml_node_info(id, out);
}

/* ---- Static buffer accessors for JS callers ---- */

WASM_EXPORT BYTE *toml_get_input_buf(void) { return g_input_buf; }
WASM_EXPORT DWORD toml_get_input_buf_cap(void) { return TOML_INPUT_BUF_SIZE; }
WASM_EXPORT BYTE *toml_get_out_buf(void) { return g_out_buf; }
WASM_EXPORT DWORD toml_get_out_buf_cap(void) { return TOML_OUT_BUF_SIZE; }
WASM_EXPORT BYTE *toml_get_path_buf(void) { return g_path_buf; }
WASM_EXPORT DWORD toml_get_path_buf_cap(void) { return TOML_PATH_BUF_SIZE; }
