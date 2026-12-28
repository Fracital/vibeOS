/*
 * Standalone C->WASM port of NT 5.1 Cluster Service Failover Manager (FM).
 *
 * Sources referenced under /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/:
 *   inc/clusdef.h              - ClusterMinNodeId, ClusterDefaultMaxNodes
 *   inc/clusudef.h             - CLUSTER_GROUP_DEFAULT_*, CLUSTER_RESOURCE_DEFAULT_*
 *   service/inc/fm.h           - FM_GROUP_STRUCT_*, RESOURCE_* flags, FM_GROUP, FM_RESOURCE
 *   service/inc/gum.h          - FmUpdatePossibleNodeForResType
 *   service/fm/fmp.h           - FM_RPC_TIMEOUT, PENDING_TIMEOUT, FM_EVENT_*,
 *                                FAILBACK_TYPE, RESTART_ACTION, FMP_*_SIGNATURE,
 *                                FMP_VOTE_POSSIBLE_NODE_FOR_RESTYPE
 *   service/fm/group.c         - FmpFindAnotherNode, FmpGetGroupState, FmpMoveGroup
 *   service/fm/resource.c      - FmpCreateResource, FmpOnlineResource, FmpOfflineResource
 *   service/fm/resfail.c       - FmpHandleResourceFailure, FmpHandleResourceTransition,
 *                                FmpDelayedStartRes
 *   service/fm/tree.c          - FmpRestartResourceTree, FmpOfflineWaitingTree,
 *                                FmpAddResourceToDependencyTree
 *   service/fm/fmvote.c        - FmpGumVoteHandler, FmpVotePossibleNodeForResType
 *   service/fm/fmevent.c       - FmpHandleGroupFailure
 *   public/sdk/inc/clusapi.h   - CLUSTER_NODE_STATE, CLUSTER_GROUP_STATE,
 *                                CLUSTER_RESOURCE_STATE
 *   public/sdk/inc/winerror.h  - ERROR_* Win32 cluster status codes
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* inc/clusdef.h */
#define CLUSTER_MIN_NODE_ID         1u
#define CLUSTER_DEFAULT_MAX_NODES   16u
#define CLUSTER_NODE_ARRAY_LEN      (CLUSTER_MIN_NODE_ID + CLUSTER_DEFAULT_MAX_NODES)

/* Fixed table bounds for freestanding static allocation */
#define FM_GROUP_MAX                16u
#define FM_RESOURCE_MAX             32u
#define FM_DEP_MAX                  64u
#define FM_RESTYPE_MAX              16u
#define FM_INVALID_INDEX            0xFFFFFFFFu

/* inc/clusudef.h */
#define CLUSTER_GROUP_DEFAULT_FAILOVER_THRESHOLD          10u
#define CLUSTER_GROUP_DEFAULT_FAILOVER_PERIOD             6u
#define CLUSTER_RESOURCE_DEFAULT_RESTART_ACTION           2u
#define CLUSTER_RESOURCE_DEFAULT_RESTART_THRESHOLD        3u
#define CLUSTER_RESOURCE_DEFAULT_RESTART_PERIOD           (900u * 1000u)
#define CLUSTER_RESOURCE_DEFAULT_RETRY_PERIOD_ON_FAILURE  0xFFFFFFFFu

/* service/fm/fmp.h */
#define FM_RPC_TIMEOUT                  45000u
#define FM_MONITOR_SHUTDOWN_TIMEOUT     (15u * 60u * 1000u)
#define FM_TIMER_RESLIST_ONLINE_RETRY   (60u * 1000u)
#define PENDING_TIMEOUT                 (4u * 1000u)

#define FMP_GROUP_SIGNATURE             0x72476D46u /* 'rGmF' */
#define FMP_RESOURCE_SIGNATURE          0x73526D46u /* 'sRmF' */
#define FMP_RESOURCE_TYPE_SIGNATURE     0x74526D46u /* 'tRmF' */
#define FMP_RESMON_SIGNATURE            0x6D526D46u /* 'mRmF' */

/* FM event codes (service/fm/fmp.h) */
#define FM_EVENT_NONE                       0u
#define FM_EVENT_NODE_DOWN                  1u
#define FM_EVENT_SHUTDOWN                   2u
#define FM_EVENT_RESOURCE_ADDED             3u
#define FM_EVENT_RESOURCE_DELETED           4u
#define FM_EVENT_GROUP_FAILED               5u
#define FM_EVENT_NODE_ADDED                 6u
#define FM_EVENT_RES_RESOURCE_TRANSITION    128u
#define FM_EVENT_RES_RESOURCE_FAILED        129u
#define FM_EVENT_RES_RETRY_TIMER            131u

/* service/inc/gum.h: FM_GUM_MESSAGE_TYPES index */
#define FmUpdatePossibleNodeForResType      12u

/* service/fm/fmp.h: sizeof(FMP_VOTE_POSSIBLE_NODE_FOR_RESTYPE) = 3 * DWORD */
#define FM_VOTE_POSSIBLE_NODE_SIZE          12u

/* service/fm/fmp.h: FAILBACK_TYPE */
#define FailbackNot         0u
#define FailbackOkay        1u
#define FailbackMaximum     2u

/* service/fm/fmp.h: RESTART_ACTION */
#define RestartNot          0u
#define RestartLocal        1u
#define RestartGroup        2u
#define RestartMaximum      3u

/* service/inc/fm.h: FM_GROUP_STRUCT_* flags */
#define FM_GROUP_STRUCT_CREATED                     0x00000001u
#define FM_GROUP_STRUCT_INITIALIZED                 0x00000002u
#define FM_GROUP_STRUCT_MARKED_FOR_DELETE           0x00000004u
#define FM_GROUP_STRUCT_MARKED_FOR_MOVE_ON_FAIL     0x00000008u
#define FM_GROUP_STRUCT_MARKED_FOR_REGULAR_MOVE     0x00000010u
#define FM_GROUP_STRUCT_MARKED_FOR_PENDING_ACTION   0x00000020u

/* service/inc/fm.h: FM_RESOURCE.Flags */
#define RESOURCE_SEPARATE_MONITOR   1u
#define RESOURCE_CREATED            2u
#define RESOURCE_WAITING            4u

/* public/sdk/inc/clusapi.h: CLUSTER_NODE_STATE */
#define ClusterNodeStateUnknown     0xFFFFFFFFu
#define ClusterNodeUp               0u
#define ClusterNodeDown             1u
#define ClusterNodePaused           2u
#define ClusterNodeJoining          3u

