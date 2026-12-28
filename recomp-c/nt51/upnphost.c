/*
 * NT 5.1 UPnP Device Host (upnphost) freestanding C -> WASM helpers.
 *
 * Ported constants, enums, and state machines from:
 *   net/upnp/host/upnphost/inc/httpd.h       (RESPONSESTATUS, STATUSINFO)
 *   net/upnp/host/upnphost/udhhttp/response.cpp (rgStatus table)
 *   net/upnp/host/upnphost/inc/request.h     (TOKEN, CONNHEADER, CHTTPREQUEST_SIG)
 *   net/upnp/host/upnphost/udhhttp/parser.cpp (method/header token matching)
 *   net/upnp/host/upnphost/inc/evtapi.h      (UPNP_EVENT_SOURCE, UPNP_SUBSCRIBER, c_cuwlAlloc)
 *   net/upnp/host/upnphost/evtapi/evtapi.cpp (c_csecTimeout, c_csecDefSubsTimeout,
 *                                             c_csecMinSubsTimeout, HrAddSubscriber,
 *                                             HrRenewSubscriber, HrRemoveSubscriber,
 *                                             HrComposeUpnpNotifyHeaders)
 *   net/upnp/host/upnphost/registrar/{regdef.h,deviceinfo.h,serviceinfo.h}
 *
 * Pure freestanding C: no libc, no imports, no 64-bit multiplies, static buffers.
 */

#include <stdint.h>

#define UH_EXPORT __attribute__((visibility("default")))

/* net/upnp/host/upnphost/inc/httpd.h: RESPONSESTATUS */
enum {
    UH_STATUS_OK = 0,
    UH_STATUS_MOVED = 1,
    UH_STATUS_NOTMODIFIED = 2,
    UH_STATUS_BADREQ = 3,
    UH_STATUS_UNAUTHORIZED = 4,
    UH_STATUS_FORBIDDEN = 5,
    UH_STATUS_NOTFOUND = 6,
    UH_STATUS_INTERNALERR = 7,
    UH_STATUS_NOTIMPLEM = 8,
    UH_STATUS_NOTSUPP = 9,
    UH_STATUS_MAX = 10
};

/* net/upnp/host/upnphost/udhhttp/response.cpp: rgStatus numeric codes */
static const uint32_t g_status_codes[UH_STATUS_MAX] = {
    200U, /* STATUS_OK */
    301U, /* STATUS_MOVED */
    304U, /* STATUS_NOTMODIFIED */
    400U, /* STATUS_BADREQ */
    401U, /* STATUS_UNAUTHORIZED */
    403U, /* STATUS_FORBIDDEN */
    404U, /* STATUS_NOTFOUND */
    500U, /* STATUS_INTERNALERR */
    501U, /* STATUS_NOTIMPLEM */
    505U  /* STATUS_NOTSUPP */
};

/* net/upnp/host/upnphost/inc/request.h: CHTTPREQUEST_SIG and CONNHEADER */
#define UH_CHTTPREQUEST_SIG 0xAB0DU

enum {
    UH_CONN_NONE = 0,
    UH_CONN_CLOSE = 1,
    UH_CONN_KEEP = 2
};

/* net/upnp/host/upnphost/inc/request.h: TOKEN (extended with GENA tokens) */
enum {
    UH_TOK_NONE = 0,
    UH_TOK_GET = 1,
    UH_TOK_HEAD = 2,
    UH_TOK_POST = 3,
    UH_TOK_UNKNOWN_VERB = 4,
    UH_TOK_DATE = 5,
    UH_TOK_PRAGMA = 6,
    UH_TOK_COOKIE = 7,
    UH_TOK_ACCEPT = 8,
    UH_TOK_REFERER = 9,
    UH_TOK_UAGENT = 10,
    UH_TOK_AUTH = 11,
    UH_TOK_IFMOD = 12,
    UH_TOK_TYPE = 13,
    UH_TOK_LENGTH = 14,
    UH_TOK_ENCODING = 15,
    UH_TOK_CONNECTION = 16,
    /* GENA methods and headers for UPnP eventing */
    UH_TOK_SUBSCRIBE = 100,
    UH_TOK_UNSUBSCRIBE = 101,
    UH_TOK_NOTIFY = 102,
    UH_TOK_NT = 110,
    UH_TOK_NTS = 111,
    UH_TOK_SID = 112,
    UH_TOK_SEQ = 113,
    UH_TOK_CALLBACK = 114,
    UH_TOK_TIMEOUT = 115
};

