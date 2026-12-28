/*
 * Standalone wasm32 ISO/IEC 14496-12 ISO Base Media File Format (ISOBMFF /
 * MP4 / MOV) container box parser.
 *
 * Backing libraries:
 *   - mfplat.dll (Media Foundation platform container framing)
 *   - mp4demux.dll (MP4 / MOV track, codec, and sample table demuxer)
 *
 * Specifications implemented (ISO/IEC 14496-12):
 *   - Box framing: 32-bit size, 64-bit largesize (size == 1),
 *       extend-to-EOF (size == 0), and 16-byte uuid extended type boxes.
 *   - File Type Box (ftyp): major_brand, minor_version, compatible_brands.
 *   - Movie Box (moov) and Movie Header Box (mvhd, v0 and v1):
 *       timescale, duration, rate (16.16), volume (8.8), next_track_id.
 *   - Track Box (trak) and Track Header Box (tkhd, v0 and v1):
 *       track_id, duration, width/height (16.16 fixed-point), layer,
 *       alternate_group, volume, flags.
 *   - Media Box (mdia), Media Header Box (mdhd, v0 and v1), Handler Reference
 *       Box (hdlr): timescale, duration, packed ISO 639-2/T language,
 *       handler_type (vide/soun/subt/etc.), name slice.
 *   - Media Information Box (minf) and Sample Table Box (stbl):
 *       - stsd: codec FourCCs (avc1, avc3, hev1, hvc1, vp09, av01, mp4a,
 *           Opus, ac-3, ec-3, fLaC, wvtt, tx3g, etc.) and visual/audio sample
 *           entry geometry/format fields.
 *       - stts: decoding time-to-sample entries, total sample count, DTS lookup.
 *       - stsc: sample-to-chunk entries and sample-to-chunk mapping.
 *       - stsz: default sample size, sample count, per-sample size lookup.
 *       - stco / co64: 32-bit and 64-bit chunk offset tables.
 *       - Combined sample location lookup (file byte offset, size, DTS,
 *           sample_delta, sample_description_index).
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted (-fno-builtin).
 *   - Unsigned uint8_t / BYTE for 8-bit ABI parameters (no signed char ABI).
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint64_t QWORD;

/* ---- ABI version and status codes ---- */

#define MP4_ABI_VERSION          0x00010000u

#define MP4_OK                   0
#define MP4_ERR_INVALID_ARG      (-1)
#define MP4_ERR_BOUNDS           (-2)
#define MP4_ERR_BAD_SIZE         (-3)
#define MP4_ERR_BAD_VERSION      (-4)
#define MP4_ERR_OVERFLOW         (-5)
#define MP4_ERR_CAPACITY         (-6)
#define MP4_ERR_NOT_FOUND        (-7)
#define MP4_ERR_NO_FTYP          (-8)
#define MP4_ERR_NO_MOOV          (-9)
#define MP4_ERR_NOT_PARSED       (-10)
#define MP4_ERR_BAD_TABLE        (-11)

/* ---- FourCC helpers (big-endian wire order packed into uint32_t) ---- */

#define FOURCC_BE(a, b, c, d) \
    (((DWORD)(BYTE)(a) << 24) | ((DWORD)(BYTE)(b) << 16) | \
     ((DWORD)(BYTE)(c) << 8)  | ((DWORD)(BYTE)(d)))

#define BOX_FTYP FOURCC_BE('f', 't', 'y', 'p')
#define BOX_UUID FOURCC_BE('u', 'u', 'i', 'd')
#define BOX_MOOV FOURCC_BE('m', 'o', 'o', 'v')
#define BOX_MVHD FOURCC_BE('m', 'v', 'h', 'd')
#define BOX_TRAK FOURCC_BE('t', 'r', 'a', 'k')
#define BOX_TKHD FOURCC_BE('t', 'k', 'h', 'd')
#define BOX_MDIA FOURCC_BE('m', 'd', 'i', 'a')
#define BOX_MDHD FOURCC_BE('m', 'd', 'h', 'd')
#define BOX_HDLR FOURCC_BE('h', 'd', 'l', 'r')
#define BOX_MINF FOURCC_BE('m', 'i', 'n', 'f')
#define BOX_STBL FOURCC_BE('s', 't', 'b', 'l')
#define BOX_STSD FOURCC_BE('s', 't', 's', 'd')
#define BOX_STTS FOURCC_BE('s', 't', 't', 's')
#define BOX_STSC FOURCC_BE('s', 't', 's', 'c')
#define BOX_STSZ FOURCC_BE('s', 't', 's', 'z')
#define BOX_STCO FOURCC_BE('s', 't', 'c', 'o')
#define BOX_CO64 FOURCC_BE('c', 'o', '6', '4')
#define BOX_MDAT FOURCC_BE('m', 'd', 'a', 't')
#define BOX_FREE FOURCC_BE('f', 'r', 'e', 'e')
#define BOX_SKIP FOURCC_BE('s', 'k', 'i', 'p')
#define BOX_WIDE FOURCC_BE('w', 'i', 'd', 'e')
#define BOX_META FOURCC_BE('m', 'e', 't', 'a')
#define BOX_EDTS FOURCC_BE('e', 'd', 't', 's')
#define BOX_DINF FOURCC_BE('d', 'i', 'n', 'f')
#define BOX_UDTA FOURCC_BE('u', 'd', 't', 'a')
#define BOX_MVEX FOURCC_BE('m', 'v', 'e', 'x')

/* Handler types */
#define HDLR_VIDE FOURCC_BE('v', 'i', 'd', 'e')
#define HDLR_SOUN FOURCC_BE('s', 'o', 'u', 'n')
#define HDLR_SUBT FOURCC_BE('s', 'u', 'b', 't')
#define HDLR_TEXT FOURCC_BE('t', 'e', 'x', 't')
#define HDLR_SBTL FOURCC_BE('s', 'b', 't', 'l')
#define HDLR_META FOURCC_BE('m', 'e', 't', 'a')

/* Codec FourCCs */
#define CODEC_AVC1 FOURCC_BE('a', 'v', 'c', '1')
#define CODEC_AVC3 FOURCC_BE('a', 'v', 'c', '3')
#define CODEC_HEV1 FOURCC_BE('h', 'e', 'v', '1')
#define CODEC_HVC1 FOURCC_BE('h', 'v', 'c', '1')
#define CODEC_VP09 FOURCC_BE('v', 'p', '0', '9')
#define CODEC_AV01 FOURCC_BE('a', 'v', '0', '1')
#define CODEC_MP4V FOURCC_BE('m', 'p', '4', 'v')
#define CODEC_MP4A FOURCC_BE('m', 'p', '4', 'a')
#define CODEC_OPUS FOURCC_BE('O', 'p', 'u', 's')
#define CODEC_AC3  FOURCC_BE('a', 'c', '-', '3')
#define CODEC_EC3  FOURCC_BE('e', 'c', '-', '3')
#define CODEC_FLAC FOURCC_BE('f', 'L', 'a', 'C')
#define CODEC_WVTT FOURCC_BE('w', 'v', 't', 't')
#define CODEC_TX3G FOURCC_BE('t', 'x', '3', 'g')
#define CODEC_STPP FOURCC_BE('s', 't', 'p', 'p')

/* Codec kind classification */
#define MP4_CODEC_KIND_UNKNOWN   0u
#define MP4_CODEC_KIND_VIDEO     1u
#define MP4_CODEC_KIND_AUDIO     2u
#define MP4_CODEC_KIND_SUBTITLE  3u

/* ---- Limits and static storage ---- */

#define MP4_INPUT_BUF_CAP        262144u /* 256 KiB staging buffer */
#define MP4_MAX_BOXES            512u
#define MP4_MAX_COMPAT_BRANDS    32u
#define MP4_MAX_TRACKS           16u
#define MP4_MAX_SAMPLE_ENTRIES   8u
#define MP4_MAX_DEPTH            16u

/* ---- Parsed data structures ---- */

