/*
 * NT 5.1 (Windows XP SP1) DHCP Client core (net/dhcp/client/dhcp)
 * ported to freestanding wasm32 C.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/dhcp/inc/dhcp.h:
 *       DHCP_MESSAGE layout (236-byte fixed header + 4-byte magic cookie),
 *       DHCP_MAGIC_COOKIE_BYTE1..4 (99, 130, 83, 99 / 0x63825363),
 *       BOOT_REQUEST (1), BOOT_REPLY (2), DHCP_CLIENT_PORT (68),
 *       DHCP_SERVR_PORT (67), DHCP_BROADCAST (0x8000), DHCP_MBIT (0x4000),
 *       BOOT_SERVER_SIZE (64), BOOT_FILE_SIZE (128), hardware types,
 *       standard OPTION_* identifiers (0..255), DHCP_*_MESSAGE types (1..8).
 *   - net/dhcp/client/inc/dhcpdef.h:
 *       ADDRESS_ALLOCATION_RETRY (300), RENEWAL_RETRY (600),
 *       DHCP_MAX_RETRIES (4), DHCP_ACCEPT_RETRIES (2),
 *       DHCP_MAX_RENEW_RETRIES (3), MIN_SLEEP_TIME (5),
 *       DHCP_MINIMUM_LEASE (3600), DHCP_IPAUTOCONFIGURATION_DEFAULT_SUBNET
 *       (169.254.0.0), DHCP_IPAUTOCONFIGURATION_DEFAULT_MASK (255.255.0.0),
 *       DHCP_RESERVED_AUTOCFG_SUBNET (169.254.255.0),
 *       DHCP_RESERVED_AUTOCFG_MASK (255.255.255.0).
 *   - net/dhcp/client/dhcp/dhcpmsg.c:
 *       SendDhcpMessage minimum 300-byte padding (DHCP_MIN_SEND_RECV_PK_SIZE)
 *       and unicast vs broadcast selection relative to T2Time.
 *   - net/dhcp/client/dhcp/dhcpinit.c:
 *       CalculateTimeToSleep (T1/T2/LeaseExpires sleep interval calculation).
 *   - net/dhcp/client/dhcp/protocol.c:
 *       DhcpCalculateWaitTime (4s/8s/16s/32s backoff with +/-1s jitter)
 *       and DhcpExtractFullOrLiteOptions TLV walk with magic cookie check.
 *   - net/dhcp/client/nt/dhcp.c:
 *       T1 (50%) and T2 (87.5%) default calculation with overflow clamping.
 *   - net/dhcp/client/dhcp/autonet.c:
 *       GrandHashing LCG + cyclic hwaddr shift and reserved subnet skip loop
 *       (DHCP_IPAUTOCONFIGURATION_ATTEMPTS = 10).
 *
 * Rules:
 *   - Freestanding, zero imports, static buffers only (64 KiB wasm stack).
 *   - uint8_t / uint32_t exported params to avoid signext i8.
 *   - Byte loops instead of struct assignments or libc memcpy/memset.
 *   - 32-bit arithmetic only (no 64-bit __multi3 helpers).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Constants from net/dhcp/inc/dhcp.h ---- */

#define DHCP_CLIENT_PORT            68u
#define DHCP_SERVR_PORT             67u

#define BOOT_REQUEST                1u
#define BOOT_REPLY                  2u

#define HARDWARE_TYPE_NONE          0u
#define HARDWARE_TYPE_10MB_ETHERNET 1u
#define HARDWARE_TYPE_IEEE_802      6u
#define HARDWARE_ARCNET             7u
#define HARDWARE_PPP                8u
#define HARDWARE_1394               24u

#define DHCP_BROADCAST              0x8000u
#define DHCP_NO_BROADCAST           0x0000u
#define DHCP_MBIT                   0x4000u

#define DHCP_MAGIC_COOKIE_BYTE1     99u
#define DHCP_MAGIC_COOKIE_BYTE2     130u
#define DHCP_MAGIC_COOKIE_BYTE3     83u
#define DHCP_MAGIC_COOKIE_BYTE4     99u
#define DHCP_MAGIC_COOKIE           0x63825363u

#define BOOT_SERVER_SIZE            64u
#define BOOT_FILE_SIZE              128u
#define DHCP_CHADDR_SIZE            16u

/* Offsets in the 240-byte BOOTP/DHCP fixed header */
#define DHCP_OFF_OP                 0u
#define DHCP_OFF_HTYPE              1u
#define DHCP_OFF_HLEN               2u
#define DHCP_OFF_HOPS               3u
#define DHCP_OFF_XID                4u
#define DHCP_OFF_SECS               8u
#define DHCP_OFF_FLAGS              10u
#define DHCP_OFF_CIADDR             12u
#define DHCP_OFF_YIADDR             16u
#define DHCP_OFF_SIADDR             20u
#define DHCP_OFF_GIADDR             24u
#define DHCP_OFF_CHADDR             28u
#define DHCP_OFF_SNAME              44u
#define DHCP_OFF_FILE               108u
#define DHCP_OFF_COOKIE             236u
#define DHCP_FIXED_HEADER_SIZE      240u

#define DHCP_MIN_SEND_RECV_PK_SIZE  300u
#define BOOTP_MESSAGE_SIZE          300u
#define DHCP_MESSAGE_SIZE           576u
#define DHCP_SEND_MESSAGE_SIZE      1024u

#define INFINIT_LEASE               0xFFFFFFFFu

/* DHCP Message types (Option 53) */
#define DHCP_DISCOVER_MESSAGE       1u
#define DHCP_OFFER_MESSAGE          2u
#define DHCP_REQUEST_MESSAGE        3u
#define DHCP_DECLINE_MESSAGE        4u
#define DHCP_ACK_MESSAGE            5u
#define DHCP_NACK_MESSAGE           6u
#define DHCP_RELEASE_MESSAGE        7u
#define DHCP_INFORM_MESSAGE         8u

