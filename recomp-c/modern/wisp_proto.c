/*
 * Mercury Workshop Wisp v1/v2 multiplexing protocol wire-format codec
 * ported to standalone C for wasm32-freestanding.
 *
 * Origins & specifications:
 *   - Mercury Workshop Wisp v1 specification (https://github.com/MercuryWorkshop/wisp-protocol):
 *       5-byte header: type (1B) + stream_id (LE32)
 *       CONNECT (0x01): stream_type (1B: 0x01 TCP, 0x02 UDP) + port (LE16) + hostname
 *       DATA (0x02): raw payload bytes (or single UDP datagram)
 *       CONTINUE (0x03): buffer_remaining (LE32)
 *       CLOSE (0x04): reason (1B: 0x01..0x03 common, 0x41..0x49 server, 0x81 client)
 *   - Mercury Workshop Wisp v2 specification & vibeOS src/dos/wispV2.ts:
 *       INFO (0x05): major (1B) + minor (1B) + extensions (ext_id 1B + ext_len LE32 + data)
 *       Extension IDs: 0x01 UDP, 0x02 password auth, 0x03 cert auth, 0x04 MOTD,
 *                      0x05 stream confirm, 0xE2 download credit, 0xE3 stream limit,
 *                      0xE4 upload credit, 0xE6 virtual LAN
 *       Credit packets (0xE2 / 0xE4): type (1B) + stream_id (LE32) + limit (LE64)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (uint8_t / BYTE only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define WISP_ABI_VERSION        0x00010000u
#define WISP_SCRATCH_SIZE       8192u
#define WISP_PKT_BUF_SIZE       8192u
#define WISP_STR_BUF_SIZE       256u
#define WISP_MAX_HOST_LEN       255u
#define WISP_MAX_INFO_EXTS      64u
#define WISP_MUX_MAX_STREAMS    64u

static BYTE g_wisp_scratch[WISP_SCRATCH_SIZE];
static BYTE g_wisp_pkt_buf[WISP_PKT_BUF_SIZE];
static BYTE g_wisp_str_buf[WISP_STR_BUF_SIZE];

/* ---- Status / error codes ---- */

#define WISP_OK                  0
#define WISP_ERR_INVALID        -1
#define WISP_ERR_BUFFER_SMALL   -2
#define WISP_ERR_TRUNCATED      -3
#define WISP_ERR_BAD_TYPE       -4
#define WISP_ERR_BAD_STREAM_ID  -5
#define WISP_ERR_BAD_STREAM_TYP -6
#define WISP_ERR_BAD_HOST       -7
#define WISP_ERR_BAD_REASON     -8
#define WISP_ERR_BAD_VERSION    -9
#define WISP_ERR_BAD_EXT        -10
#define WISP_ERR_NOT_FOUND      -11
#define WISP_ERR_FULL           -12
#define WISP_ERR_OVERFLOW       -13
#define WISP_ERR_BAD_LENGTH     -14

/* ---- Wisp wire-format constants ---- */

#define WISP_HEADER_LEN         5u
#define WISP_INFO_HEADER_LEN    7u
#define WISP_INFO_EXT_HDR_LEN   5u
#define WISP_CONTINUE_LEN       9u
#define WISP_CLOSE_LEN          6u
#define WISP_CONNECT_MIN_LEN    8u
#define WISP_CREDIT_LEN         13u

#define WISP_TYPE_CONNECT       0x01u
#define WISP_TYPE_DATA          0x02u
#define WISP_TYPE_CONTINUE      0x03u
#define WISP_TYPE_CLOSE         0x04u
#define WISP_TYPE_INFO          0x05u

/* holyWisp / vibeOS v2 credit & vLAN frame types */
#define WISP_TYPE_CREDIT        0xE2u
#define WISP_TYPE_UPLOAD_CREDIT 0xE4u
#define WISP_TYPE_VLAN          0xE6u

/* Stream types in CONNECT payload */
#define WISP_STREAM_TCP         0x01u
#define WISP_STREAM_UDP         0x02u

/* Wisp v2 default version */
#define WISP_V2_MAJOR           2u
#define WISP_V2_MINOR           1u

/* Wisp v2 extension IDs */
#define WISP_EXT_UDP            0x01u
#define WISP_EXT_PASS_AUTH      0x02u
#define WISP_EXT_CERT_AUTH      0x03u
#define WISP_EXT_MOTD           0x04u
#define WISP_EXT_STREAM_CONFIRM 0x05u
#define WISP_EXT_CREDIT         0xE2u
#define WISP_EXT_STREAM_LIMIT   0xE3u
#define WISP_EXT_UPLOAD_CREDIT  0xE4u
#define WISP_EXT_VLAN           0xE6u

/* Close reason codes */
#define WISP_CLOSE_UNKNOWN      0x01u
#define WISP_CLOSE_VOLUNTARY    0x02u
#define WISP_CLOSE_NET_ERROR    0x03u

