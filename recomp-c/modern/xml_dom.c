/*
 * Modern Windows XML 1.0 tokenizer, well-formedness validator, and lite-DOM
 * tree parser ported to standalone wasm32 C.
 *
 * Backs msxml6.dll / xmllite.dll:
 *   - IXmlReader pull-tokenizer core (XmlDeclaration, ProcessingInstruction,
 *     Comment, CDATA, Element, EndElement, Text, Whitespace)
 *   - IXMLDOMDocument / IXMLDOMNode / IXMLDOMAttribute lite-DOM tree core
 *   - Strict well-formedness validation (stack matching, duplicate attribute
 *     rejection, comment "--" rejection, entity & char ref unescaping,
 *     invalid XML 1.0 Char rejection, namespace prefix splitting)
 *
 * Verified specification origins:
 *   - W3C Extensible Markup Language (XML) 1.0 (Fifth Edition), REC-xml-20081126
 *     (Char, S, NameStartChar, NameChar, Comment, PI, CDSect, Prolog,
 *      XMLDecl, Element, STag, ETag, EmptyElemTag, Attribute, Reference,
 *      CharRef, EntityRef, End-of-Line Handling, Attribute-Value Normalization)
 *   - W3C Namespaces in XML 1.0 (Third Edition), REC-xml-names-20091208
 *     (QName prefix:local splitting and xmlns / xmlns:prefix lookup)
 *   - Microsoft Win32 msxml6.dll / xmllite.dll API contracts
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit character/byte parameters use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef int32_t  BOOL;

#define TRUE  1
#define FALSE 0

/* ---- Status / error codes ---- */

#define XML_OK                      0
#define XML_ERR_PARAM               (-1)
#define XML_ERR_EOF                 (-2)
#define XML_ERR_INVALID_UTF8        (-3)
#define XML_ERR_INVALID_CHAR        (-4)
#define XML_ERR_BAD_NAME            (-5)
#define XML_ERR_BAD_DECL            (-6)
#define XML_ERR_BAD_PI              (-7)
#define XML_ERR_BAD_COMMENT         (-8)
#define XML_ERR_COMMENT_DASHES      (-9)
#define XML_ERR_BAD_CDATA           (-10)
#define XML_ERR_BAD_TAG             (-11)
#define XML_ERR_TAG_MISMATCH        (-12)
#define XML_ERR_UNCLOSED_TAG        (-13)
#define XML_ERR_EXTRA_ROOT          (-14)
#define XML_ERR_NO_ROOT             (-15)
#define XML_ERR_TEXT_OUTSIDE_ROOT   (-16)
#define XML_ERR_BAD_ATTR            (-17)
#define XML_ERR_DUP_ATTR            (-18)
#define XML_ERR_BAD_ENTITY          (-19)
#define XML_ERR_BAD_CHAR_REF        (-20)
#define XML_ERR_CDATA_END_IN_TEXT   (-21)
#define XML_ERR_BAD_QNAME           (-22)
#define XML_ERR_DEPTH_LIMIT         (-23)
#define XML_ERR_NODE_LIMIT          (-24)
#define XML_ERR_ATTR_LIMIT          (-25)
#define XML_ERR_ARENA_FULL          (-26)
#define XML_ERR_BUF_SMALL           (-27)
#define XML_ERR_NOT_FOUND           (-28)
#define XML_ERR_BAD_ENCODING        (-29)

/* ---- Node kinds ---- */

#define XML_NODE_NONE       0u
#define XML_NODE_DOCUMENT   1u
#define XML_NODE_ELEMENT    2u
#define XML_NODE_TEXT       3u
#define XML_NODE_CDATA      4u
#define XML_NODE_COMMENT    5u
#define XML_NODE_PI         6u
#define XML_NODE_XMLDECL    7u

/* ---- Pull-tokenizer token kinds (mirrors xmllite XmlNodeType) ---- */

#define XML_TOK_EOF             0
#define XML_TOK_ELEMENT         1
#define XML_TOK_ATTR            2
#define XML_TOK_TEXT            3
#define XML_TOK_CDATA           4
#define XML_TOK_PI              7
#define XML_TOK_COMMENT         8
#define XML_TOK_WHITESPACE      13
#define XML_TOK_END_ELEMENT     15
#define XML_TOK_XMLDECL         17

/* ---- Attribute flags ---- */

#define XML_ATTR_IS_NS_DECL     1u

/* ---- Static pool capacities (no malloc, small stack) ---- */

#define XML_NONE_ID         0xFFFFFFFFu
#define XML_ARENA_SIZE      131072u
#define XML_MAX_NODES       4096u
#define XML_MAX_ATTRS       8192u
#define XML_MAX_DEPTH       256u
#define XML_INPUT_CAP       65536u
#define XML_OUTPUT_CAP      16384u
#define XML_QUERY_CAP       1024u
#define XML_DECL_STR_CAP    64u

/* ---- DOM structs ---- */

typedef struct {
    DWORD kind;         /* XML_NODE_* */
    DWORD parent;       /* parent node id or XML_NONE_ID */
    DWORD first_child;  /* first child id or XML_NONE_ID */
    DWORD last_child;   /* last child id or XML_NONE_ID */
    DWORD prev_sibling; /* previous sibling id or XML_NONE_ID */
    DWORD next_sibling; /* next sibling id or XML_NONE_ID */
    DWORD first_attr;   /* first attribute id or XML_NONE_ID */
    DWORD attr_count;   /* number of attributes on this node */
    DWORD name_off;     /* arena offset of raw name (QName / PI target) */
    DWORD name_len;
    DWORD prefix_off;   /* arena offset of namespace prefix (0 len if none) */
    DWORD prefix_len;
    DWORD local_off;    /* arena offset of local name */
    DWORD local_len;
    DWORD val_off;      /* arena offset of text/cdata/comment/pi data */
    DWORD val_len;
    DWORD depth;        /* 0 for document, 1 for root element, etc. */
    DWORD line;         /* 1-based line number */
    DWORD col;          /* 1-based column number */
} XmlNode;

typedef struct {
    DWORD next_attr;    /* next attribute id or XML_NONE_ID */
    DWORD name_off;     /* arena offset of raw QName */
    DWORD name_len;
    DWORD prefix_off;   /* arena offset of prefix */
    DWORD prefix_len;
    DWORD local_off;    /* arena offset of local name */
    DWORD local_len;
    DWORD val_off;      /* arena offset of normalized & unescaped value */
    DWORD val_len;
    DWORD flags;        /* XML_ATTR_* */
} XmlAttr;

/* ---- Parser state ---- */

typedef struct {
    const BYTE *src;
    DWORD       len;
    DWORD       pos;
    DWORD       line;
    DWORD       col;
    INT         err;
    DWORD       err_line;
    DWORD       err_col;
    DWORD       err_pos;
    DWORD       token_count;
    DWORD       max_depth;
    DWORD       root_id;
    DWORD       doc_id;
    DWORD       cur_parent;
    DWORD       depth;
    BOOL        has_decl;
    BOOL        seen_root;
    BOOL        seen_misc_after_root;
    INT         standalone; /* -1 unspecified, 0 no, 1 yes */
    BYTE        version[XML_DECL_STR_CAP];
    DWORD       version_len;
    BYTE        encoding[XML_DECL_STR_CAP];
    DWORD       encoding_len;
} XmlParser;

/* ---- Tokenizer state (pull parser) ---- */

typedef struct {
    const BYTE *src;
    DWORD       len;
    DWORD       pos;
    DWORD       line;
    DWORD       col;
    INT         err;
    DWORD       depth;
    BOOL        has_decl;
    BOOL        seen_root;
    BOOL        is_empty_elem;
    DWORD       attr_count;
    INT         tok_type;
    DWORD       tok_line;
    DWORD       tok_col;
    DWORD       name_off;
    DWORD       name_len;
    DWORD       val_off;
    DWORD       val_len;
    DWORD       stack_off[XML_MAX_DEPTH];
    DWORD       stack_len[XML_MAX_DEPTH];
    DWORD       stack_top;
} XmlTokenizer;

/* ---- Static global storage ---- */

static BYTE         g_arena[XML_ARENA_SIZE];
static DWORD        g_arena_used = 0u;

static XmlNode      g_nodes[XML_MAX_NODES];
static DWORD        g_node_count = 0u;

static XmlAttr      g_attrs[XML_MAX_ATTRS];
static DWORD        g_attr_count = 0u;

static DWORD        g_stack[XML_MAX_DEPTH];

static BYTE         g_input_buf[XML_INPUT_CAP];
static BYTE         g_output_buf[XML_OUTPUT_CAP];
static BYTE         g_query_buf[XML_QUERY_CAP];
static BYTE         g_query_buf2[XML_QUERY_CAP];

static BYTE         g_tok_arena[XML_OUTPUT_CAP];
static DWORD        g_tok_arena_used = 0u;

static XmlParser    g_parser;
static XmlTokenizer g_tok;

/* ---- Freestanding byte helpers (avoid clang libc imports) ---- */

