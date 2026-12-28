/*
 * NT 5.1 (Windows XP SP1) UPnP SSDP API (ssdpapi.dll) core
 * Standalone freestanding C -> WASM32 module.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/net/upnp/:
 *   ssdp/ssdpapi/cache.cpp             CleanupCache
 *   ssdp/ssdpapi/message.cpp           InitializeSsdpMessageFromRequest,
 *                                      CopySsdpMessage, FreeSsdpMessage
 *   ssdp/ssdpapi/searchc.h             CSsdpSearchRequest,
 *                                      CSsdpSearchRequestManager
 *   ssdp/ssdpapi/ssdpapi.h             SSDP_CALLBACK_TYPE
 *   ssdp/ssdpapi/ssdptypesc.h          SSDP_CLIENT_*_SIGNATURE, SearchState
 *   ssdp/inc/common.h                  SSDP_ADDR, SSDP_PORT, SSDP_ADDR_PORT,
 *                                      NUM_RETRIES, RETRY_INTERVAL
 *   ssdp/inc/ssdperror.h               SSDP_ERROR_BASE, ERROR_NO_MORE_SERVICES,
 *                                      ERROR_TIMER_START_FAILED,
 *                                      ERROR_DUPLICATE_SERVICE
 *   ssdp/inc/ssdpnetwork.h             SSDP_NETWORK_SIGNATURE
 *   ssdp/inc/ssdpparser.h              OKResponseHeader, VerifySsdpHeaders,
 *                                      GetMaxAgeFromCacheControl
 *   ssdp/common/ssdpparser/parser.cpp  SsdpMethodStr, SsdpHeaderStr,
 *                                      VerifySsdpHeaders,
 *                                      GetMaxAgeFromCacheControl,
 *                                      ComposeSsdpResponse
 *   ssdp/common/ssdpsrv/cache.cpp      g_cMaxCacheDefault, g_cMaxCacheMin,
 *                                      g_cMaxCacheMax, HrUpdateEntry,
 *                                      FIsMatchUSN, FIsSearchMatch
 *   inc/ssdp.idl                       SSDP_SERVICE_PERSISTENT, NUM_OF_HEADERS,
 *                                      NUM_OF_METHODS, SSDP_METHOD, SSDP_HEADER
 *
 * Freestanding wasm32 rules:
 *   - uint32_t exported params (avoid signext i8)
 *   - static byte loops instead of memcpy / memset / struct copy
 *   - static tables and scratch buffers (64 KiB wasm32 stack)
 *   - no 64-bit arithmetic (avoid __multi3)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from ssdp/inc/common.h, ssdperror.h, ssdpnetwork.h,      */
/* ssdptypesc.h, ssdpapi.h, inc/ssdp.idl, common/ssdpsrv/cache.cpp           */
/* ------------------------------------------------------------------------- */

/* 239.255.255.250 in network-order uint32_t */
#define SSDP_MULTICAST_IPV4            0xEFFFFFFAu
#define SSDP_PORT_NUM                  1900u
#define SSDP_NUM_RETRIES               3u
#define SSDP_RETRY_INTERVAL_MS         3000u

#define SSDP_ERROR_BASE                18000u
#define SSDP_ERROR_NO_MORE_SERVICES    (SSDP_ERROR_BASE + 1u)
#define SSDP_ERROR_TIMER_START_FAILED  (SSDP_ERROR_BASE + 2u)
#define SSDP_ERROR_DUPLICATE_SERVICE   (SSDP_ERROR_BASE + 3u)

#define SSDP_NETWORK_SIGNATURE         0x1602u
#define SSDP_CLIENT_NOTIFY_SIGNATURE   0x1607u
#define SSDP_CLIENT_SEARCH_SIGNATURE   0x1608u
#define SSDP_CLIENT_EVENT_SIGNATURE    0x1609u

#define SSDP_SERVICE_PERSISTENT        0x00000001u
#define SSDP_NUM_OF_HEADERS            19u
#define SSDP_NUM_OF_METHODS            4u

/* ssdp/common/ssdpsrv/cache.cpp */
#define SSDP_MAX_CACHE_DEFAULT         1000u
#define SSDP_MAX_CACHE_MIN             10u
#define SSDP_MAX_CACHE_MAX             30000u

/* ssdp/inc/ssdp.idl: SSDP_METHOD */
#define SSDP_METHOD_NOTIFY             0u
#define SSDP_METHOD_M_SEARCH           1u
#define SSDP_METHOD_SUBSCRIBE          2u
#define SSDP_METHOD_UNSUBSCRIBE        3u
#define SSDP_METHOD_INVALID            4u
#define SSDP_METHOD_HTTP_OK            5u

/* ssdp/inc/ssdp.idl: SSDP_HEADER */
#define SSDP_HDR_HOST                  0u
#define SSDP_HDR_NT                    1u
#define SSDP_HDR_NTS                   2u
#define SSDP_HDR_ST                    3u
#define SSDP_HDR_MAN                   4u
#define SSDP_HDR_MX                    5u
#define SSDP_HDR_LOCATION              6u
#define SSDP_HDR_AL                    7u
#define SSDP_HDR_USN                   8u
#define SSDP_HDR_CACHECONTROL          9u
#define SSDP_HDR_GENA_CALLBACK         10u
#define SSDP_HDR_GENA_TIMEOUT          11u
#define SSDP_HDR_GENA_SCOPE            12u
#define SSDP_HDR_GENA_SID              13u
#define SSDP_HDR_GENA_SEQ              14u
#define SSDP_HDR_CONTENT_LENGTH        15u
#define SSDP_HDR_CONTENT_TYPE          16u
#define SSDP_HDR_SERVER                17u
#define SSDP_HDR_EXT                   18u

/* ssdp/ssdpapi/ssdpapi.h: SSDP_CALLBACK_TYPE */
#define SSDP_CB_FOUND                  0u
#define SSDP_CB_ALIVE                  1u
#define SSDP_CB_BYEBYE                 2u
#define SSDP_CB_DONE                   3u
#define SSDP_CB_EVENT                  4u
#define SSDP_CB_DEAD                   5u

/* ssdp/ssdpapi/ssdptypesc.h: SearchState */
#define SEARCH_START                   0u
#define SEARCH_WAIT                    1u
#define SEARCH_ACTIVE_W_MASTER         2u
#define SEARCH_DISCOVERING             3u
#define SEARCH_COMPLETED               4u

