/*
 * Modern Windows.Data.Json core ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - IETF RFC 8259: The JavaScript Object Notation (JSON) Data Interchange Format
 *       Section 2: JSON Grammar (ws, value)
 *       Section 4: Objects (member, duplicate handling, no trailing commas)
 *       Section 5: Arrays (no trailing commas)
 *       Section 6: Numbers (no leading zeros, optional frac/exp, finite double)
 *       Section 7: Strings (unescaped U+0000..U+001F rejection, \uXXXX escapes,
 *                           UTF-16 surrogate pair decoding, lone surrogate rejection)
 *       Section 8: UTF-8 validation
 *   - WinRT Windows.Data.Json contract:
 *       JsonValueType   (Null=0, Boolean=1, Number=2, String=3, Array=4, Object=5)
 *       JsonErrorStatus (Unknown=0, InvalidJsonString=1, InvalidJsonNumber=2,
 *                        JsonValueNotFound=3, ImplementationLimit=4)
 *       JsonValue       (Parse, TryParse, Stringify, CreateNullValue,
 *                        CreateBooleanValue, CreateNumberValue, CreateStringValue,
 *                        GetBoolean, GetNumber, GetString, GetValueType)
 *       JsonObject      (HasKey, GetNamedValue, SetNamedValue, Remove, Clear, Size,
 *                        GetNamedBoolean, GetNamedNumber, index iteration)
 *       JsonArray       (GetAt, SetAt, Append, InsertAt, RemoveAt, Clear, Size,
 *                        GetBooleanAt, GetNumberAt)
 *
 * Notes on standalone wasm32 behavior:
 *   - Zero imports, static pools only, plain ASCII only.
 *   - No malloc, no libc, no libm. All IEEE-754 double math uses native wasm ops.
 *   - Node handles are 1-based uint32_t indices; 0 means invalid/not-found.
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32) ---- */

typedef uint8_t  BYTE;
typedef int32_t  BOOL;
typedef uint32_t DWORD;

#define TRUE  1
#define FALSE 0

/* ---- Windows.Data.Json enums ---- */

#define JSON_TYPE_NULL    0u
#define JSON_TYPE_BOOLEAN 1u
#define JSON_TYPE_NUMBER  2u
#define JSON_TYPE_STRING  3u
#define JSON_TYPE_ARRAY   4u
#define JSON_TYPE_OBJECT  5u
#define JSON_TYPE_INVALID 0xFFFFFFFFu

#define JSON_ERR_UNKNOWN              0u
#define JSON_ERR_INVALID_JSON_STRING  1u
#define JSON_ERR_INVALID_JSON_NUMBER  2u
#define JSON_ERR_VALUE_NOT_FOUND      3u
#define JSON_ERR_IMPLEMENTATION_LIMIT 4u

#define WINJSON_ERROR_SENTINEL 0xFFFFFFFFu

/* ---- Static pool capacities ---- */

#define WINJSON_MAX_NODES         4096u
#define WINJSON_MAX_STRBUF        262144u
#define WINJSON_MAX_IOBUF         131072u
#define WINJSON_HARD_MAX_DEPTH    64u
#define WINJSON_DEFAULT_MAX_DEPTH 64u

/* ---- DOM node structure ---- */

typedef struct {
    BYTE     in_use;
    BYTE     type;
    BYTE     bool_val;
    BYTE     pad;
    uint32_t next_sibling;
    uint32_t first_child;
    uint32_t last_child;
    uint32_t child_count;
    uint32_t key_off;
    uint32_t key_len;
    uint32_t val_off;
    uint32_t val_len;
    double   num_val;
} JsonNode;

/* ---- Global static state ---- */

static JsonNode g_nodes[WINJSON_MAX_NODES + 1u]; /* slot 0 reserved as invalid */
static BYTE     g_strbuf[WINJSON_MAX_STRBUF];
static BYTE     g_iobuf[WINJSON_MAX_IOBUF];

static uint32_t g_node_watermark = 1u;
static uint32_t g_node_live      = 0u;
static uint32_t g_freelist_head  = 0u;
static uint32_t g_str_used       = 0u;
static uint32_t g_max_depth      = WINJSON_DEFAULT_MAX_DEPTH;

static uint32_t g_last_error     = JSON_ERR_UNKNOWN;
static uint32_t g_error_offset   = 0u;
static uint32_t g_error_line     = 1u;
static uint32_t g_error_col      = 1u;

/* ---- Parser cursor ---- */

typedef struct {
    const BYTE *src;
    uint32_t    len;
    uint32_t    pos;
    uint32_t    line;
    uint32_t    col;
    uint32_t    depth;
} JsonParser;

/* ---- Serializer cursor ---- */

typedef struct {
    BYTE    *dst;
    uint32_t cap;
    uint32_t pos;
    uint32_t indent;
    uint32_t depth;
    BOOL     overflow;
} JsonWriter;

/* ---- Freestanding memory/character helpers ---- */

INTERNAL void wj_zero_bytes(void *ptr, uint32_t n) {
    BYTE *p = (BYTE *)ptr;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void wj_copy_bytes(BYTE *dst, const BYTE *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL BOOL wj_bytes_eq(const BYTE *a, uint32_t a_len, const BYTE *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return FALSE;
    }
    for (i = 0u; i < a_len; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL BOOL wj_is_ws(BYTE c) {
    return (c == 0x20u || c == 0x09u || c == 0x0Au || c == 0x0Du) ? TRUE : FALSE;
}

INTERNAL BOOL wj_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? TRUE : FALSE;
}

INTERNAL int32_t wj_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') return (int32_t)(c - (BYTE)'0');
    if (c >= (BYTE)'a' && c <= (BYTE)'f') return 10 + (int32_t)(c - (BYTE)'a');
    if (c >= (BYTE)'A' && c <= (BYTE)'F') return 10 + (int32_t)(c - (BYTE)'A');
    return -1;
}

INTERNAL BOOL wj_is_finite(double x) {
    uint64_t bits = 0u;
    union { double d; uint64_t u; } conv;
    conv.d = x;
    bits = conv.u;
    return (((bits >> 52) & 0x7FFu) != 0x7FFu) ? TRUE : FALSE;
}

INTERNAL double wj_abs(double x) {
    return (x < 0.0) ? -x : x;
}

INTERNAL void wj_set_error(uint32_t err, uint32_t off, uint32_t line, uint32_t col) {
    g_last_error   = err;
    g_error_offset = off;
    g_error_line   = line;
    g_error_col    = col;
}

INTERNAL void wj_clear_error(void) {
    g_last_error   = JSON_ERR_UNKNOWN;
    g_error_offset = 0u;
    g_error_line   = 1u;
    g_error_col    = 1u;
}

/* ---- Pool allocators ---- */

INTERNAL uint32_t wj_alloc_node(BYTE type) {
    uint32_t idx = 0u;
    if (g_freelist_head != 0u) {
        idx = g_freelist_head;
        g_freelist_head = g_nodes[idx].next_sibling;
    } else if (g_node_watermark <= WINJSON_MAX_NODES) {
        idx = g_node_watermark++;
    } else {
        wj_set_error(JSON_ERR_IMPLEMENTATION_LIMIT, 0u, 1u, 1u);
        return 0u;
    }
    wj_zero_bytes(&g_nodes[idx], (uint32_t)sizeof(JsonNode));
    g_nodes[idx].in_use = 1u;
    g_nodes[idx].type   = type;
    g_node_live++;
    return idx;
}

INTERNAL BOOL wj_valid_handle(uint32_t h) {
    if (h == 0u || h > WINJSON_MAX_NODES) {
        return FALSE;
    }
    return g_nodes[h].in_use ? TRUE : FALSE;
}

INTERNAL void wj_free_node_recursive(uint32_t h) {
    uint32_t child;
    uint32_t next;
    if (!wj_valid_handle(h)) {
        return;
    }
    child = g_nodes[h].first_child;
    while (child != 0u) {
        next = g_nodes[child].next_sibling;
        wj_free_node_recursive(child);
        child = next;
    }
    g_nodes[h].in_use       = 0u;
    g_nodes[h].first_child  = 0u;
    g_nodes[h].last_child   = 0u;
    g_nodes[h].child_count  = 0u;
    g_nodes[h].next_sibling = g_freelist_head;
    g_freelist_head         = h;
    if (g_node_live > 0u) {
        g_node_live--;
    }
}

INTERNAL BOOL wj_alloc_str(const BYTE *src, uint32_t len, uint32_t *out_off) {
    uint32_t need = len + 1u;
    if (len > WINJSON_MAX_STRBUF || need > WINJSON_MAX_STRBUF - g_str_used) {
        wj_set_error(JSON_ERR_IMPLEMENTATION_LIMIT, 0u, 1u, 1u);
        return FALSE;
    }
    *out_off = g_str_used;
    if (len > 0u) {
        wj_copy_bytes(g_strbuf + g_str_used, src, len);
    }
    g_strbuf[g_str_used + len] = 0u;
    g_str_used += need;
    return TRUE;
}

/* ---- UTF-8 encoding / validation ---- */

INTERNAL uint32_t wj_encode_utf8(uint32_t cp, BYTE out[4]) {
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
    if (cp <= 0x10FFFFu) {
        out[0] = (BYTE)(0xF0u | (cp >> 18));
        out[1] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        out[2] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        out[3] = (BYTE)(0x80u | (cp & 0x3Fu));
        return 4u;
    }
    return 0u;
}

INTERNAL uint32_t wj_utf8_seq_len(const BYTE *src, uint32_t avail) {
    BYTE b0, b1, b2, b3;
    if (avail == 0u) return 0u;
    b0 = src[0];
    if (b0 < 0x80u) {
        return 1u;
    }
    if (b0 >= 0xC2u && b0 <= 0xDFu) {
        if (avail < 2u) return 0u;
        b1 = src[1];
        if ((b1 & 0xC0u) != 0x80u) return 0u;
        return 2u;
    }
    if (b0 >= 0xE0u && b0 <= 0xEFu) {
        if (avail < 3u) return 0u;
        b1 = src[1];
        b2 = src[2];
        if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) return 0u;
        if (b0 == 0xE0u && b1 < 0xA0u) return 0u; /* overlong */
        if (b0 == 0xEDu && b1 >= 0xA0u) return 0u; /* UTF-16 surrogate */
        return 3u;
    }
    if (b0 >= 0xF0u && b0 <= 0xF4u) {
        if (avail < 4u) return 0u;
        b1 = src[1];
        b2 = src[2];
        b3 = src[3];
        if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) return 0u;
        if (b0 == 0xF0u && b1 < 0x90u) return 0u; /* overlong */
        if (b0 == 0xF4u && b1 >= 0x90u) return 0u; /* > U+10FFFF */
        return 4u;
    }
    return 0u;
}

