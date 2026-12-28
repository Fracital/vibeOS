/*
 * Standalone MessagePack binary serialization encoder, decoder, validator,
 * map lookup, and streaming cursor for wasm32-freestanding.
 *
 * Specification origins:
 *   - MessagePack specification (https://github.com/msgpack/msgpack/blob/master/spec.md):
 *       * Positive fixint (0x00..0x7F), fixmap (0x80..0x8F),
 *         fixarray (0x90..0x9F), fixstr (0xA0..0xBF), nil (0xC0),
 *         never used (0xC1, rejected), false (0xC2), true (0xC3),
 *         bin 8/16/32 (0xC4..0xC6), ext 8/16/32 (0xC7..0xC9),
 *         float 32/64 (0xCA..0xCB), uint 8/16/32/64 (0xCC..0xCF),
 *         int 8/16/32/64 (0xD0..0xD3), fixext 1/2/4/8/16 (0xD4..0xD8),
 *         str 8/16/32 (0xD9..0xDB), array 16/32 (0xDC..0xDD),
 *         map 16/32 (0xDE..0xDF), negative fixint (0xE0..0xFF).
 *       * Timestamp extension type (-1 / 0xFF): timestamp 32 (fixext 4),
 *         timestamp 64 (fixext 8), timestamp 96 (ext 8, length 12).
 *       * Multi-byte integers and IEEE-754 floats are big-endian.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 warnings (-Wall -Wextra -Werror),
 *     0 imports.
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Avoid signed char ABI (all 8-bit parameters use BYTE / uint8_t).
 *   - Avoid libc memcpy/memset/memcmp imports.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI and static scratch buffers ---- */

#define MSGPACK_FMT_ABI_VERSION    0x00010000u
#define MSGPACK_FMT_SCRATCH_SIZE   65536u
#define MSGPACK_DEFAULT_MAX_DEPTH  64u
#define MSGPACK_HARD_MAX_DEPTH     1024u

static BYTE g_mp_scratch[MSGPACK_FMT_SCRATCH_SIZE];

/* Iterative container stack prevents call-stack overflow on wasm32. */
typedef struct MpStackFrame {
    uint32_t remaining;
    uint32_t is_map_pair;
} MpStackFrame;

static MpStackFrame g_mp_stack[MSGPACK_HARD_MAX_DEPTH];

/* ---- Return / error codes ---- */

#define MSGPACK_OK                   0
#define MSGPACK_ERR_BADARGS          (-1)
#define MSGPACK_ERR_TRUNCATED        (-2)
#define MSGPACK_ERR_OVERFLOW         (-3)
#define MSGPACK_ERR_INVALID_FORMAT   (-4)
#define MSGPACK_ERR_DEPTH_LIMIT      (-5)
#define MSGPACK_ERR_TYPE_MISMATCH    (-6)
#define MSGPACK_ERR_RANGE            (-7)
#define MSGPACK_ERR_NOT_FOUND        (-8)
#define MSGPACK_ERR_TRAILING_BYTES   (-9)

/* ---- Value type categories ---- */

#define MP_TYPE_INVALID   0u
#define MP_TYPE_NIL       1u
#define MP_TYPE_BOOL      2u
#define MP_TYPE_UINT      3u
#define MP_TYPE_INT       4u
#define MP_TYPE_FLOAT32   5u
#define MP_TYPE_FLOAT64   6u
#define MP_TYPE_STR       7u
#define MP_TYPE_BIN       8u
#define MP_TYPE_ARRAY     9u
#define MP_TYPE_MAP       10u
#define MP_TYPE_EXT       11u
#define MP_TYPE_COUNT     12u

/* ---- Wire format codes ---- */

#define MP_FMT_INVALID    0u
#define MP_FMT_POSFIXINT  1u
#define MP_FMT_NEGFIXINT  2u
#define MP_FMT_NIL        3u
#define MP_FMT_FALSE      4u
#define MP_FMT_TRUE       5u
#define MP_FMT_BIN8       6u
#define MP_FMT_BIN16      7u
#define MP_FMT_BIN32      8u
#define MP_FMT_EXT8       9u
#define MP_FMT_EXT16      10u
#define MP_FMT_EXT32      11u
#define MP_FMT_FLOAT32    12u
#define MP_FMT_FLOAT64    13u
#define MP_FMT_UINT8      14u
#define MP_FMT_UINT16     15u
#define MP_FMT_UINT32     16u
#define MP_FMT_UINT64     17u
#define MP_FMT_INT8       18u
#define MP_FMT_INT16      19u
#define MP_FMT_INT32      20u
#define MP_FMT_INT64      21u
#define MP_FMT_FIXEXT1    22u
#define MP_FMT_FIXEXT2    23u
#define MP_FMT_FIXEXT4    24u
#define MP_FMT_FIXEXT8    25u
#define MP_FMT_FIXEXT16   26u
#define MP_FMT_FIXSTR     27u
#define MP_FMT_STR8       28u
#define MP_FMT_STR16      29u
#define MP_FMT_STR32      30u
#define MP_FMT_FIXARRAY   31u
#define MP_FMT_ARRAY16    32u
#define MP_FMT_ARRAY32    33u
#define MP_FMT_FIXMAP     34u
#define MP_FMT_MAP16      35u
#define MP_FMT_MAP32      36u

/* ---- Wire format tag bytes ---- */

#define MP_TAG_NIL        0xC0u
#define MP_TAG_UNUSED     0xC1u
#define MP_TAG_FALSE      0xC2u
#define MP_TAG_TRUE       0xC3u
#define MP_TAG_BIN8       0xC4u
#define MP_TAG_BIN16      0xC5u
#define MP_TAG_BIN32      0xC6u
#define MP_TAG_EXT8       0xC7u
#define MP_TAG_EXT16      0xC8u
#define MP_TAG_EXT32      0xC9u
#define MP_TAG_FLOAT32    0xCAu
#define MP_TAG_FLOAT64    0xCBu
#define MP_TAG_UINT8      0xCCu
#define MP_TAG_UINT16     0xCDu
#define MP_TAG_UINT32     0xCEu
#define MP_TAG_UINT64     0xCFu
#define MP_TAG_INT8       0xD0u
#define MP_TAG_INT16      0xD1u
#define MP_TAG_INT32      0xD2u
#define MP_TAG_INT64      0xD3u
#define MP_TAG_FIXEXT1    0xD4u
#define MP_TAG_FIXEXT2    0xD5u
#define MP_TAG_FIXEXT4    0xD6u
#define MP_TAG_FIXEXT8    0xD7u
#define MP_TAG_FIXEXT16   0xD8u
#define MP_TAG_STR8       0xD9u
#define MP_TAG_STR16      0xDAu
#define MP_TAG_STR32      0xDBu
#define MP_TAG_ARRAY16    0xDCu
#define MP_TAG_ARRAY32    0xDDu
#define MP_TAG_MAP16      0xDEu
#define MP_TAG_MAP32      0xDFu

#define MP_EXT_TIMESTAMP  0xFFu /* -1 as signed 8-bit ext type */

/* ---- Public structs ---- */

typedef struct MsgpackCursor {
    const BYTE *buf;
    uint32_t len;
    uint32_t pos;
} MsgpackCursor;

typedef struct MsgpackValue {
    uint32_t type;
    BYTE tag;
    BYTE ext_type;
    BYTE bool_val;
    BYTE reserved;
    uint32_t payload_off;
    uint32_t count_or_len;
    uint64_t raw_u64;
    uint32_t start_off;
    uint32_t next_off;
} MsgpackValue;

typedef struct MsgpackStats {
    uint32_t value_count;
    uint32_t max_depth_seen;
    uint32_t bytes_consumed;
    uint32_t error_offset;
    uint32_t type_counts[MP_TYPE_COUNT];
} MsgpackStats;

/* ---- Internal freestanding helpers ---- */

INTERNAL void mp_copy_bytes(BYTE *dst, const BYTE *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; ++i) {
        dst[i] = src[i];
    }
}

