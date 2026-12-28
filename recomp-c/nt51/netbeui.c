/*
 * nt51-netbeui.c - Windows XP SP1 NetBEUI (NBF) Transport Driver (nbf.sys)
 * Freestanding C->WASM port of core NBF frame construction/parsing,
 * IEEE 802.2 LLC/DLC header classification, link state machine,
 * mod-128 sequence/window tracking, and counters.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/inc/nbfhdrs.h           - NETBIOS_SIGNATURE, NBF_CMD_*, DLC_CMD_*,
 *                                 NBF_HDR_CONNECTION/CONNECTIONLESS, DLC_*_FRAME
 *   net/inc/nbfconst.h          - DSAP_NETBIOS_OVER_LLC, NETBIOS_NAME_LENGTH,
 *                                 DFM_OPTIONS_*, DOL_OPTIONS_*, SESSION_*,
 *                                 DLC_WINDOW_LIMIT, DLC_RETRIES
 *   net/netbeui/sys/nbf.h       - Top-level driver includes
 *   net/netbeui/sys/nbftypes.h  - LINK_STATE_* (1..7)
 *   net/netbeui/sys/nbfmac.h    - ETHERNET_HEADER_LENGTH, MAX_SOURCE_ROUTING
 *   net/netbeui/sys/framecon.c  - ConstructAddNameQuery, ConstructNameQuery,
 *                                 ConstructNameRecognized, ConstructDataAck,
 *                                 ConstructDataOnlyLast, ConstructSession*,
 *                                 ConstructNoReceive, ConstructReceive*,
 *                                 ConstructSessionAlive
 *   net/netbeui/sys/framesnd.c  - NbfSendAddNameQuery, NbfSendNameQuery,
 *                                 NbfSendNameRecognized (UI framing)
 *   net/netbeui/sys/dlc.c       - NbfProcessSabme, NbfProcessUa, NbfProcessDisc,
 *                                 NbfProcessDm, NbfProcessFrmr, NbfProcessSFrame
 *   net/netbeui/sys/iframes.c   - Connection-oriented I-frame dispatch & acks
 *
 * All exported parameters use uint32_t to avoid wasm signext i8 ABI issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals or 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 NetBEUI / NBF protocol constants                            */
/* ------------------------------------------------------------------ */

/* net/inc/nbfhdrs.h */
#define NETBIOS_SIGNATURE_0             0xFFu
#define NETBIOS_SIGNATURE_1             0xEFu
#define NETBIOS_SIGNATURE               0xEFFFu

#define NBF_CMD_ADD_GROUP_NAME_QUERY    0x00u
#define NBF_CMD_ADD_NAME_QUERY          0x01u
#define NBF_CMD_NAME_IN_CONFLICT        0x02u
#define NBF_CMD_STATUS_QUERY            0x03u
#define NBF_CMD_TERMINATE_TRACE         0x07u
#define NBF_CMD_DATAGRAM                0x08u
#define NBF_CMD_DATAGRAM_BROADCAST      0x09u
#define NBF_CMD_NAME_QUERY              0x0Au
#define NBF_CMD_ADD_NAME_RESPONSE       0x0Du
#define NBF_CMD_NAME_RECOGNIZED         0x0Eu
#define NBF_CMD_STATUS_RESPONSE         0x0Fu
#define NBF_CMD_TERMINATE_TRACE2        0x13u
#define NBF_CMD_DATA_ACK                0x14u
#define NBF_CMD_DATA_FIRST_MIDDLE       0x15u
#define NBF_CMD_DATA_ONLY_LAST          0x16u
#define NBF_CMD_SESSION_CONFIRM         0x17u
#define NBF_CMD_SESSION_END             0x18u
#define NBF_CMD_SESSION_INITIALIZE      0x19u
#define NBF_CMD_NO_RECEIVE              0x1Au
#define NBF_CMD_RECEIVE_OUTSTANDING     0x1Bu
#define NBF_CMD_RECEIVE_CONTINUE        0x1Cu
#define NBF_CMD_SESSION_ALIVE           0x1Fu

#define NBF_HDR_CONNECTION_SIZE         14u
#define NBF_HDR_CONNECTIONLESS_SIZE     44u

/* IEEE 802.2 LLC / DLC header constants (net/inc/nbfhdrs.h) */
#define DLC_SSAP_RESPONSE               0x01u
#define DLC_SSAP_GLOBAL                 0xFFu
#define DLC_SSAP_NULL                   0x00u
#define DLC_SSAP_MASK                   0xFEu
#define DLC_DSAP_MASK                   0xFEu

#define DLC_CMD_RR                      0x01u
#define DLC_CMD_RNR                     0x05u
#define DLC_CMD_REJ                     0x09u

#define DLC_CMD_SABME                   0x6Fu
#define DLC_CMD_DISC                    0x43u
#define DLC_CMD_UA                      0x63u
#define DLC_CMD_DM                      0x0Fu
#define DLC_CMD_FRMR                    0x87u
#define DLC_CMD_UI                      0x03u
#define DLC_CMD_XID                     0xAFu
#define DLC_CMD_TEST                    0xE3u

#define DLC_U_INDICATOR                 0x03u
#define DLC_U_PF                        0x10u
#define DLC_S_PF                        0x01u
#define DLC_I_PF                        0x01u
#define DLC_I_INDICATOR                 0x01u

#define DLC_FRAME_SIZE                  3u
#define DLC_S_FRAME_SIZE                4u
#define DLC_I_FRAME_SIZE                4u
#define DLC_FRMR_INFO_SIZE              5u

/* net/inc/nbfconst.h */
#define DSAP_NETBIOS_OVER_LLC           0xF0u
#define NETBIOS_NAME_LENGTH             16u
#define NETBIOS_SESSION_LIMIT           254u
#define MAX_USER_PACKET_DATA            1500u
#define NBF_MAX_TSDU_SIZE               65535u
#define NBF_MAX_DATAGRAM_SIZE           512u
#define DLC_RETRIES                     8u
#define DLC_RETRANSMIT_THRESHOLD        10u
#define DLC_WINDOW_LIMIT                10u
#define DLC_SEQ_MOD                     128u

