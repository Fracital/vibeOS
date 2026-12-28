/*
 * Modern Windows FLAC metadata and frame header parser core
 * for standalone freestanding wasm32.
 *
 * Backing libraries:
 *   - mfplat.dll (Media Foundation FLAC source / byte stream parsing)
 *   - mfreadwrite.dll (SourceReader metadata extraction and seeking)
 *
 * Specifications:
 *   - RFC 9639 / Xiph FLAC Format Specification:
 *       Stream marker "fLaC" (4 bytes), metadata block header walker
 *       (is_last, type 0..6, 24-bit BE length), STREAMINFO (type 0, 34 bytes),
 *       SEEKTABLE (type 3, 18-byte big-endian seek points), VORBIS_COMMENT
 *       (type 4, little-endian lengths, vendor + case-insensitive key=value
 *       tag lookup), PICTURE (type 6, MIME, description, dims, bpp, data span),
 *       CRC-8 (poly 0x07), CRC-16 (poly 0x8005), extended UTF-8 coded
 *       frame/sample number (1..7 bytes), and frame header parser (sync 0x3FFE,
 *       blocking strategy, blocksize/samplerate/channel/bps tables, CRC-8).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define FLAC_OK                  0
#define FLAC_ERR_INVALID        -1
#define FLAC_ERR_BAD_MAGIC      -2
#define FLAC_ERR_TRUNCATED      -3
#define FLAC_ERR_BAD_BLOCK_TYPE -4
#define FLAC_ERR_NOT_FOUND      -5
#define FLAC_ERR_BAD_SYNC       -6
#define FLAC_ERR_BAD_HEADER     -7
#define FLAC_ERR_BAD_UTF8       -8
#define FLAC_ERR_BAD_CRC        -9
#define FLAC_ERR_BAD_LENGTH     -10
#define FLAC_ERR_BUFFER_SMALL   -11
#define FLAC_ERR_OVERFLOW       -12
#define FLAC_ERR_BAD_INDEX      -13

/* ---- Format constants (RFC 9639) ---- */

#define FLAC_MAGIC_SIZE           4u
#define FLAC_BLOCK_HEADER_SIZE    4u
#define FLAC_STREAMINFO_SIZE      34u
#define FLAC_SEEKPOINT_SIZE       18u
#define FLAC_MD5_SIZE             16u
#define FLAC_MAX_METADATA_BLOCKS  4096u
#define FLAC_SCRATCH_BUF_SIZE     65536u

#define FLAC_BLOCK_STREAMINFO     0u
#define FLAC_BLOCK_PADDING        1u
#define FLAC_BLOCK_APPLICATION    2u
#define FLAC_BLOCK_SEEKTABLE      3u
#define FLAC_BLOCK_VORBIS_COMMENT 4u
#define FLAC_BLOCK_CUESHEET       5u
#define FLAC_BLOCK_PICTURE        6u
#define FLAC_BLOCK_INVALID        127u

#define FLAC_SYNC_CODE            0x3FFEu
#define FLAC_MIN_BLOCK_SIZE       16u
#define FLAC_MAX_BLOCK_SIZE       65535u

#define FLAC_CHAN_LEFT_SIDE       8u
#define FLAC_CHAN_RIGHT_SIDE      9u
#define FLAC_CHAN_MID_SIDE        10u

#define FLAC_PLACEHOLDER_SAMPLE   0xFFFFFFFFFFFFFFFFULL

/* ---- Public structures ---- */

typedef struct {
    BYTE  is_last;
    BYTE  type;
    WORD  reserved;
    DWORD length;
    DWORD data_offset;
    DWORD next_offset;
} FlacBlockHeader;

typedef struct {
    WORD  min_block_size;
    WORD  max_block_size;
    DWORD min_frame_size;
    DWORD max_frame_size;
    DWORD sample_rate;
    BYTE  channels;
    BYTE  bits_per_sample;
    WORD  reserved;
    QWORD total_samples;
    BYTE  md5[FLAC_MD5_SIZE];
} FlacStreamInfo;

typedef struct {
    QWORD sample_number;
    QWORD stream_offset;
    WORD  frame_samples;
    WORD  is_placeholder;
    DWORD reserved;
} FlacSeekPoint;

typedef struct {
    DWORD vendor_offset;
    DWORD vendor_length;
    DWORD comment_count;
    DWORD first_comment_offset;
} FlacVorbisCommentHeader;

typedef struct {
    DWORD type;
    DWORD mime_offset;
    DWORD mime_length;
    DWORD desc_offset;
    DWORD desc_length;
    DWORD width;
    DWORD height;
    DWORD color_depth;
    DWORD num_colors;
    DWORD data_offset;
    DWORD data_length;
} FlacPictureInfo;

typedef struct {
    DWORD block_size;
    DWORD sample_rate;
    BYTE  channels;
    BYTE  channel_assignment;
    BYTE  bits_per_sample;
    BYTE  blocking_strategy;
    BYTE  crc8_expected;
    BYTE  crc8_computed;
    WORD  header_length;
    QWORD coded_number;
} FlacFrameHeader;

/* ---- Static scratch buffer (keeps wasm32 stack tiny) ---- */

static BYTE g_flac_buf[FLAC_SCRATCH_BUF_SIZE];

/* ---- Freestanding memory and ASCII helpers ---- */

INTERNAL void flac_copy_bytes(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL void flac_zero_bytes(BYTE *dst, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

INTERNAL BYTE flac_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + ((BYTE)'a' - (BYTE)'A'));
    }
    return c;
}

INTERNAL int flac_ascii_ieq(const BYTE *a, const BYTE *b, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        if (flac_ascii_lower(a[i]) != flac_ascii_lower(b[i])) {
            return 0;
        }
    }
    return 1;
}

/* ---- Endian readers ---- */

INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) | ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  | (DWORD)p[3];
}

INTERNAL QWORD read_be64(const BYTE *p) {
    return ((QWORD)read_be32(p) << 32) | (QWORD)read_be32(p + 4);
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24);
}

/* ---- CRC-8 (poly 0x07, RFC 9639 Section 9.1.8) ---- */

