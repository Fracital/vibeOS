/*
 * Modern Windows Ogg bitstream container parser, CRC-32 verifier, and
 * multi-page packet reassembler for standalone freestanding wasm32.
 *
 * Backing libraries:
 *   - mfplat.dll (Media Foundation Ogg byte stream and page framing)
 *   - mfreadwrite.dll (SourceReader logical bitstream demux and BOS probing)
 *
 * Specifications:
 *   - RFC 3533 (Ogg Encapsulation Format Version 0):
 *       "OggS" page header parse/write (version 0, header_type flags
 *       continued/BOS/EOS, 64-bit LE granule position, bitstream serial,
 *       page sequence, non-reflected CRC-32 poly 0x04C11DB7 init 0 xorout 0),
 *       lacing segment table walker, multi-page packet reassembler handling
 *       255-byte spanning segments and zero-length terminators.
 *   - RFC 7845 Section 5.1 (Ogg Opus "OpusHead" BOS header).
 *   - Xiph Vorbis I Section 4.2.2 ("\x01vorbis" identification BOS header).
 *   - Xiph FLAC-in-Ogg mapping ("\x7fFLAC" BOS header, optional STREAMINFO).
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
typedef int16_t  SHORT;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define OGG_OK                  0
#define OGG_ERR_INVALID        -1
#define OGG_ERR_BAD_MAGIC      -2
#define OGG_ERR_TRUNCATED      -3
#define OGG_ERR_BAD_VERSION    -4
#define OGG_ERR_BAD_CRC        -5
#define OGG_ERR_BUFFER_SMALL   -6
#define OGG_ERR_NOT_FOUND      -7
#define OGG_ERR_BAD_HEADER     -8
#define OGG_ERR_OVERFLOW       -9
#define OGG_ERR_SEQUENCE       -10
#define OGG_ERR_SERIAL         -11
#define OGG_ERR_NEED_MORE      -12
#define OGG_ERR_TOO_MANY       -13
#define OGG_ERR_BAD_INDEX      -14
#define OGG_ERR_PACKET_FULL    -15
#define OGG_ERR_UNKNOWN_CODEC  -16

/* ---- Format constants (RFC 3533) ---- */

#define OGG_MAGIC_SIZE          4u
#define OGG_HEADER_FIXED_SIZE   27u
#define OGG_MAX_SEGMENTS        255u
#define OGG_MAX_HEADER_SIZE     (OGG_HEADER_FIXED_SIZE + OGG_MAX_SEGMENTS)
#define OGG_MAX_BODY_SIZE       (255u * 255u)
#define OGG_MAX_PAGE_SIZE       (OGG_MAX_HEADER_SIZE + OGG_MAX_BODY_SIZE)
#define OGG_VERSION_0           0u

#define OGG_FLAG_CONTINUED      0x01u
#define OGG_FLAG_BOS            0x02u
#define OGG_FLAG_EOS            0x04u

#define OGG_NO_GRANULE          0xFFFFFFFFFFFFFFFFULL
#define OGG_CRC32_POLY          0x04C11DB7u
#define OGG_CRC_OFFSET          22u

/* ---- Reassembler output flags ---- */

#define OGG_PKT_FLAG_BOS        0x01u
#define OGG_PKT_FLAG_EOS        0x02u
#define OGG_PKT_FLAG_SPANNED    0x04u
#define OGG_PKT_FLAG_SEQ_GAP    0x08u

/* ---- Codec identifiers ---- */

#define OGG_CODEC_UNKNOWN       0u
#define OGG_CODEC_OPUS          1u
#define OGG_CODEC_VORBIS        2u
#define OGG_CODEC_FLAC          3u

/* ---- Static buffer sizes ---- */

#define OGG_MAX_STREAMS         4u
#define OGG_MAX_PACKET_SIZE     65536u
#define OGG_SCRATCH_BUF_SIZE    131072u

/* ---- Public structures ---- */

typedef struct {
    BYTE  version;
    BYTE  header_type;
    BYTE  page_segments;
    BYTE  reserved;
    QWORD granule_position;
    DWORD bitstream_serial;
    DWORD page_sequence;
    DWORD crc_checksum;
    DWORD header_size;
    DWORD body_size;
    DWORD page_size;
} OggPageHeader;

typedef struct {
    DWORD seg_index;
    DWORD seg_count;
    DWORD body_offset;
    DWORD body_size;
    BYTE  continued;
    BYTE  done;
    WORD  reserved;
} OggLacingState;

typedef struct {
    DWORD offset;
    DWORD length;
    BYTE  starts_continued;
    BYTE  complete;
    WORD  reserved;
} OggPacketSpan;

typedef struct {
    BYTE  version;
    BYTE  channel_count;
    WORD  pre_skip;
    DWORD input_sample_rate;
    LONG  output_gain_q78;
    BYTE  channel_mapping_family;
    BYTE  stream_count;
    BYTE  coupled_count;
    BYTE  has_mapping;
} OggOpusHead;

typedef struct {
    DWORD vorbis_version;
    BYTE  audio_channels;
    BYTE  framing_flag;
    WORD  reserved;
    DWORD audio_sample_rate;
    LONG  bitrate_maximum;
    LONG  bitrate_nominal;
    LONG  bitrate_minimum;
    WORD  blocksize_0;
    WORD  blocksize_1;
} OggVorbisId;

