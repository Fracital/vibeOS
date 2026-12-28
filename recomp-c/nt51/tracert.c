/*
 * tracert.c - Windows XP SP1 TCP/IP TraceRoute utility (tracert.exe)
 * Standalone freestanding C->WASM port of option parsing (-d, -h, -j, -w,
 * -R, -S, -4, -6), LSRR IP option packing, IP_STATUS error classification,
 * NLS message mapping, TTL/probe hop state machine, RTT formatting, and
 * hop statistics.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/tcpip/commands/tracert/tracert.c
 *     - DEFAULT_MAXIMUM_HOPS (30), DEFAULT_TOS (0), DEFAULT_FLAGS (0)
 *     - DEFAULT_SEND_SIZE (64), DEFAULT_TIMEOUT (4000), MIN_INTERVAL (1000)
 *     - ErrorTable[] (20 IP_STATUS -> TRACERT_* NLS mappings)
 *     - str2ip(), print_time(), param(), SetFamily(), main() probe loop
 *   net/tcpip/commands/tracert/localmsg.mc
 *     - TRACERT_BRKT_IP_ADDRESS (10000) .. TRACERT_NEGOTIATING_IPSEC (10046)
 *   public/sdk/inc/ipexport.h
 *     - IP_STATUS_BASE (11000), IP_SUCCESS (0), IP_REQ_TIMED_OUT (11010)
 *     - IP_TTL_EXPIRED_TRANSIT (11013), IP_HOP_LIMIT_EXCEEDED (11013)
 *     - IP_GENERAL_FAILURE (11050), IP_OPT_LSRR (0x83), MAX_OPT_SIZE (40)
 *   public/internal/net/inc/ntddip6.h
 *     - ICMPV6_ECHO_REQUEST_FLAG_REVERSE (0x1)
 *
 * ABI notes:
 *   All exported params and returns use uint32_t (no signext i8).
 *   Large buffers are static globals to stay within the 64 KiB wasm stack.
 *   Static byte loops prevent clang from emitting memcpy/memset imports.
 *   No 64-bit arithmetic is used to avoid __multi3 imports.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 tracert.c constants                                         */
/* ------------------------------------------------------------------ */

#define DEFAULT_MAXIMUM_HOPS 30u
#define DEFAULT_TOS          0u
#define DEFAULT_FLAGS        0u
#define DEFAULT_SEND_SIZE    64u
#define DEFAULT_TIMEOUT      4000u
#define MIN_INTERVAL         1000u
#define PROBES_PER_HOP       3u
#define MAX_HOPS_LIMIT       255u

/* Winsock2 address families */
#define AF_UNSPEC 0u
#define AF_INET   2u
#define AF_INET6  23u

/* public/sdk/inc/ipexport.h */
#define IP_OPT_LSRR   0x83u
#define MAX_OPT_SIZE  40u

#define IP_STATUS_BASE           11000u
#define IP_SUCCESS               0u
#define IP_BUF_TOO_SMALL         (IP_STATUS_BASE + 1u)
#define IP_DEST_NET_UNREACHABLE  (IP_STATUS_BASE + 2u)
#define IP_DEST_HOST_UNREACHABLE (IP_STATUS_BASE + 3u)
#define IP_DEST_PROT_UNREACHABLE (IP_STATUS_BASE + 4u)
#define IP_DEST_PORT_UNREACHABLE (IP_STATUS_BASE + 5u)
#define IP_NO_RESOURCES          (IP_STATUS_BASE + 6u)
#define IP_BAD_OPTION            (IP_STATUS_BASE + 7u)
#define IP_HW_ERROR              (IP_STATUS_BASE + 8u)
#define IP_PACKET_TOO_BIG        (IP_STATUS_BASE + 9u)
#define IP_REQ_TIMED_OUT         (IP_STATUS_BASE + 10u)
#define IP_BAD_REQ               (IP_STATUS_BASE + 11u)
#define IP_BAD_ROUTE             (IP_STATUS_BASE + 12u)
#define IP_TTL_EXPIRED_TRANSIT   (IP_STATUS_BASE + 13u)
#define IP_HOP_LIMIT_EXCEEDED    (IP_STATUS_BASE + 13u)
#define IP_TTL_EXPIRED_REASSEM   (IP_STATUS_BASE + 14u)
#define IP_PARAM_PROBLEM         (IP_STATUS_BASE + 15u)
#define IP_SOURCE_QUENCH         (IP_STATUS_BASE + 16u)
#define IP_OPTION_TOO_BIG        (IP_STATUS_BASE + 17u)
#define IP_BAD_DESTINATION       (IP_STATUS_BASE + 18u)
#define IP_NEGOTIATING_IPSEC     (IP_STATUS_BASE + 32u)
#define IP_GENERAL_FAILURE       (IP_STATUS_BASE + 50u)

/* public/internal/net/inc/ntddip6.h */
#define ICMPV6_ECHO_REQUEST_FLAG_REVERSE 0x1u

