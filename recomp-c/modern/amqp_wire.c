/*
 * Modern AMQP 0-9-1 wire-format frame codec ported to standalone C for
 * wasm32-freestanding.
 *
 * Specifications:
 *   - AMQP 0-9-1 Core Specification (amqp0-9-1.pdf / amqp0-9-1.stripped.xml):
 *       Section 2.2:   Protocol Header ("AMQP\x00\x00\x09\x01")
 *       Section 2.3.5: Frame Format (7-byte header, payload, 0xCE frame-end)
 *       Section 4.2.3: General Frame Format (METHOD=1, HEADER=2, BODY=3, HEARTBEAT=8)
 *       Section 4.2.5: Field Types (shortstr, longstr, packed bits, field tables)
 *       Section 4.2.6: Content Framing (class_id, weight, 64-bit body_size, properties)
 *       Section 4.2.7: Heartbeat Frames
 *   - RabbitMQ AMQP 0-9-1 Field Table Errata:
 *       Field tags t/b/B/U/s/u/I/i/L/l/f/d/D/S/A/T/F/V
 *       Exchange.Bind/Unbind (40.30/31/40/51) and Basic.Nack (60.120)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define AMQP_ABI_VERSION        0x00010000u
#define AMQP_SCRATCH_SIZE       8192u
#define AMQP_FRAME_BUF_SIZE     8192u
#define AMQP_STR_BUF_SIZE       512u
#define AMQP_MAX_NEST_DEPTH     16u

static BYTE g_amqp_scratch[AMQP_SCRATCH_SIZE];
static BYTE g_amqp_frame_buf[AMQP_FRAME_BUF_SIZE];
static BYTE g_amqp_str_buf[AMQP_STR_BUF_SIZE];

/* ---- Status / error codes ---- */

#define AMQP_OK                  0
#define AMQP_MORE                1
#define AMQP_DONE                2
#define AMQP_ERR_INVALID        -1
#define AMQP_ERR_BUFFER_SMALL   -2
#define AMQP_ERR_TRUNCATED      -3
#define AMQP_ERR_BAD_PROTO      -4
#define AMQP_ERR_BAD_FRAME_TYPE -5
#define AMQP_ERR_BAD_FRAME_END  -6
#define AMQP_ERR_BAD_CHANNEL    -7
#define AMQP_ERR_BAD_LENGTH     -8
#define AMQP_ERR_BAD_CLASS      -9
#define AMQP_ERR_BAD_METHOD     -10
#define AMQP_ERR_BAD_FIELD_TYPE -11
#define AMQP_ERR_BAD_FLAG       -12
#define AMQP_ERR_NOT_FOUND      -13
#define AMQP_ERR_OVERFLOW       -14
#define AMQP_ERR_BAD_STR        -15
#define AMQP_ERR_BAD_WEIGHT     -16

/* ---- AMQP 0-9-1 wire constants ---- */

#define AMQP_PROTO_HEADER_LEN   8u
#define AMQP_PROTO_ID           0u
#define AMQP_PROTO_MAJOR        0u
#define AMQP_PROTO_MINOR        9u
#define AMQP_PROTO_REVISION     1u

#define AMQP_FRAME_HEADER_LEN   7u
#define AMQP_FRAME_END_LEN      1u
#define AMQP_FRAME_OVERHEAD     8u
#define AMQP_FRAME_END          0xCEu
#define AMQP_FRAME_MIN_SIZE     4096u
#define AMQP_DEFAULT_FRAME_MAX  131072u

/* Frame types */
#define AMQP_FRAME_METHOD       1u
#define AMQP_FRAME_HEADER       2u
#define AMQP_FRAME_BODY         3u
#define AMQP_FRAME_HEARTBEAT    8u

/* Class IDs */
#define AMQP_CLASS_CONNECTION   10u
#define AMQP_CLASS_CHANNEL      20u
#define AMQP_CLASS_EXCHANGE     40u
#define AMQP_CLASS_QUEUE        50u
#define AMQP_CLASS_BASIC        60u
#define AMQP_CLASS_TX           90u

/* Basic content property count (bits 15..2) */
#define AMQP_BASIC_PROP_COUNT   14u
#define AMQP_PROP_ABSENT        0xFFFFFFFFu

/* ---- Freestanding memory & string helpers ---- */

static INTERNAL void amqp_memcpy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static INTERNAL void amqp_memset(BYTE *dst, BYTE val, DWORD n) {
    DWORD i;
    for (i = 0; i < n; i++) {
        dst[i] = val;
    }
}

static INTERNAL DWORD amqp_cstr_len(const BYTE *s) {
    DWORD n = 0;
    if (!s) return 0;
    while (s[n] != 0) n++;
    return n;
}

static INTERNAL int amqp_bytes_eq(const BYTE *a, DWORD alen, const BYTE *b, DWORD blen) {
    DWORD i;
    if (alen != blen) return 0;
    for (i = 0; i < alen; i++) {
        if (a[i] != b[i]) return 0;
    }
    return 1;
}

/* ---- Big-endian wire helpers ---- */