typedef struct {
    BYTE  major_version;
    BYTE  minor_version;
    WORD  header_packets;
    BYTE  has_flac_marker;
    BYTE  has_streaminfo;
    BYTE  channels;
    BYTE  bits_per_sample;
    DWORD sample_rate;
    QWORD total_samples;
} OggFlacBos;

typedef struct {
    DWORD active;
    DWORD serial;
    DWORD expected_page_seq;
    DWORD pages_seen;
    DWORD packets_completed;
    DWORD crc_errors;
    DWORD seq_gaps;
    QWORD last_granule;
    BYTE  bos_seen;
    BYTE  eos_seen;
    BYTE  in_packet;
    BYTE  in_packet_seq_gap;
    BYTE  in_packet_bos;
    BYTE  in_packet_spanned;
    WORD  reserved;
    DWORD pending_len;
    DWORD has_page;
    DWORD cur_page_body_off;
    OggPageHeader  cur_hdr;
    OggLacingState cur_lacing;
    BYTE  cur_lacing_table[OGG_MAX_SEGMENTS];
    BYTE  cur_body[OGG_MAX_BODY_SIZE];
    BYTE  pending_buf[OGG_MAX_PACKET_SIZE];
} OggStreamReasm;

/* ---- Static state (zero-initialized BSS, no heap, small stack) ---- */

static DWORD g_crc_table[256];
static DWORD g_crc_ready = 0;
static OggStreamReasm g_streams[OGG_MAX_STREAMS];
static BYTE g_scratch[OGG_SCRATCH_BUF_SIZE];

/* ---- Freestanding byte/endian helpers ---- */

INTERNAL void ogg_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; ++i) {
        p[i] = 0u;
    }
}

INTERNAL void ogg_copy(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = src;
    DWORD i;
    if (d == s || len == 0u) {
        return;
    }
    for (i = 0; i < len; ++i) {
        d[i] = s[i];
    }
}

INTERNAL DWORD ogg_read_le16(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8);
}

INTERNAL DWORD ogg_read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD ogg_read_le64(const BYTE *p) {
    return (QWORD)ogg_read_le32(p) | ((QWORD)ogg_read_le32(p + 4) << 32);
}

INTERNAL DWORD ogg_read_be16(const BYTE *p) {
    return ((DWORD)p[0] << 8) | (DWORD)p[1];
}

INTERNAL DWORD ogg_read_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

INTERNAL void ogg_write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void ogg_write_le64(BYTE *p, QWORD v) {
    ogg_write_le32(p, (DWORD)(v & 0xFFFFFFFFu));
    ogg_write_le32(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFu));
}

INTERNAL int ogg_has_magic_oggs(const BYTE *p) {
    return p[0] == 0x4Fu /* 'O' */
        && p[1] == 0x67u /* 'g' */
        && p[2] == 0x67u /* 'g' */
        && p[3] == 0x53u;/* 'S' */
}

/* ---- Ogg non-reflected CRC-32 (poly 0x04C11DB7, init 0, xorout 0) ---- */

WASM_EXPORT void ogg_crc32_init(void) {
    DWORD i;
    if (g_crc_ready != 0u) {
        return;
    }
    for (i = 0u; i < 256u; ++i) {
        DWORD r = i << 24;
        DWORD j;
        for (j = 0u; j < 8u; ++j) {
            if ((r & 0x80000000u) != 0u) {
                r = (r << 1) ^ OGG_CRC32_POLY;
            } else {
                r <<= 1;
            }
        }
        g_crc_table[i] = r;
    }
    g_crc_ready = 1u;
}

WASM_EXPORT DWORD ogg_crc32_update(DWORD crc, const BYTE *data, DWORD len) {
    DWORD i;
    if (g_crc_ready == 0u) {
        ogg_crc32_init();
    }
    if (data == NULL || len == 0u) {
        return crc;
    }
    for (i = 0u; i < len; ++i) {
        DWORD idx = ((crc >> 24) ^ (DWORD)data[i]) & 0xFFu;
        crc = (crc << 8) ^ g_crc_table[idx];
    }
    return crc;
}

WASM_EXPORT DWORD ogg_crc32(const BYTE *data, DWORD len) {
    return ogg_crc32_update(0u, data, len);
}

WASM_EXPORT DWORD ogg_page_crc_compute(const BYTE *page, DWORD page_size) {
    DWORD crc = 0u;
    DWORD i;
    if (page == NULL || page_size < OGG_HEADER_FIXED_SIZE) {
        return 0u;
    }
    if (g_crc_ready == 0u) {
        ogg_crc32_init();
    }
    for (i = 0u; i < page_size; ++i) {
        BYTE b = (i >= OGG_CRC_OFFSET && i < OGG_CRC_OFFSET + 4u) ? 0u : page[i];
        DWORD idx = ((crc >> 24) ^ (DWORD)b) & 0xFFu;
        crc = (crc << 8) ^ g_crc_table[idx];
    }
    return crc;
}

WASM_EXPORT LONG ogg_page_crc_verify(const BYTE *page, DWORD page_size) {
    DWORD expected;
    DWORD actual;
    if (page == NULL) {
        return OGG_ERR_INVALID;
    }
    if (page_size < OGG_HEADER_FIXED_SIZE) {
        return OGG_ERR_TRUNCATED;
    }
    expected = ogg_read_le32(page + OGG_CRC_OFFSET);
    actual = ogg_page_crc_compute(page, page_size);
    return (expected == actual) ? OGG_OK : OGG_ERR_BAD_CRC;
}