INTERNAL void mp_zero_bytes(BYTE *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; ++i) {
        dst[i] = 0u;
    }
}

INTERNAL int mp_bytes_equal(const BYTE *a, const BYTE *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; ++i) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL uint16_t mp_rd_u16_be(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

INTERNAL uint32_t mp_rd_u32_be(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

INTERNAL uint64_t mp_rd_u64_be(const BYTE *p) {
    return ((uint64_t)mp_rd_u32_be(p) << 32) | (uint64_t)mp_rd_u32_be(p + 4);
}

INTERNAL void mp_wr_u16_be(BYTE *p, uint16_t v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void mp_wr_u32_be(BYTE *p, uint32_t v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL void mp_wr_u64_be(BYTE *p, uint64_t v) {
    mp_wr_u32_be(p, (uint32_t)((v >> 32) & 0xFFFFFFFFu));
    mp_wr_u32_be(p + 4, (uint32_t)(v & 0xFFFFFFFFu));
}

INTERNAL uint32_t mp_f32_to_u32(float f) {
    union {
        float f;
        uint32_t u;
    } cvt;
    cvt.f = f;
    return cvt.u;
}

INTERNAL float mp_u32_to_f32(uint32_t u) {
    union {
        float f;
        uint32_t u;
    } cvt;
    cvt.u = u;
    return cvt.f;
}

INTERNAL uint64_t mp_f64_to_u64(double d) {
    union {
        double d;
        uint64_t u;
    } cvt;
    cvt.d = d;
    return cvt.u;
}

INTERNAL double mp_u64_to_f64(uint64_t u) {
    union {
        double d;
        uint64_t u;
    } cvt;
    cvt.u = u;
    return cvt.d;
}

INTERNAL uint32_t mp_normalize_depth(uint32_t max_depth) {
    if (max_depth == 0u) {
        return MSGPACK_DEFAULT_MAX_DEPTH;
    }
    if (max_depth > MSGPACK_HARD_MAX_DEPTH) {
        return MSGPACK_HARD_MAX_DEPTH;
    }
    return max_depth;
}

INTERNAL uint32_t mp_cursor_rem_internal(const MsgpackCursor *c) {
    if (c == NULL || c->pos > c->len) {
        return 0u;
    }
    return c->len - c->pos;
}

/* ---- ABI and scratch exports ---- */

WASM_EXPORT uint32_t msgpack_abi_version(void) {
    return MSGPACK_FMT_ABI_VERSION;
}

WASM_EXPORT BYTE *msgpack_scratch_ptr(void) {
    return g_mp_scratch;
}

WASM_EXPORT uint32_t msgpack_scratch_size(void) {
    return MSGPACK_FMT_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t msgpack_default_max_depth(void) {
    return MSGPACK_DEFAULT_MAX_DEPTH;
}

/* ---- Tag classification ---- */

WASM_EXPORT uint32_t msgpack_tag_is_valid(BYTE tag) {
    return (tag != MP_TAG_UNUSED) ? 1u : 0u;
}

WASM_EXPORT uint32_t msgpack_tag_type(BYTE tag) {
    if (tag <= 0x7Fu) {
        return MP_TYPE_UINT;
    }
    if (tag <= 0x8Fu) {
        return MP_TYPE_MAP;
    }
    if (tag <= 0x9Fu) {
        return MP_TYPE_ARRAY;
    }
    if (tag <= 0xBFu) {
        return MP_TYPE_STR;
    }
    if (tag >= 0xE0u) {
        return MP_TYPE_INT;
    }
    switch (tag) {
        case MP_TAG_NIL:
            return MP_TYPE_NIL;
        case MP_TAG_FALSE:
        case MP_TAG_TRUE:
            return MP_TYPE_BOOL;
        case MP_TAG_BIN8:
        case MP_TAG_BIN16:
        case MP_TAG_BIN32:
            return MP_TYPE_BIN;
        case MP_TAG_EXT8:
        case MP_TAG_EXT16:
        case MP_TAG_EXT32:
        case MP_TAG_FIXEXT1:
        case MP_TAG_FIXEXT2:
        case MP_TAG_FIXEXT4:
        case MP_TAG_FIXEXT8:
        case MP_TAG_FIXEXT16:
            return MP_TYPE_EXT;
        case MP_TAG_FLOAT32:
            return MP_TYPE_FLOAT32;
        case MP_TAG_FLOAT64:
            return MP_TYPE_FLOAT64;
        case MP_TAG_UINT8:
        case MP_TAG_UINT16:
        case MP_TAG_UINT32:
        case MP_TAG_UINT64:
            return MP_TYPE_UINT;
        case MP_TAG_INT8:
        case MP_TAG_INT16:
        case MP_TAG_INT32:
        case MP_TAG_INT64:
            return MP_TYPE_INT;
        case MP_TAG_STR8:
        case MP_TAG_STR16:
        case MP_TAG_STR32:
            return MP_TYPE_STR;
        case MP_TAG_ARRAY16:
        case MP_TAG_ARRAY32:
            return MP_TYPE_ARRAY;
        case MP_TAG_MAP16:
        case MP_TAG_MAP32:
            return MP_TYPE_MAP;
        default:
            return MP_TYPE_INVALID;
    }
}

WASM_EXPORT uint32_t msgpack_tag_format_code(BYTE tag) {
    if (tag <= 0x7Fu) {
        return MP_FMT_POSFIXINT;
    }
    if (tag <= 0x8Fu) {
        return MP_FMT_FIXMAP;
    }
    if (tag <= 0x9Fu) {
        return MP_FMT_FIXARRAY;
    }
    if (tag <= 0xBFu) {
        return MP_FMT_FIXSTR;
    }
    if (tag >= 0xE0u) {
        return MP_FMT_NEGFIXINT;
    }
    switch (tag) {
        case MP_TAG_NIL:      return MP_FMT_NIL;
        case MP_TAG_FALSE:    return MP_FMT_FALSE;
        case MP_TAG_TRUE:     return MP_FMT_TRUE;
        case MP_TAG_BIN8:     return MP_FMT_BIN8;
        case MP_TAG_BIN16:    return MP_FMT_BIN16;
        case MP_TAG_BIN32:    return MP_FMT_BIN32;
        case MP_TAG_EXT8:     return MP_FMT_EXT8;
        case MP_TAG_EXT16:    return MP_FMT_EXT16;
        case MP_TAG_EXT32:    return MP_FMT_EXT32;
        case MP_TAG_FLOAT32:  return MP_FMT_FLOAT32;
        case MP_TAG_FLOAT64:  return MP_FMT_FLOAT64;
        case MP_TAG_UINT8:    return MP_FMT_UINT8;
        case MP_TAG_UINT16:   return MP_FMT_UINT16;
        case MP_TAG_UINT32:   return MP_FMT_UINT32;
        case MP_TAG_UINT64:   return MP_FMT_UINT64;
        case MP_TAG_INT8:     return MP_FMT_INT8;
        case MP_TAG_INT16:    return MP_FMT_INT16;
        case MP_TAG_INT32:    return MP_FMT_INT32;
        case MP_TAG_INT64:    return MP_FMT_INT64;
        case MP_TAG_FIXEXT1:  return MP_FMT_FIXEXT1;
        case MP_TAG_FIXEXT2:  return MP_FMT_FIXEXT2;
        case MP_TAG_FIXEXT4:  return MP_FMT_FIXEXT4;
        case MP_TAG_FIXEXT8:  return MP_FMT_FIXEXT8;
        case MP_TAG_FIXEXT16: return MP_FMT_FIXEXT16;
        case MP_TAG_STR8:     return MP_FMT_STR8;
        case MP_TAG_STR16:    return MP_FMT_STR16;
        case MP_TAG_STR32:    return MP_FMT_STR32;
        case MP_TAG_ARRAY16:  return MP_FMT_ARRAY16;
        case MP_TAG_ARRAY32:  return MP_FMT_ARRAY32;
        case MP_TAG_MAP16:    return MP_FMT_MAP16;
        case MP_TAG_MAP32:    return MP_FMT_MAP32;
        default:              return MP_FMT_INVALID;
    }
}

/* ---- Encoded size calculators ---- */

WASM_EXPORT uint32_t msgpack_encoded_uint_size(uint64_t val) {
    if (val <= 0x7Full) {
        return 1u;
    }
    if (val <= 0xFFull) {
        return 2u;
    }
    if (val <= 0xFFFFull) {
        return 3u;
    }
    if (val <= 0xFFFFFFFFull) {
        return 5u;
    }
    return 9u;
}

WASM_EXPORT uint32_t msgpack_encoded_int_size(int64_t val) {
    if (val >= 0) {
        return msgpack_encoded_uint_size((uint64_t)val);
    }
    if (val >= -32) {
        return 1u;
    }
    if (val >= -128) {
        return 2u;
    }
    if (val >= -32768) {
        return 3u;
    }
    if (val >= -2147483648LL) {
        return 5u;
    }
    return 9u;
}

WASM_EXPORT uint32_t msgpack_encoded_str_header_size(uint32_t len) {
    if (len <= 31u) {
        return 1u;
    }
    if (len <= 0xFFu) {
        return 2u;
    }
    if (len <= 0xFFFFu) {
        return 3u;
    }
    return 5u;
}

WASM_EXPORT uint32_t msgpack_encoded_bin_header_size(uint32_t len) {
    if (len <= 0xFFu) {
        return 2u;
    }
    if (len <= 0xFFFFu) {
        return 3u;
    }
    return 5u;
}

WASM_EXPORT uint32_t msgpack_encoded_ext_header_size(uint32_t len) {
    if (len == 1u || len == 2u || len == 4u || len == 8u || len == 16u) {
        return 2u;
    }
    if (len <= 0xFFu) {
        return 3u;
    }
    if (len <= 0xFFFFu) {
        return 4u;
    }
    return 6u;
}

WASM_EXPORT uint32_t msgpack_encoded_array_header_size(uint32_t count) {
    if (count <= 15u) {
        return 1u;
    }
    if (count <= 0xFFFFu) {
        return 3u;
    }
    return 5u;
}

WASM_EXPORT uint32_t msgpack_encoded_map_header_size(uint32_t count) {
    if (count <= 15u) {
        return 1u;
    }
    if (count <= 0xFFFFu) {
        return 3u;
    }
    return 5u;
}

/* ---- Cursor API ---- */

WASM_EXPORT int32_t msgpack_cursor_init(MsgpackCursor *c, const BYTE *buf, uint32_t len) {
    if (c == NULL || (buf == NULL && len != 0u)) {
        return MSGPACK_ERR_BADARGS;
    }
    c->buf = buf;
    c->len = len;
    c->pos = 0u;
    return MSGPACK_OK;
}

WASM_EXPORT uint32_t msgpack_cursor_pos(const MsgpackCursor *c) {
    if (c == NULL) {
        return 0u;
    }
    return c->pos;
}

WASM_EXPORT uint32_t msgpack_cursor_remaining(const MsgpackCursor *c) {
    return mp_cursor_rem_internal(c);
}

WASM_EXPORT int32_t msgpack_cursor_set_pos(MsgpackCursor *c, uint32_t pos) {
    if (c == NULL || pos > c->len) {
        return MSGPACK_ERR_BADARGS;
    }
    c->pos = pos;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_cursor_reset(MsgpackCursor *c) {
    if (c == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    c->pos = 0u;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_cursor_peek_tag(const MsgpackCursor *c, BYTE *out_tag) {
    if (c == NULL || out_tag == NULL || c->buf == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (c->pos >= c->len) {
        return MSGPACK_ERR_TRUNCATED;
    }
    *out_tag = c->buf[c->pos];
    return MSGPACK_OK;
}

WASM_EXPORT uint32_t msgpack_cursor_peek_type(const MsgpackCursor *c) {
    if (c == NULL || c->buf == NULL || c->pos >= c->len) {
        return MP_TYPE_INVALID;
    }
    return msgpack_tag_type(c->buf[c->pos]);
}

/* ---- Shortest-form buffer encoders ---- */

WASM_EXPORT int32_t msgpack_encode_nil(BYTE *out, uint32_t cap) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (cap < 1u) {
        return MSGPACK_ERR_OVERFLOW;
    }
    out[0] = MP_TAG_NIL;
    return 1;
}

WASM_EXPORT int32_t msgpack_encode_bool(BYTE *out, uint32_t cap, BYTE val) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (cap < 1u) {
        return MSGPACK_ERR_OVERFLOW;
    }
    out[0] = val ? MP_TAG_TRUE : MP_TAG_FALSE;
    return 1;
}

WASM_EXPORT int32_t msgpack_encode_uint(BYTE *out, uint32_t cap, uint64_t val) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (val <= 0x7Full) {
        if (cap < 1u) return MSGPACK_ERR_OVERFLOW;
        out[0] = (BYTE)val;
        return 1;
    }
    if (val <= 0xFFull) {
        if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_UINT8;
        out[1] = (BYTE)val;
        return 2;
    }
    if (val <= 0xFFFFull) {
        if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_UINT16;
        mp_wr_u16_be(out + 1, (uint16_t)val);
        return 3;
    }
    if (val <= 0xFFFFFFFFull) {
        if (cap < 5u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_UINT32;
        mp_wr_u32_be(out + 1, (uint32_t)val);
        return 5;
    }
    if (cap < 9u) return MSGPACK_ERR_OVERFLOW;
    out[0] = MP_TAG_UINT64;
    mp_wr_u64_be(out + 1, val);
    return 9;
}

WASM_EXPORT int32_t msgpack_encode_int(BYTE *out, uint32_t cap, int64_t val) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (val >= 0) {
        return msgpack_encode_uint(out, cap, (uint64_t)val);
    }
    if (val >= -32) {
        if (cap < 1u) return MSGPACK_ERR_OVERFLOW;
        out[0] = (BYTE)(int8_t)val;
        return 1;
    }
    if (val >= -128) {
        if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_INT8;
        out[1] = (BYTE)(int8_t)val;
        return 2;
    }
    if (val >= -32768) {
        if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_INT16;
        mp_wr_u16_be(out + 1, (uint16_t)(int16_t)val);
        return 3;
    }
    if (val >= -2147483648LL) {
        if (cap < 5u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_INT32;
        mp_wr_u32_be(out + 1, (uint32_t)(int32_t)val);
        return 5;
    }
    if (cap < 9u) return MSGPACK_ERR_OVERFLOW;
    out[0] = MP_TAG_INT64;
    mp_wr_u64_be(out + 1, (uint64_t)val);
    return 9;
}

WASM_EXPORT int32_t msgpack_encode_uint_width(
    BYTE *out,
    uint32_t cap,
    uint64_t val,
    uint32_t width_bytes
) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    switch (width_bytes) {
        case 1u:
            if (val > 0xFFull) return MSGPACK_ERR_RANGE;
            if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_UINT8;
            out[1] = (BYTE)val;
            return 2;
        case 2u:
            if (val > 0xFFFFull) return MSGPACK_ERR_RANGE;
            if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_UINT16;
            mp_wr_u16_be(out + 1, (uint16_t)val);
            return 3;
        case 4u:
            if (val > 0xFFFFFFFFull) return MSGPACK_ERR_RANGE;
            if (cap < 5u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_UINT32;
            mp_wr_u32_be(out + 1, (uint32_t)val);
            return 5;
        case 8u:
            if (cap < 9u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_UINT64;
            mp_wr_u64_be(out + 1, val);
            return 9;
        default:
            return MSGPACK_ERR_BADARGS;
    }
}

WASM_EXPORT int32_t msgpack_encode_int_width(
    BYTE *out,
    uint32_t cap,
    int64_t val,
    uint32_t width_bytes
) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    switch (width_bytes) {
        case 1u:
            if (val < -128 || val > 127) return MSGPACK_ERR_RANGE;
            if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_INT8;
            out[1] = (BYTE)(int8_t)val;
            return 2;
        case 2u:
            if (val < -32768 || val > 32767) return MSGPACK_ERR_RANGE;
            if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_INT16;
            mp_wr_u16_be(out + 1, (uint16_t)(int16_t)val);
            return 3;
        case 4u:
            if (val < -2147483648LL || val > 2147483647LL) return MSGPACK_ERR_RANGE;
            if (cap < 5u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_INT32;
            mp_wr_u32_be(out + 1, (uint32_t)(int32_t)val);
            return 5;
        case 8u:
            if (cap < 9u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_INT64;
            mp_wr_u64_be(out + 1, (uint64_t)val);
            return 9;
        default:
            return MSGPACK_ERR_BADARGS;
    }
}

WASM_EXPORT int32_t msgpack_encode_float32(BYTE *out, uint32_t cap, float val) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (cap < 5u) {
        return MSGPACK_ERR_OVERFLOW;
    }
    out[0] = MP_TAG_FLOAT32;
    mp_wr_u32_be(out + 1, mp_f32_to_u32(val));
    return 5;
}

WASM_EXPORT int32_t msgpack_encode_float64(BYTE *out, uint32_t cap, double val) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (cap < 9u) {
        return MSGPACK_ERR_OVERFLOW;
    }
    out[0] = MP_TAG_FLOAT64;
    mp_wr_u64_be(out + 1, mp_f64_to_u64(val));
    return 9;
}

WASM_EXPORT int32_t msgpack_encode_float_shortest(BYTE *out, uint32_t cap, double val) {
    float f = (float)val;
    double back = (double)f;
    /* Compare raw IEEE-754 bits so -0.0 and NaN payloads are preserved accurately. */
    if (mp_f64_to_u64(back) == mp_f64_to_u64(val)) {
        return msgpack_encode_float32(out, cap, f);
    }
    return msgpack_encode_float64(out, cap, val);
}

WASM_EXPORT int32_t msgpack_encode_str_header(BYTE *out, uint32_t cap, uint32_t len) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (len <= 31u) {
        if (cap < 1u) return MSGPACK_ERR_OVERFLOW;
        out[0] = (BYTE)(0xA0u | len);
        return 1;
    }
    if (len <= 0xFFu) {
        if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_STR8;
        out[1] = (BYTE)len;
        return 2;
    }
    if (len <= 0xFFFFu) {
        if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_STR16;
        mp_wr_u16_be(out + 1, (uint16_t)len);
        return 3;
    }
    if (cap < 5u) return MSGPACK_ERR_OVERFLOW;
    out[0] = MP_TAG_STR32;
    mp_wr_u32_be(out + 1, len);
    return 5;
}

WASM_EXPORT int32_t msgpack_encode_str(
    BYTE *out,
    uint32_t cap,
    const BYTE *src,
    uint32_t len
) {
    int32_t hlen;
    if (out == NULL || (src == NULL && len != 0u)) {
        return MSGPACK_ERR_BADARGS;
    }
    hlen = msgpack_encode_str_header(out, cap, len);
    if (hlen < 0) {
        return hlen;
    }
    if (len > cap - (uint32_t)hlen) {
        return MSGPACK_ERR_OVERFLOW;
    }
    if (len > 0u) {
        mp_copy_bytes(out + (uint32_t)hlen, src, len);
    }
    if ((uint64_t)(uint32_t)hlen + (uint64_t)len > 0x7FFFFFFFull) {
        return MSGPACK_ERR_OVERFLOW;
    }
    return hlen + (int32_t)len;
}

WASM_EXPORT int32_t msgpack_encode_bin_header(BYTE *out, uint32_t cap, uint32_t len) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (len <= 0xFFu) {
        if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_BIN8;
        out[1] = (BYTE)len;
        return 2;
    }
    if (len <= 0xFFFFu) {
        if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_BIN16;
        mp_wr_u16_be(out + 1, (uint16_t)len);
        return 3;
    }
    if (cap < 5u) return MSGPACK_ERR_OVERFLOW;
    out[0] = MP_TAG_BIN32;
    mp_wr_u32_be(out + 1, len);
    return 5;
}

WASM_EXPORT int32_t msgpack_encode_bin(
    BYTE *out,
    uint32_t cap,
    const BYTE *src,
    uint32_t len
) {
    int32_t hlen;
    if (out == NULL || (src == NULL && len != 0u)) {
        return MSGPACK_ERR_BADARGS;
    }
    hlen = msgpack_encode_bin_header(out, cap, len);
    if (hlen < 0) {
        return hlen;
    }
    if (len > cap - (uint32_t)hlen) {
        return MSGPACK_ERR_OVERFLOW;
    }
    if (len > 0u) {
        mp_copy_bytes(out + (uint32_t)hlen, src, len);
    }
    if ((uint64_t)(uint32_t)hlen + (uint64_t)len > 0x7FFFFFFFull) {
        return MSGPACK_ERR_OVERFLOW;
    }
    return hlen + (int32_t)len;
}

WASM_EXPORT int32_t msgpack_encode_array_header(BYTE *out, uint32_t cap, uint32_t count) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (count <= 15u) {
        if (cap < 1u) return MSGPACK_ERR_OVERFLOW;
        out[0] = (BYTE)(0x90u | count);
        return 1;
    }
    if (count <= 0xFFFFu) {
        if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_ARRAY16;
        mp_wr_u16_be(out + 1, (uint16_t)count);
        return 3;
    }
    if (cap < 5u) return MSGPACK_ERR_OVERFLOW;
    out[0] = MP_TAG_ARRAY32;
    mp_wr_u32_be(out + 1, count);
    return 5;
}

WASM_EXPORT int32_t msgpack_encode_map_header(BYTE *out, uint32_t cap, uint32_t count) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (count <= 15u) {
        if (cap < 1u) return MSGPACK_ERR_OVERFLOW;
        out[0] = (BYTE)(0x80u | count);
        return 1;
    }
    if (count <= 0xFFFFu) {
        if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_MAP16;
        mp_wr_u16_be(out + 1, (uint16_t)count);
        return 3;
    }
    if (cap < 5u) return MSGPACK_ERR_OVERFLOW;
    out[0] = MP_TAG_MAP32;
    mp_wr_u32_be(out + 1, count);
    return 5;
}

WASM_EXPORT int32_t msgpack_encode_ext_header(
    BYTE *out,
    uint32_t cap,
    uint32_t len,
    BYTE ext_type
) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    switch (len) {
        case 1u:
            if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_FIXEXT1;
            out[1] = ext_type;
            return 2;
        case 2u:
            if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_FIXEXT2;
            out[1] = ext_type;
            return 2;
        case 4u:
            if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_FIXEXT4;
            out[1] = ext_type;
            return 2;
        case 8u:
            if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_FIXEXT8;
            out[1] = ext_type;
            return 2;
        case 16u:
            if (cap < 2u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_FIXEXT16;
            out[1] = ext_type;
            return 2;
        default:
            break;
    }
    if (len <= 0xFFu) {
        if (cap < 3u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_EXT8;
        out[1] = (BYTE)len;
        out[2] = ext_type;
        return 3;
    }
    if (len <= 0xFFFFu) {
        if (cap < 4u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_EXT16;
        mp_wr_u16_be(out + 1, (uint16_t)len);
        out[3] = ext_type;
        return 4;
    }
    if (cap < 6u) return MSGPACK_ERR_OVERFLOW;
    out[0] = MP_TAG_EXT32;
    mp_wr_u32_be(out + 1, len);
    out[5] = ext_type;
    return 6;
}

WASM_EXPORT int32_t msgpack_encode_ext(
    BYTE *out,
    uint32_t cap,
    BYTE ext_type,
    const BYTE *data,
    uint32_t len
) {
    int32_t hlen;
    if (out == NULL || (data == NULL && len != 0u)) {
        return MSGPACK_ERR_BADARGS;
    }
    hlen = msgpack_encode_ext_header(out, cap, len, ext_type);
    if (hlen < 0) {
        return hlen;
    }
    if (len > cap - (uint32_t)hlen) {
        return MSGPACK_ERR_OVERFLOW;
    }
    if (len > 0u) {
        mp_copy_bytes(out + (uint32_t)hlen, data, len);
    }
    if ((uint64_t)(uint32_t)hlen + (uint64_t)len > 0x7FFFFFFFull) {
        return MSGPACK_ERR_OVERFLOW;
    }
    return hlen + (int32_t)len;
}

WASM_EXPORT int32_t msgpack_encode_timestamp(
    BYTE *out,
    uint32_t cap,
    int64_t seconds,
    uint32_t nanoseconds
) {
    if (out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (nanoseconds >= 1000000000u) {
        return MSGPACK_ERR_RANGE;
    }
    if (seconds >= 0 && (uint64_t)seconds <= 0x3FFFFFFFFull) {
        if (nanoseconds == 0u && (uint64_t)seconds <= 0xFFFFFFFFull) {
            if (cap < 6u) return MSGPACK_ERR_OVERFLOW;
            out[0] = MP_TAG_FIXEXT4;
            out[1] = MP_EXT_TIMESTAMP;
            mp_wr_u32_be(out + 2, (uint32_t)seconds);
            return 6;
        }
        if (cap < 10u) return MSGPACK_ERR_OVERFLOW;
        out[0] = MP_TAG_FIXEXT8;
        out[1] = MP_EXT_TIMESTAMP;
        mp_wr_u64_be(out + 2, ((uint64_t)nanoseconds << 34) | (uint64_t)seconds);
        return 10;
    }
    if (cap < 15u) return MSGPACK_ERR_OVERFLOW;
    out[0] = MP_TAG_EXT8;
    out[1] = 12u;
    out[2] = MP_EXT_TIMESTAMP;
    mp_wr_u32_be(out + 3, nanoseconds);
    mp_wr_u64_be(out + 7, (uint64_t)seconds);
    return 15;
}

/* ---- Streaming cursor writers ---- */

INTERNAL int32_t mp_cursor_commit_write(MsgpackCursor *c, int32_t n) {
    if (n < 0) {
        return n;
    }
    c->pos += (uint32_t)n;
    return n;
}

WASM_EXPORT int32_t msgpack_write_nil(MsgpackCursor *c) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_nil((BYTE *)c->buf + c->pos, c->len - c->pos));
}

WASM_EXPORT int32_t msgpack_write_bool(MsgpackCursor *c, BYTE val) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_bool((BYTE *)c->buf + c->pos, c->len - c->pos, val));
}

WASM_EXPORT int32_t msgpack_write_uint(MsgpackCursor *c, uint64_t val) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_uint((BYTE *)c->buf + c->pos, c->len - c->pos, val));
}

