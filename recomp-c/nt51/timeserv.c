/*
 * NT 5.1 Cluster Time Service (timeserv.exe) standalone freestanding C port.
 *
 * Derived from NT 5.1 XPSP1 sources under:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/timeserv/
 *     inc/tsconfig.h   - Source types, period constants, tick/skew/error limits
 *     inc/exts.h       - ELEMENT, MATCHTABLE, shared globals and buffers
 *     timeserv/timeini.c  - INI config lookup, primary source list parsing
 *     timeserv/timenet.c  - Last secondary server name cache
 *     timeserv/timeserv.c - Service state machine, ComputeDelay, SetTimeNow,
 *                           SetTSTimeRes, CompensatedTime, YearFromMJD,
 *                           PutTime (NTP 1900 epoch), skew/interval scheduling
 *
 * Standalone freestanding C targeting wasm32-unknown-unknown:
 *   - No heap, no libc, no imports, no memcpy/memset struct copies.
 *   - Static buffers and byte loops only.
 *   - Avoids 64-bit integer multiplies that emit __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * Constants from inc/tsconfig.h
 * ------------------------------------------------------------------------- */
#define MAXTYPE         32U
#define NZ              31U
#define RCC             30U
#define CMOS            29U
#define TTPC16          28U
#define PC03XT          27U
#define TTK             26U
#define TTTL3           25U
#define MOBATIME        24U
#define PCLTC           23U
#define AECBOX          22U
#define AMDAT           21U
#define HP              19U
#define ATOMIC          18U
#define NMEA            17U
#define SPECTRACOM      16U
#define BC630AT         15U
#define NTP             14U
#define MOTOROLA        13U
#define ROCKWELL        12U
#define TRIMBLE         11U
#define EUROPE          10U
#define COMPUTIME       9U
#define NRCBBC          8U
#define BC620AT         7U
#define GC1001          6U
#define GC1000          5U
#define USNO            4U
#define NISTACTS        3U
#define INTERNET        2U
#define PRIMARY         1U
#define SECONDARY       0U
#define DEFAULT_TYPE    0xFFFFU

#define SERVICE         1U
#define ANALYSIS        2U

#define CLUSTER_PERIOD       0xFFFCU
#define WEEKLY_PERIOD        0xFFFDU
#define TRIDAILY_PERIOD      0xFFFEU
#define BIDAILY_PERIOD       0xFFFFU
#define SPECIAL_PERIOD_FLOOR 0xFFFCU

#define JITTER_LIMIT          50U
#define SKEWHISTORYSIZE       3U
#define MAX_THREADS_IN_SERVER 8U

#define SECOND_TICKS         1000U
#define MINUTE_TICKS         (60U * SECOND_TICKS)
#define HOUR_TICKS           (60U * MINUTE_TICKS)
#define DAY_TICKS            (24U * HOUR_TICKS)
#define MAXBACKSLEW          (3U * MINUTE_TICKS)
#define CLUSTERSHORTINTERVAL (45U * MINUTE_TICKS)
#define CLUSTERLONGHOURS     8U
#define CLUSTERLONGINTERVAL  (CLUSTERLONGHOURS * HOUR_TICKS)

#define ERRORPART            7U
#define ERRORMINIMUM(x)      ((x) * 2U * ERRORPART)
#define MAXSKEWCORRECT       30000U
#define MAXERRORTOALLOW      500U

/* -------------------------------------------------------------------------
 * Constants from timeserv/timeserv.c
 * ------------------------------------------------------------------------- */
#define TA_DONT         0x01U
#define TA_SAVE         0x02U
#define TA_SET          0x04U
#define TA_ANAL         0x08U
#define TA_NOBACK       0x10U

#define CDREASON_INIT    1U
#define CDREASON_TRY     2U
#define CDREASON_FAIL    3U
#define CDREASON_GETTIME 4U
#define CDREASON_DELAY   5U
#define CDTYPE_LM        1U

#define BAD_VALUE       (-2)
#define TIMED_OUT       (-3)
#define CYCLE           10U

#define DEFAULT_ADJ     100144U
#define DEFAULT_INCR    100144U

/* NT FILETIME offset to NTP 1900-01-01 epoch (li1900 in timeserv.c) */
#define LI1900_LOW      0xFDE04000U
#define LI1900_HIGH     0x014F373BU

/* Win32 SCM service states and control codes */
#define SERVICE_STOPPED          1U
#define SERVICE_START_PENDING    2U
#define SERVICE_STOP_PENDING     3U
#define SERVICE_RUNNING          4U
#define SERVICE_CONTINUE_PENDING 5U
#define SERVICE_PAUSE_PENDING    6U
#define SERVICE_PAUSED           7U

#define SERVICE_CONTROL_STOP        1U
#define SERVICE_CONTROL_PAUSE       2U
#define SERVICE_CONTROL_CONTINUE    3U
#define SERVICE_CONTROL_INTERROGATE 4U

#define SERVICE_ACCEPT_STOP           0x00000001U
#define SERVICE_ACCEPT_PAUSE_CONTINUE 0x00000002U
#define SERVICE_WIN32_OWN_PROCESS     0x00000010U

/* Event / diagnostic result codes mirroring MSG_* checks in timeserv.c */
#define TS_EVT_NONE             0U
#define TS_EVT_TIMESET_SMALL    1U
#define TS_EVT_TIMESET_LARGE    2U
#define TS_EVT_TOOEARLY         3U
#define TS_EVT_TOOBIG           4U
#define TS_EVT_LEAP             5U
#define TS_EVT_TOO_MUCH_SKEW    6U
#define TS_EVT_CHANGE           7U
#define TS_EVT_LONG_TIME        8U
#define TS_EVT_DELAY_FAIL       9U
#define TS_EVT_PRIMARY_FAILED   10U
#define TS_EVT_SECONDARY_FAILED 11U
#define TS_EVT_STOPPED          12U