#define WISP_CLOSE_INVALID_INFO 0x41u
#define WISP_CLOSE_UNREACHABLE  0x42u
#define WISP_CLOSE_TIMEOUT      0x43u
#define WISP_CLOSE_REFUSED      0x44u
#define WISP_CLOSE_TCP_TIMEOUT  0x45u
#define WISP_CLOSE_THROTTLED    0x46u
#define WISP_CLOSE_BLOCKED_HOST 0x47u
#define WISP_CLOSE_BLOCKED_IP   0x48u
#define WISP_CLOSE_DNS_FAILED   0x49u

#define WISP_CLOSE_CLIENT_ERR   0x81u

/* Close reason categories */
#define WISP_CAT_INVALID        0u
#define WISP_CAT_COMMON         1u
#define WISP_CAT_SERVER         2u
#define WISP_CAT_CLIENT         3u

/* Mux stream states */
#define WISP_STATE_UNUSED       0u
#define WISP_STATE_OPENING      1u
#define WISP_STATE_OPEN         2u
#define WISP_STATE_CLOSED       3u

typedef struct {
    DWORD stream_id;
    DWORD credit;
    DWORD rx_bytes;
    DWORD tx_bytes;
    BYTE  stream_type;
    BYTE  state;
    BYTE  close_reason;
    BYTE  reserved;
} WispMuxSlot;

static WispMuxSlot g_mux_slots[WISP_MUX_MAX_STREAMS];

/* ---- Freestanding memory & endian helpers ---- */

INTERNAL void wisp_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    volatile BYTE *vd = dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        vd[i] = src[i];
    }
}

INTERNAL void wisp_zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *vd = dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        vd[i] = 0u;
    }
}

