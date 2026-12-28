/*
 * rasipcp.c - Windows XP SP1 PPP Internet Protocol Control Protocol (IPCP)
 * Freestanding C->WASM port of real NT 5.1 IPCP option encoding/decoding,
 * negotiation state machine (Config-Req, Config-Ack, Config-Nak, Config-Rej),
 * RejectCheck, NakCheck, NakCheckNameServerOption, Stefanian rule, IP class
 * helpers, session table, and statistics.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rras/ras/ppp/rasipcp/rasipcp.h
 *     - MAXIPCPCODE (7)
 *     - OPTION_IpCompression (2), OPTION_IpAddress (3)
 *     - OPTION_DnsIpAddress (129), OPTION_WinsIpAddress (130)
 *     - OPTION_DnsBackupIpAddress (131), OPTION_WinsBackupIpAddress (132)
 *     - IPADDRESSOPTIONLEN (6), IPCOMPRESSIONOPTIONLEN (6)
 *     - COMPRESSION_VanJacobson (0x002D)
 *     - DNS_SUFFIX_SIZE (255)
 *     - IPCPWB work buffer layout and rejection/compression flags
 *   net/rras/ras/ppp/rasipcp/rasipcp.c
 *     - CLASSA_ADDR, CLASSB_ADDR, CLASSC_ADDR, CLASSE_ADDR, net_long
 *     - IpcpMakeConfigRequest (note: header comment says 3 timeouts, code
 *       at line 1003 uses cRequestsWithoutResponse >= 5 to drop MS extensions)
 *     - IpcpMakeConfigResult (Stefanian rule with fRasConfigActive)
 *     - IpcpConfigAckReceived, IpcpConfigNakReceived, IpcpConfigRejReceived
 *     - AddIpAddressOption, AddIpCompressionOption
 *     - NakCheck, NakCheckNameServerOption, RejectCheck
 *     - AbcdFromIpaddr
 *   net/rras/ras/inc/pppcp.h
 *     - PPP_IPCP_PROTOCOL (0x8021)
 *     - CONFIG_REQ (1), CONFIG_ACK (2), CONFIG_NAK (3), CONFIG_REJ (4)
 *     - PPP_CONFIG_HDR_LEN (4)
 *   public/sdk/inc/raserror.h
 *     - RASBASE (600)
 *     - ERROR_PPP_INVALID_PACKET (RASBASE + 122 = 722)
 *     - ERROR_PPP_NOT_CONVERGING (RASBASE + 132 = 732)
 *     - ERROR_PPP_REQUIRED_ADDRESS_REJECTED (RASBASE + 135 = 735)
 *     - ERROR_PPP_NO_ADDRESS_ASSIGNED (RASBASE + 138 = 738)
 *   public/sdk/inc/mprapi.h
 *     - ROUTER_IF_TYPE_CLIENT (0), ROUTER_IF_TYPE_HOME_ROUTER (1),
 *       ROUTER_IF_TYPE_FULL_ROUTER (2)
 *
 * ABI rules:
 *   - All exported parameters use uint32_t (no signext i8 issues from JS).
 *   - Large buffers and session tables are static (64 KiB wasm stack).
 *   - No libc imports: custom byte loops, no struct copy/zero idioms that
 *     emit memcpy/memset, and no 64-bit multiplies that emit __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 rasipcp / pppcp / raserror / mprapi constants               */
/* ------------------------------------------------------------------ */

/* net/rras/ras/inc/pppcp.h */
#define PPP_IPCP_PROTOCOL              0x8021u
#define CONFIG_REQ                     1u
#define CONFIG_ACK                     2u
#define CONFIG_NAK                     3u
#define CONFIG_REJ                     4u
#define TERM_REQ                       5u
#define TERM_ACK                       6u
#define CODE_REJ                       7u
#define PPP_CONFIG_HDR_LEN             4u

/* net/rras/ras/ppp/rasipcp/rasipcp.h */
#define MAXIPCPCODE                    7u
#define OPTION_IpCompression           2u
#define OPTION_IpAddress               3u
#define OPTION_DnsIpAddress            129u
#define OPTION_WinsIpAddress           130u
#define OPTION_DnsBackupIpAddress      131u
#define OPTION_WinsBackupIpAddress     132u
#define IPADDRESSOPTIONLEN             6u
#define IPCOMPRESSIONOPTIONLEN         6u
#define COMPRESSION_VanJacobson        0x002Du
#define DNS_SUFFIX_SIZE                255u

/* public/sdk/inc/raserror.h */
#define RASBASE                        600u
#define ERROR_NO_ERROR                 0u
#define ERROR_INVALID_PARAMETER        87u
#define ERROR_INSUFFICIENT_BUFFER      122u
#define ERROR_NOT_ENOUGH_MEMORY        8u
#define ERROR_PPP_INVALID_PACKET       (RASBASE + 122u)
#define ERROR_PPP_NOT_CONVERGING       (RASBASE + 132u)
#define ERROR_PPP_REQUIRED_ADDR_REJ    (RASBASE + 135u)
#define ERROR_PPP_NO_ADDRESS_ASSIGNED  (RASBASE + 138u)

/* public/sdk/inc/mprapi.h */
#define ROUTER_IF_TYPE_CLIENT          0u
#define ROUTER_IF_TYPE_HOME_ROUTER     1u
#define ROUTER_IF_TYPE_FULL_ROUTER     2u

/* net/rras/ras/ppp/rasipcp/rasipcp.c */
#define IPCP_MAX_SESSIONS              16u
#define IPCP_BUF_SIZE                  512u
#define IPCP_REQUEST_TIMEOUT_LIMIT     5u
#define IPCP_ADDR_SERVER_CHOOSES       0xFFFFFFFFu
#define IPCP_ADDR_CLIENT_DISALLOWED    0xFFFFFFFEu

/* Rejected option bitmask returned by rasipcp_get_rejected_mask */
#define IPCP_REJ_COMPRESSION           (1u << 0)
#define IPCP_REJ_IPADDR                (1u << 1)
#define IPCP_REJ_DNS                   (1u << 2)
#define IPCP_REJ_WINS                  (1u << 3)
#define IPCP_REJ_DNS_BACKUP            (1u << 4)
#define IPCP_REJ_WINS_BACKUP           (1u << 5)
#define IPCP_FLAG_TRY_NO_EXT           (1u << 6)
#define IPCP_FLAG_UNNUMBERED           (1u << 7)
#define IPCP_FLAG_RAS_CONFIG_ACTIVE    (1u << 8)
#define IPCP_FLAG_SEND_COMPRESSION     (1u << 9)
#define IPCP_FLAG_EXPECTING_PROJ       (1u << 10)
#define IPCP_FLAG_SERVER               (1u << 11)
#define IPCP_FLAG_PRIORITIZE_REMOTE    (1u << 12)

/* Stat IDs for rasipcp_get_stats */
#define IPCP_STAT_SESSIONS_BEGUN       0u
#define IPCP_STAT_SESSIONS_ENDED       1u
#define IPCP_STAT_CONFIG_REQ_SENT      2u
#define IPCP_STAT_CONFIG_ACK_SENT      3u
#define IPCP_STAT_CONFIG_NAK_SENT      4u
#define IPCP_STAT_CONFIG_REJ_SENT      5u
#define IPCP_STAT_CONFIG_ACK_RECV      6u
#define IPCP_STAT_CONFIG_NAK_RECV      7u
#define IPCP_STAT_CONFIG_REJ_RECV      8u
#define IPCP_STAT_INVALID_PACKETS      9u
#define IPCP_STAT_EXT_FALLBACKS        10u
#define IPCP_STAT_NOT_CONVERGING       11u
#define IPCP_STAT_COUNT                12u

/* ------------------------------------------------------------------ */
/* IPCPWB-equivalent work buffer (static pool)                        */
/* ------------------------------------------------------------------ */