/* net/tcpip/commands/tracert/localmsg.mc */
#define TRACERT_BRKT_IP_ADDRESS      10000u
#define TRACERT_TIME                 10001u
#define TRACERT_TIME_10MS            10002u
#define TRACERT_USAGE                10003u
#define TRACERT_MESSAGE_1            10004u
#define TRACERT_MESSAGE_2            10005u
#define TRACERT_HEADER1              10006u
#define TRACERT_MESSAGE_4            10007u
#define TRACERT_MESSAGE_5            10008u
#define TRACERT_MESSAGE_6            10009u
#define TRACERT_MESSAGE_7            10010u
#define TRACERT_MESSAGE_8            10011u
#define TRACERT_BUF_TOO_SMALL        10015u
#define TRACERT_DEST_NET_UNREACHABLE 10016u
#define TRACERT_DEST_HOST_UNREACHABLE 10017u
#define TRACERT_DEST_PROT_UNREACHABLE 10018u
#define TRACERT_DEST_PORT_UNREACHABLE 10019u
#define TRACERT_NO_RESOURCES         10020u
#define TRACERT_BAD_OPTION           10021u
#define TRACERT_HW_ERROR             10022u
#define TRACERT_PACKET_TOO_BIG       10023u
#define TRACERT_REQ_TIMED_OUT        10024u
#define TRACERT_BAD_REQ              10025u
#define TRACERT_BAD_ROUTE            10026u
#define TRACERT_TTL_EXPIRED_TRANSIT  10027u
#define TRACERT_TTL_EXPIRED_REASSEM  10028u
#define TRACERT_PARAM_PROBLEM        10029u
#define TRACERT_SOURCE_QUENCH        10030u
#define TRACERT_OPTION_TOO_BIG       10031u
#define TRACERT_BAD_DESTINATION      10032u
#define TRACERT_GENERAL_FAILURE      10033u
#define TRACERT_WSASTARTUP_FAILED    10034u
#define TRACERT_HEADER2              10035u
#define TRACERT_NO_OPTION_VALUE      10036u
#define TRACERT_BAD_OPTION_VALUE     10037u
#define TRACERT_BAD_ROUTE_ADDRESS    10038u
#define TRACERT_TOO_MANY_OPTIONS     10039u
#define TRACERT_INVALID_SWITCH       10040u
#define TRACERT_NO_ADDRESS           10041u
#define TRACERT_TARGET_NAME          10042u
#define TRACERT_NO_REPLY_TIME        10043u
#define TRACERT_CR                   10044u
#define TRACERT_IP_ADDRESS           10045u
#define TRACERT_NEGOTIATING_IPSEC    10046u

/* Reply status classification codes returned by tracert_classify_status() */
#define TRACERT_CLS_SUCCESS        0u
#define TRACERT_CLS_TTL_EXPIRED    1u
#define TRACERT_CLS_TIMEOUT        2u
#define TRACERT_CLS_TRANSMIT_ERROR 3u
#define TRACERT_CLS_FATAL_IP_ERROR 4u

/* State machine states */
#define TRACERT_STATE_IDLE     0u
#define TRACERT_STATE_READY    1u
#define TRACERT_STATE_RUNNING  2u
#define TRACERT_STATE_COMPLETE 3u
#define TRACERT_STATE_ERROR    4u

#define ERROR_TABLE_COUNT 20u
#define IO_BUF_CAP        1024u
#define MAX_ARGS          32u
#define MAX_ARG_LEN       64u

/* ------------------------------------------------------------------ */
/* Exact ErrorTable[] from net/tcpip/commands/tracert/tracert.c       */
/* ------------------------------------------------------------------ */

struct ip_error_entry {
    uint32_t error;
    uint32_t error_nls_id;
};

static const struct ip_error_entry g_error_table[ERROR_TABLE_COUNT] = {
    { IP_BUF_TOO_SMALL,         TRACERT_BUF_TOO_SMALL         },
    { IP_DEST_NET_UNREACHABLE,  TRACERT_DEST_NET_UNREACHABLE  },
    { IP_DEST_HOST_UNREACHABLE, TRACERT_DEST_HOST_UNREACHABLE },
    { IP_DEST_PROT_UNREACHABLE, TRACERT_DEST_PROT_UNREACHABLE },
    { IP_DEST_PORT_UNREACHABLE, TRACERT_DEST_PORT_UNREACHABLE },
    { IP_NO_RESOURCES,          TRACERT_NO_RESOURCES          },
    { IP_BAD_OPTION,            TRACERT_BAD_OPTION            },
    { IP_HW_ERROR,              TRACERT_HW_ERROR              },
    { IP_PACKET_TOO_BIG,        TRACERT_PACKET_TOO_BIG        },
    { IP_REQ_TIMED_OUT,         TRACERT_REQ_TIMED_OUT         },
    { IP_BAD_REQ,               TRACERT_BAD_REQ               },
    { IP_BAD_ROUTE,             TRACERT_BAD_ROUTE             },
    { IP_TTL_EXPIRED_TRANSIT,   TRACERT_TTL_EXPIRED_TRANSIT   },
    { IP_TTL_EXPIRED_REASSEM,   TRACERT_TTL_EXPIRED_REASSEM   },
    { IP_PARAM_PROBLEM,         TRACERT_PARAM_PROBLEM         },
    { IP_SOURCE_QUENCH,         TRACERT_SOURCE_QUENCH         },
    { IP_OPTION_TOO_BIG,        TRACERT_OPTION_TOO_BIG        },
    { IP_BAD_DESTINATION,       TRACERT_BAD_DESTINATION       },
    { IP_NEGOTIATING_IPSEC,     TRACERT_NEGOTIATING_IPSEC     },
    { IP_GENERAL_FAILURE,       TRACERT_GENERAL_FAILURE       }
};

/* ------------------------------------------------------------------ */
/* Static global state (avoids wasm stack overflow and libc imports)  */
/* ------------------------------------------------------------------ */

struct hop_record {
    uint32_t ttl;
    uint32_t had_reply;
    uint32_t responder_ip; /* network byte order (big-endian) */
    uint32_t final_cls;
    uint32_t last_status;
    uint32_t probes_recorded;
    uint32_t rtt[PROBES_PER_HOP];
    uint32_t status[PROBES_PER_HOP];
};

static uint8_t g_io_buf[IO_BUF_CAP];
static uint8_t g_arg_buf[MAX_ARGS][MAX_ARG_LEN];
static uint32_t g_arg_len[MAX_ARGS];
static uint32_t g_argc;

