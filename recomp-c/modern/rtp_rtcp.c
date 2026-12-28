/*
 * Standalone wasm32 RFC 3550 RTP/RTCP wire-format parser/builder,
 * compound packet walker, sequence wraparound/loss tracker, and
 * interarrival jitter estimator.
 *
 * Origins and specifications:
 *   - RFC 3550 Section 5.1, 5.3.1: RTP fixed header, CSRC list,
 *     extension header (profile + word length), padding trim.
 *   - RFC 3550 Section 6.1 - 6.7: RTCP compound packet framing,
 *     SR (200), RR (201), SDES (202), BYE (203), APP (204), and
 *     24-byte reception report blocks.
 *   - RFC 3550 Appendix A.1: Sequence number validation, wraparound
 *     cycle tracking, dropout/misorder/probation handling.
 *   - RFC 3550 Appendix A.3: Cumulative packets lost and fraction lost.
 *   - RFC 3550 Appendix A.8: Interarrival jitter estimator (Q4 fixed point).
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static scratch buffer only (64 KiB wasm32 stack limit).
 *   - No signed char ABI parameters (uint8_t / BYTE only).
 *   - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and status codes ---- */

#define RTP_ABI_VERSION      0x00010000u

#define RTP_OK               0
#define RTP_ERR_INVALID     -1
#define RTP_ERR_SHORT       -2
#define RTP_ERR_VERSION     -3
#define RTP_ERR_PADDING     -4
#define RTP_ERR_EXTENSION   -5
#define RTP_ERR_LENGTH      -6
#define RTP_ERR_COUNT       -7
#define RTP_ERR_NO_MEM      -8
#define RTP_ERR_NOT_FOUND   -9

/* ---- RFC 3550 constants ---- */

#define RTP_VERSION          2u
#define RTP_MIN_HEADER_LEN   12u
#define RTP_MAX_CSRC         15u
#define RTP_MAX_PT           127u

#define RTCP_MIN_HEADER_LEN  4u
#define RTCP_REPORT_BLK_LEN  24u
#define RTCP_SR_FIXED_LEN    24u  /* ssrc(4) + ntp(8) + rtp_ts(4) + pkt(4) + oct(4) */
#define RTCP_RR_FIXED_LEN    4u   /* ssrc(4) */
#define RTCP_MAX_COUNT       31u

#define RTCP_PT_SR           200u
#define RTCP_PT_RR           201u
#define RTCP_PT_SDES         202u
#define RTCP_PT_BYE          203u
#define RTCP_PT_APP          204u

#define RTCP_SDES_END        0u
#define RTCP_SDES_CNAME      1u
#define RTCP_SDES_NAME       2u
#define RTCP_SDES_EMAIL      3u
#define RTCP_SDES_PHONE      4u
#define RTCP_SDES_LOC        5u
#define RTCP_SDES_TOOL       6u
#define RTCP_SDES_NOTE       7u
#define RTCP_SDES_PRIV       8u

#define RTP_SEQ_MOD          (1u << 16)
#define RTP_MAX_DROPOUT      3000u
#define RTP_MAX_MISORDER     100u
#define RTP_MIN_SEQUENTIAL   2u

#define RTP_SCRATCH_SIZE     16384u

/* ---- Data structures ---- */

typedef struct RtpHeader {
    uint8_t  version;
    uint8_t  padding;
    uint8_t  extension;
    uint8_t  csrc_count;
    uint8_t  marker;
    uint8_t  payload_type;
    uint16_t seq;
    uint32_t timestamp;
    uint32_t ssrc;
    uint32_t csrc[15];
    uint16_t ext_profile;
    uint16_t ext_length_words;
    uint32_t ext_offset;
    uint32_t ext_bytes;
    uint32_t payload_offset;
    uint32_t payload_len;
    uint8_t  pad_len;
    uint8_t  reserved[3];
} RtpHeader;

typedef struct RtcpPacketInfo {
    uint8_t  version;
    uint8_t  padding;
    uint8_t  count;
    uint8_t  payload_type;
    uint16_t length_words;
    uint16_t reserved0;
    uint32_t packet_offset;
    uint32_t packet_bytes;
    uint32_t body_offset;
    uint32_t body_bytes;
    uint8_t  pad_len;
    uint8_t  reserved1[3];
} RtcpPacketInfo;

typedef struct RtcpReportBlock {
    uint32_t ssrc;
    uint8_t  fraction_lost;
    uint8_t  reserved[3];
    int32_t  cumulative_lost;
    uint32_t ext_highest_seq;
    uint32_t jitter;
    uint32_t lsr;
    uint32_t dlsr;
} RtcpReportBlock;

typedef struct RtcpSr {
    uint32_t ssrc;
    uint32_t ntp_msw;
    uint32_t ntp_lsw;
    uint32_t rtp_ts;
    uint32_t sender_packets;
    uint32_t sender_octets;
    uint8_t  report_count;
    uint8_t  reserved[3];
    uint32_t reports_offset;
} RtcpSr;

typedef struct RtcpRr {
    uint32_t ssrc;
    uint8_t  report_count;
    uint8_t  reserved[3];
    uint32_t reports_offset;
} RtcpRr;

typedef struct RtcpBye {
    uint8_t  source_count;
    uint8_t  reason_len;
    uint16_t reserved;
    uint32_t ssrc_offset;
    uint32_t reason_offset;
} RtcpBye;

typedef struct RtcpApp {
    uint8_t  subtype;
    uint8_t  name[4];
    uint8_t  reserved[3];
    uint32_t ssrc;
    uint32_t data_offset;
    uint32_t data_len;
} RtcpApp;