typedef struct {
    DWORD type;
    DWORD offset;          /* File offset of box start */
    QWORD size;            /* Total box size in bytes (including header) */
    DWORD header_size;     /* 8, 16, 24, or 32 bytes */
    DWORD payload_offset;  /* File offset of box payload */
    QWORD payload_size;    /* Total payload size (size - header_size) */
    LONG  parent_index;    /* -1 for top-level boxes */
    BYTE  is_largesize;    /* 1 if 64-bit size field (raw size == 1) */
    BYTE  is_eof_extend;   /* 1 if extend-to-EOF (raw size == 0) */
    BYTE  is_uuid;         /* 1 if type == 'uuid' */
    BYTE  reserved;
    BYTE  uuid[16];        /* User type UUID when is_uuid == 1 */
} Mp4Box;

typedef struct {
    BYTE  present;
    BYTE  reserved[3];
    DWORD major_brand;
    DWORD minor_version;
    DWORD compat_count;
    DWORD compat_brands[MP4_MAX_COMPAT_BRANDS];
} Mp4Ftyp;

typedef struct {
    BYTE  present;
    BYTE  version;
    BYTE  reserved[2];
    DWORD flags;
    QWORD creation_time;
    QWORD modification_time;
    DWORD timescale;
    QWORD duration;
    DWORD rate_fp16_16;
    WORD  volume_fp8_8;
    WORD  reserved2;
    DWORD next_track_id;
} Mp4Mvhd;

typedef struct {
    DWORD format;                /* Codec FourCC: avc1, hvc1, mp4a, Opus, ... */
    WORD  data_reference_index;
    WORD  reserved;
    DWORD entry_offset;          /* File offset of sample entry box */
    DWORD entry_size;
    /* Visual sample entry fields (valid when handler == 'vide') */
    WORD  width;
    WORD  height;
    DWORD horiz_resolution_fp16_16;
    DWORD vert_resolution_fp16_16;
    WORD  frame_count;
    WORD  depth;
    /* Audio sample entry fields (valid when handler == 'soun') */
    WORD  channel_count;
    WORD  sample_size_bits;
    DWORD sample_rate_fp16_16;
} Mp4SampleEntry;

typedef struct {
    BYTE  valid;
    BYTE  tkhd_present;
    BYTE  mdhd_present;
    BYTE  hdlr_present;

    BYTE  tkhd_version;
    BYTE  mdhd_version;
    BYTE  stsd_present;
    BYTE  stts_present;

    BYTE  stsc_present;
    BYTE  stsz_present;
    BYTE  stco_present;          /* 1 if stco (32-bit) present */
    BYTE  co64_present;          /* 1 if co64 (64-bit) present */

    LONG  trak_box_index;

    /* tkhd fields */
    DWORD tkhd_flags;
    QWORD tkhd_creation_time;
    QWORD tkhd_modification_time;
    DWORD track_id;
    QWORD tkhd_duration;
    WORD  layer;
    WORD  alternate_group;
    WORD  volume_fp8_8;
    WORD  reserved_tkhd;
    DWORD width_fp16_16;
    DWORD height_fp16_16;

    /* mdhd fields */
    QWORD mdhd_creation_time;
    QWORD mdhd_modification_time;
    DWORD mdhd_timescale;
    QWORD mdhd_duration;
    BYTE  language[4];           /* 3-letter ISO 639-2/T + NUL */

    /* hdlr fields */
    DWORD handler_type;          /* vide, soun, subt, ... */
    DWORD handler_name_offset;   /* File offset of handler name bytes */
    DWORD handler_name_len;

    /* stsd fields */
    DWORD stsd_entry_count;
    DWORD stsd_stored_entries;
    Mp4SampleEntry sample_entries[MP4_MAX_SAMPLE_ENTRIES];

    /* stts table pointer (into input buffer) */
    DWORD stts_entries_offset;
    DWORD stts_entry_count;
    QWORD stts_total_samples;
    QWORD stts_total_duration;

    /* stsc table pointer */
    DWORD stsc_entries_offset;
    DWORD stsc_entry_count;

    /* stsz table pointer */
    DWORD stsz_default_size;
    DWORD stsz_sample_count;
    DWORD stsz_sizes_offset;

    /* stco / co64 table pointer */
    DWORD chunk_offset_table_off;
    DWORD chunk_count;
    BYTE  chunk_offsets_64bit;
    BYTE  reserved_co[3];
} Mp4Track;

typedef struct {
    DWORD chunk_index;           /* 0-based chunk index */
    DWORD sample_in_chunk;       /* 0-based sample index within chunk */
    DWORD sample_desc_index;     /* 1-based stsd description index */
    DWORD sample_size;
    DWORD sample_delta;
    QWORD chunk_offset;          /* File offset of start of chunk */
    QWORD sample_offset;         /* File offset of this sample */
    QWORD dts;                   /* Decoding timestamp in media timescale */
} Mp4SampleInfo;

/* ---- Global static state ---- */

static BYTE     g_input_buf[MP4_INPUT_BUF_CAP];
static DWORD    g_data_len = 0;
static BYTE     g_parsed = 0;
static LONG     g_last_error = MP4_OK;

static Mp4Box   g_boxes[MP4_MAX_BOXES];
static DWORD    g_box_count = 0;

static Mp4Ftyp  g_ftyp;
static Mp4Mvhd  g_mvhd;

static Mp4Track g_tracks[MP4_MAX_TRACKS];
static DWORD    g_track_count = 0;

static LONG     g_moov_box_index = -1;

/* Scratch output struct for JS queries */
static Mp4SampleInfo g_last_sample_info;

/* ---- Internal freestanding byte helpers (no libc imports) ---- */

static void mem_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static void mem_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

static DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

static QWORD read_be64(const BYTE *p) {
    return ((QWORD)read_be32(p) << 32) | (QWORD)read_be32(p + 4);
}

static int range_ok(QWORD offset, QWORD need, QWORD limit) {
    if (offset > limit) {
        return 0;
    }
    if (need > limit - offset) {
        return 0;
    }
    return 1;
}

static int is_container_box(DWORD type) {
    return type == BOX_MOOV ||
           type == BOX_TRAK ||
           type == BOX_MDIA ||
           type == BOX_MINF ||
           type == BOX_STBL ||
           type == BOX_EDTS ||
           type == BOX_DINF ||
           type == BOX_UDTA ||
           type == BOX_MVEX;
}

static void reset_state(void) {
    g_parsed = 0;
    g_last_error = MP4_OK;
    g_box_count = 0;
    g_track_count = 0;
    g_moov_box_index = -1;
    mem_zero((BYTE *)&g_ftyp, (DWORD)sizeof(g_ftyp));
    mem_zero((BYTE *)&g_mvhd, (DWORD)sizeof(g_mvhd));
    mem_zero((BYTE *)g_tracks, (DWORD)sizeof(g_tracks));
    mem_zero((BYTE *)&g_last_sample_info, (DWORD)sizeof(g_last_sample_info));
}

/* ---- Box header parsing ---- */