/* NTP / SNTP packet constants (48-byte header, RFC 1305 / RFC 2030) */
#define NTP_PACKET_SIZE         48U
#define RFC868_PACKET_SIZE      4U

/* Return codes for apply_clock_error */
#define TS_APPLY_OK             0U
#define TS_APPLY_TOO_BIG        1U
#define TS_APPLY_SET_TIME       2U
#define TS_APPLY_BACKSLEW       4U
#define TS_APPLY_LEAP_ADJ       8U
#define TS_APPLY_BAD_SKEW       16U
#define TS_APPLY_ADJ_CHANGED    32U
#define TS_APPLY_RESTART_ANAL   64U
#define TS_APPLY_FORCE_RETRY    128U

/* Static buffer limits */
#define TS_MAX_PRIMARIES        14U
#define TS_PRIMARY_BUF_SIZE     512U
#define TS_DOMAIN_BUF_SIZE      64U
#define TS_SERVER_BUF_SIZE      64U
#define TS_SCRATCH_SIZE         1024U

#define TS_NETWORK_TYPE(t) (((t) == NTP) || ((t) == PRIMARY) || ((t) == SECONDARY))
#define TS_LEGAL_TYPE(t)   ((t) < MAXTYPE)

/* -------------------------------------------------------------------------
 * Minimal freestanding byte/string helpers (no libc, no builtins)
 * ------------------------------------------------------------------------- */
static void ts_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static uint32_t ts_copy_str(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_max) {
    uint32_t i = 0;
    if (dst_cap == 0) {
        return 0;
    }
    while (i + 1U < dst_cap && i < src_max && src[i] != 0) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
    return i;
}

static uint8_t ts_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32U);
    }
    return c;
}

static int32_t ts_str_icmp(const uint8_t *a, const char *b) {
    uint32_t i = 0;
    while (a[i] != 0 && b[i] != '\0') {
        uint8_t ca = ts_lower(a[i]);
        uint8_t cb = ts_lower((uint8_t)b[i]);
        if (ca != cb) {
            return (int32_t)ca - (int32_t)cb;
        }
        i++;
    }
    return (int32_t)ts_lower(a[i]) - (int32_t)ts_lower((uint8_t)b[i]);
}

static uint32_t ts_parse_u32(const uint8_t *s, uint32_t max_len) {
    uint32_t val = 0;
    uint32_t i = 0;
    while (i < max_len && (s[i] == ' ' || s[i] == '\t')) {
        i++;
    }
    while (i < max_len && s[i] >= '0' && s[i] <= '9') {
        val = val * 10U + (uint32_t)(s[i] - '0');
        i++;
    }
    return val;
}

static void ts_write_be32(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)((v >> 24) & 0xFFU);
    dst[1] = (uint8_t)((v >> 16) & 0xFFU);
    dst[2] = (uint8_t)((v >> 8) & 0xFFU);
    dst[3] = (uint8_t)(v & 0xFFU);
}

static uint32_t ts_read_be32(const uint8_t *src) {
    return ((uint32_t)src[0] << 24) |
           ((uint32_t)src[1] << 16) |
           ((uint32_t)src[2] << 8)  |
           ((uint32_t)src[3]);
}

static int32_t ts_abs_i32(int32_t v) {
    return (v < 0) ? -v : v;
}

/* -------------------------------------------------------------------------
 * Static match tables from timeserv/timeserv.c
 * ------------------------------------------------------------------------- */
typedef struct {
    const char *key;
    uint32_t value;
} TsElement;

static const TsElement k_yesno[] = {
    { "No",  0U },
    { "Yes", 1U }
};

static const TsElement k_mode[] = {
    { "Service",  SERVICE },
    { "Analysis", ANALYSIS }
};

static const TsElement k_type[] = {
    { "Default",   DEFAULT_TYPE },
    { "Secondary", SECONDARY },
    { "Primary",   PRIMARY }
};

static const TsElement k_period[] = {
    { "SpecialSkew", CLUSTER_PERIOD },
    { "Weekly",      WEEKLY_PERIOD },
    { "Tridaily",    TRIDAILY_PERIOD },
    { "BiDaily",     BIDAILY_PERIOD }
};

/* -------------------------------------------------------------------------
 * Global service state (static, no heap)
 * ------------------------------------------------------------------------- */
typedef struct {
    /* Config from timeini.c / registry */
    uint32_t mode;
    uint32_t logging;
    uint32_t type;
    uint32_t org_type;
    uint32_t period;
    uint32_t tasync;
    uint32_t timesource;
    uint32_t f_rand;

    /* Clock adjustment & skew tracking from timeserv.c */
    uint32_t adj;
    uint32_t incr;
    uint32_t incr2;
    uint32_t b_adj;
    uint32_t b_time;
    uint32_t ts_time_res_ms;
    uint32_t l_ts_time_res;
    uint32_t samples;
    uint32_t iskewx;
    uint32_t lost_interval;
    uint32_t interval;
    uint32_t sleepy;
    int32_t  last_clock_error;
    int32_t  last_skew_ms_per_day;
    uint32_t last_event;

    /* Flags */
    uint32_t f_network_synch;
    uint32_t f_adj_forced_on;
    uint32_t firstpass;
    uint32_t f_been_there;
    uint32_t f_time_failed;
    uint32_t bigskew;
    uint32_t current_primary;

    /* SCM status (SERVICE_STATUS fields) */
    uint32_t svc_state;
    uint32_t svc_type;
    uint32_t svc_controls_accepted;
    uint32_t svc_exit_code;
    uint32_t svc_checkpoint;
    uint32_t svc_wait_hint;
    uint32_t worker_running;

    /* Primary source list (timeini.c / exts.h: primarysourcearray[14]) */
    uint32_t primary_count;
    uint32_t primary_offsets[TS_MAX_PRIMARIES];
    uint8_t  primary_buf[TS_PRIMARY_BUF_SIZE];

    /* Secondary domain & last server cache (timenet.c) */
    uint8_t  secondary_domain[TS_DOMAIN_BUF_SIZE];
    uint8_t  last_server[TS_SERVER_BUF_SIZE];
    uint32_t has_last_server;

    /* Shared scratch buffer for JS <-> WASM string/packet exchange */
    uint8_t  scratch[TS_SCRATCH_SIZE];
} TsState;

