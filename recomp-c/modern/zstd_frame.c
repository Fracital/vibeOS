/*
 * Modern Zstandard (Zstd) RFC 8878 frame header, block header, skippable
 * frame, dictionary header, and XXH64 content-checksum parser ported to
 * standalone C for wasm32-freestanding.
 *
 * Specifications and origins:
 *   - RFC 8878: Zstandard Compression and the 'application/zstd' Media Type
 *       Section 3.1.1:   Zstandard Frames (magic 0xFD2FB528 LE)
 *       Section 3.1.1.1: Frame Header (FHD, Window_Descriptor, Dict_ID, FCS)
 *       Section 3.1.1.2: Blocks (3-byte Block_Header: Last_Block, Type, Size)
 *       Section 3.1.1.5: Skippable Frames (0x184D2A50..0x184D2A5F LE)
 *       Section 5:       Dictionary Format (magic 0xEC30A437 LE)
 *   - xxHash XXH64 Specification (Yann Collet):
 *       64-bit hash with Zstd content checksum taking the low 32 bits LE.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI and constants (RFC 8878) ---- */

#define ZSTD_ABI_VERSION          0x00010000u

#define ZSTD_MAGIC_NUMBER         0xFD2FB528u
#define ZSTD_MAGIC_SKIPPABLE_BASE 0x184D2A50u
#define ZSTD_MAGIC_SKIPPABLE_MASK 0xFFFFFFF0u
#define ZSTD_MAGIC_DICTIONARY     0xEC30A437u

#define ZSTD_FRAME_HEADER_MIN     6u
#define ZSTD_FRAME_HEADER_MAX     18u
#define ZSTD_SKIPPABLE_HDR_SIZE   8u
#define ZSTD_BLOCK_HEADER_SIZE    3u
#define ZSTD_CHECKSUM_SIZE        4u
#define ZSTD_DICT_HEADER_MIN      8u
#define ZSTD_BLOCK_SIZE_MAX       131072u /* 128 KiB */

/* Block types (RFC 8878 Section 3.1.1.2) */
#define ZSTD_BLOCK_RAW            0u
#define ZSTD_BLOCK_RLE            1u
#define ZSTD_BLOCK_COMPRESSED     2u
#define ZSTD_BLOCK_RESERVED       3u

/* Frame kinds */
#define ZSTD_FRAME_KIND_UNKNOWN   0u
#define ZSTD_FRAME_KIND_ZSTD      1u
#define ZSTD_FRAME_KIND_SKIPPABLE 2u

/* Status / error codes */
#define ZSTD_OK                   0
#define ZSTD_ERR_INVALID         -1
#define ZSTD_ERR_TRUNCATED       -2
#define ZSTD_ERR_RESERVED        -3
#define ZSTD_ERR_BUFFER_SMALL    -4
#define ZSTD_ERR_BAD_MAGIC       -5
#define ZSTD_ERR_BAD_BLOCK_TYPE  -6
#define ZSTD_ERR_BLOCK_TOO_LARGE -7
#define ZSTD_ERR_UNSUPPORTED     -8
#define ZSTD_ERR_CHECKSUM        -9
#define ZSTD_ERR_SIZE_MISMATCH   -10

/* XXH64 primes (xxHash specification) */
#define XXH64_PRIME1 0x9E3779B185EBCA87ULL
#define XXH64_PRIME2 0xC2B2AE3D27D4EB4FULL
#define XXH64_PRIME3 0x165667B19E3779F9ULL
#define XXH64_PRIME4 0x85EBCA77C2B2AE63ULL
#define XXH64_PRIME5 0x27D4EB2F165667C5ULL

/* Static scratch buffers (avoid large stack frames on wasm32) */
#define ZSTD_SCRATCH_SIZE         16384u
#define ZSTD_OUTPUT_SIZE          16384u
#define ZSTD_MAX_TRACKED_BLOCKS   256u

static BYTE g_zstd_scratch[ZSTD_SCRATCH_SIZE];
static BYTE g_zstd_output[ZSTD_OUTPUT_SIZE];

/* ---- Parsed state structures ---- */

typedef struct {
    uint64_t total_len;
    uint64_t v1;
    uint64_t v2;
    uint64_t v3;
    uint64_t v4;
    uint32_t memsize;
    uint32_t reserved;
    uint64_t seed;
    BYTE     mem64[32];
} XXH64_STATE;

typedef struct {
    uint32_t magic;
    uint32_t header_size;
    uint32_t frame_kind;
    BYTE     fhd;
    BYTE     fcs_flag;
    BYTE     single_segment;
    BYTE     unused_bit;
    BYTE     reserved_bit;
    BYTE     content_checksum_flag;
    BYTE     dict_id_flag;
    BYTE     window_descriptor;
    uint32_t window_log;
    uint64_t window_size;
    uint32_t did_field_size;
    uint32_t dict_id;
    uint32_t fcs_field_size;
    uint64_t frame_content_size;
    uint32_t skippable_id;
    uint64_t skippable_size;
} ZSTD_FRAME_HEADER;

