/*
 * Standalone wasm32 Protocol Buffers wire-format encoder, decoder, validator,
 * and field walker.
 *
 * Specifications implemented:
 * - Protocol Buffers Encoding (Wire Format, proto2 / proto3 / Edition 2023):
 *     - Base-128 LEB128 varint (1 to 10 bytes for uint64, rejecting >10 bytes
 *       and overflow bits on byte 10 > 0x01)
 *     - ZigZag encoding and decoding for sint32 and sint64
 *     - Field tag pack and unpack: (field_number << 3) | wire_type
 *       (valid field numbers 1..536870911, rejecting 0, plus reserved range
 *       helper for 19000..19999)
 *     - Wire types: 0 (VARINT), 1 (I64), 2 (LEN), 5 (I32), with strict mode
 *       rejecting deprecated/invalid 3 (SGROUP), 4 (EGROUP), 6, 7
 *     - Write and read helpers for scalars, fixed32/64, float/double, string,
 *       bytes, and length-delimited submessages
 *     - Packed repeated decoders for varint, sint32, sint64, fixed32, fixed64
 *     - Iterative depth-limited field skip (including balanced proto2 groups
 *       when enabled in non-strict mode) and message validator
 *     - Field lookup by number (Nth occurrence, last-wins, occurrence count)
 * - RFC 3629 strict UTF-8 validation helper for string fields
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

#define PB_ABI_VERSION          0x00010000u
#define PB_FIELD_NUM_MIN        1u
#define PB_FIELD_NUM_MAX        536870911u /* (1u << 29) - 1 */
#define PB_RESERVED_MIN         19000u
#define PB_RESERVED_MAX         19999u
#define PB_VARINT_MAX_BYTES     10u
#define PB_DEFAULT_MAX_DEPTH    64u
#define PB_HARD_MAX_DEPTH       256u
#define PB_IO_BUF_SIZE          16384u
#define PB_SCRATCH_SIZE         16384u

/* ---- Wire types ---- */

#define PB_WIRE_VARINT          0u
#define PB_WIRE_FIXED64         1u
#define PB_WIRE_LEN             2u
#define PB_WIRE_SGROUP          3u /* Deprecated proto2 start group */
#define PB_WIRE_EGROUP          4u /* Deprecated proto2 end group */
#define PB_WIRE_FIXED32         5u
#define PB_WIRE_INVALID6        6u
#define PB_WIRE_INVALID7        7u

/* ---- Validation and decoding flags ---- */

#define PB_FLAG_NONE                0x00u
#define PB_FLAG_STRICT_WIRE         0x01u /* Reject wire types 3, 4, 6, 7 */
#define PB_FLAG_ALLOW_GROUPS        0x02u /* Allow balanced 3/4 if not strict */
#define PB_FLAG_REJECT_RESERVED     0x04u /* Reject field numbers 19000..19999 */
#define PB_FLAG_CHECK_UTF8          0x08u /* Validate UTF-8 on string fields */
#define PB_FLAG_CANONICAL_VARINT    0x10u /* Reject redundant trailing 0x00 */

#define PB_FLAG_STRICT_DEFAULT      (PB_FLAG_STRICT_WIRE)

/* ---- Error codes ---- */

#define PB_OK                       0
#define PB_ERR_NULL                -1
#define PB_ERR_TRUNCATED           -2
#define PB_ERR_OVERFLOW            -3
#define PB_ERR_VARINT_OVERLONG     -4
#define PB_ERR_VARINT_BYTE10       -5
#define PB_ERR_INVALID_FIELD       -6
#define PB_ERR_RESERVED_FIELD      -7
#define PB_ERR_INVALID_WIRE        -8
#define PB_ERR_UNMATCHED_GROUP     -9
#define PB_ERR_DEPTH_LIMIT        -10
#define PB_ERR_LEN_OVERFLOW        -11
#define PB_ERR_WIRE_MISMATCH       -12
#define PB_ERR_NOT_FOUND           -13
#define PB_ERR_BAD_ARG             -14
#define PB_ERR_INVALID_UTF8        -15
#define PB_ERR_BAD_ALIGNMENT       -16
#define PB_ERR_TAG_OVERFLOW        -17

/* ---- Static buffers (no large stack allocations) ---- */

static uint8_t g_pb_io_buf[PB_IO_BUF_SIZE];
static uint8_t g_pb_scratch_buf[PB_SCRATCH_SIZE];
static uint32_t g_pb_group_stack[PB_HARD_MAX_DEPTH];
static uint32_t g_pb_last_lo = 0u;
static uint32_t g_pb_last_hi = 0u;

/* ---- ABI inspection and static buffer exports ---- */

WASM_EXPORT uint32_t pb_abi_version(void) {
    return PB_ABI_VERSION;
}

WASM_EXPORT uint8_t *pb_io_buf(void) {
    return g_pb_io_buf;
}

WASM_EXPORT uint32_t pb_io_buf_size(void) {
    return PB_IO_BUF_SIZE;
}

WASM_EXPORT uint8_t *pb_scratch_buf(void) {
    return g_pb_scratch_buf;
}