static INTERNAL WORD amqp_rd_u16be(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

static INTERNAL DWORD amqp_rd_u32be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

static INTERNAL void amqp_wr_u16be(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static INTERNAL void amqp_wr_u32be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static INTERNAL void amqp_wr_u64be_parts(BYTE *p, DWORD hi, DWORD lo) {
    amqp_wr_u32be(p, hi);
    amqp_wr_u32be(p + 4, lo);
}

static INTERNAL DWORD amqp_f32_to_bits(float v) {
    union {
        float f;
        DWORD u;
    } conv;
    conv.f = v;
    return conv.u;
}

static INTERNAL float amqp_bits_to_f32(DWORD bits) {
    union {
        float f;
        DWORD u;
    } conv;
    conv.u = bits;
    return conv.f;
}

static INTERNAL void amqp_f64_to_parts(double v, DWORD *out_hi, DWORD *out_lo) {
    union {
        double d;
        uint64_t u;
    } conv;
    conv.d = v;
    *out_hi = (DWORD)(conv.u >> 32);
    *out_lo = (DWORD)(conv.u & 0xFFFFFFFFu);
}

static INTERNAL double amqp_parts_to_f64(DWORD hi, DWORD lo) {
    union {
        double d;
        uint64_t u;
    } conv;
    conv.u = ((uint64_t)hi << 32) | (uint64_t)lo;
    return conv.d;
}

/* ---- Module ABI exports ---- */

WASM_EXPORT DWORD amqp_abi_version(void) {
    return AMQP_ABI_VERSION;
}

WASM_EXPORT BYTE *amqp_get_scratch_ptr(void) {
    return g_amqp_scratch;
}

WASM_EXPORT DWORD amqp_get_scratch_size(void) {
    return AMQP_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *amqp_get_frame_buf_ptr(void) {
    return g_amqp_frame_buf;
}

WASM_EXPORT DWORD amqp_get_frame_buf_size(void) {
    return AMQP_FRAME_BUF_SIZE;
}

WASM_EXPORT BYTE *amqp_get_str_buf_ptr(void) {
    return g_amqp_str_buf;
}

WASM_EXPORT DWORD amqp_get_str_buf_size(void) {
    return AMQP_STR_BUF_SIZE;
}

/* ---- Protocol header ("AMQP\x00\x00\x09\x01") ---- */

WASM_EXPORT LONG amqp_encode_proto_header_ver(
    BYTE *out, DWORD out_cap,
    BYTE proto_id, BYTE major, BYTE minor, BYTE revision
) {
    if (!out) return AMQP_ERR_INVALID;
    if (out_cap < AMQP_PROTO_HEADER_LEN) return AMQP_ERR_BUFFER_SMALL;
    out[0] = (BYTE)'A';
    out[1] = (BYTE)'M';
    out[2] = (BYTE)'Q';
    out[3] = (BYTE)'P';
    out[4] = proto_id;
    out[5] = major;
    out[6] = minor;
    out[7] = revision;
    return (LONG)AMQP_PROTO_HEADER_LEN;
}

WASM_EXPORT LONG amqp_encode_proto_header(BYTE *out, DWORD out_cap) {
    return amqp_encode_proto_header_ver(
        out, out_cap,
        AMQP_PROTO_ID, AMQP_PROTO_MAJOR, AMQP_PROTO_MINOR, AMQP_PROTO_REVISION
    );
}

WASM_EXPORT LONG amqp_validate_proto_header(const BYTE *buf, DWORD len) {
    if (!buf) return AMQP_ERR_INVALID;
    if (len < AMQP_PROTO_HEADER_LEN) return AMQP_ERR_TRUNCATED;
    if (buf[0] != (BYTE)'A' || buf[1] != (BYTE)'M' ||
        buf[2] != (BYTE)'Q' || buf[3] != (BYTE)'P') {
        return AMQP_ERR_BAD_PROTO;
    }
    if (buf[4] != AMQP_PROTO_ID || buf[5] != AMQP_PROTO_MAJOR ||
        buf[6] != AMQP_PROTO_MINOR || buf[7] != AMQP_PROTO_REVISION) {
        return AMQP_ERR_BAD_PROTO;
    }
    return AMQP_OK;
}

WASM_EXPORT LONG amqp_decode_proto_header(
    const BYTE *buf, DWORD len, DWORD *out_packed_ver
) {
    if (!buf || !out_packed_ver) return AMQP_ERR_INVALID;
    if (len < AMQP_PROTO_HEADER_LEN) return AMQP_ERR_TRUNCATED;
    if (buf[0] != (BYTE)'A' || buf[1] != (BYTE)'M' ||
        buf[2] != (BYTE)'Q' || buf[3] != (BYTE)'P') {
        return AMQP_ERR_BAD_PROTO;
    }
    *out_packed_ver = ((DWORD)buf[4] << 24) |
                      ((DWORD)buf[5] << 16) |
                      ((DWORD)buf[6] << 8)  |
                      ((DWORD)buf[7]);
    return (LONG)AMQP_PROTO_HEADER_LEN;
}

/* ---- Shortstr / longstr / packed-bitfield helpers ---- */

WASM_EXPORT LONG amqp_shortstr_encode(
    BYTE *out, DWORD out_cap, const BYTE *str, DWORD len
) {
    if (!out) return AMQP_ERR_INVALID;
    if (len > 0 && !str) return AMQP_ERR_INVALID;
    if (len > 255u) return AMQP_ERR_BAD_STR;
    if (out_cap < 1u + len) return AMQP_ERR_BUFFER_SMALL;
    out[0] = (BYTE)len;
    if (len > 0) {
        amqp_memcpy(out + 1, str, len);
    }
    return (LONG)(1u + len);
}

WASM_EXPORT LONG amqp_shortstr_decode(
    const BYTE *buf, DWORD buf_len,
    DWORD *out_str_off, DWORD *out_str_len
) {
    DWORD slen;
    if (!buf || !out_str_off || !out_str_len) return AMQP_ERR_INVALID;
    if (buf_len < 1u) return AMQP_ERR_TRUNCATED;
    slen = (DWORD)buf[0];
    if (buf_len < 1u + slen) return AMQP_ERR_TRUNCATED;
    *out_str_off = 1u;
    *out_str_len = slen;
    return (LONG)(1u + slen);
}

WASM_EXPORT LONG amqp_longstr_encode(
    BYTE *out, DWORD out_cap, const BYTE *data, DWORD len
) {
    if (!out) return AMQP_ERR_INVALID;
    if (len > 0 && !data) return AMQP_ERR_INVALID;
    if (len > 0x7FFFFFFBu) return AMQP_ERR_OVERFLOW;
    if (out_cap < 4u + len) return AMQP_ERR_BUFFER_SMALL;
    amqp_wr_u32be(out, len);
    if (len > 0) {
        amqp_memcpy(out + 4, data, len);
    }
    return (LONG)(4u + len);
}

WASM_EXPORT LONG amqp_longstr_decode(
    const BYTE *buf, DWORD buf_len,
    DWORD *out_data_off, DWORD *out_data_len
) {
    DWORD dlen;
    if (!buf || !out_data_off || !out_data_len) return AMQP_ERR_INVALID;
    if (buf_len < 4u) return AMQP_ERR_TRUNCATED;
    dlen = amqp_rd_u32be(buf);
    if (dlen > buf_len - 4u) return AMQP_ERR_TRUNCATED;
    if (dlen > 0x7FFFFFFBu) return AMQP_ERR_OVERFLOW;
    *out_data_off = 4u;
    *out_data_len = dlen;
    return (LONG)(4u + dlen);
}

WASM_EXPORT DWORD amqp_bits_byte_len(DWORD bit_count) {
    if (bit_count == 0u) return 0u;
    return (bit_count + 7u) >> 3;
}

WASM_EXPORT LONG amqp_bits_pack(
    BYTE *out, DWORD out_cap, const BYTE *bits, DWORD bit_count
) {
    DWORD nbytes;
    DWORD i;
    if (!out) return AMQP_ERR_INVALID;
    if (bit_count > 0 && !bits) return AMQP_ERR_INVALID;
    nbytes = amqp_bits_byte_len(bit_count);
    if (out_cap < nbytes) return AMQP_ERR_BUFFER_SMALL;
    amqp_memset(out, 0, nbytes);
    for (i = 0; i < bit_count; i++) {
        if (bits[i] != 0) {
            out[i >> 3] = (BYTE)(out[i >> 3] | (BYTE)(1u << (i & 7u)));
        }
    }
    return (LONG)nbytes;
}

WASM_EXPORT LONG amqp_bits_unpack(
    const BYTE *buf, DWORD buf_len, BYTE *out_bits, DWORD bit_count
) {
    DWORD nbytes;
    DWORD i;
    if (!buf) return AMQP_ERR_INVALID;
    if (bit_count > 0 && !out_bits) return AMQP_ERR_INVALID;
    nbytes = amqp_bits_byte_len(bit_count);
    if (buf_len < nbytes) return AMQP_ERR_TRUNCATED;
    for (i = 0; i < bit_count; i++) {
        out_bits[i] = (BYTE)((buf[i >> 3] >> (i & 7u)) & 1u);
    }
    return (LONG)nbytes;
}

WASM_EXPORT LONG amqp_bits_get(const BYTE *buf, DWORD buf_len, DWORD bit_index) {
    DWORD byte_idx = bit_index >> 3;
    if (!buf) return AMQP_ERR_INVALID;
    if (byte_idx >= buf_len) return AMQP_ERR_TRUNCATED;
    return (LONG)((buf[byte_idx] >> (bit_index & 7u)) & 1u);
}

WASM_EXPORT LONG amqp_bits_set(BYTE *buf, DWORD buf_len, DWORD bit_index, BYTE val) {
    DWORD byte_idx = bit_index >> 3;
    BYTE mask = (BYTE)(1u << (bit_index & 7u));
    if (!buf) return AMQP_ERR_INVALID;
    if (byte_idx >= buf_len) return AMQP_ERR_BUFFER_SMALL;
    if (val != 0) {
        buf[byte_idx] = (BYTE)(buf[byte_idx] | mask);
    } else {
        buf[byte_idx] = (BYTE)(buf[byte_idx] & (BYTE)(~mask));
    }
    return AMQP_OK;
}

/* ---- Frame header + payload + 0xCE frame-end codec ---- */

WASM_EXPORT DWORD amqp_is_valid_frame_type(BYTE frame_type) {
    switch (frame_type) {
        case AMQP_FRAME_METHOD:
        case AMQP_FRAME_HEADER:
        case AMQP_FRAME_BODY:
        case AMQP_FRAME_HEARTBEAT:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT LONG amqp_frame_header_encode(
    BYTE *out, DWORD out_cap, BYTE frame_type, WORD channel, DWORD payload_size
) {
    if (!out) return AMQP_ERR_INVALID;
    if (!amqp_is_valid_frame_type(frame_type)) return AMQP_ERR_BAD_FRAME_TYPE;
    if (frame_type == AMQP_FRAME_HEARTBEAT && (channel != 0u || payload_size != 0u)) {
        return AMQP_ERR_BAD_CHANNEL;
    }
    if (out_cap < AMQP_FRAME_HEADER_LEN) return AMQP_ERR_BUFFER_SMALL;
    out[0] = frame_type;
    amqp_wr_u16be(out + 1, channel);
    amqp_wr_u32be(out + 3, payload_size);
    return (LONG)AMQP_FRAME_HEADER_LEN;
}

WASM_EXPORT LONG amqp_frame_encode(
    BYTE *out, DWORD out_cap,
    BYTE frame_type, WORD channel,
    const BYTE *payload, DWORD payload_size
) {
    if (!out) return AMQP_ERR_INVALID;
    if (payload_size > 0 && !payload) return AMQP_ERR_INVALID;
    if (!amqp_is_valid_frame_type(frame_type)) return AMQP_ERR_BAD_FRAME_TYPE;
    if (frame_type == AMQP_FRAME_HEARTBEAT) {
        if (channel != 0u) return AMQP_ERR_BAD_CHANNEL;
        if (payload_size != 0u) return AMQP_ERR_BAD_LENGTH;
    }
    if (payload_size > 0x7FFFFFF7u) return AMQP_ERR_OVERFLOW;
    if (out_cap < AMQP_FRAME_OVERHEAD + payload_size) return AMQP_ERR_BUFFER_SMALL;

    out[0] = frame_type;
    amqp_wr_u16be(out + 1, channel);
    amqp_wr_u32be(out + 3, payload_size);
    if (payload_size > 0) {
        amqp_memcpy(out + AMQP_FRAME_HEADER_LEN, payload, payload_size);
    }
    out[AMQP_FRAME_HEADER_LEN + payload_size] = (BYTE)AMQP_FRAME_END;
    return (LONG)(AMQP_FRAME_OVERHEAD + payload_size);
}

WASM_EXPORT LONG amqp_frame_decode(
    const BYTE *buf, DWORD buf_len,
    BYTE *out_type, WORD *out_channel,
    DWORD *out_payload_off, DWORD *out_payload_size
) {
    BYTE ftype;
    WORD ch;
    DWORD psize;
    DWORD total;

    if (!buf || !out_type || !out_channel || !out_payload_off || !out_payload_size) {
        return AMQP_ERR_INVALID;
    }
    if (buf_len < AMQP_FRAME_OVERHEAD) return AMQP_ERR_TRUNCATED;

    ftype = buf[0];
    if (!amqp_is_valid_frame_type(ftype)) return AMQP_ERR_BAD_FRAME_TYPE;

    ch = amqp_rd_u16be(buf + 1);
    psize = amqp_rd_u32be(buf + 3);
    if (psize > buf_len - AMQP_FRAME_OVERHEAD) return AMQP_ERR_TRUNCATED;
    if (psize > 0x7FFFFFF7u) return AMQP_ERR_OVERFLOW;

    total = AMQP_FRAME_OVERHEAD + psize;
    if (buf[AMQP_FRAME_HEADER_LEN + psize] != (BYTE)AMQP_FRAME_END) {
        return AMQP_ERR_BAD_FRAME_END;
    }
    if (ftype == AMQP_FRAME_HEARTBEAT) {
        if (ch != 0u) return AMQP_ERR_BAD_CHANNEL;
        if (psize != 0u) return AMQP_ERR_BAD_LENGTH;
    }

    *out_type = ftype;
    *out_channel = ch;
    *out_payload_off = AMQP_FRAME_HEADER_LEN;
    *out_payload_size = psize;
    return (LONG)total;
}

WASM_EXPORT LONG amqp_heartbeat_encode(BYTE *out, DWORD out_cap) {
    return amqp_frame_encode(out, out_cap, AMQP_FRAME_HEARTBEAT, 0u, NULL, 0u);
}

WASM_EXPORT LONG amqp_heartbeat_validate(const BYTE *buf, DWORD len) {
    BYTE ftype = 0;
    WORD ch = 0;
    DWORD poff = 0;
    DWORD psize = 0;
    LONG rc = amqp_frame_decode(buf, len, &ftype, &ch, &poff, &psize);
    if (rc < 0) return rc;
    if (ftype != AMQP_FRAME_HEARTBEAT) return AMQP_ERR_BAD_FRAME_TYPE;
    if (ch != 0u) return AMQP_ERR_BAD_CHANNEL;
    if (psize != 0u) return AMQP_ERR_BAD_LENGTH;
    return rc;
}

WASM_EXPORT LONG amqp_method_frame_encode(
    BYTE *out, DWORD out_cap,
    WORD channel, WORD class_id, WORD method_id,
    const BYTE *args, DWORD args_len
) {
    DWORD psize;
    if (!out) return AMQP_ERR_INVALID;
    if (args_len > 0 && !args) return AMQP_ERR_INVALID;
    if (args_len > 0x7FFFFFF3u) return AMQP_ERR_OVERFLOW;
    psize = 4u + args_len;
    if (out_cap < AMQP_FRAME_OVERHEAD + psize) return AMQP_ERR_BUFFER_SMALL;

    out[0] = (BYTE)AMQP_FRAME_METHOD;
    amqp_wr_u16be(out + 1, channel);
    amqp_wr_u32be(out + 3, psize);
    amqp_wr_u16be(out + 7, class_id);
    amqp_wr_u16be(out + 9, method_id);
    if (args_len > 0) {
        amqp_memcpy(out + 11, args, args_len);
    }
    out[AMQP_FRAME_HEADER_LEN + psize] = (BYTE)AMQP_FRAME_END;
    return (LONG)(AMQP_FRAME_OVERHEAD + psize);
}

WASM_EXPORT LONG amqp_method_frame_decode(
    const BYTE *buf, DWORD buf_len,
    WORD *out_channel, WORD *out_class_id, WORD *out_method_id,
    DWORD *out_args_off, DWORD *out_args_len
) {
    BYTE ftype = 0;
    WORD ch = 0;
    DWORD poff = 0;
    DWORD psize = 0;
    LONG total;

    if (!out_channel || !out_class_id || !out_method_id ||
        !out_args_off || !out_args_len) {
        return AMQP_ERR_INVALID;
    }
    total = amqp_frame_decode(buf, buf_len, &ftype, &ch, &poff, &psize);
    if (total < 0) return total;
    if (ftype != AMQP_FRAME_METHOD) return AMQP_ERR_BAD_FRAME_TYPE;
    if (psize < 4u) return AMQP_ERR_BAD_LENGTH;

    *out_channel = ch;
    *out_class_id = amqp_rd_u16be(buf + poff);
    *out_method_id = amqp_rd_u16be(buf + poff + 2);
    *out_args_off = poff + 4u;
    *out_args_len = psize - 4u;
    return total;
}

WASM_EXPORT LONG amqp_body_frame_encode(
    BYTE *out, DWORD out_cap,
    WORD channel, const BYTE *data, DWORD data_len
) {
    return amqp_frame_encode(out, out_cap, AMQP_FRAME_BODY, channel, data, data_len);
}

WASM_EXPORT LONG amqp_body_frame_decode(
    const BYTE *buf, DWORD buf_len,
    WORD *out_channel, DWORD *out_data_off, DWORD *out_data_len
) {
    BYTE ftype = 0;
    WORD ch = 0;
    DWORD poff = 0;
    DWORD psize = 0;
    LONG total;

    if (!out_channel || !out_data_off || !out_data_len) return AMQP_ERR_INVALID;
    total = amqp_frame_decode(buf, buf_len, &ftype, &ch, &poff, &psize);
    if (total < 0) return total;
    if (ftype != AMQP_FRAME_BODY) return AMQP_ERR_BAD_FRAME_TYPE;

    *out_channel = ch;
    *out_data_off = poff;
    *out_data_len = psize;
    return total;
}

WASM_EXPORT LONG amqp_body_chunk_count(DWORD body_len, DWORD frame_max) {
    DWORD max_payload;
    if (body_len == 0u) return 0;
    if (frame_max == 0u) return 1;
    if (frame_max <= AMQP_FRAME_OVERHEAD) return AMQP_ERR_BAD_LENGTH;
    max_payload = frame_max - AMQP_FRAME_OVERHEAD;
    return (LONG)((body_len + max_payload - 1u) / max_payload);
}

WASM_EXPORT LONG amqp_body_frame_split(
    BYTE *out, DWORD out_cap,
    WORD channel, const BYTE *body, DWORD body_len,
    DWORD frame_max, DWORD *out_frames_written
) {
    DWORD max_payload;
    DWORD body_pos = 0;
    DWORD out_pos = 0;
    DWORD count = 0;

    if (!out || !out_frames_written) return AMQP_ERR_INVALID;
    if (body_len > 0 && !body) return AMQP_ERR_INVALID;
    if (frame_max == 0u) {
        max_payload = body_len;
    } else if (frame_max <= AMQP_FRAME_OVERHEAD) {
        return AMQP_ERR_BAD_LENGTH;
    } else {
        max_payload = frame_max - AMQP_FRAME_OVERHEAD;
    }

    while (body_pos < body_len) {
        DWORD chunk = body_len - body_pos;
        LONG n;
        if (chunk > max_payload) chunk = max_payload;
        if (out_pos > out_cap) return AMQP_ERR_BUFFER_SMALL;
        n = amqp_body_frame_encode(
            out + out_pos, out_cap - out_pos,
            channel, body + body_pos, chunk
        );
        if (n < 0) return n;
        out_pos += (DWORD)n;
        body_pos += chunk;
        count++;
    }

    *out_frames_written = count;
    return (LONG)out_pos;
}

/* ---- Content header frame codec (AMQP 0-9-1 Section 4.2.6.1) ---- */

WASM_EXPORT LONG amqp_content_header_encode(
    BYTE *out, DWORD out_cap,
    WORD channel, WORD class_id, WORD weight,
    DWORD body_size_hi, DWORD body_size_lo,
    WORD prop_flags, const BYTE *props, DWORD props_len
) {
    DWORD psize;
    if (!out) return AMQP_ERR_INVALID;
    if (props_len > 0 && !props) return AMQP_ERR_INVALID;
    if (weight != 0u) return AMQP_ERR_BAD_WEIGHT;
    if (props_len > 0x7FFFFFE9u) return AMQP_ERR_OVERFLOW;
    psize = 14u + props_len; /* class(2) + weight(2) + body_size(8) + flags(2) */
    if (out_cap < AMQP_FRAME_OVERHEAD + psize) return AMQP_ERR_BUFFER_SMALL;

    out[0] = (BYTE)AMQP_FRAME_HEADER;
    amqp_wr_u16be(out + 1, channel);
    amqp_wr_u32be(out + 3, psize);
    amqp_wr_u16be(out + 7, class_id);
    amqp_wr_u16be(out + 9, weight);
    amqp_wr_u64be_parts(out + 11, body_size_hi, body_size_lo);
    amqp_wr_u16be(out + 19, prop_flags);
    if (props_len > 0) {
        amqp_memcpy(out + 21, props, props_len);
    }
    out[AMQP_FRAME_HEADER_LEN + psize] = (BYTE)AMQP_FRAME_END;
    return (LONG)(AMQP_FRAME_OVERHEAD + psize);
}

WASM_EXPORT LONG amqp_content_header_decode(
    const BYTE *buf, DWORD buf_len,
    WORD *out_channel, WORD *out_class_id, WORD *out_weight,
    DWORD *out_body_size_hi, DWORD *out_body_size_lo,
    WORD *out_prop_flags, DWORD *out_props_off, DWORD *out_props_len
) {
    BYTE ftype = 0;
    WORD ch = 0;
    DWORD poff = 0;
    DWORD psize = 0;
    LONG total;
    WORD weight;
    WORD first_flags;
    DWORD cursor;
    DWORD end;

    if (!out_channel || !out_class_id || !out_weight ||
        !out_body_size_hi || !out_body_size_lo ||
        !out_prop_flags || !out_props_off || !out_props_len) {
        return AMQP_ERR_INVALID;
    }
    total = amqp_frame_decode(buf, buf_len, &ftype, &ch, &poff, &psize);
    if (total < 0) return total;
    if (ftype != AMQP_FRAME_HEADER) return AMQP_ERR_BAD_FRAME_TYPE;
    if (psize < 14u) return AMQP_ERR_BAD_LENGTH;

    weight = amqp_rd_u16be(buf + poff + 2);
    if (weight != 0u) return AMQP_ERR_BAD_WEIGHT;

    first_flags = amqp_rd_u16be(buf + poff + 12);
    cursor = poff + 14u;
    end = poff + psize;

    /* Skip any continuation property-flag words (bit 0 set). */
    if ((first_flags & 0x0001u) != 0u) {
        WORD ext = first_flags;
        DWORD guard = 0;
        while ((ext & 0x0001u) != 0u) {
            if (cursor + 2u > end) return AMQP_ERR_TRUNCATED;
            ext = amqp_rd_u16be(buf + cursor);
            cursor += 2u;
            guard++;
            if (guard > 16u) return AMQP_ERR_BAD_FLAG;
        }
    }

    *out_channel = ch;
    *out_class_id = amqp_rd_u16be(buf + poff);
    *out_weight = weight;
    *out_body_size_hi = amqp_rd_u32be(buf + poff + 4);
    *out_body_size_lo = amqp_rd_u32be(buf + poff + 8);
    *out_prop_flags = first_flags;
    *out_props_off = cursor;
    *out_props_len = end - cursor;
    return total;
}

/*
 * Basic content property types indexed by bit position 0..13 (flags bit 15..2):
 *   0 (0x8000): content-type     (shortstr)
 *   1 (0x4000): content-encoding (shortstr)
 *   2 (0x2000): headers          (table)
 *   3 (0x1000): delivery-mode    (octet)
 *   4 (0x0800): priority         (octet)
 *   5 (0x0400): correlation-id   (shortstr)
 *   6 (0x0200): reply-to         (shortstr)
 *   7 (0x0100): expiration       (shortstr)
 *   8 (0x0080): message-id       (shortstr)
 *   9 (0x0040): timestamp        (uint64)
 *  10 (0x0020): type             (shortstr)
 *  11 (0x0010): user-id          (shortstr)
 *  12 (0x0008): app-id           (shortstr)
 *  13 (0x0004): reserved         (shortstr)
 */
#define AMQP_PKIND_SHORTSTR 1u
#define AMQP_PKIND_OCTET    2u
#define AMQP_PKIND_UINT64   3u
#define AMQP_PKIND_TABLE    4u

static const BYTE g_basic_prop_kinds[AMQP_BASIC_PROP_COUNT] = {
    AMQP_PKIND_SHORTSTR, /* 0:  content-type */
    AMQP_PKIND_SHORTSTR, /* 1:  content-encoding */
    AMQP_PKIND_TABLE,    /* 2:  headers */
    AMQP_PKIND_OCTET,    /* 3:  delivery-mode */
    AMQP_PKIND_OCTET,    /* 4:  priority */
    AMQP_PKIND_SHORTSTR, /* 5:  correlation-id */
    AMQP_PKIND_SHORTSTR, /* 6:  reply-to */
    AMQP_PKIND_SHORTSTR, /* 7:  expiration */
    AMQP_PKIND_SHORTSTR, /* 8:  message-id */
    AMQP_PKIND_UINT64,   /* 9:  timestamp */
    AMQP_PKIND_SHORTSTR, /* 10: type */
    AMQP_PKIND_SHORTSTR, /* 11: user-id */
    AMQP_PKIND_SHORTSTR, /* 12: app-id */
    AMQP_PKIND_SHORTSTR  /* 13: reserved / cluster-id */
};

static const char *const g_basic_prop_names[AMQP_BASIC_PROP_COUNT] = {
    "content-type",
    "content-encoding",
    "headers",
    "delivery-mode",
    "priority",
    "correlation-id",
    "reply-to",
    "expiration",
    "message-id",
    "timestamp",
    "type",
    "user-id",
    "app-id",
    "reserved"
};

WASM_EXPORT DWORD amqp_prop_flag_count(void) {
    return AMQP_BASIC_PROP_COUNT;
}

WASM_EXPORT const BYTE *amqp_prop_flag_name_ptr(DWORD bit_index) {
    if (bit_index >= AMQP_BASIC_PROP_COUNT) return NULL;
    return (const BYTE *)g_basic_prop_names[bit_index];
}

WASM_EXPORT DWORD amqp_prop_flag_name_len(DWORD bit_index) {
    const BYTE *s = amqp_prop_flag_name_ptr(bit_index);
    return amqp_cstr_len(s);
}

/* Forward declaration for recursive field-table validation */
static INTERNAL LONG amqp_validate_table_slice(
    const BYTE *buf, DWORD pos, DWORD max_end, DWORD depth
);

WASM_EXPORT LONG amqp_content_header_parse_props(
    const BYTE *props, DWORD props_len, WORD prop_flags,
    DWORD *out_offs, DWORD *out_lens
) {
    DWORD i;
    DWORD pos = 0;

    if (!out_offs || !out_lens) return AMQP_ERR_INVALID;
    if (props_len > 0 && !props) return AMQP_ERR_INVALID;

    for (i = 0; i < AMQP_BASIC_PROP_COUNT; i++) {
        out_offs[i] = AMQP_PROP_ABSENT;
        out_lens[i] = 0u;
    }

    for (i = 0; i < AMQP_BASIC_PROP_COUNT; i++) {
        WORD mask = (WORD)(1u << (15u - i));
        BYTE kind;
        if ((prop_flags & mask) == 0u) continue;

        kind = g_basic_prop_kinds[i];
        if (kind == AMQP_PKIND_SHORTSTR) {
            DWORD slen;
            if (pos + 1u > props_len) return AMQP_ERR_TRUNCATED;
            slen = (DWORD)props[pos];
            pos += 1u;
            if (slen > props_len - pos) return AMQP_ERR_TRUNCATED;
            out_offs[i] = pos;
            out_lens[i] = slen;
            pos += slen;
        } else if (kind == AMQP_PKIND_OCTET) {
            if (pos + 1u > props_len) return AMQP_ERR_TRUNCATED;
            out_offs[i] = pos;
            out_lens[i] = 1u;
            pos += 1u;
        } else if (kind == AMQP_PKIND_UINT64) {
            if (pos + 8u > props_len) return AMQP_ERR_TRUNCATED;
            out_offs[i] = pos;
            out_lens[i] = 8u;
            pos += 8u;
        } else if (kind == AMQP_PKIND_TABLE) {
            DWORD tlen;
            LONG vrc;
            if (pos + 4u > props_len) return AMQP_ERR_TRUNCATED;
            tlen = amqp_rd_u32be(props + pos);
            if (tlen > props_len - (pos + 4u)) return AMQP_ERR_TRUNCATED;
            vrc = amqp_validate_table_slice(props, pos, props_len, 0u);
            if (vrc < 0) return vrc;
            out_offs[i] = pos;
            out_lens[i] = 4u + tlen;
            pos += 4u + tlen;
        }
    }

    return (LONG)pos;
}

/* ---- AMQP field types, walker, and builder ---- */

/*
 * Supported field value type tags:
 *   't' boolean (1 byte)
 *   'b' short-short-int, signed 8-bit (1 byte)
 *   'B' short-short-uint, unsigned 8-bit (1 byte)
 *   'U' short-int, signed 16-bit BE (2 bytes, RabbitMQ errata)
 *   's' short-int, signed 16-bit BE (2 bytes, AMQP 0-9-1)
 *   'u' short-uint, unsigned 16-bit BE (2 bytes)
 *   'I' long-int, signed 32-bit BE (4 bytes)
 *   'i' long-uint, unsigned 32-bit BE (4 bytes)
 *   'L' long-long-int, signed 64-bit BE (8 bytes)
 *   'l' long-long-int, 64-bit BE (8 bytes, errata)
 *   'f' float, IEEE 754 32-bit BE (4 bytes)
 *   'd' double, IEEE 754 64-bit BE (8 bytes)
 *   'D' decimal-value, 1-byte scale + 4-byte BE int32 (5 bytes)
 *   'S' long-string, 4-byte BE len + bytes
 *   'A' field-array, 4-byte BE byte length + field values
 *   'T' timestamp, 8-byte BE uint64 POSIX seconds
 *   'F' field-table, 4-byte BE byte length + (shortstr key + field value)*
 *   'V' void / no field (0 bytes)
 */

WASM_EXPORT DWORD amqp_field_type_is_valid(BYTE tag) {
    switch (tag) {
        case 't': case 'b': case 'B':
        case 'U': case 's': case 'u':
        case 'I': case 'i':
        case 'L': case 'l':
        case 'f': case 'd':
        case 'D': case 'S':
        case 'A': case 'T':
        case 'F': case 'V':
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT LONG amqp_field_type_fixed_size(BYTE tag) {
    switch (tag) {
        case 'V': return 0;
        case 't':
        case 'b':
        case 'B': return 1;
        case 'U':
        case 's':
        case 'u': return 2;
        case 'I':
        case 'i':
        case 'f': return 4;
        case 'D': return 5;
        case 'L':
        case 'l':
        case 'd':
        case 'T': return 8;
        case 'S':
        case 'A':
        case 'F': return -1; /* variable length (4-byte BE prefix) */
        default:  return AMQP_ERR_BAD_FIELD_TYPE;
    }
}

WASM_EXPORT const BYTE *amqp_field_type_name_ptr(BYTE tag) {
    switch (tag) {
        case 't': return (const BYTE *)"bool";
        case 'b': return (const BYTE *)"int8";
        case 'B': return (const BYTE *)"uint8";
        case 'U': return (const BYTE *)"int16-u";
        case 's': return (const BYTE *)"int16";
        case 'u': return (const BYTE *)"uint16";
        case 'I': return (const BYTE *)"int32";
        case 'i': return (const BYTE *)"uint32";
        case 'L': return (const BYTE *)"int64-l";
        case 'l': return (const BYTE *)"int64";
        case 'f': return (const BYTE *)"float";
        case 'd': return (const BYTE *)"double";
        case 'D': return (const BYTE *)"decimal";
        case 'S': return (const BYTE *)"longstr";
        case 'A': return (const BYTE *)"array";
        case 'T': return (const BYTE *)"timestamp";
        case 'F': return (const BYTE *)"table";
        case 'V': return (const BYTE *)"void";
        default:  return NULL;
    }
}

WASM_EXPORT DWORD amqp_field_type_name_len(BYTE tag) {
    return amqp_cstr_len(amqp_field_type_name_ptr(tag));
}

static INTERNAL LONG amqp_skip_field_value(
    const BYTE *buf, DWORD pos, DWORD max_end, DWORD depth, DWORD *out_next
) {
    BYTE tag;
    LONG fixed;

    if (depth > AMQP_MAX_NEST_DEPTH) return AMQP_ERR_OVERFLOW;
    if (pos >= max_end) return AMQP_ERR_TRUNCATED;

    tag = buf[pos++];
    fixed = amqp_field_type_fixed_size(tag);
    if (fixed == AMQP_ERR_BAD_FIELD_TYPE) return AMQP_ERR_BAD_FIELD_TYPE;

    if (fixed >= 0) {
        DWORD sz = (DWORD)fixed;
        if (sz > max_end - pos) return AMQP_ERR_TRUNCATED;
        *out_next = pos + sz;
        return AMQP_OK;
    }

    if (tag == (BYTE)'S') {
        DWORD slen;
        if (4u > max_end - pos) return AMQP_ERR_TRUNCATED;
        slen = amqp_rd_u32be(buf + pos);
        pos += 4u;
        if (slen > max_end - pos) return AMQP_ERR_TRUNCATED;
        *out_next = pos + slen;
        return AMQP_OK;
    }

    if (tag == (BYTE)'A') {
        DWORD alen;
        DWORD arr_end;
        DWORD cur;
        if (4u > max_end - pos) return AMQP_ERR_TRUNCATED;
        alen = amqp_rd_u32be(buf + pos);
        pos += 4u;
        if (alen > max_end - pos) return AMQP_ERR_TRUNCATED;
        arr_end = pos + alen;
        cur = pos;
        while (cur < arr_end) {
            DWORD next = 0;
            LONG rc = amqp_skip_field_value(buf, cur, arr_end, depth + 1u, &next);
            if (rc < 0) return rc;
            cur = next;
        }
        *out_next = arr_end;
        return AMQP_OK;
    }

    if (tag == (BYTE)'F') {
        LONG vrc = amqp_validate_table_slice(buf, pos, max_end, depth + 1u);
        if (vrc < 0) return vrc;
        *out_next = pos + (DWORD)vrc;
        return AMQP_OK;
    }

    return AMQP_ERR_BAD_FIELD_TYPE;
}

static INTERNAL LONG amqp_validate_table_slice(
    const BYTE *buf, DWORD pos, DWORD max_end, DWORD depth
) {
    DWORD tlen;
    DWORD tbl_end;
    DWORD cur;

    if (depth > AMQP_MAX_NEST_DEPTH) return AMQP_ERR_OVERFLOW;
    if (4u > max_end - pos) return AMQP_ERR_TRUNCATED;
    tlen = amqp_rd_u32be(buf + pos);
    pos += 4u;
    if (tlen > max_end - pos) return AMQP_ERR_TRUNCATED;

    tbl_end = pos + tlen;
    cur = pos;
    while (cur < tbl_end) {
        DWORD klen;
        DWORD next = 0;
        LONG rc;
        if (cur >= tbl_end) return AMQP_ERR_TRUNCATED;
        klen = (DWORD)buf[cur++];
        if (klen > tbl_end - cur) return AMQP_ERR_TRUNCATED;
        cur += klen;
        rc = amqp_skip_field_value(buf, cur, tbl_end, depth, &next);
        if (rc < 0) return rc;
        cur = next;
    }

    return (LONG)(4u + tlen);
}

WASM_EXPORT LONG amqp_table_validate(const BYTE *buf, DWORD buf_len) {
    if (!buf) return AMQP_ERR_INVALID;
    return amqp_validate_table_slice(buf, 0u, buf_len, 0u);
}

WASM_EXPORT LONG amqp_table_entry_count(const BYTE *buf, DWORD buf_len) {
    DWORD tlen;
    DWORD tbl_end;
    DWORD cur;
    DWORD count = 0;

    if (!buf) return AMQP_ERR_INVALID;
    if (buf_len < 4u) return AMQP_ERR_TRUNCATED;
    tlen = amqp_rd_u32be(buf);
    if (tlen > buf_len - 4u) return AMQP_ERR_TRUNCATED;

    tbl_end = 4u + tlen;
    cur = 4u;
    while (cur < tbl_end) {
        DWORD klen = (DWORD)buf[cur++];
        DWORD next = 0;
        LONG rc;
        if (klen > tbl_end - cur) return AMQP_ERR_TRUNCATED;
        cur += klen;
        rc = amqp_skip_field_value(buf, cur, tbl_end, 0u, &next);
        if (rc < 0) return rc;
        cur = next;
        count++;
    }
    return (LONG)count;
}

WASM_EXPORT LONG amqp_table_walk_next(
    const BYTE *buf, DWORD buf_len, DWORD *io_pos,
    DWORD *out_key_off, DWORD *out_key_len,
    BYTE *out_type, DWORD *out_val_off, DWORD *out_val_len
) {
    DWORD tlen;
    DWORD tbl_end;
    DWORD cur;
    DWORD klen;
    BYTE tag;
    DWORD val_off;
    DWORD next = 0;
    LONG rc;

    if (!buf || !io_pos || !out_key_off || !out_key_len ||
        !out_type || !out_val_off || !out_val_len) {
        return AMQP_ERR_INVALID;
    }
    if (buf_len < 4u) return AMQP_ERR_TRUNCATED;
    tlen = amqp_rd_u32be(buf);
    if (tlen > buf_len - 4u) return AMQP_ERR_TRUNCATED;
    tbl_end = 4u + tlen;

    cur = *io_pos;
    if (cur == 0u) cur = 4u;
    if (cur < 4u || cur > tbl_end) return AMQP_ERR_INVALID;
    if (cur == tbl_end) return AMQP_DONE;

    klen = (DWORD)buf[cur++];
    if (klen > tbl_end - cur) return AMQP_ERR_TRUNCATED;
    *out_key_off = cur;
    *out_key_len = klen;
    cur += klen;

    if (cur >= tbl_end) return AMQP_ERR_TRUNCATED;
    tag = buf[cur];
    val_off = cur + 1u;
    rc = amqp_skip_field_value(buf, cur, tbl_end, 0u, &next);
    if (rc < 0) return rc;

    *out_type = tag;
    *out_val_off = val_off;
    *out_val_len = next - val_off;
    *io_pos = next;
    return AMQP_OK;
}

WASM_EXPORT LONG amqp_table_find(
    const BYTE *buf, DWORD buf_len,
    const BYTE *key, DWORD key_len,
    BYTE *out_type, DWORD *out_val_off, DWORD *out_val_len
) {
    DWORD pos = 0;
    DWORD koff = 0, klen = 0;
    BYTE tag = 0;
    DWORD voff = 0, vlen = 0;

    if (!buf || !out_type || !out_val_off || !out_val_len) return AMQP_ERR_INVALID;
    if (key_len > 0 && !key) return AMQP_ERR_INVALID;

    while (1) {
        LONG rc = amqp_table_walk_next(
            buf, buf_len, &pos, &koff, &klen, &tag, &voff, &vlen
        );
        if (rc == AMQP_DONE) return AMQP_ERR_NOT_FOUND;
        if (rc < 0) return rc;
        if (amqp_bytes_eq(buf + koff, klen, key, key_len)) {
            *out_type = tag;
            *out_val_off = voff;
            *out_val_len = vlen;
            return AMQP_OK;
        }
    }
}

WASM_EXPORT LONG amqp_array_validate(const BYTE *buf, DWORD buf_len) {
    DWORD alen;
    DWORD arr_end;
    DWORD cur;
    if (!buf) return AMQP_ERR_INVALID;
    if (buf_len < 4u) return AMQP_ERR_TRUNCATED;
    alen = amqp_rd_u32be(buf);
    if (alen > buf_len - 4u) return AMQP_ERR_TRUNCATED;
    arr_end = 4u + alen;
    cur = 4u;
    while (cur < arr_end) {
        DWORD next = 0;
        LONG rc = amqp_skip_field_value(buf, cur, arr_end, 0u, &next);
        if (rc < 0) return rc;
        cur = next;
    }
    return (LONG)(4u + alen);
}

WASM_EXPORT LONG amqp_array_entry_count(const BYTE *buf, DWORD buf_len) {
    DWORD alen;
    DWORD arr_end;
    DWORD cur;
    DWORD count = 0;
    if (!buf) return AMQP_ERR_INVALID;
    if (buf_len < 4u) return AMQP_ERR_TRUNCATED;
    alen = amqp_rd_u32be(buf);
    if (alen > buf_len - 4u) return AMQP_ERR_TRUNCATED;
    arr_end = 4u + alen;
    cur = 4u;
    while (cur < arr_end) {
        DWORD next = 0;
        LONG rc = amqp_skip_field_value(buf, cur, arr_end, 0u, &next);
        if (rc < 0) return rc;
        cur = next;
        count++;
    }
    return (LONG)count;
}

WASM_EXPORT LONG amqp_array_walk_next(
    const BYTE *buf, DWORD buf_len, DWORD *io_pos,
    BYTE *out_type, DWORD *out_val_off, DWORD *out_val_len
) {
    DWORD alen;
    DWORD arr_end;
    DWORD cur;
    BYTE tag;
    DWORD val_off;
    DWORD next = 0;
    LONG rc;

    if (!buf || !io_pos || !out_type || !out_val_off || !out_val_len) {
        return AMQP_ERR_INVALID;
    }
    if (buf_len < 4u) return AMQP_ERR_TRUNCATED;
    alen = amqp_rd_u32be(buf);
    if (alen > buf_len - 4u) return AMQP_ERR_TRUNCATED;
    arr_end = 4u + alen;

    cur = *io_pos;
    if (cur == 0u) cur = 4u;
    if (cur < 4u || cur > arr_end) return AMQP_ERR_INVALID;
    if (cur == arr_end) return AMQP_DONE;

    tag = buf[cur];
    val_off = cur + 1u;
    rc = amqp_skip_field_value(buf, cur, arr_end, 0u, &next);
    if (rc < 0) return rc;

    *out_type = tag;
    *out_val_off = val_off;
    *out_val_len = next - val_off;
    *io_pos = next;
    return AMQP_OK;
}

/* ---- Field table builder ---- */

WASM_EXPORT LONG amqp_table_begin(BYTE *buf, DWORD cap) {
    if (!buf) return AMQP_ERR_INVALID;
    if (cap < 4u) return AMQP_ERR_BUFFER_SMALL;
    amqp_wr_u32be(buf, 0u);
    return 4;
}

WASM_EXPORT LONG amqp_table_end(BYTE *buf, DWORD cap, DWORD cursor) {
    if (!buf) return AMQP_ERR_INVALID;
    if (cursor < 4u || cursor > cap) return AMQP_ERR_INVALID;
    amqp_wr_u32be(buf, cursor - 4u);
    return (LONG)cursor;
}

static INTERNAL LONG amqp_table_put_key_tag(
    BYTE *buf, DWORD cap, DWORD cur,
    const BYTE *key, DWORD key_len, BYTE tag, DWORD val_bytes
) {
    DWORD need;
    if (!buf) return AMQP_ERR_INVALID;
    if (key_len > 0 && !key) return AMQP_ERR_INVALID;
    if (key_len > 255u) return AMQP_ERR_BAD_STR;
    if (cur < 4u || cur > cap) return AMQP_ERR_INVALID;
    need = 1u + key_len + 1u + val_bytes;
    if (need > cap - cur) return AMQP_ERR_BUFFER_SMALL;
    buf[cur++] = (BYTE)key_len;
    if (key_len > 0) {
        amqp_memcpy(buf + cur, key, key_len);
        cur += key_len;
    }
    buf[cur++] = tag;
    return (LONG)cur;
}

WASM_EXPORT LONG amqp_table_put_bool(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, BYTE val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'t', 1u);
    if (p < 0) return p;
    buf[p++] = val ? 1u : 0u;
    return p;
}

WASM_EXPORT LONG amqp_table_put_i8(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, int32_t val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'b', 1u);
    if (p < 0) return p;
    buf[p++] = (BYTE)((uint32_t)val & 0xFFu);
    return p;
}

WASM_EXPORT LONG amqp_table_put_u8(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, BYTE val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'B', 1u);
    if (p < 0) return p;
    buf[p++] = val;
    return p;
}

WASM_EXPORT LONG amqp_table_put_i16_u(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, int32_t val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'U', 2u);
    if (p < 0) return p;
    amqp_wr_u16be(buf + p, (WORD)((uint32_t)val & 0xFFFFu));
    return p + 2;
}

WASM_EXPORT LONG amqp_table_put_i16(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, int32_t val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'s', 2u);
    if (p < 0) return p;
    amqp_wr_u16be(buf + p, (WORD)((uint32_t)val & 0xFFFFu));
    return p + 2;
}

WASM_EXPORT LONG amqp_table_put_u16(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, WORD val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'u', 2u);
    if (p < 0) return p;
    amqp_wr_u16be(buf + p, val);
    return p + 2;
}

WASM_EXPORT LONG amqp_table_put_i32(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, int32_t val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'I', 4u);
    if (p < 0) return p;
    amqp_wr_u32be(buf + p, (DWORD)val);
    return p + 4;
}