#define NETBIOS_NAME_TYPE_UNIQUE        0x00u
#define NETBIOS_NAME_TYPE_GROUP         0x01u
#define NETBIOS_NAME_TYPE_EITHER        0x02u

#define NAME_QUERY_LSN_FIND_NAME        0x00u
#define NAME_RECOGNIZED_LSN_NO_LISTENS  0x00u
#define NAME_RECOGNIZED_LSN_FIND_NAME   0x00u
#define NAME_RECOGNIZED_LSN_NO_RESOURCE 0xFFu

#define STATUS_QUERY_REQUEST_TYPE_PRE21 0x00u
#define STATUS_QUERY_REQUEST_TYPE_FIRST 0x01u
#define STATUS_RESPONSE_PRE21           0x00u
#define STATUS_RESPONSE_FIRST           0x01u

#define DFM_OPTIONS_RECEIVE_CONTINUE    0x01u
#define DFM_OPTIONS_NO_ACK              0x02u
#define DFM_OPTIONS_RESYNCH             0x04u
#define DFM_OPTIONS_ACK_INCLUDED        0x08u

#define DOL_OPTIONS_RESYNCH             0x01u
#define DOL_OPTIONS_NO_ACK              0x02u
#define DOL_OPTIONS_ACK_W_DATA_ALLOWED  0x04u
#define DOL_OPTIONS_ACK_INCLUDED        0x08u

#define SESSION_CONFIRM_OPTIONS_20      0x01u
#define SESSION_CONFIRM_NO_ACK          0x80u
#define SESSION_END_REASON_HANGUP       0x0000u
#define SESSION_END_REASON_ABEND        0x0001u
#define SESSION_INIT_OPTIONS_20         0x01u
#define SESSION_INIT_OPTIONS_LF         0x0Eu
#define SESSION_INIT_NO_ACK             0x80u
#define NO_RECEIVE_PARTIAL_NO_ACK       0x02u

/* net/netbeui/sys/nbftypes.h */
#define LINK_STATE_ADM                  1u
#define LINK_STATE_READY                2u
#define LINK_STATE_BUSY                 3u
#define LINK_STATE_CONNECTING           4u
#define LINK_STATE_W_POLL               5u
#define LINK_STATE_W_FINAL              6u
#define LINK_STATE_W_DISC_RSP           7u

/* net/netbeui/sys/nbfmac.h */
#define ETHERNET_HEADER_LENGTH          14u
#define ETHERNET_PACKET_LENGTH          1514u
#define MAX_MAC_HEADER_LENGTH           32u
#define MAX_SOURCE_ROUTING              18u

/* DLC frame class return codes */
#define DLC_CLASS_INVALID               0u
#define DLC_CLASS_I_FRAME               1u
#define DLC_CLASS_S_FRAME               2u
#define DLC_CLASS_U_FRAME               3u

/* Link state machine output actions */
#define LINK_ACTION_NONE                0u
#define LINK_ACTION_SEND_SABME          1u
#define LINK_ACTION_SEND_UA             2u
#define LINK_ACTION_SEND_DM             3u
#define LINK_ACTION_SEND_DISC           4u
#define LINK_ACTION_SEND_RR_CMD_P       5u
#define LINK_ACTION_SEND_RR_RSP_F       6u
#define LINK_ACTION_SEND_REJ            7u
#define LINK_ACTION_SEND_FRMR           8u
#define LINK_ACTION_STOP_LINK           9u
#define LINK_ACTION_RESET_LINK          10u
#define LINK_ACTION_DELIVER_IFRAME      11u
#define LINK_ACTION_RESEND_QUEUE        12u

/* Link table field IDs */
#define LINK_FIELD_STATE                0u
#define LINK_FIELD_BUSY                 1u
#define LINK_FIELD_NEXT_SEND            2u
#define LINK_FIELD_NEXT_RECV            3u
#define LINK_FIELD_LAST_ACK             4u
#define LINK_FIELD_WINDOW               5u
#define LINK_FIELD_MAX_WINDOW           6u
#define LINK_FIELD_RETRIES              7u
#define LINK_FIELD_TX_FRAMES            8u
#define LINK_FIELD_RX_FRAMES            9u
#define LINK_FIELD_RETRANSMITS          10u
#define LINK_FIELD_FRMR_COUNT           11u
#define LINK_FIELD_LAST_ACTION          12u

/* Statistics indices */
#define NBF_STAT_FRAMES_BUILT           0u
#define NBF_STAT_FRAMES_PARSED          1u
#define NBF_STAT_PARSE_ERRORS           2u
#define NBF_STAT_DLC_I_FRAMES           3u
#define NBF_STAT_DLC_S_FRAMES           4u
#define NBF_STAT_DLC_U_FRAMES           5u
#define NBF_STAT_LINK_RESETS            6u
#define NBF_STAT_INVALID_NR             7u
#define NBF_STAT_OUT_OF_SEQ             8u
#define NBF_STAT_FRMR_RX                9u
#define NBF_STAT_COUNT                  10u

/* Static buffers (avoid exceeding 64 KiB wasm32 stack) */
#define NBF_BUF_SIZE                    4096u
#define NBF_OUT_SIZE                    256u
#define NBF_MAX_LINKS                   16u

typedef struct _NBF_LINK_STATE {
    uint32_t state;
    uint32_t link_busy;
    uint32_t next_send;
    uint32_t next_recv;
    uint32_t last_ack_received;
    uint32_t window_size;
    uint32_t max_window_size;
    uint32_t send_retries;
    uint32_t tx_frames;
    uint32_t rx_frames;
    uint32_t retransmits;
    uint32_t frmr_count;
    uint32_t last_action;
} NBF_LINK_STATE;

