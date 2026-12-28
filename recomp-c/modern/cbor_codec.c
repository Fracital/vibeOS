/*
 * Standalone wasm32 RFC 8949 CBOR encoder, decoder, and strict deterministic
 * validator (backing webauthn.dll / CTAP2 / FIDO2).
 *
 * Specifications implemented:
 * - RFC 8949: Concise Binary Object Representation (CBOR)
 *     - Section 3: Major types 0..7, definite and indefinite-length items
 *     - Section 3.3: Simple values and floating-point (binary16/32/64)
 *     - Section 4.2.1: Core Deterministic Encoding Requirements
 *       (shortest integers, no indefinite length, preferred floats,
 *       NaN canonicalized to 0xf97e00, bytewise lexicographic map keys)
 *     - Section 4.2.3: Length-First Map Key Ordering (CTAP2 / RFC 7049 3.9)
 * - RFC 3629: Strict UTF-8 validation for text strings (major type 3)
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers only (64 KiB wasm32 stack limit).
 * - No libc memcpy/memset/memcmp imports emitted.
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

#define CBOR_ABI_VERSION          0x00010000u
#define CBOR_DEFAULT_MAX_DEPTH    64u
#define CBOR_HARD_MAX_DEPTH       256u
#define CBOR_IO_BUF_SIZE          16384u
#define CBOR_SCRATCH_SIZE         16384u
#define CBOR_MAX_MAP_KEYS_TRACKED 2048u

/* ---- Major types ---- */

#define CBOR_MAJOR_UINT   0u
#define CBOR_MAJOR_NINT   1u
#define CBOR_MAJOR_BSTR   2u
#define CBOR_MAJOR_TSTR   3u
#define CBOR_MAJOR_ARRAY  4u
#define CBOR_MAJOR_MAP    5u
#define CBOR_MAJOR_TAG    6u
#define CBOR_MAJOR_SIMPLE 7u

/* ---- Additional info special values ---- */

#define CBOR_AI_1BYTE     24u
#define CBOR_AI_2BYTE     25u
#define CBOR_AI_4BYTE     26u
#define CBOR_AI_8BYTE     27u
#define CBOR_AI_INDEF     31u

/* ---- Simple values (major type 7) ---- */

#define CBOR_SIMPLE_FALSE     20u
#define CBOR_SIMPLE_TRUE      21u
#define CBOR_SIMPLE_NULL      22u
#define CBOR_SIMPLE_UNDEFINED 23u
#define CBOR_BREAK_BYTE       0xFFu
#define CBOR_CANON_NAN_F16    0x7E00u

/* ---- Validation flags ---- */

#define CBOR_FLAG_NONE              0x00u
#define CBOR_FLAG_CHECK_UTF8        0x01u
#define CBOR_FLAG_NO_INDEF          0x02u
#define CBOR_FLAG_SHORTEST_INT      0x04u
#define CBOR_FLAG_PREFERRED_FLOAT   0x08u
#define CBOR_FLAG_NO_DUPLICATE_KEYS 0x10u
#define CBOR_FLAG_SORT_RFC8949      0x20u /* Bytewise lexicographic (Sec 4.2.1) */
#define CBOR_FLAG_SORT_CTAP2        0x40u /* Length-first then bytewise (Sec 4.2.3) */

#define CBOR_FLAG_DETERMINISTIC \
    (CBOR_FLAG_CHECK_UTF8 | CBOR_FLAG_NO_INDEF | CBOR_FLAG_SHORTEST_INT | \
     CBOR_FLAG_PREFERRED_FLOAT | CBOR_FLAG_NO_DUPLICATE_KEYS | CBOR_FLAG_SORT_RFC8949)

#define CBOR_FLAG_CTAP2_CANONICAL \
    (CBOR_FLAG_CHECK_UTF8 | CBOR_FLAG_NO_INDEF | CBOR_FLAG_SHORTEST_INT | \
     CBOR_FLAG_PREFERRED_FLOAT | CBOR_FLAG_NO_DUPLICATE_KEYS | CBOR_FLAG_SORT_CTAP2)

/* ---- Error codes ---- */

#define CBOR_OK                    0
#define CBOR_ERR_NULL             -1
#define CBOR_ERR_TRUNCATED        -2
#define CBOR_ERR_OVERFLOW         -3
#define CBOR_ERR_INVALID_AI       -4
#define CBOR_ERR_INVALID_SIMPLE   -5
#define CBOR_ERR_UNEXPECTED_BREAK -6
#define CBOR_ERR_INVALID_CHUNK    -7
#define CBOR_ERR_INVALID_UTF8     -8
#define CBOR_ERR_DEPTH_EXCEEDED   -9
#define CBOR_ERR_NON_CANONICAL    -10
#define CBOR_ERR_INDEF_DISALLOWED -11
#define CBOR_ERR_NON_PREF_FLOAT   -12
#define CBOR_ERR_DUPLICATE_KEY    -13
#define CBOR_ERR_KEY_ORDER        -14
#define CBOR_ERR_TYPE_MISMATCH    -15
#define CBOR_ERR_NOT_FOUND        -16
#define CBOR_ERR_TRAILING_BYTES   -17
#define CBOR_ERR_BAD_RANGE        -18
#define CBOR_ERR_INVALID_FLAG     -19

/* ---- Static IO buffers, state, and iterative validator stack ---- */

typedef struct {
    uint32_t kind;            /* 0=array, 1=map, 2=tag */
    uint32_t is_indef;        /* 1 if indefinite-length container */
    uint32_t remaining;       /* definite: items remaining (map: pairs*2) */
    uint32_t expect_val;      /* map: 0 expecting key, 1 expecting value */
    uint32_t map_body_start;  /* start offset of map body */
    uint32_t prev_key_off;    /* previous map key start offset */
    uint32_t prev_key_len;    /* previous map key encoded length */
    uint32_t has_prev_key;    /* 1 if at least one key has been seen */
    uint32_t curr_key_off;    /* current map key start offset (while reading key) */
    uint32_t curr_key_valid;  /* 1 while reading a map key */
    uint32_t key_span_base;   /* base index into g_key_spans */
    uint32_t key_count;       /* completed keys in this map */
} cbor_frame_t;

typedef struct {
    uint32_t off;
    uint32_t len;
} cbor_span_t;

static uint8_t      g_in_buf[CBOR_IO_BUF_SIZE];
static uint8_t      g_out_buf[CBOR_IO_BUF_SIZE];
static uint8_t      g_scratch[CBOR_SCRATCH_SIZE];
static cbor_frame_t g_frames[CBOR_HARD_MAX_DEPTH];
static cbor_span_t  g_key_spans[CBOR_MAX_MAP_KEYS_TRACKED];

static int32_t      g_last_error        = CBOR_OK;
static uint32_t     g_last_error_offset = 0u;
static uint32_t     g_last_len          = 0u;

/* ---- Freestanding helpers (no libc imports) ---- */

static void cbor_memcpy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static int32_t cbor_memcmp(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return (a[i] < b[i]) ? -1 : 1;
        }
    }
    return 0;
}

static int32_t cbor_set_err(int32_t code, uint32_t off) {
    g_last_error = code;
    g_last_error_offset = off;
    g_last_len = 0u;
    return code;
}

static uint32_t cbor_clamp_depth(uint32_t max_depth) {
    if (max_depth == 0u) {
        return CBOR_DEFAULT_MAX_DEPTH;
    }
    if (max_depth > CBOR_HARD_MAX_DEPTH) {
        return CBOR_HARD_MAX_DEPTH;
    }
    return max_depth;
}

static uint16_t cbor_read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t cbor_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static uint64_t cbor_read_be64(const uint8_t *p) {
    return ((uint64_t)cbor_read_be32(p) << 32) | (uint64_t)cbor_read_be32(p + 4);
}

static void cbor_write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void cbor_write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static void cbor_write_be64(uint8_t *p, uint64_t v) {
    cbor_write_be32(p, (uint32_t)(v >> 32));
    cbor_write_be32(p + 4, (uint32_t)(v & 0xFFFFFFFFu));
}

/* ---- Buffer and status accessors ---- */

WASM_EXPORT uint32_t cbor_abi_version(void)       { return CBOR_ABI_VERSION; }
WASM_EXPORT uint8_t *cbor_in_buf_ptr(void)        { return g_in_buf; }
WASM_EXPORT uint32_t cbor_in_buf_size(void)       { return CBOR_IO_BUF_SIZE; }
WASM_EXPORT uint8_t *cbor_out_buf_ptr(void)       { return g_out_buf; }
WASM_EXPORT uint32_t cbor_out_buf_size(void)      { return CBOR_IO_BUF_SIZE; }
WASM_EXPORT uint8_t *cbor_scratch_ptr(void)       { return g_scratch; }
WASM_EXPORT uint32_t cbor_scratch_size(void)      { return CBOR_SCRATCH_SIZE; }
WASM_EXPORT int32_t  cbor_last_error(void)        { return g_last_error; }
WASM_EXPORT uint32_t cbor_last_error_offset(void) { return g_last_error_offset; }
WASM_EXPORT uint32_t cbor_last_len(void)          { return g_last_len; }

/* ---- Strict RFC 3629 UTF-8 validator ---- */