/* net/upnp/host/upnphost/evtapi/evtapi.cpp constants */
#define UH_CSEC_CONNECT_TIMEOUT 30U
#define UH_CSEC_DEF_SUBS_TIMEOUT (60U * 60U * 6U) /* 21600 s (6 hours) */
#define UH_CSEC_MIN_SUBS_TIMEOUT (60U * 10U)      /* 600 s (10 minutes) */
#define UH_CUWL_ALLOC 5U                          /* inc/evtapi.h: c_cuwlAlloc */

/* Static table capacities */
#define UH_MAX_EVENT_SOURCES 16U
#define UH_MAX_SUBSCRIBERS   64U
#define UH_MAX_DEVICES       16U
#define UH_MAX_SERVICES      64U
#define UH_SCRATCH_SIZE      4096U
#define UH_INVALID_INDEX     0xFFFFFFFFU

/* Stat identifiers for upnphost_get_stat */
enum {
    UH_STAT_ACTIVE_EVENT_SOURCES = 0,
    UH_STAT_ACTIVE_SUBSCRIBERS = 1,
    UH_STAT_TOTAL_SUBSCRIPTIONS = 2,
    UH_STAT_TOTAL_RENEWALS = 3,
    UH_STAT_TOTAL_EXPIRED = 4,
    UH_STAT_TOTAL_EVENTS = 5,
    UH_STAT_TOTAL_NOTIFIES = 6,
    UH_STAT_ACTIVE_DEVICES = 7,
    UH_STAT_ACTIVE_SERVICES = 8,
    UH_STAT_REQUESTS_PARSED = 9,
    UH_STAT_CONNECT_TIMEOUT_SEC = 10,
    UH_STAT_DEF_SUBS_TIMEOUT_SEC = 11,
    UH_STAT_MIN_SUBS_TIMEOUT_SEC = 12,
    UH_STAT_REQUEST_SIG = 13
};

typedef struct {
    uint32_t in_use;
    uint32_t esid_hash;
    uint32_t sub_count;
} UhEventSource;

typedef struct {
    uint32_t in_use;
    uint32_t sid_id;
    uint32_t esid_hash;
    uint32_t ip_addr;
    uint32_t timeout_sec;
    uint32_t expire_sec;
    uint32_t seq;
    uint32_t renewals;
} UhSubscriber;

typedef struct {
    uint32_t in_use;
    uint32_t device_hash;
    uint32_t udn_hash;
    uint32_t persistent;
    uint32_t service_count;
} UhDeviceInfo;

typedef struct {
    uint32_t in_use;
    uint32_t device_hash;
    uint32_t service_hash;
    uint32_t esid_hash;
} UhServiceInfo;

typedef struct {
    uint32_t initialized;
    uint32_t next_sid;
    uint32_t total_subscriptions;
    uint32_t total_renewals;
    uint32_t total_expired;
    uint32_t total_events;
    uint32_t total_notifies;
    uint32_t requests_parsed;
} UhStats;

static uint8_t g_scratch[UH_SCRATCH_SIZE];
static UhEventSource g_event_sources[UH_MAX_EVENT_SOURCES];
static UhSubscriber g_subscribers[UH_MAX_SUBSCRIBERS];
static UhDeviceInfo g_devices[UH_MAX_DEVICES];
static UhServiceInfo g_services[UH_MAX_SERVICES];
static UhStats g_stats;

