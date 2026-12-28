/*
 * simptcp2.c - Windows XP SP1 Simple TCP/IP Services (simptcp.dll)
 * Standalone freestanding C->WASM port of RFC 862-868 protocol helpers:
 * Echo (7), Discard (9), Daytime (13), QOTD (17), and Chargen (19).
 *
 * Source references (NT 5.1 XPSP1, net/tcpip/services/simple/):
 *   simptcp.c   - ServiceEntry, ProcessFamily, DoSingleClient, ThreadEntry,
 *                 InitializeChargen, InitializeQotdQuotes, FormatQotdResponse,
 *                 FormatDaytimeResponse, Months[], Days[], RegistryBooleans[],
 *                 RegistryDwords[], ControlResponse, MAX_UDP_CHARGEN_RESPONSE,
 *                 MAX_DATE_BUFFER_SIZE, CHARGEN_* constants, IPPORT_RESERVED.
 *   simptcp.h   - LISTEN_BACKLOG (5), FD_SETSIZE (65536).
 *   simptcp.reg - Default registry Parameters values (MaxTcpClients=0x10,
 *                 MaxIdleTicks=0x927C0, SelectTimeout=0x12C, IoBufferSize=0x2000).
 *   rfc1700.txt - Well-known ports: echo 7/tcp,udp; discard 9/tcp,udp;
 *                 daytime 13/tcp,udp; qotd 17/tcp,udp; chargen 19/tcp,udp.
 *
 * ABI notes:
 *   All exported parameters and return values use uint32_t (no signext i8).
 *   All large buffers are static globals (64 KiB wasm stack).
 *   Explicit static byte loops avoid memcpy/memset imports.
 *   No 64-bit arithmetic to avoid __multi3 imports.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 simptcp constants (simptcp.c, simptcp.h, simptcp.reg)       */
/* ------------------------------------------------------------------ */

#define NUM_SERVICES            10u
#define NUM_FAMILIES            2u  /* AF_INET, AF_INET6 */
#define LISTEN_BACKLOG          5u

#define MAX_TCP_CLIENTS_DEFAULT 1000u
#define MAX_TCP_CLIENTS_REG     16u     /* 0x10 in simptcp.reg */
#define MAX_TCP_CLIENTS_CAP     64u     /* static table cap in wasm */
#define MAX_IDLE_TICKS_DEFAULT  600000u /* 10 * 60 * 1000 ms (0x927C0) */
#define SELECT_TIMEOUT_DEFAULT  300u    /* 5 * 60 s (0x12C) */
#define IO_BUFFER_SIZE_DEFAULT  4096u   /* simptcp.c IoBufferSize */
#define IO_BUFFER_SIZE_REG      8192u   /* 0x2000 in simptcp.reg */

#define MAX_UDP_CHARGEN_RESPONSE 7030u
#define MAX_DATE_BUFFER_SIZE    2000u
#define IPPORT_RESERVED         1024u

/* RFC 1700 / RFC 862-868 well-known port numbers */
#define SIMPTCP_PORT_ECHO       7u
#define SIMPTCP_PORT_DISCARD    9u
#define SIMPTCP_PORT_DAYTIME    13u
#define SIMPTCP_PORT_QOTD       17u
#define SIMPTCP_PORT_CHARGEN    19u
#define SIMPTCP_INVALID_PORT    0u

/* Exact Chargen constants from simptcp.c (lines 1766-1772) */
#define CHARGEN_LINE_LENGTH      72u
#define CHARGEN_REAL_LINE_LENGTH (CHARGEN_LINE_LENGTH + 2u) /* 74 */
#define CHARGEN_MIN_CHAR         32u /* ' ' */
#define CHARGEN_MAX_CHAR         126u /* '~' */
#define CHARGEN_DIFFERENCE       (CHARGEN_MAX_CHAR - CHARGEN_MIN_CHAR) /* 94 */
#define CHARGEN_LINE_COUNT       CHARGEN_DIFFERENCE /* 94 */
#define CHARGEN_BUFFER_LENGTH    (CHARGEN_REAL_LINE_LENGTH * CHARGEN_LINE_COUNT) /* 6956 */