/* ---- Parser cursor movement ---- */

INTERNAL void wj_advance(JsonParser *p) {
    BYTE c = p->src[p->pos++];
    if (c == 0x0Au) {
        p->line++;
        p->col = 1u;
    } else {
        p->col++;
    }
}

INTERNAL void wj_skip_ws(JsonParser *p) {
    while (p->pos < p->len && wj_is_ws(p->src[p->pos])) {
        wj_advance(p);
    }
}

INTERNAL void wj_parser_err(JsonParser *p, uint32_t err) {
    wj_set_error(err, p->pos, p->line, p->col);
}

INTERNAL BOOL wj_parse_hex4(const BYTE *src, uint32_t avail, uint32_t *out_val) {
    uint32_t val = 0u;
    uint32_t i;
    if (avail < 4u) return FALSE;
    for (i = 0u; i < 4u; i++) {
        int32_t d = wj_hex_val(src[i]);
        if (d < 0) return FALSE;
        val = (val << 4) | (uint32_t)d;
    }
    *out_val = val;
    return TRUE;
}

/* Decode JSON string body (after opening quote or raw unescape) into dst.
 * When expect_quote is TRUE, stops at unescaped '"' and sets *out_consumed
 * to include the closing quote. */
INTERNAL BOOL wj_decode_string_core(
    const BYTE *src,
    uint32_t    src_len,
    BOOL        expect_quote,
    BYTE       *dst,
    uint32_t    dst_cap,
    uint32_t   *out_written,
    uint32_t   *out_consumed,
    uint32_t   *out_err_off
) {
    uint32_t i = 0u;
    uint32_t w = 0u;
    while (i < src_len) {
        BYTE c = src[i];
        if (expect_quote && c == (BYTE)'"') {
            *out_written  = w;
            *out_consumed = i + 1u;
            return TRUE;
        }
        if (c < 0x20u) {
            *out_err_off = i;
            return FALSE;
        }
        if (c == (BYTE)'\\') {
            BYTE esc;
            BYTE utf8[4];
            uint32_t ulen = 0u;
            i++;
            if (i >= src_len) {
                *out_err_off = i;
                return FALSE;
            }
            esc = src[i++];
            switch (esc) {
                case (BYTE)'"':  utf8[0] = (BYTE)'"';  ulen = 1u; break;
                case (BYTE)'\\': utf8[0] = (BYTE)'\\'; ulen = 1u; break;
                case (BYTE)'/':  utf8[0] = (BYTE)'/';  ulen = 1u; break;
                case (BYTE)'b':  utf8[0] = 0x08u;      ulen = 1u; break;
                case (BYTE)'f':  utf8[0] = 0x0Cu;      ulen = 1u; break;
                case (BYTE)'n':  utf8[0] = 0x0Au;      ulen = 1u; break;
                case (BYTE)'r':  utf8[0] = 0x0Du;      ulen = 1u; break;
                case (BYTE)'t':  utf8[0] = 0x09u;      ulen = 1u; break;
                case (BYTE)'u': {
                    uint32_t u1 = 0u;
                    uint32_t cp = 0u;
                    if (!wj_parse_hex4(src + i, src_len - i, &u1)) {
                        *out_err_off = i;
                        return FALSE;
                    }
                    i += 4u;
                    if (u1 >= 0xDC00u && u1 <= 0xDFFFu) {
                        /* Lone low surrogate is invalid */
                        *out_err_off = i - 4u;
                        return FALSE;
                    }
                    if (u1 >= 0xD800u && u1 <= 0xDBFFu) {
                        uint32_t u2 = 0u;
                        if (src_len - i < 6u || src[i] != (BYTE)'\\' || src[i + 1u] != (BYTE)'u') {
                            /* Lone high surrogate is invalid */
                            *out_err_off = i;
                            return FALSE;
                        }
                        if (!wj_parse_hex4(src + i + 2u, src_len - (i + 2u), &u2)) {
                            *out_err_off = i + 2u;
                            return FALSE;
                        }
                        if (u2 < 0xDC00u || u2 > 0xDFFFu) {
                            *out_err_off = i + 2u;
                            return FALSE;
                        }
                        i += 6u;
                        cp = 0x10000u + (((u1 - 0xD800u) << 10) | (u2 - 0xDC00u));
                    } else {
                        cp = u1;
                    }
                    ulen = wj_encode_utf8(cp, utf8);
                    if (ulen == 0u) {
                        *out_err_off = i;
                        return FALSE;
                    }
                    break;
                }
                default:
                    *out_err_off = i - 1u;
                    return FALSE;
            }
            if (w + ulen > dst_cap) {
                *out_err_off = i;
                return FALSE;
            }
            wj_copy_bytes(dst + w, utf8, ulen);
            w += ulen;
        } else {
            uint32_t slen = wj_utf8_seq_len(src + i, src_len - i);
            if (slen == 0u) {
                *out_err_off = i;
                return FALSE;
            }
            if (w + slen > dst_cap) {
                *out_err_off = i;
                return FALSE;
            }
            wj_copy_bytes(dst + w, src + i, slen);
            w += slen;
            i += slen;
        }
    }
    if (expect_quote) {
        *out_err_off = i;
        return FALSE;
    }
    *out_written  = w;
    *out_consumed = i;
    return TRUE;
}

INTERNAL BOOL wj_parse_string_to_arena(JsonParser *p, uint32_t *out_off, uint32_t *out_len) {
    uint32_t written  = 0u;
    uint32_t consumed = 0u;
    uint32_t err_off  = 0u;
    uint32_t avail;
    if (p->pos >= p->len || p->src[p->pos] != (BYTE)'"') {
        wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
        return FALSE;
    }
    wj_advance(p); /* skip opening '"' */
    if (g_str_used >= WINJSON_MAX_STRBUF) {
        wj_parser_err(p, JSON_ERR_IMPLEMENTATION_LIMIT);
        return FALSE;
    }
    avail = WINJSON_MAX_STRBUF - g_str_used - 1u;
    if (!wj_decode_string_core(
            p->src + p->pos,
            p->len - p->pos,
            TRUE,
            g_strbuf + g_str_used,
            avail,
            &written,
            &consumed,
            &err_off)) {
        uint32_t stop_pos = p->pos + err_off;
        while (p->pos < stop_pos && p->pos < p->len) {
            wj_advance(p);
        }
        wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
        return FALSE;
    }
    /* Advance cursor over consumed bytes (no literal LF allowed in JSON string) */
    p->pos += consumed;
    p->col += consumed;
    *out_off = g_str_used;
    *out_len = written;
    g_strbuf[g_str_used + written] = 0u;
    g_str_used += written + 1u;
    return TRUE;
}