WASM_EXPORT LONG ogg_page_crc_update_inplace(BYTE *page, DWORD page_size) {
    DWORD crc;
    if (page == NULL) {
        return OGG_ERR_INVALID;
    }
    if (page_size < OGG_HEADER_FIXED_SIZE) {
        return OGG_ERR_TRUNCATED;
    }
    crc = ogg_page_crc_compute(page, page_size);
    ogg_write_le32(page + OGG_CRC_OFFSET, crc);
    return OGG_OK;
}

/* ---- Page header parse, scan, and write ---- */

WASM_EXPORT LONG ogg_page_find_sync(const BYTE *buf, DWORD len, DWORD start_offset) {
    DWORD i;
    if (buf == NULL) {
        return OGG_ERR_INVALID;
    }
    if (start_offset >= len || len - start_offset < OGG_MAGIC_SIZE) {
        return OGG_ERR_NOT_FOUND;
    }
    for (i = start_offset; i <= len - OGG_MAGIC_SIZE; ++i) {
        if (ogg_has_magic_oggs(buf + i)) {
            return (LONG)i;
        }
    }
    return OGG_ERR_NOT_FOUND;
}

WASM_EXPORT LONG ogg_page_parse_header(const BYTE *buf, DWORD len, OggPageHeader *out) {
    DWORD seg_count;
    DWORD header_size;
    DWORD body_size = 0u;
    DWORD i;

    if (buf == NULL || out == NULL) {
        return OGG_ERR_INVALID;
    }
    if (len < OGG_HEADER_FIXED_SIZE) {
        return OGG_ERR_TRUNCATED;
    }
    if (!ogg_has_magic_oggs(buf)) {
        return OGG_ERR_BAD_MAGIC;
    }
    if (buf[4] != OGG_VERSION_0) {
        return OGG_ERR_BAD_VERSION;
    }
    if ((buf[5] & 0xF8u) != 0u) {
        return OGG_ERR_BAD_HEADER;
    }

    seg_count = (DWORD)buf[26];
    header_size = OGG_HEADER_FIXED_SIZE + seg_count;
    if (len < header_size) {
        return OGG_ERR_TRUNCATED;
    }

    for (i = 0u; i < seg_count; ++i) {
        body_size += (DWORD)buf[OGG_HEADER_FIXED_SIZE + i];
    }

    out->version          = buf[4];
    out->header_type      = buf[5];
    out->page_segments    = buf[26];
    out->reserved         = 0u;
    out->granule_position = ogg_read_le64(buf + 6);
    out->bitstream_serial = ogg_read_le32(buf + 14);
    out->page_sequence    = ogg_read_le32(buf + 18);
    out->crc_checksum     = ogg_read_le32(buf + 22);
    out->header_size      = header_size;
    out->body_size        = body_size;
    out->page_size        = header_size + body_size;
    return OGG_OK;
}

WASM_EXPORT LONG ogg_page_verify(const BYTE *buf, DWORD len, OggPageHeader *out) {
    OggPageHeader local_hdr;
    OggPageHeader *hdr = (out != NULL) ? out : &local_hdr;
    LONG rc = ogg_page_parse_header(buf, len, hdr);
    if (rc != OGG_OK) {
        return rc;
    }
    if (len < hdr->page_size) {
        return OGG_ERR_TRUNCATED;
    }
    return ogg_page_crc_verify(buf, hdr->page_size);
}

WASM_EXPORT LONG ogg_page_is_continued(const OggPageHeader *hdr) {
    if (hdr == NULL) {
        return OGG_ERR_INVALID;
    }
    return (hdr->header_type & OGG_FLAG_CONTINUED) ? 1 : 0;
}

WASM_EXPORT LONG ogg_page_is_bos(const OggPageHeader *hdr) {
    if (hdr == NULL) {
        return OGG_ERR_INVALID;
    }
    return (hdr->header_type & OGG_FLAG_BOS) ? 1 : 0;
}

WASM_EXPORT LONG ogg_page_is_eos(const OggPageHeader *hdr) {
    if (hdr == NULL) {
        return OGG_ERR_INVALID;
    }
    return (hdr->header_type & OGG_FLAG_EOS) ? 1 : 0;
}

WASM_EXPORT LONG ogg_page_calc_lacing(DWORD packet_len, BYTE finalized,
                                      BYTE *lacing_out, DWORD lacing_cap) {
    DWORD full_segs = packet_len / 255u;
    DWORD rem = packet_len % 255u;
    DWORD needed = full_segs + ((finalized != 0u) ? 1u : 0u);
    DWORD i;

    if (needed == 0u) {
        return 0;
    }
    if (needed > OGG_MAX_SEGMENTS) {
        return OGG_ERR_OVERFLOW;
    }
    if (lacing_out == NULL) {
        return (LONG)needed;
    }
    if (lacing_cap < needed) {
        return OGG_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < full_segs; ++i) {
        lacing_out[i] = 255u;
    }
    if (finalized != 0u) {
        lacing_out[full_segs] = (BYTE)rem;
    }
    return (LONG)needed;
}

