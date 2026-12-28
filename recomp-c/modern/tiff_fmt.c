/*
 * Standalone TIFF 6.0 and BigTIFF (version 43) image container parser,
 * IFD chain walker, tag resolver, and baseline tag extractor (backing
 * windowscodecs.dll / gdiplus.dll) for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - TIFF Revision 6.0 (Adobe Systems, 1992-06-03):
 *       8-byte header ("II" or "MM", magic 42, 32-bit IFD0 offset).
 *       12-byte IFD entries (tag:u16, type:u16, count:u32, value/offset:4B).
 *       32-bit next-IFD offset.
 *       Field types 1..12 (BYTE, ASCII, SHORT, LONG, RATIONAL, SBYTE,
 *       UNDEFINED, SSHORT, SLONG, SRATIONAL, FLOAT, DOUBLE).
 *   - TIFF Supplement 1 (Adobe PageMaker 6.0, 1995):
 *       Field type 13 (IFD, 32-bit offset).
 *   - BigTIFF Specification (TIFF version 43):
 *       16-byte header ("II" or "MM", magic 43, offset_size 8, reserved 0,
 *       64-bit IFD0 offset).
 *       20-byte IFD entries (tag:u16, type:u16, count:u64, value/offset:8B).
 *       64-bit next-IFD offset.
 *       Field types 16 (LONG8), 17 (SLONG8), 18 (IFD8).
 *   - Baseline and tiled image tags:
 *       0x00FE NewSubfileType, 0x0100 ImageWidth, 0x0101 ImageLength,
 *       0x0102 BitsPerSample, 0x0103 Compression, 0x0106 Photometric,
 *       0x0111 StripOffsets, 0x0112 Orientation, 0x0115 SamplesPerPixel,
 *       0x0116 RowsPerStrip, 0x0117 StripByteCounts, 0x011A XResolution,
 *       0x011B YResolution, 0x0128 ResolutionUnit, 0x0142 TileWidth,
 *       0x0143 TileLength, 0x0144 TileOffsets, 0x0145 TileByteCounts.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 warnings (-Wall -Wextra -Werror),
 *     0 imports.
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Avoid signed char ABI (all 8-bit values use BYTE / uint8_t).
 *   - Avoid clang emitting memcpy/memset/memcmp imports.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI constants and static limits ---- */

#define TIFF_FMT_ABI_VERSION        0x00010000u
#define TIFF_SCRATCH_SIZE           65536u
#define TIFF_MAX_IFDS               64u
#define TIFF_MAX_BPS_SAMPLES        4u
#define TIFF_MAX_ENTRIES_PER_IFD    4096u

#define TIFF_MAGIC_CLASSIC          42u
#define TIFF_MAGIC_BIGTIFF          43u
#define TIFF_CLASSIC_HEADER_SIZE    8u
#define TIFF_BIGTIFF_HEADER_SIZE    16u
#define TIFF_CLASSIC_ENTRY_SIZE     12u
#define TIFF_BIGTIFF_ENTRY_SIZE     20u
#define TIFF_CLASSIC_INLINE_MAX     4u
#define TIFF_BIGTIFF_INLINE_MAX     8u
#define TIFF_BIGTIFF_OFFSET_SIZE    8u

/* ---- Status / error codes ---- */

#define TIFF_OK                      0
#define TIFF_ERR_BADARGS            (-1)
#define TIFF_ERR_TRUNCATED          (-2)
#define TIFF_ERR_BAD_BYTE_ORDER     (-3)
#define TIFF_ERR_BAD_MAGIC          (-4)
#define TIFF_ERR_BAD_OFFSET_SIZE    (-5)
#define TIFF_ERR_BOUNDS             (-6)
#define TIFF_ERR_LOOP               (-7)
#define TIFF_ERR_LIMIT              (-8)
#define TIFF_ERR_OVERFLOW           (-9)
#define TIFF_ERR_NOT_FOUND          (-10)
#define TIFF_ERR_BAD_TYPE           (-11)
#define TIFF_ERR_NOT_PARSED         (-12)

/* ---- TIFF field types ---- */

#define TIFF_TYPE_BYTE              1u
#define TIFF_TYPE_ASCII             2u
#define TIFF_TYPE_SHORT             3u
#define TIFF_TYPE_LONG              4u
#define TIFF_TYPE_RATIONAL          5u
#define TIFF_TYPE_SBYTE             6u
#define TIFF_TYPE_UNDEFINED         7u
#define TIFF_TYPE_SSHORT            8u
#define TIFF_TYPE_SLONG             9u
#define TIFF_TYPE_SRATIONAL         10u
#define TIFF_TYPE_FLOAT             11u
#define TIFF_TYPE_DOUBLE            12u
#define TIFF_TYPE_IFD               13u
#define TIFF_TYPE_LONG8             16u
#define TIFF_TYPE_SLONG8            17u
#define TIFF_TYPE_IFD8              18u

/* ---- Baseline and tile tag IDs ---- */

#define TIFF_TAG_NEW_SUBFILE_TYPE   0x00FEu
#define TIFF_TAG_IMAGE_WIDTH        0x0100u
#define TIFF_TAG_IMAGE_LENGTH       0x0101u
#define TIFF_TAG_BITS_PER_SAMPLE    0x0102u
#define TIFF_TAG_COMPRESSION        0x0103u
#define TIFF_TAG_PHOTOMETRIC        0x0106u
#define TIFF_TAG_STRIP_OFFSETS      0x0111u
#define TIFF_TAG_ORIENTATION        0x0112u
#define TIFF_TAG_SAMPLES_PER_PIXEL  0x0115u
#define TIFF_TAG_ROWS_PER_STRIP     0x0116u
#define TIFF_TAG_STRIP_BYTE_COUNTS  0x0117u
#define TIFF_TAG_X_RESOLUTION       0x011Au
#define TIFF_TAG_Y_RESOLUTION       0x011Bu
#define TIFF_TAG_RESOLUTION_UNIT    0x0128u
#define TIFF_TAG_TILE_WIDTH         0x0142u
#define TIFF_TAG_TILE_LENGTH        0x0143u
#define TIFF_TAG_TILE_OFFSETS       0x0144u
#define TIFF_TAG_TILE_BYTE_COUNTS   0x0145u

/* ---- Bit flags for present baseline tags ---- */

#define TIFF_HAS_NEW_SUBFILE_TYPE   (1u << 0)
#define TIFF_HAS_IMAGE_WIDTH        (1u << 1)
#define TIFF_HAS_IMAGE_LENGTH       (1u << 2)
#define TIFF_HAS_BITS_PER_SAMPLE    (1u << 3)
#define TIFF_HAS_COMPRESSION        (1u << 4)
#define TIFF_HAS_PHOTOMETRIC        (1u << 5)
#define TIFF_HAS_STRIP_OFFSETS      (1u << 6)
#define TIFF_HAS_ORIENTATION        (1u << 7)
#define TIFF_HAS_SAMPLES_PER_PIXEL  (1u << 8)
#define TIFF_HAS_ROWS_PER_STRIP     (1u << 9)
#define TIFF_HAS_STRIP_BYTE_COUNTS  (1u << 10)
#define TIFF_HAS_X_RESOLUTION       (1u << 11)
#define TIFF_HAS_Y_RESOLUTION       (1u << 12)
#define TIFF_HAS_RESOLUTION_UNIT    (1u << 13)
#define TIFF_HAS_TILE_WIDTH         (1u << 14)
#define TIFF_HAS_TILE_LENGTH        (1u << 15)
#define TIFF_HAS_TILE_OFFSETS       (1u << 16)
#define TIFF_HAS_TILE_BYTE_COUNTS   (1u << 17)