typedef struct IpcpSession {
    uint8_t  active;
    uint8_t  fServer;
    uint8_t  fPrioritizeRemote;
    uint8_t  fRasConfigActive;
    uint8_t  fExpectingProjection;
    uint8_t  fIpCompressionRejected;
    uint8_t  fIpaddrRejected;
    uint8_t  fIpaddrDnsRejected;
    uint8_t  fIpaddrWinsRejected;
    uint8_t  fIpaddrDnsBackupRejected;
    uint8_t  fIpaddrWinsBackupRejected;
    uint8_t  fTryWithoutExtensions;
    uint8_t  fUnnumbered;
    uint8_t  fSendCompression;
    uint8_t  fClientMaySelectAddress;
    uint8_t  ifType;

    uint32_t cRequestsWithoutResponse;

    /* Network byte order IPv4 addresses (matches rasipcp.c IPADDR) */
    uint32_t ipAddressLocal;
    uint32_t ipAddressRemote;
    uint32_t ipAddressToHandout;

    uint32_t nboLocalDns;
    uint32_t nboLocalWins;
    uint32_t nboLocalDnsBackup;
    uint32_t nboLocalWinsBackup;

    uint32_t nboRemoteDns;
    uint32_t nboRemoteWins;
    uint32_t nboRemoteDnsBackup;
    uint32_t nboRemoteWinsBackup;

    /* RAS_PROTOCOLCOMPRESSION fields for send and receive */
    uint16_t rpcSendProtocol;
    uint8_t  rpcSendMaxSlotId;
    uint8_t  rpcSendCompSlotId;

    uint16_t rpcRecvProtocol;
    uint8_t  rpcRecvMaxSlotId;
    uint8_t  rpcRecvCompSlotId;
} IpcpSession;

static IpcpSession g_sessions[IPCP_MAX_SESSIONS];
static uint8_t     g_rx_buf[IPCP_BUF_SIZE];
static uint8_t     g_tx_buf[IPCP_BUF_SIZE];
static uint32_t    g_stats[IPCP_STAT_COUNT];

/* Last operation metadata */
static uint32_t g_last_tx_len = 0u;
static uint32_t g_last_tx_code = 0u;
static uint32_t g_last_flag = 0u;

/* Last parsed option metadata */
static uint32_t g_last_opt_type = 0u;
static uint32_t g_last_opt_len = 0u;
static uint32_t g_last_opt_ip = 0u;
static uint32_t g_last_opt_vj_proto = 0u;
static uint32_t g_last_opt_vj_max_slot = 0u;
static uint32_t g_last_opt_vj_comp_slot = 0u;

/* ------------------------------------------------------------------ */
/* Freestanding byte/endian helpers (no libc imports)                 */
/* ------------------------------------------------------------------ */

static void ipcp_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void ipcp_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t ipcp_read_be16(const uint8_t *p) {
    return (((uint32_t)p[0]) << 8) | ((uint32_t)p[1]);
}

static void ipcp_write_be16(uint8_t *p, uint32_t val) {
    p[0] = (uint8_t)((val >> 8) & 0xFFu);
    p[1] = (uint8_t)(val & 0xFFu);
}

static uint32_t ipcp_read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0])
         | (((uint32_t)p[1]) << 8)
         | (((uint32_t)p[2]) << 16)
         | (((uint32_t)p[3]) << 24);
}

static void ipcp_write_u32_le(uint8_t *p, uint32_t val) {
    p[0] = (uint8_t)(val & 0xFFu);
    p[1] = (uint8_t)((val >> 8) & 0xFFu);
    p[2] = (uint8_t)((val >> 16) & 0xFFu);
    p[3] = (uint8_t)((val >> 24) & 0xFFu);
}

/* rasipcp.c: net_long(x) */
static uint32_t ipcp_net_long(uint32_t x) {
    return ((x & 0x000000FFu) << 24)
         | ((x & 0x0000FF00u) << 8)
         | ((x & 0x00FF0000u) >> 8)
         | ((x & 0xFF000000u) >> 24);
}

static IpcpSession *ipcp_get_session(uint32_t session_id) {
    if (session_id >= IPCP_MAX_SESSIONS) {
        return (IpcpSession *)0;
    }
    if (!g_sessions[session_id].active) {
        return (IpcpSession *)0;
    }
    return &g_sessions[session_id];
}

/* rasipcp.c: AddIpAddressOption */
static void ipcp_add_ip_option_raw(uint8_t *pbBuf, uint8_t bOption, uint32_t ipaddr_nbo) {
    pbBuf[0] = bOption;
    pbBuf[1] = (uint8_t)IPADDRESSOPTIONLEN;
    ipcp_write_u32_le(pbBuf + 2, ipaddr_nbo);
}

/* rasipcp.c: AddIpCompressionOption */
static void ipcp_add_vj_option_raw(uint8_t *pbBuf, uint32_t proto, uint8_t max_slot, uint8_t comp_slot) {
    pbBuf[0] = (uint8_t)OPTION_IpCompression;
    pbBuf[1] = (uint8_t)IPCOMPRESSIONOPTIONLEN;
    ipcp_write_be16(pbBuf + 2, proto);
    pbBuf[4] = max_slot;
    pbBuf[5] = comp_slot;
}

static void ipcp_toss_ms_extensions(IpcpSession *pwb) {
    pwb->fTryWithoutExtensions = 1u;
    pwb->fIpaddrDnsRejected = 1u;
    pwb->fIpaddrWinsRejected = 1u;
    pwb->fIpaddrDnsBackupRejected = 1u;
    pwb->fIpaddrWinsBackupRejected = 1u;
    g_stats[IPCP_STAT_EXT_FALLBACKS]++;
}

/* ------------------------------------------------------------------ */
/* Protocol metadata and buffer exports                               */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t rasipcp_get_protocol_id(void) {
    return PPP_IPCP_PROTOCOL;
}

WASM_EXPORT
uint32_t rasipcp_get_max_code(void) {
    return MAXIPCPCODE;
}

WASM_EXPORT
uint32_t rasipcp_get_rx_buf(void) {
    return (uint32_t)(uintptr_t)g_rx_buf;
}

WASM_EXPORT
uint32_t rasipcp_get_tx_buf(void) {
    return (uint32_t)(uintptr_t)g_tx_buf;
}

WASM_EXPORT
uint32_t rasipcp_get_buf_size(void) {
    return IPCP_BUF_SIZE;
}

WASM_EXPORT
uint32_t rasipcp_net_long(uint32_t x) {
    return ipcp_net_long(x);
}

WASM_EXPORT
uint32_t rasipcp_is_valid_packet_code(uint32_t code) {
    return (code >= 1u && code <= MAXIPCPCODE) ? 1u : 0u;
}

