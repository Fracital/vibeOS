/*
 * algexe.c - Windows XP SP1 HomeNet ALG Manager Service (alg.exe)
 * Standalone freestanding C->WASM port of core adapter tracking,
 * dynamic port range reservation with delayed release, redirect table,
 * control channel state machines, and service counters.
 *
 * Source references (NT 5.1 XPSP1, net/homenet/alg/):
 *   idl_public/alg_public.idl - ALG_MAXIMUM_PORT_RANGE_SIZE (10),
 *                               ALG_PROTOCOL, ALG_CAPTURE, ALG_DIRECTION,
 *                               ALG_ADAPTER_TYPE, ALG_NOTIFICATION
 *   exe/adapterinfo.h         - CAdapterInfo (cookie, index, type, 65 addrs)
 *   exe/algcontroller.h/.cpp  - CAlgController Start/Stop and Adapter_* ops
 *   exe/collectionadapters.h  - CCollectionAdapters lookup/bind semantics
 *   exe/applicationgatewayservices.h/.cpp - ReservePort, ReleaseReservedPort,
 *                               ALG_PORT_RELEASE_DELAY (240000 ms)
 *   exe/collectionredirects.h/.cpp - CCollectionRedirects add/remove/find
 *   exe/collectionchannels.h  - Primary and secondary control channel lists
 *
 * ABI notes:
 *   All exported params and returns use uint32_t (no signext i8).
 *   Large tables are static globals to stay well inside the 64 KiB wasm stack.
 *   Static byte loops prevent clang from emitting memcpy/memset imports.
 *   No 64-bit arithmetic to avoid __multi3 imports.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 ALG constants (idl_public/alg_public.idl, exe headers)      */
/* ------------------------------------------------------------------ */

#define ALG_MAXIMUM_PORT_RANGE_SIZE 10u
#define ALG_PORT_RELEASE_DELAY      240000u /* 4 minutes in ms */

/* ALG_PROTOCOL */
#define eALG_TCP                    0x01u
#define eALG_UDP                    0x02u

/* ALG_CAPTURE */
#define eALG_SOURCE_CAPTURE         0x01u
#define eALG_DESTINATION_CAPTURE    0x02u

/* ALG_DIRECTION */
#define eALG_INBOUND                0x01u
#define eALG_OUTBOUND               0x02u

/* ALG_ADAPTER_TYPE */
#define eALG_PRIVATE                0x01u
#define eALG_BOUNDARY               0x02u
#define eALG_FIREWALLED             0x04u
#define ALG_ADAPTER_TYPE_MASK       (eALG_PRIVATE | eALG_BOUNDARY | eALG_FIREWALLED)

/* ALG_NOTIFICATION */
#define eALG_NONE                   0x00u
#define eALG_SESSION_CREATION       0x01u
#define eALG_SESSION_DELETION       0x02u

/* Return codes (HRESULT-aligned status values) */
#define ALG_OK                      0u
#define ALG_E_INVALIDARG            0x80070057u
#define ALG_E_FAIL                  0x80004005u
#define ALG_E_NOTFOUND              0x80070490u
#define ALG_E_OUTOFMEMORY           0x8007000Eu
#define ALG_E_ALREADY               0x800700B7u
#define ALG_E_STATE                 0x8007139Fu

/* CAdapterInfo fixed address capacity (adapterinfo.h) */
#define ALG_MAX_ADAPTER_ADDRS       65u

/* Service table capacities */
#define ALG_MAX_ADAPTERS            16u
#define ALG_MAX_PRIMARY_CHANNELS    32u
#define ALG_MAX_SECONDARY_CHANNELS  32u
#define ALG_MAX_REDIRECTS           64u
#define ALG_MAX_PENDING_RELEASES    64u

/* Dynamic port pool range (host byte order) */
#define ALG_PORT_POOL_BASE          49152u
#define ALG_PORT_POOL_COUNT         256u

/* Channel lifecycle states */
#define ALG_CH_FREE                 0u
#define ALG_CH_ACTIVE               1u
#define ALG_CH_CANCELLED            2u

/* Controller lifecycle states */
#define ALG_SVC_STOPPED             0u
#define ALG_SVC_STARTED             1u

/* ------------------------------------------------------------------ */
/* Data structures                                                    */
/* ------------------------------------------------------------------ */

