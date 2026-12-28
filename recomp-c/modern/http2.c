/*
 * Modern Windows http2.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified references and specifications:
 *   - IETF RFC 9113 (HTTP/2):
 *       Section 3.4   (Connection Preface: "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")
 *       Section 4.1   (9-byte Frame Header format)
 *       Section 5.1   (Stream States: idle, reserved, open, half-closed, closed)
 *       Section 6.1   (DATA frame)
 *       Section 6.2   (HEADERS frame)
 *       Section 6.3   (PRIORITY frame)
 *       Section 6.4   (RST_STREAM frame)
 *       Section 6.5   (SETTINGS frame and parameter identifiers)
 *       Section 6.7   (PING frame)
 *       Section 6.8   (GOAWAY frame)
 *       Section 6.9   (WINDOW_UPDATE frame and flow-control window math)
 *       Section 7     (Error Codes)
 *   - IETF RFC 7541 (HPACK: Header Compression for HTTP/2):
 *       Section 5.1   (Integer Representation)
 *       Appendix A    (Static Table Definition, 61 entries)
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings, static pools.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 * Plain ASCII only. No fake stubs or placeholders.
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

/* ---- RFC 9113 constants ---- */

#define H2_PREFACE_LEN              24u
#define H2_FRAME_HEADER_LEN          9u
#define H2_SETTING_SIZE              6u
#define H2_PING_PAYLOAD_LEN          8u
#define H2_GOAWAY_MIN_PAYLOAD_LEN    8u
#define H2_RST_STREAM_PAYLOAD_LEN    4u
#define H2_WINDOW_UPDATE_PAYLOAD_LEN 4u
#define H2_PRIORITY_PAYLOAD_LEN      5u

#define H2_MAX_STREAM_ID             0x7FFFFFFFu
#define H2_DEFAULT_HEADER_TABLE_SIZE 4096u
#define H2_DEFAULT_ENABLE_PUSH       1u
#define H2_DEFAULT_INITIAL_WINDOW    65535u
#define H2_DEFAULT_MAX_FRAME_SIZE    16384u
#define H2_MIN_MAX_FRAME_SIZE        16384u
#define H2_MAX_MAX_FRAME_SIZE        16777215u
#define H2_MAX_WINDOW_SIZE           0x7FFFFFFFu

/* Frame types (RFC 9113 Section 6) */
#define H2_FRAME_DATA                0x00u
#define H2_FRAME_HEADERS             0x01u
#define H2_FRAME_PRIORITY            0x02u
#define H2_FRAME_RST_STREAM          0x03u
#define H2_FRAME_SETTINGS            0x04u
#define H2_FRAME_PUSH_PROMISE        0x05u
#define H2_FRAME_PING                0x06u
#define H2_FRAME_GOAWAY              0x07u
#define H2_FRAME_WINDOW_UPDATE       0x08u
#define H2_FRAME_CONTINUATION        0x09u

/* Frame flags (RFC 9113 Section 6) */
#define H2_FLAG_END_STREAM           0x01u
#define H2_FLAG_ACK                  0x01u
#define H2_FLAG_END_HEADERS          0x04u
#define H2_FLAG_PADDED               0x08u
#define H2_FLAG_PRIORITY             0x20u

/* SETTINGS identifiers (RFC 9113 Section 6.5.2) */
#define H2_SETTINGS_HEADER_TABLE_SIZE      0x0001u
#define H2_SETTINGS_ENABLE_PUSH            0x0002u
#define H2_SETTINGS_MAX_CONCURRENT_STREAMS 0x0003u
#define H2_SETTINGS_INITIAL_WINDOW_SIZE    0x0004u
#define H2_SETTINGS_MAX_FRAME_SIZE         0x0005u
#define H2_SETTINGS_MAX_HEADER_LIST_SIZE   0x0006u

/* Error codes (RFC 9113 Section 7) */
#define H2_ERR_NO_ERROR              0x00u
#define H2_ERR_PROTOCOL_ERROR        0x01u
#define H2_ERR_INTERNAL_ERROR        0x02u
#define H2_ERR_FLOW_CONTROL_ERROR    0x03u
#define H2_ERR_SETTINGS_TIMEOUT      0x04u
#define H2_ERR_STREAM_CLOSED         0x05u
#define H2_ERR_FRAME_SIZE_ERROR      0x06u
#define H2_ERR_REFUSED_STREAM        0x07u
#define H2_ERR_CANCEL                0x08u
#define H2_ERR_COMPRESSION_ERROR     0x09u
#define H2_ERR_CONNECT_ERROR         0x0Au
#define H2_ERR_ENHANCE_YOUR_CALM     0x0Bu
#define H2_ERR_INADEQUATE_SECURITY   0x0Cu
#define H2_ERR_HTTP_1_1_REQUIRED     0x0Du

/* API result codes */
#define H2_OK                        0
#define H2_E_INVALID_ARG            -1
#define H2_E_BUFFER_TOO_SMALL       -2
#define H2_E_FRAME_SIZE             -3
#define H2_E_PROTOCOL               -4
#define H2_E_FLOW_CONTROL           -5
#define H2_E_STREAM_CLOSED          -6
#define H2_E_NOT_FOUND              -7
#define H2_E_OVERFLOW               -8
#define H2_E_NO_CAPACITY            -9
#define H2_E_STATE                  -10
#define H2_E_BAD_PREFACE            -11

/* Stream states (RFC 9113 Section 5.1) */
#define H2_STATE_IDLE                0u
#define H2_STATE_RESERVED_LOCAL      1u
#define H2_STATE_RESERVED_REMOTE     2u
#define H2_STATE_OPEN                3u
#define H2_STATE_HALF_CLOSED_LOCAL   4u
#define H2_STATE_HALF_CLOSED_REMOTE  5u
#define H2_STATE_CLOSED              6u

/* Direction flags for stream state transitions */
#define H2_DIR_SEND                  0u
#define H2_DIR_RECV                  1u

/* Static pool limits */
#define H2_MAX_CONNS                 8u
#define H2_MAX_STREAMS_PER_CONN      64u
#define H2_HPACK_STATIC_COUNT        61u
#define H2_SCRATCH_SIZE              4096u

/* ---- Freestanding memory helpers ---- */