WASM_EXPORT LONG amqp_table_put_u32(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, DWORD val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'i', 4u);
    if (p < 0) return p;
    amqp_wr_u32be(buf + p, val);
    return p + 4;
}

WASM_EXPORT LONG amqp_table_put_i64_l(
    BYTE *buf, DWORD cap, DWORD cur,
    const BYTE *key, DWORD key_len, DWORD hi, DWORD lo
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'L', 8u);
    if (p < 0) return p;
    amqp_wr_u64be_parts(buf + p, hi, lo);
    return p + 8;
}

WASM_EXPORT LONG amqp_table_put_i64(
    BYTE *buf, DWORD cap, DWORD cur,
    const BYTE *key, DWORD key_len, DWORD hi, DWORD lo
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'l', 8u);
    if (p < 0) return p;
    amqp_wr_u64be_parts(buf + p, hi, lo);
    return p + 8;
}

WASM_EXPORT LONG amqp_table_put_f32(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, float val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'f', 4u);
    if (p < 0) return p;
    amqp_wr_u32be(buf + p, amqp_f32_to_bits(val));
    return p + 4;
}

WASM_EXPORT LONG amqp_table_put_f64(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len, double val
) {
    DWORD hi = 0, lo = 0;
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'d', 8u);
    if (p < 0) return p;
    amqp_f64_to_parts(val, &hi, &lo);
    amqp_wr_u64be_parts(buf + p, hi, lo);
    return p + 8;
}

