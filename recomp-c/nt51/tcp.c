/*
 * NT 5.1 (Windows XP) tcpip.sys TCP core ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tcpip/driver/inc/tcp.h:
 *       MS_PER_TICK, MS_TO_TICKS, MIN_RETRAN_TICKS, DEL_ACK_TICKS,
 *       MIN_LOCAL_MSS, MAX_REMOTE_MSS, SEQ_GT/GTE/LT/LTE/EQ, TS_LT/LTE/GTE,
 *       TCB_CLOSED..TCB_TIME_WAIT, SYNC_STATE, SYNC_RCVD_STATE,
 *       GRACEFUL_CLOSED_STATE, DATA_RCV_STATE, DATA_SEND_STATE,
 *       TCP_FLAG_FIN/SYN/RST/PUSH/ACK/URG, TCP_OFFSET_MASK, TCP_HDR_SIZE,
 *       TCP_OPT_EOL/NOP/MSS/WS/SACK_PERMITTED/SACK/TS, TCP_MAXWIN,
 *       TCP_MAX_WINSHIFT, TCP_FLAG_WS/TS/SACK, REXMIT_TO, TCB state flags,
 *       TCB_CLOSE_* reasons.
 *   - net/tcpip/driver/tcp/tcb.h:
 *       ROR8, TCB_HASH, MAX_REXMIT_CNT, MAX_CONNECT_REXMIT_CNT.
 *   - net/tcpip/driver/tcp/tcpconn.h:
 *       CONN_INDEX, CONN_BLOCKID, CONN_INST, MAKE_CONN_ID, INVALID_CONN_ID.
 *   - net/tcpip/driver/tcp/tlcommon.h:
 *       PHXSUM IPv4 pseudo-header checksum definition.
 *   - net/tcpip/driver/tcp/tcpsend.c:
 *       InitSendState (initial smrtt, delta, rexmit, phxsum).
 *   - net/tcpip/driver/tcp/tcprcv.c:
 *       FindMSSAndOptions (MSS, WS, SACK Permitted, SACK blocks, TS),
 *       Jacobson-Karels SRTT/delta/rexmit update (alpha=1/8, beta=1/4),
 *       RFC 793 state transitions.
 *
 * Also follows RFC 793, RFC 1323 (WS, TS), and RFC 2018 (SACK).
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit exported parameters use BYTE (uint8_t) to avoid wasm32
 * signed-char sign extension mismatches when called from JS.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types (wasm32 ILP32 matches Win32 32-bit layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef int32_t  SeqNum;

/* ---- NT 5.1 TCP constants (net/tcpip/driver/inc/tcp.h) ---- */

#define PROTOCOL_TCP            6u
#define MIN_LOCAL_MSS           88u
#define MAX_REMOTE_MSS          536u
#define TCP_MIN_HDR_SIZE        20u
#define TCP_MAX_HDR_SIZE        60u
#define TCP_MAX_OPT_SIZE        40u

#define MS_PER_TICK             100u
#define MS_TO_TICKS(m)          ((m) / MS_PER_TICK)
#define MIN_RETRAN_TICKS        3u
#define DEL_ACK_TICKS           2u
#define MAX_DEL_ACK_TICKS       6u
#define DEFAULT_MAX_REXMIT_TO   2400u /* 240s = 2*MSL in 100ms ticks */

#define MAX_REXMIT_CNT          5u
#define MAX_CONNECT_REXMIT_CNT  2u

/* TCP states (RFC 793 / NT 5.1 tcp.h) */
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

/* Wire TCP flags (low byte of header flags field) */
#define TCP_WIRE_FIN            0x01u
#define TCP_WIRE_SYN            0x02u
#define TCP_WIRE_RST            0x04u
#define TCP_WIRE_PSH            0x08u
#define TCP_WIRE_ACK            0x10u
#define TCP_WIRE_URG            0x20u
#define TCP_WIRE_ECE            0x40u
#define TCP_WIRE_CWR            0x80u

/* TCP options (tcp.h, RFC 1323, RFC 2018) */
#define TCP_OPT_EOL             0u
#define TCP_OPT_NOP             1u
#define TCP_OPT_MSS             2u
#define MSS_OPT_SIZE            4u
#define TCP_OPT_WS              3u
#define WS_OPT_SIZE             3u
#define TCP_SACK_PERMITTED_OPT  4u
#define SACK_PERMITTED_OPT_SIZE 2u
#define TCP_OPT_SACK            5u
#define TCP_OPT_TS              8u
#define TS_OPT_SIZE             10u
#define ALIGNED_TS_OPT_SIZE     12u

#define TCP_MAXWIN              65535u
#define TCP_MAX_WINSHIFT        14u

/* Option bitmask flags in tcb_tcpopts / host_opts (tcp.h) */
#define TCP_FLAG_WS             0x00000001u
#define TCP_FLAG_TS             0x00000002u
#define TCP_FLAG_SACK           0x00000004u

/* Extra parsed option presence flags */
#define TCP_OPT_FOUND_MSS       0x00000010u
#define TCP_OPT_FOUND_SACK_BLK  0x00000020u

/* TCB flags (tcp.h) */
#define WINDOW_SET              0x00000001u
#define CONN_ACCEPTED           0x00000004u
#define ACTIVE_OPEN             0x00000008u
#define NEED_ACK                0x00000200u
#define NEED_OUTPUT             0x00000400u
#define FIN_NEEDED              0x00010000u
#define NAGLING                 0x00020000u
#define FLOW_CNTLD              0x00080000u
#define SCALE_CWIN              0x08000000u
#define FIN_OUTSTANDING         0x10000000u
#define FIN_SENT                0x20000000u
#define NEED_RST                0x40000000u

/* Close reasons (tcp.h) */
#define TCB_CLOSE_RST           0x80u
#define TCB_CLOSE_ABORTED       0x40u
#define TCB_CLOSE_TIMEOUT       0x20u
#define TCB_CLOSE_REFUSED       0x10u
#define TCB_CLOSE_UNREACH       0x08u
#define TCB_CLOSE_SUCCESS       0x01u

/* Action flags returned by state machine transitions */
#define TCP_ACT_NONE            0x00000000u
#define TCP_ACT_DROP            0x00000001u
#define TCP_ACT_SEND_SYN        0x00000002u
#define TCP_ACT_SEND_SYNACK     0x00000004u
#define TCP_ACT_SEND_ACK        0x00000008u
#define TCP_ACT_SEND_FIN        0x00000010u
#define TCP_ACT_SEND_RST        0x00000020u
#define TCP_ACT_DELIVER_DATA    0x00000040u
#define TCP_ACT_ESTABLISHED     0x00000080u
#define TCP_ACT_CLOSED          0x00000100u
#define TCP_ACT_START_TW        0x00000200u
#define TCP_ACT_BAD_XSUM        0x00000400u
#define TCP_ACT_BAD_HDR         0x00000800u
#define TCP_ACT_DUP_ACK         0x00001000u

/* TCB field IDs for tcp_tcb_get_field / tcp_tcb_set_field */
#define TCB_F_STATE             0u
#define TCB_F_SADDR             1u
#define TCB_F_DADDR             2u
#define TCB_F_SPORT             3u
#define TCB_F_DPORT             4u
#define TCB_F_MSS               5u
#define TCB_F_REMMSS            6u
#define TCB_F_TCPOPTS           7u
#define TCB_F_SNDWINSCALE       8u
#define TCB_F_RCVWINSCALE       9u
#define TCB_F_RCVNEXT           10u
#define TCB_F_RCVWIN            11u
#define TCB_F_DEFAULTWIN        12u
#define TCB_F_SENDUNA           13u
#define TCB_F_SENDNEXT          14u
#define TCB_F_SENDMAX           15u
#define TCB_F_SENDWIN           16u
#define TCB_F_UNACKED           17u
#define TCB_F_MAXWIN            18u
#define TCB_F_CWIN              19u
#define TCB_F_SSTHRESH          20u
#define TCB_F_SENDWL1           21u
#define TCB_F_SENDWL2           22u
#define TCB_F_PHXSUM            23u
#define TCB_F_SMRTT             24u
#define TCB_F_DELTA             25u
#define TCB_F_REXMIT            26u
#define TCB_F_REXMITCNT         27u
#define TCB_F_FLAGS             28u
#define TCB_F_CLOSEREASON       29u
#define TCB_F_DUP               30u
#define TCB_F_TSRECENT          31u
#define TCB_F_LASTACK           32u
#define TCB_F_LAST_ACTION       33u
#define TCB_F_SACK_COUNT        34u
#define TCB_F_MAX_REXMIT_TO     35u
#define TCB_F_RTT               36u
#define TCB_F_RTTSEQ            37u

