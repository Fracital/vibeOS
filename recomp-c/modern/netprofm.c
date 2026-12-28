/*
 * Modern Windows netprofm.dll (Network List Manager) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Network List Manager SDK contracts:
 *       netlistmgr.h (NLM_CONNECTIVITY, NLM_NETWORK_CATEGORY, NLM_DOMAIN_TYPE,
 *                     NLM_CONNECTION_COST, NLM_ENUM_NETWORK,
 *                     NLM_NETWORK_PROPERTY_CHANGE,
 *                     NLM_NETWORK_CONNECTION_PROPERTY_CHANGE,
 *                     NLM_DATAPLAN_STATUS, NLM_USAGE_DATA,
 *                     INetworkListManager, INetwork, INetworkConnection,
 *                     INetworkListManagerEvents, INetworkEvents,
 *                     INetworkConnectionEvents, INetworkCostManager,
 *                     INetworkCostManagerEvents)
 *       winerror.h   (S_OK, S_FALSE, E_FAIL, E_INVALIDARG, E_POINTER,
 *                     E_OUTOFMEMORY, E_ACCESSDENIED, E_NOTIMPL,
 *                     HRESULT_FROM_WIN32 codes)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/win11_services/profsvc_net.rs
 *         (NLM_CONNECTIVITY_* bitmask flags, NetworkCategory,
 *          NetworkListManager)
 *       rust/crates/vibe-win/src/net_web_mgmt_dlls/http_websocket_net.rs
 *         (NLM_CONNECTIVITY_* bitmask flags, NlmNetworkCategory,
 *          NlmNetworkProfile)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / COM / NLM types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  BOOL;
typedef int32_t  HRESULT;
typedef uint64_t ULONGLONG;

#define TRUE  1
#define FALSE 0

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                         ((HRESULT)0x00000000)
#define S_FALSE                      ((HRESULT)0x00000001)
#define E_NOTIMPL                    ((HRESULT)0x80004001)
#define E_POINTER                    ((HRESULT)0x80004003)
#define E_FAIL                       ((HRESULT)0x80004005)
#define E_ACCESSDENIED               ((HRESULT)0x80070005)
#define E_OUTOFMEMORY                ((HRESULT)0x8007000E)
#define E_INVALIDARG                 ((HRESULT)0x80070057)
#define E_INSUFFICIENT_BUFFER        ((HRESULT)0x8007007A)
#define E_NOT_FOUND                  ((HRESULT)0x80070490)
#define E_HANDLE                     ((HRESULT)0x80070006)
#define E_ALREADY_EXISTS             ((HRESULT)0x800700B7)

/* ---- NLM_CONNECTIVITY bitmask flags (netlistmgr.h) ---- */

#define NLM_CONNECTIVITY_DISCONNECTED       ((DWORD)0x00000000u)
#define NLM_CONNECTIVITY_IPV4_NOTRAFFIC     ((DWORD)0x00000001u)
#define NLM_CONNECTIVITY_IPV6_NOTRAFFIC     ((DWORD)0x00000002u)
#define NLM_CONNECTIVITY_IPV4_SUBNET        ((DWORD)0x00000010u)
#define NLM_CONNECTIVITY_IPV4_LOCALNETWORK  ((DWORD)0x00000020u)
#define NLM_CONNECTIVITY_IPV4_INTERNET      ((DWORD)0x00000040u)
#define NLM_CONNECTIVITY_IPV6_SUBNET        ((DWORD)0x00000100u)
#define NLM_CONNECTIVITY_IPV6_LOCALNETWORK  ((DWORD)0x00000200u)
#define NLM_CONNECTIVITY_IPV6_INTERNET      ((DWORD)0x00000400u)

#define NLM_CONNECTIVITY_VALID_MASK \
    (NLM_CONNECTIVITY_IPV4_NOTRAFFIC | NLM_CONNECTIVITY_IPV6_NOTRAFFIC | \
     NLM_CONNECTIVITY_IPV4_SUBNET | NLM_CONNECTIVITY_IPV4_LOCALNETWORK | \
     NLM_CONNECTIVITY_IPV4_INTERNET | NLM_CONNECTIVITY_IPV6_SUBNET | \
     NLM_CONNECTIVITY_IPV6_LOCALNETWORK | NLM_CONNECTIVITY_IPV6_INTERNET)

#define NLM_CONNECTIVITY_INTERNET_MASK \
    (NLM_CONNECTIVITY_IPV4_INTERNET | NLM_CONNECTIVITY_IPV6_INTERNET)

#define NLM_CONNECTIVITY_IPV4_MASK \
    (NLM_CONNECTIVITY_IPV4_NOTRAFFIC | NLM_CONNECTIVITY_IPV4_SUBNET | \
     NLM_CONNECTIVITY_IPV4_LOCALNETWORK | NLM_CONNECTIVITY_IPV4_INTERNET)

#define NLM_CONNECTIVITY_IPV6_MASK \
    (NLM_CONNECTIVITY_IPV6_NOTRAFFIC | NLM_CONNECTIVITY_IPV6_SUBNET | \
     NLM_CONNECTIVITY_IPV6_LOCALNETWORK | NLM_CONNECTIVITY_IPV6_INTERNET)

/* ---- NLM_NETWORK_CATEGORY (netlistmgr.h) ---- */

#define NLM_NETWORK_CATEGORY_PUBLIC                ((DWORD)0x00u)
#define NLM_NETWORK_CATEGORY_PRIVATE               ((DWORD)0x01u)
#define NLM_NETWORK_CATEGORY_DOMAIN_AUTHENTICATED  ((DWORD)0x02u)

/* ---- NLM_DOMAIN_TYPE (netlistmgr.h) ---- */

#define NLM_DOMAIN_TYPE_NON_DOMAIN_NETWORK   ((DWORD)0x00u)
#define NLM_DOMAIN_TYPE_DOMAIN_NETWORK       ((DWORD)0x01u)
#define NLM_DOMAIN_TYPE_DOMAIN_AUTHENTICATED ((DWORD)0x02u)

/* ---- NLM_CONNECTION_COST (netlistmgr.h) ---- */

#define NLM_CONNECTION_COST_UNKNOWN               ((DWORD)0x00000000u)
#define NLM_CONNECTION_COST_UNRESTRICTED          ((DWORD)0x00000001u)
#define NLM_CONNECTION_COST_FIXED                 ((DWORD)0x00000002u)
#define NLM_CONNECTION_COST_VARIABLE              ((DWORD)0x00000004u)
#define NLM_CONNECTION_COST_OVERDATALIMIT         ((DWORD)0x00010000u)
#define NLM_CONNECTION_COST_CONGESTED             ((DWORD)0x00020000u)
#define NLM_CONNECTION_COST_ROAMING               ((DWORD)0x00040000u)
#define NLM_CONNECTION_COST_APPROACHINGDATALIMIT  ((DWORD)0x00080000u)