/* Classified message kinds returned by ssdp_classify_message / parse */
#define SSDP_MSG_INVALID               0u
#define SSDP_MSG_NOTIFY_ALIVE          1u
#define SSDP_MSG_NOTIFY_BYEBYE         2u
#define SSDP_MSG_NOTIFY_PROPCHANGE     3u
#define SSDP_MSG_MSEARCH               4u
#define SSDP_MSG_HTTP_OK               5u
#define SSDP_MSG_SUBSCRIBE             6u
#define SSDP_MSG_UNSUBSCRIBE           7u

/* NTS kinds for ssdp_build_notify */
#define SSDP_NTS_ALIVE                 0u
#define SSDP_NTS_BYEBYE                1u
#define SSDP_NTS_PROPCHANGE            2u

/* Cache entry field selectors */
#define SSDP_FIELD_USN                 0u
#define SSDP_FIELD_TYPE                1u
#define SSDP_FIELD_LOCATION            2u

/* Upsert return codes */
#define SSDP_UPSERT_FAIL               0u
#define SSDP_UPSERT_INSERTED           1u
#define SSDP_UPSERT_UPDATED            2u
#define SSDP_UPSERT_LOC_CHANGED        3u

/* Stat IDs */
#define SSDP_STAT_PARSED               0u
#define SSDP_STAT_PARSE_INVALID        1u
#define SSDP_STAT_BUILT                2u
#define SSDP_STAT_CACHE_INSERTS        3u
#define SSDP_STAT_CACHE_UPDATES        4u
#define SSDP_STAT_CACHE_LOC_CHANGES    5u
#define SSDP_STAT_CACHE_REMOVALS       6u
#define SSDP_STAT_CACHE_EXPIRED        7u
#define SSDP_STAT_CACHE_CLEANUPS       8u
#define SSDP_STAT_CACHE_FULL           9u
#define SSDP_STAT_SEARCH_CREATED       10u
#define SSDP_STAT_SEARCH_RETRIES       11u
#define SSDP_STAT_SEARCH_COMPLETED     12u
#define SSDP_STAT_COUNT                13u

/* Bounded static storage */
#define SSDP_CACHE_CAP                 64u
#define SSDP_SEARCH_CAP                8u
#define SSDP_MAX_USN                   128u
#define SSDP_MAX_TYPE                  128u
#define SSDP_MAX_LOC                   192u
#define SSDP_MAX_MSG_BUF               1024u
#define SSDP_SCRATCH_CAP               2048u

#define SSDP_UINT_MAX                  0xFFFFFFFFu
#define SSDP_UINT_MAX_DIV_1000         (SSDP_UINT_MAX / 1000u)
#define SSDP_DEFAULT_MAX_AGE           1800u
#define SSDP_INVALID_INDEX             0xFFFFFFFFu

/* ------------------------------------------------------------------------- */
/* Static helper routines (no libc, no memcpy/memset)                        */
/* ------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t len)
{
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len)
{
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_lower(uint8_t c)
{
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c)
{
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c)
{
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint32_t is_all_digits(const uint8_t *s, uint32_t len)
{
    uint32_t i;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (!is_digit(s[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t cstr_len(const char *s)
{
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t bytes_eq(const uint8_t *a, uint32_t alen,
                         const uint8_t *b, uint32_t blen)
{
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t bytes_ieq(const uint8_t *a, uint32_t alen,
                          const uint8_t *b, uint32_t blen)
{
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t bytes_ieq_cstr(const uint8_t *a, uint32_t alen, const char *lit)
{
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= alen) {
            return 0u;
        }
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == alen) ? 1u : 0u;
}

static uint32_t bytes_starts_ieq_cstr(const uint8_t *a, uint32_t alen,
                                      const char *lit)
{
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= alen) {
            return 0u;
        }
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

/* Overflow-safe unsigned decimal parse, clamping at SSDP_UINT_MAX */
static uint32_t parse_u32_clamped(const uint8_t *s, uint32_t len, uint32_t *out)
{
    uint32_t i = 0u;
    uint32_t acc = 0u;
    uint32_t overflow = 0u;
    uint32_t digits = 0u;

    while (i < len && (s[i] == (uint8_t)' ' || s[i] == (uint8_t)'\t')) {
        i++;
    }
    if (i >= len || !is_digit(s[i])) {
        return 0u;
    }
    while (i < len && is_digit(s[i])) {
        uint32_t d = (uint32_t)(s[i] - (uint8_t)'0');
        digits++;
        if (acc > (SSDP_UINT_MAX / 10u) ||
            (acc == (SSDP_UINT_MAX / 10u) && d > (SSDP_UINT_MAX % 10u))) {
            overflow = 1u;
        } else {
            acc = acc * 10u + d;
        }
        i++;
    }
    if (digits == 0u) {
        return 0u;
    }
    *out = overflow ? SSDP_UINT_MAX : acc;
    return 1u;
}

/* ------------------------------------------------------------------------- */
/* Static state                                                              */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint16_t off;
    uint16_t len;
    uint8_t  present;
    uint8_t  pad[3];
} SsdpHeaderSlice;

typedef struct {
    uint8_t         buf[SSDP_MAX_MSG_BUF];
    uint32_t        buf_len;
    uint32_t        method;
    uint32_t        msg_kind;
    uint32_t        valid;
    uint32_t        mx;
    uint32_t        max_age;
    SsdpHeaderSlice hdr[SSDP_NUM_OF_HEADERS];
} SsdpParsedState;

typedef struct {
    uint8_t  in_use;
    uint8_t  usn_len;
    uint8_t  type_len;
    uint8_t  loc_len;
    uint32_t max_age_sec;
    uint32_t expire_sec;
    uint8_t  usn[SSDP_MAX_USN];
    uint8_t  type[SSDP_MAX_TYPE];
    uint8_t  loc[SSDP_MAX_LOC];
} SsdpCacheEntry;

typedef struct {
    uint8_t  in_use;
    uint8_t  state;
    uint8_t  retries;
    uint8_t  st_len;
    uint32_t next_retry_ms;
    uint8_t  st[SSDP_MAX_TYPE];
} SsdpSearchEntry;

static uint8_t         g_scratch[SSDP_SCRATCH_CAP];
static SsdpParsedState g_parsed;
static SsdpCacheEntry  g_cache[SSDP_CACHE_CAP];
static SsdpSearchEntry g_searches[SSDP_SEARCH_CAP];
static uint32_t        g_stats[SSDP_STAT_COUNT];
static uint32_t        g_initialized = 0u;
static uint32_t        g_max_cache_limit = SSDP_CACHE_CAP;