INTERNAL void x_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void x_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL BOOL x_eq_bytes(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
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

INTERNAL BOOL x_eq_cstr(const BYTE *a, DWORD alen, const char *s) {
    DWORD i = 0u;
    while (s[i] != '\0') {
        if (i >= alen || a[i] != (BYTE)s[i]) {
            return FALSE;
        }
        i++;
    }
    return (i == alen) ? TRUE : FALSE;
}

INTERNAL BYTE x_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL BOOL x_eq_cstr_ci(const BYTE *a, DWORD alen, const char *s) {
    DWORD i = 0u;
    while (s[i] != '\0') {
        if (i >= alen || x_ascii_lower(a[i]) != x_ascii_lower((BYTE)s[i])) {
            return FALSE;
        }
        i++;
    }
    return (i == alen) ? TRUE : FALSE;
}

/* ---- XML 1.0 Fifth Edition character rules ---- */

/* S ::= (#x20 | #x9 | #xD | #xA)+ */
INTERNAL BOOL x_is_ws(BYTE c) {
    return (c == 0x20u || c == 0x09u || c == 0x0Du || c == 0x0Au) ? TRUE : FALSE;
}

/* Char ::= #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF] */
WASM_EXPORT BOOL xml_is_valid_char(DWORD cp) {
    if (cp == 0x09u || cp == 0x0Au || cp == 0x0Du) {
        return TRUE;
    }
    if (cp >= 0x20u && cp <= 0xD7FFu) {
        return TRUE;
    }
    if (cp >= 0xE000u && cp <= 0xFFFDu) {
        return TRUE;
    }
    if (cp >= 0x10000u && cp <= 0x10FFFFu) {
        return TRUE;
    }
    return FALSE;
}

/* NameStartChar per W3C XML 1.0 Fifth Edition section 2.3 */
INTERNAL BOOL x_is_name_start_cp(DWORD cp) {
    if (cp == (DWORD)':') {
        return TRUE;
    }
    if (cp >= (DWORD)'A' && cp <= (DWORD)'Z') {
        return TRUE;
    }
    if (cp == (DWORD)'_') {
        return TRUE;
    }
    if (cp >= (DWORD)'a' && cp <= (DWORD)'z') {
        return TRUE;
    }
    if (cp >= 0xC0u && cp <= 0xD6u) {
        return TRUE;
    }
    if (cp >= 0xD8u && cp <= 0xF6u) {
        return TRUE;
    }
    if (cp >= 0xF8u && cp <= 0x2FFu) {
        return TRUE;
    }
    if (cp >= 0x370u && cp <= 0x37Du) {
        return TRUE;
    }
    if (cp >= 0x37Fu && cp <= 0x1FFFu) {
        return TRUE;
    }
    if (cp >= 0x200Cu && cp <= 0x200Du) {
        return TRUE;
    }
    if (cp >= 0x2070u && cp <= 0x218Fu) {
        return TRUE;
    }
    if (cp >= 0x2C00u && cp <= 0x2FEFu) {
        return TRUE;
    }
    if (cp >= 0x3001u && cp <= 0xD7FFu) {
        return TRUE;
    }
    if (cp >= 0xF900u && cp <= 0xFDCFu) {
        return TRUE;
    }
    if (cp >= 0xFDF0u && cp <= 0xFFFDu) {
        return TRUE;
    }
    if (cp >= 0x10000u && cp <= 0xEFFFDu) {
        return TRUE;
    }
    return FALSE;
}

/* NameChar ::= NameStartChar | "-" | "." | [0-9] | #xB7 | [#x0300-#x036F] | [#x203F-#x2040] */
INTERNAL BOOL x_is_name_char_cp(DWORD cp) {
    if (x_is_name_start_cp(cp)) {
        return TRUE;
    }
    if (cp == (DWORD)'-' || cp == (DWORD)'.') {
        return TRUE;
    }
    if (cp >= (DWORD)'0' && cp <= (DWORD)'9') {
        return TRUE;
    }
    if (cp == 0xB7u) {
        return TRUE;
    }
    if (cp >= 0x0300u && cp <= 0x036Fu) {
        return TRUE;
    }
    if (cp >= 0x203Fu && cp <= 0x2040u) {
        return TRUE;
    }
    return FALSE;
}

/* EncName ::= [A-Za-z] ([A-Za-z0-9._] | '-')* */
INTERNAL BOOL x_is_valid_enc_name(const BYTE *s, DWORD len) {
    DWORD i;
    BYTE c;
    if (len == 0u) {
        return FALSE;
    }
    c = s[0];
    if (!((c >= (BYTE)'A' && c <= (BYTE)'Z') || (c >= (BYTE)'a' && c <= (BYTE)'z'))) {
        return FALSE;
    }
    for (i = 1u; i < len; i++) {
        c = s[i];
        if (!((c >= (BYTE)'A' && c <= (BYTE)'Z') ||
              (c >= (BYTE)'a' && c <= (BYTE)'z') ||
              (c >= (BYTE)'0' && c <= (BYTE)'9') ||
              c == (BYTE)'.' || c == (BYTE)'_' || c == (BYTE)'-')) {
            return FALSE;
        }
    }
    return TRUE;
}

/* Strict UTF-8 decoder: returns bytes consumed (1..4), or 0 on invalid UTF-8 */
INTERNAL DWORD x_utf8_decode(const BYTE *src, DWORD avail, DWORD *out_cp) {
    BYTE b0, b1, b2, b3;
    DWORD cp;
    if (avail == 0u) {
        return 0u;
    }
    b0 = src[0];
    if (b0 < 0x80u) {
        *out_cp = (DWORD)b0;
        return 1u;
    }
    if ((b0 & 0xE0u) == 0xC0u) {
        if (avail < 2u) {
            return 0u;
        }
        b1 = src[1];
        if ((b1 & 0xC0u) != 0x80u) {
            return 0u;
        }
        cp = (((DWORD)(b0 & 0x1Fu)) << 6) | ((DWORD)(b1 & 0x3Fu));
        if (cp < 0x80u) {
            return 0u;
        }
        *out_cp = cp;
        return 2u;
    }
    if ((b0 & 0xF0u) == 0xE0u) {
        if (avail < 3u) {
            return 0u;
        }
        b1 = src[1];
        b2 = src[2];
        if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
            return 0u;
        }
        cp = (((DWORD)(b0 & 0x0Fu)) << 12) |
             (((DWORD)(b1 & 0x3Fu)) << 6)  |
             ((DWORD)(b2 & 0x3Fu));
        if (cp < 0x800u || (cp >= 0xD800u && cp <= 0xDFFFu)) {
            return 0u;
        }
        *out_cp = cp;
        return 3u;
    }
    if ((b0 & 0xF8u) == 0xF0u) {
        if (avail < 4u) {
            return 0u;
        }
        b1 = src[1];
        b2 = src[2];
        b3 = src[3];
        if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
            return 0u;
        }
        cp = (((DWORD)(b0 & 0x07u)) << 18) |
             (((DWORD)(b1 & 0x3Fu)) << 12) |
             (((DWORD)(b2 & 0x3Fu)) << 6)  |
             ((DWORD)(b3 & 0x3Fu));
        if (cp < 0x10000u || cp > 0x10FFFFu) {
            return 0u;
        }
        *out_cp = cp;
        return 4u;
    }
    return 0u;
}

/* UTF-8 encoder: writes 1..4 bytes to dst, returns count or 0 if invalid/small */
INTERNAL DWORD x_utf8_encode(DWORD cp, BYTE *dst, DWORD cap) {
    if (cp < 0x80u) {
        if (cap < 1u) return 0u;
        dst[0] = (BYTE)cp;
        return 1u;
    }
    if (cp < 0x800u) {
        if (cap < 2u) return 0u;
        dst[0] = (BYTE)(0xC0u | (cp >> 6));
        dst[1] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 2u;
    }
    if (cp < 0x10000u) {
        if (cap < 3u) return 0u;
        dst[0] = (BYTE)(0xE0u | (cp >> 12));
        dst[1] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[2] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 3u;
    }
    if (cp <= 0x10FFFFu) {
        if (cap < 4u) return 0u;
        dst[0] = (BYTE)(0xF0u | (cp >> 18));
        dst[1] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        dst[2] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[3] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 4u;
    }
    return 0u;
}

/* ---- Arena allocators ---- */

INTERNAL BOOL x_arena_append_byte(BYTE b) {
    if (g_arena_used >= XML_ARENA_SIZE) {
        return FALSE;
    }
    g_arena[g_arena_used++] = b;
    return TRUE;
}

INTERNAL BOOL x_arena_append_bytes(const BYTE *src, DWORD len) {
    if (len > XML_ARENA_SIZE - g_arena_used) {
        return FALSE;
    }
    x_copy(g_arena + g_arena_used, src, len);
    g_arena_used += len;
    return TRUE;
}

INTERNAL BOOL x_arena_intern(const BYTE *src, DWORD len, DWORD *out_off) {
    if (len > XML_ARENA_SIZE - g_arena_used) {
        return FALSE;
    }
    *out_off = g_arena_used;
    x_copy(g_arena + g_arena_used, src, len);
    g_arena_used += len;
    return TRUE;
}

/* ---- Namespace prefix splitting ---- */

/*
 * Splits a QName into prefix and local parts.
 * Returns XML_OK on success, or XML_ERR_BAD_QNAME if empty, leading ':',
 * trailing ':', or more than one ':'.
 */
WASM_EXPORT INT xml_ns_split(const BYTE *qname, DWORD len,
                             DWORD *out_prefix_len,
                             DWORD *out_local_off,
                             DWORD *out_local_len) {
    DWORD i;
    DWORD colon = XML_NONE_ID;
    if (!qname || len == 0u) {
        return XML_ERR_BAD_QNAME;
    }
    for (i = 0u; i < len; i++) {
        if (qname[i] == (BYTE)':') {
            if (colon != XML_NONE_ID) {
                return XML_ERR_BAD_QNAME;
            }
            colon = i;
        }
    }
    if (colon == XML_NONE_ID) {
        if (out_prefix_len) *out_prefix_len = 0u;
        if (out_local_off)  *out_local_off  = 0u;
        if (out_local_len)  *out_local_len  = len;
        return XML_OK;
    }
    if (colon == 0u || colon + 1u >= len) {
        return XML_ERR_BAD_QNAME;
    }
    if (out_prefix_len) *out_prefix_len = colon;
    if (out_local_off)  *out_local_off  = colon + 1u;
    if (out_local_len)  *out_local_len  = len - (colon + 1u);
    return XML_OK;
}

/* ---- Parser error / cursor helpers ---- */

INTERNAL INT p_fail(XmlParser *p, INT code) {
    if (p->err == XML_OK) {
        p->err = code;
        p->err_line = p->line;
        p->err_col = p->col;
        p->err_pos = p->pos;
    }
    return code;
}

INTERNAL void p_advance_byte(XmlParser *p, BYTE c) {
    p->pos++;
    if (c == 0x0Au) {
        p->line++;
        p->col = 1u;
    } else if (c == 0x0Du) {
        if (p->pos < p->len && p->src[p->pos] == 0x0Au) {
            /* CRLF counts as one newline */
            p->pos++;
        }
        p->line++;
        p->col = 1u;
    } else {
        p->col++;
    }
}

INTERNAL void p_skip_ws(XmlParser *p) {
    while (p->pos < p->len && x_is_ws(p->src[p->pos])) {
        p_advance_byte(p, p->src[p->pos]);
    }
}

INTERNAL BOOL p_starts_with(const XmlParser *p, const char *s) {
    DWORD i = 0u;
    while (s[i] != '\0') {
        if (p->pos + i >= p->len || p->src[p->pos + i] != (BYTE)s[i]) {
            return FALSE;
        }
        i++;
    }
    return TRUE;
}

/* Reads a valid UTF-8 XML 1.0 Char, advances cursor, normalizes CRLF/CR -> LF. */
INTERNAL INT p_read_char(XmlParser *p, DWORD *out_cp, BYTE *utf8_out, DWORD *utf8_len) {
    DWORD avail;
    DWORD n;
    DWORD cp;
    if (p->pos >= p->len) {
        return XML_ERR_EOF;
    }
    avail = p->len - p->pos;
    n = x_utf8_decode(p->src + p->pos, avail, &cp);
    if (n == 0u) {
        return p_fail(p, XML_ERR_INVALID_UTF8);
    }
    if (!xml_is_valid_char(cp)) {
        return p_fail(p, XML_ERR_INVALID_CHAR);
    }
    if (cp == 0x0Du) {
        p->pos++;
        if (p->pos < p->len && p->src[p->pos] == 0x0Au) {
            p->pos++;
        }
        p->line++;
        p->col = 1u;
        *out_cp = 0x0Au;
        utf8_out[0] = 0x0Au;
        *utf8_len = 1u;
        return XML_OK;
    }
    if (cp == 0x0Au) {
        p->pos++;
        p->line++;
        p->col = 1u;
    } else {
        p->pos += n;
        p->col++;
    }
    *out_cp = cp;
    x_copy(utf8_out, p->src + (p->pos - n), n);
    *utf8_len = n;
    return XML_OK;
}

/* ---- Entity / character reference parser ---- */

/*
 * Parses a reference starting right at '&' in src[pos..len).
 * Writes the decoded UTF-8 bytes into out_utf8 (up to 4 bytes), sets *out_len
 * and *out_consumed (bytes consumed from src starting at '&', including ';').
 * Returns XML_OK or negative XML_ERR_*.
 */
