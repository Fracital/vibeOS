/*
 * Standalone freestanding wasm32 7z Signature Header and RAR5 Block/VINT
 * Header codec.
 *
 * Implements:
 *   1. Standard IEEE CRC-32 (ISO 3309 / PKZIP, reflected poly 0xEDB88320).
 *   2. 7z Signature Header (32 bytes):
 *        magic 37 7A BC AF 27 1C (6B),
 *        version major/minor (0.4),
 *        StartHeaderCRC (4B LE IEEE CRC-32 over next 20 bytes),
 *        NextHeaderOffset (8B LE),
 *        NextHeaderSize (8B LE),
 *        NextHeaderCRC (4B LE).
 *      Encode, decode, verify StartHeaderCRC, and verify NextHeaderCRC.
 *   3. 7z Encoded UINT64 (variable-length leading-ones prefix, 1 to 9 bytes)
 *      encode and decode.
 *   4. RAR5 VINT (LEB128-style 7-bit LE groups, max 10 bytes)
 *      encode and decode with truncation and overflow checks.
 *   5. RAR5 Signature (8 bytes: 52 61 72 21 1A 07 01 00) and Block Header
 *      parser/encoder:
 *        CRC-32 IEEE (4B LE over HeaderSize VINT + header body),
 *        HeaderSize VINT,
 *        HeaderType VINT (MAIN=1, FILE=2, SERVICE=3, CRYPT=4, ENDARC=5),
 *        HeaderFlags VINT (EXTRA_AREA, DATA_AREA, SKIP_IF_UNKNOWN,
 *                          SPLIT_BEFORE, SPLIT_AFTER, CHILD, INHERITED),
 *        optional ExtraAreaSize VINT and DataSize VINT.
 *      Verifies HeaderCRC and bounds.
 *   6. RAR5 File Header compression info bitfield decoder and encoder
 *      (version, solid flag, method 0..5, dictionary size exponent/bytes/KB).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + byte loops).
 *   - No 64-bit multiply/divide patterns that emit __multi3 or libcalls.
 *   - Exported scalar parameters use uint8_t/uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define RAR5_7Z_MODULE_VERSION          0x00010000u

/* ---- Status / error codes ---- */

#define R7Z_OK                          0
#define R7Z_ERR_NULL                    (-1)
#define R7Z_ERR_SIZE                    (-2)
#define R7Z_ERR_MAGIC                   (-3)
#define R7Z_ERR_VERSION                 (-4)
#define R7Z_ERR_CRC                     (-5)
#define R7Z_ERR_TRUNCATED               (-6)
#define R7Z_ERR_OVERFLOW                (-7)
#define R7Z_ERR_TYPE                    (-8)
#define R7Z_ERR_BOUNDS                  (-9)
#define R7Z_ERR_PARAM                   (-10)

/* ---- 7z constants ---- */

#define SZ_SIG_SIZE                     6u
#define SZ_START_HDR_SIZE               32u
#define SZ_START_HDR_CRC_OFF            8u
#define SZ_NEXT_HDR_OFF_OFF             12u
#define SZ_NEXT_HDR_SIZE_OFF            20u
#define SZ_NEXT_HDR_CRC_OFF             28u
#define SZ_START_HDR_BODY_LEN           20u
#define SZ_VER_MAJOR                    0u
#define SZ_VER_MINOR                    4u
#define SZ_UINT64_MAX_BYTES             9u

/* ---- RAR5 constants ---- */

#define RAR5_SIG_SIZE                   8u
#define RAR5_VINT_MAX_BYTES             10u
#define RAR5_MIN_HDR_SIZE               7u /* 4B CRC + >=1B size + >=1B type + >=1B flags */

#define RAR5_HDR_MAIN                   1u
#define RAR5_HDR_FILE                   2u
#define RAR5_HDR_SERVICE                3u
#define RAR5_HDR_CRYPT                  4u
#define RAR5_HDR_ENDARC                 5u

#define RAR5_HFL_EXTRA_AREA             0x0001u
#define RAR5_HFL_DATA_AREA              0x0002u
#define RAR5_HFL_SKIP_IF_UNKNOWN        0x0004u
#define RAR5_HFL_SPLIT_BEFORE           0x0008u
#define RAR5_HFL_SPLIT_AFTER            0x0010u
#define RAR5_HFL_CHILD                  0x0020u
#define RAR5_HFL_INHERITED              0x0040u

/* Compression info bitfield masks (RAR5 archive format). */
#define RAR5_COMP_VER_MASK              0x003Fu
#define RAR5_COMP_SOLID_MASK            0x0040u
#define RAR5_COMP_METHOD_MASK           0x0380u
#define RAR5_COMP_METHOD_SHIFT          7u
#define RAR5_COMP_DICT_MASK             0x3C00u
#define RAR5_COMP_DICT_SHIFT            10u
#define RAR5_COMP_DICT_MAX_EXP          15u
#define RAR5_COMP_METHOD_MAX            5u
#define RAR5_COMP_BASE_DICT_KB          128u

/* ---- Static scratch and last-decoded state ---- */

#define R7Z_SCRATCH_SIZE                16384u