WASM_EXPORT int32_t msgpack_write_int(MsgpackCursor *c, int64_t val) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_int((BYTE *)c->buf + c->pos, c->len - c->pos, val));
}

WASM_EXPORT int32_t msgpack_write_float32(MsgpackCursor *c, float val) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_float32((BYTE *)c->buf + c->pos, c->len - c->pos, val));
}

WASM_EXPORT int32_t msgpack_write_float64(MsgpackCursor *c, double val) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_float64((BYTE *)c->buf + c->pos, c->len - c->pos, val));
}

WASM_EXPORT int32_t msgpack_write_str(MsgpackCursor *c, const BYTE *src, uint32_t len) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_str((BYTE *)c->buf + c->pos, c->len - c->pos, src, len));
}

WASM_EXPORT int32_t msgpack_write_bin(MsgpackCursor *c, const BYTE *src, uint32_t len) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_bin((BYTE *)c->buf + c->pos, c->len - c->pos, src, len));
}

WASM_EXPORT int32_t msgpack_write_array_header(MsgpackCursor *c, uint32_t count) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_array_header((BYTE *)c->buf + c->pos, c->len - c->pos, count));
}

WASM_EXPORT int32_t msgpack_write_map_header(MsgpackCursor *c, uint32_t count) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_map_header((BYTE *)c->buf + c->pos, c->len - c->pos, count));
}