static const BYTE g_crc8_table[256] = {
    0x00, 0x07, 0x0E, 0x09, 0x1C, 0x1B, 0x12, 0x15,
    0x38, 0x3F, 0x36, 0x31, 0x24, 0x23, 0x2A, 0x2D,
    0x70, 0x77, 0x7E, 0x79, 0x6C, 0x6B, 0x62, 0x65,
    0x48, 0x4F, 0x46, 0x41, 0x54, 0x53, 0x5A, 0x5D,
    0xE0, 0xE7, 0xEE, 0xE9, 0xFC, 0xFB, 0xF2, 0xF5,
    0xD8, 0xDF, 0xD6, 0xD1, 0xC4, 0xC3, 0xCA, 0xCD,
    0x90, 0x97, 0x9E, 0x99, 0x8C, 0x8B, 0x82, 0x85,
    0xA8, 0xAF, 0xA6, 0xA1, 0xB4, 0xB3, 0xBA, 0xBD,
    0xC7, 0xC0, 0xC9, 0xCE, 0xDB, 0xDC, 0xD5, 0xD2,
    0xFF, 0xF8, 0xF1, 0xF6, 0xE3, 0xE4, 0xED, 0xEA,
    0xB7, 0xB0, 0xB9, 0xBE, 0xAB, 0xAC, 0xA5, 0xA2,
    0x8F, 0x88, 0x81, 0x86, 0x93, 0x94, 0x9D, 0x9A,
    0x27, 0x20, 0x29, 0x2E, 0x3B, 0x3C, 0x35, 0x32,
    0x1F, 0x18, 0x11, 0x16, 0x03, 0x04, 0x0D, 0x0A,
    0x57, 0x50, 0x59, 0x5E, 0x4B, 0x4C, 0x45, 0x42,
    0x6F, 0x68, 0x61, 0x66, 0x73, 0x74, 0x7D, 0x7A,
    0x89, 0x8E, 0x87, 0x80, 0x95, 0x92, 0x9B, 0x9C,
    0xB1, 0xB6, 0xBF, 0xB8, 0xAD, 0xAA, 0xA3, 0xA4,
    0xF9, 0xFE, 0xF7, 0xF0, 0xE5, 0xE2, 0xEB, 0xEC,
    0xC1, 0xC6, 0xCF, 0xC8, 0xDD, 0xDA, 0xD3, 0xD4,
    0x69, 0x6E, 0x67, 0x60, 0x75, 0x72, 0x7B, 0x7C,
    0x51, 0x56, 0x5F, 0x58, 0x4D, 0x4A, 0x43, 0x44,
    0x19, 0x1E, 0x17, 0x10, 0x05, 0x02, 0x0B, 0x0C,
    0x21, 0x26, 0x2F, 0x28, 0x3D, 0x3A, 0x33, 0x34,
    0x4E, 0x49, 0x40, 0x47, 0x52, 0x55, 0x5C, 0x5B,
    0x76, 0x71, 0x78, 0x7F, 0x6A, 0x6D, 0x64, 0x63,
    0x3E, 0x39, 0x30, 0x37, 0x22, 0x25, 0x2C, 0x2B,
    0x06, 0x01, 0x08, 0x0F, 0x1A, 0x1D, 0x14, 0x13,
    0xAE, 0xA9, 0xA0, 0xA7, 0xB2, 0xB5, 0xBC, 0xBB,
    0x96, 0x91, 0x98, 0x9F, 0x8A, 0x8D, 0x84, 0x83,
    0xDE, 0xD9, 0xD0, 0xD7, 0xC2, 0xC5, 0xCC, 0xCB,
    0xE6, 0xE1, 0xE8, 0xEF, 0xFA, 0xFD, 0xF4, 0xF3
};

/* ---- CRC-16 (poly 0x8005, RFC 9639 Section 9.3) ---- */

static const WORD g_crc16_table[256] = {
    0x0000, 0x8005, 0x800F, 0x000A, 0x801B, 0x001E, 0x0014, 0x8011,
    0x8033, 0x0036, 0x003C, 0x8039, 0x0028, 0x802D, 0x8027, 0x0022,
    0x8063, 0x0066, 0x006C, 0x8069, 0x0078, 0x807D, 0x8077, 0x0072,
    0x0050, 0x8055, 0x805F, 0x005A, 0x804B, 0x004E, 0x0044, 0x8041,
    0x80C3, 0x00C6, 0x00CC, 0x80C9, 0x00D8, 0x80DD, 0x80D7, 0x00D2,
    0x00F0, 0x80F5, 0x80FF, 0x00FA, 0x80EB, 0x00EE, 0x00E4, 0x80E1,
    0x00A0, 0x80A5, 0x80AF, 0x00AA, 0x80BB, 0x00BE, 0x00B4, 0x80B1,
    0x8093, 0x0096, 0x009C, 0x8099, 0x0088, 0x808D, 0x8087, 0x0082,
    0x8183, 0x0186, 0x018C, 0x8189, 0x0198, 0x819D, 0x8197, 0x0192,
    0x01B0, 0x81B5, 0x81BF, 0x01BA, 0x81AB, 0x01AE, 0x01A4, 0x81A1,
    0x01E0, 0x81E5, 0x81EF, 0x01EA, 0x81FB, 0x01FE, 0x01F4, 0x81F1,
    0x81D3, 0x01D6, 0x01DC, 0x81D9, 0x01C8, 0x81CD, 0x81C7, 0x01C2,
    0x0140, 0x8145, 0x814F, 0x014A, 0x815B, 0x015E, 0x0154, 0x8151,
    0x8173, 0x0176, 0x017C, 0x8179, 0x0168, 0x816D, 0x8167, 0x0162,
    0x8123, 0x0126, 0x012C, 0x8129, 0x0138, 0x813D, 0x8137, 0x0132,
    0x0110, 0x8115, 0x811F, 0x011A, 0x810B, 0x010E, 0x0104, 0x8101,
    0x8303, 0x0306, 0x030C, 0x8309, 0x0318, 0x831D, 0x8317, 0x0312,
    0x0330, 0x8335, 0x833F, 0x033A, 0x832B, 0x032E, 0x0324, 0x8321,
    0x0360, 0x8365, 0x836F, 0x036A, 0x837B, 0x037E, 0x0374, 0x8371,
    0x8353, 0x0356, 0x035C, 0x8359, 0x0348, 0x834D, 0x8347, 0x0342,
    0x03C0, 0x83C5, 0x83CF, 0x03CA, 0x83DB, 0x03DE, 0x03D4, 0x83D1,
    0x83F3, 0x03F6, 0x03FC, 0x83F9, 0x03E8, 0x83ED, 0x83E7, 0x03E2,
    0x83A3, 0x03A6, 0x03AC, 0x83A9, 0x03B8, 0x83BD, 0x83B7, 0x03B2,
    0x0390, 0x8395, 0x839F, 0x039A, 0x838B, 0x038E, 0x0384, 0x8381,
    0x0280, 0x8285, 0x828F, 0x028A, 0x829B, 0x029E, 0x0294, 0x8291,
    0x82B3, 0x02B6, 0x02BC, 0x82B9, 0x02A8, 0x82AD, 0x82A7, 0x02A2,
    0x82E3, 0x02E6, 0x02EC, 0x82E9, 0x02F8, 0x82FD, 0x82F7, 0x02F2,
    0x02D0, 0x82D5, 0x82DF, 0x02DA, 0x82CB, 0x02CE, 0x02C4, 0x82C1,
    0x8243, 0x0246, 0x024C, 0x8249, 0x0258, 0x825D, 0x8257, 0x0252,
    0x0270, 0x8275, 0x827F, 0x027A, 0x826B, 0x026E, 0x0264, 0x8261,
    0x0220, 0x8225, 0x822F, 0x022A, 0x823B, 0x023E, 0x0234, 0x8231,
    0x8213, 0x0216, 0x021C, 0x8219, 0x0208, 0x820D, 0x8207, 0x0202
};