/* Sequence wrap-around macros (tcp.h) */
#define SEQ_GT(a, b)            ((SeqNum)((a) - (b)) > 0)
#define SEQ_GTE(a, b)           ((SeqNum)((a) - (b)) >= 0)
#define SEQ_LT(a, b)            ((SeqNum)((a) - (b)) < 0)
#define SEQ_LTE(a, b)           ((SeqNum)((a) - (b)) <= 0)
#define SEQ_EQ(a, b)            ((a) == (b))

#define ROR8(x) ((WORD)(((WORD)(x) >> 1) | (WORD)(((WORD)(x) & 1u) << 15)))
#define MIN_U32(a, b)           ((a) < (b) ? (a) : (b))
#define MAX_U32(a, b)           ((a) > (b) ? (a) : (b))

/* ---- Static pools (zero heap, zero imports) ---- */

#define TCP_MAX_TCBS            64u
#define TCP_MAX_SACK_BLOCKS     4u
#define TCP_SCRATCH_SIZE        4096u

typedef struct TCP_SACK_BLOCK {
    DWORD begin;
    DWORD end;
} TCP_SACK_BLOCK;

typedef struct TCP_TCB_SLOT {
    BYTE  used;
    BYTE  state;
    BYTE  rexmitcnt;
    BYTE  closereason;

    DWORD saddr;
    DWORD daddr;
    WORD  sport;
    WORD  dport;

    WORD  mss;
    WORD  remmss;
    WORD  tcpopts;
    WORD  dup;

    BYTE  sndwinscale;
    BYTE  rcvwinscale;
    BYTE  sack_count;
    BYTE  reserved0;

    DWORD rcvnext;
    DWORD rcvwin;
    DWORD defaultwin;

    DWORD senduna;
    DWORD sendnext;
    DWORD sendmax;
    DWORD sendwin;
    DWORD unacked;
    DWORD maxwin;
    DWORD cwin;
    DWORD ssthresh;
    DWORD sendwl1;
    DWORD sendwl2;
    DWORD lastack;

    DWORD phxsum;
    DWORD flags;

    DWORD rttseq;
    DWORD rtt;
    DWORD smrtt;
    DWORD delta;
    DWORD rexmit;
    DWORD max_rexmit_to;

    DWORD tsrecent;
    DWORD tsupdatetime;

    DWORD last_action;
    TCP_SACK_BLOCK sack_blocks[TCP_MAX_SACK_BLOCKS];
} TCP_TCB_SLOT;

static TCP_TCB_SLOT g_tcbs[TCP_MAX_TCBS];
static BYTE g_scratch[TCP_SCRATCH_SIZE];

/* ---- Freestanding byte/endian helpers ---- */

static void tcp_zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

static WORD rd_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

static void wr_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xffu);
    p[1] = (BYTE)(v & 0xffu);
}

static DWORD rd_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           (DWORD)p[3];
}

static void wr_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xffu);
    p[1] = (BYTE)((v >> 16) & 0xffu);
    p[2] = (BYTE)((v >> 8)  & 0xffu);
    p[3] = (BYTE)(v & 0xffu);
}

static DWORD rexmit_to_ticks(DWORD smrtt, DWORD delta) {
    return (((smrtt >> 2) + delta) >> 1);
}

static void init_tcb_send_state(TCP_TCB_SLOT *tcb, DWORD initial_rtt_ms) {
    /* Mirrors tcpsend.c InitSendState */
    tcb->rexmitcnt = 0u;
    tcb->rtt = 0u;
    tcb->smrtt = 0u;
    if (initial_rtt_ms > 3000u) {
        tcb->delta = MS_TO_TICKS(initial_rtt_ms * 2u);
        tcb->rexmit = MS_TO_TICKS(initial_rtt_ms);
    } else {
        tcb->delta = MS_TO_TICKS(6000u);
        tcb->rexmit = MS_TO_TICKS(3000u);
    }
    tcb->max_rexmit_to = DEFAULT_MAX_REXMIT_TO;
}

static void rtt_apply_sample(TCP_TCB_SLOT *tcb, INT sample_ticks) {
    /* Mirrors tcprcv.c Jacobson-Karels update (alpha=1/8, beta=1/4) */
    INT rtt = sample_ticks;
    INT abs_err;
    DWORD rto;

    tcb->rtt = 0u;
    rtt -= (INT)(tcb->smrtt >> 3);
    if ((INT)tcb->smrtt + rtt < 0) {
        tcb->smrtt = 0u;
    } else {
        tcb->smrtt = (DWORD)((INT)tcb->smrtt + rtt);
    }

    abs_err = (rtt >= 0) ? rtt : -rtt;
    abs_err -= (INT)(tcb->delta >> 3);
    if ((INT)tcb->delta + abs_err + abs_err < 0) {
        tcb->delta = 0u;
    } else {
        tcb->delta = (DWORD)((INT)tcb->delta + abs_err + abs_err);
    }

    rto = rexmit_to_ticks(tcb->smrtt, tcb->delta);
    rto = MAX_U32(rto, MIN_RETRAN_TICKS) + 1u;
    tcb->rexmit = MIN_U32(rto, tcb->max_rexmit_to);
}

static DWORD tcb_compute_phxsum(DWORD saddr_be, DWORD daddr_be, WORD tcp_len) {
    /* Mirrors tlcommon.h PHXSUM in big-endian byte order */
    DWORD sum = 0u;
    sum += (saddr_be >> 16) & 0xffffu;
    sum += saddr_be & 0xffffu;
    sum += (daddr_be >> 16) & 0xffffu;
    sum += daddr_be & 0xffffu;
    sum += (DWORD)PROTOCOL_TCP;
    sum += (DWORD)tcp_len;
    return sum;
}

static DWORD xsum_bytes_raw(const BYTE *buf, DWORD len, DWORD skip_offset) {
    /* One's complement sum of big-endian 16-bit words; optionally skips
     * the 2-byte checksum field at skip_offset (0xffffffff = no skip). */
    DWORD sum = 0u;
    DWORD i = 0u;
    while (i + 1u < len) {
        if (i != skip_offset) {
            sum += ((DWORD)buf[i] << 8) | (DWORD)buf[i + 1u];
        }
        i += 2u;
    }
    if (i < len) {
        if (i != skip_offset) {
            sum += ((DWORD)buf[i] << 8);
        }
    }
    return sum;
}

static WORD fold_sum(DWORD sum) {
    while (sum >> 16) {
        sum = (sum & 0xffffu) + (sum >> 16);
    }
    return (WORD)sum;
}

static void tcp_update_cwin_on_ack(TCP_TCB_SLOT *tcb, DWORD acked) {
    DWORD cwin = tcb->cwin;
    DWORD mss = tcb->mss;
    if (mss == 0u) {
        mss = MAX_REMOTE_MSS;
    }
    if (cwin < tcb->maxwin) {
        if (cwin < tcb->ssthresh) {
            cwin += (tcb->flags & SCALE_CWIN) ? acked : mss;
        } else {
            DWORD inc = (cwin > 0u) ? ((mss * mss) / cwin) : mss;
            cwin += (inc > 0u) ? inc : 1u;
        }
        if (cwin > tcb->maxwin) {
            cwin = tcb->maxwin;
        }
        tcb->cwin = cwin;
    }
}