/* ---- Internal parsed state structures ---- */

typedef struct {
    BYTE  valid;
    BYTE  big_endian;
    BYTE  is_bigtiff;
    BYTE  reserved0;
    WORD  version;
    WORD  offset_size;
    QWORD first_ifd_offset;
} TiffHeader;

typedef struct {
    WORD  tag;
    WORD  type;
    QWORD count;
    QWORD byte_len;
    QWORD entry_offset;
    QWORD value_field_offset;
    QWORD value_offset;
    BYTE  is_inline;
    BYTE  resolved;
    BYTE  pad[2];
    QWORD scalar_u64;
    DWORD rat_num;
    DWORD rat_den;
} TiffTagInfo;

typedef struct {
    QWORD ifd_offset;
    QWORD next_ifd_offset;
    QWORD entry_count;
    DWORD present_mask;

    DWORD new_subfile_type;
    QWORD image_width;
    QWORD image_length;
    WORD  bits_per_sample[TIFF_MAX_BPS_SAMPLES];
    DWORD bits_per_sample_count;
    DWORD bits_per_sample_sum;
    WORD  compression;
    WORD  photometric;
    WORD  orientation;
    WORD  samples_per_pixel;
    QWORD rows_per_strip;

    DWORD strip_offsets_count;
    QWORD first_strip_offset;
    DWORD strip_byte_counts_count;
    QWORD first_strip_byte_count;
    QWORD total_strip_bytes;

    DWORD x_res_num;
    DWORD x_res_den;
    DWORD y_res_num;
    DWORD y_res_den;
    WORD  resolution_unit;
    WORD  pad0;

    QWORD tile_width;
    QWORD tile_length;
    DWORD tile_offsets_count;
    DWORD tile_byte_counts_count;
} TiffIfdInfo;

/* ---- Static state (zero heap, fits wasm32 linear memory) ---- */

static BYTE        g_tiff_scratch[TIFF_SCRATCH_SIZE];
static TiffHeader  g_tiff_hdr;
static TiffIfdInfo g_tiff_ifds[TIFF_MAX_IFDS];
static DWORD       g_tiff_ifd_count;
static DWORD       g_tiff_has_cycle;
static DWORD       g_tiff_last_buf_len;
static TiffTagInfo g_tiff_last_tag;

/* ---- Import-free byte helpers ---- */