#define NLM_CONNECTION_COST_BASE_MASK \
    (NLM_CONNECTION_COST_UNRESTRICTED | NLM_CONNECTION_COST_FIXED | \
     NLM_CONNECTION_COST_VARIABLE)

#define NLM_CONNECTION_COST_MODIFIER_MASK \
    (NLM_CONNECTION_COST_OVERDATALIMIT | NLM_CONNECTION_COST_CONGESTED | \
     NLM_CONNECTION_COST_ROAMING | NLM_CONNECTION_COST_APPROACHINGDATALIMIT)

#define NLM_CONNECTION_COST_VALID_MASK \
    (NLM_CONNECTION_COST_BASE_MASK | NLM_CONNECTION_COST_MODIFIER_MASK)

/* ---- NLM_ENUM_NETWORK (netlistmgr.h) ---- */

#define NLM_ENUM_NETWORK_CONNECTED    ((DWORD)0x01u)
#define NLM_ENUM_NETWORK_DISCONNECTED ((DWORD)0x02u)
#define NLM_ENUM_NETWORK_ALL          ((DWORD)0x03u)

/* ---- NLM_NETWORK_PROPERTY_CHANGE (netlistmgr.h) ---- */

#define NLM_NETWORK_PROPERTY_CHANGE_CONNECTION     ((DWORD)0x01u)
#define NLM_NETWORK_PROPERTY_CHANGE_DESCRIPTION    ((DWORD)0x02u)
#define NLM_NETWORK_PROPERTY_CHANGE_NAME           ((DWORD)0x04u)
#define NLM_NETWORK_PROPERTY_CHANGE_ICON           ((DWORD)0x08u)
#define NLM_NETWORK_PROPERTY_CHANGE_CATEGORY_VALUE ((DWORD)0x10u)

/* ---- NLM_NETWORK_CONNECTION_PROPERTY_CHANGE (netlistmgr.h) ---- */

#define NLM_CONNECTION_PROPERTY_CHANGE_AUTHENTICATION ((DWORD)0x01u)

/* ---- NLM event bitmask kinds for ring buffer and listener filtering ---- */

#define NLM_EVENT_NONE                            ((DWORD)0x00000000u)
#define NLM_EVENT_CONNECTIVITY_CHANGED            ((DWORD)0x00000001u)
#define NLM_EVENT_NETWORK_ADDED                   ((DWORD)0x00000002u)
#define NLM_EVENT_NETWORK_DELETED                 ((DWORD)0x00000004u)
#define NLM_EVENT_NETWORK_CONNECTIVITY_CHANGED    ((DWORD)0x00000008u)
#define NLM_EVENT_NETWORK_PROPERTY_CHANGED        ((DWORD)0x00000010u)
#define NLM_EVENT_CONNECTION_ADDED                ((DWORD)0x00000020u)
#define NLM_EVENT_CONNECTION_DELETED              ((DWORD)0x00000040u)
#define NLM_EVENT_CONNECTION_CONNECTIVITY_CHANGED ((DWORD)0x00000080u)
#define NLM_EVENT_CONNECTION_PROPERTY_CHANGED     ((DWORD)0x00000100u)
#define NLM_EVENT_COST_CHANGED                    ((DWORD)0x00000200u)
#define NLM_EVENT_DATA_PLAN_CHANGED               ((DWORD)0x00000400u)
#define NLM_EVENT_ALL                             ((DWORD)0x000007FFu)

/* ---- Pool limits ---- */

#define NLM_MAX_NETWORKS     32u
#define NLM_MAX_CONNECTIONS  64u
#define NLM_MAX_EVENTS       64u
#define NLM_MAX_LISTENERS    16u
#define NLM_NAME_MAX         64u
#define NLM_DESC_MAX         128u
#define NLM_SCRATCH_SIZE     2048u

#define NLM_UNKNOWN_DATAPLAN_VALUE ((DWORD)0xFFFFFFFFu)

/* ---- Structures (matches netlistmgr.h semantics) ---- */

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} NlmGuid;

typedef struct {
    DWORD     UsageInMegabytes;
    ULONGLONG LastSyncTime;
} NlmUsageData;

typedef struct {
    DWORD        InterfaceGuidPresent;
    NlmGuid      InterfaceGuid;
    NlmUsageData UsageData;
    DWORD        DataLimitInMegabytes;
    DWORD        InboundBandwidthInKbps;
    DWORD        OutboundBandwidthInKbps;
    ULONGLONG    NextBillingCycle;
    DWORD        MaxTransferSizeInMegabytes;
    DWORD        Reserved;
} NlmDataPlanStatus;

typedef struct {
    uint32_t seq;
    DWORD    kind;
    uint32_t target_handle;
    NlmGuid  guid;
    DWORD    old_value;
    DWORD    new_value;
    DWORD    flags;
} NlmEventRecord;

typedef struct {
    uint32_t          in_use;
    uint32_t          handle;
    NlmGuid           network_id;
    char              name[NLM_NAME_MAX];
    char              description[NLM_DESC_MAX];
    DWORD             category;
    DWORD             domain_type;
    DWORD             connectivity;
    DWORD             cost_flags;
    DWORD             has_data_plan;
    NlmDataPlanStatus data_plan;
    ULONGLONG         time_created;
    ULONGLONG         time_connected;
    uint32_t          connection_count;
} NlmNetworkEntry;

typedef struct {
    uint32_t          in_use;
    uint32_t          handle;
    NlmGuid           connection_id;
    NlmGuid           adapter_id;
    uint32_t          network_handle;
    uint32_t          if_index;
    DWORD             connectivity;
    DWORD             domain_type;
    DWORD             cost_flags;
    DWORD             has_data_plan;
    NlmDataPlanStatus data_plan;
} NlmConnectionEntry;

typedef struct {
    uint32_t in_use;
    uint32_t handle;
    DWORD    mask;
    uint32_t next_seq;
} NlmListenerEntry;

typedef struct {
    uint32_t           initialized;
    DWORD              global_connectivity;
    DWORD              global_cost;
    DWORD              cost_override_enabled;
    DWORD              cost_override_flags;
    uint32_t           next_network_handle;
    uint32_t           next_connection_handle;
    uint32_t           next_listener_handle;
    uint32_t           event_head;
    uint32_t           event_count;
    uint32_t           event_dropped;
    uint32_t           event_next_seq;
    NlmNetworkEntry    networks[NLM_MAX_NETWORKS];
    NlmConnectionEntry connections[NLM_MAX_CONNECTIONS];
    NlmEventRecord     events[NLM_MAX_EVENTS];
    NlmListenerEntry   listeners[NLM_MAX_LISTENERS];
} NlmState;