static TCP_TCB_SLOT *get_tcb(INT idx) {
    if (idx < 0 || (DWORD)idx >= TCP_MAX_TCBS) {
        return NULL;
    }
    if (!g_tcbs[idx].used) {
        return NULL;
    }
    return &g_tcbs[idx];
}

/* ---- Exported scratch buffer & pool metadata ---- */

WASM_EXPORT DWORD tcp_scratch_ptr(void) {
    return (DWORD)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT DWORD tcp_scratch_size(void) {
    return TCP_SCRATCH_SIZE;
}

WASM_EXPORT DWORD tcp_max_tcbs(void) {
    return TCP_MAX_TCBS;
}

/* ---- Exported sequence number comparisons (tcp.h) ---- */

WASM_EXPORT DWORD tcp_seq_lt(DWORD a, DWORD b) {
    return SEQ_LT(a, b) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_seq_lte(DWORD a, DWORD b) {
    return SEQ_LTE(a, b) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_seq_gt(DWORD a, DWORD b) {
    return SEQ_GT(a, b) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_seq_gte(DWORD a, DWORD b) {
    return SEQ_GTE(a, b) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_seq_eq(DWORD a, DWORD b) {
    return SEQ_EQ(a, b) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_seq_in_window(DWORD seq, DWORD start, DWORD win) {
    if (win == 0u) {
        return (seq == start) ? 1u : 0u;
    }
    return (SEQ_GTE(seq, start) && SEQ_LT(seq, start + win)) ? 1u : 0u;
}

/* ---- Exported state predicates (tcp.h) ---- */

WASM_EXPORT DWORD tcp_state_sync(BYTE s) {
    return (s > TCB_SYN_RCVD) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_state_sync_rcvd(BYTE s) {
    return (s > TCB_SYN_SENT) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_state_graceful_closed(BYTE s) {
    return (s >= TCB_LAST_ACK) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_state_data_rcv(BYTE s) {
    return (s >= TCB_ESTAB && s <= TCB_FIN_WAIT2) ? 1u : 0u;
}

WASM_EXPORT DWORD tcp_state_data_send(BYTE s) {
    return (s == TCB_ESTAB || s == TCB_CLOSE_WAIT) ? 1u : 0u;
}

/* ---- Exported TCB hash (tcb.h) and ConnID helpers (tcpconn.h) ---- */

WASM_EXPORT DWORD tcp_tcb_hash(DWORD daddr_be, DWORD saddr_be, WORD dport, WORD sport, DWORD table_size) {
    WORD da0 = (WORD)((daddr_be >> 16) & 0xffffu);
    WORD da1 = (WORD)(daddr_be & 0xffffu);
    WORD h;
    if (table_size == 0u) {
        return 0u;
    }
    (void)saddr_be;
    h = ROR8((WORD)(ROR8((WORD)(ROR8((WORD)(dport + sport)) + da0)) + da1));
    return (DWORD)h & (table_size - 1u);
}

WASM_EXPORT DWORD tcp_make_conn_id(BYTE index, WORD block_id, BYTE inst) {
    return (((DWORD)inst) << 24) | (((DWORD)block_id) << 8) | (DWORD)index;
}

WASM_EXPORT DWORD tcp_conn_index(DWORD conn_id) {
    return conn_id & 0xffu;
}

WASM_EXPORT DWORD tcp_conn_block_id(DWORD conn_id) {
    return (conn_id & 0xffff00u) >> 8;
}

WASM_EXPORT DWORD tcp_conn_inst(DWORD conn_id) {
    return (conn_id >> 24) & 0xffu;
}

/* ---- Exported checksum & pseudo-header routines (tlcommon.h) ---- */

WASM_EXPORT DWORD tcp_phxsum(DWORD saddr_be, DWORD daddr_be, BYTE proto, WORD tcp_len) {
    DWORD sum = 0u;
    sum += (saddr_be >> 16) & 0xffffu;
    sum += saddr_be & 0xffffu;
    sum += (daddr_be >> 16) & 0xffffu;
    sum += daddr_be & 0xffffu;
    sum += (DWORD)proto;
    sum += (DWORD)tcp_len;
    return sum;
}

WASM_EXPORT WORD tcp_xsum_fold(DWORD sum) {
    return (WORD)(~fold_sum(sum));
}

WASM_EXPORT DWORD tcp_xsum_buf(DWORD init_sum, DWORD buf_ptr, DWORD len) {
    const BYTE *buf = (const BYTE *)(uintptr_t)buf_ptr;
    return init_sum + xsum_bytes_raw(buf, len, 0xffffffffu);
}

WASM_EXPORT WORD tcp_checksum(DWORD saddr_be, DWORD daddr_be, DWORD seg_ptr, DWORD seg_len) {
    const BYTE *seg = (const BYTE *)(uintptr_t)seg_ptr;
    DWORD sum;
    if (seg_len < TCP_MIN_HDR_SIZE) {
        return 0u;
    }
    sum = tcb_compute_phxsum(saddr_be, daddr_be, (WORD)seg_len);
    sum += xsum_bytes_raw(seg, seg_len, 16u);
    return (WORD)(~fold_sum(sum));
}

WASM_EXPORT WORD tcp_fill_checksum(DWORD saddr_be, DWORD daddr_be, DWORD seg_ptr, DWORD seg_len) {
    BYTE *seg = (BYTE *)(uintptr_t)seg_ptr;
    WORD xsum = tcp_checksum(saddr_be, daddr_be, seg_ptr, seg_len);
    if (seg_len >= TCP_MIN_HDR_SIZE) {
        wr_be16(seg + 16, xsum);
    }
    return xsum;
}

WASM_EXPORT DWORD tcp_verify_checksum(DWORD saddr_be, DWORD daddr_be, DWORD seg_ptr, DWORD seg_len) {
    const BYTE *seg = (const BYTE *)(uintptr_t)seg_ptr;
    DWORD sum;
    if (seg_len < TCP_MIN_HDR_SIZE) {
        return 0u;
    }
    sum = tcb_compute_phxsum(saddr_be, daddr_be, (WORD)seg_len);
    sum += xsum_bytes_raw(seg, seg_len, 0xffffffffu);
    return (fold_sum(sum) == 0xffffu) ? 1u : 0u;
}

/* ---- Exported 20-byte TCP header pack/parse (tcp.h) ---- */

WASM_EXPORT DWORD tcp_hdr_size(DWORD seg_ptr) {
    const BYTE *seg = (const BYTE *)(uintptr_t)seg_ptr;
    return (DWORD)((seg[12] & 0xf0u) >> 2);
}

WASM_EXPORT DWORD tcp_pack_header(
    DWORD out_ptr,
    WORD  sport,
    WORD  dport,
    DWORD seq,
    DWORD ack,
    BYTE  data_offset_words,
    BYTE  flags,
    WORD  window,
    WORD  urgent
) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    if (data_offset_words < 5u || data_offset_words > 15u) {
        return 0u;
    }
    wr_be16(out + 0, sport);
    wr_be16(out + 2, dport);
    wr_be32(out + 4, seq);
    wr_be32(out + 8, ack);
    out[12] = (BYTE)(data_offset_words << 4);
    out[13] = flags;
    wr_be16(out + 14, window);
    wr_be16(out + 16, 0u); /* checksum filled by tcp_fill_checksum */
    wr_be16(out + 18, urgent);
    return TCP_MIN_HDR_SIZE;
}

/*
 * Parses a TCP header into out_info_ptr (6 x DWORD = 24 bytes):
 *   [0] = (sport << 16) | dport
 *   [1] = seq
 *   [2] = ack
 *   [3] = (hdr_bytes << 16) | flags
 *   [4] = (window << 16) | urgent
 *   [5] = (xsum << 16) | payload_len
 * Returns 1 on success, 0 if truncated or invalid data offset.
 */
WASM_EXPORT DWORD tcp_parse_header(DWORD seg_ptr, DWORD seg_len, DWORD out_info_ptr) {
    const BYTE *seg = (const BYTE *)(uintptr_t)seg_ptr;
    DWORD *info = (DWORD *)(uintptr_t)out_info_ptr;
    WORD sport, dport, window, xsum, urgent;
    DWORD seq, ack, hdr_bytes, payload_len;
    BYTE flags;

    if (seg_len < TCP_MIN_HDR_SIZE) {
        return 0u;
    }
    hdr_bytes = (DWORD)((seg[12] & 0xf0u) >> 2);
    if (hdr_bytes < TCP_MIN_HDR_SIZE || hdr_bytes > seg_len) {
        return 0u;
    }

    sport = rd_be16(seg + 0);
    dport = rd_be16(seg + 2);
    seq = rd_be32(seg + 4);
    ack = rd_be32(seg + 8);
    flags = seg[13];
    window = rd_be16(seg + 14);
    xsum = rd_be16(seg + 16);
    urgent = rd_be16(seg + 18);
    payload_len = seg_len - hdr_bytes;

    info[0] = ((DWORD)sport << 16) | (DWORD)dport;
    info[1] = seq;
    info[2] = ack;
    info[3] = (hdr_bytes << 16) | (DWORD)flags;
    info[4] = ((DWORD)window << 16) | (DWORD)urgent;
    info[5] = ((DWORD)xsum << 16) | payload_len;
    return 1u;
}

/* ---- Exported TCP options pack/parse (MSS, WS, SACK, TS) ---- */

WASM_EXPORT DWORD tcp_opt_pack_mss(DWORD out_ptr, WORD mss) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    out[0] = TCP_OPT_MSS;
    out[1] = MSS_OPT_SIZE;
    wr_be16(out + 2, mss);
    return MSS_OPT_SIZE;
}

WASM_EXPORT DWORD tcp_opt_pack_ws(DWORD out_ptr, BYTE shift) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    if (shift > TCP_MAX_WINSHIFT) {
        shift = TCP_MAX_WINSHIFT;
    }
    out[0] = TCP_OPT_WS;
    out[1] = WS_OPT_SIZE;
    out[2] = shift;
    return WS_OPT_SIZE;
}

WASM_EXPORT DWORD tcp_opt_pack_sack_perm(DWORD out_ptr) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    out[0] = TCP_SACK_PERMITTED_OPT;
    out[1] = SACK_PERMITTED_OPT_SIZE;
    return SACK_PERMITTED_OPT_SIZE;
}

WASM_EXPORT DWORD tcp_opt_pack_ts(DWORD out_ptr, DWORD tsval, DWORD tsecr) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    out[0] = TCP_OPT_TS;
    out[1] = TS_OPT_SIZE;
    wr_be32(out + 2, tsval);
    wr_be32(out + 6, tsecr);
    return TS_OPT_SIZE;
}

WASM_EXPORT DWORD tcp_opt_pack_sack(DWORD out_ptr, DWORD blocks_ptr, DWORD count) {
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    const DWORD *blocks = (const DWORD *)(uintptr_t)blocks_ptr;
    DWORD i;
    BYTE opt_len;
    if (count == 0u) {
        return 0u;
    }
    if (count > TCP_MAX_SACK_BLOCKS) {
        count = TCP_MAX_SACK_BLOCKS;
    }
    opt_len = (BYTE)(2u + count * 8u);
    out[0] = TCP_OPT_SACK;
    out[1] = opt_len;
    for (i = 0u; i < count; i++) {
        wr_be32(out + 2u + i * 8u, blocks[i * 2u]);
        wr_be32(out + 6u + i * 8u, blocks[i * 2u + 1u]);
    }
    return (DWORD)opt_len;
}

WASM_EXPORT DWORD tcp_opt_pad_4(DWORD opt_ptr, DWORD len) {
    BYTE *opt = (BYTE *)(uintptr_t)opt_ptr;
    while ((len & 3u) != 0u && len < TCP_MAX_OPT_SIZE) {
        opt[len++] = TCP_OPT_NOP;
    }
    return len;
}

WASM_EXPORT DWORD tcp_opt_pack_syn(
    DWORD out_ptr,
    WORD  mss,
    BYTE  enable_ws,
    BYTE  ws_shift,
    BYTE  enable_sack,
    BYTE  enable_ts,
    DWORD tsval,
    DWORD tsecr
) {
    DWORD off = 0u;
    BYTE *out = (BYTE *)(uintptr_t)out_ptr;
    if (mss > 0u) {
        off += tcp_opt_pack_mss(out_ptr + off, mss);
    }
    if (enable_sack) {
        off += tcp_opt_pack_sack_perm(out_ptr + off);
    }
    if (enable_ts) {
        off += tcp_opt_pack_ts(out_ptr + off, tsval, tsecr);
    }
    if (enable_ws) {
        off += tcp_opt_pack_ws(out_ptr + off, ws_shift);
    }
    while ((off & 3u) != 0u && off < TCP_MAX_OPT_SIZE) {
        out[off++] = TCP_OPT_EOL;
    }
    return off;
}

/*
 * Ports NT 5.1 tcprcv.c FindMSSAndOptions.
 * Parses options from a full TCP segment starting at seg_ptr (seg_len bytes).
 * Output layout at out_opts_ptr (16 x DWORD = 64 bytes):
 *   [0]  found_flags (TCP_FLAG_WS/TS/SACK, TCP_OPT_FOUND_MSS/SACK_BLK)
 *   [1]  mss (defaults to MAX_REMOTE_MSS=536 if absent on SYN)
 *   [2]  ws_shift (clamped to TCP_MAX_WINSHIFT=14)
 *   [3]  tsval
 *   [4]  tsecr
 *   [5]  sack_count (0..4)
 *   [6..13] sack_blocks[0..3] (begin, end)
 *   [14] opt_bytes_len
 *   [15] had_malformed (0 or 1)
 * Returns negotiated MSS (or 0 on invalid header).
 */
WASM_EXPORT DWORD tcp_opt_parse(
    DWORD seg_ptr,
    DWORD seg_len,
    BYTE  is_syn,
    DWORD host_opts,
    DWORD out_opts_ptr
) {
    const BYTE *seg = (const BYTE *)(uintptr_t)seg_ptr;
    DWORD *out = (DWORD *)(uintptr_t)out_opts_ptr;
    DWORD hdr_bytes, opt_size, i;
    const BYTE *opt_ptr;
    WORD temp_mss = 0u;
    DWORD found_flags = 0u;
    DWORD ws_shift = 0u;
    DWORD tsval = 0u;
    DWORD tsecr = 0u;
    DWORD sack_count = 0u;
    DWORD had_malformed = 0u;

    for (i = 0u; i < 16u; i++) {
        out[i] = 0u;
    }

    if (seg_len < TCP_MIN_HDR_SIZE) {
        return 0u;
    }
    hdr_bytes = (DWORD)((seg[12] & 0xf0u) >> 2);
    if (hdr_bytes < TCP_MIN_HDR_SIZE || hdr_bytes > seg_len) {
        return 0u;
    }

    opt_size = hdr_bytes - TCP_MIN_HDR_SIZE;
    opt_ptr = seg + TCP_MIN_HDR_SIZE;
    out[14] = opt_size;

    while (opt_size > 0u) {
        BYTE kind = opt_ptr[0];
        if (kind == TCP_OPT_EOL) {
            break;
        }
        if (kind == TCP_OPT_NOP) {
            opt_ptr++;
            opt_size--;
            continue;
        }
        if (opt_size < 2u) {
            had_malformed = 1u;
            break;
        }
        {
            BYTE olen = opt_ptr[1];
            if (olen < 2u || olen > opt_size) {
                had_malformed = 1u;
                break;
            }
            if (kind == TCP_OPT_MSS && olen == MSS_OPT_SIZE) {
                if (is_syn) {
                    WORD m = rd_be16(opt_ptr + 2);
                    if (m != 0u) {
                        temp_mss = m;
                        found_flags |= TCP_OPT_FOUND_MSS;
                    }
                }
            } else if (kind == TCP_OPT_WS && olen == WS_OPT_SIZE) {
                if (is_syn && (host_opts & TCP_FLAG_WS)) {
                    ws_shift = (DWORD)opt_ptr[2];
                    if (ws_shift > TCP_MAX_WINSHIFT) {
                        ws_shift = TCP_MAX_WINSHIFT;
                    }
                    found_flags |= TCP_FLAG_WS;
                }
            } else if (kind == TCP_OPT_TS && olen == TS_OPT_SIZE) {
                if (host_opts & TCP_FLAG_TS) {
                    tsval = rd_be32(opt_ptr + 2);
                    tsecr = rd_be32(opt_ptr + 6);
                    found_flags |= TCP_FLAG_TS;
                }
            } else if (kind == TCP_SACK_PERMITTED_OPT && olen == SACK_PERMITTED_OPT_SIZE) {
                if (is_syn && (host_opts & TCP_FLAG_SACK)) {
                    found_flags |= TCP_FLAG_SACK;
                }
            } else if (kind == TCP_OPT_SACK && (host_opts & TCP_FLAG_SACK)) {
                DWORD body = (DWORD)(olen - 2u);
                if (body > 0u && (body & 7u) == 0u) {
                    DWORD nblk = body >> 3;
                    DWORD b;
                    if (nblk > TCP_MAX_SACK_BLOCKS) {
                        nblk = TCP_MAX_SACK_BLOCKS;
                    }
                    for (b = 0u; b < nblk; b++) {
                        out[6u + b * 2u] = rd_be32(opt_ptr + 2u + b * 8u);
                        out[7u + b * 2u] = rd_be32(opt_ptr + 6u + b * 8u);
                    }
                    sack_count = nblk;
                    found_flags |= TCP_OPT_FOUND_SACK_BLK;
                } else {
                    had_malformed = 1u;
                }
            }
            opt_ptr += olen;
            opt_size -= olen;
        }
    }

    if (temp_mss == 0u && is_syn) {
        temp_mss = MAX_REMOTE_MSS;
    }

    out[0] = found_flags;
    out[1] = (DWORD)temp_mss;
    out[2] = ws_shift;
    out[3] = tsval;
    out[4] = tsecr;
    out[5] = sack_count;
    out[15] = had_malformed;
    return (DWORD)temp_mss;
}

/* ---- Exported Jacobson-Karels RTT estimator (tcp.h / tcprcv.c) ---- */

WASM_EXPORT DWORD tcp_ms_to_ticks(DWORD ms) {
    return MS_TO_TICKS(ms);
}

WASM_EXPORT DWORD tcp_rtt_calc_rto(DWORD smrtt, DWORD delta) {
    DWORD rto = rexmit_to_ticks(smrtt, delta);
    rto = MAX_U32(rto, MIN_RETRAN_TICKS) + 1u;
    return MIN_U32(rto, DEFAULT_MAX_REXMIT_TO);
}

WASM_EXPORT DWORD tcp_rtt_init(INT idx, DWORD initial_rtt_ms) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb) {
        return 0u;
    }
    init_tcb_send_state(tcb, initial_rtt_ms);
    return tcb->rexmit;
}

WASM_EXPORT DWORD tcp_rtt_sample(INT idx, DWORD sample_ticks) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb) {
        return 0u;
    }
    rtt_apply_sample(tcb, (INT)sample_ticks);
    return tcb->rexmit;
}