WASM_EXPORT int32_t cbor_validate_utf8(const uint8_t *data, uint32_t len) {
    uint32_t i = 0u;
    if (data == NULL && len > 0u) {
        return CBOR_ERR_NULL;
    }
    while (i < len) {
        uint8_t b0 = data[i];
        if (b0 < 0x80u) {
            i += 1u;
        } else if (b0 >= 0xC2u && b0 <= 0xDFu) {
            if (len - i < 2u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            if ((data[i + 1u] & 0xC0u) != 0x80u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            i += 2u;
        } else if (b0 >= 0xE0u && b0 <= 0xEFu) {
            uint8_t b1, b2;
            if (len - i < 3u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            b1 = data[i + 1u];
            b2 = data[i + 2u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            if (b0 == 0xE0u && b1 < 0xA0u) {
                return CBOR_ERR_INVALID_UTF8; /* overlong */
            }
            if (b0 == 0xEDu && b1 >= 0xA0u) {
                return CBOR_ERR_INVALID_UTF8; /* UTF-16 surrogate */
            }
            i += 3u;
        } else if (b0 >= 0xF0u && b0 <= 0xF4u) {
            uint8_t b1, b2, b3;
            if (len - i < 4u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            b1 = data[i + 1u];
            b2 = data[i + 2u];
            b3 = data[i + 3u];
            if ((b1 & 0xC0u) != 0x80u ||
                (b2 & 0xC0u) != 0x80u ||
                (b3 & 0xC0u) != 0x80u) {
                return CBOR_ERR_INVALID_UTF8;
            }
            if (b0 == 0xF0u && b1 < 0x90u) {
                return CBOR_ERR_INVALID_UTF8; /* overlong */
            }
            if (b0 == 0xF4u && b1 > 0x8Fu) {
                return CBOR_ERR_INVALID_UTF8; /* > U+10FFFF */
            }
            i += 4u;
        } else {
            return CBOR_ERR_INVALID_UTF8;
        }
    }
    return CBOR_OK;
}

/* ---- IEEE 754 binary16 / binary32 / binary64 pure-integer helpers ---- */

static uint64_t cbor_half_to_double_u64(uint16_t h) {
    uint64_t sign = (uint64_t)((h >> 15) & 1u) << 63;
    uint32_t exp  = (uint32_t)((h >> 10) & 0x1Fu);
    uint64_t mant = (uint64_t)(h & 0x03FFu);

    if (exp == 0u) {
        if (mant == 0u) {
            return sign; /* +/- 0.0 */
        }
        /* Subnormal half -> normal double */
        int32_t e = -14;
        while ((mant & 0x0400u) == 0u) {
            mant <<= 1;
            e--;
        }
        mant &= 0x03FFu;
        return sign | ((uint64_t)(uint32_t)(e + 1023) << 52) | (mant << 42);
    }
    if (exp == 0x1Fu) {
        if (mant == 0u) {
            return sign | 0x7FF0000000000000ULL; /* +/- Inf */
        }
        /* Quiet NaN preserving payload bits in upper mantissa */
        return sign | 0x7FF8000000000000ULL | (mant << 42);
    }
    return sign | ((uint64_t)(exp - 15u + 1023u) << 52) | (mant << 42);
}

static uint64_t cbor_float_to_double_u64(uint32_t f) {
    uint64_t sign = (uint64_t)((f >> 31) & 1u) << 63;
    uint32_t exp  = (f >> 23) & 0xFFu;
    uint64_t mant = (uint64_t)(f & 0x007FFFFFu);

    if (exp == 0u) {
        if (mant == 0u) {
            return sign; /* +/- 0.0 */
        }
        /* Subnormal float -> normal double */
        int32_t e = -126;
        while ((mant & 0x00800000u) == 0u) {
            mant <<= 1;
            e--;
        }
        mant &= 0x007FFFFFu;
        return sign | ((uint64_t)(uint32_t)(e + 1023) << 52) | (mant << 29);
    }
    if (exp == 0xFFu) {
        if (mant == 0u) {
            return sign | 0x7FF0000000000000ULL; /* +/- Inf */
        }
        return sign | 0x7FF8000000000000ULL | (mant << 29);
    }
    return sign | ((uint64_t)(exp - 127u + 1023u) << 52) | (mant << 29);
}

static uint32_t cbor_double_is_nan_u64(uint64_t d) {
    uint32_t exp = (uint32_t)((d >> 52) & 0x7FFu);
    uint64_t mant = d & 0x000FFFFFFFFFFFFFULL;
    return (exp == 0x7FFu && mant != 0u) ? 1u : 0u;
}

/* Returns 1 if double bits representable EXACTLY as IEEE 754 binary16. */
static uint32_t cbor_double_exact_half(uint64_t d, uint16_t *out_h) {
    uint16_t sign = (uint16_t)((d >> 63) & 1u) << 15;
    uint32_t exp  = (uint32_t)((d >> 52) & 0x7FFu);
    uint64_t mant = d & 0x000FFFFFFFFFFFFFULL;

    if (exp == 0x7FFu) {
        if (mant == 0u) {
            *out_h = (uint16_t)(sign | 0x7C00u);
            return 1u;
        }
        return 0u; /* NaN handled separately (canonical 0x7E00) */
    }
    if (exp == 0u) {
        if (mant == 0u) {
            *out_h = sign; /* preserves -0.0 */
            return 1u;
        }
        return 0u; /* double subnormal is far smaller than half subnormal */
    }

    int32_t e = (int32_t)exp - 1023;
    if (e >= -14 && e <= 15) {
        uint64_t mask = (1ULL << 42) - 1ULL;
        if ((mant & mask) == 0u) {
            *out_h = (uint16_t)(sign | (uint16_t)((uint32_t)(e + 15) << 10) |
                                (uint16_t)(mant >> 42));
            return 1u;
        }
        return 0u;
    }
    if (e >= -24 && e <= -15) {
        uint32_t rshift = (uint32_t)(28 - e); /* 43..52 */
        uint64_t mask = (1ULL << rshift) - 1ULL;
        if ((mant & mask) == 0u) {
            uint64_t sub = (1ULL << (52u - rshift)) | (mant >> rshift);
            *out_h = (uint16_t)(sign | (uint16_t)sub);
            return 1u;
        }
        return 0u;
    }
    return 0u;
}

/* Returns 1 if double bits representable EXACTLY as IEEE 754 binary32. */
static uint32_t cbor_double_exact_float(uint64_t d, uint32_t *out_f) {
    uint32_t sign = (uint32_t)((d >> 63) & 1u) << 31;
    uint32_t exp  = (uint32_t)((d >> 52) & 0x7FFu);
    uint64_t mant = d & 0x000FFFFFFFFFFFFFULL;

    if (exp == 0x7FFu) {
        if (mant == 0u) {
            *out_f = sign | 0x7F800000u;
            return 1u;
        }
        return 0u;
    }
    if (exp == 0u) {
        if (mant == 0u) {
            *out_f = sign;
            return 1u;
        }
        return 0u;
    }

    int32_t e = (int32_t)exp - 1023;
    if (e >= -126 && e <= 127) {
        uint64_t mask = (1ULL << 29) - 1ULL;
        if ((mant & mask) == 0u) {
            *out_f = sign | ((uint32_t)(e + 127) << 23) | (uint32_t)(mant >> 29);
            return 1u;
        }
        return 0u;
    }
    if (e >= -149 && e <= -127) {
        uint32_t rshift = (uint32_t)(-97 - e); /* 30..52 */
        uint64_t mask = (1ULL << rshift) - 1ULL;
        if ((mant & mask) == 0u) {
            uint64_t sub = (1ULL << (52u - rshift)) | (mant >> rshift);
            *out_f = sign | (uint32_t)sub;
            return 1u;
        }
        return 0u;
    }
    return 0u;
}

WASM_EXPORT void cbor_half_to_double_bits(uint16_t h, uint32_t *out_hi, uint32_t *out_lo) {
    uint64_t d = cbor_half_to_double_u64(h);
    if (out_hi != NULL) { *out_hi = (uint32_t)(d >> 32); }
    if (out_lo != NULL) { *out_lo = (uint32_t)(d & 0xFFFFFFFFu); }
}

WASM_EXPORT void cbor_float_to_double_bits(uint32_t f, uint32_t *out_hi, uint32_t *out_lo) {
    uint64_t d = cbor_float_to_double_u64(f);
    if (out_hi != NULL) { *out_hi = (uint32_t)(d >> 32); }
    if (out_lo != NULL) { *out_lo = (uint32_t)(d & 0xFFFFFFFFu); }
}

WASM_EXPORT uint32_t cbor_double_to_half_bits(uint32_t hi, uint32_t lo, uint16_t *out_h) {
    uint64_t d = ((uint64_t)hi << 32) | (uint64_t)lo;
    uint16_t h = 0u;
    if (cbor_double_is_nan_u64(d)) {
        if (out_h != NULL) { *out_h = CBOR_CANON_NAN_F16; }
        return 1u;
    }
    if (cbor_double_exact_half(d, &h)) {
        if (out_h != NULL) { *out_h = h; }
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t cbor_double_to_float_bits(uint32_t hi, uint32_t lo, uint32_t *out_f) {
    uint64_t d = ((uint64_t)hi << 32) | (uint64_t)lo;
    uint32_t f = 0u;
    if (cbor_double_exact_float(d, &f)) {
        if (out_f != NULL) { *out_f = f; }
        return 1u;
    }
    return 0u;
}

/* ---- Canonical map key comparison ---- */

WASM_EXPORT int32_t cbor_key_cmp_rfc8949(
    const uint8_t *a, uint32_t a_len,
    const uint8_t *b, uint32_t b_len
) {
    uint32_t min_len = (a_len < b_len) ? a_len : b_len;
    int32_t c = cbor_memcmp(a, b, min_len);
    if (c != 0) {
        return c;
    }
    if (a_len < b_len) { return -1; }
    if (a_len > b_len) { return 1; }
    return 0;
}

WASM_EXPORT int32_t cbor_key_cmp_ctap2(
    const uint8_t *a, uint32_t a_len,
    const uint8_t *b, uint32_t b_len
) {
    if (a_len < b_len) { return -1; }
    if (a_len > b_len) { return 1; }
    return cbor_memcmp(a, b, a_len);
}

/* ---- Low-level head encode / decode ---- */

static int32_t cbor_encode_head_u64(
    uint8_t *buf, uint32_t cap, uint32_t off, uint8_t major, uint64_t arg
) {
    if (buf == NULL) {
        return cbor_set_err(CBOR_ERR_NULL, off);
    }
    if (off > cap) {
        return cbor_set_err(CBOR_ERR_OVERFLOW, off);
    }
    uint32_t rem = cap - off;
    uint8_t mt = (uint8_t)((major & 0x07u) << 5);
    if (arg < 24u) {
        if (rem < 1u) { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
        buf[off] = (uint8_t)(mt | (uint8_t)arg);
        g_last_error = CBOR_OK;
        g_last_len = 1u;
        return (int32_t)(off + 1u);
    }
    if (arg <= 0xFFu) {
        if (rem < 2u) { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
        buf[off] = (uint8_t)(mt | CBOR_AI_1BYTE);
        buf[off + 1u] = (uint8_t)arg;
        g_last_error = CBOR_OK;
        g_last_len = 2u;
        return (int32_t)(off + 2u);
    }
    if (arg <= 0xFFFFu) {
        if (rem < 3u) { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
        buf[off] = (uint8_t)(mt | CBOR_AI_2BYTE);
        cbor_write_be16(buf + off + 1u, (uint16_t)arg);
        g_last_error = CBOR_OK;
        g_last_len = 3u;
        return (int32_t)(off + 3u);
    }
    if (arg <= 0xFFFFFFFFu) {
        if (rem < 5u) { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
        buf[off] = (uint8_t)(mt | CBOR_AI_4BYTE);
        cbor_write_be32(buf + off + 1u, (uint32_t)arg);
        g_last_error = CBOR_OK;
        g_last_len = 5u;
        return (int32_t)(off + 5u);
    }
    if (rem < 9u) { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = (uint8_t)(mt | CBOR_AI_8BYTE);
    cbor_write_be64(buf + off + 1u, arg);
    g_last_error = CBOR_OK;
    g_last_len = 9u;
    return (int32_t)(off + 9u);
}

static int32_t cbor_read_head_internal(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint8_t *out_major, uint8_t *out_ai, uint64_t *out_arg, uint32_t *out_next
) {
    if (buf == NULL) {
        return cbor_set_err(CBOR_ERR_NULL, off);
    }
    if (off >= len) {
        return cbor_set_err(CBOR_ERR_TRUNCATED, off);
    }
    uint8_t ib = buf[off];
    uint8_t major = (uint8_t)(ib >> 5);
    uint8_t ai = (uint8_t)(ib & 0x1Fu);
    uint32_t rem = len - off;
    uint64_t arg = 0u;
    uint32_t hdr_len = 1u;

    if (ai < 24u) {
        arg = ai;
        hdr_len = 1u;
    } else if (ai == CBOR_AI_1BYTE) {
        if (rem < 2u) { return cbor_set_err(CBOR_ERR_TRUNCATED, off); }
        arg = buf[off + 1u];
        hdr_len = 2u;
        if (major != CBOR_MAJOR_SIMPLE && (flags & CBOR_FLAG_SHORTEST_INT) != 0u && arg < 24u) {
            return cbor_set_err(CBOR_ERR_NON_CANONICAL, off);
        }
    } else if (ai == CBOR_AI_2BYTE) {
        if (rem < 3u) { return cbor_set_err(CBOR_ERR_TRUNCATED, off); }
        arg = cbor_read_be16(buf + off + 1u);
        hdr_len = 3u;
        if (major != CBOR_MAJOR_SIMPLE && (flags & CBOR_FLAG_SHORTEST_INT) != 0u && arg <= 0xFFu) {
            return cbor_set_err(CBOR_ERR_NON_CANONICAL, off);
        }
    } else if (ai == CBOR_AI_4BYTE) {
        if (rem < 5u) { return cbor_set_err(CBOR_ERR_TRUNCATED, off); }
        arg = cbor_read_be32(buf + off + 1u);
        hdr_len = 5u;
        if (major != CBOR_MAJOR_SIMPLE && (flags & CBOR_FLAG_SHORTEST_INT) != 0u && arg <= 0xFFFFu) {
            return cbor_set_err(CBOR_ERR_NON_CANONICAL, off);
        }
    } else if (ai == CBOR_AI_8BYTE) {
        if (rem < 9u) { return cbor_set_err(CBOR_ERR_TRUNCATED, off); }
        arg = cbor_read_be64(buf + off + 1u);
        hdr_len = 9u;
        if (major != CBOR_MAJOR_SIMPLE && (flags & CBOR_FLAG_SHORTEST_INT) != 0u && arg <= 0xFFFFFFFFu) {
            return cbor_set_err(CBOR_ERR_NON_CANONICAL, off);
        }
    } else if (ai == CBOR_AI_INDEF) {
        if (major == CBOR_MAJOR_UINT || major == CBOR_MAJOR_NINT || major == CBOR_MAJOR_TAG) {
            return cbor_set_err(CBOR_ERR_INVALID_AI, off);
        }
        arg = 0u;
        hdr_len = 1u;
    } else {
        /* 28, 29, 30 are always malformed in RFC 8949 */
        return cbor_set_err(CBOR_ERR_INVALID_AI, off);
    }

    if (out_major != NULL) { *out_major = major; }
    if (out_ai != NULL)    { *out_ai = ai; }
    if (out_arg != NULL)   { *out_arg = arg; }
    if (out_next != NULL)  { *out_next = off + hdr_len; }
    return CBOR_OK;
}

/* ---- Encoder API ---- */

WASM_EXPORT int32_t cbor_encode_uint(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t val
) {
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_UINT, (uint64_t)val);
}

WASM_EXPORT int32_t cbor_encode_uint64_parts(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t hi, uint32_t lo
) {
    uint64_t val = ((uint64_t)hi << 32) | (uint64_t)lo;
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_UINT, val);
}

WASM_EXPORT int32_t cbor_encode_nint_mag_parts(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t hi, uint32_t lo
) {
    uint64_t mag = ((uint64_t)hi << 32) | (uint64_t)lo;
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_NINT, mag);
}

WASM_EXPORT int32_t cbor_encode_int(
    uint8_t *buf, uint32_t cap, uint32_t off, int32_t val
) {
    if (val >= 0) {
        return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_UINT, (uint64_t)(uint32_t)val);
    }
    /* Avoid UB on INT32_MIN: -1 - val = (uint32_t)(-(val + 1)) */
    uint64_t mag = (uint64_t)(uint32_t)(-(val + 1));
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_NINT, mag);
}

WASM_EXPORT int32_t cbor_encode_bstr_header(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t data_len
) {
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_BSTR, (uint64_t)data_len);
}

WASM_EXPORT int32_t cbor_encode_bstr(
    uint8_t *buf, uint32_t cap, uint32_t off, const uint8_t *data, uint32_t data_len
) {
    if (data == NULL && data_len > 0u) {
        return cbor_set_err(CBOR_ERR_NULL, off);
    }
    int32_t next = cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_BSTR, (uint64_t)data_len);
    if (next < 0) {
        return next;
    }
    uint32_t u = (uint32_t)next;
    if (data_len > cap - u) {
        return cbor_set_err(CBOR_ERR_OVERFLOW, off);
    }
    if (data_len > 0u) {
        cbor_memcpy(buf + u, data, data_len);
    }
    g_last_error = CBOR_OK;
    g_last_len = (u - off) + data_len;
    return (int32_t)(u + data_len);
}

WASM_EXPORT int32_t cbor_encode_bstr_indef_start(
    uint8_t *buf, uint32_t cap, uint32_t off
) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off >= cap)  { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = 0x5Fu;
    g_last_error = CBOR_OK;
    g_last_len = 1u;
    return (int32_t)(off + 1u);
}

WASM_EXPORT int32_t cbor_encode_tstr_header(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t data_len
) {
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_TSTR, (uint64_t)data_len);
}

WASM_EXPORT int32_t cbor_encode_tstr(
    uint8_t *buf, uint32_t cap, uint32_t off,
    const uint8_t *data, uint32_t data_len, uint32_t check_utf8
) {
    if (data == NULL && data_len > 0u) {
        return cbor_set_err(CBOR_ERR_NULL, off);
    }
    if (check_utf8 != 0u && cbor_validate_utf8(data, data_len) != CBOR_OK) {
        return cbor_set_err(CBOR_ERR_INVALID_UTF8, off);
    }
    int32_t next = cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_TSTR, (uint64_t)data_len);
    if (next < 0) {
        return next;
    }
    uint32_t u = (uint32_t)next;
    if (data_len > cap - u) {
        return cbor_set_err(CBOR_ERR_OVERFLOW, off);
    }
    if (data_len > 0u) {
        cbor_memcpy(buf + u, data, data_len);
    }
    g_last_error = CBOR_OK;
    g_last_len = (u - off) + data_len;
    return (int32_t)(u + data_len);
}

WASM_EXPORT int32_t cbor_encode_tstr_indef_start(
    uint8_t *buf, uint32_t cap, uint32_t off
) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off >= cap)  { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = 0x7Fu;
    g_last_error = CBOR_OK;
    g_last_len = 1u;
    return (int32_t)(off + 1u);
}

WASM_EXPORT int32_t cbor_encode_array_header(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t count
) {
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_ARRAY, (uint64_t)count);
}