static void uh_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; ++i) {
        dst[i] = 0U;
    }
}

static uint8_t uh_ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32U);
    }
    return c;
}

static uint32_t uh_strieq_n(const uint8_t *a, uint32_t a_len, const char *lit, uint32_t lit_len) {
    uint32_t i;
    if (a_len != lit_len) {
        return 0U;
    }
    for (i = 0U; i < lit_len; ++i) {
        if (uh_ascii_lower(a[i]) != uh_ascii_lower((uint8_t)lit[i])) {
            return 0U;
        }
    }
    return 1U;
}

static uint32_t uh_has_prefix_ci(const uint8_t *a, uint32_t a_len, const char *lit, uint32_t lit_len) {
    uint32_t i;
    if (a_len < lit_len) {
        return 0U;
    }
    for (i = 0U; i < lit_len; ++i) {
        if (uh_ascii_lower(a[i]) != uh_ascii_lower((uint8_t)lit[i])) {
            return 0U;
        }
    }
    return 1U;
}

static uint32_t uh_append_bytes(uint8_t *out, uint32_t pos, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (pos + len > cap) {
        return UH_INVALID_INDEX;
    }
    for (i = 0U; i < len; ++i) {
        out[pos + i] = src[i];
    }
    return pos + len;
}

static uint32_t uh_append_lit(uint8_t *out, uint32_t pos, uint32_t cap, const char *lit, uint32_t len) {
    return uh_append_bytes(out, pos, cap, (const uint8_t *)lit, len);
}

static uint32_t uh_append_u32_dec(uint8_t *out, uint32_t pos, uint32_t cap, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0U;
    uint32_t i;
    if (val == 0U) {
        tmp[n++] = (uint8_t)'0';
    } else {
        while (val > 0U && n < 12U) {
            tmp[n++] = (uint8_t)('0' + (val % 10U));
            val /= 10U;
        }
    }
    if (pos + n > cap) {
        return UH_INVALID_INDEX;
    }
    for (i = 0U; i < n; ++i) {
        out[pos + i] = tmp[n - 1U - i];
    }
    return pos + n;
}

static uint32_t uh_clamp_timeout(uint32_t timeout_sec) {
    /* evtapi/evtapi.cpp HrAddSubscriber & HrRenewSubscriber */
    if (timeout_sec == 0U) {
        return UH_CSEC_DEF_SUBS_TIMEOUT;
    }
    if (timeout_sec < UH_CSEC_MIN_SUBS_TIMEOUT) {
        return UH_CSEC_MIN_SUBS_TIMEOUT;
    }
    return timeout_sec;
}

static uint32_t uh_find_event_source(uint32_t esid_hash) {
    uint32_t i;
    for (i = 0U; i < UH_MAX_EVENT_SOURCES; ++i) {
        if (g_event_sources[i].in_use && g_event_sources[i].esid_hash == esid_hash) {
            return i;
        }
    }
    return UH_INVALID_INDEX;
}

static uint32_t uh_find_subscriber(uint32_t sid_id) {
    uint32_t i;
    if (sid_id == 0U) {
        return UH_INVALID_INDEX;
    }
    for (i = 0U; i < UH_MAX_SUBSCRIBERS; ++i) {
        if (g_subscribers[i].in_use && g_subscribers[i].sid_id == sid_id) {
            return i;
        }
    }
    return UH_INVALID_INDEX;
}

static uint32_t uh_find_device(uint32_t device_hash) {
    uint32_t i;
    for (i = 0U; i < UH_MAX_DEVICES; ++i) {
        if (g_devices[i].in_use && g_devices[i].device_hash == device_hash) {
            return i;
        }
    }
    return UH_INVALID_INDEX;
}