/* ---- Scratch buffer and struct size exports ---- */

WASM_EXPORT BYTE *flac_get_buffer(void) {
    return g_flac_buf;
}

WASM_EXPORT DWORD flac_get_buffer_size(void) {
    return FLAC_SCRATCH_BUF_SIZE;
}

WASM_EXPORT DWORD flac_sizeof_block_header(void) {
    return (DWORD)sizeof(FlacBlockHeader);
}

WASM_EXPORT DWORD flac_sizeof_streaminfo(void) {
    return (DWORD)sizeof(FlacStreamInfo);
}

WASM_EXPORT DWORD flac_sizeof_seekpoint(void) {
    return (DWORD)sizeof(FlacSeekPoint);
}

WASM_EXPORT DWORD flac_sizeof_vc_header(void) {
    return (DWORD)sizeof(FlacVorbisCommentHeader);
}

WASM_EXPORT DWORD flac_sizeof_picture(void) {
    return (DWORD)sizeof(FlacPictureInfo);
}

WASM_EXPORT DWORD flac_sizeof_frame_header(void) {
    return (DWORD)sizeof(FlacFrameHeader);
}

/* ---- CRC exports ---- */

WASM_EXPORT BYTE flac_crc8_update(BYTE crc, const BYTE *data, DWORD len) {
    DWORD i;
    if (!data && len > 0) {
        return crc;
    }
    for (i = 0; i < len; i++) {
        crc = g_crc8_table[crc ^ data[i]];
    }
    return crc;
}

WASM_EXPORT BYTE flac_crc8(const BYTE *data, DWORD len) {
    return flac_crc8_update(0, data, len);
}

WASM_EXPORT WORD flac_crc16_update(WORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    if (!data && len > 0) {
        return crc;
    }
    for (i = 0; i < len; i++) {
        BYTE idx = (BYTE)(((crc >> 8) ^ data[i]) & 0xFFu);
        crc = (WORD)((WORD)(crc << 8) ^ g_crc16_table[idx]);
    }
    return crc;
}

WASM_EXPORT WORD flac_crc16(const BYTE *data, DWORD len) {
    return flac_crc16_update(0, data, len);
}

/* ---- Stream magic validator ("fLaC", RFC 9639 Section 7) ---- */

WASM_EXPORT DWORD flac_check_magic(const BYTE *data, DWORD len) {
    if (!data || len < FLAC_MAGIC_SIZE) {
        return 0;
    }
    if (data[0] == (BYTE)'f' &&
        data[1] == (BYTE)'L' &&
        data[2] == (BYTE)'a' &&
        data[3] == (BYTE)'C') {
        return 1;
    }
    return 0;
}

WASM_EXPORT LONG flac_validate_magic(const BYTE *data, DWORD len) {
    if (!data) {
        return FLAC_ERR_INVALID;
    }
    if (len < FLAC_MAGIC_SIZE) {
        return FLAC_ERR_TRUNCATED;
    }
    if (!flac_check_magic(data, len)) {
        return FLAC_ERR_BAD_MAGIC;
    }
    return FLAC_OK;
}

/* ---- Metadata block header walker (RFC 9639 Section 8.1) ---- */

WASM_EXPORT LONG flac_read_block_header(
    const BYTE *data,
    DWORD len,
    DWORD offset,
    FlacBlockHeader *out_hdr
) {
    BYTE b0;
    BYTE type;
    DWORD blk_len;
    DWORD data_off;

    if (!data || !out_hdr) {
        return FLAC_ERR_INVALID;
    }
    if (offset > len || (len - offset) < FLAC_BLOCK_HEADER_SIZE) {
        return FLAC_ERR_TRUNCATED;
    }

    b0 = data[offset];
    type = (BYTE)(b0 & 0x7Fu);
    if (type == FLAC_BLOCK_INVALID) {
        return FLAC_ERR_BAD_BLOCK_TYPE;
    }

    blk_len = read_be24(data + offset + 1);
    data_off = offset + FLAC_BLOCK_HEADER_SIZE;
    if ((len - data_off) < blk_len) {
        return FLAC_ERR_TRUNCATED;
    }

    out_hdr->is_last = (BYTE)((b0 >> 7) & 1u);
    out_hdr->type = type;
    out_hdr->reserved = 0;
    out_hdr->length = blk_len;
    out_hdr->data_offset = data_off;
    out_hdr->next_offset = data_off + blk_len;
    return FLAC_OK;
}

WASM_EXPORT LONG flac_block_header_is_last(const BYTE *data, DWORD len, DWORD offset) {
    FlacBlockHeader hdr;
    LONG rc = flac_read_block_header(data, len, offset, &hdr);
    if (rc != FLAC_OK) {
        return rc;
    }
    return (LONG)hdr.is_last;
}

