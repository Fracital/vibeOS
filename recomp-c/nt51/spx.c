/*
 * spx.c - Windows XP SP1 NWLink SPX Driver (nwlnkspx.sys)
 * Freestanding C->WASM port of the 12-byte SPX header, 14-byte SPX-II
 * extended header, connection FSM, wrap-safe 16-bit sliding-window math,
 * and watchdog / retransmit backoff helpers.
 *
 * Source references (NT 5.1 XPSP1, net/nwlink/spx/):
 *   spxpkt.h   - IPXSPX_HDR, SPX_PKT_TYPE, SPX_CC_*, SPX2_DT_*, SPX_NEG_*
 *   spxconn.h  - SPX_CONNFILE_*, SPX_SEND_*, SPX_DISC_*, SPX_T1_MIN,
 *                MAX_RETRY_DELAY, DEFAULT_WINDOW_SIZE, MAX_WINDOW_SIZE,
 *                UNSIGNED_BETWEEN_WITH_WRAP, UNSIGNED_GREATER_WITH_WRAP,
 *                SPX_SET_ACKNUM
 *   spxsend.c  - SpxSendComplete, SPX_SENDPKT_* state transitions
 *   spxrecv.c  - packet validation, ack/alloc update, disconnect handling
 *   spxtimer.h - SPX_TIMER_FACTOR, SPX_MS_TO_TICKS
 *   spxutils.h - big-endian GETSHORT2SHORT / PUTSHORT2SHORT wire order
 *   spxreg.h   - CONFIG_KEEPALIVE_COUNT, CONFIG_REXMIT_COUNT defaults
 *
 * All exported parameters use uint32_t to avoid wasm signext i8 issues.
 * Zero libc imports: no memcpy/memset/stack-heavy locals or 64-bit mul.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 NWLink SPX protocol constants (spxpkt.h)                    */
/* ------------------------------------------------------------------ */

#define SPX_PKT_TYPE                0x05u

#define SPX_HDR_SIZE                12u
#define SPX2_HDR_SIZE               14u
#define IPX_HDR_SIZE                30u
#define MIN_IPXSPX_HDRSIZE          42u
#define MIN_IPXSPX2_HDRSIZE         44u

/* Connection control flags (hdr_ConnCtrl, spxpkt.h) */
#define SPX_CC_XHD                  0x01u
#define SPX_CC_RES1                 0x02u
#define SPX_CC_NEG                  0x04u
#define SPX_CC_SPX2                 0x08u
#define SPX_CC_EOM                  0x10u
#define SPX_CC_ATN                  0x20u
#define SPX_CC_ACK                  0x40u
#define SPX_CC_SYS                  0x80u
#define SPX_CC_CR                   (SPX_CC_ACK | SPX_CC_SYS)

/* Data stream types (hdr_DataType, spxpkt.h) */
#define SPX2_DT_ORDREL              0xFDu
#define SPX2_DT_IDISC               0xFEu
#define SPX2_DT_IDISC_ACK           0xFFu

/* Negotiation size bounds (spxpkt.h) */
#define SPX_MAX_PACKET              576u
#define SPX_NEG_MIN                 SPX_MAX_PACKET
#define SPX_NEG_MAX                 65535u

/* Connection main states (spxconn.h) */
#define SPX_CONNFILE_ACTIVE         0x00000001u
#define SPX_CONNFILE_CONNECTING     0x00000002u
#define SPX_CONNFILE_LISTENING      0x00000003u
#define SPX_CONNFILE_DISCONN        0x00000004u

/* Simplified connection FSM states exposed to callers */
#define SPX_FSM_IDLE                0u
#define SPX_FSM_CONNECTING          1u
#define SPX_FSM_ACTIVE              2u
#define SPX_FSM_DISCONNECTING       3u
#define SPX_FSM_ABORTED             4u

/* FSM transition events */
#define SPX_EVT_NONE                0u
#define SPX_EVT_OPEN_CR             1u
#define SPX_EVT_RECV_CR_ACK         2u
#define SPX_EVT_SEND_DATA           3u
#define SPX_EVT_RECV_DATA           4u
#define SPX_EVT_SEND_DISC           5u
#define SPX_EVT_RECV_IDISC          6u
#define SPX_EVT_RECV_IDISC_ACK      7u
#define SPX_EVT_TIMEOUT_FATAL       8u
#define SPX_EVT_ABORT               9u
#define SPX_EVT_RESET               10u
#define SPX_EVT_RECV_ORDREL         11u

