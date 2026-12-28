/*
 * simptcp.c - Windows XP SP1 Simple TCP/IP Services (simptcp.dll)
 * Freestanding C->WASM port of RFC 862 (Echo), RFC 863 (Discard),
 * RFC 864 (Chargen), RFC 865 (QOTD), and RFC 867 (Daytime) generators
 * and port/protocol dispatcher.
 *
 * Source references (NT 5.1 XPSP1, net/tcpip/services/simple/):
 *   simptcp.h  - LISTEN_BACKLOG (5), service event-log declarations
 *   simptcp.c  - NUM_SERVICES (10), MAX_UDP_CHARGEN_RESPONSE (7030),
 *                MAX_DATE_BUFFER_SIZE (2000), MAX_TCP_CLIENTS (1000),
 *                MAX_IDLE_TICKS (600000), SELECT_TIMEOUT (300),
 *                IoBufferSize (4096), IPPORT_RESERVED (1024) UDP guard,
 *                ProcessFamily, FormatDaytimeResponse, FormatQotdResponse,
 *                InitializeChargen, DoSingleClient, Days[], Months[]
 *   rfc1700.txt - well-known port numbers (7, 9, 13, 17, 19)
 *
 * ABI notes:
 *   - All exported scalar parameters use uint32_t to avoid wasm32 signext i8.
 *   - Large buffers are static (64 KiB wasm32 stack limit).
 *   - Byte loops replace memcpy/memset so the module has zero imports.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 simptcp.c constants                                         */
/* ------------------------------------------------------------------ */

#define SIMPTCP_NUM_SERVICES          10u
#define SIMPTCP_LISTEN_BACKLOG        5u
#define SIMPTCP_MAX_TCP_CLIENTS       1000u
#define SIMPTCP_MAX_IDLE_TICKS        (10u * 60u * 1000u)
#define SIMPTCP_SELECT_TIMEOUT        (5u * 60u)
#define SIMPTCP_IO_BUFFER_SIZE        4096u
#define SIMPTCP_IPPORT_RESERVED       1024u

/* Well-known ports (net/tcpip/services/simple/rfc1700.txt) */
#define SIMPTCP_PORT_ECHO             7u
#define SIMPTCP_PORT_DISCARD          9u
#define SIMPTCP_PORT_DAYTIME          13u
#define SIMPTCP_PORT_QOTD             17u
#define SIMPTCP_PORT_CHARGEN          19u

/* Protocol numbers */
#define SIMPTCP_PROTO_TCP             6u
#define SIMPTCP_PROTO_UDP             17u

/* Service identifiers */
#define SIMPTCP_SVC_NONE              0u
#define SIMPTCP_SVC_ECHO              1u
#define SIMPTCP_SVC_DISCARD           2u
#define SIMPTCP_SVC_DAYTIME           3u
#define SIMPTCP_SVC_QOTD              4u
#define SIMPTCP_SVC_CHARGEN           5u
#define SIMPTCP_SVC_MAX               5u

/*
 * RFC 864 Chargen constants.
 * NT 5.1 simptcp.c defines:
 *   CHARGEN_LINE_LENGTH 72
 *   CHARGEN_REAL_LINE_LENGTH (CHARGEN_LINE_LENGTH + 2)
 *   CHARGEN_MIN_CHAR ' ' (0x20)
 *   CHARGEN_MAX_CHAR '~' (0x7E)
 *   MAX_UDP_CHARGEN_RESPONSE 7030
 * Note: simptcp.c computes CHARGEN_DIFFERENCE as ('~' - ' ') = 94, while
 * RFC 864 rotates over all 95 printable ASCII characters 0x20..0x7E
 * (95 * 74 = 7030 == MAX_UDP_CHARGEN_RESPONSE).
 */
#define CHARGEN_LINE_LENGTH           72u
#define CHARGEN_REAL_LINE_LENGTH      (CHARGEN_LINE_LENGTH + 2u)
#define CHARGEN_MIN_CHAR              0x20u
#define CHARGEN_MAX_CHAR              0x7Eu
#define CHARGEN_ALPHA_COUNT           ((CHARGEN_MAX_CHAR - CHARGEN_MIN_CHAR) + 1u)
#define CHARGEN_LINE_COUNT            CHARGEN_ALPHA_COUNT
#define CHARGEN_BUFFER_LENGTH         (CHARGEN_REAL_LINE_LENGTH * CHARGEN_LINE_COUNT)

