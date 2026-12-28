/*
 * Standalone ISO 32000-1 PDF structural parser, object lexer, and
 * xref/trailer validator (backing windows.data.pdf.dll) for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - ISO 32000-1 (PDF 1.7), Section 7.2 (Lexical Conventions):
 *     whitespace characters (NUL, HT, LF, FF, CR, SP), comments (% to EOL),
 *     delimiters ( ( ) < > [ ] { } / % ), regular characters.
 *   - ISO 32000-1, Section 7.3 (Objects):
 *     booleans, integers, reals, literal strings (nested parens, backslash
 *     escapes, octal \ddd mod 256, line continuations, EOL normalization),
 *     hex strings (whitespace skipped, odd nibble padded with 0), names
 *     (#XX hex unescaping), arrays, dictionaries, null, indirect objects
 *     (n g obj ... endobj), indirect references (n g R), and streams
 *     (stream + CRLF/LF + /Length bytes + endstream).
 *   - ISO 32000-1, Section 7.5 (File Structure):
 *     header (%PDF-1.0..1.7 and PDF 2.0), classic cross-reference table
 *     (xref subsections, 20-byte entries with offset, generation, n/f flag),
 *     trailer dictionary (/Size, /Root, /Prev, /Info, /ID, /Encrypt),
 *     incremental update /Prev chain with cycle protection, and reverse
 *     %%EOF / startxref scanner within trailing 1024 bytes.
 *   - ISO 32000-2 (PDF 2.0) header version acceptance (%PDF-2.0).
 *
 * Build constraints:
 *   - Static buffers only, zero malloc, zero imports, zero warnings under
 *     -Wall -Wextra -Werror.
 *   - Large buffers are static to respect the 64 KiB wasm32 stack limit.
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

/* ---- Static buffer capacities ---- */

#define PDF_INPUT_CAP         262144u /* 256 KiB */
#define PDF_OUT_CAP           16384u  /* 16 KiB */
#define PDF_MAX_XREF_ENTRIES  4096u
#define PDF_MAX_PREV_DEPTH    16u
#define PDF_MAX_DEPTH         64u
#define PDF_TAIL_SCAN_LIMIT   1024u
#define PDF_HEADER_SCAN_LIMIT 1024u
#define PDF_MAX_TRAILERS      16u
#define PDF_MAX_ID_LEN        64u
#define PDF_KEY_TMP_CAP       128u

/* ---- Token / value types ---- */

#define PDF_TOK_EOF       0u
#define PDF_TOK_NULL      1u
#define PDF_TOK_BOOL      2u
#define PDF_TOK_INT       3u
#define PDF_TOK_REAL      4u
#define PDF_TOK_NAME      5u
#define PDF_TOK_LIT_STR   6u
#define PDF_TOK_HEX_STR   7u
#define PDF_TOK_ARRAY     8u
#define PDF_TOK_DICT      9u
#define PDF_TOK_REF       10u
#define PDF_TOK_KEYWORD   11u
#define PDF_TOK_STREAM    12u
#define PDF_TOK_ARRAY_END 13u
#define PDF_TOK_DICT_END  14u

/* ---- Status / error codes ---- */

#define PDF_OK                 0
#define PDF_ERR_PARAM          (-1)
#define PDF_ERR_HEADER         (-2)
#define PDF_ERR_EOF_MARKER     (-3)
#define PDF_ERR_STARTXREF      (-4)
#define PDF_ERR_XREF           (-5)
#define PDF_ERR_XREF_ENTRY     (-6)
#define PDF_ERR_TRAILER        (-7)
#define PDF_ERR_SYNTAX         (-8)
#define PDF_ERR_UNTERM_STR     (-9)
#define PDF_ERR_UNTERM_HEX     (-10)
#define PDF_ERR_BAD_NAME       (-11)
#define PDF_ERR_UNTERM_ARRAY   (-12)
#define PDF_ERR_UNTERM_DICT    (-13)
#define PDF_ERR_DEPTH          (-14)
#define PDF_ERR_OVERFLOW       (-15)
#define PDF_ERR_BAD_OBJ        (-16)
#define PDF_ERR_BAD_STREAM     (-17)
#define PDF_ERR_NO_ENDSTREAM   (-18)
#define PDF_ERR_NO_ENDOBJ      (-19)
#define PDF_ERR_NOT_FOUND      (-20)
#define PDF_ERR_FREE_OBJ       (-21)
#define PDF_ERR_CAPACITY       (-22)
#define PDF_ERR_CYCLE          (-23)
#define PDF_ERR_BAD_CATALOG    (-24)
#define PDF_ERR_BAD_PAGES      (-25)

/* ---- Internal data structures ---- */

typedef struct {
    DWORD obj_num;
    DWORD offset;
    DWORD gen_num;
    BYTE  in_use;
    BYTE  pad[3];
} pdf_xref_entry_t;

typedef struct {
    INT   has_size;
    INT   size;
    INT   has_root;
    DWORD root_obj;
    DWORD root_gen;
    INT   has_prev;
    DWORD prev_offset;
    INT   has_info;
    DWORD info_obj;
    DWORD info_gen;
    INT   has_id;
    BYTE  id0[PDF_MAX_ID_LEN];
    DWORD id0_len;
    BYTE  id1[PDF_MAX_ID_LEN];
    DWORD id1_len;
    INT   has_encrypt;
} pdf_trailer_t;

typedef struct {
    const BYTE *buf;
    DWORD       len;
    DWORD       header_offset;
    DWORD       major;
    DWORD       minor;
    DWORD       eof_offset;
    DWORD       startxref;
    DWORD       xref_count;
    DWORD       subsection_count;
    DWORD       trailer_count;
    DWORD       visited_xrefs[PDF_MAX_PREV_DEPTH];
    DWORD       visited_count;
    pdf_trailer_t trailer;
    INT         page_count;
    INT         doc_loaded;
    INT         last_err;
    DWORD       last_err_offset;
    /* Last parsed object / stream metadata for convenient single-call access */
    DWORD       last_obj_num;
    DWORD       last_gen_num;
    DWORD       last_val_type;
    DWORD       last_val_start;
    DWORD       last_val_end;
    DWORD       last_stream_offset;
    DWORD       last_stream_len;
    DWORD       last_has_stream;
} pdf_state_t;

/* ---- Static pools ---- */

static BYTE g_input_buf[PDF_INPUT_CAP];
static BYTE g_out_buf[PDF_OUT_CAP];
static pdf_xref_entry_t g_xref[PDF_MAX_XREF_ENTRIES];
static pdf_state_t g_state;
static BYTE g_key_tmp[PDF_KEY_TMP_CAP];
static BYTE g_key_tmp2[PDF_KEY_TMP_CAP];

/* ---- Freestanding memory helpers (avoid clang libc emission) ---- */

INTERNAL void pdf_memzero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; ++i) {
        p[i] = 0u;
    }
}

INTERNAL void pdf_memcpy(void *dst, const void *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0u; i < n; ++i) {
        d[i] = s[i];
    }
}

INTERNAL INT pdf_bytes_eq(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return FALSE;
    }
    for (i = 0u; i < alen; ++i) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL INT pdf_eq_lit(const BYTE *a, DWORD alen, const char *lit) {
    DWORD i = 0u;
    while (lit[i] != '\0') {
        if (i >= alen || a[i] != (BYTE)lit[i]) {
            return FALSE;
        }
        ++i;
    }
    return i == alen;
}

INTERNAL INT pdf_set_err(INT code, DWORD offset) {
    g_state.last_err = code;
    g_state.last_err_offset = offset;
    return code;
}

/* ---- ISO 32000-1 Table 1 & Table 2 character classification ---- */

INTERNAL INT pdf_is_ws(BYTE c) {
    return (c == 0x00u || c == 0x09u || c == 0x0Au ||
            c == 0x0Cu || c == 0x0Du || c == 0x20u);
}

INTERNAL INT pdf_is_eol(BYTE c) {
    return (c == 0x0Au || c == 0x0Du);
}

INTERNAL INT pdf_is_delim(BYTE c) {
    return (c == '(' || c == ')' || c == '<' || c == '>' ||
            c == '[' || c == ']' || c == '{' || c == '}' ||
            c == '/' || c == '%');
}

INTERNAL INT pdf_is_digit(BYTE c) {
    return (c >= '0' && c <= '9');
}

INTERNAL INT pdf_hex_val(BYTE c) {
    if (c >= '0' && c <= '9') {
        return (INT)(c - '0');
    }
    if (c >= 'A' && c <= 'F') {
        return (INT)(c - 'A' + 10);
    }
    if (c >= 'a' && c <= 'f') {
        return (INT)(c - 'a' + 10);
    }
    return -1;
}

INTERNAL DWORD pdf_skip_ws(const BYTE *buf, DWORD len, DWORD pos) {
    while (pos < len && pdf_is_ws(buf[pos])) {
        ++pos;
    }
    return pos;
}

INTERNAL DWORD pdf_skip_ws_comments(const BYTE *buf, DWORD len, DWORD pos) {
    for (;;) {
        while (pos < len && pdf_is_ws(buf[pos])) {
            ++pos;
        }
        if (pos < len && buf[pos] == '%') {
            ++pos;
            while (pos < len && !pdf_is_eol(buf[pos])) {
                ++pos;
            }
            continue;
        }
        break;
    }
    return pos;
}

/* ---- Internal token scanner ---- */

INTERNAL INT pdf_scan_literal_string(const BYTE *buf, DWORD len, DWORD pos, DWORD *out_end) {
    DWORD depth = 0u;
    if (pos >= len || buf[pos] != '(') {
        return pdf_set_err(PDF_ERR_SYNTAX, pos);
    }
    ++pos;
    depth = 1u;
    while (pos < len) {
        BYTE c = buf[pos];
        if (c == '\\') {
            ++pos;
            if (pos >= len) {
                return pdf_set_err(PDF_ERR_UNTERM_STR, pos);
            }
            ++pos;
            continue;
        }
        if (c == '(') {
            ++depth;
            ++pos;
            continue;
        }
        if (c == ')') {
            --depth;
            ++pos;
            if (depth == 0u) {
                *out_end = pos;
                return PDF_OK;
            }
            continue;
        }
        ++pos;
    }
    return pdf_set_err(PDF_ERR_UNTERM_STR, pos);
}

