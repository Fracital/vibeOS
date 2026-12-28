/*
 * NT 5.1 (Windows XP SP1) tcpip.sys TCB, congestion control, RTT/RTO,
 * TCP state machine, and TCP option TLV walker ported to freestanding
 * C for wasm32-unknown-unknown.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tcpip/driver/inc/tcp.h:
 *       MS_PER_TICK (100), MS_TO_TICKS, MIN_RETRAN_TICKS (3),
 *       DEL_ACK_TICKS (2), MAX_DEL_ACK_TICKS (6), MIN_LOCAL_MSS (88),
 *       MAX_REMOTE_MSS (536), SEQ_GT, SEQ_GTE, SEQ_LT, SEQ_LTE, SEQ_EQ,
 *       TS_LT, TS_LTE, TS_GTE, REXMIT_TO(t),
 *       TCB_CLOSED (0) .. TCB_TIME_WAIT (10),
 *       SYNC_STATE, SYNC_RCVD_STATE, GRACEFUL_CLOSED_STATE,
 *       DATA_RCV_STATE, DATA_SEND_STATE,
 *       TCP_OPT_EOL (0), TCP_OPT_NOP (1), TCP_OPT_MSS (2),
 *       TCP_OPT_WS (3), TCP_SACK_PERMITTED_OPT (4), TCP_OPT_SACK (5),
 *       TCP_OPT_TS (8), MSS_OPT_SIZE (4), WS_OPT_SIZE (3),
 *       SACK_PERMITTED_OPT_SIZE (2), TS_OPT_SIZE (10),
 *       TCP_FLAG_WS, TCP_FLAG_TS, TCP_FLAG_SACK,
 *       TCP_MAXWIN (65535), TCP_MAX_WINSHIFT (14),
 *       SCALE_CWIN, FLOW_CNTLD.
 *   - net/tcpip/driver/tcp/tcb.h:
 *       MAX_REXMIT_CNT (5), MAX_CONNECT_REXMIT_CNT (2),
 *       MAX_CONNECT_RESPONSE_REXMIT_CNT (2),
 *       ADAPTED_MAX_CONNECT_RESPONSE_REXMIT_CNT (1).
 *   - net/tcpip/driver/tcp/tcpcfg.h:
 *       DEFAULT_RCV_WIN (8192*2), FIN_WAIT2_TO (120),
 *       DEFAULT_CONNECT_REXMIT_CNT (3), DEFAULT_DATA_REXMIT_CNT (5).
 *   - net/tcpip/driver/tcp/tcpsend.c:
 *       GoToEstab (tcb_cwin = 2 * tcb_mss, tcb_ssthresh = 0xffffffff),
 *       InitSendState (tcb_delta = MS_TO_TICKS(6000), tcb_rexmit = MS_TO_TICKS(3000)),
 *       IP_SOURCE_QUENCH congestion backoff.
 *   - net/tcpip/driver/tcp/tcprcv.c:
 *       HandleFastXmit (MaxDupAcks=3 fast retransmit & fast recovery),
 *       Jacobson-Karels SRTT/delta/rexmit update (alpha=1/8, beta=1/4),
 *       congestion window growth (slow start & congestion avoidance),
 *       FindMSSAndOptions (MSS, WS, SACK Permitted, SACK, TS TLV walker).
 *
 * Also implements RFC 793 (11-state TCP FSM), RFC 2581/5681 (congestion
 * control), and RFC 6298 (RTT/RTO estimator with K=4, alpha=1/8, beta=1/4,
 * min/max clamping, and exponential backoff on retransmit).
 *
 * Freestanding ABI rules:
 *   - Zero imports, zero libc calls, zero compiler-rt calls (__multi3, memcpy, memset).
 *   - Exported parameters use uint8_t / uint32_t to avoid wasm32 signext i8.
 *   - All scratch buffers are static to stay well inside the 64 KiB wasm32 stack.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 TCP constants (net/tcpip/driver/inc/tcp.h) ---- */

#define MIN_LOCAL_MSS           88u
#define MAX_REMOTE_MSS          536u
#define DEFAULT_MSS             536u
#define DEFAULT_RCV_WIN         16384u /* DEFAULT_RCV_WIN = 8192 * 2 in tcpcfg.h */

#define MS_PER_TICK             100u
#define MS_TO_TICKS(m)          ((m) / MS_PER_TICK)
#define MIN_RETRAN_TICKS        3u     /* 300 ms */
#define DEL_ACK_TICKS           2u     /* 200 ms */
#define MAX_DEL_ACK_TICKS       6u     /* 600 ms */
#define DEFAULT_MAX_REXMIT_TO   1200u  /* 120 s (1200 ticks at 100 ms/tick) */
#define INIT_REXMIT_TICKS       MS_TO_TICKS(3000u) /* 30 ticks (3 s) */
#define INIT_DELTA_TICKS        MS_TO_TICKS(6000u) /* 60 ticks (6 s) */

/* RFC 6298 defaults in milliseconds */
#define RFC6298_G_MS            1u
#define RFC6298_MIN_RTO_MS      1000u
#define RFC6298_MAX_RTO_MS      60000u
#define RFC6298_INIT_RTO_MS     1000u

/* tcb.h retransmit limits */
#define MAX_REXMIT_CNT                  5u
#define MAX_CONNECT_REXMIT_CNT          2u
#define MAX_CONNECT_RESPONSE_REXMIT_CNT 2u
#define DEFAULT_MAX_DUP_ACKS            3u