static uint8_t  g_scratch[R7Z_SCRATCH_SIZE];
static uint32_t g_crc32_table[256];
static uint32_t g_crc32_ready = 0u;

typedef struct {
    uint32_t valid;
    uint32_t ver_major;
    uint32_t ver_minor;
    uint32_t start_hdr_crc;
    uint32_t next_hdr_off_lo;
    uint32_t next_hdr_off_hi;
    uint32_t next_hdr_size_lo;
    uint32_t next_hdr_size_hi;
    uint32_t next_hdr_crc;
} sz_header_t;

typedef struct {
    uint32_t valid;
    uint32_t header_crc;
    uint32_t computed_crc;
    uint32_t header_size;
    uint32_t header_size_vint_len;
    uint32_t header_type;
    uint32_t header_flags;
    uint32_t extra_area_size;
    uint32_t data_size_lo;
    uint32_t data_size_hi;
    uint32_t body_offset;
    uint32_t body_size;
    uint32_t extra_offset;
    uint32_t data_offset;
    uint32_t header_total_size;
    uint32_t next_block_offset_lo;
    uint32_t next_block_offset_hi;
} rar5_block_hdr_t;

typedef struct {
    uint32_t valid;
    uint32_t version;
    uint32_t is_solid;
    uint32_t method;
    uint32_t dict_exp;
    uint32_t dict_size_kb;
    uint32_t dict_size_bytes_lo;
    uint32_t dict_size_bytes_hi;
    uint32_t reserved_bits;
} rar5_comp_info_t;

typedef struct {
    uint32_t lo;
    uint32_t hi;
    uint32_t len;
} varint_res_t;

static sz_header_t      g_last_sz;
static rar5_block_hdr_t g_last_rar5;
static rar5_comp_info_t g_last_comp;
static varint_res_t     g_last_varint;

static const uint8_t k_sz_magic[SZ_SIG_SIZE] = {
    0x37u, 0x7Au, 0xBCu, 0xAFu, 0x27u, 0x1Cu
};

static const uint8_t k_rar5_magic[RAR5_SIG_SIZE] = {
    0x52u, 0x61u, 0x72u, 0x21u, 0x1Au, 0x07u, 0x01u, 0x00u
};

/* ---- Freestanding byte/endian helpers ---- */

INTERNAL void r7z_zero(uint8_t *dst, uint32_t len) {
    volatile uint8_t *v = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        v[i] = 0u;
    }
}

INTERNAL void r7z_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *v = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        v[i] = src[i];
    }
}

INTERNAL uint32_t r7z_read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8u) |
           ((uint32_t)p[2] << 16u) |
           ((uint32_t)p[3] << 24u);
}

INTERNAL void r7z_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8u) & 0xFFu);
    p[2] = (uint8_t)((v >> 16u) & 0xFFu);
    p[3] = (uint8_t)((v >> 24u) & 0xFFu);
}

/* Overflow-safe 64-bit addition using split 32-bit halves (avoids __multi3). */
INTERNAL int r7z_add_u64(uint32_t a_lo, uint32_t a_hi,
                         uint32_t b_lo, uint32_t b_hi,
                         uint32_t *out_lo, uint32_t *out_hi) {
    uint32_t lo = a_lo + b_lo;
    uint32_t carry = (lo < a_lo) ? 1u : 0u;
    uint32_t hi = a_hi + b_hi;
    if (hi < a_hi) {
        return R7Z_ERR_OVERFLOW;
    }
    if (carry != 0u) {
        if (hi == 0xFFFFFFFFu) {
            return R7Z_ERR_OVERFLOW;
        }
        hi += 1u;
    }
    *out_lo = lo;
    *out_hi = hi;
    return R7Z_OK;
}

/* Shift a 64-bit split value left by s (0 <= s < 64). */
INTERNAL void r7z_shl_u64(uint32_t lo, uint32_t hi, uint32_t s,
                          uint32_t *out_lo, uint32_t *out_hi) {
    if (s == 0u) {
        *out_lo = lo;
        *out_hi = hi;
    } else if (s < 32u) {
        *out_lo = lo << s;
        *out_hi = (hi << s) | (lo >> (32u - s));
    } else if (s < 64u) {
        *out_lo = 0u;
        *out_hi = lo << (s - 32u);
    } else {
        *out_lo = 0u;
        *out_hi = 0u;
    }
}

/* OR a single byte shifted by s (0 <= s <= 56) into split 64-bit value. */
INTERNAL void r7z_or_byte_u64(uint32_t *lo, uint32_t *hi, uint8_t b, uint32_t s) {
    uint32_t v = (uint32_t)b;
    if (s < 32u) {
        *lo |= (v << s);
        if (s > 24u) {
            *hi |= (v >> (32u - s));
        }
    } else if (s < 64u) {
        *hi |= (v << (s - 32u));
    }
}

/* ---- IEEE CRC-32 ---- */

INTERNAL void crc32_init(void) {
    uint32_t i;
    uint32_t j;
    if (g_crc32_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t c = i;
        for (j = 0u; j < 8u; j++) {
            if ((c & 1u) != 0u) {
                c = 0xEDB88320u ^ (c >> 1u);
            } else {
                c >>= 1u;
            }
        }
        g_crc32_table[i] = c;
    }
    g_crc32_ready = 1u;
}