/* Service IDs matching RegistryBooleans[] order in simptcp.c */
#define SVC_TCP_ECHO            0u
#define SVC_UDP_ECHO            1u
#define SVC_TCP_DISCARD         2u
#define SVC_UDP_DISCARD         3u
#define SVC_TCP_CHARGEN         4u
#define SVC_UDP_CHARGEN         5u
#define SVC_TCP_DAYTIME         6u
#define SVC_UDP_DAYTIME         7u
#define SVC_TCP_QOTD            8u
#define SVC_UDP_QOTD            9u

#define SVC_ENABLE_ALL_MASK     0x3FFu
#define SIMPTCP_NONE            0xFFFFFFFFu

/* Service status values (Win32 SCM) */
#define SERVICE_STOPPED          1u
#define SERVICE_START_PENDING    2u
#define SERVICE_STOP_PENDING     3u
#define SERVICE_RUNNING          4u
#define SERVICE_CONTINUE_PENDING 5u
#define SERVICE_PAUSE_PENDING    6u
#define SERVICE_PAUSED           7u

/* Service control codes (ControlResponse in simptcp.c) */
#define SERVICE_CONTROL_STOP        1u
#define SERVICE_CONTROL_PAUSE       2u
#define SERVICE_CONTROL_CONTINUE    3u
#define SERVICE_CONTROL_INTERROGATE 4u

/* QOTD static staging capacities */
#define QOTD_RAW_CAP            4096u
#define QOTD_MAX_QUOTES         128u
#define QOTD_OUT_CAP            4096u

/* Daytime buffer capacity (small enough to stay compact, >= formatted line) */
#define DAYTIME_BUF_CAP         128u

/* Constant query IDs for simptcp2_get_const */
#define CONST_NUM_SERVICES       0u
#define CONST_NUM_FAMILIES       1u
#define CONST_LISTEN_BACKLOG     2u
#define CONST_MAX_TCP_CLIENTS    3u
#define CONST_MAX_IDLE_TICKS     4u
#define CONST_SELECT_TIMEOUT     5u
#define CONST_IO_BUFFER_DEFAULT  6u
#define CONST_IO_BUFFER_REG      7u
#define CONST_MAX_UDP_CHARGEN    8u
#define CONST_MAX_DATE_BUFFER    9u
#define CONST_IPPORT_RESERVED    10u
#define CONST_CHARGEN_LINE_LEN   11u
#define CONST_CHARGEN_REAL_LEN   12u
#define CONST_CHARGEN_MIN_CHAR   13u
#define CONST_CHARGEN_MAX_CHAR   14u
#define CONST_CHARGEN_DIFF       15u
#define CONST_CHARGEN_LINE_COUNT 16u
#define CONST_CHARGEN_BUF_LEN    17u

/* ------------------------------------------------------------------ */
/* Static tables from simptcp.c (Months[], Days[])                    */
/* ------------------------------------------------------------------ */

static const char *const g_months[12] = {
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December"
};

static const char *const g_days[7] = {
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday"
};

static const uint32_t g_svc_ports[NUM_SERVICES] = {
    SIMPTCP_PORT_ECHO,    /* SVC_TCP_ECHO */
    SIMPTCP_PORT_ECHO,    /* SVC_UDP_ECHO */
    SIMPTCP_PORT_DISCARD, /* SVC_TCP_DISCARD */
    SIMPTCP_PORT_DISCARD, /* SVC_UDP_DISCARD */
    SIMPTCP_PORT_CHARGEN, /* SVC_TCP_CHARGEN */
    SIMPTCP_PORT_CHARGEN, /* SVC_UDP_CHARGEN */
    SIMPTCP_PORT_DAYTIME, /* SVC_TCP_DAYTIME */
    SIMPTCP_PORT_DAYTIME, /* SVC_UDP_DAYTIME */
    SIMPTCP_PORT_QOTD,    /* SVC_TCP_QOTD */
    SIMPTCP_PORT_QOTD     /* SVC_UDP_QOTD */
};

/* ------------------------------------------------------------------ */
/* Static state and buffers (no dynamic heap, minimal stack usage)    */
/* ------------------------------------------------------------------ */

struct qotd_entry {
    uint32_t offset;
    uint32_t length;
};