INTERNAL void tiff_zero_bytes(void *ptr, size_t n) {
    volatile BYTE *p = (volatile BYTE *)ptr;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL int tiff_mul_u64_checked(QWORD a, QWORD b, QWORD *out) {
    QWORD a_lo = a & 0xFFFFFFFFULL;
    QWORD a_hi = a >> 32;
    QWORD b_lo = b & 0xFFFFFFFFULL;
    QWORD b_hi = b >> 32;
    QWORD p_lo;
    QWORD p_mid1;
    QWORD p_mid2;
    QWORD mid;
    QWORD mid_shifted;

    if (a_hi != 0u && b_hi != 0u) {
        return 0;
    }
    p_mid1 = a_hi * b_lo;
    if (p_mid1 > 0xFFFFFFFFULL) {
        return 0;
    }
    p_mid2 = a_lo * b_hi;
    if (p_mid2 > 0xFFFFFFFFULL) {
        return 0;
    }
    mid = p_mid1 + p_mid2;
    if (mid > 0xFFFFFFFFULL) {
        return 0;
    }
    p_lo = a_lo * b_lo;
    mid_shifted = mid << 32;
    if (mid_shifted > (QWORD)(~0ULL) - p_lo) {
        return 0;
    }
    *out = p_lo + mid_shifted;
    return 1;
}

INTERNAL int tiff_add_u64_checked(QWORD a, QWORD b, QWORD *out) {
    if (b > (QWORD)(~0ULL) - a) {
        return 0;
    }
    *out = a + b;
    return 1;
}

INTERNAL int tiff_range_ok(QWORD len, QWORD offset, QWORD width) {
    if (offset > len) {
        return 0;
    }
    if (width > (len - offset)) {
        return 0;
    }
    return 1;
}

/* ---- Endian-aware readers (strictly bounds-checked) ---- */

WASM_EXPORT int tiff_read_u16(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD big_endian,
    WORD *out
) {
    WORD v;
    if (buf == NULL || out == NULL) {
        return TIFF_ERR_BADARGS;
    }
    if (!tiff_range_ok((QWORD)len, (QWORD)offset, 2u)) {
        return TIFF_ERR_TRUNCATED;
    }
    if (big_endian) {
        v = (WORD)(((WORD)buf[offset] << 8) | (WORD)buf[offset + 1u]);
    } else {
        v = (WORD)((WORD)buf[offset] | ((WORD)buf[offset + 1u] << 8));
    }
    *out = v;
    return TIFF_OK;
}

WASM_EXPORT int tiff_read_u32(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD big_endian,
    DWORD *out
) {
    DWORD v;
    if (buf == NULL || out == NULL) {
        return TIFF_ERR_BADARGS;
    }
    if (!tiff_range_ok((QWORD)len, (QWORD)offset, 4u)) {
        return TIFF_ERR_TRUNCATED;
    }
    if (big_endian) {
        v = ((DWORD)buf[offset] << 24)
          | ((DWORD)buf[offset + 1u] << 16)
          | ((DWORD)buf[offset + 2u] << 8)
          | (DWORD)buf[offset + 3u];
    } else {
        v = (DWORD)buf[offset]
          | ((DWORD)buf[offset + 1u] << 8)
          | ((DWORD)buf[offset + 2u] << 16)
          | ((DWORD)buf[offset + 3u] << 24);
    }
    *out = v;
    return TIFF_OK;
}

WASM_EXPORT int tiff_read_u64(
    const BYTE *buf,
    DWORD len,
    DWORD offset,
    DWORD big_endian,
    QWORD *out
) {
    DWORD hi = 0;
    DWORD lo = 0;
    int rc;
    if (buf == NULL || out == NULL) {
        return TIFF_ERR_BADARGS;
    }
    if (!tiff_range_ok((QWORD)len, (QWORD)offset, 8u)) {
        return TIFF_ERR_TRUNCATED;
    }
    if (big_endian) {
        rc = tiff_read_u32(buf, len, offset, 1u, &hi);
        if (rc != TIFF_OK) return rc;
        rc = tiff_read_u32(buf, len, offset + 4u, 1u, &lo);
        if (rc != TIFF_OK) return rc;
    } else {
        rc = tiff_read_u32(buf, len, offset, 0u, &lo);
        if (rc != TIFF_OK) return rc;
        rc = tiff_read_u32(buf, len, offset + 4u, 0u, &hi);
        if (rc != TIFF_OK) return rc;
    }
    *out = ((QWORD)hi << 32) | (QWORD)lo;
    return TIFF_OK;
}

INTERNAL int tiff_read_u16_q(
    const BYTE *buf,
    QWORD len,
    QWORD offset,
    DWORD big_endian,
    WORD *out
) {
    if (!tiff_range_ok(len, offset, 2u)) {
        return TIFF_ERR_TRUNCATED;
    }
    return tiff_read_u16(buf, (DWORD)len, (DWORD)offset, big_endian, out);
}

INTERNAL int tiff_read_u32_q(
    const BYTE *buf,
    QWORD len,
    QWORD offset,
    DWORD big_endian,
    DWORD *out
) {
    if (!tiff_range_ok(len, offset, 4u)) {
        return TIFF_ERR_TRUNCATED;
    }
    return tiff_read_u32(buf, (DWORD)len, (DWORD)offset, big_endian, out);
}

INTERNAL int tiff_read_u64_q(
    const BYTE *buf,
    QWORD len,
    QWORD offset,
    DWORD big_endian,
    QWORD *out
) {
    if (!tiff_range_ok(len, offset, 8u)) {
        return TIFF_ERR_TRUNCATED;
    }
    return tiff_read_u64(buf, (DWORD)len, (DWORD)offset, big_endian, out);
}

/* ---- Tag type size table ---- */

WASM_EXPORT DWORD tiff_type_size(WORD type) {
    switch (type) {
        case TIFF_TYPE_BYTE:
        case TIFF_TYPE_ASCII:
        case TIFF_TYPE_SBYTE:
        case TIFF_TYPE_UNDEFINED:
            return 1u;
        case TIFF_TYPE_SHORT:
        case TIFF_TYPE_SSHORT:
            return 2u;
        case TIFF_TYPE_LONG:
        case TIFF_TYPE_SLONG:
        case TIFF_TYPE_FLOAT:
        case TIFF_TYPE_IFD:
            return 4u;
        case TIFF_TYPE_RATIONAL:
        case TIFF_TYPE_SRATIONAL:
        case TIFF_TYPE_DOUBLE:
        case TIFF_TYPE_LONG8:
        case TIFF_TYPE_SLONG8:
        case TIFF_TYPE_IFD8:
            return 8u;
        default:
            return 0u;
    }
}

/* ---- ABI and scratch exports ---- */

WASM_EXPORT DWORD tiff_get_abi_version(void) {
    return TIFF_FMT_ABI_VERSION;
}

WASM_EXPORT BYTE *tiff_get_scratch_ptr(void) {
    return g_tiff_scratch;
}

WASM_EXPORT DWORD tiff_get_scratch_size(void) {
    return TIFF_SCRATCH_SIZE;
}

/* ---- Header parser ---- */

INTERNAL int tiff_parse_header_internal(
    const BYTE *buf,
    DWORD len,
    TiffHeader *hdr
) {
    WORD version = 0;
    WORD offset_size = 0;
    WORD reserved = 0;
    DWORD ifd0_32 = 0;
    QWORD ifd0_64 = 0;
    DWORD big_endian = 0;
    int rc;

    if (buf == NULL || hdr == NULL) {
        return TIFF_ERR_BADARGS;
    }
    tiff_zero_bytes(hdr, sizeof(*hdr));

    if (len < TIFF_CLASSIC_HEADER_SIZE) {
        return TIFF_ERR_TRUNCATED;
    }

    if (buf[0] == (BYTE)'I' && buf[1] == (BYTE)'I') {
        big_endian = 0u;
    } else if (buf[0] == (BYTE)'M' && buf[1] == (BYTE)'M') {
        big_endian = 1u;
    } else {
        return TIFF_ERR_BAD_BYTE_ORDER;
    }

    rc = tiff_read_u16(buf, len, 2u, big_endian, &version);
    if (rc != TIFF_OK) {
        return rc;
    }

    if (version == TIFF_MAGIC_CLASSIC) {
        rc = tiff_read_u32(buf, len, 4u, big_endian, &ifd0_32);
        if (rc != TIFF_OK) {
            return rc;
        }
        hdr->valid = 1u;
        hdr->big_endian = (BYTE)big_endian;
        hdr->is_bigtiff = 0u;
        hdr->version = version;
        hdr->offset_size = 4u;
        hdr->first_ifd_offset = (QWORD)ifd0_32;
        return TIFF_OK;
    }

    if (version == TIFF_MAGIC_BIGTIFF) {
        if (len < TIFF_BIGTIFF_HEADER_SIZE) {
            return TIFF_ERR_TRUNCATED;
        }
        rc = tiff_read_u16(buf, len, 4u, big_endian, &offset_size);
        if (rc != TIFF_OK) {
            return rc;
        }
        if (offset_size != TIFF_BIGTIFF_OFFSET_SIZE) {
            return TIFF_ERR_BAD_OFFSET_SIZE;
        }
        rc = tiff_read_u16(buf, len, 6u, big_endian, &reserved);
        if (rc != TIFF_OK) {
            return rc;
        }
        if (reserved != 0u) {
            return TIFF_ERR_BAD_MAGIC;
        }
        rc = tiff_read_u64(buf, len, 8u, big_endian, &ifd0_64);
        if (rc != TIFF_OK) {
            return rc;
        }
        hdr->valid = 1u;
        hdr->big_endian = (BYTE)big_endian;
        hdr->is_bigtiff = 1u;
        hdr->version = version;
        hdr->offset_size = offset_size;
        hdr->first_ifd_offset = ifd0_64;
        return TIFF_OK;
    }

    return TIFF_ERR_BAD_MAGIC;
}

WASM_EXPORT int tiff_parse_header(const BYTE *buf, DWORD len) {
    int rc = tiff_parse_header_internal(buf, len, &g_tiff_hdr);
    if (rc == TIFF_OK) {
        g_tiff_last_buf_len = len;
    }
    return rc;
}

/* ---- Entry parsing and inline-vs-offset value resolution ---- */

INTERNAL int tiff_read_elem_u64_internal(
    const BYTE *buf,
    DWORD len,
    const TiffTagInfo *info,
    DWORD big_endian,
    QWORD index,
    QWORD *out_val
) {
    DWORD tsize;
    QWORD elem_off;
    QWORD stride;
    WORD v16 = 0;
    DWORD v32 = 0;
    QWORD v64 = 0;
    int rc;

    if (buf == NULL || info == NULL || out_val == NULL) {
        return TIFF_ERR_BADARGS;
    }
    if (!info->resolved) {
        return TIFF_ERR_BOUNDS;
    }
    if (index >= info->count) {
        return TIFF_ERR_NOT_FOUND;
    }
    tsize = tiff_type_size(info->type);
    if (tsize == 0u) {
        return TIFF_ERR_BAD_TYPE;
    }
    if (!tiff_mul_u64_checked(index, (QWORD)tsize, &stride)) {
        return TIFF_ERR_OVERFLOW;
    }
    if (!tiff_add_u64_checked(info->value_offset, stride, &elem_off)) {
        return TIFF_ERR_OVERFLOW;
    }

    switch (info->type) {
        case TIFF_TYPE_BYTE:
        case TIFF_TYPE_ASCII:
        case TIFF_TYPE_UNDEFINED:
            if (!tiff_range_ok((QWORD)len, elem_off, 1u)) {
                return TIFF_ERR_TRUNCATED;
            }
            *out_val = (QWORD)buf[(DWORD)elem_off];
            return TIFF_OK;
        case TIFF_TYPE_SBYTE:
            if (!tiff_range_ok((QWORD)len, elem_off, 1u)) {
                return TIFF_ERR_TRUNCATED;
            }
            *out_val = (QWORD)(int64_t)(int8_t)buf[(DWORD)elem_off];
            return TIFF_OK;
        case TIFF_TYPE_SHORT:
            rc = tiff_read_u16_q(buf, (QWORD)len, elem_off, big_endian, &v16);
            if (rc != TIFF_OK) return rc;
            *out_val = (QWORD)v16;
            return TIFF_OK;
        case TIFF_TYPE_SSHORT:
            rc = tiff_read_u16_q(buf, (QWORD)len, elem_off, big_endian, &v16);
            if (rc != TIFF_OK) return rc;
            *out_val = (QWORD)(int64_t)(int16_t)v16;
            return TIFF_OK;
        case TIFF_TYPE_LONG:
        case TIFF_TYPE_IFD:
        case TIFF_TYPE_FLOAT:
            rc = tiff_read_u32_q(buf, (QWORD)len, elem_off, big_endian, &v32);
            if (rc != TIFF_OK) return rc;
            *out_val = (QWORD)v32;
            return TIFF_OK;
        case TIFF_TYPE_SLONG:
            rc = tiff_read_u32_q(buf, (QWORD)len, elem_off, big_endian, &v32);
            if (rc != TIFF_OK) return rc;
            *out_val = (QWORD)(int64_t)(int32_t)v32;
            return TIFF_OK;
        case TIFF_TYPE_LONG8:
        case TIFF_TYPE_SLONG8:
        case TIFF_TYPE_IFD8:
        case TIFF_TYPE_DOUBLE:
            rc = tiff_read_u64_q(buf, (QWORD)len, elem_off, big_endian, &v64);
            if (rc != TIFF_OK) return rc;
            *out_val = v64;
            return TIFF_OK;
        case TIFF_TYPE_RATIONAL:
        case TIFF_TYPE_SRATIONAL:
            rc = tiff_read_u32_q(buf, (QWORD)len, elem_off, big_endian, &v32);
            if (rc != TIFF_OK) return rc;
            *out_val = (QWORD)v32;
            return TIFF_OK;
        default:
            return TIFF_ERR_BAD_TYPE;
    }
}

INTERNAL int tiff_read_rational_internal(
    const BYTE *buf,
    DWORD len,
    const TiffTagInfo *info,
    DWORD big_endian,
    QWORD index,
    DWORD *out_num,
    DWORD *out_den
) {
    QWORD elem_off;
    QWORD stride;
    int rc;

    if (buf == NULL || info == NULL || out_num == NULL || out_den == NULL) {
        return TIFF_ERR_BADARGS;
    }
    if (!info->resolved) {
        return TIFF_ERR_BOUNDS;
    }
    if (info->type != TIFF_TYPE_RATIONAL && info->type != TIFF_TYPE_SRATIONAL) {
        return TIFF_ERR_BAD_TYPE;
    }
    if (index >= info->count) {
        return TIFF_ERR_NOT_FOUND;
    }
    if (!tiff_mul_u64_checked(index, 8u, &stride)) {
        return TIFF_ERR_OVERFLOW;
    }
    if (!tiff_add_u64_checked(info->value_offset, stride, &elem_off)) {
        return TIFF_ERR_OVERFLOW;
    }
    rc = tiff_read_u32_q(buf, (QWORD)len, elem_off, big_endian, out_num);
    if (rc != TIFF_OK) return rc;
    rc = tiff_read_u32_q(buf, (QWORD)len, elem_off + 4u, big_endian, out_den);
    if (rc != TIFF_OK) return rc;
    return TIFF_OK;
}

INTERNAL int tiff_parse_entry_internal(
    const BYTE *buf,
    DWORD len,
    QWORD entry_offset,
    DWORD is_bigtiff,
    DWORD big_endian,
    TiffTagInfo *out
) {
    WORD tag = 0;
    WORD type = 0;
    DWORD count32 = 0;
    QWORD count64 = 0;
    DWORD off32 = 0;
    QWORD off64 = 0;
    DWORD tsize;
    QWORD total_bytes = 0;
    QWORD inline_max;
    QWORD val_field_off;
    QWORD entry_size;
    int rc;

    if (buf == NULL || out == NULL) {
        return TIFF_ERR_BADARGS;
    }
    tiff_zero_bytes(out, sizeof(*out));

    entry_size = is_bigtiff ? (QWORD)TIFF_BIGTIFF_ENTRY_SIZE : (QWORD)TIFF_CLASSIC_ENTRY_SIZE;
    inline_max = is_bigtiff ? (QWORD)TIFF_BIGTIFF_INLINE_MAX : (QWORD)TIFF_CLASSIC_INLINE_MAX;

    if (!tiff_range_ok((QWORD)len, entry_offset, entry_size)) {
        return TIFF_ERR_TRUNCATED;
    }

    rc = tiff_read_u16_q(buf, (QWORD)len, entry_offset, big_endian, &tag);
    if (rc != TIFF_OK) return rc;
    rc = tiff_read_u16_q(buf, (QWORD)len, entry_offset + 2u, big_endian, &type);
    if (rc != TIFF_OK) return rc;

    if (is_bigtiff) {
        rc = tiff_read_u64_q(buf, (QWORD)len, entry_offset + 4u, big_endian, &count64);
        if (rc != TIFF_OK) return rc;
        val_field_off = entry_offset + 12u;
    } else {
        rc = tiff_read_u32_q(buf, (QWORD)len, entry_offset + 4u, big_endian, &count32);
        if (rc != TIFF_OK) return rc;
        count64 = (QWORD)count32;
        val_field_off = entry_offset + 8u;
    }

    out->tag = tag;
    out->type = type;
    out->count = count64;
    out->entry_offset = entry_offset;
    out->value_field_offset = val_field_off;

    tsize = tiff_type_size(type);
    if (tsize == 0u) {
        /* Keep metadata for unknown types without failing the whole IFD. */
        out->byte_len = 0u;
        out->is_inline = 1u;
        out->value_offset = val_field_off;
        out->resolved = 0u;
        return TIFF_OK;
    }

    if (!tiff_mul_u64_checked(count64, (QWORD)tsize, &total_bytes)) {
        out->byte_len = 0u;
        out->resolved = 0u;
        return TIFF_ERR_OVERFLOW;
    }
    out->byte_len = total_bytes;

    if (total_bytes <= inline_max) {
        out->is_inline = 1u;
        out->value_offset = val_field_off;
        out->resolved = 1u;
    } else {
        out->is_inline = 0u;
        if (is_bigtiff) {
            rc = tiff_read_u64_q(buf, (QWORD)len, val_field_off, big_endian, &off64);
            if (rc != TIFF_OK) return rc;
        } else {
            rc = tiff_read_u32_q(buf, (QWORD)len, val_field_off, big_endian, &off32);
            if (rc != TIFF_OK) return rc;
            off64 = (QWORD)off32;
        }
        out->value_offset = off64;
        if (!tiff_range_ok((QWORD)len, off64, total_bytes)) {
            out->resolved = 0u;
            return TIFF_OK;
        }
        out->resolved = 1u;
    }

    if (out->resolved && out->count > 0u) {
        if (out->type == TIFF_TYPE_RATIONAL || out->type == TIFF_TYPE_SRATIONAL) {
            DWORD n = 0;
            DWORD d = 0;
            if (tiff_read_rational_internal(buf, len, out, big_endian, 0u, &n, &d) == TIFF_OK) {
                out->rat_num = n;
                out->rat_den = d;
                out->scalar_u64 = (QWORD)n;
            }
        } else {
            QWORD val = 0;
            if (tiff_read_elem_u64_internal(buf, len, out, big_endian, 0u, &val) == TIFF_OK) {
                out->scalar_u64 = val;
            }
        }
    }

    return TIFF_OK;
}

/* ---- Cycle protection helper ---- */

INTERNAL int tiff_offset_visited(const QWORD *visited, DWORD count, QWORD off) {
    DWORD i;
    for (i = 0; i < count; i++) {
        if (visited[i] == off) {
            return 1;
        }
    }
    return 0;
}

/* ---- Baseline tag extractor for a single parsed entry ---- */

INTERNAL void tiff_apply_baseline_tag(
    const BYTE *buf,
    DWORD len,
    DWORD big_endian,
    const TiffTagInfo *entry,
    TiffIfdInfo *ifd
) {
    QWORD i;
    QWORD val = 0;
    QWORD limit;
    DWORD sum_bps;
    QWORD sum_bytes;

    if (!entry->resolved) {
        return;
    }

    switch (entry->tag) {
        case TIFF_TAG_NEW_SUBFILE_TYPE:
            if (entry->count >= 1u) {
                ifd->new_subfile_type = (DWORD)entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_NEW_SUBFILE_TYPE;
            }
            break;

        case TIFF_TAG_IMAGE_WIDTH:
            if (entry->count >= 1u) {
                ifd->image_width = entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_IMAGE_WIDTH;
            }
            break;

        case TIFF_TAG_IMAGE_LENGTH:
            if (entry->count >= 1u) {
                ifd->image_length = entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_IMAGE_LENGTH;
            }
            break;

        case TIFF_TAG_BITS_PER_SAMPLE:
            if (entry->count >= 1u) {
                limit = entry->count;
                if (limit > TIFF_MAX_BPS_SAMPLES) {
                    limit = TIFF_MAX_BPS_SAMPLES;
                }
                sum_bps = 0u;
                for (i = 0; i < limit; i++) {
                    if (tiff_read_elem_u64_internal(buf, len, entry, big_endian, i, &val) == TIFF_OK) {
                        ifd->bits_per_sample[i] = (WORD)val;
                        sum_bps += (DWORD)val;
                    }
                }
                for (; i < entry->count; i++) {
                    if (tiff_read_elem_u64_internal(buf, len, entry, big_endian, i, &val) == TIFF_OK) {
                        sum_bps += (DWORD)val;
                    } else {
                        break;
                    }
                }
                ifd->bits_per_sample_count = (entry->count > 0xFFFFFFFFULL) ? 0xFFFFFFFFu : (DWORD)entry->count;
                ifd->bits_per_sample_sum = sum_bps;
                ifd->present_mask |= TIFF_HAS_BITS_PER_SAMPLE;
            }
            break;

        case TIFF_TAG_COMPRESSION:
            if (entry->count >= 1u) {
                ifd->compression = (WORD)entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_COMPRESSION;
            }
            break;

        case TIFF_TAG_PHOTOMETRIC:
            if (entry->count >= 1u) {
                ifd->photometric = (WORD)entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_PHOTOMETRIC;
            }
            break;

        case TIFF_TAG_STRIP_OFFSETS:
            if (entry->count >= 1u) {
                ifd->strip_offsets_count = (entry->count > 0xFFFFFFFFULL) ? 0xFFFFFFFFu : (DWORD)entry->count;
                ifd->first_strip_offset = entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_STRIP_OFFSETS;
            }
            break;

        case TIFF_TAG_ORIENTATION:
            if (entry->count >= 1u) {
                ifd->orientation = (WORD)entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_ORIENTATION;
            }
            break;

        case TIFF_TAG_SAMPLES_PER_PIXEL:
            if (entry->count >= 1u) {
                ifd->samples_per_pixel = (WORD)entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_SAMPLES_PER_PIXEL;
            }
            break;

        case TIFF_TAG_ROWS_PER_STRIP:
            if (entry->count >= 1u) {
                ifd->rows_per_strip = entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_ROWS_PER_STRIP;
            }
            break;

        case TIFF_TAG_STRIP_BYTE_COUNTS:
            if (entry->count >= 1u) {
                sum_bytes = 0u;
                for (i = 0; i < entry->count && i < TIFF_MAX_ENTRIES_PER_IFD; i++) {
                    if (tiff_read_elem_u64_internal(buf, len, entry, big_endian, i, &val) == TIFF_OK) {
                        if (!tiff_add_u64_checked(sum_bytes, val, &sum_bytes)) {
                            sum_bytes = ~0ULL;
                            break;
                        }
                    } else {
                        break;
                    }
                }
                ifd->strip_byte_counts_count = (entry->count > 0xFFFFFFFFULL) ? 0xFFFFFFFFu : (DWORD)entry->count;
                ifd->first_strip_byte_count = entry->scalar_u64;
                ifd->total_strip_bytes = sum_bytes;
                ifd->present_mask |= TIFF_HAS_STRIP_BYTE_COUNTS;
            }
            break;

        case TIFF_TAG_X_RESOLUTION:
            if (entry->count >= 1u &&
                (entry->type == TIFF_TYPE_RATIONAL || entry->type == TIFF_TYPE_SRATIONAL)) {
                ifd->x_res_num = entry->rat_num;
                ifd->x_res_den = entry->rat_den;
                ifd->present_mask |= TIFF_HAS_X_RESOLUTION;
            }
            break;

        case TIFF_TAG_Y_RESOLUTION:
            if (entry->count >= 1u &&
                (entry->type == TIFF_TYPE_RATIONAL || entry->type == TIFF_TYPE_SRATIONAL)) {
                ifd->y_res_num = entry->rat_num;
                ifd->y_res_den = entry->rat_den;
                ifd->present_mask |= TIFF_HAS_Y_RESOLUTION;
            }
            break;

        case TIFF_TAG_RESOLUTION_UNIT:
            if (entry->count >= 1u) {
                ifd->resolution_unit = (WORD)entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_RESOLUTION_UNIT;
            }
            break;

        case TIFF_TAG_TILE_WIDTH:
            if (entry->count >= 1u) {
                ifd->tile_width = entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_TILE_WIDTH;
            }
            break;

        case TIFF_TAG_TILE_LENGTH:
            if (entry->count >= 1u) {
                ifd->tile_length = entry->scalar_u64;
                ifd->present_mask |= TIFF_HAS_TILE_LENGTH;
            }
            break;

        case TIFF_TAG_TILE_OFFSETS:
            if (entry->count >= 1u) {
                ifd->tile_offsets_count = (entry->count > 0xFFFFFFFFULL) ? 0xFFFFFFFFu : (DWORD)entry->count;
                ifd->present_mask |= TIFF_HAS_TILE_OFFSETS;
            }
            break;

        case TIFF_TAG_TILE_BYTE_COUNTS:
            if (entry->count >= 1u) {
                ifd->tile_byte_counts_count = (entry->count > 0xFFFFFFFFULL) ? 0xFFFFFFFFu : (DWORD)entry->count;
                ifd->present_mask |= TIFF_HAS_TILE_BYTE_COUNTS;
            }
            break;

        default:
            break;
    }
}

/* ---- Full TIFF / BigTIFF container parser and IFD chain walker ---- */

WASM_EXPORT int tiff_parse(const BYTE *buf, DWORD len) {
    QWORD visited[TIFF_MAX_IFDS];
    DWORD visited_count = 0u;
    QWORD cur_ifd;
    int rc;

    tiff_zero_bytes(&g_tiff_hdr, sizeof(g_tiff_hdr));
    tiff_zero_bytes(g_tiff_ifds, sizeof(g_tiff_ifds));
    tiff_zero_bytes(&g_tiff_last_tag, sizeof(g_tiff_last_tag));
    g_tiff_ifd_count = 0u;
    g_tiff_has_cycle = 0u;
    g_tiff_last_buf_len = 0u;

    rc = tiff_parse_header_internal(buf, len, &g_tiff_hdr);
    if (rc != TIFF_OK) {
        return rc;
    }
    g_tiff_last_buf_len = len;

    cur_ifd = g_tiff_hdr.first_ifd_offset;
    while (cur_ifd != 0u) {
        QWORD count_size;
        QWORD entry_size;
        QWORD next_size;
        QWORD entry_count = 0u;
        WORD  count16 = 0;
        QWORD entries_start = 0u;
        QWORD entries_bytes = 0u;
        QWORD next_pos = 0u;
        QWORD next_ifd = 0u;
        DWORD next_ifd32 = 0;
        QWORD i;
        TiffIfdInfo *ifd;

        if (tiff_offset_visited(visited, visited_count, cur_ifd)) {
            g_tiff_has_cycle = 1u;
            return TIFF_ERR_LOOP;
        }
        if (g_tiff_ifd_count >= TIFF_MAX_IFDS) {
            return TIFF_ERR_LIMIT;
        }

        count_size = g_tiff_hdr.is_bigtiff ? 8u : 2u;
        entry_size = g_tiff_hdr.is_bigtiff ? (QWORD)TIFF_BIGTIFF_ENTRY_SIZE : (QWORD)TIFF_CLASSIC_ENTRY_SIZE;
        next_size  = g_tiff_hdr.is_bigtiff ? 8u : 4u;

        if (!tiff_range_ok((QWORD)len, cur_ifd, count_size)) {
            return TIFF_ERR_BOUNDS;
        }

        if (g_tiff_hdr.is_bigtiff) {
            rc = tiff_read_u64_q(buf, (QWORD)len, cur_ifd, g_tiff_hdr.big_endian, &entry_count);
        } else {
            rc = tiff_read_u16_q(buf, (QWORD)len, cur_ifd, g_tiff_hdr.big_endian, &count16);
            entry_count = (QWORD)count16;
        }
        if (rc != TIFF_OK) {
            return rc;
        }

        if (entry_count > TIFF_MAX_ENTRIES_PER_IFD) {
            return TIFF_ERR_LIMIT;
        }
        if (!tiff_add_u64_checked(cur_ifd, count_size, &entries_start)) {
            return TIFF_ERR_OVERFLOW;
        }
        if (!tiff_mul_u64_checked(entry_count, entry_size, &entries_bytes)) {
            return TIFF_ERR_OVERFLOW;
        }
        if (!tiff_add_u64_checked(entries_start, entries_bytes, &next_pos)) {
            return TIFF_ERR_OVERFLOW;
        }
        if (!tiff_range_ok((QWORD)len, entries_start, entries_bytes)) {
            return TIFF_ERR_TRUNCATED;
        }
        if (!tiff_range_ok((QWORD)len, next_pos, next_size)) {
            return TIFF_ERR_TRUNCATED;
        }

        if (g_tiff_hdr.is_bigtiff) {
            rc = tiff_read_u64_q(buf, (QWORD)len, next_pos, g_tiff_hdr.big_endian, &next_ifd);
        } else {
            rc = tiff_read_u32_q(buf, (QWORD)len, next_pos, g_tiff_hdr.big_endian, &next_ifd32);
            next_ifd = (QWORD)next_ifd32;
        }
        if (rc != TIFF_OK) {
            return rc;
        }

        visited[visited_count++] = cur_ifd;
        ifd = &g_tiff_ifds[g_tiff_ifd_count];
        ifd->ifd_offset = cur_ifd;
        ifd->entry_count = entry_count;
        ifd->next_ifd_offset = next_ifd;

        for (i = 0; i < entry_count; i++) {
            TiffTagInfo entry;
            QWORD eoff = entries_start + i * entry_size;
            rc = tiff_parse_entry_internal(
                buf, len, eoff, g_tiff_hdr.is_bigtiff, g_tiff_hdr.big_endian, &entry
            );
            if (rc != TIFF_OK) {
                continue;
            }
            tiff_apply_baseline_tag(buf, len, g_tiff_hdr.big_endian, &entry, ifd);
        }

        g_tiff_ifd_count++;
        cur_ifd = next_ifd;
    }

    return TIFF_OK;
}

WASM_EXPORT int tiff_parse_last(DWORD len) {
    if (len > TIFF_SCRATCH_SIZE) {
        return TIFF_ERR_BADARGS;
    }
    return tiff_parse(g_tiff_scratch, len);
}

/* ---- Tag lookup by ID and by index ---- */

INTERNAL int tiff_ifd_entries_bounds(
    DWORD len,
    DWORD ifd_index,
    QWORD *out_entries_start,
    QWORD *out_entry_size,
    QWORD *out_entry_count
) {
    QWORD count_size;
    QWORD entry_size;
    QWORD entries_start;
    QWORD entries_bytes;
    const TiffIfdInfo *ifd;

    if (!g_tiff_hdr.valid || g_tiff_ifd_count == 0u) {
        return TIFF_ERR_NOT_PARSED;
    }
    if (ifd_index >= g_tiff_ifd_count) {
        return TIFF_ERR_NOT_FOUND;
    }

    ifd = &g_tiff_ifds[ifd_index];
    count_size = g_tiff_hdr.is_bigtiff ? 8u : 2u;
    entry_size = g_tiff_hdr.is_bigtiff ? (QWORD)TIFF_BIGTIFF_ENTRY_SIZE : (QWORD)TIFF_CLASSIC_ENTRY_SIZE;

    if (!tiff_add_u64_checked(ifd->ifd_offset, count_size, &entries_start)) {
        return TIFF_ERR_OVERFLOW;
    }
    if (!tiff_mul_u64_checked(ifd->entry_count, entry_size, &entries_bytes)) {
        return TIFF_ERR_OVERFLOW;
    }
    if (!tiff_range_ok((QWORD)len, entries_start, entries_bytes)) {
        return TIFF_ERR_TRUNCATED;
    }

    *out_entries_start = entries_start;
    *out_entry_size = entry_size;
    *out_entry_count = ifd->entry_count;
    return TIFF_OK;
}

WASM_EXPORT int tiff_lookup_tag(
    const BYTE *buf,
    DWORD len,
    DWORD ifd_index,
    WORD tag_id
) {
    QWORD entries_start = 0u;
    QWORD entry_size = 0u;
    QWORD entry_count = 0u;
    QWORD i;
    int rc;

    if (buf == NULL) {
        return TIFF_ERR_BADARGS;
    }
    tiff_zero_bytes(&g_tiff_last_tag, sizeof(g_tiff_last_tag));

    rc = tiff_ifd_entries_bounds(len, ifd_index, &entries_start, &entry_size, &entry_count);
    if (rc != TIFF_OK) {
        return rc;
    }

    for (i = 0; i < entry_count; i++) {
        QWORD eoff = entries_start + i * entry_size;
        WORD tag = 0;
        rc = tiff_read_u16_q(buf, (QWORD)len, eoff, g_tiff_hdr.big_endian, &tag);
        if (rc != TIFF_OK) {
            return rc;
        }
        if (tag == tag_id) {
            return tiff_parse_entry_internal(
                buf, len, eoff, g_tiff_hdr.is_bigtiff, g_tiff_hdr.big_endian, &g_tiff_last_tag
            );
        }
    }

    return TIFF_ERR_NOT_FOUND;
}

WASM_EXPORT int tiff_lookup_tag_last(DWORD len, DWORD ifd_index, WORD tag_id) {
    if (len > TIFF_SCRATCH_SIZE) {
        return TIFF_ERR_BADARGS;
    }
    return tiff_lookup_tag(g_tiff_scratch, len, ifd_index, tag_id);
}

WASM_EXPORT int tiff_get_entry_by_index(
    const BYTE *buf,
    DWORD len,
    DWORD ifd_index,
    DWORD entry_index
) {
    QWORD entries_start = 0u;
    QWORD entry_size = 0u;
    QWORD entry_count = 0u;
    int rc;

    if (buf == NULL) {
        return TIFF_ERR_BADARGS;
    }
    tiff_zero_bytes(&g_tiff_last_tag, sizeof(g_tiff_last_tag));

    rc = tiff_ifd_entries_bounds(len, ifd_index, &entries_start, &entry_size, &entry_count);
    if (rc != TIFF_OK) {
        return rc;
    }
    if ((QWORD)entry_index >= entry_count) {
        return TIFF_ERR_NOT_FOUND;
    }
    return tiff_parse_entry_internal(
        buf,
        len,
        entries_start + (QWORD)entry_index * entry_size,
        g_tiff_hdr.is_bigtiff,
        g_tiff_hdr.big_endian,
        &g_tiff_last_tag
    );
}

WASM_EXPORT int tiff_get_entry_by_index_last(
    DWORD len,
    DWORD ifd_index,
    DWORD entry_index
) {
    if (len > TIFF_SCRATCH_SIZE) {
        return TIFF_ERR_BADARGS;
    }
    return tiff_get_entry_by_index(g_tiff_scratch, len, ifd_index, entry_index);
}

WASM_EXPORT int tiff_tag_read_elem_u64(
    const BYTE *buf,
    DWORD len,
    DWORD index,
    QWORD *out_val
) {
    if (!g_tiff_hdr.valid) {
        return TIFF_ERR_NOT_PARSED;
    }
    return tiff_read_elem_u64_internal(
        buf, len, &g_tiff_last_tag, g_tiff_hdr.big_endian, (QWORD)index, out_val
    );
}

WASM_EXPORT int tiff_tag_copy_ascii(
    const BYTE *buf,
    DWORD len,
    BYTE *dst,
    DWORD dst_cap,
    DWORD *out_written
) {
    QWORD copy_len;
    QWORD i;

    if (buf == NULL || dst == NULL || dst_cap == 0u) {
        return TIFF_ERR_BADARGS;
    }
    if (!g_tiff_last_tag.resolved || g_tiff_last_tag.type != TIFF_TYPE_ASCII) {
        return TIFF_ERR_BAD_TYPE;
    }
    copy_len = g_tiff_last_tag.byte_len;
    if (copy_len >= (QWORD)dst_cap) {
        copy_len = (QWORD)(dst_cap - 1u);
    }
    if (!tiff_range_ok((QWORD)len, g_tiff_last_tag.value_offset, copy_len)) {
        return TIFF_ERR_TRUNCATED;
    }
    for (i = 0; i < copy_len; i++) {
        BYTE c = buf[(DWORD)(g_tiff_last_tag.value_offset + i)];
        dst[(DWORD)i] = c;
        if (c == 0u) {
            break;
        }
    }
    if (i < (QWORD)dst_cap && (i == 0u || dst[(DWORD)(i - 1u)] != 0u)) {
        dst[(DWORD)i] = 0u;
    } else if (i == (QWORD)dst_cap) {
        dst[dst_cap - 1u] = 0u;
    }
    if (out_written != NULL) {
        *out_written = (DWORD)i;
    }
    return TIFF_OK;
}

/* ---- Header getters ---- */

WASM_EXPORT DWORD tiff_hdr_valid(void)       { return (DWORD)g_tiff_hdr.valid; }
WASM_EXPORT DWORD tiff_hdr_big_endian(void)  { return (DWORD)g_tiff_hdr.big_endian; }
WASM_EXPORT DWORD tiff_hdr_is_bigtiff(void)  { return (DWORD)g_tiff_hdr.is_bigtiff; }
WASM_EXPORT DWORD tiff_hdr_version(void)     { return (DWORD)g_tiff_hdr.version; }
WASM_EXPORT DWORD tiff_hdr_offset_size(void) { return (DWORD)g_tiff_hdr.offset_size; }
WASM_EXPORT DWORD tiff_hdr_first_ifd_lo(void){ return (DWORD)(g_tiff_hdr.first_ifd_offset & 0xFFFFFFFFULL); }
WASM_EXPORT DWORD tiff_hdr_first_ifd_hi(void){ return (DWORD)(g_tiff_hdr.first_ifd_offset >> 32); }
WASM_EXPORT DWORD tiff_ifd_count(void)       { return g_tiff_ifd_count; }
WASM_EXPORT DWORD tiff_has_cycle(void)       { return g_tiff_has_cycle; }
WASM_EXPORT DWORD tiff_last_buf_len(void)    { return g_tiff_last_buf_len; }

/* ---- Per-IFD baseline tag getters ---- */

INTERNAL const TiffIfdInfo *tiff_get_ifd_ptr(DWORD ifd_index) {
    if (ifd_index >= g_tiff_ifd_count) {
        return NULL;
    }
    return &g_tiff_ifds[ifd_index];
}

WASM_EXPORT DWORD tiff_ifd_offset_lo(DWORD idx)         { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)(p->ifd_offset & 0xFFFFFFFFULL) : 0u; }
WASM_EXPORT DWORD tiff_ifd_offset_hi(DWORD idx)         { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)(p->ifd_offset >> 32) : 0u; }
WASM_EXPORT DWORD tiff_ifd_next_offset_lo(DWORD idx)    { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)(p->next_ifd_offset & 0xFFFFFFFFULL) : 0u; }
WASM_EXPORT DWORD tiff_ifd_next_offset_hi(DWORD idx)    { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)(p->next_ifd_offset >> 32) : 0u; }
WASM_EXPORT DWORD tiff_ifd_entry_count(DWORD idx)       { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->entry_count : 0u; }
WASM_EXPORT DWORD tiff_ifd_present_mask(DWORD idx)      { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->present_mask : 0u; }

