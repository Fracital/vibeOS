/*
 * Modern RFC 8415 DHCPv6 wire-format packet codec ported to standalone C
 * for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF RFC 8415 (Dynamic Host Configuration Protocol for IPv6 (DHCPv6)):
 *       Section 7.6:  Relay Agent / Server Message Format (34-byte header)
 *       Section 8:    Client / Server Message Format (4-byte header)
 *       Section 10:   Representation of Domain Names (RFC 1035 labels, no ptrs)
 *       Section 11:   DHCP Unique Identifier (DUID-LLT, EN, LL, UUID)
 *       Section 21.1: Format of DHCP Options (2B code, 2B length, data)
 *       Section 21.2: Client Identifier Option (1)
 *       Section 21.3: Server Identifier Option (2)
 *       Section 21.4: IA_NA Option (3)
 *       Section 21.5: IA_TA Option (4)
 *       Section 21.6: IA Address Option (5)
 *       Section 21.7: Option Request Option / ORO (6)
 *       Section 21.8: Preference Option (7)
 *       Section 21.9: Elapsed Time Option (8)
 *       Section 21.10: Relay Message Option (9)
 *       Section 21.13: Status Code Option (13)
 *       Section 21.14: Rapid Commit Option (14)
 *       Section 21.21: IA_PD Option (25)
 *       Section 21.22: IA Prefix Option (26)
 *   - IETF RFC 3646 (DNS Configuration options for DHCPv6):
 *       Section 3: DNS Recursive Name Server option (23)
 *       Section 4: Domain Search List option (24)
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

#define DHCPV6_ABI_VERSION          0x00010000u
#define DHCPV6_SCRATCH_SIZE         8192u
#define DHCPV6_MSG_BUF_SIZE         4096u
#define DHCPV6_STR_BUF_SIZE         512u
#define DHCPV6_TEST_BUF_SIZE        1024u

static BYTE g_dhcpv6_scratch[DHCPV6_SCRATCH_SIZE];
static BYTE g_dhcpv6_msg_buf[DHCPV6_MSG_BUF_SIZE];
static BYTE g_dhcpv6_str_buf[DHCPV6_STR_BUF_SIZE];
static BYTE g_dhcpv6_test_buf[DHCPV6_TEST_BUF_SIZE];
static BYTE g_dhcpv6_test_aux[DHCPV6_STR_BUF_SIZE];

/* ---- Status / error codes ---- */

#define DHCPV6_OK                   0
#define DHCPV6_DONE                 1
#define DHCPV6_ERR_INVALID          -1
#define DHCPV6_ERR_BUFFER_SMALL     -2
#define DHCPV6_ERR_TRUNCATED        -3
#define DHCPV6_ERR_BAD_TYPE         -4
#define DHCPV6_ERR_BAD_LENGTH       -5
#define DHCPV6_ERR_BAD_OPTION       -6
#define DHCPV6_ERR_BAD_DUID         -7
#define DHCPV6_ERR_BAD_HOP_COUNT    -8
#define DHCPV6_ERR_BAD_PREFIX_LEN   -9
#define DHCPV6_ERR_BAD_LIFETIME     -10
#define DHCPV6_ERR_BAD_DOMAIN       -11
#define DHCPV6_ERR_NOT_FOUND        -12
#define DHCPV6_ERR_OVERFLOW         -13
#define DHCPV6_ERR_MAX_DEPTH        -14

/* ---- RFC 8415 constants ---- */

#define DHCPV6_CS_HEADER_LEN        4u
#define DHCPV6_RELAY_HEADER_LEN     34u
#define DHCPV6_IPV6_ADDR_LEN        16u
#define DHCPV6_OPT_HEADER_LEN       4u
#define DHCPV6_HOP_COUNT_LIMIT      8u
#define DHCPV6_MAX_NEST_DEPTH       8u
#define DHCPV6_MAX_DUID_LEN         128u
#define DHCPV6_MAX_DOMAIN_LEN       255u
#define DHCPV6_MAX_LABEL_LEN        63u
#define DHCPV6_TX_ID_MASK           0x00FFFFFFu

/* Message types (RFC 8415 Section 7.3) */
#define DHCPV6_MSG_SOLICIT          1u
#define DHCPV6_MSG_ADVERTISE        2u
#define DHCPV6_MSG_REQUEST          3u
#define DHCPV6_MSG_CONFIRM          4u
#define DHCPV6_MSG_RENEW            5u
#define DHCPV6_MSG_REBIND           6u
#define DHCPV6_MSG_REPLY            7u
#define DHCPV6_MSG_RELEASE          8u
#define DHCPV6_MSG_DECLINE          9u
#define DHCPV6_MSG_RECONFIGURE      10u
#define DHCPV6_MSG_INFO_REQUEST     11u
#define DHCPV6_MSG_RELAY_FORW       12u
#define DHCPV6_MSG_RELAY_REPL       13u

/* Option codes (RFC 8415 Section 21 / RFC 3646) */
#define DHCPV6_OPT_CLIENTID         1u
#define DHCPV6_OPT_SERVERID         2u
#define DHCPV6_OPT_IA_NA            3u
#define DHCPV6_OPT_IA_TA            4u
#define DHCPV6_OPT_IAADDR           5u
#define DHCPV6_OPT_ORO              6u
#define DHCPV6_OPT_PREFERENCE       7u
#define DHCPV6_OPT_ELAPSED_TIME     8u
#define DHCPV6_OPT_RELAY_MSG        9u
#define DHCPV6_OPT_AUTH             11u
#define DHCPV6_OPT_UNICAST          12u
#define DHCPV6_OPT_STATUS_CODE      13u
#define DHCPV6_OPT_RAPID_COMMIT     14u
#define DHCPV6_OPT_USER_CLASS       15u
#define DHCPV6_OPT_VENDOR_CLASS     16u
#define DHCPV6_OPT_VENDOR_OPTS      17u
#define DHCPV6_OPT_INTERFACE_ID     18u
#define DHCPV6_OPT_RECONF_MSG       19u
#define DHCPV6_OPT_RECONF_ACCEPT    20u
#define DHCPV6_OPT_DNS_SERVERS      23u
#define DHCPV6_OPT_DOMAIN_LIST      24u
#define DHCPV6_OPT_IA_PD            25u
#define DHCPV6_OPT_IAPREFIX         26u

/* Option minimum/fixed lengths */
#define DHCPV6_IA_NA_HDR_LEN        12u
#define DHCPV6_IA_TA_HDR_LEN        4u
#define DHCPV6_IAADDR_HDR_LEN       24u
#define DHCPV6_IA_PD_HDR_LEN        12u
#define DHCPV6_IAPREFIX_HDR_LEN     25u
#define DHCPV6_PREF_LEN             1u
#define DHCPV6_ELAPSED_TIME_LEN     2u
#define DHCPV6_STATUS_HDR_LEN       2u
#define DHCPV6_RAPID_COMMIT_LEN     0u

/* DUID types (RFC 8415 Section 11) */
#define DHCPV6_DUID_LLT             1u
#define DHCPV6_DUID_EN              2u
#define DHCPV6_DUID_LL              3u
#define DHCPV6_DUID_UUID            4u
#define DHCPV6_DUID_UUID_LEN        18u

/* Status codes (RFC 8415 Section 21.13) */
#define DHCPV6_STATUS_SUCCESS       0u
#define DHCPV6_STATUS_UNSPEC_FAIL   1u
#define DHCPV6_STATUS_NO_ADDRS      2u
#define DHCPV6_STATUS_NO_BINDING    3u
#define DHCPV6_STATUS_NOT_ON_LINK   4u
#define DHCPV6_STATUS_USE_MULTICAST 5u
#define DHCPV6_STATUS_NO_PREFIX     6u

/* Summary bit flags */
#define DHCPV6_FLAG_CLIENTID        (1u << 0)
#define DHCPV6_FLAG_SERVERID        (1u << 1)
#define DHCPV6_FLAG_IA_NA           (1u << 2)
#define DHCPV6_FLAG_IA_TA           (1u << 3)
#define DHCPV6_FLAG_ORO             (1u << 4)
#define DHCPV6_FLAG_PREFERENCE      (1u << 5)
#define DHCPV6_FLAG_ELAPSED_TIME    (1u << 6)
#define DHCPV6_FLAG_RELAY_MSG       (1u << 7)
#define DHCPV6_FLAG_STATUS_CODE     (1u << 8)
#define DHCPV6_FLAG_RAPID_COMMIT    (1u << 9)
#define DHCPV6_FLAG_DNS_SERVERS     (1u << 10)
#define DHCPV6_FLAG_DOMAIN_LIST     (1u << 11)
#define DHCPV6_FLAG_IA_PD           (1u << 12)

/* ---- Internal freestanding helpers (no libc imports) ---- */

static INTERNAL void d6_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    if (!dst || !src) return;
    if (dst <= src || dst >= src + len) {
        for (i = 0; i < len; i++) {
            ((volatile BYTE *)dst)[i] = src[i];
        }
    } else {
        for (i = len; i > 0; i--) {
            ((volatile BYTE *)dst)[i - 1u] = src[i - 1u];
        }
    }
}

static INTERNAL void d6_zero(BYTE *dst, DWORD len) {
    DWORD i;
    if (!dst) return;
    for (i = 0; i < len; i++) {
        ((volatile BYTE *)dst)[i] = 0u;
    }
}

static INTERNAL int d6_eq(const BYTE *a, const BYTE *b, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        if (a[i] != b[i]) return 0;
    }
    return 1;
}

static INTERNAL DWORD d6_cstr_len(const char *s) {
    DWORD n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static INTERNAL DWORD d6_write_cstr(BYTE *out, DWORD out_cap, const char *s) {
    DWORD len = d6_cstr_len(s);
    DWORD i;
    if (!out || out_cap == 0) return 0;
    if (len >= out_cap) len = out_cap - 1u;
    for (i = 0; i < len; i++) {
        out[i] = (BYTE)s[i];
    }
    out[len] = 0u;
    return len;
}

static INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((DWORD)p[0] << 8) | (DWORD)p[1]);
}

static INTERNAL void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static INTERNAL DWORD read_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

static INTERNAL void write_be24(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 16) & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)(v & 0xFFu);
}

static INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           (DWORD)p[3];
}

static INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

/* ---- Module metadata and scratch buffer exports ---- */

WASM_EXPORT DWORD dhcpv6_abi_version(void) {
    return DHCPV6_ABI_VERSION;
}

