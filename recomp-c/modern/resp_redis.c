/*
 * Standalone wasm32 RESP2 / RESP3 (Redis Serialization Protocol) streaming
 * parser, validator, inline command parser, and encoder.
 *
 * Specifications implemented:
 * - RESP2:
 *     - + Simple String: +<data>\r\n (rejects embedded CR/LF)
 *     - - Error: -<data>\r\n (rejects embedded CR/LF)
 *     - : Integer: :[+-]?[0-9]+\r\n (signed 64-bit integer with overflow check)
 *     - $ Bulk String: $<len>\r\n<bytes>\r\n and $-1\r\n null bulk string
 *     - * Array: *<count>\r\n<elem>... and *-1\r\n null array
 * - RESP3:
 *     - _ Null: _\r\n
 *     - # Boolean: #t\r\n or #f\r\n
 *     - , Double: ,<num>\r\n (including inf, -inf, nan, decimal, exponent)
 *     - ( BigNum: ([+-]?[0-9]+\r\n
 *     - ! Blob Error: !<len>\r\n<bytes>\r\n
 *     - = Verbatim String: =<len>\r\n<enc3>:<bytes>\r\n (len >= 4, byte 3 == ':')
 *     - % Map: %<pairs>\r\n<key><val>...
 *     - ~ Set: ~<count>\r\n<elem>...
 *     - > Push: ><count>\r\n<elem>...
 *     - | Attribute: |<pairs>\r\n<key><val>...
 * - Inline commands:
 *     - Space/tab-delimited arguments with single/double quotes and escapes
 *       (\n, \r, \t, \b, \a, \\, \', \", \xHH) matching Redis sdssplitargs.
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Iterative nesting depth guard only (no recursion).
 * - Static buffers for IO, streaming accumulator, tokens, and parser stack.
 * - No signed char ABI parameters (uint8_t / BYTE only).
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and limits ---- */

#define RESP_ABI_VERSION        0x00010000u
#define RESP_DEFAULT_DEPTH      64u
#define RESP_HARD_MAX_DEPTH     256u
#define RESP_IO_BUF_SIZE        16384u
#define RESP_SCRATCH_SIZE       16384u
#define RESP_STREAM_BUF_SIZE    32768u
#define RESP_MAX_BULK_LEN       0x40000000u /* 1 GiB upper sanity bound */
#define RESP_MAX_INLINE_ARGS    128u
#define RESP_MAX_TOKENS         1024u

/* ---- RESP wire type tags (ASCII prefix byte) ---- */

#define RESP_TYPE_SIMPLE_STRING '+' /* 43 */
#define RESP_TYPE_ERROR         '-' /* 45 */
#define RESP_TYPE_INTEGER       ':' /* 58 */
#define RESP_TYPE_BULK_STRING   '$' /* 36 */
#define RESP_TYPE_ARRAY         '*' /* 42 */
#define RESP_TYPE_NULL          '_' /* 95 */
#define RESP_TYPE_BOOLEAN       '#' /* 35 */
#define RESP_TYPE_DOUBLE        ',' /* 44 */
#define RESP_TYPE_BIGNUM        '(' /* 40 */
#define RESP_TYPE_BLOB_ERROR    '!' /* 33 */
#define RESP_TYPE_VERBATIM      '=' /* 61 */
#define RESP_TYPE_MAP           '%' /* 37 */
#define RESP_TYPE_SET           '~' /* 126 */
#define RESP_TYPE_PUSH          '>' /* 62 */
#define RESP_TYPE_ATTRIBUTE     '|' /* 124 */

/* ---- Validation flags ---- */

#define RESP_FLAG_NONE          0x00u
#define RESP_FLAG_RESP2_ONLY    0x01u /* reject RESP3-only prefixes */
#define RESP_FLAG_STRICT_INT    0x02u /* reject -0 and leading zeros */
#define RESP_FLAG_NO_TRAILING   0x04u /* reject bytes after root frame */

/* ---- Error codes ---- */

#define RESP_OK                      0
#define RESP_INCOMPLETE             -1
#define RESP_ERR_NULL               -2
#define RESP_ERR_INVALID_TYPE       -3
#define RESP_ERR_INVALID_CRLF       -4
#define RESP_ERR_INVALID_INT        -5
#define RESP_ERR_INT_OVERFLOW       -6
#define RESP_ERR_INVALID_LEN        -7
#define RESP_ERR_LEN_OVERFLOW       -8
#define RESP_ERR_INVALID_BOOL       -9
#define RESP_ERR_INVALID_NULL       -10
#define RESP_ERR_INVALID_DOUBLE     -11
#define RESP_ERR_INVALID_BIGNUM     -12
#define RESP_ERR_INVALID_VERBATIM   -13
#define RESP_ERR_DEPTH_EXCEEDED     -14
#define RESP_ERR_INVALID_COUNT      -15
#define RESP_ERR_COUNT_OVERFLOW     -16
#define RESP_ERR_TRAILING_BYTES     -17
#define RESP_ERR_RESP3_DISALLOWED   -18
#define RESP_ERR_EMBEDDED_CRLF      -19
#define RESP_ERR_INLINE_QUOTE       -20
#define RESP_ERR_INLINE_ESCAPE      -21
#define RESP_ERR_INLINE_TRAILING    -22
#define RESP_ERR_TOO_MANY_ARGS      -23
#define RESP_ERR_BUF_FULL           -24
#define RESP_ERR_NOT_FOUND          -25
#define RESP_ERR_BAD_INDEX          -26
#define RESP_ERR_TYPE_MISMATCH      -27
#define RESP_ERR_BAD_ARG            -28
#define RESP_ERR_TOKEN_OVERFLOW     -29

/* ---- Iterative container stack frame ---- */

typedef struct {
    uint32_t kind;      /* '*', '%', '~', '>', '|' */
    uint64_t remaining; /* elements remaining (2 * pairs for map/attribute) */
} RespFrame;

/* ---- Parsed value metadata (returned via getters / struct) ---- */

typedef struct {
    uint32_t type;        /* RESP_TYPE_* */
    uint32_t is_null;     /* 1 if $-1, *-1, or _ */
    uint32_t frame_off;   /* start offset in input buffer */
    uint32_t frame_len;   /* total wire bytes consumed */
    uint32_t payload_off; /* offset of payload bytes */
    uint32_t payload_len; /* length of payload bytes */
    uint32_t enc_off;     /* verbatim encoding offset (3 bytes) */
    uint32_t bool_val;    /* 0 or 1 for RESP_TYPE_BOOLEAN */
    int64_t  int_val;     /* parsed value for RESP_TYPE_INTEGER */
    uint64_t elem_count;  /* element/pair count for containers */
    double   double_val;  /* parsed value for RESP_TYPE_DOUBLE */
    uint32_t max_depth;   /* deepest nesting seen while parsing */
    uint32_t total_nodes; /* total nodes visited while parsing */
} RespValueInfo;

/* ---- Flattened token entry (for resp_tokenize) ---- */

typedef struct {
    uint32_t type;
    uint32_t depth;
    uint32_t is_null;
    uint32_t payload_off;
    uint32_t payload_len;
    uint64_t count; /* element/pair count for container tokens */
} RespToken;

/* ---- Inline command argument span ---- */

typedef struct {
    uint32_t off;
    uint32_t len;
} RespArgSpan;

/* ---- Static buffers and diagnostic state ---- */

static BYTE g_in_buf[RESP_IO_BUF_SIZE];
static BYTE g_out_buf[RESP_IO_BUF_SIZE];
static BYTE g_scratch_buf[RESP_SCRATCH_SIZE];
static BYTE g_stream_buf[RESP_STREAM_BUF_SIZE];
static uint32_t g_stream_len = 0u;
static uint32_t g_stream_pos = 0u;

static RespFrame g_stack[RESP_HARD_MAX_DEPTH];
static RespValueInfo g_last_val;
static RespToken g_tokens[RESP_MAX_TOKENS];
static uint32_t g_token_count = 0u;

static RespArgSpan g_inline_args[RESP_MAX_INLINE_ARGS];
static BYTE g_inline_data[RESP_SCRATCH_SIZE];
static uint32_t g_inline_argc = 0u;
static uint32_t g_inline_data_len = 0u;

static int32_t g_last_err = RESP_OK;
static uint32_t g_last_err_pos = 0u;
static uint32_t g_last_max_depth = 0u;
static uint32_t g_last_nodes = 0u;
static uint32_t g_last_out_len = 0u;
static uint32_t g_last_consumed = 0u;

/* ---- Freestanding memory helpers ---- */

static void mem_zero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void mem_copy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    if (d == s || n == 0u) {
        return;
    }
    if (d < s) {
        for (i = 0u; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0u; i--) {
            d[i - 1u] = s[i - 1u];
        }
    }
}

static int32_t bytes_equal(const BYTE *a, uint32_t alen, const BYTE *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0u; i < alen; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static uint32_t cstr_len(const BYTE *s, uint32_t max_len) {
    uint32_t i = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static int32_t is_digit(BYTE c) {
    return (c >= '0' && c <= '9') ? 1 : 0;
}

static int32_t hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (int32_t)(c - '0');
    if (c >= 'a' && c <= 'f') return (int32_t)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int32_t)(c - 'A' + 10);
    return -1;
}

static BYTE to_lower_ascii(BYTE c) {
    if (c >= 'A' && c <= 'Z') return (BYTE)(c + 32u);
    return c;
}