static LONG parse_box_header(
    const BYTE *buf,
    QWORD offset,
    QWORD container_end,
    Mp4Box *out
) {
    DWORD raw_size;
    DWORD type;
    DWORD hdr_size = 8u;
    QWORD box_size;
    BYTE is_large = 0u;
    BYTE is_eof = 0u;
    BYTE is_uuid = 0u;

    if (!range_ok(offset, 8u, container_end)) {
        return MP4_ERR_BOUNDS;
    }

    raw_size = read_be32(buf + offset);
    type = read_be32(buf + offset + 4u);

    if (raw_size == 1u) {
        if (!range_ok(offset, 16u, container_end)) {
            return MP4_ERR_BOUNDS;
        }
        box_size = read_be64(buf + offset + 8u);
        hdr_size = 16u;
        is_large = 1u;
    } else if (raw_size == 0u) {
        box_size = container_end - offset;
        is_eof = 1u;
    } else {
        box_size = (QWORD)raw_size;
    }

    if (type == BOX_UUID) {
        if (!range_ok(offset, (QWORD)hdr_size + 16u, container_end)) {
            return MP4_ERR_BOUNDS;
        }
        mem_copy(out->uuid, buf + offset + hdr_size, 16u);
        hdr_size += 16u;
        is_uuid = 1u;
    } else {
        mem_zero(out->uuid, 16u);
    }

    if (box_size < (QWORD)hdr_size) {
        return MP4_ERR_BAD_SIZE;
    }
    if (!range_ok(offset, box_size, container_end)) {
        return MP4_ERR_BOUNDS;
    }

    out->type = type;
    out->offset = (DWORD)offset;
    out->size = box_size;
    out->header_size = hdr_size;
    out->payload_offset = (DWORD)(offset + (QWORD)hdr_size);
    out->payload_size = box_size - (QWORD)hdr_size;
    out->parent_index = -1;
    out->is_largesize = is_large;
    out->is_eof_extend = is_eof;
    out->is_uuid = is_uuid;
    out->reserved = 0u;
    return MP4_OK;
}

/* ---- Box parsers ---- */

static LONG parse_ftyp_box(const BYTE *buf, const Mp4Box *box) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    DWORD count;
    DWORD i;

    if (!range_ok(off, 8u, end)) {
        return MP4_ERR_BOUNDS;
    }
    g_ftyp.present = 1u;
    g_ftyp.major_brand = read_be32(buf + off);
    g_ftyp.minor_version = read_be32(buf + off + 4u);
    off += 8u;

    count = (DWORD)((end - off) / 4u);
    if (count > MP4_MAX_COMPAT_BRANDS) {
        count = MP4_MAX_COMPAT_BRANDS;
    }
    g_ftyp.compat_count = count;
    for (i = 0; i < count; i++) {
        g_ftyp.compat_brands[i] = read_be32(buf + off + (QWORD)i * 4u);
    }
    return MP4_OK;
}

static LONG parse_mvhd_box(const BYTE *buf, const Mp4Box *box) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    BYTE version;
    DWORD flags;

    if (!range_ok(off, 4u, end)) {
        return MP4_ERR_BOUNDS;
    }
    version = buf[off];
    flags = ((DWORD)buf[off + 1u] << 16) |
            ((DWORD)buf[off + 2u] << 8)  |
            ((DWORD)buf[off + 3u]);
    off += 4u;

    g_mvhd.version = version;
    g_mvhd.flags = flags;

    if (version == 0u) {
        if (!range_ok(off, 16u, end)) {
            return MP4_ERR_BOUNDS;
        }
        g_mvhd.creation_time = (QWORD)read_be32(buf + off);
        g_mvhd.modification_time = (QWORD)read_be32(buf + off + 4u);
        g_mvhd.timescale = read_be32(buf + off + 8u);
        g_mvhd.duration = (QWORD)read_be32(buf + off + 12u);
        off += 16u;
    } else if (version == 1u) {
        if (!range_ok(off, 28u, end)) {
            return MP4_ERR_BOUNDS;
        }
        g_mvhd.creation_time = read_be64(buf + off);
        g_mvhd.modification_time = read_be64(buf + off + 8u);
        g_mvhd.timescale = read_be32(buf + off + 16u);
        g_mvhd.duration = read_be64(buf + off + 20u);
        off += 28u;
    } else {
        return MP4_ERR_BAD_VERSION;
    }

    /* rate(4), volume(2), reserved(10), matrix(36), pre_defined(24), next_track_id(4) = 80 bytes */
    if (range_ok(off, 80u, end)) {
        g_mvhd.rate_fp16_16 = read_be32(buf + off);
        g_mvhd.volume_fp8_8 = read_be16(buf + off + 4u);
        g_mvhd.next_track_id = read_be32(buf + off + 76u);
    } else if (range_ok(off, 6u, end)) {
        g_mvhd.rate_fp16_16 = read_be32(buf + off);
        g_mvhd.volume_fp8_8 = read_be16(buf + off + 4u);
    }

    g_mvhd.present = 1u;
    return MP4_OK;
}

static LONG parse_tkhd_box(const BYTE *buf, const Mp4Box *box, Mp4Track *trk) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    BYTE version;
    DWORD flags;

    if (!range_ok(off, 4u, end)) {
        return MP4_ERR_BOUNDS;
    }
    version = buf[off];
    flags = ((DWORD)buf[off + 1u] << 16) |
            ((DWORD)buf[off + 2u] << 8)  |
            ((DWORD)buf[off + 3u]);
    off += 4u;

    trk->tkhd_version = version;
    trk->tkhd_flags = flags;

    if (version == 0u) {
        if (!range_ok(off, 20u, end)) {
            return MP4_ERR_BOUNDS;
        }
        trk->tkhd_creation_time = (QWORD)read_be32(buf + off);
        trk->tkhd_modification_time = (QWORD)read_be32(buf + off + 4u);
        trk->track_id = read_be32(buf + off + 8u);
        /* reserved 4 bytes at off + 12 */
        trk->tkhd_duration = (QWORD)read_be32(buf + off + 16u);
        off += 20u;
    } else if (version == 1u) {
        if (!range_ok(off, 32u, end)) {
            return MP4_ERR_BOUNDS;
        }
        trk->tkhd_creation_time = read_be64(buf + off);
        trk->tkhd_modification_time = read_be64(buf + off + 8u);
        trk->track_id = read_be32(buf + off + 16u);
        /* reserved 4 bytes at off + 20 */
        trk->tkhd_duration = read_be64(buf + off + 24u);
        off += 32u;
    } else {
        return MP4_ERR_BAD_VERSION;
    }

    /* reserved(8), layer(2), alternate_group(2), volume(2), reserved(2), matrix(36), width(4), height(4) = 60 bytes */
    if (!range_ok(off, 60u, end)) {
        return MP4_ERR_BOUNDS;
    }
    trk->layer = read_be16(buf + off + 8u);
    trk->alternate_group = read_be16(buf + off + 10u);
    trk->volume_fp8_8 = read_be16(buf + off + 12u);
    trk->width_fp16_16 = read_be32(buf + off + 52u);
    trk->height_fp16_16 = read_be32(buf + off + 56u);
    trk->tkhd_present = 1u;
    return MP4_OK;
}

static LONG parse_mdhd_box(const BYTE *buf, const Mp4Box *box, Mp4Track *trk) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    BYTE version;
    WORD lang_raw;

    if (!range_ok(off, 4u, end)) {
        return MP4_ERR_BOUNDS;
    }
    version = buf[off];
    off += 4u;
    trk->mdhd_version = version;

    if (version == 0u) {
        if (!range_ok(off, 16u, end)) {
            return MP4_ERR_BOUNDS;
        }
        trk->mdhd_creation_time = (QWORD)read_be32(buf + off);
        trk->mdhd_modification_time = (QWORD)read_be32(buf + off + 4u);
        trk->mdhd_timescale = read_be32(buf + off + 8u);
        trk->mdhd_duration = (QWORD)read_be32(buf + off + 12u);
        off += 16u;
    } else if (version == 1u) {
        if (!range_ok(off, 28u, end)) {
            return MP4_ERR_BOUNDS;
        }
        trk->mdhd_creation_time = read_be64(buf + off);
        trk->mdhd_modification_time = read_be64(buf + off + 8u);
        trk->mdhd_timescale = read_be32(buf + off + 16u);
        trk->mdhd_duration = read_be64(buf + off + 20u);
        off += 28u;
    } else {
        return MP4_ERR_BAD_VERSION;
    }

    if (range_ok(off, 2u, end)) {
        lang_raw = read_be16(buf + off);
        trk->language[0] = (BYTE)(((lang_raw >> 10) & 0x1Fu) + 0x60u);
        trk->language[1] = (BYTE)(((lang_raw >> 5)  & 0x1Fu) + 0x60u);
        trk->language[2] = (BYTE)((lang_raw & 0x1Fu) + 0x60u);
        trk->language[3] = 0u;
    } else {
        trk->language[0] = 0u;
    }
    trk->mdhd_present = 1u;
    return MP4_OK;
}

