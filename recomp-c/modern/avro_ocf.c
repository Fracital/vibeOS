/*
 * Standalone wasm32 Apache Avro binary encoding and Object Container File
 * ("Obj\x01") header and data block parser/writer.
 *
 * Specifications implemented:
 * - Apache Avro Specification (Binary Encoding):
 *     - ZigZag + LEB128 varint encoding and overflow-safe decoding for
 *       32-bit int (max 5 bytes) and 64-bit long (max 10 bytes).
 *     - Primitives: null (0 bytes), boolean (0x00/0x01), int, long,
 *       float (IEEE-754 LE32), double (IEEE-754 LE64), bytes (long len +
 *       raw octets), string (long len + UTF-8 octets), fixed (N raw octets).
 *     - Container blocks (array and map): series of blocks with long count
 *       (negative count means abs(count) items followed by long byte_size),
 *       terminated by a zero count block.
 * - Apache Avro Specification (Object Container Files):
 *     - 4-byte magic: "Obj\x01" (0x4F, 0x62, 0x6A, 0x01).
 *     - Metadata map (map<string, bytes>), with avro.schema and avro.codec
 *       lookup (codec defaults to "null" when omitted).
 *     - 16-byte sync marker.
 *     - Data block sequence: long object_count, long byte_count,
 *       raw block payload bytes, trailing 16-byte sync marker verified
 *       against the header sync marker.
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers for IO and scratch state (64 KiB wasm32 stack limit).
 * - No recursion, no heap allocation, no signed char ABI parameters.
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

#define AVRO_ABI_VERSION        0x00010000u
#define AVRO_IO_BUF_SIZE        16384u
#define AVRO_SYNC_SIZE          16u
#define AVRO_MAGIC_SIZE         4u
#define AVRO_MAX_INT_BYTES      5u
#define AVRO_MAX_LONG_BYTES     10u
#define AVRO_MAX_CONTAINER_ITER 65536u

/* ---- Validation / parse flags ---- */

#define AVRO_FLAG_NONE           0x00u
#define AVRO_FLAG_VALIDATE_UTF8  0x01u
#define AVRO_FLAG_REQUIRE_SCHEMA 0x02u

/* ---- Error codes ---- */

#define AVRO_OK                     0
#define AVRO_ERR_NULL              -1
#define AVRO_ERR_TRUNCATED         -2
#define AVRO_ERR_VARINT_OVERFLOW   -3
#define AVRO_ERR_BUF_FULL          -4
#define AVRO_ERR_INVALID_BOOL      -5
#define AVRO_ERR_INVALID_LEN       -6
#define AVRO_ERR_LEN_OVERFLOW      -7
#define AVRO_ERR_INVALID_UTF8      -8
#define AVRO_ERR_BAD_MAGIC         -9
#define AVRO_ERR_BAD_BLOCK_COUNT   -10
#define AVRO_ERR_BAD_BLOCK_SIZE    -11
#define AVRO_ERR_SYNC_MISMATCH     -12
#define AVRO_ERR_NOT_FOUND         -13
#define AVRO_ERR_MISSING_SCHEMA    -14
#define AVRO_ERR_TRAILING_BYTES    -15
#define AVRO_ERR_BAD_ARG           -16
#define AVRO_ERR_LIMIT_EXCEEDED    -17

/* ---- Struct layouts (exposed via static state accessors too) ---- */

typedef struct {
    uint32_t valid;
    uint32_t metadata_off;
    uint32_t metadata_len;
    uint32_t metadata_entries;
    uint32_t schema_off;
    uint32_t schema_len;
    uint32_t has_schema;
    uint32_t codec_off;
    uint32_t codec_len;
    uint32_t has_codec;
    uint32_t sync_off;
    uint32_t first_block_off;
    BYTE     sync[AVRO_SYNC_SIZE];
} AvroOcfHeader;

typedef struct {
    uint32_t valid;
    uint32_t block_off;
    uint64_t object_count;
    uint32_t data_off;
    uint32_t data_len;
    uint32_t sync_off;
    uint32_t next_off;
} AvroOcfBlock;

typedef struct {
    uint32_t block_count;
    uint64_t total_objects;
    uint32_t total_data_bytes;
    uint32_t end_off;
} AvroOcfWalkStats;

typedef struct {
    int64_t  count;        /* decoded block count (abs value if negative) */
    uint32_t is_negative;  /* 1 if encoded count was negative (byte_size follows) */
    uint32_t is_end;       /* 1 if encoded count was 0 (terminator) */
    uint32_t has_size;     /* 1 if byte_size field was present */
    uint64_t byte_size;    /* decoded block byte size when has_size == 1 */
    uint32_t next_off;     /* offset of first item (or terminator end) */
} AvroBlockHeader;

/* ---- Static buffers (keep wasm32 stack tiny) ---- */

static BYTE             g_io_buf[AVRO_IO_BUF_SIZE];
static BYTE             g_out_buf[AVRO_IO_BUF_SIZE];
static AvroOcfHeader    g_hdr_state;
static AvroOcfBlock     g_blk_state;
static AvroOcfWalkStats g_walk_state;
static AvroBlockHeader  g_bhead_state;

/* ---- Constant byte signatures (ASCII hex, no string literal pitfalls) ---- */

static const BYTE AVRO_OCF_MAGIC[AVRO_MAGIC_SIZE] = {
    0x4Fu, 0x62u, 0x6Au, 0x01u /* "Obj\x01" */
};

static const BYTE AVRO_KEY_SCHEMA[11] = {
    'a', 'v', 'r', 'o', '.', 's', 'c', 'h', 'e', 'm', 'a'
};

static const BYTE AVRO_KEY_CODEC[10] = {
    'a', 'v', 'r', 'o', '.', 'c', 'o', 'd', 'e', 'c'
};

/* ---- Freestanding memory helpers (avoid clang emitting libc imports) ---- */

static void avro_memzero(BYTE *dst, size_t n) {
    size_t i;
    volatile BYTE *v = (volatile BYTE *)dst;
    for (i = 0u; i < n; i++) {
        v[i] = 0u;
    }
}