WASM_EXPORT LONG amqp_table_put_decimal(
    BYTE *buf, DWORD cap, DWORD cur,
    const BYTE *key, DWORD key_len, BYTE scale, int32_t val
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'D', 5u);
    if (p < 0) return p;
    buf[p++] = scale;
    amqp_wr_u32be(buf + p, (DWORD)val);
    return p + 4;
}

WASM_EXPORT LONG amqp_table_put_longstr(
    BYTE *buf, DWORD cap, DWORD cur,
    const BYTE *key, DWORD key_len, const BYTE *str, DWORD str_len
) {
    LONG p;
    if (str_len > 0 && !str) return AMQP_ERR_INVALID;
    if (str_len > 0x7FFFFFFBu) return AMQP_ERR_OVERFLOW;
    p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'S', 4u + str_len);
    if (p < 0) return p;
    amqp_wr_u32be(buf + p, str_len);
    p += 4;
    if (str_len > 0) {
        amqp_memcpy(buf + p, str, str_len);
        p += (LONG)str_len;
    }
    return p;
}

WASM_EXPORT LONG amqp_table_put_array(
    BYTE *buf, DWORD cap, DWORD cur,
    const BYTE *key, DWORD key_len, const BYTE *raw_array, DWORD raw_len
) {
    LONG p;
    LONG vrc;
    if (!raw_array || raw_len < 4u) return AMQP_ERR_INVALID;
    vrc = amqp_array_validate(raw_array, raw_len);
    if (vrc < 0) return vrc;
    if ((DWORD)vrc != raw_len) return AMQP_ERR_BAD_LENGTH;
    p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'A', raw_len);
    if (p < 0) return p;
    amqp_memcpy(buf + p, raw_array, raw_len);
    return p + (LONG)raw_len;
}

