/*
 * Standalone ITU-T T.81 / ISO 10918-1 JPEG marker stream parser, JFIF APP0,
 * ICC_PROFILE APP2, XMP APP1, and EXIF APP1 TIFF IFD metadata extractor
 * (backing windowscodecs.dll) for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - ITU-T T.81 / ISO/IEC 10918-1: JPEG marker syntax, 0xFF fill bytes,
 *     0xFF 0x00 byte stuffing, standalone markers (TEM, RST0-RST7, SOI, EOI),
 *     SOF0/SOF1/SOF2 frame header (precision, height, width, components,
 *     H/V sampling factors), SOS, EOI.
 *   - JFIF 1.02 (File Interchange Format): APP0 "JFIF\0" header (version,
 *     density units, X/Y density, thumbnail dimensions).
 *   - ICC.1 Profile Format: APP2 "ICC_PROFILE\0" chunk header (seq, count).
 *   - Adobe XMP Specification Part 3: APP1 "http://ns.adobe.com/xap/1.0/\0".
 *   - JEITA CP-3451 (EXIF 2.32) & TIFF 6.0: APP1 "Exif\0\0" header,
 *     II (little-endian) / MM (big-endian) TIFF header (magic 42),
 *     IFD0 and ExifIFD walker with cycle and bounds guards:
 *       0x010F Make, 0x0110 Model, 0x0112 Orientation, 0x0132 DateTime,
 *       0x8769 ExifOffset, 0x9003 DateTimeOriginal,
 *       0xA002 PixelXDimension, 0xA003 PixelYDimension.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 warnings (-Wall -Wextra -Werror),
 *     0 imports.
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Avoid signed char ABI (all 8-bit parameters use BYTE / uint8_t).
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

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI and static buffers ---- */

#define JPEG_META_ABI_VERSION           0x00010000u
#define JPEG_META_SCRATCH_SIZE          65536u
#define JPEG_MAX_COMPONENTS             4u
#define JPEG_MAX_IFD_VISITED            16u
#define JPEG_MAKE_MAX_LEN               64u
#define JPEG_MODEL_MAX_LEN              64u
#define JPEG_DATETIME_MAX_LEN           32u
#define JPEG_MAX_MARKERS_SCAN           1024u

static BYTE g_jm_scratch[JPEG_META_SCRATCH_SIZE];

/* ---- Status / error codes ---- */

#define JPEG_OK                          0
#define JPEG_ERR_BADARGS                (-1)
#define JPEG_ERR_TRUNCATED              (-2)
#define JPEG_ERR_NO_SOI                 (-3)
#define JPEG_ERR_BAD_MARKER             (-4)
#define JPEG_ERR_BAD_LENGTH             (-5)
#define JPEG_ERR_NO_SOF                 (-6)
#define JPEG_ERR_BAD_SOF                (-7)
#define JPEG_ERR_BAD_JFIF               (-8)
#define JPEG_ERR_BAD_EXIF               (-9)
#define JPEG_ERR_BAD_TIFF               (-10)
#define JPEG_ERR_LOOP                   (-11)
#define JPEG_ERR_BOUNDS                 (-12)
#define JPEG_ERR_NOT_FOUND              (-13)
#define JPEG_ERR_UNSUPPORTED            (-14)
#define JPEG_ERR_LIMIT                  (-15)

/* ---- JPEG markers (second byte after 0xFF) ---- */

#define JPEG_M_TEM                      0x01u
#define JPEG_M_SOF0                     0xC0u
#define JPEG_M_SOF1                     0xC1u
#define JPEG_M_SOF2                     0xC2u
#define JPEG_M_SOF3                     0xC3u
#define JPEG_M_DHT                      0xC4u
#define JPEG_M_SOF5                     0xC5u
#define JPEG_M_SOF6                     0xC6u
#define JPEG_M_SOF7                     0xC7u
#define JPEG_M_JPG                      0xC8u
#define JPEG_M_SOF9                     0xC9u
#define JPEG_M_SOF10                    0xCAu
#define JPEG_M_SOF11                    0xCBu
#define JPEG_M_DAC                      0xCCu
#define JPEG_M_SOF13                    0xCDu
#define JPEG_M_SOF14                    0xCEu
#define JPEG_M_SOF15                    0xCFu
#define JPEG_M_RST0                     0xD0u
#define JPEG_M_RST7                     0xD7u
#define JPEG_M_SOI                      0xD8u
#define JPEG_M_EOI                      0xD9u
#define JPEG_M_SOS                      0xDAu
#define JPEG_M_DQT                      0xDBu
#define JPEG_M_DNL                      0xDCu
#define JPEG_M_DRI                      0xDDu
#define JPEG_M_DHP                      0xDEu
#define JPEG_M_EXP                      0xDFu
#define JPEG_M_APP0                     0xE0u
#define JPEG_M_APP1                     0xE1u
#define JPEG_M_APP2                     0xE2u
#define JPEG_M_APP15                    0xEFu
#define JPEG_M_COM                      0xFEu

/* ---- Chroma subsampling classification ---- */

#define JPEG_SUBSAMPLE_UNKNOWN          0u
#define JPEG_SUBSAMPLE_GRAY             1u
#define JPEG_SUBSAMPLE_444              2u
#define JPEG_SUBSAMPLE_422              3u
#define JPEG_SUBSAMPLE_420              4u
#define JPEG_SUBSAMPLE_440              5u
#define JPEG_SUBSAMPLE_411              6u
#define JPEG_SUBSAMPLE_410              7u
#define JPEG_SUBSAMPLE_OTHER            8u

/* ---- TIFF / EXIF constants ---- */