INTERNAL INT pdf_scan_hex_string(const BYTE *buf, DWORD len, DWORD pos, DWORD *out_end) {
    if (pos >= len || buf[pos] != '<') {
        return pdf_set_err(PDF_ERR_SYNTAX, pos);
    }
    ++pos;
    while (pos < len) {
        BYTE c = buf[pos];
        if (c == '>') {
            *out_end = pos + 1u;
            return PDF_OK;
        }
        if (pdf_is_ws(c) || pdf_hex_val(c) >= 0) {
            ++pos;
            continue;
        }
        return pdf_set_err(PDF_ERR_UNTERM_HEX, pos);
    }
    return pdf_set_err(PDF_ERR_UNTERM_HEX, pos);
}

INTERNAL INT pdf_scan_name(const BYTE *buf, DWORD len, DWORD pos, DWORD *out_end) {
    if (pos >= len || buf[pos] != '/') {
        return pdf_set_err(PDF_ERR_SYNTAX, pos);
    }
    ++pos;
    while (pos < len) {
        BYTE c = buf[pos];
        if (pdf_is_ws(c) || pdf_is_delim(c)) {
            break;
        }
        if (c == '#') {
            INT h1, h2;
            if (pos + 2u >= len) {
                return pdf_set_err(PDF_ERR_BAD_NAME, pos);
            }
            h1 = pdf_hex_val(buf[pos + 1u]);
            h2 = pdf_hex_val(buf[pos + 2u]);
            if (h1 < 0 || h2 < 0 || (h1 == 0 && h2 == 0)) {
                return pdf_set_err(PDF_ERR_BAD_NAME, pos);
            }
            pos += 3u;
            continue;
        }
        ++pos;
    }
    *out_end = pos;
    return PDF_OK;
}

INTERNAL INT pdf_classify_word(const BYTE *buf, DWORD start, DWORD end, DWORD *out_type) {
    DWORD wlen = end - start;
    DWORD i = start;
    INT has_dot = FALSE;
    INT has_digit = FALSE;

    if (wlen == 0u) {
        return pdf_set_err(PDF_ERR_SYNTAX, start);
    }

    if (pdf_eq_lit(buf + start, wlen, "null")) {
        *out_type = PDF_TOK_NULL;
        return PDF_OK;
    }
    if (pdf_eq_lit(buf + start, wlen, "true") || pdf_eq_lit(buf + start, wlen, "false")) {
        *out_type = PDF_TOK_BOOL;
        return PDF_OK;
    }

    if (buf[i] == '+' || buf[i] == '-') {
        ++i;
    }
    if (i < end) {
        INT all_num = TRUE;
        while (i < end) {
            BYTE c = buf[i];
            if (pdf_is_digit(c)) {
                has_digit = TRUE;
            } else if (c == '.' && !has_dot) {
                has_dot = TRUE;
            } else {
                all_num = FALSE;
                break;
            }
            ++i;
        }
        if (all_num && has_digit) {
            *out_type = has_dot ? PDF_TOK_REAL : PDF_TOK_INT;
            return PDF_OK;
        }
    }

    *out_type = PDF_TOK_KEYWORD;
    return PDF_OK;
}

INTERNAL INT pdf_scan_balanced(const BYTE *buf, DWORD len, DWORD pos, DWORD depth,
                               BYTE open_is_dict, DWORD *out_end) {
    DWORD p = pos;
    if (depth >= PDF_MAX_DEPTH) {
        return pdf_set_err(PDF_ERR_DEPTH, pos);
    }
    if (open_is_dict) {
        if (p + 1u >= len || buf[p] != '<' || buf[p + 1u] != '<') {
            return pdf_set_err(PDF_ERR_SYNTAX, p);
        }
        p += 2u;
    } else {
        if (p >= len || buf[p] != '[') {
            return pdf_set_err(PDF_ERR_SYNTAX, p);
        }
        ++p;
    }

    for (;;) {
        BYTE c;
        p = pdf_skip_ws_comments(buf, len, p);
        if (p >= len) {
            return pdf_set_err(open_is_dict ? PDF_ERR_UNTERM_DICT : PDF_ERR_UNTERM_ARRAY, p);
        }
        c = buf[p];
        if (open_is_dict && c == '>' && p + 1u < len && buf[p + 1u] == '>') {
            *out_end = p + 2u;
            return PDF_OK;
        }
        if (!open_is_dict && c == ']') {
            *out_end = p + 1u;
            return PDF_OK;
        }
        if (c == '(') {
            DWORD e = 0u;
            INT rc = pdf_scan_literal_string(buf, len, p, &e);
            if (rc != PDF_OK) {
                return rc;
            }
            p = e;
            continue;
        }
        if (c == '<') {
            DWORD e = 0u;
            INT rc;
            if (p + 1u < len && buf[p + 1u] == '<') {
                rc = pdf_scan_balanced(buf, len, p, depth + 1u, TRUE, &e);
            } else {
                rc = pdf_scan_hex_string(buf, len, p, &e);
            }
            if (rc != PDF_OK) {
                return rc;
            }
            p = e;
            continue;
        }
        if (c == '[') {
            DWORD e = 0u;
            INT rc = pdf_scan_balanced(buf, len, p, depth + 1u, FALSE, &e);
            if (rc != PDF_OK) {
                return rc;
            }
            p = e;
            continue;
        }
        if (c == '/') {
            DWORD e = 0u;
            INT rc = pdf_scan_name(buf, len, p, &e);
            if (rc != PDF_OK) {
                return rc;
            }
            p = e;
            continue;
        }
        if (c == ']' || c == '>' || c == ')') {
            return pdf_set_err(PDF_ERR_SYNTAX, p);
        }
        if (c == '{' || c == '}') {
            ++p;
            continue;
        }
        while (p < len && !pdf_is_ws(buf[p]) && !pdf_is_delim(buf[p])) {
            ++p;
        }
    }
}

INTERNAL INT pdf_next_tok_internal(const BYTE *buf, DWORD len, DWORD pos,
                                   DWORD *out_type, DWORD *out_start,
                                   DWORD *out_end, DWORD *out_next_pos) {
    DWORD p;
    BYTE c;
    INT rc;
    DWORD e = 0u;

    p = pdf_skip_ws_comments(buf, len, pos);
    if (p >= len) {
        *out_type = PDF_TOK_EOF;
        *out_start = len;
        *out_end = len;
        *out_next_pos = len;
        return PDF_OK;
    }

    c = buf[p];
    *out_start = p;

    if (c == '(') {
        rc = pdf_scan_literal_string(buf, len, p, &e);
        if (rc != PDF_OK) {
            return rc;
        }
        *out_type = PDF_TOK_LIT_STR;
        *out_end = e;
        *out_next_pos = e;
        return PDF_OK;
    }
    if (c == '<') {
        if (p + 1u < len && buf[p + 1u] == '<') {
            rc = pdf_scan_balanced(buf, len, p, 0u, TRUE, &e);
            if (rc != PDF_OK) {
                return rc;
            }
            *out_type = PDF_TOK_DICT;
            *out_end = e;
            *out_next_pos = e;
            return PDF_OK;
        }
        rc = pdf_scan_hex_string(buf, len, p, &e);
        if (rc != PDF_OK) {
            return rc;
        }
        *out_type = PDF_TOK_HEX_STR;
        *out_end = e;
        *out_next_pos = e;
        return PDF_OK;
    }
    if (c == '>') {
        if (p + 1u < len && buf[p + 1u] == '>') {
            *out_type = PDF_TOK_DICT_END;
            *out_end = p + 2u;
            *out_next_pos = p + 2u;
            return PDF_OK;
        }
        return pdf_set_err(PDF_ERR_SYNTAX, p);
    }
    if (c == '[') {
        rc = pdf_scan_balanced(buf, len, p, 0u, FALSE, &e);
        if (rc != PDF_OK) {
            return rc;
        }
        *out_type = PDF_TOK_ARRAY;
        *out_end = e;
        *out_next_pos = e;
        return PDF_OK;
    }
    if (c == ']') {
        *out_type = PDF_TOK_ARRAY_END;
        *out_end = p + 1u;
        *out_next_pos = p + 1u;
        return PDF_OK;
    }
    if (c == '/') {
        rc = pdf_scan_name(buf, len, p, &e);
        if (rc != PDF_OK) {
            return rc;
        }
        *out_type = PDF_TOK_NAME;
        *out_end = e;
        *out_next_pos = e;
        return PDF_OK;
    }
    if (c == ')' || c == '{' || c == '}') {
        *out_type = PDF_TOK_KEYWORD;
        *out_end = p + 1u;
        *out_next_pos = p + 1u;
        return PDF_OK;
    }

    e = p;
    while (e < len && !pdf_is_ws(buf[e]) && !pdf_is_delim(buf[e])) {
        ++e;
    }
    rc = pdf_classify_word(buf, p, e, out_type);
    if (rc != PDF_OK) {
        return rc;
    }
    *out_end = e;
    *out_next_pos = e;
    return PDF_OK;
}

INTERNAL INT pdf_parse_u32_range(const BYTE *buf, DWORD start, DWORD end, DWORD *out_val) {
    uint64_t acc = 0u;
    DWORD i;
    if (start >= end) {
        return PDF_ERR_SYNTAX;
    }
    for (i = start; i < end; ++i) {
        if (!pdf_is_digit(buf[i])) {
            return PDF_ERR_SYNTAX;
        }
        acc = acc * 10u + (uint64_t)(buf[i] - '0');
        if (acc > 0xFFFFFFFFu) {
            return PDF_ERR_OVERFLOW;
        }
    }
    *out_val = (DWORD)acc;
    return PDF_OK;
}

