/*
 * Modern Google WebP RIFF container parser and validator ported to
 * standalone freestanding C for wasm32.
 *
 * Backing library:
 *   - windowscodecs.dll (WIC WebP decoder container parsing & validation)
 *
 * Origins and specifications:
 *   - RFC 9649 / Google WebP Container Specification:
 *       RIFF/WEBP file header, chunk framing with even-byte padding,
 *       VP8X extended header (feature flags, reserved bits, 24-bit canvas
 *       width-1 / height-1, pixel count overflow check),
 *       ALPH header (reserved, preprocessing, filtering, compression),
 *       ANIM header (BGRA background color, 16-bit loop count),
 *       ANMF frame header and sub-chunk table walker (even pixel offsets,
 *       dimensions, 24-bit duration ms, blending/disposal flags, nested
 *       ALPH/VP8 /VP8L sub-chunks), ICCP/EXIF/XMP chunk discovery, and
 *       full container flag/dimension consistency validation.
 *   - RFC 6386 Section 9.1 (VP8 keyframe uncompressed data chunk):
 *       3-byte frame tag (keyframe bit, version, show_frame, partition 0 size),
 *       3-byte start code 0x9D 0x01 0x2A, 14-bit width/height & 2-bit scales.
 *   - RFC 9649 Section 3 / WebP Lossless Bitstream Specification (VP8L):
 *       1-byte signature 0x2F, 14-bit width-1/height-1, 1-bit alpha hint,
 *       3-bit version (must be 0).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only. No memcpy/memset imports.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint64_t QWORD;

/* ---- Status / error codes ---- */

#define WEBP_OK                   0
#define WEBP_ERR_INVALID         -1
#define WEBP_ERR_BUFFER_SMALL    -2
#define WEBP_ERR_BAD_RIFF        -3
#define WEBP_ERR_BAD_WEBP        -4
#define WEBP_ERR_TRUNCATED       -5
#define WEBP_ERR_BAD_SIZE        -6
#define WEBP_ERR_BAD_PADDING     -7
#define WEBP_ERR_OVERFLOW        -8
#define WEBP_ERR_POOL_FULL       -9
#define WEBP_ERR_NOT_FOUND      -10
#define WEBP_ERR_NOT_PARSED     -11
#define WEBP_ERR_BAD_VP8X       -12
#define WEBP_ERR_BAD_RESERVED   -13
#define WEBP_ERR_BAD_VP8        -14
#define WEBP_ERR_BAD_VP8L       -15
#define WEBP_ERR_BAD_ALPH       -16
#define WEBP_ERR_BAD_ANIM       -17
#define WEBP_ERR_BAD_ANMF       -18
#define WEBP_ERR_FLAG_MISMATCH  -19
#define WEBP_ERR_DIM_MISMATCH   -20
#define WEBP_ERR_UNSUPPORTED    -21

/* ---- FourCC constants (little-endian) ---- */

#define FOURCC_LE(a, b, c, d) \
    ((DWORD)(BYTE)(a) | ((DWORD)(BYTE)(b) << 8) | \
     ((DWORD)(BYTE)(c) << 16) | ((DWORD)(BYTE)(d) << 24))

#define WEBP_FOURCC_RIFF FOURCC_LE('R', 'I', 'F', 'F')
#define WEBP_FOURCC_WEBP FOURCC_LE('W', 'E', 'B', 'P')
#define WEBP_FOURCC_VP8X FOURCC_LE('V', 'P', '8', 'X')
#define WEBP_FOURCC_VP8  FOURCC_LE('V', 'P', '8', ' ')
#define WEBP_FOURCC_VP8L FOURCC_LE('V', 'P', '8', 'L')
#define WEBP_FOURCC_ALPH FOURCC_LE('A', 'L', 'P', 'H')
#define WEBP_FOURCC_ANIM FOURCC_LE('A', 'N', 'I', 'M')
#define WEBP_FOURCC_ANMF FOURCC_LE('A', 'N', 'M', 'F')
#define WEBP_FOURCC_ICCP FOURCC_LE('I', 'C', 'C', 'P')
#define WEBP_FOURCC_EXIF FOURCC_LE('E', 'X', 'I', 'F')
#define WEBP_FOURCC_XMP  FOURCC_LE('X', 'M', 'P', ' ')

/* ---- Header sizes & magic constants ---- */

#define WEBP_RIFF_HEADER_LEN   12u
#define WEBP_CHUNK_HEADER_LEN   8u
#define WEBP_VP8X_LEN          10u
#define WEBP_VP8_MIN_LEN       10u
#define WEBP_VP8L_MIN_LEN       5u
#define WEBP_ALPH_MIN_LEN       1u
#define WEBP_ANIM_LEN           6u
#define WEBP_ANMF_HEADER_LEN   16u

#define WEBP_VP8_START_0     0x9Du
#define WEBP_VP8_START_1     0x01u
#define WEBP_VP8_START_2     0x2Au
#define WEBP_VP8L_SIGNATURE  0x2Fu

/* ---- VP8X feature flags (RFC 9649 Section 2.7.1) ---- */

#define WEBP_VP8X_FLAG_ICCP     0x00000020u
#define WEBP_VP8X_FLAG_ALPH     0x00000010u
#define WEBP_VP8X_FLAG_EXIF     0x00000008u
#define WEBP_VP8X_FLAG_XMP      0x00000004u
#define WEBP_VP8X_FLAG_ANIM     0x00000002u
#define WEBP_VP8X_FLAG_RSV_MASK 0xFFFFFFC1u

/* ---- Container format classification ---- */

#define WEBP_FMT_UNKNOWN          0u
#define WEBP_FMT_SIMPLE_LOSSY     1u
#define WEBP_FMT_SIMPLE_LOSSLESS  2u
#define WEBP_FMT_EXTENDED         3u

/* ---- Validation warning bitmask ---- */

#define WEBP_WARN_NONE              0x00000000u
#define WEBP_WARN_NONZERO_PAD       0x00000001u
#define WEBP_WARN_TRAILING_BYTES    0x00000002u
#define WEBP_WARN_DUP_VP8X          0x00000004u
#define WEBP_WARN_DUP_ANIM          0x00000008u
#define WEBP_WARN_DUP_ICCP          0x00000010u
#define WEBP_WARN_DUP_EXIF          0x00000020u
#define WEBP_WARN_DUP_XMP           0x00000040u
#define WEBP_WARN_DUP_ALPH          0x00000080u
#define WEBP_WARN_DUP_IMAGE         0x00000100u
#define WEBP_WARN_PART0_TRUNCATED   0x00000200u
#define WEBP_WARN_ANMF_SUB_UNKNOWN  0x00000400u
#define WEBP_WARN_ANMF_OUT_OF_BOUNDS 0x00000800u
#define WEBP_WARN_FLAG_NO_CHUNK     0x00001000u
#define WEBP_WARN_CHUNK_NO_FLAG     0x00002000u
#define WEBP_WARN_DIM_MISMATCH      0x00004000u