INTERNAL void h2_memcpy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (DWORD i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL void h2_memset(void *dst, BYTE val, DWORD n) {
    BYTE *d = (BYTE *)dst;
    for (DWORD i = 0; i < n; i++) {
        d[i] = val;
    }
}

INTERNAL DWORD h2_strlen(const char *s) {
    DWORD len = 0;
    while (s[len] != '\0') {
        len++;
    }
    return len;
}

INTERNAL int h2_memeq(const BYTE *a, const BYTE *b, DWORD n) {
    for (DWORD i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

/* ---- Big-endian helpers ---- */

INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           (DWORD)p[3];
}

INTERNAL void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be24(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 16) & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* ---- Scratch buffer for JS wasm callers ---- */

static BYTE g_scratch[H2_SCRATCH_SIZE];

WASM_EXPORT BYTE *H2GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD H2GetScratchSize(void) {
    return H2_SCRATCH_SIZE;
}

/* ---- Connection preface (RFC 9113 Section 3.4) ---- */

static const BYTE g_h2_preface[H2_PREFACE_LEN] = {
    'P', 'R', 'I', ' ', '*', ' ', 'H', 'T',
    'T', 'P', '/', '2', '.', '0', '\r', '\n',
    '\r', '\n', 'S', 'M', '\r', '\n', '\r', '\n'
};

WASM_EXPORT DWORD H2GetPrefaceLength(void) {
    return H2_PREFACE_LEN;
}

WASM_EXPORT LONG H2WritePreface(BYTE *out, DWORD out_cap) {
    if (!out) {
        return H2_E_INVALID_ARG;
    }
    if (out_cap < H2_PREFACE_LEN) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    h2_memcpy(out, g_h2_preface, H2_PREFACE_LEN);
    return (LONG)H2_PREFACE_LEN;
}

WASM_EXPORT LONG H2ValidatePreface(const BYTE *buf, DWORD len) {
    if (!buf) {
        return H2_E_INVALID_ARG;
    }
    if (len < H2_PREFACE_LEN) {
        return H2_E_BAD_PREFACE;
    }
    if (!h2_memeq(buf, g_h2_preface, H2_PREFACE_LEN)) {
        return H2_E_BAD_PREFACE;
    }
    return H2_OK;
}

/* ---- 9-byte Frame Header (RFC 9113 Section 4.1) ---- */

typedef struct H2FrameHeader {
    DWORD length;    /* 24-bit payload length */
    BYTE  type;      /* 8-bit frame type */
    BYTE  flags;     /* 8-bit frame flags */
    BYTE  reserved;  /* 1-bit R field from wire on parse; cleared on pack */
    BYTE  _pad;
    DWORD stream_id; /* 31-bit stream identifier */
} H2FrameHeader;

WASM_EXPORT LONG H2FrameHeaderPack(
    BYTE *out,
    DWORD out_cap,
    DWORD length,
    BYTE type,
    BYTE flags,
    DWORD stream_id
) {
    if (!out) {
        return H2_E_INVALID_ARG;
    }
    if (out_cap < H2_FRAME_HEADER_LEN) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    if (length > H2_MAX_MAX_FRAME_SIZE) {
        return H2_E_FRAME_SIZE;
    }
    if (stream_id > H2_MAX_STREAM_ID) {
        return H2_E_INVALID_ARG;
    }
    write_be24(out, length);
    out[3] = type;
    out[4] = flags;
    /* RFC 9113 Section 4.1: R bit MUST remain unset (0) when sending. */
    write_be32(out + 5, stream_id & H2_MAX_STREAM_ID);
    return (LONG)H2_FRAME_HEADER_LEN;
}

WASM_EXPORT LONG H2FrameHeaderParse(
    const BYTE *buf,
    DWORD len,
    H2FrameHeader *out_hdr
) {
    if (!buf || !out_hdr) {
        return H2_E_INVALID_ARG;
    }
    if (len < H2_FRAME_HEADER_LEN) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    out_hdr->length = read_be24(buf);
    out_hdr->type = buf[3];
    out_hdr->flags = buf[4];
    out_hdr->reserved = (BYTE)((buf[5] >> 7) & 0x01u);
    out_hdr->_pad = 0u;
    /* RFC 9113 Section 4.1: R bit MUST be ignored upon receipt. */
    out_hdr->stream_id = read_be32(buf + 5) & H2_MAX_STREAM_ID;
    return (LONG)H2_FRAME_HEADER_LEN;
}

WASM_EXPORT LONG H2FrameHeaderValidate(
    const H2FrameHeader *hdr,
    DWORD max_frame_size
) {
    if (!hdr) {
        return H2_E_INVALID_ARG;
    }
    if (max_frame_size < H2_MIN_MAX_FRAME_SIZE || max_frame_size > H2_MAX_MAX_FRAME_SIZE) {
        return H2_E_INVALID_ARG;
    }
    if (hdr->length > max_frame_size) {
        return H2_E_FRAME_SIZE;
    }
    switch (hdr->type) {
    case H2_FRAME_DATA:
    case H2_FRAME_HEADERS:
    case H2_FRAME_PUSH_PROMISE:
    case H2_FRAME_CONTINUATION:
        if (hdr->stream_id == 0u) {
            return H2_E_PROTOCOL;
        }
        break;
    case H2_FRAME_PRIORITY:
        if (hdr->stream_id == 0u) {
            return H2_E_PROTOCOL;
        }
        if (hdr->length != H2_PRIORITY_PAYLOAD_LEN) {
            return H2_E_FRAME_SIZE;
        }
        break;
    case H2_FRAME_RST_STREAM:
        if (hdr->stream_id == 0u) {
            return H2_E_PROTOCOL;
        }
        if (hdr->length != H2_RST_STREAM_PAYLOAD_LEN) {
            return H2_E_FRAME_SIZE;
        }
        break;
    case H2_FRAME_SETTINGS:
        if (hdr->stream_id != 0u) {
            return H2_E_PROTOCOL;
        }
        if ((hdr->flags & H2_FLAG_ACK) != 0u) {
            if (hdr->length != 0u) {
                return H2_E_FRAME_SIZE;
            }
        } else if ((hdr->length % H2_SETTING_SIZE) != 0u) {
            return H2_E_FRAME_SIZE;
        }
        break;
    case H2_FRAME_PING:
        if (hdr->stream_id != 0u) {
            return H2_E_PROTOCOL;
        }
        if (hdr->length != H2_PING_PAYLOAD_LEN) {
            return H2_E_FRAME_SIZE;
        }
        break;
    case H2_FRAME_GOAWAY:
        if (hdr->stream_id != 0u) {
            return H2_E_PROTOCOL;
        }
        if (hdr->length < H2_GOAWAY_MIN_PAYLOAD_LEN) {
            return H2_E_FRAME_SIZE;
        }
        break;
    case H2_FRAME_WINDOW_UPDATE:
        if (hdr->length != H2_WINDOW_UPDATE_PAYLOAD_LEN) {
            return H2_E_FRAME_SIZE;
        }
        break;
    default:
        /* RFC 9113 Section 4.1: unknown frame types are ignored. */
        break;
    }
    return H2_OK;
}

/* ---- SETTINGS frame (RFC 9113 Section 6.5) ---- */

typedef struct H2Setting {
    WORD  id;
    WORD  _pad;
    DWORD value;
} H2Setting;

WASM_EXPORT LONG H2ValidateSetting(WORD id, DWORD value) {
    switch (id) {
    case H2_SETTINGS_ENABLE_PUSH:
        if (value > 1u) {
            return H2_E_PROTOCOL;
        }
        break;
    case H2_SETTINGS_INITIAL_WINDOW_SIZE:
        if (value > H2_MAX_WINDOW_SIZE) {
            return H2_E_FLOW_CONTROL;
        }
        break;
    case H2_SETTINGS_MAX_FRAME_SIZE:
        if (value < H2_MIN_MAX_FRAME_SIZE || value > H2_MAX_MAX_FRAME_SIZE) {
            return H2_E_PROTOCOL;
        }
        break;
    default:
        /* Unknown or unconstrained settings are allowed per RFC 9113 Section 6.5.2. */
        break;
    }
    return H2_OK;
}

WASM_EXPORT LONG H2BuildSettingsFrame(
    BYTE *out,
    DWORD out_cap,
    BYTE ack,
    const H2Setting *settings,
    DWORD count
) {
    DWORD payload_len;
    DWORD total_len;
    if (!out) {
        return H2_E_INVALID_ARG;
    }
    if (ack != 0u) {
        if (count != 0u) {
            return H2_E_INVALID_ARG;
        }
        if (out_cap < H2_FRAME_HEADER_LEN) {
            return H2_E_BUFFER_TOO_SMALL;
        }
        return H2FrameHeaderPack(out, out_cap, 0u, H2_FRAME_SETTINGS, H2_FLAG_ACK, 0u);
    }
    if (count > 0u && !settings) {
        return H2_E_INVALID_ARG;
    }
    if (count > (H2_MAX_MAX_FRAME_SIZE / H2_SETTING_SIZE)) {
        return H2_E_FRAME_SIZE;
    }
    payload_len = count * H2_SETTING_SIZE;
    total_len = H2_FRAME_HEADER_LEN + payload_len;
    if (out_cap < total_len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    for (DWORD i = 0; i < count; i++) {
        LONG rc = H2ValidateSetting(settings[i].id, settings[i].value);
        if (rc != H2_OK) {
            return rc;
        }
    }
    H2FrameHeaderPack(out, out_cap, payload_len, H2_FRAME_SETTINGS, 0u, 0u);
    for (DWORD i = 0; i < count; i++) {
        BYTE *p = out + H2_FRAME_HEADER_LEN + (i * H2_SETTING_SIZE);
        write_be16(p, settings[i].id);
        write_be32(p + 2, settings[i].value);
    }
    return (LONG)total_len;
}

WASM_EXPORT LONG H2ParseSettingsPayload(
    const BYTE *payload,
    DWORD payload_len,
    BYTE flags,
    H2Setting *out_settings,
    DWORD max_count
) {
    if ((flags & H2_FLAG_ACK) != 0u) {
        return (payload_len == 0u) ? 0 : H2_E_FRAME_SIZE;
    }
    if ((payload_len % H2_SETTING_SIZE) != 0u) {
        return H2_E_FRAME_SIZE;
    }
    DWORD count = payload_len / H2_SETTING_SIZE;
    if (count == 0u) {
        return 0;
    }
    if (!payload || !out_settings) {
        return H2_E_INVALID_ARG;
    }
    if (count > max_count) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    for (DWORD i = 0; i < count; i++) {
        const BYTE *p = payload + (i * H2_SETTING_SIZE);
        WORD id = read_be16(p);
        DWORD val = read_be32(p + 2);
        LONG rc = H2ValidateSetting(id, val);
        if (rc != H2_OK) {
            return rc;
        }
        out_settings[i].id = id;
        out_settings[i]._pad = 0u;
        out_settings[i].value = val;
    }
    return (LONG)count;
}

/* ---- PING frame (RFC 9113 Section 6.7) ---- */

WASM_EXPORT LONG H2BuildPingFrame(
    BYTE *out,
    DWORD out_cap,
    BYTE ack,
    const BYTE *opaque8
) {
    DWORD total_len = H2_FRAME_HEADER_LEN + H2_PING_PAYLOAD_LEN;
    if (!out || !opaque8) {
        return H2_E_INVALID_ARG;
    }
    if (out_cap < total_len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    BYTE flags = (ack != 0u) ? H2_FLAG_ACK : 0u;
    H2FrameHeaderPack(out, out_cap, H2_PING_PAYLOAD_LEN, H2_FRAME_PING, flags, 0u);
    h2_memcpy(out + H2_FRAME_HEADER_LEN, opaque8, H2_PING_PAYLOAD_LEN);
    return (LONG)total_len;
}

WASM_EXPORT LONG H2ParsePingPayload(
    DWORD stream_id,
    const BYTE *payload,
    DWORD payload_len,
    BYTE *out_opaque8
) {
    if (!payload || !out_opaque8) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id != 0u) {
        return H2_E_PROTOCOL;
    }
    if (payload_len != H2_PING_PAYLOAD_LEN) {
        return H2_E_FRAME_SIZE;
    }
    h2_memcpy(out_opaque8, payload, H2_PING_PAYLOAD_LEN);
    return H2_OK;
}

/* ---- GOAWAY frame (RFC 9113 Section 6.8) ---- */

typedef struct H2GoAway {
    DWORD last_stream_id;
    DWORD error_code;
    DWORD debug_offset;
    DWORD debug_len;
} H2GoAway;

WASM_EXPORT LONG H2BuildGoAwayFrame(
    BYTE *out,
    DWORD out_cap,
    DWORD last_stream_id,
    DWORD error_code,
    const BYTE *debug_data,
    DWORD debug_len
) {
    if (!out) {
        return H2_E_INVALID_ARG;
    }
    if (debug_len > 0u && !debug_data) {
        return H2_E_INVALID_ARG;
    }
    if (last_stream_id > H2_MAX_STREAM_ID) {
        return H2_E_INVALID_ARG;
    }
    if (debug_len > (H2_MAX_MAX_FRAME_SIZE - H2_GOAWAY_MIN_PAYLOAD_LEN)) {
        return H2_E_FRAME_SIZE;
    }
    DWORD payload_len = H2_GOAWAY_MIN_PAYLOAD_LEN + debug_len;
    DWORD total_len = H2_FRAME_HEADER_LEN + payload_len;
    if (out_cap < total_len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    H2FrameHeaderPack(out, out_cap, payload_len, H2_FRAME_GOAWAY, 0u, 0u);
    write_be32(out + H2_FRAME_HEADER_LEN, last_stream_id & H2_MAX_STREAM_ID);
    write_be32(out + H2_FRAME_HEADER_LEN + 4u, error_code);
    if (debug_len > 0u) {
        h2_memcpy(out + H2_FRAME_HEADER_LEN + H2_GOAWAY_MIN_PAYLOAD_LEN, debug_data, debug_len);
    }
    return (LONG)total_len;
}

WASM_EXPORT LONG H2ParseGoAwayPayload(
    DWORD stream_id,
    const BYTE *payload,
    DWORD payload_len,
    H2GoAway *out_goaway
) {
    if (!payload || !out_goaway) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id != 0u) {
        return H2_E_PROTOCOL;
    }
    if (payload_len < H2_GOAWAY_MIN_PAYLOAD_LEN) {
        return H2_E_FRAME_SIZE;
    }
    out_goaway->last_stream_id = read_be32(payload) & H2_MAX_STREAM_ID;
    out_goaway->error_code = read_be32(payload + 4u);
    out_goaway->debug_offset = H2_GOAWAY_MIN_PAYLOAD_LEN;
    out_goaway->debug_len = payload_len - H2_GOAWAY_MIN_PAYLOAD_LEN;
    return H2_OK;
}

/* ---- RST_STREAM frame (RFC 9113 Section 6.4) ---- */

WASM_EXPORT LONG H2BuildRstStreamFrame(
    BYTE *out,
    DWORD out_cap,
    DWORD stream_id,
    DWORD error_code
) {
    DWORD total_len = H2_FRAME_HEADER_LEN + H2_RST_STREAM_PAYLOAD_LEN;
    if (!out) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id == 0u || stream_id > H2_MAX_STREAM_ID) {
        return H2_E_PROTOCOL;
    }
    if (out_cap < total_len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    H2FrameHeaderPack(out, out_cap, H2_RST_STREAM_PAYLOAD_LEN, H2_FRAME_RST_STREAM, 0u, stream_id);
    write_be32(out + H2_FRAME_HEADER_LEN, error_code);
    return (LONG)total_len;
}

WASM_EXPORT LONG H2ParseRstStreamPayload(
    DWORD stream_id,
    const BYTE *payload,
    DWORD payload_len,
    DWORD *out_error_code
) {
    if (!payload || !out_error_code) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id == 0u) {
        return H2_E_PROTOCOL;
    }
    if (payload_len != H2_RST_STREAM_PAYLOAD_LEN) {
        return H2_E_FRAME_SIZE;
    }
    *out_error_code = read_be32(payload);
    return H2_OK;
}

/* ---- WINDOW_UPDATE frame (RFC 9113 Section 6.9) ---- */

WASM_EXPORT LONG H2BuildWindowUpdateFrame(
    BYTE *out,
    DWORD out_cap,
    DWORD stream_id,
    DWORD increment
) {
    DWORD total_len = H2_FRAME_HEADER_LEN + H2_WINDOW_UPDATE_PAYLOAD_LEN;
    if (!out) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id > H2_MAX_STREAM_ID) {
        return H2_E_INVALID_ARG;
    }
    if (increment == 0u || increment > H2_MAX_WINDOW_SIZE) {
        return H2_E_PROTOCOL;
    }
    if (out_cap < total_len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    H2FrameHeaderPack(out, out_cap, H2_WINDOW_UPDATE_PAYLOAD_LEN, H2_FRAME_WINDOW_UPDATE, 0u, stream_id);
    write_be32(out + H2_FRAME_HEADER_LEN, increment & H2_MAX_WINDOW_SIZE);
    return (LONG)total_len;
}

WASM_EXPORT LONG H2ParseWindowUpdatePayload(
    const BYTE *payload,
    DWORD payload_len,
    DWORD *out_increment
) {
    if (!payload || !out_increment) {
        return H2_E_INVALID_ARG;
    }
    if (payload_len != H2_WINDOW_UPDATE_PAYLOAD_LEN) {
        return H2_E_FRAME_SIZE;
    }
    DWORD inc = read_be32(payload) & H2_MAX_WINDOW_SIZE;
    if (inc == 0u) {
        return H2_E_PROTOCOL;
    }
    *out_increment = inc;
    return H2_OK;
}

/* ---- DATA frame (RFC 9113 Section 6.1) ---- */

typedef struct H2DataSlice {
    DWORD data_offset;
    DWORD data_len;
    BYTE  pad_len;
    BYTE  end_stream;
    BYTE  _pad[2];
} H2DataSlice;

WASM_EXPORT LONG H2BuildDataFrame(
    BYTE *out,
    DWORD out_cap,
    DWORD stream_id,
    BYTE flags,
    const BYTE *data,
    DWORD data_len,
    BYTE pad_len
) {
    if (!out) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id == 0u || stream_id > H2_MAX_STREAM_ID) {
        return H2_E_PROTOCOL;
    }
    if (data_len > 0u && !data) {
        return H2_E_INVALID_ARG;
    }
    BYTE padded = (flags & H2_FLAG_PADDED) != 0u ? 1u : 0u;
    DWORD overhead = padded ? (1u + (DWORD)pad_len) : 0u;
    if (data_len > (H2_MAX_MAX_FRAME_SIZE - overhead)) {
        return H2_E_FRAME_SIZE;
    }
    DWORD payload_len = data_len + overhead;
    DWORD total_len = H2_FRAME_HEADER_LEN + payload_len;
    if (out_cap < total_len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    BYTE clean_flags = (BYTE)(flags & (H2_FLAG_END_STREAM | H2_FLAG_PADDED));
    H2FrameHeaderPack(out, out_cap, payload_len, H2_FRAME_DATA, clean_flags, stream_id);
    DWORD pos = H2_FRAME_HEADER_LEN;
    if (padded) {
        out[pos++] = pad_len;
    }
    if (data_len > 0u) {
        h2_memcpy(out + pos, data, data_len);
        pos += data_len;
    }
    if (padded && pad_len > 0u) {
        h2_memset(out + pos, 0u, pad_len);
    }
    return (LONG)total_len;
}

WASM_EXPORT LONG H2ParseDataPayload(
    DWORD stream_id,
    BYTE flags,
    const BYTE *payload,
    DWORD payload_len,
    H2DataSlice *out_slice
) {
    if (!out_slice) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id == 0u) {
        return H2_E_PROTOCOL;
    }
    if (payload_len > 0u && !payload) {
        return H2_E_INVALID_ARG;
    }
    BYTE padded = (flags & H2_FLAG_PADDED) != 0u ? 1u : 0u;
    DWORD offset = 0u;
    DWORD pad_len = 0u;
    if (padded) {
        if (payload_len < 1u) {
            return H2_E_PROTOCOL;
        }
        pad_len = payload[0];
        offset = 1u;
        /* RFC 9113 Section 6.1: padding length must be less than payload length. */
        if (pad_len >= payload_len) {
            return H2_E_PROTOCOL;
        }
    }
    out_slice->data_offset = offset;
    out_slice->data_len = payload_len - offset - pad_len;
    out_slice->pad_len = (BYTE)pad_len;
    out_slice->end_stream = (flags & H2_FLAG_END_STREAM) != 0u ? 1u : 0u;
    out_slice->_pad[0] = 0u;
    out_slice->_pad[1] = 0u;
    return H2_OK;
}

/* ---- HEADERS frame (RFC 9113 Section 6.2) ---- */

typedef struct H2HeadersSlice {
    DWORD block_offset;
    DWORD block_len;
    DWORD stream_dep;
    BYTE  exclusive;
    BYTE  weight;
    BYTE  pad_len;
    BYTE  flags;
} H2HeadersSlice;

WASM_EXPORT LONG H2BuildHeadersFrame(
    BYTE *out,
    DWORD out_cap,
    DWORD stream_id,
    BYTE flags,
    const BYTE *hdr_block,
    DWORD hdr_block_len,
    BYTE pad_len,
    BYTE exclusive,
    DWORD stream_dep,
    BYTE weight
) {
    if (!out) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id == 0u || stream_id > H2_MAX_STREAM_ID) {
        return H2_E_PROTOCOL;
    }
    if (hdr_block_len > 0u && !hdr_block) {
        return H2_E_INVALID_ARG;
    }
    BYTE padded = (flags & H2_FLAG_PADDED) != 0u ? 1u : 0u;
    BYTE has_prio = (flags & H2_FLAG_PRIORITY) != 0u ? 1u : 0u;
    if (has_prio && stream_dep > H2_MAX_STREAM_ID) {
        return H2_E_INVALID_ARG;
    }
    DWORD overhead = (padded ? (1u + (DWORD)pad_len) : 0u) + (has_prio ? H2_PRIORITY_PAYLOAD_LEN : 0u);
    if (hdr_block_len > (H2_MAX_MAX_FRAME_SIZE - overhead)) {
        return H2_E_FRAME_SIZE;
    }
    DWORD payload_len = hdr_block_len + overhead;
    DWORD total_len = H2_FRAME_HEADER_LEN + payload_len;
    if (out_cap < total_len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    BYTE clean_flags = (BYTE)(flags & (H2_FLAG_END_STREAM | H2_FLAG_END_HEADERS | H2_FLAG_PADDED | H2_FLAG_PRIORITY));
    H2FrameHeaderPack(out, out_cap, payload_len, H2_FRAME_HEADERS, clean_flags, stream_id);
    DWORD pos = H2_FRAME_HEADER_LEN;
    if (padded) {
        out[pos++] = pad_len;
    }
    if (has_prio) {
        DWORD dep_word = (stream_dep & H2_MAX_STREAM_ID) | ((exclusive != 0u) ? 0x80000000u : 0u);
        write_be32(out + pos, dep_word);
        pos += 4u;
        out[pos++] = weight;
    }
    if (hdr_block_len > 0u) {
        h2_memcpy(out + pos, hdr_block, hdr_block_len);
        pos += hdr_block_len;
    }
    if (padded && pad_len > 0u) {
        h2_memset(out + pos, 0u, pad_len);
    }
    return (LONG)total_len;
}

WASM_EXPORT LONG H2ParseHeadersPayload(
    DWORD stream_id,
    BYTE flags,
    const BYTE *payload,
    DWORD payload_len,
    H2HeadersSlice *out_slice
) {
    if (!out_slice) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id == 0u) {
        return H2_E_PROTOCOL;
    }
    if (payload_len > 0u && !payload) {
        return H2_E_INVALID_ARG;
    }
    BYTE padded = (flags & H2_FLAG_PADDED) != 0u ? 1u : 0u;
    BYTE has_prio = (flags & H2_FLAG_PRIORITY) != 0u ? 1u : 0u;
    DWORD offset = 0u;
    DWORD pad_len = 0u;
    DWORD stream_dep = 0u;
    BYTE exclusive = 0u;
    BYTE weight = 0u;

    if (padded) {
        if (payload_len < 1u) {
            return H2_E_PROTOCOL;
        }
        pad_len = payload[0];
        offset = 1u;
    }
    if (has_prio) {
        if (payload_len - offset < H2_PRIORITY_PAYLOAD_LEN) {
            return H2_E_FRAME_SIZE;
        }
        DWORD dep_word = read_be32(payload + offset);
        exclusive = (BYTE)((dep_word >> 31) & 0x01u);
        stream_dep = dep_word & H2_MAX_STREAM_ID;
        weight = payload[offset + 4u];
        offset += H2_PRIORITY_PAYLOAD_LEN;
    }
    if (pad_len > (payload_len - offset)) {
        return H2_E_PROTOCOL;
    }
    out_slice->block_offset = offset;
    out_slice->block_len = payload_len - offset - pad_len;
    out_slice->stream_dep = stream_dep;
    out_slice->exclusive = exclusive;
    out_slice->weight = weight;
    out_slice->pad_len = (BYTE)pad_len;
    out_slice->flags = flags;
    return H2_OK;
}