WASM_EXPORT LONG ogg_page_write(const OggPageHeader *hdr,
                                const BYTE *lacing, BYTE lacing_count,
                                const BYTE *body, DWORD body_len,
                                BYTE *out, DWORD out_cap, DWORD *out_len) {
    DWORD header_size = OGG_HEADER_FIXED_SIZE + (DWORD)lacing_count;
    DWORD sum = 0u;
    DWORD total_size;
    DWORD crc;
    DWORD i;

    if (hdr == NULL || out == NULL) {
        return OGG_ERR_INVALID;
    }
    if (hdr->version != OGG_VERSION_0) {
        return OGG_ERR_BAD_VERSION;
    }
    if ((hdr->header_type & 0xF8u) != 0u) {
        return OGG_ERR_BAD_HEADER;
    }
    if (lacing_count > 0u && lacing == NULL) {
        return OGG_ERR_INVALID;
    }
    for (i = 0u; i < (DWORD)lacing_count; ++i) {
        sum += (DWORD)lacing[i];
    }
    if (sum != body_len) {
        return OGG_ERR_BAD_HEADER;
    }
    if (body_len > 0u && body == NULL) {
        return OGG_ERR_INVALID;
    }

    total_size = header_size + body_len;
    if (out_cap < total_size) {
        return OGG_ERR_BUFFER_SMALL;
    }

    out[0] = 0x4Fu; /* 'O' */
    out[1] = 0x67u; /* 'g' */
    out[2] = 0x67u; /* 'g' */
    out[3] = 0x53u; /* 'S' */
    out[4] = OGG_VERSION_0;
    out[5] = hdr->header_type;
    ogg_write_le64(out + 6, hdr->granule_position);
    ogg_write_le32(out + 14, hdr->bitstream_serial);
    ogg_write_le32(out + 18, hdr->page_sequence);
    ogg_write_le32(out + 22, 0u);
    out[26] = lacing_count;

    if (lacing_count > 0u) {
        ogg_copy(out + OGG_HEADER_FIXED_SIZE, lacing, (DWORD)lacing_count);
    }
    if (body_len > 0u) {
        ogg_copy(out + header_size, body, body_len);
    }

    crc = ogg_page_crc_compute(out, total_size);
    ogg_write_le32(out + OGG_CRC_OFFSET, crc);

    if (out_len != NULL) {
        *out_len = total_size;
    }
    return OGG_OK;
}

WASM_EXPORT LONG ogg_page_write_packet(DWORD serial, DWORD page_seq, QWORD granule,
                                       BYTE header_type,
                                       const BYTE *packet, DWORD packet_len,
                                       BYTE *out, DWORD out_cap, DWORD *out_len) {
    BYTE lacing[OGG_MAX_SEGMENTS];
    OggPageHeader hdr;
    LONG lacing_count;

    if (packet_len > OGG_MAX_BODY_SIZE) {
        return OGG_ERR_OVERFLOW;
    }
    if (packet_len > 0u && packet == NULL) {
        return OGG_ERR_INVALID;
    }
    /* An exact multiple of 255 * 255 cannot include the 0x00 terminator in one page. */
    lacing_count = ogg_page_calc_lacing(packet_len, 1u, lacing, OGG_MAX_SEGMENTS);
    if (lacing_count < 0) {
        return lacing_count;
    }

    ogg_zero((BYTE *)&hdr, (DWORD)sizeof(hdr));
    hdr.version          = OGG_VERSION_0;
    hdr.header_type      = header_type;
    hdr.page_segments    = (BYTE)lacing_count;
    hdr.granule_position = granule;
    hdr.bitstream_serial = serial;
    hdr.page_sequence    = page_seq;

    return ogg_page_write(&hdr, lacing, (BYTE)lacing_count,
                          packet, packet_len, out, out_cap, out_len);
}

/* ---- Lacing segment table walker ---- */

WASM_EXPORT LONG ogg_lacing_init(OggLacingState *st, const OggPageHeader *hdr) {
    if (st == NULL || hdr == NULL) {
        return OGG_ERR_INVALID;
    }
    st->seg_index   = 0u;
    st->seg_count   = (DWORD)hdr->page_segments;
    st->body_offset = 0u;
    st->body_size   = hdr->body_size;
    st->continued   = (hdr->header_type & OGG_FLAG_CONTINUED) ? 1u : 0u;
    st->done        = (hdr->page_segments == 0u) ? 1u : 0u;
    st->reserved    = 0u;
    return OGG_OK;
}

WASM_EXPORT LONG ogg_lacing_next(OggLacingState *st, const BYTE *seg_table,
                                 OggPacketSpan *out) {
    DWORD start_off;
    DWORD pkt_len = 0u;
    BYTE starts_cont;
    BYTE complete = 0u;

    if (st == NULL || out == NULL) {
        return OGG_ERR_INVALID;
    }
    if (st->done != 0u || st->seg_index >= st->seg_count) {
        st->done = 1u;
        return 0;
    }
    if (seg_table == NULL) {
        return OGG_ERR_INVALID;
    }

    start_off = st->body_offset;
    starts_cont = (st->seg_index == 0u && st->continued != 0u) ? 1u : 0u;

    while (st->seg_index < st->seg_count) {
        BYTE seg = seg_table[st->seg_index++];
        if (st->body_offset + (DWORD)seg > st->body_size) {
            st->done = 1u;
            return OGG_ERR_TRUNCATED;
        }
        pkt_len += (DWORD)seg;
        st->body_offset += (DWORD)seg;
        if (seg < 255u) {
            complete = 1u;
            break;
        }
    }

    if (st->seg_index >= st->seg_count) {
        st->done = 1u;
    }

    out->offset           = start_off;
    out->length           = pkt_len;
    out->starts_continued = starts_cont;
    out->complete         = complete;
    out->reserved         = 0u;
    return 1;
}