static NlmState g_nlm;
static BYTE g_scratch[NLM_SCRATCH_SIZE];

/* ---- Freestanding memory/string/GUID helpers ---- */

INTERNAL void *memset(void *dst, int c, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = (BYTE)c;
    }
    return dst;
}

INTERNAL void *memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

INTERNAL void nlm_mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void nlm_mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL int nlm_guid_eq(const NlmGuid *a, const NlmGuid *b) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < sizeof(NlmGuid); i++) {
        if (pa[i] != pb[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL size_t nlm_str_len(const char *s, size_t max_len) {
    size_t i = 0;
    if (!s) {
        return 0;
    }
    while (i < max_len && s[i] != '\0') {
        i++;
    }
    return i;
}

INTERNAL void nlm_str_copy(char *dst, size_t dst_cap, const char *src) {
    size_t i = 0;
    if (!dst || dst_cap == 0) {
        return;
    }
    if (!src) {
        dst[0] = '\0';
        return;
    }
    while (i + 1u < dst_cap && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

INTERNAL HRESULT nlm_str_export(const char *src, char *out_buf, uint32_t buf_len) {
    size_t len;
    if (!out_buf) {
        return E_POINTER;
    }
    if (buf_len == 0) {
        return E_INSUFFICIENT_BUFFER;
    }
    len = nlm_str_len(src, NLM_DESC_MAX);
    if (len + 1u > (size_t)buf_len) {
        nlm_mem_copy(out_buf, src, (size_t)(buf_len - 1u));
        out_buf[buf_len - 1u] = '\0';
        return E_INSUFFICIENT_BUFFER;
    }
    if (len > 0) {
        nlm_mem_copy(out_buf, src, len);
    }
    out_buf[len] = '\0';
    return S_OK;
}

/* ---- Internal validation and pool lookup ---- */

INTERNAL int nlm_valid_connectivity(DWORD flags) {
    return (flags & ~NLM_CONNECTIVITY_VALID_MASK) == 0;
}

INTERNAL int nlm_valid_category(DWORD category) {
    return category == NLM_NETWORK_CATEGORY_PUBLIC ||
           category == NLM_NETWORK_CATEGORY_PRIVATE ||
           category == NLM_NETWORK_CATEGORY_DOMAIN_AUTHENTICATED;
}

INTERNAL int nlm_valid_domain_type(DWORD domain_type) {
    return domain_type == NLM_DOMAIN_TYPE_NON_DOMAIN_NETWORK ||
           domain_type == NLM_DOMAIN_TYPE_DOMAIN_NETWORK ||
           domain_type == NLM_DOMAIN_TYPE_DOMAIN_AUTHENTICATED;
}

INTERNAL int nlm_valid_cost_flags(DWORD cost_flags) {
    if ((cost_flags & ~NLM_CONNECTION_COST_VALID_MASK) != 0) {
        return 0;
    }
    /* Base cost type must have at most one of UNRESTRICTED / FIXED / VARIABLE. */
    DWORD base = cost_flags & NLM_CONNECTION_COST_BASE_MASK;
    if (base != 0 && (base & (base - 1u)) != 0) {
        return 0;
    }
    return 1;
}

INTERNAL DWORD nlm_apply_dataplan_to_cost(DWORD base_cost, const NlmDataPlanStatus *plan) {
    DWORD cost = base_cost & ~(NLM_CONNECTION_COST_OVERDATALIMIT |
                               NLM_CONNECTION_COST_APPROACHINGDATALIMIT);
    if (!plan) {
        return cost;
    }
    DWORD limit = plan->DataLimitInMegabytes;
    DWORD usage = plan->UsageData.UsageInMegabytes;
    if (limit != 0 && limit != NLM_UNKNOWN_DATAPLAN_VALUE &&
        usage != NLM_UNKNOWN_DATAPLAN_VALUE) {
        if (usage >= limit) {
            cost |= NLM_CONNECTION_COST_OVERDATALIMIT;
        } else if ((uint64_t)usage * 5u >= (uint64_t)limit * 4u) {
            /* 80% threshold matches Windows metered-network approaching-limit rule. */
            cost |= NLM_CONNECTION_COST_APPROACHINGDATALIMIT;
        }
    }
    return cost;
}

INTERNAL void nlm_push_event(
    DWORD kind,
    uint32_t target_handle,
    const NlmGuid *guid,
    DWORD old_value,
    DWORD new_value,
    DWORD flags
) {
    uint32_t idx;
    if (g_nlm.event_count < NLM_MAX_EVENTS) {
        idx = (g_nlm.event_head + g_nlm.event_count) % NLM_MAX_EVENTS;
        g_nlm.event_count++;
    } else {
        idx = g_nlm.event_head;
        g_nlm.event_head = (g_nlm.event_head + 1u) % NLM_MAX_EVENTS;
        g_nlm.event_dropped++;
    }
    NlmEventRecord *ev = &g_nlm.events[idx];
    ev->seq = g_nlm.event_next_seq++;
    ev->kind = kind;
    ev->target_handle = target_handle;
    if (guid) {
        ev->guid = *guid;
    } else {
        nlm_mem_zero(&ev->guid, sizeof(NlmGuid));
    }
    ev->old_value = old_value;
    ev->new_value = new_value;
    ev->flags = flags;
}

INTERNAL NlmNetworkEntry *nlm_find_network(uint32_t handle) {
    uint32_t i;
    if (handle == 0) {
        return NULL;
    }
    for (i = 0; i < NLM_MAX_NETWORKS; i++) {
        if (g_nlm.networks[i].in_use && g_nlm.networks[i].handle == handle) {
            return &g_nlm.networks[i];
        }
    }
    return NULL;
}

INTERNAL NlmConnectionEntry *nlm_find_connection(uint32_t handle) {
    uint32_t i;
    if (handle == 0) {
        return NULL;
    }
    for (i = 0; i < NLM_MAX_CONNECTIONS; i++) {
        if (g_nlm.connections[i].in_use && g_nlm.connections[i].handle == handle) {
            return &g_nlm.connections[i];
        }
    }
    return NULL;
}

INTERNAL NlmListenerEntry *nlm_find_listener(uint32_t handle) {
    uint32_t i;
    if (handle == 0) {
        return NULL;
    }
    for (i = 0; i < NLM_MAX_LISTENERS; i++) {
        if (g_nlm.listeners[i].in_use && g_nlm.listeners[i].handle == handle) {
            return &g_nlm.listeners[i];
        }
    }
    return NULL;
}

INTERNAL DWORD nlm_pick_higher_cost(DWORD a, DWORD b) {
    if (a == NLM_CONNECTION_COST_UNKNOWN) {
        return b;
    }
    if (b == NLM_CONNECTION_COST_UNKNOWN) {
        return a;
    }
    /* Base cost severity: VARIABLE > FIXED > UNRESTRICTED. */
    DWORD base_a = a & NLM_CONNECTION_COST_BASE_MASK;
    DWORD base_b = b & NLM_CONNECTION_COST_BASE_MASK;
    DWORD best_base = base_a;
    if (base_b > best_base) {
        best_base = base_b;
    }
    DWORD mods = (a | b) & NLM_CONNECTION_COST_MODIFIER_MASK;
    return best_base | mods;
}

INTERNAL void nlm_recompute_globals(void) {
    DWORD new_conn = NLM_CONNECTIVITY_DISCONNECTED;
    DWORD new_cost = NLM_CONNECTION_COST_UNKNOWN;
    uint32_t i;

    for (i = 0; i < NLM_MAX_NETWORKS; i++) {
        if (!g_nlm.networks[i].in_use) {
            continue;
        }
        new_conn |= g_nlm.networks[i].connectivity;
        if (g_nlm.networks[i].connectivity != NLM_CONNECTIVITY_DISCONNECTED) {
            new_cost = nlm_pick_higher_cost(new_cost, g_nlm.networks[i].cost_flags);
        }
    }

    if (g_nlm.cost_override_enabled) {
        new_cost = g_nlm.cost_override_flags;
    }

    if (new_conn != g_nlm.global_connectivity) {
        DWORD old_conn = g_nlm.global_connectivity;
        g_nlm.global_connectivity = new_conn;
        nlm_push_event(NLM_EVENT_CONNECTIVITY_CHANGED, 0, NULL, old_conn, new_conn, 0);
    }

    if (new_cost != g_nlm.global_cost) {
        DWORD old_cost = g_nlm.global_cost;
        g_nlm.global_cost = new_cost;
        nlm_push_event(NLM_EVENT_COST_CHANGED, 0, NULL, old_cost, new_cost, 0);
    }
}

INTERNAL void nlm_recompute_network_from_connections(NlmNetworkEntry *net) {
    uint32_t i;
    DWORD conn_flags = NLM_CONNECTIVITY_DISCONNECTED;
    uint32_t count = 0;

    for (i = 0; i < NLM_MAX_CONNECTIONS; i++) {
        if (g_nlm.connections[i].in_use &&
            g_nlm.connections[i].network_handle == net->handle) {
            conn_flags |= g_nlm.connections[i].connectivity;
            count++;
        }
    }
    net->connection_count = count;
    if (count > 0 && conn_flags != net->connectivity) {
        DWORD old_conn = net->connectivity;
        net->connectivity = conn_flags;
        nlm_push_event(NLM_EVENT_NETWORK_CONNECTIVITY_CHANGED, net->handle,
                       &net->network_id, old_conn, conn_flags, 0);
    }
}

INTERNAL void nlm_ensure_initialized(void) {
    if (!g_nlm.initialized) {
        nlm_mem_zero(&g_nlm, sizeof(g_nlm));
        g_nlm.initialized = 1;
        g_nlm.next_network_handle = 1;
        g_nlm.next_connection_handle = 1;
        g_nlm.next_listener_handle = 1;
        g_nlm.event_next_seq = 1;
    }
}

/* ---- Exported lifecycle and global queries ---- */

WASM_EXPORT HRESULT NlmInitialize(void) {
    nlm_mem_zero(&g_nlm, sizeof(g_nlm));
    g_nlm.initialized = 1;
    g_nlm.next_network_handle = 1;
    g_nlm.next_connection_handle = 1;
    g_nlm.next_listener_handle = 1;
    g_nlm.event_next_seq = 1;
    return S_OK;
}

WASM_EXPORT HRESULT NlmReset(void) {
    return NlmInitialize();
}

WASM_EXPORT HRESULT NlmShutdown(void) {
    nlm_mem_zero(&g_nlm, sizeof(g_nlm));
    return S_OK;
}

WASM_EXPORT BOOL NlmIsInitialized(void) {
    return g_nlm.initialized ? TRUE : FALSE;
}

WASM_EXPORT DWORD NlmGetGlobalConnectivity(void) {
    nlm_ensure_initialized();
    return g_nlm.global_connectivity;
}

WASM_EXPORT BOOL NlmIsConnected(void) {
    nlm_ensure_initialized();
    return g_nlm.global_connectivity != NLM_CONNECTIVITY_DISCONNECTED ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmIsConnectedToInternet(void) {
    nlm_ensure_initialized();
    return (g_nlm.global_connectivity & NLM_CONNECTIVITY_INTERNET_MASK) != 0 ? TRUE : FALSE;
}

WASM_EXPORT DWORD NlmGetGlobalCost(void) {
    nlm_ensure_initialized();
    return g_nlm.global_cost;
}

WASM_EXPORT HRESULT NlmSetGlobalCostOverride(DWORD cost_flags, BYTE enabled) {
    nlm_ensure_initialized();
    if (enabled && !nlm_valid_cost_flags(cost_flags)) {
        return E_INVALIDARG;
    }
    g_nlm.cost_override_enabled = enabled ? 1u : 0u;
    g_nlm.cost_override_flags = enabled ? cost_flags : NLM_CONNECTION_COST_UNKNOWN;
    nlm_recompute_globals();
    return S_OK;
}

/* ---- Exported network profile pool routines (INetworkListManager / INetwork) ---- */

WASM_EXPORT HRESULT NlmCreateNetwork(
    const NlmGuid *network_id,
    const char *name,
    const char *description,
    DWORD category,
    DWORD domain_type,
    DWORD connectivity,
    uint32_t *out_handle
) {
    uint32_t i;
    int slot = -1;

    nlm_ensure_initialized();
    if (!network_id || !out_handle) {
        return E_POINTER;
    }
    if (!nlm_valid_category(category) ||
        !nlm_valid_domain_type(domain_type) ||
        !nlm_valid_connectivity(connectivity)) {
        return E_INVALIDARG;
    }

    for (i = 0; i < NLM_MAX_NETWORKS; i++) {
        if (g_nlm.networks[i].in_use) {
            if (nlm_guid_eq(&g_nlm.networks[i].network_id, network_id)) {
                return E_ALREADY_EXISTS;
            }
        } else if (slot < 0) {
            slot = (int)i;
        }
    }

    if (slot < 0) {
        return E_OUTOFMEMORY;
    }

    NlmNetworkEntry *net = &g_nlm.networks[slot];
    nlm_mem_zero(net, sizeof(*net));
    net->in_use = 1;
    net->handle = g_nlm.next_network_handle++;
    net->network_id = *network_id;
    nlm_str_copy(net->name, NLM_NAME_MAX, name);
    nlm_str_copy(net->description, NLM_DESC_MAX, description);
    net->category = category;
    net->domain_type = domain_type;
    net->connectivity = connectivity;
    net->cost_flags = NLM_CONNECTION_COST_UNRESTRICTED;

    *out_handle = net->handle;
    nlm_push_event(NLM_EVENT_NETWORK_ADDED, net->handle, &net->network_id,
                   0, connectivity, category);
    nlm_recompute_globals();
    return S_OK;
}

WASM_EXPORT HRESULT NlmDeleteNetwork(uint32_t handle) {
    uint32_t i;
    NlmNetworkEntry *net;

    nlm_ensure_initialized();
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }

    /* Cascade-delete any connections belonging to this network. */
    for (i = 0; i < NLM_MAX_CONNECTIONS; i++) {
        if (g_nlm.connections[i].in_use &&
            g_nlm.connections[i].network_handle == handle) {
            NlmGuid conn_guid = g_nlm.connections[i].connection_id;
            uint32_t conn_handle = g_nlm.connections[i].handle;
            nlm_mem_zero(&g_nlm.connections[i], sizeof(g_nlm.connections[i]));
            nlm_push_event(NLM_EVENT_CONNECTION_DELETED, conn_handle,
                           &conn_guid, handle, 0, 0);
        }
    }

    NlmGuid net_guid = net->network_id;
    DWORD old_conn = net->connectivity;
    nlm_mem_zero(net, sizeof(*net));
    nlm_push_event(NLM_EVENT_NETWORK_DELETED, handle, &net_guid, old_conn, 0, 0);
    nlm_recompute_globals();
    return S_OK;
}

WASM_EXPORT HRESULT NlmFindNetworkByGuid(const NlmGuid *network_id, uint32_t *out_handle) {
    uint32_t i;
    nlm_ensure_initialized();
    if (!network_id || !out_handle) {
        return E_POINTER;
    }
    for (i = 0; i < NLM_MAX_NETWORKS; i++) {
        if (g_nlm.networks[i].in_use &&
            nlm_guid_eq(&g_nlm.networks[i].network_id, network_id)) {
            *out_handle = g_nlm.networks[i].handle;
            return S_OK;
        }
    }
    *out_handle = 0;
    return E_NOT_FOUND;
}

INTERNAL int nlm_matches_enum_filter(const NlmNetworkEntry *net, DWORD enum_flags) {
    int connected = (net->connectivity != NLM_CONNECTIVITY_DISCONNECTED);
    if (connected && (enum_flags & NLM_ENUM_NETWORK_CONNECTED)) {
        return 1;
    }
    if (!connected && (enum_flags & NLM_ENUM_NETWORK_DISCONNECTED)) {
        return 1;
    }
    return 0;
}

WASM_EXPORT uint32_t NlmGetNetworkCount(DWORD enum_flags) {
    uint32_t i;
    uint32_t count = 0;
    nlm_ensure_initialized();
    for (i = 0; i < NLM_MAX_NETWORKS; i++) {
        if (g_nlm.networks[i].in_use &&
            nlm_matches_enum_filter(&g_nlm.networks[i], enum_flags)) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT HRESULT NlmEnumNetworks(
    DWORD enum_flags,
    uint32_t *out_handles,
    uint32_t max_count,
    uint32_t *out_count
) {
    uint32_t i;
    uint32_t written = 0;
    uint32_t total = 0;

    nlm_ensure_initialized();
    if (!out_count) {
        return E_POINTER;
    }
    if (max_count > 0 && !out_handles) {
        return E_POINTER;
    }
    if (enum_flags == 0 || (enum_flags & ~NLM_ENUM_NETWORK_ALL) != 0) {
        return E_INVALIDARG;
    }

    for (i = 0; i < NLM_MAX_NETWORKS; i++) {
        if (!g_nlm.networks[i].in_use ||
            !nlm_matches_enum_filter(&g_nlm.networks[i], enum_flags)) {
            continue;
        }
        if (written < max_count) {
            out_handles[written++] = g_nlm.networks[i].handle;
        }
        total++;
    }

    *out_count = written;
    return written < total ? S_FALSE : S_OK;
}

WASM_EXPORT HRESULT NlmGetNetworkConnectivity(uint32_t handle, DWORD *out_connectivity) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!out_connectivity) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    *out_connectivity = net->connectivity;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetNetworkConnectivity(uint32_t handle, DWORD connectivity) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!nlm_valid_connectivity(connectivity)) {
        return E_INVALIDARG;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    if (net->connectivity != connectivity) {
        DWORD old_conn = net->connectivity;
        net->connectivity = connectivity;
        nlm_push_event(NLM_EVENT_NETWORK_CONNECTIVITY_CHANGED, net->handle,
                       &net->network_id, old_conn, connectivity, 0);
        nlm_recompute_globals();
    }
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetNetworkCategory(uint32_t handle, DWORD *out_category) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!out_category) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    *out_category = net->category;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetNetworkCategory(uint32_t handle, DWORD category) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!nlm_valid_category(category)) {
        return E_INVALIDARG;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    if (net->category != category) {
        DWORD old_cat = net->category;
        net->category = category;
        nlm_push_event(NLM_EVENT_NETWORK_PROPERTY_CHANGED, net->handle,
                       &net->network_id, old_cat, category,
                       NLM_NETWORK_PROPERTY_CHANGE_CATEGORY_VALUE);
    }
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetNetworkDomainType(uint32_t handle, DWORD *out_domain_type) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!out_domain_type) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    *out_domain_type = net->domain_type;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetNetworkDomainType(uint32_t handle, DWORD domain_type) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!nlm_valid_domain_type(domain_type)) {
        return E_INVALIDARG;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    if (net->domain_type != domain_type) {
        DWORD old_dt = net->domain_type;
        net->domain_type = domain_type;
        nlm_push_event(NLM_EVENT_NETWORK_PROPERTY_CHANGED, net->handle,
                       &net->network_id, old_dt, domain_type,
                       NLM_NETWORK_PROPERTY_CHANGE_CONNECTION);
    }
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetNetworkName(uint32_t handle, char *out_buf, uint32_t buf_len) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    return nlm_str_export(net->name, out_buf, buf_len);
}

WASM_EXPORT HRESULT NlmSetNetworkName(uint32_t handle, const char *name) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!name) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    nlm_str_copy(net->name, NLM_NAME_MAX, name);
    nlm_push_event(NLM_EVENT_NETWORK_PROPERTY_CHANGED, net->handle,
                   &net->network_id, 0, 0, NLM_NETWORK_PROPERTY_CHANGE_NAME);
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetNetworkDescription(uint32_t handle, char *out_buf, uint32_t buf_len) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    return nlm_str_export(net->description, out_buf, buf_len);
}

WASM_EXPORT HRESULT NlmSetNetworkDescription(uint32_t handle, const char *description) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!description) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    nlm_str_copy(net->description, NLM_DESC_MAX, description);
    nlm_push_event(NLM_EVENT_NETWORK_PROPERTY_CHANGED, net->handle,
                   &net->network_id, 0, 0, NLM_NETWORK_PROPERTY_CHANGE_DESCRIPTION);
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetNetworkId(uint32_t handle, NlmGuid *out_guid) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!out_guid) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    *out_guid = net->network_id;
    return S_OK;
}