WASM_EXPORT DWORD tcp_rtt_backoff(INT idx) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    DWORD doubled;
    if (!tcb) {
        return 0u;
    }
    tcb->rexmitcnt++;
    doubled = tcb->rexmit << 1;
    tcb->rexmit = MIN_U32(doubled, tcb->max_rexmit_to);
    return tcb->rexmit;
}

/* ---- Exported TCB static pool management ---- */

WASM_EXPORT void tcp_reset_all(void) {
    tcp_zero_bytes((BYTE *)&g_tcbs[0], (DWORD)sizeof(g_tcbs));
}

WASM_EXPORT INT tcp_tcb_alloc(DWORD saddr_be, DWORD daddr_be, WORD sport, WORD dport, DWORD iss) {
    DWORD i;
    TCP_TCB_SLOT *tcb;
    for (i = 0u; i < TCP_MAX_TCBS; i++) {
        if (!g_tcbs[i].used) {
            tcb = &g_tcbs[i];
            tcp_zero_bytes((BYTE *)tcb, (DWORD)sizeof(TCP_TCB_SLOT));
            tcb->used = 1u;
            tcb->state = TCB_CLOSED;
            tcb->saddr = saddr_be;
            tcb->daddr = daddr_be;
            tcb->sport = sport;
            tcb->dport = dport;
            tcb->mss = MAX_REMOTE_MSS;
            tcb->remmss = MAX_REMOTE_MSS;
            tcb->defaultwin = TCP_MAXWIN;
            tcb->rcvwin = TCP_MAXWIN;
            tcb->maxwin = TCP_MAXWIN;
            tcb->cwin = MAX_REMOTE_MSS * 2u;
            tcb->ssthresh = TCP_MAXWIN;
            tcb->senduna = iss;
            tcb->sendnext = iss;
            tcb->sendmax = iss;
            tcb->phxsum = tcb_compute_phxsum(saddr_be, daddr_be, 0u);
            tcb->flags = NAGLING;
            init_tcb_send_state(tcb, 0u);
            return (INT)i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD tcp_tcb_free(INT idx) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb) {
        return 0u;
    }
    tcp_zero_bytes((BYTE *)tcb, (DWORD)sizeof(TCP_TCB_SLOT));
    return 1u;
}

WASM_EXPORT DWORD tcp_tcb_count(void) {
    DWORD i, n = 0u;
    for (i = 0u; i < TCP_MAX_TCBS; i++) {
        if (g_tcbs[i].used) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT INT tcp_tcb_find(DWORD saddr_be, DWORD daddr_be, WORD sport, WORD dport) {
    DWORD i;
    for (i = 0u; i < TCP_MAX_TCBS; i++) {
        if (g_tcbs[i].used &&
            g_tcbs[i].saddr == saddr_be &&
            g_tcbs[i].daddr == daddr_be &&
            g_tcbs[i].sport == sport &&
            g_tcbs[i].dport == dport) {
            return (INT)i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD tcp_tcb_get_state(INT idx) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    return tcb ? (DWORD)tcb->state : 0xffffffffu;
}

WASM_EXPORT DWORD tcp_tcb_set_state(INT idx, BYTE state) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb || state > TCB_TIME_WAIT) {
        return 0u;
    }
    tcb->state = state;
    return 1u;
}

WASM_EXPORT DWORD tcp_tcb_get_field(INT idx, DWORD field_id) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb) {
        return 0u;
    }
    switch (field_id) {
    case TCB_F_STATE:         return (DWORD)tcb->state;
    case TCB_F_SADDR:         return tcb->saddr;
    case TCB_F_DADDR:         return tcb->daddr;
    case TCB_F_SPORT:         return (DWORD)tcb->sport;
    case TCB_F_DPORT:         return (DWORD)tcb->dport;
    case TCB_F_MSS:           return (DWORD)tcb->mss;
    case TCB_F_REMMSS:        return (DWORD)tcb->remmss;
    case TCB_F_TCPOPTS:       return (DWORD)tcb->tcpopts;
    case TCB_F_SNDWINSCALE:   return (DWORD)tcb->sndwinscale;
    case TCB_F_RCVWINSCALE:   return (DWORD)tcb->rcvwinscale;
    case TCB_F_RCVNEXT:       return tcb->rcvnext;
    case TCB_F_RCVWIN:        return tcb->rcvwin;
    case TCB_F_DEFAULTWIN:    return tcb->defaultwin;
    case TCB_F_SENDUNA:       return tcb->senduna;
    case TCB_F_SENDNEXT:      return tcb->sendnext;
    case TCB_F_SENDMAX:       return tcb->sendmax;
    case TCB_F_SENDWIN:       return tcb->sendwin;
    case TCB_F_UNACKED:       return tcb->unacked;
    case TCB_F_MAXWIN:        return tcb->maxwin;
    case TCB_F_CWIN:          return tcb->cwin;
    case TCB_F_SSTHRESH:      return tcb->ssthresh;
    case TCB_F_SENDWL1:       return tcb->sendwl1;
    case TCB_F_SENDWL2:       return tcb->sendwl2;
    case TCB_F_PHXSUM:        return tcb->phxsum;
    case TCB_F_SMRTT:         return tcb->smrtt;
    case TCB_F_DELTA:         return tcb->delta;
    case TCB_F_REXMIT:        return tcb->rexmit;
    case TCB_F_REXMITCNT:     return (DWORD)tcb->rexmitcnt;
    case TCB_F_FLAGS:         return tcb->flags;
    case TCB_F_CLOSEREASON:   return (DWORD)tcb->closereason;
    case TCB_F_DUP:           return (DWORD)tcb->dup;
    case TCB_F_TSRECENT:      return tcb->tsrecent;
    case TCB_F_LASTACK:       return tcb->lastack;
    case TCB_F_LAST_ACTION:   return tcb->last_action;
    case TCB_F_SACK_COUNT:    return (DWORD)tcb->sack_count;
    case TCB_F_MAX_REXMIT_TO: return tcb->max_rexmit_to;
    case TCB_F_RTT:           return tcb->rtt;
    case TCB_F_RTTSEQ:        return tcb->rttseq;
    default:                  return 0u;
    }
}

WASM_EXPORT DWORD tcp_tcb_set_field(INT idx, DWORD field_id, DWORD val) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb) {
        return 0u;
    }
    switch (field_id) {
    case TCB_F_STATE:         if (val > TCB_TIME_WAIT) return 0u; tcb->state = (BYTE)val; return 1u;
    case TCB_F_SADDR:         tcb->saddr = val; return 1u;
    case TCB_F_DADDR:         tcb->daddr = val; return 1u;
    case TCB_F_SPORT:         tcb->sport = (WORD)val; return 1u;
    case TCB_F_DPORT:         tcb->dport = (WORD)val; return 1u;
    case TCB_F_MSS:           tcb->mss = (WORD)val; return 1u;
    case TCB_F_REMMSS:        tcb->remmss = (WORD)val; return 1u;
    case TCB_F_TCPOPTS:       tcb->tcpopts = (WORD)val; return 1u;
    case TCB_F_SNDWINSCALE:   tcb->sndwinscale = (BYTE)MIN_U32(val, TCP_MAX_WINSHIFT); return 1u;
    case TCB_F_RCVWINSCALE:   tcb->rcvwinscale = (BYTE)MIN_U32(val, TCP_MAX_WINSHIFT); return 1u;
    case TCB_F_RCVNEXT:       tcb->rcvnext = val; return 1u;
    case TCB_F_RCVWIN:        tcb->rcvwin = val; return 1u;
    case TCB_F_DEFAULTWIN:    tcb->defaultwin = val; return 1u;
    case TCB_F_SENDUNA:       tcb->senduna = val; return 1u;
    case TCB_F_SENDNEXT:      tcb->sendnext = val; return 1u;
    case TCB_F_SENDMAX:       tcb->sendmax = val; return 1u;
    case TCB_F_SENDWIN:       tcb->sendwin = val; return 1u;
    case TCB_F_UNACKED:       tcb->unacked = val; return 1u;
    case TCB_F_MAXWIN:        tcb->maxwin = val; return 1u;
    case TCB_F_CWIN:          tcb->cwin = val; return 1u;
    case TCB_F_SSTHRESH:      tcb->ssthresh = val; return 1u;
    case TCB_F_SENDWL1:       tcb->sendwl1 = val; return 1u;
    case TCB_F_SENDWL2:       tcb->sendwl2 = val; return 1u;
    case TCB_F_SMRTT:         tcb->smrtt = val; return 1u;
    case TCB_F_DELTA:         tcb->delta = val; return 1u;
    case TCB_F_REXMIT:        tcb->rexmit = val; return 1u;
    case TCB_F_REXMITCNT:     tcb->rexmitcnt = (BYTE)val; return 1u;
    case TCB_F_FLAGS:         tcb->flags = val; return 1u;
    case TCB_F_CLOSEREASON:   tcb->closereason = (BYTE)val; return 1u;
    case TCB_F_DUP:           tcb->dup = (WORD)val; return 1u;
    case TCB_F_TSRECENT:      tcb->tsrecent = val; return 1u;
    case TCB_F_MAX_REXMIT_TO: tcb->max_rexmit_to = val; return 1u;
    case TCB_F_RTT:           tcb->rtt = val; return 1u;
    case TCB_F_RTTSEQ:        tcb->rttseq = val; return 1u;
    default:                  return 0u;
    }
}

