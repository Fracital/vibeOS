/*
 * NT 5.1 Cluster API (clusapi.dll) freestanding C -> WASM helpers.
 *
 * Derived from:
 *   base/cluster/clusapi/clusapip.h   (CLUSTER, CGROUP, CNODE, CRESOURCE,
 *                                      CNETWORK, CNETINTERFACE, CKEY, flags,
 *                                      IS_CLUSTER_FREE)
 *   base/cluster/clusapi/clusapi.c    (STALE_RPC_HANDLE_THRESHOLD = 40s)
 *   base/cluster/clusapi/group.c      (Open/Create/CloseClusterGroup,
 *                                      GetClusterGroupState)
 *   base/cluster/clusapi/ioctl.c      (Cluster*Control BytesReturned/Required
 *                                      and ERROR_MORE_DATA semantics)
 *   base/cluster/clusapi/intrface.c   (Open/CloseClusterNetInterface,
 *                                      GetClusterNetInterfaceState,
 *                                      GetClusterNetInterface,
 *                                      GetClusterFromNetInterface)
 *   public/sdk/inc/clusapi.h          (CLUSCTL_* shifts/masks/enums and
 *                                      CLUSTER_*_STATE enums)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Win32 error codes used by clusapi.c / group.c / ioctl.c / intrface.c */
#define ERROR_SUCCESS               0u
#define ERROR_INVALID_FUNCTION      1u
#define ERROR_INVALID_HANDLE        6u
#define ERROR_NOT_ENOUGH_MEMORY     8u
#define ERROR_INVALID_PARAMETER     87u
#define ERROR_MORE_DATA             234u
#define ERROR_INVALID_STATE         5023u
#define RPC_S_SERVER_UNAVAILABLE    1722u

/* clusapip.h: CLUSTER.Signature and CLUSTER.Flags */
#define CLUS_SIGNATURE              0x53554C43u /* 'SULC' */
#define CLUS_DELETED                0x00000001u
#define CLUS_DEAD                   0x00000002u
#define CLUS_LOCALCONNECT           0x00000004u

/* clusapi.c: STALE_RPC_HANDLE_THRESHOLD (seconds) */
#define STALE_RPC_HANDLE_THRESHOLD  40u

/* public/sdk/inc/clusapi.h: CLUSTER_CONTROL_OBJECT */
#define CLUS_OBJECT_INVALID         0u
#define CLUS_OBJECT_RESOURCE        1u
#define CLUS_OBJECT_RESOURCE_TYPE   2u
#define CLUS_OBJECT_GROUP           3u
#define CLUS_OBJECT_NODE            4u
#define CLUS_OBJECT_NETWORK         5u
#define CLUS_OBJECT_NETINTERFACE    6u
#define CLUS_OBJECT_CLUSTER         7u
#define CLUS_OBJECT_USER            128u

/* public/sdk/inc/clusapi.h: CLUSCTL_* shifts and masks */
#define CLUSCTL_ACCESS_SHIFT        0u
#define CLUSCTL_FUNCTION_SHIFT      2u
#define CLCTL_INTERNAL_SHIFT        20u
#define CLCTL_USER_SHIFT            21u
#define CLCTL_MODIFY_SHIFT          22u
#define CLCTL_GLOBAL_SHIFT          23u
#define CLUSCTL_OBJECT_SHIFT        24u

#define CLCTL_INTERNAL_MASK         (1u << CLCTL_INTERNAL_SHIFT)
#define CLCTL_USER_MASK             (1u << CLCTL_USER_SHIFT)
#define CLCTL_MODIFY_MASK           (1u << CLCTL_MODIFY_SHIFT)
#define CLCTL_GLOBAL_MASK           (1u << CLCTL_GLOBAL_SHIFT)
#define CLUSCTL_CONTROL_CODE_MASK   0x003FFFFFu
#define CLUSCTL_OBJECT_MASK         0xFFu
#define CLUSCTL_ACCESS_MODE_MASK    0x03u

