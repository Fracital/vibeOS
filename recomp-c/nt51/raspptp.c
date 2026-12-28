/*
 * nt51-raspptp.c - Windows XP SP1 PPTP Miniport Driver (raspptp.sys)
 * Freestanding C->WASM port of RFC 2637 PPTP control header codec/validator,
 * Enhanced GRE header codec/validator, control/call state machines, and
 * wrap-safe GRE sliding sequence/ack tracking with integer RTT/RTO estimation.
 *
 * Source references (NT 5.1 XPSP1, net/rras/ndis/raspptp/common/):
 *   protocol.h - GRE_HEADER, GRE_PROTOCOL_TYPE (0x880B), PPTP_TCP_PORT (1723),
 *                PPTP_IP_GRE_PROTOCOL (47), PPTP_MAGIC_COOKIE (0x1A2B3C4D),
 *                PPTP_PROTOCOL_VERSION_1_00 (0x100), PPTP_RECV_WINDOW (64),
 *                PPTP_PACKET_TYPE, PPTP_MESSAGE_TYPE (1..15), PPTP_HEADER,
 *                and control message packet structs.
 *   raspptp.h  - CONTROL_STATE, CALL_STATE, PPTP_MESSAGE_TIMEOUT_DEFAULT (30),
 *                PPTP_ECHO_TIMEOUT_DEFAULT (60).
 *   control.c  - PptpMessageLength_v1[NUM_MESSAGE_TYPES] expected lengths.
 *   call.c     - CallReceiveDatagramCallback GRE header validation rules.
 *
 * ABI notes:
 *   All exported integer parameters use uint32_t to avoid wasm32 signext i8.
 *   Large buffers are static (64 KiB wasm32 stack limit).
 *   No libc calls, no memcpy/memset struct copies, no 64-bit multiplies.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 raspptp protocol.h constants                                */
/* ------------------------------------------------------------------ */

#define PPTP_TCP_PORT                    1723u
#define PPTP_IP_GRE_PROTOCOL             47u
#define PPTP_PROTOCOL_VERSION_1_00       0x0100u
#define PPTP_MAGIC_COOKIE                0x1A2B3C4Du
#define PPTP_RECV_WINDOW                 64u
#define PPTP_HEADER_LEN                  12u

/* PPTP_PACKET_TYPE (protocol.h) */
#define PPTP_CONTROL_MESSAGE             1u

/* PPTP_MESSAGE_TYPE (protocol.h) */
#define CONTROL_START_REQUEST            1u
#define CONTROL_START_REPLY              2u
#define CONTROL_STOP_REQUEST             3u
#define CONTROL_STOP_REPLY               4u
#define CONTROL_ECHO_REQUEST             5u
#define CONTROL_ECHO_REPLY               6u
#define CALL_OUT_REQUEST                 7u
#define CALL_OUT_REPLY                   8u
#define CALL_IN_REQUEST                  9u
#define CALL_IN_REPLY                    10u
#define CALL_IN_CONNECTED                11u
#define CALL_CLEAR_REQUEST               12u
#define CALL_DISCONNECT_NOTIFY           13u
#define WAN_ERROR_NOTIFY                 14u
#define SET_LINK_INFO                    15u
#define NUM_MESSAGE_TYPES                16u

/* GRE_HEADER (protocol.h) */
#define GRE_HEADER_BASE_LEN              8u
#define GRE_PROTOCOL_TYPE                0x880Bu
#define GRE_VERSION_PPTP                 1u

/* Byte 0 bits (network order): [C:1][R:1][K:1][S:1][s:1][Recur:3] */
#define GRE_FLAG_C                       0x80u
#define GRE_FLAG_R                       0x40u
#define GRE_FLAG_K                       0x20u
#define GRE_FLAG_S                       0x10u
#define GRE_FLAG_STRICT                  0x08u
#define GRE_MASK_RECUR                   0x07u

/* Byte 1 bits (network order): [A:1][Flags:4][Ver:3] */
#define GRE_FLAG_A                       0x80u
#define GRE_MASK_FLAGS                   0x78u
#define GRE_MASK_VER                     0x07u

