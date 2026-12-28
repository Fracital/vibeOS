/*
 * Standalone wasm32 RFC 8259 strict JSON parser/validator and RFC 6901
 * JSON Pointer evaluator with raw byte-span and typed value extraction.
 *
 * Specifications implemented:
 * - RFC 8259 (The JavaScript Object Notation (JSON) Data Interchange Format):
 *     - Whitespace restricted to SP (0x20), HT (0x09), LF (0x0A), CR (0x0D)
 *     - Rejects trailing commas, leading commas, missing colons/commas
 *     - Strict number grammar: optional '-', '0' or [1-9][0-9]*, optional
 *       fraction with >= 1 digit, optional exponent with >= 1 digit
 *     - Strict string grammar: rejects unescaped control chars (0x00..0x1F),
 *       invalid escapes, invalid raw UTF-8 sequences, lone UTF-16 surrogates
 *     - \uXXXX and UTF-16 surrogate pair decoding to UTF-8
 *     - Rejects trailing non-whitespace bytes after root value
 *     - Iterative nesting depth guard (no C recursion)
 * - RFC 6901 (JavaScript Object Notation (JSON) Pointer):
 *     - Empty pointer "" selects root value
 *     - Non-empty pointer must start with '/'
 *     - Single-pass escape decoding: ~1 -> '/', ~0 -> '~' (~01 -> '~1')
 *     - Rejects invalid '~' escapes (any '~' not followed by '0' or '1')
 *     - Array indices must be '0' or [1-9][0-9]* (rejects leading zeros);
 *       '-' is accepted as syntactically valid and returns JP_ERR_NOT_FOUND
 *     - Object member lookup compares unescaped key UTF-8 bytes against
 *       unescaped reference token bytes
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - No libc calls (explicit byte helpers, no memcpy/memset emission).
 * - Iterative frame stack and static IO buffers (64 KiB wasm32 stack limit).
 * - No signed char ABI parameters (uint8_t / BYTE only).
 * - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint32_t DWORD;
typedef int32_t  INT;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and limits ---- */

#define JP_ABI_VERSION      0x00010000u
#define JP_DEFAULT_DEPTH    64u
#define JP_HARD_MAX_DEPTH   256u
#define JP_JSON_BUF_SIZE    65536u
#define JP_PTR_BUF_SIZE     4096u
#define JP_OUT_BUF_SIZE     65536u

/* ---- JSON value types ---- */

#define JP_TYPE_INVALID     0u
#define JP_TYPE_NULL        1u
#define JP_TYPE_BOOL        2u
#define JP_TYPE_NUMBER      3u
#define JP_TYPE_STRING      4u
#define JP_TYPE_ARRAY       5u
#define JP_TYPE_OBJECT      6u

/* ---- Error codes ---- */

#define JP_OK                       0
#define JP_ERR_NULL                -1
#define JP_ERR_EMPTY               -2
#define JP_ERR_SYNTAX              -3
#define JP_ERR_UNEXPECTED_EOF      -4
#define JP_ERR_TRAILING_DATA       -5
#define JP_ERR_DEPTH_EXCEEDED      -6
#define JP_ERR_INVALID_NUMBER      -7
#define JP_ERR_INVALID_STRING      -8
#define JP_ERR_INVALID_ESCAPE      -9
#define JP_ERR_LONE_SURROGATE      -10
#define JP_ERR_CONTROL_CHAR        -11
#define JP_ERR_INVALID_UTF8        -12
#define JP_ERR_TRAILING_COMMA      -13
#define JP_ERR_INVALID_LITERAL     -14
#define JP_ERR_INVALID_POINTER     -15
#define JP_ERR_INVALID_INDEX       -16
#define JP_ERR_NOT_FOUND           -17
#define JP_ERR_TYPE_MISMATCH       -18
#define JP_ERR_BUF_SMALL           -19
#define JP_ERR_OVERFLOW            -20
#define JP_ERR_BAD_DEPTH           -21

/* ---- Container frame kinds ---- */

#define JP_FRAME_ARRAY      1u
#define JP_FRAME_OBJECT     2u

/* ---- Static buffers and parser state ---- */

static BYTE g_json_buf[JP_JSON_BUF_SIZE];
static BYTE g_ptr_buf[JP_PTR_BUF_SIZE];
static BYTE g_out_buf[JP_OUT_BUF_SIZE];
static BYTE g_tok_buf[JP_PTR_BUF_SIZE];

typedef struct {
    BYTE  kind;
    BYTE  pad[3];
} JpFrame;

static JpFrame g_stack[JP_HARD_MAX_DEPTH];

typedef struct {
    INT      last_error;
    DWORD    err_offset;
    DWORD    err_line;
    DWORD    err_col;
    DWORD    match_type;
    DWORD    match_offset;
    DWORD    match_len;
    BYTE     has_match;
    BYTE     last_bool;
    BYTE     pad[2];
    int64_t  last_i64;
    double   last_f64;
} JpState;

static JpState g_state;

typedef struct {
    const BYTE *src;
    DWORD       len;
    DWORD       pos;
    DWORD       line;
    DWORD       col;
    DWORD       max_depth;
} JpCursor;

/* ---- Freestanding byte helpers ---- */

static void jp_zero_bytes(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void jp_copy_bytes(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static void jp_reset_state(void) {
    jp_zero_bytes((BYTE *)&g_state, (DWORD)sizeof(g_state));
}

static INT jp_fail(JpCursor *cur, INT code) {
    if (g_state.last_error == JP_OK) {
        g_state.last_error = code;
        if (cur != NULL) {
            g_state.err_offset = cur->pos;
            g_state.err_line = cur->line;
            g_state.err_col = cur->col;
        }
    }
    return code;
}

static void jp_init_cursor(JpCursor *cur, const BYTE *src, DWORD len, DWORD max_depth) {
    cur->src = src;
    cur->len = len;
    cur->pos = 0u;
    cur->line = 1u;
    cur->col = 1u;
    cur->max_depth = max_depth;
}

static void jp_advance_one(JpCursor *cur) {
    BYTE c = cur->src[cur->pos];
    cur->pos++;
    if (c == (BYTE)'\n') {
        cur->line++;
        cur->col = 1u;
    } else {
        cur->col++;
    }
}

static int jp_is_ws(BYTE c) {
    return (c == 0x20u || c == 0x09u || c == 0x0Au || c == 0x0Du);
}

static int jp_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9');
}

static int jp_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (int)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return 10 + (int)(c - (BYTE)'a');
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return 10 + (int)(c - (BYTE)'A');
    }
    return -1;
}

static void jp_skip_ws(JpCursor *cur) {
    while (cur->pos < cur->len && jp_is_ws(cur->src[cur->pos])) {
        jp_advance_one(cur);
    }
}

/* ---- UTF-8 validation and encoding ---- */

static DWORD jp_encode_utf8(uint32_t cp, BYTE out[4]) {
    if (cp <= 0x7Fu) {
        out[0] = (BYTE)cp;
        return 1u;
    }
    if (cp <= 0x7FFu) {
        out[0] = (BYTE)(0xC0u | (cp >> 6));
        out[1] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 2u;
    }
    if (cp <= 0xFFFFu) {
        out[0] = (BYTE)(0xE0u | (cp >> 12));
        out[1] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[2] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 3u;
    }
    out[0] = (BYTE)(0xF0u | (cp >> 18));
    out[1] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
    out[2] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
    out[3] = (BYTE)(0x80u | (cp & 0x3Fu));
    return 4u;
}

