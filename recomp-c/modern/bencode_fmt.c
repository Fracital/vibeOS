/*
 * Standalone wasm32 BEP 3 BitTorrent Bencode encoder, decoder, canonical
 * validator, and info-dict raw span locator.
 *
 * Specifications implemented:
 * - BEP 3 (The BitTorrent Protocol Specification): Bencoding
 *     - Integers: i<base10>e (rejects -0, leading zeros, empty, non-digits,
 *       signed 64-bit overflow)
 *     - Byte strings: <len>:<bytes> (rejects leading zeros, empty length,
 *       negative length, length overflow, truncated payload)
 *     - Lists: l<value>*e
 *     - Dictionaries: d(<bstr><value>)*e (strict mode enforces strictly
 *       ascending raw bytewise lexicographic key order, rejecting both
 *       out-of-order and duplicate keys)
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Iterative nesting depth guard only (no recursion).
 * - Static buffers for IO and validator frame stack (64 KiB wasm32 stack limit).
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

#define BENCODE_ABI_VERSION     0x00010000u
#define BENCODE_DEFAULT_DEPTH   64u
#define BENCODE_HARD_MAX_DEPTH  256u
#define BENCODE_IO_BUF_SIZE     16384u
#define BENCODE_SCRATCH_SIZE    16384u

/* ---- Value type tags ---- */

#define BENCODE_TYPE_INT        1
#define BENCODE_TYPE_BYTES      2
#define BENCODE_TYPE_LIST       3
#define BENCODE_TYPE_DICT       4

/* ---- Validation flags ---- */

#define BENCODE_FLAG_NONE           0x00u
#define BENCODE_FLAG_SORTED_KEYS    0x01u /* strictly ascending bytewise keys */
#define BENCODE_FLAG_ALLOW_TRAILING 0x02u /* allow bytes after root value */
#define BENCODE_FLAG_STRICT         (BENCODE_FLAG_SORTED_KEYS)

/* ---- Error codes ---- */

#define BENCODE_OK                  0
#define BENCODE_ERR_NULL           -1
#define BENCODE_ERR_TRUNCATED      -2
#define BENCODE_ERR_INVALID_TYPE   -3
#define BENCODE_ERR_INVALID_INT    -4
#define BENCODE_ERR_INT_OVERFLOW   -5
#define BENCODE_ERR_LEADING_ZERO   -6
#define BENCODE_ERR_NEGATIVE_ZERO  -7
#define BENCODE_ERR_INVALID_LEN    -8
#define BENCODE_ERR_LEN_OVERFLOW   -9
#define BENCODE_ERR_DEPTH_EXCEEDED -10
#define BENCODE_ERR_UNTERM_LIST    -11
#define BENCODE_ERR_UNTERM_DICT    -12
#define BENCODE_ERR_DICT_KEY_TYPE  -13
#define BENCODE_ERR_DICT_ODD       -14
#define BENCODE_ERR_DICT_KEY_ORDER -15
#define BENCODE_ERR_DICT_DUP_KEY   -16
#define BENCODE_ERR_TRAILING_BYTES -17
#define BENCODE_ERR_NOT_FOUND      -18
#define BENCODE_ERR_TYPE_MISMATCH  -19
#define BENCODE_ERR_BUF_FULL       -20
#define BENCODE_ERR_BAD_INDEX      -21

/* ---- Iterative parser frame ---- */

typedef struct {
    uint32_t kind;         /* BENCODE_TYPE_LIST or BENCODE_TYPE_DICT */
    uint32_t expect_val;   /* dict only: 0 expecting key, 1 expecting value */
    uint32_t has_prev_key; /* dict only: 1 if prev_key_* is populated */
    uint32_t prev_key_off; /* dict only: raw start offset of previous key bytes */
    uint32_t prev_key_len; /* dict only: length of previous key bytes */
} BencodeFrame;

/* ---- Static buffers and diagnostic state ---- */

static BYTE g_in_buf[BENCODE_IO_BUF_SIZE];
static BYTE g_out_buf[BENCODE_IO_BUF_SIZE];
static BYTE g_scratch_buf[BENCODE_SCRATCH_SIZE];
static BencodeFrame g_stack[BENCODE_HARD_MAX_DEPTH];

static int32_t g_last_err = BENCODE_OK;
static uint32_t g_last_err_pos = 0u;
static uint32_t g_last_max_depth = 0u;
static uint32_t g_last_node_count = 0u;

/* ---- Freestanding byte helpers (no libc imports) ---- */