WASM_EXPORT LONG flac_block_header_type(const BYTE *data, DWORD len, DWORD offset) {
    FlacBlockHeader hdr;
    LONG rc = flac_read_block_header(data, len, offset, &hdr);
    if (rc != FLAC_OK) {
        return rc;
    }
    return (LONG)hdr.type;
}

WASM_EXPORT LONG flac_block_header_length(const BYTE *data, DWORD len, DWORD offset) {
    FlacBlockHeader hdr;
    LONG rc = flac_read_block_header(data, len, offset, &hdr);
    if (rc != FLAC_OK) {
        return rc;
    }
    return (LONG)hdr.length;
}

WASM_EXPORT LONG flac_count_blocks(const BYTE *data, DWORD len) {
    DWORD off = FLAC_MAGIC_SIZE;
    DWORD count = 0;
    LONG rc;
    FlacBlockHeader hdr;

    rc = flac_validate_magic(data, len);
    if (rc != FLAC_OK) {
        return rc;
    }

    while (count < FLAC_MAX_METADATA_BLOCKS) {
        rc = flac_read_block_header(data, len, off, &hdr);
        if (rc != FLAC_OK) {
            return rc;
        }
        count++;
        off = hdr.next_offset;
        if (hdr.is_last) {
            return (LONG)count;
        }
    }
    return FLAC_ERR_OVERFLOW;
}

WASM_EXPORT LONG flac_find_block(
    const BYTE *data,
    DWORD len,
    BYTE target_type,
    DWORD occurrence,
    FlacBlockHeader *out_hdr
) {
    DWORD off = FLAC_MAGIC_SIZE;
    DWORD seen = 0;
    DWORD iter = 0;
    LONG rc;
    FlacBlockHeader hdr;

    if (!out_hdr) {
        return FLAC_ERR_INVALID;
    }
    if (target_type == FLAC_BLOCK_INVALID || target_type > 126u) {
        return FLAC_ERR_BAD_BLOCK_TYPE;
    }
    rc = flac_validate_magic(data, len);
    if (rc != FLAC_OK) {
        return rc;
    }

    while (iter < FLAC_MAX_METADATA_BLOCKS) {
        rc = flac_read_block_header(data, len, off, &hdr);
        if (rc != FLAC_OK) {
            return rc;
        }
        iter++;
        if (hdr.type == target_type) {
            if (seen == occurrence) {
                *out_hdr = hdr;
                return FLAC_OK;
            }
            seen++;
        }
        off = hdr.next_offset;
        if (hdr.is_last) {
            return FLAC_ERR_NOT_FOUND;
        }
    }
    return FLAC_ERR_OVERFLOW;
}

WASM_EXPORT LONG flac_get_first_frame_offset(const BYTE *data, DWORD len) {
    DWORD off = FLAC_MAGIC_SIZE;
    DWORD iter = 0;
    LONG rc;
    FlacBlockHeader hdr;

    rc = flac_validate_magic(data, len);
    if (rc != FLAC_OK) {
        return rc;
    }

    while (iter < FLAC_MAX_METADATA_BLOCKS) {
        rc = flac_read_block_header(data, len, off, &hdr);
        if (rc != FLAC_OK) {
            return rc;
        }
        iter++;
        off = hdr.next_offset;
        if (hdr.is_last) {
            return (LONG)off;
        }
    }
    return FLAC_ERR_OVERFLOW;
}

/* ---- STREAMINFO parser (RFC 9639 Section 8.2) ---- */

WASM_EXPORT LONG flac_parse_streaminfo(
    const BYTE *payload,
    DWORD payload_len,
    FlacStreamInfo *out_info
) {
    WORD min_bs;
    WORD max_bs;
    QWORD packed;
    DWORD sr;
    BYTE ch;
    BYTE bps;

    if (!payload || !out_info) {
        return FLAC_ERR_INVALID;
    }
    if (payload_len != FLAC_STREAMINFO_SIZE) {
        return FLAC_ERR_BAD_LENGTH;
    }

    min_bs = read_be16(payload + 0);
    max_bs = read_be16(payload + 2);
    if (min_bs < FLAC_MIN_BLOCK_SIZE || max_bs < FLAC_MIN_BLOCK_SIZE || max_bs < min_bs) {
        return FLAC_ERR_BAD_HEADER;
    }

    packed = read_be64(payload + 10);
    sr = (DWORD)((packed >> 44) & 0xFFFFFu);
    ch = (BYTE)(((packed >> 41) & 0x07u) + 1u);
    bps = (BYTE)(((packed >> 36) & 0x1Fu) + 1u);

    if (sr == 0 || bps < 4u) {
        return FLAC_ERR_BAD_HEADER;
    }

    out_info->min_block_size = min_bs;
    out_info->max_block_size = max_bs;
    out_info->min_frame_size = read_be24(payload + 4);
    out_info->max_frame_size = read_be24(payload + 7);
    out_info->sample_rate = sr;
    out_info->channels = ch;
    out_info->bits_per_sample = bps;
    out_info->reserved = 0;
    out_info->total_samples = packed & 0xFFFFFFFFFULL;
    flac_copy_bytes(out_info->md5, payload + 18, FLAC_MD5_SIZE);
    return FLAC_OK;
}

WASM_EXPORT LONG flac_parse_streaminfo_from_file(
    const BYTE *data,
    DWORD len,
    FlacStreamInfo *out_info
) {
    FlacBlockHeader hdr;
    LONG rc;

    if (!data || !out_info) {
        return FLAC_ERR_INVALID;
    }
    rc = flac_validate_magic(data, len);
    if (rc != FLAC_OK) {
        return rc;
    }
    rc = flac_read_block_header(data, len, FLAC_MAGIC_SIZE, &hdr);
    if (rc != FLAC_OK) {
        return rc;
    }
    if (hdr.type != FLAC_BLOCK_STREAMINFO) {
        return FLAC_ERR_BAD_BLOCK_TYPE;
    }
    return flac_parse_streaminfo(data + hdr.data_offset, hdr.length, out_info);
}

WASM_EXPORT QWORD flac_streaminfo_duration_ms(const FlacStreamInfo *info) {
    if (!info || info->sample_rate == 0) {
        return 0;
    }
    return (info->total_samples * 1000ULL) / (QWORD)info->sample_rate;
}