static INT jp_parse_hex4(const BYTE *p, uint32_t *out) {
    uint32_t v = 0u;
    DWORD i;
    for (i = 0u; i < 4u; i++) {
        int d = jp_hex_val(p[i]);
        if (d < 0) {
            return JP_ERR_INVALID_ESCAPE;
        }
        v = (v << 4) | (uint32_t)d;
    }
    *out = v;
    return JP_OK;
}

/* Validates one raw UTF-8 sequence starting at cur->pos and advances past it. */
static INT jp_consume_utf8_char(JpCursor *cur) {
    BYTE b0 = cur->src[cur->pos];
    if (b0 < 0x80u) {
        jp_advance_one(cur);
        return JP_OK;
    }
    if (b0 >= 0xC2u && b0 <= 0xDFu) {
        if (cur->pos + 1u >= cur->len) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        BYTE b1 = cur->src[cur->pos + 1u];
        if ((b1 & 0xC0u) != 0x80u) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        cur->pos += 2u;
        cur->col += 2u;
        return JP_OK;
    }
    if (b0 >= 0xE0u && b0 <= 0xEFu) {
        if (cur->pos + 2u >= cur->len) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        BYTE b1 = cur->src[cur->pos + 1u];
        BYTE b2 = cur->src[cur->pos + 2u];
        if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        if (b0 == 0xE0u && b1 < 0xA0u) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        if (b0 == 0xEDu && b1 >= 0xA0u) {
            /* Raw UTF-8 encoded UTF-16 surrogate */
            return jp_fail(cur, JP_ERR_LONE_SURROGATE);
        }
        cur->pos += 3u;
        cur->col += 3u;
        return JP_OK;
    }
    if (b0 >= 0xF0u && b0 <= 0xF4u) {
        if (cur->pos + 3u >= cur->len) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        BYTE b1 = cur->src[cur->pos + 1u];
        BYTE b2 = cur->src[cur->pos + 2u];
        BYTE b3 = cur->src[cur->pos + 3u];
        if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        if (b0 == 0xF0u && b1 < 0x90u) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        if (b0 == 0xF4u && b1 > 0x8Fu) {
            return jp_fail(cur, JP_ERR_INVALID_UTF8);
        }
        cur->pos += 4u;
        cur->col += 4u;
        return JP_OK;
    }
    return jp_fail(cur, JP_ERR_INVALID_UTF8);
}

/* ---- Strict RFC 8259 token scanners ---- */

static INT jp_scan_string(JpCursor *cur, DWORD *out_start, DWORD *out_end) {
    if (cur->pos >= cur->len || cur->src[cur->pos] != (BYTE)'"') {
        return jp_fail(cur, JP_ERR_SYNTAX);
    }
    DWORD start = cur->pos;
    jp_advance_one(cur); /* consume opening '"' */

    while (cur->pos < cur->len) {
        BYTE c = cur->src[cur->pos];
        if (c == (BYTE)'"') {
            jp_advance_one(cur);
            if (out_start != NULL) {
                *out_start = start;
            }
            if (out_end != NULL) {
                *out_end = cur->pos;
            }
            return JP_OK;
        }
        if (c < 0x20u) {
            return jp_fail(cur, JP_ERR_CONTROL_CHAR);
        }
        if (c == (BYTE)'\\') {
            jp_advance_one(cur);
            if (cur->pos >= cur->len) {
                return jp_fail(cur, JP_ERR_UNEXPECTED_EOF);
            }
            BYTE e = cur->src[cur->pos];
            switch (e) {
                case '"':
                case '\\':
                case '/':
                case 'b':
                case 'f':
                case 'n':
                case 'r':
                case 't':
                    jp_advance_one(cur);
                    break;
                case 'u': {
                    uint32_t hi = 0u;
                    jp_advance_one(cur); /* consume 'u' */
                    if (cur->pos + 4u > cur->len) {
                        return jp_fail(cur, JP_ERR_INVALID_ESCAPE);
                    }
                    if (jp_parse_hex4(cur->src + cur->pos, &hi) != JP_OK) {
                        return jp_fail(cur, JP_ERR_INVALID_ESCAPE);
                    }
                    cur->pos += 4u;
                    cur->col += 4u;
                    if (hi >= 0xDC00u && hi <= 0xDFFFu) {
                        return jp_fail(cur, JP_ERR_LONE_SURROGATE);
                    }
                    if (hi >= 0xD800u && hi <= 0xDBFFu) {
                        uint32_t lo = 0u;
                        if (cur->pos + 6u > cur->len ||
                            cur->src[cur->pos] != (BYTE)'\\' ||
                            cur->src[cur->pos + 1u] != (BYTE)'u') {
                            return jp_fail(cur, JP_ERR_LONE_SURROGATE);
                        }
                        if (jp_parse_hex4(cur->src + cur->pos + 2u, &lo) != JP_OK) {
                            return jp_fail(cur, JP_ERR_INVALID_ESCAPE);
                        }
                        if (lo < 0xDC00u || lo > 0xDFFFu) {
                            return jp_fail(cur, JP_ERR_LONE_SURROGATE);
                        }
                        cur->pos += 6u;
                        cur->col += 6u;
                    }
                    break;
                }
                default:
                    return jp_fail(cur, JP_ERR_INVALID_ESCAPE);
            }
            continue;
        }
        if (c < 0x80u) {
            jp_advance_one(cur);
        } else {
            INT rc = jp_consume_utf8_char(cur);
            if (rc != JP_OK) {
                return rc;
            }
        }
    }

    return jp_fail(cur, JP_ERR_UNEXPECTED_EOF);
}