WASM_EXPORT LONG amqp_table_put_timestamp(
    BYTE *buf, DWORD cap, DWORD cur,
    const BYTE *key, DWORD key_len, DWORD hi, DWORD lo
) {
    LONG p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'T', 8u);
    if (p < 0) return p;
    amqp_wr_u64be_parts(buf + p, hi, lo);
    return p + 8;
}

WASM_EXPORT LONG amqp_table_put_table(
    BYTE *buf, DWORD cap, DWORD cur,
    const BYTE *key, DWORD key_len, const BYTE *raw_table, DWORD raw_len
) {
    LONG p;
    LONG vrc;
    if (!raw_table || raw_len < 4u) return AMQP_ERR_INVALID;
    vrc = amqp_table_validate(raw_table, raw_len);
    if (vrc < 0) return vrc;
    if ((DWORD)vrc != raw_len) return AMQP_ERR_BAD_LENGTH;
    p = amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'F', raw_len);
    if (p < 0) return p;
    amqp_memcpy(buf + p, raw_table, raw_len);
    return p + (LONG)raw_len;
}

WASM_EXPORT LONG amqp_table_put_void(
    BYTE *buf, DWORD cap, DWORD cur, const BYTE *key, DWORD key_len
) {
    return amqp_table_put_key_tag(buf, cap, cur, key, key_len, (BYTE)'V', 0u);
}