INTERNAL INT x_decode_ref(const BYTE *src, DWORD len, DWORD pos,
                          BYTE *out_utf8, DWORD *out_len, DWORD *out_consumed) {
    DWORD semi;
    DWORD rlen;
    const BYTE *body;
    DWORD i;
    DWORD cp = 0u;
    DWORD enc;

    if (pos >= len || src[pos] != (BYTE)'&') {
        return XML_ERR_BAD_ENTITY;
    }
    semi = pos + 1u;
    while (semi < len && src[semi] != (BYTE)';') {
        if (src[semi] == (BYTE)'&' || src[semi] == (BYTE)'<' || x_is_ws(src[semi])) {
            return XML_ERR_BAD_ENTITY;
        }
        semi++;
    }
    if (semi >= len || src[semi] != (BYTE)';') {
        return XML_ERR_BAD_ENTITY;
    }
    body = src + pos + 1u;
    rlen = semi - (pos + 1u);
    if (rlen == 0u) {
        return XML_ERR_BAD_ENTITY;
    }

    /* Character reference */
    if (body[0] == (BYTE)'#') {
        if (rlen < 2u) {
            return XML_ERR_BAD_CHAR_REF;
        }
        if (body[1] == (BYTE)'x') {
            if (rlen < 3u) {
                return XML_ERR_BAD_CHAR_REF;
            }
            for (i = 2u; i < rlen; i++) {
                BYTE c = body[i];
                DWORD d;
                if (c >= (BYTE)'0' && c <= (BYTE)'9') {
                    d = (DWORD)(c - (BYTE)'0');
                } else if (c >= (BYTE)'a' && c <= (BYTE)'f') {
                    d = (DWORD)(c - (BYTE)'a') + 10u;
                } else if (c >= (BYTE)'A' && c <= (BYTE)'F') {
                    d = (DWORD)(c - (BYTE)'A') + 10u;
                } else {
                    return XML_ERR_BAD_CHAR_REF;
                }
                if (cp > 0x10FFFFu) {
                    return XML_ERR_BAD_CHAR_REF;
                }
                cp = (cp << 4) | d;
            }
        } else {
            for (i = 1u; i < rlen; i++) {
                BYTE c = body[i];
                if (c < (BYTE)'0' || c > (BYTE)'9') {
                    return XML_ERR_BAD_CHAR_REF;
                }
                if (cp > 0x10FFFFu) {
                    return XML_ERR_BAD_CHAR_REF;
                }
                cp = cp * 10u + (DWORD)(c - (BYTE)'0');
            }
        }
        if (!xml_is_valid_char(cp)) {
            return XML_ERR_INVALID_CHAR;
        }
        enc = x_utf8_encode(cp, out_utf8, 4u);
        if (enc == 0u) {
            return XML_ERR_BAD_CHAR_REF;
        }
        *out_len = enc;
        *out_consumed = (semi - pos) + 1u;
        return XML_OK;
    }

    /* Predefined XML 1.0 entity references */
    if (x_eq_cstr(body, rlen, "amp")) {
        out_utf8[0] = (BYTE)'&';
        *out_len = 1u;
    } else if (x_eq_cstr(body, rlen, "lt")) {
        out_utf8[0] = (BYTE)'<';
        *out_len = 1u;
    } else if (x_eq_cstr(body, rlen, "gt")) {
        out_utf8[0] = (BYTE)'>';
        *out_len = 1u;
    } else if (x_eq_cstr(body, rlen, "quot")) {
        out_utf8[0] = (BYTE)'"';
        *out_len = 1u;
    } else if (x_eq_cstr(body, rlen, "apos")) {
        out_utf8[0] = (BYTE)'\'';
        *out_len = 1u;
    } else {
        return XML_ERR_BAD_ENTITY;
    }
    *out_consumed = (semi - pos) + 1u;
    return XML_OK;
}

/* ---- Standalone entity escape/unescape utilities ---- */

WASM_EXPORT INT xml_unescape(const BYTE *src, DWORD len, BYTE *dst, DWORD cap) {
    DWORD pos = 0u;
    DWORD out = 0u;
    BYTE tmp[4];
    DWORD tlen;
    DWORD consumed;
    DWORD cp;
    DWORD n;
    INT rc;

    if ((!src && len > 0u) || (!dst && cap > 0u)) {
        return XML_ERR_PARAM;
    }
    while (pos < len) {
        if (src[pos] == (BYTE)'&') {
            rc = x_decode_ref(src, len, pos, tmp, &tlen, &consumed);
            if (rc != XML_OK) {
                return rc;
            }
            if (out + tlen > cap) {
                return XML_ERR_BUF_SMALL;
            }
            x_copy(dst + out, tmp, tlen);
            out += tlen;
            pos += consumed;
        } else {
            n = x_utf8_decode(src + pos, len - pos, &cp);
            if (n == 0u) {
                return XML_ERR_INVALID_UTF8;
            }
            if (!xml_is_valid_char(cp)) {
                return XML_ERR_INVALID_CHAR;
            }
            if (out + n > cap) {
                return XML_ERR_BUF_SMALL;
            }
            x_copy(dst + out, src + pos, n);
            out += n;
            pos += n;
        }
    }
    return (INT)out;
}

WASM_EXPORT INT xml_escape(const BYTE *src, DWORD len, BYTE *dst, DWORD cap) {
    DWORD pos = 0u;
    DWORD out = 0u;
    const char *rep;
    DWORD rlen;
    DWORD i;

    if ((!src && len > 0u) || (!dst && cap > 0u)) {
        return XML_ERR_PARAM;
    }
    while (pos < len) {
        BYTE c = src[pos];
        rep = (const char *)0;
        rlen = 0u;
        if (c == (BYTE)'&') {
            rep = "&amp;"; rlen = 5u;
        } else if (c == (BYTE)'<') {
            rep = "&lt;"; rlen = 4u;
        } else if (c == (BYTE)'>') {
            rep = "&gt;"; rlen = 4u;
        } else if (c == (BYTE)'"') {
            rep = "&quot;"; rlen = 6u;
        } else if (c == (BYTE)'\'') {
            rep = "&apos;"; rlen = 6u;
        }
        if (rep) {
            if (out + rlen > cap) {
                return XML_ERR_BUF_SMALL;
            }
            for (i = 0u; i < rlen; i++) {
                dst[out + i] = (BYTE)rep[i];
            }
            out += rlen;
        } else {
            if (out + 1u > cap) {
                return XML_ERR_BUF_SMALL;
            }
            dst[out++] = c;
        }
        pos++;
    }
    return (INT)out;
}

/* ---- DOM node allocation and tree linkage ---- */

INTERNAL DWORD p_alloc_node(XmlParser *p, DWORD kind, DWORD line, DWORD col) {
    DWORD id;
    XmlNode *n;
    if (g_node_count >= XML_MAX_NODES) {
        p_fail(p, XML_ERR_NODE_LIMIT);
        return XML_NONE_ID;
    }
    id = g_node_count++;
    n = &g_nodes[id];
    n->kind = kind;
    n->parent = XML_NONE_ID;
    n->first_child = XML_NONE_ID;
    n->last_child = XML_NONE_ID;
    n->prev_sibling = XML_NONE_ID;
    n->next_sibling = XML_NONE_ID;
    n->first_attr = XML_NONE_ID;
    n->attr_count = 0u;
    n->name_off = 0u;
    n->name_len = 0u;
    n->prefix_off = 0u;
    n->prefix_len = 0u;
    n->local_off = 0u;
    n->local_len = 0u;
    n->val_off = 0u;
    n->val_len = 0u;
    n->depth = p->depth;
    n->line = line;
    n->col = col;
    return id;
}

INTERNAL void p_append_child(DWORD parent_id, DWORD child_id) {
    XmlNode *par;
    XmlNode *ch;
    if (parent_id == XML_NONE_ID || child_id == XML_NONE_ID) {
        return;
    }
    par = &g_nodes[parent_id];
    ch = &g_nodes[child_id];
    ch->parent = parent_id;
    ch->prev_sibling = par->last_child;
    ch->next_sibling = XML_NONE_ID;
    if (par->last_child != XML_NONE_ID) {
        g_nodes[par->last_child].next_sibling = child_id;
    } else {
        par->first_child = child_id;
    }
    par->last_child = child_id;
}

INTERNAL DWORD p_alloc_attr(XmlParser *p) {
    DWORD id;
    XmlAttr *a;
    if (g_attr_count >= XML_MAX_ATTRS) {
        p_fail(p, XML_ERR_ATTR_LIMIT);
        return XML_NONE_ID;
    }
    id = g_attr_count++;
    a = &g_attrs[id];
    a->next_attr = XML_NONE_ID;
    a->name_off = 0u;
    a->name_len = 0u;
    a->prefix_off = 0u;
    a->prefix_len = 0u;
    a->local_off = 0u;
    a->local_len = 0u;
    a->val_off = 0u;
    a->val_len = 0u;
    a->flags = 0u;
    return id;
}

/* Parses an XML Name at p->pos, returning raw slice (start, len). */
INTERNAL INT p_parse_name(XmlParser *p, DWORD *out_start, DWORD *out_len) {
    DWORD start = p->pos;
    DWORD cp;
    DWORD n;
    if (p->pos >= p->len) {
        return p_fail(p, XML_ERR_BAD_NAME);
    }
    n = x_utf8_decode(p->src + p->pos, p->len - p->pos, &cp);
    if (n == 0u) {
        return p_fail(p, XML_ERR_INVALID_UTF8);
    }
    if (!x_is_name_start_cp(cp)) {
        return p_fail(p, XML_ERR_BAD_NAME);
    }
    p->pos += n;
    p->col++;
    while (p->pos < p->len) {
        n = x_utf8_decode(p->src + p->pos, p->len - p->pos, &cp);
        if (n == 0u) {
            return p_fail(p, XML_ERR_INVALID_UTF8);
        }
        if (!x_is_name_char_cp(cp)) {
            break;
        }
        p->pos += n;
        p->col++;
    }
    *out_start = start;
    *out_len = p->pos - start;
    return XML_OK;
}

/* Stores name + namespace prefix/local split into arena-backed fields. */
INTERNAL INT p_store_qname(XmlParser *p, const BYTE *name, DWORD nlen,
                           DWORD *name_off, DWORD *name_len,
                           DWORD *pref_off, DWORD *pref_len,
                           DWORD *loc_off, DWORD *loc_len) {
    DWORD off;
    DWORD plen = 0u;
    DWORD loff = 0u;
    DWORD llen = nlen;
    INT rc;

    if (!x_arena_intern(name, nlen, &off)) {
        return p_fail(p, XML_ERR_ARENA_FULL);
    }
    rc = xml_ns_split(g_arena + off, nlen, &plen, &loff, &llen);
    if (rc != XML_OK) {
        return p_fail(p, rc);
    }
    *name_off = off;
    *name_len = nlen;
    *pref_off = (plen > 0u) ? off : 0u;
    *pref_len = plen;
    *loc_off = off + loff;
    *loc_len = llen;
    return XML_OK;
}

