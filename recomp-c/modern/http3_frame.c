/*
 * Standalone freestanding wasm32 RFC 9114 HTTP/3 frame, unidirectional stream,
 * error code, and SETTINGS codec.
 *
 * Implements:
 *   - RFC 9000 Section 16 QUIC variable-length integers (1, 2, 4, 8 bytes,
 *     big-endian).
 *   - RFC 9114 Section 7 HTTP/3 frame header encode/decode and full frame
 *     encode/decode with bounds checking.
 *   - RFC 9114 Section 7.2.8 GREASE / reserved frame, setting, and stream
 *     type detection: (id - 0x21) % 0x1F == 0.
 *   - RFC 9114 Section 7.2.4 SETTINGS payload encoder and walker with
 *     HTTP/2-reserved ID rejection (0x02..0x05), duplicate ID rejection,
 *     and GREASE tolerance.
 *   - RFC 9114 Section 6.2 unidirectional stream type classifier.
 *   - RFC 9114 Section 8.1 HTTP/3 error code classifier (0x0100..0x0110).
 *   - HTTP/3 stream frame walker (counts frames, checks bounds, ignores
 *     GREASE, optional control-stream rule validation).
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - No 64-bit div/mod/mul libcalls emitted.
 *   - Exported scalar params use uint8_t/uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define H3_MODULE_VERSION              0x00091140u /* RFC 9114 */

/* ---- Error / status codes ---- */

#define H3_OK                          0
#define H3_ERR_NULL                    (-1)
#define H3_ERR_TRUNCATED               (-2)
#define H3_ERR_OVERFLOW                (-3)
#define H3_ERR_BOUNDS                  (-4)
#define H3_ERR_RESERVED_ID             (-5)
#define H3_ERR_DUPLICATE_SETTING       (-6)
#define H3_ERR_UNEXPECTED_FRAME        (-7)
#define H3_ERR_MISSING_SETTINGS        (-8)
#define H3_ERR_TOO_MANY_ITEMS          (-9)
#define H3_ERR_INVALID_TYPE            (-10)
#define H3_ERR_BUFFER_FULL             (-11)

/* ---- QUIC varint limits (RFC 9000 Section 16) ---- */

#define H3_VARINT_MAX_1BYTE            0x3Fu
#define H3_VARINT_MAX_2BYTE            0x3FFFu
#define H3_VARINT_MAX_4BYTE            0x3FFFFFFFu
#define H3_VARINT_MAX_8BYTE_HI         0x3FFFFFFFu
#define H3_VARINT_MAX_8BYTE_LO         0xFFFFFFFFu

/* ---- HTTP/3 frame types (RFC 9114 Section 7.2) ---- */

#define H3_FRAME_DATA                  0x00u
#define H3_FRAME_HEADERS               0x01u
#define H3_FRAME_RESERVED_H2_PRIORITY  0x02u
#define H3_FRAME_CANCEL_PUSH           0x03u
#define H3_FRAME_SETTINGS              0x04u
#define H3_FRAME_PUSH_PROMISE          0x05u
#define H3_FRAME_RESERVED_H2_PING      0x06u
#define H3_FRAME_GOAWAY                0x07u
#define H3_FRAME_RESERVED_H2_WINUPD    0x08u
#define H3_FRAME_RESERVED_H2_CONT      0x09u
#define H3_FRAME_MAX_PUSH_ID           0x0Du

/* ---- HTTP/3 SETTINGS identifiers (RFC 9114 Section 7.2.4.1 & extensions) ---- */

#define H3_SETTING_QPACK_MAX_TABLE_CAP 0x01u
#define H3_SETTING_RESERVED_H2_02      0x02u
#define H3_SETTING_RESERVED_H2_03      0x03u
#define H3_SETTING_RESERVED_H2_04      0x04u
#define H3_SETTING_RESERVED_H2_05      0x05u
#define H3_SETTING_MAX_FIELD_SECTION   0x06u
#define H3_SETTING_QPACK_BLOCKED       0x07u
#define H3_SETTING_ENABLE_CONNECT      0x08u /* RFC 9220 */
#define H3_SETTING_H3_DATAGRAM         0x33u /* RFC 9297 */

/* Presence bitmask for known SETTINGS */
#define H3_SET_BIT_QPACK_TABLE_CAP     (1u << 0)
#define H3_SET_BIT_MAX_FIELD_SECTION   (1u << 1)
#define H3_SET_BIT_QPACK_BLOCKED       (1u << 2)
#define H3_SET_BIT_ENABLE_CONNECT      (1u << 3)
#define H3_SET_BIT_H3_DATAGRAM         (1u << 4)

/* ---- HTTP/3 unidirectional stream types (RFC 9114 Section 6.2) ---- */

#define H3_STREAM_CONTROL              0x00u
#define H3_STREAM_PUSH                 0x01u
#define H3_STREAM_QPACK_ENCODER        0x02u
#define H3_STREAM_QPACK_DECODER        0x03u

/* Stream classification kinds */
#define H3_STREAM_KIND_CONTROL         1u
#define H3_STREAM_KIND_PUSH            2u
#define H3_STREAM_KIND_QPACK_ENCODER   3u
#define H3_STREAM_KIND_QPACK_DECODER   4u
#define H3_STREAM_KIND_GREASE          5u
#define H3_STREAM_KIND_UNKNOWN         0u

/* ---- HTTP/3 error codes (RFC 9114 Section 8.1) ---- */

#define H3_NO_ERROR                    0x0100u
#define H3_GENERAL_PROTOCOL_ERROR      0x0101u
#define H3_INTERNAL_ERROR              0x0102u
#define H3_STREAM_CREATION_ERROR       0x0103u
#define H3_CLOSED_CRITICAL_STREAM      0x0104u
#define H3_FRAME_UNEXPECTED            0x0105u
#define H3_FRAME_ERROR                 0x0106u
#define H3_EXCESSIVE_LOAD              0x0107u
#define H3_ID_ERROR                    0x0108u
#define H3_SETTINGS_ERROR              0x0109u
#define H3_MISSING_SETTINGS            0x010Au
#define H3_REQUEST_REJECTED            0x010Bu
#define H3_REQUEST_CANCELLED           0x010Cu
#define H3_REQUEST_INCOMPLETE          0x010Du
#define H3_MESSAGE_ERROR               0x010Eu
#define H3_CONNECT_ERROR               0x010Fu
#define H3_VERSION_FALLBACK            0x0110u

/* Error code category classifications */
#define H3_ERRCAT_UNKNOWN              0u
#define H3_ERRCAT_NO_ERROR             1u
#define H3_ERRCAT_PROTOCOL             2u
#define H3_ERRCAT_STREAM               3u
#define H3_ERRCAT_FRAME                4u
#define H3_ERRCAT_SETTINGS             5u
#define H3_ERRCAT_REQUEST              6u
#define H3_ERRCAT_GREASE               7u