static INT jp_scan_number(JpCursor *cur, DWORD *out_start, DWORD *out_end) {
    DWORD start = cur->pos;
    if (cur->pos >= cur->len) {
        return jp_fail(cur, JP_ERR_UNEXPECTED_EOF);
    }

    /* Optional minus */
    if (cur->src[cur->pos] == (BYTE)'-') {
        jp_advance_one(cur);
        if (cur->pos >= cur->len) {
            return jp_fail(cur, JP_ERR_INVALID_NUMBER);
        }
    }

    /* Integer part */
    BYTE c = cur->src[cur->pos];
    if (c == (BYTE)'0') {
        jp_advance_one(cur);
        /* Reject leading zero like 01 or 00 */
        if (cur->pos < cur->len && jp_is_digit(cur->src[cur->pos])) {
            return jp_fail(cur, JP_ERR_INVALID_NUMBER);
        }
    } else if (c >= (BYTE)'1' && c <= (BYTE)'9') {
        jp_advance_one(cur);
        while (cur->pos < cur->len && jp_is_digit(cur->src[cur->pos])) {
            jp_advance_one(cur);
        }
    } else {
        return jp_fail(cur, JP_ERR_INVALID_NUMBER);
    }

    /* Optional fraction */
    if (cur->pos < cur->len && cur->src[cur->pos] == (BYTE)'.') {
        jp_advance_one(cur);
        if (cur->pos >= cur->len || !jp_is_digit(cur->src[cur->pos])) {
            return jp_fail(cur, JP_ERR_INVALID_NUMBER);
        }
        while (cur->pos < cur->len && jp_is_digit(cur->src[cur->pos])) {
            jp_advance_one(cur);
        }
    }

    /* Optional exponent */
    if (cur->pos < cur->len &&
        (cur->src[cur->pos] == (BYTE)'e' || cur->src[cur->pos] == (BYTE)'E')) {
        jp_advance_one(cur);
        if (cur->pos < cur->len &&
            (cur->src[cur->pos] == (BYTE)'+' || cur->src[cur->pos] == (BYTE)'-')) {
            jp_advance_one(cur);
        }
        if (cur->pos >= cur->len || !jp_is_digit(cur->src[cur->pos])) {
            return jp_fail(cur, JP_ERR_INVALID_NUMBER);
        }
        while (cur->pos < cur->len && jp_is_digit(cur->src[cur->pos])) {
            jp_advance_one(cur);
        }
    }

    if (out_start != NULL) {
        *out_start = start;
    }
    if (out_end != NULL) {
        *out_end = cur->pos;
    }
    return JP_OK;
}

static INT jp_scan_literal(JpCursor *cur, const BYTE *lit, DWORD lit_len,
                           DWORD *out_start, DWORD *out_end) {
    DWORD start = cur->pos;
    DWORD i;
    if (cur->pos + lit_len > cur->len) {
        return jp_fail(cur, JP_ERR_INVALID_LITERAL);
    }
    for (i = 0u; i < lit_len; i++) {
        if (cur->src[cur->pos + i] != lit[i]) {
            return jp_fail(cur, JP_ERR_INVALID_LITERAL);
        }
    }
    cur->pos += lit_len;
    cur->col += lit_len;
    if (out_start != NULL) {
        *out_start = start;
    }
    if (out_end != NULL) {
        *out_end = cur->pos;
    }
    return JP_OK;
}

/* ---- String unescaping (validated JSON string token -> UTF-8) ---- */

static INT jp_unescape_string_span(const BYTE *json, DWORD json_len,
                                   DWORD str_off, DWORD str_len,
                                   BYTE *out, DWORD out_cap, DWORD *out_len) {
    if (json == NULL || str_off >= json_len || str_len < 2u ||
        str_off + str_len > json_len) {
        return JP_ERR_INVALID_STRING;
    }
    if (json[str_off] != (BYTE)'"' || json[str_off + str_len - 1u] != (BYTE)'"') {
        return JP_ERR_INVALID_STRING;
    }

    DWORD pos = str_off + 1u;
    DWORD end = str_off + str_len - 1u;
    DWORD written = 0u;
    int truncated = 0;

    while (pos < end) {
        BYTE c = json[pos++];
        if (c < 0x20u) {
            return JP_ERR_CONTROL_CHAR;
        }
        if (c == (BYTE)'\\') {
            if (pos >= end) {
                return JP_ERR_INVALID_ESCAPE;
            }
            BYTE e = json[pos++];
            BYTE ch = 0u;
            switch (e) {
                case '"':  ch = (BYTE)'"'; break;
                case '\\': ch = (BYTE)'\\'; break;
                case '/':  ch = (BYTE)'/'; break;
                case 'b':  ch = 0x08u; break;
                case 'f':  ch = 0x0Cu; break;
                case 'n':  ch = 0x0Au; break;
                case 'r':  ch = 0x0Du; break;
                case 't':  ch = 0x09u; break;
                case 'u': {
                    uint32_t hi = 0u;
                    uint32_t cp = 0u;
                    BYTE u8[4];
                    DWORD u8n;
                    DWORD k;
                    if (pos + 4u > end) {
                        return JP_ERR_INVALID_ESCAPE;
                    }
                    if (jp_parse_hex4(json + pos, &hi) != JP_OK) {
                        return JP_ERR_INVALID_ESCAPE;
                    }
                    pos += 4u;
                    if (hi >= 0xDC00u && hi <= 0xDFFFu) {
                        return JP_ERR_LONE_SURROGATE;
                    }
                    if (hi >= 0xD800u && hi <= 0xDBFFu) {
                        uint32_t lo = 0u;
                        if (pos + 6u > end || json[pos] != (BYTE)'\\' ||
                            json[pos + 1u] != (BYTE)'u') {
                            return JP_ERR_LONE_SURROGATE;
                        }
                        if (jp_parse_hex4(json + pos + 2u, &lo) != JP_OK) {
                            return JP_ERR_INVALID_ESCAPE;
                        }
                        if (lo < 0xDC00u || lo > 0xDFFFu) {
                            return JP_ERR_LONE_SURROGATE;
                        }
                        pos += 6u;
                        cp = 0x10000u + (((hi - 0xD800u) << 10) | (lo - 0xDC00u));
                    } else {
                        cp = hi;
                    }
                    u8n = jp_encode_utf8(cp, u8);
                    for (k = 0u; k < u8n; k++) {
                        if (out != NULL && written < out_cap) {
                            out[written] = u8[k];
                        } else if (out != NULL) {
                            truncated = 1;
                        }
                        written++;
                    }
                    continue;
                }
                default:
                    return JP_ERR_INVALID_ESCAPE;
            }
            if (out != NULL && written < out_cap) {
                out[written] = ch;
            } else if (out != NULL) {
                truncated = 1;
            }
            written++;
        } else {
            if (out != NULL && written < out_cap) {
                out[written] = c;
            } else if (out != NULL) {
                truncated = 1;
            }
            written++;
        }
    }

    if (out_len != NULL) {
        *out_len = written;
    }
    if (out != NULL && truncated) {
        return JP_ERR_BUF_SMALL;
    }
    return JP_OK;
}

/* Compares an unescaped JSON string token against a raw UTF-8 token.
 * Returns 1 if equal, 0 otherwise. */