/* ---- XML declaration parser ---- */

INTERNAL INT p_parse_pseudo_attr(XmlParser *p, DWORD *out_name_start, DWORD *out_name_len,
                                 DWORD *out_val_start, DWORD *out_val_len) {
    BYTE quote;
    DWORD vstart;
    if (p_parse_name(p, out_name_start, out_name_len) != XML_OK) {
        return p_fail(p, XML_ERR_BAD_DECL);
    }
    p_skip_ws(p);
    if (p->pos >= p->len || p->src[p->pos] != (BYTE)'=') {
        return p_fail(p, XML_ERR_BAD_DECL);
    }
    p_advance_byte(p, (BYTE)'=');
    p_skip_ws(p);
    if (p->pos >= p->len || (p->src[p->pos] != (BYTE)'"' && p->src[p->pos] != (BYTE)'\'')) {
        return p_fail(p, XML_ERR_BAD_DECL);
    }
    quote = p->src[p->pos];
    p_advance_byte(p, quote);
    vstart = p->pos;
    while (p->pos < p->len && p->src[p->pos] != quote) {
        BYTE c = p->src[p->pos];
        if (c == 0x0Au || c == 0x0Du || c == (BYTE)'<' || c == (BYTE)'&') {
            return p_fail(p, XML_ERR_BAD_DECL);
        }
        p_advance_byte(p, c);
    }
    if (p->pos >= p->len) {
        return p_fail(p, XML_ERR_BAD_DECL);
    }
    *out_val_start = vstart;
    *out_val_len = p->pos - vstart;
    p_advance_byte(p, quote);
    return XML_OK;
}