/* RFC 793 / NT 5.1 TCP states (net/tcpip/driver/inc/tcp.h) */
#define TCB_CLOSED              0u
#define TCB_LISTEN              1u
#define TCB_SYN_SENT            2u
#define TCB_SYN_RCVD            3u
#define TCB_ESTAB               4u
#define TCB_FIN_WAIT1           5u
#define TCB_FIN_WAIT2           6u
#define TCB_CLOSE_WAIT          7u
#define TCB_CLOSING             8u
#define TCB_LAST_ACK            9u
#define TCB_TIME_WAIT           10u
#define TCB_NUM_STATES          11u

/* TCP FSM events */
#define TCP_EVT_APP_OPEN_ACTIVE  0u
#define TCP_EVT_APP_OPEN_PASSIVE 1u
#define TCP_EVT_APP_CLOSE        2u
#define TCP_EVT_APP_ABORT        3u
#define TCP_EVT_RX_SYN           4u
#define TCP_EVT_RX_SYN_ACK       5u
#define TCP_EVT_RX_ACK           6u
#define TCP_EVT_RX_FIN           7u
#define TCP_EVT_RX_RST           8u
#define TCP_EVT_TIMEOUT          9u
#define TCP_EVT_RX_FIN_ACK       10u

/* TCP FSM invalid transition sentinel */
#define TCP_STATE_INVALID        0xFFu

/* TCP option kinds (net/tcpip/driver/inc/tcp.h) */
#define TCP_OPT_EOL              0u
#define TCP_OPT_NOP              1u
#define TCP_OPT_MSS              2u
#define TCP_OPT_WS               3u
#define TCP_SACK_PERMITTED_OPT   4u
#define TCP_OPT_SACK             5u
#define TCP_OPT_TS               8u

#define MSS_OPT_SIZE             4u
#define WS_OPT_SIZE              3u
#define SACK_PERMITTED_OPT_SIZE  2u
#define TS_OPT_SIZE              10u

#define TCP_MAXWIN               65535u
#define TCP_MAX_WINSHIFT         14u

/* Option presence bitmask */
#define TCP_OPT_BIT_MSS          0x01u
#define TCP_OPT_BIT_WS           0x02u
#define TCP_OPT_BIT_SACK_PERM    0x04u
#define TCP_OPT_BIT_SACK         0x08u
#define TCP_OPT_BIT_TS           0x10u
#define TCP_OPT_BIT_MALFORMED    0x80u

/* Congestion control event codes */
#define CC_EVT_ACK               0u
#define CC_EVT_DUPACK            1u
#define CC_EVT_TIMEOUT           2u
#define CC_EVT_SOURCE_QUENCH     3u

/* Congestion control flags (mirrors tcp.h SCALE_CWIN / FLOW_CNTLD) */
#define CC_FLAG_SCALE_CWIN       0x01u
#define CC_FLAG_FLOW_CNTLD       0x02u

/* Static option buffer for TLV walker */
#define MAX_OPT_BUF_SIZE         64u
#define MAX_SACK_BLOCKS          4u

/* ---- Internal static state (no dynamic alloc, no libc) ---- */

/* Static scratch buffer for TCP option TLV parsing */
static uint8_t g_opt_buf[MAX_OPT_BUF_SIZE];

/* Last parsed TCP options result */
typedef struct {
    uint32_t present_mask;
    uint32_t mss;
    uint32_t wscale;
    uint32_t ts_val;
    uint32_t ts_ecr;
    uint32_t sack_count;
    uint32_t sack_left[MAX_SACK_BLOCKS];
    uint32_t sack_right[MAX_SACK_BLOCKS];
    uint32_t opt_count;
    uint32_t parsed_bytes;
} TcpParsedOptions;

static TcpParsedOptions g_parsed_opts;

/* Static RTT/RTO estimator state (supports both NT 5.1 tick mode and RFC 6298 ms mode) */
typedef struct {
    uint32_t initialized;
    /* NT 5.1 fixed-point tick state (matches tcb_smrtt, tcb_delta, tcb_rexmit in tcp.h) */
    uint32_t smrtt_scaled;   /* 8 * SRTT in ticks */
    uint32_t delta_scaled;   /* 4 * RTTVAR in ticks (tcp.h: beta=1/4, shifted by 3 then doubled) */
    uint32_t rexmit_ticks;   /* clamped RTO in ticks */
    uint32_t min_ticks;
    uint32_t max_ticks;
    /* RFC 6298 millisecond state (scaled: srtt_x8 = 8*SRTT, rttvar_x4 = 4*RTTVAR) */
    uint32_t srtt_x8_ms;
    uint32_t rttvar_x4_ms;
    uint32_t rto_ms;
    uint32_t min_rto_ms;
    uint32_t max_rto_ms;
    uint32_t backoff_count;
} TcpRttState;

static TcpRttState g_rtt;

/* Static congestion control state (matches TCB fields in tcp.h / tcprcv.c) */
typedef struct {
    uint32_t cwnd;
    uint32_t ssthresh;
    uint32_t mss;
    uint32_t sendwin;
    uint32_t maxwin;
    uint32_t dup_acks;
    uint32_t max_dup_acks;
    uint32_t in_fast_recovery;
    uint32_t flags;
} TcpCcState;

static TcpCcState g_cc;

/* Static minimal TCB state for FSM stepping */
typedef struct {
    uint32_t state;
    uint32_t last_event;
    uint32_t transitions;
    uint32_t resets;
} TcpFsmState;

static TcpFsmState g_fsm;