/* Header names aligned with SsdpHeaderStr in parser.cpp and ssdp.idl */
static const char *const g_header_names[SSDP_NUM_OF_HEADERS] = {
    "Host",
    "NT",
    "NTS",
    "ST",
    "Man",
    "MX",
    "Location",
    "AL",
    "USN",
    "Cache-Control",
    "Callback",
    "Timeout",
    "Scope",
    "SID",
    "SEQ",
    "Content-Length",
    "Content-Type",
    "Server",
    "Ext"
};

/* ------------------------------------------------------------------------- */
/* Out-buffer writer helpers                                                 */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint8_t *dst;
    uint32_t cap;
    uint32_t pos;
    uint32_t truncated;
} BufWriter;

static void bw_init(BufWriter *bw, uint8_t *dst, uint32_t cap)
{
    bw->dst = dst;
    bw->cap = cap;
    bw->pos = 0u;
    bw->truncated = 0u;
}

static void bw_put_bytes(BufWriter *bw, const uint8_t *src, uint32_t len)
{
    uint32_t i;
    if (bw->truncated) {
        return;
    }
    if (len > bw->cap || bw->pos > bw->cap - len) {
        bw->truncated = 1u;
        return;
    }
    for (i = 0u; i < len; i++) {
        bw->dst[bw->pos++] = src[i];
    }
}

static void bw_put_cstr(BufWriter *bw, const char *s)
{
    bw_put_bytes(bw, (const uint8_t *)s, cstr_len(s));
}

static void bw_put_u32(BufWriter *bw, uint32_t val)
{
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
    while (n > 0u) {
        n--;
        bw_put_bytes(bw, &tmp[n], 1u);
    }
}

/* ------------------------------------------------------------------------- */
/* Constants & scratch exports                                               */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t ssdp_get_multicast_ipv4(void)
{
    return SSDP_MULTICAST_IPV4;
}

WASM_EXPORT uint32_t ssdp_get_port(void)
{
    return SSDP_PORT_NUM;
}

WASM_EXPORT uint32_t ssdp_get_num_retries(void)
{
    return SSDP_NUM_RETRIES;
}

WASM_EXPORT uint32_t ssdp_get_retry_interval_ms(void)
{
    return SSDP_RETRY_INTERVAL_MS;
}

WASM_EXPORT uint32_t ssdp_get_error_base(void)
{
    return SSDP_ERROR_BASE;
}

/* kind: 0=network, 1=notify, 2=search, 3=event */
WASM_EXPORT uint32_t ssdp_get_signature(uint32_t kind)
{
    if (kind == 0u) return SSDP_NETWORK_SIGNATURE;
    if (kind == 1u) return SSDP_CLIENT_NOTIFY_SIGNATURE;
    if (kind == 2u) return SSDP_CLIENT_SEARCH_SIGNATURE;
    if (kind == 3u) return SSDP_CLIENT_EVENT_SIGNATURE;
    return 0u;
}

