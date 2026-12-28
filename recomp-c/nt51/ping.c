/*
 * NT 5.1 TCP/IP ping.exe ICMP Echo utility helpers, freestanding C->WASM port.
 *
 * Grounded in:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/commands/ping/ping.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/commands/ping/localmsg.mc
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/ipexport.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from net/tcpip/commands/ping/ping.c */
#define PING_ICMP_ECHO_REPLY_SIZE        28u    /* sizeof(ICMP_ECHO_REPLY) on x86 */
#define PING_MAX_OPT_SIZE                40u    /* MAX_OPT_SIZE in ipexport.h */
#define PING_MAX_BUFFER_SIZE             (PING_ICMP_ECHO_REPLY_SIZE + 0xfff7u + PING_MAX_OPT_SIZE)
#define PING_DEFAULT_BUFFER_SIZE         (0x2000u - 8u)
#define PING_DEFAULT_SEND_SIZE           32u
#define PING_MAX_SEND_SIZE               65500u /* MohsinA, 13-Nov-96: < 64K */
#define PING_DEFAULT_COUNT               4u
#define PING_COUNT_INFINITE              0xffffffffu
#define PING_DEFAULT_TTL                 128u
#define PING_DEFAULT_TOS                 0u
#define PING_DEFAULT_TIMEOUT             4000u
#define PING_MIN_INTERVAL                1000u
#define PING_ICMP_HEADER_SIZE            8u
#define PING_MAX_ICMP_PACKET_SIZE        (PING_ICMP_HEADER_SIZE + PING_MAX_SEND_SIZE)

/* ICMPv4 types */
#define PING_ICMP_ECHO_REPLY             0u
#define PING_ICMP_ECHO_REQUEST           8u

/* Address families (winsock2.h) */
#define PING_AF_UNSPEC                   0u
#define PING_AF_INET                     2u
#define PING_AF_INET6                    23u

/* IP header and ICMPv6 flags (ipexport.h / ntddip6.h) */
#define PING_IP_FLAG_DF                  0x02u
#define PING_ICMPV6_FLAG_REVERSE         0x01u

/* IP option types (public/sdk/inc/ipexport.h) */
#define PING_IP_OPT_EOL                  0u
#define PING_IP_OPT_NOP                  1u
#define PING_IP_OPT_RR                   7u
#define PING_IP_OPT_TS                   0x44u
#define PING_IP_OPT_SECURITY             0x82u
#define PING_IP_OPT_LSRR                 0x83u
#define PING_IP_OPT_SID                  0x88u
#define PING_IP_OPT_SSRR                 0x89u
#define PING_IP_OPT_ROUTER_ALERT         0x94u

/* IP_STATUS constants (public/sdk/inc/ipexport.h) */
#define PING_IP_SUCCESS                  0u
#define PING_IP_STATUS_BASE              11000u
#define PING_IP_BUF_TOO_SMALL            (PING_IP_STATUS_BASE + 1u)
#define PING_IP_DEST_NET_UNREACHABLE     (PING_IP_STATUS_BASE + 2u)
#define PING_IP_DEST_HOST_UNREACHABLE    (PING_IP_STATUS_BASE + 3u)
#define PING_IP_DEST_PROT_UNREACHABLE    (PING_IP_STATUS_BASE + 4u)
#define PING_IP_DEST_PORT_UNREACHABLE    (PING_IP_STATUS_BASE + 5u)
#define PING_IP_NO_RESOURCES             (PING_IP_STATUS_BASE + 6u)
#define PING_IP_BAD_OPTION               (PING_IP_STATUS_BASE + 7u)
#define PING_IP_HW_ERROR                 (PING_IP_STATUS_BASE + 8u)
#define PING_IP_PACKET_TOO_BIG           (PING_IP_STATUS_BASE + 9u)
#define PING_IP_REQ_TIMED_OUT            (PING_IP_STATUS_BASE + 10u)
#define PING_IP_BAD_REQ                  (PING_IP_STATUS_BASE + 11u)
#define PING_IP_BAD_ROUTE                (PING_IP_STATUS_BASE + 12u)
#define PING_IP_TTL_EXPIRED_TRANSIT      (PING_IP_STATUS_BASE + 13u)
#define PING_IP_TTL_EXPIRED_REASSEM      (PING_IP_STATUS_BASE + 14u)
#define PING_IP_PARAM_PROBLEM            (PING_IP_STATUS_BASE + 15u)
#define PING_IP_SOURCE_QUENCH            (PING_IP_STATUS_BASE + 16u)
#define PING_IP_OPTION_TOO_BIG           (PING_IP_STATUS_BASE + 17u)
#define PING_IP_BAD_DESTINATION          (PING_IP_STATUS_BASE + 18u)
#define PING_IP_NEGOTIATING_IPSEC        (PING_IP_STATUS_BASE + 32u)
#define PING_IP_GENERAL_FAILURE          (PING_IP_STATUS_BASE + 50u)

