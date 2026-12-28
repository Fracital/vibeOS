/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Service API helpers.
 * Grounded in:
 *   base/cluster/service/api/apip.h   (API_INIT_STATE, API_HANDLE, VALIDATE_*)
 *   base/cluster/service/api/enum.c   (s_ApiCreateEnum, ApipAddToEnum, ENUM_SIZE)
 *   base/cluster/service/api/group.c  (s_Api*Group, preferred owners, failover)
 *   base/cluster/service/api/ioctl.c  (s_Api*Control validation)
 *   public/sdk/inc/clusapi.h          (CLUSTER_ENUM_*, CLUSTER_*_STATE, CLUSCTL_*)
 *   public/sdk/inc/winerror.h         (ERROR_*)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Win32 error codes from public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                0u
#define ERROR_INVALID_HANDLE         6u
#define ERROR_NOT_ENOUGH_MEMORY      8u
#define ERROR_SHARING_PAUSED         70u
#define ERROR_INVALID_PARAMETER      87u
#define ERROR_ALREADY_EXISTS         183u
#define ERROR_MORE_DATA              234u
#define ERROR_NO_MORE_ITEMS          259u
#define ERROR_RESOURCE_NOT_AVAILABLE 5006u
#define ERROR_GROUP_NOT_AVAILABLE    5012u
#define ERROR_GROUP_NOT_FOUND        5013u
#define ERROR_INVALID_STATE          5023u
#define ERROR_NETWORK_NOT_AVAILABLE  5035u
#define ERROR_NODE_NOT_AVAILABLE     5036u

/* API_INIT_STATE from base/cluster/service/api/apip.h */
#define API_STATE_UNINITIALIZED 0u
#define API_STATE_OFFLINE       1u
#define API_STATE_READ_ONLY     2u
#define API_STATE_ONLINE        3u

/* API_HANDLE types from base/cluster/service/api/apip.h */
#define API_NOTIFY_HANDLE       1u
#define API_NODE_HANDLE         2u
#define API_GROUP_HANDLE        3u
#define API_RESOURCE_HANDLE     4u
#define API_KEY_HANDLE          5u
#define API_CLUSTER_HANDLE      6u
#define API_NETWORK_HANDLE      7u
#define API_NETINTERFACE_HANDLE 8u

#define HANDLE_DELETED          1u

/* CLUSTER_ENUM from public/sdk/inc/clusapi.h */
#define CLUSTER_ENUM_NODE             0x00000001u
#define CLUSTER_ENUM_RESTYPE          0x00000002u
#define CLUSTER_ENUM_RESOURCE         0x00000004u
#define CLUSTER_ENUM_GROUP            0x00000008u
#define CLUSTER_ENUM_NETWORK          0x00000010u
#define CLUSTER_ENUM_NETINTERFACE     0x00000020u
#define CLUSTER_ENUM_INTERNAL_NETWORK 0x80000000u
#define CLUSTER_ENUM_ALL ( \
    CLUSTER_ENUM_NODE | CLUSTER_ENUM_RESTYPE | CLUSTER_ENUM_RESOURCE | \
    CLUSTER_ENUM_GROUP | CLUSTER_ENUM_NETWORK | CLUSTER_ENUM_NETINTERFACE)

/* CLUSTER_GROUP_ENUM from public/sdk/inc/clusapi.h */
#define CLUSTER_GROUP_ENUM_CONTAINS 0x00000001u
#define CLUSTER_GROUP_ENUM_NODES    0x00000002u
#define CLUSTER_GROUP_ENUM_ALL      0x00000003u

/* CLUSTER_NODE_STATE from public/sdk/inc/clusapi.h */
#define CLUSTER_NODE_STATE_UNKNOWN 0xFFFFFFFFu
#define CLUSTER_NODE_UP            0u
#define CLUSTER_NODE_DOWN          1u
#define CLUSTER_NODE_PAUSED        2u
#define CLUSTER_NODE_JOINING       3u