static int32_t set_err(int32_t err, uint32_t pos) {
    g_last_err = err;
    g_last_err_pos = pos;
    return err;
}

static uint32_t clamp_depth(uint32_t max_depth) {
    if (max_depth == 0u) {
        return RESP_DEFAULT_DEPTH;
    }
    if (max_depth > RESP_HARD_MAX_DEPTH) {
        return RESP_HARD_MAX_DEPTH;
    }
    return max_depth;
}

static int32_t is_resp3_only(BYTE t) {
    switch (t) {
    case RESP_TYPE_NULL:
    case RESP_TYPE_BOOLEAN:
    case RESP_TYPE_DOUBLE:
    case RESP_TYPE_BIGNUM:
    case RESP_TYPE_BLOB_ERROR:
    case RESP_TYPE_VERBATIM:
    case RESP_TYPE_MAP:
    case RESP_TYPE_SET:
    case RESP_TYPE_PUSH:
    case RESP_TYPE_ATTRIBUTE:
        return 1;
    default:
        return 0;
    }
}

static int32_t is_container(BYTE t) {
    switch (t) {
    case RESP_TYPE_ARRAY:
    case RESP_TYPE_MAP:
    case RESP_TYPE_SET:
    case RESP_TYPE_PUSH:
    case RESP_TYPE_ATTRIBUTE:
        return 1;
    default:
        return 0;
    }
}

/* ---- Line and numeric parsing helpers ---- */

/*
 * Find "\r\n" starting at pos.
 * Returns RESP_OK with *out_end pointing at '\r' and *out_next pointing after '\n'.
 * Returns RESP_INCOMPLETE if not yet terminated.
 * Returns RESP_ERR_INVALID_CRLF if bare '\r' or bare '\n' appears.
 */
static int32_t find_crlf(
    const BYTE *buf,
    uint32_t len,
    uint32_t pos,
    uint32_t *out_end,
    uint32_t *out_next
) {
    uint32_t i = pos;
    while (i < len) {
        BYTE c = buf[i];
        if (c == '\r') {
            if (i + 1u >= len) {
                return RESP_INCOMPLETE;
            }
            if (buf[i + 1u] != '\n') {
                return set_err(RESP_ERR_INVALID_CRLF, i);
            }
            *out_end = i;
            *out_next = i + 2u;
            return RESP_OK;
        }
        if (c == '\n') {
            return set_err(RESP_ERR_INVALID_CRLF, i);
        }
        i++;
    }
    return RESP_INCOMPLETE;
}

/* Parse signed 64-bit integer from buf[start..end). */
static int32_t parse_i64_slice(
    const BYTE *buf,
    uint32_t start,
    uint32_t end,
    uint32_t strict_int,
    int64_t *out_val
) {
    uint32_t i = start;
    int32_t neg = 0;
    uint64_t acc = 0u;
    uint64_t limit;
    uint32_t digits = 0u;

    if (i >= end) {
        return set_err(RESP_ERR_INVALID_INT, start);
    }

    if (buf[i] == '-') {
        neg = 1;
        i++;
    } else if (buf[i] == '+') {
        if (strict_int != 0u) {
            return set_err(RESP_ERR_INVALID_INT, i);
        }
        i++;
    }

    if (i >= end) {
        return set_err(RESP_ERR_INVALID_INT, start);
    }

    if (strict_int != 0u) {
        if (buf[i] == '0' && i + 1u < end) {
            return set_err(RESP_ERR_INVALID_INT, i);
        }
        if (neg != 0 && buf[i] == '0' && i + 1u == end) {
            return set_err(RESP_ERR_INVALID_INT, i);
        }
    }

    limit = (neg != 0) ? ((uint64_t)9223372036854775808ULL)
                       : ((uint64_t)9223372036854775807ULL);

    while (i < end) {
        BYTE c = buf[i];
        uint64_t d;
        if (!is_digit(c)) {
            return set_err(RESP_ERR_INVALID_INT, i);
        }
        d = (uint64_t)(c - '0');
        if (acc > (limit - d) / 10u) {
            return set_err(RESP_ERR_INT_OVERFLOW, i);
        }
        acc = acc * 10u + d;
        digits++;
        i++;
    }

    if (digits == 0u) {
        return set_err(RESP_ERR_INVALID_INT, start);
    }

    if (neg != 0) {
        if (acc == 9223372036854775808ULL) {
            *out_val = (int64_t)(-9223372036854775807LL - 1LL);
        } else {
            *out_val = -(int64_t)acc;
        }
    } else {
        *out_val = (int64_t)acc;
    }
    return RESP_OK;
}

/* Parse decimal length/count header (allows -1 when allow_neg_one != 0). */
static int32_t parse_len_slice(
    const BYTE *buf,
    uint32_t start,
    uint32_t end,
    int32_t allow_neg_one,
    int32_t err_invalid,
    int32_t err_overflow,
    int32_t *out_is_null,
    uint64_t *out_val
) {
    uint32_t i = start;
    uint64_t acc = 0u;

    *out_is_null = 0;
    *out_val = 0u;

    if (i >= end) {
        return set_err(err_invalid, start);
    }

    if (buf[i] == '-') {
        if (allow_neg_one != 0 && (end - i) == 2u && buf[i + 1u] == '1') {
            *out_is_null = 1;
            return RESP_OK;
        }
        return set_err(err_invalid, i);
    }

    while (i < end) {
        BYTE c = buf[i];
        uint64_t d;
        if (!is_digit(c)) {
            return set_err(err_invalid, i);
        }
        d = (uint64_t)(c - '0');
        if (acc > (0x7FFFFFFFFFFFFFFFULL - d) / 10u) {
            return set_err(err_overflow, i);
        }
        acc = acc * 10u + d;
        i++;
    }

    *out_val = acc;
    return RESP_OK;
}

/* Validate BigNum: [+-]?[0-9]+ */
static int32_t validate_bignum_slice(const BYTE *buf, uint32_t start, uint32_t end) {
    uint32_t i = start;
    uint32_t digits = 0u;
    if (i >= end) {
        return set_err(RESP_ERR_INVALID_BIGNUM, start);
    }
    if (buf[i] == '+' || buf[i] == '-') {
        i++;
    }
    if (i >= end) {
        return set_err(RESP_ERR_INVALID_BIGNUM, start);
    }
    while (i < end) {
        if (!is_digit(buf[i])) {
            return set_err(RESP_ERR_INVALID_BIGNUM, i);
        }
        digits++;
        i++;
    }
    if (digits == 0u) {
        return set_err(RESP_ERR_INVALID_BIGNUM, start);
    }
    return RESP_OK;
}

/* Build positive/negative infinity and NaN without math.h */
static double make_inf(int32_t neg) {
    union {
        uint64_t u;
        double d;
    } cvt;
    cvt.u = neg ? 0xFFF0000000000000ULL : 0x7FF0000000000000ULL;
    return cvt.d;
}

static double make_nan(void) {
    union {
        uint64_t u;
        double d;
    } cvt;
    cvt.u = 0x7FF8000000000000ULL;
    return cvt.d;
}

static double pow10_pos(int32_t exp) {
    double base = 10.0;
    double result = 1.0;
    int32_t e = exp;
    while (e > 0) {
        if ((e & 1) != 0) {
            result *= base;
        }
        e >>= 1;
        if (e > 0) {
            base *= base;
        }
    }
    return result;
}