INTERNAL BOOL x_is_valid_version(const BYTE *s, DWORD len) {
    DWORD i;
    if (len < 3u || s[0] != (BYTE)'1' || s[1] != (BYTE)'.') {
        return FALSE;
    }
    for (i = 2u; i < len; i++) {
        if (s[i] < (BYTE)'0' || s[i] > (BYTE)'9') {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL INT p_parse_xmldecl(XmlParser *p) {
    DWORD line = p->line;
    DWORD col = p->col;
    DWORD nstart, nlen, vstart, vlen;
    DWORD stage = 0u; /* 0: expect version, 1: expect encoding/standalone/end, 2: expect standalone/end, 3: expect end */
    BOOL had_ws;
    DWORD node_id;

    /* Consume "<?xml" */
    p->pos += 5u;
    p->col += 5u;

    if (p->pos >= p->len || !x_is_ws(p->src[p->pos])) {
        return p_fail(p, XML_ERR_BAD_DECL);
    }
    p_skip_ws(p);

    while (p->pos < p->len) {
        if (p_starts_with(p, "?>")) {
            if (stage == 0u) {
                return p_fail(p, XML_ERR_BAD_DECL);
            }
            p->pos += 2u;
            p->col += 2u;
            p->has_decl = TRUE;
            node_id = p_alloc_node(p, XML_NODE_XMLDECL, line, col);
            if (node_id == XML_NONE_ID) {
                return p->err;
            }
            p_append_child(p->doc_id, node_id);
            p->token_count++;
            return XML_OK;
        }

        if (p_parse_pseudo_attr(p, &nstart, &nlen, &vstart, &vlen) != XML_OK) {
            return p->err;
        }

        if (x_eq_cstr(p->src + nstart, nlen, "version")) {
            if (stage != 0u) {
                return p_fail(p, XML_ERR_BAD_DECL);
            }
            if (!x_is_valid_version(p->src + vstart, vlen) || vlen >= XML_DECL_STR_CAP) {
                return p_fail(p, XML_ERR_BAD_DECL);
            }
            x_copy(p->version, p->src + vstart, vlen);
            p->version[vlen] = 0u;
            p->version_len = vlen;
            stage = 1u;
        } else if (x_eq_cstr(p->src + nstart, nlen, "encoding")) {
            if (stage != 1u) {
                return p_fail(p, XML_ERR_BAD_DECL);
            }
            if (!x_is_valid_enc_name(p->src + vstart, vlen) || vlen >= XML_DECL_STR_CAP) {
                return p_fail(p, XML_ERR_BAD_ENCODING);
            }
            if (!x_eq_cstr_ci(p->src + vstart, vlen, "UTF-8") &&
                !x_eq_cstr_ci(p->src + vstart, vlen, "US-ASCII") &&
                !x_eq_cstr_ci(p->src + vstart, vlen, "ISO-8859-1")) {
                return p_fail(p, XML_ERR_BAD_ENCODING);
            }
            x_copy(p->encoding, p->src + vstart, vlen);
            p->encoding[vlen] = 0u;
            p->encoding_len = vlen;
            stage = 2u;
        } else if (x_eq_cstr(p->src + nstart, nlen, "standalone")) {
            if (stage != 1u && stage != 2u) {
                return p_fail(p, XML_ERR_BAD_DECL);
            }
            if (x_eq_cstr(p->src + vstart, vlen, "yes")) {
                p->standalone = 1;
            } else if (x_eq_cstr(p->src + vstart, vlen, "no")) {
                p->standalone = 0;
            } else {
                return p_fail(p, XML_ERR_BAD_DECL);
            }
            stage = 3u;
        } else {
            return p_fail(p, XML_ERR_BAD_DECL);
        }

        had_ws = (p->pos < p->len && x_is_ws(p->src[p->pos])) ? TRUE : FALSE;
        p_skip_ws(p);
        if (!had_ws && !p_starts_with(p, "?>")) {
            return p_fail(p, XML_ERR_BAD_DECL);
        }
    }

    return p_fail(p, XML_ERR_BAD_DECL);
}

/* ---- Processing instruction parser ---- */

INTERNAL INT p_parse_pi(XmlParser *p) {
    DWORD line = p->line;
    DWORD col = p->col;
    DWORD tstart, tlen;
    DWORD d_off = g_arena_used;
    DWORD cp;
    BYTE utf8[4];
    DWORD ulen;
    DWORD node_id;
    DWORD name_off;

    /* Consume "<?" */
    p->pos += 2u;
    p->col += 2u;

    if (p_parse_name(p, &tstart, &tlen) != XML_OK) {
        return p_fail(p, XML_ERR_BAD_PI);
    }
    if (x_eq_cstr_ci(p->src + tstart, tlen, "xml")) {
        /* <?xml is reserved; only valid as XMLDecl at byte 0 */
        return p_fail(p, XML_ERR_BAD_PI);
    }

    if (p_starts_with(p, "?>")) {
        p->pos += 2u;
        p->col += 2u;
    } else {
        if (p->pos >= p->len || !x_is_ws(p->src[p->pos])) {
            return p_fail(p, XML_ERR_BAD_PI);
        }
        p_skip_ws(p);
        while (p->pos < p->len) {
            if (p_starts_with(p, "?>")) {
                p->pos += 2u;
                p->col += 2u;
                goto pi_done;
            }
            if (p_read_char(p, &cp, utf8, &ulen) != XML_OK) {
                return p->err;
            }
            if (!x_arena_append_bytes(utf8, ulen)) {
                return p_fail(p, XML_ERR_ARENA_FULL);
            }
        }
        return p_fail(p, XML_ERR_BAD_PI);
    }

pi_done:
    if (!x_arena_intern(p->src + tstart, tlen, &name_off)) {
        return p_fail(p, XML_ERR_ARENA_FULL);
    }
    node_id = p_alloc_node(p, XML_NODE_PI, line, col);
    if (node_id == XML_NONE_ID) {
        return p->err;
    }
    g_nodes[node_id].name_off = name_off;
    g_nodes[node_id].name_len = tlen;
    g_nodes[node_id].val_off = d_off;
    g_nodes[node_id].val_len = name_off - d_off;
    p_append_child(p->cur_parent, node_id);
    p->token_count++;
    return XML_OK;
}

/* ---- Comment parser (rejects "--" inside body per XML 1.0 sec 2.5) ---- */

INTERNAL INT p_parse_comment(XmlParser *p) {
    DWORD line = p->line;
    DWORD col = p->col;
    DWORD v_off = g_arena_used;
    DWORD cp;
    BYTE utf8[4];
    DWORD ulen;
    DWORD node_id;

    /* Consume "<!--" */
    p->pos += 4u;
    p->col += 4u;

    while (p->pos < p->len) {
        if (p_starts_with(p, "-->")) {
            p->pos += 3u;
            p->col += 3u;
            node_id = p_alloc_node(p, XML_NODE_COMMENT, line, col);
            if (node_id == XML_NONE_ID) {
                return p->err;
            }
            g_nodes[node_id].val_off = v_off;
            g_nodes[node_id].val_len = g_arena_used - v_off;
            p_append_child(p->cur_parent, node_id);
            p->token_count++;
            return XML_OK;
        }
        if (p_starts_with(p, "--")) {
            return p_fail(p, XML_ERR_COMMENT_DASHES);
        }
        if (p_read_char(p, &cp, utf8, &ulen) != XML_OK) {
            return p->err;
        }
        if (!x_arena_append_bytes(utf8, ulen)) {
            return p_fail(p, XML_ERR_ARENA_FULL);
        }
    }

    return p_fail(p, XML_ERR_BAD_COMMENT);
}

/* ---- CDATA section parser ---- */

INTERNAL INT p_parse_cdata(XmlParser *p) {
    DWORD line = p->line;
    DWORD col = p->col;
    DWORD v_off = g_arena_used;
    DWORD cp;
    BYTE utf8[4];
    DWORD ulen;
    DWORD node_id;

    if (p->depth == 0u) {
        return p_fail(p, XML_ERR_TEXT_OUTSIDE_ROOT);
    }

    /* Consume "<![CDATA[" */
    p->pos += 9u;
    p->col += 9u;

    while (p->pos < p->len) {
        if (p_starts_with(p, "]]>")) {
            p->pos += 3u;
            p->col += 3u;
            node_id = p_alloc_node(p, XML_NODE_CDATA, line, col);
            if (node_id == XML_NONE_ID) {
                return p->err;
            }
            g_nodes[node_id].val_off = v_off;
            g_nodes[node_id].val_len = g_arena_used - v_off;
            p_append_child(p->cur_parent, node_id);
            p->token_count++;
            return XML_OK;
        }
        if (p_read_char(p, &cp, utf8, &ulen) != XML_OK) {
            return p->err;
        }
        if (!x_arena_append_bytes(utf8, ulen)) {
            return p_fail(p, XML_ERR_ARENA_FULL);
        }
    }

    return p_fail(p, XML_ERR_BAD_CDATA);
}

/* ---- Attribute value parser (normalizes ws, unescapes refs, rejects '<') ---- */

INTERNAL INT p_parse_attr_value(XmlParser *p, DWORD *out_off, DWORD *out_len) {
    BYTE quote;
    DWORD v_off = g_arena_used;
    DWORD cp;
    BYTE utf8[4];
    DWORD ulen;
    DWORD consumed;
    INT rc;

    if (p->pos >= p->len || (p->src[p->pos] != (BYTE)'"' && p->src[p->pos] != (BYTE)'\'')) {
        return p_fail(p, XML_ERR_BAD_ATTR);
    }
    quote = p->src[p->pos];
    p_advance_byte(p, quote);

    while (p->pos < p->len) {
        BYTE c = p->src[p->pos];
        if (c == quote) {
            p_advance_byte(p, quote);
            *out_off = v_off;
            *out_len = g_arena_used - v_off;
            return XML_OK;
        }
        if (c == (BYTE)'<') {
            return p_fail(p, XML_ERR_BAD_ATTR);
        }
        if (c == (BYTE)'&') {
            rc = x_decode_ref(p->src, p->len, p->pos, utf8, &ulen, &consumed);
            if (rc != XML_OK) {
                return p_fail(p, rc);
            }
            if (!x_arena_append_bytes(utf8, ulen)) {
                return p_fail(p, XML_ERR_ARENA_FULL);
            }
            p->pos += consumed;
            p->col += consumed;
        } else {
            if (p_read_char(p, &cp, utf8, &ulen) != XML_OK) {
                return p->err;
            }
            /* XML 1.0 section 3.3.3: normalize literal tab/LF/CR to space */
            if (cp == 0x09u || cp == 0x0Au || cp == 0x0Du) {
                if (!x_arena_append_byte(0x20u)) {
                    return p_fail(p, XML_ERR_ARENA_FULL);
                }
            } else {
                if (!x_arena_append_bytes(utf8, ulen)) {
                    return p_fail(p, XML_ERR_ARENA_FULL);
                }
            }
        }
    }

    return p_fail(p, XML_ERR_BAD_ATTR);
}

/* ---- Start / self-closing element tag parser ---- */

INTERNAL INT p_parse_start_tag(XmlParser *p) {
    DWORD line = p->line;
    DWORD col = p->col;
    DWORD nstart, nlen;
    DWORD node_id;
    DWORD last_attr_id = XML_NONE_ID;
    BOOL self_closing = FALSE;
    DWORD a_nstart, a_nlen;
    DWORD a_voff, a_vlen;
    DWORD check_id;
    DWORD attr_id;
    XmlNode *node;
    XmlAttr *attr;
    BOOL had_ws;

    if (p->depth == 0u && p->seen_root) {
        return p_fail(p, XML_ERR_EXTRA_ROOT);
    }
    if (p->depth >= XML_MAX_DEPTH) {
        return p_fail(p, XML_ERR_DEPTH_LIMIT);
    }

    /* Consume '<' */
    p->pos++;
    p->col++;

    if (p_parse_name(p, &nstart, &nlen) != XML_OK) {
        return p_fail(p, XML_ERR_BAD_TAG);
    }

    p->depth++;
    if (p->depth > p->max_depth) {
        p->max_depth = p->depth;
    }

    node_id = p_alloc_node(p, XML_NODE_ELEMENT, line, col);
    if (node_id == XML_NONE_ID) {
        return p->err;
    }
    node = &g_nodes[node_id];
    if (p_store_qname(p, p->src + nstart, nlen,
                      &node->name_off, &node->name_len,
                      &node->prefix_off, &node->prefix_len,
                      &node->local_off, &node->local_len) != XML_OK) {
        return p->err;
    }

    p_append_child(p->cur_parent, node_id);
    if (p->depth == 1u) {
        p->root_id = node_id;
        p->seen_root = TRUE;
    }

    /* Parse attributes */
    for (;;) {
        had_ws = (p->pos < p->len && x_is_ws(p->src[p->pos])) ? TRUE : FALSE;
        p_skip_ws(p);

        if (p->pos >= p->len) {
            return p_fail(p, XML_ERR_BAD_TAG);
        }
        if (p_starts_with(p, "/>")) {
            p->pos += 2u;
            p->col += 2u;
            self_closing = TRUE;
            break;
        }
        if (p->src[p->pos] == (BYTE)'>') {
            p->pos++;
            p->col++;
            break;
        }
        if (!had_ws) {
            return p_fail(p, XML_ERR_BAD_ATTR);
        }

        if (p_parse_name(p, &a_nstart, &a_nlen) != XML_OK) {
            return p_fail(p, XML_ERR_BAD_ATTR);
        }

        /* Duplicate attribute check on this element */
        check_id = node->first_attr;
        while (check_id != XML_NONE_ID) {
            XmlAttr *ex = &g_attrs[check_id];
            if (x_eq_bytes(g_arena + ex->name_off, ex->name_len,
                           p->src + a_nstart, a_nlen)) {
                return p_fail(p, XML_ERR_DUP_ATTR);
            }
            check_id = ex->next_attr;
        }

        p_skip_ws(p);
        if (p->pos >= p->len || p->src[p->pos] != (BYTE)'=') {
            return p_fail(p, XML_ERR_BAD_ATTR);
        }
        p_advance_byte(p, (BYTE)'=');
        p_skip_ws(p);

        if (p_parse_attr_value(p, &a_voff, &a_vlen) != XML_OK) {
            return p->err;
        }

        attr_id = p_alloc_attr(p);
        if (attr_id == XML_NONE_ID) {
            return p->err;
        }
        attr = &g_attrs[attr_id];
        if (p_store_qname(p, p->src + a_nstart, a_nlen,
                          &attr->name_off, &attr->name_len,
                          &attr->prefix_off, &attr->prefix_len,
                          &attr->local_off, &attr->local_len) != XML_OK) {
            return p->err;
        }
        attr->val_off = a_voff;
        attr->val_len = a_vlen;
        if (x_eq_cstr(g_arena + attr->name_off, attr->name_len, "xmlns") ||
            (attr->prefix_len == 5u &&
             x_eq_cstr(g_arena + attr->prefix_off, attr->prefix_len, "xmlns"))) {
            attr->flags |= XML_ATTR_IS_NS_DECL;
        }

        if (last_attr_id == XML_NONE_ID) {
            node->first_attr = attr_id;
        } else {
            g_attrs[last_attr_id].next_attr = attr_id;
        }
        last_attr_id = attr_id;
        node->attr_count++;
    }

    p->token_count++;

    if (self_closing) {
        p->depth--;
    } else {
        g_stack[p->depth - 1u] = node_id;
        p->cur_parent = node_id;
    }

    return XML_OK;
}

/* ---- End element tag parser ---- */

INTERNAL INT p_parse_end_tag(XmlParser *p) {
    DWORD nstart, nlen;
    DWORD open_id;
    XmlNode *open_node;

    if (p->depth == 0u) {
        return p_fail(p, XML_ERR_TAG_MISMATCH);
    }

    /* Consume "</" */
    p->pos += 2u;
    p->col += 2u;

    if (p_parse_name(p, &nstart, &nlen) != XML_OK) {
        return p_fail(p, XML_ERR_BAD_TAG);
    }

    open_id = g_stack[p->depth - 1u];
    open_node = &g_nodes[open_id];
    if (!x_eq_bytes(g_arena + open_node->name_off, open_node->name_len,
                    p->src + nstart, nlen)) {
        return p_fail(p, XML_ERR_TAG_MISMATCH);
    }

    p_skip_ws(p);
    if (p->pos >= p->len || p->src[p->pos] != (BYTE)'>') {
        return p_fail(p, XML_ERR_BAD_TAG);
    }
    p->pos++;
    p->col++;

    p->depth--;
    p->cur_parent = (p->depth == 0u) ? p->doc_id : g_stack[p->depth - 1u];
    p->token_count++;
    return XML_OK;
}

/* ---- Character data parser ---- */

INTERNAL INT p_parse_text(XmlParser *p) {
    DWORD line = p->line;
    DWORD col = p->col;
    DWORD v_off = g_arena_used;
    BOOL all_ws = TRUE;
    DWORD cp;
    BYTE utf8[4];
    DWORD ulen;
    DWORD consumed;
    DWORD node_id;
    DWORD i;
    INT rc;

    while (p->pos < p->len && p->src[p->pos] != (BYTE)'<') {
        BYTE c = p->src[p->pos];
        if (c == (BYTE)']' && p_starts_with(p, "]]>")) {
            return p_fail(p, XML_ERR_CDATA_END_IN_TEXT);
        }
        if (c == (BYTE)'&') {
            if (p->depth == 0u) {
                return p_fail(p, XML_ERR_TEXT_OUTSIDE_ROOT);
            }
            rc = x_decode_ref(p->src, p->len, p->pos, utf8, &ulen, &consumed);
            if (rc != XML_OK) {
                return p_fail(p, rc);
            }
            for (i = 0u; i < ulen; i++) {
                if (!x_is_ws(utf8[i])) {
                    all_ws = FALSE;
                }
            }
            if (!x_arena_append_bytes(utf8, ulen)) {
                return p_fail(p, XML_ERR_ARENA_FULL);
            }
            p->pos += consumed;
            p->col += consumed;
        } else {
            if (p_read_char(p, &cp, utf8, &ulen) != XML_OK) {
                return p->err;
            }
            if (!(cp == 0x20u || cp == 0x09u || cp == 0x0Au || cp == 0x0Du)) {
                all_ws = FALSE;
            }
            if (p->depth > 0u) {
                if (!x_arena_append_bytes(utf8, ulen)) {
                    return p_fail(p, XML_ERR_ARENA_FULL);
                }
            }
        }
    }

    if (p->depth == 0u) {
        if (!all_ws) {
            return p_fail(p, XML_ERR_TEXT_OUTSIDE_ROOT);
        }
        return XML_OK;
    }

    if (g_arena_used > v_off) {
        node_id = p_alloc_node(p, XML_NODE_TEXT, line, col);
        if (node_id == XML_NONE_ID) {
            return p->err;
        }
        g_nodes[node_id].val_off = v_off;
        g_nodes[node_id].val_len = g_arena_used - v_off;
        p_append_child(p->cur_parent, node_id);
        p->token_count++;
    }
    return XML_OK;
}

/* ---- Public lifecycle & buffer exports ---- */

WASM_EXPORT void xml_reset(void) {
    g_arena_used = 0u;
    g_node_count = 0u;
    g_attr_count = 0u;
    x_zero((BYTE *)&g_parser, (DWORD)sizeof(g_parser));
    g_parser.err = XML_OK;
    g_parser.root_id = XML_NONE_ID;
    g_parser.doc_id = XML_NONE_ID;
    g_parser.cur_parent = XML_NONE_ID;
    g_parser.standalone = -1;
}

WASM_EXPORT BYTE *xml_get_input_buf(void) { return g_input_buf; }
WASM_EXPORT DWORD xml_get_input_cap(void) { return XML_INPUT_CAP; }
WASM_EXPORT BYTE *xml_get_output_buf(void) { return g_output_buf; }
WASM_EXPORT DWORD xml_get_output_cap(void) { return XML_OUTPUT_CAP; }
WASM_EXPORT BYTE *xml_get_query_buf(void) { return g_query_buf; }
WASM_EXPORT DWORD xml_get_query_cap(void) { return XML_QUERY_CAP; }
WASM_EXPORT BYTE *xml_get_query_buf2(void) { return g_query_buf2; }
WASM_EXPORT const BYTE *xml_get_arena_ptr(void) { return g_arena; }
WASM_EXPORT DWORD xml_get_arena_used(void) { return g_arena_used; }

/* ---- Public DOM parse & validate entry points ---- */

WASM_EXPORT INT xml_parse(const BYTE *src, DWORD len) {
    XmlParser *p = &g_parser;
    INT rc;

    xml_reset();
    if (!src && len > 0u) {
        return p_fail(p, XML_ERR_PARAM);
    }

    p->src = src;
    p->len = len;
    p->pos = 0u;
    p->line = 1u;
    p->col = 1u;

    /* Skip optional UTF-8 BOM */
    if (len >= 3u && src[0] == 0xEFu && src[1] == 0xBBu && src[2] == 0xBFu) {
        p->pos = 3u;
    }

    p->doc_id = p_alloc_node(p, XML_NODE_DOCUMENT, 1u, 1u);
    if (p->doc_id == XML_NONE_ID) {
        return p->err;
    }
    p->cur_parent = p->doc_id;

    /* Optional XML declaration must appear immediately at document start */
    if (p_starts_with(p, "<?xml") &&
        (p->pos + 5u < p->len) &&
        (x_is_ws(p->src[p->pos + 5u]) || p->src[p->pos + 5u] == (BYTE)'?')) {
        rc = p_parse_xmldecl(p);
        if (rc != XML_OK) {
            return rc;
        }
    }

    /* Main parse loop */
    while (p->pos < p->len) {
        if (p->src[p->pos] == (BYTE)'<') {
            if (p_starts_with(p, "<!--")) {
                rc = p_parse_comment(p);
            } else if (p_starts_with(p, "<![CDATA[")) {
                rc = p_parse_cdata(p);
            } else if (p_starts_with(p, "<?")) {
                rc = p_parse_pi(p);
            } else if (p_starts_with(p, "</")) {
                rc = p_parse_end_tag(p);
            } else if (p->pos + 1u < p->len && p->src[p->pos + 1u] == (BYTE)'!') {
                /* Unsupported markup declaration in this lite-DOM parser */
                rc = p_fail(p, XML_ERR_BAD_TAG);
            } else {
                rc = p_parse_start_tag(p);
            }
            if (rc != XML_OK) {
                return rc;
            }
        } else {
            rc = p_parse_text(p);
            if (rc != XML_OK) {
                return rc;
            }
        }
    }

    if (p->depth != 0u) {
        return p_fail(p, XML_ERR_UNCLOSED_TAG);
    }
    if (!p->seen_root) {
        return p_fail(p, XML_ERR_NO_ROOT);
    }
    return XML_OK;
}

WASM_EXPORT INT xml_parse_input_buf(DWORD len) {
    if (len > XML_INPUT_CAP) {
        return XML_ERR_PARAM;
    }
    return xml_parse(g_input_buf, len);
}

WASM_EXPORT INT xml_validate(const BYTE *src, DWORD len) {
    return xml_parse(src, len);
}

WASM_EXPORT INT xml_validate_input_buf(DWORD len) {
    return xml_parse_input_buf(len);
}

/* ---- Error and metadata getters ---- */

WASM_EXPORT INT xml_get_error(void) { return g_parser.err; }
WASM_EXPORT DWORD xml_get_error_line(void) { return g_parser.err_line; }
WASM_EXPORT DWORD xml_get_error_col(void) { return g_parser.err_col; }
WASM_EXPORT DWORD xml_get_error_pos(void) { return g_parser.err_pos; }
WASM_EXPORT BOOL xml_has_decl(void) { return g_parser.has_decl; }
WASM_EXPORT INT xml_get_standalone(void) { return g_parser.standalone; }
WASM_EXPORT const BYTE *xml_get_version_ptr(void) { return g_parser.version; }
WASM_EXPORT DWORD xml_get_version_len(void) { return g_parser.version_len; }
WASM_EXPORT const BYTE *xml_get_encoding_ptr(void) { return g_parser.encoding; }
WASM_EXPORT DWORD xml_get_encoding_len(void) { return g_parser.encoding_len; }

WASM_EXPORT const char *xml_get_error_msg(INT code) {
    switch (code) {
    case XML_OK:                    return "ok";
    case XML_ERR_PARAM:             return "invalid parameter";
    case XML_ERR_EOF:               return "unexpected end of input";
    case XML_ERR_INVALID_UTF8:      return "invalid UTF-8 sequence";
    case XML_ERR_INVALID_CHAR:      return "invalid XML 1.0 character";
    case XML_ERR_BAD_NAME:          return "invalid XML name";
    case XML_ERR_BAD_DECL:          return "invalid XML declaration";
    case XML_ERR_BAD_PI:            return "invalid processing instruction";
    case XML_ERR_BAD_COMMENT:       return "unclosed or invalid comment";
    case XML_ERR_COMMENT_DASHES:    return "double hyphen '--' inside comment";
    case XML_ERR_BAD_CDATA:         return "unclosed or invalid CDATA section";
    case XML_ERR_BAD_TAG:           return "malformed tag";
    case XML_ERR_TAG_MISMATCH:      return "mismatched start/end tag";
    case XML_ERR_UNCLOSED_TAG:      return "unclosed element tag";
    case XML_ERR_EXTRA_ROOT:        return "multiple root elements";
    case XML_ERR_NO_ROOT:           return "missing root element";
    case XML_ERR_TEXT_OUTSIDE_ROOT: return "character data outside root element";
    case XML_ERR_BAD_ATTR:          return "malformed attribute";
    case XML_ERR_DUP_ATTR:          return "duplicate attribute name";
    case XML_ERR_BAD_ENTITY:        return "invalid or unknown entity reference";
    case XML_ERR_BAD_CHAR_REF:      return "invalid character reference";
    case XML_ERR_CDATA_END_IN_TEXT: return "']]>' not allowed in text content";
    case XML_ERR_BAD_QNAME:         return "invalid namespace QName";
    case XML_ERR_DEPTH_LIMIT:       return "element nesting depth limit exceeded";
    case XML_ERR_NODE_LIMIT:        return "DOM node pool exhausted";
    case XML_ERR_ATTR_LIMIT:        return "DOM attribute pool exhausted";
    case XML_ERR_ARENA_FULL:        return "text arena exhausted";
    case XML_ERR_BUF_SMALL:         return "output buffer too small";
    case XML_ERR_NOT_FOUND:         return "not found";
    case XML_ERR_BAD_ENCODING:      return "unsupported or invalid encoding";
    default:                        return "unknown XML error";
    }
}

/* ---- Document statistics ---- */

WASM_EXPORT DWORD xml_get_doc_node(void) { return g_parser.doc_id; }
WASM_EXPORT DWORD xml_get_root_element(void) { return g_parser.root_id; }
WASM_EXPORT DWORD xml_get_node_count(void) { return g_node_count; }
WASM_EXPORT DWORD xml_get_attr_count(void) { return g_attr_count; }
WASM_EXPORT DWORD xml_get_max_depth(void) { return g_parser.max_depth; }
WASM_EXPORT DWORD xml_get_token_count(void) { return g_parser.token_count; }

/* ---- DOM node navigation & inspection ---- */

INTERNAL BOOL x_valid_node(DWORD id) {
    return (id < g_node_count) ? TRUE : FALSE;
}

INTERNAL BOOL x_valid_attr(DWORD id) {
    return (id < g_attr_count) ? TRUE : FALSE;
}

WASM_EXPORT DWORD xml_node_get_type(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].kind : XML_NODE_NONE;
}

WASM_EXPORT DWORD xml_node_get_parent(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].parent : XML_NONE_ID;
}

WASM_EXPORT DWORD xml_node_get_first_child(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].first_child : XML_NONE_ID;
}