/* ---- HPACK Variable-Length Integer (RFC 7541 Section 5.1) ---- */

WASM_EXPORT LONG HpackEncodeInt(
    DWORD value,
    BYTE prefix_bits,
    BYTE prefix_high,
    BYTE *out,
    DWORD out_cap
) {
    if (!out || prefix_bits < 1u || prefix_bits > 8u) {
        return H2_E_INVALID_ARG;
    }
    if (out_cap == 0u) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    DWORD max_prefix = (1u << prefix_bits) - 1u;
    BYTE mask_high = (prefix_bits == 8u) ? 0u : (BYTE)(0xFFu << prefix_bits);
    BYTE high_bits = (BYTE)(prefix_high & mask_high);

    if (value < max_prefix) {
        out[0] = (BYTE)(high_bits | (BYTE)value);
        return 1;
    }

    DWORD pos = 0u;
    out[pos++] = (BYTE)(high_bits | (BYTE)max_prefix);
    value -= max_prefix;

    while (value >= 128u) {
        if (pos >= out_cap) {
            return H2_E_BUFFER_TOO_SMALL;
        }
        out[pos++] = (BYTE)((value & 0x7Fu) | 0x80u);
        value >>= 7;
    }
    if (pos >= out_cap) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    out[pos++] = (BYTE)value;
    return (LONG)pos;
}