WASM_EXPORT int32_t cbor_encode_array_indef_start(
    uint8_t *buf, uint32_t cap, uint32_t off
) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off >= cap)  { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = 0x9Fu;
    g_last_error = CBOR_OK;
    g_last_len = 1u;
    return (int32_t)(off + 1u);
}

WASM_EXPORT int32_t cbor_encode_map_header(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t count
) {
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_MAP, (uint64_t)count);
}

WASM_EXPORT int32_t cbor_encode_map_indef_start(
    uint8_t *buf, uint32_t cap, uint32_t off
) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off >= cap)  { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = 0xBFu;
    g_last_error = CBOR_OK;
    g_last_len = 1u;
    return (int32_t)(off + 1u);
}

WASM_EXPORT int32_t cbor_encode_tag_parts(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t hi, uint32_t lo
) {
    uint64_t tag = ((uint64_t)hi << 32) | (uint64_t)lo;
    return cbor_encode_head_u64(buf, cap, off, CBOR_MAJOR_TAG, tag);
}

WASM_EXPORT int32_t cbor_encode_simple(
    uint8_t *buf, uint32_t cap, uint32_t off, uint8_t val
) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off >= cap)  { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    if (val >= 24u && val <= 31u) {
        return cbor_set_err(CBOR_ERR_INVALID_SIMPLE, off);
    }
    if (val < 24u) {
        buf[off] = (uint8_t)(0xE0u | val);
        g_last_error = CBOR_OK;
        g_last_len = 1u;
        return (int32_t)(off + 1u);
    }
    if (cap - off < 2u) {
        return cbor_set_err(CBOR_ERR_OVERFLOW, off);
    }
    buf[off] = 0xF8u;
    buf[off + 1u] = val;
    g_last_error = CBOR_OK;
    g_last_len = 2u;
    return (int32_t)(off + 2u);
}

