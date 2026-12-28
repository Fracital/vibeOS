/*
 * Modern Windows dhcpcsvc6.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - RFC 8415 (Dynamic Host Configuration Protocol for IPv6, DHCPv6):
 *     4-byte message header (msg-type + 24-bit transaction-id), message types
 *     1..13, options TLV encoding/decoding (16-bit code + 16-bit length),
 *     DUID-LLT (type 1), DUID-EN (type 2), DUID-LL (type 3), IA_NA (3),
 *     IA_TA (4), IAADDR (5), ORO (6), PREFERENCE (7), ELAPSED_TIME (8),
 *     SERVER_UNICAST (12), STATUS_CODE (13), RAPID_COMMIT (14),
 *     INTERFACE_ID (18), RECONF_MSG (19), RECONF_ACCEPT (20), IA_PD (25),
 *     IAPREFIX (26), SOL_MAX_RT (82), INF_MAX_RT (83), status codes 0..11,
 *     T1/T2 and preferred/valid lifetime rules, client/server ports 546/547,
 *     and multicast addresses ff02::1:2 and ff05::1:3.
 *   - RFC 3646 (DNS Configuration options for DHCPv6):
 *     OPTION_DNS_SERVERS (23) and OPTION_DOMAIN_LIST (24) with RFC 1035
 *     domain name label sequence encoding and decoding.
 *   - Windows SDK dhcpv6csdk.h and winerror.h:
 *     Dhcpv6CApiInitialize, Dhcpv6CApiCleanup, Dhcpv6RequestPrefix,
 *     Dhcpv6RenewPrefix, Dhcpv6ReleasePrefix, DHCPV6CAPI_PARAMS status codes,
 *     and Win32 error codes.
 *   - Repo contracts cross-checked against src/nt/x86hle/winNet.ts and
 *     src/nt/x86hle/liberntDlls.ts (DHCP enablement flags and IPv6 prefix
 *     origin definitions). No dhcpcsvc6 implementation existed in src/nt/x86hle.
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. Static pools only. No fake UI or placeholder stubs.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef uint64_t ULONGLONG;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS             ((DWORD)0u)
#define ERROR_ACCESS_DENIED       ((DWORD)5u)
#define ERROR_INVALID_HANDLE      ((DWORD)6u)
#define ERROR_NOT_ENOUGH_MEMORY   ((DWORD)8u)
#define ERROR_INVALID_DATA        ((DWORD)13u)
#define ERROR_INVALID_PARAMETER   ((DWORD)87u)
#define ERROR_INSUFFICIENT_BUFFER ((DWORD)122u)
#define ERROR_ALREADY_EXISTS      ((DWORD)183u)
#define ERROR_MORE_DATA           ((DWORD)234u)
#define ERROR_NOT_FOUND           ((DWORD)1168u)
#define ERROR_TIMEOUT             ((DWORD)1460u)
#define ERROR_INVALID_STATE       ((DWORD)5023u)

/* ---- DHCPv6 protocol constants (RFC 8415 / RFC 3646) ---- */

#define DHCPV6_CLIENT_PORT 546u
#define DHCPV6_SERVER_PORT 547u
#define DHCPV6_HEADER_LEN  4u
#define DHCPV6_OPT_HDR_LEN 4u
#define DHCPV6_TX_ID_MASK  0x00FFFFFFu
#define DHCPV6_INFINITE_LT 0xFFFFFFFFu

/* DHCPv6 Message Types (RFC 8415 Section 7.3) */
#define DHCPV6_MSG_SOLICIT             1u
#define DHCPV6_MSG_ADVERTISE           2u
#define DHCPV6_MSG_REQUEST             3u
#define DHCPV6_MSG_CONFIRM             4u
#define DHCPV6_MSG_RENEW               5u
#define DHCPV6_MSG_REBIND              6u
#define DHCPV6_MSG_REPLY               7u
#define DHCPV6_MSG_RELEASE             8u
#define DHCPV6_MSG_DECLINE             9u
#define DHCPV6_MSG_RECONFIGURE         10u
#define DHCPV6_MSG_INFORMATION_REQUEST 11u
#define DHCPV6_MSG_RELAY_FORW          12u
#define DHCPV6_MSG_RELAY_REPL          13u

/* DHCPv6 Option Codes (RFC 8415 Section 21 / RFC 3646) */
#define DHCPV6_OPT_CLIENTID       1u
#define DHCPV6_OPT_SERVERID       2u
#define DHCPV6_OPT_IA_NA          3u
#define DHCPV6_OPT_IA_TA          4u
#define DHCPV6_OPT_IAADDR         5u
#define DHCPV6_OPT_ORO            6u
#define DHCPV6_OPT_PREFERENCE     7u
#define DHCPV6_OPT_ELAPSED_TIME   8u
#define DHCPV6_OPT_RELAY_MSG      9u
#define DHCPV6_OPT_AUTH           11u
#define DHCPV6_OPT_UNICAST        12u
#define DHCPV6_OPT_STATUS_CODE    13u
#define DHCPV6_OPT_RAPID_COMMIT   14u
#define DHCPV6_OPT_USER_CLASS     15u
#define DHCPV6_OPT_VENDOR_CLASS   16u
#define DHCPV6_OPT_VENDOR_OPTS    17u
#define DHCPV6_OPT_INTERFACE_ID   18u
#define DHCPV6_OPT_RECONF_MSG     19u
#define DHCPV6_OPT_RECONF_ACCEPT  20u
#define DHCPV6_OPT_DNS_SERVERS    23u
#define DHCPV6_OPT_DOMAIN_LIST    24u
#define DHCPV6_OPT_IA_PD          25u
#define DHCPV6_OPT_IAPREFIX       26u
#define DHCPV6_OPT_SOL_MAX_RT     82u
#define DHCPV6_OPT_INF_MAX_RT     83u

/* DUID Types (RFC 8415 Section 11) */
#define DHCPV6_DUID_LLT 1u
#define DHCPV6_DUID_EN  2u
#define DHCPV6_DUID_LL  3u
#define DHCPV6_DUID_MAX_LEN 128u

/* Status Codes (RFC 8415 Section 21.13) */
#define DHCPV6_STATUS_SUCCESS           0u
#define DHCPV6_STATUS_UNSPEC_FAIL       1u
#define DHCPV6_STATUS_NO_ADDRS_AVAIL    2u
#define DHCPV6_STATUS_NO_BINDING        3u
#define DHCPV6_STATUS_NOT_ON_LINK       4u
#define DHCPV6_STATUS_USE_MULTICAST     5u
#define DHCPV6_STATUS_NO_PREFIX_AVAIL   6u

/* Timer evaluation flags */
#define DHCPV6_TIMER_NONE       0x00u
#define DHCPV6_TIMER_RENEW      0x01u
#define DHCPV6_TIMER_REBIND     0x02u
#define DHCPV6_TIMER_DEPRECATED 0x04u
#define DHCPV6_TIMER_EXPIRED    0x08u

/* Lease state machine states */
#define DHCPV6_STATE_INIT       0u
#define DHCPV6_STATE_SOLICITING 1u
#define DHCPV6_STATE_REQUESTING 2u
#define DHCPV6_STATE_BOUND      3u
#define DHCPV6_STATE_RENEWING   4u
#define DHCPV6_STATE_REBINDING  5u
#define DHCPV6_STATE_RELEASING  6u
#define DHCPV6_STATE_EXPIRED    7u

/* Static pool limits */
#define DHCPV6_POOL_SIZE       65536u
#define DHCPV6_MAX_LEASES      16u
#define DHCPV6_MAX_DNS_SERVERS 8u
#define DHCPV6_MAX_DOMAIN_LIST 256u
#define DHCPV6_DEFAULT_ORO_MAX 16u

/* ---- Freestanding memory helpers ---- */