WASM_EXPORT LONG HpackDecodeInt(
    const BYTE *buf,
    DWORD len,
    BYTE prefix_bits,
    DWORD *out_value
) {
    if (!buf || !out_value || prefix_bits < 1u || prefix_bits > 8u) {
        return H2_E_INVALID_ARG;
    }
    if (len == 0u) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    DWORD max_prefix = (1u << prefix_bits) - 1u;
    DWORD value = (DWORD)(buf[0] & (BYTE)max_prefix);
    if (value < max_prefix) {
        *out_value = value;
        return 1;
    }

    DWORD pos = 1u;
    DWORD shift = 0u;
    for (;;) {
        if (pos >= len) {
            return H2_E_BUFFER_TOO_SMALL;
        }
        BYTE b = buf[pos++];
        DWORD add_bits = (DWORD)(b & 0x7Fu);
        /* Guard against 32-bit overflow before shifting and adding. */
        if (shift >= 28u && add_bits > (0xFFFFFFFFu >> shift)) {
            return H2_E_OVERFLOW;
        }
        DWORD add = add_bits << shift;
        if (add > (0xFFFFFFFFu - value)) {
            return H2_E_OVERFLOW;
        }
        value += add;
        if ((b & 0x80u) == 0u) {
            break;
        }
        if (shift >= 28u) {
            return H2_E_OVERFLOW;
        }
        shift += 7u;
    }
    *out_value = value;
    return (LONG)pos;
}

