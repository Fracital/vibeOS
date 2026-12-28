/*
 * Standalone wasm32 OASIS MQTT v3.1.1 / v5.0 wire-format packet encoder,
 * decoder, MQTT 5.0 property walker, and topic-filter wildcard matcher.
 *
 * Specifications implemented:
 * - OASIS MQTT Version 3.1.1 (ISO/IEC 20922)
 * - OASIS MQTT Version 5.0 (OASIS Standard, 07 March 2019)
 *
 * Coverage:
 * - Variable Byte Integer encode/decode (1 to 4 bytes, max 268435455,
 *   rejects non-minimal encodings and >4 byte encodings)
 * - Fixed header pack/unpack (packet types 1..15, strict flag checks)
 * - UTF-8 length-prefixed strings (MQTT-1.5.4-1/2 validation) & binary data
 * - CONNECT / CONNACK (v3.1.1 and v5.0)
 * - PUBLISH (QoS 0/1/2, DUP, RETAIN, packet ID, v5.0 properties, payload)
 * - PUBACK / PUBREC / PUBREL / PUBCOMP (v3.1.1 and v5.0 reason/properties)
 * - SUBSCRIBE / SUBACK (v3.1.1 and v5.0 options, properties, reason codes)
 * - UNSUBSCRIBE / UNSUBACK (v3.1.1 and v5.0 properties, reason codes)
 * - PINGREQ / PINGRESP
 * - DISCONNECT (v3.1.1 and v5.0 reason code and properties)
 * - MQTT 5.0 property walker (all 27 defined property IDs and wire types)
 * - Topic name/filter validation and wildcard matcher (+, #, $SYS rule)
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static scratch/IO buffers (64 KiB wasm32 stack limit).
 * - No signed char ABI parameters (uint8_t / BYTE only).
 * - No libc calls; local byte copy/zero loops avoid memcpy/memset imports.
 * - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and limits ---- */

#define MQTT_ABI_VERSION        0x00010000u
#define MQTT_VBI_MAX            268435455u /* 0x0FFFFFFFu */
#define MQTT_MAX_STR_LEN        65535u
#define MQTT_PROTO_V31          3u
#define MQTT_PROTO_V311         4u
#define MQTT_PROTO_V50          5u
#define MQTT_IO_BUF_SIZE        16384u
#define MQTT_SCRATCH_BUF_SIZE   8192u

/* ---- Packet types (MQTT 2.1.2) ---- */

#define MQTT_PKT_CONNECT        1u
#define MQTT_PKT_CONNACK        2u
#define MQTT_PKT_PUBLISH        3u
#define MQTT_PKT_PUBACK         4u
#define MQTT_PKT_PUBREC         5u
#define MQTT_PKT_PUBREL         6u
#define MQTT_PKT_PUBCOMP        7u
#define MQTT_PKT_SUBSCRIBE      8u
#define MQTT_PKT_SUBACK         9u
#define MQTT_PKT_UNSUBSCRIBE    10u
#define MQTT_PKT_UNSUBACK       11u
#define MQTT_PKT_PINGREQ        12u
#define MQTT_PKT_PINGRESP       13u
#define MQTT_PKT_DISCONNECT     14u
#define MQTT_PKT_AUTH           15u

/* ---- Fixed header flags ---- */

#define MQTT_FLAG_PUBREL        0x02u
#define MQTT_FLAG_SUBSCRIBE     0x02u
#define MQTT_FLAG_UNSUBSCRIBE   0x02u

/* ---- CONNECT flags ---- */

#define MQTT_CONNECT_CLEAN      0x02u
#define MQTT_CONNECT_WILL       0x04u
#define MQTT_CONNECT_WILL_QOS_M 0x18u
#define MQTT_CONNECT_WILL_QOS_S 3u
#define MQTT_CONNECT_WILL_RET   0x20u
#define MQTT_CONNECT_PASS       0x40u
#define MQTT_CONNECT_USER       0x80u

/* ---- MQTT 5.0 property types ---- */

#define MQTT_PTYPE_UNKNOWN      0u
#define MQTT_PTYPE_BYTE         1u
#define MQTT_PTYPE_U16          2u
#define MQTT_PTYPE_U32          3u
#define MQTT_PTYPE_VBI          4u
#define MQTT_PTYPE_UTF8         5u
#define MQTT_PTYPE_BINARY       6u
#define MQTT_PTYPE_UTF8_PAIR    7u

/* ---- MQTT 5.0 property identifiers ---- */

#define MQTT_PROP_PAYLOAD_FORMAT          0x01u
#define MQTT_PROP_MESSAGE_EXPIRY          0x02u
#define MQTT_PROP_CONTENT_TYPE            0x03u
#define MQTT_PROP_RESPONSE_TOPIC          0x08u
#define MQTT_PROP_CORRELATION_DATA        0x09u
#define MQTT_PROP_SUBSCRIPTION_ID         0x0Bu
#define MQTT_PROP_SESSION_EXPIRY          0x11u
#define MQTT_PROP_ASSIGNED_CLIENT_ID      0x12u
#define MQTT_PROP_SERVER_KEEP_ALIVE       0x13u
#define MQTT_PROP_AUTH_METHOD             0x15u
#define MQTT_PROP_AUTH_DATA               0x16u
#define MQTT_PROP_REQ_PROBLEM_INFO        0x17u
#define MQTT_PROP_WILL_DELAY              0x18u
#define MQTT_PROP_REQ_RESPONSE_INFO       0x19u
#define MQTT_PROP_RESPONSE_INFO           0x1Au
#define MQTT_PROP_SERVER_REFERENCE        0x1Cu
#define MQTT_PROP_REASON_STRING           0x1Fu
#define MQTT_PROP_RECEIVE_MAX             0x21u
#define MQTT_PROP_TOPIC_ALIAS_MAX         0x22u
#define MQTT_PROP_TOPIC_ALIAS             0x23u
#define MQTT_PROP_MAX_QOS                 0x24u
#define MQTT_PROP_RETAIN_AVAILABLE        0x25u
#define MQTT_PROP_USER_PROPERTY           0x26u
#define MQTT_PROP_MAX_PACKET_SIZE         0x27u
#define MQTT_PROP_WILDCARD_SUB_AVAIL      0x28u
#define MQTT_PROP_SUB_ID_AVAIL            0x29u
#define MQTT_PROP_SHARED_SUB_AVAIL        0x2Au

/* ---- Error codes ---- */

#define MQTT_OK                  0
#define MQTT_ERR_NULL           -1
#define MQTT_ERR_TRUNCATED      -2
#define MQTT_ERR_BUF_FULL       -3
#define MQTT_ERR_VBI_RANGE      -4
#define MQTT_ERR_VBI_NONMIN     -5
#define MQTT_ERR_VBI_MALFORMED  -6
#define MQTT_ERR_BAD_PKT_TYPE   -7
#define MQTT_ERR_BAD_FLAGS      -8
#define MQTT_ERR_BAD_UTF8       -9
#define MQTT_ERR_STR_TOO_LONG   -10
#define MQTT_ERR_BAD_PROTO      -11
#define MQTT_ERR_BAD_QOS        -12
#define MQTT_ERR_BAD_PKT_ID     -13
#define MQTT_ERR_BAD_TOPIC      -14
#define MQTT_ERR_BAD_FILTER     -15
#define MQTT_ERR_BAD_PROP_ID    -16
#define MQTT_ERR_BAD_PROP_LEN   -17
#define MQTT_ERR_RESERVED_BIT   -18
#define MQTT_ERR_EMPTY_LIST     -19
#define MQTT_ERR_NO_MORE_PROPS  -20
#define MQTT_ERR_INVALID_ARG    -21
#define MQTT_ERR_TRAILING_BYTES -22

/* ---- Static module buffers (no large stack allocations) ---- */

static BYTE g_io_buf[MQTT_IO_BUF_SIZE];
static BYTE g_scratch_buf[MQTT_SCRATCH_BUF_SIZE];

/* Last decoded fixed header / packet metadata */
static uint32_t g_last_pkt_type = 0;
static uint32_t g_last_pkt_flags = 0;
static uint32_t g_last_rem_len = 0;
static uint32_t g_last_hdr_len = 0;

/* Last decoded scalar values for simple WASM inspection */
static uint32_t g_last_value_u32 = 0;
static uint32_t g_last_bytes_consumed = 0;
static uint32_t g_last_proto_level = 0;
static uint32_t g_last_connect_flags = 0;
static uint32_t g_last_keep_alive = 0;
static uint32_t g_last_packet_id = 0;
static uint32_t g_last_reason_code = 0;
static uint32_t g_last_ack_flags = 0;
static uint32_t g_last_qos = 0;
static uint32_t g_last_dup = 0;
static uint32_t g_last_retain = 0;

/* Last decoded slice offsets (relative to input buffer passed by caller) */
static uint32_t g_slice_client_id_off = 0;
static uint32_t g_slice_client_id_len = 0;
static uint32_t g_slice_will_topic_off = 0;
static uint32_t g_slice_will_topic_len = 0;
static uint32_t g_slice_will_payload_off = 0;
static uint32_t g_slice_will_payload_len = 0;
static uint32_t g_slice_username_off = 0;
static uint32_t g_slice_username_len = 0;
static uint32_t g_slice_password_off = 0;
static uint32_t g_slice_password_len = 0;
static uint32_t g_slice_props_off = 0;
static uint32_t g_slice_props_len = 0;
static uint32_t g_slice_topic_off = 0;
static uint32_t g_slice_topic_len = 0;
static uint32_t g_slice_payload_off = 0;
static uint32_t g_slice_payload_len = 0;
static uint32_t g_slice_items_off = 0;
static uint32_t g_slice_items_len = 0;
static uint32_t g_slice_items_count = 0;