/* ---- Exported RFC 793 state machine transitions ---- */

WASM_EXPORT DWORD tcp_tcb_listen(INT idx) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb || tcb->state != TCB_CLOSED) {
        return TCP_ACT_DROP;
    }
    tcb->state = TCB_LISTEN;
    tcb->last_action = TCP_ACT_NONE;
    return TCP_ACT_NONE;
}

WASM_EXPORT DWORD tcp_tcb_connect(INT idx, DWORD iss) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb || tcb->state != TCB_CLOSED) {
        return TCP_ACT_DROP;
    }
    tcb->senduna = iss;
    tcb->sendnext = iss + 1u;
    tcb->sendmax = iss + 1u;
    tcb->unacked = 1u;
    tcb->flags |= ACTIVE_OPEN;
    tcb->state = TCB_SYN_SENT;
    tcb->last_action = TCP_ACT_SEND_SYN;
    return TCP_ACT_SEND_SYN;
}

WASM_EXPORT DWORD tcp_tcb_close(INT idx) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    DWORD act = TCP_ACT_NONE;
    if (!tcb) {
        return TCP_ACT_DROP;
    }
    switch (tcb->state) {
    case TCB_CLOSED:
        act = TCP_ACT_DROP;
        break;
    case TCB_LISTEN:
    case TCB_SYN_SENT:
        tcb->state = TCB_CLOSED;
        tcb->closereason = TCB_CLOSE_SUCCESS;
        act = TCP_ACT_CLOSED;
        break;
    case TCB_SYN_RCVD:
    case TCB_ESTAB:
        tcb->state = TCB_FIN_WAIT1;
        tcb->flags |= (FIN_SENT | FIN_OUTSTANDING);
        tcb->sendnext += 1u;
        if (SEQ_GT(tcb->sendnext, tcb->sendmax)) {
            tcb->sendmax = tcb->sendnext;
        }
        tcb->unacked += 1u;
        act = TCP_ACT_SEND_FIN;
        break;
    case TCB_CLOSE_WAIT:
        tcb->state = TCB_LAST_ACK;
        tcb->flags |= (FIN_SENT | FIN_OUTSTANDING);
        tcb->sendnext += 1u;
        if (SEQ_GT(tcb->sendnext, tcb->sendmax)) {
            tcb->sendmax = tcb->sendnext;
        }
        tcb->unacked += 1u;
        act = TCP_ACT_SEND_FIN;
        break;
    default:
        /* FIN_WAIT1, FIN_WAIT2, CLOSING, LAST_ACK, TIME_WAIT */
        act = TCP_ACT_NONE;
        break;
    }
    tcb->last_action = act;
    return act;
}