UH_EXPORT uint32_t upnphost_reset(void) {
    uh_zero_bytes((uint8_t *)g_event_sources, (uint32_t)sizeof(g_event_sources));
    uh_zero_bytes((uint8_t *)g_subscribers, (uint32_t)sizeof(g_subscribers));
    uh_zero_bytes((uint8_t *)g_devices, (uint32_t)sizeof(g_devices));
    uh_zero_bytes((uint8_t *)g_services, (uint32_t)sizeof(g_services));
    uh_zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(g_stats));
    g_stats.initialized = 1U;
    g_stats.next_sid = 1U;
    return 1U;
}

UH_EXPORT uint32_t upnphost_init(void) {
    if (!g_stats.initialized) {
        return upnphost_reset();
    }
    return 1U;
}

UH_EXPORT uint32_t upnphost_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

UH_EXPORT uint32_t upnphost_get_scratch_size(void) {
    return UH_SCRATCH_SIZE;
}

UH_EXPORT uint32_t upnphost_status_code(uint32_t status_idx) {
    if (status_idx >= UH_STATUS_MAX) {
        return 0U;
    }
    return g_status_codes[status_idx];
}

UH_EXPORT uint32_t upnphost_status_from_code(uint32_t http_code) {
    uint32_t i;
    for (i = 0U; i < UH_STATUS_MAX; ++i) {
        if (g_status_codes[i] == http_code) {
            return i;
        }
    }
    return UH_STATUS_MAX;
}

UH_EXPORT uint32_t upnphost_classify_method(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    g_stats.requests_parsed++;
    if (!s || len == 0U) {
        return UH_TOK_UNKNOWN_VERB;
    }
    if (uh_strieq_n(s, len, "GET", 3U)) return UH_TOK_GET;
    if (uh_strieq_n(s, len, "HEAD", 4U)) return UH_TOK_HEAD;
    if (uh_strieq_n(s, len, "POST", 4U)) return UH_TOK_POST;
    if (uh_strieq_n(s, len, "SUBSCRIBE", 9U)) return UH_TOK_SUBSCRIBE;
    if (uh_strieq_n(s, len, "UNSUBSCRIBE", 11U)) return UH_TOK_UNSUBSCRIBE;
    if (uh_strieq_n(s, len, "NOTIFY", 6U)) return UH_TOK_NOTIFY;
    return UH_TOK_UNKNOWN_VERB;
}

UH_EXPORT uint32_t upnphost_classify_header(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (!s || len == 0U) {
        return UH_TOK_NONE;
    }
    /* Strip optional trailing colon as seen in udhhttp/parser.cpp rgHeaders */
    while (len > 0U && s[len - 1U] == (uint8_t)':') {
        len--;
    }
    if (uh_strieq_n(s, len, "Connection", 10U)) return UH_TOK_CONNECTION;
    if (uh_strieq_n(s, len, "Cookie", 6U)) return UH_TOK_COOKIE;
    if (uh_strieq_n(s, len, "Accept", 6U)) return UH_TOK_ACCEPT;
    if (uh_strieq_n(s, len, "Authorization", 13U)) return UH_TOK_AUTH;
    if (uh_strieq_n(s, len, "If-Modified-Since", 17U)) return UH_TOK_IFMOD;
    if (uh_strieq_n(s, len, "Content-Type", 12U)) return UH_TOK_TYPE;
    if (uh_strieq_n(s, len, "Content-Length", 14U)) return UH_TOK_LENGTH;
    if (uh_strieq_n(s, len, "Date", 4U)) return UH_TOK_DATE;
    if (uh_strieq_n(s, len, "Pragma", 6U)) return UH_TOK_PRAGMA;
    if (uh_strieq_n(s, len, "Referer", 7U)) return UH_TOK_REFERER;
    if (uh_strieq_n(s, len, "User-Agent", 10U)) return UH_TOK_UAGENT;
    if (uh_strieq_n(s, len, "Content-Encoding", 16U)) return UH_TOK_ENCODING;
    /* GENA headers */
    if (uh_strieq_n(s, len, "NT", 2U)) return UH_TOK_NT;
    if (uh_strieq_n(s, len, "NTS", 3U)) return UH_TOK_NTS;
    if (uh_strieq_n(s, len, "SID", 3U)) return UH_TOK_SID;
    if (uh_strieq_n(s, len, "SEQ", 3U)) return UH_TOK_SEQ;
    if (uh_strieq_n(s, len, "CALLBACK", 8U)) return UH_TOK_CALLBACK;
    if (uh_strieq_n(s, len, "TIMEOUT", 7U)) return UH_TOK_TIMEOUT;
    return UH_TOK_NONE;
}