INTERNAL INT pdf_parse_i64_range(const BYTE *buf, DWORD start, DWORD end, int64_t *out_val) {
    DWORD i = start;
    INT neg = FALSE;
    uint64_t acc = 0u;
    uint64_t limit;

    if (start >= end) {
        return PDF_ERR_SYNTAX;
    }
    if (buf[i] == '-') {
        neg = TRUE;
        ++i;
    } else if (buf[i] == '+') {
        ++i;
    }
    if (i >= end) {
        return PDF_ERR_SYNTAX;
    }
    limit = neg ? ((uint64_t)0x7FFFFFFFull * 0x100000000ull + 0x100000000ull)
                : 0x7FFFFFFFFFFFFFFFull;
    while (i < end) {
        DWORD d;
        if (!pdf_is_digit(buf[i])) {
            return PDF_ERR_SYNTAX;
        }
        d = (DWORD)(buf[i] - '0');
        if (acc > (limit - d) / 10u) {
            return PDF_ERR_OVERFLOW;
        }
        acc = acc * 10u + d;
        ++i;
    }
    if (neg) {
        if (acc == 0x8000000000000000ull) {
            *out_val = (int64_t)0x8000000000000000ull;
        } else {
            *out_val = -(int64_t)acc;
        }
    } else {
        *out_val = (int64_t)acc;
    }
    return PDF_OK;
}

/* Parse a PDF value, coalescing "<uint> <uint> R" into PDF_TOK_REF. */
INTERNAL INT pdf_parse_value(const BYTE *buf, DWORD len, DWORD pos,
                             DWORD *out_type, DWORD *out_start,
                             DWORD *out_end, DWORD *out_next_pos) {
    DWORD t1 = 0u, s1 = 0u, e1 = 0u, n1 = 0u;
    INT rc = pdf_next_tok_internal(buf, len, pos, &t1, &s1, &e1, &n1);
    if (rc != PDF_OK) {
        return rc;
    }
    if (t1 == PDF_TOK_INT && buf[s1] != '-' && buf[s1] != '+') {
        DWORD t2 = 0u, s2 = 0u, e2 = 0u, n2 = 0u;
        if (pdf_next_tok_internal(buf, len, n1, &t2, &s2, &e2, &n2) == PDF_OK &&
            t2 == PDF_TOK_INT && buf[s2] != '-' && buf[s2] != '+') {
            DWORD t3 = 0u, s3 = 0u, e3 = 0u, n3 = 0u;
            if (pdf_next_tok_internal(buf, len, n2, &t3, &s3, &e3, &n3) == PDF_OK &&
                t3 == PDF_TOK_KEYWORD && pdf_eq_lit(buf + s3, e3 - s3, "R")) {
                *out_type = PDF_TOK_REF;
                *out_start = s1;
                *out_end = e3;
                *out_next_pos = n3;
                return PDF_OK;
            }
        }
    }
    *out_type = t1;
    *out_start = s1;
    *out_end = e1;
    *out_next_pos = n1;
    return PDF_OK;
}

INTERNAL INT pdf_parse_ref_span(const BYTE *buf, DWORD len, DWORD start, DWORD end,
                                DWORD *out_obj_num, DWORD *out_gen_num) {
    DWORD t = 0u, s = 0u, e = 0u, n = 0u;
    DWORD obj = 0u, gen = 0u;
    if (end > len || start >= end) {
        return PDF_ERR_PARAM;
    }
    if (pdf_next_tok_internal(buf, end, start, &t, &s, &e, &n) != PDF_OK || t != PDF_TOK_INT) {
        return PDF_ERR_SYNTAX;
    }
    if (pdf_parse_u32_range(buf, s, e, &obj) != PDF_OK) {
        return PDF_ERR_SYNTAX;
    }
    if (pdf_next_tok_internal(buf, end, n, &t, &s, &e, &n) != PDF_OK || t != PDF_TOK_INT) {
        return PDF_ERR_SYNTAX;
    }
    if (pdf_parse_u32_range(buf, s, e, &gen) != PDF_OK) {
        return PDF_ERR_SYNTAX;
    }
    if (pdf_next_tok_internal(buf, end, n, &t, &s, &e, &n) != PDF_OK ||
        t != PDF_TOK_KEYWORD || !pdf_eq_lit(buf + s, e - s, "R")) {
        return PDF_ERR_SYNTAX;
    }
    *out_obj_num = obj;
    *out_gen_num = gen;
    return PDF_OK;
}

/* ---- Decoders (internal) ---- */

INTERNAL INT pdf_decode_name_internal(const BYTE *buf, DWORD len, DWORD start, DWORD end,
                                      BYTE *out, DWORD out_cap) {
    DWORD p;
    DWORD w = 0u;
    if (!buf || !out || start >= end || end > len || buf[start] != '/') {
        return pdf_set_err(PDF_ERR_BAD_NAME, start);
    }
    p = start + 1u;
    while (p < end) {
        BYTE c = buf[p];
        if (c == '#') {
            INT h1, h2;
            if (p + 2u >= end) {
                return pdf_set_err(PDF_ERR_BAD_NAME, p);
            }
            h1 = pdf_hex_val(buf[p + 1u]);
            h2 = pdf_hex_val(buf[p + 2u]);
            if (h1 < 0 || h2 < 0 || (h1 == 0 && h2 == 0)) {
                return pdf_set_err(PDF_ERR_BAD_NAME, p);
            }
            if (w >= out_cap) {
                return pdf_set_err(PDF_ERR_CAPACITY, p);
            }
            out[w++] = (BYTE)((h1 << 4) | h2);
            p += 3u;
            continue;
        }
        if (w >= out_cap) {
            return pdf_set_err(PDF_ERR_CAPACITY, p);
        }
        out[w++] = c;
        ++p;
    }
    if (w < out_cap) {
        out[w] = 0u;
    }
    return (INT)w;
}

INTERNAL INT pdf_decode_lit_str_internal(const BYTE *buf, DWORD len, DWORD start, DWORD end,
                                         BYTE *out, DWORD out_cap) {
    DWORD p;
    DWORD w = 0u;
    DWORD depth = 1u;

    if (!buf || !out || start + 2u > end || end > len ||
        buf[start] != '(' || buf[end - 1u] != ')') {
        return pdf_set_err(PDF_ERR_UNTERM_STR, start);
    }
    p = start + 1u;
    while (p < end) {
        BYTE c = buf[p];
        if (c == '\\') {
            BYTE e;
            ++p;
            if (p >= end) {
                return pdf_set_err(PDF_ERR_UNTERM_STR, p);
            }
            e = buf[p];
            if (e == '\r') {
                ++p;
                if (p < end && buf[p] == '\n') {
                    ++p;
                }
                continue;
            }
            if (e == '\n') {
                ++p;
                continue;
            }
            if (e >= '0' && e <= '7') {
                DWORD val = (DWORD)(e - '0');
                DWORD digits = 1u;
                ++p;
                while (digits < 3u && p < end && buf[p] >= '0' && buf[p] <= '7') {
                    val = val * 8u + (DWORD)(buf[p] - '0');
                    ++p;
                    ++digits;
                }
                if (w >= out_cap) {
                    return pdf_set_err(PDF_ERR_CAPACITY, p);
                }
                out[w++] = (BYTE)(val & 0xFFu);
                continue;
            }
            {
                BYTE mapped = e;
                if (e == 'n') mapped = 0x0Au;
                else if (e == 'r') mapped = 0x0Du;
                else if (e == 't') mapped = 0x09u;
                else if (e == 'b') mapped = 0x08u;
                else if (e == 'f') mapped = 0x0Cu;
                else if (e == '(') mapped = '(';
                else if (e == ')') mapped = ')';
                else if (e == '\\') mapped = '\\';
                if (w >= out_cap) {
                    return pdf_set_err(PDF_ERR_CAPACITY, p);
                }
                out[w++] = mapped;
                ++p;
                continue;
            }
        }
        if (c == '(') {
            ++depth;
            if (w >= out_cap) {
                return pdf_set_err(PDF_ERR_CAPACITY, p);
            }
            out[w++] = c;
            ++p;
            continue;
        }
        if (c == ')') {
            --depth;
            if (depth == 0u) {
                break;
            }
            if (w >= out_cap) {
                return pdf_set_err(PDF_ERR_CAPACITY, p);
            }
            out[w++] = c;
            ++p;
            continue;
        }
        if (c == '\r') {
            ++p;
            if (p < end && buf[p] == '\n') {
                ++p;
            }
            if (w >= out_cap) {
                return pdf_set_err(PDF_ERR_CAPACITY, p);
            }
            out[w++] = 0x0Au;
            continue;
        }
        if (w >= out_cap) {
            return pdf_set_err(PDF_ERR_CAPACITY, p);
        }
        out[w++] = c;
        ++p;
    }
    if (depth != 0u) {
        return pdf_set_err(PDF_ERR_UNTERM_STR, start);
    }
    if (w < out_cap) {
        out[w] = 0u;
    }
    return (INT)w;
}

INTERNAL INT pdf_decode_hex_str_internal(const BYTE *buf, DWORD len, DWORD start, DWORD end,
                                         BYTE *out, DWORD out_cap) {
    DWORD p;
    DWORD w = 0u;
    INT hi = -1;

    if (!buf || !out || start + 2u > end || end > len ||
        buf[start] != '<' || buf[end - 1u] != '>') {
        return pdf_set_err(PDF_ERR_UNTERM_HEX, start);
    }
    p = start + 1u;
    while (p < end - 1u) {
        BYTE c = buf[p];
        INT v;
        if (pdf_is_ws(c)) {
            ++p;
            continue;
        }
        v = pdf_hex_val(c);
        if (v < 0) {
            return pdf_set_err(PDF_ERR_UNTERM_HEX, p);
        }
        if (hi < 0) {
            hi = v;
        } else {
            if (w >= out_cap) {
                return pdf_set_err(PDF_ERR_CAPACITY, p);
            }
            out[w++] = (BYTE)((hi << 4) | v);
            hi = -1;
        }
        ++p;
    }
    if (hi >= 0) {
        if (w >= out_cap) {
            return pdf_set_err(PDF_ERR_CAPACITY, p);
        }
        out[w++] = (BYTE)(hi << 4);
    }
    if (w < out_cap) {
        out[w] = 0u;
    }
    return (INT)w;
}

/* ---- Xref table helpers ---- */

INTERNAL INT pdf_xref_find_slot(DWORD obj_num) {
    DWORD i;
    for (i = 0u; i < g_state.xref_count; ++i) {
        if (g_xref[i].obj_num == obj_num) {
            return (INT)i;
        }
    }
    return -1;
}