WASM_EXPORT LONG flac_si_sample_rate(const BYTE *data, DWORD len) {
    FlacStreamInfo info;
    LONG rc = flac_parse_streaminfo_from_file(data, len, &info);
    if (rc != FLAC_OK) {
        return rc;
    }
    return (LONG)info.sample_rate;
}

WASM_EXPORT LONG flac_si_channels(const BYTE *data, DWORD len) {
    FlacStreamInfo info;
    LONG rc = flac_parse_streaminfo_from_file(data, len, &info);
    if (rc != FLAC_OK) {
        return rc;
    }
    return (LONG)info.channels;
}

WASM_EXPORT LONG flac_si_bps(const BYTE *data, DWORD len) {
    FlacStreamInfo info;
    LONG rc = flac_parse_streaminfo_from_file(data, len, &info);
    if (rc != FLAC_OK) {
        return rc;
    }
    return (LONG)info.bits_per_sample;
}

WASM_EXPORT QWORD flac_si_total_samples(const BYTE *data, DWORD len) {
    FlacStreamInfo info;
    if (flac_parse_streaminfo_from_file(data, len, &info) != FLAC_OK) {
        return 0;
    }
    return info.total_samples;
}

WASM_EXPORT LONG flac_si_copy_md5(const BYTE *data, DWORD len, BYTE *out_md5) {
    FlacStreamInfo info;
    LONG rc;
    if (!out_md5) {
        return FLAC_ERR_INVALID;
    }
    rc = flac_parse_streaminfo_from_file(data, len, &info);
    if (rc != FLAC_OK) {
        return rc;
    }
    flac_copy_bytes(out_md5, info.md5, FLAC_MD5_SIZE);
    return FLAC_OK;
}

/* ---- SEEKTABLE parser (RFC 9639 Section 8.5) ---- */

WASM_EXPORT LONG flac_seektable_count(const BYTE *payload, DWORD payload_len) {
    if (!payload && payload_len > 0) {
        return FLAC_ERR_INVALID;
    }
    if ((payload_len % FLAC_SEEKPOINT_SIZE) != 0) {
        return FLAC_ERR_BAD_LENGTH;
    }
    return (LONG)(payload_len / FLAC_SEEKPOINT_SIZE);
}

WASM_EXPORT LONG flac_seektable_get_point(
    const BYTE *payload,
    DWORD payload_len,
    DWORD index,
    FlacSeekPoint *out_point
) {
    DWORD count;
    const BYTE *p;
    QWORD sample_num;

    if (!payload || !out_point) {
        return FLAC_ERR_INVALID;
    }
    if ((payload_len % FLAC_SEEKPOINT_SIZE) != 0) {
        return FLAC_ERR_BAD_LENGTH;
    }
    count = payload_len / FLAC_SEEKPOINT_SIZE;
    if (index >= count) {
        return FLAC_ERR_BAD_INDEX;
    }

    p = payload + (index * FLAC_SEEKPOINT_SIZE);
    sample_num = read_be64(p);
    out_point->sample_number = sample_num;
    out_point->stream_offset = read_be64(p + 8);
    out_point->frame_samples = read_be16(p + 16);
    out_point->is_placeholder = (WORD)(sample_num == FLAC_PLACEHOLDER_SAMPLE ? 1u : 0u);
    out_point->reserved = 0;
    return FLAC_OK;
}

WASM_EXPORT LONG flac_seektable_lookup(
    const BYTE *payload,
    DWORD payload_len,
    QWORD target_sample,
    FlacSeekPoint *out_point
) {
    DWORD count;
    DWORD i;
    int found = 0;
    FlacSeekPoint best;
    FlacSeekPoint cur;

    if (!payload || !out_point) {
        return FLAC_ERR_INVALID;
    }
    if ((payload_len % FLAC_SEEKPOINT_SIZE) != 0) {
        return FLAC_ERR_BAD_LENGTH;
    }
    count = payload_len / FLAC_SEEKPOINT_SIZE;
    flac_zero_bytes((BYTE *)&best, (DWORD)sizeof(best));

    for (i = 0; i < count; i++) {
        if (flac_seektable_get_point(payload, payload_len, i, &cur) != FLAC_OK) {
            return FLAC_ERR_BAD_LENGTH;
        }
        if (cur.is_placeholder) {
            continue;
        }
        if (cur.sample_number <= target_sample) {
            if (!found || cur.sample_number >= best.sample_number) {
                best = cur;
                found = 1;
            }
        }
    }

    if (!found) {
        return FLAC_ERR_NOT_FOUND;
    }
    *out_point = best;
    return FLAC_OK;
}

/* ---- VORBIS_COMMENT parser (RFC 9639 Section 8.6, little-endian lengths) ---- */

WASM_EXPORT LONG flac_vc_parse_header(
    const BYTE *payload,
    DWORD payload_len,
    FlacVorbisCommentHeader *out_hdr
) {
    DWORD vendor_len;
    DWORD pos;
    DWORD count;

    if (!payload || !out_hdr) {
        return FLAC_ERR_INVALID;
    }
    if (payload_len < 4u) {
        return FLAC_ERR_TRUNCATED;
    }
    vendor_len = read_le32(payload);
    pos = 4u;
    if ((payload_len - pos) < vendor_len) {
        return FLAC_ERR_TRUNCATED;
    }
    pos += vendor_len;
    if ((payload_len - pos) < 4u) {
        return FLAC_ERR_TRUNCATED;
    }
    count = read_le32(payload + pos);
    pos += 4u;

    out_hdr->vendor_offset = 4u;
    out_hdr->vendor_length = vendor_len;
    out_hdr->comment_count = count;
    out_hdr->first_comment_offset = pos;
    return FLAC_OK;
}

WASM_EXPORT LONG flac_vc_validate(const BYTE *payload, DWORD payload_len) {
    FlacVorbisCommentHeader hdr;
    DWORD pos;
    DWORD i;
    LONG rc;

    rc = flac_vc_parse_header(payload, payload_len, &hdr);
    if (rc != FLAC_OK) {
        return rc;
    }
    pos = hdr.first_comment_offset;
    for (i = 0; i < hdr.comment_count; i++) {
        DWORD entry_len;
        if ((payload_len - pos) < 4u) {
            return FLAC_ERR_TRUNCATED;
        }
        entry_len = read_le32(payload + pos);
        pos += 4u;
        if ((payload_len - pos) < entry_len) {
            return FLAC_ERR_TRUNCATED;
        }
        pos += entry_len;
    }
    if (pos != payload_len) {
        return FLAC_ERR_BAD_LENGTH;
    }
    return FLAC_OK;
}