/* NLS message IDs (net/tcpip/commands/ping/localmsg.mc) */
#define PING_MSG_MISSING_VALUE           10001u /* PING_MESSAGE_1 */
#define PING_MSG_BAD_VALUE               10002u /* PING_MESSAGE_2 */
#define PING_MSG_BAD_ROUTE               10004u /* PING_MESSAGE_4 */
#define PING_MSG_BAD_OPTION              10011u /* PING_MESSAGE_11 */
#define PING_MSG_TRANSMIT_FAILED         10018u /* PING_MESSAGE_18 */
#define PING_MSG_BUF_TOO_SMALL           10025u /* PING_BUF_TOO_SMALL */
#define PING_MSG_DEST_NET_UNREACHABLE    10026u /* PING_DEST_NET_UNREACHABLE */
#define PING_MSG_DEST_HOST_UNREACHABLE   10027u /* PING_DEST_HOST_UNREACHABLE */
#define PING_MSG_DEST_PROT_UNREACHABLE   10028u /* PING_DEST_PROT_UNREACHABLE */
#define PING_MSG_DEST_PORT_UNREACHABLE   10029u /* PING_DEST_PORT_UNREACHABLE */
#define PING_MSG_NO_RESOURCES            10030u /* PING_NO_RESOURCES */
#define PING_MSG_BAD_OPTION_SPEC         10031u /* PING_BAD_OPTION */
#define PING_MSG_HW_ERROR                10032u /* PING_HW_ERROR */
#define PING_MSG_PACKET_TOO_BIG          10033u /* PING_PACKET_TOO_BIG */
#define PING_MSG_REQ_TIMED_OUT           10034u /* PING_REQ_TIMED_OUT */
#define PING_MSG_BAD_REQ                 10035u /* PING_BAD_REQ */
#define PING_MSG_INVALID_ROUTE           10036u /* PING_BAD_ROUTE */
#define PING_MSG_TTL_EXPIRED_TRANSIT     10037u /* PING_TTL_EXPIRED_TRANSIT */
#define PING_MSG_TTL_EXPIRED_REASSEM     10038u /* PING_TTL_EXPIRED_REASSEM */
#define PING_MSG_PARAM_PROBLEM           10039u /* PING_PARAM_PROBLEM */
#define PING_MSG_SOURCE_QUENCH           10040u /* PING_SOURCE_QUENCH */
#define PING_MSG_OPTION_TOO_BIG          10041u /* PING_OPTION_TOO_BIG */
#define PING_MSG_BAD_DESTINATION         10042u /* PING_BAD_DESTINATION */
#define PING_MSG_GENERAL_FAILURE         10043u /* PING_GENERAL_FAILURE */
#define PING_MSG_BAD_OPTION_COMBO        10045u /* PING_BAD_OPTION_COMBO */
#define PING_MSG_INVALID_RR_OPTION       10046u /* PING_INVALID_RR_OPTION */
#define PING_MSG_INVALID_TS_OPTION       10054u /* PING_INVALID_TS_OPTION */
#define PING_MSG_TOO_MANY_OPTIONS        10055u /* PING_TOO_MANY_OPTIONS */
#define PING_MSG_NEGOTIATING_IPSEC       10066u /* PING_NEGOTIATING_IPSEC */

/* ICMP parse status codes */
#define PING_PARSE_OK                    0u
#define PING_PARSE_TOO_SHORT             1u
#define PING_PARSE_BAD_CHECKSUM          2u
#define PING_PARSE_UNEXPECTED_TYPE       3u
#define PING_PARSE_BAD_CODE              4u
#define PING_PARSE_ID_MISMATCH           5u
#define PING_PARSE_SEQ_MISMATCH          6u

/* TTL classification codes */
#define PING_TTL_INVALID                 0u
#define PING_TTL_CLASS_UNIX              1u /* 1..64 */
#define PING_TTL_CLASS_WINDOWS           2u /* 65..128 */
#define PING_TTL_CLASS_HIGH              3u /* 129..255 */

#define PING_MAX_PARSED_ENTRIES          16u
#define PING_MISCOMPARE_NONE             0xffffffffu

struct ip_error_entry {
    uint32_t error;
    uint32_t nls_id;
};

/* Exact ErrorTable[] from net/tcpip/commands/ping/ping.c */
static const struct ip_error_entry g_error_table[] = {
    { PING_IP_BUF_TOO_SMALL,          PING_MSG_BUF_TOO_SMALL },
    { PING_IP_DEST_NET_UNREACHABLE,   PING_MSG_DEST_NET_UNREACHABLE },
    { PING_IP_DEST_HOST_UNREACHABLE,  PING_MSG_DEST_HOST_UNREACHABLE },
    { PING_IP_DEST_PROT_UNREACHABLE,  PING_MSG_DEST_PROT_UNREACHABLE },
    { PING_IP_DEST_PORT_UNREACHABLE,  PING_MSG_DEST_PORT_UNREACHABLE },
    { PING_IP_NO_RESOURCES,           PING_MSG_NO_RESOURCES },
    { PING_IP_BAD_OPTION,             PING_MSG_BAD_OPTION_SPEC },
    { PING_IP_HW_ERROR,               PING_MSG_HW_ERROR },
    { PING_IP_PACKET_TOO_BIG,         PING_MSG_PACKET_TOO_BIG },
    { PING_IP_REQ_TIMED_OUT,          PING_MSG_REQ_TIMED_OUT },
    { PING_IP_BAD_REQ,                PING_MSG_BAD_REQ },
    { PING_IP_BAD_ROUTE,              PING_MSG_INVALID_ROUTE },
    { PING_IP_TTL_EXPIRED_TRANSIT,    PING_MSG_TTL_EXPIRED_TRANSIT },
    { PING_IP_TTL_EXPIRED_REASSEM,    PING_MSG_TTL_EXPIRED_REASSEM },
    { PING_IP_PARAM_PROBLEM,          PING_MSG_PARAM_PROBLEM },
    { PING_IP_SOURCE_QUENCH,          PING_MSG_SOURCE_QUENCH },
    { PING_IP_OPTION_TOO_BIG,         PING_MSG_OPTION_TOO_BIG },
    { PING_IP_BAD_DESTINATION,        PING_MSG_BAD_DESTINATION },
    { PING_IP_NEGOTIATING_IPSEC,      PING_MSG_NEGOTIATING_IPSEC },
    { PING_IP_GENERAL_FAILURE,        PING_MSG_GENERAL_FAILURE }
};

