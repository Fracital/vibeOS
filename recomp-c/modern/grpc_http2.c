/*
 * Modern HTTP/2 (RFC 9113) frame codec and gRPC length-prefixed message
 * framing ported to standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - RFC 9113 (HTTP/2):
 *       Section 3.4:   Connection Preface ("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")
 *       Section 4.1:   Frame Format (9-byte header, big-endian)
 *       Section 6.4:   RST_STREAM (4-byte error code)
 *       Section 6.5:   SETTINGS (6-byte identifier/value pairs, ACK flag)
 *       Section 6.7:   PING (8-byte opaque data, ACK flag)
 *       Section 6.8:   GOAWAY (last-stream-id, error-code, debug data)
 *       Section 6.9:   WINDOW_UPDATE (31-bit window-size-increment, non-zero)
 *       Section 7:     Error Codes (NO_ERROR=0 .. HTTP_1_1_REQUIRED=13)
 *   - gRPC over HTTP/2 wire protocol:
 *       Length-Prefixed-Message: 1-byte Compressed-Flag (0/1) + 4-byte BE length
 *       Status codes: OK=0 .. UNAUTHENTICATED=16
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (uint8_t / uint32_t only).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Module ABI & static scratch buffers ---- */

#define GRPC_H2_ABI_VERSION        0x00010000u
#define GRPC_H2_SCRATCH_SIZE       8192u
#define GRPC_H2_FRAME_BUF_SIZE     8192u

static uint8_t g_scratch[GRPC_H2_SCRATCH_SIZE];
static uint8_t g_frame_buf[GRPC_H2_FRAME_BUF_SIZE];

/* ---- Return / error codes ---- */

#define H2_OK                   0
#define H2_ERR_INVALID         -1
#define H2_ERR_BUFFER_SMALL    -2
#define H2_ERR_TRUNCATED       -3
#define H2_ERR_BAD_PREFACE     -4
#define H2_ERR_BAD_TYPE        -5
#define H2_ERR_BAD_LENGTH      -6
#define H2_ERR_BAD_STREAM_ID   -7
#define H2_ERR_BAD_FLAGS       -8
#define H2_ERR_FRAME_SIZE      -9
#define H2_ERR_BAD_SETTING     -10
#define H2_ERR_FLOW_CONTROL    -11
#define H2_ERR_COMPRESSED      -12
#define H2_ERR_OVERFLOW        -13

/* ---- RFC 9113 wire constants ---- */

#define H2_PREFACE_LEN              24u
#define H2_FRAME_HEADER_LEN          9u
#define H2_DEFAULT_MAX_FRAME_SIZE   16384u
#define H2_MAX_FRAME_SIZE_LIMIT     16777215u /* 2^24 - 1 */
#define H2_STREAM_ID_MASK           0x7FFFFFFFu
#define H2_RESERVED_BIT_MASK        0x80000000u
#define H2_SETTING_PAIR_LEN          6u
#define H2_RST_STREAM_LEN            4u
#define H2_PING_LEN                  8u
#define H2_GOAWAY_FIXED_LEN          8u
#define H2_WINDOW_UPDATE_LEN         4u
#define H2_MAX_WINDOW_SIZE          0x7FFFFFFFu

/* Frame types (RFC 9113 Section 6) */
#define H2_FRAME_DATA                0x0u
#define H2_FRAME_HEADERS             0x1u
#define H2_FRAME_PRIORITY            0x2u
#define H2_FRAME_RST_STREAM          0x3u
#define H2_FRAME_SETTINGS            0x4u
#define H2_FRAME_PUSH_PROMISE        0x5u
#define H2_FRAME_PING                0x6u
#define H2_FRAME_GOAWAY              0x7u
#define H2_FRAME_WINDOW_UPDATE       0x8u
#define H2_FRAME_CONTINUATION        0x9u

/* Frame flags (RFC 9113 Section 6) */
#define H2_FLAG_ACK                  0x01u
#define H2_FLAG_END_STREAM           0x01u
#define H2_FLAG_END_HEADERS          0x04u
#define H2_FLAG_PADDED               0x08u
#define H2_FLAG_PRIORITY             0x20u

/* SETTINGS identifiers (RFC 9113 Section 6.5.2) */
#define H2_SETTINGS_HEADER_TABLE_SIZE       0x1u
#define H2_SETTINGS_ENABLE_PUSH             0x2u
#define H2_SETTINGS_MAX_CONCURRENT_STREAMS  0x3u
#define H2_SETTINGS_INITIAL_WINDOW_SIZE     0x4u
#define H2_SETTINGS_MAX_FRAME_SIZE          0x5u
#define H2_SETTINGS_MAX_HEADER_LIST_SIZE    0x6u
#define H2_SETTINGS_COUNT                   6u

/* HTTP/2 error codes (RFC 9113 Section 7) */
#define H2_ERR_CODE_NO_ERROR                0x0u
#define H2_ERR_CODE_PROTOCOL_ERROR          0x1u
#define H2_ERR_CODE_INTERNAL_ERROR          0x2u
#define H2_ERR_CODE_FLOW_CONTROL_ERROR      0x3u
#define H2_ERR_CODE_SETTINGS_TIMEOUT        0x4u
#define H2_ERR_CODE_STREAM_CLOSED           0x5u
#define H2_ERR_CODE_FRAME_SIZE_ERROR        0x6u
#define H2_ERR_CODE_REFUSED_STREAM          0x7u
#define H2_ERR_CODE_CANCEL                  0x8u
#define H2_ERR_CODE_COMPRESSION_ERROR       0x9u
#define H2_ERR_CODE_CONNECT_ERROR           0xAu
#define H2_ERR_CODE_ENHANCE_YOUR_CALM       0xBu
#define H2_ERR_CODE_INADEQUATE_SECURITY     0xCu
#define H2_ERR_CODE_HTTP_1_1_REQUIRED       0xDu

/* ---- gRPC wire constants ---- */

#define GRPC_FRAME_HEADER_LEN               5u