WASM_EXPORT DWORD xml_node_get_last_child(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].last_child : XML_NONE_ID;
}

WASM_EXPORT DWORD xml_node_get_prev_sibling(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].prev_sibling : XML_NONE_ID;
}

WASM_EXPORT DWORD xml_node_get_next_sibling(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].next_sibling : XML_NONE_ID;
}

WASM_EXPORT DWORD xml_node_get_child_count(DWORD id) {
    DWORD cnt = 0u;
    DWORD cur;
    if (!x_valid_node(id)) return 0u;
    cur = g_nodes[id].first_child;
    while (cur != XML_NONE_ID) {
        cnt++;
        cur = g_nodes[cur].next_sibling;
    }
    return cnt;
}

WASM_EXPORT DWORD xml_node_get_depth(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].depth : 0u;
}

WASM_EXPORT DWORD xml_node_get_line(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].line : 0u;
}

WASM_EXPORT DWORD xml_node_get_col(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].col : 0u;
}

WASM_EXPORT const BYTE *xml_node_get_name_ptr(DWORD id) {
    return x_valid_node(id) ? (g_arena + g_nodes[id].name_off) : (const BYTE *)0;
}

WASM_EXPORT DWORD xml_node_get_name_len(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].name_len : 0u;
}

WASM_EXPORT const BYTE *xml_node_get_prefix_ptr(DWORD id) {
    if (!x_valid_node(id) || g_nodes[id].prefix_len == 0u) return (const BYTE *)0;
    return g_arena + g_nodes[id].prefix_off;
}

WASM_EXPORT DWORD xml_node_get_prefix_len(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].prefix_len : 0u;
}

WASM_EXPORT const BYTE *xml_node_get_local_ptr(DWORD id) {
    return x_valid_node(id) ? (g_arena + g_nodes[id].local_off) : (const BYTE *)0;
}

WASM_EXPORT DWORD xml_node_get_local_len(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].local_len : 0u;
}

WASM_EXPORT const BYTE *xml_node_get_value_ptr(DWORD id) {
    return x_valid_node(id) ? (g_arena + g_nodes[id].val_off) : (const BYTE *)0;
}

WASM_EXPORT DWORD xml_node_get_value_len(DWORD id) {
    return x_valid_node(id) ? g_nodes[id].val_len : 0u;
}

/* Iterative descendant TEXT + CDATA concatenation (no recursion stack risk). */
WASM_EXPORT INT xml_node_get_text(DWORD id, BYTE *dst, DWORD cap) {
    DWORD cur;
    DWORD written = 0u;
    if (!x_valid_node(id)) {
        return XML_ERR_NOT_FOUND;
    }
    if (!dst && cap > 0u) {
        return XML_ERR_PARAM;
    }
    if (g_nodes[id].kind == XML_NODE_TEXT ||
        g_nodes[id].kind == XML_NODE_CDATA ||
        g_nodes[id].kind == XML_NODE_COMMENT ||
        g_nodes[id].kind == XML_NODE_PI) {
        DWORD vlen = g_nodes[id].val_len;
        if (vlen > cap) return XML_ERR_BUF_SMALL;
        x_copy(dst, g_arena + g_nodes[id].val_off, vlen);
        return (INT)vlen;
    }

    cur = g_nodes[id].first_child;
    while (cur != XML_NONE_ID) {
        XmlNode *n = &g_nodes[cur];
        if (n->kind == XML_NODE_TEXT || n->kind == XML_NODE_CDATA) {
            if (written + n->val_len > cap) {
                return XML_ERR_BUF_SMALL;
            }
            x_copy(dst + written, g_arena + n->val_off, n->val_len);
            written += n->val_len;
        }
        if (n->first_child != XML_NONE_ID) {
            cur = n->first_child;
        } else {
            while (cur != id && g_nodes[cur].next_sibling == XML_NONE_ID) {
                cur = g_nodes[cur].parent;
            }
            if (cur == id) {
                break;
            }
            cur = g_nodes[cur].next_sibling;
        }
    }
    return (INT)written;
}