/* Error codes */
#define PPTP_ERR_NULL                    (-1)
#define PPTP_ERR_BUF_LEN                 (-2)
#define PPTP_ERR_MSG_TYPE                (-3)
#define PPTP_ERR_COOKIE                  (-4)
#define PPTP_ERR_CTRL_TYPE               (-5)
#define PPTP_ERR_LENGTH                  (-6)
#define PPTP_ERR_RESERVED                (-7)
#define PPTP_ERR_GRE_FLAGS               (-8)
#define PPTP_ERR_GRE_VERSION             (-9)
#define PPTP_ERR_GRE_PROTOCOL            (-10)
#define PPTP_ERR_GRE_TRUNCATED           (-11)
#define PPTP_ERR_INVALID_EVENT           (-12)

/* RFC 2637 Control Connection FSM states */
#define PPTP_CTL_STATE_IDLE              0u
#define PPTP_CTL_STATE_WAIT_CTL_REPLY    1u
#define PPTP_CTL_STATE_ESTABLISHED       2u
#define PPTP_CTL_STATE_WAIT_STOP_REPLY   3u

/* Control Connection FSM events */
#define PPTP_CTL_EVT_SEND_START_REQ      1u
#define PPTP_CTL_EVT_RECV_START_REPLY_OK 2u
#define PPTP_CTL_EVT_RECV_START_REPLY_ERR 3u
#define PPTP_CTL_EVT_RECV_START_REQ      4u
#define PPTP_CTL_EVT_SEND_STOP_REQ       5u
#define PPTP_CTL_EVT_RECV_STOP_REPLY     6u
#define PPTP_CTL_EVT_RECV_STOP_REQ       7u
#define PPTP_CTL_EVT_TIMEOUT             8u
#define PPTP_CTL_EVT_ECHO                9u

/* RFC 2637 Call FSM states */
#define PPTP_CALL_STATE_IDLE             0u
#define PPTP_CALL_STATE_WAIT_REPLY       1u
#define PPTP_CALL_STATE_ESTABLISHED      2u
#define PPTP_CALL_STATE_WAIT_DISCONN     3u

/* Call FSM events */
#define PPTP_CALL_EVT_SEND_OUT_REQ       1u
#define PPTP_CALL_EVT_RECV_OUT_REPLY_OK  2u
#define PPTP_CALL_EVT_RECV_OUT_REPLY_ERR 3u
#define PPTP_CALL_EVT_RECV_IN_REQ        4u
#define PPTP_CALL_EVT_RECV_IN_CONNECTED  5u
#define PPTP_CALL_EVT_SEND_CLEAR_REQ     6u
#define PPTP_CALL_EVT_RECV_DISCONN_NOTIFY 7u
#define PPTP_CALL_EVT_TIMEOUT            8u

/* GRE RX classification codes */
#define GRE_RX_ACK_ONLY                  0u
#define GRE_RX_IN_ORDER                  1u
#define GRE_RX_GAP_FORWARD               2u
#define GRE_RX_DUPLICATE                 3u
#define GRE_RX_REORDER                   4u
#define GRE_RX_OUT_OF_WINDOW             5u

/* RTT / RTO bounds (milliseconds) */
#define PPTP_RTO_INIT_MS                 1000u
#define PPTP_RTO_MIN_MS                  100u
#define PPTP_RTO_MAX_MS                  3000u

/* Scratch buffer for JS callers */
#define PPTP_WORK_BUF_SIZE               256u

/* ------------------------------------------------------------------ */
/* Exact v1 control message lengths (control.c: PptpMessageLength_v1) */
/* ------------------------------------------------------------------ */