/* ---- Field value readers ---- */

WASM_EXPORT DWORD amqp_val_read_u16be(const BYTE *buf, DWORD buf_len, DWORD off) {
    if (!buf || off + 2u > buf_len) return 0u;
    return (DWORD)amqp_rd_u16be(buf + off);
}

WASM_EXPORT DWORD amqp_val_read_u32be(const BYTE *buf, DWORD buf_len, DWORD off) {
    if (!buf || off + 4u > buf_len) return 0u;
    return amqp_rd_u32be(buf + off);
}

WASM_EXPORT int32_t amqp_val_read_i32be(const BYTE *buf, DWORD buf_len, DWORD off) {
    if (!buf || off + 4u > buf_len) return 0;
    return (int32_t)amqp_rd_u32be(buf + off);
}

WASM_EXPORT DWORD amqp_val_read_u64_hi(const BYTE *buf, DWORD buf_len, DWORD off) {
    if (!buf || off + 8u > buf_len) return 0u;
    return amqp_rd_u32be(buf + off);
}

WASM_EXPORT DWORD amqp_val_read_u64_lo(const BYTE *buf, DWORD buf_len, DWORD off) {
    if (!buf || off + 8u > buf_len) return 0u;
    return amqp_rd_u32be(buf + off + 4);
}

