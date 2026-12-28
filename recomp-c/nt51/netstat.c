/*
 * NT 5.1 TCP/IP netstat.exe table and formatting helpers ported to
 * standalone freestanding C -> WebAssembly.
 *
 * Source references from Windows XP SP1 (NT 5.1):
 *   net/tcpip/commands/netstat/netstat.h
 *   net/tcpip/commands/netstat/netstat.c
 *   net/tcpip/commands/netstat/netstmsg.mc
 *   public/internal/net/inc/tcpinfo.h
 *   net/inc/icmp6.h
 *
 * ABI notes for wasm32-unknown-unknown:
 *   - Exported scalar parameters use uint32_t (no signed char / signext i8).
 *   - Large scratch and output buffers are static (64 KiB wasm stack).
 *   - No libc memcpy/memset calls and no 64-bit integer multiplication.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* net/tcpip/commands/netstat/netstat.c: protocol bitmasks */
#define PROTO_NONE   0x00U
#define PROTO_TCP    0x01U
#define PROTO_UDP    0x02U
#define PROTO_IP     0x04U
#define PROTO_ICMP   0x08U
#define PROTO_TCP6   0x10U
#define PROTO_UDP6   0x20U
#define PROTO_IP6    0x40U
#define PROTO_ICMP6  0x80U
#define PROTO_ALL    (PROTO_TCP | PROTO_UDP | PROTO_IP | PROTO_ICMP | \
                      PROTO_TCP6 | PROTO_UDP6 | PROTO_IP6 | PROTO_ICMP6)

/* net/tcpip/commands/netstat/netstat.c: limits */
#define MAX_ID_LENGTH         50U
#define MAX_RETRY_COUNT       10U
#define MAX_HOST_NAME_SIZE    260U
#define MAX_SERVICE_NAME_SIZE 200U

/* public/internal/net/inc/tcpinfo.h: TCP connection states */
#define TCP_CONN_CLOSED      1U
#define TCP_CONN_LISTEN      2U
#define TCP_CONN_SYN_SENT    3U
#define TCP_CONN_SYN_RCVD    4U
#define TCP_CONN_ESTAB       5U
#define TCP_CONN_FIN_WAIT1   6U
#define TCP_CONN_FIN_WAIT2   7U
#define TCP_CONN_CLOSE_WAIT  8U
#define TCP_CONN_CLOSING     9U
#define TCP_CONN_LAST_ACK    10U
#define TCP_CONN_TIME_WAIT   11U
#define TCP_DELETE_TCB       12U

/* public/internal/net/inc/tcpinfo.h: TCP RTO algorithms */
#define TCP_RTO_OTHER     1U
#define TCP_RTO_CONSTANT  2U
#define TCP_RTO_RSRE      3U
#define TCP_RTO_VANJ      4U

/* net/inc/icmp6.h: ICMPv6 message types */
#define ICMPv6_DESTINATION_UNREACHABLE   1U
#define ICMPv6_PACKET_TOO_BIG            2U
#define ICMPv6_TIME_EXCEEDED             3U
#define ICMPv6_PARAMETER_PROBLEM         4U
#define ICMPv6_ECHO_REQUEST              128U
#define ICMPv6_ECHO_REPLY                129U
#define ICMPv6_MULTICAST_LISTENER_QUERY  130U
#define ICMPv6_MULTICAST_LISTENER_REPORT 131U
#define ICMPv6_MULTICAST_LISTENER_DONE   132U
#define ICMPv6_ROUTER_SOLICIT            133U
#define ICMPv6_ROUTER_ADVERT             134U
#define ICMPv6_NEIGHBOR_SOLICIT          135U
#define ICMPv6_NEIGHBOR_ADVERT           136U
#define ICMPv6_REDIRECT                  137U
#define ICMPv6_ROUTER_RENUMBERING        138U

/* net/tcpip/commands/netstat/netstmsg.mc: message IDs */
#define MSG_TCP_RTOALGORITHM1        10055U
#define MSG_TCP_RTOALGORITHM2        10056U
#define MSG_TCP_RTOALGORITHM3        10057U
#define MSG_TCP_RTOALGORITHM4        10058U
#define MSG_TCP_RTOALGORITHMX        10059U
#define MSG_CONN_HDR                 10063U
#define MSG_CONN_ENTRY               10064U
#define MSG_CONN_STATE_CLOSED        10065U
#define MSG_CONN_STATE_LISTENING     10066U
#define MSG_CONN_STATE_SYNSENT       10067U
#define MSG_CONN_STATE_SYNRECV       10068U
#define MSG_CONN_STATE_ESTABLISHED   10069U
#define MSG_CONN_STATE_FIN_WAIT_1    10070U
#define MSG_CONN_STATE_FIN_WAIT_2    10071U
#define MSG_CONN_STATE_CLOSE_WAIT    10072U
#define MSG_CONN_STATE_CLOSING       10073U
#define MSG_CONN_STATE_LAST_ACK      10074U
#define MSG_CONN_STATE_TIME_WAIT     10075U
#define MSG_CONN_TYPE_TCP            10076U
#define MSG_CONN_TYPE_UDP            10077U
#define MSG_CONN_UDP_FORADDR         10078U
#define MSG_ICMP_DESTUNREACHS        10087U
#define MSG_ICMP_TIMEEXCDS           10088U
#define MSG_ICMP_PARMPROBS           10089U
#define MSG_ICMP_REDIRECTS           10091U
#define MSG_ICMP_ECHOS               10092U
#define MSG_ICMP_ECHOREPS            10093U
#define MSG_CONN_HDR_EX              10104U
#define MSG_CONN_ENTRY_EX            10105U
#define MSG_ICMP_PACKET_TOO_BIGS     10108U
#define MSG_ICMP_MLD_QUERY           10109U
#define MSG_ICMP_MLD_REPORT          10110U
#define MSG_ICMP_MLD_DONE            10111U
#define MSG_ICMP_ROUTER_SOLICIT      10112U
#define MSG_ICMP_ROUTER_ADVERT       10113U
#define MSG_ICMP_NEIGHBOR_SOLICIT    10114U
#define MSG_ICMP_NEIGHBOR_ADVERT     10115U
#define MSG_ICMP_ROUTER_RENUMBERING  10116U
#define MSG_ICMP6_TYPECOUNT          10117U