static void bc_copy(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static void bc_zero(BYTE *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static int32_t bc_bytes_cmp(const BYTE *a, uint32_t alen,
                            const BYTE *b, uint32_t blen) {
    uint32_t n = (alen < blen) ? alen : blen;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (a[i] < b[i]) {
            return -1;
        }
        if (a[i] > b[i]) {
            return 1;
        }
    }
    if (alen < blen) {
        return -1;
    }
    if (alen > blen) {
        return 1;
    }
    return 0;
}

static uint32_t bc_clamp_depth(uint32_t max_depth) {
    if (max_depth == 0u) {
        return BENCODE_DEFAULT_DEPTH;
    }
    if (max_depth > BENCODE_HARD_MAX_DEPTH) {
        return BENCODE_HARD_MAX_DEPTH;
    }
    return max_depth;
}

static int32_t bc_fail(int32_t code, uint32_t pos) {
    g_last_err = code;
    g_last_err_pos = pos;
    return code;
}

static void bc_reset_diag(void) {
    g_last_err = BENCODE_OK;
    g_last_err_pos = 0u;
    g_last_max_depth = 0u;
    g_last_node_count = 0u;
}

/* ---- Core primitive decoders ---- */

/*
 * Parse a BEP 3 integer at buf[off..len): i<base10>e.
 * Rejects empty ("ie"), lone minus ("i-e"), negative zero ("i-0e"),
 * leading zeros ("i03e", "i-03e", "i00e"), non-digits, and int64 overflow.
 */
static int32_t bc_parse_int(const BYTE *buf, uint32_t len, uint32_t off,
                            int64_t *out_val, uint32_t *out_end) {
    uint32_t pos = off;
    uint32_t neg = 0u;
    uint32_t digits = 0u;
    uint64_t acc = 0u;
    uint64_t limit;
    BYTE c;

    if (pos >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, pos);
    }
    if (buf[pos] != (BYTE)'i') {
        return bc_fail(BENCODE_ERR_TYPE_MISMATCH, pos);
    }
    pos++;
    if (pos >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, pos);
    }

    if (buf[pos] == (BYTE)'-') {
        neg = 1u;
        pos++;
        if (pos >= len) {
            return bc_fail(BENCODE_ERR_TRUNCATED, pos);
        }
        if (buf[pos] == (BYTE)'e') {
            return bc_fail(BENCODE_ERR_INVALID_INT, off);
        }
        if (buf[pos] == (BYTE)'0') {
            if (pos + 1u < len && buf[pos + 1u] == (BYTE)'e') {
                return bc_fail(BENCODE_ERR_NEGATIVE_ZERO, off);
            }
            return bc_fail(BENCODE_ERR_LEADING_ZERO, off);
        }
    } else if (buf[pos] == (BYTE)'0') {
        /* Only "i0e" is valid; "i00e", "i01e", etc. are non-canonical. */
        if (pos + 1u >= len) {
            return bc_fail(BENCODE_ERR_TRUNCATED, pos + 1u);
        }
        if (buf[pos + 1u] == (BYTE)'e') {
            if (out_val != NULL) {
                *out_val = 0;
            }
            if (out_end != NULL) {
                *out_end = pos + 2u;
            }
            return BENCODE_OK;
        }
        if (buf[pos + 1u] >= (BYTE)'0' && buf[pos + 1u] <= (BYTE)'9') {
            return bc_fail(BENCODE_ERR_LEADING_ZERO, off);
        }
        return bc_fail(BENCODE_ERR_INVALID_INT, pos + 1u);
    } else if (buf[pos] == (BYTE)'e') {
        return bc_fail(BENCODE_ERR_INVALID_INT, off);
    }

    /*
     * Accumulate magnitude in uint64_t so INT64_MIN (-9223372036854775808)
     * parses without signed overflow UB.
     */
    limit = neg ? ((uint64_t)INT64_MAX + 1u) : (uint64_t)INT64_MAX;

    while (pos < len) {
        c = buf[pos];
        if (c == (BYTE)'e') {
            if (digits == 0u) {
                return bc_fail(BENCODE_ERR_INVALID_INT, off);
            }
            if (out_val != NULL) {
                if (neg) {
                    if (acc == ((uint64_t)INT64_MAX + 1u)) {
                        *out_val = INT64_MIN;
                    } else {
                        *out_val = -(int64_t)acc;
                    }
                } else {
                    *out_val = (int64_t)acc;
                }
            }
            if (out_end != NULL) {
                *out_end = pos + 1u;
            }
            return BENCODE_OK;
        }
        if (c < (BYTE)'0' || c > (BYTE)'9') {
            return bc_fail(BENCODE_ERR_INVALID_INT, pos);
        }
        {
            uint64_t d = (uint64_t)(c - (BYTE)'0');
            if (acc > (limit - d) / 10u) {
                return bc_fail(BENCODE_ERR_INT_OVERFLOW, pos);
            }
            acc = acc * 10u + d;
        }
        digits++;
        pos++;
    }

    return bc_fail(BENCODE_ERR_TRUNCATED, pos);
}

/*
 * Parse a BEP 3 byte string at buf[off..len): <len>:<bytes>.
 * Rejects leading zeros ("00:", "01:a"), empty length (":"),
 * non-digits, uint32 overflow, and truncated payloads.
 */