WASM_EXPORT BYTE *dhcpv6_scratch_ptr(void) {
    return g_dhcpv6_scratch;
}

WASM_EXPORT DWORD dhcpv6_scratch_size(void) {
    return DHCPV6_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *dhcpv6_msg_buf_ptr(void) {
    return g_dhcpv6_msg_buf;
}

WASM_EXPORT DWORD dhcpv6_msg_buf_size(void) {
    return DHCPV6_MSG_BUF_SIZE;
}

WASM_EXPORT BYTE *dhcpv6_str_buf_ptr(void) {
    return g_dhcpv6_str_buf;
}

WASM_EXPORT DWORD dhcpv6_str_buf_size(void) {
    return DHCPV6_STR_BUF_SIZE;
}

/* ---- Name lookup helpers ---- */

static INTERNAL const char *msg_type_cstr(BYTE msg_type) {
    switch (msg_type) {
        case DHCPV6_MSG_SOLICIT:      return "SOLICIT";
        case DHCPV6_MSG_ADVERTISE:    return "ADVERTISE";
        case DHCPV6_MSG_REQUEST:      return "REQUEST";
        case DHCPV6_MSG_CONFIRM:      return "CONFIRM";
        case DHCPV6_MSG_RENEW:        return "RENEW";
        case DHCPV6_MSG_REBIND:       return "REBIND";
        case DHCPV6_MSG_REPLY:        return "REPLY";
        case DHCPV6_MSG_RELEASE:      return "RELEASE";
        case DHCPV6_MSG_DECLINE:      return "DECLINE";
        case DHCPV6_MSG_RECONFIGURE:  return "RECONFIGURE";
        case DHCPV6_MSG_INFO_REQUEST: return "INFORMATION-REQUEST";
        case DHCPV6_MSG_RELAY_FORW:   return "RELAY-FORW";
        case DHCPV6_MSG_RELAY_REPL:   return "RELAY-REPL";
        default:                      return "UNKNOWN";
    }
}

static INTERNAL const char *opt_code_cstr(WORD code) {
    switch (code) {
        case DHCPV6_OPT_CLIENTID:      return "CLIENTID";
        case DHCPV6_OPT_SERVERID:      return "SERVERID";
        case DHCPV6_OPT_IA_NA:         return "IA_NA";
        case DHCPV6_OPT_IA_TA:         return "IA_TA";
        case DHCPV6_OPT_IAADDR:        return "IAADDR";
        case DHCPV6_OPT_ORO:           return "ORO";
        case DHCPV6_OPT_PREFERENCE:    return "PREFERENCE";
        case DHCPV6_OPT_ELAPSED_TIME:  return "ELAPSED_TIME";
        case DHCPV6_OPT_RELAY_MSG:     return "RELAY_MSG";
        case DHCPV6_OPT_AUTH:          return "AUTH";
        case DHCPV6_OPT_UNICAST:       return "UNICAST";
        case DHCPV6_OPT_STATUS_CODE:   return "STATUS_CODE";
        case DHCPV6_OPT_RAPID_COMMIT:  return "RAPID_COMMIT";
        case DHCPV6_OPT_USER_CLASS:    return "USER_CLASS";
        case DHCPV6_OPT_VENDOR_CLASS:  return "VENDOR_CLASS";
        case DHCPV6_OPT_VENDOR_OPTS:   return "VENDOR_OPTS";
        case DHCPV6_OPT_INTERFACE_ID:  return "INTERFACE_ID";
        case DHCPV6_OPT_RECONF_MSG:    return "RECONF_MSG";
        case DHCPV6_OPT_RECONF_ACCEPT: return "RECONF_ACCEPT";
        case DHCPV6_OPT_DNS_SERVERS:   return "DNS_SERVERS";
        case DHCPV6_OPT_DOMAIN_LIST:   return "DOMAIN_LIST";
        case DHCPV6_OPT_IA_PD:         return "IA_PD";
        case DHCPV6_OPT_IAPREFIX:      return "IAPREFIX";
        default:                       return "UNKNOWN";
    }
}

static INTERNAL const char *duid_type_cstr(WORD duid_type) {
    switch (duid_type) {
        case DHCPV6_DUID_LLT:  return "DUID-LLT";
        case DHCPV6_DUID_EN:   return "DUID-EN";
        case DHCPV6_DUID_LL:   return "DUID-LL";
        case DHCPV6_DUID_UUID: return "DUID-UUID";
        default:               return "UNKNOWN";
    }
}

static INTERNAL const char *status_code_cstr(WORD status) {
    switch (status) {
        case DHCPV6_STATUS_SUCCESS:       return "Success";
        case DHCPV6_STATUS_UNSPEC_FAIL:   return "UnspecFail";
        case DHCPV6_STATUS_NO_ADDRS:      return "NoAddrsAvail";
        case DHCPV6_STATUS_NO_BINDING:    return "NoBinding";
        case DHCPV6_STATUS_NOT_ON_LINK:   return "NotOnLink";
        case DHCPV6_STATUS_USE_MULTICAST: return "UseMulticast";
        case DHCPV6_STATUS_NO_PREFIX:     return "NoPrefixAvail";
        default:                          return "Unknown";
    }
}

WASM_EXPORT DWORD dhcpv6_msg_type_name(BYTE msg_type, BYTE *out, DWORD out_cap) {
    if (!out || out_cap == 0) {
        return d6_write_cstr(g_dhcpv6_str_buf, DHCPV6_STR_BUF_SIZE, msg_type_cstr(msg_type));
    }
    return d6_write_cstr(out, out_cap, msg_type_cstr(msg_type));
}

WASM_EXPORT DWORD dhcpv6_opt_name(WORD code, BYTE *out, DWORD out_cap) {
    if (!out || out_cap == 0) {
        return d6_write_cstr(g_dhcpv6_str_buf, DHCPV6_STR_BUF_SIZE, opt_code_cstr(code));
    }
    return d6_write_cstr(out, out_cap, opt_code_cstr(code));
}

WASM_EXPORT DWORD dhcpv6_duid_type_name(WORD duid_type, BYTE *out, DWORD out_cap) {
    if (!out || out_cap == 0) {
        return d6_write_cstr(g_dhcpv6_str_buf, DHCPV6_STR_BUF_SIZE, duid_type_cstr(duid_type));
    }
    return d6_write_cstr(out, out_cap, duid_type_cstr(duid_type));
}

WASM_EXPORT DWORD dhcpv6_status_code_name(WORD status, BYTE *out, DWORD out_cap) {
    if (!out || out_cap == 0) {
        return d6_write_cstr(g_dhcpv6_str_buf, DHCPV6_STR_BUF_SIZE, status_code_cstr(status));
    }
    return d6_write_cstr(out, out_cap, status_code_cstr(status));
}

WASM_EXPORT DWORD dhcpv6_is_valid_msg_type(BYTE msg_type) {
    return (msg_type >= DHCPV6_MSG_SOLICIT && msg_type <= DHCPV6_MSG_RELAY_REPL) ? 1u : 0u;
}

WASM_EXPORT DWORD dhcpv6_is_relay_type(BYTE msg_type) {
    return (msg_type == DHCPV6_MSG_RELAY_FORW || msg_type == DHCPV6_MSG_RELAY_REPL) ? 1u : 0u;
}

/* ---- Message header encode / decode (4B client/server) ---- */

/*
 * Encodes a 4-byte DHCPv6 client/server header: [msg_type:1][tx_id:3].
 * Returns DHCPV6_CS_HEADER_LEN (4) on success, or negative error code.
 */
WASM_EXPORT LONG dhcpv6_encode_header(BYTE *buf, DWORD cap, BYTE msg_type, DWORD tx_id) {
    if (!buf) return DHCPV6_ERR_INVALID;
    if (cap < DHCPV6_CS_HEADER_LEN) return DHCPV6_ERR_BUFFER_SMALL;
    if (msg_type < DHCPV6_MSG_SOLICIT || msg_type > DHCPV6_MSG_INFO_REQUEST) {
        return DHCPV6_ERR_BAD_TYPE;
    }
    if ((tx_id & ~DHCPV6_TX_ID_MASK) != 0u) {
        return DHCPV6_ERR_INVALID;
    }
    buf[0] = msg_type;
    write_be24(buf + 1u, tx_id);
    return (LONG)DHCPV6_CS_HEADER_LEN;
}

/*
 * Decodes a 4-byte DHCPv6 client/server header.
 * out_msg_type (optional BYTE*), out_tx_id (optional DWORD*).
 * Returns DHCPV6_CS_HEADER_LEN (4) on success, or negative error code.
 */
WASM_EXPORT LONG dhcpv6_decode_header(const BYTE *buf, DWORD len,
                                      BYTE *out_msg_type, DWORD *out_tx_id) {
    BYTE msg_type;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (len < DHCPV6_CS_HEADER_LEN) return DHCPV6_ERR_TRUNCATED;
    msg_type = buf[0];
    if (msg_type < DHCPV6_MSG_SOLICIT || msg_type > DHCPV6_MSG_INFO_REQUEST) {
        return DHCPV6_ERR_BAD_TYPE;
    }
    if (out_msg_type) *out_msg_type = msg_type;
    if (out_tx_id) *out_tx_id = read_be24(buf + 1u);
    return (LONG)DHCPV6_CS_HEADER_LEN;
}

/* ---- Relay header encode / decode (34B relay-forw / relay-repl) ---- */

/*
 * Encodes a 34-byte DHCPv6 relay header:
 *   [msg_type:1][hop_count:1][link_address:16][peer_address:16]
 * Returns DHCPV6_RELAY_HEADER_LEN (34) on success, or negative error code.
 */
WASM_EXPORT LONG dhcpv6_encode_relay_header(BYTE *buf, DWORD cap,
                                            BYTE msg_type, BYTE hop_count,
                                            const BYTE *link_addr,
                                            const BYTE *peer_addr) {
    if (!buf || !link_addr || !peer_addr) return DHCPV6_ERR_INVALID;
    if (cap < DHCPV6_RELAY_HEADER_LEN) return DHCPV6_ERR_BUFFER_SMALL;
    if (!dhcpv6_is_relay_type(msg_type)) return DHCPV6_ERR_BAD_TYPE;
    buf[0] = msg_type;
    buf[1] = hop_count;
    d6_copy(buf + 2u, link_addr, DHCPV6_IPV6_ADDR_LEN);
    d6_copy(buf + 18u, peer_addr, DHCPV6_IPV6_ADDR_LEN);
    return (LONG)DHCPV6_RELAY_HEADER_LEN;
}

/*
 * Decodes a 34-byte DHCPv6 relay header.
 * Returns DHCPV6_RELAY_HEADER_LEN (34) on success, or negative error code.
 */
WASM_EXPORT LONG dhcpv6_decode_relay_header(const BYTE *buf, DWORD len,
                                            BYTE *out_msg_type, BYTE *out_hop_count,
                                            BYTE *out_link_addr, BYTE *out_peer_addr) {
    BYTE msg_type;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (len < DHCPV6_RELAY_HEADER_LEN) return DHCPV6_ERR_TRUNCATED;
    msg_type = buf[0];
    if (!dhcpv6_is_relay_type(msg_type)) return DHCPV6_ERR_BAD_TYPE;
    if (out_msg_type) *out_msg_type = msg_type;
    if (out_hop_count) *out_hop_count = buf[1];
    if (out_link_addr) d6_copy(out_link_addr, buf + 2u, DHCPV6_IPV6_ADDR_LEN);
    if (out_peer_addr) d6_copy(out_peer_addr, buf + 18u, DHCPV6_IPV6_ADDR_LEN);
    return (LONG)DHCPV6_RELAY_HEADER_LEN;
}

WASM_EXPORT DWORD dhcpv6_relay_hop_ok(BYTE hop_count) {
    return (hop_count <= DHCPV6_HOP_COUNT_LIMIT) ? 1u : 0u;
}

/* ---- Generic TLV option walker / builder ---- */

/*
 * Walks one DHCPv6 TLV option starting at offset `off` inside [0, len).
 * Writes option code, payload offset, payload length, and next offset.
 * Returns DHCPV6_OK (0) on an option, DHCPV6_DONE (1) at exact end,
 * or negative error code if truncated/corrupt.
 */
WASM_EXPORT LONG dhcpv6_opt_next(const BYTE *buf, DWORD len, DWORD off,
                                 WORD *out_code, DWORD *out_data_off,
                                 WORD *out_data_len, DWORD *out_next_off) {
    WORD code;
    WORD opt_len;
    DWORD data_off;
    DWORD next_off;

    if (!buf) return DHCPV6_ERR_INVALID;
    if (off == len) return DHCPV6_DONE;
    if (off > len) return DHCPV6_ERR_INVALID;
    if (len - off < DHCPV6_OPT_HEADER_LEN) return DHCPV6_ERR_TRUNCATED;

    code = read_be16(buf + off);
    opt_len = read_be16(buf + off + 2u);
    data_off = off + DHCPV6_OPT_HEADER_LEN;
    if ((DWORD)opt_len > len - data_off) return DHCPV6_ERR_TRUNCATED;
    next_off = data_off + (DWORD)opt_len;

    if (out_code) *out_code = code;
    if (out_data_off) *out_data_off = data_off;
    if (out_data_len) *out_data_len = opt_len;
    if (out_next_off) *out_next_off = next_off;
    return DHCPV6_OK;
}

/*
 * Finds the first option with `target_code` starting at `start_off`.
 * Returns DHCPV6_OK (0) if found, DHCPV6_ERR_NOT_FOUND (-12) if absent,
 * or negative error on malformed TLV framing.
 */
WASM_EXPORT LONG dhcpv6_opt_find(const BYTE *buf, DWORD len, DWORD start_off,
                                 WORD target_code, DWORD *out_data_off,
                                 WORD *out_data_len) {
    DWORD off = start_off;
    for (;;) {
        WORD code = 0;
        DWORD data_off = 0;
        WORD opt_len = 0;
        DWORD next_off = 0;
        LONG rc = dhcpv6_opt_next(buf, len, off, &code, &data_off, &opt_len, &next_off);
        if (rc == DHCPV6_DONE) return DHCPV6_ERR_NOT_FOUND;
        if (rc < 0) return rc;
        if (code == target_code) {
            if (out_data_off) *out_data_off = data_off;
            if (out_data_len) *out_data_len = opt_len;
            return DHCPV6_OK;
        }
        off = next_off;
    }
}

/*
 * Counts TLV options from `start_off` to `len`.
 * Returns count >= 0 on valid framing, or negative error code.
 */
WASM_EXPORT LONG dhcpv6_opt_count(const BYTE *buf, DWORD len, DWORD start_off) {
    DWORD off = start_off;
    DWORD count = 0;
    for (;;) {
        DWORD next_off = 0;
        LONG rc = dhcpv6_opt_next(buf, len, off, NULL, NULL, NULL, &next_off);
        if (rc == DHCPV6_DONE) return (LONG)count;
        if (rc < 0) return rc;
        count++;
        off = next_off;
    }
}

/*
 * Appends a generic TLV option at offset `off` inside a buffer of capacity `cap`.
 * Returns new end offset on success, or negative error code.
 */
WASM_EXPORT LONG dhcpv6_opt_append(BYTE *buf, DWORD cap, DWORD off,
                                   WORD code, const BYTE *data, DWORD data_len) {
    DWORD needed;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (data_len > 0xFFFFu) return DHCPV6_ERR_BAD_LENGTH;
    if (data_len > 0u && !data) return DHCPV6_ERR_INVALID;
    if (off > cap) return DHCPV6_ERR_INVALID;
    needed = DHCPV6_OPT_HEADER_LEN + data_len;
    if (needed > cap - off) return DHCPV6_ERR_BUFFER_SMALL;

    write_be16(buf + off, code);
    write_be16(buf + off + 2u, (WORD)data_len);
    if (data_len > 0u) {
        d6_copy(buf + off + DHCPV6_OPT_HEADER_LEN, data, data_len);
    }
    return (LONG)(off + needed);
}

/*
 * Patches an already-written TLV option's 16-bit length field after writing
 * nested sub-options. `opt_off` is the start of the 4-byte option header;
 * `end_off` is the current write cursor after the option payload.
 * Returns `end_off` on success, or negative error code.
 */
WASM_EXPORT LONG dhcpv6_opt_patch_len(BYTE *buf, DWORD cap, DWORD opt_off, DWORD end_off) {
    DWORD payload_len;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (opt_off + DHCPV6_OPT_HEADER_LEN > end_off || end_off > cap) {
        return DHCPV6_ERR_INVALID;
    }
    payload_len = end_off - (opt_off + DHCPV6_OPT_HEADER_LEN);
    if (payload_len > 0xFFFFu) return DHCPV6_ERR_OVERFLOW;
    write_be16(buf + opt_off + 2u, (WORD)payload_len);
    return (LONG)end_off;
}

/* ---- DUID parser and builder (RFC 8415 Section 11) ---- */

/*
 * Validates a raw DUID buffer per RFC 8415 Section 11.
 * Returns DHCPV6_OK (0) if valid, or DHCPV6_ERR_BAD_DUID (-7).
 */
WASM_EXPORT LONG dhcpv6_duid_validate(const BYTE *buf, DWORD len) {
    WORD dtype;
    if (!buf || len < 2u || len > DHCPV6_MAX_DUID_LEN) return DHCPV6_ERR_BAD_DUID;
    dtype = read_be16(buf);
    switch (dtype) {
        case DHCPV6_DUID_LLT:
            /* [type:2][hw_type:2][time:4][ll_addr>=1] */
            return (len >= 9u) ? DHCPV6_OK : DHCPV6_ERR_BAD_DUID;
        case DHCPV6_DUID_EN:
            /* [type:2][enterprise:4][identifier>=1] */
            return (len >= 7u) ? DHCPV6_OK : DHCPV6_ERR_BAD_DUID;
        case DHCPV6_DUID_LL:
            /* [type:2][hw_type:2][ll_addr>=1] */
            return (len >= 5u) ? DHCPV6_OK : DHCPV6_ERR_BAD_DUID;
        case DHCPV6_DUID_UUID:
            /* [type:2][uuid:16] */
            return (len == DHCPV6_DUID_UUID_LEN) ? DHCPV6_OK : DHCPV6_ERR_BAD_DUID;
        default:
            return DHCPV6_ERR_BAD_DUID;
    }
}

/* Returns DUID type (1..4, or any 16-bit value) or negative error if < 2 bytes. */
WASM_EXPORT LONG dhcpv6_duid_get_type(const BYTE *buf, DWORD len) {
    if (!buf || len < 2u) return DHCPV6_ERR_BAD_DUID;
    return (LONG)read_be16(buf);
}

/* DUID-LLT (type 1): [1:2][hw_type:2][time:4][ll_addr:ll_len] */
WASM_EXPORT LONG dhcpv6_duid_build_llt(BYTE *buf, DWORD cap, WORD hw_type,
                                       DWORD time_sec, const BYTE *ll_addr, DWORD ll_len) {
    DWORD total;
    if (!buf || !ll_addr || ll_len == 0u) return DHCPV6_ERR_INVALID;
    total = 8u + ll_len;
    if (total > DHCPV6_MAX_DUID_LEN) return DHCPV6_ERR_BAD_DUID;
    if (total > cap) return DHCPV6_ERR_BUFFER_SMALL;
    write_be16(buf, DHCPV6_DUID_LLT);
    write_be16(buf + 2u, hw_type);
    write_be32(buf + 4u, time_sec);
    d6_copy(buf + 8u, ll_addr, ll_len);
    return (LONG)total;
}

WASM_EXPORT LONG dhcpv6_duid_parse_llt(const BYTE *buf, DWORD len,
                                       WORD *out_hw_type, DWORD *out_time,
                                       DWORD *out_ll_off, DWORD *out_ll_len) {
    if (!buf || len < 9u || len > DHCPV6_MAX_DUID_LEN) return DHCPV6_ERR_BAD_DUID;
    if (read_be16(buf) != DHCPV6_DUID_LLT) return DHCPV6_ERR_BAD_DUID;
    if (out_hw_type) *out_hw_type = read_be16(buf + 2u);
    if (out_time) *out_time = read_be32(buf + 4u);
    if (out_ll_off) *out_ll_off = 8u;
    if (out_ll_len) *out_ll_len = len - 8u;
    return DHCPV6_OK;
}

/* DUID-EN (type 2): [2:2][enterprise_num:4][identifier:id_len] */
WASM_EXPORT LONG dhcpv6_duid_build_en(BYTE *buf, DWORD cap, DWORD enterprise_num,
                                      const BYTE *id_data, DWORD id_len) {
    DWORD total;
    if (!buf || !id_data || id_len == 0u) return DHCPV6_ERR_INVALID;
    total = 6u + id_len;
    if (total > DHCPV6_MAX_DUID_LEN) return DHCPV6_ERR_BAD_DUID;
    if (total > cap) return DHCPV6_ERR_BUFFER_SMALL;
    write_be16(buf, DHCPV6_DUID_EN);
    write_be32(buf + 2u, enterprise_num);
    d6_copy(buf + 6u, id_data, id_len);
    return (LONG)total;
}

WASM_EXPORT LONG dhcpv6_duid_parse_en(const BYTE *buf, DWORD len,
                                      DWORD *out_enterprise,
                                      DWORD *out_id_off, DWORD *out_id_len) {
    if (!buf || len < 7u || len > DHCPV6_MAX_DUID_LEN) return DHCPV6_ERR_BAD_DUID;
    if (read_be16(buf) != DHCPV6_DUID_EN) return DHCPV6_ERR_BAD_DUID;
    if (out_enterprise) *out_enterprise = read_be32(buf + 2u);
    if (out_id_off) *out_id_off = 6u;
    if (out_id_len) *out_id_len = len - 6u;
    return DHCPV6_OK;
}

/* DUID-LL (type 3): [3:2][hw_type:2][ll_addr:ll_len] */
WASM_EXPORT LONG dhcpv6_duid_build_ll(BYTE *buf, DWORD cap, WORD hw_type,
                                      const BYTE *ll_addr, DWORD ll_len) {
    DWORD total;
    if (!buf || !ll_addr || ll_len == 0u) return DHCPV6_ERR_INVALID;
    total = 4u + ll_len;
    if (total > DHCPV6_MAX_DUID_LEN) return DHCPV6_ERR_BAD_DUID;
    if (total > cap) return DHCPV6_ERR_BUFFER_SMALL;
    write_be16(buf, DHCPV6_DUID_LL);
    write_be16(buf + 2u, hw_type);
    d6_copy(buf + 4u, ll_addr, ll_len);
    return (LONG)total;
}

WASM_EXPORT LONG dhcpv6_duid_parse_ll(const BYTE *buf, DWORD len,
                                      WORD *out_hw_type,
                                      DWORD *out_ll_off, DWORD *out_ll_len) {
    if (!buf || len < 5u || len > DHCPV6_MAX_DUID_LEN) return DHCPV6_ERR_BAD_DUID;
    if (read_be16(buf) != DHCPV6_DUID_LL) return DHCPV6_ERR_BAD_DUID;
    if (out_hw_type) *out_hw_type = read_be16(buf + 2u);
    if (out_ll_off) *out_ll_off = 4u;
    if (out_ll_len) *out_ll_len = len - 4u;
    return DHCPV6_OK;
}

/* DUID-UUID (type 4): [4:2][uuid:16] */
WASM_EXPORT LONG dhcpv6_duid_build_uuid(BYTE *buf, DWORD cap, const BYTE *uuid16) {
    if (!buf || !uuid16) return DHCPV6_ERR_INVALID;
    if (cap < DHCPV6_DUID_UUID_LEN) return DHCPV6_ERR_BUFFER_SMALL;
    write_be16(buf, DHCPV6_DUID_UUID);
    d6_copy(buf + 2u, uuid16, 16u);
    return (LONG)DHCPV6_DUID_UUID_LEN;
}

WASM_EXPORT LONG dhcpv6_duid_parse_uuid(const BYTE *buf, DWORD len, BYTE *out_uuid16) {
    if (!buf || len != DHCPV6_DUID_UUID_LEN) return DHCPV6_ERR_BAD_DUID;
    if (read_be16(buf) != DHCPV6_DUID_UUID) return DHCPV6_ERR_BAD_DUID;
    if (out_uuid16) d6_copy(out_uuid16, buf + 2u, 16u);
    return DHCPV6_OK;
}

/* ---- Specialized option builders and decoders ---- */

/* Client ID (1) / Server ID (2) */
WASM_EXPORT LONG dhcpv6_opt_append_clientid(BYTE *buf, DWORD cap, DWORD off,
                                            const BYTE *duid, DWORD duid_len) {
    LONG rc = dhcpv6_duid_validate(duid, duid_len);
    if (rc < 0) return rc;
    return dhcpv6_opt_append(buf, cap, off, DHCPV6_OPT_CLIENTID, duid, duid_len);
}

WASM_EXPORT LONG dhcpv6_opt_append_serverid(BYTE *buf, DWORD cap, DWORD off,
                                            const BYTE *duid, DWORD duid_len) {
    LONG rc = dhcpv6_duid_validate(duid, duid_len);
    if (rc < 0) return rc;
    return dhcpv6_opt_append(buf, cap, off, DHCPV6_OPT_SERVERID, duid, duid_len);
}

/* IA_NA (3): [code=3:2][len:2][IAID:4][T1:4][T2:4][sub-options...] */
WASM_EXPORT LONG dhcpv6_opt_append_ia_na(BYTE *buf, DWORD cap, DWORD off,
                                         DWORD iaid, DWORD t1, DWORD t2,
                                         const BYTE *sub_opts, DWORD sub_len) {
    DWORD payload_len = DHCPV6_IA_NA_HDR_LEN + sub_len;
    DWORD needed = DHCPV6_OPT_HEADER_LEN + payload_len;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (sub_len > 0u && !sub_opts) return DHCPV6_ERR_INVALID;
    if (payload_len > 0xFFFFu) return DHCPV6_ERR_BAD_LENGTH;
    if (off > cap || needed > cap - off) return DHCPV6_ERR_BUFFER_SMALL;

    write_be16(buf + off, DHCPV6_OPT_IA_NA);
    write_be16(buf + off + 2u, (WORD)payload_len);
    write_be32(buf + off + 4u, iaid);
    write_be32(buf + off + 8u, t1);
    write_be32(buf + off + 12u, t2);
    if (sub_len > 0u) {
        d6_copy(buf + off + 16u, sub_opts, sub_len);
    }
    return (LONG)(off + needed);
}

WASM_EXPORT LONG dhcpv6_opt_decode_ia_na(const BYTE *data, DWORD data_len,
                                         DWORD *out_iaid, DWORD *out_t1, DWORD *out_t2,
                                         DWORD *out_sub_off, DWORD *out_sub_len) {
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len < DHCPV6_IA_NA_HDR_LEN) return DHCPV6_ERR_BAD_LENGTH;
    if (out_iaid) *out_iaid = read_be32(data);
    if (out_t1) *out_t1 = read_be32(data + 4u);
    if (out_t2) *out_t2 = read_be32(data + 8u);
    if (out_sub_off) *out_sub_off = DHCPV6_IA_NA_HDR_LEN;
    if (out_sub_len) *out_sub_len = data_len - DHCPV6_IA_NA_HDR_LEN;
    return DHCPV6_OK;
}