INTERNAL uint32_t crc32_update(uint32_t crc, const uint8_t *data, uint32_t len) {
    uint32_t i;
    crc32_init();
    for (i = 0u; i < len; i++) {
        crc = g_crc32_table[(crc ^ (uint32_t)data[i]) & 0xFFu] ^ (crc >> 8u);
    }
    return crc;
}

INTERNAL uint32_t crc32_ieee(const uint8_t *data, uint32_t len) {
    return crc32_update(0xFFFFFFFFu, data, len) ^ 0xFFFFFFFFu;
}

/* ---- Internal 7z Encoded UINT64 codec ---- */

INTERNAL int sz_decode_u64_internal(const uint8_t *buf, uint32_t buf_len,
                                    uint32_t *out_lo, uint32_t *out_hi,
                                    uint32_t *out_len) {
    uint8_t first;
    uint8_t mask;
    uint32_t extra = 0u;
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    uint32_t i;

    if (buf == NULL || out_lo == NULL || out_hi == NULL || out_len == NULL) {
        return R7Z_ERR_NULL;
    }
    if (buf_len == 0u) {
        return R7Z_ERR_TRUNCATED;
    }

    first = buf[0];
    mask = 0x80u;
    while (extra < 8u && (first & mask) != 0u) {
        extra++;
        mask >>= 1u;
    }

    if (buf_len < 1u + extra) {
        return R7Z_ERR_TRUNCATED;
    }

    for (i = 0u; i < extra; i++) {
        r7z_or_byte_u64(&lo, &hi, buf[1u + i], i * 8u);
    }

    if (extra < 8u) {
        uint8_t rem_mask = (uint8_t)(mask - 1u);
        uint8_t top = (uint8_t)(first & rem_mask);
        r7z_or_byte_u64(&lo, &hi, top, extra * 8u);
    }

    *out_lo = lo;
    *out_hi = hi;
    *out_len = 1u + extra;
    return R7Z_OK;
}

INTERNAL int sz_encode_u64_internal(uint32_t lo, uint32_t hi,
                                    uint8_t *out, uint32_t out_cap,
                                    uint32_t *out_len) {
    uint32_t extra = 0u;
    uint32_t i;
    uint8_t prefix;
    uint32_t top;

    if (out == NULL || out_len == NULL) {
        return R7Z_ERR_NULL;
    }

    /* Choose smallest extra byte count in 0..8. */
    if (hi == 0u) {
        if (lo < 0x80u) {
            extra = 0u;
        } else if (lo < 0x4000u) {
            extra = 1u;
        } else if (lo < 0x200000u) {
            extra = 2u;
        } else if (lo < 0x10000000u) {
            extra = 3u;
        } else {
            extra = 4u;
        }
    } else {
        if (hi < 0x08u) {
            extra = 4u;
        } else if (hi < 0x0400u) {
            extra = 5u;
        } else if (hi < 0x020000u) {
            extra = 6u;
        } else if (hi < 0x01000000u) {
            extra = 7u;
        } else {
            extra = 8u;
        }
    }

    if (out_cap < 1u + extra) {
        return R7Z_ERR_SIZE;
    }

    if (extra == 8u) {
        out[0] = 0xFFu;
        r7z_write_u32_le(out + 1u, lo);
        r7z_write_u32_le(out + 5u, hi);
        *out_len = 9u;
        return R7Z_OK;
    }

    prefix = (uint8_t)(0xFFu << (8u - extra));
    for (i = 0u; i < extra; i++) {
        uint32_t shift = i * 8u;
        uint32_t b;
        if (shift < 32u) {
            b = (lo >> shift) & 0xFFu;
        } else {
            b = (hi >> (shift - 32u)) & 0xFFu;
        }
        out[1u + i] = (uint8_t)b;
    }

    if (extra < 4u) {
        top = (lo >> (extra * 8u)) & 0xFFu;
    } else {
        top = (hi >> ((extra - 4u) * 8u)) & 0xFFu;
    }
    out[0] = (uint8_t)(prefix | (uint8_t)top);
    *out_len = 1u + extra;
    return R7Z_OK;
}

/* ---- Internal RAR5 VINT codec ---- */

INTERNAL int rar5_decode_vint_internal(const uint8_t *buf, uint32_t buf_len,
                                       uint32_t *out_lo, uint32_t *out_hi,
                                       uint32_t *out_len) {
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    uint32_t i;

    if (buf == NULL || out_lo == NULL || out_hi == NULL || out_len == NULL) {
        return R7Z_ERR_NULL;
    }
    if (buf_len == 0u) {
        return R7Z_ERR_TRUNCATED;
    }

    for (i = 0u; i < RAR5_VINT_MAX_BYTES; i++) {
        uint8_t b;
        uint8_t data;
        uint32_t shift;
        if (i >= buf_len) {
            return R7Z_ERR_TRUNCATED;
        }
        b = buf[i];
        data = (uint8_t)(b & 0x7Fu);
        shift = i * 7u;

        /* 10th byte (shift = 63) may only hold bit 0 and no continuation bit. */
        if (i == 9u) {
            if ((b & 0x80u) != 0u || data > 1u) {
                return R7Z_ERR_OVERFLOW;
            }
            hi |= ((uint32_t)data << 31u);
            *out_lo = lo;
            *out_hi = hi;
            *out_len = 10u;
            return R7Z_OK;
        }

        if (shift < 32u) {
            lo |= ((uint32_t)data << shift);
            if (shift > 25u) {
                hi |= ((uint32_t)data >> (32u - shift));
            }
        } else {
            hi |= ((uint32_t)data << (shift - 32u));
        }

        if ((b & 0x80u) == 0u) {
            *out_lo = lo;
            *out_hi = hi;
            *out_len = i + 1u;
            return R7Z_OK;
        }
    }

    return R7Z_ERR_OVERFLOW;
}