WASM_EXPORT BOOL NlmIsNetworkConnected(uint32_t handle) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    net = nlm_find_network(handle);
    if (!net) {
        return FALSE;
    }
    return net->connectivity != NLM_CONNECTIVITY_DISCONNECTED ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmIsNetworkConnectedToInternet(uint32_t handle) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    net = nlm_find_network(handle);
    if (!net) {
        return FALSE;
    }
    return (net->connectivity & NLM_CONNECTIVITY_INTERNET_MASK) != 0 ? TRUE : FALSE;
}

WASM_EXPORT HRESULT NlmGetNetworkTimeCreatedAndConnected(
    uint32_t handle,
    ULONGLONG *out_created,
    ULONGLONG *out_connected
) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    if (out_created) {
        *out_created = net->time_created;
    }
    if (out_connected) {
        *out_connected = net->time_connected;
    }
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetNetworkTimestamp(
    uint32_t handle,
    ULONGLONG created,
    ULONGLONG connected
) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    net->time_created = created;
    net->time_connected = connected;
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetNetworkCost(uint32_t handle, DWORD *out_cost) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!out_cost) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    *out_cost = net->cost_flags;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetNetworkCost(uint32_t handle, DWORD cost_flags) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!nlm_valid_cost_flags(cost_flags)) {
        return E_INVALIDARG;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    DWORD effective = net->has_data_plan
        ? nlm_apply_dataplan_to_cost(cost_flags, &net->data_plan)
        : cost_flags;
    if (effective != net->cost_flags) {
        DWORD old_cost = net->cost_flags;
        net->cost_flags = effective;
        nlm_push_event(NLM_EVENT_COST_CHANGED, net->handle,
                       &net->network_id, old_cost, effective, 0);
        nlm_recompute_globals();
    }
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetNetworkDataPlanStatus(
    uint32_t handle,
    NlmDataPlanStatus *out_status
) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!out_status) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    if (!net->has_data_plan) {
        nlm_mem_zero(out_status, sizeof(*out_status));
        out_status->UsageData.UsageInMegabytes = NLM_UNKNOWN_DATAPLAN_VALUE;
        out_status->DataLimitInMegabytes = NLM_UNKNOWN_DATAPLAN_VALUE;
        out_status->InboundBandwidthInKbps = NLM_UNKNOWN_DATAPLAN_VALUE;
        out_status->OutboundBandwidthInKbps = NLM_UNKNOWN_DATAPLAN_VALUE;
        out_status->MaxTransferSizeInMegabytes = NLM_UNKNOWN_DATAPLAN_VALUE;
        return S_FALSE;
    }
    *out_status = net->data_plan;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetNetworkDataPlanStatus(
    uint32_t handle,
    const NlmDataPlanStatus *status
) {
    NlmNetworkEntry *net;
    nlm_ensure_initialized();
    if (!status) {
        return E_POINTER;
    }
    net = nlm_find_network(handle);
    if (!net) {
        return E_NOT_FOUND;
    }
    net->has_data_plan = 1;
    net->data_plan = *status;
    nlm_push_event(NLM_EVENT_DATA_PLAN_CHANGED, net->handle,
                   &net->network_id, 0, status->UsageData.UsageInMegabytes,
                   status->DataLimitInMegabytes);

    DWORD new_cost = nlm_apply_dataplan_to_cost(net->cost_flags, &net->data_plan);
    if (new_cost != net->cost_flags) {
        DWORD old_cost = net->cost_flags;
        net->cost_flags = new_cost;
        nlm_push_event(NLM_EVENT_COST_CHANGED, net->handle,
                       &net->network_id, old_cost, new_cost, 0);
        nlm_recompute_globals();
    }
    return S_OK;
}