INTERNAL DWORD wisp_cstr_len(const BYTE *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL DWORD wisp_copy_cstr(const BYTE *src, BYTE *out, DWORD out_cap) {
    DWORD len;
    if (!src || !out || out_cap == 0u) {
        return 0u;
    }
    len = wisp_cstr_len(src);
    if (len >= out_cap) {
        len = out_cap - 1u;
    }
    wisp_copy_bytes(out, src, len);
    out[len] = 0u;
    return len;
}

INTERNAL WORD wisp_read_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL void wisp_write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL DWORD wisp_read_u32_le(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void wisp_write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL uint64_t wisp_read_u64_le(const BYTE *p) {
    uint64_t lo = (uint64_t)wisp_read_u32_le(p);
    uint64_t hi = (uint64_t)wisp_read_u32_le(p + 4);
    return lo | (hi << 32);
}

INTERNAL void wisp_write_u64_le(BYTE *p, uint64_t v) {
    wisp_write_u32_le(p, (DWORD)(v & 0xFFFFFFFFu));
    wisp_write_u32_le(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFu));
}

/* ---- Module info exports ---- */

WASM_EXPORT DWORD wisp_abi_version(void) {
    return WISP_ABI_VERSION;
}

WASM_EXPORT BYTE *wisp_get_scratch_ptr(void) {
    return g_wisp_scratch;
}

WASM_EXPORT DWORD wisp_get_scratch_size(void) {
    return WISP_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *wisp_get_pkt_buf_ptr(void) {
    return g_wisp_pkt_buf;
}

WASM_EXPORT DWORD wisp_get_pkt_buf_size(void) {
    return WISP_PKT_BUF_SIZE;
}

WASM_EXPORT BYTE *wisp_get_str_buf_ptr(void) {
    return g_wisp_str_buf;
}

WASM_EXPORT DWORD wisp_get_str_buf_size(void) {
    return WISP_STR_BUF_SIZE;
}

/* ---- Packet type & stream type helpers ---- */

WASM_EXPORT DWORD wisp_header_is_valid_type(BYTE type) {
    if (type >= WISP_TYPE_CONNECT && type <= WISP_TYPE_INFO) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT DWORD wisp_is_credit_type(BYTE type) {
    return (type == WISP_TYPE_CREDIT || type == WISP_TYPE_UPLOAD_CREDIT) ? 1u : 0u;
}

INTERNAL const BYTE *wisp_type_cstr(BYTE type) {
    switch (type) {
        case WISP_TYPE_CONNECT:       return (const BYTE *)"CONNECT";
        case WISP_TYPE_DATA:          return (const BYTE *)"DATA";
        case WISP_TYPE_CONTINUE:      return (const BYTE *)"CONTINUE";
        case WISP_TYPE_CLOSE:         return (const BYTE *)"CLOSE";
        case WISP_TYPE_INFO:          return (const BYTE *)"INFO";
        case WISP_TYPE_CREDIT:        return (const BYTE *)"CREDIT";
        case WISP_TYPE_UPLOAD_CREDIT: return (const BYTE *)"UPLOAD_CREDIT";
        case WISP_TYPE_VLAN:          return (const BYTE *)"VLAN";
        default:                      return (const BYTE *)"UNKNOWN";
    }
}

WASM_EXPORT const BYTE *wisp_type_name(BYTE type) {
    return wisp_type_cstr(type);
}

WASM_EXPORT DWORD wisp_type_name_copy(BYTE type, BYTE *out, DWORD out_cap) {
    return wisp_copy_cstr(wisp_type_cstr(type), out, out_cap);
}

WASM_EXPORT const BYTE *wisp_stream_type_name(BYTE stream_type) {
    switch (stream_type) {
        case WISP_STREAM_TCP: return (const BYTE *)"TCP";
        case WISP_STREAM_UDP: return (const BYTE *)"UDP";
        default:              return (const BYTE *)"UNKNOWN";
    }
}

/* ---- Close reason helpers (0x01..0x81) ---- */

WASM_EXPORT DWORD wisp_close_reason_category(BYTE reason) {
    if (reason >= WISP_CLOSE_UNKNOWN && reason <= WISP_CLOSE_NET_ERROR) {
        return WISP_CAT_COMMON;
    }
    if (reason >= WISP_CLOSE_INVALID_INFO && reason <= WISP_CLOSE_DNS_FAILED) {
        return WISP_CAT_SERVER;
    }
    if (reason == WISP_CLOSE_CLIENT_ERR) {
        return WISP_CAT_CLIENT;
    }
    return WISP_CAT_INVALID;
}

WASM_EXPORT DWORD wisp_close_reason_is_valid(BYTE reason) {
    return (wisp_close_reason_category(reason) != WISP_CAT_INVALID) ? 1u : 0u;
}

INTERNAL const BYTE *wisp_close_reason_cstr(BYTE reason) {
    switch (reason) {
        case WISP_CLOSE_UNKNOWN:      return (const BYTE *)"unknown";
        case WISP_CLOSE_VOLUNTARY:    return (const BYTE *)"voluntary";
        case WISP_CLOSE_NET_ERROR:    return (const BYTE *)"network error";
        case WISP_CLOSE_INVALID_INFO: return (const BYTE *)"invalid CONNECT info";
        case WISP_CLOSE_UNREACHABLE:  return (const BYTE *)"destination unreachable";
        case WISP_CLOSE_TIMEOUT:      return (const BYTE *)"connection timed out";
        case WISP_CLOSE_REFUSED:      return (const BYTE *)"connection refused";
        case WISP_CLOSE_TCP_TIMEOUT:  return (const BYTE *)"TCP transfer timed out";
        case WISP_CLOSE_THROTTLED:    return (const BYTE *)"relay throttling";
        case WISP_CLOSE_BLOCKED_HOST: return (const BYTE *)"blocked hostname";
        case WISP_CLOSE_BLOCKED_IP:   return (const BYTE *)"blocked IP address";
        case WISP_CLOSE_DNS_FAILED:   return (const BYTE *)"DNS resolution failed";
        case WISP_CLOSE_CLIENT_ERR:   return (const BYTE *)"client error";
        default:                      return (const BYTE *)"unrecognized reason";
    }
}

WASM_EXPORT const BYTE *wisp_close_reason_name(BYTE reason) {
    return wisp_close_reason_cstr(reason);
}

WASM_EXPORT DWORD wisp_close_reason_name_copy(BYTE reason, BYTE *out, DWORD out_cap) {
    return wisp_copy_cstr(wisp_close_reason_cstr(reason), out, out_cap);
}

/* ---- Wisp v2 extension ID lookup ---- */

INTERNAL const BYTE *wisp_ext_cstr(BYTE ext_id) {
    switch (ext_id) {
        case WISP_EXT_UDP:            return (const BYTE *)"udp";
        case WISP_EXT_PASS_AUTH:      return (const BYTE *)"password-auth";
        case WISP_EXT_CERT_AUTH:      return (const BYTE *)"cert-auth";
        case WISP_EXT_MOTD:           return (const BYTE *)"motd";
        case WISP_EXT_STREAM_CONFIRM: return (const BYTE *)"stream-confirm";
        case WISP_EXT_CREDIT:         return (const BYTE *)"download-credit";
        case WISP_EXT_STREAM_LIMIT:   return (const BYTE *)"stream-limit";
        case WISP_EXT_UPLOAD_CREDIT:  return (const BYTE *)"upload-credit";
        case WISP_EXT_VLAN:           return (const BYTE *)"vlan";
        default:                      return (const BYTE *)"unknown-ext";
    }
}

WASM_EXPORT const BYTE *wisp_ext_name(BYTE ext_id) {
    return wisp_ext_cstr(ext_id);
}

/* ---- 5-byte Wisp header codec ---- */

WASM_EXPORT LONG wisp_header_encode(BYTE *out, DWORD out_cap, BYTE type, DWORD stream_id) {
    if (!out) {
        return WISP_ERR_INVALID;
    }
    if (out_cap < WISP_HEADER_LEN) {
        return WISP_ERR_BUFFER_SMALL;
    }
    out[0] = type;
    wisp_write_u32_le(out + 1, stream_id);
    return (LONG)WISP_HEADER_LEN;
}

WASM_EXPORT LONG wisp_header_decode(const BYTE *in, DWORD in_len, BYTE *out_type, DWORD *out_stream_id) {
    if (!in) {
        return WISP_ERR_INVALID;
    }
    if (in_len < WISP_HEADER_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (out_type) {
        *out_type = in[0];
    }
    if (out_stream_id) {
        *out_stream_id = wisp_read_u32_le(in + 1);
    }
    return (LONG)WISP_HEADER_LEN;
}

/* ---- Hostname validator ---- */

WASM_EXPORT DWORD wisp_host_is_valid(const BYTE *host, DWORD host_len) {
    DWORD i;
    if (!host || host_len == 0u || host_len > WISP_MAX_HOST_LEN) {
        return 0u;
    }
    for (i = 0u; i < host_len; i++) {
        BYTE c = host[i];
        /* Reject control characters, whitespace, and embedded NULs */
        if (c <= 0x20u || c == 0x7Fu) {
            return 0u;
        }
    }
    return 1u;
}

/* ---- CONNECT (0x01) codec ---- */

WASM_EXPORT LONG wisp_connect_encode(
    BYTE *out,
    DWORD out_cap,
    DWORD stream_id,
    BYTE stream_type,
    WORD port,
    const BYTE *host,
    DWORD host_len
) {
    DWORD total;
    if (!out || !host) {
        return WISP_ERR_INVALID;
    }
    if (stream_id == 0u) {
        return WISP_ERR_BAD_STREAM_ID;
    }
    if (stream_type != WISP_STREAM_TCP && stream_type != WISP_STREAM_UDP) {
        return WISP_ERR_BAD_STREAM_TYP;
    }
    if (!wisp_host_is_valid(host, host_len)) {
        return WISP_ERR_BAD_HOST;
    }
    if (host_len > (0xFFFFFFFFu - WISP_CONNECT_MIN_LEN)) {
        return WISP_ERR_OVERFLOW;
    }
    total = WISP_CONNECT_MIN_LEN + host_len;
    if (out_cap < total) {
        return WISP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)WISP_TYPE_CONNECT;
    wisp_write_u32_le(out + 1, stream_id);
    out[5] = stream_type;
    wisp_write_u16_le(out + 6, port);
    wisp_copy_bytes(out + 8, host, host_len);
    return (LONG)total;
}

WASM_EXPORT LONG wisp_connect_decode(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *out_stream_id,
    BYTE *out_stream_type,
    WORD *out_port,
    BYTE *out_host,
    DWORD host_cap,
    DWORD *out_host_len
) {
    DWORD stream_id;
    BYTE stream_type;
    WORD port;
    DWORD host_len;

    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_CONNECT_MIN_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (pkt[0] != (BYTE)WISP_TYPE_CONNECT) {
        return WISP_ERR_BAD_TYPE;
    }
    stream_id = wisp_read_u32_le(pkt + 1);
    if (stream_id == 0u) {
        return WISP_ERR_BAD_STREAM_ID;
    }
    stream_type = pkt[5];
    if (stream_type != WISP_STREAM_TCP && stream_type != WISP_STREAM_UDP) {
        return WISP_ERR_BAD_STREAM_TYP;
    }
    port = wisp_read_u16_le(pkt + 6);
    host_len = pkt_len - WISP_CONNECT_MIN_LEN;
    if (!wisp_host_is_valid(pkt + 8, host_len)) {
        return WISP_ERR_BAD_HOST;
    }
    if (out_host) {
        if (host_cap < host_len) {
            return WISP_ERR_BUFFER_SMALL;
        }
        wisp_copy_bytes(out_host, pkt + 8, host_len);
    }
    if (out_stream_id) {
        *out_stream_id = stream_id;
    }
    if (out_stream_type) {
        *out_stream_type = stream_type;
    }
    if (out_port) {
        *out_port = port;
    }
    if (out_host_len) {
        *out_host_len = host_len;
    }
    return WISP_OK;
}

/* ---- DATA (0x02) codec ---- */

WASM_EXPORT LONG wisp_data_encode(
    BYTE *out,
    DWORD out_cap,
    DWORD stream_id,
    const BYTE *payload,
    DWORD payload_len
) {
    DWORD total;
    if (!out) {
        return WISP_ERR_INVALID;
    }
    if (payload_len > 0u && !payload) {
        return WISP_ERR_INVALID;
    }
    if (stream_id == 0u) {
        return WISP_ERR_BAD_STREAM_ID;
    }
    if (payload_len > (0xFFFFFFFFu - WISP_HEADER_LEN)) {
        return WISP_ERR_OVERFLOW;
    }
    total = WISP_HEADER_LEN + payload_len;
    if (out_cap < total) {
        return WISP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)WISP_TYPE_DATA;
    wisp_write_u32_le(out + 1, stream_id);
    if (payload_len > 0u) {
        wisp_copy_bytes(out + 5, payload, payload_len);
    }
    return (LONG)total;
}

WASM_EXPORT LONG wisp_data_decode(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *out_stream_id,
    DWORD *out_payload_off,
    DWORD *out_payload_len
) {
    DWORD stream_id;
    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_HEADER_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (pkt[0] != (BYTE)WISP_TYPE_DATA) {
        return WISP_ERR_BAD_TYPE;
    }
    stream_id = wisp_read_u32_le(pkt + 1);
    if (stream_id == 0u) {
        return WISP_ERR_BAD_STREAM_ID;
    }
    if (out_stream_id) {
        *out_stream_id = stream_id;
    }
    if (out_payload_off) {
        *out_payload_off = WISP_HEADER_LEN;
    }
    if (out_payload_len) {
        *out_payload_len = pkt_len - WISP_HEADER_LEN;
    }
    return WISP_OK;
}

/* ---- CONTINUE (0x03) codec ---- */

WASM_EXPORT LONG wisp_continue_encode(
    BYTE *out,
    DWORD out_cap,
    DWORD stream_id,
    DWORD buffer_remaining
) {
    if (!out) {
        return WISP_ERR_INVALID;
    }
    if (stream_id == 0u) {
        return WISP_ERR_BAD_STREAM_ID;
    }
    if (out_cap < WISP_CONTINUE_LEN) {
        return WISP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)WISP_TYPE_CONTINUE;
    wisp_write_u32_le(out + 1, stream_id);
    wisp_write_u32_le(out + 5, buffer_remaining);
    return (LONG)WISP_CONTINUE_LEN;
}

WASM_EXPORT LONG wisp_continue_decode(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *out_stream_id,
    DWORD *out_buffer_remaining
) {
    DWORD stream_id;
    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_CONTINUE_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (pkt[0] != (BYTE)WISP_TYPE_CONTINUE) {
        return WISP_ERR_BAD_TYPE;
    }
    stream_id = wisp_read_u32_le(pkt + 1);
    if (stream_id == 0u) {
        return WISP_ERR_BAD_STREAM_ID;
    }
    if (out_stream_id) {
        *out_stream_id = stream_id;
    }
    if (out_buffer_remaining) {
        *out_buffer_remaining = wisp_read_u32_le(pkt + 5);
    }
    return WISP_OK;
}

/* ---- CLOSE (0x04) codec ---- */

WASM_EXPORT LONG wisp_close_encode(
    BYTE *out,
    DWORD out_cap,
    DWORD stream_id,
    BYTE reason
) {
    if (!out) {
        return WISP_ERR_INVALID;
    }
    if (out_cap < WISP_CLOSE_LEN) {
        return WISP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)WISP_TYPE_CLOSE;
    wisp_write_u32_le(out + 1, stream_id);
    out[5] = reason;
    return (LONG)WISP_CLOSE_LEN;
}

WASM_EXPORT LONG wisp_close_decode(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *out_stream_id,
    BYTE *out_reason
) {
    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_CLOSE_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (pkt[0] != (BYTE)WISP_TYPE_CLOSE) {
        return WISP_ERR_BAD_TYPE;
    }
    if (out_stream_id) {
        *out_stream_id = wisp_read_u32_le(pkt + 1);
    }
    if (out_reason) {
        *out_reason = pkt[5];
    }
    return WISP_OK;
}

/* ---- INFO (0x05, Wisp v2) codec ---- */

WASM_EXPORT LONG wisp_info_encode_header(BYTE *out, DWORD out_cap, BYTE major, BYTE minor) {
    if (!out) {
        return WISP_ERR_INVALID;
    }
    if (out_cap < WISP_INFO_HEADER_LEN) {
        return WISP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)WISP_TYPE_INFO;
    wisp_write_u32_le(out + 1, 0u);
    out[5] = major;
    out[6] = minor;
    return (LONG)WISP_INFO_HEADER_LEN;
}

WASM_EXPORT LONG wisp_info_append_ext(
    BYTE *buf,
    DWORD buf_cap,
    DWORD cur_len,
    BYTE ext_id,
    const BYTE *ext_data,
    DWORD ext_len
) {
    DWORD needed;
    if (!buf) {
        return WISP_ERR_INVALID;
    }
    if (ext_len > 0u && !ext_data) {
        return WISP_ERR_INVALID;
    }
    if (cur_len < WISP_INFO_HEADER_LEN || cur_len > buf_cap) {
        return WISP_ERR_BAD_LENGTH;
    }
    if (buf[0] != (BYTE)WISP_TYPE_INFO) {
        return WISP_ERR_BAD_TYPE;
    }
    if (ext_len > (0xFFFFFFFFu - WISP_INFO_EXT_HDR_LEN)) {
        return WISP_ERR_OVERFLOW;
    }
    needed = WISP_INFO_EXT_HDR_LEN + ext_len;
    if (needed > (buf_cap - cur_len)) {
        return WISP_ERR_BUFFER_SMALL;
    }
    buf[cur_len] = ext_id;
    wisp_write_u32_le(buf + cur_len + 1, ext_len);
    if (ext_len > 0u) {
        wisp_copy_bytes(buf + cur_len + WISP_INFO_EXT_HDR_LEN, ext_data, ext_len);
    }
    return (LONG)(cur_len + needed);
}

WASM_EXPORT LONG wisp_info_decode_header(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD *out_stream_id,
    BYTE *out_major,
    BYTE *out_minor,
    DWORD *out_ext_count
) {
    DWORD stream_id;
    DWORD pos;
    DWORD count = 0u;

    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_INFO_HEADER_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (pkt[0] != (BYTE)WISP_TYPE_INFO) {
        return WISP_ERR_BAD_TYPE;
    }
    stream_id = wisp_read_u32_le(pkt + 1);
    if (stream_id != 0u) {
        return WISP_ERR_BAD_STREAM_ID;
    }

    pos = WISP_INFO_HEADER_LEN;
    while (pos < pkt_len) {
        DWORD elen;
        if ((pkt_len - pos) < WISP_INFO_EXT_HDR_LEN) {
            return WISP_ERR_TRUNCATED;
        }
        elen = wisp_read_u32_le(pkt + pos + 1);
        if (elen > (pkt_len - pos - WISP_INFO_EXT_HDR_LEN)) {
            return WISP_ERR_TRUNCATED;
        }
        count++;
        if (count > WISP_MAX_INFO_EXTS) {
            return WISP_ERR_BAD_EXT;
        }
        pos += WISP_INFO_EXT_HDR_LEN + elen;
    }

    if (out_stream_id) {
        *out_stream_id = stream_id;
    }
    if (out_major) {
        *out_major = pkt[5];
    }
    if (out_minor) {
        *out_minor = pkt[6];
    }
    if (out_ext_count) {
        *out_ext_count = count;
    }
    return WISP_OK;
}

WASM_EXPORT LONG wisp_info_get_ext(
    const BYTE *pkt,
    DWORD pkt_len,
    DWORD index,
    BYTE *out_ext_id,
    DWORD *out_data_off,
    DWORD *out_data_len
) {
    DWORD pos;
    DWORD cur = 0u;

    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_INFO_HEADER_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (pkt[0] != (BYTE)WISP_TYPE_INFO) {
        return WISP_ERR_BAD_TYPE;
    }
    pos = WISP_INFO_HEADER_LEN;
    while (pos < pkt_len) {
        DWORD elen;
        if ((pkt_len - pos) < WISP_INFO_EXT_HDR_LEN) {
            return WISP_ERR_TRUNCATED;
        }
        elen = wisp_read_u32_le(pkt + pos + 1);
        if (elen > (pkt_len - pos - WISP_INFO_EXT_HDR_LEN)) {
            return WISP_ERR_TRUNCATED;
        }
        if (cur == index) {
            if (out_ext_id) {
                *out_ext_id = pkt[pos];
            }
            if (out_data_off) {
                *out_data_off = pos + WISP_INFO_EXT_HDR_LEN;
            }
            if (out_data_len) {
                *out_data_len = elen;
            }
            return WISP_OK;
        }
        cur++;
        pos += WISP_INFO_EXT_HDR_LEN + elen;
    }
    return WISP_ERR_NOT_FOUND;
}

WASM_EXPORT LONG wisp_info_find_ext(
    const BYTE *pkt,
    DWORD pkt_len,
    BYTE target_id,
    DWORD *out_data_off,
    DWORD *out_data_len
) {
    DWORD pos;
    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_INFO_HEADER_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (pkt[0] != (BYTE)WISP_TYPE_INFO) {
        return WISP_ERR_BAD_TYPE;
    }
    pos = WISP_INFO_HEADER_LEN;
    while (pos < pkt_len) {
        DWORD elen;
        if ((pkt_len - pos) < WISP_INFO_EXT_HDR_LEN) {
            return WISP_ERR_TRUNCATED;
        }
        elen = wisp_read_u32_le(pkt + pos + 1);
        if (elen > (pkt_len - pos - WISP_INFO_EXT_HDR_LEN)) {
            return WISP_ERR_TRUNCATED;
        }
        if (pkt[pos] == target_id) {
            if (out_data_off) {
                *out_data_off = pos + WISP_INFO_EXT_HDR_LEN;
            }
            if (out_data_len) {
                *out_data_len = elen;
            }
            return WISP_OK;
        }
        pos += WISP_INFO_EXT_HDR_LEN + elen;
    }
    return WISP_ERR_NOT_FOUND;
}

/* ---- holyWisp v2 byte credit (0xE2 / 0xE4) codec ---- */

WASM_EXPORT LONG wisp_credit_encode(
    BYTE *out,
    DWORD out_cap,
    BYTE type,
    DWORD stream_id,
    uint64_t limit
) {
    if (!out) {
        return WISP_ERR_INVALID;
    }
    if (!wisp_is_credit_type(type)) {
        return WISP_ERR_BAD_TYPE;
    }
    if (out_cap < WISP_CREDIT_LEN) {
        return WISP_ERR_BUFFER_SMALL;
    }
    out[0] = type;
    wisp_write_u32_le(out + 1, stream_id);
    wisp_write_u64_le(out + 5, limit);
    return (LONG)WISP_CREDIT_LEN;
}

WASM_EXPORT LONG wisp_credit_decode(
    const BYTE *pkt,
    DWORD pkt_len,
    BYTE *out_type,
    DWORD *out_stream_id,
    uint64_t *out_limit
) {
    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_CREDIT_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    if (!wisp_is_credit_type(pkt[0])) {
        return WISP_ERR_BAD_TYPE;
    }
    if (out_type) {
        *out_type = pkt[0];
    }
    if (out_stream_id) {
        *out_stream_id = wisp_read_u32_le(pkt + 1);
    }
    if (out_limit) {
        *out_limit = wisp_read_u64_le(pkt + 5);
    }
    return WISP_OK;
}

/* ---- Packet validator & length-prefixed stream walker ---- */

WASM_EXPORT LONG wisp_packet_validate(const BYTE *pkt, DWORD pkt_len, BYTE allow_v2) {
    BYTE type;
    if (!pkt) {
        return WISP_ERR_INVALID;
    }
    if (pkt_len < WISP_HEADER_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    type = pkt[0];
    switch (type) {
        case WISP_TYPE_CONNECT:
            return wisp_connect_decode(pkt, pkt_len, NULL, NULL, NULL, NULL, 0u, NULL);
        case WISP_TYPE_DATA:
            return wisp_data_decode(pkt, pkt_len, NULL, NULL, NULL);
        case WISP_TYPE_CONTINUE:
            if (pkt_len != WISP_CONTINUE_LEN) {
                return (pkt_len < WISP_CONTINUE_LEN) ? WISP_ERR_TRUNCATED : WISP_ERR_BAD_LENGTH;
            }
            return wisp_continue_decode(pkt, pkt_len, NULL, NULL);
        case WISP_TYPE_CLOSE:
            if (pkt_len != WISP_CLOSE_LEN) {
                return (pkt_len < WISP_CLOSE_LEN) ? WISP_ERR_TRUNCATED : WISP_ERR_BAD_LENGTH;
            }
            return wisp_close_decode(pkt, pkt_len, NULL, NULL);
        case WISP_TYPE_INFO:
            if (!allow_v2) {
                return WISP_ERR_BAD_TYPE;
            }
            return wisp_info_decode_header(pkt, pkt_len, NULL, NULL, NULL, NULL);
        case WISP_TYPE_CREDIT:
        case WISP_TYPE_UPLOAD_CREDIT:
            if (!allow_v2) {
                return WISP_ERR_BAD_TYPE;
            }
            if (pkt_len != WISP_CREDIT_LEN) {
                return (pkt_len < WISP_CREDIT_LEN) ? WISP_ERR_TRUNCATED : WISP_ERR_BAD_LENGTH;
            }
            return wisp_credit_decode(pkt, pkt_len, NULL, NULL, NULL);
        default:
            return WISP_ERR_BAD_TYPE;
    }
}

WASM_EXPORT LONG wisp_stream_next_frame(
    const BYTE *stream,
    DWORD stream_len,
    DWORD offset,
    DWORD *out_frame_off,
    DWORD *out_frame_len,
    DWORD *out_next_off
) {
    DWORD flen;
    if (!stream) {
        return WISP_ERR_INVALID;
    }
    if (offset > stream_len) {
        return WISP_ERR_BAD_LENGTH;
    }
    if (offset == stream_len) {
        return WISP_ERR_NOT_FOUND;
    }
    if ((stream_len - offset) < 4u) {
        return WISP_ERR_TRUNCATED;
    }
    flen = wisp_read_u32_le(stream + offset);
    if (flen == 0u) {
        return WISP_ERR_BAD_LENGTH;
    }
    if (flen > (stream_len - offset - 4u)) {
        return WISP_ERR_TRUNCATED;
    }
    if (out_frame_off) {
        *out_frame_off = offset + 4u;
    }
    if (out_frame_len) {
        *out_frame_len = flen;
    }
    if (out_next_off) {
        *out_next_off = offset + 4u + flen;
    }
    return WISP_OK;
}

WASM_EXPORT LONG wisp_stream_walk(
    const BYTE *stream,
    DWORD stream_len,
    BYTE allow_v2,
    DWORD *out_count,
    DWORD *out_connects,
    DWORD *out_datas,
    DWORD *out_continues,
    DWORD *out_closes,
    DWORD *out_infos,
    DWORD *out_bytes_consumed
) {
    DWORD pos = 0u;
    DWORD count = 0u;
    DWORD connects = 0u;
    DWORD datas = 0u;
    DWORD continues = 0u;
    DWORD closes = 0u;
    DWORD infos = 0u;

    if (!stream && stream_len > 0u) {
        return WISP_ERR_INVALID;
    }
    while (pos < stream_len) {
        DWORD foff = 0u;
        DWORD flen = 0u;
        DWORD next_off = 0u;
        LONG rc = wisp_stream_next_frame(stream, stream_len, pos, &foff, &flen, &next_off);
        if (rc != WISP_OK) {
            return rc;
        }
        rc = wisp_packet_validate(stream + foff, flen, allow_v2);
        if (rc != WISP_OK) {
            return rc;
        }
        switch (stream[foff]) {
            case WISP_TYPE_CONNECT:  connects++; break;
            case WISP_TYPE_DATA:     datas++; break;
            case WISP_TYPE_CONTINUE: continues++; break;
            case WISP_TYPE_CLOSE:    closes++; break;
            case WISP_TYPE_INFO:     infos++; break;
            default: break;
        }
        count++;
        pos = next_off;
    }

    if (out_count)          *out_count = count;
    if (out_connects)       *out_connects = connects;
    if (out_datas)          *out_datas = datas;
    if (out_continues)      *out_continues = continues;
    if (out_closes)         *out_closes = closes;
    if (out_infos)          *out_infos = infos;
    if (out_bytes_consumed) *out_bytes_consumed = pos;
    return WISP_OK;
}

/* ---- Lightweight static mux stream state table ---- */

INTERNAL WispMuxSlot *wisp_mux_find(DWORD stream_id) {
    DWORD i;
    for (i = 0u; i < WISP_MUX_MAX_STREAMS; i++) {
        if (g_mux_slots[i].state != WISP_STATE_UNUSED && g_mux_slots[i].stream_id == stream_id) {
            return &g_mux_slots[i];
        }
    }
    return NULL;
}

WASM_EXPORT void wisp_mux_reset(void) {
    wisp_zero_bytes((BYTE *)g_mux_slots, (DWORD)sizeof(g_mux_slots));
}

WASM_EXPORT LONG wisp_mux_open(DWORD stream_id, BYTE stream_type, DWORD initial_credit) {
    DWORD i;
    if (stream_id == 0u) {
        return WISP_ERR_BAD_STREAM_ID;
    }
    if (stream_type != WISP_STREAM_TCP && stream_type != WISP_STREAM_UDP) {
        return WISP_ERR_BAD_STREAM_TYP;
    }
    if (wisp_mux_find(stream_id) != NULL) {
        return WISP_ERR_INVALID;
    }
    for (i = 0u; i < WISP_MUX_MAX_STREAMS; i++) {
        if (g_mux_slots[i].state == WISP_STATE_UNUSED) {
            g_mux_slots[i].stream_id = stream_id;
            g_mux_slots[i].stream_type = stream_type;
            g_mux_slots[i].state = WISP_STATE_OPENING;
            g_mux_slots[i].credit = initial_credit;
            g_mux_slots[i].close_reason = 0u;
            g_mux_slots[i].rx_bytes = 0u;
            g_mux_slots[i].tx_bytes = 0u;
            return WISP_OK;
        }
    }
    return WISP_ERR_FULL;
}

WASM_EXPORT LONG wisp_mux_on_packet(const BYTE *pkt, DWORD pkt_len) {
    BYTE type;
    DWORD stream_id;
    WispMuxSlot *slot;
    LONG rc;

    if (!pkt || pkt_len < WISP_HEADER_LEN) {
        return WISP_ERR_TRUNCATED;
    }
    type = pkt[0];
    stream_id = wisp_read_u32_le(pkt + 1);
    if (type == WISP_TYPE_INFO) {
        return wisp_info_decode_header(pkt, pkt_len, NULL, NULL, NULL, NULL);
    }
    if (type == WISP_TYPE_CONNECT) {
        BYTE st = 0u;
        rc = wisp_connect_decode(pkt, pkt_len, &stream_id, &st, NULL, NULL, 0u, NULL);
        if (rc != WISP_OK) {
            return rc;
        }
        return wisp_mux_open(stream_id, st, 0u);
    }
    slot = wisp_mux_find(stream_id);
    if (!slot) {
        return WISP_ERR_NOT_FOUND;
    }
    if (type == WISP_TYPE_DATA) {
        DWORD plen = pkt_len - WISP_HEADER_LEN;
        slot->state = WISP_STATE_OPEN;
        slot->rx_bytes += plen;
        return WISP_OK;
    }
    if (type == WISP_TYPE_CONTINUE) {
        DWORD rem = 0u;
        rc = wisp_continue_decode(pkt, pkt_len, NULL, &rem);
        if (rc != WISP_OK) {
            return rc;
        }
        slot->state = WISP_STATE_OPEN;
        slot->credit = rem;
        return WISP_OK;
    }
    if (type == WISP_TYPE_CLOSE) {
        BYTE reason = 0u;
        rc = wisp_close_decode(pkt, pkt_len, NULL, &reason);
        if (rc != WISP_OK) {
            return rc;
        }
        slot->state = WISP_STATE_CLOSED;
        slot->close_reason = reason;
        return WISP_OK;
    }
    return WISP_ERR_BAD_TYPE;
}

WASM_EXPORT LONG wisp_mux_get_state(
    DWORD stream_id,
    BYTE *out_state,
    DWORD *out_credit,
    BYTE *out_close_reason,
    DWORD *out_rx_bytes,
    DWORD *out_tx_bytes
) {
    WispMuxSlot *slot = wisp_mux_find(stream_id);
    if (!slot) {
        return WISP_ERR_NOT_FOUND;
    }
    if (out_state)        *out_state = slot->state;
    if (out_credit)       *out_credit = slot->credit;
    if (out_close_reason) *out_close_reason = slot->close_reason;
    if (out_rx_bytes)     *out_rx_bytes = slot->rx_bytes;
    if (out_tx_bytes)     *out_tx_bytes = slot->tx_bytes;
    return WISP_OK;
}