/* ---- ALPH constants ---- */

#define WEBP_ALPH_PREPROC_NONE      0u
#define WEBP_ALPH_PREPROC_LEVEL     1u
#define WEBP_ALPH_FILTER_NONE       0u
#define WEBP_ALPH_FILTER_HORIZONTAL 1u
#define WEBP_ALPH_FILTER_VERTICAL   2u
#define WEBP_ALPH_FILTER_GRADIENT   3u
#define WEBP_ALPH_COMP_NONE         0u
#define WEBP_ALPH_COMP_LOSSLESS     1u

/* ---- Limits & static pools ---- */

#define WEBP_IN_BUF_CAP    131072u
#define WEBP_MAX_CHUNKS       128u
#define WEBP_MAX_FRAMES        64u
#define WEBP_MAX_CANVAS_DIM  0x1000000u /* 24-bit max + 1 = 16777216 */

static BYTE g_in_buf[WEBP_IN_BUF_CAP];

/* ---- Data structures ---- */

typedef struct {
    DWORD fourcc;
    DWORD chunk_offset;    /* Offset of 4-byte FourCC from start of buffer */
    DWORD payload_offset;  /* Offset of payload start */
    DWORD size;            /* Unpadded payload size */
    BYTE  has_pad;         /* 1 if odd payload size requires 1 pad byte */
    BYTE  pad_byte;        /* Value of pad byte (SHOULD be 0) */
    WORD  reserved;
} WebpChunkEntry;

typedef struct {
    BYTE  present;
    BYTE  valid;
    WORD  reserved_pad;
    DWORD flags;
    DWORD canvas_width;
    DWORD canvas_height;
    DWORD chunk_offset;
} WebpVp8xInfo;

typedef struct {
    BYTE  present;
    BYTE  valid;
    BYTE  key_frame;       /* 1 if keyframe (frame_tag bit 0 == 0) */
    BYTE  version;         /* 0..3 profile */
    BYTE  show_frame;      /* 0 or 1 */
    BYTE  h_scale;         /* 0..3 */
    BYTE  v_scale;         /* 0..3 */
    BYTE  reserved;
    DWORD first_part_size; /* Partition 0 length in bytes */
    DWORD width;           /* 14-bit width */
    DWORD height;          /* 14-bit height */
    DWORD payload_offset;
    DWORD payload_size;
} WebpVp8Info;

typedef struct {
    BYTE  present;
    BYTE  valid;
    BYTE  alpha_is_used;   /* 1-bit hint */
    BYTE  version;         /* Must be 0 */
    DWORD width;           /* 1..16384 */
    DWORD height;          /* 1..16384 */
    DWORD payload_offset;
    DWORD payload_size;
} WebpVp8lInfo;

typedef struct {
    BYTE  present;
    BYTE  valid;
    BYTE  reserved_bits;   /* Bits 6..7 (must be 0) */
    BYTE  preprocessing;   /* 0=none, 1=level reduction */
    BYTE  filtering;       /* 0=none, 1=horiz, 2=vert, 3=gradient */
    BYTE  compression;     /* 0=none, 1=lossless */
    WORD  pad;
    DWORD payload_offset;  /* Start of ALPH chunk payload (header byte at +0) */
    DWORD data_offset;     /* Start of alpha bitstream (payload_offset + 1) */
    DWORD data_size;       /* payload_size - 1 */
} WebpAlphInfo;

typedef struct {
    BYTE  present;
    BYTE  valid;
    WORD  loop_count;      /* 0 = infinite */
    DWORD background_bgra; /* LE uint32: B, G, R, A */
    DWORD chunk_offset;
} WebpAnimInfo;

typedef struct {
    DWORD chunk_offset;
    DWORD payload_offset;
    DWORD payload_size;
    DWORD frame_x;         /* Even pixel offset (field * 2) */
    DWORD frame_y;         /* Even pixel offset (field * 2) */
    DWORD frame_width;     /* 1..16777216 */
    DWORD frame_height;    /* 1..16777216 */
    DWORD duration_ms;     /* 24-bit milliseconds */
    BYTE  blending;        /* 0=alpha blend, 1=do not blend */
    BYTE  disposal;        /* 0=do not dispose, 1=dispose to background */
    BYTE  reserved_bits;   /* Bits 2..7 (must be 0) */
    BYTE  valid;
    BYTE  has_alph;
    BYTE  has_vp8;
    BYTE  has_vp8l;
    BYTE  sub_chunk_count;
    DWORD alph_offset;
    DWORD alph_size;
    DWORD img_offset;      /* Offset of VP8 or VP8L payload */
    DWORD img_size;        /* Size of VP8 or VP8L payload */
    DWORD img_fourcc;      /* WEBP_FOURCC_VP8 or WEBP_FOURCC_VP8L */
    WebpAlphInfo alph;
    WebpVp8Info  vp8;
    WebpVp8lInfo vp8l;
} WebpFrameEntry;

typedef struct {
    BYTE           parsed;
    BYTE           format;
    BYTE           has_iccp;
    BYTE           has_exif;
    BYTE           has_xmp;
    BYTE           has_alpha;
    BYTE           has_anim;
    BYTE           pad;
    DWORD          total_buf_size;
    DWORD          riff_file_size;  /* Value stored at bytes 4..7 */
    DWORD          riff_end_offset; /* 8 + riff_file_size */
    DWORD          canvas_width;
    DWORD          canvas_height;
    DWORD          warnings;
    DWORD          chunk_count;
    DWORD          frame_count;
    DWORD          iccp_offset;
    DWORD          iccp_size;
    DWORD          exif_offset;
    DWORD          exif_size;
    DWORD          xmp_offset;
    DWORD          xmp_size;
    WebpVp8xInfo   vp8x;
    WebpVp8Info    vp8;
    WebpVp8lInfo   vp8l;
    WebpAlphInfo   alph;
    WebpAnimInfo   anim;
    WebpChunkEntry chunks[WEBP_MAX_CHUNKS];
    WebpFrameEntry frames[WEBP_MAX_FRAMES];
} WebpState;

static WebpState g_state;

/* ---- Internal helpers (no libc imports) ---- */

INTERNAL void zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL WORD read_u16le(const BYTE *p) {
    return (WORD)((DWORD)p[0] | ((DWORD)p[1] << 8));
}

INTERNAL DWORD read_u24le(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8) | ((DWORD)p[2] << 16);
}

INTERNAL DWORD read_u32le(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24);
}

INTERNAL void write_u16le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_u24le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
}