/* CLUSTER_GROUP_STATE from public/sdk/inc/clusapi.h */
#define CLUSTER_GROUP_STATE_UNKNOWN  0xFFFFFFFFu
#define CLUSTER_GROUP_ONLINE         0u
#define CLUSTER_GROUP_OFFLINE        1u
#define CLUSTER_GROUP_FAILED         2u
#define CLUSTER_GROUP_PARTIAL_ONLINE 3u
#define CLUSTER_GROUP_PENDING        4u

/* CLUSTER_RESOURCE_STATE from public/sdk/inc/clusapi.h */
#define CLUSTER_RESOURCE_STATE_UNKNOWN   0xFFFFFFFFu
#define CLUSTER_RESOURCE_INHERITED       0u
#define CLUSTER_RESOURCE_INITIALIZING    1u
#define CLUSTER_RESOURCE_ONLINE          2u
#define CLUSTER_RESOURCE_OFFLINE         3u
#define CLUSTER_RESOURCE_FAILED          4u
#define CLUSTER_RESOURCE_PENDING         128u
#define CLUSTER_RESOURCE_ONLINE_PENDING  129u
#define CLUSTER_RESOURCE_OFFLINE_PENDING 130u

/* CLUSTER_CONTROL_OBJECT from public/sdk/inc/clusapi.h */
#define CLUS_OBJECT_INVALID       0u
#define CLUS_OBJECT_RESOURCE      1u
#define CLUS_OBJECT_RESOURCE_TYPE 2u
#define CLUS_OBJECT_GROUP         3u
#define CLUS_OBJECT_NODE          4u
#define CLUS_OBJECT_NETWORK       5u
#define CLUS_OBJECT_NETINTERFACE  6u
#define CLUS_OBJECT_CLUSTER       7u
#define CLUS_OBJECT_USER          128u

/* CLUSCTL shifts and masks from public/sdk/inc/clusapi.h */
#define CLUSCTL_ACCESS_SHIFT     0u
#define CLUSCTL_FUNCTION_SHIFT   2u
#define CLCTL_INTERNAL_SHIFT     20u
#define CLCTL_USER_SHIFT         21u
#define CLCTL_MODIFY_SHIFT       22u
#define CLCTL_GLOBAL_SHIFT       23u
#define CLUSCTL_OBJECT_SHIFT     24u

#define CLCTL_INTERNAL_MASK      (1u << CLCTL_INTERNAL_SHIFT)
#define CLCTL_USER_MASK          (1u << CLCTL_USER_SHIFT)
#define CLCTL_MODIFY_MASK        (1u << CLCTL_MODIFY_SHIFT)
#define CLCTL_GLOBAL_MASK        (1u << CLCTL_GLOBAL_SHIFT)
#define CLUSCTL_CONTROL_CODE_MASK 0x003FFFFFu
#define CLUSCTL_OBJECT_MASK      0xFFu
#define CLUSCTL_ACCESS_MODE_MASK 0x03u

/* Enumeration sizing from base/cluster/service/api/apip.h */
#define INITIAL_ENUM_LIST_ALLOCATION 8u
#define ENUM_LIST_HEADER_BYTES       4u
#define ENUM_ENTRY_BYTES             8u

/* Static table capacities */
#define MAX_HANDLES     64u
#define MAX_ENUM_ENTRIES 64u
#define MAX_NODES       16u
#define MAX_GROUPS      32u
#define MAX_RESOURCES   64u
#define MAX_PREF_OWNERS 8u
#define NO_INDEX        0xFFFFFFFFu

typedef struct {
    uint32_t in_use;
    uint32_t type;
    uint32_t flags;
    uint32_t object_id;
    uint32_t inserted;
    uint32_t generation;
} ClusApiHandleEntry;

typedef struct {
    uint32_t type;
    uint32_t object_id;
    uint32_t name_hash;
} ClusEnumEntry;

typedef struct {
    uint32_t in_use;
    uint32_t node_id;
    uint32_t state;
    uint32_t name_hash;
} ClusNodeEntry;

typedef struct {
    uint32_t in_use;
    uint32_t group_id;
    uint32_t state;
    uint32_t owner_node;
    uint32_t name_hash;
    uint32_t pref_count;
    uint32_t pref_nodes[MAX_PREF_OWNERS];
    uint32_t failover_count;
} ClusGroupEntry;