/* Option flags parsed from main() in netstat.c */
#define NS_FLAG_ALL      0x01U  /* -a */
#define NS_FLAG_ETHER    0x02U  /* -e */
#define NS_FLAG_NUM      0x04U  /* -n */
#define NS_FLAG_OWNER    0x08U  /* -o */
#define NS_FLAG_STAT     0x10U  /* -s */
#define NS_FLAG_PROTO    0x20U  /* -p */
#define NS_FLAG_ROUTE    0x40U  /* -r */
#define NS_FLAG_VERBOSE  0x80U  /* -v */

#define NS_WORK_BUF_SIZE 4096U
#define NS_OUT_BUF_SIZE  4096U

static uint8_t g_work_buf[NS_WORK_BUF_SIZE];
static uint8_t g_out_buf[NS_OUT_BUF_SIZE];
static uint32_t g_out_len = 0U;

/* Internal writer state for bounded ASCII formatting. */
typedef struct {
    uint8_t *buf;
    uint32_t cap;
    uint32_t pos;
    uint32_t overflow;
} NsWriter;

static uint32_t ns_strlen_local(const char *s) {
    uint32_t n = 0U;
    if (!s) {
        return 0U;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t ns_toupper_byte(uint32_t c) {
    c &= 0xFFU;
    if (c >= (uint32_t)'a' && c <= (uint32_t)'z') {
        return c - 32U;
    }
    return c;
}

static uint32_t ns_is_space(uint32_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1U : 0U;
}

static uint32_t ns_is_digit(uint32_t c) {
    return (c >= '0' && c <= '9') ? 1U : 0U;
}

static void ns_zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0U; i < count; i++) {
        dst[i] = 0U;
    }
}

static void ns_writer_init(NsWriter *w, uint8_t *buf, uint32_t cap) {
    w->buf = buf;
    w->cap = cap;
    w->pos = 0U;
    w->overflow = 0U;
    if (buf && cap > 0U) {
        buf[0] = 0U;
    }
}

static void ns_writer_putc(NsWriter *w, uint8_t ch) {
    if (!w->buf || w->cap == 0U) {
        w->overflow = 1U;
        return;
    }
    if (w->pos + 1U < w->cap) {
        w->buf[w->pos] = ch;
        w->pos++;
        w->buf[w->pos] = 0U;
    } else {
        w->overflow = 1U;
    }
}

static void ns_writer_puts(NsWriter *w, const char *s) {
    uint32_t i = 0U;
    if (!s) {
        return;
    }
    while (s[i] != '\0') {
        ns_writer_putc(w, (uint8_t)s[i]);
        i++;
    }
}

static void ns_writer_put_padded_left(NsWriter *w, const char *s, uint32_t width) {
    uint32_t len = ns_strlen_local(s);
    uint32_t i;
    ns_writer_puts(w, s);
    for (i = len; i < width; i++) {
        ns_writer_putc(w, ' ');
    }
}

static void ns_writer_put_u32(NsWriter *w, uint32_t val) {
    uint8_t digits[12];
    uint32_t n = 0U;
    if (val == 0U) {
        ns_writer_putc(w, '0');
        return;
    }
    while (val > 0U && n < 12U) {
        uint32_t q = val / 10U;
        uint32_t r = val - (q * 10U);
        digits[n] = (uint8_t)('0' + r);
        n++;
        val = q;
    }
    while (n > 0U) {
        n--;
        ns_writer_putc(w, digits[n]);
    }
}

static void ns_writer_put_u32_right(NsWriter *w, uint32_t val, uint32_t width) {
    uint8_t digits[12];
    uint32_t n = 0U;
    uint32_t i;
    if (val == 0U) {
        digits[0] = '0';
        n = 1U;
    } else {
        while (val > 0U && n < 12U) {
            uint32_t q = val / 10U;
            uint32_t r = val - (q * 10U);
            digits[n] = (uint8_t)('0' + r);
            n++;
            val = q;
        }
    }
    for (i = n; i < width; i++) {
        ns_writer_putc(w, ' ');
    }
    while (n > 0U) {
        n--;
        ns_writer_putc(w, digits[n]);
    }
}

static void ns_writer_put_u32_left(NsWriter *w, uint32_t val, uint32_t width) {
    uint32_t start = w->pos;
    uint32_t written;
    uint32_t i;
    ns_writer_put_u32(w, val);
    written = w->pos - start;
    for (i = written; i < width; i++) {
        ns_writer_putc(w, ' ');
    }
}

static void ns_writer_put_hex2(NsWriter *w, uint32_t val, uint32_t upper) {
    static const char hex_lo[] = "0123456789abcdef";
    static const char hex_hi[] = "0123456789ABCDEF";
    const char *tbl = upper ? hex_hi : hex_lo;
    ns_writer_putc(w, (uint8_t)tbl[(val >> 4) & 0x0FU]);
    ns_writer_putc(w, (uint8_t)tbl[val & 0x0FU]);
}