static TsState g_ts;

/* -------------------------------------------------------------------------
 * Internal helpers mirroring timeserv.c
 * ------------------------------------------------------------------------- */
static void ts_internal_set_res(uint32_t adj_val) {
    /* Mirrors SetTSTimeRes: flTSTimeRes = adj/10000.0 + 0.5; lTSTimeRes = ERRORMINIMUM(res) */
    uint32_t res_ms = (adj_val + 5000U) / 10000U;
    g_ts.ts_time_res_ms = res_ms;
    g_ts.l_ts_time_res = ERRORMINIMUM(res_ms);
}

static uint32_t ts_lookup_table(const TsElement *tbl, uint32_t count, const uint8_t *name, uint32_t fallback) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        if (ts_str_icmp(name, tbl[i].key) == 0) {
            return tbl[i].value;
        }
    }
    return fallback;
}

static uint32_t ts_internal_schedule(uint32_t period_val, uint32_t iskewx_val) {
    switch (period_val) {
        case BIDAILY_PERIOD:
            return DAY_TICKS * 2U;
        case TRIDAILY_PERIOD:
            return DAY_TICKS * 3U;
        case WEEKLY_PERIOD:
            return DAY_TICKS * 7U;
        case CLUSTER_PERIOD:
            return (iskewx_val < SKEWHISTORYSIZE) ? CLUSTERSHORTINTERVAL : CLUSTERLONGINTERVAL;
        default:
            if (period_val != 0U) {
                return DAY_TICKS / period_val;
            }
            return CLUSTERLONGINTERVAL;
    }
}

/* -------------------------------------------------------------------------
 * Exported memory accessor for freestanding JS interop
 * ------------------------------------------------------------------------- */
EXPORT uint32_t ts_get_scratch_ptr(void) {
    return (uint32_t)(&g_ts.scratch[0]);
}

EXPORT uint32_t ts_get_scratch_size(void) {
    return TS_SCRATCH_SIZE;
}

/* -------------------------------------------------------------------------
 * Initialization and config / INI validation (timeini.c, timeserv.c)
 * ------------------------------------------------------------------------- */
EXPORT void ts_reset(void) {
    ts_zero_bytes((uint8_t *)&g_ts, (uint32_t)sizeof(g_ts));
    g_ts.mode = SERVICE;
    g_ts.logging = 0U;
    g_ts.org_type = DEFAULT_TYPE;
    g_ts.type = DEFAULT_TYPE;
    g_ts.period = CLUSTER_PERIOD;
    g_ts.tasync = TA_SAVE | TA_ANAL;
    g_ts.timesource = 0U;
    g_ts.f_rand = 1U;
    g_ts.adj = DEFAULT_ADJ;
    g_ts.incr = DEFAULT_INCR;
    g_ts.incr2 = DEFAULT_INCR / 2U;
    g_ts.f_network_synch = 1U;
    g_ts.firstpass = 1U;
    g_ts.interval = CLUSTERSHORTINTERVAL;
    g_ts.sleepy = CLUSTERSHORTINTERVAL - 40U;
    g_ts.svc_type = SERVICE_WIN32_OWN_PROCESS;
    g_ts.svc_state = SERVICE_STOPPED;
    ts_internal_set_res(g_ts.adj);

    /* Default primary source "\\TIMESOURCE" from timeserv.c */
    g_ts.primary_count = 1U;
    g_ts.primary_offsets[0] = 0U;
    ts_copy_str(g_ts.primary_buf, TS_PRIMARY_BUF_SIZE, (const uint8_t *)"\\\\TIMESOURCE", 16U);
}

EXPORT uint32_t ts_is_legal_type(uint32_t type_id) {
    return TS_LEGAL_TYPE(type_id) ? 1U : 0U;
}

EXPORT uint32_t ts_is_network_type(uint32_t type_id) {
    return TS_NETWORK_TYPE(type_id) ? 1U : 0U;
}

EXPORT uint32_t ts_find_type_by_name(uint32_t name_ptr) {
    const uint8_t *s = (const uint8_t *)name_ptr;
    if (name_ptr == 0U) {
        return DEFAULT_TYPE;
    }
    return ts_lookup_table(k_type, 3U, s, DEFAULT_TYPE);
}

EXPORT uint32_t ts_find_period_by_name(uint32_t name_ptr) {
    const uint8_t *s = (const uint8_t *)name_ptr;
    if (name_ptr == 0U) {
        return 0U;
    }
    return ts_lookup_table(k_period, 4U, s, 0U);
}

EXPORT uint32_t ts_find_mode_by_name(uint32_t name_ptr) {
    const uint8_t *s = (const uint8_t *)name_ptr;
    if (name_ptr == 0U) {
        return SERVICE;
    }
    return ts_lookup_table(k_mode, 2U, s, SERVICE);
}

EXPORT uint32_t ts_find_yesno_by_name(uint32_t name_ptr) {
    const uint8_t *s = (const uint8_t *)name_ptr;
    if (name_ptr == 0U) {
        return 0U;
    }
    return ts_lookup_table(k_yesno, 2U, s, 0U);
}

