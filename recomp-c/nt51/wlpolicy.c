/*
 * Standalone freestanding C -> WASM port of the NT 5.1 Wireless Policy Agent
 * (wlpolicy) subsystem.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/layer2svc/wlpolicy/eapolpol.h
 *   net/layer2svc/wlpolicy/eapolpol.c
 *   net/layer2svc/wlpolicy/loopmgr.h
 *   net/layer2svc/wlpolicy/loopmgr.c
 *   net/layer2svc/wlpolicy/init.h
 *   net/layer2svc/wlpolicy/init.c
 *   net/layer2svc/wlpolicy/pastore.h
 *   net/layer2svc/wlpolicy/pastore.c
 *   net/layer2svc/wlpolicy/globals.c
 *   net/layer2svc/wlpolicy/structs.h
 *   net/layer2svc/inc/wlstructs.h
 *
 * Freestanding WASM ABI rules:
 *   - uint8_t / uint32_t exported parameters only (no signext i8)
 *   - static storage only (fits well inside 64 KiB wasm stack)
 *   - explicit byte loops (no memcpy / memset imports)
 *   - 32-bit arithmetic only (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define WLPOL_EXPORT __attribute__((used, visibility("default")))
#else
#define WLPOL_EXPORT
#endif

/* --- Win32 error / wait status codes --- */
#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_NOT_FOUND                 1168u
#define ERROR_INVALID_DATA              13u
#define WAIT_TIMEOUT_CODE               258u
#define WAIT_FAILED_CODE                0xFFFFFFFFu
#define WLPOL_INFINITE                  0xFFFFFFFFu

/* --- Policy polling states (net/layer2svc/wlpolicy/pastore.h) --- */
#define POLL_STATE_INITIAL              0u
#define POLL_STATE_DS_DOWNLOADED        1u
#define POLL_STATE_LOCAL_DOWNLOADED     2u
#define POLL_STATE_CACHE_DOWNLOADED     3u

/* --- Loop manager wait events (net/layer2svc/wlpolicy/loopmgr.c) --- */
#define NEW_DS_POLICY_EVENT             0u
#define FORCED_POLICY_RELOAD_EVENT      1u
#define POLICY_ENGINE_STOP_EVENT        2u
#define REAPPLY_POLICY_801X             3u
#define WAIT_EVENT_COUNT                4u

/* --- Init defaults (net/layer2svc/wlpolicy/init.h) --- */
#define DEFAULT_DS_CONNECTIVITY_CHECK   60u /* minutes */
#define DEFAULT_POLLING_INTERVAL_SEC    3600u /* 60 minutes */
#define MAX_POLLING_INTERVAL_SEC        86400u /* 24 hours clamp */
#define MAX_DS_CHECK_MIN                1440u /* 24 hours clamp */

/* --- Policy providers (net/layer2svc/inc/wlstructs.h) --- */
#define WIRELESS_REGISTRY_PROVIDER      0u
#define WIRELESS_DIRECTORY_PROVIDER     1u
#define WIRELESS_FILE_PROVIDER          2u
#define WIRELESS_WMI_PROVIDER           3u

/* --- Filter tie-breaker weights (net/layer2svc/wlpolicy/structs.h) --- */
#define TCP_PROTOCOL                    6u
#define UDP_PROTOCOL                    17u
#define WEIGHT_ADDRESS_TIE_BREAKER      0x00000001u
#define WEIGHT_SPECIFIC_SOURCE_PORT     0x00000002u
#define WEIGHT_SPECIFIC_DESTINATION_PORT 0x00000004u
#define WEIGHT_SPECIFIC_PROTOCOL        0x00000100u

/* --- EAPOL policy limits (net/layer2svc/wlpolicy/eapolpol.c) --- */
#define MAX_SSID_LEN                    32u
#define MAX_EAP_DATA_LEN                64u
#define MAX_EAPOL_ENTRIES               16u