INTERNAL void write_u32le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL int parse_vp8x_internal(const BYTE *data, DWORD size, WebpVp8xInfo *out) {
    DWORD flags;
    DWORD w_m1;
    DWORD h_m1;
    DWORD w;
    DWORD h;
    QWORD pixels;

    if (!data || !out) {
        return WEBP_ERR_INVALID;
    }
    zero_bytes((BYTE *)out, (DWORD)sizeof(*out));
    out->present = 1u;

    if (size != WEBP_VP8X_LEN) {
        return WEBP_ERR_BAD_VP8X;
    }

    flags = read_u32le(data);
    if ((flags & WEBP_VP8X_FLAG_RSV_MASK) != 0u) {
        out->flags = flags;
        return WEBP_ERR_BAD_RESERVED;
    }

    w_m1 = read_u24le(data + 4u);
    h_m1 = read_u24le(data + 7u);
    w = w_m1 + 1u;
    h = h_m1 + 1u;

    pixels = (QWORD)w * (QWORD)h;
    if (pixels > 0xFFFFFFFFULL) {
        return WEBP_ERR_OVERFLOW;
    }

    out->flags = flags;
    out->canvas_width = w;
    out->canvas_height = h;
    out->valid = 1u;
    return WEBP_OK;
}

INTERNAL int parse_vp8_internal(const BYTE *data, DWORD size, DWORD payload_offset,
                                WebpVp8Info *out, DWORD *warnings) {
    DWORD tag;
    DWORD key_bit;
    DWORD raw_w;
    DWORD raw_h;

    if (!data || !out) {
        return WEBP_ERR_INVALID;
    }
    zero_bytes((BYTE *)out, (DWORD)sizeof(*out));
    out->present = 1u;
    out->payload_offset = payload_offset;
    out->payload_size = size;

    if (size < WEBP_VP8_MIN_LEN) {
        return WEBP_ERR_TRUNCATED;
    }

    tag = read_u24le(data);
    key_bit = tag & 1u;
    out->key_frame = (BYTE)(key_bit == 0u ? 1u : 0u);
    out->version = (BYTE)((tag >> 1) & 7u);
    out->show_frame = (BYTE)((tag >> 4) & 1u);
    out->first_part_size = (tag >> 5) & 0x7FFFFu;

    /* WebP lossy bitstream requires keyframe (bit 0 == 0). */
    if (key_bit != 0u) {
        return WEBP_ERR_BAD_VP8;
    }

    /* RFC 6386 Section 9.1 start code: 0x9D 0x01 0x2A */
    if (data[3] != WEBP_VP8_START_0 ||
        data[4] != WEBP_VP8_START_1 ||
        data[5] != WEBP_VP8_START_2) {
        return WEBP_ERR_BAD_VP8;
    }

    raw_w = (DWORD)read_u16le(data + 6u);
    raw_h = (DWORD)read_u16le(data + 8u);

    out->width = raw_w & 0x3FFFu;
    out->h_scale = (BYTE)((raw_w >> 14) & 3u);
    out->height = raw_h & 0x3FFFu;
    out->v_scale = (BYTE)((raw_h >> 14) & 3u);

    if (out->width == 0u || out->height == 0u) {
        return WEBP_ERR_BAD_VP8;
    }

    if (out->first_part_size > size - WEBP_VP8_MIN_LEN) {
        if (warnings) {
            *warnings |= WEBP_WARN_PART0_TRUNCATED;
        }
    }

    out->valid = 1u;
    return WEBP_OK;
}

INTERNAL int parse_vp8l_internal(const BYTE *data, DWORD size, DWORD payload_offset,
                                 WebpVp8lInfo *out) {
    DWORD bits;

    if (!data || !out) {
        return WEBP_ERR_INVALID;
    }
    zero_bytes((BYTE *)out, (DWORD)sizeof(*out));
    out->present = 1u;
    out->payload_offset = payload_offset;
    out->payload_size = size;

    if (size < WEBP_VP8L_MIN_LEN) {
        return WEBP_ERR_TRUNCATED;
    }

    if (data[0] != WEBP_VP8L_SIGNATURE) {
        return WEBP_ERR_BAD_VP8L;
    }

    bits = read_u32le(data + 1u);
    out->width = (bits & 0x3FFFu) + 1u;
    out->height = ((bits >> 14) & 0x3FFFu) + 1u;
    out->alpha_is_used = (BYTE)((bits >> 28) & 1u);
    out->version = (BYTE)((bits >> 29) & 7u);

    if (out->version != 0u) {
        return WEBP_ERR_BAD_VP8L;
    }

    out->valid = 1u;
    return WEBP_OK;
}

INTERNAL int parse_alph_internal(const BYTE *data, DWORD size, DWORD payload_offset,
                                 WebpAlphInfo *out) {
    BYTE hdr;

    if (!data || !out) {
        return WEBP_ERR_INVALID;
    }
    zero_bytes((BYTE *)out, (DWORD)sizeof(*out));
    out->present = 1u;
    out->payload_offset = payload_offset;

    if (size < WEBP_ALPH_MIN_LEN) {
        return WEBP_ERR_TRUNCATED;
    }

    hdr = data[0];
    out->reserved_bits = (BYTE)((hdr >> 6) & 3u);
    out->preprocessing = (BYTE)((hdr >> 4) & 3u);
    out->filtering = (BYTE)((hdr >> 2) & 3u);
    out->compression = (BYTE)(hdr & 3u);
    out->data_offset = payload_offset + 1u;
    out->data_size = size - 1u;

    if (out->reserved_bits != 0u) {
        return WEBP_ERR_BAD_RESERVED;
    }
    if (out->preprocessing > WEBP_ALPH_PREPROC_LEVEL) {
        return WEBP_ERR_BAD_ALPH;
    }
    if (out->compression > WEBP_ALPH_COMP_LOSSLESS) {
        return WEBP_ERR_BAD_ALPH;
    }

    out->valid = 1u;
    return WEBP_OK;
}

INTERNAL int parse_anim_internal(const BYTE *data, DWORD size, DWORD chunk_offset,
                                 WebpAnimInfo *out) {
    if (!data || !out) {
        return WEBP_ERR_INVALID;
    }
    zero_bytes((BYTE *)out, (DWORD)sizeof(*out));
    out->present = 1u;
    out->chunk_offset = chunk_offset;

    if (size != WEBP_ANIM_LEN) {
        return WEBP_ERR_BAD_ANIM;
    }

    out->background_bgra = read_u32le(data);
    out->loop_count = read_u16le(data + 4u);
    out->valid = 1u;
    return WEBP_OK;
}