/* Sliding window and timer defaults (spxconn.h, spxtimer.h) */
#define SPX_T1_MIN                  200u
#define SPX_MAX_RETRY_DELAY         5000u
#define SPX_DEFAULT_WINDOW_SIZE     8u
#define SPX_MAX_WINDOW_SIZE         0x6000u
#define SPX_TIMER_FACTOR            10u
#define SPX_MS_TO_TICKS             100u
#define SPX_DEFAULT_KEEPALIVE_COUNT 8u
#define SPX_DEFAULT_REXMIT_COUNT    10u

/* Static buffers to stay well under the 64 KiB wasm32 stack limit */
#define SPX_BUF_SIZE                4096u
#define SPX_RESULT_SIZE             64u

static uint8_t g_spx_buf[SPX_BUF_SIZE];
static uint8_t g_spx_result[SPX_RESULT_SIZE];

/* Decoded header fields (populated by spx_hdr_decode / spx2_hdr_decode) */
static uint32_t g_hdr_conn_ctrl;
static uint32_t g_hdr_datatype;
static uint32_t g_hdr_src_conn_id;
static uint32_t g_hdr_dst_conn_id;
static uint32_t g_hdr_seq_num;
static uint32_t g_hdr_ack_num;
static uint32_t g_hdr_alloc_num;
static uint32_t g_hdr_neg_size;
static uint32_t g_hdr_is_spx2;

/* Connection FSM state (mirrors SPX_CONN_FILE fields in spxconn.h) */
static uint32_t g_fsm_state;
static uint32_t g_fsm_is_spx2;
static uint32_t g_fsm_local_conn_id;
static uint32_t g_fsm_rem_conn_id;
static uint32_t g_fsm_send_seq;
static uint32_t g_fsm_recv_seq;
static uint32_t g_fsm_recd_ack;
static uint32_t g_fsm_recd_alloc;
static uint32_t g_fsm_sent_alloc;
static uint32_t g_fsm_window_size;
static uint32_t g_fsm_max_pkt_size;
static uint32_t g_fsm_ordrel_recvd;

/* Watchdog / keepalive state (scf_WRetryCount, spxconn.h) */
static uint32_t g_wd_count;
static uint32_t g_wd_max;
static uint32_t g_wd_interval_ms;

/* Retransmit backoff and RTT estimator state (scf_BaseT1/AveT1/DevT1) */
static uint32_t g_rtx_count;
static uint32_t g_rtx_max;
static uint32_t g_rtx_base_t1_ms;
static uint32_t g_rtx_ave_t1_ms;
static uint32_t g_rtx_dev_t1_ms;
static uint32_t g_rtx_cur_delay_ms;

/* ------------------------------------------------------------------ */
/* Freestanding byte/endian helpers (spxutils.h)                      */
/* ------------------------------------------------------------------ */

static void spx_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t spx_get_be16(const uint8_t *p) {
    return (((uint32_t)p[0]) << 8) | ((uint32_t)p[1]);
}