EXPORT uint32_t ts_find_period_name(uint32_t period_id, uint32_t out_ptr, uint32_t out_cap) {
    uint32_t idx;
    if (out_ptr == 0U || out_cap == 0U || period_id < SPECIAL_PERIOD_FLOOR || period_id > BIDAILY_PERIOD) {
        return 0U;
    }
    idx = period_id - SPECIAL_PERIOD_FLOOR;
    return ts_copy_str((uint8_t *)out_ptr, out_cap, (const uint8_t *)k_period[idx].key, 32U);
}

EXPORT uint32_t ts_find_type_name(uint32_t type_id, uint32_t out_ptr, uint32_t out_cap) {
    uint32_t i;
    if (out_ptr == 0U || out_cap == 0U) {
        return 0U;
    }
    for (i = 0; i < 3U; i++) {
        if (k_type[i].value == type_id) {
            return ts_copy_str((uint8_t *)out_ptr, out_cap, (const uint8_t *)k_type[i].key, 32U);
        }
    }
    return ts_copy_str((uint8_t *)out_ptr, out_cap, (const uint8_t *)k_type[0].key, 32U);
}

EXPORT uint32_t ts_parse_primary_sources(uint32_t list_ptr, uint32_t list_len) {
    /* Mirrors SuckIniFile() semicolon split in timeini.c (max 14 entries) */
    const uint8_t *src = (const uint8_t *)list_ptr;
    uint32_t i = 0;
    uint32_t out = 0;
    uint32_t start = 0;

    if (list_ptr == 0U || list_len == 0U) {
        g_ts.primary_count = 0U;
        return 0U;
    }

    g_ts.primary_count = 0U;
    while (i <= list_len && g_ts.primary_count < TS_MAX_PRIMARIES && out + 1U < TS_PRIMARY_BUF_SIZE) {
        uint8_t ch = (i < list_len) ? src[i] : 0U;
        if (ch == (uint8_t)';' || ch == 0U) {
            if (out > start) {
                g_ts.primary_buf[out++] = 0U;
                g_ts.primary_offsets[g_ts.primary_count++] = start;
                start = out;
            }
            if (ch == 0U) {
                break;
            }
        } else {
            g_ts.primary_buf[out++] = ch;
        }
        i++;
    }
    return g_ts.primary_count;
}

EXPORT uint32_t ts_get_primary_source(uint32_t index, uint32_t out_ptr, uint32_t out_cap) {
    if (index >= g_ts.primary_count || out_ptr == 0U || out_cap == 0U) {
        return 0U;
    }
    return ts_copy_str((uint8_t *)out_ptr,
                       out_cap,
                       &g_ts.primary_buf[g_ts.primary_offsets[index]],
                       TS_PRIMARY_BUF_SIZE - g_ts.primary_offsets[index]);
}

EXPORT uint32_t ts_apply_config(uint32_t type_id, uint32_t mode_val, uint32_t period_val, uint32_t tasync_val, uint32_t logging_val) {
    /* Mirrors worker_thread() config normalization in timeserv.c */
    g_ts.mode = (mode_val == ANALYSIS) ? ANALYSIS : SERVICE;
    g_ts.logging = logging_val ? 1U : 0U;
    g_ts.org_type = TS_LEGAL_TYPE(type_id) ? type_id : DEFAULT_TYPE;
    g_ts.type = g_ts.org_type;
    g_ts.f_network_synch = (TS_NETWORK_TYPE(g_ts.org_type) || g_ts.org_type == DEFAULT_TYPE) ? 1U : 0U;

    if (period_val == 0U) {
        if (g_ts.type == DEFAULT_TYPE) {
            period_val = CLUSTER_PERIOD;
        } else if (g_ts.type == PRIMARY || g_ts.type == SECONDARY) {
            period_val = 3U; /* every 8-hour shift */
        }
    }
    g_ts.period = period_val;

    if (g_ts.period == CLUSTER_PERIOD && tasync_val == 0U) {
        tasync_val = TA_SAVE | TA_ANAL;
    }
    g_ts.tasync = tasync_val;
    g_ts.interval = ts_internal_schedule(g_ts.period, g_ts.iskewx);
    g_ts.sleepy = (g_ts.interval > 40U) ? (g_ts.interval - 40U) : 0U;
    return g_ts.period;
}