static const uint32_t g_msg_len_v1[NUM_MESSAGE_TYPES] = {
    0u,   /* 0: invalid */
    156u, /* 1: CONTROL_START_REQUEST (sizeof PPTP_CONTROL_START_PACKET) */
    156u, /* 2: CONTROL_START_REPLY */
    16u,  /* 3: CONTROL_STOP_REQUEST (sizeof PPTP_CONTROL_STOP_PACKET) */
    16u,  /* 4: CONTROL_STOP_REPLY */
    16u,  /* 5: CONTROL_ECHO_REQUEST (sizeof PPTP_CONTROL_ECHO_REQUEST_PACKET) */
    20u,  /* 6: CONTROL_ECHO_REPLY (sizeof PPTP_CONTROL_ECHO_REPLY_PACKET) */
    168u, /* 7: CALL_OUT_REQUEST (sizeof PPTP_CALL_OUT_REQUEST_PACKET) */
    32u,  /* 8: CALL_OUT_REPLY (sizeof PPTP_CALL_OUT_REPLY_PACKET) */
    220u, /* 9: CALL_IN_REQUEST (sizeof PPTP_CALL_IN_REQUEST_PACKET) */
    24u,  /* 10: CALL_IN_REPLY (sizeof PPTP_CALL_IN_REPLY_PACKET) */
    28u,  /* 11: CALL_IN_CONNECTED (sizeof PPTP_CALL_IN_CONNECT_PACKET) */
    16u,  /* 12: CALL_CLEAR_REQUEST (sizeof PPTP_CALL_CLEAR_REQUEST_PACKET) */
    148u, /* 13: CALL_DISCONNECT_NOTIFY (sizeof PPTP_CALL_DISCONNECT_NOTIFY_PACKET) */
    40u,  /* 14: WAN_ERROR_NOTIFY (sizeof PPTP_WAN_ERROR_NOTIFY_PACKET) */
    24u   /* 15: SET_LINK_INFO (sizeof PPTP_SET_LINK_INFO_PACKET) */
};

/* ------------------------------------------------------------------ */
/* Static module state                                                */
/* ------------------------------------------------------------------ */

static uint8_t g_work_buf[PPTP_WORK_BUF_SIZE];

/* Last decoded PPTP Control header */
static uint32_t g_ctrl_length;
static uint32_t g_ctrl_msg_type;
static uint32_t g_ctrl_cookie;
static uint32_t g_ctrl_ctrl_type;
static uint32_t g_ctrl_reserved;

/* Last decoded Enhanced GRE header */
static uint32_t g_gre_header_len;
static uint32_t g_gre_flags_byte;
static uint32_t g_gre_ver_byte;
static uint32_t g_gre_protocol;
static uint32_t g_gre_payload_len;
static uint32_t g_gre_call_id;
static uint32_t g_gre_has_seq;
static uint32_t g_gre_seq_num;
static uint32_t g_gre_has_ack;
static uint32_t g_gre_ack_num;

/* Control connection and call FSM state */
static uint32_t g_ctl_state = PPTP_CTL_STATE_IDLE;
static uint32_t g_ctl_transitions;
static uint32_t g_call_state = PPTP_CALL_STATE_IDLE;
static uint32_t g_call_transitions;

/* GRE sliding sequence/ack and RTT estimator state */
static uint32_t g_next_tx_seq;
static uint32_t g_expected_rx_seq;
static uint32_t g_last_rx_seq;
static uint32_t g_rx_seen;
static uint32_t g_last_ack;
static uint32_t g_window = PPTP_RECV_WINDOW;
static uint32_t g_dups;
static uint32_t g_reorders;
static uint32_t g_gaps;
static uint32_t g_drops;

static uint32_t g_pending_tx_valid;
static uint32_t g_pending_tx_seq;
static uint32_t g_pending_tx_time_ms;
static uint32_t g_rtt_initialized;
static uint32_t g_srtt_ms;
static uint32_t g_rttvar_ms;
static uint32_t g_rto_ms = PPTP_RTO_INIT_MS;

/* ------------------------------------------------------------------ */
/* Big-endian helpers (no unaligned casts, no libc)                   */
/* ------------------------------------------------------------------ */

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFu);
    p[1] = (uint8_t)((v >> 16) & 0xFFu);
    p[2] = (uint8_t)((v >> 8) & 0xFFu);
    p[3] = (uint8_t)(v & 0xFFu);
}

