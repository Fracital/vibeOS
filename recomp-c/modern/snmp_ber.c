/*
 * Standalone wasm32 RFC 1157 / RFC 3416 SNMP v1/v2c BER packet encoder and
 * decoder (backing snmpapi.dll).
 *
 * Specifications implemented:
 *   - ITU-T X.690 BER TLV codec (tag classes, constructed flag, short and
 *     long high-tag-number tags, short and definite long-form lengths).
 *   - RFC 1157 (SNMPv1) Message, GetRequest, GetNextRequest, GetResponse,
 *     SetRequest, and Trap-PDU (0xA4).
 *   - RFC 3416 / RFC 1905 (SNMPv2c) Message, GetRequest, GetNextRequest,
 *     Response, SetRequest, GetBulkRequest (non-repeaters / max-repetitions),
 *     InformRequest, SNMPv2-Trap, and exception values (noSuchObject 0x80,
 *     noSuchInstance 0x81, endOfMibView 0x82).
 *   - RFC 1902 / RFC 2578 SMI syntax types: INTEGER, OCTET STRING, NULL,
 *     OBJECT IDENTIFIER, IpAddress, Counter32, Gauge32, TimeTicks, Opaque,
 *     Counter64.
 *   - Base-128 OID subidentifier encode/decode, dotted-decimal string
 *     parse/format, OID comparison and prefix match.
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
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

#define SNMP_ABI_VERSION          0x00010000u

#define SNMP_OK                    0
#define SNMP_ERR_BAD_ARG          -1
#define SNMP_ERR_BUF_SHORT        -2
#define SNMP_ERR_TRUNCATED        -3
#define SNMP_ERR_INVALID_BER      -4
#define SNMP_ERR_INVALID_TAG      -5
#define SNMP_ERR_INVALID_LEN      -6
#define SNMP_ERR_OVERFLOW         -7
#define SNMP_ERR_INVALID_OID      -8
#define SNMP_ERR_TOO_MANY_VB      -9
#define SNMP_ERR_INVALID_VERSION -10
#define SNMP_ERR_INVALID_PDU     -11
#define SNMP_ERR_INDEX           -12
#define SNMP_ERR_TYPE            -13

/* ---- SNMP versions (RFC 1157 / RFC 3416) ---- */

#define SNMP_VERSION_1   0u
#define SNMP_VERSION_2C  1u

/* ---- BER tags ---- */

#define SNMP_TAG_INTEGER            0x02u
#define SNMP_TAG_OCTET_STRING       0x04u
#define SNMP_TAG_NULL               0x05u
#define SNMP_TAG_OID                0x06u
#define SNMP_TAG_SEQUENCE           0x30u

#define SNMP_TAG_IPADDRESS          0x40u
#define SNMP_TAG_COUNTER32          0x41u
#define SNMP_TAG_GAUGE32            0x42u
#define SNMP_TAG_TIMETICKS          0x43u
#define SNMP_TAG_OPAQUE             0x44u
#define SNMP_TAG_COUNTER64          0x46u

#define SNMP_TAG_NO_SUCH_OBJECT     0x80u
#define SNMP_TAG_NO_SUCH_INSTANCE   0x81u
#define SNMP_TAG_END_OF_MIB_VIEW    0x82u

#define SNMP_PDU_GET_REQUEST        0xA0u
#define SNMP_PDU_GET_NEXT_REQUEST   0xA1u
#define SNMP_PDU_RESPONSE           0xA2u
#define SNMP_PDU_SET_REQUEST        0xA3u
#define SNMP_PDU_TRAP_V1            0xA4u
#define SNMP_PDU_GET_BULK_REQUEST   0xA5u
#define SNMP_PDU_INFORM_REQUEST     0xA6u
#define SNMP_PDU_TRAP_V2            0xA7u

/* ---- Limits for static pools ---- */

#define SNMP_MAX_PACKET_SIZE        4096u
#define SNMP_MAX_COMMUNITY_LEN       256u
#define SNMP_MAX_OID_SUBIDS          128u
#define SNMP_MAX_OID_BYTES           256u
#define SNMP_MAX_OID_STR_LEN         512u
#define SNMP_MAX_VARBINDS             64u
#define SNMP_MAX_VALUE_DATA         4096u

/* ---- Freestanding memory helpers (avoid clang memcpy/memset imports) ---- */