INTERNAL int parse_anmf_internal(const BYTE *buf, DWORD chunk_offset,
                                 DWORD payload_offset, DWORD payload_size,
                                 WebpFrameEntry *out, DWORD *warnings) {
    const BYTE *data;
    BYTE flags;
    DWORD pos;
    DWORD sub_fourcc;
    DWORD sub_size;
    DWORD sub_padded;
    DWORD sub_payload_off;
    int rc;

    if (!buf || !out) {
        return WEBP_ERR_INVALID;
    }
    zero_bytes((BYTE *)out, (DWORD)sizeof(*out));
    out->chunk_offset = chunk_offset;
    out->payload_offset = payload_offset;
    out->payload_size = payload_size;

    if (payload_size < WEBP_ANMF_HEADER_LEN) {
        return WEBP_ERR_TRUNCATED;
    }

    data = buf + payload_offset;
    out->frame_x = read_u24le(data + 0u) * 2u;
    out->frame_y = read_u24le(data + 3u) * 2u;
    out->frame_width = read_u24le(data + 6u) + 1u;
    out->frame_height = read_u24le(data + 9u) + 1u;
    out->duration_ms = read_u24le(data + 12u);

    flags = data[15];
    out->reserved_bits = (BYTE)((flags >> 2) & 0x3Fu);
    out->blending = (BYTE)((flags >> 1) & 1u);
    out->disposal = (BYTE)(flags & 1u);

    if (out->reserved_bits != 0u) {
        return WEBP_ERR_BAD_RESERVED;
    }

    /* Walk nested sub-chunks starting at payload offset 16. */
    pos = WEBP_ANMF_HEADER_LEN;
    while (pos < payload_size) {
        if (payload_size - pos < WEBP_CHUNK_HEADER_LEN) {
            return WEBP_ERR_TRUNCATED;
        }
        sub_fourcc = read_u32le(data + pos);
        sub_size = read_u32le(data + pos + 4u);
        pos += WEBP_CHUNK_HEADER_LEN;

        if (sub_size > payload_size - pos) {
            return WEBP_ERR_TRUNCATED;
        }

        sub_padded = sub_size;
        if ((sub_size & 1u) != 0u) {
            if (sub_size == 0xFFFFFFFFu || sub_size + 1u > payload_size - pos) {
                return WEBP_ERR_BAD_PADDING;
            }
            if (data[pos + sub_size] != 0u && warnings) {
                *warnings |= WEBP_WARN_NONZERO_PAD;
            }
            sub_padded = sub_size + 1u;
        }

        sub_payload_off = payload_offset + pos;
        if (out->sub_chunk_count < 255u) {
            out->sub_chunk_count++;
        }

        if (sub_fourcc == WEBP_FOURCC_ALPH) {
            if (out->has_alph) {
                if (warnings) {
                    *warnings |= WEBP_WARN_DUP_ALPH;
                }
            } else {
                rc = parse_alph_internal(data + pos, sub_size, sub_payload_off, &out->alph);
                if (rc != WEBP_OK) {
                    return rc;
                }
                out->has_alph = 1u;
                out->alph_offset = sub_payload_off;
                out->alph_size = sub_size;
            }
        } else if (sub_fourcc == WEBP_FOURCC_VP8) {
            if (out->has_vp8 || out->has_vp8l) {
                return WEBP_ERR_BAD_ANMF;
            }
            rc = parse_vp8_internal(data + pos, sub_size, sub_payload_off,
                                    &out->vp8, warnings);
            if (rc != WEBP_OK) {
                return rc;
            }
            out->has_vp8 = 1u;
            out->img_offset = sub_payload_off;
            out->img_size = sub_size;
            out->img_fourcc = WEBP_FOURCC_VP8;
        } else if (sub_fourcc == WEBP_FOURCC_VP8L) {
            if (out->has_vp8 || out->has_vp8l) {
                return WEBP_ERR_BAD_ANMF;
            }
            rc = parse_vp8l_internal(data + pos, sub_size, sub_payload_off, &out->vp8l);
            if (rc != WEBP_OK) {
                return rc;
            }
            out->has_vp8l = 1u;
            out->img_offset = sub_payload_off;
            out->img_size = sub_size;
            out->img_fourcc = WEBP_FOURCC_VP8L;
        } else {
            if (warnings) {
                *warnings |= WEBP_WARN_ANMF_SUB_UNKNOWN;
            }
        }

        pos += sub_padded;
    }

    if (!out->has_vp8 && !out->has_vp8l) {
        return WEBP_ERR_BAD_ANMF;
    }

    out->valid = 1u;
    return WEBP_OK;
}