static LONG parse_hdlr_box(const BYTE *buf, const Mp4Box *box, Mp4Track *trk) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    QWORD name_off;
    QWORD name_len;

    /* version(1) + flags(3) + pre_defined(4) + handler_type(4) + reserved(12) = 24 bytes */
    if (!range_ok(off, 24u, end)) {
        return MP4_ERR_BOUNDS;
    }
    trk->handler_type = read_be32(buf + off + 8u);
    name_off = off + 24u;
    name_len = end - name_off;
    /* Strip trailing NUL if present */
    while (name_len > 0u && buf[name_off + name_len - 1u] == 0u) {
        name_len--;
    }
    trk->handler_name_offset = (DWORD)name_off;
    trk->handler_name_len = (DWORD)name_len;
    trk->hdlr_present = 1u;
    return MP4_OK;
}

static DWORD classify_codec_internal(DWORD fourcc) {
    switch (fourcc) {
        case CODEC_AVC1:
        case CODEC_AVC3:
        case CODEC_HEV1:
        case CODEC_HVC1:
        case CODEC_VP09:
        case CODEC_AV01:
        case CODEC_MP4V:
            return MP4_CODEC_KIND_VIDEO;
        case CODEC_MP4A:
        case CODEC_OPUS:
        case CODEC_AC3:
        case CODEC_EC3:
        case CODEC_FLAC:
            return MP4_CODEC_KIND_AUDIO;
        case CODEC_WVTT:
        case CODEC_TX3G:
        case CODEC_STPP:
            return MP4_CODEC_KIND_SUBTITLE;
        default:
            return MP4_CODEC_KIND_UNKNOWN;
    }
}

static LONG parse_stsd_box(const BYTE *buf, const Mp4Box *box, Mp4Track *trk) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    DWORD entry_count;
    DWORD i;
    DWORD stored = 0u;

    /* version(1) + flags(3) + entry_count(4) */
    if (!range_ok(off, 8u, end)) {
        return MP4_ERR_BOUNDS;
    }
    entry_count = read_be32(buf + off + 4u);
    off += 8u;

    trk->stsd_entry_count = entry_count;

    for (i = 0; i < entry_count && off < end; i++) {
        Mp4Box ebox;
        LONG rc = parse_box_header(buf, off, end, &ebox);
        if (rc != MP4_OK) {
            return rc;
        }
        if (stored < MP4_MAX_SAMPLE_ENTRIES) {
            Mp4SampleEntry *se = &trk->sample_entries[stored];
            QWORD eoff = (QWORD)ebox.payload_offset;
            QWORD eend = eoff + ebox.payload_size;
            DWORD kind;

            mem_zero((BYTE *)se, (DWORD)sizeof(*se));
            se->format = ebox.type;
            se->entry_offset = ebox.offset;
            se->entry_size = (DWORD)ebox.size;

            /* SampleEntry base: reserved(6) + data_reference_index(2) = 8 bytes */
            if (range_ok(eoff, 8u, eend)) {
                se->data_reference_index = read_be16(buf + eoff + 6u);
                eoff += 8u;
                kind = classify_codec_internal(se->format);
                if (kind == MP4_CODEC_KIND_UNKNOWN) {
                    if (trk->handler_type == HDLR_VIDE) {
                        kind = MP4_CODEC_KIND_VIDEO;
                    } else if (trk->handler_type == HDLR_SOUN) {
                        kind = MP4_CODEC_KIND_AUDIO;
                    }
                }
                if (kind == MP4_CODEC_KIND_VIDEO && range_ok(eoff, 78u, eend)) {
                    /*
                     * VisualSampleEntry after base (78 bytes):
                     *   pre_defined(2), reserved(2), pre_defined(12),
                     *   width(2), height(2),
                     *   horizresolution(4), vertresolution(4),
                     *   reserved(4), frame_count(2), compressorname(32),
                     *   depth(2), pre_defined(2) -> 70 bytes needed through depth
                     */
                    se->width = read_be16(buf + eoff + 16u);
                    se->height = read_be16(buf + eoff + 18u);
                    se->horiz_resolution_fp16_16 = read_be32(buf + eoff + 20u);
                    se->vert_resolution_fp16_16 = read_be32(buf + eoff + 24u);
                    se->frame_count = read_be16(buf + eoff + 32u);
                    se->depth = read_be16(buf + eoff + 66u);
                } else if (kind == MP4_CODEC_KIND_VIDEO && range_ok(eoff, 34u, eend)) {
                    se->width = read_be16(buf + eoff + 16u);
                    se->height = read_be16(buf + eoff + 18u);
                    se->horiz_resolution_fp16_16 = read_be32(buf + eoff + 20u);
                    se->vert_resolution_fp16_16 = read_be32(buf + eoff + 24u);
                    se->frame_count = read_be16(buf + eoff + 32u);
                } else if (kind == MP4_CODEC_KIND_AUDIO && range_ok(eoff, 20u, eend)) {
                    /*
                     * AudioSampleEntry after base (20 bytes):
                     *   reserved(8), channelcount(2), samplesize(2),
                     *   pre_defined(2), reserved(2), samplerate(4)
                     */
                    se->channel_count = read_be16(buf + eoff + 8u);
                    se->sample_size_bits = read_be16(buf + eoff + 10u);
                    se->sample_rate_fp16_16 = read_be32(buf + eoff + 16u);
                }
            }
            stored++;
        }
        off += ebox.size;
    }

    trk->stsd_stored_entries = stored;
    trk->stsd_present = 1u;
    return MP4_OK;
}

static LONG parse_stts_box(const BYTE *buf, const Mp4Box *box, Mp4Track *trk) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    DWORD entry_count;
    DWORD i;
    QWORD total_samples = 0u;
    QWORD total_duration = 0u;

    if (!range_ok(off, 8u, end)) {
        return MP4_ERR_BOUNDS;
    }
    entry_count = read_be32(buf + off + 4u);
    off += 8u;

    if (!range_ok(off, (QWORD)entry_count * 8u, end)) {
        return MP4_ERR_BOUNDS;
    }

    trk->stts_entries_offset = (DWORD)off;
    trk->stts_entry_count = entry_count;

    for (i = 0; i < entry_count; i++) {
        DWORD sc = read_be32(buf + off + (QWORD)i * 8u);
        DWORD sd = read_be32(buf + off + (QWORD)i * 8u + 4u);
        total_samples += (QWORD)sc;
        total_duration += (QWORD)sc * (QWORD)sd;
    }

    trk->stts_total_samples = total_samples;
    trk->stts_total_duration = total_duration;
    trk->stts_present = 1u;
    return MP4_OK;
}

static LONG parse_stsc_box(const BYTE *buf, const Mp4Box *box, Mp4Track *trk) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    DWORD entry_count;

    if (!range_ok(off, 8u, end)) {
        return MP4_ERR_BOUNDS;
    }
    entry_count = read_be32(buf + off + 4u);
    off += 8u;

    if (!range_ok(off, (QWORD)entry_count * 12u, end)) {
        return MP4_ERR_BOUNDS;
    }

    trk->stsc_entries_offset = (DWORD)off;
    trk->stsc_entry_count = entry_count;
    trk->stsc_present = 1u;
    return MP4_OK;
}

static LONG parse_stsz_box(const BYTE *buf, const Mp4Box *box, Mp4Track *trk) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    DWORD sample_size;
    DWORD sample_count;

    if (!range_ok(off, 12u, end)) {
        return MP4_ERR_BOUNDS;
    }
    sample_size = read_be32(buf + off + 4u);
    sample_count = read_be32(buf + off + 8u);
    off += 12u;

    if (sample_size == 0u) {
        if (!range_ok(off, (QWORD)sample_count * 4u, end)) {
            return MP4_ERR_BOUNDS;
        }
        trk->stsz_sizes_offset = (DWORD)off;
    } else {
        trk->stsz_sizes_offset = 0u;
    }

    trk->stsz_default_size = sample_size;
    trk->stsz_sample_count = sample_count;
    trk->stsz_present = 1u;
    return MP4_OK;
}