/* ---- Exported network connection pool routines (INetworkConnection) ---- */

WASM_EXPORT HRESULT NlmCreateConnection(
    uint32_t network_handle,
    const NlmGuid *conn_id,
    const NlmGuid *adapter_id,
    uint32_t if_index,
    DWORD connectivity,
    DWORD domain_type,
    uint32_t *out_handle
) {
    uint32_t i;
    int slot = -1;
    NlmNetworkEntry *net;

    nlm_ensure_initialized();
    if (!conn_id || !out_handle) {
        return E_POINTER;
    }
    if (!nlm_valid_connectivity(connectivity) || !nlm_valid_domain_type(domain_type)) {
        return E_INVALIDARG;
    }
    net = nlm_find_network(network_handle);
    if (!net) {
        return E_NOT_FOUND;
    }

    for (i = 0; i < NLM_MAX_CONNECTIONS; i++) {
        if (g_nlm.connections[i].in_use) {
            if (nlm_guid_eq(&g_nlm.connections[i].connection_id, conn_id)) {
                return E_ALREADY_EXISTS;
            }
        } else if (slot < 0) {
            slot = (int)i;
        }
    }
    if (slot < 0) {
        return E_OUTOFMEMORY;
    }

    NlmConnectionEntry *conn = &g_nlm.connections[slot];
    nlm_mem_zero(conn, sizeof(*conn));
    conn->in_use = 1;
    conn->handle = g_nlm.next_connection_handle++;
    conn->connection_id = *conn_id;
    if (adapter_id) {
        conn->adapter_id = *adapter_id;
    }
    conn->network_handle = network_handle;
    conn->if_index = if_index;
    conn->connectivity = connectivity;
    conn->domain_type = domain_type;
    conn->cost_flags = net->cost_flags;

    *out_handle = conn->handle;
    nlm_push_event(NLM_EVENT_CONNECTION_ADDED, conn->handle, &conn->connection_id,
                   network_handle, connectivity, if_index);
    nlm_recompute_network_from_connections(net);
    nlm_recompute_globals();
    return S_OK;
}