/* IA_TA (4): [code=4:2][len:2][IAID:4][sub-options...] */
WASM_EXPORT LONG dhcpv6_opt_append_ia_ta(BYTE *buf, DWORD cap, DWORD off,
                                         DWORD iaid, const BYTE *sub_opts, DWORD sub_len) {
    DWORD payload_len = DHCPV6_IA_TA_HDR_LEN + sub_len;
    DWORD needed = DHCPV6_OPT_HEADER_LEN + payload_len;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (sub_len > 0u && !sub_opts) return DHCPV6_ERR_INVALID;
    if (payload_len > 0xFFFFu) return DHCPV6_ERR_BAD_LENGTH;
    if (off > cap || needed > cap - off) return DHCPV6_ERR_BUFFER_SMALL;

    write_be16(buf + off, DHCPV6_OPT_IA_TA);
    write_be16(buf + off + 2u, (WORD)payload_len);
    write_be32(buf + off + 4u, iaid);
    if (sub_len > 0u) {
        d6_copy(buf + off + 8u, sub_opts, sub_len);
    }
    return (LONG)(off + needed);
}

WASM_EXPORT LONG dhcpv6_opt_decode_ia_ta(const BYTE *data, DWORD data_len,
                                         DWORD *out_iaid,
                                         DWORD *out_sub_off, DWORD *out_sub_len) {
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len < DHCPV6_IA_TA_HDR_LEN) return DHCPV6_ERR_BAD_LENGTH;
    if (out_iaid) *out_iaid = read_be32(data);
    if (out_sub_off) *out_sub_off = DHCPV6_IA_TA_HDR_LEN;
    if (out_sub_len) *out_sub_len = data_len - DHCPV6_IA_TA_HDR_LEN;
    return DHCPV6_OK;
}