static int32_t bc_parse_bytes(const BYTE *buf, uint32_t len, uint32_t off,
                              uint32_t *out_data_off, uint32_t *out_data_len,
                              uint32_t *out_end) {
    uint32_t pos = off;
    uint32_t slen = 0u;
    uint32_t digits = 0u;
    BYTE c;

    if (pos >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, pos);
    }
    c = buf[pos];
    if (c < (BYTE)'0' || c > (BYTE)'9') {
        return bc_fail(BENCODE_ERR_INVALID_LEN, pos);
    }
    if (c == (BYTE)'0') {
        if (pos + 1u >= len) {
            return bc_fail(BENCODE_ERR_TRUNCATED, pos + 1u);
        }
        if (buf[pos + 1u] != (BYTE)':') {
            if (buf[pos + 1u] >= (BYTE)'0' && buf[pos + 1u] <= (BYTE)'9') {
                return bc_fail(BENCODE_ERR_LEADING_ZERO, off);
            }
            return bc_fail(BENCODE_ERR_INVALID_LEN, pos + 1u);
        }
        if (out_data_off != NULL) {
            *out_data_off = pos + 2u;
        }
        if (out_data_len != NULL) {
            *out_data_len = 0u;
        }
        if (out_end != NULL) {
            *out_end = pos + 2u;
        }
        return BENCODE_OK;
    }

    while (pos < len) {
        c = buf[pos];
        if (c == (BYTE)':') {
            uint32_t data_off;
            if (digits == 0u) {
                return bc_fail(BENCODE_ERR_INVALID_LEN, off);
            }
            data_off = pos + 1u;
            if (data_off > len || slen > len - data_off) {
                return bc_fail(BENCODE_ERR_TRUNCATED, off);
            }
            if (out_data_off != NULL) {
                *out_data_off = data_off;
            }
            if (out_data_len != NULL) {
                *out_data_len = slen;
            }
            if (out_end != NULL) {
                *out_end = data_off + slen;
            }
            return BENCODE_OK;
        }
        if (c < (BYTE)'0' || c > (BYTE)'9') {
            return bc_fail(BENCODE_ERR_INVALID_LEN, pos);
        }
        {
            uint32_t d = (uint32_t)(c - (BYTE)'0');
            if (slen > (UINT32_MAX - d) / 10u) {
                return bc_fail(BENCODE_ERR_LEN_OVERFLOW, pos);
            }
            slen = slen * 10u + d;
        }
        digits++;
        pos++;
    }

    return bc_fail(BENCODE_ERR_TRUNCATED, pos);
}

/*
 * Iterative validator / scanner for one complete Bencode value starting at
 * buf[off..len). Writes the end offset after the value to out_end.
 */
static int32_t bc_scan_value(const BYTE *buf, uint32_t len, uint32_t off,
                             uint32_t flags, uint32_t max_depth,
                             uint32_t *out_end) {
    uint32_t sp = 0u;
    uint32_t pos = off;
    uint32_t limit_depth = bc_clamp_depth(max_depth);
    uint32_t max_seen = 0u;
    uint32_t nodes = 0u;
    uint32_t check_order = (flags & BENCODE_FLAG_SORTED_KEYS) ? 1u : 0u;

    if (pos >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, pos);
    }

    for (;;) {
        BYTE b;
        uint32_t expecting_dict_key = 0u;

        if (sp > 0u) {
            BencodeFrame *top = &g_stack[sp - 1u];
            if (pos >= len) {
                if (top->kind == BENCODE_TYPE_DICT) {
                    return bc_fail(BENCODE_ERR_UNTERM_DICT, pos);
                }
                return bc_fail(BENCODE_ERR_UNTERM_LIST, pos);
            }
            if (buf[pos] == (BYTE)'e') {
                if (top->kind == BENCODE_TYPE_DICT && top->expect_val != 0u) {
                    return bc_fail(BENCODE_ERR_DICT_ODD, pos);
                }
                pos++;
                sp--;
                if (sp == 0u) {
                    break;
                }
                continue;
            }
            if (top->kind == BENCODE_TYPE_DICT && top->expect_val == 0u) {
                expecting_dict_key = 1u;
            }
        } else if (pos >= len) {
            return bc_fail(BENCODE_ERR_TRUNCATED, pos);
        }

        b = buf[pos];

        if (expecting_dict_key != 0u) {
            uint32_t k_off = 0u;
            uint32_t k_len = 0u;
            uint32_t k_end = 0u;
            int32_t rc;
            BencodeFrame *top = &g_stack[sp - 1u];

            if (b < (BYTE)'0' || b > (BYTE)'9') {
                return bc_fail(BENCODE_ERR_DICT_KEY_TYPE, pos);
            }
            rc = bc_parse_bytes(buf, len, pos, &k_off, &k_len, &k_end);
            if (rc != BENCODE_OK) {
                return rc;
            }
            if (check_order != 0u && top->has_prev_key != 0u) {
                int32_t cmp = bc_bytes_cmp(buf + top->prev_key_off,
                                           top->prev_key_len,
                                           buf + k_off,
                                           k_len);
                if (cmp == 0) {
                    return bc_fail(BENCODE_ERR_DICT_DUP_KEY, pos);
                }
                if (cmp > 0) {
                    return bc_fail(BENCODE_ERR_DICT_KEY_ORDER, pos);
                }
            }
            top->prev_key_off = k_off;
            top->prev_key_len = k_len;
            top->has_prev_key = 1u;
            top->expect_val = 1u;
            nodes++;
            pos = k_end;
            continue;
        }

        /* Mark parent dict value slot consumed before descending or advancing. */
        if (sp > 0u && g_stack[sp - 1u].kind == BENCODE_TYPE_DICT) {
            g_stack[sp - 1u].expect_val = 0u;
        }

        if (b == (BYTE)'i') {
            uint32_t v_end = 0u;
            int32_t rc = bc_parse_int(buf, len, pos, NULL, &v_end);
            if (rc != BENCODE_OK) {
                return rc;
            }
            nodes++;
            pos = v_end;
        } else if (b >= (BYTE)'0' && b <= (BYTE)'9') {
            uint32_t v_end = 0u;
            int32_t rc = bc_parse_bytes(buf, len, pos, NULL, NULL, &v_end);
            if (rc != BENCODE_OK) {
                return rc;
            }
            nodes++;
            pos = v_end;
        } else if (b == (BYTE)'l' || b == (BYTE)'d') {
            if (sp >= limit_depth) {
                return bc_fail(BENCODE_ERR_DEPTH_EXCEEDED, pos);
            }
            g_stack[sp].kind = (b == (BYTE)'d') ? BENCODE_TYPE_DICT : BENCODE_TYPE_LIST;
            g_stack[sp].expect_val = 0u;
            g_stack[sp].has_prev_key = 0u;
            g_stack[sp].prev_key_off = 0u;
            g_stack[sp].prev_key_len = 0u;
            sp++;
            if (sp > max_seen) {
                max_seen = sp;
            }
            nodes++;
            pos++;
            continue;
        } else {
            return bc_fail(BENCODE_ERR_INVALID_TYPE, pos);
        }

        if (sp == 0u) {
            break;
        }
    }

    g_last_err = BENCODE_OK;
    g_last_err_pos = 0u;
    g_last_max_depth = max_seen;
    g_last_node_count = nodes;
    if (out_end != NULL) {
        *out_end = pos;
    }
    return BENCODE_OK;
}