struct client_slot {
    uint32_t in_use;
    uint32_t port;
};

struct svc_stat {
    uint32_t requests;
    uint32_t dropped;
    uint32_t bytes_in;
    uint32_t bytes_out;
};

static uint32_t g_state = SERVICE_STOPPED;
static uint32_t g_enable_mask = SVC_ENABLE_ALL_MASK;
static uint32_t g_max_tcp_clients = MAX_TCP_CLIENTS_REG;
static uint32_t g_max_idle_ticks = MAX_IDLE_TICKS_DEFAULT;
static uint32_t g_select_timeout = SELECT_TIMEOUT_DEFAULT;
static uint32_t g_io_buffer_size = IO_BUFFER_SIZE_DEFAULT;
static uint32_t g_chargen_ready = 0u;
static uint32_t g_rng_state = 1u;

static uint8_t g_chargen_buf[CHARGEN_BUFFER_LENGTH];
static uint8_t g_chargen_line_buf[CHARGEN_REAL_LINE_LENGTH + 1u];

static uint8_t g_daytime_buf[DAYTIME_BUF_CAP];
static uint32_t g_daytime_len = 0u;

static uint8_t g_qotd_raw[QOTD_RAW_CAP];
static struct qotd_entry g_qotd_entries[QOTD_MAX_QUOTES];
static uint32_t g_qotd_count = 0u;
static uint8_t g_qotd_out[QOTD_OUT_CAP];
static uint32_t g_qotd_out_len = 0u;

static uint8_t g_io_buf[IO_BUFFER_SIZE_REG];

static struct client_slot g_clients[MAX_TCP_CLIENTS_CAP];
static uint32_t g_client_count = 0u;

static struct svc_stat g_stats[NUM_SERVICES];

/* ------------------------------------------------------------------ */
/* Internal freestanding helpers                                      */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    volatile uint8_t *p = dst;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    volatile uint8_t *d = dst;
    for (i = 0u; i < len; i++) {
        d[i] = src[i];
    }
}

static uint32_t append_str(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    while (*s != '\0' && pos < cap) {
        dst[pos++] = (uint8_t)(*s++);
    }
    return pos;
}

static uint32_t append_u32_pad(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t val, uint32_t min_digits) {
    uint8_t tmp[10];
    uint32_t n = 0u;
    if (val == 0u) {
        tmp[n++] = (uint8_t)'0';
    } else {
        while (val > 0u && n < 10u) {
            tmp[n++] = (uint8_t)('0' + (val % 10u));
            val /= 10u;
        }
    }
    while (n < min_digits && pos < cap) {
        dst[pos++] = (uint8_t)'0';
        min_digits--;
    }
    while (n > 0u && pos < cap) {
        dst[pos++] = tmp[--n];
    }
    return pos;
}

/* Deterministic MSVC-compatible LCG (rand() returns 0..32767) */
static uint32_t simp_rand(uint32_t seed_override) {
    uint32_t s = seed_override != 0u ? seed_override : g_rng_state;
    s = s * 214013u + 2531011u;
    g_rng_state = s;
    return (s >> 16u) & 0x7FFFu;
}

static uint32_t is_udp_service(uint32_t svc_id) {
    return (svc_id & 1u);
}

