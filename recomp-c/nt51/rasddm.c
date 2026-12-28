/*
 * nt51-rasddm.c - Windows XP SP1 RAS Demand-Dial Manager (mprddm.dll)
 * Freestanding C->WASM port of the DDM server device state machine,
 * connection object table, auth-retry and idle/session quota helpers,
 * and RAS_SERVER_STATS aggregate counters.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rras/ras/ddm/ddm.h       - DEV_OBJ_STATE, SECURITY_STATE,
 *                                  CONN_OBJ_* and DEV_OBJ_* flags,
 *                                  DISC_TIMEOUT_CALLBACK (10),
 *                                  DISC_TIMEOUT_AUTHFAILURE (3),
 *                                  HW_FAILURE_WAIT_TIME (10),
 *                                  HW_FAILURE_CNT (6),
 *                                  DEVICE_OBJECT, CONNECTION_OBJECT,
 *                                  DDM_CONFIG_INFO
 *   net/rras/ras/inc/ddmparms.h  - DEF/MIN/MAX_AUTHENTICATERETRIES (2/0/10),
 *                                  DEF/MIN/MAX_AUTHENTICATETIME (120/20/600),
 *                                  DEF/MIN/MAX_CALLBACKTIME (2/2/12),
 *                                  DEF/MIN/MAX_AUTODISCONNECTTIME (0/0/inf),
 *                                  DEF_NUMCALLBACKRETRIES (0)
 *   net/rras/ras/ddm/connobj.c   - ConnObjAllocateAndInit,
 *                                  ConnObjInsertInTable, ConnObjGetPointer,
 *                                  ConnObjHashConnHandleToBucket,
 *                                  ConnObjRemove, ConnObjAddLink,
 *                                  ConnObjRemoveLink
 *   net/rras/ras/ddm/devobj.c    - DeviceObjAllocAndInitialize,
 *                                  DeviceObjHashPortToBucket
 *   net/rras/ras/ddm/adminapi.c  - DDMAdminInterfaceConnect state checks
 *   net/rras/ras/ddm/registry.c  - DDMRegParams bounds clamping
 *
 * ABI rules:
 *   Exported functions use uint32_t parameters and return values only
 *   (no signed char / signext i8 issues).
 *   Zero libc imports: static byte loops instead of memset/memcpy.
 *   All large state is static to stay well under the 64 KiB wasm32 stack.
 *   No 64-bit multiplication (__multi3).
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 DDM constants (ddm.h and ddmparms.h)                        */
/* ------------------------------------------------------------------ */

#define DDM_HW_FAILURE_WAIT_TIME        10u
#define DDM_HW_FAILURE_CNT              6u
#define DDM_DISC_TIMEOUT_CALLBACK       10u
#define DDM_DISC_TIMEOUT_AUTHFAILURE    3u
#define DDM_ANNOUNCE_PRESENCE_TIMEOUT   120u

#define DDM_MIN_DEVICE_TABLE_SIZE       5u
#define DDM_MAX_DEVICE_TABLE_SIZE       17u

#define DDM_DEF_AUTHENTICATERETRIES     2u
#define DDM_MIN_AUTHENTICATERETRIES     0u
#define DDM_MAX_AUTHENTICATERETRIES     10u

#define DDM_DEF_AUTHENTICATETIME        120u
#define DDM_MIN_AUTHENTICATETIME        20u
#define DDM_MAX_AUTHENTICATETIME        600u

#define DDM_DEF_CALLBACKTIME            2u
#define DDM_MIN_CALLBACKTIME            2u
#define DDM_MAX_CALLBACKTIME            12u

#define DDM_DEF_AUTODISCONNECTTIME      0u

/* NT 5.1 DEV_OBJ_STATE values (ddm.h) */
#define NT_DEV_OBJ_LISTENING            0u
#define NT_DEV_OBJ_LISTEN_COMPLETE      1u
#define NT_DEV_OBJ_RECEIVING_FRAME      2u
#define NT_DEV_OBJ_HW_FAILURE           3u
#define NT_DEV_OBJ_AUTH_IS_ACTIVE       4u
#define NT_DEV_OBJ_ACTIVE               5u
#define NT_DEV_OBJ_CALLBACK_DISCONNECTING 6u
#define NT_DEV_OBJ_CALLBACK_DISCONNECTED  7u
#define NT_DEV_OBJ_CALLBACK_CONNECTING  8u
#define NT_DEV_OBJ_CLOSING              9u
#define NT_DEV_OBJ_CLOSED               10u

/* Connection object flags (ddm.h) */
#define CONN_OBJ_IS_PPP                     0x00000001u
#define CONN_OBJ_MESSENGER_PRESENT          0x00000004u
#define CONN_OBJ_PROJECTIONS_NOTIFIED       0x00000008u
#define CONN_OBJ_NOTIFY_OF_DISCONNECTION    0x00000010u
#define CONN_OBJ_DISCONNECT_INITIATED       0x00000020u

