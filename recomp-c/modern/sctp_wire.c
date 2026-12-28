/*
 * Standalone RFC 9260 SCTP common header, chunk codec, and CRC-32C checksum
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Wire format references (RFC 9260):
 *   - Section 3.1: 12-byte common header (big-endian ports and vtag,
 *     little-endian CRC-32C checksum in wire order per Section 6.8).
 *   - Section 3.2: 4-byte chunk header (type, flags, BE16 length >= 4),
 *     padded to a 4-byte boundary.
 *   - Section 3.3.1: DATA chunk header (16 bytes including chunk header,
 *     flags E=0x01, B=0x02, U=0x04, I=0x08).
 *   - Section 3.3.2 / 3.3.3: INIT / INIT_ACK fixed header (20 bytes).
 *   - Section 3.3.4: SACK fixed header (16 bytes) with gap ack blocks
 *     and duplicate TSN list.
 *   - Section 6.8 / Appendix B: CRC-32C (Castagnoli, reflected poly
 *     0x82F63B78, init 0xFFFFFFFF, final XOR 0xFFFFFFFF).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 warnings (-Wall -Wextra -Werror), 0 imports.
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Byte loops only (no libc memcpy/memset/memcmp imports).
 *   - uint8_t / uint32_t scalar ABI parameters (avoid signext i8).
 *   - 32-bit arithmetic only (avoid __multi3).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and status codes ---- */

#define SCTP_ABI_VERSION          0x00010000u

#define SCTP_OK                    0
#define SCTP_ERR_INVALID          -1
#define SCTP_ERR_BUFFER_SMALL     -2
#define SCTP_ERR_TRUNCATED        -3
#define SCTP_ERR_BAD_TYPE         -4
#define SCTP_ERR_BAD_LENGTH       -5
#define SCTP_ERR_OVERFLOW         -6
#define SCTP_ERR_BAD_CHECKSUM     -7
#define SCTP_ERR_OUT_OF_RANGE     -8
#define SCTP_ERR_BAD_VALUE        -9

/* ---- RFC 9260 wire constants ---- */

#define SCTP_COMMON_HDR_LEN       12u
#define SCTP_CHECKSUM_OFFSET      8u
#define SCTP_CHUNK_HDR_LEN        4u
#define SCTP_DATA_HDR_LEN         16u
#define SCTP_INIT_HDR_LEN         20u
#define SCTP_SACK_HDR_LEN         16u
#define SCTP_SACK_GAP_LEN         4u
#define SCTP_SACK_DUP_TSN_LEN     4u

#define SCTP_CHUNK_DATA               0u
#define SCTP_CHUNK_INIT               1u
#define SCTP_CHUNK_INIT_ACK           2u
#define SCTP_CHUNK_SACK               3u
#define SCTP_CHUNK_HEARTBEAT          4u
#define SCTP_CHUNK_HEARTBEAT_ACK      5u
#define SCTP_CHUNK_ABORT              6u
#define SCTP_CHUNK_SHUTDOWN           7u
#define SCTP_CHUNK_SHUTDOWN_ACK       8u
#define SCTP_CHUNK_ERROR              9u
#define SCTP_CHUNK_COOKIE_ECHO        10u
#define SCTP_CHUNK_COOKIE_ACK         11u
#define SCTP_CHUNK_SHUTDOWN_COMPLETE  14u

#define SCTP_DATA_FLAG_E          0x01u
#define SCTP_DATA_FLAG_B          0x02u
#define SCTP_DATA_FLAG_U          0x04u
#define SCTP_DATA_FLAG_I          0x08u

#define SCTP_CRC32C_POLY          0x82F63B78u
#define SCTP_CRC32C_INIT          0xFFFFFFFFu

/* ---- Static buffers (keep large arrays off the wasm32 stack) ---- */

#define SCTP_SCRATCH_SIZE         8192u
#define SCTP_OUT_SIZE             8192u

static uint8_t g_sctp_scratch[SCTP_SCRATCH_SIZE];
static uint8_t g_sctp_out[SCTP_OUT_SIZE];