#define CLUS_ACCESS_ANY             0u
#define CLUS_ACCESS_READ            1u
#define CLUS_ACCESS_WRITE           2u

/* ioctl.c: codes in [0, 0x10000000) are reserved by Microsoft */
#define CLUSCTL_ISV_CODE_BASE       0x10000000u

/* public/sdk/inc/clusapi.h: state enums (unsigned wire representation) */
#define CLUSTER_STATE_UNKNOWN       0xFFFFFFFFu

#define CLUSTER_NODE_UP             0u
#define CLUSTER_NODE_DOWN           1u
#define CLUSTER_NODE_PAUSED         2u
#define CLUSTER_NODE_JOINING        3u

#define CLUSTER_GROUP_ONLINE        0u
#define CLUSTER_GROUP_OFFLINE       1u
#define CLUSTER_GROUP_FAILED        2u
#define CLUSTER_GROUP_PARTIALONLINE 3u
#define CLUSTER_GROUP_PENDING       4u

#define CLUSTER_RES_INHERITED       0u
#define CLUSTER_RES_INITIALIZING    1u
#define CLUSTER_RES_ONLINE          2u
#define CLUSTER_RES_OFFLINE         3u
#define CLUSTER_RES_FAILED          4u
#define CLUSTER_RES_PENDING         128u
#define CLUSTER_RES_ONLINE_PENDING  129u
#define CLUSTER_RES_OFFLINE_PENDING 130u

#define CLUSTER_NET_UNAVAILABLE     0u
#define CLUSTER_NET_DOWN            1u
#define CLUSTER_NET_PARTITIONED     2u
#define CLUSTER_NET_UP              3u

#define CLUSTER_NETIF_UNAVAILABLE   0u
#define CLUSTER_NETIF_FAILED        1u
#define CLUSTER_NETIF_UNREACHABLE   2u
#define CLUSTER_NETIF_UP            3u

/* Handle table capacities (static BSS, zero heap/stack pressure) */
#define MAX_CLUSTERS                16u
#define MAX_OBJECTS                 128u
#define MAX_STALE_HANDLES           64u

/* Child list slots matching IS_CLUSTER_FREE in clusapip.h */
#define CLUS_LIST_KEY               0u
#define CLUS_LIST_RESOURCE          1u
#define CLUS_LIST_GROUP             2u
#define CLUS_LIST_NODE              3u
#define CLUS_LIST_NETWORK           4u
#define CLUS_LIST_NETINTERFACE      5u
#define CLUS_LIST_COUNT             6u

/* Compact decoded CLUSCTL bitflags returned by clusapi_ctl_flags */
#define CLUS_CF_VALID_OBJECT        0x01u
#define CLUS_CF_INTERNAL            0x02u
#define CLUS_CF_USER                0x04u
#define CLUS_CF_MODIFY              0x08u
#define CLUS_CF_GLOBAL              0x10u
#define CLUS_CF_ISV_RANGE           0x20u
#define CLUS_CF_VALID_ACCESS        0x40u

typedef struct {
    uint32_t signature;
    uint32_t ref_count;
    uint32_t flags;
    uint32_t generation;
    uint32_t freed_rpc_len;
    uint32_t child_counts[CLUS_LIST_COUNT];
    uint8_t  in_use;
    uint8_t  pad0;
    uint8_t  pad1;
    uint8_t  pad2;
} clus_cluster_t;

typedef struct {
    uint32_t cluster_idx;
    uint32_t obj_type;      /* CLUS_OBJECT_* */
    uint32_t state;         /* CLUSTER_*_STATE */
    uint32_t notify_count;
    uint32_t rpc_handle;    /* non-zero when live RPC context exists */
    uint8_t  in_use;
    uint8_t  pad0;
    uint8_t  pad1;
    uint8_t  pad2;
} clus_object_t;

typedef struct {
    uint32_t cluster_idx;
    uint32_t rpc_handle;
    uint32_t expire_sec;
    uint8_t  is_binding;
    uint8_t  in_use;
    uint8_t  pad0;
    uint8_t  pad1;
} clus_stale_t;

