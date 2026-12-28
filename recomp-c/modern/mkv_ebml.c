/*
 * Standalone wasm32 RFC 8794 EBML / Matroska / WebM container parser.
 *
 * Backing libraries:
 *   - mfplat.dll (Media Foundation MKV / WebM byte stream and container framing)
 *   - mfreadwrite.dll (SourceReader track enumeration and cluster demuxing)
 *
 * Specifications implemented:
 *   - RFC 8794 (Extensible Binary Meta Language):
 *       - VINT leading-zero width calculation (1-8 octets).
 *       - Element ID VINT decode/encode (marker bit preserved, 1-8 octets).
 *       - Element Data Size VINT decode/encode (marker bit stripped, 1-8 octets,
 *         unknown-size sentinel detection and encoding).
 *       - Element header decode (ID + Data Size + payload offset).
 *       - Big-endian scalar decoders (unsigned int, signed int, IEEE 754
 *         float32/float64, NUL-trimmed ASCII/UTF-8 string).
 *   - RFC 9559 / Matroska / WebM container elements:
 *       - EBML Header (0x1A45DFA3): EBMLVersion, EBMLReadVersion,
 *         EBMLMaxIDLength, EBMLMaxSizeLength, DocType ("matroska"/"webm"),
 *         DocTypeVersion, DocTypeReadVersion.
 *       - Segment (0x18538067) with known or unknown size.
 *       - Info (0x1549A966): TimestampScale, Duration (float32/float64),
 *         MuxingApp, WritingApp, Title, DateUTC, SegmentUID.
 *       - Tracks (0x1654AE6B) / TrackEntry (0xAE): TrackNumber, TrackUID,
 *         TrackType (video/audio/subtitle/etc.), flags, DefaultDuration,
 *         Name, Language, CodecID, CodecPrivate range, Video (PixelWidth,
 *         PixelHeight, DisplayWidth, DisplayHeight, DisplayUnit,
 *         FlagInterlaced), Audio (SamplingFrequency, OutputSamplingFrequency,
 *         Channels, BitDepth).
 *       - Cluster (0x1F43B675): Timestamp, PrevSize, Position, SimpleBlock
 *         (0xA3) and Block (0xA1) header parsing (track VINT, relative int16
 *         timestamp, keyframe/invisible/lacing/discardable flags, payload slice).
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
typedef int64_t  LONGLONG;

/* ---- ABI version and status codes ---- */

#define MKV_ABI_VERSION              0x00010000u

#define MKV_OK                       0
#define MKV_ERR_INVALID_ARG          (-1)
#define MKV_ERR_TRUNCATED            (-2)
#define MKV_ERR_BAD_VINT             (-3)
#define MKV_ERR_BAD_ID               (-4)
#define MKV_ERR_BAD_SIZE             (-5)
#define MKV_ERR_OVERFLOW             (-6)
#define MKV_ERR_NOT_EBML             (-7)
#define MKV_ERR_NOT_SEGMENT          (-8)
#define MKV_ERR_NOT_INFO             (-9)
#define MKV_ERR_NOT_TRACKS           (-10)
#define MKV_ERR_NOT_CLUSTER          (-11)
#define MKV_ERR_NOT_BLOCK            (-12)
#define MKV_ERR_NOT_FOUND            (-13)
#define MKV_ERR_CAPACITY             (-14)
#define MKV_ERR_BAD_INDEX            (-15)
#define MKV_ERR_BAD_FLOAT            (-16)
#define MKV_ERR_BAD_LACING           (-17)
#define MKV_ERR_UNSUPPORTED_DOCTYPE  (-18)

/* ---- Limits ---- */

#define MKV_MAX_TRACKS               32u
#define MKV_MAX_STR_SHORT            64u
#define MKV_MAX_STR_LONG             128u
#define MKV_DEFAULT_TIMESTAMP_SCALE  1000000ULL
#define MKV_DEFAULT_SAMPLING_FREQ    8000.0
#define MKV_SCRATCH_BUFFER_SIZE      (256u * 1024u)

/* ---- DocType classification ---- */

#define MKV_DOCTYPE_UNKNOWN          0u
#define MKV_DOCTYPE_MATROSKA         1u
#define MKV_DOCTYPE_WEBM             2u

/* ---- TrackType values (RFC 9559) ---- */

#define MKV_TRACK_TYPE_VIDEO         0x01u
#define MKV_TRACK_TYPE_AUDIO         0x02u
#define MKV_TRACK_TYPE_COMPLEX       0x03u
#define MKV_TRACK_TYPE_LOGO          0x10u
#define MKV_TRACK_TYPE_SUBTITLE      0x11u
#define MKV_TRACK_TYPE_BUTTONS       0x12u
#define MKV_TRACK_TYPE_CONTROL       0x20u
#define MKV_TRACK_TYPE_METADATA      0x21u

/* ---- SimpleBlock / Block flags ---- */

#define MKV_BLOCK_FLAG_KEYFRAME      0x80u
#define MKV_BLOCK_FLAG_INVISIBLE     0x08u
#define MKV_BLOCK_FLAG_LACING_MASK   0x06u
#define MKV_BLOCK_FLAG_DISCARDABLE   0x01u

#define MKV_LACING_NONE              0u
#define MKV_LACING_XIPH              1u
#define MKV_LACING_FIXED             2u
#define MKV_LACING_EBML              3u

/* ---- EBML / Matroska / WebM Element IDs ---- */

#define EBML_ID_EBML                 0x1A45DFA3u
#define EBML_ID_VERSION              0x4286u
#define EBML_ID_READ_VERSION         0x42F7u
#define EBML_ID_MAX_ID_LENGTH        0x42F2u
#define EBML_ID_MAX_SIZE_LENGTH      0x42F3u
#define EBML_ID_DOC_TYPE             0x4282u
#define EBML_ID_DOC_TYPE_VERSION     0x4287u
#define EBML_ID_DOC_TYPE_READ_VER    0x4285u

#define EBML_ID_VOID                 0xECu
#define EBML_ID_CRC32                0xBFu

#define MKV_ID_SEGMENT               0x18538067u
#define MKV_ID_SEEK_HEAD             0x114D9B74u
#define MKV_ID_INFO                  0x1549A966u
#define MKV_ID_SEGMENT_UID           0x73A4u
#define MKV_ID_TIMESTAMP_SCALE       0x2AD7B1u
#define MKV_ID_DURATION              0x4489u
#define MKV_ID_DATE_UTC              0x4461u
#define MKV_ID_TITLE                 0x7BA9u
#define MKV_ID_MUXING_APP            0x4D80u
#define MKV_ID_WRITING_APP           0x5741u

#define MKV_ID_TRACKS                0x1654AE6Bu
#define MKV_ID_TRACK_ENTRY           0xAEu
#define MKV_ID_TRACK_NUMBER          0xD7u
#define MKV_ID_TRACK_UID             0x73C5u
#define MKV_ID_TRACK_TYPE            0x83u
#define MKV_ID_FLAG_ENABLED          0xB9u
#define MKV_ID_FLAG_DEFAULT          0x88u
#define MKV_ID_FLAG_FORCED           0x55AAu
#define MKV_ID_FLAG_LACING           0x9Cu
#define MKV_ID_DEFAULT_DURATION      0x23E383u
#define MKV_ID_TRACK_NAME            0x536Eu
#define MKV_ID_LANGUAGE              0x22B59Cu
#define MKV_ID_CODEC_ID              0x86u
#define MKV_ID_CODEC_PRIVATE         0x63A2u

#define MKV_ID_VIDEO                 0xE0u
#define MKV_ID_FLAG_INTERLACED       0x9Au
#define MKV_ID_PIXEL_WIDTH           0xB0u
#define MKV_ID_PIXEL_HEIGHT          0xBAu
#define MKV_ID_DISPLAY_WIDTH         0x54B0u
#define MKV_ID_DISPLAY_HEIGHT        0x54BAu
#define MKV_ID_DISPLAY_UNIT          0x54B2u