WASM_EXPORT int32_t cbor_encode_bool(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t val
) {
    return cbor_encode_simple(buf, cap, off, val ? CBOR_SIMPLE_TRUE : CBOR_SIMPLE_FALSE);
}

WASM_EXPORT int32_t cbor_encode_null(uint8_t *buf, uint32_t cap, uint32_t off) {
    return cbor_encode_simple(buf, cap, off, CBOR_SIMPLE_NULL);
}

WASM_EXPORT int32_t cbor_encode_undefined(uint8_t *buf, uint32_t cap, uint32_t off) {
    return cbor_encode_simple(buf, cap, off, CBOR_SIMPLE_UNDEFINED);
}

WASM_EXPORT int32_t cbor_encode_break(uint8_t *buf, uint32_t cap, uint32_t off) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off >= cap)  { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = CBOR_BREAK_BYTE;
    g_last_error = CBOR_OK;
    g_last_len = 1u;
    return (int32_t)(off + 1u);
}

WASM_EXPORT int32_t cbor_encode_float16_bits(
    uint8_t *buf, uint32_t cap, uint32_t off, uint16_t bits
) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off > cap || cap - off < 3u) { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = 0xF9u;
    cbor_write_be16(buf + off + 1u, bits);
    g_last_error = CBOR_OK;
    g_last_len = 3u;
    return (int32_t)(off + 3u);
}

WASM_EXPORT int32_t cbor_encode_float32_bits(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t bits
) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off > cap || cap - off < 5u) { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = 0xFAu;
    cbor_write_be32(buf + off + 1u, bits);
    g_last_error = CBOR_OK;
    g_last_len = 5u;
    return (int32_t)(off + 5u);
}

WASM_EXPORT int32_t cbor_encode_float64_bits(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t hi, uint32_t lo
) {
    uint64_t d = ((uint64_t)hi << 32) | (uint64_t)lo;
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off > cap || cap - off < 9u) { return cbor_set_err(CBOR_ERR_OVERFLOW, off); }
    buf[off] = 0xFBu;
    cbor_write_be64(buf + off + 1u, d);
    g_last_error = CBOR_OK;
    g_last_len = 9u;
    return (int32_t)(off + 9u);
}

WASM_EXPORT int32_t cbor_encode_float_preferred(
    uint8_t *buf, uint32_t cap, uint32_t off, uint32_t hi, uint32_t lo
) {
    uint64_t d = ((uint64_t)hi << 32) | (uint64_t)lo;
    uint16_t h = 0u;
    uint32_t f = 0u;

    if (cbor_double_is_nan_u64(d)) {
        return cbor_encode_float16_bits(buf, cap, off, CBOR_CANON_NAN_F16);
    }
    if (cbor_double_exact_half(d, &h)) {
        return cbor_encode_float16_bits(buf, cap, off, h);
    }
    if (cbor_double_exact_float(d, &f)) {
        return cbor_encode_float32_bits(buf, cap, off, f);
    }
    return cbor_encode_float64_bits(buf, cap, off, hi, lo);
}

WASM_EXPORT int32_t cbor_encode_double_preferred(
    uint8_t *buf, uint32_t cap, uint32_t off, double val
) {
    union {
        double   d;
        uint64_t u;
    } conv;
    conv.d = val;
    return cbor_encode_float_preferred(
        buf, cap, off, (uint32_t)(conv.u >> 32), (uint32_t)(conv.u & 0xFFFFFFFFu)
    );
}

/* ---- Iterative validator (zero recursion, static frame stack) ---- */

static int32_t cbor_check_map_key(
    const uint8_t *buf, cbor_frame_t *fr, uint32_t key_off, uint32_t key_len,
    uint32_t flags
) {
    if (fr->has_prev_key != 0u) {
        if ((flags & CBOR_FLAG_SORT_RFC8949) != 0u) {
            int32_t c = cbor_key_cmp_rfc8949(
                buf + fr->prev_key_off, fr->prev_key_len,
                buf + key_off, key_len
            );
            if (c == 0) {
                return cbor_set_err(CBOR_ERR_DUPLICATE_KEY, key_off);
            }
            if (c > 0) {
                return cbor_set_err(CBOR_ERR_KEY_ORDER, key_off);
            }
        } else if ((flags & CBOR_FLAG_SORT_CTAP2) != 0u) {
            int32_t c = cbor_key_cmp_ctap2(
                buf + fr->prev_key_off, fr->prev_key_len,
                buf + key_off, key_len
            );
            if (c == 0) {
                return cbor_set_err(CBOR_ERR_DUPLICATE_KEY, key_off);
            }
            if (c > 0) {
                return cbor_set_err(CBOR_ERR_KEY_ORDER, key_off);
            }
        }
    }

    /* Unsorted duplicate key check (only needed when neither sort flag is active) */
    if ((flags & CBOR_FLAG_NO_DUPLICATE_KEYS) != 0u &&
        (flags & (CBOR_FLAG_SORT_RFC8949 | CBOR_FLAG_SORT_CTAP2)) == 0u) {
        uint32_t i;
        if (fr->key_span_base + fr->key_count < CBOR_MAX_MAP_KEYS_TRACKED) {
            for (i = 0u; i < fr->key_count; i++) {
                const cbor_span_t *sp = &g_key_spans[fr->key_span_base + i];
                if (sp->len == key_len &&
                    cbor_memcmp(buf + sp->off, buf + key_off, key_len) == 0) {
                    return cbor_set_err(CBOR_ERR_DUPLICATE_KEY, key_off);
                }
            }
            g_key_spans[fr->key_span_base + fr->key_count].off = key_off;
            g_key_spans[fr->key_span_base + fr->key_count].len = key_len;
        }
    }

    fr->prev_key_off = key_off;
    fr->prev_key_len = key_len;
    fr->has_prev_key = 1u;
    fr->key_count += 1u;
    return CBOR_OK;
}

static int32_t cbor_validate_indef_string(
    const uint8_t *buf, uint32_t len, uint32_t start_off, uint8_t expected_major,
    uint32_t flags, uint32_t *out_next
) {
    uint32_t pos = start_off;
    for (;;) {
        if (pos >= len) {
            return cbor_set_err(CBOR_ERR_TRUNCATED, pos);
        }
        if (buf[pos] == CBOR_BREAK_BYTE) {
            *out_next = pos + 1u;
            return CBOR_OK;
        }
        uint8_t cm = 0u, cai = 0u;
        uint64_t clen = 0u;
        uint32_t cnext = 0u;
        int32_t rc = cbor_read_head_internal(buf, len, pos, flags, &cm, &cai, &clen, &cnext);
        if (rc != CBOR_OK) {
            return rc;
        }
        if (cm != expected_major || cai == CBOR_AI_INDEF) {
            return cbor_set_err(CBOR_ERR_INVALID_CHUNK, pos);
        }
        if (clen > (uint64_t)(len - cnext)) {
            return cbor_set_err(CBOR_ERR_TRUNCATED, pos);
        }
        if (expected_major == CBOR_MAJOR_TSTR && (flags & CBOR_FLAG_CHECK_UTF8) != 0u) {
            if (cbor_validate_utf8(buf + cnext, (uint32_t)clen) != CBOR_OK) {
                return cbor_set_err(CBOR_ERR_INVALID_UTF8, cnext);
            }
        }
        pos = cnext + (uint32_t)clen;
    }
}