#define TIFF_TYPE_BYTE                  1u
#define TIFF_TYPE_ASCII                 2u
#define TIFF_TYPE_SHORT                 3u
#define TIFF_TYPE_LONG                  4u
#define TIFF_TYPE_RATIONAL              5u
#define TIFF_TYPE_SBYTE                 6u
#define TIFF_TYPE_UNDEFINED             7u
#define TIFF_TYPE_SSHORT                8u
#define TIFF_TYPE_SLONG                 9u
#define TIFF_TYPE_SRATIONAL             10u
#define TIFF_TYPE_FLOAT                 11u
#define TIFF_TYPE_DOUBLE                12u

#define EXIF_TAG_MAKE                   0x010Fu
#define EXIF_TAG_MODEL                  0x0110u
#define EXIF_TAG_ORIENTATION            0x0112u
#define EXIF_TAG_DATETIME               0x0132u
#define EXIF_TAG_EXIF_OFFSET            0x8769u
#define EXIF_TAG_DATETIME_ORIGINAL      0x9003u
#define EXIF_TAG_PIXEL_X_DIM            0xA002u
#define EXIF_TAG_PIXEL_Y_DIM            0xA003u

#define JFIF_ID_LEN                     5u
#define EXIF_ID_LEN                     6u
#define ICC_ID_LEN                      12u
#define XMP_ID_LEN                      29u

static const BYTE g_jfif_id[JFIF_ID_LEN] = {
    0x4Au, 0x46u, 0x49u, 0x46u, 0x00u /* "JFIF\0" */
};

static const BYTE g_exif_id[EXIF_ID_LEN] = {
    0x45u, 0x78u, 0x69u, 0x66u, 0x00u, 0x00u /* "Exif\0\0" */
};

static const BYTE g_icc_id[ICC_ID_LEN] = {
    0x49u, 0x43u, 0x43u, 0x5Fu, 0x50u, 0x52u,
    0x4Fu, 0x46u, 0x49u, 0x4Cu, 0x45u, 0x00u /* "ICC_PROFILE\0" */
};

static const BYTE g_xmp_id[XMP_ID_LEN] = {
    0x68u, 0x74u, 0x74u, 0x70u, 0x3Au, 0x2Fu, 0x2Fu, 0x6Eu,
    0x73u, 0x2Eu, 0x61u, 0x64u, 0x6Fu, 0x62u, 0x65u, 0x2Eu,
    0x63u, 0x6Fu, 0x6Du, 0x2Fu, 0x78u, 0x61u, 0x70u, 0x2Fu,
    0x31u, 0x2Eu, 0x30u, 0x2Fu, 0x00u /* "http://ns.adobe.com/xap/1.0/\0" */
};

/* ---- Public structures (explicit widths, wasm32 ILP32 safe) ---- */

typedef struct {
    BYTE  marker;
    BYTE  standalone;
    WORD  pad0;
    DWORD marker_offset;
    DWORD payload_offset;
    DWORD payload_len;
} JpegMarkerInfo;

typedef struct {
    BYTE id;
    BYTE h_samp;
    BYTE v_samp;
    BYTE q_table;
} JpegComponent;

typedef struct {
    BYTE          sof_marker;
    BYTE          precision;
    BYTE          num_components;
    BYTE          subsampling;
    WORD          height;
    WORD          width;
    BYTE          max_h;
    BYTE          max_v;
    WORD          pad0;
    JpegComponent comps[JPEG_MAX_COMPONENTS];
} JpegSofInfo;

typedef struct {
    BYTE  major_version;
    BYTE  minor_version;
    BYTE  units;
    BYTE  x_thumb;
    BYTE  y_thumb;
    BYTE  has_thumb_data;
    WORD  x_density;
    WORD  y_density;
    DWORD thumb_data_offset;
    DWORD thumb_data_len;
} JpegJfifInfo;

typedef struct {
    BYTE  little_endian;
    BYTE  has_orientation;
    BYTE  has_exif_ifd;
    BYTE  has_make;
    WORD  orientation;
    WORD  ifd0_entries;
    DWORD ifd0_offset;
    DWORD exif_ifd_offset;
    WORD  exif_ifd_entries;
    BYTE  has_model;
    BYTE  has_datetime;
    BYTE  has_datetime_original;
    BYTE  has_pixel_dims;
    WORD  pad0;
    DWORD pixel_x;
    DWORD pixel_y;
    DWORD make_len;
    DWORD model_len;
    DWORD datetime_len;
    DWORD datetime_original_len;
    DWORD ifd_visited_count;
    BYTE  make[JPEG_MAKE_MAX_LEN];
    BYTE  model[JPEG_MODEL_MAX_LEN];
    BYTE  datetime[JPEG_DATETIME_MAX_LEN];
    BYTE  datetime_original[JPEG_DATETIME_MAX_LEN];
} JpegExifInfo;

typedef struct {
    BYTE         has_soi;
    BYTE         has_eoi;
    BYTE         has_sos;
    BYTE         has_sof;
    BYTE         has_jfif;
    BYTE         has_exif;
    BYTE         has_icc;
    BYTE         has_xmp;
    BYTE         icc_chunks_seen;
    BYTE         icc_chunks_total;
    WORD         pad0;
    DWORD        marker_count;
    DWORD        sos_offset;
    DWORD        eoi_offset;
    DWORD        exif_payload_offset;
    DWORD        exif_payload_len;
    DWORD        xmp_payload_offset;
    DWORD        xmp_payload_len;
    JpegSofInfo  sof;
    JpegJfifInfo jfif;
    JpegExifInfo exif;
} JpegMeta;