WASM_EXPORT LONG ogg_page_count_packets(const BYTE *page, DWORD page_size,
                                        DWORD *out_complete, DWORD *out_spanning) {
    OggPageHeader hdr;
    OggLacingState st;
    OggPacketSpan span;
    DWORD complete = 0u;
    DWORD spanning = 0u;
    LONG rc;

    rc = ogg_page_parse_header(page, page_size, &hdr);
    if (rc != OGG_OK) {
        return rc;
    }
    if (page_size < hdr.page_size) {
        return OGG_ERR_TRUNCATED;
    }
    rc = ogg_lacing_init(&st, &hdr);
    if (rc != OGG_OK) {
        return rc;
    }

    for (;;) {
        rc = ogg_lacing_next(&st, page + OGG_HEADER_FIXED_SIZE, &span);
        if (rc < 0) {
            return rc;
        }
        if (rc == 0) {
            break;
        }
        if (span.complete != 0u) {
            ++complete;
        } else {
            ++spanning;
        }
    }

    if (out_complete != NULL) {
        *out_complete = complete;
    }
    if (out_spanning != NULL) {
        *out_spanning = spanning;
    }
    return OGG_OK;
}

/* ---- Multi-page packet reassembler ---- */

WASM_EXPORT LONG ogg_reasm_reset_slot(DWORD slot) {
    if (slot >= OGG_MAX_STREAMS) {
        return OGG_ERR_BAD_INDEX;
    }
    ogg_zero((BYTE *)&g_streams[slot], (DWORD)sizeof(OggStreamReasm));
    return OGG_OK;
}

WASM_EXPORT void ogg_reasm_reset(void) {
    DWORD i;
    for (i = 0u; i < OGG_MAX_STREAMS; ++i) {
        (void)ogg_reasm_reset_slot(i);
    }
}

WASM_EXPORT LONG ogg_reasm_submit_page(DWORD slot, const BYTE *page, DWORD page_size,
                                       DWORD verify_crc) {
    OggStreamReasm *rs;
    OggPageHeader hdr;
    DWORD seq_gap = 0u;
    LONG rc;

    if (slot >= OGG_MAX_STREAMS) {
        return OGG_ERR_BAD_INDEX;
    }
    if (page == NULL) {
        return OGG_ERR_INVALID;
    }

    rs = &g_streams[slot];
    rc = ogg_page_parse_header(page, page_size, &hdr);
    if (rc != OGG_OK) {
        return rc;
    }
    if (page_size < hdr.page_size) {
        return OGG_ERR_TRUNCATED;
    }
    if (verify_crc != 0u) {
        rc = ogg_page_crc_verify(page, hdr.page_size);
        if (rc != OGG_OK) {
            ++rs->crc_errors;
            return rc;
        }
    }

    if (rs->active == 0u) {
        rs->active            = 1u;
        rs->serial            = hdr.bitstream_serial;
        rs->expected_page_seq = hdr.page_sequence;
    } else if (hdr.bitstream_serial != rs->serial) {
        return OGG_ERR_SERIAL;
    }

    if (hdr.page_sequence != rs->expected_page_seq) {
        ++rs->seq_gaps;
        seq_gap = 1u;
        /* Drop any partial packet from before the gap. */
        rs->in_packet         = 0u;
        rs->pending_len       = 0u;
        rs->in_packet_seq_gap = 1u;
        rs->in_packet_bos     = 0u;
        rs->in_packet_spanned = 0u;
    } else if (rs->in_packet == 0u && (hdr.header_type & OGG_FLAG_CONTINUED) != 0u) {
        /* Unexpected continuation with no prior partial packet. */
        rs->in_packet_seq_gap = 1u;
    }

    rs->expected_page_seq = hdr.page_sequence + 1u;
    rs->last_granule      = hdr.granule_position;
    ++rs->pages_seen;
    if ((hdr.header_type & OGG_FLAG_BOS) != 0u) {
        rs->bos_seen = 1u;
    }
    if ((hdr.header_type & OGG_FLAG_EOS) != 0u) {
        rs->eos_seen = 1u;
    }

    rs->cur_hdr = hdr;
    if (hdr.page_segments > 0u) {
        ogg_copy(rs->cur_lacing_table, page + OGG_HEADER_FIXED_SIZE,
                 (DWORD)hdr.page_segments);
    }
    if (hdr.body_size > 0u) {
        ogg_copy(rs->cur_body, page + hdr.header_size, hdr.body_size);
    }
    rs->cur_page_body_off = 0u;
    (void)ogg_lacing_init(&rs->cur_lacing, &rs->cur_hdr);
    rs->has_page = 1u;

    if (seq_gap != 0u) {
        rs->in_packet_seq_gap = 1u;
    }
    return (LONG)hdr.page_size;
}