/* ---- Integer formatting helper ---- */

static uint32_t bc_format_uint64(uint64_t val, BYTE *tmp20) {
    BYTE rev[20];
    uint32_t n = 0u;
    uint32_t i;
    if (val == 0u) {
        tmp20[0] = (BYTE)'0';
        return 1u;
    }
    while (val > 0u) {
        rev[n++] = (BYTE)('0' + (uint8_t)(val % 10u));
        val /= 10u;
    }
    for (i = 0u; i < n; i++) {
        tmp20[i] = rev[n - 1u - i];
    }
    return n;
}

/* ---- Exported diagnostics and buffer accessors ---- */

WASM_EXPORT uint32_t bencode_abi_version(void) {
    return BENCODE_ABI_VERSION;
}

WASM_EXPORT void bencode_reset(void) {
    bc_reset_diag();
    bc_zero(g_in_buf, BENCODE_IO_BUF_SIZE);
    bc_zero(g_out_buf, BENCODE_IO_BUF_SIZE);
    bc_zero(g_scratch_buf, BENCODE_SCRATCH_SIZE);
}

WASM_EXPORT BYTE *bencode_in_buf_ptr(void) {
    return g_in_buf;
}

WASM_EXPORT uint32_t bencode_in_buf_cap(void) {
    return BENCODE_IO_BUF_SIZE;
}

WASM_EXPORT BYTE *bencode_out_buf_ptr(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t bencode_out_buf_cap(void) {
    return BENCODE_IO_BUF_SIZE;
}

WASM_EXPORT BYTE *bencode_scratch_ptr(void) {
    return g_scratch_buf;
}

WASM_EXPORT uint32_t bencode_scratch_cap(void) {
    return BENCODE_SCRATCH_SIZE;
}

WASM_EXPORT int32_t bencode_get_last_error(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t bencode_get_last_error_pos(void) {
    return g_last_err_pos;
}

WASM_EXPORT uint32_t bencode_get_last_max_depth(void) {
    return g_last_max_depth;
}

WASM_EXPORT uint32_t bencode_get_last_node_count(void) {
    return g_last_node_count;
}

/* ---- Exported validation and canonical checking ---- */

WASM_EXPORT int32_t bencode_validate(const BYTE *buf, uint32_t len,
                                     uint32_t flags, uint32_t max_depth) {
    uint32_t end = 0u;
    int32_t rc;
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    bc_reset_diag();
    rc = bc_scan_value(buf, len, 0u, flags, max_depth, &end);
    if (rc != BENCODE_OK) {
        return rc;
    }
    if ((flags & BENCODE_FLAG_ALLOW_TRAILING) == 0u && end != len) {
        return bc_fail(BENCODE_ERR_TRAILING_BYTES, end);
    }
    return BENCODE_OK;
}

WASM_EXPORT int32_t bencode_validate_strict(const BYTE *buf, uint32_t len) {
    return bencode_validate(buf, len, BENCODE_FLAG_STRICT, BENCODE_DEFAULT_DEPTH);
}

WASM_EXPORT int32_t bencode_validate_span(const BYTE *buf, uint32_t len,
                                          uint32_t off, uint32_t flags,
                                          uint32_t max_depth,
                                          uint32_t *out_end,
                                          uint32_t *out_max_depth,
                                          uint32_t *out_node_count) {
    uint32_t end = 0u;
    int32_t rc;
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, off);
    }
    bc_reset_diag();
    rc = bc_scan_value(buf, len, off, flags, max_depth, &end);
    if (rc != BENCODE_OK) {
        return rc;
    }
    if ((flags & BENCODE_FLAG_ALLOW_TRAILING) == 0u && end != len) {
        return bc_fail(BENCODE_ERR_TRAILING_BYTES, end);
    }
    if (out_end != NULL) {
        *out_end = end;
    }
    if (out_max_depth != NULL) {
        *out_max_depth = g_last_max_depth;
    }
    if (out_node_count != NULL) {
        *out_node_count = g_last_node_count;
    }
    return BENCODE_OK;
}