#define GRPC_STATUS_OK                      0u
#define GRPC_STATUS_CANCELLED               1u
#define GRPC_STATUS_UNKNOWN                 2u
#define GRPC_STATUS_INVALID_ARGUMENT        3u
#define GRPC_STATUS_DEADLINE_EXCEEDED       4u
#define GRPC_STATUS_NOT_FOUND               5u
#define GRPC_STATUS_ALREADY_EXISTS          6u
#define GRPC_STATUS_PERMISSION_DENIED       7u
#define GRPC_STATUS_RESOURCE_EXHAUSTED      8u
#define GRPC_STATUS_FAILED_PRECONDITION     9u
#define GRPC_STATUS_ABORTED                 10u
#define GRPC_STATUS_OUT_OF_RANGE            11u
#define GRPC_STATUS_UNIMPLEMENTED           12u
#define GRPC_STATUS_INTERNAL                13u
#define GRPC_STATUS_UNAVAILABLE             14u
#define GRPC_STATUS_DATA_LOSS               15u
#define GRPC_STATUS_UNAUTHENTICATED         16u
#define GRPC_STATUS_MAX                     16u

/* gRPC status classification values */
#define GRPC_CLASS_INVALID                 -1
#define GRPC_CLASS_OK                       0
#define GRPC_CLASS_CLIENT_ERROR             1
#define GRPC_CLASS_SERVER_ERROR             2
#define GRPC_CLASS_CANCELLED                3

/* Exact 24-byte RFC 9113 connection preface: "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n" */
static const uint8_t g_h2_preface[H2_PREFACE_LEN] = {
    0x50u, 0x52u, 0x49u, 0x20u, 0x2Au, 0x20u, 0x48u, 0x54u,
    0x54u, 0x50u, 0x2Fu, 0x32u, 0x2Eu, 0x30u, 0x0Du, 0x0Au,
    0x0Du, 0x0Au, 0x53u, 0x4Du, 0x0Du, 0x0Au, 0x0Du, 0x0Au
};

/* ---- Internal freestanding byte helpers (no libc imports) ---- */