/* RFC 867 Daytime fixed format: "Day Mon DD HH:MM:SS YYYY\r\n" */
#define DAYTIME_FMT_LEN               26u

/* Error codes returned by exported functions (negative int32_t) */
#define SIMPTCP_ERR_INVALID_PORT      (-1)
#define SIMPTCP_ERR_INVALID_PROTO     (-2)
#define SIMPTCP_ERR_DISABLED          (-3)
#define SIMPTCP_ERR_RESERVED_SRC      (-4)
#define SIMPTCP_ERR_BUF_TOO_SMALL     (-5)
#define SIMPTCP_ERR_NULL_PTR          (-6)
#define SIMPTCP_ERR_INVALID_TIME      (-7)

/* ------------------------------------------------------------------ */
/* Static buffers and service state                                   */
/* ------------------------------------------------------------------ */

static uint8_t  g_work_buf[SIMPTCP_IO_BUFFER_SIZE];
static uint8_t  g_out_buf[SIMPTCP_IO_BUFFER_SIZE];
static uint8_t  g_chargen_buf[CHARGEN_BUFFER_LENGTH];
static uint32_t g_chargen_ready = 0u;
static uint32_t g_chargen_line = 0u;
static uint32_t g_qotd_index = 0u;

/* Default TCP/UDP enable flags (DoTcp* / DoUdp* in simptcp.c) */
static uint32_t g_tcp_enabled[SIMPTCP_SVC_MAX + 1u] = { 0u, 1u, 1u, 1u, 1u, 1u };
static uint32_t g_udp_enabled[SIMPTCP_SVC_MAX + 1u] = { 0u, 1u, 1u, 1u, 1u, 1u };

/* Telemetry counters per service (index 0 unused; queried as total) */
static uint32_t g_stat_packets[SIMPTCP_SVC_MAX + 1u];
static uint32_t g_stat_bytes[SIMPTCP_SVC_MAX + 1u];
static uint32_t g_stat_dropped = 0u;

/* Current calendar fields for dispatch()-initiated Daytime responses */
static uint32_t g_dt_year   = 2001u;
static uint32_t g_dt_month  = 10u;
static uint32_t g_dt_day    = 25u;
static uint32_t g_dt_hour   = 0u;
static uint32_t g_dt_minute = 0u;
static uint32_t g_dt_second = 0u;

/* Short day and month names matching Days[] / Months[] order in simptcp.c */
static const char g_day_names[7][3] = {
    { 'S', 'u', 'n' },
    { 'M', 'o', 'n' },
    { 'T', 'u', 'e' },
    { 'W', 'e', 'd' },
    { 'T', 'h', 'u' },
    { 'F', 'r', 'i' },
    { 'S', 'a', 't' }
};

static const char g_month_names[12][3] = {
    { 'J', 'a', 'n' },
    { 'F', 'e', 'b' },
    { 'M', 'a', 'r' },
    { 'A', 'p', 'r' },
    { 'M', 'a', 'y' },
    { 'J', 'u', 'n' },
    { 'J', 'u', 'l' },
    { 'A', 'u', 'g' },
    { 'S', 'e', 'p' },
    { 'O', 'c', 't' },
    { 'N', 'o', 'v' },
    { 'D', 'e', 'c' }
};

/* Static RFC 865 Quote of the Day entries (CRLF terminated) */
#define QOTD_COUNT 6u

static const char g_qotd_0[] = "An unexamined packet is not worth routing.\r\n";
static const char g_qotd_1[] = "Keep it simple: TCP Echo on port 7, Discard on port 9.\r\n";
static const char g_qotd_2[] = "Be conservative in what you send, liberal in what you accept.\r\n";
static const char g_qotd_3[] = "A clean RFC implementation outlives the machine that ran it.\r\n";
static const char g_qotd_4[] = "Time flies like a UDP datagram; fruit flies like an ICMP redirect.\r\n";
static const char g_qotd_5[] = "Always check your buffer length before calling recvfrom.\r\n";