WASM_EXPORT
uint32_t rasipcp_is_valid_option_code(uint32_t code) {
    switch (code) {
        case OPTION_IpCompression:
        case OPTION_IpAddress:
        case OPTION_DnsIpAddress:
        case OPTION_WinsIpAddress:
        case OPTION_DnsBackupIpAddress:
        case OPTION_WinsBackupIpAddress:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT
uint32_t rasipcp_option_expected_len(uint32_t code) {
    if (code == OPTION_IpCompression) {
        return IPCOMPRESSIONOPTIONLEN;
    }
    if (code == OPTION_IpAddress
        || code == OPTION_DnsIpAddress
        || code == OPTION_WinsIpAddress
        || code == OPTION_DnsBackupIpAddress
        || code == OPTION_WinsBackupIpAddress) {
        return IPADDRESSOPTIONLEN;
    }
    return 0u;
}

/*
 * Classifies an IPv4 address in network byte order (first octet in LSB,
 * matching rasipcp.c CLASSA_ADDR/CLASSB_ADDR/CLASSC_ADDR/CLASSE_ADDR).
 * Returns: 1=A, 2=B, 3=C, 4=D(Multicast), 5=E(Reserved), 0=Broadcast/invalid.
 */
WASM_EXPORT
uint32_t rasipcp_ip_class(uint32_t ipaddr_nbo) {
    uint32_t b0 = ipaddr_nbo & 0xFFu;
    if (ipaddr_nbo == 0xFFFFFFFFu) {
        return 0u;
    }
    if ((b0 & 0x80u) == 0u) {
        return 1u;
    }
    if ((b0 & 0xC0u) == 0x80u) {
        return 2u;
    }
    if ((b0 & 0xE0u) == 0xC0u) {
        return 3u;
    }
    if ((b0 & 0xF0u) == 0xE0u) {
        return 4u;
    }
    if ((b0 & 0xF0u) == 0xF0u) {
        return 5u;
    }
    return 0u;
}

/*
 * ASCII equivalent of rasipcp.c AbcdFromIpaddr: formats network-byte-order
 * IPv4 address as dotted-decimal string into g_tx_buf[0..15].
 * Returns string length (without trailing NUL), or 0 on bad capacity.
 */
WASM_EXPORT
uint32_t rasipcp_format_ipv4_tx(uint32_t ipaddr_nbo, uint32_t out_offset, uint32_t out_cap) {
    uint32_t i;
    uint32_t pos = 0u;
    uint8_t digits[3];
    uint32_t dlen;

    if (out_offset >= IPCP_BUF_SIZE || out_cap < 8u || (out_offset + out_cap) > IPCP_BUF_SIZE) {
        return 0u;
    }

    for (i = 0u; i < 4u; i++) {
        uint32_t octet = (ipaddr_nbo >> (i * 8u)) & 0xFFu;
        if (i > 0u) {
            if (pos + 1u >= out_cap) {
                return 0u;
            }
            g_tx_buf[out_offset + pos] = (uint8_t)'.';
            pos++;
        }
        dlen = 0u;
        if (octet == 0u) {
            digits[dlen++] = (uint8_t)'0';
        } else {
            while (octet > 0u && dlen < 3u) {
                uint32_t q = octet / 10u;
                uint32_t r = octet - (q * 10u);
                digits[dlen++] = (uint8_t)('0' + r);
                octet = q;
            }
        }
        if (pos + dlen >= out_cap) {
            return 0u;
        }
        while (dlen > 0u) {
            dlen--;
            g_tx_buf[out_offset + pos] = digits[dlen];
            pos++;
        }
    }

    g_tx_buf[out_offset + pos] = 0u;
    return pos;
}

/* ------------------------------------------------------------------ */
/* Option build / parse helpers operating on g_tx_buf / g_rx_buf      */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t rasipcp_build_header_tx(uint32_t code, uint32_t id, uint32_t total_len) {
    if (total_len < PPP_CONFIG_HDR_LEN || total_len > IPCP_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    g_tx_buf[0] = (uint8_t)(code & 0xFFu);
    g_tx_buf[1] = (uint8_t)(id & 0xFFu);
    ipcp_write_be16(&g_tx_buf[2], total_len);
    g_last_tx_code = code & 0xFFu;
    g_last_tx_len = total_len;
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_add_ip_option_tx(uint32_t offset, uint32_t opt_type, uint32_t ipaddr_nbo) {
    if (offset + IPADDRESSOPTIONLEN > IPCP_BUF_SIZE) {
        return 0u;
    }
    ipcp_add_ip_option_raw(&g_tx_buf[offset], (uint8_t)(opt_type & 0xFFu), ipaddr_nbo);
    return offset + IPADDRESSOPTIONLEN;
}

WASM_EXPORT
uint32_t rasipcp_add_vj_option_tx(uint32_t offset, uint32_t proto, uint32_t max_slot_id, uint32_t comp_slot_id) {
    if (offset + IPCOMPRESSIONOPTIONLEN > IPCP_BUF_SIZE) {
        return 0u;
    }
    ipcp_add_vj_option_raw(
        &g_tx_buf[offset],
        proto & 0xFFFFu,
        (uint8_t)(max_slot_id & 0xFFu),
        (uint8_t)(comp_slot_id & 0xFFu));
    return offset + IPCOMPRESSIONOPTIONLEN;
}

WASM_EXPORT
uint32_t rasipcp_parse_option_count_rx(uint32_t rx_len) {
    uint32_t pkt_len;
    uint32_t pos = PPP_CONFIG_HDR_LEN;
    uint32_t count = 0u;

    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > IPCP_BUF_SIZE) {
        return 0u;
    }
    pkt_len = ipcp_read_be16(&g_rx_buf[2]);
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > rx_len) {
        return 0u;
    }
    while (pos < pkt_len) {
        uint32_t olen;
        if (pos + 2u > pkt_len) {
            return 0u;
        }
        olen = (uint32_t)g_rx_buf[pos + 1u];
        if (olen < 2u || pos + olen > pkt_len) {
            return 0u;
        }
        count++;
        pos += olen;
    }
    return count;
}

WASM_EXPORT
uint32_t rasipcp_parse_option_at_rx(uint32_t rx_len, uint32_t target_index) {
    uint32_t pkt_len;
    uint32_t pos = PPP_CONFIG_HDR_LEN;
    uint32_t idx = 0u;

    g_last_opt_type = 0u;
    g_last_opt_len = 0u;
    g_last_opt_ip = 0u;
    g_last_opt_vj_proto = 0u;
    g_last_opt_vj_max_slot = 0u;
    g_last_opt_vj_comp_slot = 0u;

    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > IPCP_BUF_SIZE) {
        return ERROR_PPP_INVALID_PACKET;
    }
    pkt_len = ipcp_read_be16(&g_rx_buf[2]);
    if (pkt_len < PPP_CONFIG_HDR_LEN || pkt_len > rx_len) {
        return ERROR_PPP_INVALID_PACKET;
    }
    while (pos < pkt_len) {
        uint32_t otype;
        uint32_t olen;
        if (pos + 2u > pkt_len) {
            return ERROR_PPP_INVALID_PACKET;
        }
        otype = (uint32_t)g_rx_buf[pos];
        olen = (uint32_t)g_rx_buf[pos + 1u];
        if (olen < 2u || pos + olen > pkt_len) {
            return ERROR_PPP_INVALID_PACKET;
        }
        if (idx == target_index) {
            g_last_opt_type = otype;
            g_last_opt_len = olen;
            if (otype == OPTION_IpCompression && olen == IPCOMPRESSIONOPTIONLEN) {
                g_last_opt_vj_proto = ipcp_read_be16(&g_rx_buf[pos + 2u]);
                g_last_opt_vj_max_slot = (uint32_t)g_rx_buf[pos + 4u];
                g_last_opt_vj_comp_slot = (uint32_t)g_rx_buf[pos + 5u];
            } else if (olen == IPADDRESSOPTIONLEN) {
                g_last_opt_ip = ipcp_read_u32_le(&g_rx_buf[pos + 2u]);
            }
            return ERROR_NO_ERROR;
        }
        idx++;
        pos += olen;
    }
    return ERROR_INVALID_PARAMETER;
}

WASM_EXPORT uint32_t rasipcp_get_last_opt_type(void) { return g_last_opt_type; }
WASM_EXPORT uint32_t rasipcp_get_last_opt_len(void) { return g_last_opt_len; }
WASM_EXPORT uint32_t rasipcp_get_last_opt_ip(void) { return g_last_opt_ip; }
WASM_EXPORT uint32_t rasipcp_get_last_opt_vj_proto(void) { return g_last_opt_vj_proto; }
WASM_EXPORT uint32_t rasipcp_get_last_opt_vj_max_slot(void) { return g_last_opt_vj_max_slot; }
WASM_EXPORT uint32_t rasipcp_get_last_opt_vj_comp_slot(void) { return g_last_opt_vj_comp_slot; }

/* ------------------------------------------------------------------ */
/* Session lifecycle and configuration                                */
/* ------------------------------------------------------------------ */

WASM_EXPORT
void rasipcp_reset_all(void) {
    uint32_t i;
    ipcp_zero_bytes((uint8_t *)g_sessions, (uint32_t)sizeof(g_sessions));
    ipcp_zero_bytes(g_rx_buf, IPCP_BUF_SIZE);
    ipcp_zero_bytes(g_tx_buf, IPCP_BUF_SIZE);
    for (i = 0u; i < IPCP_STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
    g_last_tx_len = 0u;
    g_last_tx_code = 0u;
    g_last_flag = 0u;
    g_last_opt_type = 0u;
    g_last_opt_len = 0u;
    g_last_opt_ip = 0u;
    g_last_opt_vj_proto = 0u;
    g_last_opt_vj_max_slot = 0u;
    g_last_opt_vj_comp_slot = 0u;
}

/*
 * Allocates an IPCP session slot (IpcpBegin equivalent).
 * Returns session index (0..IPCP_MAX_SESSIONS-1), or 0xFFFFFFFF if full.
 */
WASM_EXPORT
uint32_t rasipcp_begin(uint32_t is_server, uint32_t if_type, uint32_t client_may_select_addr) {
    uint32_t i;
    for (i = 0u; i < IPCP_MAX_SESSIONS; i++) {
        if (!g_sessions[i].active) {
            IpcpSession *pwb = &g_sessions[i];
            ipcp_zero_bytes((uint8_t *)pwb, (uint32_t)sizeof(IpcpSession));
            pwb->active = 1u;
            pwb->fServer = (is_server != 0u) ? 1u : 0u;
            pwb->ifType = (uint8_t)(if_type & 0xFFu);
            pwb->fClientMaySelectAddress = (client_may_select_addr != 0u) ? 1u : 0u;

            if (pwb->fServer) {
                /* rasipcp.c IpcpBegin: server handout defaults */
                pwb->ipAddressToHandout = pwb->fClientMaySelectAddress
                    ? ipcp_net_long(IPCP_ADDR_SERVER_CHOOSES)
                    : ipcp_net_long(IPCP_ADDR_CLIENT_DISALLOWED);
            } else {
                pwb->ipAddressToHandout = ipcp_net_long(IPCP_ADDR_SERVER_CHOOSES);
            }

            /* Default VJ compression parameters (Van Jacobson 15 slots, compressed) */
            pwb->rpcSendProtocol = (uint16_t)COMPRESSION_VanJacobson;
            pwb->rpcSendMaxSlotId = 15u;
            pwb->rpcSendCompSlotId = 1u;

            pwb->rpcRecvProtocol = (uint16_t)COMPRESSION_VanJacobson;
            pwb->rpcRecvMaxSlotId = 15u;
            pwb->rpcRecvCompSlotId = 1u;

            g_stats[IPCP_STAT_SESSIONS_BEGUN]++;
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT
uint32_t rasipcp_end(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    ipcp_zero_bytes((uint8_t *)pwb, (uint32_t)sizeof(IpcpSession));
    g_stats[IPCP_STAT_SESSIONS_ENDED]++;
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_this_layer_up(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    pwb->fRasConfigActive = 1u;
    pwb->fExpectingProjection = 1u;
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_this_layer_finished(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    pwb->fRasConfigActive = 0u;
    pwb->fExpectingProjection = 0u;
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_set_local_info(
    uint32_t session_id,
    uint32_t ip_nbo,
    uint32_t dns_nbo,
    uint32_t wins_nbo,
    uint32_t dns_backup_nbo,
    uint32_t wins_backup_nbo) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    pwb->ipAddressLocal = ip_nbo;
    pwb->nboLocalDns = dns_nbo;
    pwb->nboLocalWins = wins_nbo;
    pwb->nboLocalDnsBackup = dns_backup_nbo;
    pwb->nboLocalWinsBackup = wins_backup_nbo;
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_set_remote_info(
    uint32_t session_id,
    uint32_t ip_nbo,
    uint32_t dns_nbo,
    uint32_t wins_nbo,
    uint32_t dns_backup_nbo,
    uint32_t wins_backup_nbo) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    pwb->ipAddressRemote = ip_nbo;
    pwb->nboRemoteDns = dns_nbo;
    pwb->nboRemoteWins = wins_nbo;
    pwb->nboRemoteDnsBackup = dns_backup_nbo;
    pwb->nboRemoteWinsBackup = wins_backup_nbo;
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_set_handout_ip(uint32_t session_id, uint32_t handout_ip_nbo) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    pwb->ipAddressToHandout = handout_ip_nbo;
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_set_vj_send(uint32_t session_id, uint32_t protocol, uint32_t max_slot_id, uint32_t comp_slot_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    pwb->rpcSendProtocol = (uint16_t)(protocol & 0xFFFFu);
    pwb->rpcSendMaxSlotId = (uint8_t)(max_slot_id & 0xFFu);
    pwb->rpcSendCompSlotId = (uint8_t)(comp_slot_id & 0xFFu);
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_set_vj_recv(uint32_t session_id, uint32_t protocol, uint32_t max_slot_id, uint32_t comp_slot_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    pwb->rpcRecvProtocol = (uint16_t)(protocol & 0xFFFFu);
    pwb->rpcRecvMaxSlotId = (uint8_t)(max_slot_id & 0xFFu);
    pwb->rpcRecvCompSlotId = (uint8_t)(comp_slot_id & 0xFFu);
    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_set_option_flags(
    uint32_t session_id,
    uint32_t rej_mask,
    uint32_t unnumbered,
    uint32_t prioritize_remote) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    pwb->fIpCompressionRejected = (rej_mask & IPCP_REJ_COMPRESSION) ? 1u : 0u;
    pwb->fIpaddrRejected = (rej_mask & IPCP_REJ_IPADDR) ? 1u : 0u;
    pwb->fIpaddrDnsRejected = (rej_mask & IPCP_REJ_DNS) ? 1u : 0u;
    pwb->fIpaddrWinsRejected = (rej_mask & IPCP_REJ_WINS) ? 1u : 0u;
    pwb->fIpaddrDnsBackupRejected = (rej_mask & IPCP_REJ_DNS_BACKUP) ? 1u : 0u;
    pwb->fIpaddrWinsBackupRejected = (rej_mask & IPCP_REJ_WINS_BACKUP) ? 1u : 0u;
    pwb->fUnnumbered = (unnumbered != 0u) ? 1u : 0u;
    pwb->fPrioritizeRemote = (prioritize_remote != 0u) ? 1u : 0u;
    return ERROR_NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* Core NT 5.1 IPCP negotiation engine (rasipcp.c)                    */
/* ------------------------------------------------------------------ */

/*
 * rasipcp.c: IpcpMakeConfigRequest
 * Builds a CONFIG_REQ packet into g_tx_buf and updates g_last_tx_len /
 * g_last_tx_code. Returns ERROR_NO_ERROR or ERROR_INVALID_PARAMETER.
 */
WASM_EXPORT
uint32_t rasipcp_make_config_request(uint32_t session_id, uint32_t pkt_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    uint32_t cbPacket = PPP_CONFIG_HDR_LEN;

    g_last_tx_len = 0u;
    g_last_tx_code = 0u;
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }

    /* rasipcp.c:1003 uses >= 5 despite rasipcp.h comment saying 3 */
    pwb->cRequestsWithoutResponse++;
    if (pwb->cRequestsWithoutResponse >= IPCP_REQUEST_TIMEOUT_LIMIT) {
        ipcp_toss_ms_extensions(pwb);
    }

    if (!pwb->fIpCompressionRejected && pwb->rpcRecvProtocol != 0u) {
        ipcp_add_vj_option_raw(
            &g_tx_buf[cbPacket],
            pwb->rpcRecvProtocol,
            pwb->rpcRecvMaxSlotId,
            pwb->rpcRecvCompSlotId);
        cbPacket += IPCOMPRESSIONOPTIONLEN;
    }

    if (!pwb->fIpaddrRejected && !pwb->fUnnumbered) {
        ipcp_add_ip_option_raw(
            &g_tx_buf[cbPacket],
            (uint8_t)OPTION_IpAddress,
            pwb->ipAddressLocal);
        cbPacket += IPADDRESSOPTIONLEN;
    }

    if (!pwb->fServer) {
        if (!pwb->fIpaddrDnsRejected) {
            ipcp_add_ip_option_raw(
                &g_tx_buf[cbPacket],
                (uint8_t)OPTION_DnsIpAddress,
                pwb->nboLocalDns);
            cbPacket += IPADDRESSOPTIONLEN;
        }
        if (!pwb->fIpaddrWinsRejected) {
            ipcp_add_ip_option_raw(
                &g_tx_buf[cbPacket],
                (uint8_t)OPTION_WinsIpAddress,
                pwb->nboLocalWins);
            cbPacket += IPADDRESSOPTIONLEN;
        }
        if (!pwb->fIpaddrDnsBackupRejected) {
            ipcp_add_ip_option_raw(
                &g_tx_buf[cbPacket],
                (uint8_t)OPTION_DnsBackupIpAddress,
                pwb->nboLocalDnsBackup);
            cbPacket += IPADDRESSOPTIONLEN;
        }
        if (!pwb->fIpaddrWinsBackupRejected) {
            ipcp_add_ip_option_raw(
                &g_tx_buf[cbPacket],
                (uint8_t)OPTION_WinsBackupIpAddress,
                pwb->nboLocalWinsBackup);
            cbPacket += IPADDRESSOPTIONLEN;
        }
    }

    g_tx_buf[0] = (uint8_t)CONFIG_REQ;
    g_tx_buf[1] = (uint8_t)(pkt_id & 0xFFu);
    ipcp_write_be16(&g_tx_buf[2], cbPacket);

    g_last_tx_code = CONFIG_REQ;
    g_last_tx_len = cbPacket;
    g_stats[IPCP_STAT_CONFIG_REQ_SENT]++;
    return ERROR_NO_ERROR;
}

/*
 * rasipcp.c: RejectCheck
 * Reads incoming CONFIG_REQ from g_rx_buf[0..rx_len-1], writes CONFIG_REJ
 * into g_tx_buf if any option must be rejected, and sets g_last_flag = 1.
 */
static uint32_t ipcp_reject_check_internal(IpcpSession *pwb, uint32_t rx_len, uint32_t *pfReject) {
    uint32_t cbPacket;
    uint32_t cbLeft;
    uint32_t rpos = PPP_CONFIG_HDR_LEN;
    uint32_t spos = PPP_CONFIG_HDR_LEN;

    *pfReject = 0u;
    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > IPCP_BUF_SIZE) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbPacket = ipcp_read_be16(&g_rx_buf[2]);
    if (cbPacket < PPP_CONFIG_HDR_LEN || cbPacket > rx_len) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbLeft = cbPacket - PPP_CONFIG_HDR_LEN;

    while (cbLeft > 0u) {
        uint32_t otype;
        uint32_t olen;

        if (cbLeft < 2u) {
            g_stats[IPCP_STAT_INVALID_PACKETS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        otype = (uint32_t)g_rx_buf[rpos];
        olen = (uint32_t)g_rx_buf[rpos + 1u];
        if (olen < 2u || cbLeft < olen) {
            g_stats[IPCP_STAT_INVALID_PACKETS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        if (otype == OPTION_IpCompression) {
            uint32_t wProtocol = 0u;
            if (olen >= 4u) {
                wProtocol = ipcp_read_be16(&g_rx_buf[rpos + 2u]);
            }
            if (wProtocol != COMPRESSION_VanJacobson
                || olen != IPCOMPRESSIONOPTIONLEN
                || pwb->rpcSendProtocol == 0u) {
                *pfReject = 1u;
                ipcp_copy_bytes(&g_tx_buf[spos], &g_rx_buf[rpos], olen);
                spos += olen;
            }
        } else if (pwb->fServer) {
            switch (otype) {
                case OPTION_IpAddress:
                case OPTION_DnsIpAddress:
                case OPTION_WinsIpAddress:
                case OPTION_DnsBackupIpAddress:
                case OPTION_WinsBackupIpAddress: {
                    uint32_t fBadLength = (olen != IPADDRESSOPTIONLEN) ? 1u : 0u;
                    uint32_t ipaddr = fBadLength ? 0u : ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);

                    if (fBadLength
                        || (ipaddr == 0u
                            && ((otype == OPTION_DnsIpAddress && pwb->nboRemoteDns == 0u)
                                || (otype == OPTION_WinsIpAddress && pwb->nboRemoteWins == 0u)
                                || (otype == OPTION_DnsBackupIpAddress && pwb->nboRemoteDnsBackup == 0u)
                                || (otype == OPTION_WinsBackupIpAddress && pwb->nboRemoteWinsBackup == 0u)))) {
                        *pfReject = 1u;
                        ipcp_copy_bytes(&g_tx_buf[spos], &g_rx_buf[rpos], olen);
                        spos += olen;
                    }
                    break;
                }
                default:
                    *pfReject = 1u;
                    ipcp_copy_bytes(&g_tx_buf[spos], &g_rx_buf[rpos], olen);
                    spos += olen;
                    break;
            }
        } else {
            /* Client or router dialing out */
            uint32_t fBad = (otype != OPTION_IpAddress || olen != IPADDRESSOPTIONLEN) ? 1u : 0u;
            uint32_t ipaddr = fBad ? 0u : ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);

            if (fBad || (ipaddr == 0u && pwb->ifType != ROUTER_IF_TYPE_FULL_ROUTER)) {
                *pfReject = 1u;
                ipcp_copy_bytes(&g_tx_buf[spos], &g_rx_buf[rpos], olen);
                spos += olen;
            } else if (pwb->ifType != ROUTER_IF_TYPE_FULL_ROUTER) {
                pwb->ipAddressRemote = ipaddr;
            }
        }

        cbLeft -= olen;
        rpos += olen;
    }

    if (*pfReject) {
        g_tx_buf[0] = (uint8_t)CONFIG_REJ;
        g_tx_buf[1] = g_rx_buf[1];
        ipcp_write_be16(&g_tx_buf[2], spos);
        g_last_tx_code = CONFIG_REJ;
        g_last_tx_len = spos;
    }

    return ERROR_NO_ERROR;
}

/*
 * rasipcp.c: NakCheckNameServerOption
 */
static uint32_t ipcp_nak_check_ns_option(
    IpcpSession *pwb,
    uint32_t reject_naks,
    const uint8_t *ropt,
    uint32_t *pspos) {
    uint32_t otype = (uint32_t)ropt[0];
    uint32_t olen = (uint32_t)ropt[1];
    uint32_t want = 0u;
    uint32_t ipaddr;

    switch (otype) {
        case OPTION_DnsIpAddress:
            want = pwb->nboRemoteDns;
            break;
        case OPTION_WinsIpAddress:
            want = pwb->nboRemoteWins;
            break;
        case OPTION_DnsBackupIpAddress:
            want = pwb->nboRemoteDnsBackup;
            break;
        case OPTION_WinsBackupIpAddress:
            want = pwb->nboRemoteWinsBackup;
            break;
        default:
            return 0u;
    }

    ipaddr = ipcp_read_u32_le(ropt + 2u);
    if (ipaddr == want) {
        return 0u;
    }

    ipcp_copy_bytes(&g_tx_buf[*pspos], ropt, olen);
    if (!reject_naks) {
        ipcp_write_u32_le(&g_tx_buf[*pspos + 2u], want);
    }
    *pspos += olen;
    return 1u;
}

/*
 * rasipcp.c: NakCheck
 * Assumes RejectCheck has already validated packet structure and options.
 */
static uint32_t ipcp_nak_check_internal(
    IpcpSession *pwb,
    uint32_t rx_len,
    uint32_t reject_naks,
    uint32_t *pfNak) {
    uint32_t cbPacket;
    uint32_t cbLeft;
    uint32_t rpos = PPP_CONFIG_HDR_LEN;
    uint32_t spos = PPP_CONFIG_HDR_LEN;
    uint32_t ipaddrClient = 0u;

    *pfNak = 0u;
    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > IPCP_BUF_SIZE) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbPacket = ipcp_read_be16(&g_rx_buf[2]);
    if (cbPacket < PPP_CONFIG_HDR_LEN || cbPacket > rx_len) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbLeft = cbPacket - PPP_CONFIG_HDR_LEN;

    while (cbLeft > 0u) {
        uint32_t otype = (uint32_t)g_rx_buf[rpos];
        uint32_t olen = (uint32_t)g_rx_buf[rpos + 1u];

        if (olen < 2u || cbLeft < olen) {
            g_stats[IPCP_STAT_INVALID_PACKETS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        if (otype == OPTION_IpCompression) {
            uint32_t fNakCompression = 0u;
            uint32_t wProtocol = ipcp_read_be16(&g_rx_buf[rpos + 2u]);

            if (wProtocol == COMPRESSION_VanJacobson && olen == IPCOMPRESSIONOPTIONLEN) {
                uint8_t reqMaxSlot = g_rx_buf[rpos + 4u];
                uint8_t reqCompSlot = g_rx_buf[rpos + 5u];

                if (reqMaxSlot <= pwb->rpcSendMaxSlotId) {
                    pwb->rpcSendMaxSlotId = reqMaxSlot;
                } else {
                    fNakCompression = 1u;
                }

                if (pwb->rpcSendCompSlotId) {
                    pwb->rpcSendCompSlotId = reqCompSlot;
                } else if (reqCompSlot) {
                    fNakCompression = 1u;
                }
            } else {
                fNakCompression = 1u;
            }

            if (fNakCompression) {
                *pfNak = 1u;
                if (reject_naks) {
                    ipcp_copy_bytes(&g_tx_buf[spos], &g_rx_buf[rpos], olen);
                    spos += olen;
                } else {
                    ipcp_add_vj_option_raw(
                        &g_tx_buf[spos],
                        COMPRESSION_VanJacobson,
                        pwb->rpcSendMaxSlotId,
                        pwb->rpcSendCompSlotId);
                    spos += IPCOMPRESSIONOPTIONLEN;
                }
                pwb->fSendCompression = 0u;
            } else {
                pwb->fSendCompression = 1u;
            }
        } else if (pwb->fServer || pwb->ifType == ROUTER_IF_TYPE_FULL_ROUTER) {
            switch (otype) {
                case OPTION_IpAddress: {
                    uint32_t assigned;
                    ipaddrClient = ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);

                    if (pwb->ipAddressRemote != 0u && ipaddrClient == pwb->ipAddressRemote) {
                        /* Already matches assigned address */
                        break;
                    }

                    /* Deterministic address assignment equivalent of RasSrvrAcquireAddress */
                    if (ipaddrClient != 0u
                        && pwb->ifType != ROUTER_IF_TYPE_FULL_ROUTER
                        && pwb->ipAddressToHandout == ipcp_net_long(IPCP_ADDR_CLIENT_DISALLOWED)) {
                        ipaddrClient = 0u;
                    }

                    if (pwb->ipAddressToHandout != ipcp_net_long(IPCP_ADDR_SERVER_CHOOSES)
                        && pwb->ipAddressToHandout != ipcp_net_long(IPCP_ADDR_CLIENT_DISALLOWED)) {
                        assigned = pwb->ipAddressToHandout;
                    } else if (pwb->ipAddressRemote != 0u) {
                        assigned = pwb->ipAddressRemote;
                    } else {
                        assigned = ipaddrClient;
                    }

                    if (assigned == 0u) {
                        return ERROR_PPP_NO_ADDRESS_ASSIGNED;
                    }

                    pwb->ipAddressRemote = assigned;
                    if (ipaddrClient != 0u && ipaddrClient == pwb->ipAddressRemote) {
                        break;
                    }

                    ipaddrClient = pwb->ipAddressRemote;
                    *pfNak = 1u;
                    ipcp_copy_bytes(&g_tx_buf[spos], &g_rx_buf[rpos], olen);
                    if (!reject_naks) {
                        ipcp_write_u32_le(&g_tx_buf[spos + 2u], pwb->ipAddressRemote);
                    }
                    spos += olen;
                    break;
                }

                case OPTION_DnsIpAddress:
                case OPTION_WinsIpAddress:
                case OPTION_DnsBackupIpAddress:
                case OPTION_WinsBackupIpAddress: {
                    if (ipcp_nak_check_ns_option(pwb, reject_naks, &g_rx_buf[rpos], &spos)) {
                        *pfNak = 1u;
                    }
                    break;
                }

                default:
                    break;
            }
        }

        cbLeft -= olen;
        rpos += olen;
    }

    if (pwb->fServer && pwb->ifType != ROUTER_IF_TYPE_FULL_ROUTER && ipaddrClient == 0u) {
        if (pwb->ipAddressRemote == 0u) {
            if (pwb->ipAddressToHandout != ipcp_net_long(IPCP_ADDR_SERVER_CHOOSES)
                && pwb->ipAddressToHandout != ipcp_net_long(IPCP_ADDR_CLIENT_DISALLOWED)) {
                pwb->ipAddressRemote = pwb->ipAddressToHandout;
            } else {
                return ERROR_PPP_NO_ADDRESS_ASSIGNED;
            }
        }
        if (!reject_naks) {
            ipcp_add_ip_option_raw(&g_tx_buf[spos], (uint8_t)OPTION_IpAddress, pwb->ipAddressRemote);
            spos += IPADDRESSOPTIONLEN;
            *pfNak = 1u;
        }
    }

    if (*pfNak) {
        g_tx_buf[0] = (uint8_t)(reject_naks ? CONFIG_REJ : CONFIG_NAK);
        g_tx_buf[1] = g_rx_buf[1];
        ipcp_write_be16(&g_tx_buf[2], spos);
        g_last_tx_code = reject_naks ? CONFIG_REJ : CONFIG_NAK;
        g_last_tx_len = spos;
    }

    return ERROR_NO_ERROR;
}

WASM_EXPORT
uint32_t rasipcp_reject_check(uint32_t session_id, uint32_t rx_len) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    uint32_t fReject = 0u;
    uint32_t err;

    g_last_flag = 0u;
    g_last_tx_len = 0u;
    g_last_tx_code = 0u;
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    err = ipcp_reject_check_internal(pwb, rx_len, &fReject);
    g_last_flag = fReject;
    return err;
}

WASM_EXPORT
uint32_t rasipcp_nak_check(uint32_t session_id, uint32_t rx_len, uint32_t reject_naks) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    uint32_t fNak = 0u;
    uint32_t err;

    g_last_flag = 0u;
    g_last_tx_len = 0u;
    g_last_tx_code = 0u;
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    err = ipcp_nak_check_internal(pwb, rx_len, (reject_naks != 0u) ? 1u : 0u, &fNak);
    g_last_flag = fNak;
    return err;
}

/*
 * rasipcp.c: IpcpMakeConfigResult
 * Implements the Stefanian rule: after ThisLayerUp (fRasConfigActive=1),
 * any Reject or Nak returns ERROR_PPP_NOT_CONVERGING.
 */
WASM_EXPORT
uint32_t rasipcp_make_config_result(uint32_t session_id, uint32_t rx_len, uint32_t reject_naks) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    uint32_t f = 0u;
    uint32_t err;
    uint32_t cbPacket;

    g_last_flag = 0u;
    g_last_tx_len = 0u;
    g_last_tx_code = 0u;
    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }

    pwb->cRequestsWithoutResponse = 0u;

    err = ipcp_reject_check_internal(pwb, rx_len, &f);
    if (err != ERROR_NO_ERROR) {
        return err;
    }
    if (f) {
        g_last_flag = 1u;
        g_stats[IPCP_STAT_CONFIG_REJ_SENT]++;
        if (pwb->fRasConfigActive) {
            g_stats[IPCP_STAT_NOT_CONVERGING]++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        return ERROR_NO_ERROR;
    }

    err = ipcp_nak_check_internal(pwb, rx_len, (reject_naks != 0u) ? 1u : 0u, &f);
    if (err != ERROR_NO_ERROR) {
        return err;
    }
    if (f) {
        g_last_flag = 1u;
        if (reject_naks) {
            g_stats[IPCP_STAT_CONFIG_REJ_SENT]++;
        } else {
            g_stats[IPCP_STAT_CONFIG_NAK_SENT]++;
        }
        if (pwb->fRasConfigActive) {
            g_stats[IPCP_STAT_NOT_CONVERGING]++;
            return ERROR_PPP_NOT_CONVERGING;
        }
        return ERROR_NO_ERROR;
    }

    /* Acknowledge the request */
    cbPacket = ipcp_read_be16(&g_rx_buf[2]);
    ipcp_copy_bytes(g_tx_buf, g_rx_buf, cbPacket);
    g_tx_buf[0] = (uint8_t)CONFIG_ACK;
    g_last_tx_code = CONFIG_ACK;
    g_last_tx_len = cbPacket;
    g_stats[IPCP_STAT_CONFIG_ACK_SENT]++;
    return ERROR_NO_ERROR;
}

/*
 * rasipcp.c: IpcpConfigAckReceived
 */
WASM_EXPORT
uint32_t rasipcp_config_ack_received(uint32_t session_id, uint32_t rx_len) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    uint32_t cbPacket;
    uint32_t cbLeft;
    uint32_t rpos = PPP_CONFIG_HDR_LEN;
    uint32_t fIpCompressionOk;
    uint32_t fIpaddrOk;
    uint32_t fIpaddrDnsOk;
    uint32_t fIpaddrWinsOk;
    uint32_t fIpaddrDnsBackupOk;
    uint32_t fIpaddrWinsBackupOk;

    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > IPCP_BUF_SIZE) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbPacket = ipcp_read_be16(&g_rx_buf[2]);
    if (cbPacket < PPP_CONFIG_HDR_LEN || cbPacket > rx_len) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbLeft = cbPacket - PPP_CONFIG_HDR_LEN;

    fIpCompressionOk = pwb->fIpCompressionRejected || (pwb->rpcRecvProtocol == 0u);
    fIpaddrOk = pwb->fIpaddrRejected || pwb->fUnnumbered;
    fIpaddrDnsOk = pwb->fIpaddrDnsRejected;
    fIpaddrWinsOk = pwb->fIpaddrWinsRejected;
    fIpaddrDnsBackupOk = pwb->fIpaddrDnsBackupRejected;
    fIpaddrWinsBackupOk = pwb->fIpaddrWinsBackupRejected;

    pwb->cRequestsWithoutResponse = 0u;
    g_stats[IPCP_STAT_CONFIG_ACK_RECV]++;

    while (cbLeft > 0u) {
        uint32_t otype;
        uint32_t olen;

        if (cbLeft < 2u) {
            g_stats[IPCP_STAT_INVALID_PACKETS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        otype = (uint32_t)g_rx_buf[rpos];
        olen = (uint32_t)g_rx_buf[rpos + 1u];
        if (olen < 2u || cbLeft < olen) {
            g_stats[IPCP_STAT_INVALID_PACKETS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        if (otype == OPTION_IpCompression) {
            uint32_t wProtocol;
            if (olen != IPCOMPRESSIONOPTIONLEN) {
                g_stats[IPCP_STAT_INVALID_PACKETS]++;
                return ERROR_PPP_INVALID_PACKET;
            }
            wProtocol = ipcp_read_be16(&g_rx_buf[rpos + 2u]);
            if (wProtocol != (uint32_t)pwb->rpcRecvProtocol
                || g_rx_buf[rpos + 4u] != pwb->rpcRecvMaxSlotId
                || g_rx_buf[rpos + 5u] != pwb->rpcRecvCompSlotId) {
                g_stats[IPCP_STAT_INVALID_PACKETS]++;
                return ERROR_PPP_INVALID_PACKET;
            }
            fIpCompressionOk = 1u;
        } else if (otype == OPTION_IpAddress) {
            uint32_t ipaddr;
            if (olen != IPADDRESSOPTIONLEN) {
                g_stats[IPCP_STAT_INVALID_PACKETS]++;
                return ERROR_PPP_INVALID_PACKET;
            }
            ipaddr = ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);
            if (ipaddr != 0u && ipaddr == pwb->ipAddressLocal) {
                fIpaddrOk = 1u;
            }
        } else if (!pwb->fServer) {
            uint32_t ipaddr;
            if (olen != IPADDRESSOPTIONLEN) {
                g_stats[IPCP_STAT_INVALID_PACKETS]++;
                return ERROR_PPP_INVALID_PACKET;
            }
            ipaddr = ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);
            switch (otype) {
                case OPTION_DnsIpAddress:
                    if (ipaddr == pwb->nboLocalDns) {
                        fIpaddrDnsOk = 1u;
                    }
                    break;
                case OPTION_WinsIpAddress:
                    if (ipaddr == pwb->nboLocalWins) {
                        fIpaddrWinsOk = 1u;
                    }
                    break;
                case OPTION_DnsBackupIpAddress:
                    if (ipaddr == pwb->nboLocalDnsBackup) {
                        fIpaddrDnsBackupOk = 1u;
                    }
                    break;
                case OPTION_WinsBackupIpAddress:
                    if (ipaddr == pwb->nboLocalWinsBackup) {
                        fIpaddrWinsBackupOk = 1u;
                    }
                    break;
                default:
                    g_stats[IPCP_STAT_INVALID_PACKETS]++;
                    return ERROR_PPP_INVALID_PACKET;
            }
        } else {
            g_stats[IPCP_STAT_INVALID_PACKETS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        cbLeft -= olen;
        rpos += olen;
    }

    if (!fIpCompressionOk
        || !fIpaddrOk
        || (!pwb->fServer
            && (!fIpaddrDnsOk
                || !fIpaddrWinsOk
                || !fIpaddrDnsBackupOk
                || !fIpaddrWinsBackupOk))) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }

    return ERROR_NO_ERROR;
}

/*
 * rasipcp.c: IpcpConfigNakReceived
 */
WASM_EXPORT
uint32_t rasipcp_config_nak_received(uint32_t session_id, uint32_t rx_len) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    uint32_t cbPacket;
    uint32_t cbLeft;
    uint32_t rpos = PPP_CONFIG_HDR_LEN;

    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > IPCP_BUF_SIZE) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbPacket = ipcp_read_be16(&g_rx_buf[2]);
    if (cbPacket < PPP_CONFIG_HDR_LEN || cbPacket > rx_len) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbLeft = cbPacket - PPP_CONFIG_HDR_LEN;

    pwb->cRequestsWithoutResponse = 0u;
    g_stats[IPCP_STAT_CONFIG_NAK_RECV]++;

    while (cbLeft > 0u) {
        uint32_t otype;
        uint32_t olen;

        if (cbLeft < 2u) {
            g_stats[IPCP_STAT_INVALID_PACKETS]++;
            return ERROR_PPP_INVALID_PACKET;
        }
        otype = (uint32_t)g_rx_buf[rpos];
        olen = (uint32_t)g_rx_buf[rpos + 1u];
        if (olen < 2u || cbLeft < olen) {
            g_stats[IPCP_STAT_INVALID_PACKETS]++;
            return ERROR_PPP_INVALID_PACKET;
        }

        if (otype == OPTION_IpCompression) {
            uint32_t wProtocol;
            if (olen != IPCOMPRESSIONOPTIONLEN) {
                g_stats[IPCP_STAT_INVALID_PACKETS]++;
                return ERROR_PPP_INVALID_PACKET;
            }
            wProtocol = ipcp_read_be16(&g_rx_buf[rpos + 2u]);
            if (wProtocol == COMPRESSION_VanJacobson) {
                if (g_rx_buf[rpos + 4u] <= pwb->rpcRecvMaxSlotId) {
                    pwb->rpcRecvMaxSlotId = g_rx_buf[rpos + 4u];
                }
                if (pwb->rpcRecvCompSlotId) {
                    pwb->rpcRecvCompSlotId = g_rx_buf[rpos + 5u];
                }
            }
        } else if (!pwb->fServer || pwb->ifType == ROUTER_IF_TYPE_FULL_ROUTER) {
            switch (otype) {
                case OPTION_IpAddress: {
                    uint32_t ipaddr;
                    if (olen != IPADDRESSOPTIONLEN) {
                        g_stats[IPCP_STAT_INVALID_PACKETS]++;
                        return ERROR_PPP_INVALID_PACKET;
                    }
                    ipaddr = ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);
                    if (ipaddr == 0u) {
                        if (pwb->ipAddressLocal == 0u) {
                            return ERROR_PPP_NO_ADDRESS_ASSIGNED;
                        }
                        return ERROR_PPP_REQUIRED_ADDR_REJ;
                    }
                    if (pwb->ipAddressLocal != 0u) {
                        return ERROR_PPP_REQUIRED_ADDR_REJ;
                    }
                    pwb->ipAddressLocal = ipaddr;
                    break;
                }
                case OPTION_DnsIpAddress:
                    if (olen != IPADDRESSOPTIONLEN) {
                        g_stats[IPCP_STAT_INVALID_PACKETS]++;
                        return ERROR_PPP_INVALID_PACKET;
                    }
                    if (!pwb->fIpaddrDnsRejected) {
                        pwb->nboLocalDns = ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);
                    }
                    break;
                case OPTION_WinsIpAddress:
                    if (olen != IPADDRESSOPTIONLEN) {
                        g_stats[IPCP_STAT_INVALID_PACKETS]++;
                        return ERROR_PPP_INVALID_PACKET;
                    }
                    if (!pwb->fIpaddrWinsRejected) {
                        pwb->nboLocalWins = ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);
                    }
                    break;
                case OPTION_DnsBackupIpAddress:
                    if (olen != IPADDRESSOPTIONLEN) {
                        g_stats[IPCP_STAT_INVALID_PACKETS]++;
                        return ERROR_PPP_INVALID_PACKET;
                    }
                    if (!pwb->fIpaddrDnsBackupRejected) {
                        pwb->nboLocalDnsBackup = ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);
                    }
                    break;
                case OPTION_WinsBackupIpAddress:
                    if (olen != IPADDRESSOPTIONLEN) {
                        g_stats[IPCP_STAT_INVALID_PACKETS]++;
                        return ERROR_PPP_INVALID_PACKET;
                    }
                    if (!pwb->fIpaddrWinsBackupRejected) {
                        pwb->nboLocalWinsBackup = ipcp_read_u32_le(&g_rx_buf[rpos + 2u]);
                    }
                    break;
                default:
                    break;
            }
        }

        cbLeft -= olen;
        rpos += olen;
    }

    return ERROR_NO_ERROR;
}

/*
 * rasipcp.c: IpcpConfigRejReceived
 */
WASM_EXPORT
uint32_t rasipcp_config_rej_received(uint32_t session_id, uint32_t rx_len) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    uint32_t cbPacket;
    uint32_t cbLeft;
    uint32_t rpos = PPP_CONFIG_HDR_LEN;

    if (!pwb) {
        return ERROR_INVALID_PARAMETER;
    }
    if (rx_len < PPP_CONFIG_HDR_LEN || rx_len > IPCP_BUF_SIZE) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbPacket = ipcp_read_be16(&g_rx_buf[2]);
    if (cbPacket < PPP_CONFIG_HDR_LEN || cbPacket > rx_len) {
        g_stats[IPCP_STAT_INVALID_PACKETS]++;
        return ERROR_PPP_INVALID_PACKET;
    }
    cbLeft = cbPacket - PPP_CONFIG_HDR_LEN;

    pwb->cRequestsWithoutResponse = 0u;
    g_stats[IPCP_STAT_CONFIG_REJ_RECV]++;

    while (cbLeft > 0u) {
        uint32_t otype;
        uint32_t olen;

        if (cbLeft < 2u) {
            if (!pwb->fTryWithoutExtensions) {
                ipcp_toss_ms_extensions(pwb);
                return ERROR_NO_ERROR;
            }
            break;
        }
        otype = (uint32_t)g_rx_buf[rpos];
        olen = (uint32_t)g_rx_buf[rpos + 1u];

        if (otype == OPTION_IpCompression) {
            pwb->fIpCompressionRejected = 1u;
            pwb->rpcRecvProtocol = 0u;
            pwb->rpcRecvMaxSlotId = 0u;
            pwb->rpcRecvCompSlotId = 0u;
        } else if (pwb->fServer && pwb->ifType != ROUTER_IF_TYPE_FULL_ROUTER) {
            if (otype == OPTION_IpAddress) {
                pwb->fIpaddrRejected = 1u;
            }
        } else {
            switch (otype) {
                case OPTION_IpAddress:
                    if (pwb->ipAddressLocal != 0u) {
                        pwb->fIpaddrRejected = 1u;
                        break;
                    }
                    if (pwb->ifType == ROUTER_IF_TYPE_FULL_ROUTER) {
                        pwb->fUnnumbered = 1u;
                        break;
                    }
                    if (pwb->fTryWithoutExtensions) {
                        return ERROR_PPP_NO_ADDRESS_ASSIGNED;
                    }
                    ipcp_toss_ms_extensions(pwb);
                    return ERROR_NO_ERROR;

                case OPTION_DnsIpAddress:
                    pwb->fIpaddrDnsRejected = 1u;
                    break;
                case OPTION_WinsIpAddress:
                    pwb->fIpaddrWinsRejected = 1u;
                    break;
                case OPTION_DnsBackupIpAddress:
                    pwb->fIpaddrDnsBackupRejected = 1u;
                    break;
                case OPTION_WinsBackupIpAddress:
                    pwb->fIpaddrWinsBackupRejected = 1u;
                    break;
                default:
                    break;
            }
        }

        if (olen >= 2u && olen <= cbLeft) {
            cbLeft -= olen;
            rpos += olen;
        } else if (pwb->fTryWithoutExtensions) {
            cbLeft = 0u;
        } else {
            ipcp_toss_ms_extensions(pwb);
            return ERROR_NO_ERROR;
        }
    }

    return ERROR_NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* State and statistics accessors                                     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rasipcp_get_last_tx_len(void) { return g_last_tx_len; }
WASM_EXPORT uint32_t rasipcp_get_last_tx_code(void) { return g_last_tx_code; }
WASM_EXPORT uint32_t rasipcp_get_last_flag(void) { return g_last_flag; }

WASM_EXPORT
uint32_t rasipcp_get_local_ip(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    return pwb ? pwb->ipAddressLocal : 0u;
}

WASM_EXPORT
uint32_t rasipcp_get_remote_ip(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    return pwb ? pwb->ipAddressRemote : 0u;
}

WASM_EXPORT
uint32_t rasipcp_get_local_dns(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    return pwb ? pwb->nboLocalDns : 0u;
}

WASM_EXPORT
uint32_t rasipcp_get_local_dns_backup(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    return pwb ? pwb->nboLocalDnsBackup : 0u;
}

WASM_EXPORT
uint32_t rasipcp_get_local_wins(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    return pwb ? pwb->nboLocalWins : 0u;
}

WASM_EXPORT
uint32_t rasipcp_get_local_wins_backup(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    return pwb ? pwb->nboLocalWinsBackup : 0u;
}

/* Packed: (protocol << 16) | (max_slot_id << 8) | comp_slot_id */
WASM_EXPORT
uint32_t rasipcp_get_vj_recv_info(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return 0u;
    }
    return (((uint32_t)pwb->rpcRecvProtocol) << 16)
         | (((uint32_t)pwb->rpcRecvMaxSlotId) << 8)
         | ((uint32_t)pwb->rpcRecvCompSlotId);
}

WASM_EXPORT
uint32_t rasipcp_get_vj_send_info(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    if (!pwb) {
        return 0u;
    }
    return (((uint32_t)pwb->rpcSendProtocol) << 16)
         | (((uint32_t)pwb->rpcSendMaxSlotId) << 8)
         | ((uint32_t)pwb->rpcSendCompSlotId);
}

WASM_EXPORT
uint32_t rasipcp_get_req_timeouts(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    return pwb ? pwb->cRequestsWithoutResponse : 0u;
}

WASM_EXPORT
uint32_t rasipcp_get_flags(uint32_t session_id) {
    IpcpSession *pwb = ipcp_get_session(session_id);
    uint32_t mask = 0u;
    if (!pwb) {
        return 0u;
    }
    if (pwb->fIpCompressionRejected)    mask |= IPCP_REJ_COMPRESSION;
    if (pwb->fIpaddrRejected)           mask |= IPCP_REJ_IPADDR;
    if (pwb->fIpaddrDnsRejected)        mask |= IPCP_REJ_DNS;
    if (pwb->fIpaddrWinsRejected)       mask |= IPCP_REJ_WINS;
    if (pwb->fIpaddrDnsBackupRejected)  mask |= IPCP_REJ_DNS_BACKUP;
    if (pwb->fIpaddrWinsBackupRejected) mask |= IPCP_REJ_WINS_BACKUP;
    if (pwb->fTryWithoutExtensions)     mask |= IPCP_FLAG_TRY_NO_EXT;
    if (pwb->fUnnumbered)               mask |= IPCP_FLAG_UNNUMBERED;
    if (pwb->fRasConfigActive)          mask |= IPCP_FLAG_RAS_CONFIG_ACTIVE;
    if (pwb->fSendCompression)          mask |= IPCP_FLAG_SEND_COMPRESSION;
    if (pwb->fExpectingProjection)      mask |= IPCP_FLAG_EXPECTING_PROJ;
    if (pwb->fServer)                   mask |= IPCP_FLAG_SERVER;
    if (pwb->fPrioritizeRemote)         mask |= IPCP_FLAG_PRIORITIZE_REMOTE;
    return mask;
}

WASM_EXPORT
uint32_t rasipcp_get_stats(uint32_t stat_id) {
    if (stat_id >= IPCP_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}