static LONG parse_stco_box(const BYTE *buf, const Mp4Box *box, Mp4Track *trk, int is_64) {
    QWORD off = (QWORD)box->payload_offset;
    QWORD end = off + box->payload_size;
    DWORD entry_count;
    QWORD elem_size = is_64 ? 8u : 4u;

    if (!range_ok(off, 8u, end)) {
        return MP4_ERR_BOUNDS;
    }
    entry_count = read_be32(buf + off + 4u);
    off += 8u;

    if (!range_ok(off, (QWORD)entry_count * elem_size, end)) {
        return MP4_ERR_BOUNDS;
    }

    trk->chunk_offset_table_off = (DWORD)off;
    trk->chunk_count = entry_count;
    trk->chunk_offsets_64bit = is_64 ? 1u : 0u;
    if (is_64) {
        trk->co64_present = 1u;
    } else {
        trk->stco_present = 1u;
    }
    return MP4_OK;
}

/* ---- Recursive box tree walker ---- */

static LONG walk_boxes(
    const BYTE *buf,
    QWORD start_off,
    QWORD end_off,
    LONG parent_idx,
    LONG current_track_idx,
    DWORD depth
) {
    QWORD off = start_off;

    if (depth > MP4_MAX_DEPTH) {
        return MP4_ERR_CAPACITY;
    }

    while (off < end_off) {
        Mp4Box box;
        LONG rc;
        LONG box_idx;
        LONG trk_idx = current_track_idx;

        if (g_box_count >= MP4_MAX_BOXES) {
            return MP4_ERR_CAPACITY;
        }

        rc = parse_box_header(buf, off, end_off, &box);
        if (rc != MP4_OK) {
            return rc;
        }

        box.parent_index = parent_idx;
        box_idx = (LONG)g_box_count;
        g_boxes[g_box_count++] = box;

        if (box.type == BOX_FTYP && parent_idx == -1) {
            rc = parse_ftyp_box(buf, &box);
            if (rc != MP4_OK) {
                return rc;
            }
        } else if (box.type == BOX_MOOV && parent_idx == -1) {
            g_moov_box_index = box_idx;
        } else if (box.type == BOX_MVHD) {
            rc = parse_mvhd_box(buf, &box);
            if (rc != MP4_OK) {
                return rc;
            }
        } else if (box.type == BOX_TRAK) {
            if (g_track_count >= MP4_MAX_TRACKS) {
                return MP4_ERR_CAPACITY;
            }
            trk_idx = (LONG)g_track_count;
            mem_zero((BYTE *)&g_tracks[trk_idx], (DWORD)sizeof(Mp4Track));
            g_tracks[trk_idx].valid = 1u;
            g_tracks[trk_idx].trak_box_index = box_idx;
            g_track_count++;
        } else if (trk_idx >= 0) {
            Mp4Track *trk = &g_tracks[trk_idx];
            if (box.type == BOX_TKHD) {
                rc = parse_tkhd_box(buf, &box, trk);
            } else if (box.type == BOX_MDHD) {
                rc = parse_mdhd_box(buf, &box, trk);
            } else if (box.type == BOX_HDLR) {
                rc = parse_hdlr_box(buf, &box, trk);
            } else if (box.type == BOX_STSD) {
                rc = parse_stsd_box(buf, &box, trk);
            } else if (box.type == BOX_STTS) {
                rc = parse_stts_box(buf, &box, trk);
            } else if (box.type == BOX_STSC) {
                rc = parse_stsc_box(buf, &box, trk);
            } else if (box.type == BOX_STSZ) {
                rc = parse_stsz_box(buf, &box, trk);
            } else if (box.type == BOX_STCO) {
                rc = parse_stco_box(buf, &box, trk, 0);
            } else if (box.type == BOX_CO64) {
                rc = parse_stco_box(buf, &box, trk, 1);
            }
            if (rc != MP4_OK) {
                return rc;
            }
        }

        if (is_container_box(box.type)) {
            rc = walk_boxes(
                buf,
                (QWORD)box.payload_offset,
                (QWORD)box.payload_offset + box.payload_size,
                box_idx,
                trk_idx,
                depth + 1u
            );
            if (rc != MP4_OK) {
                return rc;
            }
        } else if (box.type == BOX_META && box.payload_size >= 4u) {
            /* meta is a FullBox containing child boxes after version(1)+flags(3) */
            rc = walk_boxes(
                buf,
                (QWORD)box.payload_offset + 4u,
                (QWORD)box.payload_offset + box.payload_size,
                box_idx,
                trk_idx,
                depth + 1u
            );
            if (rc != MP4_OK) {
                return rc;
            }
        }

        off += box.size;
    }

    return MP4_OK;
}

/* ---- Internal sample lookup helpers ---- */

static LONG get_sample_size_internal(const Mp4Track *trk, DWORD sample_idx, DWORD *out_size) {
    if (!trk->stsz_present) {
        return MP4_ERR_NOT_FOUND;
    }
    if (sample_idx >= trk->stsz_sample_count) {
        return MP4_ERR_BOUNDS;
    }
    if (trk->stsz_default_size != 0u) {
        *out_size = trk->stsz_default_size;
        return MP4_OK;
    }
    *out_size = read_be32(g_input_buf + trk->stsz_sizes_offset + (QWORD)sample_idx * 4u);
    return MP4_OK;
}

static LONG get_chunk_offset_internal(const Mp4Track *trk, DWORD chunk_idx, QWORD *out_off) {
    if (!trk->stco_present && !trk->co64_present) {
        return MP4_ERR_NOT_FOUND;
    }
    if (chunk_idx >= trk->chunk_count) {
        return MP4_ERR_BOUNDS;
    }
    if (trk->chunk_offsets_64bit) {
        *out_off = read_be64(g_input_buf + trk->chunk_offset_table_off + (QWORD)chunk_idx * 8u);
    } else {
        *out_off = (QWORD)read_be32(g_input_buf + trk->chunk_offset_table_off + (QWORD)chunk_idx * 4u);
    }
    return MP4_OK;
}

static LONG lookup_stts_internal(
    const Mp4Track *trk,
    DWORD sample_idx,
    QWORD *out_dts,
    DWORD *out_delta
) {
    DWORD i;
    QWORD cur_sample = 0u;
    QWORD cur_dts = 0u;

    if (!trk->stts_present) {
        return MP4_ERR_NOT_FOUND;
    }
    for (i = 0; i < trk->stts_entry_count; i++) {
        const BYTE *ep = g_input_buf + trk->stts_entries_offset + (QWORD)i * 8u;
        DWORD sc = read_be32(ep);
        DWORD sd = read_be32(ep + 4u);
        if ((QWORD)sample_idx < cur_sample + (QWORD)sc) {
            QWORD within = (QWORD)sample_idx - cur_sample;
            *out_dts = cur_dts + within * (QWORD)sd;
            *out_delta = sd;
            return MP4_OK;
        }
        cur_sample += (QWORD)sc;
        cur_dts += (QWORD)sc * (QWORD)sd;
    }
    return MP4_ERR_BOUNDS;
}

