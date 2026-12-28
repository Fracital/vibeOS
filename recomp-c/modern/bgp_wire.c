/*
 * Modern RFC 4271 BGP-4 wire-format message encoder and decoder ported to
 * standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF RFC 4271 (A Border Gateway Protocol 4 (BGP-4)):
 *       Section 4.1: 19-byte Message Header (16x 0xFF marker, length, type)
 *       Section 4.2: OPEN Message (version 4, myAS, holdTime, BGP id, opt params)
 *       Section 4.3: UPDATE Message (withdrawn routes, path attributes, NLRI)
 *       Section 4.4: NOTIFICATION Message (error code, subcode, data)
 *       Section 4.5: KEEPALIVE Message
 *       Section 5:   Path Attributes (ORIGIN, AS_PATH, NEXT_HOP, MED,
 *                    LOCAL_PREF, ATOMIC_AGGREGATE, AGGREGATOR)
 *       Section 6:   BGP Error Handling (error codes and subcodes)
 *   - IETF RFC 1997 (BGP Communities Attribute): COMMUNITIES (type 8)
 *   - IETF RFC 4486 (Subcodes for BGP Cease Notification Message)
 *   - IETF RFC 4760 (Multiprotocol Extensions for BGP-4): capability 1
 *   - IETF RFC 5492 (Capabilities Advertisement with BGP-4): opt param type 2
 *   - IETF RFC 6793 (BGP Support for Four-Octet AS Number Space): cap 65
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

#define BGP_ABI_VERSION         0x00010000u
#define BGP_SCRATCH_SIZE        8192u
#define BGP_MSG_BUF_SIZE        4096u
#define BGP_STR_BUF_SIZE        256u

static BYTE g_bgp_scratch[BGP_SCRATCH_SIZE];
static BYTE g_bgp_msg_buf[BGP_MSG_BUF_SIZE];
static BYTE g_bgp_str_buf[BGP_STR_BUF_SIZE];

/* ---- Status / error codes ---- */

#define BGP_OK                   0
#define BGP_MORE                 1
#define BGP_DONE                 2
#define BGP_ERR_INVALID         -1
#define BGP_ERR_BUFFER_SMALL    -2
#define BGP_ERR_TRUNCATED       -3
#define BGP_ERR_BAD_MARKER      -4
#define BGP_ERR_BAD_LENGTH      -5
#define BGP_ERR_BAD_TYPE        -6
#define BGP_ERR_BAD_VERSION     -7
#define BGP_ERR_BAD_HOLD_TIME   -8
#define BGP_ERR_BAD_PARAM       -9
#define BGP_ERR_BAD_CAP         -10
#define BGP_ERR_BAD_ATTR        -11
#define BGP_ERR_BAD_PREFIX      -12
#define BGP_ERR_NOT_FOUND       -13
#define BGP_ERR_OVERFLOW        -14

/* ---- RFC 4271 message header constants ---- */

#define BGP_MARKER_LEN          16u
#define BGP_HEADER_LEN          19u
#define BGP_MIN_MSG_LEN         19u
#define BGP_MAX_MSG_LEN         4096u

#define BGP_VERSION             4u
#define BGP_AS_TRANS            23456u

/* Message types (RFC 4271 Section 4.1) */
#define BGP_MSG_OPEN            1u
#define BGP_MSG_UPDATE          2u
#define BGP_MSG_NOTIFICATION    3u
#define BGP_MSG_KEEPALIVE       4u

/* Minimum message lengths including 19-byte header */
#define BGP_OPEN_MIN_LEN        29u     /* 19 + 1 + 2 + 2 + 4 + 1 */
#define BGP_UPDATE_MIN_LEN      23u     /* 19 + 2 + 2 */
#define BGP_NOTIF_MIN_LEN       21u     /* 19 + 1 + 1 */
#define BGP_KEEPALIVE_LEN       19u

/* Optional parameter types (RFC 5492) */
#define BGP_OPT_CAPABILITIES    2u

/* Capability codes */
#define BGP_CAP_MP_EXTENSIONS       1u  /* RFC 4760 */
#define BGP_CAP_ROUTE_REFRESH       2u  /* RFC 2918 */
#define BGP_CAP_EXTENDED_NEXTHOP    5u  /* RFC 8950 */
#define BGP_CAP_GRACEFUL_RESTART    64u /* RFC 4724 */
#define BGP_CAP_FOUR_OCTET_AS       65u /* RFC 6793 */
#define BGP_CAP_ADD_PATH            69u /* RFC 7911 */
#define BGP_CAP_ENH_ROUTE_REFRESH   70u /* RFC 7313 */

/* Common AFI / SAFI values */
#define BGP_AFI_IPV4            1u
#define BGP_AFI_IPV6            2u
#define BGP_SAFI_UNICAST        1u
#define BGP_SAFI_MULTICAST      2u
#define BGP_SAFI_MPLS_LABEL     4u

/* Path attribute flags (RFC 4271 Section 4.3) */
#define BGP_ATTR_FLAG_OPTIONAL      0x80u
#define BGP_ATTR_FLAG_TRANSITIVE    0x40u
#define BGP_ATTR_FLAG_PARTIAL       0x20u
#define BGP_ATTR_FLAG_EXTLEN        0x10u

/* Path attribute type codes (RFC 4271 Section 5, RFC 1997) */
#define BGP_ATTR_ORIGIN             1u
#define BGP_ATTR_AS_PATH            2u
#define BGP_ATTR_NEXT_HOP           3u
#define BGP_ATTR_MULTI_EXIT_DISC    4u
#define BGP_ATTR_LOCAL_PREF         5u
#define BGP_ATTR_ATOMIC_AGGREGATE   6u
#define BGP_ATTR_AGGREGATOR         7u
#define BGP_ATTR_COMMUNITIES        8u

/* ORIGIN attribute values */
#define BGP_ORIGIN_IGP          0u
#define BGP_ORIGIN_EGP          1u
#define BGP_ORIGIN_INCOMPLETE   2u

/* AS_PATH segment types */
#define BGP_AS_SET              1u
#define BGP_AS_SEQUENCE         2u
#define BGP_AS_CONFED_SEQUENCE  3u
#define BGP_AS_CONFED_SET       4u

/* NOTIFICATION error codes (RFC 4271 Section 4.5) */
#define BGP_ERRCODE_HEADER      1u
#define BGP_ERRCODE_OPEN        2u
#define BGP_ERRCODE_UPDATE      3u
#define BGP_ERRCODE_HOLD_TIMER  4u
#define BGP_ERRCODE_FSM         5u
#define BGP_ERRCODE_CEASE       6u

/* ---- Freestanding helpers (no libc imports) ---- */

static INTERNAL void bgp_memcpy(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD i;
    volatile BYTE *vd = dst;
    for (i = 0u; i < n; i++) {
        vd[i] = src[i];
    }
}

static INTERNAL void bgp_memset(BYTE *dst, BYTE val, DWORD n) {
    DWORD i;
    volatile BYTE *vd = dst;
    for (i = 0u; i < n; i++) {
        vd[i] = val;
    }
}