static uint32_t g_crc32c_table[256];
static uint32_t g_crc32c_ready = 0u;

/* ---- Internal byte-order helpers ---- */

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           (uint32_t)p[3];
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0]         |
           ((uint32_t)p[1] << 8)  |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void crc32c_init_table(void) {
    uint32_t i;
    uint32_t j;
    if (g_crc32c_ready) {
        return;
    }
    for (i = 0u; i < 256u; i++) {
        uint32_t c = i;
        for (j = 0u; j < 8u; j++) {
            if (c & 1u) {
                c = (c >> 1) ^ SCTP_CRC32C_POLY;
            } else {
                c >>= 1;
            }
        }
        g_crc32c_table[i] = c;
    }
    g_crc32c_ready = 1u;
}

/* ---- Module ABI helpers ---- */

WASM_EXPORT uint32_t sctp_abi_version(void) {
    return SCTP_ABI_VERSION;
}

WASM_EXPORT uint8_t *sctp_scratch_ptr(void) {
    return g_sctp_scratch;
}

WASM_EXPORT uint32_t sctp_scratch_size(void) {
    return SCTP_SCRATCH_SIZE;
}

WASM_EXPORT uint8_t *sctp_out_ptr(void) {
    return g_sctp_out;
}

WASM_EXPORT uint32_t sctp_out_size(void) {
    return SCTP_OUT_SIZE;
}

WASM_EXPORT void sctp_zero_buf(uint8_t *buf, uint32_t len) {
    uint32_t i;
    if (buf == NULL) {
        return;
    }
    for (i = 0u; i < len; i++) {
        buf[i] = 0u;
    }
}

/* ---- CRC-32C (Castagnoli) and SCTP checksum (RFC 9260 Section 6.8) ---- */

WASM_EXPORT uint32_t sctp_crc32c_init(void) {
    crc32c_init_table();
    return SCTP_CRC32C_INIT;
}