/* ---- Static buffer limits ---- */

#define H3_SCRATCH_SIZE                16384u
#define H3_MAX_SETTINGS_ENTRIES        64u
#define H3_MAX_WALK_FRAMES             64u

/* ---- Static state (zero stack pressure) ---- */

static uint8_t  g_scratch[H3_SCRATCH_SIZE];

/* Last decoded varint (64-bit split into lo/hi) */
static uint32_t g_varint_lo;
static uint32_t g_varint_hi;
static uint32_t g_varint_len;

/* Last decoded frame header */
static uint32_t g_frame_type_lo;
static uint32_t g_frame_type_hi;
static uint32_t g_frame_len_lo;
static uint32_t g_frame_len_hi;
static uint32_t g_frame_header_len;
static uint32_t g_frame_payload_offset;
static uint32_t g_frame_total_len;
static uint32_t g_frame_is_grease;
static uint32_t g_frame_is_reserved_h2;

/* SETTINGS encoder state */
static uint32_t g_set_enc_count;
static uint32_t g_set_enc_id_lo[H3_MAX_SETTINGS_ENTRIES];
static uint32_t g_set_enc_id_hi[H3_MAX_SETTINGS_ENTRIES];
static uint32_t g_set_enc_val_lo[H3_MAX_SETTINGS_ENTRIES];
static uint32_t g_set_enc_val_hi[H3_MAX_SETTINGS_ENTRIES];

/* SETTINGS walker state */
static uint32_t g_set_walk_count;
static uint32_t g_set_walk_grease_count;
static uint32_t g_set_walk_present_mask;
static uint32_t g_set_walk_qpack_table_lo;
static uint32_t g_set_walk_qpack_table_hi;
static uint32_t g_set_walk_max_field_lo;
static uint32_t g_set_walk_max_field_hi;
static uint32_t g_set_walk_qpack_blocked_lo;
static uint32_t g_set_walk_qpack_blocked_hi;
static uint32_t g_set_walk_enable_connect_lo;
static uint32_t g_set_walk_enable_connect_hi;
static uint32_t g_set_walk_h3_datagram_lo;
static uint32_t g_set_walk_h3_datagram_hi;
static uint32_t g_set_walk_id_lo[H3_MAX_SETTINGS_ENTRIES];
static uint32_t g_set_walk_id_hi[H3_MAX_SETTINGS_ENTRIES];
static uint32_t g_set_walk_val_lo[H3_MAX_SETTINGS_ENTRIES];
static uint32_t g_set_walk_val_hi[H3_MAX_SETTINGS_ENTRIES];
static uint32_t g_set_walk_last_error;

/* Unidirectional stream decode state */
static uint32_t g_stream_type_lo;
static uint32_t g_stream_type_hi;
static uint32_t g_stream_kind;
static uint32_t g_stream_varint_len;

/* Frame walker state */
static uint32_t g_walk_total_frames;
static uint32_t g_walk_sig_frames;
static uint32_t g_walk_grease_frames;
static uint32_t g_walk_data_frames;
static uint32_t g_walk_headers_frames;
static uint32_t g_walk_settings_frames;
static uint32_t g_walk_goaway_frames;
static uint32_t g_walk_cancel_push_frames;
static uint32_t g_walk_push_promise_frames;
static uint32_t g_walk_max_push_id_frames;
static uint32_t g_walk_unknown_frames;
static uint32_t g_walk_bytes_consumed;
static uint32_t g_walk_last_error;
static uint32_t g_walk_stored_count;
static uint32_t g_walk_f_type_lo[H3_MAX_WALK_FRAMES];
static uint32_t g_walk_f_type_hi[H3_MAX_WALK_FRAMES];
static uint32_t g_walk_f_payload_off[H3_MAX_WALK_FRAMES];
static uint32_t g_walk_f_payload_len[H3_MAX_WALK_FRAMES];
static uint32_t g_walk_f_header_len[H3_MAX_WALK_FRAMES];
static uint32_t g_walk_f_is_grease[H3_MAX_WALK_FRAMES];

/* ---- Volatile byte helpers (prevent clang memcpy/memset lowering) ---- */

INTERNAL void h3_zero_bytes(uint8_t *dst, uint32_t len) {
    volatile uint8_t *p = dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void h3_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *d = dst;
    const volatile uint8_t *s = src;
    uint32_t i;
    if (d == s || len == 0u) {
        return;
    }
    if (d < s) {
        for (i = 0; i < len; i++) {
            d[i] = s[i];
        }
    } else {
        i = len;
        while (i > 0u) {
            i--;
            d[i] = s[i];
        }
    }
}

INTERNAL void h3_zero_u32_array(uint32_t *dst, uint32_t count) {
    volatile uint32_t *p = dst;
    uint32_t i;
    for (i = 0; i < count; i++) {
        p[i] = 0u;
    }
}

/* ---- Internal 64-bit helpers (zero libcalls) ---- */

INTERNAL uint32_t h3_varint_len_internal(uint32_t lo, uint32_t hi) {
    if (hi == 0u) {
        if (lo <= H3_VARINT_MAX_1BYTE) {
            return 1u;
        }
        if (lo <= H3_VARINT_MAX_2BYTE) {
            return 2u;
        }
        if (lo <= H3_VARINT_MAX_4BYTE) {
            return 4u;
        }
        return 8u;
    }
    if (hi <= H3_VARINT_MAX_8BYTE_HI) {
        return 8u;
    }
    return 0u; /* Exceeds 62-bit QUIC varint maximum */
}

/*
 * Check RFC 9114 GREASE / reserved identifier formula:
 *   id = 0x1F * N + 0x21 for integer N >= 0, within 62-bit varint range.
 *
 * Uses modular arithmetic on 32-bit halves so no 64-bit division libcall
 * is emitted:
 *   2^5 = 32 == 1 (mod 31), so 2^32 = (2^5)^6 * 2^2 == 4 (mod 31).
 *   0x21 = 33 == 2 (mod 31).
 *   Therefore id == 2 (mod 31) iff (4 * (hi % 31) + (lo % 31)) % 31 == 2.
 */
INTERNAL uint32_t h3_is_grease_internal(uint32_t lo, uint32_t hi) {
    uint32_t mod_hi;
    uint32_t mod_lo;
    uint32_t mod_val;

    if (hi > H3_VARINT_MAX_8BYTE_HI) {
        return 0u;
    }
    if (hi == 0u && lo < 0x21u) {
        return 0u;
    }
    mod_hi = hi % 31u;
    mod_lo = lo % 31u;
    mod_val = (mod_hi * 4u + mod_lo) % 31u;
    return (mod_val == 2u) ? 1u : 0u;
}