static LONG lookup_stsc_internal(
    const Mp4Track *trk,
    DWORD sample_idx,
    DWORD *out_chunk_idx,
    DWORD *out_sample_in_chunk,
    DWORD *out_first_sample_in_chunk,
    DWORD *out_desc_idx
) {
    DWORD i;
    QWORD cur_sample = 0u;

    if (!trk->stsc_present || trk->stsc_entry_count == 0u) {
        return MP4_ERR_NOT_FOUND;
    }

    for (i = 0; i < trk->stsc_entry_count; i++) {
        const BYTE *ep = g_input_buf + trk->stsc_entries_offset + (QWORD)i * 12u;
        DWORD first_chunk = read_be32(ep);
        DWORD samples_per_chunk = read_be32(ep + 4u);
        DWORD desc_idx = read_be32(ep + 8u);
        DWORD chunk_run;

        if (first_chunk == 0u || samples_per_chunk == 0u) {
            return MP4_ERR_BAD_TABLE;
        }

        if (i + 1u < trk->stsc_entry_count) {
            DWORD next_first = read_be32(ep + 12u);
            if (next_first <= first_chunk) {
                return MP4_ERR_BAD_TABLE;
            }
            chunk_run = next_first - first_chunk;
        } else {
            if (first_chunk - 1u >= trk->chunk_count) {
                return MP4_ERR_BOUNDS;
            }
            chunk_run = trk->chunk_count - (first_chunk - 1u);
        }

        {
            QWORD run_samples = (QWORD)chunk_run * (QWORD)samples_per_chunk;
            if ((QWORD)sample_idx < cur_sample + run_samples) {
                QWORD offset_in_run = (QWORD)sample_idx - cur_sample;
                DWORD chunk_delta = (DWORD)(offset_in_run / (QWORD)samples_per_chunk);
                DWORD in_chunk = (DWORD)(offset_in_run % (QWORD)samples_per_chunk);
                *out_chunk_idx = (first_chunk - 1u) + chunk_delta;
                *out_sample_in_chunk = in_chunk;
                *out_first_sample_in_chunk = sample_idx - in_chunk;
                *out_desc_idx = desc_idx;
                return MP4_OK;
            }
            cur_sample += run_samples;
        }
    }

    return MP4_ERR_BOUNDS;
}

static int valid_track_index(DWORD track_idx) {
    return g_parsed && track_idx < g_track_count && g_tracks[track_idx].valid;
}

static int valid_box_index(DWORD box_idx) {
    return g_parsed && box_idx < g_box_count;
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD mp4_get_abi_version(void) {
    return MP4_ABI_VERSION;
}

WASM_EXPORT DWORD mp4_get_input_cap(void) {
    return MP4_INPUT_BUF_CAP;
}

WASM_EXPORT BYTE *mp4_get_input_buf(void) {
    return g_input_buf;
}

WASM_EXPORT void mp4_reset(void) {
    g_data_len = 0u;
    reset_state();
}

WASM_EXPORT LONG mp4_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT LONG mp4_parse(DWORD len) {
    LONG rc;

    reset_state();

    if (len == 0u || len > MP4_INPUT_BUF_CAP) {
        g_last_error = MP4_ERR_INVALID_ARG;
        return g_last_error;
    }

    g_data_len = len;
    rc = walk_boxes(g_input_buf, 0u, (QWORD)len, -1, -1, 0u);
    if (rc != MP4_OK) {
        reset_state();
        g_last_error = rc;
        return rc;
    }

    g_parsed = 1u;
    g_last_error = MP4_OK;
    return (LONG)g_box_count;
}

WASM_EXPORT DWORD mp4_classify_codec(DWORD fourcc) {
    return classify_codec_internal(fourcc);
}

/* ---- Box table inspection exports ---- */

WASM_EXPORT DWORD mp4_get_box_count(void) {
    return g_parsed ? g_box_count : 0u;
}

WASM_EXPORT DWORD mp4_get_box_type(DWORD box_idx) {
    return valid_box_index(box_idx) ? g_boxes[box_idx].type : 0u;
}

WASM_EXPORT DWORD mp4_get_box_offset(DWORD box_idx) {
    return valid_box_index(box_idx) ? g_boxes[box_idx].offset : 0u;
}

WASM_EXPORT DWORD mp4_get_box_size_lo(DWORD box_idx) {
    return valid_box_index(box_idx) ? (DWORD)(g_boxes[box_idx].size & 0xFFFFFFFFu) : 0u;
}

WASM_EXPORT DWORD mp4_get_box_size_hi(DWORD box_idx) {
    return valid_box_index(box_idx) ? (DWORD)(g_boxes[box_idx].size >> 32) : 0u;
}

WASM_EXPORT DWORD mp4_get_box_header_size(DWORD box_idx) {
    return valid_box_index(box_idx) ? g_boxes[box_idx].header_size : 0u;
}

WASM_EXPORT DWORD mp4_get_box_payload_offset(DWORD box_idx) {
    return valid_box_index(box_idx) ? g_boxes[box_idx].payload_offset : 0u;
}

WASM_EXPORT DWORD mp4_get_box_payload_size_lo(DWORD box_idx) {
    return valid_box_index(box_idx) ? (DWORD)(g_boxes[box_idx].payload_size & 0xFFFFFFFFu) : 0u;
}

WASM_EXPORT DWORD mp4_get_box_payload_size_hi(DWORD box_idx) {
    return valid_box_index(box_idx) ? (DWORD)(g_boxes[box_idx].payload_size >> 32) : 0u;
}

WASM_EXPORT LONG mp4_get_box_parent(DWORD box_idx) {
    return valid_box_index(box_idx) ? g_boxes[box_idx].parent_index : -1;
}

WASM_EXPORT DWORD mp4_get_box_flags(DWORD box_idx) {
    if (!valid_box_index(box_idx)) {
        return 0u;
    }
    return ((DWORD)g_boxes[box_idx].is_largesize) |
           ((DWORD)g_boxes[box_idx].is_eof_extend << 1) |
           ((DWORD)g_boxes[box_idx].is_uuid << 2);
}

WASM_EXPORT BYTE *mp4_get_box_uuid_ptr(DWORD box_idx) {
    if (!valid_box_index(box_idx) || !g_boxes[box_idx].is_uuid) {
        return (BYTE *)0;
    }
    return g_boxes[box_idx].uuid;
}

WASM_EXPORT LONG mp4_find_box(DWORD type, DWORD start_idx) {
    DWORD i;
    if (!g_parsed) {
        return MP4_ERR_NOT_PARSED;
    }
    for (i = start_idx; i < g_box_count; i++) {
        if (g_boxes[i].type == type) {
            return (LONG)i;
        }
    }
    return MP4_ERR_NOT_FOUND;
}

WASM_EXPORT LONG mp4_find_child_box(LONG parent_idx, DWORD type, DWORD start_idx) {
    DWORD i;
    if (!g_parsed) {
        return MP4_ERR_NOT_PARSED;
    }
    for (i = start_idx; i < g_box_count; i++) {
        if (g_boxes[i].parent_index == parent_idx && g_boxes[i].type == type) {
            return (LONG)i;
        }
    }
    return MP4_ERR_NOT_FOUND;
}

/* ---- ftyp inspection exports ---- */

WASM_EXPORT DWORD mp4_has_ftyp(void) {
    return (g_parsed && g_ftyp.present) ? 1u : 0u;
}

WASM_EXPORT DWORD mp4_get_major_brand(void) {
    return (g_parsed && g_ftyp.present) ? g_ftyp.major_brand : 0u;
}

WASM_EXPORT DWORD mp4_get_minor_version(void) {
    return (g_parsed && g_ftyp.present) ? g_ftyp.minor_version : 0u;
}

WASM_EXPORT DWORD mp4_get_compat_brand_count(void) {
    return (g_parsed && g_ftyp.present) ? g_ftyp.compat_count : 0u;
}

WASM_EXPORT DWORD mp4_get_compat_brand(DWORD idx) {
    if (!g_parsed || !g_ftyp.present || idx >= g_ftyp.compat_count) {
        return 0u;
    }
    return g_ftyp.compat_brands[idx];
}

WASM_EXPORT DWORD mp4_has_compat_brand(DWORD brand) {
    DWORD i;
    if (!g_parsed || !g_ftyp.present) {
        return 0u;
    }
    if (g_ftyp.major_brand == brand) {
        return 1u;
    }
    for (i = 0; i < g_ftyp.compat_count; i++) {
        if (g_ftyp.compat_brands[i] == brand) {
            return 1u;
        }
    }
    return 0u;
}

/* ---- mvhd inspection exports ---- */

WASM_EXPORT DWORD mp4_has_moov(void) {
    return (g_parsed && g_moov_box_index >= 0) ? 1u : 0u;
}

WASM_EXPORT DWORD mp4_has_mvhd(void) {
    return (g_parsed && g_mvhd.present) ? 1u : 0u;
}

WASM_EXPORT DWORD mp4_get_mvhd_version(void) {
    return (g_parsed && g_mvhd.present) ? (DWORD)g_mvhd.version : 0u;
}

WASM_EXPORT DWORD mp4_get_mvhd_timescale(void) {
    return (g_parsed && g_mvhd.present) ? g_mvhd.timescale : 0u;
}

WASM_EXPORT DWORD mp4_get_mvhd_duration_lo(void) {
    return (g_parsed && g_mvhd.present) ? (DWORD)(g_mvhd.duration & 0xFFFFFFFFu) : 0u;
}

WASM_EXPORT DWORD mp4_get_mvhd_duration_hi(void) {
    return (g_parsed && g_mvhd.present) ? (DWORD)(g_mvhd.duration >> 32) : 0u;
}

WASM_EXPORT DWORD mp4_get_mvhd_duration_ms(void) {
    if (!g_parsed || !g_mvhd.present || g_mvhd.timescale == 0u) {
        return 0u;
    }
    {
        QWORD q = g_mvhd.duration / (QWORD)g_mvhd.timescale;
        QWORD r = g_mvhd.duration % (QWORD)g_mvhd.timescale;
        QWORD ms = q * 1000u + (r * 1000u) / (QWORD)g_mvhd.timescale;
        return (ms > 0xFFFFFFFFu) ? 0xFFFFFFFFu : (DWORD)ms;
    }
}

WASM_EXPORT DWORD mp4_get_mvhd_rate_fp16_16(void) {
    return (g_parsed && g_mvhd.present) ? g_mvhd.rate_fp16_16 : 0u;
}

WASM_EXPORT DWORD mp4_get_mvhd_volume_fp8_8(void) {
    return (g_parsed && g_mvhd.present) ? (DWORD)g_mvhd.volume_fp8_8 : 0u;
}

WASM_EXPORT DWORD mp4_get_mvhd_next_track_id(void) {
    return (g_parsed && g_mvhd.present) ? g_mvhd.next_track_id : 0u;
}

/* ---- Track inspection exports ---- */

WASM_EXPORT DWORD mp4_get_track_count(void) {
    return g_parsed ? g_track_count : 0u;
}

WASM_EXPORT LONG mp4_find_track_by_id(DWORD track_id) {
    DWORD i;
    if (!g_parsed) {
        return MP4_ERR_NOT_PARSED;
    }
    for (i = 0; i < g_track_count; i++) {
        if (g_tracks[i].valid && g_tracks[i].track_id == track_id) {
            return (LONG)i;
        }
    }
    return MP4_ERR_NOT_FOUND;
}

WASM_EXPORT LONG mp4_find_track_by_handler(DWORD handler_type, DWORD start_idx) {
    DWORD i;
    if (!g_parsed) {
        return MP4_ERR_NOT_PARSED;
    }
    for (i = start_idx; i < g_track_count; i++) {
        if (g_tracks[i].valid && g_tracks[i].handler_type == handler_type) {
            return (LONG)i;
        }
    }
    return MP4_ERR_NOT_FOUND;
}

WASM_EXPORT DWORD mp4_get_track_id(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].track_id : 0u;
}