struct alg_adapter_entry {
    uint32_t in_use;
    uint32_t cookie;
    uint32_t adapter_index;
    uint32_t type_flags;
    uint32_t addr_count;
    uint32_t notified;
    uint32_t last_portmap_proto;
    uint32_t last_portmap_port;
    uint32_t portmap_changes;
    uint32_t addresses[ALG_MAX_ADAPTER_ADDRS];
    uint32_t masks[ALG_MAX_ADAPTER_ADDRS];
};

struct alg_primary_channel {
    uint32_t state;
    uint32_t id;
    uint32_t protocol;
    uint32_t capture_type;
    uint32_t capture_port;
    uint32_t adapter_index;
    uint32_t redirect_handle;
};

struct alg_secondary_channel {
    uint32_t state;
    uint32_t id;
    uint32_t protocol;
    uint32_t local_port;
    uint32_t remote_addr;
    uint32_t remote_port;
    uint32_t direction;
    uint32_t notification;
};

struct alg_redirect_entry {
    uint32_t in_use;
    uint32_t handle;
    uint32_t adapter_index;
    uint32_t inbound;
    uint32_t protocol;
    uint32_t capture_port;
};

struct alg_delayed_release {
    uint32_t in_use;
    uint32_t base_port;
    uint32_t port_count;
    uint32_t release_at_ms;
};

/* Port states: 0 = free, 1 = reserved, 2 = cooling (waiting ALG_PORT_RELEASE_DELAY) */
#define ALG_PORT_FREE               0u
#define ALG_PORT_RESERVED           1u
#define ALG_PORT_COOLING            2u

struct alg_stats {
    uint32_t starts;
    uint32_t stops;
    uint32_t adapter_adds;
    uint32_t adapter_removes;
    uint32_t adapter_modifies;
    uint32_t adapter_binds;
    uint32_t portmap_events;
    uint32_t port_reserve_ok;
    uint32_t port_reserve_fail;
    uint32_t port_release_queued;
    uint32_t port_release_reclaimed;
    uint32_t redirect_adds;
    uint32_t redirect_removes;
    uint32_t redirect_adapter_cancels;
    uint32_t primary_adds;
    uint32_t primary_cancels;
    uint32_t secondary_adds;
    uint32_t secondary_cancels;
};

/* ------------------------------------------------------------------ */
/* Static global state (no heap, minimal wasm stack usage)            */
/* ------------------------------------------------------------------ */

static uint32_t g_service_state;
static uint32_t g_next_channel_id;
static uint32_t g_next_redirect_handle;
static uint32_t g_port_cursor;
static uint32_t g_port_pool_base;
static uint32_t g_port_pool_size;

static struct alg_adapter_entry g_adapters[ALG_MAX_ADAPTERS];
static struct alg_primary_channel g_primary_ch[ALG_MAX_PRIMARY_CHANNELS];
static struct alg_secondary_channel g_secondary_ch[ALG_MAX_SECONDARY_CHANNELS];
static struct alg_redirect_entry g_redirects[ALG_MAX_REDIRECTS];
static struct alg_delayed_release g_delayed_releases[ALG_MAX_PENDING_RELEASES];
static uint8_t g_port_state[ALG_PORT_POOL_COUNT];
static struct alg_stats g_stats;

/* ------------------------------------------------------------------ */
/* Freestanding byte zero helper (avoids memset imports)              */
/* ------------------------------------------------------------------ */