WASM_EXPORT uint32_t pb_scratch_buf_size(void) {
    return PB_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t pb_last_varint_lo(void) {
    return g_pb_last_lo;
}

WASM_EXPORT uint32_t pb_last_varint_hi(void) {
    return g_pb_last_hi;
}

/* ---- Freestanding byte copy helper (avoids clang memcpy emission) ---- */

static void pb_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

/* ---- Little-endian fixed-width helpers ---- */

static void pb_put_le32(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)(v & 0xFFu);
    dst[1] = (uint8_t)((v >> 8) & 0xFFu);
    dst[2] = (uint8_t)((v >> 16) & 0xFFu);
    dst[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t pb_get_le32(const uint8_t *src) {
    return ((uint32_t)src[0]) |
           ((uint32_t)src[1] << 8) |
           ((uint32_t)src[2] << 16) |
           ((uint32_t)src[3] << 24);
}

static void pb_put_le64(uint8_t *dst, uint64_t v) {
    pb_put_le32(dst, (uint32_t)(v & 0xFFFFFFFFu));
    pb_put_le32(dst + 4, (uint32_t)(v >> 32));
}

static uint64_t pb_get_le64(const uint8_t *src) {
    uint64_t lo = (uint64_t)pb_get_le32(src);
    uint64_t hi = (uint64_t)pb_get_le32(src + 4);
    return lo | (hi << 32);
}

/* ---- Float / double bit conversions (strict aliasing safe) ---- */

static uint32_t pb_float_to_bits(float f) {
    union {
        float f;
        uint32_t u;
    } cvt;
    cvt.f = f;
    return cvt.u;
}

static float pb_bits_to_float(uint32_t u) {
    union {
        float f;
        uint32_t u;
    } cvt;
    cvt.u = u;
    return cvt.f;
}

static uint64_t pb_double_to_bits(double d) {
    union {
        double d;
        uint64_t u;
    } cvt;
    cvt.d = d;
    return cvt.u;
}

static double pb_bits_to_double(uint64_t u) {
    union {
        double d;
        uint64_t u;
    } cvt;
    cvt.u = u;
    return cvt.d;
}

/* ---- RFC 3629 strict UTF-8 validator ---- */

WASM_EXPORT int32_t pb_validate_utf8(const uint8_t *buf, uint32_t len) {
    uint32_t i = 0u;
    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    while (i < len) {
        uint8_t b0 = buf[i];
        if (b0 < 0x80u) {
            i += 1u;
        } else if (b0 >= 0xC2u && b0 <= 0xDFu) {
            if (i + 1u >= len) {
                return PB_ERR_INVALID_UTF8;
            }
            if ((buf[i + 1u] & 0xC0u) != 0x80u) {
                return PB_ERR_INVALID_UTF8;
            }
            i += 2u;
        } else if (b0 >= 0xE0u && b0 <= 0xEFu) {
            uint8_t b1, b2;
            if (i + 2u >= len) {
                return PB_ERR_INVALID_UTF8;
            }
            b1 = buf[i + 1u];
            b2 = buf[i + 2u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
                return PB_ERR_INVALID_UTF8;
            }
            if (b0 == 0xE0u && b1 < 0xA0u) {
                return PB_ERR_INVALID_UTF8; /* overlong */
            }
            if (b0 == 0xEDu && b1 >= 0xA0u) {
                return PB_ERR_INVALID_UTF8; /* UTF-16 surrogate */
            }
            i += 3u;
        } else if (b0 >= 0xF0u && b0 <= 0xF4u) {
            uint8_t b1, b2, b3;
            if (i + 3u >= len) {
                return PB_ERR_INVALID_UTF8;
            }
            b1 = buf[i + 1u];
            b2 = buf[i + 2u];
            b3 = buf[i + 3u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
                return PB_ERR_INVALID_UTF8;
            }
            if (b0 == 0xF0u && b1 < 0x90u) {
                return PB_ERR_INVALID_UTF8; /* overlong */
            }
            if (b0 == 0xF4u && b1 > 0x8Fu) {
                return PB_ERR_INVALID_UTF8; /* > U+10FFFF */
            }
            i += 4u;
        } else {
            return PB_ERR_INVALID_UTF8;
        }
    }
    return PB_OK;
}

/* ---- LEB128 varint (1-10 bytes for uint64) ---- */

WASM_EXPORT uint32_t pb_varint_size(uint64_t val) {
    uint32_t n = 1u;
    while (val >= 0x80u) {
        val >>= 7;
        n++;
    }
    return n;
}

WASM_EXPORT int32_t pb_encode_varint64(uint8_t *out, uint32_t cap, uint64_t val) {
    uint32_t pos = 0u;
    if (out == NULL) {
        return PB_ERR_NULL;
    }
    while (val >= 0x80u) {
        if (pos >= cap) {
            return PB_ERR_OVERFLOW;
        }
        out[pos++] = (uint8_t)((val & 0x7Fu) | 0x80u);
        val >>= 7;
    }
    if (pos >= cap) {
        return PB_ERR_OVERFLOW;
    }
    out[pos++] = (uint8_t)(val & 0x7Fu);
    return (int32_t)pos;
}

WASM_EXPORT int32_t pb_decode_varint64(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint64_t *out_val,
    uint32_t *out_consumed
) {
    uint64_t result = 0u;
    uint32_t shift = 0u;
    uint32_t i;

    if (buf == NULL) {
        return PB_ERR_NULL;
    }
    if (offset >= len) {
        return PB_ERR_TRUNCATED;
    }

    for (i = 0u; i < PB_VARINT_MAX_BYTES; i++) {
        uint8_t b;
        if (offset + i >= len) {
            return PB_ERR_TRUNCATED;
        }
        b = buf[offset + i];
        if (i == 9u) {
            /* Byte 10 carries bit 63 only. Continuation bit or bits 1..6 are overflow. */
            if ((b & 0x80u) != 0u) {
                return PB_ERR_VARINT_OVERLONG;
            }
            if (b > 0x01u) {
                return PB_ERR_VARINT_BYTE10;
            }
            result |= ((uint64_t)b) << 63;
            g_pb_last_lo = (uint32_t)(result & 0xFFFFFFFFu);
            g_pb_last_hi = (uint32_t)(result >> 32);
            if (out_val != NULL) {
                *out_val = result;
            }
            if (out_consumed != NULL) {
                *out_consumed = 10u;
            }
            return PB_OK;
        }
        result |= ((uint64_t)(b & 0x7Fu)) << shift;
        if ((b & 0x80u) == 0u) {
            g_pb_last_lo = (uint32_t)(result & 0xFFFFFFFFu);
            g_pb_last_hi = (uint32_t)(result >> 32);
            if (out_val != NULL) {
                *out_val = result;
            }
            if (out_consumed != NULL) {
                *out_consumed = i + 1u;
            }
            return PB_OK;
        }
        shift += 7u;
    }

    return PB_ERR_VARINT_OVERLONG;
}

static int32_t pb_decode_varint64_checked(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t flags,
    uint64_t *out_val,
    uint32_t *out_consumed
) {
    uint64_t val = 0u;
    uint32_t consumed = 0u;
    int32_t rc = pb_decode_varint64(buf, len, offset, &val, &consumed);
    if (rc != PB_OK) {
        return rc;
    }
    if ((flags & PB_FLAG_CANONICAL_VARINT) != 0u && consumed > 1u) {
        if (buf[offset + consumed - 1u] == 0u) {
            return PB_ERR_VARINT_OVERLONG;
        }
    }
    if (out_val != NULL) {
        *out_val = val;
    }
    if (out_consumed != NULL) {
        *out_consumed = consumed;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_decode_varint_len(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset
) {
    uint32_t consumed = 0u;
    int32_t rc = pb_decode_varint64(buf, len, offset, NULL, &consumed);
    if (rc != PB_OK) {
        return rc;
    }
    return (int32_t)consumed;
}

WASM_EXPORT int32_t pb_encode_varint32(uint8_t *out, uint32_t cap, uint32_t val) {
    return pb_encode_varint64(out, cap, (uint64_t)val);
}

WASM_EXPORT int32_t pb_decode_varint32(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_val,
    uint32_t *out_consumed
) {
    uint64_t val = 0u;
    int32_t rc = pb_decode_varint64(buf, len, offset, &val, out_consumed);
    if (rc != PB_OK) {
        return rc;
    }
    if (val > 0xFFFFFFFFu) {
        return PB_ERR_OVERFLOW;
    }
    if (out_val != NULL) {
        *out_val = (uint32_t)val;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_encode_int32(uint8_t *out, uint32_t cap, int32_t val) {
    /* Negative int32 values are sign-extended to 64 bits (10-byte varint). */
    return pb_encode_varint64(out, cap, (uint64_t)(int64_t)val);
}

WASM_EXPORT int32_t pb_decode_int32(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    int32_t *out_val,
    uint32_t *out_consumed
) {
    uint64_t val = 0u;
    int32_t rc = pb_decode_varint64(buf, len, offset, &val, out_consumed);
    if (rc != PB_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = (int32_t)(uint32_t)(val & 0xFFFFFFFFu);
    }
    return PB_OK;
}

/* ---- ZigZag sint32 / sint64 encode and decode ---- */

WASM_EXPORT uint32_t pb_zigzag_encode32(int32_t val) {
    uint32_t uv = (uint32_t)val;
    uint32_t mask = (val < 0) ? 0xFFFFFFFFu : 0u;
    return (uv << 1) ^ mask;
}

WASM_EXPORT int32_t pb_zigzag_decode32(uint32_t z) {
    uint32_t mask = ((z & 1u) != 0u) ? 0xFFFFFFFFu : 0u;
    return (int32_t)((z >> 1) ^ mask);
}

WASM_EXPORT uint64_t pb_zigzag_encode64(int64_t val) {
    uint64_t uv = (uint64_t)val;
    uint64_t mask = (val < 0) ? 0xFFFFFFFFFFFFFFFFULL : 0ULL;
    return (uv << 1) ^ mask;
}

WASM_EXPORT int64_t pb_zigzag_decode64(uint64_t z) {
    uint64_t mask = ((z & 1ULL) != 0ULL) ? 0xFFFFFFFFFFFFFFFFULL : 0ULL;
    return (int64_t)((z >> 1) ^ mask);
}

WASM_EXPORT int32_t pb_encode_sint32(uint8_t *out, uint32_t cap, int32_t val) {
    return pb_encode_varint32(out, cap, pb_zigzag_encode32(val));
}

WASM_EXPORT int32_t pb_decode_sint32(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    int32_t *out_val,
    uint32_t *out_consumed
) {
    uint32_t z = 0u;
    int32_t rc = pb_decode_varint32(buf, len, offset, &z, out_consumed);
    if (rc != PB_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = pb_zigzag_decode32(z);
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_encode_sint64(uint8_t *out, uint32_t cap, int64_t val) {
    return pb_encode_varint64(out, cap, pb_zigzag_encode64(val));
}

WASM_EXPORT int32_t pb_decode_sint64(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    int64_t *out_val,
    uint32_t *out_consumed
) {
    uint64_t z = 0u;
    int32_t rc = pb_decode_varint64(buf, len, offset, &z, out_consumed);
    if (rc != PB_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = pb_zigzag_decode64(z);
    }
    return PB_OK;
}

/* ---- Field number and wire type validation ---- */

WASM_EXPORT uint32_t pb_is_valid_field_number(uint32_t field_num) {
    return (field_num >= PB_FIELD_NUM_MIN && field_num <= PB_FIELD_NUM_MAX) ? 1u : 0u;
}

WASM_EXPORT uint32_t pb_is_reserved_field_number(uint32_t field_num) {
    return (field_num >= PB_RESERVED_MIN && field_num <= PB_RESERVED_MAX) ? 1u : 0u;
}

WASM_EXPORT uint32_t pb_is_valid_wire_type(uint32_t wire_type, uint32_t flags) {
    switch (wire_type) {
        case PB_WIRE_VARINT:
        case PB_WIRE_FIXED64:
        case PB_WIRE_LEN:
        case PB_WIRE_FIXED32:
            return 1u;
        case PB_WIRE_SGROUP:
        case PB_WIRE_EGROUP:
            if ((flags & PB_FLAG_STRICT_WIRE) != 0u) {
                return 0u;
            }
            return ((flags & PB_FLAG_ALLOW_GROUPS) != 0u) ? 1u : 0u;
        default:
            return 0u;
    }
}

/* ---- Field tag pack / unpack ---- */

WASM_EXPORT uint32_t pb_make_tag(uint32_t field_num, uint32_t wire_type) {
    if (!pb_is_valid_field_number(field_num)) {
        return 0u;
    }
    if (wire_type > 7u) {
        return 0u;
    }
    return (field_num << 3) | wire_type;
}

WASM_EXPORT uint32_t pb_tag_field_number(uint32_t tag) {
    return tag >> 3;
}

WASM_EXPORT uint32_t pb_tag_wire_type(uint32_t tag) {
    return tag & 7u;
}

WASM_EXPORT int32_t pb_encode_tag(
    uint8_t *out,
    uint32_t cap,
    uint32_t field_num,
    uint32_t wire_type,
    uint32_t flags
) {
    uint32_t tag;
    if (out == NULL) {
        return PB_ERR_NULL;
    }
    if (!pb_is_valid_field_number(field_num)) {
        return PB_ERR_INVALID_FIELD;
    }
    if ((flags & PB_FLAG_REJECT_RESERVED) != 0u && pb_is_reserved_field_number(field_num)) {
        return PB_ERR_RESERVED_FIELD;
    }
    if (!pb_is_valid_wire_type(wire_type, flags)) {
        return PB_ERR_INVALID_WIRE;
    }
    tag = (field_num << 3) | wire_type;
    return pb_encode_varint32(out, cap, tag);
}

WASM_EXPORT int32_t pb_decode_tag(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t flags,
    uint32_t *out_field_num,
    uint32_t *out_wire_type,
    uint32_t *out_consumed
) {
    uint64_t raw = 0u;
    uint32_t consumed = 0u;
    uint32_t field_num;
    uint32_t wire_type;
    int32_t rc;

    rc = pb_decode_varint64_checked(buf, len, offset, flags, &raw, &consumed);
    if (rc != PB_OK) {
        return rc;
    }
    if (raw > 0xFFFFFFFFu) {
        return PB_ERR_TAG_OVERFLOW;
    }
    field_num = (uint32_t)(raw >> 3);
    wire_type = (uint32_t)(raw & 7u);

    if (!pb_is_valid_field_number(field_num)) {
        return PB_ERR_INVALID_FIELD;
    }
    if ((flags & PB_FLAG_REJECT_RESERVED) != 0u && pb_is_reserved_field_number(field_num)) {
        return PB_ERR_RESERVED_FIELD;
    }
    if (!pb_is_valid_wire_type(wire_type, flags)) {
        return PB_ERR_INVALID_WIRE;
    }

    if (out_field_num != NULL) {
        *out_field_num = field_num;
    }
    if (out_wire_type != NULL) {
        *out_wire_type = wire_type;
    }
    if (out_consumed != NULL) {
        *out_consumed = consumed;
    }
    return PB_OK;
}

/* ---- Write helpers (append at pos, return new pos or negative error) ---- */

WASM_EXPORT int32_t pb_write_varint_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    uint64_t val
) {
    int32_t n1, n2;
    if (out == NULL) {
        return PB_ERR_NULL;
    }
    if (pos > cap) {
        return PB_ERR_OVERFLOW;
    }
    n1 = pb_encode_tag(out + pos, cap - pos, field_num, PB_WIRE_VARINT, PB_FLAG_STRICT_DEFAULT);
    if (n1 < 0) {
        return n1;
    }
    pos += (uint32_t)n1;
    n2 = pb_encode_varint64(out + pos, cap - pos, val);
    if (n2 < 0) {
        return n2;
    }
    return (int32_t)(pos + (uint32_t)n2);
}

WASM_EXPORT int32_t pb_write_int32_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    int32_t val
) {
    return pb_write_varint_field(out, cap, pos, field_num, (uint64_t)(int64_t)val);
}

WASM_EXPORT int32_t pb_write_uint32_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    uint32_t val
) {
    return pb_write_varint_field(out, cap, pos, field_num, (uint64_t)val);
}

WASM_EXPORT int32_t pb_write_sint32_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    int32_t val
) {
    return pb_write_varint_field(out, cap, pos, field_num, (uint64_t)pb_zigzag_encode32(val));
}

WASM_EXPORT int32_t pb_write_sint64_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    int64_t val
) {
    return pb_write_varint_field(out, cap, pos, field_num, pb_zigzag_encode64(val));
}

WASM_EXPORT int32_t pb_write_bool_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    uint32_t val
) {
    return pb_write_varint_field(out, cap, pos, field_num, val ? 1ULL : 0ULL);
}

WASM_EXPORT int32_t pb_write_fixed32_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    uint32_t val
) {
    int32_t n1;
    if (out == NULL) {
        return PB_ERR_NULL;
    }
    if (pos > cap) {
        return PB_ERR_OVERFLOW;
    }
    n1 = pb_encode_tag(out + pos, cap - pos, field_num, PB_WIRE_FIXED32, PB_FLAG_STRICT_DEFAULT);
    if (n1 < 0) {
        return n1;
    }
    pos += (uint32_t)n1;
    if (cap - pos < 4u) {
        return PB_ERR_OVERFLOW;
    }
    pb_put_le32(out + pos, val);
    return (int32_t)(pos + 4u);
}

WASM_EXPORT int32_t pb_write_fixed64_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    uint64_t val
) {
    int32_t n1;
    if (out == NULL) {
        return PB_ERR_NULL;
    }
    if (pos > cap) {
        return PB_ERR_OVERFLOW;
    }
    n1 = pb_encode_tag(out + pos, cap - pos, field_num, PB_WIRE_FIXED64, PB_FLAG_STRICT_DEFAULT);
    if (n1 < 0) {
        return n1;
    }
    pos += (uint32_t)n1;
    if (cap - pos < 8u) {
        return PB_ERR_OVERFLOW;
    }
    pb_put_le64(out + pos, val);
    return (int32_t)(pos + 8u);
}