struct parsed_opt_entry {
    uint32_t type;
    uint32_t addr;
    uint32_t timestamp;
};

/* Static buffers to stay well under the 64 KiB wasm stack limit */
static uint8_t g_send_options[PING_MAX_OPT_SIZE];
static uint8_t g_scratch_packet[PING_MAX_ICMP_PACKET_SIZE];
static uint8_t g_scratch_reply[PING_MAX_ICMP_PACKET_SIZE];
static struct parsed_opt_entry g_parsed_entries[PING_MAX_PARSED_ENTRIES];

/* Statistics state mirroring globals in ping.c */
static uint32_t g_num_send = 0u;
static uint32_t g_num_recv = 0u;
static uint32_t g_time_min = 0xffffffffu;
static uint32_t g_time_max = 0u;
static uint32_t g_time_total = 0u;

/* Parsed option state mirroring locals in ping.c main() */
static uint32_t g_opt_count = PING_DEFAULT_COUNT;
static uint32_t g_opt_send_size = PING_DEFAULT_SEND_SIZE;
static uint32_t g_opt_ttl = PING_DEFAULT_TTL;
static uint32_t g_opt_tos = PING_DEFAULT_TOS;
static uint32_t g_opt_timeout = PING_DEFAULT_TIMEOUT;
static uint32_t g_opt_flags = 0u;
static uint32_t g_opt_family = PING_AF_UNSPEC;
static uint32_t g_opt_dnsreq = 0u;
static uint32_t g_opt_length = 0u;
static uint32_t g_opt_index = 0u;
static int g_sr_index = -1;
static uint32_t g_source_routing = 0u;
static uint32_t g_opt_last_error = 0u;

/* Last parsed ICMP header fields */
static uint32_t g_last_reply_type = 0u;
static uint32_t g_last_reply_code = 0u;
static uint32_t g_last_reply_checksum = 0u;
static uint32_t g_last_reply_id = 0u;
static uint32_t g_last_reply_seq = 0u;
static uint32_t g_last_reply_payload_len = 0u;

/* ProcessOptions output state */
static uint32_t g_parsed_opt_count = 0u;
static uint32_t g_parsed_opt_error = 0u;

/* Byte-loop helpers so clang never emits libc memset/memcpy imports */
static void ping_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t ping_read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | (uint32_t)p[1];
}

static void ping_write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xffu);
    p[1] = (uint8_t)(v & 0xffu);
}

static uint32_t ping_read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) |
           (uint32_t)p[3];
}

static uint32_t ping_read_le32_unaligned(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void ping_write_le32_unaligned(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
    p[2] = (uint8_t)((v >> 16) & 0xffu);
    p[3] = (uint8_t)((v >> 24) & 0xffu);
}

/* Scratch buffer address accessors */
WASM_EXPORT uint32_t ping_get_send_options_ptr(void) {
    return (uint32_t)(unsigned long)&g_send_options[0];
}

WASM_EXPORT uint32_t ping_get_scratch_packet_ptr(void) {
    return (uint32_t)(unsigned long)&g_scratch_packet[0];
}

WASM_EXPORT uint32_t ping_get_scratch_reply_ptr(void) {
    return (uint32_t)(unsigned long)&g_scratch_reply[0];
}

/* Constant accessors */
WASM_EXPORT uint32_t ping_get_default_send_size(void) {
    return PING_DEFAULT_SEND_SIZE;
}

WASM_EXPORT uint32_t ping_get_max_send_size(void) {
    return PING_MAX_SEND_SIZE;
}

WASM_EXPORT uint32_t ping_get_default_count(void) {
    return PING_DEFAULT_COUNT;
}

WASM_EXPORT uint32_t ping_get_default_ttl(void) {
    return PING_DEFAULT_TTL;
}

WASM_EXPORT uint32_t ping_get_default_timeout(void) {
    return PING_DEFAULT_TIMEOUT;
}

WASM_EXPORT uint32_t ping_get_min_interval(void) {
    return PING_MIN_INTERVAL;
}

/* Receive buffer sizing from ping.c main() */
WASM_EXPORT uint32_t ping_calc_rcv_size(uint32_t send_size) {
    if (send_size <= PING_DEFAULT_SEND_SIZE) {
        return PING_DEFAULT_BUFFER_SIZE;
    }
    return PING_MAX_BUFFER_SIZE;
}

/* Sleep interval calculation from ping.c main() */
WASM_EXPORT uint32_t ping_calc_sleep_interval(uint32_t rtt_ms) {
    if (rtt_ms < PING_MIN_INTERVAL) {
        return PING_MIN_INTERVAL - rtt_ms;
    }
    return 0u;
}

/* Bounds clamping matching param() in ping.c */
WASM_EXPORT uint32_t ping_clamp_param(uint32_t value, uint32_t min_val, uint32_t max_val) {
    if (value < min_val) {
        return min_val;
    }
    if (value > max_val) {
        return max_val;
    }
    return value;
}

/* RFC 1071 ones-complement ICMP checksum */
WASM_EXPORT uint32_t ping_icmp_checksum(uint32_t buf_ptr, uint32_t len) {
    const uint8_t *p = (const uint8_t *)(unsigned long)buf_ptr;
    uint32_t sum = 0u;
    uint32_t i = 0u;

    while (i + 1u < len) {
        uint32_t word = ((uint32_t)p[i] << 8) | (uint32_t)p[i + 1u];
        sum += word;
        i += 2u;
    }
    if (i < len) {
        sum += ((uint32_t)p[i] << 8);
    }
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xffffu) + (sum >> 16);
    }
    return (~sum) & 0xffffu;
}