#define MKV_ID_AUDIO                 0xE1u
#define MKV_ID_SAMPLING_FREQ         0xB5u
#define MKV_ID_OUTPUT_SAMPLING_FREQ  0x78B5u
#define MKV_ID_CHANNELS              0x9Fu
#define MKV_ID_BIT_DEPTH             0x6264u

#define MKV_ID_CLUSTER               0x1F43B675u
#define MKV_ID_CLUSTER_TIMESTAMP     0xE7u
#define MKV_ID_CLUSTER_POSITION      0xA7u
#define MKV_ID_CLUSTER_PREV_SIZE     0xABu
#define MKV_ID_SIMPLE_BLOCK          0xA3u
#define MKV_ID_BLOCK_GROUP           0xA0u
#define MKV_ID_BLOCK                 0xA1u
#define MKV_ID_BLOCK_DURATION        0x9Bu
#define MKV_ID_REFERENCE_BLOCK       0xFBu

/* ---- Data structures ---- */

typedef struct MkvVint {
    QWORD value;
    DWORD width;
    DWORD is_unknown;
} MkvVint;

typedef struct MkvElementHeader {
    QWORD id;
    DWORD id_width;
    QWORD data_size;
    DWORD size_width;
    DWORD size_unknown;
    DWORD header_size;
    DWORD payload_offset;
    DWORD end_offset;
} MkvElementHeader;

typedef struct MkvEbmlHeader {
    DWORD valid;
    DWORD ebml_version;
    DWORD ebml_read_version;
    DWORD max_id_length;
    DWORD max_size_length;
    DWORD doc_type_version;
    DWORD doc_type_read_version;
    DWORD doc_type_kind;
    BYTE  doc_type[MKV_MAX_STR_SHORT];
} MkvEbmlHeader;

typedef struct MkvSegmentInfo {
    DWORD    valid;
    QWORD    timestamp_scale;
    DWORD    has_duration;
    double   duration;
    DWORD    has_date_utc;
    LONGLONG date_utc;
    DWORD    has_segment_uid;
    BYTE     segment_uid[16];
    BYTE     title[MKV_MAX_STR_LONG];
    BYTE     muxing_app[MKV_MAX_STR_LONG];
    BYTE     writing_app[MKV_MAX_STR_LONG];
} MkvSegmentInfo;

typedef struct MkvTrack {
    DWORD  valid;
    QWORD  track_number;
    QWORD  track_uid;
    DWORD  track_type;
    DWORD  flag_enabled;
    DWORD  flag_default;
    DWORD  flag_forced;
    DWORD  flag_lacing;
    QWORD  default_duration;
    BYTE   name[MKV_MAX_STR_LONG];
    BYTE   language[16];
    BYTE   codec_id[MKV_MAX_STR_SHORT];
    DWORD  codec_private_offset;
    DWORD  codec_private_size;
    /* Video settings */
    DWORD  has_video;
    DWORD  flag_interlaced;
    QWORD  pixel_width;
    QWORD  pixel_height;
    QWORD  display_width;
    QWORD  display_height;
    DWORD  display_unit;
    /* Audio settings */
    DWORD  has_audio;
    double sampling_frequency;
    double output_sampling_frequency;
    QWORD  channels;
    QWORD  bit_depth;
} MkvTrack;

typedef struct MkvClusterHeader {
    DWORD valid;
    DWORD offset;
    QWORD data_size;
    DWORD size_unknown;
    DWORD payload_offset;
    DWORD end_offset;
    QWORD timestamp;
    DWORD has_timestamp;
    QWORD position;
    DWORD has_position;
    QWORD prev_size;
    DWORD has_prev_size;
} MkvClusterHeader;

typedef struct MkvSimpleBlockHeader {
    DWORD valid;
    DWORD is_simple_block;
    QWORD track_number;
    DWORD track_vint_width;
    LONG  relative_timestamp;
    DWORD flags;
    DWORD keyframe;
    DWORD invisible;
    DWORD discardable;
    DWORD lacing;
    DWORD payload_offset;
    DWORD payload_size;
} MkvSimpleBlockHeader;

/* ---- Static state (avoids 64 KiB wasm32 stack limit) ---- */

static BYTE                 g_scratch[MKV_SCRATCH_BUFFER_SIZE];
static MkvVint              g_last_vint;
static MkvElementHeader     g_last_elem;
static MkvEbmlHeader        g_header;
static MkvSegmentInfo       g_info;
static MkvTrack             g_tracks[MKV_MAX_TRACKS];
static DWORD                g_track_count;
static DWORD                g_segment_valid;
static DWORD                g_segment_offset;
static DWORD                g_segment_payload_offset;
static QWORD                g_segment_size;
static DWORD                g_segment_size_unknown;
static DWORD                g_segment_end_offset;
static MkvClusterHeader     g_cluster;
static MkvSimpleBlockHeader g_block;

/* ---- Freestanding byte/string helpers (no libc imports) ---- */

static void mkv_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void mkv_copy(BYTE *dst, const BYTE *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = src[i];
    }
}

static int mkv_streq_lit(const BYTE *s, const char *lit) {
    DWORD i = 0u;
    while (s[i] != 0u && lit[i] != '\0') {
        if (s[i] != (BYTE)lit[i]) {
            return 0;
        }
        i++;
    }
    return (s[i] == 0u && lit[i] == '\0') ? 1 : 0;
}

static void mkv_set_str_lit(BYTE *dst, DWORD cap, const char *lit) {
    DWORD i = 0u;
    if (cap == 0u) {
        return;
    }
    while (i + 1u < cap && lit[i] != '\0') {
        dst[i] = (BYTE)lit[i];
        i++;
    }
    dst[i] = 0u;
}