WASM_EXPORT DWORD mp4_get_track_duration_lo(DWORD track_idx) {
    return valid_track_index(track_idx) ? (DWORD)(g_tracks[track_idx].tkhd_duration & 0xFFFFFFFFu) : 0u;
}

WASM_EXPORT DWORD mp4_get_track_duration_hi(DWORD track_idx) {
    return valid_track_index(track_idx) ? (DWORD)(g_tracks[track_idx].tkhd_duration >> 32) : 0u;
}

WASM_EXPORT DWORD mp4_get_track_width_fp16_16(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].width_fp16_16 : 0u;
}

WASM_EXPORT DWORD mp4_get_track_height_fp16_16(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].height_fp16_16 : 0u;
}

WASM_EXPORT DWORD mp4_get_track_width_px(DWORD track_idx) {
    return valid_track_index(track_idx) ? (g_tracks[track_idx].width_fp16_16 >> 16) : 0u;
}

WASM_EXPORT DWORD mp4_get_track_height_px(DWORD track_idx) {
    return valid_track_index(track_idx) ? (g_tracks[track_idx].height_fp16_16 >> 16) : 0u;
}

WASM_EXPORT DWORD mp4_get_track_tkhd_flags(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].tkhd_flags : 0u;
}

WASM_EXPORT DWORD mp4_get_track_mdhd_timescale(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].mdhd_timescale : 0u;
}

WASM_EXPORT DWORD mp4_get_track_mdhd_duration_lo(DWORD track_idx) {
    return valid_track_index(track_idx) ? (DWORD)(g_tracks[track_idx].mdhd_duration & 0xFFFFFFFFu) : 0u;
}

WASM_EXPORT DWORD mp4_get_track_mdhd_duration_hi(DWORD track_idx) {
    return valid_track_index(track_idx) ? (DWORD)(g_tracks[track_idx].mdhd_duration >> 32) : 0u;
}

WASM_EXPORT DWORD mp4_get_track_language_packed(DWORD track_idx) {
    if (!valid_track_index(track_idx)) {
        return 0u;
    }
    return ((DWORD)g_tracks[track_idx].language[0] << 16) |
           ((DWORD)g_tracks[track_idx].language[1] << 8)  |
           ((DWORD)g_tracks[track_idx].language[2]);
}

WASM_EXPORT DWORD mp4_get_track_handler_type(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].handler_type : 0u;
}

WASM_EXPORT DWORD mp4_get_track_handler_name_offset(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].handler_name_offset : 0u;
}

WASM_EXPORT DWORD mp4_get_track_handler_name_len(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].handler_name_len : 0u;
}

/* ---- stsd / codec inspection exports ---- */

WASM_EXPORT DWORD mp4_get_track_sample_entry_count(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].stsd_stored_entries : 0u;
}

WASM_EXPORT DWORD mp4_get_track_codec(DWORD track_idx, DWORD entry_idx) {
    if (!valid_track_index(track_idx) || entry_idx >= g_tracks[track_idx].stsd_stored_entries) {
        return 0u;
    }
    return g_tracks[track_idx].sample_entries[entry_idx].format;
}

WASM_EXPORT DWORD mp4_get_track_codec_width(DWORD track_idx, DWORD entry_idx) {
    if (!valid_track_index(track_idx) || entry_idx >= g_tracks[track_idx].stsd_stored_entries) {
        return 0u;
    }
    return (DWORD)g_tracks[track_idx].sample_entries[entry_idx].width;
}

WASM_EXPORT DWORD mp4_get_track_codec_height(DWORD track_idx, DWORD entry_idx) {
    if (!valid_track_index(track_idx) || entry_idx >= g_tracks[track_idx].stsd_stored_entries) {
        return 0u;
    }
    return (DWORD)g_tracks[track_idx].sample_entries[entry_idx].height;
}

WASM_EXPORT DWORD mp4_get_track_audio_channels(DWORD track_idx, DWORD entry_idx) {
    if (!valid_track_index(track_idx) || entry_idx >= g_tracks[track_idx].stsd_stored_entries) {
        return 0u;
    }
    return (DWORD)g_tracks[track_idx].sample_entries[entry_idx].channel_count;
}

WASM_EXPORT DWORD mp4_get_track_audio_sample_bits(DWORD track_idx, DWORD entry_idx) {
    if (!valid_track_index(track_idx) || entry_idx >= g_tracks[track_idx].stsd_stored_entries) {
        return 0u;
    }
    return (DWORD)g_tracks[track_idx].sample_entries[entry_idx].sample_size_bits;
}