static void ns_writer_put_ipv4(NsWriter *w, uint32_t addr_net_order) {
    ns_writer_put_u32(w, addr_net_order & 0xFFU);
    ns_writer_putc(w, '.');
    ns_writer_put_u32(w, (addr_net_order >> 8) & 0xFFU);
    ns_writer_putc(w, '.');
    ns_writer_put_u32(w, (addr_net_order >> 16) & 0xFFU);
    ns_writer_putc(w, '.');
    ns_writer_put_u32(w, (addr_net_order >> 24) & 0xFFU);
}

static uint32_t ns_copy_cstr(uint8_t *out, uint32_t out_cap, const char *src) {
    NsWriter w;
    if (!out || out_cap == 0U || !src) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    ns_writer_puts(&w, src);
    return w.pos;
}

static uint32_t ns_streq_upper(const uint8_t *tok, uint32_t tok_len, const char *ref_upper) {
    uint32_t i;
    for (i = 0U; i < tok_len; i++) {
        if (ref_upper[i] == '\0') {
            return 0U;
        }
        if (ns_toupper_byte(tok[i]) != (uint32_t)ref_upper[i]) {
            return 0U;
        }
    }
    return (ref_upper[tok_len] == '\0') ? 1U : 0U;
}

/* ICMPv6 type-to-message lookup table matching Icmp6TypeMessage[] in netstat.c */
typedef struct {
    uint32_t type;
    uint32_t msg_id;
    const char *label;
} Icmp6TypeInfo;

static const Icmp6TypeInfo g_icmp6_types[] = {
    { ICMPv6_DESTINATION_UNREACHABLE,   MSG_ICMP_DESTUNREACHS,       "Destination Unreachable" },
    { ICMPv6_PACKET_TOO_BIG,            MSG_ICMP_PACKET_TOO_BIGS,    "Packet Too Big" },
    { ICMPv6_TIME_EXCEEDED,             MSG_ICMP_TIMEEXCDS,          "Time Exceeded" },
    { ICMPv6_PARAMETER_PROBLEM,         MSG_ICMP_PARMPROBS,          "Parameter Problems" },
    { ICMPv6_ECHO_REQUEST,              MSG_ICMP_ECHOS,              "Echos" },
    { ICMPv6_ECHO_REPLY,                MSG_ICMP_ECHOREPS,           "Echo Replies" },
    { ICMPv6_MULTICAST_LISTENER_QUERY,  MSG_ICMP_MLD_QUERY,          "MLD Queries" },
    { ICMPv6_MULTICAST_LISTENER_REPORT, MSG_ICMP_MLD_REPORT,         "MLD Reports" },
    { ICMPv6_MULTICAST_LISTENER_DONE,   MSG_ICMP_MLD_DONE,           "MLD Dones" },
    { ICMPv6_ROUTER_SOLICIT,            MSG_ICMP_ROUTER_SOLICIT,     "Router Solicitations" },
    { ICMPv6_ROUTER_ADVERT,             MSG_ICMP_ROUTER_ADVERT,      "Router Advertisements" },
    { ICMPv6_NEIGHBOR_SOLICIT,          MSG_ICMP_NEIGHBOR_SOLICIT,   "Neighbor Solicitations" },
    { ICMPv6_NEIGHBOR_ADVERT,           MSG_ICMP_NEIGHBOR_ADVERT,    "Neighbor Advertisements" },
    { ICMPv6_REDIRECT,                  MSG_ICMP_REDIRECTS,          "Redirects" },
    { ICMPv6_ROUTER_RENUMBERING,        MSG_ICMP_ROUTER_RENUMBERING, "Router Renumberings" }
};

#define ICMP6_TYPE_COUNT (sizeof(g_icmp6_types) / sizeof(g_icmp6_types[0]))

/* Static buffer accessors for JS/WASM callers. */
WASM_EXPORT uint8_t *ns_get_work_buf(void) {
    return g_work_buf;
}

WASM_EXPORT uint32_t ns_get_work_buf_size(void) {
    return NS_WORK_BUF_SIZE;
}

WASM_EXPORT uint8_t *ns_get_output_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t ns_get_output_len(void) {
    return g_out_len;
}

/* Host/network 16-bit byte-order conversion used in DoConnectionsWithOwner. */
WASM_EXPORT uint32_t ns_ntohs(uint32_t port) {
    uint32_t p = port & 0xFFFFU;
    return ((p & 0x00FFU) << 8) | ((p & 0xFF00U) >> 8);
}

/* DisplayTcpConnEntry switch: TCP_CONN_* -> MSG_CONN_STATE_* */
WASM_EXPORT uint32_t ns_tcp_state_msg_id(uint32_t state) {
    switch (state) {
    case TCP_CONN_CLOSED:     return MSG_CONN_STATE_CLOSED;
    case TCP_CONN_LISTEN:     return MSG_CONN_STATE_LISTENING;
    case TCP_CONN_SYN_SENT:   return MSG_CONN_STATE_SYNSENT;
    case TCP_CONN_SYN_RCVD:   return MSG_CONN_STATE_SYNRECV;
    case TCP_CONN_ESTAB:      return MSG_CONN_STATE_ESTABLISHED;
    case TCP_CONN_FIN_WAIT1:  return MSG_CONN_STATE_FIN_WAIT_1;
    case TCP_CONN_FIN_WAIT2:  return MSG_CONN_STATE_FIN_WAIT_2;
    case TCP_CONN_CLOSE_WAIT: return MSG_CONN_STATE_CLOSE_WAIT;
    case TCP_CONN_CLOSING:    return MSG_CONN_STATE_CLOSING;
    case TCP_CONN_LAST_ACK:   return MSG_CONN_STATE_LAST_ACK;
    case TCP_CONN_TIME_WAIT:  return MSG_CONN_STATE_TIME_WAIT;
    default:                  return 0U;
    }
}