INTERNAL void mem_copy(void *dst, const void *src, DWORD len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (DWORD i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL void mem_set(void *dst, BYTE val, DWORD len) {
    BYTE *d = (BYTE *)dst;
    for (DWORD i = 0; i < len; i++) {
        d[i] = val;
    }
}

INTERNAL int mem_cmp(const void *a, const void *b, DWORD len) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (DWORD i = 0; i < len; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

INTERNAL DWORD cstr_len(const char *s) {
    DWORD n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL DWORD copy_ascii_name(const char *src, BYTE *out_buf, DWORD out_len) {
    DWORD len = cstr_len(src);
    if (out_buf == NULL || out_len == 0) {
        return len;
    }
    DWORD n = (len < out_len - 1u) ? len : (out_len - 1u);
    mem_copy(out_buf, src, n);
    out_buf[n] = 0;
    return len;
}

/* ---- Big-endian wire helpers ---- */

INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) | ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) | (DWORD)p[3];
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

/* ---- Static scratch allocator (for JS callers passing buffers) ---- */

static BYTE g_pool[DHCPV6_POOL_SIZE];
static DWORD g_pool_used = 0u;
static BOOL g_api_initialized = FALSE;

WASM_EXPORT void *Dhcpv6MemAlloc(DWORD size) {
    if (size == 0u) {
        size = 1u;
    }
    DWORD aligned = (size + 7u) & ~7u;
    if (aligned < size || g_pool_used > DHCPV6_POOL_SIZE ||
        aligned > DHCPV6_POOL_SIZE - g_pool_used) {
        return NULL;
    }
    void *ptr = &g_pool[g_pool_used];
    mem_set(ptr, 0, aligned);
    g_pool_used += aligned;
    return ptr;
}

WASM_EXPORT void Dhcpv6MemFree(void *ptr) {
    (void)ptr;
}

WASM_EXPORT void Dhcpv6MemReset(void) {
    g_pool_used = 0u;
}

WASM_EXPORT DWORD Dhcpv6GetPoolCapacity(void) {
    return DHCPV6_POOL_SIZE;
}

WASM_EXPORT DWORD Dhcpv6GetPoolUsed(void) {
    return g_pool_used;
}

/* ---- API lifecycle (dhcpv6csdk.h) ---- */

WASM_EXPORT DWORD Dhcpv6CApiInitialize(DWORD *version) {
    if (version == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    *version = 2u;
    g_api_initialized = TRUE;
    return ERROR_SUCCESS;
}

WASM_EXPORT void Dhcpv6CApiCleanup(void) {
    g_api_initialized = FALSE;
}

WASM_EXPORT BOOL Dhcpv6IsInitialized(void) {
    return g_api_initialized;
}

WASM_EXPORT WORD Dhcpv6GetPort(BYTE is_server) {
    return is_server ? (WORD)DHCPV6_SERVER_PORT : (WORD)DHCPV6_CLIENT_PORT;
}

WASM_EXPORT DWORD Dhcpv6GetMulticastAddress(BYTE scope, BYTE *out_addr16) {
    if (out_addr16 == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    mem_set(out_addr16, 0, 16u);
    if (scope == 2u) {
        /* ff02::1:2 All_DHCP_Relay_Agents_and_Servers */
        out_addr16[0] = 0xFFu;
        out_addr16[1] = 0x02u;
        out_addr16[13] = 0x01u;
        out_addr16[15] = 0x02u;
        return ERROR_SUCCESS;
    }
    if (scope == 5u) {
        /* ff05::1:3 All_DHCP_Servers */
        out_addr16[0] = 0xFFu;
        out_addr16[1] = 0x05u;
        out_addr16[13] = 0x01u;
        out_addr16[15] = 0x03u;
        return ERROR_SUCCESS;
    }
    return ERROR_INVALID_PARAMETER;
}

/* ---- Message header pack/parse and validation ---- */

WASM_EXPORT BOOL Dhcpv6IsValidMsgType(BYTE msg_type) {
    return (msg_type >= DHCPV6_MSG_SOLICIT && msg_type <= DHCPV6_MSG_RELAY_REPL)
               ? TRUE
               : FALSE;
}

WASM_EXPORT BOOL Dhcpv6IsValidClientMsgType(BYTE msg_type) {
    switch (msg_type) {
    case DHCPV6_MSG_SOLICIT:
    case DHCPV6_MSG_REQUEST:
    case DHCPV6_MSG_CONFIRM:
    case DHCPV6_MSG_RENEW:
    case DHCPV6_MSG_REBIND:
    case DHCPV6_MSG_RELEASE:
    case DHCPV6_MSG_DECLINE:
    case DHCPV6_MSG_INFORMATION_REQUEST:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL Dhcpv6IsValidServerMsgType(BYTE msg_type) {
    switch (msg_type) {
    case DHCPV6_MSG_ADVERTISE:
    case DHCPV6_MSG_REPLY:
    case DHCPV6_MSG_RECONFIGURE:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL Dhcpv6IsRelayMsgType(BYTE msg_type) {
    return (msg_type == DHCPV6_MSG_RELAY_FORW || msg_type == DHCPV6_MSG_RELAY_REPL)
               ? TRUE
               : FALSE;
}

WASM_EXPORT DWORD Dhcpv6PackHeader(BYTE *buf, DWORD buf_len, BYTE msg_type, DWORD tx_id) {
    if (buf == NULL || !Dhcpv6IsValidMsgType(msg_type) ||
        Dhcpv6IsRelayMsgType(msg_type)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (buf_len < DHCPV6_HEADER_LEN) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    buf[0] = msg_type;
    write_be24(&buf[1], tx_id & DHCPV6_TX_ID_MASK);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ParseHeader(const BYTE *buf, DWORD buf_len,
                                    BYTE *out_msg_type, DWORD *out_tx_id) {
    if (buf == NULL || out_msg_type == NULL || out_tx_id == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (buf_len < DHCPV6_HEADER_LEN) {
        return ERROR_INVALID_DATA;
    }
    BYTE mt = buf[0];
    if (!Dhcpv6IsValidMsgType(mt) || Dhcpv6IsRelayMsgType(mt)) {
        return ERROR_INVALID_DATA;
    }
    *out_msg_type = mt;
    *out_tx_id = read_be24(&buf[1]);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6MsgTypeName(BYTE msg_type, BYTE *out_buf, DWORD out_len) {
    const char *name = NULL;
    switch (msg_type) {
    case DHCPV6_MSG_SOLICIT:             name = "SOLICIT"; break;
    case DHCPV6_MSG_ADVERTISE:           name = "ADVERTISE"; break;
    case DHCPV6_MSG_REQUEST:             name = "REQUEST"; break;
    case DHCPV6_MSG_CONFIRM:             name = "CONFIRM"; break;
    case DHCPV6_MSG_RENEW:               name = "RENEW"; break;
    case DHCPV6_MSG_REBIND:              name = "REBIND"; break;
    case DHCPV6_MSG_REPLY:               name = "REPLY"; break;
    case DHCPV6_MSG_RELEASE:             name = "RELEASE"; break;
    case DHCPV6_MSG_DECLINE:             name = "DECLINE"; break;
    case DHCPV6_MSG_RECONFIGURE:         name = "RECONFIGURE"; break;
    case DHCPV6_MSG_INFORMATION_REQUEST: name = "INFORMATION-REQUEST"; break;
    case DHCPV6_MSG_RELAY_FORW:          name = "RELAY-FORW"; break;
    case DHCPV6_MSG_RELAY_REPL:          name = "RELAY-REPL"; break;
    default:                             name = "UNKNOWN"; break;
    }
    return copy_ascii_name(name, out_buf, out_len);
}

WASM_EXPORT DWORD Dhcpv6StatusCodeName(WORD status_code, BYTE *out_buf, DWORD out_len) {
    const char *name = NULL;
    switch (status_code) {
    case DHCPV6_STATUS_SUCCESS:         name = "Success"; break;
    case DHCPV6_STATUS_UNSPEC_FAIL:     name = "UnspecFail"; break;
    case DHCPV6_STATUS_NO_ADDRS_AVAIL:  name = "NoAddrsAvail"; break;
    case DHCPV6_STATUS_NO_BINDING:      name = "NoBinding"; break;
    case DHCPV6_STATUS_NOT_ON_LINK:     name = "NotOnLink"; break;
    case DHCPV6_STATUS_USE_MULTICAST:   name = "UseMulticast"; break;
    case DHCPV6_STATUS_NO_PREFIX_AVAIL: name = "NoPrefixAvail"; break;
    default:                            name = "UnknownStatus"; break;
    }
    return copy_ascii_name(name, out_buf, out_len);
}

/* ---- Options TLV encode/decode/lookup ---- */

WASM_EXPORT DWORD Dhcpv6AppendOption(BYTE *buf, DWORD buf_cap, DWORD *in_out_offset,
                                     WORD opt_code, const BYTE *opt_data, WORD opt_len) {
    if (buf == NULL || in_out_offset == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (opt_len > 0u && opt_data == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD off = *in_out_offset;
    DWORD need = DHCPV6_OPT_HDR_LEN + (DWORD)opt_len;
    if (off > buf_cap || need > buf_cap - off) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&buf[off], opt_code);
    write_be16(&buf[off + 2u], opt_len);
    if (opt_len > 0u) {
        mem_copy(&buf[off + DHCPV6_OPT_HDR_LEN], opt_data, opt_len);
    }
    *in_out_offset = off + need;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6AppendOptionU16(BYTE *buf, DWORD buf_cap, DWORD *in_out_offset,
                                        WORD opt_code, WORD val) {
    BYTE tmp[2];
    write_be16(tmp, val);
    return Dhcpv6AppendOption(buf, buf_cap, in_out_offset, opt_code, tmp, 2u);
}

WASM_EXPORT DWORD Dhcpv6AppendOptionU32(BYTE *buf, DWORD buf_cap, DWORD *in_out_offset,
                                        WORD opt_code, DWORD val) {
    BYTE tmp[4];
    write_be32(tmp, val);
    return Dhcpv6AppendOption(buf, buf_cap, in_out_offset, opt_code, tmp, 4u);
}

WASM_EXPORT DWORD Dhcpv6AppendOptionOro(BYTE *buf, DWORD buf_cap, DWORD *in_out_offset,
                                        const WORD *codes, DWORD count) {
    if (buf == NULL || in_out_offset == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (count == 0u) {
        return ERROR_SUCCESS;
    }
    if (codes == NULL || count > 32767u) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD data_len = (WORD)(count * 2u);
    DWORD off = *in_out_offset;
    DWORD need = DHCPV6_OPT_HDR_LEN + (DWORD)data_len;
    if (off > buf_cap || need > buf_cap - off) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&buf[off], (WORD)DHCPV6_OPT_ORO);
    write_be16(&buf[off + 2u], data_len);
    for (DWORD i = 0; i < count; i++) {
        write_be16(&buf[off + DHCPV6_OPT_HDR_LEN + i * 2u], codes[i]);
    }
    *in_out_offset = off + need;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6AppendOptionStatusCode(BYTE *buf, DWORD buf_cap,
                                               DWORD *in_out_offset, WORD status_code,
                                               const BYTE *msg, WORD msg_len) {
    if (buf == NULL || in_out_offset == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (msg_len > 0u && msg == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((DWORD)msg_len > 65533u) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD opt_len = (WORD)(2u + msg_len);
    DWORD off = *in_out_offset;
    DWORD need = DHCPV6_OPT_HDR_LEN + (DWORD)opt_len;
    if (off > buf_cap || need > buf_cap - off) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&buf[off], (WORD)DHCPV6_OPT_STATUS_CODE);
    write_be16(&buf[off + 2u], opt_len);
    write_be16(&buf[off + DHCPV6_OPT_HDR_LEN], status_code);
    if (msg_len > 0u) {
        mem_copy(&buf[off + DHCPV6_OPT_HDR_LEN + 2u], msg, msg_len);
    }
    *in_out_offset = off + need;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6NextOption(const BYTE *buf, DWORD buf_len, DWORD *in_out_off,
                                   WORD *out_code, DWORD *out_data_off,
                                   WORD *out_data_len) {
    if (buf == NULL || in_out_off == NULL || out_code == NULL ||
        out_data_off == NULL || out_data_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD off = *in_out_off;
    if (off == buf_len) {
        return ERROR_NOT_FOUND;
    }
    if (off > buf_len || buf_len - off < DHCPV6_OPT_HDR_LEN) {
        return ERROR_INVALID_DATA;
    }
    WORD code = read_be16(&buf[off]);
    WORD len = read_be16(&buf[off + 2u]);
    DWORD data_off = off + DHCPV6_OPT_HDR_LEN;
    if ((DWORD)len > buf_len - data_off) {
        return ERROR_INVALID_DATA;
    }
    *out_code = code;
    *out_data_off = data_off;
    *out_data_len = len;
    *in_out_off = data_off + (DWORD)len;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ValidateOptions(const BYTE *opts, DWORD opts_len,
                                        DWORD *out_count) {
    if (opts == NULL || out_count == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD off = 0u;
    DWORD count = 0u;
    while (off < opts_len) {
        WORD code = 0u;
        DWORD data_off = 0u;
        WORD data_len = 0u;
        DWORD rc = Dhcpv6NextOption(opts, opts_len, &off, &code, &data_off, &data_len);
        if (rc != ERROR_SUCCESS) {
            return rc;
        }
        count++;
    }
    *out_count = count;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6FindOptionAfter(const BYTE *opts, DWORD opts_len,
                                        DWORD start_off, WORD target_code,
                                        DWORD *out_next_off, DWORD *out_data_off,
                                        WORD *out_data_len) {
    if (opts == NULL || out_next_off == NULL || out_data_off == NULL ||
        out_data_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (start_off > opts_len) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD off = start_off;
    while (off < opts_len) {
        WORD code = 0u;
        DWORD data_off = 0u;
        WORD data_len = 0u;
        DWORD rc = Dhcpv6NextOption(opts, opts_len, &off, &code, &data_off, &data_len);
        if (rc != ERROR_SUCCESS) {
            return rc;
        }
        if (code == target_code) {
            *out_next_off = off;
            *out_data_off = data_off;
            *out_data_len = data_len;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD Dhcpv6FindOption(const BYTE *pkt, DWORD pkt_len, WORD target_code,
                                   DWORD *out_data_off, WORD *out_data_len) {
    if (pkt == NULL || out_data_off == NULL || out_data_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pkt_len < DHCPV6_HEADER_LEN) {
        return ERROR_INVALID_DATA;
    }
    DWORD next_off = 0u;
    return Dhcpv6FindOptionAfter(pkt, pkt_len, DHCPV6_HEADER_LEN, target_code,
                                 &next_off, out_data_off, out_data_len);
}

WASM_EXPORT DWORD Dhcpv6ParseStatusCode(const BYTE *opt_data, WORD opt_len,
                                        WORD *out_status, DWORD *out_msg_off,
                                        WORD *out_msg_len) {
    if (opt_data == NULL || out_status == NULL || out_msg_off == NULL ||
        out_msg_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (opt_len < 2u) {
        return ERROR_INVALID_DATA;
    }
    *out_status = read_be16(opt_data);
    *out_msg_off = 2u;
    *out_msg_len = (WORD)(opt_len - 2u);
    return ERROR_SUCCESS;
}

/* ---- DUID builders and validators (RFC 8415 Section 11) ---- */

WASM_EXPORT DWORD Dhcpv6BuildDuidLlt(BYTE *out_buf, DWORD out_cap, WORD hw_type,
                                     DWORD time_sec, const BYTE *ll_addr, DWORD ll_len,
                                     DWORD *out_len) {
    if (out_buf == NULL || ll_addr == NULL || out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ll_len == 0u || ll_len > DHCPV6_DUID_MAX_LEN - 8u) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD total = 8u + ll_len;
    if (out_cap < total) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&out_buf[0], (WORD)DHCPV6_DUID_LLT);
    write_be16(&out_buf[2], hw_type);
    write_be32(&out_buf[4], time_sec);
    mem_copy(&out_buf[8], ll_addr, ll_len);
    *out_len = total;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6BuildDuidEn(BYTE *out_buf, DWORD out_cap,
                                    DWORD enterprise_num, const BYTE *id_bytes,
                                    DWORD id_len, DWORD *out_len) {
    if (out_buf == NULL || id_bytes == NULL || out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (id_len == 0u || id_len > DHCPV6_DUID_MAX_LEN - 6u) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD total = 6u + id_len;
    if (out_cap < total) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&out_buf[0], (WORD)DHCPV6_DUID_EN);
    write_be32(&out_buf[2], enterprise_num);
    mem_copy(&out_buf[6], id_bytes, id_len);
    *out_len = total;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6BuildDuidLl(BYTE *out_buf, DWORD out_cap, WORD hw_type,
                                    const BYTE *ll_addr, DWORD ll_len,
                                    DWORD *out_len) {
    if (out_buf == NULL || ll_addr == NULL || out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ll_len == 0u || ll_len > DHCPV6_DUID_MAX_LEN - 4u) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD total = 4u + ll_len;
    if (out_cap < total) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&out_buf[0], (WORD)DHCPV6_DUID_LL);
    write_be16(&out_buf[2], hw_type);
    mem_copy(&out_buf[4], ll_addr, ll_len);
    *out_len = total;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ValidateDuid(const BYTE *duid, DWORD duid_len,
                                     WORD *out_type) {
    if (duid == NULL || out_type == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (duid_len < 4u || duid_len > DHCPV6_DUID_MAX_LEN) {
        return ERROR_INVALID_DATA;
    }
    WORD type = read_be16(&duid[0]);
    if (type == DHCPV6_DUID_LLT) {
        if (duid_len < 9u) {
            return ERROR_INVALID_DATA;
        }
    } else if (type == DHCPV6_DUID_EN) {
        if (duid_len < 7u) {
            return ERROR_INVALID_DATA;
        }
    } else if (type == DHCPV6_DUID_LL) {
        if (duid_len < 5u) {
            return ERROR_INVALID_DATA;
        }
    } else {
        return ERROR_INVALID_DATA;
    }
    *out_type = type;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ParseDuidLlt(const BYTE *duid, DWORD duid_len,
                                     WORD *out_hw_type, DWORD *out_time,
                                     DWORD *out_ll_off, DWORD *out_ll_len) {
    WORD type = 0u;
    DWORD rc = Dhcpv6ValidateDuid(duid, duid_len, &type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (type != DHCPV6_DUID_LLT || out_hw_type == NULL || out_time == NULL ||
        out_ll_off == NULL || out_ll_len == NULL) {
        return (type != DHCPV6_DUID_LLT) ? ERROR_INVALID_DATA : ERROR_INVALID_PARAMETER;
    }
    *out_hw_type = read_be16(&duid[2]);
    *out_time = read_be32(&duid[4]);
    *out_ll_off = 8u;
    *out_ll_len = duid_len - 8u;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ParseDuidEn(const BYTE *duid, DWORD duid_len,
                                    DWORD *out_enterprise, DWORD *out_id_off,
                                    DWORD *out_id_len) {
    WORD type = 0u;
    DWORD rc = Dhcpv6ValidateDuid(duid, duid_len, &type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (type != DHCPV6_DUID_EN || out_enterprise == NULL || out_id_off == NULL ||
        out_id_len == NULL) {
        return (type != DHCPV6_DUID_EN) ? ERROR_INVALID_DATA : ERROR_INVALID_PARAMETER;
    }
    *out_enterprise = read_be32(&duid[2]);
    *out_id_off = 6u;
    *out_id_len = duid_len - 6u;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ParseDuidLl(const BYTE *duid, DWORD duid_len,
                                    WORD *out_hw_type, DWORD *out_ll_off,
                                    DWORD *out_ll_len) {
    WORD type = 0u;
    DWORD rc = Dhcpv6ValidateDuid(duid, duid_len, &type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (type != DHCPV6_DUID_LL || out_ll_off == NULL || out_ll_len == NULL ||
        out_hw_type == NULL) {
        return (type != DHCPV6_DUID_LL) ? ERROR_INVALID_DATA : ERROR_INVALID_PARAMETER;
    }
    *out_hw_type = read_be16(&duid[2]);
    *out_ll_off = 4u;
    *out_ll_len = duid_len - 4u;
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL Dhcpv6DuidEqual(const BYTE *a, DWORD a_len,
                                 const BYTE *b, DWORD b_len) {
    if (a == NULL || b == NULL || a_len != b_len) {
        return FALSE;
    }
    return (mem_cmp(a, b, a_len) == 0) ? TRUE : FALSE;
}

/* ---- T1/T2 and lifetime validation (RFC 8415 Section 21.4/21.6) ---- */

WASM_EXPORT BOOL Dhcpv6ValidateLifetimes(DWORD preferred_lt, DWORD valid_lt) {
    if (valid_lt == DHCPV6_INFINITE_LT) {
        return TRUE;
    }
    return (preferred_lt <= valid_lt) ? TRUE : FALSE;
}

WASM_EXPORT BOOL Dhcpv6ValidateT1T2(DWORD t1, DWORD t2) {
    if (t1 == 0u || t2 == 0u) {
        return TRUE;
    }
    return (t1 <= t2) ? TRUE : FALSE;
}

WASM_EXPORT DWORD Dhcpv6ComputeDefaultT1(DWORD preferred_lt) {
    if (preferred_lt == DHCPV6_INFINITE_LT) {
        return DHCPV6_INFINITE_LT;
    }
    return preferred_lt / 2u;
}

WASM_EXPORT DWORD Dhcpv6ComputeDefaultT2(DWORD preferred_lt) {
    if (preferred_lt == DHCPV6_INFINITE_LT) {
        return DHCPV6_INFINITE_LT;
    }
    return (DWORD)(((ULONGLONG)preferred_lt * 4u) / 5u);
}

WASM_EXPORT DWORD Dhcpv6EvaluateLeaseTimers(DWORD elapsed_sec, DWORD t1, DWORD t2,
                                            DWORD preferred_lt, DWORD valid_lt) {
    DWORD flags = DHCPV6_TIMER_NONE;
    DWORD eff_t1 = (t1 == 0u) ? Dhcpv6ComputeDefaultT1(preferred_lt) : t1;
    DWORD eff_t2 = (t2 == 0u) ? Dhcpv6ComputeDefaultT2(preferred_lt) : t2;
    if (valid_lt != DHCPV6_INFINITE_LT && elapsed_sec >= valid_lt) {
        return DHCPV6_TIMER_EXPIRED | DHCPV6_TIMER_DEPRECATED |
               DHCPV6_TIMER_REBIND | DHCPV6_TIMER_RENEW;
    }
    if (preferred_lt != DHCPV6_INFINITE_LT && elapsed_sec >= preferred_lt) {
        flags |= DHCPV6_TIMER_DEPRECATED;
    }
    if (eff_t2 != DHCPV6_INFINITE_LT && elapsed_sec >= eff_t2) {
        flags |= DHCPV6_TIMER_REBIND | DHCPV6_TIMER_RENEW;
    } else if (eff_t1 != DHCPV6_INFINITE_LT && elapsed_sec >= eff_t1) {
        flags |= DHCPV6_TIMER_RENEW;
    }
    return flags;
}

/* ---- IA_NA (3), IAADDR (5), IA_PD (25), IAPREFIX (26) ---- */

WASM_EXPORT DWORD Dhcpv6AppendIaNa(BYTE *buf, DWORD buf_cap, DWORD *in_out_offset,
                                   DWORD iaid, DWORD t1, DWORD t2,
                                   const BYTE *subopts, WORD subopts_len) {
    if (buf == NULL || in_out_offset == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (subopts_len > 0u && subopts == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((DWORD)subopts_len > 65535u - 12u) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD opt_len = (WORD)(12u + subopts_len);
    DWORD off = *in_out_offset;
    DWORD need = DHCPV6_OPT_HDR_LEN + (DWORD)opt_len;
    if (off > buf_cap || need > buf_cap - off) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&buf[off], (WORD)DHCPV6_OPT_IA_NA);
    write_be16(&buf[off + 2u], opt_len);
    write_be32(&buf[off + 4u], iaid);
    write_be32(&buf[off + 8u], t1);
    write_be32(&buf[off + 12u], t2);
    if (subopts_len > 0u) {
        mem_copy(&buf[off + 16u], subopts, subopts_len);
    }
    *in_out_offset = off + need;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ParseIaNa(const BYTE *opt_data, WORD opt_len,
                                  DWORD *out_iaid, DWORD *out_t1, DWORD *out_t2,
                                  DWORD *out_sub_off, WORD *out_sub_len) {
    if (opt_data == NULL || out_iaid == NULL || out_t1 == NULL || out_t2 == NULL ||
        out_sub_off == NULL || out_sub_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (opt_len < 12u) {
        return ERROR_INVALID_DATA;
    }
    *out_iaid = read_be32(&opt_data[0]);
    *out_t1 = read_be32(&opt_data[4]);
    *out_t2 = read_be32(&opt_data[8]);
    *out_sub_off = 12u;
    *out_sub_len = (WORD)(opt_len - 12u);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6AppendIaAddr(BYTE *buf, DWORD buf_cap, DWORD *in_out_offset,
                                     const BYTE *addr16, DWORD preferred_lt,
                                     DWORD valid_lt, const BYTE *subopts,
                                     WORD subopts_len) {
    if (buf == NULL || in_out_offset == NULL || addr16 == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (subopts_len > 0u && subopts == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((DWORD)subopts_len > 65535u - 24u) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD opt_len = (WORD)(24u + subopts_len);
    DWORD off = *in_out_offset;
    DWORD need = DHCPV6_OPT_HDR_LEN + (DWORD)opt_len;
    if (off > buf_cap || need > buf_cap - off) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&buf[off], (WORD)DHCPV6_OPT_IAADDR);
    write_be16(&buf[off + 2u], opt_len);
    mem_copy(&buf[off + 4u], addr16, 16u);
    write_be32(&buf[off + 20u], preferred_lt);
    write_be32(&buf[off + 24u], valid_lt);
    if (subopts_len > 0u) {
        mem_copy(&buf[off + 28u], subopts, subopts_len);
    }
    *in_out_offset = off + need;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ParseIaAddr(const BYTE *opt_data, WORD opt_len,
                                    BYTE *out_addr16, DWORD *out_preferred_lt,
                                    DWORD *out_valid_lt, DWORD *out_sub_off,
                                    WORD *out_sub_len) {
    if (opt_data == NULL || out_addr16 == NULL || out_preferred_lt == NULL ||
        out_valid_lt == NULL || out_sub_off == NULL || out_sub_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (opt_len < 24u) {
        return ERROR_INVALID_DATA;
    }
    mem_copy(out_addr16, &opt_data[0], 16u);
    *out_preferred_lt = read_be32(&opt_data[16]);
    *out_valid_lt = read_be32(&opt_data[20]);
    *out_sub_off = 24u;
    *out_sub_len = (WORD)(opt_len - 24u);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6AppendIaPd(BYTE *buf, DWORD buf_cap, DWORD *in_out_offset,
                                   DWORD iaid, DWORD t1, DWORD t2,
                                   const BYTE *subopts, WORD subopts_len) {
    if (buf == NULL || in_out_offset == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (subopts_len > 0u && subopts == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((DWORD)subopts_len > 65535u - 12u) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD opt_len = (WORD)(12u + subopts_len);
    DWORD off = *in_out_offset;
    DWORD need = DHCPV6_OPT_HDR_LEN + (DWORD)opt_len;
    if (off > buf_cap || need > buf_cap - off) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&buf[off], (WORD)DHCPV6_OPT_IA_PD);
    write_be16(&buf[off + 2u], opt_len);
    write_be32(&buf[off + 4u], iaid);
    write_be32(&buf[off + 8u], t1);
    write_be32(&buf[off + 12u], t2);
    if (subopts_len > 0u) {
        mem_copy(&buf[off + 16u], subopts, subopts_len);
    }
    *in_out_offset = off + need;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ParseIaPd(const BYTE *opt_data, WORD opt_len,
                                  DWORD *out_iaid, DWORD *out_t1, DWORD *out_t2,
                                  DWORD *out_sub_off, WORD *out_sub_len) {
    return Dhcpv6ParseIaNa(opt_data, opt_len, out_iaid, out_t1, out_t2,
                           out_sub_off, out_sub_len);
}

WASM_EXPORT BOOL Dhcpv6ValidatePrefix(const BYTE *prefix16, BYTE prefix_len) {
    if (prefix16 == NULL || prefix_len > 128u) {
        return FALSE;
    }
    DWORD full_bytes = (DWORD)(prefix_len / 8u);
    DWORD rem_bits = (DWORD)(prefix_len % 8u);
    if (rem_bits > 0u) {
        BYTE host_mask = (BYTE)(0xFFu >> rem_bits);
        if ((prefix16[full_bytes] & host_mask) != 0u) {
            return FALSE;
        }
        full_bytes++;
    }
    for (DWORD i = full_bytes; i < 16u; i++) {
        if (prefix16[i] != 0u) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT DWORD Dhcpv6AppendIaPrefix(BYTE *buf, DWORD buf_cap, DWORD *in_out_offset,
                                       DWORD preferred_lt, DWORD valid_lt,
                                       BYTE prefix_len, const BYTE *prefix16,
                                       const BYTE *subopts, WORD subopts_len) {
    if (buf == NULL || in_out_offset == NULL || prefix16 == NULL ||
        prefix_len > 128u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (subopts_len > 0u && subopts == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((DWORD)subopts_len > 65535u - 25u) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD opt_len = (WORD)(25u + subopts_len);
    DWORD off = *in_out_offset;
    DWORD need = DHCPV6_OPT_HDR_LEN + (DWORD)opt_len;
    if (off > buf_cap || need > buf_cap - off) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    write_be16(&buf[off], (WORD)DHCPV6_OPT_IAPREFIX);
    write_be16(&buf[off + 2u], opt_len);
    write_be32(&buf[off + 4u], preferred_lt);
    write_be32(&buf[off + 8u], valid_lt);
    buf[off + 12u] = prefix_len;
    mem_copy(&buf[off + 13u], prefix16, 16u);
    if (subopts_len > 0u) {
        mem_copy(&buf[off + 29u], subopts, subopts_len);
    }
    *in_out_offset = off + need;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ParseIaPrefix(const BYTE *opt_data, WORD opt_len,
                                      DWORD *out_preferred_lt, DWORD *out_valid_lt,
                                      BYTE *out_prefix_len, BYTE *out_prefix16,
                                      DWORD *out_sub_off, WORD *out_sub_len) {
    if (opt_data == NULL || out_preferred_lt == NULL || out_valid_lt == NULL ||
        out_prefix_len == NULL || out_prefix16 == NULL || out_sub_off == NULL ||
        out_sub_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (opt_len < 25u) {
        return ERROR_INVALID_DATA;
    }
    BYTE plen = opt_data[8];
    if (plen > 128u) {
        return ERROR_INVALID_DATA;
    }
    *out_preferred_lt = read_be32(&opt_data[0]);
    *out_valid_lt = read_be32(&opt_data[4]);
    *out_prefix_len = plen;
    mem_copy(out_prefix16, &opt_data[9], 16u);
    *out_sub_off = 25u;
    *out_sub_len = (WORD)(opt_len - 25u);
    return ERROR_SUCCESS;
}

/* ---- DNS options (RFC 3646: OPTION_DNS_SERVERS=23, OPTION_DOMAIN_LIST=24) ---- */

WASM_EXPORT DWORD Dhcpv6AppendDnsServers(BYTE *buf, DWORD buf_cap,
                                         DWORD *in_out_offset,
                                         const BYTE *addrs, DWORD addr_count) {
    if (buf == NULL || in_out_offset == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (addr_count == 0u) {
        return ERROR_SUCCESS;
    }
    if (addrs == NULL || addr_count > 4095u) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD opt_len = (WORD)(addr_count * 16u);
    return Dhcpv6AppendOption(buf, buf_cap, in_out_offset,
                              (WORD)DHCPV6_OPT_DNS_SERVERS, addrs, opt_len);
}

WASM_EXPORT DWORD Dhcpv6ParseDnsServers(const BYTE *opt_data, WORD opt_len,
                                        BYTE *out_addrs, DWORD max_addrs,
                                        DWORD *out_count) {
    if (opt_data == NULL || out_count == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (opt_len == 0u || (opt_len % 16u) != 0u) {
        return ERROR_INVALID_DATA;
    }
    DWORD count = (DWORD)(opt_len / 16u);
    *out_count = count;
    if (out_addrs != NULL && max_addrs > 0u) {
        DWORD copy_count = (count < max_addrs) ? count : max_addrs;
        mem_copy(out_addrs, opt_data, copy_count * 16u);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6EncodeDomainList(const BYTE *ascii_csv, DWORD ascii_len,
                                         BYTE *out_wire, DWORD wire_cap,
                                         DWORD *out_wire_len) {
    if (ascii_csv == NULL || out_wire == NULL || out_wire_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD pos = 0u;
    DWORD out_pos = 0u;
    while (pos < ascii_len) {
        while (pos < ascii_len &&
               (ascii_csv[pos] == ' ' || ascii_csv[pos] == '\t' ||
                ascii_csv[pos] == ',')) {
            pos++;
        }
        if (pos >= ascii_len) {
            break;
        }
        DWORD name_start = out_pos;
        DWORD name_len = 0u;
        while (pos < ascii_len && ascii_csv[pos] != ',' &&
               ascii_csv[pos] != ' ' && ascii_csv[pos] != '\t') {
            DWORD label_start = pos;
            while (pos < ascii_len && ascii_csv[pos] != '.' &&
                   ascii_csv[pos] != ',' && ascii_csv[pos] != ' ' &&
                   ascii_csv[pos] != '\t') {
                pos++;
            }
            DWORD label_len = pos - label_start;
            if (label_len == 0u) {
                if (pos < ascii_len && ascii_csv[pos] == '.') {
                    pos++;
                    break;
                }
                return ERROR_INVALID_DATA;
            }
            if (label_len > 63u) {
                return ERROR_INVALID_DATA;
            }
            name_len += label_len + 1u;
            if (name_len > 255u) {
                return ERROR_INVALID_DATA;
            }
            if (out_pos + 1u + label_len > wire_cap) {
                return ERROR_INSUFFICIENT_BUFFER;
            }
            out_wire[out_pos++] = (BYTE)label_len;
            mem_copy(&out_wire[out_pos], &ascii_csv[label_start], label_len);
            out_pos += label_len;
            if (pos < ascii_len && ascii_csv[pos] == '.') {
                pos++;
            }
        }
        if (out_pos == name_start) {
            continue;
        }
        if (out_pos + 1u > wire_cap) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        out_wire[out_pos++] = 0u;
    }
    *out_wire_len = out_pos;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6DecodeDomainList(const BYTE *wire, DWORD wire_len,
                                         BYTE *out_ascii, DWORD ascii_cap,
                                         DWORD *out_ascii_len,
                                         DWORD *out_count) {
    if (wire == NULL || out_ascii_len == NULL || out_count == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD pos = 0u;
    DWORD out_pos = 0u;
    DWORD count = 0u;
    while (pos < wire_len) {
        if (count > 0u) {
            if (out_ascii != NULL && out_pos < ascii_cap) {
                out_ascii[out_pos] = ',';
            }
            out_pos++;
        }
        BOOL first_label = TRUE;
        DWORD name_wire_len = 0u;
        for (;;) {
            if (pos >= wire_len) {
                return ERROR_INVALID_DATA;
            }
            BYTE llen = wire[pos++];
            if (llen == 0u) {
                break;
            }
            if ((llen & 0xC0u) != 0u || llen > 63u) {
                return ERROR_INVALID_DATA;
            }
            if ((DWORD)llen > wire_len - pos) {
                return ERROR_INVALID_DATA;
            }
            name_wire_len += (DWORD)llen + 1u;
            if (name_wire_len > 255u) {
                return ERROR_INVALID_DATA;
            }
            if (!first_label) {
                if (out_ascii != NULL && out_pos < ascii_cap) {
                    out_ascii[out_pos] = '.';
                }
                out_pos++;
            }
            if (out_ascii != NULL) {
                for (BYTE i = 0; i < llen; i++) {
                    if (out_pos + i < ascii_cap) {
                        out_ascii[out_pos + i] = wire[pos + i];
                    }
                }
            }
            out_pos += llen;
            pos += llen;
            first_label = FALSE;
        }
        if (first_label) {
            return ERROR_INVALID_DATA;
        }
        count++;
    }
    *out_ascii_len = out_pos;
    *out_count = count;
    if (out_ascii != NULL && out_pos >= ascii_cap && ascii_cap > 0u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    return ERROR_SUCCESS;
}

/* ---- Packet builders (RFC 8415) ---- */

INTERNAL DWORD build_client_ia_pkt(BYTE msg_type, BYTE *out_buf, DWORD out_cap,
                                   DWORD tx_id,
                                   const BYTE *client_duid, DWORD client_duid_len,
                                   const BYTE *server_duid, DWORD server_duid_len,
                                   DWORD iaid, const BYTE *addr16,
                                   DWORD preferred_lt, DWORD valid_lt,
                                   WORD elapsed_cs, const WORD *oro, DWORD oro_count,
                                   BOOL rapid_commit, BOOL is_pd,
                                   BYTE prefix_len, DWORD *out_len) {
    if (out_buf == NULL || client_duid == NULL || out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD duid_type = 0u;
    DWORD rc = Dhcpv6ValidateDuid(client_duid, client_duid_len, &duid_type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (server_duid != NULL && server_duid_len > 0u) {
        rc = Dhcpv6ValidateDuid(server_duid, server_duid_len, &duid_type);
        if (rc != ERROR_SUCCESS) {
            return rc;
        }
    }
    rc = Dhcpv6PackHeader(out_buf, out_cap, msg_type, tx_id);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    DWORD off = DHCPV6_HEADER_LEN;
    rc = Dhcpv6AppendOption(out_buf, out_cap, &off, (WORD)DHCPV6_OPT_CLIENTID,
                            client_duid, (WORD)client_duid_len);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (server_duid != NULL && server_duid_len > 0u) {
        rc = Dhcpv6AppendOption(out_buf, out_cap, &off, (WORD)DHCPV6_OPT_SERVERID,
                                server_duid, (WORD)server_duid_len);
        if (rc != ERROR_SUCCESS) {
            return rc;
        }
    }
    rc = Dhcpv6AppendOptionU16(out_buf, out_cap, &off,
                               (WORD)DHCPV6_OPT_ELAPSED_TIME, elapsed_cs);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (rapid_commit) {
        rc = Dhcpv6AppendOption(out_buf, out_cap, &off,
                                (WORD)DHCPV6_OPT_RAPID_COMMIT, NULL, 0u);
        if (rc != ERROR_SUCCESS) {
            return rc;
        }
    }
    if (oro != NULL && oro_count > 0u) {
        rc = Dhcpv6AppendOptionOro(out_buf, out_cap, &off, oro, oro_count);
        if (rc != ERROR_SUCCESS) {
            return rc;
        }
    }

    BYTE subopts[32];
    DWORD sub_off = 0u;
    if (addr16 != NULL) {
        if (is_pd) {
            rc = Dhcpv6AppendIaPrefix(subopts, sizeof(subopts), &sub_off,
                                      preferred_lt, valid_lt, prefix_len,
                                      addr16, NULL, 0u);
        } else {
            rc = Dhcpv6AppendIaAddr(subopts, sizeof(subopts), &sub_off,
                                    addr16, preferred_lt, valid_lt, NULL, 0u);
        }
        if (rc != ERROR_SUCCESS) {
            return rc;
        }
    }
    if (is_pd) {
        rc = Dhcpv6AppendIaPd(out_buf, out_cap, &off, iaid, 0u, 0u,
                              subopts, (WORD)sub_off);
    } else {
        rc = Dhcpv6AppendIaNa(out_buf, out_cap, &off, iaid, 0u, 0u,
                              subopts, (WORD)sub_off);
    }
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    *out_len = off;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6BuildSolicit(BYTE *out_buf, DWORD out_cap, DWORD tx_id,
                                     const BYTE *client_duid, DWORD client_duid_len,
                                     DWORD iaid, WORD elapsed_cs,
                                     const WORD *oro, DWORD oro_count,
                                     BOOL rapid_commit, DWORD *out_len) {
    return build_client_ia_pkt((BYTE)DHCPV6_MSG_SOLICIT, out_buf, out_cap, tx_id,
                               client_duid, client_duid_len, NULL, 0u, iaid, NULL,
                               0u, 0u, elapsed_cs, oro, oro_count, rapid_commit,
                               FALSE, 0u, out_len);
}

WASM_EXPORT DWORD Dhcpv6BuildSolicitPd(BYTE *out_buf, DWORD out_cap, DWORD tx_id,
                                       const BYTE *client_duid, DWORD client_duid_len,
                                       DWORD iaid, BYTE prefix_len_hint,
                                       WORD elapsed_cs, const WORD *oro,
                                       DWORD oro_count, BOOL rapid_commit,
                                       DWORD *out_len) {
    BYTE zero_prefix[16];
    mem_set(zero_prefix, 0, 16u);
    const BYTE *hint_ptr = (prefix_len_hint > 0u && prefix_len_hint <= 128u)
                               ? zero_prefix
                               : NULL;
    return build_client_ia_pkt((BYTE)DHCPV6_MSG_SOLICIT, out_buf, out_cap, tx_id,
                               client_duid, client_duid_len, NULL, 0u, iaid,
                               hint_ptr, 0u, 0u, elapsed_cs, oro, oro_count,
                               rapid_commit, TRUE, prefix_len_hint, out_len);
}

WASM_EXPORT DWORD Dhcpv6BuildAdvertise(BYTE *out_buf, DWORD out_cap, DWORD tx_id,
                                       const BYTE *client_duid, DWORD client_duid_len,
                                       const BYTE *server_duid, DWORD server_duid_len,
                                       DWORD iaid, DWORD t1, DWORD t2,
                                       const BYTE *addr16, DWORD preferred_lt,
                                       DWORD valid_lt, BYTE preference,
                                       WORD status_code, DWORD *out_len) {
    if (out_buf == NULL || client_duid == NULL || server_duid == NULL ||
        out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD duid_type = 0u;
    DWORD rc = Dhcpv6ValidateDuid(client_duid, client_duid_len, &duid_type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    rc = Dhcpv6ValidateDuid(server_duid, server_duid_len, &duid_type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (!Dhcpv6ValidateT1T2(t1, t2) ||
        !Dhcpv6ValidateLifetimes(preferred_lt, valid_lt)) {
        return ERROR_INVALID_PARAMETER;
    }
    rc = Dhcpv6PackHeader(out_buf, out_cap, (BYTE)DHCPV6_MSG_ADVERTISE, tx_id);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    DWORD off = DHCPV6_HEADER_LEN;
    rc = Dhcpv6AppendOption(out_buf, out_cap, &off, (WORD)DHCPV6_OPT_CLIENTID,
                            client_duid, (WORD)client_duid_len);
    if (rc != ERROR_SUCCESS) return rc;
    rc = Dhcpv6AppendOption(out_buf, out_cap, &off, (WORD)DHCPV6_OPT_SERVERID,
                            server_duid, (WORD)server_duid_len);
    if (rc != ERROR_SUCCESS) return rc;
    if (preference > 0u) {
        rc = Dhcpv6AppendOption(out_buf, out_cap, &off,
                                (WORD)DHCPV6_OPT_PREFERENCE, &preference, 1u);
        if (rc != ERROR_SUCCESS) return rc;
    }
    if (addr16 != NULL) {
        BYTE sub[36];
        DWORD sub_off = 0u;
        rc = Dhcpv6AppendIaAddr(sub, sizeof(sub), &sub_off, addr16,
                                preferred_lt, valid_lt, NULL, 0u);
        if (rc != ERROR_SUCCESS) return rc;
        rc = Dhcpv6AppendIaNa(out_buf, out_cap, &off, iaid, t1, t2,
                              sub, (WORD)sub_off);
        if (rc != ERROR_SUCCESS) return rc;
    }
    rc = Dhcpv6AppendOptionStatusCode(out_buf, out_cap, &off, status_code, NULL, 0u);
    if (rc != ERROR_SUCCESS) return rc;
    *out_len = off;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6BuildRequest(BYTE *out_buf, DWORD out_cap, DWORD tx_id,
                                     const BYTE *client_duid, DWORD client_duid_len,
                                     const BYTE *server_duid, DWORD server_duid_len,
                                     DWORD iaid, const BYTE *addr16,
                                     DWORD preferred_lt, DWORD valid_lt,
                                     WORD elapsed_cs, const WORD *oro,
                                     DWORD oro_count, DWORD *out_len) {
    if (server_duid == NULL || server_duid_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return build_client_ia_pkt((BYTE)DHCPV6_MSG_REQUEST, out_buf, out_cap, tx_id,
                               client_duid, client_duid_len, server_duid,
                               server_duid_len, iaid, addr16, preferred_lt,
                               valid_lt, elapsed_cs, oro, oro_count, FALSE,
                               FALSE, 0u, out_len);
}

WASM_EXPORT DWORD Dhcpv6BuildReply(BYTE *out_buf, DWORD out_cap, DWORD tx_id,
                                   const BYTE *client_duid, DWORD client_duid_len,
                                   const BYTE *server_duid, DWORD server_duid_len,
                                   DWORD iaid, DWORD t1, DWORD t2,
                                   const BYTE *addr16, DWORD preferred_lt,
                                   DWORD valid_lt, const BYTE *dns_addrs,
                                   DWORD dns_count, WORD status_code,
                                   DWORD *out_len) {
    if (out_buf == NULL || client_duid == NULL || server_duid == NULL ||
        out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    WORD duid_type = 0u;
    DWORD rc = Dhcpv6ValidateDuid(client_duid, client_duid_len, &duid_type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    rc = Dhcpv6ValidateDuid(server_duid, server_duid_len, &duid_type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (!Dhcpv6ValidateT1T2(t1, t2) ||
        !Dhcpv6ValidateLifetimes(preferred_lt, valid_lt)) {
        return ERROR_INVALID_PARAMETER;
    }
    rc = Dhcpv6PackHeader(out_buf, out_cap, (BYTE)DHCPV6_MSG_REPLY, tx_id);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    DWORD off = DHCPV6_HEADER_LEN;
    rc = Dhcpv6AppendOption(out_buf, out_cap, &off, (WORD)DHCPV6_OPT_CLIENTID,
                            client_duid, (WORD)client_duid_len);
    if (rc != ERROR_SUCCESS) return rc;
    rc = Dhcpv6AppendOption(out_buf, out_cap, &off, (WORD)DHCPV6_OPT_SERVERID,
                            server_duid, (WORD)server_duid_len);
    if (rc != ERROR_SUCCESS) return rc;
    if (addr16 != NULL) {
        BYTE sub[36];
        DWORD sub_off = 0u;
        rc = Dhcpv6AppendIaAddr(sub, sizeof(sub), &sub_off, addr16,
                                preferred_lt, valid_lt, NULL, 0u);
        if (rc != ERROR_SUCCESS) return rc;
        rc = Dhcpv6AppendIaNa(out_buf, out_cap, &off, iaid, t1, t2,
                              sub, (WORD)sub_off);
        if (rc != ERROR_SUCCESS) return rc;
    }
    if (dns_addrs != NULL && dns_count > 0u) {
        rc = Dhcpv6AppendDnsServers(out_buf, out_cap, &off, dns_addrs, dns_count);
        if (rc != ERROR_SUCCESS) return rc;
    }
    rc = Dhcpv6AppendOptionStatusCode(out_buf, out_cap, &off, status_code, NULL, 0u);
    if (rc != ERROR_SUCCESS) return rc;
    *out_len = off;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6BuildRenew(BYTE *out_buf, DWORD out_cap, DWORD tx_id,
                                   const BYTE *client_duid, DWORD client_duid_len,
                                   const BYTE *server_duid, DWORD server_duid_len,
                                   DWORD iaid, const BYTE *addr16,
                                   DWORD preferred_lt, DWORD valid_lt,
                                   WORD elapsed_cs, const WORD *oro,
                                   DWORD oro_count, DWORD *out_len) {
    if (server_duid == NULL || server_duid_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return build_client_ia_pkt((BYTE)DHCPV6_MSG_RENEW, out_buf, out_cap, tx_id,
                               client_duid, client_duid_len, server_duid,
                               server_duid_len, iaid, addr16, preferred_lt,
                               valid_lt, elapsed_cs, oro, oro_count, FALSE,
                               FALSE, 0u, out_len);
}

WASM_EXPORT DWORD Dhcpv6BuildRebind(BYTE *out_buf, DWORD out_cap, DWORD tx_id,
                                    const BYTE *client_duid, DWORD client_duid_len,
                                    DWORD iaid, const BYTE *addr16,
                                    DWORD preferred_lt, DWORD valid_lt,
                                    WORD elapsed_cs, const WORD *oro,
                                    DWORD oro_count, DWORD *out_len) {
    return build_client_ia_pkt((BYTE)DHCPV6_MSG_REBIND, out_buf, out_cap, tx_id,
                               client_duid, client_duid_len, NULL, 0u, iaid,
                               addr16, preferred_lt, valid_lt, elapsed_cs,
                               oro, oro_count, FALSE, FALSE, 0u, out_len);
}

WASM_EXPORT DWORD Dhcpv6BuildRelease(BYTE *out_buf, DWORD out_cap, DWORD tx_id,
                                     const BYTE *client_duid, DWORD client_duid_len,
                                     const BYTE *server_duid, DWORD server_duid_len,
                                     DWORD iaid, const BYTE *addr16,
                                     DWORD preferred_lt, DWORD valid_lt,
                                     WORD elapsed_cs, DWORD *out_len) {
    if (server_duid == NULL || server_duid_len == 0u || addr16 == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    return build_client_ia_pkt((BYTE)DHCPV6_MSG_RELEASE, out_buf, out_cap, tx_id,
                               client_duid, client_duid_len, server_duid,
                               server_duid_len, iaid, addr16, preferred_lt,
                               valid_lt, elapsed_cs, NULL, 0u, FALSE,
                               FALSE, 0u, out_len);
}

WASM_EXPORT DWORD Dhcpv6BuildInformationRequest(BYTE *out_buf, DWORD out_cap,
                                                DWORD tx_id,
                                                const BYTE *client_duid,
                                                DWORD client_duid_len,
                                                WORD elapsed_cs,
                                                const WORD *oro, DWORD oro_count,
                                                DWORD *out_len) {
    if (out_buf == NULL || out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD rc = Dhcpv6PackHeader(out_buf, out_cap,
                                (BYTE)DHCPV6_MSG_INFORMATION_REQUEST, tx_id);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    DWORD off = DHCPV6_HEADER_LEN;
    if (client_duid != NULL && client_duid_len > 0u) {
        WORD duid_type = 0u;
        rc = Dhcpv6ValidateDuid(client_duid, client_duid_len, &duid_type);
        if (rc != ERROR_SUCCESS) {
            return rc;
        }
        rc = Dhcpv6AppendOption(out_buf, out_cap, &off, (WORD)DHCPV6_OPT_CLIENTID,
                                client_duid, (WORD)client_duid_len);
        if (rc != ERROR_SUCCESS) return rc;
    }
    rc = Dhcpv6AppendOptionU16(out_buf, out_cap, &off,
                               (WORD)DHCPV6_OPT_ELAPSED_TIME, elapsed_cs);
    if (rc != ERROR_SUCCESS) return rc;
    if (oro != NULL && oro_count > 0u) {
        rc = Dhcpv6AppendOptionOro(out_buf, out_cap, &off, oro, oro_count);
        if (rc != ERROR_SUCCESS) return rc;
    }
    *out_len = off;
    return ERROR_SUCCESS;
}

/* ---- Lease state machine (static pool of DHCPV6_MAX_LEASES) ---- */

typedef struct {
    BOOL  used;
    DWORD if_index;
    DWORD iaid;
    BOOL  is_pd;
    DWORD state;
    DWORD tx_id;
    DWORD acquired_sec;
    DWORD state_enter_sec;
    DWORD t1;
    DWORD t2;
    DWORD preferred_lt;
    DWORD valid_lt;
    BYTE  prefix_len;
    BYTE  addr[16];
    BYTE  client_duid[DHCPV6_DUID_MAX_LEN];
    DWORD client_duid_len;
    BYTE  server_duid[DHCPV6_DUID_MAX_LEN];
    DWORD server_duid_len;
    BYTE  dns_servers[DHCPV6_MAX_DNS_SERVERS * 16u];
    DWORD dns_count;
    BYTE  domain_list[DHCPV6_MAX_DOMAIN_LIST];
    DWORD domain_list_len;
    WORD  last_status;
} DHCPV6_LEASE;

static DHCPV6_LEASE g_leases[DHCPV6_MAX_LEASES];

INTERNAL DHCPV6_LEASE *get_lease(DWORD handle) {
    if (handle == 0u || handle > DHCPV6_MAX_LEASES) {
        return NULL;
    }
    DHCPV6_LEASE *lease = &g_leases[handle - 1u];
    return lease->used ? lease : NULL;
}

WASM_EXPORT void Dhcpv6LeaseResetAll(void) {
    mem_set(g_leases, 0, sizeof(g_leases));
}

WASM_EXPORT DWORD Dhcpv6LeaseCreate(DWORD if_index, DWORD iaid, BYTE is_pd,
                                    DWORD *out_handle) {
    if (out_handle == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (DWORD i = 0; i < DHCPV6_MAX_LEASES; i++) {
        if (!g_leases[i].used) {
            mem_set(&g_leases[i], 0, sizeof(DHCPV6_LEASE));
            g_leases[i].used = TRUE;
            g_leases[i].if_index = if_index;
            g_leases[i].iaid = iaid;
            g_leases[i].is_pd = is_pd ? TRUE : FALSE;
            g_leases[i].state = DHCPV6_STATE_INIT;
            *out_handle = i + 1u;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT DWORD Dhcpv6LeaseDestroy(DWORD handle) {
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    mem_set(lease, 0, sizeof(DHCPV6_LEASE));
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseGetState(DWORD handle, DWORD *out_state) {
    if (out_state == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    *out_state = lease->state;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseSetClientDuid(DWORD handle, const BYTE *duid,
                                           DWORD duid_len) {
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    WORD duid_type = 0u;
    DWORD rc = Dhcpv6ValidateDuid(duid, duid_len, &duid_type);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    mem_copy(lease->client_duid, duid, duid_len);
    lease->client_duid_len = duid_len;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseStartSolicit(DWORD handle, DWORD tx_id,
                                          DWORD now_sec, BYTE *out_pkt,
                                          DWORD pkt_cap, DWORD *out_pkt_len) {
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (lease->client_duid_len == 0u) {
        return ERROR_INVALID_STATE;
    }
    WORD oro[2] = { (WORD)DHCPV6_OPT_DNS_SERVERS, (WORD)DHCPV6_OPT_DOMAIN_LIST };
    DWORD rc;
    if (lease->is_pd) {
        rc = Dhcpv6BuildSolicitPd(out_pkt, pkt_cap, tx_id,
                                  lease->client_duid, lease->client_duid_len,
                                  lease->iaid, lease->prefix_len, 0u,
                                  oro, 2u, FALSE, out_pkt_len);
    } else {
        rc = Dhcpv6BuildSolicit(out_pkt, pkt_cap, tx_id,
                                lease->client_duid, lease->client_duid_len,
                                lease->iaid, 0u, oro, 2u, FALSE, out_pkt_len);
    }
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    lease->state = DHCPV6_STATE_SOLICITING;
    lease->tx_id = tx_id & DHCPV6_TX_ID_MASK;
    lease->state_enter_sec = now_sec;
    return ERROR_SUCCESS;
}

INTERNAL DWORD extract_ia_and_status(const BYTE *pkt, DWORD pkt_len, BOOL is_pd,
                                     DWORD expect_iaid, DWORD *out_t1,
                                     DWORD *out_t2, BYTE *out_addr16,
                                     BYTE *out_prefix_len,
                                     DWORD *out_preferred_lt,
                                     DWORD *out_valid_lt,
                                     BOOL *out_has_addr, WORD *out_status) {
    WORD target_ia = is_pd ? (WORD)DHCPV6_OPT_IA_PD : (WORD)DHCPV6_OPT_IA_NA;
    DWORD ia_off = 0u;
    WORD ia_len = 0u;
    *out_has_addr = FALSE;
    *out_status = (WORD)DHCPV6_STATUS_SUCCESS;

    DWORD top_status_off = 0u;
    WORD top_status_len = 0u;
    if (Dhcpv6FindOption(pkt, pkt_len, (WORD)DHCPV6_OPT_STATUS_CODE,
                         &top_status_off, &top_status_len) == ERROR_SUCCESS) {
        WORD st = 0u;
        DWORD msg_off = 0u;
        WORD msg_len = 0u;
        if (Dhcpv6ParseStatusCode(&pkt[top_status_off], top_status_len,
                                  &st, &msg_off, &msg_len) == ERROR_SUCCESS) {
            *out_status = st;
        }
    }

    DWORD next_off = DHCPV6_HEADER_LEN;
    while (Dhcpv6FindOptionAfter(pkt, pkt_len, next_off, target_ia,
                                 &next_off, &ia_off, &ia_len) == ERROR_SUCCESS) {
        DWORD iaid = 0u, t1 = 0u, t2 = 0u, sub_off = 0u;
        WORD sub_len = 0u;
        if (Dhcpv6ParseIaNa(&pkt[ia_off], ia_len, &iaid, &t1, &t2,
                            &sub_off, &sub_len) != ERROR_SUCCESS) {
            return ERROR_INVALID_DATA;
        }
        if (iaid != expect_iaid) {
            continue;
        }
        if (!Dhcpv6ValidateT1T2(t1, t2)) {
            return ERROR_INVALID_DATA;
        }
        *out_t1 = t1;
        *out_t2 = t2;

        const BYTE *subs = &pkt[ia_off + sub_off];
        DWORD st_off = 0u, st_next = 0u;
        WORD st_len = 0u;
        if (Dhcpv6FindOptionAfter(subs, sub_len, 0u,
                                  (WORD)DHCPV6_OPT_STATUS_CODE,
                                  &st_next, &st_off, &st_len) == ERROR_SUCCESS) {
            WORD st = 0u;
            DWORD msg_off = 0u;
            WORD msg_len = 0u;
            if (Dhcpv6ParseStatusCode(&subs[st_off], st_len, &st,
                                      &msg_off, &msg_len) == ERROR_SUCCESS) {
                *out_status = st;
            }
        }

        WORD sub_code = is_pd ? (WORD)DHCPV6_OPT_IAPREFIX : (WORD)DHCPV6_OPT_IAADDR;
        DWORD addr_off = 0u, addr_next = 0u;
        WORD addr_len = 0u;
        if (Dhcpv6FindOptionAfter(subs, sub_len, 0u, sub_code,
                                  &addr_next, &addr_off, &addr_len) == ERROR_SUCCESS) {
            DWORD pref = 0u, valid = 0u, asub_off = 0u;
            WORD asub_len = 0u;
            if (is_pd) {
                BYTE plen = 0u;
                if (Dhcpv6ParseIaPrefix(&subs[addr_off], addr_len,
                                        &pref, &valid, &plen, out_addr16,
                                        &asub_off, &asub_len) != ERROR_SUCCESS) {
                    return ERROR_INVALID_DATA;
                }
                *out_prefix_len = plen;
            } else {
                if (Dhcpv6ParseIaAddr(&subs[addr_off], addr_len,
                                      out_addr16, &pref, &valid,
                                      &asub_off, &asub_len) != ERROR_SUCCESS) {
                    return ERROR_INVALID_DATA;
                }
                *out_prefix_len = 128u;
            }
            if (!Dhcpv6ValidateLifetimes(pref, valid)) {
                return ERROR_INVALID_DATA;
            }
            *out_preferred_lt = pref;
            *out_valid_lt = valid;
            *out_has_addr = TRUE;
        }
        return ERROR_SUCCESS;
    }
    return ERROR_NOT_FOUND;
}

INTERNAL void store_dns_options(DHCPV6_LEASE *lease, const BYTE *pkt, DWORD pkt_len) {
    DWORD off = 0u;
    WORD len = 0u;
    if (Dhcpv6FindOption(pkt, pkt_len, (WORD)DHCPV6_OPT_DNS_SERVERS,
                         &off, &len) == ERROR_SUCCESS) {
        DWORD count = 0u;
        if (Dhcpv6ParseDnsServers(&pkt[off], len, lease->dns_servers,
                                  DHCPV6_MAX_DNS_SERVERS,
                                  &count) == ERROR_SUCCESS) {
            lease->dns_count = (count < DHCPV6_MAX_DNS_SERVERS)
                                   ? count
                                   : DHCPV6_MAX_DNS_SERVERS;
        }
    }
    if (Dhcpv6FindOption(pkt, pkt_len, (WORD)DHCPV6_OPT_DOMAIN_LIST,
                         &off, &len) == ERROR_SUCCESS) {
        DWORD out_len = 0u;
        DWORD count = 0u;
        DWORD rc = Dhcpv6DecodeDomainList(&pkt[off], len, lease->domain_list,
                                          DHCPV6_MAX_DOMAIN_LIST - 1u,
                                          &out_len, &count);
        if (rc == ERROR_SUCCESS && out_len < DHCPV6_MAX_DOMAIN_LIST) {
            lease->domain_list[out_len] = 0;
            lease->domain_list_len = out_len;
        }
    }
}

WASM_EXPORT DWORD Dhcpv6LeaseProcessPacket(DWORD handle, const BYTE *pkt,
                                           DWORD pkt_len, DWORD now_sec,
                                           BYTE *out_reply_pkt, DWORD reply_cap,
                                           DWORD *out_reply_len) {
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (out_reply_len != NULL) {
        *out_reply_len = 0u;
    }
    BYTE msg_type = 0u;
    DWORD tx_id = 0u;
    DWORD rc = Dhcpv6ParseHeader(pkt, pkt_len, &msg_type, &tx_id);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    DWORD opt_count = 0u;
    rc = Dhcpv6ValidateOptions(&pkt[DHCPV6_HEADER_LEN], pkt_len - DHCPV6_HEADER_LEN,
                               &opt_count);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    if (tx_id != lease->tx_id) {
        return ERROR_INVALID_DATA;
    }

    /* Validate matching CLIENTID */
    DWORD cid_off = 0u;
    WORD cid_len = 0u;
    rc = Dhcpv6FindOption(pkt, pkt_len, (WORD)DHCPV6_OPT_CLIENTID,
                          &cid_off, &cid_len);
    if (rc != ERROR_SUCCESS ||
        !Dhcpv6DuidEqual(&pkt[cid_off], cid_len,
                         lease->client_duid, lease->client_duid_len)) {
        return ERROR_INVALID_DATA;
    }

    /* Require valid SERVERID */
    DWORD sid_off = 0u;
    WORD sid_len = 0u;
    WORD sid_type = 0u;
    rc = Dhcpv6FindOption(pkt, pkt_len, (WORD)DHCPV6_OPT_SERVERID,
                          &sid_off, &sid_len);
    if (rc != ERROR_SUCCESS ||
        Dhcpv6ValidateDuid(&pkt[sid_off], sid_len, &sid_type) != ERROR_SUCCESS) {
        return ERROR_INVALID_DATA;
    }

    if (lease->state == DHCPV6_STATE_RELEASING && msg_type == DHCPV6_MSG_REPLY) {
        mem_set(lease->addr, 0, 16u);
        lease->prefix_len = 0u;
        lease->t1 = 0u;
        lease->t2 = 0u;
        lease->preferred_lt = 0u;
        lease->valid_lt = 0u;
        lease->state = DHCPV6_STATE_INIT;
        lease->state_enter_sec = now_sec;
        lease->last_status = (WORD)DHCPV6_STATUS_SUCCESS;
        return ERROR_SUCCESS;
    }

    DWORD t1 = 0u, t2 = 0u, pref = 0u, valid = 0u;
    BYTE addr[16];
    BYTE plen = 0u;
    BOOL has_addr = FALSE;
    WORD status = (WORD)DHCPV6_STATUS_SUCCESS;
    mem_set(addr, 0, 16u);
    rc = extract_ia_and_status(pkt, pkt_len, lease->is_pd, lease->iaid,
                               &t1, &t2, addr, &plen, &pref, &valid,
                               &has_addr, &status);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    lease->last_status = status;

    if (lease->state == DHCPV6_STATE_SOLICITING &&
        msg_type == DHCPV6_MSG_ADVERTISE) {
        if (status != DHCPV6_STATUS_SUCCESS || !has_addr) {
            return ERROR_NOT_FOUND;
        }
        mem_copy(lease->server_duid, &pkt[sid_off], sid_len);
        lease->server_duid_len = sid_len;
        mem_copy(lease->addr, addr, 16u);
        lease->prefix_len = plen;
        lease->preferred_lt = pref;
        lease->valid_lt = valid;
        lease->state = DHCPV6_STATE_REQUESTING;
        lease->state_enter_sec = now_sec;
        if (out_reply_pkt != NULL && out_reply_len != NULL) {
            WORD oro[2] = { (WORD)DHCPV6_OPT_DNS_SERVERS,
                            (WORD)DHCPV6_OPT_DOMAIN_LIST };
            rc = build_client_ia_pkt((BYTE)DHCPV6_MSG_REQUEST,
                                     out_reply_pkt, reply_cap, tx_id,
                                     lease->client_duid, lease->client_duid_len,
                                     lease->server_duid, lease->server_duid_len,
                                     lease->iaid, addr, pref, valid, 0u,
                                     oro, 2u, FALSE, lease->is_pd, plen,
                                     out_reply_len);
            if (rc != ERROR_SUCCESS) {
                return rc;
            }
        }
        return ERROR_SUCCESS;
    }

    if (msg_type == DHCPV6_MSG_REPLY &&
        (lease->state == DHCPV6_STATE_SOLICITING ||
         lease->state == DHCPV6_STATE_REQUESTING ||
         lease->state == DHCPV6_STATE_RENEWING ||
         lease->state == DHCPV6_STATE_REBINDING)) {
        if (status == DHCPV6_STATUS_NO_ADDRS_AVAIL ||
            status == DHCPV6_STATUS_NO_PREFIX_AVAIL ||
            status == DHCPV6_STATUS_NO_BINDING ||
            (has_addr && valid == 0u)) {
            lease->state = DHCPV6_STATE_EXPIRED;
            lease->state_enter_sec = now_sec;
            return ERROR_SUCCESS;
        }
        if (status != DHCPV6_STATUS_SUCCESS || !has_addr) {
            return ERROR_INVALID_DATA;
        }
        mem_copy(lease->server_duid, &pkt[sid_off], sid_len);
        lease->server_duid_len = sid_len;
        mem_copy(lease->addr, addr, 16u);
        lease->prefix_len = plen;
        lease->t1 = (t1 == 0u) ? Dhcpv6ComputeDefaultT1(pref) : t1;
        lease->t2 = (t2 == 0u) ? Dhcpv6ComputeDefaultT2(pref) : t2;
        lease->preferred_lt = pref;
        lease->valid_lt = valid;
        lease->acquired_sec = now_sec;
        lease->state_enter_sec = now_sec;
        lease->state = DHCPV6_STATE_BOUND;
        store_dns_options(lease, pkt, pkt_len);
        return ERROR_SUCCESS;
    }

    return ERROR_INVALID_STATE;
}

WASM_EXPORT DWORD Dhcpv6LeaseTick(DWORD handle, DWORD now_sec, DWORD new_tx_id,
                                  BYTE *out_pkt, DWORD pkt_cap,
                                  DWORD *out_pkt_len) {
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (out_pkt_len != NULL) {
        *out_pkt_len = 0u;
    }
    if (lease->state != DHCPV6_STATE_BOUND &&
        lease->state != DHCPV6_STATE_RENEWING &&
        lease->state != DHCPV6_STATE_REBINDING) {
        return ERROR_SUCCESS;
    }
    DWORD elapsed = (now_sec >= lease->acquired_sec)
                        ? (now_sec - lease->acquired_sec)
                        : 0u;
    DWORD flags = Dhcpv6EvaluateLeaseTimers(elapsed, lease->t1, lease->t2,
                                            lease->preferred_lt,
                                            lease->valid_lt);
    if (flags & DHCPV6_TIMER_EXPIRED) {
        lease->state = DHCPV6_STATE_EXPIRED;
        lease->state_enter_sec = now_sec;
        return ERROR_SUCCESS;
    }
    if ((flags & DHCPV6_TIMER_REBIND) && lease->state != DHCPV6_STATE_REBINDING) {
        lease->state = DHCPV6_STATE_REBINDING;
        lease->tx_id = new_tx_id & DHCPV6_TX_ID_MASK;
        lease->state_enter_sec = now_sec;
        if (out_pkt != NULL && out_pkt_len != NULL) {
            WORD oro[2] = { (WORD)DHCPV6_OPT_DNS_SERVERS,
                            (WORD)DHCPV6_OPT_DOMAIN_LIST };
            return build_client_ia_pkt((BYTE)DHCPV6_MSG_REBIND, out_pkt, pkt_cap,
                                       new_tx_id, lease->client_duid,
                                       lease->client_duid_len, NULL, 0u,
                                       lease->iaid, lease->addr,
                                       lease->preferred_lt, lease->valid_lt,
                                       0u, oro, 2u, FALSE, lease->is_pd,
                                       lease->prefix_len, out_pkt_len);
        }
        return ERROR_SUCCESS;
    }
    if ((flags & DHCPV6_TIMER_RENEW) && lease->state == DHCPV6_STATE_BOUND) {
        lease->state = DHCPV6_STATE_RENEWING;
        lease->tx_id = new_tx_id & DHCPV6_TX_ID_MASK;
        lease->state_enter_sec = now_sec;
        if (out_pkt != NULL && out_pkt_len != NULL &&
            lease->server_duid_len > 0u) {
            WORD oro[2] = { (WORD)DHCPV6_OPT_DNS_SERVERS,
                            (WORD)DHCPV6_OPT_DOMAIN_LIST };
            return build_client_ia_pkt((BYTE)DHCPV6_MSG_RENEW, out_pkt, pkt_cap,
                                       new_tx_id, lease->client_duid,
                                       lease->client_duid_len,
                                       lease->server_duid,
                                       lease->server_duid_len,
                                       lease->iaid, lease->addr,
                                       lease->preferred_lt, lease->valid_lt,
                                       0u, oro, 2u, FALSE, lease->is_pd,
                                       lease->prefix_len, out_pkt_len);
        }
        return ERROR_SUCCESS;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseRelease(DWORD handle, DWORD tx_id, DWORD now_sec,
                                     BYTE *out_pkt, DWORD pkt_cap,
                                     DWORD *out_pkt_len) {
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (lease->server_duid_len == 0u || lease->client_duid_len == 0u) {
        return ERROR_INVALID_STATE;
    }
    DWORD rc = build_client_ia_pkt((BYTE)DHCPV6_MSG_RELEASE, out_pkt, pkt_cap,
                                   tx_id, lease->client_duid,
                                   lease->client_duid_len, lease->server_duid,
                                   lease->server_duid_len, lease->iaid,
                                   lease->addr, lease->preferred_lt,
                                   lease->valid_lt, 0u, NULL, 0u, FALSE,
                                   lease->is_pd, lease->prefix_len, out_pkt_len);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    lease->state = DHCPV6_STATE_RELEASING;
    lease->tx_id = tx_id & DHCPV6_TX_ID_MASK;
    lease->state_enter_sec = now_sec;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseGetInfo(DWORD handle, DWORD *out_state,
                                     DWORD *out_iaid,
                                     BYTE *out_addr_or_prefix16,
                                     BYTE *out_prefix_len,
                                     DWORD *out_t1, DWORD *out_t2,
                                     DWORD *out_preferred_lt,
                                     DWORD *out_valid_lt) {
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (out_state != NULL) *out_state = lease->state;
    if (out_iaid != NULL) *out_iaid = lease->iaid;
    if (out_addr_or_prefix16 != NULL) mem_copy(out_addr_or_prefix16, lease->addr, 16u);
    if (out_prefix_len != NULL) *out_prefix_len = lease->prefix_len;
    if (out_t1 != NULL) *out_t1 = lease->t1;
    if (out_t2 != NULL) *out_t2 = lease->t2;
    if (out_preferred_lt != NULL) *out_preferred_lt = lease->preferred_lt;
    if (out_valid_lt != NULL) *out_valid_lt = lease->valid_lt;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseGetDnsCount(DWORD handle, DWORD *out_count) {
    if (out_count == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    *out_count = lease->dns_count;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseGetDnsServer(DWORD handle, DWORD index,
                                          BYTE *out_addr16) {
    if (out_addr16 == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (index >= lease->dns_count) {
        return ERROR_NOT_FOUND;
    }
    mem_copy(out_addr16, &lease->dns_servers[index * 16u], 16u);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseGetDomainList(DWORD handle, BYTE *out_buf,
                                           DWORD out_cap, DWORD *out_len) {
    if (out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    *out_len = lease->domain_list_len;
    if (out_buf != NULL && out_cap > 0u) {
        DWORD n = (lease->domain_list_len < out_cap - 1u)
                      ? lease->domain_list_len
                      : (out_cap - 1u);
        mem_copy(out_buf, lease->domain_list, n);
        out_buf[n] = 0;
        if (lease->domain_list_len >= out_cap) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6LeaseGetServerDuid(DWORD handle, BYTE *out_buf,
                                           DWORD out_cap, DWORD *out_len) {
    if (out_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DHCPV6_LEASE *lease = get_lease(handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    *out_len = lease->server_duid_len;
    if (out_buf != NULL && out_cap >= lease->server_duid_len) {
        mem_copy(out_buf, lease->server_duid, lease->server_duid_len);
        return ERROR_SUCCESS;
    }
    return (out_buf != NULL) ? ERROR_INSUFFICIENT_BUFFER : ERROR_SUCCESS;
}

/* ---- High-level dhcpv6csdk.h prefix helpers ---- */

WASM_EXPORT DWORD Dhcpv6RequestPrefix(DWORD if_index, DWORD iaid, DWORD tx_id,
                                      const BYTE *client_duid,
                                      DWORD client_duid_len,
                                      BYTE prefix_len_hint,
                                      DWORD *out_lease_handle,
                                      BYTE *out_pkt, DWORD pkt_cap,
                                      DWORD *out_pkt_len) {
    if (out_lease_handle == NULL || out_pkt == NULL || out_pkt_len == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    DWORD handle = 0u;
    DWORD rc = Dhcpv6LeaseCreate(if_index, iaid, 1u, &handle);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    rc = Dhcpv6LeaseSetClientDuid(handle, client_duid, client_duid_len);
    if (rc != ERROR_SUCCESS) {
        Dhcpv6LeaseDestroy(handle);
        return rc;
    }
    g_leases[handle - 1u].prefix_len = prefix_len_hint;
    rc = Dhcpv6LeaseStartSolicit(handle, tx_id, 0u, out_pkt, pkt_cap, out_pkt_len);
    if (rc != ERROR_SUCCESS) {
        Dhcpv6LeaseDestroy(handle);
        return rc;
    }
    *out_lease_handle = handle;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6RenewPrefix(DWORD lease_handle, DWORD tx_id,
                                    DWORD now_sec, BYTE *out_pkt,
                                    DWORD pkt_cap, DWORD *out_pkt_len) {
    DHCPV6_LEASE *lease = get_lease(lease_handle);
    if (lease == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (lease->server_duid_len == 0u || lease->client_duid_len == 0u) {
        return ERROR_INVALID_STATE;
    }
    WORD oro[2] = { (WORD)DHCPV6_OPT_DNS_SERVERS, (WORD)DHCPV6_OPT_DOMAIN_LIST };
    DWORD rc = build_client_ia_pkt((BYTE)DHCPV6_MSG_RENEW, out_pkt, pkt_cap,
                                   tx_id, lease->client_duid,
                                   lease->client_duid_len, lease->server_duid,
                                   lease->server_duid_len, lease->iaid,
                                   lease->addr, lease->preferred_lt,
                                   lease->valid_lt, 0u, oro, 2u, FALSE,
                                   TRUE, lease->prefix_len, out_pkt_len);
    if (rc != ERROR_SUCCESS) {
        return rc;
    }
    lease->state = DHCPV6_STATE_RENEWING;
    lease->tx_id = tx_id & DHCPV6_TX_ID_MASK;
    lease->state_enter_sec = now_sec;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD Dhcpv6ReleasePrefix(DWORD lease_handle, DWORD tx_id,
                                      DWORD now_sec, BYTE *out_pkt,
                                      DWORD pkt_cap, DWORD *out_pkt_len) {
    return Dhcpv6LeaseRelease(lease_handle, tx_id, now_sec,
                              out_pkt, pkt_cap, out_pkt_len);
}