WASM_EXPORT DWORD xml_node_find_child(DWORD parent_id, const BYTE *name, DWORD name_len) {
    DWORD cur;
    if (!x_valid_node(parent_id) || !name) {
        return XML_NONE_ID;
    }
    cur = g_nodes[parent_id].first_child;
    while (cur != XML_NONE_ID) {
        XmlNode *n = &g_nodes[cur];
        if (n->kind == XML_NODE_ELEMENT &&
            x_eq_bytes(g_arena + n->name_off, n->name_len, name, name_len)) {
            return cur;
        }
        cur = n->next_sibling;
    }
    return XML_NONE_ID;
}

WASM_EXPORT DWORD xml_node_find_next_sibling(DWORD node_id, const BYTE *name, DWORD name_len) {
    DWORD cur;
    if (!x_valid_node(node_id) || !name) {
        return XML_NONE_ID;
    }
    cur = g_nodes[node_id].next_sibling;
    while (cur != XML_NONE_ID) {
        XmlNode *n = &g_nodes[cur];
        if (n->kind == XML_NODE_ELEMENT &&
            x_eq_bytes(g_arena + n->name_off, n->name_len, name, name_len)) {
            return cur;
        }
        cur = n->next_sibling;
    }
    return XML_NONE_ID;
}

WASM_EXPORT DWORD xml_node_find_child_ns(DWORD parent_id,
                                         const BYTE *prefix, DWORD prefix_len,
                                         const BYTE *local, DWORD local_len) {
    DWORD cur;
    if (!x_valid_node(parent_id) || !local) {
        return XML_NONE_ID;
    }
    cur = g_nodes[parent_id].first_child;
    while (cur != XML_NONE_ID) {
        XmlNode *n = &g_nodes[cur];
        if (n->kind == XML_NODE_ELEMENT &&
            n->prefix_len == prefix_len &&
            (prefix_len == 0u ||
             x_eq_bytes(g_arena + n->prefix_off, n->prefix_len, prefix, prefix_len)) &&
            x_eq_bytes(g_arena + n->local_off, n->local_len, local, local_len)) {
            return cur;
        }
        cur = n->next_sibling;
    }
    return XML_NONE_ID;
}

/* ---- Attribute lookup & inspection ---- */

WASM_EXPORT DWORD xml_node_get_attr_count(DWORD node_id) {
    return x_valid_node(node_id) ? g_nodes[node_id].attr_count : 0u;
}

WASM_EXPORT DWORD xml_node_get_first_attr(DWORD node_id) {
    return x_valid_node(node_id) ? g_nodes[node_id].first_attr : XML_NONE_ID;
}

WASM_EXPORT DWORD xml_attr_get_next(DWORD attr_id) {
    return x_valid_attr(attr_id) ? g_attrs[attr_id].next_attr : XML_NONE_ID;
}

WASM_EXPORT const BYTE *xml_attr_get_name_ptr(DWORD attr_id) {
    return x_valid_attr(attr_id) ? (g_arena + g_attrs[attr_id].name_off) : (const BYTE *)0;
}

WASM_EXPORT DWORD xml_attr_get_name_len(DWORD attr_id) {
    return x_valid_attr(attr_id) ? g_attrs[attr_id].name_len : 0u;
}

WASM_EXPORT const BYTE *xml_attr_get_prefix_ptr(DWORD attr_id) {
    if (!x_valid_attr(attr_id) || g_attrs[attr_id].prefix_len == 0u) return (const BYTE *)0;
    return g_arena + g_attrs[attr_id].prefix_off;
}

WASM_EXPORT DWORD xml_attr_get_prefix_len(DWORD attr_id) {
    return x_valid_attr(attr_id) ? g_attrs[attr_id].prefix_len : 0u;
}

WASM_EXPORT const BYTE *xml_attr_get_local_ptr(DWORD attr_id) {
    return x_valid_attr(attr_id) ? (g_arena + g_attrs[attr_id].local_off) : (const BYTE *)0;
}

WASM_EXPORT DWORD xml_attr_get_local_len(DWORD attr_id) {
    return x_valid_attr(attr_id) ? g_attrs[attr_id].local_len : 0u;
}

WASM_EXPORT const BYTE *xml_attr_get_value_ptr(DWORD attr_id) {
    return x_valid_attr(attr_id) ? (g_arena + g_attrs[attr_id].val_off) : (const BYTE *)0;
}

WASM_EXPORT DWORD xml_attr_get_value_len(DWORD attr_id) {
    return x_valid_attr(attr_id) ? g_attrs[attr_id].val_len : 0u;
}

WASM_EXPORT BOOL xml_attr_is_ns_decl(DWORD attr_id) {
    return (x_valid_attr(attr_id) && (g_attrs[attr_id].flags & XML_ATTR_IS_NS_DECL)) ? TRUE : FALSE;
}

WASM_EXPORT DWORD xml_node_find_attr(DWORD node_id, const BYTE *name, DWORD name_len) {
    DWORD cur;
    if (!x_valid_node(node_id) || !name) {
        return XML_NONE_ID;
    }
    cur = g_nodes[node_id].first_attr;
    while (cur != XML_NONE_ID) {
        XmlAttr *a = &g_attrs[cur];
        if (x_eq_bytes(g_arena + a->name_off, a->name_len, name, name_len)) {
            return cur;
        }
        cur = a->next_attr;
    }
    return XML_NONE_ID;
}

WASM_EXPORT INT xml_node_get_attr_value(DWORD node_id, const BYTE *name, DWORD name_len,
                                        BYTE *dst, DWORD cap) {
    DWORD aid = xml_node_find_attr(node_id, name, name_len);
    DWORD vlen;
    if (aid == XML_NONE_ID) {
        return XML_ERR_NOT_FOUND;
    }
    if (!dst && cap > 0u) {
        return XML_ERR_PARAM;
    }
    vlen = g_attrs[aid].val_len;
    if (vlen > cap) {
        return XML_ERR_BUF_SMALL;
    }
    x_copy(dst, g_arena + g_attrs[aid].val_off, vlen);
    return (INT)vlen;
}

/* Resolves a namespace prefix (or default namespace when prefix_len == 0) up the ancestor chain. */
WASM_EXPORT INT xml_node_lookup_ns_uri(DWORD node_id, const BYTE *prefix, DWORD prefix_len,
                                       BYTE *dst, DWORD cap) {
    DWORD cur = node_id;
    if (prefix_len == 3u && prefix && x_eq_cstr(prefix, 3u, "xml")) {
        const char *uri = "http://www.w3.org/XML/1998/namespace";
        DWORD ulen = 36u;
        if (ulen > cap) return XML_ERR_BUF_SMALL;
        x_copy(dst, (const BYTE *)uri, ulen);
        return (INT)ulen;
    }
    while (cur != XML_NONE_ID && x_valid_node(cur)) {
        if (g_nodes[cur].kind == XML_NODE_ELEMENT) {
            DWORD aid = g_nodes[cur].first_attr;
            while (aid != XML_NONE_ID) {
                XmlAttr *a = &g_attrs[aid];
                if (a->flags & XML_ATTR_IS_NS_DECL) {
                    if (prefix_len == 0u && a->prefix_len == 0u &&
                        x_eq_cstr(g_arena + a->name_off, a->name_len, "xmlns")) {
                        if (a->val_len > cap) return XML_ERR_BUF_SMALL;
                        x_copy(dst, g_arena + a->val_off, a->val_len);
                        return (INT)a->val_len;
                    }
                    if (prefix_len > 0u && a->prefix_len == 5u &&
                        x_eq_bytes(g_arena + a->local_off, a->local_len, prefix, prefix_len)) {
                        if (a->val_len > cap) return XML_ERR_BUF_SMALL;
                        x_copy(dst, g_arena + a->val_off, a->val_len);
                        return (INT)a->val_len;
                    }
                }
                aid = a->next_attr;
            }
        }
        cur = g_nodes[cur].parent;
    }
    return XML_ERR_NOT_FOUND;
}

/* ---- Pull-tokenizer API (backs xmllite.dll IXmlReader) ---- */

WASM_EXPORT void xml_tok_init(const BYTE *src, DWORD len) {
    x_zero((BYTE *)&g_tok, (DWORD)sizeof(g_tok));
    g_tok.src = src;
    g_tok.len = len;
    g_tok.line = 1u;
    g_tok.col = 1u;
    g_tok.err = XML_OK;
    g_tok.tok_type = XML_TOK_EOF;
    g_tok_arena_used = 0u;
    if (len >= 3u && src && src[0] == 0xEFu && src[1] == 0xBBu && src[2] == 0xBFu) {
        g_tok.pos = 3u;
    }
}

WASM_EXPORT void xml_tok_init_input_buf(DWORD len) {
    if (len > XML_INPUT_CAP) {
        len = XML_INPUT_CAP;
    }
    xml_tok_init(g_input_buf, len);
}

INTERNAL BOOL t_starts_with(const char *s) {
    DWORD i = 0u;
    while (s[i] != '\0') {
        if (g_tok.pos + i >= g_tok.len || g_tok.src[g_tok.pos + i] != (BYTE)s[i]) {
            return FALSE;
        }
        i++;
    }
    return TRUE;
}

INTERNAL void t_adv(BYTE c) {
    g_tok.pos++;
    if (c == 0x0Au) {
        g_tok.line++;
        g_tok.col = 1u;
    } else if (c == 0x0Du) {
        if (g_tok.pos < g_tok.len && g_tok.src[g_tok.pos] == 0x0Au) {
            g_tok.pos++;
        }
        g_tok.line++;
        g_tok.col = 1u;
    } else {
        g_tok.col++;
    }
}

INTERNAL BOOL t_arena_put(const BYTE *s, DWORD len, DWORD *out_off) {
    if (len > XML_OUTPUT_CAP - g_tok_arena_used) {
        return FALSE;
    }
    *out_off = g_tok_arena_used;
    x_copy(g_tok_arena + g_tok_arena_used, s, len);
    g_tok_arena_used += len;
    return TRUE;
}