/* Parse RESP3 double: inf, -inf, +inf, nan, -nan, +nan, or [+-]?digits(.digits)?([eE][+-]?digits)? */
static int32_t parse_double_slice(
    const BYTE *buf,
    uint32_t start,
    uint32_t end,
    double *out_val
) {
    uint32_t i = start;
    uint32_t len = end - start;
    int32_t neg = 0;
    double mant = 0.0;
    int32_t int_digits = 0;
    int32_t frac_digits = 0;
    int32_t exp_val = 0;
    int32_t exp_sign = 1;
    int32_t exp_digits = 0;
    double scale;

    if (len == 0u) {
        return set_err(RESP_ERR_INVALID_DOUBLE, start);
    }

    if (buf[i] == '-') {
        neg = 1;
        i++;
    } else if (buf[i] == '+') {
        i++;
    }

    if (i >= end) {
        return set_err(RESP_ERR_INVALID_DOUBLE, start);
    }

    /* Special values: inf / nan (case-insensitive) */
    if ((end - i) == 3u) {
        BYTE c0 = to_lower_ascii(buf[i]);
        BYTE c1 = to_lower_ascii(buf[i + 1u]);
        BYTE c2 = to_lower_ascii(buf[i + 2u]);
        if (c0 == 'i' && c1 == 'n' && c2 == 'f') {
            *out_val = make_inf(neg);
            return RESP_OK;
        }
        if (c0 == 'n' && c1 == 'a' && c2 == 'n') {
            *out_val = make_nan();
            return RESP_OK;
        }
    }

    while (i < end && is_digit(buf[i])) {
        if (int_digits < 19) {
            mant = mant * 10.0 + (double)(buf[i] - '0');
        } else {
            if (exp_val < 400) {
                exp_val++;
            }
        }
        int_digits++;
        i++;
    }

    if (i < end && buf[i] == '.') {
        i++;
        while (i < end && is_digit(buf[i])) {
            if (int_digits + frac_digits < 19) {
                mant = mant * 10.0 + (double)(buf[i] - '0');
                exp_val--;
            }
            frac_digits++;
            i++;
        }
        if (int_digits == 0 && frac_digits == 0) {
            return set_err(RESP_ERR_INVALID_DOUBLE, i);
        }
    }

    if (int_digits == 0 && frac_digits == 0) {
        return set_err(RESP_ERR_INVALID_DOUBLE, i);
    }

    if (i < end && (buf[i] == 'e' || buf[i] == 'E')) {
        int32_t parsed_exp = 0;
        i++;
        if (i < end && (buf[i] == '+' || buf[i] == '-')) {
            exp_sign = (buf[i] == '-') ? -1 : 1;
            i++;
        }
        while (i < end && is_digit(buf[i])) {
            if (parsed_exp < 10000) {
                parsed_exp = parsed_exp * 10 + (int32_t)(buf[i] - '0');
            }
            exp_digits++;
            i++;
        }
        if (exp_digits == 0) {
            return set_err(RESP_ERR_INVALID_DOUBLE, i);
        }
        exp_val += exp_sign * parsed_exp;
    }

    if (i != end) {
        return set_err(RESP_ERR_INVALID_DOUBLE, i);
    }

    if (mant == 0.0) {
        *out_val = neg ? -0.0 : 0.0;
        return RESP_OK;
    }

    if (exp_val > 308) {
        *out_val = make_inf(neg);
        return RESP_OK;
    }
    if (exp_val < -340) {
        *out_val = neg ? -0.0 : 0.0;
        return RESP_OK;
    }

    if (exp_val > 0) {
        scale = pow10_pos(exp_val);
        mant *= scale;
    } else if (exp_val < 0) {
        int32_t neg_exp = -exp_val;
        if (neg_exp > 308) {
            mant /= pow10_pos(308);
            mant /= pow10_pos(neg_exp - 308);
        } else {
            mant /= pow10_pos(neg_exp);
        }
    }

    *out_val = neg ? -mant : mant;
    return RESP_OK;
}

/* ---- Core iterative RESP parser / validator / tokenizer ---- */

/*
 * Parse one complete RESP2/RESP3 frame starting at start_pos.
 * If out_val != NULL, populates top-level RespValueInfo.
 * If collect_tokens != 0, appends every visited node to g_tokens.
 *
 * Returns:
 *   RESP_OK (0) on success; *out_consumed holds total wire bytes consumed.
 *   RESP_INCOMPLETE (-1) if more bytes are needed.
 *   other negative RESP_ERR_* on protocol violation.
 */