INTERNAL uint32_t h3_is_reserved_h2_frame_internal(uint32_t lo, uint32_t hi) {
    if (hi != 0u) {
        return 0u;
    }
    if (lo == H3_FRAME_RESERVED_H2_PRIORITY ||
        lo == H3_FRAME_RESERVED_H2_PING ||
        lo == H3_FRAME_RESERVED_H2_WINUPD ||
        lo == H3_FRAME_RESERVED_H2_CONT) {
        return 1u;
    }
    return 0u;
}

INTERNAL uint32_t h3_is_reserved_h2_setting_internal(uint32_t lo, uint32_t hi) {
    if (hi != 0u) {
        return 0u;
    }
    if (lo >= H3_SETTING_RESERVED_H2_02 && lo <= H3_SETTING_RESERVED_H2_05) {
        return 1u;
    }
    return 0u;
}

INTERNAL int32_t h3_varint_encode_internal(uint8_t *dst, uint32_t cap,
                                           uint32_t lo, uint32_t hi,
                                           uint32_t min_bytes) {
    uint32_t need;
    uint32_t out_len;

    if (dst == NULL) {
        return H3_ERR_NULL;
    }
    need = h3_varint_len_internal(lo, hi);
    if (need == 0u) {
        return H3_ERR_OVERFLOW;
    }
    out_len = need;
    if (min_bytes > out_len) {
        if (min_bytes == 2u || min_bytes == 4u || min_bytes == 8u) {
            out_len = min_bytes;
        } else {
            return H3_ERR_INVALID_TYPE;
        }
    }
    if (cap < out_len) {
        return H3_ERR_BUFFER_FULL;
    }

    if (out_len == 1u) {
        dst[0] = (uint8_t)(lo & 0x3Fu);
    } else if (out_len == 2u) {
        dst[0] = (uint8_t)(0x40u | ((lo >> 8) & 0x3Fu));
        dst[1] = (uint8_t)(lo & 0xFFu);
    } else if (out_len == 4u) {
        dst[0] = (uint8_t)(0x80u | ((lo >> 24) & 0x3Fu));
        dst[1] = (uint8_t)((lo >> 16) & 0xFFu);
        dst[2] = (uint8_t)((lo >> 8) & 0xFFu);
        dst[3] = (uint8_t)(lo & 0xFFu);
    } else {
        dst[0] = (uint8_t)(0xC0u | ((hi >> 24) & 0x3Fu));
        dst[1] = (uint8_t)((hi >> 16) & 0xFFu);
        dst[2] = (uint8_t)((hi >> 8) & 0xFFu);
        dst[3] = (uint8_t)(hi & 0xFFu);
        dst[4] = (uint8_t)((lo >> 24) & 0xFFu);
        dst[5] = (uint8_t)((lo >> 16) & 0xFFu);
        dst[6] = (uint8_t)((lo >> 8) & 0xFFu);
        dst[7] = (uint8_t)(lo & 0xFFu);
    }
    return (int32_t)out_len;
}

INTERNAL int32_t h3_varint_decode_internal(const uint8_t *src, uint32_t len,
                                           uint32_t *out_lo, uint32_t *out_hi) {
    uint8_t first;
    uint32_t prefix;
    uint32_t vlen;
    uint32_t hi = 0u;
    uint32_t lo = 0u;

    if (src == NULL) {
        return H3_ERR_NULL;
    }
    if (len == 0u) {
        return H3_ERR_TRUNCATED;
    }

    first = src[0];
    prefix = (uint32_t)(first >> 6);
    vlen = 1u << prefix;
    if (len < vlen) {
        return H3_ERR_TRUNCATED;
    }

    if (vlen == 1u) {
        lo = (uint32_t)(first & 0x3Fu);
    } else if (vlen == 2u) {
        lo = ((uint32_t)(first & 0x3Fu) << 8) | (uint32_t)src[1];
    } else if (vlen == 4u) {
        lo = ((uint32_t)(first & 0x3Fu) << 24) |
             ((uint32_t)src[1] << 16) |
             ((uint32_t)src[2] << 8) |
             (uint32_t)src[3];
    } else {
        hi = ((uint32_t)(first & 0x3Fu) << 24) |
             ((uint32_t)src[1] << 16) |
             ((uint32_t)src[2] << 8) |
             (uint32_t)src[3];
        lo = ((uint32_t)src[4] << 24) |
             ((uint32_t)src[5] << 16) |
             ((uint32_t)src[6] << 8) |
             (uint32_t)src[7];
    }

    if (out_lo != NULL) {
        *out_lo = lo;
    }
    if (out_hi != NULL) {
        *out_hi = hi;
    }
    return (int32_t)vlen;
}

INTERNAL uint32_t h3_classify_stream_internal(uint32_t lo, uint32_t hi) {
    if (hi == 0u) {
        if (lo == H3_STREAM_CONTROL) {
            return H3_STREAM_KIND_CONTROL;
        }
        if (lo == H3_STREAM_PUSH) {
            return H3_STREAM_KIND_PUSH;
        }
        if (lo == H3_STREAM_QPACK_ENCODER) {
            return H3_STREAM_KIND_QPACK_ENCODER;
        }
        if (lo == H3_STREAM_QPACK_DECODER) {
            return H3_STREAM_KIND_QPACK_DECODER;
        }
    }
    if (h3_is_grease_internal(lo, hi)) {
        return H3_STREAM_KIND_GREASE;
    }
    return H3_STREAM_KIND_UNKNOWN;
}

/* ---- Module info and scratch buffer exports ---- */

WASM_EXPORT uint32_t h3_module_version(void) {
    return H3_MODULE_VERSION;
}

WASM_EXPORT uint32_t h3_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t h3_scratch_size(void) {
    return H3_SCRATCH_SIZE;
}

WASM_EXPORT void h3_scratch_clear(void) {
    h3_zero_bytes(g_scratch, H3_SCRATCH_SIZE);
}

/* ---- QUIC varint exports ---- */

WASM_EXPORT uint32_t h3_varint_encoded_len(uint32_t value) {
    return h3_varint_len_internal(value, 0u);
}

WASM_EXPORT uint32_t h3_varint_encoded_len_u64(uint32_t lo, uint32_t hi) {
    return h3_varint_len_internal(lo, hi);
}

WASM_EXPORT int32_t h3_varint_encode(uint32_t dst_ptr, uint32_t cap, uint32_t value) {
    return h3_varint_encode_internal((uint8_t *)(uintptr_t)dst_ptr, cap, value, 0u, 0u);
}

WASM_EXPORT int32_t h3_varint_encode_u64(uint32_t dst_ptr, uint32_t cap,
                                         uint32_t lo, uint32_t hi) {
    return h3_varint_encode_internal((uint8_t *)(uintptr_t)dst_ptr, cap, lo, hi, 0u);
}