/* ------------------------------------------------------------------ */
/* Exported lifecycle and configuration API                           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t simptcp2_init(void) {
    uint32_t i;
    g_state = SERVICE_RUNNING;
    g_enable_mask = SVC_ENABLE_ALL_MASK;
    g_max_tcp_clients = MAX_TCP_CLIENTS_REG;
    g_max_idle_ticks = MAX_IDLE_TICKS_DEFAULT;
    g_select_timeout = SELECT_TIMEOUT_DEFAULT;
    g_io_buffer_size = IO_BUFFER_SIZE_DEFAULT;
    g_rng_state = 1u;
    g_daytime_len = 0u;
    g_qotd_count = 0u;
    g_qotd_out_len = 0u;
    g_client_count = 0u;

    for (i = 0u; i < MAX_TCP_CLIENTS_CAP; i++) {
        g_clients[i].in_use = 0u;
        g_clients[i].port = 0u;
    }
    for (i = 0u; i < NUM_SERVICES; i++) {
        g_stats[i].requests = 0u;
        g_stats[i].dropped = 0u;
        g_stats[i].bytes_in = 0u;
        g_stats[i].bytes_out = 0u;
    }
    zero_bytes(g_daytime_buf, DAYTIME_BUF_CAP);
    zero_bytes(g_qotd_out, QOTD_OUT_CAP);
    g_chargen_ready = 0u;
    return 0u;
}

WASM_EXPORT uint32_t simptcp2_reset_stats(void) {
    uint32_t i;
    for (i = 0u; i < NUM_SERVICES; i++) {
        g_stats[i].requests = 0u;
        g_stats[i].dropped = 0u;
        g_stats[i].bytes_in = 0u;
        g_stats[i].bytes_out = 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t simptcp2_control(uint32_t op_code) {
    switch (op_code) {
        case SERVICE_CONTROL_STOP:
            g_state = SERVICE_STOPPED;
            break;
        case SERVICE_CONTROL_PAUSE:
            if (g_state == SERVICE_RUNNING) {
                g_state = SERVICE_PAUSED;
            }
            break;
        case SERVICE_CONTROL_CONTINUE:
            if (g_state == SERVICE_PAUSED) {
                g_state = SERVICE_RUNNING;
            }
            break;
        case SERVICE_CONTROL_INTERROGATE:
            break;
        default:
            return 1u;
    }
    return g_state;
}

WASM_EXPORT uint32_t simptcp2_get_state(void) {
    return g_state;
}

WASM_EXPORT uint32_t simptcp2_set_enable_mask(uint32_t mask) {
    g_enable_mask = mask & SVC_ENABLE_ALL_MASK;
    return g_enable_mask;
}

WASM_EXPORT uint32_t simptcp2_get_enable_mask(void) {
    return g_enable_mask;
}

WASM_EXPORT uint32_t simptcp2_is_service_enabled(uint32_t svc_id) {
    if (svc_id >= NUM_SERVICES) {
        return 0u;
    }
    return (g_enable_mask >> svc_id) & 1u;
}

WASM_EXPORT uint32_t simptcp2_set_service_enabled(uint32_t svc_id, uint32_t enabled) {
    if (svc_id >= NUM_SERVICES) {
        return SIMPTCP_NONE;
    }
    if (enabled != 0u) {
        g_enable_mask |= (1u << svc_id);
    } else {
        g_enable_mask &= ~(1u << svc_id);
    }
    return g_enable_mask;
}

WASM_EXPORT uint32_t simptcp2_set_limits(
    uint32_t max_clients,
    uint32_t max_idle_ticks,
    uint32_t select_timeout,
    uint32_t io_buf_size
) {
    if (max_clients == 0u) {
        max_clients = MAX_TCP_CLIENTS_REG;
    }
    if (max_clients > MAX_TCP_CLIENTS_CAP) {
        max_clients = MAX_TCP_CLIENTS_CAP;
    }
    if (io_buf_size == 0u) {
        io_buf_size = IO_BUFFER_SIZE_DEFAULT;
    }
    if (io_buf_size > IO_BUFFER_SIZE_REG) {
        io_buf_size = IO_BUFFER_SIZE_REG;
    }
    g_max_tcp_clients = max_clients;
    g_max_idle_ticks = max_idle_ticks;
    g_select_timeout = select_timeout;
    g_io_buffer_size = io_buf_size;
    return 0u;
}

WASM_EXPORT uint32_t simptcp2_get_max_clients(void) {
    return g_max_tcp_clients;
}

WASM_EXPORT uint32_t simptcp2_get_max_idle_ticks(void) {
    return g_max_idle_ticks;
}

WASM_EXPORT uint32_t simptcp2_get_select_timeout(void) {
    return g_select_timeout;
}

WASM_EXPORT uint32_t simptcp2_get_io_buffer_size(void) {
    return g_io_buffer_size;
}

/* ------------------------------------------------------------------ */
/* RFC 862-868 / rfc1700.txt port classifiers                         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t simptcp2_get_service_port(uint32_t svc_id) {
    if (svc_id >= NUM_SERVICES) {
        return SIMPTCP_INVALID_PORT;
    }
    return g_svc_ports[svc_id];
}

WASM_EXPORT uint32_t simptcp2_classify_port(uint32_t port, uint32_t is_udp) {
    uint32_t u = is_udp != 0u ? 1u : 0u;
    switch (port) {
        case SIMPTCP_PORT_ECHO:
            return u ? SVC_UDP_ECHO : SVC_TCP_ECHO;
        case SIMPTCP_PORT_DISCARD:
            return u ? SVC_UDP_DISCARD : SVC_TCP_DISCARD;
        case SIMPTCP_PORT_CHARGEN:
            return u ? SVC_UDP_CHARGEN : SVC_TCP_CHARGEN;
        case SIMPTCP_PORT_DAYTIME:
            return u ? SVC_UDP_DAYTIME : SVC_TCP_DAYTIME;
        case SIMPTCP_PORT_QOTD:
            return u ? SVC_UDP_QOTD : SVC_TCP_QOTD;
        default:
            return SIMPTCP_NONE;
    }
}

/*
 * Matches simptcp.c UDP infinite-loop attack guard:
 *   if (ntohs(SS_PORT(&remoteAddr)) > IPPORT_RESERVED)
 */