/* public/sdk/inc/clusapi.h: CLUSTER_GROUP_STATE */
#define ClusterGroupStateUnknown    0xFFFFFFFFu
#define ClusterGroupOnline          0u
#define ClusterGroupOffline         1u
#define ClusterGroupFailed          2u
#define ClusterGroupPartialOnline   3u
#define ClusterGroupPending         4u

/* public/sdk/inc/clusapi.h: CLUSTER_RESOURCE_STATE */
#define ClusterResourceStateUnknown     0xFFFFFFFFu
#define ClusterResourceInitializing     0u
#define ClusterResourceOnline           1u
#define ClusterResourceOffline          2u
#define ClusterResourceFailed           3u
#define ClusterResourcePending          128u
#define ClusterResourceOnlinePending    129u
#define ClusterResourceOfflinePending   130u

/* public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                       0u
#define ERROR_FILE_NOT_FOUND                2u
#define ERROR_NOT_READY                     21u
#define ERROR_INVALID_PARAMETER             87u
#define ERROR_CIRCULAR_DEPENDENCY           1059u
#define ERROR_REQUEST_ABORTED               1235u
#define ERROR_DEPENDENT_RESOURCE_EXISTS     5001u
#define ERROR_DEPENDENCY_NOT_FOUND          5002u
#define ERROR_DEPENDENCY_ALREADY_EXISTS     5003u
#define ERROR_RESOURCE_NOT_FOUND            5007u
#define ERROR_OBJECT_ALREADY_EXISTS         5010u
#define ERROR_GROUP_NOT_AVAILABLE           5012u
#define ERROR_GROUP_NOT_FOUND               5013u
#define ERROR_INVALID_STATE                 5023u
#define ERROR_QUORUM_RESOURCE_ONLINE_FAILED 5027u
#define ERROR_DEPENDENCY_NOT_ALLOWED        5069u
#define ERROR_NODE_CANT_HOST_RESOURCE       5071u
#define ERROR_CLUSTER_NODE_NOT_READY        5072u
#define ERROR_CLUSTER_NODE_SHUTTING_DOWN    5073u

#define MS_PER_HOUR (3600u * 1000u)

typedef struct {
    uint32_t signature;
    uint8_t used;
    uint8_t failback_type;
    uint8_t failback_window_start;
    uint8_t failback_window_end;
    uint8_t failover_period_hours;
    uint8_t preferred_count;
    uint8_t pad0;
    uint8_t pad1;
    uint32_t struct_state;
    uint32_t state;
    uint32_t persistent_state;
    uint32_t owner_node_id;
    uint32_t intended_owner_id;
    uint32_t failover_threshold;
    uint32_t failure_time_ms;
    uint32_t num_failures;
    uint32_t state_sequence;
    uint32_t anti_affinity_class;
    uint8_t preferred_order[CLUSTER_DEFAULT_MAX_NODES];
} FM_GROUP_ENTRY;

typedef struct {
    uint32_t signature;
    uint8_t used;
    uint8_t quorum_resource;
    uint8_t timer_armed;
    uint8_t blocking_quorum;
    uint32_t group_idx;
    uint32_t restype_idx;
    uint32_t state;
    uint32_t persistent_state;
    uint32_t flags;
    uint32_t restart_action;
    uint32_t restart_threshold;
    uint32_t restart_period_ms;
    uint32_t retry_period_on_failure_ms;
    uint32_t failure_time_ms;
    uint32_t num_failures;
    uint32_t possible_owners_mask;
    uint32_t state_sequence;
} FM_RESOURCE_ENTRY;

typedef struct {
    uint8_t used;
    uint8_t pad0;
    uint8_t pad1;
    uint8_t pad2;
    uint32_t dependent_idx;
    uint32_t provider_idx;
} FM_DEP_ENTRY;

typedef struct {
    uint32_t signature;
    uint8_t used;
    uint8_t pad0;
    uint8_t pad1;
    uint8_t pad2;
    uint32_t dll_node_mask;
    uint32_t flags;
} FM_RESTYPE_ENTRY;

/* Static state (no heap, zeroed via explicit byte loop). */
static uint32_t g_fm_online;
static uint32_t g_fm_groups_inited;
static uint32_t g_fm_shutdown;
static uint32_t g_fm_local_node_id;
static uint32_t g_fm_quorum_res_idx;

static uint32_t g_fm_last_event;
static uint32_t g_fm_last_halt_status;
static uint32_t g_fm_last_restart_count;
static uint32_t g_fm_group_fail_events;
static uint32_t g_fm_delayed_timer_count;
static uint32_t g_fm_order_count;

static uint32_t g_fm_node_state[CLUSTER_NODE_ARRAY_LEN];
static FM_GROUP_ENTRY g_fm_groups[FM_GROUP_MAX];
static FM_RESOURCE_ENTRY g_fm_resources[FM_RESOURCE_MAX];
static FM_DEP_ENTRY g_fm_deps[FM_DEP_MAX];
static FM_RESTYPE_ENTRY g_fm_restypes[FM_RESTYPE_MAX];

static uint32_t g_fm_order_buf[FM_RESOURCE_MAX];
static uint32_t g_fm_vote_buf[3];
static uint8_t g_fm_visit_color[FM_RESOURCE_MAX];
static uint32_t g_fm_dfs_stack[FM_RESOURCE_MAX];

static void fm_zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static uint32_t fm_valid_node_id(uint32_t node_id) {
    return (node_id >= CLUSTER_MIN_NODE_ID && node_id <= CLUSTER_DEFAULT_MAX_NODES) ? 1u : 0u;
}

static uint32_t fm_node_bit(uint32_t node_id) {
    return 1u << (node_id - CLUSTER_MIN_NODE_ID);
}

static uint32_t fm_group_valid(uint32_t group_idx) {
    if (group_idx >= FM_GROUP_MAX) {
        return 0u;
    }
    if (!g_fm_groups[group_idx].used) {
        return 0u;
    }
    if ((g_fm_groups[group_idx].struct_state & FM_GROUP_STRUCT_MARKED_FOR_DELETE) != 0u) {
        return 0u;
    }
    return 1u;
}

static uint32_t fm_res_valid(uint32_t res_idx) {
    if (res_idx >= FM_RESOURCE_MAX) {
        return 0u;
    }
    return g_fm_resources[res_idx].used ? 1u : 0u;
}