/* IAADDR (5): [code=5:2][len:2][IPv6:16][preferred:4][valid:4][sub-options...] */
WASM_EXPORT LONG dhcpv6_opt_append_iaaddr(BYTE *buf, DWORD cap, DWORD off,
                                          const BYTE *ipv6_addr,
                                          DWORD preferred_life, DWORD valid_life,
                                          const BYTE *sub_opts, DWORD sub_len) {
    DWORD payload_len = DHCPV6_IAADDR_HDR_LEN + sub_len;
    DWORD needed = DHCPV6_OPT_HEADER_LEN + payload_len;
    if (!buf || !ipv6_addr) return DHCPV6_ERR_INVALID;
    if (sub_len > 0u && !sub_opts) return DHCPV6_ERR_INVALID;
    if (payload_len > 0xFFFFu) return DHCPV6_ERR_BAD_LENGTH;
    if (off > cap || needed > cap - off) return DHCPV6_ERR_BUFFER_SMALL;
    if (preferred_life > valid_life) return DHCPV6_ERR_BAD_LIFETIME;

    write_be16(buf + off, DHCPV6_OPT_IAADDR);
    write_be16(buf + off + 2u, (WORD)payload_len);
    d6_copy(buf + off + 4u, ipv6_addr, DHCPV6_IPV6_ADDR_LEN);
    write_be32(buf + off + 20u, preferred_life);
    write_be32(buf + off + 24u, valid_life);
    if (sub_len > 0u) {
        d6_copy(buf + off + 28u, sub_opts, sub_len);
    }
    return (LONG)(off + needed);
}