typedef struct {
    uint32_t in_use;
    uint32_t res_id;
    uint32_t group_idx;
    uint32_t state;
    uint32_t name_hash;
} ClusResourceEntry;

static uint32_t g_api_state = API_STATE_UNINITIALIZED;
static uint32_t g_next_gen = 1u;

static ClusApiHandleEntry g_handles[MAX_HANDLES];
static uint32_t g_stat_opened = 0u;
static uint32_t g_stat_closed = 0u;
static uint32_t g_stat_deleted = 0u;
static uint32_t g_stat_val_ok = 0u;
static uint32_t g_stat_val_fail = 0u;

static ClusEnumEntry g_enum_entries[MAX_ENUM_ENTRIES];
static uint32_t g_enum_allocated = INITIAL_ENUM_LIST_ALLOCATION;
static uint32_t g_enum_count = 0u;
static uint32_t g_enum_cursor = 0u;
static uint32_t g_enum_filter = 0u;
static uint32_t g_enum_last_type = 0u;
static uint32_t g_enum_last_id = 0u;
static uint32_t g_enum_last_hash = 0u;

static ClusNodeEntry g_nodes[MAX_NODES];
static ClusGroupEntry g_groups[MAX_GROUPS];
static ClusResourceEntry g_resources[MAX_RESOURCES];

static uint32_t g_ioctl_checked = 0u;
static uint32_t g_ioctl_rejected = 0u;

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t find_node_idx(uint32_t node_id) {
    uint32_t i;
    for (i = 0u; i < MAX_NODES; i++) {
        if (g_nodes[i].in_use && g_nodes[i].node_id == node_id) {
            return i;
        }
    }
    return NO_INDEX;
}

static uint32_t find_group_idx(uint32_t group_id) {
    uint32_t i;
    for (i = 0u; i < MAX_GROUPS; i++) {
        if (g_groups[i].in_use && g_groups[i].group_id == group_id) {
            return i;
        }
    }
    return NO_INDEX;
}

static uint32_t find_resource_idx(uint32_t res_id) {
    uint32_t i;
    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (g_resources[i].in_use && g_resources[i].res_id == res_id) {
            return i;
        }
    }
    return NO_INDEX;
}

static uint32_t handle_not_available_error(uint32_t type) {
    if (type == API_NODE_HANDLE) return ERROR_NODE_NOT_AVAILABLE;
    if (type == API_GROUP_HANDLE) return ERROR_GROUP_NOT_AVAILABLE;
    if (type == API_RESOURCE_HANDLE) return ERROR_RESOURCE_NOT_AVAILABLE;
    if (type == API_NETWORK_HANDLE) return ERROR_NETWORK_NOT_AVAILABLE;
    if (type == API_NETINTERFACE_HANDLE) return ERROR_NETWORK_NOT_AVAILABLE;
    return ERROR_INVALID_HANDLE;
}

static uint32_t decode_handle_slot(uint32_t handle, uint32_t *out_slot, uint32_t *out_gen) {
    uint32_t slot;
    uint32_t gen;
    if (handle == 0u) {
        return 0u;
    }
    slot = (handle & 0xFFFFu) - 1u;
    gen = handle >> 16u;
    if (slot >= MAX_HANDLES || gen == 0u) {
        return 0u;
    }
    *out_slot = slot;
    *out_gen = gen;
    return 1u;
}

