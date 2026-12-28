/*
 * Standalone C->WASM port of NT 5.1 Cluster Service API dispatch core.
 *
 * Sources referenced under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   base/cluster/service/api/apip.h    - API_INIT_STATE, API_HANDLE, handle types,
 *                                        HANDLE_DELETED, VALIDATE_* macros
 *   base/cluster/service/api/apiinit.c - ApiState initialization and generic access
 *                                        mapping in ApipConnectCallback
 *   base/cluster/service/api/cluster.c - s_ApiOpenCluster, s_ApiCloseCluster,
 *                                        cluster handle rundown
 *   base/cluster/service/api/enum.c    - s_ApiCreateEnum validation rules,
 *                                        ApipEnumInternalNetworks priority order
 *   base/cluster/service/api/notify.c  - ITEM_TYPE_* masks, ApipEventHandler event
 *                                        to CLUSTER_CHANGE translation, ApipRundownNotify,
 *                                        ApiReportRegistryNotify
 *   base/cluster/service/api/ioctl.c   - s_ApiNodeResourceControl, s_ApiResourceControl,
 *                                        control dispatch validation flow
 *   base/cluster/service/inc/ep.h      - CLUSTER_EVENT_* bit definitions (split lo/hi)
 *   public/sdk/inc/clusapi.h           - CLUSTER_CHANGE_*, CLUSTER_ENUM_*,
 *                                        CLUSTER_CONTROL_OBJECT, CLUSCTL_* shifts/masks
 *   public/sdk/inc/winerror.h          - Win32/cluster ERROR_* status codes
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                   0u
#define ERROR_ACCESS_DENIED             5u
#define ERROR_INVALID_HANDLE            6u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_SHARING_PAUSED            70u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INVALID_NAME              123u
#define ERROR_MORE_DATA                 234u
#define ERROR_NO_MORE_ITEMS             259u
#define ERROR_RESOURCE_NOT_AVAILABLE    5006u
#define ERROR_GROUP_NOT_AVAILABLE       5012u
#define ERROR_NETWORK_NOT_AVAILABLE     5035u
#define ERROR_NODE_NOT_AVAILABLE        5036u

/* base/cluster/service/api/apip.h: API_INIT_STATE */
#define API_STATE_UNINITIALIZED         0u
#define API_STATE_OFFLINE               1u
#define API_STATE_READ_ONLY             2u
#define API_STATE_ONLINE                3u

/* base/cluster/service/api/apip.h: handle types and flags */
#define API_NOTIFY_HANDLE               1u
#define API_NODE_HANDLE                 2u
#define API_GROUP_HANDLE                3u
#define API_RESOURCE_HANDLE             4u
#define API_KEY_HANDLE                  5u
#define API_CLUSTER_HANDLE              6u
#define API_NETWORK_HANDLE              7u
#define API_NETINTERFACE_HANDLE         8u

#define HANDLE_DELETED                  1u

/* public/sdk/inc/clusapi.h: generic cluster access rights */
#define CLUSAPI_READ_ACCESS             0x00000001u
#define CLUSAPI_CHANGE_ACCESS           0x00000002u
#define CLUSAPI_ALL_ACCESS              (CLUSAPI_READ_ACCESS | CLUSAPI_CHANGE_ACCESS)

#define GENERIC_READ_MASK               0x80000000u
#define GENERIC_WRITE_MASK              0x40000000u
#define GENERIC_EXECUTE_MASK            0x20000000u
#define GENERIC_ALL_MASK                0x10000000u

/* public/sdk/inc/clusapi.h: CLUSTER_CHANGE */
#define CLUSTER_CHANGE_NODE_STATE               0x00000001u
#define CLUSTER_CHANGE_NODE_DELETED             0x00000002u
#define CLUSTER_CHANGE_NODE_ADDED               0x00000004u
#define CLUSTER_CHANGE_NODE_PROPERTY            0x00000008u

#define CLUSTER_CHANGE_REGISTRY_NAME            0x00000010u
#define CLUSTER_CHANGE_REGISTRY_ATTRIBUTES      0x00000020u
#define CLUSTER_CHANGE_REGISTRY_VALUE           0x00000040u
#define CLUSTER_CHANGE_REGISTRY_SUBTREE         0x00000080u

#define CLUSTER_CHANGE_RESOURCE_STATE           0x00000100u
#define CLUSTER_CHANGE_RESOURCE_DELETED         0x00000200u
#define CLUSTER_CHANGE_RESOURCE_ADDED           0x00000400u
#define CLUSTER_CHANGE_RESOURCE_PROPERTY        0x00000800u

#define CLUSTER_CHANGE_GROUP_STATE              0x00001000u
#define CLUSTER_CHANGE_GROUP_DELETED            0x00002000u
#define CLUSTER_CHANGE_GROUP_ADDED              0x00004000u
#define CLUSTER_CHANGE_GROUP_PROPERTY           0x00008000u

#define CLUSTER_CHANGE_RESOURCE_TYPE_DELETED    0x00010000u
#define CLUSTER_CHANGE_RESOURCE_TYPE_ADDED      0x00020000u
#define CLUSTER_CHANGE_RESOURCE_TYPE_PROPERTY   0x00040000u

#define CLUSTER_CHANGE_CLUSTER_RECONNECT        0x00080000u

#define CLUSTER_CHANGE_NETWORK_STATE            0x00100000u
#define CLUSTER_CHANGE_NETWORK_DELETED          0x00200000u
#define CLUSTER_CHANGE_NETWORK_ADDED            0x00400000u
#define CLUSTER_CHANGE_NETWORK_PROPERTY         0x00800000u

#define CLUSTER_CHANGE_NETINTERFACE_STATE       0x01000000u
#define CLUSTER_CHANGE_NETINTERFACE_DELETED     0x02000000u
#define CLUSTER_CHANGE_NETINTERFACE_ADDED       0x04000000u
#define CLUSTER_CHANGE_NETINTERFACE_PROPERTY    0x08000000u

#define CLUSTER_CHANGE_QUORUM_STATE             0x10000000u
#define CLUSTER_CHANGE_CLUSTER_STATE            0x20000000u
#define CLUSTER_CHANGE_CLUSTER_PROPERTY         0x40000000u
#define CLUSTER_CHANGE_HANDLE_CLOSE             0x80000000u