EXPORT uint32_t ts_parse_ini_line(uint32_t line_ptr, uint32_t line_len) {
    /* Parses one "Key=Value" line from [timeserv] section of timeserv.ini */
    const uint8_t *line = (const uint8_t *)line_ptr;
    uint8_t key[32];
    uint8_t val[128];
    uint32_t i = 0;
    uint32_t klen = 0;
    uint32_t vlen = 0;

    if (line_ptr == 0U || line_len == 0U) {
        return 0U;
    }
    while (i < line_len && (line[i] == ' ' || line[i] == '\t')) {
        i++;
    }
    if (i >= line_len || line[i] == ';' || line[i] == '[' || line[i] == '#') {
        return 0U;
    }
    while (i < line_len && line[i] != '=' && line[i] != ' ' && line[i] != '\t' && klen + 1U < sizeof(key)) {
        key[klen++] = line[i++];
    }
    key[klen] = 0U;
    while (i < line_len && line[i] != '=') {
        i++;
    }
    if (i >= line_len) {
        return 0U;
    }
    i++; /* skip '=' */
    while (i < line_len && (line[i] == ' ' || line[i] == '\t')) {
        i++;
    }
    while (i < line_len && line[i] != '\r' && line[i] != '\n' && vlen + 1U < sizeof(val)) {
        val[vlen++] = line[i++];
    }
    while (vlen > 0U && (val[vlen - 1U] == ' ' || val[vlen - 1U] == '\t')) {
        vlen--;
    }
    val[vlen] = 0U;

    if (ts_str_icmp(key, "Mode") == 0) {
        g_ts.mode = ts_lookup_table(k_mode, 2U, val, SERVICE);
        return 1U;
    }
    if (ts_str_icmp(key, "Log") == 0) {
        g_ts.logging = ts_lookup_table(k_yesno, 2U, val, 0U);
        return 1U;
    }
    if (ts_str_icmp(key, "TimeSource") == 0) {
        g_ts.timesource = ts_lookup_table(k_yesno, 2U, val, 0U);
        return 1U;
    }
    if (ts_str_icmp(key, "RandomPeriod") == 0) {
        g_ts.f_rand = ts_lookup_table(k_yesno, 2U, val, 0U);
        return 1U;
    }
    if (ts_str_icmp(key, "Type") == 0) {
        uint32_t t = ts_lookup_table(k_type, 3U, val, DEFAULT_TYPE);
        g_ts.org_type = t;
        g_ts.type = t;
        g_ts.f_network_synch = (TS_NETWORK_TYPE(t) || t == DEFAULT_TYPE) ? 1U : 0U;
        return 1U;
    }
    if (ts_str_icmp(key, "Period") == 0) {
        uint32_t p = ts_lookup_table(k_period, 4U, val, 0U);
        if (p == 0U) {
            p = ts_parse_u32(val, vlen);
        }
        g_ts.period = p;
        return 1U;
    }
    if (ts_str_icmp(key, "TAsync") == 0) {
        g_ts.tasync = ts_parse_u32(val, vlen);
        return 1U;
    }
    if (ts_str_icmp(key, "PrimarySource") == 0) {
        ts_parse_primary_sources((uint32_t)&val[0], vlen);
        return 1U;
    }
    if (ts_str_icmp(key, "SecondaryDomain") == 0) {
        ts_copy_str(g_ts.secondary_domain, TS_DOMAIN_BUF_SIZE, val, vlen);
        return 1U;
    }
    return 0U;
}

/* -------------------------------------------------------------------------
 * NTP / SNTP (RFC 1305 / 2030) and RFC 868 packet encoding/decoding
 * Grounded in PutTime() and li1900 in timeserv.c
 * ------------------------------------------------------------------------- */
EXPORT uint32_t ts_ms_to_ntp_frac(uint32_t ms) {
    /* Mirrors PutTime(): (uint32_t)(0.5 + 0xFFFFFFFF * (double)(ms / 1000.0)) */
    double frac;
    if (ms >= 1000U) {
        ms %= 1000U;
    }
    frac = 0.5 + 4294967295.0 * ((double)ms / 1000.0);
    return (uint32_t)frac;
}

EXPORT uint32_t ts_ntp_frac_to_ms(uint32_t frac) {
    double ms = ((double)frac * 1000.0) / 4294967296.0 + 0.5;
    uint32_t r = (uint32_t)ms;
    return (r >= 1000U) ? 999U : r;
}

EXPORT uint32_t ts_encode_ntp_packet(
    uint32_t out_ptr,
    uint8_t  li,
    uint8_t  vn,
    uint8_t  mode,
    uint8_t  stratum,
    uint8_t  poll,
    uint8_t  precision,
    uint32_t ref_id,
    uint32_t tx_sec_1900,
    uint32_t tx_ms
) {
    uint8_t *pkt = (uint8_t *)out_ptr;
    if (out_ptr == 0U) {
        return 0U;
    }
    ts_zero_bytes(pkt, NTP_PACKET_SIZE);
    pkt[0] = (uint8_t)(((li & 0x03U) << 6) | ((vn & 0x07U) << 3) | (mode & 0x07U));
    pkt[1] = stratum;
    pkt[2] = poll;
    pkt[3] = precision;
    ts_write_be32(&pkt[12], ref_id);
    ts_write_be32(&pkt[40], tx_sec_1900);
    ts_write_be32(&pkt[44], ts_ms_to_ntp_frac(tx_ms));
    return NTP_PACKET_SIZE;
}

EXPORT uint32_t ts_decode_ntp_header(uint32_t pkt_ptr, uint32_t pkt_len, uint32_t out_u32_ptr) {
    /*
     * Writes 7 uint32_t values to out_u32_ptr:
     *   [0] li, [1] vn, [2] mode, [3] stratum,
     *   [4] ref_id, [5] tx_sec_1900, [6] tx_ms
     */
    const uint8_t *pkt = (const uint8_t *)pkt_ptr;
    uint32_t *out = (uint32_t *)out_u32_ptr;
    if (pkt_ptr == 0U || out_u32_ptr == 0U || pkt_len < NTP_PACKET_SIZE) {
        return 0U;
    }
    out[0] = (uint32_t)((pkt[0] >> 6) & 0x03U);
    out[1] = (uint32_t)((pkt[0] >> 3) & 0x07U);
    out[2] = (uint32_t)(pkt[0] & 0x07U);
    out[3] = (uint32_t)pkt[1];
    out[4] = ts_read_be32(&pkt[12]);
    out[5] = ts_read_be32(&pkt[40]);
    out[6] = ts_ntp_frac_to_ms(ts_read_be32(&pkt[44]));
    return 1U;
}

EXPORT uint32_t ts_encode_rfc868(uint32_t out_ptr, uint32_t sec_1900) {
    if (out_ptr == 0U) {
        return 0U;
    }
    ts_write_be32((uint8_t *)out_ptr, sec_1900);
    return RFC868_PACKET_SIZE;
}