WASM_EXPORT int32_t pb_write_float_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    float val
) {
    return pb_write_fixed32_field(out, cap, pos, field_num, pb_float_to_bits(val));
}

WASM_EXPORT int32_t pb_write_double_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    double val
) {
    return pb_write_fixed64_field(out, cap, pos, field_num, pb_double_to_bits(val));
}

WASM_EXPORT int32_t pb_write_bytes_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    const uint8_t *data,
    uint32_t data_len
) {
    int32_t n1, n2;
    if (out == NULL) {
        return PB_ERR_NULL;
    }
    if (data_len > 0u && data == NULL) {
        return PB_ERR_NULL;
    }
    if (pos > cap) {
        return PB_ERR_OVERFLOW;
    }
    n1 = pb_encode_tag(out + pos, cap - pos, field_num, PB_WIRE_LEN, PB_FLAG_STRICT_DEFAULT);
    if (n1 < 0) {
        return n1;
    }
    pos += (uint32_t)n1;
    n2 = pb_encode_varint32(out + pos, cap - pos, data_len);
    if (n2 < 0) {
        return n2;
    }
    pos += (uint32_t)n2;
    if (cap - pos < data_len) {
        return PB_ERR_OVERFLOW;
    }
    if (data_len > 0u) {
        pb_copy_bytes(out + pos, data, data_len);
    }
    return (int32_t)(pos + data_len);
}