WASM_EXPORT DWORD tcp_tcb_abort(INT idx) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    DWORD act = TCP_ACT_CLOSED;
    if (!tcb) {
        return TCP_ACT_DROP;
    }
    if (tcb->state >= TCB_SYN_RCVD && tcb->state <= TCB_CLOSE_WAIT) {
        act |= TCP_ACT_SEND_RST;
    }
    tcb->state = TCB_CLOSED;
    tcb->closereason = TCB_CLOSE_ABORTED;
    tcb->last_action = act;
    return act;
}

WASM_EXPORT DWORD tcp_tcb_time_wait_expire(INT idx) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    if (!tcb || tcb->state != TCB_TIME_WAIT) {
        return TCP_ACT_DROP;
    }
    tcb->state = TCB_CLOSED;
    tcb->closereason = TCB_CLOSE_SUCCESS;
    tcb->last_action = TCP_ACT_CLOSED;
    return TCP_ACT_CLOSED;
}

static DWORD seg_acceptable(const TCP_TCB_SLOT *tcb, DWORD seg_seq, DWORD seg_len) {
    DWORD rcv_nxt = tcb->rcvnext;
    DWORD rcv_win = tcb->rcvwin;
    DWORD rcv_end = rcv_nxt + rcv_win;
    if (seg_len == 0u) {
        if (rcv_win == 0u) {
            return (seg_seq == rcv_nxt) ? 1u : 0u;
        }
        return (SEQ_GTE(seg_seq, rcv_nxt) && SEQ_LT(seg_seq, rcv_end)) ? 1u : 0u;
    }
    if (rcv_win == 0u) {
        return 0u;
    }
    if (SEQ_GTE(seg_seq, rcv_nxt) && SEQ_LT(seg_seq, rcv_end)) {
        return 1u;
    }
    {
        DWORD seg_last = seg_seq + seg_len - 1u;
        if (SEQ_GTE(seg_last, rcv_nxt) && SEQ_LT(seg_last, rcv_end)) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * RFC 793 segment processing state machine covering all 11 states.
 * Returns TCP_ACT_* bitmask describing actions the caller must execute.
 */
WASM_EXPORT DWORD tcp_tcb_rcv_step(
    INT   idx,
    DWORD seg_seq,
    DWORD seg_ack,
    BYTE  seg_flags,
    WORD  seg_win,
    DWORD seg_len,
    DWORD now_tick
) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    DWORD act = TCP_ACT_NONE;
    BYTE has_syn = (BYTE)(seg_flags & TCP_WIRE_SYN);
    BYTE has_ack = (BYTE)(seg_flags & TCP_WIRE_ACK);
    BYTE has_fin = (BYTE)(seg_flags & TCP_WIRE_FIN);
    BYTE has_rst = (BYTE)(seg_flags & TCP_WIRE_RST);
    DWORD eff_len = seg_len + (has_syn ? 1u : 0u) + (has_fin ? 1u : 0u);
    DWORD scaled_win;

    if (!tcb) {
        return TCP_ACT_DROP;
    }
    scaled_win = ((DWORD)seg_win) << tcb->sndwinscale;

    /* 1. CLOSED */
    if (tcb->state == TCB_CLOSED) {
        act = has_rst ? TCP_ACT_DROP : TCP_ACT_SEND_RST;
        tcb->last_action = act;
        return act;
    }

    /* 2. LISTEN */
    if (tcb->state == TCB_LISTEN) {
        if (has_rst) {
            act = TCP_ACT_DROP;
        } else if (has_ack) {
            act = TCP_ACT_SEND_RST;
        } else if (has_syn) {
            tcb->rcvnext = seg_seq + 1u;
            tcb->sendmax = tcb->senduna + 1u;
            tcb->sendnext = tcb->senduna + 1u;
            tcb->unacked = 1u;
            tcb->sendwin = scaled_win;
            tcb->sendwl1 = seg_seq;
            tcb->sendwl2 = seg_ack;
            tcb->state = TCB_SYN_RCVD;
            act = TCP_ACT_SEND_SYNACK;
        } else {
            act = TCP_ACT_DROP;
        }
        tcb->last_action = act;
        return act;
    }

    /* 3. SYN_SENT */
    if (tcb->state == TCB_SYN_SENT) {
        if (has_ack) {
            if (SEQ_LTE(seg_ack, tcb->senduna) || SEQ_GT(seg_ack, tcb->sendnext)) {
                act = has_rst ? TCP_ACT_DROP : TCP_ACT_SEND_RST;
                tcb->last_action = act;
                return act;
            }
        }
        if (has_rst) {
            if (has_ack) {
                tcb->state = TCB_CLOSED;
                tcb->closereason = TCB_CLOSE_REFUSED;
                act = TCP_ACT_CLOSED;
            } else {
                act = TCP_ACT_DROP;
            }
            tcb->last_action = act;
            return act;
        }
        if (has_syn) {
            tcb->rcvnext = seg_seq + 1u;
            tcb->sendwin = scaled_win;
            tcb->sendwl1 = seg_seq;
            tcb->sendwl2 = seg_ack;
            if (has_ack) {
                tcb->senduna = seg_ack;
                tcb->unacked = (DWORD)(tcb->sendnext - tcb->senduna);
                if (tcb->rtt != 0u && SEQ_GT(seg_ack, tcb->rttseq)) {
                    rtt_apply_sample(tcb, (INT)(now_tick - tcb->rtt));
                }
                tcb->state = TCB_ESTAB;
                tcb->flags |= CONN_ACCEPTED;
                act = TCP_ACT_SEND_ACK | TCP_ACT_ESTABLISHED;
            } else {
                /* Simultaneous open */
                tcb->state = TCB_SYN_RCVD;
                act = TCP_ACT_SEND_SYNACK;
            }
        } else {
            act = TCP_ACT_DROP;
        }
        tcb->last_action = act;
        return act;
    }

    /* 4. Synchronized states: SYN_RCVD .. TIME_WAIT */
    if (!seg_acceptable(tcb, seg_seq, eff_len)) {
        act = has_rst ? TCP_ACT_DROP : TCP_ACT_SEND_ACK;
        tcb->last_action = act;
        return act;
    }

    /* RST processing */
    if (has_rst) {
        if (tcb->state == TCB_SYN_RCVD) {
            tcb->closereason = (tcb->flags & ACTIVE_OPEN) ? TCB_CLOSE_REFUSED : TCB_CLOSE_RST;
        } else {
            tcb->closereason = TCB_CLOSE_RST;
        }
        tcb->state = TCB_CLOSED;
        act = TCP_ACT_CLOSED;
        tcb->last_action = act;
        return act;
    }

    /* SYN in synchronized state is an error */
    if (has_syn) {
        tcb->state = TCB_CLOSED;
        tcb->closereason = TCB_CLOSE_RST;
        act = TCP_ACT_SEND_RST | TCP_ACT_CLOSED;
        tcb->last_action = act;
        return act;
    }

    /* ACK is required in synchronized states */
    if (!has_ack) {
        tcb->last_action = TCP_ACT_DROP;
        return TCP_ACT_DROP;
    }

    /* ACK handling per state */
    if (tcb->state == TCB_SYN_RCVD) {
        if (SEQ_GTE(seg_ack, tcb->senduna) && SEQ_LTE(seg_ack, tcb->sendnext)) {
            tcb->senduna = seg_ack;
            tcb->unacked = (DWORD)(tcb->sendnext - tcb->senduna);
            tcb->sendwin = scaled_win;
            tcb->sendwl1 = seg_seq;
            tcb->sendwl2 = seg_ack;
            tcb->state = TCB_ESTAB;
            tcb->flags |= CONN_ACCEPTED;
            act |= TCP_ACT_ESTABLISHED;
        } else {
            tcb->last_action = TCP_ACT_SEND_RST;
            return TCP_ACT_SEND_RST;
        }
    } else if (tcb->state == TCB_TIME_WAIT) {
        if (has_fin && seg_seq == tcb->rcvnext - 1u) {
            act |= TCP_ACT_SEND_ACK | TCP_ACT_START_TW;
        }
        tcb->last_action = act;
        return act;
    } else {
        if (SEQ_GT(seg_ack, tcb->sendnext)) {
            tcb->last_action = TCP_ACT_SEND_ACK;
            return TCP_ACT_SEND_ACK;
        }
        if (SEQ_GT(seg_ack, tcb->senduna)) {
            DWORD acked = (DWORD)(seg_ack - tcb->senduna);
            tcb->senduna = seg_ack;
            tcb->unacked = (DWORD)(tcb->sendnext - tcb->senduna);
            tcb->dup = 0u;
            if (tcb->rtt != 0u && SEQ_GT(seg_ack, tcb->rttseq)) {
                rtt_apply_sample(tcb, (INT)(now_tick - tcb->rtt));
            }
            tcp_update_cwin_on_ack(tcb, acked);
            if (tcb->state == TCB_FIN_WAIT1 && SEQ_EQ(seg_ack, tcb->sendnext) && (tcb->flags & FIN_SENT)) {
                tcb->state = TCB_FIN_WAIT2;
                tcb->flags &= ~FIN_OUTSTANDING;
            } else if (tcb->state == TCB_CLOSING && SEQ_EQ(seg_ack, tcb->sendnext) && (tcb->flags & FIN_SENT)) {
                tcb->state = TCB_TIME_WAIT;
                tcb->flags &= ~FIN_OUTSTANDING;
                act |= TCP_ACT_START_TW;
            } else if (tcb->state == TCB_LAST_ACK && SEQ_EQ(seg_ack, tcb->sendnext) && (tcb->flags & FIN_SENT)) {
                tcb->state = TCB_CLOSED;
                tcb->closereason = TCB_CLOSE_SUCCESS;
                tcb->flags &= ~FIN_OUTSTANDING;
                act |= TCP_ACT_CLOSED;
                tcb->last_action = act;
                return act;
            }
        } else if (seg_len == 0u && !has_fin && scaled_win == tcb->sendwin && SEQ_EQ(seg_ack, tcb->senduna)) {
            if (tcb->unacked > 0u) {
                tcb->dup++;
                act |= TCP_ACT_DUP_ACK;
            }
        }
        /* Window update check (RFC 793) */
        if (SEQ_LT(tcb->sendwl1, seg_seq) ||
            (SEQ_EQ(tcb->sendwl1, seg_seq) && SEQ_LTE(tcb->sendwl2, seg_ack))) {
            tcb->sendwin = scaled_win;
            tcb->sendwl1 = seg_seq;
            tcb->sendwl2 = seg_ack;
            if (scaled_win > tcb->maxwin) {
                tcb->maxwin = scaled_win;
            }
            if (scaled_win == 0u) {
                tcb->flags |= FLOW_CNTLD;
            } else {
                tcb->flags &= ~FLOW_CNTLD;
            }
        }
    }

    /* Payload text delivery */
    if (seg_len > 0u && (tcb->state == TCB_ESTAB || tcb->state == TCB_FIN_WAIT1 || tcb->state == TCB_FIN_WAIT2)) {
        if (SEQ_EQ(seg_seq, tcb->rcvnext)) {
            tcb->rcvnext += seg_len;
            act |= TCP_ACT_DELIVER_DATA | TCP_ACT_SEND_ACK;
        } else {
            act |= TCP_ACT_SEND_ACK;
        }
    }

    /* FIN processing */
    if (has_fin && SEQ_EQ(seg_seq + seg_len, tcb->rcvnext)) {
        tcb->rcvnext += 1u;
        act |= TCP_ACT_SEND_ACK;
        if (tcb->state == TCB_SYN_RCVD || tcb->state == TCB_ESTAB) {
            tcb->state = TCB_CLOSE_WAIT;
        } else if (tcb->state == TCB_FIN_WAIT1) {
            tcb->state = TCB_CLOSING;
        } else if (tcb->state == TCB_FIN_WAIT2) {
            tcb->state = TCB_TIME_WAIT;
            act |= TCP_ACT_START_TW;
        } else if (tcb->state == TCB_TIME_WAIT) {
            act |= TCP_ACT_START_TW;
        }
    }

    tcb->last_action = act;
    return act;
}

/*
 * End-to-end helper: verify checksum, parse header, parse options, update
 * peer MSS/WS/TS/SACK state, and step the RFC 793 state machine.
 */
WASM_EXPORT DWORD tcp_tcb_rcv_packet(
    INT   idx,
    DWORD saddr_be,
    DWORD daddr_be,
    DWORD seg_ptr,
    DWORD seg_len,
    DWORD host_opts,
    DWORD now_tick
) {
    TCP_TCB_SLOT *tcb = get_tcb(idx);
    DWORD hdr_info[6];
    DWORD opt_info[16];
    DWORD hdr_bytes, payload_len, seq, ack;
    WORD win;
    BYTE flags, is_syn;
    DWORD act;

    if (!tcb) {
        return TCP_ACT_DROP;
    }
    if (!tcp_verify_checksum(saddr_be, daddr_be, seg_ptr, seg_len)) {
        tcb->last_action = TCP_ACT_BAD_XSUM | TCP_ACT_DROP;
        return tcb->last_action;
    }
    if (!tcp_parse_header(seg_ptr, seg_len, (DWORD)(uintptr_t)&hdr_info[0])) {
        tcb->last_action = TCP_ACT_BAD_HDR | TCP_ACT_DROP;
        return tcb->last_action;
    }

    seq = hdr_info[1];
    ack = hdr_info[2];
    hdr_bytes = hdr_info[3] >> 16;
    flags = (BYTE)(hdr_info[3] & 0xffu);
    win = (WORD)(hdr_info[4] >> 16);
    payload_len = hdr_info[5] & 0xffffu;
    is_syn = (BYTE)((flags & TCP_WIRE_SYN) ? 1u : 0u);

    if (hdr_bytes > TCP_MIN_HDR_SIZE) {
        tcp_opt_parse(seg_ptr, seg_len, is_syn, host_opts, (DWORD)(uintptr_t)&opt_info[0]);
        if (is_syn) {
            if (opt_info[1] > 0u) {
                tcb->remmss = (WORD)opt_info[1];
                if (tcb->remmss < tcb->mss) {
                    tcb->mss = tcb->remmss;
                }
            }
            if (opt_info[0] & TCP_FLAG_WS) {
                tcb->tcpopts |= TCP_FLAG_WS;
                tcb->sndwinscale = (BYTE)opt_info[2];
            }
            if (opt_info[0] & TCP_FLAG_SACK) {
                tcb->tcpopts |= TCP_FLAG_SACK;
            }
        }
        if (opt_info[0] & TCP_FLAG_TS) {
            tcb->tcpopts |= TCP_FLAG_TS;
            tcb->tsrecent = opt_info[3];
            tcb->tsupdatetime = now_tick;
            if (opt_info[4] != 0u && (flags & TCP_WIRE_ACK)) {
                INT rtt_sample = (INT)(now_tick - opt_info[4]);
                if (rtt_sample >= 0) {
                    rtt_apply_sample(tcb, rtt_sample);
                }
            }
        }
        if (opt_info[0] & TCP_OPT_FOUND_SACK_BLK) {
            DWORD n = opt_info[5];
            DWORD b;
            tcb->sack_count = (BYTE)n;
            for (b = 0u; b < n && b < TCP_MAX_SACK_BLOCKS; b++) {
                tcb->sack_blocks[b].begin = opt_info[6u + b * 2u];
                tcb->sack_blocks[b].end = opt_info[7u + b * 2u];
            }
        }
    }

    act = tcp_tcb_rcv_step(idx, seq, ack, flags, win, payload_len, now_tick);
    return act;
}