WASM_EXPORT LONG flac_vc_get_vendor(
    const BYTE *payload,
    DWORD payload_len,
    BYTE *out_buf,
    DWORD out_cap
) {
    FlacVorbisCommentHeader hdr;
    LONG rc;

    if (!out_buf) {
        return FLAC_ERR_INVALID;
    }
    rc = flac_vc_parse_header(payload, payload_len, &hdr);
    if (rc != FLAC_OK) {
        return rc;
    }
    if (hdr.vendor_length > out_cap) {
        return FLAC_ERR_BUFFER_SMALL;
    }
    flac_copy_bytes(out_buf, payload + hdr.vendor_offset, hdr.vendor_length);
    return (LONG)hdr.vendor_length;
}

WASM_EXPORT LONG flac_vc_get_comment(
    const BYTE *payload,
    DWORD payload_len,
    DWORD index,
    DWORD *out_key_off,
    DWORD *out_key_len,
    DWORD *out_val_off,
    DWORD *out_val_len
) {
    FlacVorbisCommentHeader hdr;
    DWORD pos;
    DWORD i;
    LONG rc;

    if (!out_key_off || !out_key_len || !out_val_off || !out_val_len) {
        return FLAC_ERR_INVALID;
    }
    rc = flac_vc_parse_header(payload, payload_len, &hdr);
    if (rc != FLAC_OK) {
        return rc;
    }
    if (index >= hdr.comment_count) {
        return FLAC_ERR_BAD_INDEX;
    }

    pos = hdr.first_comment_offset;
    for (i = 0; i <= index; i++) {
        DWORD entry_len;
        DWORD entry_off;
        if ((payload_len - pos) < 4u) {
            return FLAC_ERR_TRUNCATED;
        }
        entry_len = read_le32(payload + pos);
        pos += 4u;
        if ((payload_len - pos) < entry_len) {
            return FLAC_ERR_TRUNCATED;
        }
        entry_off = pos;
        pos += entry_len;

        if (i == index) {
            DWORD eq = 0;
            int found_eq = 0;
            for (eq = 0; eq < entry_len; eq++) {
                if (payload[entry_off + eq] == (BYTE)'=') {
                    found_eq = 1;
                    break;
                }
            }
            if (!found_eq) {
                return FLAC_ERR_BAD_HEADER;
            }
            *out_key_off = entry_off;
            *out_key_len = eq;
            *out_val_off = entry_off + eq + 1u;
            *out_val_len = entry_len - eq - 1u;
            return FLAC_OK;
        }
    }
    return FLAC_ERR_BAD_INDEX;
}

WASM_EXPORT LONG flac_vc_find_tag(
    const BYTE *payload,
    DWORD payload_len,
    const BYTE *key,
    DWORD key_len,
    DWORD occurrence,
    DWORD *out_val_off,
    DWORD *out_val_len
) {
    FlacVorbisCommentHeader hdr;
    DWORD pos;
    DWORD i;
    DWORD matched = 0;
    LONG rc;

    if (!key || !out_val_off || !out_val_len) {
        return FLAC_ERR_INVALID;
    }
    rc = flac_vc_parse_header(payload, payload_len, &hdr);
    if (rc != FLAC_OK) {
        return rc;
    }

    pos = hdr.first_comment_offset;
    for (i = 0; i < hdr.comment_count; i++) {
        DWORD entry_len;
        DWORD entry_off;
        DWORD eq;
        int found_eq = 0;

        if ((payload_len - pos) < 4u) {
            return FLAC_ERR_TRUNCATED;
        }
        entry_len = read_le32(payload + pos);
        pos += 4u;
        if ((payload_len - pos) < entry_len) {
            return FLAC_ERR_TRUNCATED;
        }
        entry_off = pos;
        pos += entry_len;

        for (eq = 0; eq < entry_len; eq++) {
            if (payload[entry_off + eq] == (BYTE)'=') {
                found_eq = 1;
                break;
            }
        }
        if (!found_eq) {
            continue;
        }
        if (eq == key_len && flac_ascii_ieq(payload + entry_off, key, key_len)) {
            if (matched == occurrence) {
                *out_val_off = entry_off + eq + 1u;
                *out_val_len = entry_len - eq - 1u;
                return FLAC_OK;
            }
            matched++;
        }
    }
    return FLAC_ERR_NOT_FOUND;
}

WASM_EXPORT LONG flac_vc_get_tag_value(
    const BYTE *payload,
    DWORD payload_len,
    const BYTE *key,
    DWORD key_len,
    DWORD occurrence,
    BYTE *out_buf,
    DWORD out_cap
) {
    DWORD val_off = 0;
    DWORD val_len = 0;
    LONG rc;

    if (!out_buf) {
        return FLAC_ERR_INVALID;
    }
    rc = flac_vc_find_tag(payload, payload_len, key, key_len, occurrence, &val_off, &val_len);
    if (rc != FLAC_OK) {
        return rc;
    }
    if (val_len > out_cap) {
        return FLAC_ERR_BUFFER_SMALL;
    }
    flac_copy_bytes(out_buf, payload + val_off, val_len);
    return (LONG)val_len;
}

/* ---- PICTURE parser (RFC 9639 Section 8.8) ---- */