/* ------------------------------------------------------------------ */
/* Static work buffer accessors                                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint8_t *pptp_get_work_buf(void) {
    return g_work_buf;
}

WASM_EXPORT uint32_t pptp_get_work_buf_size(void) {
    return PPTP_WORK_BUF_SIZE;
}

/* ------------------------------------------------------------------ */
/* 1. RFC 2637 PPTP Control Message header (12B big-endian)           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t pptp_ctrl_expected_length(uint32_t ctrl_type) {
    if (ctrl_type == 0u || ctrl_type >= NUM_MESSAGE_TYPES) {
        return 0u;
    }
    return g_msg_len_v1[ctrl_type];
}

WASM_EXPORT int32_t pptp_ctrl_encode(
    uint8_t *buf,
    uint32_t buf_len,
    uint32_t length,
    uint32_t ctrl_type,
    uint32_t reserved
) {
    if (!buf) {
        return PPTP_ERR_NULL;
    }
    if (buf_len < PPTP_HEADER_LEN) {
        return PPTP_ERR_BUF_LEN;
    }
    if (ctrl_type < CONTROL_START_REQUEST || ctrl_type >= NUM_MESSAGE_TYPES) {
        return PPTP_ERR_CTRL_TYPE;
    }
    if (length < PPTP_HEADER_LEN || length > 0xFFFFu) {
        return PPTP_ERR_LENGTH;
    }
    if (reserved > 0xFFFFu) {
        return PPTP_ERR_RESERVED;
    }

    write_be16(buf + 0, length);
    write_be16(buf + 2, PPTP_CONTROL_MESSAGE);
    write_be32(buf + 4, PPTP_MAGIC_COOKIE);
    write_be16(buf + 8, ctrl_type);
    write_be16(buf + 10, reserved);
    return (int32_t)PPTP_HEADER_LEN;
}

WASM_EXPORT int32_t pptp_ctrl_decode(const uint8_t *buf, uint32_t buf_len) {
    uint32_t length;
    uint32_t msg_type;
    uint32_t cookie;
    uint32_t ctrl_type;
    uint32_t reserved;
    uint32_t expected;

    if (!buf) {
        return PPTP_ERR_NULL;
    }
    if (buf_len < PPTP_HEADER_LEN) {
        return PPTP_ERR_BUF_LEN;
    }

    length = read_be16(buf + 0);
    msg_type = read_be16(buf + 2);
    cookie = read_be32(buf + 4);
    ctrl_type = read_be16(buf + 8);
    reserved = read_be16(buf + 10);

    if (msg_type != PPTP_CONTROL_MESSAGE) {
        return PPTP_ERR_MSG_TYPE;
    }
    if (cookie != PPTP_MAGIC_COOKIE) {
        return PPTP_ERR_COOKIE;
    }
    if (ctrl_type < CONTROL_START_REQUEST || ctrl_type >= NUM_MESSAGE_TYPES) {
        return PPTP_ERR_CTRL_TYPE;
    }
    expected = g_msg_len_v1[ctrl_type];
    if (length != expected) {
        return PPTP_ERR_LENGTH;
    }
    if (reserved != 0u) {
        return PPTP_ERR_RESERVED;
    }

    g_ctrl_length = length;
    g_ctrl_msg_type = msg_type;
    g_ctrl_cookie = cookie;
    g_ctrl_ctrl_type = ctrl_type;
    g_ctrl_reserved = reserved;
    return (int32_t)PPTP_HEADER_LEN;
}

WASM_EXPORT int32_t pptp_ctrl_validate(const uint8_t *buf, uint32_t buf_len) {
    int32_t rc = pptp_ctrl_decode(buf, buf_len);
    if (rc < 0) {
        return rc;
    }
    if (buf_len < g_ctrl_length) {
        return PPTP_ERR_BUF_LEN;
    }
    return 0;
}

WASM_EXPORT uint32_t pptp_ctrl_get_length(void)    { return g_ctrl_length; }
WASM_EXPORT uint32_t pptp_ctrl_get_msg_type(void)  { return g_ctrl_msg_type; }
WASM_EXPORT uint32_t pptp_ctrl_get_cookie(void)    { return g_ctrl_cookie; }
WASM_EXPORT uint32_t pptp_ctrl_get_ctrl_type(void) { return g_ctrl_ctrl_type; }
WASM_EXPORT uint32_t pptp_ctrl_get_reserved(void)  { return g_ctrl_reserved; }

/* ------------------------------------------------------------------ */
/* 2. Enhanced GRE header (RFC 2637, protocol.h & call.c)             */
/* ------------------------------------------------------------------ */