/* Exact payload pattern from ping.c main(): SendBuffer[i] = 'a' + (i % 23) */
WASM_EXPORT void ping_fill_pattern(uint32_t buf_ptr, uint32_t send_size) {
    uint8_t *p = (uint8_t *)(unsigned long)buf_ptr;
    uint32_t i;
    for (i = 0u; i < send_size; i++) {
        p[i] = (uint8_t)('a' + (i % 23u));
    }
}

/* Exact payload miscompare check from ping.c main() */
WASM_EXPORT uint32_t ping_verify_pattern(uint32_t send_ptr, uint32_t recv_ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(unsigned long)send_ptr;
    const uint8_t *r = (const uint8_t *)(unsigned long)recv_ptr;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (s[i] != r[i]) {
            return i;
        }
    }
    return PING_MISCOMPARE_NONE;
}

/* Build ICMPv4 Echo Request header + pattern payload and compute checksum */
WASM_EXPORT uint32_t ping_build_echo_packet(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t id,
    uint32_t seq,
    uint32_t payload_size
) {
    uint8_t *out = (uint8_t *)(unsigned long)out_ptr;
    uint32_t total_len;
    uint32_t csum;

    if (payload_size > PING_MAX_SEND_SIZE) {
        return 0u;
    }
    total_len = PING_ICMP_HEADER_SIZE + payload_size;
    if (out_cap < total_len) {
        return 0u;
    }

    out[0] = (uint8_t)PING_ICMP_ECHO_REQUEST;
    out[1] = 0u;
    out[2] = 0u;
    out[3] = 0u;
    ping_write_be16(out + 4u, id);
    ping_write_be16(out + 6u, seq);
    ping_fill_pattern(out_ptr + PING_ICMP_HEADER_SIZE, payload_size);

    csum = ping_icmp_checksum(out_ptr, total_len);
    ping_write_be16(out + 2u, csum);
    return total_len;
}

/* Parse and validate an ICMPv4 Echo Reply (or Echo Request when expected_type matches) */
WASM_EXPORT uint32_t ping_parse_echo_packet(
    uint32_t pkt_ptr,
    uint32_t pkt_len,
    uint32_t expected_id,
    uint32_t expected_seq
) {
    const uint8_t *p = (const uint8_t *)(unsigned long)pkt_ptr;
    uint32_t check;

    g_last_reply_type = 0u;
    g_last_reply_code = 0u;
    g_last_reply_checksum = 0u;
    g_last_reply_id = 0u;
    g_last_reply_seq = 0u;
    g_last_reply_payload_len = 0u;

    if (pkt_len < PING_ICMP_HEADER_SIZE) {
        return PING_PARSE_TOO_SHORT;
    }

    g_last_reply_type = (uint32_t)p[0];
    g_last_reply_code = (uint32_t)p[1];
    g_last_reply_checksum = ping_read_be16(p + 2u);
    g_last_reply_id = ping_read_be16(p + 4u);
    g_last_reply_seq = ping_read_be16(p + 6u);
    g_last_reply_payload_len = pkt_len - PING_ICMP_HEADER_SIZE;

    check = ping_icmp_checksum(pkt_ptr, pkt_len);
    if (check != 0u) {
        return PING_PARSE_BAD_CHECKSUM;
    }
    if (g_last_reply_type != PING_ICMP_ECHO_REPLY &&
        g_last_reply_type != PING_ICMP_ECHO_REQUEST) {
        return PING_PARSE_UNEXPECTED_TYPE;
    }
    if (g_last_reply_code != 0u) {
        return PING_PARSE_BAD_CODE;
    }
    if (g_last_reply_id != (expected_id & 0xffffu)) {
        return PING_PARSE_ID_MISMATCH;
    }
    if (g_last_reply_seq != (expected_seq & 0xffffu)) {
        return PING_PARSE_SEQ_MISMATCH;
    }
    return PING_PARSE_OK;
}

WASM_EXPORT uint32_t ping_last_reply_type(void) {
    return g_last_reply_type;
}

WASM_EXPORT uint32_t ping_last_reply_code(void) {
    return g_last_reply_code;
}

WASM_EXPORT uint32_t ping_last_reply_checksum(void) {
    return g_last_reply_checksum;
}

WASM_EXPORT uint32_t ping_last_reply_id(void) {
    return g_last_reply_id;
}

WASM_EXPORT uint32_t ping_last_reply_seq(void) {
    return g_last_reply_seq;
}

WASM_EXPORT uint32_t ping_last_reply_payload_len(void) {
    return g_last_reply_payload_len;
}