WASM_EXPORT LONG ogg_reasm_next_packet(DWORD slot, BYTE *out_buf, DWORD out_cap,
                                       DWORD *out_len, QWORD *out_granule,
                                       DWORD *out_flags) {
    OggStreamReasm *rs;
    OggPacketSpan span;
    LONG rc;

    if (slot >= OGG_MAX_STREAMS) {
        return OGG_ERR_BAD_INDEX;
    }
    rs = &g_streams[slot];
    if (rs->has_page == 0u) {
        return 0;
    }

    for (;;) {
        rc = ogg_lacing_next(&rs->cur_lacing, rs->cur_lacing_table, &span);
        if (rc < 0) {
            rs->has_page = 0u;
            return rc;
        }
        if (rc == 0) {
            rs->has_page = 0u;
            return 0;
        }

        if (span.starts_continued != 0u && rs->in_packet == 0u) {
            /* Discard orphan leading continuation segment (no prior packet start). */
            rs->in_packet_seq_gap = 1u;
            if (span.complete != 0u) {
                continue;
            }
            continue;
        }

        if (span.starts_continued == 0u && rs->in_packet != 0u) {
            /* Previous page ended mid-packet, but this page did not set CONTINUED. */
            ++rs->seq_gaps;
            rs->in_packet         = 0u;
            rs->pending_len       = 0u;
            rs->in_packet_seq_gap = 1u;
            rs->in_packet_bos     = 0u;
            rs->in_packet_spanned = 0u;
        }

        if (rs->pending_len + span.length > OGG_MAX_PACKET_SIZE) {
            rs->in_packet   = 0u;
            rs->pending_len = 0u;
            return OGG_ERR_PACKET_FULL;
        }

        if (span.length > 0u) {
            ogg_copy(rs->pending_buf + rs->pending_len,
                     rs->cur_body + span.offset, span.length);
            rs->pending_len += span.length;
        }

        if (rs->in_packet == 0u) {
            rs->in_packet_bos = (rs->cur_hdr.header_type & OGG_FLAG_BOS) ? 1u : 0u;
            rs->in_packet_spanned = 0u;
        } else {
            rs->in_packet_spanned = 1u;
        }

        if (span.complete == 0u) {
            rs->in_packet = 1u;
            rs->in_packet_spanned = 1u;
            /* Continue loop; next call to ogg_lacing_next returns 0 and awaits next page. */
            continue;
        }

        /* Complete packet ready. */
        {
            DWORD pkt_len = rs->pending_len;
            DWORD flags = 0u;

            if (rs->in_packet_bos != 0u) {
                flags |= OGG_PKT_FLAG_BOS;
            }
            if ((rs->cur_hdr.header_type & OGG_FLAG_EOS) != 0u && rs->cur_lacing.done != 0u) {
                flags |= OGG_PKT_FLAG_EOS;
            }
            if (rs->in_packet_spanned != 0u) {
                flags |= OGG_PKT_FLAG_SPANNED;
            }
            if (rs->in_packet_seq_gap != 0u) {
                flags |= OGG_PKT_FLAG_SEQ_GAP;
            }

            if (out_len != NULL) {
                *out_len = pkt_len;
            }
            if (out_granule != NULL) {
                *out_granule = rs->cur_hdr.granule_position;
            }
            if (out_flags != NULL) {
                *out_flags = flags;
            }

            rs->in_packet         = 0u;
            rs->pending_len       = 0u;
            rs->in_packet_bos     = 0u;
            rs->in_packet_spanned = 0u;
            rs->in_packet_seq_gap = 0u;
            ++rs->packets_completed;

            if (out_buf != NULL) {
                if (out_cap < pkt_len) {
                    return OGG_ERR_BUFFER_SMALL;
                }
                if (pkt_len > 0u) {
                    ogg_copy(out_buf, rs->pending_buf, pkt_len);
                }
            }
            return 1;
        }
    }
}

WASM_EXPORT LONG ogg_reasm_get_stats(DWORD slot, DWORD *out_pages,
                                     DWORD *out_packets, DWORD *out_crc_errors,
                                     DWORD *out_seq_gaps) {
    OggStreamReasm *rs;
    if (slot >= OGG_MAX_STREAMS) {
        return OGG_ERR_BAD_INDEX;
    }
    rs = &g_streams[slot];
    if (out_pages != NULL) {
        *out_pages = rs->pages_seen;
    }
    if (out_packets != NULL) {
        *out_packets = rs->packets_completed;
    }
    if (out_crc_errors != NULL) {
        *out_crc_errors = rs->crc_errors;
    }
    if (out_seq_gaps != NULL) {
        *out_seq_gaps = rs->seq_gaps;
    }
    return OGG_OK;
}