/* ---- HPACK Static Table: 61 entries (RFC 7541 Appendix A) ---- */

typedef struct HpackStaticEntry {
    const char *name;
    const char *value;
} HpackStaticEntry;

static const HpackStaticEntry g_hpack_static_table[H2_HPACK_STATIC_COUNT] = {
    { ":authority",                  "" },              /*  1 */
    { ":method",                     "GET" },           /*  2 */
    { ":method",                     "POST" },          /*  3 */
    { ":path",                       "/" },             /*  4 */
    { ":path",                       "/index.html" },   /*  5 */
    { ":scheme",                     "http" },          /*  6 */
    { ":scheme",                     "https" },         /*  7 */
    { ":status",                     "200" },           /*  8 */
    { ":status",                     "204" },           /*  9 */
    { ":status",                     "206" },           /* 10 */
    { ":status",                     "304" },           /* 11 */
    { ":status",                     "400" },           /* 12 */
    { ":status",                     "404" },           /* 13 */
    { ":status",                     "500" },           /* 14 */
    { "accept-charset",              "" },              /* 15 */
    { "accept-encoding",             "gzip, deflate" }, /* 16 */
    { "accept-language",             "" },              /* 17 */
    { "accept-ranges",               "" },              /* 18 */
    { "accept",                      "" },              /* 19 */
    { "access-control-allow-origin", "" },              /* 20 */
    { "age",                         "" },              /* 21 */
    { "allow",                       "" },              /* 22 */
    { "authorization",               "" },              /* 23 */
    { "cache-control",               "" },              /* 24 */
    { "content-disposition",         "" },              /* 25 */
    { "content-encoding",            "" },              /* 26 */
    { "content-language",            "" },              /* 27 */
    { "content-length",              "" },              /* 28 */
    { "content-location",            "" },              /* 29 */
    { "content-range",               "" },              /* 30 */
    { "content-type",                "" },              /* 31 */
    { "cookie",                      "" },              /* 32 */
    { "date",                        "" },              /* 33 */
    { "etag",                        "" },              /* 34 */
    { "expect",                      "" },              /* 35 */
    { "expires",                     "" },              /* 36 */
    { "from",                        "" },              /* 37 */
    { "host",                        "" },              /* 38 */
    { "if-match",                    "" },              /* 39 */
    { "if-modified-since",           "" },              /* 40 */
    { "if-none-match",               "" },              /* 41 */
    { "if-range",                    "" },              /* 42 */
    { "if-unmodified-since",         "" },              /* 43 */
    { "last-modified",               "" },              /* 44 */
    { "link",                        "" },              /* 45 */
    { "location",                    "" },              /* 46 */
    { "max-forwards",                "" },              /* 47 */
    { "proxy-authenticate",          "" },              /* 48 */
    { "proxy-authorization",         "" },              /* 49 */
    { "range",                       "" },              /* 50 */
    { "referer",                     "" },              /* 51 */
    { "refresh",                     "" },              /* 52 */
    { "retry-after",                 "" },              /* 53 */
    { "server",                      "" },              /* 54 */
    { "set-cookie",                  "" },              /* 55 */
    { "strict-transport-security",   "" },              /* 56 */
    { "transfer-encoding",           "" },              /* 57 */
    { "user-agent",                  "" },              /* 58 */
    { "vary",                        "" },              /* 59 */
    { "via",                         "" },              /* 60 */
    { "www-authenticate",            "" }               /* 61 */
};