/* ---- Strict RFC 8259 number parser ---- */

INTERNAL double wj_pow10(int32_t exp) {
    static const double pos_tab[16] = {
        1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7,
        1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15
    };
    double res = 1.0;
    double base = 10.0;
    uint32_t e;
    BOOL neg = FALSE;
    if (exp == 0) return 1.0;
    if (exp > 0 && exp < 16) return pos_tab[exp];
    if (exp < 0) {
        neg = TRUE;
        e = (uint32_t)(-exp);
    } else {
        e = (uint32_t)exp;
    }
    while (e > 0u) {
        if (e & 1u) res *= base;
        e >>= 1;
        if (e > 0u) base *= base;
    }
    return neg ? (1.0 / res) : res;
}

INTERNAL BOOL wj_parse_number(JsonParser *p, double *out_val) {
    uint32_t start = p->pos;
    BOOL     neg = FALSE;
    uint64_t sig = 0u;
    uint32_t sig_digits = 0u;
    int32_t  exp_adjust = 0;
    int32_t  exp_val    = 0;
    BOOL     exp_neg    = FALSE;
    double   val        = 0.0;

    if (p->pos < p->len && p->src[p->pos] == (BYTE)'-') {
        neg = TRUE;
        p->pos++;
        p->col++;
    }
    if (p->pos >= p->len || !wj_is_digit(p->src[p->pos])) {
        wj_parser_err(p, JSON_ERR_INVALID_JSON_NUMBER);
        return FALSE;
    }
    /* Integer part */
    if (p->src[p->pos] == (BYTE)'0') {
        p->pos++;
        p->col++;
        if (p->pos < p->len && wj_is_digit(p->src[p->pos])) {
            /* Leading zero rejected per RFC 8259 */
            wj_parser_err(p, JSON_ERR_INVALID_JSON_NUMBER);
            return FALSE;
        }
    } else {
        while (p->pos < p->len && wj_is_digit(p->src[p->pos])) {
            uint32_t d = (uint32_t)(p->src[p->pos] - (BYTE)'0');
            if (sig_digits < 19u) {
                sig = sig * 10u + (uint64_t)d;
                sig_digits++;
            } else {
                if (exp_adjust < 1000) exp_adjust++;
            }
            p->pos++;
            p->col++;
        }
    }
    /* Optional fraction part */
    if (p->pos < p->len && p->src[p->pos] == (BYTE)'.') {
        uint32_t frac_digits = 0u;
        p->pos++;
        p->col++;
        if (p->pos >= p->len || !wj_is_digit(p->src[p->pos])) {
            wj_parser_err(p, JSON_ERR_INVALID_JSON_NUMBER);
            return FALSE;
        }
        while (p->pos < p->len && wj_is_digit(p->src[p->pos])) {
            uint32_t d = (uint32_t)(p->src[p->pos] - (BYTE)'0');
            frac_digits++;
            if (sig_digits < 19u) {
                if (!(sig == 0u && d == 0u)) {
                    sig = sig * 10u + (uint64_t)d;
                    sig_digits++;
                }
                if (exp_adjust > -1000) exp_adjust--;
            }
            p->pos++;
            p->col++;
        }
        (void)frac_digits;
    }
    /* Optional exponent part */
    if (p->pos < p->len && (p->src[p->pos] == (BYTE)'e' || p->src[p->pos] == (BYTE)'E')) {
        p->pos++;
        p->col++;
        if (p->pos < p->len && (p->src[p->pos] == (BYTE)'+' || p->src[p->pos] == (BYTE)'-')) {
            exp_neg = (p->src[p->pos] == (BYTE)'-') ? TRUE : FALSE;
            p->pos++;
            p->col++;
        }
        if (p->pos >= p->len || !wj_is_digit(p->src[p->pos])) {
            wj_parser_err(p, JSON_ERR_INVALID_JSON_NUMBER);
            return FALSE;
        }
        while (p->pos < p->len && wj_is_digit(p->src[p->pos])) {
            int32_t d = (int32_t)(p->src[p->pos] - (BYTE)'0');
            if (exp_val < 100000) {
                exp_val = exp_val * 10 + d;
            }
            p->pos++;
            p->col++;
        }
        if (exp_neg) {
            exp_val = -exp_val;
        }
    }

    if (p->pos == start) {
        wj_parser_err(p, JSON_ERR_INVALID_JSON_NUMBER);
        return FALSE;
    }

    val = (double)sig;
    if (sig != 0u) {
        int32_t total_exp = exp_val + exp_adjust;
        if (total_exp > 308) {
            val = val * wj_pow10(300) * wj_pow10(total_exp - 300);
        } else if (total_exp < -308) {
            val = val * wj_pow10(-300) * wj_pow10(total_exp + 300);
        } else {
            val = val * wj_pow10(total_exp);
        }
    }
    if (!wj_is_finite(val)) {
        wj_parser_err(p, JSON_ERR_INVALID_JSON_NUMBER);
        return FALSE;
    }
    if (neg && val != 0.0) {
        val = -val;
    }
    *out_val = val;
    return TRUE;
}

/* ---- Container helpers ---- */

INTERNAL void wj_container_append_child(uint32_t container, uint32_t child) {
    JsonNode *c = &g_nodes[container];
    g_nodes[child].next_sibling = 0u;
    if (c->last_child == 0u) {
        c->first_child = child;
        c->last_child  = child;
    } else {
        g_nodes[c->last_child].next_sibling = child;
        c->last_child = child;
    }
    c->child_count++;
}

INTERNAL uint32_t wj_object_find_child(uint32_t obj, const BYTE *key, uint32_t key_len) {
    uint32_t cur = g_nodes[obj].first_child;
    while (cur != 0u) {
        if (wj_bytes_eq(g_strbuf + g_nodes[cur].key_off, g_nodes[cur].key_len, key, key_len)) {
            return cur;
        }
        cur = g_nodes[cur].next_sibling;
    }
    return 0u;
}

INTERNAL BOOL wj_object_replace_member(uint32_t obj, uint32_t old_node, uint32_t new_node) {
    uint32_t prev = 0u;
    uint32_t cur  = g_nodes[obj].first_child;
    while (cur != 0u) {
        if (cur == old_node) {
            g_nodes[new_node].key_off      = g_nodes[old_node].key_off;
            g_nodes[new_node].key_len      = g_nodes[old_node].key_len;
            g_nodes[new_node].next_sibling = g_nodes[old_node].next_sibling;
            if (prev == 0u) {
                g_nodes[obj].first_child = new_node;
            } else {
                g_nodes[prev].next_sibling = new_node;
            }
            if (g_nodes[obj].last_child == old_node) {
                g_nodes[obj].last_child = new_node;
            }
            g_nodes[old_node].next_sibling = 0u;
            wj_free_node_recursive(old_node);
            return TRUE;
        }
        prev = cur;
        cur  = g_nodes[cur].next_sibling;
    }
    return FALSE;
}

/* ---- Recursive descent RFC 8259 parser ---- */

INTERNAL uint32_t wj_parse_value(JsonParser *p);

INTERNAL uint32_t wj_parse_object(JsonParser *p) {
    uint32_t obj;
    if (p->depth >= g_max_depth) {
        wj_parser_err(p, JSON_ERR_IMPLEMENTATION_LIMIT);
        return 0u;
    }
    obj = wj_alloc_node(JSON_TYPE_OBJECT);
    if (obj == 0u) return 0u;

    p->depth++;
    wj_advance(p); /* skip '{' */
    wj_skip_ws(p);

    if (p->pos < p->len && p->src[p->pos] == (BYTE)'}') {
        wj_advance(p);
        p->depth--;
        return obj;
    }

    for (;;) {
        uint32_t k_off = 0u;
        uint32_t k_len = 0u;
        uint32_t val   = 0u;
        uint32_t existing = 0u;
        wj_skip_ws(p);
        if (p->pos >= p->len || p->src[p->pos] != (BYTE)'"') {
            wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
            wj_free_node_recursive(obj);
            p->depth--;
            return 0u;
        }
        if (!wj_parse_string_to_arena(p, &k_off, &k_len)) {
            wj_free_node_recursive(obj);
            p->depth--;
            return 0u;
        }
        wj_skip_ws(p);
        if (p->pos >= p->len || p->src[p->pos] != (BYTE)':') {
            wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
            wj_free_node_recursive(obj);
            p->depth--;
            return 0u;
        }
        wj_advance(p); /* skip ':' */
        val = wj_parse_value(p);
        if (val == 0u) {
            wj_free_node_recursive(obj);
            p->depth--;
            return 0u;
        }
        existing = wj_object_find_child(obj, g_strbuf + k_off, k_len);
        if (existing != 0u) {
            wj_object_replace_member(obj, existing, val);
        } else {
            g_nodes[val].key_off = k_off;
            g_nodes[val].key_len = k_len;
            wj_container_append_child(obj, val);
        }
        wj_skip_ws(p);
        if (p->pos >= p->len) {
            wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
            wj_free_node_recursive(obj);
            p->depth--;
            return 0u;
        }
        if (p->src[p->pos] == (BYTE)'}') {
            wj_advance(p);
            break;
        }
        if (p->src[p->pos] == (BYTE)',') {
            wj_advance(p);
            continue;
        }
        wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
        wj_free_node_recursive(obj);
        p->depth--;
        return 0u;
    }
    p->depth--;
    return obj;
}