WASM_EXPORT LONG dhcpv6_opt_decode_iaaddr(const BYTE *data, DWORD data_len,
                                          BYTE *out_ipv6,
                                          DWORD *out_preferred, DWORD *out_valid,
                                          DWORD *out_sub_off, DWORD *out_sub_len) {
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len < DHCPV6_IAADDR_HDR_LEN) return DHCPV6_ERR_BAD_LENGTH;
    if (out_ipv6) d6_copy(out_ipv6, data, DHCPV6_IPV6_ADDR_LEN);
    if (out_preferred) *out_preferred = read_be32(data + 16u);
    if (out_valid) *out_valid = read_be32(data + 20u);
    if (out_sub_off) *out_sub_off = DHCPV6_IAADDR_HDR_LEN;
    if (out_sub_len) *out_sub_len = data_len - DHCPV6_IAADDR_HDR_LEN;
    return DHCPV6_OK;
}

/* IA_PD (25): [code=25:2][len:2][IAID:4][T1:4][T2:4][sub-options...] */
WASM_EXPORT LONG dhcpv6_opt_append_ia_pd(BYTE *buf, DWORD cap, DWORD off,
                                         DWORD iaid, DWORD t1, DWORD t2,
                                         const BYTE *sub_opts, DWORD sub_len) {
    DWORD payload_len = DHCPV6_IA_PD_HDR_LEN + sub_len;
    DWORD needed = DHCPV6_OPT_HEADER_LEN + payload_len;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (sub_len > 0u && !sub_opts) return DHCPV6_ERR_INVALID;
    if (payload_len > 0xFFFFu) return DHCPV6_ERR_BAD_LENGTH;
    if (off > cap || needed > cap - off) return DHCPV6_ERR_BUFFER_SMALL;

    write_be16(buf + off, DHCPV6_OPT_IA_PD);
    write_be16(buf + off + 2u, (WORD)payload_len);
    write_be32(buf + off + 4u, iaid);
    write_be32(buf + off + 8u, t1);
    write_be32(buf + off + 12u, t2);
    if (sub_len > 0u) {
        d6_copy(buf + off + 16u, sub_opts, sub_len);
    }
    return (LONG)(off + needed);
}

WASM_EXPORT LONG dhcpv6_opt_decode_ia_pd(const BYTE *data, DWORD data_len,
                                         DWORD *out_iaid, DWORD *out_t1, DWORD *out_t2,
                                         DWORD *out_sub_off, DWORD *out_sub_len) {
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len < DHCPV6_IA_PD_HDR_LEN) return DHCPV6_ERR_BAD_LENGTH;
    if (out_iaid) *out_iaid = read_be32(data);
    if (out_t1) *out_t1 = read_be32(data + 4u);
    if (out_t2) *out_t2 = read_be32(data + 8u);
    if (out_sub_off) *out_sub_off = DHCPV6_IA_PD_HDR_LEN;
    if (out_sub_len) *out_sub_len = data_len - DHCPV6_IA_PD_HDR_LEN;
    return DHCPV6_OK;
}

/* IAPREFIX (26): [code=26:2][len:2][preferred:4][valid:4][prefix_len:1][prefix:16][sub...] */
WASM_EXPORT LONG dhcpv6_opt_append_iaprefix(BYTE *buf, DWORD cap, DWORD off,
                                            DWORD preferred_life, DWORD valid_life,
                                            BYTE prefix_len, const BYTE *prefix_ipv6,
                                            const BYTE *sub_opts, DWORD sub_len) {
    DWORD payload_len = DHCPV6_IAPREFIX_HDR_LEN + sub_len;
    DWORD needed = DHCPV6_OPT_HEADER_LEN + payload_len;
    if (!buf || !prefix_ipv6) return DHCPV6_ERR_INVALID;
    if (sub_len > 0u && !sub_opts) return DHCPV6_ERR_INVALID;
    if (prefix_len > 128u) return DHCPV6_ERR_BAD_PREFIX_LEN;
    if (preferred_life > valid_life) return DHCPV6_ERR_BAD_LIFETIME;
    if (payload_len > 0xFFFFu) return DHCPV6_ERR_BAD_LENGTH;
    if (off > cap || needed > cap - off) return DHCPV6_ERR_BUFFER_SMALL;

    write_be16(buf + off, DHCPV6_OPT_IAPREFIX);
    write_be16(buf + off + 2u, (WORD)payload_len);
    write_be32(buf + off + 4u, preferred_life);
    write_be32(buf + off + 8u, valid_life);
    buf[off + 12u] = prefix_len;
    d6_copy(buf + off + 13u, prefix_ipv6, DHCPV6_IPV6_ADDR_LEN);
    if (sub_len > 0u) {
        d6_copy(buf + off + 29u, sub_opts, sub_len);
    }
    return (LONG)(off + needed);
}

WASM_EXPORT LONG dhcpv6_opt_decode_iaprefix(const BYTE *data, DWORD data_len,
                                            DWORD *out_preferred, DWORD *out_valid,
                                            BYTE *out_prefix_len, BYTE *out_prefix_ipv6,
                                            DWORD *out_sub_off, DWORD *out_sub_len) {
    BYTE plen;
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len < DHCPV6_IAPREFIX_HDR_LEN) return DHCPV6_ERR_BAD_LENGTH;
    plen = data[8];
    if (plen > 128u) return DHCPV6_ERR_BAD_PREFIX_LEN;
    if (out_preferred) *out_preferred = read_be32(data);
    if (out_valid) *out_valid = read_be32(data + 4u);
    if (out_prefix_len) *out_prefix_len = plen;
    if (out_prefix_ipv6) d6_copy(out_prefix_ipv6, data + 9u, DHCPV6_IPV6_ADDR_LEN);
    if (out_sub_off) *out_sub_off = DHCPV6_IAPREFIX_HDR_LEN;
    if (out_sub_len) *out_sub_len = data_len - DHCPV6_IAPREFIX_HDR_LEN;
    return DHCPV6_OK;
}

/* ORO (6): sequence of 16-bit big-endian requested option codes */
WASM_EXPORT LONG dhcpv6_opt_append_oro(BYTE *buf, DWORD cap, DWORD off,
                                       const WORD *codes, DWORD count) {
    DWORD payload_len;
    DWORD needed;
    DWORD i;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (count > 0u && !codes) return DHCPV6_ERR_INVALID;
    if (count > 0x7FFFu) return DHCPV6_ERR_BAD_LENGTH;
    payload_len = count * 2u;
    needed = DHCPV6_OPT_HEADER_LEN + payload_len;
    if (off > cap || needed > cap - off) return DHCPV6_ERR_BUFFER_SMALL;

    write_be16(buf + off, DHCPV6_OPT_ORO);
    write_be16(buf + off + 2u, (WORD)payload_len);
    for (i = 0; i < count; i++) {
        write_be16(buf + off + 4u + i * 2u, codes[i]);
    }
    return (LONG)(off + needed);
}

WASM_EXPORT LONG dhcpv6_opt_decode_oro(const BYTE *data, DWORD data_len,
                                       WORD *out_codes, DWORD out_cap) {
    DWORD count;
    DWORD i;
    if (!data && data_len > 0u) return DHCPV6_ERR_INVALID;
    if ((data_len & 1u) != 0u) return DHCPV6_ERR_BAD_LENGTH;
    count = data_len / 2u;
    if (out_codes) {
        if (out_cap < count) return DHCPV6_ERR_BUFFER_SMALL;
        for (i = 0; i < count; i++) {
            out_codes[i] = read_be16(data + i * 2u);
        }
    }
    return (LONG)count;
}

/* Preference (7): 1-byte unsigned value */
WASM_EXPORT LONG dhcpv6_opt_append_preference(BYTE *buf, DWORD cap, DWORD off, BYTE pref) {
    return dhcpv6_opt_append(buf, cap, off, DHCPV6_OPT_PREFERENCE, &pref, 1u);
}

WASM_EXPORT LONG dhcpv6_opt_decode_preference(const BYTE *data, DWORD data_len, BYTE *out_pref) {
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len != DHCPV6_PREF_LEN) return DHCPV6_ERR_BAD_LENGTH;
    if (out_pref) *out_pref = data[0];
    return DHCPV6_OK;
}

/* Elapsed Time (8): 2-byte big-endian hundredths of a second */
WASM_EXPORT LONG dhcpv6_opt_append_elapsed_time(BYTE *buf, DWORD cap, DWORD off, WORD cs) {
    BYTE tmp[2];
    write_be16(tmp, cs);
    return dhcpv6_opt_append(buf, cap, off, DHCPV6_OPT_ELAPSED_TIME, tmp, 2u);
}

WASM_EXPORT LONG dhcpv6_opt_decode_elapsed_time(const BYTE *data, DWORD data_len, WORD *out_cs) {
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len != DHCPV6_ELAPSED_TIME_LEN) return DHCPV6_ERR_BAD_LENGTH;
    if (out_cs) *out_cs = read_be16(data);
    return DHCPV6_OK;
}

/* Relay Message (9): encapsulated DHCPv6 message */
WASM_EXPORT LONG dhcpv6_opt_append_relay_msg(BYTE *buf, DWORD cap, DWORD off,
                                             const BYTE *inner_pkt, DWORD inner_len) {
    if (!inner_pkt || inner_len < DHCPV6_CS_HEADER_LEN) return DHCPV6_ERR_BAD_LENGTH;
    return dhcpv6_opt_append(buf, cap, off, DHCPV6_OPT_RELAY_MSG, inner_pkt, inner_len);
}

/* Status Code (13): [status_code:2 BE][UTF-8 status message] */
WASM_EXPORT LONG dhcpv6_opt_append_status(BYTE *buf, DWORD cap, DWORD off,
                                          WORD status_code, const BYTE *msg, DWORD msg_len) {
    DWORD payload_len = DHCPV6_STATUS_HDR_LEN + msg_len;
    DWORD needed = DHCPV6_OPT_HEADER_LEN + payload_len;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (msg_len > 0u && !msg) return DHCPV6_ERR_INVALID;
    if (payload_len > 0xFFFFu) return DHCPV6_ERR_BAD_LENGTH;
    if (off > cap || needed > cap - off) return DHCPV6_ERR_BUFFER_SMALL;

    write_be16(buf + off, DHCPV6_OPT_STATUS_CODE);
    write_be16(buf + off + 2u, (WORD)payload_len);
    write_be16(buf + off + 4u, status_code);
    if (msg_len > 0u) {
        d6_copy(buf + off + 6u, msg, msg_len);
    }
    return (LONG)(off + needed);
}

WASM_EXPORT LONG dhcpv6_opt_decode_status(const BYTE *data, DWORD data_len,
                                          WORD *out_status,
                                          DWORD *out_msg_off, DWORD *out_msg_len) {
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len < DHCPV6_STATUS_HDR_LEN) return DHCPV6_ERR_BAD_LENGTH;
    if (out_status) *out_status = read_be16(data);
    if (out_msg_off) *out_msg_off = DHCPV6_STATUS_HDR_LEN;
    if (out_msg_len) *out_msg_len = data_len - DHCPV6_STATUS_HDR_LEN;
    return DHCPV6_OK;
}

