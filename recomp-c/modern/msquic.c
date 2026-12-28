/*
 * Modern Windows msquic.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - IETF RFC 9000 (QUIC: A UDP-Based Multiplexed and Secure Transport):
 *       Section 2.1   Stream Types and Identifiers (client/server, bidi/uni)
 *       Section 16    Variable-Length Integer Encoding (1, 2, 4, 8 bytes)
 *       Section 17    Packet Formats (Long Header Initial/0-RTT/Handshake/
 *                     Retry, Version Negotiation, Short Header 1-RTT)
 *       Section 18.2  Transport Parameter Definitions and TLV Encoding
 *       Section 19    Frame Types and Formats (PADDING, PING, ACK with
 *                     optional ECN, CRYPTO, STREAM, MAX_DATA, MAX_STREAM_DATA,
 *                     CONNECTION_CLOSE transport/application)
 *       Section 20.1  Transport Error Codes
 *       Appendix A    Packet Number Encoding and Decoding (A.2, A.3)
 *   - IETF RFC 9221 (QUIC Datagram Extension):
 *       max_datagram_frame_size transport parameter (0x20)
 *   - IETF RFC 9369 (QUIC Version 2):
 *       Version 0x6b3343cf and remapped long header packet type bits
 *   - Microsoft MsQuic SDK contract (msquic.h, quic_status):
 *       QUIC_STATUS NTSTATUS-compatible status codes, Registration and
 *       Connection opaque handle pool lifecycle, transport parameter binding,
 *       status and error string tables.
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BOOLEAN;
typedef uint8_t  BYTE;
typedef uint32_t QUIC_STATUS;

#define TRUE  1u
#define FALSE 0u

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- MsQuic API version ---- */

#define MSQUIC_API_VERSION_MAJOR 2u
#define MSQUIC_API_VERSION_MINOR 4u
#define MSQUIC_API_VERSION_PATCH 0u

/* ---- QUIC_STATUS codes (msquic.h / NTSTATUS values) ---- */

#define QUIC_STATUS_SUCCESS              0x00000000u
#define QUIC_STATUS_PENDING              0x00000103u
#define QUIC_STATUS_CONTINUE             0x00000104u
#define QUIC_STATUS_INVALID_PARAMETER    0xC000000Du
#define QUIC_STATUS_OUT_OF_MEMORY        0xC0000017u
#define QUIC_STATUS_BUFFER_TOO_SMALL     0xC0000023u
#define QUIC_STATUS_NOT_SUPPORTED        0xC00000BBu
#define QUIC_STATUS_INTERNAL_ERROR       0xC00000E5u
#define QUIC_STATUS_INVALID_ADDRESS      0xC0000141u
#define QUIC_STATUS_INVALID_STATE        0xC0000184u
#define QUIC_STATUS_ADDRESS_IN_USE       0xC000020Au
#define QUIC_STATUS_CONNECTION_TIMEOUT   0xC000020Du
#define QUIC_STATUS_NOT_FOUND            0xC0000225u
#define QUIC_STATUS_CONNECTION_REFUSED   0xC0000236u
#define QUIC_STATUS_ABORTED              0xC000023Bu
#define QUIC_STATUS_UNREACHABLE          0xC0000240u
#define QUIC_STATUS_CONNECTION_IDLE      0xC0000241u
#define QUIC_STATUS_VER_NEG_ERROR        0xC0000248u
#define QUIC_STATUS_PROTOCOL_ERROR       0xC0000258u
#define QUIC_STATUS_HANDSHAKE_FAILURE    0xC0000388u
#define QUIC_STATUS_BAD_CERTIFICATE      0xC0000389u
#define QUIC_STATUS_ALPN_NEG_FAILURE     0xC000038Cu
#define QUIC_STATUS_STREAM_LIMIT_REACHED 0xC000038Du
#define QUIC_STATUS_CLOSE_NOTIFY         0x80090320u

/* ---- RFC 9000 Section 20.1 Transport Error Codes ---- */

#define QUIC_ERROR_NO_ERROR                   0x00ull
#define QUIC_ERROR_INTERNAL_ERROR             0x01ull
#define QUIC_ERROR_CONNECTION_REFUSED         0x02ull
#define QUIC_ERROR_FLOW_CONTROL_ERROR         0x03ull
#define QUIC_ERROR_STREAM_LIMIT_ERROR         0x04ull
#define QUIC_ERROR_STREAM_STATE_ERROR         0x05ull
#define QUIC_ERROR_FINAL_SIZE_ERROR           0x06ull
#define QUIC_ERROR_FRAME_ENCODING_ERROR       0x07ull
#define QUIC_ERROR_TRANSPORT_PARAMETER_ERROR  0x08ull
#define QUIC_ERROR_CONNECTION_ID_LIMIT_ERROR  0x09ull
#define QUIC_ERROR_PROTOCOL_VIOLATION         0x0Aull
#define QUIC_ERROR_INVALID_TOKEN              0x0Bull
#define QUIC_ERROR_APPLICATION_ERROR          0x0Cull
#define QUIC_ERROR_CRYPTO_BUFFER_EXCEEDED     0x0Dull
#define QUIC_ERROR_KEY_UPDATE_ERROR           0x0Eull
#define QUIC_ERROR_AEAD_LIMIT_REACHED         0x0Full
#define QUIC_ERROR_NO_VIABLE_PATH             0x10ull
#define QUIC_ERROR_CRYPTO_BASE                0x0100ull
#define QUIC_ERROR_CRYPTO_MAX                 0x01FFull

/* ---- RFC 9000 Section 16 VarInt bounds ---- */

#define QUIC_VARINT_1B_MAX  0x3Full
#define QUIC_VARINT_2B_MAX  0x3FFFull
#define QUIC_VARINT_4B_MAX  0x3FFFFFFFull
#define QUIC_VARINT_MAX     0x3FFFFFFFFFFFFFFFull

/* ---- RFC 9000 & RFC 9369 Versions ---- */

#define QUIC_VERSION_NEGOTIATION 0x00000000u
#define QUIC_VERSION_1           0x00000001u
#define QUIC_VERSION_2           0x6B3343CFu
#define QUIC_VERSION_DRAFT_29    0xFF00001Du

#define QUIC_MAX_CID_LEN         20u
#define QUIC_RESET_TOKEN_LEN     16u
#define QUIC_RETRY_TAG_LEN       16u
#define QUIC_MIN_UDP_PAYLOAD     1200u
#define QUIC_DEFAULT_UDP_PAYLOAD 65527u
#define QUIC_MAX_STREAMS_LIMIT   (1ull << 60)

/* ---- Packet Types ---- */

#define QUIC_PKT_INITIAL      0u
#define QUIC_PKT_0RTT         1u
#define QUIC_PKT_HANDSHAKE    2u
#define QUIC_PKT_RETRY        3u
#define QUIC_PKT_VERSION_NEG  4u
#define QUIC_PKT_1RTT         5u
#define QUIC_PKT_INVALID      255u

/* ---- RFC 9000 Section 19 Frame Types ---- */

#define QUIC_FRAME_PADDING          0x00ull
#define QUIC_FRAME_PING             0x01ull
#define QUIC_FRAME_ACK              0x02ull
#define QUIC_FRAME_ACK_ECN          0x03ull
#define QUIC_FRAME_CRYPTO           0x06ull
#define QUIC_FRAME_STREAM_BASE      0x08ull
#define QUIC_FRAME_STREAM_MAX       0x0Full
#define QUIC_FRAME_MAX_DATA         0x10ull
#define QUIC_FRAME_MAX_STREAM_DATA  0x11ull
#define QUIC_FRAME_CONN_CLOSE       0x1Cull
#define QUIC_FRAME_CONN_CLOSE_APP   0x1Dull

#define QUIC_STREAM_FLAG_FIN        0x01u
#define QUIC_STREAM_FLAG_LEN        0x02u
#define QUIC_STREAM_FLAG_OFF        0x04u

#define QUIC_MAX_ACK_RANGES         16u

/* ---- RFC 9000 Section 18.2 Transport Parameter IDs ---- */

#define QUIC_TP_ORIGINAL_DCID            0x00ull
#define QUIC_TP_MAX_IDLE_TIMEOUT         0x01ull
#define QUIC_TP_STATELESS_RESET_TOKEN    0x02ull
#define QUIC_TP_MAX_UDP_PAYLOAD_SIZE     0x03ull
#define QUIC_TP_INITIAL_MAX_DATA         0x04ull
#define QUIC_TP_INITIAL_MAX_SDATA_BLOCAL 0x05ull
#define QUIC_TP_INITIAL_MAX_SDATA_BREM   0x06ull
#define QUIC_TP_INITIAL_MAX_SDATA_UNI    0x07ull
#define QUIC_TP_INITIAL_MAX_STREAMS_BIDI 0x08ull
#define QUIC_TP_INITIAL_MAX_STREAMS_UNI  0x09ull
#define QUIC_TP_ACK_DELAY_EXPONENT       0x0Aull
#define QUIC_TP_MAX_ACK_DELAY            0x0Bull
#define QUIC_TP_DISABLE_ACTIVE_MIGRATION 0x0Cull
#define QUIC_TP_ACTIVE_CID_LIMIT         0x0Eull
#define QUIC_TP_INITIAL_SCID             0x0Full
#define QUIC_TP_RETRY_SCID               0x10ull
#define QUIC_TP_MAX_DATAGRAM_FRAME_SIZE  0x20ull

/* Bitmask bits in QUIC_TRANSPORT_PARAMS.present_mask */
#define QUIC_TP_BIT_ORIGINAL_DCID            (1u << 0)
#define QUIC_TP_BIT_MAX_IDLE_TIMEOUT         (1u << 1)
#define QUIC_TP_BIT_STATELESS_RESET_TOKEN    (1u << 2)
#define QUIC_TP_BIT_MAX_UDP_PAYLOAD_SIZE     (1u << 3)
#define QUIC_TP_BIT_INITIAL_MAX_DATA         (1u << 4)
#define QUIC_TP_BIT_INITIAL_MAX_SDATA_BLOCAL (1u << 5)
#define QUIC_TP_BIT_INITIAL_MAX_SDATA_BREM   (1u << 6)
#define QUIC_TP_BIT_INITIAL_MAX_SDATA_UNI    (1u << 7)
#define QUIC_TP_BIT_INITIAL_MAX_STREAMS_BIDI (1u << 8)
#define QUIC_TP_BIT_INITIAL_MAX_STREAMS_UNI  (1u << 9)
#define QUIC_TP_BIT_ACK_DELAY_EXPONENT       (1u << 10)
#define QUIC_TP_BIT_MAX_ACK_DELAY            (1u << 11)
#define QUIC_TP_BIT_DISABLE_ACTIVE_MIGRATION (1u << 12)
#define QUIC_TP_BIT_ACTIVE_CID_LIMIT         (1u << 13)
#define QUIC_TP_BIT_INITIAL_SCID             (1u << 14)
#define QUIC_TP_BIT_RETRY_SCID               (1u << 15)
#define QUIC_TP_BIT_MAX_DATAGRAM_FRAME_SIZE  (1u << 16)