INTERNAL uint32_t wj_parse_array(JsonParser *p) {
    uint32_t arr;
    if (p->depth >= g_max_depth) {
        wj_parser_err(p, JSON_ERR_IMPLEMENTATION_LIMIT);
        return 0u;
    }
    arr = wj_alloc_node(JSON_TYPE_ARRAY);
    if (arr == 0u) return 0u;

    p->depth++;
    wj_advance(p); /* skip '[' */
    wj_skip_ws(p);

    if (p->pos < p->len && p->src[p->pos] == (BYTE)']') {
        wj_advance(p);
        p->depth--;
        return arr;
    }

    for (;;) {
        uint32_t elem = wj_parse_value(p);
        if (elem == 0u) {
            wj_free_node_recursive(arr);
            p->depth--;
            return 0u;
        }
        wj_container_append_child(arr, elem);
        wj_skip_ws(p);
        if (p->pos >= p->len) {
            wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
            wj_free_node_recursive(arr);
            p->depth--;
            return 0u;
        }
        if (p->src[p->pos] == (BYTE)']') {
            wj_advance(p);
            break;
        }
        if (p->src[p->pos] == (BYTE)',') {
            wj_advance(p);
            continue;
        }
        wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
        wj_free_node_recursive(arr);
        p->depth--;
        return 0u;
    }
    p->depth--;
    return arr;
}

INTERNAL uint32_t wj_parse_value(JsonParser *p) {
    BYTE c;
    wj_skip_ws(p);
    if (p->pos >= p->len) {
        wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
        return 0u;
    }
    c = p->src[p->pos];
    if (c == (BYTE)'{') {
        return wj_parse_object(p);
    }
    if (c == (BYTE)'[') {
        return wj_parse_array(p);
    }
    if (c == (BYTE)'"') {
        uint32_t off = 0u, len = 0u, node;
        if (!wj_parse_string_to_arena(p, &off, &len)) {
            return 0u;
        }
        node = wj_alloc_node(JSON_TYPE_STRING);
        if (node == 0u) return 0u;
        g_nodes[node].val_off = off;
        g_nodes[node].val_len = len;
        return node;
    }
    if (c == (BYTE)'t') {
        if (p->len - p->pos >= 4u &&
            p->src[p->pos + 1u] == (BYTE)'r' &&
            p->src[p->pos + 2u] == (BYTE)'u' &&
            p->src[p->pos + 3u] == (BYTE)'e') {
            uint32_t node = wj_alloc_node(JSON_TYPE_BOOLEAN);
            if (node == 0u) return 0u;
            g_nodes[node].bool_val = 1u;
            p->pos += 4u;
            p->col += 4u;
            return node;
        }
        wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
        return 0u;
    }
    if (c == (BYTE)'f') {
        if (p->len - p->pos >= 5u &&
            p->src[p->pos + 1u] == (BYTE)'a' &&
            p->src[p->pos + 2u] == (BYTE)'l' &&
            p->src[p->pos + 3u] == (BYTE)'s' &&
            p->src[p->pos + 4u] == (BYTE)'e') {
            uint32_t node = wj_alloc_node(JSON_TYPE_BOOLEAN);
            if (node == 0u) return 0u;
            g_nodes[node].bool_val = 0u;
            p->pos += 5u;
            p->col += 5u;
            return node;
        }
        wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
        return 0u;
    }
    if (c == (BYTE)'n') {
        if (p->len - p->pos >= 4u &&
            p->src[p->pos + 1u] == (BYTE)'u' &&
            p->src[p->pos + 2u] == (BYTE)'l' &&
            p->src[p->pos + 3u] == (BYTE)'l') {
            uint32_t node = wj_alloc_node(JSON_TYPE_NULL);
            if (node == 0u) return 0u;
            p->pos += 4u;
            p->col += 4u;
            return node;
        }
        wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
        return 0u;
    }
    if (c == (BYTE)'-' || wj_is_digit(c)) {
        double v = 0.0;
        uint32_t node;
        if (!wj_parse_number(p, &v)) {
            return 0u;
        }
        node = wj_alloc_node(JSON_TYPE_NUMBER);
        if (node == 0u) return 0u;
        g_nodes[node].num_val = v;
        return node;
    }
    wj_parser_err(p, JSON_ERR_INVALID_JSON_STRING);
    return 0u;
}

/* ---- Serializer helpers ---- */

INTERNAL void wj_write_byte(JsonWriter *w, BYTE b) {
    if (w->overflow) return;
    if (w->pos >= w->cap) {
        w->overflow = TRUE;
        return;
    }
    w->dst[w->pos++] = b;
}

INTERNAL void wj_write_bytes(JsonWriter *w, const BYTE *src, uint32_t len) {
    uint32_t i;
    if (w->overflow) return;
    if (len > w->cap - w->pos) {
        w->overflow = TRUE;
        return;
    }
    for (i = 0u; i < len; i++) {
        w->dst[w->pos + i] = src[i];
    }
    w->pos += len;
}

INTERNAL void wj_write_cstr(JsonWriter *w, const char *s) {
    while (*s != '\0') {
        wj_write_byte(w, (BYTE)*s++);
    }
}

INTERNAL void wj_write_indent(JsonWriter *w) {
    uint32_t n = w->depth * w->indent;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        wj_write_byte(w, (BYTE)' ');
    }
}

INTERNAL void wj_write_escaped_body(JsonWriter *w, const BYTE *src, uint32_t len) {
    static const BYTE hex[16] = "0123456789abcdef";
    uint32_t i;
    for (i = 0u; i < len; i++) {
        BYTE c = src[i];
        switch (c) {
            case (BYTE)'"':  wj_write_cstr(w, "\\\""); break;
            case (BYTE)'\\': wj_write_cstr(w, "\\\\"); break;
            case 0x08u:      wj_write_cstr(w, "\\b");  break;
            case 0x0Cu:      wj_write_cstr(w, "\\f");  break;
            case 0x0Au:      wj_write_cstr(w, "\\n");  break;
            case 0x0Du:      wj_write_cstr(w, "\\r");  break;
            case 0x09u:      wj_write_cstr(w, "\\t");  break;
            default:
                if (c < 0x20u) {
                    BYTE esc[6];
                    esc[0] = (BYTE)'\\';
                    esc[1] = (BYTE)'u';
                    esc[2] = (BYTE)'0';
                    esc[3] = (BYTE)'0';
                    esc[4] = hex[(c >> 4) & 0x0Fu];
                    esc[5] = hex[c & 0x0Fu];
                    wj_write_bytes(w, esc, 6u);
                } else {
                    wj_write_byte(w, c);
                }
                break;
        }
    }
}

INTERNAL void wj_write_quoted_string(JsonWriter *w, const BYTE *src, uint32_t len) {
    wj_write_byte(w, (BYTE)'"');
    wj_write_escaped_body(w, src, len);
    wj_write_byte(w, (BYTE)'"');
}

INTERNAL void wj_write_uint64(JsonWriter *w, uint64_t v) {
    BYTE buf[24];
    uint32_t n = 0u;
    if (v == 0u) {
        wj_write_byte(w, (BYTE)'0');
        return;
    }
    while (v > 0u) {
        buf[n++] = (BYTE)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0u) {
        wj_write_byte(w, buf[--n]);
    }
}