/* Static working state to avoid large stack frames on wasm32. */
static JpegMeta       g_jm_last;
static DWORD          g_jm_visited_ifds[JPEG_MAX_IFD_VISITED];
static JpegMarkerInfo g_jm_tmp_marker;

/* ---- Internal freestanding memory & endian helpers ---- */

INTERNAL void jm_mem_set(void *dst, BYTE val, DWORD n) {
    BYTE *p = (BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        p[i] = val;
        __asm__ volatile("" : : "r"(p) : "memory");
    }
}

INTERNAL void jm_mem_copy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
        __asm__ volatile("" : : "r"(d) : "memory");
    }
}

INTERNAL int jm_mem_eq(const BYTE *a, const BYTE *b, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL WORD jm_read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD jm_read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           (DWORD)p[3];
}

INTERNAL WORD jm_read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD jm_read_le32(const BYTE *p) {
    return (DWORD)p[0]         |
           ((DWORD)p[1] << 8)  |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL WORD jm_read_u16(const BYTE *p, BYTE little_endian) {
    return little_endian ? jm_read_le16(p) : jm_read_be16(p);
}

INTERNAL DWORD jm_read_u32(const BYTE *p, BYTE little_endian) {
    return little_endian ? jm_read_le32(p) : jm_read_be32(p);
}

INTERNAL DWORD jm_tiff_type_size(WORD type) {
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
        return 4u;
    case TIFF_TYPE_RATIONAL:
    case TIFF_TYPE_SRATIONAL:
    case TIFF_TYPE_DOUBLE:
        return 8u;
    default:
        return 0u;
    }
}

INTERNAL int jm_visited_add(DWORD *visited, DWORD *count, DWORD offset) {
    DWORD i;
    for (i = 0u; i < *count; i++) {
        if (visited[i] == offset) {
            return JPEG_ERR_LOOP;
        }
    }
    if (*count >= JPEG_MAX_IFD_VISITED) {
        return JPEG_ERR_LIMIT;
    }
    visited[*count] = offset;
    *count += 1u;
    return JPEG_OK;
}

INTERNAL void jm_read_ascii_tag(
    const BYTE *tiff,
    DWORD tiff_len,
    const BYTE *entry,
    DWORD count,
    BYTE little_endian,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD src_off = 0u;
    const BYTE *src = NULL;
    DWORD copy_len;
    DWORD i;

    if (out_cap == 0u) {
        return;
    }
    out_buf[0] = 0u;
    *out_len = 0u;

    if (count == 0u) {
        return;
    }

    if (count <= 4u) {
        src = entry + 8u;
    } else {
        src_off = jm_read_u32(entry + 8u, little_endian);
        if (src_off >= tiff_len) {
            return;
        }
        if (count > tiff_len - src_off) {
            count = tiff_len - src_off;
        }
        src = tiff + src_off;
    }

    copy_len = count;
    if (copy_len > out_cap - 1u) {
        copy_len = out_cap - 1u;
    }

    for (i = 0u; i < copy_len; i++) {
        BYTE c = src[i];
        if (c == 0u) {
            break;
        }
        out_buf[i] = c;
    }
    out_buf[i] = 0u;
    *out_len = i;
}

/* ---- Marker classification helpers ---- */

WASM_EXPORT DWORD jm_get_abi_version(void) {
    return JPEG_META_ABI_VERSION;
}

WASM_EXPORT BYTE *jm_get_scratch_ptr(void) {
    return g_jm_scratch;
}

WASM_EXPORT DWORD jm_get_scratch_size(void) {
    return JPEG_META_SCRATCH_SIZE;
}

WASM_EXPORT int jm_is_standalone_marker(BYTE marker) {
    if (marker == JPEG_M_TEM || marker == JPEG_M_SOI || marker == JPEG_M_EOI) {
        return 1;
    }
    if (marker >= JPEG_M_RST0 && marker <= JPEG_M_RST7) {
        return 1;
    }
    return 0;
}

WASM_EXPORT int jm_is_sof_marker(BYTE marker) {
    return (marker == JPEG_M_SOF0 ||
            marker == JPEG_M_SOF1 ||
            marker == JPEG_M_SOF2) ? 1 : 0;
}

/* ---- Chroma subsampling classifier ---- */

WASM_EXPORT BYTE jm_classify_subsampling(
    BYTE num_components,
    BYTE h0, BYTE v0,
    BYTE h1, BYTE v1,
    BYTE h2, BYTE v2
) {
    if (num_components == 1u) {
        return JPEG_SUBSAMPLE_GRAY;
    }
    if (num_components < 3u) {
        return JPEG_SUBSAMPLE_OTHER;
    }
    if (h0 == 0u || v0 == 0u || h1 == 0u || v1 == 0u || h2 == 0u || v2 == 0u) {
        return JPEG_SUBSAMPLE_UNKNOWN;
    }
    if (h1 != h2 || v1 != v2) {
        return JPEG_SUBSAMPLE_OTHER;
    }
    if (h0 == h1 && v0 == v1) {
        return JPEG_SUBSAMPLE_444;
    }
    if (h0 == (BYTE)(h1 * 2u) && v0 == v1) {
        return JPEG_SUBSAMPLE_422;
    }
    if (h0 == (BYTE)(h1 * 2u) && v0 == (BYTE)(v1 * 2u)) {
        return JPEG_SUBSAMPLE_420;
    }
    if (h0 == h1 && v0 == (BYTE)(v1 * 2u)) {
        return JPEG_SUBSAMPLE_440;
    }
    if (h0 == (BYTE)(h1 * 4u) && v0 == v1) {
        return JPEG_SUBSAMPLE_411;
    }
    if (h0 == (BYTE)(h1 * 4u) && v0 == (BYTE)(v1 * 2u)) {
        return JPEG_SUBSAMPLE_410;
    }
    return JPEG_SUBSAMPLE_OTHER;
}