WASM_EXPORT int32_t cbor_validate_item(
    const uint8_t *buf, uint32_t len, uint32_t start_off,
    uint32_t flags, uint32_t max_depth, uint32_t *out_next
) {
    uint32_t limit = cbor_clamp_depth(max_depth);
    uint32_t pos = start_off;
    uint32_t sp = 0u;
    uint32_t span_top = 0u;

    if (buf == NULL) {
        return cbor_set_err(CBOR_ERR_NULL, start_off);
    }
    if (start_off >= len) {
        return cbor_set_err(CBOR_ERR_TRUNCATED, start_off);
    }

    for (;;) {
        /* If inside a map and expecting a key, check for break or record key start */
        if (sp > 0u) {
            cbor_frame_t *top = &g_frames[sp - 1u];
            if (top->is_indef != 0u) {
                if (pos >= len) {
                    return cbor_set_err(CBOR_ERR_TRUNCATED, pos);
                }
                if (buf[pos] == CBOR_BREAK_BYTE) {
                    if (top->kind == 1u && top->expect_val != 0u) {
                        /* Odd number of items in indefinite-length map */
                        return cbor_set_err(CBOR_ERR_UNEXPECTED_BREAK, pos);
                    }
                    pos += 1u;
                    if (top->kind == 1u) {
                        span_top = top->key_span_base;
                    }
                    sp -= 1u;
                    goto item_completed;
                }
            }
            if (top->kind == 1u && top->expect_val == 0u) {
                top->curr_key_off = pos;
                top->curr_key_valid = 1u;
            }
        }

        uint8_t major = 0u, ai = 0u;
        uint64_t arg = 0u;
        uint32_t next = 0u;
        int32_t rc = cbor_read_head_internal(buf, len, pos, flags, &major, &ai, &arg, &next);
        if (rc != CBOR_OK) {
            return rc;
        }

        if (major == CBOR_MAJOR_UINT || major == CBOR_MAJOR_NINT) {
            pos = next;
            goto item_completed;
        }

        if (major == CBOR_MAJOR_BSTR || major == CBOR_MAJOR_TSTR) {
            if (ai == CBOR_AI_INDEF) {
                if ((flags & CBOR_FLAG_NO_INDEF) != 0u) {
                    return cbor_set_err(CBOR_ERR_INDEF_DISALLOWED, pos);
                }
                rc = cbor_validate_indef_string(buf, len, next, major, flags, &pos);
                if (rc != CBOR_OK) {
                    return rc;
                }
            } else {
                if (arg > (uint64_t)(len - next)) {
                    return cbor_set_err(CBOR_ERR_TRUNCATED, pos);
                }
                if (major == CBOR_MAJOR_TSTR && (flags & CBOR_FLAG_CHECK_UTF8) != 0u) {
                    if (cbor_validate_utf8(buf + next, (uint32_t)arg) != CBOR_OK) {
                        return cbor_set_err(CBOR_ERR_INVALID_UTF8, next);
                    }
                }
                pos = next + (uint32_t)arg;
            }
            goto item_completed;
        }

        if (major == CBOR_MAJOR_ARRAY) {
            if (sp >= limit) {
                return cbor_set_err(CBOR_ERR_DEPTH_EXCEEDED, pos);
            }
            if (ai == CBOR_AI_INDEF) {
                if ((flags & CBOR_FLAG_NO_INDEF) != 0u) {
                    return cbor_set_err(CBOR_ERR_INDEF_DISALLOWED, pos);
                }
                g_frames[sp].kind = 0u;
                g_frames[sp].is_indef = 1u;
                g_frames[sp].remaining = 0u;
                g_frames[sp].expect_val = 0u;
                g_frames[sp].has_prev_key = 0u;
                g_frames[sp].curr_key_valid = 0u;
                g_frames[sp].key_span_base = span_top;
                g_frames[sp].key_count = 0u;
                sp += 1u;
                pos = next;
                continue;
            }
            if (arg == 0u) {
                pos = next;
                goto item_completed;
            }
            if (arg > (uint64_t)(len - next)) {
                /* Cannot possibly fit arg items in remaining bytes */
                return cbor_set_err(CBOR_ERR_TRUNCATED, pos);
            }
            g_frames[sp].kind = 0u;
            g_frames[sp].is_indef = 0u;
            g_frames[sp].remaining = (uint32_t)arg;
            g_frames[sp].expect_val = 0u;
            g_frames[sp].has_prev_key = 0u;
            g_frames[sp].curr_key_valid = 0u;
            g_frames[sp].key_span_base = span_top;
            g_frames[sp].key_count = 0u;
            sp += 1u;
            pos = next;
            continue;
        }

        if (major == CBOR_MAJOR_MAP) {
            if (sp >= limit) {
                return cbor_set_err(CBOR_ERR_DEPTH_EXCEEDED, pos);
            }
            if (ai == CBOR_AI_INDEF) {
                if ((flags & CBOR_FLAG_NO_INDEF) != 0u) {
                    return cbor_set_err(CBOR_ERR_INDEF_DISALLOWED, pos);
                }
                g_frames[sp].kind = 1u;
                g_frames[sp].is_indef = 1u;
                g_frames[sp].remaining = 0u;
                g_frames[sp].expect_val = 0u;
                g_frames[sp].map_body_start = next;
                g_frames[sp].prev_key_off = 0u;
                g_frames[sp].prev_key_len = 0u;
                g_frames[sp].has_prev_key = 0u;
                g_frames[sp].curr_key_off = 0u;
                g_frames[sp].curr_key_valid = 0u;
                g_frames[sp].key_span_base = span_top;
                g_frames[sp].key_count = 0u;
                sp += 1u;
                pos = next;
                continue;
            }
            if (arg == 0u) {
                pos = next;
                goto item_completed;
            }
            if (arg > (uint64_t)((len - next) / 2u)) {
                return cbor_set_err(CBOR_ERR_TRUNCATED, pos);
            }
            g_frames[sp].kind = 1u;
            g_frames[sp].is_indef = 0u;
            g_frames[sp].remaining = (uint32_t)(arg * 2u);
            g_frames[sp].expect_val = 0u;
            g_frames[sp].map_body_start = next;
            g_frames[sp].prev_key_off = 0u;
            g_frames[sp].prev_key_len = 0u;
            g_frames[sp].has_prev_key = 0u;
            g_frames[sp].curr_key_off = 0u;
            g_frames[sp].curr_key_valid = 0u;
            g_frames[sp].key_span_base = span_top;
            g_frames[sp].key_count = 0u;
            sp += 1u;
            pos = next;
            continue;
        }

        if (major == CBOR_MAJOR_TAG) {
            if (sp >= limit) {
                return cbor_set_err(CBOR_ERR_DEPTH_EXCEEDED, pos);
            }
            g_frames[sp].kind = 2u;
            g_frames[sp].is_indef = 0u;
            g_frames[sp].remaining = 1u;
            g_frames[sp].expect_val = 0u;
            g_frames[sp].has_prev_key = 0u;
            g_frames[sp].curr_key_valid = 0u;
            g_frames[sp].key_span_base = span_top;
            g_frames[sp].key_count = 0u;
            sp += 1u;
            pos = next;
            continue;
        }

        /* Major type 7: simple values and floats */
        if (ai == CBOR_AI_INDEF) {
            return cbor_set_err(CBOR_ERR_UNEXPECTED_BREAK, pos);
        }
        if (ai == CBOR_AI_1BYTE) {
            if (arg < 32u) {
                return cbor_set_err(CBOR_ERR_INVALID_SIMPLE, pos);
            }
        } else if (ai == CBOR_AI_2BYTE) {
            uint16_t h = (uint16_t)arg;
            if ((flags & CBOR_FLAG_PREFERRED_FLOAT) != 0u) {
                uint64_t d = cbor_half_to_double_u64(h);
                if (cbor_double_is_nan_u64(d) && h != CBOR_CANON_NAN_F16) {
                    return cbor_set_err(CBOR_ERR_NON_PREF_FLOAT, pos);
                }
            }
        } else if (ai == CBOR_AI_4BYTE) {
            uint32_t f = (uint32_t)arg;
            if ((flags & CBOR_FLAG_PREFERRED_FLOAT) != 0u) {
                uint64_t d = cbor_float_to_double_u64(f);
                uint16_t h = 0u;
                if (cbor_double_is_nan_u64(d) || cbor_double_exact_half(d, &h)) {
                    return cbor_set_err(CBOR_ERR_NON_PREF_FLOAT, pos);
                }
            }
        } else if (ai == CBOR_AI_8BYTE) {
            uint64_t d = arg;
            if ((flags & CBOR_FLAG_PREFERRED_FLOAT) != 0u) {
                uint16_t h = 0u;
                uint32_t f = 0u;
                if (cbor_double_is_nan_u64(d) ||
                    cbor_double_exact_half(d, &h) ||
                    cbor_double_exact_float(d, &f)) {
                    return cbor_set_err(CBOR_ERR_NON_PREF_FLOAT, pos);
                }
            }
        }
        pos = next;

item_completed:
        while (sp > 0u) {
            cbor_frame_t *top = &g_frames[sp - 1u];
            if (top->kind == 1u) {
                if (top->curr_key_valid != 0u) {
                    uint32_t k_off = top->curr_key_off;
                    uint32_t k_len = pos - k_off;
                    top->curr_key_valid = 0u;
                    rc = cbor_check_map_key(buf, top, k_off, k_len, flags);
                    if (rc != CBOR_OK) {
                        return rc;
                    }
                    if ((flags & CBOR_FLAG_NO_DUPLICATE_KEYS) != 0u &&
                        (flags & (CBOR_FLAG_SORT_RFC8949 | CBOR_FLAG_SORT_CTAP2)) == 0u &&
                        span_top < CBOR_MAX_MAP_KEYS_TRACKED) {
                        span_top = top->key_span_base + top->key_count;
                    }
                    top->expect_val = 1u;
                } else {
                    top->expect_val = 0u;
                }
            }
            if (top->is_indef != 0u) {
                break; /* keep reading until 0xFF break */
            }
            top->remaining -= 1u;
            if (top->remaining > 0u) {
                break;
            }
            if (top->kind == 1u) {
                span_top = top->key_span_base;
            }
            sp -= 1u;
        }
        if (sp == 0u) {
            if (out_next != NULL) { *out_next = pos; }
            g_last_error = CBOR_OK;
            g_last_len = pos - start_off;
            return CBOR_OK;
        }
    }
}