/* ---- Static pool limits ---- */

#define QUIC_SCRATCH_SIZE        65536u
#define QUIC_MAX_REGISTRATIONS   8u
#define QUIC_MAX_CONNECTIONS     32u
#define QUIC_MAX_APP_NAME_LEN    64u

/* ---- Structs (explicit fixed-width fields for wasm32 JS interop) ---- */

typedef struct QUIC_LONG_HEADER {
    uint32_t version;
    BYTE     packet_type;
    BYTE     fixed_bit;
    BYTE     pn_len;
    BYTE     reserved;
    BYTE     dcid_len;
    BYTE     scid_len;
    BYTE     dcid[QUIC_MAX_CID_LEN];
    BYTE     scid[QUIC_MAX_CID_LEN];
    uint16_t pad0;
    uint32_t token_offset;
    uint32_t token_len;
    uint32_t payload_offset;
    uint32_t payload_len;
    uint32_t packet_number;
    uint32_t retry_tag_offset;
    uint32_t total_header_len;
} QUIC_LONG_HEADER;

typedef struct QUIC_SHORT_HEADER {
    BYTE     fixed_bit;
    BYTE     spin_bit;
    BYTE     key_phase;
    BYTE     pn_len;
    BYTE     dcid_len;
    BYTE     dcid[QUIC_MAX_CID_LEN];
    BYTE     pad0[3];
    uint32_t packet_number;
    uint32_t payload_offset;
    uint32_t payload_len;
} QUIC_SHORT_HEADER;

typedef struct QUIC_ACK_RANGE {
    uint64_t gap;
    uint64_t length;
} QUIC_ACK_RANGE;

typedef struct QUIC_FRAME_INFO {
    uint64_t       frame_type;
    uint32_t       consumed;
    uint32_t       flags;
    uint64_t       stream_id;
    uint64_t       offset;
    uint64_t       length;
    uint32_t       data_offset;
    uint32_t       data_len;
    uint64_t       error_code;
    uint64_t       closing_frame_type;
    uint64_t       largest_ack;
    uint64_t       ack_delay;
    uint64_t       first_ack_range;
    uint32_t       extra_range_count;
    uint32_t       has_ecn;
    uint64_t       ect0_count;
    uint64_t       ect1_count;
    uint64_t       ecn_ce_count;
    QUIC_ACK_RANGE ranges[QUIC_MAX_ACK_RANGES];
} QUIC_FRAME_INFO;

typedef struct QUIC_TRANSPORT_PARAMS {
    uint32_t present_mask;
    uint32_t pad0;
    uint64_t max_idle_timeout;
    uint64_t max_udp_payload_size;
    uint64_t initial_max_data;
    uint64_t initial_max_stream_data_bidi_local;
    uint64_t initial_max_stream_data_bidi_remote;
    uint64_t initial_max_stream_data_uni;
    uint64_t initial_max_streams_bidi;
    uint64_t initial_max_streams_uni;
    uint64_t ack_delay_exponent;
    uint64_t max_ack_delay;
    uint64_t active_connection_id_limit;
    uint64_t max_datagram_frame_size;
    BYTE     original_dcid_len;
    BYTE     initial_scid_len;
    BYTE     retry_scid_len;
    BYTE     disable_active_migration;
    BYTE     original_dcid[QUIC_MAX_CID_LEN];
    BYTE     initial_scid[QUIC_MAX_CID_LEN];
    BYTE     retry_scid[QUIC_MAX_CID_LEN];
    BYTE     stateless_reset_token[QUIC_RESET_TOKEN_LEN];
    uint32_t unknown_param_count;
    uint32_t pad1;
} QUIC_TRANSPORT_PARAMS;

typedef struct MSQUIC_REGISTRATION {
    uint32_t in_use;
    uint32_t handle;
    uint32_t open_connections;
    BYTE     app_name[QUIC_MAX_APP_NAME_LEN];
} MSQUIC_REGISTRATION;

typedef struct MSQUIC_CONNECTION {
    uint32_t              in_use;
    uint32_t              handle;
    uint32_t              reg_handle;
    uint32_t              version;
    uint64_t              packets_sent;
    uint64_t              packets_received;
    uint64_t              bytes_sent;
    uint64_t              bytes_received;
    uint64_t              last_error;
    QUIC_TRANSPORT_PARAMS local_params;
} MSQUIC_CONNECTION;

/* ---- Static pools ---- */

static BYTE                g_scratch[QUIC_SCRATCH_SIZE];
static uint32_t            g_scratch_used = 0u;
static MSQUIC_REGISTRATION g_regs[QUIC_MAX_REGISTRATIONS];
static MSQUIC_CONNECTION   g_conns[QUIC_MAX_CONNECTIONS];
static uint32_t            g_next_reg_id = 1u;
static uint32_t            g_next_conn_id = 1u;

/* ---- Freestanding utility helpers ---- */