WASM_EXPORT int32_t bencode_is_canonical(const BYTE *buf, uint32_t len) {
    return (bencode_validate_strict(buf, len) == BENCODE_OK) ? 1 : 0;
}

WASM_EXPORT int32_t bencode_key_cmp(const BYTE *a, uint32_t alen,
                                    const BYTE *b, uint32_t blen) {
    if (a == NULL && alen > 0u) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    if (b == NULL && blen > 0u) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    return bc_bytes_cmp(a, alen, b, blen);
}

/* ---- Exported decoders and navigators ---- */

WASM_EXPORT int32_t bencode_value_type(const BYTE *buf, uint32_t len, uint32_t off) {
    BYTE b;
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, off);
    }
    if (off >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, off);
    }
    b = buf[off];
    if (b == (BYTE)'i') {
        return BENCODE_TYPE_INT;
    }
    if (b >= (BYTE)'0' && b <= (BYTE)'9') {
        return BENCODE_TYPE_BYTES;
    }
    if (b == (BYTE)'l') {
        return BENCODE_TYPE_LIST;
    }
    if (b == (BYTE)'d') {
        return BENCODE_TYPE_DICT;
    }
    return bc_fail(BENCODE_ERR_INVALID_TYPE, off);
}

WASM_EXPORT int32_t bencode_skip_value(const BYTE *buf, uint32_t len,
                                       uint32_t off, uint32_t max_depth,
                                       uint32_t *out_end) {
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, off);
    }
    bc_reset_diag();
    return bc_scan_value(buf, len, off, BENCODE_FLAG_NONE, max_depth, out_end);
}

WASM_EXPORT int32_t bencode_decode_int(const BYTE *buf, uint32_t len,
                                       uint32_t off, int64_t *out_val,
                                       uint32_t *out_end) {
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, off);
    }
    return bc_parse_int(buf, len, off, out_val, out_end);
}

WASM_EXPORT int32_t bencode_decode_bytes(const BYTE *buf, uint32_t len,
                                         uint32_t off,
                                         uint32_t *out_data_off,
                                         uint32_t *out_data_len,
                                         uint32_t *out_end) {
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, off);
    }
    return bc_parse_bytes(buf, len, off, out_data_off, out_data_len, out_end);
}

WASM_EXPORT int32_t bencode_list_len(const BYTE *buf, uint32_t len,
                                     uint32_t list_off, uint32_t max_depth,
                                     uint32_t *out_count) {
    uint32_t pos = list_off;
    uint32_t count = 0u;
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, list_off);
    }
    if (pos >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, pos);
    }
    if (buf[pos] != (BYTE)'l') {
        return bc_fail(BENCODE_ERR_TYPE_MISMATCH, pos);
    }
    pos++;
    while (pos < len) {
        uint32_t end = 0u;
        int32_t rc;
        if (buf[pos] == (BYTE)'e') {
            if (out_count != NULL) {
                *out_count = count;
            }
            return BENCODE_OK;
        }
        rc = bc_scan_value(buf, len, pos, BENCODE_FLAG_NONE, max_depth, &end);
        if (rc != BENCODE_OK) {
            return rc;
        }
        count++;
        pos = end;
    }
    return bc_fail(BENCODE_ERR_UNTERM_LIST, pos);
}

WASM_EXPORT int32_t bencode_list_get(const BYTE *buf, uint32_t len,
                                     uint32_t list_off, uint32_t index,
                                     uint32_t max_depth,
                                     uint32_t *out_val_off,
                                     uint32_t *out_val_len) {
    uint32_t pos = list_off;
    uint32_t cur = 0u;
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, list_off);
    }
    if (pos >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, pos);
    }
    if (buf[pos] != (BYTE)'l') {
        return bc_fail(BENCODE_ERR_TYPE_MISMATCH, pos);
    }
    pos++;
    while (pos < len) {
        uint32_t end = 0u;
        int32_t rc;
        if (buf[pos] == (BYTE)'e') {
            return bc_fail(BENCODE_ERR_BAD_INDEX, pos);
        }
        rc = bc_scan_value(buf, len, pos, BENCODE_FLAG_NONE, max_depth, &end);
        if (rc != BENCODE_OK) {
            return rc;
        }
        if (cur == index) {
            if (out_val_off != NULL) {
                *out_val_off = pos;
            }
            if (out_val_len != NULL) {
                *out_val_len = end - pos;
            }
            return BENCODE_OK;
        }
        cur++;
        pos = end;
    }
    return bc_fail(BENCODE_ERR_UNTERM_LIST, pos);
}