static uint8_t g_nbf_buf[NBF_BUF_SIZE];
static uint8_t g_nbf_out[NBF_OUT_SIZE];
static NBF_LINK_STATE g_nbf_links[NBF_MAX_LINKS];
static uint32_t g_nbf_stats[NBF_STAT_COUNT];

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no libc memcpy/memset)                  */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_le16(const uint8_t *p) {
    return ((uint32_t)p[0]) | ((uint32_t)p[1] << 8);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_nbf_common(
    uint8_t *out,
    uint32_t hdr_len,
    uint32_t cmd,
    uint32_t data1,
    uint32_t data2_lo,
    uint32_t data2_hi,
    uint32_t tx_corr,
    uint32_t resp_corr
) {
    /*
     * NT 5.1 wire format (net/inc/nbfhdrs.h):
     *   [0..1] Length (LE16)
     *   [2..3] Signature = {0xFF, 0xEF} (LE16 0xEFFF)
     *   [4]    Command (NBF_CMD_*)
     *   [5]    Data1
     *   [6]    Data2Low
     *   [7]    Data2High
     *   [8..9] TransmitCorrelator (LE16)
     *   [10..11] ResponseCorrelator (LE16)
     */
    write_le16(&out[0], hdr_len);
    write_le16(&out[2], NETBIOS_SIGNATURE);
    out[4] = (uint8_t)(cmd & 0xFFu);
    out[5] = (uint8_t)(data1 & 0xFFu);
    out[6] = (uint8_t)(data2_lo & 0xFFu);
    out[7] = (uint8_t)(data2_hi & 0xFFu);
    write_le16(&out[8], tx_corr);
    write_le16(&out[10], resp_corr);
    g_nbf_stats[NBF_STAT_FRAMES_BUILT] += 1u;
}

static void reset_link_counters(NBF_LINK_STATE *lk) {
    lk->next_send = 0u;
    lk->next_recv = 0u;
    lk->last_ack_received = 0u;
    lk->link_busy = 0u;
    lk->send_retries = DLC_RETRIES;
    if (lk->max_window_size == 0u) {
        lk->max_window_size = DLC_WINDOW_LIMIT;
    }
    lk->window_size = lk->max_window_size;
}

static uint32_t nr_in_window(uint32_t last_ack, uint32_t next_send, uint32_t nr) {
    /*
     * Exact mod-128 window test from net/netbeui/sys/dlc.c NbfProcessSFrame:
     * Valid N(R) lies in [LastAckReceived, NextSend] modulo 128.
     */
    nr &= 0x7Fu;
    if (next_send >= last_ack) {
        if (nr < last_ack || nr > next_send) {
            return 0u;
        }
    } else {
        if (nr < last_ack && nr > next_send) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t in_flight_count(uint32_t last_ack, uint32_t next_send) {
    return (next_send - last_ack) & 0x7Fu;
}

/* ------------------------------------------------------------------ */
/* Scratch buffer and reset exports                                   */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nbf_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_nbf_buf;
}

WASM_EXPORT uint32_t nbf_get_buf_size(void) {
    return NBF_BUF_SIZE;
}

WASM_EXPORT uint32_t nbf_get_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_nbf_out;
}

WASM_EXPORT uint32_t nbf_get_out_size(void) {
    return NBF_OUT_SIZE;
}

WASM_EXPORT uint32_t nbf_get_stats_ptr(void) {
    return (uint32_t)(uintptr_t)g_nbf_stats;
}

WASM_EXPORT uint32_t nbf_get_stat(uint32_t stat_id) {
    if (stat_id >= NBF_STAT_COUNT) {
        return 0u;
    }
    return g_nbf_stats[stat_id];
}

WASM_EXPORT uint32_t nbf_reset_all(void) {
    uint32_t i;
    zero_bytes(g_nbf_buf, NBF_BUF_SIZE);
    zero_bytes(g_nbf_out, NBF_OUT_SIZE);
    for (i = 0u; i < NBF_STAT_COUNT; i++) {
        g_nbf_stats[i] = 0u;
    }
    for (i = 0u; i < NBF_MAX_LINKS; i++) {
        g_nbf_links[i].state = LINK_STATE_ADM;
        g_nbf_links[i].link_busy = 0u;
        g_nbf_links[i].next_send = 0u;
        g_nbf_links[i].next_recv = 0u;
        g_nbf_links[i].last_ack_received = 0u;
        g_nbf_links[i].window_size = DLC_WINDOW_LIMIT;
        g_nbf_links[i].max_window_size = DLC_WINDOW_LIMIT;
        g_nbf_links[i].send_retries = DLC_RETRIES;
        g_nbf_links[i].tx_frames = 0u;
        g_nbf_links[i].rx_frames = 0u;
        g_nbf_links[i].retransmits = 0u;
        g_nbf_links[i].frmr_count = 0u;
        g_nbf_links[i].last_action = LINK_ACTION_NONE;
    }
    return 1u;
}

/* ------------------------------------------------------------------ */
/* Command metadata helpers (net/inc/nbfhdrs.h)                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nbf_cmd_is_connectionless(uint32_t cmd) {
    switch (cmd & 0xFFu) {
        case NBF_CMD_ADD_GROUP_NAME_QUERY:
        case NBF_CMD_ADD_NAME_QUERY:
        case NBF_CMD_NAME_IN_CONFLICT:
        case NBF_CMD_STATUS_QUERY:
        case NBF_CMD_TERMINATE_TRACE:
        case NBF_CMD_DATAGRAM:
        case NBF_CMD_DATAGRAM_BROADCAST:
        case NBF_CMD_NAME_QUERY:
        case NBF_CMD_ADD_NAME_RESPONSE:
        case NBF_CMD_NAME_RECOGNIZED:
        case NBF_CMD_STATUS_RESPONSE:
        case NBF_CMD_TERMINATE_TRACE2:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t nbf_cmd_is_connection_oriented(uint32_t cmd) {
    switch (cmd & 0xFFu) {
        case NBF_CMD_DATA_ACK:
        case NBF_CMD_DATA_FIRST_MIDDLE:
        case NBF_CMD_DATA_ONLY_LAST:
        case NBF_CMD_SESSION_CONFIRM:
        case NBF_CMD_SESSION_END:
        case NBF_CMD_SESSION_INITIALIZE:
        case NBF_CMD_NO_RECEIVE:
        case NBF_CMD_RECEIVE_OUTSTANDING:
        case NBF_CMD_RECEIVE_CONTINUE:
        case NBF_CMD_SESSION_ALIVE:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t nbf_cmd_header_length(uint32_t cmd) {
    if (nbf_cmd_is_connectionless(cmd)) {
        return NBF_HDR_CONNECTIONLESS_SIZE;
    }
    if (nbf_cmd_is_connection_oriented(cmd)) {
        return NBF_HDR_CONNECTION_SIZE;
    }
    return 0u;
}

WASM_EXPORT uint32_t nbf_is_valid_signature(uint32_t buf_ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    if (buf == (const uint8_t *)0 || len < 4u) {
        return 0u;
    }
    return (read_le16(&buf[2]) == NETBIOS_SIGNATURE) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* IEEE 802.2 LLC / DLC header builders and classifier (nbfhdrs.h)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nbf_build_dlc_ui_header(uint32_t out_ptr) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* NbfBuildUIFrameHeader in net/inc/nbfhdrs.h */
    out[0] = DSAP_NETBIOS_OVER_LLC;
    out[1] = DSAP_NETBIOS_OVER_LLC;
    out[2] = DLC_CMD_UI;
    return DLC_FRAME_SIZE;
}