/* DHCP Standard Options */
#define OPTION_PAD                  0u
#define OPTION_SUBNET_MASK          1u
#define OPTION_ROUTER_ADDRESS       3u
#define OPTION_DOMAIN_NAME_SERVERS  6u
#define OPTION_HOST_NAME            12u
#define OPTION_DOMAIN_NAME          15u
#define OPTION_REQUESTED_ADDRESS    50u
#define OPTION_LEASE_TIME           51u
#define OPTION_MESSAGE_TYPE         53u
#define OPTION_SERVER_IDENTIFIER    54u
#define OPTION_PARAMETER_REQUEST_LIST 55u
#define OPTION_RENEWAL_TIME         58u
#define OPTION_REBIND_TIME          59u
#define OPTION_CLIENT_ID            61u
#define OPTION_END                  255u

/* ---- Constants from net/dhcp/client/inc/dhcpdef.h ---- */

#define ADDRESS_ALLOCATION_RETRY    300u
#define RENEWAL_RETRY               600u
#define DHCP_MAX_RETRIES            4u
#define DHCP_ACCEPT_RETRIES         2u
#define DHCP_MAX_RENEW_RETRIES      3u
#define MIN_SLEEP_TIME              5u
#define DHCP_MINIMUM_LEASE          3600u

/* APIPA / Autonet constants from dhcpdef.h and autonet.c */
#define DHCP_IPAUTOCONFIGURATION_ATTEMPTS 10u
#define APIPA_SUBNET                0xA9FE0000u /* 169.254.0.0 */
#define APIPA_MASK                  0xFFFF0000u /* 255.255.0.0 */
#define APIPA_NET_ZERO              0xA9FE0000u /* 169.254.0.0/24 excluded */
#define APIPA_NET_RESERVED          0xA9FEFF00u /* 169.254.255.0/24 reserved */
#define APIPA_SUBNET24_MASK         0xFFFFFF00u /* 255.255.255.0 */

/* Header validation status codes */
#define DHCPCLI_OK                  0u
#define DHCPCLI_ERR_NULL            1u
#define DHCPCLI_ERR_TOO_SHORT       2u
#define DHCPCLI_ERR_BAD_OP          3u
#define DHCPCLI_ERR_BAD_HLEN        4u
#define DHCPCLI_ERR_BAD_COOKIE      5u

/* RFC 2131 Lease State Machine states */
#define DHCP_STATE_INIT             0u
#define DHCP_STATE_SELECTING        1u
#define DHCP_STATE_REQUESTING       2u
#define DHCP_STATE_BOUND            3u
#define DHCP_STATE_RENEWING         4u
#define DHCP_STATE_REBINDING        5u
#define DHCP_STATE_INIT_REBOOT      6u
#define DHCP_STATE_REBOOTING        7u

/* Lease State Machine events */
#define DHCP_EVT_START              1u
#define DHCP_EVT_REBOOT             2u
#define DHCP_EVT_OFFER              3u
#define DHCP_EVT_ACK                4u
#define DHCP_EVT_NAK                5u
#define DHCP_EVT_T1                 6u
#define DHCP_EVT_T2                 7u
#define DHCP_EVT_EXPIRE             8u
#define DHCP_EVT_RELEASE            9u
#define DHCP_EVT_DECLINE            10u
#define DHCP_EVT_TIMEOUT            11u
#define DHCP_EVT_LINK_DOWN          12u

/* ---- Static scratch buffers (no heap, no large stack locals) ---- */

#define DHCPCLI_BUF_SIZE            2048u
#define DHCPCLI_OUT_SIZE            256u

static uint8_t  g_pkt_buf[DHCPCLI_BUF_SIZE];
static uint8_t  g_out_buf[DHCPCLI_OUT_SIZE];

/* Static TLV walker cursor */
static const uint8_t *g_walk_buf = NULL;
static uint32_t g_walk_len = 0u;
static uint32_t g_walk_pos = 0u;

/* Static lease FSM context */
static uint32_t g_fsm_state = DHCP_STATE_INIT;
static uint32_t g_fsm_ip = 0u;
static uint32_t g_fsm_server_id = 0u;
static uint32_t g_fsm_obtained = 0u;
static uint32_t g_fsm_lease = 0u;
static uint32_t g_fsm_t1 = 0u;
static uint32_t g_fsm_t2 = 0u;
static uint32_t g_fsm_expires = 0u;
static uint32_t g_fsm_xid = 0u;
static uint32_t g_fsm_retries = 0u;

/* ---- Internal byte & endian helpers (no libc imports) ---- */

static void dhcpcli_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void dhcpcli_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8)  & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* Overflow-safe saturating addition for 32-bit epoch seconds */
static uint32_t add_sat_u32(uint32_t a, uint32_t b) {
    uint32_t sum = a + b;
    if (sum < a) {
        return INFINIT_LEASE;
    }
    return sum;
}

/* ---- Buffer access exports ---- */

WASM_EXPORT uint8_t *dhcpcli_get_buf_ptr(void) {
    return g_pkt_buf;
}

WASM_EXPORT uint32_t dhcpcli_get_buf_size(void) {
    return DHCPCLI_BUF_SIZE;
}