typedef struct {
    uint32_t raw_header;
    BYTE     last_block;
    BYTE     block_type;
    WORD     reserved;
    uint32_t block_size;
    uint32_t payload_size;
} ZSTD_BLOCK_HEADER;

typedef struct {
    uint32_t magic;
    uint32_t dict_id;
    uint32_t is_formatted;
    uint32_t header_size;
    uint32_t payload_size;
} ZSTD_DICT_HEADER;

typedef struct {
    uint32_t frame_count;
    uint32_t zstd_frame_count;
    uint32_t skippable_frame_count;
    uint32_t block_count;
    uint32_t raw_block_count;
    uint32_t rle_block_count;
    uint32_t compressed_block_count;
    uint32_t bytes_consumed;
    uint32_t bytes_produced;
    uint32_t has_checksum;
    uint32_t stored_checksum;
    uint32_t computed_checksum;
    uint32_t checksum_verified;
    uint32_t checksum_valid;
    uint32_t has_content_size;
    uint64_t expected_content_size;
    uint32_t last_status;
    uint32_t last_block_type;
    uint32_t last_block_size;
} ZSTD_WALK_RESULT;

static XXH64_STATE       g_xxh64;
static ZSTD_FRAME_HEADER g_frame_hdr;
static ZSTD_BLOCK_HEADER g_block_hdr;
static ZSTD_DICT_HEADER  g_dict_hdr;
static ZSTD_WALK_RESULT  g_walk;

/* ---- Freestanding memory and endian helpers ---- */