static DWORD mkv_copy_cstr(BYTE *dst, DWORD dst_cap, const BYTE *src) {
    DWORD i = 0u;
    if (dst == NULL || dst_cap == 0u) {
        return 0u;
    }
    while (i + 1u < dst_cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static DWORD mkv_copy_ebml_string(const BYTE *src, DWORD len, BYTE *dst, DWORD cap) {
    DWORD n = len;
    DWORD i;
    if (cap == 0u) {
        return 0u;
    }
    /* RFC 8794 Section 7.4: ignore trailing NUL padding octets. */
    while (n > 0u && src[n - 1u] == 0u) {
        n--;
    }
    if (n >= cap) {
        n = cap - 1u;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
    dst[n] = 0u;
    return n;
}

static QWORD mkv_vint_unknown_sentinel(DWORD width) {
    if (width == 0u || width > 8u) {
        return 0ULL;
    }
    return (1ULL << (7u * width)) - 1ULL;
}

static int mkv_read_uint_be(const BYTE *buf, DWORD offset, DWORD len, QWORD *out) {
    QWORD v = 0ULL;
    DWORD i;
    if (out == NULL || len > 8u) {
        return MKV_ERR_INVALID_ARG;
    }
    for (i = 0u; i < len; i++) {
        v = (v << 8u) | (QWORD)buf[offset + i];
    }
    *out = v;
    return MKV_OK;
}

static int mkv_read_sint_be(const BYTE *buf, DWORD offset, DWORD len, LONGLONG *out) {
    QWORD v = 0ULL;
    DWORD i;
    if (out == NULL || len > 8u) {
        return MKV_ERR_INVALID_ARG;
    }
    if (len == 0u) {
        *out = 0;
        return MKV_OK;
    }
    if ((buf[offset] & 0x80u) != 0u) {
        v = 0xFFFFFFFFFFFFFFFFULL;
    }
    for (i = 0u; i < len; i++) {
        v = (v << 8u) | (QWORD)buf[offset + i];
    }
    *out = (LONGLONG)v;
    return MKV_OK;
}

static int mkv_read_float_be(const BYTE *buf, DWORD offset, DWORD len, double *out) {
    if (out == NULL) {
        return MKV_ERR_INVALID_ARG;
    }
    if (len == 0u) {
        *out = 0.0;
        return MKV_OK;
    }
    if (len == 4u) {
        union {
            DWORD u;
            float f;
        } conv;
        conv.u = ((DWORD)buf[offset] << 24u) |
                 ((DWORD)buf[offset + 1u] << 16u) |
                 ((DWORD)buf[offset + 2u] << 8u) |
                 (DWORD)buf[offset + 3u];
        *out = (double)conv.f;
        return MKV_OK;
    }
    if (len == 8u) {
        union {
            QWORD u;
            double d;
        } conv;
        QWORD hi = ((QWORD)buf[offset] << 24u) |
                   ((QWORD)buf[offset + 1u] << 16u) |
                   ((QWORD)buf[offset + 2u] << 8u) |
                   (QWORD)buf[offset + 3u];
        QWORD lo = ((QWORD)buf[offset + 4u] << 24u) |
                   ((QWORD)buf[offset + 5u] << 16u) |
                   ((QWORD)buf[offset + 6u] << 8u) |
                   (QWORD)buf[offset + 7u];
        conv.u = (hi << 32u) | lo;
        *out = conv.d;
        return MKV_OK;
    }
    return MKV_ERR_BAD_FLOAT;
}

/* ---- VINT helpers (RFC 8794 Sections 4, 5, 6) ---- */

/*
 * Return the total octet width (1..8) of an EBML VINT from its leading byte.
 * Returns 0 if leading_byte == 0 (invalid per RFC 8794).
 */
static DWORD mkv_vint_width_from_byte(BYTE leading_byte) {
    DWORD width = 1u;
    DWORD mask = 0x80u;
    if (leading_byte == 0u) {
        return 0u;
    }
    while ((leading_byte & mask) == 0u) {
        mask >>= 1u;
        width++;
    }
    return width;
}

static int mkv_decode_vint_raw(
    const BYTE *buf,
    DWORD buf_len,
    DWORD offset,
    DWORD keep_marker,
    MkvVint *out
) {
    DWORD width;
    DWORD i;
    QWORD value;
    BYTE first;

    if (buf == NULL || out == NULL) {
        return MKV_ERR_INVALID_ARG;
    }
    if (offset >= buf_len) {
        return MKV_ERR_TRUNCATED;
    }
    first = buf[offset];
    width = mkv_vint_width_from_byte(first);
    if (width == 0u || width > 8u) {
        return MKV_ERR_BAD_VINT;
    }
    if (offset + width > buf_len || offset + width < offset) {
        return MKV_ERR_TRUNCATED;
    }

    if (keep_marker) {
        value = (QWORD)first;
    } else {
        BYTE data_mask = (BYTE)(0xFFu >> width);
        value = (QWORD)(first & data_mask);
    }
    for (i = 1u; i < width; i++) {
        value = (value << 8u) | (QWORD)buf[offset + i];
    }

    out->value = value;
    out->width = width;
    if (keep_marker) {
        out->is_unknown = 0u;
    } else {
        out->is_unknown = (value == mkv_vint_unknown_sentinel(width)) ? 1u : 0u;
    }
    return MKV_OK;
}

static int mkv_decode_elem_header(
    const BYTE *buf,
    DWORD buf_len,
    DWORD offset,
    DWORD limit_end,
    MkvElementHeader *out
) {
    MkvVint id_vint;
    MkvVint sz_vint;
    DWORD bound;
    DWORD payload_off;
    DWORD end_off;
    int rc;

    if (buf == NULL || out == NULL) {
        return MKV_ERR_INVALID_ARG;
    }
    bound = (limit_end <= buf_len) ? limit_end : buf_len;
    if (offset >= bound) {
        return MKV_ERR_TRUNCATED;
    }

    rc = mkv_decode_vint_raw(buf, bound, offset, 1u, &id_vint);
    if (rc != MKV_OK) {
        return rc;
    }
    /* RFC 8794 Section 5: VINT_DATA of Element ID cannot be all 0s or all 1s. */
    {
        QWORD marker_bit = 1ULL << (7u * id_vint.width);
        QWORD data_bits = id_vint.value & (marker_bit - 1ULL);
        if (data_bits == 0ULL || data_bits == (marker_bit - 1ULL)) {
            return MKV_ERR_BAD_ID;
        }
    }

    rc = mkv_decode_vint_raw(buf, bound, offset + id_vint.width, 0u, &sz_vint);
    if (rc != MKV_OK) {
        return rc;
    }

    payload_off = offset + id_vint.width + sz_vint.width;
    if (payload_off < offset || payload_off > bound) {
        return MKV_ERR_OVERFLOW;
    }

    if (sz_vint.is_unknown) {
        end_off = bound;
    } else {
        if (sz_vint.value > (QWORD)(bound - payload_off)) {
            end_off = bound;
            /* Caller checks data_size vs available bytes when strict. */
        } else {
            end_off = payload_off + (DWORD)sz_vint.value;
        }
    }

    out->id = id_vint.value;
    out->id_width = id_vint.width;
    out->data_size = sz_vint.value;
    out->size_width = sz_vint.width;
    out->size_unknown = sz_vint.is_unknown;
    out->header_size = id_vint.width + sz_vint.width;
    out->payload_offset = payload_off;
    out->end_offset = end_off;
    return MKV_OK;
}

static int mkv_elem_fits(const MkvElementHeader *h, DWORD bound) {
    if (h->size_unknown) {
        return 1;
    }
    return (h->data_size <= (QWORD)(bound - h->payload_offset)) ? 1 : 0;
}

/* ---- Internal section parsers ---- */

static void mkv_init_ebml_header_defaults(MkvEbmlHeader *hdr) {
    mkv_zero(hdr, sizeof(*hdr));
    hdr->ebml_version = 1u;
    hdr->ebml_read_version = 1u;
    hdr->max_id_length = 4u;
    hdr->max_size_length = 8u;
    hdr->doc_type_version = 1u;
    hdr->doc_type_read_version = 1u;
    hdr->doc_type_kind = MKV_DOCTYPE_UNKNOWN;
}

static int mkv_parse_ebml_header_body(
    const BYTE *buf,
    DWORD buf_len,
    DWORD start,
    DWORD end,
    MkvEbmlHeader *hdr
) {
    DWORD pos = start;
    mkv_init_ebml_header_defaults(hdr);

    while (pos < end) {
        MkvElementHeader el;
        QWORD uval = 0ULL;
        int rc = mkv_decode_elem_header(buf, buf_len, pos, end, &el);
        if (rc != MKV_OK) {
            return rc;
        }
        if (el.size_unknown || !mkv_elem_fits(&el, end)) {
            return MKV_ERR_TRUNCATED;
        }

        switch (el.id) {
            case EBML_ID_VERSION:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                hdr->ebml_version = (DWORD)uval;
                break;
            case EBML_ID_READ_VERSION:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                hdr->ebml_read_version = (DWORD)uval;
                break;
            case EBML_ID_MAX_ID_LENGTH:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                hdr->max_id_length = (DWORD)uval;
                break;
            case EBML_ID_MAX_SIZE_LENGTH:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                hdr->max_size_length = (DWORD)uval;
                break;
            case EBML_ID_DOC_TYPE:
                mkv_copy_ebml_string(
                    buf + el.payload_offset,
                    (DWORD)el.data_size,
                    hdr->doc_type,
                    MKV_MAX_STR_SHORT
                );
                if (mkv_streq_lit(hdr->doc_type, "matroska")) {
                    hdr->doc_type_kind = MKV_DOCTYPE_MATROSKA;
                } else if (mkv_streq_lit(hdr->doc_type, "webm")) {
                    hdr->doc_type_kind = MKV_DOCTYPE_WEBM;
                } else {
                    hdr->doc_type_kind = MKV_DOCTYPE_UNKNOWN;
                }
                break;
            case EBML_ID_DOC_TYPE_VERSION:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                hdr->doc_type_version = (DWORD)uval;
                break;
            case EBML_ID_DOC_TYPE_READ_VER:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                hdr->doc_type_read_version = (DWORD)uval;
                break;
            default:
                /* Skip Void, CRC-32, or unknown extension elements. */
                break;
        }
        pos = el.end_offset;
    }

    hdr->valid = 1u;
    return MKV_OK;
}

static void mkv_init_info_defaults(MkvSegmentInfo *info) {
    mkv_zero(info, sizeof(*info));
    info->timestamp_scale = MKV_DEFAULT_TIMESTAMP_SCALE;
}

static int mkv_parse_info_body(
    const BYTE *buf,
    DWORD buf_len,
    DWORD start,
    DWORD end,
    MkvSegmentInfo *info
) {
    DWORD pos = start;
    mkv_init_info_defaults(info);

    while (pos < end) {
        MkvElementHeader el;
        QWORD uval = 0ULL;
        LONGLONG sval = 0;
        double fval = 0.0;
        int rc = mkv_decode_elem_header(buf, buf_len, pos, end, &el);
        if (rc != MKV_OK) {
            return rc;
        }
        if (el.size_unknown || !mkv_elem_fits(&el, end)) {
            return MKV_ERR_TRUNCATED;
        }

        switch (el.id) {
            case MKV_ID_TIMESTAMP_SCALE:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                if (uval > 0ULL) {
                    info->timestamp_scale = uval;
                }
                break;
            case MKV_ID_DURATION:
                rc = mkv_read_float_be(buf, el.payload_offset, (DWORD)el.data_size, &fval);
                if (rc != MKV_OK) return rc;
                info->duration = fval;
                info->has_duration = 1u;
                break;
            case MKV_ID_DATE_UTC:
                rc = mkv_read_sint_be(buf, el.payload_offset, (DWORD)el.data_size, &sval);
                if (rc != MKV_OK) return rc;
                info->date_utc = sval;
                info->has_date_utc = 1u;
                break;
            case MKV_ID_SEGMENT_UID:
                if (el.data_size == 16ULL) {
                    mkv_copy(info->segment_uid, buf + el.payload_offset, 16u);
                    info->has_segment_uid = 1u;
                }
                break;
            case MKV_ID_TITLE:
                mkv_copy_ebml_string(
                    buf + el.payload_offset,
                    (DWORD)el.data_size,
                    info->title,
                    MKV_MAX_STR_LONG
                );
                break;
            case MKV_ID_MUXING_APP:
                mkv_copy_ebml_string(
                    buf + el.payload_offset,
                    (DWORD)el.data_size,
                    info->muxing_app,
                    MKV_MAX_STR_LONG
                );
                break;
            case MKV_ID_WRITING_APP:
                mkv_copy_ebml_string(
                    buf + el.payload_offset,
                    (DWORD)el.data_size,
                    info->writing_app,
                    MKV_MAX_STR_LONG
                );
                break;
            default:
                break;
        }
        pos = el.end_offset;
    }

    info->valid = 1u;
    return MKV_OK;
}

static void mkv_init_track_defaults(MkvTrack *tr) {
    mkv_zero(tr, sizeof(*tr));
    tr->flag_enabled = 1u;
    tr->flag_default = 1u;
    tr->flag_lacing = 1u;
    mkv_set_str_lit(tr->language, 16u, "eng");
    tr->sampling_frequency = MKV_DEFAULT_SAMPLING_FREQ;
    tr->channels = 1ULL;
}

static int mkv_parse_video_body(
    const BYTE *buf,
    DWORD buf_len,
    DWORD start,
    DWORD end,
    MkvTrack *tr
) {
    DWORD pos = start;
    tr->has_video = 1u;

    while (pos < end) {
        MkvElementHeader el;
        QWORD uval = 0ULL;
        int rc = mkv_decode_elem_header(buf, buf_len, pos, end, &el);
        if (rc != MKV_OK) {
            return rc;
        }
        if (el.size_unknown || !mkv_elem_fits(&el, end)) {
            return MKV_ERR_TRUNCATED;
        }

        switch (el.id) {
            case MKV_ID_FLAG_INTERLACED:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->flag_interlaced = (DWORD)uval;
                break;
            case MKV_ID_PIXEL_WIDTH:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->pixel_width = uval;
                break;
            case MKV_ID_PIXEL_HEIGHT:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->pixel_height = uval;
                break;
            case MKV_ID_DISPLAY_WIDTH:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->display_width = uval;
                break;
            case MKV_ID_DISPLAY_HEIGHT:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->display_height = uval;
                break;
            case MKV_ID_DISPLAY_UNIT:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->display_unit = (DWORD)uval;
                break;
            default:
                break;
        }
        pos = el.end_offset;
    }

    return MKV_OK;
}

static int mkv_parse_audio_body(
    const BYTE *buf,
    DWORD buf_len,
    DWORD start,
    DWORD end,
    MkvTrack *tr
) {
    DWORD pos = start;
    tr->has_audio = 1u;

    while (pos < end) {
        MkvElementHeader el;
        QWORD uval = 0ULL;
        double fval = 0.0;
        int rc = mkv_decode_elem_header(buf, buf_len, pos, end, &el);
        if (rc != MKV_OK) {
            return rc;
        }
        if (el.size_unknown || !mkv_elem_fits(&el, end)) {
            return MKV_ERR_TRUNCATED;
        }

        switch (el.id) {
            case MKV_ID_SAMPLING_FREQ:
                rc = mkv_read_float_be(buf, el.payload_offset, (DWORD)el.data_size, &fval);
                if (rc != MKV_OK) return rc;
                tr->sampling_frequency = fval;
                break;
            case MKV_ID_OUTPUT_SAMPLING_FREQ:
                rc = mkv_read_float_be(buf, el.payload_offset, (DWORD)el.data_size, &fval);
                if (rc != MKV_OK) return rc;
                tr->output_sampling_frequency = fval;
                break;
            case MKV_ID_CHANNELS:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->channels = uval;
                break;
            case MKV_ID_BIT_DEPTH:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->bit_depth = uval;
                break;
            default:
                break;
        }
        pos = el.end_offset;
    }

    return MKV_OK;
}

static int mkv_parse_track_entry_body(
    const BYTE *buf,
    DWORD buf_len,
    DWORD start,
    DWORD end,
    MkvTrack *tr
) {
    DWORD pos = start;
    mkv_init_track_defaults(tr);

    while (pos < end) {
        MkvElementHeader el;
        QWORD uval = 0ULL;
        int rc = mkv_decode_elem_header(buf, buf_len, pos, end, &el);
        if (rc != MKV_OK) {
            return rc;
        }
        if (el.size_unknown || !mkv_elem_fits(&el, end)) {
            return MKV_ERR_TRUNCATED;
        }

        switch (el.id) {
            case MKV_ID_TRACK_NUMBER:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->track_number = uval;
                break;
            case MKV_ID_TRACK_UID:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->track_uid = uval;
                break;
            case MKV_ID_TRACK_TYPE:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->track_type = (DWORD)uval;
                break;
            case MKV_ID_FLAG_ENABLED:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->flag_enabled = (DWORD)uval;
                break;
            case MKV_ID_FLAG_DEFAULT:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->flag_default = (DWORD)uval;
                break;
            case MKV_ID_FLAG_FORCED:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->flag_forced = (DWORD)uval;
                break;
            case MKV_ID_FLAG_LACING:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->flag_lacing = (DWORD)uval;
                break;
            case MKV_ID_DEFAULT_DURATION:
                rc = mkv_read_uint_be(buf, el.payload_offset, (DWORD)el.data_size, &uval);
                if (rc != MKV_OK) return rc;
                tr->default_duration = uval;
                break;
            case MKV_ID_TRACK_NAME:
                mkv_copy_ebml_string(
                    buf + el.payload_offset,
                    (DWORD)el.data_size,
                    tr->name,
                    MKV_MAX_STR_LONG
                );
                break;
            case MKV_ID_LANGUAGE:
                mkv_copy_ebml_string(
                    buf + el.payload_offset,
                    (DWORD)el.data_size,
                    tr->language,
                    16u
                );
                break;
            case MKV_ID_CODEC_ID:
                mkv_copy_ebml_string(
                    buf + el.payload_offset,
                    (DWORD)el.data_size,
                    tr->codec_id,
                    MKV_MAX_STR_SHORT
                );
                break;
            case MKV_ID_CODEC_PRIVATE:
                tr->codec_private_offset = el.payload_offset;
                tr->codec_private_size = (DWORD)el.data_size;
                break;
            case MKV_ID_VIDEO:
                rc = mkv_parse_video_body(buf, buf_len, el.payload_offset, el.end_offset, tr);
                if (rc != MKV_OK) return rc;
                break;
            case MKV_ID_AUDIO:
                rc = mkv_parse_audio_body(buf, buf_len, el.payload_offset, el.end_offset, tr);
                if (rc != MKV_OK) return rc;
                break;
            default:
                break;
        }
        pos = el.end_offset;
    }

    tr->valid = 1u;
    return MKV_OK;
}

static int mkv_parse_tracks_body(
    const BYTE *buf,
    DWORD buf_len,
    DWORD start,
    DWORD end
) {
    DWORD pos = start;
    g_track_count = 0u;
    mkv_zero(g_tracks, sizeof(g_tracks));

    while (pos < end) {
        MkvElementHeader el;
        int rc = mkv_decode_elem_header(buf, buf_len, pos, end, &el);
        if (rc != MKV_OK) {
            return rc;
        }
        if (el.size_unknown || !mkv_elem_fits(&el, end)) {
            return MKV_ERR_TRUNCATED;
        }
        if (el.id == MKV_ID_TRACK_ENTRY) {
            if (g_track_count >= MKV_MAX_TRACKS) {
                return MKV_ERR_CAPACITY;
            }
            rc = mkv_parse_track_entry_body(
                buf,
                buf_len,
                el.payload_offset,
                el.end_offset,
                &g_tracks[g_track_count]
            );
            if (rc != MKV_OK) {
                return rc;
            }
            g_track_count++;
        }
        pos = el.end_offset;
    }

    return MKV_OK;
}

static int mkv_parse_block_payload(
    const BYTE *buf,
    DWORD buf_len,
    DWORD payload_offset,
    DWORD payload_size,
    DWORD is_simple_block,
    MkvSimpleBlockHeader *out
) {
    MkvVint track_vint;
    DWORD pos;
    WORD raw_ts;
    int16_t rel_ts;
    BYTE flags;
    int rc;

    mkv_zero(out, sizeof(*out));
    if (buf == NULL) {
        return MKV_ERR_INVALID_ARG;
    }
    if (payload_offset > buf_len || payload_size > buf_len - payload_offset) {
        return MKV_ERR_TRUNCATED;
    }
    if (payload_size < 4u) {
        return MKV_ERR_TRUNCATED;
    }

    rc = mkv_decode_vint_raw(buf, payload_offset + payload_size, payload_offset, 0u, &track_vint);
    if (rc != MKV_OK) {
        return rc;
    }
    if (track_vint.is_unknown) {
        return MKV_ERR_BAD_VINT;
    }

    pos = payload_offset + track_vint.width;
    if (pos + 3u > payload_offset + payload_size) {
        return MKV_ERR_TRUNCATED;
    }

    raw_ts = (WORD)(((WORD)buf[pos] << 8u) | (WORD)buf[pos + 1u]);
    rel_ts = (int16_t)raw_ts;
    flags = buf[pos + 2u];
    pos += 3u;

    out->valid = 1u;
    out->is_simple_block = is_simple_block ? 1u : 0u;
    out->track_number = track_vint.value;
    out->track_vint_width = track_vint.width;
    out->relative_timestamp = (LONG)rel_ts;
    out->flags = (DWORD)flags;
    out->keyframe = (is_simple_block && (flags & MKV_BLOCK_FLAG_KEYFRAME) != 0u) ? 1u : 0u;
    out->invisible = ((flags & MKV_BLOCK_FLAG_INVISIBLE) != 0u) ? 1u : 0u;
    out->discardable = (is_simple_block && (flags & MKV_BLOCK_FLAG_DISCARDABLE) != 0u) ? 1u : 0u;
    out->lacing = (DWORD)((flags & MKV_BLOCK_FLAG_LACING_MASK) >> 1u);
    out->payload_offset = pos;
    out->payload_size = (payload_offset + payload_size) - pos;
    return MKV_OK;
}

static int mkv_parse_cluster_at(
    const BYTE *buf,
    DWORD buf_len,
    DWORD offset,
    DWORD limit_end,
    MkvClusterHeader *cl
) {
    MkvElementHeader el;
    DWORD pos;
    int rc;

    mkv_zero(cl, sizeof(*cl));
    rc = mkv_decode_elem_header(buf, buf_len, offset, limit_end, &el);
    if (rc != MKV_OK) {
        return rc;
    }
    if (el.id != MKV_ID_CLUSTER) {
        return MKV_ERR_NOT_CLUSTER;
    }

    cl->valid = 1u;
    cl->offset = offset;
    cl->data_size = el.data_size;
    cl->size_unknown = el.size_unknown;
    cl->payload_offset = el.payload_offset;
    cl->end_offset = el.end_offset;

    pos = el.payload_offset;
    while (pos < el.end_offset) {
        MkvElementHeader child;
        QWORD uval = 0ULL;
        rc = mkv_decode_elem_header(buf, buf_len, pos, el.end_offset, &child);
        if (rc != MKV_OK) {
            break;
        }
        /* Stop at a sibling Cluster or top-level header inside unknown-size cluster. */
        if (el.size_unknown &&
            (child.id == MKV_ID_CLUSTER || child.id == MKV_ID_INFO ||
             child.id == MKV_ID_TRACKS || child.id == EBML_ID_EBML)) {
            cl->end_offset = pos;
            break;
        }
        if (child.id == MKV_ID_CLUSTER_TIMESTAMP) {
            if (!child.size_unknown && mkv_elem_fits(&child, el.end_offset)) {
                if (mkv_read_uint_be(buf, child.payload_offset, (DWORD)child.data_size, &uval) == MKV_OK) {
                    cl->timestamp = uval;
                    cl->has_timestamp = 1u;
                }
            }
        } else if (child.id == MKV_ID_CLUSTER_POSITION) {
            if (!child.size_unknown && mkv_elem_fits(&child, el.end_offset)) {
                if (mkv_read_uint_be(buf, child.payload_offset, (DWORD)child.data_size, &uval) == MKV_OK) {
                    cl->position = uval;
                    cl->has_position = 1u;
                }
            }
        } else if (child.id == MKV_ID_CLUSTER_PREV_SIZE) {
            if (!child.size_unknown && mkv_elem_fits(&child, el.end_offset)) {
                if (mkv_read_uint_be(buf, child.payload_offset, (DWORD)child.data_size, &uval) == MKV_OK) {
                    cl->prev_size = uval;
                    cl->has_prev_size = 1u;
                }
            }
        } else if (child.id == MKV_ID_SIMPLE_BLOCK || child.id == MKV_ID_BLOCK_GROUP) {
            /* Metadata precedes blocks in standard clusters. */
            break;
        }
        if (child.size_unknown || !mkv_elem_fits(&child, el.end_offset)) {
            break;
        }
        pos = child.end_offset;
    }

    return MKV_OK;
}

/* ---- Exported ABI ---- */

WASM_EXPORT DWORD mkv_abi_version(void) {
    return MKV_ABI_VERSION;
}

WASM_EXPORT BYTE *mkv_get_buffer(void) {
    return g_scratch;
}

WASM_EXPORT DWORD mkv_get_buffer_size(void) {
    return MKV_SCRATCH_BUFFER_SIZE;
}

WASM_EXPORT void mkv_reset(void) {
    mkv_zero(&g_last_vint, sizeof(g_last_vint));
    mkv_zero(&g_last_elem, sizeof(g_last_elem));
    mkv_zero(&g_header, sizeof(g_header));
    mkv_zero(&g_info, sizeof(g_info));
    mkv_zero(g_tracks, sizeof(g_tracks));
    g_track_count = 0u;
    g_segment_valid = 0u;
    g_segment_offset = 0u;
    g_segment_payload_offset = 0u;
    g_segment_size = 0ULL;
    g_segment_size_unknown = 0u;
    g_segment_end_offset = 0u;
    mkv_zero(&g_cluster, sizeof(g_cluster));
    mkv_zero(&g_block, sizeof(g_block));
}

/* ---- VINT public API ---- */

WASM_EXPORT DWORD mkv_vint_leading_zero_width(BYTE first_byte) {
    return mkv_vint_width_from_byte(first_byte);
}

WASM_EXPORT QWORD mkv_vint_unknown_size_sentinel(DWORD width) {
    return mkv_vint_unknown_sentinel(width);
}

WASM_EXPORT LONG mkv_vint_decode_id(const BYTE *buf, DWORD buf_len, DWORD offset) {
    int rc = mkv_decode_vint_raw(buf, buf_len, offset, 1u, &g_last_vint);
    return rc;
}

WASM_EXPORT LONG mkv_vint_decode_size(const BYTE *buf, DWORD buf_len, DWORD offset) {
    int rc = mkv_decode_vint_raw(buf, buf_len, offset, 0u, &g_last_vint);
    return rc;
}

WASM_EXPORT QWORD mkv_vint_last_value(void) {
    return g_last_vint.value;
}

WASM_EXPORT DWORD mkv_vint_last_width(void) {
    return g_last_vint.width;
}

WASM_EXPORT DWORD mkv_vint_last_is_unknown(void) {
    return g_last_vint.is_unknown;
}

/*
 * Encode an EBML Element ID (with marker bit already set in id) into out.
 * Returns number of bytes written (1..8) on success, or negative MKV_ERR_*.
 */
WASM_EXPORT LONG mkv_vint_encode_id(QWORD id, BYTE *out, DWORD out_cap) {
    DWORD width = 1u;
    QWORD max_for_width;
    DWORD i;

    if (out == NULL || id == 0ULL) {
        return MKV_ERR_INVALID_ARG;
    }
    while (width < 8u) {
        max_for_width = (1ULL << (8u * width)) - 1ULL;
        if (id <= max_for_width) {
            break;
        }
        width++;
    }
    if (width > out_cap) {
        return MKV_ERR_OVERFLOW;
    }
    /* Verify marker bit is present at bit position (7 * width). */
    {
        QWORD marker = 1ULL << (7u * width);
        QWORD data_mask = marker - 1ULL;
        if ((id & marker) == 0ULL || (id & ~(marker | data_mask)) != 0ULL) {
            return MKV_ERR_BAD_ID;
        }
        if ((id & data_mask) == 0ULL || (id & data_mask) == data_mask) {
            return MKV_ERR_BAD_ID;
        }
    }
    for (i = 0u; i < width; i++) {
        out[width - 1u - i] = (BYTE)((id >> (8u * i)) & 0xFFu);
    }
    return (LONG)width;
}

/*
 * Encode an EBML Data Size VINT into out.
 * If is_unknown != 0, encodes the unknown-size sentinel for min_width (or 1).
 * Returns number of bytes written (1..8) on success, or negative MKV_ERR_*.
 */
WASM_EXPORT LONG mkv_vint_encode_size(
    QWORD value,
    DWORD min_width,
    DWORD is_unknown,
    BYTE *out,
    DWORD out_cap
) {
    DWORD width;
    QWORD marker;
    QWORD sentinel;
    QWORD encoded;
    DWORD i;

    if (out == NULL) {
        return MKV_ERR_INVALID_ARG;
    }
    if (min_width > 8u) {
        return MKV_ERR_INVALID_ARG;
    }
    width = (min_width == 0u) ? 1u : min_width;

    if (is_unknown) {
        sentinel = mkv_vint_unknown_sentinel(width);
        marker = 1ULL << (7u * width);
        encoded = marker | sentinel;
    } else {
        while (width <= 8u) {
            sentinel = mkv_vint_unknown_sentinel(width);
            if (value < sentinel) {
                break;
            }
            width++;
        }
        if (width > 8u) {
            return MKV_ERR_BAD_SIZE;
        }
        marker = 1ULL << (7u * width);
        encoded = marker | value;
    }

    if (width > out_cap) {
        return MKV_ERR_OVERFLOW;
    }
    for (i = 0u; i < width; i++) {
        out[width - 1u - i] = (BYTE)((encoded >> (8u * i)) & 0xFFu);
    }
    return (LONG)width;
}

/* ---- Element header API ---- */

WASM_EXPORT LONG mkv_elem_decode(const BYTE *buf, DWORD buf_len, DWORD offset) {
    return mkv_decode_elem_header(buf, buf_len, offset, buf_len, &g_last_elem);
}

WASM_EXPORT QWORD mkv_elem_id(void)             { return g_last_elem.id; }
WASM_EXPORT DWORD mkv_elem_id_width(void)       { return g_last_elem.id_width; }
WASM_EXPORT QWORD mkv_elem_data_size(void)      { return g_last_elem.data_size; }
WASM_EXPORT DWORD mkv_elem_size_width(void)     { return g_last_elem.size_width; }
WASM_EXPORT DWORD mkv_elem_size_unknown(void)   { return g_last_elem.size_unknown; }
WASM_EXPORT DWORD mkv_elem_header_size(void)    { return g_last_elem.header_size; }
WASM_EXPORT DWORD mkv_elem_payload_offset(void) { return g_last_elem.payload_offset; }
WASM_EXPORT DWORD mkv_elem_end_offset(void)     { return g_last_elem.end_offset; }

/* ---- EBML Header API ---- */

WASM_EXPORT LONG mkv_parse_ebml_header(const BYTE *buf, DWORD buf_len, DWORD offset) {
    MkvElementHeader el;
    int rc = mkv_decode_elem_header(buf, buf_len, offset, buf_len, &el);
    if (rc != MKV_OK) {
        return rc;
    }
    if (el.id != EBML_ID_EBML) {
        return MKV_ERR_NOT_EBML;
    }
    if (el.size_unknown || !mkv_elem_fits(&el, buf_len)) {
        return MKV_ERR_TRUNCATED;
    }
    g_last_elem = el;
    return mkv_parse_ebml_header_body(buf, buf_len, el.payload_offset, el.end_offset, &g_header);
}

WASM_EXPORT DWORD mkv_header_valid(void)                  { return g_header.valid; }
WASM_EXPORT DWORD mkv_header_ebml_version(void)           { return g_header.ebml_version; }
WASM_EXPORT DWORD mkv_header_ebml_read_version(void)      { return g_header.ebml_read_version; }
WASM_EXPORT DWORD mkv_header_max_id_length(void)          { return g_header.max_id_length; }
WASM_EXPORT DWORD mkv_header_max_size_length(void)        { return g_header.max_size_length; }
WASM_EXPORT DWORD mkv_header_doc_type_version(void)       { return g_header.doc_type_version; }
WASM_EXPORT DWORD mkv_header_doc_type_read_version(void)  { return g_header.doc_type_read_version; }
WASM_EXPORT DWORD mkv_header_doc_type_kind(void)          { return g_header.doc_type_kind; }
WASM_EXPORT DWORD mkv_header_get_doc_type(BYTE *out, DWORD cap) {
    return mkv_copy_cstr(out, cap, g_header.doc_type);
}

/* ---- Full container header parser (EBML Header + Segment + Info + Tracks) ---- */

WASM_EXPORT LONG mkv_parse_container(const BYTE *buf, DWORD buf_len) {
    MkvElementHeader el;
    DWORD pos = 0u;
    DWORD seg_end;
    int rc;

    mkv_reset();
    if (buf == NULL || buf_len == 0u) {
        return MKV_ERR_INVALID_ARG;
    }

    /* 1. EBML Header */
    rc = mkv_decode_elem_header(buf, buf_len, pos, buf_len, &el);
    if (rc != MKV_OK) {
        return rc;
    }
    if (el.id != EBML_ID_EBML) {
        return MKV_ERR_NOT_EBML;
    }
    if (el.size_unknown || !mkv_elem_fits(&el, buf_len)) {
        return MKV_ERR_TRUNCATED;
    }
    rc = mkv_parse_ebml_header_body(buf, buf_len, el.payload_offset, el.end_offset, &g_header);
    if (rc != MKV_OK) {
        return rc;
    }
    pos = el.end_offset;

    /* 2. Locate Segment (skip optional Void/CRC-32 padding) */
    while (pos < buf_len) {
        rc = mkv_decode_elem_header(buf, buf_len, pos, buf_len, &el);
        if (rc != MKV_OK) {
            return rc;
        }
        if (el.id == MKV_ID_SEGMENT) {
            break;
        }
        if (el.id == EBML_ID_VOID || el.id == EBML_ID_CRC32) {
            if (el.size_unknown || !mkv_elem_fits(&el, buf_len)) {
                return MKV_ERR_TRUNCATED;
            }
            pos = el.end_offset;
            continue;
        }
        return MKV_ERR_NOT_SEGMENT;
    }
    if (pos >= buf_len || el.id != MKV_ID_SEGMENT) {
        return MKV_ERR_NOT_SEGMENT;
    }

    g_segment_valid = 1u;
    g_segment_offset = pos;
    g_segment_payload_offset = el.payload_offset;
    g_segment_size = el.data_size;
    g_segment_size_unknown = el.size_unknown;
    g_segment_end_offset = el.end_offset;
    seg_end = el.end_offset;

    /* 3. Walk Segment children for Info, Tracks, and first Cluster header */
    pos = el.payload_offset;
    while (pos < seg_end) {
        MkvElementHeader child;
        rc = mkv_decode_elem_header(buf, buf_len, pos, seg_end, &child);
        if (rc != MKV_OK) {
            break;
        }
        if (child.id == MKV_ID_INFO) {
            if (child.size_unknown || !mkv_elem_fits(&child, seg_end)) {
                return MKV_ERR_TRUNCATED;
            }
            rc = mkv_parse_info_body(buf, buf_len, child.payload_offset, child.end_offset, &g_info);
            if (rc != MKV_OK) {
                return rc;
            }
        } else if (child.id == MKV_ID_TRACKS) {
            if (child.size_unknown || !mkv_elem_fits(&child, seg_end)) {
                return MKV_ERR_TRUNCATED;
            }
            rc = mkv_parse_tracks_body(buf, buf_len, child.payload_offset, child.end_offset);
            if (rc != MKV_OK) {
                return rc;
            }
        } else if (child.id == MKV_ID_CLUSTER) {
            if (!g_cluster.valid) {
                (void)mkv_parse_cluster_at(buf, buf_len, pos, seg_end, &g_cluster);
            }
            if (child.size_unknown || !mkv_elem_fits(&child, seg_end)) {
                break;
            }
        } else if (child.size_unknown || !mkv_elem_fits(&child, seg_end)) {
            break;
        }
        pos = child.end_offset;
    }

    return MKV_OK;
}

/* ---- Standalone Info / Tracks / Cluster / SimpleBlock API ---- */

WASM_EXPORT LONG mkv_parse_info(const BYTE *buf, DWORD buf_len, DWORD offset) {
    MkvElementHeader el;
    int rc = mkv_decode_elem_header(buf, buf_len, offset, buf_len, &el);
    if (rc != MKV_OK) return rc;
    if (el.id != MKV_ID_INFO) return MKV_ERR_NOT_INFO;
    if (el.size_unknown || !mkv_elem_fits(&el, buf_len)) return MKV_ERR_TRUNCATED;
    g_last_elem = el;
    return mkv_parse_info_body(buf, buf_len, el.payload_offset, el.end_offset, &g_info);
}

WASM_EXPORT LONG mkv_parse_tracks(const BYTE *buf, DWORD buf_len, DWORD offset) {
    MkvElementHeader el;
    int rc = mkv_decode_elem_header(buf, buf_len, offset, buf_len, &el);
    if (rc != MKV_OK) return rc;
    if (el.id != MKV_ID_TRACKS) return MKV_ERR_NOT_TRACKS;
    if (el.size_unknown || !mkv_elem_fits(&el, buf_len)) return MKV_ERR_TRUNCATED;
    g_last_elem = el;
    return mkv_parse_tracks_body(buf, buf_len, el.payload_offset, el.end_offset);
}

WASM_EXPORT LONG mkv_parse_cluster(const BYTE *buf, DWORD buf_len, DWORD offset) {
    return mkv_parse_cluster_at(buf, buf_len, offset, buf_len, &g_cluster);
}

WASM_EXPORT LONG mkv_parse_simple_block_element(const BYTE *buf, DWORD buf_len, DWORD offset) {
    MkvElementHeader el;
    int rc = mkv_decode_elem_header(buf, buf_len, offset, buf_len, &el);
    if (rc != MKV_OK) return rc;
    if (el.id != MKV_ID_SIMPLE_BLOCK && el.id != MKV_ID_BLOCK) {
        return MKV_ERR_NOT_BLOCK;
    }
    if (el.size_unknown || !mkv_elem_fits(&el, buf_len)) {
        return MKV_ERR_TRUNCATED;
    }
    g_last_elem = el;
    return mkv_parse_block_payload(
        buf,
        buf_len,
        el.payload_offset,
        (DWORD)el.data_size,
        (el.id == MKV_ID_SIMPLE_BLOCK) ? 1u : 0u,
        &g_block
    );
}

WASM_EXPORT LONG mkv_parse_simple_block_payload(
    const BYTE *buf,
    DWORD buf_len,
    DWORD payload_offset,
    DWORD payload_size
) {
    return mkv_parse_block_payload(buf, buf_len, payload_offset, payload_size, 1u, &g_block);
}

/* ---- Segment getters ---- */

WASM_EXPORT DWORD mkv_segment_valid(void)          { return g_segment_valid; }
WASM_EXPORT DWORD mkv_segment_offset(void)         { return g_segment_offset; }
WASM_EXPORT DWORD mkv_segment_payload_offset(void) { return g_segment_payload_offset; }
WASM_EXPORT QWORD mkv_segment_size(void)           { return g_segment_size; }
WASM_EXPORT DWORD mkv_segment_size_unknown(void)   { return g_segment_size_unknown; }
WASM_EXPORT DWORD mkv_segment_end_offset(void)     { return g_segment_end_offset; }

/* ---- Info getters ---- */

WASM_EXPORT DWORD mkv_info_valid(void)             { return g_info.valid; }
WASM_EXPORT QWORD mkv_info_timestamp_scale(void)   { return g_info.timestamp_scale; }
WASM_EXPORT DWORD mkv_info_has_duration(void)      { return g_info.has_duration; }
WASM_EXPORT double mkv_info_duration(void)         { return g_info.duration; }
WASM_EXPORT DWORD mkv_info_has_date_utc(void)      { return g_info.has_date_utc; }
WASM_EXPORT LONGLONG mkv_info_date_utc(void)       { return g_info.date_utc; }
WASM_EXPORT DWORD mkv_info_has_segment_uid(void)   { return g_info.has_segment_uid; }
WASM_EXPORT DWORD mkv_info_get_title(BYTE *out, DWORD cap) {
    return mkv_copy_cstr(out, cap, g_info.title);
}
WASM_EXPORT DWORD mkv_info_get_muxing_app(BYTE *out, DWORD cap) {
    return mkv_copy_cstr(out, cap, g_info.muxing_app);
}
WASM_EXPORT DWORD mkv_info_get_writing_app(BYTE *out, DWORD cap) {
    return mkv_copy_cstr(out, cap, g_info.writing_app);
}
WASM_EXPORT DWORD mkv_info_get_segment_uid(BYTE *out, DWORD cap) {
    if (out == NULL || !g_info.has_segment_uid || cap < 16u) {
        return 0u;
    }
    mkv_copy(out, g_info.segment_uid, 16u);
    return 16u;
}

/* ---- Track getters ---- */

WASM_EXPORT DWORD mkv_track_count(void) { return g_track_count; }

WASM_EXPORT LONG mkv_track_find_by_number(QWORD track_number) {
    DWORD i;
    for (i = 0u; i < g_track_count; i++) {
        if (g_tracks[i].valid && g_tracks[i].track_number == track_number) {
            return (LONG)i;
        }
    }
    return MKV_ERR_NOT_FOUND;
}

WASM_EXPORT QWORD mkv_track_number(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].track_number : 0ULL;
}
WASM_EXPORT QWORD mkv_track_uid(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].track_uid : 0ULL;
}
WASM_EXPORT DWORD mkv_track_type(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].track_type : 0u;
}
WASM_EXPORT DWORD mkv_track_flag_enabled(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].flag_enabled : 0u;
}
WASM_EXPORT DWORD mkv_track_flag_default(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].flag_default : 0u;
}
WASM_EXPORT DWORD mkv_track_flag_forced(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].flag_forced : 0u;
}
WASM_EXPORT DWORD mkv_track_flag_lacing(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].flag_lacing : 0u;
}
WASM_EXPORT QWORD mkv_track_default_duration(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].default_duration : 0ULL;
}
WASM_EXPORT DWORD mkv_track_get_codec_id(DWORD idx, BYTE *out, DWORD cap) {
    return (idx < g_track_count) ? mkv_copy_cstr(out, cap, g_tracks[idx].codec_id) : 0u;
}
WASM_EXPORT DWORD mkv_track_get_name(DWORD idx, BYTE *out, DWORD cap) {
    return (idx < g_track_count) ? mkv_copy_cstr(out, cap, g_tracks[idx].name) : 0u;
}
WASM_EXPORT DWORD mkv_track_get_language(DWORD idx, BYTE *out, DWORD cap) {
    return (idx < g_track_count) ? mkv_copy_cstr(out, cap, g_tracks[idx].language) : 0u;
}
WASM_EXPORT DWORD mkv_track_codec_private_offset(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].codec_private_offset : 0u;
}
WASM_EXPORT DWORD mkv_track_codec_private_size(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].codec_private_size : 0u;
}
WASM_EXPORT DWORD mkv_track_has_video(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].has_video : 0u;
}
WASM_EXPORT DWORD mkv_track_flag_interlaced(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].flag_interlaced : 0u;
}
WASM_EXPORT QWORD mkv_track_pixel_width(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].pixel_width : 0ULL;
}
WASM_EXPORT QWORD mkv_track_pixel_height(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].pixel_height : 0ULL;
}
WASM_EXPORT QWORD mkv_track_display_width(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].display_width : 0ULL;
}
WASM_EXPORT QWORD mkv_track_display_height(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].display_height : 0ULL;
}
WASM_EXPORT DWORD mkv_track_display_unit(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].display_unit : 0u;
}
WASM_EXPORT DWORD mkv_track_has_audio(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].has_audio : 0u;
}
WASM_EXPORT double mkv_track_sampling_frequency(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].sampling_frequency : 0.0;
}
WASM_EXPORT double mkv_track_output_sampling_frequency(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].output_sampling_frequency : 0.0;
}
WASM_EXPORT QWORD mkv_track_channels(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].channels : 0ULL;
}
WASM_EXPORT QWORD mkv_track_bit_depth(DWORD idx) {
    return (idx < g_track_count) ? g_tracks[idx].bit_depth : 0ULL;
}