WASM_EXPORT DWORD mp4_get_track_audio_sample_rate_fp16_16(DWORD track_idx, DWORD entry_idx) {
    if (!valid_track_index(track_idx) || entry_idx >= g_tracks[track_idx].stsd_stored_entries) {
        return 0u;
    }
    return g_tracks[track_idx].sample_entries[entry_idx].sample_rate_fp16_16;
}

/* ---- stts / stsc / stsz / stco / co64 sample table exports ---- */

WASM_EXPORT DWORD mp4_get_track_stts_entry_count(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].stts_entry_count : 0u;
}

WASM_EXPORT DWORD mp4_get_track_stts_sample_count(DWORD track_idx) {
    if (!valid_track_index(track_idx)) {
        return 0u;
    }
    return (g_tracks[track_idx].stts_total_samples > 0xFFFFFFFFu)
               ? 0xFFFFFFFFu
               : (DWORD)g_tracks[track_idx].stts_total_samples;
}

WASM_EXPORT DWORD mp4_get_track_stsc_entry_count(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].stsc_entry_count : 0u;
}

WASM_EXPORT DWORD mp4_get_track_sample_count(DWORD track_idx) {
    if (!valid_track_index(track_idx)) {
        return 0u;
    }
    if (g_tracks[track_idx].stsz_present) {
        return g_tracks[track_idx].stsz_sample_count;
    }
    return (g_tracks[track_idx].stts_total_samples > 0xFFFFFFFFu)
               ? 0xFFFFFFFFu
               : (DWORD)g_tracks[track_idx].stts_total_samples;
}

WASM_EXPORT DWORD mp4_get_track_default_sample_size(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].stsz_default_size : 0u;
}

WASM_EXPORT DWORD mp4_get_track_chunk_count(DWORD track_idx) {
    return valid_track_index(track_idx) ? g_tracks[track_idx].chunk_count : 0u;
}

WASM_EXPORT DWORD mp4_get_track_is_co64(DWORD track_idx) {
    return valid_track_index(track_idx) ? (DWORD)g_tracks[track_idx].chunk_offsets_64bit : 0u;
}

WASM_EXPORT LONG mp4_get_track_sample_size(DWORD track_idx, DWORD sample_idx) {
    DWORD sz = 0u;
    LONG rc;
    if (!valid_track_index(track_idx)) {
        return MP4_ERR_INVALID_ARG;
    }
    rc = get_sample_size_internal(&g_tracks[track_idx], sample_idx, &sz);
    return (rc == MP4_OK) ? (LONG)sz : rc;
}

WASM_EXPORT DWORD mp4_get_track_chunk_offset_lo(DWORD track_idx, DWORD chunk_idx) {
    QWORD off = 0u;
    if (!valid_track_index(track_idx)) {
        return 0u;
    }
    if (get_chunk_offset_internal(&g_tracks[track_idx], chunk_idx, &off) != MP4_OK) {
        return 0u;
    }
    return (DWORD)(off & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD mp4_get_track_chunk_offset_hi(DWORD track_idx, DWORD chunk_idx) {
    QWORD off = 0u;
    if (!valid_track_index(track_idx)) {
        return 0u;
    }
    if (get_chunk_offset_internal(&g_tracks[track_idx], chunk_idx, &off) != MP4_OK) {
        return 0u;
    }
    return (DWORD)(off >> 32);
}

/*
 * Resolve full sample metadata for a 0-based sample index.
 * Populates g_last_sample_info queried via mp4_sample_info_* exports.
 */
WASM_EXPORT LONG mp4_lookup_sample(DWORD track_idx, DWORD sample_idx) {
    const Mp4Track *trk;
    DWORD chunk_idx = 0u;
    DWORD in_chunk = 0u;
    DWORD first_in_chunk = 0u;
    DWORD desc_idx = 0u;
    QWORD chunk_off = 0u;
    QWORD sample_off = 0u;
    DWORD sample_sz = 0u;
    QWORD dts = 0u;
    DWORD delta = 0u;
    DWORD k;
    LONG rc;

    if (!valid_track_index(track_idx)) {
        return MP4_ERR_INVALID_ARG;
    }
    trk = &g_tracks[track_idx];

    rc = lookup_stsc_internal(trk, sample_idx, &chunk_idx, &in_chunk, &first_in_chunk, &desc_idx);
    if (rc != MP4_OK) {
        return rc;
    }
    rc = get_chunk_offset_internal(trk, chunk_idx, &chunk_off);
    if (rc != MP4_OK) {
        return rc;
    }

    sample_off = chunk_off;
    for (k = 0; k < in_chunk; k++) {
        DWORD prev_sz = 0u;
        rc = get_sample_size_internal(trk, first_in_chunk + k, &prev_sz);
        if (rc != MP4_OK) {
            return rc;
        }
        sample_off += (QWORD)prev_sz;
    }

    rc = get_sample_size_internal(trk, sample_idx, &sample_sz);
    if (rc != MP4_OK) {
        return rc;
    }

    if (trk->stts_present) {
        rc = lookup_stts_internal(trk, sample_idx, &dts, &delta);
        if (rc != MP4_OK) {
            dts = 0u;
            delta = 0u;
        }
    }

    g_last_sample_info.chunk_index = chunk_idx;
    g_last_sample_info.sample_in_chunk = in_chunk;
    g_last_sample_info.sample_desc_index = desc_idx;
    g_last_sample_info.sample_size = sample_sz;
    g_last_sample_info.sample_delta = delta;
    g_last_sample_info.chunk_offset = chunk_off;
    g_last_sample_info.sample_offset = sample_off;
    g_last_sample_info.dts = dts;
    return MP4_OK;
}

WASM_EXPORT DWORD mp4_sample_info_chunk_index(void) {
    return g_last_sample_info.chunk_index;
}

WASM_EXPORT DWORD mp4_sample_info_in_chunk(void) {
    return g_last_sample_info.sample_in_chunk;
}

WASM_EXPORT DWORD mp4_sample_info_desc_index(void) {
    return g_last_sample_info.sample_desc_index;
}

WASM_EXPORT DWORD mp4_sample_info_size(void) {
    return g_last_sample_info.sample_size;
}

WASM_EXPORT DWORD mp4_sample_info_delta(void) {
    return g_last_sample_info.sample_delta;
}

WASM_EXPORT DWORD mp4_sample_info_offset_lo(void) {
    return (DWORD)(g_last_sample_info.sample_offset & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD mp4_sample_info_offset_hi(void) {
    return (DWORD)(g_last_sample_info.sample_offset >> 32);
}

WASM_EXPORT DWORD mp4_sample_info_chunk_offset_lo(void) {
    return (DWORD)(g_last_sample_info.chunk_offset & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD mp4_sample_info_chunk_offset_hi(void) {
    return (DWORD)(g_last_sample_info.chunk_offset >> 32);
}

WASM_EXPORT DWORD mp4_sample_info_dts_lo(void) {
    return (DWORD)(g_last_sample_info.dts & 0xFFFFFFFFu);
}

WASM_EXPORT DWORD mp4_sample_info_dts_hi(void) {
    return (DWORD)(g_last_sample_info.dts >> 32);
}

/*
 * Direct box header inspector for streaming/external buffers.
 * Reads header at buf[0..buf_len) and returns header size (>0) on success,
 * or negative error code on failure.
 */
WASM_EXPORT LONG mp4_probe_box_header(DWORD buf_offset, DWORD buf_len) {
    Mp4Box box;
    if (buf_offset > MP4_INPUT_BUF_CAP || buf_len > MP4_INPUT_BUF_CAP - buf_offset) {
        return MP4_ERR_BOUNDS;
    }
    {
        LONG rc = parse_box_header(g_input_buf + buf_offset, 0u, (QWORD)buf_len, &box);
        if (rc != MP4_OK) {
            return rc;
        }
        return (LONG)box.header_size;
    }
}