static const char *const g_qotd_table[QOTD_COUNT] = {
    g_qotd_0,
    g_qotd_1,
    g_qotd_2,
    g_qotd_3,
    g_qotd_4,
    g_qotd_5
};

static const uint32_t g_qotd_lens[QOTD_COUNT] = {
    sizeof(g_qotd_0) - 1u,
    sizeof(g_qotd_1) - 1u,
    sizeof(g_qotd_2) - 1u,
    sizeof(g_qotd_3) - 1u,
    sizeof(g_qotd_4) - 1u,
    sizeof(g_qotd_5) - 1u
};

/* ------------------------------------------------------------------ */
/* Freestanding byte helpers (no libc memcpy/memset)                  */
/* ------------------------------------------------------------------ */

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (dst == src || len == 0u) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < len; i++) {
            dst[i] = src[i];
        }
    } else {
        i = len;
        while (i > 0u) {
            i--;
            dst[i] = src[i];
        }
    }
}

static void write_2d(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)('0' + ((val / 10u) % 10u));
    dst[1] = (uint8_t)('0' + (val % 10u));
}

static void write_4d(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)('0' + ((val / 1000u) % 10u));
    dst[1] = (uint8_t)('0' + ((val / 100u) % 10u));
    dst[2] = (uint8_t)('0' + ((val / 10u) % 10u));
    dst[3] = (uint8_t)('0' + (val % 10u));
}

/* ------------------------------------------------------------------ */
/* RFC 864 Chargen buffer initializer                                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t simptcp_init_chargen(void) {
    uint32_t line;
    uint32_t i;
    uint32_t offset = 0u;

    for (line = 0u; line < CHARGEN_LINE_COUNT; line++) {
        for (i = 0u; i < CHARGEN_LINE_LENGTH; i++) {
            g_chargen_buf[offset + i] =
                (uint8_t)(CHARGEN_MIN_CHAR + ((line + i) % CHARGEN_ALPHA_COUNT));
        }
        g_chargen_buf[offset + CHARGEN_LINE_LENGTH] = 0x0Du;
        g_chargen_buf[offset + CHARGEN_LINE_LENGTH + 1u] = 0x0Au;
        offset += CHARGEN_REAL_LINE_LENGTH;
    }

    g_chargen_ready = 1u;
    return CHARGEN_BUFFER_LENGTH;
}

/* ------------------------------------------------------------------ */
/* Reset and static buffer accessors                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT
void simptcp_reset(void) {
    uint32_t i;
    for (i = 0u; i <= SIMPTCP_SVC_MAX; i++) {
        g_stat_packets[i] = 0u;
        g_stat_bytes[i] = 0u;
        if (i > 0u) {
            g_tcp_enabled[i] = 1u;
            g_udp_enabled[i] = 1u;
        } else {
            g_tcp_enabled[i] = 0u;
            g_udp_enabled[i] = 0u;
        }
    }
    g_stat_dropped = 0u;
    g_chargen_line = 0u;
    g_qotd_index = 0u;
    g_dt_year = 2001u;
    g_dt_month = 10u;
    g_dt_day = 25u;
    g_dt_hour = 0u;
    g_dt_minute = 0u;
    g_dt_second = 0u;
    (void)simptcp_init_chargen();
}

WASM_EXPORT
uint32_t simptcp_work_buf_ptr(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_work_buf;
}

WASM_EXPORT
uint32_t simptcp_work_buf_size(void) {
    return SIMPTCP_IO_BUFFER_SIZE;
}

WASM_EXPORT
uint32_t simptcp_out_buf_ptr(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_out_buf;
}

WASM_EXPORT
uint32_t simptcp_out_buf_size(void) {
    return SIMPTCP_IO_BUFFER_SIZE;
}

WASM_EXPORT
uint32_t simptcp_chargen_buf_ptr(void) {
    if (!g_chargen_ready) {
        (void)simptcp_init_chargen();
    }
    return (uint32_t)(__UINTPTR_TYPE__)g_chargen_buf;
}

WASM_EXPORT
uint32_t simptcp_chargen_buf_size(void) {
    return CHARGEN_BUFFER_LENGTH;
}

/* ------------------------------------------------------------------ */
/* Port classification and service enable controls                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t simptcp_classify_port(uint32_t port) {
    switch (port) {
        case SIMPTCP_PORT_ECHO:    return SIMPTCP_SVC_ECHO;
        case SIMPTCP_PORT_DISCARD: return SIMPTCP_SVC_DISCARD;
        case SIMPTCP_PORT_DAYTIME: return SIMPTCP_SVC_DAYTIME;
        case SIMPTCP_PORT_QOTD:    return SIMPTCP_SVC_QOTD;
        case SIMPTCP_PORT_CHARGEN: return SIMPTCP_SVC_CHARGEN;
        default:                   return SIMPTCP_SVC_NONE;
    }
}

WASM_EXPORT
uint32_t simptcp_service_port(uint32_t service_id) {
    switch (service_id) {
        case SIMPTCP_SVC_ECHO:    return SIMPTCP_PORT_ECHO;
        case SIMPTCP_SVC_DISCARD: return SIMPTCP_PORT_DISCARD;
        case SIMPTCP_SVC_DAYTIME: return SIMPTCP_PORT_DAYTIME;
        case SIMPTCP_SVC_QOTD:    return SIMPTCP_PORT_QOTD;
        case SIMPTCP_SVC_CHARGEN: return SIMPTCP_PORT_CHARGEN;
        default:                  return 0u;
    }
}

/*
 * Matches simptcp.c ProcessFamily(): UDP services ignore datagrams
 * originating from ports <= IPPORT_RESERVED (1024) to prevent loop attacks.
 */