INTERNAL int parse_container_internal(const BYTE *buf, DWORD len) {
    DWORD riff_sig;
    DWORD riff_size;
    DWORD webp_sig;
    DWORD riff_end;
    DWORD pos;
    DWORD i;
    int rc;

    zero_bytes((BYTE *)&g_state, (DWORD)sizeof(g_state));

    if (!buf) {
        return WEBP_ERR_INVALID;
    }
    if (len < WEBP_RIFF_HEADER_LEN) {
        return WEBP_ERR_BUFFER_SMALL;
    }

    riff_sig = read_u32le(buf + 0u);
    riff_size = read_u32le(buf + 4u);
    webp_sig = read_u32le(buf + 8u);

    if (riff_sig != WEBP_FOURCC_RIFF) {
        return WEBP_ERR_BAD_RIFF;
    }
    if (webp_sig != WEBP_FOURCC_WEBP) {
        return WEBP_ERR_BAD_WEBP;
    }
    if (riff_size < 4u) {
        return WEBP_ERR_BAD_SIZE;
    }
    if (riff_size > 0xFFFFFFFFu - 8u) {
        return WEBP_ERR_OVERFLOW;
    }

    riff_end = riff_size + 8u;
    if (riff_end > len) {
        return WEBP_ERR_TRUNCATED;
    }
    if (riff_end < len) {
        g_state.warnings |= WEBP_WARN_TRAILING_BYTES;
    }

    g_state.total_buf_size = len;
    g_state.riff_file_size = riff_size;
    g_state.riff_end_offset = riff_end;

    /* Walk top-level chunks with even-byte padding. */
    pos = WEBP_RIFF_HEADER_LEN;
    while (pos < riff_end) {
        DWORD fourcc;
        DWORD size;
        DWORD payload_off;
        DWORD padded;
        WebpChunkEntry *ce;

        if (riff_end - pos < WEBP_CHUNK_HEADER_LEN) {
            return WEBP_ERR_TRUNCATED;
        }
        if (g_state.chunk_count >= WEBP_MAX_CHUNKS) {
            return WEBP_ERR_POOL_FULL;
        }

        fourcc = read_u32le(buf + pos);
        size = read_u32le(buf + pos + 4u);
        payload_off = pos + WEBP_CHUNK_HEADER_LEN;

        if (size > riff_end - payload_off) {
            return WEBP_ERR_TRUNCATED;
        }

        ce = &g_state.chunks[g_state.chunk_count];
        ce->fourcc = fourcc;
        ce->chunk_offset = pos;
        ce->payload_offset = payload_off;
        ce->size = size;
        ce->has_pad = 0u;
        ce->pad_byte = 0u;
        ce->reserved = 0u;

        padded = size;
        if ((size & 1u) != 0u) {
            if (size == 0xFFFFFFFFu || size + 1u > riff_end - payload_off) {
                return WEBP_ERR_BAD_PADDING;
            }
            ce->has_pad = 1u;
            ce->pad_byte = buf[payload_off + size];
            if (ce->pad_byte != 0u) {
                g_state.warnings |= WEBP_WARN_NONZERO_PAD;
            }
            padded = size + 1u;
        }

        g_state.chunk_count++;
        pos = payload_off + padded;
    }

    if (g_state.chunk_count == 0u) {
        return WEBP_ERR_BAD_SIZE;
    }

    /* Classify container format by the first chunk. */
    if (g_state.chunks[0].fourcc == WEBP_FOURCC_VP8X) {
        g_state.format = WEBP_FMT_EXTENDED;
    } else if (g_state.chunks[0].fourcc == WEBP_FOURCC_VP8) {
        g_state.format = WEBP_FMT_SIMPLE_LOSSY;
    } else if (g_state.chunks[0].fourcc == WEBP_FOURCC_VP8L) {
        g_state.format = WEBP_FMT_SIMPLE_LOSSLESS;
    } else {
        g_state.format = WEBP_FMT_UNKNOWN;
        return WEBP_ERR_UNSUPPORTED;
    }

    /* Parse known chunks in order. */
    for (i = 0u; i < g_state.chunk_count; i++) {
        const WebpChunkEntry *ce = &g_state.chunks[i];
        const BYTE *p = buf + ce->payload_offset;

        if (ce->fourcc == WEBP_FOURCC_VP8X) {
            if (i != 0u || g_state.vp8x.present) {
                g_state.warnings |= WEBP_WARN_DUP_VP8X;
                continue;
            }
            rc = parse_vp8x_internal(p, ce->size, &g_state.vp8x);
            g_state.vp8x.chunk_offset = ce->chunk_offset;
            if (rc != WEBP_OK) {
                return rc;
            }
            g_state.canvas_width = g_state.vp8x.canvas_width;
            g_state.canvas_height = g_state.vp8x.canvas_height;
            g_state.has_iccp = (BYTE)((g_state.vp8x.flags & WEBP_VP8X_FLAG_ICCP) ? 1u : 0u);
            g_state.has_alpha = (BYTE)((g_state.vp8x.flags & WEBP_VP8X_FLAG_ALPH) ? 1u : 0u);
            g_state.has_exif = (BYTE)((g_state.vp8x.flags & WEBP_VP8X_FLAG_EXIF) ? 1u : 0u);
            g_state.has_xmp = (BYTE)((g_state.vp8x.flags & WEBP_VP8X_FLAG_XMP) ? 1u : 0u);
            g_state.has_anim = (BYTE)((g_state.vp8x.flags & WEBP_VP8X_FLAG_ANIM) ? 1u : 0u);
        } else if (ce->fourcc == WEBP_FOURCC_VP8) {
            if (g_state.vp8.present || g_state.vp8l.present) {
                g_state.warnings |= WEBP_WARN_DUP_IMAGE;
                continue;
            }
            rc = parse_vp8_internal(p, ce->size, ce->payload_offset,
                                    &g_state.vp8, &g_state.warnings);
            if (rc != WEBP_OK) {
                return rc;
            }
            if (g_state.canvas_width == 0u) {
                g_state.canvas_width = g_state.vp8.width;
                g_state.canvas_height = g_state.vp8.height;
            }
        } else if (ce->fourcc == WEBP_FOURCC_VP8L) {
            if (g_state.vp8.present || g_state.vp8l.present) {
                g_state.warnings |= WEBP_WARN_DUP_IMAGE;
                continue;
            }
            rc = parse_vp8l_internal(p, ce->size, ce->payload_offset, &g_state.vp8l);
            if (rc != WEBP_OK) {
                return rc;
            }
            if (g_state.canvas_width == 0u) {
                g_state.canvas_width = g_state.vp8l.width;
                g_state.canvas_height = g_state.vp8l.height;
            }
            if (g_state.vp8l.alpha_is_used) {
                g_state.has_alpha = 1u;
            }
        } else if (ce->fourcc == WEBP_FOURCC_ALPH) {
            if (g_state.alph.present) {
                g_state.warnings |= WEBP_WARN_DUP_ALPH;
                continue;
            }
            rc = parse_alph_internal(p, ce->size, ce->payload_offset, &g_state.alph);
            if (rc != WEBP_OK) {
                return rc;
            }
            g_state.has_alpha = 1u;
        } else if (ce->fourcc == WEBP_FOURCC_ANIM) {
            if (g_state.anim.present) {
                g_state.warnings |= WEBP_WARN_DUP_ANIM;
                continue;
            }
            rc = parse_anim_internal(p, ce->size, ce->chunk_offset, &g_state.anim);
            if (rc != WEBP_OK) {
                return rc;
            }
        } else if (ce->fourcc == WEBP_FOURCC_ANMF) {
            if (g_state.frame_count >= WEBP_MAX_FRAMES) {
                return WEBP_ERR_POOL_FULL;
            }
            rc = parse_anmf_internal(buf, ce->chunk_offset, ce->payload_offset,
                                     ce->size, &g_state.frames[g_state.frame_count],
                                     &g_state.warnings);
            if (rc != WEBP_OK) {
                return rc;
            }
            if (g_state.frames[g_state.frame_count].has_alph ||
                (g_state.frames[g_state.frame_count].has_vp8l &&
                 g_state.frames[g_state.frame_count].vp8l.alpha_is_used)) {
                g_state.has_alpha = 1u;
            }
            g_state.frame_count++;
        } else if (ce->fourcc == WEBP_FOURCC_ICCP) {
            if (g_state.iccp_size != 0u || g_state.iccp_offset != 0u) {
                g_state.warnings |= WEBP_WARN_DUP_ICCP;
            } else {
                g_state.iccp_offset = ce->payload_offset;
                g_state.iccp_size = ce->size;
            }
        } else if (ce->fourcc == WEBP_FOURCC_EXIF) {
            if (g_state.exif_size != 0u || g_state.exif_offset != 0u) {
                g_state.warnings |= WEBP_WARN_DUP_EXIF;
            } else {
                g_state.exif_offset = ce->payload_offset;
                g_state.exif_size = ce->size;
            }
        } else if (ce->fourcc == WEBP_FOURCC_XMP) {
            if (g_state.xmp_size != 0u || g_state.xmp_offset != 0u) {
                g_state.warnings |= WEBP_WARN_DUP_XMP;
            } else {
                g_state.xmp_offset = ce->payload_offset;
                g_state.xmp_size = ce->size;
            }
        }
    }

    /* Validate container-level consistency rules. */
    if (g_state.format == WEBP_FMT_EXTENDED) {
        DWORD f = g_state.vp8x.flags;
        BYTE iccp_present = (BYTE)(g_state.iccp_offset != 0u ? 1u : 0u);
        BYTE exif_present = (BYTE)(g_state.exif_offset != 0u ? 1u : 0u);
        BYTE xmp_present = (BYTE)(g_state.xmp_offset != 0u ? 1u : 0u);

        if (((f & WEBP_VP8X_FLAG_ICCP) != 0u) != (iccp_present != 0u)) {
            g_state.warnings |= (iccp_present ? WEBP_WARN_CHUNK_NO_FLAG : WEBP_WARN_FLAG_NO_CHUNK);
        }
        if (((f & WEBP_VP8X_FLAG_EXIF) != 0u) != (exif_present != 0u)) {
            g_state.warnings |= (exif_present ? WEBP_WARN_CHUNK_NO_FLAG : WEBP_WARN_FLAG_NO_CHUNK);
        }
        if (((f & WEBP_VP8X_FLAG_XMP) != 0u) != (xmp_present != 0u)) {
            g_state.warnings |= (xmp_present ? WEBP_WARN_CHUNK_NO_FLAG : WEBP_WARN_FLAG_NO_CHUNK);
        }

        if ((f & WEBP_VP8X_FLAG_ANIM) != 0u) {
            if (!g_state.anim.present || g_state.frame_count == 0u) {
                g_state.warnings |= WEBP_WARN_FLAG_NO_CHUNK;
                return WEBP_ERR_FLAG_MISMATCH;
            }
            if (g_state.vp8.present || g_state.vp8l.present || g_state.alph.present) {
                return WEBP_ERR_FLAG_MISMATCH;
            }
            for (i = 0u; i < g_state.frame_count; i++) {
                const WebpFrameEntry *fr = &g_state.frames[i];
                if ((QWORD)fr->frame_x + (QWORD)fr->frame_width > (QWORD)g_state.canvas_width ||
                    (QWORD)fr->frame_y + (QWORD)fr->frame_height > (QWORD)g_state.canvas_height) {
                    g_state.warnings |= WEBP_WARN_ANMF_OUT_OF_BOUNDS;
                }
            }
        } else {
            if (g_state.anim.present || g_state.frame_count != 0u) {
                g_state.warnings |= WEBP_WARN_CHUNK_NO_FLAG;
                return WEBP_ERR_FLAG_MISMATCH;
            }
            if (!g_state.vp8.present && !g_state.vp8l.present) {
                return WEBP_ERR_NOT_FOUND;
            }
            if (g_state.vp8.present) {
                if (g_state.vp8.width != g_state.canvas_width ||
                    g_state.vp8.height != g_state.canvas_height) {
                    g_state.warnings |= WEBP_WARN_DIM_MISMATCH;
                }
            } else if (g_state.vp8l.present) {
                if (g_state.vp8l.width != g_state.canvas_width ||
                    g_state.vp8l.height != g_state.canvas_height) {
                    g_state.warnings |= WEBP_WARN_DIM_MISMATCH;
                }
            }
        }
    }

    g_state.parsed = 1u;
    return WEBP_OK;
}