WASM_EXPORT float amqp_val_read_f32be(const BYTE *buf, DWORD buf_len, DWORD off) {
    if (!buf || off + 4u > buf_len) return 0.0f;
    return amqp_bits_to_f32(amqp_rd_u32be(buf + off));
}

WASM_EXPORT double amqp_val_read_f64be(const BYTE *buf, DWORD buf_len, DWORD off) {
    if (!buf || off + 8u > buf_len) return 0.0;
    return amqp_parts_to_f64(amqp_rd_u32be(buf + off), amqp_rd_u32be(buf + off + 4));
}

WASM_EXPORT LONG amqp_val_read_decimal(
    const BYTE *buf, DWORD buf_len, DWORD off,
    BYTE *out_scale, int32_t *out_value
) {
    if (!buf || !out_scale || !out_value) return AMQP_ERR_INVALID;
    if (off + 5u > buf_len) return AMQP_ERR_TRUNCATED;
    *out_scale = buf[off];
    *out_value = (int32_t)amqp_rd_u32be(buf + off + 1);
    return AMQP_OK;
}

/* ---- Class / method / frame / reply-code name lookup ---- */

typedef struct {
    WORD class_id;
    WORD method_id;
    BYTE has_content;
    const char *name;
} AmqpMethodEntry;

static const AmqpMethodEntry g_amqp_methods[] = {
    /* Connection (10) */
    { 10u,  10u, 0u, "start" },
    { 10u,  11u, 0u, "start-ok" },
    { 10u,  20u, 0u, "secure" },
    { 10u,  21u, 0u, "secure-ok" },
    { 10u,  30u, 0u, "tune" },
    { 10u,  31u, 0u, "tune-ok" },
    { 10u,  40u, 0u, "open" },
    { 10u,  41u, 0u, "open-ok" },
    { 10u,  50u, 0u, "close" },
    { 10u,  51u, 0u, "close-ok" },

    /* Channel (20) */
    { 20u,  10u, 0u, "open" },
    { 20u,  11u, 0u, "open-ok" },
    { 20u,  20u, 0u, "flow" },
    { 20u,  21u, 0u, "flow-ok" },
    { 20u,  40u, 0u, "close" },
    { 20u,  41u, 0u, "close-ok" },

    /* Exchange (40) */
    { 40u,  10u, 0u, "declare" },
    { 40u,  11u, 0u, "declare-ok" },
    { 40u,  20u, 0u, "delete" },
    { 40u,  21u, 0u, "delete-ok" },
    { 40u,  30u, 0u, "bind" },
    { 40u,  31u, 0u, "bind-ok" },
    { 40u,  40u, 0u, "unbind" },
    { 40u,  51u, 0u, "unbind-ok" },

    /* Queue (50) */
    { 50u,  10u, 0u, "declare" },
    { 50u,  11u, 0u, "declare-ok" },
    { 50u,  20u, 0u, "bind" },
    { 50u,  21u, 0u, "bind-ok" },
    { 50u,  30u, 0u, "purge" },
    { 50u,  31u, 0u, "purge-ok" },
    { 50u,  40u, 0u, "delete" },
    { 50u,  41u, 0u, "delete-ok" },
    { 50u,  50u, 0u, "unbind" },
    { 50u,  51u, 0u, "unbind-ok" },

    /* Basic (60) */
    { 60u,  10u, 0u, "qos" },
    { 60u,  11u, 0u, "qos-ok" },
    { 60u,  20u, 0u, "consume" },
    { 60u,  21u, 0u, "consume-ok" },
    { 60u,  30u, 0u, "cancel" },
    { 60u,  31u, 0u, "cancel-ok" },
    { 60u,  40u, 1u, "publish" },
    { 60u,  50u, 1u, "return" },
    { 60u,  60u, 1u, "deliver" },
    { 60u,  70u, 0u, "get" },
    { 60u,  71u, 1u, "get-ok" },
    { 60u,  72u, 0u, "get-empty" },
    { 60u,  80u, 0u, "ack" },
    { 60u,  90u, 0u, "reject" },
    { 60u, 100u, 0u, "recover-async" },
    { 60u, 110u, 0u, "recover" },
    { 60u, 111u, 0u, "recover-ok" },
    { 60u, 120u, 0u, "nack" },

    /* Tx (90) */
    { 90u,  10u, 0u, "select" },
    { 90u,  11u, 0u, "select-ok" },
    { 90u,  20u, 0u, "commit" },
    { 90u,  21u, 0u, "commit-ok" },
    { 90u,  30u, 0u, "rollback" },
    { 90u,  31u, 0u, "rollback-ok" }
};

#define AMQP_METHOD_COUNT \
    ((DWORD)(sizeof(g_amqp_methods) / sizeof(g_amqp_methods[0])))

WASM_EXPORT DWORD amqp_method_count(void) {
    return AMQP_METHOD_COUNT;
}

WASM_EXPORT const BYTE *amqp_frame_type_name_ptr(BYTE frame_type) {
    switch (frame_type) {
        case AMQP_FRAME_METHOD:    return (const BYTE *)"method";
        case AMQP_FRAME_HEADER:    return (const BYTE *)"header";
        case AMQP_FRAME_BODY:      return (const BYTE *)"body";
        case AMQP_FRAME_HEARTBEAT: return (const BYTE *)"heartbeat";
        default:                   return NULL;
    }
}

WASM_EXPORT DWORD amqp_frame_type_name_len(BYTE frame_type) {
    return amqp_cstr_len(amqp_frame_type_name_ptr(frame_type));
}

WASM_EXPORT const BYTE *amqp_class_name_ptr(WORD class_id) {
    switch (class_id) {
        case AMQP_CLASS_CONNECTION: return (const BYTE *)"connection";
        case AMQP_CLASS_CHANNEL:    return (const BYTE *)"channel";
        case AMQP_CLASS_EXCHANGE:   return (const BYTE *)"exchange";
        case AMQP_CLASS_QUEUE:      return (const BYTE *)"queue";
        case AMQP_CLASS_BASIC:      return (const BYTE *)"basic";
        case AMQP_CLASS_TX:         return (const BYTE *)"tx";
        default:                    return NULL;
    }
}

WASM_EXPORT DWORD amqp_class_name_len(WORD class_id) {
    return amqp_cstr_len(amqp_class_name_ptr(class_id));
}

WASM_EXPORT const BYTE *amqp_method_name_ptr(WORD class_id, WORD method_id) {
    DWORD i;
    for (i = 0; i < AMQP_METHOD_COUNT; i++) {
        if (g_amqp_methods[i].class_id == class_id &&
            g_amqp_methods[i].method_id == method_id) {
            return (const BYTE *)g_amqp_methods[i].name;
        }
    }
    return NULL;
}

WASM_EXPORT DWORD amqp_method_name_len(WORD class_id, WORD method_id) {
    return amqp_cstr_len(amqp_method_name_ptr(class_id, method_id));
}

WASM_EXPORT DWORD amqp_class_has_content(WORD class_id, WORD method_id) {
    DWORD i;
    for (i = 0; i < AMQP_METHOD_COUNT; i++) {
        if (g_amqp_methods[i].class_id == class_id &&
            g_amqp_methods[i].method_id == method_id) {
            return (DWORD)g_amqp_methods[i].has_content;
        }
    }
    return 0u;
}

WASM_EXPORT LONG amqp_full_method_name(
    WORD class_id, WORD method_id, BYTE *out, DWORD out_cap
) {
    const BYTE *cname = amqp_class_name_ptr(class_id);
    const BYTE *mname = amqp_method_name_ptr(class_id, method_id);
    DWORD clen, mlen, total;

    if (!out) return AMQP_ERR_INVALID;
    if (!cname) return AMQP_ERR_BAD_CLASS;
    if (!mname) return AMQP_ERR_BAD_METHOD;
    clen = amqp_cstr_len(cname);
    mlen = amqp_cstr_len(mname);
    total = clen + 1u + mlen;
    if (out_cap < total) return AMQP_ERR_BUFFER_SMALL;
    amqp_memcpy(out, cname, clen);
    out[clen] = (BYTE)'.';
    amqp_memcpy(out + clen + 1u, mname, mlen);
    return (LONG)total;
}