static int32_t parse_frame_internal(
    const BYTE *buf,
    uint32_t len,
    uint32_t start_pos,
    uint32_t flags,
    uint32_t max_depth,
    int32_t collect_tokens,
    RespValueInfo *out_val,
    uint32_t *out_consumed
) {
    uint32_t limit_depth = clamp_depth(max_depth);
    uint32_t pos = start_pos;
    uint32_t depth = 0u;
    uint32_t seen_max_depth = 0u;
    uint32_t nodes = 0u;
    uint32_t first_node = 1u;

    if (buf == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    if (start_pos >= len) {
        return RESP_INCOMPLETE;
    }

    if (out_val != NULL) {
        mem_zero(out_val, (uint32_t)sizeof(RespValueInfo));
        out_val->frame_off = start_pos;
    }
    if (collect_tokens != 0) {
        g_token_count = 0u;
    }

    for (;;) {
        BYTE t;
        uint32_t line_end = 0u;
        uint32_t line_next = 0u;
        int32_t rc;
        uint32_t cur_depth = depth;
        uint32_t tok_payload_off = 0u;
        uint32_t tok_payload_len = 0u;
        uint32_t tok_is_null = 0u;
        uint64_t tok_count = 0u;
        int32_t pushed_container = 0;

        if (pos >= len) {
            return RESP_INCOMPLETE;
        }

        t = buf[pos];
        if ((flags & RESP_FLAG_RESP2_ONLY) != 0u && is_resp3_only(t)) {
            return set_err(RESP_ERR_RESP3_DISALLOWED, pos);
        }

        if (t == RESP_TYPE_SIMPLE_STRING || t == RESP_TYPE_ERROR) {
            rc = find_crlf(buf, len, pos + 1u, &line_end, &line_next);
            if (rc != RESP_OK) {
                return rc;
            }
            tok_payload_off = pos + 1u;
            tok_payload_len = line_end - (pos + 1u);
            if (first_node != 0u && out_val != NULL) {
                out_val->type = t;
                out_val->payload_off = tok_payload_off;
                out_val->payload_len = tok_payload_len;
            }
            pos = line_next;
        } else if (t == RESP_TYPE_INTEGER) {
            int64_t iv = 0;
            rc = find_crlf(buf, len, pos + 1u, &line_end, &line_next);
            if (rc != RESP_OK) {
                return rc;
            }
            rc = parse_i64_slice(
                buf, pos + 1u, line_end, (flags & RESP_FLAG_STRICT_INT), &iv
            );
            if (rc != RESP_OK) {
                return rc;
            }
            tok_payload_off = pos + 1u;
            tok_payload_len = line_end - (pos + 1u);
            if (first_node != 0u && out_val != NULL) {
                out_val->type = t;
                out_val->payload_off = tok_payload_off;
                out_val->payload_len = tok_payload_len;
                out_val->int_val = iv;
            }
            pos = line_next;
        } else if (t == RESP_TYPE_NULL) {
            rc = find_crlf(buf, len, pos + 1u, &line_end, &line_next);
            if (rc != RESP_OK) {
                return rc;
            }
            if (line_end != pos + 1u) {
                return set_err(RESP_ERR_INVALID_NULL, pos + 1u);
            }
            tok_is_null = 1u;
            if (first_node != 0u && out_val != NULL) {
                out_val->type = t;
                out_val->is_null = 1u;
            }
            pos = line_next;
        } else if (t == RESP_TYPE_BOOLEAN) {
            BYTE bv;
            rc = find_crlf(buf, len, pos + 1u, &line_end, &line_next);
            if (rc != RESP_OK) {
                return rc;
            }
            if ((line_end - (pos + 1u)) != 1u) {
                return set_err(RESP_ERR_INVALID_BOOL, pos + 1u);
            }
            bv = buf[pos + 1u];
            if (bv != 't' && bv != 'f') {
                return set_err(RESP_ERR_INVALID_BOOL, pos + 1u);
            }
            tok_payload_off = pos + 1u;
            tok_payload_len = 1u;
            if (first_node != 0u && out_val != NULL) {
                out_val->type = t;
                out_val->payload_off = tok_payload_off;
                out_val->payload_len = 1u;
                out_val->bool_val = (bv == 't') ? 1u : 0u;
            }
            pos = line_next;
        } else if (t == RESP_TYPE_DOUBLE) {
            double dv = 0.0;
            rc = find_crlf(buf, len, pos + 1u, &line_end, &line_next);
            if (rc != RESP_OK) {
                return rc;
            }
            rc = parse_double_slice(buf, pos + 1u, line_end, &dv);
            if (rc != RESP_OK) {
                return rc;
            }
            tok_payload_off = pos + 1u;
            tok_payload_len = line_end - (pos + 1u);
            if (first_node != 0u && out_val != NULL) {
                out_val->type = t;
                out_val->payload_off = tok_payload_off;
                out_val->payload_len = tok_payload_len;
                out_val->double_val = dv;
            }
            pos = line_next;
        } else if (t == RESP_TYPE_BIGNUM) {
            rc = find_crlf(buf, len, pos + 1u, &line_end, &line_next);
            if (rc != RESP_OK) {
                return rc;
            }
            rc = validate_bignum_slice(buf, pos + 1u, line_end);
            if (rc != RESP_OK) {
                return rc;
            }
            tok_payload_off = pos + 1u;
            tok_payload_len = line_end - (pos + 1u);
            if (first_node != 0u && out_val != NULL) {
                out_val->type = t;
                out_val->payload_off = tok_payload_off;
                out_val->payload_len = tok_payload_len;
            }
            pos = line_next;
        } else if (t == RESP_TYPE_BULK_STRING || t == RESP_TYPE_BLOB_ERROR || t == RESP_TYPE_VERBATIM) {
            int32_t is_null = 0;
            uint64_t blen = 0u;
            uint32_t body_len;
            int32_t allow_neg = (t == RESP_TYPE_BULK_STRING) ? 1 : 0;
            rc = find_crlf(buf, len, pos + 1u, &line_end, &line_next);
            if (rc != RESP_OK) {
                return rc;
            }
            rc = parse_len_slice(
                buf, pos + 1u, line_end, allow_neg,
                RESP_ERR_INVALID_LEN, RESP_ERR_LEN_OVERFLOW,
                &is_null, &blen
            );
            if (rc != RESP_OK) {
                return rc;
            }
            if (is_null != 0) {
                tok_is_null = 1u;
                if (first_node != 0u && out_val != NULL) {
                    out_val->type = t;
                    out_val->is_null = 1u;
                }
                pos = line_next;
            } else {
                if (blen > (uint64_t)RESP_MAX_BULK_LEN) {
                    return set_err(RESP_ERR_LEN_OVERFLOW, pos + 1u);
                }
                body_len = (uint32_t)blen;
                if (t == RESP_TYPE_VERBATIM && body_len < 4u) {
                    return set_err(RESP_ERR_INVALID_VERBATIM, pos + 1u);
                }
                if (body_len > len - line_next || (len - line_next - body_len) < 2u) {
                    return RESP_INCOMPLETE;
                }
                if (buf[line_next + body_len] != '\r' || buf[line_next + body_len + 1u] != '\n') {
                    return set_err(RESP_ERR_INVALID_CRLF, line_next + body_len);
                }
                if (t == RESP_TYPE_VERBATIM) {
                    if (buf[line_next + 3u] != ':') {
                        return set_err(RESP_ERR_INVALID_VERBATIM, line_next + 3u);
                    }
                    tok_payload_off = line_next + 4u;
                    tok_payload_len = body_len - 4u;
                    if (first_node != 0u && out_val != NULL) {
                        out_val->type = t;
                        out_val->enc_off = line_next;
                        out_val->payload_off = tok_payload_off;
                        out_val->payload_len = tok_payload_len;
                    }
                } else {
                    tok_payload_off = line_next;
                    tok_payload_len = body_len;
                    if (first_node != 0u && out_val != NULL) {
                        out_val->type = t;
                        out_val->payload_off = tok_payload_off;
                        out_val->payload_len = tok_payload_len;
                    }
                }
                pos = line_next + body_len + 2u;
            }
        } else if (is_container(t)) {
            int32_t is_null = 0;
            uint64_t count = 0u;
            uint64_t rem = 0u;
            int32_t allow_neg = (t == RESP_TYPE_ARRAY) ? 1 : 0;
            rc = find_crlf(buf, len, pos + 1u, &line_end, &line_next);
            if (rc != RESP_OK) {
                return rc;
            }
            rc = parse_len_slice(
                buf, pos + 1u, line_end, allow_neg,
                RESP_ERR_INVALID_COUNT, RESP_ERR_COUNT_OVERFLOW,
                &is_null, &count
            );
            if (rc != RESP_OK) {
                return rc;
            }
            if (is_null != 0) {
                tok_is_null = 1u;
                if (first_node != 0u && out_val != NULL) {
                    out_val->type = t;
                    out_val->is_null = 1u;
                }
                pos = line_next;
            } else {
                if (t == RESP_TYPE_MAP || t == RESP_TYPE_ATTRIBUTE) {
                    if (count > 0x3FFFFFFFFFFFFFFFULL) {
                        return set_err(RESP_ERR_COUNT_OVERFLOW, pos + 1u);
                    }
                    rem = count * 2u;
                } else {
                    rem = count;
                }
                tok_count = count;
                tok_payload_off = line_next;
                if (first_node != 0u && out_val != NULL) {
                    out_val->type = t;
                    out_val->elem_count = count;
                    out_val->payload_off = line_next;
                }
                pos = line_next;
                if (rem > 0u) {
                    if (depth >= limit_depth) {
                        return set_err(RESP_ERR_DEPTH_EXCEEDED, pos);
                    }
                    g_stack[depth].kind = t;
                    g_stack[depth].remaining = rem;
                    depth++;
                    if (depth > seen_max_depth) {
                        seen_max_depth = depth;
                    }
                    pushed_container = 1;
                }
            }
        } else {
            return set_err(RESP_ERR_INVALID_TYPE, pos);
        }

        nodes++;
        if (collect_tokens != 0) {
            if (g_token_count >= RESP_MAX_TOKENS) {
                return set_err(RESP_ERR_TOKEN_OVERFLOW, pos);
            }
            g_tokens[g_token_count].type = t;
            g_tokens[g_token_count].depth = cur_depth;
            g_tokens[g_token_count].is_null = tok_is_null;
            g_tokens[g_token_count].payload_off = tok_payload_off;
            g_tokens[g_token_count].payload_len = tok_payload_len;
            g_tokens[g_token_count].count = tok_count;
            g_token_count++;
        }

        first_node = 0u;

        /* Only decrement parent counts when finishing a complete value (not opening a non-empty container). */
        if (pushed_container == 0) {
            while (depth > 0u) {
                g_stack[depth - 1u].remaining--;
                if (g_stack[depth - 1u].remaining > 0u) {
                    break;
                }
                depth--;
            }
            if (depth == 0u) {
                break;
            }
        }
    }

    if ((flags & RESP_FLAG_NO_TRAILING) != 0u && pos != len) {
        return set_err(RESP_ERR_TRAILING_BYTES, pos);
    }

    g_last_max_depth = seen_max_depth;
    g_last_nodes = nodes;
    g_last_consumed = pos - start_pos;
    if (out_val != NULL) {
        out_val->frame_len = g_last_consumed;
        out_val->max_depth = seen_max_depth;
        out_val->total_nodes = nodes;
    }
    if (out_consumed != NULL) {
        *out_consumed = g_last_consumed;
    }
    g_last_err = RESP_OK;
    g_last_err_pos = pos;
    return RESP_OK;
}

/* ---- Inline command parser (Redis sdssplitargs semantics) ---- */

static int32_t parse_inline_internal(
    const BYTE *buf,
    uint32_t len,
    uint32_t *out_consumed
) {
    uint32_t i = 0u;
    uint32_t line_end = len;
    uint32_t consumed = len;
    uint32_t argc = 0u;
    uint32_t data_pos = 0u;

    g_inline_argc = 0u;
    g_inline_data_len = 0u;

    if (buf == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }

    /* Find optional \r\n or \n terminator */
    for (i = 0u; i < len; i++) {
        if (buf[i] == '\r') {
            if (i + 1u < len && buf[i + 1u] == '\n') {
                line_end = i;
                consumed = i + 2u;
                break;
            }
            line_end = i;
            consumed = i + 1u;
            break;
        }
        if (buf[i] == '\n') {
            line_end = i;
            consumed = i + 1u;
            break;
        }
    }

    i = 0u;
    while (i < line_end) {
        uint32_t arg_start;
        uint32_t arg_len;
        int32_t inq = 0;
        int32_t insq = 0;

        /* Skip leading whitespace */
        while (i < line_end && (buf[i] == ' ' || buf[i] == '\t')) {
            i++;
        }
        if (i >= line_end) {
            break;
        }

        if (argc >= RESP_MAX_INLINE_ARGS) {
            return set_err(RESP_ERR_TOO_MANY_ARGS, i);
        }

        arg_start = data_pos;
        arg_len = 0u;

        if (buf[i] == '"') {
            inq = 1;
            i++;
        } else if (buf[i] == '\'') {
            insq = 1;
            i++;
        }

        for (;;) {
            if (inq != 0) {
                if (i >= line_end) {
                    return set_err(RESP_ERR_INLINE_QUOTE, i);
                }
                if (buf[i] == '\\') {
                    BYTE out_c;
                    i++;
                    if (i >= line_end) {
                        return set_err(RESP_ERR_INLINE_ESCAPE, i);
                    }
                    if (buf[i] == 'x') {
                        int32_t hi, lo;
                        if (i + 2u >= line_end) {
                            return set_err(RESP_ERR_INLINE_ESCAPE, i);
                        }
                        hi = hex_val(buf[i + 1u]);
                        lo = hex_val(buf[i + 2u]);
                        if (hi < 0 || lo < 0) {
                            return set_err(RESP_ERR_INLINE_ESCAPE, i);
                        }
                        out_c = (BYTE)((hi << 4) | lo);
                        i += 3u;
                    } else {
                        switch (buf[i]) {
                        case 'n':  out_c = '\n'; break;
                        case 'r':  out_c = '\r'; break;
                        case 't':  out_c = '\t'; break;
                        case 'b':  out_c = '\b'; break;
                        case 'a':  out_c = '\a'; break;
                        case '\\': out_c = '\\'; break;
                        case '"':  out_c = '"';  break;
                        default:   out_c = buf[i]; break;
                        }
                        i++;
                    }
                    if (data_pos >= RESP_SCRATCH_SIZE) {
                        return set_err(RESP_ERR_BUF_FULL, i);
                    }
                    g_inline_data[data_pos++] = out_c;
                    arg_len++;
                } else if (buf[i] == '"') {
                    i++;
                    if (i < line_end && buf[i] != ' ' && buf[i] != '\t') {
                        return set_err(RESP_ERR_INLINE_TRAILING, i);
                    }
                    break;
                } else {
                    if (data_pos >= RESP_SCRATCH_SIZE) {
                        return set_err(RESP_ERR_BUF_FULL, i);
                    }
                    g_inline_data[data_pos++] = buf[i++];
                    arg_len++;
                }
            } else if (insq != 0) {
                if (i >= line_end) {
                    return set_err(RESP_ERR_INLINE_QUOTE, i);
                }
                if (buf[i] == '\\') {
                    BYTE out_c;
                    i++;
                    if (i >= line_end) {
                        return set_err(RESP_ERR_INLINE_ESCAPE, i);
                    }
                    if (buf[i] == '\'') {
                        out_c = '\'';
                    } else if (buf[i] == '\\') {
                        out_c = '\\';
                    } else {
                        /* Preserve backslash before other chars in single quotes */
                        if (data_pos >= RESP_SCRATCH_SIZE) {
                            return set_err(RESP_ERR_BUF_FULL, i);
                        }
                        g_inline_data[data_pos++] = '\\';
                        arg_len++;
                        out_c = buf[i];
                    }
                    i++;
                    if (data_pos >= RESP_SCRATCH_SIZE) {
                        return set_err(RESP_ERR_BUF_FULL, i);
                    }
                    g_inline_data[data_pos++] = out_c;
                    arg_len++;
                } else if (buf[i] == '\'') {
                    i++;
                    if (i < line_end && buf[i] != ' ' && buf[i] != '\t') {
                        return set_err(RESP_ERR_INLINE_TRAILING, i);
                    }
                    break;
                } else {
                    if (data_pos >= RESP_SCRATCH_SIZE) {
                        return set_err(RESP_ERR_BUF_FULL, i);
                    }
                    g_inline_data[data_pos++] = buf[i++];
                    arg_len++;
                }
            } else {
                if (i >= line_end || buf[i] == ' ' || buf[i] == '\t') {
                    break;
                }
                if (buf[i] == '"' || buf[i] == '\'') {
                    return set_err(RESP_ERR_INLINE_QUOTE, i);
                }
                if (data_pos >= RESP_SCRATCH_SIZE) {
                    return set_err(RESP_ERR_BUF_FULL, i);
                }
                g_inline_data[data_pos++] = buf[i++];
                arg_len++;
            }
        }

        g_inline_args[argc].off = arg_start;
        g_inline_args[argc].len = arg_len;
        argc++;
    }

    g_inline_argc = argc;
    g_inline_data_len = data_pos;
    g_last_consumed = consumed;
    if (out_consumed != NULL) {
        *out_consumed = consumed;
    }
    g_last_err = RESP_OK;
    g_last_err_pos = consumed;
    return (int32_t)argc;
}

/* ---- Encoder helpers ---- */

static int32_t append_bytes(BYTE *out, uint32_t cap, uint32_t *pos, const BYTE *src, uint32_t n) {
    if (*pos > cap || n > cap - *pos) {
        return set_err(RESP_ERR_BUF_FULL, *pos);
    }
    mem_copy(out + *pos, src, n);
    *pos += n;
    return RESP_OK;
}

static int32_t append_byte(BYTE *out, uint32_t cap, uint32_t *pos, BYTE c) {
    if (*pos >= cap) {
        return set_err(RESP_ERR_BUF_FULL, *pos);
    }
    out[*pos] = c;
    (*pos)++;
    return RESP_OK;
}

static int32_t append_u64(BYTE *out, uint32_t cap, uint32_t *pos, uint64_t val) {
    BYTE tmp[24];
    uint32_t n = 0u;
    if (val == 0u) {
        return append_byte(out, cap, pos, '0');
    }
    while (val > 0u) {
        tmp[n++] = (BYTE)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        int32_t rc = append_byte(out, cap, pos, tmp[--n]);
        if (rc != RESP_OK) {
            return rc;
        }
    }
    return RESP_OK;
}

static int32_t append_i64(BYTE *out, uint32_t cap, uint32_t *pos, int64_t val) {
    uint64_t mag;
    if (val < 0) {
        int32_t rc = append_byte(out, cap, pos, '-');
        if (rc != RESP_OK) {
            return rc;
        }
        mag = (uint64_t)(-(val + 1LL)) + 1u;
    } else {
        mag = (uint64_t)val;
    }
    return append_u64(out, cap, pos, mag);
}

static int32_t append_crlf(BYTE *out, uint32_t cap, uint32_t *pos) {
    int32_t rc = append_byte(out, cap, pos, '\r');
    if (rc != RESP_OK) return rc;
    return append_byte(out, cap, pos, '\n');
}

static int32_t has_crlf(const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (src[i] == '\r' || src[i] == '\n') {
            return 1;
        }
    }
    return 0;
}