/* Parsed options matching IP_OPTION_INFORMATION + locals in main() */
static uint32_t g_state;
static uint32_t g_last_nls_id;
static uint32_t g_family;
static uint32_t g_max_hops;
static uint32_t g_timeout_ms;
static uint32_t g_do_reverse_lookup;
static uint32_t g_opt_ttl;
static uint32_t g_opt_tos;
static uint32_t g_opt_flags;
static uint32_t g_opt_size;
static uint8_t  g_opt_data[MAX_OPT_SIZE];
static uint32_t g_sr_index;
static uint32_t g_target_ip;
static uint32_t g_found_address;
static uint32_t g_has_source_addr;

/* Hop/probe loop state */
static uint32_t g_current_probe;
static uint32_t g_hop_have_reply;
static uint32_t g_hop_reply_ip;
static uint32_t g_last_sleep_ms;
static uint32_t g_hop_count;
static struct hop_record g_hops[MAX_HOPS_LIMIT];

/* Aggregate session statistics */
static uint32_t g_stat_probes_sent;
static uint32_t g_stat_replies;
static uint32_t g_stat_timeouts;
static uint32_t g_stat_ttl_expired;
static uint32_t g_stat_fatal_errors;
static uint32_t g_stat_min_rtt;
static uint32_t g_stat_max_rtt;
static uint32_t g_stat_rtt_sum;

/* ------------------------------------------------------------------ */
/* Freestanding byte/string helpers (no memcpy/memset imports)        */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= '0' && c <= '9') ? 1u : 0u;
}

static uint32_t is_hex_digit(uint8_t c) {
    if (is_digit(c)) {
        return 1u;
    }
    if (c >= 'a' && c <= 'f') {
        return 1u;
    }
    if (c >= 'A' && c <= 'F') {
        return 1u;
    }
    return 0u;
}

static uint32_t hex_val(uint8_t c) {
    if (c >= '0' && c <= '9') {
        return (uint32_t)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (uint32_t)(c - 'a' + 10);
    }
    if (c >= 'A' && c <= 'F') {
        return (uint32_t)(c - 'A' + 10);
    }
    return 0u;
}

/* Equivalent to strtoul(s, &endptr, 0) for unsigned 32-bit values. */
static uint32_t parse_u32_auto(const uint8_t *s, uint32_t len, uint32_t *out_val) {
    uint32_t i = 0u;
    uint32_t base = 10u;
    uint32_t val = 0u;
    uint32_t digits = 0u;

    while (i < len && is_space(s[i])) {
        i++;
    }
    if (i >= len) {
        *out_val = 0u;
        return 0u;
    }
    if (s[i] == '-') {
        return 0u;
    }
    if (s[i] == '+') {
        i++;
    }
    if (i < len && s[i] == '0') {
        if (i + 1u < len && (s[i + 1u] == 'x' || s[i + 1u] == 'X')) {
            base = 16u;
            i += 2u;
        } else {
            base = 8u;
        }
    }
    while (i < len) {
        uint8_t c = s[i];
        uint32_t d;
        if (base == 16u) {
            if (!is_hex_digit(c)) {
                break;
            }
            d = hex_val(c);
        } else if (base == 8u) {
            if (c < '0' || c > '7') {
                break;
            }
            d = (uint32_t)(c - '0');
        } else {
            if (!is_digit(c)) {
                break;
            }
            d = (uint32_t)(c - '0');
        }
        if (val > (0xffffffffu - d) / base) {
            return 0u;
        }
        val = val * base + d;
        digits++;
        i++;
    }
    if (digits == 0u || i != len) {
        return 0u;
    }
    *out_val = val;
    return 1u;
}

static uint32_t append_char(uint8_t *dst, uint32_t pos, uint32_t cap, uint8_t c) {
    if (pos < cap) {
        dst[pos] = c;
    }
    return pos + 1u;
}

static uint32_t append_cstr(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        pos = append_char(dst, pos, cap, (uint8_t)s[i]);
        i++;
    }
    return pos;
}

static uint32_t append_u32(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t v) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (v == 0u) {
        return append_char(dst, pos, cap, '0');
    }
    while (v > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0u) {
        pos = append_char(dst, pos, cap, tmp[--n]);
    }
    return pos;
}

static uint32_t append_u32_pad(uint8_t *dst, uint32_t pos, uint32_t cap,
                               uint32_t v, uint32_t width) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    uint32_t p;
    if (v == 0u) {
        tmp[n++] = '0';
    } else {
        while (v > 0u && n < 12u) {
            tmp[n++] = (uint8_t)('0' + (v % 10u));
            v /= 10u;
        }
    }
    for (p = n; p < width; p++) {
        pos = append_char(dst, pos, cap, ' ');
    }
    while (n > 0u) {
        pos = append_char(dst, pos, cap, tmp[--n]);
    }
    return pos;
}

static const char *nls_id_to_text(uint32_t nls_id) {
    switch (nls_id) {
    case TRACERT_BUF_TOO_SMALL:         return "General failure.";
    case TRACERT_DEST_NET_UNREACHABLE:  return "Destination net unreachable.";
    case TRACERT_DEST_HOST_UNREACHABLE: return "Destination host unreachable.";
    case TRACERT_DEST_PROT_UNREACHABLE: return "Destination protocol unreachable.";
    case TRACERT_DEST_PORT_UNREACHABLE: return "Destination protocol unreachable.";
    case TRACERT_NO_RESOURCES:          return "No resources.";
    case TRACERT_BAD_OPTION:            return "One of the IP options is invalid.";
    case TRACERT_HW_ERROR:              return "Hardware error.";
    case TRACERT_PACKET_TOO_BIG:        return "Packet needs to be fragmented but DF flag is set.";
    case TRACERT_REQ_TIMED_OUT:         return "Request timed out.";
    case TRACERT_BAD_REQ:               return "General failure.";
    case TRACERT_BAD_ROUTE:             return "Invalid source route specified.";
    case TRACERT_TTL_EXPIRED_TRANSIT:   return "TTL expired in transit.";
    case TRACERT_TTL_EXPIRED_REASSEM:   return "TTL expired during reassembly.";
    case TRACERT_PARAM_PROBLEM:         return "IP parameter problem.";
    case TRACERT_SOURCE_QUENCH:         return "Source quench received.";
    case TRACERT_OPTION_TOO_BIG:        return "The specified option is too large.";
    case TRACERT_BAD_DESTINATION:       return "The destination specified is not valid.";
    case TRACERT_NEGOTIATING_IPSEC:     return "Negotiating IP Security.";
    case TRACERT_GENERAL_FAILURE:       return "General failure.";
    default:                            return "General failure.";
    }
}