WASM_EXPORT uint32_t simptcp2_is_udp_source_allowed(uint32_t src_port) {
    return src_port > IPPORT_RESERVED ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* Chargen (RFC 864) - InitializeChargen in simptcp.c                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t simptcp2_init_chargen(void) {
    uint32_t line;
    uint32_t start_char = 0u;
    uint32_t i;

    for (line = 0u; line < CHARGEN_LINE_COUNT; line++) {
        uint32_t base = line * CHARGEN_REAL_LINE_LENGTH;
        for (i = 0u; i < CHARGEN_LINE_LENGTH; i++) {
            g_chargen_buf[base + i] =
                (uint8_t)(((start_char + i) % CHARGEN_DIFFERENCE) + CHARGEN_MIN_CHAR);
        }
        g_chargen_buf[base + CHARGEN_LINE_LENGTH] = 0x0Du;      /* CR */
        g_chargen_buf[base + CHARGEN_LINE_LENGTH + 1u] = 0x0Au; /* LF */
        start_char++;
    }

    g_chargen_ready = 1u;
    return CHARGEN_BUFFER_LENGTH;
}

WASM_EXPORT uint32_t simptcp2_get_chargen_buf(void) {
    return (uint32_t)g_chargen_buf;
}

WASM_EXPORT uint32_t simptcp2_get_chargen_len(void) {
    return CHARGEN_BUFFER_LENGTH;
}

WASM_EXPORT uint32_t simptcp2_chargen_line(uint32_t line_idx) {
    uint32_t start_char = line_idx % CHARGEN_DIFFERENCE;
    uint32_t i;
    for (i = 0u; i < CHARGEN_LINE_LENGTH; i++) {
        g_chargen_line_buf[i] =
            (uint8_t)(((start_char + i) % CHARGEN_DIFFERENCE) + CHARGEN_MIN_CHAR);
    }
    g_chargen_line_buf[CHARGEN_LINE_LENGTH] = 0x0Du;
    g_chargen_line_buf[CHARGEN_LINE_LENGTH + 1u] = 0x0Au;
    g_chargen_line_buf[CHARGEN_LINE_LENGTH + 2u] = 0u;
    return (uint32_t)g_chargen_line_buf;
}

/*
 * Matches ProcessFamily() UDP Chargen length calculation:
 *   length = (rand() * MAX_UDP_CHARGEN_RESPONSE) / RAND_MAX;
 *   if (length > ChargenBufferSize) length = ChargenBufferSize;
 */
WASM_EXPORT uint32_t simptcp2_chargen_udp_response_len(uint32_t seed) {
    uint32_t r;
    uint32_t len;
    if (g_chargen_ready == 0u) {
        simptcp2_init_chargen();
    }
    r = simp_rand(seed);
    len = (r * MAX_UDP_CHARGEN_RESPONSE) / 32767u;
    if (len > CHARGEN_BUFFER_LENGTH) {
        len = CHARGEN_BUFFER_LENGTH;
    }
    return len;
}

/* ------------------------------------------------------------------ */
/* Daytime (RFC 867) - FormatDaytimeResponse, Months[], Days[]        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t simptcp2_format_daytime(
    uint32_t year,
    uint32_t month,
    uint32_t day,
    uint32_t dow,
    uint32_t hour,
    uint32_t minute,
    uint32_t second
) {
    uint32_t pos = 0u;
    uint32_t cap = DAYTIME_BUF_CAP - 1u;

    if (month < 1u || month > 12u || day < 1u || day > 31u ||
        dow > 6u || hour > 23u || minute > 59u || second > 59u) {
        g_daytime_buf[0] = 0u;
        g_daytime_len = 0u;
        return 0u;
    }

    /* Format: "HH:MM:SS Weekday, Month DD, YYYY\n" matching simptcp.c "%s %s\n" */
    pos = append_u32_pad(g_daytime_buf, pos, cap, hour, 2u);
    if (pos < cap) g_daytime_buf[pos++] = (uint8_t)':';
    pos = append_u32_pad(g_daytime_buf, pos, cap, minute, 2u);
    if (pos < cap) g_daytime_buf[pos++] = (uint8_t)':';
    pos = append_u32_pad(g_daytime_buf, pos, cap, second, 2u);
    if (pos < cap) g_daytime_buf[pos++] = (uint8_t)' ';
    pos = append_str(g_daytime_buf, pos, cap, g_days[dow]);
    pos = append_str(g_daytime_buf, pos, cap, ", ");
    pos = append_str(g_daytime_buf, pos, cap, g_months[month - 1u]);
    if (pos < cap) g_daytime_buf[pos++] = (uint8_t)' ';
    pos = append_u32_pad(g_daytime_buf, pos, cap, day, 1u);
    pos = append_str(g_daytime_buf, pos, cap, ", ");
    pos = append_u32_pad(g_daytime_buf, pos, cap, year, 4u);
    if (pos < cap) g_daytime_buf[pos++] = (uint8_t)'\n';
    g_daytime_buf[pos] = 0u;
    g_daytime_len = pos;
    return pos;
}