WASM_EXPORT LONG amqp_lookup_method_id(
    const BYTE *name, DWORD name_len,
    WORD *out_class_id, WORD *out_method_id
) {
    DWORD dot = 0;
    DWORD found = 0;
    DWORD i;
    const BYTE *cpart;
    DWORD clen;
    const BYTE *mpart;
    DWORD mlen;
    WORD cid = 0;

    if (!name || !out_class_id || !out_method_id) return AMQP_ERR_INVALID;
    for (i = 0; i < name_len; i++) {
        if (name[i] == (BYTE)'.') {
            dot = i;
            found = 1u;
            break;
        }
    }
    if (!found || dot == 0u || dot + 1u >= name_len) return AMQP_ERR_NOT_FOUND;

    cpart = name;
    clen = dot;
    mpart = name + dot + 1u;
    mlen = name_len - dot - 1u;

    if (amqp_bytes_eq(cpart, clen, (const BYTE *)"connection", 10u)) cid = AMQP_CLASS_CONNECTION;
    else if (amqp_bytes_eq(cpart, clen, (const BYTE *)"channel", 7u)) cid = AMQP_CLASS_CHANNEL;
    else if (amqp_bytes_eq(cpart, clen, (const BYTE *)"exchange", 8u)) cid = AMQP_CLASS_EXCHANGE;
    else if (amqp_bytes_eq(cpart, clen, (const BYTE *)"queue", 5u)) cid = AMQP_CLASS_QUEUE;
    else if (amqp_bytes_eq(cpart, clen, (const BYTE *)"basic", 5u)) cid = AMQP_CLASS_BASIC;
    else if (amqp_bytes_eq(cpart, clen, (const BYTE *)"tx", 2u)) cid = AMQP_CLASS_TX;
    else return AMQP_ERR_NOT_FOUND;

    for (i = 0; i < AMQP_METHOD_COUNT; i++) {
        if (g_amqp_methods[i].class_id == cid) {
            const BYTE *mn = (const BYTE *)g_amqp_methods[i].name;
            if (amqp_bytes_eq(mpart, mlen, mn, amqp_cstr_len(mn))) {
                *out_class_id = cid;
                *out_method_id = g_amqp_methods[i].method_id;
                return AMQP_OK;
            }
        }
    }
    return AMQP_ERR_NOT_FOUND;
}

WASM_EXPORT const BYTE *amqp_reply_code_name_ptr(WORD reply_code) {
    switch (reply_code) {
        case 200u: return (const BYTE *)"reply-success";
        case 311u: return (const BYTE *)"content-too-large";
        case 312u: return (const BYTE *)"no-route";
        case 313u: return (const BYTE *)"no-consumers";
        case 320u: return (const BYTE *)"connection-forced";
        case 402u: return (const BYTE *)"invalid-path";
        case 403u: return (const BYTE *)"access-refused";
        case 404u: return (const BYTE *)"not-found";
        case 405u: return (const BYTE *)"resource-locked";
        case 406u: return (const BYTE *)"precondition-failed";
        case 501u: return (const BYTE *)"frame-error";
        case 502u: return (const BYTE *)"syntax-error";
        case 503u: return (const BYTE *)"command-invalid";
        case 504u: return (const BYTE *)"channel-error";
        case 505u: return (const BYTE *)"unexpected-frame";
        case 506u: return (const BYTE *)"resource-error";
        case 530u: return (const BYTE *)"not-allowed";
        case 540u: return (const BYTE *)"not-implemented";
        case 541u: return (const BYTE *)"internal-error";
        default:   return NULL;
    }
}

WASM_EXPORT DWORD amqp_reply_code_name_len(WORD reply_code) {
    return amqp_cstr_len(amqp_reply_code_name_ptr(reply_code));
}

/* ---- Representative method payload codecs ---- */

WASM_EXPORT LONG amqp_encode_connection_tune(
    BYTE *out, DWORD out_cap,
    WORD channel_max, DWORD frame_max, WORD heartbeat
) {
    BYTE args[8];
    amqp_wr_u16be(args + 0, channel_max);
    amqp_wr_u32be(args + 2, frame_max);
    amqp_wr_u16be(args + 6, heartbeat);
    return amqp_method_frame_encode(
        out, out_cap, 0u, AMQP_CLASS_CONNECTION, 30u, args, 8u
    );
}

WASM_EXPORT LONG amqp_decode_connection_tune(
    const BYTE *buf, DWORD buf_len,
    WORD *out_channel_max, DWORD *out_frame_max, WORD *out_heartbeat
) {
    WORD ch = 0, cid = 0, mid = 0;
    DWORD aoff = 0, alen = 0;
    LONG rc;

    if (!out_channel_max || !out_frame_max || !out_heartbeat) return AMQP_ERR_INVALID;
    rc = amqp_method_frame_decode(buf, buf_len, &ch, &cid, &mid, &aoff, &alen);
    if (rc < 0) return rc;
    if (ch != 0u) return AMQP_ERR_BAD_CHANNEL;
    if (cid != AMQP_CLASS_CONNECTION || mid != 30u) return AMQP_ERR_BAD_METHOD;
    if (alen != 8u) return AMQP_ERR_BAD_LENGTH;

    *out_channel_max = amqp_rd_u16be(buf + aoff);
    *out_frame_max = amqp_rd_u32be(buf + aoff + 2);
    *out_heartbeat = amqp_rd_u16be(buf + aoff + 6);
    return rc;
}

WASM_EXPORT LONG amqp_encode_basic_publish(
    BYTE *out, DWORD out_cap,
    WORD channel,
    const BYTE *exchange, DWORD exchange_len,
    const BYTE *routing_key, DWORD routing_key_len,
    BYTE mandatory, BYTE immediate
) {
    BYTE args[516];
    BYTE bits_in[2];
    DWORD pos = 0;
    LONG n;

    if (exchange_len > 255u || routing_key_len > 255u) return AMQP_ERR_BAD_STR;
    if (exchange_len > 0 && !exchange) return AMQP_ERR_INVALID;
    if (routing_key_len > 0 && !routing_key) return AMQP_ERR_INVALID;

    /* reserved-1 (short uint = 0) */
    amqp_wr_u16be(args + pos, 0u);
    pos += 2u;

    n = amqp_shortstr_encode(args + pos, (DWORD)sizeof(args) - pos, exchange, exchange_len);
    if (n < 0) return n;
    pos += (DWORD)n;

    n = amqp_shortstr_encode(args + pos, (DWORD)sizeof(args) - pos, routing_key, routing_key_len);
    if (n < 0) return n;
    pos += (DWORD)n;

    bits_in[0] = mandatory ? 1u : 0u;
    bits_in[1] = immediate ? 1u : 0u;
    n = amqp_bits_pack(args + pos, (DWORD)sizeof(args) - pos, bits_in, 2u);
    if (n < 0) return n;
    pos += (DWORD)n;

    return amqp_method_frame_encode(
        out, out_cap, channel, AMQP_CLASS_BASIC, 40u, args, pos
    );
}

WASM_EXPORT LONG amqp_decode_basic_publish(
    const BYTE *buf, DWORD buf_len,
    WORD *out_channel,
    DWORD *out_exch_off, DWORD *out_exch_len,
    DWORD *out_rk_off, DWORD *out_rk_len,
    BYTE *out_mandatory, BYTE *out_immediate
) {
    WORD ch = 0, cid = 0, mid = 0;
    DWORD aoff = 0, alen = 0;
    DWORD pos;
    DWORD end;
    DWORD soff = 0, slen = 0;
    BYTE bits[2];
    LONG rc, n;

    if (!out_channel || !out_exch_off || !out_exch_len ||
        !out_rk_off || !out_rk_len || !out_mandatory || !out_immediate) {
        return AMQP_ERR_INVALID;
    }
    rc = amqp_method_frame_decode(buf, buf_len, &ch, &cid, &mid, &aoff, &alen);
    if (rc < 0) return rc;
    if (cid != AMQP_CLASS_BASIC || mid != 40u) return AMQP_ERR_BAD_METHOD;
    if (alen < 5u) return AMQP_ERR_TRUNCATED;

    pos = aoff + 2u; /* skip reserved-1 */
    end = aoff + alen;

    n = amqp_shortstr_decode(buf + pos, end - pos, &soff, &slen);
    if (n < 0) return n;
    *out_exch_off = pos + soff;
    *out_exch_len = slen;
    pos += (DWORD)n;

    n = amqp_shortstr_decode(buf + pos, end - pos, &soff, &slen);
    if (n < 0) return n;
    *out_rk_off = pos + soff;
    *out_rk_len = slen;
    pos += (DWORD)n;

    n = amqp_bits_unpack(buf + pos, end - pos, bits, 2u);
    if (n < 0) return n;

    *out_channel = ch;
    *out_mandatory = bits[0];
    *out_immediate = bits[1];
    return rc;
}

WASM_EXPORT LONG amqp_encode_basic_ack(
    BYTE *out, DWORD out_cap,
    WORD channel, DWORD tag_hi, DWORD tag_lo, BYTE multiple
) {
    BYTE args[9];
    amqp_wr_u64be_parts(args, tag_hi, tag_lo);
    args[8] = multiple ? 1u : 0u;
    return amqp_method_frame_encode(
        out, out_cap, channel, AMQP_CLASS_BASIC, 80u, args, 9u
    );
}

WASM_EXPORT LONG amqp_decode_basic_ack(
    const BYTE *buf, DWORD buf_len,
    WORD *out_channel, DWORD *out_tag_hi, DWORD *out_tag_lo, BYTE *out_multiple
) {
    WORD ch = 0, cid = 0, mid = 0;
    DWORD aoff = 0, alen = 0;
    LONG rc;

    if (!out_channel || !out_tag_hi || !out_tag_lo || !out_multiple) {
        return AMQP_ERR_INVALID;
    }
    rc = amqp_method_frame_decode(buf, buf_len, &ch, &cid, &mid, &aoff, &alen);
    if (rc < 0) return rc;
    if (cid != AMQP_CLASS_BASIC || mid != 80u) return AMQP_ERR_BAD_METHOD;
    if (alen != 9u) return AMQP_ERR_BAD_LENGTH;

    *out_channel = ch;
    *out_tag_hi = amqp_rd_u32be(buf + aoff);
    *out_tag_lo = amqp_rd_u32be(buf + aoff + 4);
    *out_multiple = (BYTE)(buf[aoff + 8] & 1u);
    return rc;
}