static void avro_memcpy(BYTE *dst, const BYTE *src, size_t n) {
    size_t i;
    if (dst == src || n == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < n; i++) {
            dst[i] = src[i];
        }
    } else {
        for (i = n; i > 0u; i--) {
            dst[i - 1u] = src[i - 1u];
        }
    }
}

static int32_t avro_memcmp(const BYTE *a, const BYTE *b, size_t n) {
    size_t i;
    for (i = 0u; i < n; i++) {
        if (a[i] != b[i]) {
            return (a[i] < b[i]) ? -1 : 1;
        }
    }
    return 0;
}

static int32_t avro_bytes_eq(const BYTE *a, uint32_t alen, const BYTE *b, uint32_t blen) {
    if (alen != blen) {
        return 0;
    }
    return avro_memcmp(a, b, (size_t)alen) == 0 ? 1 : 0;
}

/* ---- ABI / static buffer accessors ---- */

WASM_EXPORT uint32_t avro_get_abi_version(void) {
    return AVRO_ABI_VERSION;
}

WASM_EXPORT BYTE *avro_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t avro_get_io_buf_size(void) {
    return AVRO_IO_BUF_SIZE;
}

WASM_EXPORT BYTE *avro_get_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t avro_get_out_buf_size(void) {
    return AVRO_IO_BUF_SIZE;
}

WASM_EXPORT AvroOcfHeader *avro_get_hdr_state(void) {
    return &g_hdr_state;
}

WASM_EXPORT AvroOcfBlock *avro_get_blk_state(void) {
    return &g_blk_state;
}

WASM_EXPORT AvroOcfWalkStats *avro_get_walk_state(void) {
    return &g_walk_state;
}

WASM_EXPORT AvroBlockHeader *avro_get_bhead_state(void) {
    return &g_bhead_state;
}

/* ---- ZigZag helpers (UB-free unsigned bit arithmetic) ---- */

WASM_EXPORT uint32_t avro_zigzag_encode32(int32_t v) {
    uint32_t u = (uint32_t)v;
    return (u << 1u) ^ (0u - (u >> 31u));
}

WASM_EXPORT int32_t avro_zigzag_decode32(uint32_t z) {
    uint32_t u = (z >> 1u) ^ (0u - (z & 1u));
    return (int32_t)u;
}

WASM_EXPORT uint64_t avro_zigzag_encode64(int64_t v) {
    uint64_t u = (uint64_t)v;
    return (u << 1u) ^ (0ULL - (u >> 63u));
}

WASM_EXPORT int64_t avro_zigzag_decode64(uint64_t z) {
    uint64_t u = (z >> 1u) ^ (0ULL - (z & 1ULL));
    return (int64_t)u;
}

/* ---- Raw LEB128 unsigned varint helpers ---- */

WASM_EXPORT uint32_t avro_uleb128_size32(uint32_t v) {
    uint32_t n = 1u;
    while (v >= 0x80u) {
        v >>= 7u;
        n++;
    }
    return n;
}

WASM_EXPORT uint32_t avro_uleb128_size64(uint64_t v) {
    uint32_t n = 1u;
    while (v >= 0x80ULL) {
        v >>= 7u;
        n++;
    }
    return n;
}

WASM_EXPORT uint32_t avro_int_encoded_size(int32_t v) {
    return avro_uleb128_size32(avro_zigzag_encode32(v));
}

WASM_EXPORT uint32_t avro_long_encoded_size(int64_t v) {
    return avro_uleb128_size64(avro_zigzag_encode64(v));
}