INTERNAL void wj_write_number(JsonWriter *w, double v) {
    double av;
    uint64_t ipart;
    double frac;
    int32_t exp = 0;

    if (!wj_is_finite(v)) {
        wj_set_error(JSON_ERR_INVALID_JSON_NUMBER, 0u, 1u, 1u);
        w->overflow = TRUE;
        return;
    }
    if (v == 0.0) {
        wj_write_byte(w, (BYTE)'0');
        return;
    }
    if (v < 0.0) {
        wj_write_byte(w, (BYTE)'-');
        av = -v;
    } else {
        av = v;
    }

    /* Exact integers up to 2^53 (9007199254740992) */
    if (av <= 9007199254740992.0) {
        ipart = (uint64_t)av;
        if ((double)ipart == av) {
            wj_write_uint64(w, ipart);
            return;
        }
    }

    /* Use scientific notation outside [1e-4, 1e15) */
    if (av >= 1e15 || av < 1e-4) {
        double scaled = av;
        while (scaled >= 10.0) {
            scaled /= 10.0;
            exp++;
        }
        while (scaled < 1.0) {
            scaled *= 10.0;
            exp--;
        }
        /* Print up to 15 significant digits and trim trailing zeros */
        {
            uint32_t digits[16];
            uint32_t i, last = 0u;
            double rem = scaled;
            for (i = 0u; i < 15u; i++) {
                uint32_t d = (uint32_t)rem;
                if (d > 9u) d = 9u;
                digits[i] = d;
                rem = (rem - (double)d) * 10.0;
                if (d != 0u) last = i;
            }
            if (rem >= 5.0) {
                int32_t k = 14;
                while (k >= 0) {
                    digits[k]++;
                    if (digits[k] < 10u) break;
                    digits[k] = 0u;
                    k--;
                }
                if (k < 0) {
                    digits[0] = 1u;
                    exp++;
                    last = 0u;
                } else if ((uint32_t)k > last) {
                    last = (uint32_t)k;
                }
                /* Recompute last non-zero */
                last = 0u;
                for (i = 0u; i < 15u; i++) {
                    if (digits[i] != 0u) last = i;
                }
            }
            wj_write_byte(w, (BYTE)('0' + digits[0]));
            if (last > 0u) {
                wj_write_byte(w, (BYTE)'.');
                for (i = 1u; i <= last; i++) {
                    wj_write_byte(w, (BYTE)('0' + digits[i]));
                }
            }
            wj_write_byte(w, (BYTE)'e');
            if (exp >= 0) {
                wj_write_byte(w, (BYTE)'+');
                wj_write_uint64(w, (uint64_t)exp);
            } else {
                wj_write_byte(w, (BYTE)'-');
                wj_write_uint64(w, (uint64_t)(-exp));
            }
        }
        return;
    }

    /* Fixed decimal format for [1e-4, 1e15) */
    ipart = (uint64_t)av;
    frac  = av - (double)ipart;
    wj_write_uint64(w, ipart);
    if (frac > 0.0) {
        BYTE fbuf[16];
        uint32_t i, last = 0u;
        uint32_t max_frac = 12u;
        double rem = frac;
        for (i = 0u; i < max_frac; i++) {
            uint32_t d;
            rem *= 10.0;
            d = (uint32_t)rem;
            if (d > 9u) d = 9u;
            fbuf[i] = (BYTE)('0' + d);
            rem -= (double)d;
            if (d != 0u) last = i + 1u;
        }
        if (rem >= 0.5) {
            int32_t k = (int32_t)max_frac - 1;
            while (k >= 0) {
                if (fbuf[k] < (BYTE)'9') {
                    fbuf[k]++;
                    break;
                }
                fbuf[k] = (BYTE)'0';
                k--;
            }
            if (k < 0) {
                /* Carry into integer part: rewrite entire number cleanly */
                w->pos = 0u;
                wj_write_number(w, (v < 0.0) ? -(double)(ipart + 1u) : (double)(ipart + 1u));
                return;
            }
            last = 0u;
            for (i = 0u; i < max_frac; i++) {
                if (fbuf[i] != (BYTE)'0') last = i + 1u;
            }
        }
        if (last > 0u) {
            wj_write_byte(w, (BYTE)'.');
            wj_write_bytes(w, fbuf, last);
        }
    }
    (void)wj_abs;
}

INTERNAL void wj_write_node(JsonWriter *w, uint32_t h) {
    const JsonNode *n;
    if (w->overflow || !wj_valid_handle(h)) {
        w->overflow = TRUE;
        return;
    }
    n = &g_nodes[h];
    switch (n->type) {
        case JSON_TYPE_NULL:
            wj_write_cstr(w, "null");
            break;
        case JSON_TYPE_BOOLEAN:
            wj_write_cstr(w, n->bool_val ? "true" : "false");
            break;
        case JSON_TYPE_NUMBER:
            wj_write_number(w, n->num_val);
            break;
        case JSON_TYPE_STRING:
            wj_write_quoted_string(w, g_strbuf + n->val_off, n->val_len);
            break;
        case JSON_TYPE_ARRAY: {
            uint32_t child = n->first_child;
            wj_write_byte(w, (BYTE)'[');
            if (child != 0u) {
                if (w->indent > 0u) {
                    wj_write_byte(w, 0x0Au);
                    w->depth++;
                }
                while (child != 0u) {
                    if (w->indent > 0u) wj_write_indent(w);
                    wj_write_node(w, child);
                    child = g_nodes[child].next_sibling;
                    if (child != 0u) {
                        wj_write_byte(w, (BYTE)',');
                    }
                    if (w->indent > 0u) {
                        wj_write_byte(w, 0x0Au);
                    }
                }
                if (w->indent > 0u) {
                    w->depth--;
                    wj_write_indent(w);
                }
            }
            wj_write_byte(w, (BYTE)']');
            break;
        }
        case JSON_TYPE_OBJECT: {
            uint32_t child = n->first_child;
            wj_write_byte(w, (BYTE)'{');
            if (child != 0u) {
                if (w->indent > 0u) {
                    wj_write_byte(w, 0x0Au);
                    w->depth++;
                }
                while (child != 0u) {
                    if (w->indent > 0u) wj_write_indent(w);
                    wj_write_quoted_string(w, g_strbuf + g_nodes[child].key_off, g_nodes[child].key_len);
                    wj_write_byte(w, (BYTE)':');
                    if (w->indent > 0u) wj_write_byte(w, (BYTE)' ');
                    wj_write_node(w, child);
                    child = g_nodes[child].next_sibling;
                    if (child != 0u) {
                        wj_write_byte(w, (BYTE)',');
                    }
                    if (w->indent > 0u) {
                        wj_write_byte(w, 0x0Au);
                    }
                }
                if (w->indent > 0u) {
                    w->depth--;
                    wj_write_indent(w);
                }
            }
            wj_write_byte(w, (BYTE)'}');
            break;
        }
        default:
            w->overflow = TRUE;
            break;
    }
}

/* ---- Exported API ---- */

WASM_EXPORT void WinJsonReset(void) {
    uint32_t i;
    for (i = 0u; i < g_node_watermark && i <= WINJSON_MAX_NODES; i++) {
        g_nodes[i].in_use = 0u;
    }
    g_node_watermark = 1u;
    g_node_live      = 0u;
    g_freelist_head  = 0u;
    g_str_used       = 0u;
    wj_clear_error();
}

WASM_EXPORT BYTE *WinJsonGetIoBuffer(void) {
    return g_iobuf;
}

WASM_EXPORT uint32_t WinJsonGetIoBufferSize(void) {
    return WINJSON_MAX_IOBUF;
}

WASM_EXPORT uint32_t WinJsonGetNodeCount(void) {
    return g_node_live;
}

WASM_EXPORT uint32_t WinJsonGetNodeCapacity(void) {
    return WINJSON_MAX_NODES;
}

WASM_EXPORT uint32_t WinJsonGetStringArenaUsed(void) {
    return g_str_used;
}

WASM_EXPORT uint32_t WinJsonGetStringArenaCapacity(void) {
    return WINJSON_MAX_STRBUF;
}

WASM_EXPORT void WinJsonSetMaxDepth(uint32_t depth) {
    if (depth < 1u) {
        g_max_depth = 1u;
    } else if (depth > WINJSON_HARD_MAX_DEPTH) {
        g_max_depth = WINJSON_HARD_MAX_DEPTH;
    } else {
        g_max_depth = depth;
    }
}

WASM_EXPORT uint32_t WinJsonGetMaxDepth(void) {
    return g_max_depth;
}

WASM_EXPORT uint32_t WinJsonGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t WinJsonGetErrorOffset(void) {
    return g_error_offset;
}

WASM_EXPORT uint32_t WinJsonGetErrorLine(void) {
    return g_error_line;
}

WASM_EXPORT uint32_t WinJsonGetErrorCol(void) {
    return g_error_col;
}