WASM_EXPORT DWORD HpackStaticTableCount(void) {
    return H2_HPACK_STATIC_COUNT;
}

WASM_EXPORT LONG HpackStaticGetName(DWORD index, BYTE *out, DWORD out_cap) {
    if (index < 1u || index > H2_HPACK_STATIC_COUNT) {
        return H2_E_NOT_FOUND;
    }
    const char *name = g_hpack_static_table[index - 1u].name;
    DWORD len = h2_strlen(name);
    if (!out) {
        return (LONG)len;
    }
    if (out_cap < len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    h2_memcpy(out, name, len);
    return (LONG)len;
}

WASM_EXPORT LONG HpackStaticGetValue(DWORD index, BYTE *out, DWORD out_cap) {
    if (index < 1u || index > H2_HPACK_STATIC_COUNT) {
        return H2_E_NOT_FOUND;
    }
    const char *val = g_hpack_static_table[index - 1u].value;
    DWORD len = h2_strlen(val);
    if (!out) {
        return (LONG)len;
    }
    if (out_cap < len) {
        return H2_E_BUFFER_TOO_SMALL;
    }
    if (len > 0u) {
        h2_memcpy(out, val, len);
    }
    return (LONG)len;
}

WASM_EXPORT DWORD HpackStaticFindName(const BYTE *name, DWORD name_len) {
    if (!name || name_len == 0u) {
        return 0u;
    }
    for (DWORD i = 0u; i < H2_HPACK_STATIC_COUNT; i++) {
        const char *en = g_hpack_static_table[i].name;
        DWORD elen = h2_strlen(en);
        if (elen == name_len && h2_memeq(name, (const BYTE *)en, elen)) {
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT DWORD HpackStaticFindNameValue(
    const BYTE *name,
    DWORD name_len,
    const BYTE *value,
    DWORD value_len
) {
    if (!name || name_len == 0u) {
        return 0u;
    }
    if (value_len > 0u && !value) {
        return 0u;
    }
    for (DWORD i = 0u; i < H2_HPACK_STATIC_COUNT; i++) {
        const char *en = g_hpack_static_table[i].name;
        DWORD elen = h2_strlen(en);
        if (elen != name_len || !h2_memeq(name, (const BYTE *)en, elen)) {
            continue;
        }
        const char *ev = g_hpack_static_table[i].value;
        DWORD vlen = h2_strlen(ev);
        if (vlen == value_len && (vlen == 0u || h2_memeq(value, (const BYTE *)ev, vlen))) {
            return i + 1u;
        }
    }
    return 0u;
}

/*
 * Combined lookup: returns 1-based index if name matches.
 * If out_exact is non-null, writes 1 if both name and value match, else 0.
 */
WASM_EXPORT DWORD HpackStaticLookup(
    const BYTE *name,
    DWORD name_len,
    const BYTE *value,
    DWORD value_len,
    DWORD *out_exact
) {
    DWORD exact = HpackStaticFindNameValue(name, name_len, value, value_len);
    if (exact != 0u) {
        if (out_exact) {
            *out_exact = 1u;
        }
        return exact;
    }
    DWORD name_only = HpackStaticFindName(name, name_len);
    if (out_exact) {
        *out_exact = 0u;
    }
    return name_only;
}

/* ---- Connection & Stream State Machine + Flow Control (RFC 9113 Sections 5.1, 6.9) ---- */

typedef struct H2Stream {
    DWORD id;
    BYTE  state;
    BYTE  in_use;
    BYTE  _pad[2];
    LONG  send_window;
    LONG  recv_window;
} H2Stream;

typedef struct H2Conn {
    BYTE     in_use;
    BYTE     is_server;
    BYTE     _pad[2];
    LONG     conn_send_window;
    LONG     conn_recv_window;
    DWORD    local_initial_window;
    DWORD    remote_initial_window;
    DWORD    max_frame_size;
    DWORD    max_concurrent_streams;
    DWORD    last_stream_id;
    H2Stream streams[H2_MAX_STREAMS_PER_CONN];
} H2Conn;

static H2Conn g_conns[H2_MAX_CONNS];

INTERNAL H2Conn *get_conn(DWORD handle) {
    if (handle < 1u || handle > H2_MAX_CONNS) {
        return NULL;
    }
    H2Conn *c = &g_conns[handle - 1u];
    return c->in_use ? c : NULL;
}

INTERNAL H2Stream *find_stream(H2Conn *c, DWORD stream_id) {
    for (DWORD i = 0u; i < H2_MAX_STREAMS_PER_CONN; i++) {
        if (c->streams[i].in_use && c->streams[i].id == stream_id) {
            return &c->streams[i];
        }
    }
    return NULL;
}

INTERNAL DWORD count_active_streams(const H2Conn *c) {
    DWORD n = 0u;
    for (DWORD i = 0u; i < H2_MAX_STREAMS_PER_CONN; i++) {
        if (c->streams[i].in_use &&
            (c->streams[i].state == H2_STATE_OPEN ||
             c->streams[i].state == H2_STATE_HALF_CLOSED_LOCAL ||
             c->streams[i].state == H2_STATE_HALF_CLOSED_REMOTE)) {
            n++;
        }
    }
    return n;
}

INTERNAL H2Stream *ensure_stream(H2Conn *c, DWORD stream_id) {
    H2Stream *s = find_stream(c, stream_id);
    if (s) {
        return s;
    }
    for (DWORD i = 0u; i < H2_MAX_STREAMS_PER_CONN; i++) {
        if (!c->streams[i].in_use) {
            s = &c->streams[i];
            s->id = stream_id;
            s->state = H2_STATE_IDLE;
            s->in_use = 1u;
            s->_pad[0] = 0u;
            s->_pad[1] = 0u;
            s->send_window = (LONG)c->remote_initial_window;
            s->recv_window = (LONG)c->local_initial_window;
            return s;
        }
    }
    return NULL;
}

WASM_EXPORT DWORD H2ConnCreate(BYTE is_server) {
    for (DWORD i = 0u; i < H2_MAX_CONNS; i++) {
        if (!g_conns[i].in_use) {
            H2Conn *c = &g_conns[i];
            h2_memset(c, 0u, (DWORD)sizeof(*c));
            c->in_use = 1u;
            c->is_server = is_server ? 1u : 0u;
            c->conn_send_window = (LONG)H2_DEFAULT_INITIAL_WINDOW;
            c->conn_recv_window = (LONG)H2_DEFAULT_INITIAL_WINDOW;
            c->local_initial_window = H2_DEFAULT_INITIAL_WINDOW;
            c->remote_initial_window = H2_DEFAULT_INITIAL_WINDOW;
            c->max_frame_size = H2_DEFAULT_MAX_FRAME_SIZE;
            c->max_concurrent_streams = H2_MAX_STREAMS_PER_CONN;
            c->last_stream_id = 0u;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT LONG H2ConnDestroy(DWORD handle) {
    H2Conn *c = get_conn(handle);
    if (!c) {
        return H2_E_INVALID_ARG;
    }
    h2_memset(c, 0u, (DWORD)sizeof(*c));
    return H2_OK;
}

WASM_EXPORT LONG H2StreamGetState(DWORD handle, DWORD stream_id) {
    H2Conn *c = get_conn(handle);
    if (!c || stream_id == 0u || stream_id > H2_MAX_STREAM_ID) {
        return H2_E_INVALID_ARG;
    }
    H2Stream *s = find_stream(c, stream_id);
    if (!s) {
        return (LONG)H2_STATE_IDLE;
    }
    return (LONG)s->state;
}

WASM_EXPORT LONG H2ConnActiveStreams(DWORD handle) {
    H2Conn *c = get_conn(handle);
    if (!c) {
        return H2_E_INVALID_ARG;
    }
    return (LONG)count_active_streams(c);
}

WASM_EXPORT LONG H2StreamOnHeaders(
    DWORD handle,
    DWORD stream_id,
    BYTE dir,
    BYTE end_stream
) {
    H2Conn *c = get_conn(handle);
    if (!c || stream_id == 0u || stream_id > H2_MAX_STREAM_ID) {
        return H2_E_INVALID_ARG;
    }
    if (dir != H2_DIR_SEND && dir != H2_DIR_RECV) {
        return H2_E_INVALID_ARG;
    }
    H2Stream *s = find_stream(c, stream_id);
    if (!s) {
        if (count_active_streams(c) >= c->max_concurrent_streams) {
            return H2_E_NO_CAPACITY;
        }
        s = ensure_stream(c, stream_id);
        if (!s) {
            return H2_E_NO_CAPACITY;
        }
    }

    switch (s->state) {
    case H2_STATE_IDLE:
        if (stream_id > c->last_stream_id) {
            c->last_stream_id = stream_id;
        }
        if (end_stream) {
            s->state = (dir == H2_DIR_SEND) ? H2_STATE_HALF_CLOSED_LOCAL : H2_STATE_HALF_CLOSED_REMOTE;
        } else {
            s->state = H2_STATE_OPEN;
        }
        break;
    case H2_STATE_RESERVED_LOCAL:
        if (dir != H2_DIR_SEND) {
            return H2_E_STATE;
        }
        s->state = end_stream ? H2_STATE_CLOSED : H2_STATE_HALF_CLOSED_REMOTE;
        break;
    case H2_STATE_RESERVED_REMOTE:
        if (dir != H2_DIR_RECV) {
            return H2_E_STATE;
        }
        s->state = end_stream ? H2_STATE_CLOSED : H2_STATE_HALF_CLOSED_LOCAL;
        break;
    case H2_STATE_OPEN:
        if (end_stream) {
            s->state = (dir == H2_DIR_SEND) ? H2_STATE_HALF_CLOSED_LOCAL : H2_STATE_HALF_CLOSED_REMOTE;
        }
        break;
    case H2_STATE_HALF_CLOSED_LOCAL:
        if (dir == H2_DIR_SEND) {
            return H2_E_STREAM_CLOSED;
        }
        if (end_stream) {
            s->state = H2_STATE_CLOSED;
        }
        break;
    case H2_STATE_HALF_CLOSED_REMOTE:
        if (dir == H2_DIR_RECV) {
            return H2_E_STREAM_CLOSED;
        }
        if (end_stream) {
            s->state = H2_STATE_CLOSED;
        }
        break;
    case H2_STATE_CLOSED:
    default:
        return H2_E_STREAM_CLOSED;
    }
    return (LONG)s->state;
}

WASM_EXPORT LONG H2StreamOnData(
    DWORD handle,
    DWORD stream_id,
    BYTE dir,
    DWORD data_len,
    BYTE end_stream
) {
    H2Conn *c = get_conn(handle);
    if (!c || stream_id == 0u || stream_id > H2_MAX_STREAM_ID) {
        return H2_E_INVALID_ARG;
    }
    if (dir != H2_DIR_SEND && dir != H2_DIR_RECV) {
        return H2_E_INVALID_ARG;
    }
    H2Stream *s = find_stream(c, stream_id);
    if (!s) {
        return H2_E_STATE;
    }
    if (data_len > H2_MAX_WINDOW_SIZE) {
        return H2_E_FLOW_CONTROL;
    }

    if (dir == H2_DIR_SEND) {
        if (s->state != H2_STATE_OPEN && s->state != H2_STATE_HALF_CLOSED_REMOTE) {
            return H2_E_STREAM_CLOSED;
        }
        if (data_len > 0u) {
            if ((int64_t)c->conn_send_window - (int64_t)data_len < 0) {
                return H2_E_FLOW_CONTROL;
            }
            if ((int64_t)s->send_window - (int64_t)data_len < 0) {
                return H2_E_FLOW_CONTROL;
            }
            c->conn_send_window -= (LONG)data_len;
            s->send_window -= (LONG)data_len;
        }
        if (end_stream) {
            s->state = (s->state == H2_STATE_OPEN) ? H2_STATE_HALF_CLOSED_LOCAL : H2_STATE_CLOSED;
        }
    } else {
        if (s->state != H2_STATE_OPEN && s->state != H2_STATE_HALF_CLOSED_LOCAL) {
            return H2_E_STREAM_CLOSED;
        }
        if (data_len > 0u) {
            if ((int64_t)c->conn_recv_window - (int64_t)data_len < 0) {
                return H2_E_FLOW_CONTROL;
            }
            if ((int64_t)s->recv_window - (int64_t)data_len < 0) {
                return H2_E_FLOW_CONTROL;
            }
            c->conn_recv_window -= (LONG)data_len;
            s->recv_window -= (LONG)data_len;
        }
        if (end_stream) {
            s->state = (s->state == H2_STATE_OPEN) ? H2_STATE_HALF_CLOSED_REMOTE : H2_STATE_CLOSED;
        }
    }
    return (LONG)s->state;
}

WASM_EXPORT LONG H2StreamOnRstStream(DWORD handle, DWORD stream_id) {
    H2Conn *c = get_conn(handle);
    if (!c || stream_id == 0u || stream_id > H2_MAX_STREAM_ID) {
        return H2_E_INVALID_ARG;
    }
    H2Stream *s = find_stream(c, stream_id);
    if (!s || s->state == H2_STATE_IDLE) {
        return H2_E_PROTOCOL;
    }
    s->state = H2_STATE_CLOSED;
    return (LONG)s->state;
}

WASM_EXPORT LONG H2ConnGetWindow(DWORD handle, DWORD stream_id, BYTE dir) {
    H2Conn *c = get_conn(handle);
    if (!c || (dir != H2_DIR_SEND && dir != H2_DIR_RECV)) {
        return H2_E_INVALID_ARG;
    }
    if (stream_id == 0u) {
        return (dir == H2_DIR_SEND) ? c->conn_send_window : c->conn_recv_window;
    }
    H2Stream *s = find_stream(c, stream_id);
    if (!s) {
        return H2_E_NOT_FOUND;
    }
    return (dir == H2_DIR_SEND) ? s->send_window : s->recv_window;
}

WASM_EXPORT LONG H2ConnWindowUpdate(
    DWORD handle,
    DWORD stream_id,
    BYTE dir,
    DWORD increment
) {
    H2Conn *c = get_conn(handle);
    if (!c || (dir != H2_DIR_SEND && dir != H2_DIR_RECV)) {
        return H2_E_INVALID_ARG;
    }
    if (increment == 0u || increment > H2_MAX_WINDOW_SIZE) {
        return H2_E_PROTOCOL;
    }
    if (stream_id == 0u) {
        int64_t next = (int64_t)((dir == H2_DIR_SEND) ? c->conn_send_window : c->conn_recv_window)
                       + (int64_t)increment;
        if (next > (int64_t)H2_MAX_WINDOW_SIZE) {
            return H2_E_FLOW_CONTROL;
        }
        if (dir == H2_DIR_SEND) {
            c->conn_send_window = (LONG)next;
        } else {
            c->conn_recv_window = (LONG)next;
        }
        return (LONG)next;
    }
    H2Stream *s = find_stream(c, stream_id);
    if (!s) {
        return H2_E_NOT_FOUND;
    }
    int64_t next = (int64_t)((dir == H2_DIR_SEND) ? s->send_window : s->recv_window)
                   + (int64_t)increment;
    if (next > (int64_t)H2_MAX_WINDOW_SIZE) {
        return H2_E_FLOW_CONTROL;
    }
    if (dir == H2_DIR_SEND) {
        s->send_window = (LONG)next;
    } else {
        s->recv_window = (LONG)next;
    }
    return (LONG)next;
}

/*
 * Apply remote SETTINGS_INITIAL_WINDOW_SIZE per RFC 9113 Section 6.9.2:
 * adjust send_window of every active (open or half-closed remote) stream
 * by (new_size - old_size). Windows may become negative; overflow above
 * 2^31-1 returns H2_E_FLOW_CONTROL without mutating state.
 */
WASM_EXPORT LONG H2ConnApplyInitialWindowSize(DWORD handle, DWORD new_size) {
    H2Conn *c = get_conn(handle);
    if (!c) {
        return H2_E_INVALID_ARG;
    }
    if (new_size > H2_MAX_WINDOW_SIZE) {
        return H2_E_FLOW_CONTROL;
    }
    int64_t delta = (int64_t)new_size - (int64_t)c->remote_initial_window;
    for (DWORD i = 0u; i < H2_MAX_STREAMS_PER_CONN; i++) {
        H2Stream *s = &c->streams[i];
        if (!s->in_use) {
            continue;
        }
        if (s->state == H2_STATE_OPEN || s->state == H2_STATE_HALF_CLOSED_REMOTE) {
            int64_t next = (int64_t)s->send_window + delta;
            if (next > (int64_t)H2_MAX_WINDOW_SIZE) {
                return H2_E_FLOW_CONTROL;
            }
        }
    }
    for (DWORD i = 0u; i < H2_MAX_STREAMS_PER_CONN; i++) {
        H2Stream *s = &c->streams[i];
        if (!s->in_use) {
            continue;
        }
        if (s->state == H2_STATE_OPEN || s->state == H2_STATE_HALF_CLOSED_REMOTE) {
            s->send_window = (LONG)((int64_t)s->send_window + delta);
        }
    }
    c->remote_initial_window = new_size;
    return H2_OK;
}