WASM_EXPORT int32_t cbor_validate(
    const uint8_t *buf, uint32_t len, uint32_t flags, uint32_t max_depth
) {
    uint32_t next = 0u;
    int32_t rc = cbor_validate_item(buf, len, 0u, flags, max_depth, &next);
    if (rc != CBOR_OK) {
        return rc;
    }
    if (next != len) {
        return cbor_set_err(CBOR_ERR_TRAILING_BYTES, next);
    }
    return CBOR_OK;
}

WASM_EXPORT int32_t cbor_validate_deterministic(
    const uint8_t *buf, uint32_t len, uint32_t max_depth
) {
    return cbor_validate(buf, len, CBOR_FLAG_DETERMINISTIC, max_depth);
}

WASM_EXPORT int32_t cbor_validate_ctap2(
    const uint8_t *buf, uint32_t len, uint32_t max_depth
) {
    return cbor_validate(buf, len, CBOR_FLAG_CTAP2_CANONICAL, max_depth);
}

/* ---- Streaming cursor / skip / peek ---- */

WASM_EXPORT int32_t cbor_skip_item(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags, uint32_t max_depth
) {
    uint32_t next = 0u;
    int32_t rc = cbor_validate_item(buf, len, off, flags, max_depth, &next);
    if (rc != CBOR_OK) {
        return rc;
    }
    return (int32_t)next;
}

WASM_EXPORT int32_t cbor_peek_type(const uint8_t *buf, uint32_t len, uint32_t off) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off >= len)  { return cbor_set_err(CBOR_ERR_TRUNCATED, off); }
    return (int32_t)(buf[off] >> 5);
}

WASM_EXPORT int32_t cbor_peek_ai(const uint8_t *buf, uint32_t len, uint32_t off) {
    if (buf == NULL) { return cbor_set_err(CBOR_ERR_NULL, off); }
    if (off >= len)  { return cbor_set_err(CBOR_ERR_TRUNCATED, off); }
    return (int32_t)(buf[off] & 0x1Fu);
}

WASM_EXPORT int32_t cbor_is_null(const uint8_t *buf, uint32_t len, uint32_t off) {
    if (buf == NULL || off >= len) { return 0; }
    return (buf[off] == 0xF6u) ? 1 : 0;
}

WASM_EXPORT int32_t cbor_is_undefined(const uint8_t *buf, uint32_t len, uint32_t off) {
    if (buf == NULL || off >= len) { return 0; }
    return (buf[off] == 0xF7u) ? 1 : 0;
}

WASM_EXPORT int32_t cbor_is_break(const uint8_t *buf, uint32_t len, uint32_t off) {
    if (buf == NULL || off >= len) { return 0; }
    return (buf[off] == CBOR_BREAK_BYTE) ? 1 : 0;
}

WASM_EXPORT int32_t cbor_decode_header(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint8_t *out_major, uint8_t *out_ai,
    uint32_t *out_hi, uint32_t *out_lo, uint32_t *out_next
) {
    uint64_t arg = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, out_major, out_ai, &arg, out_next);
    if (rc != CBOR_OK) {
        return rc;
    }
    if (out_hi != NULL) { *out_hi = (uint32_t)(arg >> 32); }
    if (out_lo != NULL) { *out_lo = (uint32_t)(arg & 0xFFFFFFFFu); }
    return CBOR_OK;
}

/* ---- Typed decoders ---- */

WASM_EXPORT int32_t cbor_decode_uint_parts(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint32_t *out_hi, uint32_t *out_lo, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t arg = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &arg, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != CBOR_MAJOR_UINT) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (out_hi != NULL)   { *out_hi = (uint32_t)(arg >> 32); }
    if (out_lo != NULL)   { *out_lo = (uint32_t)(arg & 0xFFFFFFFFu); }
    if (out_next != NULL) { *out_next = next; }
    return CBOR_OK;
}

WASM_EXPORT int32_t cbor_decode_nint_mag_parts(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint32_t *out_hi, uint32_t *out_lo, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t arg = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &arg, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != CBOR_MAJOR_NINT) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (out_hi != NULL)   { *out_hi = (uint32_t)(arg >> 32); }
    if (out_lo != NULL)   { *out_lo = (uint32_t)(arg & 0xFFFFFFFFu); }
    if (out_next != NULL) { *out_next = next; }
    return CBOR_OK;
}

WASM_EXPORT int32_t cbor_decode_int(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    int32_t *out_val, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t arg = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &arg, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major == CBOR_MAJOR_UINT) {
        if (arg > 0x7FFFFFFFu) {
            return cbor_set_err(CBOR_ERR_BAD_RANGE, off);
        }
        if (out_val != NULL) { *out_val = (int32_t)(uint32_t)arg; }
    } else if (major == CBOR_MAJOR_NINT) {
        if (arg > 0x7FFFFFFFu) {
            return cbor_set_err(CBOR_ERR_BAD_RANGE, off);
        }
        if (out_val != NULL) { *out_val = -1 - (int32_t)(uint32_t)arg; }
    } else {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (out_next != NULL) { *out_next = next; }
    return CBOR_OK;
}

static int32_t cbor_decode_str_def(
    const uint8_t *buf, uint32_t len, uint32_t off, uint8_t expected_major,
    uint32_t flags, uint32_t *out_data_off, uint32_t *out_data_len, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t slen = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &slen, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != expected_major) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (ai == CBOR_AI_INDEF) {
        return cbor_set_err(CBOR_ERR_INDEF_DISALLOWED, off);
    }
    if (slen > (uint64_t)(len - next)) {
        return cbor_set_err(CBOR_ERR_TRUNCATED, off);
    }
    if (expected_major == CBOR_MAJOR_TSTR && (flags & CBOR_FLAG_CHECK_UTF8) != 0u) {
        if (cbor_validate_utf8(buf + next, (uint32_t)slen) != CBOR_OK) {
            return cbor_set_err(CBOR_ERR_INVALID_UTF8, next);
        }
    }
    if (out_data_off != NULL) { *out_data_off = next; }
    if (out_data_len != NULL) { *out_data_len = (uint32_t)slen; }
    if (out_next != NULL)     { *out_next = next + (uint32_t)slen; }
    return CBOR_OK;
}

static int32_t cbor_decode_str_copy(
    const uint8_t *buf, uint32_t len, uint32_t off, uint8_t expected_major,
    uint32_t flags, uint8_t *dst, uint32_t dst_cap,
    uint32_t *out_data_len, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t slen = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &slen, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != expected_major) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (ai != CBOR_AI_INDEF) {
        if (slen > (uint64_t)(len - next)) {
            return cbor_set_err(CBOR_ERR_TRUNCATED, off);
        }
        if (expected_major == CBOR_MAJOR_TSTR && (flags & CBOR_FLAG_CHECK_UTF8) != 0u) {
            if (cbor_validate_utf8(buf + next, (uint32_t)slen) != CBOR_OK) {
                return cbor_set_err(CBOR_ERR_INVALID_UTF8, next);
            }
        }
        if ((uint32_t)slen > dst_cap) {
            return cbor_set_err(CBOR_ERR_OVERFLOW, off);
        }
        if (dst == NULL && slen > 0u) {
            return cbor_set_err(CBOR_ERR_NULL, off);
        }
        if (slen > 0u) {
            cbor_memcpy(dst, buf + next, (uint32_t)slen);
        }
        if (out_data_len != NULL) { *out_data_len = (uint32_t)slen; }
        if (out_next != NULL)     { *out_next = next + (uint32_t)slen; }
        return CBOR_OK;
    }

    if ((flags & CBOR_FLAG_NO_INDEF) != 0u) {
        return cbor_set_err(CBOR_ERR_INDEF_DISALLOWED, off);
    }
    uint32_t pos = next;
    uint32_t written = 0u;
    for (;;) {
        if (pos >= len) {
            return cbor_set_err(CBOR_ERR_TRUNCATED, pos);
        }
        if (buf[pos] == CBOR_BREAK_BYTE) {
            if (out_data_len != NULL) { *out_data_len = written; }
            if (out_next != NULL)     { *out_next = pos + 1u; }
            return CBOR_OK;
        }
        uint8_t cm = 0u, cai = 0u;
        uint64_t clen = 0u;
        uint32_t cnext = 0u;
        rc = cbor_read_head_internal(buf, len, pos, flags, &cm, &cai, &clen, &cnext);
        if (rc != CBOR_OK) { return rc; }
        if (cm != expected_major || cai == CBOR_AI_INDEF) {
            return cbor_set_err(CBOR_ERR_INVALID_CHUNK, pos);
        }
        if (clen > (uint64_t)(len - cnext)) {
            return cbor_set_err(CBOR_ERR_TRUNCATED, pos);
        }
        if (expected_major == CBOR_MAJOR_TSTR && (flags & CBOR_FLAG_CHECK_UTF8) != 0u) {
            if (cbor_validate_utf8(buf + cnext, (uint32_t)clen) != CBOR_OK) {
                return cbor_set_err(CBOR_ERR_INVALID_UTF8, cnext);
            }
        }
        if ((uint32_t)clen > dst_cap - written) {
            return cbor_set_err(CBOR_ERR_OVERFLOW, pos);
        }
        if (dst == NULL && clen > 0u) {
            return cbor_set_err(CBOR_ERR_NULL, pos);
        }
        if (clen > 0u) {
            cbor_memcpy(dst + written, buf + cnext, (uint32_t)clen);
            written += (uint32_t)clen;
        }
        pos = cnext + (uint32_t)clen;
    }
}