WASM_EXPORT int32_t pb_write_string_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    const uint8_t *str,
    uint32_t str_len,
    uint32_t check_utf8
) {
    if (check_utf8 != 0u) {
        int32_t rc = pb_validate_utf8(str, str_len);
        if (rc != PB_OK) {
            return rc;
        }
    }
    return pb_write_bytes_field(out, cap, pos, field_num, str, str_len);
}

WASM_EXPORT int32_t pb_write_submessage_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    const uint8_t *sub,
    uint32_t sub_len
) {
    return pb_write_bytes_field(out, cap, pos, field_num, sub, sub_len);
}

WASM_EXPORT int32_t pb_write_packed_varint64_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    const uint64_t *vals,
    uint32_t count
) {
    uint32_t payload_len = 0u;
    uint32_t i;
    int32_t n1, n2;

    if (out == NULL) {
        return PB_ERR_NULL;
    }
    if (count > 0u && vals == NULL) {
        return PB_ERR_NULL;
    }
    if (pos > cap) {
        return PB_ERR_OVERFLOW;
    }
    for (i = 0u; i < count; i++) {
        uint32_t s = pb_varint_size(vals[i]);
        if (payload_len > 0xFFFFFFFFu - s) {
            return PB_ERR_OVERFLOW;
        }
        payload_len += s;
    }
    n1 = pb_encode_tag(out + pos, cap - pos, field_num, PB_WIRE_LEN, PB_FLAG_STRICT_DEFAULT);
    if (n1 < 0) {
        return n1;
    }
    pos += (uint32_t)n1;
    n2 = pb_encode_varint32(out + pos, cap - pos, payload_len);
    if (n2 < 0) {
        return n2;
    }
    pos += (uint32_t)n2;
    if (cap - pos < payload_len) {
        return PB_ERR_OVERFLOW;
    }
    for (i = 0u; i < count; i++) {
        int32_t wn = pb_encode_varint64(out + pos, cap - pos, vals[i]);
        if (wn < 0) {
            return wn;
        }
        pos += (uint32_t)wn;
    }
    return (int32_t)pos;
}