static int jp_json_str_equals_utf8(const BYTE *json, DWORD str_off, DWORD str_len,
                                   const BYTE *tok, DWORD tok_len) {
    DWORD pos = str_off + 1u;
    DWORD end = str_off + str_len - 1u;
    DWORD ti = 0u;

    while (pos < end) {
        BYTE c = json[pos++];
        if (c == (BYTE)'\\') {
            if (pos >= end) {
                return 0;
            }
            BYTE e = json[pos++];
            if (e == (BYTE)'u') {
                uint32_t hi = 0u;
                uint32_t cp = 0u;
                BYTE u8[4];
                DWORD u8n;
                DWORD k;
                if (pos + 4u > end || jp_parse_hex4(json + pos, &hi) != JP_OK) {
                    return 0;
                }
                pos += 4u;
                if (hi >= 0xD800u && hi <= 0xDBFFu) {
                    uint32_t lo = 0u;
                    if (pos + 6u > end || json[pos] != (BYTE)'\\' ||
                        json[pos + 1u] != (BYTE)'u' ||
                        jp_parse_hex4(json + pos + 2u, &lo) != JP_OK ||
                        lo < 0xDC00u || lo > 0xDFFFu) {
                        return 0;
                    }
                    pos += 6u;
                    cp = 0x10000u + (((hi - 0xD800u) << 10) | (lo - 0xDC00u));
                } else {
                    cp = hi;
                }
                u8n = jp_encode_utf8(cp, u8);
                if (ti + u8n > tok_len) {
                    return 0;
                }
                for (k = 0u; k < u8n; k++) {
                    if (tok[ti + k] != u8[k]) {
                        return 0;
                    }
                }
                ti += u8n;
                continue;
            }
            BYTE ch = 0u;
            switch (e) {
                case '"':  ch = (BYTE)'"'; break;
                case '\\': ch = (BYTE)'\\'; break;
                case '/':  ch = (BYTE)'/'; break;
                case 'b':  ch = 0x08u; break;
                case 'f':  ch = 0x0Cu; break;
                case 'n':  ch = 0x0Au; break;
                case 'r':  ch = 0x0Du; break;
                case 't':  ch = 0x09u; break;
                default:   return 0;
            }
            if (ti >= tok_len || tok[ti++] != ch) {
                return 0;
            }
        } else {
            if (ti >= tok_len || tok[ti++] != c) {
                return 0;
            }
        }
    }

    return (ti == tok_len) ? 1 : 0;
}

/* ---- RFC 6901 JSON Pointer helpers ---- */

static INT jp_check_pointer(const BYTE *ptr, DWORD ptr_len, DWORD *out_count) {
    if (ptr_len == 0u) {
        if (out_count != NULL) {
            *out_count = 0u;
        }
        return JP_OK;
    }
    if (ptr == NULL) {
        return JP_ERR_NULL;
    }
    if (ptr[0] != (BYTE)'/') {
        return JP_ERR_INVALID_POINTER;
    }

    DWORD count = 0u;
    DWORD i = 0u;
    while (i < ptr_len) {
        if (ptr[i] == (BYTE)'/') {
            count++;
            i++;
            continue;
        }
        if (ptr[i] == (BYTE)'~') {
            if (i + 1u >= ptr_len) {
                return JP_ERR_INVALID_POINTER;
            }
            BYTE next = ptr[i + 1u];
            if (next != (BYTE)'0' && next != (BYTE)'1') {
                return JP_ERR_INVALID_POINTER;
            }
            i += 2u;
            continue;
        }
        i++;
    }

    if (out_count != NULL) {
        *out_count = count;
    }
    return JP_OK;
}

/* Extracts and unescapes reference token at index tok_idx (0-based). */
static INT jp_extract_pointer_token(const BYTE *ptr, DWORD ptr_len,
                                    DWORD tok_idx, BYTE *out, DWORD out_cap,
                                    DWORD *out_len) {
    if (ptr_len == 0u) {
        return JP_ERR_NOT_FOUND;
    }
    if (ptr == NULL) {
        return JP_ERR_NULL;
    }
    if (ptr[0] != (BYTE)'/') {
        return JP_ERR_INVALID_POINTER;
    }

    DWORD cur_idx = 0u;
    DWORD i = 0u;
    DWORD start = 0u;
    DWORD end = ptr_len;
    int found = 0;

    while (i < ptr_len) {
        if (ptr[i] == (BYTE)'/') {
            if (found) {
                end = i;
                break;
            }
            if (cur_idx == tok_idx) {
                start = i + 1u;
                found = 1;
            }
            cur_idx++;
        }
        i++;
    }
    if (!found) {
        return JP_ERR_NOT_FOUND;
    }

    DWORD written = 0u;
    int truncated = 0;
    i = start;
    while (i < end) {
        BYTE c = ptr[i];
        if (c == (BYTE)'~') {
            if (i + 1u >= end) {
                return JP_ERR_INVALID_POINTER;
            }
            BYTE next = ptr[i + 1u];
            BYTE decoded;
            if (next == (BYTE)'0') {
                decoded = (BYTE)'~';
            } else if (next == (BYTE)'1') {
                decoded = (BYTE)'/';
            } else {
                return JP_ERR_INVALID_POINTER;
            }
            if (out != NULL && written < out_cap) {
                out[written] = decoded;
            } else if (out != NULL) {
                truncated = 1;
            }
            written++;
            i += 2u;
        } else {
            if (out != NULL && written < out_cap) {
                out[written] = c;
            } else if (out != NULL) {
                truncated = 1;
            }
            written++;
            i++;
        }
    }

    if (out_len != NULL) {
        *out_len = written;
    }
    if (out != NULL && truncated) {
        return JP_ERR_BUF_SMALL;
    }
    return JP_OK;
}

/* Parses an RFC 6901 array index token.
 * Accepts "-" (sets *out_is_dash = 1), "0", or [1-9][0-9]*.
 * Rejects leading zeros ("00", "01"), signs, non-digits with JP_ERR_INVALID_INDEX.
 * Returns JP_ERR_NOT_FOUND if valid digits overflow uint32_t. */
static INT jp_parse_array_index(const BYTE *tok, DWORD tok_len,
                                DWORD *out_index, BYTE *out_is_dash) {
    *out_index = 0u;
    *out_is_dash = 0u;
    if (tok_len == 0u) {
        return JP_ERR_INVALID_INDEX;
    }
    if (tok_len == 1u && tok[0] == (BYTE)'-') {
        *out_is_dash = 1u;
        return JP_OK;
    }
    if (tok_len == 1u && tok[0] == (BYTE)'0') {
        *out_index = 0u;
        return JP_OK;
    }
    if (tok[0] == (BYTE)'0') {
        return JP_ERR_INVALID_INDEX;
    }
    uint64_t val = 0u;
    DWORD i;
    for (i = 0u; i < tok_len; i++) {
        if (!jp_is_digit(tok[i])) {
            return JP_ERR_INVALID_INDEX;
        }
        val = val * 10u + (uint64_t)(tok[i] - (BYTE)'0');
        if (val > 0xFFFFFFFFull) {
            return JP_ERR_NOT_FOUND;
        }
    }
    *out_index = (DWORD)val;
    return JP_OK;
}

/* ---- Core iterative RFC 8259 strict validator ---- */

