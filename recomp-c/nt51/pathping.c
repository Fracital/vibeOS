/*
 * Standalone freestanding C->WASM port of NT 5.1 TCP/IP pathping.exe
 * hop statistics, option parsing, IP error table, and RSVP/QoS helpers.
 *
 * Source references (Windows XP SP1):
 *   net/tcpip/commands/pathping/pathping.h
 *   net/tcpip/commands/pathping/pathping.c
 *   net/tcpip/commands/pathping/pathqos.h
 *   net/tcpip/commands/pathping/pathqos.c
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* pathping.h constants */
#define MAX_HOPS              255u
#define DEFAULT_NUM_QUERIES   100u
#define DEFAULT_MAX_RETRIES   3u
#define DEFAULT_MAXIMUM_HOPS  30u
#define DEFAULT_TOS           0u
#define DEFAULT_FLAGS         0u
#define DEFAULT_SEND_SIZE     64u
#define DEFAULT_TIMEOUT       4000u
#define MIN_INTERVAL          250u
#define MAX_PENDING_REQUESTS  100u
#define DEFAULT_RCV_BUF_SIZE  0x2000u

/* pathping.c / winsock2 address families */
#define AF_UNSPEC  0u
#define AF_INET    2u
#define AF_INET6   23u

/* pathping.c option bitmask flags */
#define PP_OPT_NO_REVERSE  (1u << 0)  /* -n */
#define PP_OPT_MAX_HOPS    (1u << 1)  /* -h */
#define PP_OPT_LSRR        (1u << 2)  /* -g */
#define PP_OPT_INTERVAL    (1u << 3)  /* -p */
#define PP_OPT_NUM_QUERIES (1u << 4)  /* -q */
#define PP_OPT_TIMEOUT     (1u << 5)  /* -w */
#define PP_OPT_8021P       (1u << 6)  /* -T */
#define PP_OPT_RSVP        (1u << 7)  /* -R */
#define PP_OPT_RSVP_DIAG   (1u << 8)  /* -P */
#define PP_OPT_IPV4        (1u << 9)  /* -4 */
#define PP_OPT_IPV6        (1u << 10) /* -6 */
#define PP_OPT_SRC_ADDR    (1u << 11) /* -i */

/* ipexport.h IP_STATUS values used in pathping.c ErrorTable[] */
#define IP_SUCCESS                0u
#define IP_STATUS_BASE            11000u
#define IP_BUF_TOO_SMALL          11001u
#define IP_DEST_NET_UNREACHABLE   11002u
#define IP_DEST_HOST_UNREACHABLE  11003u
#define IP_DEST_PROT_UNREACHABLE  11004u
#define IP_DEST_PORT_UNREACHABLE  11005u
#define IP_NO_RESOURCES           11006u
#define IP_BAD_OPTION             11007u
#define IP_HW_ERROR               11008u
#define IP_PACKET_TOO_BIG         11009u
#define IP_REQ_TIMED_OUT          11010u
#define IP_BAD_REQ                11011u
#define IP_BAD_ROUTE              11012u
#define IP_TTL_EXPIRED_TRANSIT    11013u
#define IP_TTL_EXPIRED_REASSEM    11014u
#define IP_PARAM_PROBLEM          11015u
#define IP_SOURCE_QUENCH          11016u
#define IP_OPTION_TOO_BIG         11017u
#define IP_BAD_DESTINATION        11018u
#define IP_NEGOTIATING_IPSEC      11032u
#define IP_GENERAL_FAILURE        11050u

/* pathqos.h RSVP message types */
#define RSVP_PATH         1u
#define RSVP_RESV         2u
#define RSVP_PATH_ERR     3u
#define RSVP_RESV_ERR     4u
#define RSVP_PATH_TEAR    5u
#define RSVP_RESV_TEAR    6u
#define RSVP_CONFIRM      7u
#define RSVP_REPORT       8u
#define RSVP_MAX_MSGTYPE  8u

/* pathqos.h RSVP object classes (Class-Num) */
#define CLASS_NULL             0u
#define CLASS_SESSION          1u
#define CLASS_SESSION_GROUP    2u
#define CLASS_RSVP_HOP         3u
#define CLASS_INTEGRITY        4u
#define CLASS_TIME_VALUES      5u
#define CLASS_ERROR_SPEC       6u
#define CLASS_SCOPE            7u
#define CLASS_STYLE            8u
#define CLASS_FLOWSPEC         9u
#define CLASS_IS_FLOWSPEC      9u
#define CLASS_FILTER_SPEC      10u
#define CLASS_SENDER_TEMPLATE  11u
#define CLASS_SENDER_TSPEC     12u
#define CLASS_ADSPEC           13u
#define CLASS_POLICY_DATA      14u
#define CLASS_CONFIRM          15u
#define CLASS_MAX              15u

/* pathqos.h / pathqos.c constants */
#define ICMP_MIN                   8u
#define ICMP_MSG                   1u
#define RSVP_MSG                   2u
#define IPPROTO_RSVP               46u
#define PATHPING_QOS_TRAFFIC_CLASS 7u
#define PATHPING_QOS_DS_CLASS      0x28u
#define RSVPPATH_STARTPORT         5555u

/* Classification return codes for decode_msg() port */
#define PP_QOS_ICMP_UNKNOWN        0u
#define PP_QOS_SUCCESS             1u
#define PP_QOS_ICMP_TIME_EXCEEDED  2u
#define PP_QOS_NON_RSVP_AWARE      3u
#define PP_QOS_ICMP_DEST_UNREACH   4u
#define PP_QOS_RSVP_AWARE          5u
#define PP_QOS_RSVP_BOGUS_RESV_ERR 6u
#define PP_QOS_RSVP_IGNORED        7u
#define PP_QOS_BUF_TOO_SMALL       8u

/* Classification return codes for QoSCheck8021P() status handling */
#define PP_8021P_SUCCESS   0u
#define PP_8021P_FAILURE   1u
#define PP_8021P_TX_ERROR  2u
#define PP_8021P_FATAL     3u