/* base/cluster/service/api/notify.c: item classification masks */
#define ITEM_TYPE_OBJECT_NAME ( \
    CLUSTER_CHANGE_GROUP_STATE | CLUSTER_CHANGE_GROUP_ADDED | \
    CLUSTER_CHANGE_GROUP_DELETED | CLUSTER_CHANGE_GROUP_PROPERTY | \
    CLUSTER_CHANGE_NODE_STATE | CLUSTER_CHANGE_NODE_DELETED | \
    CLUSTER_CHANGE_NODE_ADDED | CLUSTER_CHANGE_NODE_PROPERTY | \
    CLUSTER_CHANGE_RESOURCE_STATE | CLUSTER_CHANGE_RESOURCE_ADDED | \
    CLUSTER_CHANGE_RESOURCE_DELETED | CLUSTER_CHANGE_RESOURCE_PROPERTY | \
    CLUSTER_CHANGE_NETWORK_STATE | CLUSTER_CHANGE_NETWORK_ADDED | \
    CLUSTER_CHANGE_NETWORK_DELETED | CLUSTER_CHANGE_NETWORK_PROPERTY | \
    CLUSTER_CHANGE_NETINTERFACE_STATE | CLUSTER_CHANGE_NETINTERFACE_ADDED | \
    CLUSTER_CHANGE_NETINTERFACE_DELETED | CLUSTER_CHANGE_NETINTERFACE_PROPERTY)

#define ITEM_TYPE_OBJECT_ID ( \
    CLUSTER_CHANGE_RESOURCE_TYPE_DELETED | CLUSTER_CHANGE_RESOURCE_TYPE_ADDED | \
    CLUSTER_CHANGE_QUORUM_STATE | CLUSTER_CHANGE_CLUSTER_STATE)

#define ITEM_TYPE_REGISTRY ( \
    CLUSTER_CHANGE_REGISTRY_NAME | CLUSTER_CHANGE_REGISTRY_ATTRIBUTES | \
    CLUSTER_CHANGE_REGISTRY_VALUE | CLUSTER_CHANGE_REGISTRY_SUBTREE)

#define ITEM_TYPE_NAME ( \
    ITEM_TYPE_REGISTRY | CLUSTER_CHANGE_HANDLE_CLOSE | \
    CLUSTER_CHANGE_CLUSTER_PROPERTY)

#define ITEM_KIND_OBJECT_NAME           1u
#define ITEM_KIND_OBJECT_ID             2u
#define ITEM_KIND_NAME                  3u

/* base/cluster/service/inc/ep.h: CLUSTER_EVENT_* (split into lo/hi 32-bit halves) */
#define EV_LO_NODE_DOWN                 0x00000008u
#define EV_LO_NODE_CHANGE               0x00000010u
#define EV_LO_NODE_ADDED                0x00000020u
#define EV_LO_NODE_DELETED              0x00000040u
#define EV_LO_NODE_PROPERTY_CHANGE      0x00000080u
#define EV_LO_NODE_JOIN                 0x00000100u

#define EV_LO_GROUP_ONLINE              0x00000200u
#define EV_LO_GROUP_OFFLINE             0x00000400u
#define EV_LO_GROUP_FAILED              0x00000800u
#define EV_LO_GROUP_CHANGE              0x00001000u
#define EV_LO_GROUP_ADDED               0x00002000u
#define EV_LO_GROUP_DELETED             0x00004000u
#define EV_LO_GROUP_PROPERTY_CHANGE     0x00008000u

#define EV_LO_RESOURCE_ONLINE           0x00010000u
#define EV_LO_RESOURCE_OFFLINE          0x00020000u
#define EV_LO_RESOURCE_FAILED           0x00040000u
#define EV_LO_RESOURCE_CHANGE           0x00080000u
#define EV_LO_RESOURCE_ADDED            0x00100000u
#define EV_LO_RESOURCE_DELETED          0x00200000u
#define EV_LO_RESOURCE_PROPERTY_CHANGE  0x00400000u

#define EV_LO_RESTYPE_ADDED             0x00800000u
#define EV_LO_RESTYPE_DELETED           0x01000000u
#define EV_LO_PROPERTY_CHANGE           0x02000000u

#define EV_LO_NETWORK_UNAVAILABLE       0x04000000u
#define EV_LO_NETWORK_DOWN              0x08000000u
#define EV_LO_NETWORK_PARTITIONED       0x10000000u
#define EV_LO_NETWORK_UP                0x20000000u
#define EV_LO_NETWORK_PROPERTY_CHANGE   0x40000000u
#define EV_LO_NETWORK_ADDED             0x80000000u

#define EV_HI_NETWORK_DELETED           0x00000001u
#define EV_HI_NETINT_UNAVAILABLE        0x00000002u
#define EV_HI_NETINT_FAILED             0x00000004u
#define EV_HI_NETINT_UNREACHABLE        0x00000008u
#define EV_HI_NETINT_UP                 0x00000010u
#define EV_HI_NETINT_PROPERTY_CHANGE    0x00000020u
#define EV_HI_NETINT_ADDED              0x00000040u
#define EV_HI_NETINT_DELETED            0x00000080u
#define EV_HI_API_NODE_UP               0x00000200u

/* public/sdk/inc/clusapi.h: CLUSTER_ENUM */
#define CLUSTER_ENUM_NODE               0x00000001u
#define CLUSTER_ENUM_RESTYPE            0x00000002u
#define CLUSTER_ENUM_RESOURCE           0x00000004u
#define CLUSTER_ENUM_GROUP              0x00000008u
#define CLUSTER_ENUM_NETWORK            0x00000010u
#define CLUSTER_ENUM_NETINTERFACE       0x00000020u
#define CLUSTER_ENUM_INTERNAL_NETWORK   0x80000000u
#define CLUSTER_ENUM_ALL ( \
    CLUSTER_ENUM_NODE | CLUSTER_ENUM_RESTYPE | CLUSTER_ENUM_RESOURCE | \
    CLUSTER_ENUM_GROUP | CLUSTER_ENUM_NETWORK | CLUSTER_ENUM_NETINTERFACE)

/* public/sdk/inc/clusapi.h: CLUSCTL_* */
#define CLUS_ACCESS_ANY                 0u
#define CLUS_ACCESS_READ                1u
#define CLUS_ACCESS_WRITE               2u