static INT jp_validate_strict(const BYTE *json, DWORD json_len, DWORD max_depth) {
    static const BYTE lit_true[4]  = { 't', 'r', 'u', 'e' };
    static const BYTE lit_false[5] = { 'f', 'a', 'l', 's', 'e' };
    static const BYTE lit_null[4]  = { 'n', 'u', 'l', 'l' };

    jp_reset_state();

    if (json == NULL) {
        g_state.last_error = JP_ERR_NULL;
        return JP_ERR_NULL;
    }
    if (max_depth == 0u || max_depth > JP_HARD_MAX_DEPTH) {
        g_state.last_error = JP_ERR_BAD_DEPTH;
        return JP_ERR_BAD_DEPTH;
    }
    if (json_len == 0u) {
        g_state.last_error = JP_ERR_EMPTY;
        g_state.err_line = 1u;
        g_state.err_col = 1u;
        return JP_ERR_EMPTY;
    }

    JpCursor cur;
    jp_init_cursor(&cur, json, json_len, max_depth);

    jp_skip_ws(&cur);
    if (cur.pos >= cur.len) {
        return jp_fail(&cur, JP_ERR_EMPTY);
    }

    DWORD depth = 0u;
    DWORD root_type = JP_TYPE_INVALID;
    int want_value = 1;

    for (;;) {
        if (want_value) {
            jp_skip_ws(&cur);
            if (cur.pos >= cur.len) {
                return jp_fail(&cur, JP_ERR_UNEXPECTED_EOF);
            }

            BYTE c = cur.src[cur.pos];
            DWORD v_type = JP_TYPE_INVALID;

            if (c == (BYTE)'{' || c == (BYTE)'[') {
                BYTE kind = (c == (BYTE)'{') ? JP_FRAME_OBJECT : JP_FRAME_ARRAY;
                v_type = (kind == JP_FRAME_OBJECT) ? JP_TYPE_OBJECT : JP_TYPE_ARRAY;
                if (depth == 0u) {
                    root_type = v_type;
                }
                if (depth >= max_depth) {
                    return jp_fail(&cur, JP_ERR_DEPTH_EXCEEDED);
                }

                jp_advance_one(&cur); /* consume '{' or '[' */
                g_stack[depth].kind = kind;
                depth++;

                jp_skip_ws(&cur);
                if (cur.pos >= cur.len) {
                    return jp_fail(&cur, JP_ERR_UNEXPECTED_EOF);
                }

                if (kind == JP_FRAME_ARRAY) {
                    if (cur.src[cur.pos] == (BYTE)']') {
                        jp_advance_one(&cur);
                        depth--;
                        want_value = 0;
                    } else {
                        want_value = 1;
                    }
                } else {
                    if (cur.src[cur.pos] == (BYTE)'}') {
                        jp_advance_one(&cur);
                        depth--;
                        want_value = 0;
                    } else {
                        if (cur.src[cur.pos] != (BYTE)'"') {
                            return jp_fail(&cur, JP_ERR_SYNTAX);
                        }
                        INT krc = jp_scan_string(&cur, NULL, NULL);
                        if (krc != JP_OK) {
                            return krc;
                        }
                        jp_skip_ws(&cur);
                        if (cur.pos >= cur.len) {
                            return jp_fail(&cur, JP_ERR_UNEXPECTED_EOF);
                        }
                        if (cur.src[cur.pos] != (BYTE)':') {
                            return jp_fail(&cur, JP_ERR_SYNTAX);
                        }
                        jp_advance_one(&cur);
                        want_value = 1;
                    }
                }
                continue;
            } else if (c == (BYTE)'"') {
                INT rc = jp_scan_string(&cur, NULL, NULL);
                if (rc != JP_OK) {
                    return rc;
                }
                v_type = JP_TYPE_STRING;
            } else if (c == (BYTE)'-' || jp_is_digit(c)) {
                INT rc = jp_scan_number(&cur, NULL, NULL);
                if (rc != JP_OK) {
                    return rc;
                }
                v_type = JP_TYPE_NUMBER;
            } else if (c == (BYTE)'t') {
                INT rc = jp_scan_literal(&cur, lit_true, 4u, NULL, NULL);
                if (rc != JP_OK) {
                    return rc;
                }
                v_type = JP_TYPE_BOOL;
            } else if (c == (BYTE)'f') {
                INT rc = jp_scan_literal(&cur, lit_false, 5u, NULL, NULL);
                if (rc != JP_OK) {
                    return rc;
                }
                v_type = JP_TYPE_BOOL;
            } else if (c == (BYTE)'n') {
                INT rc = jp_scan_literal(&cur, lit_null, 4u, NULL, NULL);
                if (rc != JP_OK) {
                    return rc;
                }
                v_type = JP_TYPE_NULL;
            } else {
                return jp_fail(&cur, JP_ERR_SYNTAX);
            }

            if (depth == 0u) {
                root_type = v_type;
            }
            want_value = 0;
        } else {
            jp_skip_ws(&cur);
            if (depth == 0u) {
                if (cur.pos != cur.len) {
                    return jp_fail(&cur, JP_ERR_TRAILING_DATA);
                }
                break;
            }
            if (cur.pos >= cur.len) {
                return jp_fail(&cur, JP_ERR_UNEXPECTED_EOF);
            }

            JpFrame *top = &g_stack[depth - 1u];
            BYTE c = cur.src[cur.pos];

            if (top->kind == JP_FRAME_ARRAY) {
                if (c == (BYTE)',') {
                    jp_advance_one(&cur);
                    jp_skip_ws(&cur);
                    if (cur.pos >= cur.len) {
                        return jp_fail(&cur, JP_ERR_UNEXPECTED_EOF);
                    }
                    if (cur.src[cur.pos] == (BYTE)']') {
                        return jp_fail(&cur, JP_ERR_TRAILING_COMMA);
                    }
                    want_value = 1;
                } else if (c == (BYTE)']') {
                    jp_advance_one(&cur);
                    depth--;
                    want_value = 0;
                } else {
                    return jp_fail(&cur, JP_ERR_SYNTAX);
                }
            } else {
                if (c == (BYTE)',') {
                    jp_advance_one(&cur);
                    jp_skip_ws(&cur);
                    if (cur.pos >= cur.len) {
                        return jp_fail(&cur, JP_ERR_UNEXPECTED_EOF);
                    }
                    if (cur.src[cur.pos] == (BYTE)'}') {
                        return jp_fail(&cur, JP_ERR_TRAILING_COMMA);
                    }
                    if (cur.src[cur.pos] != (BYTE)'"') {
                        return jp_fail(&cur, JP_ERR_SYNTAX);
                    }
                    INT krc = jp_scan_string(&cur, NULL, NULL);
                    if (krc != JP_OK) {
                        return krc;
                    }
                    jp_skip_ws(&cur);
                    if (cur.pos >= cur.len) {
                        return jp_fail(&cur, JP_ERR_UNEXPECTED_EOF);
                    }
                    if (cur.src[cur.pos] != (BYTE)':') {
                        return jp_fail(&cur, JP_ERR_SYNTAX);
                    }
                    jp_advance_one(&cur);
                    want_value = 1;
                } else if (c == (BYTE)'}') {
                    jp_advance_one(&cur);
                    depth--;
                    want_value = 0;
                } else {
                    return jp_fail(&cur, JP_ERR_SYNTAX);
                }
            }
        }
    }

    g_state.has_match = 1u;
    g_state.match_type = root_type;
    return JP_OK;
}