/* ---- Exported API ---- */

WASM_EXPORT BYTE *webp_get_input_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD webp_get_input_cap(void) {
    return WEBP_IN_BUF_CAP;
}

WASM_EXPORT void webp_reset(void) {
    zero_bytes((BYTE *)&g_state, (DWORD)sizeof(g_state));
}

WASM_EXPORT int webp_parse_input(DWORD len) {
    if (len > WEBP_IN_BUF_CAP) {
        return WEBP_ERR_BUFFER_SMALL;
    }
    return parse_container_internal(g_in_buf, len);
}

WASM_EXPORT int webp_parse(const BYTE *buf, DWORD len) {
    return parse_container_internal(buf, len);
}

WASM_EXPORT int webp_validate_riff_header(const BYTE *buf, DWORD len) {
    DWORD riff_sig;
    DWORD riff_size;
    DWORD webp_sig;

    if (!buf) {
        return WEBP_ERR_INVALID;
    }
    if (len < WEBP_RIFF_HEADER_LEN) {
        return WEBP_ERR_BUFFER_SMALL;
    }
    riff_sig = read_u32le(buf);
    riff_size = read_u32le(buf + 4u);
    webp_sig = read_u32le(buf + 8u);
    if (riff_sig != WEBP_FOURCC_RIFF) {
        return WEBP_ERR_BAD_RIFF;
    }
    if (webp_sig != WEBP_FOURCC_WEBP) {
        return WEBP_ERR_BAD_WEBP;
    }
    if (riff_size < 4u) {
        return WEBP_ERR_BAD_SIZE;
    }
    if (riff_size > 0xFFFFFFFFu - 8u) {
        return WEBP_ERR_OVERFLOW;
    }
    if (riff_size + 8u > len) {
        return WEBP_ERR_TRUNCATED;
    }
    return WEBP_OK;
}

WASM_EXPORT int webp_validate_strict(void) {
    if (!g_state.parsed) {
        return WEBP_ERR_NOT_PARSED;
    }
    if (g_state.warnings & WEBP_WARN_ANMF_OUT_OF_BOUNDS) {
        return WEBP_ERR_DIM_MISMATCH;
    }
    if (g_state.warnings & WEBP_WARN_DIM_MISMATCH) {
        return WEBP_ERR_DIM_MISMATCH;
    }
    if (g_state.warnings & (WEBP_WARN_FLAG_NO_CHUNK | WEBP_WARN_CHUNK_NO_FLAG)) {
        return WEBP_ERR_FLAG_MISMATCH;
    }
    if (g_state.warnings & WEBP_WARN_NONZERO_PAD) {
        return WEBP_ERR_BAD_PADDING;
    }
    if (g_state.warnings & WEBP_WARN_PART0_TRUNCATED) {
        return WEBP_ERR_TRUNCATED;
    }
    return WEBP_OK;
}

/* ---- Standalone chunk header parsers (direct buffer pointers) ---- */

WASM_EXPORT int webp_parse_vp8x(const BYTE *data, DWORD size,
                                DWORD *out_flags, DWORD *out_width, DWORD *out_height) {
    WebpVp8xInfo info;
    int rc = parse_vp8x_internal(data, size, &info);
    if (rc != WEBP_OK) {
        return rc;
    }
    if (out_flags)  *out_flags = info.flags;
    if (out_width)  *out_width = info.canvas_width;
    if (out_height) *out_height = info.canvas_height;
    return WEBP_OK;
}