/* Rapid Commit (14): zero-length marker option */
WASM_EXPORT LONG dhcpv6_opt_append_rapid_commit(BYTE *buf, DWORD cap, DWORD off) {
    return dhcpv6_opt_append(buf, cap, off, DHCPV6_OPT_RAPID_COMMIT, NULL, 0u);
}

/* DNS Recursive Name Server (23): one or more 16-byte IPv6 addresses (RFC 3646) */
WASM_EXPORT LONG dhcpv6_opt_append_dns_servers(BYTE *buf, DWORD cap, DWORD off,
                                               const BYTE *addrs, DWORD count) {
    DWORD payload_len;
    if (count == 0u || !addrs) return DHCPV6_ERR_INVALID;
    if (count > 0x0FFFu) return DHCPV6_ERR_BAD_LENGTH;
    payload_len = count * DHCPV6_IPV6_ADDR_LEN;
    return dhcpv6_opt_append(buf, cap, off, DHCPV6_OPT_DNS_SERVERS, addrs, payload_len);
}

WASM_EXPORT LONG dhcpv6_opt_decode_dns_servers(const BYTE *data, DWORD data_len,
                                               BYTE *out_addrs, DWORD out_count_cap) {
    DWORD count;
    if (!data) return DHCPV6_ERR_INVALID;
    if (data_len == 0u || (data_len % DHCPV6_IPV6_ADDR_LEN) != 0u) {
        return DHCPV6_ERR_BAD_LENGTH;
    }
    count = data_len / DHCPV6_IPV6_ADDR_LEN;
    if (out_addrs) {
        if (out_count_cap < count) return DHCPV6_ERR_BUFFER_SMALL;
        d6_copy(out_addrs, data, data_len);
    }
    return (LONG)count;
}

/* ---- Domain Search List (24) RFC 1035 wire-format labels (no compression) ---- */

/*
 * Encodes one dotted ASCII domain name (e.g. "example.com") into RFC 1035
 * wire label format (\x07example\x03com\x00) at out[0..out_cap).
 * Empty string encodes to root label (\x00).
 * Returns encoded byte length (> 0) on success, or DHCPV6_ERR_BAD_DOMAIN / BUFFER_SMALL.
 */
WASM_EXPORT LONG dhcpv6_domain_encode_one(const BYTE *name, DWORD name_len,
                                          BYTE *out, DWORD out_cap) {
    DWORD in_pos = 0;
    DWORD out_pos = 0;
    DWORD label_start;
    DWORD label_len;

    if (!name || !out) return DHCPV6_ERR_INVALID;
    if (out_cap == 0u) return DHCPV6_ERR_BUFFER_SMALL;

    /* Handle empty or single dot as root label */
    if (name_len == 0u || (name_len == 1u && name[0] == '.')) {
        out[0] = 0u;
        return 1;
    }
    /* Strip single trailing dot if present */
    if (name[name_len - 1u] == '.') name_len--;
    if (name_len == 0u) return DHCPV6_ERR_BAD_DOMAIN;

    while (in_pos < name_len) {
        label_start = in_pos;
        while (in_pos < name_len && name[in_pos] != '.') {
            in_pos++;
        }
        label_len = in_pos - label_start;
        if (label_len == 0u || label_len > DHCPV6_MAX_LABEL_LEN) {
            return DHCPV6_ERR_BAD_DOMAIN;
        }
        if (out_pos + 1u + label_len + 1u > out_cap) {
            return DHCPV6_ERR_BUFFER_SMALL;
        }
        if (out_pos + 1u + label_len + 1u > DHCPV6_MAX_DOMAIN_LEN) {
            return DHCPV6_ERR_BAD_DOMAIN;
        }
        out[out_pos++] = (BYTE)label_len;
        d6_copy(out + out_pos, name + label_start, label_len);
        out_pos += label_len;
        if (in_pos < name_len && name[in_pos] == '.') {
            in_pos++;
            if (in_pos == name_len) return DHCPV6_ERR_BAD_DOMAIN;
        }
    }
    out[out_pos++] = 0u;
    return (LONG)out_pos;
}

/*
 * Validates an entire RFC 8415 Option 24 Domain Search List payload.
 * Compression pointers (label len >= 0xC0) and extended label types (>= 0x40)
 * are rejected per RFC 8415 Section 10.
 * Returns number of domain names >= 0 on success, or DHCPV6_ERR_BAD_DOMAIN.
 */
WASM_EXPORT LONG dhcpv6_domain_list_validate(const BYTE *data, DWORD data_len) {
    DWORD pos = 0;
    DWORD count = 0;
    if (!data) return (data_len == 0u) ? 0 : DHCPV6_ERR_INVALID;
    while (pos < data_len) {
        DWORD name_wire_len = 0;
        for (;;) {
            BYTE llen;
            if (pos >= data_len) return DHCPV6_ERR_BAD_DOMAIN;
            llen = data[pos++];
            name_wire_len++;
            if (llen == 0u) break;
            if (llen > DHCPV6_MAX_LABEL_LEN) return DHCPV6_ERR_BAD_DOMAIN;
            if ((DWORD)llen > data_len - pos) return DHCPV6_ERR_BAD_DOMAIN;
            pos += (DWORD)llen;
            name_wire_len += (DWORD)llen;
            if (name_wire_len >= DHCPV6_MAX_DOMAIN_LEN) return DHCPV6_ERR_BAD_DOMAIN;
        }
        count++;
    }
    return (LONG)count;
}

/*
 * Decodes one RFC 1035 domain name starting at `off` in `data[0..data_len)`
 * into dotted ASCII string `out[0..out_cap)` (NUL-terminated).
 * Writes next offset after the terminating 0x00 label to `out_next_off`.
 * Returns decoded string length (>= 0) on success, or negative error code.
 */
WASM_EXPORT LONG dhcpv6_domain_decode_one(const BYTE *data, DWORD data_len, DWORD off,
                                          BYTE *out, DWORD out_cap, DWORD *out_next_off) {
    DWORD pos = off;
    DWORD out_pos = 0;
    DWORD name_wire_len = 0;
    DWORD labels = 0;

    if (!data || !out || out_cap == 0u) return DHCPV6_ERR_INVALID;
    if (off >= data_len) return DHCPV6_ERR_TRUNCATED;

    for (;;) {
        BYTE llen;
        if (pos >= data_len) return DHCPV6_ERR_BAD_DOMAIN;
        llen = data[pos++];
        name_wire_len++;
        if (llen == 0u) break;
        if (llen > DHCPV6_MAX_LABEL_LEN) return DHCPV6_ERR_BAD_DOMAIN;
        if ((DWORD)llen > data_len - pos) return DHCPV6_ERR_BAD_DOMAIN;
        if (name_wire_len + (DWORD)llen >= DHCPV6_MAX_DOMAIN_LEN) {
            return DHCPV6_ERR_BAD_DOMAIN;
        }
        if (labels > 0u) {
            if (out_pos + 1u >= out_cap) return DHCPV6_ERR_BUFFER_SMALL;
            out[out_pos++] = '.';
        }
        if (out_pos + (DWORD)llen >= out_cap) return DHCPV6_ERR_BUFFER_SMALL;
        d6_copy(out + out_pos, data + pos, (DWORD)llen);
        out_pos += (DWORD)llen;
        pos += (DWORD)llen;
        name_wire_len += (DWORD)llen;
        labels++;
    }
    out[out_pos] = 0u;
    if (out_next_off) *out_next_off = pos;
    return (LONG)out_pos;
}

/* ---- Full packet validator and summary ---- */

static INTERNAL LONG validate_packet_depth(const BYTE *buf, DWORD len, DWORD depth);