WASM_EXPORT uint32_t simptcp2_get_daytime_buf(void) {
    return (uint32_t)g_daytime_buf;
}

WASM_EXPORT uint32_t simptcp2_get_daytime_len(void) {
    return g_daytime_len;
}

/* ------------------------------------------------------------------ */
/* QOTD (RFC 865) - InitializeQotdQuotes, FormatQotdResponse          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t simptcp2_get_qotd_raw_buf(void) {
    return (uint32_t)g_qotd_raw;
}

WASM_EXPORT uint32_t simptcp2_get_qotd_raw_cap(void) {
    return QOTD_RAW_CAP;
}

/*
 * Parses '%'-delimited quotes buffer using NT 5.1 InitializeQotdQuotes logic:
 * skips quotes whose length is >= g_io_buffer_size.
 */
WASM_EXPORT uint32_t simptcp2_parse_qotd(uint32_t raw_len) {
    uint32_t i = 0u;
    uint32_t count = 0u;

    if (raw_len > QOTD_RAW_CAP) {
        raw_len = QOTD_RAW_CAP;
    }

    while (i < raw_len && count < QOTD_MAX_QUOTES) {
        uint32_t start = i;
        while (i < raw_len && g_qotd_raw[i] != (uint8_t)'%') {
            i++;
        }
        if (i >= raw_len) {
            break;
        }
        if (i > start) {
            uint32_t qlen = i - start;
            if (qlen < g_io_buffer_size && qlen < QOTD_OUT_CAP) {
                g_qotd_entries[count].offset = start;
                g_qotd_entries[count].length = qlen;
                count++;
            }
        }
        /* Skip '%' and optional CRLF matching "buffer += 2" after '%' */
        i++;
        if (i < raw_len && g_qotd_raw[i] == 0x0Du) {
            i++;
        }
        if (i < raw_len && g_qotd_raw[i] == 0x0Au) {
            i++;
        }
    }

    g_qotd_count = count;
    return count;
}

WASM_EXPORT uint32_t simptcp2_get_qotd_count(void) {
    return g_qotd_count;
}