static uint32_t fm_node_can_host_group(uint32_t group_idx, uint32_t node_id) {
    uint32_t i;
    uint32_t bit;
    if (!fm_valid_node_id(node_id)) {
        return 0u;
    }
    if (g_fm_node_state[node_id] != ClusterNodeUp) {
        return 0u;
    }
    bit = fm_node_bit(node_id);
    for (i = 0u; i < FM_RESOURCE_MAX; i++) {
        if (g_fm_resources[i].used && g_fm_resources[i].group_idx == group_idx) {
            if ((g_fm_resources[i].possible_owners_mask & bit) == 0u) {
                return 0u;
            }
        }
    }
    return 1u;
}

static uint32_t fm_node_hosts_undesired_class(uint32_t group_idx, uint32_t node_id) {
    uint32_t cls = g_fm_groups[group_idx].anti_affinity_class;
    uint32_t i;
    if (cls == 0u) {
        return 0u;
    }
    for (i = 0u; i < FM_GROUP_MAX; i++) {
        if (i == group_idx || !fm_group_valid(i)) {
            continue;
        }
        if (g_fm_groups[i].owner_node_id == node_id &&
            g_fm_groups[i].anti_affinity_class == cls) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Check whether target is reachable from start along dependent -> provider edges.
 */
static uint32_t fm_dep_reachable(uint32_t start, uint32_t target) {
    uint32_t top = 0u;
    uint32_t i;
    uint32_t cur;
    fm_zero_bytes(g_fm_visit_color, sizeof(g_fm_visit_color));
    g_fm_dfs_stack[top++] = start;
    g_fm_visit_color[start] = 1u;
    while (top > 0u) {
        cur = g_fm_dfs_stack[--top];
        if (cur == target) {
            return 1u;
        }
        for (i = 0u; i < FM_DEP_MAX; i++) {
            if (g_fm_deps[i].used && g_fm_deps[i].dependent_idx == cur) {
                uint32_t prov = g_fm_deps[i].provider_idx;
                if (prov < FM_RESOURCE_MAX && g_fm_visit_color[prov] == 0u) {
                    g_fm_visit_color[prov] = 1u;
                    g_fm_dfs_stack[top++] = prov;
                }
            }
        }
    }
    return 0u;
}

static void fm_restart_resource_tree_iter(uint32_t root_res_idx) {
    uint32_t top = 0u;
    uint32_t i;
    uint32_t cur;
    fm_zero_bytes(g_fm_visit_color, sizeof(g_fm_visit_color));
    g_fm_dfs_stack[top++] = root_res_idx;
    g_fm_visit_color[root_res_idx] = 1u;
    while (top > 0u) {
        cur = g_fm_dfs_stack[--top];
        if (g_fm_resources[cur].state != ClusterResourceOnline &&
            g_fm_resources[cur].persistent_state == ClusterResourceOnline) {
            g_fm_resources[cur].state = ClusterResourceOnline;
            g_fm_resources[cur].flags &= ~RESOURCE_WAITING;
            g_fm_resources[cur].state_sequence++;
            g_fm_last_restart_count++;
        }
        for (i = 0u; i < FM_DEP_MAX; i++) {
            if (g_fm_deps[i].used && g_fm_deps[i].provider_idx == cur) {
                uint32_t dep = g_fm_deps[i].dependent_idx;
                if (dep < FM_RESOURCE_MAX && g_fm_visit_color[dep] == 0u) {
                    g_fm_visit_color[dep] = 1u;
                    g_fm_dfs_stack[top++] = dep;
                }
            }
        }
    }
}

/* ---------- Public WASM exports ---------- */

WASM_EXPORT uint32_t fm_init(uint32_t local_node_id) {
    uint32_t i;
    if (!fm_valid_node_id(local_node_id)) {
        return ERROR_INVALID_PARAMETER;
    }
    fm_zero_bytes(g_fm_node_state, sizeof(g_fm_node_state));
    fm_zero_bytes(g_fm_groups, sizeof(g_fm_groups));
    fm_zero_bytes(g_fm_resources, sizeof(g_fm_resources));
    fm_zero_bytes(g_fm_deps, sizeof(g_fm_deps));
    fm_zero_bytes(g_fm_restypes, sizeof(g_fm_restypes));
    fm_zero_bytes(g_fm_order_buf, sizeof(g_fm_order_buf));
    fm_zero_bytes(g_fm_vote_buf, sizeof(g_fm_vote_buf));

    for (i = 0u; i < CLUSTER_NODE_ARRAY_LEN; i++) {
        g_fm_node_state[i] = ClusterNodeStateUnknown;
    }
    g_fm_local_node_id = local_node_id;
    g_fm_node_state[local_node_id] = ClusterNodeUp;
    g_fm_quorum_res_idx = FM_INVALID_INDEX;
    g_fm_online = 1u;
    g_fm_groups_inited = 1u;
    g_fm_shutdown = 0u;
    g_fm_last_event = FM_EVENT_NONE;
    g_fm_last_halt_status = ERROR_SUCCESS;
    g_fm_last_restart_count = 0u;
    g_fm_group_fail_events = 0u;
    g_fm_delayed_timer_count = 0u;
    g_fm_order_count = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_set_online(uint32_t online_flag) {
    g_fm_online = online_flag ? 1u : 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_set_shutdown(uint32_t shutdown_flag) {
    g_fm_shutdown = shutdown_flag ? 1u : 0u;
    if (g_fm_shutdown) {
        g_fm_last_event = FM_EVENT_SHUTDOWN;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_set_node_state(uint32_t node_id, uint32_t state) {
    if (!fm_valid_node_id(node_id)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_fm_node_state[node_id] = state;
    if (state == ClusterNodeDown) {
        g_fm_last_event = FM_EVENT_NODE_DOWN;
    } else if (state == ClusterNodeUp) {
        g_fm_last_event = FM_EVENT_NODE_ADDED;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_get_node_state(uint32_t node_id) {
    if (!fm_valid_node_id(node_id)) {
        return ClusterNodeStateUnknown;
    }
    return g_fm_node_state[node_id];
}

WASM_EXPORT uint32_t fm_get_constant(uint32_t id) {
    switch (id) {
        case 0u: return FM_RPC_TIMEOUT;
        case 1u: return PENDING_TIMEOUT;
        case 2u: return FM_TIMER_RESLIST_ONLINE_RETRY;
        case 3u: return FM_MONITOR_SHUTDOWN_TIMEOUT;
        case 4u: return CLUSTER_GROUP_DEFAULT_FAILOVER_THRESHOLD;
        case 5u: return CLUSTER_GROUP_DEFAULT_FAILOVER_PERIOD;
        case 6u: return CLUSTER_RESOURCE_DEFAULT_RESTART_ACTION;
        case 7u: return CLUSTER_RESOURCE_DEFAULT_RESTART_THRESHOLD;
        case 8u: return CLUSTER_RESOURCE_DEFAULT_RESTART_PERIOD;
        case 9u: return CLUSTER_RESOURCE_DEFAULT_RETRY_PERIOD_ON_FAILURE;
        case 10u: return FMP_GROUP_SIGNATURE;
        case 11u: return FMP_RESOURCE_SIGNATURE;
        case 12u: return FMP_RESOURCE_TYPE_SIGNATURE;
        case 13u: return FMP_RESMON_SIGNATURE;
        case 14u: return FmUpdatePossibleNodeForResType;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t fm_get_last_halt_status(void) {
    return g_fm_last_halt_status;
}

WASM_EXPORT uint32_t fm_get_last_event(void) {
    return g_fm_last_event;
}

WASM_EXPORT uint32_t fm_get_last_restart_count(void) {
    return g_fm_last_restart_count;
}

WASM_EXPORT uint32_t fm_get_group_fail_events(void) {
    return g_fm_group_fail_events;
}

WASM_EXPORT uint32_t fm_get_delayed_timer_count(void) {
    return g_fm_delayed_timer_count;
}

/* ---------- fmvote.c: FmpGumVoteHandler / FmpVotePossibleNodeForResType ---------- */

WASM_EXPORT uint32_t fm_restype_register(uint32_t restype_idx, uint32_t dll_node_mask) {
    if (restype_idx >= FM_RESTYPE_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    g_fm_restypes[restype_idx].signature = FMP_RESOURCE_TYPE_SIGNATURE;
    g_fm_restypes[restype_idx].used = 1u;
    g_fm_restypes[restype_idx].dll_node_mask = dll_node_mask;
    g_fm_restypes[restype_idx].flags = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_gum_vote_handler(uint32_t context, uint32_t restype_idx, uint32_t vote_len) {
    uint32_t node_bit;
    if (!g_fm_groups_inited || g_fm_shutdown) {
        return ERROR_NOT_READY;
    }
    if (context != FmUpdatePossibleNodeForResType) {
        return ERROR_REQUEST_ABORTED;
    }
    if (vote_len != FM_VOTE_POSSIBLE_NODE_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (restype_idx >= FM_RESTYPE_MAX || !g_fm_restypes[restype_idx].used) {
        return ERROR_INVALID_PARAMETER;
    }
    node_bit = fm_node_bit(g_fm_local_node_id);
    g_fm_vote_buf[0] = FM_VOTE_POSSIBLE_NODE_SIZE;
    g_fm_vote_buf[1] = g_fm_local_node_id;
    g_fm_vote_buf[2] = ((g_fm_restypes[restype_idx].dll_node_mask & node_bit) != 0u) ? 1u : 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_get_vote_word(uint32_t word_idx) {
    if (word_idx >= 3u) {
        return 0u;
    }
    return g_fm_vote_buf[word_idx];
}

/* ---------- group.c: Group table, state, owner selection, move ---------- */

WASM_EXPORT uint32_t fm_group_create(
    uint32_t group_idx,
    uint32_t owner_node_id,
    uint32_t failover_threshold,
    uint32_t failover_period_hours
) {
    FM_GROUP_ENTRY *grp;
    if (group_idx >= FM_GROUP_MAX || !fm_valid_node_id(owner_node_id)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_fm_groups[group_idx].used) {
        return ERROR_OBJECT_ALREADY_EXISTS;
    }
    grp = &g_fm_groups[group_idx];
    fm_zero_bytes(grp, sizeof(FM_GROUP_ENTRY));
    grp->signature = FMP_GROUP_SIGNATURE;
    grp->used = 1u;
    grp->struct_state = FM_GROUP_STRUCT_CREATED | FM_GROUP_STRUCT_INITIALIZED;
    grp->state = ClusterGroupOffline;
    grp->persistent_state = ClusterGroupOffline;
    grp->owner_node_id = owner_node_id;
    grp->intended_owner_id = FM_INVALID_INDEX;
    grp->failback_type = (uint8_t)FailbackNot;
    grp->failback_window_start = 0u;
    grp->failback_window_end = 0u;
    grp->failover_threshold = failover_threshold;
    grp->failover_period_hours = (uint8_t)(failover_period_hours & 0xFFu);
    grp->state_sequence = 1u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_group_delete(uint32_t group_idx) {
    uint32_t i;
    if (!fm_group_valid(group_idx)) {
        return ERROR_GROUP_NOT_FOUND;
    }
    for (i = 0u; i < FM_RESOURCE_MAX; i++) {
        if (g_fm_resources[i].used && g_fm_resources[i].group_idx == group_idx) {
            return ERROR_INVALID_STATE;
        }
    }
    g_fm_groups[group_idx].struct_state |= FM_GROUP_STRUCT_MARKED_FOR_DELETE;
    g_fm_groups[group_idx].used = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_group_clear_preferred_owners(uint32_t group_idx) {
    if (!fm_group_valid(group_idx)) {
        return ERROR_GROUP_NOT_FOUND;
    }
    g_fm_groups[group_idx].preferred_count = 0u;
    fm_zero_bytes(g_fm_groups[group_idx].preferred_order, CLUSTER_DEFAULT_MAX_NODES);
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_group_add_preferred_owner(uint32_t group_idx, uint32_t node_id) {
    FM_GROUP_ENTRY *grp;
    uint32_t i;
    if (!fm_group_valid(group_idx)) {
        return ERROR_GROUP_NOT_FOUND;
    }
    if (!fm_valid_node_id(node_id)) {
        return ERROR_INVALID_PARAMETER;
    }
    grp = &g_fm_groups[group_idx];
    for (i = 0u; i < grp->preferred_count; i++) {
        if (grp->preferred_order[i] == (uint8_t)node_id) {
            return ERROR_SUCCESS;
        }
    }
    if (grp->preferred_count >= CLUSTER_DEFAULT_MAX_NODES) {
        return ERROR_INVALID_PARAMETER;
    }
    grp->preferred_order[grp->preferred_count++] = (uint8_t)node_id;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_group_set_anti_affinity(uint32_t group_idx, uint32_t class_id) {
    if (!fm_group_valid(group_idx)) {
        return ERROR_GROUP_NOT_FOUND;
    }
    g_fm_groups[group_idx].anti_affinity_class = class_id;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_group_set_failback(
    uint32_t group_idx,
    uint32_t failback_type,
    uint32_t window_start,
    uint32_t window_end
) {
    if (!fm_group_valid(group_idx)) {
        return ERROR_GROUP_NOT_FOUND;
    }
    if (failback_type >= FailbackMaximum || window_start > 24u || window_end > 24u) {
        return ERROR_INVALID_PARAMETER;
    }
    g_fm_groups[group_idx].failback_type = (uint8_t)failback_type;
    g_fm_groups[group_idx].failback_window_start = (uint8_t)window_start;
    g_fm_groups[group_idx].failback_window_end = (uint8_t)window_end;
    return ERROR_SUCCESS;
}

/*
 * Real port of FmpGetGroupState (service/fm/group.c:1040-1200).
 * Precedence when is_normalized == 0:
 *   Failed > Pending > PartialOnline > Online/Offline.
 */
WASM_EXPORT uint32_t fm_group_get_state(uint32_t group_idx, uint32_t is_normalized) {
    uint32_t i;
    uint32_t found = 0u;
    uint32_t first_state = ClusterResourceOffline;
    uint32_t is_pending = 0u;
    uint32_t is_partial = 0u;
    uint32_t state;

    if (!fm_group_valid(group_idx)) {
        return ClusterGroupStateUnknown;
    }
    for (i = 0u; i < FM_RESOURCE_MAX; i++) {
        uint32_t rstate;
        if (!g_fm_resources[i].used || g_fm_resources[i].group_idx != group_idx) {
            continue;
        }
        rstate = g_fm_resources[i].state;
        if (!found) {
            first_state = rstate;
            found = 1u;
        }
        if (!is_normalized) {
            if (rstate == ClusterResourceFailed) {
                return ClusterGroupFailed;
            }
            if (rstate == ClusterResourceOnlinePending ||
                rstate == ClusterResourceOfflinePending) {
                is_pending = 1u;
            } else {
                uint32_t norm_r = (rstate == ClusterResourceInitializing)
                                      ? ClusterResourceOffline
                                      : rstate;
                uint32_t norm_f = (first_state == ClusterResourceInitializing)
                                      ? ClusterResourceOffline
                                      : first_state;
                if (norm_r != norm_f) {
                    is_partial = 1u;
                }
            }
        }
    }
    if (!found) {
        return ClusterGroupOffline;
    }
    if (!is_normalized) {
        if (is_pending) {
            return ClusterGroupPending;
        }
        if (is_partial) {
            return ClusterGroupPartialOnline;
        }
        if (first_state == ClusterResourceOnline) {
            return ClusterGroupOnline;
        }
        return ClusterGroupOffline;
    }

    if (first_state == ClusterResourceOnline ||
        first_state == ClusterResourceOnlinePending) {
        state = ClusterGroupOnline;
        first_state = ClusterResourceOnline;
    } else {
        state = ClusterGroupOffline;
        first_state = ClusterResourceOffline;
    }
    for (i = 0u; i < FM_RESOURCE_MAX; i++) {
        uint32_t rstate;
        if (!g_fm_resources[i].used || g_fm_resources[i].group_idx != group_idx) {
            continue;
        }
        rstate = g_fm_resources[i].state;
        if (rstate == ClusterResourceOnline || rstate == ClusterResourceOnlinePending) {
            rstate = ClusterResourceOnline;
        } else {
            rstate = ClusterResourceOffline;
        }
        if (rstate != first_state) {
            return ClusterGroupPartialOnline;
        }
    }
    return state;
}

/*
 * Real port of FmpFindAnotherNode (service/fm/group.c:326-456).
 * 1. Anti-affinity class preference (skip nodes hosting same class).
 * 2. Preferred owners list (most-preferred non-local, or round-robin after current owner).
 * 3. Fallback scan of all ClusterNodeUp nodes that can host every resource in the group.
 * Returns 0 if no eligible node exists.
 */
WASM_EXPORT uint32_t fm_group_find_another_node(
    uint32_t group_idx,
    uint32_t choose_most_preferred
) {
    FM_GROUP_ENTRY *grp;
    uint32_t local_owner;
    uint32_t i;
    uint32_t first = 0u;
    uint32_t seen_owner = 0u;

    if (!fm_group_valid(group_idx)) {
        return 0u;
    }
    grp = &g_fm_groups[group_idx];
    local_owner = grp->owner_node_id;

    /* Pass 1: anti-affinity preference if anti_affinity_class is non-zero */
    if (grp->anti_affinity_class != 0u) {
        for (i = 0u; i < grp->preferred_count; i++) {
            uint32_t nid = grp->preferred_order[i];
            if (nid != local_owner &&
                fm_node_can_host_group(group_idx, nid) &&
                !fm_node_hosts_undesired_class(group_idx, nid)) {
                return nid;
            }
        }
        for (i = CLUSTER_MIN_NODE_ID; i <= CLUSTER_DEFAULT_MAX_NODES; i++) {
            if (i != local_owner &&
                fm_node_can_host_group(group_idx, i) &&
                !fm_node_hosts_undesired_class(group_idx, i)) {
                return i;
            }
        }
    }

    /* Pass 2: preferred owners list */
    if (choose_most_preferred) {
        for (i = 0u; i < grp->preferred_count; i++) {
            uint32_t nid = grp->preferred_order[i];
            if (nid != local_owner && fm_node_can_host_group(group_idx, nid)) {
                return nid;
            }
        }
    } else {
        for (i = 0u; i < grp->preferred_count; i++) {
            uint32_t nid = grp->preferred_order[i];
            if (nid == local_owner) {
                seen_owner = 1u;
            } else if (fm_node_can_host_group(group_idx, nid)) {
                if (seen_owner) {
                    return nid;
                }
                if (first == 0u) {
                    first = nid;
                }
            }
        }
        if (first != 0u) {
            return first;
        }
    }

    /* Pass 3: any other up node that can host the group when preferred list is empty */
    if (grp->preferred_count == 0u) {
        for (i = CLUSTER_MIN_NODE_ID; i <= CLUSTER_DEFAULT_MAX_NODES; i++) {
            if (i != local_owner && fm_node_can_host_group(group_idx, i)) {
                return i;
            }
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t fm_group_can_move(uint32_t group_idx) {
    return (fm_group_find_another_node(group_idx, 0u) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t fm_group_move(
    uint32_t group_idx,
    uint32_t dest_node_id,
    uint32_t choose_most_preferred
) {
    FM_GROUP_ENTRY *grp;
    uint32_t target;

    if (!g_fm_online) {
        return g_fm_shutdown ? ERROR_CLUSTER_NODE_SHUTTING_DOWN : ERROR_CLUSTER_NODE_NOT_READY;
    }
    if (!fm_group_valid(group_idx)) {
        return ERROR_GROUP_NOT_FOUND;
    }
    grp = &g_fm_groups[group_idx];

    if (dest_node_id == 0u) {
        target = fm_group_find_another_node(group_idx, choose_most_preferred);
        if (target == 0u) {
            return ERROR_GROUP_NOT_AVAILABLE;
        }
    } else {
        if (!fm_valid_node_id(dest_node_id)) {
            return ERROR_INVALID_PARAMETER;
        }
        if (!fm_node_can_host_group(group_idx, dest_node_id)) {
            return ERROR_NODE_CANT_HOST_RESOURCE;
        }
        target = dest_node_id;
    }

    grp->struct_state |= FM_GROUP_STRUCT_MARKED_FOR_REGULAR_MOVE;
    grp->intended_owner_id = target;
    grp->owner_node_id = target;
    grp->state_sequence++;
    grp->struct_state &= ~(FM_GROUP_STRUCT_MARKED_FOR_REGULAR_MOVE |
                           FM_GROUP_STRUCT_MARKED_FOR_MOVE_ON_FAIL);
    return ERROR_SUCCESS;
}

/*
 * Real port of FmpHandleGroupFailure (service/fm/fmevent.c:178-310).
 */
WASM_EXPORT uint32_t fm_handle_group_failure(uint32_t group_idx, uint32_t tick_count) {
    FM_GROUP_ENTRY *grp;
    uint32_t failover_period_ms;
    uint32_t within_period;
    uint32_t target;

    if (!fm_group_valid(group_idx)) {
        return ERROR_GROUP_NOT_FOUND;
    }
    grp = &g_fm_groups[group_idx];
    g_fm_last_event = FM_EVENT_GROUP_FAILED;
    g_fm_group_fail_events++;

    failover_period_ms = ((uint32_t)grp->failover_period_hours) * MS_PER_HOUR;
    within_period = ((tick_count - grp->failure_time_ms) <= failover_period_ms) ? 1u : 0u;
    if (within_period) {
        grp->num_failures++;
    } else {
        grp->failure_time_ms = tick_count;
        grp->num_failures = 1u;
    }

    if (g_fm_quorum_res_idx != FM_INVALID_INDEX &&
        g_fm_resources[g_fm_quorum_res_idx].group_idx == group_idx &&
        g_fm_resources[g_fm_quorum_res_idx].state == ClusterResourceFailed) {
        g_fm_last_halt_status = ERROR_QUORUM_RESOURCE_ONLINE_FAILED;
        return ERROR_QUORUM_RESOURCE_ONLINE_FAILED;
    }

    if (fm_group_can_move(group_idx) && grp->num_failures <= grp->failover_threshold) {
        grp->struct_state |= FM_GROUP_STRUCT_MARKED_FOR_MOVE_ON_FAIL;
        target = fm_group_find_another_node(group_idx, 0u);
        if (target != 0u) {
            grp->intended_owner_id = target;
            grp->owner_node_id = target;
            grp->state_sequence++;
            grp->struct_state &= ~FM_GROUP_STRUCT_MARKED_FOR_MOVE_ON_FAIL;
            return ERROR_SUCCESS;
        }
    }

    return ERROR_GROUP_NOT_AVAILABLE;
}

WASM_EXPORT uint32_t fm_group_get_owner(uint32_t group_idx) {
    if (!fm_group_valid(group_idx)) {
        return 0u;
    }
    return g_fm_groups[group_idx].owner_node_id;
}

WASM_EXPORT uint32_t fm_group_get_failures(uint32_t group_idx) {
    if (!fm_group_valid(group_idx)) {
        return 0u;
    }
    return g_fm_groups[group_idx].num_failures;
}

WASM_EXPORT uint32_t fm_group_get_struct_state(uint32_t group_idx) {
    if (group_idx >= FM_GROUP_MAX) {
        return 0u;
    }
    return g_fm_groups[group_idx].struct_state;
}

WASM_EXPORT uint32_t fm_group_get_state_seq(uint32_t group_idx) {
    if (!fm_group_valid(group_idx)) {
        return 0u;
    }
    return g_fm_groups[group_idx].state_sequence;
}

/* ---------- resource.c: Resource table & properties ---------- */

WASM_EXPORT uint32_t fm_resource_create(
    uint32_t res_idx,
    uint32_t group_idx,
    uint32_t restype_idx,
    uint32_t flags,
    uint32_t is_quorum
) {
    FM_RESOURCE_ENTRY *res;
    if (res_idx >= FM_RESOURCE_MAX || !fm_group_valid(group_idx)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (restype_idx >= FM_RESTYPE_MAX) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_fm_resources[res_idx].used) {
        return ERROR_OBJECT_ALREADY_EXISTS;
    }
    res = &g_fm_resources[res_idx];
    fm_zero_bytes(res, sizeof(FM_RESOURCE_ENTRY));
    res->signature = FMP_RESOURCE_SIGNATURE;
    res->used = 1u;
    res->group_idx = group_idx;
    res->restype_idx = restype_idx;
    res->state = ClusterResourceOffline;
    res->persistent_state = ClusterResourceOffline;
    res->flags = flags | RESOURCE_CREATED;
    res->quorum_resource = is_quorum ? 1u : 0u;
    res->restart_action = CLUSTER_RESOURCE_DEFAULT_RESTART_ACTION;
    res->restart_threshold = CLUSTER_RESOURCE_DEFAULT_RESTART_THRESHOLD;
    res->restart_period_ms = CLUSTER_RESOURCE_DEFAULT_RESTART_PERIOD;
    res->retry_period_on_failure_ms = CLUSTER_RESOURCE_DEFAULT_RETRY_PERIOD_ON_FAILURE;
    res->possible_owners_mask = 0xFFFFu;
    res->state_sequence = 1u;
    if (is_quorum) {
        g_fm_quorum_res_idx = res_idx;
    }
    g_fm_last_event = FM_EVENT_RESOURCE_ADDED;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_resource_delete(uint32_t res_idx) {
    uint32_t i;
    if (!fm_res_valid(res_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    for (i = 0u; i < FM_DEP_MAX; i++) {
        if (g_fm_deps[i].used && g_fm_deps[i].provider_idx == res_idx) {
            return ERROR_DEPENDENT_RESOURCE_EXISTS;
        }
    }
    for (i = 0u; i < FM_DEP_MAX; i++) {
        if (g_fm_deps[i].used && g_fm_deps[i].dependent_idx == res_idx) {
            g_fm_deps[i].used = 0u;
        }
    }
    if (g_fm_quorum_res_idx == res_idx) {
        g_fm_quorum_res_idx = FM_INVALID_INDEX;
    }
    g_fm_resources[res_idx].used = 0u;
    g_fm_last_event = FM_EVENT_RESOURCE_DELETED;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_resource_set_restart_policy(
    uint32_t res_idx,
    uint32_t restart_action,
    uint32_t threshold,
    uint32_t period_ms,
    uint32_t retry_period_ms
) {
    FM_RESOURCE_ENTRY *res;
    if (!fm_res_valid(res_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (restart_action >= RestartMaximum) {
        return ERROR_INVALID_PARAMETER;
    }
    res = &g_fm_resources[res_idx];
    res->restart_action = restart_action;
    res->restart_threshold = threshold;
    res->restart_period_ms = period_ms;
    res->retry_period_on_failure_ms = retry_period_ms;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_resource_set_possible_owners(uint32_t res_idx, uint32_t mask) {
    if (!fm_res_valid(res_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_fm_resources[res_idx].possible_owners_mask = mask & 0xFFFFu;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_resource_set_state(uint32_t res_idx, uint32_t new_state) {
    FM_RESOURCE_ENTRY *res;
    if (!fm_res_valid(res_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res = &g_fm_resources[res_idx];
    if (res->state == ClusterResourceOnlinePending &&
        new_state != ClusterResourceOnlinePending) {
        res->flags &= ~RESOURCE_WAITING;
    }
    res->state = new_state;
    res->state_sequence++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_resource_set_persistent_state(uint32_t res_idx, uint32_t state) {
    if (!fm_res_valid(res_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_fm_resources[res_idx].persistent_state = state;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_resource_set_flags(uint32_t res_idx, uint32_t flags) {
    if (!fm_res_valid(res_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_fm_resources[res_idx].flags = flags;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_resource_get_state(uint32_t res_idx) {
    if (!fm_res_valid(res_idx)) {
        return ClusterResourceStateUnknown;
    }
    return g_fm_resources[res_idx].state;
}

WASM_EXPORT uint32_t fm_resource_get_flags(uint32_t res_idx) {
    if (!fm_res_valid(res_idx)) {
        return 0u;
    }
    return g_fm_resources[res_idx].flags;
}

WASM_EXPORT uint32_t fm_resource_get_failures(uint32_t res_idx) {
    if (!fm_res_valid(res_idx)) {
        return 0u;
    }
    return g_fm_resources[res_idx].num_failures;
}

WASM_EXPORT uint32_t fm_resource_get_timer_armed(uint32_t res_idx) {
    if (!fm_res_valid(res_idx)) {
        return 0u;
    }
    return (uint32_t)g_fm_resources[res_idx].timer_armed;
}

WASM_EXPORT uint32_t fm_resource_get_state_seq(uint32_t res_idx) {
    if (!fm_res_valid(res_idx)) {
        return 0u;
    }
    return g_fm_resources[res_idx].state_sequence;
}

/* ---------- tree.c: Dependency tree cycle & ordering checks ---------- */

WASM_EXPORT uint32_t fm_dep_add(uint32_t dependent_idx, uint32_t provider_idx) {
    uint32_t i;
    uint32_t free_slot = FM_INVALID_INDEX;

    if (!fm_res_valid(dependent_idx) || !fm_res_valid(provider_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (dependent_idx == provider_idx) {
        return ERROR_CIRCULAR_DEPENDENCY;
    }
    if (g_fm_resources[dependent_idx].group_idx != g_fm_resources[provider_idx].group_idx) {
        return ERROR_DEPENDENCY_NOT_ALLOWED;
    }
    for (i = 0u; i < FM_DEP_MAX; i++) {
        if (g_fm_deps[i].used) {
            if (g_fm_deps[i].dependent_idx == dependent_idx &&
                g_fm_deps[i].provider_idx == provider_idx) {
                return ERROR_DEPENDENCY_ALREADY_EXISTS;
            }
        } else if (free_slot == FM_INVALID_INDEX) {
            free_slot = i;
        }
    }
    if (free_slot == FM_INVALID_INDEX) {
        return ERROR_INVALID_PARAMETER;
    }
    /* Adding dependent -> provider creates a cycle iff dependent is reachable from provider. */
    if (fm_dep_reachable(provider_idx, dependent_idx)) {
        return ERROR_CIRCULAR_DEPENDENCY;
    }
    g_fm_deps[free_slot].used = 1u;
    g_fm_deps[free_slot].dependent_idx = dependent_idx;
    g_fm_deps[free_slot].provider_idx = provider_idx;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t fm_dep_remove(uint32_t dependent_idx, uint32_t provider_idx) {
    uint32_t i;
    for (i = 0u; i < FM_DEP_MAX; i++) {
        if (g_fm_deps[i].used &&
            g_fm_deps[i].dependent_idx == dependent_idx &&
            g_fm_deps[i].provider_idx == provider_idx) {
            g_fm_deps[i].used = 0u;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_DEPENDENCY_NOT_FOUND;
}

WASM_EXPORT uint32_t fm_dep_has_cycle(uint32_t res_idx) {
    uint32_t i;
    if (!fm_res_valid(res_idx)) {
        return 0u;
    }
    for (i = 0u; i < FM_DEP_MAX; i++) {
        if (g_fm_deps[i].used && g_fm_deps[i].dependent_idx == res_idx) {
            if (fm_dep_reachable(g_fm_deps[i].provider_idx, res_idx)) {
                return 1u;
            }
        }
    }
    return 0u;
}

/*
 * Topological online order for a group (providers before dependents),
 * matching FmpAddResourceToDependencyTree in service/fm/tree.c.
 */
WASM_EXPORT uint32_t fm_tree_build_online_order(uint32_t group_idx) {
    uint32_t placed[FM_RESOURCE_MAX];
    uint32_t count = 0u;
    uint32_t total = 0u;
    uint32_t pass;
    uint32_t r;
    uint32_t d;

    g_fm_order_count = 0u;
    if (!fm_group_valid(group_idx)) {
        return 0u;
    }
    fm_zero_bytes(placed, sizeof(placed));
    for (r = 0u; r < FM_RESOURCE_MAX; r++) {
        if (g_fm_resources[r].used && g_fm_resources[r].group_idx == group_idx) {
            total++;
        }
    }
    for (pass = 0u; pass < total; pass++) {
        uint32_t progress = 0u;
        for (r = 0u; r < FM_RESOURCE_MAX; r++) {
            uint32_t ready = 1u;
            if (!g_fm_resources[r].used || g_fm_resources[r].group_idx != group_idx) {
                continue;
            }
            if (placed[r]) {
                continue;
            }
            for (d = 0u; d < FM_DEP_MAX; d++) {
                if (g_fm_deps[d].used && g_fm_deps[d].dependent_idx == r) {
                    uint32_t prov = g_fm_deps[d].provider_idx;
                    if (prov < FM_RESOURCE_MAX && !placed[prov]) {
                        ready = 0u;
                        break;
                    }
                }
            }
            if (ready) {
                placed[r] = 1u;
                g_fm_order_buf[count++] = r;
                progress = 1u;
            }
        }
        if (!progress) {
            break;
        }
    }
    g_fm_order_count = count;
    return count;
}

/*
 * Offline order for a group (dependents before providers, quorum resource last),
 * matching FmpOfflineWaitingTree in service/fm/tree.c:365-430.
 */
WASM_EXPORT uint32_t fm_tree_build_offline_order(uint32_t group_idx) {
    uint32_t count = fm_tree_build_online_order(group_idx);
    uint32_t rev[FM_RESOURCE_MAX];
    uint32_t out = 0u;
    uint32_t i;
    uint32_t has_quorum = 0u;
    uint32_t quorum_idx = 0u;

    for (i = 0u; i < count; i++) {
        uint32_t r = g_fm_order_buf[count - 1u - i];
        if (g_fm_resources[r].quorum_resource) {
            has_quorum = 1u;
            quorum_idx = r;
        } else {
            rev[out++] = r;
        }
    }
    if (has_quorum) {
        rev[out++] = quorum_idx;
    }
    for (i = 0u; i < out; i++) {
        g_fm_order_buf[i] = rev[i];
    }
    g_fm_order_count = out;
    return out;
}

WASM_EXPORT uint32_t fm_tree_get_order_entry(uint32_t index) {
    if (index >= g_fm_order_count) {
        return FM_INVALID_INDEX;
    }
    return g_fm_order_buf[index];
}

/* ---------- resfail.c: Failure restart/backoff & transition state machine ---------- */

/*
 * Real port of FmpHandleResourceFailure (service/fm/resfail.c:39-192).
 */
WASM_EXPORT uint32_t fm_handle_resource_failure(uint32_t res_idx, uint32_t tick_count) {
    FM_RESOURCE_ENTRY *res;
    uint32_t restart_group = 1u;
    uint32_t within_period;

    if (!fm_res_valid(res_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res = &g_fm_resources[res_idx];
    g_fm_last_event = FM_EVENT_RES_RESOURCE_FAILED;
    res->state = ClusterResourceFailed;
    res->state_sequence++;

    if (g_fm_shutdown) {
        return ERROR_SUCCESS;
    }

    res->num_failures++;
    switch (res->restart_action) {
        case RestartNot:
            if (res->quorum_resource) {
                g_fm_last_halt_status = ERROR_QUORUM_RESOURCE_ONLINE_FAILED;
                return ERROR_QUORUM_RESOURCE_ONLINE_FAILED;
            }
            return ERROR_SUCCESS;

        case RestartLocal:
            restart_group = 0u;
            /* fall through */
        case RestartGroup:
            within_period = ((tick_count - res->failure_time_ms) <= res->restart_period_ms)
                                ? 1u
                                : 0u;
            if (!within_period) {
                res->failure_time_ms = tick_count;
                res->num_failures = 1u;
            }
            if (res->num_failures <= res->restart_threshold) {
                fm_restart_resource_tree_iter(res_idx);
                return ERROR_SUCCESS;
            }
            if (restart_group) {
                return fm_handle_group_failure(res->group_idx, tick_count);
            }
            if (res->quorum_resource) {
                g_fm_last_halt_status = ERROR_QUORUM_RESOURCE_ONLINE_FAILED;
                return ERROR_QUORUM_RESOURCE_ONLINE_FAILED;
            }
            /* FmpDelayedStartRes (service/fm/resfail.c:665-720) */
            if (res->retry_period_on_failure_ms !=
                    CLUSTER_RESOURCE_DEFAULT_RETRY_PERIOD_ON_FAILURE &&
                !res->quorum_resource) {
                if (!res->timer_armed) {
                    res->timer_armed = 1u;
                    g_fm_delayed_timer_count++;
                }
            }
            return ERROR_SUCCESS;

        default:
            return ERROR_INVALID_PARAMETER;
    }
}

/*
 * Real port of FmpHandleResourceTransition (service/fm/resfail.c:197-530).
 */
WASM_EXPORT uint32_t fm_handle_resource_transition(
    uint32_t res_idx,
    uint32_t new_state,
    uint32_t tick_count
) {
    FM_RESOURCE_ENTRY *res;
    uint32_t old_state;

    if (!fm_res_valid(res_idx)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res = &g_fm_resources[res_idx];
    old_state = res->state;
    g_fm_last_event = FM_EVENT_RES_RESOURCE_TRANSITION;

    if (old_state == new_state) {
        return ERROR_SUCCESS;
    }
    if (res->quorum_resource) {
        res->blocking_quorum = 0u;
    }

    switch (old_state) {
        case ClusterResourceOnline:
            if (new_state == ClusterResourceFailed) {
                return fm_handle_resource_failure(res_idx, tick_count);
            }
            res->state = new_state;
            res->state_sequence++;
            break;

        case ClusterResourceOfflinePending:
        case ClusterResourceOffline:
            if (new_state == ClusterResourceFailed) {
                return fm_handle_resource_failure(res_idx, tick_count);
            }
            res->state = new_state;
            res->state_sequence++;
            break;

        case ClusterResourceOnlinePending:
            res->flags &= ~RESOURCE_WAITING;
            if (new_state == ClusterResourceFailed) {
                return fm_handle_resource_failure(res_idx, tick_count);
            }
            res->state = new_state;
            res->state_sequence++;
            break;

        default:
            res->state = new_state;
            res->state_sequence++;
            break;
    }
    return ERROR_SUCCESS;
}