/* ---- Cluster getters ---- */

WASM_EXPORT DWORD mkv_cluster_valid(void)          { return g_cluster.valid; }
WASM_EXPORT DWORD mkv_cluster_offset(void)         { return g_cluster.offset; }
WASM_EXPORT QWORD mkv_cluster_data_size(void)      { return g_cluster.data_size; }
WASM_EXPORT DWORD mkv_cluster_size_unknown(void)   { return g_cluster.size_unknown; }
WASM_EXPORT DWORD mkv_cluster_payload_offset(void) { return g_cluster.payload_offset; }
WASM_EXPORT DWORD mkv_cluster_end_offset(void)     { return g_cluster.end_offset; }
WASM_EXPORT DWORD mkv_cluster_has_timestamp(void)  { return g_cluster.has_timestamp; }
WASM_EXPORT QWORD mkv_cluster_timestamp(void)      { return g_cluster.timestamp; }
WASM_EXPORT DWORD mkv_cluster_has_position(void)   { return g_cluster.has_position; }
WASM_EXPORT QWORD mkv_cluster_position(void)       { return g_cluster.position; }
WASM_EXPORT DWORD mkv_cluster_has_prev_size(void)  { return g_cluster.has_prev_size; }
WASM_EXPORT QWORD mkv_cluster_prev_size(void)      { return g_cluster.prev_size; }

/* ---- SimpleBlock / Block getters ---- */

WASM_EXPORT DWORD mkv_block_valid(void)              { return g_block.valid; }
WASM_EXPORT DWORD mkv_block_is_simple_block(void)    { return g_block.is_simple_block; }
WASM_EXPORT QWORD mkv_block_track_number(void)       { return g_block.track_number; }
WASM_EXPORT DWORD mkv_block_track_vint_width(void)   { return g_block.track_vint_width; }
WASM_EXPORT LONG  mkv_block_relative_timestamp(void) { return g_block.relative_timestamp; }
WASM_EXPORT DWORD mkv_block_flags(void)              { return g_block.flags; }
WASM_EXPORT DWORD mkv_block_keyframe(void)           { return g_block.keyframe; }
WASM_EXPORT DWORD mkv_block_invisible(void)          { return g_block.invisible; }
WASM_EXPORT DWORD mkv_block_discardable(void)        { return g_block.discardable; }
WASM_EXPORT DWORD mkv_block_lacing(void)             { return g_block.lacing; }
WASM_EXPORT DWORD mkv_block_payload_offset(void)     { return g_block.payload_offset; }
WASM_EXPORT DWORD mkv_block_payload_size(void)       { return g_block.payload_size; }