INTERNAL void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (!dst || !src) {
        return;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL uint32_t str_len_internal(const char *s) {
    uint32_t n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL int32_t copy_cstr(const char *src, uint8_t *out, uint32_t out_cap) {
    uint32_t len;
    uint32_t i;
    if (!src || !out) {
        return H2_ERR_INVALID;
    }
    len = str_len_internal(src);
    if (out_cap < len + 1u) {
        return H2_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < len; i++) {
        out[i] = (uint8_t)src[i];
    }
    out[len] = 0u;
    return (int32_t)len;
}

INTERNAL void write_be16(uint8_t *out, uint32_t val) {
    out[0] = (uint8_t)((val >> 8) & 0xFFu);
    out[1] = (uint8_t)(val & 0xFFu);
}

INTERNAL void write_be24(uint8_t *out, uint32_t val) {
    out[0] = (uint8_t)((val >> 16) & 0xFFu);
    out[1] = (uint8_t)((val >> 8) & 0xFFu);
    out[2] = (uint8_t)(val & 0xFFu);
}

INTERNAL void write_be32(uint8_t *out, uint32_t val) {
    out[0] = (uint8_t)((val >> 24) & 0xFFu);
    out[1] = (uint8_t)((val >> 16) & 0xFFu);
    out[2] = (uint8_t)((val >> 8) & 0xFFu);
    out[3] = (uint8_t)(val & 0xFFu);
}

INTERNAL uint32_t read_be16(const uint8_t *in) {
    return ((uint32_t)in[0] << 8) | (uint32_t)in[1];
}

INTERNAL uint32_t read_be24(const uint8_t *in) {
    return ((uint32_t)in[0] << 16) | ((uint32_t)in[1] << 8) | (uint32_t)in[2];
}

INTERNAL uint32_t read_be32(const uint8_t *in) {
    return ((uint32_t)in[0] << 24) |
           ((uint32_t)in[1] << 16) |
           ((uint32_t)in[2] << 8) |
           (uint32_t)in[3];
}

/* ---- Module ABI & scratch buffer exports ---- */

WASM_EXPORT uint32_t grpc_h2_abi_version(void) {
    return GRPC_H2_ABI_VERSION;
}

WASM_EXPORT uint32_t grpc_h2_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t grpc_h2_scratch_size(void) {
    return GRPC_H2_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t grpc_h2_frame_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_frame_buf;
}

WASM_EXPORT uint32_t grpc_h2_frame_buf_size(void) {
    return GRPC_H2_FRAME_BUF_SIZE;
}

/* ---- HTTP/2 connection preface (RFC 9113 Section 3.4) ---- */

WASM_EXPORT uint32_t h2_preface_len(void) {
    return H2_PREFACE_LEN;
}

WASM_EXPORT int32_t h2_preface_write(uint8_t *out, uint32_t out_cap) {
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (out_cap < H2_PREFACE_LEN) {
        return H2_ERR_BUFFER_SMALL;
    }
    copy_bytes(out, g_h2_preface, H2_PREFACE_LEN);
    return (int32_t)H2_PREFACE_LEN;
}

/*
 * Returns:
 *   1 if len >= 24 and first 24 bytes match the HTTP/2 connection preface.
 *   0 if len < 24 and all provided bytes match the preface prefix.
 *   H2_ERR_BAD_PREFACE if any byte mismatches.
 *   H2_ERR_INVALID if buf is NULL and len > 0.
 */
WASM_EXPORT int32_t h2_preface_validate(const uint8_t *buf, uint32_t len) {
    uint32_t check_len;
    uint32_t i;
    if (len == 0u) {
        return 0;
    }
    if (!buf) {
        return H2_ERR_INVALID;
    }
    check_len = len < H2_PREFACE_LEN ? len : H2_PREFACE_LEN;
    for (i = 0u; i < check_len; i++) {
        if (buf[i] != g_h2_preface[i]) {
            return H2_ERR_BAD_PREFACE;
        }
    }
    return len >= H2_PREFACE_LEN ? 1 : 0;
}

WASM_EXPORT int32_t h2_preface_validate_exact(const uint8_t *buf, uint32_t len) {
    if (!buf) {
        return H2_ERR_INVALID;
    }
    if (len < H2_PREFACE_LEN) {
        return H2_ERR_TRUNCATED;
    }
    if (len > H2_PREFACE_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    return h2_preface_validate(buf, len) == 1 ? H2_OK : H2_ERR_BAD_PREFACE;
}

/* ---- HTTP/2 9-byte frame header (RFC 9113 Section 4.1) ---- */

WASM_EXPORT int32_t h2_frame_header_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t length,
    uint8_t type,
    uint8_t flags,
    uint32_t stream_id
) {
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (out_cap < H2_FRAME_HEADER_LEN) {
        return H2_ERR_BUFFER_SMALL;
    }
    if (length > H2_MAX_FRAME_SIZE_LIMIT) {
        return H2_ERR_FRAME_SIZE;
    }
    write_be24(out, length);
    out[3] = type;
    out[4] = flags;
    write_be32(out + 5, stream_id & H2_STREAM_ID_MASK);
    return (int32_t)H2_FRAME_HEADER_LEN;
}

WASM_EXPORT int32_t h2_frame_header_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint32_t *out_length,
    uint8_t *out_type,
    uint8_t *out_flags,
    uint32_t *out_stream_id,
    uint8_t *out_reserved
) {
    uint32_t raw_sid;
    if (!in) {
        return H2_ERR_INVALID;
    }
    if (in_len < H2_FRAME_HEADER_LEN) {
        return H2_ERR_TRUNCATED;
    }
    raw_sid = read_be32(in + 5);
    if (out_length) {
        *out_length = read_be24(in);
    }
    if (out_type) {
        *out_type = in[3];
    }
    if (out_flags) {
        *out_flags = in[4];
    }
    if (out_stream_id) {
        *out_stream_id = raw_sid & H2_STREAM_ID_MASK;
    }
    if (out_reserved) {
        *out_reserved = (raw_sid & H2_RESERVED_BIT_MASK) ? 1u : 0u;
    }
    return (int32_t)H2_FRAME_HEADER_LEN;
}

WASM_EXPORT int32_t h2_frame_total_size(const uint8_t *in, uint32_t in_len) {
    uint32_t payload_len;
    if (!in) {
        return H2_ERR_INVALID;
    }
    if (in_len < H2_FRAME_HEADER_LEN) {
        return H2_ERR_TRUNCATED;
    }
    payload_len = read_be24(in);
    return (int32_t)(H2_FRAME_HEADER_LEN + payload_len);
}

WASM_EXPORT uint32_t h2_frame_type_is_known(uint8_t type) {
    return type <= H2_FRAME_CONTINUATION ? 1u : 0u;
}

WASM_EXPORT int32_t h2_frame_type_name_copy(uint8_t type, uint8_t *out, uint32_t out_cap) {
    switch (type) {
        case H2_FRAME_DATA:          return copy_cstr("DATA", out, out_cap);
        case H2_FRAME_HEADERS:       return copy_cstr("HEADERS", out, out_cap);
        case H2_FRAME_PRIORITY:      return copy_cstr("PRIORITY", out, out_cap);
        case H2_FRAME_RST_STREAM:    return copy_cstr("RST_STREAM", out, out_cap);
        case H2_FRAME_SETTINGS:      return copy_cstr("SETTINGS", out, out_cap);
        case H2_FRAME_PUSH_PROMISE:  return copy_cstr("PUSH_PROMISE", out, out_cap);
        case H2_FRAME_PING:          return copy_cstr("PING", out, out_cap);
        case H2_FRAME_GOAWAY:        return copy_cstr("GOAWAY", out, out_cap);
        case H2_FRAME_WINDOW_UPDATE: return copy_cstr("WINDOW_UPDATE", out, out_cap);
        case H2_FRAME_CONTINUATION:  return copy_cstr("CONTINUATION", out, out_cap);
        default:                     return H2_ERR_BAD_TYPE;
    }
}

WASM_EXPORT int32_t h2_error_code_name_copy(uint32_t code, uint8_t *out, uint32_t out_cap) {
    switch (code) {
        case H2_ERR_CODE_NO_ERROR:            return copy_cstr("NO_ERROR", out, out_cap);
        case H2_ERR_CODE_PROTOCOL_ERROR:      return copy_cstr("PROTOCOL_ERROR", out, out_cap);
        case H2_ERR_CODE_INTERNAL_ERROR:      return copy_cstr("INTERNAL_ERROR", out, out_cap);
        case H2_ERR_CODE_FLOW_CONTROL_ERROR:  return copy_cstr("FLOW_CONTROL_ERROR", out, out_cap);
        case H2_ERR_CODE_SETTINGS_TIMEOUT:    return copy_cstr("SETTINGS_TIMEOUT", out, out_cap);
        case H2_ERR_CODE_STREAM_CLOSED:       return copy_cstr("STREAM_CLOSED", out, out_cap);
        case H2_ERR_CODE_FRAME_SIZE_ERROR:    return copy_cstr("FRAME_SIZE_ERROR", out, out_cap);
        case H2_ERR_CODE_REFUSED_STREAM:      return copy_cstr("REFUSED_STREAM", out, out_cap);
        case H2_ERR_CODE_CANCEL:              return copy_cstr("CANCEL", out, out_cap);
        case H2_ERR_CODE_COMPRESSION_ERROR:   return copy_cstr("COMPRESSION_ERROR", out, out_cap);
        case H2_ERR_CODE_CONNECT_ERROR:       return copy_cstr("CONNECT_ERROR", out, out_cap);
        case H2_ERR_CODE_ENHANCE_YOUR_CALM:   return copy_cstr("ENHANCE_YOUR_CALM", out, out_cap);
        case H2_ERR_CODE_INADEQUATE_SECURITY: return copy_cstr("INADEQUATE_SECURITY", out, out_cap);
        case H2_ERR_CODE_HTTP_1_1_REQUIRED:   return copy_cstr("HTTP_1_1_REQUIRED", out, out_cap);
        default:                              return H2_ERR_INVALID;
    }
}

WASM_EXPORT int32_t h2_frame_header_validate(
    uint32_t length,
    uint8_t type,
    uint8_t flags,
    uint32_t stream_id,
    uint32_t max_frame_size
) {
    uint32_t sid = stream_id & H2_STREAM_ID_MASK;
    uint32_t eff_max = max_frame_size == 0u ? H2_DEFAULT_MAX_FRAME_SIZE : max_frame_size;

    if (eff_max < H2_DEFAULT_MAX_FRAME_SIZE || eff_max > H2_MAX_FRAME_SIZE_LIMIT) {
        return H2_ERR_FRAME_SIZE;
    }
    if (length > eff_max) {
        return H2_ERR_FRAME_SIZE;
    }
    if (!h2_frame_type_is_known(type)) {
        /* RFC 9113 permits extension frame types; header itself is valid if length fits. */
        return H2_OK;
    }

    switch (type) {
        case H2_FRAME_DATA:
        case H2_FRAME_HEADERS:
        case H2_FRAME_PUSH_PROMISE:
        case H2_FRAME_CONTINUATION:
            if (sid == 0u) {
                return H2_ERR_BAD_STREAM_ID;
            }
            break;
        case H2_FRAME_PRIORITY:
            if (sid == 0u) {
                return H2_ERR_BAD_STREAM_ID;
            }
            if (length != 5u) {
                return H2_ERR_BAD_LENGTH;
            }
            break;
        case H2_FRAME_RST_STREAM:
            if (sid == 0u) {
                return H2_ERR_BAD_STREAM_ID;
            }
            if (length != H2_RST_STREAM_LEN) {
                return H2_ERR_BAD_LENGTH;
            }
            break;
        case H2_FRAME_SETTINGS:
            if (sid != 0u) {
                return H2_ERR_BAD_STREAM_ID;
            }
            if (flags & H2_FLAG_ACK) {
                if (length != 0u) {
                    return H2_ERR_BAD_LENGTH;
                }
            } else if ((length % H2_SETTING_PAIR_LEN) != 0u) {
                return H2_ERR_BAD_LENGTH;
            }
            break;
        case H2_FRAME_PING:
            if (sid != 0u) {
                return H2_ERR_BAD_STREAM_ID;
            }
            if (length != H2_PING_LEN) {
                return H2_ERR_BAD_LENGTH;
            }
            break;
        case H2_FRAME_GOAWAY:
            if (sid != 0u) {
                return H2_ERR_BAD_STREAM_ID;
            }
            if (length < H2_GOAWAY_FIXED_LEN) {
                return H2_ERR_BAD_LENGTH;
            }
            break;
        case H2_FRAME_WINDOW_UPDATE:
            if (length != H2_WINDOW_UPDATE_LEN) {
                return H2_ERR_BAD_LENGTH;
            }
            break;
        default:
            break;
    }

    return H2_OK;
}

/* ---- SETTINGS frame (RFC 9113 Section 6.5) ---- */

WASM_EXPORT int32_t h2_settings_default_value(uint32_t id, uint32_t *out_value) {
    if (!out_value) {
        return H2_ERR_INVALID;
    }
    switch (id) {
        case H2_SETTINGS_HEADER_TABLE_SIZE:
            *out_value = 4096u;
            return H2_OK;
        case H2_SETTINGS_ENABLE_PUSH:
            *out_value = 1u;
            return H2_OK;
        case H2_SETTINGS_MAX_CONCURRENT_STREAMS:
            *out_value = 0xFFFFFFFFu; /* unlimited by default */
            return H2_OK;
        case H2_SETTINGS_INITIAL_WINDOW_SIZE:
            *out_value = 65535u;
            return H2_OK;
        case H2_SETTINGS_MAX_FRAME_SIZE:
            *out_value = H2_DEFAULT_MAX_FRAME_SIZE;
            return H2_OK;
        case H2_SETTINGS_MAX_HEADER_LIST_SIZE:
            *out_value = 0xFFFFFFFFu; /* unlimited by default */
            return H2_OK;
        default:
            return H2_ERR_BAD_SETTING;
    }
}

WASM_EXPORT int32_t h2_settings_validate_param(uint32_t id, uint32_t value) {
    if (id > 0xFFFFu) {
        return H2_ERR_BAD_SETTING;
    }
    switch (id) {
        case H2_SETTINGS_ENABLE_PUSH:
            if (value > 1u) {
                return H2_ERR_BAD_SETTING;
            }
            break;
        case H2_SETTINGS_INITIAL_WINDOW_SIZE:
            if (value > H2_MAX_WINDOW_SIZE) {
                return H2_ERR_FLOW_CONTROL;
            }
            break;
        case H2_SETTINGS_MAX_FRAME_SIZE:
            if (value < H2_DEFAULT_MAX_FRAME_SIZE || value > H2_MAX_FRAME_SIZE_LIMIT) {
                return H2_ERR_FRAME_SIZE;
            }
            break;
        default:
            /* Unknown or unconstrained settings identifiers are permitted (RFC 9113 6.5.2). */
            break;
    }
    return H2_OK;
}

WASM_EXPORT int32_t h2_settings_encode_param(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t id,
    uint32_t value
) {
    int32_t rc;
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (out_cap < H2_SETTING_PAIR_LEN) {
        return H2_ERR_BUFFER_SMALL;
    }
    rc = h2_settings_validate_param(id, value);
    if (rc != H2_OK) {
        return rc;
    }
    write_be16(out, id);
    write_be32(out + 2, value);
    return (int32_t)H2_SETTING_PAIR_LEN;
}

WASM_EXPORT int32_t h2_settings_encode_header(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t num_params,
    uint8_t ack
) {
    uint32_t payload_len;
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (ack) {
        if (num_params != 0u) {
            return H2_ERR_BAD_LENGTH;
        }
        return h2_frame_header_encode(out, out_cap, 0u, H2_FRAME_SETTINGS, H2_FLAG_ACK, 0u);
    }
    if (num_params > (H2_MAX_FRAME_SIZE_LIMIT / H2_SETTING_PAIR_LEN)) {
        return H2_ERR_OVERFLOW;
    }
    payload_len = num_params * H2_SETTING_PAIR_LEN;
    return h2_frame_header_encode(out, out_cap, payload_len, H2_FRAME_SETTINGS, 0u, 0u);
}

WASM_EXPORT int32_t h2_settings_encode_frame(
    uint8_t *out,
    uint32_t out_cap,
    const uint32_t *ids,
    const uint32_t *values,
    uint32_t num_params,
    uint8_t ack
) {
    uint32_t total_len;
    uint32_t i;
    int32_t rc;
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (ack) {
        if (num_params != 0u) {
            return H2_ERR_BAD_LENGTH;
        }
        return h2_frame_header_encode(out, out_cap, 0u, H2_FRAME_SETTINGS, H2_FLAG_ACK, 0u);
    }
    if (num_params > 0u && (!ids || !values)) {
        return H2_ERR_INVALID;
    }
    if (num_params > (H2_MAX_FRAME_SIZE_LIMIT / H2_SETTING_PAIR_LEN)) {
        return H2_ERR_OVERFLOW;
    }
    total_len = H2_FRAME_HEADER_LEN + (num_params * H2_SETTING_PAIR_LEN);
    if (out_cap < total_len) {
        return H2_ERR_BUFFER_SMALL;
    }
    rc = h2_frame_header_encode(
        out,
        out_cap,
        num_params * H2_SETTING_PAIR_LEN,
        H2_FRAME_SETTINGS,
        0u,
        0u
    );
    if (rc < 0) {
        return rc;
    }
    for (i = 0u; i < num_params; i++) {
        rc = h2_settings_encode_param(
            out + H2_FRAME_HEADER_LEN + (i * H2_SETTING_PAIR_LEN),
            H2_SETTING_PAIR_LEN,
            ids[i],
            values[i]
        );
        if (rc < 0) {
            return rc;
        }
    }
    return (int32_t)total_len;
}

WASM_EXPORT int32_t h2_settings_param_count(uint32_t payload_len, uint8_t flags) {
    if (flags & H2_FLAG_ACK) {
        if (payload_len != 0u) {
            return H2_ERR_BAD_LENGTH;
        }
        return 0;
    }
    if ((payload_len % H2_SETTING_PAIR_LEN) != 0u) {
        return H2_ERR_BAD_LENGTH;
    }
    return (int32_t)(payload_len / H2_SETTING_PAIR_LEN);
}

WASM_EXPORT int32_t h2_settings_read_param(
    const uint8_t *payload,
    uint32_t payload_len,
    uint32_t index,
    uint32_t *out_id,
    uint32_t *out_value
) {
    uint32_t offset;
    if (!payload && payload_len > 0u) {
        return H2_ERR_INVALID;
    }
    if ((payload_len % H2_SETTING_PAIR_LEN) != 0u) {
        return H2_ERR_BAD_LENGTH;
    }
    if (index >= (payload_len / H2_SETTING_PAIR_LEN)) {
        return H2_ERR_TRUNCATED;
    }
    offset = index * H2_SETTING_PAIR_LEN;
    if (out_id) {
        *out_id = read_be16(payload + offset);
    }
    if (out_value) {
        *out_value = read_be32(payload + offset + 2u);
    }
    return H2_OK;
}

WASM_EXPORT int32_t h2_settings_validate(
    const uint8_t *payload,
    uint32_t payload_len,
    uint8_t flags,
    uint32_t stream_id
) {
    uint32_t count;
    uint32_t i;
    uint32_t id = 0u;
    uint32_t value = 0u;
    int32_t rc;

    if ((stream_id & H2_STREAM_ID_MASK) != 0u) {
        return H2_ERR_BAD_STREAM_ID;
    }
    rc = h2_settings_param_count(payload_len, flags);
    if (rc < 0) {
        return rc;
    }
    count = (uint32_t)rc;
    if (count > 0u && !payload) {
        return H2_ERR_INVALID;
    }
    for (i = 0u; i < count; i++) {
        rc = h2_settings_read_param(payload, payload_len, i, &id, &value);
        if (rc != H2_OK) {
            return rc;
        }
        rc = h2_settings_validate_param(id, value);
        if (rc != H2_OK) {
            return rc;
        }
    }
    return (int32_t)count;
}

/*
 * Applies validated SETTINGS payload onto a 6-element uint32_t array indexed
 * by (setting_id - 1) for IDs 1..6. Unknown IDs are ignored per RFC 9113.
 */
WASM_EXPORT int32_t h2_settings_apply(
    const uint8_t *payload,
    uint32_t payload_len,
    uint8_t flags,
    uint32_t *state_6
) {
    uint32_t count;
    uint32_t i;
    uint32_t id = 0u;
    uint32_t value = 0u;
    int32_t rc;

    if (!state_6) {
        return H2_ERR_INVALID;
    }
    rc = h2_settings_validate(payload, payload_len, flags, 0u);
    if (rc < 0) {
        return rc;
    }
    count = (uint32_t)rc;
    for (i = 0u; i < count; i++) {
        rc = h2_settings_read_param(payload, payload_len, i, &id, &value);
        if (rc != H2_OK) {
            return rc;
        }
        if (id >= 1u && id <= H2_SETTINGS_COUNT) {
            state_6[id - 1u] = value;
        }
    }
    return (int32_t)count;
}

/* ---- RST_STREAM frame (RFC 9113 Section 6.4) ---- */

WASM_EXPORT int32_t h2_rst_stream_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t stream_id,
    uint32_t error_code
) {
    uint32_t sid = stream_id & H2_STREAM_ID_MASK;
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (sid == 0u) {
        return H2_ERR_BAD_STREAM_ID;
    }
    if (out_cap < H2_FRAME_HEADER_LEN + H2_RST_STREAM_LEN) {
        return H2_ERR_BUFFER_SMALL;
    }
    h2_frame_header_encode(out, out_cap, H2_RST_STREAM_LEN, H2_FRAME_RST_STREAM, 0u, sid);
    write_be32(out + H2_FRAME_HEADER_LEN, error_code);
    return (int32_t)(H2_FRAME_HEADER_LEN + H2_RST_STREAM_LEN);
}