INTERNAL INT pdf_xref_add_entry(DWORD obj_num, DWORD offset, DWORD gen_num, BYTE in_use) {
    INT existing = pdf_xref_find_slot(obj_num);
    if (existing >= 0) {
        /* Newer incremental update entries already exist; keep the newest. */
        return PDF_OK;
    }
    if (g_state.xref_count >= PDF_MAX_XREF_ENTRIES) {
        return pdf_set_err(PDF_ERR_CAPACITY, offset);
    }
    g_xref[g_state.xref_count].obj_num = obj_num;
    g_xref[g_state.xref_count].offset = offset;
    g_xref[g_state.xref_count].gen_num = gen_num;
    g_xref[g_state.xref_count].in_use = in_use;
    g_xref[g_state.xref_count].pad[0] = 0u;
    g_xref[g_state.xref_count].pad[1] = 0u;
    g_xref[g_state.xref_count].pad[2] = 0u;
    ++g_state.xref_count;
    return PDF_OK;
}

/* ---- Internal dict lookup ---- */

INTERNAL INT pdf_dict_find_key_internal(const BYTE *buf, DWORD len,
                                        DWORD dict_start, DWORD dict_end,
                                        const BYTE *key, DWORD key_len,
                                        DWORD *out_val_type,
                                        DWORD *out_val_start,
                                        DWORD *out_val_end) {
    DWORD p;
    DWORD norm_len = key_len;
    const BYTE *norm_key = key;

    if (!buf || !key || dict_end > len || dict_start + 4u > dict_end) {
        return PDF_ERR_PARAM;
    }
    if (buf[dict_start] != '<' || buf[dict_start + 1u] != '<' ||
        buf[dict_end - 2u] != '>' || buf[dict_end - 1u] != '>') {
        return pdf_set_err(PDF_ERR_SYNTAX, dict_start);
    }
    if (norm_len > 0u && norm_key[0] == '/') {
        ++norm_key;
        --norm_len;
    }

    p = dict_start + 2u;
    dict_end -= 2u;

    for (;;) {
        DWORD kt = 0u, ks = 0u, ke = 0u, kn = 0u;
        DWORD vt = 0u, vs = 0u, ve = 0u, vn = 0u;
        INT decoded_len;
        INT rc;

        p = pdf_skip_ws_comments(buf, dict_end, p);
        if (p >= dict_end) {
            return PDF_ERR_NOT_FOUND;
        }
        rc = pdf_next_tok_internal(buf, dict_end, p, &kt, &ks, &ke, &kn);
        if (rc != PDF_OK) {
            return rc;
        }
        if (kt == PDF_TOK_EOF) {
            return PDF_ERR_NOT_FOUND;
        }
        if (kt != PDF_TOK_NAME) {
            return pdf_set_err(PDF_ERR_SYNTAX, ks);
        }

        rc = pdf_parse_value(buf, dict_end, kn, &vt, &vs, &ve, &vn);
        if (rc != PDF_OK) {
            return rc;
        }
        if (vt == PDF_TOK_EOF) {
            return pdf_set_err(PDF_ERR_SYNTAX, kn);
        }

        decoded_len = pdf_decode_name_internal(buf, len, ks, ke, g_key_tmp, PDF_KEY_TMP_CAP);
        if (decoded_len >= 0 && pdf_bytes_eq(g_key_tmp, (DWORD)decoded_len, norm_key, norm_len)) {
            if (out_val_type) *out_val_type = vt;
            if (out_val_start) *out_val_start = vs;
            if (out_val_end) *out_val_end = ve;
            return PDF_OK;
        }
        p = vn;
    }
}

INTERNAL INT pdf_parse_trailer_dict(const BYTE *buf, DWORD len, DWORD dict_start, DWORD dict_end,
                                    pdf_trailer_t *tr, INT is_primary) {
    DWORD vt = 0u, vs = 0u, ve = 0u;
    INT rc;

    /* /Size */
    if (!tr->has_size) {
        rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end,
                                        (const BYTE *)"Size", 4u, &vt, &vs, &ve);
        if (rc == PDF_OK && vt == PDF_TOK_INT) {
            int64_t sz = 0;
            if (pdf_parse_i64_range(buf, vs, ve, &sz) == PDF_OK && sz >= 0 && sz <= 0x7FFFFFFF) {
                tr->has_size = TRUE;
                tr->size = (INT)sz;
            } else {
                return pdf_set_err(PDF_ERR_TRAILER, vs);
            }
        } else if (is_primary) {
            return pdf_set_err(PDF_ERR_TRAILER, dict_start);
        }
    }

    /* /Root */
    if (!tr->has_root) {
        rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end,
                                        (const BYTE *)"Root", 4u, &vt, &vs, &ve);
        if (rc == PDF_OK && vt == PDF_TOK_REF) {
            DWORD obj = 0u, gen = 0u;
            if (pdf_parse_ref_span(buf, len, vs, ve, &obj, &gen) == PDF_OK) {
                tr->has_root = TRUE;
                tr->root_obj = obj;
                tr->root_gen = gen;
            }
        }
    }

    /* /Prev (always read from the current trailer so caller can chain) */
    tr->has_prev = FALSE;
    tr->prev_offset = 0u;
    rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end,
                                    (const BYTE *)"Prev", 4u, &vt, &vs, &ve);
    if (rc == PDF_OK && vt == PDF_TOK_INT) {
        DWORD prev_off = 0u;
        if (pdf_parse_u32_range(buf, vs, ve, &prev_off) == PDF_OK) {
            tr->has_prev = TRUE;
            tr->prev_offset = prev_off;
        } else {
            return pdf_set_err(PDF_ERR_TRAILER, vs);
        }
    }

    /* /Info */
    if (!tr->has_info) {
        rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end,
                                        (const BYTE *)"Info", 4u, &vt, &vs, &ve);
        if (rc == PDF_OK && vt == PDF_TOK_REF) {
            DWORD obj = 0u, gen = 0u;
            if (pdf_parse_ref_span(buf, len, vs, ve, &obj, &gen) == PDF_OK) {
                tr->has_info = TRUE;
                tr->info_obj = obj;
                tr->info_gen = gen;
            }
        }
    }

    /* /ID */
    if (!tr->has_id) {
        rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end,
                                        (const BYTE *)"ID", 2u, &vt, &vs, &ve);
        if (rc == PDF_OK && vt == PDF_TOK_ARRAY && vs + 2u <= ve) {
            DWORD p = vs + 1u;
            DWORD aend = ve - 1u;
            DWORD idx;
            INT ok_count = 0;
            for (idx = 0u; idx < 2u; ++idx) {
                DWORD et = 0u, es = 0u, ee = 0u, en = 0u;
                BYTE *dst = (idx == 0u) ? tr->id0 : tr->id1;
                DWORD *dlen = (idx == 0u) ? &tr->id0_len : &tr->id1_len;
                INT nbytes = -1;
                if (pdf_parse_value(buf, aend, p, &et, &es, &ee, &en) != PDF_OK) {
                    break;
                }
                if (et == PDF_TOK_HEX_STR) {
                    nbytes = pdf_decode_hex_str_internal(buf, len, es, ee, dst, PDF_MAX_ID_LEN);
                } else if (et == PDF_TOK_LIT_STR) {
                    nbytes = pdf_decode_lit_str_internal(buf, len, es, ee, dst, PDF_MAX_ID_LEN);
                }
                if (nbytes >= 0) {
                    *dlen = (DWORD)nbytes;
                    ++ok_count;
                }
                p = en;
            }
            if (ok_count == 2) {
                tr->has_id = TRUE;
            }
        }
    }

    /* /Encrypt */
    if (!tr->has_encrypt) {
        rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end,
                                        (const BYTE *)"Encrypt", 7u, &vt, &vs, &ve);
        if (rc == PDF_OK) {
            tr->has_encrypt = TRUE;
        }
    }

    return PDF_OK;
}