WASM_EXPORT int32_t msgpack_write_ext(
    MsgpackCursor *c,
    BYTE ext_type,
    const BYTE *data,
    uint32_t len
) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(c, msgpack_encode_ext((BYTE *)c->buf + c->pos, c->len - c->pos, ext_type, data, len));
}

WASM_EXPORT int32_t msgpack_write_timestamp(
    MsgpackCursor *c,
    int64_t seconds,
    uint32_t nanoseconds
) {
    if (c == NULL || c->buf == NULL || c->pos > c->len) return MSGPACK_ERR_BADARGS;
    return mp_cursor_commit_write(
        c,
        msgpack_encode_timestamp((BYTE *)c->buf + c->pos, c->len - c->pos, seconds, nanoseconds)
    );
}

/* ---- Bounds-checked single-header / value decoder ---- */

WASM_EXPORT int32_t msgpack_decode_value(
    const BYTE *buf,
    uint32_t len,
    uint32_t off,
    MsgpackValue *out
) {
    BYTE tag;
    uint32_t rem;
    uint32_t n;
    uint32_t p_off;

    if (buf == NULL || out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    if (off >= len) {
        return MSGPACK_ERR_TRUNCATED;
    }

    mp_zero_bytes((BYTE *)out, (uint32_t)sizeof(MsgpackValue));
    tag = buf[off];
    rem = len - off;
    out->tag = tag;
    out->start_off = off;

    /* Positive fixint: 0x00..0x7F */
    if (tag <= 0x7Fu) {
        out->type = MP_TYPE_UINT;
        out->raw_u64 = (uint64_t)tag;
        out->next_off = off + 1u;
        return MSGPACK_OK;
    }

    /* Fixmap: 0x80..0x8F */
    if (tag <= 0x8Fu) {
        out->type = MP_TYPE_MAP;
        out->count_or_len = (uint32_t)(tag & 0x0Fu);
        out->payload_off = off + 1u;
        out->next_off = off + 1u;
        return MSGPACK_OK;
    }

    /* Fixarray: 0x90..0x9F */
    if (tag <= 0x9Fu) {
        out->type = MP_TYPE_ARRAY;
        out->count_or_len = (uint32_t)(tag & 0x0Fu);
        out->payload_off = off + 1u;
        out->next_off = off + 1u;
        return MSGPACK_OK;
    }

    /* Fixstr: 0xA0..0xBF */
    if (tag <= 0xBFu) {
        n = (uint32_t)(tag & 0x1Fu);
        p_off = off + 1u;
        if (n > len - p_off) {
            return MSGPACK_ERR_TRUNCATED;
        }
        out->type = MP_TYPE_STR;
        out->payload_off = p_off;
        out->count_or_len = n;
        out->next_off = p_off + n;
        return MSGPACK_OK;
    }

    /* Negative fixint: 0xE0..0xFF */
    if (tag >= 0xE0u) {
        out->type = MP_TYPE_INT;
        out->raw_u64 = (uint64_t)(int64_t)(int8_t)tag;
        out->next_off = off + 1u;
        return MSGPACK_OK;
    }

    switch (tag) {
        case MP_TAG_NIL:
            out->type = MP_TYPE_NIL;
            out->next_off = off + 1u;
            return MSGPACK_OK;

        case MP_TAG_UNUSED:
            return MSGPACK_ERR_INVALID_FORMAT;

        case MP_TAG_FALSE:
            out->type = MP_TYPE_BOOL;
            out->bool_val = 0u;
            out->next_off = off + 1u;
            return MSGPACK_OK;

        case MP_TAG_TRUE:
            out->type = MP_TYPE_BOOL;
            out->bool_val = 1u;
            out->next_off = off + 1u;
            return MSGPACK_OK;

        case MP_TAG_BIN8:
            if (rem < 2u) return MSGPACK_ERR_TRUNCATED;
            n = (uint32_t)buf[off + 1u];
            p_off = off + 2u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_BIN;
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_BIN16:
            if (rem < 3u) return MSGPACK_ERR_TRUNCATED;
            n = (uint32_t)mp_rd_u16_be(buf + off + 1u);
            p_off = off + 3u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_BIN;
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_BIN32:
            if (rem < 5u) return MSGPACK_ERR_TRUNCATED;
            n = mp_rd_u32_be(buf + off + 1u);
            p_off = off + 5u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_BIN;
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_EXT8:
            if (rem < 3u) return MSGPACK_ERR_TRUNCATED;
            n = (uint32_t)buf[off + 1u];
            p_off = off + 3u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_EXT;
            out->ext_type = buf[off + 2u];
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_EXT16:
            if (rem < 4u) return MSGPACK_ERR_TRUNCATED;
            n = (uint32_t)mp_rd_u16_be(buf + off + 1u);
            p_off = off + 4u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_EXT;
            out->ext_type = buf[off + 3u];
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_EXT32:
            if (rem < 6u) return MSGPACK_ERR_TRUNCATED;
            n = mp_rd_u32_be(buf + off + 1u);
            p_off = off + 6u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_EXT;
            out->ext_type = buf[off + 5u];
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_FLOAT32:
            if (rem < 5u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_FLOAT32;
            out->raw_u64 = (uint64_t)mp_rd_u32_be(buf + off + 1u);
            out->next_off = off + 5u;
            return MSGPACK_OK;

        case MP_TAG_FLOAT64:
            if (rem < 9u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_FLOAT64;
            out->raw_u64 = mp_rd_u64_be(buf + off + 1u);
            out->next_off = off + 9u;
            return MSGPACK_OK;

        case MP_TAG_UINT8:
            if (rem < 2u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_UINT;
            out->raw_u64 = (uint64_t)buf[off + 1u];
            out->next_off = off + 2u;
            return MSGPACK_OK;

        case MP_TAG_UINT16:
            if (rem < 3u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_UINT;
            out->raw_u64 = (uint64_t)mp_rd_u16_be(buf + off + 1u);
            out->next_off = off + 3u;
            return MSGPACK_OK;

        case MP_TAG_UINT32:
            if (rem < 5u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_UINT;
            out->raw_u64 = (uint64_t)mp_rd_u32_be(buf + off + 1u);
            out->next_off = off + 5u;
            return MSGPACK_OK;

        case MP_TAG_UINT64:
            if (rem < 9u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_UINT;
            out->raw_u64 = mp_rd_u64_be(buf + off + 1u);
            out->next_off = off + 9u;
            return MSGPACK_OK;

        case MP_TAG_INT8:
            if (rem < 2u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_INT;
            out->raw_u64 = (uint64_t)(int64_t)(int8_t)buf[off + 1u];
            out->next_off = off + 2u;
            return MSGPACK_OK;

        case MP_TAG_INT16:
            if (rem < 3u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_INT;
            out->raw_u64 = (uint64_t)(int64_t)(int16_t)mp_rd_u16_be(buf + off + 1u);
            out->next_off = off + 3u;
            return MSGPACK_OK;

        case MP_TAG_INT32:
            if (rem < 5u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_INT;
            out->raw_u64 = (uint64_t)(int64_t)(int32_t)mp_rd_u32_be(buf + off + 1u);
            out->next_off = off + 5u;
            return MSGPACK_OK;

        case MP_TAG_INT64:
            if (rem < 9u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_INT;
            out->raw_u64 = mp_rd_u64_be(buf + off + 1u);
            out->next_off = off + 9u;
            return MSGPACK_OK;

        case MP_TAG_FIXEXT1:
            n = 1u;
            goto decode_fixext;
        case MP_TAG_FIXEXT2:
            n = 2u;
            goto decode_fixext;
        case MP_TAG_FIXEXT4:
            n = 4u;
            goto decode_fixext;
        case MP_TAG_FIXEXT8:
            n = 8u;
            goto decode_fixext;
        case MP_TAG_FIXEXT16:
            n = 16u;
decode_fixext:
            if (rem < 2u) return MSGPACK_ERR_TRUNCATED;
            p_off = off + 2u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_EXT;
            out->ext_type = buf[off + 1u];
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_STR8:
            if (rem < 2u) return MSGPACK_ERR_TRUNCATED;
            n = (uint32_t)buf[off + 1u];
            p_off = off + 2u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_STR;
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_STR16:
            if (rem < 3u) return MSGPACK_ERR_TRUNCATED;
            n = (uint32_t)mp_rd_u16_be(buf + off + 1u);
            p_off = off + 3u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_STR;
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_STR32:
            if (rem < 5u) return MSGPACK_ERR_TRUNCATED;
            n = mp_rd_u32_be(buf + off + 1u);
            p_off = off + 5u;
            if (n > len - p_off) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_STR;
            out->payload_off = p_off;
            out->count_or_len = n;
            out->next_off = p_off + n;
            return MSGPACK_OK;

        case MP_TAG_ARRAY16:
            if (rem < 3u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_ARRAY;
            out->count_or_len = (uint32_t)mp_rd_u16_be(buf + off + 1u);
            out->payload_off = off + 3u;
            out->next_off = off + 3u;
            return MSGPACK_OK;

        case MP_TAG_ARRAY32:
            if (rem < 5u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_ARRAY;
            out->count_or_len = mp_rd_u32_be(buf + off + 1u);
            out->payload_off = off + 5u;
            out->next_off = off + 5u;
            return MSGPACK_OK;

        case MP_TAG_MAP16:
            if (rem < 3u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_MAP;
            out->count_or_len = (uint32_t)mp_rd_u16_be(buf + off + 1u);
            out->payload_off = off + 3u;
            out->next_off = off + 3u;
            return MSGPACK_OK;

        case MP_TAG_MAP32:
            if (rem < 5u) return MSGPACK_ERR_TRUNCATED;
            out->type = MP_TYPE_MAP;
            out->count_or_len = mp_rd_u32_be(buf + off + 1u);
            out->payload_off = off + 5u;
            out->next_off = off + 5u;
            return MSGPACK_OK;

        default:
            return MSGPACK_ERR_INVALID_FORMAT;
    }
}

/* ---- Streaming cursor readers ---- */

WASM_EXPORT int32_t msgpack_read_value(MsgpackCursor *c, MsgpackValue *out) {
    int32_t rc;
    if (c == NULL || out == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = msgpack_decode_value(c->buf, c->len, c->pos, out);
    if (rc == MSGPACK_OK) {
        c->pos = out->next_off;
    }
    return rc;
}

WASM_EXPORT int32_t msgpack_read_nil(MsgpackCursor *c) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_NIL) return MSGPACK_ERR_TYPE_MISMATCH;
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_bool(MsgpackCursor *c, BYTE *out_val) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_val == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_BOOL) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_val = v.bool_val;
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_uint(MsgpackCursor *c, uint64_t *out_val) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_val == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type == MP_TYPE_UINT) {
        *out_val = v.raw_u64;
        c->pos = v.next_off;
        return MSGPACK_OK;
    }
    if (v.type == MP_TYPE_INT) {
        int64_t sv = (int64_t)v.raw_u64;
        if (sv < 0) return MSGPACK_ERR_RANGE;
        *out_val = (uint64_t)sv;
        c->pos = v.next_off;
        return MSGPACK_OK;
    }
    return MSGPACK_ERR_TYPE_MISMATCH;
}

WASM_EXPORT int32_t msgpack_read_int(MsgpackCursor *c, int64_t *out_val) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_val == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type == MP_TYPE_INT) {
        *out_val = (int64_t)v.raw_u64;
        c->pos = v.next_off;
        return MSGPACK_OK;
    }
    if (v.type == MP_TYPE_UINT) {
        if (v.raw_u64 > 0x7FFFFFFFFFFFFFFFull) return MSGPACK_ERR_RANGE;
        *out_val = (int64_t)v.raw_u64;
        c->pos = v.next_off;
        return MSGPACK_OK;
    }
    return MSGPACK_ERR_TYPE_MISMATCH;
}

WASM_EXPORT int32_t msgpack_read_float32(MsgpackCursor *c, float *out_val) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_val == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_FLOAT32) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_val = mp_u32_to_f32((uint32_t)v.raw_u64);
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_float64(MsgpackCursor *c, double *out_val) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_val == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type == MP_TYPE_FLOAT64) {
        *out_val = mp_u64_to_f64(v.raw_u64);
        c->pos = v.next_off;
        return MSGPACK_OK;
    }
    if (v.type == MP_TYPE_FLOAT32) {
        *out_val = (double)mp_u32_to_f32((uint32_t)v.raw_u64);
        c->pos = v.next_off;
        return MSGPACK_OK;
    }
    return MSGPACK_ERR_TYPE_MISMATCH;
}

WASM_EXPORT int32_t msgpack_read_number_as_double(MsgpackCursor *c, double *out_val) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_val == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type == MP_TYPE_FLOAT64) {
        *out_val = mp_u64_to_f64(v.raw_u64);
    } else if (v.type == MP_TYPE_FLOAT32) {
        *out_val = (double)mp_u32_to_f32((uint32_t)v.raw_u64);
    } else if (v.type == MP_TYPE_UINT) {
        *out_val = (double)v.raw_u64;
    } else if (v.type == MP_TYPE_INT) {
        *out_val = (double)(int64_t)v.raw_u64;
    } else {
        return MSGPACK_ERR_TYPE_MISMATCH;
    }
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_str_header(
    MsgpackCursor *c,
    uint32_t *out_len,
    uint32_t *out_payload_off
) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_len == NULL || out_payload_off == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_STR) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_len = v.count_or_len;
    *out_payload_off = v.payload_off;
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_str_copy(
    MsgpackCursor *c,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t *out_len
) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || (dst == NULL && dst_cap != 0u) || out_len == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_STR) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_len = v.count_or_len;
    if (v.count_or_len > dst_cap) return MSGPACK_ERR_OVERFLOW;
    if (v.count_or_len > 0u) {
        mp_copy_bytes(dst, c->buf + v.payload_off, v.count_or_len);
    }
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_bin_header(
    MsgpackCursor *c,
    uint32_t *out_len,
    uint32_t *out_payload_off
) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_len == NULL || out_payload_off == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_BIN) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_len = v.count_or_len;
    *out_payload_off = v.payload_off;
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_bin_copy(
    MsgpackCursor *c,
    BYTE *dst,
    uint32_t dst_cap,
    uint32_t *out_len
) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || (dst == NULL && dst_cap != 0u) || out_len == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_BIN) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_len = v.count_or_len;
    if (v.count_or_len > dst_cap) return MSGPACK_ERR_OVERFLOW;
    if (v.count_or_len > 0u) {
        mp_copy_bytes(dst, c->buf + v.payload_off, v.count_or_len);
    }
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_array_header(MsgpackCursor *c, uint32_t *out_count) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_count == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_ARRAY) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_count = v.count_or_len;
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_map_header(MsgpackCursor *c, uint32_t *out_count) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_count == NULL) return MSGPACK_ERR_BADARGS;
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_MAP) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_count = v.count_or_len;
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_ext_header(
    MsgpackCursor *c,
    BYTE *out_ext_type,
    uint32_t *out_len,
    uint32_t *out_payload_off
) {
    MsgpackValue v;
    int32_t rc;
    if (c == NULL || out_ext_type == NULL || out_len == NULL || out_payload_off == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_EXT) return MSGPACK_ERR_TYPE_MISMATCH;
    *out_ext_type = v.ext_type;
    *out_len = v.count_or_len;
    *out_payload_off = v.payload_off;
    c->pos = v.next_off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_read_timestamp(
    MsgpackCursor *c,
    int64_t *out_seconds,
    uint32_t *out_nanoseconds
) {
    MsgpackValue v;
    int32_t rc;
    const BYTE *p;
    int64_t sec;
    uint32_t nsec;

    if (c == NULL || out_seconds == NULL || out_nanoseconds == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = msgpack_decode_value(c->buf, c->len, c->pos, &v);
    if (rc != MSGPACK_OK) return rc;
    if (v.type != MP_TYPE_EXT || v.ext_type != MP_EXT_TIMESTAMP) {
        return MSGPACK_ERR_TYPE_MISMATCH;
    }
    p = c->buf + v.payload_off;
    if (v.count_or_len == 4u) {
        sec = (int64_t)mp_rd_u32_be(p);
        nsec = 0u;
    } else if (v.count_or_len == 8u) {
        uint64_t raw = mp_rd_u64_be(p);
        nsec = (uint32_t)(raw >> 34);
        sec = (int64_t)(raw & 0x3FFFFFFFFull);
    } else if (v.count_or_len == 12u) {
        nsec = mp_rd_u32_be(p);
        sec = (int64_t)mp_rd_u64_be(p + 4u);
    } else {
        return MSGPACK_ERR_INVALID_FORMAT;
    }
    if (nsec >= 1000000000u) {
        return MSGPACK_ERR_RANGE;
    }
    *out_seconds = sec;
    *out_nanoseconds = nsec;
    c->pos = v.next_off;
    return MSGPACK_OK;
}

/* ---- Iterative recursive skip with nesting depth limit ---- */

INTERNAL int32_t mp_walk_value(
    const BYTE *buf,
    uint32_t len,
    uint32_t off,
    uint32_t max_depth,
    uint32_t *out_end_off,
    MsgpackStats *stats
) {
    uint32_t limit = mp_normalize_depth(max_depth);
    uint32_t sp = 0u;
    uint32_t pos = off;

    if (buf == NULL) {
        return MSGPACK_ERR_BADARGS;
    }

    for (;;) {
        MsgpackValue v;
        int32_t rc = msgpack_decode_value(buf, len, pos, &v);
        if (rc != MSGPACK_OK) {
            if (stats != NULL) {
                stats->error_offset = pos;
            }
            return rc;
        }

        if (stats != NULL) {
            stats->value_count += 1u;
            if (v.type < MP_TYPE_COUNT) {
                stats->type_counts[v.type] += 1u;
            }
        }

        pos = v.next_off;

        if (v.type == MP_TYPE_ARRAY) {
            if (v.count_or_len > len - pos) {
                if (stats != NULL) stats->error_offset = v.start_off;
                return MSGPACK_ERR_TRUNCATED;
            }
            if (v.count_or_len > 0u) {
                if (sp >= limit) {
                    if (stats != NULL) stats->error_offset = v.start_off;
                    return MSGPACK_ERR_DEPTH_LIMIT;
                }
                g_mp_stack[sp].remaining = v.count_or_len;
                g_mp_stack[sp].is_map_pair = 0u;
                sp += 1u;
                if (stats != NULL && sp > stats->max_depth_seen) {
                    stats->max_depth_seen = sp;
                }
                continue;
            }
        } else if (v.type == MP_TYPE_MAP) {
            if (v.count_or_len > (len - pos) / 2u) {
                if (stats != NULL) stats->error_offset = v.start_off;
                return MSGPACK_ERR_TRUNCATED;
            }
            if (v.count_or_len > 0u) {
                if (sp >= limit) {
                    if (stats != NULL) stats->error_offset = v.start_off;
                    return MSGPACK_ERR_DEPTH_LIMIT;
                }
                g_mp_stack[sp].remaining = v.count_or_len;
                g_mp_stack[sp].is_map_pair = 2u; /* 2 items per pair: key then value */
                sp += 1u;
                if (stats != NULL && sp > stats->max_depth_seen) {
                    stats->max_depth_seen = sp;
                }
                continue;
            }
        }

        while (sp > 0u) {
            MpStackFrame *top = &g_mp_stack[sp - 1u];
            if (top->is_map_pair == 2u) {
                /* Finished key; next item is value. */
                top->is_map_pair = 1u;
                break;
            }
            if (top->is_map_pair == 1u) {
                /* Finished value of a pair. */
                top->remaining -= 1u;
                if (top->remaining > 0u) {
                    top->is_map_pair = 2u;
                    break;
                }
                sp -= 1u;
            } else {
                /* Array element finished. */
                top->remaining -= 1u;
                if (top->remaining > 0u) {
                    break;
                }
                sp -= 1u;
            }
        }

        if (sp == 0u) {
            if (out_end_off != NULL) {
                *out_end_off = pos;
            }
            return MSGPACK_OK;
        }
    }
}

WASM_EXPORT int32_t msgpack_skip_value(
    const BYTE *buf,
    uint32_t len,
    uint32_t off,
    uint32_t max_depth,
    uint32_t *out_end_off
) {
    return mp_walk_value(buf, len, off, max_depth, out_end_off, NULL);
}

WASM_EXPORT int32_t msgpack_value_span(
    const BYTE *buf,
    uint32_t len,
    uint32_t off,
    uint32_t max_depth,
    uint32_t *out_size
) {
    uint32_t end_off = 0u;
    int32_t rc;
    if (out_size == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = mp_walk_value(buf, len, off, max_depth, &end_off, NULL);
    if (rc != MSGPACK_OK) {
        return rc;
    }
    *out_size = end_off - off;
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_cursor_skip(MsgpackCursor *c, uint32_t max_depth) {
    uint32_t end_off = 0u;
    int32_t rc;
    if (c == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = mp_walk_value(c->buf, c->len, c->pos, max_depth, &end_off, NULL);
    if (rc == MSGPACK_OK) {
        c->pos = end_off;
    }
    return rc;
}

/* ---- Validator API ---- */

WASM_EXPORT int32_t msgpack_validate(
    const BYTE *buf,
    uint32_t len,
    uint32_t max_depth,
    MsgpackStats *out_stats
) {
    MsgpackStats local_stats;
    MsgpackStats *st = (out_stats != NULL) ? out_stats : &local_stats;
    uint32_t end_off = 0u;
    int32_t rc;

    if (buf == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    mp_zero_bytes((BYTE *)st, (uint32_t)sizeof(MsgpackStats));
    if (len == 0u) {
        return MSGPACK_ERR_TRUNCATED;
    }
    rc = mp_walk_value(buf, len, 0u, max_depth, &end_off, st);
    st->bytes_consumed = end_off;
    if (rc != MSGPACK_OK) {
        return rc;
    }
    if (end_off != len) {
        st->error_offset = end_off;
        return MSGPACK_ERR_TRAILING_BYTES;
    }
    return MSGPACK_OK;
}

WASM_EXPORT int32_t msgpack_validate_stream(
    const BYTE *buf,
    uint32_t len,
    uint32_t max_depth,
    MsgpackStats *out_stats
) {
    MsgpackStats local_stats;
    MsgpackStats *st = (out_stats != NULL) ? out_stats : &local_stats;
    uint32_t pos = 0u;

    if (buf == NULL && len != 0u) {
        return MSGPACK_ERR_BADARGS;
    }
    mp_zero_bytes((BYTE *)st, (uint32_t)sizeof(MsgpackStats));
    while (pos < len) {
        uint32_t end_off = 0u;
        int32_t rc = mp_walk_value(buf, len, pos, max_depth, &end_off, st);
        st->bytes_consumed = end_off;
        if (rc != MSGPACK_OK) {
            return rc;
        }
        pos = end_off;
    }
    st->bytes_consumed = pos;
    return MSGPACK_OK;
}

/* ---- Map string-key lookup and array indexing ---- */

WASM_EXPORT int32_t msgpack_map_find_key(
    const BYTE *buf,
    uint32_t len,
    uint32_t map_off,
    const BYTE *key,
    uint32_t key_len,
    uint32_t max_depth,
    uint32_t *out_val_off
) {
    MsgpackValue map_v;
    uint32_t pos;
    uint32_t i;
    uint32_t limit = mp_normalize_depth(max_depth);
    int32_t rc;

    if (buf == NULL || out_val_off == NULL || (key == NULL && key_len != 0u)) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = msgpack_decode_value(buf, len, map_off, &map_v);
    if (rc != MSGPACK_OK) {
        return rc;
    }
    if (map_v.type != MP_TYPE_MAP) {
        return MSGPACK_ERR_TYPE_MISMATCH;
    }
    pos = map_v.next_off;
    if (map_v.count_or_len > (len - pos) / 2u) {
        return MSGPACK_ERR_TRUNCATED;
    }
    if (limit == 0u) {
        return MSGPACK_ERR_DEPTH_LIMIT;
    }

    for (i = 0u; i < map_v.count_or_len; ++i) {
        MsgpackValue kv;
        uint32_t val_off;
        uint32_t next_off = 0u;

        rc = msgpack_decode_value(buf, len, pos, &kv);
        if (rc != MSGPACK_OK) {
            return rc;
        }
        if (kv.type == MP_TYPE_STR) {
            val_off = kv.next_off;
            if (kv.count_or_len == key_len &&
                (key_len == 0u || mp_bytes_equal(buf + kv.payload_off, key, key_len))) {
                /* Verify value offset is in bounds before returning. */
                if (val_off >= len) {
                    return MSGPACK_ERR_TRUNCATED;
                }
                *out_val_off = val_off;
                return MSGPACK_OK;
            }
            pos = val_off;
        } else {
            rc = mp_walk_value(buf, len, pos, limit, &next_off, NULL);
            if (rc != MSGPACK_OK) {
                return rc;
            }
            pos = next_off;
        }

        rc = mp_walk_value(buf, len, pos, limit, &next_off, NULL);
        if (rc != MSGPACK_OK) {
            return rc;
        }
        pos = next_off;
    }

    return MSGPACK_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t msgpack_map_find_key_value(
    const BYTE *buf,
    uint32_t len,
    uint32_t map_off,
    const BYTE *key,
    uint32_t key_len,
    uint32_t max_depth,
    MsgpackValue *out_val
) {
    uint32_t val_off = 0u;
    int32_t rc;
    if (out_val == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = msgpack_map_find_key(buf, len, map_off, key, key_len, max_depth, &val_off);
    if (rc != MSGPACK_OK) {
        return rc;
    }
    return msgpack_decode_value(buf, len, val_off, out_val);
}

WASM_EXPORT int32_t msgpack_array_get_offset(
    const BYTE *buf,
    uint32_t len,
    uint32_t arr_off,
    uint32_t index,
    uint32_t max_depth,
    uint32_t *out_elem_off
) {
    MsgpackValue arr_v;
    uint32_t pos;
    uint32_t i;
    uint32_t limit = mp_normalize_depth(max_depth);
    int32_t rc;

    if (buf == NULL || out_elem_off == NULL) {
        return MSGPACK_ERR_BADARGS;
    }
    rc = msgpack_decode_value(buf, len, arr_off, &arr_v);
    if (rc != MSGPACK_OK) {
        return rc;
    }
    if (arr_v.type != MP_TYPE_ARRAY) {
        return MSGPACK_ERR_TYPE_MISMATCH;
    }
    if (index >= arr_v.count_or_len) {
        return MSGPACK_ERR_NOT_FOUND;
    }
    pos = arr_v.next_off;
    if (arr_v.count_or_len > len - pos) {
        return MSGPACK_ERR_TRUNCATED;
    }
    for (i = 0u; i < index; ++i) {
        uint32_t next_off = 0u;
        rc = mp_walk_value(buf, len, pos, limit, &next_off, NULL);
        if (rc != MSGPACK_OK) {
            return rc;
        }
        pos = next_off;
    }
    if (pos >= len) {
        return MSGPACK_ERR_TRUNCATED;
    }
    *out_elem_off = pos;
    return MSGPACK_OK;
}