static void alg_zero_bytes(void *dst, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void alg_reset_tables(void) {
    alg_zero_bytes(g_adapters, (uint32_t)sizeof(g_adapters));
    alg_zero_bytes(g_primary_ch, (uint32_t)sizeof(g_primary_ch));
    alg_zero_bytes(g_secondary_ch, (uint32_t)sizeof(g_secondary_ch));
    alg_zero_bytes(g_redirects, (uint32_t)sizeof(g_redirects));
    alg_zero_bytes(g_delayed_releases, (uint32_t)sizeof(g_delayed_releases));
    alg_zero_bytes(g_port_state, (uint32_t)sizeof(g_port_state));
    alg_zero_bytes(&g_stats, (uint32_t)sizeof(g_stats));
    g_next_channel_id = 1u;
    g_next_redirect_handle = 1u;
    g_port_cursor = 0u;
    g_port_pool_base = ALG_PORT_POOL_BASE;
    g_port_pool_size = ALG_PORT_POOL_COUNT;
}

static int alg_find_adapter_by_cookie(uint32_t cookie) {
    uint32_t i;
    for (i = 0u; i < ALG_MAX_ADAPTERS; i++) {
        if (g_adapters[i].in_use && g_adapters[i].cookie == cookie) {
            return (int)i;
        }
    }
    return -1;
}

static int alg_find_adapter_by_index(uint32_t adapter_index) {
    uint32_t i;
    for (i = 0u; i < ALG_MAX_ADAPTERS; i++) {
        if (g_adapters[i].in_use && g_adapters[i].adapter_index == adapter_index) {
            return (int)i;
        }
    }
    return -1;
}

static uint32_t alg_remove_redirects_for_adapter_internal(uint32_t adapter_index) {
    uint32_t i;
    uint32_t removed = 0u;
    for (i = 0u; i < ALG_MAX_REDIRECTS; i++) {
        if (g_redirects[i].in_use && g_redirects[i].adapter_index == adapter_index) {
            g_redirects[i].in_use = 0u;
            g_redirects[i].handle = 0u;
            g_redirects[i].adapter_index = 0u;
            g_redirects[i].inbound = 0u;
            g_redirects[i].protocol = 0u;
            g_redirects[i].capture_port = 0u;
            removed++;
        }
    }
    if (removed > 0u) {
        g_stats.redirect_adapter_cancels += removed;
        g_stats.redirect_removes += removed;
    }
    return removed;
}

static void alg_cancel_primary_for_adapter_internal(uint32_t adapter_index) {
    uint32_t i;
    for (i = 0u; i < ALG_MAX_PRIMARY_CHANNELS; i++) {
        if (g_primary_ch[i].state == ALG_CH_ACTIVE &&
            g_primary_ch[i].adapter_index == adapter_index) {
            g_primary_ch[i].state = ALG_CH_CANCELLED;
            g_primary_ch[i].redirect_handle = 0u;
            g_stats.primary_cancels++;
        }
    }
}

/* ------------------------------------------------------------------ */
/* Controller lifecycle (CAlgController::Start / Stop)                */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t alg_controller_reset(void) {
    alg_reset_tables();
    g_service_state = ALG_SVC_STOPPED;
    return ALG_OK;
}

WASM_EXPORT uint32_t alg_controller_start(void) {
    if (g_service_state == ALG_SVC_STARTED) {
        return ALG_E_ALREADY;
    }
    alg_reset_tables();
    g_service_state = ALG_SVC_STARTED;
    g_stats.starts++;
    return ALG_OK;
}

WASM_EXPORT uint32_t alg_controller_stop(void) {
    uint32_t i;
    if (g_service_state != ALG_SVC_STARTED) {
        return ALG_E_STATE;
    }
    /* CAlgController::FreeResources removes adapters, channels, redirects */
    for (i = 0u; i < ALG_MAX_ADAPTERS; i++) {
        g_adapters[i].in_use = 0u;
    }
    for (i = 0u; i < ALG_MAX_PRIMARY_CHANNELS; i++) {
        if (g_primary_ch[i].state == ALG_CH_ACTIVE) {
            g_primary_ch[i].state = ALG_CH_CANCELLED;
            g_stats.primary_cancels++;
        }
    }
    for (i = 0u; i < ALG_MAX_SECONDARY_CHANNELS; i++) {
        if (g_secondary_ch[i].state == ALG_CH_ACTIVE) {
            g_secondary_ch[i].state = ALG_CH_CANCELLED;
            g_stats.secondary_cancels++;
        }
    }
    for (i = 0u; i < ALG_MAX_REDIRECTS; i++) {
        if (g_redirects[i].in_use) {
            g_redirects[i].in_use = 0u;
            g_stats.redirect_removes++;
        }
    }
    g_service_state = ALG_SVC_STOPPED;
    g_stats.stops++;
    return ALG_OK;
}

WASM_EXPORT uint32_t alg_controller_state(void) {
    return g_service_state;
}

/* ------------------------------------------------------------------ */
/* Constant accessors for host/test verification                      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t alg_const_max_port_range(void) {
    return ALG_MAXIMUM_PORT_RANGE_SIZE;
}

WASM_EXPORT uint32_t alg_const_port_release_delay_ms(void) {
    return ALG_PORT_RELEASE_DELAY;
}

WASM_EXPORT uint32_t alg_const_max_adapter_addrs(void) {
    return ALG_MAX_ADAPTER_ADDRS;
}

WASM_EXPORT uint32_t alg_const_adapter_type_mask(void) {
    return ALG_ADAPTER_TYPE_MASK;
}

/* ------------------------------------------------------------------ */
/* Adapter table (CAdapterInfo / CCollectionAdapters)                 */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t alg_adapter_add(uint32_t cookie, uint32_t type_flags) {
    uint32_t i;
    if (g_service_state != ALG_SVC_STARTED) {
        return ALG_E_STATE;
    }
    if (cookie == 0u) {
        return ALG_E_INVALIDARG;
    }
    if ((type_flags & ~ALG_ADAPTER_TYPE_MASK) != 0u || type_flags == 0u) {
        return ALG_E_INVALIDARG;
    }
    if (alg_find_adapter_by_cookie(cookie) >= 0) {
        return ALG_E_ALREADY;
    }
    for (i = 0u; i < ALG_MAX_ADAPTERS; i++) {
        if (!g_adapters[i].in_use) {
            alg_zero_bytes(&g_adapters[i], (uint32_t)sizeof(g_adapters[i]));
            g_adapters[i].in_use = 1u;
            g_adapters[i].cookie = cookie;
            g_adapters[i].type_flags = type_flags;
            g_stats.adapter_adds++;
            return ALG_OK;
        }
    }
    return ALG_E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t alg_adapter_remove(uint32_t cookie) {
    int idx;
    uint32_t adapter_index;
    if (g_service_state != ALG_SVC_STARTED) {
        return ALG_E_STATE;
    }
    idx = alg_find_adapter_by_cookie(cookie);
    if (idx < 0) {
        return ALG_E_NOTFOUND;
    }
    adapter_index = g_adapters[idx].adapter_index;
    if (adapter_index != 0u) {
        alg_remove_redirects_for_adapter_internal(adapter_index);
        alg_cancel_primary_for_adapter_internal(adapter_index);
    }
    alg_zero_bytes(&g_adapters[idx], (uint32_t)sizeof(g_adapters[idx]));
    g_stats.adapter_removes++;
    return ALG_OK;
}

WASM_EXPORT uint32_t alg_adapter_modify(uint32_t cookie, uint32_t type_flags) {
    int idx;
    if (g_service_state != ALG_SVC_STARTED) {
        return ALG_E_STATE;
    }
    if ((type_flags & ~ALG_ADAPTER_TYPE_MASK) != 0u || type_flags == 0u) {
        return ALG_E_INVALIDARG;
    }
    idx = alg_find_adapter_by_cookie(cookie);
    if (idx < 0) {
        return ALG_E_NOTFOUND;
    }
    g_adapters[idx].type_flags = type_flags;
    g_stats.adapter_modifies++;
    return ALG_OK;
}

WASM_EXPORT uint32_t alg_adapter_bind_addr(
    uint32_t cookie,
    uint32_t adapter_index,
    uint32_t ipv4_addr,
    uint32_t ipv4_mask
) {
    int idx;
    uint32_t count;
    if (g_service_state != ALG_SVC_STARTED) {
        return ALG_E_STATE;
    }
    if (adapter_index == 0u) {
        return ALG_E_INVALIDARG;
    }
    idx = alg_find_adapter_by_cookie(cookie);
    if (idx < 0) {
        return ALG_E_NOTFOUND;
    }
    count = g_adapters[idx].addr_count;
    if (count >= ALG_MAX_ADAPTER_ADDRS) {
        return ALG_E_OUTOFMEMORY;
    }
    g_adapters[idx].adapter_index = adapter_index;
    g_adapters[idx].addresses[count] = ipv4_addr;
    g_adapters[idx].masks[count] = ipv4_mask;
    g_adapters[idx].addr_count = count + 1u;
    g_adapters[idx].notified = 1u;
    g_stats.adapter_binds++;
    return ALG_OK;
}

WASM_EXPORT uint32_t alg_adapter_port_mapping_changed(
    uint32_t cookie,
    uint32_t protocol,
    uint32_t port
) {
    int idx;
    if (g_service_state != ALG_SVC_STARTED) {
        return ALG_E_STATE;
    }
    if (protocol != eALG_TCP && protocol != eALG_UDP) {
        return ALG_E_INVALIDARG;
    }
    if (port == 0u || port > 65535u) {
        return ALG_E_INVALIDARG;
    }
    idx = alg_find_adapter_by_cookie(cookie);
    if (idx < 0) {
        return ALG_E_NOTFOUND;
    }
    g_adapters[idx].last_portmap_proto = protocol;
    g_adapters[idx].last_portmap_port = port;
    g_adapters[idx].portmap_changes++;
    g_stats.portmap_events++;
    return ALG_OK;
}

WASM_EXPORT uint32_t alg_adapter_get_type(uint32_t cookie) {
    int idx = alg_find_adapter_by_cookie(cookie);
    if (idx < 0) {
        return 0u;
    }
    return g_adapters[idx].type_flags;
}

WASM_EXPORT uint32_t alg_adapter_get_index(uint32_t cookie) {
    int idx = alg_find_adapter_by_cookie(cookie);
    if (idx < 0) {
        return 0u;
    }
    return g_adapters[idx].adapter_index;
}

WASM_EXPORT uint32_t alg_adapter_get_addr_count(uint32_t cookie) {
    int idx = alg_find_adapter_by_cookie(cookie);
    if (idx < 0) {
        return 0u;
    }
    return g_adapters[idx].addr_count;
}

WASM_EXPORT uint32_t alg_adapter_get_addr(uint32_t cookie, uint32_t slot) {
    int idx = alg_find_adapter_by_cookie(cookie);
    if (idx < 0 || slot >= g_adapters[idx].addr_count) {
        return 0u;
    }
    return g_adapters[idx].addresses[slot];
}

WASM_EXPORT uint32_t alg_adapter_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < ALG_MAX_ADAPTERS; i++) {
        if (g_adapters[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t alg_adapter_find_by_index(uint32_t adapter_index) {
    int idx = alg_find_adapter_by_index(adapter_index);
    if (idx < 0) {
        return 0u;
    }
    return g_adapters[idx].cookie;
}

/* ------------------------------------------------------------------ */
/* Dynamic port reservation & delayed release                         */
/* (CApplicationGatewayServices::ReservePort / ReleaseReservedPort)   */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t alg_port_configure_pool(uint32_t base_port, uint32_t pool_size) {
    if (base_port == 0u || pool_size == 0u || pool_size > ALG_PORT_POOL_COUNT) {
        return ALG_E_INVALIDARG;
    }
    if (base_port + pool_size > 65536u) {
        return ALG_E_INVALIDARG;
    }
    g_port_pool_base = base_port;
    g_port_pool_size = pool_size;
    g_port_cursor = 0u;
    alg_zero_bytes(g_port_state, (uint32_t)sizeof(g_port_state));
    alg_zero_bytes(g_delayed_releases, (uint32_t)sizeof(g_delayed_releases));
    return ALG_OK;
}

/*
 * Reserves port_count contiguous ports (1..ALG_MAXIMUM_PORT_RANGE_SIZE).
 * Returns the allocated base port (> 0) on success, or 0 on failure.
 */
WASM_EXPORT uint32_t alg_port_reserve(uint32_t port_count) {
    uint32_t attempt;
    uint32_t start;
    uint32_t j;
    if (g_service_state != ALG_SVC_STARTED) {
        g_stats.port_reserve_fail++;
        return 0u;
    }
    if (port_count == 0u || port_count > ALG_MAXIMUM_PORT_RANGE_SIZE ||
        port_count > g_port_pool_size) {
        g_stats.port_reserve_fail++;
        return 0u;
    }
    for (attempt = 0u; attempt < g_port_pool_size; attempt++) {
        start = g_port_cursor + attempt;
        if (start >= g_port_pool_size) {
            start -= g_port_pool_size;
        }
        if (start + port_count > g_port_pool_size) {
            continue;
        }
        for (j = 0u; j < port_count; j++) {
            if (g_port_state[start + j] != ALG_PORT_FREE) {
                break;
            }
        }
        if (j == port_count) {
            for (j = 0u; j < port_count; j++) {
                g_port_state[start + j] = ALG_PORT_RESERVED;
            }
            g_port_cursor = start + port_count;
            if (g_port_cursor >= g_port_pool_size) {
                g_port_cursor = 0u;
            }
            g_stats.port_reserve_ok++;
            return g_port_pool_base + start;
        }
    }
    g_stats.port_reserve_fail++;
    return 0u;
}

/*
 * Queues a reserved port range for delayed release after
 * ALG_PORT_RELEASE_DELAY (240000 ms), matching CTimerQueueReleasePort.
 */
WASM_EXPORT uint32_t alg_port_release(
    uint32_t base_port,
    uint32_t port_count,
    uint32_t now_ms
) {
    uint32_t start;
    uint32_t i;
    uint32_t slot = ALG_MAX_PENDING_RELEASES;
    if (g_service_state != ALG_SVC_STARTED) {
        return ALG_E_STATE;
    }
    if (port_count == 0u || port_count > ALG_MAXIMUM_PORT_RANGE_SIZE) {
        return ALG_E_INVALIDARG;
    }
    if (base_port < g_port_pool_base) {
        return ALG_E_INVALIDARG;
    }
    start = base_port - g_port_pool_base;
    if (start + port_count > g_port_pool_size) {
        return ALG_E_INVALIDARG;
    }
    for (i = 0u; i < port_count; i++) {
        if (g_port_state[start + i] != ALG_PORT_RESERVED) {
            return ALG_E_STATE;
        }
    }
    for (i = 0u; i < ALG_MAX_PENDING_RELEASES; i++) {
        if (!g_delayed_releases[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == ALG_MAX_PENDING_RELEASES) {
        return ALG_E_OUTOFMEMORY;
    }
    for (i = 0u; i < port_count; i++) {
        g_port_state[start + i] = ALG_PORT_COOLING;
    }
    g_delayed_releases[slot].in_use = 1u;
    g_delayed_releases[slot].base_port = base_port;
    g_delayed_releases[slot].port_count = port_count;
    g_delayed_releases[slot].release_at_ms = now_ms + ALG_PORT_RELEASE_DELAY;
    g_stats.port_release_queued++;
    return ALG_OK;
}

/*
 * Advances delayed port releases; returns count of ranges reclaimed at now_ms.
 */
WASM_EXPORT uint32_t alg_port_tick(uint32_t now_ms) {
    uint32_t i;
    uint32_t j;
    uint32_t reclaimed = 0u;
    for (i = 0u; i < ALG_MAX_PENDING_RELEASES; i++) {
        if (!g_delayed_releases[i].in_use) {
            continue;
        }
        /* Wrap-safe unsigned delta check: (int)(now_ms - release_at_ms) >= 0 */
        if ((int)(now_ms - g_delayed_releases[i].release_at_ms) >= 0) {
            uint32_t start = g_delayed_releases[i].base_port - g_port_pool_base;
            uint32_t count = g_delayed_releases[i].port_count;
            for (j = 0u; j < count; j++) {
                if (start + j < g_port_pool_size) {
                    g_port_state[start + j] = ALG_PORT_FREE;
                }
            }
            g_delayed_releases[i].in_use = 0u;
            g_delayed_releases[i].base_port = 0u;
            g_delayed_releases[i].port_count = 0u;
            g_delayed_releases[i].release_at_ms = 0u;
            reclaimed++;
        }
    }
    g_stats.port_release_reclaimed += reclaimed;
    return reclaimed;
}

WASM_EXPORT uint32_t alg_port_count_by_state(uint32_t state) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < g_port_pool_size; i++) {
        if (g_port_state[i] == state) {
            count++;
        }
    }
    return count;
}

/* ------------------------------------------------------------------ */
/* Redirect table (CCollectionRedirects)                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t alg_redirect_add(
    uint32_t adapter_index,
    uint32_t inbound,
    uint32_t protocol,
    uint32_t capture_port
) {
    uint32_t i;
    if (g_service_state != ALG_SVC_STARTED) {
        return 0u;
    }
    if (adapter_index == 0u || (protocol != eALG_TCP && protocol != eALG_UDP)) {
        return 0u;
    }
    if (capture_port == 0u || capture_port > 65535u) {
        return 0u;
    }
    for (i = 0u; i < ALG_MAX_REDIRECTS; i++) {
        if (!g_redirects[i].in_use) {
            uint32_t handle = g_next_redirect_handle++;
            if (g_next_redirect_handle == 0u) {
                g_next_redirect_handle = 1u;
            }
            g_redirects[i].in_use = 1u;
            g_redirects[i].handle = handle;
            g_redirects[i].adapter_index = adapter_index;
            g_redirects[i].inbound = inbound ? 1u : 0u;
            g_redirects[i].protocol = protocol;
            g_redirects[i].capture_port = capture_port;
            g_stats.redirect_adds++;
            return handle;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t alg_redirect_remove(uint32_t handle) {
    uint32_t i;
    if (handle == 0u) {
        return ALG_E_INVALIDARG;
    }
    for (i = 0u; i < ALG_MAX_REDIRECTS; i++) {
        if (g_redirects[i].in_use && g_redirects[i].handle == handle) {
            g_redirects[i].in_use = 0u;
            g_redirects[i].handle = 0u;
            g_redirects[i].adapter_index = 0u;
            g_redirects[i].inbound = 0u;
            g_redirects[i].protocol = 0u;
            g_redirects[i].capture_port = 0u;
            g_stats.redirect_removes++;
            return ALG_OK;
        }
    }
    return ALG_E_NOTFOUND;
}

WASM_EXPORT uint32_t alg_redirect_remove_for_adapter(uint32_t adapter_index) {
    if (adapter_index == 0u) {
        return 0u;
    }
    return alg_remove_redirects_for_adapter_internal(adapter_index);
}

WASM_EXPORT uint32_t alg_redirect_find_inbound(uint32_t adapter_index) {
    uint32_t i;
    for (i = 0u; i < ALG_MAX_REDIRECTS; i++) {
        if (g_redirects[i].in_use &&
            g_redirects[i].adapter_index == adapter_index &&
            g_redirects[i].inbound) {
            return g_redirects[i].handle;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t alg_redirect_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < ALG_MAX_REDIRECTS; i++) {
        if (g_redirects[i].in_use) {
            count++;
        }
    }
    return count;
}

/* ------------------------------------------------------------------ */
/* Primary & secondary control channel state machines                 */
/* (CCollectionControlChannelsPrimary / Secondary)                    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t alg_primary_channel_create(
    uint32_t protocol,
    uint32_t capture_type,
    uint32_t capture_port,
    uint32_t adapter_index
) {
    uint32_t i;
    if (g_service_state != ALG_SVC_STARTED) {
        return 0u;
    }
    if (protocol != eALG_TCP && protocol != eALG_UDP) {
        return 0u;
    }
    if (capture_type != eALG_SOURCE_CAPTURE &&
        capture_type != eALG_DESTINATION_CAPTURE) {
        return 0u;
    }
    if (capture_port == 0u || capture_port > 65535u) {
        return 0u;
    }
    /* Duplicate check matching FindControlChannel(eProtocol, usCapturePort) */
    for (i = 0u; i < ALG_MAX_PRIMARY_CHANNELS; i++) {
        if (g_primary_ch[i].state == ALG_CH_ACTIVE &&
            g_primary_ch[i].protocol == protocol &&
            g_primary_ch[i].capture_port == capture_port) {
            return 0u;
        }
    }
    for (i = 0u; i < ALG_MAX_PRIMARY_CHANNELS; i++) {
        if (g_primary_ch[i].state != ALG_CH_ACTIVE) {
            uint32_t id = g_next_channel_id++;
            if (g_next_channel_id == 0u) {
                g_next_channel_id = 1u;
            }
            g_primary_ch[i].state = ALG_CH_ACTIVE;
            g_primary_ch[i].id = id;
            g_primary_ch[i].protocol = protocol;
            g_primary_ch[i].capture_type = capture_type;
            g_primary_ch[i].capture_port = capture_port;
            g_primary_ch[i].adapter_index = adapter_index;
            g_primary_ch[i].redirect_handle = 0u;
            g_stats.primary_adds++;
            return id;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t alg_primary_channel_attach_redirect(
    uint32_t channel_id,
    uint32_t redirect_handle
) {
    uint32_t i;
    for (i = 0u; i < ALG_MAX_PRIMARY_CHANNELS; i++) {
        if (g_primary_ch[i].state == ALG_CH_ACTIVE &&
            g_primary_ch[i].id == channel_id) {
            g_primary_ch[i].redirect_handle = redirect_handle;
            return ALG_OK;
        }
    }
    return ALG_E_NOTFOUND;
}

WASM_EXPORT uint32_t alg_primary_channel_cancel(uint32_t channel_id) {
    uint32_t i;
    for (i = 0u; i < ALG_MAX_PRIMARY_CHANNELS; i++) {
        if (g_primary_ch[i].state == ALG_CH_ACTIVE &&
            g_primary_ch[i].id == channel_id) {
            if (g_primary_ch[i].redirect_handle != 0u) {
                (void)alg_redirect_remove(g_primary_ch[i].redirect_handle);
                g_primary_ch[i].redirect_handle = 0u;
            }
            g_primary_ch[i].state = ALG_CH_CANCELLED;
            g_stats.primary_cancels++;
            return ALG_OK;
        }
    }
    return ALG_E_NOTFOUND;
}

WASM_EXPORT uint32_t alg_primary_channel_find(uint32_t protocol, uint32_t capture_port) {
    uint32_t i;
    for (i = 0u; i < ALG_MAX_PRIMARY_CHANNELS; i++) {
        if (g_primary_ch[i].state == ALG_CH_ACTIVE &&
            g_primary_ch[i].protocol == protocol &&
            g_primary_ch[i].capture_port == capture_port) {
            return g_primary_ch[i].id;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t alg_secondary_channel_create(
    uint32_t protocol,
    uint32_t local_port,
    uint32_t remote_addr,
    uint32_t remote_port,
    uint32_t direction,
    uint32_t notification
) {
    uint32_t i;
    if (g_service_state != ALG_SVC_STARTED) {
        return 0u;
    }
    if (protocol != eALG_TCP && protocol != eALG_UDP) {
        return 0u;
    }
    if (direction != eALG_INBOUND && direction != eALG_OUTBOUND) {
        return 0u;
    }
    if ((notification & ~(eALG_SESSION_CREATION | eALG_SESSION_DELETION)) != 0u) {
        return 0u;
    }
    for (i = 0u; i < ALG_MAX_SECONDARY_CHANNELS; i++) {
        if (g_secondary_ch[i].state != ALG_CH_ACTIVE) {
            uint32_t id = g_next_channel_id++;
            if (g_next_channel_id == 0u) {
                g_next_channel_id = 1u;
            }
            g_secondary_ch[i].state = ALG_CH_ACTIVE;
            g_secondary_ch[i].id = id;
            g_secondary_ch[i].protocol = protocol;
            g_secondary_ch[i].local_port = local_port;
            g_secondary_ch[i].remote_addr = remote_addr;
            g_secondary_ch[i].remote_port = remote_port;
            g_secondary_ch[i].direction = direction;
            g_secondary_ch[i].notification = notification;
            g_stats.secondary_adds++;
            return id;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t alg_secondary_channel_cancel(uint32_t channel_id) {
    uint32_t i;
    for (i = 0u; i < ALG_MAX_SECONDARY_CHANNELS; i++) {
        if (g_secondary_ch[i].state == ALG_CH_ACTIVE &&
            g_secondary_ch[i].id == channel_id) {
            g_secondary_ch[i].state = ALG_CH_CANCELLED;
            g_stats.secondary_cancels++;
            return ALG_OK;
        }
    }
    return ALG_E_NOTFOUND;
}

/* ------------------------------------------------------------------ */
/* Stats counter accessor                                             */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t alg_stat_get(uint32_t counter_id) {
    switch (counter_id) {
        case 0u:  return g_stats.starts;
        case 1u:  return g_stats.stops;
        case 2u:  return g_stats.adapter_adds;
        case 3u:  return g_stats.adapter_removes;
        case 4u:  return g_stats.adapter_modifies;
        case 5u:  return g_stats.adapter_binds;
        case 6u:  return g_stats.portmap_events;
        case 7u:  return g_stats.port_reserve_ok;
        case 8u:  return g_stats.port_reserve_fail;
        case 9u:  return g_stats.port_release_queued;
        case 10u: return g_stats.port_release_reclaimed;
        case 11u: return g_stats.redirect_adds;
        case 12u: return g_stats.redirect_removes;
        case 13u: return g_stats.redirect_adapter_cancels;
        case 14u: return g_stats.primary_adds;
        case 15u: return g_stats.primary_cancels;
        case 16u: return g_stats.secondary_adds;
        case 17u: return g_stats.secondary_cancels;
        default:  return 0u;
    }
}