WASM_EXPORT int32_t bencode_dict_len(const BYTE *buf, uint32_t len,
                                     uint32_t dict_off, uint32_t max_depth,
                                     uint32_t *out_count) {
    uint32_t pos = dict_off;
    uint32_t count = 0u;
    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, dict_off);
    }
    if (pos >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, pos);
    }
    if (buf[pos] != (BYTE)'d') {
        return bc_fail(BENCODE_ERR_TYPE_MISMATCH, pos);
    }
    pos++;
    while (pos < len) {
        uint32_t k_end = 0u;
        uint32_t v_end = 0u;
        int32_t rc;
        if (buf[pos] == (BYTE)'e') {
            if (out_count != NULL) {
                *out_count = count;
            }
            return BENCODE_OK;
        }
        if (buf[pos] < (BYTE)'0' || buf[pos] > (BYTE)'9') {
            return bc_fail(BENCODE_ERR_DICT_KEY_TYPE, pos);
        }
        rc = bc_parse_bytes(buf, len, pos, NULL, NULL, &k_end);
        if (rc != BENCODE_OK) {
            return rc;
        }
        if (k_end >= len) {
            return bc_fail(BENCODE_ERR_DICT_ODD, k_end);
        }
        if (buf[k_end] == (BYTE)'e') {
            return bc_fail(BENCODE_ERR_DICT_ODD, k_end);
        }
        rc = bc_scan_value(buf, len, k_end, BENCODE_FLAG_NONE, max_depth, &v_end);
        if (rc != BENCODE_OK) {
            return rc;
        }
        count++;
        pos = v_end;
    }
    return bc_fail(BENCODE_ERR_UNTERM_DICT, pos);
}

/*
 * Locate a key in the dictionary at buf[dict_off..len) and return the exact
 * raw byte span [out_val_off, out_val_off + out_val_len) of its value.
 * This preserves exact bytes for SHA-1 hashing of the "info" dictionary.
 */
WASM_EXPORT int32_t bencode_dict_get_span(const BYTE *buf, uint32_t len,
                                          uint32_t dict_off,
                                          const BYTE *key, uint32_t key_len,
                                          uint32_t max_depth,
                                          uint32_t *out_val_off,
                                          uint32_t *out_val_len) {
    uint32_t pos = dict_off;
    uint32_t found = 0u;
    uint32_t found_off = 0u;
    uint32_t found_len = 0u;
    uint32_t has_prev = 0u;
    uint32_t prev_off = 0u;
    uint32_t prev_len = 0u;

    if (buf == NULL || (key == NULL && key_len > 0u)) {
        return bc_fail(BENCODE_ERR_NULL, dict_off);
    }
    if (pos >= len) {
        return bc_fail(BENCODE_ERR_TRUNCATED, pos);
    }
    if (buf[pos] != (BYTE)'d') {
        return bc_fail(BENCODE_ERR_TYPE_MISMATCH, pos);
    }
    pos++;

    while (pos < len) {
        uint32_t k_off = 0u;
        uint32_t k_len = 0u;
        uint32_t k_end = 0u;
        uint32_t v_end = 0u;
        int32_t rc;

        if (buf[pos] == (BYTE)'e') {
            if (found != 0u) {
                if (out_val_off != NULL) {
                    *out_val_off = found_off;
                }
                if (out_val_len != NULL) {
                    *out_val_len = found_len;
                }
                g_last_err = BENCODE_OK;
                g_last_err_pos = 0u;
                return BENCODE_OK;
            }
            return bc_fail(BENCODE_ERR_NOT_FOUND, dict_off);
        }
        if (buf[pos] < (BYTE)'0' || buf[pos] > (BYTE)'9') {
            return bc_fail(BENCODE_ERR_DICT_KEY_TYPE, pos);
        }
        rc = bc_parse_bytes(buf, len, pos, &k_off, &k_len, &k_end);
        if (rc != BENCODE_OK) {
            return rc;
        }
        if (has_prev != 0u) {
            int32_t cmp = bc_bytes_cmp(buf + prev_off, prev_len, buf + k_off, k_len);
            if (cmp == 0) {
                return bc_fail(BENCODE_ERR_DICT_DUP_KEY, pos);
            }
            if (cmp > 0) {
                return bc_fail(BENCODE_ERR_DICT_KEY_ORDER, pos);
            }
        }
        prev_off = k_off;
        prev_len = k_len;
        has_prev = 1u;

        if (k_end >= len || buf[k_end] == (BYTE)'e') {
            return bc_fail(BENCODE_ERR_DICT_ODD, k_end);
        }
        rc = bc_scan_value(buf, len, k_end, BENCODE_FLAG_STRICT, max_depth, &v_end);
        if (rc != BENCODE_OK) {
            return rc;
        }
        if (found == 0u && k_len == key_len &&
            bc_bytes_cmp(buf + k_off, k_len, key, key_len) == 0) {
            found = 1u;
            found_off = k_end;
            found_len = v_end - k_end;
        }
        pos = v_end;
    }

    return bc_fail(BENCODE_ERR_UNTERM_DICT, pos);
}