UH_EXPORT uint32_t upnphost_parse_connection(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    if (!s || len == 0U) {
        return UH_CONN_NONE;
    }
    if (uh_strieq_n(s, len, "keep-alive", 10U)) return UH_CONN_KEEP;
    if (uh_strieq_n(s, len, "close", 5U)) return UH_CONN_CLOSE;
    return UH_CONN_NONE;
}

UH_EXPORT uint32_t upnphost_parse_timeout(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = 0U;
    uint32_t val = 0U;
    if (!s || len == 0U) {
        return UH_CSEC_DEF_SUBS_TIMEOUT;
    }
    if (uh_has_prefix_ci(s, len, "Second-", 7U)) {
        i = 7U;
        if (uh_strieq_n(s + i, len - i, "infinite", 8U)) {
            return UH_CSEC_DEF_SUBS_TIMEOUT;
        }
        while (i < len && s[i] >= (uint8_t)'0' && s[i] <= (uint8_t)'9') {
            uint32_t digit = (uint32_t)(s[i] - (uint8_t)'0');
            if (val > (0xFFFFFFFFU - digit) / 10U) {
                return UH_CSEC_DEF_SUBS_TIMEOUT;
            }
            val = val * 10U + digit;
            i++;
        }
        return uh_clamp_timeout(val);
    }
    return UH_CSEC_DEF_SUBS_TIMEOUT;
}

UH_EXPORT uint32_t upnphost_register_event_source(uint32_t esid_hash) {
    uint32_t i;
    uint32_t existing = uh_find_event_source(esid_hash);
    if (existing != UH_INVALID_INDEX) {
        return existing;
    }
    for (i = 0U; i < UH_MAX_EVENT_SOURCES; ++i) {
        if (!g_event_sources[i].in_use) {
            g_event_sources[i].in_use = 1U;
            g_event_sources[i].esid_hash = esid_hash;
            g_event_sources[i].sub_count = 0U;
            return i;
        }
    }
    return UH_INVALID_INDEX;
}

UH_EXPORT uint32_t upnphost_deregister_event_source(uint32_t esid_hash) {
    uint32_t idx = uh_find_event_source(esid_hash);
    uint32_t i;
    if (idx == UH_INVALID_INDEX) {
        return 0U;
    }
    for (i = 0U; i < UH_MAX_SUBSCRIBERS; ++i) {
        if (g_subscribers[i].in_use && g_subscribers[i].esid_hash == esid_hash) {
            g_subscribers[i].in_use = 0U;
            g_subscribers[i].sid_id = 0U;
        }
    }
    g_event_sources[idx].in_use = 0U;
    g_event_sources[idx].esid_hash = 0U;
    g_event_sources[idx].sub_count = 0U;
    return 1U;
}