INTERNAL void zstd_zero(BYTE *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void zstd_copy(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void zstd_fill(BYTE *dst, BYTE value, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = value;
    }
}

INTERNAL uint16_t zstd_read_le16(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t zstd_read_le24(const BYTE *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16);
}

INTERNAL uint32_t zstd_read_le32(const BYTE *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL uint64_t zstd_read_le64(const BYTE *p) {
    return ((uint64_t)zstd_read_le32(p)) |
           ((uint64_t)zstd_read_le32(p + 4) << 32);
}

INTERNAL void zstd_write_le32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void zstd_write_le64(BYTE *p, uint64_t v) {
    zstd_write_le32(p, (uint32_t)(v & 0xFFFFFFFFu));
    zstd_write_le32(p + 4, (uint32_t)(v >> 32));
}

/* ---- XXH64 implementation ---- */

INTERNAL uint64_t xxh64_rotl(uint64_t x, uint32_t r) {
    return (x << r) | (x >> (64u - r));
}

INTERNAL uint64_t xxh64_round(uint64_t acc, uint64_t input) {
    acc += input * XXH64_PRIME2;
    acc = xxh64_rotl(acc, 31u);
    acc *= XXH64_PRIME1;
    return acc;
}

INTERNAL uint64_t xxh64_merge_round(uint64_t acc, uint64_t val) {
    val = xxh64_round(0ULL, val);
    acc ^= val;
    acc = acc * XXH64_PRIME1 + XXH64_PRIME4;
    return acc;
}

INTERNAL uint64_t xxh64_avalanche(uint64_t h) {
    h ^= h >> 33;
    h *= XXH64_PRIME2;
    h ^= h >> 29;
    h *= XXH64_PRIME3;
    h ^= h >> 32;
    return h;
}

INTERNAL void xxh64_reset_state(XXH64_STATE *st, uint64_t seed) {
    st->total_len = 0ULL;
    st->v1 = seed + XXH64_PRIME1 + XXH64_PRIME2;
    st->v2 = seed + XXH64_PRIME2;
    st->v3 = seed;
    st->v4 = seed - XXH64_PRIME1;
    st->memsize = 0u;
    st->reserved = 0u;
    st->seed = seed;
    zstd_zero(st->mem64, 32u);
}

INTERNAL void xxh64_update_state(XXH64_STATE *st, const BYTE *data, uint32_t len) {
    const BYTE *p = data;
    const BYTE *end = data + len;

    if (len == 0u || data == NULL) {
        return;
    }

    st->total_len += (uint64_t)len;

    if (st->memsize + len < 32u) {
        zstd_copy(st->mem64 + st->memsize, data, len);
        st->memsize += len;
        return;
    }

    if (st->memsize > 0u) {
        uint32_t fill = 32u - st->memsize;
        zstd_copy(st->mem64 + st->memsize, p, fill);
        st->v1 = xxh64_round(st->v1, zstd_read_le64(st->mem64));
        st->v2 = xxh64_round(st->v2, zstd_read_le64(st->mem64 + 8));
        st->v3 = xxh64_round(st->v3, zstd_read_le64(st->mem64 + 16));
        st->v4 = xxh64_round(st->v4, zstd_read_le64(st->mem64 + 24));
        p += fill;
        st->memsize = 0u;
    }

    while ((uint32_t)(end - p) >= 32u) {
        st->v1 = xxh64_round(st->v1, zstd_read_le64(p));
        st->v2 = xxh64_round(st->v2, zstd_read_le64(p + 8));
        st->v3 = xxh64_round(st->v3, zstd_read_le64(p + 16));
        st->v4 = xxh64_round(st->v4, zstd_read_le64(p + 24));
        p += 32;
    }

    if (p < end) {
        uint32_t rem = (uint32_t)(end - p);
        zstd_copy(st->mem64, p, rem);
        st->memsize = rem;
    }
}

INTERNAL uint64_t xxh64_digest_state(const XXH64_STATE *st) {
    uint64_t h;
    const BYTE *p = st->mem64;
    const BYTE *end = st->mem64 + st->memsize;

    if (st->total_len >= 32ULL) {
        h = xxh64_rotl(st->v1, 1u) +
            xxh64_rotl(st->v2, 7u) +
            xxh64_rotl(st->v3, 12u) +
            xxh64_rotl(st->v4, 18u);
        h = xxh64_merge_round(h, st->v1);
        h = xxh64_merge_round(h, st->v2);
        h = xxh64_merge_round(h, st->v3);
        h = xxh64_merge_round(h, st->v4);
    } else {
        h = st->seed + XXH64_PRIME5;
    }

    h += st->total_len;

    while ((uint32_t)(end - p) >= 8u) {
        uint64_t k1 = xxh64_round(0ULL, zstd_read_le64(p));
        h ^= k1;
        h = xxh64_rotl(h, 27u) * XXH64_PRIME1 + XXH64_PRIME4;
        p += 8;
    }

    if ((uint32_t)(end - p) >= 4u) {
        h ^= (uint64_t)zstd_read_le32(p) * XXH64_PRIME1;
        h = xxh64_rotl(h, 23u) * XXH64_PRIME2 + XXH64_PRIME3;
        p += 4;
    }

    while (p < end) {
        h ^= ((uint64_t)(*p)) * XXH64_PRIME5;
        h = xxh64_rotl(h, 11u) * XXH64_PRIME1;
        p++;
    }

    return xxh64_avalanche(h);
}

/* ---- Internal RFC 8878 helpers ---- */

INTERNAL void zstd_clear_frame_header(ZSTD_FRAME_HEADER *fh) {
    zstd_zero((BYTE *)fh, (uint32_t)sizeof(ZSTD_FRAME_HEADER));
}

INTERNAL void zstd_clear_block_header(ZSTD_BLOCK_HEADER *bh) {
    zstd_zero((BYTE *)bh, (uint32_t)sizeof(ZSTD_BLOCK_HEADER));
}

INTERNAL void zstd_clear_dict_header(ZSTD_DICT_HEADER *dh) {
    zstd_zero((BYTE *)dh, (uint32_t)sizeof(ZSTD_DICT_HEADER));
}

INTERNAL void zstd_clear_walk_result(ZSTD_WALK_RESULT *wr) {
    zstd_zero((BYTE *)wr, (uint32_t)sizeof(ZSTD_WALK_RESULT));
}

INTERNAL uint32_t zstd_did_size_from_flag(BYTE dict_id_flag) {
    switch (dict_id_flag & 3u) {
        case 0u: return 0u;
        case 1u: return 1u;
        case 2u: return 2u;
        default: return 4u;
    }
}

INTERNAL uint32_t zstd_fcs_size_from_flags(BYTE fcs_flag, BYTE single_segment) {
    switch (fcs_flag & 3u) {
        case 0u: return single_segment ? 1u : 0u;
        case 1u: return 2u;
        case 2u: return 4u;
        default: return 8u;
    }
}

INTERNAL uint64_t zstd_decode_window_descriptor(BYTE wd, uint32_t *out_log) {
    uint32_t exponent = (uint32_t)(wd >> 3);
    uint32_t mantissa = (uint32_t)(wd & 7u);
    uint32_t window_log = 10u + exponent;
    uint64_t window_base = 1ULL << window_log;
    uint64_t window_add = (window_base >> 3) * (uint64_t)mantissa;
    if (out_log != NULL) {
        *out_log = window_log;
    }
    return window_base + window_add;
}

INTERNAL int32_t zstd_is_skippable_magic(uint32_t magic) {
    return (magic & ZSTD_MAGIC_SKIPPABLE_MASK) == ZSTD_MAGIC_SKIPPABLE_BASE ? 1 : 0;
}

INTERNAL int32_t zstd_parse_frame_header_internal(
    const BYTE *src,
    uint32_t src_size,
    ZSTD_FRAME_HEADER *fh
) {
    uint32_t magic;
    uint32_t pos;
    BYTE fhd;

    zstd_clear_frame_header(fh);

    if (src == NULL) {
        return ZSTD_ERR_INVALID;
    }
    if (src_size < 4u) {
        return ZSTD_ERR_TRUNCATED;
    }

    magic = zstd_read_le32(src);
    fh->magic = magic;

    if (zstd_is_skippable_magic(magic)) {
        if (src_size < ZSTD_SKIPPABLE_HDR_SIZE) {
            return ZSTD_ERR_TRUNCATED;
        }
        fh->frame_kind = ZSTD_FRAME_KIND_SKIPPABLE;
        fh->header_size = ZSTD_SKIPPABLE_HDR_SIZE;
        fh->skippable_id = magic - ZSTD_MAGIC_SKIPPABLE_BASE;
        fh->skippable_size = (uint64_t)zstd_read_le32(src + 4);
        return ZSTD_OK;
    }

    if (magic != ZSTD_MAGIC_NUMBER) {
        return ZSTD_ERR_BAD_MAGIC;
    }

    if (src_size < 5u) {
        return ZSTD_ERR_TRUNCATED;
    }

    fh->frame_kind = ZSTD_FRAME_KIND_ZSTD;
    fhd = src[4];
    fh->fhd = fhd;
    fh->fcs_flag = (BYTE)(fhd >> 6);
    fh->single_segment = (BYTE)((fhd >> 5) & 1u);
    fh->unused_bit = (BYTE)((fhd >> 4) & 1u);
    fh->reserved_bit = (BYTE)((fhd >> 3) & 1u);
    fh->content_checksum_flag = (BYTE)((fhd >> 2) & 1u);
    fh->dict_id_flag = (BYTE)(fhd & 3u);

    if (fh->reserved_bit != 0u) {
        return ZSTD_ERR_RESERVED;
    }

    fh->did_field_size = zstd_did_size_from_flag(fh->dict_id_flag);
    fh->fcs_field_size = zstd_fcs_size_from_flags(fh->fcs_flag, fh->single_segment);

    pos = 5u;

    if (fh->single_segment == 0u) {
        if (pos + 1u > src_size) {
            return ZSTD_ERR_TRUNCATED;
        }
        fh->window_descriptor = src[pos];
        fh->window_size = zstd_decode_window_descriptor(
            fh->window_descriptor,
            &fh->window_log
        );
        pos += 1u;
    }

    if (pos + fh->did_field_size > src_size) {
        return ZSTD_ERR_TRUNCATED;
    }
    switch (fh->did_field_size) {
        case 0u: fh->dict_id = 0u; break;
        case 1u: fh->dict_id = (uint32_t)src[pos]; break;
        case 2u: fh->dict_id = (uint32_t)zstd_read_le16(src + pos); break;
        default: fh->dict_id = zstd_read_le32(src + pos); break;
    }
    pos += fh->did_field_size;

    if (pos + fh->fcs_field_size > src_size) {
        return ZSTD_ERR_TRUNCATED;
    }
    switch (fh->fcs_field_size) {
        case 0u: fh->frame_content_size = 0ULL; break;
        case 1u: fh->frame_content_size = (uint64_t)src[pos]; break;
        case 2u: fh->frame_content_size = (uint64_t)zstd_read_le16(src + pos) + 256ULL; break;
        case 4u: fh->frame_content_size = (uint64_t)zstd_read_le32(src + pos); break;
        default: fh->frame_content_size = zstd_read_le64(src + pos); break;
    }
    pos += fh->fcs_field_size;

    if (fh->single_segment != 0u) {
        /* RFC 8878 Section 3.1.1.1.2: when Single_Segment_Flag is set,
         * Window_Descriptor is omitted and window size equals content size. */
        fh->window_size = fh->frame_content_size;
        fh->window_log = 0u;
    }

    fh->header_size = pos;
    return ZSTD_OK;
}

INTERNAL int32_t zstd_parse_block_header_internal(
    const BYTE *src,
    uint32_t src_size,
    ZSTD_BLOCK_HEADER *bh
) {
    uint32_t raw;

    zstd_clear_block_header(bh);

    if (src == NULL) {
        return ZSTD_ERR_INVALID;
    }
    if (src_size < ZSTD_BLOCK_HEADER_SIZE) {
        return ZSTD_ERR_TRUNCATED;
    }

    raw = zstd_read_le24(src);
    bh->raw_header = raw;
    bh->last_block = (BYTE)(raw & 1u);
    bh->block_type = (BYTE)((raw >> 1) & 3u);
    bh->block_size = raw >> 3;

    if (bh->block_type == ZSTD_BLOCK_RESERVED) {
        return ZSTD_ERR_BAD_BLOCK_TYPE;
    }
    if (bh->block_size > ZSTD_BLOCK_SIZE_MAX) {
        return ZSTD_ERR_BLOCK_TOO_LARGE;
    }

    if (bh->block_type == ZSTD_BLOCK_RLE) {
        bh->payload_size = 1u;
    } else {
        bh->payload_size = bh->block_size;
    }

    return ZSTD_OK;
}

INTERNAL int32_t zstd_parse_dict_header_internal(
    const BYTE *src,
    uint32_t src_size,
    ZSTD_DICT_HEADER *dh
) {
    uint32_t magic;

    zstd_clear_dict_header(dh);

    if (src == NULL) {
        return ZSTD_ERR_INVALID;
    }
    if (src_size < 4u) {
        return ZSTD_ERR_TRUNCATED;
    }

    magic = zstd_read_le32(src);
    dh->magic = magic;

    if (magic == ZSTD_MAGIC_DICTIONARY) {
        if (src_size < ZSTD_DICT_HEADER_MIN) {
            return ZSTD_ERR_TRUNCATED;
        }
        dh->is_formatted = 1u;
        dh->dict_id = zstd_read_le32(src + 4);
        dh->header_size = ZSTD_DICT_HEADER_MIN;
        dh->payload_size = src_size - ZSTD_DICT_HEADER_MIN;
        return ZSTD_OK;
    }

    /* Raw content dictionary (RFC 8878 Section 5): no magic or header. */
    dh->is_formatted = 0u;
    dh->dict_id = 0u;
    dh->header_size = 0u;
    dh->payload_size = src_size;
    return ZSTD_ERR_BAD_MAGIC;
}

INTERNAL int32_t zstd_walk_internal(
    const BYTE *src,
    uint32_t src_size,
    BYTE *dst,
    uint32_t dst_cap,
    int32_t decompress_raw_rle,
    ZSTD_WALK_RESULT *wr
) {
    uint32_t pos = 0u;
    uint32_t out_pos = 0u;
    ZSTD_FRAME_HEADER fh;
    ZSTD_BLOCK_HEADER bh;
    XXH64_STATE xxh;

    zstd_clear_walk_result(wr);

    if (src == NULL) {
        wr->last_status = (uint32_t)ZSTD_ERR_INVALID;
        return ZSTD_ERR_INVALID;
    }

    while (pos < src_size) {
        int32_t rc = zstd_parse_frame_header_internal(src + pos, src_size - pos, &fh);
        if (rc != ZSTD_OK) {
            wr->last_status = (uint32_t)rc;
            wr->bytes_consumed = pos;
            wr->bytes_produced = out_pos;
            return rc;
        }

        zstd_copy((BYTE *)&g_frame_hdr, (const BYTE *)&fh, (uint32_t)sizeof(ZSTD_FRAME_HEADER));
        wr->frame_count += 1u;

        if (fh.frame_kind == ZSTD_FRAME_KIND_SKIPPABLE) {
            uint64_t skip_total = (uint64_t)fh.header_size + fh.skippable_size;
            if (skip_total > (uint64_t)(src_size - pos)) {
                wr->last_status = (uint32_t)ZSTD_ERR_TRUNCATED;
                wr->bytes_consumed = pos;
                wr->bytes_produced = out_pos;
                return ZSTD_ERR_TRUNCATED;
            }
            wr->skippable_frame_count += 1u;
            pos += (uint32_t)skip_total;
            continue;
        }

        /* Zstd frame */
        wr->zstd_frame_count += 1u;
        pos += fh.header_size;

        if (fh.fcs_field_size > 0u) {
            wr->has_content_size = 1u;
            wr->expected_content_size = fh.frame_content_size;
        } else {
            wr->has_content_size = 0u;
            wr->expected_content_size = 0ULL;
        }

        int32_t frame_decompressed_ok = decompress_raw_rle;
        uint32_t frame_out_start = out_pos;
        xxh64_reset_state(&xxh, 0ULL);

        for (;;) {
            if (pos + ZSTD_BLOCK_HEADER_SIZE > src_size) {
                wr->last_status = (uint32_t)ZSTD_ERR_TRUNCATED;
                wr->bytes_consumed = pos;
                wr->bytes_produced = out_pos;
                return ZSTD_ERR_TRUNCATED;
            }

            rc = zstd_parse_block_header_internal(src + pos, src_size - pos, &bh);
            if (rc != ZSTD_OK) {
                wr->last_status = (uint32_t)rc;
                wr->bytes_consumed = pos;
                wr->bytes_produced = out_pos;
                return rc;
            }

            zstd_copy((BYTE *)&g_block_hdr, (const BYTE *)&bh, (uint32_t)sizeof(ZSTD_BLOCK_HEADER));
            wr->block_count += 1u;
            wr->last_block_type = (uint32_t)bh.block_type;
            wr->last_block_size = bh.block_size;
            pos += ZSTD_BLOCK_HEADER_SIZE;

            if (pos + bh.payload_size > src_size) {
                wr->last_status = (uint32_t)ZSTD_ERR_TRUNCATED;
                wr->bytes_consumed = pos;
                wr->bytes_produced = out_pos;
                return ZSTD_ERR_TRUNCATED;
            }

            if (bh.block_type == ZSTD_BLOCK_RAW) {
                wr->raw_block_count += 1u;
                if (decompress_raw_rle) {
                    if (dst == NULL || out_pos + bh.block_size > dst_cap) {
                        wr->last_status = (uint32_t)ZSTD_ERR_BUFFER_SMALL;
                        wr->bytes_consumed = pos;
                        wr->bytes_produced = out_pos;
                        return ZSTD_ERR_BUFFER_SMALL;
                    }
                    zstd_copy(dst + out_pos, src + pos, bh.block_size);
                    if (fh.content_checksum_flag) {
                        xxh64_update_state(&xxh, src + pos, bh.block_size);
                    }
                    out_pos += bh.block_size;
                }
            } else if (bh.block_type == ZSTD_BLOCK_RLE) {
                BYTE fill_byte = src[pos];
                wr->rle_block_count += 1u;
                if (decompress_raw_rle) {
                    if (dst == NULL || out_pos + bh.block_size > dst_cap) {
                        wr->last_status = (uint32_t)ZSTD_ERR_BUFFER_SMALL;
                        wr->bytes_consumed = pos;
                        wr->bytes_produced = out_pos;
                        return ZSTD_ERR_BUFFER_SMALL;
                    }
                    zstd_fill(dst + out_pos, fill_byte, bh.block_size);
                    if (fh.content_checksum_flag) {
                        xxh64_update_state(&xxh, dst + out_pos, bh.block_size);
                    }
                    out_pos += bh.block_size;
                }
            } else {
                wr->compressed_block_count += 1u;
                if (decompress_raw_rle) {
                    wr->last_status = (uint32_t)ZSTD_ERR_UNSUPPORTED;
                    wr->bytes_consumed = pos;
                    wr->bytes_produced = out_pos;
                    return ZSTD_ERR_UNSUPPORTED;
                }
                frame_decompressed_ok = 0;
            }

            pos += bh.payload_size;

            if (bh.last_block != 0u) {
                break;
            }
        }

        if (fh.content_checksum_flag != 0u) {
            uint32_t stored;
            if (pos + ZSTD_CHECKSUM_SIZE > src_size) {
                wr->last_status = (uint32_t)ZSTD_ERR_TRUNCATED;
                wr->bytes_consumed = pos;
                wr->bytes_produced = out_pos;
                return ZSTD_ERR_TRUNCATED;
            }
            stored = zstd_read_le32(src + pos);
            pos += ZSTD_CHECKSUM_SIZE;
            wr->has_checksum = 1u;
            wr->stored_checksum = stored;

            if (frame_decompressed_ok) {
                uint32_t computed = (uint32_t)(xxh64_digest_state(&xxh) & 0xFFFFFFFFULL);
                wr->computed_checksum = computed;
                wr->checksum_verified = 1u;
                wr->checksum_valid = (computed == stored) ? 1u : 0u;
                if (computed != stored) {
                    wr->last_status = (uint32_t)ZSTD_ERR_CHECKSUM;
                    wr->bytes_consumed = pos;
                    wr->bytes_produced = out_pos;
                    return ZSTD_ERR_CHECKSUM;
                }
            }
        } else {
            wr->has_checksum = 0u;
            wr->stored_checksum = 0u;
            wr->computed_checksum = 0u;
            wr->checksum_verified = 0u;
            wr->checksum_valid = 0u;
        }

        if (frame_decompressed_ok && fh.fcs_field_size > 0u) {
            uint64_t frame_out_len = (uint64_t)(out_pos - frame_out_start);
            if (frame_out_len != fh.frame_content_size) {
                wr->last_status = (uint32_t)ZSTD_ERR_SIZE_MISMATCH;
                wr->bytes_consumed = pos;
                wr->bytes_produced = out_pos;
                return ZSTD_ERR_SIZE_MISMATCH;
            }
        }
    }

    wr->bytes_consumed = pos;
    wr->bytes_produced = out_pos;
    wr->last_status = (uint32_t)ZSTD_OK;
    return ZSTD_OK;
}

/* ---- Exported API ---- */

WASM_EXPORT uint32_t zstd_abi_version(void) {
    return ZSTD_ABI_VERSION;
}

WASM_EXPORT BYTE *zstd_scratch_ptr(void) {
    return g_zstd_scratch;
}

WASM_EXPORT uint32_t zstd_scratch_size(void) {
    return ZSTD_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *zstd_output_ptr(void) {
    return g_zstd_output;
}

WASM_EXPORT uint32_t zstd_output_size(void) {
    return ZSTD_OUTPUT_SIZE;
}

/* XXH64 exports */

WASM_EXPORT void zstd_xxh64_reset(uint64_t seed) {
    xxh64_reset_state(&g_xxh64, seed);
}

WASM_EXPORT void zstd_xxh64_reset_u32(uint32_t seed_lo, uint32_t seed_hi) {
    uint64_t seed = (uint64_t)seed_lo | ((uint64_t)seed_hi << 32);
    xxh64_reset_state(&g_xxh64, seed);
}

WASM_EXPORT void zstd_xxh64_update(const BYTE *data, uint32_t len) {
    xxh64_update_state(&g_xxh64, data, len);
}

WASM_EXPORT uint64_t zstd_xxh64_digest(void) {
    return xxh64_digest_state(&g_xxh64);
}

WASM_EXPORT uint32_t zstd_xxh64_digest_lo(void) {
    return (uint32_t)(xxh64_digest_state(&g_xxh64) & 0xFFFFFFFFULL);
}

WASM_EXPORT uint32_t zstd_xxh64_digest_hi(void) {
    return (uint32_t)(xxh64_digest_state(&g_xxh64) >> 32);
}

WASM_EXPORT uint64_t zstd_xxh64(const BYTE *data, uint32_t len, uint64_t seed) {
    XXH64_STATE st;
    xxh64_reset_state(&st, seed);
    xxh64_update_state(&st, data, len);
    return xxh64_digest_state(&st);
}

WASM_EXPORT uint32_t zstd_content_checksum(const BYTE *data, uint32_t len) {
    XXH64_STATE st;
    xxh64_reset_state(&st, 0ULL);
    xxh64_update_state(&st, data, len);
    return (uint32_t)(xxh64_digest_state(&st) & 0xFFFFFFFFULL);
}

/* Frame magic and descriptor helpers */

WASM_EXPORT int32_t zstd_is_frame_magic(uint32_t magic) {
    return (magic == ZSTD_MAGIC_NUMBER) ? 1 : 0;
}

WASM_EXPORT int32_t zstd_is_skippable_frame_magic(uint32_t magic) {
    return zstd_is_skippable_magic(magic);
}

WASM_EXPORT int32_t zstd_is_dict_magic(uint32_t magic) {
    return (magic == ZSTD_MAGIC_DICTIONARY) ? 1 : 0;
}

WASM_EXPORT uint64_t zstd_window_descriptor_decode(BYTE wd) {
    return zstd_decode_window_descriptor(wd, NULL);
}

WASM_EXPORT uint32_t zstd_window_descriptor_log(BYTE wd) {
    uint32_t wlog = 0u;
    (void)zstd_decode_window_descriptor(wd, &wlog);
    return wlog;
}

WASM_EXPORT uint32_t zstd_fhd_fcs_size(BYTE fhd) {
    return zstd_fcs_size_from_flags((BYTE)(fhd >> 6), (BYTE)((fhd >> 5) & 1u));
}

WASM_EXPORT uint32_t zstd_fhd_did_size(BYTE fhd) {
    return zstd_did_size_from_flag((BYTE)(fhd & 3u));
}

/* Frame header parser */

WASM_EXPORT int32_t zstd_parse_frame_header(const BYTE *src, uint32_t src_size) {
    return zstd_parse_frame_header_internal(src, src_size, &g_frame_hdr);
}

WASM_EXPORT uint32_t zstd_frame_hdr_magic(void)         { return g_frame_hdr.magic; }
WASM_EXPORT uint32_t zstd_frame_hdr_size(void)          { return g_frame_hdr.header_size; }
WASM_EXPORT uint32_t zstd_frame_hdr_kind(void)          { return g_frame_hdr.frame_kind; }
WASM_EXPORT uint32_t zstd_frame_hdr_fhd(void)           { return (uint32_t)g_frame_hdr.fhd; }
WASM_EXPORT uint32_t zstd_frame_hdr_fcs_flag(void)      { return (uint32_t)g_frame_hdr.fcs_flag; }
WASM_EXPORT uint32_t zstd_frame_hdr_single_seg(void)    { return (uint32_t)g_frame_hdr.single_segment; }
WASM_EXPORT uint32_t zstd_frame_hdr_reserved_bit(void)  { return (uint32_t)g_frame_hdr.reserved_bit; }
WASM_EXPORT uint32_t zstd_frame_hdr_has_checksum(void)  { return (uint32_t)g_frame_hdr.content_checksum_flag; }
WASM_EXPORT uint32_t zstd_frame_hdr_did_flag(void)      { return (uint32_t)g_frame_hdr.dict_id_flag; }
WASM_EXPORT uint32_t zstd_frame_hdr_window_desc(void)   { return (uint32_t)g_frame_hdr.window_descriptor; }
WASM_EXPORT uint32_t zstd_frame_hdr_window_log(void)    { return g_frame_hdr.window_log; }
WASM_EXPORT uint64_t zstd_frame_hdr_window_size(void)   { return g_frame_hdr.window_size; }
WASM_EXPORT uint32_t zstd_frame_hdr_window_size_lo(void){ return (uint32_t)(g_frame_hdr.window_size & 0xFFFFFFFFULL); }
WASM_EXPORT uint32_t zstd_frame_hdr_window_size_hi(void){ return (uint32_t)(g_frame_hdr.window_size >> 32); }
WASM_EXPORT uint32_t zstd_frame_hdr_did_size(void)      { return g_frame_hdr.did_field_size; }
WASM_EXPORT uint32_t zstd_frame_hdr_dict_id(void)       { return g_frame_hdr.dict_id; }
WASM_EXPORT uint32_t zstd_frame_hdr_fcs_size(void)      { return g_frame_hdr.fcs_field_size; }
WASM_EXPORT uint64_t zstd_frame_hdr_content_size(void)  { return g_frame_hdr.frame_content_size; }
WASM_EXPORT uint32_t zstd_frame_hdr_content_size_lo(void){ return (uint32_t)(g_frame_hdr.frame_content_size & 0xFFFFFFFFULL); }
WASM_EXPORT uint32_t zstd_frame_hdr_content_size_hi(void){ return (uint32_t)(g_frame_hdr.frame_content_size >> 32); }
WASM_EXPORT uint32_t zstd_frame_hdr_skippable_id(void)  { return g_frame_hdr.skippable_id; }
WASM_EXPORT uint64_t zstd_frame_hdr_skippable_size(void){ return g_frame_hdr.skippable_size; }

/* Block header parser */

WASM_EXPORT int32_t zstd_parse_block_header(const BYTE *src, uint32_t src_size) {
    return zstd_parse_block_header_internal(src, src_size, &g_block_hdr);
}

WASM_EXPORT uint32_t zstd_block_hdr_raw(void)          { return g_block_hdr.raw_header; }
WASM_EXPORT uint32_t zstd_block_hdr_last(void)         { return (uint32_t)g_block_hdr.last_block; }
WASM_EXPORT uint32_t zstd_block_hdr_type(void)         { return (uint32_t)g_block_hdr.block_type; }
WASM_EXPORT uint32_t zstd_block_hdr_size(void)         { return g_block_hdr.block_size; }
WASM_EXPORT uint32_t zstd_block_hdr_payload_size(void) { return g_block_hdr.payload_size; }

/* Dictionary header parser */

WASM_EXPORT int32_t zstd_parse_dict_header(const BYTE *src, uint32_t src_size) {
    return zstd_parse_dict_header_internal(src, src_size, &g_dict_hdr);
}

WASM_EXPORT uint32_t zstd_dict_hdr_magic(void)        { return g_dict_hdr.magic; }
WASM_EXPORT uint32_t zstd_dict_hdr_id(void)           { return g_dict_hdr.dict_id; }
WASM_EXPORT uint32_t zstd_dict_hdr_is_formatted(void) { return g_dict_hdr.is_formatted; }
WASM_EXPORT uint32_t zstd_dict_hdr_size(void)         { return g_dict_hdr.header_size; }
WASM_EXPORT uint32_t zstd_dict_hdr_payload_size(void) { return g_dict_hdr.payload_size; }

/* Frame walker and Raw/RLE decompressor */

WASM_EXPORT int32_t zstd_walk_frames(const BYTE *src, uint32_t src_size) {
    return zstd_walk_internal(src, src_size, NULL, 0u, 0, &g_walk);
}

WASM_EXPORT int32_t zstd_decompress_raw_rle(
    const BYTE *src,
    uint32_t src_size,
    BYTE *dst,
    uint32_t dst_cap
) {
    int32_t rc = zstd_walk_internal(src, src_size, dst, dst_cap, 1, &g_walk);
    if (rc != ZSTD_OK) {
        return rc;
    }
    return (int32_t)g_walk.bytes_produced;
}

WASM_EXPORT uint32_t zstd_walk_frame_count(void)           { return g_walk.frame_count; }
WASM_EXPORT uint32_t zstd_walk_zstd_frame_count(void)      { return g_walk.zstd_frame_count; }
WASM_EXPORT uint32_t zstd_walk_skippable_frame_count(void) { return g_walk.skippable_frame_count; }
WASM_EXPORT uint32_t zstd_walk_block_count(void)           { return g_walk.block_count; }
WASM_EXPORT uint32_t zstd_walk_raw_block_count(void)       { return g_walk.raw_block_count; }
WASM_EXPORT uint32_t zstd_walk_rle_block_count(void)       { return g_walk.rle_block_count; }
WASM_EXPORT uint32_t zstd_walk_compressed_block_count(void){ return g_walk.compressed_block_count; }
WASM_EXPORT uint32_t zstd_walk_bytes_consumed(void)        { return g_walk.bytes_consumed; }
WASM_EXPORT uint32_t zstd_walk_bytes_produced(void)        { return g_walk.bytes_produced; }
WASM_EXPORT uint32_t zstd_walk_has_checksum(void)          { return g_walk.has_checksum; }
WASM_EXPORT uint32_t zstd_walk_stored_checksum(void)       { return g_walk.stored_checksum; }
WASM_EXPORT uint32_t zstd_walk_computed_checksum(void)     { return g_walk.computed_checksum; }
WASM_EXPORT uint32_t zstd_walk_checksum_verified(void)     { return g_walk.checksum_verified; }
WASM_EXPORT uint32_t zstd_walk_checksum_valid(void)        { return g_walk.checksum_valid; }
WASM_EXPORT uint32_t zstd_walk_has_content_size(void)      { return g_walk.has_content_size; }
WASM_EXPORT uint64_t zstd_walk_expected_content_size(void) { return g_walk.expected_content_size; }
WASM_EXPORT uint32_t zstd_walk_last_status(void)           { return g_walk.last_status; }
WASM_EXPORT uint32_t zstd_walk_last_block_type(void)       { return g_walk.last_block_type; }
WASM_EXPORT uint32_t zstd_walk_last_block_size(void)       { return g_walk.last_block_size; }