static void refresh_group_state(uint32_t gidx) {
    uint32_t i;
    uint32_t total = 0u;
    uint32_t online = 0u;
    uint32_t failed = 0u;
    uint32_t pending = 0u;

    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (g_resources[i].in_use && g_resources[i].group_idx == gidx) {
            uint32_t s = g_resources[i].state;
            total++;
            if (s == CLUSTER_RESOURCE_ONLINE) {
                online++;
            } else if (s == CLUSTER_RESOURCE_FAILED) {
                failed++;
            } else if (s == CLUSTER_RESOURCE_PENDING ||
                       s == CLUSTER_RESOURCE_ONLINE_PENDING ||
                       s == CLUSTER_RESOURCE_OFFLINE_PENDING ||
                       s == CLUSTER_RESOURCE_INITIALIZING) {
                pending++;
            }
        }
    }

    if (pending != 0u) {
        g_groups[gidx].state = CLUSTER_GROUP_PENDING;
    } else if (failed != 0u) {
        g_groups[gidx].state = CLUSTER_GROUP_FAILED;
    } else if (total == 0u) {
        return;
    } else if (online == total) {
        g_groups[gidx].state = CLUSTER_GROUP_ONLINE;
    } else if (online > 0u) {
        g_groups[gidx].state = CLUSTER_GROUP_PARTIAL_ONLINE;
    } else {
        g_groups[gidx].state = CLUSTER_GROUP_OFFLINE;
    }
}

WASM_EXPORT void clussvc_reset(void) {
    zero_bytes((uint8_t *)g_handles, (uint32_t)sizeof(g_handles));
    zero_bytes((uint8_t *)g_enum_entries, (uint32_t)sizeof(g_enum_entries));
    zero_bytes((uint8_t *)g_nodes, (uint32_t)sizeof(g_nodes));
    zero_bytes((uint8_t *)g_groups, (uint32_t)sizeof(g_groups));
    zero_bytes((uint8_t *)g_resources, (uint32_t)sizeof(g_resources));

    g_api_state = API_STATE_UNINITIALIZED;
    g_next_gen = 1u;
    g_stat_opened = 0u;
    g_stat_closed = 0u;
    g_stat_deleted = 0u;
    g_stat_val_ok = 0u;
    g_stat_val_fail = 0u;

    g_enum_allocated = INITIAL_ENUM_LIST_ALLOCATION;
    g_enum_count = 0u;
    g_enum_cursor = 0u;
    g_enum_filter = 0u;
    g_enum_last_type = 0u;
    g_enum_last_id = 0u;
    g_enum_last_hash = 0u;

    g_ioctl_checked = 0u;
    g_ioctl_rejected = 0u;
}