WASM_EXPORT uint32_t WinJsonParse(const BYTE *src, uint32_t len) {
    JsonParser p;
    uint32_t root;
    wj_clear_error();
    if (!src && len > 0u) {
        wj_set_error(JSON_ERR_INVALID_JSON_STRING, 0u, 1u, 1u);
        return 0u;
    }
    p.src   = src;
    p.len   = len;
    p.pos   = 0u;
    p.line  = 1u;
    p.col   = 1u;
    p.depth = 0u;

    root = wj_parse_value(&p);
    if (root == 0u) {
        return 0u;
    }
    wj_skip_ws(&p);
    if (p.pos != p.len) {
        wj_parser_err(&p, JSON_ERR_INVALID_JSON_STRING);
        wj_free_node_recursive(root);
        return 0u;
    }
    return root;
}

WASM_EXPORT BOOL WinJsonTryParse(const BYTE *src, uint32_t len, uint32_t *out_handle) {
    uint32_t h = WinJsonParse(src, len);
    if (out_handle) {
        *out_handle = h;
    }
    return (h != 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOL WinJsonValidate(const BYTE *src, uint32_t len) {
    uint32_t saved_str_used = g_str_used;
    uint32_t h = WinJsonParse(src, len);
    if (h == 0u) {
        g_str_used = saved_str_used;
        return FALSE;
    }
    wj_free_node_recursive(h);
    g_str_used = saved_str_used;
    return TRUE;
}

WASM_EXPORT uint32_t WinJsonStringify(uint32_t handle, BYTE *dst, uint32_t cap) {
    JsonWriter w;
    wj_clear_error();
    if (!dst || !wj_valid_handle(handle)) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
        return WINJSON_ERROR_SENTINEL;
    }
    w.dst      = dst;
    w.cap      = cap;
    w.pos      = 0u;
    w.indent   = 0u;
    w.depth    = 0u;
    w.overflow = FALSE;
    wj_write_node(&w, handle);
    if (w.overflow) {
        if (g_last_error == JSON_ERR_UNKNOWN) {
            wj_set_error(JSON_ERR_IMPLEMENTATION_LIMIT, w.pos, 1u, 1u);
        }
        return WINJSON_ERROR_SENTINEL;
    }
    return w.pos;
}

WASM_EXPORT uint32_t WinJsonStringifyPretty(uint32_t handle, BYTE *dst, uint32_t cap, uint32_t indent_spaces) {
    JsonWriter w;
    wj_clear_error();
    if (!dst || !wj_valid_handle(handle)) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
        return WINJSON_ERROR_SENTINEL;
    }
    if (indent_spaces > 16u) indent_spaces = 16u;
    w.dst      = dst;
    w.cap      = cap;
    w.pos      = 0u;
    w.indent   = indent_spaces;
    w.depth    = 0u;
    w.overflow = FALSE;
    wj_write_node(&w, handle);
    if (w.overflow) {
        if (g_last_error == JSON_ERR_UNKNOWN) {
            wj_set_error(JSON_ERR_IMPLEMENTATION_LIMIT, w.pos, 1u, 1u);
        }
        return WINJSON_ERROR_SENTINEL;
    }
    return w.pos;
}

WASM_EXPORT uint32_t WinJsonEscapeString(const BYTE *src, uint32_t src_len, BYTE *dst, uint32_t dst_cap) {
    JsonWriter w;
    wj_clear_error();
    if ((!src && src_len > 0u) || !dst) {
        wj_set_error(JSON_ERR_INVALID_JSON_STRING, 0u, 1u, 1u);
        return WINJSON_ERROR_SENTINEL;
    }
    w.dst      = dst;
    w.cap      = dst_cap;
    w.pos      = 0u;
    w.indent   = 0u;
    w.depth    = 0u;
    w.overflow = FALSE;
    wj_write_escaped_body(&w, src, src_len);
    if (w.overflow) {
        wj_set_error(JSON_ERR_IMPLEMENTATION_LIMIT, w.pos, 1u, 1u);
        return WINJSON_ERROR_SENTINEL;
    }
    return w.pos;
}

WASM_EXPORT uint32_t WinJsonUnescapeString(const BYTE *src, uint32_t src_len, BYTE *dst, uint32_t dst_cap) {
    uint32_t written  = 0u;
    uint32_t consumed = 0u;
    uint32_t err_off  = 0u;
    wj_clear_error();
    if ((!src && src_len > 0u) || !dst) {
        wj_set_error(JSON_ERR_INVALID_JSON_STRING, 0u, 1u, 1u);
        return WINJSON_ERROR_SENTINEL;
    }
    if (!wj_decode_string_core(src, src_len, FALSE, dst, dst_cap, &written, &consumed, &err_off)) {
        wj_set_error(JSON_ERR_INVALID_JSON_STRING, err_off, 1u, err_off + 1u);
        return WINJSON_ERROR_SENTINEL;
    }
    return written;
}

/* ---- Value constructors ---- */

WASM_EXPORT uint32_t WinJsonCreateNull(void) {
    wj_clear_error();
    return wj_alloc_node(JSON_TYPE_NULL);
}

WASM_EXPORT uint32_t WinJsonCreateBoolean(BYTE val) {
    uint32_t h;
    wj_clear_error();
    h = wj_alloc_node(JSON_TYPE_BOOLEAN);
    if (h != 0u) {
        g_nodes[h].bool_val = val ? 1u : 0u;
    }
    return h;
}

WASM_EXPORT uint32_t WinJsonCreateNumber(double val) {
    uint32_t h;
    wj_clear_error();
    if (!wj_is_finite(val)) {
        wj_set_error(JSON_ERR_INVALID_JSON_NUMBER, 0u, 1u, 1u);
        return 0u;
    }
    h = wj_alloc_node(JSON_TYPE_NUMBER);
    if (h != 0u) {
        g_nodes[h].num_val = (val == 0.0) ? 0.0 : val;
    }
    return h;
}

WASM_EXPORT uint32_t WinJsonCreateString(const BYTE *src, uint32_t len) {
    uint32_t off = 0u;
    uint32_t h;
    wj_clear_error();
    if (!src && len > 0u) {
        wj_set_error(JSON_ERR_INVALID_JSON_STRING, 0u, 1u, 1u);
        return 0u;
    }
    if (!wj_alloc_str(src, len, &off)) {
        return 0u;
    }
    h = wj_alloc_node(JSON_TYPE_STRING);
    if (h != 0u) {
        g_nodes[h].val_off = off;
        g_nodes[h].val_len = len;
    }
    return h;
}

WASM_EXPORT uint32_t WinJsonCreateArray(void) {
    wj_clear_error();
    return wj_alloc_node(JSON_TYPE_ARRAY);
}

WASM_EXPORT uint32_t WinJsonCreateObject(void) {
    wj_clear_error();
    return wj_alloc_node(JSON_TYPE_OBJECT);
}

WASM_EXPORT void WinJsonFreeNode(uint32_t handle) {
    wj_free_node_recursive(handle);
}

/* ---- Value inspection / mutation ---- */

WASM_EXPORT uint32_t WinJsonGetValueType(uint32_t handle) {
    if (!wj_valid_handle(handle)) {
        return JSON_TYPE_INVALID;
    }
    return (uint32_t)g_nodes[handle].type;
}

WASM_EXPORT BYTE WinJsonGetBoolean(uint32_t handle) {
    if (!wj_valid_handle(handle) || g_nodes[handle].type != JSON_TYPE_BOOLEAN) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
        return 0u;
    }
    return g_nodes[handle].bool_val;
}

WASM_EXPORT double WinJsonGetNumber(uint32_t handle) {
    if (!wj_valid_handle(handle) || g_nodes[handle].type != JSON_TYPE_NUMBER) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
        return 0.0;
    }
    return g_nodes[handle].num_val;
}

WASM_EXPORT const BYTE *WinJsonGetStringPtr(uint32_t handle) {
    if (!wj_valid_handle(handle) || g_nodes[handle].type != JSON_TYPE_STRING) {
        return NULL;
    }
    return g_strbuf + g_nodes[handle].val_off;
}

WASM_EXPORT uint32_t WinJsonGetStringLength(uint32_t handle) {
    if (!wj_valid_handle(handle) || g_nodes[handle].type != JSON_TYPE_STRING) {
        return 0u;
    }
    return g_nodes[handle].val_len;
}

WASM_EXPORT uint32_t WinJsonCopyString(uint32_t handle, BYTE *dst, uint32_t cap) {
    uint32_t len;
    if (!dst || !wj_valid_handle(handle) || g_nodes[handle].type != JSON_TYPE_STRING) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
        return WINJSON_ERROR_SENTINEL;
    }
    len = g_nodes[handle].val_len;
    if (len > cap) {
        wj_set_error(JSON_ERR_IMPLEMENTATION_LIMIT, 0u, 1u, 1u);
        return WINJSON_ERROR_SENTINEL;
    }
    wj_copy_bytes(dst, g_strbuf + g_nodes[handle].val_off, len);
    return len;
}