WASM_EXPORT INT xml_tok_next(void) {
    DWORD start;
    g_tok_arena_used = 0u;
    g_tok.name_off = 0u;
    g_tok.name_len = 0u;
    g_tok.val_off = 0u;
    g_tok.val_len = 0u;
    g_tok.is_empty_elem = FALSE;
    g_tok.attr_count = 0u;

    if (g_tok.err != XML_OK) {
        return g_tok.err;
    }
    if (g_tok.pos >= g_tok.len) {
        if (g_tok.stack_top != 0u) {
            g_tok.err = XML_ERR_UNCLOSED_TAG;
            return g_tok.err;
        }
        g_tok.tok_type = XML_TOK_EOF;
        return XML_TOK_EOF;
    }

    g_tok.tok_line = g_tok.line;
    g_tok.tok_col = g_tok.col;

    if (g_tok.src[g_tok.pos] == (BYTE)'<') {
        if (t_starts_with("<?xml") && g_tok.pos + 5u < g_tok.len &&
            (x_is_ws(g_tok.src[g_tok.pos + 5u]) || g_tok.src[g_tok.pos + 5u] == (BYTE)'?')) {
            if (g_tok.has_decl || g_tok.seen_root) {
                g_tok.err = XML_ERR_BAD_DECL;
                return g_tok.err;
            }
            start = g_tok.pos + 5u;
            g_tok.pos += 5u;
            g_tok.col += 5u;
            while (g_tok.pos < g_tok.len && !t_starts_with("?>")) {
                t_adv(g_tok.src[g_tok.pos]);
            }
            if (!t_starts_with("?>")) {
                g_tok.err = XML_ERR_BAD_DECL;
                return g_tok.err;
            }
            t_arena_put(g_tok.src + start, g_tok.pos - start, &g_tok.val_off);
            g_tok.val_len = g_tok.pos - start;
            g_tok.pos += 2u;
            g_tok.col += 2u;
            g_tok.has_decl = TRUE;
            g_tok.tok_type = XML_TOK_XMLDECL;
            return XML_TOK_XMLDECL;
        }
        if (t_starts_with("<!--")) {
            g_tok.pos += 4u;
            g_tok.col += 4u;
            start = g_tok.pos;
            while (g_tok.pos < g_tok.len && !t_starts_with("-->")) {
                if (t_starts_with("--")) {
                    g_tok.err = XML_ERR_COMMENT_DASHES;
                    return g_tok.err;
                }
                t_adv(g_tok.src[g_tok.pos]);
            }
            if (!t_starts_with("-->")) {
                g_tok.err = XML_ERR_BAD_COMMENT;
                return g_tok.err;
            }
            t_arena_put(g_tok.src + start, g_tok.pos - start, &g_tok.val_off);
            g_tok.val_len = g_tok.pos - start;
            g_tok.pos += 3u;
            g_tok.col += 3u;
            g_tok.tok_type = XML_TOK_COMMENT;
            return XML_TOK_COMMENT;
        }
        if (t_starts_with("<![CDATA[")) {
            g_tok.pos += 9u;
            g_tok.col += 9u;
            start = g_tok.pos;
            while (g_tok.pos < g_tok.len && !t_starts_with("]]>")) {
                t_adv(g_tok.src[g_tok.pos]);
            }
            if (!t_starts_with("]]>")) {
                g_tok.err = XML_ERR_BAD_CDATA;
                return g_tok.err;
            }
            t_arena_put(g_tok.src + start, g_tok.pos - start, &g_tok.val_off);
            g_tok.val_len = g_tok.pos - start;
            g_tok.pos += 3u;
            g_tok.col += 3u;
            g_tok.tok_type = XML_TOK_CDATA;
            return XML_TOK_CDATA;
        }
        if (t_starts_with("<?")) {
            DWORD nstart, nlen;
            g_tok.pos += 2u;
            g_tok.col += 2u;
            nstart = g_tok.pos;
            while (g_tok.pos < g_tok.len && !x_is_ws(g_tok.src[g_tok.pos]) && !t_starts_with("?>")) {
                t_adv(g_tok.src[g_tok.pos]);
            }
            nlen = g_tok.pos - nstart;
            if (nlen == 0u || x_eq_cstr_ci(g_tok.src + nstart, nlen, "xml")) {
                g_tok.err = XML_ERR_BAD_PI;
                return g_tok.err;
            }
            t_arena_put(g_tok.src + nstart, nlen, &g_tok.name_off);
            g_tok.name_len = nlen;
            while (g_tok.pos < g_tok.len && x_is_ws(g_tok.src[g_tok.pos])) {
                t_adv(g_tok.src[g_tok.pos]);
            }
            start = g_tok.pos;
            while (g_tok.pos < g_tok.len && !t_starts_with("?>")) {
                t_adv(g_tok.src[g_tok.pos]);
            }
            if (!t_starts_with("?>")) {
                g_tok.err = XML_ERR_BAD_PI;
                return g_tok.err;
            }
            t_arena_put(g_tok.src + start, g_tok.pos - start, &g_tok.val_off);
            g_tok.val_len = g_tok.pos - start;
            g_tok.pos += 2u;
            g_tok.col += 2u;
            g_tok.tok_type = XML_TOK_PI;
            return XML_TOK_PI;
        }
        if (t_starts_with("</")) {
            DWORD nstart, nlen;
            if (g_tok.stack_top == 0u) {
                g_tok.err = XML_ERR_TAG_MISMATCH;
                return g_tok.err;
            }
            g_tok.pos += 2u;
            g_tok.col += 2u;
            nstart = g_tok.pos;
            while (g_tok.pos < g_tok.len && !x_is_ws(g_tok.src[g_tok.pos]) && g_tok.src[g_tok.pos] != (BYTE)'>') {
                t_adv(g_tok.src[g_tok.pos]);
            }
            nlen = g_tok.pos - nstart;
            if (!x_eq_bytes(g_tok.src + g_tok.stack_off[g_tok.stack_top - 1u],
                            g_tok.stack_len[g_tok.stack_top - 1u],
                            g_tok.src + nstart, nlen)) {
                g_tok.err = XML_ERR_TAG_MISMATCH;
                return g_tok.err;
            }
            while (g_tok.pos < g_tok.len && x_is_ws(g_tok.src[g_tok.pos])) {
                t_adv(g_tok.src[g_tok.pos]);
            }
            if (g_tok.pos >= g_tok.len || g_tok.src[g_tok.pos] != (BYTE)'>') {
                g_tok.err = XML_ERR_BAD_TAG;
                return g_tok.err;
            }
            g_tok.pos++;
            g_tok.col++;
            t_arena_put(g_tok.src + nstart, nlen, &g_tok.name_off);
            g_tok.name_len = nlen;
            g_tok.stack_top--;
            g_tok.depth = g_tok.stack_top;
            g_tok.tok_type = XML_TOK_END_ELEMENT;
            return XML_TOK_END_ELEMENT;
        }
        /* Start or self-closing tag */
        {
            DWORD nstart, nlen;
            BYTE quote;
            g_tok.pos++;
            g_tok.col++;
            nstart = g_tok.pos;
            while (g_tok.pos < g_tok.len &&
                   !x_is_ws(g_tok.src[g_tok.pos]) &&
                   g_tok.src[g_tok.pos] != (BYTE)'>' &&
                   !t_starts_with("/>")) {
                t_adv(g_tok.src[g_tok.pos]);
            }
            nlen = g_tok.pos - nstart;
            if (nlen == 0u) {
                g_tok.err = XML_ERR_BAD_TAG;
                return g_tok.err;
            }
            t_arena_put(g_tok.src + nstart, nlen, &g_tok.name_off);
            g_tok.name_len = nlen;
            while (g_tok.pos < g_tok.len) {
                while (g_tok.pos < g_tok.len && x_is_ws(g_tok.src[g_tok.pos])) {
                    t_adv(g_tok.src[g_tok.pos]);
                }
                if (t_starts_with("/>")) {
                    g_tok.pos += 2u;
                    g_tok.col += 2u;
                    g_tok.is_empty_elem = TRUE;
                    break;
                }
                if (g_tok.pos < g_tok.len && g_tok.src[g_tok.pos] == (BYTE)'>') {
                    g_tok.pos++;
                    g_tok.col++;
                    break;
                }
                /* Skip attribute */
                while (g_tok.pos < g_tok.len &&
                       !x_is_ws(g_tok.src[g_tok.pos]) &&
                       g_tok.src[g_tok.pos] != (BYTE)'=') {
                    t_adv(g_tok.src[g_tok.pos]);
                }
                while (g_tok.pos < g_tok.len && x_is_ws(g_tok.src[g_tok.pos])) {
                    t_adv(g_tok.src[g_tok.pos]);
                }
                if (g_tok.pos >= g_tok.len || g_tok.src[g_tok.pos] != (BYTE)'=') {
                    g_tok.err = XML_ERR_BAD_ATTR;
                    return g_tok.err;
                }
                g_tok.pos++;
                g_tok.col++;
                while (g_tok.pos < g_tok.len && x_is_ws(g_tok.src[g_tok.pos])) {
                    t_adv(g_tok.src[g_tok.pos]);
                }
                if (g_tok.pos >= g_tok.len ||
                    (g_tok.src[g_tok.pos] != (BYTE)'"' && g_tok.src[g_tok.pos] != (BYTE)'\'')) {
                    g_tok.err = XML_ERR_BAD_ATTR;
                    return g_tok.err;
                }
                quote = g_tok.src[g_tok.pos];
                t_adv(quote);
                while (g_tok.pos < g_tok.len && g_tok.src[g_tok.pos] != quote) {
                    t_adv(g_tok.src[g_tok.pos]);
                }
                if (g_tok.pos >= g_tok.len) {
                    g_tok.err = XML_ERR_BAD_ATTR;
                    return g_tok.err;
                }
                t_adv(quote);
                g_tok.attr_count++;
            }
            g_tok.seen_root = TRUE;
            if (!g_tok.is_empty_elem) {
                if (g_tok.stack_top >= XML_MAX_DEPTH) {
                    g_tok.err = XML_ERR_DEPTH_LIMIT;
                    return g_tok.err;
                }
                g_tok.stack_off[g_tok.stack_top] = nstart;
                g_tok.stack_len[g_tok.stack_top] = nlen;
                g_tok.stack_top++;
                g_tok.depth = g_tok.stack_top;
            }
            g_tok.tok_type = XML_TOK_ELEMENT;
            return XML_TOK_ELEMENT;
        }
    }

    /* Text or whitespace token */
    {
        BOOL all_ws = TRUE;
        start = g_tok.pos;
        while (g_tok.pos < g_tok.len && g_tok.src[g_tok.pos] != (BYTE)'<') {
            if (!x_is_ws(g_tok.src[g_tok.pos])) {
                all_ws = FALSE;
            }
            t_adv(g_tok.src[g_tok.pos]);
        }
        t_arena_put(g_tok.src + start, g_tok.pos - start, &g_tok.val_off);
        g_tok.val_len = g_tok.pos - start;
        g_tok.tok_type = all_ws ? XML_TOK_WHITESPACE : XML_TOK_TEXT;
        return g_tok.tok_type;
    }
}

WASM_EXPORT INT xml_tok_get_type(void) { return g_tok.tok_type; }
WASM_EXPORT const BYTE *xml_tok_get_name_ptr(void) { return g_tok_arena + g_tok.name_off; }
WASM_EXPORT DWORD xml_tok_get_name_len(void) { return g_tok.name_len; }
WASM_EXPORT const BYTE *xml_tok_get_value_ptr(void) { return g_tok_arena + g_tok.val_off; }
WASM_EXPORT DWORD xml_tok_get_value_len(void) { return g_tok.val_len; }
WASM_EXPORT DWORD xml_tok_get_depth(void) { return g_tok.depth; }
WASM_EXPORT BOOL xml_tok_is_empty_element(void) { return g_tok.is_empty_elem; }
WASM_EXPORT DWORD xml_tok_get_line(void) { return g_tok.tok_line; }
WASM_EXPORT DWORD xml_tok_get_col(void) { return g_tok.tok_col; }
WASM_EXPORT DWORD xml_tok_get_attr_count(void) { return g_tok.attr_count; }