/* ---- Marker stream scanner ---- */

/*
 * Scans forward from start_off to the next valid JPEG marker.
 * Skips non-0xFF bytes, 0xFF 0x00 stuffed zero bytes, and 0xFF fill bytes
 * (ITU-T T.81 section B.1.1.2).
 */
WASM_EXPORT int jm_next_marker(
    const BYTE *buf,
    DWORD len,
    DWORD start_off,
    JpegMarkerInfo *out
) {
    DWORD pos = start_off;

    if (buf == NULL || out == NULL) {
        return JPEG_ERR_BADARGS;
    }
    if (pos >= len) {
        return JPEG_ERR_NOT_FOUND;
    }

    while (pos < len) {
        BYTE b = buf[pos];
        if (b != 0xFFu) {
            pos++;
            continue;
        }

        /* Found 0xFF: skip any additional 0xFF fill bytes. */
        {
            DWORD ff_start = pos;
            while (pos < len && buf[pos] == 0xFFu) {
                pos++;
            }
            if (pos >= len) {
                return JPEG_ERR_TRUNCATED;
            }
            b = buf[pos];
            if (b == 0x00u) {
                /* Byte-stuffed 0xFF data byte; keep scanning. */
                pos++;
                continue;
            }

            /* Marker prefix is the 0xFF immediately preceding b. */
            out->marker_offset = (pos > ff_start) ? (pos - 1u) : ff_start;
            out->marker = b;
            out->pad0 = 0u;
            pos++;

            if (jm_is_standalone_marker(b)) {
                out->standalone = 1u;
                out->payload_offset = pos;
                out->payload_len = 0u;
                return JPEG_OK;
            }

            out->standalone = 0u;
            if (len - pos < 2u) {
                return JPEG_ERR_TRUNCATED;
            }
            {
                DWORD seg_len = (DWORD)jm_read_be16(buf + pos);
                if (seg_len < 2u) {
                    return JPEG_ERR_BAD_LENGTH;
                }
                if (seg_len > len - pos) {
                    return JPEG_ERR_TRUNCATED;
                }
                out->payload_offset = pos + 2u;
                out->payload_len = seg_len - 2u;
                return JPEG_OK;
            }
        }
    }

    return JPEG_ERR_NOT_FOUND;
}

/*
 * Scans entropy-coded data from start_off until EOI (0xFF 0xD9),
 * skipping 0xFF 0x00 stuffed bytes, 0xFF fill bytes, and standalone RST0-7.
 */
WASM_EXPORT int jm_find_eoi(
    const BYTE *buf,
    DWORD len,
    DWORD start_off,
    DWORD *out_off
) {
    DWORD pos = start_off;

    if (buf == NULL || out_off == NULL) {
        return JPEG_ERR_BADARGS;
    }

    while (pos < len) {
        if (buf[pos] != 0xFFu) {
            pos++;
            continue;
        }
        {
            DWORD ff_start = pos;
            BYTE m;
            while (pos < len && buf[pos] == 0xFFu) {
                pos++;
            }
            if (pos >= len) {
                return JPEG_ERR_NOT_FOUND;
            }
            m = buf[pos];
            if (m == 0x00u) {
                pos++;
                continue;
            }
            if (m == JPEG_M_EOI) {
                *out_off = (pos > ff_start) ? (pos - 1u) : ff_start;
                return JPEG_OK;
            }
            if (m >= JPEG_M_RST0 && m <= JPEG_M_RST7) {
                pos++;
                continue;
            }
            if (m == JPEG_M_TEM) {
                pos++;
                continue;
            }
            /* Any other marker encountered ends the scan. */
            pos++;
        }
    }

    return JPEG_ERR_NOT_FOUND;
}

WASM_EXPORT int jm_scan_markers(
    const BYTE *buf,
    DWORD len,
    JpegMarkerInfo *out_arr,
    DWORD max_markers,
    DWORD *out_count
) {
    DWORD pos;
    DWORD count = 0u;
    int rc;

    if (buf == NULL || out_count == NULL) {
        return JPEG_ERR_BADARGS;
    }
    if (max_markers > 0u && out_arr == NULL) {
        return JPEG_ERR_BADARGS;
    }
    *out_count = 0u;

    if (len < 2u || buf[0] != 0xFFu || buf[1] != JPEG_M_SOI) {
        return JPEG_ERR_NO_SOI;
    }

    if (count < max_markers) {
        out_arr[count].marker = JPEG_M_SOI;
        out_arr[count].standalone = 1u;
        out_arr[count].pad0 = 0u;
        out_arr[count].marker_offset = 0u;
        out_arr[count].payload_offset = 2u;
        out_arr[count].payload_len = 0u;
    }
    count++;
    pos = 2u;

    while (pos < len) {
        rc = jm_next_marker(buf, len, pos, &g_jm_tmp_marker);
        if (rc == JPEG_ERR_NOT_FOUND) {
            break;
        }
        if (rc != JPEG_OK) {
            *out_count = count;
            return rc;
        }

        if (count < max_markers) {
            jm_mem_copy(&out_arr[count], &g_jm_tmp_marker, (DWORD)sizeof(JpegMarkerInfo));
        }
        count++;

        if (g_jm_tmp_marker.marker == JPEG_M_EOI ||
            g_jm_tmp_marker.marker == JPEG_M_SOS) {
            break;
        }

        pos = g_jm_tmp_marker.payload_offset + g_jm_tmp_marker.payload_len;
        if (count >= JPEG_MAX_MARKERS_SCAN) {
            *out_count = count;
            return JPEG_ERR_LIMIT;
        }
    }

    *out_count = count;
    return JPEG_OK;
}