typedef struct {
    uint32_t opens;
    uint32_t closes;
    uint32_t reconnects;
    uint32_t stale_queued;
    uint32_t stale_freed;
    uint32_t ioctls;
    uint32_t ioctl_more_data;
    uint32_t transitions;
    uint32_t transitions_rejected;
    uint32_t addrefs;
    uint32_t cleanups;
} clus_stats_t;

static clus_cluster_t g_clusters[MAX_CLUSTERS];
static clus_object_t  g_objects[MAX_OBJECTS];
static clus_stale_t   g_stale[MAX_STALE_HANDLES];
static clus_stats_t   g_stats;
static uint32_t       g_next_rpc_handle = 1u;

static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static uint32_t obj_type_to_list(uint32_t obj_type) {
    switch (obj_type) {
    case CLUS_OBJECT_RESOURCE:     return CLUS_LIST_RESOURCE;
    case CLUS_OBJECT_GROUP:        return CLUS_LIST_GROUP;
    case CLUS_OBJECT_NODE:         return CLUS_LIST_NODE;
    case CLUS_OBJECT_NETWORK:      return CLUS_LIST_NETWORK;
    case CLUS_OBJECT_NETINTERFACE: return CLUS_LIST_NETINTERFACE;
    default:                       return CLUS_LIST_KEY;
    }
}