/*
 * Top-level BitTorrent "info" dictionary span locator.
 * Strictly validates the top-level dict keys and the entire info dict value,
 * verifies the "info" value is itself a dictionary, and returns its exact
 * raw byte span [out_off, out_off + out_len) ready for SHA-1 infohash.
 */
WASM_EXPORT int32_t bencode_info_dict_span(const BYTE *buf, uint32_t len,
                                           uint32_t max_depth,
                                           uint32_t *out_off,
                                           uint32_t *out_len) {
    static const BYTE k_info[4] = { (BYTE)'i', (BYTE)'n', (BYTE)'f', (BYTE)'o' };
    uint32_t v_off = 0u;
    uint32_t v_len = 0u;
    int32_t rc;

    if (buf == NULL) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    rc = bencode_validate(buf, len, BENCODE_FLAG_STRICT, max_depth);
    if (rc != BENCODE_OK) {
        return rc;
    }
    rc = bencode_dict_get_span(buf, len, 0u, k_info, 4u, max_depth, &v_off, &v_len);
    if (rc != BENCODE_OK) {
        return rc;
    }
    if (v_len == 0u || buf[v_off] != (BYTE)'d') {
        return bc_fail(BENCODE_ERR_TYPE_MISMATCH, v_off);
    }
    if (out_off != NULL) {
        *out_off = v_off;
    }
    if (out_len != NULL) {
        *out_len = v_len;
    }
    return BENCODE_OK;
}

WASM_EXPORT int32_t bencode_dict_get_bytes(const BYTE *buf, uint32_t len,
                                           uint32_t dict_off,
                                           const BYTE *key, uint32_t key_len,
                                           uint32_t max_depth,
                                           uint32_t *out_data_off,
                                           uint32_t *out_data_len) {
    uint32_t v_off = 0u;
    uint32_t v_len = 0u;
    int32_t rc = bencode_dict_get_span(buf, len, dict_off, key, key_len,
                                       max_depth, &v_off, &v_len);
    if (rc != BENCODE_OK) {
        return rc;
    }
    return bc_parse_bytes(buf, v_off + v_len, v_off, out_data_off, out_data_len, NULL);
}

WASM_EXPORT int32_t bencode_dict_get_int(const BYTE *buf, uint32_t len,
                                         uint32_t dict_off,
                                         const BYTE *key, uint32_t key_len,
                                         uint32_t max_depth,
                                         int64_t *out_val) {
    uint32_t v_off = 0u;
    uint32_t v_len = 0u;
    int32_t rc = bencode_dict_get_span(buf, len, dict_off, key, key_len,
                                       max_depth, &v_off, &v_len);
    if (rc != BENCODE_OK) {
        return rc;
    }
    return bc_parse_int(buf, v_off + v_len, v_off, out_val, NULL);
}

/* ---- Exported encoders ---- */

/*
 * Encode a signed 64-bit integer as i<base10>e into dst[0..cap).
 * Returns the number of bytes written (>= 3), or a negative error code.
 */
WASM_EXPORT int32_t bencode_encode_int(BYTE *dst, uint32_t cap, int64_t val) {
    BYTE tmp[20];
    uint32_t neg = 0u;
    uint64_t mag;
    uint32_t dlen;
    uint32_t need;
    uint32_t pos = 0u;

    if (dst == NULL) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    if (val < 0) {
        neg = 1u;
        if (val == INT64_MIN) {
            mag = (uint64_t)INT64_MAX + 1u;
        } else {
            mag = (uint64_t)(-val);
        }
    } else {
        mag = (uint64_t)val;
    }
    dlen = bc_format_uint64(mag, tmp);
    need = 2u + neg + dlen;
    if (need > cap) {
        return bc_fail(BENCODE_ERR_BUF_FULL, 0u);
    }
    dst[pos++] = (BYTE)'i';
    if (neg != 0u) {
        dst[pos++] = (BYTE)'-';
    }
    bc_copy(dst + pos, tmp, dlen);
    pos += dlen;
    dst[pos++] = (BYTE)'e';
    return (int32_t)pos;
}

/* Convenience wrapper for 32-bit signed integers (avoids BigInt in JS callers). */
WASM_EXPORT int32_t bencode_encode_int_i32(BYTE *dst, uint32_t cap, int32_t val) {
    return bencode_encode_int(dst, cap, (int64_t)val);
}

/*
 * Encode a byte string as <len>:<bytes> into dst[0..cap).
 * Returns the number of bytes written, or a negative error code.
 */
WASM_EXPORT int32_t bencode_encode_bytes(BYTE *dst, uint32_t cap,
                                         const BYTE *src, uint32_t len) {
    BYTE tmp[20];
    uint32_t llen;
    uint32_t need;
    uint32_t pos = 0u;

    if (dst == NULL || (src == NULL && len > 0u)) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    llen = bc_format_uint64((uint64_t)len, tmp);
    if (len > UINT32_MAX - (llen + 1u)) {
        return bc_fail(BENCODE_ERR_LEN_OVERFLOW, 0u);
    }
    need = llen + 1u + len;
    if (need > cap) {
        return bc_fail(BENCODE_ERR_BUF_FULL, 0u);
    }
    bc_copy(dst, tmp, llen);
    pos += llen;
    dst[pos++] = (BYTE)':';
    if (len > 0u) {
        bc_copy(dst + pos, src, len);
        pos += len;
    }
    return (int32_t)pos;
}