/* IP_STATUS classifier mirroring ErrorTable[] lookup in ping.c */
WASM_EXPORT uint32_t ping_classify_ip_status(uint32_t error_code) {
    uint32_t i;
    uint32_t count = (uint32_t)(sizeof(g_error_table) / sizeof(g_error_table[0]));

    if (error_code == PING_IP_SUCCESS) {
        return 0u;
    }
    if (error_code < PING_IP_STATUS_BASE) {
        return PING_MSG_TRANSMIT_FAILED;
    }
    for (i = 0u; i < count; i++) {
        if (g_error_table[i].error == error_code) {
            return g_error_table[i].nls_id;
        }
    }
    return PING_MSG_GENERAL_FAILURE;
}

WASM_EXPORT uint32_t ping_is_fatal_status(uint32_t error_code) {
    switch (error_code) {
    case PING_IP_NO_RESOURCES:
    case PING_IP_BAD_OPTION:
    case PING_IP_HW_ERROR:
    case PING_IP_BAD_REQ:
    case PING_IP_BAD_ROUTE:
    case PING_IP_OPTION_TOO_BIG:
    case PING_IP_BAD_DESTINATION:
    case PING_IP_GENERAL_FAILURE:
        return 1u;
    default:
        return 0u;
    }
}

/* TTL classification helper */
WASM_EXPORT uint32_t ping_classify_ttl(uint32_t ttl) {
    if (ttl == 0u || ttl > 255u) {
        return PING_TTL_INVALID;
    }
    if (ttl <= 64u) {
        return PING_TTL_CLASS_UNIX;
    }
    if (ttl <= 128u) {
        return PING_TTL_CLASS_WINDOWS;
    }
    return PING_TTL_CLASS_HIGH;
}

/* RTT & packet-loss stats accumulator mirroring print_statistics() in ping.c */
WASM_EXPORT void ping_stats_reset(void) {
    g_num_send = 0u;
    g_num_recv = 0u;
    g_time_min = 0xffffffffu;
    g_time_max = 0u;
    g_time_total = 0u;
}

WASM_EXPORT void ping_stats_record_send(void) {
    g_num_send++;
}

WASM_EXPORT void ping_stats_record_reply(uint32_t status, uint32_t rtt_ms) {
    g_num_recv++;
    if (status == PING_IP_SUCCESS) {
        if (rtt_ms != 0u) {
            g_time_total += rtt_ms;
            if (rtt_ms < g_time_min) {
                g_time_min = rtt_ms;
            }
            if (rtt_ms > g_time_max) {
                g_time_max = rtt_ms;
            }
        } else {
            g_time_min = 0u;
        }
    }
}

WASM_EXPORT uint32_t ping_stats_get_sent(void) {
    return g_num_send;
}

WASM_EXPORT uint32_t ping_stats_get_recv(void) {
    return g_num_recv;
}

WASM_EXPORT uint32_t ping_stats_get_lost(void) {
    if (g_num_send >= g_num_recv) {
        return g_num_send - g_num_recv;
    }
    return 0u;
}

WASM_EXPORT uint32_t ping_stats_get_loss_pct(void) {
    uint32_t lost;
    if (g_num_send == 0u) {
        return 0u;
    }
    lost = ping_stats_get_lost();
    /* Exact formula from ping.c: (100 * (num_send - num_recv)) / num_send */
    if (lost <= 0xffffffffu / 100u) {
        return (100u * lost) / g_num_send;
    }
    return lost / (g_num_send / 100u);
}

WASM_EXPORT uint32_t ping_stats_get_min_rtt(void) {
    if (g_time_min == 0xffffffffu) {
        return 0u;
    }
    return g_time_min;
}

WASM_EXPORT uint32_t ping_stats_get_max_rtt(void) {
    return g_time_max;
}

WASM_EXPORT uint32_t ping_stats_get_total_rtt(void) {
    return g_time_total;
}

WASM_EXPORT uint32_t ping_stats_get_avg_rtt(void) {
    if (g_num_recv == 0u) {
        return 0u;
    }
    return g_time_total / g_num_recv;
}

/* Exit code rule from ping.c main(): exit(0 == num_recv) */
WASM_EXPORT uint32_t ping_stats_get_exit_code(void) {
    return (g_num_recv == 0u) ? 1u : 0u;
}

/* Ping option state mirroring main() in ping.c */
WASM_EXPORT void ping_options_reset(void) {
    g_opt_count = PING_DEFAULT_COUNT;
    g_opt_send_size = PING_DEFAULT_SEND_SIZE;
    g_opt_ttl = PING_DEFAULT_TTL;
    g_opt_tos = PING_DEFAULT_TOS;
    g_opt_timeout = PING_DEFAULT_TIMEOUT;
    g_opt_flags = 0u;
    g_opt_family = PING_AF_UNSPEC;
    g_opt_dnsreq = 0u;
    g_opt_length = 0u;
    g_opt_index = 0u;
    g_sr_index = -1;
    g_source_routing = 0u;
    g_opt_last_error = 0u;
    ping_zero_bytes(g_send_options, PING_MAX_OPT_SIZE);
}

/* SetFamily() from net/tcpip/commands/ping/ping.c */
WASM_EXPORT uint32_t ping_set_family(uint32_t value) {
    if (g_opt_family != PING_AF_UNSPEC && g_opt_family != value) {
        g_opt_last_error = PING_MSG_BAD_OPTION;
        return 0u;
    }
    g_opt_family = value;
    return 1u;
}