WASM_EXPORT HRESULT NlmDeleteConnection(uint32_t handle) {
    NlmConnectionEntry *conn;
    NlmNetworkEntry *net;

    nlm_ensure_initialized();
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    uint32_t net_handle = conn->network_handle;
    NlmGuid conn_guid = conn->connection_id;
    DWORD old_conn = conn->connectivity;
    nlm_mem_zero(conn, sizeof(*conn));

    nlm_push_event(NLM_EVENT_CONNECTION_DELETED, handle, &conn_guid,
                   net_handle, old_conn, 0);
    net = nlm_find_network(net_handle);
    if (net) {
        nlm_recompute_network_from_connections(net);
    }
    nlm_recompute_globals();
    return S_OK;
}

WASM_EXPORT HRESULT NlmFindConnectionByGuid(const NlmGuid *conn_id, uint32_t *out_handle) {
    uint32_t i;
    nlm_ensure_initialized();
    if (!conn_id || !out_handle) {
        return E_POINTER;
    }
    for (i = 0; i < NLM_MAX_CONNECTIONS; i++) {
        if (g_nlm.connections[i].in_use &&
            nlm_guid_eq(&g_nlm.connections[i].connection_id, conn_id)) {
            *out_handle = g_nlm.connections[i].handle;
            return S_OK;
        }
    }
    *out_handle = 0;
    return E_NOT_FOUND;
}