WASM_EXPORT int32_t pptp_gre_encode(
    uint8_t *buf,
    uint32_t buf_len,
    uint32_t payload_len,
    uint32_t call_id,
    uint32_t has_seq,
    uint32_t seq_num,
    uint32_t has_ack,
    uint32_t ack_num
) {
    uint32_t hdr_len;
    uint32_t off;
    uint8_t b0;
    uint8_t b1;

    if (!buf) {
        return PPTP_ERR_NULL;
    }
    if (payload_len > 0xFFFFu || call_id > 0xFFFFu) {
        return PPTP_ERR_LENGTH;
    }

    hdr_len = GRE_HEADER_BASE_LEN +
              (has_seq ? 4u : 0u) +
              (has_ack ? 4u : 0u);
    if (buf_len < hdr_len) {
        return PPTP_ERR_BUF_LEN;
    }

    /* C=0, R=0, K=1, S=(has_seq!=0), s=0, Recur=0 */
    b0 = (uint8_t)(GRE_FLAG_K | (has_seq ? GRE_FLAG_S : 0u));
    /* A=(has_ack!=0), Flags=0, Ver=1 */
    b1 = (uint8_t)((has_ack ? GRE_FLAG_A : 0u) | GRE_VERSION_PPTP);

    buf[0] = b0;
    buf[1] = b1;
    write_be16(buf + 2, GRE_PROTOCOL_TYPE);
    write_be16(buf + 4, payload_len);
    write_be16(buf + 6, call_id);

    off = GRE_HEADER_BASE_LEN;
    if (has_seq) {
        write_be32(buf + off, seq_num);
        off += 4u;
    }
    if (has_ack) {
        write_be32(buf + off, ack_num);
        off += 4u;
    }
    return (int32_t)off;
}

WASM_EXPORT int32_t pptp_gre_decode(const uint8_t *buf, uint32_t buf_len) {
    uint8_t b0;
    uint8_t b1;
    uint32_t has_seq;
    uint32_t has_ack;
    uint32_t proto;
    uint32_t payload_len;
    uint32_t call_id;
    uint32_t hdr_len;
    uint32_t off;
    uint32_t seq_num = 0u;
    uint32_t ack_num = 0u;

    if (!buf) {
        return PPTP_ERR_NULL;
    }
    if (buf_len < GRE_HEADER_BASE_LEN) {
        return PPTP_ERR_BUF_LEN;
    }

    b0 = buf[0];
    b1 = buf[1];

    /* Match call.c:955-961 checks strictly */
    if ((b0 & (GRE_FLAG_C | GRE_FLAG_R | GRE_FLAG_STRICT | GRE_MASK_RECUR)) != 0u) {
        return PPTP_ERR_GRE_FLAGS;
    }
    if ((b0 & GRE_FLAG_K) == 0u) {
        return PPTP_ERR_GRE_FLAGS;
    }
    if ((b1 & GRE_MASK_FLAGS) != 0u) {
        return PPTP_ERR_GRE_FLAGS;
    }
    if ((b1 & GRE_MASK_VER) != GRE_VERSION_PPTP) {
        return PPTP_ERR_GRE_VERSION;
    }

    proto = read_be16(buf + 2);
    if (proto != GRE_PROTOCOL_TYPE) {
        return PPTP_ERR_GRE_PROTOCOL;
    }

    has_seq = (b0 & GRE_FLAG_S) ? 1u : 0u;
    has_ack = (b1 & GRE_FLAG_A) ? 1u : 0u;
    hdr_len = GRE_HEADER_BASE_LEN + (has_seq ? 4u : 0u) + (has_ack ? 4u : 0u);
    if (buf_len < hdr_len) {
        return PPTP_ERR_BUF_LEN;
    }

    payload_len = read_be16(buf + 4);
    call_id = read_be16(buf + 6);
    if (payload_len > (buf_len - hdr_len)) {
        return PPTP_ERR_GRE_TRUNCATED;
    }

    off = GRE_HEADER_BASE_LEN;
    if (has_seq) {
        seq_num = read_be32(buf + off);
        off += 4u;
    }
    if (has_ack) {
        ack_num = read_be32(buf + off);
        off += 4u;
    }

    g_gre_header_len = hdr_len;
    g_gre_flags_byte = b0;
    g_gre_ver_byte = b1;
    g_gre_protocol = proto;
    g_gre_payload_len = payload_len;
    g_gre_call_id = call_id;
    g_gre_has_seq = has_seq;
    g_gre_seq_num = seq_num;
    g_gre_has_ack = has_ack;
    g_gre_ack_num = ack_num;
    return (int32_t)hdr_len;
}