static INTERNAL LONG validate_options_depth(const BYTE *buf, DWORD start_off,
                                            DWORD end_off, DWORD depth,
                                            DWORD *out_count, DWORD *out_flags) {
    DWORD off = start_off;
    DWORD count = 0;
    DWORD flags = 0;

    if (depth > DHCPV6_MAX_NEST_DEPTH) return DHCPV6_ERR_MAX_DEPTH;

    while (off < end_off) {
        WORD code = 0;
        DWORD data_off = 0;
        WORD opt_len = 0;
        DWORD next_off = 0;
        LONG rc;

        rc = dhcpv6_opt_next(buf, end_off, off, &code, &data_off, &opt_len, &next_off);
        if (rc < 0) return rc;
        if (rc == DHCPV6_DONE) break;

        switch (code) {
            case DHCPV6_OPT_CLIENTID:
                flags |= DHCPV6_FLAG_CLIENTID;
                rc = dhcpv6_duid_validate(buf + data_off, (DWORD)opt_len);
                if (rc < 0) return rc;
                break;
            case DHCPV6_OPT_SERVERID:
                flags |= DHCPV6_FLAG_SERVERID;
                rc = dhcpv6_duid_validate(buf + data_off, (DWORD)opt_len);
                if (rc < 0) return rc;
                break;
            case DHCPV6_OPT_IA_NA:
                flags |= DHCPV6_FLAG_IA_NA;
                if (opt_len < DHCPV6_IA_NA_HDR_LEN) return DHCPV6_ERR_BAD_OPTION;
                rc = validate_options_depth(buf, data_off + DHCPV6_IA_NA_HDR_LEN,
                                            next_off, depth + 1u, NULL, NULL);
                if (rc < 0) return rc;
                break;
            case DHCPV6_OPT_IA_TA:
                flags |= DHCPV6_FLAG_IA_TA;
                if (opt_len < DHCPV6_IA_TA_HDR_LEN) return DHCPV6_ERR_BAD_OPTION;
                rc = validate_options_depth(buf, data_off + DHCPV6_IA_TA_HDR_LEN,
                                            next_off, depth + 1u, NULL, NULL);
                if (rc < 0) return rc;
                break;
            case DHCPV6_OPT_IAADDR:
                if (opt_len < DHCPV6_IAADDR_HDR_LEN) return DHCPV6_ERR_BAD_OPTION;
                if (read_be32(buf + data_off + 16u) > read_be32(buf + data_off + 20u)) {
                    return DHCPV6_ERR_BAD_LIFETIME;
                }
                rc = validate_options_depth(buf, data_off + DHCPV6_IAADDR_HDR_LEN,
                                            next_off, depth + 1u, NULL, NULL);
                if (rc < 0) return rc;
                break;
            case DHCPV6_OPT_ORO:
                flags |= DHCPV6_FLAG_ORO;
                if ((opt_len & 1u) != 0u) return DHCPV6_ERR_BAD_OPTION;
                break;
            case DHCPV6_OPT_PREFERENCE:
                flags |= DHCPV6_FLAG_PREFERENCE;
                if (opt_len != DHCPV6_PREF_LEN) return DHCPV6_ERR_BAD_OPTION;
                break;
            case DHCPV6_OPT_ELAPSED_TIME:
                flags |= DHCPV6_FLAG_ELAPSED_TIME;
                if (opt_len != DHCPV6_ELAPSED_TIME_LEN) return DHCPV6_ERR_BAD_OPTION;
                break;
            case DHCPV6_OPT_RELAY_MSG:
                flags |= DHCPV6_FLAG_RELAY_MSG;
                rc = validate_packet_depth(buf + data_off, (DWORD)opt_len, depth + 1u);
                if (rc < 0) return rc;
                break;
            case DHCPV6_OPT_STATUS_CODE:
                flags |= DHCPV6_FLAG_STATUS_CODE;
                if (opt_len < DHCPV6_STATUS_HDR_LEN) return DHCPV6_ERR_BAD_OPTION;
                break;
            case DHCPV6_OPT_RAPID_COMMIT:
                flags |= DHCPV6_FLAG_RAPID_COMMIT;
                if (opt_len != DHCPV6_RAPID_COMMIT_LEN) return DHCPV6_ERR_BAD_OPTION;
                break;
            case DHCPV6_OPT_DNS_SERVERS:
                flags |= DHCPV6_FLAG_DNS_SERVERS;
                if (opt_len == 0u || (opt_len % DHCPV6_IPV6_ADDR_LEN) != 0u) {
                    return DHCPV6_ERR_BAD_OPTION;
                }
                break;
            case DHCPV6_OPT_DOMAIN_LIST:
                flags |= DHCPV6_FLAG_DOMAIN_LIST;
                rc = dhcpv6_domain_list_validate(buf + data_off, (DWORD)opt_len);
                if (rc < 0) return rc;
                break;
            case DHCPV6_OPT_IA_PD:
                flags |= DHCPV6_FLAG_IA_PD;
                if (opt_len < DHCPV6_IA_PD_HDR_LEN) return DHCPV6_ERR_BAD_OPTION;
                rc = validate_options_depth(buf, data_off + DHCPV6_IA_PD_HDR_LEN,
                                            next_off, depth + 1u, NULL, NULL);
                if (rc < 0) return rc;
                break;
            case DHCPV6_OPT_IAPREFIX:
                if (opt_len < DHCPV6_IAPREFIX_HDR_LEN) return DHCPV6_ERR_BAD_OPTION;
                if (buf[data_off + 8u] > 128u) return DHCPV6_ERR_BAD_PREFIX_LEN;
                if (read_be32(buf + data_off) > read_be32(buf + data_off + 4u)) {
                    return DHCPV6_ERR_BAD_LIFETIME;
                }
                rc = validate_options_depth(buf, data_off + DHCPV6_IAPREFIX_HDR_LEN,
                                            next_off, depth + 1u, NULL, NULL);
                if (rc < 0) return rc;
                break;
            default:
                /* Unknown options are skipped transparently per RFC 8415. */
                break;
        }
        count++;
        off = next_off;
    }

    if (out_count) *out_count = count;
    if (out_flags) *out_flags = flags;
    return DHCPV6_OK;
}

static INTERNAL LONG validate_packet_depth(const BYTE *buf, DWORD len, DWORD depth) {
    BYTE msg_type;
    DWORD opt_start;
    if (!buf) return DHCPV6_ERR_INVALID;
    if (depth > DHCPV6_MAX_NEST_DEPTH) return DHCPV6_ERR_MAX_DEPTH;
    if (len < DHCPV6_CS_HEADER_LEN) return DHCPV6_ERR_TRUNCATED;

    msg_type = buf[0];
    if (!dhcpv6_is_valid_msg_type(msg_type)) return DHCPV6_ERR_BAD_TYPE;

    if (dhcpv6_is_relay_type(msg_type)) {
        if (len < DHCPV6_RELAY_HEADER_LEN) return DHCPV6_ERR_TRUNCATED;
        if (buf[1] > DHCPV6_HOP_COUNT_LIMIT) return DHCPV6_ERR_BAD_HOP_COUNT;
        opt_start = DHCPV6_RELAY_HEADER_LEN;
    } else {
        opt_start = DHCPV6_CS_HEADER_LEN;
    }
    return validate_options_depth(buf, opt_start, len, depth, NULL, NULL);
}

WASM_EXPORT LONG dhcpv6_validate_packet(const BYTE *buf, DWORD len) {
    return validate_packet_depth(buf, len, 0u);
}

/*
 * Validates a packet and fills a 16-byte summary struct in `out16`:
 *   [0]     msg_type
 *   [1]     is_relay (0 or 1)
 *   [2]     hop_count (0 for client/server messages)
 *   [3]     reserved (0)
 *   [4..7]  tx_id BE32 (0 for relay messages)
 *   [8..11] top-level option count BE32
 *   [12..15] seen-option flags bitmask BE32
 */
WASM_EXPORT LONG dhcpv6_packet_summary(const BYTE *buf, DWORD len, BYTE *out16) {
    BYTE msg_type;
    BYTE is_relay;
    BYTE hop_count = 0;
    DWORD tx_id = 0;
    DWORD opt_start;
    DWORD opt_count = 0;
    DWORD flags = 0;
    LONG rc;

    if (!buf || !out16) return DHCPV6_ERR_INVALID;
    if (len < DHCPV6_CS_HEADER_LEN) return DHCPV6_ERR_TRUNCATED;

    msg_type = buf[0];
    if (!dhcpv6_is_valid_msg_type(msg_type)) return DHCPV6_ERR_BAD_TYPE;
    is_relay = (BYTE)dhcpv6_is_relay_type(msg_type);

    if (is_relay) {
        if (len < DHCPV6_RELAY_HEADER_LEN) return DHCPV6_ERR_TRUNCATED;
        if (buf[1] > DHCPV6_HOP_COUNT_LIMIT) return DHCPV6_ERR_BAD_HOP_COUNT;
        hop_count = buf[1];
        opt_start = DHCPV6_RELAY_HEADER_LEN;
    } else {
        tx_id = read_be24(buf + 1u);
        opt_start = DHCPV6_CS_HEADER_LEN;
    }

    rc = validate_options_depth(buf, opt_start, len, 0u, &opt_count, &flags);
    if (rc < 0) return rc;

    out16[0] = msg_type;
    out16[1] = is_relay;
    out16[2] = hop_count;
    out16[3] = 0u;
    write_be32(out16 + 4u, tx_id);
    write_be32(out16 + 8u, opt_count);
    write_be32(out16 + 12u, flags);
    return DHCPV6_OK;
}

/* ---- Built-in self-test (returns 0 on PASS, negative subtest id on FAIL) ---- */