WASM_EXPORT BOOL WinJsonSetNull(uint32_t handle) {
    if (!wj_valid_handle(handle)) return FALSE;
    if (g_nodes[handle].type == JSON_TYPE_OBJECT || g_nodes[handle].type == JSON_TYPE_ARRAY) {
        uint32_t child = g_nodes[handle].first_child;
        while (child != 0u) {
            uint32_t next = g_nodes[child].next_sibling;
            wj_free_node_recursive(child);
            child = next;
        }
        g_nodes[handle].first_child = 0u;
        g_nodes[handle].last_child  = 0u;
        g_nodes[handle].child_count = 0u;
    }
    g_nodes[handle].type     = JSON_TYPE_NULL;
    g_nodes[handle].bool_val = 0u;
    g_nodes[handle].num_val  = 0.0;
    g_nodes[handle].val_off  = 0u;
    g_nodes[handle].val_len  = 0u;
    return TRUE;
}

WASM_EXPORT BOOL WinJsonSetBoolean(uint32_t handle, BYTE val) {
    if (!WinJsonSetNull(handle)) return FALSE;
    g_nodes[handle].type     = JSON_TYPE_BOOLEAN;
    g_nodes[handle].bool_val = val ? 1u : 0u;
    return TRUE;
}

WASM_EXPORT BOOL WinJsonSetNumber(uint32_t handle, double val) {
    if (!wj_is_finite(val)) {
        wj_set_error(JSON_ERR_INVALID_JSON_NUMBER, 0u, 1u, 1u);
        return FALSE;
    }
    if (!WinJsonSetNull(handle)) return FALSE;
    g_nodes[handle].type    = JSON_TYPE_NUMBER;
    g_nodes[handle].num_val = (val == 0.0) ? 0.0 : val;
    return TRUE;
}

WASM_EXPORT BOOL WinJsonSetString(uint32_t handle, const BYTE *src, uint32_t len) {
    uint32_t off = 0u;
    if (!src && len > 0u) return FALSE;
    if (!wj_valid_handle(handle)) return FALSE;
    if (!wj_alloc_str(src, len, &off)) return FALSE;
    if (!WinJsonSetNull(handle)) return FALSE;
    g_nodes[handle].type    = JSON_TYPE_STRING;
    g_nodes[handle].val_off = off;
    g_nodes[handle].val_len = len;
    return TRUE;
}

/* ---- Container operations ---- */

WASM_EXPORT uint32_t WinJsonGetSize(uint32_t container) {
    if (!wj_valid_handle(container)) return 0u;
    if (g_nodes[container].type != JSON_TYPE_OBJECT &&
        g_nodes[container].type != JSON_TYPE_ARRAY) {
        return 0u;
    }
    return g_nodes[container].child_count;
}

WASM_EXPORT BOOL WinJsonClear(uint32_t container) {
    uint32_t child, next;
    if (!wj_valid_handle(container)) return FALSE;
    if (g_nodes[container].type != JSON_TYPE_OBJECT &&
        g_nodes[container].type != JSON_TYPE_ARRAY) {
        return FALSE;
    }
    child = g_nodes[container].first_child;
    while (child != 0u) {
        next = g_nodes[child].next_sibling;
        wj_free_node_recursive(child);
        child = next;
    }
    g_nodes[container].first_child = 0u;
    g_nodes[container].last_child  = 0u;
    g_nodes[container].child_count = 0u;
    return TRUE;
}

/* ---- JsonObject operations ---- */

WASM_EXPORT BOOL WinJsonObjectHasKey(uint32_t obj, const BYTE *key, uint32_t key_len) {
    if (!wj_valid_handle(obj) || g_nodes[obj].type != JSON_TYPE_OBJECT) return FALSE;
    if (!key && key_len > 0u) return FALSE;
    return (wj_object_find_child(obj, key, key_len) != 0u) ? TRUE : FALSE;
}

WASM_EXPORT uint32_t WinJsonObjectGetNamedValue(uint32_t obj, const BYTE *key, uint32_t key_len) {
    uint32_t found;
    wj_clear_error();
    if (!wj_valid_handle(obj) || g_nodes[obj].type != JSON_TYPE_OBJECT || (!key && key_len > 0u)) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
        return 0u;
    }
    found = wj_object_find_child(obj, key, key_len);
    if (found == 0u) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
    }
    return found;
}

WASM_EXPORT BOOL WinJsonObjectSetNamedValue(uint32_t obj, const BYTE *key, uint32_t key_len, uint32_t val) {
    uint32_t existing;
    uint32_t k_off = 0u;
    wj_clear_error();
    if (!wj_valid_handle(obj) || g_nodes[obj].type != JSON_TYPE_OBJECT ||
        !wj_valid_handle(val) || (!key && key_len > 0u)) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
        return FALSE;
    }
    existing = wj_object_find_child(obj, key, key_len);
    if (existing != 0u) {
        if (existing == val) return TRUE;
        return wj_object_replace_member(obj, existing, val);
    }
    if (!wj_alloc_str(key, key_len, &k_off)) {
        return FALSE;
    }
    g_nodes[val].key_off = k_off;
    g_nodes[val].key_len = key_len;
    wj_container_append_child(obj, val);
    return TRUE;
}

WASM_EXPORT BOOL WinJsonObjectRemove(uint32_t obj, const BYTE *key, uint32_t key_len) {
    uint32_t prev = 0u;
    uint32_t cur;
    if (!wj_valid_handle(obj) || g_nodes[obj].type != JSON_TYPE_OBJECT || (!key && key_len > 0u)) {
        return FALSE;
    }
    cur = g_nodes[obj].first_child;
    while (cur != 0u) {
        if (wj_bytes_eq(g_strbuf + g_nodes[cur].key_off, g_nodes[cur].key_len, key, key_len)) {
            if (prev == 0u) {
                g_nodes[obj].first_child = g_nodes[cur].next_sibling;
            } else {
                g_nodes[prev].next_sibling = g_nodes[cur].next_sibling;
            }
            if (g_nodes[obj].last_child == cur) {
                g_nodes[obj].last_child = prev;
            }
            g_nodes[obj].child_count--;
            g_nodes[cur].next_sibling = 0u;
            wj_free_node_recursive(cur);
            return TRUE;
        }
        prev = cur;
        cur  = g_nodes[cur].next_sibling;
    }
    return FALSE;
}

INTERNAL uint32_t wj_child_at(uint32_t container, uint32_t index) {
    uint32_t cur;
    uint32_t i = 0u;
    if (!wj_valid_handle(container) || index >= g_nodes[container].child_count) {
        return 0u;
    }
    cur = g_nodes[container].first_child;
    while (cur != 0u && i < index) {
        cur = g_nodes[cur].next_sibling;
        i++;
    }
    return cur;
}

WASM_EXPORT const BYTE *WinJsonObjectGetKeyPtrAt(uint32_t obj, uint32_t index) {
    uint32_t c;
    if (!wj_valid_handle(obj) || g_nodes[obj].type != JSON_TYPE_OBJECT) return NULL;
    c = wj_child_at(obj, index);
    if (c == 0u) return NULL;
    return g_strbuf + g_nodes[c].key_off;
}

WASM_EXPORT uint32_t WinJsonObjectGetKeyLenAt(uint32_t obj, uint32_t index) {
    uint32_t c;
    if (!wj_valid_handle(obj) || g_nodes[obj].type != JSON_TYPE_OBJECT) return 0u;
    c = wj_child_at(obj, index);
    if (c == 0u) return 0u;
    return g_nodes[c].key_len;
}

WASM_EXPORT uint32_t WinJsonObjectGetValueAt(uint32_t obj, uint32_t index) {
    if (!wj_valid_handle(obj) || g_nodes[obj].type != JSON_TYPE_OBJECT) return 0u;
    return wj_child_at(obj, index);
}

WASM_EXPORT BYTE WinJsonObjectGetNamedBoolean(uint32_t obj, const BYTE *key, uint32_t key_len, BYTE default_val) {
    uint32_t h = WinJsonObjectGetNamedValue(obj, key, key_len);
    if (h == 0u || g_nodes[h].type != JSON_TYPE_BOOLEAN) return default_val;
    return g_nodes[h].bool_val;
}

WASM_EXPORT double WinJsonObjectGetNamedNumber(uint32_t obj, const BYTE *key, uint32_t key_len, double default_val) {
    uint32_t h = WinJsonObjectGetNamedValue(obj, key, key_len);
    if (h == 0u || g_nodes[h].type != JSON_TYPE_NUMBER) return default_val;
    return g_nodes[h].num_val;
}