EXPORT uint32_t ts_decode_rfc868(uint32_t pkt_ptr, uint32_t pkt_len) {
    if (pkt_ptr == 0U || pkt_len < RFC868_PACKET_SIZE) {
        return 0U;
    }
    return ts_read_be32((const uint8_t *)pkt_ptr);
}

EXPORT uint32_t ts_get_li1900_low(void) {
    return LI1900_LOW;
}

EXPORT uint32_t ts_get_li1900_high(void) {
    return LI1900_HIGH;
}

/* -------------------------------------------------------------------------
 * Clock offset, skew, delay, MJD, and threshold checks (timeserv.c)
 * ------------------------------------------------------------------------- */
EXPORT uint32_t ts_set_time_adjustment(uint32_t adj_val, uint32_t incr_val) {
    if (incr_val != 0U) {
        g_ts.incr = incr_val;
        g_ts.incr2 = incr_val / 2U;
    }
    if (adj_val != 0U) {
        g_ts.adj = adj_val;
    }
    ts_internal_set_res(g_ts.adj);
    return g_ts.l_ts_time_res;
}

EXPORT uint32_t ts_year_from_mjd(int32_t mjd) {
    /* Exact Fliegel/van Flandern algorithm from YearFromMJD() in timeserv.c */
    int32_t l = mjd + 2400001 + 68569;
    int32_t n = (4 * l) / 146097;
    int32_t year;
    int32_t month;

    l = l - (146097 * n + 3) / 4;
    year = (4000 * (l + 1)) / 1461001;
    l = l - (1461 * year) / 4 + 31;
    month = (80 * l) / 2447;
    l = month / 11;
    year = 100 * (n - 49) + year + l;
    return (uint32_t)year;
}

EXPORT uint32_t ts_sanity_check_date(uint32_t year, uint32_t month, uint32_t day, uint32_t second) {
    /*
     * Mirrors date validation in worker_thread() in timeserv.c:
     *   bit 0: valid
     *   bit 1: year adjusted (+1900)
     *   bit 2: leap second (second == 60 clamped to 59)
     *   bit 3: too early (year < 1995 -> MSG_TOOEARLY)
     */
    uint32_t flags = 0U;
    if (year < 1900U) {
        year += 1900U;
        flags |= 2U;
    }
    if (year < 1995U || month < 1U || month > 12U || day < 1U || day > 31U) {
        g_ts.last_event = TS_EVT_TOOEARLY;
        return flags | 8U;
    }
    if (second == 60U) {
        flags |= 4U;
    } else if (second > 60U) {
        return flags | 8U;
    }
    return flags | 1U;
}

EXPORT int32_t ts_compute_one_way_delay(int32_t rtt_ms, uint32_t is_lm) {
    /* Mirrors ComputeDelay() in timeserv.c */
    int32_t delay;
    if (rtt_ms < 0) {
        return -1;
    }
    if (is_lm) {
        delay = (int32_t)((double)rtt_ms * 0.4666) + ((rtt_ms > 99) ? 15 : 0);
    } else {
        delay = rtt_ms / 2;
    }
    if (delay > 30000) {
        g_ts.last_event = TS_EVT_DELAY_FAIL;
        return -1;
    }
    return delay;
}

EXPORT uint32_t ts_check_delay_convergence(uint32_t avg_sum, uint32_t last_delay, uint32_t iter) {
    /* Mirrors post-CYCLE convergence check in ComputeDelay() in timeserv.c */
    uint32_t new_delay = (avg_sum + CYCLE - 1U) / CYCLE;
    uint32_t udiff = (new_delay > last_delay) ? (new_delay - last_delay) : (last_delay - new_delay);

    if (udiff <= (new_delay + 5U) / 10U) {
        return 1U; /* within 10% */
    }
    if (iter > 0U && udiff <= (new_delay + 3U) / 5U) {
        return 2U; /* within 20% on retry */
    }
    if (iter > 0U) {
        g_ts.last_event = TS_EVT_DELAY_FAIL;
    }
    return 0U; /* retry or fail */
}

EXPORT int32_t ts_compensated_time(int32_t ltime_ms) {
    /* Mirrors CompensatedTime() in timeserv.c */
    double ldiff = (double)g_ts.incr - (double)g_ts.adj;
    double ldelta = ((double)ltime_ms * ldiff + (double)g_ts.incr2) / (double)g_ts.incr;
    return ltime_ms + (int32_t)ldelta;
}

EXPORT uint32_t ts_schedule_interval(uint32_t period_val, uint32_t iskewx_val, uint32_t failed, uint32_t ms_since_last_sync) {
    uint32_t interval = ts_internal_schedule(period_val, iskewx_val);
    if (failed && interval > CLUSTERSHORTINTERVAL && ms_since_last_sync > DAY_TICKS) {
        /* Mirrors BeenSoLongNow() fallback in worker_thread() */
        g_ts.samples = 0U;
        g_ts.iskewx = 0U;
        g_ts.last_event = TS_EVT_LONG_TIME;
        interval = CLUSTERSHORTINTERVAL;
    }
    g_ts.interval = interval;
    g_ts.sleepy = (interval > 40U) ? (interval - 40U) : 0U;
    return interval;
}