WASM_EXPORT uint32_t NlmGetConnectionCount(uint32_t network_handle) {
    uint32_t i;
    uint32_t count = 0;
    nlm_ensure_initialized();
    for (i = 0; i < NLM_MAX_CONNECTIONS; i++) {
        if (!g_nlm.connections[i].in_use) {
            continue;
        }
        if (network_handle == 0 || g_nlm.connections[i].network_handle == network_handle) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT HRESULT NlmEnumConnections(
    uint32_t network_handle,
    uint32_t *out_handles,
    uint32_t max_count,
    uint32_t *out_count
) {
    uint32_t i;
    uint32_t written = 0;
    uint32_t total = 0;

    nlm_ensure_initialized();
    if (!out_count) {
        return E_POINTER;
    }
    if (max_count > 0 && !out_handles) {
        return E_POINTER;
    }
    for (i = 0; i < NLM_MAX_CONNECTIONS; i++) {
        if (!g_nlm.connections[i].in_use) {
            continue;
        }
        if (network_handle != 0 && g_nlm.connections[i].network_handle != network_handle) {
            continue;
        }
        if (written < max_count) {
            out_handles[written++] = g_nlm.connections[i].handle;
        }
        total++;
    }
    *out_count = written;
    return written < total ? S_FALSE : S_OK;
}

WASM_EXPORT HRESULT NlmGetConnectionNetwork(uint32_t handle, uint32_t *out_network_handle) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!out_network_handle) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    *out_network_handle = conn->network_handle;
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetConnectionConnectivity(uint32_t handle, DWORD *out_connectivity) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!out_connectivity) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    *out_connectivity = conn->connectivity;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetConnectionConnectivity(uint32_t handle, DWORD connectivity) {
    NlmConnectionEntry *conn;
    NlmNetworkEntry *net;

    nlm_ensure_initialized();
    if (!nlm_valid_connectivity(connectivity)) {
        return E_INVALIDARG;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    if (conn->connectivity != connectivity) {
        DWORD old_conn = conn->connectivity;
        conn->connectivity = connectivity;
        nlm_push_event(NLM_EVENT_CONNECTION_CONNECTIVITY_CHANGED, conn->handle,
                       &conn->connection_id, old_conn, connectivity, 0);
        net = nlm_find_network(conn->network_handle);
        if (net) {
            nlm_recompute_network_from_connections(net);
        }
        nlm_recompute_globals();
    }
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetConnectionDomainType(uint32_t handle, DWORD *out_domain_type) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!out_domain_type) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    *out_domain_type = conn->domain_type;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetConnectionDomainType(uint32_t handle, DWORD domain_type) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!nlm_valid_domain_type(domain_type)) {
        return E_INVALIDARG;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    if (conn->domain_type != domain_type) {
        DWORD old_dt = conn->domain_type;
        conn->domain_type = domain_type;
        nlm_push_event(NLM_EVENT_CONNECTION_PROPERTY_CHANGED, conn->handle,
                       &conn->connection_id, old_dt, domain_type,
                       NLM_CONNECTION_PROPERTY_CHANGE_AUTHENTICATION);
    }
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetConnectionAdapterId(uint32_t handle, NlmGuid *out_guid) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!out_guid) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    *out_guid = conn->adapter_id;
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetConnectionId(uint32_t handle, NlmGuid *out_guid) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!out_guid) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    *out_guid = conn->connection_id;
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetConnectionIfIndex(uint32_t handle, uint32_t *out_if_index) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!out_if_index) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    *out_if_index = conn->if_index;
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetConnectionCost(uint32_t handle, DWORD *out_cost) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!out_cost) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    *out_cost = conn->cost_flags;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetConnectionCost(uint32_t handle, DWORD cost_flags) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!nlm_valid_cost_flags(cost_flags)) {
        return E_INVALIDARG;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    DWORD effective = conn->has_data_plan
        ? nlm_apply_dataplan_to_cost(cost_flags, &conn->data_plan)
        : cost_flags;
    if (effective != conn->cost_flags) {
        DWORD old_cost = conn->cost_flags;
        conn->cost_flags = effective;
        nlm_push_event(NLM_EVENT_COST_CHANGED, conn->handle,
                       &conn->connection_id, old_cost, effective, 1);
    }
    return S_OK;
}

WASM_EXPORT HRESULT NlmGetConnectionDataPlanStatus(
    uint32_t handle,
    NlmDataPlanStatus *out_status
) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!out_status) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    if (!conn->has_data_plan) {
        nlm_mem_zero(out_status, sizeof(*out_status));
        out_status->UsageData.UsageInMegabytes = NLM_UNKNOWN_DATAPLAN_VALUE;
        out_status->DataLimitInMegabytes = NLM_UNKNOWN_DATAPLAN_VALUE;
        out_status->InboundBandwidthInKbps = NLM_UNKNOWN_DATAPLAN_VALUE;
        out_status->OutboundBandwidthInKbps = NLM_UNKNOWN_DATAPLAN_VALUE;
        out_status->MaxTransferSizeInMegabytes = NLM_UNKNOWN_DATAPLAN_VALUE;
        return S_FALSE;
    }
    *out_status = conn->data_plan;
    return S_OK;
}