WASM_EXPORT int32_t cbor_decode_bstr(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint32_t *out_data_off, uint32_t *out_data_len, uint32_t *out_next
) {
    return cbor_decode_str_def(buf, len, off, CBOR_MAJOR_BSTR, flags, out_data_off, out_data_len, out_next);
}

WASM_EXPORT int32_t cbor_decode_bstr_copy(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint8_t *dst, uint32_t dst_cap, uint32_t *out_data_len, uint32_t *out_next
) {
    return cbor_decode_str_copy(buf, len, off, CBOR_MAJOR_BSTR, flags, dst, dst_cap, out_data_len, out_next);
}

WASM_EXPORT int32_t cbor_decode_tstr(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint32_t *out_data_off, uint32_t *out_data_len, uint32_t *out_next
) {
    return cbor_decode_str_def(buf, len, off, CBOR_MAJOR_TSTR, flags, out_data_off, out_data_len, out_next);
}

WASM_EXPORT int32_t cbor_decode_tstr_copy(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint8_t *dst, uint32_t dst_cap, uint32_t *out_data_len, uint32_t *out_next
) {
    return cbor_decode_str_copy(buf, len, off, CBOR_MAJOR_TSTR, flags, dst, dst_cap, out_data_len, out_next);
}

WASM_EXPORT int32_t cbor_decode_array_header(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint32_t *out_count, uint32_t *out_is_indef, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t arg = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &arg, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != CBOR_MAJOR_ARRAY) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (ai == CBOR_AI_INDEF) {
        if ((flags & CBOR_FLAG_NO_INDEF) != 0u) {
            return cbor_set_err(CBOR_ERR_INDEF_DISALLOWED, off);
        }
        if (out_count != NULL)    { *out_count = 0u; }
        if (out_is_indef != NULL) { *out_is_indef = 1u; }
    } else {
        if (arg > 0xFFFFFFFFu) {
            return cbor_set_err(CBOR_ERR_BAD_RANGE, off);
        }
        if (out_count != NULL)    { *out_count = (uint32_t)arg; }
        if (out_is_indef != NULL) { *out_is_indef = 0u; }
    }
    if (out_next != NULL) { *out_next = next; }
    return CBOR_OK;
}

WASM_EXPORT int32_t cbor_decode_map_header(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint32_t *out_count, uint32_t *out_is_indef, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t arg = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &arg, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != CBOR_MAJOR_MAP) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (ai == CBOR_AI_INDEF) {
        if ((flags & CBOR_FLAG_NO_INDEF) != 0u) {
            return cbor_set_err(CBOR_ERR_INDEF_DISALLOWED, off);
        }
        if (out_count != NULL)    { *out_count = 0u; }
        if (out_is_indef != NULL) { *out_is_indef = 1u; }
    } else {
        if (arg > 0xFFFFFFFFu) {
            return cbor_set_err(CBOR_ERR_BAD_RANGE, off);
        }
        if (out_count != NULL)    { *out_count = (uint32_t)arg; }
        if (out_is_indef != NULL) { *out_is_indef = 0u; }
    }
    if (out_next != NULL) { *out_next = next; }
    return CBOR_OK;
}

WASM_EXPORT int32_t cbor_decode_tag_parts(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint32_t *out_hi, uint32_t *out_lo, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t arg = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &arg, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != CBOR_MAJOR_TAG) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (out_hi != NULL)   { *out_hi = (uint32_t)(arg >> 32); }
    if (out_lo != NULL)   { *out_lo = (uint32_t)(arg & 0xFFFFFFFFu); }
    if (out_next != NULL) { *out_next = next; }
    return CBOR_OK;
}

WASM_EXPORT int32_t cbor_decode_simple(
    const uint8_t *buf, uint32_t len, uint32_t off,
    uint8_t *out_simple, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t arg = 0u;
    uint32_t next = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, CBOR_FLAG_NONE, &major, &ai, &arg, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != CBOR_MAJOR_SIMPLE) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (ai < 24u) {
        if (out_simple != NULL) { *out_simple = (uint8_t)arg; }
        if (out_next != NULL)   { *out_next = next; }
        return CBOR_OK;
    }
    if (ai == CBOR_AI_1BYTE) {
        if (arg < 32u) {
            return cbor_set_err(CBOR_ERR_INVALID_SIMPLE, off);
        }
        if (out_simple != NULL) { *out_simple = (uint8_t)arg; }
        if (out_next != NULL)   { *out_next = next; }
        return CBOR_OK;
    }
    return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
}

WASM_EXPORT int32_t cbor_decode_bool(
    const uint8_t *buf, uint32_t len, uint32_t off,
    uint32_t *out_bool, uint32_t *out_next
) {
    uint8_t s = 0u;
    int32_t rc = cbor_decode_simple(buf, len, off, &s, out_next);
    if (rc != CBOR_OK) { return rc; }
    if (s == CBOR_SIMPLE_FALSE) {
        if (out_bool != NULL) { *out_bool = 0u; }
        return CBOR_OK;
    }
    if (s == CBOR_SIMPLE_TRUE) {
        if (out_bool != NULL) { *out_bool = 1u; }
        return CBOR_OK;
    }
    return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
}