/* Host-order 32-bit swap to network byte order (matches net_long). */
static uint32_t host_to_net_u32(uint32_t x) {
    return ((x & 0x000000ffu) << 24) |
           ((x & 0x0000ff00u) << 8)  |
           ((x & 0x00ff0000u) >> 8)  |
           ((x & 0xff000000u) >> 24);
}

static void write_unaligned_u32(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xffu);
    dst[1] = (uint8_t)((val >> 8) & 0xffu);
    dst[2] = (uint8_t)((val >> 16) & 0xffu);
    dst[3] = (uint8_t)((val >> 24) & 0xffu);
}

static uint32_t str2ip_internal(const uint8_t *addr, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t curaddr = 0u;
    uint32_t i;

    if (len == 0u) {
        return 0u;
    }

    for (i = 0u; i < 4u; i++) {
        uint32_t temp = 0u;
        uint32_t digits = 0u;

        while (pos < len && is_digit(addr[pos])) {
            temp = temp * 10u + (uint32_t)(addr[pos] - '0');
            if (temp > 255u) {
                return 0u;
            }
            digits++;
            pos++;
        }
        if (digits == 0u) {
            return 0u;
        }
        if (i != 3u) {
            if (pos >= len || addr[pos] != '.') {
                return 0u;
            }
            pos++;
        } else {
            if (pos < len && addr[pos] != ' ') {
                return 0u;
            }
        }
        curaddr = (curaddr << 8) + temp;
    }

    return host_to_net_u32(curaddr);
}

static uint32_t set_family(uint32_t value) {
    if (g_family != AF_UNSPEC && g_family != value) {
        g_last_nls_id = TRACERT_INVALID_SWITCH;
        g_state = TRACERT_STATE_ERROR;
        return 0u;
    }
    g_family = value;
    return 1u;
}