WASM_EXPORT LONG ogg_extract_packets(const BYTE *stream, DWORD stream_len,
                                     DWORD filter_serial, DWORD use_serial_filter,
                                     DWORD verify_crc,
                                     DWORD *out_pages, DWORD *out_packets,
                                     DWORD *out_crc_errors) {
    DWORD off = 0u;
    DWORD pages = 0u;
    DWORD packets = 0u;
    DWORD crc_errors = 0u;
    LONG rc;

    if (stream == NULL) {
        return OGG_ERR_INVALID;
    }
    (void)ogg_reasm_reset_slot(0u);

    while (off < stream_len) {
        OggPageHeader hdr;
        LONG sync = ogg_page_find_sync(stream, stream_len, off);
        if (sync < 0) {
            break;
        }
        off = (DWORD)sync;
        rc = ogg_page_parse_header(stream + off, stream_len - off, &hdr);
        if (rc != OGG_OK) {
            off += 1u;
            continue;
        }
        if (stream_len - off < hdr.page_size) {
            break;
        }
        if (use_serial_filter != 0u && hdr.bitstream_serial != filter_serial) {
            off += hdr.page_size;
            continue;
        }
        if (verify_crc != 0u && ogg_page_crc_verify(stream + off, hdr.page_size) != OGG_OK) {
            ++crc_errors;
            off += hdr.page_size;
            continue;
        }

        rc = ogg_reasm_submit_page(0u, stream + off, hdr.page_size, 0u);
        if (rc < 0) {
            off += hdr.page_size;
            continue;
        }
        ++pages;
        for (;;) {
            DWORD plen = 0u;
            rc = ogg_reasm_next_packet(0u, NULL, 0u, &plen, NULL, NULL);
            if (rc <= 0) {
                break;
            }
            ++packets;
        }
        off += hdr.page_size;
    }

    if (out_pages != NULL) {
        *out_pages = pages;
    }
    if (out_packets != NULL) {
        *out_packets = packets;
    }
    if (out_crc_errors != NULL) {
        *out_crc_errors = crc_errors;
    }
    return OGG_OK;
}

/* ---- BOS header sniffers ---- */

INTERNAL int ogg_match_opus_head(const BYTE *pkt, DWORD len) {
    return len >= 8u
        && pkt[0] == 0x4Fu /* 'O' */
        && pkt[1] == 0x70u /* 'p' */
        && pkt[2] == 0x75u /* 'u' */
        && pkt[3] == 0x73u /* 's' */
        && pkt[4] == 0x48u /* 'H' */
        && pkt[5] == 0x65u /* 'e' */
        && pkt[6] == 0x61u /* 'a' */
        && pkt[7] == 0x64u;/* 'd' */
}

INTERNAL int ogg_match_vorbis_id(const BYTE *pkt, DWORD len) {
    return len >= 7u
        && pkt[0] == 0x01u
        && pkt[1] == 0x76u /* 'v' */
        && pkt[2] == 0x6Fu /* 'o' */
        && pkt[3] == 0x72u /* 'r' */
        && pkt[4] == 0x62u /* 'b' */
        && pkt[5] == 0x69u /* 'i' */
        && pkt[6] == 0x73u;/* 's' */
}

INTERNAL int ogg_match_flac_bos(const BYTE *pkt, DWORD len) {
    return len >= 5u
        && pkt[0] == 0x7Fu
        && pkt[1] == 0x46u /* 'F' */
        && pkt[2] == 0x4Cu /* 'L' */
        && pkt[3] == 0x41u /* 'A' */
        && pkt[4] == 0x43u;/* 'C' */
}

INTERNAL int ogg_is_pow2(DWORD v) {
    return v != 0u && (v & (v - 1u)) == 0u;
}

WASM_EXPORT DWORD ogg_sniff_bos(const BYTE *pkt, DWORD len) {
    if (pkt == NULL) {
        return OGG_CODEC_UNKNOWN;
    }
    if (ogg_match_opus_head(pkt, len)) {
        return OGG_CODEC_OPUS;
    }
    if (ogg_match_vorbis_id(pkt, len)) {
        return OGG_CODEC_VORBIS;
    }
    if (ogg_match_flac_bos(pkt, len)) {
        return OGG_CODEC_FLAC;
    }
    return OGG_CODEC_UNKNOWN;
}

WASM_EXPORT LONG ogg_parse_opus_head(const BYTE *pkt, DWORD len, OggOpusHead *out) {
    BYTE version;
    BYTE channels;
    BYTE family;
    SHORT gain;

    if (pkt == NULL || out == NULL) {
        return OGG_ERR_INVALID;
    }
    if (len < 19u) {
        return OGG_ERR_TRUNCATED;
    }
    if (!ogg_match_opus_head(pkt, len)) {
        return OGG_ERR_BAD_MAGIC;
    }

    version = pkt[8];
    if ((version & 0xF0u) != 0u) {
        return OGG_ERR_BAD_VERSION;
    }
    channels = pkt[9];
    if (channels == 0u) {
        return OGG_ERR_BAD_HEADER;
    }
    gain = (SHORT)ogg_read_le16(pkt + 16);
    family = pkt[18];

    out->version                = version;
    out->channel_count          = channels;
    out->pre_skip               = (WORD)ogg_read_le16(pkt + 10);
    out->input_sample_rate      = ogg_read_le32(pkt + 12);
    out->output_gain_q78        = (LONG)gain;
    out->channel_mapping_family = family;
    out->stream_count           = 0u;
    out->coupled_count          = 0u;
    out->has_mapping            = 0u;

    if (family != 0u) {
        if (len < 21u + (DWORD)channels) {
            return OGG_ERR_TRUNCATED;
        }
        out->stream_count = pkt[19];
        out->coupled_count = pkt[20];
        out->has_mapping = 1u;
    }
    return OGG_OK;
}