WASM_EXPORT uint32_t ping_opt_add_rr(uint32_t hop_count) {
    uint32_t len;
    if (!ping_set_family(PING_AF_INET)) {
        return 0u;
    }
    if (hop_count < 1u || hop_count > 9u) {
        g_opt_last_error = PING_MSG_BAD_VALUE;
        return 0u;
    }
    if (g_opt_index + 3u > PING_MAX_OPT_SIZE) {
        g_opt_last_error = PING_MSG_TOO_MANY_OPTIONS;
        return 0u;
    }
    len = (hop_count * 4u) + 3u;
    if (len + g_opt_index > PING_MAX_OPT_SIZE) {
        g_opt_last_error = PING_MSG_TOO_MANY_OPTIONS;
        return 0u;
    }
    g_send_options[g_opt_index] = (uint8_t)PING_IP_OPT_RR;
    g_send_options[g_opt_index + 1u] = (uint8_t)len;
    g_send_options[g_opt_index + 2u] = 4u;
    g_opt_length += len;
    g_opt_index += len;
    return 1u;
}

WASM_EXPORT uint32_t ping_opt_add_ts(uint32_t hop_count) {
    uint32_t len;
    if (!ping_set_family(PING_AF_INET)) {
        return 0u;
    }
    if (hop_count < 1u || hop_count > 4u) {
        g_opt_last_error = PING_MSG_BAD_VALUE;
        return 0u;
    }
    if (g_opt_index + 4u > PING_MAX_OPT_SIZE) {
        g_opt_last_error = PING_MSG_TOO_MANY_OPTIONS;
        return 0u;
    }
    len = (hop_count * 8u) + 4u;
    if (len + g_opt_index > PING_MAX_OPT_SIZE) {
        g_opt_last_error = PING_MSG_TOO_MANY_OPTIONS;
        return 0u;
    }
    g_send_options[g_opt_index] = (uint8_t)PING_IP_OPT_TS;
    g_send_options[g_opt_index + 1u] = (uint8_t)len;
    g_send_options[g_opt_index + 2u] = 5u;
    g_send_options[g_opt_index + 3u] = 1u;
    g_opt_length += len;
    g_opt_index += len;
    return 1u;
}

WASM_EXPORT uint32_t ping_opt_start_sr(uint32_t strict) {
    if (!ping_set_family(PING_AF_INET)) {
        return 0u;
    }
    if (g_source_routing != 0u) {
        g_opt_last_error = PING_MSG_BAD_OPTION_COMBO;
        return 0u;
    }
    if (g_opt_index + 3u > PING_MAX_OPT_SIZE) {
        g_opt_last_error = PING_MSG_TOO_MANY_OPTIONS;
        return 0u;
    }
    g_send_options[g_opt_index] = (uint8_t)(strict ? PING_IP_OPT_SSRR : PING_IP_OPT_LSRR);
    g_send_options[g_opt_index + 1u] = 3u;
    g_send_options[g_opt_index + 2u] = 4u;
    g_opt_length += 3u;
    g_source_routing = 1u;
    return 1u;
}

WASM_EXPORT uint32_t ping_opt_add_sr_hop(uint32_t ipv4_net_order) {
    uint32_t j;
    if (g_source_routing == 0u) {
        g_opt_last_error = PING_MSG_BAD_ROUTE;
        return 0u;
    }
    if (ipv4_net_order == 0u) {
        g_opt_last_error = PING_MSG_BAD_ROUTE;
        return 0u;
    }
    if (g_opt_index + 3u > (PING_MAX_OPT_SIZE - 4u)) {
        g_opt_last_error = PING_MSG_TOO_MANY_OPTIONS;
        return 0u;
    }
    j = (uint32_t)g_send_options[g_opt_index + 1u];
    if (g_opt_index + j + 4u > (PING_MAX_OPT_SIZE - 4u)) {
        g_opt_last_error = PING_MSG_TOO_MANY_OPTIONS;
        return 0u;
    }
    ping_write_le32_unaligned(&g_send_options[g_opt_index + j], ipv4_net_order);
    g_send_options[g_opt_index + 1u] = (uint8_t)(j + 4u);
    g_opt_length += 4u;
    return 1u;
}

WASM_EXPORT uint32_t ping_opt_finish_sr(uint32_t dest_ipv4_net_order) {
    uint32_t j;
    if (g_source_routing == 0u) {
        g_opt_last_error = PING_MSG_BAD_ROUTE;
        return 0u;
    }
    j = (uint32_t)g_send_options[g_opt_index + 1u];
    if (g_opt_index + j + 4u > PING_MAX_OPT_SIZE) {
        g_opt_last_error = PING_MSG_TOO_MANY_OPTIONS;
        return 0u;
    }
    g_sr_index = (int)(g_opt_index + j);
    ping_write_le32_unaligned(&g_send_options[g_sr_index], dest_ipv4_net_order);
    g_send_options[g_opt_index + 1u] = (uint8_t)(j + 4u);
    g_opt_index += (j + 4u);
    g_opt_length += 4u;
    return 1u;
}