INTERNAL int rar5_encode_vint_internal(uint32_t lo, uint32_t hi,
                                       uint8_t *out, uint32_t out_cap,
                                       uint32_t *out_len) {
    uint32_t cur_lo = lo;
    uint32_t cur_hi = hi;
    uint32_t n = 0u;

    if (out == NULL || out_len == NULL) {
        return R7Z_ERR_NULL;
    }

    do {
        uint8_t b = (uint8_t)(cur_lo & 0x7Fu);
        uint32_t next_lo = (cur_lo >> 7u) | (cur_hi << 25u);
        uint32_t next_hi = (cur_hi >> 7u);
        if (n >= out_cap) {
            return R7Z_ERR_SIZE;
        }
        if (n >= RAR5_VINT_MAX_BYTES) {
            return R7Z_ERR_OVERFLOW;
        }
        if (next_lo != 0u || next_hi != 0u) {
            b |= 0x80u;
        }
        out[n++] = b;
        cur_lo = next_lo;
        cur_hi = next_hi;
    } while (cur_lo != 0u || cur_hi != 0u);

    *out_len = n;
    return R7Z_OK;
}

/* ---- Internal signature checks ---- */

INTERNAL int check_magic(const uint8_t *buf, uint32_t len,
                         const uint8_t *magic, uint32_t magic_len) {
    uint32_t i;
    if (buf == NULL || len < magic_len) {
        return 0;
    }
    for (i = 0u; i < magic_len; i++) {
        if (buf[i] != magic[i]) {
            return 0;
        }
    }
    return 1;
}

/* ---- Exported module / scratch / CRC helpers ---- */

WASM_EXPORT uint32_t rar5_7z_version(void) {
    return RAR5_7Z_MODULE_VERSION;
}