/* IP status disposition codes matching pathping.c main() probe loop */
#define PP_PROBE_SUCCESS      0u
#define PP_PROBE_TTL_EXPIRED  1u
#define PP_PROBE_TIMED_OUT    2u
#define PP_PROBE_TX_ERROR     3u
#define PP_PROBE_FATAL        4u

#define PP_SCRATCH_SIZE  256u
#define PP_PROBE_SIZE    1024u

#define PP_MAX(x, y) (((x) > (y)) ? (x) : (y))

/* Freestanding byte loops to avoid compiler-emitted memset/memcpy imports. */
static void pp_zero(void *dst, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0u;
    }
}

static void pp_copy(void *dst, const void *src, uint32_t len) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static int pp_memeq(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

static uint16_t pp_read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void pp_write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void pp_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* HOP table model matching pathping.h HOP struct */
typedef struct {
    uint32_t family;        /* AF_UNSPEC, AF_INET, AF_INET6 */
    uint32_t ipv4_addr;     /* network byte order uint32 */
    uint32_t ipv6_addr[4];  /* 128-bit IPv6 address */
    uint32_t scope_id;      /* IPv6 sin6_scope_id */
    uint32_t ulNumRcvd;     /* number of packets received */
    uint32_t ulHopRcvd;     /* max ulNumRcvd of all hops >= h */
    uint32_t ulRTTtotal;    /* cumulative RTT in ms */
} PP_HOP;

/* ErrorTable[] from pathping.c */
typedef struct {
    uint32_t error_code;
    uint32_t nls_index;
} PP_ERROR_ENTRY;

static const PP_ERROR_ENTRY g_error_table[] = {
    { IP_BUF_TOO_SMALL,         0u  },
    { IP_DEST_NET_UNREACHABLE,  1u  },
    { IP_DEST_HOST_UNREACHABLE, 2u  },
    { IP_DEST_PROT_UNREACHABLE, 3u  },
    { IP_DEST_PORT_UNREACHABLE, 4u  },
    { IP_NO_RESOURCES,          5u  },
    { IP_BAD_OPTION,            6u  },
    { IP_HW_ERROR,              7u  },
    { IP_PACKET_TOO_BIG,        8u  },
    { IP_REQ_TIMED_OUT,         9u  },
    { IP_BAD_REQ,               10u },
    { IP_BAD_ROUTE,             11u },
    { IP_TTL_EXPIRED_TRANSIT,   12u },
    { IP_TTL_EXPIRED_REASSEM,   13u },
    { IP_PARAM_PROBLEM,         14u },
    { IP_SOURCE_QUENCH,         15u },
    { IP_OPTION_TOO_BIG,        16u },
    { IP_BAD_DESTINATION,       17u },
    { IP_NEGOTIATING_IPSEC,     18u },
    { IP_GENERAL_FAILURE,       19u }
};

#define PP_ERROR_TABLE_LEN 20u

/* Verbatim RSVP/QoS packet templates from pathqos.c */
static const uint8_t g_router_alert_init[4] = { 148u, 4u, 0u, 0u };

static const uint8_t g_rsvp_path_tear_init[80] = {
    0x10, 0x05, 0xB6, 0x38, 0x80, 0x00, 0x00, 0x50,
    0x00, 0x0C, 0x01, 0x01, 0x0F, 0x19, 0x05, 0x71,
    0x11, 0x01, 0x15, 0xB3, 0x00, 0x0C, 0x03, 0x01,
    0x0F, 0x19, 0x08, 0x7F, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x0C, 0x0B, 0x01, 0x0F, 0x19, 0x08, 0x7F,
    0x00, 0x00, 0x15, 0xB3, 0x00, 0x24, 0x0C, 0x02,
    0x00, 0x00, 0x00, 0x07, 0x01, 0x00, 0x00, 0x06,
    0x7F, 0x00, 0x00, 0x05, 0x42, 0x82, 0x63, 0xAB,
    0x44, 0xBF, 0x00, 0x00, 0x43, 0x02, 0x63, 0xAB,
    0x00, 0x00, 0x05, 0xF8, 0x00, 0x00, 0x06, 0x5C
};

static const uint8_t g_rsvp_path_init[136] = {
    0x10, 0x01, 0x14, 0x04, 0x80, 0x00, 0x00, 0x88,
    0x00, 0x0C, 0x01, 0x01, 0x0F, 0x19, 0x08, 0x01,
    0x11, 0x01, 0x15, 0xB3, 0x00, 0x0C, 0x03, 0x01,
    0x0F, 0x19, 0x08, 0x7F, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x08, 0x05, 0x01, 0x00, 0x00, 0x75, 0x30,
    0x00, 0x0C, 0x0B, 0x01, 0x0F, 0x19, 0x08, 0x7F,
    0x00, 0x00, 0x15, 0xB3, 0x00, 0x24, 0x0C, 0x02,
    0x00, 0x00, 0x00, 0x07, 0x01, 0x00, 0x00, 0x06,
    0x7F, 0x00, 0x00, 0x05, 0x42, 0x82, 0x63, 0xAB,
    0x44, 0xBF, 0x00, 0x00, 0x43, 0x02, 0x63, 0xAB,
    0x00, 0x00, 0x05, 0xF8, 0x00, 0x00, 0x06, 0x5C,
    0x00, 0x30, 0x0D, 0x02, 0x00, 0x00, 0x00, 0x0A,
    0x01, 0x00, 0x00, 0x08, 0x04, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x01,
    0x48, 0x74, 0x24, 0x00, 0x08, 0x00, 0x00, 0x01,
    0xFF, 0xFF, 0xFF, 0xFF, 0x0A, 0x00, 0x00, 0x01,
    0x00, 0x00, 0x05, 0xDC, 0x05, 0x00, 0x00, 0x00
};

static const uint8_t g_rsvp_resv_init[96] = {
    /* common_header */
    0x10, 0x02, 0x4D, 0xF8, 0xFF, 0x00, 0x00, 0x60,
    /* session */
    0x00, 0x0C, 0x01, 0x01, 0xAC, 0x1F, 0x7A, 0x15,
    0x11, 0x00, 0x15, 0xB3,
    /* rsvp_hop */
    0x00, 0x0C, 0x03, 0x01, 0xC0, 0xA8, 0x1F, 0xE5,
    0x00, 0x00, 0x00, 0x00,
    /* time_values */
    0x00, 0x08, 0x05, 0x01, 0x00, 0x00, 0x75, 0x30,
    /* style */
    0x00, 0x08, 0x08, 0x01, 0x00, 0x00, 0x00, 0x0A,
    /* flowspec */
    0x00, 0x24, 0x09, 0x02, 0x00, 0x00, 0x00, 0x07,
    0x05, 0x00, 0x00, 0x06, 0x7F, 0x00, 0x00, 0x05,
    0x42, 0x82, 0x00, 0x00, 0x44, 0xBF, 0x00, 0x00,
    0x43, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0xFF, 0xFF,
    /* filterspec */
    0x00, 0x0C, 0x0A, 0x01, 0xAC, 0x1F, 0x47, 0x90,
    0x00, 0x00, 0x15, 0xB3
};

/* Static state buffers (keep off 64 KiB wasm stack). */
static PP_HOP   g_hops[MAX_HOPS + 1u];
static uint8_t  g_scratch[PP_SCRATCH_SIZE];
static uint32_t g_scratch_len = 0u;
static uint8_t  g_probe_buf[PP_PROBE_SIZE];
static uint8_t  g_rsvp_path_tear_buf[80];
static uint8_t  g_rsvp_path_buf[136];
static uint8_t  g_rsvp_resv_buf[96];
static uint8_t  g_router_alert_buf[4];

static uint32_t g_ulTimeout        = DEFAULT_TIMEOUT;
static uint32_t g_ulInterval       = MIN_INTERVAL;
static uint32_t g_ulNumQueries     = DEFAULT_NUM_QUERIES;
static uint32_t g_ulMaximumHops    = DEFAULT_MAXIMUM_HOPS;
static uint32_t g_bDoReverseLookup = 1u;
static uint32_t g_bDo8021P         = 0u;
static uint32_t g_bDoRSVP          = 0u;
static uint32_t g_bDoRSVPDiag      = 0u;
static uint32_t g_dwFamily         = AF_UNSPEC;
static uint32_t g_ulOptFlags       = 0u;
static uint32_t g_ulHopCount       = 0u;
static uint32_t g_ulSendsDone      = 0u;

static void pp_scratch_reset(void) {
    g_scratch_len = 0u;
    g_scratch[0] = 0u;
}

static void pp_scratch_putc(uint8_t c) {
    if (g_scratch_len + 1u < PP_SCRATCH_SIZE) {
        g_scratch[g_scratch_len++] = c;
        g_scratch[g_scratch_len] = 0u;
    }
}

static void pp_scratch_puts(const char *s) {
    while (*s) {
        pp_scratch_putc((uint8_t)*s++);
    }
}

static void pp_scratch_put_u32_width(uint32_t v, uint32_t width) {
    uint8_t digits[12];
    uint32_t n = 0u;
    uint32_t i;

    if (v == 0u) {
        digits[n++] = '0';
    } else {
        while (v > 0u) {
            digits[n++] = (uint8_t)('0' + (v % 10u));
            v /= 10u;
        }
    }
    for (i = n; i < width; i++) {
        pp_scratch_putc(' ');
    }
    while (n > 0u) {
        pp_scratch_putc(digits[--n]);
    }
}

static void pp_scratch_put_i32_width(int32_t v, uint32_t width) {
    uint32_t mag;
    uint8_t digits[12];
    uint32_t n = 0u;
    uint32_t i;

    if (v < 0) {
        mag = (uint32_t)(-(v + 1)) + 1u;
    } else {
        mag = (uint32_t)v;
    }
    if (mag == 0u) {
        digits[n++] = '0';
    } else {
        while (mag > 0u) {
            digits[n++] = (uint8_t)('0' + (mag % 10u));
            mag /= 10u;
        }
    }
    if (v < 0) {
        digits[n++] = '-';
    }
    for (i = n; i < width; i++) {
        pp_scratch_putc(' ');
    }
    while (n > 0u) {
        pp_scratch_putc(digits[--n]);
    }
}

static void pp_scratch_put_ipv4(uint32_t ipv4_net) {
    /* ipv4_net holds octets in network order as a little-endian uint32 */
    pp_scratch_put_u32_width(ipv4_net & 0xFFu, 0u);
    pp_scratch_putc('.');
    pp_scratch_put_u32_width((ipv4_net >> 8) & 0xFFu, 0u);
    pp_scratch_putc('.');
    pp_scratch_put_u32_width((ipv4_net >> 16) & 0xFFu, 0u);
    pp_scratch_putc('.');
    pp_scratch_put_u32_width((ipv4_net >> 24) & 0xFFu, 0u);
}

/* RFC 1071 checksum from pathqos.c in_cksum() */
static uint16_t pp_in_cksum_impl(const uint8_t *bp, uint32_t n) {
    uint32_t sum = 0u;
    uint32_t i = 0u;

    while (n > 1u) {
        uint16_t w = (uint16_t)((uint16_t)bp[i] | ((uint16_t)bp[i + 1u] << 8));
        sum += (uint32_t)w;
        i += 2u;
        n -= 2u;
    }

    if (n > 0u) {
        sum += (uint32_t)bp[i];
    }

    sum = (sum & 0xFFFFu) + (sum >> 16);
    sum = ~(sum + (sum >> 16)) & 0xFFFFu;
    if (sum == 0xFFFFu) {
        sum = 0u;
    }

    return (uint16_t)sum;
}

static void pp_store_cksum(uint8_t *buf, uint32_t len, uint16_t cksum) {
    /* Store little-endian uint16 matching in_cksum() host byte sum order */
    buf[2] = (uint8_t)(cksum & 0xFFu);
    buf[3] = (uint8_t)((cksum >> 8) & 0xFFu);
    (void)len;
}

WASM_EXPORT void pp_reset(void) {
    pp_zero(g_hops, (uint32_t)sizeof(g_hops));
    pp_zero(g_scratch, PP_SCRATCH_SIZE);
    pp_zero(g_probe_buf, PP_PROBE_SIZE);
    pp_copy(g_rsvp_path_tear_buf, g_rsvp_path_tear_init, 80u);
    pp_copy(g_rsvp_path_buf, g_rsvp_path_init, 136u);
    pp_copy(g_rsvp_resv_buf, g_rsvp_resv_init, 96u);
    pp_copy(g_router_alert_buf, g_router_alert_init, 4u);

    g_scratch_len      = 0u;
    g_ulTimeout        = DEFAULT_TIMEOUT;
    g_ulInterval       = MIN_INTERVAL;
    g_ulNumQueries     = DEFAULT_NUM_QUERIES;
    g_ulMaximumHops    = DEFAULT_MAXIMUM_HOPS;
    g_bDoReverseLookup = 1u;
    g_bDo8021P         = 0u;
    g_bDoRSVP          = 0u;
    g_bDoRSVPDiag      = 0u;
    g_dwFamily         = AF_UNSPEC;
    g_ulOptFlags       = 0u;
    g_ulHopCount       = 0u;
    g_ulSendsDone      = 0u;
}

WASM_EXPORT uint32_t pp_get_default(uint32_t which) {
    switch (which) {
    case 0u:  return MAX_HOPS;
    case 1u:  return DEFAULT_NUM_QUERIES;
    case 2u:  return DEFAULT_MAX_RETRIES;
    case 3u:  return DEFAULT_MAXIMUM_HOPS;
    case 4u:  return DEFAULT_SEND_SIZE;
    case 5u:  return DEFAULT_TIMEOUT;
    case 6u:  return MIN_INTERVAL;
    case 7u:  return MAX_PENDING_REQUESTS;
    case 8u:  return DEFAULT_RCV_BUF_SIZE;
    case 9u:  return PATHPING_QOS_TRAFFIC_CLASS;
    case 10u: return PATHPING_QOS_DS_CLASS;
    case 11u: return RSVPPATH_STARTPORT;
    case 12u: return DEFAULT_TOS;
    case 13u: return DEFAULT_FLAGS;
    default:  return 0u;
    }
}

/* SetFamily() from pathping.c */
WASM_EXPORT uint32_t pp_set_family(uint32_t family) {
    if ((g_dwFamily != AF_UNSPEC) && (g_dwFamily != family)) {
        return 0u;
    }
    g_dwFamily = family;
    return 1u;
}

/* Command-line option switch handler matching pathping.c main() & param() */
WASM_EXPORT uint32_t pp_set_option(uint32_t opt_char, uint32_t value) {
    switch (opt_char) {
    case '4':
        if (!pp_set_family(AF_INET)) {
            return 0u;
        }
        g_ulOptFlags |= PP_OPT_IPV4;
        return 1u;

    case '6':
        if (!pp_set_family(AF_INET6)) {
            return 0u;
        }
        g_ulOptFlags |= PP_OPT_IPV6;
        return 1u;

    case 'g':
        if (!pp_set_family(AF_INET)) {
            return 0u;
        }
        g_ulOptFlags |= PP_OPT_LSRR;
        return 1u;

    case 'h':
        if (value < 1u || value > MAX_HOPS) {
            return 0u;
        }
        g_ulMaximumHops = value;
        g_ulOptFlags |= PP_OPT_MAX_HOPS;
        return 1u;

    case 'i':
        g_ulOptFlags |= PP_OPT_SRC_ADDR;
        return 1u;

    case 'n':
        g_bDoReverseLookup = 0u;
        g_ulOptFlags |= PP_OPT_NO_REVERSE;
        return 1u;

    case 'p':
        if (value < 1u) {
            return 0u;
        }
        g_ulInterval = value;
        g_ulOptFlags |= PP_OPT_INTERVAL;
        return 1u;

    case 'q':
        if (value < 1u || value > 255u) {
            return 0u;
        }
        g_ulNumQueries = value;
        g_ulOptFlags |= PP_OPT_NUM_QUERIES;
        return 1u;

    case 'R':
        if (!pp_set_family(AF_INET)) {
            return 0u;
        }
        g_bDoRSVP = 1u;
        g_ulOptFlags |= PP_OPT_RSVP;
        return 1u;

    case 'P':
        if (!pp_set_family(AF_INET)) {
            return 0u;
        }
        g_bDoRSVPDiag = 1u;
        g_ulOptFlags |= PP_OPT_RSVP_DIAG;
        return 1u;

    case 'T':
        if (!pp_set_family(AF_INET)) {
            return 0u;
        }
        g_bDo8021P = 1u;
        g_ulOptFlags |= PP_OPT_8021P;
        return 1u;

    case 'w':
        if (value < 1u) {
            return 0u;
        }
        g_ulTimeout = value;
        g_ulOptFlags |= PP_OPT_TIMEOUT;
        return 1u;

    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t pp_get_option_flags(void) {
    return g_ulOptFlags;
}

WASM_EXPORT uint32_t pp_get_config(uint32_t which) {
    switch (which) {
    case 0u:  return g_ulTimeout;
    case 1u:  return g_ulInterval;
    case 2u:  return g_ulNumQueries;
    case 3u:  return g_ulMaximumHops;
    case 4u:  return g_dwFamily;
    case 5u:  return g_bDoReverseLookup;
    case 6u:  return g_bDo8021P;
    case 7u:  return g_bDoRSVP;
    case 8u:  return g_bDoRSVPDiag;
    case 9u:  return g_ulHopCount;
    case 10u: return g_ulSendsDone;
    default:  return 0u;
    }
}

WASM_EXPORT uint32_t pp_set_hop_addr4(uint32_t hop_idx, uint32_t ipv4_addr) {
    if (hop_idx > MAX_HOPS) {
        return 0u;
    }
    pp_zero(&g_hops[hop_idx], (uint32_t)sizeof(PP_HOP));
    g_hops[hop_idx].family = AF_INET;
    g_hops[hop_idx].ipv4_addr = ipv4_addr;
    if (hop_idx > g_ulHopCount) {
        g_ulHopCount = hop_idx;
    }
    return 1u;
}

WASM_EXPORT uint32_t pp_set_hop_addr6(uint32_t hop_idx,
                          uint32_t w0,
                          uint32_t w1,
                          uint32_t w2,
                          uint32_t w3,
                          uint32_t scope_id) {
    if (hop_idx > MAX_HOPS) {
        return 0u;
    }
    pp_zero(&g_hops[hop_idx], (uint32_t)sizeof(PP_HOP));
    g_hops[hop_idx].family = AF_INET6;
    g_hops[hop_idx].ipv6_addr[0] = w0;
    g_hops[hop_idx].ipv6_addr[1] = w1;
    g_hops[hop_idx].ipv6_addr[2] = w2;
    g_hops[hop_idx].ipv6_addr[3] = w3;
    g_hops[hop_idx].scope_id = scope_id;
    if (hop_idx > g_ulHopCount) {
        g_ulHopCount = hop_idx;
    }
    return 1u;
}

/* EchoDone() callback counters from pathping.c */
WASM_EXPORT uint32_t pp_record_reply(uint32_t hop_idx, uint32_t rtt_ms) {
    if (hop_idx == 0u || hop_idx > MAX_HOPS) {
        return 0u;
    }
    g_ulSendsDone++;
    g_hops[hop_idx].ulNumRcvd++;
    g_hops[hop_idx].ulRTTtotal += rtt_ms;
    return 1u;
}

WASM_EXPORT uint32_t pp_record_timeout(uint32_t hop_idx) {
    if (hop_idx == 0u || hop_idx > MAX_HOPS) {
        return 0u;
    }
    g_ulSendsDone++;
    return 1u;
}

/* ComputeStatistics() per-hop received propagation from pathping.c */
WASM_EXPORT uint32_t pp_compute_statistics(uint32_t hop_count) {
    uint32_t h;
    if (hop_count > MAX_HOPS) {
        return 0u;
    }
    g_ulHopCount = hop_count;
    if (hop_count > 0u) {
        g_hops[hop_count].ulHopRcvd = g_hops[hop_count].ulNumRcvd;
        for (h = hop_count - 1u; h > 0u; h--) {
            g_hops[h].ulHopRcvd = PP_MAX(g_hops[h].ulNumRcvd, g_hops[h + 1u].ulHopRcvd);
        }
    }
    g_hops[0].ulHopRcvd = g_ulNumQueries;
    return 1u;
}

WASM_EXPORT uint32_t pp_get_hop_rcvd(uint32_t hop_idx) {
    if (hop_idx > MAX_HOPS) {
        return 0u;
    }
    return g_hops[hop_idx].ulNumRcvd;
}

WASM_EXPORT uint32_t pp_get_hop_effective_rcvd(uint32_t hop_idx) {
    if (hop_idx > MAX_HOPS) {
        return 0u;
    }
    return g_hops[hop_idx].ulHopRcvd;
}

WASM_EXPORT uint32_t pp_get_hop_rtt_total(uint32_t hop_idx) {
    if (hop_idx > MAX_HOPS) {
        return 0u;
    }
    return g_hops[hop_idx].ulRTTtotal;
}

WASM_EXPORT uint32_t pp_get_hop_avg_rtt(uint32_t hop_idx) {
    if (hop_idx > MAX_HOPS || g_hops[hop_idx].ulNumRcvd == 0u) {
        return 0xFFFFFFFFu;
    }
    return g_hops[hop_idx].ulRTTtotal / g_hops[hop_idx].ulNumRcvd;
}

WASM_EXPORT uint32_t pp_get_hop_addr4(uint32_t hop_idx) {
    if (hop_idx > MAX_HOPS) {
        return 0u;
    }
    return g_hops[hop_idx].ipv4_addr;
}

WASM_EXPORT uint32_t pp_get_hop_family(uint32_t hop_idx) {
    if (hop_idx > MAX_HOPS) {
        return 0u;
    }
    return g_hops[hop_idx].family;
}

WASM_EXPORT uint32_t pp_get_hop_lost(uint32_t hop_idx) {
    int32_t sent, rcvd;
    if (hop_idx == 0u || hop_idx > MAX_HOPS) {
        return 0u;
    }
    sent = (int32_t)g_ulNumQueries;
    rcvd = (int32_t)g_hops[hop_idx].ulNumRcvd;
    return (uint32_t)(sent - rcvd);
}

WASM_EXPORT uint32_t pp_get_hop_loss_pct(uint32_t hop_idx) {
    int32_t sent, lost;
    if (hop_idx == 0u || hop_idx > MAX_HOPS || g_ulNumQueries == 0u) {
        return 0u;
    }
    sent = (int32_t)g_ulNumQueries;
    lost = sent - (int32_t)g_hops[hop_idx].ulNumRcvd;
    return (uint32_t)((100 * lost) / sent);
}

WASM_EXPORT uint32_t pp_get_link_lost(uint32_t hop_idx) {
    int32_t prev_rcvd, cur_rcvd;
    if (hop_idx == 0u || hop_idx > MAX_HOPS) {
        return 0u;
    }
    prev_rcvd = (int32_t)g_hops[hop_idx - 1u].ulHopRcvd;
    cur_rcvd  = (int32_t)g_hops[hop_idx].ulHopRcvd;
    return (uint32_t)(prev_rcvd - cur_rcvd);
}

WASM_EXPORT uint32_t pp_get_link_loss_pct(uint32_t hop_idx) {
    int32_t sent, linklost;
    if (hop_idx == 0u || hop_idx > MAX_HOPS || g_ulNumQueries == 0u) {
        return 0u;
    }
    sent = (int32_t)g_ulNumQueries;
    linklost = (int32_t)g_hops[hop_idx - 1u].ulHopRcvd - (int32_t)g_hops[hop_idx].ulHopRcvd;
    return (uint32_t)((100 * linklost) / sent);
}

WASM_EXPORT uint32_t pp_get_node_lost(uint32_t hop_idx) {
    int32_t hop_rcvd, num_rcvd;
    if (hop_idx == 0u || hop_idx > MAX_HOPS) {
        return 0u;
    }
    hop_rcvd = (int32_t)g_hops[hop_idx].ulHopRcvd;
    num_rcvd = (int32_t)g_hops[hop_idx].ulNumRcvd;
    return (uint32_t)(hop_rcvd - num_rcvd);
}

WASM_EXPORT uint32_t pp_get_node_loss_pct(uint32_t hop_idx) {
    int32_t sent, nodelost;
    if (hop_idx == 0u || hop_idx > MAX_HOPS || g_ulNumQueries == 0u) {
        return 0u;
    }
    sent = (int32_t)g_ulNumQueries;
    nodelost = (int32_t)g_hops[hop_idx].ulHopRcvd - (int32_t)g_hops[hop_idx].ulNumRcvd;
    return (uint32_t)((100 * nodelost) / sent);
}

/* Matches: options.Ttl * g_ulInterval * g_ulNumQueries / 1000 in pathping.c */
WASM_EXPORT uint32_t pp_estimate_seconds(uint32_t hop_count) {
    uint32_t q_hops = hop_count * g_ulNumQueries;
    uint32_t hi = q_hops / 1000u;
    uint32_t lo = q_hops % 1000u;
    return hi * g_ulInterval + (lo * g_ulInterval) / 1000u;
}

WASM_EXPORT uint32_t pp_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t pp_get_scratch_len(void) {
    return g_scratch_len;
}

/* Formats "%4d/%4d =%3d%%" into static scratch buffer */
WASM_EXPORT uint32_t pp_format_pct(uint32_t lost_u, uint32_t sent) {
    int32_t lost = (int32_t)lost_u;
    int32_t pct = 0;

    pp_scratch_reset();
    if (sent != 0u) {
        pct = (100 * lost) / (int32_t)sent;
    }
    pp_scratch_put_i32_width(lost, 4u);
    pp_scratch_putc('/');
    pp_scratch_put_u32_width(sent, 4u);
    pp_scratch_puts(" =");
    pp_scratch_put_i32_width(pct, 3u);
    pp_scratch_putc('%');
    return g_scratch_len;
}

/* print_time() from pathping.c */
WASM_EXPORT uint32_t pp_format_time(uint32_t time_ms) {
    pp_scratch_reset();
    if (time_ms != 0u) {
        pp_scratch_putc(' ');
        pp_scratch_put_u32_width(time_ms, 3u);
        pp_scratch_puts(" ms");
    } else {
        pp_scratch_puts(" <10 ms");
    }
    return g_scratch_len;
}

/* PrintResults() link line from pathping.c */
WASM_EXPORT uint32_t pp_format_link_line(uint32_t hop_idx) {
    int32_t linklost, sent, pct;

    pp_scratch_reset();
    if (hop_idx == 0u || hop_idx > MAX_HOPS) {
        return 0u;
    }
    sent = (int32_t)g_ulNumQueries;
    linklost = (int32_t)g_hops[hop_idx - 1u].ulHopRcvd - (int32_t)g_hops[hop_idx].ulHopRcvd;
    pct = (sent != 0) ? ((100 * linklost) / sent) : 0;

    pp_scratch_puts("                             ");
    pp_scratch_put_i32_width(linklost, 4u);
    pp_scratch_putc('/');
    pp_scratch_put_u32_width(g_ulNumQueries, 4u);
    pp_scratch_puts(" =");
    pp_scratch_put_i32_width(pct, 3u);
    pp_scratch_puts("%   |");
    return g_scratch_len;
}

/* PrintResults() hop line from pathping.c */
WASM_EXPORT uint32_t pp_format_hop_line(uint32_t hop_idx) {
    int32_t sent, rcvd, lost, nodelost, lost_pct, node_pct;

    pp_scratch_reset();
    if (hop_idx == 0u || hop_idx > MAX_HOPS) {
        return 0u;
    }
    sent = (int32_t)g_ulNumQueries;
    rcvd = (int32_t)g_hops[hop_idx].ulNumRcvd;
    lost = sent - rcvd;
    nodelost = (int32_t)g_hops[hop_idx].ulHopRcvd - rcvd;
    lost_pct = (sent != 0) ? ((100 * lost) / sent) : 0;
    node_pct = (sent != 0) ? ((100 * nodelost) / sent) : 0;

    pp_scratch_put_u32_width(hop_idx, 3u);
    pp_scratch_putc(' ');
    if (rcvd != 0) {
        pp_scratch_put_u32_width(g_hops[hop_idx].ulRTTtotal / (uint32_t)rcvd, 4u);
        pp_scratch_puts("ms  ");
    } else {
        pp_scratch_puts(" ---    ");
    }

    pp_scratch_put_i32_width(lost, 4u);
    pp_scratch_putc('/');
    pp_scratch_put_u32_width(g_ulNumQueries, 4u);
    pp_scratch_puts(" =");
    pp_scratch_put_i32_width(lost_pct, 3u);
    pp_scratch_puts("%  ");

    pp_scratch_put_i32_width(nodelost, 4u);
    pp_scratch_putc('/');
    pp_scratch_put_u32_width(g_ulNumQueries, 4u);
    pp_scratch_puts(" =");
    pp_scratch_put_i32_width(node_pct, 3u);
    pp_scratch_puts("%  ");

    if (g_hops[hop_idx].family == AF_INET) {
        pp_scratch_put_ipv4(g_hops[hop_idx].ipv4_addr);
    }
    return g_scratch_len;
}

/* ErrorTable[] lookup matching pathping.c */
WASM_EXPORT uint32_t pp_ip_status_to_index(uint32_t ip_status) {
    uint32_t i;
    for (i = 0u; i < PP_ERROR_TABLE_LEN - 1u; i++) {
        if (g_error_table[i].error_code == ip_status) {
            return g_error_table[i].nls_index;
        }
    }
    return g_error_table[PP_ERROR_TABLE_LEN - 1u].nls_index;
}

/* Probe reply status classifier matching pathping.c main() loop */
WASM_EXPORT uint32_t pp_classify_probe_status(uint32_t ip_status) {
    if (ip_status == IP_SUCCESS) {
        return PP_PROBE_SUCCESS;
    }
    if (ip_status == IP_TTL_EXPIRED_TRANSIT) {
        return PP_PROBE_TTL_EXPIRED;
    }
    if (ip_status == IP_REQ_TIMED_OUT) {
        return PP_PROBE_TIMED_OUT;
    }
    if (ip_status < IP_STATUS_BASE) {
        return PP_PROBE_TX_ERROR;
    }
    return PP_PROBE_FATAL;
}

/* QoSCheck8021P() status classifier from pathqos.c */
WASM_EXPORT uint32_t pp_qos_classify_8021p_status(uint32_t ip_status) {
    if (ip_status == IP_SUCCESS) {
        return PP_8021P_SUCCESS;
    }
    if (ip_status == IP_REQ_TIMED_OUT) {
        return PP_8021P_FAILURE;
    }
    if (ip_status < IP_STATUS_BASE) {
        return PP_8021P_TX_ERROR;
    }
    return PP_8021P_FATAL;
}

WASM_EXPORT uint32_t pp_rsvp_msg_type_valid(uint32_t msg_type) {
    return (msg_type >= RSVP_PATH && msg_type <= RSVP_MAX_MSGTYPE) ? 1u : 0u;
}

WASM_EXPORT uint32_t pp_rsvp_class_valid(uint32_t obj_class) {
    return (obj_class <= CLASS_MAX) ? 1u : 0u;
}

/* Exported wrapper for pathqos.c in_cksum() */
WASM_EXPORT uint32_t pp_in_cksum(uint32_t ptr, uint32_t len) {
    if (ptr == 0u) {
        return 0u;
    }
    return (uint32_t)pp_in_cksum_impl((const uint8_t *)(uintptr_t)ptr, len);
}

/* Access static working buffers:
 *   0 = scratch text buffer
 *   1 = probe packet buffer (for JS/caller decode_msg input)
 *   2 = RsvpPathTearMsg (80 bytes)
 *   3 = RsvpPathMsg (136 bytes)
 *   4 = RsvpResvMsg (96 bytes)
 *   5 = Router_alert IP option (4 bytes)
 */
WASM_EXPORT uint32_t pp_get_buffer_ptr(uint32_t which) {
    switch (which) {
    case 0u: return (uint32_t)(uintptr_t)g_scratch;
    case 1u: return (uint32_t)(uintptr_t)g_probe_buf;
    case 2u: return (uint32_t)(uintptr_t)g_rsvp_path_tear_buf;
    case 3u: return (uint32_t)(uintptr_t)g_rsvp_path_buf;
    case 4u: return (uint32_t)(uintptr_t)g_rsvp_resv_buf;
    case 5u: return (uint32_t)(uintptr_t)g_router_alert_buf;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t pp_get_buffer_len(uint32_t which) {
    switch (which) {
    case 0u: return PP_SCRATCH_SIZE;
    case 1u: return PP_PROBE_SIZE;
    case 2u: return 80u;
    case 3u: return 136u;
    case 4u: return 96u;
    case 5u: return 4u;
    default: return 0u;
    }
}

/* ICMP classifier portion of decode_msg() from pathqos.c */
WASM_EXPORT uint32_t pp_rsvp_classify_icmp(uint32_t icmp_type, uint32_t icmp_code, uint32_t orig_proto) {
    if (icmp_type == 11u) {
        if (icmp_code == 0u && orig_proto == IPPROTO_RSVP) {
            return PP_QOS_SUCCESS;
        }
        return PP_QOS_ICMP_TIME_EXCEEDED;
    }
    if (icmp_type == 3u) {
        if (icmp_code == 2u && orig_proto == IPPROTO_RSVP) {
            return PP_QOS_NON_RSVP_AWARE;
        }
        return PP_QOS_ICMP_DEST_UNREACH;
    }
    return PP_QOS_ICMP_UNKNOWN;
}

/* Packet parser matching decode_msg() from pathqos.c */
WASM_EXPORT uint32_t pp_rsvp_decode_packet(uint32_t ptr, uint32_t bytes, uint32_t code, uint32_t ori_session_ptr) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    uint32_t iphdrlen;

    if (buf == 0 || bytes < 1u) {
        return PP_QOS_BUF_TOO_SMALL;
    }

    iphdrlen = (uint32_t)(buf[0] & 0x0Fu) * 4u;
    if (iphdrlen < 20u || bytes < iphdrlen) {
        return PP_QOS_BUF_TOO_SMALL;
    }

    if (code == RSVP_MSG) {
        const uint8_t *rsvphdr = buf + iphdrlen;
        uint32_t rsvp_len;
        uint32_t rsvp_type;
        uint32_t offset;
        uint32_t remaining;
        const uint8_t *sess_obj = 0;

        if (bytes < iphdrlen + 8u) {
            return PP_QOS_BUF_TOO_SMALL;
        }
        rsvp_type = rsvphdr[1];
        rsvp_len = (uint32_t)pp_read_be16(rsvphdr + 6u);
        if (rsvp_type != RSVP_RESV_ERR) {
            return PP_QOS_RSVP_IGNORED;
        }
        if (rsvp_len < 8u || iphdrlen + rsvp_len > bytes) {
            return PP_QOS_BUF_TOO_SMALL;
        }

        offset = 8u;
        remaining = rsvp_len - 8u;
        while (remaining >= 4u) {
            const uint8_t *obj = rsvphdr + offset;
            uint32_t obj_len = (uint32_t)pp_read_be16(obj);
            uint32_t obj_class = obj[2];

            if (obj_len < 4u || obj_len > remaining) {
                break;
            }
            if (obj_class == CLASS_SESSION) {
                sess_obj = obj;
            } else if (obj_class == CLASS_ERROR_SPEC) {
                uint32_t scan_off = offset;
                uint32_t scan_rem = remaining;
                while (scan_rem >= 4u && sess_obj == 0) {
                    const uint8_t *sobj = rsvphdr + scan_off;
                    uint32_t sobj_len = (uint32_t)pp_read_be16(sobj);
                    if (sobj_len < 4u || sobj_len > scan_rem) {
                        break;
                    }
                    if (sobj[2] == CLASS_SESSION) {
                        sess_obj = sobj;
                        break;
                    }
                    scan_off += sobj_len;
                    scan_rem -= sobj_len;
                }
                if (sess_obj == 0 || ori_session_ptr == 0u) {
                    return PP_QOS_RSVP_BOGUS_RESV_ERR;
                }
                {
                    const uint8_t *ori = (const uint8_t *)(uintptr_t)ori_session_ptr;
                    uint32_t ori_len = (uint32_t)pp_read_be16(ori);
                    uint32_t sess_len = (uint32_t)pp_read_be16(sess_obj);
                    if (ori_len < 4u || ori_len != sess_len) {
                        return PP_QOS_RSVP_BOGUS_RESV_ERR;
                    }
                    if (pp_memeq(ori, sess_obj, ori_len)) {
                        return PP_QOS_RSVP_AWARE;
                    }
                    return PP_QOS_RSVP_BOGUS_RESV_ERR;
                }
            }
            offset += obj_len;
            remaining -= obj_len;
        }
        return PP_QOS_RSVP_AWARE;
    }

    if (bytes < iphdrlen + ICMP_MIN) {
        return PP_QOS_BUF_TOO_SMALL;
    }
    {
        const uint8_t *icmphdr = buf + iphdrlen;
        uint32_t icmp_type = icmphdr[0];
        uint32_t icmp_code = icmphdr[1];
        uint32_t orig_proto = 0u;

        /* Embedded IPv4 header starts at icmphdr + 8; proto is at byte 9 */
        if (bytes >= iphdrlen + ICMP_MIN + 10u) {
            orig_proto = icmphdr[ICMP_MIN + 9u];
        }
        return pp_rsvp_classify_icmp(icmp_type, icmp_code, orig_proto);
    }
}

/* Prepare working RsvpResvMsg matching QoSCheckRSVP() in pathqos.c */
WASM_EXPORT uint32_t pp_rsvp_prepare_resv(uint32_t dst_ipv4, uint32_t src_ipv4) {
    uint8_t *buf = g_rsvp_resv_buf;
    uint32_t msg_len = (uint32_t)pp_read_be16(buf + 6u);
    uint32_t off = 8u;
    uint32_t bwrote = 0u;

    while (off + 4u <= msg_len && bwrote != 3u) {
        uint8_t *obj = buf + off;
        uint32_t obj_len = (uint32_t)pp_read_be16(obj);
        uint32_t obj_class = obj[2];

        if (obj_len < 4u || off + obj_len > msg_len) {
            break;
        }
        if (obj_class == CLASS_SESSION && obj_len >= 8u) {
            pp_write_le32(obj + 4u, dst_ipv4);
            bwrote++;
        } else if (obj_class == CLASS_RSVP_HOP && obj_len >= 8u) {
            pp_write_le32(obj + 4u, src_ipv4);
            bwrote++;
        } else if (obj_class == CLASS_FILTER_SPEC && obj_len >= 8u) {
            pp_write_le32(obj + 4u, src_ipv4);
            bwrote++;
        }
        off += obj_len;
    }

    buf[2] = 0u;
    buf[3] = 0u;
    pp_store_cksum(buf, msg_len, pp_in_cksum_impl(buf, msg_len));
    return msg_len;
}

/* Prepare working RsvpPathMsg matching QoSDiagRSVP() in pathqos.c */
WASM_EXPORT uint32_t pp_rsvp_prepare_path(uint32_t dst_ipv4, uint32_t src_ipv4, uint32_t ttl, uint32_t port) {
    uint8_t *buf = g_rsvp_path_buf;
    uint32_t msg_len = (uint32_t)pp_read_be16(buf + 6u);
    uint32_t off = 8u;
    uint32_t bwrote = 0u;

    buf[4] = (uint8_t)(ttl & 0xFFu);
    while (off + 4u <= msg_len && bwrote != 3u) {
        uint8_t *obj = buf + off;
        uint32_t obj_len = (uint32_t)pp_read_be16(obj);
        uint32_t obj_class = obj[2];

        if (obj_len < 4u || off + obj_len > msg_len) {
            break;
        }
        if (obj_class == CLASS_SESSION && obj_len >= 12u) {
            pp_write_le32(obj + 4u, dst_ipv4);
            pp_write_be16(obj + 10u, (uint16_t)(port & 0xFFFFu));
            bwrote++;
        } else if (obj_class == CLASS_RSVP_HOP && obj_len >= 8u) {
            pp_write_le32(obj + 4u, src_ipv4);
            bwrote++;
        } else if (obj_class == CLASS_SENDER_TEMPLATE && obj_len >= 8u) {
            pp_write_le32(obj + 4u, src_ipv4);
            bwrote++;
        }
        off += obj_len;
    }

    buf[2] = 0u;
    buf[3] = 0u;
    pp_store_cksum(buf, msg_len, pp_in_cksum_impl(buf, msg_len));
    return msg_len;
}

/* Prepare working RsvpPathTearMsg matching QoSDiagRSVP() teardown in pathqos.c */
WASM_EXPORT uint32_t pp_rsvp_prepare_path_tear(uint32_t dst_ipv4, uint32_t src_ipv4, uint32_t port) {
    uint8_t *buf = g_rsvp_path_tear_buf;
    uint32_t msg_len = (uint32_t)pp_read_be16(buf + 6u);
    uint32_t off = 8u;
    uint32_t bwrote = 0u;

    while (off + 4u <= msg_len && bwrote != 3u) {
        uint8_t *obj = buf + off;
        uint32_t obj_len = (uint32_t)pp_read_be16(obj);
        uint32_t obj_class = obj[2];

        if (obj_len < 4u || off + obj_len > msg_len) {
            break;
        }
        if (obj_class == CLASS_SESSION && obj_len >= 12u) {
            pp_write_le32(obj + 4u, dst_ipv4);
            pp_write_be16(obj + 10u, (uint16_t)(port & 0xFFFFu));
            bwrote++;
        } else if (obj_class == CLASS_RSVP_HOP && obj_len >= 8u) {
            pp_write_le32(obj + 4u, src_ipv4);
            bwrote++;
        } else if (obj_class == CLASS_SENDER_TEMPLATE && obj_len >= 8u) {
            pp_write_le32(obj + 4u, src_ipv4);
            bwrote++;
        }
        off += obj_len;
    }

    buf[2] = 0u;
    buf[3] = 0u;
    pp_store_cksum(buf, msg_len, pp_in_cksum_impl(buf, msg_len));
    return msg_len;
}