WASM_EXPORT LONG dhcpv6_selftest(void) {
    static const BYTE k_mac[6] = { 0x00u, 0x1Au, 0x2Bu, 0x3Cu, 0x4Du, 0x5Eu };
    static const BYTE k_uuid[16] = {
        0x55u, 0x0Eu, 0x84u, 0x00u, 0xE2u, 0x9Bu, 0x41u, 0xD4u,
        0xA7u, 0x16u, 0x44u, 0x66u, 0x55u, 0x44u, 0x00u, 0x00u
    };
    static const BYTE k_en_id[4] = { 0xDEu, 0xADu, 0xBEu, 0xEFu };
    static const BYTE k_link[16] = {
        0x20u, 0x01u, 0x0Du, 0xB8u, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1u
    };
    static const BYTE k_peer[16] = {
        0xFEu, 0x80u, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2u
    };
    static const BYTE k_iaaddr_ip[16] = {
        0x20u, 0x01u, 0x0Du, 0xB8u, 0, 1u, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x42u
    };
    static const BYTE k_prefix_ip[16] = {
        0x20u, 0x01u, 0x0Du, 0xB8u, 0xABu, 0xCDu, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
    };
    static const BYTE k_dns[32] = {
        0x20u, 0x01u, 0x48u, 0x60u, 0x48u, 0x60u, 0, 0, 0, 0, 0, 0, 0, 0, 0x88u, 0x88u,
        0x20u, 0x01u, 0x48u, 0x60u, 0x48u, 0x60u, 0, 0, 0, 0, 0, 0, 0, 0, 0x88u, 0x44u
    };
    static const WORD k_oro[3] = {
        DHCPV6_OPT_DNS_SERVERS, DHCPV6_OPT_DOMAIN_LIST, DHCPV6_OPT_IA_PD
    };
    static const BYTE k_domain[] = "example.com";
    static const BYTE k_status_msg[] = "OK";

    BYTE *buf = g_dhcpv6_test_buf;
    BYTE *aux = g_dhcpv6_test_aux;
    LONG off;
    LONG rc;
    BYTE duid[24];
    LONG dlen;
    BYTE msg_type = 0;
    DWORD tx_id = 0;
    WORD hw = 0;
    DWORD tm = 0;
    DWORD ent = 0;
    DWORD sub_off = 0, sub_len = 0;
    DWORD inner_off = 0;
    BYTE summary[16];
    BYTE dom_dec[64];
    DWORD next_off = 0;
    BYTE out_ip[16];
    BYTE out_pref = 0;
    WORD out_cs = 0;
    WORD out_status = 0;
    WORD out_oro[4];
    BYTE out_dns[32];
    DWORD pref_life = 0, valid_life = 0;
    BYTE plen = 0;
    DWORD iaid = 0, t1 = 0, t2 = 0;
    DWORD data_off = 0;
    WORD opt_len = 0;
    BYTE hop = 0;
    BYTE out_link[16];
    BYTE out_peer[16];

    d6_zero(buf, DHCPV6_TEST_BUF_SIZE);
    d6_zero(aux, DHCPV6_STR_BUF_SIZE);

    /* 1. Test DUID-LLT */
    dlen = dhcpv6_duid_build_llt(duid, sizeof(duid), 1u, 0x2F000001u, k_mac, 6u);
    if (dlen != 14) return -1;
    if (dhcpv6_duid_parse_llt(duid, (DWORD)dlen, &hw, &tm, &sub_off, &sub_len) != DHCPV6_OK) return -2;
    if (hw != 1u || tm != 0x2F000001u || sub_len != 6u || !d6_eq(duid + sub_off, k_mac, 6u)) return -3;

    /* 2. Test DUID-EN */
    dlen = dhcpv6_duid_build_en(duid, sizeof(duid), 311u, k_en_id, 4u);
    if (dlen != 10) return -4;
    if (dhcpv6_duid_parse_en(duid, (DWORD)dlen, &ent, &sub_off, &sub_len) != DHCPV6_OK) return -5;
    if (ent != 311u || sub_len != 4u || !d6_eq(duid + sub_off, k_en_id, 4u)) return -6;

    /* 3. Test DUID-LL */
    dlen = dhcpv6_duid_build_ll(duid, sizeof(duid), 1u, k_mac, 6u);
    if (dlen != 10) return -7;
    if (dhcpv6_duid_parse_ll(duid, (DWORD)dlen, &hw, &sub_off, &sub_len) != DHCPV6_OK) return -8;
    if (hw != 1u || sub_len != 6u || !d6_eq(duid + sub_off, k_mac, 6u)) return -9;

    /* 4. Test DUID-UUID */
    dlen = dhcpv6_duid_build_uuid(duid, sizeof(duid), k_uuid);
    if (dlen != 18) return -10;
    if (dhcpv6_duid_parse_uuid(duid, (DWORD)dlen, out_ip) != DHCPV6_OK) return -11;
    if (!d6_eq(out_ip, k_uuid, 16u)) return -12;

    /* 5. Build a full REPLY packet into aux with ClientID, ServerID, IA_NA+IAADDR, IA_PD+IAPREFIX,
          ORO, Preference, Elapsed Time, Status, Rapid Commit, DNS 23, Domain List 24 */
    off = dhcpv6_encode_header(aux, DHCPV6_STR_BUF_SIZE, DHCPV6_MSG_REPLY, 0x123456u);
    if (off != 4) return -13;

    off = dhcpv6_opt_append_clientid(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, duid, (DWORD)dlen);
    if (off < 0) return -14;

    dlen = dhcpv6_duid_build_llt(duid, sizeof(duid), 1u, 0x30000001u, k_mac, 6u);
    off = dhcpv6_opt_append_serverid(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, duid, (DWORD)dlen);
    if (off < 0) return -15;

    /* Build IAADDR sub-option in buf[512..] */
    rc = dhcpv6_opt_append_iaaddr(buf + 512u, 256u, 0u, k_iaaddr_ip, 3600u, 7200u, NULL, 0u);
    if (rc < 0) return -16;
    off = dhcpv6_opt_append_ia_na(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, 0xAABBCCDDu, 1800u, 2880u, buf + 512u, (DWORD)rc);
    if (off < 0) return -17;

    /* Build IAPREFIX sub-option in buf[512..] */
    rc = dhcpv6_opt_append_iaprefix(buf + 512u, 256u, 0u, 3600u, 7200u, 56u, k_prefix_ip, NULL, 0u);
    if (rc < 0) return -18;
    off = dhcpv6_opt_append_ia_pd(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, 0x11223344u, 1800u, 2880u, buf + 512u, (DWORD)rc);
    if (off < 0) return -19;

    off = dhcpv6_opt_append_oro(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, k_oro, 3u);
    if (off < 0) return -20;

    off = dhcpv6_opt_append_preference(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, 255u);
    if (off < 0) return -21;

    off = dhcpv6_opt_append_elapsed_time(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, 125u);
    if (off < 0) return -22;

    off = dhcpv6_opt_append_status(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, DHCPV6_STATUS_SUCCESS, k_status_msg, 2u);
    if (off < 0) return -23;

    off = dhcpv6_opt_append_rapid_commit(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off);
    if (off < 0) return -24;

    off = dhcpv6_opt_append_dns_servers(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, k_dns, 2u);
    if (off < 0) return -25;

    rc = dhcpv6_domain_encode_one(k_domain, 11u, buf + 512u, 128u);
    if (rc != 13) return -26;
    off = dhcpv6_opt_append(aux, DHCPV6_STR_BUF_SIZE, (DWORD)off, DHCPV6_OPT_DOMAIN_LIST, buf + 512u, (DWORD)rc);
    if (off < 0) return -27;

    /* Validate inner REPLY */
    if (dhcpv6_validate_packet(aux, (DWORD)off) != DHCPV6_OK) return -28;
    if (dhcpv6_decode_header(aux, (DWORD)off, &msg_type, &tx_id) != 4) return -29;
    if (msg_type != DHCPV6_MSG_REPLY || tx_id != 0x123456u) return -30;

    /* Check option lookups */
    if (dhcpv6_opt_find(aux, (DWORD)off, 4u, DHCPV6_OPT_IA_NA, &data_off, &opt_len) != DHCPV6_OK) return -31;
    if (dhcpv6_opt_decode_ia_na(aux + data_off, (DWORD)opt_len, &iaid, &t1, &t2, &sub_off, &sub_len) != DHCPV6_OK) return -32;
    if (iaid != 0xAABBCCDDu || t1 != 1800u || t2 != 2880u) return -33;
    if (dhcpv6_opt_find(aux + data_off + sub_off, sub_len, 0u, DHCPV6_OPT_IAADDR, &inner_off, &opt_len) != DHCPV6_OK) return -34;
    if (dhcpv6_opt_decode_iaaddr(aux + data_off + sub_off + inner_off, (DWORD)opt_len, out_ip, &pref_life, &valid_life, NULL, NULL) != DHCPV6_OK) return -35;
    if (!d6_eq(out_ip, k_iaaddr_ip, 16u) || pref_life != 3600u || valid_life != 7200u) return -36;

    if (dhcpv6_opt_find(aux, (DWORD)off, 4u, DHCPV6_OPT_IA_PD, &data_off, &opt_len) != DHCPV6_OK) return -37;
    if (dhcpv6_opt_decode_ia_pd(aux + data_off, (DWORD)opt_len, &iaid, &t1, &t2, &sub_off, &sub_len) != DHCPV6_OK) return -38;
    if (iaid != 0x11223344u) return -39;
    if (dhcpv6_opt_find(aux + data_off + sub_off, sub_len, 0u, DHCPV6_OPT_IAPREFIX, &inner_off, &opt_len) != DHCPV6_OK) return -40;
    if (dhcpv6_opt_decode_iaprefix(aux + data_off + sub_off + inner_off, (DWORD)opt_len, &pref_life, &valid_life, &plen, out_ip, NULL, NULL) != DHCPV6_OK) return -41;
    if (plen != 56u || !d6_eq(out_ip, k_prefix_ip, 16u)) return -42;

    if (dhcpv6_opt_find(aux, (DWORD)off, 4u, DHCPV6_OPT_ORO, &data_off, &opt_len) != DHCPV6_OK) return -43;
    if (dhcpv6_opt_decode_oro(aux + data_off, (DWORD)opt_len, out_oro, 4u) != 3) return -44;
    if (out_oro[0] != DHCPV6_OPT_DNS_SERVERS || out_oro[2] != DHCPV6_OPT_IA_PD) return -45;

    if (dhcpv6_opt_find(aux, (DWORD)off, 4u, DHCPV6_OPT_PREFERENCE, &data_off, &opt_len) != DHCPV6_OK) return -46;
    if (dhcpv6_opt_decode_preference(aux + data_off, (DWORD)opt_len, &out_pref) != DHCPV6_OK || out_pref != 255u) return -47;

    if (dhcpv6_opt_find(aux, (DWORD)off, 4u, DHCPV6_OPT_ELAPSED_TIME, &data_off, &opt_len) != DHCPV6_OK) return -48;
    if (dhcpv6_opt_decode_elapsed_time(aux + data_off, (DWORD)opt_len, &out_cs) != DHCPV6_OK || out_cs != 125u) return -49;

    if (dhcpv6_opt_find(aux, (DWORD)off, 4u, DHCPV6_OPT_STATUS_CODE, &data_off, &opt_len) != DHCPV6_OK) return -50;
    if (dhcpv6_opt_decode_status(aux + data_off, (DWORD)opt_len, &out_status, NULL, NULL) != DHCPV6_OK || out_status != 0u) return -51;

    if (dhcpv6_opt_find(aux, (DWORD)off, 4u, DHCPV6_OPT_DNS_SERVERS, &data_off, &opt_len) != DHCPV6_OK) return -52;
    if (dhcpv6_opt_decode_dns_servers(aux + data_off, (DWORD)opt_len, out_dns, 2u) != 2 || !d6_eq(out_dns, k_dns, 32u)) return -53;

    if (dhcpv6_opt_find(aux, (DWORD)off, 4u, DHCPV6_OPT_DOMAIN_LIST, &data_off, &opt_len) != DHCPV6_OK) return -54;
    if (dhcpv6_domain_decode_one(aux + data_off, (DWORD)opt_len, 0u, dom_dec, 64u, &next_off) != 11) return -55;
    if (!d6_eq(dom_dec, k_domain, 11u) || next_off != (DWORD)opt_len) return -56;

    /* 6. Wrap inner REPLY in RELAY-REPL (13) and validate */
    rc = dhcpv6_encode_relay_header(buf, 512u, DHCPV6_MSG_RELAY_REPL, 2u, k_link, k_peer);
    if (rc != 34) return -57;
    rc = dhcpv6_opt_append_relay_msg(buf, 512u, (DWORD)rc, aux, (DWORD)off);
    if (rc < 0) return -58;
    if (dhcpv6_validate_packet(buf, (DWORD)rc) != DHCPV6_OK) return -59;
    if (dhcpv6_decode_relay_header(buf, (DWORD)rc, &msg_type, &hop, out_link, out_peer) != 34) return -60;
    if (msg_type != DHCPV6_MSG_RELAY_REPL || hop != 2u || !d6_eq(out_link, k_link, 16u) || !d6_eq(out_peer, k_peer, 16u)) return -61;

    if (dhcpv6_packet_summary(buf, (DWORD)rc, summary) != DHCPV6_OK) return -62;
    if (summary[0] != DHCPV6_MSG_RELAY_REPL || summary[1] != 1u || summary[2] != 2u) return -63;
    if (read_be32(summary + 8u) != 1u) return -64;
    if (read_be32(summary + 12u) != DHCPV6_FLAG_RELAY_MSG) return -65;

    return DHCPV6_OK;
}