WASM_EXPORT uint32_t nbf_build_dlc_s_header(
    uint32_t out_ptr,
    uint32_t cmd,
    uint32_t rcv_seq,
    uint32_t pf,
    uint32_t is_response
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    out[0] = DSAP_NETBIOS_OVER_LLC;
    out[1] = (uint8_t)(DSAP_NETBIOS_OVER_LLC | (is_response ? DLC_SSAP_RESPONSE : 0u));
    out[2] = (uint8_t)(cmd & 0xFFu);
    out[3] = (uint8_t)(((rcv_seq & 0x7Fu) << 1) | (pf ? DLC_S_PF : 0u));
    return DLC_S_FRAME_SIZE;
}

WASM_EXPORT uint32_t nbf_build_dlc_i_header(
    uint32_t out_ptr,
    uint32_t send_seq,
    uint32_t rcv_seq,
    uint32_t pf,
    uint32_t is_response
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    out[0] = DSAP_NETBIOS_OVER_LLC;
    out[1] = (uint8_t)(DSAP_NETBIOS_OVER_LLC | (is_response ? DLC_SSAP_RESPONSE : 0u));
    out[2] = (uint8_t)((send_seq & 0x7Fu) << 1);
    out[3] = (uint8_t)(((rcv_seq & 0x7Fu) << 1) | (pf ? DLC_I_PF : 0u));
    return DLC_I_FRAME_SIZE;
}

WASM_EXPORT uint32_t nbf_build_dlc_u_header(
    uint32_t out_ptr,
    uint32_t cmd,
    uint32_t pf,
    uint32_t is_response
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    out[0] = DSAP_NETBIOS_OVER_LLC;
    out[1] = (uint8_t)(DSAP_NETBIOS_OVER_LLC | (is_response ? DLC_SSAP_RESPONSE : 0u));
    out[2] = (uint8_t)((cmd & ~DLC_U_PF) | (pf ? DLC_U_PF : 0u));
    return DLC_FRAME_SIZE;
}

/*
 * nbf_classify_dlc_frame writes 10 bytes to g_nbf_out:
 *   [0] class (0=invalid, 1=I, 2=S, 3=U)
 *   [1] dsap
 *   [2] ssap
 *   [3] is_response (ssap & DLC_SSAP_RESPONSE)
 *   [4] is_netbios_sap (dsap == 0xF0 and (ssap & 0xFE) == 0xF0)
 *   [5] cmd (0 for I-frame, base cmd without P/F for U-frame, raw byte for S-frame)
 *   [6] pf (poll/final bit)
 *   [7] ns (send seq for I-frame, else 0)
 *   [8] nr (recv seq for I/S-frame, else 0)
 *   [9] header_size (3 or 4)
 */
WASM_EXPORT uint32_t nbf_classify_dlc_frame(uint32_t buf_ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t dsap, ssap, b1, is_resp, is_nb;

    zero_bytes(g_nbf_out, 16u);
    if (buf == (const uint8_t *)0 || len < DLC_FRAME_SIZE) {
        g_nbf_stats[NBF_STAT_PARSE_ERRORS] += 1u;
        return DLC_CLASS_INVALID;
    }

    dsap = buf[0];
    ssap = buf[1];
    b1 = buf[2];
    is_resp = (ssap & DLC_SSAP_RESPONSE) ? 1u : 0u;
    is_nb = ((dsap & DLC_DSAP_MASK) == DSAP_NETBIOS_OVER_LLC &&
             (ssap & DLC_SSAP_MASK) == DSAP_NETBIOS_OVER_LLC) ? 1u : 0u;

    g_nbf_out[1] = (uint8_t)dsap;
    g_nbf_out[2] = (uint8_t)ssap;
    g_nbf_out[3] = (uint8_t)is_resp;
    g_nbf_out[4] = (uint8_t)is_nb;

    if ((b1 & DLC_I_INDICATOR) == 0u) {
        /* I-frame: 4 bytes */
        if (len < DLC_I_FRAME_SIZE) {
            g_nbf_stats[NBF_STAT_PARSE_ERRORS] += 1u;
            return DLC_CLASS_INVALID;
        }
        g_nbf_out[0] = DLC_CLASS_I_FRAME;
        g_nbf_out[5] = 0u;
        g_nbf_out[6] = (uint8_t)((buf[3] & DLC_I_PF) ? 1u : 0u);
        g_nbf_out[7] = (uint8_t)(b1 >> 1);
        g_nbf_out[8] = (uint8_t)(buf[3] >> 1);
        g_nbf_out[9] = DLC_I_FRAME_SIZE;
        g_nbf_stats[NBF_STAT_DLC_I_FRAMES] += 1u;
        return DLC_CLASS_I_FRAME;
    }

    if ((b1 & DLC_U_INDICATOR) == DLC_U_INDICATOR) {
        /* U-frame: 3 bytes */
        g_nbf_out[0] = DLC_CLASS_U_FRAME;
        g_nbf_out[5] = (uint8_t)(b1 & ~DLC_U_PF);
        g_nbf_out[6] = (uint8_t)((b1 & DLC_U_PF) ? 1u : 0u);
        g_nbf_out[7] = 0u;
        g_nbf_out[8] = 0u;
        g_nbf_out[9] = DLC_FRAME_SIZE;
        g_nbf_stats[NBF_STAT_DLC_U_FRAMES] += 1u;
        return DLC_CLASS_U_FRAME;
    }

    /* S-frame: 4 bytes */
    if (len < DLC_S_FRAME_SIZE) {
        g_nbf_stats[NBF_STAT_PARSE_ERRORS] += 1u;
        return DLC_CLASS_INVALID;
    }
    g_nbf_out[0] = DLC_CLASS_S_FRAME;
    g_nbf_out[5] = (uint8_t)(b1 & 0x0Fu);
    g_nbf_out[6] = (uint8_t)((buf[3] & DLC_S_PF) ? 1u : 0u);
    g_nbf_out[7] = 0u;
    g_nbf_out[8] = (uint8_t)(buf[3] >> 1);
    g_nbf_out[9] = DLC_S_FRAME_SIZE;
    g_nbf_stats[NBF_STAT_DLC_S_FRAMES] += 1u;
    return DLC_CLASS_S_FRAME;
}