WASM_EXPORT int webp_parse_vp8_header(const BYTE *data, DWORD size,
                                      DWORD *out_width, DWORD *out_height,
                                      DWORD *out_h_scale, DWORD *out_v_scale,
                                      DWORD *out_version, DWORD *out_show_frame,
                                      DWORD *out_first_part_size) {
    WebpVp8Info info;
    DWORD warns = 0u;
    int rc = parse_vp8_internal(data, size, 0u, &info, &warns);
    if (rc != WEBP_OK) {
        return rc;
    }
    if (out_width)           *out_width = info.width;
    if (out_height)          *out_height = info.height;
    if (out_h_scale)         *out_h_scale = info.h_scale;
    if (out_v_scale)         *out_v_scale = info.v_scale;
    if (out_version)         *out_version = info.version;
    if (out_show_frame)      *out_show_frame = info.show_frame;
    if (out_first_part_size) *out_first_part_size = info.first_part_size;
    return WEBP_OK;
}

WASM_EXPORT int webp_parse_vp8l_header(const BYTE *data, DWORD size,
                                       DWORD *out_width, DWORD *out_height,
                                       DWORD *out_alpha, DWORD *out_version) {
    WebpVp8lInfo info;
    int rc = parse_vp8l_internal(data, size, 0u, &info);
    if (rc != WEBP_OK) {
        return rc;
    }
    if (out_width)   *out_width = info.width;
    if (out_height)  *out_height = info.height;
    if (out_alpha)   *out_alpha = info.alpha_is_used;
    if (out_version) *out_version = info.version;
    return WEBP_OK;
}

WASM_EXPORT int webp_parse_alph_header(const BYTE *data, DWORD size,
                                       DWORD *out_preproc, DWORD *out_filter,
                                       DWORD *out_compression, DWORD *out_data_size) {
    WebpAlphInfo info;
    int rc = parse_alph_internal(data, size, 0u, &info);
    if (rc != WEBP_OK) {
        return rc;
    }
    if (out_preproc)     *out_preproc = info.preprocessing;
    if (out_filter)      *out_filter = info.filtering;
    if (out_compression) *out_compression = info.compression;
    if (out_data_size)   *out_data_size = info.data_size;
    return WEBP_OK;
}

WASM_EXPORT int webp_parse_anim_header(const BYTE *data, DWORD size,
                                       DWORD *out_bg_bgra, DWORD *out_loop_count) {
    WebpAnimInfo info;
    int rc = parse_anim_internal(data, size, 0u, &info);
    if (rc != WEBP_OK) {
        return rc;
    }
    if (out_bg_bgra)    *out_bg_bgra = info.background_bgra;
    if (out_loop_count) *out_loop_count = info.loop_count;
    return WEBP_OK;
}

/* ---- Container state getters ---- */

WASM_EXPORT DWORD webp_get_format(void) {
    return g_state.format;
}

WASM_EXPORT DWORD webp_get_width(void) {
    return g_state.canvas_width;
}

WASM_EXPORT DWORD webp_get_height(void) {
    return g_state.canvas_height;
}

WASM_EXPORT DWORD webp_get_riff_file_size(void) {
    return g_state.riff_file_size;
}

WASM_EXPORT DWORD webp_get_warnings(void) {
    return g_state.warnings;
}