WASM_EXPORT int32_t h3_varint_encode_fixed(uint32_t dst_ptr, uint32_t cap,
                                           uint32_t lo, uint32_t hi,
                                           uint32_t width) {
    if (width != 1u && width != 2u && width != 4u && width != 8u) {
        return H3_ERR_INVALID_TYPE;
    }
    return h3_varint_encode_internal((uint8_t *)(uintptr_t)dst_ptr, cap, lo, hi, width);
}

WASM_EXPORT int32_t h3_varint_decode(uint32_t src_ptr, uint32_t len) {
    int32_t n;
    n = h3_varint_decode_internal((const uint8_t *)(uintptr_t)src_ptr, len,
                                  &g_varint_lo, &g_varint_hi);
    if (n > 0) {
        g_varint_len = (uint32_t)n;
    } else {
        g_varint_lo = 0u;
        g_varint_hi = 0u;
        g_varint_len = 0u;
    }
    return n;
}

WASM_EXPORT uint32_t h3_varint_is_canonical(uint32_t src_ptr, uint32_t len) {
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    int32_t n;

    n = h3_varint_decode_internal((const uint8_t *)(uintptr_t)src_ptr, len, &lo, &hi);
    if (n <= 0) {
        return 0u;
    }
    return (h3_varint_len_internal(lo, hi) == (uint32_t)n) ? 1u : 0u;
}

WASM_EXPORT uint32_t h3_varint_last_lo(void) {
    return g_varint_lo;
}

WASM_EXPORT uint32_t h3_varint_last_hi(void) {
    return g_varint_hi;
}

WASM_EXPORT uint32_t h3_varint_last_len(void) {
    return g_varint_len;
}

/* ---- GREASE / frame type classifier exports ---- */

WASM_EXPORT uint32_t h3_is_grease(uint32_t value) {
    return h3_is_grease_internal(value, 0u);
}

WASM_EXPORT uint32_t h3_is_grease_u64(uint32_t lo, uint32_t hi) {
    return h3_is_grease_internal(lo, hi);
}

WASM_EXPORT uint32_t h3_frame_type_is_reserved_h2(uint32_t lo, uint32_t hi) {
    return h3_is_reserved_h2_frame_internal(lo, hi);
}

WASM_EXPORT uint32_t h3_frame_type_is_known(uint32_t lo, uint32_t hi) {
    if (hi != 0u) {
        return 0u;
    }
    if (lo == H3_FRAME_DATA ||
        lo == H3_FRAME_HEADERS ||
        lo == H3_FRAME_CANCEL_PUSH ||
        lo == H3_FRAME_SETTINGS ||
        lo == H3_FRAME_PUSH_PROMISE ||
        lo == H3_FRAME_GOAWAY ||
        lo == H3_FRAME_MAX_PUSH_ID) {
        return 1u;
    }
    return 0u;
}

/* ---- HTTP/3 frame encode/decode exports ---- */

WASM_EXPORT int32_t h3_frame_encode_header(uint32_t dst_ptr, uint32_t cap,
                                           uint32_t type_lo, uint32_t type_hi,
                                           uint32_t len_lo, uint32_t len_hi) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    int32_t tlen;
    int32_t llen;

    if (dst == NULL) {
        return H3_ERR_NULL;
    }
    tlen = h3_varint_encode_internal(dst, cap, type_lo, type_hi, 0u);
    if (tlen < 0) {
        return tlen;
    }
    llen = h3_varint_encode_internal(dst + (uint32_t)tlen, cap - (uint32_t)tlen,
                                     len_lo, len_hi, 0u);
    if (llen < 0) {
        return llen;
    }
    return tlen + llen;
}

WASM_EXPORT int32_t h3_frame_encode(uint32_t dst_ptr, uint32_t cap,
                                    uint32_t type_lo, uint32_t type_hi,
                                    uint32_t payload_ptr, uint32_t payload_len) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    const uint8_t *payload = (const uint8_t *)(uintptr_t)payload_ptr;
    int32_t hlen;
    uint32_t total;

    if (dst == NULL) {
        return H3_ERR_NULL;
    }
    if (payload_len > 0u && payload == NULL) {
        return H3_ERR_NULL;
    }
    hlen = h3_frame_encode_header(dst_ptr, cap, type_lo, type_hi, payload_len, 0u);
    if (hlen < 0) {
        return hlen;
    }
    if (payload_len > cap - (uint32_t)hlen) {
        return H3_ERR_BUFFER_FULL;
    }
    if (payload_len > 0u) {
        h3_copy_bytes(dst + (uint32_t)hlen, payload, payload_len);
    }
    total = (uint32_t)hlen + payload_len;
    return (int32_t)total;
}

WASM_EXPORT int32_t h3_frame_decode(uint32_t src_ptr, uint32_t len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint32_t t_lo = 0u;
    uint32_t t_hi = 0u;
    uint32_t l_lo = 0u;
    uint32_t l_hi = 0u;
    int32_t t_n;
    int32_t l_n;
    uint32_t header_len;
    uint32_t avail;

    g_frame_type_lo = 0u;
    g_frame_type_hi = 0u;
    g_frame_len_lo = 0u;
    g_frame_len_hi = 0u;
    g_frame_header_len = 0u;
    g_frame_payload_offset = 0u;
    g_frame_total_len = 0u;
    g_frame_is_grease = 0u;
    g_frame_is_reserved_h2 = 0u;

    if (src == NULL) {
        return H3_ERR_NULL;
    }
    t_n = h3_varint_decode_internal(src, len, &t_lo, &t_hi);
    if (t_n < 0) {
        return t_n;
    }
    l_n = h3_varint_decode_internal(src + (uint32_t)t_n, len - (uint32_t)t_n,
                                    &l_lo, &l_hi);
    if (l_n < 0) {
        return l_n;
    }

    header_len = (uint32_t)t_n + (uint32_t)l_n;
    avail = len - header_len;

    g_frame_type_lo = t_lo;
    g_frame_type_hi = t_hi;
    g_frame_len_lo = l_lo;
    g_frame_len_hi = l_hi;
    g_frame_header_len = header_len;
    g_frame_payload_offset = header_len;
    g_frame_is_grease = h3_is_grease_internal(t_lo, t_hi);
    g_frame_is_reserved_h2 = h3_is_reserved_h2_frame_internal(t_lo, t_hi);

    if (l_hi != 0u || l_lo > avail) {
        return H3_ERR_TRUNCATED;
    }
    g_frame_total_len = header_len + l_lo;
    return H3_OK;
}

WASM_EXPORT uint32_t h3_frame_last_type_lo(void) {
    return g_frame_type_lo;
}

WASM_EXPORT uint32_t h3_frame_last_type_hi(void) {
    return g_frame_type_hi;
}

WASM_EXPORT uint32_t h3_frame_last_len_lo(void) {
    return g_frame_len_lo;
}