INTERNAL INT pdf_parse_xref_section(const BYTE *buf, DWORD len, DWORD offset,
                                    INT is_primary, DWORD *out_has_prev, DWORD *out_prev_off) {
    DWORD t = 0u, s = 0u, e = 0u, p = 0u;
    DWORD t2 = 0u, s2 = 0u, e2 = 0u, p2 = 0u;
    INT rc;
    DWORD subsections_here = 0u;

    *out_has_prev = 0u;
    *out_prev_off = 0u;

    if (offset >= len) {
        return pdf_set_err(PDF_ERR_XREF, offset);
    }

    rc = pdf_next_tok_internal(buf, len, offset, &t, &s, &e, &p);
    if (rc != PDF_OK || t != PDF_TOK_KEYWORD || !pdf_eq_lit(buf + s, e - s, "xref")) {
        return pdf_set_err(PDF_ERR_XREF, offset);
    }

    for (;;) {
        DWORD first_obj = 0u;
        DWORD count = 0u;
        DWORD i;

        rc = pdf_next_tok_internal(buf, len, p, &t, &s, &e, &p);
        if (rc != PDF_OK) {
            return rc;
        }
        if (t == PDF_TOK_KEYWORD && pdf_eq_lit(buf + s, e - s, "trailer")) {
            if (subsections_here == 0u) {
                return pdf_set_err(PDF_ERR_XREF, s);
            }
            break;
        }
        if (t != PDF_TOK_INT) {
            return pdf_set_err(PDF_ERR_XREF, s);
        }
        if (pdf_parse_u32_range(buf, s, e, &first_obj) != PDF_OK) {
            return pdf_set_err(PDF_ERR_XREF, s);
        }

        rc = pdf_next_tok_internal(buf, len, p, &t2, &s2, &e2, &p2);
        if (rc != PDF_OK || t2 != PDF_TOK_INT) {
            return pdf_set_err(PDF_ERR_XREF, s2);
        }
        if (pdf_parse_u32_range(buf, s2, e2, &count) != PDF_OK) {
            return pdf_set_err(PDF_ERR_XREF, s2);
        }
        p = p2;
        ++subsections_here;
        ++g_state.subsection_count;

        for (i = 0u; i < count; ++i) {
            DWORD off_val = 0u;
            DWORD gen_val = 0u;
            DWORD d;
            BYTE flag;
            DWORD entry_start;

            p = pdf_skip_ws_comments(buf, len, p);
            entry_start = p;
            if (p + 18u > len) {
                return pdf_set_err(PDF_ERR_XREF_ENTRY, p);
            }

            /* 10-digit byte offset */
            for (d = 0u; d < 10u; ++d) {
                if (!pdf_is_digit(buf[p + d])) {
                    return pdf_set_err(PDF_ERR_XREF_ENTRY, p + d);
                }
            }
            if (pdf_parse_u32_range(buf, p, p + 10u, &off_val) != PDF_OK) {
                return pdf_set_err(PDF_ERR_XREF_ENTRY, p);
            }
            if (buf[p + 10u] != ' ') {
                return pdf_set_err(PDF_ERR_XREF_ENTRY, p + 10u);
            }

            /* 5-digit generation number */
            for (d = 0u; d < 5u; ++d) {
                if (!pdf_is_digit(buf[p + 11u + d])) {
                    return pdf_set_err(PDF_ERR_XREF_ENTRY, p + 11u + d);
                }
            }
            if (pdf_parse_u32_range(buf, p + 11u, p + 16u, &gen_val) != PDF_OK) {
                return pdf_set_err(PDF_ERR_XREF_ENTRY, p + 11u);
            }
            if (buf[p + 16u] != ' ') {
                return pdf_set_err(PDF_ERR_XREF_ENTRY, p + 16u);
            }

            flag = buf[p + 17u];
            if (flag != 'n' && flag != 'f') {
                return pdf_set_err(PDF_ERR_XREF_ENTRY, p + 17u);
            }
            p += 18u;

            /* Two-byte EOL sequence: SP LF, SP CR, or CR LF (tolerate single LF/CR). */
            if (p < len && buf[p] == ' ') {
                ++p;
                if (p < len && pdf_is_eol(buf[p])) {
                    ++p;
                }
            } else if (p < len && buf[p] == '\r') {
                ++p;
                if (p < len && buf[p] == '\n') {
                    ++p;
                }
            } else if (p < len && buf[p] == '\n') {
                ++p;
            } else {
                return pdf_set_err(PDF_ERR_XREF_ENTRY, entry_start);
            }

            rc = pdf_xref_add_entry(first_obj + i, off_val, gen_val,
                                    (BYTE)(flag == 'n' ? 1u : 0u));
            if (rc != PDF_OK) {
                return rc;
            }
        }
    }

    /* Parse trailer dictionary immediately after "trailer" keyword. */
    rc = pdf_next_tok_internal(buf, len, p, &t, &s, &e, &p);
    if (rc != PDF_OK || t != PDF_TOK_DICT) {
        return pdf_set_err(PDF_ERR_TRAILER, s);
    }
    rc = pdf_parse_trailer_dict(buf, len, s, e, &g_state.trailer, is_primary);
    if (rc != PDF_OK) {
        return rc;
    }
    ++g_state.trailer_count;
    if (g_state.trailer.has_prev) {
        *out_has_prev = 1u;
        *out_prev_off = g_state.trailer.prev_offset;
    }
    return PDF_OK;
}

/* Forward declaration for indirect /Length resolution */
INTERNAL INT pdf_parse_indirect_obj_internal(const BYTE *buf, DWORD len, DWORD offset,
                                             DWORD depth,
                                             DWORD *out_obj_num, DWORD *out_gen_num,
                                             DWORD *out_val_type, DWORD *out_val_start,
                                             DWORD *out_val_end, DWORD *out_has_stream,
                                             DWORD *out_stream_start, DWORD *out_stream_len,
                                             DWORD *out_end_pos);

INTERNAL INT pdf_resolve_stream_length(const BYTE *buf, DWORD len,
                                       DWORD dict_start, DWORD dict_end,
                                       DWORD depth, DWORD *out_stream_len) {
    DWORD vt = 0u, vs = 0u, ve = 0u;
    INT rc;

    rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end,
                                    (const BYTE *)"Length", 6u, &vt, &vs, &ve);
    if (rc != PDF_OK) {
        return pdf_set_err(PDF_ERR_BAD_STREAM, dict_start);
    }
    if (vt == PDF_TOK_INT) {
        int64_t lv = 0;
        if (pdf_parse_i64_range(buf, vs, ve, &lv) != PDF_OK || lv < 0 || lv > (int64_t)len) {
            return pdf_set_err(PDF_ERR_BAD_STREAM, vs);
        }
        *out_stream_len = (DWORD)lv;
        return PDF_OK;
    }
    if (vt == PDF_TOK_REF && depth < PDF_MAX_DEPTH && g_state.xref_count > 0u) {
        DWORD robj = 0u, rgen = 0u;
        INT slot;
        if (pdf_parse_ref_span(buf, len, vs, ve, &robj, &rgen) != PDF_OK) {
            return pdf_set_err(PDF_ERR_BAD_STREAM, vs);
        }
        slot = pdf_xref_find_slot(robj);
        if (slot < 0 || !g_xref[slot].in_use) {
            return pdf_set_err(PDF_ERR_BAD_STREAM, vs);
        }
        {
            DWORD o2 = 0u, g2 = 0u, vt2 = 0u, vs2 = 0u, ve2 = 0u;
            DWORD hs2 = 0u, ss2 = 0u, sl2 = 0u, ep2 = 0u;
            int64_t lv = 0;
            rc = pdf_parse_indirect_obj_internal(buf, len, g_xref[slot].offset, depth + 1u,
                                                 &o2, &g2, &vt2, &vs2, &ve2,
                                                 &hs2, &ss2, &sl2, &ep2);
            if (rc != PDF_OK || vt2 != PDF_TOK_INT || hs2 != 0u) {
                return pdf_set_err(PDF_ERR_BAD_STREAM, vs);
            }
            if (pdf_parse_i64_range(buf, vs2, ve2, &lv) != PDF_OK || lv < 0 || lv > (int64_t)len) {
                return pdf_set_err(PDF_ERR_BAD_STREAM, vs2);
            }
            *out_stream_len = (DWORD)lv;
            return PDF_OK;
        }
    }
    return pdf_set_err(PDF_ERR_BAD_STREAM, vs);
}

INTERNAL INT pdf_parse_indirect_obj_internal(const BYTE *buf, DWORD len, DWORD offset,
                                             DWORD depth,
                                             DWORD *out_obj_num, DWORD *out_gen_num,
                                             DWORD *out_val_type, DWORD *out_val_start,
                                             DWORD *out_val_end, DWORD *out_has_stream,
                                             DWORD *out_stream_start, DWORD *out_stream_len,
                                             DWORD *out_end_pos) {
    DWORD t = 0u, s = 0u, e = 0u, p = 0u;
    DWORD obj_num = 0u, gen_num = 0u;
    DWORD vt = 0u, vs = 0u, ve = 0u, vn = 0u;
    DWORD has_stream = 0u;
    DWORD stream_start = 0u;
    DWORD stream_len = 0u;
    INT rc;

    if (!buf || offset >= len) {
        return pdf_set_err(PDF_ERR_BAD_OBJ, offset);
    }
    if (depth >= PDF_MAX_DEPTH) {
        return pdf_set_err(PDF_ERR_DEPTH, offset);
    }

    /* "<obj_num> <gen_num> obj" */
    rc = pdf_next_tok_internal(buf, len, offset, &t, &s, &e, &p);
    if (rc != PDF_OK || t != PDF_TOK_INT || pdf_parse_u32_range(buf, s, e, &obj_num) != PDF_OK) {
        return pdf_set_err(PDF_ERR_BAD_OBJ, offset);
    }
    rc = pdf_next_tok_internal(buf, len, p, &t, &s, &e, &p);
    if (rc != PDF_OK || t != PDF_TOK_INT || pdf_parse_u32_range(buf, s, e, &gen_num) != PDF_OK) {
        return pdf_set_err(PDF_ERR_BAD_OBJ, p);
    }
    rc = pdf_next_tok_internal(buf, len, p, &t, &s, &e, &p);
    if (rc != PDF_OK || t != PDF_TOK_KEYWORD || !pdf_eq_lit(buf + s, e - s, "obj")) {
        return pdf_set_err(PDF_ERR_BAD_OBJ, s);
    }

    /* Parse object body value */
    rc = pdf_parse_value(buf, len, p, &vt, &vs, &ve, &vn);
    if (rc != PDF_OK) {
        return rc;
    }
    if (vt == PDF_TOK_KEYWORD && pdf_eq_lit(buf + vs, ve - vs, "endobj")) {
        /* Empty indirect object (treated as null) */
        vt = PDF_TOK_NULL;
        p = vn;
    } else {
        p = vn;
        /* Check for stream / endstream */
        rc = pdf_next_tok_internal(buf, len, p, &t, &s, &e, &vn);
        if (rc != PDF_OK) {
            return rc;
        }
        if (t == PDF_TOK_KEYWORD && pdf_eq_lit(buf + s, e - s, "stream")) {
            DWORD data_pos = e;
            DWORD slen = 0u;
            if (vt != PDF_TOK_DICT) {
                return pdf_set_err(PDF_ERR_BAD_STREAM, s);
            }
            /* ISO 32000-1 7.3.8.1: stream keyword followed by CRLF or LF (not bare CR). */
            if (data_pos + 1u < len && buf[data_pos] == '\r' && buf[data_pos + 1u] == '\n') {
                data_pos += 2u;
            } else if (data_pos < len && buf[data_pos] == '\n') {
                data_pos += 1u;
            } else {
                return pdf_set_err(PDF_ERR_BAD_STREAM, data_pos);
            }

            rc = pdf_resolve_stream_length(buf, len, vs, ve, depth, &slen);
            if (rc != PDF_OK) {
                return rc;
            }
            if (data_pos > len || slen > len - data_pos) {
                return pdf_set_err(PDF_ERR_BAD_STREAM, data_pos);
            }
            stream_start = data_pos;
            stream_len = slen;
            has_stream = 1u;

            p = data_pos + slen;
            /* Allow optional EOL before endstream */
            if (p + 1u < len && buf[p] == '\r' && buf[p + 1u] == '\n') {
                p += 2u;
            } else if (p < len && (buf[p] == '\n' || buf[p] == '\r')) {
                p += 1u;
            }
            rc = pdf_next_tok_internal(buf, len, p, &t, &s, &e, &p);
            if (rc != PDF_OK || t != PDF_TOK_KEYWORD || !pdf_eq_lit(buf + s, e - s, "endstream")) {
                return pdf_set_err(PDF_ERR_NO_ENDSTREAM, data_pos + slen);
            }

            /* Next must be endobj */
            rc = pdf_next_tok_internal(buf, len, p, &t, &s, &e, &p);
            if (rc != PDF_OK || t != PDF_TOK_KEYWORD || !pdf_eq_lit(buf + s, e - s, "endobj")) {
                return pdf_set_err(PDF_ERR_NO_ENDOBJ, p);
            }
        } else if (t == PDF_TOK_KEYWORD && pdf_eq_lit(buf + s, e - s, "endobj")) {
            p = vn;
        } else {
            return pdf_set_err(PDF_ERR_NO_ENDOBJ, s);
        }
    }

    if (out_obj_num) *out_obj_num = obj_num;
    if (out_gen_num) *out_gen_num = gen_num;
    if (out_val_type) *out_val_type = vt;
    if (out_val_start) *out_val_start = vs;
    if (out_val_end) *out_val_end = ve;
    if (out_has_stream) *out_has_stream = has_stream;
    if (out_stream_start) *out_stream_start = stream_start;
    if (out_stream_len) *out_stream_len = stream_len;
    if (out_end_pos) *out_end_pos = p;

    g_state.last_obj_num = obj_num;
    g_state.last_gen_num = gen_num;
    g_state.last_val_type = vt;
    g_state.last_val_start = vs;
    g_state.last_val_end = ve;
    g_state.last_has_stream = has_stream;
    g_state.last_stream_offset = stream_start;
    g_state.last_stream_len = stream_len;
    return PDF_OK;
}