/* --- Diff bitmask flags for wlpolicy_compare_entries --- */
#define DIFF_FLAG_PRESENCE              0x00000001u
#define DIFF_FLAG_SSID                  0x00000002u
#define DIFF_FLAG_ENABLE_8021X          0x00000004u
#define DIFF_FLAG_MODE_8021X            0x00000008u
#define DIFF_FLAG_EAP_TYPE              0x00000010u
#define DIFF_FLAG_EAP_DATA              0x00000020u
#define DIFF_FLAG_MACHINE_AUTH          0x00000040u
#define DIFF_FLAG_GUEST_AUTH            0x00000080u
#define DIFF_FLAG_TIMERS_8021X          0x00000100u

/* --- Entry field IDs for wlpolicy_get_entry_field --- */
#define FIELD_ACTIVE                    0u
#define FIELD_SSID_LEN                  1u
#define FIELD_ENABLE_8021X              2u
#define FIELD_MODE_8021X                3u
#define FIELD_EAP_TYPE                  4u
#define FIELD_EAP_DATA_LEN              5u
#define FIELD_MACHINE_AUTH              6u
#define FIELD_MACHINE_AUTH_TYPE         7u
#define FIELD_GUEST_AUTH                8u
#define FIELD_MAX_START                 9u
#define FIELD_START_PERIOD              10u
#define FIELD_AUTH_PERIOD               11u
#define FIELD_HELD_PERIOD               12u

/* --- Stats IDs for wlpolicy_get_stat --- */
#define STAT_POLLS                      0u
#define STAT_DS_EVENTS                  1u
#define STAT_FORCED_RELOADS             2u
#define STAT_REAPPLY_8021X              3u
#define STAT_TIMEOUTS                   4u
#define STAT_STOP_EVENTS                5u
#define STAT_TRANSITIONS_DS             6u
#define STAT_TRANSITIONS_CACHE          7u
#define STAT_TRANSITIONS_INITIAL        8u
#define STAT_DIFF_RUNS                  9u
#define STAT_COMMITS                    10u
#define STAT_ERRORS                     11u
#define STAT_COUNT                      12u

typedef struct {
    uint8_t active;
    uint8_t pad0;
    uint8_t pad1;
    uint8_t pad2;
    uint32_t ssid_len;
    uint8_t ssid[MAX_SSID_LEN];
    uint32_t enable_8021x;
    uint32_t mode_8021x;
    uint32_t eap_type;
    uint32_t eap_data_len;
    uint8_t eap_data[MAX_EAP_DATA_LEN];
    uint32_t machine_auth;
    uint32_t machine_auth_type;
    uint32_t guest_auth;
    uint32_t max_start;
    uint32_t start_period;
    uint32_t auth_period;
    uint32_t held_period;
} eapol_entry_t;

typedef struct {
    uint32_t current_state;           /* POLL_STATE_* */
    uint32_t current_polling_sec;     /* gCurrentPollingInterval */
    uint32_t default_polling_sec;     /* gDefaultPollingInterval */
    uint32_t ds_connectivity_min;     /* gdwDSConnectivityCheck */
    uint32_t ds_incarnation;          /* DSIncarnationNumber */
    uint32_t reg_incarnation;         /* RegIncarnationNumber */
    uint32_t loop_started;            /* gdwPolicyLoopStarted */
    uint32_t engine_inited;           /* gdwWirelessPolicyEngineInited */
    uint32_t last_timeout_sec;        /* LastTimeOutTime in loopmgr.c */
    uint32_t last_wait_ms;            /* computed WaitMilliseconds */
    uint32_t last_error;
    uint32_t stats[STAT_COUNT];
} wlpolicy_state_t;