WASM_EXPORT uint32_t simptcp2_select_qotd(uint32_t seed) {
    uint32_t idx;
    uint32_t r;
    uint32_t qlen;
    uint32_t off;

    if (g_qotd_count == 0u) {
        g_qotd_out[0] = 0u;
        g_qotd_out_len = 0u;
        return 0u;
    }

    if (g_qotd_count == 1u) {
        idx = 0u;
    } else {
        r = simp_rand(seed);
        idx = (r * (g_qotd_count - 1u)) / 32767u;
        if (idx >= g_qotd_count) {
            idx = g_qotd_count - 1u;
        }
    }

    off = g_qotd_entries[idx].offset;
    qlen = g_qotd_entries[idx].length;
    if (qlen >= QOTD_OUT_CAP) {
        qlen = QOTD_OUT_CAP - 1u;
    }
    copy_bytes(g_qotd_out, &g_qotd_raw[off], qlen);
    g_qotd_out[qlen] = 0u;
    g_qotd_out_len = qlen;
    return qlen;
}

WASM_EXPORT uint32_t simptcp2_get_qotd_out_buf(void) {
    return (uint32_t)g_qotd_out;
}

WASM_EXPORT uint32_t simptcp2_get_qotd_out_len(void) {
    return g_qotd_out_len;
}