UH_EXPORT uint32_t upnphost_add_subscriber(uint32_t esid_hash, uint32_t ip_addr,
                                           uint32_t timeout_sec, uint32_t now_sec) {
    uint32_t es_idx = uh_find_event_source(esid_hash);
    uint32_t i;
    uint32_t clamped;
    uint32_t sid;
    if (es_idx == UH_INVALID_INDEX) {
        return 0U;
    }
    for (i = 0U; i < UH_MAX_SUBSCRIBERS; ++i) {
        if (!g_subscribers[i].in_use) {
            clamped = uh_clamp_timeout(timeout_sec);
            sid = g_stats.next_sid++;
            if (sid == 0U) {
                sid = g_stats.next_sid++;
            }
            g_subscribers[i].in_use = 1U;
            g_subscribers[i].sid_id = sid;
            g_subscribers[i].esid_hash = esid_hash;
            g_subscribers[i].ip_addr = ip_addr;
            g_subscribers[i].timeout_sec = clamped;
            g_subscribers[i].expire_sec = now_sec + clamped;
            g_subscribers[i].seq = 0U;
            g_subscribers[i].renewals = 0U;
            g_event_sources[es_idx].sub_count++;
            g_stats.total_subscriptions++;
            return sid;
        }
    }
    return 0U;
}

UH_EXPORT uint32_t upnphost_renew_subscriber(uint32_t sid_id, uint32_t timeout_sec, uint32_t now_sec) {
    uint32_t idx = uh_find_subscriber(sid_id);
    uint32_t clamped;
    if (idx == UH_INVALID_INDEX) {
        return 0U;
    }
    clamped = uh_clamp_timeout(timeout_sec);
    g_subscribers[idx].timeout_sec = clamped;
    g_subscribers[idx].expire_sec = now_sec + clamped;
    g_subscribers[idx].renewals++;
    g_stats.total_renewals++;
    return clamped;
}

UH_EXPORT uint32_t upnphost_remove_subscriber(uint32_t sid_id) {
    uint32_t idx = uh_find_subscriber(sid_id);
    uint32_t es_idx;
    if (idx == UH_INVALID_INDEX) {
        return 0U;
    }
    es_idx = uh_find_event_source(g_subscribers[idx].esid_hash);
    if (es_idx != UH_INVALID_INDEX && g_event_sources[es_idx].sub_count > 0U) {
        g_event_sources[es_idx].sub_count--;
    }
    g_subscribers[idx].in_use = 0U;
    g_subscribers[idx].sid_id = 0U;
    return 1U;
}

UH_EXPORT uint32_t upnphost_submit_event(uint32_t esid_hash) {
    uint32_t es_idx = uh_find_event_source(esid_hash);
    uint32_t i;
    uint32_t sent = 0U;
    if (es_idx == UH_INVALID_INDEX) {
        return 0U;
    }
    g_stats.total_events++;
    for (i = 0U; i < UH_MAX_SUBSCRIBERS; ++i) {
        if (g_subscribers[i].in_use && g_subscribers[i].esid_hash == esid_hash) {
            g_subscribers[i].seq++;
            g_stats.total_notifies++;
            sent++;
        }
    }
    return sent;
}

UH_EXPORT uint32_t upnphost_get_subscriber_seq(uint32_t sid_id) {
    uint32_t idx = uh_find_subscriber(sid_id);
    if (idx == UH_INVALID_INDEX) {
        return UH_INVALID_INDEX;
    }
    return g_subscribers[idx].seq;
}

UH_EXPORT uint32_t upnphost_get_subscriber_renewals(uint32_t sid_id) {
    uint32_t idx = uh_find_subscriber(sid_id);
    if (idx == UH_INVALID_INDEX) {
        return UH_INVALID_INDEX;
    }
    return g_subscribers[idx].renewals;
}

UH_EXPORT uint32_t upnphost_get_subscriber_timeout(uint32_t sid_id) {
    uint32_t idx = uh_find_subscriber(sid_id);
    if (idx == UH_INVALID_INDEX) {
        return 0U;
    }
    return g_subscribers[idx].timeout_sec;
}

UH_EXPORT uint32_t upnphost_sweep_expired(uint32_t now_sec) {
    uint32_t i;
    uint32_t removed = 0U;
    for (i = 0U; i < UH_MAX_SUBSCRIBERS; ++i) {
        if (g_subscribers[i].in_use && now_sec >= g_subscribers[i].expire_sec) {
            uint32_t es_idx = uh_find_event_source(g_subscribers[i].esid_hash);
            if (es_idx != UH_INVALID_INDEX && g_event_sources[es_idx].sub_count > 0U) {
                g_event_sources[es_idx].sub_count--;
            }
            g_subscribers[i].in_use = 0U;
            g_subscribers[i].sid_id = 0U;
            g_stats.total_expired++;
            removed++;
        }
    }
    return removed;
}