WASM_EXPORT int32_t cbor_decode_float_bits(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    uint32_t *out_hi, uint32_t *out_lo, uint32_t *out_width, uint32_t *out_next
) {
    uint8_t major = 0u, ai = 0u;
    uint64_t arg = 0u;
    uint32_t next = 0u;
    uint64_t d = 0u;
    uint32_t width = 0u;
    int32_t rc = cbor_read_head_internal(buf, len, off, flags, &major, &ai, &arg, &next);
    if (rc != CBOR_OK) { return rc; }
    if (major != CBOR_MAJOR_SIMPLE) {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (ai == CBOR_AI_2BYTE) {
        uint16_t h = (uint16_t)arg;
        d = cbor_half_to_double_u64(h);
        if ((flags & CBOR_FLAG_PREFERRED_FLOAT) != 0u &&
            cbor_double_is_nan_u64(d) && h != CBOR_CANON_NAN_F16) {
            return cbor_set_err(CBOR_ERR_NON_PREF_FLOAT, off);
        }
        width = 2u;
    } else if (ai == CBOR_AI_4BYTE) {
        uint32_t f = (uint32_t)arg;
        uint16_t h = 0u;
        d = cbor_float_to_double_u64(f);
        if ((flags & CBOR_FLAG_PREFERRED_FLOAT) != 0u &&
            (cbor_double_is_nan_u64(d) || cbor_double_exact_half(d, &h))) {
            return cbor_set_err(CBOR_ERR_NON_PREF_FLOAT, off);
        }
        width = 4u;
    } else if (ai == CBOR_AI_8BYTE) {
        uint16_t h = 0u;
        uint32_t f = 0u;
        d = arg;
        if ((flags & CBOR_FLAG_PREFERRED_FLOAT) != 0u &&
            (cbor_double_is_nan_u64(d) ||
             cbor_double_exact_half(d, &h) ||
             cbor_double_exact_float(d, &f))) {
            return cbor_set_err(CBOR_ERR_NON_PREF_FLOAT, off);
        }
        width = 8u;
    } else {
        return cbor_set_err(CBOR_ERR_TYPE_MISMATCH, off);
    }
    if (out_hi != NULL)    { *out_hi = (uint32_t)(d >> 32); }
    if (out_lo != NULL)    { *out_lo = (uint32_t)(d & 0xFFFFFFFFu); }
    if (out_width != NULL) { *out_width = width; }
    if (out_next != NULL)  { *out_next = next; }
    return CBOR_OK;
}

WASM_EXPORT int32_t cbor_decode_double(
    const uint8_t *buf, uint32_t len, uint32_t off, uint32_t flags,
    double *out_val, uint32_t *out_next
) {
    uint32_t hi = 0u, lo = 0u, width = 0u;
    int32_t rc = cbor_decode_float_bits(buf, len, off, flags, &hi, &lo, &width, out_next);
    if (rc != CBOR_OK) { return rc; }
    if (out_val != NULL) {
        union {
            double   d;
            uint64_t u;
        } conv;
        conv.u = ((uint64_t)hi << 32) | (uint64_t)lo;
        *out_val = conv.d;
    }
    return CBOR_OK;
}

/* ---- Container navigation and signed-key map lookup (COSE_Key / CTAP2) ---- */

WASM_EXPORT int32_t cbor_array_count(
    const uint8_t *buf, uint32_t len, uint32_t arr_off,
    uint32_t flags, uint32_t max_depth
) {
    uint32_t count = 0u, is_indef = 0u, pos = 0u;
    int32_t rc = cbor_decode_array_header(buf, len, arr_off, flags, &count, &is_indef, &pos);
    if (rc != CBOR_OK) { return rc; }
    if (is_indef == 0u) {
        if (count > 0x7FFFFFFFu) {
            return cbor_set_err(CBOR_ERR_BAD_RANGE, arr_off);
        }
        return (int32_t)count;
    }
    uint32_t n = 0u;
    for (;;) {
        if (pos >= len) { return cbor_set_err(CBOR_ERR_TRUNCATED, pos); }
        if (buf[pos] == CBOR_BREAK_BYTE) {
            return (int32_t)n;
        }
        int32_t next = cbor_skip_item(buf, len, pos, flags, max_depth);
        if (next < 0) { return next; }
        pos = (uint32_t)next;
        n += 1u;
    }
}

WASM_EXPORT int32_t cbor_array_item_at(
    const uint8_t *buf, uint32_t len, uint32_t arr_off, uint32_t index,
    uint32_t flags, uint32_t max_depth, uint32_t *out_item_off
) {
    uint32_t count = 0u, is_indef = 0u, pos = 0u;
    int32_t rc = cbor_decode_array_header(buf, len, arr_off, flags, &count, &is_indef, &pos);
    if (rc != CBOR_OK) { return rc; }
    uint32_t i = 0u;
    for (;;) {
        if (is_indef != 0u) {
            if (pos >= len) { return cbor_set_err(CBOR_ERR_TRUNCATED, pos); }
            if (buf[pos] == CBOR_BREAK_BYTE) {
                return cbor_set_err(CBOR_ERR_NOT_FOUND, arr_off);
            }
        } else if (i >= count) {
            return cbor_set_err(CBOR_ERR_NOT_FOUND, arr_off);
        }
        if (i == index) {
            if (out_item_off != NULL) { *out_item_off = pos; }
            return CBOR_OK;
        }
        int32_t next = cbor_skip_item(buf, len, pos, flags, max_depth);
        if (next < 0) { return next; }
        pos = (uint32_t)next;
        i += 1u;
    }
}

WASM_EXPORT int32_t cbor_map_count(
    const uint8_t *buf, uint32_t len, uint32_t map_off,
    uint32_t flags, uint32_t max_depth
) {
    uint32_t count = 0u, is_indef = 0u, pos = 0u;
    int32_t rc = cbor_decode_map_header(buf, len, map_off, flags, &count, &is_indef, &pos);
    if (rc != CBOR_OK) { return rc; }
    if (is_indef == 0u) {
        if (count > 0x7FFFFFFFu) {
            return cbor_set_err(CBOR_ERR_BAD_RANGE, map_off);
        }
        return (int32_t)count;
    }
    uint32_t n = 0u;
    for (;;) {
        if (pos >= len) { return cbor_set_err(CBOR_ERR_TRUNCATED, pos); }
        if (buf[pos] == CBOR_BREAK_BYTE) {
            return (int32_t)n;
        }
        int32_t k_end = cbor_skip_item(buf, len, pos, flags, max_depth);
        if (k_end < 0) { return k_end; }
        if ((uint32_t)k_end >= len || buf[k_end] == CBOR_BREAK_BYTE) {
            return cbor_set_err(CBOR_ERR_UNEXPECTED_BREAK, (uint32_t)k_end);
        }
        int32_t v_end = cbor_skip_item(buf, len, (uint32_t)k_end, flags, max_depth);
        if (v_end < 0) { return v_end; }
        pos = (uint32_t)v_end;
        n += 1u;
    }
}

WASM_EXPORT int32_t cbor_map_find_int64_key(
    const uint8_t *buf, uint32_t len, uint32_t map_off,
    uint32_t is_neg, uint32_t mag_hi, uint32_t mag_lo,
    uint32_t flags, uint32_t max_depth, uint32_t *out_val_off
) {
    uint32_t count = 0u, is_indef = 0u, pos = 0u;
    uint64_t target_mag = ((uint64_t)mag_hi << 32) | (uint64_t)mag_lo;
    uint8_t target_major = is_neg ? CBOR_MAJOR_NINT : CBOR_MAJOR_UINT;
    int32_t rc = cbor_decode_map_header(buf, len, map_off, flags, &count, &is_indef, &pos);
    if (rc != CBOR_OK) { return rc; }

    uint32_t i = 0u;
    for (;;) {
        if (is_indef != 0u) {
            if (pos >= len) { return cbor_set_err(CBOR_ERR_TRUNCATED, pos); }
            if (buf[pos] == CBOR_BREAK_BYTE) {
                return cbor_set_err(CBOR_ERR_NOT_FOUND, map_off);
            }
        } else if (i >= count) {
            return cbor_set_err(CBOR_ERR_NOT_FOUND, map_off);
        }

        uint8_t km = 0u, kai = 0u;
        uint64_t karg = 0u;
        uint32_t knext = 0u;
        uint32_t val_off = 0u;
        rc = cbor_read_head_internal(buf, len, pos, flags, &km, &kai, &karg, &knext);
        if (rc != CBOR_OK) { return rc; }
        if (km == target_major && karg == target_mag) {
            val_off = knext;
            if (val_off >= len) {
                return cbor_set_err(CBOR_ERR_TRUNCATED, val_off);
            }
            if (is_indef != 0u && buf[val_off] == CBOR_BREAK_BYTE) {
                return cbor_set_err(CBOR_ERR_UNEXPECTED_BREAK, val_off);
            }
            if (out_val_off != NULL) { *out_val_off = val_off; }
            return CBOR_OK;
        }
        int32_t k_end = cbor_skip_item(buf, len, pos, flags, max_depth);
        if (k_end < 0) { return k_end; }
        if ((uint32_t)k_end >= len || (is_indef != 0u && buf[k_end] == CBOR_BREAK_BYTE)) {
            return cbor_set_err(CBOR_ERR_UNEXPECTED_BREAK, (uint32_t)k_end);
        }
        int32_t v_end = cbor_skip_item(buf, len, (uint32_t)k_end, flags, max_depth);
        if (v_end < 0) { return v_end; }
        pos = (uint32_t)v_end;
        i += 1u;
    }
}

WASM_EXPORT int32_t cbor_map_find_int_key(
    const uint8_t *buf, uint32_t len, uint32_t map_off,
    int32_t key, uint32_t flags, uint32_t max_depth, uint32_t *out_val_off
) {
    uint32_t is_neg = (key < 0) ? 1u : 0u;
    uint32_t mag = (key < 0) ? (uint32_t)(-(key + 1)) : (uint32_t)key;
    return cbor_map_find_int64_key(
        buf, len, map_off, is_neg, 0u, mag, flags, max_depth, out_val_off
    );
}

static int32_t cbor_map_find_str_key(
    const uint8_t *buf, uint32_t len, uint32_t map_off, uint8_t expected_major,
    const uint8_t *key_ptr, uint32_t key_len,
    uint32_t flags, uint32_t max_depth, uint32_t *out_val_off
) {
    if (key_ptr == NULL && key_len > 0u) {
        return cbor_set_err(CBOR_ERR_NULL, map_off);
    }
    uint32_t count = 0u, is_indef = 0u, pos = 0u;
    int32_t rc = cbor_decode_map_header(buf, len, map_off, flags, &count, &is_indef, &pos);
    if (rc != CBOR_OK) { return rc; }

    uint32_t i = 0u;
    for (;;) {
        if (is_indef != 0u) {
            if (pos >= len) { return cbor_set_err(CBOR_ERR_TRUNCATED, pos); }
            if (buf[pos] == CBOR_BREAK_BYTE) {
                return cbor_set_err(CBOR_ERR_NOT_FOUND, map_off);
            }
        } else if (i >= count) {
            return cbor_set_err(CBOR_ERR_NOT_FOUND, map_off);
        }

        uint8_t km = 0u, kai = 0u;
        uint64_t klen = 0u;
        uint32_t knext = 0u;
        rc = cbor_read_head_internal(buf, len, pos, flags, &km, &kai, &klen, &knext);
        if (rc != CBOR_OK) { return rc; }
        if (km == expected_major && kai != CBOR_AI_INDEF &&
            klen <= (uint64_t)(len - knext) && (uint32_t)klen == key_len &&
            cbor_memcmp(buf + knext, key_ptr, key_len) == 0) {
            uint32_t val_off = knext + key_len;
            if (val_off >= len) {
                return cbor_set_err(CBOR_ERR_TRUNCATED, val_off);
            }
            if (is_indef != 0u && buf[val_off] == CBOR_BREAK_BYTE) {
                return cbor_set_err(CBOR_ERR_UNEXPECTED_BREAK, val_off);
            }
            if (out_val_off != NULL) { *out_val_off = val_off; }
            return CBOR_OK;
        }
        int32_t k_end = cbor_skip_item(buf, len, pos, flags, max_depth);
        if (k_end < 0) { return k_end; }
        if ((uint32_t)k_end >= len || (is_indef != 0u && buf[k_end] == CBOR_BREAK_BYTE)) {
            return cbor_set_err(CBOR_ERR_UNEXPECTED_BREAK, (uint32_t)k_end);
        }
        int32_t v_end = cbor_skip_item(buf, len, (uint32_t)k_end, flags, max_depth);
        if (v_end < 0) { return v_end; }
        pos = (uint32_t)v_end;
        i += 1u;
    }
}

WASM_EXPORT int32_t cbor_map_find_tstr_key(
    const uint8_t *buf, uint32_t len, uint32_t map_off,
    const uint8_t *key_ptr, uint32_t key_len,
    uint32_t flags, uint32_t max_depth, uint32_t *out_val_off
) {
    return cbor_map_find_str_key(
        buf, len, map_off, CBOR_MAJOR_TSTR, key_ptr, key_len, flags, max_depth, out_val_off
    );
}

WASM_EXPORT int32_t cbor_map_find_bstr_key(
    const uint8_t *buf, uint32_t len, uint32_t map_off,
    const uint8_t *key_ptr, uint32_t key_len,
    uint32_t flags, uint32_t max_depth, uint32_t *out_val_off
) {
    return cbor_map_find_str_key(
        buf, len, map_off, CBOR_MAJOR_BSTR, key_ptr, key_len, flags, max_depth, out_val_off
    );
}