WASM_EXPORT LONG flac_parse_picture(
    const BYTE *payload,
    DWORD payload_len,
    FlacPictureInfo *out_pic
) {
    DWORD pos = 0;
    DWORD pic_type;
    DWORD mime_len;
    DWORD mime_off;
    DWORD desc_len;
    DWORD desc_off;
    DWORD width;
    DWORD height;
    DWORD bpp;
    DWORD num_colors;
    DWORD data_len;
    DWORD data_off;

    if (!payload || !out_pic) {
        return FLAC_ERR_INVALID;
    }
    if (payload_len < 8u) {
        return FLAC_ERR_TRUNCATED;
    }

    pic_type = read_be32(payload + pos);
    pos += 4u;

    mime_len = read_be32(payload + pos);
    pos += 4u;
    if ((payload_len - pos) < mime_len) {
        return FLAC_ERR_TRUNCATED;
    }
    mime_off = pos;
    pos += mime_len;

    if ((payload_len - pos) < 4u) {
        return FLAC_ERR_TRUNCATED;
    }
    desc_len = read_be32(payload + pos);
    pos += 4u;
    if ((payload_len - pos) < desc_len) {
        return FLAC_ERR_TRUNCATED;
    }
    desc_off = pos;
    pos += desc_len;

    if ((payload_len - pos) < 20u) {
        return FLAC_ERR_TRUNCATED;
    }
    width = read_be32(payload + pos);
    pos += 4u;
    height = read_be32(payload + pos);
    pos += 4u;
    bpp = read_be32(payload + pos);
    pos += 4u;
    num_colors = read_be32(payload + pos);
    pos += 4u;
    data_len = read_be32(payload + pos);
    pos += 4u;

    if ((payload_len - pos) < data_len) {
        return FLAC_ERR_TRUNCATED;
    }
    data_off = pos;

    out_pic->type = pic_type;
    out_pic->mime_offset = mime_off;
    out_pic->mime_length = mime_len;
    out_pic->desc_offset = desc_off;
    out_pic->desc_length = desc_len;
    out_pic->width = width;
    out_pic->height = height;
    out_pic->color_depth = bpp;
    out_pic->num_colors = num_colors;
    out_pic->data_offset = data_off;
    out_pic->data_length = data_len;
    return FLAC_OK;
}

/* ---- Extended UTF-8 coded integer decoder (RFC 9639 Section 9.1.5) ---- */

WASM_EXPORT LONG flac_decode_utf8_uint64(
    const BYTE *data,
    DWORD len,
    DWORD offset,
    DWORD max_bytes,
    QWORD *out_value,
    DWORD *out_consumed
) {
    BYTE b0;
    DWORD total_bytes;
    QWORD val;
    DWORD i;

    if (!data || !out_value || !out_consumed) {
        return FLAC_ERR_INVALID;
    }
    if (offset >= len) {
        return FLAC_ERR_TRUNCATED;
    }
    if (max_bytes == 0 || max_bytes > 7u) {
        max_bytes = 7u;
    }

    b0 = data[offset];
    if ((b0 & 0x80u) == 0u) {
        *out_value = (QWORD)b0;
        *out_consumed = 1u;
        return FLAC_OK;
    } else if ((b0 & 0xE0u) == 0xC0u) {
        total_bytes = 2u;
        val = (QWORD)(b0 & 0x1Fu);
    } else if ((b0 & 0xF0u) == 0xE0u) {
        total_bytes = 3u;
        val = (QWORD)(b0 & 0x0Fu);
    } else if ((b0 & 0xF8u) == 0xF0u) {
        total_bytes = 4u;
        val = (QWORD)(b0 & 0x07u);
    } else if ((b0 & 0xFCu) == 0xF8u) {
        total_bytes = 5u;
        val = (QWORD)(b0 & 0x03u);
    } else if ((b0 & 0xFEu) == 0xFCu) {
        total_bytes = 6u;
        val = (QWORD)(b0 & 0x01u);
    } else if (b0 == 0xFEu) {
        total_bytes = 7u;
        val = 0ULL;
    } else {
        return FLAC_ERR_BAD_UTF8;
    }

    if (total_bytes > max_bytes) {
        return FLAC_ERR_BAD_UTF8;
    }
    if ((len - offset) < total_bytes) {
        return FLAC_ERR_TRUNCATED;
    }

    for (i = 1u; i < total_bytes; i++) {
        BYTE bi = data[offset + i];
        if ((bi & 0xC0u) != 0x80u) {
            return FLAC_ERR_BAD_UTF8;
        }
        val = (val << 6) | (QWORD)(bi & 0x3Fu);
    }

    /* Reject overlong encodings (shortest-form rule). */
    if ((total_bytes == 2u && val < 0x80ULL) ||
        (total_bytes == 3u && val < 0x800ULL) ||
        (total_bytes == 4u && val < 0x10000ULL) ||
        (total_bytes == 5u && val < 0x200000ULL) ||
        (total_bytes == 6u && val < 0x4000000ULL) ||
        (total_bytes == 7u && val < 0x80000000ULL)) {
        return FLAC_ERR_BAD_UTF8;
    }

    *out_value = val;
    *out_consumed = total_bytes;
    return FLAC_OK;
}

/* ---- Frame header parser (RFC 9639 Section 9.1) ---- */

WASM_EXPORT LONG flac_find_frame_sync(const BYTE *data, DWORD len, DWORD start_offset) {
    DWORD i;
    if (!data) {
        return FLAC_ERR_INVALID;
    }
    if (start_offset >= len || (len - start_offset) < 2u) {
        return FLAC_ERR_NOT_FOUND;
    }
    for (i = start_offset; i + 1u < len; i++) {
        if (data[i] == 0xFFu && (data[i + 1u] & 0xFCu) == 0xF8u) {
            return (LONG)i;
        }
    }
    return FLAC_ERR_NOT_FOUND;
}

INTERNAL LONG decode_block_size_code(
    BYTE code,
    const BYTE *data,
    DWORD len,
    DWORD *pos,
    DWORD *out_bs
) {
    if (code == 0u) {
        return FLAC_ERR_BAD_HEADER;
    } else if (code == 1u) {
        *out_bs = 192u;
        return FLAC_OK;
    } else if (code >= 2u && code <= 5u) {
        *out_bs = 576u << (code - 2u);
        return FLAC_OK;
    } else if (code == 6u) {
        if (*pos >= len) {
            return FLAC_ERR_TRUNCATED;
        }
        *out_bs = (DWORD)data[*pos] + 1u;
        *pos += 1u;
        return FLAC_OK;
    } else if (code == 7u) {
        if ((len - *pos) < 2u) {
            return FLAC_ERR_TRUNCATED;
        }
        *out_bs = (DWORD)read_be16(data + *pos) + 1u;
        *pos += 2u;
        return FLAC_OK;
    } else {
        *out_bs = 256u << (code - 8u);
        return FLAC_OK;
    }
}