static void snmp_zero(BYTE *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void snmp_copy(BYTE *dst, const BYTE *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t snmp_cstr_len(const BYTE *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static int32_t snmp_is_valid_pdu_tag(uint32_t tag) {
    return (tag >= SNMP_PDU_GET_REQUEST && tag <= SNMP_PDU_TRAP_V2) ? 1 : 0;
}

/* ---- Internal BER TLV helpers ---- */

typedef struct SnmpTlv {
    uint32_t tag;
    uint32_t header_len;
    uint32_t value_offset;
    uint32_t value_len;
    uint32_t total_len;
} SnmpTlv;

static int32_t snmp_ber_tag_size(uint32_t tag) {
    if (tag < 0x100u) {
        if ((tag & 0x1Fu) == 0x1Fu) {
            /* Single-byte form cannot carry tag number 31 in low 5 bits. */
            return SNMP_ERR_INVALID_TAG;
        }
        return 1;
    }
    /* High-tag-number form: caller passes full encoded bytes packed BE. */
    if (tag <= 0xFFFFu) {
        return 2;
    }
    if (tag <= 0xFFFFFFu) {
        return 3;
    }
    return 4;
}

static int32_t snmp_ber_len_size(uint32_t len) {
    if (len < 0x80u) {
        return 1;
    }
    if (len <= 0xFFu) {
        return 2;
    }
    if (len <= 0xFFFFu) {
        return 3;
    }
    if (len <= 0xFFFFFFu) {
        return 4;
    }
    return 5;
}

static int32_t snmp_ber_write_tag(BYTE *out, uint32_t cap, uint32_t pos, uint32_t tag, uint32_t *new_pos) {
    int32_t tsz = snmp_ber_tag_size(tag);
    if (tsz < 0) {
        return tsz;
    }
    if ((uint32_t)tsz > cap || pos > cap - (uint32_t)tsz) {
        return SNMP_ERR_BUF_SHORT;
    }
    if (tsz == 1) {
        out[pos] = (BYTE)tag;
    } else if (tsz == 2) {
        out[pos] = (BYTE)((tag >> 8) & 0xFFu);
        out[pos + 1u] = (BYTE)(tag & 0xFFu);
    } else if (tsz == 3) {
        out[pos] = (BYTE)((tag >> 16) & 0xFFu);
        out[pos + 1u] = (BYTE)((tag >> 8) & 0xFFu);
        out[pos + 2u] = (BYTE)(tag & 0xFFu);
    } else {
        out[pos] = (BYTE)((tag >> 24) & 0xFFu);
        out[pos + 1u] = (BYTE)((tag >> 16) & 0xFFu);
        out[pos + 2u] = (BYTE)((tag >> 8) & 0xFFu);
        out[pos + 3u] = (BYTE)(tag & 0xFFu);
    }
    *new_pos = pos + (uint32_t)tsz;
    return SNMP_OK;
}

static int32_t snmp_ber_write_len(BYTE *out, uint32_t cap, uint32_t pos, uint32_t len, uint32_t *new_pos) {
    int32_t lsz = snmp_ber_len_size(len);
    if ((uint32_t)lsz > cap || pos > cap - (uint32_t)lsz) {
        return SNMP_ERR_BUF_SHORT;
    }
    if (lsz == 1) {
        out[pos] = (BYTE)len;
    } else if (lsz == 2) {
        out[pos] = 0x81u;
        out[pos + 1u] = (BYTE)(len & 0xFFu);
    } else if (lsz == 3) {
        out[pos] = 0x82u;
        out[pos + 1u] = (BYTE)((len >> 8) & 0xFFu);
        out[pos + 2u] = (BYTE)(len & 0xFFu);
    } else if (lsz == 4) {
        out[pos] = 0x83u;
        out[pos + 1u] = (BYTE)((len >> 16) & 0xFFu);
        out[pos + 2u] = (BYTE)((len >> 8) & 0xFFu);
        out[pos + 3u] = (BYTE)(len & 0xFFu);
    } else {
        out[pos] = 0x84u;
        out[pos + 1u] = (BYTE)((len >> 24) & 0xFFu);
        out[pos + 2u] = (BYTE)((len >> 16) & 0xFFu);
        out[pos + 3u] = (BYTE)((len >> 8) & 0xFFu);
        out[pos + 4u] = (BYTE)(len & 0xFFu);
    }
    *new_pos = pos + (uint32_t)lsz;
    return SNMP_OK;
}

static int32_t snmp_ber_write_tlv(
    BYTE *out,
    uint32_t cap,
    uint32_t pos,
    uint32_t tag,
    const BYTE *val,
    uint32_t val_len,
    uint32_t *new_pos
) {
    uint32_t p = pos;
    int32_t rc = snmp_ber_write_tag(out, cap, p, tag, &p);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_ber_write_len(out, cap, p, val_len, &p);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (val_len > cap || p > cap - val_len) {
        return SNMP_ERR_BUF_SHORT;
    }
    if (val_len > 0u) {
        if (val == NULL) {
            return SNMP_ERR_BAD_ARG;
        }
        snmp_copy(out + p, val, val_len);
        p += val_len;
    }
    *new_pos = p;
    return SNMP_OK;
}

static int32_t snmp_ber_read_tlv(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t offset,
    SnmpTlv *tlv
) {
    uint32_t p = offset;
    uint32_t tag = 0u;
    uint32_t len = 0u;
    BYTE b;

    if (buf == NULL || tlv == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (p >= buf_len) {
        return SNMP_ERR_TRUNCATED;
    }

    b = buf[p++];
    tag = (uint32_t)b;
    if ((b & 0x1Fu) == 0x1Fu) {
        /* High-tag-number form (up to 3 extra bytes packed into uint32_t). */
        uint32_t extra = 0u;
        for (;;) {
            if (p >= buf_len) {
                return SNMP_ERR_TRUNCATED;
            }
            if (extra >= 3u) {
                return SNMP_ERR_OVERFLOW;
            }
            b = buf[p++];
            tag = (tag << 8) | (uint32_t)b;
            extra++;
            if ((b & 0x80u) == 0u) {
                break;
            }
        }
    }

    if (p >= buf_len) {
        return SNMP_ERR_TRUNCATED;
    }
    b = buf[p++];
    if ((b & 0x80u) == 0u) {
        len = (uint32_t)b;
    } else {
        uint32_t num_bytes = (uint32_t)(b & 0x7Fu);
        uint32_t i;
        if (num_bytes == 0u || num_bytes > 4u) {
            /* Indefinite length (0x80) and >32-bit lengths are rejected. */
            return SNMP_ERR_INVALID_LEN;
        }
        if (num_bytes > buf_len - p) {
            return SNMP_ERR_TRUNCATED;
        }
        for (i = 0u; i < num_bytes; i++) {
            len = (len << 8) | (uint32_t)buf[p++];
        }
    }

    if (len > buf_len - p) {
        return SNMP_ERR_TRUNCATED;
    }

    tlv->tag = tag;
    tlv->header_len = p - offset;
    tlv->value_offset = p;
    tlv->value_len = len;
    tlv->total_len = tlv->header_len + len;
    return SNMP_OK;
}

/* ---- Primitive integer encoders / decoders ---- */

static int32_t snmp_encode_i32_value(int32_t value, BYTE *out, uint32_t cap, uint32_t *out_len) {
    BYTE tmp[5];
    uint32_t u = (uint32_t)value;
    uint32_t start = 0u;
    uint32_t n;

    tmp[0] = (BYTE)((u >> 24) & 0xFFu);
    tmp[1] = (BYTE)((u >> 16) & 0xFFu);
    tmp[2] = (BYTE)((u >> 8) & 0xFFu);
    tmp[3] = (BYTE)(u & 0xFFu);

    while (start < 3u) {
        if ((tmp[start] == 0x00u && (tmp[start + 1u] & 0x80u) == 0u) ||
            (tmp[start] == 0xFFu && (tmp[start + 1u] & 0x80u) != 0u)) {
            start++;
        } else {
            break;
        }
    }

    n = 4u - start;
    if (n > cap) {
        return SNMP_ERR_BUF_SHORT;
    }
    snmp_copy(out, tmp + start, n);
    *out_len = n;
    return SNMP_OK;
}

static int32_t snmp_decode_i32_value(const BYTE *buf, uint32_t len, int32_t *out) {
    uint32_t i;
    int64_t v;

    if (len == 0u || len > 4u) {
        return (len == 0u) ? SNMP_ERR_INVALID_BER : SNMP_ERR_OVERFLOW;
    }
    v = ((buf[0] & 0x80u) != 0u) ? -1 : 0;
    for (i = 0u; i < len; i++) {
        v = (v << 8) | (int64_t)buf[i];
    }
    *out = (int32_t)v;
    return SNMP_OK;
}

static int32_t snmp_encode_i64_value(int64_t value, BYTE *out, uint32_t cap, uint32_t *out_len) {
    BYTE tmp[8];
    uint64_t u = (uint64_t)value;
    uint32_t i;
    uint32_t start = 0u;
    uint32_t n;

    for (i = 0u; i < 8u; i++) {
        tmp[i] = (BYTE)((u >> (56u - i * 8u)) & 0xFFu);
    }
    while (start < 7u) {
        if ((tmp[start] == 0x00u && (tmp[start + 1u] & 0x80u) == 0u) ||
            (tmp[start] == 0xFFu && (tmp[start + 1u] & 0x80u) != 0u)) {
            start++;
        } else {
            break;
        }
    }
    n = 8u - start;
    if (n > cap) {
        return SNMP_ERR_BUF_SHORT;
    }
    snmp_copy(out, tmp + start, n);
    *out_len = n;
    return SNMP_OK;
}

static int32_t snmp_decode_i64_value(const BYTE *buf, uint32_t len, int64_t *out) {
    uint32_t i;
    uint64_t v;

    if (len == 0u || len > 8u) {
        return (len == 0u) ? SNMP_ERR_INVALID_BER : SNMP_ERR_OVERFLOW;
    }
    v = ((buf[0] & 0x80u) != 0u) ? ~(uint64_t)0u : (uint64_t)0u;
    for (i = 0u; i < len; i++) {
        v = (v << 8) | (uint64_t)buf[i];
    }
    *out = (int64_t)v;
    return SNMP_OK;
}

static int32_t snmp_encode_u32_value(uint32_t value, BYTE *out, uint32_t cap, uint32_t *out_len) {
    BYTE tmp[5];
    uint32_t start = 0u;
    uint32_t n;

    tmp[0] = 0x00u;
    tmp[1] = (BYTE)((value >> 24) & 0xFFu);
    tmp[2] = (BYTE)((value >> 16) & 0xFFu);
    tmp[3] = (BYTE)((value >> 8) & 0xFFu);
    tmp[4] = (BYTE)(value & 0xFFu);

    start = 1u;
    while (start < 4u && tmp[start] == 0x00u) {
        start++;
    }
    if ((tmp[start] & 0x80u) != 0u) {
        start--;
    }
    n = 5u - start;
    if (n > cap) {
        return SNMP_ERR_BUF_SHORT;
    }
    snmp_copy(out, tmp + start, n);
    *out_len = n;
    return SNMP_OK;
}

static int32_t snmp_decode_u32_value(const BYTE *buf, uint32_t len, uint32_t *out) {
    uint32_t i;
    uint32_t v = 0u;

    if (len == 0u) {
        return SNMP_ERR_INVALID_BER;
    }
    if (len > 5u) {
        return SNMP_ERR_OVERFLOW;
    }
    if (len == 5u && buf[0] != 0x00u) {
        return SNMP_ERR_OVERFLOW;
    }
    for (i = 0u; i < len; i++) {
        v = (v << 8) | (uint32_t)buf[i];
    }
    *out = v;
    return SNMP_OK;
}

static int32_t snmp_encode_u64_value(uint64_t value, BYTE *out, uint32_t cap, uint32_t *out_len) {
    BYTE tmp[9];
    uint32_t i;
    uint32_t start = 1u;
    uint32_t n;

    tmp[0] = 0x00u;
    for (i = 0u; i < 8u; i++) {
        tmp[1u + i] = (BYTE)((value >> (56u - i * 8u)) & 0xFFu);
    }
    while (start < 8u && tmp[start] == 0x00u) {
        start++;
    }
    if ((tmp[start] & 0x80u) != 0u) {
        start--;
    }
    n = 9u - start;
    if (n > cap) {
        return SNMP_ERR_BUF_SHORT;
    }
    snmp_copy(out, tmp + start, n);
    *out_len = n;
    return SNMP_OK;
}

static int32_t snmp_decode_u64_value(const BYTE *buf, uint32_t len, uint64_t *out) {
    uint32_t i;
    uint64_t v = 0u;

    if (len == 0u) {
        return SNMP_ERR_INVALID_BER;
    }
    if (len > 9u) {
        return SNMP_ERR_OVERFLOW;
    }
    if (len == 9u && buf[0] != 0x00u) {
        return SNMP_ERR_OVERFLOW;
    }
    for (i = 0u; i < len; i++) {
        v = (v << 8) | (uint64_t)buf[i];
    }
    *out = v;
    return SNMP_OK;
}

/* ---- OID base-128 subidentifier encode/decode and dotted-decimal ---- */

static int32_t snmp_write_base128(uint32_t subid, BYTE *out, uint32_t cap, uint32_t pos, uint32_t *new_pos) {
    BYTE tmp[5];
    uint32_t count = 0u;
    uint32_t i;

    if (subid == 0u) {
        if (pos >= cap) {
            return SNMP_ERR_BUF_SHORT;
        }
        out[pos] = 0u;
        *new_pos = pos + 1u;
        return SNMP_OK;
    }

    while (subid > 0u) {
        tmp[count++] = (BYTE)(subid & 0x7Fu);
        subid >>= 7;
    }
    if (count > cap || pos > cap - count) {
        return SNMP_ERR_BUF_SHORT;
    }
    for (i = 0u; i < count; i++) {
        BYTE b = tmp[count - 1u - i];
        if (i + 1u < count) {
            b |= 0x80u;
        }
        out[pos + i] = b;
    }
    *new_pos = pos + count;
    return SNMP_OK;
}

static int32_t snmp_read_base128(const BYTE *buf, uint32_t len, uint32_t pos, uint32_t *subid, uint32_t *new_pos) {
    uint32_t v = 0u;
    uint32_t p = pos;
    uint32_t digits = 0u;

    if (p >= len) {
        return SNMP_ERR_TRUNCATED;
    }
    for (;;) {
        BYTE b;
        if (p >= len) {
            return SNMP_ERR_TRUNCATED;
        }
        b = buf[p++];
        if (digits == 0u && b == 0x80u) {
            /* Non-minimal leading 0x80 padding byte (X.690 8.19.2). */
            return SNMP_ERR_INVALID_OID;
        }
        if (v > (0xFFFFFFFFu >> 7)) {
            return SNMP_ERR_OVERFLOW;
        }
        v = (v << 7) | (uint32_t)(b & 0x7Fu);
        digits++;
        if ((b & 0x80u) == 0u) {
            break;
        }
    }
    *subid = v;
    *new_pos = p;
    return SNMP_OK;
}

static int32_t snmp_oid_encode_subids(
    const uint32_t *subids,
    uint32_t count,
    BYTE *out,
    uint32_t cap,
    uint32_t *out_len
) {
    uint32_t first;
    uint32_t pos = 0u;
    uint32_t i;
    int32_t rc;

    if (subids == NULL || out == NULL || out_len == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (count < 2u || count > SNMP_MAX_OID_SUBIDS) {
        return SNMP_ERR_INVALID_OID;
    }
    if (subids[0] > 2u) {
        return SNMP_ERR_INVALID_OID;
    }
    if (subids[0] < 2u && subids[1] > 39u) {
        return SNMP_ERR_INVALID_OID;
    }
    if (subids[0] == 2u && subids[1] > (0xFFFFFFFFu - 80u)) {
        return SNMP_ERR_OVERFLOW;
    }

    first = subids[0] * 40u + subids[1];
    rc = snmp_write_base128(first, out, cap, pos, &pos);
    if (rc != SNMP_OK) {
        return rc;
    }
    for (i = 2u; i < count; i++) {
        rc = snmp_write_base128(subids[i], out, cap, pos, &pos);
        if (rc != SNMP_OK) {
            return rc;
        }
    }
    *out_len = pos;
    return SNMP_OK;
}

static int32_t snmp_oid_decode_subids(
    const BYTE *buf,
    uint32_t len,
    uint32_t *out_subids,
    uint32_t cap_subids,
    uint32_t *out_count
) {
    uint32_t pos = 0u;
    uint32_t first = 0u;
    uint32_t n = 0u;
    int32_t rc;

    if (buf == NULL || out_subids == NULL || out_count == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (len == 0u) {
        return SNMP_ERR_INVALID_OID;
    }
    if (cap_subids < 2u) {
        return SNMP_ERR_BUF_SHORT;
    }

    rc = snmp_read_base128(buf, len, pos, &first, &pos);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (first < 40u) {
        out_subids[0] = 0u;
        out_subids[1] = first;
    } else if (first < 80u) {
        out_subids[0] = 1u;
        out_subids[1] = first - 40u;
    } else {
        out_subids[0] = 2u;
        out_subids[1] = first - 80u;
    }
    n = 2u;

    while (pos < len) {
        uint32_t sub = 0u;
        if (n >= cap_subids) {
            return SNMP_ERR_BUF_SHORT;
        }
        rc = snmp_read_base128(buf, len, pos, &sub, &pos);
        if (rc != SNMP_OK) {
            return rc;
        }
        out_subids[n++] = sub;
    }
    *out_count = n;
    return SNMP_OK;
}

static int32_t snmp_oid_parse_str(
    const BYTE *str,
    uint32_t str_len,
    uint32_t *out_subids,
    uint32_t cap_subids,
    uint32_t *out_count
) {
    uint32_t i = 0u;
    uint32_t n = 0u;

    if (str == NULL || out_subids == NULL || out_count == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (str_len == 0u) {
        return SNMP_ERR_INVALID_OID;
    }
    if (str[0] == (BYTE)'.') {
        i = 1u;
        if (i >= str_len) {
            return SNMP_ERR_INVALID_OID;
        }
    }

    while (i < str_len) {
        uint32_t val = 0u;
        uint32_t digits = 0u;
        if (n >= cap_subids) {
            return SNMP_ERR_BUF_SHORT;
        }
        while (i < str_len && str[i] != (BYTE)'.') {
            BYTE ch = str[i];
            uint32_t d;
            if (ch < (BYTE)'0' || ch > (BYTE)'9') {
                return SNMP_ERR_INVALID_OID;
            }
            d = (uint32_t)(ch - (BYTE)'0');
            if (val > (0xFFFFFFFFu - d) / 10u) {
                return SNMP_ERR_OVERFLOW;
            }
            val = val * 10u + d;
            digits++;
            i++;
        }
        if (digits == 0u) {
            return SNMP_ERR_INVALID_OID;
        }
        out_subids[n++] = val;
        if (i < str_len && str[i] == (BYTE)'.') {
            i++;
            if (i == str_len) {
                /* Trailing dot is invalid. */
                return SNMP_ERR_INVALID_OID;
            }
        }
    }

    if (n < 2u) {
        return SNMP_ERR_INVALID_OID;
    }
    *out_count = n;
    return SNMP_OK;
}

static int32_t snmp_oid_format_str(
    const uint32_t *subids,
    uint32_t count,
    BYTE *out,
    uint32_t cap,
    uint32_t *out_len
) {
    uint32_t pos = 0u;
    uint32_t i;

    if (subids == NULL || out == NULL || out_len == NULL || cap == 0u) {
        return SNMP_ERR_BAD_ARG;
    }
    if (count == 0u) {
        out[0] = 0u;
        *out_len = 0u;
        return SNMP_OK;
    }

    for (i = 0u; i < count; i++) {
        BYTE tmp[10];
        uint32_t v = subids[i];
        uint32_t d = 0u;
        uint32_t j;

        if (i > 0u) {
            if (pos + 1u >= cap) {
                return SNMP_ERR_BUF_SHORT;
            }
            out[pos++] = (BYTE)'.';
        }
        if (v == 0u) {
            tmp[d++] = (BYTE)'0';
        } else {
            while (v > 0u) {
                tmp[d++] = (BYTE)((BYTE)'0' + (BYTE)(v % 10u));
                v /= 10u;
            }
        }
        if (pos + d >= cap) {
            return SNMP_ERR_BUF_SHORT;
        }
        for (j = 0u; j < d; j++) {
            out[pos++] = tmp[d - 1u - j];
        }
    }
    out[pos] = 0u;
    *out_len = pos;
    return SNMP_OK;
}

/* ---- Static buffers and message state ---- */

static BYTE g_io_buf[SNMP_MAX_PACKET_SIZE];
static BYTE g_oid_buf[SNMP_MAX_OID_BYTES];
static BYTE g_str_buf[SNMP_MAX_OID_STR_LEN];
static uint32_t g_subid_buf[SNMP_MAX_OID_SUBIDS];

/* Encoder builder state */
typedef struct SnmpBuildVb {
    BYTE oid[SNMP_MAX_OID_BYTES];
    uint32_t oid_len;
    uint32_t val_tag;
    uint32_t val_offset;
    uint32_t val_len;
} SnmpBuildVb;

static struct {
    uint32_t active;
    uint32_t version;
    BYTE community[SNMP_MAX_COMMUNITY_LEN];
    uint32_t community_len;
    uint32_t pdu_type;
    int32_t request_id;
    int32_t error_status;
    int32_t error_index;
    BYTE enterprise[SNMP_MAX_OID_BYTES];
    uint32_t enterprise_len;
    BYTE agent_addr[4];
    int32_t generic_trap;
    int32_t specific_trap;
    uint32_t time_stamp;
    uint32_t vb_count;
    SnmpBuildVb vbs[SNMP_MAX_VARBINDS];
    BYTE val_pool[SNMP_MAX_VALUE_DATA];
    uint32_t val_used;
    BYTE out_pkt[SNMP_MAX_PACKET_SIZE];
    uint32_t out_len;
} g_enc;

/* Decoder state */
typedef struct SnmpDecVb {
    uint32_t oid_offset;
    uint32_t oid_len;
    uint32_t val_tag;
    uint32_t val_offset;
    uint32_t val_len;
} SnmpDecVb;

static struct {
    uint32_t valid;
    const BYTE *pkt;
    uint32_t pkt_len;
    BYTE pkt_copy[SNMP_MAX_PACKET_SIZE];
    uint32_t version;
    uint32_t community_offset;
    uint32_t community_len;
    uint32_t pdu_type;
    int32_t request_id;
    int32_t error_status;
    int32_t error_index;
    uint32_t enterprise_offset;
    uint32_t enterprise_len;
    BYTE agent_addr[4];
    int32_t generic_trap;
    int32_t specific_trap;
    uint32_t time_stamp;
    uint32_t vb_count;
    SnmpDecVb vbs[SNMP_MAX_VARBINDS];
} g_dec;

/* Static scratch used when wrapping nested SEQUENCE / PDU payloads */
static BYTE g_wrap_vbs[SNMP_MAX_PACKET_SIZE];
static BYTE g_wrap_pdu[SNMP_MAX_PACKET_SIZE];
static BYTE g_wrap_msg[SNMP_MAX_PACKET_SIZE];
static BYTE g_tlv_val[SNMP_MAX_PACKET_SIZE];

/* ---- Exported buffer accessors for JS/WASM callers ---- */

WASM_EXPORT uint32_t snmp_abi_version(void) {
    return SNMP_ABI_VERSION;
}

WASM_EXPORT BYTE *snmp_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t snmp_get_io_buf_cap(void) {
    return SNMP_MAX_PACKET_SIZE;
}

WASM_EXPORT BYTE *snmp_get_str_buf(void) {
    return g_str_buf;
}

WASM_EXPORT uint32_t snmp_get_str_buf_cap(void) {
    return SNMP_MAX_OID_STR_LEN;
}

WASM_EXPORT uint32_t *snmp_get_subid_buf(void) {
    return g_subid_buf;
}

WASM_EXPORT uint32_t snmp_get_subid_buf_cap(void) {
    return SNMP_MAX_OID_SUBIDS;
}

WASM_EXPORT BYTE *snmp_get_out_pkt(void) {
    return g_enc.out_pkt;
}

WASM_EXPORT uint32_t snmp_get_out_pkt_len(void) {
    return g_enc.out_len;
}

/* ---- Exported BER TLV codec ---- */

WASM_EXPORT int32_t snmp_tlv_encode(
    uint32_t tag,
    const BYTE *val,
    uint32_t val_len,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t end_pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    rc = snmp_ber_write_tlv(out, out_cap, 0u, tag, val, val_len, &end_pos);
    if (rc != SNMP_OK) {
        return rc;
    }
    return (int32_t)end_pos;
}

WASM_EXPORT int32_t snmp_tlv_decode(
    const BYTE *buf,
    uint32_t buf_len,
    uint32_t offset,
    uint32_t *out_tag,
    uint32_t *out_val_offset,
    uint32_t *out_val_len
) {
    SnmpTlv tlv;
    int32_t rc = snmp_ber_read_tlv(buf, buf_len, offset, &tlv);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (out_tag != NULL) {
        *out_tag = tlv.tag;
    }
    if (out_val_offset != NULL) {
        *out_val_offset = tlv.value_offset;
    }
    if (out_val_len != NULL) {
        *out_val_len = tlv.value_len;
    }
    return (int32_t)tlv.total_len;
}

WASM_EXPORT int32_t snmp_ber_encode_i32(int32_t value, BYTE *out, uint32_t out_cap) {
    BYTE tmp[8];
    uint32_t n = 0u;
    uint32_t end_pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    rc = snmp_encode_i32_value(value, tmp, sizeof(tmp), &n);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_ber_write_tlv(out, out_cap, 0u, SNMP_TAG_INTEGER, tmp, n, &end_pos);
    return (rc == SNMP_OK) ? (int32_t)end_pos : rc;
}

WASM_EXPORT int32_t snmp_ber_decode_i32(const BYTE *buf, uint32_t buf_len, int32_t *out_val) {
    SnmpTlv tlv;
    int32_t rc;
    if (out_val == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    rc = snmp_ber_read_tlv(buf, buf_len, 0u, &tlv);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (tlv.tag != SNMP_TAG_INTEGER) {
        return SNMP_ERR_TYPE;
    }
    return snmp_decode_i32_value(buf + tlv.value_offset, tlv.value_len, out_val);
}

WASM_EXPORT int32_t snmp_ber_encode_u32(uint32_t tag, uint32_t value, BYTE *out, uint32_t out_cap) {
    BYTE tmp[8];
    uint32_t n = 0u;
    uint32_t end_pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    rc = snmp_encode_u32_value(value, tmp, sizeof(tmp), &n);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_ber_write_tlv(out, out_cap, 0u, tag, tmp, n, &end_pos);
    return (rc == SNMP_OK) ? (int32_t)end_pos : rc;
}

WASM_EXPORT int32_t snmp_ber_encode_u64(uint64_t value, BYTE *out, uint32_t out_cap) {
    BYTE tmp[12];
    uint32_t n = 0u;
    uint32_t end_pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    rc = snmp_encode_u64_value(value, tmp, sizeof(tmp), &n);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_ber_write_tlv(out, out_cap, 0u, SNMP_TAG_COUNTER64, tmp, n, &end_pos);
    return (rc == SNMP_OK) ? (int32_t)end_pos : rc;
}

WASM_EXPORT int32_t snmp_ber_decode_u64(const BYTE *buf, uint32_t buf_len, uint64_t *out_val) {
    SnmpTlv tlv;
    int32_t rc;
    if (out_val == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    rc = snmp_ber_read_tlv(buf, buf_len, 0u, &tlv);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (tlv.tag != SNMP_TAG_COUNTER64) {
        return SNMP_ERR_TYPE;
    }
    return snmp_decode_u64_value(buf + tlv.value_offset, tlv.value_len, out_val);
}

/* ---- Exported OID helpers ---- */

WASM_EXPORT int32_t snmp_oid_encode_str(
    const BYTE *oid_str,
    uint32_t str_len,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t count = 0u;
    uint32_t out_len = 0u;
    int32_t rc;
    if (oid_str == NULL || out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (str_len == 0u) {
        str_len = snmp_cstr_len(oid_str, SNMP_MAX_OID_STR_LEN);
    }
    rc = snmp_oid_parse_str(oid_str, str_len, g_subid_buf, SNMP_MAX_OID_SUBIDS, &count);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_oid_encode_subids(g_subid_buf, count, out, out_cap, &out_len);
    if (rc != SNMP_OK) {
        return rc;
    }
    return (int32_t)out_len;
}

WASM_EXPORT int32_t snmp_oid_decode_str(
    const BYTE *ber_val,
    uint32_t ber_len,
    BYTE *out_str,
    uint32_t out_cap
) {
    uint32_t count = 0u;
    uint32_t out_len = 0u;
    int32_t rc;
    if (ber_val == NULL || out_str == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    rc = snmp_oid_decode_subids(ber_val, ber_len, g_subid_buf, SNMP_MAX_OID_SUBIDS, &count);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_oid_format_str(g_subid_buf, count, out_str, out_cap, &out_len);
    if (rc != SNMP_OK) {
        return rc;
    }
    return (int32_t)out_len;
}

WASM_EXPORT int32_t snmp_oid_encode_arr(
    const uint32_t *subids,
    uint32_t count,
    BYTE *out,
    uint32_t out_cap
) {
    uint32_t out_len = 0u;
    int32_t rc = snmp_oid_encode_subids(subids, count, out, out_cap, &out_len);
    return (rc == SNMP_OK) ? (int32_t)out_len : rc;
}

WASM_EXPORT int32_t snmp_oid_decode_arr(
    const BYTE *ber_val,
    uint32_t ber_len,
    uint32_t *out_subids,
    uint32_t cap_subids
) {
    uint32_t count = 0u;
    int32_t rc = snmp_oid_decode_subids(ber_val, ber_len, out_subids, cap_subids, &count);
    return (rc == SNMP_OK) ? (int32_t)count : rc;
}

WASM_EXPORT int32_t snmp_oid_compare(
    const uint32_t *a,
    uint32_t a_len,
    const uint32_t *b,
    uint32_t b_len
) {
    uint32_t min_len = (a_len < b_len) ? a_len : b_len;
    uint32_t i;
    if (a == NULL || b == NULL) {
        return 0;
    }
    for (i = 0u; i < min_len; i++) {
        if (a[i] < b[i]) {
            return -1;
        }
        if (a[i] > b[i]) {
            return 1;
        }
    }
    if (a_len < b_len) {
        return -1;
    }
    if (a_len > b_len) {
        return 1;
    }
    return 0;
}

WASM_EXPORT int32_t snmp_oid_is_prefix(
    const uint32_t *prefix,
    uint32_t prefix_len,
    const uint32_t *oid,
    uint32_t oid_len
) {
    uint32_t i;
    if (prefix == NULL || oid == NULL) {
        return 0;
    }
    if (prefix_len > oid_len) {
        return 0;
    }
    for (i = 0u; i < prefix_len; i++) {
        if (prefix[i] != oid[i]) {
            return 0;
        }
    }
    return 1;
}

/* ---- SNMP message builder API ---- */

WASM_EXPORT void snmp_msg_reset(void) {
    snmp_zero((BYTE *)&g_enc, (uint32_t)sizeof(g_enc));
}

WASM_EXPORT int32_t snmp_msg_begin(
    uint32_t version,
    const BYTE *community,
    uint32_t community_len,
    uint32_t pdu_type,
    int32_t request_id,
    int32_t error_status_or_nonrep,
    int32_t error_index_or_maxrep
) {
    if (version != SNMP_VERSION_1 && version != SNMP_VERSION_2C) {
        return SNMP_ERR_INVALID_VERSION;
    }
    if (!snmp_is_valid_pdu_tag(pdu_type) || pdu_type == SNMP_PDU_TRAP_V1) {
        return SNMP_ERR_INVALID_PDU;
    }
    if (version == SNMP_VERSION_1 &&
        (pdu_type == SNMP_PDU_GET_BULK_REQUEST ||
         pdu_type == SNMP_PDU_INFORM_REQUEST ||
         pdu_type == SNMP_PDU_TRAP_V2)) {
        return SNMP_ERR_INVALID_PDU;
    }
    if (community == NULL && community_len > 0u) {
        return SNMP_ERR_BAD_ARG;
    }
    if (community_len > SNMP_MAX_COMMUNITY_LEN) {
        return SNMP_ERR_BUF_SHORT;
    }

    snmp_msg_reset();
    g_enc.active = 1u;
    g_enc.version = version;
    if (community_len > 0u) {
        snmp_copy(g_enc.community, community, community_len);
    }
    g_enc.community_len = community_len;
    g_enc.pdu_type = pdu_type;
    g_enc.request_id = request_id;
    g_enc.error_status = error_status_or_nonrep;
    g_enc.error_index = error_index_or_maxrep;
    return SNMP_OK;
}

WASM_EXPORT int32_t snmp_msg_begin_trap_v1(
    const BYTE *community,
    uint32_t community_len,
    const BYTE *enterprise_oid_str,
    uint32_t enterprise_len,
    const BYTE *agent_ip4,
    int32_t generic_trap,
    int32_t specific_trap,
    uint32_t time_stamp
) {
    uint32_t ent_count = 0u;
    uint32_t ent_ber_len = 0u;
    int32_t rc;

    if (community == NULL && community_len > 0u) {
        return SNMP_ERR_BAD_ARG;
    }
    if (community_len > SNMP_MAX_COMMUNITY_LEN) {
        return SNMP_ERR_BUF_SHORT;
    }
    if (enterprise_oid_str == NULL || agent_ip4 == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (enterprise_len == 0u) {
        enterprise_len = snmp_cstr_len(enterprise_oid_str, SNMP_MAX_OID_STR_LEN);
    }
    rc = snmp_oid_parse_str(enterprise_oid_str, enterprise_len, g_subid_buf, SNMP_MAX_OID_SUBIDS, &ent_count);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_oid_encode_subids(g_subid_buf, ent_count, g_oid_buf, SNMP_MAX_OID_BYTES, &ent_ber_len);
    if (rc != SNMP_OK) {
        return rc;
    }

    snmp_msg_reset();
    g_enc.active = 1u;
    g_enc.version = SNMP_VERSION_1;
    if (community_len > 0u) {
        snmp_copy(g_enc.community, community, community_len);
    }
    g_enc.community_len = community_len;
    g_enc.pdu_type = SNMP_PDU_TRAP_V1;
    snmp_copy(g_enc.enterprise, g_oid_buf, ent_ber_len);
    g_enc.enterprise_len = ent_ber_len;
    snmp_copy(g_enc.agent_addr, agent_ip4, 4u);
    g_enc.generic_trap = generic_trap;
    g_enc.specific_trap = specific_trap;
    g_enc.time_stamp = time_stamp;
    return SNMP_OK;
}

static int32_t snmp_add_vb_raw(
    const BYTE *oid_str,
    uint32_t oid_str_len,
    uint32_t val_tag,
    const BYTE *val_bytes,
    uint32_t val_len
) {
    uint32_t count = 0u;
    uint32_t oid_ber_len = 0u;
    SnmpBuildVb *vb;
    int32_t rc;

    if (!g_enc.active) {
        return SNMP_ERR_BAD_ARG;
    }
    if (g_enc.vb_count >= SNMP_MAX_VARBINDS) {
        return SNMP_ERR_TOO_MANY_VB;
    }
    if (oid_str == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (oid_str_len == 0u) {
        oid_str_len = snmp_cstr_len(oid_str, SNMP_MAX_OID_STR_LEN);
    }
    if (val_len > SNMP_MAX_VALUE_DATA || g_enc.val_used > SNMP_MAX_VALUE_DATA - val_len) {
        return SNMP_ERR_BUF_SHORT;
    }
    rc = snmp_oid_parse_str(oid_str, oid_str_len, g_subid_buf, SNMP_MAX_OID_SUBIDS, &count);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_oid_encode_subids(g_subid_buf, count, g_oid_buf, SNMP_MAX_OID_BYTES, &oid_ber_len);
    if (rc != SNMP_OK) {
        return rc;
    }

    vb = &g_enc.vbs[g_enc.vb_count];
    snmp_copy(vb->oid, g_oid_buf, oid_ber_len);
    vb->oid_len = oid_ber_len;
    vb->val_tag = val_tag;
    vb->val_offset = g_enc.val_used;
    vb->val_len = val_len;
    if (val_len > 0u) {
        if (val_bytes == NULL) {
            return SNMP_ERR_BAD_ARG;
        }
        snmp_copy(g_enc.val_pool + g_enc.val_used, val_bytes, val_len);
        g_enc.val_used += val_len;
    }
    g_enc.vb_count++;
    return SNMP_OK;
}

WASM_EXPORT int32_t snmp_msg_add_varbind_null(const BYTE *oid_str, uint32_t oid_str_len) {
    return snmp_add_vb_raw(oid_str, oid_str_len, SNMP_TAG_NULL, NULL, 0u);
}

WASM_EXPORT int32_t snmp_msg_add_varbind_exception(
    const BYTE *oid_str,
    uint32_t oid_str_len,
    uint32_t exc_tag
) {
    if (exc_tag != SNMP_TAG_NO_SUCH_OBJECT &&
        exc_tag != SNMP_TAG_NO_SUCH_INSTANCE &&
        exc_tag != SNMP_TAG_END_OF_MIB_VIEW) {
        return SNMP_ERR_INVALID_TAG;
    }
    return snmp_add_vb_raw(oid_str, oid_str_len, exc_tag, NULL, 0u);
}

WASM_EXPORT int32_t snmp_msg_add_varbind_i32(
    const BYTE *oid_str,
    uint32_t oid_str_len,
    int32_t value
) {
    BYTE tmp[8];
    uint32_t n = 0u;
    int32_t rc = snmp_encode_i32_value(value, tmp, sizeof(tmp), &n);
    if (rc != SNMP_OK) {
        return rc;
    }
    return snmp_add_vb_raw(oid_str, oid_str_len, SNMP_TAG_INTEGER, tmp, n);
}

WASM_EXPORT int32_t snmp_msg_add_varbind_u32(
    const BYTE *oid_str,
    uint32_t oid_str_len,
    uint32_t tag,
    uint32_t value
) {
    BYTE tmp[8];
    uint32_t n = 0u;
    int32_t rc;
    if (tag != SNMP_TAG_COUNTER32 && tag != SNMP_TAG_GAUGE32 && tag != SNMP_TAG_TIMETICKS) {
        return SNMP_ERR_INVALID_TAG;
    }
    rc = snmp_encode_u32_value(value, tmp, sizeof(tmp), &n);
    if (rc != SNMP_OK) {
        return rc;
    }
    return snmp_add_vb_raw(oid_str, oid_str_len, tag, tmp, n);
}

WASM_EXPORT int32_t snmp_msg_add_varbind_u64(
    const BYTE *oid_str,
    uint32_t oid_str_len,
    uint64_t value
) {
    BYTE tmp[12];
    uint32_t n = 0u;
    int32_t rc = snmp_encode_u64_value(value, tmp, sizeof(tmp), &n);
    if (rc != SNMP_OK) {
        return rc;
    }
    return snmp_add_vb_raw(oid_str, oid_str_len, SNMP_TAG_COUNTER64, tmp, n);
}

WASM_EXPORT int32_t snmp_msg_add_varbind_bytes(
    const BYTE *oid_str,
    uint32_t oid_str_len,
    uint32_t tag,
    const BYTE *data,
    uint32_t data_len
) {
    if (tag != SNMP_TAG_OCTET_STRING && tag != SNMP_TAG_OPAQUE && tag != SNMP_TAG_IPADDRESS) {
        return SNMP_ERR_INVALID_TAG;
    }
    if (tag == SNMP_TAG_IPADDRESS && data_len != 4u) {
        return SNMP_ERR_INVALID_LEN;
    }
    return snmp_add_vb_raw(oid_str, oid_str_len, tag, data, data_len);
}

WASM_EXPORT int32_t snmp_msg_add_varbind_oid(
    const BYTE *oid_str,
    uint32_t oid_str_len,
    const BYTE *val_oid_str,
    uint32_t val_oid_str_len
) {
    BYTE val_ber[SNMP_MAX_OID_BYTES];
    uint32_t count = 0u;
    uint32_t ber_len = 0u;
    int32_t rc;
    if (val_oid_str == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (val_oid_str_len == 0u) {
        val_oid_str_len = snmp_cstr_len(val_oid_str, SNMP_MAX_OID_STR_LEN);
    }
    rc = snmp_oid_parse_str(val_oid_str, val_oid_str_len, g_subid_buf, SNMP_MAX_OID_SUBIDS, &count);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_oid_encode_subids(g_subid_buf, count, val_ber, sizeof(val_ber), &ber_len);
    if (rc != SNMP_OK) {
        return rc;
    }
    return snmp_add_vb_raw(oid_str, oid_str_len, SNMP_TAG_OID, val_ber, ber_len);
}

WASM_EXPORT int32_t snmp_msg_finish(BYTE *out_buf, uint32_t out_cap) {
    uint32_t vbs_pos = 0u;
    uint32_t pdu_pos = 0u;
    uint32_t msg_pos = 0u;
    uint32_t final_len = 0u;
    BYTE tmp[12];
    uint32_t tn = 0u;
    uint32_t i;
    int32_t rc;

    if (!g_enc.active) {
        return SNMP_ERR_BAD_ARG;
    }

    /* 1. Encode VarBindList payload (sequence of VarBind SEQUENCEs). */
    for (i = 0u; i < g_enc.vb_count; i++) {
        const SnmpBuildVb *vb = &g_enc.vbs[i];
        uint32_t vb_inner = 0u;

        rc = snmp_ber_write_tlv(g_tlv_val, sizeof(g_tlv_val), vb_inner, SNMP_TAG_OID,
                                vb->oid, vb->oid_len, &vb_inner);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_tlv_val, sizeof(g_tlv_val), vb_inner, vb->val_tag,
                                (vb->val_len > 0u) ? (g_enc.val_pool + vb->val_offset) : NULL,
                                vb->val_len, &vb_inner);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_wrap_vbs, sizeof(g_wrap_vbs), vbs_pos, SNMP_TAG_SEQUENCE,
                                g_tlv_val, vb_inner, &vbs_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
    }

    /* 2. Encode PDU payload. */
    if (g_enc.pdu_type == SNMP_PDU_TRAP_V1) {
        rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_OID,
                                g_enc.enterprise, g_enc.enterprise_len, &pdu_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_IPADDRESS,
                                g_enc.agent_addr, 4u, &pdu_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_encode_i32_value(g_enc.generic_trap, tmp, sizeof(tmp), &tn);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_INTEGER,
                                tmp, tn, &pdu_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_encode_i32_value(g_enc.specific_trap, tmp, sizeof(tmp), &tn);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_INTEGER,
                                tmp, tn, &pdu_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_encode_u32_value(g_enc.time_stamp, tmp, sizeof(tmp), &tn);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_TIMETICKS,
                                tmp, tn, &pdu_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
    } else {
        rc = snmp_encode_i32_value(g_enc.request_id, tmp, sizeof(tmp), &tn);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_INTEGER,
                                tmp, tn, &pdu_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_encode_i32_value(g_enc.error_status, tmp, sizeof(tmp), &tn);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_INTEGER,
                                tmp, tn, &pdu_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_encode_i32_value(g_enc.error_index, tmp, sizeof(tmp), &tn);
        if (rc != SNMP_OK) {
            return rc;
        }
        rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_INTEGER,
                                tmp, tn, &pdu_pos);
        if (rc != SNMP_OK) {
            return rc;
        }
    }

    rc = snmp_ber_write_tlv(g_wrap_pdu, sizeof(g_wrap_pdu), pdu_pos, SNMP_TAG_SEQUENCE,
                            g_wrap_vbs, vbs_pos, &pdu_pos);
    if (rc != SNMP_OK) {
        return rc;
    }

    /* 3. Encode Message payload (version, community, PDU). */
    rc = snmp_encode_i32_value((int32_t)g_enc.version, tmp, sizeof(tmp), &tn);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_ber_write_tlv(g_wrap_msg, sizeof(g_wrap_msg), msg_pos, SNMP_TAG_INTEGER,
                            tmp, tn, &msg_pos);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_ber_write_tlv(g_wrap_msg, sizeof(g_wrap_msg), msg_pos, SNMP_TAG_OCTET_STRING,
                            g_enc.community, g_enc.community_len, &msg_pos);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_ber_write_tlv(g_wrap_msg, sizeof(g_wrap_msg), msg_pos, g_enc.pdu_type,
                            g_wrap_pdu, pdu_pos, &msg_pos);
    if (rc != SNMP_OK) {
        return rc;
    }

    /* 4. Wrap in outer SEQUENCE. */
    rc = snmp_ber_write_tlv(g_enc.out_pkt, sizeof(g_enc.out_pkt), 0u, SNMP_TAG_SEQUENCE,
                            g_wrap_msg, msg_pos, &final_len);
    if (rc != SNMP_OK) {
        return rc;
    }
    g_enc.out_len = final_len;

    if (out_buf != NULL) {
        if (final_len > out_cap) {
            return SNMP_ERR_BUF_SHORT;
        }
        snmp_copy(out_buf, g_enc.out_pkt, final_len);
    }
    return (int32_t)final_len;
}

/* ---- SNMP message decoder API ---- */

WASM_EXPORT int32_t snmp_msg_decode(const BYTE *pkt, uint32_t pkt_len) {
    SnmpTlv msg_tlv, ver_tlv, comm_tlv, pdu_tlv, vbl_tlv;
    uint32_t msg_end, p, pdu_end, vbl_end;
    int32_t ver_i32 = 0;
    int32_t rc;

    snmp_zero((BYTE *)&g_dec, (uint32_t)sizeof(g_dec));
    if (pkt == NULL || pkt_len == 0u) {
        return SNMP_ERR_BAD_ARG;
    }
    if (pkt_len > SNMP_MAX_PACKET_SIZE) {
        return SNMP_ERR_BUF_SHORT;
    }
    snmp_copy(g_dec.pkt_copy, pkt, pkt_len);
    g_dec.pkt = g_dec.pkt_copy;
    g_dec.pkt_len = pkt_len;

    /* Outer Message SEQUENCE */
    rc = snmp_ber_read_tlv(g_dec.pkt, pkt_len, 0u, &msg_tlv);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (msg_tlv.tag != SNMP_TAG_SEQUENCE) {
        return SNMP_ERR_INVALID_BER;
    }
    msg_end = msg_tlv.value_offset + msg_tlv.value_len;
    p = msg_tlv.value_offset;

    /* Version INTEGER */
    rc = snmp_ber_read_tlv(g_dec.pkt, msg_end, p, &ver_tlv);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (ver_tlv.tag != SNMP_TAG_INTEGER) {
        return SNMP_ERR_INVALID_BER;
    }
    rc = snmp_decode_i32_value(g_dec.pkt + ver_tlv.value_offset, ver_tlv.value_len, &ver_i32);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (ver_i32 != (int32_t)SNMP_VERSION_1 && ver_i32 != (int32_t)SNMP_VERSION_2C) {
        return SNMP_ERR_INVALID_VERSION;
    }
    g_dec.version = (uint32_t)ver_i32;
    p += ver_tlv.total_len;

    /* Community OCTET STRING */
    rc = snmp_ber_read_tlv(g_dec.pkt, msg_end, p, &comm_tlv);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (comm_tlv.tag != SNMP_TAG_OCTET_STRING) {
        return SNMP_ERR_INVALID_BER;
    }
    g_dec.community_offset = comm_tlv.value_offset;
    g_dec.community_len = comm_tlv.value_len;
    p += comm_tlv.total_len;

    /* PDU */
    rc = snmp_ber_read_tlv(g_dec.pkt, msg_end, p, &pdu_tlv);
    if (rc != SNMP_OK) {
        return rc;
    }
    if (!snmp_is_valid_pdu_tag(pdu_tlv.tag)) {
        return SNMP_ERR_INVALID_PDU;
    }
    g_dec.pdu_type = pdu_tlv.tag;
    pdu_end = pdu_tlv.value_offset + pdu_tlv.value_len;
    p = pdu_tlv.value_offset;

    if (g_dec.pdu_type == SNMP_PDU_TRAP_V1) {
        SnmpTlv ent_tlv, addr_tlv, gen_tlv, spec_tlv, ts_tlv;

        rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &ent_tlv);
        if (rc != SNMP_OK || ent_tlv.tag != SNMP_TAG_OID) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        g_dec.enterprise_offset = ent_tlv.value_offset;
        g_dec.enterprise_len = ent_tlv.value_len;
        p += ent_tlv.total_len;

        rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &addr_tlv);
        if (rc != SNMP_OK || addr_tlv.tag != SNMP_TAG_IPADDRESS || addr_tlv.value_len != 4u) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        snmp_copy(g_dec.agent_addr, g_dec.pkt + addr_tlv.value_offset, 4u);
        p += addr_tlv.total_len;

        rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &gen_tlv);
        if (rc != SNMP_OK || gen_tlv.tag != SNMP_TAG_INTEGER) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        rc = snmp_decode_i32_value(g_dec.pkt + gen_tlv.value_offset, gen_tlv.value_len, &g_dec.generic_trap);
        if (rc != SNMP_OK) {
            return rc;
        }
        p += gen_tlv.total_len;

        rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &spec_tlv);
        if (rc != SNMP_OK || spec_tlv.tag != SNMP_TAG_INTEGER) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        rc = snmp_decode_i32_value(g_dec.pkt + spec_tlv.value_offset, spec_tlv.value_len, &g_dec.specific_trap);
        if (rc != SNMP_OK) {
            return rc;
        }
        p += spec_tlv.total_len;

        rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &ts_tlv);
        if (rc != SNMP_OK || ts_tlv.tag != SNMP_TAG_TIMETICKS) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        rc = snmp_decode_u32_value(g_dec.pkt + ts_tlv.value_offset, ts_tlv.value_len, &g_dec.time_stamp);
        if (rc != SNMP_OK) {
            return rc;
        }
        p += ts_tlv.total_len;
    } else {
        SnmpTlv rid_tlv, es_tlv, ei_tlv;

        rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &rid_tlv);
        if (rc != SNMP_OK || rid_tlv.tag != SNMP_TAG_INTEGER) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        rc = snmp_decode_i32_value(g_dec.pkt + rid_tlv.value_offset, rid_tlv.value_len, &g_dec.request_id);
        if (rc != SNMP_OK) {
            return rc;
        }
        p += rid_tlv.total_len;

        rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &es_tlv);
        if (rc != SNMP_OK || es_tlv.tag != SNMP_TAG_INTEGER) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        rc = snmp_decode_i32_value(g_dec.pkt + es_tlv.value_offset, es_tlv.value_len, &g_dec.error_status);
        if (rc != SNMP_OK) {
            return rc;
        }
        p += es_tlv.total_len;

        rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &ei_tlv);
        if (rc != SNMP_OK || ei_tlv.tag != SNMP_TAG_INTEGER) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        rc = snmp_decode_i32_value(g_dec.pkt + ei_tlv.value_offset, ei_tlv.value_len, &g_dec.error_index);
        if (rc != SNMP_OK) {
            return rc;
        }
        p += ei_tlv.total_len;
    }

    /* VarBindList SEQUENCE */
    rc = snmp_ber_read_tlv(g_dec.pkt, pdu_end, p, &vbl_tlv);
    if (rc != SNMP_OK || vbl_tlv.tag != SNMP_TAG_SEQUENCE) {
        return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
    }
    vbl_end = vbl_tlv.value_offset + vbl_tlv.value_len;
    p = vbl_tlv.value_offset;

    while (p < vbl_end) {
        SnmpTlv vb_tlv, oid_tlv, val_tlv;
        uint32_t vb_end, vp;
        SnmpDecVb *dvb;

        if (g_dec.vb_count >= SNMP_MAX_VARBINDS) {
            return SNMP_ERR_TOO_MANY_VB;
        }
        rc = snmp_ber_read_tlv(g_dec.pkt, vbl_end, p, &vb_tlv);
        if (rc != SNMP_OK || vb_tlv.tag != SNMP_TAG_SEQUENCE) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        vb_end = vb_tlv.value_offset + vb_tlv.value_len;
        vp = vb_tlv.value_offset;

        rc = snmp_ber_read_tlv(g_dec.pkt, vb_end, vp, &oid_tlv);
        if (rc != SNMP_OK || oid_tlv.tag != SNMP_TAG_OID) {
            return (rc != SNMP_OK) ? rc : SNMP_ERR_INVALID_BER;
        }
        vp += oid_tlv.total_len;

        rc = snmp_ber_read_tlv(g_dec.pkt, vb_end, vp, &val_tlv);
        if (rc != SNMP_OK) {
            return rc;
        }

        dvb = &g_dec.vbs[g_dec.vb_count++];
        dvb->oid_offset = oid_tlv.value_offset;
        dvb->oid_len = oid_tlv.value_len;
        dvb->val_tag = val_tlv.tag;
        dvb->val_offset = val_tlv.value_offset;
        dvb->val_len = val_tlv.value_len;

        p += vb_tlv.total_len;
    }

    g_dec.valid = 1u;
    return SNMP_OK;
}

/* ---- Decoded message getters ---- */

WASM_EXPORT uint32_t snmp_dec_version(void) { return g_dec.valid ? g_dec.version : 0u; }
WASM_EXPORT uint32_t snmp_dec_pdu_type(void) { return g_dec.valid ? g_dec.pdu_type : 0u; }
WASM_EXPORT int32_t snmp_dec_request_id(void) { return g_dec.valid ? g_dec.request_id : 0; }
WASM_EXPORT int32_t snmp_dec_error_status(void) { return g_dec.valid ? g_dec.error_status : 0; }
WASM_EXPORT int32_t snmp_dec_error_index(void) { return g_dec.valid ? g_dec.error_index : 0; }
WASM_EXPORT int32_t snmp_dec_generic_trap(void) { return g_dec.valid ? g_dec.generic_trap : 0; }
WASM_EXPORT int32_t snmp_dec_specific_trap(void) { return g_dec.valid ? g_dec.specific_trap : 0; }
WASM_EXPORT uint32_t snmp_dec_time_stamp(void) { return g_dec.valid ? g_dec.time_stamp : 0u; }
WASM_EXPORT uint32_t snmp_dec_varbind_count(void) { return g_dec.valid ? g_dec.vb_count : 0u; }

WASM_EXPORT int32_t snmp_dec_community(BYTE *out, uint32_t out_cap) {
    if (!g_dec.valid || out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (g_dec.community_len > out_cap) {
        return SNMP_ERR_BUF_SHORT;
    }
    if (g_dec.community_len > 0u) {
        snmp_copy(out, g_dec.pkt + g_dec.community_offset, g_dec.community_len);
    }
    return (int32_t)g_dec.community_len;
}

WASM_EXPORT int32_t snmp_dec_agent_addr(BYTE *out4) {
    if (!g_dec.valid || out4 == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    snmp_copy(out4, g_dec.agent_addr, 4u);
    return 4;
}

WASM_EXPORT int32_t snmp_dec_enterprise_str(BYTE *out, uint32_t out_cap) {
    if (!g_dec.valid || out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (g_dec.pdu_type != SNMP_PDU_TRAP_V1) {
        return SNMP_ERR_TYPE;
    }
    return snmp_oid_decode_str(g_dec.pkt + g_dec.enterprise_offset, g_dec.enterprise_len, out, out_cap);
}

WASM_EXPORT int32_t snmp_dec_vb_oid_str(uint32_t idx, BYTE *out, uint32_t out_cap) {
    if (!g_dec.valid || out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (idx >= g_dec.vb_count) {
        return SNMP_ERR_INDEX;
    }
    return snmp_oid_decode_str(g_dec.pkt + g_dec.vbs[idx].oid_offset, g_dec.vbs[idx].oid_len, out, out_cap);
}

WASM_EXPORT uint32_t snmp_dec_vb_val_tag(uint32_t idx) {
    if (!g_dec.valid || idx >= g_dec.vb_count) {
        return 0u;
    }
    return g_dec.vbs[idx].val_tag;
}

WASM_EXPORT uint32_t snmp_dec_vb_val_len(uint32_t idx) {
    if (!g_dec.valid || idx >= g_dec.vb_count) {
        return 0u;
    }
    return g_dec.vbs[idx].val_len;
}

WASM_EXPORT int32_t snmp_dec_vb_val_bytes(uint32_t idx, BYTE *out, uint32_t out_cap) {
    const SnmpDecVb *vb;
    if (!g_dec.valid || out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (idx >= g_dec.vb_count) {
        return SNMP_ERR_INDEX;
    }
    vb = &g_dec.vbs[idx];
    if (vb->val_len > out_cap) {
        return SNMP_ERR_BUF_SHORT;
    }
    if (vb->val_len > 0u) {
        snmp_copy(out, g_dec.pkt + vb->val_offset, vb->val_len);
    }
    return (int32_t)vb->val_len;
}

WASM_EXPORT int32_t snmp_dec_vb_val_i32(uint32_t idx, int32_t *out_val) {
    const SnmpDecVb *vb;
    if (!g_dec.valid || out_val == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (idx >= g_dec.vb_count) {
        return SNMP_ERR_INDEX;
    }
    vb = &g_dec.vbs[idx];
    if (vb->val_tag != SNMP_TAG_INTEGER) {
        return SNMP_ERR_TYPE;
    }
    return snmp_decode_i32_value(g_dec.pkt + vb->val_offset, vb->val_len, out_val);
}

WASM_EXPORT int32_t snmp_dec_vb_val_i64(uint32_t idx, int64_t *out_val) {
    const SnmpDecVb *vb;
    if (!g_dec.valid || out_val == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (idx >= g_dec.vb_count) {
        return SNMP_ERR_INDEX;
    }
    vb = &g_dec.vbs[idx];
    if (vb->val_tag != SNMP_TAG_INTEGER) {
        return SNMP_ERR_TYPE;
    }
    return snmp_decode_i64_value(g_dec.pkt + vb->val_offset, vb->val_len, out_val);
}

WASM_EXPORT int32_t snmp_dec_vb_val_u32(uint32_t idx, uint32_t *out_val) {
    const SnmpDecVb *vb;
    if (!g_dec.valid || out_val == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (idx >= g_dec.vb_count) {
        return SNMP_ERR_INDEX;
    }
    vb = &g_dec.vbs[idx];
    if (vb->val_tag != SNMP_TAG_COUNTER32 &&
        vb->val_tag != SNMP_TAG_GAUGE32 &&
        vb->val_tag != SNMP_TAG_TIMETICKS) {
        return SNMP_ERR_TYPE;
    }
    return snmp_decode_u32_value(g_dec.pkt + vb->val_offset, vb->val_len, out_val);
}

WASM_EXPORT int32_t snmp_dec_vb_val_u64(uint32_t idx, uint64_t *out_val) {
    const SnmpDecVb *vb;
    if (!g_dec.valid || out_val == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (idx >= g_dec.vb_count) {
        return SNMP_ERR_INDEX;
    }
    vb = &g_dec.vbs[idx];
    if (vb->val_tag != SNMP_TAG_COUNTER64) {
        return SNMP_ERR_TYPE;
    }
    return snmp_decode_u64_value(g_dec.pkt + vb->val_offset, vb->val_len, out_val);
}

WASM_EXPORT int32_t snmp_dec_vb_val_oid_str(uint32_t idx, BYTE *out, uint32_t out_cap) {
    const SnmpDecVb *vb;
    if (!g_dec.valid || out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (idx >= g_dec.vb_count) {
        return SNMP_ERR_INDEX;
    }
    vb = &g_dec.vbs[idx];
    if (vb->val_tag != SNMP_TAG_OID) {
        return SNMP_ERR_TYPE;
    }
    return snmp_oid_decode_str(g_dec.pkt + vb->val_offset, vb->val_len, out, out_cap);
}

WASM_EXPORT int32_t snmp_dec_vb_val_ip4(uint32_t idx, BYTE *out4) {
    const SnmpDecVb *vb;
    if (!g_dec.valid || out4 == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    if (idx >= g_dec.vb_count) {
        return SNMP_ERR_INDEX;
    }
    vb = &g_dec.vbs[idx];
    if (vb->val_tag != SNMP_TAG_IPADDRESS || vb->val_len != 4u) {
        return SNMP_ERR_TYPE;
    }
    snmp_copy(out4, g_dec.pkt + vb->val_offset, 4u);
    return 4;
}

/* Note: helper kept to allow signed-64 encoding directly if needed. */
WASM_EXPORT int32_t snmp_ber_encode_i64(int64_t value, BYTE *out, uint32_t out_cap) {
    BYTE tmp[12];
    uint32_t n = 0u;
    uint32_t end_pos = 0u;
    int32_t rc;
    if (out == NULL) {
        return SNMP_ERR_BAD_ARG;
    }
    rc = snmp_encode_i64_value(value, tmp, sizeof(tmp), &n);
    if (rc != SNMP_OK) {
        return rc;
    }
    rc = snmp_ber_write_tlv(out, out_cap, 0u, SNMP_TAG_INTEGER, tmp, n, &end_pos);
    return (rc == SNMP_OK) ? (int32_t)end_pos : rc;
}