WASM_EXPORT uint32_t h3_frame_last_len_hi(void) {
    return g_frame_len_hi;
}

WASM_EXPORT uint32_t h3_frame_last_header_len(void) {
    return g_frame_header_len;
}

WASM_EXPORT uint32_t h3_frame_last_payload_offset(void) {
    return g_frame_payload_offset;
}

WASM_EXPORT uint32_t h3_frame_last_total_len(void) {
    return g_frame_total_len;
}

WASM_EXPORT uint32_t h3_frame_last_is_grease(void) {
    return g_frame_is_grease;
}

WASM_EXPORT uint32_t h3_frame_last_is_reserved_h2(void) {
    return g_frame_is_reserved_h2;
}

/* ---- SETTINGS encoder exports ---- */

WASM_EXPORT uint32_t h3_setting_id_is_reserved_h2(uint32_t id_lo, uint32_t id_hi) {
    return h3_is_reserved_h2_setting_internal(id_lo, id_hi);
}

WASM_EXPORT uint32_t h3_setting_id_is_known(uint32_t id_lo, uint32_t id_hi) {
    if (id_hi != 0u) {
        return 0u;
    }
    if (id_lo == H3_SETTING_QPACK_MAX_TABLE_CAP ||
        id_lo == H3_SETTING_MAX_FIELD_SECTION ||
        id_lo == H3_SETTING_QPACK_BLOCKED ||
        id_lo == H3_SETTING_ENABLE_CONNECT ||
        id_lo == H3_SETTING_H3_DATAGRAM) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT void h3_settings_enc_reset(void) {
    g_set_enc_count = 0u;
    h3_zero_u32_array(g_set_enc_id_lo, H3_MAX_SETTINGS_ENTRIES);
    h3_zero_u32_array(g_set_enc_id_hi, H3_MAX_SETTINGS_ENTRIES);
    h3_zero_u32_array(g_set_enc_val_lo, H3_MAX_SETTINGS_ENTRIES);
    h3_zero_u32_array(g_set_enc_val_hi, H3_MAX_SETTINGS_ENTRIES);
}

WASM_EXPORT int32_t h3_settings_enc_add(uint32_t id_lo, uint32_t id_hi,
                                        uint32_t val_lo, uint32_t val_hi) {
    uint32_t i;

    if (h3_varint_len_internal(id_lo, id_hi) == 0u ||
        h3_varint_len_internal(val_lo, val_hi) == 0u) {
        return H3_ERR_OVERFLOW;
    }
    if (h3_is_reserved_h2_setting_internal(id_lo, id_hi)) {
        return H3_ERR_RESERVED_ID;
    }
    for (i = 0u; i < g_set_enc_count; i++) {
        if (g_set_enc_id_lo[i] == id_lo && g_set_enc_id_hi[i] == id_hi) {
            return H3_ERR_DUPLICATE_SETTING;
        }
    }
    if (g_set_enc_count >= H3_MAX_SETTINGS_ENTRIES) {
        return H3_ERR_TOO_MANY_ITEMS;
    }
    g_set_enc_id_lo[g_set_enc_count] = id_lo;
    g_set_enc_id_hi[g_set_enc_count] = id_hi;
    g_set_enc_val_lo[g_set_enc_count] = val_lo;
    g_set_enc_val_hi[g_set_enc_count] = val_hi;
    g_set_enc_count++;
    return H3_OK;
}

WASM_EXPORT uint32_t h3_settings_enc_count(void) {
    return g_set_enc_count;
}

WASM_EXPORT int32_t h3_settings_write_pair(uint32_t dst_ptr, uint32_t cap,
                                           uint32_t id_lo, uint32_t id_hi,
                                           uint32_t val_lo, uint32_t val_hi) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    int32_t n1;
    int32_t n2;

    if (dst == NULL) {
        return H3_ERR_NULL;
    }
    if (h3_is_reserved_h2_setting_internal(id_lo, id_hi)) {
        return H3_ERR_RESERVED_ID;
    }
    n1 = h3_varint_encode_internal(dst, cap, id_lo, id_hi, 0u);
    if (n1 < 0) {
        return n1;
    }
    n2 = h3_varint_encode_internal(dst + (uint32_t)n1, cap - (uint32_t)n1,
                                   val_lo, val_hi, 0u);
    if (n2 < 0) {
        return n2;
    }
    return n1 + n2;
}

WASM_EXPORT int32_t h3_settings_enc_payload(uint32_t dst_ptr, uint32_t cap) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t off = 0u;
    uint32_t i;
    int32_t n;

    if (dst == NULL) {
        return H3_ERR_NULL;
    }
    for (i = 0u; i < g_set_enc_count; i++) {
        n = h3_varint_encode_internal(dst + off, cap - off,
                                      g_set_enc_id_lo[i], g_set_enc_id_hi[i], 0u);
        if (n < 0) {
            return n;
        }
        off += (uint32_t)n;
        n = h3_varint_encode_internal(dst + off, cap - off,
                                      g_set_enc_val_lo[i], g_set_enc_val_hi[i], 0u);
        if (n < 0) {
            return n;
        }
        off += (uint32_t)n;
    }
    return (int32_t)off;
}

WASM_EXPORT int32_t h3_settings_enc_frame(uint32_t dst_ptr, uint32_t cap) {
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t payload_len = 0u;
    uint32_t i;
    uint32_t l1;
    uint32_t l2;
    int32_t hlen;
    int32_t plen;

    if (dst == NULL) {
        return H3_ERR_NULL;
    }
    for (i = 0u; i < g_set_enc_count; i++) {
        l1 = h3_varint_len_internal(g_set_enc_id_lo[i], g_set_enc_id_hi[i]);
        l2 = h3_varint_len_internal(g_set_enc_val_lo[i], g_set_enc_val_hi[i]);
        if (l1 == 0u || l2 == 0u) {
            return H3_ERR_OVERFLOW;
        }
        payload_len += l1 + l2;
    }
    hlen = h3_frame_encode_header(dst_ptr, cap, H3_FRAME_SETTINGS, 0u, payload_len, 0u);
    if (hlen < 0) {
        return hlen;
    }
    if (cap - (uint32_t)hlen < payload_len) {
        return H3_ERR_BUFFER_FULL;
    }
    plen = h3_settings_enc_payload(dst_ptr + (uint32_t)hlen, cap - (uint32_t)hlen);
    if (plen < 0) {
        return plen;
    }
    return hlen + plen;
}

/* ---- SETTINGS walker exports ---- */