/* Helper: skip one already-validated JSON value iteratively starting at *p. */
static void jp_skip_valid_value(const BYTE *json, DWORD len, DWORD *p) {
    DWORD i = *p;
    DWORD depth = 0u;

    while (i < len && jp_is_ws(json[i])) {
        i++;
    }
    if (i >= len) {
        *p = i;
        return;
    }

    BYTE c = json[i];
    if (c == (BYTE)'"' ) {
        i++;
        while (i < len) {
            BYTE sc = json[i++];
            if (sc == (BYTE)'\\') {
                if (i < len) {
                    i++;
                }
            } else if (sc == (BYTE)'"') {
                break;
            }
        }
        *p = i;
        return;
    }
    if (c != (BYTE)'{' && c != (BYTE)'[') {
        /* Number, true, false, null */
        while (i < len) {
            BYTE nc = json[i];
            if (jp_is_ws(nc) || nc == (BYTE)',' || nc == (BYTE)']' || nc == (BYTE)'}') {
                break;
            }
            i++;
        }
        *p = i;
        return;
    }

    /* Container: track string state and bracket depth */
    int in_str = 0;
    while (i < len) {
        BYTE cc = json[i++];
        if (in_str) {
            if (cc == (BYTE)'\\') {
                if (i < len) {
                    i++;
                }
            } else if (cc == (BYTE)'"') {
                in_str = 0;
            }
        } else {
            if (cc == (BYTE)'"') {
                in_str = 1;
            } else if (cc == (BYTE)'{' || cc == (BYTE)'[') {
                depth++;
            } else if (cc == (BYTE)'}' || cc == (BYTE)']') {
                depth--;
                if (depth == 0u) {
                    break;
                }
            }
        }
    }
    *p = i;
}

static DWORD jp_detect_valid_type(const BYTE *json, DWORD pos) {
    BYTE c = json[pos];
    if (c == (BYTE)'{') return JP_TYPE_OBJECT;
    if (c == (BYTE)'[') return JP_TYPE_ARRAY;
    if (c == (BYTE)'"') return JP_TYPE_STRING;
    if (c == (BYTE)'t' || c == (BYTE)'f') return JP_TYPE_BOOL;
    if (c == (BYTE)'n') return JP_TYPE_NULL;
    return JP_TYPE_NUMBER;
}

static INT jp_eval_on_valid_json(const BYTE *json, DWORD json_len,
                                 const BYTE *ptr, DWORD ptr_len) {
    DWORD tok_count = 0u;
    INT prc = jp_check_pointer(ptr, ptr_len, &tok_count);
    if (prc != JP_OK) {
        g_state.last_error = prc;
        return prc;
    }

    DWORD pos = 0u;
    while (pos < json_len && jp_is_ws(json[pos])) {
        pos++;
    }

    if (tok_count == 0u) {
        DWORD start = pos;
        jp_skip_valid_value(json, json_len, &pos);
        g_state.has_match = 1u;
        g_state.match_type = jp_detect_valid_type(json, start);
        g_state.match_offset = start;
        g_state.match_len = pos - start;
        return JP_OK;
    }

    DWORD t;
    for (t = 0u; t < tok_count; t++) {
        DWORD tok_len = 0u;
        INT trc = jp_extract_pointer_token(ptr, ptr_len, t,
                                           g_tok_buf, JP_PTR_BUF_SIZE, &tok_len);
        if (trc != JP_OK) {
            g_state.last_error = trc;
            return trc;
        }

        while (pos < json_len && jp_is_ws(json[pos])) {
            pos++;
        }
        BYTE c = json[pos];

        if (c == (BYTE)'[') {
            DWORD target_idx = 0u;
            BYTE is_dash = 0u;
            INT irc = jp_parse_array_index(g_tok_buf, tok_len, &target_idx, &is_dash);
            if (irc != JP_OK) {
                g_state.last_error = irc;
                return irc;
            }
            if (is_dash) {
                g_state.last_error = JP_ERR_NOT_FOUND;
                return JP_ERR_NOT_FOUND;
            }

            pos++; /* consume '[' */
            while (pos < json_len && jp_is_ws(json[pos])) {
                pos++;
            }
            if (pos < json_len && json[pos] == (BYTE)']') {
                g_state.last_error = JP_ERR_NOT_FOUND;
                return JP_ERR_NOT_FOUND;
            }

            DWORD idx = 0u;
            int found = 0;
            while (pos < json_len) {
                while (pos < json_len && jp_is_ws(json[pos])) {
                    pos++;
                }
                if (idx == target_idx) {
                    found = 1;
                    break;
                }
                jp_skip_valid_value(json, json_len, &pos);
                while (pos < json_len && jp_is_ws(json[pos])) {
                    pos++;
                }
                if (pos < json_len && json[pos] == (BYTE)',') {
                    pos++;
                    idx++;
                } else {
                    break;
                }
            }
            if (!found) {
                g_state.last_error = JP_ERR_NOT_FOUND;
                return JP_ERR_NOT_FOUND;
            }
        } else if (c == (BYTE)'{') {
            pos++; /* consume '{' */
            while (pos < json_len && jp_is_ws(json[pos])) {
                pos++;
            }
            if (pos < json_len && json[pos] == (BYTE)'}') {
                g_state.last_error = JP_ERR_NOT_FOUND;
                return JP_ERR_NOT_FOUND;
            }

            int found = 0;
            while (pos < json_len) {
                while (pos < json_len && jp_is_ws(json[pos])) {
                    pos++;
                }
                DWORD kstart = pos;
                jp_skip_valid_value(json, json_len, &pos);
                DWORD kend = pos;
                while (pos < json_len && jp_is_ws(json[pos])) {
                    pos++;
                }
                if (pos < json_len && json[pos] == (BYTE)':') {
                    pos++;
                }
                while (pos < json_len && jp_is_ws(json[pos])) {
                    pos++;
                }
                if (jp_json_str_equals_utf8(json, kstart, kend - kstart,
                                            g_tok_buf, tok_len)) {
                    found = 1;
                    break;
                }
                jp_skip_valid_value(json, json_len, &pos);
                while (pos < json_len && jp_is_ws(json[pos])) {
                    pos++;
                }
                if (pos < json_len && json[pos] == (BYTE)',') {
                    pos++;
                } else {
                    break;
                }
            }
            if (!found) {
                g_state.last_error = JP_ERR_NOT_FOUND;
                return JP_ERR_NOT_FOUND;
            }
        } else {
            g_state.last_error = JP_ERR_NOT_FOUND;
            return JP_ERR_NOT_FOUND;
        }
    }

    while (pos < json_len && jp_is_ws(json[pos])) {
        pos++;
    }
    DWORD start = pos;
    jp_skip_valid_value(json, json_len, &pos);
    g_state.has_match = 1u;
    g_state.match_type = jp_detect_valid_type(json, start);
    g_state.match_offset = start;
    g_state.match_len = pos - start;
    return JP_OK;
}

/* ---- Number parsing helpers (freestanding, no libc strtod) ---- */

static INT jp_parse_i64_span(const BYTE *json, DWORD off, DWORD len, int64_t *out) {
    if (len == 0u) {
        return JP_ERR_INVALID_NUMBER;
    }
    DWORD i = 0u;
    int neg = 0;
    if (json[off] == (BYTE)'-') {
        neg = 1;
        i = 1u;
    }
    if (i >= len) {
        return JP_ERR_INVALID_NUMBER;
    }

    uint64_t acc = 0u;
    uint64_t limit = neg ? 9223372036854775808ull : 9223372036854775807ull;
    while (i < len && jp_is_digit(json[off + i])) {
        uint64_t d = (uint64_t)(json[off + i] - (BYTE)'0');
        if (acc > (limit - d) / 10u) {
            return JP_ERR_OVERFLOW;
        }
        acc = acc * 10u + d;
        i++;
    }
    /* Reject fractional or exponent part for exact i64 */
    if (i != len) {
        return JP_ERR_TYPE_MISMATCH;
    }
    if (neg) {
        if (acc == 9223372036854775808ull) {
            *out = (int64_t)(-9223372036854775807ll - 1ll);
        } else {
            *out = -(int64_t)acc;
        }
    } else {
        *out = (int64_t)acc;
    }
    return JP_OK;
}