/* Static storage only to avoid 64 KiB wasm stack pressure. */
static wlpolicy_state_t g_state;
static eapol_entry_t g_active_list[MAX_EAPOL_ENTRIES];
static eapol_entry_t g_pending_list[MAX_EAPOL_ENTRIES];

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t bytes_equal(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static eapol_entry_t *get_list(uint32_t which) {
    return (which == 0u) ? g_active_list : g_pending_list;
}

static uint32_t clamp_polling_sec(uint32_t sec) {
    if (sec > MAX_POLLING_INTERVAL_SEC) {
        return MAX_POLLING_INTERVAL_SEC;
    }
    return sec;
}

static uint32_t clamp_ds_check_min(uint32_t minutes) {
    if (minutes == 0u) {
        return DEFAULT_DS_CONNECTIVITY_CHECK;
    }
    if (minutes > MAX_DS_CHECK_MIN) {
        return MAX_DS_CHECK_MIN;
    }
    return minutes;
}

static void clear_entry(eapol_entry_t *e) {
    zero_bytes((uint8_t *)e, (uint32_t)sizeof(eapol_entry_t));
}

static void copy_entry(eapol_entry_t *dst, const eapol_entry_t *src) {
    copy_bytes((uint8_t *)dst, (const uint8_t *)src, (uint32_t)sizeof(eapol_entry_t));
}

/*
 * Mirrors ComputeRelativePollingTime in net/layer2svc/wlpolicy/loopmgr.c.
 * Avoids 64-bit multiplication by clamping intervals to <= 86400 s and
 * ds_check_min to <= 1440 min so sec * 1000 fits easily in uint32_t.
 */
static uint32_t compute_relative_polling_ms(
    uint32_t last_timeout_sec,
    uint32_t now_sec,
    uint32_t is_initial_load
) {
    uint32_t wait_ms;
    uint32_t ds_reconnect_ms;
    uint32_t wait_sec;
    uint32_t next_timeout_sec;

    wait_sec = clamp_polling_sec(g_state.current_polling_sec);
    if (wait_sec == 0u) {
        wait_ms = WLPOL_INFINITE;
    } else {
        wait_ms = wait_sec * 1000u;
    }

    ds_reconnect_ms = clamp_ds_check_min(g_state.ds_connectivity_min) * 60000u;

    if ((g_state.current_state != POLL_STATE_DS_DOWNLOADED) &&
        (g_state.current_state != POLL_STATE_LOCAL_DOWNLOADED)) {
        if (wait_ms > ds_reconnect_ms) {
            wait_ms = ds_reconnect_ms;
        }
    }

    if ((is_initial_load == 0u) && (wait_ms != WLPOL_INFINITE)) {
        next_timeout_sec = last_timeout_sec + (wait_ms / 1000u);
        if (now_sec >= next_timeout_sec) {
            wait_ms = 0u;
        } else {
            wait_ms = (next_timeout_sec - now_sec) * 1000u;
        }
    }

    return wait_ms;
}

static void clear_policy_state_block(void) {
    uint32_t default_sec = g_state.default_polling_sec;
    uint32_t ds_min = g_state.ds_connectivity_min;
    g_state.current_polling_sec = default_sec;
    g_state.default_polling_sec = default_sec;
    g_state.ds_connectivity_min = ds_min;
    g_state.ds_incarnation = 0u;
    g_state.reg_incarnation = 0u;
    g_state.current_state = POLL_STATE_INITIAL;
    g_state.stats[STAT_TRANSITIONS_INITIAL]++;
}

/* --- Exported API --- */

WLPOL_EXPORT uint32_t wlpolicy_init(uint32_t default_poll_sec, uint32_t ds_check_min) {
    uint32_t i;

    zero_bytes((uint8_t *)&g_state, (uint32_t)sizeof(wlpolicy_state_t));
    for (i = 0u; i < MAX_EAPOL_ENTRIES; i++) {
        clear_entry(&g_active_list[i]);
        clear_entry(&g_pending_list[i]);
    }

    g_state.default_polling_sec =
        (default_poll_sec == 0u) ? DEFAULT_POLLING_INTERVAL_SEC : clamp_polling_sec(default_poll_sec);
    g_state.current_polling_sec = g_state.default_polling_sec;
    g_state.ds_connectivity_min = clamp_ds_check_min(ds_check_min);
    g_state.current_state = POLL_STATE_INITIAL;
    g_state.engine_inited = 1u;
    g_state.loop_started = 0u;
    g_state.last_wait_ms = compute_relative_polling_ms(0u, 0u, 1u);
    return ERROR_SUCCESS;
}

WLPOL_EXPORT void wlpolicy_reset(void) {
    wlpolicy_init(DEFAULT_POLLING_INTERVAL_SEC, DEFAULT_DS_CONNECTIVITY_CHECK);
}

WLPOL_EXPORT uint32_t wlpolicy_set_polling_interval(uint32_t interval_sec) {
    g_state.current_polling_sec = clamp_polling_sec(interval_sec);
    return g_state.current_polling_sec;
}

WLPOL_EXPORT uint32_t wlpolicy_set_ds_check_min(uint32_t minutes) {
    g_state.ds_connectivity_min = clamp_ds_check_min(minutes);
    return g_state.ds_connectivity_min;
}

/*
 * Mirrors StartStatePollingManager in net/layer2svc/wlpolicy/pastore.c:
 * attempts Directory Policy (DS) first, then Cache Policy, else Initial.
 */
WLPOL_EXPORT uint32_t wlpolicy_start_polling(
    uint32_t ds_ok,
    uint32_t ds_incarnation,
    uint32_t ds_poll_sec,
    uint32_t cache_ok,
    uint32_t cache_incarnation,
    uint32_t cache_poll_sec
) {
    if (ds_ok != 0u) {
        g_state.current_state = POLL_STATE_DS_DOWNLOADED;
        g_state.ds_incarnation = ds_incarnation;
        g_state.reg_incarnation = 0u;
        g_state.current_polling_sec =
            (ds_poll_sec == 0u) ? g_state.default_polling_sec : clamp_polling_sec(ds_poll_sec);
        g_state.stats[STAT_TRANSITIONS_DS]++;
        g_state.last_error = ERROR_SUCCESS;
        return g_state.current_state;
    }

    if (cache_ok != 0u) {
        g_state.current_state = POLL_STATE_CACHE_DOWNLOADED;
        g_state.ds_incarnation = 0u;
        g_state.reg_incarnation = cache_incarnation;
        g_state.current_polling_sec =
            (cache_poll_sec == 0u) ? g_state.default_polling_sec : clamp_polling_sec(cache_poll_sec);
        g_state.stats[STAT_TRANSITIONS_CACHE]++;
        g_state.last_error = ERROR_SUCCESS;
        return g_state.current_state;
    }

    clear_policy_state_block();
    g_state.last_error = ERROR_NOT_FOUND;
    return g_state.current_state;
}

/*
 * Mirrors OnPolicyPoll / ProcessDirectoryPolicyPollState /
 * MigrateFromDSToCache / ProcessCachePolicyPollState in pastore.c.
 */
WLPOL_EXPORT uint32_t wlpolicy_on_poll(
    uint32_t ds_reachable,
    uint32_t ds_incarnation,
    uint32_t dn_matches,
    uint32_t ds_poll_sec
) {
    g_state.stats[STAT_POLLS]++;

    if (g_state.current_state == POLL_STATE_DS_DOWNLOADED) {
        if (ds_reachable == 0u) {
            /* MigrateFromDSToCache */
            g_state.reg_incarnation = g_state.ds_incarnation;
            g_state.ds_incarnation = 0u;
            g_state.current_state = POLL_STATE_CACHE_DOWNLOADED;
            g_state.stats[STAT_TRANSITIONS_CACHE]++;
            return g_state.current_state;
        }
        if (ds_incarnation != g_state.ds_incarnation) {
            g_state.ds_incarnation = ds_incarnation;
            if (ds_poll_sec != 0u) {
                g_state.current_polling_sec = clamp_polling_sec(ds_poll_sec);
            }
        }
        return g_state.current_state;
    }

    if (g_state.current_state == POLL_STATE_CACHE_DOWNLOADED) {
        if (ds_reachable != 0u) {
            if (dn_matches != 0u) {
                /* MigrateFromCacheToDS or UpdateFromCacheToDS */
                g_state.ds_incarnation = ds_incarnation;
                g_state.reg_incarnation = 0u;
                g_state.current_state = POLL_STATE_DS_DOWNLOADED;
                if (ds_poll_sec != 0u) {
                    g_state.current_polling_sec = clamp_polling_sec(ds_poll_sec);
                }
                g_state.stats[STAT_TRANSITIONS_DS]++;
            } else {
                /* DN changed: reset via OnPolicyChangedEx */
                clear_policy_state_block();
            }
        }
        return g_state.current_state;
    }

    if (g_state.current_state == POLL_STATE_INITIAL) {
        if (ds_reachable != 0u) {
            g_state.current_state = POLL_STATE_DS_DOWNLOADED;
            g_state.ds_incarnation = ds_incarnation;
            g_state.reg_incarnation = 0u;
            g_state.current_polling_sec =
                (ds_poll_sec == 0u) ? g_state.default_polling_sec : clamp_polling_sec(ds_poll_sec);
            g_state.stats[STAT_TRANSITIONS_DS]++;
        }
        return g_state.current_state;
    }

    /* POLL_STATE_LOCAL_DOWNLOADED stays until explicit reload */
    return g_state.current_state;
}

/*
 * Mirrors ServiceStart wait-event dispatch in net/layer2svc/wlpolicy/loopmgr.c.
 */
WLPOL_EXPORT uint32_t wlpolicy_dispatch_event(uint32_t event_id, uint32_t now_sec) {
    uint32_t err = ERROR_SUCCESS;

    g_state.loop_started = 1u;

    switch (event_id) {
        case POLICY_ENGINE_STOP_EVENT:
            g_state.loop_started = 0u;
            g_state.stats[STAT_STOP_EVENTS]++;
            err = ERROR_SUCCESS;
            break;

        case REAPPLY_POLICY_801X:
            if (g_state.current_state != POLL_STATE_INITIAL) {
                g_state.stats[STAT_REAPPLY_8021X]++;
            }
            err = ERROR_SUCCESS;
            break;

        case NEW_DS_POLICY_EVENT:
            g_state.stats[STAT_DS_EVENTS]++;
            err = ERROR_SUCCESS;
            break;

        case FORCED_POLICY_RELOAD_EVENT:
            g_state.stats[STAT_FORCED_RELOADS]++;
            err = ERROR_SUCCESS;
            break;

        case WAIT_TIMEOUT_CODE:
            g_state.last_timeout_sec = now_sec;
            g_state.stats[STAT_TIMEOUTS]++;
            err = ERROR_SUCCESS;
            break;

        case WAIT_FAILED_CODE:
            g_state.loop_started = 0u;
            g_state.stats[STAT_ERRORS]++;
            err = WAIT_FAILED_CODE;
            break;

        default:
            g_state.loop_started = 0u;
            g_state.stats[STAT_ERRORS]++;
            err = ERROR_INVALID_PARAMETER;
            break;
    }

    g_state.last_error = err;
    g_state.last_wait_ms = compute_relative_polling_ms(g_state.last_timeout_sec, now_sec, 0u);
    return err;
}

WLPOL_EXPORT uint32_t wlpolicy_compute_wait_ms(
    uint32_t last_timeout_sec,
    uint32_t now_sec,
    uint32_t is_initial_load
) {
    g_state.last_wait_ms = compute_relative_polling_ms(last_timeout_sec, now_sec, is_initial_load);
    return g_state.last_wait_ms;
}

/*
 * Policy source priority resolution based on pastore.c and wlstructs.h:
 * Directory (1) > Registry/Cache (0) > WMI (3) > File (2).
 * avail_mask bit (1u << provider_id).
 */
WLPOL_EXPORT uint32_t wlpolicy_resolve_provider_priority(uint32_t avail_mask) {
    if ((avail_mask & (1u << WIRELESS_DIRECTORY_PROVIDER)) != 0u) {
        return WIRELESS_DIRECTORY_PROVIDER;
    }
    if ((avail_mask & (1u << WIRELESS_REGISTRY_PROVIDER)) != 0u) {
        return WIRELESS_REGISTRY_PROVIDER;
    }
    if ((avail_mask & (1u << WIRELESS_WMI_PROVIDER)) != 0u) {
        return WIRELESS_WMI_PROVIDER;
    }
    if ((avail_mask & (1u << WIRELESS_FILE_PROVIDER)) != 0u) {
        return WIRELESS_FILE_PROVIDER;
    }
    return WLPOL_INFINITE;
}

/*
 * Computes filter tie-breaker weight using constants from
 * net/layer2svc/wlpolicy/structs.h.
 */
WLPOL_EXPORT uint32_t wlpolicy_filter_weight(
    uint32_t specific_proto,
    uint32_t specific_src_port,
    uint32_t specific_dst_port,
    uint32_t addr_tie_breaker
) {
    uint32_t weight = 0u;
    if (specific_proto != 0u) {
        weight |= WEIGHT_SPECIFIC_PROTOCOL;
    }
    if (specific_src_port != 0u) {
        weight |= WEIGHT_SPECIFIC_SOURCE_PORT;
    }
    if (specific_dst_port != 0u) {
        weight |= WEIGHT_SPECIFIC_DESTINATION_PORT;
    }
    if (addr_tie_breaker != 0u) {
        weight |= WEIGHT_ADDRESS_TIE_BREAKER;
    }
    return weight;
}

/* --- EAPOL policy list & diff helpers (eapolpol.c) --- */

WLPOL_EXPORT uint32_t wlpolicy_clear_list(uint32_t which) {
    eapol_entry_t *list = get_list(which);
    uint32_t i;
    for (i = 0u; i < MAX_EAPOL_ENTRIES; i++) {
        clear_entry(&list[i]);
    }
    return ERROR_SUCCESS;
}

WLPOL_EXPORT uint32_t wlpolicy_set_ssid_byte(uint32_t which, uint32_t idx, uint32_t pos, uint8_t value) {
    eapol_entry_t *list;
    if ((idx >= MAX_EAPOL_ENTRIES) || (pos >= MAX_SSID_LEN)) {
        return ERROR_INVALID_PARAMETER;
    }
    list = get_list(which);
    list[idx].ssid[pos] = value;
    return ERROR_SUCCESS;
}

WLPOL_EXPORT uint32_t wlpolicy_get_ssid_byte(uint32_t which, uint32_t idx, uint32_t pos) {
    eapol_entry_t *list;
    if ((idx >= MAX_EAPOL_ENTRIES) || (pos >= MAX_SSID_LEN)) {
        return 0u;
    }
    list = get_list(which);
    return (uint32_t)list[idx].ssid[pos];
}

WLPOL_EXPORT uint32_t wlpolicy_set_eap_data_byte(uint32_t which, uint32_t idx, uint32_t pos, uint8_t value) {
    eapol_entry_t *list;
    if ((idx >= MAX_EAPOL_ENTRIES) || (pos >= MAX_EAP_DATA_LEN)) {
        return ERROR_INVALID_PARAMETER;
    }
    list = get_list(which);
    list[idx].eap_data[pos] = value;
    return ERROR_SUCCESS;
}

WLPOL_EXPORT uint32_t wlpolicy_upsert_entry(
    uint32_t which,
    uint32_t idx,
    uint32_t ssid_len,
    uint32_t enable_8021x,
    uint32_t mode_8021x,
    uint32_t eap_type,
    uint32_t eap_data_len
) {
    eapol_entry_t *e;
    if (idx >= MAX_EAPOL_ENTRIES) {
        return ERROR_INVALID_PARAMETER;
    }
    e = &get_list(which)[idx];
    e->active = 1u;
    e->ssid_len = (ssid_len > MAX_SSID_LEN) ? MAX_SSID_LEN : ssid_len;
    e->enable_8021x = enable_8021x;
    e->mode_8021x = mode_8021x;
    e->eap_type = eap_type;
    e->eap_data_len = (eap_data_len > MAX_EAP_DATA_LEN) ? MAX_EAP_DATA_LEN : eap_data_len;
    return ERROR_SUCCESS;
}

WLPOL_EXPORT uint32_t wlpolicy_set_entry_auth(
    uint32_t which,
    uint32_t idx,
    uint32_t machine_auth,
    uint32_t machine_auth_type,
    uint32_t guest_auth
) {
    eapol_entry_t *e;
    if (idx >= MAX_EAPOL_ENTRIES) {
        return ERROR_INVALID_PARAMETER;
    }
    e = &get_list(which)[idx];
    e->machine_auth = machine_auth;
    e->machine_auth_type = machine_auth_type;
    e->guest_auth = guest_auth;
    return ERROR_SUCCESS;
}

WLPOL_EXPORT uint32_t wlpolicy_set_entry_timers(
    uint32_t which,
    uint32_t idx,
    uint32_t max_start,
    uint32_t start_period,
    uint32_t auth_period,
    uint32_t held_period
) {
    eapol_entry_t *e;
    if (idx >= MAX_EAPOL_ENTRIES) {
        return ERROR_INVALID_PARAMETER;
    }
    e = &get_list(which)[idx];
    e->max_start = max_start;
    e->start_period = start_period;
    e->auth_period = auth_period;
    e->held_period = held_period;
    return ERROR_SUCCESS;
}

WLPOL_EXPORT uint32_t wlpolicy_compare_entries(uint32_t active_idx, uint32_t pending_idx) {
    const eapol_entry_t *a;
    const eapol_entry_t *b;
    uint32_t diff = 0u;

    if ((active_idx >= MAX_EAPOL_ENTRIES) || (pending_idx >= MAX_EAPOL_ENTRIES)) {
        return DIFF_FLAG_PRESENCE;
    }

    a = &g_active_list[active_idx];
    b = &g_pending_list[pending_idx];

    if (a->active != b->active) {
        return DIFF_FLAG_PRESENCE;
    }
    if (a->active == 0u) {
        return 0u;
    }

    if ((a->ssid_len != b->ssid_len) || (bytes_equal(a->ssid, b->ssid, a->ssid_len) == 0u)) {
        diff |= DIFF_FLAG_SSID;
    }
    if (a->enable_8021x != b->enable_8021x) {
        diff |= DIFF_FLAG_ENABLE_8021X;
    }
    if (a->mode_8021x != b->mode_8021x) {
        diff |= DIFF_FLAG_MODE_8021X;
    }
    if (a->eap_type != b->eap_type) {
        diff |= DIFF_FLAG_EAP_TYPE;
    }
    if ((a->eap_data_len != b->eap_data_len) ||
        (bytes_equal(a->eap_data, b->eap_data, a->eap_data_len) == 0u)) {
        diff |= DIFF_FLAG_EAP_DATA;
    }
    if ((a->machine_auth != b->machine_auth) ||
        (a->machine_auth_type != b->machine_auth_type)) {
        diff |= DIFF_FLAG_MACHINE_AUTH;
    }
    if (a->guest_auth != b->guest_auth) {
        diff |= DIFF_FLAG_GUEST_AUTH;
    }
    if ((a->max_start != b->max_start) ||
        (a->start_period != b->start_period) ||
        (a->auth_period != b->auth_period) ||
        (a->held_period != b->held_period)) {
        diff |= DIFF_FLAG_TIMERS_8021X;
    }

    return diff;
}

/*
 * Returns packed diff counts between active and pending lists:
 *   bits  0..7 : added
 *   bits  8..15: removed
 *   bits 16..23: modified
 *   bits 24..31: unchanged (active in both)
 */
WLPOL_EXPORT uint32_t wlpolicy_diff_lists(void) {
    uint32_t i;
    uint32_t added = 0u;
    uint32_t removed = 0u;
    uint32_t modified = 0u;
    uint32_t unchanged = 0u;

    g_state.stats[STAT_DIFF_RUNS]++;

    for (i = 0u; i < MAX_EAPOL_ENTRIES; i++) {
        uint8_t a_on = g_active_list[i].active;
        uint8_t p_on = g_pending_list[i].active;
        if ((a_on == 0u) && (p_on != 0u)) {
            added++;
        } else if ((a_on != 0u) && (p_on == 0u)) {
            removed++;
        } else if ((a_on != 0u) && (p_on != 0u)) {
            if (wlpolicy_compare_entries(i, i) != 0u) {
                modified++;
            } else {
                unchanged++;
            }
        }
    }

    return (added & 0xFFu) |
           ((removed & 0xFFu) << 8u) |
           ((modified & 0xFFu) << 16u) |
           ((unchanged & 0xFFu) << 24u);
}

WLPOL_EXPORT uint32_t wlpolicy_commit_pending(void) {
    uint32_t i;
    uint32_t active_count = 0u;

    for (i = 0u; i < MAX_EAPOL_ENTRIES; i++) {
        copy_entry(&g_active_list[i], &g_pending_list[i]);
        if (g_active_list[i].active != 0u) {
            active_count++;
        }
    }

    g_state.stats[STAT_COMMITS]++;
    return active_count;
}

WLPOL_EXPORT uint32_t wlpolicy_entry_count(uint32_t which) {
    const eapol_entry_t *list = get_list(which);
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_EAPOL_ENTRIES; i++) {
        if (list[i].active != 0u) {
            count++;
        }
    }
    return count;
}