INTERNAL void h3_settings_walk_reset_internal(void) {
    g_set_walk_count = 0u;
    g_set_walk_grease_count = 0u;
    g_set_walk_present_mask = 0u;
    g_set_walk_qpack_table_lo = 0u;
    g_set_walk_qpack_table_hi = 0u;
    g_set_walk_max_field_lo = 0u;
    g_set_walk_max_field_hi = 0u;
    g_set_walk_qpack_blocked_lo = 0u;
    g_set_walk_qpack_blocked_hi = 0u;
    g_set_walk_enable_connect_lo = 0u;
    g_set_walk_enable_connect_hi = 0u;
    g_set_walk_h3_datagram_lo = 0u;
    g_set_walk_h3_datagram_hi = 0u;
    g_set_walk_last_error = 0u;
    h3_zero_u32_array(g_set_walk_id_lo, H3_MAX_SETTINGS_ENTRIES);
    h3_zero_u32_array(g_set_walk_id_hi, H3_MAX_SETTINGS_ENTRIES);
    h3_zero_u32_array(g_set_walk_val_lo, H3_MAX_SETTINGS_ENTRIES);
    h3_zero_u32_array(g_set_walk_val_hi, H3_MAX_SETTINGS_ENTRIES);
}

WASM_EXPORT int32_t h3_settings_walk(uint32_t src_ptr, uint32_t len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint32_t off = 0u;
    uint32_t i;

    h3_settings_walk_reset_internal();
    if (src == NULL && len > 0u) {
        g_set_walk_last_error = (uint32_t)(-H3_ERR_NULL);
        return H3_ERR_NULL;
    }

    while (off < len) {
        uint32_t id_lo = 0u;
        uint32_t id_hi = 0u;
        uint32_t val_lo = 0u;
        uint32_t val_hi = 0u;
        int32_t n;

        n = h3_varint_decode_internal(src + off, len - off, &id_lo, &id_hi);
        if (n < 0) {
            g_set_walk_last_error = (uint32_t)(-n);
            return n;
        }
        off += (uint32_t)n;

        n = h3_varint_decode_internal(src + off, len - off, &val_lo, &val_hi);
        if (n < 0) {
            g_set_walk_last_error = (uint32_t)(-n);
            return n;
        }
        off += (uint32_t)n;

        if (h3_is_reserved_h2_setting_internal(id_lo, id_hi)) {
            g_set_walk_last_error = (uint32_t)(-H3_ERR_RESERVED_ID);
            return H3_ERR_RESERVED_ID;
        }

        for (i = 0u; i < g_set_walk_count; i++) {
            if (g_set_walk_id_lo[i] == id_lo && g_set_walk_id_hi[i] == id_hi) {
                g_set_walk_last_error = (uint32_t)(-H3_ERR_DUPLICATE_SETTING);
                return H3_ERR_DUPLICATE_SETTING;
            }
        }

        if (g_set_walk_count >= H3_MAX_SETTINGS_ENTRIES) {
            g_set_walk_last_error = (uint32_t)(-H3_ERR_TOO_MANY_ITEMS);
            return H3_ERR_TOO_MANY_ITEMS;
        }

        g_set_walk_id_lo[g_set_walk_count] = id_lo;
        g_set_walk_id_hi[g_set_walk_count] = id_hi;
        g_set_walk_val_lo[g_set_walk_count] = val_lo;
        g_set_walk_val_hi[g_set_walk_count] = val_hi;
        g_set_walk_count++;

        if (h3_is_grease_internal(id_lo, id_hi)) {
            g_set_walk_grease_count++;
        } else if (id_hi == 0u) {
            if (id_lo == H3_SETTING_QPACK_MAX_TABLE_CAP) {
                g_set_walk_present_mask |= H3_SET_BIT_QPACK_TABLE_CAP;
                g_set_walk_qpack_table_lo = val_lo;
                g_set_walk_qpack_table_hi = val_hi;
            } else if (id_lo == H3_SETTING_MAX_FIELD_SECTION) {
                g_set_walk_present_mask |= H3_SET_BIT_MAX_FIELD_SECTION;
                g_set_walk_max_field_lo = val_lo;
                g_set_walk_max_field_hi = val_hi;
            } else if (id_lo == H3_SETTING_QPACK_BLOCKED) {
                g_set_walk_present_mask |= H3_SET_BIT_QPACK_BLOCKED;
                g_set_walk_qpack_blocked_lo = val_lo;
                g_set_walk_qpack_blocked_hi = val_hi;
            } else if (id_lo == H3_SETTING_ENABLE_CONNECT) {
                g_set_walk_present_mask |= H3_SET_BIT_ENABLE_CONNECT;
                g_set_walk_enable_connect_lo = val_lo;
                g_set_walk_enable_connect_hi = val_hi;
            } else if (id_lo == H3_SETTING_H3_DATAGRAM) {
                g_set_walk_present_mask |= H3_SET_BIT_H3_DATAGRAM;
                g_set_walk_h3_datagram_lo = val_lo;
                g_set_walk_h3_datagram_hi = val_hi;
            }
        }
    }

    return (int32_t)g_set_walk_count;
}

WASM_EXPORT int32_t h3_settings_parse_frame(uint32_t src_ptr, uint32_t len) {
    int32_t rc;

    rc = h3_frame_decode(src_ptr, len);
    if (rc < 0) {
        return rc;
    }
    if (g_frame_type_hi != 0u || g_frame_type_lo != H3_FRAME_SETTINGS) {
        return H3_ERR_INVALID_TYPE;
    }
    return h3_settings_walk(src_ptr + g_frame_payload_offset, g_frame_len_lo);
}

WASM_EXPORT uint32_t h3_settings_walk_count(void) {
    return g_set_walk_count;
}

WASM_EXPORT uint32_t h3_settings_walk_grease_count(void) {
    return g_set_walk_grease_count;
}

WASM_EXPORT uint32_t h3_settings_walk_present_mask(void) {
    return g_set_walk_present_mask;
}

WASM_EXPORT uint32_t h3_settings_walk_last_error(void) {
    return g_set_walk_last_error;
}

WASM_EXPORT uint32_t h3_settings_walk_qpack_table_lo(void) {
    return g_set_walk_qpack_table_lo;
}

WASM_EXPORT uint32_t h3_settings_walk_max_field_lo(void) {
    return g_set_walk_max_field_lo;
}

WASM_EXPORT uint32_t h3_settings_walk_qpack_blocked_lo(void) {
    return g_set_walk_qpack_blocked_lo;
}

WASM_EXPORT uint32_t h3_settings_walk_enable_connect_lo(void) {
    return g_set_walk_enable_connect_lo;
}

WASM_EXPORT uint32_t h3_settings_walk_h3_datagram_lo(void) {
    return g_set_walk_h3_datagram_lo;
}

WASM_EXPORT uint32_t h3_settings_walk_entry_id_lo(uint32_t idx) {
    return (idx < g_set_walk_count) ? g_set_walk_id_lo[idx] : 0u;
}