WASM_EXPORT int32_t pb_write_packed_fixed32_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    const uint32_t *vals,
    uint32_t count
) {
    uint32_t payload_len;
    uint32_t i;
    int32_t n1, n2;

    if (out == NULL) {
        return PB_ERR_NULL;
    }
    if (count > 0u && vals == NULL) {
        return PB_ERR_NULL;
    }
    if (pos > cap) {
        return PB_ERR_OVERFLOW;
    }
    if (count > (0xFFFFFFFFu >> 2)) {
        return PB_ERR_OVERFLOW;
    }
    payload_len = count * 4u;
    n1 = pb_encode_tag(out + pos, cap - pos, field_num, PB_WIRE_LEN, PB_FLAG_STRICT_DEFAULT);
    if (n1 < 0) {
        return n1;
    }
    pos += (uint32_t)n1;
    n2 = pb_encode_varint32(out + pos, cap - pos, payload_len);
    if (n2 < 0) {
        return n2;
    }
    pos += (uint32_t)n2;
    if (cap - pos < payload_len) {
        return PB_ERR_OVERFLOW;
    }
    for (i = 0u; i < count; i++) {
        pb_put_le32(out + pos, vals[i]);
        pos += 4u;
    }
    return (int32_t)pos;
}

WASM_EXPORT int32_t pb_write_packed_fixed64_field(
    uint8_t *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t field_num,
    const uint64_t *vals,
    uint32_t count
) {
    uint32_t payload_len;
    uint32_t i;
    int32_t n1, n2;

    if (out == NULL) {
        return PB_ERR_NULL;
    }
    if (count > 0u && vals == NULL) {
        return PB_ERR_NULL;
    }
    if (pos > cap) {
        return PB_ERR_OVERFLOW;
    }
    if (count > (0xFFFFFFFFu >> 3)) {
        return PB_ERR_OVERFLOW;
    }
    payload_len = count * 8u;
    n1 = pb_encode_tag(out + pos, cap - pos, field_num, PB_WIRE_LEN, PB_FLAG_STRICT_DEFAULT);
    if (n1 < 0) {
        return n1;
    }
    pos += (uint32_t)n1;
    n2 = pb_encode_varint32(out + pos, cap - pos, payload_len);
    if (n2 < 0) {
        return n2;
    }
    pos += (uint32_t)n2;
    if (cap - pos < payload_len) {
        return PB_ERR_OVERFLOW;
    }
    for (i = 0u; i < count; i++) {
        pb_put_le64(out + pos, vals[i]);
        pos += 8u;
    }
    return (int32_t)pos;
}

/* ---- Read helpers ---- */