WASM_EXPORT uint32_t pptp_gre_get_header_len(void)  { return g_gre_header_len; }
WASM_EXPORT uint32_t pptp_gre_get_flags_byte(void)  { return g_gre_flags_byte; }
WASM_EXPORT uint32_t pptp_gre_get_ver_byte(void)    { return g_gre_ver_byte; }
WASM_EXPORT uint32_t pptp_gre_get_protocol(void)    { return g_gre_protocol; }
WASM_EXPORT uint32_t pptp_gre_get_payload_len(void) { return g_gre_payload_len; }
WASM_EXPORT uint32_t pptp_gre_get_call_id(void)     { return g_gre_call_id; }
WASM_EXPORT uint32_t pptp_gre_get_has_seq(void)     { return g_gre_has_seq; }
WASM_EXPORT uint32_t pptp_gre_get_seq_num(void)     { return g_gre_seq_num; }
WASM_EXPORT uint32_t pptp_gre_get_has_ack(void)     { return g_gre_has_ack; }
WASM_EXPORT uint32_t pptp_gre_get_ack_num(void)     { return g_gre_ack_num; }

/* ------------------------------------------------------------------ */
/* 3. PPTP Control Connection FSM (RFC 2637)                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT void pptp_ctl_fsm_reset(void) {
    g_ctl_state = PPTP_CTL_STATE_IDLE;
    g_ctl_transitions = 0u;
}

WASM_EXPORT uint32_t pptp_ctl_fsm_get_state(void) {
    return g_ctl_state;
}

WASM_EXPORT uint32_t pptp_ctl_fsm_get_transitions(void) {
    return g_ctl_transitions;
}

WASM_EXPORT int32_t pptp_ctl_fsm_step(uint32_t event) {
    uint32_t next = g_ctl_state;

    switch (g_ctl_state) {
    case PPTP_CTL_STATE_IDLE:
        if (event == PPTP_CTL_EVT_SEND_START_REQ) {
            next = PPTP_CTL_STATE_WAIT_CTL_REPLY;
        } else if (event == PPTP_CTL_EVT_RECV_START_REQ) {
            next = PPTP_CTL_STATE_ESTABLISHED;
        } else {
            return PPTP_ERR_INVALID_EVENT;
        }
        break;

    case PPTP_CTL_STATE_WAIT_CTL_REPLY:
        if (event == PPTP_CTL_EVT_RECV_START_REPLY_OK) {
            next = PPTP_CTL_STATE_ESTABLISHED;
        } else if (event == PPTP_CTL_EVT_RECV_START_REPLY_ERR ||
                   event == PPTP_CTL_EVT_RECV_STOP_REQ ||
                   event == PPTP_CTL_EVT_TIMEOUT) {
            next = PPTP_CTL_STATE_IDLE;
        } else if (event == PPTP_CTL_EVT_SEND_STOP_REQ) {
            next = PPTP_CTL_STATE_WAIT_STOP_REPLY;
        } else {
            return PPTP_ERR_INVALID_EVENT;
        }
        break;

    case PPTP_CTL_STATE_ESTABLISHED:
        if (event == PPTP_CTL_EVT_SEND_STOP_REQ) {
            next = PPTP_CTL_STATE_WAIT_STOP_REPLY;
        } else if (event == PPTP_CTL_EVT_RECV_STOP_REQ) {
            next = PPTP_CTL_STATE_IDLE;
        } else if (event == PPTP_CTL_EVT_ECHO) {
            next = PPTP_CTL_STATE_ESTABLISHED;
        } else {
            return PPTP_ERR_INVALID_EVENT;
        }
        break;

    case PPTP_CTL_STATE_WAIT_STOP_REPLY:
        if (event == PPTP_CTL_EVT_RECV_STOP_REPLY ||
            event == PPTP_CTL_EVT_RECV_STOP_REQ ||
            event == PPTP_CTL_EVT_TIMEOUT) {
            next = PPTP_CTL_STATE_IDLE;
        } else {
            return PPTP_ERR_INVALID_EVENT;
        }
        break;

    default:
        g_ctl_state = PPTP_CTL_STATE_IDLE;
        return PPTP_ERR_INVALID_EVENT;
    }

    g_ctl_state = next;
    g_ctl_transitions++;
    return (int32_t)g_ctl_state;
}

/* ------------------------------------------------------------------ */
/* 4. PPTP Call FSM (RFC 2637)                                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT void pptp_call_fsm_reset(void) {
    g_call_state = PPTP_CALL_STATE_IDLE;
    g_call_transitions = 0u;
}

WASM_EXPORT uint32_t pptp_call_fsm_get_state(void) {
    return g_call_state;
}

WASM_EXPORT uint32_t pptp_call_fsm_get_transitions(void) {
    return g_call_transitions;
}

WASM_EXPORT int32_t pptp_call_fsm_step(uint32_t event) {
    uint32_t next = g_call_state;

    switch (g_call_state) {
    case PPTP_CALL_STATE_IDLE:
        if (event == PPTP_CALL_EVT_SEND_OUT_REQ ||
            event == PPTP_CALL_EVT_RECV_IN_REQ) {
            next = PPTP_CALL_STATE_WAIT_REPLY;
        } else {
            return PPTP_ERR_INVALID_EVENT;
        }
        break;

    case PPTP_CALL_STATE_WAIT_REPLY:
        if (event == PPTP_CALL_EVT_RECV_OUT_REPLY_OK ||
            event == PPTP_CALL_EVT_RECV_IN_CONNECTED) {
            next = PPTP_CALL_STATE_ESTABLISHED;
        } else if (event == PPTP_CALL_EVT_RECV_OUT_REPLY_ERR ||
                   event == PPTP_CALL_EVT_RECV_DISCONN_NOTIFY ||
                   event == PPTP_CALL_EVT_TIMEOUT) {
            next = PPTP_CALL_STATE_IDLE;
        } else if (event == PPTP_CALL_EVT_SEND_CLEAR_REQ) {
            next = PPTP_CALL_STATE_WAIT_DISCONN;
        } else {
            return PPTP_ERR_INVALID_EVENT;
        }
        break;

    case PPTP_CALL_STATE_ESTABLISHED:
        if (event == PPTP_CALL_EVT_SEND_CLEAR_REQ) {
            next = PPTP_CALL_STATE_WAIT_DISCONN;
        } else if (event == PPTP_CALL_EVT_RECV_DISCONN_NOTIFY) {
            next = PPTP_CALL_STATE_IDLE;
        } else {
            return PPTP_ERR_INVALID_EVENT;
        }
        break;

    case PPTP_CALL_STATE_WAIT_DISCONN:
        if (event == PPTP_CALL_EVT_RECV_DISCONN_NOTIFY ||
            event == PPTP_CALL_EVT_TIMEOUT) {
            next = PPTP_CALL_STATE_IDLE;
        } else {
            return PPTP_ERR_INVALID_EVENT;
        }
        break;

    default:
        g_call_state = PPTP_CALL_STATE_IDLE;
        return PPTP_ERR_INVALID_EVENT;
    }

    g_call_state = next;
    g_call_transitions++;
    return (int32_t)g_call_state;
}

/* ------------------------------------------------------------------ */
/* 5. GRE sliding sequence/ack tracking & RTT/RTO estimator           */
/* ------------------------------------------------------------------ */