WASM_EXPORT uint32_t ping_set_option_flag(uint32_t flag_char, uint32_t has_value, uint32_t value) {
    g_opt_last_error = 0u;
    switch (flag_char) {
    case 'l':
        if (!has_value) {
            g_opt_last_error = PING_MSG_MISSING_VALUE;
            return 0u;
        }
        if (value > PING_MAX_SEND_SIZE) {
            g_opt_last_error = PING_MSG_BAD_VALUE;
            return 0u;
        }
        g_opt_send_size = value;
        return 1u;

    case 't':
        g_opt_count = PING_COUNT_INFINITE;
        return 1u;

    case 'n':
        if (!has_value) {
            g_opt_last_error = PING_MSG_MISSING_VALUE;
            return 0u;
        }
        if (value < 1u) {
            g_opt_last_error = PING_MSG_BAD_VALUE;
            return 0u;
        }
        g_opt_count = value;
        return 1u;

    case 'f':
        if (!ping_set_family(PING_AF_INET)) {
            return 0u;
        }
        g_opt_flags = PING_IP_FLAG_DF;
        return 1u;

    case 'i':
        if (!has_value) {
            g_opt_last_error = PING_MSG_MISSING_VALUE;
            return 0u;
        }
        if (value < 1u || value > 0xffu) {
            g_opt_last_error = PING_MSG_BAD_VALUE;
            return 0u;
        }
        g_opt_ttl = value;
        return 1u;

    case 'v':
        if (!ping_set_family(PING_AF_INET)) {
            return 0u;
        }
        if (!has_value) {
            g_opt_last_error = PING_MSG_MISSING_VALUE;
            return 0u;
        }
        if (value > 0xffu) {
            g_opt_last_error = PING_MSG_BAD_VALUE;
            return 0u;
        }
        g_opt_tos = value;
        return 1u;

    case 'w':
        if (!has_value) {
            g_opt_last_error = PING_MSG_MISSING_VALUE;
            return 0u;
        }
        g_opt_timeout = value;
        return 1u;

    case 'a':
        g_opt_dnsreq = 1u;
        return 1u;

    case 'r':
        if (!has_value) {
            g_opt_last_error = PING_MSG_MISSING_VALUE;
            return 0u;
        }
        return ping_opt_add_rr(value);

    case 's':
        if (!has_value) {
            g_opt_last_error = PING_MSG_MISSING_VALUE;
            return 0u;
        }
        return ping_opt_add_ts(value);

    case 'R':
        if (!ping_set_family(PING_AF_INET6)) {
            return 0u;
        }
        g_opt_flags |= PING_ICMPV6_FLAG_REVERSE;
        return 1u;

    case '4':
        return ping_set_family(PING_AF_INET);

    case '6':
        return ping_set_family(PING_AF_INET6);

    default:
        g_opt_last_error = PING_MSG_BAD_OPTION;
        return 0u;
    }
}

WASM_EXPORT uint32_t ping_options_get_count(void) { return g_opt_count; }
WASM_EXPORT uint32_t ping_options_get_send_size(void) { return g_opt_send_size; }
WASM_EXPORT uint32_t ping_options_get_ttl(void) { return g_opt_ttl; }
WASM_EXPORT uint32_t ping_options_get_tos(void) { return g_opt_tos; }
WASM_EXPORT uint32_t ping_options_get_timeout(void) { return g_opt_timeout; }
WASM_EXPORT uint32_t ping_options_get_flags(void) { return g_opt_flags; }
WASM_EXPORT uint32_t ping_options_get_family(void) { return g_opt_family; }
WASM_EXPORT uint32_t ping_options_get_dnsreq(void) { return g_opt_dnsreq; }
WASM_EXPORT uint32_t ping_options_get_opt_len(void) { return g_opt_length; }
WASM_EXPORT uint32_t ping_options_get_last_error(void) { return g_opt_last_error; }

/* str2ip() from net/tcpip/commands/ping/ping.c, returning network-order IPv4 */
WASM_EXPORT uint32_t ping_str2ip(uint32_t str_ptr, uint32_t max_len) {
    const uint8_t *s = (const uint8_t *)(unsigned long)str_ptr;
    uint32_t pos = 0u;
    uint32_t curaddr = 0u;
    uint32_t i;

    for (i = 0u; i < 4u; i++) {
        uint32_t temp = 0u;
        uint32_t digits = 0u;

        while (pos < max_len && s[pos] >= '0' && s[pos] <= '9') {
            temp = (temp * 10u) + (uint32_t)(s[pos] - '0');
            if (temp > 255u) {
                return 0u;
            }
            pos++;
            digits++;
        }
        if (digits == 0u) {
            return 0u;
        }
        if (i != 3u) {
            if (pos >= max_len || s[pos] != '.') {
                return 0u;
            }
            pos++;
        } else {
            if (pos < max_len && s[pos] != 0u && s[pos] != ' ') {
                return 0u;
            }
        }
        curaddr = (curaddr << 8) + temp;
    }

    /* Convert host-order curaddr to network byte order (net_long) */
    return ((curaddr & 0x000000ffu) << 24) |
           ((curaddr & 0x0000ff00u) << 8) |
           ((curaddr & 0x00ff0000u) >> 8) |
           ((curaddr & 0xff000000u) >> 24);
}