WASM_EXPORT uint32_t ssdp_get_scratch_ptr(void)
{
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t ssdp_get_scratch_cap(void)
{
    return SSDP_SCRATCH_CAP;
}

/* ------------------------------------------------------------------------- */
/* Cache-Control max-age parser                                              */
/* Mirrors GetMaxAgeFromCacheControl in common/ssdpparser/parser.cpp         */
/* Returns UINT32_MAX (0xFFFFFFFF) if missing/invalid, else parsed seconds.  */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t ssdp_parse_max_age(uint32_t ptr, uint32_t len)
{
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = 0u;
    uint32_t val = 0u;

    if (s == 0 || len == 0u) {
        return SSDP_UINT_MAX;
    }

    /* Trim leading spaces */
    while (i < len && is_space(s[i])) {
        i++;
    }

    /* Find "max-age" token case-insensitively */
    while (i < len) {
        if (bytes_starts_ieq_cstr(s + i, len - i, "max-age")) {
            i += 7u;
            while (i < len && (s[i] == (uint8_t)' ' || s[i] == (uint8_t)'\t')) {
                i++;
            }
            if (i < len && s[i] == (uint8_t)'=') {
                i++;
                if (!parse_u32_clamped(s + i, len - i, &val)) {
                    return SSDP_UINT_MAX;
                }
                /* NT 5.1 parser.cpp clamps values > UINT_MAX / 1000 */
                if (val > SSDP_UINT_MAX_DIV_1000) {
                    return SSDP_UINT_MAX_DIV_1000;
                }
                return val;
            }
        }
        i++;
    }

    return SSDP_UINT_MAX;
}

/* ------------------------------------------------------------------------- */
/* Internal parser & validator (parser.cpp: VerifySsdpHeaders)               */
/* ------------------------------------------------------------------------- */

static uint32_t lookup_header_id(const uint8_t *name, uint32_t len)
{
    uint32_t id;
    for (id = 0u; id < SSDP_NUM_OF_HEADERS; id++) {
        if (bytes_ieq_cstr(name, len, g_header_names[id])) {
            return id;
        }
    }
    return SSDP_INVALID_INDEX;
}

static uint32_t verify_parsed_headers(void)
{
    const SsdpHeaderSlice *st = &g_parsed.hdr[SSDP_HDR_ST];
    const SsdpHeaderSlice *mx = &g_parsed.hdr[SSDP_HDR_MX];
    const SsdpHeaderSlice *man = &g_parsed.hdr[SSDP_HDR_MAN];
    const SsdpHeaderSlice *host = &g_parsed.hdr[SSDP_HDR_HOST];
    const SsdpHeaderSlice *nt = &g_parsed.hdr[SSDP_HDR_NT];
    const SsdpHeaderSlice *nts = &g_parsed.hdr[SSDP_HDR_NTS];
    const SsdpHeaderSlice *usn = &g_parsed.hdr[SSDP_HDR_USN];
    const SsdpHeaderSlice *loc = &g_parsed.hdr[SSDP_HDR_LOCATION];
    const SsdpHeaderSlice *srv = &g_parsed.hdr[SSDP_HDR_SERVER];
    const SsdpHeaderSlice *cl = &g_parsed.hdr[SSDP_HDR_CONTENT_LENGTH];

    if (g_parsed.method == SSDP_METHOD_M_SEARCH) {
        if (!st->present || st->len == 0u || !mx->present || mx->len == 0u) {
            return 0u;
        }
        if (!man->present ||
            !bytes_ieq_cstr(g_parsed.buf + man->off, man->len, "\"ssdp:discover\"")) {
            return 0u;
        }
        if (!host->present ||
            !bytes_ieq_cstr(g_parsed.buf + host->off, host->len, "239.255.255.250:1900")) {
            return 0u;
        }
    }

    if (mx->present) {
        uint32_t mx_val = 0u;
        if (!is_all_digits(g_parsed.buf + mx->off, mx->len)) {
            return 0u;
        }
        if (parse_u32_clamped(g_parsed.buf + mx->off, mx->len, &mx_val)) {
            g_parsed.mx = mx_val;
        }
    }

    if (g_parsed.method == SSDP_METHOD_NOTIFY) {
        if (!nt->present || nt->len == 0u || !nts->present || nts->len == 0u) {
            return 0u;
        }
        if (!bytes_ieq_cstr(g_parsed.buf + nts->off, nts->len, "upnp:propchange")) {
            if (!usn->present || usn->len == 0u) {
                return 0u;
            }
            if (bytes_ieq_cstr(g_parsed.buf + nts->off, nts->len, "ssdp:alive")) {
                if (!loc->present || loc->len == 0u) {
                    return 0u;
                }
                if (!srv->present || srv->len == 0u) {
                    return 0u;
                }
                if (!host->present ||
                    !bytes_ieq_cstr(g_parsed.buf + host->off, host->len, "239.255.255.250:1900")) {
                    return 0u;
                }
            } else if (bytes_ieq_cstr(g_parsed.buf + nts->off, nts->len, "ssdp:byebye")) {
                if (!host->present ||
                    !bytes_ieq_cstr(g_parsed.buf + host->off, host->len, "239.255.255.250:1900")) {
                    return 0u;
                }
            }
        }
    }

    if (cl->present && !is_all_digits(g_parsed.buf + cl->off, cl->len)) {
        return 0u;
    }

    return 1u;
}

static uint32_t parse_internal(const uint8_t *msg, uint32_t len)
{
    uint32_t pos = 0u;
    uint32_t line_end;
    uint32_t line_len;
    const uint8_t *line;
    uint32_t i;

    zero_bytes((uint8_t *)&g_parsed, (uint32_t)sizeof(g_parsed));
    g_parsed.method = SSDP_METHOD_INVALID;
    g_parsed.msg_kind = SSDP_MSG_INVALID;
    g_parsed.max_age = SSDP_UINT_MAX;

    if (msg == 0 || len == 0u || len > SSDP_MAX_MSG_BUF) {
        g_stats[SSDP_STAT_PARSE_INVALID]++;
        return SSDP_MSG_INVALID;
    }

    copy_bytes(g_parsed.buf, msg, len);
    g_parsed.buf_len = len;

    /* Find end of start line */
    line_end = 0u;
    while (line_end < len && g_parsed.buf[line_end] != (uint8_t)'\n') {
        line_end++;
    }
    line = g_parsed.buf;
    line_len = line_end;
    if (line_len > 0u && line[line_len - 1u] == (uint8_t)'\r') {
        line_len--;
    }

    if (bytes_starts_ieq_cstr(line, line_len, "NOTIFY ") &&
        line_len >= 10u) {
        g_parsed.method = SSDP_METHOD_NOTIFY;
    } else if (bytes_starts_ieq_cstr(line, line_len, "M-SEARCH ") &&
               line_len >= 12u) {
        g_parsed.method = SSDP_METHOD_M_SEARCH;
    } else if (bytes_starts_ieq_cstr(line, line_len, "SUBSCRIBE ")) {
        g_parsed.method = SSDP_METHOD_SUBSCRIBE;
    } else if (bytes_starts_ieq_cstr(line, line_len, "UNSUBSCRIBE ")) {
        g_parsed.method = SSDP_METHOD_UNSUBSCRIBE;
    } else if (bytes_starts_ieq_cstr(line, line_len, "HTTP/1.1 200") ||
               bytes_starts_ieq_cstr(line, line_len, "HTTP/1.0 200")) {
        g_parsed.method = SSDP_METHOD_HTTP_OK;
    } else {
        g_stats[SSDP_STAT_PARSE_INVALID]++;
        return SSDP_MSG_INVALID;
    }

    pos = (line_end < len) ? (line_end + 1u) : len;

    /* Parse header lines until blank line or end */
    while (pos < len) {
        uint32_t h_start = pos;
        uint32_t h_end = pos;
        uint32_t h_len;
        uint32_t colon;
        uint32_t name_end;
        uint32_t val_start;
        uint32_t val_end;
        uint32_t hdr_id;

        while (h_end < len && g_parsed.buf[h_end] != (uint8_t)'\n') {
            h_end++;
        }
        h_len = h_end - h_start;
        if (h_len > 0u && g_parsed.buf[h_start + h_len - 1u] == (uint8_t)'\r') {
            h_len--;
        }
        pos = (h_end < len) ? (h_end + 1u) : len;

        if (h_len == 0u) {
            break;
        }

        colon = 0u;
        while (colon < h_len && g_parsed.buf[h_start + colon] != (uint8_t)':') {
            colon++;
        }
        if (colon == h_len) {
            continue;
        }

        name_end = colon;
        while (name_end > 0u &&
               (g_parsed.buf[h_start + name_end - 1u] == (uint8_t)' ' ||
                g_parsed.buf[h_start + name_end - 1u] == (uint8_t)'\t')) {
            name_end--;
        }

        val_start = colon + 1u;
        while (val_start < h_len &&
               (g_parsed.buf[h_start + val_start] == (uint8_t)' ' ||
                g_parsed.buf[h_start + val_start] == (uint8_t)'\t')) {
            val_start++;
        }
        val_end = h_len;
        while (val_end > val_start &&
               (g_parsed.buf[h_start + val_end - 1u] == (uint8_t)' ' ||
                g_parsed.buf[h_start + val_end - 1u] == (uint8_t)'\t')) {
            val_end--;
        }

        hdr_id = lookup_header_id(g_parsed.buf + h_start, name_end);
        if (hdr_id != SSDP_INVALID_INDEX) {
            g_parsed.hdr[hdr_id].off = (uint16_t)(h_start + val_start);
            g_parsed.hdr[hdr_id].len = (uint16_t)(val_end - val_start);
            g_parsed.hdr[hdr_id].present = 1u;
        }
    }

    if (g_parsed.hdr[SSDP_HDR_CACHECONTROL].present) {
        const SsdpHeaderSlice *cc = &g_parsed.hdr[SSDP_HDR_CACHECONTROL];
        g_parsed.max_age = ssdp_parse_max_age(
            (uint32_t)(uintptr_t)(g_parsed.buf + cc->off), cc->len);
    }

    g_parsed.valid = verify_parsed_headers();
    if (!g_parsed.valid) {
        g_stats[SSDP_STAT_PARSE_INVALID]++;
        return SSDP_MSG_INVALID;
    }

    /* Classify message kind */
    if (g_parsed.method == SSDP_METHOD_M_SEARCH) {
        g_parsed.msg_kind = SSDP_MSG_MSEARCH;
    } else if (g_parsed.method == SSDP_METHOD_HTTP_OK) {
        g_parsed.msg_kind = SSDP_MSG_HTTP_OK;
    } else if (g_parsed.method == SSDP_METHOD_SUBSCRIBE) {
        g_parsed.msg_kind = SSDP_MSG_SUBSCRIBE;
    } else if (g_parsed.method == SSDP_METHOD_UNSUBSCRIBE) {
        g_parsed.msg_kind = SSDP_MSG_UNSUBSCRIBE;
    } else if (g_parsed.method == SSDP_METHOD_NOTIFY) {
        const SsdpHeaderSlice *nts = &g_parsed.hdr[SSDP_HDR_NTS];
        if (nts->present &&
            bytes_ieq_cstr(g_parsed.buf + nts->off, nts->len, "ssdp:alive")) {
            g_parsed.msg_kind = SSDP_MSG_NOTIFY_ALIVE;
        } else if (nts->present &&
                   bytes_ieq_cstr(g_parsed.buf + nts->off, nts->len, "ssdp:byebye")) {
            g_parsed.msg_kind = SSDP_MSG_NOTIFY_BYEBYE;
        } else if (nts->present &&
                   bytes_ieq_cstr(g_parsed.buf + nts->off, nts->len, "upnp:propchange")) {
            g_parsed.msg_kind = SSDP_MSG_NOTIFY_PROPCHANGE;
        } else {
            g_parsed.msg_kind = SSDP_MSG_INVALID;
            g_parsed.valid = 0u;
        }
    }

    /* Count parsed messages */
    for (i = 0u; i < 1u; i++) {
        if (g_parsed.msg_kind != SSDP_MSG_INVALID) {
            g_stats[SSDP_STAT_PARSED]++;
        } else {
            g_stats[SSDP_STAT_PARSE_INVALID]++;
        }
    }

    return g_parsed.msg_kind;
}

WASM_EXPORT uint32_t ssdp_parse_message(uint32_t msg_ptr, uint32_t msg_len)
{
    return parse_internal((const uint8_t *)(uintptr_t)msg_ptr, msg_len);
}

WASM_EXPORT uint32_t ssdp_classify_message(uint32_t msg_ptr, uint32_t msg_len)
{
    return parse_internal((const uint8_t *)(uintptr_t)msg_ptr, msg_len);
}

WASM_EXPORT uint32_t ssdp_parsed_get_method(void)
{
    return g_parsed.method;
}

WASM_EXPORT uint32_t ssdp_parsed_get_kind(void)
{
    return g_parsed.msg_kind;
}

WASM_EXPORT uint32_t ssdp_parsed_is_valid(void)
{
    return g_parsed.valid;
}

WASM_EXPORT uint32_t ssdp_parsed_get_mx(void)
{
    return g_parsed.mx;
}

WASM_EXPORT uint32_t ssdp_parsed_get_max_age(void)
{
    return g_parsed.max_age;
}

WASM_EXPORT uint32_t ssdp_parsed_has_header(uint32_t hdr_id)
{
    if (hdr_id >= SSDP_NUM_OF_HEADERS) {
        return 0u;
    }
    return (uint32_t)g_parsed.hdr[hdr_id].present;
}

WASM_EXPORT uint32_t ssdp_parsed_get_header(uint32_t hdr_id,
                                            uint32_t out_ptr,
                                            uint32_t out_cap)
{
    const SsdpHeaderSlice *sl;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t n;

    if (hdr_id >= SSDP_NUM_OF_HEADERS) {
        return 0u;
    }
    sl = &g_parsed.hdr[hdr_id];
    if (!sl->present) {
        return 0u;
    }
    if (out == 0 || out_cap == 0u) {
        return (uint32_t)sl->len;
    }
    n = (uint32_t)sl->len;
    if (n > out_cap) {
        n = out_cap;
    }
    copy_bytes(out, g_parsed.buf + sl->off, n);
    return n;
}

/* ------------------------------------------------------------------------- */
/* SSDP message builders                                                     */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t ssdp_build_msearch(uint32_t st_ptr, uint32_t st_len,
                                        uint32_t mx,
                                        uint32_t out_ptr, uint32_t out_cap)
{
    const uint8_t *st = (const uint8_t *)(uintptr_t)st_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    BufWriter bw;

    if (st == 0 || st_len == 0u || out == 0 || out_cap == 0u) {
        return 0u;
    }
    if (mx == 0u) {
        mx = 3u;
    }

    bw_init(&bw, out, out_cap);
    bw_put_cstr(&bw, "M-SEARCH * HTTP/1.1\r\n");
    bw_put_cstr(&bw, "Host: 239.255.255.250:1900\r\n");
    bw_put_cstr(&bw, "Man: \"ssdp:discover\"\r\n");
    bw_put_cstr(&bw, "MX: ");
    bw_put_u32(&bw, mx);
    bw_put_cstr(&bw, "\r\n");
    bw_put_cstr(&bw, "ST: ");
    bw_put_bytes(&bw, st, st_len);
    bw_put_cstr(&bw, "\r\n\r\n");

    if (bw.truncated) {
        return 0u;
    }
    g_stats[SSDP_STAT_BUILT]++;
    return bw.pos;
}

WASM_EXPORT uint32_t ssdp_build_notify(uint32_t nt_ptr, uint32_t nt_len,
                                       uint32_t nts_kind,
                                       uint32_t usn_ptr, uint32_t usn_len,
                                       uint32_t loc_ptr, uint32_t loc_len,
                                       uint32_t srv_ptr, uint32_t srv_len,
                                       uint32_t max_age_sec,
                                       uint32_t out_ptr, uint32_t out_cap)
{
    const uint8_t *nt = (const uint8_t *)(uintptr_t)nt_ptr;
    const uint8_t *usn = (const uint8_t *)(uintptr_t)usn_ptr;
    const uint8_t *loc = (const uint8_t *)(uintptr_t)loc_ptr;
    const uint8_t *srv = (const uint8_t *)(uintptr_t)srv_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    BufWriter bw;

    if (nt == 0 || nt_len == 0u || out == 0 || out_cap == 0u) {
        return 0u;
    }
    if (nts_kind == SSDP_NTS_ALIVE) {
        if (usn == 0 || usn_len == 0u || loc == 0 || loc_len == 0u ||
            srv == 0 || srv_len == 0u) {
            return 0u;
        }
    } else if (nts_kind == SSDP_NTS_BYEBYE) {
        if (usn == 0 || usn_len == 0u) {
            return 0u;
        }
    } else if (nts_kind != SSDP_NTS_PROPCHANGE) {
        return 0u;
    }

    bw_init(&bw, out, out_cap);
    bw_put_cstr(&bw, "NOTIFY * HTTP/1.1\r\n");
    bw_put_cstr(&bw, "Host: 239.255.255.250:1900\r\n");
    bw_put_cstr(&bw, "NT: ");
    bw_put_bytes(&bw, nt, nt_len);
    bw_put_cstr(&bw, "\r\n");
    bw_put_cstr(&bw, "NTS: ");
    if (nts_kind == SSDP_NTS_ALIVE) {
        bw_put_cstr(&bw, "ssdp:alive");
    } else if (nts_kind == SSDP_NTS_BYEBYE) {
        bw_put_cstr(&bw, "ssdp:byebye");
    } else {
        bw_put_cstr(&bw, "upnp:propchange");
    }
    bw_put_cstr(&bw, "\r\n");

    if (usn != 0 && usn_len > 0u) {
        bw_put_cstr(&bw, "USN: ");
        bw_put_bytes(&bw, usn, usn_len);
        bw_put_cstr(&bw, "\r\n");
    }
    if (nts_kind == SSDP_NTS_ALIVE) {
        bw_put_cstr(&bw, "Location: ");
        bw_put_bytes(&bw, loc, loc_len);
        bw_put_cstr(&bw, "\r\n");
        bw_put_cstr(&bw, "Server: ");
        bw_put_bytes(&bw, srv, srv_len);
        bw_put_cstr(&bw, "\r\n");
        bw_put_cstr(&bw, "Cache-Control: max-age=");
        bw_put_u32(&bw, (max_age_sec > 0u) ? max_age_sec : SSDP_DEFAULT_MAX_AGE);
        bw_put_cstr(&bw, "\r\n");
    }
    bw_put_cstr(&bw, "\r\n");

    if (bw.truncated) {
        return 0u;
    }
    g_stats[SSDP_STAT_BUILT]++;
    return bw.pos;
}

/* Mirrors ComposeSsdpResponse in common/ssdpparser/parser.cpp */
WASM_EXPORT uint32_t ssdp_build_http_ok(uint32_t st_ptr, uint32_t st_len,
                                        uint32_t usn_ptr, uint32_t usn_len,
                                        uint32_t loc_ptr, uint32_t loc_len,
                                        uint32_t srv_ptr, uint32_t srv_len,
                                        uint32_t max_age_sec,
                                        uint32_t out_ptr, uint32_t out_cap)
{
    const uint8_t *st = (const uint8_t *)(uintptr_t)st_ptr;
    const uint8_t *usn = (const uint8_t *)(uintptr_t)usn_ptr;
    const uint8_t *loc = (const uint8_t *)(uintptr_t)loc_ptr;
    const uint8_t *srv = (const uint8_t *)(uintptr_t)srv_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    BufWriter bw;

    if (out == 0 || out_cap == 0u || st == 0 || st_len == 0u ||
        usn == 0 || usn_len == 0u || loc == 0 || loc_len == 0u) {
        return 0u;
    }

    bw_init(&bw, out, out_cap);
    bw_put_cstr(&bw, "HTTP/1.1 200 OK\r\n");
    bw_put_cstr(&bw, "ST: ");
    bw_put_bytes(&bw, st, st_len);
    bw_put_cstr(&bw, "\r\n");
    bw_put_cstr(&bw, "USN: ");
    bw_put_bytes(&bw, usn, usn_len);
    bw_put_cstr(&bw, "\r\n");
    bw_put_cstr(&bw, "Location: ");
    bw_put_bytes(&bw, loc, loc_len);
    bw_put_cstr(&bw, "\r\n");
    if (srv != 0 && srv_len > 0u) {
        bw_put_cstr(&bw, "Server: ");
        bw_put_bytes(&bw, srv, srv_len);
        bw_put_cstr(&bw, "\r\n");
    }
    bw_put_cstr(&bw, "Ext:\r\n");
    bw_put_cstr(&bw, "Cache-Control: max-age=");
    bw_put_u32(&bw, (max_age_sec > 0u) ? max_age_sec : SSDP_DEFAULT_MAX_AGE);
    bw_put_cstr(&bw, "\r\n\r\n");

    if (bw.truncated) {
        return 0u;
    }
    g_stats[SSDP_STAT_BUILT]++;
    return bw.pos;
}

/* ------------------------------------------------------------------------- */
/* SSDP entry cache (mirrors ssdpapi/cache.cpp & ssdpsrv/cache.cpp)          */
/* ------------------------------------------------------------------------- */

WASM_EXPORT void ssdp_reset_stats(void)
{
    zero_bytes((uint8_t *)g_stats, (uint32_t)sizeof(g_stats));
}

WASM_EXPORT uint32_t ssdp_get_stat(uint32_t stat_id)
{
    if (stat_id >= SSDP_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

WASM_EXPORT uint32_t ssdp_cache_init(void)
{
    zero_bytes((uint8_t *)g_cache, (uint32_t)sizeof(g_cache));
    zero_bytes((uint8_t *)g_searches, (uint32_t)sizeof(g_searches));
    zero_bytes((uint8_t *)&g_parsed, (uint32_t)sizeof(g_parsed));
    g_max_cache_limit = SSDP_CACHE_CAP;
    g_initialized = 1u;
    return 1u;
}

WASM_EXPORT uint32_t ssdp_cache_cleanup(void)
{
    uint32_t i;
    uint32_t removed = 0u;

    for (i = 0u; i < SSDP_CACHE_CAP; i++) {
        if (g_cache[i].in_use) {
            zero_bytes((uint8_t *)&g_cache[i], (uint32_t)sizeof(SsdpCacheEntry));
            removed++;
        }
    }
    g_stats[SSDP_STAT_CACHE_CLEANUPS]++;
    g_stats[SSDP_STAT_CACHE_REMOVALS] += removed;
    return removed;
}

WASM_EXPORT uint32_t ssdp_cache_set_limit(uint32_t limit)
{
    if (limit < SSDP_MAX_CACHE_MIN) {
        limit = SSDP_MAX_CACHE_MIN;
    }
    if (limit > SSDP_CACHE_CAP) {
        limit = SSDP_CACHE_CAP;
    }
    g_max_cache_limit = limit;
    return g_max_cache_limit;
}

WASM_EXPORT uint32_t ssdp_cache_count(void)
{
    uint32_t i;
    uint32_t cnt = 0u;
    for (i = 0u; i < SSDP_CACHE_CAP; i++) {
        if (g_cache[i].in_use) {
            cnt++;
        }
    }
    return cnt;
}

static uint32_t find_usn_slot(const uint8_t *usn, uint32_t usn_len)
{
    uint32_t i;
    for (i = 0u; i < SSDP_CACHE_CAP; i++) {
        if (g_cache[i].in_use &&
            bytes_eq(g_cache[i].usn, g_cache[i].usn_len, usn, usn_len)) {
            return i;
        }
    }
    return SSDP_INVALID_INDEX;
}

static uint32_t cache_upsert_internal(const uint8_t *usn, uint32_t usn_len,
                                      const uint8_t *type, uint32_t type_len,
                                      const uint8_t *loc, uint32_t loc_len,
                                      uint32_t max_age_sec, uint32_t now_sec)
{
    uint32_t slot;
    uint32_t free_slot = SSDP_INVALID_INDEX;
    uint32_t count = 0u;
    uint32_t i;
    uint32_t expire;
    uint32_t loc_changed = 0u;

    if (usn == 0 || usn_len == 0u || usn_len > SSDP_MAX_USN ||
        type == 0 || type_len == 0u || type_len > SSDP_MAX_TYPE ||
        loc == 0 || loc_len == 0u || loc_len > SSDP_MAX_LOC) {
        return SSDP_UPSERT_FAIL;
    }

    if (max_age_sec == 0u || max_age_sec == SSDP_UINT_MAX) {
        max_age_sec = SSDP_DEFAULT_MAX_AGE;
    }
    expire = (max_age_sec > SSDP_UINT_MAX - now_sec)
                 ? SSDP_UINT_MAX
                 : (now_sec + max_age_sec);

    slot = find_usn_slot(usn, usn_len);
    if (slot != SSDP_INVALID_INDEX) {
        SsdpCacheEntry *e = &g_cache[slot];
        if (!bytes_ieq(e->loc, e->loc_len, loc, loc_len)) {
            loc_changed = 1u;
            g_stats[SSDP_STAT_CACHE_LOC_CHANGES]++;
        }
        e->type_len = (uint8_t)type_len;
        copy_bytes(e->type, type, type_len);
        e->loc_len = (uint8_t)loc_len;
        copy_bytes(e->loc, loc, loc_len);
        e->max_age_sec = max_age_sec;
        e->expire_sec = expire;
        g_stats[SSDP_STAT_CACHE_UPDATES]++;
        return loc_changed ? SSDP_UPSERT_LOC_CHANGED : SSDP_UPSERT_UPDATED;
    }

    for (i = 0u; i < SSDP_CACHE_CAP; i++) {
        if (g_cache[i].in_use) {
            count++;
        } else if (free_slot == SSDP_INVALID_INDEX) {
            free_slot = i;
        }
    }

    if (free_slot == SSDP_INVALID_INDEX || count >= g_max_cache_limit) {
        g_stats[SSDP_STAT_CACHE_FULL]++;
        return SSDP_UPSERT_FAIL;
    }

    {
        SsdpCacheEntry *e = &g_cache[free_slot];
        zero_bytes((uint8_t *)e, (uint32_t)sizeof(SsdpCacheEntry));
        e->in_use = 1u;
        e->usn_len = (uint8_t)usn_len;
        copy_bytes(e->usn, usn, usn_len);
        e->type_len = (uint8_t)type_len;
        copy_bytes(e->type, type, type_len);
        e->loc_len = (uint8_t)loc_len;
        copy_bytes(e->loc, loc, loc_len);
        e->max_age_sec = max_age_sec;
        e->expire_sec = expire;
    }
    g_stats[SSDP_STAT_CACHE_INSERTS]++;
    return SSDP_UPSERT_INSERTED;
}

WASM_EXPORT uint32_t ssdp_cache_upsert(uint32_t usn_ptr, uint32_t usn_len,
                                       uint32_t type_ptr, uint32_t type_len,
                                       uint32_t loc_ptr, uint32_t loc_len,
                                       uint32_t max_age_sec, uint32_t now_sec)
{
    return cache_upsert_internal(
        (const uint8_t *)(uintptr_t)usn_ptr, usn_len,
        (const uint8_t *)(uintptr_t)type_ptr, type_len,
        (const uint8_t *)(uintptr_t)loc_ptr, loc_len,
        max_age_sec, now_sec);
}

WASM_EXPORT uint32_t ssdp_cache_remove_usn(uint32_t usn_ptr, uint32_t usn_len)
{
    const uint8_t *usn = (const uint8_t *)(uintptr_t)usn_ptr;
    uint32_t slot;

    if (usn == 0 || usn_len == 0u) {
        return 0u;
    }
    slot = find_usn_slot(usn, usn_len);
    if (slot == SSDP_INVALID_INDEX) {
        return 0u;
    }
    zero_bytes((uint8_t *)&g_cache[slot], (uint32_t)sizeof(SsdpCacheEntry));
    g_stats[SSDP_STAT_CACHE_REMOVALS]++;
    return 1u;
}

WASM_EXPORT uint32_t ssdp_cache_find_usn(uint32_t usn_ptr, uint32_t usn_len)
{
    const uint8_t *usn = (const uint8_t *)(uintptr_t)usn_ptr;
    if (usn == 0 || usn_len == 0u) {
        return SSDP_INVALID_INDEX;
    }
    return find_usn_slot(usn, usn_len);
}

/* Mirrors FIsSearchMatch in ssdpsrv/cache.cpp */
WASM_EXPORT uint32_t ssdp_cache_find_type(uint32_t type_ptr, uint32_t type_len,
                                          uint32_t start_slot)
{
    const uint8_t *type = (const uint8_t *)(uintptr_t)type_ptr;
    uint32_t is_all;
    uint32_t i;

    if (type == 0 || type_len == 0u) {
        return SSDP_INVALID_INDEX;
    }
    is_all = bytes_ieq_cstr(type, type_len, "ssdp:all");

    for (i = start_slot; i < SSDP_CACHE_CAP; i++) {
        if (!g_cache[i].in_use) {
            continue;
        }
        if (is_all ||
            bytes_ieq(g_cache[i].type, g_cache[i].type_len, type, type_len)) {
            return i;
        }
    }
    return SSDP_INVALID_INDEX;
}

WASM_EXPORT uint32_t ssdp_cache_sweep(uint32_t now_sec)
{
    uint32_t i;
    uint32_t swept = 0u;

    for (i = 0u; i < SSDP_CACHE_CAP; i++) {
        if (g_cache[i].in_use && now_sec >= g_cache[i].expire_sec) {
            zero_bytes((uint8_t *)&g_cache[i], (uint32_t)sizeof(SsdpCacheEntry));
            swept++;
        }
    }
    g_stats[SSDP_STAT_CACHE_EXPIRED] += swept;
    g_stats[SSDP_STAT_CACHE_REMOVALS] += swept;
    return swept;
}

WASM_EXPORT uint32_t ssdp_cache_get_entry(uint32_t slot, uint32_t field,
                                          uint32_t out_ptr, uint32_t out_cap)
{
    const uint8_t *src = 0;
    uint32_t len = 0u;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;

    if (slot >= SSDP_CACHE_CAP || !g_cache[slot].in_use) {
        return 0u;
    }
    if (field == SSDP_FIELD_USN) {
        src = g_cache[slot].usn;
        len = g_cache[slot].usn_len;
    } else if (field == SSDP_FIELD_TYPE) {
        src = g_cache[slot].type;
        len = g_cache[slot].type_len;
    } else if (field == SSDP_FIELD_LOCATION) {
        src = g_cache[slot].loc;
        len = g_cache[slot].loc_len;
    } else {
        return 0u;
    }
    if (out == 0 || out_cap == 0u) {
        return len;
    }
    if (len > out_cap) {
        len = out_cap;
    }
    copy_bytes(out, src, len);
    return len;
}

WASM_EXPORT uint32_t ssdp_cache_get_entry_ttl(uint32_t slot, uint32_t now_sec)
{
    if (slot >= SSDP_CACHE_CAP || !g_cache[slot].in_use) {
        return 0u;
    }
    if (now_sec >= g_cache[slot].expire_sec) {
        return 0u;
    }
    return g_cache[slot].expire_sec - now_sec;
}

/* Parse incoming SSDP datagram and apply alive/200-OK/byebye to cache */
WASM_EXPORT uint32_t ssdp_cache_ingest(uint32_t msg_ptr, uint32_t msg_len,
                                       uint32_t now_sec)
{
    uint32_t kind = parse_internal((const uint8_t *)(uintptr_t)msg_ptr, msg_len);
    const SsdpHeaderSlice *usn = &g_parsed.hdr[SSDP_HDR_USN];
    const SsdpHeaderSlice *loc = &g_parsed.hdr[SSDP_HDR_LOCATION];
    const SsdpHeaderSlice *typ;

    if (kind == SSDP_MSG_NOTIFY_ALIVE || kind == SSDP_MSG_HTTP_OK) {
        typ = (kind == SSDP_MSG_NOTIFY_ALIVE)
                  ? &g_parsed.hdr[SSDP_HDR_NT]
                  : &g_parsed.hdr[SSDP_HDR_ST];
        if (!usn->present || !typ->present || !loc->present) {
            return SSDP_UPSERT_FAIL;
        }
        return cache_upsert_internal(
            g_parsed.buf + usn->off, usn->len,
            g_parsed.buf + typ->off, typ->len,
            g_parsed.buf + loc->off, loc->len,
            g_parsed.max_age, now_sec);
    }

    if (kind == SSDP_MSG_NOTIFY_BYEBYE) {
        if (!usn->present) {
            return 0u;
        }
        return ssdp_cache_remove_usn(
            (uint32_t)(uintptr_t)(g_parsed.buf + usn->off), usn->len);
    }

    return 0u;
}

/* ------------------------------------------------------------------------- */
/* Search request state machine (mirrors ssdpapi/searchc.h & ssdptypesc.h)   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t ssdp_search_create(uint32_t st_ptr, uint32_t st_len,
                                        uint32_t now_ms)
{
    const uint8_t *st = (const uint8_t *)(uintptr_t)st_ptr;
    uint32_t i;

    if (st == 0 || st_len == 0u || st_len > SSDP_MAX_TYPE) {
        return SSDP_INVALID_INDEX;
    }

    for (i = 0u; i < SSDP_SEARCH_CAP; i++) {
        if (!g_searches[i].in_use) {
            zero_bytes((uint8_t *)&g_searches[i], (uint32_t)sizeof(SsdpSearchEntry));
            g_searches[i].in_use = 1u;
            g_searches[i].state = SEARCH_START;
            g_searches[i].retries = 0u;
            g_searches[i].st_len = (uint8_t)st_len;
            g_searches[i].next_retry_ms = now_ms + SSDP_RETRY_INTERVAL_MS;
            copy_bytes(g_searches[i].st, st, st_len);
            g_stats[SSDP_STAT_SEARCH_CREATED]++;
            return i;
        }
    }

    return SSDP_INVALID_INDEX;
}

WASM_EXPORT uint32_t ssdp_search_tick(uint32_t handle, uint32_t now_ms)
{
    SsdpSearchEntry *s;

    if (handle >= SSDP_SEARCH_CAP || !g_searches[handle].in_use) {
        return SEARCH_COMPLETED;
    }
    s = &g_searches[handle];

    if (s->state == SEARCH_START) {
        s->state = SEARCH_DISCOVERING;
        s->retries = 1u;
        s->next_retry_ms = now_ms + SSDP_RETRY_INTERVAL_MS;
        g_stats[SSDP_STAT_SEARCH_RETRIES]++;
        return s->state;
    }

    if (s->state == SEARCH_DISCOVERING || s->state == SEARCH_WAIT) {
        if (now_ms >= s->next_retry_ms) {
            if (s->retries >= SSDP_NUM_RETRIES) {
                s->state = SEARCH_COMPLETED;
                g_stats[SSDP_STAT_SEARCH_COMPLETED]++;
            } else {
                s->retries++;
                s->next_retry_ms = now_ms + SSDP_RETRY_INTERVAL_MS;
                g_stats[SSDP_STAT_SEARCH_RETRIES]++;
            }
        }
    }

    return s->state;
}

WASM_EXPORT uint32_t ssdp_search_get_state(uint32_t handle)
{
    if (handle >= SSDP_SEARCH_CAP || !g_searches[handle].in_use) {
        return SEARCH_COMPLETED;
    }
    return g_searches[handle].state;
}

WASM_EXPORT uint32_t ssdp_search_get_retries(uint32_t handle)
{
    if (handle >= SSDP_SEARCH_CAP || !g_searches[handle].in_use) {
        return 0u;
    }
    return g_searches[handle].retries;
}

WASM_EXPORT uint32_t ssdp_search_close(uint32_t handle)
{
    if (handle >= SSDP_SEARCH_CAP || !g_searches[handle].in_use) {
        return 0u;
    }
    zero_bytes((uint8_t *)&g_searches[handle], (uint32_t)sizeof(SsdpSearchEntry));
    return 1u;
}