static int32_t seq_diff(uint32_t a, uint32_t b) {
    return (int32_t)(a - b);
}

static void update_rtt(uint32_t sample_ms) {
    int32_t delta;
    uint32_t abs_delta;
    uint32_t rto;

    if (!g_rtt_initialized) {
        g_srtt_ms = sample_ms;
        g_rttvar_ms = sample_ms >> 1;
        g_rtt_initialized = 1u;
    } else {
        delta = (int32_t)sample_ms - (int32_t)g_srtt_ms;
        abs_delta = (delta < 0) ? (uint32_t)(-delta) : (uint32_t)delta;
        g_rttvar_ms = (g_rttvar_ms * 3u + abs_delta) >> 2;
        g_srtt_ms = (g_srtt_ms * 7u + sample_ms) >> 3;
    }

    rto = g_srtt_ms + (g_rttvar_ms << 2);
    if (rto < PPTP_RTO_MIN_MS) {
        rto = PPTP_RTO_MIN_MS;
    } else if (rto > PPTP_RTO_MAX_MS) {
        rto = PPTP_RTO_MAX_MS;
    }
    g_rto_ms = rto;
}

WASM_EXPORT void pptp_gre_track_reset(
    uint32_t init_tx_seq,
    uint32_t init_rx_seq,
    uint32_t window
) {
    g_next_tx_seq = init_tx_seq;
    g_expected_rx_seq = init_rx_seq;
    g_last_rx_seq = init_rx_seq - 1u;
    g_rx_seen = 0u;
    g_last_ack = init_tx_seq - 1u;
    g_window = (window == 0u) ? PPTP_RECV_WINDOW : window;
    g_dups = 0u;
    g_reorders = 0u;
    g_gaps = 0u;
    g_drops = 0u;

    g_pending_tx_valid = 0u;
    g_pending_tx_seq = 0u;
    g_pending_tx_time_ms = 0u;
    g_rtt_initialized = 0u;
    g_srtt_ms = 0u;
    g_rttvar_ms = 0u;
    g_rto_ms = PPTP_RTO_INIT_MS;
}