static int32_t encode_line_type(
    BYTE prefix,
    const BYTE *src,
    uint32_t src_len,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL || (src == NULL && src_len > 0u)) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    if (src_len > 0u && has_crlf(src, src_len)) {
        return set_err(RESP_ERR_EMBEDDED_CRLF, 0u);
    }
    rc = append_byte(out, out_cap, &pos, prefix);
    if (rc != RESP_OK) return rc;
    if (src_len > 0u) {
        rc = append_bytes(out, out_cap, &pos, src, src_len);
        if (rc != RESP_OK) return rc;
    }
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

static int32_t encode_blob_type(
    BYTE prefix,
    const BYTE *src,
    uint32_t src_len,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL || (src == NULL && src_len > 0u)) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_byte(out, out_cap, &pos, prefix);
    if (rc != RESP_OK) return rc;
    rc = append_u64(out, out_cap, &pos, (uint64_t)src_len);
    if (rc != RESP_OK) return rc;
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;
    if (src_len > 0u) {
        rc = append_bytes(out, out_cap, &pos, src, src_len);
        if (rc != RESP_OK) return rc;
    }
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

static int32_t encode_container_header(BYTE prefix, uint32_t count, BYTE *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_byte(out, out_cap, &pos, prefix);
    if (rc != RESP_OK) return rc;
    rc = append_u64(out, out_cap, &pos, (uint64_t)count);
    if (rc != RESP_OK) return rc;
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

/* Format double into buf[0..cap) cleanly without libc */
static int32_t format_double(double val, BYTE *out, uint32_t cap) {
    union {
        double d;
        uint64_t u;
    } cvt;
    uint32_t pos = 0u;
    uint64_t exp_bits;
    uint64_t frac_bits;
    int32_t neg;
    int32_t exp10 = 0;
    double v;
    int32_t rc;
    uint32_t i;

    cvt.d = val;
    neg = (cvt.u >> 63) != 0u;
    exp_bits = (cvt.u >> 52) & 0x7FFu;
    frac_bits = cvt.u & 0x000FFFFFFFFFFFFFULL;

    if (exp_bits == 0x7FFu) {
        if (frac_bits != 0u) {
            return append_bytes(out, cap, &pos, (const BYTE *)"nan", 3u) == RESP_OK ? (int32_t)pos : RESP_ERR_BUF_FULL;
        }
        if (neg) {
            return append_bytes(out, cap, &pos, (const BYTE *)"-inf", 4u) == RESP_OK ? (int32_t)pos : RESP_ERR_BUF_FULL;
        }
        return append_bytes(out, cap, &pos, (const BYTE *)"inf", 3u) == RESP_OK ? (int32_t)pos : RESP_ERR_BUF_FULL;
    }

    if (neg) {
        rc = append_byte(out, cap, &pos, '-');
        if (rc != RESP_OK) return rc;
        val = -val;
    }

    if (val == 0.0) {
        rc = append_byte(out, cap, &pos, '0');
        if (rc != RESP_OK) return rc;
        return (int32_t)pos;
    }

    /* Fast exact integer path for small integers */
    if (val >= 1.0 && val < 9007199254740992.0) {
        uint64_t iv = (uint64_t)val;
        if ((double)iv == val) {
            rc = append_u64(out, cap, &pos, iv);
            if (rc != RESP_OK) return rc;
            return (int32_t)pos;
        }
    }

    v = val;
    while (v >= 10.0) {
        v /= 10.0;
        exp10++;
    }
    while (v < 1.0) {
        v *= 10.0;
        exp10--;
    }

    if (exp10 >= -4 && exp10 < 15) {
        uint64_t ipart = (uint64_t)val;
        double fpart = val - (double)ipart;
        BYTE fbuf[16];
        uint32_t flen = 0u;
        rc = append_u64(out, cap, &pos, ipart);
        if (rc != RESP_OK) return rc;
        if (fpart > 0.0) {
            uint64_t scaled;
            for (i = 0u; i < 9u; i++) {
                fpart *= 10.0;
            }
            scaled = (uint64_t)(fpart + 0.5);
            if (scaled >= 1000000000ULL) {
                /* Rare carry case: fall back to scientific below */
                pos = neg ? 1u : 0u;
                goto sci;
            }
            if (scaled > 0u) {
                uint32_t digits = 9u;
                while (digits > 0u) {
                    fbuf[--digits] = (BYTE)('0' + (scaled % 10u));
                    scaled /= 10u;
                }
                flen = 9u;
                while (flen > 0u && fbuf[flen - 1u] == '0') {
                    flen--;
                }
                rc = append_byte(out, cap, &pos, '.');
                if (rc != RESP_OK) return rc;
                rc = append_bytes(out, cap, &pos, fbuf, flen);
                if (rc != RESP_OK) return rc;
            }
        }
        return (int32_t)pos;
    }

sci:
    {
        uint32_t lead = (uint32_t)v;
        double rem = v - (double)lead;
        uint64_t frac;
        BYTE fbuf[12];
        uint32_t flen = 0u;
        for (i = 0u; i < 8u; i++) {
            rem *= 10.0;
        }
        frac = (uint64_t)(rem + 0.5);
        if (frac >= 100000000ULL) {
            frac = 0u;
            lead++;
            if (lead == 10u) {
                lead = 1u;
                exp10++;
            }
        }
        rc = append_byte(out, cap, &pos, (BYTE)('0' + lead));
        if (rc != RESP_OK) return rc;
        if (frac > 0u) {
            uint32_t d = 8u;
            while (d > 0u) {
                fbuf[--d] = (BYTE)('0' + (frac % 10u));
                frac /= 10u;
            }
            flen = 8u;
            while (flen > 0u && fbuf[flen - 1u] == '0') {
                flen--;
            }
            rc = append_byte(out, cap, &pos, '.');
            if (rc != RESP_OK) return rc;
            rc = append_bytes(out, cap, &pos, fbuf, flen);
            if (rc != RESP_OK) return rc;
        }
        rc = append_byte(out, cap, &pos, 'e');
        if (rc != RESP_OK) return rc;
        if (exp10 >= 0) {
            rc = append_byte(out, cap, &pos, '+');
            if (rc != RESP_OK) return rc;
            rc = append_u64(out, cap, &pos, (uint64_t)exp10);
        } else {
            rc = append_byte(out, cap, &pos, '-');
            if (rc != RESP_OK) return rc;
            rc = append_u64(out, cap, &pos, (uint64_t)(-exp10));
        }
        if (rc != RESP_OK) return rc;
        return (int32_t)pos;
    }
}

/* ---- Exported buffer accessors & diagnostics ---- */

WASM_EXPORT uint32_t resp_abi_version(void) {
    return RESP_ABI_VERSION;
}

WASM_EXPORT BYTE *resp_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint32_t resp_in_buf_cap(void) {
    return RESP_IO_BUF_SIZE;
}

WASM_EXPORT BYTE *resp_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t resp_out_buf_cap(void) {
    return RESP_IO_BUF_SIZE;
}

WASM_EXPORT BYTE *resp_scratch_buf(void) {
    return g_scratch_buf;
}

WASM_EXPORT uint32_t resp_scratch_buf_cap(void) {
    return RESP_SCRATCH_SIZE;
}

WASM_EXPORT int32_t resp_last_error(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t resp_last_error_pos(void) {
    return g_last_err_pos;
}

WASM_EXPORT uint32_t resp_last_max_depth(void) {
    return g_last_max_depth;
}

WASM_EXPORT uint32_t resp_last_node_count(void) {
    return g_last_nodes;
}

WASM_EXPORT uint32_t resp_last_out_len(void) {
    return g_last_out_len;
}

WASM_EXPORT uint32_t resp_last_consumed(void) {
    return g_last_consumed;
}

WASM_EXPORT const BYTE *resp_error_name(int32_t code) {
    switch (code) {
    case RESP_OK:                   return (const BYTE *)"OK";
    case RESP_INCOMPLETE:           return (const BYTE *)"INCOMPLETE";
    case RESP_ERR_NULL:             return (const BYTE *)"ERR_NULL";
    case RESP_ERR_INVALID_TYPE:     return (const BYTE *)"ERR_INVALID_TYPE";
    case RESP_ERR_INVALID_CRLF:     return (const BYTE *)"ERR_INVALID_CRLF";
    case RESP_ERR_INVALID_INT:      return (const BYTE *)"ERR_INVALID_INT";
    case RESP_ERR_INT_OVERFLOW:     return (const BYTE *)"ERR_INT_OVERFLOW";
    case RESP_ERR_INVALID_LEN:      return (const BYTE *)"ERR_INVALID_LEN";
    case RESP_ERR_LEN_OVERFLOW:     return (const BYTE *)"ERR_LEN_OVERFLOW";
    case RESP_ERR_INVALID_BOOL:     return (const BYTE *)"ERR_INVALID_BOOL";
    case RESP_ERR_INVALID_NULL:     return (const BYTE *)"ERR_INVALID_NULL";
    case RESP_ERR_INVALID_DOUBLE:   return (const BYTE *)"ERR_INVALID_DOUBLE";
    case RESP_ERR_INVALID_BIGNUM:   return (const BYTE *)"ERR_INVALID_BIGNUM";
    case RESP_ERR_INVALID_VERBATIM: return (const BYTE *)"ERR_INVALID_VERBATIM";
    case RESP_ERR_DEPTH_EXCEEDED:   return (const BYTE *)"ERR_DEPTH_EXCEEDED";
    case RESP_ERR_INVALID_COUNT:    return (const BYTE *)"ERR_INVALID_COUNT";
    case RESP_ERR_COUNT_OVERFLOW:   return (const BYTE *)"ERR_COUNT_OVERFLOW";
    case RESP_ERR_TRAILING_BYTES:   return (const BYTE *)"ERR_TRAILING_BYTES";
    case RESP_ERR_RESP3_DISALLOWED: return (const BYTE *)"ERR_RESP3_DISALLOWED";
    case RESP_ERR_EMBEDDED_CRLF:    return (const BYTE *)"ERR_EMBEDDED_CRLF";
    case RESP_ERR_INLINE_QUOTE:     return (const BYTE *)"ERR_INLINE_QUOTE";
    case RESP_ERR_INLINE_ESCAPE:    return (const BYTE *)"ERR_INLINE_ESCAPE";
    case RESP_ERR_INLINE_TRAILING:  return (const BYTE *)"ERR_INLINE_TRAILING";
    case RESP_ERR_TOO_MANY_ARGS:    return (const BYTE *)"ERR_TOO_MANY_ARGS";
    case RESP_ERR_BUF_FULL:         return (const BYTE *)"ERR_BUF_FULL";
    case RESP_ERR_NOT_FOUND:        return (const BYTE *)"ERR_NOT_FOUND";
    case RESP_ERR_BAD_INDEX:        return (const BYTE *)"ERR_BAD_INDEX";
    case RESP_ERR_TYPE_MISMATCH:    return (const BYTE *)"ERR_TYPE_MISMATCH";
    case RESP_ERR_BAD_ARG:          return (const BYTE *)"ERR_BAD_ARG";
    case RESP_ERR_TOKEN_OVERFLOW:   return (const BYTE *)"ERR_TOKEN_OVERFLOW";
    default:                        return (const BYTE *)"ERR_UNKNOWN";
    }
}

/* ---- Exported parsing, validation, and skip APIs ---- */

/*
 * Parse one RESP frame from buf[offset..len).
 * Returns >0 (bytes consumed), 0 (incomplete), or <0 (RESP_ERR_*).
 */
WASM_EXPORT int32_t resp_parse_frame(
    const BYTE *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t flags,
    uint32_t max_depth
) {
    uint32_t consumed = 0u;
    int32_t rc = parse_frame_internal(
        buf, len, offset, flags, max_depth, 0, &g_last_val, &consumed
    );
    if (rc == RESP_INCOMPLETE) {
        return 0;
    }
    if (rc < 0) {
        return rc;
    }
    return (int32_t)consumed;
}

WASM_EXPORT int32_t resp_validate(const BYTE *buf, uint32_t len, uint32_t flags, uint32_t max_depth) {
    uint32_t consumed = 0u;
    return parse_frame_internal(buf, len, 0u, flags, max_depth, 0, &g_last_val, &consumed);
}

WASM_EXPORT int32_t resp_validate_in(uint32_t len, uint32_t flags, uint32_t max_depth) {
    return resp_validate(g_in_buf, len, flags, max_depth);
}

/*
 * Skip over a complete RESP frame starting at offset.
 * Returns >0 (bytes skipped), 0 (incomplete), or <0 (RESP_ERR_*).
 */
WASM_EXPORT int32_t resp_skip(const BYTE *buf, uint32_t len, uint32_t offset, uint32_t max_depth) {
    uint32_t consumed = 0u;
    int32_t rc = parse_frame_internal(
        buf, len, offset, RESP_FLAG_NONE, max_depth, 0, NULL, &consumed
    );
    if (rc == RESP_INCOMPLETE) {
        return 0;
    }
    if (rc < 0) {
        return rc;
    }
    return (int32_t)consumed;
}

/*
 * Count complete RESP frames inside buf[0..len).
 * Stops at first incomplete frame (does not error on trailing partial frame).
 * Returns frame count >= 0, or <0 on syntax error.
 */
WASM_EXPORT int32_t resp_count_frames(const BYTE *buf, uint32_t len, uint32_t flags, uint32_t max_depth) {
    uint32_t pos = 0u;
    int32_t count = 0;
    uint32_t sub_flags = flags & ~RESP_FLAG_NO_TRAILING;
    if (buf == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    while (pos < len) {
        uint32_t consumed = 0u;
        int32_t rc = parse_frame_internal(
            buf, len, pos, sub_flags, max_depth, 0, NULL, &consumed
        );
        if (rc == RESP_INCOMPLETE) {
            break;
        }
        if (rc < 0) {
            return rc;
        }
        pos += consumed;
        count++;
    }
    g_last_consumed = pos;
    g_last_err = RESP_OK;
    return count;
}

/* ---- Last parsed value getters ---- */

WASM_EXPORT uint32_t resp_val_type(void) { return g_last_val.type; }
WASM_EXPORT uint32_t resp_val_is_null(void) { return g_last_val.is_null; }
WASM_EXPORT uint32_t resp_val_frame_off(void) { return g_last_val.frame_off; }
WASM_EXPORT uint32_t resp_val_frame_len(void) { return g_last_val.frame_len; }
WASM_EXPORT uint32_t resp_val_payload_off(void) { return g_last_val.payload_off; }
WASM_EXPORT uint32_t resp_val_payload_len(void) { return g_last_val.payload_len; }
WASM_EXPORT uint32_t resp_val_enc_off(void) { return g_last_val.enc_off; }
WASM_EXPORT uint32_t resp_val_bool(void) { return g_last_val.bool_val; }
WASM_EXPORT int64_t  resp_val_int(void) { return g_last_val.int_val; }
WASM_EXPORT double   resp_val_double(void) { return g_last_val.double_val; }
WASM_EXPORT uint64_t resp_val_count(void) { return g_last_val.elem_count; }
WASM_EXPORT uint32_t resp_val_max_depth(void) { return g_last_val.max_depth; }

/* ---- Tokenization API ---- */

WASM_EXPORT int32_t resp_tokenize(const BYTE *buf, uint32_t len, uint32_t flags, uint32_t max_depth) {
    uint32_t consumed = 0u;
    int32_t rc = parse_frame_internal(
        buf, len, 0u, flags, max_depth, 1, &g_last_val, &consumed
    );
    if (rc < 0) {
        return rc;
    }
    return (int32_t)g_token_count;
}

WASM_EXPORT uint32_t resp_token_count(void) { return g_token_count; }

WASM_EXPORT uint32_t resp_token_type(uint32_t idx) {
    return (idx < g_token_count) ? g_tokens[idx].type : 0u;
}
WASM_EXPORT uint32_t resp_token_depth(uint32_t idx) {
    return (idx < g_token_count) ? g_tokens[idx].depth : 0u;
}
WASM_EXPORT uint32_t resp_token_is_null(uint32_t idx) {
    return (idx < g_token_count) ? g_tokens[idx].is_null : 0u;
}
WASM_EXPORT uint32_t resp_token_payload_off(uint32_t idx) {
    return (idx < g_token_count) ? g_tokens[idx].payload_off : 0u;
}
WASM_EXPORT uint32_t resp_token_payload_len(uint32_t idx) {
    return (idx < g_token_count) ? g_tokens[idx].payload_len : 0u;
}
WASM_EXPORT uint64_t resp_token_elem_count(uint32_t idx) {
    return (idx < g_token_count) ? g_tokens[idx].count : 0u;
}

/* ---- Container indexing helpers ---- */

/*
 * Locate element `index` inside a top-level array/set/push starting at 0.
 * Returns RESP_OK and populates g_last_val with the element's RespValueInfo.
 */
WASM_EXPORT int32_t resp_array_get(
    const BYTE *buf,
    uint32_t len,
    uint32_t index,
    uint32_t max_depth
) {
    RespValueInfo root;
    uint32_t consumed = 0u;
    uint32_t pos;
    uint32_t i;
    int32_t rc;

    rc = parse_frame_internal(buf, len, 0u, RESP_FLAG_NONE, max_depth, 0, &root, &consumed);
    if (rc != RESP_OK) {
        return rc;
    }
    if (root.type != RESP_TYPE_ARRAY && root.type != RESP_TYPE_SET && root.type != RESP_TYPE_PUSH) {
        return set_err(RESP_ERR_TYPE_MISMATCH, 0u);
    }
    if (root.is_null != 0u || (uint64_t)index >= root.elem_count) {
        return set_err(RESP_ERR_BAD_INDEX, 0u);
    }

    pos = root.payload_off;
    for (i = 0u; i <= index; i++) {
        uint32_t step = 0u;
        rc = parse_frame_internal(
            buf, len, pos, RESP_FLAG_NONE, max_depth, 0,
            (i == index) ? &g_last_val : NULL,
            &step
        );
        if (rc != RESP_OK) {
            return rc;
        }
        pos += step;
    }
    return RESP_OK;
}

/*
 * Locate value for a string key in a top-level RESP3 map (% or |).
 * Matches against simple string, bulk string, or verbatim string payload.
 */
WASM_EXPORT int32_t resp_map_get(
    const BYTE *buf,
    uint32_t len,
    const BYTE *key,
    uint32_t key_len,
    uint32_t max_depth
) {
    RespValueInfo root;
    uint32_t consumed = 0u;
    uint32_t pos;
    uint64_t i;
    int32_t rc;

    if (key == NULL && key_len > 0u) {
        return set_err(RESP_ERR_NULL, 0u);
    }

    rc = parse_frame_internal(buf, len, 0u, RESP_FLAG_NONE, max_depth, 0, &root, &consumed);
    if (rc != RESP_OK) {
        return rc;
    }
    if (root.type != RESP_TYPE_MAP && root.type != RESP_TYPE_ATTRIBUTE) {
        return set_err(RESP_ERR_TYPE_MISMATCH, 0u);
    }

    pos = root.payload_off;
    for (i = 0u; i < root.elem_count; i++) {
        RespValueInfo kv;
        uint32_t kstep = 0u;
        uint32_t vstep = 0u;
        rc = parse_frame_internal(buf, len, pos, RESP_FLAG_NONE, max_depth, 0, &kv, &kstep);
        if (rc != RESP_OK) {
            return rc;
        }
        pos += kstep;

        if ((kv.type == RESP_TYPE_SIMPLE_STRING ||
             kv.type == RESP_TYPE_BULK_STRING ||
             kv.type == RESP_TYPE_VERBATIM) &&
            kv.is_null == 0u &&
            bytes_equal(buf + kv.payload_off, kv.payload_len, key, key_len)) {
            rc = parse_frame_internal(buf, len, pos, RESP_FLAG_NONE, max_depth, 0, &g_last_val, &vstep);
            if (rc != RESP_OK) {
                return rc;
            }
            return RESP_OK;
        }

        rc = parse_frame_internal(buf, len, pos, RESP_FLAG_NONE, max_depth, 0, NULL, &vstep);
        if (rc != RESP_OK) {
            return rc;
        }
        pos += vstep;
    }
    return set_err(RESP_ERR_NOT_FOUND, 0u);
}

/* ---- Incremental streaming API ---- */

WASM_EXPORT void resp_stream_reset(void) {
    g_stream_len = 0u;
    g_stream_pos = 0u;
    g_last_err = RESP_OK;
    g_last_err_pos = 0u;
}

WASM_EXPORT BYTE *resp_stream_buf(void) {
    return g_stream_buf;
}

WASM_EXPORT uint32_t resp_stream_buffered(void) {
    return g_stream_len - g_stream_pos;
}

WASM_EXPORT int32_t resp_stream_feed(const BYTE *chunk, uint32_t chunk_len) {
    uint32_t unread = g_stream_len - g_stream_pos;
    if (chunk == NULL && chunk_len > 0u) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    if (g_stream_pos > 0u && unread > 0u) {
        mem_copy(g_stream_buf, g_stream_buf + g_stream_pos, unread);
        g_stream_len = unread;
        g_stream_pos = 0u;
    } else if (unread == 0u) {
        g_stream_len = 0u;
        g_stream_pos = 0u;
    }
    if (chunk_len > RESP_STREAM_BUF_SIZE - g_stream_len) {
        return set_err(RESP_ERR_BUF_FULL, g_stream_len);
    }
    if (chunk_len > 0u) {
        mem_copy(g_stream_buf + g_stream_len, chunk, chunk_len);
        g_stream_len += chunk_len;
    }
    return (int32_t)(g_stream_len - g_stream_pos);
}

/*
 * Pull the next complete frame from the stream buffer.
 * Returns >0 (frame bytes consumed), 0 (need more data), or <0 (error).
 */
WASM_EXPORT int32_t resp_stream_next(uint32_t flags, uint32_t max_depth) {
    uint32_t sub_flags = flags & ~RESP_FLAG_NO_TRAILING;
    uint32_t consumed = 0u;
    int32_t rc;
    if (g_stream_pos >= g_stream_len) {
        return 0;
    }
    rc = parse_frame_internal(
        g_stream_buf, g_stream_len, g_stream_pos, sub_flags, max_depth, 0, &g_last_val, &consumed
    );
    if (rc == RESP_INCOMPLETE) {
        return 0;
    }
    if (rc < 0) {
        return rc;
    }
    g_stream_pos += consumed;
    if (g_stream_pos == g_stream_len) {
        g_stream_pos = 0u;
        g_stream_len = 0u;
    }
    return (int32_t)consumed;
}

/* ---- Inline command exports ---- */

WASM_EXPORT int32_t resp_parse_inline(const BYTE *buf, uint32_t len) {
    uint32_t consumed = 0u;
    return parse_inline_internal(buf, len, &consumed);
}

WASM_EXPORT int32_t resp_parse_inline_in(uint32_t len) {
    uint32_t consumed = 0u;
    return parse_inline_internal(g_in_buf, len, &consumed);
}

WASM_EXPORT uint32_t resp_inline_argc(void) { return g_inline_argc; }
WASM_EXPORT BYTE *resp_inline_data(void) { return g_inline_data; }
WASM_EXPORT uint32_t resp_inline_data_len(void) { return g_inline_data_len; }

WASM_EXPORT uint32_t resp_inline_arg_off(uint32_t idx) {
    return (idx < g_inline_argc) ? g_inline_args[idx].off : 0u;
}

WASM_EXPORT uint32_t resp_inline_arg_len(uint32_t idx) {
    return (idx < g_inline_argc) ? g_inline_args[idx].len : 0u;
}

/*
 * Parse an inline command and immediately encode it as a RESP2 array of bulk strings.
 * Returns encoded byte length >= 0, or <0 on error.
 */
WASM_EXPORT int32_t resp_encode_command_inline(
    const BYTE *line,
    uint32_t line_len,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t consumed = 0u;
    uint32_t pos = 0u;
    uint32_t i;
    int32_t rc;

    if (out == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = parse_inline_internal(line, line_len, &consumed);
    if (rc < 0) {
        return rc;
    }

    rc = append_byte(out, out_cap, &pos, RESP_TYPE_ARRAY);
    if (rc != RESP_OK) return rc;
    rc = append_u64(out, out_cap, &pos, (uint64_t)g_inline_argc);
    if (rc != RESP_OK) return rc;
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;

    for (i = 0u; i < g_inline_argc; i++) {
        uint32_t aoff = g_inline_args[i].off;
        uint32_t alen = g_inline_args[i].len;
        rc = append_byte(out, out_cap, &pos, RESP_TYPE_BULK_STRING);
        if (rc != RESP_OK) return rc;
        rc = append_u64(out, out_cap, &pos, (uint64_t)alen);
        if (rc != RESP_OK) return rc;
        rc = append_crlf(out, out_cap, &pos);
        if (rc != RESP_OK) return rc;
        if (alen > 0u) {
            rc = append_bytes(out, out_cap, &pos, g_inline_data + aoff, alen);
            if (rc != RESP_OK) return rc;
        }
        rc = append_crlf(out, out_cap, &pos);
        if (rc != RESP_OK) return rc;
    }

    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

/* ---- Encoders ---- */

WASM_EXPORT int32_t resp_encode_simple_string(
    const BYTE *src,
    uint32_t src_len,
    BYTE *out,
    uint32_t out_cap
) {
    return encode_line_type(RESP_TYPE_SIMPLE_STRING, src, src_len, out, out_cap);
}

WASM_EXPORT int32_t resp_encode_error(
    const BYTE *src,
    uint32_t src_len,
    BYTE *out,
    uint32_t out_cap
) {
    return encode_line_type(RESP_TYPE_ERROR, src, src_len, out, out_cap);
}

WASM_EXPORT int32_t resp_encode_integer(int64_t val, BYTE *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_byte(out, out_cap, &pos, RESP_TYPE_INTEGER);
    if (rc != RESP_OK) return rc;
    rc = append_i64(out, out_cap, &pos, val);
    if (rc != RESP_OK) return rc;
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t resp_encode_bulk_string(
    const BYTE *src,
    uint32_t src_len,
    BYTE *out,
    uint32_t out_cap
) {
    return encode_blob_type(RESP_TYPE_BULK_STRING, src, src_len, out, out_cap);
}

WASM_EXPORT int32_t resp_encode_blob_error(
    const BYTE *src,
    uint32_t src_len,
    BYTE *out,
    uint32_t out_cap
) {
    return encode_blob_type(RESP_TYPE_BLOB_ERROR, src, src_len, out, out_cap);
}

WASM_EXPORT int32_t resp_encode_verbatim(
    const BYTE *enc3,
    const BYTE *src,
    uint32_t src_len,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL || enc3 == NULL || (src == NULL && src_len > 0u)) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_byte(out, out_cap, &pos, RESP_TYPE_VERBATIM);
    if (rc != RESP_OK) return rc;
    rc = append_u64(out, out_cap, &pos, (uint64_t)src_len + 4u);
    if (rc != RESP_OK) return rc;
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;
    rc = append_bytes(out, out_cap, &pos, enc3, 3u);
    if (rc != RESP_OK) return rc;
    rc = append_byte(out, out_cap, &pos, ':');
    if (rc != RESP_OK) return rc;
    if (src_len > 0u) {
        rc = append_bytes(out, out_cap, &pos, src, src_len);
        if (rc != RESP_OK) return rc;
    }
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t resp_encode_null_bulk(BYTE *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_bytes(out, out_cap, &pos, (const BYTE *)"$-1\r\n", 5u);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t resp_encode_null_array(BYTE *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_bytes(out, out_cap, &pos, (const BYTE *)"*-1\r\n", 5u);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t resp_encode_null(BYTE *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_bytes(out, out_cap, &pos, (const BYTE *)"_\r\n", 3u);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t resp_encode_boolean(uint32_t val, BYTE *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_bytes(out, out_cap, &pos, (const BYTE *)(val ? "#t\r\n" : "#f\r\n"), 4u);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t resp_encode_double(double val, BYTE *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    int32_t rc;
    int32_t fn;
    if (out == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = append_byte(out, out_cap, &pos, RESP_TYPE_DOUBLE);
    if (rc != RESP_OK) return rc;
    fn = format_double(val, out + pos, out_cap - pos);
    if (fn < 0) return fn;
    pos += (uint32_t)fn;
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;
    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t resp_encode_bignum(
    const BYTE *digits,
    uint32_t len,
    BYTE *out,
    uint32_t out_cap
) {
    int32_t rc;
    if (out == NULL || digits == NULL) {
        return set_err(RESP_ERR_NULL, 0u);
    }
    rc = validate_bignum_slice(digits, 0u, len);
    if (rc != RESP_OK) {
        return rc;
    }
    return encode_line_type(RESP_TYPE_BIGNUM, digits, len, out, out_cap);
}

WASM_EXPORT int32_t resp_encode_array_header(uint32_t count, BYTE *out, uint32_t out_cap) {
    return encode_container_header(RESP_TYPE_ARRAY, count, out, out_cap);
}

WASM_EXPORT int32_t resp_encode_map_header(uint32_t pair_count, BYTE *out, uint32_t out_cap) {
    return encode_container_header(RESP_TYPE_MAP, pair_count, out, out_cap);
}

WASM_EXPORT int32_t resp_encode_set_header(uint32_t count, BYTE *out, uint32_t out_cap) {
    return encode_container_header(RESP_TYPE_SET, count, out, out_cap);
}

WASM_EXPORT int32_t resp_encode_push_header(uint32_t count, BYTE *out, uint32_t out_cap) {
    return encode_container_header(RESP_TYPE_PUSH, count, out, out_cap);
}

/*
 * Encode a command from NUL-separated arguments inside `packed[0..packed_len)`.
 * Example: "SET\0mykey\0myval" with argc=3.
 */
WASM_EXPORT int32_t resp_encode_command_packed(
    const BYTE *packed,
    uint32_t packed_len,
    uint32_t argc,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    uint32_t cur = 0u;
    uint32_t i;
    int32_t rc;

    if (out == NULL || (packed == NULL && packed_len > 0u)) {
        return set_err(RESP_ERR_NULL, 0u);
    }

    rc = append_byte(out, out_cap, &pos, RESP_TYPE_ARRAY);
    if (rc != RESP_OK) return rc;
    rc = append_u64(out, out_cap, &pos, (uint64_t)argc);
    if (rc != RESP_OK) return rc;
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;

    for (i = 0u; i < argc; i++) {
        uint32_t alen;
        if (cur > packed_len) {
            return set_err(RESP_ERR_BAD_ARG, cur);
        }
        alen = cstr_len(packed + cur, packed_len - cur);
        rc = append_byte(out, out_cap, &pos, RESP_TYPE_BULK_STRING);
        if (rc != RESP_OK) return rc;
        rc = append_u64(out, out_cap, &pos, (uint64_t)alen);
        if (rc != RESP_OK) return rc;
        rc = append_crlf(out, out_cap, &pos);
        if (rc != RESP_OK) return rc;
        if (alen > 0u) {
            rc = append_bytes(out, out_cap, &pos, packed + cur, alen);
            if (rc != RESP_OK) return rc;
        }
        rc = append_crlf(out, out_cap, &pos);
        if (rc != RESP_OK) return rc;
        cur += alen;
        if (cur < packed_len && packed[cur] == 0u) {
            cur++;
        }
    }

    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}

/*
 * Encode a command from an explicit (offset, length) table of uint32_t pairs
 * pointing into `data[0..data_len)`. Binary-safe (allows embedded NUL bytes).
 */
WASM_EXPORT int32_t resp_encode_command_slices(
    const BYTE *data,
    uint32_t data_len,
    const uint32_t *off_len_pairs,
    uint32_t argc,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t pos = 0u;
    uint32_t i;
    int32_t rc;

    if (out == NULL || (argc > 0u && off_len_pairs == NULL) || (data == NULL && data_len > 0u)) {
        return set_err(RESP_ERR_NULL, 0u);
    }

    rc = append_byte(out, out_cap, &pos, RESP_TYPE_ARRAY);
    if (rc != RESP_OK) return rc;
    rc = append_u64(out, out_cap, &pos, (uint64_t)argc);
    if (rc != RESP_OK) return rc;
    rc = append_crlf(out, out_cap, &pos);
    if (rc != RESP_OK) return rc;

    for (i = 0u; i < argc; i++) {
        uint32_t aoff = off_len_pairs[i * 2u];
        uint32_t alen = off_len_pairs[i * 2u + 1u];
        if (aoff > data_len || alen > data_len - aoff) {
            return set_err(RESP_ERR_BAD_ARG, aoff);
        }
        rc = append_byte(out, out_cap, &pos, RESP_TYPE_BULK_STRING);
        if (rc != RESP_OK) return rc;
        rc = append_u64(out, out_cap, &pos, (uint64_t)alen);
        if (rc != RESP_OK) return rc;
        rc = append_crlf(out, out_cap, &pos);
        if (rc != RESP_OK) return rc;
        if (alen > 0u) {
            rc = append_bytes(out, out_cap, &pos, data + aoff, alen);
            if (rc != RESP_OK) return rc;
        }
        rc = append_crlf(out, out_cap, &pos);
        if (rc != RESP_OK) return rc;
    }

    g_last_out_len = pos;
    g_last_err = RESP_OK;
    return (int32_t)pos;
}