EXPORT uint32_t ts_apply_clock_error(
    int32_t  clockerror_ms,
    uint32_t month,
    uint32_t day,
    uint32_t leapflag
) {
    /*
     * Mirrors the core sanity-check, SetTimeNow(), leap-second, and skew
     * adjustment state machine in worker_thread() of timeserv.c.
     * Returns bitmask of TS_APPLY_*.
     */
    uint32_t flags = TS_APPLY_OK;
    int32_t abs_err = ts_abs_i32(clockerror_ms);
    uint32_t did_set = 0U;
    double half_tick_ms_per_day = (double)DAY_TICKS / ((double)g_ts.adj * 2.0);

    g_ts.f_time_failed = 0U;
    g_ts.b_adj = 0U;
    g_ts.b_time = 0U;

    /* Half-day sanity check (!firstpass) */
    if ((uint32_t)abs_err > (HOUR_TICKS * 12U) && !g_ts.firstpass) {
        g_ts.f_time_failed = 1U;
        g_ts.samples = 0U;
        g_ts.iskewx = 0U;
        g_ts.lost_interval += g_ts.interval;
        g_ts.last_event = TS_EVT_TOOBIG;
        return TS_APPLY_TOO_BIG;
    }

    /* Decide whether to set time or defer for skew analysis */
    if (g_ts.firstpass ||
        (g_ts.tasync & (TA_SET | TA_DONT)) ||
        (g_ts.tasync == 0U) ||
        (g_ts.iskewx >= (SKEWHISTORYSIZE - 1U))) {
        did_set = 1U;
        if ((uint32_t)abs_err > g_ts.ts_time_res_ms) {
            if (!(g_ts.tasync & TA_DONT) &&
                clockerror_ms > 0 &&
                (uint32_t)clockerror_ms < MAXBACKSLEW) {
                /* Back-slew using reduced tick adjustment */
                if (clockerror_ms > 15000) {
                    g_ts.b_adj = (g_ts.adj + 2U) / 4U;
                    g_ts.b_time = ((uint32_t)clockerror_ms * 4U) / 3U;
                } else {
                    g_ts.b_adj = (g_ts.adj + 1U) / 2U;
                    g_ts.b_time = (uint32_t)clockerror_ms * 2U;
                }
                flags |= TS_APPLY_BACKSLEW;
            } else {
                g_ts.f_been_there = 1U;
                flags |= TS_APPLY_SET_TIME;
            }
        }
    }

    g_ts.last_clock_error = clockerror_ms;
    g_ts.last_event = ((uint32_t)abs_err < MAXERRORTOALLOW) ? TS_EVT_TIMESET_SMALL : TS_EVT_TIMESET_LARGE;

    /* Leap-second compensation on Jan 1 or Jul 1 */
    if (leapflag ||
        (!g_ts.firstpass &&
         (month == 1U || month == 7U) &&
         day == 1U &&
         (double)ts_abs_i32(clockerror_ms - 1000) < half_tick_ms_per_day)) {
        clockerror_ms -= 1000;
        abs_err = ts_abs_i32(clockerror_ms);
        g_ts.last_clock_error = clockerror_ms;
        g_ts.last_event = TS_EVT_LEAP;
        flags |= TS_APPLY_LEAP_ADJ;
    }

    if (!g_ts.firstpass) {
        double elapsed = (double)g_ts.lost_interval + (double)g_ts.interval * (double)(g_ts.samples + 1U);
        double skew = (elapsed > 0.0) ? (((double)DAY_TICKS / elapsed) * (double)clockerror_ms) : 0.0;
        double abs_skew = (skew < 0.0) ? -skew : skew;

        g_ts.last_skew_ms_per_day = (int32_t)skew;
        g_ts.iskewx++;
        if (!did_set) {
            g_ts.samples++;
        } else {
            g_ts.samples = 0U;
        }

        if (!(g_ts.tasync & TA_DONT) && (g_ts.tasync != 0U || !g_ts.f_network_synch)) {
            if (abs_skew > (double)MAXSKEWCORRECT) {
                if (!g_ts.bigskew) {
                    g_ts.last_event = TS_EVT_TOO_MUCH_SKEW;
                    g_ts.bigskew = 1U;
                }
                if (g_ts.adj != g_ts.incr && g_ts.f_network_synch) {
                    g_ts.adj = g_ts.incr;
                    ts_internal_set_res(g_ts.adj);
                }
                g_ts.iskewx = 0U;
                g_ts.samples = 0U;
                g_ts.lost_interval = 0U;
                g_ts.firstpass = 1U;
                g_ts.b_adj = 0U;
                g_ts.b_time = 0U;
                return flags | TS_APPLY_BAD_SKEW;
            }

            if ((g_ts.tasync == 0U) ||
                (g_ts.tasync & TA_SET) ||
                (g_ts.iskewx >= SKEWHISTORYSIZE) ||
                ((uint32_t)abs_err >= MAXERRORTOALLOW)) {
                if (abs_skew > half_tick_ms_per_day &&
                    ((g_ts.tasync & TA_SET) ||
                     !(g_ts.tasync & TA_ANAL) ||
                     ((uint32_t)abs_err >= g_ts.l_ts_time_res))) {
                    if (!did_set) {
                        g_ts.iskewx = SKEWHISTORYSIZE - 1U;
                        g_ts.b_adj = 0U;
                        g_ts.b_time = 0U;
                        return flags | TS_APPLY_FORCE_RETRY;
                    }
                    {
                        uint32_t old_adj = g_ts.adj;
                        double delta = (double)g_ts.adj * (skew / (double)DAY_TICKS);
                        int32_t adj_delta = (int32_t)(delta + ((skew < 0.0) ? -0.5 : 0.5));
                        g_ts.adj = (uint32_t)((int32_t)g_ts.adj - adj_delta);
                        if (g_ts.adj != old_adj) {
                            g_ts.last_event = TS_EVT_CHANGE;
                            flags |= TS_APPLY_ADJ_CHANGED;
                        }
                        if (g_ts.b_adj == 0U) {
                            ts_internal_set_res(g_ts.adj);
                        }
                        if ((g_ts.tasync & TA_ANAL) &&
                            ts_abs_i32((int32_t)g_ts.adj - (int32_t)old_adj) > 2) {
                            g_ts.iskewx = 0U;
                            g_ts.samples = 0U;
                            g_ts.lost_interval = 0U;
                            g_ts.firstpass = 1U;
                            flags |= TS_APPLY_RESTART_ANAL;
                        }
                    }
                }
            }
        }
    }

    g_ts.lost_interval = 0U;
    g_ts.firstpass = 0U;
    ts_schedule_interval(g_ts.period, g_ts.iskewx, 0U, 0U);
    return flags;
}