static uint32_t is_cluster_free_internal(const clus_cluster_t *c) {
    uint32_t i;
    if ((c->flags & CLUS_DELETED) == 0u) {
        return 0u;
    }
    for (i = 0u; i < CLUS_LIST_COUNT; i++) {
        if (c->child_counts[i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t default_state_for_type(uint32_t obj_type) {
    switch (obj_type) {
    case CLUS_OBJECT_NODE:         return CLUSTER_NODE_DOWN;
    case CLUS_OBJECT_GROUP:        return CLUSTER_GROUP_OFFLINE;
    case CLUS_OBJECT_RESOURCE:     return CLUSTER_RES_OFFLINE;
    case CLUS_OBJECT_NETWORK:      return CLUSTER_NET_DOWN;
    case CLUS_OBJECT_NETINTERFACE: return CLUSTER_NETIF_UNAVAILABLE;
    default:                       return CLUSTER_STATE_UNKNOWN;
    }
}

static uint32_t is_valid_cluster_idx(uint32_t idx) {
    if (idx == 0u || idx > MAX_CLUSTERS) {
        return 0u;
    }
    if (!g_clusters[idx - 1u].in_use) {
        return 0u;
    }
    if (g_clusters[idx - 1u].signature != CLUS_SIGNATURE) {
        return 0u;
    }
    return 1u;
}

static uint32_t is_valid_obj_idx(uint32_t idx) {
    if (idx == 0u || idx > MAX_OBJECTS) {
        return 0u;
    }
    return g_objects[idx - 1u].in_use ? 1u : 0u;
}

/*
 * Reset all tables and counters.
 */
WASM_EXPORT void clusapi_reset(void) {
    zero_bytes(g_clusters, (uint32_t)sizeof(g_clusters));
    zero_bytes(g_objects, (uint32_t)sizeof(g_objects));
    zero_bytes(g_stale, (uint32_t)sizeof(g_stale));
    zero_bytes(&g_stats, (uint32_t)sizeof(g_stats));
    g_next_rpc_handle = 1u;
}

/*
 * CLUSCTL_* control code decoders (public/sdk/inc/clusapi.h).
 */
WASM_EXPORT uint32_t clusapi_ctl_object(uint32_t code) {
    return (code >> CLUSCTL_OBJECT_SHIFT) & CLUSCTL_OBJECT_MASK;
}

WASM_EXPORT uint32_t clusapi_ctl_function(uint32_t code) {
    return (code >> CLUSCTL_ACCESS_SHIFT) & CLUSCTL_CONTROL_CODE_MASK;
}

WASM_EXPORT uint32_t clusapi_ctl_access(uint32_t code) {
    return (code >> CLUSCTL_ACCESS_SHIFT) & CLUSCTL_ACCESS_MODE_MASK;
}

WASM_EXPORT uint32_t clusapi_ctl_flags(uint32_t code) {
    uint32_t obj = clusapi_ctl_object(code);
    uint32_t acc = clusapi_ctl_access(code);
    uint32_t out = 0u;

    if ((obj >= CLUS_OBJECT_RESOURCE && obj <= CLUS_OBJECT_CLUSTER) ||
        obj >= CLUS_OBJECT_USER) {
        out |= CLUS_CF_VALID_OBJECT;
    }
    if ((code & CLCTL_INTERNAL_MASK) != 0u) {
        out |= CLUS_CF_INTERNAL;
    }
    if ((code & CLCTL_USER_MASK) != 0u) {
        out |= CLUS_CF_USER;
    }
    if ((code & CLCTL_MODIFY_MASK) != 0u) {
        out |= CLUS_CF_MODIFY;
    }
    if ((code & CLCTL_GLOBAL_MASK) != 0u) {
        out |= CLUS_CF_GLOBAL;
    }
    if (code >= CLUSCTL_ISV_CODE_BASE) {
        out |= CLUS_CF_ISV_RANGE;
    }
    if (acc == CLUS_ACCESS_ANY || acc == CLUS_ACCESS_READ ||
        acc == CLUS_ACCESS_WRITE) {
        out |= CLUS_CF_VALID_ACCESS;
    }
    return out;
}

WASM_EXPORT uint32_t clusapi_ctl_make(uint32_t obj, uint32_t func_num,
                                      uint32_t access, uint32_t modify,
                                      uint32_t internal, uint32_t global_bit) {
    uint32_t code = ((obj & CLUSCTL_OBJECT_MASK) << CLUSCTL_OBJECT_SHIFT);
    code |= ((access & CLUSCTL_ACCESS_MODE_MASK) << CLUSCTL_ACCESS_SHIFT);
    code |= ((func_num & 0x3FFFFu) << CLUSCTL_FUNCTION_SHIFT);
    if (internal) {
        code |= CLCTL_INTERNAL_MASK;
    }
    if (modify) {
        code |= CLCTL_MODIFY_MASK;
    }
    if (global_bit) {
        code |= CLCTL_GLOBAL_MASK;
    }
    return code;
}

/*
 * Check whether an ioctl target object matches the control code's object field.
 */
WASM_EXPORT uint32_t clusapi_ctl_matches_object(uint32_t code, uint32_t obj_type) {
    return (clusapi_ctl_object(code) == obj_type) ? 1u : 0u;
}

/*
 * Cluster*Control post-RPC status/size reconciliation (base/cluster/clusapi/ioctl.c):
 *   out_present: 1 if lpOutBuffer != NULL, 0 otherwise
 *   bytes_ret_present: 1 if lpBytesReturned != NULL, 0 otherwise
 *   Returns packed result: low 16 bits = final Win32 status (0, 234, etc.),
 *                          high 16 bits = effective bytes_returned (clamped to 0xFFFF).
 */
WASM_EXPORT uint32_t clusapi_ioctl_finish(uint32_t rpc_status,
                                          uint32_t out_present,
                                          uint32_t out_size,
                                          uint32_t bytes_returned,
                                          uint32_t required,
                                          uint32_t bytes_ret_present) {
    uint32_t status = rpc_status;
    uint32_t effective = bytes_returned;

    g_stats.ioctls++;

    if (status == ERROR_SUCCESS || status == ERROR_MORE_DATA) {
        if (status == ERROR_MORE_DATA && out_present == 0u) {
            status = ERROR_SUCCESS;
        }
        if (effective == 0u) {
            effective = required;
        }
    }

    if (bytes_ret_present == 0u) {
        if (status == ERROR_SUCCESS && effective > out_size) {
            status = ERROR_MORE_DATA;
        }
    }

    if (status == ERROR_MORE_DATA) {
        g_stats.ioctl_more_data++;
    }

    if (effective > 0xFFFFu) {
        effective = 0xFFFFu;
    }
    return (effective << 16u) | (status & 0xFFFFu);
}

/*
 * GetClusterNetInterface buffer-length contract (base/cluster/clusapi/intrface.c):
 *   If buf_present != 0 and buf_cch < name_len + 1 -> ERROR_MORE_DATA.
 *   If buf_present == 0 and buf_cch < name_len + 1 -> ERROR_SUCCESS.
 */
WASM_EXPORT uint32_t clusapi_name_buf_status(uint32_t buf_present,
                                             uint32_t buf_cch,
                                             uint32_t name_len) {
    if (buf_cch < (name_len + 1u)) {
        return buf_present ? ERROR_MORE_DATA : ERROR_SUCCESS;
    }
    return ERROR_SUCCESS;
}

/*
 * CLUSTER handle lifecycle (clusapip.h, clusapi.c).
 * Returns 1-based cluster handle, or 0 if full.
 */
WASM_EXPORT uint32_t clusapi_open_cluster(uint32_t flags) {
    uint32_t i;
    for (i = 0u; i < MAX_CLUSTERS; i++) {
        if (!g_clusters[i].in_use) {
            clus_cluster_t *c = &g_clusters[i];
            zero_bytes(c, (uint32_t)sizeof(*c));
            c->signature = CLUS_SIGNATURE;
            c->ref_count = 1u;
            c->flags = flags & CLUS_LOCALCONNECT;
            c->generation = 1u;
            c->in_use = 1u;
            g_stats.opens++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t clusapi_addref_cluster(uint32_t hcluster) {
    clus_cluster_t *c;
    if (!is_valid_cluster_idx(hcluster)) {
        return ERROR_INVALID_HANDLE;
    }
    c = &g_clusters[hcluster - 1u];
    if ((c->flags & CLUS_DELETED) != 0u) {
        return ERROR_INVALID_HANDLE;
    }
    c->ref_count++;
    g_stats.addrefs++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusapi_cluster_mark_dead(uint32_t hcluster) {
    if (!is_valid_cluster_idx(hcluster)) {
        return ERROR_INVALID_HANDLE;
    }
    g_clusters[hcluster - 1u].flags |= CLUS_DEAD;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusapi_cluster_reconnect(uint32_t hcluster,
                                               uint32_t expected_gen) {
    clus_cluster_t *c;
    if (!is_valid_cluster_idx(hcluster)) {
        return ERROR_INVALID_HANDLE;
    }
    c = &g_clusters[hcluster - 1u];
    if ((c->flags & (CLUS_DEAD | CLUS_DELETED)) != 0u) {
        return RPC_S_SERVER_UNAVAILABLE;
    }
    if (c->generation == expected_gen) {
        c->generation++;
        g_stats.reconnects++;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusapi_is_cluster_free(uint32_t hcluster) {
    if (!is_valid_cluster_idx(hcluster)) {
        return 0u;
    }
    return is_cluster_free_internal(&g_clusters[hcluster - 1u]);
}

static void maybe_cleanup_cluster(uint32_t hcluster) {
    clus_cluster_t *c = &g_clusters[hcluster - 1u];
    if (c->ref_count == 0u && is_cluster_free_internal(c)) {
        zero_bytes(c, (uint32_t)sizeof(*c));
        g_stats.cleanups++;
    }
}

WASM_EXPORT uint32_t clusapi_close_cluster(uint32_t hcluster) {
    clus_cluster_t *c;
    if (!is_valid_cluster_idx(hcluster)) {
        return ERROR_INVALID_HANDLE;
    }
    c = &g_clusters[hcluster - 1u];
    if (c->ref_count > 0u) {
        c->ref_count--;
    }
    if (c->ref_count == 0u) {
        c->flags |= CLUS_DELETED;
    }
    g_stats.closes++;
    maybe_cleanup_cluster(hcluster);
    return ERROR_SUCCESS;
}

/*
 * Child object handles (CGROUP, CNODE, CRESOURCE, CNETWORK, CNETINTERFACE).
 * Mirrors OpenClusterGroup / OpenClusterNetInterface / CloseCluster* /
 * GetClusterFromNetInterface.
 */
WASM_EXPORT uint32_t clusapi_open_object(uint32_t hcluster, uint32_t obj_type) {
    clus_cluster_t *c;
    uint32_t i;
    uint32_t slot;

    if (!is_valid_cluster_idx(hcluster)) {
        return 0u;
    }
    if (obj_type < CLUS_OBJECT_RESOURCE || obj_type > CLUS_OBJECT_NETINTERFACE) {
        return 0u;
    }
    c = &g_clusters[hcluster - 1u];
    if ((c->flags & (CLUS_DELETED | CLUS_DEAD)) != 0u) {
        return 0u;
    }

    for (i = 0u; i < MAX_OBJECTS; i++) {
        if (!g_objects[i].in_use) {
            clus_object_t *o = &g_objects[i];
            zero_bytes(o, (uint32_t)sizeof(*o));
            o->cluster_idx = hcluster;
            o->obj_type = obj_type;
            o->state = default_state_for_type(obj_type);
            o->rpc_handle = g_next_rpc_handle++;
            if (g_next_rpc_handle == 0u) {
                g_next_rpc_handle = 1u;
            }
            o->in_use = 1u;
            slot = obj_type_to_list(obj_type);
            c->child_counts[slot]++;
            g_stats.opens++;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t clusapi_close_object(uint32_t hobj) {
    clus_object_t *o;
    clus_cluster_t *c;
    uint32_t hcluster;
    uint32_t slot;

    if (!is_valid_obj_idx(hobj)) {
        return ERROR_INVALID_HANDLE;
    }
    o = &g_objects[hobj - 1u];
    hcluster = o->cluster_idx;
    if (!is_valid_cluster_idx(hcluster)) {
        return ERROR_INVALID_HANDLE;
    }
    c = &g_clusters[hcluster - 1u];
    slot = obj_type_to_list(o->obj_type);
    if (c->child_counts[slot] > 0u) {
        c->child_counts[slot]--;
    }
    zero_bytes(o, (uint32_t)sizeof(*o));
    g_stats.closes++;
    maybe_cleanup_cluster(hcluster);
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusapi_get_cluster_from_object(uint32_t hobj) {
    uint32_t hcluster;
    if (!is_valid_obj_idx(hobj)) {
        return 0u;
    }
    hcluster = g_objects[hobj - 1u].cluster_idx;
    if (clusapi_addref_cluster(hcluster) != ERROR_SUCCESS) {
        return 0u;
    }
    return hcluster;
}

WASM_EXPORT uint32_t clusapi_get_object_state(uint32_t hobj) {
    if (!is_valid_obj_idx(hobj)) {
        return CLUSTER_STATE_UNKNOWN;
    }
    return g_objects[hobj - 1u].state;
}

/*
 * State transition validators matching NT 5.1 CLUSTER_*_STATE enums.
 */
WASM_EXPORT uint32_t clusapi_state_transition_valid(uint32_t obj_type,
                                                    uint32_t from_state,
                                                    uint32_t to_state) {
    if (from_state == to_state) {
        return 1u;
    }
    switch (obj_type) {
    case CLUS_OBJECT_NODE:
        if (to_state > CLUSTER_NODE_JOINING) {
            return 0u;
        }
        if (from_state == CLUSTER_NODE_DOWN) {
            return (to_state == CLUSTER_NODE_JOINING ||
                    to_state == CLUSTER_NODE_UP) ? 1u : 0u;
        }
        if (from_state == CLUSTER_NODE_JOINING) {
            return (to_state == CLUSTER_NODE_UP ||
                    to_state == CLUSTER_NODE_DOWN) ? 1u : 0u;
        }
        if (from_state == CLUSTER_NODE_UP) {
            return (to_state == CLUSTER_NODE_PAUSED ||
                    to_state == CLUSTER_NODE_DOWN) ? 1u : 0u;
        }
        if (from_state == CLUSTER_NODE_PAUSED) {
            return (to_state == CLUSTER_NODE_UP ||
                    to_state == CLUSTER_NODE_DOWN) ? 1u : 0u;
        }
        return 0u;

    case CLUS_OBJECT_GROUP:
        if (to_state > CLUSTER_GROUP_PENDING) {
            return 0u;
        }
        if (from_state == CLUSTER_GROUP_OFFLINE) {
            return (to_state == CLUSTER_GROUP_PENDING ||
                    to_state == CLUSTER_GROUP_ONLINE ||
                    to_state == CLUSTER_GROUP_PARTIALONLINE ||
                    to_state == CLUSTER_GROUP_FAILED) ? 1u : 0u;
        }
        if (from_state == CLUSTER_GROUP_PENDING) {
            return (to_state == CLUSTER_GROUP_ONLINE ||
                    to_state == CLUSTER_GROUP_OFFLINE ||
                    to_state == CLUSTER_GROUP_PARTIALONLINE ||
                    to_state == CLUSTER_GROUP_FAILED) ? 1u : 0u;
        }
        if (from_state == CLUSTER_GROUP_ONLINE ||
            from_state == CLUSTER_GROUP_PARTIALONLINE) {
            return 1u;
        }
        if (from_state == CLUSTER_GROUP_FAILED) {
            return (to_state == CLUSTER_GROUP_OFFLINE ||
                    to_state == CLUSTER_GROUP_PENDING ||
                    to_state == CLUSTER_GROUP_ONLINE) ? 1u : 0u;
        }
        return 0u;

    case CLUS_OBJECT_RESOURCE:
        if (to_state > CLUSTER_RES_FAILED &&
            (to_state < CLUSTER_RES_PENDING ||
             to_state > CLUSTER_RES_OFFLINE_PENDING)) {
            return 0u;
        }
        if (from_state == CLUSTER_RES_OFFLINE) {
            return (to_state == CLUSTER_RES_INITIALIZING ||
                    to_state == CLUSTER_RES_ONLINE_PENDING ||
                    to_state == CLUSTER_RES_ONLINE ||
                    to_state == CLUSTER_RES_FAILED) ? 1u : 0u;
        }
        if (from_state == CLUSTER_RES_ONLINE) {
            return (to_state == CLUSTER_RES_OFFLINE_PENDING ||
                    to_state == CLUSTER_RES_OFFLINE ||
                    to_state == CLUSTER_RES_FAILED) ? 1u : 0u;
        }
        if (from_state == CLUSTER_RES_INITIALIZING ||
            from_state == CLUSTER_RES_ONLINE_PENDING ||
            from_state == CLUSTER_RES_OFFLINE_PENDING ||
            from_state == CLUSTER_RES_PENDING ||
            from_state == CLUSTER_RES_INHERITED ||
            from_state == CLUSTER_RES_FAILED) {
            return 1u;
        }
        return 0u;

    case CLUS_OBJECT_NETINTERFACE:
        if (to_state > CLUSTER_NETIF_UP) {
            return 0u;
        }
        return (from_state <= CLUSTER_NETIF_UP) ? 1u : 0u;

    case CLUS_OBJECT_NETWORK:
        if (to_state > CLUSTER_NET_UP) {
            return 0u;
        }
        return (from_state <= CLUSTER_NET_UP) ? 1u : 0u;

    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t clusapi_set_object_state(uint32_t hobj, uint32_t new_state) {
    clus_object_t *o;
    if (!is_valid_obj_idx(hobj)) {
        return ERROR_INVALID_HANDLE;
    }
    o = &g_objects[hobj - 1u];
    if (!clusapi_state_transition_valid(o->obj_type, o->state, new_state)) {
        g_stats.transitions_rejected++;
        return ERROR_INVALID_STATE;
    }
    o->state = new_state;
    g_stats.transitions++;
    return ERROR_SUCCESS;
}

/*
 * Deferred stale RPC handle queue (base/cluster/clusapi/clusapi.c:
 * FreeRpcBindingOrContext / FreeObsoleteRpcHandlesEx, 40s threshold).
 */
WASM_EXPORT uint32_t clusapi_queue_stale_handle(uint32_t hcluster,
                                                uint32_t rpc_handle,
                                                uint32_t now_sec,
                                                uint32_t is_binding) {
    uint32_t i;
    if (!is_valid_cluster_idx(hcluster)) {
        return ERROR_INVALID_HANDLE;
    }
    if (rpc_handle == 0u) {
        return ERROR_SUCCESS;
    }
    for (i = 0u; i < MAX_STALE_HANDLES; i++) {
        if (!g_stale[i].in_use) {
            g_stale[i].cluster_idx = hcluster;
            g_stale[i].rpc_handle = rpc_handle;
            g_stale[i].expire_sec = now_sec + STALE_RPC_HANDLE_THRESHOLD;
            g_stale[i].is_binding = is_binding ? 1u : 0u;
            g_stale[i].in_use = 1u;
            g_clusters[hcluster - 1u].freed_rpc_len++;
            g_stats.stale_queued++;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT uint32_t clusapi_reap_stale_handles(uint32_t hcluster,
                                                uint32_t now_sec,
                                                uint32_t cleanup_all) {
    uint32_t i;
    uint32_t freed = 0u;
    if (!is_valid_cluster_idx(hcluster)) {
        return 0u;
    }
    for (i = 0u; i < MAX_STALE_HANDLES; i++) {
        if (!g_stale[i].in_use || g_stale[i].cluster_idx != hcluster) {
            continue;
        }
        if (cleanup_all || now_sec >= g_stale[i].expire_sec) {
            zero_bytes(&g_stale[i], (uint32_t)sizeof(g_stale[i]));
            if (g_clusters[hcluster - 1u].freed_rpc_len > 0u) {
                g_clusters[hcluster - 1u].freed_rpc_len--;
            }
            freed++;
            g_stats.stale_freed++;
        }
    }
    return freed;
}

/*
 * Query cluster metadata and module statistics.
 */
WASM_EXPORT uint32_t clusapi_cluster_info(uint32_t hcluster, uint32_t field) {
    clus_cluster_t *c;
    if (!is_valid_cluster_idx(hcluster)) {
        return 0u;
    }
    c = &g_clusters[hcluster - 1u];
    switch (field) {
    case 0u: return c->ref_count;
    case 1u: return c->flags;
    case 2u: return c->generation;
    case 3u: return c->freed_rpc_len;
    case 4u: return c->child_counts[CLUS_LIST_RESOURCE];
    case 5u: return c->child_counts[CLUS_LIST_GROUP];
    case 6u: return c->child_counts[CLUS_LIST_NODE];
    case 7u: return c->child_counts[CLUS_LIST_NETWORK];
    case 8u: return c->child_counts[CLUS_LIST_NETINTERFACE];
    case 9u: return c->child_counts[CLUS_LIST_KEY];
    default: return 0u;
    }
}

WASM_EXPORT uint32_t clusapi_get_stat(uint32_t which) {
    switch (which) {
    case 0u:  return g_stats.opens;
    case 1u:  return g_stats.closes;
    case 2u:  return g_stats.reconnects;
    case 3u:  return g_stats.stale_queued;
    case 4u:  return g_stats.stale_freed;
    case 5u:  return g_stats.ioctls;
    case 6u:  return g_stats.ioctl_more_data;
    case 7u:  return g_stats.transitions;
    case 8u:  return g_stats.transitions_rejected;
    case 9u:  return g_stats.addrefs;
    case 10u: return g_stats.cleanups;
    default:  return 0u;
    }
}