static INTERNAL DWORD bgp_cstr_len(const char *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static INTERNAL LONG bgp_copy_cstr(const char *src, BYTE *out, DWORD out_cap) {
    DWORD n;
    DWORD i;
    if (out == NULL || out_cap == 0u || src == NULL) {
        return BGP_ERR_INVALID;
    }
    n = bgp_cstr_len(src);
    if (n + 1u > out_cap) {
        return BGP_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < n; i++) {
        out[i] = (BYTE)src[i];
    }
    out[n] = 0u;
    return (LONG)n;
}

static INTERNAL WORD bgp_read_u16_be(const BYTE *p) {
    return (WORD)(((DWORD)p[0] << 8) | (DWORD)p[1]);
}

static INTERNAL DWORD bgp_read_u32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

static INTERNAL void bgp_write_u16_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static INTERNAL void bgp_write_u32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

static INTERNAL DWORD bgp_prefix_mask_be(DWORD prefix_len) {
    if (prefix_len == 0u) {
        return 0u;
    }
    if (prefix_len >= 32u) {
        return 0xFFFFFFFFu;
    }
    return 0xFFFFFFFFu << (32u - prefix_len);
}

/* ---- Module ABI & buffer accessors ---- */

WASM_EXPORT DWORD bgp_abi_version(void) {
    return BGP_ABI_VERSION;
}

WASM_EXPORT BYTE *bgp_get_scratch_ptr(void) {
    return g_bgp_scratch;
}

WASM_EXPORT DWORD bgp_get_scratch_size(void) {
    return BGP_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *bgp_get_msg_buf_ptr(void) {
    return g_bgp_msg_buf;
}

WASM_EXPORT DWORD bgp_get_msg_buf_size(void) {
    return BGP_MSG_BUF_SIZE;
}

WASM_EXPORT BYTE *bgp_get_str_buf_ptr(void) {
    return g_bgp_str_buf;
}

WASM_EXPORT DWORD bgp_get_str_buf_size(void) {
    return BGP_STR_BUF_SIZE;
}

/* ---- Name tables ---- */

static INTERNAL const char *bgp_msg_type_cstr(DWORD msg_type) {
    switch (msg_type) {
    case BGP_MSG_OPEN:         return "OPEN";
    case BGP_MSG_UPDATE:       return "UPDATE";
    case BGP_MSG_NOTIFICATION: return "NOTIFICATION";
    case BGP_MSG_KEEPALIVE:    return "KEEPALIVE";
    default:                   return "UNKNOWN";
    }
}

static INTERNAL const char *bgp_cap_cstr(DWORD cap_code) {
    switch (cap_code) {
    case BGP_CAP_MP_EXTENSIONS:    return "MP_EXTENSIONS";
    case BGP_CAP_ROUTE_REFRESH:    return "ROUTE_REFRESH";
    case BGP_CAP_EXTENDED_NEXTHOP: return "EXTENDED_NEXTHOP";
    case BGP_CAP_GRACEFUL_RESTART: return "GRACEFUL_RESTART";
    case BGP_CAP_FOUR_OCTET_AS:    return "FOUR_OCTET_AS";
    case BGP_CAP_ADD_PATH:         return "ADD_PATH";
    case BGP_CAP_ENH_ROUTE_REFRESH:return "ENHANCED_ROUTE_REFRESH";
    default:                       return "UNKNOWN";
    }
}

static INTERNAL const char *bgp_attr_type_cstr(DWORD type_code) {
    switch (type_code) {
    case BGP_ATTR_ORIGIN:           return "ORIGIN";
    case BGP_ATTR_AS_PATH:          return "AS_PATH";
    case BGP_ATTR_NEXT_HOP:         return "NEXT_HOP";
    case BGP_ATTR_MULTI_EXIT_DISC:  return "MULTI_EXIT_DISC";
    case BGP_ATTR_LOCAL_PREF:       return "LOCAL_PREF";
    case BGP_ATTR_ATOMIC_AGGREGATE: return "ATOMIC_AGGREGATE";
    case BGP_ATTR_AGGREGATOR:       return "AGGREGATOR";
    case BGP_ATTR_COMMUNITIES:      return "COMMUNITIES";
    default:                        return "UNKNOWN";
    }
}

static INTERNAL const char *bgp_origin_cstr(DWORD origin) {
    switch (origin) {
    case BGP_ORIGIN_IGP:        return "IGP";
    case BGP_ORIGIN_EGP:        return "EGP";
    case BGP_ORIGIN_INCOMPLETE: return "INCOMPLETE";
    default:                    return "UNKNOWN";
    }
}

static INTERNAL const char *bgp_error_code_cstr(DWORD error_code) {
    switch (error_code) {
    case BGP_ERRCODE_HEADER:     return "Message Header Error";
    case BGP_ERRCODE_OPEN:       return "OPEN Message Error";
    case BGP_ERRCODE_UPDATE:     return "UPDATE Message Error";
    case BGP_ERRCODE_HOLD_TIMER: return "Hold Timer Expired";
    case BGP_ERRCODE_FSM:        return "Finite State Machine Error";
    case BGP_ERRCODE_CEASE:      return "Cease";
    default:                     return "Unknown Error Code";
    }
}

static INTERNAL const char *bgp_error_subcode_cstr(DWORD error_code, DWORD subcode) {
    switch (error_code) {
    case BGP_ERRCODE_HEADER:
        switch (subcode) {
        case 1u: return "Connection Not Synchronized";
        case 2u: return "Bad Message Length";
        case 3u: return "Bad Message Type";
        default: return "Unspecific Header Error";
        }
    case BGP_ERRCODE_OPEN:
        switch (subcode) {
        case 1u: return "Unsupported Version Number";
        case 2u: return "Bad Peer AS";
        case 3u: return "Bad BGP Identifier";
        case 4u: return "Unsupported Optional Parameter";
        case 5u: return "Deprecated";
        case 6u: return "Unacceptable Hold Time";
        case 7u: return "Unsupported Capability";
        default: return "Unspecific OPEN Error";
        }
    case BGP_ERRCODE_UPDATE:
        switch (subcode) {
        case 1u:  return "Malformed Attribute List";
        case 2u:  return "Unrecognized Well-known Attribute";
        case 3u:  return "Missing Well-known Attribute";
        case 4u:  return "Attribute Flags Error";
        case 5u:  return "Attribute Length Error";
        case 6u:  return "Invalid ORIGIN Attribute";
        case 7u:  return "Deprecated";
        case 8u:  return "Invalid NEXT_HOP Attribute";
        case 9u:  return "Optional Attribute Error";
        case 10u: return "Invalid Network Field";
        case 11u: return "Malformed AS_PATH";
        default:  return "Unspecific UPDATE Error";
        }
    case BGP_ERRCODE_CEASE:
        switch (subcode) {
        case 1u: return "Maximum Number of Prefixes Reached";
        case 2u: return "Administrative Shutdown";
        case 3u: return "Peer De-configured";
        case 4u: return "Administrative Reset";
        case 5u: return "Connection Rejected";
        case 6u: return "Other Configuration Change";
        case 7u: return "Connection Collision Resolution";
        case 8u: return "Out of Resources";
        default: return "Unspecific Cease";
        }
    case BGP_ERRCODE_HOLD_TIMER:
    case BGP_ERRCODE_FSM:
        return "Unspecific";
    default:
        return "Unknown Subcode";
    }
}

WASM_EXPORT LONG bgp_msg_type_name(DWORD msg_type, BYTE *out, DWORD out_cap) {
    return bgp_copy_cstr(bgp_msg_type_cstr(msg_type), out, out_cap);
}

WASM_EXPORT LONG bgp_cap_name(DWORD cap_code, BYTE *out, DWORD out_cap) {
    return bgp_copy_cstr(bgp_cap_cstr(cap_code), out, out_cap);
}

WASM_EXPORT LONG bgp_attr_type_name(DWORD type_code, BYTE *out, DWORD out_cap) {
    return bgp_copy_cstr(bgp_attr_type_cstr(type_code), out, out_cap);
}

WASM_EXPORT LONG bgp_origin_name(DWORD origin, BYTE *out, DWORD out_cap) {
    return bgp_copy_cstr(bgp_origin_cstr(origin), out, out_cap);
}

WASM_EXPORT LONG bgp_error_code_name(DWORD error_code, BYTE *out, DWORD out_cap) {
    return bgp_copy_cstr(bgp_error_code_cstr(error_code), out, out_cap);
}

WASM_EXPORT LONG bgp_error_subcode_name(DWORD error_code, DWORD subcode, BYTE *out, DWORD out_cap) {
    return bgp_copy_cstr(bgp_error_subcode_cstr(error_code, subcode), out, out_cap);
}

/* ---- 19-byte Message Header (RFC 4271 Section 4.1) ---- */

WASM_EXPORT LONG bgp_write_marker(BYTE *out, DWORD out_cap) {
    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (out_cap < BGP_MARKER_LEN) {
        return BGP_ERR_BUFFER_SMALL;
    }
    bgp_memset(out, 0xFFu, BGP_MARKER_LEN);
    return (LONG)BGP_MARKER_LEN;
}

WASM_EXPORT LONG bgp_check_marker(const BYTE *buf, DWORD buf_len) {
    DWORD i;
    if (buf == NULL) {
        return BGP_ERR_INVALID;
    }
    if (buf_len < BGP_MARKER_LEN) {
        return BGP_ERR_TRUNCATED;
    }
    for (i = 0u; i < BGP_MARKER_LEN; i++) {
        if (buf[i] != 0xFFu) {
            return BGP_ERR_BAD_MARKER;
        }
    }
    return BGP_OK;
}

WASM_EXPORT LONG bgp_header_encode(BYTE *out, DWORD out_cap, DWORD msg_type, DWORD total_len) {
    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (out_cap < BGP_HEADER_LEN) {
        return BGP_ERR_BUFFER_SMALL;
    }
    if (total_len < BGP_MIN_MSG_LEN || total_len > BGP_MAX_MSG_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    if (msg_type < BGP_MSG_OPEN || msg_type > BGP_MSG_KEEPALIVE) {
        return BGP_ERR_BAD_TYPE;
    }
    bgp_memset(out, 0xFFu, BGP_MARKER_LEN);
    bgp_write_u16_be(out + 16u, total_len);
    out[18] = (BYTE)msg_type;
    return (LONG)BGP_HEADER_LEN;
}

WASM_EXPORT LONG bgp_header_decode(const BYTE *buf, DWORD buf_len, DWORD *out_type, DWORD *out_len) {
    LONG rc;
    DWORD msg_len;
    DWORD msg_type;
    if (buf == NULL || out_type == NULL || out_len == NULL) {
        return BGP_ERR_INVALID;
    }
    if (buf_len < BGP_HEADER_LEN) {
        return BGP_ERR_TRUNCATED;
    }
    rc = bgp_check_marker(buf, buf_len);
    if (rc != BGP_OK) {
        return rc;
    }
    msg_len = (DWORD)bgp_read_u16_be(buf + 16u);
    if (msg_len < BGP_MIN_MSG_LEN || msg_len > BGP_MAX_MSG_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    msg_type = (DWORD)buf[18];
    if (msg_type < BGP_MSG_OPEN || msg_type > BGP_MSG_KEEPALIVE) {
        return BGP_ERR_BAD_TYPE;
    }
    *out_type = msg_type;
    *out_len = msg_len;
    return (LONG)BGP_HEADER_LEN;
}

WASM_EXPORT LONG bgp_header_validate(const BYTE *buf, DWORD buf_len) {
    DWORD msg_type = 0u;
    DWORD msg_len = 0u;
    LONG rc;

    rc = bgp_header_decode(buf, buf_len, &msg_type, &msg_len);
    if (rc < 0) {
        return rc;
    }
    switch (msg_type) {
    case BGP_MSG_OPEN:
        if (msg_len < BGP_OPEN_MIN_LEN) {
            return BGP_ERR_BAD_LENGTH;
        }
        break;
    case BGP_MSG_UPDATE:
        if (msg_len < BGP_UPDATE_MIN_LEN) {
            return BGP_ERR_BAD_LENGTH;
        }
        break;
    case BGP_MSG_NOTIFICATION:
        if (msg_len < BGP_NOTIF_MIN_LEN) {
            return BGP_ERR_BAD_LENGTH;
        }
        break;
    case BGP_MSG_KEEPALIVE:
        if (msg_len != BGP_KEEPALIVE_LEN) {
            return BGP_ERR_BAD_LENGTH;
        }
        break;
    default:
        return BGP_ERR_BAD_TYPE;
    }
    if (buf_len < msg_len) {
        return BGP_ERR_TRUNCATED;
    }
    return (LONG)msg_len;
}

/* ---- KEEPALIVE Message (RFC 4271 Section 4.5) ---- */

WASM_EXPORT LONG bgp_keepalive_encode(BYTE *out, DWORD out_cap) {
    return bgp_header_encode(out, out_cap, BGP_MSG_KEEPALIVE, BGP_KEEPALIVE_LEN);
}

WASM_EXPORT LONG bgp_keepalive_decode(const BYTE *buf, DWORD buf_len) {
    DWORD msg_type = 0u;
    DWORD msg_len = 0u;
    LONG rc;
    rc = bgp_header_decode(buf, buf_len, &msg_type, &msg_len);
    if (rc < 0) {
        return rc;
    }
    if (msg_type != BGP_MSG_KEEPALIVE) {
        return BGP_ERR_BAD_TYPE;
    }
    if (msg_len != BGP_KEEPALIVE_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    return BGP_OK;
}

/* ---- Optional Parameters & Capabilities TLV (RFC 5492, RFC 4760, RFC 6793) ---- */

WASM_EXPORT LONG bgp_opt_param_encode(BYTE *out, DWORD out_cap, DWORD param_type, const BYTE *val, DWORD val_len) {
    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (val_len > 255u) {
        return BGP_ERR_BAD_PARAM;
    }
    if (val_len > 0u && val == NULL) {
        return BGP_ERR_INVALID;
    }
    if (out_cap < 2u + val_len) {
        return BGP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)(param_type & 0xFFu);
    out[1] = (BYTE)val_len;
    if (val_len > 0u) {
        bgp_memcpy(out + 2u, val, val_len);
    }
    return (LONG)(2u + val_len);
}

WASM_EXPORT LONG bgp_opt_param_next(
    const BYTE *opt_buf,
    DWORD opt_len,
    DWORD *io_off,
    DWORD *out_type,
    DWORD *out_val_off,
    DWORD *out_val_len
) {
    DWORD off;
    DWORD ptype;
    DWORD plen;
    if (opt_buf == NULL || io_off == NULL || out_type == NULL ||
        out_val_off == NULL || out_val_len == NULL) {
        return BGP_ERR_INVALID;
    }
    off = *io_off;
    if (off == opt_len) {
        return BGP_DONE;
    }
    if (off > opt_len || opt_len - off < 2u) {
        return BGP_ERR_TRUNCATED;
    }
    ptype = (DWORD)opt_buf[off];
    plen = (DWORD)opt_buf[off + 1u];
    if (opt_len - (off + 2u) < plen) {
        return BGP_ERR_BAD_PARAM;
    }
    *out_type = ptype;
    *out_val_off = off + 2u;
    *out_val_len = plen;
    *io_off = off + 2u + plen;
    return BGP_MORE;
}

WASM_EXPORT LONG bgp_cap_encode(BYTE *out, DWORD out_cap, DWORD cap_code, const BYTE *cap_val, DWORD cap_len) {
    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (cap_len > 253u) {
        return BGP_ERR_BAD_CAP;
    }
    if (cap_len > 0u && cap_val == NULL) {
        return BGP_ERR_INVALID;
    }
    if (out_cap < 2u + cap_len) {
        return BGP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)(cap_code & 0xFFu);
    out[1] = (BYTE)cap_len;
    if (cap_len > 0u) {
        bgp_memcpy(out + 2u, cap_val, cap_len);
    }
    return (LONG)(2u + cap_len);
}

WASM_EXPORT LONG bgp_cap_encode_as4(BYTE *out, DWORD out_cap, DWORD asn32) {
    BYTE val[4];
    bgp_write_u32_be(val, asn32);
    return bgp_cap_encode(out, out_cap, BGP_CAP_FOUR_OCTET_AS, val, 4u);
}

WASM_EXPORT LONG bgp_cap_encode_mp(BYTE *out, DWORD out_cap, DWORD afi, DWORD safi) {
    BYTE val[4];
    bgp_write_u16_be(val, afi);
    val[2] = 0u;
    val[3] = (BYTE)(safi & 0xFFu);
    return bgp_cap_encode(out, out_cap, BGP_CAP_MP_EXTENSIONS, val, 4u);
}

WASM_EXPORT LONG bgp_cap_encode_route_refresh(BYTE *out, DWORD out_cap) {
    return bgp_cap_encode(out, out_cap, BGP_CAP_ROUTE_REFRESH, NULL, 0u);
}

WASM_EXPORT LONG bgp_cap_next(
    const BYTE *cap_buf,
    DWORD cap_len,
    DWORD *io_off,
    DWORD *out_code,
    DWORD *out_val_off,
    DWORD *out_val_len
) {
    DWORD off;
    DWORD code;
    DWORD len;
    if (cap_buf == NULL || io_off == NULL || out_code == NULL ||
        out_val_off == NULL || out_val_len == NULL) {
        return BGP_ERR_INVALID;
    }
    off = *io_off;
    if (off == cap_len) {
        return BGP_DONE;
    }
    if (off > cap_len || cap_len - off < 2u) {
        return BGP_ERR_TRUNCATED;
    }
    code = (DWORD)cap_buf[off];
    len = (DWORD)cap_buf[off + 1u];
    if (cap_len - (off + 2u) < len) {
        return BGP_ERR_BAD_CAP;
    }
    *out_code = code;
    *out_val_off = off + 2u;
    *out_val_len = len;
    *io_off = off + 2u + len;
    return BGP_MORE;
}

WASM_EXPORT LONG bgp_cap_decode_as4(const BYTE *val, DWORD val_len, DWORD *out_asn32) {
    if (val == NULL || out_asn32 == NULL) {
        return BGP_ERR_INVALID;
    }
    if (val_len != 4u) {
        return BGP_ERR_BAD_CAP;
    }
    *out_asn32 = bgp_read_u32_be(val);
    return BGP_OK;
}

WASM_EXPORT LONG bgp_cap_decode_mp(const BYTE *val, DWORD val_len, DWORD *out_afi, DWORD *out_safi) {
    if (val == NULL || out_afi == NULL || out_safi == NULL) {
        return BGP_ERR_INVALID;
    }
    if (val_len != 4u) {
        return BGP_ERR_BAD_CAP;
    }
    *out_afi = (DWORD)bgp_read_u16_be(val);
    *out_safi = (DWORD)val[3];
    return BGP_OK;
}

/* ---- OPEN Message (RFC 4271 Section 4.2) ---- */

WASM_EXPORT LONG bgp_open_encode(
    BYTE *out,
    DWORD out_cap,
    DWORD my_as,
    DWORD hold_time,
    DWORD bgp_id_be,
    const BYTE *opt_params,
    DWORD opt_params_len
) {
    DWORD total_len;
    LONG rc;
    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (my_as > 0xFFFFu) {
        return BGP_ERR_BAD_PARAM;
    }
    if (hold_time > 0xFFFFu || hold_time == 1u || hold_time == 2u) {
        return BGP_ERR_BAD_HOLD_TIME;
    }
    if (opt_params_len > 255u) {
        return BGP_ERR_BAD_PARAM;
    }
    if (opt_params_len > 0u && opt_params == NULL) {
        return BGP_ERR_INVALID;
    }
    total_len = BGP_OPEN_MIN_LEN + opt_params_len;
    if (out_cap < total_len) {
        return BGP_ERR_BUFFER_SMALL;
    }
    rc = bgp_header_encode(out, out_cap, BGP_MSG_OPEN, total_len);
    if (rc < 0) {
        return rc;
    }
    out[19] = (BYTE)BGP_VERSION;
    bgp_write_u16_be(out + 20u, my_as);
    bgp_write_u16_be(out + 22u, hold_time);
    bgp_write_u32_be(out + 24u, bgp_id_be);
    out[28] = (BYTE)opt_params_len;
    if (opt_params_len > 0u) {
        bgp_memcpy(out + 29u, opt_params, opt_params_len);
    }
    return (LONG)total_len;
}

WASM_EXPORT LONG bgp_open_encode_ex(
    BYTE *out,
    DWORD out_cap,
    DWORD asn32,
    DWORD hold_time,
    DWORD bgp_id_be,
    DWORD include_as4_cap,
    DWORD include_mp_ipv4_cap
) {
    BYTE caps[16];
    BYTE opt[20];
    DWORD caps_len = 0u;
    DWORD opt_len = 0u;
    DWORD my_as16;
    LONG rc;

    if (include_mp_ipv4_cap != 0u) {
        rc = bgp_cap_encode_mp(caps + caps_len, (DWORD)sizeof(caps) - caps_len, BGP_AFI_IPV4, BGP_SAFI_UNICAST);
        if (rc < 0) {
            return rc;
        }
        caps_len += (DWORD)rc;
    }
    if (include_as4_cap != 0u || asn32 > 0xFFFFu) {
        rc = bgp_cap_encode_as4(caps + caps_len, (DWORD)sizeof(caps) - caps_len, asn32);
        if (rc < 0) {
            return rc;
        }
        caps_len += (DWORD)rc;
    }
    if (caps_len > 0u) {
        rc = bgp_opt_param_encode(opt, (DWORD)sizeof(opt), BGP_OPT_CAPABILITIES, caps, caps_len);
        if (rc < 0) {
            return rc;
        }
        opt_len = (DWORD)rc;
    }
    my_as16 = (asn32 > 0xFFFFu) ? BGP_AS_TRANS : asn32;
    return bgp_open_encode(out, out_cap, my_as16, hold_time, bgp_id_be, opt_len > 0u ? opt : NULL, opt_len);
}

WASM_EXPORT LONG bgp_open_decode(
    const BYTE *buf,
    DWORD buf_len,
    DWORD *out_version,
    DWORD *out_my_as,
    DWORD *out_hold_time,
    DWORD *out_bgp_id_be,
    DWORD *out_opt_off,
    DWORD *out_opt_len
) {
    DWORD msg_type = 0u;
    DWORD msg_len = 0u;
    DWORD version;
    DWORD hold_time;
    DWORD opt_len;
    LONG rc;

    if (buf == NULL || out_version == NULL || out_my_as == NULL ||
        out_hold_time == NULL || out_bgp_id_be == NULL ||
        out_opt_off == NULL || out_opt_len == NULL) {
        return BGP_ERR_INVALID;
    }
    rc = bgp_header_decode(buf, buf_len, &msg_type, &msg_len);
    if (rc < 0) {
        return rc;
    }
    if (msg_type != BGP_MSG_OPEN) {
        return BGP_ERR_BAD_TYPE;
    }
    if (msg_len < BGP_OPEN_MIN_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    if (buf_len < msg_len) {
        return BGP_ERR_TRUNCATED;
    }
    version = (DWORD)buf[19];
    if (version != BGP_VERSION) {
        return BGP_ERR_BAD_VERSION;
    }
    hold_time = (DWORD)bgp_read_u16_be(buf + 22u);
    if (hold_time == 1u || hold_time == 2u) {
        return BGP_ERR_BAD_HOLD_TIME;
    }
    opt_len = (DWORD)buf[28];
    if (BGP_OPEN_MIN_LEN + opt_len != msg_len) {
        return BGP_ERR_BAD_LENGTH;
    }
    *out_version = version;
    *out_my_as = (DWORD)bgp_read_u16_be(buf + 20u);
    *out_hold_time = hold_time;
    *out_bgp_id_be = bgp_read_u32_be(buf + 24u);
    *out_opt_off = 29u;
    *out_opt_len = opt_len;
    return (LONG)msg_len;
}

WASM_EXPORT LONG bgp_open_find_as4(const BYTE *buf, DWORD buf_len, DWORD *out_asn32) {
    DWORD ver = 0u, my_as = 0u, hold = 0u, bgp_id = 0u;
    DWORD opt_off = 0u, opt_len = 0u;
    DWORD p_off = 0u, p_type = 0u, p_val_off = 0u, p_val_len = 0u;
    LONG rc;

    if (out_asn32 == NULL) {
        return BGP_ERR_INVALID;
    }
    rc = bgp_open_decode(buf, buf_len, &ver, &my_as, &hold, &bgp_id, &opt_off, &opt_len);
    if (rc < 0) {
        return rc;
    }
    while ((rc = bgp_opt_param_next(buf + opt_off, opt_len, &p_off, &p_type, &p_val_off, &p_val_len)) == BGP_MORE) {
        if (p_type == BGP_OPT_CAPABILITIES) {
            DWORD c_off = 0u, c_code = 0u, c_val_off = 0u, c_val_len = 0u;
            const BYTE *cbuf = buf + opt_off + p_val_off;
            while ((rc = bgp_cap_next(cbuf, p_val_len, &c_off, &c_code, &c_val_off, &c_val_len)) == BGP_MORE) {
                if (c_code == BGP_CAP_FOUR_OCTET_AS) {
                    return bgp_cap_decode_as4(cbuf + c_val_off, c_val_len, out_asn32);
                }
            }
            if (rc < 0) {
                return rc;
            }
        }
    }
    if (rc < 0) {
        return rc;
    }
    *out_asn32 = my_as;
    return BGP_OK;
}

WASM_EXPORT LONG bgp_open_has_mp_cap(const BYTE *buf, DWORD buf_len, DWORD afi, DWORD safi) {
    DWORD ver = 0u, my_as = 0u, hold = 0u, bgp_id = 0u;
    DWORD opt_off = 0u, opt_len = 0u;
    DWORD p_off = 0u, p_type = 0u, p_val_off = 0u, p_val_len = 0u;
    LONG rc;

    rc = bgp_open_decode(buf, buf_len, &ver, &my_as, &hold, &bgp_id, &opt_off, &opt_len);
    if (rc < 0) {
        return rc;
    }
    while ((rc = bgp_opt_param_next(buf + opt_off, opt_len, &p_off, &p_type, &p_val_off, &p_val_len)) == BGP_MORE) {
        if (p_type == BGP_OPT_CAPABILITIES) {
            DWORD c_off = 0u, c_code = 0u, c_val_off = 0u, c_val_len = 0u;
            const BYTE *cbuf = buf + opt_off + p_val_off;
            while ((rc = bgp_cap_next(cbuf, p_val_len, &c_off, &c_code, &c_val_off, &c_val_len)) == BGP_MORE) {
                if (c_code == BGP_CAP_MP_EXTENSIONS) {
                    DWORD cap_afi = 0u, cap_safi = 0u;
                    LONG drc = bgp_cap_decode_mp(cbuf + c_val_off, c_val_len, &cap_afi, &cap_safi);
                    if (drc < 0) {
                        return drc;
                    }
                    if (cap_afi == afi && cap_safi == safi) {
                        return 1;
                    }
                }
            }
            if (rc < 0) {
                return rc;
            }
        }
    }
    if (rc < 0) {
        return rc;
    }
    return 0;
}

/* ---- NLRI & Withdrawn Route IPv4 Prefixes (RFC 4271 Section 4.3) ---- */

WASM_EXPORT LONG bgp_prefix_byte_len(DWORD prefix_len) {
    if (prefix_len > 32u) {
        return BGP_ERR_BAD_PREFIX;
    }
    return (LONG)((prefix_len + 7u) / 8u);
}

WASM_EXPORT LONG bgp_prefix_encode(BYTE *out, DWORD out_cap, DWORD ip_be, DWORD prefix_len) {
    DWORD nbytes;
    DWORD masked;
    BYTE octets[4];
    DWORD i;

    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (prefix_len > 32u) {
        return BGP_ERR_BAD_PREFIX;
    }
    nbytes = (prefix_len + 7u) / 8u;
    if (out_cap < 1u + nbytes) {
        return BGP_ERR_BUFFER_SMALL;
    }
    masked = ip_be & bgp_prefix_mask_be(prefix_len);
    bgp_write_u32_be(octets, masked);
    out[0] = (BYTE)prefix_len;
    for (i = 0u; i < nbytes; i++) {
        out[1u + i] = octets[i];
    }
    return (LONG)(1u + nbytes);
}

WASM_EXPORT LONG bgp_prefix_decode(
    const BYTE *buf,
    DWORD buf_len,
    DWORD *io_off,
    DWORD *out_ip_be,
    DWORD *out_prefix_len
) {
    DWORD off;
    DWORD plen;
    DWORD nbytes;
    BYTE octets[4];
    DWORD i;

    if (buf == NULL || io_off == NULL || out_ip_be == NULL || out_prefix_len == NULL) {
        return BGP_ERR_INVALID;
    }
    off = *io_off;
    if (off == buf_len) {
        return BGP_DONE;
    }
    if (off > buf_len) {
        return BGP_ERR_TRUNCATED;
    }
    plen = (DWORD)buf[off];
    if (plen > 32u) {
        return BGP_ERR_BAD_PREFIX;
    }
    nbytes = (plen + 7u) / 8u;
    if (buf_len - (off + 1u) < nbytes) {
        return BGP_ERR_TRUNCATED;
    }
    octets[0] = 0u;
    octets[1] = 0u;
    octets[2] = 0u;
    octets[3] = 0u;
    for (i = 0u; i < nbytes; i++) {
        octets[i] = buf[off + 1u + i];
    }
    *out_ip_be = bgp_read_u32_be(octets) & bgp_prefix_mask_be(plen);
    *out_prefix_len = plen;
    *io_off = off + 1u + nbytes;
    return BGP_MORE;
}

WASM_EXPORT LONG bgp_prefix_list_validate(const BYTE *buf, DWORD buf_len) {
    DWORD off = 0u;
    DWORD ip = 0u;
    DWORD plen = 0u;
    DWORD count = 0u;
    LONG rc;

    if (buf_len == 0u) {
        return 0;
    }
    if (buf == NULL) {
        return BGP_ERR_INVALID;
    }
    while ((rc = bgp_prefix_decode(buf, buf_len, &off, &ip, &plen)) == BGP_MORE) {
        count++;
    }
    if (rc < 0) {
        return rc;
    }
    return (LONG)count;
}

static INTERNAL DWORD bgp_append_dec(BYTE *out, DWORD out_cap, DWORD pos, DWORD val) {
    BYTE tmp[12];
    DWORD len = 0u;
    DWORD i;
    if (val == 0u) {
        if (pos < out_cap) {
            out[pos] = (BYTE)'0';
        }
        return pos + 1u;
    }
    while (val > 0u) {
        tmp[len++] = (BYTE)('0' + (val % 10u));
        val /= 10u;
    }
    for (i = 0u; i < len; i++) {
        if (pos + i < out_cap) {
            out[pos + i] = tmp[len - 1u - i];
        }
    }
    return pos + len;
}

WASM_EXPORT LONG bgp_prefix_format(DWORD ip_be, DWORD prefix_len, BYTE *out, DWORD out_cap) {
    DWORD pos = 0u;
    if (out == NULL || out_cap == 0u) {
        return BGP_ERR_INVALID;
    }
    if (prefix_len > 32u) {
        return BGP_ERR_BAD_PREFIX;
    }
    pos = bgp_append_dec(out, out_cap, pos, (ip_be >> 24) & 0xFFu);
    if (pos < out_cap) out[pos] = (BYTE)'.';
    pos++;
    pos = bgp_append_dec(out, out_cap, pos, (ip_be >> 16) & 0xFFu);
    if (pos < out_cap) out[pos] = (BYTE)'.';
    pos++;
    pos = bgp_append_dec(out, out_cap, pos, (ip_be >> 8) & 0xFFu);
    if (pos < out_cap) out[pos] = (BYTE)'.';
    pos++;
    pos = bgp_append_dec(out, out_cap, pos, ip_be & 0xFFu);
    if (pos < out_cap) out[pos] = (BYTE)'/';
    pos++;
    pos = bgp_append_dec(out, out_cap, pos, prefix_len);
    if (pos >= out_cap) {
        return BGP_ERR_BUFFER_SMALL;
    }
    out[pos] = 0u;
    return (LONG)pos;
}

/* ---- Path Attributes (RFC 4271 Section 4.3 & Section 5, RFC 1997) ---- */

WASM_EXPORT LONG bgp_attr_encode_raw(
    BYTE *out,
    DWORD out_cap,
    DWORD flags,
    DWORD type_code,
    const BYTE *val,
    DWORD val_len
) {
    DWORD use_ext;
    DWORD hdr_len;
    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (val_len > 0xFFFFu) {
        return BGP_ERR_BAD_ATTR;
    }
    if (val_len > 0u && val == NULL) {
        return BGP_ERR_INVALID;
    }
    use_ext = (val_len > 255u) || ((flags & BGP_ATTR_FLAG_EXTLEN) != 0u);
    hdr_len = use_ext ? 4u : 3u;
    if (out_cap < hdr_len + val_len) {
        return BGP_ERR_BUFFER_SMALL;
    }
    if (use_ext) {
        out[0] = (BYTE)((flags | BGP_ATTR_FLAG_EXTLEN) & 0xFFu);
        out[1] = (BYTE)(type_code & 0xFFu);
        bgp_write_u16_be(out + 2u, val_len);
    } else {
        out[0] = (BYTE)((flags & ~BGP_ATTR_FLAG_EXTLEN) & 0xFFu);
        out[1] = (BYTE)(type_code & 0xFFu);
        out[2] = (BYTE)val_len;
    }
    if (val_len > 0u) {
        bgp_memcpy(out + hdr_len, val, val_len);
    }
    return (LONG)(hdr_len + val_len);
}

WASM_EXPORT LONG bgp_attr_encode_origin(BYTE *out, DWORD out_cap, DWORD origin) {
    BYTE val[1];
    if (origin > BGP_ORIGIN_INCOMPLETE) {
        return BGP_ERR_BAD_ATTR;
    }
    val[0] = (BYTE)origin;
    return bgp_attr_encode_raw(out, out_cap, BGP_ATTR_FLAG_TRANSITIVE, BGP_ATTR_ORIGIN, val, 1u);
}

WASM_EXPORT LONG bgp_attr_encode_as_path_seg(
    BYTE *out,
    DWORD out_cap,
    DWORD seg_type,
    const DWORD *asns,
    DWORD asn_count,
    DWORD use_as4
) {
    DWORD elem_size = (use_as4 != 0u) ? 4u : 2u;
    DWORD val_len;
    DWORD use_ext;
    DWORD hdr_len;
    DWORD i;
    BYTE *dst;

    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (seg_type < BGP_AS_SET || seg_type > BGP_AS_CONFED_SET) {
        return BGP_ERR_BAD_ATTR;
    }
    if (asn_count > 255u) {
        return BGP_ERR_BAD_ATTR;
    }
    if (asn_count > 0u && asns == NULL) {
        return BGP_ERR_INVALID;
    }
    val_len = 2u + asn_count * elem_size;
    use_ext = (val_len > 255u);
    hdr_len = use_ext ? 4u : 3u;
    if (out_cap < hdr_len + val_len) {
        return BGP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)(BGP_ATTR_FLAG_TRANSITIVE | (use_ext ? BGP_ATTR_FLAG_EXTLEN : 0u));
    out[1] = (BYTE)BGP_ATTR_AS_PATH;
    if (use_ext) {
        bgp_write_u16_be(out + 2u, val_len);
    } else {
        out[2] = (BYTE)val_len;
    }
    dst = out + hdr_len;
    dst[0] = (BYTE)seg_type;
    dst[1] = (BYTE)asn_count;
    dst += 2u;
    for (i = 0u; i < asn_count; i++) {
        if (use_as4 != 0u) {
            bgp_write_u32_be(dst, asns[i]);
            dst += 4u;
        } else {
            bgp_write_u16_be(dst, (asns[i] > 0xFFFFu) ? BGP_AS_TRANS : asns[i]);
            dst += 2u;
        }
    }
    return (LONG)(hdr_len + val_len);
}

WASM_EXPORT LONG bgp_attr_encode_as_path_seq(
    BYTE *out,
    DWORD out_cap,
    const DWORD *asns,
    DWORD asn_count,
    DWORD use_as4
) {
    return bgp_attr_encode_as_path_seg(out, out_cap, BGP_AS_SEQUENCE, asns, asn_count, use_as4);
}

WASM_EXPORT LONG bgp_attr_encode_next_hop(BYTE *out, DWORD out_cap, DWORD ip_be) {
    BYTE val[4];
    bgp_write_u32_be(val, ip_be);
    return bgp_attr_encode_raw(out, out_cap, BGP_ATTR_FLAG_TRANSITIVE, BGP_ATTR_NEXT_HOP, val, 4u);
}

WASM_EXPORT LONG bgp_attr_encode_med(BYTE *out, DWORD out_cap, DWORD med) {
    BYTE val[4];
    bgp_write_u32_be(val, med);
    return bgp_attr_encode_raw(out, out_cap, BGP_ATTR_FLAG_OPTIONAL, BGP_ATTR_MULTI_EXIT_DISC, val, 4u);
}

WASM_EXPORT LONG bgp_attr_encode_local_pref(BYTE *out, DWORD out_cap, DWORD local_pref) {
    BYTE val[4];
    bgp_write_u32_be(val, local_pref);
    return bgp_attr_encode_raw(out, out_cap, BGP_ATTR_FLAG_TRANSITIVE, BGP_ATTR_LOCAL_PREF, val, 4u);
}

WASM_EXPORT LONG bgp_attr_encode_atomic_aggregate(BYTE *out, DWORD out_cap) {
    return bgp_attr_encode_raw(out, out_cap, BGP_ATTR_FLAG_TRANSITIVE, BGP_ATTR_ATOMIC_AGGREGATE, NULL, 0u);
}

WASM_EXPORT LONG bgp_attr_encode_aggregator(
    BYTE *out,
    DWORD out_cap,
    DWORD asn,
    DWORD router_id_be,
    DWORD use_as4
) {
    BYTE val[8];
    DWORD flags = BGP_ATTR_FLAG_OPTIONAL | BGP_ATTR_FLAG_TRANSITIVE;
    if (use_as4 != 0u) {
        bgp_write_u32_be(val, asn);
        bgp_write_u32_be(val + 4u, router_id_be);
        return bgp_attr_encode_raw(out, out_cap, flags, BGP_ATTR_AGGREGATOR, val, 8u);
    } else {
        bgp_write_u16_be(val, (asn > 0xFFFFu) ? BGP_AS_TRANS : asn);
        bgp_write_u32_be(val + 2u, router_id_be);
        return bgp_attr_encode_raw(out, out_cap, flags, BGP_ATTR_AGGREGATOR, val, 6u);
    }
}

WASM_EXPORT LONG bgp_attr_encode_communities(
    BYTE *out,
    DWORD out_cap,
    const DWORD *comms,
    DWORD count
) {
    DWORD val_len;
    DWORD use_ext;
    DWORD hdr_len;
    DWORD i;
    BYTE *dst;
    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (count > 0u && comms == NULL) {
        return BGP_ERR_INVALID;
    }
    if (count > 1000u) {
        return BGP_ERR_BAD_ATTR;
    }
    val_len = count * 4u;
    use_ext = (val_len > 255u);
    hdr_len = use_ext ? 4u : 3u;
    if (out_cap < hdr_len + val_len) {
        return BGP_ERR_BUFFER_SMALL;
    }
    out[0] = (BYTE)(BGP_ATTR_FLAG_OPTIONAL | BGP_ATTR_FLAG_TRANSITIVE |
                    (use_ext ? BGP_ATTR_FLAG_EXTLEN : 0u));
    out[1] = (BYTE)BGP_ATTR_COMMUNITIES;
    if (use_ext) {
        bgp_write_u16_be(out + 2u, val_len);
    } else {
        out[2] = (BYTE)val_len;
    }
    dst = out + hdr_len;
    for (i = 0u; i < count; i++) {
        bgp_write_u32_be(dst, comms[i]);
        dst += 4u;
    }
    return (LONG)(hdr_len + val_len);
}

WASM_EXPORT LONG bgp_attr_next(
    const BYTE *buf,
    DWORD buf_len,
    DWORD *io_off,
    DWORD *out_flags,
    DWORD *out_type,
    DWORD *out_val_off,
    DWORD *out_val_len
) {
    DWORD off;
    DWORD flags;
    DWORD type_code;
    DWORD hdr_len;
    DWORD val_len;

    if (buf == NULL || io_off == NULL || out_flags == NULL ||
        out_type == NULL || out_val_off == NULL || out_val_len == NULL) {
        return BGP_ERR_INVALID;
    }
    off = *io_off;
    if (off == buf_len) {
        return BGP_DONE;
    }
    if (off > buf_len || buf_len - off < 3u) {
        return BGP_ERR_TRUNCATED;
    }
    flags = (DWORD)buf[off];
    type_code = (DWORD)buf[off + 1u];
    if ((flags & BGP_ATTR_FLAG_EXTLEN) != 0u) {
        if (buf_len - off < 4u) {
            return BGP_ERR_TRUNCATED;
        }
        val_len = (DWORD)bgp_read_u16_be(buf + off + 2u);
        hdr_len = 4u;
    } else {
        val_len = (DWORD)buf[off + 2u];
        hdr_len = 3u;
    }
    if (buf_len - (off + hdr_len) < val_len) {
        return BGP_ERR_TRUNCATED;
    }
    *out_flags = flags;
    *out_type = type_code;
    *out_val_off = off + hdr_len;
    *out_val_len = val_len;
    *io_off = off + hdr_len + val_len;
    return BGP_MORE;
}

WASM_EXPORT LONG bgp_attr_decode_origin(const BYTE *val, DWORD val_len, DWORD *out_origin) {
    if (val == NULL || out_origin == NULL) {
        return BGP_ERR_INVALID;
    }
    if (val_len != 1u || val[0] > BGP_ORIGIN_INCOMPLETE) {
        return BGP_ERR_BAD_ATTR;
    }
    *out_origin = (DWORD)val[0];
    return BGP_OK;
}

WASM_EXPORT LONG bgp_attr_decode_as_path_next_seg(
    const BYTE *val,
    DWORD val_len,
    DWORD *io_off,
    DWORD *out_seg_type,
    DWORD *out_asn_count,
    DWORD *out_asn_off,
    DWORD use_as4
) {
    DWORD off;
    DWORD seg_type;
    DWORD asn_count;
    DWORD elem_size = (use_as4 != 0u) ? 4u : 2u;
    DWORD bytes_needed;

    if (val == NULL || io_off == NULL || out_seg_type == NULL ||
        out_asn_count == NULL || out_asn_off == NULL) {
        return BGP_ERR_INVALID;
    }
    off = *io_off;
    if (off == val_len) {
        return BGP_DONE;
    }
    if (off > val_len || val_len - off < 2u) {
        return BGP_ERR_TRUNCATED;
    }
    seg_type = (DWORD)val[off];
    if (seg_type < BGP_AS_SET || seg_type > BGP_AS_CONFED_SET) {
        return BGP_ERR_BAD_ATTR;
    }
    asn_count = (DWORD)val[off + 1u];
    bytes_needed = asn_count * elem_size;
    if (val_len - (off + 2u) < bytes_needed) {
        return BGP_ERR_TRUNCATED;
    }
    *out_seg_type = seg_type;
    *out_asn_count = asn_count;
    *out_asn_off = off + 2u;
    *io_off = off + 2u + bytes_needed;
    return BGP_MORE;
}

WASM_EXPORT LONG bgp_attr_decode_as_path_asn(
    const BYTE *val,
    DWORD val_len,
    DWORD asn_off,
    DWORD index,
    DWORD use_as4,
    DWORD *out_asn
) {
    DWORD elem_size = (use_as4 != 0u) ? 4u : 2u;
    DWORD pos;
    if (val == NULL || out_asn == NULL) {
        return BGP_ERR_INVALID;
    }
    if (index > 255u) {
        return BGP_ERR_BAD_ATTR;
    }
    pos = asn_off + index * elem_size;
    if (pos > val_len || val_len - pos < elem_size) {
        return BGP_ERR_TRUNCATED;
    }
    *out_asn = (use_as4 != 0u) ? bgp_read_u32_be(val + pos) : (DWORD)bgp_read_u16_be(val + pos);
    return BGP_OK;
}

WASM_EXPORT LONG bgp_attr_decode_next_hop(const BYTE *val, DWORD val_len, DWORD *out_ip_be) {
    if (val == NULL || out_ip_be == NULL) {
        return BGP_ERR_INVALID;
    }
    if (val_len != 4u) {
        return BGP_ERR_BAD_ATTR;
    }
    *out_ip_be = bgp_read_u32_be(val);
    return BGP_OK;
}

WASM_EXPORT LONG bgp_attr_decode_med(const BYTE *val, DWORD val_len, DWORD *out_med) {
    if (val == NULL || out_med == NULL) {
        return BGP_ERR_INVALID;
    }
    if (val_len != 4u) {
        return BGP_ERR_BAD_ATTR;
    }
    *out_med = bgp_read_u32_be(val);
    return BGP_OK;
}

WASM_EXPORT LONG bgp_attr_decode_local_pref(const BYTE *val, DWORD val_len, DWORD *out_local_pref) {
    if (val == NULL || out_local_pref == NULL) {
        return BGP_ERR_INVALID;
    }
    if (val_len != 4u) {
        return BGP_ERR_BAD_ATTR;
    }
    *out_local_pref = bgp_read_u32_be(val);
    return BGP_OK;
}

WASM_EXPORT LONG bgp_attr_decode_aggregator(
    const BYTE *val,
    DWORD val_len,
    DWORD *out_asn,
    DWORD *out_router_id_be,
    DWORD use_as4
) {
    if (val == NULL || out_asn == NULL || out_router_id_be == NULL) {
        return BGP_ERR_INVALID;
    }
    if (use_as4 != 0u) {
        if (val_len != 8u) {
            return BGP_ERR_BAD_ATTR;
        }
        *out_asn = bgp_read_u32_be(val);
        *out_router_id_be = bgp_read_u32_be(val + 4u);
    } else {
        if (val_len != 6u) {
            return BGP_ERR_BAD_ATTR;
        }
        *out_asn = (DWORD)bgp_read_u16_be(val);
        *out_router_id_be = bgp_read_u32_be(val + 2u);
    }
    return BGP_OK;
}

WASM_EXPORT LONG bgp_attr_decode_communities(
    const BYTE *val,
    DWORD val_len,
    DWORD *out_comms,
    DWORD max_count,
    DWORD *out_count
) {
    DWORD count;
    DWORD i;
    if (val == NULL || out_count == NULL) {
        return BGP_ERR_INVALID;
    }
    if ((val_len % 4u) != 0u) {
        return BGP_ERR_BAD_ATTR;
    }
    count = val_len / 4u;
    if (count > 0u && out_comms == NULL) {
        return BGP_ERR_INVALID;
    }
    if (count > max_count) {
        return BGP_ERR_BUFFER_SMALL;
    }
    for (i = 0u; i < count; i++) {
        out_comms[i] = bgp_read_u32_be(val + i * 4u);
    }
    *out_count = count;
    return BGP_OK;
}

/* ---- UPDATE Message (RFC 4271 Section 4.3) ---- */

WASM_EXPORT LONG bgp_update_encode(
    BYTE *out,
    DWORD out_cap,
    const BYTE *withdrawn,
    DWORD withdrawn_len,
    const BYTE *path_attrs,
    DWORD path_attrs_len,
    const BYTE *nlri,
    DWORD nlri_len
) {
    DWORD total_len;
    DWORD pos;
    LONG rc;

    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (withdrawn_len > 0u && withdrawn == NULL) {
        return BGP_ERR_INVALID;
    }
    if (path_attrs_len > 0u && path_attrs == NULL) {
        return BGP_ERR_INVALID;
    }
    if (nlri_len > 0u && nlri == NULL) {
        return BGP_ERR_INVALID;
    }
    if (withdrawn_len > BGP_MAX_MSG_LEN || path_attrs_len > BGP_MAX_MSG_LEN || nlri_len > BGP_MAX_MSG_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    total_len = BGP_UPDATE_MIN_LEN + withdrawn_len + path_attrs_len + nlri_len;
    if (total_len > BGP_MAX_MSG_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    if (out_cap < total_len) {
        return BGP_ERR_BUFFER_SMALL;
    }
    rc = bgp_header_encode(out, out_cap, BGP_MSG_UPDATE, total_len);
    if (rc < 0) {
        return rc;
    }
    pos = BGP_HEADER_LEN;
    bgp_write_u16_be(out + pos, withdrawn_len);
    pos += 2u;
    if (withdrawn_len > 0u) {
        bgp_memcpy(out + pos, withdrawn, withdrawn_len);
        pos += withdrawn_len;
    }
    bgp_write_u16_be(out + pos, path_attrs_len);
    pos += 2u;
    if (path_attrs_len > 0u) {
        bgp_memcpy(out + pos, path_attrs, path_attrs_len);
        pos += path_attrs_len;
    }
    if (nlri_len > 0u) {
        bgp_memcpy(out + pos, nlri, nlri_len);
    }
    return (LONG)total_len;
}

WASM_EXPORT LONG bgp_update_decode(
    const BYTE *buf,
    DWORD buf_len,
    DWORD *out_wd_off,
    DWORD *out_wd_len,
    DWORD *out_pa_off,
    DWORD *out_pa_len,
    DWORD *out_nlri_off,
    DWORD *out_nlri_len
) {
    DWORD msg_type = 0u;
    DWORD msg_len = 0u;
    DWORD wd_len;
    DWORD pa_len_off;
    DWORD pa_len;
    DWORD nlri_off;
    LONG rc;

    if (buf == NULL || out_wd_off == NULL || out_wd_len == NULL ||
        out_pa_off == NULL || out_pa_len == NULL ||
        out_nlri_off == NULL || out_nlri_len == NULL) {
        return BGP_ERR_INVALID;
    }
    rc = bgp_header_decode(buf, buf_len, &msg_type, &msg_len);
    if (rc < 0) {
        return rc;
    }
    if (msg_type != BGP_MSG_UPDATE) {
        return BGP_ERR_BAD_TYPE;
    }
    if (msg_len < BGP_UPDATE_MIN_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    if (buf_len < msg_len) {
        return BGP_ERR_TRUNCATED;
    }
    wd_len = (DWORD)bgp_read_u16_be(buf + 19u);
    if (wd_len > msg_len - BGP_UPDATE_MIN_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    pa_len_off = 21u + wd_len;
    pa_len = (DWORD)bgp_read_u16_be(buf + pa_len_off);
    if (pa_len > msg_len - BGP_UPDATE_MIN_LEN - wd_len) {
        return BGP_ERR_BAD_LENGTH;
    }
    nlri_off = pa_len_off + 2u + pa_len;
    *out_wd_off = 21u;
    *out_wd_len = wd_len;
    *out_pa_off = pa_len_off + 2u;
    *out_pa_len = pa_len;
    *out_nlri_off = nlri_off;
    *out_nlri_len = msg_len - nlri_off;
    return (LONG)msg_len;
}

WASM_EXPORT LONG bgp_update_validate(const BYTE *buf, DWORD buf_len) {
    DWORD wd_off = 0u, wd_len = 0u;
    DWORD pa_off = 0u, pa_len = 0u;
    DWORD nlri_off = 0u, nlri_len = 0u;
    DWORD off = 0u, flags = 0u, type_code = 0u, v_off = 0u, v_len = 0u;
    LONG rc;

    rc = bgp_update_decode(buf, buf_len, &wd_off, &wd_len, &pa_off, &pa_len, &nlri_off, &nlri_len);
    if (rc < 0) {
        return rc;
    }
    if (wd_len > 0u) {
        LONG wd_rc = bgp_prefix_list_validate(buf + wd_off, wd_len);
        if (wd_rc < 0) {
            return wd_rc;
        }
    }
    if (pa_len > 0u) {
        LONG pa_rc;
        while ((pa_rc = bgp_attr_next(buf + pa_off, pa_len, &off, &flags, &type_code, &v_off, &v_len)) == BGP_MORE) {
            /* valid framing */
        }
        if (pa_rc < 0) {
            return pa_rc;
        }
    }
    if (nlri_len > 0u) {
        LONG nlri_rc = bgp_prefix_list_validate(buf + nlri_off, nlri_len);
        if (nlri_rc < 0) {
            return nlri_rc;
        }
    }
    return rc;
}

/* ---- NOTIFICATION Message (RFC 4271 Section 4.4) ---- */

WASM_EXPORT LONG bgp_notification_encode(
    BYTE *out,
    DWORD out_cap,
    DWORD error_code,
    DWORD error_subcode,
    const BYTE *data,
    DWORD data_len
) {
    DWORD total_len;
    LONG rc;

    if (out == NULL) {
        return BGP_ERR_INVALID;
    }
    if (data_len > 0u && data == NULL) {
        return BGP_ERR_INVALID;
    }
    if (data_len > BGP_MAX_MSG_LEN - BGP_NOTIF_MIN_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    total_len = BGP_NOTIF_MIN_LEN + data_len;
    if (out_cap < total_len) {
        return BGP_ERR_BUFFER_SMALL;
    }
    rc = bgp_header_encode(out, out_cap, BGP_MSG_NOTIFICATION, total_len);
    if (rc < 0) {
        return rc;
    }
    out[19] = (BYTE)(error_code & 0xFFu);
    out[20] = (BYTE)(error_subcode & 0xFFu);
    if (data_len > 0u) {
        bgp_memcpy(out + 21u, data, data_len);
    }
    return (LONG)total_len;
}

WASM_EXPORT LONG bgp_notification_decode(
    const BYTE *buf,
    DWORD buf_len,
    DWORD *out_error_code,
    DWORD *out_error_subcode,
    DWORD *out_data_off,
    DWORD *out_data_len
) {
    DWORD msg_type = 0u;
    DWORD msg_len = 0u;
    LONG rc;

    if (buf == NULL || out_error_code == NULL || out_error_subcode == NULL ||
        out_data_off == NULL || out_data_len == NULL) {
        return BGP_ERR_INVALID;
    }
    rc = bgp_header_decode(buf, buf_len, &msg_type, &msg_len);
    if (rc < 0) {
        return rc;
    }
    if (msg_type != BGP_MSG_NOTIFICATION) {
        return BGP_ERR_BAD_TYPE;
    }
    if (msg_len < BGP_NOTIF_MIN_LEN) {
        return BGP_ERR_BAD_LENGTH;
    }
    if (buf_len < msg_len) {
        return BGP_ERR_TRUNCATED;
    }
    *out_error_code = (DWORD)buf[19];
    *out_error_subcode = (DWORD)buf[20];
    *out_data_off = 21u;
    *out_data_len = msg_len - 21u;
    return (LONG)msg_len;
}