/* ---- Local byte-loop helpers (avoid memcpy/memset imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t min_u32(uint32_t a, uint32_t b) {
    return (a < b) ? a : b;
}

static uint32_t max_u32(uint32_t a, uint32_t b) {
    return (a > b) ? a : b;
}

static uint32_t clamp_u32(uint32_t val, uint32_t lo, uint32_t hi) {
    if (val < lo) return lo;
    if (val > hi) return hi;
    return val;
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

/* ============================================================================
 * 1. Wrap-safe 32-bit TCP sequence number comparisons
 *    Matches net/tcpip/driver/inc/tcp.h:
 *      #define SEQ_GT(a, b)   ((SeqNum)((a) - (b)) > 0)
 *      #define SEQ_GTE(a, b)  ((SeqNum)((a) - (b)) >= 0)
 *      #define SEQ_LT(a, b)   ((SeqNum)((a) - (b)) < 0)
 *      #define SEQ_LTE(a, b)  ((SeqNum)((a) - (b)) <= 0)
 *      #define SEQ_EQ(a, b)   ((a) == (b))
 * ============================================================================ */

WASM_EXPORT uint32_t tcptcb_seq_lt(uint32_t a, uint32_t b) {
    return ((int32_t)(a - b) < 0) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcptcb_seq_leq(uint32_t a, uint32_t b) {
    return ((int32_t)(a - b) <= 0) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcptcb_seq_gt(uint32_t a, uint32_t b) {
    return ((int32_t)(a - b) > 0) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcptcb_seq_geq(uint32_t a, uint32_t b) {
    return ((int32_t)(a - b) >= 0) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcptcb_seq_eq(uint32_t a, uint32_t b) {
    return (a == b) ? 1u : 0u;
}

/*
 * Half-open interval check: start <= seq < end (mod 2^32).
 * Handles wraparound across 0xFFFFFFFF -> 0x00000000.
 */
WASM_EXPORT uint32_t tcptcb_seq_between(uint32_t seq, uint32_t start, uint32_t end) {
    return (tcptcb_seq_geq(seq, start) && tcptcb_seq_lt(seq, end)) ? 1u : 0u;
}

/*
 * Inclusive interval check: start <= seq <= end (mod 2^32).
 */
WASM_EXPORT uint32_t tcptcb_seq_between_incl(uint32_t seq, uint32_t start, uint32_t end) {
    return (tcptcb_seq_geq(seq, start) && tcptcb_seq_leq(seq, end)) ? 1u : 0u;
}

/*
 * Signed distance (a - b) in 32-bit sequence space.
 */
WASM_EXPORT int32_t tcptcb_seq_diff(uint32_t a, uint32_t b) {
    return (int32_t)(a - b);
}

/* ============================================================================
 * 2. NT 5.1 TCB state predicates (net/tcpip/driver/inc/tcp.h)
 * ============================================================================ */

WASM_EXPORT uint32_t tcptcb_sync_state(uint8_t state) {
    return (state > TCB_SYN_RCVD && state <= TCB_TIME_WAIT) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcptcb_sync_rcvd_state(uint8_t state) {
    return (state > TCB_SYN_SENT && state <= TCB_TIME_WAIT) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcptcb_graceful_closed_state(uint8_t state) {
    return (state >= TCB_LAST_ACK && state <= TCB_TIME_WAIT) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcptcb_data_rcv_state(uint8_t state) {
    return (state >= TCB_ESTAB && state <= TCB_FIN_WAIT2) ? 1u : 0u;
}

WASM_EXPORT uint32_t tcptcb_data_send_state(uint8_t state) {
    return (state == TCB_ESTAB || state == TCB_CLOSE_WAIT) ? 1u : 0u;
}

/* ============================================================================
 * 3. RFC 793 11-state TCP FSM
 *    States:
 *      0 CLOSED, 1 LISTEN, 2 SYN_SENT, 3 SYN_RCVD, 4 ESTAB,
 *      5 FIN_WAIT1, 6 FIN_WAIT2, 7 CLOSE_WAIT, 8 CLOSING,
 *      9 LAST_ACK, 10 TIME_WAIT
 *    Events:
 *      0 APP_OPEN_ACTIVE, 1 APP_OPEN_PASSIVE, 2 APP_CLOSE, 3 APP_ABORT,
 *      4 RX_SYN, 5 RX_SYN_ACK, 6 RX_ACK, 7 RX_FIN, 8 RX_RST, 9 TIMEOUT,
 *      10 RX_FIN_ACK
 * ============================================================================ */

WASM_EXPORT uint32_t tcptcb_fsm_next_state(uint8_t state, uint8_t event) {
    if (state >= TCB_NUM_STATES) {
        return TCP_STATE_INVALID;
    }

    /* ABORT moves any non-CLOSED state directly to CLOSED */
    if (event == TCP_EVT_APP_ABORT) {
        return TCB_CLOSED;
    }

    switch (state) {
    case TCB_CLOSED:
        if (event == TCP_EVT_APP_OPEN_PASSIVE) return TCB_LISTEN;
        if (event == TCP_EVT_APP_OPEN_ACTIVE)  return TCB_SYN_SENT;
        return TCP_STATE_INVALID;

    case TCB_LISTEN:
        if (event == TCP_EVT_RX_SYN)           return TCB_SYN_RCVD;
        if (event == TCP_EVT_APP_OPEN_ACTIVE)  return TCB_SYN_SENT;
        if (event == TCP_EVT_APP_CLOSE)        return TCB_CLOSED;
        if (event == TCP_EVT_RX_RST)           return TCB_LISTEN;
        return TCP_STATE_INVALID;

    case TCB_SYN_SENT:
        if (event == TCP_EVT_RX_SYN_ACK)       return TCB_ESTAB;
        if (event == TCP_EVT_RX_SYN)           return TCB_SYN_RCVD; /* simultaneous open */
        if (event == TCP_EVT_RX_RST)           return TCB_CLOSED;
        if (event == TCP_EVT_APP_CLOSE)        return TCB_CLOSED;
        if (event == TCP_EVT_TIMEOUT)          return TCB_CLOSED;
        return TCP_STATE_INVALID;

    case TCB_SYN_RCVD:
        if (event == TCP_EVT_RX_ACK)           return TCB_ESTAB;
        if (event == TCP_EVT_APP_CLOSE)        return TCB_FIN_WAIT1;
        if (event == TCP_EVT_RX_RST)           return TCB_LISTEN;
        if (event == TCP_EVT_TIMEOUT)          return TCB_CLOSED;
        return TCP_STATE_INVALID;

    case TCB_ESTAB:
        if (event == TCP_EVT_APP_CLOSE)        return TCB_FIN_WAIT1;
        if (event == TCP_EVT_RX_FIN)           return TCB_CLOSE_WAIT;
        if (event == TCP_EVT_RX_RST)           return TCB_CLOSED;
        if (event == TCP_EVT_RX_ACK)           return TCB_ESTAB;
        return TCP_STATE_INVALID;

    case TCB_FIN_WAIT1:
        if (event == TCP_EVT_RX_FIN_ACK)       return TCB_TIME_WAIT;
        if (event == TCP_EVT_RX_ACK)           return TCB_FIN_WAIT2;
        if (event == TCP_EVT_RX_FIN)           return TCB_CLOSING; /* simultaneous close */
        if (event == TCP_EVT_RX_RST)           return TCB_CLOSED;
        if (event == TCP_EVT_TIMEOUT)          return TCB_CLOSED;
        return TCP_STATE_INVALID;

    case TCB_FIN_WAIT2:
        if (event == TCP_EVT_RX_FIN)           return TCB_TIME_WAIT;
        if (event == TCP_EVT_RX_FIN_ACK)       return TCB_TIME_WAIT;
        if (event == TCP_EVT_RX_RST)           return TCB_CLOSED;
        if (event == TCP_EVT_TIMEOUT)          return TCB_CLOSED;
        return TCP_STATE_INVALID;

    case TCB_CLOSE_WAIT:
        if (event == TCP_EVT_APP_CLOSE)        return TCB_LAST_ACK;
        if (event == TCP_EVT_RX_RST)           return TCB_CLOSED;
        if (event == TCP_EVT_RX_ACK)           return TCB_CLOSE_WAIT;
        return TCP_STATE_INVALID;

    case TCB_CLOSING:
        if (event == TCP_EVT_RX_ACK)           return TCB_TIME_WAIT;
        if (event == TCP_EVT_RX_RST)           return TCB_CLOSED;
        if (event == TCP_EVT_TIMEOUT)          return TCB_CLOSED;
        return TCP_STATE_INVALID;

    case TCB_LAST_ACK:
        if (event == TCP_EVT_RX_ACK)           return TCB_CLOSED;
        if (event == TCP_EVT_RX_RST)           return TCB_CLOSED;
        if (event == TCP_EVT_TIMEOUT)          return TCB_CLOSED;
        return TCP_STATE_INVALID;

    case TCB_TIME_WAIT:
        if (event == TCP_EVT_TIMEOUT)          return TCB_CLOSED;
        if (event == TCP_EVT_RX_RST)           return TCB_CLOSED;
        if (event == TCP_EVT_RX_FIN)           return TCB_TIME_WAIT; /* restart 2MSL */
        return TCP_STATE_INVALID;

    default:
        return TCP_STATE_INVALID;
    }
}

WASM_EXPORT void tcptcb_fsm_reset(uint8_t initial_state) {
    g_fsm.state = (initial_state < TCB_NUM_STATES) ? (uint32_t)initial_state : TCB_CLOSED;
    g_fsm.last_event = 0xFFu;
    g_fsm.transitions = 0u;
    g_fsm.resets = 0u;
}

WASM_EXPORT uint32_t tcptcb_fsm_step(uint8_t event) {
    uint32_t next = tcptcb_fsm_next_state((uint8_t)g_fsm.state, event);
    g_fsm.last_event = (uint32_t)event;
    if (next != TCP_STATE_INVALID) {
        if (event == TCP_EVT_RX_RST || event == TCP_EVT_APP_ABORT) {
            g_fsm.resets++;
        }
        g_fsm.state = next;
        g_fsm.transitions++;
    }
    return next;
}

WASM_EXPORT uint32_t tcptcb_fsm_get_state(void) {
    return g_fsm.state;
}

WASM_EXPORT uint32_t tcptcb_fsm_get_transitions(void) {
    return g_fsm.transitions;
}

/* ============================================================================
 * 4. RFC 6298 & NT 5.1 Jacobson/Karels RTT/RTO estimator
 *
 *    NT 5.1 tick formula (net/tcpip/driver/tcp/tcprcv.c & inc/tcp.h):
 *      RTT -= (tcb_smrtt >> 3);                 // alpha = 1/8
 *      tcb_smrtt += RTT;
 *      RTT = (RTT >= 0 ? RTT : -RTT);
 *      RTT -= (tcb_delta >> 3);
 *      tcb_delta += RTT + RTT;                  // beta = 1/4
 *      REXMIT_TO(t) = ((t->tcb_smrtt >> 2) + t->tcb_delta) >> 1;
 *      tcb_rexmit = MIN(MAX(REXMIT_TO(t), MIN_RETRAN_TICKS) + 1, MAX_REXMIT_TO);
 *
 *    RFC 6298 ms formula (K = 4, alpha = 1/8, beta = 1/4):
 *      First measurement R:
 *        SRTT = R              (srtt_x8 = R * 8)
 *        RTTVAR = R / 2        (rttvar_x4 = R * 2)
 *        RTO = clamp(SRTT + max(G, 4 * RTTVAR), min_rto, max_rto)
 *      Subsequent measurement R:
 *        err = R - SRTT
 *        RTTVAR = (3/4) * RTTVAR + (1/4) * |err|
 *        SRTT   = (7/8) * SRTT   + (1/8) * R
 *        RTO    = clamp(SRTT + max(G, 4 * RTTVAR), min_rto, max_rto)
 *      Exponential backoff on retransmit timeout:
 *        RTO = min(RTO * 2, max_rto)
 * ============================================================================ */

WASM_EXPORT void tcptcb_rtt_reset(uint32_t min_rto_ms, uint32_t max_rto_ms) {
    zero_bytes((uint8_t *)&g_rtt, (uint32_t)sizeof(g_rtt));
    if (min_rto_ms == 0u) min_rto_ms = RFC6298_MIN_RTO_MS;
    if (max_rto_ms < min_rto_ms) max_rto_ms = RFC6298_MAX_RTO_MS;

    g_rtt.initialized = 0u;
    g_rtt.smrtt_scaled = 0u;
    g_rtt.delta_scaled = INIT_DELTA_TICKS;
    g_rtt.rexmit_ticks = INIT_REXMIT_TICKS;
    g_rtt.min_ticks = MIN_RETRAN_TICKS;
    g_rtt.max_ticks = DEFAULT_MAX_REXMIT_TO;

    g_rtt.srtt_x8_ms = 0u;
    g_rtt.rttvar_x4_ms = 0u;
    g_rtt.rto_ms = clamp_u32(RFC6298_INIT_RTO_MS, min_rto_ms, max_rto_ms);
    g_rtt.min_rto_ms = min_rto_ms;
    g_rtt.max_rto_ms = max_rto_ms;
    g_rtt.backoff_count = 0u;
}

WASM_EXPORT uint32_t tcptcb_rtt_update_ms(uint32_t rtt_sample_ms) {
    uint32_t r = rtt_sample_ms;
    uint32_t k_rttvar;

    if (!g_rtt.initialized) {
        if (g_rtt.max_rto_ms == 0u) {
            tcptcb_rtt_reset(RFC6298_MIN_RTO_MS, RFC6298_MAX_RTO_MS);
        }
        g_rtt.initialized = 1u;
        g_rtt.srtt_x8_ms = r << 3;
        g_rtt.rttvar_x4_ms = r << 1; /* 4 * (R/2) = 2*R */
    } else {
        int32_t srtt = (int32_t)(g_rtt.srtt_x8_ms >> 3);
        int32_t err = (int32_t)r - srtt;
        int32_t abs_err = (err >= 0) ? err : -err;

        /* RTTVAR <- RTTVAR - RTTVAR/4 + |R - SRTT|/4 (scaled by 4) */
        int32_t var_next = (int32_t)g_rtt.rttvar_x4_ms -
                           (int32_t)(g_rtt.rttvar_x4_ms >> 2) + abs_err;
        if (var_next < 0) var_next = 0;
        g_rtt.rttvar_x4_ms = (uint32_t)var_next;

        /* SRTT <- SRTT - SRTT/8 + R/8 (scaled by 8) */
        int32_t srtt_next = (int32_t)g_rtt.srtt_x8_ms - srtt + (int32_t)r;
        if (srtt_next < 0) srtt_next = 0;
        g_rtt.srtt_x8_ms = (uint32_t)srtt_next;
    }

    k_rttvar = max_u32(RFC6298_G_MS, g_rtt.rttvar_x4_ms);
    g_rtt.rto_ms = clamp_u32((g_rtt.srtt_x8_ms >> 3) + k_rttvar,
                             g_rtt.min_rto_ms, g_rtt.max_rto_ms);
    g_rtt.backoff_count = 0u;
    return g_rtt.rto_ms;
}

/*
 * Direct NT 5.1 tick-based Jacobson/Karels update (tcprcv.c:4161-4172).
 */
WASM_EXPORT uint32_t tcptcb_rtt_update_ticks(uint32_t rtt_sample_ticks) {
    int32_t rtt = (int32_t)rtt_sample_ticks;
    int32_t smrtt_next;
    int32_t delta_next;
    uint32_t raw_rto;

    if (g_rtt.max_ticks == 0u) {
        tcptcb_rtt_reset(RFC6298_MIN_RTO_MS, RFC6298_MAX_RTO_MS);
    }

    rtt -= (int32_t)(g_rtt.smrtt_scaled >> 3); /* alpha = 1/8 */
    smrtt_next = (int32_t)g_rtt.smrtt_scaled + rtt;
    if (smrtt_next < 0) smrtt_next = 0;
    g_rtt.smrtt_scaled = (uint32_t)smrtt_next;

    rtt = (rtt >= 0) ? rtt : -rtt;
    rtt -= (int32_t)(g_rtt.delta_scaled >> 3);
    delta_next = (int32_t)g_rtt.delta_scaled + rtt + rtt; /* beta = 1/4 */
    if (delta_next < 0) delta_next = 0;
    g_rtt.delta_scaled = (uint32_t)delta_next;

    /* REXMIT_TO(t) = ((tcb_smrtt >> 2) + tcb_delta) >> 1 */
    raw_rto = ((g_rtt.smrtt_scaled >> 2) + g_rtt.delta_scaled) >> 1;
    g_rtt.rexmit_ticks = min_u32(max_u32(raw_rto, g_rtt.min_ticks) + 1u,
                                 g_rtt.max_ticks);
    g_rtt.backoff_count = 0u;
    return g_rtt.rexmit_ticks;
}

/*
 * RFC 6298 section 5.5 exponential backoff on retransmit timeout.
 */
WASM_EXPORT uint32_t tcptcb_rtt_backoff_ms(void) {
    uint32_t next;
    if (g_rtt.max_rto_ms == 0u) {
        tcptcb_rtt_reset(RFC6298_MIN_RTO_MS, RFC6298_MAX_RTO_MS);
    }
    if (g_rtt.rto_ms > (g_rtt.max_rto_ms >> 1)) {
        next = g_rtt.max_rto_ms;
    } else {
        next = g_rtt.rto_ms << 1;
    }
    g_rtt.rto_ms = clamp_u32(next, g_rtt.min_rto_ms, g_rtt.max_rto_ms);
    g_rtt.backoff_count++;
    return g_rtt.rto_ms;
}

WASM_EXPORT uint32_t tcptcb_rtt_backoff_ticks(void) {
    uint32_t next;
    if (g_rtt.max_ticks == 0u) {
        tcptcb_rtt_reset(RFC6298_MIN_RTO_MS, RFC6298_MAX_RTO_MS);
    }
    if (g_rtt.rexmit_ticks > (g_rtt.max_ticks >> 1)) {
        next = g_rtt.max_ticks;
    } else {
        next = g_rtt.rexmit_ticks << 1;
    }
    g_rtt.rexmit_ticks = clamp_u32(next, g_rtt.min_ticks, g_rtt.max_ticks);
    g_rtt.backoff_count++;
    return g_rtt.rexmit_ticks;
}

WASM_EXPORT uint32_t tcptcb_rtt_get_srtt_ms(void) {
    return g_rtt.srtt_x8_ms >> 3;
}

WASM_EXPORT uint32_t tcptcb_rtt_get_rttvar_ms(void) {
    return g_rtt.rttvar_x4_ms >> 2;
}

WASM_EXPORT uint32_t tcptcb_rtt_get_rto_ms(void) {
    return g_rtt.rto_ms;
}

WASM_EXPORT uint32_t tcptcb_rtt_get_smrtt_ticks(void) {
    return g_rtt.smrtt_scaled;
}

WASM_EXPORT uint32_t tcptcb_rtt_get_delta_ticks(void) {
    return g_rtt.delta_scaled;
}

WASM_EXPORT uint32_t tcptcb_rtt_get_rexmit_ticks(void) {
    return g_rtt.rexmit_ticks;
}

WASM_EXPORT uint32_t tcptcb_rtt_get_backoff_count(void) {
    return g_rtt.backoff_count;
}

/* ============================================================================
 * 5. RFC 2581 / 5681 & NT 5.1 Congestion Control (cwnd & ssthresh)
 *
 *    GoToEstab (tcpsend.c:1531-1532):
 *      tcb_cwin = 2 * tcb_mss;
 *      tcb_ssthresh = 0xffffffff;
 *
 *    Slow start / congestion avoidance (tcprcv.c:4178-4187):
 *      if (CWin < ssthresh)
 *          CWin += (SCALE_CWIN) ? bytes_acked : MSS;
 *      else
 *          CWin += MAX((MSS * MSS) / CWin, 1);
 *
 *    Fast retransmit / fast recovery (tcprcv.c:3113-3173, 4235-4245):
 *      On 3rd dupack (MaxDupAcks=3):
 *        ssthresh = MAX(MIN(cwnd, sendwin) / 2, 2 * MSS)
 *        cwnd     = ssthresh + (MaxDupAcks + 1) * MSS
 *      On additional dupack (> MaxDupAcks):
 *        cwnd += MSS
 *      On new ACK exiting fast recovery:
 *        cwnd = ssthresh
 *
 *    RTO timeout / IP_SOURCE_QUENCH (tcpsend.c:1747-1755):
 *      ssthresh = MAX(MIN(cwnd, sendwin) / 2, 2 * MSS)
 *      cwnd     = MSS
 * ============================================================================ */

WASM_EXPORT void tcptcb_cc_reset(uint32_t mss, uint32_t sendwin, uint32_t maxwin, uint8_t flags) {
    zero_bytes((uint8_t *)&g_cc, (uint32_t)sizeof(g_cc));
    if (mss == 0u) mss = DEFAULT_MSS;
    if (sendwin == 0u) sendwin = TCP_MAXWIN;
    if (maxwin == 0u) maxwin = TCP_MAXWIN;

    g_cc.mss = mss;
    g_cc.cwnd = 2u * mss;           /* GoToEstab: tcb_cwin = 2 * tcb_mss */
    g_cc.ssthresh = 0xFFFFFFFFu;    /* GoToEstab: tcb_ssthresh = 0xffffffff */
    g_cc.sendwin = sendwin;
    g_cc.maxwin = maxwin;
    g_cc.dup_acks = 0u;
    g_cc.max_dup_acks = DEFAULT_MAX_DUP_ACKS;
    g_cc.in_fast_recovery = 0u;
    g_cc.flags = (uint32_t)flags;
}

WASM_EXPORT uint32_t tcptcb_cc_on_ack(uint32_t bytes_acked) {
    uint32_t cwin;
    uint32_t mss;
    uint32_t inc;

    if (g_cc.mss == 0u) {
        tcptcb_cc_reset(DEFAULT_MSS, TCP_MAXWIN, TCP_MAXWIN, 0u);
    }

    mss = g_cc.mss;
    cwin = g_cc.cwnd;

    /* Exit fast recovery on new ACK (tcprcv.c:4235-4245) */
    if (g_cc.in_fast_recovery) {
        g_cc.cwnd = g_cc.ssthresh;
        g_cc.dup_acks = 0u;
        g_cc.in_fast_recovery = 0u;
        return g_cc.cwnd;
    }

    g_cc.dup_acks = 0u;

    if (bytes_acked == 0u) {
        return g_cc.cwnd;
    }

    if (cwin < g_cc.maxwin) {
        if (cwin < g_cc.ssthresh) {
            /* Slow start: NT 5.1 adds bytes_acked if SCALE_CWIN else MSS */
            inc = (g_cc.flags & CC_FLAG_SCALE_CWIN) ? bytes_acked : mss;
        } else {
            /* Congestion avoidance: avoid 64-bit multiply overflow */
            uint32_t sq = (mss <= 0xFFFFu) ? (mss * mss) : 0xFFFFFFFFu;
            inc = max_u32(sq / cwin, 1u);
        }

        if (cwin > 0xFFFFFFFFu - inc) {
            cwin = g_cc.maxwin;
        } else {
            cwin += inc;
            if (cwin > g_cc.maxwin) {
                cwin = g_cc.maxwin;
            }
        }
        g_cc.cwnd = cwin;
    }

    return g_cc.cwnd;
}

/*
 * Returns 1 if fast retransmit should fire on this duplicate ACK, else 0.
 */
WASM_EXPORT uint32_t tcptcb_cc_on_dupack(void) {
    uint32_t flight;
    uint32_t floor_ss;

    if (g_cc.mss == 0u) {
        tcptcb_cc_reset(DEFAULT_MSS, TCP_MAXWIN, TCP_MAXWIN, 0u);
    }

    g_cc.dup_acks++;

    if (g_cc.dup_acks == g_cc.max_dup_acks) {
        if (!(g_cc.flags & CC_FLAG_FLOW_CNTLD)) {
            flight = min_u32(g_cc.cwnd, g_cc.sendwin);
            floor_ss = g_cc.mss * 2u;
            g_cc.ssthresh = max_u32(flight >> 1, floor_ss);
        }
        /* tcprcv.c:3144: CWin = ssthresh + (MaxDupAcks + 1) * MSS */
        g_cc.cwnd = g_cc.ssthresh + (g_cc.max_dup_acks + 1u) * g_cc.mss;
        g_cc.in_fast_recovery = 1u;
        return 1u;
    }

    if (g_cc.dup_acks > g_cc.max_dup_acks) {
        if (g_cc.cwnd <= 0xFFFFFFFFu - g_cc.mss) {
            g_cc.cwnd += g_cc.mss;
        }
    }

    return 0u;
}

WASM_EXPORT uint32_t tcptcb_cc_on_timeout(void) {
    uint32_t flight;
    uint32_t floor_ss;

    if (g_cc.mss == 0u) {
        tcptcb_cc_reset(DEFAULT_MSS, TCP_MAXWIN, TCP_MAXWIN, 0u);
    }

    flight = min_u32(g_cc.cwnd, g_cc.sendwin);
    floor_ss = g_cc.mss * 2u;
    g_cc.ssthresh = max_u32(flight >> 1, floor_ss);
    g_cc.cwnd = g_cc.mss;
    g_cc.dup_acks = 0u;
    g_cc.in_fast_recovery = 0u;
    return g_cc.cwnd;
}

WASM_EXPORT uint32_t tcptcb_cc_get_cwnd(void) {
    return g_cc.cwnd;
}

WASM_EXPORT uint32_t tcptcb_cc_get_ssthresh(void) {
    return g_cc.ssthresh;
}

WASM_EXPORT uint32_t tcptcb_cc_get_dup_acks(void) {
    return g_cc.dup_acks;
}

WASM_EXPORT uint32_t tcptcb_cc_in_fast_recovery(void) {
    return g_cc.in_fast_recovery;
}

/* ============================================================================
 * 6. TCP Option TLV Walker
 *    Mirrors FindMSSAndOptions in net/tcpip/driver/tcp/tcprcv.c:1868-1965.
 *    Supports:
 *      EOL = 0, NOP = 1, MSS = 2 (len 4), WSCALE = 3 (len 3),
 *      SACK_PERM = 4 (len 2), SACK = 5 (len 2 + 8*n), TIMESTAMP = 8 (len 10).
 * ============================================================================ */

WASM_EXPORT void tcptcb_opt_reset(void) {
    zero_bytes(g_opt_buf, MAX_OPT_BUF_SIZE);
    zero_bytes((uint8_t *)&g_parsed_opts, (uint32_t)sizeof(g_parsed_opts));
}

WASM_EXPORT void tcptcb_opt_set_byte(uint32_t index, uint8_t value) {
    if (index < MAX_OPT_BUF_SIZE) {
        g_opt_buf[index] = value;
    }
}

WASM_EXPORT uint32_t tcptcb_opt_parse(uint32_t length) {
    uint32_t pos = 0u;
    uint32_t n = (length <= MAX_OPT_BUF_SIZE) ? length : MAX_OPT_BUF_SIZE;

    zero_bytes((uint8_t *)&g_parsed_opts, (uint32_t)sizeof(g_parsed_opts));

    while (pos < n) {
        uint8_t kind = g_opt_buf[pos];

        if (kind == TCP_OPT_EOL) {
            g_parsed_opts.opt_count++;
            pos++;
            break;
        }

        if (kind == TCP_OPT_NOP) {
            g_parsed_opts.opt_count++;
            pos++;
            continue;
        }

        /* Remaining bytes must hold at least kind + len */
        if (pos + 1u >= n) {
            g_parsed_opts.present_mask |= TCP_OPT_BIT_MALFORMED;
            break;
        }

        uint8_t opt_len = g_opt_buf[pos + 1u];
        if (opt_len < 2u || pos + opt_len > n) {
            g_parsed_opts.present_mask |= TCP_OPT_BIT_MALFORMED;
            break;
        }

        switch (kind) {
        case TCP_OPT_MSS:
            if (opt_len == MSS_OPT_SIZE) {
                g_parsed_opts.mss = read_be16(&g_opt_buf[pos + 2u]);
                g_parsed_opts.present_mask |= TCP_OPT_BIT_MSS;
            } else {
                g_parsed_opts.present_mask |= TCP_OPT_BIT_MALFORMED;
            }
            break;

        case TCP_OPT_WS:
            if (opt_len == WS_OPT_SIZE) {
                uint32_t ws = (uint32_t)g_opt_buf[pos + 2u];
                g_parsed_opts.wscale = (ws > TCP_MAX_WINSHIFT) ? TCP_MAX_WINSHIFT : ws;
                g_parsed_opts.present_mask |= TCP_OPT_BIT_WS;
            } else {
                g_parsed_opts.present_mask |= TCP_OPT_BIT_MALFORMED;
            }
            break;

        case TCP_SACK_PERMITTED_OPT:
            if (opt_len == SACK_PERMITTED_OPT_SIZE) {
                g_parsed_opts.present_mask |= TCP_OPT_BIT_SACK_PERM;
            } else {
                g_parsed_opts.present_mask |= TCP_OPT_BIT_MALFORMED;
            }
            break;

        case TCP_OPT_SACK:
            if (opt_len >= 10u && (((opt_len - 2u) & 7u) == 0u)) {
                uint32_t blocks = (opt_len - 2u) >> 3;
                uint32_t i;
                uint32_t store = (blocks <= MAX_SACK_BLOCKS) ? blocks : MAX_SACK_BLOCKS;
                for (i = 0; i < store; i++) {
                    uint32_t off = pos + 2u + (i << 3);
                    g_parsed_opts.sack_left[i] = read_be32(&g_opt_buf[off]);
                    g_parsed_opts.sack_right[i] = read_be32(&g_opt_buf[off + 4u]);
                }
                g_parsed_opts.sack_count = store;
                g_parsed_opts.present_mask |= TCP_OPT_BIT_SACK;
            } else {
                g_parsed_opts.present_mask |= TCP_OPT_BIT_MALFORMED;
            }
            break;

        case TCP_OPT_TS:
            if (opt_len == TS_OPT_SIZE) {
                g_parsed_opts.ts_val = read_be32(&g_opt_buf[pos + 2u]);
                g_parsed_opts.ts_ecr = read_be32(&g_opt_buf[pos + 6u]);
                g_parsed_opts.present_mask |= TCP_OPT_BIT_TS;
            } else {
                g_parsed_opts.present_mask |= TCP_OPT_BIT_MALFORMED;
            }
            break;

        default:
            /* Unknown well-formed option: skip per RFC 793 / tcprcv.c */
            break;
        }

        g_parsed_opts.opt_count++;
        pos += opt_len;
    }

    g_parsed_opts.parsed_bytes = pos;
    return g_parsed_opts.present_mask;
}

WASM_EXPORT uint32_t tcptcb_opt_get_mask(void) {
    return g_parsed_opts.present_mask;
}

WASM_EXPORT uint32_t tcptcb_opt_get_mss(void) {
    return g_parsed_opts.mss;
}

WASM_EXPORT uint32_t tcptcb_opt_get_wscale(void) {
    return g_parsed_opts.wscale;
}

WASM_EXPORT uint32_t tcptcb_opt_get_ts_val(void) {
    return g_parsed_opts.ts_val;
}

WASM_EXPORT uint32_t tcptcb_opt_get_ts_ecr(void) {
    return g_parsed_opts.ts_ecr;
}

WASM_EXPORT uint32_t tcptcb_opt_get_sack_count(void) {
    return g_parsed_opts.sack_count;
}

WASM_EXPORT uint32_t tcptcb_opt_get_sack_left(uint32_t index) {
    return (index < MAX_SACK_BLOCKS) ? g_parsed_opts.sack_left[index] : 0u;
}

WASM_EXPORT uint32_t tcptcb_opt_get_sack_right(uint32_t index) {
    return (index < MAX_SACK_BLOCKS) ? g_parsed_opts.sack_right[index] : 0u;
}

WASM_EXPORT uint32_t tcptcb_opt_get_count(void) {
    return g_parsed_opts.opt_count;
}

WASM_EXPORT uint32_t tcptcb_opt_get_parsed_bytes(void) {
    return g_parsed_opts.parsed_bytes;
}

WASM_EXPORT uint32_t tcptcb_get_version(void) {
    return 0x00050101u; /* NT 5.1 SP1 */
}