WASM_EXPORT uint32_t h3_settings_walk_entry_id_hi(uint32_t idx) {
    return (idx < g_set_walk_count) ? g_set_walk_id_hi[idx] : 0u;
}

WASM_EXPORT uint32_t h3_settings_walk_entry_val_lo(uint32_t idx) {
    return (idx < g_set_walk_count) ? g_set_walk_val_lo[idx] : 0u;
}

WASM_EXPORT uint32_t h3_settings_walk_entry_val_hi(uint32_t idx) {
    return (idx < g_set_walk_count) ? g_set_walk_val_hi[idx] : 0u;
}

/* ---- Unidirectional stream type classifier exports ---- */

WASM_EXPORT uint32_t h3_stream_classify(uint32_t type_lo, uint32_t type_hi) {
    return h3_classify_stream_internal(type_lo, type_hi);
}

WASM_EXPORT int32_t h3_stream_decode_type(uint32_t src_ptr, uint32_t len) {
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    int32_t n;

    g_stream_type_lo = 0u;
    g_stream_type_hi = 0u;
    g_stream_kind = H3_STREAM_KIND_UNKNOWN;
    g_stream_varint_len = 0u;

    n = h3_varint_decode_internal((const uint8_t *)(uintptr_t)src_ptr, len, &lo, &hi);
    if (n < 0) {
        return n;
    }
    g_stream_type_lo = lo;
    g_stream_type_hi = hi;
    g_stream_kind = h3_classify_stream_internal(lo, hi);
    g_stream_varint_len = (uint32_t)n;
    return (int32_t)g_stream_kind;
}

WASM_EXPORT uint32_t h3_stream_last_type_lo(void) {
    return g_stream_type_lo;
}

WASM_EXPORT uint32_t h3_stream_last_type_hi(void) {
    return g_stream_type_hi;
}

WASM_EXPORT uint32_t h3_stream_last_kind(void) {
    return g_stream_kind;
}

WASM_EXPORT uint32_t h3_stream_last_varint_len(void) {
    return g_stream_varint_len;
}

/*
 * Check whether frame_type is permitted on a control stream (RFC 9114 6.2.1
 * and 7.2). GREASE frames are always permitted.
 */
WASM_EXPORT uint32_t h3_control_stream_allows_frame(uint32_t type_lo, uint32_t type_hi) {
    if (h3_is_grease_internal(type_lo, type_hi)) {
        return 1u;
    }
    if (type_hi != 0u) {
        return 1u; /* Unknown extension frames are ignored */
    }
    if (type_lo == H3_FRAME_CANCEL_PUSH ||
        type_lo == H3_FRAME_SETTINGS ||
        type_lo == H3_FRAME_GOAWAY ||
        type_lo == H3_FRAME_MAX_PUSH_ID) {
        return 1u;
    }
    if (type_lo == H3_FRAME_DATA ||
        type_lo == H3_FRAME_HEADERS ||
        type_lo == H3_FRAME_PUSH_PROMISE ||
        h3_is_reserved_h2_frame_internal(type_lo, type_hi)) {
        return 0u;
    }
    return 1u;
}

/* ---- HTTP/3 error code classifier exports (RFC 9114 Section 8.1) ---- */

WASM_EXPORT uint32_t h3_error_is_known(uint32_t code_lo, uint32_t code_hi) {
    if (code_hi != 0u) {
        return 0u;
    }
    return (code_lo >= H3_NO_ERROR && code_lo <= H3_VERSION_FALLBACK) ? 1u : 0u;
}

WASM_EXPORT uint32_t h3_error_classify(uint32_t code_lo, uint32_t code_hi) {
    if (h3_is_grease_internal(code_lo, code_hi)) {
        return H3_ERRCAT_GREASE;
    }
    if (code_hi != 0u) {
        return H3_ERRCAT_UNKNOWN;
    }
    switch (code_lo) {
    case H3_NO_ERROR:
        return H3_ERRCAT_NO_ERROR;
    case H3_GENERAL_PROTOCOL_ERROR:
    case H3_INTERNAL_ERROR:
    case H3_EXCESSIVE_LOAD:
    case H3_ID_ERROR:
    case H3_CONNECT_ERROR:
    case H3_VERSION_FALLBACK:
        return H3_ERRCAT_PROTOCOL;
    case H3_STREAM_CREATION_ERROR:
    case H3_CLOSED_CRITICAL_STREAM:
        return H3_ERRCAT_STREAM;
    case H3_FRAME_UNEXPECTED:
    case H3_FRAME_ERROR:
        return H3_ERRCAT_FRAME;
    case H3_SETTINGS_ERROR:
    case H3_MISSING_SETTINGS:
        return H3_ERRCAT_SETTINGS;
    case H3_REQUEST_REJECTED:
    case H3_REQUEST_CANCELLED:
    case H3_REQUEST_INCOMPLETE:
    case H3_MESSAGE_ERROR:
        return H3_ERRCAT_REQUEST;
    default:
        return H3_ERRCAT_UNKNOWN;
    }
}

/* ---- HTTP/3 stream frame walker exports ---- */

INTERNAL void h3_walker_reset_internal(void) {
    g_walk_total_frames = 0u;
    g_walk_sig_frames = 0u;
    g_walk_grease_frames = 0u;
    g_walk_data_frames = 0u;
    g_walk_headers_frames = 0u;
    g_walk_settings_frames = 0u;
    g_walk_goaway_frames = 0u;
    g_walk_cancel_push_frames = 0u;
    g_walk_push_promise_frames = 0u;
    g_walk_max_push_id_frames = 0u;
    g_walk_unknown_frames = 0u;
    g_walk_bytes_consumed = 0u;
    g_walk_last_error = 0u;
    g_walk_stored_count = 0u;
    h3_zero_u32_array(g_walk_f_type_lo, H3_MAX_WALK_FRAMES);
    h3_zero_u32_array(g_walk_f_type_hi, H3_MAX_WALK_FRAMES);
    h3_zero_u32_array(g_walk_f_payload_off, H3_MAX_WALK_FRAMES);
    h3_zero_u32_array(g_walk_f_payload_len, H3_MAX_WALK_FRAMES);
    h3_zero_u32_array(g_walk_f_header_len, H3_MAX_WALK_FRAMES);
    h3_zero_u32_array(g_walk_f_is_grease, H3_MAX_WALK_FRAMES);
}