WASM_EXPORT int32_t avro_encode_uleb128_32(
    BYTE *out, uint32_t cap, uint32_t off, uint32_t v, uint32_t *out_next_off
) {
    uint32_t pos = off;
    if (out == NULL || off > cap) {
        return AVRO_ERR_NULL;
    }
    while (v >= 0x80u) {
        if (pos >= cap) {
            return AVRO_ERR_BUF_FULL;
        }
        out[pos++] = (BYTE)((v & 0x7Fu) | 0x80u);
        v >>= 7u;
    }
    if (pos >= cap) {
        return AVRO_ERR_BUF_FULL;
    }
    out[pos++] = (BYTE)(v & 0x7Fu);
    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_decode_uleb128_32(
    const BYTE *buf, uint32_t len, uint32_t off, uint32_t *out_val, uint32_t *out_next_off
) {
    uint32_t pos = off;
    uint32_t result = 0u;
    uint32_t shift = 0u;
    uint32_t count = 0u;

    if (buf == NULL || off > len) {
        return AVRO_ERR_NULL;
    }
    for (;;) {
        BYTE b;
        if (pos >= len) {
            return AVRO_ERR_TRUNCATED;
        }
        b = buf[pos++];
        count++;
        if (count == AVRO_MAX_INT_BYTES) {
            /* 5th byte holds only bits 28..31; reject continuation or high bits. */
            if ((b & 0xF0u) != 0u) {
                return AVRO_ERR_VARINT_OVERFLOW;
            }
            result |= ((uint32_t)(b & 0x0Fu)) << shift;
            break;
        }
        result |= ((uint32_t)(b & 0x7Fu)) << shift;
        if ((b & 0x80u) == 0u) {
            break;
        }
        shift += 7u;
    }
    if (out_val != NULL) {
        *out_val = result;
    }
    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_encode_uleb128_64(
    BYTE *out, uint32_t cap, uint32_t off, uint64_t v, uint32_t *out_next_off
) {
    uint32_t pos = off;
    if (out == NULL || off > cap) {
        return AVRO_ERR_NULL;
    }
    while (v >= 0x80ULL) {
        if (pos >= cap) {
            return AVRO_ERR_BUF_FULL;
        }
        out[pos++] = (BYTE)((v & 0x7FULL) | 0x80ULL);
        v >>= 7u;
    }
    if (pos >= cap) {
        return AVRO_ERR_BUF_FULL;
    }
    out[pos++] = (BYTE)(v & 0x7FULL);
    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_decode_uleb128_64(
    const BYTE *buf, uint32_t len, uint32_t off, uint64_t *out_val, uint32_t *out_next_off
) {
    uint32_t pos = off;
    uint64_t result = 0ULL;
    uint32_t shift = 0u;
    uint32_t count = 0u;

    if (buf == NULL || off > len) {
        return AVRO_ERR_NULL;
    }
    for (;;) {
        BYTE b;
        if (pos >= len) {
            return AVRO_ERR_TRUNCATED;
        }
        b = buf[pos++];
        count++;
        if (count == AVRO_MAX_LONG_BYTES) {
            /* 10th byte holds only bit 63; reject continuation or bits 1..6. */
            if ((b & 0xFEu) != 0u) {
                return AVRO_ERR_VARINT_OVERFLOW;
            }
            result |= ((uint64_t)(b & 0x01u)) << 63u;
            break;
        }
        result |= ((uint64_t)(b & 0x7Fu)) << shift;
        if ((b & 0x80u) == 0u) {
            break;
        }
        shift += 7u;
    }
    if (out_val != NULL) {
        *out_val = result;
    }
    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    return AVRO_OK;
}

/* ---- Primitive binary encoding/decoding ---- */

/* null: 0 bytes */
WASM_EXPORT int32_t avro_encode_null(uint32_t off, uint32_t *out_next_off) {
    if (out_next_off != NULL) {
        *out_next_off = off;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_decode_null(uint32_t len, uint32_t off, uint32_t *out_next_off) {
    if (off > len) {
        return AVRO_ERR_TRUNCATED;
    }
    if (out_next_off != NULL) {
        *out_next_off = off;
    }
    return AVRO_OK;
}

/* boolean: single byte 0x00 or 0x01 */
WASM_EXPORT int32_t avro_encode_bool(
    BYTE *out, uint32_t cap, uint32_t off, uint32_t v, uint32_t *out_next_off
) {
    if (out == NULL) {
        return AVRO_ERR_NULL;
    }
    if (off >= cap) {
        return AVRO_ERR_BUF_FULL;
    }
    out[off] = v ? 1u : 0u;
    if (out_next_off != NULL) {
        *out_next_off = off + 1u;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_decode_bool(
    const BYTE *buf, uint32_t len, uint32_t off, uint32_t *out_val, uint32_t *out_next_off
) {
    BYTE b;
    if (buf == NULL) {
        return AVRO_ERR_NULL;
    }
    if (off >= len) {
        return AVRO_ERR_TRUNCATED;
    }
    b = buf[off];
    if (b > 1u) {
        return AVRO_ERR_INVALID_BOOL;
    }
    if (out_val != NULL) {
        *out_val = (uint32_t)b;
    }
    if (out_next_off != NULL) {
        *out_next_off = off + 1u;
    }
    return AVRO_OK;
}

/* int: ZigZag + LEB128 (32-bit signed) */
WASM_EXPORT int32_t avro_encode_int(
    BYTE *out, uint32_t cap, uint32_t off, int32_t v, uint32_t *out_next_off
) {
    return avro_encode_uleb128_32(out, cap, off, avro_zigzag_encode32(v), out_next_off);
}

WASM_EXPORT int32_t avro_decode_int(
    const BYTE *buf, uint32_t len, uint32_t off, int32_t *out_val, uint32_t *out_next_off
) {
    uint32_t z = 0u;
    int32_t rc = avro_decode_uleb128_32(buf, len, off, &z, out_next_off);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = avro_zigzag_decode32(z);
    }
    return AVRO_OK;
}

/* long: ZigZag + LEB128 (64-bit signed) */
WASM_EXPORT int32_t avro_encode_long(
    BYTE *out, uint32_t cap, uint32_t off, int64_t v, uint32_t *out_next_off
) {
    return avro_encode_uleb128_64(out, cap, off, avro_zigzag_encode64(v), out_next_off);
}

WASM_EXPORT int32_t avro_decode_long(
    const BYTE *buf, uint32_t len, uint32_t off, int64_t *out_val, uint32_t *out_next_off
) {
    uint64_t z = 0ULL;
    int32_t rc = avro_decode_uleb128_64(buf, len, off, &z, out_next_off);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = avro_zigzag_decode64(z);
    }
    return AVRO_OK;
}

/* float: 4-byte IEEE-754 little-endian */
WASM_EXPORT int32_t avro_encode_float_bits(
    BYTE *out, uint32_t cap, uint32_t off, uint32_t bits, uint32_t *out_next_off
) {
    if (out == NULL) {
        return AVRO_ERR_NULL;
    }
    if (off > cap || (cap - off) < 4u) {
        return AVRO_ERR_BUF_FULL;
    }
    out[off + 0u] = (BYTE)(bits & 0xFFu);
    out[off + 1u] = (BYTE)((bits >> 8u) & 0xFFu);
    out[off + 2u] = (BYTE)((bits >> 16u) & 0xFFu);
    out[off + 3u] = (BYTE)((bits >> 24u) & 0xFFu);
    if (out_next_off != NULL) {
        *out_next_off = off + 4u;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_decode_float_bits(
    const BYTE *buf, uint32_t len, uint32_t off, uint32_t *out_bits, uint32_t *out_next_off
) {
    uint32_t bits;
    if (buf == NULL) {
        return AVRO_ERR_NULL;
    }
    if (off > len || (len - off) < 4u) {
        return AVRO_ERR_TRUNCATED;
    }
    bits = ((uint32_t)buf[off + 0u]) |
           ((uint32_t)buf[off + 1u] << 8u) |
           ((uint32_t)buf[off + 2u] << 16u) |
           ((uint32_t)buf[off + 3u] << 24u);
    if (out_bits != NULL) {
        *out_bits = bits;
    }
    if (out_next_off != NULL) {
        *out_next_off = off + 4u;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_encode_float(
    BYTE *out, uint32_t cap, uint32_t off, float v, uint32_t *out_next_off
) {
    union {
        float f;
        uint32_t u;
    } conv;
    conv.f = v;
    return avro_encode_float_bits(out, cap, off, conv.u, out_next_off);
}

WASM_EXPORT int32_t avro_decode_float(
    const BYTE *buf, uint32_t len, uint32_t off, float *out_val, uint32_t *out_next_off
) {
    union {
        float f;
        uint32_t u;
    } conv;
    int32_t rc = avro_decode_float_bits(buf, len, off, &conv.u, out_next_off);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = conv.f;
    }
    return AVRO_OK;
}

/* double: 8-byte IEEE-754 little-endian */
WASM_EXPORT int32_t avro_encode_double_bits(
    BYTE *out, uint32_t cap, uint32_t off, uint64_t bits, uint32_t *out_next_off
) {
    uint32_t i;
    if (out == NULL) {
        return AVRO_ERR_NULL;
    }
    if (off > cap || (cap - off) < 8u) {
        return AVRO_ERR_BUF_FULL;
    }
    for (i = 0u; i < 8u; i++) {
        out[off + i] = (BYTE)((bits >> (i * 8u)) & 0xFFULL);
    }
    if (out_next_off != NULL) {
        *out_next_off = off + 8u;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_decode_double_bits(
    const BYTE *buf, uint32_t len, uint32_t off, uint64_t *out_bits, uint32_t *out_next_off
) {
    uint64_t bits = 0ULL;
    uint32_t i;
    if (buf == NULL) {
        return AVRO_ERR_NULL;
    }
    if (off > len || (len - off) < 8u) {
        return AVRO_ERR_TRUNCATED;
    }
    for (i = 0u; i < 8u; i++) {
        bits |= ((uint64_t)buf[off + i]) << (i * 8u);
    }
    if (out_bits != NULL) {
        *out_bits = bits;
    }
    if (out_next_off != NULL) {
        *out_next_off = off + 8u;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_encode_double(
    BYTE *out, uint32_t cap, uint32_t off, double v, uint32_t *out_next_off
) {
    union {
        double d;
        uint64_t u;
    } conv;
    conv.d = v;
    return avro_encode_double_bits(out, cap, off, conv.u, out_next_off);
}

WASM_EXPORT int32_t avro_decode_double(
    const BYTE *buf, uint32_t len, uint32_t off, double *out_val, uint32_t *out_next_off
) {
    union {
        double d;
        uint64_t u;
    } conv;
    int32_t rc = avro_decode_double_bits(buf, len, off, &conv.u, out_next_off);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (out_val != NULL) {
        *out_val = conv.d;
    }
    return AVRO_OK;
}

/* ---- UTF-8 validator (RFC 3629 strict) ---- */

WASM_EXPORT int32_t avro_validate_utf8(const BYTE *buf, uint32_t len) {
    uint32_t i = 0u;
    if (buf == NULL && len > 0u) {
        return AVRO_ERR_NULL;
    }
    while (i < len) {
        BYTE b0 = buf[i];
        if (b0 < 0x80u) {
            i += 1u;
        } else if (b0 >= 0xC2u && b0 <= 0xDFu) {
            if (len - i < 2u || (buf[i + 1u] & 0xC0u) != 0x80u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            i += 2u;
        } else if (b0 >= 0xE0u && b0 <= 0xEFu) {
            BYTE b1, b2;
            if (len - i < 3u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            b1 = buf[i + 1u];
            b2 = buf[i + 2u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            /* Reject overlongs (E0 < A0) and UTF-16 surrogates (ED >= A0). */
            if (b0 == 0xE0u && b1 < 0xA0u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            if (b0 == 0xEDu && b1 >= 0xA0u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            i += 3u;
        } else if (b0 >= 0xF0u && b0 <= 0xF4u) {
            BYTE b1, b2, b3;
            if (len - i < 4u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            b1 = buf[i + 1u];
            b2 = buf[i + 2u];
            b3 = buf[i + 3u];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            /* Reject overlongs (F0 < 90) and code points > U+10FFFF (F4 >= 90). */
            if (b0 == 0xF0u && b1 < 0x90u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            if (b0 == 0xF4u && b1 >= 0x90u) {
                return AVRO_ERR_INVALID_UTF8;
            }
            i += 4u;
        } else {
            return AVRO_ERR_INVALID_UTF8;
        }
    }
    return AVRO_OK;
}

/* bytes: long length followed by raw octets */
WASM_EXPORT int32_t avro_encode_bytes(
    BYTE *out, uint32_t cap, uint32_t off,
    const BYTE *data, uint32_t data_len, uint32_t *out_next_off
) {
    uint32_t pos = off;
    int32_t rc;
    if (out == NULL || (data == NULL && data_len > 0u) || off > cap) {
        return AVRO_ERR_NULL;
    }
    rc = avro_encode_long(out, cap, pos, (int64_t)data_len, &pos);
    if (rc != AVRO_OK) {
        return rc;
    }
    if ((cap - pos) < data_len) {
        return AVRO_ERR_BUF_FULL;
    }
    if (data_len > 0u) {
        avro_memcpy(out + pos, data, (size_t)data_len);
    }
    pos += data_len;
    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_decode_bytes_span(
    const BYTE *buf, uint32_t len, uint32_t off,
    uint32_t *out_data_off, uint32_t *out_data_len, uint32_t *out_next_off
) {
    int64_t slen = 0;
    uint32_t pos = off;
    uint32_t ulen;
    int32_t rc;

    if (buf == NULL || off > len) {
        return AVRO_ERR_NULL;
    }
    rc = avro_decode_long(buf, len, pos, &slen, &pos);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (slen < 0) {
        return AVRO_ERR_INVALID_LEN;
    }
    if ((uint64_t)slen > (uint64_t)(len - pos)) {
        return AVRO_ERR_TRUNCATED;
    }
    ulen = (uint32_t)slen;
    if (out_data_off != NULL) {
        *out_data_off = pos;
    }
    if (out_data_len != NULL) {
        *out_data_len = ulen;
    }
    if (out_next_off != NULL) {
        *out_next_off = pos + ulen;
    }
    return AVRO_OK;
}

/* string: long length followed by UTF-8 bytes */
WASM_EXPORT int32_t avro_encode_string(
    BYTE *out, uint32_t cap, uint32_t off,
    const BYTE *utf8, uint32_t utf8_len, uint32_t validate_utf8, uint32_t *out_next_off
) {
    if (validate_utf8 != 0u) {
        int32_t rc = avro_validate_utf8(utf8, utf8_len);
        if (rc != AVRO_OK) {
            return rc;
        }
    }
    return avro_encode_bytes(out, cap, off, utf8, utf8_len, out_next_off);
}

WASM_EXPORT int32_t avro_decode_string_span(
    const BYTE *buf, uint32_t len, uint32_t off, uint32_t validate_utf8,
    uint32_t *out_str_off, uint32_t *out_str_len, uint32_t *out_next_off
) {
    uint32_t s_off = 0u;
    uint32_t s_len = 0u;
    int32_t rc = avro_decode_bytes_span(buf, len, off, &s_off, &s_len, out_next_off);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (validate_utf8 != 0u) {
        rc = avro_validate_utf8(buf + s_off, s_len);
        if (rc != AVRO_OK) {
            return rc;
        }
    }
    if (out_str_off != NULL) {
        *out_str_off = s_off;
    }
    if (out_str_len != NULL) {
        *out_str_len = s_len;
    }
    return AVRO_OK;
}

/* fixed: exact fixed_len raw octets, no length prefix */
WASM_EXPORT int32_t avro_encode_fixed(
    BYTE *out, uint32_t cap, uint32_t off,
    const BYTE *data, uint32_t fixed_len, uint32_t *out_next_off
) {
    if (out == NULL || (data == NULL && fixed_len > 0u) || off > cap) {
        return AVRO_ERR_NULL;
    }
    if ((cap - off) < fixed_len) {
        return AVRO_ERR_BUF_FULL;
    }
    if (fixed_len > 0u) {
        avro_memcpy(out + off, data, (size_t)fixed_len);
    }
    if (out_next_off != NULL) {
        *out_next_off = off + fixed_len;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_decode_fixed_span(
    const BYTE *buf, uint32_t len, uint32_t off, uint32_t fixed_len,
    uint32_t *out_data_off, uint32_t *out_next_off
) {
    if (buf == NULL || off > len) {
        return AVRO_ERR_NULL;
    }
    if ((len - off) < fixed_len) {
        return AVRO_ERR_TRUNCATED;
    }
    if (out_data_off != NULL) {
        *out_data_off = off;
    }
    if (out_next_off != NULL) {
        *out_next_off = off + fixed_len;
    }
    return AVRO_OK;
}

/* ---- Container count/size block helpers (array and map) ---- */

WASM_EXPORT int32_t avro_encode_block_header(
    BYTE *out, uint32_t cap, uint32_t off,
    int64_t item_count, uint32_t include_byte_size, uint64_t byte_size,
    uint32_t *out_next_off
) {
    uint32_t pos = off;
    int32_t rc;
    if (item_count < 0) {
        return AVRO_ERR_BAD_BLOCK_COUNT;
    }
    if (item_count == 0) {
        return avro_encode_long(out, cap, pos, 0, out_next_off);
    }
    if (include_byte_size != 0u) {
        if (byte_size > (uint64_t)INT64_MAX) {
            return AVRO_ERR_BAD_BLOCK_SIZE;
        }
        /* Negative count signals that a long byte_size immediately follows. */
        rc = avro_encode_long(out, cap, pos, -item_count, &pos);
        if (rc != AVRO_OK) {
            return rc;
        }
        return avro_encode_long(out, cap, pos, (int64_t)byte_size, out_next_off);
    }
    return avro_encode_long(out, cap, pos, item_count, out_next_off);
}

WASM_EXPORT int32_t avro_encode_block_end(
    BYTE *out, uint32_t cap, uint32_t off, uint32_t *out_next_off
) {
    return avro_encode_long(out, cap, off, 0, out_next_off);
}

WASM_EXPORT int32_t avro_decode_block_header(
    const BYTE *buf, uint32_t len, uint32_t off, AvroBlockHeader *out_bh
) {
    int64_t raw_count = 0;
    uint32_t pos = off;
    AvroBlockHeader bh;
    int32_t rc;

    if (buf == NULL || off > len) {
        return AVRO_ERR_NULL;
    }
    avro_memzero((BYTE *)&bh, sizeof(bh));

    rc = avro_decode_long(buf, len, pos, &raw_count, &pos);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (raw_count == 0) {
        bh.count = 0;
        bh.is_end = 1u;
        bh.next_off = pos;
    } else if (raw_count < 0) {
        int64_t bsize = 0;
        /* Guard against INT64_MIN negation overflow. */
        if (raw_count == INT64_MIN) {
            return AVRO_ERR_BAD_BLOCK_COUNT;
        }
        bh.count = -raw_count;
        bh.is_negative = 1u;
        bh.has_size = 1u;
        rc = avro_decode_long(buf, len, pos, &bsize, &pos);
        if (rc != AVRO_OK) {
            return rc;
        }
        if (bsize < 0) {
            return AVRO_ERR_BAD_BLOCK_SIZE;
        }
        if ((uint64_t)bsize > (uint64_t)(len - pos)) {
            return AVRO_ERR_TRUNCATED;
        }
        bh.byte_size = (uint64_t)bsize;
        bh.next_off = pos;
    } else {
        bh.count = raw_count;
        bh.next_off = pos;
    }

    if (out_bh != NULL) {
        *out_bh = bh;
    }
    g_bhead_state = bh;
    return AVRO_OK;
}

/* Convenience wrapper storing result in g_bhead_state for wasm callers. */
WASM_EXPORT int32_t avro_decode_block_header_static(
    const BYTE *buf, uint32_t len, uint32_t off
) {
    return avro_decode_block_header(buf, len, off, &g_bhead_state);
}

/*
 * Parse and validate an Avro map<string, bytes> starting at map_off.
 * Optionally looks up one key (if target_key != NULL).
 * Always populates out_entries and out_next_off when non-NULL.
 */
static int32_t avro_scan_map_string_bytes(
    const BYTE *buf, uint32_t len, uint32_t map_off, uint32_t flags,
    const BYTE *target_key, uint32_t target_key_len,
    uint32_t *out_val_off, uint32_t *out_val_len, uint32_t *out_found,
    uint32_t *out_entries, uint32_t *out_next_off
) {
    uint32_t pos = map_off;
    uint32_t total_entries = 0u;
    uint32_t found = 0u;
    uint32_t found_off = 0u;
    uint32_t found_len = 0u;
    uint32_t block_iter = 0u;
    uint32_t validate_utf8 = (flags & AVRO_FLAG_VALIDATE_UTF8) != 0u ? 1u : 0u;

    if (buf == NULL || map_off > len) {
        return AVRO_ERR_NULL;
    }

    for (;;) {
        AvroBlockHeader bh;
        uint32_t block_data_start;
        uint32_t block_end = 0u;
        int64_t i;
        int32_t rc;

        if (++block_iter > AVRO_MAX_CONTAINER_ITER) {
            return AVRO_ERR_LIMIT_EXCEEDED;
        }
        rc = avro_decode_block_header(buf, len, pos, &bh);
        if (rc != AVRO_OK) {
            return rc;
        }
        pos = bh.next_off;
        if (bh.is_end != 0u) {
            break;
        }
        block_data_start = pos;
        if (bh.has_size != 0u) {
            block_end = block_data_start + (uint32_t)bh.byte_size;
        }
        for (i = 0; i < bh.count; i++) {
            uint32_t k_off = 0u, k_len = 0u;
            uint32_t v_off = 0u, v_len = 0u;
            if (total_entries >= AVRO_MAX_CONTAINER_ITER) {
                return AVRO_ERR_LIMIT_EXCEEDED;
            }
            rc = avro_decode_string_span(buf, len, pos, validate_utf8, &k_off, &k_len, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
            if (bh.has_size != 0u && pos > block_end) {
                return AVRO_ERR_BAD_BLOCK_SIZE;
            }
            rc = avro_decode_bytes_span(buf, len, pos, &v_off, &v_len, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
            if (bh.has_size != 0u && pos > block_end) {
                return AVRO_ERR_BAD_BLOCK_SIZE;
            }
            if (target_key != NULL && avro_bytes_eq(buf + k_off, k_len, target_key, target_key_len)) {
                found = 1u;
                found_off = v_off;
                found_len = v_len;
            }
            total_entries++;
        }
        if (bh.has_size != 0u && pos != block_end) {
            return AVRO_ERR_BAD_BLOCK_SIZE;
        }
    }

    if (out_found != NULL) {
        *out_found = found;
    }
    if (out_val_off != NULL) {
        *out_val_off = found_off;
    }
    if (out_val_len != NULL) {
        *out_val_len = found_len;
    }
    if (out_entries != NULL) {
        *out_entries = total_entries;
    }
    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_skip_map_string_bytes(
    const BYTE *buf, uint32_t len, uint32_t map_off, uint32_t flags,
    uint32_t *out_entries, uint32_t *out_next_off
) {
    return avro_scan_map_string_bytes(
        buf, len, map_off, flags, NULL, 0u,
        NULL, NULL, NULL, out_entries, out_next_off
    );
}

WASM_EXPORT int32_t avro_map_find_bytes(
    const BYTE *buf, uint32_t len, uint32_t map_off, uint32_t flags,
    const BYTE *key, uint32_t key_len,
    uint32_t *out_val_off, uint32_t *out_val_len
) {
    uint32_t found = 0u;
    int32_t rc;
    if (key == NULL && key_len > 0u) {
        return AVRO_ERR_NULL;
    }
    rc = avro_scan_map_string_bytes(
        buf, len, map_off, flags, key, key_len,
        out_val_off, out_val_len, &found, NULL, NULL
    );
    if (rc != AVRO_OK) {
        return rc;
    }
    return found != 0u ? AVRO_OK : AVRO_ERR_NOT_FOUND;
}

/*
 * Walk an Avro array of bytes/string items, validating every block header
 * (including negative count + byte_size consistency) and returning total
 * item count and end offset.
 */
WASM_EXPORT int32_t avro_validate_array_bytes(
    const BYTE *buf, uint32_t len, uint32_t arr_off,
    uint32_t *out_item_count, uint32_t *out_next_off
) {
    uint32_t pos = arr_off;
    uint32_t total = 0u;
    uint32_t block_iter = 0u;

    if (buf == NULL || arr_off > len) {
        return AVRO_ERR_NULL;
    }
    for (;;) {
        AvroBlockHeader bh;
        uint32_t block_end = 0u;
        int64_t i;
        int32_t rc;

        if (++block_iter > AVRO_MAX_CONTAINER_ITER) {
            return AVRO_ERR_LIMIT_EXCEEDED;
        }
        rc = avro_decode_block_header(buf, len, pos, &bh);
        if (rc != AVRO_OK) {
            return rc;
        }
        pos = bh.next_off;
        if (bh.is_end != 0u) {
            break;
        }
        if (bh.has_size != 0u) {
            block_end = pos + (uint32_t)bh.byte_size;
        }
        for (i = 0; i < bh.count; i++) {
            if (total >= AVRO_MAX_CONTAINER_ITER) {
                return AVRO_ERR_LIMIT_EXCEEDED;
            }
            rc = avro_decode_bytes_span(buf, len, pos, NULL, NULL, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
            if (bh.has_size != 0u && pos > block_end) {
                return AVRO_ERR_BAD_BLOCK_SIZE;
            }
            total++;
        }
        if (bh.has_size != 0u && pos != block_end) {
            return AVRO_ERR_BAD_BLOCK_SIZE;
        }
    }
    if (out_item_count != NULL) {
        *out_item_count = total;
    }
    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    return AVRO_OK;
}

/* ---- Object Container File ("Obj\x01") parser and writer ---- */

WASM_EXPORT int32_t avro_ocf_check_magic(const BYTE *buf, uint32_t len) {
    if (buf == NULL) {
        return AVRO_ERR_NULL;
    }
    if (len < AVRO_MAGIC_SIZE) {
        return AVRO_ERR_TRUNCATED;
    }
    return avro_memcmp(buf, AVRO_OCF_MAGIC, AVRO_MAGIC_SIZE) == 0
        ? AVRO_OK
        : AVRO_ERR_BAD_MAGIC;
}

WASM_EXPORT int32_t avro_ocf_parse_header(
    const BYTE *buf, uint32_t len, uint32_t flags, AvroOcfHeader *out_hdr
) {
    AvroOcfHeader hdr;
    uint32_t pos = 0u;
    uint32_t meta_start;
    uint32_t entries = 0u;
    uint32_t block_iter = 0u;
    uint32_t validate_utf8 = (flags & AVRO_FLAG_VALIDATE_UTF8) != 0u ? 1u : 0u;
    int32_t rc;

    if (buf == NULL) {
        return AVRO_ERR_NULL;
    }
    avro_memzero((BYTE *)&hdr, sizeof(hdr));

    rc = avro_ocf_check_magic(buf, len);
    if (rc != AVRO_OK) {
        return rc;
    }
    pos = AVRO_MAGIC_SIZE;
    meta_start = pos;

    /* Walk metadata map<string, bytes> and capture avro.schema / avro.codec. */
    for (;;) {
        AvroBlockHeader bh;
        uint32_t block_end = 0u;
        int64_t i;

        if (++block_iter > AVRO_MAX_CONTAINER_ITER) {
            return AVRO_ERR_LIMIT_EXCEEDED;
        }
        rc = avro_decode_block_header(buf, len, pos, &bh);
        if (rc != AVRO_OK) {
            return rc;
        }
        pos = bh.next_off;
        if (bh.is_end != 0u) {
            break;
        }
        if (bh.has_size != 0u) {
            block_end = pos + (uint32_t)bh.byte_size;
        }
        for (i = 0; i < bh.count; i++) {
            uint32_t k_off = 0u, k_len = 0u;
            uint32_t v_off = 0u, v_len = 0u;
            if (entries >= AVRO_MAX_CONTAINER_ITER) {
                return AVRO_ERR_LIMIT_EXCEEDED;
            }
            rc = avro_decode_string_span(buf, len, pos, validate_utf8, &k_off, &k_len, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
            if (bh.has_size != 0u && pos > block_end) {
                return AVRO_ERR_BAD_BLOCK_SIZE;
            }
            rc = avro_decode_bytes_span(buf, len, pos, &v_off, &v_len, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
            if (bh.has_size != 0u && pos > block_end) {
                return AVRO_ERR_BAD_BLOCK_SIZE;
            }
            if (avro_bytes_eq(buf + k_off, k_len, AVRO_KEY_SCHEMA, (uint32_t)sizeof(AVRO_KEY_SCHEMA))) {
                hdr.has_schema = 1u;
                hdr.schema_off = v_off;
                hdr.schema_len = v_len;
            } else if (avro_bytes_eq(buf + k_off, k_len, AVRO_KEY_CODEC, (uint32_t)sizeof(AVRO_KEY_CODEC))) {
                hdr.has_codec = 1u;
                hdr.codec_off = v_off;
                hdr.codec_len = v_len;
            }
            entries++;
        }
        if (bh.has_size != 0u && pos != block_end) {
            return AVRO_ERR_BAD_BLOCK_SIZE;
        }
    }

    if ((flags & AVRO_FLAG_REQUIRE_SCHEMA) != 0u && hdr.has_schema == 0u) {
        return AVRO_ERR_MISSING_SCHEMA;
    }

    if ((len - pos) < AVRO_SYNC_SIZE) {
        return AVRO_ERR_TRUNCATED;
    }

    hdr.metadata_off = meta_start;
    hdr.metadata_len = pos - meta_start;
    hdr.metadata_entries = entries;
    hdr.sync_off = pos;
    avro_memcpy(hdr.sync, buf + pos, AVRO_SYNC_SIZE);
    hdr.first_block_off = pos + AVRO_SYNC_SIZE;
    hdr.valid = 1u;

    g_hdr_state = hdr;
    if (out_hdr != NULL) {
        *out_hdr = hdr;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_ocf_parse_header_static(
    const BYTE *buf, uint32_t len, uint32_t flags
) {
    return avro_ocf_parse_header(buf, len, flags, &g_hdr_state);
}

WASM_EXPORT int32_t avro_ocf_read_block(
    const BYTE *buf, uint32_t len, uint32_t off,
    const BYTE *expected_sync16, AvroOcfBlock *out_blk
) {
    AvroOcfBlock blk;
    int64_t obj_count = 0;
    int64_t byte_count = 0;
    uint32_t pos = off;
    uint32_t rem;
    uint32_t ubytes;
    int32_t rc;

    if (buf == NULL || expected_sync16 == NULL || off > len) {
        return AVRO_ERR_NULL;
    }
    avro_memzero((BYTE *)&blk, sizeof(blk));

    rc = avro_decode_long(buf, len, pos, &obj_count, &pos);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (obj_count < 0) {
        return AVRO_ERR_BAD_BLOCK_COUNT;
    }

    rc = avro_decode_long(buf, len, pos, &byte_count, &pos);
    if (rc != AVRO_OK) {
        return rc;
    }
    if (byte_count < 0) {
        return AVRO_ERR_BAD_BLOCK_SIZE;
    }

    rem = len - pos;
    if ((uint64_t)byte_count > (uint64_t)rem) {
        return AVRO_ERR_TRUNCATED;
    }
    ubytes = (uint32_t)byte_count;
    if ((rem - ubytes) < AVRO_SYNC_SIZE) {
        return AVRO_ERR_TRUNCATED;
    }

    if (avro_memcmp(buf + pos + ubytes, expected_sync16, AVRO_SYNC_SIZE) != 0) {
        return AVRO_ERR_SYNC_MISMATCH;
    }

    blk.valid = 1u;
    blk.block_off = off;
    blk.object_count = (uint64_t)obj_count;
    blk.data_off = pos;
    blk.data_len = ubytes;
    blk.sync_off = pos + ubytes;
    blk.next_off = pos + ubytes + AVRO_SYNC_SIZE;

    g_blk_state = blk;
    if (out_blk != NULL) {
        *out_blk = blk;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_ocf_read_block_static(
    const BYTE *buf, uint32_t len, uint32_t off, const BYTE *expected_sync16
) {
    return avro_ocf_read_block(buf, len, off, expected_sync16, &g_blk_state);
}

WASM_EXPORT int32_t avro_ocf_walk_blocks(
    const BYTE *buf, uint32_t len, uint32_t first_block_off,
    const BYTE *expected_sync16, uint32_t max_blocks,
    AvroOcfWalkStats *out_stats
) {
    AvroOcfWalkStats stats;
    uint32_t pos = first_block_off;

    if (buf == NULL || expected_sync16 == NULL || first_block_off > len) {
        return AVRO_ERR_NULL;
    }
    avro_memzero((BYTE *)&stats, sizeof(stats));

    while (pos < len) {
        AvroOcfBlock blk;
        int32_t rc;
        if (max_blocks != 0u && stats.block_count >= max_blocks) {
            return AVRO_ERR_LIMIT_EXCEEDED;
        }
        rc = avro_ocf_read_block(buf, len, pos, expected_sync16, &blk);
        if (rc != AVRO_OK) {
            return rc;
        }
        stats.block_count++;
        stats.total_objects += blk.object_count;
        stats.total_data_bytes += blk.data_len;
        pos = blk.next_off;
    }
    stats.end_off = pos;

    g_walk_state = stats;
    if (out_stats != NULL) {
        *out_stats = stats;
    }
    return AVRO_OK;
}

/*
 * End-to-end OCF validator: parses header (requiring avro.schema by default
 * when AVRO_FLAG_REQUIRE_SCHEMA is set), walks every data block, and verifies
 * every trailing 16-byte sync marker. Results land in g_hdr_state and g_walk_state.
 */
WASM_EXPORT int32_t avro_ocf_parse_all(
    const BYTE *buf, uint32_t len, uint32_t flags, uint32_t max_blocks
) {
    int32_t rc = avro_ocf_parse_header(buf, len, flags, &g_hdr_state);
    if (rc != AVRO_OK) {
        return rc;
    }
    return avro_ocf_walk_blocks(
        buf, len, g_hdr_state.first_block_off,
        g_hdr_state.sync, max_blocks, &g_walk_state
    );
}

WASM_EXPORT int32_t avro_ocf_lookup_meta(
    const BYTE *buf, uint32_t len, const AvroOcfHeader *hdr,
    const BYTE *key, uint32_t key_len,
    uint32_t *out_val_off, uint32_t *out_val_len
) {
    if (buf == NULL || hdr == NULL || hdr->valid == 0u) {
        return AVRO_ERR_NULL;
    }
    return avro_map_find_bytes(
        buf, len, hdr->metadata_off, AVRO_FLAG_NONE,
        key, key_len, out_val_off, out_val_len
    );
}

WASM_EXPORT int32_t avro_ocf_write_header(
    BYTE *out, uint32_t cap,
    const BYTE *schema, uint32_t schema_len,
    const BYTE *codec, uint32_t codec_len,
    const BYTE *sync16, uint32_t *out_written
) {
    uint32_t pos = 0u;
    int64_t entry_count = 0;
    int32_t rc;

    if (out == NULL || sync16 == NULL) {
        return AVRO_ERR_NULL;
    }
    if (schema != NULL || schema_len > 0u) {
        if (schema == NULL) {
            return AVRO_ERR_NULL;
        }
        entry_count++;
    }
    if (codec != NULL && codec_len > 0u) {
        entry_count++;
    }

    if (cap < AVRO_MAGIC_SIZE) {
        return AVRO_ERR_BUF_FULL;
    }
    avro_memcpy(out + pos, AVRO_OCF_MAGIC, AVRO_MAGIC_SIZE);
    pos += AVRO_MAGIC_SIZE;

    if (entry_count > 0) {
        rc = avro_encode_block_header(out, cap, pos, entry_count, 0u, 0ULL, &pos);
        if (rc != AVRO_OK) {
            return rc;
        }
        if (schema != NULL || schema_len > 0u) {
            rc = avro_encode_string(out, cap, pos, AVRO_KEY_SCHEMA, (uint32_t)sizeof(AVRO_KEY_SCHEMA), 0u, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
            rc = avro_encode_bytes(out, cap, pos, schema, schema_len, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
        }
        if (codec != NULL && codec_len > 0u) {
            rc = avro_encode_string(out, cap, pos, AVRO_KEY_CODEC, (uint32_t)sizeof(AVRO_KEY_CODEC), 0u, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
            rc = avro_encode_bytes(out, cap, pos, codec, codec_len, &pos);
            if (rc != AVRO_OK) {
                return rc;
            }
        }
    }

    rc = avro_encode_block_end(out, cap, pos, &pos);
    if (rc != AVRO_OK) {
        return rc;
    }

    if ((cap - pos) < AVRO_SYNC_SIZE) {
        return AVRO_ERR_BUF_FULL;
    }
    avro_memcpy(out + pos, sync16, AVRO_SYNC_SIZE);
    pos += AVRO_SYNC_SIZE;

    if (out_written != NULL) {
        *out_written = pos;
    }
    return AVRO_OK;
}

WASM_EXPORT int32_t avro_ocf_write_block(
    BYTE *out, uint32_t cap, uint32_t off,
    uint64_t obj_count, const BYTE *data, uint32_t data_len,
    const BYTE *sync16, uint32_t *out_next_off
) {
    uint32_t pos = off;
    int32_t rc;

    if (out == NULL || sync16 == NULL || (data == NULL && data_len > 0u) || off > cap) {
        return AVRO_ERR_NULL;
    }
    if (obj_count > (uint64_t)INT64_MAX) {
        return AVRO_ERR_BAD_BLOCK_COUNT;
    }
    rc = avro_encode_long(out, cap, pos, (int64_t)obj_count, &pos);
    if (rc != AVRO_OK) {
        return rc;
    }
    rc = avro_encode_long(out, cap, pos, (int64_t)data_len, &pos);
    if (rc != AVRO_OK) {
        return rc;
    }
    if ((cap - pos) < data_len) {
        return AVRO_ERR_BUF_FULL;
    }
    if (data_len > 0u) {
        avro_memcpy(out + pos, data, (size_t)data_len);
        pos += data_len;
    }
    if ((cap - pos) < AVRO_SYNC_SIZE) {
        return AVRO_ERR_BUF_FULL;
    }
    avro_memcpy(out + pos, sync16, AVRO_SYNC_SIZE);
    pos += AVRO_SYNC_SIZE;

    if (out_next_off != NULL) {
        *out_next_off = pos;
    }
    return AVRO_OK;
}