/* -------------------------------------------------------------------------
 * Secondary server cache (timenet.c)
 * ------------------------------------------------------------------------- */
EXPORT uint32_t ts_server_cache_set(uint32_t name_ptr, uint32_t name_len) {
    if (name_ptr == 0U || name_len == 0U) {
        return 0U;
    }
    ts_copy_str(g_ts.last_server, TS_SERVER_BUF_SIZE, (const uint8_t *)name_ptr, name_len);
    g_ts.has_last_server = 1U;
    return 1U;
}

EXPORT uint32_t ts_server_cache_get(uint32_t out_ptr, uint32_t out_cap) {
    if (!g_ts.has_last_server || out_ptr == 0U || out_cap == 0U) {
        return 0U;
    }
    return ts_copy_str((uint8_t *)out_ptr, out_cap, g_ts.last_server, TS_SERVER_BUF_SIZE);
}

EXPORT void ts_server_cache_clear(void) {
    g_ts.has_last_server = 0U;
    g_ts.last_server[0] = 0U;
}

/* -------------------------------------------------------------------------
 * Service state machine (service_main, service_ctrl, ReportStatusToSCMgr)
 * ------------------------------------------------------------------------- */
static void ts_report_status(uint32_t state, uint32_t exit_code, uint32_t checkpoint, uint32_t wait_hint) {
    g_ts.svc_state = state;
    g_ts.svc_exit_code = exit_code;
    g_ts.svc_checkpoint = checkpoint;
    g_ts.svc_wait_hint = wait_hint;
    if (state == SERVICE_START_PENDING) {
        g_ts.svc_controls_accepted = 0U;
    } else {
        g_ts.svc_controls_accepted = SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_PAUSE_CONTINUE;
    }
}

EXPORT uint32_t ts_service_start(void) {
    if (g_ts.svc_state == SERVICE_RUNNING) {
        return SERVICE_RUNNING;
    }
    ts_report_status(SERVICE_START_PENDING, 0U, 1U, 3000U);
    ts_report_status(SERVICE_START_PENDING, 0U, 2U, 3000U);
    g_ts.worker_running = 1U;
    ts_report_status(SERVICE_RUNNING, 0U, 0U, 0U);
    return g_ts.svc_state;
}

EXPORT uint32_t ts_service_ctrl(uint32_t ctrl_code) {
    switch (ctrl_code) {
        case SERVICE_CONTROL_PAUSE:
            if (g_ts.svc_state == SERVICE_RUNNING) {
                g_ts.worker_running = 0U;
                ts_report_status(SERVICE_PAUSED, 0U, 0U, 0U);
            }
            break;
        case SERVICE_CONTROL_CONTINUE:
            if (g_ts.svc_state == SERVICE_PAUSED) {
                g_ts.worker_running = 1U;
                ts_report_status(SERVICE_RUNNING, 0U, 0U, 0U);
            }
            break;
        case SERVICE_CONTROL_STOP:
            ts_report_status(SERVICE_STOP_PENDING, 0U, 1U, 3000U);
            g_ts.worker_running = 0U;
            ts_server_cache_clear();
            ts_report_status(SERVICE_STOPPED, 0U, 0U, 0U);
            g_ts.last_event = TS_EVT_STOPPED;
            break;
        case SERVICE_CONTROL_INTERROGATE:
        default:
            break;
    }
    return g_ts.svc_state;
}

/* -------------------------------------------------------------------------
 * State getters for inspection & testing
 * ------------------------------------------------------------------------- */
EXPORT uint32_t ts_get_service_state(void) { return g_ts.svc_state; }
EXPORT uint32_t ts_get_controls_accepted(void) { return g_ts.svc_controls_accepted; }
EXPORT uint32_t ts_get_adj(void) { return g_ts.adj; }
EXPORT uint32_t ts_get_back_adj(void) { return g_ts.b_adj; }
EXPORT uint32_t ts_get_back_time(void) { return g_ts.b_time; }
EXPORT uint32_t ts_get_time_res_ms(void) { return g_ts.ts_time_res_ms; }
EXPORT uint32_t ts_get_min_error_threshold(void) { return g_ts.l_ts_time_res; }
EXPORT uint32_t ts_get_interval(void) { return g_ts.interval; }
EXPORT uint32_t ts_get_period(void) { return g_ts.period; }
EXPORT uint32_t ts_get_type(void) { return g_ts.type; }
EXPORT uint32_t ts_get_mode(void) { return g_ts.mode; }
EXPORT uint32_t ts_get_tasync(void) { return g_ts.tasync; }
EXPORT uint32_t ts_get_logging(void) { return g_ts.logging; }
EXPORT uint32_t ts_get_last_event(void) { return g_ts.last_event; }
EXPORT int32_t  ts_get_last_clock_error(void) { return g_ts.last_clock_error; }
EXPORT int32_t  ts_get_last_skew(void) { return g_ts.last_skew_ms_per_day; }
EXPORT uint32_t ts_get_primary_count(void) { return g_ts.primary_count; }
EXPORT uint32_t ts_get_iskewx(void) { return g_ts.iskewx; }
EXPORT uint32_t ts_get_samples(void) { return g_ts.samples; }
EXPORT uint32_t ts_get_firstpass(void) { return g_ts.firstpass; }