WASM_EXPORT int32_t h2_rst_stream_decode_payload(
    const uint8_t *payload,
    uint32_t payload_len,
    uint32_t *out_error_code
) {
    if (!payload) {
        return H2_ERR_INVALID;
    }
    if (payload_len != H2_RST_STREAM_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    if (out_error_code) {
        *out_error_code = read_be32(payload);
    }
    return H2_OK;
}

WASM_EXPORT int32_t h2_rst_stream_decode(
    const uint8_t *frame,
    uint32_t frame_len,
    uint32_t *out_stream_id,
    uint32_t *out_error_code
) {
    uint32_t length = 0u;
    uint8_t type = 0u;
    uint8_t flags = 0u;
    uint32_t sid = 0u;
    int32_t rc;
    if (!frame) {
        return H2_ERR_INVALID;
    }
    if (frame_len < H2_FRAME_HEADER_LEN) {
        return H2_ERR_TRUNCATED;
    }
    rc = h2_frame_header_decode(frame, frame_len, &length, &type, &flags, &sid, NULL);
    if (rc < 0) {
        return rc;
    }
    if (type != H2_FRAME_RST_STREAM) {
        return H2_ERR_BAD_TYPE;
    }
    if (sid == 0u) {
        return H2_ERR_BAD_STREAM_ID;
    }
    if (length != H2_RST_STREAM_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    if (frame_len < H2_FRAME_HEADER_LEN + H2_RST_STREAM_LEN) {
        return H2_ERR_TRUNCATED;
    }
    if (out_stream_id) {
        *out_stream_id = sid;
    }
    return h2_rst_stream_decode_payload(frame + H2_FRAME_HEADER_LEN, length, out_error_code);
}

/* ---- PING frame (RFC 9113 Section 6.7) ---- */

WASM_EXPORT int32_t h2_ping_encode(
    uint8_t *out,
    uint32_t out_cap,
    const uint8_t *opaque_8,
    uint8_t ack
) {
    uint8_t flags = ack ? H2_FLAG_ACK : 0u;
    if (!out || !opaque_8) {
        return H2_ERR_INVALID;
    }
    if (out_cap < H2_FRAME_HEADER_LEN + H2_PING_LEN) {
        return H2_ERR_BUFFER_SMALL;
    }
    h2_frame_header_encode(out, out_cap, H2_PING_LEN, H2_FRAME_PING, flags, 0u);
    copy_bytes(out + H2_FRAME_HEADER_LEN, opaque_8, H2_PING_LEN);
    return (int32_t)(H2_FRAME_HEADER_LEN + H2_PING_LEN);
}

WASM_EXPORT int32_t h2_ping_decode_payload(
    const uint8_t *payload,
    uint32_t payload_len,
    uint8_t *out_opaque_8
) {
    if (!payload) {
        return H2_ERR_INVALID;
    }
    if (payload_len != H2_PING_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    if (out_opaque_8) {
        copy_bytes(out_opaque_8, payload, H2_PING_LEN);
    }
    return H2_OK;
}

WASM_EXPORT int32_t h2_ping_decode(
    const uint8_t *frame,
    uint32_t frame_len,
    uint8_t *out_ack,
    uint8_t *out_opaque_8
) {
    uint32_t length = 0u;
    uint8_t type = 0u;
    uint8_t flags = 0u;
    uint32_t sid = 0u;
    int32_t rc;
    if (!frame) {
        return H2_ERR_INVALID;
    }
    if (frame_len < H2_FRAME_HEADER_LEN) {
        return H2_ERR_TRUNCATED;
    }
    rc = h2_frame_header_decode(frame, frame_len, &length, &type, &flags, &sid, NULL);
    if (rc < 0) {
        return rc;
    }
    if (type != H2_FRAME_PING) {
        return H2_ERR_BAD_TYPE;
    }
    if (sid != 0u) {
        return H2_ERR_BAD_STREAM_ID;
    }
    if (length != H2_PING_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    if (frame_len < H2_FRAME_HEADER_LEN + H2_PING_LEN) {
        return H2_ERR_TRUNCATED;
    }
    if (out_ack) {
        *out_ack = (flags & H2_FLAG_ACK) ? 1u : 0u;
    }
    return h2_ping_decode_payload(frame + H2_FRAME_HEADER_LEN, length, out_opaque_8);
}

/* ---- GOAWAY frame (RFC 9113 Section 6.8) ---- */

WASM_EXPORT int32_t h2_goaway_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t last_stream_id,
    uint32_t error_code,
    const uint8_t *debug_data,
    uint32_t debug_len
) {
    uint32_t payload_len;
    uint32_t total_len;
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (debug_len > 0u && !debug_data) {
        return H2_ERR_INVALID;
    }
    if (debug_len > (H2_MAX_FRAME_SIZE_LIMIT - H2_GOAWAY_FIXED_LEN)) {
        return H2_ERR_FRAME_SIZE;
    }
    payload_len = H2_GOAWAY_FIXED_LEN + debug_len;
    total_len = H2_FRAME_HEADER_LEN + payload_len;
    if (out_cap < total_len) {
        return H2_ERR_BUFFER_SMALL;
    }
    h2_frame_header_encode(out, out_cap, payload_len, H2_FRAME_GOAWAY, 0u, 0u);
    write_be32(out + H2_FRAME_HEADER_LEN, last_stream_id & H2_STREAM_ID_MASK);
    write_be32(out + H2_FRAME_HEADER_LEN + 4u, error_code);
    if (debug_len > 0u) {
        copy_bytes(out + H2_FRAME_HEADER_LEN + H2_GOAWAY_FIXED_LEN, debug_data, debug_len);
    }
    return (int32_t)total_len;
}

WASM_EXPORT int32_t h2_goaway_decode_payload(
    const uint8_t *payload,
    uint32_t payload_len,
    uint32_t *out_last_stream_id,
    uint32_t *out_error_code,
    uint32_t *out_debug_offset,
    uint32_t *out_debug_len,
    uint8_t *out_reserved
) {
    uint32_t raw_last;
    if (!payload) {
        return H2_ERR_INVALID;
    }
    if (payload_len < H2_GOAWAY_FIXED_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    raw_last = read_be32(payload);
    if (out_last_stream_id) {
        *out_last_stream_id = raw_last & H2_STREAM_ID_MASK;
    }
    if (out_reserved) {
        *out_reserved = (raw_last & H2_RESERVED_BIT_MASK) ? 1u : 0u;
    }
    if (out_error_code) {
        *out_error_code = read_be32(payload + 4u);
    }
    if (out_debug_offset) {
        *out_debug_offset = H2_GOAWAY_FIXED_LEN;
    }
    if (out_debug_len) {
        *out_debug_len = payload_len - H2_GOAWAY_FIXED_LEN;
    }
    return H2_OK;
}

WASM_EXPORT int32_t h2_goaway_decode(
    const uint8_t *frame,
    uint32_t frame_len,
    uint32_t *out_last_stream_id,
    uint32_t *out_error_code,
    uint32_t *out_debug_offset,
    uint32_t *out_debug_len,
    uint8_t *out_reserved
) {
    uint32_t length = 0u;
    uint8_t type = 0u;
    uint8_t flags = 0u;
    uint32_t sid = 0u;
    uint32_t rel_off = 0u;
    int32_t rc;
    if (!frame) {
        return H2_ERR_INVALID;
    }
    if (frame_len < H2_FRAME_HEADER_LEN) {
        return H2_ERR_TRUNCATED;
    }
    rc = h2_frame_header_decode(frame, frame_len, &length, &type, &flags, &sid, NULL);
    if (rc < 0) {
        return rc;
    }
    if (type != H2_FRAME_GOAWAY) {
        return H2_ERR_BAD_TYPE;
    }
    if (sid != 0u) {
        return H2_ERR_BAD_STREAM_ID;
    }
    if (length < H2_GOAWAY_FIXED_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    if (frame_len < H2_FRAME_HEADER_LEN + length) {
        return H2_ERR_TRUNCATED;
    }
    rc = h2_goaway_decode_payload(
        frame + H2_FRAME_HEADER_LEN,
        length,
        out_last_stream_id,
        out_error_code,
        &rel_off,
        out_debug_len,
        out_reserved
    );
    if (rc != H2_OK) {
        return rc;
    }
    if (out_debug_offset) {
        *out_debug_offset = H2_FRAME_HEADER_LEN + rel_off;
    }
    return (int32_t)(H2_FRAME_HEADER_LEN + length);
}

/* ---- WINDOW_UPDATE frame (RFC 9113 Section 6.9) ---- */

WASM_EXPORT int32_t h2_window_update_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint32_t stream_id,
    uint32_t increment
) {
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (increment == 0u || increment > H2_MAX_WINDOW_SIZE) {
        return H2_ERR_FLOW_CONTROL;
    }
    if (out_cap < H2_FRAME_HEADER_LEN + H2_WINDOW_UPDATE_LEN) {
        return H2_ERR_BUFFER_SMALL;
    }
    h2_frame_header_encode(
        out,
        out_cap,
        H2_WINDOW_UPDATE_LEN,
        H2_FRAME_WINDOW_UPDATE,
        0u,
        stream_id & H2_STREAM_ID_MASK
    );
    write_be32(out + H2_FRAME_HEADER_LEN, increment & H2_STREAM_ID_MASK);
    return (int32_t)(H2_FRAME_HEADER_LEN + H2_WINDOW_UPDATE_LEN);
}

WASM_EXPORT int32_t h2_window_update_decode_payload(
    const uint8_t *payload,
    uint32_t payload_len,
    uint32_t *out_increment,
    uint8_t *out_reserved
) {
    uint32_t raw_inc;
    uint32_t inc;
    if (!payload) {
        return H2_ERR_INVALID;
    }
    if (payload_len != H2_WINDOW_UPDATE_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    raw_inc = read_be32(payload);
    inc = raw_inc & H2_STREAM_ID_MASK;
    if (inc == 0u) {
        return H2_ERR_FLOW_CONTROL;
    }
    if (out_increment) {
        *out_increment = inc;
    }
    if (out_reserved) {
        *out_reserved = (raw_inc & H2_RESERVED_BIT_MASK) ? 1u : 0u;
    }
    return H2_OK;
}

WASM_EXPORT int32_t h2_window_update_decode(
    const uint8_t *frame,
    uint32_t frame_len,
    uint32_t *out_stream_id,
    uint32_t *out_increment,
    uint8_t *out_reserved
) {
    uint32_t length = 0u;
    uint8_t type = 0u;
    uint8_t flags = 0u;
    uint32_t sid = 0u;
    int32_t rc;
    if (!frame) {
        return H2_ERR_INVALID;
    }
    if (frame_len < H2_FRAME_HEADER_LEN) {
        return H2_ERR_TRUNCATED;
    }
    rc = h2_frame_header_decode(frame, frame_len, &length, &type, &flags, &sid, NULL);
    if (rc < 0) {
        return rc;
    }
    if (type != H2_FRAME_WINDOW_UPDATE) {
        return H2_ERR_BAD_TYPE;
    }
    if (length != H2_WINDOW_UPDATE_LEN) {
        return H2_ERR_BAD_LENGTH;
    }
    if (frame_len < H2_FRAME_HEADER_LEN + H2_WINDOW_UPDATE_LEN) {
        return H2_ERR_TRUNCATED;
    }
    if (out_stream_id) {
        *out_stream_id = sid;
    }
    return h2_window_update_decode_payload(
        frame + H2_FRAME_HEADER_LEN,
        length,
        out_increment,
        out_reserved
    );
}

/* ---- gRPC 5-byte length-prefixed message framing ---- */

WASM_EXPORT int32_t grpc_frame_header_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint8_t compressed,
    uint32_t msg_len
) {
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (compressed > 1u) {
        return H2_ERR_COMPRESSED;
    }
    if (out_cap < GRPC_FRAME_HEADER_LEN) {
        return H2_ERR_BUFFER_SMALL;
    }
    out[0] = compressed;
    write_be32(out + 1u, msg_len);
    return (int32_t)GRPC_FRAME_HEADER_LEN;
}

WASM_EXPORT int32_t grpc_frame_header_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint8_t *out_compressed,
    uint32_t *out_msg_len
) {
    uint8_t comp;
    if (!in) {
        return H2_ERR_INVALID;
    }
    if (in_len < GRPC_FRAME_HEADER_LEN) {
        return H2_ERR_TRUNCATED;
    }
    comp = in[0];
    if (comp > 1u) {
        return H2_ERR_COMPRESSED;
    }
    if (out_compressed) {
        *out_compressed = comp;
    }
    if (out_msg_len) {
        *out_msg_len = read_be32(in + 1u);
    }
    return (int32_t)GRPC_FRAME_HEADER_LEN;
}

WASM_EXPORT int32_t grpc_frame_total_size(const uint8_t *in, uint32_t in_len) {
    uint8_t comp = 0u;
    uint32_t msg_len = 0u;
    int32_t rc = grpc_frame_header_decode(in, in_len, &comp, &msg_len);
    if (rc < 0) {
        return rc;
    }
    if (msg_len > (0x7FFFFFFFu - GRPC_FRAME_HEADER_LEN)) {
        return H2_ERR_OVERFLOW;
    }
    return (int32_t)(GRPC_FRAME_HEADER_LEN + msg_len);
}

WASM_EXPORT int32_t grpc_frame_encode(
    uint8_t *out,
    uint32_t out_cap,
    uint8_t compressed,
    const uint8_t *msg,
    uint32_t msg_len
) {
    uint32_t total_len;
    int32_t rc;
    if (!out) {
        return H2_ERR_INVALID;
    }
    if (msg_len > 0u && !msg) {
        return H2_ERR_INVALID;
    }
    if (msg_len > (0x7FFFFFFFu - GRPC_FRAME_HEADER_LEN)) {
        return H2_ERR_OVERFLOW;
    }
    total_len = GRPC_FRAME_HEADER_LEN + msg_len;
    if (out_cap < total_len) {
        return H2_ERR_BUFFER_SMALL;
    }
    rc = grpc_frame_header_encode(out, out_cap, compressed, msg_len);
    if (rc < 0) {
        return rc;
    }
    if (msg_len > 0u) {
        copy_bytes(out + GRPC_FRAME_HEADER_LEN, msg, msg_len);
    }
    return (int32_t)total_len;
}

WASM_EXPORT int32_t grpc_frame_decode(
    const uint8_t *in,
    uint32_t in_len,
    uint8_t *out_compressed,
    uint32_t *out_msg_offset,
    uint32_t *out_msg_len
) {
    uint8_t comp = 0u;
    uint32_t msg_len = 0u;
    uint32_t total_len;
    int32_t rc = grpc_frame_header_decode(in, in_len, &comp, &msg_len);
    if (rc < 0) {
        return rc;
    }
    if (msg_len > (0x7FFFFFFFu - GRPC_FRAME_HEADER_LEN)) {
        return H2_ERR_OVERFLOW;
    }
    total_len = GRPC_FRAME_HEADER_LEN + msg_len;
    if (in_len < total_len) {
        return H2_ERR_TRUNCATED;
    }
    if (out_compressed) {
        *out_compressed = comp;
    }
    if (out_msg_offset) {
        *out_msg_offset = GRPC_FRAME_HEADER_LEN;
    }
    if (out_msg_len) {
        *out_msg_len = msg_len;
    }
    return (int32_t)total_len;
}

/* ---- gRPC status code classifier (OK=0 .. UNAUTHENTICATED=16) ---- */

WASM_EXPORT uint32_t grpc_status_is_valid(uint32_t code) {
    return code <= GRPC_STATUS_MAX ? 1u : 0u;
}

WASM_EXPORT uint32_t grpc_status_is_ok(uint32_t code) {
    return code == GRPC_STATUS_OK ? 1u : 0u;
}

WASM_EXPORT uint32_t grpc_status_is_retryable(uint32_t code) {
    return (code == GRPC_STATUS_RESOURCE_EXHAUSTED ||
            code == GRPC_STATUS_ABORTED ||
            code == GRPC_STATUS_UNAVAILABLE) ? 1u : 0u;
}

WASM_EXPORT uint32_t grpc_status_is_client_error(uint32_t code) {
    switch (code) {
        case GRPC_STATUS_INVALID_ARGUMENT:
        case GRPC_STATUS_NOT_FOUND:
        case GRPC_STATUS_ALREADY_EXISTS:
        case GRPC_STATUS_PERMISSION_DENIED:
        case GRPC_STATUS_FAILED_PRECONDITION:
        case GRPC_STATUS_OUT_OF_RANGE:
        case GRPC_STATUS_UNIMPLEMENTED:
        case GRPC_STATUS_UNAUTHENTICATED:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t grpc_status_is_server_error(uint32_t code) {
    switch (code) {
        case GRPC_STATUS_UNKNOWN:
        case GRPC_STATUS_DEADLINE_EXCEEDED:
        case GRPC_STATUS_RESOURCE_EXHAUSTED:
        case GRPC_STATUS_ABORTED:
        case GRPC_STATUS_INTERNAL:
        case GRPC_STATUS_UNAVAILABLE:
        case GRPC_STATUS_DATA_LOSS:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT int32_t grpc_status_class(uint32_t code) {
    if (code == GRPC_STATUS_OK) {
        return GRPC_CLASS_OK;
    }
    if (code == GRPC_STATUS_CANCELLED) {
        return GRPC_CLASS_CANCELLED;
    }
    if (grpc_status_is_client_error(code)) {
        return GRPC_CLASS_CLIENT_ERROR;
    }
    if (grpc_status_is_server_error(code)) {
        return GRPC_CLASS_SERVER_ERROR;
    }
    return GRPC_CLASS_INVALID;
}

WASM_EXPORT int32_t grpc_status_to_http_status(uint32_t code) {
    switch (code) {
        case GRPC_STATUS_OK:                  return 200;
        case GRPC_STATUS_CANCELLED:           return 499;
        case GRPC_STATUS_UNKNOWN:             return 500;
        case GRPC_STATUS_INVALID_ARGUMENT:    return 400;
        case GRPC_STATUS_DEADLINE_EXCEEDED:   return 504;
        case GRPC_STATUS_NOT_FOUND:           return 404;
        case GRPC_STATUS_ALREADY_EXISTS:      return 409;
        case GRPC_STATUS_PERMISSION_DENIED:   return 403;
        case GRPC_STATUS_RESOURCE_EXHAUSTED:  return 429;
        case GRPC_STATUS_FAILED_PRECONDITION: return 400;
        case GRPC_STATUS_ABORTED:             return 409;
        case GRPC_STATUS_OUT_OF_RANGE:        return 400;
        case GRPC_STATUS_UNIMPLEMENTED:       return 501;
        case GRPC_STATUS_INTERNAL:            return 500;
        case GRPC_STATUS_UNAVAILABLE:         return 503;
        case GRPC_STATUS_DATA_LOSS:           return 500;
        case GRPC_STATUS_UNAUTHENTICATED:     return 401;
        default:                              return -1;
    }
}

WASM_EXPORT int32_t grpc_status_name_copy(uint32_t code, uint8_t *out, uint32_t out_cap) {
    switch (code) {
        case GRPC_STATUS_OK:                  return copy_cstr("OK", out, out_cap);
        case GRPC_STATUS_CANCELLED:           return copy_cstr("CANCELLED", out, out_cap);
        case GRPC_STATUS_UNKNOWN:             return copy_cstr("UNKNOWN", out, out_cap);
        case GRPC_STATUS_INVALID_ARGUMENT:    return copy_cstr("INVALID_ARGUMENT", out, out_cap);
        case GRPC_STATUS_DEADLINE_EXCEEDED:   return copy_cstr("DEADLINE_EXCEEDED", out, out_cap);
        case GRPC_STATUS_NOT_FOUND:           return copy_cstr("NOT_FOUND", out, out_cap);
        case GRPC_STATUS_ALREADY_EXISTS:      return copy_cstr("ALREADY_EXISTS", out, out_cap);
        case GRPC_STATUS_PERMISSION_DENIED:   return copy_cstr("PERMISSION_DENIED", out, out_cap);
        case GRPC_STATUS_RESOURCE_EXHAUSTED:  return copy_cstr("RESOURCE_EXHAUSTED", out, out_cap);
        case GRPC_STATUS_FAILED_PRECONDITION: return copy_cstr("FAILED_PRECONDITION", out, out_cap);
        case GRPC_STATUS_ABORTED:             return copy_cstr("ABORTED", out, out_cap);
        case GRPC_STATUS_OUT_OF_RANGE:        return copy_cstr("OUT_OF_RANGE", out, out_cap);
        case GRPC_STATUS_UNIMPLEMENTED:       return copy_cstr("UNIMPLEMENTED", out, out_cap);
        case GRPC_STATUS_INTERNAL:            return copy_cstr("INTERNAL", out, out_cap);
        case GRPC_STATUS_UNAVAILABLE:         return copy_cstr("UNAVAILABLE", out, out_cap);
        case GRPC_STATUS_DATA_LOSS:           return copy_cstr("DATA_LOSS", out, out_cap);
        case GRPC_STATUS_UNAUTHENTICATED:     return copy_cstr("UNAUTHENTICATED", out, out_cap);
        default:                              return H2_ERR_INVALID;
    }
}