typedef struct RtcpSdesItem {
    uint32_t ssrc;
    uint8_t  type;
    uint8_t  length;
    uint16_t reserved;
    uint32_t value_offset;
} RtcpSdesItem;

typedef struct RtcpWalker {
    const uint8_t *buf;
    uint32_t len;
    uint32_t offset;
    uint32_t packet_index;
} RtcpWalker;

typedef struct RtpSource {
    uint16_t max_seq;
    uint16_t reserved;
    uint32_t cycles;
    uint32_t base_seq;
    uint32_t bad_seq;
    uint32_t probation;
    uint32_t received;
    uint32_t expected_prior;
    uint32_t received_prior;
    uint32_t transit;
    uint32_t jitter;
} RtpSource;

/* ---- Static scratch buffer ---- */

static uint8_t g_scratch[RTP_SCRATCH_SIZE];

/* ---- Freestanding memory and endian helpers ---- */

static void rtp_zero(void *dst, uint32_t n) {
    volatile uint8_t *p = (volatile uint8_t *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static void rtp_copy(void *dst, const void *src, uint32_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static uint16_t rd_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t rd_be24_u(const uint8_t *p) {
    return ((uint32_t)p[0] << 16) | ((uint32_t)p[1] << 8) | (uint32_t)p[2];
}

static int32_t rd_be24_s(const uint8_t *p) {
    uint32_t v = rd_be24_u(p);
    if ((v & 0x00800000u) != 0u) {
        v |= 0xFF000000u;
    }
    return (int32_t)v;
}

static uint32_t rd_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void wr_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void wr_be24(uint8_t *p, int32_t v) {
    uint32_t u = (uint32_t)v;
    p[0] = (uint8_t)((u >> 16) & 0xFFu);
    p[1] = (uint8_t)((u >> 8) & 0xFFu);
    p[2] = (uint8_t)(u & 0xFFu);
}

static void wr_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* ---- Module metadata and scratch access ---- */

WASM_EXPORT uint32_t rtp_abi_version(void) {
    return RTP_ABI_VERSION;
}

WASM_EXPORT BYTE *rtp_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t rtp_scratch_size(void) {
    return RTP_SCRATCH_SIZE;
}

WASM_EXPORT int32_t rtp_header_sizeof(void) {
    return (int32_t)sizeof(RtpHeader);
}

WASM_EXPORT int32_t rtp_source_sizeof(void) {
    return (int32_t)sizeof(RtpSource);
}

WASM_EXPORT int32_t rtcp_struct_sizes(uint32_t *out_sizes, uint32_t count) {
    if (out_sizes == NULL || count < 7u) {
        return RTP_ERR_INVALID;
    }
    out_sizes[0] = (uint32_t)sizeof(RtcpPacketInfo);
    out_sizes[1] = (uint32_t)sizeof(RtcpReportBlock);
    out_sizes[2] = (uint32_t)sizeof(RtcpSr);
    out_sizes[3] = (uint32_t)sizeof(RtcpRr);
    out_sizes[4] = (uint32_t)sizeof(RtcpBye);
    out_sizes[5] = (uint32_t)sizeof(RtcpApp);
    out_sizes[6] = (uint32_t)sizeof(RtcpSdesItem);
    return RTP_OK;
}

/* ---- Section 1: RTP Header Pack / Unpack (RFC 3550 5.1, 5.3.1) ---- */

WASM_EXPORT int32_t rtp_parse_header(const BYTE *pkt, uint32_t pkt_len, RtpHeader *out) {
    uint8_t b0, b1;
    uint8_t version, padding, extension, cc, marker, pt;
    uint32_t pos;
    uint32_t i;

    if (pkt == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    rtp_zero(out, (uint32_t)sizeof(RtpHeader));

    if (pkt_len < RTP_MIN_HEADER_LEN) {
        return RTP_ERR_SHORT;
    }

    b0 = pkt[0];
    b1 = pkt[1];
    version   = (uint8_t)((b0 >> 6) & 0x03u);
    padding   = (uint8_t)((b0 >> 5) & 0x01u);
    extension = (uint8_t)((b0 >> 4) & 0x01u);
    cc        = (uint8_t)(b0 & 0x0Fu);
    marker    = (uint8_t)((b1 >> 7) & 0x01u);
    pt        = (uint8_t)(b1 & 0x7Fu);

    if (version != RTP_VERSION) {
        return RTP_ERR_VERSION;
    }

    out->version      = version;
    out->padding      = padding;
    out->extension    = extension;
    out->csrc_count   = cc;
    out->marker       = marker;
    out->payload_type = pt;
    out->seq          = rd_be16(pkt + 2);
    out->timestamp    = rd_be32(pkt + 4);
    out->ssrc         = rd_be32(pkt + 8);

    pos = RTP_MIN_HEADER_LEN;
    if ((uint32_t)cc * 4u > pkt_len - pos) {
        return RTP_ERR_SHORT;
    }
    for (i = 0; i < (uint32_t)cc; i++) {
        out->csrc[i] = rd_be32(pkt + pos);
        pos += 4u;
    }

    if (extension != 0u) {
        uint16_t ext_len_words;
        uint32_t ext_bytes;
        if (pkt_len - pos < 4u) {
            return RTP_ERR_EXTENSION;
        }
        out->ext_profile = rd_be16(pkt + pos);
        ext_len_words = rd_be16(pkt + pos + 2);
        out->ext_length_words = ext_len_words;
        pos += 4u;

        ext_bytes = (uint32_t)ext_len_words * 4u;
        if (ext_bytes > pkt_len - pos) {
            return RTP_ERR_EXTENSION;
        }
        out->ext_offset = pos;
        out->ext_bytes  = ext_bytes;
        pos += ext_bytes;
    }

    out->payload_offset = pos;
    if (padding != 0u) {
        uint8_t pad_len;
        uint32_t rem = pkt_len - pos;
        if (rem == 0u) {
            return RTP_ERR_PADDING;
        }
        pad_len = pkt[pkt_len - 1u];
        if (pad_len == 0u || (uint32_t)pad_len > rem) {
            return RTP_ERR_PADDING;
        }
        out->pad_len = pad_len;
        out->payload_len = rem - (uint32_t)pad_len;
    } else {
        out->pad_len = 0u;
        out->payload_len = pkt_len - pos;
    }

    return RTP_OK;
}

WASM_EXPORT int32_t rtp_validate_packet(const BYTE *pkt, uint32_t pkt_len) {
    RtpHeader hdr;
    return rtp_parse_header(pkt, pkt_len, &hdr);
}

WASM_EXPORT int32_t rtp_header_size(const RtpHeader *hdr) {
    uint32_t sz;
    if (hdr == NULL) {
        return RTP_ERR_INVALID;
    }
    if (hdr->version != RTP_VERSION || hdr->csrc_count > RTP_MAX_CSRC) {
        return RTP_ERR_INVALID;
    }
    sz = RTP_MIN_HEADER_LEN + (uint32_t)hdr->csrc_count * 4u;
    if (hdr->extension != 0u) {
        sz += 4u + (uint32_t)hdr->ext_length_words * 4u;
    }
    return (int32_t)sz;
}

WASM_EXPORT int32_t rtp_build_header(
    const RtpHeader *hdr,
    const BYTE *ext_data,
    uint32_t ext_bytes,
    const BYTE *payload,
    uint32_t payload_len,
    uint8_t pad_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t total;
    uint32_t pos;
    uint32_t i;
    uint8_t has_pad;
    uint8_t has_ext;

    if (hdr == NULL || out == NULL || out_len == NULL) {
        return RTP_ERR_INVALID;
    }
    if (hdr->version != RTP_VERSION) {
        return RTP_ERR_VERSION;
    }
    if (hdr->csrc_count > RTP_MAX_CSRC || hdr->payload_type > RTP_MAX_PT || hdr->marker > 1u) {
        return RTP_ERR_INVALID;
    }

    has_ext = (hdr->extension != 0u) ? 1u : 0u;
    has_pad = (pad_len != 0u) ? 1u : 0u;

    if (has_ext != 0u) {
        if ((ext_bytes & 3u) != 0u || (ext_bytes >> 2) > 0xFFFFu) {
            return RTP_ERR_EXTENSION;
        }
    } else if (ext_bytes != 0u) {
        return RTP_ERR_INVALID;
    }

    if (payload_len > 0u && payload == NULL) {
        return RTP_ERR_INVALID;
    }

    total = RTP_MIN_HEADER_LEN + (uint32_t)hdr->csrc_count * 4u;
    if (has_ext != 0u) {
        if (ext_bytes > 0xFFFFFFFFu - 4u - total) {
            return RTP_ERR_NO_MEM;
        }
        total += 4u + ext_bytes;
    }
    if (payload_len > 0xFFFFFFFFu - total) {
        return RTP_ERR_NO_MEM;
    }
    total += payload_len;
    if ((uint32_t)pad_len > 0xFFFFFFFFu - total) {
        return RTP_ERR_NO_MEM;
    }
    total += (uint32_t)pad_len;

    if (total > out_cap) {
        return RTP_ERR_NO_MEM;
    }

    out[0] = (uint8_t)(((RTP_VERSION & 0x03u) << 6) |
                       ((has_pad & 0x01u) << 5) |
                       ((has_ext & 0x01u) << 4) |
                       (hdr->csrc_count & 0x0Fu));
    out[1] = (uint8_t)(((hdr->marker & 0x01u) << 7) |
                       (hdr->payload_type & 0x7Fu));
    wr_be16(out + 2, hdr->seq);
    wr_be32(out + 4, hdr->timestamp);
    wr_be32(out + 8, hdr->ssrc);

    pos = RTP_MIN_HEADER_LEN;
    for (i = 0; i < (uint32_t)hdr->csrc_count; i++) {
        wr_be32(out + pos, hdr->csrc[i]);
        pos += 4u;
    }

    if (has_ext != 0u) {
        wr_be16(out + pos, hdr->ext_profile);
        wr_be16(out + pos + 2, (uint16_t)(ext_bytes >> 2));
        pos += 4u;
        if (ext_bytes > 0u) {
            if (ext_data != NULL) {
                rtp_copy(out + pos, ext_data, ext_bytes);
            } else {
                rtp_zero(out + pos, ext_bytes);
            }
            pos += ext_bytes;
        }
    }

    if (payload_len > 0u) {
        rtp_copy(out + pos, payload, payload_len);
        pos += payload_len;
    }

    if (has_pad != 0u) {
        if (pad_len > 1u) {
            rtp_zero(out + pos, (uint32_t)pad_len - 1u);
            pos += (uint32_t)pad_len - 1u;
        }
        out[pos] = pad_len;
        pos += 1u;
    }

    *out_len = pos;
    return RTP_OK;
}

/* ---- Section 2: RTCP Compound Packet Walker & Parsers (RFC 3550 6) ---- */

static int32_t rtcp_decode_common(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t offset,
    RtcpPacketInfo *out
) {
    uint8_t b0, pt, version, padding, count;
    uint16_t len_words;
    uint32_t pkt_bytes;
    uint32_t rem;
    uint8_t pad_len = 0u;

    if (buf == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    if (offset > buf_len || (buf_len - offset) < RTCP_MIN_HEADER_LEN) {
        return RTP_ERR_SHORT;
    }

    rem = buf_len - offset;
    b0        = buf[offset];
    pt        = buf[offset + 1u];
    len_words = rd_be16(buf + offset + 2u);
    version   = (uint8_t)((b0 >> 6) & 0x03u);
    padding   = (uint8_t)((b0 >> 5) & 0x01u);
    count     = (uint8_t)(b0 & 0x1Fu);

    if (version != RTP_VERSION) {
        return RTP_ERR_VERSION;
    }

    pkt_bytes = ((uint32_t)len_words + 1u) * 4u;
    if (pkt_bytes > rem) {
        return RTP_ERR_LENGTH;
    }

    if (padding != 0u) {
        if (pkt_bytes <= RTCP_MIN_HEADER_LEN) {
            return RTP_ERR_PADDING;
        }
        pad_len = buf[offset + pkt_bytes - 1u];
        if (pad_len == 0u || (uint32_t)pad_len > (pkt_bytes - RTCP_MIN_HEADER_LEN)) {
            return RTP_ERR_PADDING;
        }
    }

    rtp_zero(out, (uint32_t)sizeof(RtcpPacketInfo));
    out->version       = version;
    out->padding       = padding;
    out->count         = count;
    out->payload_type  = pt;
    out->length_words  = len_words;
    out->packet_offset = offset;
    out->packet_bytes  = pkt_bytes;
    out->body_offset   = offset + RTCP_MIN_HEADER_LEN;
    out->body_bytes    = pkt_bytes - RTCP_MIN_HEADER_LEN - (uint32_t)pad_len;
    out->pad_len       = pad_len;
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_walker_init(RtcpWalker *w, const BYTE *buf, uint32_t len) {
    if (w == NULL || (buf == NULL && len > 0u)) {
        return RTP_ERR_INVALID;
    }
    w->buf = buf;
    w->len = len;
    w->offset = 0u;
    w->packet_index = 0u;
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_walker_next(RtcpWalker *w, RtcpPacketInfo *out) {
    int32_t rc;
    if (w == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    if (w->offset == w->len) {
        return RTP_ERR_NOT_FOUND;
    }
    rc = rtcp_decode_common(w->buf, w->len, w->offset, out);
    if (rc != RTP_OK) {
        return rc;
    }
    w->offset += out->packet_bytes;
    w->packet_index += 1u;
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_validate_compound(const BYTE *buf, uint32_t len, uint32_t *out_count) {
    RtcpWalker w;
    RtcpPacketInfo info;
    int32_t rc;
    uint32_t count = 0u;

    if (buf == NULL || len == 0u) {
        return RTP_ERR_INVALID;
    }
    rc = rtcp_walker_init(&w, buf, len);
    if (rc != RTP_OK) {
        return rc;
    }
    for (;;) {
        rc = rtcp_walker_next(&w, &info);
        if (rc == RTP_ERR_NOT_FOUND) {
            break;
        }
        if (rc != RTP_OK) {
            return rc;
        }
        /* RFC 3550 Section 6.1: first packet in compound MUST be SR or RR. */
        if (count == 0u && info.payload_type != RTCP_PT_SR && info.payload_type != RTCP_PT_RR) {
            return RTP_ERR_INVALID;
        }
        count++;
    }
    if (out_count != NULL) {
        *out_count = count;
    }
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_parse_report_block(const BYTE *ptr, uint32_t avail, RtcpReportBlock *out) {
    if (ptr == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    if (avail < RTCP_REPORT_BLK_LEN) {
        return RTP_ERR_SHORT;
    }
    rtp_zero(out, (uint32_t)sizeof(RtcpReportBlock));
    out->ssrc            = rd_be32(ptr);
    out->fraction_lost   = ptr[4];
    out->cumulative_lost = rd_be24_s(ptr + 5);
    out->ext_highest_seq = rd_be32(ptr + 8);
    out->jitter          = rd_be32(ptr + 12);
    out->lsr             = rd_be32(ptr + 16);
    out->dlsr            = rd_be32(ptr + 20);
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_parse_sr(
    const BYTE *pkt,
    uint32_t pkt_len,
    RtcpSr *out,
    RtcpReportBlock *blocks,
    uint32_t max_blocks
) {
    RtcpPacketInfo info;
    uint32_t body_off;
    uint32_t needed;
    uint32_t i;
    int32_t rc;

    if (pkt == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    rc = rtcp_decode_common(pkt, pkt_len, 0u, &info);
    if (rc != RTP_OK) {
        return rc;
    }
    if (info.payload_type != RTCP_PT_SR) {
        return RTP_ERR_INVALID;
    }
    needed = RTCP_SR_FIXED_LEN + (uint32_t)info.count * RTCP_REPORT_BLK_LEN;
    if (info.body_bytes < needed) {
        return RTP_ERR_SHORT;
    }

    body_off = info.body_offset;
    rtp_zero(out, (uint32_t)sizeof(RtcpSr));
    out->ssrc           = rd_be32(pkt + body_off);
    out->ntp_msw        = rd_be32(pkt + body_off + 4u);
    out->ntp_lsw        = rd_be32(pkt + body_off + 8u);
    out->rtp_ts         = rd_be32(pkt + body_off + 12u);
    out->sender_packets = rd_be32(pkt + body_off + 16u);
    out->sender_octets  = rd_be32(pkt + body_off + 20u);
    out->report_count   = info.count;
    out->reports_offset = body_off + RTCP_SR_FIXED_LEN;

    if (blocks != NULL) {
        uint32_t to_copy = (uint32_t)info.count;
        if (to_copy > max_blocks) {
            to_copy = max_blocks;
        }
        for (i = 0; i < to_copy; i++) {
            uint32_t off = out->reports_offset + i * RTCP_REPORT_BLK_LEN;
            rc = rtcp_parse_report_block(pkt + off, pkt_len - off, &blocks[i]);
            if (rc != RTP_OK) {
                return rc;
            }
        }
    }
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_parse_rr(
    const BYTE *pkt,
    uint32_t pkt_len,
    RtcpRr *out,
    RtcpReportBlock *blocks,
    uint32_t max_blocks
) {
    RtcpPacketInfo info;
    uint32_t body_off;
    uint32_t needed;
    uint32_t i;
    int32_t rc;

    if (pkt == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    rc = rtcp_decode_common(pkt, pkt_len, 0u, &info);
    if (rc != RTP_OK) {
        return rc;
    }
    if (info.payload_type != RTCP_PT_RR) {
        return RTP_ERR_INVALID;
    }
    needed = RTCP_RR_FIXED_LEN + (uint32_t)info.count * RTCP_REPORT_BLK_LEN;
    if (info.body_bytes < needed) {
        return RTP_ERR_SHORT;
    }

    body_off = info.body_offset;
    rtp_zero(out, (uint32_t)sizeof(RtcpRr));
    out->ssrc           = rd_be32(pkt + body_off);
    out->report_count   = info.count;
    out->reports_offset = body_off + RTCP_RR_FIXED_LEN;

    if (blocks != NULL) {
        uint32_t to_copy = (uint32_t)info.count;
        if (to_copy > max_blocks) {
            to_copy = max_blocks;
        }
        for (i = 0; i < to_copy; i++) {
            uint32_t off = out->reports_offset + i * RTCP_REPORT_BLK_LEN;
            rc = rtcp_parse_report_block(pkt + off, pkt_len - off, &blocks[i]);
            if (rc != RTP_OK) {
                return rc;
            }
        }
    }
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_parse_sdes(
    const BYTE *pkt,
    uint32_t pkt_len,
    RtcpSdesItem *items,
    uint32_t max_items,
    uint32_t *out_count
) {
    RtcpPacketInfo info;
    uint32_t pos;
    uint32_t end;
    uint32_t c;
    uint32_t item_count = 0u;
    int32_t rc;

    if (pkt == NULL || out_count == NULL) {
        return RTP_ERR_INVALID;
    }
    rc = rtcp_decode_common(pkt, pkt_len, 0u, &info);
    if (rc != RTP_OK) {
        return rc;
    }
    if (info.payload_type != RTCP_PT_SDES) {
        return RTP_ERR_INVALID;
    }

    pos = info.body_offset;
    end = info.body_offset + info.body_bytes;

    for (c = 0; c < (uint32_t)info.count; c++) {
        uint32_t ssrc;
        if (end - pos < 4u) {
            return RTP_ERR_SHORT;
        }
        ssrc = rd_be32(pkt + pos);
        pos += 4u;

        for (;;) {
            uint8_t item_type;
            uint8_t item_len;
            if (pos >= end) {
                return RTP_ERR_SHORT;
            }
            item_type = pkt[pos++];
            if (item_type == RTCP_SDES_END) {
                /* Each chunk is padded with zero octets to a 32-bit boundary. */
                uint32_t rel = pos - info.packet_offset;
                uint32_t pad = (4u - (rel & 3u)) & 3u;
                if (end - pos < pad) {
                    return RTP_ERR_SHORT;
                }
                pos += pad;
                break;
            }
            if (pos >= end) {
                return RTP_ERR_SHORT;
            }
            item_len = pkt[pos++];
            if ((uint32_t)item_len > (end - pos)) {
                return RTP_ERR_SHORT;
            }
            if (items != NULL && item_count < max_items) {
                items[item_count].ssrc         = ssrc;
                items[item_count].type         = item_type;
                items[item_count].length       = item_len;
                items[item_count].reserved     = 0u;
                items[item_count].value_offset = pos;
            }
            item_count++;
            pos += (uint32_t)item_len;
        }
    }

    *out_count = item_count;
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_parse_bye(
    const BYTE *pkt,
    uint32_t pkt_len,
    RtcpBye *out,
    uint32_t *ssrcs,
    uint32_t max_ssrcs
) {
    RtcpPacketInfo info;
    uint32_t pos;
    uint32_t end;
    uint32_t ssrc_bytes;
    uint32_t i;
    int32_t rc;

    if (pkt == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    rc = rtcp_decode_common(pkt, pkt_len, 0u, &info);
    if (rc != RTP_OK) {
        return rc;
    }
    if (info.payload_type != RTCP_PT_BYE) {
        return RTP_ERR_INVALID;
    }

    pos = info.body_offset;
    end = info.body_offset + info.body_bytes;
    ssrc_bytes = (uint32_t)info.count * 4u;
    if (ssrc_bytes > (end - pos)) {
        return RTP_ERR_SHORT;
    }

    rtp_zero(out, (uint32_t)sizeof(RtcpBye));
    out->source_count = info.count;
    out->ssrc_offset  = pos;

    if (ssrcs != NULL) {
        uint32_t to_copy = (uint32_t)info.count;
        if (to_copy > max_ssrcs) {
            to_copy = max_ssrcs;
        }
        for (i = 0; i < to_copy; i++) {
            ssrcs[i] = rd_be32(pkt + pos + i * 4u);
        }
    }

    pos += ssrc_bytes;
    if (pos < end) {
        uint8_t reason_len = pkt[pos];
        pos += 1u;
        if ((uint32_t)reason_len > (end - pos)) {
            return RTP_ERR_SHORT;
        }
        out->reason_len    = reason_len;
        out->reason_offset = pos;
    }
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_parse_app(const BYTE *pkt, uint32_t pkt_len, RtcpApp *out) {
    RtcpPacketInfo info;
    uint32_t pos;
    int32_t rc;

    if (pkt == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    rc = rtcp_decode_common(pkt, pkt_len, 0u, &info);
    if (rc != RTP_OK) {
        return rc;
    }
    if (info.payload_type != RTCP_PT_APP) {
        return RTP_ERR_INVALID;
    }
    if (info.body_bytes < 8u) {
        return RTP_ERR_SHORT;
    }

    pos = info.body_offset;
    rtp_zero(out, (uint32_t)sizeof(RtcpApp));
    out->subtype     = info.count;
    out->ssrc        = rd_be32(pkt + pos);
    out->name[0]     = pkt[pos + 4u];
    out->name[1]     = pkt[pos + 5u];
    out->name[2]     = pkt[pos + 6u];
    out->name[3]     = pkt[pos + 7u];
    out->data_offset = pos + 8u;
    out->data_len    = info.body_bytes - 8u;
    return RTP_OK;
}

/* ---- RTCP builders ---- */

WASM_EXPORT int32_t rtcp_build_report_block(
    const RtcpReportBlock *blk,
    BYTE *out,
    uint32_t out_cap
) {
    if (blk == NULL || out == NULL) {
        return RTP_ERR_INVALID;
    }
    if (out_cap < RTCP_REPORT_BLK_LEN) {
        return RTP_ERR_NO_MEM;
    }
    wr_be32(out,      blk->ssrc);
    out[4] = blk->fraction_lost;
    wr_be24(out + 5,  blk->cumulative_lost);
    wr_be32(out + 8,  blk->ext_highest_seq);
    wr_be32(out + 12, blk->jitter);
    wr_be32(out + 16, blk->lsr);
    wr_be32(out + 20, blk->dlsr);
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_build_sr(
    const RtcpSr *sr,
    const RtcpReportBlock *blocks,
    uint32_t block_count,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t total;
    uint32_t pos;
    uint32_t i;

    if (sr == NULL || out == NULL || out_len == NULL) {
        return RTP_ERR_INVALID;
    }
    if (block_count > RTCP_MAX_COUNT || (block_count > 0u && blocks == NULL)) {
        return RTP_ERR_COUNT;
    }
    total = RTCP_MIN_HEADER_LEN + RTCP_SR_FIXED_LEN + block_count * RTCP_REPORT_BLK_LEN;
    if (total > out_cap) {
        return RTP_ERR_NO_MEM;
    }

    out[0] = (uint8_t)(((RTP_VERSION & 0x03u) << 6) | (block_count & 0x1Fu));
    out[1] = RTCP_PT_SR;
    wr_be16(out + 2, (uint16_t)((total >> 2) - 1u));

    pos = RTCP_MIN_HEADER_LEN;
    wr_be32(out + pos,       sr->ssrc);
    wr_be32(out + pos + 4u,  sr->ntp_msw);
    wr_be32(out + pos + 8u,  sr->ntp_lsw);
    wr_be32(out + pos + 12u, sr->rtp_ts);
    wr_be32(out + pos + 16u, sr->sender_packets);
    wr_be32(out + pos + 20u, sr->sender_octets);
    pos += RTCP_SR_FIXED_LEN;

    for (i = 0; i < block_count; i++) {
        int32_t rc = rtcp_build_report_block(&blocks[i], out + pos, out_cap - pos);
        if (rc != RTP_OK) {
            return rc;
        }
        pos += RTCP_REPORT_BLK_LEN;
    }

    *out_len = pos;
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_build_rr(
    const RtcpRr *rr,
    const RtcpReportBlock *blocks,
    uint32_t block_count,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t total;
    uint32_t pos;
    uint32_t i;

    if (rr == NULL || out == NULL || out_len == NULL) {
        return RTP_ERR_INVALID;
    }
    if (block_count > RTCP_MAX_COUNT || (block_count > 0u && blocks == NULL)) {
        return RTP_ERR_COUNT;
    }
    total = RTCP_MIN_HEADER_LEN + RTCP_RR_FIXED_LEN + block_count * RTCP_REPORT_BLK_LEN;
    if (total > out_cap) {
        return RTP_ERR_NO_MEM;
    }

    out[0] = (uint8_t)(((RTP_VERSION & 0x03u) << 6) | (block_count & 0x1Fu));
    out[1] = RTCP_PT_RR;
    wr_be16(out + 2, (uint16_t)((total >> 2) - 1u));

    pos = RTCP_MIN_HEADER_LEN;
    wr_be32(out + pos, rr->ssrc);
    pos += RTCP_RR_FIXED_LEN;

    for (i = 0; i < block_count; i++) {
        int32_t rc = rtcp_build_report_block(&blocks[i], out + pos, out_cap - pos);
        if (rc != RTP_OK) {
            return rc;
        }
        pos += RTCP_REPORT_BLK_LEN;
    }

    *out_len = pos;
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_build_sdes_cname(
    uint32_t ssrc,
    const BYTE *cname,
    uint32_t cname_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t chunk_raw;
    uint32_t chunk_padded;
    uint32_t total;
    uint32_t pos;

    if (out == NULL || out_len == NULL || (cname_len > 0u && cname == NULL)) {
        return RTP_ERR_INVALID;
    }
    if (cname_len > 255u) {
        return RTP_ERR_INVALID;
    }

    /* ssrc(4) + type(1) + len(1) + cname + END(1), padded to 32-bit boundary */
    chunk_raw = 4u + 2u + cname_len + 1u;
    chunk_padded = (chunk_raw + 3u) & ~3u;
    total = RTCP_MIN_HEADER_LEN + chunk_padded;
    if (total > out_cap) {
        return RTP_ERR_NO_MEM;
    }

    rtp_zero(out, total);
    out[0] = (uint8_t)(((RTP_VERSION & 0x03u) << 6) | 1u);
    out[1] = RTCP_PT_SDES;
    wr_be16(out + 2, (uint16_t)((total >> 2) - 1u));

    pos = RTCP_MIN_HEADER_LEN;
    wr_be32(out + pos, ssrc);
    pos += 4u;
    out[pos++] = RTCP_SDES_CNAME;
    out[pos++] = (uint8_t)cname_len;
    if (cname_len > 0u) {
        rtp_copy(out + pos, cname, cname_len);
    }
    /* Remaining bytes including SDES_END are already zeroed. */

    *out_len = total;
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_build_bye(
    const uint32_t *ssrcs,
    uint32_t ssrc_count,
    const BYTE *reason,
    uint32_t reason_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t raw;
    uint32_t total;
    uint32_t pos;
    uint32_t i;

    if (out == NULL || out_len == NULL) {
        return RTP_ERR_INVALID;
    }
    if (ssrc_count > RTCP_MAX_COUNT || (ssrc_count > 0u && ssrcs == NULL)) {
        return RTP_ERR_COUNT;
    }
    if (reason_len > 255u || (reason_len > 0u && reason == NULL)) {
        return RTP_ERR_INVALID;
    }

    raw = RTCP_MIN_HEADER_LEN + ssrc_count * 4u;
    if (reason_len > 0u) {
        raw += 1u + reason_len;
    }
    total = (raw + 3u) & ~3u;
    if (total > out_cap) {
        return RTP_ERR_NO_MEM;
    }

    rtp_zero(out, total);
    out[0] = (uint8_t)(((RTP_VERSION & 0x03u) << 6) | (ssrc_count & 0x1Fu));
    out[1] = RTCP_PT_BYE;
    wr_be16(out + 2, (uint16_t)((total >> 2) - 1u));

    pos = RTCP_MIN_HEADER_LEN;
    for (i = 0; i < ssrc_count; i++) {
        wr_be32(out + pos, ssrcs[i]);
        pos += 4u;
    }
    if (reason_len > 0u) {
        out[pos++] = (uint8_t)reason_len;
        rtp_copy(out + pos, reason, reason_len);
    }

    *out_len = total;
    return RTP_OK;
}

WASM_EXPORT int32_t rtcp_build_app(
    uint8_t subtype,
    uint32_t ssrc,
    const BYTE *name,
    const BYTE *data,
    uint32_t data_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_len
) {
    uint32_t total;
    uint32_t pos;

    if (name == NULL || out == NULL || out_len == NULL) {
        return RTP_ERR_INVALID;
    }
    if (subtype > RTCP_MAX_COUNT || (data_len & 3u) != 0u) {
        return RTP_ERR_INVALID;
    }
    if (data_len > 0u && data == NULL) {
        return RTP_ERR_INVALID;
    }
    if (data_len > 0xFFFFFFFFu - (RTCP_MIN_HEADER_LEN + 8u)) {
        return RTP_ERR_NO_MEM;
    }
    total = RTCP_MIN_HEADER_LEN + 8u + data_len;
    if (total > out_cap) {
        return RTP_ERR_NO_MEM;
    }

    out[0] = (uint8_t)(((RTP_VERSION & 0x03u) << 6) | (subtype & 0x1Fu));
    out[1] = RTCP_PT_APP;
    wr_be16(out + 2, (uint16_t)((total >> 2) - 1u));

    pos = RTCP_MIN_HEADER_LEN;
    wr_be32(out + pos, ssrc);
    pos += 4u;
    out[pos++] = name[0];
    out[pos++] = name[1];
    out[pos++] = name[2];
    out[pos++] = name[3];
    if (data_len > 0u) {
        rtp_copy(out + pos, data, data_len);
    }

    *out_len = total;
    return RTP_OK;
}

WASM_EXPORT uint32_t rtcp_ntp_to_lsr(uint32_t ntp_msw, uint32_t ntp_lsw) {
    return ((ntp_msw & 0xFFFFu) << 16) | (ntp_lsw >> 16);
}

WASM_EXPORT uint32_t rtcp_rtt_from_dlsr(uint32_t now_lsr, uint32_t lsr, uint32_t dlsr) {
    uint32_t elapsed;
    if (lsr == 0u) {
        return 0u;
    }
    elapsed = now_lsr - lsr;
    if (elapsed <= dlsr) {
        return 0u;
    }
    return elapsed - dlsr;
}

/* ---- Section 3: RFC 3550 Appendix A.1 Sequence Wraparound & Loss ---- */

WASM_EXPORT void rtp_source_init_seq(RtpSource *s, uint16_t seq) {
    if (s == NULL) {
        return;
    }
    s->base_seq       = (uint32_t)seq;
    s->max_seq        = seq;
    s->bad_seq        = RTP_SEQ_MOD + 1u; /* so seq == bad_seq is false */
    s->cycles         = 0u;
    s->probation      = 0u;
    s->received       = 0u;
    s->received_prior = 0u;
    s->expected_prior = 0u;
    s->transit        = 0u;
    s->jitter         = 0u;
}

WASM_EXPORT int32_t rtp_source_update_seq(RtpSource *s, uint16_t seq) {
    uint16_t udelta;

    if (s == NULL) {
        return RTP_ERR_INVALID;
    }

    udelta = (uint16_t)(seq - s->max_seq);

    /*
     * Source is not valid until RTP_MIN_SEQUENTIAL packets with
     * sequential sequence numbers have been received.
     */
    if (s->probation != 0u) {
        if (seq == (uint16_t)(s->max_seq + 1u)) {
            s->probation--;
            s->max_seq = seq;
            if (s->probation == 0u) {
                rtp_source_init_seq(s, seq);
                s->received++;
                return 1;
            }
        } else {
            s->probation = RTP_MIN_SEQUENTIAL - 1u;
            s->max_seq = seq;
        }
        return 0;
    } else if (udelta < RTP_MAX_DROPOUT) {
        /* In order, with permissible gap. */
        if (seq < s->max_seq) {
            /* Sequence number wrapped - count another 64K cycle. */
            s->cycles += RTP_SEQ_MOD;
        }
        s->max_seq = seq;
    } else if (udelta <= (uint16_t)(RTP_SEQ_MOD - RTP_MAX_MISORDER)) {
        /* The sequence number made a very large jump. */
        if ((uint32_t)seq == s->bad_seq) {
            /*
             * Two sequential packets -- assume that the other side
             * restarted without telling us so just re-sync.
             */
            rtp_source_init_seq(s, seq);
        } else {
            s->bad_seq = ((uint32_t)seq + 1u) & (RTP_SEQ_MOD - 1u);
            return 0;
        }
    } else {
        /* Duplicate or reordered packet. */
    }

    s->received++;
    return 1;
}

WASM_EXPORT uint32_t rtp_source_extended_max_seq(const RtpSource *s) {
    if (s == NULL) {
        return 0u;
    }
    return s->cycles + (uint32_t)s->max_seq;
}

WASM_EXPORT int32_t rtp_source_stats(
    RtpSource *s,
    uint32_t *out_ext_max_seq,
    int32_t *out_cumulative_lost,
    uint8_t *out_fraction_lost
) {
    uint32_t extended_max;
    uint32_t expected;
    int32_t lost;
    uint32_t expected_interval;
    uint32_t received_interval;
    int32_t lost_interval;
    uint8_t fraction;

    if (s == NULL) {
        return RTP_ERR_INVALID;
    }

    extended_max = s->cycles + (uint32_t)s->max_seq;
    expected = extended_max - s->base_seq + 1u;
    lost = (int32_t)(expected - s->received);
    if (lost > 0x7FFFFF) {
        lost = 0x7FFFFF;
    } else if (lost < -0x800000) {
        lost = -0x800000;
    }

    expected_interval = expected - s->expected_prior;
    s->expected_prior = expected;
    received_interval = s->received - s->received_prior;
    s->received_prior = s->received;
    lost_interval = (int32_t)(expected_interval - received_interval);
    if (expected_interval == 0u || lost_interval <= 0) {
        fraction = 0u;
    } else {
        fraction = (uint8_t)(((uint32_t)lost_interval << 8) / expected_interval);
    }

    if (out_ext_max_seq != NULL) {
        *out_ext_max_seq = extended_max;
    }
    if (out_cumulative_lost != NULL) {
        *out_cumulative_lost = lost;
    }
    if (out_fraction_lost != NULL) {
        *out_fraction_lost = fraction;
    }
    return RTP_OK;
}

/* ---- Section 4: RFC 3550 Appendix A.8 Interarrival Jitter ---- */

WASM_EXPORT uint32_t rtp_source_update_jitter(
    RtpSource *s,
    uint32_t arrival_ts,
    uint32_t rtp_ts,
    uint32_t is_first
) {
    uint32_t transit;
    int32_t d;
    uint32_t abs_d;

    if (s == NULL) {
        return 0u;
    }

    transit = arrival_ts - rtp_ts;
    if (is_first != 0u) {
        s->transit = transit;
        s->jitter  = 0u;
        return 0u;
    }

    /* Compute signed difference via unsigned wrap to avoid signed overflow UB. */
    d = (int32_t)(transit - s->transit);
    s->transit = transit;
    abs_d = (d < 0) ? (uint32_t)(0u - (uint32_t)d) : (uint32_t)d;

    /* RFC 3550 Appendix A.8 fixed-point Q4 estimator. */
    s->jitter = s->jitter + abs_d - ((s->jitter + 8u) >> 4);
    return s->jitter >> 4;
}

WASM_EXPORT uint32_t rtp_source_get_jitter_units(const RtpSource *s) {
    if (s == NULL) {
        return 0u;
    }
    return s->jitter >> 4;
}

WASM_EXPORT uint32_t rtp_source_get_jitter_q4(const RtpSource *s) {
    if (s == NULL) {
        return 0u;
    }
    return s->jitter;
}