#define CLUS_OBJECT_INVALID             0u
#define CLUS_OBJECT_RESOURCE            1u
#define CLUS_OBJECT_RESOURCE_TYPE       2u
#define CLUS_OBJECT_GROUP               3u
#define CLUS_OBJECT_NODE                4u
#define CLUS_OBJECT_NETWORK             5u
#define CLUS_OBJECT_NETINTERFACE        6u
#define CLUS_OBJECT_CLUSTER             7u
#define CLUS_OBJECT_USER                128u

#define CLUSCTL_ACCESS_SHIFT            0u
#define CLUSCTL_FUNCTION_SHIFT          2u
#define CLCTL_INTERNAL_SHIFT            20u
#define CLCTL_USER_SHIFT                21u
#define CLCTL_MODIFY_SHIFT              22u
#define CLCTL_GLOBAL_SHIFT              23u
#define CLUSCTL_OBJECT_SHIFT            24u

#define CLCTL_INTERNAL_MASK             (1u << CLCTL_INTERNAL_SHIFT)
#define CLCTL_USER_MASK                 (1u << CLCTL_USER_SHIFT)
#define CLCTL_MODIFY_MASK               (1u << CLCTL_MODIFY_SHIFT)
#define CLCTL_GLOBAL_MASK               (1u << CLCTL_GLOBAL_SHIFT)
#define CLUSCTL_CONTROL_CODE_MASK       0x003FFFFFu
#define CLUSCTL_OBJECT_MASK             0xFFu
#define CLUSCTL_ACCESS_MODE_MASK        0x03u

#define API_MAX_COMPUTERNAME_LEN        15u

/* Static capacity limits (zero heap) */
#define API_MAX_HANDLES                 64u
#define API_MAX_NOTIFY_PORTS            8u
#define API_MAX_INTERESTS               32u
#define API_NOTIFY_QUEUE_CAP            32u
#define API_MAX_ENUM_OBJECTS            64u
#define API_MAX_ENUM_CURSORS            8u

typedef struct {
    uint32_t in_use;
    uint32_t gen;
    uint32_t type;
    uint32_t flags;
    uint32_t object_id;
    uint32_t inserted;
    uint32_t port_slot;
} api_handle_slot_t;

typedef struct {
    uint32_t filter_type;
    uint32_t notify_key;
    uint32_t object_id;
    uint32_t item_kind;
} api_notify_item_t;

typedef struct {
    uint32_t in_use;
    uint32_t handle;
    uint32_t filter;
    uint32_t head;
    uint32_t tail;
    uint32_t count;
    api_notify_item_t queue[API_NOTIFY_QUEUE_CAP];
} api_notify_port_t;

typedef struct {
    uint32_t in_use;
    uint32_t port_slot;
    uint32_t owner_handle;
    uint32_t object_id;
    uint32_t filter;
    uint32_t notify_key;
} api_interest_t;

typedef struct {
    uint32_t in_use;
    uint32_t enum_type;
    uint32_t object_id;
    uint32_t priority;
} api_enum_obj_t;

typedef struct {
    uint32_t in_use;
    uint32_t count;
    uint32_t cursor;
    uint32_t entry_type[API_MAX_ENUM_OBJECTS];
    uint32_t entry_object_id[API_MAX_ENUM_OBJECTS];
} api_enum_cursor_t;

static uint32_t g_api_state = API_STATE_UNINITIALIZED;
static uint32_t g_handle_seq = 1u;
static api_handle_slot_t g_handles[API_MAX_HANDLES];
static api_notify_port_t g_ports[API_MAX_NOTIFY_PORTS];
static api_interest_t g_interests[API_MAX_INTERESTS];
static api_enum_obj_t g_enum_objs[API_MAX_ENUM_OBJECTS];
static api_enum_cursor_t g_enums[API_MAX_ENUM_CURSORS];

static uint32_t g_last_notify_filter = 0u;
static uint32_t g_last_notify_key = 0u;
static uint32_t g_last_notify_object_id = 0u;
static uint32_t g_last_notify_kind = 0u;

static uint32_t g_last_enum_type = 0u;
static uint32_t g_last_enum_object_id = 0u;

static uint32_t g_ioctl_dispatches = 0u;
static uint32_t g_ioctl_denied = 0u;
static uint32_t g_ioctl_last_code = 0u;
static uint32_t g_ioctl_last_bytes = 0u;

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t make_handle_id(uint32_t slot, uint32_t gen) {
    return ((gen & 0x00FFFFFFu) << 8) | ((slot + 1u) & 0xFFu);
}

static uint32_t lookup_handle_slot(uint32_t handle, uint32_t *out_slot) {
    uint32_t raw_slot;
    uint32_t gen;
    if (handle == 0u) {
        return 0u;
    }
    raw_slot = handle & 0xFFu;
    if (raw_slot == 0u || raw_slot > API_MAX_HANDLES) {
        return 0u;
    }
    raw_slot -= 1u;
    gen = (handle >> 8) & 0x00FFFFFFu;
    if (!g_handles[raw_slot].in_use || g_handles[raw_slot].gen != gen) {
        return 0u;
    }
    *out_slot = raw_slot;
    return 1u;
}

static uint32_t object_not_available_error(uint32_t handle_type) {
    switch (handle_type) {
        case API_NODE_HANDLE:         return ERROR_NODE_NOT_AVAILABLE;
        case API_GROUP_HANDLE:        return ERROR_GROUP_NOT_AVAILABLE;
        case API_RESOURCE_HANDLE:     return ERROR_RESOURCE_NOT_AVAILABLE;
        case API_NETWORK_HANDLE:      return ERROR_NETWORK_NOT_AVAILABLE;
        case API_NETINTERFACE_HANDLE: return ERROR_NETWORK_NOT_AVAILABLE;
        default:                      return ERROR_INVALID_HANDLE;
    }
}

static uint32_t handle_type_for_ctl_object(uint32_t obj_type) {
    switch (obj_type) {
        case CLUS_OBJECT_RESOURCE:     return API_RESOURCE_HANDLE;
        case CLUS_OBJECT_GROUP:        return API_GROUP_HANDLE;
        case CLUS_OBJECT_NODE:         return API_NODE_HANDLE;
        case CLUS_OBJECT_NETWORK:      return API_NETWORK_HANDLE;
        case CLUS_OBJECT_NETINTERFACE: return API_NETINTERFACE_HANDLE;
        case CLUS_OBJECT_CLUSTER:      return API_CLUSTER_HANDLE;
        default:                       return 0u;
    }
}

