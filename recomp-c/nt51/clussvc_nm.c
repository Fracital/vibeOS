/*
 * Standalone C->WASM port of NT 5.1 Cluster Service Node Manager (NM).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/cluster/service/nm/nmp.h
 *   base/cluster/service/nm/node.c
 *   base/cluster/service/nm/network.c
 *   base/cluster/service/nm/interfac.c
 *   base/cluster/service/nm/member.c
 *   base/cluster/service/nm/nmver.c
 *   base/cluster/service/nm/nminit.c
 *   base/cluster/inc/clusdef.h
 *   public/sdk/inc/clusapi.h
 *   public/sdk/inc/winerror.h
 *
 * Freestanding design: static buffers only, no heap, no libc, no 64-bit
 * arithmetic, and no struct assignment (byte loops only to avoid memset/memcpy
 * emission under clang-19 wasm32).
 */

typedef unsigned char uint8_t;
typedef signed int int32_t;
typedef unsigned int uint32_t;

/* Constants from base/cluster/service/nm/nmp.h */
#define NM_JOIN_TIMEOUT     60000U
#define NM_MM_JOIN_TIMEOUT  3000U
#define NM_CLOCK_PERIOD     300U
#define NM_SEND_HB_RATE     4U
#define NM_RECV_HB_RATE     3U

#define NM_FLAG_OM_INSERTED      0x10000000U
#define NM_FLAG_DELETE_PENDING   0x80000000U

#define NM_NODE_SIG              0x65646F6EU /* 'edon' */
#define NM_NETWORK_SIG           0x0074656EU /* 'ten'  */
#define NM_INTERFACE_SIG         0x20206669U /* '  fi' */

/* Network flags from nmp.h */
#define NM_FLAG_NET_WORKER_RUNNING          0x00000001U
#define NM_FLAG_NET_REGISTERED              0x00000002U
#define NM_FLAG_NET_MULTICAST_ENABLED       0x00000004U
#define NM_FLAG_NET_MADCAP_WORKER_RUNNING   0x00000008U
#define NM_FLAG_NET_REPORT_LOCAL_IF_UP      0x00000100U
#define NM_FLAG_NET_REPORT_CONNECTIVITY     0x00000200U
#define NM_FLAG_NET_RECALC_STATE            0x00000400U
#define NM_FLAG_NET_ISOLATE_FAILURE         0x00000800U
#define NM_FLAG_NET_NEED_TO_REGISTER        0x00002000U
#define NM_FLAG_NET_REPORT_LOCAL_IF_FAILED  0x00004000U

#define NM_FLAG_IF_REGISTERED               0x00000002U

/* Constants from base/cluster/inc/clusdef.h */
#define ClusterMinNodeId         1U
#define ClusterDefaultMaxNodes   16U
#define ClusterAnyNodeId         0U
#define ClusterInvalidNodeId     0xFFFFFFFFU
#define ClusterAnyNetworkId      0U
#define ClusterInvalidNetworkId  0xFFFFFFFFU

/* Version helpers from public/sdk/inc/clusapi.h */
#define CLUSTER_VERSION_FLAG_MIXED_MODE     0x00000001U
#define CLUSTER_GET_MAJOR_VERSION(_ver)     ((_ver) >> 16)
#define CLUSTER_GET_MINOR_VERSION(_ver)     ((_ver) & 0xFFFFU)

/* Win32 error codes from public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                       0U
#define ERROR_INVALID_PARAMETER             87U
#define ERROR_NOT_FOUND                     1168U
#define ERROR_REVISION_MISMATCH             1306U
#define ERROR_INVALID_STATE                 5023U
#define ERROR_NODE_NOT_AVAILABLE            5036U
#define ERROR_CLUSTER_NODE_DOWN             5050U
#define ERROR_CLUSTER_NODE_NOT_MEMBER       5052U
#define ERROR_CLUSTER_NODE_UP               5056U
#define ERROR_CLUSTER_NODE_NOT_PAUSED       5058U
#define ERROR_CLUSTER_NODE_ALREADY_UP       5061U
#define ERROR_CLUSTER_NODE_ALREADY_DOWN     5062U
#define ERROR_CLUSTER_LAST_INTERNAL_NETWORK 5066U
#define ERROR_CLUSTER_NODE_PAUSED           5070U
#define ERROR_CLUSTER_JOIN_ABORTED          5074U
#define ERROR_CLUSTER_INCOMPATIBLE_VERSIONS 5075U

/* NM_STATE from nmp.h */
#define NmStateOffline          0U
#define NmStateOfflinePending   1U
#define NmStateOnlinePending    2U
#define NmStateOnline           3U

/* CLUSTER_NODE_STATE from clusapi.h */
#define ClusterNodeStateUnknown (-1)
#define ClusterNodeUp           0
#define ClusterNodeDown         1
#define ClusterNodePaused       2
#define ClusterNodeJoining      3

/* CLUSTER_NETWORK_STATE from clusapi.h */
#define ClusterNetworkStateUnknown  (-1)
#define ClusterNetworkUnavailable   0
#define ClusterNetworkDown          1
#define ClusterNetworkPartitioned   2
#define ClusterNetworkUp            3

/* CLUSTER_NETWORK_ROLE bitmask from clusapi.h */
#define ClusterNetworkRoleNone              0x00000000U
#define ClusterNetworkRoleInternalUse       0x00000001U
#define ClusterNetworkRoleClientAccess      0x00000002U
#define ClusterNetworkRoleInternalAndClient 0x00000003U

/* CLUSTER_NETINTERFACE_STATE from clusapi.h */
#define ClusterNetInterfaceStateUnknown (-1)
#define ClusterNetInterfaceUnavailable  0
#define ClusterNetInterfaceFailed       1
#define ClusterNetInterfaceUnreachable  2
#define ClusterNetInterfaceUp           3