INTERNAL int32_t h3_walk_internal(uint32_t src_ptr, uint32_t len, uint32_t control_mode) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint32_t off = 0u;
    uint32_t seen_settings = 0u;

    h3_walker_reset_internal();
    if (src == NULL && len > 0u) {
        g_walk_last_error = (uint32_t)(-H3_ERR_NULL);
        return H3_ERR_NULL;
    }

    while (off < len) {
        uint32_t t_lo = 0u;
        uint32_t t_hi = 0u;
        uint32_t l_lo = 0u;
        uint32_t l_hi = 0u;
        int32_t t_n;
        int32_t l_n;
        uint32_t hlen;
        uint32_t avail;
        uint32_t is_grease;

        t_n = h3_varint_decode_internal(src + off, len - off, &t_lo, &t_hi);
        if (t_n < 0) {
            g_walk_last_error = (uint32_t)(-t_n);
            return t_n;
        }
        l_n = h3_varint_decode_internal(src + off + (uint32_t)t_n,
                                        len - off - (uint32_t)t_n,
                                        &l_lo, &l_hi);
        if (l_n < 0) {
            g_walk_last_error = (uint32_t)(-l_n);
            return l_n;
        }

        hlen = (uint32_t)t_n + (uint32_t)l_n;
        avail = len - off - hlen;
        if (l_hi != 0u || l_lo > avail) {
            g_walk_last_error = (uint32_t)(-H3_ERR_TRUNCATED);
            return H3_ERR_TRUNCATED;
        }

        is_grease = h3_is_grease_internal(t_lo, t_hi);
        if (control_mode != 0u && is_grease == 0u) {
            if (!h3_control_stream_allows_frame(t_lo, t_hi)) {
                g_walk_last_error = (uint32_t)(-H3_ERR_UNEXPECTED_FRAME);
                return H3_ERR_UNEXPECTED_FRAME;
            }
            if (!seen_settings) {
                if (t_hi != 0u || t_lo != H3_FRAME_SETTINGS) {
                    g_walk_last_error = (uint32_t)(-H3_ERR_MISSING_SETTINGS);
                    return H3_ERR_MISSING_SETTINGS;
                }
                seen_settings = 1u;
            } else if (t_hi == 0u && t_lo == H3_FRAME_SETTINGS) {
                g_walk_last_error = (uint32_t)(-H3_ERR_UNEXPECTED_FRAME);
                return H3_ERR_UNEXPECTED_FRAME;
            }
        }

        g_walk_total_frames++;
        if (is_grease != 0u) {
            g_walk_grease_frames++;
        } else {
            g_walk_sig_frames++;
            if (t_hi == 0u) {
                switch (t_lo) {
                case H3_FRAME_DATA:
                    g_walk_data_frames++;
                    break;
                case H3_FRAME_HEADERS:
                    g_walk_headers_frames++;
                    break;
                case H3_FRAME_SETTINGS:
                    g_walk_settings_frames++;
                    break;
                case H3_FRAME_GOAWAY:
                    g_walk_goaway_frames++;
                    break;
                case H3_FRAME_CANCEL_PUSH:
                    g_walk_cancel_push_frames++;
                    break;
                case H3_FRAME_PUSH_PROMISE:
                    g_walk_push_promise_frames++;
                    break;
                case H3_FRAME_MAX_PUSH_ID:
                    g_walk_max_push_id_frames++;
                    break;
                default:
                    g_walk_unknown_frames++;
                    break;
                }
            } else {
                g_walk_unknown_frames++;
            }
        }

        if (g_walk_stored_count < H3_MAX_WALK_FRAMES) {
            uint32_t idx = g_walk_stored_count;
            g_walk_f_type_lo[idx] = t_lo;
            g_walk_f_type_hi[idx] = t_hi;
            g_walk_f_payload_off[idx] = off + hlen;
            g_walk_f_payload_len[idx] = l_lo;
            g_walk_f_header_len[idx] = hlen;
            g_walk_f_is_grease[idx] = is_grease;
            g_walk_stored_count++;
        }

        off += hlen + l_lo;
        g_walk_bytes_consumed = off;
    }

    return (int32_t)g_walk_sig_frames;
}

WASM_EXPORT int32_t h3_walk_frames(uint32_t src_ptr, uint32_t len) {
    return h3_walk_internal(src_ptr, len, 0u);
}

WASM_EXPORT int32_t h3_walk_control_frames(uint32_t src_ptr, uint32_t len) {
    return h3_walk_internal(src_ptr, len, 1u);
}

WASM_EXPORT uint32_t h3_walk_total_frames(void) {
    return g_walk_total_frames;
}

WASM_EXPORT uint32_t h3_walk_sig_frames(void) {
    return g_walk_sig_frames;
}

WASM_EXPORT uint32_t h3_walk_grease_frames(void) {
    return g_walk_grease_frames;
}

WASM_EXPORT uint32_t h3_walk_data_frames(void) {
    return g_walk_data_frames;
}

WASM_EXPORT uint32_t h3_walk_headers_frames(void) {
    return g_walk_headers_frames;
}

WASM_EXPORT uint32_t h3_walk_settings_frames(void) {
    return g_walk_settings_frames;
}

WASM_EXPORT uint32_t h3_walk_goaway_frames(void) {
    return g_walk_goaway_frames;
}

WASM_EXPORT uint32_t h3_walk_cancel_push_frames(void) {
    return g_walk_cancel_push_frames;
}

WASM_EXPORT uint32_t h3_walk_push_promise_frames(void) {
    return g_walk_push_promise_frames;
}

WASM_EXPORT uint32_t h3_walk_max_push_id_frames(void) {
    return g_walk_max_push_id_frames;
}

WASM_EXPORT uint32_t h3_walk_unknown_frames(void) {
    return g_walk_unknown_frames;
}

WASM_EXPORT uint32_t h3_walk_bytes_consumed(void) {
    return g_walk_bytes_consumed;
}

WASM_EXPORT uint32_t h3_walk_last_error(void) {
    return g_walk_last_error;
}

WASM_EXPORT uint32_t h3_walk_stored_count(void) {
    return g_walk_stored_count;
}

WASM_EXPORT uint32_t h3_walk_frame_type_lo(uint32_t idx) {
    return (idx < g_walk_stored_count) ? g_walk_f_type_lo[idx] : 0u;
}

WASM_EXPORT uint32_t h3_walk_frame_type_hi(uint32_t idx) {
    return (idx < g_walk_stored_count) ? g_walk_f_type_hi[idx] : 0u;
}

WASM_EXPORT uint32_t h3_walk_frame_payload_offset(uint32_t idx) {
    return (idx < g_walk_stored_count) ? g_walk_f_payload_off[idx] : 0u;
}

WASM_EXPORT uint32_t h3_walk_frame_payload_len(uint32_t idx) {
    return (idx < g_walk_stored_count) ? g_walk_f_payload_len[idx] : 0u;
}

WASM_EXPORT uint32_t h3_walk_frame_header_len(uint32_t idx) {
    return (idx < g_walk_stored_count) ? g_walk_f_header_len[idx] : 0u;
}

WASM_EXPORT uint32_t h3_walk_frame_is_grease(uint32_t idx) {
    return (idx < g_walk_stored_count) ? g_walk_f_is_grease[idx] : 0u;
}