static uint32_t classify_notify_item(uint32_t filter) {
    if ((filter & ITEM_TYPE_NAME) != 0u) {
        return ITEM_KIND_NAME;
    }
    if ((filter & ITEM_TYPE_OBJECT_ID) != 0u) {
        return ITEM_KIND_OBJECT_ID;
    }
    if ((filter & ITEM_TYPE_OBJECT_NAME) != 0u) {
        return ITEM_KIND_OBJECT_NAME;
    }
    return 0u;
}

static void rundown_handle_interests(uint32_t owner_handle) {
    uint32_t i;
    for (i = 0u; i < API_MAX_INTERESTS; i++) {
        if (g_interests[i].in_use && g_interests[i].owner_handle == owner_handle) {
            g_interests[i].in_use = 0u;
            g_interests[i].port_slot = 0u;
            g_interests[i].owner_handle = 0u;
            g_interests[i].object_id = 0u;
            g_interests[i].filter = 0u;
            g_interests[i].notify_key = 0u;
        }
    }
}

static void enqueue_notify_item(
    uint32_t port_slot,
    uint32_t filter_type,
    uint32_t notify_key,
    uint32_t object_id,
    uint32_t item_kind
) {
    api_notify_port_t *port = &g_ports[port_slot];
    uint32_t idx;
    if (port->count >= API_NOTIFY_QUEUE_CAP) {
        return;
    }
    idx = port->tail;
    port->queue[idx].filter_type = filter_type;
    port->queue[idx].notify_key = notify_key;
    port->queue[idx].object_id = object_id;
    port->queue[idx].item_kind = item_kind;
    port->tail = (idx + 1u) % API_NOTIFY_QUEUE_CAP;
    port->count += 1u;
}

/* Initialization and state (apiinit.c, apip.h) */