WASM_EXPORT int32_t bencode_encode_list_begin(BYTE *dst, uint32_t cap) {
    if (dst == NULL) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    if (cap < 1u) {
        return bc_fail(BENCODE_ERR_BUF_FULL, 0u);
    }
    dst[0] = (BYTE)'l';
    return 1;
}

WASM_EXPORT int32_t bencode_encode_list_end(BYTE *dst, uint32_t cap) {
    if (dst == NULL) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    if (cap < 1u) {
        return bc_fail(BENCODE_ERR_BUF_FULL, 0u);
    }
    dst[0] = (BYTE)'e';
    return 1;
}

WASM_EXPORT int32_t bencode_encode_dict_begin(BYTE *dst, uint32_t cap) {
    if (dst == NULL) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    if (cap < 1u) {
        return bc_fail(BENCODE_ERR_BUF_FULL, 0u);
    }
    dst[0] = (BYTE)'d';
    return 1;
}

WASM_EXPORT int32_t bencode_encode_dict_end(BYTE *dst, uint32_t cap) {
    if (dst == NULL) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    if (cap < 1u) {
        return bc_fail(BENCODE_ERR_BUF_FULL, 0u);
    }
    dst[0] = (BYTE)'e';
    return 1;
}

/*
 * Encode a complete list of raw pre-encoded Bencode items concatenated in
 * items[0..items_len) into dst[0..cap).
 */
WASM_EXPORT int32_t bencode_encode_list_raw(BYTE *dst, uint32_t cap,
                                            const BYTE *items, uint32_t items_len) {
    if (dst == NULL || (items == NULL && items_len > 0u)) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    if (items_len > UINT32_MAX - 2u) {
        return bc_fail(BENCODE_ERR_LEN_OVERFLOW, 0u);
    }
    if (items_len + 2u > cap) {
        return bc_fail(BENCODE_ERR_BUF_FULL, 0u);
    }
    dst[0] = (BYTE)'l';
    if (items_len > 0u) {
        bc_copy(dst + 1u, items, items_len);
    }
    dst[1u + items_len] = (BYTE)'e';
    return (int32_t)(items_len + 2u);
}

/*
 * Encode a complete dict from raw pre-encoded key/value pairs concatenated in
 * pairs[0..pairs_len) into dst[0..cap), validating strict BEP 3 key order.
 */
WASM_EXPORT int32_t bencode_encode_dict_raw(BYTE *dst, uint32_t cap,
                                            const BYTE *pairs, uint32_t pairs_len) {
    int32_t rc;
    if (dst == NULL || (pairs == NULL && pairs_len > 0u)) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    if (pairs_len > UINT32_MAX - 2u) {
        return bc_fail(BENCODE_ERR_LEN_OVERFLOW, 0u);
    }
    if (pairs_len + 2u > cap) {
        return bc_fail(BENCODE_ERR_BUF_FULL, 0u);
    }
    dst[0] = (BYTE)'d';
    if (pairs_len > 0u) {
        bc_copy(dst + 1u, pairs, pairs_len);
    }
    dst[1u + pairs_len] = (BYTE)'e';
    rc = bencode_validate(dst, pairs_len + 2u, BENCODE_FLAG_STRICT, BENCODE_DEFAULT_DEPTH);
    if (rc != BENCODE_OK) {
        return rc;
    }
    return (int32_t)(pairs_len + 2u);
}

/*
 * Encode a single dict key/int pair: <klen>:<key>i<val>e.
 */
WASM_EXPORT int32_t bencode_encode_dict_pair_int(BYTE *dst, uint32_t cap,
                                                 const BYTE *key, uint32_t key_len,
                                                 int64_t val) {
    int32_t n1;
    int32_t n2;
    if (dst == NULL || (key == NULL && key_len > 0u)) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    n1 = bencode_encode_bytes(dst, cap, key, key_len);
    if (n1 < 0) {
        return n1;
    }
    n2 = bencode_encode_int(dst + (uint32_t)n1, cap - (uint32_t)n1, val);
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}

/*
 * Encode a single dict key/bytes pair: <klen>:<key><vlen>:<val>.
 */
WASM_EXPORT int32_t bencode_encode_dict_pair_bytes(BYTE *dst, uint32_t cap,
                                                   const BYTE *key, uint32_t key_len,
                                                   const BYTE *val, uint32_t val_len) {
    int32_t n1;
    int32_t n2;
    if (dst == NULL || (key == NULL && key_len > 0u) || (val == NULL && val_len > 0u)) {
        return bc_fail(BENCODE_ERR_NULL, 0u);
    }
    n1 = bencode_encode_bytes(dst, cap, key, key_len);
    if (n1 < 0) {
        return n1;
    }
    n2 = bencode_encode_bytes(dst + (uint32_t)n1, cap - (uint32_t)n1, val, val_len);
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}