WASM_EXPORT LONG ogg_parse_vorbis_id(const BYTE *pkt, DWORD len, OggVorbisId *out) {
    DWORD ver;
    DWORD sample_rate;
    DWORD bs0;
    DWORD bs1;
    BYTE channels;
    BYTE framing;

    if (pkt == NULL || out == NULL) {
        return OGG_ERR_INVALID;
    }
    if (len < 30u) {
        return OGG_ERR_TRUNCATED;
    }
    if (!ogg_match_vorbis_id(pkt, len)) {
        return OGG_ERR_BAD_MAGIC;
    }

    ver = ogg_read_le32(pkt + 7);
    if (ver != 0u) {
        return OGG_ERR_BAD_VERSION;
    }
    channels = pkt[11];
    sample_rate = ogg_read_le32(pkt + 12);
    if (channels == 0u || sample_rate == 0u) {
        return OGG_ERR_BAD_HEADER;
    }
    bs0 = 1u << (pkt[28] & 0x0Fu);
    bs1 = 1u << ((pkt[28] >> 4) & 0x0Fu);
    if (bs0 < 64u || bs0 > 8192u || bs1 < 64u || bs1 > 8192u ||
        bs0 > bs1 || !ogg_is_pow2(bs0) || !ogg_is_pow2(bs1)) {
        return OGG_ERR_BAD_HEADER;
    }
    framing = pkt[29] & 0x01u;
    if (framing == 0u) {
        return OGG_ERR_BAD_HEADER;
    }

    out->vorbis_version    = ver;
    out->audio_channels    = channels;
    out->framing_flag      = framing;
    out->reserved          = 0u;
    out->audio_sample_rate = sample_rate;
    out->bitrate_maximum   = (LONG)ogg_read_le32(pkt + 16);
    out->bitrate_nominal   = (LONG)ogg_read_le32(pkt + 20);
    out->bitrate_minimum   = (LONG)ogg_read_le32(pkt + 24);
    out->blocksize_0       = (WORD)bs0;
    out->blocksize_1       = (WORD)bs1;
    return OGG_OK;
}

WASM_EXPORT LONG ogg_parse_flac_bos(const BYTE *pkt, DWORD len, OggFlacBos *out) {
    if (pkt == NULL || out == NULL) {
        return OGG_ERR_INVALID;
    }
    if (len < 9u) {
        return OGG_ERR_TRUNCATED;
    }
    if (!ogg_match_flac_bos(pkt, len)) {
        return OGG_ERR_BAD_MAGIC;
    }

    ogg_zero((BYTE *)out, (DWORD)sizeof(OggFlacBos));
    out->major_version  = pkt[5];
    out->minor_version  = pkt[6];
    out->header_packets = (WORD)ogg_read_be16(pkt + 7);

    if (len >= 13u &&
        pkt[9]  == 0x66u /* 'f' */ &&
        pkt[10] == 0x4Cu /* 'L' */ &&
        pkt[11] == 0x61u /* 'a' */ &&
        pkt[12] == 0x43u /* 'C' */) {
        out->has_flac_marker = 1u;

        if (len >= 51u) {
            BYTE blk_type = pkt[13] & 0x7Fu;
            DWORD blk_len = ogg_read_be24(pkt + 14);
            if (blk_type == 0u && blk_len == 34u) {
                /* STREAMINFO begins at offset 17; sample rate/ch/bps/total at +10..+17. */
                const BYTE *si = pkt + 17;
                DWORD sr = ((DWORD)si[10] << 12)
                         | ((DWORD)si[11] << 4)
                         | ((DWORD)si[12] >> 4);
                BYTE ch = (BYTE)(((si[12] >> 1) & 0x07u) + 1u);
                BYTE bps = (BYTE)((((si[12] & 0x01u) << 4) | ((si[13] >> 4) & 0x0Fu)) + 1u);
                QWORD total = ((QWORD)(si[13] & 0x0Fu) << 32)
                            | ((QWORD)si[14] << 24)
                            | ((QWORD)si[15] << 16)
                            | ((QWORD)si[16] << 8)
                            | (QWORD)si[17];

                out->has_streaminfo  = 1u;
                out->sample_rate     = sr;
                out->channels        = ch;
                out->bits_per_sample = bps;
                out->total_samples   = total;
            }
        }
    }
    return OGG_OK;
}

/* ---- Scratch buffer and ABI metadata ---- */

WASM_EXPORT BYTE *ogg_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD ogg_get_scratch_size(void) {
    return OGG_SCRATCH_BUF_SIZE;
}

WASM_EXPORT DWORD ogg_sizeof_page_header(void) {
    return (DWORD)sizeof(OggPageHeader);
}

WASM_EXPORT DWORD ogg_sizeof_lacing_state(void) {
    return (DWORD)sizeof(OggLacingState);
}

WASM_EXPORT DWORD ogg_sizeof_packet_span(void) {
    return (DWORD)sizeof(OggPacketSpan);
}

WASM_EXPORT DWORD ogg_sizeof_opus_head(void) {
    return (DWORD)sizeof(OggOpusHead);
}

WASM_EXPORT DWORD ogg_sizeof_vorbis_id(void) {
    return (DWORD)sizeof(OggVorbisId);
}

WASM_EXPORT DWORD ogg_sizeof_flac_bos(void) {
    return (DWORD)sizeof(OggFlacBos);
}

WASM_EXPORT DWORD ogg_container_version(void) {
    return 0x00010000u;
}