/* ------------------------------------------------------------------ */
/* NBF frame builders (net/netbeui/sys/framecon.c)                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nbf_build_add_name_query(
    uint32_t out_ptr,
    uint32_t correlator,
    uint32_t name_ptr,
    uint32_t is_group
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *name = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t cmd = is_group ? NBF_CMD_ADD_GROUP_NAME_QUERY : NBF_CMD_ADD_NAME_QUERY;
    if (out == (uint8_t *)0 || name == (const uint8_t *)0) {
        return 0u;
    }
    write_nbf_common(out, NBF_HDR_CONNECTIONLESS_SIZE, cmd, 0u, 0u, 0u, correlator, 0u);
    zero_bytes(&out[12], NETBIOS_NAME_LENGTH);
    copy_bytes(&out[28], name, NETBIOS_NAME_LENGTH);
    return NBF_HDR_CONNECTIONLESS_SIZE;
}

WASM_EXPORT uint32_t nbf_build_name_query(
    uint32_t out_ptr,
    uint32_t name_type,
    uint32_t lsn,
    uint32_t correlator,
    uint32_t src_name_ptr,
    uint32_t dst_name_ptr
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_name_ptr;
    const uint8_t *dst = (const uint8_t *)(uintptr_t)dst_name_ptr;
    if (out == (uint8_t *)0 || src == (const uint8_t *)0 || dst == (const uint8_t *)0) {
        return 0u;
    }
    /* ConstructNameQuery in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTIONLESS_SIZE, NBF_CMD_NAME_QUERY,
                     0u, lsn, name_type, 0u, correlator);
    copy_bytes(&out[12], dst, NETBIOS_NAME_LENGTH);
    copy_bytes(&out[28], src, NETBIOS_NAME_LENGTH);
    return NBF_HDR_CONNECTIONLESS_SIZE;
}

WASM_EXPORT uint32_t nbf_build_add_name_response(
    uint32_t out_ptr,
    uint32_t name_type,
    uint32_t correlator,
    uint32_t name_ptr
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *name = (const uint8_t *)(uintptr_t)name_ptr;
    if (out == (uint8_t *)0 || name == (const uint8_t *)0) {
        return 0u;
    }
    /* ConstructAddNameResponse in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTIONLESS_SIZE, NBF_CMD_ADD_NAME_RESPONSE,
                     0u, name_type, 0u, correlator, 0u);
    copy_bytes(&out[12], name, NETBIOS_NAME_LENGTH);
    copy_bytes(&out[28], name, NETBIOS_NAME_LENGTH);
    return NBF_HDR_CONNECTIONLESS_SIZE;
}

WASM_EXPORT uint32_t nbf_build_name_recognized(
    uint32_t out_ptr,
    uint32_t name_type,
    uint32_t lsn,
    uint32_t query_corr,
    uint32_t resp_corr,
    uint32_t src_name_ptr,
    uint32_t dst_name_ptr
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_name_ptr;
    const uint8_t *dst = (const uint8_t *)(uintptr_t)dst_name_ptr;
    if (out == (uint8_t *)0 || src == (const uint8_t *)0 || dst == (const uint8_t *)0) {
        return 0u;
    }
    /* ConstructNameRecognized in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTIONLESS_SIZE, NBF_CMD_NAME_RECOGNIZED,
                     0u, lsn, name_type, query_corr, resp_corr);
    copy_bytes(&out[12], dst, NETBIOS_NAME_LENGTH);
    copy_bytes(&out[28], src, NETBIOS_NAME_LENGTH);
    return NBF_HDR_CONNECTIONLESS_SIZE;
}

WASM_EXPORT uint32_t nbf_build_datagram(
    uint32_t out_ptr,
    uint32_t is_broadcast,
    uint32_t dst_name_ptr,
    uint32_t src_name_ptr
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *dst = (const uint8_t *)(uintptr_t)dst_name_ptr;
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_name_ptr;
    uint32_t cmd = is_broadcast ? NBF_CMD_DATAGRAM_BROADCAST : NBF_CMD_DATAGRAM;
    if (out == (uint8_t *)0 || src == (const uint8_t *)0) {
        return 0u;
    }
    write_nbf_common(out, NBF_HDR_CONNECTIONLESS_SIZE, cmd, 0u, 0u, 0u, 0u, 0u);
    if (is_broadcast || dst == (const uint8_t *)0) {
        zero_bytes(&out[12], NETBIOS_NAME_LENGTH);
    } else {
        copy_bytes(&out[12], dst, NETBIOS_NAME_LENGTH);
    }
    copy_bytes(&out[28], src, NETBIOS_NAME_LENGTH);
    return NBF_HDR_CONNECTIONLESS_SIZE;
}

WASM_EXPORT uint32_t nbf_build_data_ack(
    uint32_t out_ptr,
    uint32_t tx_corr,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructDataAck in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_DATA_ACK,
                     0u, 0u, 0u, tx_corr, 0u);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_data_first_middle(
    uint32_t out_ptr,
    uint32_t options,
    uint32_t tx_corr,
    uint32_t resp_corr,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* NBF_CMD_DATA_FIRST_MIDDLE header layout (nbfhdrs.h, nbfconst.h DFM_OPTIONS_*) */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_DATA_FIRST_MIDDLE,
                     0u, options, 0u, tx_corr, resp_corr);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_data_only_last(
    uint32_t out_ptr,
    uint32_t resynched,
    uint32_t resp_corr,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructDataOnlyLast in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_DATA_ONLY_LAST,
                     0u, resynched ? 1u : 0u, 0u, 0u, resp_corr);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_session_init(
    uint32_t out_ptr,
    uint32_t options,
    uint32_t max_buf_size,
    uint32_t nr_corr,
    uint32_t resp_corr,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructSessionInitialize in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_SESSION_INITIALIZE,
                     options, max_buf_size & 0xFFu, (max_buf_size >> 8) & 0xFFu,
                     nr_corr, resp_corr);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_session_confirm(
    uint32_t out_ptr,
    uint32_t options,
    uint32_t max_buf_size,
    uint32_t tx_corr,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructSessionConfirm in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_SESSION_CONFIRM,
                     options, max_buf_size & 0xFFu, (max_buf_size >> 8) & 0xFFu,
                     tx_corr, 0u);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_session_end(
    uint32_t out_ptr,
    uint32_t reason,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructSessionEnd in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_SESSION_END,
                     0u, reason & 0xFFu, (reason >> 8) & 0xFFu, 0u, 0u);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_no_receive(
    uint32_t out_ptr,
    uint32_t options,
    uint32_t bytes_accepted,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t d1 = (options == NO_RECEIVE_PARTIAL_NO_ACK) ? NO_RECEIVE_PARTIAL_NO_ACK : 0u;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructNoReceive in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_NO_RECEIVE,
                     d1, bytes_accepted & 0xFFu, (bytes_accepted >> 8) & 0xFFu, 0u, 0u);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_receive_outstanding(
    uint32_t out_ptr,
    uint32_t bytes_accepted,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructReceiveOutstanding in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_RECEIVE_OUTSTANDING,
                     0u, bytes_accepted & 0xFFu, (bytes_accepted >> 8) & 0xFFu, 0u, 0u);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_receive_continue(
    uint32_t out_ptr,
    uint32_t tx_corr,
    uint32_t local_sn,
    uint32_t remote_sn
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructReceiveContinue in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_RECEIVE_CONTINUE,
                     0u, 0u, 0u, tx_corr, 0u);
    out[12] = (uint8_t)(remote_sn & 0xFFu);
    out[13] = (uint8_t)(local_sn & 0xFFu);
    return NBF_HDR_CONNECTION_SIZE;
}