/* NM_STATE_ENTRY is unsigned byte; Unknown (-1) is stored as 0xFF (network.c) */
#define NM_STATE_ENTRY_UNKNOWN          0xFFU

/* Static table capacities */
#define NM_MAX_NODES        ClusterDefaultMaxNodes  /* 16: node IDs 1..16 */
#define NM_MAX_NETWORKS     16U
#define NM_MAX_INTERFACES   32U
#define NM_MATRIX_DIM       NM_MAX_NODES            /* 16x16 per network */

/* NM_NODE_UP(node) macro from nmp.h */
#define NM_NODE_UP_STATE(_s) \
    (((_s) == ClusterNodeUp) || ((_s) == ClusterNodePaused))

/* Macros from nmp.h */
#define NmpIsNetworkForInternalUse(_role) \
    (((_role) & ClusterNetworkRoleInternalUse) != 0U)
#define NmpIsNetworkForClientAccess(_role) \
    (((_role) & ClusterNetworkRoleClientAccess) != 0U)

typedef struct NmNodeEntry {
    uint32_t signature;
    uint32_t in_use;
    uint32_t node_id;
    int32_t  state;
    int32_t  extended_state;
    uint32_t flags;
    uint32_t interface_count;
    uint32_t highest_version;
    uint32_t lowest_version;
    uint32_t product_suite;
} NmNodeEntry;

typedef struct NmNetworkEntry {
    uint32_t signature;
    uint32_t in_use;
    uint32_t short_id;
    int32_t  state;
    uint32_t flags;
    uint32_t role;
    uint32_t priority;
    uint32_t interface_count;
    uint32_t local_if_index;
} NmNetworkEntry;

typedef struct NmInterfaceEntry {
    uint32_t signature;
    uint32_t in_use;
    uint32_t if_id;
    uint32_t net_index;     /* index within its network's connectivity vector */
    uint32_t flags;
    int32_t  state;
    uint32_t node_id;
    uint32_t network_id;
    uint32_t binary_address;
} NmInterfaceEntry;

#define NM_EXPORT __attribute__((visibility("default")))

/* Static NM global state (mirrors node.c, network.c, interfac.c, member.c) */
static uint32_t g_nm_state = NmStateOffline;
static uint32_t g_local_node_id = ClusterInvalidNodeId;
static uint32_t g_leader_node_id = ClusterInvalidNodeId;
static uint32_t g_up_node_set = 0U;         /* BITSET: bit (node_id - 1) */
static uint32_t g_max_node_id = 0U;
static uint32_t g_node_count = 0U;
static uint32_t g_network_count = 0U;
static uint32_t g_internal_network_count = 0U;
static uint32_t g_client_network_count = 0U;
static uint32_t g_interface_count = 0U;

/* Join tracking state (member.c / node.c) */
static uint32_t g_joiner_node_id = ClusterInvalidNodeId;
static uint32_t g_sponsor_node_id = ClusterInvalidNodeId;
static uint32_t g_join_timer = 0U;
static uint32_t g_join_sequence = 0U;
static uint32_t g_joiner_up = 0U;
static uint32_t g_join_abort_pending = 0U;
static uint32_t g_joiner_out_of_synch = 0U;

/* Operational cluster version state (nmver.c) */
static uint32_t g_cluster_highest_version = 0U;
static uint32_t g_cluster_lowest_version = 0U;
static uint32_t g_no_version_check = 0U;
static uint32_t g_cs_upgrade = 0U;

/* Last query output slots (for scalar WASM callers without linear memory) */
static uint32_t g_last_calc_highest = 0U;
static uint32_t g_last_calc_lowest = 0U;
static uint32_t g_last_version_flags = 0U;
static uint32_t g_last_unreachable_node_id = ClusterInvalidNodeId;

/* Static object tables */
static NmNodeEntry      g_nodes[NM_MAX_NODES];
static NmNetworkEntry   g_networks[NM_MAX_NETWORKS];
static NmInterfaceEntry g_interfaces[NM_MAX_INTERFACES];

/* Sorted internal network list by ascending Priority (network.c NmpInsertInternalNetwork) */
static uint32_t g_internal_net_order[NM_MAX_NETWORKS];
static uint32_t g_internal_net_order_len = 0U;

/* Per-network connectivity matrix [net_slot][row][col], NM_STATE_ENTRY bytes */
static uint8_t g_conn_matrix[NM_MAX_NETWORKS][NM_MATRIX_DIM][NM_MATRIX_DIM];

static void nm_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void nm_fill_bytes(uint8_t *dst, uint32_t len, uint8_t val) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = val;
    }
}

static uint32_t nm_bitset_mask(uint32_t node_id) {
    if (node_id < ClusterMinNodeId || node_id > NM_MAX_NODES) {
        return 0U;
    }
    return 1U << (node_id - ClusterMinNodeId);
}

static int32_t nm_find_node_slot(uint32_t node_id) {
    uint32_t i;
    if (node_id < ClusterMinNodeId || node_id > NM_MAX_NODES) {
        return -1;
    }
    i = node_id - ClusterMinNodeId;
    if (g_nodes[i].in_use != 0U && g_nodes[i].node_id == node_id) {
        return (int32_t)i;
    }
    return -1;
}