static const char *ns_tcp_state_cstr(uint32_t state) {
    switch (state) {
    case TCP_CONN_CLOSED:     return "CLOSED";
    case TCP_CONN_LISTEN:     return "LISTENING";
    case TCP_CONN_SYN_SENT:   return "SYN_SENT";
    case TCP_CONN_SYN_RCVD:   return "SYN_RECEIVED";
    case TCP_CONN_ESTAB:      return "ESTABLISHED";
    case TCP_CONN_FIN_WAIT1:  return "FIN_WAIT_1";
    case TCP_CONN_FIN_WAIT2:  return "FIN_WAIT_2";
    case TCP_CONN_CLOSE_WAIT: return "CLOSE_WAIT";
    case TCP_CONN_CLOSING:    return "CLOSING";
    case TCP_CONN_LAST_ACK:   return "LAST_ACK";
    case TCP_CONN_TIME_WAIT:  return "TIME_WAIT";
    default:                  return 0;
    }
}

WASM_EXPORT uint32_t ns_tcp_state_name(uint32_t state, uint8_t *out, uint32_t out_cap) {
    const char *s = ns_tcp_state_cstr(state);
    if (!s) {
        if (out && out_cap > 0U) {
            out[0] = 0U;
        }
        return 0U;
    }
    return ns_copy_cstr(out, out_cap, s);
}

WASM_EXPORT uint32_t ns_tcp_state_is_valid(uint32_t state) {
    return (state >= TCP_CONN_CLOSED && state <= TCP_CONN_TIME_WAIT) ? 1U : 0U;
}

/* DoConnections / DoConnectionsWithOwner visibility filter */
WASM_EXPORT uint32_t ns_tcp_state_should_display(uint32_t state, uint32_t all_flag) {
    if (state != TCP_CONN_LISTEN) {
        return 1U;
    }
    return all_flag ? 1U : 0U;
}

WASM_EXPORT uint32_t ns_tcp_state_classify(uint32_t state) {
    /* 0=invalid, 1=closed/delete, 2=listen, 3=handshake, 4=established, 5=closing/wait */
    switch (state) {
    case TCP_CONN_CLOSED:
    case TCP_DELETE_TCB:
        return 1U;
    case TCP_CONN_LISTEN:
        return 2U;
    case TCP_CONN_SYN_SENT:
    case TCP_CONN_SYN_RCVD:
        return 3U;
    case TCP_CONN_ESTAB:
        return 4U;
    case TCP_CONN_FIN_WAIT1:
    case TCP_CONN_FIN_WAIT2:
    case TCP_CONN_CLOSE_WAIT:
    case TCP_CONN_CLOSING:
    case TCP_CONN_LAST_ACK:
    case TCP_CONN_TIME_WAIT:
        return 5U;
    default:
        return 0U;
    }
}

/* DisplayTCP RTO algorithm mapping (netstmsg.mc 10055..10059) */
WASM_EXPORT uint32_t ns_rto_algorithm_msg_id(uint32_t algo) {
    switch (algo) {
    case TCP_RTO_OTHER:    return MSG_TCP_RTOALGORITHM1;
    case TCP_RTO_CONSTANT: return MSG_TCP_RTOALGORITHM2;
    case TCP_RTO_RSRE:     return MSG_TCP_RTOALGORITHM3;
    case TCP_RTO_VANJ:     return MSG_TCP_RTOALGORITHM4;
    default:               return MSG_TCP_RTOALGORITHMX;
    }
}