/* Device object flags (ddm.h) */
#define DEV_OBJ_IS_PPP                      0x00000002u
#define DEV_OBJ_MARKED_AS_INUSE             0x00000008u
#define DEV_OBJ_ALLOW_ROUTERS               0x00000040u
#define DEV_OBJ_ALLOW_CLIENTS               0x00000080u
#define DEV_OBJ_PPP_IS_ACTIVE               0x00001000u
#define DEV_OBJ_AUTH_ACTIVE                 0x00004000u

/* ------------------------------------------------------------------ */
/* Simplified DDM server device FSM states and events                 */
/* ------------------------------------------------------------------ */

#define DDM_DEV_LISTENING               0u
#define DDM_DEV_CONNECTED               1u
#define DDM_DEV_AUTHENTICATING          2u
#define DDM_DEV_CALLBACK_WAIT           3u
#define DDM_DEV_DISCONNECTING           4u
#define DDM_DEV_CLOSED                  5u
#define DDM_DEV_DISABLED                6u
#define DDM_DEV_STATE_COUNT             7u
#define DDM_DEV_STATE_INVALID           0xFFFFFFFFu

#define DDM_EVT_OPEN                    0u
#define DDM_EVT_LISTEN_OK               1u
#define DDM_EVT_AUTH_OK                 2u
#define DDM_EVT_AUTH_FAIL               3u
#define DDM_EVT_CALLBACK_REQ            4u
#define DDM_EVT_CALLBACK_CONNECT        5u
#define DDM_EVT_CALLBACK_TIMEOUT        6u
#define DDM_EVT_DISCONNECT              7u
#define DDM_EVT_CLOSE_DONE              8u
#define DDM_EVT_DISABLE                 9u
#define DDM_EVT_ENABLE                  10u
#define DDM_EVT_REPOST_LISTEN           11u

/* Disconnect reasons */
#define DDM_REASON_NONE                 0u
#define DDM_REASON_USER_REQUEST         1u
#define DDM_REASON_ADMIN_REQUEST        2u
#define DDM_REASON_AUTH_FAILURE         3u
#define DDM_REASON_IDLE_TIMEOUT         4u
#define DDM_REASON_SESSION_TIMEOUT      5u
#define DDM_REASON_AUTH_TIMEOUT         6u
#define DDM_REASON_CALLBACK_TIMEOUT     7u
#define DDM_REASON_HARDWARE_FAILURE     8u

/* Connection table field selectors for ddm_conn_query_field */
#define DDM_CF_CONN_ID                  0u
#define DDM_CF_DEV_IDX                  1u
#define DDM_CF_STATE                    2u
#define DDM_CF_FLAGS                    3u
#define DDM_CF_USERNAME_HASH            4u
#define DDM_CF_AUTH_RETRIES             5u
#define DDM_CF_IP_ADDR                  6u
#define DDM_CF_BYTES_IN                 7u
#define DDM_CF_BYTES_OUT                8u
#define DDM_CF_START_TICK               9u
#define DDM_CF_LAST_ACTIVITY_TICK       10u
#define DDM_CF_DISCONNECT_REASON        11u
#define DDM_CF_ACTIVE_LINKS             12u
#define DDM_CF_IN_USE                   13u

/* RAS_SERVER_STATS field selectors for ddm_stats_get */
#define DDM_STAT_TOTAL_CONNECTIONS      0u
#define DDM_STAT_ACTIVE_CONNECTIONS     1u
#define DDM_STAT_PEAK_CONNECTIONS       2u
#define DDM_STAT_TOTAL_AUTH_FAILURES    3u
#define DDM_STAT_TOTAL_TIMEOUTS         4u
#define DDM_STAT_IDLE_TIMEOUTS          5u
#define DDM_STAT_SESSION_TIMEOUTS       6u
#define DDM_STAT_AUTH_TIMEOUTS          7u
#define DDM_STAT_CALLBACK_TIMEOUTS      8u
#define DDM_STAT_TOTAL_BYTES_IN         9u
#define DDM_STAT_TOTAL_BYTES_OUT        10u

/* Table sizes */
#define DDM_MAX_DEVICES                 16u
#define DDM_MAX_CONNECTIONS             16u
#define DDM_SCRATCH_SIZE                256u
#define DDM_INVALID_IDX                 0xFFFFFFFFu

/* ------------------------------------------------------------------ */
/* Data structures                                                    */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t state;
    uint32_t flags;
    uint32_t conn_id;
    uint32_t hw_error_count;
    uint32_t total_calls;
} ddm_device_t;

typedef struct {
    uint32_t in_use;
    uint32_t conn_id;
    uint32_t dev_idx;
    uint32_t state;
    uint32_t flags;
    uint32_t username_hash;
    uint32_t auth_retries;
    uint32_t ip_addr;
    uint32_t bytes_in;
    uint32_t bytes_out;
    uint32_t start_tick;
    uint32_t last_activity_tick;
    uint32_t auth_start_tick;
    uint32_t callback_start_tick;
    uint32_t disconnect_reason;
    uint32_t active_links;
} ddm_conn_t;

typedef struct {
    uint32_t max_auth_retries;
    uint32_t auth_timeout;
    uint32_t idle_timeout;
    uint32_t max_session_time;
    uint32_t callback_timeout;
} ddm_config_t;