WASM_EXPORT HRESULT NlmSetConnectionDataPlanStatus(
    uint32_t handle,
    const NlmDataPlanStatus *status
) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    if (!status) {
        return E_POINTER;
    }
    conn = nlm_find_connection(handle);
    if (!conn) {
        return E_NOT_FOUND;
    }
    conn->has_data_plan = 1;
    conn->data_plan = *status;
    nlm_push_event(NLM_EVENT_DATA_PLAN_CHANGED, conn->handle,
                   &conn->connection_id, 0, status->UsageData.UsageInMegabytes,
                   status->DataLimitInMegabytes);

    DWORD new_cost = nlm_apply_dataplan_to_cost(conn->cost_flags, &conn->data_plan);
    if (new_cost != conn->cost_flags) {
        DWORD old_cost = conn->cost_flags;
        conn->cost_flags = new_cost;
        nlm_push_event(NLM_EVENT_COST_CHANGED, conn->handle,
                       &conn->connection_id, old_cost, new_cost, 1);
    }
    return S_OK;
}

WASM_EXPORT BOOL NlmIsConnectionConnected(uint32_t handle) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    conn = nlm_find_connection(handle);
    if (!conn) {
        return FALSE;
    }
    return conn->connectivity != NLM_CONNECTIVITY_DISCONNECTED ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmIsConnectionConnectedToInternet(uint32_t handle) {
    NlmConnectionEntry *conn;
    nlm_ensure_initialized();
    conn = nlm_find_connection(handle);
    if (!conn) {
        return FALSE;
    }
    return (conn->connectivity & NLM_CONNECTIVITY_INTERNET_MASK) != 0 ? TRUE : FALSE;
}

/* ---- Exported event ring and listener routines ---- */

WASM_EXPORT uint32_t NlmGetEventCount(void) {
    nlm_ensure_initialized();
    return g_nlm.event_count;
}

WASM_EXPORT uint32_t NlmGetDroppedEventCount(void) {
    nlm_ensure_initialized();
    return g_nlm.event_dropped;
}

WASM_EXPORT uint32_t NlmGetLatestEventSeq(void) {
    nlm_ensure_initialized();
    return g_nlm.event_next_seq > 1u ? g_nlm.event_next_seq - 1u : 0u;
}

WASM_EXPORT HRESULT NlmPeekEvent(uint32_t index, NlmEventRecord *out_event) {
    nlm_ensure_initialized();
    if (!out_event) {
        return E_POINTER;
    }
    if (index >= g_nlm.event_count) {
        return E_NOT_FOUND;
    }
    uint32_t slot = (g_nlm.event_head + index) % NLM_MAX_EVENTS;
    *out_event = g_nlm.events[slot];
    return S_OK;
}

WASM_EXPORT HRESULT NlmPopEvent(NlmEventRecord *out_event) {
    nlm_ensure_initialized();
    if (!out_event) {
        return E_POINTER;
    }
    if (g_nlm.event_count == 0) {
        return S_FALSE;
    }
    *out_event = g_nlm.events[g_nlm.event_head];
    g_nlm.event_head = (g_nlm.event_head + 1u) % NLM_MAX_EVENTS;
    g_nlm.event_count--;
    return S_OK;
}

WASM_EXPORT HRESULT NlmClearEvents(void) {
    nlm_ensure_initialized();
    g_nlm.event_head = 0;
    g_nlm.event_count = 0;
    return S_OK;
}

WASM_EXPORT HRESULT NlmRegisterListener(DWORD mask, uint32_t *out_listener_handle) {
    uint32_t i;
    nlm_ensure_initialized();
    if (!out_listener_handle) {
        return E_POINTER;
    }
    if (mask == 0 || (mask & ~NLM_EVENT_ALL) != 0) {
        return E_INVALIDARG;
    }
    for (i = 0; i < NLM_MAX_LISTENERS; i++) {
        if (!g_nlm.listeners[i].in_use) {
            NlmListenerEntry *l = &g_nlm.listeners[i];
            l->in_use = 1;
            l->handle = g_nlm.next_listener_handle++;
            l->mask = mask;
            l->next_seq = g_nlm.event_next_seq;
            *out_listener_handle = l->handle;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT NlmUnregisterListener(uint32_t listener_handle) {
    NlmListenerEntry *l;
    nlm_ensure_initialized();
    l = nlm_find_listener(listener_handle);
    if (!l) {
        return E_NOT_FOUND;
    }
    nlm_mem_zero(l, sizeof(*l));
    return S_OK;
}

WASM_EXPORT HRESULT NlmPollListener(uint32_t listener_handle, NlmEventRecord *out_event) {
    uint32_t i;
    NlmListenerEntry *l;
    nlm_ensure_initialized();
    if (!out_event) {
        return E_POINTER;
    }
    l = nlm_find_listener(listener_handle);
    if (!l) {
        return E_NOT_FOUND;
    }
    for (i = 0; i < g_nlm.event_count; i++) {
        uint32_t slot = (g_nlm.event_head + i) % NLM_MAX_EVENTS;
        const NlmEventRecord *ev = &g_nlm.events[slot];
        if (ev->seq >= l->next_seq && (ev->kind & l->mask) != 0) {
            *out_event = *ev;
            l->next_seq = ev->seq + 1u;
            return S_OK;
        }
    }
    return S_FALSE;
}

/* ---- Exported validation and classification helpers ---- */

WASM_EXPORT BOOL NlmIsValidConnectivity(DWORD connectivity) {
    return nlm_valid_connectivity(connectivity) ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmIsValidCategory(DWORD category) {
    return nlm_valid_category(category) ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmIsValidDomainType(DWORD domain_type) {
    return nlm_valid_domain_type(domain_type) ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmIsValidCostFlags(DWORD cost_flags) {
    return nlm_valid_cost_flags(cost_flags) ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmCostIsMetered(DWORD cost_flags) {
    return (cost_flags & (NLM_CONNECTION_COST_FIXED | NLM_CONNECTION_COST_VARIABLE)) != 0
        ? TRUE
        : FALSE;
}

WASM_EXPORT BOOL NlmCostIsOverLimitOrRoaming(DWORD cost_flags) {
    return (cost_flags & (NLM_CONNECTION_COST_OVERDATALIMIT |
                          NLM_CONNECTION_COST_ROAMING)) != 0
        ? TRUE
        : FALSE;
}

WASM_EXPORT BOOL NlmConnectivityHasIpv4Internet(DWORD connectivity) {
    return (connectivity & NLM_CONNECTIVITY_IPV4_INTERNET) != 0 ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmConnectivityHasIpv6Internet(DWORD connectivity) {
    return (connectivity & NLM_CONNECTIVITY_IPV6_INTERNET) != 0 ? TRUE : FALSE;
}

WASM_EXPORT BOOL NlmConnectivityHasInternet(DWORD connectivity) {
    return (connectivity & NLM_CONNECTIVITY_INTERNET_MASK) != 0 ? TRUE : FALSE;
}

/* ---- Static scratch buffer for freestanding JS/host interop ---- */

WASM_EXPORT BYTE *NlmScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t NlmScratchSize(void) {
    return (uint32_t)sizeof(g_scratch);
}