/* ------------------------------------------------------------------ */
/* Shared IO buffer & request accounting (ProcessFamily)              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t simptcp2_get_io_buf(void) {
    return (uint32_t)g_io_buf;
}

WASM_EXPORT uint32_t simptcp2_get_io_cap(void) {
    return IO_BUFFER_SIZE_REG;
}

WASM_EXPORT uint32_t simptcp2_handle_request(
    uint32_t svc_id,
    uint32_t src_port,
    uint32_t payload_len,
    uint32_t seed
) {
    uint32_t out_len = 0u;

    if (svc_id >= NUM_SERVICES) {
        return SIMPTCP_NONE;
    }
    if (g_state != SERVICE_RUNNING || simptcp2_is_service_enabled(svc_id) == 0u) {
        g_stats[svc_id].dropped++;
        return SIMPTCP_NONE;
    }
    if (payload_len > g_io_buffer_size) {
        payload_len = g_io_buffer_size;
    }
    if (is_udp_service(svc_id) != 0u && svc_id != SVC_UDP_DISCARD) {
        if (src_port <= IPPORT_RESERVED) {
            g_stats[svc_id].dropped++;
            return SIMPTCP_NONE;
        }
    }

    switch (svc_id) {
        case SVC_TCP_ECHO:
        case SVC_UDP_ECHO:
            out_len = payload_len;
            break;
        case SVC_TCP_DISCARD:
        case SVC_UDP_DISCARD:
            out_len = 0u;
            break;
        case SVC_TCP_CHARGEN:
            if (g_chargen_ready == 0u) {
                simptcp2_init_chargen();
            }
            out_len = CHARGEN_BUFFER_LENGTH;
            break;
        case SVC_UDP_CHARGEN:
            out_len = simptcp2_chargen_udp_response_len(seed);
            break;
        case SVC_TCP_DAYTIME:
        case SVC_UDP_DAYTIME:
            out_len = g_daytime_len;
            break;
        case SVC_TCP_QOTD:
        case SVC_UDP_QOTD:
            out_len = simptcp2_select_qotd(seed);
            break;
        default:
            return SIMPTCP_NONE;
    }

    g_stats[svc_id].requests++;
    g_stats[svc_id].bytes_in += payload_len;
    g_stats[svc_id].bytes_out += out_len;
    return out_len;
}

WASM_EXPORT uint32_t simptcp2_get_stat_requests(uint32_t svc_id) {
    return svc_id < NUM_SERVICES ? g_stats[svc_id].requests : 0u;
}

WASM_EXPORT uint32_t simptcp2_get_stat_dropped(uint32_t svc_id) {
    return svc_id < NUM_SERVICES ? g_stats[svc_id].dropped : 0u;
}

WASM_EXPORT uint32_t simptcp2_get_stat_bytes_in(uint32_t svc_id) {
    return svc_id < NUM_SERVICES ? g_stats[svc_id].bytes_in : 0u;
}

WASM_EXPORT uint32_t simptcp2_get_stat_bytes_out(uint32_t svc_id) {
    return svc_id < NUM_SERVICES ? g_stats[svc_id].bytes_out : 0u;
}

WASM_EXPORT uint32_t simptcp2_get_total_requests(void) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0u; i < NUM_SERVICES; i++) {
        total += g_stats[i].requests;
    }
    return total;
}

WASM_EXPORT uint32_t simptcp2_get_total_dropped(void) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0u; i < NUM_SERVICES; i++) {
        total += g_stats[i].dropped;
    }
    return total;
}

/* ------------------------------------------------------------------ */
/* TCP client slot tracking (AcceptTcpClient / DeleteTcpClient)       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t simptcp2_client_accept(uint32_t port) {
    uint32_t i;
    if (g_state != SERVICE_RUNNING) {
        return SIMPTCP_NONE;
    }
    if (g_client_count >= g_max_tcp_clients) {
        return SIMPTCP_NONE;
    }
    for (i = 0u; i < g_max_tcp_clients; i++) {
        if (g_clients[i].in_use == 0u) {
            g_clients[i].in_use = 1u;
            g_clients[i].port = port;
            g_client_count++;
            return i;
        }
    }
    return SIMPTCP_NONE;
}

WASM_EXPORT uint32_t simptcp2_client_close(uint32_t slot) {
    if (slot >= MAX_TCP_CLIENTS_CAP || g_clients[slot].in_use == 0u) {
        return 1u;
    }
    g_clients[slot].in_use = 0u;
    g_clients[slot].port = 0u;
    if (g_client_count > 0u) {
        g_client_count--;
    }
    return 0u;
}

WASM_EXPORT uint32_t simptcp2_client_count(void) {
    return g_client_count;
}

WASM_EXPORT uint32_t simptcp2_client_port(uint32_t slot) {
    if (slot >= MAX_TCP_CLIENTS_CAP || g_clients[slot].in_use == 0u) {
        return SIMPTCP_INVALID_PORT;
    }
    return g_clients[slot].port;
}

/* ------------------------------------------------------------------ */
/* Constants query                                                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t simptcp2_get_const(uint32_t id) {
    switch (id) {
        case CONST_NUM_SERVICES:       return NUM_SERVICES;
        case CONST_NUM_FAMILIES:       return NUM_FAMILIES;
        case CONST_LISTEN_BACKLOG:     return LISTEN_BACKLOG;
        case CONST_MAX_TCP_CLIENTS:    return MAX_TCP_CLIENTS_DEFAULT;
        case CONST_MAX_IDLE_TICKS:     return MAX_IDLE_TICKS_DEFAULT;
        case CONST_SELECT_TIMEOUT:     return SELECT_TIMEOUT_DEFAULT;
        case CONST_IO_BUFFER_DEFAULT:  return IO_BUFFER_SIZE_DEFAULT;
        case CONST_IO_BUFFER_REG:      return IO_BUFFER_SIZE_REG;
        case CONST_MAX_UDP_CHARGEN:    return MAX_UDP_CHARGEN_RESPONSE;
        case CONST_MAX_DATE_BUFFER:    return MAX_DATE_BUFFER_SIZE;
        case CONST_IPPORT_RESERVED:    return IPPORT_RESERVED;
        case CONST_CHARGEN_LINE_LEN:   return CHARGEN_LINE_LENGTH;
        case CONST_CHARGEN_REAL_LEN:   return CHARGEN_REAL_LINE_LENGTH;
        case CONST_CHARGEN_MIN_CHAR:   return CHARGEN_MIN_CHAR;
        case CONST_CHARGEN_MAX_CHAR:   return CHARGEN_MAX_CHAR;
        case CONST_CHARGEN_DIFF:       return CHARGEN_DIFFERENCE;
        case CONST_CHARGEN_LINE_COUNT: return CHARGEN_LINE_COUNT;
        case CONST_CHARGEN_BUF_LEN:    return CHARGEN_BUFFER_LENGTH;
        default:                       return SIMPTCP_NONE;
    }
}