/* ============================================================================
 * Exported WASM API
 * ============================================================================ */

WASM_EXPORT BYTE *pdf_get_input_buf(void) {
    return g_input_buf;
}

WASM_EXPORT DWORD pdf_get_input_buf_cap(void) {
    return PDF_INPUT_CAP;
}

WASM_EXPORT BYTE *pdf_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD pdf_get_out_buf_cap(void) {
    return PDF_OUT_CAP;
}

WASM_EXPORT void pdf_reset(void) {
    pdf_memzero(&g_state, (DWORD)sizeof(g_state));
    g_state.page_count = -1;
}

WASM_EXPORT INT pdf_parse_header(const BYTE *buf, DWORD len,
                                 DWORD *out_major, DWORD *out_minor,
                                 DWORD *out_offset) {
    DWORD limit;
    DWORD i;

    if (!buf || len < 8u) {
        return pdf_set_err(PDF_ERR_HEADER, 0u);
    }
    limit = (len < PDF_HEADER_SCAN_LIMIT) ? len : PDF_HEADER_SCAN_LIMIT;
    if (limit < 8u) {
        return pdf_set_err(PDF_ERR_HEADER, 0u);
    }

    for (i = 0u; i + 8u <= limit; ++i) {
        if (buf[i] == '%' && buf[i + 1u] == 'P' && buf[i + 2u] == 'D' &&
            buf[i + 3u] == 'F' && buf[i + 4u] == '-' && buf[i + 6u] == '.') {
            BYTE maj_c = buf[i + 5u];
            BYTE min_c = buf[i + 7u];
            if ((maj_c == '1' && min_c >= '0' && min_c <= '7') ||
                (maj_c == '2' && min_c == '0')) {
                DWORD after = i + 8u;
                if (after >= len || pdf_is_eol(buf[after]) ||
                    pdf_is_ws(buf[after]) || buf[after] == '%') {
                    DWORD maj = (DWORD)(maj_c - '0');
                    DWORD min = (DWORD)(min_c - '0');
                    if (out_major) *out_major = maj;
                    if (out_minor) *out_minor = min;
                    if (out_offset) *out_offset = i;
                    return PDF_OK;
                }
            }
        }
    }
    return pdf_set_err(PDF_ERR_HEADER, 0u);
}

WASM_EXPORT INT pdf_find_eof(const BYTE *buf, DWORD len, DWORD *out_eof_offset) {
    DWORD end;
    DWORD min_pos;
    DWORD i;

    if (!buf || len < 5u) {
        return pdf_set_err(PDF_ERR_EOF_MARKER, 0u);
    }

    /* Trim trailing PDF whitespace */
    end = len;
    while (end > 0u && pdf_is_ws(buf[end - 1u])) {
        --end;
    }
    if (end < 5u) {
        return pdf_set_err(PDF_ERR_EOF_MARKER, 0u);
    }

    min_pos = (end > PDF_TAIL_SCAN_LIMIT) ? (end - PDF_TAIL_SCAN_LIMIT) : 0u;
    i = end - 5u;
    for (;;) {
        if (buf[i] == '%' && buf[i + 1u] == '%' && buf[i + 2u] == 'E' &&
            buf[i + 3u] == 'O' && buf[i + 4u] == 'F') {
            DWORD after = i + 5u;
            if (after == end) {
                if (out_eof_offset) *out_eof_offset = i;
                return PDF_OK;
            }
        }
        if (i == min_pos) {
            break;
        }
        --i;
    }
    return pdf_set_err(PDF_ERR_EOF_MARKER, min_pos);
}

WASM_EXPORT INT pdf_find_startxref(const BYTE *buf, DWORD len, DWORD *out_startxref) {
    DWORD eof_off = 0u;
    DWORD min_pos;
    DWORD i;
    INT rc;

    rc = pdf_find_eof(buf, len, &eof_off);
    if (rc != PDF_OK) {
        return rc;
    }
    if (eof_off < 11u) {
        return pdf_set_err(PDF_ERR_STARTXREF, 0u);
    }
    min_pos = (eof_off > PDF_TAIL_SCAN_LIMIT) ? (eof_off - PDF_TAIL_SCAN_LIMIT) : 0u;
    i = eof_off - 9u;
    for (;;) {
        if (buf[i] == 's' && buf[i + 1u] == 't' && buf[i + 2u] == 'a' &&
            buf[i + 3u] == 'r' && buf[i + 4u] == 't' && buf[i + 5u] == 'x' &&
            buf[i + 6u] == 'r' && buf[i + 7u] == 'e' && buf[i + 8u] == 'f') {
            DWORD p = pdf_skip_ws(buf, eof_off, i + 9u);
            DWORD dstart = p;
            DWORD val = 0u;
            if (p > i + 9u) {
                while (p < eof_off && pdf_is_digit(buf[p])) {
                    ++p;
                }
                if (p > dstart && pdf_parse_u32_range(buf, dstart, p, &val) == PDF_OK) {
                    p = pdf_skip_ws(buf, eof_off, p);
                    if (p == eof_off) {
                        if (val >= len) {
                            return pdf_set_err(PDF_ERR_STARTXREF, dstart);
                        }
                        if (out_startxref) *out_startxref = val;
                        return PDF_OK;
                    }
                }
            }
        }
        if (i == min_pos) {
            break;
        }
        --i;
    }
    return pdf_set_err(PDF_ERR_STARTXREF, min_pos);
}

WASM_EXPORT INT pdf_parse_xref_at(const BYTE *buf, DWORD len, DWORD offset) {
    DWORD has_prev = 0u;
    DWORD prev_off = 0u;
    if (!buf || offset >= len) {
        return pdf_set_err(PDF_ERR_PARAM, offset);
    }
    pdf_reset();
    g_state.buf = buf;
    g_state.len = len;
    return pdf_parse_xref_section(buf, len, offset, TRUE, &has_prev, &prev_off);
}

WASM_EXPORT INT pdf_load_document(const BYTE *buf, DWORD len) {
    DWORD maj = 0u, min = 0u, hoff = 0u;
    DWORD eof_off = 0u;
    DWORD sxref = 0u;
    DWORD cur_off;
    DWORD depth = 0u;
    INT rc;

    if (!buf || len == 0u) {
        return pdf_set_err(PDF_ERR_PARAM, 0u);
    }

    pdf_reset();
    g_state.buf = buf;
    g_state.len = len;

    rc = pdf_parse_header(buf, len, &maj, &min, &hoff);
    if (rc != PDF_OK) {
        return rc;
    }
    g_state.major = maj;
    g_state.minor = min;
    g_state.header_offset = hoff;

    rc = pdf_find_eof(buf, len, &eof_off);
    if (rc != PDF_OK) {
        return rc;
    }
    g_state.eof_offset = eof_off;

    rc = pdf_find_startxref(buf, len, &sxref);
    if (rc != PDF_OK) {
        return rc;
    }
    g_state.startxref = sxref;

    cur_off = sxref;
    for (;;) {
        DWORD k;
        DWORD has_prev = 0u;
        DWORD prev_off = 0u;

        if (depth >= PDF_MAX_PREV_DEPTH) {
            return pdf_set_err(PDF_ERR_CYCLE, cur_off);
        }
        for (k = 0u; k < g_state.visited_count; ++k) {
            if (g_state.visited_xrefs[k] == cur_off) {
                return pdf_set_err(PDF_ERR_CYCLE, cur_off);
            }
        }
        g_state.visited_xrefs[g_state.visited_count++] = cur_off;

        rc = pdf_parse_xref_section(buf, len, cur_off, (depth == 0u), &has_prev, &prev_off);
        if (rc != PDF_OK) {
            return rc;
        }
        if (!has_prev) {
            break;
        }
        cur_off = prev_off;
        ++depth;
    }

    if (!g_state.trailer.has_size || g_state.trailer.size <= 0) {
        return pdf_set_err(PDF_ERR_TRAILER, sxref);
    }
    if (!g_state.trailer.has_root) {
        return pdf_set_err(PDF_ERR_TRAILER, sxref);
    }

    g_state.doc_loaded = TRUE;
    return PDF_OK;
}