WASM_EXPORT
uint32_t simptcp_is_udp_src_allowed(uint32_t src_port) {
    return (src_port > SIMPTCP_IPPORT_RESERVED) ? 1u : 0u;
}

WASM_EXPORT
uint32_t simptcp_set_service_enabled(uint32_t service_id, uint32_t proto, uint32_t enabled) {
    uint32_t flag = enabled ? 1u : 0u;
    if (service_id < 1u || service_id > SIMPTCP_SVC_MAX) {
        return 0u;
    }
    if (proto == SIMPTCP_PROTO_TCP) {
        g_tcp_enabled[service_id] = flag;
        return 1u;
    }
    if (proto == SIMPTCP_PROTO_UDP) {
        g_udp_enabled[service_id] = flag;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT
uint32_t simptcp_is_service_enabled(uint32_t service_id, uint32_t proto) {
    if (service_id < 1u || service_id > SIMPTCP_SVC_MAX) {
        return 0u;
    }
    if (proto == SIMPTCP_PROTO_TCP) {
        return g_tcp_enabled[service_id];
    }
    if (proto == SIMPTCP_PROTO_UDP) {
        return g_udp_enabled[service_id];
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* RFC 862 Echo and RFC 863 Discard                                   */
/* ------------------------------------------------------------------ */

WASM_EXPORT
int32_t simptcp_echo(uint32_t in_ptr, uint32_t in_len, uint32_t out_ptr, uint32_t out_cap) {
    if (in_len > 0u && (in_ptr == 0u || out_ptr == 0u)) {
        return SIMPTCP_ERR_NULL_PTR;
    }
    if (in_len > out_cap) {
        return SIMPTCP_ERR_BUF_TOO_SMALL;
    }
    if (in_len > 0u) {
        byte_copy((uint8_t *)(__UINTPTR_TYPE__)out_ptr,
                  (const uint8_t *)(__UINTPTR_TYPE__)in_ptr,
                  in_len);
    }
    g_stat_packets[SIMPTCP_SVC_ECHO]++;
    g_stat_bytes[SIMPTCP_SVC_ECHO] += in_len;
    return (int32_t)in_len;
}

WASM_EXPORT
int32_t simptcp_discard(uint32_t in_ptr, uint32_t in_len) {
    (void)in_ptr;
    g_stat_packets[SIMPTCP_SVC_DISCARD]++;
    g_stat_bytes[SIMPTCP_SVC_DISCARD] += in_len;
    return 0;
}

/* ------------------------------------------------------------------ */
/* RFC 864 Chargen generators                                         */
/* ------------------------------------------------------------------ */

WASM_EXPORT
int32_t simptcp_chargen_line(uint32_t line_index, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(__UINTPTR_TYPE__)out_ptr;
    uint32_t start = line_index % CHARGEN_ALPHA_COUNT;
    uint32_t i;

    if (out_ptr == 0u) {
        return SIMPTCP_ERR_NULL_PTR;
    }
    if (out_cap < CHARGEN_REAL_LINE_LENGTH) {
        return SIMPTCP_ERR_BUF_TOO_SMALL;
    }

    for (i = 0u; i < CHARGEN_LINE_LENGTH; i++) {
        out[i] = (uint8_t)(CHARGEN_MIN_CHAR + ((start + i) % CHARGEN_ALPHA_COUNT));
    }
    out[CHARGEN_LINE_LENGTH] = 0x0Du;
    out[CHARGEN_LINE_LENGTH + 1u] = 0x0Au;
    return (int32_t)CHARGEN_REAL_LINE_LENGTH;
}

WASM_EXPORT
int32_t simptcp_chargen_next_line(uint32_t out_ptr, uint32_t out_cap) {
    int32_t n = simptcp_chargen_line(g_chargen_line, out_ptr, out_cap);
    if (n > 0) {
        g_chargen_line = (g_chargen_line + 1u) % CHARGEN_ALPHA_COUNT;
        g_stat_packets[SIMPTCP_SVC_CHARGEN]++;
        g_stat_bytes[SIMPTCP_SVC_CHARGEN] += (uint32_t)n;
    }
    return n;
}

WASM_EXPORT
int32_t simptcp_chargen_fill(uint32_t out_ptr, uint32_t max_bytes) {
    uint8_t *out = (uint8_t *)(__UINTPTR_TYPE__)out_ptr;
    uint32_t written = 0u;
    uint32_t pos;

    if (max_bytes > 0u && out_ptr == 0u) {
        return SIMPTCP_ERR_NULL_PTR;
    }
    if (!g_chargen_ready) {
        (void)simptcp_init_chargen();
    }

    pos = (g_chargen_line % CHARGEN_LINE_COUNT) * CHARGEN_REAL_LINE_LENGTH;
    while (written < max_bytes) {
        out[written] = g_chargen_buf[pos];
        written++;
        pos++;
        if (pos >= CHARGEN_BUFFER_LENGTH) {
            pos = 0u;
        }
    }

    g_chargen_line = (pos / CHARGEN_REAL_LINE_LENGTH) % CHARGEN_LINE_COUNT;
    g_stat_packets[SIMPTCP_SVC_CHARGEN]++;
    g_stat_bytes[SIMPTCP_SVC_CHARGEN] += written;
    return (int32_t)written;
}

/* ------------------------------------------------------------------ */
/* RFC 867 Daytime calendar validation and ASCII formatter            */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t simptcp_is_leap_year(uint32_t year) {
    if ((year % 4u) != 0u) {
        return 0u;
    }
    if ((year % 100u) != 0u) {
        return 1u;
    }
    return ((year % 400u) == 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t simptcp_days_in_month(uint32_t year, uint32_t month) {
    static const uint8_t mdays[12] = {
        31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
    };
    if (month < 1u || month > 12u) {
        return 0u;
    }
    if (month == 2u && simptcp_is_leap_year(year)) {
        return 29u;
    }
    return (uint32_t)mdays[month - 1u];
}

/* Tomohiko Sakamoto day-of-week: 0=Sunday .. 6=Saturday */
WASM_EXPORT
uint32_t simptcp_day_of_week(uint32_t year, uint32_t month, uint32_t day) {
    static const uint8_t t[12] = {
        0u, 3u, 2u, 5u, 0u, 3u, 5u, 1u, 4u, 6u, 2u, 4u
    };
    uint32_t y = year;
    if (month < 1u || month > 12u || year == 0u) {
        return 7u;
    }
    if (month < 3u) {
        y -= 1u;
    }
    return (y + y / 4u - y / 100u + y / 400u + (uint32_t)t[month - 1u] + day) % 7u;
}

WASM_EXPORT
uint32_t simptcp_validate_datetime(uint32_t year, uint32_t month, uint32_t day,
                                   uint32_t hour, uint32_t minute, uint32_t second) {
    uint32_t max_day;
    if (year < 1u || year > 9999u) {
        return 0u;
    }
    max_day = simptcp_days_in_month(year, month);
    if (max_day == 0u || day < 1u || day > max_day) {
        return 0u;
    }
    if (hour > 23u || minute > 59u || second > 59u) {
        return 0u;
    }
    return 1u;
}

/* Formats "Day Mon DD HH:MM:SS YYYY\r\n" (26 bytes) */
WASM_EXPORT
int32_t simptcp_format_daytime(uint32_t year, uint32_t month, uint32_t day,
                               uint32_t hour, uint32_t minute, uint32_t second,
                               uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(__UINTPTR_TYPE__)out_ptr;
    uint32_t dow;

    if (out_ptr == 0u) {
        return SIMPTCP_ERR_NULL_PTR;
    }
    if (out_cap < DAYTIME_FMT_LEN) {
        return SIMPTCP_ERR_BUF_TOO_SMALL;
    }
    if (!simptcp_validate_datetime(year, month, day, hour, minute, second)) {
        return SIMPTCP_ERR_INVALID_TIME;
    }

    dow = simptcp_day_of_week(year, month, day);
    out[0]  = (uint8_t)g_day_names[dow][0];
    out[1]  = (uint8_t)g_day_names[dow][1];
    out[2]  = (uint8_t)g_day_names[dow][2];
    out[3]  = ' ';
    out[4]  = (uint8_t)g_month_names[month - 1u][0];
    out[5]  = (uint8_t)g_month_names[month - 1u][1];
    out[6]  = (uint8_t)g_month_names[month - 1u][2];
    out[7]  = ' ';
    write_2d(out + 8u, day);
    out[10] = ' ';
    write_2d(out + 11u, hour);
    out[13] = ':';
    write_2d(out + 14u, minute);
    out[16] = ':';
    write_2d(out + 17u, second);
    out[19] = ' ';
    write_4d(out + 20u, year);
    out[24] = 0x0Du;
    out[25] = 0x0Au;

    return (int32_t)DAYTIME_FMT_LEN;
}

WASM_EXPORT
uint32_t simptcp_set_daytime(uint32_t year, uint32_t month, uint32_t day,
                             uint32_t hour, uint32_t minute, uint32_t second) {
    if (!simptcp_validate_datetime(year, month, day, hour, minute, second)) {
        return 0u;
    }
    g_dt_year = year;
    g_dt_month = month;
    g_dt_day = day;
    g_dt_hour = hour;
    g_dt_minute = minute;
    g_dt_second = second;
    return 1u;
}

/* ------------------------------------------------------------------ */
/* RFC 865 QOTD selector                                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t simptcp_qotd_count(void) {
    return QOTD_COUNT;
}

WASM_EXPORT
uint32_t simptcp_qotd_len(uint32_t index) {
    return g_qotd_lens[index % QOTD_COUNT];
}

WASM_EXPORT
uint32_t simptcp_qotd_ptr(uint32_t index) {
    return (uint32_t)(__UINTPTR_TYPE__)g_qotd_table[index % QOTD_COUNT];
}

WASM_EXPORT
int32_t simptcp_qotd_select(uint32_t index, uint32_t out_ptr, uint32_t out_cap) {
    uint32_t slot = index % QOTD_COUNT;
    uint32_t len = g_qotd_lens[slot];

    if (out_ptr == 0u) {
        return SIMPTCP_ERR_NULL_PTR;
    }
    if (out_cap < len) {
        return SIMPTCP_ERR_BUF_TOO_SMALL;
    }

    byte_copy((uint8_t *)(__UINTPTR_TYPE__)out_ptr,
              (const uint8_t *)g_qotd_table[slot],
              len);
    g_stat_packets[SIMPTCP_SVC_QOTD]++;
    g_stat_bytes[SIMPTCP_SVC_QOTD] += len;
    return (int32_t)len;
}

/* ------------------------------------------------------------------ */
/* Unified TCP/UDP service dispatcher                                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT
int32_t simptcp_dispatch(uint32_t proto, uint32_t dst_port, uint32_t src_port,
                         uint32_t in_ptr, uint32_t in_len,
                         uint32_t out_ptr, uint32_t out_cap) {
    uint32_t svc = simptcp_classify_port(dst_port);
    int32_t n;

    if (svc == SIMPTCP_SVC_NONE) {
        g_stat_dropped++;
        return SIMPTCP_ERR_INVALID_PORT;
    }
    if (proto != SIMPTCP_PROTO_TCP && proto != SIMPTCP_PROTO_UDP) {
        g_stat_dropped++;
        return SIMPTCP_ERR_INVALID_PROTO;
    }
    if (!simptcp_is_service_enabled(svc, proto)) {
        g_stat_dropped++;
        return SIMPTCP_ERR_DISABLED;
    }

    /*
     * Matches simptcp.c ProcessFamily(): UDP Echo/Daytime/Chargen/QOTD
     * drop requests from source ports <= IPPORT_RESERVED (1024).
     * UDP Discard accepts and sinks regardless of source port.
     */
    if (proto == SIMPTCP_PROTO_UDP && svc != SIMPTCP_SVC_DISCARD &&
        !simptcp_is_udp_src_allowed(src_port)) {
        g_stat_dropped++;
        return SIMPTCP_ERR_RESERVED_SRC;
    }

    switch (svc) {
        case SIMPTCP_SVC_ECHO:
            return simptcp_echo(in_ptr, in_len, out_ptr, out_cap);

        case SIMPTCP_SVC_DISCARD:
            return simptcp_discard(in_ptr, in_len);

        case SIMPTCP_SVC_DAYTIME:
            n = simptcp_format_daytime(g_dt_year, g_dt_month, g_dt_day,
                                       g_dt_hour, g_dt_minute, g_dt_second,
                                       out_ptr, out_cap);
            if (n > 0) {
                g_stat_packets[SIMPTCP_SVC_DAYTIME]++;
                g_stat_bytes[SIMPTCP_SVC_DAYTIME] += (uint32_t)n;
            }
            return n;

        case SIMPTCP_SVC_QOTD:
            n = simptcp_qotd_select(g_qotd_index, out_ptr, out_cap);
            if (n > 0) {
                g_qotd_index = (g_qotd_index + 1u) % QOTD_COUNT;
            }
            return n;

        case SIMPTCP_SVC_CHARGEN:
            return simptcp_chargen_next_line(out_ptr, out_cap);

        default:
            g_stat_dropped++;
            return SIMPTCP_ERR_INVALID_PORT;
    }
}

/* ------------------------------------------------------------------ */
/* Telemetry getters                                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t simptcp_get_stat_packets(uint32_t service_id) {
    uint32_t i;
    uint32_t sum = 0u;
    if (service_id == 0u) {
        for (i = 1u; i <= SIMPTCP_SVC_MAX; i++) {
            sum += g_stat_packets[i];
        }
        return sum;
    }
    if (service_id > SIMPTCP_SVC_MAX) {
        return 0u;
    }
    return g_stat_packets[service_id];
}

WASM_EXPORT
uint32_t simptcp_get_stat_bytes(uint32_t service_id) {
    uint32_t i;
    uint32_t sum = 0u;
    if (service_id == 0u) {
        for (i = 1u; i <= SIMPTCP_SVC_MAX; i++) {
            sum += g_stat_bytes[i];
        }
        return sum;
    }
    if (service_id > SIMPTCP_SVC_MAX) {
        return 0u;
    }
    return g_stat_bytes[service_id];
}

WASM_EXPORT
uint32_t simptcp_get_stat_dropped(void) {
    return g_stat_dropped;
}