static double jp_pow10_pos(int exp) {
    static const double p10[9] = {
        1e1, 1e2, 1e4, 1e8, 1e16, 1e32, 1e64, 1e128, 1e256
    };
    double res = 1.0;
    int bit;
    for (bit = 0; bit < 9 && exp > 0; bit++) {
        if (exp & (1 << bit)) {
            res *= p10[bit];
        }
    }
    return res;
}

static INT jp_parse_f64_span(const BYTE *json, DWORD off, DWORD len, double *out) {
    if (len == 0u) {
        return JP_ERR_INVALID_NUMBER;
    }
    DWORD i = 0u;
    int neg = 0;
    if (json[off] == (BYTE)'-') {
        neg = 1;
        i = 1u;
    }

    double val = 0.0;
    int frac_digits = 0;
    while (i < len && jp_is_digit(json[off + i])) {
        val = val * 10.0 + (double)(json[off + i] - (BYTE)'0');
        i++;
    }
    if (i < len && json[off + i] == (BYTE)'.') {
        i++;
        while (i < len && jp_is_digit(json[off + i])) {
            val = val * 10.0 + (double)(json[off + i] - (BYTE)'0');
            frac_digits++;
            i++;
        }
    }

    int exp10 = 0;
    if (i < len && (json[off + i] == (BYTE)'e' || json[off + i] == (BYTE)'E')) {
        int eneg = 0;
        i++;
        if (i < len && json[off + i] == (BYTE)'-') {
            eneg = 1;
            i++;
        } else if (i < len && json[off + i] == (BYTE)'+') {
            i++;
        }
        int ev = 0;
        while (i < len && jp_is_digit(json[off + i])) {
            if (ev < 10000) {
                ev = ev * 10 + (int)(json[off + i] - (BYTE)'0');
            }
            i++;
        }
        exp10 = eneg ? -ev : ev;
    }

    int total_exp = exp10 - frac_digits;
    if (val != 0.0 && total_exp != 0) {
        if (total_exp > 0) {
            if (total_exp > 308) {
                return JP_ERR_OVERFLOW;
            }
            val *= jp_pow10_pos(total_exp);
        } else {
            int p = -total_exp;
            if (p > 308) {
                /* Split scale to avoid intermediate infinity on subnormals */
                val /= jp_pow10_pos(308);
                p -= 308;
                if (p > 308) {
                    val = 0.0;
                } else {
                    val /= jp_pow10_pos(p);
                }
            } else {
                val /= jp_pow10_pos(p);
            }
        }
    }

    *out = neg ? -val : val;
    return JP_OK;
}

/* ---- Exported WASM ABI ---- */

WASM_EXPORT DWORD jp_abi_version(void) {
    return JP_ABI_VERSION;
}

WASM_EXPORT BYTE *jp_json_buf(void) {
    return g_json_buf;
}

WASM_EXPORT DWORD jp_json_buf_cap(void) {
    return JP_JSON_BUF_SIZE;
}

WASM_EXPORT BYTE *jp_ptr_buf(void) {
    return g_ptr_buf;
}

WASM_EXPORT DWORD jp_ptr_buf_cap(void) {
    return JP_PTR_BUF_SIZE;
}

WASM_EXPORT BYTE *jp_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD jp_out_buf_cap(void) {
    return JP_OUT_BUF_SIZE;
}

WASM_EXPORT INT jp_validate_with_depth(const BYTE *json, DWORD json_len, DWORD max_depth) {
    return jp_validate_strict(json, json_len, max_depth);
}

WASM_EXPORT INT jp_validate(const BYTE *json, DWORD json_len) {
    return jp_validate_strict(json, json_len, JP_DEFAULT_DEPTH);
}

WASM_EXPORT INT jp_validate_buf(DWORD json_len) {
    return jp_validate_strict(g_json_buf, json_len, JP_DEFAULT_DEPTH);
}

WASM_EXPORT INT jp_validate_buf_with_depth(DWORD json_len, DWORD max_depth) {
    return jp_validate_strict(g_json_buf, json_len, max_depth);
}

WASM_EXPORT INT jp_validate_pointer(const BYTE *ptr, DWORD ptr_len) {
    DWORD count = 0u;
    INT rc = jp_check_pointer(ptr, ptr_len, &count);
    g_state.last_error = rc;
    return rc;
}

WASM_EXPORT INT jp_validate_pointer_buf(DWORD ptr_len) {
    return jp_validate_pointer(g_ptr_buf, ptr_len);
}

WASM_EXPORT INT jp_pointer_token_count(const BYTE *ptr, DWORD ptr_len, DWORD *out_count) {
    if (out_count == NULL) {
        return JP_ERR_NULL;
    }
    return jp_check_pointer(ptr, ptr_len, out_count);
}

WASM_EXPORT INT jp_unescape_pointer_token(const BYTE *ptr, DWORD ptr_len,
                                          DWORD tok_idx, BYTE *out,
                                          DWORD out_cap, DWORD *out_len) {
    return jp_extract_pointer_token(ptr, ptr_len, tok_idx, out, out_cap, out_len);
}

WASM_EXPORT INT jp_eval_with_depth(const BYTE *json, DWORD json_len,
                                   const BYTE *ptr, DWORD ptr_len,
                                   DWORD max_depth) {
    INT vrc = jp_validate_strict(json, json_len, max_depth);
    if (vrc != JP_OK) {
        return vrc;
    }
    g_state.has_match = 0u;
    g_state.match_type = JP_TYPE_INVALID;
    g_state.match_offset = 0u;
    g_state.match_len = 0u;
    return jp_eval_on_valid_json(json, json_len, ptr, ptr_len);
}

WASM_EXPORT INT jp_eval(const BYTE *json, DWORD json_len,
                        const BYTE *ptr, DWORD ptr_len) {
    return jp_eval_with_depth(json, json_len, ptr, ptr_len, JP_DEFAULT_DEPTH);
}

WASM_EXPORT INT jp_eval_buf(DWORD json_len, DWORD ptr_len) {
    return jp_eval_with_depth(g_json_buf, json_len, g_ptr_buf, ptr_len, JP_DEFAULT_DEPTH);
}

WASM_EXPORT INT jp_eval_buf_with_depth(DWORD json_len, DWORD ptr_len, DWORD max_depth) {
    return jp_eval_with_depth(g_json_buf, json_len, g_ptr_buf, ptr_len, max_depth);
}

WASM_EXPORT INT jp_get_last_error(void) {
    return g_state.last_error;
}

WASM_EXPORT DWORD jp_get_error_offset(void) {
    return g_state.err_offset;
}

WASM_EXPORT DWORD jp_get_error_line(void) {
    return g_state.err_line;
}

WASM_EXPORT DWORD jp_get_error_col(void) {
    return g_state.err_col;
}