INTERNAL LONG decode_sample_rate_code(
    BYTE code,
    DWORD si_sample_rate,
    const BYTE *data,
    DWORD len,
    DWORD *pos,
    DWORD *out_sr
) {
    static const DWORD sr_table[12] = {
        0u, 88200u, 176400u, 192000u,
        8000u, 16000u, 22050u, 24000u,
        32000u, 44100u, 48000u, 96000u
    };

    if (code == 0u) {
        *out_sr = si_sample_rate;
        return FLAC_OK;
    } else if (code < 12u) {
        *out_sr = sr_table[code];
        return FLAC_OK;
    } else if (code == 12u) {
        if (*pos >= len) {
            return FLAC_ERR_TRUNCATED;
        }
        *out_sr = (DWORD)data[*pos] * 1000u;
        *pos += 1u;
        return FLAC_OK;
    } else if (code == 13u) {
        if ((len - *pos) < 2u) {
            return FLAC_ERR_TRUNCATED;
        }
        *out_sr = (DWORD)read_be16(data + *pos);
        *pos += 2u;
        return FLAC_OK;
    } else if (code == 14u) {
        if ((len - *pos) < 2u) {
            return FLAC_ERR_TRUNCATED;
        }
        *out_sr = (DWORD)read_be16(data + *pos) * 10u;
        *pos += 2u;
        return FLAC_OK;
    } else {
        return FLAC_ERR_BAD_HEADER;
    }
}

INTERNAL LONG decode_bps_code(BYTE code, BYTE si_bps, BYTE *out_bps) {
    switch (code) {
        case 0u: *out_bps = si_bps; return FLAC_OK;
        case 1u: *out_bps = 8u;     return FLAC_OK;
        case 2u: *out_bps = 12u;    return FLAC_OK;
        case 3u: return FLAC_ERR_BAD_HEADER;
        case 4u: *out_bps = 16u;    return FLAC_OK;
        case 5u: *out_bps = 20u;    return FLAC_OK;
        case 6u: *out_bps = 24u;    return FLAC_OK;
        case 7u: *out_bps = 32u;    return FLAC_OK;
        default: return FLAC_ERR_BAD_HEADER;
    }
}

WASM_EXPORT LONG flac_parse_frame_header(
    const BYTE *data,
    DWORD len,
    DWORD offset,
    DWORD si_sample_rate,
    BYTE si_bps,
    FlacFrameHeader *out_hdr
) {
    BYTE b0;
    BYTE b1;
    BYTE b2;
    BYTE b3;
    WORD sync;
    BYTE blocking;
    BYTE bs_code;
    BYTE sr_code;
    BYTE ch_assign;
    BYTE bps_code;
    BYTE channels;
    BYTE bps;
    DWORD pos;
    QWORD coded_num = 0;
    DWORD consumed = 0;
    DWORD block_size = 0;
    DWORD sample_rate = 0;
    BYTE crc_expected;
    BYTE crc_computed;
    LONG rc;

    if (!data || !out_hdr) {
        return FLAC_ERR_INVALID;
    }
    if (offset > len || (len - offset) < 6u) {
        return FLAC_ERR_TRUNCATED;
    }

    b0 = data[offset + 0u];
    b1 = data[offset + 1u];
    b2 = data[offset + 2u];
    b3 = data[offset + 3u];

    sync = (WORD)(((WORD)b0 << 6) | ((WORD)b1 >> 2));
    if (sync != FLAC_SYNC_CODE) {
        return FLAC_ERR_BAD_SYNC;
    }
    /* Reserved bit 1 of byte 1 must be 0. */
    if ((b1 & 0x02u) != 0u) {
        return FLAC_ERR_BAD_HEADER;
    }
    /* Reserved bit 0 of byte 3 must be 0. */
    if ((b3 & 0x01u) != 0u) {
        return FLAC_ERR_BAD_HEADER;
    }

    blocking = (BYTE)(b1 & 0x01u);
    bs_code = (BYTE)((b2 >> 4) & 0x0Fu);
    sr_code = (BYTE)(b2 & 0x0Fu);
    ch_assign = (BYTE)((b3 >> 4) & 0x0Fu);
    bps_code = (BYTE)((b3 >> 1) & 0x07u);

    if (ch_assign <= 7u) {
        channels = (BYTE)(ch_assign + 1u);
    } else if (ch_assign <= FLAC_CHAN_MID_SIDE) {
        channels = 2u;
    } else {
        return FLAC_ERR_BAD_HEADER;
    }

    rc = decode_bps_code(bps_code, si_bps, &bps);
    if (rc != FLAC_OK) {
        return rc;
    }

    pos = offset + 4u;
    rc = flac_decode_utf8_uint64(
        data,
        len,
        pos,
        blocking ? 7u : 6u,
        &coded_num,
        &consumed
    );
    if (rc != FLAC_OK) {
        return rc;
    }
    pos += consumed;

    rc = decode_block_size_code(bs_code, data, len, &pos, &block_size);
    if (rc != FLAC_OK) {
        return rc;
    }

    rc = decode_sample_rate_code(sr_code, si_sample_rate, data, len, &pos, &sample_rate);
    if (rc != FLAC_OK) {
        return rc;
    }

    if (pos >= len) {
        return FLAC_ERR_TRUNCATED;
    }
    crc_expected = data[pos];
    crc_computed = flac_crc8(data + offset, pos - offset);
    pos += 1u;

    out_hdr->block_size = block_size;
    out_hdr->sample_rate = sample_rate;
    out_hdr->channels = channels;
    out_hdr->channel_assignment = ch_assign;
    out_hdr->bits_per_sample = bps;
    out_hdr->blocking_strategy = blocking;
    out_hdr->crc8_expected = crc_expected;
    out_hdr->crc8_computed = crc_computed;
    out_hdr->header_length = (WORD)(pos - offset);
    out_hdr->coded_number = coded_num;

    if (crc_expected != crc_computed) {
        return FLAC_ERR_BAD_CRC;
    }
    return FLAC_OK;
}

WASM_EXPORT LONG flac_verify_frame_crc16(
    const BYTE *data,
    DWORD len,
    DWORD frame_start,
    DWORD frame_end
) {
    WORD expected;
    WORD computed;

    if (!data) {
        return FLAC_ERR_INVALID;
    }
    if (frame_end > len || frame_end <= frame_start || (frame_end - frame_start) < 2u) {
        return FLAC_ERR_TRUNCATED;
    }
    computed = flac_crc16(data + frame_start, (frame_end - frame_start) - 2u);
    expected = read_be16(data + frame_end - 2u);
    if (computed != expected) {
        return FLAC_ERR_BAD_CRC;
    }
    return FLAC_OK;
}