/*
 * Formats headers matching evtapi/evtapi.cpp HrComposeUpnpNotifyHeaders:
 *   NT: upnp:event\r\n
 *   NTS: upnp:propchange\r\n
 *   SID: <sid>\r\n
 *   SEQ: <seq>\r\n
 *   Content-Type: text/xml\r\n
 */
UH_EXPORT uint32_t upnphost_compose_notify_headers(uint32_t seq, uint32_t sid_ptr,
                                                   uint32_t sid_len, uint32_t out_ptr,
                                                   uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    const uint8_t *sid = (const uint8_t *)(uintptr_t)sid_ptr;
    uint32_t pos = 0U;
    if (!out || !sid || out_cap == 0U) {
        return 0U;
    }
    pos = uh_append_lit(out, pos, out_cap, "NT: upnp:event\r\n", 16U);
    if (pos == UH_INVALID_INDEX) return 0U;
    pos = uh_append_lit(out, pos, out_cap, "NTS: upnp:propchange\r\n", 22U);
    if (pos == UH_INVALID_INDEX) return 0U;
    pos = uh_append_lit(out, pos, out_cap, "SID: ", 5U);
    if (pos == UH_INVALID_INDEX) return 0U;
    pos = uh_append_bytes(out, pos, out_cap, sid, sid_len);
    if (pos == UH_INVALID_INDEX) return 0U;
    pos = uh_append_lit(out, pos, out_cap, "\r\nSEQ: ", 7U);
    if (pos == UH_INVALID_INDEX) return 0U;
    pos = uh_append_u32_dec(out, pos, out_cap, seq);
    if (pos == UH_INVALID_INDEX) return 0U;
    pos = uh_append_lit(out, pos, out_cap, "\r\nContent-Type: text/xml\r\n", 26U);
    if (pos == UH_INVALID_INDEX) return 0U;
    if (pos < out_cap) {
        out[pos] = 0U;
    }
    return pos;
}

UH_EXPORT uint32_t upnphost_reg_add_device(uint32_t device_hash, uint32_t udn_hash,
                                           uint32_t persistent) {
    uint32_t i;
    uint32_t existing = uh_find_device(device_hash);
    if (existing != UH_INVALID_INDEX) {
        return existing;
    }
    for (i = 0U; i < UH_MAX_DEVICES; ++i) {
        if (!g_devices[i].in_use) {
            g_devices[i].in_use = 1U;
            g_devices[i].device_hash = device_hash;
            g_devices[i].udn_hash = udn_hash;
            g_devices[i].persistent = persistent ? 1U : 0U;
            g_devices[i].service_count = 0U;
            return i;
        }
    }
    return UH_INVALID_INDEX;
}

UH_EXPORT uint32_t upnphost_reg_remove_device(uint32_t device_hash) {
    uint32_t idx = uh_find_device(device_hash);
    uint32_t i;
    if (idx == UH_INVALID_INDEX) {
        return 0U;
    }
    for (i = 0U; i < UH_MAX_SERVICES; ++i) {
        if (g_services[i].in_use && g_services[i].device_hash == device_hash) {
            g_services[i].in_use = 0U;
        }
    }
    g_devices[idx].in_use = 0U;
    g_devices[idx].device_hash = 0U;
    g_devices[idx].udn_hash = 0U;
    g_devices[idx].persistent = 0U;
    g_devices[idx].service_count = 0U;
    return 1U;
}