WASM_EXPORT DWORD jp_get_type(void) {
    return g_state.has_match ? g_state.match_type : JP_TYPE_INVALID;
}

WASM_EXPORT DWORD jp_get_span_offset(void) {
    return g_state.has_match ? g_state.match_offset : 0u;
}

WASM_EXPORT DWORD jp_get_span_len(void) {
    return g_state.has_match ? g_state.match_len : 0u;
}

WASM_EXPORT INT jp_get_span_copy(const BYTE *json, DWORD json_len,
                                 BYTE *out, DWORD out_cap, DWORD *out_len) {
    if (!g_state.has_match) {
        return JP_ERR_NOT_FOUND;
    }
    if (json == NULL || out_len == NULL) {
        return JP_ERR_NULL;
    }
    if (g_state.match_offset + g_state.match_len > json_len) {
        return JP_ERR_INVALID_STRING;
    }
    *out_len = g_state.match_len;
    if (out == NULL || out_cap < g_state.match_len) {
        return JP_ERR_BUF_SMALL;
    }
    jp_copy_bytes(out, json + g_state.match_offset, g_state.match_len);
    return JP_OK;
}

WASM_EXPORT INT jp_get_bool(const BYTE *json, DWORD json_len, INT *out_bool) {
    if (!g_state.has_match) {
        return JP_ERR_NOT_FOUND;
    }
    if (g_state.match_type != JP_TYPE_BOOL) {
        return JP_ERR_TYPE_MISMATCH;
    }
    if (json == NULL || out_bool == NULL) {
        return JP_ERR_NULL;
    }
    if (g_state.match_offset >= json_len) {
        return JP_ERR_SYNTAX;
    }
    INT b = (json[g_state.match_offset] == (BYTE)'t') ? 1 : 0;
    g_state.last_bool = (BYTE)b;
    *out_bool = b;
    return JP_OK;
}

WASM_EXPORT INT jp_get_bool_buf(DWORD json_len) {
    INT b = 0;
    INT rc = jp_get_bool(g_json_buf, json_len, &b);
    if (rc != JP_OK) {
        return rc;
    }
    return b;
}

WASM_EXPORT INT jp_get_i64(const BYTE *json, DWORD json_len, int64_t *out_val) {
    if (!g_state.has_match) {
        return JP_ERR_NOT_FOUND;
    }
    if (g_state.match_type != JP_TYPE_NUMBER) {
        return JP_ERR_TYPE_MISMATCH;
    }
    if (json == NULL || out_val == NULL) {
        return JP_ERR_NULL;
    }
    if (g_state.match_offset + g_state.match_len > json_len) {
        return JP_ERR_SYNTAX;
    }
    INT rc = jp_parse_i64_span(json, g_state.match_offset, g_state.match_len, out_val);
    if (rc == JP_OK) {
        g_state.last_i64 = *out_val;
    }
    return rc;
}

WASM_EXPORT INT jp_extract_i64_buf(DWORD json_len) {
    int64_t v = 0;
    return jp_get_i64(g_json_buf, json_len, &v);
}

WASM_EXPORT DWORD jp_last_i64_lo(void) {
    return (DWORD)((uint64_t)g_state.last_i64 & 0xFFFFFFFFull);
}

WASM_EXPORT INT jp_last_i64_hi(void) {
    return (INT)((uint64_t)g_state.last_i64 >> 32);
}

WASM_EXPORT INT jp_get_f64(const BYTE *json, DWORD json_len, double *out_val) {
    if (!g_state.has_match) {
        return JP_ERR_NOT_FOUND;
    }
    if (g_state.match_type != JP_TYPE_NUMBER) {
        return JP_ERR_TYPE_MISMATCH;
    }
    if (json == NULL || out_val == NULL) {
        return JP_ERR_NULL;
    }
    if (g_state.match_offset + g_state.match_len > json_len) {
        return JP_ERR_SYNTAX;
    }
    INT rc = jp_parse_f64_span(json, g_state.match_offset, g_state.match_len, out_val);
    if (rc == JP_OK) {
        g_state.last_f64 = *out_val;
    }
    return rc;
}

WASM_EXPORT INT jp_extract_f64_buf(DWORD json_len) {
    double v = 0.0;
    return jp_get_f64(g_json_buf, json_len, &v);
}

WASM_EXPORT double jp_last_f64(void) {
    return g_state.last_f64;
}

WASM_EXPORT INT jp_unescape_string(const BYTE *json, DWORD json_len,
                                   DWORD str_off, DWORD str_len,
                                   BYTE *out, DWORD out_cap, DWORD *out_len) {
    return jp_unescape_string_span(json, json_len, str_off, str_len, out, out_cap, out_len);
}

WASM_EXPORT INT jp_get_string(const BYTE *json, DWORD json_len,
                              BYTE *out, DWORD out_cap, DWORD *out_len) {
    if (!g_state.has_match) {
        return JP_ERR_NOT_FOUND;
    }
    if (g_state.match_type != JP_TYPE_STRING) {
        return JP_ERR_TYPE_MISMATCH;
    }
    return jp_unescape_string_span(json, json_len,
                                   g_state.match_offset, g_state.match_len,
                                   out, out_cap, out_len);
}

WASM_EXPORT INT jp_get_string_to_out(DWORD json_len) {
    DWORD out_len = 0u;
    INT rc = jp_get_string(g_json_buf, json_len, g_out_buf, JP_OUT_BUF_SIZE, &out_len);
    if (rc != JP_OK) {
        return rc;
    }
    return (INT)out_len;
}

WASM_EXPORT INT jp_value_count(const BYTE *json, DWORD json_len,
                               DWORD val_off, DWORD val_len,
                               DWORD *out_count) {
    if (json == NULL || out_count == NULL) {
        return JP_ERR_NULL;
    }
    if (val_off >= json_len || val_len < 2u || val_off + val_len > json_len) {
        return JP_ERR_SYNTAX;
    }
    BYTE open_c = json[val_off];
    if (open_c != (BYTE)'[' && open_c != (BYTE)'{') {
        return JP_ERR_TYPE_MISMATCH;
    }
    DWORD pos = val_off + 1u;
    DWORD end = val_off + val_len - 1u;
    while (pos < end && jp_is_ws(json[pos])) {
        pos++;
    }
    if (pos >= end) {
        *out_count = 0u;
        return JP_OK;
    }

    DWORD count = 0u;
    while (pos < end) {
        while (pos < end && jp_is_ws(json[pos])) {
            pos++;
        }
        if (open_c == (BYTE)'{') {
            jp_skip_valid_value(json, json_len, &pos); /* key */
            while (pos < end && jp_is_ws(json[pos])) {
                pos++;
            }
            if (pos < end && json[pos] == (BYTE)':') {
                pos++;
            }
            while (pos < end && jp_is_ws(json[pos])) {
                pos++;
            }
        }
        jp_skip_valid_value(json, json_len, &pos); /* value */
        count++;
        while (pos < end && jp_is_ws(json[pos])) {
            pos++;
        }
        if (pos < end && json[pos] == (BYTE)',') {
            pos++;
        } else {
            break;
        }
    }
    *out_count = count;
    return JP_OK;
}