WASM_EXPORT DWORD webp_has_iccp(void) {
    return (g_state.iccp_offset != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD webp_has_exif(void) {
    return (g_state.exif_offset != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD webp_has_xmp(void) {
    return (g_state.xmp_offset != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD webp_has_alpha(void) {
    return g_state.has_alpha ? 1u : 0u;
}

WASM_EXPORT DWORD webp_has_anim(void) {
    return g_state.has_anim ? 1u : 0u;
}

/* ---- VP8X getters ---- */

WASM_EXPORT DWORD webp_vp8x_present(void) {
    return g_state.vp8x.present ? 1u : 0u;
}

WASM_EXPORT DWORD webp_vp8x_get_flags(void) {
    return g_state.vp8x.flags;
}

WASM_EXPORT DWORD webp_vp8x_get_width(void) {
    return g_state.vp8x.canvas_width;
}

WASM_EXPORT DWORD webp_vp8x_get_height(void) {
    return g_state.vp8x.canvas_height;
}

/* ---- VP8 lossy getters ---- */

WASM_EXPORT DWORD webp_vp8_present(void) {
    return g_state.vp8.present ? 1u : 0u;
}

WASM_EXPORT DWORD webp_vp8_get_width(void) {
    return g_state.vp8.width;
}

WASM_EXPORT DWORD webp_vp8_get_height(void) {
    return g_state.vp8.height;
}

WASM_EXPORT DWORD webp_vp8_get_h_scale(void) {
    return g_state.vp8.h_scale;
}

WASM_EXPORT DWORD webp_vp8_get_v_scale(void) {
    return g_state.vp8.v_scale;
}

WASM_EXPORT DWORD webp_vp8_get_version(void) {
    return g_state.vp8.version;
}

WASM_EXPORT DWORD webp_vp8_get_show_frame(void) {
    return g_state.vp8.show_frame;
}

WASM_EXPORT DWORD webp_vp8_get_first_part_size(void) {
    return g_state.vp8.first_part_size;
}

/* ---- VP8L lossless getters ---- */

WASM_EXPORT DWORD webp_vp8l_present(void) {
    return g_state.vp8l.present ? 1u : 0u;
}

WASM_EXPORT DWORD webp_vp8l_get_width(void) {
    return g_state.vp8l.width;
}

WASM_EXPORT DWORD webp_vp8l_get_height(void) {
    return g_state.vp8l.height;
}

WASM_EXPORT DWORD webp_vp8l_get_alpha(void) {
    return g_state.vp8l.alpha_is_used;
}

WASM_EXPORT DWORD webp_vp8l_get_version(void) {
    return g_state.vp8l.version;
}

/* ---- ALPH getters ---- */

WASM_EXPORT DWORD webp_alph_present(void) {
    return g_state.alph.present ? 1u : 0u;
}

WASM_EXPORT DWORD webp_alph_get_preprocessing(void) {
    return g_state.alph.preprocessing;
}

WASM_EXPORT DWORD webp_alph_get_filtering(void) {
    return g_state.alph.filtering;
}

WASM_EXPORT DWORD webp_alph_get_compression(void) {
    return g_state.alph.compression;
}

WASM_EXPORT DWORD webp_alph_get_data_offset(void) {
    return g_state.alph.data_offset;
}

WASM_EXPORT DWORD webp_alph_get_data_size(void) {
    return g_state.alph.data_size;
}

/* ---- ANIM getters ---- */

WASM_EXPORT DWORD webp_anim_present(void) {
    return g_state.anim.present ? 1u : 0u;
}

WASM_EXPORT DWORD webp_anim_get_bg_color(void) {
    return g_state.anim.background_bgra;
}

WASM_EXPORT DWORD webp_anim_get_loop_count(void) {
    return g_state.anim.loop_count;
}

/* ---- Chunk table getters ---- */

WASM_EXPORT DWORD webp_get_chunk_count(void) {
    return g_state.chunk_count;
}

WASM_EXPORT int webp_get_chunk_info(DWORD index, DWORD *out_fourcc,
                                    DWORD *out_offset, DWORD *out_size,
                                    DWORD *out_pad_byte) {
    const WebpChunkEntry *ce;
    if (!g_state.parsed) {
        return WEBP_ERR_NOT_PARSED;
    }
    if (index >= g_state.chunk_count) {
        return WEBP_ERR_NOT_FOUND;
    }
    ce = &g_state.chunks[index];
    if (out_fourcc)   *out_fourcc = ce->fourcc;
    if (out_offset)   *out_offset = ce->payload_offset;
    if (out_size)     *out_size = ce->size;
    if (out_pad_byte) *out_pad_byte = (DWORD)(ce->has_pad ? ce->pad_byte : 0u);
    return WEBP_OK;
}

WASM_EXPORT int webp_find_chunk(DWORD fourcc, DWORD occurrence,
                                DWORD *out_payload_offset, DWORD *out_size) {
    DWORD i;
    DWORD seen = 0u;
    if (!g_state.parsed) {
        return WEBP_ERR_NOT_PARSED;
    }
    for (i = 0u; i < g_state.chunk_count; i++) {
        if (g_state.chunks[i].fourcc == fourcc) {
            if (seen == occurrence) {
                if (out_payload_offset) *out_payload_offset = g_state.chunks[i].payload_offset;
                if (out_size)           *out_size = g_state.chunks[i].size;
                return WEBP_OK;
            }
            seen++;
        }
    }
    return WEBP_ERR_NOT_FOUND;
}

WASM_EXPORT DWORD webp_get_chunk_fourcc(DWORD index) {
    if (index >= g_state.chunk_count) return 0u;
    return g_state.chunks[index].fourcc;
}

WASM_EXPORT DWORD webp_get_chunk_offset(DWORD index) {
    if (index >= g_state.chunk_count) return 0u;
    return g_state.chunks[index].payload_offset;
}

WASM_EXPORT DWORD webp_get_chunk_size(DWORD index) {
    if (index >= g_state.chunk_count) return 0u;
    return g_state.chunks[index].size;
}

/* ---- ANMF frame table getters ---- */

WASM_EXPORT DWORD webp_get_frame_count(void) {
    return g_state.frame_count;
}

WASM_EXPORT int webp_get_frame_info(DWORD index,
                                    DWORD *out_x, DWORD *out_y,
                                    DWORD *out_w, DWORD *out_h,
                                    DWORD *out_duration_ms,
                                    DWORD *out_blending,
                                    DWORD *out_disposal,
                                    DWORD *out_has_alph,
                                    DWORD *out_img_fourcc) {
    const WebpFrameEntry *fr;
    if (!g_state.parsed) {
        return WEBP_ERR_NOT_PARSED;
    }
    if (index >= g_state.frame_count) {
        return WEBP_ERR_NOT_FOUND;
    }
    fr = &g_state.frames[index];
    if (out_x)           *out_x = fr->frame_x;
    if (out_y)           *out_y = fr->frame_y;
    if (out_w)           *out_w = fr->frame_width;
    if (out_h)           *out_h = fr->frame_height;
    if (out_duration_ms) *out_duration_ms = fr->duration_ms;
    if (out_blending)    *out_blending = fr->blending;
    if (out_disposal)    *out_disposal = fr->disposal;
    if (out_has_alph)    *out_has_alph = fr->has_alph;
    if (out_img_fourcc)  *out_img_fourcc = fr->img_fourcc;
    return WEBP_OK;
}

WASM_EXPORT DWORD webp_get_frame_x(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].frame_x;
}

WASM_EXPORT DWORD webp_get_frame_y(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].frame_y;
}

WASM_EXPORT DWORD webp_get_frame_width(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].frame_width;
}

WASM_EXPORT DWORD webp_get_frame_height(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].frame_height;
}

WASM_EXPORT DWORD webp_get_frame_duration(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].duration_ms;
}

WASM_EXPORT DWORD webp_get_frame_flags(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return (DWORD)((g_state.frames[index].blending << 1) |
                   (g_state.frames[index].disposal & 1u));
}

WASM_EXPORT DWORD webp_get_frame_img_fourcc(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].img_fourcc;
}

WASM_EXPORT DWORD webp_get_frame_img_offset(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].img_offset;
}

WASM_EXPORT DWORD webp_get_frame_img_size(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].img_size;
}

WASM_EXPORT DWORD webp_get_frame_has_alph(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].has_alph ? 1u : 0u;
}

WASM_EXPORT DWORD webp_get_frame_alph_offset(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].alph_offset;
}

WASM_EXPORT DWORD webp_get_frame_alph_size(DWORD index) {
    if (index >= g_state.frame_count) return 0u;
    return g_state.frames[index].alph_size;
}

/* ---- Metadata chunk offset/size getters ---- */

WASM_EXPORT DWORD webp_get_iccp_offset(void) { return g_state.iccp_offset; }
WASM_EXPORT DWORD webp_get_iccp_size(void)   { return g_state.iccp_size; }
WASM_EXPORT DWORD webp_get_exif_offset(void) { return g_state.exif_offset; }
WASM_EXPORT DWORD webp_get_exif_size(void)   { return g_state.exif_size; }
WASM_EXPORT DWORD webp_get_xmp_offset(void)  { return g_state.xmp_offset; }
WASM_EXPORT DWORD webp_get_xmp_size(void)    { return g_state.xmp_size; }

/* ---- Minimal VP8X writer helper (BYTE args for JS wasm ABI safety) ---- */

WASM_EXPORT int webp_build_vp8x_chunk(BYTE *dst, DWORD dst_cap,
                                      DWORD flags, DWORD width, DWORD height) {
    QWORD pixels;
    if (!dst) {
        return WEBP_ERR_INVALID;
    }
    if (dst_cap < WEBP_CHUNK_HEADER_LEN + WEBP_VP8X_LEN) {
        return WEBP_ERR_BUFFER_SMALL;
    }
    if ((flags & WEBP_VP8X_FLAG_RSV_MASK) != 0u) {
        return WEBP_ERR_BAD_RESERVED;
    }
    if (width == 0u || height == 0u ||
        width > WEBP_MAX_CANVAS_DIM || height > WEBP_MAX_CANVAS_DIM) {
        return WEBP_ERR_BAD_SIZE;
    }
    pixels = (QWORD)width * (QWORD)height;
    if (pixels > 0xFFFFFFFFULL) {
        return WEBP_ERR_OVERFLOW;
    }
    write_u32le(dst + 0u, WEBP_FOURCC_VP8X);
    write_u32le(dst + 4u, WEBP_VP8X_LEN);
    write_u32le(dst + 8u, flags);
    write_u24le(dst + 12u, width - 1u);
    write_u24le(dst + 15u, height - 1u);
    return (int)(WEBP_CHUNK_HEADER_LEN + WEBP_VP8X_LEN);
}