/* API init state (apip.h: API_CHECK_INIT) */
WASM_EXPORT uint32_t clussvc_set_api_state(uint32_t state) {
    if (state > API_STATE_ONLINE) {
        return ERROR_INVALID_PARAMETER;
    }
    g_api_state = state;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_get_api_state(void) {
    return g_api_state;
}

WASM_EXPORT uint32_t clussvc_check_init(void) {
    return (g_api_state == API_STATE_ONLINE) ? ERROR_SUCCESS : ERROR_SHARING_PAUSED;
}

/* Context-handle lifecycle & VALIDATE_* macros from apip.h */
WASM_EXPORT uint32_t clussvc_handle_open(uint32_t type, uint32_t object_id) {
    uint32_t i;
    if (g_api_state != API_STATE_ONLINE) {
        return 0u;
    }
    if (type < API_NOTIFY_HANDLE || type > API_NETINTERFACE_HANDLE) {
        return 0u;
    }
    for (i = 0u; i < MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            uint32_t gen = g_next_gen++;
            if (g_next_gen == 0u || g_next_gen > 0xFFFFu) {
                g_next_gen = 1u;
            }
            g_handles[i].in_use = 1u;
            g_handles[i].type = type;
            g_handles[i].flags = 0u;
            g_handles[i].object_id = object_id;
            g_handles[i].inserted = 1u;
            g_handles[i].generation = gen;
            g_stat_opened++;
            return (gen << 16u) | (i + 1u);
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t clussvc_handle_set_inserted(uint32_t handle, uint32_t inserted) {
    uint32_t slot = 0u;
    uint32_t gen = 0u;
    if (!decode_handle_slot(handle, &slot, &gen)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!g_handles[slot].in_use || g_handles[slot].generation != gen) {
        return ERROR_INVALID_HANDLE;
    }
    g_handles[slot].inserted = inserted ? 1u : 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_handle_delete(uint32_t handle) {
    uint32_t slot = 0u;
    uint32_t gen = 0u;
    if (!decode_handle_slot(handle, &slot, &gen)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!g_handles[slot].in_use || g_handles[slot].generation != gen) {
        return ERROR_INVALID_HANDLE;
    }
    if ((g_handles[slot].flags & HANDLE_DELETED) == 0u) {
        g_handles[slot].flags |= HANDLE_DELETED;
        g_stat_deleted++;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_handle_validate(uint32_t handle, uint32_t expected_type, uint32_t check_exists) {
    uint32_t slot = 0u;
    uint32_t gen = 0u;
    ClusApiHandleEntry *h;
    if (!decode_handle_slot(handle, &slot, &gen)) {
        g_stat_val_fail++;
        return ERROR_INVALID_HANDLE;
    }
    h = &g_handles[slot];
    if (!h->in_use || h->generation != gen || h->type != expected_type) {
        g_stat_val_fail++;
        return ERROR_INVALID_HANDLE;
    }
    /* VALIDATE_NOTIFY rejects HANDLE_DELETED handles (apip.h). */
    if (expected_type == API_NOTIFY_HANDLE && (h->flags & HANDLE_DELETED) != 0u) {
        g_stat_val_fail++;
        return ERROR_INVALID_HANDLE;
    }
    if (check_exists && !h->inserted) {
        g_stat_val_fail++;
        return handle_not_available_error(expected_type);
    }
    g_stat_val_ok++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_handle_close(uint32_t handle) {
    uint32_t slot = 0u;
    uint32_t gen = 0u;
    if (!decode_handle_slot(handle, &slot, &gen)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!g_handles[slot].in_use || g_handles[slot].generation != gen) {
        return ERROR_INVALID_HANDLE;
    }
    g_handles[slot].in_use = 0u;
    g_handles[slot].type = 0u;
    g_handles[slot].flags = 0u;
    g_handles[slot].object_id = 0u;
    g_handles[slot].inserted = 0u;
    g_handles[slot].generation = 0u;
    g_stat_closed++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_handle_stat(uint32_t which) {
    if (which == 0u) return g_stat_opened;
    if (which == 1u) return g_stat_closed;
    if (which == 2u) return g_stat_deleted;
    if (which == 3u) return g_stat_val_ok;
    if (which == 4u) return g_stat_val_fail;
    return 0u;
}

/* Enum filter validation & cursor helpers (enum.c: s_ApiCreateEnum, ApipAddToEnum) */
WASM_EXPORT uint32_t clussvc_enum_size(uint32_t entries) {
    if (entries == 0u) {
        return ENUM_LIST_HEADER_BYTES;
    }
    return (entries - 1u) * ENUM_ENTRY_BYTES + (ENUM_LIST_HEADER_BYTES + ENUM_ENTRY_BYTES);
}

WASM_EXPORT uint32_t clussvc_enum_validate_filter(uint32_t dw_type) {
    if (dw_type != CLUSTER_ENUM_NODE && g_api_state != API_STATE_ONLINE) {
        return ERROR_SHARING_PAUSED;
    }
    if (dw_type == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((dw_type & CLUSTER_ENUM_INTERNAL_NETWORK) != 0u) {
        if ((dw_type & ~CLUSTER_ENUM_INTERNAL_NETWORK) != 0u) {
            return ERROR_INVALID_PARAMETER;
        }
    } else {
        if ((dw_type & ~CLUSTER_ENUM_ALL) != 0u) {
            return ERROR_INVALID_PARAMETER;
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_enum_begin(uint32_t dw_type) {
    uint32_t status = clussvc_enum_validate_filter(dw_type);
    if (status != ERROR_SUCCESS) {
        return status;
    }
    g_enum_filter = dw_type;
    g_enum_allocated = INITIAL_ENUM_LIST_ALLOCATION;
    g_enum_count = 0u;
    g_enum_cursor = 0u;
    g_enum_last_type = 0u;
    g_enum_last_id = 0u;
    g_enum_last_hash = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_enum_add(uint32_t entry_type, uint32_t object_id, uint32_t name_hash) {
    if ((g_enum_filter & entry_type) == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_enum_count >= MAX_ENUM_ENTRIES) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    /* Mirror ApipAddToEnum growth in chunks of 8 entries. */
    if (g_enum_count >= g_enum_allocated) {
        uint32_t new_alloc = g_enum_allocated + INITIAL_ENUM_LIST_ALLOCATION;
        if (new_alloc > MAX_ENUM_ENTRIES) {
            new_alloc = MAX_ENUM_ENTRIES;
        }
        g_enum_allocated = new_alloc;
    }
    g_enum_entries[g_enum_count].type = entry_type;
    g_enum_entries[g_enum_count].object_id = object_id;
    g_enum_entries[g_enum_count].name_hash = name_hash;
    g_enum_count++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_enum_next(void) {
    if (g_enum_cursor >= g_enum_count) {
        return ERROR_NO_MORE_ITEMS;
    }
    g_enum_last_type = g_enum_entries[g_enum_cursor].type;
    g_enum_last_id = g_enum_entries[g_enum_cursor].object_id;
    g_enum_last_hash = g_enum_entries[g_enum_cursor].name_hash;
    g_enum_cursor++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_enum_rewind(void) {
    g_enum_cursor = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_enum_get_count(void) {
    return g_enum_count;
}

WASM_EXPORT uint32_t clussvc_enum_get_allocated(void) {
    return g_enum_allocated;
}

WASM_EXPORT uint32_t clussvc_enum_last_field(uint32_t which) {
    if (which == 0u) return g_enum_last_type;
    if (which == 1u) return g_enum_last_id;
    if (which == 2u) return g_enum_last_hash;
    return 0u;
}

/* Group/resource failover ownership table (group.c) */
WASM_EXPORT uint32_t clussvc_node_register(uint32_t node_id, uint32_t name_hash, uint32_t state) {
    uint32_t i;
    if (state > CLUSTER_NODE_JOINING) {
        return ERROR_INVALID_PARAMETER;
    }
    if (find_node_idx(node_id) != NO_INDEX) {
        return ERROR_ALREADY_EXISTS;
    }
    for (i = 0u; i < MAX_NODES; i++) {
        if (!g_nodes[i].in_use) {
            g_nodes[i].in_use = 1u;
            g_nodes[i].node_id = node_id;
            g_nodes[i].state = state;
            g_nodes[i].name_hash = name_hash;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT uint32_t clussvc_node_set_state(uint32_t node_id, uint32_t state) {
    uint32_t idx = find_node_idx(node_id);
    if (idx == NO_INDEX) {
        return ERROR_NODE_NOT_AVAILABLE;
    }
    if (state > CLUSTER_NODE_JOINING) {
        return ERROR_INVALID_PARAMETER;
    }
    g_nodes[idx].state = state;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_group_create(uint32_t group_id, uint32_t name_hash, uint32_t initial_owner_node) {
    uint32_t i;
    uint32_t nidx;
    if (g_api_state != API_STATE_ONLINE) {
        return ERROR_SHARING_PAUSED;
    }
    if (find_group_idx(group_id) != NO_INDEX) {
        return ERROR_ALREADY_EXISTS;
    }
    nidx = find_node_idx(initial_owner_node);
    if (nidx == NO_INDEX) {
        return ERROR_NODE_NOT_AVAILABLE;
    }
    for (i = 0u; i < MAX_GROUPS; i++) {
        if (!g_groups[i].in_use) {
            uint32_t p;
            g_groups[i].in_use = 1u;
            g_groups[i].group_id = group_id;
            g_groups[i].state = CLUSTER_GROUP_OFFLINE;
            g_groups[i].owner_node = initial_owner_node;
            g_groups[i].name_hash = name_hash;
            g_groups[i].pref_count = 0u;
            g_groups[i].failover_count = 0u;
            for (p = 0u; p < MAX_PREF_OWNERS; p++) {
                g_groups[i].pref_nodes[p] = 0u;
            }
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT uint32_t clussvc_group_add_preferred_owner(uint32_t group_id, uint32_t node_id) {
    uint32_t gidx = find_group_idx(group_id);
    uint32_t i;
    if (gidx == NO_INDEX) {
        return ERROR_GROUP_NOT_FOUND;
    }
    if (find_node_idx(node_id) == NO_INDEX) {
        return ERROR_NODE_NOT_AVAILABLE;
    }
    for (i = 0u; i < g_groups[gidx].pref_count; i++) {
        if (g_groups[gidx].pref_nodes[i] == node_id) {
            return ERROR_SUCCESS;
        }
    }
    if (g_groups[gidx].pref_count >= MAX_PREF_OWNERS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_groups[gidx].pref_nodes[g_groups[gidx].pref_count++] = node_id;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_resource_add(uint32_t res_id, uint32_t group_id, uint32_t name_hash) {
    uint32_t gidx = find_group_idx(group_id);
    uint32_t i;
    if (gidx == NO_INDEX) {
        return ERROR_GROUP_NOT_FOUND;
    }
    if (find_resource_idx(res_id) != NO_INDEX) {
        return ERROR_ALREADY_EXISTS;
    }
    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (!g_resources[i].in_use) {
            g_resources[i].in_use = 1u;
            g_resources[i].res_id = res_id;
            g_resources[i].group_idx = gidx;
            g_resources[i].state = CLUSTER_RESOURCE_OFFLINE;
            g_resources[i].name_hash = name_hash;
            refresh_group_state(gidx);
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT uint32_t clussvc_resource_set_state(uint32_t res_id, uint32_t state) {
    uint32_t ridx = find_resource_idx(res_id);
    if (ridx == NO_INDEX) {
        return ERROR_RESOURCE_NOT_AVAILABLE;
    }
    g_resources[ridx].state = state;
    refresh_group_state(g_resources[ridx].group_idx);
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_group_online(uint32_t group_id) {
    uint32_t gidx = find_group_idx(group_id);
    uint32_t nidx;
    uint32_t i;
    if (g_api_state != API_STATE_ONLINE) {
        return ERROR_SHARING_PAUSED;
    }
    if (gidx == NO_INDEX) {
        return ERROR_GROUP_NOT_FOUND;
    }
    nidx = find_node_idx(g_groups[gidx].owner_node);
    if (nidx == NO_INDEX || g_nodes[nidx].state != CLUSTER_NODE_UP) {
        return ERROR_NODE_NOT_AVAILABLE;
    }
    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (g_resources[i].in_use && g_resources[i].group_idx == gidx) {
            g_resources[i].state = CLUSTER_RESOURCE_ONLINE;
        }
    }
    g_groups[gidx].state = CLUSTER_GROUP_ONLINE;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_group_offline(uint32_t group_id) {
    uint32_t gidx = find_group_idx(group_id);
    uint32_t i;
    if (g_api_state != API_STATE_ONLINE) {
        return ERROR_SHARING_PAUSED;
    }
    if (gidx == NO_INDEX) {
        return ERROR_GROUP_NOT_FOUND;
    }
    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (g_resources[i].in_use && g_resources[i].group_idx == gidx) {
            g_resources[i].state = CLUSTER_RESOURCE_OFFLINE;
        }
    }
    g_groups[gidx].state = CLUSTER_GROUP_OFFLINE;
    return ERROR_SUCCESS;
}

/* Move group to target_node_id, or 0 for automatic preferred-owner failover. */
WASM_EXPORT uint32_t clussvc_group_move(uint32_t group_id, uint32_t target_node_id) {
    uint32_t gidx = find_group_idx(group_id);
    uint32_t chosen_node = NO_INDEX;
    uint32_t i;
    if (g_api_state != API_STATE_ONLINE) {
        return ERROR_SHARING_PAUSED;
    }
    if (gidx == NO_INDEX) {
        return ERROR_GROUP_NOT_FOUND;
    }
    if (target_node_id != 0u) {
        uint32_t nidx = find_node_idx(target_node_id);
        if (nidx == NO_INDEX || g_nodes[nidx].state != CLUSTER_NODE_UP) {
            return ERROR_NODE_NOT_AVAILABLE;
        }
        chosen_node = target_node_id;
    } else {
        for (i = 0u; i < g_groups[gidx].pref_count; i++) {
            uint32_t cand = g_groups[gidx].pref_nodes[i];
            uint32_t nidx = find_node_idx(cand);
            if (cand != g_groups[gidx].owner_node &&
                nidx != NO_INDEX &&
                g_nodes[nidx].state == CLUSTER_NODE_UP) {
                chosen_node = cand;
                break;
            }
        }
        if (chosen_node == NO_INDEX) {
            for (i = 0u; i < MAX_NODES; i++) {
                if (g_nodes[i].in_use &&
                    g_nodes[i].node_id != g_groups[gidx].owner_node &&
                    g_nodes[i].state == CLUSTER_NODE_UP) {
                    chosen_node = g_nodes[i].node_id;
                    break;
                }
            }
        }
        if (chosen_node == NO_INDEX) {
            return ERROR_NODE_NOT_AVAILABLE;
        }
    }
    g_groups[gidx].owner_node = chosen_node;
    g_groups[gidx].failover_count++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_group_get_state(uint32_t group_id) {
    uint32_t gidx = find_group_idx(group_id);
    if (gidx == NO_INDEX) {
        return CLUSTER_GROUP_STATE_UNKNOWN;
    }
    return g_groups[gidx].state;
}

WASM_EXPORT uint32_t clussvc_group_get_owner(uint32_t group_id) {
    uint32_t gidx = find_group_idx(group_id);
    if (gidx == NO_INDEX) {
        return 0u;
    }
    return g_groups[gidx].owner_node;
}

WASM_EXPORT uint32_t clussvc_group_get_failover_count(uint32_t group_id) {
    uint32_t gidx = find_group_idx(group_id);
    if (gidx == NO_INDEX) {
        return 0u;
    }
    return g_groups[gidx].failover_count;
}

/* IOCTL control code decoders & validation (ioctl.c + clusapi.h) */
WASM_EXPORT uint32_t clussvc_ioctl_get_object(uint32_t code) {
    return (code >> CLUSCTL_OBJECT_SHIFT) & CLUSCTL_OBJECT_MASK;
}

WASM_EXPORT uint32_t clussvc_ioctl_get_access(uint32_t code) {
    return (code >> CLUSCTL_ACCESS_SHIFT) & CLUSCTL_ACCESS_MODE_MASK;
}

WASM_EXPORT uint32_t clussvc_ioctl_get_function(uint32_t code) {
    return (code >> CLUSCTL_ACCESS_SHIFT) & CLUSCTL_CONTROL_CODE_MASK;
}

WASM_EXPORT uint32_t clussvc_ioctl_flags(uint32_t code) {
    uint32_t flags = 0u;
    if ((code & CLCTL_INTERNAL_MASK) != 0u) flags |= 1u;
    if ((code & CLCTL_USER_MASK) != 0u) flags |= 2u;
    if ((code & CLCTL_MODIFY_MASK) != 0u) flags |= 4u;
    if ((code & CLCTL_GLOBAL_MASK) != 0u) flags |= 8u;
    return flags;
}

WASM_EXPORT uint32_t clussvc_ioctl_validate(
    uint32_t handle,
    uint32_t expected_handle_type,
    uint32_t control_code,
    uint32_t out_buf_size,
    uint32_t required_size
) {
    uint32_t status;
    uint32_t obj;
    g_ioctl_checked++;
    if (g_api_state != API_STATE_ONLINE) {
        g_ioctl_rejected++;
        return ERROR_SHARING_PAUSED;
    }
    status = clussvc_handle_validate(handle, expected_handle_type, 1u);
    if (status != ERROR_SUCCESS) {
        g_ioctl_rejected++;
        return status;
    }
    obj = clussvc_ioctl_get_object(control_code);
    if (obj == CLUS_OBJECT_INVALID) {
        g_ioctl_rejected++;
        return ERROR_INVALID_PARAMETER;
    }
    if (out_buf_size < required_size) {
        g_ioctl_rejected++;
        return ERROR_MORE_DATA;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clussvc_ioctl_stat(uint32_t which) {
    if (which == 0u) return g_ioctl_checked;
    if (which == 1u) return g_ioctl_rejected;
    return 0u;
}