static uint32_t tokenize_cmdline(const uint8_t *cmd, uint32_t len) {
    uint32_t i = 0u;
    g_argc = 0u;

    while (i < len) {
        uint32_t out = 0u;
        while (i < len && is_space(cmd[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        if (g_argc >= MAX_ARGS) {
            return 0u;
        }
        while (i < len && !is_space(cmd[i])) {
            if (out < MAX_ARG_LEN - 1u) {
                g_arg_buf[g_argc][out++] = cmd[i];
            }
            i++;
        }
        g_arg_buf[g_argc][out] = '\0';
        g_arg_len[g_argc] = out;
        g_argc++;
    }
    return 1u;
}

/* ------------------------------------------------------------------ */
/* Exported WASM API                                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t tracert_get_version(void) {
    return 5100u;
}

WASM_EXPORT
uint32_t tracert_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT
uint32_t tracert_get_buf_cap(void) {
    return IO_BUF_CAP;
}

WASM_EXPORT
void tracert_reset(void) {
    uint32_t i;
    uint32_t p;

    g_state = TRACERT_STATE_IDLE;
    g_last_nls_id = 0u;
    g_family = AF_UNSPEC;
    g_max_hops = DEFAULT_MAXIMUM_HOPS;
    g_timeout_ms = DEFAULT_TIMEOUT;
    g_do_reverse_lookup = 1u;
    g_opt_ttl = 1u;
    g_opt_tos = DEFAULT_TOS;
    g_opt_flags = DEFAULT_FLAGS;
    g_opt_size = 0u;
    zero_bytes(g_opt_data, MAX_OPT_SIZE);
    g_sr_index = 0u;
    g_target_ip = 0u;
    g_found_address = 0u;
    g_has_source_addr = 0u;

    g_current_probe = 0u;
    g_hop_have_reply = 0u;
    g_hop_reply_ip = 0u;
    g_last_sleep_ms = 0u;
    g_hop_count = 0u;

    for (i = 0u; i < MAX_HOPS_LIMIT; i++) {
        g_hops[i].ttl = 0u;
        g_hops[i].had_reply = 0u;
        g_hops[i].responder_ip = 0u;
        g_hops[i].final_cls = 0u;
        g_hops[i].last_status = 0u;
        g_hops[i].probes_recorded = 0u;
        for (p = 0u; p < PROBES_PER_HOP; p++) {
            g_hops[i].rtt[p] = 0u;
            g_hops[i].status[p] = 0u;
        }
    }

    g_stat_probes_sent = 0u;
    g_stat_replies = 0u;
    g_stat_timeouts = 0u;
    g_stat_ttl_expired = 0u;
    g_stat_fatal_errors = 0u;
    g_stat_min_rtt = 0xffffffffu;
    g_stat_max_rtt = 0u;
    g_stat_rtt_sum = 0u;
}

WASM_EXPORT
uint32_t tracert_str2ip(uint32_t ptr, uint32_t len) {
    return str2ip_internal((const uint8_t *)(uintptr_t)ptr, len);
}

WASM_EXPORT
uint32_t tracert_format_ipv4(uint32_t net_addr, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;
    uint32_t b0 = (net_addr) & 0xffu;
    uint32_t b1 = (net_addr >> 8) & 0xffu;
    uint32_t b2 = (net_addr >> 16) & 0xffu;
    uint32_t b3 = (net_addr >> 24) & 0xffu;

    pos = append_u32(dst, pos, out_cap, b0);
    pos = append_char(dst, pos, out_cap, '.');
    pos = append_u32(dst, pos, out_cap, b1);
    pos = append_char(dst, pos, out_cap, '.');
    pos = append_u32(dst, pos, out_cap, b2);
    pos = append_char(dst, pos, out_cap, '.');
    pos = append_u32(dst, pos, out_cap, b3);
    if (out_cap > 0u) {
        dst[(pos < out_cap) ? pos : (out_cap - 1u)] = '\0';
    }
    return pos;
}

WASM_EXPORT
uint32_t tracert_get_error_nls_id(uint32_t status) {
    uint32_t i;
    for (i = 0u; i < ERROR_TABLE_COUNT; i++) {
        if (g_error_table[i].error == status ||
            g_error_table[i].error == IP_GENERAL_FAILURE) {
            return g_error_table[i].error_nls_id;
        }
    }
    return TRACERT_GENERAL_FAILURE;
}

WASM_EXPORT
uint32_t tracert_classify_status(uint32_t family, uint32_t status) {
    (void)family;
    if (status == IP_SUCCESS) {
        return TRACERT_CLS_SUCCESS;
    }
    if (status == IP_TTL_EXPIRED_TRANSIT || status == IP_HOP_LIMIT_EXCEEDED) {
        return TRACERT_CLS_TTL_EXPIRED;
    }
    if (status == IP_REQ_TIMED_OUT) {
        return TRACERT_CLS_TIMEOUT;
    }
    if (status < IP_STATUS_BASE) {
        return TRACERT_CLS_TRANSMIT_ERROR;
    }
    return TRACERT_CLS_FATAL_IP_ERROR;
}

/*
 * Matches net/tcpip/commands/tracert/tracert.c print_time() and
 * localmsg.mc TRACERT_TIME / TRACERT_TIME_10MS / TRACERT_NO_REPLY_TIME.
 */
WASM_EXPORT
uint32_t tracert_format_rtt(uint32_t rtt_ms, uint32_t is_timeout,
                            uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;

    if (is_timeout) {
        pos = append_cstr(dst, pos, out_cap, "   *     ");
    } else if (rtt_ms > 0u) {
        pos = append_u32_pad(dst, pos, out_cap, rtt_ms, 4u);
        pos = append_cstr(dst, pos, out_cap, " ms  ");
    } else {
        pos = append_cstr(dst, pos, out_cap, "  <1 ms  ");
    }

    if (out_cap > 0u) {
        dst[(pos < out_cap) ? pos : (out_cap - 1u)] = '\0';
    }
    return pos;
}

/*
 * Parses an NT 5.1 tracert command line (without argv[0]).
 * Supports: -d, -h <1..255>, -j <host-list>, -w <timeout>, -R, -S <addr>,
 *           -4, -6, -? (with '-' or '/' switch prefix) and numeric IPv4 target.
 * Returns 1 on success (TRACERT_STATE_READY), 0 on error (check last_nls_id).
 */
WASM_EXPORT
uint32_t tracert_parse_args(uint32_t cmdline_ptr, uint32_t cmdline_len) {
    const uint8_t *cmd = (const uint8_t *)(uintptr_t)cmdline_ptr;
    uint32_t i;

    tracert_reset();
    if (!tokenize_cmdline(cmd, cmdline_len) || g_argc == 0u) {
        g_last_nls_id = TRACERT_USAGE;
        g_state = TRACERT_STATE_ERROR;
        return 0u;
    }

    for (i = 0u; i < g_argc; i++) {
        uint8_t *arg = g_arg_buf[i];
        uint32_t alen = g_arg_len[i];

        if (alen >= 2u && (arg[0] == '-' || arg[0] == '/')) {
            switch (arg[1]) {
            case '?':
                g_last_nls_id = TRACERT_USAGE;
                g_state = TRACERT_STATE_ERROR;
                return 0u;

            case 'd':
                g_do_reverse_lookup = 0u;
                break;

            case 'h': {
                uint32_t val = 0u;
                if (i + 1u >= g_argc) {
                    g_last_nls_id = TRACERT_NO_OPTION_VALUE;
                    g_state = TRACERT_STATE_ERROR;
                    return 0u;
                }
                i++;
                if (!parse_u32_auto(g_arg_buf[i], g_arg_len[i], &val) ||
                    val < 1u || val > MAX_HOPS_LIMIT) {
                    g_last_nls_id = TRACERT_BAD_OPTION_VALUE;
                    g_state = TRACERT_STATE_ERROR;
                    return 0u;
                }
                g_max_hops = val;
                break;
            }

            case 'j': {
                uint32_t current_index;
                uint32_t opt_len;
                uint32_t temp_addr;

                if (!set_family(AF_INET)) {
                    return 0u;
                }
                current_index = g_opt_size;
                if ((current_index + 7u) > MAX_OPT_SIZE) {
                    g_last_nls_id = TRACERT_TOO_MANY_OPTIONS;
                    g_state = TRACERT_STATE_ERROR;
                    return 0u;
                }

                g_opt_data[current_index] = (uint8_t)IP_OPT_LSRR;
                g_opt_data[current_index + 1u] = 3u;
                g_opt_data[current_index + 2u] = 4u;
                g_opt_size += 3u;

                /* In tracert.c: while ((i < (argc - 2)) && (*argv[i+1] != '-')) */
                while ((i + 2u < g_argc) && (g_arg_buf[i + 1u][0] != '-')) {
                    if ((current_index + 7u) > MAX_OPT_SIZE ||
                        (g_opt_size + 8u) > MAX_OPT_SIZE) {
                        g_last_nls_id = TRACERT_TOO_MANY_OPTIONS;
                        g_state = TRACERT_STATE_ERROR;
                        return 0u;
                    }
                    i++;
                    temp_addr = str2ip_internal(g_arg_buf[i], g_arg_len[i]);
                    if (temp_addr == 0u) {
                        g_last_nls_id = TRACERT_BAD_ROUTE_ADDRESS;
                        g_state = TRACERT_STATE_ERROR;
                        return 0u;
                    }
                    opt_len = (uint32_t)g_opt_data[current_index + 1u];
                    write_unaligned_u32(&g_opt_data[current_index + opt_len], temp_addr);
                    g_opt_data[current_index + 1u] = (uint8_t)(opt_len + 4u);
                    g_opt_size += 4u;
                }

                opt_len = (uint32_t)g_opt_data[current_index + 1u];
                g_sr_index = current_index + opt_len;
                g_opt_data[current_index + 1u] = (uint8_t)(opt_len + 4u);
                g_opt_size += 4u;
                break;
            }

            case 'w': {
                uint32_t val = 0u;
                if (i + 1u >= g_argc) {
                    g_last_nls_id = TRACERT_NO_OPTION_VALUE;
                    g_state = TRACERT_STATE_ERROR;
                    return 0u;
                }
                i++;
                if (!parse_u32_auto(g_arg_buf[i], g_arg_len[i], &val) ||
                    val < 1u) {
                    g_last_nls_id = TRACERT_BAD_OPTION_VALUE;
                    g_state = TRACERT_STATE_ERROR;
                    return 0u;
                }
                g_timeout_ms = val;
                break;
            }

            case 'R':
                if (!set_family(AF_INET6)) {
                    return 0u;
                }
                g_opt_flags |= ICMPV6_ECHO_REQUEST_FLAG_REVERSE;
                break;

            case 'S':
                if (!set_family(AF_INET6)) {
                    return 0u;
                }
                if (i + 1u >= g_argc) {
                    g_last_nls_id = TRACERT_BAD_OPTION_VALUE;
                    g_state = TRACERT_STATE_ERROR;
                    return 0u;
                }
                i++;
                g_has_source_addr = 1u;
                break;

            case '4':
                if (!set_family(AF_INET)) {
                    return 0u;
                }
                break;

            case '6':
                if (!set_family(AF_INET6)) {
                    return 0u;
                }
                break;

            default:
                g_last_nls_id = TRACERT_INVALID_SWITCH;
                g_state = TRACERT_STATE_ERROR;
                return 0u;
            }
        } else {
            uint32_t ip = str2ip_internal(arg, alen);
            g_found_address = 1u;
            if (ip != 0u) {
                if (g_family == AF_INET6) {
                    g_last_nls_id = TRACERT_MESSAGE_1;
                    g_state = TRACERT_STATE_ERROR;
                    return 0u;
                }
                g_family = AF_INET;
                g_target_ip = ip;
            } else {
                g_last_nls_id = TRACERT_MESSAGE_1;
                g_state = TRACERT_STATE_ERROR;
                return 0u;
            }
        }
    }

    if (!g_found_address) {
        g_last_nls_id = TRACERT_NO_ADDRESS;
        g_state = TRACERT_STATE_ERROR;
        return 0u;
    }

    if (g_family == AF_INET && g_sr_index != 0u) {
        write_unaligned_u32(&g_opt_data[g_sr_index], g_target_ip);
    }

    g_state = TRACERT_STATE_READY;
    return 1u;
}

/*
 * Records one probe result into the exact NT 5.1 tracert.c hop/TTL loop.
 * Returns the classification code (TRACERT_CLS_*).
 * When trace completes (IP_SUCCESS on probe 2, fatal error, or TTL > max_hops),
 * g_state transitions to TRACERT_STATE_COMPLETE and g_last_nls_id is set to
 * TRACERT_MESSAGE_8 ("Trace complete.").
 */
WASM_EXPORT
uint32_t tracert_record_probe(uint32_t status, uint32_t rtt_ms, uint32_t responder_ip) {
    uint32_t cls;
    uint32_t hop_idx;
    uint32_t probe_idx;
    struct hop_record *hop;

    if (g_state == TRACERT_STATE_IDLE) {
        g_state = TRACERT_STATE_RUNNING;
        if (g_family == AF_UNSPEC) {
            g_family = AF_INET;
        }
    } else if (g_state == TRACERT_STATE_READY) {
        g_state = TRACERT_STATE_RUNNING;
    } else if (g_state != TRACERT_STATE_RUNNING) {
        return TRACERT_CLS_FATAL_IP_ERROR;
    }

    if (g_opt_ttl == 0u || g_opt_ttl > g_max_hops || g_opt_ttl > MAX_HOPS_LIMIT) {
        g_state = TRACERT_STATE_COMPLETE;
        g_last_nls_id = TRACERT_MESSAGE_8;
        return TRACERT_CLS_FATAL_IP_ERROR;
    }

    hop_idx = g_opt_ttl - 1u;
    probe_idx = g_current_probe;
    hop = &g_hops[hop_idx];
    if (hop->ttl == 0u) {
        hop->ttl = g_opt_ttl;
        g_hop_count = g_opt_ttl;
    }

    cls = tracert_classify_status(g_family, status);
    hop->rtt[probe_idx] = rtt_ms;
    hop->status[probe_idx] = status;
    hop->last_status = status;
    hop->final_cls = cls;
    hop->probes_recorded = probe_idx + 1u;

    g_stat_probes_sent++;
    g_last_sleep_ms = 0u;

    if (cls == TRACERT_CLS_TIMEOUT) {
        g_stat_timeouts++;
        if (probe_idx == PROBES_PER_HOP - 1u) {
            if (g_hop_have_reply) {
                hop->had_reply = 1u;
                hop->responder_ip = g_hop_reply_ip;
            } else {
                hop->had_reply = 0u;
                hop->responder_ip = 0u;
            }
            g_current_probe = 0u;
            g_hop_have_reply = 0u;
            g_hop_reply_ip = 0u;
            g_opt_ttl++;
            if (g_opt_ttl > g_max_hops || g_opt_ttl == 0u) {
                g_state = TRACERT_STATE_COMPLETE;
                g_last_nls_id = TRACERT_MESSAGE_8;
            }
        } else {
            g_current_probe++;
        }
        return cls;
    }

    if (cls == TRACERT_CLS_SUCCESS) {
        g_stat_replies++;
        if (rtt_ms < g_stat_min_rtt) {
            g_stat_min_rtt = rtt_ms;
        }
        if (rtt_ms > g_stat_max_rtt) {
            g_stat_max_rtt = rtt_ms;
        }
        g_stat_rtt_sum += rtt_ms;

        hop->had_reply = 1u;
        hop->responder_ip = responder_ip;
        if (probe_idx == PROBES_PER_HOP - 1u) {
            g_current_probe = 0u;
            g_hop_have_reply = 0u;
            g_hop_reply_ip = 0u;
            g_state = TRACERT_STATE_COMPLETE;
            g_last_nls_id = TRACERT_MESSAGE_8;
        } else {
            g_hop_have_reply = 1u;
            g_hop_reply_ip = responder_ip;
            g_current_probe++;
        }
        return cls;
    }

    if (cls == TRACERT_CLS_TTL_EXPIRED) {
        g_stat_replies++;
        g_stat_ttl_expired++;
        if (rtt_ms < g_stat_min_rtt) {
            g_stat_min_rtt = rtt_ms;
        }
        if (rtt_ms > g_stat_max_rtt) {
            g_stat_max_rtt = rtt_ms;
        }
        g_stat_rtt_sum += rtt_ms;

        hop->had_reply = 1u;
        hop->responder_ip = responder_ip;
        if (probe_idx == PROBES_PER_HOP - 1u) {
            if (rtt_ms < MIN_INTERVAL) {
                g_last_sleep_ms = MIN_INTERVAL - rtt_ms;
            }
            g_current_probe = 0u;
            g_hop_have_reply = 0u;
            g_hop_reply_ip = 0u;
            g_opt_ttl++;
            if (g_opt_ttl > g_max_hops || g_opt_ttl == 0u) {
                g_state = TRACERT_STATE_COMPLETE;
                g_last_nls_id = TRACERT_MESSAGE_8;
            }
        } else {
            g_hop_have_reply = 1u;
            g_hop_reply_ip = responder_ip;
            g_current_probe++;
        }
        return cls;
    }

    /* Transmit error (< IP_STATUS_BASE) or fatal IP error -> loop_end */
    g_stat_fatal_errors++;
    if (cls == TRACERT_CLS_FATAL_IP_ERROR && responder_ip != 0u) {
        hop->had_reply = 1u;
        hop->responder_ip = responder_ip;
    }
    g_state = TRACERT_STATE_COMPLETE;
    g_last_nls_id = TRACERT_MESSAGE_8;
    return cls;
}

WASM_EXPORT
uint32_t tracert_format_hop_line(uint32_t hop_ttl, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0u;
    uint32_t p;
    const struct hop_record *hop;

    if (hop_ttl == 0u || hop_ttl > g_hop_count || hop_ttl > MAX_HOPS_LIMIT) {
        return 0u;
    }
    hop = &g_hops[hop_ttl - 1u];

    /* TRACERT_MESSAGE_4: "%1!3lu!  " */
    pos = append_u32_pad(dst, pos, out_cap, hop->ttl, 3u);
    pos = append_cstr(dst, pos, out_cap, "  ");

    for (p = 0u; p < hop->probes_recorded && p < PROBES_PER_HOP; p++) {
        uint32_t st = hop->status[p];
        uint32_t c = tracert_classify_status(g_family, st);
        if (c == TRACERT_CLS_TIMEOUT) {
            pos = append_cstr(dst, pos, out_cap, "   *     ");
        } else if (c == TRACERT_CLS_SUCCESS || c == TRACERT_CLS_TTL_EXPIRED) {
            if (hop->rtt[p] > 0u) {
                pos = append_u32_pad(dst, pos, out_cap, hop->rtt[p], 4u);
                pos = append_cstr(dst, pos, out_cap, " ms  ");
            } else {
                pos = append_cstr(dst, pos, out_cap, "  <1 ms  ");
            }
        }
    }

    if (hop->final_cls == TRACERT_CLS_TRANSMIT_ERROR) {
        pos = append_cstr(dst, pos, out_cap, "Transmit error: code ");
        pos = append_u32(dst, pos, out_cap, hop->last_status);
        pos = append_char(dst, pos, out_cap, '.');
    } else if (hop->final_cls == TRACERT_CLS_FATAL_IP_ERROR) {
        if (hop->had_reply && hop->responder_ip != 0u) {
            uint8_t ipbuf[20];
            uint32_t iplen = tracert_format_ipv4(hop->responder_ip,
                                                 (uint32_t)(uintptr_t)ipbuf,
                                                 20u);
            uint32_t k;
            for (k = 0u; k < iplen; k++) {
                pos = append_char(dst, pos, out_cap, ipbuf[k]);
            }
            pos = append_cstr(dst, pos, out_cap, "  reports: ");
        }
        pos = append_cstr(dst, pos, out_cap,
                          nls_id_to_text(tracert_get_error_nls_id(hop->last_status)));
    } else if (hop->had_reply) {
        uint8_t ipbuf[20];
        uint32_t iplen = tracert_format_ipv4(hop->responder_ip,
                                             (uint32_t)(uintptr_t)ipbuf,
                                             20u);
        uint32_t k;
        for (k = 0u; k < iplen; k++) {
            pos = append_char(dst, pos, out_cap, ipbuf[k]);
        }
    } else if (hop->probes_recorded >= PROBES_PER_HOP) {
        pos = append_cstr(dst, pos, out_cap, "Request timed out.");
    }

    if (out_cap > 0u) {
        dst[(pos < out_cap) ? pos : (out_cap - 1u)] = '\0';
    }
    return pos;
}

/* ------------------------------------------------------------------ */
/* State and statistics getters                                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tracert_get_state(void)             { return g_state; }
WASM_EXPORT uint32_t tracert_get_last_nls_id(void)       { return g_last_nls_id; }
WASM_EXPORT uint32_t tracert_get_family(void)            { return g_family; }
WASM_EXPORT uint32_t tracert_get_max_hops(void)          { return g_max_hops; }
WASM_EXPORT uint32_t tracert_get_timeout_ms(void)        { return g_timeout_ms; }
WASM_EXPORT uint32_t tracert_get_do_reverse(void)        { return g_do_reverse_lookup; }
WASM_EXPORT uint32_t tracert_get_flags(void)             { return g_opt_flags; }
WASM_EXPORT uint32_t tracert_get_current_ttl(void)       { return g_opt_ttl; }
WASM_EXPORT uint32_t tracert_get_current_probe(void)     { return g_current_probe; }
WASM_EXPORT uint32_t tracert_get_target_ip(void)         { return g_target_ip; }
WASM_EXPORT uint32_t tracert_get_options_size(void)      { return g_opt_size; }
WASM_EXPORT uint32_t tracert_get_sr_index(void)          { return g_sr_index; }
WASM_EXPORT uint32_t tracert_get_last_sleep_ms(void)     { return g_last_sleep_ms; }
WASM_EXPORT uint32_t tracert_get_hop_count(void)         { return g_hop_count; }
WASM_EXPORT uint32_t tracert_get_has_source_addr(void)   { return g_has_source_addr; }

WASM_EXPORT
uint32_t tracert_get_option_byte(uint32_t index) {
    if (index >= MAX_OPT_SIZE) {
        return 0u;
    }
    return (uint32_t)g_opt_data[index];
}

WASM_EXPORT
uint32_t tracert_get_hop_ip(uint32_t hop_ttl) {
    if (hop_ttl == 0u || hop_ttl > g_hop_count || hop_ttl > MAX_HOPS_LIMIT) {
        return 0u;
    }
    return g_hops[hop_ttl - 1u].responder_ip;
}

WASM_EXPORT
uint32_t tracert_get_hop_probe_rtt(uint32_t hop_ttl, uint32_t probe_idx) {
    if (hop_ttl == 0u || hop_ttl > g_hop_count || hop_ttl > MAX_HOPS_LIMIT ||
        probe_idx >= PROBES_PER_HOP) {
        return 0u;
    }
    return g_hops[hop_ttl - 1u].rtt[probe_idx];
}

WASM_EXPORT
uint32_t tracert_get_hop_probe_status(uint32_t hop_ttl, uint32_t probe_idx) {
    if (hop_ttl == 0u || hop_ttl > g_hop_count || hop_ttl > MAX_HOPS_LIMIT ||
        probe_idx >= PROBES_PER_HOP) {
        return 0u;
    }
    return g_hops[hop_ttl - 1u].status[probe_idx];
}

WASM_EXPORT
uint32_t tracert_get_hop_had_reply(uint32_t hop_ttl) {
    if (hop_ttl == 0u || hop_ttl > g_hop_count || hop_ttl > MAX_HOPS_LIMIT) {
        return 0u;
    }
    return g_hops[hop_ttl - 1u].had_reply;
}

WASM_EXPORT
uint32_t tracert_get_hop_final_cls(uint32_t hop_ttl) {
    if (hop_ttl == 0u || hop_ttl > g_hop_count || hop_ttl > MAX_HOPS_LIMIT) {
        return 0u;
    }
    return g_hops[hop_ttl - 1u].final_cls;
}

WASM_EXPORT uint32_t tracert_get_stat_probes_sent(void)  { return g_stat_probes_sent; }
WASM_EXPORT uint32_t tracert_get_stat_replies(void)      { return g_stat_replies; }
WASM_EXPORT uint32_t tracert_get_stat_timeouts(void)     { return g_stat_timeouts; }
WASM_EXPORT uint32_t tracert_get_stat_ttl_expired(void)  { return g_stat_ttl_expired; }
WASM_EXPORT uint32_t tracert_get_stat_fatal_errors(void) { return g_stat_fatal_errors; }
WASM_EXPORT uint32_t tracert_get_stat_min_rtt(void)      { return (g_stat_replies > 0u) ? g_stat_min_rtt : 0u; }
WASM_EXPORT uint32_t tracert_get_stat_max_rtt(void)      { return g_stat_max_rtt; }
WASM_EXPORT uint32_t tracert_get_stat_avg_rtt(void)      { return (g_stat_replies > 0u) ? (g_stat_rtt_sum / g_stat_replies) : 0u; }

WASM_EXPORT uint32_t tracert_get_error_table_count(void) { return ERROR_TABLE_COUNT; }

WASM_EXPORT
uint32_t tracert_get_error_table_entry(uint32_t idx, uint32_t which) {
    if (idx >= ERROR_TABLE_COUNT) {
        return 0u;
    }
    return (which == 0u) ? g_error_table[idx].error : g_error_table[idx].error_nls_id;
}