static int32_t nm_find_network_slot(uint32_t short_id) {
    uint32_t i;
    for (i = 0U; i < NM_MAX_NETWORKS; i++) {
        if (g_networks[i].in_use != 0U && g_networks[i].short_id == short_id) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t nm_find_interface_slot(uint32_t if_id) {
    uint32_t i;
    for (i = 0U; i < NM_MAX_INTERFACES; i++) {
        if (g_interfaces[i].in_use != 0U && g_interfaces[i].if_id == if_id) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* Rebuild sorted internal network priority list (NmpInsertInternalNetwork) */
static void nm_rebuild_internal_net_order(void) {
    uint32_t i, j, pos;
    g_internal_net_order_len = 0U;
    g_internal_network_count = 0U;
    g_client_network_count = 0U;

    for (i = 0U; i < NM_MAX_NETWORKS; i++) {
        if (g_networks[i].in_use == 0U) {
            continue;
        }
        if (NmpIsNetworkForClientAccess(g_networks[i].role)) {
            g_client_network_count++;
        }
        if (NmpIsNetworkForInternalUse(g_networks[i].role)) {
            uint32_t prio = g_networks[i].priority;
            pos = g_internal_net_order_len;
            for (j = 0U; j < g_internal_net_order_len; j++) {
                uint32_t cur_slot = g_internal_net_order[j];
                if (prio < g_networks[cur_slot].priority) {
                    pos = j;
                    break;
                }
            }
            for (j = g_internal_net_order_len; j > pos; j--) {
                g_internal_net_order[j] = g_internal_net_order[j - 1U];
            }
            g_internal_net_order[pos] = i;
            g_internal_net_order_len++;
            g_internal_network_count++;
        }
    }
}

/* Elect new leader: active node with the smallest ID (member.c) */
static void nm_elect_leader(void) {
    uint32_t id;
    g_leader_node_id = ClusterInvalidNodeId;
    for (id = ClusterMinNodeId; id <= NM_MAX_NODES; id++) {
        uint32_t bit = nm_bitset_mask(id);
        if ((g_up_node_set & bit) != 0U) {
            g_leader_node_id = id;
            return;
        }
    }
}

/* Reset all NM static tables and global state */
NM_EXPORT void nm_reset(void) {
    uint32_t n, r;
    g_nm_state = NmStateOffline;
    g_local_node_id = ClusterInvalidNodeId;
    g_leader_node_id = ClusterInvalidNodeId;
    g_up_node_set = 0U;
    g_max_node_id = 0U;
    g_node_count = 0U;
    g_network_count = 0U;
    g_internal_network_count = 0U;
    g_client_network_count = 0U;
    g_interface_count = 0U;

    g_joiner_node_id = ClusterInvalidNodeId;
    g_sponsor_node_id = ClusterInvalidNodeId;
    g_join_timer = 0U;
    g_join_sequence = 0U;
    g_joiner_up = 0U;
    g_join_abort_pending = 0U;
    g_joiner_out_of_synch = 0U;

    g_cluster_highest_version = 0U;
    g_cluster_lowest_version = 0U;
    g_no_version_check = 0U;
    g_cs_upgrade = 0U;

    g_last_calc_highest = 0U;
    g_last_calc_lowest = 0U;
    g_last_version_flags = 0U;
    g_last_unreachable_node_id = ClusterInvalidNodeId;
    g_internal_net_order_len = 0U;

    nm_zero_bytes((uint8_t *)g_nodes, (uint32_t)sizeof(g_nodes));
    nm_zero_bytes((uint8_t *)g_networks, (uint32_t)sizeof(g_networks));
    nm_zero_bytes((uint8_t *)g_interfaces, (uint32_t)sizeof(g_interfaces));
    nm_zero_bytes((uint8_t *)g_internal_net_order, (uint32_t)sizeof(g_internal_net_order));

    for (n = 0U; n < NM_MAX_NETWORKS; n++) {
        for (r = 0U; r < NM_MATRIX_DIM; r++) {
            nm_fill_bytes(g_conn_matrix[n][r], NM_MATRIX_DIM, (uint8_t)NM_STATE_ENTRY_UNKNOWN);
        }
    }
}

NM_EXPORT uint32_t nm_set_state(uint32_t new_state) {
    if (new_state > NmStateOnline) {
        return ERROR_INVALID_PARAMETER;
    }
    g_nm_state = new_state;
    return ERROR_SUCCESS;
}

NM_EXPORT uint32_t nm_get_state(void) {
    return g_nm_state;
}

/* NmpLockedEnterApi from nmp.h (order of NM_STATE is significant) */
NM_EXPORT uint32_t nm_enter_api(uint32_t required_state) {
    return (g_nm_state >= required_state) ? 1U : 0U;
}

NM_EXPORT uint32_t nm_set_local_node(uint32_t node_id) {
    if (node_id < ClusterMinNodeId || node_id > NM_MAX_NODES) {
        return ERROR_INVALID_PARAMETER;
    }
    g_local_node_id = node_id;
    return ERROR_SUCCESS;
}

NM_EXPORT uint32_t nm_get_local_node(void) {
    return g_local_node_id;
}

NM_EXPORT uint32_t nm_get_leader_node(void) {
    return g_leader_node_id;
}

NM_EXPORT uint32_t nm_get_up_node_set(void) {
    return g_up_node_set;
}

NM_EXPORT uint32_t nm_get_node_count(void) {
    return g_node_count;
}

NM_EXPORT uint32_t nm_get_network_count(void) {
    return g_network_count;
}

NM_EXPORT uint32_t nm_get_internal_network_count(void) {
    return g_internal_network_count;
}

NM_EXPORT uint32_t nm_get_client_network_count(void) {
    return g_client_network_count;
}

NM_EXPORT uint32_t nm_get_interface_count(void) {
    return g_interface_count;
}

/* Add a node definition to the NM node table (node.c) */
NM_EXPORT uint32_t nm_add_node(
    uint32_t node_id,
    uint32_t highest_version,
    uint32_t lowest_version,
    uint32_t product_suite
) {
    uint32_t slot;
    if (node_id < ClusterMinNodeId || node_id > NM_MAX_NODES) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = node_id - ClusterMinNodeId;
    if (g_nodes[slot].in_use != 0U) {
        return ERROR_INVALID_STATE;
    }

    g_nodes[slot].signature = NM_NODE_SIG;
    g_nodes[slot].in_use = 1U;
    g_nodes[slot].node_id = node_id;
    g_nodes[slot].state = ClusterNodeDown;
    g_nodes[slot].extended_state = ClusterNodeDown;
    g_nodes[slot].flags = NM_FLAG_OM_INSERTED;
    g_nodes[slot].interface_count = 0U;
    g_nodes[slot].highest_version = highest_version;
    g_nodes[slot].lowest_version = lowest_version;
    g_nodes[slot].product_suite = product_suite;

    g_node_count++;
    if (node_id > g_max_node_id) {
        g_max_node_id = node_id;
    }
    return ERROR_SUCCESS;
}

NM_EXPORT int32_t nm_get_node_state(uint32_t node_id) {
    int32_t slot = nm_find_node_slot(node_id);
    if (slot < 0) {
        return ClusterNodeStateUnknown;
    }
    return g_nodes[slot].state;
}

NM_EXPORT uint32_t nm_is_node_up(uint32_t node_id) {
    int32_t slot = nm_find_node_slot(node_id);
    if (slot < 0) {
        return 0U;
    }
    return NM_NODE_UP_STATE(g_nodes[slot].state) ? 1U : 0U;
}

/* Version calculation from base/cluster/service/nm/nmver.c: NmpCalcClusterVersion */
NM_EXPORT uint32_t nm_calc_cluster_version(uint32_t exclude_node_id) {
    uint32_t i;
    uint32_t cnt = 0U;
    uint32_t highest = 0xFFFFFFFFU;
    uint32_t lowest = 0x00000000U;
    int32_t  exclude_slot = -1;

    if (exclude_node_id != ClusterInvalidNodeId) {
        exclude_slot = nm_find_node_slot(exclude_node_id);
        if (exclude_slot < 0) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    for (i = 0U; i < NM_MAX_NODES; i++) {
        uint32_t nh, nl;
        if (g_nodes[i].in_use == 0U) {
            continue;
        }
        if (exclude_slot >= 0 && g_nodes[i].node_id == exclude_node_id) {
            continue;
        }

        nh = g_nodes[i].highest_version;
        nl = g_nodes[i].lowest_version;

        if (highest == 0xFFFFFFFFU) {
            highest = nh;
        } else if (CLUSTER_GET_MAJOR_VERSION(nh) == CLUSTER_GET_MAJOR_VERSION(highest)) {
            /* Fix upgrade scenarios: take highest minor within same major (nmver.c) */
            if (CLUSTER_GET_MINOR_VERSION(nh) > CLUSTER_GET_MINOR_VERSION(highest)) {
                highest = nh;
            }
        } else if (nh < highest) {
            highest = nh;
        }

        if (nl > lowest) {
            lowest = nl;
        }
        cnt++;
    }

    if (cnt == 0U) {
        if (exclude_slot >= 0) {
            highest = g_nodes[exclude_slot].highest_version;
            lowest = g_nodes[exclude_slot].lowest_version;
        } else {
            return ERROR_CLUSTER_NODE_NOT_MEMBER;
        }
    }

    g_last_calc_highest = highest;
    g_last_calc_lowest = lowest;
    return ERROR_SUCCESS;
}

NM_EXPORT uint32_t nm_get_calc_highest_version(void) {
    return g_last_calc_highest;
}

NM_EXPORT uint32_t nm_get_calc_lowest_version(void) {
    return g_last_calc_lowest;
}

NM_EXPORT void nm_set_version_options(uint32_t no_version_check, uint32_t upgrade_flag) {
    g_no_version_check = (no_version_check != 0U) ? 1U : 0U;
    g_cs_upgrade = (upgrade_flag != 0U) ? 1U : 0U;
}

/* NmpResetClusterVersion from nmver.c */
NM_EXPORT uint32_t nm_reset_cluster_version(void) {
    uint32_t status = nm_calc_cluster_version(ClusterInvalidNodeId);
    if (status == ERROR_SUCCESS) {
        g_cluster_highest_version = g_last_calc_highest;
        g_cluster_lowest_version = g_last_calc_lowest;
        /* nmver.c: NmGetClusterOperationalVersion mixed mode check */
        if (g_cluster_highest_version == g_cluster_lowest_version) {
            g_last_version_flags = CLUSTER_VERSION_FLAG_MIXED_MODE;
        } else {
            g_last_version_flags = 0U;
        }
    }
    return status;
}

NM_EXPORT uint32_t nm_get_cluster_highest_version(void) {
    return g_cluster_highest_version;
}

NM_EXPORT uint32_t nm_get_cluster_lowest_version(void) {
    return g_cluster_lowest_version;
}

NM_EXPORT uint32_t nm_get_cluster_version_flags(void) {
    /* NmGetClusterOperationalVersion: mixed mode flag */
    if (g_cluster_highest_version == g_cluster_lowest_version &&
        g_cluster_highest_version != 0U) {
        return CLUSTER_VERSION_FLAG_MIXED_MODE;
    }
    return 0U;
}

/* NmpValidateNodeVersion from nmver.c */
NM_EXPORT uint32_t nm_validate_node_version(
    uint32_t node_id,
    uint32_t highest_version,
    uint32_t lowest_version
) {
    int32_t slot = nm_find_node_slot(node_id);
    if (slot < 0) {
        return ERROR_CLUSTER_NODE_NOT_MEMBER;
    }
    if (g_nodes[slot].highest_version != highest_version ||
        g_nodes[slot].lowest_version != lowest_version) {
        return ERROR_REVISION_MISMATCH;
    }
    return ERROR_SUCCESS;
}

/* NmpIsNodeVersionAllowed from nmver.c */
NM_EXPORT uint32_t nm_is_node_version_allowed(
    uint32_t exclude_node_id,
    uint32_t node_highest,
    uint32_t node_lowest,
    uint32_t is_join
) {
    uint32_t i;
    uint32_t cnt = 0U;
    uint32_t status;
    uint32_t cluster_highest;
    uint32_t cluster_lowest;
    uint32_t max_minor = 0U;

    if (g_no_version_check != 0U) {
        return ERROR_SUCCESS;
    }

    for (i = 0U; i < NM_MAX_NODES; i++) {
        if (g_nodes[i].in_use == 0U) {
            continue;
        }
        if (g_nodes[i].node_id == exclude_node_id) {
            continue;
        }
        cnt++;
    }

    if (cnt == 0U) {
        return ERROR_SUCCESS;
    }

    status = nm_calc_cluster_version(exclude_node_id);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    cluster_highest = g_last_calc_highest;
    cluster_lowest = g_last_calc_lowest;

    /* Compute max build/minor among nodes with the same major version */
    for (i = 0U; i < NM_MAX_NODES; i++) {
        uint32_t nh;
        if (g_nodes[i].in_use == 0U) {
            continue;
        }
        if (g_nodes[i].node_id == exclude_node_id) {
            continue;
        }
        nh = g_nodes[i].highest_version;
        if (CLUSTER_GET_MAJOR_VERSION(nh) == CLUSTER_GET_MAJOR_VERSION(node_highest)) {
            uint32_t minor = CLUSTER_GET_MINOR_VERSION(nh);
            if (minor > max_minor) {
                max_minor = minor;
            }
        }
    }

    if (is_join == 0U && g_cs_upgrade != 0U) {
        if (max_minor != 0U && CLUSTER_GET_MINOR_VERSION(node_highest) < max_minor) {
            return ERROR_CLUSTER_INCOMPATIBLE_VERSIONS;
        }
        return ERROR_SUCCESS;
    }

    if (node_highest == cluster_highest ||
        node_highest == cluster_lowest ||
        node_lowest == cluster_highest) {
        if (max_minor != 0U && CLUSTER_GET_MINOR_VERSION(node_highest) != max_minor) {
            return ERROR_CLUSTER_INCOMPATIBLE_VERSIONS;
        }
        return ERROR_SUCCESS;
    }

    return ERROR_CLUSTER_INCOMPATIBLE_VERSIONS;
}

/* Begin join sequence (member.c / node.c) */
NM_EXPORT uint32_t nm_begin_node_join(
    uint32_t joiner_node_id,
    uint32_t sponsor_node_id,
    uint32_t join_sequence
) {
    int32_t jslot, sslot;
    uint32_t status;

    if (!nm_enter_api(NmStateOnline)) {
        return ERROR_NODE_NOT_AVAILABLE;
    }
    jslot = nm_find_node_slot(joiner_node_id);
    sslot = nm_find_node_slot(sponsor_node_id);
    if (jslot < 0 || sslot < 0) {
        return ERROR_CLUSTER_NODE_NOT_MEMBER;
    }
    if (g_nodes[jslot].state != ClusterNodeDown) {
        return ERROR_CLUSTER_NODE_UP;
    }
    if (!NM_NODE_UP_STATE(g_nodes[sslot].state)) {
        return ERROR_CLUSTER_NODE_DOWN;
    }
    if (g_joiner_node_id != ClusterInvalidNodeId) {
        return ERROR_INVALID_STATE;
    }

    status = nm_is_node_version_allowed(
        joiner_node_id,
        g_nodes[jslot].highest_version,
        g_nodes[jslot].lowest_version,
        1U
    );
    if (status != ERROR_SUCCESS) {
        return status;
    }

    g_nodes[jslot].state = ClusterNodeJoining;
    g_nodes[jslot].extended_state = ClusterNodeJoining;
    g_joiner_node_id = joiner_node_id;
    g_sponsor_node_id = sponsor_node_id;
    g_join_sequence = join_sequence;
    g_join_timer = NM_JOIN_TIMEOUT;
    g_joiner_up = 0U;
    g_join_abort_pending = 0U;
    g_joiner_out_of_synch = 0U;
    return ERROR_SUCCESS;
}

/* NmpNodeUpEventHandler from member.c */
NM_EXPORT uint32_t nm_mark_node_up(uint32_t node_id) {
    int32_t slot = nm_find_node_slot(node_id);
    uint32_t bit;
    if (slot < 0) {
        return ERROR_CLUSTER_NODE_NOT_MEMBER;
    }
    bit = nm_bitset_mask(node_id);
    g_up_node_set |= bit;

    if (node_id != g_local_node_id && g_nodes[slot].state == ClusterNodeJoining) {
        g_joiner_up = 1U;
        g_join_timer = 0U;
    }

    g_nodes[slot].state = ClusterNodeUp;
    g_nodes[slot].extended_state = ClusterNodeUp;

    if (g_joiner_node_id == node_id) {
        g_joiner_node_id = ClusterInvalidNodeId;
        g_sponsor_node_id = ClusterInvalidNodeId;
        g_join_sequence = 0U;
        g_join_timer = 0U;
        g_joiner_up = 0U;
        g_join_abort_pending = 0U;
        g_joiner_out_of_synch = 0U;
    }

    if (g_leader_node_id == ClusterInvalidNodeId || node_id < g_leader_node_id) {
        nm_elect_leader();
    }
    return ERROR_SUCCESS;
}

/* NmpMultiNodeDownEventHandler from member.c */
NM_EXPORT uint32_t nm_multi_node_down(uint32_t downed_node_set) {
    uint32_t id;
    uint32_t effective_down = downed_node_set;

    g_up_node_set &= ~effective_down;

    if (g_joiner_node_id != ClusterInvalidNodeId) {
        uint32_t joiner_bit = nm_bitset_mask(g_joiner_node_id);
        uint32_t sponsor_bit = nm_bitset_mask(g_sponsor_node_id);

        if ((effective_down & joiner_bit) != 0U ||
            ((effective_down & sponsor_bit) != 0U && (effective_down & joiner_bit) == 0U)) {
            if ((effective_down & sponsor_bit) != 0U) {
                int32_t jslot = nm_find_node_slot(g_joiner_node_id);
                if (jslot >= 0) {
                    g_nodes[jslot].state = ClusterNodeDown;
                    g_nodes[jslot].extended_state = ClusterNodeDown;
                }
                effective_down |= joiner_bit;
            }
            g_joiner_node_id = ClusterInvalidNodeId;
            g_sponsor_node_id = ClusterInvalidNodeId;
            g_join_timer = 0U;
            g_join_abort_pending = 0U;
            g_join_sequence = 0U;
            g_joiner_up = 0U;
            g_joiner_out_of_synch = 0U;
        } else {
            g_joiner_out_of_synch = 1U;
        }
    }

    if (g_leader_node_id == ClusterInvalidNodeId ||
        (effective_down & nm_bitset_mask(g_leader_node_id)) != 0U) {
        nm_elect_leader();
    }

    for (id = ClusterMinNodeId; id <= NM_MAX_NODES; id++) {
        if ((effective_down & nm_bitset_mask(id)) != 0U) {
            int32_t slot = nm_find_node_slot(id);
            if (slot >= 0) {
                g_nodes[slot].state = ClusterNodeDown;
                g_nodes[slot].extended_state = ClusterNodeDown;
            }
        }
    }
    return ERROR_SUCCESS;
}

NM_EXPORT uint32_t nm_mark_node_down(uint32_t node_id) {
    int32_t slot = nm_find_node_slot(node_id);
    if (slot < 0) {
        return ERROR_CLUSTER_NODE_NOT_MEMBER;
    }
    if (g_nodes[slot].state == ClusterNodeDown) {
        return ERROR_CLUSTER_NODE_ALREADY_DOWN;
    }
    return nm_multi_node_down(nm_bitset_mask(node_id));
}

/* Pause node transition (ClusterNodeUp -> ClusterNodePaused) */
NM_EXPORT uint32_t nm_pause_node(uint32_t node_id) {
    int32_t slot = nm_find_node_slot(node_id);
    if (slot < 0) {
        return ERROR_CLUSTER_NODE_NOT_MEMBER;
    }
    if (g_nodes[slot].state == ClusterNodePaused) {
        return ERROR_CLUSTER_NODE_PAUSED;
    }
    if (g_nodes[slot].state != ClusterNodeUp) {
        return ERROR_CLUSTER_NODE_DOWN;
    }
    g_nodes[slot].state = ClusterNodePaused;
    g_nodes[slot].extended_state = ClusterNodePaused;
    return ERROR_SUCCESS;
}

/* Resume node transition (ClusterNodePaused -> ClusterNodeUp) */
NM_EXPORT uint32_t nm_resume_node(uint32_t node_id) {
    int32_t slot = nm_find_node_slot(node_id);
    if (slot < 0) {
        return ERROR_CLUSTER_NODE_NOT_MEMBER;
    }
    if (g_nodes[slot].state == ClusterNodeUp) {
        return ERROR_CLUSTER_NODE_ALREADY_UP;
    }
    if (g_nodes[slot].state != ClusterNodePaused) {
        return ERROR_CLUSTER_NODE_NOT_PAUSED;
    }
    g_nodes[slot].state = ClusterNodeUp;
    g_nodes[slot].extended_state = ClusterNodeUp;
    return ERROR_SUCCESS;
}

NM_EXPORT uint32_t nm_get_joiner_node_id(void) {
    return g_joiner_node_id;
}

NM_EXPORT uint32_t nm_get_joiner_out_of_synch(void) {
    return g_joiner_out_of_synch;
}

/* Network management (network.c) */
NM_EXPORT uint32_t nm_add_network(uint32_t short_id, uint32_t role, uint32_t priority) {
    uint32_t i, r;
    if (role > ClusterNetworkRoleInternalAndClient) {
        return ERROR_INVALID_PARAMETER;
    }
    if (nm_find_network_slot(short_id) >= 0) {
        return ERROR_INVALID_STATE;
    }
    for (i = 0U; i < NM_MAX_NETWORKS; i++) {
        if (g_networks[i].in_use == 0U) {
            g_networks[i].signature = NM_NETWORK_SIG;
            g_networks[i].in_use = 1U;
            g_networks[i].short_id = short_id;
            g_networks[i].state = ClusterNetworkUnavailable;
            g_networks[i].flags = NM_FLAG_OM_INSERTED;
            g_networks[i].role = role;
            g_networks[i].priority = priority;
            g_networks[i].interface_count = 0U;
            g_networks[i].local_if_index = 0xFFFFFFFFU;
            for (r = 0U; r < NM_MATRIX_DIM; r++) {
                nm_fill_bytes(g_conn_matrix[i][r], NM_MATRIX_DIM, (uint8_t)NM_STATE_ENTRY_UNKNOWN);
            }
            g_network_count++;
            nm_rebuild_internal_net_order();
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INVALID_STATE;
}

NM_EXPORT int32_t nm_get_network_state(uint32_t short_id) {
    int32_t slot = nm_find_network_slot(short_id);
    if (slot < 0) {
        return ClusterNetworkStateUnknown;
    }
    return g_networks[slot].state;
}

NM_EXPORT uint32_t nm_get_internal_network_at_rank(uint32_t rank) {
    if (rank >= g_internal_net_order_len) {
        return ClusterInvalidNetworkId;
    }
    return g_networks[g_internal_net_order[rank]].short_id;
}

NM_EXPORT uint32_t nm_set_network_priority(uint32_t short_id, uint32_t priority) {
    int32_t slot = nm_find_network_slot(short_id);
    if (slot < 0) {
        return ERROR_NOT_FOUND;
    }
    g_networks[slot].priority = priority;
    nm_rebuild_internal_net_order();
    return ERROR_SUCCESS;
}

/* Interface management (interfac.c) */
NM_EXPORT uint32_t nm_add_interface(
    uint32_t if_id,
    uint32_t node_id,
    uint32_t network_id,
    uint32_t binary_address
) {
    int32_t nslot, netslot;
    uint32_t i;
    if (nm_find_interface_slot(if_id) >= 0) {
        return ERROR_INVALID_STATE;
    }
    nslot = nm_find_node_slot(node_id);
    if (nslot < 0) {
        return ERROR_CLUSTER_NODE_NOT_MEMBER;
    }
    netslot = nm_find_network_slot(network_id);
    if (netslot < 0) {
        return ERROR_NOT_FOUND;
    }
    for (i = 0U; i < NM_MAX_INTERFACES; i++) {
        if (g_interfaces[i].in_use == 0U) {
            uint32_t net_idx = node_id - ClusterMinNodeId;
            g_interfaces[i].signature = NM_INTERFACE_SIG;
            g_interfaces[i].in_use = 1U;
            g_interfaces[i].if_id = if_id;
            g_interfaces[i].net_index = net_idx;
            g_interfaces[i].flags = NM_FLAG_OM_INSERTED;
            g_interfaces[i].state = ClusterNetInterfaceUnavailable;
            g_interfaces[i].node_id = node_id;
            g_interfaces[i].network_id = network_id;
            g_interfaces[i].binary_address = binary_address;

            g_nodes[nslot].interface_count++;
            g_networks[netslot].interface_count++;
            if (node_id == g_local_node_id) {
                g_networks[netslot].local_if_index = net_idx;
            }
            g_interface_count++;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INVALID_STATE;
}

NM_EXPORT uint32_t nm_set_interface_state(uint32_t if_id, int32_t state) {
    int32_t slot = nm_find_interface_slot(if_id);
    if (slot < 0) {
        return ERROR_NOT_FOUND;
    }
    if (state < ClusterNetInterfaceStateUnknown || state > ClusterNetInterfaceUp) {
        return ERROR_INVALID_PARAMETER;
    }
    g_interfaces[slot].state = state;
    return ERROR_SUCCESS;
}

NM_EXPORT int32_t nm_get_interface_state(uint32_t if_id) {
    int32_t slot = nm_find_interface_slot(if_id);
    if (slot < 0) {
        return ClusterNetInterfaceStateUnknown;
    }
    return g_interfaces[slot].state;
}

/* Connectivity matrix accessors (nmp.h / interfac.c / network.c) */
NM_EXPORT uint32_t nm_set_connectivity(
    uint32_t network_id,
    uint32_t row_node_id,
    uint32_t col_node_id,
    uint8_t  state_entry
) {
    int32_t netslot = nm_find_network_slot(network_id);
    if (netslot < 0) {
        return ERROR_NOT_FOUND;
    }
    if (row_node_id < ClusterMinNodeId || row_node_id > NM_MAX_NODES ||
        col_node_id < ClusterMinNodeId || col_node_id > NM_MAX_NODES) {
        return ERROR_INVALID_PARAMETER;
    }
    g_conn_matrix[netslot][row_node_id - ClusterMinNodeId][col_node_id - ClusterMinNodeId] = state_entry;
    return ERROR_SUCCESS;
}

NM_EXPORT uint32_t nm_get_connectivity(
    uint32_t network_id,
    uint32_t row_node_id,
    uint32_t col_node_id
) {
    int32_t netslot = nm_find_network_slot(network_id);
    if (netslot < 0) {
        return NM_STATE_ENTRY_UNKNOWN;
    }
    if (row_node_id < ClusterMinNodeId || row_node_id > NM_MAX_NODES ||
        col_node_id < ClusterMinNodeId || col_node_id > NM_MAX_NODES) {
        return NM_STATE_ENTRY_UNKNOWN;
    }
    return (uint32_t)g_conn_matrix[netslot][row_node_id - ClusterMinNodeId][col_node_id - ClusterMinNodeId];
}

/* NmpVerifyNodeConnectivity from base/cluster/service/nm/network.c */
NM_EXPORT uint32_t nm_verify_node_connectivity(
    uint32_t node1_id,
    uint32_t node2_id,
    uint32_t excluded_network_id
) {
    uint32_t i, j;
    if (nm_find_node_slot(node1_id) < 0 || nm_find_node_slot(node2_id) < 0) {
        return 0U;
    }

    for (i = 0U; i < NM_MAX_INTERFACES; i++) {
        uint32_t net_id;
        int32_t netslot;
        if (g_interfaces[i].in_use == 0U || g_interfaces[i].node_id != node1_id) {
            continue;
        }
        net_id = g_interfaces[i].network_id;
        if (excluded_network_id != ClusterInvalidNetworkId && net_id == excluded_network_id) {
            continue;
        }
        netslot = nm_find_network_slot(net_id);
        if (netslot < 0 || !NmpIsNetworkForInternalUse(g_networks[netslot].role)) {
            continue;
        }
        for (j = 0U; j < NM_MAX_INTERFACES; j++) {
            if (g_interfaces[j].in_use != 0U &&
                g_interfaces[j].node_id == node2_id &&
                g_interfaces[j].network_id == net_id) {
                return 1U;
            }
        }
    }
    return 0U;
}

/* NmpVerifyConnectivity from base/cluster/service/nm/network.c */
NM_EXPORT uint32_t nm_verify_connectivity(uint32_t excluded_network_id) {
    uint32_t i, j;
    for (i = 0U; i < NM_MAX_NODES; i++) {
        if (g_nodes[i].in_use == 0U || !NM_NODE_UP_STATE(g_nodes[i].state)) {
            continue;
        }
        for (j = i + 1U; j < NM_MAX_NODES; j++) {
            if (g_nodes[j].in_use == 0U || !NM_NODE_UP_STATE(g_nodes[j].state)) {
                continue;
            }
            if (nm_verify_node_connectivity(g_nodes[i].node_id, g_nodes[j].node_id, excluded_network_id) == 0U) {
                return 0U;
            }
        }
    }
    return 1U;
}

/* NmpVerifyJoinerConnectivity from base/cluster/service/nm/nminit.c */
NM_EXPORT uint32_t nm_verify_joiner_connectivity(uint32_t joining_node_id) {
    uint32_t i;
    g_last_unreachable_node_id = ClusterInvalidNodeId;
    if (nm_find_node_slot(joining_node_id) < 0) {
        return 0U;
    }
    for (i = 0U; i < NM_MAX_NODES; i++) {
        if (g_nodes[i].in_use == 0U || !NM_NODE_UP_STATE(g_nodes[i].state)) {
            continue;
        }
        if (g_nodes[i].node_id == joining_node_id) {
            continue;
        }
        if (nm_verify_node_connectivity(joining_node_id, g_nodes[i].node_id, ClusterInvalidNetworkId) == 0U) {
            g_last_unreachable_node_id = g_nodes[i].node_id;
            return 0U;
        }
    }
    return 1U;
}

NM_EXPORT uint32_t nm_get_last_unreachable_node(void) {
    return g_last_unreachable_node_id;
}

/* NmpValidateNetworkRoleChange from base/cluster/service/nm/network.c */
NM_EXPORT uint32_t nm_set_network_role(uint32_t short_id, uint32_t new_role) {
    int32_t slot = nm_find_network_slot(short_id);
    if (slot < 0) {
        return ERROR_NOT_FOUND;
    }
    if (new_role > ClusterNetworkRoleInternalAndClient) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!NmpIsNetworkForInternalUse(new_role) &&
        NmpIsNetworkForInternalUse(g_networks[slot].role)) {
        if (g_internal_network_count < 2U || nm_verify_connectivity(short_id) == 0U) {
            return ERROR_CLUSTER_LAST_INTERNAL_NETWORK;
        }
    }
    g_networks[slot].role = new_role;
    nm_rebuild_internal_net_order();
    return ERROR_SUCCESS;
}

/*
 * Recalculate network state from active node pairs in the connectivity matrix
 * (mirrors state semantics in network.c: Unavailable / Down / Partitioned / Up).
 */
NM_EXPORT int32_t nm_recalc_network_state(uint32_t short_id) {
    int32_t netslot = nm_find_network_slot(short_id);
    uint32_t i, j;
    uint32_t active_if_nodes = 0U;
    uint32_t total_pairs = 0U;
    uint32_t up_pairs = 0U;
    uint32_t nodes_with_if[NM_MAX_NODES];
    int32_t new_state;

    if (netslot < 0) {
        return ClusterNetworkStateUnknown;
    }
    if (g_networks[netslot].role == ClusterNetworkRoleNone) {
        g_networks[netslot].state = ClusterNetworkUnavailable;
        return ClusterNetworkUnavailable;
    }

    for (i = 0U; i < NM_MAX_INTERFACES; i++) {
        if (g_interfaces[i].in_use != 0U && g_interfaces[i].network_id == short_id) {
            int32_t nslot = nm_find_node_slot(g_interfaces[i].node_id);
            if (nslot >= 0 && NM_NODE_UP_STATE(g_nodes[nslot].state)) {
                nodes_with_if[active_if_nodes++] = g_interfaces[i].node_id;
            }
        }
    }

    if (active_if_nodes == 0U) {
        new_state = ClusterNetworkUnavailable;
    } else if (active_if_nodes == 1U) {
        uint32_t idx = nodes_with_if[0] - ClusterMinNodeId;
        uint8_t self_entry = g_conn_matrix[netslot][idx][idx];
        new_state = (self_entry == (uint8_t)ClusterNetInterfaceUp)
            ? ClusterNetworkUp
            : ClusterNetworkDown;
    } else {
        for (i = 0U; i < active_if_nodes; i++) {
            uint32_t r = nodes_with_if[i] - ClusterMinNodeId;
            for (j = i + 1U; j < active_if_nodes; j++) {
                uint32_t c = nodes_with_if[j] - ClusterMinNodeId;
                uint8_t rc = g_conn_matrix[netslot][r][c];
                uint8_t cr = g_conn_matrix[netslot][c][r];
                total_pairs++;
                if (rc == (uint8_t)ClusterNetInterfaceUp &&
                    cr == (uint8_t)ClusterNetInterfaceUp) {
                    up_pairs++;
                }
            }
        }
        if (up_pairs == total_pairs) {
            new_state = ClusterNetworkUp;
        } else if (up_pairs == 0U) {
            new_state = ClusterNetworkDown;
        } else {
            new_state = ClusterNetworkPartitioned;
        }
    }

    g_networks[netslot].state = new_state;
    return new_state;
}