WASM_EXPORT INT pdf_get_version_major(void) { return (INT)g_state.major; }
WASM_EXPORT INT pdf_get_version_minor(void) { return (INT)g_state.minor; }
WASM_EXPORT DWORD pdf_get_header_offset(void) { return g_state.header_offset; }
WASM_EXPORT DWORD pdf_get_eof_offset(void) { return g_state.eof_offset; }
WASM_EXPORT DWORD pdf_get_startxref(void) { return g_state.startxref; }
WASM_EXPORT DWORD pdf_get_xref_entry_count(void) { return g_state.xref_count; }
WASM_EXPORT DWORD pdf_get_xref_subsection_count(void) { return g_state.subsection_count; }
WASM_EXPORT DWORD pdf_get_trailer_count(void) { return g_state.trailer_count; }
WASM_EXPORT INT pdf_get_trailer_size(void) { return g_state.trailer.has_size ? g_state.trailer.size : -1; }
WASM_EXPORT INT pdf_get_trailer_root_obj(void) { return g_state.trailer.has_root ? (INT)g_state.trailer.root_obj : -1; }
WASM_EXPORT INT pdf_get_trailer_root_gen(void) { return g_state.trailer.has_root ? (INT)g_state.trailer.root_gen : -1; }
WASM_EXPORT INT pdf_get_trailer_prev(void) { return g_state.trailer.has_prev ? (INT)g_state.trailer.prev_offset : -1; }
WASM_EXPORT INT pdf_get_trailer_info_obj(void) { return g_state.trailer.has_info ? (INT)g_state.trailer.info_obj : -1; }
WASM_EXPORT INT pdf_get_trailer_info_gen(void) { return g_state.trailer.has_info ? (INT)g_state.trailer.info_gen : -1; }
WASM_EXPORT INT pdf_has_trailer_id(void) { return g_state.trailer.has_id ? 1 : 0; }
WASM_EXPORT INT pdf_has_trailer_encrypt(void) { return g_state.trailer.has_encrypt ? 1 : 0; }
WASM_EXPORT INT pdf_get_page_count(void) { return g_state.page_count; }
WASM_EXPORT INT pdf_get_error_code(void) { return g_state.last_err; }
WASM_EXPORT DWORD pdf_get_error_offset(void) { return g_state.last_err_offset; }
WASM_EXPORT DWORD pdf_get_last_obj_num(void) { return g_state.last_obj_num; }
WASM_EXPORT DWORD pdf_get_last_gen_num(void) { return g_state.last_gen_num; }
WASM_EXPORT DWORD pdf_get_last_val_type(void) { return g_state.last_val_type; }
WASM_EXPORT DWORD pdf_get_last_val_start(void) { return g_state.last_val_start; }
WASM_EXPORT DWORD pdf_get_last_val_end(void) { return g_state.last_val_end; }
WASM_EXPORT DWORD pdf_get_last_has_stream(void) { return g_state.last_has_stream; }
WASM_EXPORT DWORD pdf_get_last_stream_offset(void) { return g_state.last_stream_offset; }
WASM_EXPORT DWORD pdf_get_last_stream_len(void) { return g_state.last_stream_len; }

WASM_EXPORT INT pdf_get_trailer_id_bytes(DWORD which, BYTE *out, DWORD out_cap) {
    const BYTE *src;
    DWORD slen;
    if (!g_state.trailer.has_id || !out || which > 1u) {
        return PDF_ERR_NOT_FOUND;
    }
    src = (which == 0u) ? g_state.trailer.id0 : g_state.trailer.id1;
    slen = (which == 0u) ? g_state.trailer.id0_len : g_state.trailer.id1_len;
    if (slen > out_cap) {
        return PDF_ERR_CAPACITY;
    }
    pdf_memcpy(out, src, slen);
    return (INT)slen;
}

WASM_EXPORT INT pdf_xref_lookup(DWORD obj_num, DWORD *out_offset, DWORD *out_gen, DWORD *out_in_use) {
    INT slot = pdf_xref_find_slot(obj_num);
    if (slot < 0) {
        return PDF_ERR_NOT_FOUND;
    }
    if (out_offset) *out_offset = g_xref[slot].offset;
    if (out_gen) *out_gen = g_xref[slot].gen_num;
    if (out_in_use) *out_in_use = (DWORD)g_xref[slot].in_use;
    return PDF_OK;
}

WASM_EXPORT INT pdf_xref_get_entry_at(DWORD index, DWORD *out_obj_num, DWORD *out_offset,
                                      DWORD *out_gen, DWORD *out_in_use) {
    if (index >= g_state.xref_count) {
        return PDF_ERR_NOT_FOUND;
    }
    if (out_obj_num) *out_obj_num = g_xref[index].obj_num;
    if (out_offset) *out_offset = g_xref[index].offset;
    if (out_gen) *out_gen = g_xref[index].gen_num;
    if (out_in_use) *out_in_use = (DWORD)g_xref[index].in_use;
    return PDF_OK;
}

WASM_EXPORT INT pdf_next_token(const BYTE *buf, DWORD len, DWORD pos,
                               DWORD *out_type, DWORD *out_start,
                               DWORD *out_end, DWORD *out_next_pos) {
    if (!buf || !out_type || !out_start || !out_end || !out_next_pos) {
        return PDF_ERR_PARAM;
    }
    return pdf_next_tok_internal(buf, len, pos, out_type, out_start, out_end, out_next_pos);
}

WASM_EXPORT INT pdf_decode_name(const BYTE *buf, DWORD len, DWORD start, DWORD end,
                                BYTE *out, DWORD out_cap) {
    return pdf_decode_name_internal(buf, len, start, end, out, out_cap);
}

WASM_EXPORT INT pdf_decode_literal_string(const BYTE *buf, DWORD len, DWORD start, DWORD end,
                                          BYTE *out, DWORD out_cap) {
    return pdf_decode_lit_str_internal(buf, len, start, end, out, out_cap);
}

WASM_EXPORT INT pdf_decode_hex_string(const BYTE *buf, DWORD len, DWORD start, DWORD end,
                                      BYTE *out, DWORD out_cap) {
    return pdf_decode_hex_str_internal(buf, len, start, end, out, out_cap);
}

WASM_EXPORT INT pdf_parse_int(const BYTE *buf, DWORD len, DWORD start, DWORD end, int64_t *out_val) {
    if (!buf || !out_val || start >= end || end > len) {
        return PDF_ERR_PARAM;
    }
    return pdf_parse_i64_range(buf, start, end, out_val);
}

WASM_EXPORT INT pdf_parse_real(const BYTE *buf, DWORD len, DWORD start, DWORD end, double *out_val) {
    DWORD i = start;
    INT neg = FALSE;
    double int_part = 0.0;
    double frac_part = 0.0;
    double scale = 1.0;
    INT has_digit = FALSE;
    INT seen_dot = FALSE;

    if (!buf || !out_val || start >= end || end > len) {
        return PDF_ERR_PARAM;
    }
    if (buf[i] == '-') {
        neg = TRUE;
        ++i;
    } else if (buf[i] == '+') {
        ++i;
    }
    while (i < end) {
        BYTE c = buf[i];
        if (pdf_is_digit(c)) {
            has_digit = TRUE;
            if (!seen_dot) {
                int_part = int_part * 10.0 + (double)(c - '0');
            } else {
                scale *= 0.1;
                frac_part += (double)(c - '0') * scale;
            }
        } else if (c == '.' && !seen_dot) {
            seen_dot = TRUE;
        } else {
            return PDF_ERR_SYNTAX;
        }
        ++i;
    }
    if (!has_digit) {
        return PDF_ERR_SYNTAX;
    }
    *out_val = neg ? -(int_part + frac_part) : (int_part + frac_part);
    return PDF_OK;
}

WASM_EXPORT INT pdf_parse_bool(const BYTE *buf, DWORD len, DWORD start, DWORD end, INT *out_val) {
    if (!buf || !out_val || start >= end || end > len) {
        return PDF_ERR_PARAM;
    }
    if (pdf_eq_lit(buf + start, end - start, "true")) {
        *out_val = 1;
        return PDF_OK;
    }
    if (pdf_eq_lit(buf + start, end - start, "false")) {
        *out_val = 0;
        return PDF_OK;
    }
    return PDF_ERR_SYNTAX;
}

WASM_EXPORT INT pdf_parse_indirect_object(const BYTE *buf, DWORD len, DWORD offset,
                                          DWORD *out_obj_num, DWORD *out_gen_num,
                                          DWORD *out_val_type, DWORD *out_val_start,
                                          DWORD *out_val_end, DWORD *out_has_stream,
                                          DWORD *out_stream_start, DWORD *out_stream_len,
                                          DWORD *out_end_pos) {
    return pdf_parse_indirect_obj_internal(buf, len, offset, 0u,
                                           out_obj_num, out_gen_num,
                                           out_val_type, out_val_start, out_val_end,
                                           out_has_stream, out_stream_start, out_stream_len,
                                           out_end_pos);
}

WASM_EXPORT INT pdf_read_object_by_num(DWORD obj_num,
                                       DWORD *out_gen_num,
                                       DWORD *out_val_type,
                                       DWORD *out_val_start,
                                       DWORD *out_val_end,
                                       DWORD *out_has_stream,
                                       DWORD *out_stream_start,
                                       DWORD *out_stream_len) {
    INT slot;
    DWORD parsed_obj = 0u;
    DWORD end_pos = 0u;
    INT rc;

    if (!g_state.buf || g_state.len == 0u) {
        return pdf_set_err(PDF_ERR_PARAM, 0u);
    }
    slot = pdf_xref_find_slot(obj_num);
    if (slot < 0) {
        return pdf_set_err(PDF_ERR_NOT_FOUND, obj_num);
    }
    if (!g_xref[slot].in_use) {
        return pdf_set_err(PDF_ERR_FREE_OBJ, obj_num);
    }
    rc = pdf_parse_indirect_obj_internal(g_state.buf, g_state.len, g_xref[slot].offset, 0u,
                                         &parsed_obj, out_gen_num,
                                         out_val_type, out_val_start, out_val_end,
                                         out_has_stream, out_stream_start, out_stream_len,
                                         &end_pos);
    if (rc != PDF_OK) {
        return rc;
    }
    if (parsed_obj != obj_num) {
        return pdf_set_err(PDF_ERR_BAD_OBJ, g_xref[slot].offset);
    }
    return PDF_OK;
}

WASM_EXPORT INT pdf_dict_find_key(const BYTE *buf, DWORD len,
                                  DWORD dict_start, DWORD dict_end,
                                  const BYTE *key, DWORD key_len,
                                  DWORD *out_val_type,
                                  DWORD *out_val_start,
                                  DWORD *out_val_end) {
    return pdf_dict_find_key_internal(buf, len, dict_start, dict_end,
                                      key, key_len,
                                      out_val_type, out_val_start, out_val_end);
}