WASM_EXPORT int jm_count_markers(const BYTE *buf, DWORD len, DWORD *out_count) {
    return jm_scan_markers(buf, len, NULL, 0u, out_count);
}

/* ---- SOF0 / SOF1 / SOF2 frame parser ---- */

WASM_EXPORT int jm_parse_sof(
    const BYTE *payload,
    DWORD payload_len,
    BYTE marker,
    JpegSofInfo *out
) {
    BYTE ncomp;
    DWORD i;
    BYTE max_h = 0u;
    BYTE max_v = 0u;

    if (payload == NULL || out == NULL) {
        return JPEG_ERR_BADARGS;
    }
    if (!jm_is_sof_marker(marker)) {
        return JPEG_ERR_UNSUPPORTED;
    }
    if (payload_len < 6u) {
        return JPEG_ERR_BAD_SOF;
    }

    ncomp = payload[5];
    if (ncomp == 0u) {
        return JPEG_ERR_BAD_SOF;
    }
    if (payload_len != (DWORD)(6u + 3u * (DWORD)ncomp)) {
        return JPEG_ERR_BAD_SOF;
    }

    jm_mem_set(out, 0u, (DWORD)sizeof(JpegSofInfo));
    out->sof_marker = marker;
    out->precision = payload[0];
    out->height = jm_read_be16(payload + 1u);
    out->width = jm_read_be16(payload + 3u);
    out->num_components = ncomp;

    for (i = 0u; i < (DWORD)ncomp; i++) {
        const BYTE *cp = payload + 6u + i * 3u;
        BYTE hv = cp[1];
        BYTE h = (BYTE)((hv >> 4) & 0x0Fu);
        BYTE v = (BYTE)(hv & 0x0Fu);

        if (h == 0u || h > 4u || v == 0u || v > 4u) {
            return JPEG_ERR_BAD_SOF;
        }
        if (h > max_h) {
            max_h = h;
        }
        if (v > max_v) {
            max_v = v;
        }
        if (i < JPEG_MAX_COMPONENTS) {
            out->comps[i].id = cp[0];
            out->comps[i].h_samp = h;
            out->comps[i].v_samp = v;
            out->comps[i].q_table = cp[2];
        }
    }

    out->max_h = max_h;
    out->max_v = max_v;

    if (ncomp == 1u) {
        out->subsampling = JPEG_SUBSAMPLE_GRAY;
    } else if (ncomp >= 3u) {
        out->subsampling = jm_classify_subsampling(
            ncomp,
            out->comps[0].h_samp, out->comps[0].v_samp,
            out->comps[1].h_samp, out->comps[1].v_samp,
            out->comps[2].h_samp, out->comps[2].v_samp
        );
    } else {
        out->subsampling = JPEG_SUBSAMPLE_OTHER;
    }

    return JPEG_OK;
}

/* ---- JFIF APP0 parser ---- */

WASM_EXPORT int jm_parse_jfif(
    const BYTE *payload,
    DWORD payload_len,
    JpegJfifInfo *out
) {
    DWORD thumb_bytes;

    if (payload == NULL || out == NULL) {
        return JPEG_ERR_BADARGS;
    }
    if (payload_len < 14u) {
        return JPEG_ERR_BAD_JFIF;
    }
    if (!jm_mem_eq(payload, g_jfif_id, JFIF_ID_LEN)) {
        return JPEG_ERR_NOT_FOUND;
    }

    jm_mem_set(out, 0u, (DWORD)sizeof(JpegJfifInfo));
    out->major_version = payload[5];
    out->minor_version = payload[6];
    out->units = payload[7];
    out->x_density = jm_read_be16(payload + 8u);
    out->y_density = jm_read_be16(payload + 10u);
    out->x_thumb = payload[12];
    out->y_thumb = payload[13];

    thumb_bytes = (DWORD)out->x_thumb * (DWORD)out->y_thumb * 3u;
    if (thumb_bytes > 0u && payload_len - 14u >= thumb_bytes) {
        out->has_thumb_data = 1u;
        out->thumb_data_offset = 14u;
        out->thumb_data_len = thumb_bytes;
    }

    return JPEG_OK;
}

/* ---- ICC_PROFILE APP2 & XMP / EXIF APP1 detection ---- */

WASM_EXPORT int jm_detect_icc_app2(
    const BYTE *payload,
    DWORD payload_len,
    BYTE *out_seq,
    BYTE *out_count
) {
    if (payload == NULL) {
        return JPEG_ERR_BADARGS;
    }
    if (payload_len < (ICC_ID_LEN + 2u)) {
        return 0;
    }
    if (!jm_mem_eq(payload, g_icc_id, ICC_ID_LEN)) {
        return 0;
    }
    if (out_seq != NULL) {
        *out_seq = payload[ICC_ID_LEN];
    }
    if (out_count != NULL) {
        *out_count = payload[ICC_ID_LEN + 1u];
    }
    return 1;
}

WASM_EXPORT int jm_detect_xmp_app1(const BYTE *payload, DWORD payload_len) {
    if (payload == NULL || payload_len < XMP_ID_LEN) {
        return 0;
    }
    return jm_mem_eq(payload, g_xmp_id, XMP_ID_LEN) ? 1 : 0;
}

WASM_EXPORT int jm_detect_exif_app1(const BYTE *payload, DWORD payload_len) {
    if (payload == NULL || payload_len < EXIF_ID_LEN) {
        return 0;
    }
    return jm_mem_eq(payload, g_exif_id, EXIF_ID_LEN) ? 1 : 0;
}