typedef struct {
    uint32_t total_connections;
    uint32_t active_connections;
    uint32_t peak_connections;
    uint32_t total_auth_failures;
    uint32_t total_timeouts;
    uint32_t idle_timeouts;
    uint32_t session_timeouts;
    uint32_t auth_timeouts;
    uint32_t callback_timeouts;
    uint32_t total_bytes_in;
    uint32_t total_bytes_out;
} ddm_stats_t;

/* ------------------------------------------------------------------ */
/* Static state (zero heap, zero libc, minimal wasm stack usage)      */
/* ------------------------------------------------------------------ */

static ddm_device_t g_devices[DDM_MAX_DEVICES];
static ddm_conn_t   g_conns[DDM_MAX_CONNECTIONS];
static ddm_config_t g_cfg;
static ddm_stats_t  g_stats;
static uint32_t     g_next_conn_id;
static uint32_t     g_last_disconnect_reason;
static uint32_t     g_initialized;
static uint8_t      g_scratch[DDM_SCRATCH_SIZE];

/* ------------------------------------------------------------------ */
/* Internal helpers (no libc memcpy/memset)                           */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t sat_add_u32(uint32_t a, uint32_t b) {
    uint32_t sum = a + b;
    if (sum < a) {
        return 0xFFFFFFFFu;
    }
    return sum;
}

static uint32_t clamp_u32(uint32_t val, uint32_t lo, uint32_t hi) {
    if (val < lo) {
        return lo;
    }
    if (val > hi) {
        return hi;
    }
    return val;
}

static uint32_t map_to_nt_dev_state(uint32_t state) {
    switch (state) {
        case DDM_DEV_LISTENING:      return NT_DEV_OBJ_LISTENING;
        case DDM_DEV_CONNECTED:      return NT_DEV_OBJ_ACTIVE;
        case DDM_DEV_AUTHENTICATING: return NT_DEV_OBJ_AUTH_IS_ACTIVE;
        case DDM_DEV_CALLBACK_WAIT:  return NT_DEV_OBJ_CALLBACK_DISCONNECTED;
        case DDM_DEV_DISCONNECTING:  return NT_DEV_OBJ_CLOSING;
        case DDM_DEV_CLOSED:         return NT_DEV_OBJ_CLOSED;
        case DDM_DEV_DISABLED:       return NT_DEV_OBJ_HW_FAILURE;
        default:                     return NT_DEV_OBJ_CLOSED;
    }
}

static void zero_conn_slot(uint32_t slot) {
    zero_bytes((uint8_t *)&g_conns[slot], (uint32_t)sizeof(ddm_conn_t));
}

static void zero_stats(void) {
    zero_bytes((uint8_t *)&g_stats, (uint32_t)sizeof(ddm_stats_t));
}

static void ensure_init(void) {
    uint32_t i;
    if (g_initialized != 0u) {
        return;
    }
    zero_bytes((uint8_t *)g_devices, (uint32_t)sizeof(g_devices));
    zero_bytes((uint8_t *)g_conns, (uint32_t)sizeof(g_conns));
    zero_stats();
    for (i = 0u; i < DDM_MAX_DEVICES; i++) {
        g_devices[i].state = DDM_DEV_CLOSED;
        g_devices[i].flags = DEV_OBJ_ALLOW_CLIENTS;
        g_devices[i].hw_error_count = DDM_HW_FAILURE_CNT;
    }
    g_cfg.max_auth_retries = DDM_DEF_AUTHENTICATERETRIES;
    g_cfg.auth_timeout     = DDM_DEF_AUTHENTICATETIME;
    g_cfg.idle_timeout     = DDM_DEF_AUTODISCONNECTTIME;
    g_cfg.max_session_time = 0u;
    g_cfg.callback_timeout = DDM_DEF_CALLBACKTIME;
    g_next_conn_id = 1u;
    g_last_disconnect_reason = DDM_REASON_NONE;
    g_initialized = 1u;
}

static uint32_t find_conn_slot(uint32_t conn_id) {
    uint32_t i;
    if (conn_id == 0u) {
        return DDM_INVALID_IDX;
    }
    for (i = 0u; i < DDM_MAX_CONNECTIONS; i++) {
        if (g_conns[i].in_use != 0u && g_conns[i].conn_id == conn_id) {
            return i;
        }
    }
    return DDM_INVALID_IDX;
}

static uint32_t find_free_conn_slot(void) {
    uint32_t i;
    for (i = 0u; i < DDM_MAX_CONNECTIONS; i++) {
        if (g_conns[i].in_use == 0u) {
            return i;
        }
    }
    return DDM_INVALID_IDX;
}