WASM_EXPORT INT pdf_dict_count_keys(const BYTE *buf, DWORD len,
                                    DWORD dict_start, DWORD dict_end) {
    DWORD p;
    INT count = 0;

    if (!buf || dict_end > len || dict_start + 4u > dict_end) {
        return PDF_ERR_PARAM;
    }
    if (buf[dict_start] != '<' || buf[dict_start + 1u] != '<' ||
        buf[dict_end - 2u] != '>' || buf[dict_end - 1u] != '>') {
        return pdf_set_err(PDF_ERR_SYNTAX, dict_start);
    }
    p = dict_start + 2u;
    dict_end -= 2u;
    for (;;) {
        DWORD kt = 0u, ks = 0u, ke = 0u, kn = 0u;
        DWORD vt = 0u, vs = 0u, ve = 0u, vn = 0u;
        INT rc;
        p = pdf_skip_ws_comments(buf, dict_end, p);
        if (p >= dict_end) {
            return count;
        }
        rc = pdf_next_tok_internal(buf, dict_end, p, &kt, &ks, &ke, &kn);
        if (rc != PDF_OK) {
            return rc;
        }
        if (kt == PDF_TOK_EOF) {
            return count;
        }
        if (kt != PDF_TOK_NAME) {
            return pdf_set_err(PDF_ERR_SYNTAX, ks);
        }
        rc = pdf_parse_value(buf, dict_end, kn, &vt, &vs, &ve, &vn);
        if (rc != PDF_OK) {
            return rc;
        }
        if (vt == PDF_TOK_EOF) {
            return pdf_set_err(PDF_ERR_SYNTAX, kn);
        }
        ++count;
        p = vn;
    }
}

WASM_EXPORT INT pdf_dict_get_int(const BYTE *buf, DWORD len,
                                 DWORD dict_start, DWORD dict_end,
                                 const BYTE *key, DWORD key_len,
                                 int64_t *out_val) {
    DWORD vt = 0u, vs = 0u, ve = 0u;
    INT rc;
    if (!out_val) {
        return PDF_ERR_PARAM;
    }
    rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end, key, key_len, &vt, &vs, &ve);
    if (rc != PDF_OK) {
        return rc;
    }
    if (vt != PDF_TOK_INT) {
        return PDF_ERR_SYNTAX;
    }
    return pdf_parse_i64_range(buf, vs, ve, out_val);
}

WASM_EXPORT INT pdf_dict_get_ref(const BYTE *buf, DWORD len,
                                 DWORD dict_start, DWORD dict_end,
                                 const BYTE *key, DWORD key_len,
                                 DWORD *out_obj_num, DWORD *out_gen_num) {
    DWORD vt = 0u, vs = 0u, ve = 0u;
    INT rc;
    if (!out_obj_num || !out_gen_num) {
        return PDF_ERR_PARAM;
    }
    rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end, key, key_len, &vt, &vs, &ve);
    if (rc != PDF_OK) {
        return rc;
    }
    if (vt != PDF_TOK_REF) {
        return PDF_ERR_SYNTAX;
    }
    return pdf_parse_ref_span(buf, len, vs, ve, out_obj_num, out_gen_num);
}

WASM_EXPORT INT pdf_dict_get_name(const BYTE *buf, DWORD len,
                                  DWORD dict_start, DWORD dict_end,
                                  const BYTE *key, DWORD key_len,
                                  BYTE *out, DWORD out_cap) {
    DWORD vt = 0u, vs = 0u, ve = 0u;
    INT rc;
    rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end, key, key_len, &vt, &vs, &ve);
    if (rc != PDF_OK) {
        return rc;
    }
    if (vt != PDF_TOK_NAME) {
        return PDF_ERR_SYNTAX;
    }
    return pdf_decode_name_internal(buf, len, vs, ve, out, out_cap);
}

WASM_EXPORT INT pdf_dict_get_string(const BYTE *buf, DWORD len,
                                    DWORD dict_start, DWORD dict_end,
                                    const BYTE *key, DWORD key_len,
                                    BYTE *out, DWORD out_cap) {
    DWORD vt = 0u, vs = 0u, ve = 0u;
    INT rc;
    rc = pdf_dict_find_key_internal(buf, len, dict_start, dict_end, key, key_len, &vt, &vs, &ve);
    if (rc != PDF_OK) {
        return rc;
    }
    if (vt == PDF_TOK_LIT_STR) {
        return pdf_decode_lit_str_internal(buf, len, vs, ve, out, out_cap);
    }
    if (vt == PDF_TOK_HEX_STR) {
        return pdf_decode_hex_str_internal(buf, len, vs, ve, out, out_cap);
    }
    return PDF_ERR_SYNTAX;
}

WASM_EXPORT INT pdf_array_count(const BYTE *buf, DWORD len, DWORD arr_start, DWORD arr_end) {
    DWORD p;
    INT count = 0;

    if (!buf || arr_end > len || arr_start + 2u > arr_end ||
        buf[arr_start] != '[' || buf[arr_end - 1u] != ']') {
        return PDF_ERR_PARAM;
    }
    p = arr_start + 1u;
    arr_end -= 1u;
    for (;;) {
        DWORD vt = 0u, vs = 0u, ve = 0u, vn = 0u;
        INT rc;
        p = pdf_skip_ws_comments(buf, arr_end, p);
        if (p >= arr_end) {
            return count;
        }
        rc = pdf_parse_value(buf, arr_end, p, &vt, &vs, &ve, &vn);
        if (rc != PDF_OK) {
            return rc;
        }
        if (vt == PDF_TOK_EOF) {
            return count;
        }
        ++count;
        p = vn;
    }
}

WASM_EXPORT INT pdf_array_get_at(const BYTE *buf, DWORD len, DWORD arr_start, DWORD arr_end,
                                 DWORD index,
                                 DWORD *out_val_type, DWORD *out_val_start, DWORD *out_val_end) {
    DWORD p;
    DWORD idx = 0u;

    if (!buf || arr_end > len || arr_start + 2u > arr_end ||
        buf[arr_start] != '[' || buf[arr_end - 1u] != ']') {
        return PDF_ERR_PARAM;
    }
    p = arr_start + 1u;
    arr_end -= 1u;
    for (;;) {
        DWORD vt = 0u, vs = 0u, ve = 0u, vn = 0u;
        INT rc;
        p = pdf_skip_ws_comments(buf, arr_end, p);
        if (p >= arr_end) {
            return PDF_ERR_NOT_FOUND;
        }
        rc = pdf_parse_value(buf, arr_end, p, &vt, &vs, &ve, &vn);
        if (rc != PDF_OK) {
            return rc;
        }
        if (vt == PDF_TOK_EOF) {
            return PDF_ERR_NOT_FOUND;
        }
        if (idx == index) {
            if (out_val_type) *out_val_type = vt;
            if (out_val_start) *out_val_start = vs;
            if (out_val_end) *out_val_end = ve;
            return PDF_OK;
        }
        ++idx;
        p = vn;
    }
}

WASM_EXPORT INT pdf_validate_document(const BYTE *buf, DWORD len) {
    DWORD gen = 0u, vt = 0u, vs = 0u, ve = 0u, hs = 0u, ss = 0u, sl = 0u;
    DWORD pages_obj = 0u, pages_gen = 0u;
    DWORD type_vt = 0u, type_vs = 0u, type_ve = 0u;
    INT type_len;
    int64_t count_val = 0;
    INT rc;

    rc = pdf_load_document(buf, len);
    if (rc != PDF_OK) {
        return rc;
    }

    /* Validate /Root resolves to a /Type /Catalog dictionary */
    rc = pdf_read_object_by_num(g_state.trailer.root_obj, &gen, &vt, &vs, &ve, &hs, &ss, &sl);
    if (rc != PDF_OK || vt != PDF_TOK_DICT) {
        return pdf_set_err(PDF_ERR_BAD_CATALOG, g_state.trailer.root_obj);
    }
    rc = pdf_dict_find_key_internal(buf, len, vs, ve, (const BYTE *)"Type", 4u,
                                    &type_vt, &type_vs, &type_ve);
    if (rc != PDF_OK || type_vt != PDF_TOK_NAME) {
        return pdf_set_err(PDF_ERR_BAD_CATALOG, vs);
    }
    type_len = pdf_decode_name_internal(buf, len, type_vs, type_ve, g_key_tmp2, PDF_KEY_TMP_CAP);
    if (type_len < 0 || !pdf_eq_lit(g_key_tmp2, (DWORD)type_len, "Catalog")) {
        return pdf_set_err(PDF_ERR_BAD_CATALOG, type_vs);
    }

    /* Follow /Pages indirect reference */
    rc = pdf_dict_get_ref(buf, len, vs, ve, (const BYTE *)"Pages", 5u, &pages_obj, &pages_gen);
    if (rc != PDF_OK) {
        return pdf_set_err(PDF_ERR_BAD_PAGES, vs);
    }

    rc = pdf_read_object_by_num(pages_obj, &gen, &vt, &vs, &ve, &hs, &ss, &sl);
    if (rc != PDF_OK || vt != PDF_TOK_DICT) {
        return pdf_set_err(PDF_ERR_BAD_PAGES, pages_obj);
    }
    rc = pdf_dict_find_key_internal(buf, len, vs, ve, (const BYTE *)"Type", 4u,
                                    &type_vt, &type_vs, &type_ve);
    if (rc != PDF_OK || type_vt != PDF_TOK_NAME) {
        return pdf_set_err(PDF_ERR_BAD_PAGES, vs);
    }
    type_len = pdf_decode_name_internal(buf, len, type_vs, type_ve, g_key_tmp2, PDF_KEY_TMP_CAP);
    if (type_len < 0 || !pdf_eq_lit(g_key_tmp2, (DWORD)type_len, "Pages")) {
        return pdf_set_err(PDF_ERR_BAD_PAGES, type_vs);
    }

    rc = pdf_dict_get_int(buf, len, vs, ve, (const BYTE *)"Count", 5u, &count_val);
    if (rc != PDF_OK || count_val < 0 || count_val > 0x7FFFFFFF) {
        return pdf_set_err(PDF_ERR_BAD_PAGES, vs);
    }

    g_state.page_count = (INT)count_val;
    return g_state.page_count;
}
