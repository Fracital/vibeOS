/*
 * Standalone wasm32 RFC 1928 / RFC 1929 SOCKS5 proxy wire-format codec.
 *
 * Specifications implemented:
 * - RFC 1928 (SOCKS Protocol Version 5):
 *     - Client greeting & server method selection (NO_AUTH 0x00, GSSAPI 0x01,
 *       USER_PASS 0x02, IANA 0x03..0x7F, private 0x80..0xFE,
 *       NO_ACCEPTABLE 0xFF)
 *     - Request & reply encode/decode (CMD CONNECT 0x01, BIND 0x02,
 *       UDP_ASSOCIATE 0x03; REP 0x00..0x08 + reason name lookup;
 *       ATYP IPv4 0x01, DOMAINNAME 0x03, IPv6 0x04; big-endian DST/BND.PORT)
 *     - UDP relay packet header encode/decode (RSV 0x0000, FRAG, ATYP,
 *       DST.ADDR, DST.PORT, payload offset and length)
 *     - Fragment flag helpers (standalone, end-of-fragment bit, position)
 * - RFC 1929 (Username/Password Authentication for SOCKS V5):
 *     - Subnegotiation version 0x01 request encode/decode (1..255 byte
 *       UNAME and PASSWD)
 *     - Subnegotiation response encode/decode (status 0x00 success)
 *     - Constant-time credential comparison helper
 * - Address text helpers:
 *     - IPv4 dotted-quad parse/format (strict, no leading zeros)
 *     - IPv6 RFC 5952 canonical format and parse (supports :: and IPv4 tail)
 * - Stream frame length probe for incremental TCP/wisp framing.
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static buffers for IO and parsed state (64 KiB wasm32 stack limit).
 * - No signed char ABI parameters (uint8_t / BYTE only).
 * - No libc calls; avoids clang emitting memcpy/memset imports.
 * - Plain ASCII only. No stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version and constants ---- */

#define SOCKS5_ABI_VERSION          0x00010000u

#define SOCKS5_VERSION              0x05u
#define SOCKS5_AUTH_USERPASS_VER    0x01u

/* Authentication methods (RFC 1928 section 3) */
#define SOCKS5_METHOD_NO_AUTH       0x00u
#define SOCKS5_METHOD_GSSAPI        0x01u
#define SOCKS5_METHOD_USER_PASS     0x02u
#define SOCKS5_METHOD_IANA_MIN      0x03u
#define SOCKS5_METHOD_IANA_MAX      0x7Fu
#define SOCKS5_METHOD_PRIVATE_MIN   0x80u
#define SOCKS5_METHOD_PRIVATE_MAX   0xFEu
#define SOCKS5_METHOD_NO_ACCEPTABLE 0xFFu

/* Commands (RFC 1928 section 4) */
#define SOCKS5_CMD_CONNECT          0x01u
#define SOCKS5_CMD_BIND             0x02u
#define SOCKS5_CMD_UDP_ASSOCIATE    0x03u

/* Address types (RFC 1928 section 4 & 5) */
#define SOCKS5_ATYP_IPV4            0x01u
#define SOCKS5_ATYP_DOMAIN          0x03u
#define SOCKS5_ATYP_IPV6            0x04u

/* Reply codes (RFC 1928 section 6) */
#define SOCKS5_REP_SUCCEEDED              0x00u
#define SOCKS5_REP_GENERAL_FAILURE        0x01u
#define SOCKS5_REP_NOT_ALLOWED            0x02u
#define SOCKS5_REP_NET_UNREACHABLE        0x03u
#define SOCKS5_REP_HOST_UNREACHABLE       0x04u
#define SOCKS5_REP_CONN_REFUSED           0x05u
#define SOCKS5_REP_TTL_EXPIRED            0x06u
#define SOCKS5_REP_CMD_NOT_SUPPORTED      0x07u
#define SOCKS5_REP_ADDR_NOT_SUPPORTED     0x08u

/* RFC 1929 auth status */
#define SOCKS5_AUTH_STATUS_OK       0x00u
#define SOCKS5_AUTH_STATUS_FAIL     0x01u

/* Stream frame probe kinds */
#define SOCKS5_FRAME_GREETING       1u
#define SOCKS5_FRAME_METHOD_SELECT  2u
#define SOCKS5_FRAME_AUTH_REQ       3u
#define SOCKS5_FRAME_AUTH_RESP      4u
#define SOCKS5_FRAME_REQUEST        5u
#define SOCKS5_FRAME_REPLY          6u
#define SOCKS5_FRAME_UDP_HEADER     7u

/* Buffer sizes */
#define SOCKS5_IN_BUF_SIZE          4096u
#define SOCKS5_OUT_BUF_SIZE         4096u
#define SOCKS5_ADDR_BUF_SIZE        256u
#define SOCKS5_CRED_BUF_SIZE        256u
#define SOCKS5_METHODS_BUF_SIZE     256u
#define SOCKS5_TEXT_BUF_SIZE        128u

/* Error codes */
#define SOCKS5_OK                   0
#define SOCKS5_ERR_NULL            -1
#define SOCKS5_ERR_TRUNCATED       -2
#define SOCKS5_ERR_BUF_TOO_SMALL   -3
#define SOCKS5_ERR_BAD_VERSION     -4
#define SOCKS5_ERR_BAD_NMETHODS    -5
#define SOCKS5_ERR_BAD_RESERVED    -6
#define SOCKS5_ERR_BAD_CMD         -7
#define SOCKS5_ERR_BAD_ATYP        -8
#define SOCKS5_ERR_BAD_ADDR_LEN    -9
#define SOCKS5_ERR_BAD_REP         -10
#define SOCKS5_ERR_BAD_USER_LEN    -11
#define SOCKS5_ERR_BAD_PASS_LEN    -12
#define SOCKS5_ERR_BAD_ARG         -13
#define SOCKS5_ERR_BAD_FORMAT      -14
#define SOCKS5_ERR_NO_METHOD       -15

/* ---- Parsed state types ---- */

typedef struct {
    BYTE version;
    BYTE nmethods;
    BYTE methods[255];
} Socks5Greeting;

typedef struct {
    BYTE version;
    BYTE ulen;
    BYTE user[255];
    BYTE plen;
    BYTE pass[255];
} Socks5AuthReq;

typedef struct {
    BYTE version;
    BYTE cmd;
    BYTE rsv;
    BYTE atyp;
    BYTE addr_len;
    BYTE addr[255];
    uint16_t port;
    uint32_t wire_len;
} Socks5Request;

typedef struct {
    BYTE version;
    BYTE rep;
    BYTE rsv;
    BYTE atyp;
    BYTE addr_len;
    BYTE addr[255];
    uint16_t port;
    uint32_t wire_len;
} Socks5Reply;

typedef struct {
    uint16_t rsv;
    BYTE frag;
    BYTE atyp;
    BYTE addr_len;
    BYTE addr[255];
    uint16_t port;
    uint32_t header_len;
    uint32_t payload_off;
    uint32_t payload_len;
} Socks5UdpPacket;

/* ---- Static module state (keeps wasm32 stack small) ---- */

static BYTE s5_in_buf[SOCKS5_IN_BUF_SIZE];
static BYTE s5_out_buf[SOCKS5_OUT_BUF_SIZE];
static BYTE s5_addr_buf[SOCKS5_ADDR_BUF_SIZE];
static BYTE s5_user_buf[SOCKS5_CRED_BUF_SIZE];
static BYTE s5_pass_buf[SOCKS5_CRED_BUF_SIZE];
static BYTE s5_methods_buf[SOCKS5_METHODS_BUF_SIZE];
static BYTE s5_text_buf[SOCKS5_TEXT_BUF_SIZE];