WASM_EXPORT DWORD tiff_ifd_new_subfile_type(DWORD idx)  { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->new_subfile_type : 0u; }
WASM_EXPORT DWORD tiff_ifd_width(DWORD idx)             { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->image_width : 0u; }
WASM_EXPORT DWORD tiff_ifd_height(DWORD idx)            { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->image_length : 0u; }
WASM_EXPORT DWORD tiff_ifd_bps_count(DWORD idx)         { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->bits_per_sample_count : 0u; }
WASM_EXPORT DWORD tiff_ifd_bps_sum(DWORD idx)           { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->bits_per_sample_sum : 0u; }
WASM_EXPORT DWORD tiff_ifd_bps_at(DWORD idx, DWORD ch)  { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return (p && ch < TIFF_MAX_BPS_SAMPLES) ? (DWORD)p->bits_per_sample[ch] : 0u; }
WASM_EXPORT DWORD tiff_ifd_compression(DWORD idx)       { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->compression : 0u; }
WASM_EXPORT DWORD tiff_ifd_photometric(DWORD idx)       { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->photometric : 0u; }
WASM_EXPORT DWORD tiff_ifd_orientation(DWORD idx)       { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->orientation : 0u; }
WASM_EXPORT DWORD tiff_ifd_samples_per_pixel(DWORD idx) { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->samples_per_pixel : 0u; }
WASM_EXPORT DWORD tiff_ifd_rows_per_strip(DWORD idx)    { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->rows_per_strip : 0u; }
WASM_EXPORT DWORD tiff_ifd_strip_count(DWORD idx)       { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->strip_offsets_count : 0u; }
WASM_EXPORT DWORD tiff_ifd_first_strip_off_lo(DWORD idx){ const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)(p->first_strip_offset & 0xFFFFFFFFULL) : 0u; }
WASM_EXPORT DWORD tiff_ifd_first_strip_off_hi(DWORD idx){ const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)(p->first_strip_offset >> 32) : 0u; }
WASM_EXPORT DWORD tiff_ifd_strip_bytes_count(DWORD idx) { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->strip_byte_counts_count : 0u; }
WASM_EXPORT DWORD tiff_ifd_first_strip_bytes(DWORD idx) { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->first_strip_byte_count : 0u; }
WASM_EXPORT DWORD tiff_ifd_total_strip_bytes_lo(DWORD idx){ const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)(p->total_strip_bytes & 0xFFFFFFFFULL) : 0u; }
WASM_EXPORT DWORD tiff_ifd_total_strip_bytes_hi(DWORD idx){ const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)(p->total_strip_bytes >> 32) : 0u; }
WASM_EXPORT DWORD tiff_ifd_x_res_num(DWORD idx)         { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->x_res_num : 0u; }
WASM_EXPORT DWORD tiff_ifd_x_res_den(DWORD idx)         { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->x_res_den : 0u; }
WASM_EXPORT DWORD tiff_ifd_y_res_num(DWORD idx)         { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->y_res_num : 0u; }
WASM_EXPORT DWORD tiff_ifd_y_res_den(DWORD idx)         { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->y_res_den : 0u; }
WASM_EXPORT DWORD tiff_ifd_res_unit(DWORD idx)          { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->resolution_unit : 0u; }
WASM_EXPORT DWORD tiff_ifd_tile_width(DWORD idx)        { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->tile_width : 0u; }
WASM_EXPORT DWORD tiff_ifd_tile_length(DWORD idx)       { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? (DWORD)p->tile_length : 0u; }
WASM_EXPORT DWORD tiff_ifd_tile_offsets_count(DWORD idx){ const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->tile_offsets_count : 0u; }
WASM_EXPORT DWORD tiff_ifd_tile_bytes_count(DWORD idx)  { const TiffIfdInfo *p = tiff_get_ifd_ptr(idx); return p ? p->tile_byte_counts_count : 0u; }