/* ---- JsonArray operations ---- */

WASM_EXPORT uint32_t WinJsonArrayGetAt(uint32_t arr, uint32_t index) {
    if (!wj_valid_handle(arr) || g_nodes[arr].type != JSON_TYPE_ARRAY) return 0u;
    return wj_child_at(arr, index);
}

WASM_EXPORT BOOL WinJsonArrayAppend(uint32_t arr, uint32_t val) {
    if (!wj_valid_handle(arr) || g_nodes[arr].type != JSON_TYPE_ARRAY || !wj_valid_handle(val)) {
        return FALSE;
    }
    wj_container_append_child(arr, val);
    return TRUE;
}

WASM_EXPORT BOOL WinJsonArraySetAt(uint32_t arr, uint32_t index, uint32_t val) {
    uint32_t prev = 0u;
    uint32_t cur;
    uint32_t i = 0u;
    if (!wj_valid_handle(arr) || g_nodes[arr].type != JSON_TYPE_ARRAY ||
        !wj_valid_handle(val) || index >= g_nodes[arr].child_count) {
        return FALSE;
    }
    cur = g_nodes[arr].first_child;
    while (cur != 0u && i < index) {
        prev = cur;
        cur  = g_nodes[cur].next_sibling;
        i++;
    }
    if (cur == 0u) return FALSE;
    if (cur == val) return TRUE;
    g_nodes[val].next_sibling = g_nodes[cur].next_sibling;
    if (prev == 0u) {
        g_nodes[arr].first_child = val;
    } else {
        g_nodes[prev].next_sibling = val;
    }
    if (g_nodes[arr].last_child == cur) {
        g_nodes[arr].last_child = val;
    }
    g_nodes[cur].next_sibling = 0u;
    wj_free_node_recursive(cur);
    return TRUE;
}

WASM_EXPORT BOOL WinJsonArrayInsertAt(uint32_t arr, uint32_t index, uint32_t val) {
    uint32_t prev = 0u;
    uint32_t cur;
    uint32_t i = 0u;
    if (!wj_valid_handle(arr) || g_nodes[arr].type != JSON_TYPE_ARRAY || !wj_valid_handle(val)) {
        return FALSE;
    }
    if (index >= g_nodes[arr].child_count) {
        wj_container_append_child(arr, val);
        return TRUE;
    }
    cur = g_nodes[arr].first_child;
    while (cur != 0u && i < index) {
        prev = cur;
        cur  = g_nodes[cur].next_sibling;
        i++;
    }
    g_nodes[val].next_sibling = cur;
    if (prev == 0u) {
        g_nodes[arr].first_child = val;
    } else {
        g_nodes[prev].next_sibling = val;
    }
    g_nodes[arr].child_count++;
    return TRUE;
}

WASM_EXPORT BOOL WinJsonArrayRemoveAt(uint32_t arr, uint32_t index) {
    uint32_t prev = 0u;
    uint32_t cur;
    uint32_t i = 0u;
    if (!wj_valid_handle(arr) || g_nodes[arr].type != JSON_TYPE_ARRAY ||
        index >= g_nodes[arr].child_count) {
        return FALSE;
    }
    cur = g_nodes[arr].first_child;
    while (cur != 0u && i < index) {
        prev = cur;
        cur  = g_nodes[cur].next_sibling;
        i++;
    }
    if (cur == 0u) return FALSE;
    if (prev == 0u) {
        g_nodes[arr].first_child = g_nodes[cur].next_sibling;
    } else {
        g_nodes[prev].next_sibling = g_nodes[cur].next_sibling;
    }
    if (g_nodes[arr].last_child == cur) {
        g_nodes[arr].last_child = prev;
    }
    g_nodes[arr].child_count--;
    g_nodes[cur].next_sibling = 0u;
    wj_free_node_recursive(cur);
    return TRUE;
}

WASM_EXPORT BYTE WinJsonArrayGetBooleanAt(uint32_t arr, uint32_t index, BYTE default_val) {
    uint32_t h = WinJsonArrayGetAt(arr, index);
    if (h == 0u || g_nodes[h].type != JSON_TYPE_BOOLEAN) return default_val;
    return g_nodes[h].bool_val;
}

WASM_EXPORT double WinJsonArrayGetNumberAt(uint32_t arr, uint32_t index, double default_val) {
    uint32_t h = WinJsonArrayGetAt(arr, index);
    if (h == 0u || g_nodes[h].type != JSON_TYPE_NUMBER) return default_val;
    return g_nodes[h].num_val;
}

/* ---- Path lookup (e.g. "user.roles[1].name", "$.items[0]", "[\"a.b\"]") ---- */

WASM_EXPORT uint32_t WinJsonSelectPath(uint32_t root, const BYTE *path, uint32_t path_len) {
    uint32_t cur = root;
    uint32_t pos = 0u;
    wj_clear_error();
    if (!wj_valid_handle(root) || (!path && path_len > 0u)) {
        wj_set_error(JSON_ERR_VALUE_NOT_FOUND, 0u, 1u, 1u);
        return 0u;
    }
    if (path_len == 0u) {
        return root;
    }
    if (path[0] == (BYTE)'$') {
        pos++;
        if (pos < path_len && path[pos] == (BYTE)'.') {
            pos++;
        }
    }
    while (pos < path_len) {
        if (path[pos] == (BYTE)'.') {
            pos++;
            if (pos >= path_len) {
                wj_set_error(JSON_ERR_VALUE_NOT_FOUND, pos, 1u, pos + 1u);
                return 0u;
            }
        }
        if (path[pos] == (BYTE)'[') {
            pos++;
            if (pos >= path_len) {
                wj_set_error(JSON_ERR_VALUE_NOT_FOUND, pos, 1u, pos + 1u);
                return 0u;
            }
            if (path[pos] == (BYTE)'"' || path[pos] == (BYTE)'\'') {
                BYTE quote = path[pos++];
                uint32_t kstart = pos;
                uint32_t klen;
                while (pos < path_len && path[pos] != quote) {
                    pos++;
                }
                if (pos >= path_len) {
                    wj_set_error(JSON_ERR_VALUE_NOT_FOUND, pos, 1u, pos + 1u);
                    return 0u;
                }
                klen = pos - kstart;
                pos++; /* closing quote */
                if (pos >= path_len || path[pos] != (BYTE)']') {
                    wj_set_error(JSON_ERR_VALUE_NOT_FOUND, pos, 1u, pos + 1u);
                    return 0u;
                }
                pos++; /* ']' */
                if (g_nodes[cur].type != JSON_TYPE_OBJECT) {
                    wj_set_error(JSON_ERR_VALUE_NOT_FOUND, kstart, 1u, kstart + 1u);
                    return 0u;
                }
                cur = wj_object_find_child(cur, path + kstart, klen);
                if (cur == 0u) {
                    wj_set_error(JSON_ERR_VALUE_NOT_FOUND, kstart, 1u, kstart + 1u);
                    return 0u;
                }
            } else {
                uint32_t idx = 0u;
                uint32_t dstart = pos;
                while (pos < path_len && wj_is_digit(path[pos])) {
                    idx = idx * 10u + (uint32_t)(path[pos] - (BYTE)'0');
                    pos++;
                }
                if (pos == dstart || pos >= path_len || path[pos] != (BYTE)']') {
                    wj_set_error(JSON_ERR_VALUE_NOT_FOUND, dstart, 1u, dstart + 1u);
                    return 0u;
                }
                pos++; /* ']' */
                if (g_nodes[cur].type != JSON_TYPE_ARRAY) {
                    wj_set_error(JSON_ERR_VALUE_NOT_FOUND, dstart, 1u, dstart + 1u);
                    return 0u;
                }
                cur = wj_child_at(cur, idx);
                if (cur == 0u) {
                    wj_set_error(JSON_ERR_VALUE_NOT_FOUND, dstart, 1u, dstart + 1u);
                    return 0u;
                }
            }
        } else {
            uint32_t kstart = pos;
            uint32_t klen;
            while (pos < path_len && path[pos] != (BYTE)'.' && path[pos] != (BYTE)'[') {
                pos++;
            }
            klen = pos - kstart;
            if (klen == 0u || g_nodes[cur].type != JSON_TYPE_OBJECT) {
                wj_set_error(JSON_ERR_VALUE_NOT_FOUND, kstart, 1u, kstart + 1u);
                return 0u;
            }
            cur = wj_object_find_child(cur, path + kstart, klen);
            if (cur == 0u) {
                wj_set_error(JSON_ERR_VALUE_NOT_FOUND, kstart, 1u, kstart + 1u);
                return 0u;
            }
        }
    }
    return cur;
}