static uint32_t next_state_pure(uint32_t state, uint32_t event) {
    switch (event) {
        case DDM_EVT_OPEN:
            if (state == DDM_DEV_CLOSED || state == DDM_DEV_DISABLED) {
                return DDM_DEV_LISTENING;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_LISTEN_OK:
            if (state == DDM_DEV_LISTENING) {
                return DDM_DEV_AUTHENTICATING;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_AUTH_OK:
            if (state == DDM_DEV_AUTHENTICATING) {
                return DDM_DEV_CONNECTED;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_AUTH_FAIL:
            if (state == DDM_DEV_AUTHENTICATING) {
                return DDM_DEV_DISCONNECTING;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_CALLBACK_REQ:
            if (state == DDM_DEV_AUTHENTICATING) {
                return DDM_DEV_CALLBACK_WAIT;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_CALLBACK_CONNECT:
            if (state == DDM_DEV_CALLBACK_WAIT) {
                return DDM_DEV_CONNECTED;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_CALLBACK_TIMEOUT:
            if (state == DDM_DEV_CALLBACK_WAIT) {
                return DDM_DEV_DISCONNECTING;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_DISCONNECT:
            if (state == DDM_DEV_LISTENING ||
                state == DDM_DEV_AUTHENTICATING ||
                state == DDM_DEV_CONNECTED ||
                state == DDM_DEV_CALLBACK_WAIT) {
                return DDM_DEV_DISCONNECTING;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_CLOSE_DONE:
            if (state == DDM_DEV_DISCONNECTING) {
                return DDM_DEV_CLOSED;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_DISABLE:
            if (state == DDM_DEV_CLOSED || state == DDM_DEV_LISTENING) {
                return DDM_DEV_DISABLED;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_ENABLE:
            if (state == DDM_DEV_DISABLED) {
                return DDM_DEV_CLOSED;
            }
            return DDM_DEV_STATE_INVALID;

        case DDM_EVT_REPOST_LISTEN:
            if (state == DDM_DEV_CLOSED || state == DDM_DEV_DISCONNECTING) {
                return DDM_DEV_LISTENING;
            }
            return DDM_DEV_STATE_INVALID;

        default:
            return DDM_DEV_STATE_INVALID;
    }
}

static uint32_t disconnect_slot_internal(uint32_t slot, uint32_t reason) {
    uint32_t dev_idx;
    if (slot >= DDM_MAX_CONNECTIONS || g_conns[slot].in_use == 0u) {
        return 0u;
    }
    dev_idx = g_conns[slot].dev_idx;
    g_last_disconnect_reason = reason;

    if (reason == DDM_REASON_IDLE_TIMEOUT) {
        g_stats.idle_timeouts = sat_add_u32(g_stats.idle_timeouts, 1u);
        g_stats.total_timeouts = sat_add_u32(g_stats.total_timeouts, 1u);
    } else if (reason == DDM_REASON_SESSION_TIMEOUT) {
        g_stats.session_timeouts = sat_add_u32(g_stats.session_timeouts, 1u);
        g_stats.total_timeouts = sat_add_u32(g_stats.total_timeouts, 1u);
    } else if (reason == DDM_REASON_AUTH_TIMEOUT) {
        g_stats.auth_timeouts = sat_add_u32(g_stats.auth_timeouts, 1u);
        g_stats.total_timeouts = sat_add_u32(g_stats.total_timeouts, 1u);
    } else if (reason == DDM_REASON_CALLBACK_TIMEOUT) {
        g_stats.callback_timeouts = sat_add_u32(g_stats.callback_timeouts, 1u);
        g_stats.total_timeouts = sat_add_u32(g_stats.total_timeouts, 1u);
    }

    if (dev_idx < DDM_MAX_DEVICES) {
        if (g_devices[dev_idx].state != DDM_DEV_CLOSED &&
            g_devices[dev_idx].state != DDM_DEV_DISABLED) {
            g_devices[dev_idx].state = DDM_DEV_DISCONNECTING;
        }
        g_devices[dev_idx].flags &= ~(DEV_OBJ_MARKED_AS_INUSE |
                                      DEV_OBJ_PPP_IS_ACTIVE |
                                      DEV_OBJ_AUTH_ACTIVE);
        g_devices[dev_idx].conn_id = 0u;
    }

    if (g_stats.active_connections > 0u) {
        g_stats.active_connections -= 1u;
    }

    zero_conn_slot(slot);
    return 1u;
}

/* ------------------------------------------------------------------ */
/* Exported lifecycle and configuration API                           */
/* ------------------------------------------------------------------ */

WASM_EXPORT
void ddm_reset(void) {
    g_initialized = 0u;
    ensure_init();
}

WASM_EXPORT
uint32_t ddm_configure(
    uint32_t max_auth_retries,
    uint32_t auth_timeout,
    uint32_t idle_timeout,
    uint32_t max_session_time,
    uint32_t callback_timeout
) {
    ensure_init();
    /* Clamp per NT 5.1 registry.c / ddmparms.h ranges */
    g_cfg.max_auth_retries = clamp_u32(
        max_auth_retries,
        DDM_MIN_AUTHENTICATERETRIES,
        DDM_MAX_AUTHENTICATERETRIES
    );
    g_cfg.auth_timeout = clamp_u32(
        auth_timeout,
        DDM_MIN_AUTHENTICATETIME,
        DDM_MAX_AUTHENTICATETIME
    );
    g_cfg.idle_timeout = idle_timeout;
    g_cfg.max_session_time = max_session_time;
    g_cfg.callback_timeout = clamp_u32(
        callback_timeout,
        DDM_MIN_CALLBACKTIME,
        DDM_MAX_CALLBACKTIME
    );
    return 1u;
}

WASM_EXPORT
uint32_t ddm_get_max_auth_retries(void) {
    ensure_init();
    return g_cfg.max_auth_retries;
}

WASM_EXPORT
uint32_t ddm_get_auth_timeout(void) {
    ensure_init();
    return g_cfg.auth_timeout;
}

WASM_EXPORT
uint32_t ddm_get_idle_timeout(void) {
    ensure_init();
    return g_cfg.idle_timeout;
}

WASM_EXPORT
uint32_t ddm_get_max_session_time(void) {
    ensure_init();
    return g_cfg.max_session_time;
}

WASM_EXPORT
uint32_t ddm_get_callback_timeout(void) {
    ensure_init();
    return g_cfg.callback_timeout;
}

WASM_EXPORT
uint32_t ddm_get_last_disconnect_reason(void) {
    ensure_init();
    return g_last_disconnect_reason;
}

WASM_EXPORT
uint32_t ddm_get_scratch_ptr(void) {
    return (uint32_t)(unsigned long)g_scratch;
}

WASM_EXPORT
uint32_t ddm_get_scratch_size(void) {
    return DDM_SCRATCH_SIZE;
}

/* FNV-1a 32-bit hash over ASCII username bytes */
WASM_EXPORT
uint32_t ddm_hash_username(uint32_t ptr, uint32_t len) {
    const uint8_t *p = (const uint8_t *)(unsigned long)ptr;
    uint32_t hash = 2166136261u;
    uint32_t i;
    if (ptr == 0u) {
        return 0u;
    }
    if (len > DDM_SCRATCH_SIZE) {
        len = DDM_SCRATCH_SIZE;
    }
    for (i = 0u; i < len; i++) {
        hash ^= (uint32_t)p[i];
        hash *= 16777619u;
    }
    return hash;
}

/* ------------------------------------------------------------------ */
/* Device Object FSM exports                                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ddm_dev_next_state(uint32_t state, uint32_t event) {
    return next_state_pure(state, event);
}

WASM_EXPORT
uint32_t ddm_dev_get_state(uint32_t dev_idx) {
    ensure_init();
    if (dev_idx >= DDM_MAX_DEVICES) {
        return DDM_DEV_STATE_INVALID;
    }
    return g_devices[dev_idx].state;
}

WASM_EXPORT
uint32_t ddm_dev_get_nt_state(uint32_t dev_idx) {
    ensure_init();
    if (dev_idx >= DDM_MAX_DEVICES) {
        return DDM_DEV_STATE_INVALID;
    }
    return map_to_nt_dev_state(g_devices[dev_idx].state);
}

WASM_EXPORT
uint32_t ddm_dev_get_flags(uint32_t dev_idx) {
    ensure_init();
    if (dev_idx >= DDM_MAX_DEVICES) {
        return 0u;
    }
    return g_devices[dev_idx].flags;
}

WASM_EXPORT
uint32_t ddm_dev_get_conn_id(uint32_t dev_idx) {
    ensure_init();
    if (dev_idx >= DDM_MAX_DEVICES) {
        return 0u;
    }
    return g_devices[dev_idx].conn_id;
}

WASM_EXPORT
uint32_t ddm_dev_transition(uint32_t dev_idx, uint32_t event) {
    uint32_t cur;
    uint32_t nxt;
    ensure_init();
    if (dev_idx >= DDM_MAX_DEVICES) {
        return DDM_DEV_STATE_INVALID;
    }
    cur = g_devices[dev_idx].state;
    nxt = next_state_pure(cur, event);
    if (nxt == DDM_DEV_STATE_INVALID) {
        return DDM_DEV_STATE_INVALID;
    }
    g_devices[dev_idx].state = nxt;
    if (nxt == DDM_DEV_AUTHENTICATING) {
        g_devices[dev_idx].flags |= (DEV_OBJ_MARKED_AS_INUSE | DEV_OBJ_AUTH_ACTIVE);
    } else if (nxt == DDM_DEV_CONNECTED) {
        g_devices[dev_idx].flags |= (DEV_OBJ_MARKED_AS_INUSE | DEV_OBJ_PPP_IS_ACTIVE);
        g_devices[dev_idx].flags &= ~DEV_OBJ_AUTH_ACTIVE;
    } else if (nxt == DDM_DEV_CLOSED || nxt == DDM_DEV_DISABLED || nxt == DDM_DEV_LISTENING) {
        g_devices[dev_idx].flags &= ~(DEV_OBJ_MARKED_AS_INUSE |
                                      DEV_OBJ_PPP_IS_ACTIVE |
                                      DEV_OBJ_AUTH_ACTIVE);
    }
    return nxt;
}

/* DeviceObjHashPortToBucket (devobj.c) */
WASM_EXPORT
uint32_t ddm_dev_hash_bucket(uint32_t port_handle, uint32_t num_buckets) {
    if (num_buckets == 0u) {
        num_buckets = DDM_MIN_DEVICE_TABLE_SIZE;
    }
    return port_handle % num_buckets;
}

/* ------------------------------------------------------------------ */
/* Connection Object table exports (connobj.c)                        */
/* ------------------------------------------------------------------ */

/* ConnObjHashConnHandleToBucket (connobj.c) */
WASM_EXPORT
uint32_t ddm_conn_hash_bucket(uint32_t conn_id, uint32_t num_buckets) {
    if (num_buckets == 0u) {
        num_buckets = DDM_MIN_DEVICE_TABLE_SIZE;
    }
    return conn_id % num_buckets;
}

WASM_EXPORT
uint32_t ddm_conn_connect(
    uint32_t dev_idx,
    uint32_t username_hash,
    uint32_t ip_addr,
    uint32_t now_tick
) {
    uint32_t slot;
    uint32_t id;
    ensure_init();
    if (dev_idx >= DDM_MAX_DEVICES) {
        return 0u;
    }
    if (g_devices[dev_idx].state == DDM_DEV_DISABLED ||
        g_devices[dev_idx].conn_id != 0u) {
        return 0u;
    }
    slot = find_free_conn_slot();
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }

    id = g_next_conn_id;
    g_next_conn_id += 1u;
    if (g_next_conn_id == 0u) {
        g_next_conn_id = 1u;
    }

    zero_conn_slot(slot);
    g_conns[slot].in_use = 1u;
    g_conns[slot].conn_id = id;
    g_conns[slot].dev_idx = dev_idx;
    g_conns[slot].state = DDM_DEV_AUTHENTICATING;
    g_conns[slot].flags = CONN_OBJ_IS_PPP;
    g_conns[slot].username_hash = username_hash;
    g_conns[slot].auth_retries = 0u;
    g_conns[slot].ip_addr = ip_addr;
    g_conns[slot].bytes_in = 0u;
    g_conns[slot].bytes_out = 0u;
    g_conns[slot].start_tick = now_tick;
    g_conns[slot].last_activity_tick = now_tick;
    g_conns[slot].auth_start_tick = now_tick;
    g_conns[slot].callback_start_tick = 0u;
    g_conns[slot].disconnect_reason = DDM_REASON_NONE;
    g_conns[slot].active_links = 1u;

    g_devices[dev_idx].state = DDM_DEV_AUTHENTICATING;
    g_devices[dev_idx].flags |= (DEV_OBJ_MARKED_AS_INUSE | DEV_OBJ_AUTH_ACTIVE);
    g_devices[dev_idx].conn_id = id;
    g_devices[dev_idx].total_calls = sat_add_u32(g_devices[dev_idx].total_calls, 1u);

    g_stats.total_connections = sat_add_u32(g_stats.total_connections, 1u);
    g_stats.active_connections += 1u;
    if (g_stats.active_connections > g_stats.peak_connections) {
        g_stats.peak_connections = g_stats.active_connections;
    }

    return id;
}

WASM_EXPORT
uint32_t ddm_conn_auth_ok(uint32_t conn_id, uint32_t now_tick) {
    uint32_t slot;
    uint32_t dev_idx;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    if (g_conns[slot].state != DDM_DEV_AUTHENTICATING) {
        return 0u;
    }
    g_conns[slot].state = DDM_DEV_CONNECTED;
    g_conns[slot].flags |= CONN_OBJ_PROJECTIONS_NOTIFIED;
    g_conns[slot].last_activity_tick = now_tick;

    dev_idx = g_conns[slot].dev_idx;
    if (dev_idx < DDM_MAX_DEVICES) {
        g_devices[dev_idx].state = DDM_DEV_CONNECTED;
        g_devices[dev_idx].flags |= (DEV_OBJ_MARKED_AS_INUSE | DEV_OBJ_PPP_IS_ACTIVE);
        g_devices[dev_idx].flags &= ~DEV_OBJ_AUTH_ACTIVE;
    }
    return 1u;
}

/*
 * Records an authentication failure on conn_id.
 * Returns:
 *   0 = invalid conn_id or not in AUTHENTICATING state
 *   1 = retry allowed (auth_retries < max_auth_retries)
 *   2 = auth retry cap reached; connection disconnected (DDM_REASON_AUTH_FAILURE)
 */
WASM_EXPORT
uint32_t ddm_conn_auth_fail(uint32_t conn_id, uint32_t now_tick) {
    uint32_t slot;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    if (g_conns[slot].state != DDM_DEV_AUTHENTICATING) {
        return 0u;
    }
    g_conns[slot].auth_retries = sat_add_u32(g_conns[slot].auth_retries, 1u);
    g_conns[slot].last_activity_tick = now_tick;
    g_stats.total_auth_failures = sat_add_u32(g_stats.total_auth_failures, 1u);

    if (g_conns[slot].auth_retries >= g_cfg.max_auth_retries) {
        g_conns[slot].disconnect_reason = DDM_REASON_AUTH_FAILURE;
        g_conns[slot].flags |= CONN_OBJ_DISCONNECT_INITIATED;
        disconnect_slot_internal(slot, DDM_REASON_AUTH_FAILURE);
        return 2u;
    }
    return 1u;
}

WASM_EXPORT
uint32_t ddm_conn_request_callback(uint32_t conn_id, uint32_t now_tick) {
    uint32_t slot;
    uint32_t dev_idx;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    if (g_conns[slot].state != DDM_DEV_AUTHENTICATING) {
        return 0u;
    }
    g_conns[slot].state = DDM_DEV_CALLBACK_WAIT;
    g_conns[slot].callback_start_tick = now_tick;
    g_conns[slot].last_activity_tick = now_tick;

    dev_idx = g_conns[slot].dev_idx;
    if (dev_idx < DDM_MAX_DEVICES) {
        g_devices[dev_idx].state = DDM_DEV_CALLBACK_WAIT;
        g_devices[dev_idx].flags &= ~DEV_OBJ_AUTH_ACTIVE;
    }
    return 1u;
}

WASM_EXPORT
uint32_t ddm_conn_complete_callback(uint32_t conn_id, uint32_t now_tick) {
    uint32_t slot;
    uint32_t dev_idx;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    if (g_conns[slot].state != DDM_DEV_CALLBACK_WAIT) {
        return 0u;
    }
    g_conns[slot].state = DDM_DEV_CONNECTED;
    g_conns[slot].flags |= CONN_OBJ_PROJECTIONS_NOTIFIED;
    g_conns[slot].last_activity_tick = now_tick;

    dev_idx = g_conns[slot].dev_idx;
    if (dev_idx < DDM_MAX_DEVICES) {
        g_devices[dev_idx].state = DDM_DEV_CONNECTED;
        g_devices[dev_idx].flags |= (DEV_OBJ_MARKED_AS_INUSE | DEV_OBJ_PPP_IS_ACTIVE);
    }
    return 1u;
}

WASM_EXPORT
uint32_t ddm_conn_record_io(
    uint32_t conn_id,
    uint32_t bytes_in_delta,
    uint32_t bytes_out_delta,
    uint32_t now_tick
) {
    uint32_t slot;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    g_conns[slot].bytes_in = sat_add_u32(g_conns[slot].bytes_in, bytes_in_delta);
    g_conns[slot].bytes_out = sat_add_u32(g_conns[slot].bytes_out, bytes_out_delta);
    g_stats.total_bytes_in = sat_add_u32(g_stats.total_bytes_in, bytes_in_delta);
    g_stats.total_bytes_out = sat_add_u32(g_stats.total_bytes_out, bytes_out_delta);
    if (bytes_in_delta > 0u || bytes_out_delta > 0u) {
        g_conns[slot].last_activity_tick = now_tick;
    }
    return 1u;
}

/* ConnObjAddLink / ConnObjRemoveLink (connobj.c) */
WASM_EXPORT
uint32_t ddm_conn_add_link(uint32_t conn_id) {
    uint32_t slot;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    g_conns[slot].active_links = sat_add_u32(g_conns[slot].active_links, 1u);
    return g_conns[slot].active_links;
}

WASM_EXPORT
uint32_t ddm_conn_remove_link(uint32_t conn_id) {
    uint32_t slot;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    if (g_conns[slot].active_links > 0u) {
        g_conns[slot].active_links -= 1u;
    }
    return g_conns[slot].active_links;
}

WASM_EXPORT
uint32_t ddm_conn_disconnect(uint32_t conn_id, uint32_t reason) {
    uint32_t slot;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    return disconnect_slot_internal(slot, reason);
}

WASM_EXPORT
uint32_t ddm_conn_find_slot(uint32_t conn_id) {
    ensure_init();
    return find_conn_slot(conn_id);
}

WASM_EXPORT
uint32_t ddm_conn_query_field(uint32_t conn_id, uint32_t field_id) {
    uint32_t slot;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    switch (field_id) {
        case DDM_CF_CONN_ID:            return g_conns[slot].conn_id;
        case DDM_CF_DEV_IDX:            return g_conns[slot].dev_idx;
        case DDM_CF_STATE:              return g_conns[slot].state;
        case DDM_CF_FLAGS:              return g_conns[slot].flags;
        case DDM_CF_USERNAME_HASH:      return g_conns[slot].username_hash;
        case DDM_CF_AUTH_RETRIES:       return g_conns[slot].auth_retries;
        case DDM_CF_IP_ADDR:            return g_conns[slot].ip_addr;
        case DDM_CF_BYTES_IN:           return g_conns[slot].bytes_in;
        case DDM_CF_BYTES_OUT:          return g_conns[slot].bytes_out;
        case DDM_CF_START_TICK:         return g_conns[slot].start_tick;
        case DDM_CF_LAST_ACTIVITY_TICK: return g_conns[slot].last_activity_tick;
        case DDM_CF_DISCONNECT_REASON:  return g_conns[slot].disconnect_reason;
        case DDM_CF_ACTIVE_LINKS:       return g_conns[slot].active_links;
        case DDM_CF_IN_USE:             return g_conns[slot].in_use;
        default:                        return 0u;
    }
}

WASM_EXPORT
uint32_t ddm_conn_active_count(void) {
    ensure_init();
    return g_stats.active_connections;
}

/* ------------------------------------------------------------------ */
/* Quota and timeout enforcement helpers                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ddm_conn_is_idle_expired(uint32_t conn_id, uint32_t now_tick) {
    uint32_t slot;
    uint32_t elapsed;
    ensure_init();
    if (g_cfg.idle_timeout == 0u) {
        return 0u;
    }
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX || g_conns[slot].state != DDM_DEV_CONNECTED) {
        return 0u;
    }
    elapsed = now_tick - g_conns[slot].last_activity_tick;
    return (elapsed >= g_cfg.idle_timeout) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ddm_conn_is_session_expired(uint32_t conn_id, uint32_t now_tick) {
    uint32_t slot;
    uint32_t elapsed;
    ensure_init();
    if (g_cfg.max_session_time == 0u) {
        return 0u;
    }
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    elapsed = now_tick - g_conns[slot].start_tick;
    return (elapsed >= g_cfg.max_session_time) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ddm_conn_is_auth_retry_exceeded(uint32_t conn_id) {
    uint32_t slot;
    ensure_init();
    slot = find_conn_slot(conn_id);
    if (slot == DDM_INVALID_IDX) {
        return 0u;
    }
    return (g_conns[slot].auth_retries >= g_cfg.max_auth_retries) ? 1u : 0u;
}

WASM_EXPORT
uint32_t ddm_check_quotas(uint32_t now_tick) {
    uint32_t i;
    uint32_t disconnected = 0u;
    uint32_t elapsed;
    ensure_init();
    for (i = 0u; i < DDM_MAX_CONNECTIONS; i++) {
        if (g_conns[i].in_use == 0u) {
            continue;
        }
        /* Max session time applies to every active connection */
        if (g_cfg.max_session_time > 0u) {
            elapsed = now_tick - g_conns[i].start_tick;
            if (elapsed >= g_cfg.max_session_time) {
                disconnected += disconnect_slot_internal(i, DDM_REASON_SESSION_TIMEOUT);
                continue;
            }
        }
        /* Auth timeout */
        if (g_conns[i].state == DDM_DEV_AUTHENTICATING && g_cfg.auth_timeout > 0u) {
            elapsed = now_tick - g_conns[i].auth_start_tick;
            if (elapsed >= g_cfg.auth_timeout) {
                disconnected += disconnect_slot_internal(i, DDM_REASON_AUTH_TIMEOUT);
                continue;
            }
        }
        /* Callback wait timeout */
        if (g_conns[i].state == DDM_DEV_CALLBACK_WAIT && g_cfg.callback_timeout > 0u) {
            elapsed = now_tick - g_conns[i].callback_start_tick;
            if (elapsed >= g_cfg.callback_timeout) {
                disconnected += disconnect_slot_internal(i, DDM_REASON_CALLBACK_TIMEOUT);
                continue;
            }
        }
        /* Idle disconnect timeout (connected sessions only) */
        if (g_conns[i].state == DDM_DEV_CONNECTED && g_cfg.idle_timeout > 0u) {
            elapsed = now_tick - g_conns[i].last_activity_tick;
            if (elapsed >= g_cfg.idle_timeout) {
                disconnected += disconnect_slot_internal(i, DDM_REASON_IDLE_TIMEOUT);
                continue;
            }
        }
    }
    return disconnected;
}

/* ------------------------------------------------------------------ */
/* RAS_SERVER_STATS aggregate counter exports                         */
/* ------------------------------------------------------------------ */

WASM_EXPORT
uint32_t ddm_stats_get(uint32_t field_id) {
    ensure_init();
    switch (field_id) {
        case DDM_STAT_TOTAL_CONNECTIONS:   return g_stats.total_connections;
        case DDM_STAT_ACTIVE_CONNECTIONS:  return g_stats.active_connections;
        case DDM_STAT_PEAK_CONNECTIONS:    return g_stats.peak_connections;
        case DDM_STAT_TOTAL_AUTH_FAILURES: return g_stats.total_auth_failures;
        case DDM_STAT_TOTAL_TIMEOUTS:      return g_stats.total_timeouts;
        case DDM_STAT_IDLE_TIMEOUTS:       return g_stats.idle_timeouts;
        case DDM_STAT_SESSION_TIMEOUTS:    return g_stats.session_timeouts;
        case DDM_STAT_AUTH_TIMEOUTS:       return g_stats.auth_timeouts;
        case DDM_STAT_CALLBACK_TIMEOUTS:   return g_stats.callback_timeouts;
        case DDM_STAT_TOTAL_BYTES_IN:      return g_stats.total_bytes_in;
        case DDM_STAT_TOTAL_BYTES_OUT:     return g_stats.total_bytes_out;
        default:                           return 0u;
    }
}

WASM_EXPORT
void ddm_stats_reset(void) {
    uint32_t active;
    ensure_init();
    active = g_stats.active_connections;
    zero_stats();
    g_stats.active_connections = active;
    g_stats.peak_connections = active;
}