WASM_EXPORT uint8_t *rar5_7z_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t rar5_7z_scratch_size(void) {
    return R7Z_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t rar5_7z_crc32(const uint8_t *data, uint32_t len) {
    if (data == NULL && len != 0u) {
        return 0u;
    }
    return crc32_ieee(data, len);
}

/* ---- Exported 7z Signature Header API ---- */

WASM_EXPORT int32_t sz_check_signature(const uint8_t *buf, uint32_t len) {
    return check_magic(buf, len, k_sz_magic, SZ_SIG_SIZE);
}

WASM_EXPORT int32_t sz_encode_start_header(uint8_t *out, uint32_t out_cap,
                                           uint32_t next_off_lo, uint32_t next_off_hi,
                                           uint32_t next_size_lo, uint32_t next_size_hi,
                                           uint32_t next_crc) {
    uint32_t start_crc;
    if (out == NULL) {
        return R7Z_ERR_NULL;
    }
    if (out_cap < SZ_START_HDR_SIZE) {
        return R7Z_ERR_SIZE;
    }

    r7z_copy(out, k_sz_magic, SZ_SIG_SIZE);
    out[6] = (uint8_t)SZ_VER_MAJOR;
    out[7] = (uint8_t)SZ_VER_MINOR;

    r7z_write_u32_le(out + SZ_NEXT_HDR_OFF_OFF, next_off_lo);
    r7z_write_u32_le(out + SZ_NEXT_HDR_OFF_OFF + 4u, next_off_hi);
    r7z_write_u32_le(out + SZ_NEXT_HDR_SIZE_OFF, next_size_lo);
    r7z_write_u32_le(out + SZ_NEXT_HDR_SIZE_OFF + 4u, next_size_hi);
    r7z_write_u32_le(out + SZ_NEXT_HDR_CRC_OFF, next_crc);

    start_crc = crc32_ieee(out + SZ_NEXT_HDR_OFF_OFF, SZ_START_HDR_BODY_LEN);
    r7z_write_u32_le(out + SZ_START_HDR_CRC_OFF, start_crc);

    r7z_zero((uint8_t *)&g_last_sz, (uint32_t)sizeof(g_last_sz));
    g_last_sz.valid = 1u;
    g_last_sz.ver_major = SZ_VER_MAJOR;
    g_last_sz.ver_minor = SZ_VER_MINOR;
    g_last_sz.start_hdr_crc = start_crc;
    g_last_sz.next_hdr_off_lo = next_off_lo;
    g_last_sz.next_hdr_off_hi = next_off_hi;
    g_last_sz.next_hdr_size_lo = next_size_lo;
    g_last_sz.next_hdr_size_hi = next_size_hi;
    g_last_sz.next_hdr_crc = next_crc;

    return (int32_t)SZ_START_HDR_SIZE;
}

WASM_EXPORT int32_t sz_decode_start_header(const uint8_t *buf, uint32_t len) {
    uint32_t start_crc;
    uint32_t computed_crc;

    r7z_zero((uint8_t *)&g_last_sz, (uint32_t)sizeof(g_last_sz));
    if (buf == NULL) {
        return R7Z_ERR_NULL;
    }
    if (len < SZ_START_HDR_SIZE) {
        return R7Z_ERR_SIZE;
    }
    if (check_magic(buf, len, k_sz_magic, SZ_SIG_SIZE) == 0) {
        return R7Z_ERR_MAGIC;
    }

    start_crc = r7z_read_u32_le(buf + SZ_START_HDR_CRC_OFF);
    computed_crc = crc32_ieee(buf + SZ_NEXT_HDR_OFF_OFF, SZ_START_HDR_BODY_LEN);
    if (start_crc != computed_crc) {
        return R7Z_ERR_CRC;
    }

    g_last_sz.valid = 1u;
    g_last_sz.ver_major = (uint32_t)buf[6];
    g_last_sz.ver_minor = (uint32_t)buf[7];
    g_last_sz.start_hdr_crc = start_crc;
    g_last_sz.next_hdr_off_lo = r7z_read_u32_le(buf + SZ_NEXT_HDR_OFF_OFF);
    g_last_sz.next_hdr_off_hi = r7z_read_u32_le(buf + SZ_NEXT_HDR_OFF_OFF + 4u);
    g_last_sz.next_hdr_size_lo = r7z_read_u32_le(buf + SZ_NEXT_HDR_SIZE_OFF);
    g_last_sz.next_hdr_size_hi = r7z_read_u32_le(buf + SZ_NEXT_HDR_SIZE_OFF + 4u);
    g_last_sz.next_hdr_crc = r7z_read_u32_le(buf + SZ_NEXT_HDR_CRC_OFF);

    return R7Z_OK;
}

WASM_EXPORT int32_t sz_verify_next_header_crc(const uint8_t *archive_buf,
                                              uint32_t archive_len) {
    int32_t rc;
    uint32_t nh_start;
    uint32_t nh_end;
    uint32_t computed;

    rc = sz_decode_start_header(archive_buf, archive_len);
    if (rc != R7Z_OK) {
        return rc;
    }

    if (g_last_sz.next_hdr_off_hi != 0u || g_last_sz.next_hdr_size_hi != 0u) {
        return R7Z_ERR_BOUNDS;
    }
    if (g_last_sz.next_hdr_off_lo > 0xFFFFFFFFu - SZ_START_HDR_SIZE) {
        return R7Z_ERR_OVERFLOW;
    }
    nh_start = SZ_START_HDR_SIZE + g_last_sz.next_hdr_off_lo;
    if (nh_start > archive_len || g_last_sz.next_hdr_size_lo > archive_len - nh_start) {
        return R7Z_ERR_BOUNDS;
    }
    nh_end = nh_start + g_last_sz.next_hdr_size_lo;
    if (nh_end > archive_len) {
        return R7Z_ERR_BOUNDS;
    }

    computed = crc32_ieee(archive_buf + nh_start, g_last_sz.next_hdr_size_lo);
    if (computed != g_last_sz.next_hdr_crc) {
        return R7Z_ERR_CRC;
    }
    return R7Z_OK;
}

WASM_EXPORT uint32_t sz_get_ver_major(void)       { return g_last_sz.ver_major; }
WASM_EXPORT uint32_t sz_get_ver_minor(void)       { return g_last_sz.ver_minor; }
WASM_EXPORT uint32_t sz_get_start_crc(void)       { return g_last_sz.start_hdr_crc; }
WASM_EXPORT uint32_t sz_get_next_off_lo(void)     { return g_last_sz.next_hdr_off_lo; }
WASM_EXPORT uint32_t sz_get_next_off_hi(void)     { return g_last_sz.next_hdr_off_hi; }
WASM_EXPORT uint32_t sz_get_next_size_lo(void)    { return g_last_sz.next_hdr_size_lo; }
WASM_EXPORT uint32_t sz_get_next_size_hi(void)    { return g_last_sz.next_hdr_size_hi; }
WASM_EXPORT uint32_t sz_get_next_crc(void)        { return g_last_sz.next_hdr_crc; }

/* ---- Exported 7z Encoded UINT64 API ---- */

WASM_EXPORT int32_t sz_encode_uint64(uint32_t lo, uint32_t hi,
                                     uint8_t *out, uint32_t out_cap) {
    uint32_t len = 0u;
    int rc = sz_encode_u64_internal(lo, hi, out, out_cap, &len);
    if (rc != R7Z_OK) {
        return rc;
    }
    g_last_varint.lo = lo;
    g_last_varint.hi = hi;
    g_last_varint.len = len;
    return (int32_t)len;
}

WASM_EXPORT int32_t sz_decode_uint64(const uint8_t *buf, uint32_t len) {
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    uint32_t consumed = 0u;
    int rc = sz_decode_u64_internal(buf, len, &lo, &hi, &consumed);
    if (rc != R7Z_OK) {
        g_last_varint.lo = 0u;
        g_last_varint.hi = 0u;
        g_last_varint.len = 0u;
        return rc;
    }
    g_last_varint.lo = lo;
    g_last_varint.hi = hi;
    g_last_varint.len = consumed;
    return (int32_t)consumed;
}

/* ---- Exported RAR5 VINT API ---- */

WASM_EXPORT int32_t rar5_encode_vint(uint32_t lo, uint32_t hi,
                                     uint8_t *out, uint32_t out_cap) {
    uint32_t len = 0u;
    int rc = rar5_encode_vint_internal(lo, hi, out, out_cap, &len);
    if (rc != R7Z_OK) {
        return rc;
    }
    g_last_varint.lo = lo;
    g_last_varint.hi = hi;
    g_last_varint.len = len;
    return (int32_t)len;
}

WASM_EXPORT int32_t rar5_decode_vint(const uint8_t *buf, uint32_t len) {
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    uint32_t consumed = 0u;
    int rc = rar5_decode_vint_internal(buf, len, &lo, &hi, &consumed);
    if (rc != R7Z_OK) {
        g_last_varint.lo = 0u;
        g_last_varint.hi = 0u;
        g_last_varint.len = 0u;
        return rc;
    }
    g_last_varint.lo = lo;
    g_last_varint.hi = hi;
    g_last_varint.len = consumed;
    return (int32_t)consumed;
}

WASM_EXPORT uint32_t r7z_get_varint_lo(void)  { return g_last_varint.lo; }
WASM_EXPORT uint32_t r7z_get_varint_hi(void)  { return g_last_varint.hi; }
WASM_EXPORT uint32_t r7z_get_varint_len(void) { return g_last_varint.len; }

/* ---- Exported RAR5 Signature & Block Header API ---- */

WASM_EXPORT int32_t rar5_check_signature(const uint8_t *buf, uint32_t len) {
    return check_magic(buf, len, k_rar5_magic, RAR5_SIG_SIZE);
}

WASM_EXPORT int32_t rar5_write_signature(uint8_t *out, uint32_t out_cap) {
    if (out == NULL) {
        return R7Z_ERR_NULL;
    }
    if (out_cap < RAR5_SIG_SIZE) {
        return R7Z_ERR_SIZE;
    }
    r7z_copy(out, k_rar5_magic, RAR5_SIG_SIZE);
    return (int32_t)RAR5_SIG_SIZE;
}

WASM_EXPORT int32_t rar5_encode_block_header(uint8_t *out, uint32_t out_cap,
                                             uint32_t header_type,
                                             uint32_t header_flags,
                                             uint32_t extra_area_size,
                                             uint32_t data_size_lo,
                                             uint32_t data_size_hi,
                                             const uint8_t *body,
                                             uint32_t body_len) {
    static uint8_t tmp_hdr[4096];
    uint32_t pos = 0u;
    uint32_t vlen = 0u;
    uint32_t hdr_size_len = 0u;
    uint32_t total_len;
    uint32_t crc;
    int rc;

    if (out == NULL) {
        return R7Z_ERR_NULL;
    }
    if (body == NULL && body_len != 0u) {
        return R7Z_ERR_NULL;
    }
    if (header_type < RAR5_HDR_MAIN || header_type > RAR5_HDR_ENDARC) {
        return R7Z_ERR_TYPE;
    }

    rc = rar5_encode_vint_internal(header_type, 0u, tmp_hdr + pos,
                                   (uint32_t)sizeof(tmp_hdr) - pos, &vlen);
    if (rc != R7Z_OK) { return rc; }
    pos += vlen;

    rc = rar5_encode_vint_internal(header_flags, 0u, tmp_hdr + pos,
                                   (uint32_t)sizeof(tmp_hdr) - pos, &vlen);
    if (rc != R7Z_OK) { return rc; }
    pos += vlen;

    if ((header_flags & RAR5_HFL_EXTRA_AREA) != 0u) {
        rc = rar5_encode_vint_internal(extra_area_size, 0u, tmp_hdr + pos,
                                       (uint32_t)sizeof(tmp_hdr) - pos, &vlen);
        if (rc != R7Z_OK) { return rc; }
        pos += vlen;
    }

    if ((header_flags & RAR5_HFL_DATA_AREA) != 0u) {
        rc = rar5_encode_vint_internal(data_size_lo, data_size_hi, tmp_hdr + pos,
                                       (uint32_t)sizeof(tmp_hdr) - pos, &vlen);
        if (rc != R7Z_OK) { return rc; }
        pos += vlen;
    }

    if (body_len > (uint32_t)sizeof(tmp_hdr) - pos) {
        return R7Z_ERR_SIZE;
    }
    if (body_len != 0u) {
        r7z_copy(tmp_hdr + pos, body, body_len);
        pos += body_len;
    }

    /* Check output capacity: 4B CRC + HeaderSize VINT + pos bytes. */
    if (out_cap < 5u) {
        return R7Z_ERR_SIZE;
    }
    rc = rar5_encode_vint_internal(pos, 0u, out + 4u, out_cap - 4u, &hdr_size_len);
    if (rc != R7Z_OK) { return rc; }
    if (pos > out_cap - 4u - hdr_size_len) {
        return R7Z_ERR_SIZE;
    }

    r7z_copy(out + 4u + hdr_size_len, tmp_hdr, pos);
    crc = crc32_ieee(out + 4u, hdr_size_len + pos);
    r7z_write_u32_le(out, crc);

    total_len = 4u + hdr_size_len + pos;
    return (int32_t)total_len;
}

WASM_EXPORT int32_t rar5_decode_block_header(const uint8_t *buf, uint32_t len) {
    uint32_t header_crc;
    uint32_t computed_crc;
    uint32_t hsz_lo = 0u, hsz_hi = 0u, hsz_len = 0u;
    uint32_t ht_lo = 0u, ht_hi = 0u, ht_len = 0u;
    uint32_t hf_lo = 0u, hf_hi = 0u, hf_len = 0u;
    uint32_t ex_lo = 0u, ex_hi = 0u, ex_len = 0u;
    uint32_t ds_lo = 0u, ds_hi = 0u, ds_len = 0u;
    uint32_t hdr_start;
    uint32_t hdr_end;
    uint32_t cur;
    uint32_t body_rem;
    uint32_t next_lo = 0u, next_hi = 0u;
    int rc;

    r7z_zero((uint8_t *)&g_last_rar5, (uint32_t)sizeof(g_last_rar5));
    if (buf == NULL) {
        return R7Z_ERR_NULL;
    }
    if (len < RAR5_MIN_HDR_SIZE) {
        return R7Z_ERR_SIZE;
    }

    header_crc = r7z_read_u32_le(buf);

    rc = rar5_decode_vint_internal(buf + 4u, len - 4u, &hsz_lo, &hsz_hi, &hsz_len);
    if (rc != R7Z_OK) {
        return rc;
    }
    if (hsz_hi != 0u || hsz_lo == 0u) {
        return R7Z_ERR_BOUNDS;
    }

    hdr_start = 4u + hsz_len;
    if (hdr_start > len || hsz_lo > len - hdr_start) {
        return R7Z_ERR_TRUNCATED;
    }
    hdr_end = hdr_start + hsz_lo;

    computed_crc = crc32_ieee(buf + 4u, hsz_len + hsz_lo);
    if (computed_crc != header_crc) {
        g_last_rar5.header_crc = header_crc;
        g_last_rar5.computed_crc = computed_crc;
        return R7Z_ERR_CRC;
    }

    cur = hdr_start;

    rc = rar5_decode_vint_internal(buf + cur, hdr_end - cur, &ht_lo, &ht_hi, &ht_len);
    if (rc != R7Z_OK) { return rc; }
    if (ht_hi != 0u || ht_lo < RAR5_HDR_MAIN || ht_lo > RAR5_HDR_ENDARC) {
        return R7Z_ERR_TYPE;
    }
    cur += ht_len;

    rc = rar5_decode_vint_internal(buf + cur, hdr_end - cur, &hf_lo, &hf_hi, &hf_len);
    if (rc != R7Z_OK) { return rc; }
    if (hf_hi != 0u) {
        return R7Z_ERR_OVERFLOW;
    }
    cur += hf_len;

    if ((hf_lo & RAR5_HFL_EXTRA_AREA) != 0u) {
        rc = rar5_decode_vint_internal(buf + cur, hdr_end - cur, &ex_lo, &ex_hi, &ex_len);
        if (rc != R7Z_OK) { return rc; }
        if (ex_hi != 0u) {
            return R7Z_ERR_BOUNDS;
        }
        cur += ex_len;
    }

    if ((hf_lo & RAR5_HFL_DATA_AREA) != 0u) {
        rc = rar5_decode_vint_internal(buf + cur, hdr_end - cur, &ds_lo, &ds_hi, &ds_len);
        if (rc != R7Z_OK) { return rc; }
        cur += ds_len;
    }

    body_rem = hdr_end - cur;
    if (ex_lo > body_rem) {
        return R7Z_ERR_BOUNDS;
    }

    rc = r7z_add_u64(hdr_end, 0u, ds_lo, ds_hi, &next_lo, &next_hi);
    if (rc != R7Z_OK) {
        return rc;
    }

    g_last_rar5.valid = 1u;
    g_last_rar5.header_crc = header_crc;
    g_last_rar5.computed_crc = computed_crc;
    g_last_rar5.header_size = hsz_lo;
    g_last_rar5.header_size_vint_len = hsz_len;
    g_last_rar5.header_type = ht_lo;
    g_last_rar5.header_flags = hf_lo;
    g_last_rar5.extra_area_size = ex_lo;
    g_last_rar5.data_size_lo = ds_lo;
    g_last_rar5.data_size_hi = ds_hi;
    g_last_rar5.body_offset = cur;
    g_last_rar5.body_size = body_rem - ex_lo;
    g_last_rar5.extra_offset = hdr_end - ex_lo;
    g_last_rar5.data_offset = hdr_end;
    g_last_rar5.header_total_size = hdr_end;
    g_last_rar5.next_block_offset_lo = next_lo;
    g_last_rar5.next_block_offset_hi = next_hi;

    return R7Z_OK;
}

WASM_EXPORT uint32_t rar5_get_header_crc(void)        { return g_last_rar5.header_crc; }
WASM_EXPORT uint32_t rar5_get_computed_crc(void)      { return g_last_rar5.computed_crc; }
WASM_EXPORT uint32_t rar5_get_header_size(void)       { return g_last_rar5.header_size; }
WASM_EXPORT uint32_t rar5_get_header_type(void)       { return g_last_rar5.header_type; }
WASM_EXPORT uint32_t rar5_get_header_flags(void)      { return g_last_rar5.header_flags; }
WASM_EXPORT uint32_t rar5_get_extra_area_size(void)   { return g_last_rar5.extra_area_size; }
WASM_EXPORT uint32_t rar5_get_data_size_lo(void)      { return g_last_rar5.data_size_lo; }
WASM_EXPORT uint32_t rar5_get_data_size_hi(void)      { return g_last_rar5.data_size_hi; }
WASM_EXPORT uint32_t rar5_get_body_offset(void)       { return g_last_rar5.body_offset; }
WASM_EXPORT uint32_t rar5_get_body_size(void)         { return g_last_rar5.body_size; }
WASM_EXPORT uint32_t rar5_get_extra_offset(void)      { return g_last_rar5.extra_offset; }
WASM_EXPORT uint32_t rar5_get_data_offset(void)       { return g_last_rar5.data_offset; }
WASM_EXPORT uint32_t rar5_get_header_total_size(void) { return g_last_rar5.header_total_size; }
WASM_EXPORT uint32_t rar5_get_next_block_lo(void)     { return g_last_rar5.next_block_offset_lo; }
WASM_EXPORT uint32_t rar5_get_next_block_hi(void)     { return g_last_rar5.next_block_offset_hi; }

/* ---- Exported RAR5 Compression Info bitfield API ---- */

WASM_EXPORT int32_t rar5_decode_comp_info(uint32_t comp_info) {
    uint32_t ver = comp_info & RAR5_COMP_VER_MASK;
    uint32_t solid = (comp_info & RAR5_COMP_SOLID_MASK) != 0u ? 1u : 0u;
    uint32_t method = (comp_info & RAR5_COMP_METHOD_MASK) >> RAR5_COMP_METHOD_SHIFT;
    uint32_t dict_exp = (comp_info & RAR5_COMP_DICT_MASK) >> RAR5_COMP_DICT_SHIFT;
    uint32_t dict_kb;
    uint32_t dlo = 0u;
    uint32_t dhi = 0u;

    r7z_zero((uint8_t *)&g_last_comp, (uint32_t)sizeof(g_last_comp));
    if (method > RAR5_COMP_METHOD_MAX) {
        return R7Z_ERR_PARAM;
    }
    if (dict_exp > RAR5_COMP_DICT_MAX_EXP) {
        return R7Z_ERR_PARAM;
    }

    dict_kb = RAR5_COMP_BASE_DICT_KB << dict_exp;
    r7z_shl_u64(1u, 0u, 17u + dict_exp, &dlo, &dhi);

    g_last_comp.valid = 1u;
    g_last_comp.version = ver;
    g_last_comp.is_solid = solid;
    g_last_comp.method = method;
    g_last_comp.dict_exp = dict_exp;
    g_last_comp.dict_size_kb = dict_kb;
    g_last_comp.dict_size_bytes_lo = dlo;
    g_last_comp.dict_size_bytes_hi = dhi;
    g_last_comp.reserved_bits = comp_info >> 14u;

    return R7Z_OK;
}

WASM_EXPORT uint32_t rar5_encode_comp_info(uint32_t version, uint8_t is_solid,
                                           uint32_t method, uint32_t dict_exp) {
    uint32_t v = version & RAR5_COMP_VER_MASK;
    if (is_solid != 0u) {
        v |= RAR5_COMP_SOLID_MASK;
    }
    v |= ((method & 0x07u) << RAR5_COMP_METHOD_SHIFT);
    v |= ((dict_exp & 0x0Fu) << RAR5_COMP_DICT_SHIFT);
    return v;
}

WASM_EXPORT uint32_t rar5_comp_get_version(void)       { return g_last_comp.version; }
WASM_EXPORT uint32_t rar5_comp_get_solid(void)         { return g_last_comp.is_solid; }
WASM_EXPORT uint32_t rar5_comp_get_method(void)        { return g_last_comp.method; }
WASM_EXPORT uint32_t rar5_comp_get_dict_exp(void)      { return g_last_comp.dict_exp; }
WASM_EXPORT uint32_t rar5_comp_get_dict_kb(void)       { return g_last_comp.dict_size_kb; }
WASM_EXPORT uint32_t rar5_comp_get_dict_bytes_lo(void) { return g_last_comp.dict_size_bytes_lo; }
WASM_EXPORT uint32_t rar5_comp_get_dict_bytes_hi(void) { return g_last_comp.dict_size_bytes_hi; }
WASM_EXPORT uint32_t rar5_comp_get_reserved(void)      { return g_last_comp.reserved_bits; }