/* ---- Last looked-up tag getters ---- */

WASM_EXPORT DWORD tiff_tag_id(void)        { return (DWORD)g_tiff_last_tag.tag; }
WASM_EXPORT DWORD tiff_tag_type(void)      { return (DWORD)g_tiff_last_tag.type; }
WASM_EXPORT DWORD tiff_tag_count_lo(void)  { return (DWORD)(g_tiff_last_tag.count & 0xFFFFFFFFULL); }
WASM_EXPORT DWORD tiff_tag_count_hi(void)  { return (DWORD)(g_tiff_last_tag.count >> 32); }
WASM_EXPORT DWORD tiff_tag_byte_len_lo(void){ return (DWORD)(g_tiff_last_tag.byte_len & 0xFFFFFFFFULL); }
WASM_EXPORT DWORD tiff_tag_byte_len_hi(void){ return (DWORD)(g_tiff_last_tag.byte_len >> 32); }
WASM_EXPORT DWORD tiff_tag_offset_lo(void) { return (DWORD)(g_tiff_last_tag.value_offset & 0xFFFFFFFFULL); }
WASM_EXPORT DWORD tiff_tag_offset_hi(void) { return (DWORD)(g_tiff_last_tag.value_offset >> 32); }
WASM_EXPORT DWORD tiff_tag_is_inline(void) { return (DWORD)g_tiff_last_tag.is_inline; }
WASM_EXPORT DWORD tiff_tag_resolved(void)  { return (DWORD)g_tiff_last_tag.resolved; }
WASM_EXPORT DWORD tiff_tag_u64_lo(void)    { return (DWORD)(g_tiff_last_tag.scalar_u64 & 0xFFFFFFFFULL); }
WASM_EXPORT DWORD tiff_tag_u64_hi(void)    { return (DWORD)(g_tiff_last_tag.scalar_u64 >> 32); }
WASM_EXPORT DWORD tiff_tag_rat_num(void)   { return g_tiff_last_tag.rat_num; }
WASM_EXPORT DWORD tiff_tag_rat_den(void)   { return g_tiff_last_tag.rat_den; }