WLPOL_EXPORT uint32_t wlpolicy_get_entry_field(uint32_t which, uint32_t idx, uint32_t field_id) {
    const eapol_entry_t *e;
    if (idx >= MAX_EAPOL_ENTRIES) {
        return 0u;
    }
    e = &get_list(which)[idx];

    switch (field_id) {
        case FIELD_ACTIVE:            return (uint32_t)e->active;
        case FIELD_SSID_LEN:          return e->ssid_len;
        case FIELD_ENABLE_8021X:      return e->enable_8021x;
        case FIELD_MODE_8021X:        return e->mode_8021x;
        case FIELD_EAP_TYPE:          return e->eap_type;
        case FIELD_EAP_DATA_LEN:      return e->eap_data_len;
        case FIELD_MACHINE_AUTH:      return e->machine_auth;
        case FIELD_MACHINE_AUTH_TYPE: return e->machine_auth_type;
        case FIELD_GUEST_AUTH:        return e->guest_auth;
        case FIELD_MAX_START:         return e->max_start;
        case FIELD_START_PERIOD:      return e->start_period;
        case FIELD_AUTH_PERIOD:       return e->auth_period;
        case FIELD_HELD_PERIOD:       return e->held_period;
        default:                      return 0u;
    }
}

/* --- State & stats getters --- */

WLPOL_EXPORT uint32_t wlpolicy_get_state(void) {
    return g_state.current_state;
}

WLPOL_EXPORT uint32_t wlpolicy_get_current_interval_sec(void) {
    return g_state.current_polling_sec;
}

WLPOL_EXPORT uint32_t wlpolicy_get_default_interval_sec(void) {
    return g_state.default_polling_sec;
}

WLPOL_EXPORT uint32_t wlpolicy_get_ds_check_min(void) {
    return g_state.ds_connectivity_min;
}

WLPOL_EXPORT uint32_t wlpolicy_get_ds_incarnation(void) {
    return g_state.ds_incarnation;
}

WLPOL_EXPORT uint32_t wlpolicy_get_reg_incarnation(void) {
    return g_state.reg_incarnation;
}

WLPOL_EXPORT uint32_t wlpolicy_get_loop_running(void) {
    return g_state.loop_started;
}

WLPOL_EXPORT uint32_t wlpolicy_get_last_wait_ms(void) {
    return g_state.last_wait_ms;
}

WLPOL_EXPORT uint32_t wlpolicy_get_stat(uint32_t stat_id) {
    if (stat_id >= STAT_COUNT) {
        return 0u;
    }
    return g_state.stats[stat_id];
}