static void spx_put_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static uint32_t spx_clamp_u32(uint32_t v, uint32_t lo, uint32_t hi) {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

/* ------------------------------------------------------------------ */
/* Buffer access exports                                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t spx_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_spx_buf[0];
}

WASM_EXPORT uint32_t spx_get_result_ptr(void) {
    return (uint32_t)(uintptr_t)&g_spx_result[0];
}

WASM_EXPORT uint32_t spx_buf_size(void) {
    return SPX_BUF_SIZE;
}

WASM_EXPORT void spx_clear_buf(void) {
    spx_zero_bytes(g_spx_buf, SPX_BUF_SIZE);
}

WASM_EXPORT void spx_write_byte(uint32_t offset, uint32_t val) {
    if (offset < SPX_BUF_SIZE) {
        g_spx_buf[offset] = (uint8_t)(val & 0xFFu);
    }
}

WASM_EXPORT uint32_t spx_read_byte(uint32_t offset) {
    if (offset < SPX_BUF_SIZE) {
        return (uint32_t)g_spx_buf[offset];
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* 12-byte SPX and 14-byte SPX-II header encode/decode (spxpkt.h)     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t spx_hdr_encode_at(
    uint32_t offset,
    uint32_t conn_ctrl,
    uint32_t datastream_type,
    uint32_t src_conn_id,
    uint32_t dst_conn_id,
    uint32_t seq_num,
    uint32_t ack_num,
    uint32_t alloc_num
) {
    uint8_t *p;
    if (offset > SPX_BUF_SIZE || (SPX_BUF_SIZE - offset) < SPX_HDR_SIZE) {
        return 0u;
    }
    p = &g_spx_buf[offset];
    p[0] = (uint8_t)(conn_ctrl & 0xFFu);
    p[1] = (uint8_t)(datastream_type & 0xFFu);
    spx_put_be16(&p[2], src_conn_id);
    spx_put_be16(&p[4], dst_conn_id);
    spx_put_be16(&p[6], seq_num);
    spx_put_be16(&p[8], ack_num);
    spx_put_be16(&p[10], alloc_num);
    return SPX_HDR_SIZE;
}

WASM_EXPORT uint32_t spx_hdr_encode(
    uint32_t conn_ctrl,
    uint32_t datastream_type,
    uint32_t src_conn_id,
    uint32_t dst_conn_id,
    uint32_t seq_num,
    uint32_t ack_num,
    uint32_t alloc_num
) {
    return spx_hdr_encode_at(
        0u,
        conn_ctrl,
        datastream_type,
        src_conn_id,
        dst_conn_id,
        seq_num,
        ack_num,
        alloc_num
    );
}

WASM_EXPORT uint32_t spx2_clamp_neg_size(uint32_t size) {
    return spx_clamp_u32(size, SPX_NEG_MIN, SPX_NEG_MAX);
}

WASM_EXPORT uint32_t spx2_hdr_encode_at(
    uint32_t offset,
    uint32_t conn_ctrl,
    uint32_t datastream_type,
    uint32_t src_conn_id,
    uint32_t dst_conn_id,
    uint32_t seq_num,
    uint32_t ack_num,
    uint32_t alloc_num,
    uint32_t neg_size
) {
    uint8_t *p;
    uint32_t cc;
    if (offset > SPX_BUF_SIZE || (SPX_BUF_SIZE - offset) < SPX2_HDR_SIZE) {
        return 0u;
    }
    cc = (conn_ctrl | SPX_CC_SPX2) & 0xFFu;
    p = &g_spx_buf[offset];
    p[0] = (uint8_t)cc;
    p[1] = (uint8_t)(datastream_type & 0xFFu);
    spx_put_be16(&p[2], src_conn_id);
    spx_put_be16(&p[4], dst_conn_id);
    spx_put_be16(&p[6], seq_num);
    spx_put_be16(&p[8], ack_num);
    spx_put_be16(&p[10], alloc_num);
    spx_put_be16(&p[12], neg_size);
    return SPX2_HDR_SIZE;
}

WASM_EXPORT uint32_t spx2_hdr_encode(
    uint32_t conn_ctrl,
    uint32_t datastream_type,
    uint32_t src_conn_id,
    uint32_t dst_conn_id,
    uint32_t seq_num,
    uint32_t ack_num,
    uint32_t alloc_num,
    uint32_t neg_size
) {
    return spx2_hdr_encode_at(
        0u,
        conn_ctrl,
        datastream_type,
        src_conn_id,
        dst_conn_id,
        seq_num,
        ack_num,
        alloc_num,
        neg_size
    );
}

static void spx_store_result(void) {
    spx_zero_bytes(g_spx_result, SPX_RESULT_SIZE);
    g_spx_result[0] = (uint8_t)(g_hdr_conn_ctrl & 0xFFu);
    g_spx_result[1] = (uint8_t)(g_hdr_datatype & 0xFFu);
    spx_put_be16(&g_spx_result[2], g_hdr_src_conn_id);
    spx_put_be16(&g_spx_result[4], g_hdr_dst_conn_id);
    spx_put_be16(&g_spx_result[6], g_hdr_seq_num);
    spx_put_be16(&g_spx_result[8], g_hdr_ack_num);
    spx_put_be16(&g_spx_result[10], g_hdr_alloc_num);
    spx_put_be16(&g_spx_result[12], g_hdr_neg_size);
    g_spx_result[14] = (uint8_t)(g_hdr_is_spx2 ? 1u : 0u);
}

WASM_EXPORT uint32_t spx_hdr_decode(uint32_t offset) {
    const uint8_t *p;
    if (offset > SPX_BUF_SIZE || (SPX_BUF_SIZE - offset) < SPX_HDR_SIZE) {
        return 0u;
    }
    p = &g_spx_buf[offset];
    g_hdr_conn_ctrl = (uint32_t)p[0];
    g_hdr_datatype = (uint32_t)p[1];
    g_hdr_src_conn_id = spx_get_be16(&p[2]);
    g_hdr_dst_conn_id = spx_get_be16(&p[4]);
    g_hdr_seq_num = spx_get_be16(&p[6]);
    g_hdr_ack_num = spx_get_be16(&p[8]);
    g_hdr_alloc_num = spx_get_be16(&p[10]);
    g_hdr_neg_size = 0u;
    g_hdr_is_spx2 = ((g_hdr_conn_ctrl & SPX_CC_SPX2) != 0u) ? 1u : 0u;
    spx_store_result();
    return 1u;
}

WASM_EXPORT uint32_t spx2_hdr_decode(uint32_t offset) {
    const uint8_t *p;
    if (offset > SPX_BUF_SIZE || (SPX_BUF_SIZE - offset) < SPX2_HDR_SIZE) {
        return 0u;
    }
    p = &g_spx_buf[offset];
    g_hdr_conn_ctrl = (uint32_t)p[0];
    g_hdr_datatype = (uint32_t)p[1];
    g_hdr_src_conn_id = spx_get_be16(&p[2]);
    g_hdr_dst_conn_id = spx_get_be16(&p[4]);
    g_hdr_seq_num = spx_get_be16(&p[6]);
    g_hdr_ack_num = spx_get_be16(&p[8]);
    g_hdr_alloc_num = spx_get_be16(&p[10]);
    g_hdr_neg_size = spx_get_be16(&p[12]);
    g_hdr_is_spx2 = ((g_hdr_conn_ctrl & SPX_CC_SPX2) != 0u) ? 1u : 0u;
    spx_store_result();
    return g_hdr_is_spx2 ? 1u : 2u;
}

WASM_EXPORT uint32_t spx_hdr_get_conn_ctrl(void) { return g_hdr_conn_ctrl; }
WASM_EXPORT uint32_t spx_hdr_get_datatype(void) { return g_hdr_datatype; }
WASM_EXPORT uint32_t spx_hdr_get_src_conn_id(void) { return g_hdr_src_conn_id; }
WASM_EXPORT uint32_t spx_hdr_get_dst_conn_id(void) { return g_hdr_dst_conn_id; }
WASM_EXPORT uint32_t spx_hdr_get_seq_num(void) { return g_hdr_seq_num; }
WASM_EXPORT uint32_t spx_hdr_get_ack_num(void) { return g_hdr_ack_num; }
WASM_EXPORT uint32_t spx_hdr_get_alloc_num(void) { return g_hdr_alloc_num; }
WASM_EXPORT uint32_t spx_hdr_get_neg_size(void) { return g_hdr_neg_size; }
WASM_EXPORT uint32_t spx_hdr_get_is_spx2(void) { return g_hdr_is_spx2; }

/* Connection control flag predicates (spxpkt.h) */
WASM_EXPORT uint32_t spx_cc_is_sys(uint32_t cc) {
    return ((cc & SPX_CC_SYS) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spx_cc_is_ack_req(uint32_t cc) {
    return ((cc & SPX_CC_ACK) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spx_cc_is_attn(uint32_t cc) {
    return ((cc & SPX_CC_ATN) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spx_cc_is_eom(uint32_t cc) {
    return ((cc & SPX_CC_EOM) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spx_cc_is_spx2(uint32_t cc) {
    return ((cc & SPX_CC_SPX2) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spx_cc_is_neg(uint32_t cc) {
    return ((cc & SPX_CC_NEG) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spx_cc_is_cr(uint32_t cc) {
    return ((cc & SPX_CC_CR) == SPX_CC_CR) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* Wrap-safe 16-bit sequence and sliding-window math (spxconn.h)      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t spx_seq_next(uint32_t seq) {
    return (seq + 1u) & 0xFFFFu;
}

/*
 * Exact port of UNSIGNED_BETWEEN_WITH_WRAP(Low, High, Target) from
 * net/nwlink/spx/spxconn.h:814.
 */
WASM_EXPORT uint32_t spx_seq_between(uint32_t low, uint32_t high, uint32_t target) {
    uint32_t lo = low & 0xFFFFu;
    uint32_t hi = high & 0xFFFFu;
    uint32_t t = target & 0xFFFFu;
    if (lo <= hi) {
        return (t >= lo && t <= hi) ? 1u : 0u;
    }
    return (t >= lo || t <= hi) ? 1u : 0u;
}

/*
 * Exact port of UNSIGNED_GREATER_WITH_WRAP(High, Low) from
 * net/nwlink/spx/spxconn.h:825.
 * Note: NT 5.1 assumes window < (0x8000 - 0x1000).
 */
WASM_EXPORT uint32_t spx_nt_unsigned_greater_with_wrap(uint32_t high, uint32_t low) {
    uint32_t hi = high & 0xFFFFu;
    uint32_t lo = low & 0xFFFFu;
    if (hi < 0x1000u && lo > 0x8000u) {
        return 1u;
    }
    return (hi > lo) ? 1u : 0u;
}

/*
 * Half-space (RFC 1982 / serial number arithmetic) wrap-safe 16-bit compare.
 * Handles the full [1, 0x7FFF] window without the 0x1000/0x8000 edge gap.
 */
WASM_EXPORT uint32_t spx_seq_greater(uint32_t high, uint32_t low) {
    uint32_t diff = (high - low) & 0xFFFFu;
    return (diff > 0u && diff < 0x8000u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spx_seq_in_window(uint32_t seq, uint32_t base, uint32_t alloc_num) {
    return spx_seq_between(base, alloc_num, seq);
}

/*
 * Validate an incoming ACK number against the current unacked range.
 * When next_send_seq == recd_ack, only a duplicate ack == recd_ack is valid.
 * Otherwise ack must lie in [recd_ack, next_send_seq - 1] (mod 65536).
 */
WASM_EXPORT uint32_t spx_ack_valid(uint32_t ack, uint32_t recd_ack, uint32_t next_send_seq) {
    uint32_t a = ack & 0xFFFFu;
    uint32_t ra = recd_ack & 0xFFFFu;
    uint32_t ns = next_send_seq & 0xFFFFu;
    uint32_t last_sent;
    if (ns == ra) {
        return (a == ra) ? 1u : 0u;
    }
    last_sent = (ns - 1u) & 0xFFFFu;
    return spx_seq_between(ra, last_sent, a);
}

/*
 * Number of packets remaining in the send window [send_seq, alloc_num] inclusive.
 * Returns 0 when send_seq has passed alloc_num (window closed).
 */
WASM_EXPORT uint32_t spx_window_available(uint32_t send_seq, uint32_t alloc_num) {
    uint32_t s = send_seq & 0xFFFFu;
    uint32_t a = alloc_num & 0xFFFFu;
    uint32_t diff;
    if (s == ((a + 1u) & 0xFFFFu)) {
        return 0u;
    }
    diff = (a - s) & 0xFFFFu;
    if (diff >= 0x8000u) {
        return 0u;
    }
    return diff + 1u;
}

/* ------------------------------------------------------------------ */
/* Connection FSM (spxconn.h, spxsend.c, spxrecv.c)                   */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t spx_fsm_init(uint32_t local_conn_id, uint32_t is_spx2, uint32_t window_size) {
    uint32_t win = window_size;
    if (win == 0u) {
        win = SPX_DEFAULT_WINDOW_SIZE;
    }
    if (win > SPX_MAX_WINDOW_SIZE) {
        win = SPX_MAX_WINDOW_SIZE;
    }
    g_fsm_state = SPX_FSM_IDLE;
    g_fsm_is_spx2 = is_spx2 ? 1u : 0u;
    g_fsm_local_conn_id = local_conn_id & 0xFFFFu;
    g_fsm_rem_conn_id = 0xFFFFu;
    g_fsm_send_seq = 0u;
    g_fsm_recv_seq = 0u;
    g_fsm_recd_ack = 0u;
    g_fsm_recd_alloc = win - 1u;
    g_fsm_sent_alloc = win - 1u;
    g_fsm_window_size = win;
    g_fsm_max_pkt_size = SPX_MAX_PACKET;
    g_fsm_ordrel_recvd = 0u;
    return g_fsm_state;
}

WASM_EXPORT uint32_t spx_fsm_get_state(void) {
    return g_fsm_state;
}

WASM_EXPORT uint32_t spx_fsm_get_nt_main_state(void) {
    if (g_fsm_state == SPX_FSM_CONNECTING) {
        return SPX_CONNFILE_CONNECTING;
    }
    if (g_fsm_state == SPX_FSM_ACTIVE) {
        return SPX_CONNFILE_ACTIVE;
    }
    if (g_fsm_state == SPX_FSM_DISCONNECTING || g_fsm_state == SPX_FSM_ABORTED) {
        return SPX_CONNFILE_DISCONN;
    }
    return 0u;
}

WASM_EXPORT uint32_t spx_fsm_step(uint32_t event) {
    if (event == SPX_EVT_RESET) {
        return spx_fsm_init(g_fsm_local_conn_id, g_fsm_is_spx2, g_fsm_window_size);
    }

    if (event == SPX_EVT_ABORT) {
        g_fsm_state = SPX_FSM_ABORTED;
        return g_fsm_state;
    }

    if (event == SPX_EVT_TIMEOUT_FATAL) {
        if (g_fsm_state == SPX_FSM_CONNECTING ||
            g_fsm_state == SPX_FSM_ACTIVE ||
            g_fsm_state == SPX_FSM_DISCONNECTING) {
            g_fsm_state = SPX_FSM_ABORTED;
        }
        return g_fsm_state;
    }

    switch (g_fsm_state) {
        case SPX_FSM_IDLE:
            if (event == SPX_EVT_OPEN_CR) {
                g_fsm_state = SPX_FSM_CONNECTING;
            }
            break;

        case SPX_FSM_CONNECTING:
            if (event == SPX_EVT_RECV_CR_ACK) {
                g_fsm_state = SPX_FSM_ACTIVE;
            } else if (event == SPX_EVT_SEND_DISC || event == SPX_EVT_RECV_IDISC) {
                g_fsm_state = SPX_FSM_DISCONNECTING;
            }
            break;

        case SPX_FSM_ACTIVE:
            if (event == SPX_EVT_RECV_ORDREL) {
                g_fsm_ordrel_recvd = 1u;
            } else if (event == SPX_EVT_SEND_DISC || event == SPX_EVT_RECV_IDISC) {
                g_fsm_state = SPX_FSM_DISCONNECTING;
            }
            break;

        case SPX_FSM_DISCONNECTING:
            if (event == SPX_EVT_RECV_IDISC_ACK) {
                g_fsm_state = SPX_FSM_IDLE;
                g_fsm_ordrel_recvd = 0u;
            }
            break;

        case SPX_FSM_ABORTED:
            break;

        default:
            g_fsm_state = SPX_FSM_ABORTED;
            break;
    }

    return g_fsm_state;
}

WASM_EXPORT uint32_t spx_fsm_set_window(
    uint32_t send_seq,
    uint32_t recv_seq,
    uint32_t recd_ack,
    uint32_t recd_alloc,
    uint32_t sent_alloc
) {
    g_fsm_send_seq = send_seq & 0xFFFFu;
    g_fsm_recv_seq = recv_seq & 0xFFFFu;
    g_fsm_recd_ack = recd_ack & 0xFFFFu;
    g_fsm_recd_alloc = recd_alloc & 0xFFFFu;
    g_fsm_sent_alloc = sent_alloc & 0xFFFFu;
    return 1u;
}

WASM_EXPORT uint32_t spx_fsm_can_send_data(void) {
    if (g_fsm_state != SPX_FSM_ACTIVE) {
        return 0u;
    }
    return (spx_window_available(g_fsm_send_seq, g_fsm_recd_alloc) > 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t spx_fsm_advance_send_seq(void) {
    if (spx_fsm_can_send_data() == 0u) {
        return g_fsm_send_seq;
    }
    g_fsm_send_seq = spx_seq_next(g_fsm_send_seq);
    return g_fsm_send_seq;
}

/*
 * Mirrors SPX_SET_ACKNUM (spxconn.h:828): advance scf_RecdAckNum and
 * scf_RecdAllocNum only when the incoming values move forward (wrap-safe).
 */
WASM_EXPORT uint32_t spx_fsm_process_ack(uint32_t ack_num, uint32_t alloc_num) {
    uint32_t updated = 0u;
    uint32_t a = ack_num & 0xFFFFu;
    uint32_t al = alloc_num & 0xFFFFu;

    if (spx_seq_greater(a, g_fsm_recd_ack)) {
        g_fsm_recd_ack = a;
        updated |= 1u;
    }
    if (spx_seq_greater(al, g_fsm_recd_alloc)) {
        g_fsm_recd_alloc = al;
        updated |= 2u;
    }
    return updated;
}

WASM_EXPORT uint32_t spx_fsm_get_send_seq(void) { return g_fsm_send_seq; }
WASM_EXPORT uint32_t spx_fsm_get_recv_seq(void) { return g_fsm_recv_seq; }
WASM_EXPORT uint32_t spx_fsm_get_recd_ack(void) { return g_fsm_recd_ack; }
WASM_EXPORT uint32_t spx_fsm_get_recd_alloc(void) { return g_fsm_recd_alloc; }
WASM_EXPORT uint32_t spx_fsm_get_sent_alloc(void) { return g_fsm_sent_alloc; }
WASM_EXPORT uint32_t spx_fsm_get_window_size(void) { return g_fsm_window_size; }
WASM_EXPORT uint32_t spx_fsm_get_is_spx2(void) { return g_fsm_is_spx2; }
WASM_EXPORT uint32_t spx_fsm_get_ordrel_recvd(void) { return g_fsm_ordrel_recvd; }
WASM_EXPORT uint32_t spx_fsm_get_max_pkt_size(void) { return g_fsm_max_pkt_size; }

WASM_EXPORT uint32_t spx_fsm_set_max_pkt_size(uint32_t size) {
    g_fsm_max_pkt_size = spx2_clamp_neg_size(size);
    return g_fsm_max_pkt_size;
}

/* ------------------------------------------------------------------ */
/* Watchdog / keepalive and retransmit backoff helpers                */
/* (spxconn.h: SPX_T1_MIN, MAX_RETRY_DELAY; spxtimer.h)               */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t spx_ms_to_ticks(uint32_t ms) {
    if (ms == 0u) {
        return 0u;
    }
    return (ms + SPX_MS_TO_TICKS - 1u) / SPX_MS_TO_TICKS;
}

WASM_EXPORT void spx_wd_init(uint32_t max_probes, uint32_t interval_ms) {
    g_wd_count = 0u;
    g_wd_max = (max_probes == 0u) ? SPX_DEFAULT_KEEPALIVE_COUNT : max_probes;
    g_wd_interval_ms = (interval_ms == 0u) ? 6000u : interval_ms;
}

WASM_EXPORT void spx_wd_reset(void) {
    g_wd_count = 0u;
}

/*
 * Advance watchdog probe counter by one timer expiry.
 * Returns:
 *   1 = keepalive probe should be sent
 *   2 = watchdog exhausted (connection should abort)
 */
WASM_EXPORT uint32_t spx_wd_tick(void) {
    if (g_wd_max == 0u) {
        g_wd_max = SPX_DEFAULT_KEEPALIVE_COUNT;
    }
    g_wd_count++;
    if (g_wd_count >= g_wd_max) {
        return 2u;
    }
    return 1u;
}

WASM_EXPORT uint32_t spx_wd_get_count(void) { return g_wd_count; }
WASM_EXPORT uint32_t spx_wd_get_interval_ms(void) { return g_wd_interval_ms; }

WASM_EXPORT uint32_t spx_wd_get_remaining(void) {
    if (g_wd_count >= g_wd_max) {
        return 0u;
    }
    return g_wd_max - g_wd_count;
}

WASM_EXPORT void spx_rtx_init(uint32_t base_t1_ms, uint32_t max_retries) {
    uint32_t clamped = spx_clamp_u32(
        (base_t1_ms == 0u) ? SPX_T1_MIN : base_t1_ms,
        SPX_T1_MIN,
        SPX_MAX_RETRY_DELAY
    );
    g_rtx_count = 0u;
    g_rtx_max = (max_retries == 0u) ? SPX_DEFAULT_REXMIT_COUNT : max_retries;
    g_rtx_base_t1_ms = clamped;
    g_rtx_ave_t1_ms = clamped;
    g_rtx_dev_t1_ms = clamped / 2u;
    g_rtx_cur_delay_ms = clamped;
}

WASM_EXPORT void spx_rtx_reset(void) {
    g_rtx_count = 0u;
    g_rtx_cur_delay_ms = g_rtx_base_t1_ms;
}

/*
 * Exponential retransmit backoff capped at MAX_RETRY_DELAY (5000 ms, spxconn.h).
 * Returns the next delay in milliseconds, or 0 when retries are exhausted.
 */
WASM_EXPORT uint32_t spx_rtx_next_backoff(void) {
    uint32_t delay;
    if (g_rtx_max == 0u) {
        g_rtx_max = SPX_DEFAULT_REXMIT_COUNT;
    }
    if (g_rtx_base_t1_ms < SPX_T1_MIN) {
        g_rtx_base_t1_ms = SPX_T1_MIN;
    }
    if (g_rtx_count >= g_rtx_max) {
        return 0u;
    }
    if (g_rtx_count == 0u) {
        delay = g_rtx_base_t1_ms;
    } else {
        delay = g_rtx_cur_delay_ms * 2u;
        if (delay > SPX_MAX_RETRY_DELAY || delay < g_rtx_cur_delay_ms) {
            delay = SPX_MAX_RETRY_DELAY;
        }
    }
    g_rtx_cur_delay_ms = delay;
    g_rtx_count++;
    return delay;
}

/*
 * Integer RTT estimator updating AveT1/DevT1 (spxconn.h:146-148).
 * Returns new BaseT1 (clamped to [SPX_T1_MIN, SPX_MAX_RETRY_DELAY]).
 */
WASM_EXPORT uint32_t spx_rtx_update_rtt(uint32_t sample_ms) {
    uint32_t s = spx_clamp_u32(sample_ms, 1u, SPX_MAX_RETRY_DELAY);
    uint32_t err;
    uint32_t ave = g_rtx_ave_t1_ms;
    uint32_t dev = g_rtx_dev_t1_ms;
    uint32_t rto;

    if (s >= ave) {
        err = s - ave;
        ave = ave + (err / 8u);
    } else {
        err = ave - s;
        ave = ave - (err / 8u);
    }

    if (err >= dev) {
        dev = dev + ((err - dev) / 4u);
    } else {
        dev = dev - ((dev - err) / 4u);
    }

    rto = spx_clamp_u32(ave + (dev * 4u), SPX_T1_MIN, SPX_MAX_RETRY_DELAY);
    g_rtx_ave_t1_ms = ave;
    g_rtx_dev_t1_ms = dev;
    g_rtx_base_t1_ms = rto;
    g_rtx_cur_delay_ms = rto;
    return rto;
}

WASM_EXPORT uint32_t spx_rtx_get_count(void) { return g_rtx_count; }
WASM_EXPORT uint32_t spx_rtx_get_delay_ms(void) { return g_rtx_cur_delay_ms; }
WASM_EXPORT uint32_t spx_rtx_get_base_t1_ms(void) { return g_rtx_base_t1_ms; }