WASM_EXPORT
uint32_t clussvc_api_init(uint32_t initial_state) {
    zero_bytes((uint8_t *)g_handles, sizeof(g_handles));
    zero_bytes((uint8_t *)g_ports, sizeof(g_ports));
    zero_bytes((uint8_t *)g_interests, sizeof(g_interests));
    zero_bytes((uint8_t *)g_enum_objs, sizeof(g_enum_objs));
    zero_bytes((uint8_t *)g_enums, sizeof(g_enums));

    g_handle_seq = 1u;
    g_last_notify_filter = 0u;
    g_last_notify_key = 0u;
    g_last_notify_object_id = 0u;
    g_last_notify_kind = 0u;
    g_last_enum_type = 0u;
    g_last_enum_object_id = 0u;
    g_ioctl_dispatches = 0u;
    g_ioctl_denied = 0u;
    g_ioctl_last_code = 0u;
    g_ioctl_last_bytes = 0u;

    if (initial_state > API_STATE_ONLINE) {
        g_api_state = API_STATE_ONLINE;
    } else {
        g_api_state = initial_state;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t clussvc_api_set_state(uint32_t state) {
    if (state > API_STATE_ONLINE) {
        return ERROR_INVALID_PARAMETER;
    }
    g_api_state = state;
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t clussvc_api_get_state(void) {
    return g_api_state;
}

/* API_CHECK_INIT() macro from apip.h */
WASM_EXPORT
uint32_t clussvc_api_check_init(void) {
    if (g_api_state != API_STATE_ONLINE) {
        return ERROR_SHARING_PAUSED;
    }
    return ERROR_SUCCESS;
}

/* ApipConnectCallback generic mask mapping from apiinit.c */
WASM_EXPORT
uint32_t clussvc_api_map_generic_access(uint32_t desired_mask) {
    uint32_t out = desired_mask & ~(GENERIC_READ_MASK | GENERIC_WRITE_MASK |
                                    GENERIC_EXECUTE_MASK | GENERIC_ALL_MASK);
    if ((desired_mask & GENERIC_READ_MASK) != 0u) {
        out |= CLUSAPI_READ_ACCESS;
    }
    if ((desired_mask & GENERIC_WRITE_MASK) != 0u) {
        out |= CLUSAPI_CHANGE_ACCESS;
    }
    if ((desired_mask & GENERIC_EXECUTE_MASK) != 0u) {
        out |= (CLUSAPI_READ_ACCESS | CLUSAPI_CHANGE_ACCESS);
    }
    if ((desired_mask & GENERIC_ALL_MASK) != 0u) {
        out |= CLUSAPI_ALL_ACCESS;
    }
    return out;
}

/* Handle table and rundown (apip.h, cluster.c, notify.c) */

WASM_EXPORT
uint32_t clussvc_api_open_handle(uint32_t handle_type, uint32_t object_id, uint32_t inserted) {
    uint32_t i;
    if (handle_type < API_NOTIFY_HANDLE || handle_type > API_NETINTERFACE_HANDLE) {
        return 0u;
    }
    for (i = 0u; i < API_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            uint32_t gen = g_handle_seq;
            g_handle_seq += 1u;
            if (g_handle_seq == 0u) {
                g_handle_seq = 1u;
            }
            g_handles[i].in_use = 1u;
            g_handles[i].gen = gen;
            g_handles[i].type = handle_type;
            g_handles[i].flags = 0u;
            g_handles[i].object_id = object_id;
            g_handles[i].inserted = (inserted != 0u) ? 1u : 0u;
            g_handles[i].port_slot = API_MAX_NOTIFY_PORTS;
            return make_handle_id(i, gen);
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t clussvc_api_validate_handle(uint32_t handle, uint32_t expected_type, uint32_t require_inserted) {
    uint32_t slot = 0u;
    if (!lookup_handle_slot(handle, &slot)) {
        return ERROR_INVALID_HANDLE;
    }
    if (g_handles[slot].type != expected_type) {
        return ERROR_INVALID_HANDLE;
    }
    if ((g_handles[slot].flags & HANDLE_DELETED) != 0u) {
        return ERROR_INVALID_HANDLE;
    }
    if (require_inserted != 0u && g_handles[slot].inserted == 0u) {
        return object_not_available_error(expected_type);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t clussvc_api_set_object_inserted(uint32_t handle, uint32_t inserted) {
    uint32_t slot = 0u;
    if (!lookup_handle_slot(handle, &slot)) {
        return ERROR_INVALID_HANDLE;
    }
    g_handles[slot].inserted = (inserted != 0u) ? 1u : 0u;
    return ERROR_SUCCESS;
}

/* Implements s_ApiCloseCluster / ApipRundownNotify */
WASM_EXPORT
uint32_t clussvc_api_close_handle(uint32_t handle) {
    uint32_t slot = 0u;
    uint32_t i;
    if (!lookup_handle_slot(handle, &slot)) {
        return ERROR_INVALID_HANDLE;
    }
    g_handles[slot].flags |= HANDLE_DELETED;
    rundown_handle_interests(handle);

    if (g_handles[slot].type == API_NOTIFY_HANDLE &&
        g_handles[slot].port_slot < API_MAX_NOTIFY_PORTS) {
        uint32_t pslot = g_handles[slot].port_slot;
        for (i = 0u; i < API_MAX_INTERESTS; i++) {
            if (g_interests[i].in_use && g_interests[i].port_slot == pslot) {
                g_interests[i].in_use = 0u;
            }
        }
        g_ports[pslot].in_use = 0u;
        g_ports[pslot].handle = 0u;
        g_ports[pslot].filter = 0u;
        g_ports[pslot].head = 0u;
        g_ports[pslot].tail = 0u;
        g_ports[pslot].count = 0u;
    }

    g_handles[slot].in_use = 0u;
    g_handles[slot].type = 0u;
    g_handles[slot].flags = 0u;
    g_handles[slot].object_id = 0u;
    g_handles[slot].inserted = 0u;
    g_handles[slot].port_slot = API_MAX_NOTIFY_PORTS;
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t clussvc_api_get_open_handle_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < API_MAX_HANDLES; i++) {
        if (g_handles[i].in_use) {
            count += 1u;
        }
    }
    return count;
}

/* Notify port, event translation, and dispatch (notify.c, ep.h) */

WASM_EXPORT
uint32_t clussvc_api_translate_event(uint32_t event_lo, uint32_t event_hi) {
    if (event_hi == 0u) {
        switch (event_lo) {
            case EV_LO_NODE_DOWN:
            case EV_LO_NODE_JOIN:
            case EV_LO_NODE_CHANGE:
                return CLUSTER_CHANGE_NODE_STATE;
            case EV_LO_NODE_ADDED:
                return CLUSTER_CHANGE_NODE_ADDED;
            case EV_LO_NODE_PROPERTY_CHANGE:
                return CLUSTER_CHANGE_NODE_PROPERTY;
            case EV_LO_NODE_DELETED:
                return CLUSTER_CHANGE_NODE_DELETED;

            case EV_LO_RESOURCE_ONLINE:
            case EV_LO_RESOURCE_OFFLINE:
            case EV_LO_RESOURCE_FAILED:
            case EV_LO_RESOURCE_CHANGE:
                return CLUSTER_CHANGE_RESOURCE_STATE;
            case EV_LO_RESOURCE_PROPERTY_CHANGE:
                return CLUSTER_CHANGE_RESOURCE_PROPERTY;
            case EV_LO_RESOURCE_ADDED:
                return CLUSTER_CHANGE_RESOURCE_ADDED;
            case EV_LO_RESOURCE_DELETED:
                return CLUSTER_CHANGE_RESOURCE_DELETED;

            case EV_LO_GROUP_ONLINE:
            case EV_LO_GROUP_OFFLINE:
            case EV_LO_GROUP_FAILED:
            case EV_LO_GROUP_CHANGE:
                return CLUSTER_CHANGE_GROUP_STATE;
            case EV_LO_GROUP_PROPERTY_CHANGE:
                return CLUSTER_CHANGE_GROUP_PROPERTY;
            case EV_LO_GROUP_ADDED:
                return CLUSTER_CHANGE_GROUP_ADDED;
            case EV_LO_GROUP_DELETED:
                return CLUSTER_CHANGE_GROUP_DELETED;

            case EV_LO_NETWORK_UNAVAILABLE:
            case EV_LO_NETWORK_DOWN:
            case EV_LO_NETWORK_PARTITIONED:
            case EV_LO_NETWORK_UP:
                return CLUSTER_CHANGE_NETWORK_STATE;
            case EV_LO_NETWORK_PROPERTY_CHANGE:
                return CLUSTER_CHANGE_NETWORK_PROPERTY;
            case EV_LO_NETWORK_ADDED:
                return CLUSTER_CHANGE_NETWORK_ADDED;

            case EV_LO_RESTYPE_ADDED:
                return CLUSTER_CHANGE_RESOURCE_TYPE_ADDED;
            case EV_LO_RESTYPE_DELETED:
                return CLUSTER_CHANGE_RESOURCE_TYPE_DELETED;
            case EV_LO_PROPERTY_CHANGE:
                return CLUSTER_CHANGE_CLUSTER_PROPERTY;
            default:
                return 0u;
        }
    }
    if (event_lo == 0u) {
        switch (event_hi) {
            case EV_HI_NETWORK_DELETED:
                return CLUSTER_CHANGE_NETWORK_DELETED;
            case EV_HI_NETINT_UNAVAILABLE:
            case EV_HI_NETINT_FAILED:
            case EV_HI_NETINT_UNREACHABLE:
            case EV_HI_NETINT_UP:
                return CLUSTER_CHANGE_NETINTERFACE_STATE;
            case EV_HI_NETINT_PROPERTY_CHANGE:
                return CLUSTER_CHANGE_NETINTERFACE_PROPERTY;
            case EV_HI_NETINT_ADDED:
                return CLUSTER_CHANGE_NETINTERFACE_ADDED;
            case EV_HI_NETINT_DELETED:
                return CLUSTER_CHANGE_NETINTERFACE_DELETED;
            case EV_HI_API_NODE_UP:
                return CLUSTER_CHANGE_NODE_STATE;
            default:
                return 0u;
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t clussvc_api_create_notify_port(uint32_t filter) {
    uint32_t pslot;
    uint32_t handle;
    uint32_t hslot = 0u;
    for (pslot = 0u; pslot < API_MAX_NOTIFY_PORTS; pslot++) {
        if (!g_ports[pslot].in_use) {
            handle = clussvc_api_open_handle(API_NOTIFY_HANDLE, pslot + 1u, 1u);
            if (handle == 0u) {
                return 0u;
            }
            if (!lookup_handle_slot(handle, &hslot)) {
                return 0u;
            }
            g_handles[hslot].port_slot = pslot;
            g_ports[pslot].in_use = 1u;
            g_ports[pslot].handle = handle;
            g_ports[pslot].filter = filter;
            g_ports[pslot].head = 0u;
            g_ports[pslot].tail = 0u;
            g_ports[pslot].count = 0u;
            return handle;
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t clussvc_api_register_notify(
    uint32_t port_handle,
    uint32_t filter,
    uint32_t owner_handle,
    uint32_t notify_key
) {
    uint32_t p_hslot = 0u;
    uint32_t pslot;
    uint32_t object_id = 0u;
    uint32_t i;

    if (clussvc_api_validate_handle(port_handle, API_NOTIFY_HANDLE, 0u) != ERROR_SUCCESS) {
        return ERROR_INVALID_HANDLE;
    }
    if (!lookup_handle_slot(port_handle, &p_hslot)) {
        return ERROR_INVALID_HANDLE;
    }
    pslot = g_handles[p_hslot].port_slot;
    if (pslot >= API_MAX_NOTIFY_PORTS || !g_ports[pslot].in_use) {
        return ERROR_INVALID_HANDLE;
    }

    if (owner_handle != 0u) {
        uint32_t o_hslot = 0u;
        if (!lookup_handle_slot(owner_handle, &o_hslot)) {
            return ERROR_INVALID_HANDLE;
        }
        if ((g_handles[o_hslot].flags & HANDLE_DELETED) != 0u) {
            return ERROR_INVALID_HANDLE;
        }
        object_id = g_handles[o_hslot].object_id;
    }

    for (i = 0u; i < API_MAX_INTERESTS; i++) {
        if (!g_interests[i].in_use) {
            g_interests[i].in_use = 1u;
            g_interests[i].port_slot = pslot;
            g_interests[i].owner_handle = owner_handle;
            g_interests[i].object_id = object_id;
            g_interests[i].filter = filter;
            g_interests[i].notify_key = notify_key;
            g_ports[pslot].filter |= filter;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

/* Implements ApipEventHandler dispatch loop from notify.c */
WASM_EXPORT
uint32_t clussvc_api_dispatch_event(uint32_t event_lo, uint32_t event_hi, uint32_t object_id) {
    uint32_t filter = clussvc_api_translate_event(event_lo, event_hi);
    uint32_t item_kind;
    uint32_t pslot;
    uint32_t i;
    uint32_t delivered = 0u;

    if (filter == 0u) {
        return 0u;
    }
    item_kind = classify_notify_item(filter);

    for (pslot = 0u; pslot < API_MAX_NOTIFY_PORTS; pslot++) {
        if (!g_ports[pslot].in_use || (g_ports[pslot].filter & filter) == 0u) {
            continue;
        }
        for (i = 0u; i < API_MAX_INTERESTS; i++) {
            if (!g_interests[i].in_use || g_interests[i].port_slot != pslot) {
                continue;
            }
            if ((g_interests[i].filter & filter) == 0u) {
                continue;
            }
            if (g_interests[i].object_id == 0u || g_interests[i].object_id == object_id) {
                enqueue_notify_item(
                    pslot,
                    filter,
                    g_interests[i].notify_key,
                    object_id,
                    item_kind
                );
                delivered += 1u;
            }
        }
    }
    return delivered;
}

/* Implements ApiReportRegistryNotify from notify.c */
WASM_EXPORT
uint32_t clussvc_api_post_registry_notify(
    uint32_t port_handle,
    uint32_t notify_key,
    uint32_t completion_filter,
    uint32_t key_id
) {
    uint32_t p_hslot = 0u;
    uint32_t pslot;
    if (clussvc_api_validate_handle(port_handle, API_NOTIFY_HANDLE, 0u) != ERROR_SUCCESS) {
        return ERROR_INVALID_HANDLE;
    }
    if ((completion_filter & ~ITEM_TYPE_REGISTRY) != 0u || completion_filter == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!lookup_handle_slot(port_handle, &p_hslot)) {
        return ERROR_INVALID_HANDLE;
    }
    pslot = g_handles[p_hslot].port_slot;
    if (pslot >= API_MAX_NOTIFY_PORTS || !g_ports[pslot].in_use) {
        return ERROR_INVALID_HANDLE;
    }
    enqueue_notify_item(pslot, completion_filter, notify_key, key_id, ITEM_KIND_NAME);
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t clussvc_api_get_notify_count(uint32_t port_handle) {
    uint32_t p_hslot = 0u;
    uint32_t pslot;
    if (clussvc_api_validate_handle(port_handle, API_NOTIFY_HANDLE, 0u) != ERROR_SUCCESS) {
        return 0u;
    }
    if (!lookup_handle_slot(port_handle, &p_hslot)) {
        return 0u;
    }
    pslot = g_handles[p_hslot].port_slot;
    if (pslot >= API_MAX_NOTIFY_PORTS || !g_ports[pslot].in_use) {
        return 0u;
    }
    return g_ports[pslot].count;
}

WASM_EXPORT
uint32_t clussvc_api_pop_notify(uint32_t port_handle) {
    uint32_t p_hslot = 0u;
    uint32_t pslot;
    api_notify_port_t *port;
    api_notify_item_t *item;

    if (clussvc_api_validate_handle(port_handle, API_NOTIFY_HANDLE, 0u) != ERROR_SUCCESS) {
        return ERROR_INVALID_HANDLE;
    }
    if (!lookup_handle_slot(port_handle, &p_hslot)) {
        return ERROR_INVALID_HANDLE;
    }
    pslot = g_handles[p_hslot].port_slot;
    if (pslot >= API_MAX_NOTIFY_PORTS || !g_ports[pslot].in_use) {
        return ERROR_INVALID_HANDLE;
    }
    port = &g_ports[pslot];
    if (port->count == 0u) {
        return ERROR_NO_MORE_ITEMS;
    }
    item = &port->queue[port->head];
    g_last_notify_filter = item->filter_type;
    g_last_notify_key = item->notify_key;
    g_last_notify_object_id = item->object_id;
    g_last_notify_kind = item->item_kind;
    port->head = (port->head + 1u) % API_NOTIFY_QUEUE_CAP;
    port->count -= 1u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_api_last_notify_filter(void) { return g_last_notify_filter; }
WASM_EXPORT uint32_t clussvc_api_last_notify_key(void) { return g_last_notify_key; }
WASM_EXPORT uint32_t clussvc_api_last_notify_object_id(void) { return g_last_notify_object_id; }
WASM_EXPORT uint32_t clussvc_api_last_notify_kind(void) { return g_last_notify_kind; }

/* Cluster enumeration helpers (enum.c) */

WASM_EXPORT
uint32_t clussvc_api_enum_register_object(uint32_t enum_type, uint32_t object_id, uint32_t priority) {
    uint32_t i;
    if (enum_type == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((enum_type & ~(CLUSTER_ENUM_ALL | CLUSTER_ENUM_INTERNAL_NETWORK)) != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < API_MAX_ENUM_OBJECTS; i++) {
        if (!g_enum_objs[i].in_use) {
            g_enum_objs[i].in_use = 1u;
            g_enum_objs[i].enum_type = enum_type;
            g_enum_objs[i].object_id = object_id;
            g_enum_objs[i].priority = priority;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

/* Implements s_ApiCreateEnum validation and internal network priority sorting */
WASM_EXPORT
uint32_t clussvc_api_enum_create(uint32_t dw_type) {
    uint32_t cslot;
    uint32_t i;
    uint32_t j;
    uint32_t n = 0u;
    uint32_t prio_list[API_MAX_ENUM_OBJECTS];

    if (dw_type != CLUSTER_ENUM_NODE) {
        if (clussvc_api_check_init() != ERROR_SUCCESS) {
            return 0u;
        }
    }

    if ((dw_type & CLUSTER_ENUM_INTERNAL_NETWORK) != 0u) {
        if ((dw_type & ~CLUSTER_ENUM_INTERNAL_NETWORK) != 0u) {
            return 0u;
        }
    } else {
        if ((dw_type & ~CLUSTER_ENUM_ALL) != 0u || dw_type == 0u) {
            return 0u;
        }
    }

    for (cslot = 0u; cslot < API_MAX_ENUM_CURSORS; cslot++) {
        if (!g_enums[cslot].in_use) {
            break;
        }
    }
    if (cslot >= API_MAX_ENUM_CURSORS) {
        return 0u;
    }

    g_enums[cslot].in_use = 1u;
    g_enums[cslot].cursor = 0u;

    for (i = 0u; i < API_MAX_ENUM_OBJECTS; i++) {
        if (!g_enum_objs[i].in_use) {
            continue;
        }
        if ((g_enum_objs[i].enum_type & dw_type) != 0u) {
            g_enums[cslot].entry_type[n] = (dw_type == CLUSTER_ENUM_INTERNAL_NETWORK)
                ? CLUSTER_ENUM_INTERNAL_NETWORK
                : (g_enum_objs[i].enum_type & dw_type);
            g_enums[cslot].entry_object_id[n] = g_enum_objs[i].object_id;
            prio_list[n] = g_enum_objs[i].priority;
            n += 1u;
        }
    }

    if (dw_type == CLUSTER_ENUM_INTERNAL_NETWORK && n > 1u) {
        for (i = 0u; i < n; i++) {
            for (j = i + 1u; j < n; j++) {
                if (prio_list[j] > prio_list[i]) {
                    uint32_t tp = prio_list[i];
                    uint32_t tt = g_enums[cslot].entry_type[i];
                    uint32_t to = g_enums[cslot].entry_object_id[i];
                    prio_list[i] = prio_list[j];
                    g_enums[cslot].entry_type[i] = g_enums[cslot].entry_type[j];
                    g_enums[cslot].entry_object_id[i] = g_enums[cslot].entry_object_id[j];
                    prio_list[j] = tp;
                    g_enums[cslot].entry_type[j] = tt;
                    g_enums[cslot].entry_object_id[j] = to;
                }
            }
        }
    }

    g_enums[cslot].count = n;
    return cslot + 1u;
}

WASM_EXPORT
uint32_t clussvc_api_enum_get_count(uint32_t enum_handle) {
    if (enum_handle == 0u || enum_handle > API_MAX_ENUM_CURSORS) {
        return 0u;
    }
    if (!g_enums[enum_handle - 1u].in_use) {
        return 0u;
    }
    return g_enums[enum_handle - 1u].count;
}

WASM_EXPORT
uint32_t clussvc_api_enum_get_entry(uint32_t enum_handle, uint32_t index) {
    api_enum_cursor_t *cur;
    if (enum_handle == 0u || enum_handle > API_MAX_ENUM_CURSORS) {
        return ERROR_INVALID_HANDLE;
    }
    cur = &g_enums[enum_handle - 1u];
    if (!cur->in_use) {
        return ERROR_INVALID_HANDLE;
    }
    if (index >= cur->count) {
        return ERROR_NO_MORE_ITEMS;
    }
    g_last_enum_type = cur->entry_type[index];
    g_last_enum_object_id = cur->entry_object_id[index];
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t clussvc_api_enum_next(uint32_t enum_handle) {
    api_enum_cursor_t *cur;
    uint32_t status;
    if (enum_handle == 0u || enum_handle > API_MAX_ENUM_CURSORS) {
        return ERROR_INVALID_HANDLE;
    }
    cur = &g_enums[enum_handle - 1u];
    if (!cur->in_use) {
        return ERROR_INVALID_HANDLE;
    }
    status = clussvc_api_enum_get_entry(enum_handle, cur->cursor);
    if (status == ERROR_SUCCESS) {
        cur->cursor += 1u;
    }
    return status;
}

WASM_EXPORT
uint32_t clussvc_api_enum_reset(uint32_t enum_handle) {
    if (enum_handle == 0u || enum_handle > API_MAX_ENUM_CURSORS) {
        return ERROR_INVALID_HANDLE;
    }
    if (!g_enums[enum_handle - 1u].in_use) {
        return ERROR_INVALID_HANDLE;
    }
    g_enums[enum_handle - 1u].cursor = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t clussvc_api_enum_close(uint32_t enum_handle) {
    if (enum_handle == 0u || enum_handle > API_MAX_ENUM_CURSORS) {
        return ERROR_INVALID_HANDLE;
    }
    if (!g_enums[enum_handle - 1u].in_use) {
        return ERROR_INVALID_HANDLE;
    }
    g_enums[enum_handle - 1u].in_use = 0u;
    g_enums[enum_handle - 1u].count = 0u;
    g_enums[enum_handle - 1u].cursor = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_api_enum_last_type(void) { return g_last_enum_type; }
WASM_EXPORT uint32_t clussvc_api_enum_last_object_id(void) { return g_last_enum_object_id; }

/* Control code (CLUSCTL_*) encoding, validation, and dispatch (clusapi.h, ioctl.c) */

WASM_EXPORT
uint32_t clussvc_api_ctl_make_code(
    uint32_t object_id,
    uint32_t func,
    uint32_t access,
    uint32_t modify,
    uint32_t is_internal,
    uint32_t is_user,
    uint32_t is_global
) {
    uint32_t code = ((object_id & CLUSCTL_OBJECT_MASK) << CLUSCTL_OBJECT_SHIFT) |
                    ((func & 0x3FFFFu) << CLUSCTL_FUNCTION_SHIFT) |
                    (access & CLUSCTL_ACCESS_MODE_MASK);
    if (modify != 0u) {
        code |= CLCTL_MODIFY_MASK;
    }
    if (is_internal != 0u) {
        code |= CLCTL_INTERNAL_MASK;
    }
    if (is_user != 0u) {
        code |= CLCTL_USER_MASK;
    }
    if (is_global != 0u) {
        code |= CLCTL_GLOBAL_MASK;
    }
    return code;
}

WASM_EXPORT
uint32_t clussvc_api_ctl_get_object(uint32_t control_code) {
    return (control_code >> CLUSCTL_OBJECT_SHIFT) & CLUSCTL_OBJECT_MASK;
}

WASM_EXPORT
uint32_t clussvc_api_ctl_get_access(uint32_t control_code) {
    return (control_code >> CLUSCTL_ACCESS_SHIFT) & CLUSCTL_ACCESS_MODE_MASK;
}

WASM_EXPORT
uint32_t clussvc_api_ctl_get_function(uint32_t control_code) {
    return (control_code >> CLUSCTL_ACCESS_SHIFT) & CLUSCTL_CONTROL_CODE_MASK;
}

WASM_EXPORT
uint32_t clussvc_api_ctl_is_modify(uint32_t control_code) {
    return ((control_code & CLCTL_MODIFY_MASK) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t clussvc_api_ctl_is_internal(uint32_t control_code) {
    return ((control_code & CLCTL_INTERNAL_MASK) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t clussvc_api_ctl_is_user(uint32_t control_code) {
    return ((control_code & CLCTL_USER_MASK) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t clussvc_api_ctl_is_global(uint32_t control_code) {
    return ((control_code & CLCTL_GLOBAL_MASK) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t clussvc_api_ctl_validate(
    uint32_t expected_object,
    uint32_t control_code,
    uint32_t granted_access,
    uint32_t allow_internal
) {
    uint32_t obj = clussvc_api_ctl_get_object(control_code);
    uint32_t access = clussvc_api_ctl_get_access(control_code);

    if (obj == CLUS_OBJECT_INVALID) {
        return ERROR_INVALID_PARAMETER;
    }
    if (expected_object >= CLUS_OBJECT_USER) {
        if (obj < CLUS_OBJECT_USER) {
            return ERROR_INVALID_PARAMETER;
        }
    } else if (obj != expected_object) {
        return ERROR_INVALID_PARAMETER;
    }

    if ((control_code & CLCTL_INTERNAL_MASK) != 0u && allow_internal == 0u) {
        return ERROR_ACCESS_DENIED;
    }

    if (access == CLUS_ACCESS_ANY) {
        return ERROR_SUCCESS;
    }
    if (access == CLUS_ACCESS_READ) {
        return ((granted_access & CLUSAPI_READ_ACCESS) != 0u)
            ? ERROR_SUCCESS
            : ERROR_ACCESS_DENIED;
    }
    if (access == CLUS_ACCESS_WRITE) {
        return ((granted_access & CLUSAPI_CHANGE_ACCESS) != 0u)
            ? ERROR_SUCCESS
            : ERROR_ACCESS_DENIED;
    }
    return ERROR_INVALID_PARAMETER;
}

/* Implements ioctl.c control entry validation flow */
WASM_EXPORT
uint32_t clussvc_api_ioctl_dispatch(
    uint32_t target_handle,
    uint32_t host_node_handle,
    uint32_t control_code,
    uint32_t out_buffer_size,
    uint32_t required_size,
    uint32_t granted_access,
    uint32_t allow_internal
) {
    uint32_t obj;
    uint32_t expected_htype;
    uint32_t status;

    status = clussvc_api_check_init();
    if (status != ERROR_SUCCESS) {
        return status;
    }

    obj = clussvc_api_ctl_get_object(control_code);
    expected_htype = handle_type_for_ctl_object(obj);
    if (expected_htype == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    status = clussvc_api_validate_handle(target_handle, expected_htype, 1u);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    if (host_node_handle != 0u) {
        status = clussvc_api_validate_handle(host_node_handle, API_NODE_HANDLE, 0u);
        if (status != ERROR_SUCCESS) {
            return status;
        }
    }

    status = clussvc_api_ctl_validate(obj, control_code, granted_access, allow_internal);
    if (status != ERROR_SUCCESS) {
        g_ioctl_denied += 1u;
        return status;
    }

    g_ioctl_last_code = control_code;
    if (out_buffer_size < required_size) {
        g_ioctl_last_bytes = 0u;
        return ERROR_MORE_DATA;
    }

    g_ioctl_last_bytes = required_size;
    g_ioctl_dispatches += 1u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_api_ioctl_dispatches(void) { return g_ioctl_dispatches; }
WASM_EXPORT uint32_t clussvc_api_ioctl_denied(void) { return g_ioctl_denied; }
WASM_EXPORT uint32_t clussvc_api_ioctl_last_code(void) { return g_ioctl_last_code; }
WASM_EXPORT uint32_t clussvc_api_ioctl_last_bytes(void) { return g_ioctl_last_bytes; }

/* Cluster name validation helper (cluster.c: ApipValidateClusterName) */
WASM_EXPORT
uint32_t clussvc_api_validate_cluster_name_buf(const uint8_t *name, uint32_t len) {
    uint32_t i;
    if (name == 0 || len == 0u || len > API_MAX_COMPUTERNAME_LEN) {
        return ERROR_INVALID_NAME;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = name[i];
        if (c <= 0x20u || c >= 0x7Fu) {
            return ERROR_INVALID_NAME;
        }
        if (c == '\\' || c == '/' || c == ':' || c == '*' ||
            c == '?' || c == '"' || c == '<' || c == '>' ||
            c == '|' || c == ',' || c == '.') {
            return ERROR_INVALID_NAME;
        }
    }
    return ERROR_SUCCESS;
}