UH_EXPORT uint32_t upnphost_reg_add_service(uint32_t device_hash, uint32_t service_hash,
                                            uint32_t esid_hash) {
    uint32_t dev_idx = uh_find_device(device_hash);
    uint32_t i;
    if (dev_idx == UH_INVALID_INDEX) {
        return 0U;
    }
    for (i = 0U; i < UH_MAX_SERVICES; ++i) {
        if (g_services[i].in_use && g_services[i].device_hash == device_hash &&
            g_services[i].service_hash == service_hash) {
            g_services[i].esid_hash = esid_hash;
            return 1U;
        }
    }
    for (i = 0U; i < UH_MAX_SERVICES; ++i) {
        if (!g_services[i].in_use) {
            g_services[i].in_use = 1U;
            g_services[i].device_hash = device_hash;
            g_services[i].service_hash = service_hash;
            g_services[i].esid_hash = esid_hash;
            g_devices[dev_idx].service_count++;
            return 1U;
        }
    }
    return 0U;
}

UH_EXPORT uint32_t upnphost_reg_remove_service(uint32_t device_hash, uint32_t service_hash) {
    uint32_t dev_idx = uh_find_device(device_hash);
    uint32_t i;
    for (i = 0U; i < UH_MAX_SERVICES; ++i) {
        if (g_services[i].in_use && g_services[i].device_hash == device_hash &&
            g_services[i].service_hash == service_hash) {
            g_services[i].in_use = 0U;
            if (dev_idx != UH_INVALID_INDEX && g_devices[dev_idx].service_count > 0U) {
                g_devices[dev_idx].service_count--;
            }
            return 1U;
        }
    }
    return 0U;
}

UH_EXPORT uint32_t upnphost_reg_get_device_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < UH_MAX_DEVICES; ++i) {
        if (g_devices[i].in_use) {
            count++;
        }
    }
    return count;
}

UH_EXPORT uint32_t upnphost_reg_get_service_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < UH_MAX_SERVICES; ++i) {
        if (g_services[i].in_use) {
            count++;
        }
    }
    return count;
}

UH_EXPORT uint32_t upnphost_get_stat(uint32_t stat_id) {
    uint32_t i;
    uint32_t count = 0U;
    switch (stat_id) {
    case UH_STAT_ACTIVE_EVENT_SOURCES:
        for (i = 0U; i < UH_MAX_EVENT_SOURCES; ++i) {
            if (g_event_sources[i].in_use) count++;
        }
        return count;
    case UH_STAT_ACTIVE_SUBSCRIBERS:
        for (i = 0U; i < UH_MAX_SUBSCRIBERS; ++i) {
            if (g_subscribers[i].in_use) count++;
        }
        return count;
    case UH_STAT_TOTAL_SUBSCRIPTIONS:
        return g_stats.total_subscriptions;
    case UH_STAT_TOTAL_RENEWALS:
        return g_stats.total_renewals;
    case UH_STAT_TOTAL_EXPIRED:
        return g_stats.total_expired;
    case UH_STAT_TOTAL_EVENTS:
        return g_stats.total_events;
    case UH_STAT_TOTAL_NOTIFIES:
        return g_stats.total_notifies;
    case UH_STAT_ACTIVE_DEVICES:
        return upnphost_reg_get_device_count();
    case UH_STAT_ACTIVE_SERVICES:
        return upnphost_reg_get_service_count();
    case UH_STAT_REQUESTS_PARSED:
        return g_stats.requests_parsed;
    case UH_STAT_CONNECT_TIMEOUT_SEC:
        return UH_CSEC_CONNECT_TIMEOUT;
    case UH_STAT_DEF_SUBS_TIMEOUT_SEC:
        return UH_CSEC_DEF_SUBS_TIMEOUT;
    case UH_STAT_MIN_SUBS_TIMEOUT_SEC:
        return UH_CSEC_MIN_SUBS_TIMEOUT;
    case UH_STAT_REQUEST_SIG:
        return UH_CHTTPREQUEST_SIG;
    default:
        return 0U;
    }
}