WASM_EXPORT uint32_t ns_rto_algorithm_name(uint32_t algo, uint8_t *out, uint32_t out_cap) {
    NsWriter w;
    if (!out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    switch (algo) {
    case TCP_RTO_OTHER:    ns_writer_puts(&w, "other (1)"); break;
    case TCP_RTO_CONSTANT: ns_writer_puts(&w, "constant (2)"); break;
    case TCP_RTO_RSRE:     ns_writer_puts(&w, "rsre (3)"); break;
    case TCP_RTO_VANJ:     ns_writer_puts(&w, "vanj (4)"); break;
    default:
        ns_writer_puts(&w, "unknown (");
        ns_writer_put_u32(&w, algo);
        ns_writer_putc(&w, ')');
        break;
    }
    return w.pos;
}

/* Icmp6TypeMessage[] lookup from netstat.c DisplayICMP6 */
WASM_EXPORT uint32_t ns_icmp6_type_msg_id(uint32_t type) {
    uint32_t i;
    for (i = 0U; i < (uint32_t)ICMP6_TYPE_COUNT; i++) {
        if (g_icmp6_types[i].type == type) {
            return g_icmp6_types[i].msg_id;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t ns_icmp6_type_name(uint32_t type, uint8_t *out, uint32_t out_cap) {
    uint32_t i;
    if (!out || out_cap == 0U) {
        return 0U;
    }
    for (i = 0U; i < (uint32_t)ICMP6_TYPE_COUNT; i++) {
        if (g_icmp6_types[i].type == type) {
            return ns_copy_cstr(out, out_cap, g_icmp6_types[i].label);
        }
    }
    {
        NsWriter w;
        ns_writer_init(&w, out, out_cap);
        ns_writer_puts(&w, "Type ");
        ns_writer_put_u32(&w, type);
        return w.pos;
    }
}

/* Protocol name parser matching main() in netstat.c */
WASM_EXPORT uint32_t ns_parse_proto_name(const uint8_t *name, uint32_t name_len) {
    if (!name || name_len == 0U) {
        return PROTO_NONE;
    }
    if (ns_streq_upper(name, name_len, "TCP"))    return PROTO_TCP;
    if (ns_streq_upper(name, name_len, "TCPV6"))  return PROTO_TCP6;
    if (ns_streq_upper(name, name_len, "UDP"))    return PROTO_UDP;
    if (ns_streq_upper(name, name_len, "UDPV6"))  return PROTO_UDP6;
    if (ns_streq_upper(name, name_len, "IP"))     return PROTO_IP;
    if (ns_streq_upper(name, name_len, "IPV6"))   return PROTO_IP6;
    if (ns_streq_upper(name, name_len, "ICMP"))   return PROTO_ICMP;
    if (ns_streq_upper(name, name_len, "ICMPV6")) return PROTO_ICMP6;
    return PROTO_NONE;
}

/* Command line parser matching main() in netstat.c.
 * Returns 0 on success, 1 on usage error. */
WASM_EXPORT uint32_t ns_parse_cmdline(const uint8_t *cmdline,
                                      uint32_t len,
                                      uint32_t *out_flags,
                                      uint32_t *out_proto_val,
                                      uint32_t *out_interval) {
    uint32_t flags = 0U;
    uint32_t proto_val = PROTO_ALL;
    uint32_t interval_val = 0U;
    uint32_t last_was_proto = 0U;
    uint32_t i = 0U;

    if (!out_flags || !out_proto_val || !out_interval) {
        return 1U;
    }
    *out_flags = 0U;
    *out_proto_val = PROTO_ALL;
    *out_interval = 0U;

    if (!cmdline && len > 0U) {
        return 1U;
    }

    while (i < len) {
        uint32_t start;
        uint32_t tok_len;
        const uint8_t *tok;

        while (i < len && ns_is_space(cmdline[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        start = i;
        while (i < len && !ns_is_space(cmdline[i])) {
            i++;
        }
        tok = cmdline + start;
        tok_len = i - start;

        if (last_was_proto) {
            uint32_t parsed = ns_parse_proto_name(tok, tok_len);
            if (parsed == PROTO_NONE) {
                return 1U;
            }
            proto_val = parsed;
            last_was_proto = 0U;
            continue;
        }

        if (tok[0] == '-' || tok[0] == '/') {
            uint32_t j;
            if (tok_len < 2U) {
                return 1U;
            }
            for (j = 1U; j < tok_len; j++) {
                uint32_t ch = ns_toupper_byte(tok[j]);
                if (ch == 'A') {
                    flags |= NS_FLAG_ALL;
                } else if (ch == 'E') {
                    flags |= NS_FLAG_ETHER;
                    proto_val = PROTO_ALL;
                } else if (ch == 'N') {
                    flags |= NS_FLAG_NUM;
                } else if (ch == 'O') {
                    flags |= NS_FLAG_OWNER;
                } else if (ch == 'S') {
                    flags |= NS_FLAG_STAT;
                    proto_val = PROTO_ALL;
                } else if (ch == 'P') {
                    flags |= NS_FLAG_PROTO;
                    last_was_proto = 1U;
                } else if (ch == 'R') {
                    flags |= NS_FLAG_ROUTE;
                } else if (ch == 'V') {
                    flags |= NS_FLAG_VERBOSE;
                } else {
                    return 1U;
                }
            }
        } else if (interval_val == 0U) {
            uint32_t j;
            uint32_t val = 0U;
            for (j = 0U; j < tok_len; j++) {
                if (!ns_is_digit(tok[j])) {
                    return 1U;
                }
                val = (val * 10U) + (uint32_t)(tok[j] - '0');
            }
            interval_val = val;
        } else {
            return 1U;
        }
    }

    if (last_was_proto) {
        return 1U;
    }

    *out_flags = flags;
    *out_proto_val = proto_val;
    *out_interval = interval_val;
    return 0U;
}

/* Exact connection display condition from main() in netstat.c */
WASM_EXPORT uint32_t ns_should_show_connections(uint32_t flags, uint32_t proto_val) {
    uint32_t proto_flag = (flags & NS_FLAG_PROTO) ? 1U : 0U;
    uint32_t ether_flag = (flags & NS_FLAG_ETHER) ? 1U : 0U;
    uint32_t stat_flag  = (flags & NS_FLAG_STAT)  ? 1U : 0U;
    uint32_t route_flag = (flags & NS_FLAG_ROUTE) ? 1U : 0U;
    uint32_t conn_proto = (proto_val & (PROTO_TCP | PROTO_UDP | PROTO_TCP6 | PROTO_UDP6)) ? 1U : 0U;

    if ((proto_flag && conn_proto) || (!ether_flag && !stat_flag && !route_flag)) {
        return 1U;
    }
    return 0U;
}

/* IPv4 formatting helpers */
WASM_EXPORT uint32_t ns_format_ipv4(uint32_t addr_net_order, uint8_t *out, uint32_t out_cap) {
    NsWriter w;
    if (!out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    ns_writer_put_ipv4(&w, addr_net_order);
    return w.pos;
}

WASM_EXPORT uint32_t ns_format_ipv4_port(uint32_t addr_net_order,
                                         uint32_t port_host_order,
                                         uint32_t mask_listen_remote,
                                         uint8_t *out,
                                         uint32_t out_cap) {
    NsWriter w;
    uint32_t port = mask_listen_remote ? 0U : (port_host_order & 0xFFFFU);
    if (!out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    ns_writer_put_ipv4(&w, addr_net_order);
    ns_writer_putc(&w, ':');
    ns_writer_put_u32(&w, port);
    return w.pos;
}

/* DisplayInterface: "%02x-%02X-%02X-%02X-%02X-%02X" (note lowercase first byte in NT 5.1) */
WASM_EXPORT uint32_t ns_format_phys_addr(const uint8_t *mac6, uint8_t *out, uint32_t out_cap) {
    NsWriter w;
    uint32_t i;
    if (!mac6 || !out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    for (i = 0U; i < 6U; i++) {
        if (i > 0U) {
            ns_writer_putc(&w, '-');
        }
        ns_writer_put_hex2(&w, (uint32_t)mac6[i], (i > 0U) ? 1U : 0U);
    }
    return w.pos;
}

/* Connection header from MSG_CONN_HDR (10063) / MSG_CONN_HDR_EX (10104) */
WASM_EXPORT uint32_t ns_format_conn_header(uint32_t with_owner, uint8_t *out, uint32_t out_cap) {
    const char *hdr = with_owner
        ? "Active Connections\n\n  Proto  Local Address          Foreign Address        State           PID\n"
        : "Active Connections\n\n  Proto  Local Address          Foreign Address        State\n";
    return ns_copy_cstr(out, out_cap, hdr);
}

/* Formats one TCP connection entry matching MSG_CONN_ENTRY / MSG_CONN_ENTRY_EX.
 * Clears remote port to 0 when state == TCP_CONN_LISTEN (MohsinA, 12-Feb-97). */
WASM_EXPORT uint32_t ns_format_tcp_conn_entry(uint32_t state,
                                              uint32_t local_addr,
                                              uint32_t local_port,
                                              uint32_t remote_addr,
                                              uint32_t remote_port,
                                              uint32_t with_owner,
                                              uint32_t pid,
                                              uint8_t *out,
                                              uint32_t out_cap) {
    uint8_t local_buf[32];
    uint8_t remote_buf[32];
    const char *state_str = ns_tcp_state_cstr(state);
    uint32_t is_listen = (state == TCP_CONN_LISTEN) ? 1U : 0U;
    NsWriter w;

    if (!out || out_cap == 0U || !state_str) {
        return 0U;
    }
    ns_format_ipv4_port(local_addr, local_port, 0U, local_buf, 32U);
    ns_format_ipv4_port(remote_addr, remote_port, is_listen, remote_buf, 32U);

    ns_writer_init(&w, out, out_cap);
    ns_writer_puts(&w, "  ");
    ns_writer_put_padded_left(&w, "TCP", 5U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_padded_left(&w, (const char *)local_buf, 21U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_padded_left(&w, (const char *)remote_buf, 21U);
    ns_writer_puts(&w, "  ");
    if (with_owner) {
        ns_writer_put_padded_left(&w, state_str, 12U);
        ns_writer_puts(&w, "    ");
        ns_writer_put_u32(&w, pid);
    } else {
        ns_writer_puts(&w, state_str);
    }
    return w.pos;
}

/* Formats one UDP listener entry matching DisplayUdpConnEntry with "*:*" foreign address. */
WASM_EXPORT uint32_t ns_format_udp_conn_entry(uint32_t local_addr,
                                              uint32_t local_port,
                                              uint32_t with_owner,
                                              uint32_t pid,
                                              uint8_t *out,
                                              uint32_t out_cap) {
    uint8_t local_buf[32];
    NsWriter w;

    if (!out || out_cap == 0U) {
        return 0U;
    }
    ns_format_ipv4_port(local_addr, local_port, 0U, local_buf, 32U);

    ns_writer_init(&w, out, out_cap);
    ns_writer_puts(&w, "  ");
    ns_writer_put_padded_left(&w, "UDP", 5U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_padded_left(&w, (const char *)local_buf, 21U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_padded_left(&w, "*:*", 21U);
    ns_writer_puts(&w, "  ");
    if (with_owner) {
        ns_writer_put_padded_left(&w, "", 12U);
        ns_writer_puts(&w, "    ");
        ns_writer_put_u32(&w, pid);
    }
    return w.pos;
}

/* DoInterface summation across 11 uint32_t counters per interface entry:
 * [0]=in_octets, [1]=in_ucast, [2]=in_nucast, [3]=in_discards,
 * [4]=in_errors, [5]=in_unknownprotos, [6]=out_octets, [7]=out_ucast,
 * [8]=out_nucast, [9]=out_discards, [10]=out_errors. */
WASM_EXPORT void ns_sum_if_stats(const uint32_t *entries,
                                 uint32_t entry_count,
                                 uint32_t *out_sum11) {
    uint32_t i;
    uint32_t j;
    if (!out_sum11) {
        return;
    }
    ns_zero_u32(out_sum11, 11U);
    if (!entries) {
        return;
    }
    for (i = 0U; i < entry_count; i++) {
        uint32_t base = i * 11U;
        for (j = 0U; j < 11U; j++) {
            out_sum11[j] += entries[base + j];
        }
    }
}

/* Formats interface summary matching MSG_IF_HDR..MSG_IF_UNKNOWNPROTOS in netstmsg.mc */
WASM_EXPORT uint32_t ns_format_if_summary(const uint32_t *sum11,
                                          uint8_t *out,
                                          uint32_t out_cap) {
    NsWriter w;
    if (!sum11 || !out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    ns_writer_puts(&w, "Interface Statistics\n\n");
    ns_writer_puts(&w, "                           Received            Sent\n\n");

    ns_writer_puts(&w, "Bytes                ");
    ns_writer_put_u32_right(&w, sum11[0], 14U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_u32_right(&w, sum11[6], 14U);
    ns_writer_putc(&w, '\n');

    ns_writer_puts(&w, "Unicast packets      ");
    ns_writer_put_u32_right(&w, sum11[1], 14U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_u32_right(&w, sum11[7], 14U);
    ns_writer_putc(&w, '\n');

    ns_writer_puts(&w, "Non-unicast packets  ");
    ns_writer_put_u32_right(&w, sum11[2], 14U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_u32_right(&w, sum11[8], 14U);
    ns_writer_putc(&w, '\n');

    ns_writer_puts(&w, "Discards             ");
    ns_writer_put_u32_right(&w, sum11[3], 14U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_u32_right(&w, sum11[9], 14U);
    ns_writer_putc(&w, '\n');

    ns_writer_puts(&w, "Errors               ");
    ns_writer_put_u32_right(&w, sum11[4], 14U);
    ns_writer_puts(&w, "  ");
    ns_writer_put_u32_right(&w, sum11[10], 14U);
    ns_writer_putc(&w, '\n');

    ns_writer_puts(&w, "Unknown protocols    ");
    ns_writer_put_u32_right(&w, sum11[5], 14U);
    ns_writer_putc(&w, '\n');

    g_out_len = w.pos;
    return w.pos;
}

/* Formats TCPStats matching tcpinfo.h layout and DisplayTCP in netstat.c.
 * stats[0..11]: rtoalgorithm, rtomin, rtomax, maxconn, activeopens, passiveopens,
 * attemptfails, estabresets, currestab, insegs, outsegs, retranssegs. */
WASM_EXPORT uint32_t ns_format_tcp_stats(const uint32_t *stats,
                                         uint32_t is_v6,
                                         uint32_t verbose,
                                         uint8_t *out,
                                         uint32_t out_cap) {
    NsWriter w;
    uint8_t rto_buf[32];
    if (!stats || !out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    ns_writer_puts(&w, "TCP Statistics for ");
    ns_writer_puts(&w, is_v6 ? "IPv6" : "IPv4");
    ns_writer_puts(&w, "\n\n");

    ns_writer_puts(&w, "  Active Opens                        = ");
    ns_writer_put_u32(&w, stats[4]);
    ns_writer_puts(&w, "\n  Passive Opens                       = ");
    ns_writer_put_u32(&w, stats[5]);
    ns_writer_puts(&w, "\n  Failed Connection Attempts          = ");
    ns_writer_put_u32(&w, stats[6]);
    ns_writer_puts(&w, "\n  Reset Connections                   = ");
    ns_writer_put_u32(&w, stats[7]);
    ns_writer_puts(&w, "\n  Current Connections                 = ");
    ns_writer_put_u32(&w, stats[8]);
    ns_writer_puts(&w, "\n  Segments Received                   = ");
    ns_writer_put_u32(&w, stats[9]);
    ns_writer_puts(&w, "\n  Segments Sent                       = ");
    ns_writer_put_u32(&w, stats[10]);
    ns_writer_puts(&w, "\n  Segments Retransmitted              = ");
    ns_writer_put_u32(&w, stats[11]);
    ns_writer_putc(&w, '\n');

    if (verbose) {
        ns_rto_algorithm_name(stats[0], rto_buf, 32U);
        ns_writer_puts(&w, "  Retransmission Timeout Algorithm    = ");
        ns_writer_puts(&w, (const char *)rto_buf);
        ns_writer_puts(&w, "\n  Minimum Retransmission Timeout      = ");
        ns_writer_put_u32(&w, stats[1]);
        ns_writer_puts(&w, "\n  Maximum Retransmission Timeout      = ");
        ns_writer_put_u32(&w, stats[2]);
        ns_writer_puts(&w, "\n  Maximum Number of Connections       = ");
        ns_writer_put_u32(&w, stats[3]);
        ns_writer_putc(&w, '\n');
    }
    return w.pos;
}

/* Formats UDPStats matching tcpinfo.h layout and DisplayUDP in netstat.c.
 * stats[0..3]: indatagrams, noports, inerrors, outdatagrams. */
WASM_EXPORT uint32_t ns_format_udp_stats(const uint32_t *stats,
                                         uint32_t is_v6,
                                         uint8_t *out,
                                         uint32_t out_cap) {
    NsWriter w;
    if (!stats || !out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    ns_writer_puts(&w, "UDP Statistics for ");
    ns_writer_puts(&w, is_v6 ? "IPv6" : "IPv4");
    ns_writer_puts(&w, "\n\n");

    ns_writer_puts(&w, "  Datagrams Received    = ");
    ns_writer_put_u32(&w, stats[0]);
    ns_writer_puts(&w, "\n  No Ports              = ");
    ns_writer_put_u32(&w, stats[1]);
    ns_writer_puts(&w, "\n  Receive Errors        = ");
    ns_writer_put_u32(&w, stats[2]);
    ns_writer_puts(&w, "\n  Datagrams Sent        = ");
    ns_writer_put_u32(&w, stats[3]);
    ns_writer_putc(&w, '\n');
    return w.pos;
}

/* Formats IP statistics matching DisplayIP in netstat.c.
 * stats[0..19]: forwarding, defaultttl, inreceives, inhdrerrors, inaddrerrors,
 * forwdatagrams, inunknownprotos, indiscards, indelivers, outrequests,
 * routingdiscards, outdiscards, outnoroutes, reasmtimeout, reasmreqds,
 * reasmoks, reasmfails, fragoks, fragfails, fragcreates. */
WASM_EXPORT uint32_t ns_format_ip_stats(const uint32_t *stats,
                                        uint32_t is_v6,
                                        uint32_t verbose,
                                        uint8_t *out,
                                        uint32_t out_cap) {
    NsWriter w;
    if (!stats || !out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    ns_writer_puts(&w, is_v6 ? "IPv6" : "IPv4");
    ns_writer_puts(&w, " Statistics\n\n");

    ns_writer_puts(&w, "  Packets Received                   = ");
    ns_writer_put_u32(&w, stats[2]);
    ns_writer_puts(&w, "\n  Received Header Errors             = ");
    ns_writer_put_u32(&w, stats[3]);
    ns_writer_puts(&w, "\n  Received Address Errors            = ");
    ns_writer_put_u32(&w, stats[4]);
    ns_writer_puts(&w, "\n  Datagrams Forwarded                = ");
    ns_writer_put_u32(&w, stats[5]);
    ns_writer_puts(&w, "\n  Unknown Protocols Received         = ");
    ns_writer_put_u32(&w, stats[6]);
    ns_writer_puts(&w, "\n  Received Packets Discarded         = ");
    ns_writer_put_u32(&w, stats[7]);
    ns_writer_puts(&w, "\n  Received Packets Delivered         = ");
    ns_writer_put_u32(&w, stats[8]);
    ns_writer_puts(&w, "\n  Output Requests                    = ");
    ns_writer_put_u32(&w, stats[9]);
    ns_writer_puts(&w, "\n  Routing Discards                   = ");
    ns_writer_put_u32(&w, stats[10]);
    ns_writer_puts(&w, "\n  Discarded Output Packets           = ");
    ns_writer_put_u32(&w, stats[11]);
    ns_writer_puts(&w, "\n  Output Packet No Route             = ");
    ns_writer_put_u32(&w, stats[12]);
    ns_writer_puts(&w, "\n  Reassembly Required                = ");
    ns_writer_put_u32(&w, stats[14]);
    ns_writer_puts(&w, "\n  Reassembly Successful              = ");
    ns_writer_put_u32(&w, stats[15]);
    ns_writer_puts(&w, "\n  Reassembly Failures                = ");
    ns_writer_put_u32(&w, stats[16]);
    ns_writer_puts(&w, "\n  Datagrams Successfully Fragmented  = ");
    ns_writer_put_u32(&w, stats[17]);
    ns_writer_puts(&w, "\n  Datagrams Failing Fragmentation    = ");
    ns_writer_put_u32(&w, stats[18]);
    ns_writer_puts(&w, "\n  Fragments Created                  = ");
    ns_writer_put_u32(&w, stats[19]);
    ns_writer_putc(&w, '\n');

    if (verbose) {
        ns_writer_puts(&w, "  Forwarding                         = ");
        ns_writer_put_u32(&w, stats[0]);
        ns_writer_puts(&w, "\n  Default Time-To-Live               = ");
        ns_writer_put_u32(&w, stats[1]);
        ns_writer_puts(&w, "\n  Reassembly Timeout                 = ");
        ns_writer_put_u32(&w, stats[13]);
        ns_writer_putc(&w, '\n');
    }
    return w.pos;
}

/* Formats ICMPv4 statistics matching DisplayICMP in netstat.c.
 * in13/out13: msgs, errors, destunreachs, timeexcds, parmprobs, srcquenchs,
 * redirects, echos, echoreps, timestamps, timestampreps, addrmasks, addrmaskreps. */
WASM_EXPORT uint32_t ns_format_icmp_stats(const uint32_t *in13,
                                          const uint32_t *out13,
                                          uint8_t *out,
                                          uint32_t out_cap) {
    static const char *const labels[13] = {
        "  Messages                  ",
        "  Errors                    ",
        "  Destination Unreachable   ",
        "  Time Exceeded             ",
        "  Parameter Problems        ",
        "  Source Quenches           ",
        "  Redirects                 ",
        "  Echos                     ",
        "  Echo Replies              ",
        "  Timestamps                ",
        "  Timestamp Replies         ",
        "  Address Masks             ",
        "  Address Mask Replies      "
    };
    NsWriter w;
    uint32_t i;
    if (!in13 || !out13 || !out || out_cap == 0U) {
        return 0U;
    }
    ns_writer_init(&w, out, out_cap);
    ns_writer_puts(&w, "ICMPv4 Statistics\n\n");
    ns_writer_puts(&w, "                            Received    Sent\n");
    for (i = 0U; i < 13U; i++) {
        ns_writer_puts(&w, labels[i]);
        ns_writer_put_u32_left(&w, in13[i], 10U);
        ns_writer_puts(&w, "  ");
        ns_writer_put_u32_left(&w, out13[i], 10U);
        ns_writer_putc(&w, '\n');
    }
    return w.pos;
}

/* Tallies a TCPConnTableEntry / TCPConnTableEntryEx array by tct_state (word 0).
 * out_counts13[0] counts unknown/invalid states, out_counts13[1..12] count states 1..12. */
WASM_EXPORT void ns_tcp_table_count_by_state(const uint32_t *entries,
                                             uint32_t count,
                                             uint32_t stride_words,
                                             uint32_t *out_counts13) {
    uint32_t i;
    if (!out_counts13) {
        return;
    }
    ns_zero_u32(out_counts13, 13U);
    if (!entries || stride_words == 0U) {
        return;
    }
    for (i = 0U; i < count; i++) {
        uint32_t state = entries[i * stride_words];
        if (state >= TCP_CONN_CLOSED && state <= TCP_DELETE_TCB) {
            out_counts13[state]++;
        } else {
            out_counts13[0]++;
        }
    }
}

/* Counts entries visible under DoConnections / DoConnectionsWithOwner filtering. */
WASM_EXPORT uint32_t ns_tcp_table_filter_count(const uint32_t *entries,
                                               uint32_t count,
                                               uint32_t stride_words,
                                               uint32_t all_flag) {
    uint32_t i;
    uint32_t visible = 0U;
    if (!entries || stride_words == 0U) {
        return 0U;
    }
    for (i = 0U; i < count; i++) {
        uint32_t state = entries[i * stride_words];
        if (ns_tcp_state_should_display(state, all_flag)) {
            visible++;
        }
    }
    return visible;
}