/* ---- EXIF TIFF header & IFD0 / ExifIFD walker ---- */

INTERNAL int jm_parse_ifd(
    const BYTE *tiff,
    DWORD tiff_len,
    DWORD ifd_off,
    BYTE little_endian,
    BYTE is_exif_ifd,
    JpegExifInfo *out,
    DWORD *out_entry_count,
    DWORD *out_exif_sub_off
) {
    WORD entry_count;
    DWORD entries_bytes;
    DWORD i;
    int rc;

    if (out_exif_sub_off != NULL) {
        *out_exif_sub_off = 0u;
    }
    if (ifd_off >= tiff_len || (tiff_len - ifd_off) < 2u) {
        return JPEG_ERR_BOUNDS;
    }

    rc = jm_visited_add(g_jm_visited_ifds, &out->ifd_visited_count, ifd_off);
    if (rc != JPEG_OK) {
        return rc;
    }

    entry_count = jm_read_u16(tiff + ifd_off, little_endian);
    if (out_entry_count != NULL) {
        *out_entry_count = (DWORD)entry_count;
    }

    /* Overflow-safe bounds check for entry table. */
    if ((DWORD)entry_count > (tiff_len - ifd_off - 2u) / 12u) {
        return JPEG_ERR_BOUNDS;
    }
    entries_bytes = (DWORD)entry_count * 12u;
    (void)entries_bytes;

    for (i = 0u; i < (DWORD)entry_count; i++) {
        const BYTE *entry = tiff + ifd_off + 2u + i * 12u;
        WORD tag = jm_read_u16(entry, little_endian);
        WORD type = jm_read_u16(entry + 2u, little_endian);
        DWORD count = jm_read_u32(entry + 4u, little_endian);
        DWORD tsize = jm_tiff_type_size(type);

        if (tsize == 0u) {
            continue;
        }

        if (!is_exif_ifd) {
            switch (tag) {
            case EXIF_TAG_ORIENTATION:
                if (type == TIFF_TYPE_SHORT && count >= 1u) {
                    out->orientation = jm_read_u16(entry + 8u, little_endian);
                    out->has_orientation = 1u;
                }
                break;
            case EXIF_TAG_MAKE:
                if (type == TIFF_TYPE_ASCII && count >= 1u) {
                    jm_read_ascii_tag(
                        tiff, tiff_len, entry, count, little_endian,
                        out->make, JPEG_MAKE_MAX_LEN, &out->make_len
                    );
                    if (out->make_len > 0u) {
                        out->has_make = 1u;
                    }
                }
                break;
            case EXIF_TAG_MODEL:
                if (type == TIFF_TYPE_ASCII && count >= 1u) {
                    jm_read_ascii_tag(
                        tiff, tiff_len, entry, count, little_endian,
                        out->model, JPEG_MODEL_MAX_LEN, &out->model_len
                    );
                    if (out->model_len > 0u) {
                        out->has_model = 1u;
                    }
                }
                break;
            case EXIF_TAG_DATETIME:
                if (type == TIFF_TYPE_ASCII && count >= 1u) {
                    jm_read_ascii_tag(
                        tiff, tiff_len, entry, count, little_endian,
                        out->datetime, JPEG_DATETIME_MAX_LEN, &out->datetime_len
                    );
                    if (out->datetime_len > 0u) {
                        out->has_datetime = 1u;
                    }
                }
                break;
            case EXIF_TAG_EXIF_OFFSET:
                if (type == TIFF_TYPE_LONG && count >= 1u && out_exif_sub_off != NULL) {
                    DWORD sub = jm_read_u32(entry + 8u, little_endian);
                    if (sub >= 8u && sub < tiff_len) {
                        *out_exif_sub_off = sub;
                    }
                }
                break;
            default:
                break;
            }
        } else {
            switch (tag) {
            case EXIF_TAG_DATETIME_ORIGINAL:
                if (type == TIFF_TYPE_ASCII && count >= 1u) {
                    jm_read_ascii_tag(
                        tiff, tiff_len, entry, count, little_endian,
                        out->datetime_original, JPEG_DATETIME_MAX_LEN,
                        &out->datetime_original_len
                    );
                    if (out->datetime_original_len > 0u) {
                        out->has_datetime_original = 1u;
                    }
                }
                break;
            case EXIF_TAG_PIXEL_X_DIM:
                if (count >= 1u && type == TIFF_TYPE_SHORT) {
                    out->pixel_x = (DWORD)jm_read_u16(entry + 8u, little_endian);
                    out->has_pixel_dims = 1u;
                } else if (count >= 1u && type == TIFF_TYPE_LONG) {
                    out->pixel_x = jm_read_u32(entry + 8u, little_endian);
                    out->has_pixel_dims = 1u;
                }
                break;
            case EXIF_TAG_PIXEL_Y_DIM:
                if (count >= 1u && type == TIFF_TYPE_SHORT) {
                    out->pixel_y = (DWORD)jm_read_u16(entry + 8u, little_endian);
                    out->has_pixel_dims = 1u;
                } else if (count >= 1u && type == TIFF_TYPE_LONG) {
                    out->pixel_y = jm_read_u32(entry + 8u, little_endian);
                    out->has_pixel_dims = 1u;
                }
                break;
            default:
                break;
            }
        }
    }

    return JPEG_OK;
}