WASM_EXPORT uint8_t *dhcpcli_get_out_ptr(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t dhcpcli_get_out_size(void) {
    return DHCPCLI_OUT_SIZE;
}

/* ---- 240-byte BOOTP/DHCP header codec & validator ---- */

WASM_EXPORT uint32_t dhcpcli_hdr_init(
    uint8_t *buf,
    uint8_t op,
    uint8_t htype,
    uint8_t hlen,
    uint32_t xid,
    uint32_t secs,
    uint32_t flags
) {
    if (buf == NULL) {
        return 0u;
    }
    if (hlen > DHCP_CHADDR_SIZE) {
        return 0u;
    }
    if (op != BOOT_REQUEST && op != BOOT_REPLY) {
        return 0u;
    }
    dhcpcli_zero(buf, DHCP_FIXED_HEADER_SIZE);
    buf[DHCP_OFF_OP] = op;
    buf[DHCP_OFF_HTYPE] = htype;
    buf[DHCP_OFF_HLEN] = hlen;
    buf[DHCP_OFF_HOPS] = 0u;
    write_be32(buf + DHCP_OFF_XID, xid);
    write_be16(buf + DHCP_OFF_SECS, (uint16_t)(secs & 0xFFFFu));
    write_be16(buf + DHCP_OFF_FLAGS, (uint16_t)(flags & 0xFFFFu));
    buf[DHCP_OFF_COOKIE + 0u] = DHCP_MAGIC_COOKIE_BYTE1;
    buf[DHCP_OFF_COOKIE + 1u] = DHCP_MAGIC_COOKIE_BYTE2;
    buf[DHCP_OFF_COOKIE + 2u] = DHCP_MAGIC_COOKIE_BYTE3;
    buf[DHCP_OFF_COOKIE + 3u] = DHCP_MAGIC_COOKIE_BYTE4;
    return DHCP_FIXED_HEADER_SIZE;
}

WASM_EXPORT void dhcpcli_hdr_set_hops(uint8_t *buf, uint8_t hops) {
    if (buf != NULL) {
        buf[DHCP_OFF_HOPS] = hops;
    }
}

WASM_EXPORT void dhcpcli_hdr_set_addrs(
    uint8_t *buf,
    uint32_t ciaddr,
    uint32_t yiaddr,
    uint32_t siaddr,
    uint32_t giaddr
) {
    if (buf == NULL) {
        return;
    }
    write_be32(buf + DHCP_OFF_CIADDR, ciaddr);
    write_be32(buf + DHCP_OFF_YIADDR, yiaddr);
    write_be32(buf + DHCP_OFF_SIADDR, siaddr);
    write_be32(buf + DHCP_OFF_GIADDR, giaddr);
}

WASM_EXPORT uint32_t dhcpcli_hdr_set_chaddr(
    uint8_t *buf,
    const uint8_t *chaddr,
    uint8_t hlen
) {
    if (buf == NULL || hlen > DHCP_CHADDR_SIZE) {
        return DHCPCLI_ERR_BAD_HLEN;
    }
    dhcpcli_zero(buf + DHCP_OFF_CHADDR, DHCP_CHADDR_SIZE);
    if (chaddr != NULL && hlen > 0u) {
        dhcpcli_copy(buf + DHCP_OFF_CHADDR, chaddr, hlen);
    }
    buf[DHCP_OFF_HLEN] = hlen;
    return DHCPCLI_OK;
}

WASM_EXPORT uint32_t dhcpcli_hdr_set_sname(
    uint8_t *buf,
    const uint8_t *sname,
    uint32_t len
) {
    uint32_t n;
    if (buf == NULL) {
        return DHCPCLI_ERR_NULL;
    }
    dhcpcli_zero(buf + DHCP_OFF_SNAME, BOOT_SERVER_SIZE);
    n = (len < BOOT_SERVER_SIZE) ? len : BOOT_SERVER_SIZE;
    if (sname != NULL && n > 0u) {
        dhcpcli_copy(buf + DHCP_OFF_SNAME, sname, n);
    }
    return n;
}

WASM_EXPORT uint32_t dhcpcli_hdr_set_file(
    uint8_t *buf,
    const uint8_t *file,
    uint32_t len
) {
    uint32_t n;
    if (buf == NULL) {
        return DHCPCLI_ERR_NULL;
    }
    dhcpcli_zero(buf + DHCP_OFF_FILE, BOOT_FILE_SIZE);
    n = (len < BOOT_FILE_SIZE) ? len : BOOT_FILE_SIZE;
    if (file != NULL && n > 0u) {
        dhcpcli_copy(buf + DHCP_OFF_FILE, file, n);
    }
    return n;
}

WASM_EXPORT uint32_t dhcpcli_hdr_validate(const uint8_t *buf, uint32_t pkt_len) {
    uint8_t op;
    uint8_t hlen;
    if (buf == NULL) {
        return DHCPCLI_ERR_NULL;
    }
    if (pkt_len < DHCP_FIXED_HEADER_SIZE) {
        return DHCPCLI_ERR_TOO_SHORT;
    }
    op = buf[DHCP_OFF_OP];
    if (op != BOOT_REQUEST && op != BOOT_REPLY) {
        return DHCPCLI_ERR_BAD_OP;
    }
    hlen = buf[DHCP_OFF_HLEN];
    if (hlen > DHCP_CHADDR_SIZE) {
        return DHCPCLI_ERR_BAD_HLEN;
    }
    if (read_be32(buf + DHCP_OFF_COOKIE) != DHCP_MAGIC_COOKIE) {
        return DHCPCLI_ERR_BAD_COOKIE;
    }
    return DHCPCLI_OK;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_op(const uint8_t *buf) {
    return (buf != NULL) ? (uint32_t)buf[DHCP_OFF_OP] : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_htype(const uint8_t *buf) {
    return (buf != NULL) ? (uint32_t)buf[DHCP_OFF_HTYPE] : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_hlen(const uint8_t *buf) {
    return (buf != NULL) ? (uint32_t)buf[DHCP_OFF_HLEN] : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_hops(const uint8_t *buf) {
    return (buf != NULL) ? (uint32_t)buf[DHCP_OFF_HOPS] : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_xid(const uint8_t *buf) {
    return (buf != NULL) ? read_be32(buf + DHCP_OFF_XID) : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_secs(const uint8_t *buf) {
    return (buf != NULL) ? (uint32_t)read_be16(buf + DHCP_OFF_SECS) : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_flags(const uint8_t *buf) {
    return (buf != NULL) ? (uint32_t)read_be16(buf + DHCP_OFF_FLAGS) : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_ciaddr(const uint8_t *buf) {
    return (buf != NULL) ? read_be32(buf + DHCP_OFF_CIADDR) : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_yiaddr(const uint8_t *buf) {
    return (buf != NULL) ? read_be32(buf + DHCP_OFF_YIADDR) : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_siaddr(const uint8_t *buf) {
    return (buf != NULL) ? read_be32(buf + DHCP_OFF_SIADDR) : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_giaddr(const uint8_t *buf) {
    return (buf != NULL) ? read_be32(buf + DHCP_OFF_GIADDR) : 0u;
}

WASM_EXPORT uint32_t dhcpcli_hdr_get_cookie(const uint8_t *buf) {
    return (buf != NULL) ? read_be32(buf + DHCP_OFF_COOKIE) : 0u;
}

/* Pad packet to DHCP_MIN_SEND_RECV_PK_SIZE (300) per net/dhcp/client/dhcp/dhcpmsg.c */
WASM_EXPORT uint32_t dhcpcli_pad_packet(
    uint8_t *buf,
    uint32_t cur_len,
    uint32_t buf_cap
) {
    if (buf == NULL || cur_len > buf_cap) {
        return 0u;
    }
    if (cur_len < DHCP_MIN_SEND_RECV_PK_SIZE) {
        uint32_t target = (DHCP_MIN_SEND_RECV_PK_SIZE <= buf_cap)
            ? DHCP_MIN_SEND_RECV_PK_SIZE
            : buf_cap;
        dhcpcli_zero(buf + cur_len, target - cur_len);
        return target;
    }
    return cur_len;
}

/* ---- DHCP Option TLV builder & walker ---- */

WASM_EXPORT uint32_t dhcpcli_opt_append_pad(
    uint8_t *buf,
    uint32_t buf_cap,
    uint32_t offset
) {
    if (buf == NULL || offset >= buf_cap) {
        return 0u;
    }
    buf[offset] = OPTION_PAD;
    return offset + 1u;
}

WASM_EXPORT uint32_t dhcpcli_opt_append_end(
    uint8_t *buf,
    uint32_t buf_cap,
    uint32_t offset
) {
    if (buf == NULL || offset >= buf_cap) {
        return 0u;
    }
    buf[offset] = OPTION_END;
    return offset + 1u;
}

WASM_EXPORT uint32_t dhcpcli_opt_append_raw(
    uint8_t *buf,
    uint32_t buf_cap,
    uint32_t offset,
    uint8_t code,
    const uint8_t *data,
    uint32_t len
) {
    if (buf == NULL || offset < DHCP_FIXED_HEADER_SIZE) {
        return 0u;
    }
    if (code == OPTION_PAD) {
        return dhcpcli_opt_append_pad(buf, buf_cap, offset);
    }
    if (code == OPTION_END) {
        return dhcpcli_opt_append_end(buf, buf_cap, offset);
    }
    if (len > 255u) {
        return 0u;
    }
    if (offset > buf_cap || (buf_cap - offset) < (len + 2u)) {
        return 0u;
    }
    buf[offset] = code;
    buf[offset + 1u] = (uint8_t)len;
    if (data != NULL && len > 0u) {
        dhcpcli_copy(buf + offset + 2u, data, len);
    }
    return offset + 2u + len;
}

WASM_EXPORT uint32_t dhcpcli_opt_append_u8(
    uint8_t *buf,
    uint32_t buf_cap,
    uint32_t offset,
    uint8_t code,
    uint8_t val
) {
    uint8_t b = val;
    return dhcpcli_opt_append_raw(buf, buf_cap, offset, code, &b, 1u);
}

WASM_EXPORT uint32_t dhcpcli_opt_append_u32(
    uint8_t *buf,
    uint32_t buf_cap,
    uint32_t offset,
    uint8_t code,
    uint32_t val
) {
    uint8_t tmp[4];
    write_be32(tmp, val);
    return dhcpcli_opt_append_raw(buf, buf_cap, offset, code, tmp, 4u);
}

WASM_EXPORT uint32_t dhcpcli_opt_append_ip(
    uint8_t *buf,
    uint32_t buf_cap,
    uint32_t offset,
    uint8_t code,
    uint32_t ip
) {
    return dhcpcli_opt_append_u32(buf, buf_cap, offset, code, ip);
}

/*
 * Walk options starting at offset 240 per DhcpExtractFullOrLiteOptions in
 * net/dhcp/client/dhcp/protocol.c. Returns byte offset of option value
 * (always >= 242) or 0 if not found / invalid packet.
 */
WASM_EXPORT uint32_t dhcpcli_opt_find(
    const uint8_t *buf,
    uint32_t pkt_len,
    uint8_t code,
    uint32_t *out_len
) {
    uint32_t pos;
    if (out_len != NULL) {
        *out_len = 0u;
    }
    if (dhcpcli_hdr_validate(buf, pkt_len) != DHCPCLI_OK) {
        return 0u;
    }
    pos = DHCP_FIXED_HEADER_SIZE;
    while (pos < pkt_len) {
        uint8_t opt = buf[pos];
        if (opt == OPTION_PAD) {
            pos++;
            continue;
        }
        if (opt == OPTION_END) {
            break;
        }
        if (pos + 1u >= pkt_len) {
            break;
        }
        {
            uint32_t len = (uint32_t)buf[pos + 1u];
            uint32_t val_off = pos + 2u;
            if (val_off > pkt_len || len > (pkt_len - val_off)) {
                break;
            }
            if (opt == code) {
                if (out_len != NULL) {
                    *out_len = len;
                }
                return val_off;
            }
            pos = val_off + len;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t dhcpcli_opt_get_u8(
    const uint8_t *buf,
    uint32_t pkt_len,
    uint8_t code,
    uint32_t default_val
) {
    uint32_t len = 0u;
    uint32_t off = dhcpcli_opt_find(buf, pkt_len, code, &len);
    if (off == 0u || len < 1u) {
        return default_val;
    }
    return (uint32_t)buf[off];
}

WASM_EXPORT uint32_t dhcpcli_opt_get_u32(
    const uint8_t *buf,
    uint32_t pkt_len,
    uint8_t code,
    uint32_t default_val
) {
    uint32_t len = 0u;
    uint32_t off = dhcpcli_opt_find(buf, pkt_len, code, &len);
    if (off == 0u || len < 4u) {
        return default_val;
    }
    return read_be32(buf + off);
}

WASM_EXPORT uint32_t dhcpcli_opt_get_count(const uint8_t *buf, uint32_t pkt_len) {
    uint32_t pos;
    uint32_t count = 0u;
    if (dhcpcli_hdr_validate(buf, pkt_len) != DHCPCLI_OK) {
        return 0u;
    }
    pos = DHCP_FIXED_HEADER_SIZE;
    while (pos < pkt_len) {
        uint8_t opt = buf[pos];
        if (opt == OPTION_PAD) {
            pos++;
            continue;
        }
        if (opt == OPTION_END) {
            break;
        }
        if (pos + 1u >= pkt_len) {
            break;
        }
        {
            uint32_t len = (uint32_t)buf[pos + 1u];
            uint32_t val_off = pos + 2u;
            if (val_off > pkt_len || len > (pkt_len - val_off)) {
                break;
            }
            count++;
            pos = val_off + len;
        }
    }
    return count;
}

WASM_EXPORT uint32_t dhcpcli_opt_walk_init(const uint8_t *buf, uint32_t pkt_len) {
    if (dhcpcli_hdr_validate(buf, pkt_len) != DHCPCLI_OK) {
        g_walk_buf = NULL;
        g_walk_len = 0u;
        g_walk_pos = 0u;
        return 0u;
    }
    g_walk_buf = buf;
    g_walk_len = pkt_len;
    g_walk_pos = DHCP_FIXED_HEADER_SIZE;
    return 1u;
}

WASM_EXPORT uint32_t dhcpcli_opt_walk_next(
    uint32_t *out_code,
    uint32_t *out_len,
    uint32_t *out_val_off
) {
    if (g_walk_buf == NULL) {
        return 0u;
    }
    while (g_walk_pos < g_walk_len) {
        uint8_t opt = g_walk_buf[g_walk_pos];
        if (opt == OPTION_PAD) {
            g_walk_pos++;
            continue;
        }
        if (opt == OPTION_END) {
            g_walk_pos = g_walk_len;
            return 0u;
        }
        if (g_walk_pos + 1u >= g_walk_len) {
            g_walk_pos = g_walk_len;
            return 0u;
        }
        {
            uint32_t len = (uint32_t)g_walk_buf[g_walk_pos + 1u];
            uint32_t val_off = g_walk_pos + 2u;
            if (val_off > g_walk_len || len > (g_walk_len - val_off)) {
                g_walk_pos = g_walk_len;
                return 0u;
            }
            if (out_code != NULL) {
                *out_code = (uint32_t)opt;
            }
            if (out_len != NULL) {
                *out_len = len;
            }
            if (out_val_off != NULL) {
                *out_val_off = val_off;
            }
            g_walk_pos = val_off + len;
            return 1u;
        }
    }
    return 0u;
}

/* ---- High-level DHCPDISCOVER / DHCPREQUEST builders ---- */

WASM_EXPORT uint32_t dhcpcli_build_discover(
    uint8_t *buf,
    uint32_t buf_cap,
    const uint8_t *chaddr,
    uint8_t hlen,
    uint32_t xid,
    const uint8_t *hostname,
    uint32_t host_len,
    const uint8_t *param_req,
    uint32_t prl_len,
    const uint8_t *client_id,
    uint32_t cid_len
) {
    uint32_t off;
    if (buf == NULL || buf_cap < DHCP_FIXED_HEADER_SIZE) {
        return 0u;
    }
    off = dhcpcli_hdr_init(buf, BOOT_REQUEST, HARDWARE_TYPE_10MB_ETHERNET, hlen, xid, 0u, DHCP_BROADCAST);
    if (off == 0u) {
        return 0u;
    }
    if (dhcpcli_hdr_set_chaddr(buf, chaddr, hlen) != DHCPCLI_OK) {
        return 0u;
    }
    off = dhcpcli_opt_append_u8(buf, buf_cap, off, OPTION_MESSAGE_TYPE, DHCP_DISCOVER_MESSAGE);
    if (off == 0u) {
        return 0u;
    }
    if (client_id != NULL && cid_len > 0u) {
        off = dhcpcli_opt_append_raw(buf, buf_cap, off, OPTION_CLIENT_ID, client_id, cid_len);
        if (off == 0u) {
            return 0u;
        }
    }
    if (hostname != NULL && host_len > 0u) {
        off = dhcpcli_opt_append_raw(buf, buf_cap, off, OPTION_HOST_NAME, hostname, host_len);
        if (off == 0u) {
            return 0u;
        }
    }
    if (param_req != NULL && prl_len > 0u) {
        off = dhcpcli_opt_append_raw(buf, buf_cap, off, OPTION_PARAMETER_REQUEST_LIST, param_req, prl_len);
        if (off == 0u) {
            return 0u;
        }
    }
    off = dhcpcli_opt_append_end(buf, buf_cap, off);
    if (off == 0u) {
        return 0u;
    }
    return dhcpcli_pad_packet(buf, off, buf_cap);
}

WASM_EXPORT uint32_t dhcpcli_build_request(
    uint8_t *buf,
    uint32_t buf_cap,
    const uint8_t *chaddr,
    uint8_t hlen,
    uint32_t xid,
    uint32_t ciaddr,
    uint32_t req_ip,
    uint32_t server_id,
    const uint8_t *hostname,
    uint32_t host_len,
    const uint8_t *param_req,
    uint32_t prl_len,
    const uint8_t *client_id,
    uint32_t cid_len
) {
    uint32_t off;
    uint32_t flags = (ciaddr == 0u) ? DHCP_BROADCAST : DHCP_NO_BROADCAST;
    if (buf == NULL || buf_cap < DHCP_FIXED_HEADER_SIZE) {
        return 0u;
    }
    off = dhcpcli_hdr_init(buf, BOOT_REQUEST, HARDWARE_TYPE_10MB_ETHERNET, hlen, xid, 0u, flags);
    if (off == 0u) {
        return 0u;
    }
    dhcpcli_hdr_set_addrs(buf, ciaddr, 0u, 0u, 0u);
    if (dhcpcli_hdr_set_chaddr(buf, chaddr, hlen) != DHCPCLI_OK) {
        return 0u;
    }
    off = dhcpcli_opt_append_u8(buf, buf_cap, off, OPTION_MESSAGE_TYPE, DHCP_REQUEST_MESSAGE);
    if (off == 0u) {
        return 0u;
    }
    if (client_id != NULL && cid_len > 0u) {
        off = dhcpcli_opt_append_raw(buf, buf_cap, off, OPTION_CLIENT_ID, client_id, cid_len);
        if (off == 0u) {
            return 0u;
        }
    }
    /* RFC 2131: Option 50/54 omitted when renewing/rebinding with ciaddr set */
    if (ciaddr == 0u && req_ip != 0u) {
        off = dhcpcli_opt_append_ip(buf, buf_cap, off, OPTION_REQUESTED_ADDRESS, req_ip);
        if (off == 0u) {
            return 0u;
        }
    }
    if (ciaddr == 0u && server_id != 0u) {
        off = dhcpcli_opt_append_ip(buf, buf_cap, off, OPTION_SERVER_IDENTIFIER, server_id);
        if (off == 0u) {
            return 0u;
        }
    }
    if (hostname != NULL && host_len > 0u) {
        off = dhcpcli_opt_append_raw(buf, buf_cap, off, OPTION_HOST_NAME, hostname, host_len);
        if (off == 0u) {
            return 0u;
        }
    }
    if (param_req != NULL && prl_len > 0u) {
        off = dhcpcli_opt_append_raw(buf, buf_cap, off, OPTION_PARAMETER_REQUEST_LIST, param_req, prl_len);
        if (off == 0u) {
            return 0u;
        }
    }
    off = dhcpcli_opt_append_end(buf, buf_cap, off);
    if (off == 0u) {
        return 0u;
    }
    return dhcpcli_pad_packet(buf, off, buf_cap);
}

/* ---- T1 (50%) / T2 (87.5%) / Expiry timers (net/dhcp/client/nt/dhcp.c) ---- */

WASM_EXPORT uint32_t dhcpcli_calc_t1(uint32_t lease_sec, uint32_t t1_opt) {
    if (lease_sec == INFINIT_LEASE) {
        return INFINIT_LEASE;
    }
    if (t1_opt != 0u && t1_opt < lease_sec) {
        return t1_opt;
    }
    return lease_sec / 2u;
}

WASM_EXPORT uint32_t dhcpcli_calc_t2(uint32_t lease_sec, uint32_t t2_opt) {
    uint32_t q;
    uint32_t r;
    if (lease_sec == INFINIT_LEASE) {
        return INFINIT_LEASE;
    }
    if (t2_opt != 0u && t2_opt < lease_sec) {
        return t2_opt;
    }
    /* Overflow-safe 7/8 calculation without 64-bit multiply */
    q = lease_sec / 8u;
    r = lease_sec & 7u;
    return q * 7u + (r * 7u) / 8u;
}

/* ---- Lease State Machine (RFC 2131 / NT 5.1 DHCP client) ---- */

WASM_EXPORT void dhcpcli_fsm_reset(void) {
    g_fsm_state = DHCP_STATE_INIT;
    g_fsm_ip = 0u;
    g_fsm_server_id = 0u;
    g_fsm_obtained = 0u;
    g_fsm_lease = 0u;
    g_fsm_t1 = 0u;
    g_fsm_t2 = 0u;
    g_fsm_expires = 0u;
    g_fsm_xid = 0u;
    g_fsm_retries = 0u;
}

WASM_EXPORT void dhcpcli_fsm_set_lease(
    uint32_t now_sec,
    uint32_t lease_sec,
    uint32_t t1_opt,
    uint32_t t2_opt,
    uint32_t ip_addr,
    uint32_t server_id
) {
    uint32_t t1_dur = dhcpcli_calc_t1(lease_sec, t1_opt);
    uint32_t t2_dur = dhcpcli_calc_t2(lease_sec, t2_opt);
    if (lease_sec != INFINIT_LEASE && t2_dur < t1_dur) {
        t2_dur = dhcpcli_calc_t2(lease_sec, 0u);
    }
    g_fsm_ip = ip_addr;
    g_fsm_server_id = server_id;
    g_fsm_obtained = now_sec;
    g_fsm_lease = lease_sec;
    if (lease_sec == INFINIT_LEASE) {
        g_fsm_t1 = INFINIT_LEASE;
        g_fsm_t2 = INFINIT_LEASE;
        g_fsm_expires = INFINIT_LEASE;
    } else {
        g_fsm_t1 = add_sat_u32(now_sec, t1_dur);
        g_fsm_t2 = add_sat_u32(now_sec, t2_dur);
        g_fsm_expires = add_sat_u32(now_sec, lease_sec);
    }
}

WASM_EXPORT uint32_t dhcpcli_fsm_get_state(void) {
    return g_fsm_state;
}

WASM_EXPORT uint32_t dhcpcli_fsm_get_ip(void) {
    return g_fsm_ip;
}

WASM_EXPORT uint32_t dhcpcli_fsm_get_server_id(void) {
    return g_fsm_server_id;
}

WASM_EXPORT uint32_t dhcpcli_fsm_get_t1(void) {
    return g_fsm_t1;
}

WASM_EXPORT uint32_t dhcpcli_fsm_get_t2(void) {
    return g_fsm_t2;
}

WASM_EXPORT uint32_t dhcpcli_fsm_get_expiry(void) {
    return g_fsm_expires;
}

WASM_EXPORT uint32_t dhcpcli_fsm_get_retries(void) {
    return g_fsm_retries;
}

WASM_EXPORT uint32_t dhcpcli_fsm_step(
    uint32_t event,
    uint32_t now_sec,
    uint32_t lease_sec,
    uint32_t t1_opt,
    uint32_t t2_opt,
    uint32_t ip_addr,
    uint32_t server_id
) {
    switch (g_fsm_state) {
    case DHCP_STATE_INIT:
        if (event == DHCP_EVT_START) {
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_SELECTING;
        } else if (event == DHCP_EVT_REBOOT) {
            g_fsm_retries = 0u;
            if (ip_addr != 0u) {
                g_fsm_ip = ip_addr;
            }
            g_fsm_state = DHCP_STATE_INIT_REBOOT;
        }
        break;

    case DHCP_STATE_SELECTING:
        if (event == DHCP_EVT_OFFER) {
            g_fsm_ip = ip_addr;
            g_fsm_server_id = server_id;
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_REQUESTING;
        } else if (event == DHCP_EVT_TIMEOUT) {
            g_fsm_retries++;
        } else if (event == DHCP_EVT_LINK_DOWN) {
            dhcpcli_fsm_reset();
        }
        break;

    case DHCP_STATE_REQUESTING:
        if (event == DHCP_EVT_ACK) {
            dhcpcli_fsm_set_lease(now_sec, lease_sec, t1_opt, t2_opt, ip_addr, server_id);
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_BOUND;
        } else if (event == DHCP_EVT_NAK) {
            dhcpcli_fsm_reset();
        } else if (event == DHCP_EVT_DECLINE) {
            dhcpcli_fsm_reset();
        } else if (event == DHCP_EVT_TIMEOUT) {
            g_fsm_retries++;
            if (g_fsm_retries >= DHCP_MAX_RETRIES) {
                g_fsm_state = DHCP_STATE_SELECTING;
                g_fsm_retries = 0u;
            }
        } else if (event == DHCP_EVT_LINK_DOWN) {
            dhcpcli_fsm_reset();
        }
        break;

    case DHCP_STATE_BOUND:
        if (event == DHCP_EVT_T1) {
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_RENEWING;
        } else if (event == DHCP_EVT_RELEASE || event == DHCP_EVT_EXPIRE || event == DHCP_EVT_LINK_DOWN) {
            dhcpcli_fsm_reset();
        } else if (event == DHCP_EVT_DECLINE) {
            dhcpcli_fsm_reset();
        }
        break;

    case DHCP_STATE_RENEWING:
        if (event == DHCP_EVT_ACK) {
            dhcpcli_fsm_set_lease(now_sec, lease_sec, t1_opt, t2_opt, ip_addr, server_id);
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_BOUND;
        } else if (event == DHCP_EVT_T2) {
            g_fsm_server_id = 0u; /* Broadcast from T2 onward per dhcpmsg.c */
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_REBINDING;
        } else if (event == DHCP_EVT_NAK || event == DHCP_EVT_EXPIRE || event == DHCP_EVT_RELEASE) {
            dhcpcli_fsm_reset();
        } else if (event == DHCP_EVT_LINK_DOWN) {
            dhcpcli_fsm_reset();
        } else if (event == DHCP_EVT_TIMEOUT) {
            g_fsm_retries++;
        }
        break;

    case DHCP_STATE_REBINDING:
        if (event == DHCP_EVT_ACK) {
            dhcpcli_fsm_set_lease(now_sec, lease_sec, t1_opt, t2_opt, ip_addr, server_id);
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_BOUND;
        } else if (event == DHCP_EVT_NAK || event == DHCP_EVT_EXPIRE || event == DHCP_EVT_RELEASE) {
            dhcpcli_fsm_reset();
        } else if (event == DHCP_EVT_LINK_DOWN) {
            dhcpcli_fsm_reset();
        } else if (event == DHCP_EVT_TIMEOUT) {
            g_fsm_retries++;
        }
        break;

    case DHCP_STATE_INIT_REBOOT:
        if (event == DHCP_EVT_START) {
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_REBOOTING;
        } else if (event == DHCP_EVT_LINK_DOWN) {
            dhcpcli_fsm_reset();
        }
        break;

    case DHCP_STATE_REBOOTING:
        if (event == DHCP_EVT_ACK) {
            dhcpcli_fsm_set_lease(now_sec, lease_sec, t1_opt, t2_opt, ip_addr, server_id);
            g_fsm_retries = 0u;
            g_fsm_state = DHCP_STATE_BOUND;
        } else if (event == DHCP_EVT_NAK) {
            dhcpcli_fsm_reset();
        } else if (event == DHCP_EVT_TIMEOUT) {
            g_fsm_retries++;
            if (g_fsm_retries >= DHCP_ACCEPT_RETRIES) {
                g_fsm_retries = 0u;
                g_fsm_state = DHCP_STATE_INIT;
            }
        } else if (event == DHCP_EVT_LINK_DOWN) {
            dhcpcli_fsm_reset();
        }
        break;

    default:
        dhcpcli_fsm_reset();
        break;
    }
    return g_fsm_state;
}

/*
 * CalculateTimeToSleep ported from net/dhcp/client/dhcp/dhcpinit.c.
 */
WASM_EXPORT uint32_t dhcpcli_calc_sleep(uint32_t now_sec) {
    if (g_fsm_ip == 0u) {
        return ADDRESS_ALLOCATION_RETRY;
    }
    if (g_fsm_lease == INFINIT_LEASE) {
        return INFINIT_LEASE;
    }
    if (now_sec < g_fsm_t1) {
        return g_fsm_t1 - now_sec;
    }
    if (now_sec < g_fsm_t2) {
        uint32_t rem = g_fsm_t2 - now_sec;
        uint32_t half = rem / 2u;
        uint32_t diff = (half > MIN_SLEEP_TIME) ? half : MIN_SLEEP_TIME;
        if (diff < rem) {
            return diff;
        }
        return rem;
    }
    if (now_sec < g_fsm_expires) {
        uint32_t rem = g_fsm_expires - now_sec;
        uint32_t half = rem / 2u;
        uint32_t diff = (half > MIN_SLEEP_TIME) ? half : MIN_SLEEP_TIME;
        if (diff < rem) {
            return diff;
        }
        return 0u;
    }
    return 0u;
}

/*
 * Unicast vs broadcast decision matching SendDhcpMessage in
 * net/dhcp/client/dhcp/dhcpmsg.c.
 */
WASM_EXPORT uint32_t dhcpcli_should_broadcast(uint32_t now_sec) {
    if (g_fsm_ip == 0u || g_fsm_server_id == 0u) {
        return 1u;
    }
    if (g_fsm_state != DHCP_STATE_BOUND && g_fsm_state != DHCP_STATE_RENEWING) {
        return 1u;
    }
    if (now_sec >= g_fsm_t2) {
        return 1u;
    }
    return 0u;
}

/*
 * DhcpCalculateWaitTime ported from net/dhcp/client/dhcp/protocol.c.
 * Base wait times {4000, 8000, 16000, 32000} ms with +/- 1000 ms jitter.
 */
WASM_EXPORT uint32_t dhcpcli_calc_wait_time(uint32_t round_num, uint32_t rand_val) {
    static const uint32_t k_wait_ms[4] = { 4000u, 8000u, 16000u, 32000u };
    uint32_t jitter_ms;
    uint32_t ms;
    if (round_num >= 4u) {
        return 0u;
    }
    jitter_ms = rand_val % 2001u; /* 0..2000 ms for [-1000, +1000] */
    ms = k_wait_ms[round_num] - 1000u + jitter_ms;
    return (ms + 501u) / 1000u;
}

/* ---- APIPA / Autonet helpers (net/dhcp/client/dhcp/autonet.c) ---- */

WASM_EXPORT uint32_t dhcpcli_autonet_is_apipa(uint32_t ip) {
    return ((ip & APIPA_MASK) == APIPA_SUBNET) ? 1u : 0u;
}

/*
 * NT 5.1 autonet.c / dhcpdef.h reserves 169.254.255.0/24
 * (DHCP_RESERVED_AUTOCFG_SUBNET), and RFC 3927 / assignment also excludes
 * 169.254.0.0/24 (.0 subnet).
 */
WASM_EXPORT uint32_t dhcpcli_autonet_is_reserved(uint32_t ip) {
    uint32_t net24 = ip & APIPA_SUBNET24_MASK;
    if (net24 == APIPA_NET_ZERO || net24 == APIPA_NET_RESERVED) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t dhcpcli_autonet_is_usable(uint32_t ip) {
    if (!dhcpcli_autonet_is_apipa(ip)) {
        return 0u;
    }
    if (dhcpcli_autonet_is_reserved(ip)) {
        return 0u;
    }
    return 1u;
}

/*
 * GrandHashing ported from net/dhcp/client/dhcp/autonet.c.
 * Produces a pseudo-random IPv4 address in 169.254.0.0/16 (host byte order)
 * and updates *seed_ptr for subsequent attempts.
 */
WASM_EXPORT uint32_t dhcpcli_autonet_hash(
    const uint8_t *hw_addr,
    uint32_t hw_len,
    uint32_t *seed_ptr
) {
    uint32_t seed = (seed_ptr != NULL) ? *seed_ptr : 0u;
    uint32_t hash;
    uint32_t shift;
    uint32_t i;

    if (hw_addr != NULL) {
        for (i = 0u; i < hw_len; i++) {
            seed += (uint32_t)hw_addr[i];
        }
    }

    seed = seed * 1103515245u + 12345u;
    hash = (seed >> 16) << 16;
    seed = seed * 1103515245u + 12345u;
    hash += (seed >> 16);

    shift = hash % 4u;
    if (hw_addr != NULL) {
        for (i = 0u; i < hw_len; i++) {
            hash += ((uint32_t)hw_addr[i]) << (8u * shift);
            shift = (shift + 1u) % 4u;
        }
    }

    if (seed_ptr != NULL) {
        *seed_ptr = seed;
    }

    return (hash & ~APIPA_MASK) | APIPA_SUBNET;
}

/*
 * Generates a usable 169.254.x.y candidate skipping excluded .0 and .255
 * subnets, mirroring the retry loop in DhcpPerformIPAutoconfiguration.
 */
WASM_EXPORT uint32_t dhcpcli_autonet_generate(
    const uint8_t *hw_addr,
    uint32_t hw_len,
    uint32_t *seed_ptr
) {
    uint32_t tries;
    for (tries = 0u; tries < 64u; tries++) {
        uint32_t cand = dhcpcli_autonet_hash(hw_addr, hw_len, seed_ptr);
        if (!dhcpcli_autonet_is_reserved(cand)) {
            return cand;
        }
    }
    /* Deterministic fallback inside 169.254.1.1 */
    return 0xA9FE0101u;
}

/*
 * Deterministic Nth APIPA candidate (0..DHCP_IPAUTOCONFIGURATION_ATTEMPTS-1)
 * without mutating caller seed state.
 */
WASM_EXPORT uint32_t dhcpcli_autonet_candidate(
    const uint8_t *hw_addr,
    uint32_t hw_len,
    uint32_t initial_seed,
    uint32_t attempt
) {
    uint32_t seed = initial_seed;
    uint32_t cand = 0u;
    uint32_t i;
    for (i = 0u; i <= attempt && i < DHCP_IPAUTOCONFIGURATION_ATTEMPTS; i++) {
        cand = dhcpcli_autonet_generate(hw_addr, hw_len, &seed);
    }
    return cand;
}