static Socks5Greeting s5_greeting;
static Socks5AuthReq s5_auth_req;
static BYTE s5_auth_status;
static Socks5Request s5_request;
static Socks5Reply s5_reply;
static Socks5UdpPacket s5_udp;
static int32_t s5_last_error;

/* ---- Low-level freestanding helpers ---- */

/* volatile pointer prevents clang from lowering loops to memcpy/memset imports */
static void s5_zero(BYTE *dst, uint32_t len) {
    volatile BYTE *v = (volatile BYTE *)dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        v[i] = 0u;
    }
}

static void s5_copy(BYTE *dst, const BYTE *src, uint32_t len) {
    volatile BYTE *d = (volatile BYTE *)dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        d[i] = src[i];
    }
}

static uint16_t s5_read_be16(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void s5_write_be16(BYTE *p, uint16_t v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static int32_t s5_set_err(int32_t err) {
    s5_last_error = err;
    return err;
}

static uint32_t s5_cstr_len(const BYTE *s) {
    uint32_t n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static int32_t s5_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? 1 : 0;
}

static int32_t s5_hex_val(BYTE c) {
    if (c >= (BYTE)'0' && c <= (BYTE)'9') {
        return (int32_t)(c - (BYTE)'0');
    }
    if (c >= (BYTE)'a' && c <= (BYTE)'f') {
        return 10 + (int32_t)(c - (BYTE)'a');
    }
    if (c >= (BYTE)'A' && c <= (BYTE)'F') {
        return 10 + (int32_t)(c - (BYTE)'A');
    }
    return -1;
}

static BYTE s5_hex_char(uint32_t v) {
    v &= 0x0Fu;
    return (v < 10u) ? (BYTE)((BYTE)'0' + v) : (BYTE)((BYTE)'a' + (v - 10u));
}

/* ---- Lookup string tables (plain ASCII) ---- */

static const BYTE s5_str_succeeded[]      = "succeeded";
static const BYTE s5_str_general_fail[]   = "general SOCKS server failure";
static const BYTE s5_str_not_allowed[]    = "connection not allowed by ruleset";
static const BYTE s5_str_net_unreach[]    = "network unreachable";
static const BYTE s5_str_host_unreach[]   = "host unreachable";
static const BYTE s5_str_conn_refused[]   = "connection refused";
static const BYTE s5_str_ttl_expired[]    = "TTL expired";
static const BYTE s5_str_cmd_unsup[]      = "command not supported";
static const BYTE s5_str_addr_unsup[]     = "address type not supported";
static const BYTE s5_str_rep_unknown[]    = "unknown reply";

static const BYTE s5_code_succeeded[]     = "SUCCEEDED";
static const BYTE s5_code_general_fail[]  = "GENERAL_FAILURE";
static const BYTE s5_code_not_allowed[]   = "NOT_ALLOWED";
static const BYTE s5_code_net_unreach[]   = "NET_UNREACHABLE";
static const BYTE s5_code_host_unreach[]  = "HOST_UNREACHABLE";
static const BYTE s5_code_conn_refused[]  = "CONN_REFUSED";
static const BYTE s5_code_ttl_expired[]   = "TTL_EXPIRED";
static const BYTE s5_code_cmd_unsup[]     = "CMD_NOT_SUPPORTED";
static const BYTE s5_code_addr_unsup[]    = "ADDR_NOT_SUPPORTED";
static const BYTE s5_code_unknown[]       = "UNKNOWN";

static const BYTE s5_m_no_auth[]          = "NO_AUTH";
static const BYTE s5_m_gssapi[]           = "GSSAPI";
static const BYTE s5_m_user_pass[]        = "USER_PASS";
static const BYTE s5_m_iana[]             = "IANA_ASSIGNED";
static const BYTE s5_m_private[]          = "PRIVATE";
static const BYTE s5_m_no_accept[]        = "NO_ACCEPTABLE";

static const BYTE s5_c_connect[]          = "CONNECT";
static const BYTE s5_c_bind[]             = "BIND";
static const BYTE s5_c_udp_assoc[]        = "UDP_ASSOCIATE";

static const BYTE s5_a_ipv4[]             = "IPV4";
static const BYTE s5_a_domain[]           = "DOMAINNAME";
static const BYTE s5_a_ipv6[]             = "IPV6";

static const BYTE s5_e_ok[]               = "OK";
static const BYTE s5_e_null[]             = "ERR_NULL";
static const BYTE s5_e_truncated[]        = "ERR_TRUNCATED";
static const BYTE s5_e_buf_small[]        = "ERR_BUF_TOO_SMALL";
static const BYTE s5_e_bad_ver[]          = "ERR_BAD_VERSION";
static const BYTE s5_e_bad_nmethods[]     = "ERR_BAD_NMETHODS";
static const BYTE s5_e_bad_rsv[]          = "ERR_BAD_RESERVED";
static const BYTE s5_e_bad_cmd[]          = "ERR_BAD_CMD";
static const BYTE s5_e_bad_atyp[]         = "ERR_BAD_ATYP";
static const BYTE s5_e_bad_addr_len[]     = "ERR_BAD_ADDR_LEN";
static const BYTE s5_e_bad_rep[]          = "ERR_BAD_REP";
static const BYTE s5_e_bad_user_len[]     = "ERR_BAD_USER_LEN";
static const BYTE s5_e_bad_pass_len[]     = "ERR_BAD_PASS_LEN";
static const BYTE s5_e_bad_arg[]          = "ERR_BAD_ARG";
static const BYTE s5_e_bad_format[]       = "ERR_BAD_FORMAT";
static const BYTE s5_e_no_method[]        = "ERR_NO_METHOD";

/* ---- Exported metadata and buffer accessors ---- */

WASM_EXPORT uint32_t socks5_abi_version(void) {
    return SOCKS5_ABI_VERSION;
}

WASM_EXPORT void socks5_reset(void) {
    s5_zero(s5_in_buf, SOCKS5_IN_BUF_SIZE);
    s5_zero(s5_out_buf, SOCKS5_OUT_BUF_SIZE);
    s5_zero(s5_addr_buf, SOCKS5_ADDR_BUF_SIZE);
    s5_zero(s5_user_buf, SOCKS5_CRED_BUF_SIZE);
    s5_zero(s5_pass_buf, SOCKS5_CRED_BUF_SIZE);
    s5_zero(s5_methods_buf, SOCKS5_METHODS_BUF_SIZE);
    s5_zero(s5_text_buf, SOCKS5_TEXT_BUF_SIZE);
    s5_zero((BYTE *)&s5_greeting, (uint32_t)sizeof(s5_greeting));
    s5_zero((BYTE *)&s5_auth_req, (uint32_t)sizeof(s5_auth_req));
    s5_auth_status = 0u;
    s5_zero((BYTE *)&s5_request, (uint32_t)sizeof(s5_request));
    s5_zero((BYTE *)&s5_reply, (uint32_t)sizeof(s5_reply));
    s5_zero((BYTE *)&s5_udp, (uint32_t)sizeof(s5_udp));
    s5_last_error = SOCKS5_OK;
}

WASM_EXPORT int32_t socks5_get_last_error(void) {
    return s5_last_error;
}

WASM_EXPORT BYTE *socks5_get_in_buf(void) { return s5_in_buf; }
WASM_EXPORT uint32_t socks5_get_in_buf_size(void) { return SOCKS5_IN_BUF_SIZE; }
WASM_EXPORT BYTE *socks5_get_out_buf(void) { return s5_out_buf; }
WASM_EXPORT uint32_t socks5_get_out_buf_size(void) { return SOCKS5_OUT_BUF_SIZE; }
WASM_EXPORT BYTE *socks5_get_addr_buf(void) { return s5_addr_buf; }
WASM_EXPORT uint32_t socks5_get_addr_buf_size(void) { return SOCKS5_ADDR_BUF_SIZE; }
WASM_EXPORT BYTE *socks5_get_user_buf(void) { return s5_user_buf; }
WASM_EXPORT uint32_t socks5_get_user_buf_size(void) { return SOCKS5_CRED_BUF_SIZE; }
WASM_EXPORT BYTE *socks5_get_pass_buf(void) { return s5_pass_buf; }
WASM_EXPORT uint32_t socks5_get_pass_buf_size(void) { return SOCKS5_CRED_BUF_SIZE; }
WASM_EXPORT BYTE *socks5_get_methods_buf(void) { return s5_methods_buf; }
WASM_EXPORT uint32_t socks5_get_methods_buf_size(void) { return SOCKS5_METHODS_BUF_SIZE; }
WASM_EXPORT BYTE *socks5_get_text_buf(void) { return s5_text_buf; }
WASM_EXPORT uint32_t socks5_get_text_buf_size(void) { return SOCKS5_TEXT_BUF_SIZE; }

/* ---- Validation and name lookups ---- */

WASM_EXPORT int32_t socks5_is_valid_cmd(BYTE cmd) {
    return (cmd == SOCKS5_CMD_CONNECT ||
            cmd == SOCKS5_CMD_BIND ||
            cmd == SOCKS5_CMD_UDP_ASSOCIATE) ? 1 : 0;
}

WASM_EXPORT int32_t socks5_is_valid_atyp(BYTE atyp) {
    return (atyp == SOCKS5_ATYP_IPV4 ||
            atyp == SOCKS5_ATYP_DOMAIN ||
            atyp == SOCKS5_ATYP_IPV6) ? 1 : 0;
}

WASM_EXPORT int32_t socks5_is_valid_rep(BYTE rep) {
    return (rep <= SOCKS5_REP_ADDR_NOT_SUPPORTED) ? 1 : 0;
}

WASM_EXPORT const BYTE *socks5_rep_name(BYTE rep) {
    switch (rep) {
        case SOCKS5_REP_SUCCEEDED:          return s5_str_succeeded;
        case SOCKS5_REP_GENERAL_FAILURE:    return s5_str_general_fail;
        case SOCKS5_REP_NOT_ALLOWED:        return s5_str_not_allowed;
        case SOCKS5_REP_NET_UNREACHABLE:    return s5_str_net_unreach;
        case SOCKS5_REP_HOST_UNREACHABLE:   return s5_str_host_unreach;
        case SOCKS5_REP_CONN_REFUSED:       return s5_str_conn_refused;
        case SOCKS5_REP_TTL_EXPIRED:        return s5_str_ttl_expired;
        case SOCKS5_REP_CMD_NOT_SUPPORTED:  return s5_str_cmd_unsup;
        case SOCKS5_REP_ADDR_NOT_SUPPORTED: return s5_str_addr_unsup;
        default:                            return s5_str_rep_unknown;
    }
}

WASM_EXPORT const BYTE *socks5_rep_code_name(BYTE rep) {
    switch (rep) {
        case SOCKS5_REP_SUCCEEDED:          return s5_code_succeeded;
        case SOCKS5_REP_GENERAL_FAILURE:    return s5_code_general_fail;
        case SOCKS5_REP_NOT_ALLOWED:        return s5_code_not_allowed;
        case SOCKS5_REP_NET_UNREACHABLE:    return s5_code_net_unreach;
        case SOCKS5_REP_HOST_UNREACHABLE:   return s5_code_host_unreach;
        case SOCKS5_REP_CONN_REFUSED:       return s5_code_conn_refused;
        case SOCKS5_REP_TTL_EXPIRED:        return s5_code_ttl_expired;
        case SOCKS5_REP_CMD_NOT_SUPPORTED:  return s5_code_cmd_unsup;
        case SOCKS5_REP_ADDR_NOT_SUPPORTED: return s5_code_addr_unsup;
        default:                            return s5_code_unknown;
    }
}

WASM_EXPORT const BYTE *socks5_method_name(BYTE method) {
    if (method == SOCKS5_METHOD_NO_AUTH) return s5_m_no_auth;
    if (method == SOCKS5_METHOD_GSSAPI) return s5_m_gssapi;
    if (method == SOCKS5_METHOD_USER_PASS) return s5_m_user_pass;
    if (method >= SOCKS5_METHOD_IANA_MIN && method <= SOCKS5_METHOD_IANA_MAX) {
        return s5_m_iana;
    }
    if (method >= SOCKS5_METHOD_PRIVATE_MIN && method <= SOCKS5_METHOD_PRIVATE_MAX) {
        return s5_m_private;
    }
    return s5_m_no_accept;
}

WASM_EXPORT const BYTE *socks5_cmd_name(BYTE cmd) {
    switch (cmd) {
        case SOCKS5_CMD_CONNECT:       return s5_c_connect;
        case SOCKS5_CMD_BIND:          return s5_c_bind;
        case SOCKS5_CMD_UDP_ASSOCIATE: return s5_c_udp_assoc;
        default:                       return s5_code_unknown;
    }
}

WASM_EXPORT const BYTE *socks5_atyp_name(BYTE atyp) {
    switch (atyp) {
        case SOCKS5_ATYP_IPV4:   return s5_a_ipv4;
        case SOCKS5_ATYP_DOMAIN: return s5_a_domain;
        case SOCKS5_ATYP_IPV6:   return s5_a_ipv6;
        default:                 return s5_code_unknown;
    }
}

WASM_EXPORT const BYTE *socks5_err_name(int32_t err) {
    switch (err) {
        case SOCKS5_OK:                return s5_e_ok;
        case SOCKS5_ERR_NULL:          return s5_e_null;
        case SOCKS5_ERR_TRUNCATED:     return s5_e_truncated;
        case SOCKS5_ERR_BUF_TOO_SMALL: return s5_e_buf_small;
        case SOCKS5_ERR_BAD_VERSION:   return s5_e_bad_ver;
        case SOCKS5_ERR_BAD_NMETHODS:  return s5_e_bad_nmethods;
        case SOCKS5_ERR_BAD_RESERVED:  return s5_e_bad_rsv;
        case SOCKS5_ERR_BAD_CMD:       return s5_e_bad_cmd;
        case SOCKS5_ERR_BAD_ATYP:      return s5_e_bad_atyp;
        case SOCKS5_ERR_BAD_ADDR_LEN:  return s5_e_bad_addr_len;
        case SOCKS5_ERR_BAD_REP:       return s5_e_bad_rep;
        case SOCKS5_ERR_BAD_USER_LEN:  return s5_e_bad_user_len;
        case SOCKS5_ERR_BAD_PASS_LEN:  return s5_e_bad_pass_len;
        case SOCKS5_ERR_BAD_ARG:       return s5_e_bad_arg;
        case SOCKS5_ERR_BAD_FORMAT:    return s5_e_bad_format;
        case SOCKS5_ERR_NO_METHOD:     return s5_e_no_method;
        default:                       return s5_code_unknown;
    }
}

WASM_EXPORT uint32_t socks5_str_len(const BYTE *s) {
    return s5_cstr_len(s);
}

/* ---- Address wire-length helper ---- */

WASM_EXPORT int32_t socks5_addr_wire_len(BYTE atyp, uint32_t addr_len) {
    if (atyp == SOCKS5_ATYP_IPV4) {
        return (addr_len == 4u) ? 4 : s5_set_err(SOCKS5_ERR_BAD_ADDR_LEN);
    }
    if (atyp == SOCKS5_ATYP_IPV6) {
        return (addr_len == 16u) ? 16 : s5_set_err(SOCKS5_ERR_BAD_ADDR_LEN);
    }
    if (atyp == SOCKS5_ATYP_DOMAIN) {
        if (addr_len < 1u || addr_len > 255u) {
            return s5_set_err(SOCKS5_ERR_BAD_ADDR_LEN);
        }
        return (int32_t)(1u + addr_len);
    }
    return s5_set_err(SOCKS5_ERR_BAD_ATYP);
}

static int32_t s5_encode_addr_port(BYTE *out, uint32_t out_cap, uint32_t offset,
                                   BYTE atyp, const BYTE *addr, uint32_t addr_len,
                                   uint16_t port) {
    int32_t awlen;
    uint32_t total;

    if (addr == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    awlen = socks5_addr_wire_len(atyp, addr_len);
    if (awlen < 0) {
        return awlen;
    }
    total = offset + (uint32_t)awlen + 2u;
    if (total > out_cap) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }

    if (atyp == SOCKS5_ATYP_DOMAIN) {
        out[offset] = (BYTE)addr_len;
        s5_copy(out + offset + 1u, addr, addr_len);
        s5_write_be16(out + offset + 1u + addr_len, port);
    } else {
        s5_copy(out + offset, addr, addr_len);
        s5_write_be16(out + offset + addr_len, port);
    }

    s5_last_error = SOCKS5_OK;
    return (int32_t)total;
}

static int32_t s5_decode_addr_port(const BYTE *in, uint32_t in_len, uint32_t offset,
                                   BYTE atyp, BYTE *out_addr, uint32_t addr_cap,
                                   uint32_t *out_addr_len, uint16_t *out_port) {
    uint32_t addr_off;
    uint32_t addr_len;
    uint32_t total;

    if (atyp == SOCKS5_ATYP_IPV4) {
        addr_off = offset;
        addr_len = 4u;
    } else if (atyp == SOCKS5_ATYP_IPV6) {
        addr_off = offset;
        addr_len = 16u;
    } else if (atyp == SOCKS5_ATYP_DOMAIN) {
        if (offset >= in_len) {
            return s5_set_err(SOCKS5_ERR_TRUNCATED);
        }
        addr_len = (uint32_t)in[offset];
        if (addr_len < 1u) {
            return s5_set_err(SOCKS5_ERR_BAD_ADDR_LEN);
        }
        addr_off = offset + 1u;
    } else {
        return s5_set_err(SOCKS5_ERR_BAD_ATYP);
    }

    if (addr_off > in_len || in_len - addr_off < addr_len + 2u) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    total = addr_off + addr_len + 2u;

    if (out_addr != NULL) {
        if (addr_cap < addr_len) {
            return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
        }
        s5_copy(out_addr, in + addr_off, addr_len);
    }
    if (out_addr_len != NULL) {
        *out_addr_len = addr_len;
    }
    if (out_port != NULL) {
        *out_port = s5_read_be16(in + addr_off + addr_len);
    }

    s5_last_error = SOCKS5_OK;
    return (int32_t)total;
}

/* ---- IPv4 and IPv6 text helpers ---- */

WASM_EXPORT int32_t socks5_format_ipv4(const BYTE *addr4, BYTE *out, uint32_t out_cap) {
    uint32_t i;
    uint32_t pos = 0u;
    if (addr4 == NULL || out == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    for (i = 0u; i < 4u; i++) {
        uint32_t v = (uint32_t)addr4[i];
        BYTE digits[3];
        uint32_t nd = 0u;
        if (i > 0u) {
            if (pos >= out_cap) return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
            out[pos++] = (BYTE)'.';
        }
        if (v == 0u) {
            digits[nd++] = (BYTE)'0';
        } else {
            while (v > 0u) {
                digits[nd++] = (BYTE)((BYTE)'0' + (v % 10u));
                v /= 10u;
            }
        }
        while (nd > 0u) {
            if (pos >= out_cap) return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
            out[pos++] = digits[--nd];
        }
    }
    if (pos < out_cap) {
        out[pos] = 0u;
    }
    s5_last_error = SOCKS5_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t socks5_parse_ipv4(const BYTE *text, uint32_t text_len, BYTE *out_addr4) {
    uint32_t pos = 0u;
    uint32_t part;
    if (text == NULL || out_addr4 == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    for (part = 0u; part < 4u; part++) {
        uint32_t start = pos;
        uint32_t val = 0u;
        uint32_t nd = 0u;
        while (pos < text_len && s5_is_digit(text[pos])) {
            val = val * 10u + (uint32_t)(text[pos] - (BYTE)'0');
            nd++;
            pos++;
            if (nd > 3u || val > 255u) {
                return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
            }
        }
        if (nd == 0u) {
            return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
        }
        if (nd > 1u && text[start] == (BYTE)'0') {
            return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
        }
        out_addr4[part] = (BYTE)val;
        if (part < 3u) {
            if (pos >= text_len || text[pos] != (BYTE)'.') {
                return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
            }
            pos++;
        }
    }
    if (pos != text_len) {
        return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
    }
    s5_last_error = SOCKS5_OK;
    return SOCKS5_OK;
}

/* RFC 5952 canonical IPv6 text formatting */
WASM_EXPORT int32_t socks5_format_ipv6(const BYTE *addr16, BYTE *out, uint32_t out_cap) {
    uint16_t g[8];
    uint32_t i;
    int32_t best_start = -1;
    uint32_t best_len = 0u;
    int32_t cur_start = -1;
    uint32_t cur_len = 0u;
    uint32_t pos = 0u;

    if (addr16 == NULL || out == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    for (i = 0u; i < 8u; i++) {
        g[i] = s5_read_be16(addr16 + i * 2u);
        if (g[i] == 0u) {
            if (cur_start < 0) {
                cur_start = (int32_t)i;
                cur_len = 1u;
            } else {
                cur_len++;
            }
            if (cur_len > best_len) {
                best_start = cur_start;
                best_len = cur_len;
            }
        } else {
            cur_start = -1;
            cur_len = 0u;
        }
    }
    /* RFC 5952 section 4.2.2: do not shorten a single 16-bit 0 field */
    if (best_len < 2u) {
        best_start = -1;
        best_len = 0u;
    }

    for (i = 0u; i < 8u; i++) {
        if (best_start >= 0 && i == (uint32_t)best_start) {
            if (pos + 2u > out_cap) return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
            out[pos++] = (BYTE)':';
            out[pos++] = (BYTE)':';
            i += best_len - 1u;
            continue;
        }
        if (i > 0u && !(best_start >= 0 && i == (uint32_t)best_start + best_len)) {
            if (pos >= out_cap) return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
            out[pos++] = (BYTE)':';
        }
        {
            uint32_t v = (uint32_t)g[i];
            BYTE hex[4];
            uint32_t nh = 0u;
            if (v == 0u) {
                hex[nh++] = (BYTE)'0';
            } else {
                while (v > 0u) {
                    hex[nh++] = s5_hex_char(v);
                    v >>= 4;
                }
            }
            while (nh > 0u) {
                if (pos >= out_cap) return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
                out[pos++] = hex[--nh];
            }
        }
    }
    if (pos < out_cap) {
        out[pos] = 0u;
    }
    s5_last_error = SOCKS5_OK;
    return (int32_t)pos;
}

WASM_EXPORT int32_t socks5_parse_ipv6(const BYTE *text, uint32_t text_len, BYTE *out_addr16) {
    uint16_t head[8];
    uint16_t tail[8];
    uint32_t nhead = 0u;
    uint32_t ntail = 0u;
    int32_t saw_double = 0;
    uint32_t pos = 0u;
    uint32_t i;

    if (text == NULL || out_addr16 == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (text_len < 2u) {
        return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
    }

    if (text[0] == (BYTE)':') {
        if (text[1] != (BYTE)':') {
            return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
        }
        saw_double = 1;
        pos = 2u;
    }

    while (pos < text_len) {
        uint32_t group_start = pos;
        uint32_t val = 0u;
        uint32_t nd = 0u;
        int32_t is_v4_tail = 0;

        while (pos < text_len) {
            BYTE c = text[pos];
            int32_t hv;
            if (c == (BYTE)'.') {
                is_v4_tail = 1;
                break;
            }
            hv = s5_hex_val(c);
            if (hv < 0) {
                break;
            }
            val = (val << 4) | (uint32_t)hv;
            nd++;
            pos++;
            if (nd > 4u) {
                return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
            }
        }

        if (is_v4_tail) {
            BYTE v4[4];
            uint32_t rem = text_len - group_start;
            if (socks5_parse_ipv4(text + group_start, rem, v4) != SOCKS5_OK) {
                return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
            }
            if (!saw_double) {
                if (nhead != 6u) return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
                head[nhead++] = s5_read_be16(v4);
                head[nhead++] = s5_read_be16(v4 + 2u);
            } else {
                if (nhead + ntail + 2u > 7u) return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
                tail[ntail++] = s5_read_be16(v4);
                tail[ntail++] = s5_read_be16(v4 + 2u);
            }
            pos = text_len;
            break;
        }

        if (nd == 0u) {
            return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
        }

        if (!saw_double) {
            if (nhead >= 8u) return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
            head[nhead++] = (uint16_t)val;
        } else {
            if (nhead + ntail >= 7u) return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
            tail[ntail++] = (uint16_t)val;
        }

        if (pos == text_len) {
            break;
        }
        if (text[pos] != (BYTE)':') {
            return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
        }
        pos++;
        if (pos == text_len) {
            /* Trailing single colon is invalid */
            return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
        }
        if (text[pos] == (BYTE)':') {
            if (saw_double) {
                return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
            }
            saw_double = 1;
            pos++;
            if (pos == text_len) {
                break;
            }
        }
    }

    if (!saw_double && nhead != 8u) {
        return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
    }
    if (saw_double && (nhead + ntail > 7u)) {
        return s5_set_err(SOCKS5_ERR_BAD_FORMAT);
    }

    s5_zero(out_addr16, 16u);
    for (i = 0u; i < nhead; i++) {
        s5_write_be16(out_addr16 + i * 2u, head[i]);
    }
    for (i = 0u; i < ntail; i++) {
        uint32_t dst_idx = 8u - ntail + i;
        s5_write_be16(out_addr16 + dst_idx * 2u, tail[i]);
    }

    s5_last_error = SOCKS5_OK;
    return SOCKS5_OK;
}

/* ---- RFC 1928 section 3: Greeting & method selection ---- */

WASM_EXPORT int32_t socks5_encode_greeting(BYTE *out, uint32_t out_cap,
                                           const BYTE *methods, uint32_t nmethods) {
    if (out == NULL || methods == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (nmethods < 1u || nmethods > 255u) {
        return s5_set_err(SOCKS5_ERR_BAD_NMETHODS);
    }
    if (2u + nmethods > out_cap) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }
    out[0] = SOCKS5_VERSION;
    out[1] = (BYTE)nmethods;
    s5_copy(out + 2u, methods, nmethods);
    s5_last_error = SOCKS5_OK;
    return (int32_t)(2u + nmethods);
}

WASM_EXPORT int32_t socks5_decode_greeting(const BYTE *in, uint32_t in_len,
                                           BYTE *out_methods, uint32_t methods_cap,
                                           uint32_t *out_nmethods) {
    uint32_t nm;
    if (in == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (in_len < 2u) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    if (in[0] != SOCKS5_VERSION) {
        return s5_set_err(SOCKS5_ERR_BAD_VERSION);
    }
    nm = (uint32_t)in[1];
    if (nm < 1u) {
        return s5_set_err(SOCKS5_ERR_BAD_NMETHODS);
    }
    if (in_len < 2u + nm) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    if (out_methods != NULL) {
        if (methods_cap < nm) {
            return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
        }
        s5_copy(out_methods, in + 2u, nm);
    }
    if (out_nmethods != NULL) {
        *out_nmethods = nm;
    }
    s5_last_error = SOCKS5_OK;
    return (int32_t)(2u + nm);
}

WASM_EXPORT int32_t socks5_parse_greeting(const BYTE *in, uint32_t in_len) {
    uint32_t nm = 0u;
    int32_t n = socks5_decode_greeting(in, in_len, s5_greeting.methods, 255u, &nm);
    if (n < 0) {
        return n;
    }
    s5_greeting.version = SOCKS5_VERSION;
    s5_greeting.nmethods = (BYTE)nm;
    return n;
}

WASM_EXPORT uint32_t socks5_greeting_nmethods(void) {
    return (uint32_t)s5_greeting.nmethods;
}

WASM_EXPORT BYTE socks5_greeting_method_at(uint32_t index) {
    if (index >= (uint32_t)s5_greeting.nmethods) {
        return SOCKS5_METHOD_NO_ACCEPTABLE;
    }
    return s5_greeting.methods[index];
}

WASM_EXPORT int32_t socks5_greeting_has_method(BYTE method) {
    uint32_t i;
    for (i = 0u; i < (uint32_t)s5_greeting.nmethods; i++) {
        if (s5_greeting.methods[i] == method) {
            return 1;
        }
    }
    return 0;
}

/* Server selects the first method from server_methods (in priority order) offered by client */
WASM_EXPORT BYTE socks5_select_method(const BYTE *client_methods, uint32_t nclient,
                                      const BYTE *server_methods, uint32_t nserver) {
    uint32_t s, c;
    if (client_methods == NULL || server_methods == NULL) {
        s5_last_error = SOCKS5_ERR_NULL;
        return SOCKS5_METHOD_NO_ACCEPTABLE;
    }
    for (s = 0u; s < nserver; s++) {
        BYTE candidate = server_methods[s];
        if (candidate == SOCKS5_METHOD_NO_ACCEPTABLE) {
            continue;
        }
        for (c = 0u; c < nclient; c++) {
            if (client_methods[c] == candidate) {
                s5_last_error = SOCKS5_OK;
                return candidate;
            }
        }
    }
    s5_last_error = SOCKS5_ERR_NO_METHOD;
    return SOCKS5_METHOD_NO_ACCEPTABLE;
}

WASM_EXPORT int32_t socks5_encode_method_select(BYTE *out, uint32_t out_cap, BYTE method) {
    if (out == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (out_cap < 2u) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }
    out[0] = SOCKS5_VERSION;
    out[1] = method;
    s5_last_error = SOCKS5_OK;
    return 2;
}

WASM_EXPORT int32_t socks5_decode_method_select(const BYTE *in, uint32_t in_len,
                                                BYTE *out_method) {
    if (in == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (in_len < 2u) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    if (in[0] != SOCKS5_VERSION) {
        return s5_set_err(SOCKS5_ERR_BAD_VERSION);
    }
    if (out_method != NULL) {
        *out_method = in[1];
    }
    s5_last_error = SOCKS5_OK;
    return 2;
}

/* ---- RFC 1929: Username/password subnegotiation ---- */

WASM_EXPORT int32_t socks5_encode_auth_req(BYTE *out, uint32_t out_cap,
                                           const BYTE *user, uint32_t ulen,
                                           const BYTE *pass, uint32_t plen) {
    uint32_t total;
    if (out == NULL || user == NULL || pass == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (ulen < 1u || ulen > 255u) {
        return s5_set_err(SOCKS5_ERR_BAD_USER_LEN);
    }
    if (plen < 1u || plen > 255u) {
        return s5_set_err(SOCKS5_ERR_BAD_PASS_LEN);
    }
    total = 3u + ulen + plen;
    if (total > out_cap) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }
    out[0] = SOCKS5_AUTH_USERPASS_VER;
    out[1] = (BYTE)ulen;
    s5_copy(out + 2u, user, ulen);
    out[2u + ulen] = (BYTE)plen;
    s5_copy(out + 3u + ulen, pass, plen);
    s5_last_error = SOCKS5_OK;
    return (int32_t)total;
}

WASM_EXPORT int32_t socks5_decode_auth_req(const BYTE *in, uint32_t in_len,
                                           BYTE *out_user, uint32_t user_cap,
                                           uint32_t *out_ulen,
                                           BYTE *out_pass, uint32_t pass_cap,
                                           uint32_t *out_plen) {
    uint32_t ulen;
    uint32_t plen;
    uint32_t total;

    if (in == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (in_len < 2u) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    if (in[0] != SOCKS5_AUTH_USERPASS_VER) {
        return s5_set_err(SOCKS5_ERR_BAD_VERSION);
    }
    ulen = (uint32_t)in[1];
    if (ulen < 1u) {
        return s5_set_err(SOCKS5_ERR_BAD_USER_LEN);
    }
    if (in_len < 3u + ulen) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    plen = (uint32_t)in[2u + ulen];
    if (plen < 1u) {
        return s5_set_err(SOCKS5_ERR_BAD_PASS_LEN);
    }
    total = 3u + ulen + plen;
    if (in_len < total) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }

    if (out_user != NULL) {
        if (user_cap < ulen) {
            return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
        }
        s5_copy(out_user, in + 2u, ulen);
    }
    if (out_pass != NULL) {
        if (pass_cap < plen) {
            return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
        }
        s5_copy(out_pass, in + 3u + ulen, plen);
    }
    if (out_ulen != NULL) *out_ulen = ulen;
    if (out_plen != NULL) *out_plen = plen;

    s5_last_error = SOCKS5_OK;
    return (int32_t)total;
}

WASM_EXPORT int32_t socks5_parse_auth_req(const BYTE *in, uint32_t in_len) {
    uint32_t ulen = 0u;
    uint32_t plen = 0u;
    int32_t n = socks5_decode_auth_req(in, in_len,
                                       s5_auth_req.user, 255u, &ulen,
                                       s5_auth_req.pass, 255u, &plen);
    if (n < 0) {
        return n;
    }
    s5_auth_req.version = SOCKS5_AUTH_USERPASS_VER;
    s5_auth_req.ulen = (BYTE)ulen;
    s5_auth_req.plen = (BYTE)plen;
    return n;
}

WASM_EXPORT uint32_t socks5_auth_ulen(void) { return (uint32_t)s5_auth_req.ulen; }
WASM_EXPORT const BYTE *socks5_auth_user_ptr(void) { return s5_auth_req.user; }
WASM_EXPORT uint32_t socks5_auth_plen(void) { return (uint32_t)s5_auth_req.plen; }
WASM_EXPORT const BYTE *socks5_auth_pass_ptr(void) { return s5_auth_req.pass; }

WASM_EXPORT int32_t socks5_encode_auth_resp(BYTE *out, uint32_t out_cap, BYTE status) {
    if (out == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (out_cap < 2u) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }
    out[0] = SOCKS5_AUTH_USERPASS_VER;
    out[1] = status;
    s5_last_error = SOCKS5_OK;
    return 2;
}

WASM_EXPORT int32_t socks5_decode_auth_resp(const BYTE *in, uint32_t in_len,
                                            BYTE *out_status) {
    if (in == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (in_len < 2u) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    if (in[0] != SOCKS5_AUTH_USERPASS_VER) {
        return s5_set_err(SOCKS5_ERR_BAD_VERSION);
    }
    s5_auth_status = in[1];
    if (out_status != NULL) {
        *out_status = in[1];
    }
    s5_last_error = SOCKS5_OK;
    return 2;
}

WASM_EXPORT BYTE socks5_auth_last_status(void) {
    return s5_auth_status;
}

static uint32_t s5_ct_eq(const BYTE *a, uint32_t alen, const BYTE *b, uint32_t blen) {
    uint32_t diff = alen ^ blen;
    uint32_t max_len = (alen > blen) ? alen : blen;
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        BYTE ca = (i < alen) ? a[i] : 0u;
        BYTE cb = (i < blen) ? b[i] : 0u;
        diff |= (uint32_t)(ca ^ cb);
    }
    return (diff == 0u) ? 1u : 0u;
}

WASM_EXPORT int32_t socks5_verify_auth_ct(const BYTE *user, uint32_t ulen,
                                          const BYTE *expected_user, uint32_t expected_ulen,
                                          const BYTE *pass, uint32_t plen,
                                          const BYTE *expected_pass, uint32_t expected_plen) {
    uint32_t uok;
    uint32_t pok;
    if (user == NULL || expected_user == NULL || pass == NULL || expected_pass == NULL) {
        return 0;
    }
    uok = s5_ct_eq(user, ulen, expected_user, expected_ulen);
    pok = s5_ct_eq(pass, plen, expected_pass, expected_plen);
    return (int32_t)(uok & pok);
}

/* ---- RFC 1928 section 4 & 5: Requests ---- */

WASM_EXPORT int32_t socks5_encode_request(BYTE *out, uint32_t out_cap,
                                          BYTE cmd, BYTE atyp,
                                          const BYTE *addr, uint32_t addr_len,
                                          uint16_t port) {
    if (out == NULL || addr == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (!socks5_is_valid_cmd(cmd)) {
        return s5_set_err(SOCKS5_ERR_BAD_CMD);
    }
    if (out_cap < 4u) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }
    out[0] = SOCKS5_VERSION;
    out[1] = cmd;
    out[2] = 0x00u; /* RSV */
    out[3] = atyp;
    return s5_encode_addr_port(out, out_cap, 4u, atyp, addr, addr_len, port);
}

WASM_EXPORT int32_t socks5_decode_request(const BYTE *in, uint32_t in_len,
                                          BYTE *out_cmd, BYTE *out_atyp,
                                          BYTE *out_addr, uint32_t addr_cap,
                                          uint32_t *out_addr_len,
                                          uint16_t *out_port) {
    BYTE cmd;
    BYTE atyp;
    int32_t n;

    if (in == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (in_len < 4u) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    if (in[0] != SOCKS5_VERSION) {
        return s5_set_err(SOCKS5_ERR_BAD_VERSION);
    }
    cmd = in[1];
    if (!socks5_is_valid_cmd(cmd)) {
        return s5_set_err(SOCKS5_ERR_BAD_CMD);
    }
    if (in[2] != 0x00u) {
        return s5_set_err(SOCKS5_ERR_BAD_RESERVED);
    }
    atyp = in[3];
    n = s5_decode_addr_port(in, in_len, 4u, atyp, out_addr, addr_cap, out_addr_len, out_port);
    if (n < 0) {
        return n;
    }
    if (out_cmd != NULL) *out_cmd = cmd;
    if (out_atyp != NULL) *out_atyp = atyp;
    return n;
}

WASM_EXPORT int32_t socks5_parse_request(const BYTE *in, uint32_t in_len) {
    BYTE cmd = 0u;
    BYTE atyp = 0u;
    uint32_t addr_len = 0u;
    uint16_t port = 0u;
    int32_t n = socks5_decode_request(in, in_len, &cmd, &atyp,
                                      s5_request.addr, 255u, &addr_len, &port);
    if (n < 0) {
        return n;
    }
    s5_request.version = SOCKS5_VERSION;
    s5_request.cmd = cmd;
    s5_request.rsv = 0x00u;
    s5_request.atyp = atyp;
    s5_request.addr_len = (BYTE)addr_len;
    s5_request.port = port;
    s5_request.wire_len = (uint32_t)n;
    return n;
}

WASM_EXPORT BYTE socks5_req_cmd(void) { return s5_request.cmd; }
WASM_EXPORT BYTE socks5_req_atyp(void) { return s5_request.atyp; }
WASM_EXPORT uint32_t socks5_req_addr_len(void) { return (uint32_t)s5_request.addr_len; }
WASM_EXPORT const BYTE *socks5_req_addr_ptr(void) { return s5_request.addr; }
WASM_EXPORT uint32_t socks5_req_port(void) { return (uint32_t)s5_request.port; }
WASM_EXPORT uint32_t socks5_req_wire_len(void) { return s5_request.wire_len; }

/* ---- RFC 1928 section 6: Replies ---- */

WASM_EXPORT int32_t socks5_encode_reply(BYTE *out, uint32_t out_cap,
                                        BYTE rep, BYTE atyp,
                                        const BYTE *addr, uint32_t addr_len,
                                        uint16_t port) {
    if (out == NULL || addr == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (!socks5_is_valid_rep(rep)) {
        return s5_set_err(SOCKS5_ERR_BAD_REP);
    }
    if (out_cap < 4u) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }
    out[0] = SOCKS5_VERSION;
    out[1] = rep;
    out[2] = 0x00u; /* RSV */
    out[3] = atyp;
    return s5_encode_addr_port(out, out_cap, 4u, atyp, addr, addr_len, port);
}

WASM_EXPORT int32_t socks5_decode_reply(const BYTE *in, uint32_t in_len,
                                        BYTE *out_rep, BYTE *out_atyp,
                                        BYTE *out_addr, uint32_t addr_cap,
                                        uint32_t *out_addr_len,
                                        uint16_t *out_port) {
    BYTE rep;
    BYTE atyp;
    int32_t n;

    if (in == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (in_len < 4u) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    if (in[0] != SOCKS5_VERSION) {
        return s5_set_err(SOCKS5_ERR_BAD_VERSION);
    }
    rep = in[1];
    if (!socks5_is_valid_rep(rep)) {
        return s5_set_err(SOCKS5_ERR_BAD_REP);
    }
    if (in[2] != 0x00u) {
        return s5_set_err(SOCKS5_ERR_BAD_RESERVED);
    }
    atyp = in[3];
    n = s5_decode_addr_port(in, in_len, 4u, atyp, out_addr, addr_cap, out_addr_len, out_port);
    if (n < 0) {
        return n;
    }
    if (out_rep != NULL) *out_rep = rep;
    if (out_atyp != NULL) *out_atyp = atyp;
    return n;
}

WASM_EXPORT int32_t socks5_parse_reply(const BYTE *in, uint32_t in_len) {
    BYTE rep = 0u;
    BYTE atyp = 0u;
    uint32_t addr_len = 0u;
    uint16_t port = 0u;
    int32_t n = socks5_decode_reply(in, in_len, &rep, &atyp,
                                    s5_reply.addr, 255u, &addr_len, &port);
    if (n < 0) {
        return n;
    }
    s5_reply.version = SOCKS5_VERSION;
    s5_reply.rep = rep;
    s5_reply.rsv = 0x00u;
    s5_reply.atyp = atyp;
    s5_reply.addr_len = (BYTE)addr_len;
    s5_reply.port = port;
    s5_reply.wire_len = (uint32_t)n;
    return n;
}

WASM_EXPORT BYTE socks5_rep_code(void) { return s5_reply.rep; }
WASM_EXPORT BYTE socks5_rep_atyp(void) { return s5_reply.atyp; }
WASM_EXPORT uint32_t socks5_rep_addr_len(void) { return (uint32_t)s5_reply.addr_len; }
WASM_EXPORT const BYTE *socks5_rep_addr_ptr(void) { return s5_reply.addr; }
WASM_EXPORT uint32_t socks5_rep_port(void) { return (uint32_t)s5_reply.port; }
WASM_EXPORT uint32_t socks5_rep_wire_len(void) { return s5_reply.wire_len; }

/* ---- RFC 1928 section 7: UDP relay request header ---- */

WASM_EXPORT int32_t socks5_udp_is_standalone(BYTE frag) {
    return (frag == 0u) ? 1 : 0;
}

WASM_EXPORT uint32_t socks5_udp_frag_pos(BYTE frag) {
    return (uint32_t)(frag & 0x7Fu);
}

WASM_EXPORT int32_t socks5_udp_frag_is_end(BYTE frag) {
    return ((frag & 0x80u) != 0u) ? 1 : 0;
}

WASM_EXPORT int32_t socks5_encode_udp_header(BYTE *out, uint32_t out_cap,
                                             BYTE frag, BYTE atyp,
                                             const BYTE *addr, uint32_t addr_len,
                                             uint16_t port) {
    if (out == NULL || addr == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (out_cap < 4u) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }
    out[0] = 0x00u; /* RSV high */
    out[1] = 0x00u; /* RSV low */
    out[2] = frag;
    out[3] = atyp;
    return s5_encode_addr_port(out, out_cap, 4u, atyp, addr, addr_len, port);
}

WASM_EXPORT int32_t socks5_encode_udp_packet(BYTE *out, uint32_t out_cap,
                                             BYTE frag, BYTE atyp,
                                             const BYTE *addr, uint32_t addr_len,
                                             uint16_t port,
                                             const BYTE *payload, uint32_t payload_len) {
    int32_t hlen;
    if (payload_len > 0u && payload == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    hlen = socks5_encode_udp_header(out, out_cap, frag, atyp, addr, addr_len, port);
    if (hlen < 0) {
        return hlen;
    }
    if (payload_len > out_cap - (uint32_t)hlen) {
        return s5_set_err(SOCKS5_ERR_BUF_TOO_SMALL);
    }
    if (payload_len > 0u) {
        s5_copy(out + (uint32_t)hlen, payload, payload_len);
    }
    s5_last_error = SOCKS5_OK;
    return hlen + (int32_t)payload_len;
}

WASM_EXPORT int32_t socks5_decode_udp_header(const BYTE *in, uint32_t in_len,
                                             BYTE *out_frag, BYTE *out_atyp,
                                             BYTE *out_addr, uint32_t addr_cap,
                                             uint32_t *out_addr_len,
                                             uint16_t *out_port,
                                             uint32_t *out_payload_off,
                                             uint32_t *out_payload_len) {
    uint16_t rsv;
    BYTE frag;
    BYTE atyp;
    int32_t hlen;

    if (in == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    if (in_len < 4u) {
        return s5_set_err(SOCKS5_ERR_TRUNCATED);
    }
    rsv = s5_read_be16(in);
    if (rsv != 0u) {
        return s5_set_err(SOCKS5_ERR_BAD_RESERVED);
    }
    frag = in[2];
    atyp = in[3];
    hlen = s5_decode_addr_port(in, in_len, 4u, atyp, out_addr, addr_cap, out_addr_len, out_port);
    if (hlen < 0) {
        return hlen;
    }
    if (out_frag != NULL) *out_frag = frag;
    if (out_atyp != NULL) *out_atyp = atyp;
    if (out_payload_off != NULL) *out_payload_off = (uint32_t)hlen;
    if (out_payload_len != NULL) *out_payload_len = in_len - (uint32_t)hlen;
    return hlen;
}

WASM_EXPORT int32_t socks5_parse_udp_packet(const BYTE *in, uint32_t in_len) {
    BYTE frag = 0u;
    BYTE atyp = 0u;
    uint32_t addr_len = 0u;
    uint16_t port = 0u;
    uint32_t poff = 0u;
    uint32_t plen = 0u;
    int32_t hlen = socks5_decode_udp_header(in, in_len, &frag, &atyp,
                                            s5_udp.addr, 255u, &addr_len, &port,
                                            &poff, &plen);
    if (hlen < 0) {
        return hlen;
    }
    s5_udp.rsv = 0u;
    s5_udp.frag = frag;
    s5_udp.atyp = atyp;
    s5_udp.addr_len = (BYTE)addr_len;
    s5_udp.port = port;
    s5_udp.header_len = (uint32_t)hlen;
    s5_udp.payload_off = poff;
    s5_udp.payload_len = plen;
    return hlen;
}

WASM_EXPORT uint32_t socks5_udp_rsv(void) { return (uint32_t)s5_udp.rsv; }
WASM_EXPORT BYTE socks5_udp_frag(void) { return s5_udp.frag; }
WASM_EXPORT BYTE socks5_udp_atyp(void) { return s5_udp.atyp; }
WASM_EXPORT uint32_t socks5_udp_addr_len(void) { return (uint32_t)s5_udp.addr_len; }
WASM_EXPORT const BYTE *socks5_udp_addr_ptr(void) { return s5_udp.addr; }
WASM_EXPORT uint32_t socks5_udp_port(void) { return (uint32_t)s5_udp.port; }
WASM_EXPORT uint32_t socks5_udp_header_len(void) { return s5_udp.header_len; }
WASM_EXPORT uint32_t socks5_udp_payload_off(void) { return s5_udp.payload_off; }
WASM_EXPORT uint32_t socks5_udp_payload_len(void) { return s5_udp.payload_len; }

/* ---- Incremental stream frame length probe ---- */

static int32_t s5_probe_addr_port_len(const BYTE *in, uint32_t in_len, uint32_t offset) {
    BYTE atyp;
    if (in_len < offset) {
        return 0;
    }
    atyp = in[offset - 1u];
    if (atyp == SOCKS5_ATYP_IPV4) {
        return (int32_t)(offset + 4u + 2u);
    }
    if (atyp == SOCKS5_ATYP_IPV6) {
        return (int32_t)(offset + 16u + 2u);
    }
    if (atyp == SOCKS5_ATYP_DOMAIN) {
        uint32_t dlen;
        if (in_len <= offset) {
            return 0;
        }
        dlen = (uint32_t)in[offset];
        if (dlen < 1u) {
            return s5_set_err(SOCKS5_ERR_BAD_ADDR_LEN);
        }
        return (int32_t)(offset + 1u + dlen + 2u);
    }
    return s5_set_err(SOCKS5_ERR_BAD_ATYP);
}

/*
 * Returns:
 *   0  -> need more bytes
 *  >0  -> exact expected frame (or UDP header) length in bytes
 *  <0  -> protocol error
 */
WASM_EXPORT int32_t socks5_frame_expected_len(const BYTE *in, uint32_t in_len,
                                              uint32_t frame_kind) {
    if (in == NULL) {
        return s5_set_err(SOCKS5_ERR_NULL);
    }
    s5_last_error = SOCKS5_OK;
    switch (frame_kind) {
        case SOCKS5_FRAME_GREETING: {
            if (in_len < 1u) return 0;
            if (in[0] != SOCKS5_VERSION) return s5_set_err(SOCKS5_ERR_BAD_VERSION);
            if (in_len < 2u) return 0;
            if (in[1] < 1u) return s5_set_err(SOCKS5_ERR_BAD_NMETHODS);
            return (int32_t)(2u + (uint32_t)in[1]);
        }
        case SOCKS5_FRAME_METHOD_SELECT: {
            if (in_len < 1u) return 0;
            if (in[0] != SOCKS5_VERSION) return s5_set_err(SOCKS5_ERR_BAD_VERSION);
            return 2;
        }
        case SOCKS5_FRAME_AUTH_REQ: {
            uint32_t ulen;
            uint32_t plen;
            if (in_len < 1u) return 0;
            if (in[0] != SOCKS5_AUTH_USERPASS_VER) return s5_set_err(SOCKS5_ERR_BAD_VERSION);
            if (in_len < 2u) return 0;
            ulen = (uint32_t)in[1];
            if (ulen < 1u) return s5_set_err(SOCKS5_ERR_BAD_USER_LEN);
            if (in_len < 3u + ulen) return 0;
            plen = (uint32_t)in[2u + ulen];
            if (plen < 1u) return s5_set_err(SOCKS5_ERR_BAD_PASS_LEN);
            return (int32_t)(3u + ulen + plen);
        }
        case SOCKS5_FRAME_AUTH_RESP: {
            if (in_len < 1u) return 0;
            if (in[0] != SOCKS5_AUTH_USERPASS_VER) return s5_set_err(SOCKS5_ERR_BAD_VERSION);
            return 2;
        }
        case SOCKS5_FRAME_REQUEST: {
            if (in_len < 1u) return 0;
            if (in[0] != SOCKS5_VERSION) return s5_set_err(SOCKS5_ERR_BAD_VERSION);
            if (in_len < 2u) return 0;
            if (!socks5_is_valid_cmd(in[1])) return s5_set_err(SOCKS5_ERR_BAD_CMD);
            if (in_len < 3u) return 0;
            if (in[2] != 0x00u) return s5_set_err(SOCKS5_ERR_BAD_RESERVED);
            if (in_len < 4u) return 0;
            return s5_probe_addr_port_len(in, in_len, 4u);
        }
        case SOCKS5_FRAME_REPLY: {
            if (in_len < 1u) return 0;
            if (in[0] != SOCKS5_VERSION) return s5_set_err(SOCKS5_ERR_BAD_VERSION);
            if (in_len < 2u) return 0;
            if (!socks5_is_valid_rep(in[1])) return s5_set_err(SOCKS5_ERR_BAD_REP);
            if (in_len < 3u) return 0;
            if (in[2] != 0x00u) return s5_set_err(SOCKS5_ERR_BAD_RESERVED);
            if (in_len < 4u) return 0;
            return s5_probe_addr_port_len(in, in_len, 4u);
        }
        case SOCKS5_FRAME_UDP_HEADER: {
            if (in_len < 2u) return 0;
            if (s5_read_be16(in) != 0u) return s5_set_err(SOCKS5_ERR_BAD_RESERVED);
            if (in_len < 4u) return 0;
            return s5_probe_addr_port_len(in, in_len, 4u);
        }
        default:
            return s5_set_err(SOCKS5_ERR_BAD_ARG);
    }
}