WASM_EXPORT int jm_parse_exif_tiff(
    const BYTE *tiff,
    DWORD tiff_len,
    JpegExifInfo *out
) {
    BYTE le;
    WORD magic;
    DWORD ifd0_off;
    DWORD ifd0_cnt = 0u;
    DWORD exif_sub_off = 0u;
    DWORD exif_cnt = 0u;
    int rc;

    if (tiff == NULL || out == NULL) {
        return JPEG_ERR_BADARGS;
    }
    if (tiff_len < 8u) {
        return JPEG_ERR_BAD_TIFF;
    }

    if (tiff[0] == 0x49u && tiff[1] == 0x49u) {
        le = 1u; /* "II" little-endian */
    } else if (tiff[0] == 0x4Du && tiff[1] == 0x4Du) {
        le = 0u; /* "MM" big-endian */
    } else {
        return JPEG_ERR_BAD_TIFF;
    }

    magic = jm_read_u16(tiff + 2u, le);
    if (magic != 42u) {
        return JPEG_ERR_BAD_TIFF;
    }

    ifd0_off = jm_read_u32(tiff + 4u, le);
    if (ifd0_off < 8u || ifd0_off >= tiff_len) {
        return JPEG_ERR_BOUNDS;
    }

    jm_mem_set(out, 0u, (DWORD)sizeof(JpegExifInfo));
    out->little_endian = le;
    out->ifd0_offset = ifd0_off;

    rc = jm_parse_ifd(
        tiff, tiff_len, ifd0_off, le, 0u,
        out, &ifd0_cnt, &exif_sub_off
    );
    if (rc != JPEG_OK) {
        return rc;
    }
    out->ifd0_entries = (WORD)ifd0_cnt;

    if (exif_sub_off != 0u) {
        out->exif_ifd_offset = exif_sub_off;
        rc = jm_parse_ifd(
            tiff, tiff_len, exif_sub_off, le, 1u,
            out, &exif_cnt, NULL
        );
        if (rc == JPEG_OK) {
            out->has_exif_ifd = 1u;
            out->exif_ifd_entries = (WORD)exif_cnt;
        } else if (rc == JPEG_ERR_LOOP) {
            return rc;
        }
    }

    return JPEG_OK;
}

WASM_EXPORT int jm_parse_exif_app1(
    const BYTE *payload,
    DWORD payload_len,
    JpegExifInfo *out
) {
    if (payload == NULL || out == NULL) {
        return JPEG_ERR_BADARGS;
    }
    if (!jm_detect_exif_app1(payload, payload_len)) {
        return JPEG_ERR_BAD_EXIF;
    }
    return jm_parse_exif_tiff(payload + EXIF_ID_LEN, payload_len - EXIF_ID_LEN, out);
}

/* ---- Full JPEG metadata extractor ---- */

WASM_EXPORT int jm_parse_metadata(
    const BYTE *buf,
    DWORD len,
    JpegMeta *out
) {
    DWORD pos;
    int rc;

    if (buf == NULL || out == NULL) {
        return JPEG_ERR_BADARGS;
    }

    jm_mem_set(out, 0u, (DWORD)sizeof(JpegMeta));

    if (len < 2u || buf[0] != 0xFFu || buf[1] != JPEG_M_SOI) {
        return JPEG_ERR_NO_SOI;
    }

    out->has_soi = 1u;
    out->marker_count = 1u;
    pos = 2u;

    while (pos < len) {
        BYTE m;
        const BYTE *pl;
        DWORD pl_len;

        rc = jm_next_marker(buf, len, pos, &g_jm_tmp_marker);
        if (rc == JPEG_ERR_NOT_FOUND) {
            break;
        }
        if (rc != JPEG_OK) {
            return rc;
        }

        m = g_jm_tmp_marker.marker;
        pl = buf + g_jm_tmp_marker.payload_offset;
        pl_len = g_jm_tmp_marker.payload_len;
        out->marker_count++;

        if (m == JPEG_M_EOI) {
            out->has_eoi = 1u;
            out->eoi_offset = g_jm_tmp_marker.marker_offset;
            break;
        }

        if (m == JPEG_M_SOS) {
            DWORD eoi_off = 0u;
            out->has_sos = 1u;
            out->sos_offset = g_jm_tmp_marker.marker_offset;
            if (jm_find_eoi(buf, len, g_jm_tmp_marker.payload_offset + pl_len, &eoi_off) == JPEG_OK) {
                out->has_eoi = 1u;
                out->eoi_offset = eoi_off;
            }
            break;
        }

        if (jm_is_sof_marker(m) && !out->has_sof) {
            if (jm_parse_sof(pl, pl_len, m, &out->sof) == JPEG_OK) {
                out->has_sof = 1u;
            }
        } else if (m == JPEG_M_APP0 && !out->has_jfif) {
            if (jm_parse_jfif(pl, pl_len, &out->jfif) == JPEG_OK) {
                out->has_jfif = 1u;
            }
        } else if (m == JPEG_M_APP1) {
            if (!out->has_exif && jm_detect_exif_app1(pl, pl_len)) {
                out->exif_payload_offset = g_jm_tmp_marker.payload_offset;
                out->exif_payload_len = pl_len;
                if (jm_parse_exif_app1(pl, pl_len, &out->exif) == JPEG_OK) {
                    out->has_exif = 1u;
                }
            } else if (!out->has_xmp && jm_detect_xmp_app1(pl, pl_len)) {
                out->has_xmp = 1u;
                out->xmp_payload_offset = g_jm_tmp_marker.payload_offset;
                out->xmp_payload_len = pl_len;
            }
        } else if (m == JPEG_M_APP2) {
            BYTE seq = 0u;
            BYTE total = 0u;
            if (jm_detect_icc_app2(pl, pl_len, &seq, &total)) {
                out->has_icc = 1u;
                out->icc_chunks_seen++;
                if (total > out->icc_chunks_total) {
                    out->icc_chunks_total = total;
                }
            }
        }

        pos = g_jm_tmp_marker.payload_offset + pl_len;
        if (out->marker_count >= JPEG_MAX_MARKERS_SCAN) {
            return JPEG_ERR_LIMIT;
        }
    }

    return JPEG_OK;
}