WASM_EXPORT uint32_t nbf_build_session_alive(uint32_t out_ptr) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0) {
        return 0u;
    }
    /* ConstructSessionAlive in framecon.c */
    write_nbf_common(out, NBF_HDR_CONNECTION_SIZE, NBF_CMD_SESSION_ALIVE,
                     0u, 0u, 0u, 0u, 0u);
    out[12] = 0u;
    out[13] = 0u;
    return NBF_HDR_CONNECTION_SIZE;
}

/* ------------------------------------------------------------------ */
/* NBF header parser (net/inc/nbfhdrs.h, iframes.c)                   */
/* ------------------------------------------------------------------ */

/*
 * Parses a raw NBF frame header at buf_ptr (length len) into g_nbf_out:
 *   [0..1]   header_len (LE16)
 *   [2]      command (NBF_CMD_*)
 *   [3]      data1
 *   [4..5]   data2 (LE16)
 *   [6..7]   tx_corr (LE16)
 *   [8..9]   resp_corr (LE16)
 *   [10]     is_connection_oriented (1=CO, 0=CL)
 *   [11]     reserved (0)
 *   For CO (header_len == 14):
 *     [12]   dst_session_num
 *     [13]   src_session_num
 *   For CL (header_len == 44):
 *     [12..27] dst_name (16 bytes)
 *     [28..43] src_name (16 bytes)
 * Returns parsed header length on success, 0 on error.
 */
WASM_EXPORT uint32_t nbf_parse_frame_header(uint32_t buf_ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t hdr_len, sig, cmd, expected_len, is_co;

    zero_bytes(g_nbf_out, 48u);
    if (buf == (const uint8_t *)0 || len < NBF_HDR_CONNECTION_SIZE) {
        g_nbf_stats[NBF_STAT_PARSE_ERRORS] += 1u;
        return 0u;
    }

    hdr_len = read_le16(&buf[0]);
    sig = read_le16(&buf[2]);
    cmd = buf[4];

    if (sig != NETBIOS_SIGNATURE) {
        g_nbf_stats[NBF_STAT_PARSE_ERRORS] += 1u;
        return 0u;
    }

    expected_len = nbf_cmd_header_length(cmd);
    if (expected_len == 0u || hdr_len != expected_len || len < hdr_len) {
        g_nbf_stats[NBF_STAT_PARSE_ERRORS] += 1u;
        return 0u;
    }

    is_co = (expected_len == NBF_HDR_CONNECTION_SIZE) ? 1u : 0u;
    write_le16(&g_nbf_out[0], hdr_len);
    g_nbf_out[2] = (uint8_t)cmd;
    g_nbf_out[3] = buf[5];
    g_nbf_out[4] = buf[6];
    g_nbf_out[5] = buf[7];
    g_nbf_out[6] = buf[8];
    g_nbf_out[7] = buf[9];
    g_nbf_out[8] = buf[10];
    g_nbf_out[9] = buf[11];
    g_nbf_out[10] = (uint8_t)is_co;
    g_nbf_out[11] = 0u;

    if (is_co) {
        g_nbf_out[12] = buf[12];
        g_nbf_out[13] = buf[13];
    } else {
        copy_bytes(&g_nbf_out[12], &buf[12], NETBIOS_NAME_LENGTH);
        copy_bytes(&g_nbf_out[28], &buf[28], NETBIOS_NAME_LENGTH);
    }

    g_nbf_stats[NBF_STAT_FRAMES_PARSED] += 1u;
    return hdr_len;
}