static void msquic_zero(void *dst, uint32_t len) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void msquic_copy(void *dst, const void *src, uint32_t len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

static uint32_t msquic_strlen(const char *s) {
    uint32_t n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint16_t read_be16(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t read_be32(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static uint64_t read_be64(const BYTE *p) {
    return ((uint64_t)read_be32(p) << 32) | (uint64_t)read_be32(p + 4);
}

static void write_be16(BYTE *p, uint16_t v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static void write_be32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static void write_be64(BYTE *p, uint64_t v) {
    write_be32(p, (uint32_t)(v >> 32));
    write_be32(p + 4, (uint32_t)(v & 0xFFFFFFFFu));
}

static uint32_t read_be_pn(const BYTE *p, BYTE pn_len) {
    uint32_t v = 0u;
    BYTE i;
    for (i = 0u; i < pn_len; i++) {
        v = (v << 8) | (uint32_t)p[i];
    }
    return v;
}

static void write_be_pn(BYTE *p, uint32_t v, BYTE pn_len) {
    BYTE i;
    for (i = 0u; i < pn_len; i++) {
        uint32_t shift = (uint32_t)(pn_len - 1u - i) * 8u;
        p[i] = (BYTE)((v >> shift) & 0xFFu);
    }
}

/* ---- Scratch buffer allocator for JS callers ---- */

WASM_EXPORT uint32_t QuicScratchBase(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t QuicScratchCapacity(void) {
    return QUIC_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t QuicScratchUsed(void) {
    return g_scratch_used;
}

WASM_EXPORT void QuicScratchReset(void) {
    g_scratch_used = 0u;
}

WASM_EXPORT uint32_t QuicScratchAlloc(uint32_t size, uint32_t align) {
    uint32_t a = align;
    uint32_t aligned;
    if (a == 0u) {
        a = 1u;
    }
    /* Round align up to power of two if caller passes a weird value. */
    if ((a & (a - 1u)) != 0u) {
        return 0u;
    }
    aligned = (g_scratch_used + (a - 1u)) & ~(a - 1u);
    if (aligned > QUIC_SCRATCH_SIZE || size > QUIC_SCRATCH_SIZE - aligned) {
        return 0u;
    }
    g_scratch_used = aligned + size;
    msquic_zero(&g_scratch[aligned], size);
    return (uint32_t)(uintptr_t)&g_scratch[aligned];
}

WASM_EXPORT uint32_t QuicSizeofLongHeader(void) {
    return (uint32_t)sizeof(QUIC_LONG_HEADER);
}

WASM_EXPORT uint32_t QuicSizeofShortHeader(void) {
    return (uint32_t)sizeof(QUIC_SHORT_HEADER);
}

WASM_EXPORT uint32_t QuicSizeofFrameInfo(void) {
    return (uint32_t)sizeof(QUIC_FRAME_INFO);
}

WASM_EXPORT uint32_t QuicSizeofTransportParams(void) {
    return (uint32_t)sizeof(QUIC_TRANSPORT_PARAMS);
}

/* ---- Section 1: RFC 9000 Section 16 Variable-Length Integers ---- */

WASM_EXPORT uint32_t QuicVarIntLength(uint64_t value) {
    if (value <= QUIC_VARINT_1B_MAX) {
        return 1u;
    }
    if (value <= QUIC_VARINT_2B_MAX) {
        return 2u;
    }
    if (value <= QUIC_VARINT_4B_MAX) {
        return 4u;
    }
    if (value <= QUIC_VARINT_MAX) {
        return 8u;
    }
    return 0u;
}

WASM_EXPORT QUIC_STATUS QuicVarIntEncodeFixed(
    uint64_t value,
    uint32_t encoded_len,
    BYTE *out,
    uint32_t out_cap)
{
    if (out == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (value > QUIC_VARINT_MAX) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (encoded_len > out_cap) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }
    if (encoded_len == 1u) {
        if (value > QUIC_VARINT_1B_MAX) {
            return QUIC_STATUS_INVALID_PARAMETER;
        }
        out[0] = (BYTE)value;
        return QUIC_STATUS_SUCCESS;
    }
    if (encoded_len == 2u) {
        if (value > QUIC_VARINT_2B_MAX) {
            return QUIC_STATUS_INVALID_PARAMETER;
        }
        write_be16(out, (uint16_t)(0x4000u | (uint16_t)value));
        return QUIC_STATUS_SUCCESS;
    }
    if (encoded_len == 4u) {
        if (value > QUIC_VARINT_4B_MAX) {
            return QUIC_STATUS_INVALID_PARAMETER;
        }
        write_be32(out, 0x80000000u | (uint32_t)value);
        return QUIC_STATUS_SUCCESS;
    }
    if (encoded_len == 8u) {
        write_be64(out, 0xC000000000000000ull | value);
        return QUIC_STATUS_SUCCESS;
    }
    return QUIC_STATUS_INVALID_PARAMETER;
}

WASM_EXPORT QUIC_STATUS QuicVarIntEncode(
    uint64_t value,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t need = QuicVarIntLength(value);
    QUIC_STATUS st;
    if (need == 0u || out == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    st = QuicVarIntEncodeFixed(value, need, out, out_cap);
    if (st == QUIC_STATUS_SUCCESS && out_written != NULL) {
        *out_written = need;
    }
    return st;
}

WASM_EXPORT QUIC_STATUS QuicVarIntDecode(
    const BYTE *buf,
    uint32_t buf_len,
    uint64_t *out_value,
    uint32_t *out_consumed)
{
    BYTE prefix;
    uint32_t need;
    uint64_t val;

    if (buf == NULL || out_value == NULL || out_consumed == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (buf_len == 0u) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    prefix = (BYTE)(buf[0] >> 6);
    need = 1u << prefix;
    if (buf_len < need) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    if (need == 1u) {
        val = (uint64_t)(buf[0] & 0x3Fu);
    } else if (need == 2u) {
        val = (uint64_t)(read_be16(buf) & 0x3FFFu);
    } else if (need == 4u) {
        val = (uint64_t)(read_be32(buf) & 0x3FFFFFFFu);
    } else {
        val = read_be64(buf) & 0x3FFFFFFFFFFFFFFFull;
    }

    *out_value = val;
    *out_consumed = need;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT BOOLEAN QuicVarIntIsCanonical(const BYTE *buf, uint32_t buf_len) {
    uint64_t val = 0u;
    uint32_t consumed = 0u;
    if (QuicVarIntDecode(buf, buf_len, &val, &consumed) != QUIC_STATUS_SUCCESS) {
        return FALSE;
    }
    return (QuicVarIntLength(val) == consumed) ? TRUE : FALSE;
}

/* ---- Section 2: RFC 9000 Section 2.1 Stream ID helpers ---- */

WASM_EXPORT BOOLEAN QuicStreamIdIsValid(uint64_t stream_id) {
    return (stream_id <= QUIC_VARINT_MAX) ? TRUE : FALSE;
}

WASM_EXPORT uint64_t QuicStreamIdMake(uint64_t sequence, BYTE is_server, BYTE is_unidir) {
    uint64_t max_seq = QUIC_VARINT_MAX >> 2;
    uint64_t type_bits;
    if (sequence > max_seq) {
        return 0xFFFFFFFFFFFFFFFFull;
    }
    type_bits = ((is_server != 0u) ? 0x01ull : 0x00ull) |
                ((is_unidir != 0u) ? 0x02ull : 0x00ull);
    return (sequence << 2) | type_bits;
}

WASM_EXPORT uint32_t QuicStreamIdType(uint64_t stream_id) {
    return (uint32_t)(stream_id & 0x03ull);
}

WASM_EXPORT uint64_t QuicStreamIdSequence(uint64_t stream_id) {
    return stream_id >> 2;
}

WASM_EXPORT BOOLEAN QuicStreamIdIsClient(uint64_t stream_id) {
    return ((stream_id & 0x01ull) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN QuicStreamIdIsServer(uint64_t stream_id) {
    return ((stream_id & 0x01ull) != 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN QuicStreamIdIsBidi(uint64_t stream_id) {
    return ((stream_id & 0x02ull) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN QuicStreamIdIsUnidir(uint64_t stream_id) {
    return ((stream_id & 0x02ull) != 0u) ? TRUE : FALSE;
}

/* ---- Section 3: RFC 9000 Appendix A Packet Number Encode/Decode ---- */

WASM_EXPORT BYTE QuicPacketNumberEncodeLen(uint64_t full_pn, uint64_t largest_acked) {
    uint64_t num_unacked;
    if (largest_acked == 0xFFFFFFFFFFFFFFFFull) {
        num_unacked = full_pn + 1ull;
    } else if (full_pn >= largest_acked) {
        num_unacked = full_pn - largest_acked;
    } else {
        num_unacked = 1ull;
    }

    if (num_unacked < (1ull << 7)) {
        return 1u;
    }
    if (num_unacked < (1ull << 15)) {
        return 2u;
    }
    if (num_unacked < (1ull << 23)) {
        return 3u;
    }
    return 4u;
}

WASM_EXPORT uint32_t QuicPacketNumberTruncate(uint64_t full_pn, BYTE pn_len) {
    if (pn_len == 1u) {
        return (uint32_t)(full_pn & 0xFFull);
    }
    if (pn_len == 2u) {
        return (uint32_t)(full_pn & 0xFFFFull);
    }
    if (pn_len == 3u) {
        return (uint32_t)(full_pn & 0xFFFFFFull);
    }
    if (pn_len == 4u) {
        return (uint32_t)(full_pn & 0xFFFFFFFFull);
    }
    return 0u;
}

/*
 * RFC 9000 Appendix A.3: DecodePacketNumber(largest_pn, truncated_pn, pn_nbits)
 * Guards unsigned underflow/overflow against 62-bit packet number space.
 */
WASM_EXPORT uint64_t QuicPacketNumberDecode(
    uint64_t largest_pn,
    uint64_t truncated_pn,
    BYTE pn_len)
{
    uint64_t pn_nbits;
    uint64_t expected_pn;
    uint64_t pn_win;
    uint64_t pn_hwin;
    uint64_t pn_mask;
    uint64_t candidate_pn;
    uint64_t pn_limit = (1ull << 62);

    if (pn_len < 1u || pn_len > 4u) {
        return 0xFFFFFFFFFFFFFFFFull;
    }

    pn_nbits = (uint64_t)pn_len * 8ull;
    expected_pn = (largest_pn == 0xFFFFFFFFFFFFFFFFull) ? 0ull : (largest_pn + 1ull);
    pn_win = 1ull << pn_nbits;
    pn_hwin = pn_win / 2ull;
    pn_mask = pn_win - 1ull;
    candidate_pn = (expected_pn & ~pn_mask) | (truncated_pn & pn_mask);

    if (expected_pn >= pn_hwin &&
        candidate_pn <= expected_pn - pn_hwin &&
        candidate_pn < pn_limit - pn_win) {
        return candidate_pn + pn_win;
    }
    if (candidate_pn > expected_pn + pn_hwin &&
        candidate_pn >= pn_win) {
        return candidate_pn - pn_win;
    }
    return candidate_pn;
}

/* ---- Section 4: Version & Packet Header Parse/Pack/Validate ---- */

WASM_EXPORT BOOLEAN QuicVersionIsSupported(uint32_t version) {
    return (version == QUIC_VERSION_1 || version == QUIC_VERSION_2) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN QuicHeaderIsLong(BYTE first_byte) {
    return ((first_byte & 0x80u) != 0u) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN QuicHeaderHasFixedBit(BYTE first_byte) {
    return ((first_byte & 0x40u) != 0u) ? TRUE : FALSE;
}

static BYTE map_wire_type_to_logical(BYTE wire_type, uint32_t version) {
    if (version == QUIC_VERSION_2) {
        /* RFC 9369 Section 3.2 remapped long header packet type bits. */
        switch (wire_type & 0x03u) {
            case 0u: return QUIC_PKT_RETRY;
            case 1u: return QUIC_PKT_INITIAL;
            case 2u: return QUIC_PKT_0RTT;
            case 3u: return QUIC_PKT_HANDSHAKE;
            default: return QUIC_PKT_INVALID;
        }
    }
    return (BYTE)(wire_type & 0x03u);
}

static BYTE map_logical_type_to_wire(BYTE logical_type, uint32_t version) {
    if (version == QUIC_VERSION_2) {
        switch (logical_type) {
            case QUIC_PKT_INITIAL:   return 1u;
            case QUIC_PKT_0RTT:      return 2u;
            case QUIC_PKT_HANDSHAKE: return 3u;
            case QUIC_PKT_RETRY:     return 0u;
            default:                 return 0u;
        }
    }
    return (BYTE)(logical_type & 0x03u);
}

WASM_EXPORT BYTE QuicLongHeaderType(BYTE first_byte, uint32_t version) {
    if (!QuicHeaderIsLong(first_byte)) {
        return QUIC_PKT_1RTT;
    }
    if (version == QUIC_VERSION_NEGOTIATION) {
        return QUIC_PKT_VERSION_NEG;
    }
    return map_wire_type_to_logical((BYTE)((first_byte >> 4) & 0x03u), version);
}

WASM_EXPORT QUIC_STATUS QuicLongHeaderParse(
    const BYTE *buf,
    uint32_t buf_len,
    QUIC_LONG_HEADER *out)
{
    BYTE first;
    uint32_t pos = 0u;
    uint32_t version;
    BYTE dcid_len;
    BYTE scid_len;
    BYTE ptype;

    if (buf == NULL || out == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    msquic_zero(out, (uint32_t)sizeof(*out));

    if (buf_len < 7u) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    first = buf[0];
    if (!QuicHeaderIsLong(first)) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }

    version = read_be32(buf + 1u);
    out->version = version;
    out->fixed_bit = QuicHeaderHasFixedBit(first);

    /* RFC 9000 Section 17.2: fixed bit must be 1 for non-VN packets. */
    if (version != QUIC_VERSION_NEGOTIATION && out->fixed_bit == 0u) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }

    pos = 5u;
    dcid_len = buf[pos++];
    if (version != QUIC_VERSION_NEGOTIATION && dcid_len > QUIC_MAX_CID_LEN) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if (dcid_len > buf_len - pos) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }
    out->dcid_len = dcid_len;
    if (dcid_len > 0u && dcid_len <= QUIC_MAX_CID_LEN) {
        msquic_copy(out->dcid, buf + pos, dcid_len);
    }
    pos += dcid_len;

    if (pos >= buf_len) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }
    scid_len = buf[pos++];
    if (version != QUIC_VERSION_NEGOTIATION && scid_len > QUIC_MAX_CID_LEN) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if (scid_len > buf_len - pos) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }
    out->scid_len = scid_len;
    if (scid_len > 0u && scid_len <= QUIC_MAX_CID_LEN) {
        msquic_copy(out->scid, buf + pos, scid_len);
    }
    pos += scid_len;

    if (version == QUIC_VERSION_NEGOTIATION) {
        out->packet_type = QUIC_PKT_VERSION_NEG;
        out->payload_offset = pos;
        out->payload_len = buf_len - pos;
        out->total_header_len = pos;
        if ((out->payload_len % 4u) != 0u) {
            return QUIC_STATUS_PROTOCOL_ERROR;
        }
        return QUIC_STATUS_SUCCESS;
    }

    ptype = map_wire_type_to_logical((BYTE)((first >> 4) & 0x03u), version);
    out->packet_type = ptype;

    if (ptype == QUIC_PKT_RETRY) {
        if (buf_len - pos < QUIC_RETRY_TAG_LEN) {
            return QUIC_STATUS_PROTOCOL_ERROR;
        }
        out->token_offset = pos;
        out->token_len = (buf_len - pos) - QUIC_RETRY_TAG_LEN;
        out->retry_tag_offset = buf_len - QUIC_RETRY_TAG_LEN;
        out->total_header_len = pos;
        return QUIC_STATUS_SUCCESS;
    }

    if (ptype == QUIC_PKT_INITIAL) {
        uint64_t tok_len = 0u;
        uint32_t tok_vlen = 0u;
        QUIC_STATUS st = QuicVarIntDecode(buf + pos, buf_len - pos, &tok_len, &tok_vlen);
        if (st != QUIC_STATUS_SUCCESS) {
            return st;
        }
        pos += tok_vlen;
        if (tok_len > (uint64_t)(buf_len - pos)) {
            return QUIC_STATUS_BUFFER_TOO_SMALL;
        }
        out->token_offset = pos;
        out->token_len = (uint32_t)tok_len;
        pos += (uint32_t)tok_len;
    }

    {
        uint64_t length_field = 0u;
        uint32_t len_vlen = 0u;
        BYTE pn_len = (BYTE)((first & 0x03u) + 1u);
        QUIC_STATUS st = QuicVarIntDecode(buf + pos, buf_len - pos, &length_field, &len_vlen);
        if (st != QUIC_STATUS_SUCCESS) {
            return st;
        }
        pos += len_vlen;
        if (length_field < (uint64_t)pn_len) {
            return QUIC_STATUS_PROTOCOL_ERROR;
        }
        if (length_field > (uint64_t)(buf_len - pos)) {
            return QUIC_STATUS_BUFFER_TOO_SMALL;
        }
        out->pn_len = pn_len;
        out->packet_number = read_be_pn(buf + pos, pn_len);
        out->payload_offset = pos + pn_len;
        out->payload_len = (uint32_t)(length_field - pn_len);
        out->total_header_len = pos + pn_len;
    }

    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicLongHeaderPack(
    const QUIC_LONG_HEADER *hdr,
    const BYTE *token,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t pos = 0u;
    BYTE first;
    BYTE wire_type;
    uint32_t vlen = 0u;
    uint64_t length_field;
    QUIC_STATUS st;

    if (hdr == NULL || out == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (hdr->dcid_len > QUIC_MAX_CID_LEN || hdr->scid_len > QUIC_MAX_CID_LEN) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (hdr->packet_type != QUIC_PKT_RETRY &&
        hdr->packet_type != QUIC_PKT_VERSION_NEG &&
        (hdr->pn_len < 1u || hdr->pn_len > 4u)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (hdr->token_len > 0u && token == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }

    if (out_cap < 7u + hdr->dcid_len + hdr->scid_len) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    wire_type = map_logical_type_to_wire(hdr->packet_type, hdr->version);
    first = (BYTE)(0xC0u | ((wire_type & 0x03u) << 4));
    if (hdr->packet_type != QUIC_PKT_RETRY && hdr->packet_type != QUIC_PKT_VERSION_NEG) {
        first |= (BYTE)((hdr->pn_len - 1u) & 0x03u);
    }

    out[pos++] = first;
    write_be32(out + pos, hdr->version);
    pos += 4u;
    out[pos++] = hdr->dcid_len;
    if (hdr->dcid_len > 0u) {
        msquic_copy(out + pos, hdr->dcid, hdr->dcid_len);
        pos += hdr->dcid_len;
    }
    out[pos++] = hdr->scid_len;
    if (hdr->scid_len > 0u) {
        msquic_copy(out + pos, hdr->scid, hdr->scid_len);
        pos += hdr->scid_len;
    }

    if (hdr->packet_type == QUIC_PKT_RETRY) {
        if (hdr->token_len > out_cap - pos) {
            return QUIC_STATUS_BUFFER_TOO_SMALL;
        }
        if (hdr->token_len > 0u) {
            msquic_copy(out + pos, token, hdr->token_len);
            pos += hdr->token_len;
        }
        if (out_written != NULL) {
            *out_written = pos;
        }
        return QUIC_STATUS_SUCCESS;
    }

    if (hdr->packet_type == QUIC_PKT_INITIAL) {
        st = QuicVarIntEncode((uint64_t)hdr->token_len, out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) {
            return st;
        }
        pos += vlen;
        if (hdr->token_len > out_cap - pos) {
            return QUIC_STATUS_BUFFER_TOO_SMALL;
        }
        if (hdr->token_len > 0u) {
            msquic_copy(out + pos, token, hdr->token_len);
            pos += hdr->token_len;
        }
    }

    length_field = (uint64_t)hdr->pn_len + (uint64_t)hdr->payload_len;
    st = QuicVarIntEncode(length_field, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) {
        return st;
    }
    pos += vlen;
    if (hdr->pn_len > out_cap - pos) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }
    write_be_pn(out + pos, hdr->packet_number, hdr->pn_len);
    pos += hdr->pn_len;

    if (out_written != NULL) {
        *out_written = pos;
    }
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicShortHeaderParse(
    const BYTE *buf,
    uint32_t buf_len,
    BYTE dcid_len,
    QUIC_SHORT_HEADER *out)
{
    BYTE first;
    BYTE pn_len;
    uint32_t pos;

    if (buf == NULL || out == NULL || dcid_len > QUIC_MAX_CID_LEN) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    msquic_zero(out, (uint32_t)sizeof(*out));

    if (buf_len < 1u) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    first = buf[0];
    if (QuicHeaderIsLong(first)) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if (!QuicHeaderHasFixedBit(first)) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }

    pn_len = (BYTE)((first & 0x03u) + 1u);
    if (buf_len < 1u + (uint32_t)dcid_len + (uint32_t)pn_len) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    out->fixed_bit = 1u;
    out->spin_bit = (BYTE)((first >> 5) & 0x01u);
    out->key_phase = (BYTE)((first >> 2) & 0x01u);
    out->pn_len = pn_len;
    out->dcid_len = dcid_len;

    pos = 1u;
    if (dcid_len > 0u) {
        msquic_copy(out->dcid, buf + pos, dcid_len);
        pos += dcid_len;
    }

    out->packet_number = read_be_pn(buf + pos, pn_len);
    pos += pn_len;
    out->payload_offset = pos;
    out->payload_len = buf_len - pos;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicShortHeaderPack(
    const BYTE *dcid,
    BYTE dcid_len,
    BYTE spin_bit,
    BYTE key_phase,
    uint32_t truncated_pn,
    BYTE pn_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t total;
    uint32_t pos = 0u;
    BYTE first;

    if (out == NULL || dcid_len > QUIC_MAX_CID_LEN || pn_len < 1u || pn_len > 4u) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (dcid_len > 0u && dcid == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    total = 1u + (uint32_t)dcid_len + (uint32_t)pn_len;
    if (out_cap < total) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    first = (BYTE)(0x40u |
                   ((spin_bit != 0u) ? 0x20u : 0x00u) |
                   ((key_phase != 0u) ? 0x04u : 0x00u) |
                   ((pn_len - 1u) & 0x03u));
    out[pos++] = first;
    if (dcid_len > 0u) {
        msquic_copy(out + pos, dcid, dcid_len);
        pos += dcid_len;
    }
    write_be_pn(out + pos, truncated_pn, pn_len);
    pos += pn_len;

    if (out_written != NULL) {
        *out_written = pos;
    }
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicVersionNegBuild(
    const BYTE *dcid,
    BYTE dcid_len,
    const BYTE *scid,
    BYTE scid_len,
    const uint32_t *versions,
    uint32_t version_count,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t total;
    uint32_t pos = 0u;
    uint32_t i;

    if (out == NULL || (dcid_len > 0u && dcid == NULL) ||
        (scid_len > 0u && scid == NULL) ||
        (version_count > 0u && versions == NULL)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (version_count > (out_cap / 4u)) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }
    total = 7u + (uint32_t)dcid_len + (uint32_t)scid_len + (version_count * 4u);
    if (out_cap < total) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    out[pos++] = 0x80u;
    write_be32(out + pos, QUIC_VERSION_NEGOTIATION);
    pos += 4u;
    out[pos++] = dcid_len;
    if (dcid_len > 0u) {
        msquic_copy(out + pos, dcid, dcid_len);
        pos += dcid_len;
    }
    out[pos++] = scid_len;
    if (scid_len > 0u) {
        msquic_copy(out + pos, scid, scid_len);
        pos += scid_len;
    }
    for (i = 0u; i < version_count; i++) {
        write_be32(out + pos, versions[i]);
        pos += 4u;
    }

    if (out_written != NULL) {
        *out_written = pos;
    }
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicVersionNegParse(
    const BYTE *buf,
    uint32_t buf_len,
    QUIC_LONG_HEADER *out_hdr,
    uint32_t *out_versions,
    uint32_t max_versions,
    uint32_t *out_version_count)
{
    QUIC_STATUS st;
    uint32_t count;
    uint32_t copy_count;
    uint32_t i;

    if (out_hdr == NULL || out_version_count == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    st = QuicLongHeaderParse(buf, buf_len, out_hdr);
    if (st != QUIC_STATUS_SUCCESS) {
        return st;
    }
    if (out_hdr->packet_type != QUIC_PKT_VERSION_NEG) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    count = out_hdr->payload_len / 4u;
    copy_count = (out_versions != NULL && count > max_versions) ? max_versions : count;
    if (out_versions != NULL) {
        for (i = 0u; i < copy_count; i++) {
            out_versions[i] = read_be32(buf + out_hdr->payload_offset + (i * 4u));
        }
    }
    *out_version_count = count;
    return (count <= max_versions || out_versions == NULL)
        ? QUIC_STATUS_SUCCESS
        : QUIC_STATUS_BUFFER_TOO_SMALL;
}

WASM_EXPORT QUIC_STATUS QuicVersionNegSelect(
    const uint32_t *offered,
    uint32_t offered_count,
    const uint32_t *supported,
    uint32_t supported_count,
    uint32_t *out_selected)
{
    uint32_t i;
    uint32_t j;
    if (out_selected == NULL ||
        (offered_count > 0u && offered == NULL) ||
        (supported_count > 0u && supported == NULL)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    for (i = 0u; i < supported_count; i++) {
        uint32_t v = supported[i];
        if (v == QUIC_VERSION_NEGOTIATION) {
            continue;
        }
        for (j = 0u; j < offered_count; j++) {
            if (offered[j] == v) {
                *out_selected = v;
                return QUIC_STATUS_SUCCESS;
            }
        }
    }
    *out_selected = 0u;
    return QUIC_STATUS_VER_NEG_ERROR;
}

/* ---- Section 5: RFC 9000 Section 19 Frame Parser & Encoders ---- */

WASM_EXPORT QUIC_STATUS QuicFrameParse(
    const BYTE *buf,
    uint32_t buf_len,
    QUIC_FRAME_INFO *out)
{
    uint32_t pos = 0u;
    uint32_t vlen = 0u;
    uint64_t ftype = 0u;
    QUIC_STATUS st;

    if (buf == NULL || out == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    msquic_zero(out, (uint32_t)sizeof(*out));

    if (buf_len == 0u) {
        return QUIC_STATUS_BUFFER_TOO_SMALL;
    }

    st = QuicVarIntDecode(buf, buf_len, &ftype, &vlen);
    if (st != QUIC_STATUS_SUCCESS) {
        return st;
    }
    pos = vlen;
    out->frame_type = ftype;

    if (ftype == QUIC_FRAME_PADDING) {
        while (pos < buf_len && buf[pos] == 0x00u) {
            pos++;
        }
        out->length = (uint64_t)pos;
        out->consumed = pos;
        return QUIC_STATUS_SUCCESS;
    }

    if (ftype == QUIC_FRAME_PING) {
        out->consumed = pos;
        return QUIC_STATUS_SUCCESS;
    }

    if (ftype == QUIC_FRAME_ACK || ftype == QUIC_FRAME_ACK_ECN) {
        uint64_t range_count = 0u;
        uint64_t smallest;
        uint32_t i;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->largest_ack, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->ack_delay, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &range_count, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->first_ack_range, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        if (out->first_ack_range > out->largest_ack) {
            return QUIC_STATUS_PROTOCOL_ERROR;
        }
        smallest = out->largest_ack - out->first_ack_range;

        if (range_count > QUIC_MAX_ACK_RANGES) {
            return QUIC_STATUS_OUT_OF_MEMORY;
        }
        out->extra_range_count = (uint32_t)range_count;
        for (i = 0u; i < (uint32_t)range_count; i++) {
            uint64_t gap = 0u;
            uint64_t rlen = 0u;
            uint64_t largest;

            st = QuicVarIntDecode(buf + pos, buf_len - pos, &gap, &vlen);
            if (st != QUIC_STATUS_SUCCESS) return st;
            pos += vlen;

            st = QuicVarIntDecode(buf + pos, buf_len - pos, &rlen, &vlen);
            if (st != QUIC_STATUS_SUCCESS) return st;
            pos += vlen;

            /* RFC 9000 Section 19.3.1: largest = smallest - gap - 2 */
            if (gap > UINT64_MAX - 2ull || smallest < gap + 2ull) {
                return QUIC_STATUS_PROTOCOL_ERROR;
            }
            largest = smallest - gap - 2ull;
            if (rlen > largest) {
                return QUIC_STATUS_PROTOCOL_ERROR;
            }
            smallest = largest - rlen;

            out->ranges[i].gap = gap;
            out->ranges[i].length = rlen;
        }

        if (ftype == QUIC_FRAME_ACK_ECN) {
            out->has_ecn = 1u;
            st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->ect0_count, &vlen);
            if (st != QUIC_STATUS_SUCCESS) return st;
            pos += vlen;

            st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->ect1_count, &vlen);
            if (st != QUIC_STATUS_SUCCESS) return st;
            pos += vlen;

            st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->ecn_ce_count, &vlen);
            if (st != QUIC_STATUS_SUCCESS) return st;
            pos += vlen;
        }

        out->consumed = pos;
        return QUIC_STATUS_SUCCESS;
    }

    if (ftype == QUIC_FRAME_CRYPTO) {
        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->offset, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->length, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        if (out->length > (uint64_t)(buf_len - pos)) {
            return QUIC_STATUS_BUFFER_TOO_SMALL;
        }
        out->data_offset = pos;
        out->data_len = (uint32_t)out->length;
        pos += out->data_len;
        out->consumed = pos;
        return QUIC_STATUS_SUCCESS;
    }

    if (ftype >= QUIC_FRAME_STREAM_BASE && ftype <= QUIC_FRAME_STREAM_MAX) {
        BYTE flags = (BYTE)(ftype & 0x07u);
        out->flags = flags;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->stream_id, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        if ((flags & QUIC_STREAM_FLAG_OFF) != 0u) {
            st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->offset, &vlen);
            if (st != QUIC_STATUS_SUCCESS) return st;
            pos += vlen;
        }

        if ((flags & QUIC_STREAM_FLAG_LEN) != 0u) {
            st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->length, &vlen);
            if (st != QUIC_STATUS_SUCCESS) return st;
            pos += vlen;
            if (out->length > (uint64_t)(buf_len - pos)) {
                return QUIC_STATUS_BUFFER_TOO_SMALL;
            }
            out->data_offset = pos;
            out->data_len = (uint32_t)out->length;
            pos += out->data_len;
        } else {
            out->data_offset = pos;
            out->data_len = buf_len - pos;
            out->length = (uint64_t)out->data_len;
            pos = buf_len;
        }

        out->consumed = pos;
        return QUIC_STATUS_SUCCESS;
    }

    if (ftype == QUIC_FRAME_MAX_DATA) {
        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->length, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;
        out->consumed = pos;
        return QUIC_STATUS_SUCCESS;
    }

    if (ftype == QUIC_FRAME_MAX_STREAM_DATA) {
        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->stream_id, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->length, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;
        out->consumed = pos;
        return QUIC_STATUS_SUCCESS;
    }

    if (ftype == QUIC_FRAME_CONN_CLOSE || ftype == QUIC_FRAME_CONN_CLOSE_APP) {
        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->error_code, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        if (ftype == QUIC_FRAME_CONN_CLOSE) {
            st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->closing_frame_type, &vlen);
            if (st != QUIC_STATUS_SUCCESS) return st;
            pos += vlen;
        }

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &out->length, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        if (out->length > (uint64_t)(buf_len - pos)) {
            return QUIC_STATUS_BUFFER_TOO_SMALL;
        }
        out->data_offset = pos;
        out->data_len = (uint32_t)out->length;
        pos += out->data_len;
        out->consumed = pos;
        return QUIC_STATUS_SUCCESS;
    }

    return QUIC_STATUS_NOT_SUPPORTED;
}

WASM_EXPORT QUIC_STATUS QuicFrameCount(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t *out_count)
{
    uint32_t pos = 0u;
    uint32_t count = 0u;
    QUIC_FRAME_INFO info;

    if (out_count == NULL || (buf_len > 0u && buf == NULL)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    while (pos < buf_len) {
        QUIC_STATUS st = QuicFrameParse(buf + pos, buf_len - pos, &info);
        if (st != QUIC_STATUS_SUCCESS) {
            return st;
        }
        if (info.consumed == 0u) {
            return QUIC_STATUS_INTERNAL_ERROR;
        }
        pos += info.consumed;
        count++;
    }
    *out_count = count;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicFrameEncodePadding(
    uint32_t count,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    if (out == NULL) return QUIC_STATUS_INVALID_PARAMETER;
    if (count > out_cap) return QUIC_STATUS_BUFFER_TOO_SMALL;
    msquic_zero(out, count);
    if (out_written != NULL) *out_written = count;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicFrameEncodePing(
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    if (out == NULL) return QUIC_STATUS_INVALID_PARAMETER;
    if (out_cap < 1u) return QUIC_STATUS_BUFFER_TOO_SMALL;
    out[0] = (BYTE)QUIC_FRAME_PING;
    if (out_written != NULL) *out_written = 1u;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicFrameEncodeMaxData(
    uint64_t max_data,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t vlen = 0u;
    QUIC_STATUS st;
    if (out == NULL) return QUIC_STATUS_INVALID_PARAMETER;
    if (out_cap < 1u) return QUIC_STATUS_BUFFER_TOO_SMALL;
    out[0] = (BYTE)QUIC_FRAME_MAX_DATA;
    st = QuicVarIntEncode(max_data, out + 1u, out_cap - 1u, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    if (out_written != NULL) *out_written = 1u + vlen;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicFrameEncodeCrypto(
    uint64_t offset,
    const BYTE *data,
    uint32_t data_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t pos = 0u;
    uint32_t vlen = 0u;
    QUIC_STATUS st;

    if (out == NULL || (data_len > 0u && data == NULL)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (out_cap < 1u) return QUIC_STATUS_BUFFER_TOO_SMALL;
    out[pos++] = (BYTE)QUIC_FRAME_CRYPTO;

    st = QuicVarIntEncode(offset, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    st = QuicVarIntEncode((uint64_t)data_len, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    if (data_len > out_cap - pos) return QUIC_STATUS_BUFFER_TOO_SMALL;
    if (data_len > 0u) {
        msquic_copy(out + pos, data, data_len);
        pos += data_len;
    }
    if (out_written != NULL) *out_written = pos;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicFrameEncodeStream(
    uint64_t stream_id,
    uint64_t offset,
    BYTE fin,
    BYTE include_len,
    const BYTE *data,
    uint32_t data_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t pos = 0u;
    uint32_t vlen = 0u;
    BYTE type_byte = (BYTE)QUIC_FRAME_STREAM_BASE;
    QUIC_STATUS st;

    if (out == NULL || (data_len > 0u && data == NULL)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (offset > 0u) type_byte |= QUIC_STREAM_FLAG_OFF;
    if (include_len != 0u) type_byte |= QUIC_STREAM_FLAG_LEN;
    if (fin != 0u) type_byte |= QUIC_STREAM_FLAG_FIN;

    if (out_cap < 1u) return QUIC_STATUS_BUFFER_TOO_SMALL;
    out[pos++] = type_byte;

    st = QuicVarIntEncode(stream_id, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    if (offset > 0u) {
        st = QuicVarIntEncode(offset, out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;
    }
    if (include_len != 0u) {
        st = QuicVarIntEncode((uint64_t)data_len, out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;
    }

    if (data_len > out_cap - pos) return QUIC_STATUS_BUFFER_TOO_SMALL;
    if (data_len > 0u) {
        msquic_copy(out + pos, data, data_len);
        pos += data_len;
    }
    if (out_written != NULL) *out_written = pos;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicFrameEncodeAck(
    uint64_t largest_ack,
    uint64_t ack_delay,
    uint64_t first_ack_range,
    const uint64_t *gaps,
    const uint64_t *lens,
    uint32_t extra_range_count,
    BYTE has_ecn,
    uint64_t ect0,
    uint64_t ect1,
    uint64_t ecn_ce,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t pos = 0u;
    uint32_t vlen = 0u;
    uint32_t i;
    uint64_t smallest;
    QUIC_STATUS st;

    if (out == NULL) return QUIC_STATUS_INVALID_PARAMETER;
    if (extra_range_count > 0u && (gaps == NULL || lens == NULL)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (extra_range_count > QUIC_MAX_ACK_RANGES) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (first_ack_range > largest_ack) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    smallest = largest_ack - first_ack_range;

    if (out_cap < 1u) return QUIC_STATUS_BUFFER_TOO_SMALL;
    out[pos++] = (BYTE)(has_ecn != 0u ? QUIC_FRAME_ACK_ECN : QUIC_FRAME_ACK);

    st = QuicVarIntEncode(largest_ack, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    st = QuicVarIntEncode(ack_delay, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    st = QuicVarIntEncode((uint64_t)extra_range_count, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    st = QuicVarIntEncode(first_ack_range, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    for (i = 0u; i < extra_range_count; i++) {
        uint64_t largest;
        if (gaps[i] > UINT64_MAX - 2ull || smallest < gaps[i] + 2ull) {
            return QUIC_STATUS_INVALID_PARAMETER;
        }
        largest = smallest - gaps[i] - 2ull;
        if (lens[i] > largest) {
            return QUIC_STATUS_INVALID_PARAMETER;
        }
        smallest = largest - lens[i];

        st = QuicVarIntEncode(gaps[i], out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntEncode(lens[i], out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;
    }

    if (has_ecn != 0u) {
        st = QuicVarIntEncode(ect0, out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntEncode(ect1, out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntEncode(ecn_ce, out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;
    }

    if (out_written != NULL) *out_written = pos;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicFrameEncodeConnectionClose(
    BYTE is_app,
    uint64_t error_code,
    uint64_t frame_type,
    const BYTE *reason,
    uint32_t reason_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t pos = 0u;
    uint32_t vlen = 0u;
    QUIC_STATUS st;

    if (out == NULL || (reason_len > 0u && reason == NULL)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (out_cap < 1u) return QUIC_STATUS_BUFFER_TOO_SMALL;
    out[pos++] = (BYTE)(is_app != 0u ? QUIC_FRAME_CONN_CLOSE_APP : QUIC_FRAME_CONN_CLOSE);

    st = QuicVarIntEncode(error_code, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    if (is_app == 0u) {
        st = QuicVarIntEncode(frame_type, out + pos, out_cap - pos, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;
    }

    st = QuicVarIntEncode((uint64_t)reason_len, out + pos, out_cap - pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    pos += vlen;

    if (reason_len > out_cap - pos) return QUIC_STATUS_BUFFER_TOO_SMALL;
    if (reason_len > 0u) {
        msquic_copy(out + pos, reason, reason_len);
        pos += reason_len;
    }
    if (out_written != NULL) *out_written = pos;
    return QUIC_STATUS_SUCCESS;
}

/* ---- Section 6: RFC 9000 Section 18.2 Transport Parameters TLV ---- */

WASM_EXPORT void QuicTransportParamsInitDefaults(QUIC_TRANSPORT_PARAMS *tp) {
    if (tp == NULL) {
        return;
    }
    msquic_zero(tp, (uint32_t)sizeof(*tp));
    tp->max_udp_payload_size = QUIC_DEFAULT_UDP_PAYLOAD;
    tp->ack_delay_exponent = 3ull;
    tp->max_ack_delay = 25ull;
    tp->active_connection_id_limit = 2ull;
}

WASM_EXPORT QUIC_STATUS QuicTransportParamsValidate(const QUIC_TRANSPORT_PARAMS *tp) {
    if (tp == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if ((tp->present_mask & QUIC_TP_BIT_ORIGINAL_DCID) != 0u &&
        tp->original_dcid_len > QUIC_MAX_CID_LEN) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_SCID) != 0u &&
        tp->initial_scid_len > QUIC_MAX_CID_LEN) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if ((tp->present_mask & QUIC_TP_BIT_RETRY_SCID) != 0u &&
        tp->retry_scid_len > QUIC_MAX_CID_LEN) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if ((tp->present_mask & QUIC_TP_BIT_MAX_UDP_PAYLOAD_SIZE) != 0u &&
        tp->max_udp_payload_size < QUIC_MIN_UDP_PAYLOAD) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_MAX_STREAMS_BIDI) != 0u &&
        tp->initial_max_streams_bidi > QUIC_MAX_STREAMS_LIMIT) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_MAX_STREAMS_UNI) != 0u &&
        tp->initial_max_streams_uni > QUIC_MAX_STREAMS_LIMIT) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if ((tp->present_mask & QUIC_TP_BIT_ACK_DELAY_EXPONENT) != 0u &&
        tp->ack_delay_exponent > 20ull) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if ((tp->present_mask & QUIC_TP_BIT_MAX_ACK_DELAY) != 0u &&
        tp->max_ack_delay >= 16384ull) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    if ((tp->present_mask & QUIC_TP_BIT_ACTIVE_CID_LIMIT) != 0u &&
        tp->active_connection_id_limit < 2ull) {
        return QUIC_STATUS_PROTOCOL_ERROR;
    }
    return QUIC_STATUS_SUCCESS;
}

static QUIC_STATUS encode_tp_varint(
    uint64_t id,
    uint64_t val,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *pos)
{
    uint32_t vlen = 0u;
    uint32_t val_len = QuicVarIntLength(val);
    QUIC_STATUS st;

    if (val_len == 0u) return QUIC_STATUS_INVALID_PARAMETER;

    st = QuicVarIntEncode(id, out + *pos, out_cap - *pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    *pos += vlen;

    st = QuicVarIntEncode((uint64_t)val_len, out + *pos, out_cap - *pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    *pos += vlen;

    st = QuicVarIntEncode(val, out + *pos, out_cap - *pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    *pos += vlen;
    return QUIC_STATUS_SUCCESS;
}

static QUIC_STATUS encode_tp_bytes(
    uint64_t id,
    const BYTE *data,
    uint32_t data_len,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *pos)
{
    uint32_t vlen = 0u;
    QUIC_STATUS st;

    st = QuicVarIntEncode(id, out + *pos, out_cap - *pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    *pos += vlen;

    st = QuicVarIntEncode((uint64_t)data_len, out + *pos, out_cap - *pos, &vlen);
    if (st != QUIC_STATUS_SUCCESS) return st;
    *pos += vlen;

    if (data_len > out_cap - *pos) return QUIC_STATUS_BUFFER_TOO_SMALL;
    if (data_len > 0u) {
        msquic_copy(out + *pos, data, data_len);
        *pos += data_len;
    }
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicTransportParamsEncode(
    const QUIC_TRANSPORT_PARAMS *tp,
    BYTE *out,
    uint32_t out_cap,
    uint32_t *out_written)
{
    uint32_t pos = 0u;
    QUIC_STATUS st;

    if (tp == NULL || out == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    st = QuicTransportParamsValidate(tp);
    if (st != QUIC_STATUS_SUCCESS) {
        return st;
    }

    if ((tp->present_mask & QUIC_TP_BIT_ORIGINAL_DCID) != 0u) {
        st = encode_tp_bytes(QUIC_TP_ORIGINAL_DCID, tp->original_dcid, tp->original_dcid_len, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_MAX_IDLE_TIMEOUT) != 0u) {
        st = encode_tp_varint(QUIC_TP_MAX_IDLE_TIMEOUT, tp->max_idle_timeout, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_STATELESS_RESET_TOKEN) != 0u) {
        st = encode_tp_bytes(QUIC_TP_STATELESS_RESET_TOKEN, tp->stateless_reset_token, QUIC_RESET_TOKEN_LEN, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_MAX_UDP_PAYLOAD_SIZE) != 0u) {
        st = encode_tp_varint(QUIC_TP_MAX_UDP_PAYLOAD_SIZE, tp->max_udp_payload_size, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_MAX_DATA) != 0u) {
        st = encode_tp_varint(QUIC_TP_INITIAL_MAX_DATA, tp->initial_max_data, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_MAX_SDATA_BLOCAL) != 0u) {
        st = encode_tp_varint(QUIC_TP_INITIAL_MAX_SDATA_BLOCAL, tp->initial_max_stream_data_bidi_local, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_MAX_SDATA_BREM) != 0u) {
        st = encode_tp_varint(QUIC_TP_INITIAL_MAX_SDATA_BREM, tp->initial_max_stream_data_bidi_remote, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_MAX_SDATA_UNI) != 0u) {
        st = encode_tp_varint(QUIC_TP_INITIAL_MAX_SDATA_UNI, tp->initial_max_stream_data_uni, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_MAX_STREAMS_BIDI) != 0u) {
        st = encode_tp_varint(QUIC_TP_INITIAL_MAX_STREAMS_BIDI, tp->initial_max_streams_bidi, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_MAX_STREAMS_UNI) != 0u) {
        st = encode_tp_varint(QUIC_TP_INITIAL_MAX_STREAMS_UNI, tp->initial_max_streams_uni, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_ACK_DELAY_EXPONENT) != 0u) {
        st = encode_tp_varint(QUIC_TP_ACK_DELAY_EXPONENT, tp->ack_delay_exponent, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_MAX_ACK_DELAY) != 0u) {
        st = encode_tp_varint(QUIC_TP_MAX_ACK_DELAY, tp->max_ack_delay, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_DISABLE_ACTIVE_MIGRATION) != 0u) {
        st = encode_tp_bytes(QUIC_TP_DISABLE_ACTIVE_MIGRATION, NULL, 0u, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_ACTIVE_CID_LIMIT) != 0u) {
        st = encode_tp_varint(QUIC_TP_ACTIVE_CID_LIMIT, tp->active_connection_id_limit, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_INITIAL_SCID) != 0u) {
        st = encode_tp_bytes(QUIC_TP_INITIAL_SCID, tp->initial_scid, tp->initial_scid_len, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_RETRY_SCID) != 0u) {
        st = encode_tp_bytes(QUIC_TP_RETRY_SCID, tp->retry_scid, tp->retry_scid_len, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }
    if ((tp->present_mask & QUIC_TP_BIT_MAX_DATAGRAM_FRAME_SIZE) != 0u) {
        st = encode_tp_varint(QUIC_TP_MAX_DATAGRAM_FRAME_SIZE, tp->max_datagram_frame_size, out, out_cap, &pos);
        if (st != QUIC_STATUS_SUCCESS) return st;
    }

    if (out_written != NULL) {
        *out_written = pos;
    }
    return QUIC_STATUS_SUCCESS;
}

static QUIC_STATUS decode_exact_varint(const BYTE *buf, uint32_t len, uint64_t *out) {
    uint32_t consumed = 0u;
    QUIC_STATUS st = QuicVarIntDecode(buf, len, out, &consumed);
    if (st != QUIC_STATUS_SUCCESS) return QUIC_STATUS_PROTOCOL_ERROR;
    if (consumed != len) return QUIC_STATUS_PROTOCOL_ERROR;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS QuicTransportParamsDecode(
    const BYTE *buf,
    uint32_t buf_len,
    QUIC_TRANSPORT_PARAMS *out)
{
    uint32_t pos = 0u;
    QUIC_STATUS st;

    if (out == NULL || (buf_len > 0u && buf == NULL)) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    QuicTransportParamsInitDefaults(out);

    while (pos < buf_len) {
        uint64_t id = 0u;
        uint64_t plen = 0u;
        uint32_t vlen = 0u;
        uint32_t vlen_u32;
        const BYTE *val_ptr;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &id, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        st = QuicVarIntDecode(buf + pos, buf_len - pos, &plen, &vlen);
        if (st != QUIC_STATUS_SUCCESS) return st;
        pos += vlen;

        if (plen > (uint64_t)(buf_len - pos)) {
            return QUIC_STATUS_BUFFER_TOO_SMALL;
        }
        vlen_u32 = (uint32_t)plen;
        val_ptr = buf + pos;
        pos += vlen_u32;

        switch (id) {
            case QUIC_TP_ORIGINAL_DCID:
                if ((out->present_mask & QUIC_TP_BIT_ORIGINAL_DCID) != 0u || vlen_u32 > QUIC_MAX_CID_LEN)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                out->present_mask |= QUIC_TP_BIT_ORIGINAL_DCID;
                out->original_dcid_len = (BYTE)vlen_u32;
                if (vlen_u32 > 0u) msquic_copy(out->original_dcid, val_ptr, vlen_u32);
                break;

            case QUIC_TP_MAX_IDLE_TIMEOUT:
                if ((out->present_mask & QUIC_TP_BIT_MAX_IDLE_TIMEOUT) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->max_idle_timeout);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_MAX_IDLE_TIMEOUT;
                break;

            case QUIC_TP_STATELESS_RESET_TOKEN:
                if ((out->present_mask & QUIC_TP_BIT_STATELESS_RESET_TOKEN) != 0u || vlen_u32 != QUIC_RESET_TOKEN_LEN)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                out->present_mask |= QUIC_TP_BIT_STATELESS_RESET_TOKEN;
                msquic_copy(out->stateless_reset_token, val_ptr, QUIC_RESET_TOKEN_LEN);
                break;

            case QUIC_TP_MAX_UDP_PAYLOAD_SIZE:
                if ((out->present_mask & QUIC_TP_BIT_MAX_UDP_PAYLOAD_SIZE) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->max_udp_payload_size);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_MAX_UDP_PAYLOAD_SIZE;
                break;

            case QUIC_TP_INITIAL_MAX_DATA:
                if ((out->present_mask & QUIC_TP_BIT_INITIAL_MAX_DATA) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->initial_max_data);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_INITIAL_MAX_DATA;
                break;

            case QUIC_TP_INITIAL_MAX_SDATA_BLOCAL:
                if ((out->present_mask & QUIC_TP_BIT_INITIAL_MAX_SDATA_BLOCAL) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->initial_max_stream_data_bidi_local);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_INITIAL_MAX_SDATA_BLOCAL;
                break;

            case QUIC_TP_INITIAL_MAX_SDATA_BREM:
                if ((out->present_mask & QUIC_TP_BIT_INITIAL_MAX_SDATA_BREM) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->initial_max_stream_data_bidi_remote);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_INITIAL_MAX_SDATA_BREM;
                break;

            case QUIC_TP_INITIAL_MAX_SDATA_UNI:
                if ((out->present_mask & QUIC_TP_BIT_INITIAL_MAX_SDATA_UNI) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->initial_max_stream_data_uni);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_INITIAL_MAX_SDATA_UNI;
                break;

            case QUIC_TP_INITIAL_MAX_STREAMS_BIDI:
                if ((out->present_mask & QUIC_TP_BIT_INITIAL_MAX_STREAMS_BIDI) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->initial_max_streams_bidi);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_INITIAL_MAX_STREAMS_BIDI;
                break;

            case QUIC_TP_INITIAL_MAX_STREAMS_UNI:
                if ((out->present_mask & QUIC_TP_BIT_INITIAL_MAX_STREAMS_UNI) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->initial_max_streams_uni);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_INITIAL_MAX_STREAMS_UNI;
                break;

            case QUIC_TP_ACK_DELAY_EXPONENT:
                if ((out->present_mask & QUIC_TP_BIT_ACK_DELAY_EXPONENT) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->ack_delay_exponent);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_ACK_DELAY_EXPONENT;
                break;

            case QUIC_TP_MAX_ACK_DELAY:
                if ((out->present_mask & QUIC_TP_BIT_MAX_ACK_DELAY) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->max_ack_delay);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_MAX_ACK_DELAY;
                break;

            case QUIC_TP_DISABLE_ACTIVE_MIGRATION:
                if ((out->present_mask & QUIC_TP_BIT_DISABLE_ACTIVE_MIGRATION) != 0u || vlen_u32 != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                out->present_mask |= QUIC_TP_BIT_DISABLE_ACTIVE_MIGRATION;
                out->disable_active_migration = 1u;
                break;

            case QUIC_TP_ACTIVE_CID_LIMIT:
                if ((out->present_mask & QUIC_TP_BIT_ACTIVE_CID_LIMIT) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->active_connection_id_limit);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_ACTIVE_CID_LIMIT;
                break;

            case QUIC_TP_INITIAL_SCID:
                if ((out->present_mask & QUIC_TP_BIT_INITIAL_SCID) != 0u || vlen_u32 > QUIC_MAX_CID_LEN)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                out->present_mask |= QUIC_TP_BIT_INITIAL_SCID;
                out->initial_scid_len = (BYTE)vlen_u32;
                if (vlen_u32 > 0u) msquic_copy(out->initial_scid, val_ptr, vlen_u32);
                break;

            case QUIC_TP_RETRY_SCID:
                if ((out->present_mask & QUIC_TP_BIT_RETRY_SCID) != 0u || vlen_u32 > QUIC_MAX_CID_LEN)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                out->present_mask |= QUIC_TP_BIT_RETRY_SCID;
                out->retry_scid_len = (BYTE)vlen_u32;
                if (vlen_u32 > 0u) msquic_copy(out->retry_scid, val_ptr, vlen_u32);
                break;

            case QUIC_TP_MAX_DATAGRAM_FRAME_SIZE:
                if ((out->present_mask & QUIC_TP_BIT_MAX_DATAGRAM_FRAME_SIZE) != 0u)
                    return QUIC_STATUS_PROTOCOL_ERROR;
                st = decode_exact_varint(val_ptr, vlen_u32, &out->max_datagram_frame_size);
                if (st != QUIC_STATUS_SUCCESS) return st;
                out->present_mask |= QUIC_TP_BIT_MAX_DATAGRAM_FRAME_SIZE;
                break;

            default:
                /* RFC 9000 Section 7.4.2: ignore unknown transport parameters. */
                out->unknown_param_count++;
                break;
        }
    }

    return QuicTransportParamsValidate(out);
}

/* ---- Section 7: Static MsQuic Registration / Connection Pool ---- */

static MSQUIC_REGISTRATION *find_reg(uint32_t handle) {
    uint32_t i;
    if (handle == 0u) return NULL;
    for (i = 0u; i < QUIC_MAX_REGISTRATIONS; i++) {
        if (g_regs[i].in_use != 0u && g_regs[i].handle == handle) {
            return &g_regs[i];
        }
    }
    return NULL;
}

static MSQUIC_CONNECTION *find_conn(uint32_t handle) {
    uint32_t i;
    if (handle == 0u) return NULL;
    for (i = 0u; i < QUIC_MAX_CONNECTIONS; i++) {
        if (g_conns[i].in_use != 0u && g_conns[i].handle == handle) {
            return &g_conns[i];
        }
    }
    return NULL;
}

WASM_EXPORT void QuicPoolReset(void) {
    msquic_zero(g_regs, (uint32_t)sizeof(g_regs));
    msquic_zero(g_conns, (uint32_t)sizeof(g_conns));
    g_next_reg_id = 1u;
    g_next_conn_id = 1u;
    g_scratch_used = 0u;
}

WASM_EXPORT void MsQuicGetVersion(uint32_t *out_major, uint32_t *out_minor, uint32_t *out_patch) {
    if (out_major != NULL) *out_major = MSQUIC_API_VERSION_MAJOR;
    if (out_minor != NULL) *out_minor = MSQUIC_API_VERSION_MINOR;
    if (out_patch != NULL) *out_patch = MSQUIC_API_VERSION_PATCH;
}

WASM_EXPORT QUIC_STATUS MsQuicRegistrationOpen(const char *app_name, uint32_t *out_handle) {
    uint32_t i;
    if (out_handle == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    for (i = 0u; i < QUIC_MAX_REGISTRATIONS; i++) {
        if (g_regs[i].in_use == 0u) {
            uint32_t n = msquic_strlen(app_name);
            if (n >= QUIC_MAX_APP_NAME_LEN) {
                n = QUIC_MAX_APP_NAME_LEN - 1u;
            }
            msquic_zero(&g_regs[i], (uint32_t)sizeof(g_regs[i]));
            g_regs[i].in_use = 1u;
            g_regs[i].handle = g_next_reg_id++;
            if (g_next_reg_id == 0u) g_next_reg_id = 1u;
            if (n > 0u) {
                msquic_copy(g_regs[i].app_name, app_name, n);
            }
            *out_handle = g_regs[i].handle;
            return QUIC_STATUS_SUCCESS;
        }
    }
    return QUIC_STATUS_OUT_OF_MEMORY;
}

WASM_EXPORT QUIC_STATUS MsQuicRegistrationClose(uint32_t handle) {
    MSQUIC_REGISTRATION *reg = find_reg(handle);
    if (reg == NULL) {
        return QUIC_STATUS_NOT_FOUND;
    }
    if (reg->open_connections > 0u) {
        return QUIC_STATUS_INVALID_STATE;
    }
    msquic_zero(reg, (uint32_t)sizeof(*reg));
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS MsQuicConnectionOpen(
    uint32_t reg_handle,
    uint32_t version,
    uint32_t *out_conn)
{
    MSQUIC_REGISTRATION *reg = find_reg(reg_handle);
    uint32_t i;

    if (out_conn == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (reg == NULL) {
        return QUIC_STATUS_NOT_FOUND;
    }
    if (!QuicVersionIsSupported(version)) {
        return QUIC_STATUS_NOT_SUPPORTED;
    }

    for (i = 0u; i < QUIC_MAX_CONNECTIONS; i++) {
        if (g_conns[i].in_use == 0u) {
            msquic_zero(&g_conns[i], (uint32_t)sizeof(g_conns[i]));
            g_conns[i].in_use = 1u;
            g_conns[i].handle = g_next_conn_id++;
            if (g_next_conn_id == 0u) g_next_conn_id = 1u;
            g_conns[i].reg_handle = reg_handle;
            g_conns[i].version = version;
            QuicTransportParamsInitDefaults(&g_conns[i].local_params);
            reg->open_connections++;
            *out_conn = g_conns[i].handle;
            return QUIC_STATUS_SUCCESS;
        }
    }
    return QUIC_STATUS_OUT_OF_MEMORY;
}

WASM_EXPORT QUIC_STATUS MsQuicConnectionClose(uint32_t conn_handle) {
    MSQUIC_CONNECTION *conn = find_conn(conn_handle);
    MSQUIC_REGISTRATION *reg;
    if (conn == NULL) {
        return QUIC_STATUS_NOT_FOUND;
    }
    reg = find_reg(conn->reg_handle);
    if (reg != NULL && reg->open_connections > 0u) {
        reg->open_connections--;
    }
    msquic_zero(conn, (uint32_t)sizeof(*conn));
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS MsQuicConnectionSetLocalParams(
    uint32_t conn_handle,
    const QUIC_TRANSPORT_PARAMS *tp)
{
    MSQUIC_CONNECTION *conn = find_conn(conn_handle);
    QUIC_STATUS st;
    if (conn == NULL) {
        return QUIC_STATUS_NOT_FOUND;
    }
    st = QuicTransportParamsValidate(tp);
    if (st != QUIC_STATUS_SUCCESS) {
        return st;
    }
    msquic_copy(&conn->local_params, tp, (uint32_t)sizeof(*tp));
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS MsQuicConnectionGetLocalParams(
    uint32_t conn_handle,
    QUIC_TRANSPORT_PARAMS *out_tp)
{
    MSQUIC_CONNECTION *conn = find_conn(conn_handle);
    if (out_tp == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (conn == NULL) {
        return QUIC_STATUS_NOT_FOUND;
    }
    msquic_copy(out_tp, &conn->local_params, (uint32_t)sizeof(*out_tp));
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS MsQuicConnectionRecordPacket(
    uint32_t conn_handle,
    BYTE is_tx,
    uint32_t byte_len)
{
    MSQUIC_CONNECTION *conn = find_conn(conn_handle);
    if (conn == NULL) {
        return QUIC_STATUS_NOT_FOUND;
    }
    if (is_tx != 0u) {
        conn->packets_sent++;
        conn->bytes_sent += (uint64_t)byte_len;
    } else {
        conn->packets_received++;
        conn->bytes_received += (uint64_t)byte_len;
    }
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT QUIC_STATUS MsQuicConnectionGetStats(
    uint32_t conn_handle,
    uint64_t *out_stats_5)
{
    MSQUIC_CONNECTION *conn = find_conn(conn_handle);
    if (out_stats_5 == NULL) {
        return QUIC_STATUS_INVALID_PARAMETER;
    }
    if (conn == NULL) {
        return QUIC_STATUS_NOT_FOUND;
    }
    out_stats_5[0] = conn->packets_sent;
    out_stats_5[1] = conn->packets_received;
    out_stats_5[2] = conn->bytes_sent;
    out_stats_5[3] = conn->bytes_received;
    out_stats_5[4] = conn->last_error;
    return QUIC_STATUS_SUCCESS;
}

WASM_EXPORT const char *MsQuicStatusToString(QUIC_STATUS status) {
    switch (status) {
        case QUIC_STATUS_SUCCESS:              return "SUCCESS";
        case QUIC_STATUS_PENDING:              return "PENDING";
        case QUIC_STATUS_CONTINUE:             return "CONTINUE";
        case QUIC_STATUS_INVALID_PARAMETER:    return "INVALID_PARAMETER";
        case QUIC_STATUS_OUT_OF_MEMORY:        return "OUT_OF_MEMORY";
        case QUIC_STATUS_BUFFER_TOO_SMALL:     return "BUFFER_TOO_SMALL";
        case QUIC_STATUS_NOT_SUPPORTED:        return "NOT_SUPPORTED";
        case QUIC_STATUS_INTERNAL_ERROR:       return "INTERNAL_ERROR";
        case QUIC_STATUS_INVALID_ADDRESS:      return "INVALID_ADDRESS";
        case QUIC_STATUS_INVALID_STATE:        return "INVALID_STATE";
        case QUIC_STATUS_ADDRESS_IN_USE:       return "ADDRESS_IN_USE";
        case QUIC_STATUS_CONNECTION_TIMEOUT:   return "CONNECTION_TIMEOUT";
        case QUIC_STATUS_NOT_FOUND:            return "NOT_FOUND";
        case QUIC_STATUS_CONNECTION_REFUSED:   return "CONNECTION_REFUSED";
        case QUIC_STATUS_ABORTED:              return "ABORTED";
        case QUIC_STATUS_UNREACHABLE:          return "UNREACHABLE";
        case QUIC_STATUS_CONNECTION_IDLE:      return "CONNECTION_IDLE";
        case QUIC_STATUS_VER_NEG_ERROR:        return "VER_NEG_ERROR";
        case QUIC_STATUS_PROTOCOL_ERROR:       return "PROTOCOL_ERROR";
        case QUIC_STATUS_HANDSHAKE_FAILURE:    return "HANDSHAKE_FAILURE";
        case QUIC_STATUS_BAD_CERTIFICATE:      return "BAD_CERTIFICATE";
        case QUIC_STATUS_ALPN_NEG_FAILURE:     return "ALPN_NEG_FAILURE";
        case QUIC_STATUS_STREAM_LIMIT_REACHED: return "STREAM_LIMIT_REACHED";
        case QUIC_STATUS_CLOSE_NOTIFY:         return "CLOSE_NOTIFY";
        default:                               return "UNKNOWN_STATUS";
    }
}

WASM_EXPORT const char *QuicErrorToString(uint64_t error_code) {
    if (error_code >= QUIC_ERROR_CRYPTO_BASE && error_code <= QUIC_ERROR_CRYPTO_MAX) {
        return "CRYPTO_ERROR";
    }
    switch (error_code) {
        case QUIC_ERROR_NO_ERROR:                  return "NO_ERROR";
        case QUIC_ERROR_INTERNAL_ERROR:            return "INTERNAL_ERROR";
        case QUIC_ERROR_CONNECTION_REFUSED:        return "CONNECTION_REFUSED";
        case QUIC_ERROR_FLOW_CONTROL_ERROR:        return "FLOW_CONTROL_ERROR";
        case QUIC_ERROR_STREAM_LIMIT_ERROR:        return "STREAM_LIMIT_ERROR";
        case QUIC_ERROR_STREAM_STATE_ERROR:        return "STREAM_STATE_ERROR";
        case QUIC_ERROR_FINAL_SIZE_ERROR:          return "FINAL_SIZE_ERROR";
        case QUIC_ERROR_FRAME_ENCODING_ERROR:      return "FRAME_ENCODING_ERROR";
        case QUIC_ERROR_TRANSPORT_PARAMETER_ERROR: return "TRANSPORT_PARAMETER_ERROR";
        case QUIC_ERROR_CONNECTION_ID_LIMIT_ERROR: return "CONNECTION_ID_LIMIT_ERROR";
        case QUIC_ERROR_PROTOCOL_VIOLATION:        return "PROTOCOL_VIOLATION";
        case QUIC_ERROR_INVALID_TOKEN:             return "INVALID_TOKEN";
        case QUIC_ERROR_APPLICATION_ERROR:         return "APPLICATION_ERROR";
        case QUIC_ERROR_CRYPTO_BUFFER_EXCEEDED:    return "CRYPTO_BUFFER_EXCEEDED";
        case QUIC_ERROR_KEY_UPDATE_ERROR:          return "KEY_UPDATE_ERROR";
        case QUIC_ERROR_AEAD_LIMIT_REACHED:        return "AEAD_LIMIT_REACHED";
        case QUIC_ERROR_NO_VIABLE_PATH:            return "NO_VIABLE_PATH";
        default:                                   return "UNKNOWN_ERROR";
    }
}