WASM_EXPORT uint32_t sctp_crc32c_update(uint32_t crc, const uint8_t *data, uint32_t len) {
    uint32_t i;
    if (data == NULL || len == 0u) {
        return crc;
    }
    crc32c_init_table();
    for (i = 0u; i < len; i++) {
        uint32_t idx = (crc ^ (uint32_t)data[i]) & 0xFFu;
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    return crc;
}

WASM_EXPORT uint32_t sctp_crc32c_final(uint32_t crc) {
    return crc ^ SCTP_CRC32C_INIT;
}

WASM_EXPORT uint32_t sctp_crc32c(const uint8_t *data, uint32_t len) {
    uint32_t crc = sctp_crc32c_init();
    if (data != NULL && len > 0u) {
        crc = sctp_crc32c_update(crc, data, len);
    }
    return sctp_crc32c_final(crc);
}

WASM_EXPORT uint32_t sctp_packet_compute_checksum(const uint8_t *pkt, uint32_t pkt_len) {
    uint32_t crc;
    uint32_t i;
    if (pkt == NULL || pkt_len < SCTP_COMMON_HDR_LEN) {
        return 0u;
    }
    crc = sctp_crc32c_init();
    for (i = 0u; i < SCTP_CHECKSUM_OFFSET; i++) {
        uint32_t idx = (crc ^ (uint32_t)pkt[i]) & 0xFFu;
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    /* Treat bytes 8..11 as zero without mutating the input buffer. */
    for (i = 0u; i < 4u; i++) {
        uint32_t idx = crc & 0xFFu;
        crc = (crc >> 8) ^ g_crc32c_table[idx];
    }
    if (pkt_len > SCTP_COMMON_HDR_LEN) {
        crc = sctp_crc32c_update(crc, pkt + SCTP_COMMON_HDR_LEN,
                                 pkt_len - SCTP_COMMON_HDR_LEN);
    }
    return sctp_crc32c_final(crc);
}

WASM_EXPORT int32_t sctp_packet_write_checksum(uint8_t *pkt, uint32_t pkt_len) {
    uint32_t crc;
    if (pkt == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (pkt_len < SCTP_COMMON_HDR_LEN) {
        return SCTP_ERR_TRUNCATED;
    }
    crc = sctp_packet_compute_checksum(pkt, pkt_len);
    write_le32(pkt + SCTP_CHECKSUM_OFFSET, crc);
    return SCTP_OK;
}

WASM_EXPORT int32_t sctp_packet_verify_checksum(const uint8_t *pkt, uint32_t pkt_len) {
    uint32_t expected;
    uint32_t actual;
    if (pkt == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (pkt_len < SCTP_COMMON_HDR_LEN) {
        return SCTP_ERR_TRUNCATED;
    }
    expected = sctp_packet_compute_checksum(pkt, pkt_len);
    actual = read_le32(pkt + SCTP_CHECKSUM_OFFSET);
    return (expected == actual) ? 1 : 0;
}

/* ---- 12-byte SCTP common header codec (RFC 9260 Section 3.1) ---- */

WASM_EXPORT int32_t sctp_common_hdr_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t verification_tag,
    uint32_t checksum
) {
    if (out == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (out_cap < SCTP_COMMON_HDR_LEN) {
        return SCTP_ERR_BUFFER_SMALL;
    }
    if (src_port > 0xFFFFu || dst_port > 0xFFFFu) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    write_be16(out + 0u, src_port);
    write_be16(out + 2u, dst_port);
    write_be32(out + 4u, verification_tag);
    /* RFC 9260 Section 6.8: CRC-32C checksum is transmitted little-endian. */
    write_le32(out + 8u, checksum);
    return (int32_t)SCTP_COMMON_HDR_LEN;
}

WASM_EXPORT int32_t sctp_common_hdr_decode(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_src_port,
    uint32_t *out_dst_port,
    uint32_t *out_verification_tag,
    uint32_t *out_checksum
) {
    if (buf == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (len < SCTP_COMMON_HDR_LEN) {
        return SCTP_ERR_TRUNCATED;
    }
    if (out_src_port != NULL) {
        *out_src_port = read_be16(buf + 0u);
    }
    if (out_dst_port != NULL) {
        *out_dst_port = read_be16(buf + 2u);
    }
    if (out_verification_tag != NULL) {
        *out_verification_tag = read_be32(buf + 4u);
    }
    if (out_checksum != NULL) {
        *out_checksum = read_le32(buf + 8u);
    }
    return SCTP_OK;
}

/* ---- 4-byte Chunk header codec and padded walker (RFC 9260 Section 3.2) ---- */

WASM_EXPORT uint32_t sctp_chunk_pad_len(uint32_t chunk_len) {
    if (chunk_len > 0xFFFFFFFCu) {
        return 0u;
    }
    return (chunk_len + 3u) & ~3u;
}

WASM_EXPORT uint32_t sctp_chunk_type_known(uint32_t chunk_type) {
    if (chunk_type <= SCTP_CHUNK_COOKIE_ACK ||
        chunk_type == SCTP_CHUNK_SHUTDOWN_COMPLETE) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT int32_t sctp_chunk_hdr_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t chunk_type,
    uint32_t flags,
    uint32_t length
) {
    if (out == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (out_cap < SCTP_CHUNK_HDR_LEN) {
        return SCTP_ERR_BUFFER_SMALL;
    }
    if (chunk_type > 0xFFu || flags > 0xFFu) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    if (length < SCTP_CHUNK_HDR_LEN || length > 0xFFFFu) {
        return SCTP_ERR_BAD_LENGTH;
    }
    out[0] = (uint8_t)chunk_type;
    out[1] = (uint8_t)flags;
    write_be16(out + 2u, length);
    return (int32_t)SCTP_CHUNK_HDR_LEN;
}

WASM_EXPORT int32_t sctp_chunk_hdr_decode(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_type,
    uint32_t *out_flags,
    uint32_t *out_length
) {
    uint32_t chunk_len;
    if (buf == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (len < SCTP_CHUNK_HDR_LEN) {
        return SCTP_ERR_TRUNCATED;
    }
    chunk_len = read_be16(buf + 2u);
    if (chunk_len < SCTP_CHUNK_HDR_LEN) {
        return SCTP_ERR_BAD_LENGTH;
    }
    if (out_type != NULL) {
        *out_type = (uint32_t)buf[0];
    }
    if (out_flags != NULL) {
        *out_flags = (uint32_t)buf[1];
    }
    if (out_length != NULL) {
        *out_length = chunk_len;
    }
    return SCTP_OK;
}

WASM_EXPORT int32_t sctp_chunk_walk(
    const uint8_t *pkt,
    uint32_t pkt_len,
    uint32_t start_offset,
    uint32_t *out_offsets,
    uint32_t max_chunks
) {
    uint32_t pos = start_offset;
    uint32_t count = 0u;
    if (pkt == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (start_offset > pkt_len) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    while (pos < pkt_len) {
        uint32_t rem = pkt_len - pos;
        uint32_t chunk_len;
        uint32_t padded;
        if (rem < SCTP_CHUNK_HDR_LEN) {
            return SCTP_ERR_TRUNCATED;
        }
        chunk_len = read_be16(pkt + pos + 2u);
        if (chunk_len < SCTP_CHUNK_HDR_LEN) {
            return SCTP_ERR_BAD_LENGTH;
        }
        if (chunk_len > rem) {
            return SCTP_ERR_TRUNCATED;
        }
        if (out_offsets != NULL && count < max_chunks) {
            out_offsets[count] = pos;
        }
        count++;
        padded = sctp_chunk_pad_len(chunk_len);
        if (padded == 0u) {
            return SCTP_ERR_OVERFLOW;
        }
        if (padded > rem) {
            /* Final chunk may omit trailing zero padding if packet ends at chunk_len. */
            if (chunk_len == rem) {
                pos = pkt_len;
            } else {
                return SCTP_ERR_TRUNCATED;
            }
        } else {
            pos += padded;
        }
    }
    if (count > 0x7FFFFFFFu) {
        return SCTP_ERR_OVERFLOW;
    }
    return (int32_t)count;
}

WASM_EXPORT int32_t sctp_chunk_walk_packet(
    const uint8_t *pkt,
    uint32_t pkt_len,
    uint32_t *out_offsets,
    uint32_t max_chunks
) {
    if (pkt == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (pkt_len < SCTP_COMMON_HDR_LEN) {
        return SCTP_ERR_TRUNCATED;
    }
    return sctp_chunk_walk(pkt, pkt_len, SCTP_COMMON_HDR_LEN, out_offsets, max_chunks);
}

/* ---- DATA chunk header codec (16 bytes, RFC 9260 Section 3.3.1) ---- */

WASM_EXPORT int32_t sctp_data_hdr_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t flags,
    uint32_t payload_len,
    uint32_t tsn,
    uint32_t stream_id,
    uint32_t stream_seq,
    uint32_t ppid
) {
    uint32_t total_len;
    if (out == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (out_cap < SCTP_DATA_HDR_LEN) {
        return SCTP_ERR_BUFFER_SMALL;
    }
    if (flags > 0xFFu || stream_id > 0xFFFFu || stream_seq > 0xFFFFu) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    if (payload_len > 0xFFFFu - SCTP_DATA_HDR_LEN) {
        return SCTP_ERR_BAD_LENGTH;
    }
    total_len = SCTP_DATA_HDR_LEN + payload_len;
    out[0] = (uint8_t)SCTP_CHUNK_DATA;
    out[1] = (uint8_t)flags;
    write_be16(out + 2u, total_len);
    write_be32(out + 4u, tsn);
    write_be16(out + 8u, stream_id);
    write_be16(out + 10u, stream_seq);
    write_be32(out + 12u, ppid);
    return (int32_t)SCTP_DATA_HDR_LEN;
}

WASM_EXPORT int32_t sctp_data_hdr_decode(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_flags,
    uint32_t *out_length,
    uint32_t *out_tsn,
    uint32_t *out_stream_id,
    uint32_t *out_stream_seq,
    uint32_t *out_ppid
) {
    uint32_t chunk_len;
    if (buf == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (len < SCTP_DATA_HDR_LEN) {
        return SCTP_ERR_TRUNCATED;
    }
    if ((uint32_t)buf[0] != SCTP_CHUNK_DATA) {
        return SCTP_ERR_BAD_TYPE;
    }
    chunk_len = read_be16(buf + 2u);
    if (chunk_len < SCTP_DATA_HDR_LEN) {
        return SCTP_ERR_BAD_LENGTH;
    }
    if (chunk_len > len) {
        return SCTP_ERR_TRUNCATED;
    }
    if (out_flags != NULL) {
        *out_flags = (uint32_t)buf[1];
    }
    if (out_length != NULL) {
        *out_length = chunk_len;
    }
    if (out_tsn != NULL) {
        *out_tsn = read_be32(buf + 4u);
    }
    if (out_stream_id != NULL) {
        *out_stream_id = read_be16(buf + 8u);
    }
    if (out_stream_seq != NULL) {
        *out_stream_seq = read_be16(buf + 10u);
    }
    if (out_ppid != NULL) {
        *out_ppid = read_be32(buf + 12u);
    }
    return SCTP_OK;
}

/* ---- INIT / INIT_ACK fixed header codec (20 bytes, RFC 9260 Section 3.3.2/3.3.3) ---- */

WASM_EXPORT int32_t sctp_init_hdr_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t chunk_type,
    uint32_t params_len,
    uint32_t initiate_tag,
    uint32_t a_rwnd,
    uint32_t num_outbound_streams,
    uint32_t num_inbound_streams,
    uint32_t initial_tsn
) {
    uint32_t total_len;
    if (out == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (out_cap < SCTP_INIT_HDR_LEN) {
        return SCTP_ERR_BUFFER_SMALL;
    }
    if (chunk_type != SCTP_CHUNK_INIT && chunk_type != SCTP_CHUNK_INIT_ACK) {
        return SCTP_ERR_BAD_TYPE;
    }
    if (num_outbound_streams > 0xFFFFu || num_inbound_streams > 0xFFFFu) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    if (params_len > 0xFFFFu - SCTP_INIT_HDR_LEN) {
        return SCTP_ERR_BAD_LENGTH;
    }
    total_len = SCTP_INIT_HDR_LEN + params_len;
    out[0] = (uint8_t)chunk_type;
    out[1] = 0u;
    write_be16(out + 2u, total_len);
    write_be32(out + 4u, initiate_tag);
    write_be32(out + 8u, a_rwnd);
    write_be16(out + 12u, num_outbound_streams);
    write_be16(out + 14u, num_inbound_streams);
    write_be32(out + 16u, initial_tsn);
    return (int32_t)SCTP_INIT_HDR_LEN;
}

WASM_EXPORT int32_t sctp_init_hdr_decode(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_type,
    uint32_t *out_flags,
    uint32_t *out_length,
    uint32_t *out_initiate_tag,
    uint32_t *out_a_rwnd,
    uint32_t *out_num_outbound_streams,
    uint32_t *out_num_inbound_streams,
    uint32_t *out_initial_tsn
) {
    uint32_t chunk_type;
    uint32_t chunk_len;
    if (buf == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (len < SCTP_INIT_HDR_LEN) {
        return SCTP_ERR_TRUNCATED;
    }
    chunk_type = (uint32_t)buf[0];
    if (chunk_type != SCTP_CHUNK_INIT && chunk_type != SCTP_CHUNK_INIT_ACK) {
        return SCTP_ERR_BAD_TYPE;
    }
    chunk_len = read_be16(buf + 2u);
    if (chunk_len < SCTP_INIT_HDR_LEN) {
        return SCTP_ERR_BAD_LENGTH;
    }
    if (chunk_len > len) {
        return SCTP_ERR_TRUNCATED;
    }
    if (out_type != NULL) {
        *out_type = chunk_type;
    }
    if (out_flags != NULL) {
        *out_flags = (uint32_t)buf[1];
    }
    if (out_length != NULL) {
        *out_length = chunk_len;
    }
    if (out_initiate_tag != NULL) {
        *out_initiate_tag = read_be32(buf + 4u);
    }
    if (out_a_rwnd != NULL) {
        *out_a_rwnd = read_be32(buf + 8u);
    }
    if (out_num_outbound_streams != NULL) {
        *out_num_outbound_streams = read_be16(buf + 12u);
    }
    if (out_num_inbound_streams != NULL) {
        *out_num_inbound_streams = read_be16(buf + 14u);
    }
    if (out_initial_tsn != NULL) {
        *out_initial_tsn = read_be32(buf + 16u);
    }
    return SCTP_OK;
}

WASM_EXPORT int32_t sctp_init_hdr_validate(
    uint32_t initiate_tag,
    uint32_t a_rwnd,
    uint32_t num_outbound_streams,
    uint32_t num_inbound_streams
) {
    /* RFC 9260 Section 3.3.2: tag and stream counts MUST be non-zero. */
    if (initiate_tag == 0u || num_outbound_streams == 0u || num_inbound_streams == 0u) {
        return SCTP_ERR_BAD_VALUE;
    }
    if (a_rwnd < 1500u) {
        return SCTP_ERR_BAD_VALUE;
    }
    if (num_outbound_streams > 0xFFFFu || num_inbound_streams > 0xFFFFu) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    return SCTP_OK;
}

/* ---- SACK fixed header codec and gap block decoder (RFC 9260 Section 3.3.4) ---- */

WASM_EXPORT int32_t sctp_sack_hdr_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t cum_tsn_ack,
    uint32_t a_rwnd,
    uint32_t num_gap_blocks,
    uint32_t num_dup_tsns
) {
    uint32_t extra_entries;
    uint32_t total_len;
    if (out == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (out_cap < SCTP_SACK_HDR_LEN) {
        return SCTP_ERR_BUFFER_SMALL;
    }
    if (num_gap_blocks > 0xFFFFu || num_dup_tsns > 0xFFFFu) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    extra_entries = num_gap_blocks + num_dup_tsns;
    if (extra_entries > (0xFFFFu - SCTP_SACK_HDR_LEN) / 4u) {
        return SCTP_ERR_BAD_LENGTH;
    }
    total_len = SCTP_SACK_HDR_LEN + (extra_entries << 2);
    out[0] = (uint8_t)SCTP_CHUNK_SACK;
    out[1] = 0u;
    write_be16(out + 2u, total_len);
    write_be32(out + 4u, cum_tsn_ack);
    write_be32(out + 8u, a_rwnd);
    write_be16(out + 12u, num_gap_blocks);
    write_be16(out + 14u, num_dup_tsns);
    return (int32_t)SCTP_SACK_HDR_LEN;
}

WASM_EXPORT int32_t sctp_sack_hdr_decode(
    const uint8_t *buf,
    uint32_t len,
    uint32_t *out_cum_tsn_ack,
    uint32_t *out_a_rwnd,
    uint32_t *out_num_gap_blocks,
    uint32_t *out_num_dup_tsns,
    uint32_t *out_length
) {
    uint32_t chunk_len;
    uint32_t num_gaps;
    uint32_t num_dups;
    uint32_t required;
    if (buf == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (len < SCTP_SACK_HDR_LEN) {
        return SCTP_ERR_TRUNCATED;
    }
    if ((uint32_t)buf[0] != SCTP_CHUNK_SACK) {
        return SCTP_ERR_BAD_TYPE;
    }
    chunk_len = read_be16(buf + 2u);
    if (chunk_len < SCTP_SACK_HDR_LEN) {
        return SCTP_ERR_BAD_LENGTH;
    }
    if (chunk_len > len) {
        return SCTP_ERR_TRUNCATED;
    }
    num_gaps = read_be16(buf + 12u);
    num_dups = read_be16(buf + 14u);
    if (num_gaps + num_dups > (chunk_len - SCTP_SACK_HDR_LEN) / 4u) {
        return SCTP_ERR_BAD_LENGTH;
    }
    required = SCTP_SACK_HDR_LEN + ((num_gaps + num_dups) << 2);
    if (chunk_len < required) {
        return SCTP_ERR_TRUNCATED;
    }
    if (out_cum_tsn_ack != NULL) {
        *out_cum_tsn_ack = read_be32(buf + 4u);
    }
    if (out_a_rwnd != NULL) {
        *out_a_rwnd = read_be32(buf + 8u);
    }
    if (out_num_gap_blocks != NULL) {
        *out_num_gap_blocks = num_gaps;
    }
    if (out_num_dup_tsns != NULL) {
        *out_num_dup_tsns = num_dups;
    }
    if (out_length != NULL) {
        *out_length = chunk_len;
    }
    return SCTP_OK;
}

WASM_EXPORT int32_t sctp_sack_gap_encode(
    uint8_t *buf,
    uint32_t buf_cap,
    uint32_t index,
    uint32_t start_off,
    uint32_t end_off
) {
    uint32_t offset;
    if (buf == NULL) {
        return SCTP_ERR_INVALID;
    }
    if (start_off > 0xFFFFu || end_off > 0xFFFFu) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    if (end_off < start_off) {
        return SCTP_ERR_BAD_VALUE;
    }
    if (index > (0xFFFFFFFFu - SCTP_SACK_HDR_LEN - SCTP_SACK_GAP_LEN) / SCTP_SACK_GAP_LEN) {
        return SCTP_ERR_OVERFLOW;
    }
    offset = SCTP_SACK_HDR_LEN + (index << 2);
    if (buf_cap < offset + SCTP_SACK_GAP_LEN) {
        return SCTP_ERR_BUFFER_SMALL;
    }
    write_be16(buf + offset, start_off);
    write_be16(buf + offset + 2u, end_off);
    return (int32_t)SCTP_SACK_GAP_LEN;
}

WASM_EXPORT int32_t sctp_sack_gap_decode(
    const uint8_t *buf,
    uint32_t len,
    uint32_t index,
    uint32_t *out_start_off,
    uint32_t *out_end_off
) {
    uint32_t chunk_len;
    uint32_t num_gaps;
    uint32_t offset;
    int32_t rc;
    rc = sctp_sack_hdr_decode(buf, len, NULL, NULL, &num_gaps, NULL, &chunk_len);
    if (rc != SCTP_OK) {
        return rc;
    }
    if (index >= num_gaps) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    offset = SCTP_SACK_HDR_LEN + (index << 2);
    if (offset + SCTP_SACK_GAP_LEN > chunk_len) {
        return SCTP_ERR_TRUNCATED;
    }
    if (out_start_off != NULL) {
        *out_start_off = read_be16(buf + offset);
    }
    if (out_end_off != NULL) {
        *out_end_off = read_be16(buf + offset + 2u);
    }
    return SCTP_OK;
}

WASM_EXPORT int32_t sctp_sack_dup_tsn_decode(
    const uint8_t *buf,
    uint32_t len,
    uint32_t index,
    uint32_t *out_dup_tsn
) {
    uint32_t chunk_len;
    uint32_t num_gaps;
    uint32_t num_dups;
    uint32_t offset;
    int32_t rc;
    rc = sctp_sack_hdr_decode(buf, len, NULL, NULL, &num_gaps, &num_dups, &chunk_len);
    if (rc != SCTP_OK) {
        return rc;
    }
    if (index >= num_dups) {
        return SCTP_ERR_OUT_OF_RANGE;
    }
    offset = SCTP_SACK_HDR_LEN + ((num_gaps + index) << 2);
    if (offset + SCTP_SACK_DUP_TSN_LEN > chunk_len) {
        return SCTP_ERR_TRUNCATED;
    }
    if (out_dup_tsn != NULL) {
        *out_dup_tsn = read_be32(buf + offset);
    }
    return SCTP_OK;
}