/* ProcessOptions() from net/tcpip/commands/ping/ping.c */
WASM_EXPORT uint32_t ping_process_options(uint32_t opt_ptr, uint32_t opt_len) {
    const uint8_t *option_ptr = (const uint8_t *)(unsigned long)opt_ptr;
    const uint8_t *end_ptr = option_ptr + opt_len;
    uint32_t done = 0u;

    g_parsed_opt_count = 0u;
    g_parsed_opt_error = 0u;

    while ((option_ptr < end_ptr) && !done) {
        uint8_t opt_type = *option_ptr;
        switch (opt_type) {
        case PING_IP_OPT_EOL:
            done = 1u;
            break;

        case PING_IP_OPT_NOP:
            option_ptr++;
            break;

        case PING_IP_OPT_SECURITY:
            if ((uint32_t)(end_ptr - option_ptr) < 11u) {
                done = 1u;
            } else {
                option_ptr += 11u;
            }
            break;

        case PING_IP_OPT_SID:
            if ((uint32_t)(end_ptr - option_ptr) < 4u) {
                done = 1u;
            } else {
                option_ptr += 4u;
            }
            break;

        case PING_IP_OPT_RR:
        case PING_IP_OPT_LSRR:
        case PING_IP_OPT_SSRR: {
            uint32_t option_length;
            uint32_t entry_end_ptr;
            uint32_t entry_ptr;

            if ((uint32_t)(end_ptr - option_ptr) < 3u) {
                g_parsed_opt_error = PING_MSG_INVALID_RR_OPTION;
                done = 1u;
                break;
            }
            option_length = (uint32_t)option_ptr[1];
            if ((option_length > (uint32_t)(end_ptr - option_ptr)) || (option_length < 3u)) {
                g_parsed_opt_error = PING_MSG_INVALID_RR_OPTION;
                done = 1u;
                break;
            }
            entry_end_ptr = (uint32_t)option_ptr[2];
            if (entry_end_ptr < 4u) {
                g_parsed_opt_error = PING_MSG_INVALID_RR_OPTION;
                option_ptr += option_length;
                break;
            }
            if (entry_end_ptr > (option_length + 1u)) {
                entry_end_ptr = option_length + 1u;
            }
            entry_ptr = 4u;
            while ((entry_ptr + 3u) < entry_end_ptr) {
                if (g_parsed_opt_count < PING_MAX_PARSED_ENTRIES) {
                    g_parsed_entries[g_parsed_opt_count].type = (uint32_t)opt_type;
                    g_parsed_entries[g_parsed_opt_count].addr =
                        ping_read_le32_unaligned(option_ptr + entry_ptr - 1u);
                    g_parsed_entries[g_parsed_opt_count].timestamp = 0u;
                    g_parsed_opt_count++;
                }
                entry_ptr += 4u;
            }
            option_ptr += option_length;
            break;
        }

        case PING_IP_OPT_TS: {
            uint32_t option_length;
            uint32_t entry_end_ptr;
            uint32_t address_mode;
            uint32_t entry_ptr;

            if ((uint32_t)(end_ptr - option_ptr) < 4u) {
                g_parsed_opt_error = PING_MSG_INVALID_TS_OPTION;
                done = 1u;
                break;
            }
            option_length = (uint32_t)option_ptr[1];
            entry_end_ptr = (uint32_t)option_ptr[2];
            if ((option_length > (uint32_t)(end_ptr - option_ptr)) || (option_length < 4u)) {
                g_parsed_opt_error = PING_MSG_INVALID_TS_OPTION;
                done = 1u;
                break;
            }
            if (entry_end_ptr < 5u) {
                g_parsed_opt_error = PING_MSG_INVALID_TS_OPTION;
                option_ptr += option_length;
                break;
            }
            address_mode = (uint32_t)(option_ptr[3] & 1u);
            if (entry_end_ptr > (option_length + 1u)) {
                entry_end_ptr = option_length + 1u;
            }
            entry_ptr = 5u;
            while ((entry_ptr + 3u) < entry_end_ptr) {
                uint32_t addr = 0u;
                uint32_t ts;
                if (address_mode) {
                    if ((entry_ptr + 8u) > entry_end_ptr) {
                        break;
                    }
                    addr = ping_read_le32_unaligned(option_ptr + entry_ptr - 1u);
                    entry_ptr += 4u;
                }
                ts = ping_read_be32(option_ptr + entry_ptr - 1u);
                if (g_parsed_opt_count < PING_MAX_PARSED_ENTRIES) {
                    g_parsed_entries[g_parsed_opt_count].type = (uint32_t)PING_IP_OPT_TS;
                    g_parsed_entries[g_parsed_opt_count].addr = addr;
                    g_parsed_entries[g_parsed_opt_count].timestamp = ts;
                    g_parsed_opt_count++;
                }
                entry_ptr += 4u;
            }
            option_ptr += option_length;
            break;
        }

        default:
            if ((uint32_t)(end_ptr - option_ptr) < 2u) {
                done = 1u;
                break;
            }
            if (option_ptr[1] == 0u) {
                done = 1u;
                break;
            }
            option_ptr += option_ptr[1];
            break;
        }
    }

    return g_parsed_opt_count;
}

WASM_EXPORT uint32_t ping_get_parsed_opt_count(void) {
    return g_parsed_opt_count;
}

WASM_EXPORT uint32_t ping_get_parsed_opt_error(void) {
    return g_parsed_opt_error;
}

WASM_EXPORT uint32_t ping_get_parsed_opt_type(uint32_t idx) {
    if (idx >= g_parsed_opt_count) {
        return 0u;
    }
    return g_parsed_entries[idx].type;
}

WASM_EXPORT uint32_t ping_get_parsed_opt_addr(uint32_t idx) {
    if (idx >= g_parsed_opt_count) {
        return 0u;
    }
    return g_parsed_entries[idx].addr;
}

WASM_EXPORT uint32_t ping_get_parsed_opt_ts(uint32_t idx) {
    if (idx >= g_parsed_opt_count) {
        return 0u;
    }
    return g_parsed_entries[idx].timestamp;
}