/* ---- Scratch-backed convenience exports ---- */

WASM_EXPORT int jm_parse_metadata_last(DWORD len) {
    if (len > JPEG_META_SCRATCH_SIZE) {
        return JPEG_ERR_BOUNDS;
    }
    return jm_parse_metadata(g_jm_scratch, len, &g_jm_last);
}

WASM_EXPORT DWORD jm_last_has_soi(void) { return (DWORD)g_jm_last.has_soi; }
WASM_EXPORT DWORD jm_last_has_sos(void) { return (DWORD)g_jm_last.has_sos; }
WASM_EXPORT DWORD jm_last_has_eoi(void) { return (DWORD)g_jm_last.has_eoi; }
WASM_EXPORT DWORD jm_last_has_sof(void) { return (DWORD)g_jm_last.has_sof; }
WASM_EXPORT DWORD jm_last_marker_count(void) { return g_jm_last.marker_count; }
WASM_EXPORT DWORD jm_last_sos_offset(void) { return g_jm_last.sos_offset; }
WASM_EXPORT DWORD jm_last_eoi_offset(void) { return g_jm_last.eoi_offset; }

WASM_EXPORT DWORD jm_last_sof_marker(void) { return (DWORD)g_jm_last.sof.sof_marker; }
WASM_EXPORT DWORD jm_last_precision(void) { return (DWORD)g_jm_last.sof.precision; }
WASM_EXPORT DWORD jm_last_width(void) { return (DWORD)g_jm_last.sof.width; }
WASM_EXPORT DWORD jm_last_height(void) { return (DWORD)g_jm_last.sof.height; }
WASM_EXPORT DWORD jm_last_components(void) { return (DWORD)g_jm_last.sof.num_components; }
WASM_EXPORT DWORD jm_last_subsampling(void) { return (DWORD)g_jm_last.sof.subsampling; }
WASM_EXPORT DWORD jm_last_max_h(void) { return (DWORD)g_jm_last.sof.max_h; }
WASM_EXPORT DWORD jm_last_max_v(void) { return (DWORD)g_jm_last.sof.max_v; }

WASM_EXPORT DWORD jm_last_has_jfif(void) { return (DWORD)g_jm_last.has_jfif; }
WASM_EXPORT DWORD jm_last_jfif_version(void) {
    return ((DWORD)g_jm_last.jfif.major_version << 8) | (DWORD)g_jm_last.jfif.minor_version;
}
WASM_EXPORT DWORD jm_last_jfif_units(void) { return (DWORD)g_jm_last.jfif.units; }
WASM_EXPORT DWORD jm_last_jfif_xdensity(void) { return (DWORD)g_jm_last.jfif.x_density; }
WASM_EXPORT DWORD jm_last_jfif_ydensity(void) { return (DWORD)g_jm_last.jfif.y_density; }

WASM_EXPORT DWORD jm_last_has_icc(void) { return (DWORD)g_jm_last.has_icc; }
WASM_EXPORT DWORD jm_last_icc_chunks_seen(void) { return (DWORD)g_jm_last.icc_chunks_seen; }
WASM_EXPORT DWORD jm_last_icc_chunks_total(void) { return (DWORD)g_jm_last.icc_chunks_total; }
WASM_EXPORT DWORD jm_last_has_xmp(void) { return (DWORD)g_jm_last.has_xmp; }

WASM_EXPORT DWORD jm_last_has_exif(void) { return (DWORD)g_jm_last.has_exif; }
WASM_EXPORT DWORD jm_last_exif_little_endian(void) { return (DWORD)g_jm_last.exif.little_endian; }
WASM_EXPORT DWORD jm_last_exif_orientation(void) { return (DWORD)g_jm_last.exif.orientation; }
WASM_EXPORT DWORD jm_last_exif_has_ifd(void) { return (DWORD)g_jm_last.exif.has_exif_ifd; }
WASM_EXPORT DWORD jm_last_exif_pixel_x(void) { return g_jm_last.exif.pixel_x; }
WASM_EXPORT DWORD jm_last_exif_pixel_y(void) { return g_jm_last.exif.pixel_y; }
WASM_EXPORT DWORD jm_last_exif_ifd_visited(void) { return g_jm_last.exif.ifd_visited_count; }
WASM_EXPORT const BYTE *jm_last_exif_make_ptr(void) { return g_jm_last.exif.make; }
WASM_EXPORT DWORD jm_last_exif_make_len(void) { return g_jm_last.exif.make_len; }
WASM_EXPORT const BYTE *jm_last_exif_model_ptr(void) { return g_jm_last.exif.model; }
WASM_EXPORT DWORD jm_last_exif_model_len(void) { return g_jm_last.exif.model_len; }
WASM_EXPORT const BYTE *jm_last_exif_datetime_ptr(void) { return g_jm_last.exif.datetime; }
WASM_EXPORT DWORD jm_last_exif_datetime_len(void) { return g_jm_last.exif.datetime_len; }
WASM_EXPORT const BYTE *jm_last_exif_datetime_orig_ptr(void) { return g_jm_last.exif.datetime_original; }
WASM_EXPORT DWORD jm_last_exif_datetime_orig_len(void) { return g_jm_last.exif.datetime_original_len; }