/* Property walker state */
static const BYTE *g_pw_buf = NULL;
static uint32_t g_pw_len = 0;
static uint32_t g_pw_pos = 0;
static uint32_t g_pw_last_id = 0;
static uint32_t g_pw_last_type = 0;
static uint32_t g_pw_last_u32 = 0;
static uint32_t g_pw_last_str_off = 0;
static uint32_t g_pw_last_str_len = 0;
static uint32_t g_pw_last_val_off = 0;
static uint32_t g_pw_last_val_len = 0;

/* ---- Local freestanding helpers (avoid memcpy/memset imports) ---- */

static void mqtt_copy(BYTE *dst, const BYTE *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static void mqtt_zero(BYTE *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static int mqtt_mem_eq(const BYTE *a, const BYTE *b, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static uint16_t mqtt_read_u16_be(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static uint32_t mqtt_read_u32_be(const BYTE *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           ((uint32_t)p[3]);
}

static void mqtt_write_u16_be(BYTE *p, uint16_t v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static void mqtt_reset_slices(void) {
    g_slice_client_id_off = 0;
    g_slice_client_id_len = 0;
    g_slice_will_topic_off = 0;
    g_slice_will_topic_len = 0;
    g_slice_will_payload_off = 0;
    g_slice_will_payload_len = 0;
    g_slice_username_off = 0;
    g_slice_username_len = 0;
    g_slice_password_off = 0;
    g_slice_password_len = 0;
    g_slice_props_off = 0;
    g_slice_props_len = 0;
    g_slice_topic_off = 0;
    g_slice_topic_len = 0;
    g_slice_payload_off = 0;
    g_slice_payload_len = 0;
    g_slice_items_off = 0;
    g_slice_items_len = 0;
    g_slice_items_count = 0;
}

/* ---- Internal UTF-8 validation (MQTT-1.5.4-1 and MQTT-1.5.4-2) ---- */

static int mqtt_validate_utf8_internal(const BYTE *data, uint32_t len) {
    uint32_t i = 0;
    if (data == NULL && len > 0) {
        return MQTT_ERR_NULL;
    }
    while (i < len) {
        BYTE b0 = data[i];
        if (b0 == 0x00u) {
            /* MQTT-1.5.4-2: U+0000 MUST NOT appear in UTF-8 encoded strings */
            return MQTT_ERR_BAD_UTF8;
        }
        if (b0 <= 0x7Fu) {
            i += 1;
        } else if ((b0 & 0xE0u) == 0xC0u) {
            if (i + 1 >= len) {
                return MQTT_ERR_BAD_UTF8;
            }
            BYTE b1 = data[i + 1];
            if ((b1 & 0xC0u) != 0x80u) {
                return MQTT_ERR_BAD_UTF8;
            }
            /* Reject overlong 2-byte sequence (< U+0080) */
            if (b0 < 0xC2u) {
                return MQTT_ERR_BAD_UTF8;
            }
            i += 2;
        } else if ((b0 & 0xF0u) == 0xE0u) {
            if (i + 2 >= len) {
                return MQTT_ERR_BAD_UTF8;
            }
            BYTE b1 = data[i + 1];
            BYTE b2 = data[i + 2];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u) {
                return MQTT_ERR_BAD_UTF8;
            }
            /* Reject overlong (< U+0800) */
            if (b0 == 0xE0u && b1 < 0xA0u) {
                return MQTT_ERR_BAD_UTF8;
            }
            /* Reject UTF-16 surrogates U+D800..U+DFFF (MQTT-1.5.4-1) */
            if (b0 == 0xEDu && b1 >= 0xA0u) {
                return MQTT_ERR_BAD_UTF8;
            }
            i += 3;
        } else if ((b0 & 0xF8u) == 0xF0u) {
            if (i + 3 >= len) {
                return MQTT_ERR_BAD_UTF8;
            }
            BYTE b1 = data[i + 1];
            BYTE b2 = data[i + 2];
            BYTE b3 = data[i + 3];
            if ((b1 & 0xC0u) != 0x80u || (b2 & 0xC0u) != 0x80u || (b3 & 0xC0u) != 0x80u) {
                return MQTT_ERR_BAD_UTF8;
            }
            /* Reject overlong (< U+10000) */
            if (b0 == 0xF0u && b1 < 0x90u) {
                return MQTT_ERR_BAD_UTF8;
            }
            /* Reject > U+10FFFF */
            if (b0 > 0xF4u || (b0 == 0xF4u && b1 > 0x8Fu)) {
                return MQTT_ERR_BAD_UTF8;
            }
            i += 4;
        } else {
            return MQTT_ERR_BAD_UTF8;
        }
    }
    return MQTT_OK;
}

/* ---- Internal VBI helpers ---- */

static uint32_t mqtt_vbi_size_internal(uint32_t val) {
    if (val < 128u) {
        return 1u;
    }
    if (val < 16384u) {
        return 2u;
    }
    if (val < 2097152u) {
        return 3u;
    }
    return 4u;
}

static int32_t mqtt_vbi_encode_internal(uint32_t val, BYTE *out, uint32_t cap) {
    uint32_t n = 0;
    if (out == NULL) {
        return MQTT_ERR_NULL;
    }
    if (val > MQTT_VBI_MAX) {
        return MQTT_ERR_VBI_RANGE;
    }
    do {
        BYTE enc = (BYTE)(val % 128u);
        val /= 128u;
        if (val > 0u) {
            enc |= 0x80u;
        }
        if (n >= cap) {
            return MQTT_ERR_BUF_FULL;
        }
        out[n++] = enc;
    } while (val > 0u);
    return (int32_t)n;
}

static int32_t mqtt_vbi_decode_internal(const BYTE *buf, uint32_t len, uint32_t *out_val, uint32_t *out_used) {
    uint32_t value = 0;
    uint32_t mult = 1;
    uint32_t i = 0;

    if (buf == NULL) {
        return MQTT_ERR_NULL;
    }
    if (len == 0) {
        return MQTT_ERR_TRUNCATED;
    }

    for (;;) {
        BYTE enc;
        if (i >= len) {
            return MQTT_ERR_TRUNCATED;
        }
        if (i >= 4u) {
            return MQTT_ERR_VBI_MALFORMED;
        }
        enc = buf[i++];
        value += (uint32_t)(enc & 0x7Fu) * mult;
        if ((enc & 0x80u) == 0u) {
            /* Reject non-minimal encoding (trailing 0x00 continuation byte) */
            if (i > 1u && enc == 0x00u) {
                return MQTT_ERR_VBI_NONMIN;
            }
            if (value > MQTT_VBI_MAX) {
                return MQTT_ERR_VBI_RANGE;
            }
            if (out_val != NULL) {
                *out_val = value;
            }
            if (out_used != NULL) {
                *out_used = i;
            }
            return MQTT_OK;
        }
        if (i == 4u) {
            return MQTT_ERR_VBI_MALFORMED;
        }
        mult *= 128u;
    }
}

/* ---- Internal fixed header validation ---- */

static int32_t mqtt_validate_fixed_flags(uint32_t pkt_type, uint32_t flags) {
    if (pkt_type < MQTT_PKT_CONNECT || pkt_type > MQTT_PKT_AUTH) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (flags > 0x0Fu) {
        return MQTT_ERR_BAD_FLAGS;
    }
    switch (pkt_type) {
        case MQTT_PKT_PUBLISH: {
            uint32_t qos = (flags >> 1) & 0x03u;
            uint32_t dup = (flags >> 3) & 0x01u;
            if (qos == 3u) {
                return MQTT_ERR_BAD_QOS;
            }
            if (qos == 0u && dup != 0u) {
                return MQTT_ERR_BAD_FLAGS;
            }
            return MQTT_OK;
        }
        case MQTT_PKT_PUBREL:
        case MQTT_PKT_SUBSCRIBE:
        case MQTT_PKT_UNSUBSCRIBE:
            return (flags == 0x02u) ? MQTT_OK : MQTT_ERR_BAD_FLAGS;
        default:
            return (flags == 0x00u) ? MQTT_OK : MQTT_ERR_BAD_FLAGS;
    }
}

static int32_t mqtt_fixed_header_pack_internal(uint32_t pkt_type, uint32_t flags, uint32_t rem_len, BYTE *out, uint32_t cap) {
    int32_t rc;
    int32_t vbi_len;
    if (out == NULL) {
        return MQTT_ERR_NULL;
    }
    rc = mqtt_validate_fixed_flags(pkt_type, flags);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (cap < 1u) {
        return MQTT_ERR_BUF_FULL;
    }
    out[0] = (BYTE)(((pkt_type & 0x0Fu) << 4) | (flags & 0x0Fu));
    vbi_len = mqtt_vbi_encode_internal(rem_len, out + 1u, cap - 1u);
    if (vbi_len < 0) {
        return vbi_len;
    }
    return 1 + vbi_len;
}

static int32_t mqtt_fixed_header_unpack_internal(const BYTE *buf, uint32_t len, uint32_t *out_type, uint32_t *out_flags, uint32_t *out_rem_len, uint32_t *out_hdr_len) {
    uint32_t pkt_type;
    uint32_t flags;
    uint32_t rem_len = 0;
    uint32_t used = 0;
    int32_t rc;

    if (buf == NULL) {
        return MQTT_ERR_NULL;
    }
    if (len < 2u) {
        return MQTT_ERR_TRUNCATED;
    }
    pkt_type = (uint32_t)((buf[0] >> 4) & 0x0Fu);
    flags = (uint32_t)(buf[0] & 0x0Fu);
    rc = mqtt_validate_fixed_flags(pkt_type, flags);
    if (rc != MQTT_OK) {
        return rc;
    }
    rc = mqtt_vbi_decode_internal(buf + 1u, len - 1u, &rem_len, &used);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (out_type != NULL) {
        *out_type = pkt_type;
    }
    if (out_flags != NULL) {
        *out_flags = flags;
    }
    if (out_rem_len != NULL) {
        *out_rem_len = rem_len;
    }
    if (out_hdr_len != NULL) {
        *out_hdr_len = 1u + used;
    }
    return MQTT_OK;
}

/* ---- Internal UTF-8 string & binary helpers ---- */

static int32_t mqtt_write_utf8_internal(BYTE *out, uint32_t cap, uint32_t *pos, const BYTE *str, uint32_t len) {
    if (len > MQTT_MAX_STR_LEN) {
        return MQTT_ERR_STR_TOO_LONG;
    }
    if (str == NULL && len > 0u) {
        return MQTT_ERR_NULL;
    }
    if (mqtt_validate_utf8_internal(str, len) != MQTT_OK) {
        return MQTT_ERR_BAD_UTF8;
    }
    if (*pos + 2u + len > cap || *pos + 2u < *pos) {
        return MQTT_ERR_BUF_FULL;
    }
    mqtt_write_u16_be(out + *pos, (uint16_t)len);
    *pos += 2u;
    if (len > 0u) {
        mqtt_copy(out + *pos, str, len);
        *pos += len;
    }
    return MQTT_OK;
}

static int32_t mqtt_read_utf8_internal(const BYTE *buf, uint32_t end, uint32_t *pos, uint32_t *out_off, uint32_t *out_len) {
    uint32_t slen;
    if (*pos + 2u > end) {
        return MQTT_ERR_TRUNCATED;
    }
    slen = (uint32_t)mqtt_read_u16_be(buf + *pos);
    *pos += 2u;
    if (*pos + slen > end) {
        return MQTT_ERR_TRUNCATED;
    }
    if (mqtt_validate_utf8_internal(buf + *pos, slen) != MQTT_OK) {
        return MQTT_ERR_BAD_UTF8;
    }
    if (out_off != NULL) {
        *out_off = *pos;
    }
    if (out_len != NULL) {
        *out_len = slen;
    }
    *pos += slen;
    return MQTT_OK;
}

static int32_t mqtt_write_bin_internal(BYTE *out, uint32_t cap, uint32_t *pos, const BYTE *data, uint32_t len) {
    if (len > MQTT_MAX_STR_LEN) {
        return MQTT_ERR_STR_TOO_LONG;
    }
    if (data == NULL && len > 0u) {
        return MQTT_ERR_NULL;
    }
    if (*pos + 2u + len > cap || *pos + 2u < *pos) {
        return MQTT_ERR_BUF_FULL;
    }
    mqtt_write_u16_be(out + *pos, (uint16_t)len);
    *pos += 2u;
    if (len > 0u) {
        mqtt_copy(out + *pos, data, len);
        *pos += len;
    }
    return MQTT_OK;
}

static int32_t mqtt_read_bin_internal(const BYTE *buf, uint32_t end, uint32_t *pos, uint32_t *out_off, uint32_t *out_len) {
    uint32_t blen;
    if (*pos + 2u > end) {
        return MQTT_ERR_TRUNCATED;
    }
    blen = (uint32_t)mqtt_read_u16_be(buf + *pos);
    *pos += 2u;
    if (*pos + blen > end) {
        return MQTT_ERR_TRUNCATED;
    }
    if (out_off != NULL) {
        *out_off = *pos;
    }
    if (out_len != NULL) {
        *out_len = blen;
    }
    *pos += blen;
    return MQTT_OK;
}

/* ---- Internal MQTT 5.0 property helpers ---- */

static uint32_t mqtt_prop_type_internal(uint32_t prop_id) {
    switch (prop_id) {
        case MQTT_PROP_PAYLOAD_FORMAT:
        case MQTT_PROP_REQ_PROBLEM_INFO:
        case MQTT_PROP_REQ_RESPONSE_INFO:
        case MQTT_PROP_MAX_QOS:
        case MQTT_PROP_RETAIN_AVAILABLE:
        case MQTT_PROP_WILDCARD_SUB_AVAIL:
        case MQTT_PROP_SUB_ID_AVAIL:
        case MQTT_PROP_SHARED_SUB_AVAIL:
            return MQTT_PTYPE_BYTE;

        case MQTT_PROP_SERVER_KEEP_ALIVE:
        case MQTT_PROP_RECEIVE_MAX:
        case MQTT_PROP_TOPIC_ALIAS_MAX:
        case MQTT_PROP_TOPIC_ALIAS:
            return MQTT_PTYPE_U16;

        case MQTT_PROP_MESSAGE_EXPIRY:
        case MQTT_PROP_SESSION_EXPIRY:
        case MQTT_PROP_WILL_DELAY:
        case MQTT_PROP_MAX_PACKET_SIZE:
            return MQTT_PTYPE_U32;

        case MQTT_PROP_SUBSCRIPTION_ID:
            return MQTT_PTYPE_VBI;

        case MQTT_PROP_CONTENT_TYPE:
        case MQTT_PROP_RESPONSE_TOPIC:
        case MQTT_PROP_ASSIGNED_CLIENT_ID:
        case MQTT_PROP_AUTH_METHOD:
        case MQTT_PROP_RESPONSE_INFO:
        case MQTT_PROP_SERVER_REFERENCE:
        case MQTT_PROP_REASON_STRING:
            return MQTT_PTYPE_UTF8;

        case MQTT_PROP_CORRELATION_DATA:
        case MQTT_PROP_AUTH_DATA:
            return MQTT_PTYPE_BINARY;

        case MQTT_PROP_USER_PROPERTY:
            return MQTT_PTYPE_UTF8_PAIR;

        default:
            return MQTT_PTYPE_UNKNOWN;
    }
}

static int32_t mqtt_prop_step(const BYTE *buf, uint32_t len, uint32_t *pos,
                              uint32_t *out_id, uint32_t *out_type,
                              uint32_t *out_u32,
                              uint32_t *out_str_off, uint32_t *out_str_len,
                              uint32_t *out_val_off, uint32_t *out_val_len) {
    uint32_t prop_id = 0;
    uint32_t used = 0;
    uint32_t ptype;
    int32_t rc;

    if (*pos >= len) {
        return MQTT_ERR_NO_MORE_PROPS;
    }
    rc = mqtt_vbi_decode_internal(buf + *pos, len - *pos, &prop_id, &used);
    if (rc != MQTT_OK) {
        return rc;
    }
    *pos += used;

    ptype = mqtt_prop_type_internal(prop_id);
    if (ptype == MQTT_PTYPE_UNKNOWN) {
        return MQTT_ERR_BAD_PROP_ID;
    }

    *out_id = prop_id;
    *out_type = ptype;
    *out_u32 = 0;
    *out_str_off = 0;
    *out_str_len = 0;
    *out_val_off = 0;
    *out_val_len = 0;

    switch (ptype) {
        case MQTT_PTYPE_BYTE:
            if (*pos + 1u > len) {
                return MQTT_ERR_TRUNCATED;
            }
            *out_u32 = (uint32_t)buf[*pos];
            *pos += 1u;
            return MQTT_OK;
        case MQTT_PTYPE_U16:
            if (*pos + 2u > len) {
                return MQTT_ERR_TRUNCATED;
            }
            *out_u32 = (uint32_t)mqtt_read_u16_be(buf + *pos);
            *pos += 2u;
            return MQTT_OK;
        case MQTT_PTYPE_U32:
            if (*pos + 4u > len) {
                return MQTT_ERR_TRUNCATED;
            }
            *out_u32 = mqtt_read_u32_be(buf + *pos);
            *pos += 4u;
            return MQTT_OK;
        case MQTT_PTYPE_VBI: {
            uint32_t v = 0;
            uint32_t u = 0;
            rc = mqtt_vbi_decode_internal(buf + *pos, len - *pos, &v, &u);
            if (rc != MQTT_OK) {
                return rc;
            }
            *out_u32 = v;
            *pos += u;
            return MQTT_OK;
        }
        case MQTT_PTYPE_UTF8:
            return mqtt_read_utf8_internal(buf, len, pos, out_str_off, out_str_len);
        case MQTT_PTYPE_BINARY:
            return mqtt_read_bin_internal(buf, len, pos, out_str_off, out_str_len);
        case MQTT_PTYPE_UTF8_PAIR:
            rc = mqtt_read_utf8_internal(buf, len, pos, out_str_off, out_str_len);
            if (rc != MQTT_OK) {
                return rc;
            }
            return mqtt_read_utf8_internal(buf, len, pos, out_val_off, out_val_len);
        default:
            return MQTT_ERR_BAD_PROP_ID;
    }
}

static int32_t mqtt_props_validate_internal(const BYTE *buf, uint32_t len) {
    uint32_t pos = 0;
    uint32_t id, ty, u32, so, sl, vo, vl;
    while (pos < len) {
        int32_t rc = mqtt_prop_step(buf, len, &pos, &id, &ty, &u32, &so, &sl, &vo, &vl);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    return MQTT_OK;
}

static int32_t mqtt_read_props_section(const BYTE *buf, uint32_t end, uint32_t *pos,
                                       uint32_t *out_off, uint32_t *out_len) {
    uint32_t plen = 0;
    uint32_t used = 0;
    int32_t rc;

    if (*pos >= end) {
        return MQTT_ERR_TRUNCATED;
    }
    rc = mqtt_vbi_decode_internal(buf + *pos, end - *pos, &plen, &used);
    if (rc != MQTT_OK) {
        return rc;
    }
    *pos += used;
    if (*pos + plen > end) {
        return MQTT_ERR_BAD_PROP_LEN;
    }
    rc = mqtt_props_validate_internal(buf + *pos, plen);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (out_off != NULL) {
        *out_off = *pos;
    }
    if (out_len != NULL) {
        *out_len = plen;
    }
    *pos += plen;
    return MQTT_OK;
}

static int32_t mqtt_write_props_section(BYTE *out, uint32_t cap, uint32_t *pos,
                                        const BYTE *props, uint32_t props_len) {
    int32_t vlen;
    if (props == NULL && props_len > 0u) {
        return MQTT_ERR_NULL;
    }
    if (props_len > 0u) {
        int32_t rc = mqtt_props_validate_internal(props, props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    vlen = mqtt_vbi_encode_internal(props_len, out + *pos, (cap > *pos) ? (cap - *pos) : 0u);
    if (vlen < 0) {
        return vlen;
    }
    *pos += (uint32_t)vlen;
    if (*pos + props_len > cap) {
        return MQTT_ERR_BUF_FULL;
    }
    if (props_len > 0u) {
        mqtt_copy(out + *pos, props, props_len);
        *pos += props_len;
    }
    return MQTT_OK;
}

/* ---- Internal topic validation and wildcard matching ---- */

static int32_t mqtt_validate_topic_name_internal(const BYTE *topic, uint32_t len) {
    uint32_t i;
    if (topic == NULL) {
        return MQTT_ERR_NULL;
    }
    if (len == 0u) {
        return MQTT_ERR_BAD_TOPIC;
    }
    if (len > MQTT_MAX_STR_LEN) {
        return MQTT_ERR_STR_TOO_LONG;
    }
    if (mqtt_validate_utf8_internal(topic, len) != MQTT_OK) {
        return MQTT_ERR_BAD_UTF8;
    }
    for (i = 0; i < len; i++) {
        if (topic[i] == '+' || topic[i] == '#') {
            return MQTT_ERR_BAD_TOPIC;
        }
    }
    return MQTT_OK;
}

static int32_t mqtt_validate_topic_filter_internal(const BYTE *filter, uint32_t len) {
    uint32_t i;
    if (filter == NULL) {
        return MQTT_ERR_NULL;
    }
    if (len == 0u) {
        return MQTT_ERR_BAD_FILTER;
    }
    if (len > MQTT_MAX_STR_LEN) {
        return MQTT_ERR_STR_TOO_LONG;
    }
    if (mqtt_validate_utf8_internal(filter, len) != MQTT_OK) {
        return MQTT_ERR_BAD_UTF8;
    }
    for (i = 0; i < len; i++) {
        if (filter[i] == '+') {
            if (i > 0u && filter[i - 1u] != '/') {
                return MQTT_ERR_BAD_FILTER;
            }
            if (i + 1u < len && filter[i + 1u] != '/') {
                return MQTT_ERR_BAD_FILTER;
            }
        } else if (filter[i] == '#') {
            if (i > 0u && filter[i - 1u] != '/') {
                return MQTT_ERR_BAD_FILTER;
            }
            if (i + 1u != len) {
                return MQTT_ERR_BAD_FILTER;
            }
        }
    }
    return MQTT_OK;
}

/* Finish a fixed-header + body packet inside out[0..cap] using g_scratch_buf */
static int32_t mqtt_emit_packet(uint32_t pkt_type, uint32_t flags,
                                const BYTE *body, uint32_t body_len,
                                BYTE *out, uint32_t cap) {
    BYTE hdr[5];
    int32_t hdr_len;
    if (out == NULL) {
        return MQTT_ERR_NULL;
    }
    hdr_len = mqtt_fixed_header_pack_internal(pkt_type, flags, body_len, hdr, 5u);
    if (hdr_len < 0) {
        return hdr_len;
    }
    if ((uint32_t)hdr_len + body_len > cap) {
        return MQTT_ERR_BUF_FULL;
    }
    mqtt_copy(out, hdr, (uint32_t)hdr_len);
    if (body_len > 0u) {
        mqtt_copy(out + hdr_len, body, body_len);
    }
    return hdr_len + (int32_t)body_len;
}

/* ---- Exported buffer and metadata accessors ---- */

WASM_EXPORT uint32_t mqtt_abi_version(void) {
    return MQTT_ABI_VERSION;
}

WASM_EXPORT BYTE *mqtt_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t mqtt_get_io_buf_size(void) {
    return MQTT_IO_BUF_SIZE;
}

WASM_EXPORT BYTE *mqtt_get_scratch_buf(void) {
    return g_scratch_buf;
}

WASM_EXPORT uint32_t mqtt_get_scratch_buf_size(void) {
    return MQTT_SCRATCH_BUF_SIZE;
}

WASM_EXPORT uint32_t mqtt_get_last_value_u32(void) { return g_last_value_u32; }
WASM_EXPORT uint32_t mqtt_get_last_bytes_consumed(void) { return g_last_bytes_consumed; }
WASM_EXPORT uint32_t mqtt_get_last_pkt_type(void) { return g_last_pkt_type; }
WASM_EXPORT uint32_t mqtt_get_last_pkt_flags(void) { return g_last_pkt_flags; }
WASM_EXPORT uint32_t mqtt_get_last_rem_len(void) { return g_last_rem_len; }
WASM_EXPORT uint32_t mqtt_get_last_hdr_len(void) { return g_last_hdr_len; }
WASM_EXPORT uint32_t mqtt_get_last_proto_level(void) { return g_last_proto_level; }
WASM_EXPORT uint32_t mqtt_get_last_connect_flags(void) { return g_last_connect_flags; }
WASM_EXPORT uint32_t mqtt_get_last_keep_alive(void) { return g_last_keep_alive; }
WASM_EXPORT uint32_t mqtt_get_last_packet_id(void) { return g_last_packet_id; }
WASM_EXPORT uint32_t mqtt_get_last_reason_code(void) { return g_last_reason_code; }
WASM_EXPORT uint32_t mqtt_get_last_ack_flags(void) { return g_last_ack_flags; }
WASM_EXPORT uint32_t mqtt_get_last_qos(void) { return g_last_qos; }
WASM_EXPORT uint32_t mqtt_get_last_dup(void) { return g_last_dup; }
WASM_EXPORT uint32_t mqtt_get_last_retain(void) { return g_last_retain; }

WASM_EXPORT uint32_t mqtt_get_slice_client_id_off(void) { return g_slice_client_id_off; }
WASM_EXPORT uint32_t mqtt_get_slice_client_id_len(void) { return g_slice_client_id_len; }
WASM_EXPORT uint32_t mqtt_get_slice_will_topic_off(void) { return g_slice_will_topic_off; }
WASM_EXPORT uint32_t mqtt_get_slice_will_topic_len(void) { return g_slice_will_topic_len; }
WASM_EXPORT uint32_t mqtt_get_slice_will_payload_off(void) { return g_slice_will_payload_off; }
WASM_EXPORT uint32_t mqtt_get_slice_will_payload_len(void) { return g_slice_will_payload_len; }
WASM_EXPORT uint32_t mqtt_get_slice_username_off(void) { return g_slice_username_off; }
WASM_EXPORT uint32_t mqtt_get_slice_username_len(void) { return g_slice_username_len; }
WASM_EXPORT uint32_t mqtt_get_slice_password_off(void) { return g_slice_password_off; }
WASM_EXPORT uint32_t mqtt_get_slice_password_len(void) { return g_slice_password_len; }
WASM_EXPORT uint32_t mqtt_get_slice_props_off(void) { return g_slice_props_off; }
WASM_EXPORT uint32_t mqtt_get_slice_props_len(void) { return g_slice_props_len; }
WASM_EXPORT uint32_t mqtt_get_slice_topic_off(void) { return g_slice_topic_off; }
WASM_EXPORT uint32_t mqtt_get_slice_topic_len(void) { return g_slice_topic_len; }
WASM_EXPORT uint32_t mqtt_get_slice_payload_off(void) { return g_slice_payload_off; }
WASM_EXPORT uint32_t mqtt_get_slice_payload_len(void) { return g_slice_payload_len; }
WASM_EXPORT uint32_t mqtt_get_slice_items_off(void) { return g_slice_items_off; }
WASM_EXPORT uint32_t mqtt_get_slice_items_len(void) { return g_slice_items_len; }
WASM_EXPORT uint32_t mqtt_get_slice_items_count(void) { return g_slice_items_count; }

/* ---- Exported variable byte integer API ---- */

WASM_EXPORT uint32_t mqtt_vbi_size(uint32_t value) {
    return (value <= MQTT_VBI_MAX) ? mqtt_vbi_size_internal(value) : 0u;
}

WASM_EXPORT int32_t mqtt_vbi_encode(uint32_t value, BYTE *out, uint32_t cap) {
    return mqtt_vbi_encode_internal(value, out, cap);
}

WASM_EXPORT int32_t mqtt_vbi_decode(const BYTE *buf, uint32_t len) {
    uint32_t value = 0;
    uint32_t used = 0;
    int32_t rc = mqtt_vbi_decode_internal(buf, len, &value, &used);
    if (rc == MQTT_OK) {
        g_last_value_u32 = value;
        g_last_bytes_consumed = used;
    }
    return rc;
}

/* ---- Exported fixed header API ---- */

WASM_EXPORT int32_t mqtt_fixed_header_pack(uint32_t pkt_type, uint32_t flags,
                                           uint32_t rem_len, BYTE *out, uint32_t cap) {
    return mqtt_fixed_header_pack_internal(pkt_type, flags, rem_len, out, cap);
}

WASM_EXPORT int32_t mqtt_fixed_header_unpack(const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    int32_t rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc == MQTT_OK) {
        g_last_pkt_type = pt;
        g_last_pkt_flags = fl;
        g_last_rem_len = rl;
        g_last_hdr_len = hl;
        g_last_bytes_consumed = hl;
    }
    return rc;
}

/* ---- Exported UTF-8 and binary string API ---- */

WASM_EXPORT int32_t mqtt_utf8_validate(const BYTE *buf, uint32_t len) {
    return mqtt_validate_utf8_internal(buf, len);
}

WASM_EXPORT int32_t mqtt_utf8_encode(const BYTE *str, uint32_t len, BYTE *out, uint32_t cap) {
    uint32_t pos = 0;
    int32_t rc;
    if (out == NULL) {
        return MQTT_ERR_NULL;
    }
    rc = mqtt_write_utf8_internal(out, cap, &pos, str, len);
    return (rc == MQTT_OK) ? (int32_t)pos : rc;
}

WASM_EXPORT int32_t mqtt_utf8_decode(const BYTE *buf, uint32_t len) {
    uint32_t pos = 0;
    uint32_t off = 0, slen = 0;
    int32_t rc;
    if (buf == NULL) {
        return MQTT_ERR_NULL;
    }
    rc = mqtt_read_utf8_internal(buf, len, &pos, &off, &slen);
    if (rc == MQTT_OK) {
        g_slice_payload_off = off;
        g_slice_payload_len = slen;
        g_last_bytes_consumed = pos;
    }
    return rc;
}

/* ---- Exported PINGREQ / PINGRESP ---- */

WASM_EXPORT int32_t mqtt_encode_pingreq(BYTE *out, uint32_t cap) {
    return mqtt_emit_packet(MQTT_PKT_PINGREQ, 0x00u, NULL, 0u, out, cap);
}

WASM_EXPORT int32_t mqtt_encode_pingresp(BYTE *out, uint32_t cap) {
    return mqtt_emit_packet(MQTT_PKT_PINGRESP, 0x00u, NULL, 0u, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_pingreq(const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    int32_t rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_PINGREQ) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (rl != 0u) {
        return MQTT_ERR_TRAILING_BYTES;
    }
    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = hl;
    return MQTT_OK;
}

WASM_EXPORT int32_t mqtt_decode_pingresp(const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    int32_t rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_PINGRESP) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (rl != 0u) {
        return MQTT_ERR_TRAILING_BYTES;
    }
    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = hl;
    return MQTT_OK;
}

/* ---- Exported CONNECT / CONNACK ---- */

WASM_EXPORT int32_t mqtt_encode_connect(
    uint32_t proto_level,
    uint32_t connect_flags,
    uint32_t keep_alive,
    const BYTE *client_id, uint32_t client_id_len,
    const BYTE *will_topic, uint32_t will_topic_len,
    const BYTE *will_payload, uint32_t will_payload_len,
    const BYTE *username, uint32_t username_len,
    const BYTE *password, uint32_t password_len,
    const BYTE *props, uint32_t props_len,
    BYTE *out, uint32_t cap
) {
    static const BYTE proto_name[4] = { 'M', 'Q', 'T', 'T' };
    uint32_t pos = 0;
    int32_t rc;

    if (proto_level != MQTT_PROTO_V311 && proto_level != MQTT_PROTO_V50) {
        return MQTT_ERR_BAD_PROTO;
    }
    if ((connect_flags & 0x01u) != 0u || connect_flags > 0xFFu) {
        return MQTT_ERR_RESERVED_BIT;
    }
    if ((connect_flags & MQTT_CONNECT_WILL) != 0u) {
        uint32_t wqos = (connect_flags & MQTT_CONNECT_WILL_QOS_M) >> MQTT_CONNECT_WILL_QOS_S;
        if (wqos == 3u) {
            return MQTT_ERR_BAD_QOS;
        }
    } else {
        if ((connect_flags & (MQTT_CONNECT_WILL_QOS_M | MQTT_CONNECT_WILL_RET)) != 0u) {
            return MQTT_ERR_BAD_FLAGS;
        }
    }
    if (proto_level == MQTT_PROTO_V311 &&
        (connect_flags & MQTT_CONNECT_PASS) != 0u &&
        (connect_flags & MQTT_CONNECT_USER) == 0u) {
        return MQTT_ERR_BAD_FLAGS;
    }

    rc = mqtt_write_utf8_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, proto_name, 4u);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pos + 4u > MQTT_SCRATCH_BUF_SIZE) {
        return MQTT_ERR_BUF_FULL;
    }
    g_scratch_buf[pos++] = (BYTE)proto_level;
    g_scratch_buf[pos++] = (BYTE)connect_flags;
    mqtt_write_u16_be(g_scratch_buf + pos, (uint16_t)keep_alive);
    pos += 2u;

    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    rc = mqtt_write_utf8_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, client_id, client_id_len);
    if (rc != MQTT_OK) {
        return rc;
    }

    if ((connect_flags & MQTT_CONNECT_WILL) != 0u) {
        if (proto_level == MQTT_PROTO_V50) {
            /* Will properties: empty section for base encoder */
            rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, NULL, 0u);
            if (rc != MQTT_OK) {
                return rc;
            }
        }
        rc = mqtt_write_utf8_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, will_topic, will_topic_len);
        if (rc != MQTT_OK) {
            return rc;
        }
        rc = mqtt_write_bin_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, will_payload, will_payload_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    if ((connect_flags & MQTT_CONNECT_USER) != 0u) {
        rc = mqtt_write_utf8_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, username, username_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    if ((connect_flags & MQTT_CONNECT_PASS) != 0u) {
        rc = mqtt_write_bin_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, password, password_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    return mqtt_emit_packet(MQTT_PKT_CONNECT, 0x00u, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_connect(const BYTE *buf, uint32_t len) {
    static const BYTE proto_mqtt[4] = { 'M', 'Q', 'T', 'T' };
    static const BYTE proto_mqisdp[6] = { 'M', 'Q', 'I', 's', 'd', 'p' };
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t pos, end;
    uint32_t pname_off = 0, pname_len = 0;
    uint32_t plevel, cflags, keep_alive;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_CONNECT) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }

    pos = hl;
    end = hl + rl;

    rc = mqtt_read_utf8_internal(buf, end, &pos, &pname_off, &pname_len);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pos + 4u > end) {
        return MQTT_ERR_TRUNCATED;
    }
    plevel = (uint32_t)buf[pos++];
    cflags = (uint32_t)buf[pos++];
    keep_alive = (uint32_t)mqtt_read_u16_be(buf + pos);
    pos += 2u;

    if (pname_len == 4u && mqtt_mem_eq(buf + pname_off, proto_mqtt, 4u)) {
        if (plevel != MQTT_PROTO_V311 && plevel != MQTT_PROTO_V50) {
            return MQTT_ERR_BAD_PROTO;
        }
    } else if (pname_len == 6u && mqtt_mem_eq(buf + pname_off, proto_mqisdp, 6u)) {
        if (plevel != MQTT_PROTO_V31) {
            return MQTT_ERR_BAD_PROTO;
        }
    } else {
        return MQTT_ERR_BAD_PROTO;
    }

    if ((cflags & 0x01u) != 0u) {
        return MQTT_ERR_RESERVED_BIT;
    }
    if ((cflags & MQTT_CONNECT_WILL) != 0u) {
        uint32_t wqos = (cflags & MQTT_CONNECT_WILL_QOS_M) >> MQTT_CONNECT_WILL_QOS_S;
        if (wqos == 3u) {
            return MQTT_ERR_BAD_QOS;
        }
    } else {
        if ((cflags & (MQTT_CONNECT_WILL_QOS_M | MQTT_CONNECT_WILL_RET)) != 0u) {
            return MQTT_ERR_BAD_FLAGS;
        }
    }
    if (plevel != MQTT_PROTO_V50 &&
        (cflags & MQTT_CONNECT_PASS) != 0u &&
        (cflags & MQTT_CONNECT_USER) == 0u) {
        return MQTT_ERR_BAD_FLAGS;
    }

    if (plevel == MQTT_PROTO_V50) {
        rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    rc = mqtt_read_utf8_internal(buf, end, &pos, &g_slice_client_id_off, &g_slice_client_id_len);
    if (rc != MQTT_OK) {
        return rc;
    }

    if ((cflags & MQTT_CONNECT_WILL) != 0u) {
        if (plevel == MQTT_PROTO_V50) {
            uint32_t wp_off = 0, wp_len = 0;
            rc = mqtt_read_props_section(buf, end, &pos, &wp_off, &wp_len);
            if (rc != MQTT_OK) {
                return rc;
            }
        }
        rc = mqtt_read_utf8_internal(buf, end, &pos, &g_slice_will_topic_off, &g_slice_will_topic_len);
        if (rc != MQTT_OK) {
            return rc;
        }
        rc = mqtt_read_bin_internal(buf, end, &pos, &g_slice_will_payload_off, &g_slice_will_payload_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    if ((cflags & MQTT_CONNECT_USER) != 0u) {
        rc = mqtt_read_utf8_internal(buf, end, &pos, &g_slice_username_off, &g_slice_username_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    if ((cflags & MQTT_CONNECT_PASS) != 0u) {
        rc = mqtt_read_bin_internal(buf, end, &pos, &g_slice_password_off, &g_slice_password_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    if (pos != end) {
        return MQTT_ERR_TRAILING_BYTES;
    }

    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_proto_level = plevel;
    g_last_connect_flags = cflags;
    g_last_keep_alive = keep_alive;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

WASM_EXPORT int32_t mqtt_encode_connack(
    uint32_t proto_level,
    uint32_t ack_flags,
    uint32_t reason_code,
    const BYTE *props, uint32_t props_len,
    BYTE *out, uint32_t cap
) {
    uint32_t pos = 0;
    if (proto_level != MQTT_PROTO_V311 && proto_level != MQTT_PROTO_V50) {
        return MQTT_ERR_BAD_PROTO;
    }
    if ((ack_flags & 0xFEu) != 0u) {
        return MQTT_ERR_RESERVED_BIT;
    }
    g_scratch_buf[pos++] = (BYTE)ack_flags;
    g_scratch_buf[pos++] = (BYTE)(reason_code & 0xFFu);
    if (proto_level == MQTT_PROTO_V50) {
        int32_t rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    return mqtt_emit_packet(MQTT_PKT_CONNACK, 0x00u, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_connack(uint32_t proto_level, const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t pos, end;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_CONNACK) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }
    if (rl < 2u) {
        return MQTT_ERR_TRUNCATED;
    }

    pos = hl;
    end = hl + rl;
    g_last_ack_flags = (uint32_t)buf[pos++];
    if ((g_last_ack_flags & 0xFEu) != 0u) {
        return MQTT_ERR_RESERVED_BIT;
    }
    g_last_reason_code = (uint32_t)buf[pos++];

    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    if (pos != end) {
        return MQTT_ERR_TRAILING_BYTES;
    }

    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

/* ---- Exported PUBLISH ---- */

WASM_EXPORT int32_t mqtt_encode_publish(
    uint32_t proto_level,
    uint32_t dup, uint32_t qos, uint32_t retain,
    const BYTE *topic, uint32_t topic_len,
    uint32_t packet_id,
    const BYTE *props, uint32_t props_len,
    const BYTE *payload, uint32_t payload_len,
    BYTE *out, uint32_t cap
) {
    uint32_t pos = 0;
    uint32_t flags;
    int32_t rc;

    if (proto_level != MQTT_PROTO_V311 && proto_level != MQTT_PROTO_V50) {
        return MQTT_ERR_BAD_PROTO;
    }
    if (qos > 2u) {
        return MQTT_ERR_BAD_QOS;
    }
    if (qos == 0u && dup != 0u) {
        return MQTT_ERR_BAD_FLAGS;
    }
    if (qos > 0u && (packet_id == 0u || packet_id > 65535u)) {
        return MQTT_ERR_BAD_PKT_ID;
    }
    rc = mqtt_validate_topic_name_internal(topic, topic_len);
    if (rc != MQTT_OK) {
        return rc;
    }

    rc = mqtt_write_utf8_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, topic, topic_len);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (qos > 0u) {
        if (pos + 2u > MQTT_SCRATCH_BUF_SIZE) {
            return MQTT_ERR_BUF_FULL;
        }
        mqtt_write_u16_be(g_scratch_buf + pos, (uint16_t)packet_id);
        pos += 2u;
    }
    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    if (payload == NULL && payload_len > 0u) {
        return MQTT_ERR_NULL;
    }
    if (pos + payload_len > MQTT_SCRATCH_BUF_SIZE) {
        return MQTT_ERR_BUF_FULL;
    }
    if (payload_len > 0u) {
        mqtt_copy(g_scratch_buf + pos, payload, payload_len);
        pos += payload_len;
    }

    flags = ((dup ? 1u : 0u) << 3) | ((qos & 0x03u) << 1) | (retain ? 1u : 0u);
    return mqtt_emit_packet(MQTT_PKT_PUBLISH, flags, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_publish(uint32_t proto_level, const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t dup, qos, retain;
    uint32_t pos, end;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_PUBLISH) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }

    dup = (fl >> 3) & 0x01u;
    qos = (fl >> 1) & 0x03u;
    retain = fl & 0x01u;
    pos = hl;
    end = hl + rl;

    rc = mqtt_read_utf8_internal(buf, end, &pos, &g_slice_topic_off, &g_slice_topic_len);
    if (rc != MQTT_OK) {
        return rc;
    }
    rc = mqtt_validate_topic_name_internal(buf + g_slice_topic_off, g_slice_topic_len);
    if (rc != MQTT_OK) {
        return rc;
    }

    g_last_packet_id = 0;
    if (qos > 0u) {
        if (pos + 2u > end) {
            return MQTT_ERR_TRUNCATED;
        }
        g_last_packet_id = (uint32_t)mqtt_read_u16_be(buf + pos);
        pos += 2u;
        if (g_last_packet_id == 0u) {
            return MQTT_ERR_BAD_PKT_ID;
        }
    }

    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    g_slice_payload_off = pos;
    g_slice_payload_len = end - pos;

    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_dup = dup;
    g_last_qos = qos;
    g_last_retain = retain;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

/* ---- Exported PUBACK / PUBREC / PUBREL / PUBCOMP ---- */

WASM_EXPORT int32_t mqtt_encode_pub_ack(
    uint32_t pkt_type,
    uint32_t proto_level,
    uint32_t packet_id,
    uint32_t reason_code,
    const BYTE *props, uint32_t props_len,
    BYTE *out, uint32_t cap
) {
    uint32_t flags = (pkt_type == MQTT_PKT_PUBREL) ? MQTT_FLAG_PUBREL : 0x00u;
    uint32_t pos = 0;

    if (pkt_type != MQTT_PKT_PUBACK && pkt_type != MQTT_PKT_PUBREC &&
        pkt_type != MQTT_PKT_PUBREL && pkt_type != MQTT_PKT_PUBCOMP) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (packet_id == 0u || packet_id > 65535u) {
        return MQTT_ERR_BAD_PKT_ID;
    }
    mqtt_write_u16_be(g_scratch_buf + pos, (uint16_t)packet_id);
    pos += 2u;

    if (proto_level == MQTT_PROTO_V50 && (reason_code != 0u || props_len > 0u)) {
        g_scratch_buf[pos++] = (BYTE)(reason_code & 0xFFu);
        if (props_len > 0u) {
            int32_t rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
            if (rc != MQTT_OK) {
                return rc;
            }
        }
    }
    return mqtt_emit_packet(pkt_type, flags, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_pub_ack(uint32_t proto_level, const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t pos, end;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_PUBACK && pt != MQTT_PKT_PUBREC &&
        pt != MQTT_PKT_PUBREL && pt != MQTT_PKT_PUBCOMP) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }
    if (rl < 2u) {
        return MQTT_ERR_TRUNCATED;
    }

    pos = hl;
    end = hl + rl;
    g_last_packet_id = (uint32_t)mqtt_read_u16_be(buf + pos);
    pos += 2u;
    if (g_last_packet_id == 0u) {
        return MQTT_ERR_BAD_PKT_ID;
    }

    g_last_reason_code = 0;
    if (proto_level == MQTT_PROTO_V50) {
        if (pos < end) {
            g_last_reason_code = (uint32_t)buf[pos++];
        }
        if (pos < end) {
            rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
            if (rc != MQTT_OK) {
                return rc;
            }
        }
    }
    if (pos != end) {
        return MQTT_ERR_TRAILING_BYTES;
    }

    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

/* ---- Exported SUBSCRIBE / SUBACK ---- */

WASM_EXPORT int32_t mqtt_encode_subscribe_single(
    uint32_t proto_level,
    uint32_t packet_id,
    const BYTE *filter, uint32_t filter_len,
    uint32_t options,
    const BYTE *props, uint32_t props_len,
    BYTE *out, uint32_t cap
) {
    uint32_t pos = 0;
    int32_t rc;

    if (proto_level != MQTT_PROTO_V311 && proto_level != MQTT_PROTO_V50) {
        return MQTT_ERR_BAD_PROTO;
    }
    if (packet_id == 0u || packet_id > 65535u) {
        return MQTT_ERR_BAD_PKT_ID;
    }
    rc = mqtt_validate_topic_filter_internal(filter, filter_len);
    if (rc != MQTT_OK) {
        return rc;
    }
    if ((options & 0x03u) == 3u) {
        return MQTT_ERR_BAD_QOS;
    }
    if (proto_level == MQTT_PROTO_V311 && (options & 0xFCu) != 0u) {
        return MQTT_ERR_RESERVED_BIT;
    }
    if (proto_level == MQTT_PROTO_V50) {
        if ((options & 0xC0u) != 0u) {
            return MQTT_ERR_RESERVED_BIT;
        }
        if (((options >> 4) & 0x03u) == 3u) {
            return MQTT_ERR_BAD_FLAGS;
        }
    }

    mqtt_write_u16_be(g_scratch_buf + pos, (uint16_t)packet_id);
    pos += 2u;
    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    rc = mqtt_write_utf8_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, filter, filter_len);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pos + 1u > MQTT_SCRATCH_BUF_SIZE) {
        return MQTT_ERR_BUF_FULL;
    }
    g_scratch_buf[pos++] = (BYTE)(options & 0xFFu);

    return mqtt_emit_packet(MQTT_PKT_SUBSCRIBE, MQTT_FLAG_SUBSCRIBE, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_subscribe(uint32_t proto_level, const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t pos, end;
    uint32_t count = 0;
    uint32_t items_off;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_SUBSCRIBE) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }
    if (rl < 2u) {
        return MQTT_ERR_TRUNCATED;
    }

    pos = hl;
    end = hl + rl;
    g_last_packet_id = (uint32_t)mqtt_read_u16_be(buf + pos);
    pos += 2u;
    if (g_last_packet_id == 0u) {
        return MQTT_ERR_BAD_PKT_ID;
    }

    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    items_off = pos;
    while (pos < end) {
        uint32_t foff = 0, flen = 0;
        uint32_t opts;
        rc = mqtt_read_utf8_internal(buf, end, &pos, &foff, &flen);
        if (rc != MQTT_OK) {
            return rc;
        }
        rc = mqtt_validate_topic_filter_internal(buf + foff, flen);
        if (rc != MQTT_OK) {
            return rc;
        }
        if (pos >= end) {
            return MQTT_ERR_TRUNCATED;
        }
        opts = (uint32_t)buf[pos++];
        if ((opts & 0x03u) == 3u) {
            return MQTT_ERR_BAD_QOS;
        }
        if (proto_level == MQTT_PROTO_V311 && (opts & 0xFCu) != 0u) {
            return MQTT_ERR_RESERVED_BIT;
        }
        if (proto_level == MQTT_PROTO_V50) {
            if ((opts & 0xC0u) != 0u) {
                return MQTT_ERR_RESERVED_BIT;
            }
            if (((opts >> 4) & 0x03u) == 3u) {
                return MQTT_ERR_BAD_FLAGS;
            }
        }
        if (count == 0u) {
            g_slice_topic_off = foff;
            g_slice_topic_len = flen;
            g_last_qos = opts & 0x03u;
        }
        count++;
    }
    if (count == 0u) {
        return MQTT_ERR_EMPTY_LIST;
    }

    g_slice_items_off = items_off;
    g_slice_items_len = end - items_off;
    g_slice_items_count = count;
    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

WASM_EXPORT int32_t mqtt_encode_suback(
    uint32_t proto_level,
    uint32_t packet_id,
    const BYTE *codes, uint32_t codes_len,
    const BYTE *props, uint32_t props_len,
    BYTE *out, uint32_t cap
) {
    uint32_t pos = 0;

    if (proto_level != MQTT_PROTO_V311 && proto_level != MQTT_PROTO_V50) {
        return MQTT_ERR_BAD_PROTO;
    }
    if (packet_id == 0u || packet_id > 65535u) {
        return MQTT_ERR_BAD_PKT_ID;
    }
    if (codes == NULL || codes_len == 0u) {
        return MQTT_ERR_EMPTY_LIST;
    }
    mqtt_write_u16_be(g_scratch_buf + pos, (uint16_t)packet_id);
    pos += 2u;
    if (proto_level == MQTT_PROTO_V50) {
        int32_t rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    if (pos + codes_len > MQTT_SCRATCH_BUF_SIZE) {
        return MQTT_ERR_BUF_FULL;
    }
    mqtt_copy(g_scratch_buf + pos, codes, codes_len);
    pos += codes_len;

    return mqtt_emit_packet(MQTT_PKT_SUBACK, 0x00u, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_suback(uint32_t proto_level, const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t pos, end;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_SUBACK) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }
    if (rl < 2u) {
        return MQTT_ERR_TRUNCATED;
    }

    pos = hl;
    end = hl + rl;
    g_last_packet_id = (uint32_t)mqtt_read_u16_be(buf + pos);
    pos += 2u;
    if (g_last_packet_id == 0u) {
        return MQTT_ERR_BAD_PKT_ID;
    }

    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    if (pos >= end) {
        return MQTT_ERR_EMPTY_LIST;
    }

    g_slice_items_off = pos;
    g_slice_items_len = end - pos;
    g_slice_items_count = end - pos;
    g_last_reason_code = (uint32_t)buf[pos];
    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

/* ---- Exported UNSUBSCRIBE / UNSUBACK ---- */

WASM_EXPORT int32_t mqtt_encode_unsubscribe_single(
    uint32_t proto_level,
    uint32_t packet_id,
    const BYTE *filter, uint32_t filter_len,
    const BYTE *props, uint32_t props_len,
    BYTE *out, uint32_t cap
) {
    uint32_t pos = 0;
    int32_t rc;

    if (proto_level != MQTT_PROTO_V311 && proto_level != MQTT_PROTO_V50) {
        return MQTT_ERR_BAD_PROTO;
    }
    if (packet_id == 0u || packet_id > 65535u) {
        return MQTT_ERR_BAD_PKT_ID;
    }
    rc = mqtt_validate_topic_filter_internal(filter, filter_len);
    if (rc != MQTT_OK) {
        return rc;
    }

    mqtt_write_u16_be(g_scratch_buf + pos, (uint16_t)packet_id);
    pos += 2u;
    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }
    rc = mqtt_write_utf8_internal(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, filter, filter_len);
    if (rc != MQTT_OK) {
        return rc;
    }

    return mqtt_emit_packet(MQTT_PKT_UNSUBSCRIBE, MQTT_FLAG_UNSUBSCRIBE, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_unsubscribe(uint32_t proto_level, const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t pos, end;
    uint32_t count = 0;
    uint32_t items_off;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_UNSUBSCRIBE) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }
    if (rl < 2u) {
        return MQTT_ERR_TRUNCATED;
    }

    pos = hl;
    end = hl + rl;
    g_last_packet_id = (uint32_t)mqtt_read_u16_be(buf + pos);
    pos += 2u;
    if (g_last_packet_id == 0u) {
        return MQTT_ERR_BAD_PKT_ID;
    }

    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
    }

    items_off = pos;
    while (pos < end) {
        uint32_t foff = 0, flen = 0;
        rc = mqtt_read_utf8_internal(buf, end, &pos, &foff, &flen);
        if (rc != MQTT_OK) {
            return rc;
        }
        rc = mqtt_validate_topic_filter_internal(buf + foff, flen);
        if (rc != MQTT_OK) {
            return rc;
        }
        if (count == 0u) {
            g_slice_topic_off = foff;
            g_slice_topic_len = flen;
        }
        count++;
    }
    if (count == 0u) {
        return MQTT_ERR_EMPTY_LIST;
    }

    g_slice_items_off = items_off;
    g_slice_items_len = end - items_off;
    g_slice_items_count = count;
    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

WASM_EXPORT int32_t mqtt_encode_unsuback(
    uint32_t proto_level,
    uint32_t packet_id,
    const BYTE *codes, uint32_t codes_len,
    const BYTE *props, uint32_t props_len,
    BYTE *out, uint32_t cap
) {
    uint32_t pos = 0;

    if (proto_level != MQTT_PROTO_V311 && proto_level != MQTT_PROTO_V50) {
        return MQTT_ERR_BAD_PROTO;
    }
    if (packet_id == 0u || packet_id > 65535u) {
        return MQTT_ERR_BAD_PKT_ID;
    }
    mqtt_write_u16_be(g_scratch_buf + pos, (uint16_t)packet_id);
    pos += 2u;
    if (proto_level == MQTT_PROTO_V50) {
        int32_t rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
        if (codes == NULL || codes_len == 0u) {
            return MQTT_ERR_EMPTY_LIST;
        }
        if (pos + codes_len > MQTT_SCRATCH_BUF_SIZE) {
            return MQTT_ERR_BUF_FULL;
        }
        mqtt_copy(g_scratch_buf + pos, codes, codes_len);
        pos += codes_len;
    }

    return mqtt_emit_packet(MQTT_PKT_UNSUBACK, 0x00u, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_unsuback(uint32_t proto_level, const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t pos, end;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_UNSUBACK) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }
    if (rl < 2u) {
        return MQTT_ERR_TRUNCATED;
    }

    pos = hl;
    end = hl + rl;
    g_last_packet_id = (uint32_t)mqtt_read_u16_be(buf + pos);
    pos += 2u;
    if (g_last_packet_id == 0u) {
        return MQTT_ERR_BAD_PKT_ID;
    }

    if (proto_level == MQTT_PROTO_V50) {
        rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
        if (rc != MQTT_OK) {
            return rc;
        }
        if (pos >= end) {
            return MQTT_ERR_EMPTY_LIST;
        }
        g_slice_items_off = pos;
        g_slice_items_len = end - pos;
        g_slice_items_count = end - pos;
        g_last_reason_code = (uint32_t)buf[pos];
        pos = end;
    } else if (pos != end) {
        return MQTT_ERR_TRAILING_BYTES;
    }

    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

/* ---- Exported DISCONNECT ---- */

WASM_EXPORT int32_t mqtt_encode_disconnect(
    uint32_t proto_level,
    uint32_t reason_code,
    const BYTE *props, uint32_t props_len,
    BYTE *out, uint32_t cap
) {
    uint32_t pos = 0;

    if (proto_level != MQTT_PROTO_V311 && proto_level != MQTT_PROTO_V50) {
        return MQTT_ERR_BAD_PROTO;
    }
    if (proto_level == MQTT_PROTO_V50 && (reason_code != 0u || props_len > 0u)) {
        g_scratch_buf[pos++] = (BYTE)(reason_code & 0xFFu);
        if (props_len > 0u) {
            int32_t rc = mqtt_write_props_section(g_scratch_buf, MQTT_SCRATCH_BUF_SIZE, &pos, props, props_len);
            if (rc != MQTT_OK) {
                return rc;
            }
        }
    }
    return mqtt_emit_packet(MQTT_PKT_DISCONNECT, 0x00u, g_scratch_buf, pos, out, cap);
}

WASM_EXPORT int32_t mqtt_decode_disconnect(uint32_t proto_level, const BYTE *buf, uint32_t len) {
    uint32_t pt = 0, fl = 0, rl = 0, hl = 0;
    uint32_t pos, end;
    int32_t rc;

    mqtt_reset_slices();
    rc = mqtt_fixed_header_unpack_internal(buf, len, &pt, &fl, &rl, &hl);
    if (rc != MQTT_OK) {
        return rc;
    }
    if (pt != MQTT_PKT_DISCONNECT) {
        return MQTT_ERR_BAD_PKT_TYPE;
    }
    if (hl + rl > len) {
        return MQTT_ERR_TRUNCATED;
    }

    pos = hl;
    end = hl + rl;
    g_last_reason_code = 0;

    if (proto_level == MQTT_PROTO_V311) {
        if (rl != 0u) {
            return MQTT_ERR_TRAILING_BYTES;
        }
    } else if (proto_level == MQTT_PROTO_V50) {
        if (pos < end) {
            g_last_reason_code = (uint32_t)buf[pos++];
        }
        if (pos < end) {
            rc = mqtt_read_props_section(buf, end, &pos, &g_slice_props_off, &g_slice_props_len);
            if (rc != MQTT_OK) {
                return rc;
            }
        }
        if (pos != end) {
            return MQTT_ERR_TRAILING_BYTES;
        }
    } else {
        return MQTT_ERR_BAD_PROTO;
    }

    g_last_pkt_type = pt;
    g_last_pkt_flags = fl;
    g_last_rem_len = rl;
    g_last_hdr_len = hl;
    g_last_bytes_consumed = end;
    return MQTT_OK;
}

/* ---- Exported MQTT 5.0 property walker API ---- */

WASM_EXPORT uint32_t mqtt_prop_type(uint32_t prop_id) {
    return mqtt_prop_type_internal(prop_id);
}

WASM_EXPORT int32_t mqtt_props_validate(const BYTE *buf, uint32_t len) {
    if (buf == NULL && len > 0u) {
        return MQTT_ERR_NULL;
    }
    return mqtt_props_validate_internal(buf, len);
}

WASM_EXPORT int32_t mqtt_prop_walker_init(const BYTE *buf, uint32_t len) {
    if (buf == NULL && len > 0u) {
        return MQTT_ERR_NULL;
    }
    g_pw_buf = buf;
    g_pw_len = len;
    g_pw_pos = 0;
    g_pw_last_id = 0;
    g_pw_last_type = 0;
    g_pw_last_u32 = 0;
    g_pw_last_str_off = 0;
    g_pw_last_str_len = 0;
    g_pw_last_val_off = 0;
    g_pw_last_val_len = 0;
    return MQTT_OK;
}

WASM_EXPORT int32_t mqtt_prop_walker_next(void) {
    if (g_pw_buf == NULL && g_pw_len > 0u) {
        return MQTT_ERR_NULL;
    }
    return mqtt_prop_step(
        g_pw_buf, g_pw_len, &g_pw_pos,
        &g_pw_last_id, &g_pw_last_type,
        &g_pw_last_u32,
        &g_pw_last_str_off, &g_pw_last_str_len,
        &g_pw_last_val_off, &g_pw_last_val_len
    );
}

WASM_EXPORT uint32_t mqtt_prop_walker_get_id(void) { return g_pw_last_id; }
WASM_EXPORT uint32_t mqtt_prop_walker_get_type(void) { return g_pw_last_type; }
WASM_EXPORT uint32_t mqtt_prop_walker_get_u32(void) { return g_pw_last_u32; }
WASM_EXPORT uint32_t mqtt_prop_walker_get_str_off(void) { return g_pw_last_str_off; }
WASM_EXPORT uint32_t mqtt_prop_walker_get_str_len(void) { return g_pw_last_str_len; }
WASM_EXPORT uint32_t mqtt_prop_walker_get_val_off(void) { return g_pw_last_val_off; }
WASM_EXPORT uint32_t mqtt_prop_walker_get_val_len(void) { return g_pw_last_val_len; }
WASM_EXPORT uint32_t mqtt_prop_walker_get_pos(void) { return g_pw_pos; }

/* ---- Exported topic validation & wildcard matcher (MQTT 4.7) ---- */

WASM_EXPORT int32_t mqtt_topic_name_validate(const BYTE *topic, uint32_t len) {
    return mqtt_validate_topic_name_internal(topic, len);
}

WASM_EXPORT int32_t mqtt_topic_filter_validate(const BYTE *filter, uint32_t len) {
    return mqtt_validate_topic_filter_internal(filter, len);
}

/*
 * Returns:
 *   1 if topic matches filter
 *   0 if topic does not match filter
 *  <0 on invalid topic name or topic filter
 */
WASM_EXPORT int32_t mqtt_topic_match(const BYTE *filter, uint32_t filter_len,
                                     const BYTE *topic, uint32_t topic_len) {
    uint32_t fi = 0;
    uint32_t ti = 0;
    int32_t rc;

    rc = mqtt_validate_topic_filter_internal(filter, filter_len);
    if (rc != MQTT_OK) {
        return rc;
    }
    rc = mqtt_validate_topic_name_internal(topic, topic_len);
    if (rc != MQTT_OK) {
        return rc;
    }

    /* MQTT-4.7.2-1: leading '+' or '#' MUST NOT match topics starting with '$' */
    if (topic[0] == '$' && (filter[0] == '+' || filter[0] == '#')) {
        return 0;
    }

    for (;;) {
        uint32_t f_start = fi;
        uint32_t t_start = ti;
        uint32_t f_end, t_end;
        uint32_t f_seg_len, t_seg_len;

        while (fi < filter_len && filter[fi] != '/') {
            fi++;
        }
        f_end = fi;
        f_seg_len = f_end - f_start;

        /* '#' matches current level and all remaining levels */
        if (f_seg_len == 1u && filter[f_start] == '#') {
            return 1;
        }

        while (ti < topic_len && topic[ti] != '/') {
            ti++;
        }
        t_end = ti;
        t_seg_len = t_end - t_start;

        if (!(f_seg_len == 1u && filter[f_start] == '+')) {
            if (f_seg_len != t_seg_len || !mqtt_mem_eq(filter + f_start, topic + t_start, f_seg_len)) {
                return 0;
            }
        }

        if (fi == filter_len && ti == topic_len) {
            return 1;
        }

        /* Special case: "a/b/#" matches "a/b" (parent level) */
        if (fi < filter_len && filter[fi] == '/' &&
            fi + 2u == filter_len && filter[fi + 1u] == '#' &&
            ti == topic_len) {
            return 1;
        }

        if (fi == filter_len || ti == topic_len) {
            return 0;
        }

        /* Advance past '/' in both filter and topic */
        fi++;
        ti++;

        /* Handle trailing empty topic level vs trailing '/#' */
        if (fi == filter_len && ti == topic_len) {
            return 1;
        }
        if (fi < filter_len && filter[fi] == '#' && fi + 1u == filter_len) {
            return 1;
        }
        if (fi == filter_len || ti == topic_len) {
            /* If one ended right after '/' and the other still has a level */
            if (fi == filter_len && ti < topic_len) {
                return 0;
            }
            if (ti == topic_len && fi < filter_len) {
                /* Only matches if remaining filter is exact '+' with no more slashes */
                if (fi + 1u == filter_len && filter[fi] == '+') {
                    return 1;
                }
                return 0;
            }
        }
    }
}

/* Clear any residual helper reference warning */
WASM_EXPORT void mqtt_reset_state(void) {
    mqtt_zero(g_io_buf, 16u);
    mqtt_zero(g_scratch_buf, 16u);
    mqtt_reset_slices();
    g_last_pkt_type = 0;
    g_last_pkt_flags = 0;
    g_last_rem_len = 0;
    g_last_hdr_len = 0;
    g_last_value_u32 = 0;
    g_last_bytes_consumed = 0;
    g_last_proto_level = 0;
    g_last_connect_flags = 0;
    g_last_keep_alive = 0;
    g_last_packet_id = 0;
    g_last_reason_code = 0;
    g_last_ack_flags = 0;
    g_last_qos = 0;
    g_last_dup = 0;
    g_last_retain = 0;
}