/* ------------------------------------------------------------------ */
/* IEEE 802.2 LLC / DLC link state machine (dlc.c, nbftypes.h)        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nbf_link_init(uint32_t slot, uint32_t max_window) {
    NBF_LINK_STATE *lk;
    if (slot >= NBF_MAX_LINKS) {
        return 0u;
    }
    if (max_window == 0u) {
        max_window = DLC_WINDOW_LIMIT;
    } else if (max_window > 127u) {
        max_window = 127u;
    }
    lk = &g_nbf_links[slot];
    lk->state = LINK_STATE_ADM;
    lk->link_busy = 0u;
    lk->next_send = 0u;
    lk->next_recv = 0u;
    lk->last_ack_received = 0u;
    lk->max_window_size = max_window;
    lk->window_size = max_window;
    lk->send_retries = DLC_RETRIES;
    lk->tx_frames = 0u;
    lk->rx_frames = 0u;
    lk->retransmits = 0u;
    lk->frmr_count = 0u;
    lk->last_action = LINK_ACTION_NONE;
    return 1u;
}

WASM_EXPORT uint32_t nbf_link_get_state(uint32_t slot) {
    if (slot >= NBF_MAX_LINKS) {
        return 0u;
    }
    return g_nbf_links[slot].state;
}

WASM_EXPORT uint32_t nbf_link_get_field(uint32_t slot, uint32_t field_id) {
    const NBF_LINK_STATE *lk;
    if (slot >= NBF_MAX_LINKS) {
        return 0u;
    }
    lk = &g_nbf_links[slot];
    switch (field_id) {
        case LINK_FIELD_STATE:       return lk->state;
        case LINK_FIELD_BUSY:        return lk->link_busy;
        case LINK_FIELD_NEXT_SEND:   return lk->next_send;
        case LINK_FIELD_NEXT_RECV:   return lk->next_recv;
        case LINK_FIELD_LAST_ACK:    return lk->last_ack_received;
        case LINK_FIELD_WINDOW:      return lk->window_size;
        case LINK_FIELD_MAX_WINDOW:  return lk->max_window_size;
        case LINK_FIELD_RETRIES:     return lk->send_retries;
        case LINK_FIELD_TX_FRAMES:   return lk->tx_frames;
        case LINK_FIELD_RX_FRAMES:   return lk->rx_frames;
        case LINK_FIELD_RETRANSMITS: return lk->retransmits;
        case LINK_FIELD_FRMR_COUNT:  return lk->frmr_count;
        case LINK_FIELD_LAST_ACTION: return lk->last_action;
        default:                     return 0u;
    }
}

WASM_EXPORT uint32_t nbf_link_connect(uint32_t slot) {
    NBF_LINK_STATE *lk;
    if (slot >= NBF_MAX_LINKS) {
        return LINK_ACTION_NONE;
    }
    lk = &g_nbf_links[slot];
    if (lk->state != LINK_STATE_ADM) {
        return LINK_ACTION_NONE;
    }
    reset_link_counters(lk);
    lk->state = LINK_STATE_CONNECTING;
    lk->last_action = LINK_ACTION_SEND_SABME;
    lk->tx_frames += 1u;
    return LINK_ACTION_SEND_SABME;
}

WASM_EXPORT uint32_t nbf_link_disconnect(uint32_t slot) {
    NBF_LINK_STATE *lk;
    if (slot >= NBF_MAX_LINKS) {
        return LINK_ACTION_NONE;
    }
    lk = &g_nbf_links[slot];
    if (lk->state == LINK_STATE_ADM || lk->state == LINK_STATE_W_DISC_RSP) {
        return LINK_ACTION_NONE;
    }
    lk->state = LINK_STATE_W_DISC_RSP;
    lk->last_action = LINK_ACTION_SEND_DISC;
    lk->tx_frames += 1u;
    return LINK_ACTION_SEND_DISC;
}

WASM_EXPORT uint32_t nbf_link_in_window(uint32_t slot, uint32_t nr) {
    if (slot >= NBF_MAX_LINKS) {
        return 0u;
    }
    return nr_in_window(g_nbf_links[slot].last_ack_received,
                        g_nbf_links[slot].next_send, nr);
}

WASM_EXPORT uint32_t nbf_link_record_send(uint32_t slot) {
    NBF_LINK_STATE *lk;
    uint32_t seq;
    if (slot >= NBF_MAX_LINKS) {
        return 0xFFFFFFFFu;
    }
    lk = &g_nbf_links[slot];
    if (lk->state != LINK_STATE_READY || lk->link_busy) {
        return 0xFFFFFFFFu;
    }
    if (in_flight_count(lk->last_ack_received, lk->next_send) >= lk->window_size) {
        return 0xFFFFFFFFu;
    }
    seq = lk->next_send;
    lk->next_send = (lk->next_send + 1u) & 0x7Fu;
    lk->tx_frames += 1u;
    return seq;
}

WASM_EXPORT uint32_t nbf_link_step_dlc(
    uint32_t slot,
    uint32_t frame_class,
    uint32_t cmd_or_ns,
    uint32_t rcv_seq,
    uint32_t is_command,
    uint32_t pf
) {
    NBF_LINK_STATE *lk;
    uint32_t action = LINK_ACTION_NONE;
    uint32_t nr = rcv_seq & 0x7Fu;

    if (slot >= NBF_MAX_LINKS) {
        return LINK_ACTION_NONE;
    }
    lk = &g_nbf_links[slot];
    lk->rx_frames += 1u;

    if (frame_class == DLC_CLASS_U_FRAME) {
        uint32_t cmd = cmd_or_ns & ~DLC_U_PF;
        if (cmd == DLC_CMD_SABME && is_command) {
            /* NbfProcessSabme in net/netbeui/sys/dlc.c */
            lk->link_busy = 0u;
            switch (lk->state) {
                case LINK_STATE_ADM:
                case LINK_STATE_CONNECTING:
                    reset_link_counters(lk);
                    lk->state = LINK_STATE_W_POLL;
                    action = LINK_ACTION_SEND_UA;
                    break;
                case LINK_STATE_W_POLL:
                    /* Duplicate SABME while waiting initial RR-c/p: ignore. */
                    action = LINK_ACTION_NONE;
                    break;
                case LINK_STATE_READY:
                case LINK_STATE_BUSY:
                case LINK_STATE_W_FINAL:
                    reset_link_counters(lk);
                    lk->state = LINK_STATE_W_POLL;
                    g_nbf_stats[NBF_STAT_LINK_RESETS] += 1u;
                    action = LINK_ACTION_SEND_UA;
                    break;
                case LINK_STATE_W_DISC_RSP:
                    action = LINK_ACTION_SEND_DM;
                    break;
                default:
                    action = LINK_ACTION_NONE;
                    break;
            }
        } else if (cmd == DLC_CMD_UA && !is_command) {
            /* NbfProcessUa in net/netbeui/sys/dlc.c */
            lk->link_busy = 0u;
            switch (lk->state) {
                case LINK_STATE_ADM:
                    action = LINK_ACTION_SEND_DM;
                    break;
                case LINK_STATE_CONNECTING:
                    lk->state = LINK_STATE_W_FINAL;
                    lk->send_retries = DLC_RETRIES;
                    action = LINK_ACTION_SEND_RR_CMD_P;
                    break;
                case LINK_STATE_W_DISC_RSP:
                    lk->state = LINK_STATE_ADM;
                    reset_link_counters(lk);
                    action = LINK_ACTION_STOP_LINK;
                    break;
                default:
                    action = LINK_ACTION_NONE;
                    break;
            }
        } else if (cmd == DLC_CMD_DISC && is_command) {
            /* NbfProcessDisc in net/netbeui/sys/dlc.c */
            if (lk->state == LINK_STATE_ADM) {
                action = LINK_ACTION_SEND_DM;
            } else {
                lk->state = LINK_STATE_ADM;
                reset_link_counters(lk);
                action = LINK_ACTION_SEND_UA;
            }
        } else if (cmd == DLC_CMD_DM && !is_command) {
            /* NbfProcessDm in net/netbeui/sys/dlc.c */
            if (lk->state != LINK_STATE_ADM) {
                lk->state = LINK_STATE_ADM;
                reset_link_counters(lk);
                action = LINK_ACTION_STOP_LINK;
            }
        } else if (cmd == DLC_CMD_FRMR && !is_command) {
            /* NbfProcessFrmr in net/netbeui/sys/dlc.c */
            lk->frmr_count += 1u;
            g_nbf_stats[NBF_STAT_FRMR_RX] += 1u;
            if (lk->state == LINK_STATE_ADM) {
                action = LINK_ACTION_SEND_DM;
            } else {
                reset_link_counters(lk);
                lk->state = LINK_STATE_CONNECTING;
                action = LINK_ACTION_SEND_SABME;
            }
        }
    } else if (frame_class == DLC_CLASS_S_FRAME) {
        /* NbfProcessSFrame in net/netbeui/sys/dlc.c */
        uint32_t cmd = cmd_or_ns & 0x0Fu;
        lk->link_busy = (cmd == DLC_CMD_RNR) ? 1u : 0u;

        switch (lk->state) {
            case LINK_STATE_ADM:
                action = LINK_ACTION_SEND_DM;
                break;
            case LINK_STATE_W_POLL:
                if (is_command && pf) {
                    lk->state = LINK_STATE_READY;
                    action = LINK_ACTION_SEND_RR_RSP_F;
                }
                break;
            case LINK_STATE_W_FINAL:
                if (!is_command && pf) {
                    lk->state = LINK_STATE_READY;
                    action = LINK_ACTION_NONE;
                }
                break;
            case LINK_STATE_READY:
            case LINK_STATE_BUSY:
                if (!nr_in_window(lk->last_ack_received, lk->next_send, nr)) {
                    g_nbf_stats[NBF_STAT_INVALID_NR] += 1u;
                    action = LINK_ACTION_NONE;
                    break;
                }
                lk->last_ack_received = nr;
                if (cmd == DLC_CMD_REJ) {
                    lk->next_send = nr;
                    lk->retransmits += 1u;
                    action = LINK_ACTION_RESEND_QUEUE;
                } else if (is_command && pf) {
                    action = LINK_ACTION_SEND_RR_RSP_F;
                } else {
                    action = LINK_ACTION_NONE;
                }
                break;
            default:
                action = LINK_ACTION_NONE;
                break;
        }
    } else if (frame_class == DLC_CLASS_I_FRAME) {
        uint32_t ns = cmd_or_ns & 0x7Fu;
        if (lk->state == LINK_STATE_ADM) {
            action = LINK_ACTION_SEND_DM;
        } else if (lk->state == LINK_STATE_READY || lk->state == LINK_STATE_W_POLL) {
            if (lk->state == LINK_STATE_W_POLL) {
                lk->state = LINK_STATE_READY;
            }
            if (!nr_in_window(lk->last_ack_received, lk->next_send, nr)) {
                g_nbf_stats[NBF_STAT_INVALID_NR] += 1u;
                action = LINK_ACTION_SEND_FRMR;
            } else {
                lk->last_ack_received = nr;
                if (ns == lk->next_recv) {
                    lk->next_recv = (lk->next_recv + 1u) & 0x7Fu;
                    action = LINK_ACTION_DELIVER_IFRAME;
                } else {
                    g_nbf_stats[NBF_STAT_OUT_OF_SEQ] += 1u;
                    action = LINK_ACTION_SEND_REJ;
                }
            }
        }
    }

    lk->last_action = action;
    return action;
}