WASM_EXPORT int32_t pb_read_fixed32(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_val
) {
    if (buf == NULL) {
        return PB_ERR_NULL;
    }
    if (offset > len || len - offset < 4u) {
        return PB_ERR_TRUNCATED;
    }
    if (out_val != NULL) {
        *out_val = pb_get_le32(buf + offset);
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_read_fixed64(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint64_t *out_val
) {
    if (buf == NULL) {
        return PB_ERR_NULL;
    }
    if (offset > len || len - offset < 8u) {
        return PB_ERR_TRUNCATED;
    }
    if (out_val != NULL) {
        *out_val = pb_get_le64(buf + offset);
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_read_float(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    float *out_val
) {
    uint32_t bits = 0u;
    int32_t rc = pb_read_fixed32(buf, len, offset, &bits);
    if (rc != PB_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = pb_bits_to_float(bits);
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_read_double(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    double *out_val
) {
    uint64_t bits = 0u;
    int32_t rc = pb_read_fixed64(buf, len, offset, &bits);
    if (rc != PB_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = pb_bits_to_double(bits);
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_read_len_slice(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t *out_data_off,
    uint32_t *out_data_len,
    uint32_t *out_next_off
) {
    uint64_t slen = 0u;
    uint32_t consumed = 0u;
    uint32_t data_off;
    int32_t rc;

    if (buf == NULL) {
        return PB_ERR_NULL;
    }
    rc = pb_decode_varint64(buf, len, offset, &slen, &consumed);
    if (rc != PB_OK) {
        return rc;
    }
    data_off = offset + consumed;
    if (data_off > len || slen > (uint64_t)(len - data_off)) {
        return PB_ERR_LEN_OVERFLOW;
    }
    if (out_data_off != NULL) {
        *out_data_off = data_off;
    }
    if (out_data_len != NULL) {
        *out_data_len = (uint32_t)slen;
    }
    if (out_next_off != NULL) {
        *out_next_off = data_off + (uint32_t)slen;
    }
    return PB_OK;
}

/* ---- Depth clamp helper ---- */

static uint32_t pb_clamp_depth(uint32_t max_depth) {
    if (max_depth == 0u) {
        return PB_DEFAULT_MAX_DEPTH;
    }
    if (max_depth > PB_HARD_MAX_DEPTH) {
        return PB_HARD_MAX_DEPTH;
    }
    return max_depth;
}

/* ---- Iterative depth-limited field skip ---- */

static int32_t pb_skip_group_body(
    const uint8_t *buf,
    uint32_t len,
    uint32_t start_off,
    uint32_t start_field_num,
    uint32_t flags,
    uint32_t max_depth,
    uint32_t *out_next_off,
    uint32_t *out_max_depth_seen
) {
    uint32_t depth = 1u;
    uint32_t pos = start_off;
    uint32_t max_seen = 1u;

    if ((flags & PB_FLAG_STRICT_WIRE) != 0u || (flags & PB_FLAG_ALLOW_GROUPS) == 0u) {
        return PB_ERR_INVALID_WIRE;
    }

    g_pb_group_stack[0] = start_field_num;

    while (depth > 0u) {
        uint32_t fnum = 0u;
        uint32_t wtype = 0u;
        uint32_t tlen = 0u;
        int32_t rc;

        if (pos >= len) {
            return PB_ERR_UNMATCHED_GROUP;
        }
        rc = pb_decode_tag(buf, len, pos, flags, &fnum, &wtype, &tlen);
        if (rc != PB_OK) {
            return rc;
        }
        pos += tlen;

        switch (wtype) {
            case PB_WIRE_VARINT: {
                uint32_t vlen = 0u;
                rc = pb_decode_varint64_checked(buf, len, pos, flags, NULL, &vlen);
                if (rc != PB_OK) {
                    return rc;
                }
                pos += vlen;
                break;
            }
            case PB_WIRE_FIXED64:
                if (len - pos < 8u) {
                    return PB_ERR_TRUNCATED;
                }
                pos += 8u;
                break;
            case PB_WIRE_LEN: {
                uint32_t next_off = 0u;
                rc = pb_read_len_slice(buf, len, pos, NULL, NULL, &next_off);
                if (rc != PB_OK) {
                    return rc;
                }
                pos = next_off;
                break;
            }
            case PB_WIRE_FIXED32:
                if (len - pos < 4u) {
                    return PB_ERR_TRUNCATED;
                }
                pos += 4u;
                break;
            case PB_WIRE_SGROUP:
                if (depth >= max_depth) {
                    return PB_ERR_DEPTH_LIMIT;
                }
                g_pb_group_stack[depth] = fnum;
                depth++;
                if (depth > max_seen) {
                    max_seen = depth;
                }
                break;
            case PB_WIRE_EGROUP:
                if (depth == 0u || g_pb_group_stack[depth - 1u] != fnum) {
                    return PB_ERR_UNMATCHED_GROUP;
                }
                depth--;
                break;
            default:
                return PB_ERR_INVALID_WIRE;
        }
    }

    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    if (out_max_depth_seen != NULL) {
        *out_max_depth_seen = max_seen;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_read_field_header(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t flags,
    uint32_t max_depth,
    uint32_t *out_field_num,
    uint32_t *out_wire_type,
    uint32_t *out_val_off,
    uint32_t *out_val_len,
    uint32_t *out_next_off
) {
    uint32_t fnum = 0u;
    uint32_t wtype = 0u;
    uint32_t tlen = 0u;
    uint32_t val_start;
    uint32_t val_off = 0u;
    uint32_t val_len = 0u;
    uint32_t next_off = 0u;
    int32_t rc;

    if (buf == NULL) {
        return PB_ERR_NULL;
    }
    if (offset >= len) {
        return PB_ERR_TRUNCATED;
    }
    max_depth = pb_clamp_depth(max_depth);

    rc = pb_decode_tag(buf, len, offset, flags, &fnum, &wtype, &tlen);
    if (rc != PB_OK) {
        return rc;
    }
    val_start = offset + tlen;

    switch (wtype) {
        case PB_WIRE_VARINT: {
            uint32_t vlen = 0u;
            rc = pb_decode_varint64_checked(buf, len, val_start, flags, NULL, &vlen);
            if (rc != PB_OK) {
                return rc;
            }
            val_off = val_start;
            val_len = vlen;
            next_off = val_start + vlen;
            break;
        }
        case PB_WIRE_FIXED64:
            if (len - val_start < 8u) {
                return PB_ERR_TRUNCATED;
            }
            val_off = val_start;
            val_len = 8u;
            next_off = val_start + 8u;
            break;
        case PB_WIRE_LEN: {
            rc = pb_read_len_slice(buf, len, val_start, &val_off, &val_len, &next_off);
            if (rc != PB_OK) {
                return rc;
            }
            break;
        }
        case PB_WIRE_FIXED32:
            if (len - val_start < 4u) {
                return PB_ERR_TRUNCATED;
            }
            val_off = val_start;
            val_len = 4u;
            next_off = val_start + 4u;
            break;
        case PB_WIRE_SGROUP:
            rc = pb_skip_group_body(buf, len, val_start, fnum, flags, max_depth, &next_off, NULL);
            if (rc != PB_OK) {
                return rc;
            }
            val_off = val_start;
            val_len = next_off - val_start;
            break;
        case PB_WIRE_EGROUP:
            return PB_ERR_UNMATCHED_GROUP;
        default:
            return PB_ERR_INVALID_WIRE;
    }

    if (out_field_num != NULL) {
        *out_field_num = fnum;
    }
    if (out_wire_type != NULL) {
        *out_wire_type = wtype;
    }
    if (out_val_off != NULL) {
        *out_val_off = val_off;
    }
    if (out_val_len != NULL) {
        *out_val_len = val_len;
    }
    if (out_next_off != NULL) {
        *out_next_off = next_off;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_skip_field(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t flags,
    uint32_t max_depth,
    uint32_t *out_next_off
) {
    return pb_read_field_header(buf, len, offset, flags, max_depth, NULL, NULL, NULL, NULL, out_next_off);
}

WASM_EXPORT int32_t pb_read_string_field_at(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t flags,
    uint32_t *out_field_num,
    uint32_t *out_data_off,
    uint32_t *out_data_len,
    uint32_t *out_next_off
) {
    uint32_t fnum = 0u;
    uint32_t wtype = 0u;
    uint32_t val_off = 0u;
    uint32_t val_len = 0u;
    uint32_t next_off = 0u;
    int32_t rc;

    rc = pb_read_field_header(buf, len, offset, flags, PB_DEFAULT_MAX_DEPTH,
                              &fnum, &wtype, &val_off, &val_len, &next_off);
    if (rc != PB_OK) {
        return rc;
    }
    if (wtype != PB_WIRE_LEN) {
        return PB_ERR_WIRE_MISMATCH;
    }
    if ((flags & PB_FLAG_CHECK_UTF8) != 0u) {
        rc = pb_validate_utf8(buf + val_off, val_len);
        if (rc != PB_OK) {
            return rc;
        }
    }
    if (out_field_num != NULL) {
        *out_field_num = fnum;
    }
    if (out_data_off != NULL) {
        *out_data_off = val_off;
    }
    if (out_data_len != NULL) {
        *out_data_len = val_len;
    }
    if (out_next_off != NULL) {
        *out_next_off = next_off;
    }
    return PB_OK;
}

/* ---- Message validator and stats ---- */

WASM_EXPORT int32_t pb_validate_message_with_stats(
    const uint8_t *buf,
    uint32_t len,
    uint32_t flags,
    uint32_t max_depth,
    uint32_t *out_field_count,
    uint32_t *out_max_field_num,
    uint32_t *out_max_depth_seen
) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    uint32_t max_fnum = 0u;
    uint32_t max_seen = 0u;

    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    max_depth = pb_clamp_depth(max_depth);

    while (pos < len) {
        uint32_t fnum = 0u;
        uint32_t wtype = 0u;
        uint32_t tlen = 0u;
        int32_t rc;

        rc = pb_decode_tag(buf, len, pos, flags, &fnum, &wtype, &tlen);
        if (rc != PB_OK) {
            return rc;
        }
        pos += tlen;

        switch (wtype) {
            case PB_WIRE_VARINT: {
                uint32_t vlen = 0u;
                rc = pb_decode_varint64_checked(buf, len, pos, flags, NULL, &vlen);
                if (rc != PB_OK) {
                    return rc;
                }
                pos += vlen;
                break;
            }
            case PB_WIRE_FIXED64:
                if (len - pos < 8u) {
                    return PB_ERR_TRUNCATED;
                }
                pos += 8u;
                break;
            case PB_WIRE_LEN: {
                uint32_t next_off = 0u;
                rc = pb_read_len_slice(buf, len, pos, NULL, NULL, &next_off);
                if (rc != PB_OK) {
                    return rc;
                }
                pos = next_off;
                break;
            }
            case PB_WIRE_FIXED32:
                if (len - pos < 4u) {
                    return PB_ERR_TRUNCATED;
                }
                pos += 4u;
                break;
            case PB_WIRE_SGROUP: {
                uint32_t next_off = 0u;
                uint32_t gdepth = 0u;
                rc = pb_skip_group_body(buf, len, pos, fnum, flags, max_depth, &next_off, &gdepth);
                if (rc != PB_OK) {
                    return rc;
                }
                if (gdepth > max_seen) {
                    max_seen = gdepth;
                }
                pos = next_off;
                break;
            }
            case PB_WIRE_EGROUP:
                return PB_ERR_UNMATCHED_GROUP;
            default:
                return PB_ERR_INVALID_WIRE;
        }

        count++;
        if (fnum > max_fnum) {
            max_fnum = fnum;
        }
    }

    if (out_field_count != NULL) {
        *out_field_count = count;
    }
    if (out_max_field_num != NULL) {
        *out_max_field_num = max_fnum;
    }
    if (out_max_depth_seen != NULL) {
        *out_max_depth_seen = max_seen;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_validate_message(
    const uint8_t *buf,
    uint32_t len,
    uint32_t flags,
    uint32_t max_depth
) {
    return pb_validate_message_with_stats(buf, len, flags, max_depth, NULL, NULL, NULL);
}

WASM_EXPORT int32_t pb_count_fields(
    const uint8_t *buf,
    uint32_t len,
    uint32_t flags,
    uint32_t max_depth
) {
    uint32_t count = 0u;
    int32_t rc = pb_validate_message_with_stats(buf, len, flags, max_depth, &count, NULL, NULL);
    if (rc != PB_OK) {
        return rc;
    }
    return (int32_t)count;
}

WASM_EXPORT int32_t pb_read_submessage_field_at(
    const uint8_t *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t flags,
    uint32_t max_depth,
    uint32_t *out_field_num,
    uint32_t *out_sub_off,
    uint32_t *out_sub_len,
    uint32_t *out_next_off
) {
    uint32_t fnum = 0u;
    uint32_t wtype = 0u;
    uint32_t val_off = 0u;
    uint32_t val_len = 0u;
    uint32_t next_off = 0u;
    int32_t rc;

    max_depth = pb_clamp_depth(max_depth);
    rc = pb_read_field_header(buf, len, offset, flags, max_depth,
                              &fnum, &wtype, &val_off, &val_len, &next_off);
    if (rc != PB_OK) {
        return rc;
    }
    if (wtype != PB_WIRE_LEN) {
        return PB_ERR_WIRE_MISMATCH;
    }
    if (max_depth <= 1u) {
        return PB_ERR_DEPTH_LIMIT;
    }
    rc = pb_validate_message(buf + val_off, val_len, flags, max_depth - 1u);
    if (rc != PB_OK) {
        return rc;
    }
    if (out_field_num != NULL) {
        *out_field_num = fnum;
    }
    if (out_sub_off != NULL) {
        *out_sub_off = val_off;
    }
    if (out_sub_len != NULL) {
        *out_sub_len = val_len;
    }
    if (out_next_off != NULL) {
        *out_next_off = next_off;
    }
    return PB_OK;
}

/* ---- Packed repeated decoders ---- */

WASM_EXPORT int32_t pb_count_packed_varints(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    while (pos < len) {
        uint32_t consumed = 0u;
        int32_t rc = pb_decode_varint64(buf, len, pos, NULL, &consumed);
        if (rc != PB_OK) {
            return rc;
        }
        pos += consumed;
        count++;
    }
    return (int32_t)count;
}

WASM_EXPORT int32_t pb_decode_packed_varint64(
    const uint8_t *buf,
    uint32_t len,
    uint64_t *out_vals,
    uint32_t max_vals,
    uint32_t *out_count
) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    while (pos < len) {
        uint64_t val = 0u;
        uint32_t consumed = 0u;
        int32_t rc = pb_decode_varint64(buf, len, pos, &val, &consumed);
        if (rc != PB_OK) {
            return rc;
        }
        if (out_vals != NULL) {
            if (count >= max_vals) {
                return PB_ERR_OVERFLOW;
            }
            out_vals[count] = val;
        }
        pos += consumed;
        count++;
    }
    if (out_count != NULL) {
        *out_count = count;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_decode_packed_sint64(
    const uint8_t *buf,
    uint32_t len,
    int64_t *out_vals,
    uint32_t max_vals,
    uint32_t *out_count
) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    while (pos < len) {
        uint64_t z = 0u;
        uint32_t consumed = 0u;
        int32_t rc = pb_decode_varint64(buf, len, pos, &z, &consumed);
        if (rc != PB_OK) {
            return rc;
        }
        if (out_vals != NULL) {
            if (count >= max_vals) {
                return PB_ERR_OVERFLOW;
            }
            out_vals[count] = pb_zigzag_decode64(z);
        }
        pos += consumed;
        count++;
    }
    if (out_count != NULL) {
        *out_count = count;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_decode_packed_sint32(
    const uint8_t *buf,
    uint32_t len,
    int32_t *out_vals,
    uint32_t max_vals,
    uint32_t *out_count
) {
    uint32_t pos = 0u;
    uint32_t count = 0u;
    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    while (pos < len) {
        uint32_t z = 0u;
        uint32_t consumed = 0u;
        int32_t rc = pb_decode_varint32(buf, len, pos, &z, &consumed);
        if (rc != PB_OK) {
            return rc;
        }
        if (out_vals != NULL) {
            if (count >= max_vals) {
                return PB_ERR_OVERFLOW;
            }
            out_vals[count] = pb_zigzag_decode32(z);
        }
        pos += consumed;
        count++;
    }
    if (out_count != NULL) {
        *out_count = count;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_decode_packed_fixed32(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_vals,
    uint32_t max_vals,
    uint32_t *out_count
) {
    uint32_t count;
    uint32_t i;
    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    if ((len & 3u) != 0u) {
        return PB_ERR_BAD_ALIGNMENT;
    }
    count = len >> 2;
    if (out_vals != NULL && count > max_vals) {
        return PB_ERR_OVERFLOW;
    }
    if (out_vals != NULL) {
        for (i = 0u; i < count; i++) {
            out_vals[i] = pb_get_le32(buf + (i * 4u));
        }
    }
    if (out_count != NULL) {
        *out_count = count;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_decode_packed_fixed64(
    const uint8_t *buf,
    uint32_t len,
    uint64_t *out_vals,
    uint32_t max_vals,
    uint32_t *out_count
) {
    uint32_t count;
    uint32_t i;
    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    if ((len & 7u) != 0u) {
        return PB_ERR_BAD_ALIGNMENT;
    }
    count = len >> 3;
    if (out_vals != NULL && count > max_vals) {
        return PB_ERR_OVERFLOW;
    }
    if (out_vals != NULL) {
        for (i = 0u; i < count; i++) {
            out_vals[i] = pb_get_le64(buf + (i * 8u));
        }
    }
    if (out_count != NULL) {
        *out_count = count;
    }
    return PB_OK;
}

/* ---- Field lookup by number ---- */

WASM_EXPORT int32_t pb_find_field(
    const uint8_t *buf,
    uint32_t len,
    uint32_t target_field_num,
    uint32_t occurrence,
    uint32_t flags,
    uint32_t max_depth,
    uint32_t *out_wire_type,
    uint32_t *out_val_off,
    uint32_t *out_val_len,
    uint32_t *out_next_off
) {
    uint32_t pos = 0u;
    uint32_t seen = 0u;

    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    if (!pb_is_valid_field_number(target_field_num)) {
        return PB_ERR_INVALID_FIELD;
    }
    max_depth = pb_clamp_depth(max_depth);

    while (pos < len) {
        uint32_t fnum = 0u;
        uint32_t wtype = 0u;
        uint32_t val_off = 0u;
        uint32_t val_len = 0u;
        uint32_t next_off = 0u;
        int32_t rc;

        rc = pb_read_field_header(buf, len, pos, flags, max_depth,
                                  &fnum, &wtype, &val_off, &val_len, &next_off);
        if (rc != PB_OK) {
            return rc;
        }
        if (fnum == target_field_num) {
            if (seen == occurrence) {
                if (out_wire_type != NULL) {
                    *out_wire_type = wtype;
                }
                if (out_val_off != NULL) {
                    *out_val_off = val_off;
                }
                if (out_val_len != NULL) {
                    *out_val_len = val_len;
                }
                if (out_next_off != NULL) {
                    *out_next_off = next_off;
                }
                return PB_OK;
            }
            seen++;
        }
        pos = next_off;
    }

    return PB_ERR_NOT_FOUND;
}

WASM_EXPORT int32_t pb_find_field_last(
    const uint8_t *buf,
    uint32_t len,
    uint32_t target_field_num,
    uint32_t flags,
    uint32_t max_depth,
    uint32_t *out_wire_type,
    uint32_t *out_val_off,
    uint32_t *out_val_len,
    uint32_t *out_next_off
) {
    uint32_t pos = 0u;
    uint32_t found = 0u;
    uint32_t last_wtype = 0u;
    uint32_t last_val_off = 0u;
    uint32_t last_val_len = 0u;
    uint32_t last_next_off = 0u;

    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    if (!pb_is_valid_field_number(target_field_num)) {
        return PB_ERR_INVALID_FIELD;
    }
    max_depth = pb_clamp_depth(max_depth);

    while (pos < len) {
        uint32_t fnum = 0u;
        uint32_t wtype = 0u;
        uint32_t val_off = 0u;
        uint32_t val_len = 0u;
        uint32_t next_off = 0u;
        int32_t rc;

        rc = pb_read_field_header(buf, len, pos, flags, max_depth,
                                  &fnum, &wtype, &val_off, &val_len, &next_off);
        if (rc != PB_OK) {
            return rc;
        }
        if (fnum == target_field_num) {
            found = 1u;
            last_wtype = wtype;
            last_val_off = val_off;
            last_val_len = val_len;
            last_next_off = next_off;
        }
        pos = next_off;
    }

    if (!found) {
        return PB_ERR_NOT_FOUND;
    }
    if (out_wire_type != NULL) {
        *out_wire_type = last_wtype;
    }
    if (out_val_off != NULL) {
        *out_val_off = last_val_off;
    }
    if (out_val_len != NULL) {
        *out_val_len = last_val_len;
    }
    if (out_next_off != NULL) {
        *out_next_off = last_next_off;
    }
    return PB_OK;
}

WASM_EXPORT int32_t pb_count_field_occurrences(
    const uint8_t *buf,
    uint32_t len,
    uint32_t target_field_num,
    uint32_t flags,
    uint32_t max_depth
) {
    uint32_t pos = 0u;
    uint32_t count = 0u;

    if (len > 0u && buf == NULL) {
        return PB_ERR_NULL;
    }
    if (!pb_is_valid_field_number(target_field_num)) {
        return PB_ERR_INVALID_FIELD;
    }
    max_depth = pb_clamp_depth(max_depth);

    while (pos < len) {
        uint32_t fnum = 0u;
        uint32_t next_off = 0u;
        int32_t rc;

        rc = pb_read_field_header(buf, len, pos, flags, max_depth,
                                  &fnum, NULL, NULL, NULL, &next_off);
        if (rc != PB_OK) {
            return rc;
        }
        if (fnum == target_field_num) {
            count++;
        }
        pos = next_off;
    }

    return (int32_t)count;
}