WASM_EXPORT int32_t pptp_gre_seq_cmp(uint32_t a, uint32_t b) {
    int32_t d = seq_diff(a, b);
    if (d < 0) return -1;
    if (d > 0) return 1;
    return 0;
}

WASM_EXPORT uint32_t pptp_gre_track_tx(uint32_t now_ms) {
    uint32_t assigned = g_next_tx_seq;
    g_next_tx_seq++;
    if (!g_pending_tx_valid) {
        g_pending_tx_valid = 1u;
        g_pending_tx_seq = assigned;
        g_pending_tx_time_ms = now_ms;
    }
    return assigned;
}

WASM_EXPORT uint32_t pptp_gre_track_rx(
    uint32_t seq,
    uint32_t has_seq,
    uint32_t ack,
    uint32_t has_ack,
    uint32_t now_ms
) {
    int32_t diff;
    uint32_t sample;

    if (has_ack) {
        if (seq_diff(ack, g_last_ack) > 0) {
            g_last_ack = ack;
        }
        if (g_pending_tx_valid && seq_diff(ack, g_pending_tx_seq) >= 0) {
            sample = now_ms - g_pending_tx_time_ms;
            update_rtt(sample);
            g_pending_tx_valid = 0u;
        }
    }

    if (!has_seq) {
        return GRE_RX_ACK_ONLY;
    }

    diff = seq_diff(seq, g_expected_rx_seq);
    if (diff == 0) {
        g_rx_seen = 1u;
        g_last_rx_seq = seq;
        g_expected_rx_seq = seq + 1u;
        return GRE_RX_IN_ORDER;
    }

    if (diff > 0) {
        if ((uint32_t)diff <= g_window) {
            g_rx_seen = 1u;
            g_gaps += (uint32_t)diff;
            g_last_rx_seq = seq;
            g_expected_rx_seq = seq + 1u;
            return GRE_RX_GAP_FORWARD;
        }
        g_drops++;
        return GRE_RX_OUT_OF_WINDOW;
    }

    /* diff < 0: duplicate or reordered old sequence */
    if (g_rx_seen && seq == g_last_rx_seq) {
        g_dups++;
        return GRE_RX_DUPLICATE;
    }
    g_reorders++;
    return GRE_RX_REORDER;
}

WASM_EXPORT uint32_t pptp_gre_track_get_expected_rx(void) { return g_expected_rx_seq; }
WASM_EXPORT uint32_t pptp_gre_track_get_last_rx(void)     { return g_last_rx_seq; }
WASM_EXPORT uint32_t pptp_gre_track_get_last_ack(void)    { return g_last_ack; }
WASM_EXPORT uint32_t pptp_gre_track_get_next_tx(void)     { return g_next_tx_seq; }
WASM_EXPORT uint32_t pptp_gre_track_get_dups(void)        { return g_dups; }
WASM_EXPORT uint32_t pptp_gre_track_get_reorders(void)    { return g_reorders; }
WASM_EXPORT uint32_t pptp_gre_track_get_gaps(void)        { return g_gaps; }
WASM_EXPORT uint32_t pptp_gre_track_get_drops(void)       { return g_drops; }
WASM_EXPORT uint32_t pptp_gre_track_get_srtt(void)        { return g_srtt_ms; }
WASM_EXPORT uint32_t pptp_gre_track_get_rttvar(void)      { return g_rttvar_ms; }
WASM_EXPORT uint32_t pptp_gre_track_get_rto(void)         { return g_rto_ms; }
