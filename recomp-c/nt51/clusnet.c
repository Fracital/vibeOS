/*
 * NT 5.1 Cluster Network Driver (ClusNet) standalone C->WASM module.
 *
 * Ported from /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/clusnet/:
 *   - base/cluster/inc/clusdef.h      (node/net/if/mm states, event types)
 *   - clusnet/inc/clusnet.h           (CN_STATE, pool tag, lock ranks, node id)
 *   - clusnet/inc/ntddcnet.h          (IOCTL codes, classification macros)
 *   - clusnet/xport/cxp.h             (CNP_HEADER, CDP_HEADER, clusterscreen)
 *   - clusnet/xport/cnpdef.h          (node/net/if flags, priority rules)
 *   - clusnet/xport/chbeat.c          (heartbeat timer, missed count, failover)
 *   - clusnet/xport/cdprecv.c         (CDP header validation)
 *   - clusnet/xport/cdpsend.c         (CDP header serialization)
 *   - clusnet/driver/event.c          (event mask filtering & event queue)
 *   - clusnet/ntemgmt/ntemgmt.c       (NTE IOCTL classification codes 8-12)
 */

#include <stdint.h>

/* Freestanding types */
typedef uint8_t  u8;
typedef uint16_t u16;
typedef uint32_t u32;
typedef int32_t  s32;

/* -------------------------------------------------------------------------- */
/* Constants from base/cluster/inc/clusdef.h                                  */
/* -------------------------------------------------------------------------- */

#define CLUSTER_MIN_NODE_ID           1u
#define CLUSTER_DEFAULT_MAX_NODES     16u
#define CLUSTER_ANY_NODE_ID           0u
#define CLUSTER_INVALID_NODE_ID       0xFFFFFFFFu

#define CLUSTER_ANY_NETWORK_ID        0u
#define CLUSTER_INVALID_NETWORK_ID    0xFFFFFFFFu
#define CLUSNET_DEFAULT_UDP_PORT      3343u /* CLUSNET_DEFAULT_ENDPOINT_STRING */

/* CLUSNET_NODE_COMM_STATE (clusdef.h) */
#define CLUSNET_NODE_COMM_OFFLINE          0u
#define CLUSNET_NODE_COMM_OFFLINE_PENDING  1u
#define CLUSNET_NODE_COMM_UNREACHABLE      2u
#define CLUSNET_NODE_COMM_ONLINE_PENDING   3u
#define CLUSNET_NODE_COMM_ONLINE           4u

/* CLUSNET_NETWORK_STATE (clusdef.h) */
#define CLUSNET_NETWORK_OFFLINE            0u
#define CLUSNET_NETWORK_OFFLINE_PENDING    1u
#define CLUSNET_NETWORK_PARTITIONED        2u
#define CLUSNET_NETWORK_ONLINE_PENDING     3u
#define CLUSNET_NETWORK_ONLINE             4u

/* CLUSNET_INTERFACE_STATE (clusdef.h) */
#define CLUSNET_IF_OFFLINE                 0u
#define CLUSNET_IF_OFFLINE_PENDING         1u
#define CLUSNET_IF_UNREACHABLE             2u
#define CLUSNET_IF_ONLINE_PENDING          3u
#define CLUSNET_IF_ONLINE                  4u

/* CLUSNET_NODE_STATE (clusdef.h) */
#define CLUSNET_NODE_MM_ALIVE              0u
#define CLUSNET_NODE_MM_JOINING            1u
#define CLUSNET_NODE_MM_DEAD               2u
#define CLUSNET_NODE_MM_NOT_CONFIGURED     3u
#define CLUSNET_NODE_MM_LAST_ENTRY         4u

/* CLUSNET_EVENT_TYPE (clusdef.h) */
#define CLUSNET_EVENT_NONE                    0x00000000u
#define CLUSNET_EVENT_NODE_UP                 0x00000001u
#define CLUSNET_EVENT_NODE_DOWN               0x00000002u
#define CLUSNET_EVENT_POISON_PACKET_RECEIVED  0x00000004u
#define CLUSNET_EVENT_HALT                    0x00000008u
#define CLUSNET_EVENT_NET_INTERFACE_UP        0x00000010u
#define CLUSNET_EVENT_NET_IF_UNREACHABLE      0x00000020u
#define CLUSNET_EVENT_NET_INTERFACE_FAILED    0x00000040u
#define CLUSNET_EVENT_ADD_ADDRESS             0x00000100u
#define CLUSNET_EVENT_DEL_ADDRESS             0x00000200u
#define CLUSNET_EVENT_MULTICAST_SET           0x00001000u
#define CLUSNET_EVENT_ALL                     0xFFFFFFFFu

/* -------------------------------------------------------------------------- */
/* Constants from clusnet/inc/clusnet.h                                       */
/* -------------------------------------------------------------------------- */

#define CN_POOL_TAG                   0x63536E74u /* 'tnSC' little-endian */
#define CN_DEFAULT_IRP_STACK_SIZE     4u
#define CN_ROUND32(v)                 (((v) + 3u) & ~3u)

/* CN_STATE (clusnet.h) */
#define CN_STATE_SHUTDOWN             0u
#define CN_STATE_SHUTDOWN_PENDING     1u
#define CN_STATE_INITIALIZE_PENDING   2u
#define CN_STATE_INITIALIZED          3u

/* NTSTATUS subset returned by ClusNet routines */
#define STATUS_SUCCESS                0x00000000u
#define STATUS_UNSUCCESSFUL           0xC0000001u
#define STATUS_INVALID_PARAMETER      0xC000000Du
#define STATUS_NO_MORE_ENTRIES        0x8000001Au
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009Au
#define STATUS_INVALID_DEVICE_REQUEST 0xC0000010u
#define STATUS_DEVICE_NOT_READY       0xC00000A3u
#define STATUS_BUFFER_TOO_SMALL       0xC0000023u
#define STATUS_CLUSTER_NODE_NOT_FOUND 0xC0130001u
#define STATUS_CLUSTER_NET_NOT_FOUND  0xC0130005u
#define STATUS_CLUSTER_NETIF_NOT_FOUND 0xC0130008u

/* -------------------------------------------------------------------------- */
/* IOCTL definitions from clusnet/inc/ntddcnet.h                              */
/* -------------------------------------------------------------------------- */

#define FILE_DEVICE_NETWORK           0x00000012u
#define METHOD_BUFFERED               0u
#define FILE_ANY_ACCESS               0u
#define FILE_WRITE_ACCESS             2u

#define CTL_CODE_VAL(dev, func, method, access) \
    (((dev) << 16) | ((access) << 14) | ((func) << 2) | (method))

#define CLUSNET_IOCTL_CODE(ioctl)     (((ioctl) >> 2) & 0x00000FFFu)

#define CLUSNET_MAX_GENERAL_IOCTL     49u
#define CLUSNET_MIN_NTE_IOCTL         8u
#define CLUSNET_MAX_NTE_IOCTL         12u
#define CLUSNET_MIN_CX_IOCTL          100u
#define CLUSNET_MAX_CX_IOCTL          199u

#define IOCTL_CLASS_UNKNOWN           0u
#define IOCTL_CLASS_GENERAL           1u
#define IOCTL_CLASS_NTE               2u
#define IOCTL_CLASS_TRANSPORT         3u

#define IOCTL_CLUSNET_INITIALIZE              CTL_CODE_VAL(FILE_DEVICE_NETWORK, 0u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_SHUTDOWN                CTL_CODE_VAL(FILE_DEVICE_NETWORK, 1u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_ENABLE_SHUTDOWN_CLOSE   CTL_CODE_VAL(FILE_DEVICE_NETWORK, 2u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_DISABLE_SHUTDOWN_CLOSE  CTL_CODE_VAL(FILE_DEVICE_NETWORK, 3u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_SET_EVENT_MASK          CTL_CODE_VAL(FILE_DEVICE_NETWORK, 4u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_GET_NEXT_EVENT          CTL_CODE_VAL(FILE_DEVICE_NETWORK, 5u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_HALT                    CTL_CODE_VAL(FILE_DEVICE_NETWORK, 6u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_SET_MEMORY_LOGGING      CTL_CODE_VAL(FILE_DEVICE_NETWORK, 7u, METHOD_BUFFERED, FILE_WRITE_ACCESS)

#define IOCTL_CLUSNET_ADD_NTE                 CTL_CODE_VAL(FILE_DEVICE_NETWORK, 8u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_DELETE_NTE              CTL_CODE_VAL(FILE_DEVICE_NETWORK, 9u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_SET_NTE_ADDRESS         CTL_CODE_VAL(FILE_DEVICE_NETWORK, 10u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_ADD_NBT_INTERFACE       CTL_CODE_VAL(FILE_DEVICE_NETWORK, 11u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CLUSNET_DEL_NBT_INTERFACE       CTL_CODE_VAL(FILE_DEVICE_NETWORK, 12u, METHOD_BUFFERED, FILE_WRITE_ACCESS)

#define IOCTL_CX_REGISTER_NODE                CTL_CODE_VAL(FILE_DEVICE_NETWORK, 100u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_DEREGISTER_NODE              CTL_CODE_VAL(FILE_DEVICE_NETWORK, 101u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_REGISTER_NETWORK             CTL_CODE_VAL(FILE_DEVICE_NETWORK, 102u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_DEREGISTER_NETWORK           CTL_CODE_VAL(FILE_DEVICE_NETWORK, 103u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_REGISTER_INTERFACE           CTL_CODE_VAL(FILE_DEVICE_NETWORK, 104u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_DEREGISTER_INTERFACE         CTL_CODE_VAL(FILE_DEVICE_NETWORK, 105u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_ONLINE_NODE_COMM             CTL_CODE_VAL(FILE_DEVICE_NETWORK, 106u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_OFFLINE_NODE_COMM            CTL_CODE_VAL(FILE_DEVICE_NETWORK, 107u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_ONLINE_NETWORK               CTL_CODE_VAL(FILE_DEVICE_NETWORK, 108u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_OFFLINE_NETWORK              CTL_CODE_VAL(FILE_DEVICE_NETWORK, 109u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_GET_NETWORK_PRIORITY         CTL_CODE_VAL(FILE_DEVICE_NETWORK, 110u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_SET_NETWORK_PRIORITY         CTL_CODE_VAL(FILE_DEVICE_NETWORK, 111u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_GET_INTERFACE_PRIORITY       CTL_CODE_VAL(FILE_DEVICE_NETWORK, 112u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_SET_INTERFACE_PRIORITY       CTL_CODE_VAL(FILE_DEVICE_NETWORK, 113u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_GET_NODE_STATE               CTL_CODE_VAL(FILE_DEVICE_NETWORK, 114u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_GET_NETWORK_STATE            CTL_CODE_VAL(FILE_DEVICE_NETWORK, 115u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_GET_INTERFACE_STATE          CTL_CODE_VAL(FILE_DEVICE_NETWORK, 116u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_IGNORE_NODE_STATE            CTL_CODE_VAL(FILE_DEVICE_NETWORK, 117u, METHOD_BUFFERED, FILE_ANY_ACCESS)
#define IOCTL_CX_SET_NODE_MMSTATE             CTL_CODE_VAL(FILE_DEVICE_NETWORK, 118u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_GET_NODE_MMSTATE             CTL_CODE_VAL(FILE_DEVICE_NETWORK, 119u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_SEND_POISON_PACKET           CTL_CODE_VAL(FILE_DEVICE_NETWORK, 120u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_SET_OUTERSCREEN              CTL_CODE_VAL(FILE_DEVICE_NETWORK, 121u, METHOD_BUFFERED, FILE_WRITE_ACCESS)
#define IOCTL_CX_REGROUP_FINISHED             CTL_CODE_VAL(FILE_DEVICE_NETWORK, 122u, METHOD_BUFFERED, FILE_WRITE_ACCESS)

/* -------------------------------------------------------------------------- */
/* Constants from clusnet/xport/cnpdef.h and cxp.h                            */
/* -------------------------------------------------------------------------- */

#define CNP_NET_FLAG_DELETING         0x00000001u
#define CNP_NET_FLAG_PARTITIONED      0x00000002u
#define CNP_NET_FLAG_RESTRICTED       0x00000004u
#define CNP_NET_FLAG_LOCALDISCONN     0x00000008u
#define CNP_NET_FLAG_MULTICAST        0x00000010u
#define CNP_NET_FLAG_MCASTSORTED      0x00000020u

#define CNP_NODE_FLAG_DELETING        0x00000001u
#define CNP_NODE_FLAG_UNREACHABLE     0x00000002u
#define CNP_NODE_FLAG_LOCAL           0x00000010u

#define CNP_IF_FLAG_USE_NET_PRIORITY  0x00000001u
#define CNP_IF_FLAG_RECVD_MULTICAST   0x00000002u

#define CNP_IF_MCAST_DISCOVERY        5u
#define CNP_IF_MCAST_REDISCOVERY      3000u

#define CNP_VERSION_1                 0x01u
#define CNP_VERSION_2                 0x02u
#define PROTOCOL_CCMP                 1u
#define PROTOCOL_CDP                  2u

#define CNP_HEADER_SIZE               12u /* sizeof(CNP_HEADER) in cxp.h */
#define CDP_HEADER_SIZE               8u  /* sizeof(CDP_HEADER) in cxp.h */
#define MAX_UDP_SEND_SIZE             (0xFFFFu - 68u)
#define CX_ADDROBJ_TABLE_SIZE         7u

/* CCMP_MSG_TYPE (cxp.h) */
#define CCMP_INVALID_MSG              0u
#define CCMP_HEARTBEAT_MSG            1u
#define CCMP_POISON_MSG               2u
#define CCMP_MEMBERSHIP_MSG           3u
#define CCMP_MCAST_HEARTBEAT_MSG      4u

/* Heartbeat timing constants (clusnet/xport/chbeat.c) */
#define HEART_BEAT_PERIOD_MS                    600u
#define CLUSNET_HEART_BEAT_SEND_TICKS           2u /* every 1.2 secs */
#define CLUSNET_INTERFACE_LOST_HEART_BEAT_TICKS 3u /* after 3 secs */
#define CLUSNET_NODE_LOST_HEART_BEAT_TICKS      6u /* after 6.6 secs */

/* Table capacities (static buffers, no heap) */
#define MAX_NODES                     CLUSTER_DEFAULT_MAX_NODES
#define MAX_NETWORKS                  8u
#define MAX_INTERFACES                (MAX_NODES * MAX_NETWORKS)
#define MAX_EVENTS                    64u
#define PKT_BUF_SIZE                  512u

/* Heartbeat receive return codes */
#define HB_RECV_OK                    0u
#define HB_RECV_NOT_MEMBER            1u
#define HB_RECV_UNKNOWN_NODE          2u
#define HB_RECV_UNKNOWN_IF            3u
#define HB_RECV_BANISHED_POISONED     4u
#define HB_RECV_STALE_SEQ             5u
#define HB_RECV_STALE_ACK             6u

/* -------------------------------------------------------------------------- */
/* Static state structures                                                    */
/* -------------------------------------------------------------------------- */

typedef struct {
    u8  in_use;
    u8  hb_was_missed;
    u8  node_down_issued;
    u8  pad;
    u32 id;
    u32 comm_state;
    u32 mm_state;
    u32 flags;
    u32 missed_hbs;
    u32 poison_sent_count;
} cnp_node_t;

typedef struct {
    u8  in_use;
    u8  pad[3];
    u32 id;
    u32 state;
    u32 flags;
    u32 priority;
    u32 mcast_reachable_mask;
} cnp_network_t;

typedef struct {
    u8  in_use;
    u8  pad[3];
    u32 node_id;
    u32 network_id;
    u32 state;
    u32 priority;
    u32 flags;
    u32 missed_hbs;
    u32 seq_to_send;
    u32 last_seq_recv;
    u32 mcast_discover_count;
    u32 mcast_rediscovery_countdown;
} cnp_interface_t;

typedef struct {
    u32 epoch;
    u32 event_type;
    u32 node_id;
    u32 network_id;
} cnp_event_t;

/* Global driver state */
static u32 g_cn_state = CN_STATE_SHUTDOWN;
static u32 g_local_node_id = 0u;
static u32 g_max_nodes = MAX_NODES;
static u32 g_event_epoch = 1u;
static u32 g_event_mask = CLUSNET_EVENT_ALL;
static u32 g_outerscreen = 0u; /* bit (31 - (nodeId - 1)) in MM cluster_t */
static u32 g_memlog_entries = 0u;

/* Heartbeat DPC state (chbeat.c) */
static u32 g_hb_enabled = 0u;
static u32 g_hb_clock_ticks = 0u;
static u32 g_hb_send_ticks = CLUSNET_HEART_BEAT_SEND_TICKS;
static u32 g_hb_if_lost_ticks = CLUSNET_INTERFACE_LOST_HEART_BEAT_TICKS;
static u32 g_hb_node_lost_ticks = CLUSNET_NODE_LOST_HEART_BEAT_TICKS;
static u32 g_hb_tx_count = 0u;

/* Static object tables */
static cnp_node_t      g_nodes[MAX_NODES];
static cnp_network_t   g_networks[MAX_NETWORKS];
static cnp_interface_t g_ifs[MAX_INTERFACES];

/* Event ring buffer */
static cnp_event_t g_events[MAX_EVENTS];
static u32 g_event_head = 0u;
static u32 g_event_tail = 0u;
static u32 g_event_count = 0u;
static u32 g_last_event_epoch = 0u;
static u32 g_last_event_type = 0u;
static u32 g_last_event_node = 0u;
static u32 g_last_event_net = 0u;

/* Packet scratch buffer exported via pointer */
static u8 g_pkt_buf[PKT_BUF_SIZE];

/* -------------------------------------------------------------------------- */
/* Internal freestanding helpers (no libc, no memcpy/memset)                  */
/* -------------------------------------------------------------------------- */

static void zero_bytes(u8 *dst, u32 len) {
    u32 i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static u16 read_le16(const u8 *p) {
    return (u16)((u32)p[0] | ((u32)p[1] << 8));
}

static void write_le16(u8 *p, u16 v) {
    p[0] = (u8)(v & 0xFFu);
    p[1] = (u8)((v >> 8) & 0xFFu);
}

static u32 read_le32(const u8 *p) {
    return (u32)p[0] |
           ((u32)p[1] << 8) |
           ((u32)p[2] << 16) |
           ((u32)p[3] << 24);
}

static void write_le32(u8 *p, u32 v) {
    p[0] = (u8)(v & 0xFFu);
    p[1] = (u8)((v >> 8) & 0xFFu);
    p[2] = (u8)((v >> 16) & 0xFFu);
    p[3] = (u8)((v >> 24) & 0xFFu);
}

/*
 * Outerscreen bit test matching CnpClusterScreenMember in cxp.h:
 * INT_NODE(ext) = ext - ClusterMinNodeId.
 * Within byte 0..3, bit 0 is MSB (1 << (7 - (idx % 8))).
 * Packed into a 32-bit big-endian-bitfield word for 1..16 nodes.
 */
static u32 node_screen_bit(u32 node_id) {
    u32 idx;
    u32 byte_idx;
    u32 bit_in_byte;
    if (node_id < CLUSTER_MIN_NODE_ID || node_id > MAX_NODES) {
        return 0u;
    }
    idx = node_id - CLUSTER_MIN_NODE_ID;
    byte_idx = idx / 8u;
    bit_in_byte = idx % 8u;
    return (1u << (7u - bit_in_byte)) << (byte_idx * 8u);
}

static u32 is_node_in_screen(u32 screen, u32 node_id) {
    u32 bit = node_screen_bit(node_id);
    return (bit != 0u && (screen & bit) != 0u) ? 1u : 0u;
}

static u32 is_valid_node_id(u32 node_id) {
    return (node_id >= CLUSTER_MIN_NODE_ID && node_id <= g_max_nodes) ? 1u : 0u;
}

static u32 is_valid_network_id(u32 net_id) {
    return (net_id != CLUSTER_ANY_NETWORK_ID && net_id != CLUSTER_INVALID_NETWORK_ID) ? 1u : 0u;
}

static cnp_node_t *find_node(u32 node_id) {
    u32 i;
    for (i = 0u; i < MAX_NODES; i++) {
        if (g_nodes[i].in_use && g_nodes[i].id == node_id) {
            return &g_nodes[i];
        }
    }
    return 0;
}

static cnp_network_t *find_network(u32 net_id) {
    u32 i;
    for (i = 0u; i < MAX_NETWORKS; i++) {
        if (g_networks[i].in_use && g_networks[i].id == net_id) {
            return &g_networks[i];
        }
    }
    return 0;
}

static cnp_interface_t *find_interface(u32 node_id, u32 net_id) {
    u32 i;
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].node_id == node_id && g_ifs[i].network_id == net_id) {
            return &g_ifs[i];
        }
    }
    return 0;
}

static void issue_event(u32 event_type, u32 node_id, u32 net_id) {
    cnp_event_t *ev;
    if ((g_event_mask & event_type) == 0u) {
        return;
    }
    if (g_event_count >= MAX_EVENTS) {
        /* Drop oldest event to keep ring bounded without heap allocation */
        g_event_head = (g_event_head + 1u) % MAX_EVENTS;
        g_event_count--;
    }
    ev = &g_events[g_event_tail];
    ev->epoch = g_event_epoch;
    ev->event_type = event_type;
    ev->node_id = node_id;
    ev->network_id = net_id;
    g_event_tail = (g_event_tail + 1u) % MAX_EVENTS;
    g_event_count++;
}

static void reevaluate_node_comm_state(cnp_node_t *node) {
    u32 i;
    u32 best_if_state = CLUSNET_IF_OFFLINE;
    u32 has_any_if = 0u;

    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].node_id == node->id) {
            has_any_if = 1u;
            if (g_ifs[i].state > best_if_state) {
                best_if_state = g_ifs[i].state;
            }
        }
    }

    if (!has_any_if) {
        node->comm_state = CLUSNET_NODE_COMM_OFFLINE;
        node->flags |= CNP_NODE_FLAG_UNREACHABLE;
        return;
    }

    if (best_if_state == CLUSNET_IF_ONLINE) {
        node->comm_state = CLUSNET_NODE_COMM_ONLINE;
        node->flags &= ~CNP_NODE_FLAG_UNREACHABLE;
    } else if (best_if_state == CLUSNET_IF_ONLINE_PENDING) {
        node->comm_state = CLUSNET_NODE_COMM_ONLINE_PENDING;
        node->flags &= ~CNP_NODE_FLAG_UNREACHABLE;
    } else if (best_if_state == CLUSNET_IF_UNREACHABLE) {
        node->comm_state = CLUSNET_NODE_COMM_UNREACHABLE;
        node->flags |= CNP_NODE_FLAG_UNREACHABLE;
    } else if (best_if_state == CLUSNET_IF_OFFLINE_PENDING) {
        node->comm_state = CLUSNET_NODE_COMM_OFFLINE_PENDING;
    } else {
        node->comm_state = CLUSNET_NODE_COMM_OFFLINE;
    }
}

/* -------------------------------------------------------------------------- */
/* Driver lifecycle APIs (clusnet/driver/clusnet.c)                           */
/* -------------------------------------------------------------------------- */

__attribute__((export_name("clusnet_initialize")))
u32 clusnet_initialize(u32 local_node_id, u32 max_nodes) {
    if (max_nodes == 0u || max_nodes > MAX_NODES) {
        max_nodes = MAX_NODES;
    }
    if (local_node_id < CLUSTER_MIN_NODE_ID || local_node_id > max_nodes) {
        return STATUS_INVALID_PARAMETER;
    }

    zero_bytes((u8 *)g_nodes, sizeof(g_nodes));
    zero_bytes((u8 *)g_networks, sizeof(g_networks));
    zero_bytes((u8 *)g_ifs, sizeof(g_ifs));
    zero_bytes((u8 *)g_events, sizeof(g_events));
    zero_bytes(g_pkt_buf, sizeof(g_pkt_buf));

    g_local_node_id = local_node_id;
    g_max_nodes = max_nodes;
    g_cn_state = CN_STATE_INITIALIZED;
    g_event_epoch = 1u;
    g_event_mask = CLUSNET_EVENT_ALL;
    g_outerscreen = 0u;
    g_memlog_entries = 0u;

    g_hb_enabled = 0u;
    g_hb_clock_ticks = 0u;
    g_hb_send_ticks = CLUSNET_HEART_BEAT_SEND_TICKS;
    g_hb_if_lost_ticks = CLUSNET_INTERFACE_LOST_HEART_BEAT_TICKS;
    g_hb_node_lost_ticks = CLUSNET_NODE_LOST_HEART_BEAT_TICKS;
    g_hb_tx_count = 0u;

    g_event_head = 0u;
    g_event_tail = 0u;
    g_event_count = 0u;
    g_last_event_epoch = 0u;
    g_last_event_type = 0u;
    g_last_event_node = 0u;
    g_last_event_net = 0u;

    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_shutdown")))
u32 clusnet_shutdown(void) {
    g_hb_enabled = 0u;
    g_cn_state = CN_STATE_SHUTDOWN;
    zero_bytes((u8 *)g_nodes, sizeof(g_nodes));
    zero_bytes((u8 *)g_networks, sizeof(g_networks));
    zero_bytes((u8 *)g_ifs, sizeof(g_ifs));
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_state")))
u32 clusnet_get_state(void) {
    return g_cn_state;
}

__attribute__((export_name("clusnet_get_pkt_buf_ptr")))
u32 clusnet_get_pkt_buf_ptr(void) {
    return (u32)(uintptr_t)g_pkt_buf;
}

__attribute__((export_name("clusnet_get_pkt_buf_size")))
u32 clusnet_get_pkt_buf_size(void) {
    return PKT_BUF_SIZE;
}

/* -------------------------------------------------------------------------- */
/* Node management (clusnet/xport/cnpnode.c)                                  */
/* -------------------------------------------------------------------------- */

__attribute__((export_name("clusnet_register_node")))
u32 clusnet_register_node(u32 node_id) {
    u32 i;
    if (g_cn_state != CN_STATE_INITIALIZED) {
        return STATUS_DEVICE_NOT_READY;
    }
    if (!is_valid_node_id(node_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (find_node(node_id) != 0) {
        return STATUS_UNSUCCESSFUL;
    }
    for (i = 0u; i < MAX_NODES; i++) {
        if (!g_nodes[i].in_use) {
            zero_bytes((u8 *)&g_nodes[i], sizeof(cnp_node_t));
            g_nodes[i].in_use = 1u;
            g_nodes[i].id = node_id;
            g_nodes[i].comm_state = CLUSNET_NODE_COMM_OFFLINE;
            g_nodes[i].mm_state = CLUSNET_NODE_MM_NOT_CONFIGURED;
            if (node_id == g_local_node_id) {
                g_nodes[i].flags |= CNP_NODE_FLAG_LOCAL;
            }
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

__attribute__((export_name("clusnet_deregister_node")))
u32 clusnet_deregister_node(u32 node_id) {
    cnp_node_t *node = find_node(node_id);
    u32 i;
    if (node == 0) {
        return STATUS_CLUSTER_NODE_NOT_FOUND;
    }
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].node_id == node_id) {
            g_ifs[i].in_use = 0u;
        }
    }
    node->flags |= CNP_NODE_FLAG_DELETING;
    node->in_use = 0u;
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_online_node_comm")))
u32 clusnet_online_node_comm(u32 node_id) {
    cnp_node_t *node = find_node(node_id);
    u32 i;
    if (node == 0) {
        return STATUS_CLUSTER_NODE_NOT_FOUND;
    }
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].node_id == node_id) {
            cnp_network_t *net = find_network(g_ifs[i].network_id);
            if (net != 0 && net->state == CLUSNET_NETWORK_ONLINE) {
                if (g_ifs[i].state == CLUSNET_IF_OFFLINE) {
                    g_ifs[i].state = CLUSNET_IF_ONLINE_PENDING;
                }
            }
        }
    }
    node->node_down_issued = 0u;
    node->missed_hbs = 0u;
    reevaluate_node_comm_state(node);
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_offline_node_comm")))
u32 clusnet_offline_node_comm(u32 node_id) {
    cnp_node_t *node = find_node(node_id);
    u32 i;
    if (node == 0) {
        return STATUS_CLUSTER_NODE_NOT_FOUND;
    }
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].node_id == node_id) {
            g_ifs[i].state = CLUSNET_IF_OFFLINE;
            g_ifs[i].missed_hbs = 0u;
        }
    }
    node->comm_state = CLUSNET_NODE_COMM_OFFLINE;
    node->flags |= CNP_NODE_FLAG_UNREACHABLE;
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_node_comm_state")))
u32 clusnet_get_node_comm_state(u32 node_id) {
    cnp_node_t *node = find_node(node_id);
    if (node == 0) {
        return 0xFFFFFFFFu;
    }
    return node->comm_state;
}

__attribute__((export_name("clusnet_set_node_mm_state")))
u32 clusnet_set_node_mm_state(u32 node_id, u32 mm_state) {
    cnp_node_t *node = find_node(node_id);
    if (node == 0) {
        return STATUS_CLUSTER_NODE_NOT_FOUND;
    }
    if (mm_state >= CLUSNET_NODE_MM_LAST_ENTRY) {
        return STATUS_INVALID_PARAMETER;
    }
    node->mm_state = mm_state;
    if (mm_state == CLUSNET_NODE_MM_ALIVE) {
        node->node_down_issued = 0u;
        node->missed_hbs = 0u;
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_node_mm_state")))
u32 clusnet_get_node_mm_state(u32 node_id) {
    cnp_node_t *node = find_node(node_id);
    if (node == 0) {
        return 0xFFFFFFFFu;
    }
    return node->mm_state;
}

__attribute__((export_name("clusnet_get_node_missed_hbs")))
u32 clusnet_get_node_missed_hbs(u32 node_id) {
    cnp_node_t *node = find_node(node_id);
    if (node == 0) {
        return 0xFFFFFFFFu;
    }
    return node->missed_hbs;
}

__attribute__((export_name("clusnet_get_node_poison_count")))
u32 clusnet_get_node_poison_count(u32 node_id) {
    cnp_node_t *node = find_node(node_id);
    if (node == 0) {
        return 0xFFFFFFFFu;
    }
    return node->poison_sent_count;
}

/* -------------------------------------------------------------------------- */
/* Network management (clusnet/xport/cnpnet.c)                                */
/* -------------------------------------------------------------------------- */

__attribute__((export_name("clusnet_register_network")))
u32 clusnet_register_network(u32 net_id, u32 priority, u32 restricted) {
    u32 i;
    if (g_cn_state != CN_STATE_INITIALIZED) {
        return STATUS_DEVICE_NOT_READY;
    }
    if (!is_valid_network_id(net_id) || priority == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (find_network(net_id) != 0) {
        return STATUS_UNSUCCESSFUL;
    }
    for (i = 0u; i < MAX_NETWORKS; i++) {
        if (!g_networks[i].in_use) {
            zero_bytes((u8 *)&g_networks[i], sizeof(cnp_network_t));
            g_networks[i].in_use = 1u;
            g_networks[i].id = net_id;
            g_networks[i].state = CLUSNET_NETWORK_OFFLINE;
            g_networks[i].priority = priority;
            if (restricted != 0u) {
                g_networks[i].flags |= CNP_NET_FLAG_RESTRICTED;
            }
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

__attribute__((export_name("clusnet_deregister_network")))
u32 clusnet_deregister_network(u32 net_id) {
    cnp_network_t *net = find_network(net_id);
    u32 i;
    if (net == 0) {
        return STATUS_CLUSTER_NET_NOT_FOUND;
    }
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].network_id == net_id) {
            g_ifs[i].in_use = 0u;
        }
    }
    net->flags |= CNP_NET_FLAG_DELETING;
    net->in_use = 0u;
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_online_network")))
u32 clusnet_online_network(u32 net_id) {
    cnp_network_t *net = find_network(net_id);
    u32 i;
    if (net == 0) {
        return STATUS_CLUSTER_NET_NOT_FOUND;
    }
    net->state = CLUSNET_NETWORK_ONLINE;
    net->flags &= ~CNP_NET_FLAG_LOCALDISCONN;
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].network_id == net_id) {
            if (g_ifs[i].state == CLUSNET_IF_OFFLINE) {
                g_ifs[i].state = CLUSNET_IF_ONLINE_PENDING;
            }
        }
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_offline_network")))
u32 clusnet_offline_network(u32 net_id) {
    cnp_network_t *net = find_network(net_id);
    u32 i;
    if (net == 0) {
        return STATUS_CLUSTER_NET_NOT_FOUND;
    }
    net->state = CLUSNET_NETWORK_OFFLINE;
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].network_id == net_id) {
            cnp_node_t *node = find_node(g_ifs[i].node_id);
            g_ifs[i].state = CLUSNET_IF_OFFLINE;
            if (node != 0) {
                reevaluate_node_comm_state(node);
            }
        }
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_set_network_flags")))
u32 clusnet_set_network_flags(u32 net_id, u32 flags_mask, u32 set_bits) {
    cnp_network_t *net = find_network(net_id);
    if (net == 0) {
        return STATUS_CLUSTER_NET_NOT_FOUND;
    }
    if (set_bits != 0u) {
        net->flags |= flags_mask;
    } else {
        net->flags &= ~flags_mask;
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_network_state")))
u32 clusnet_get_network_state(u32 net_id) {
    cnp_network_t *net = find_network(net_id);
    if (net == 0) {
        return 0xFFFFFFFFu;
    }
    return net->state;
}

__attribute__((export_name("clusnet_get_network_priority")))
u32 clusnet_get_network_priority(u32 net_id) {
    cnp_network_t *net = find_network(net_id);
    if (net == 0) {
        return 0u;
    }
    return net->priority;
}

__attribute__((export_name("clusnet_set_network_priority")))
u32 clusnet_set_network_priority(u32 net_id, u32 priority) {
    cnp_network_t *net = find_network(net_id);
    u32 i;
    if (net == 0) {
        return STATUS_CLUSTER_NET_NOT_FOUND;
    }
    if (priority == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    net->priority = priority;
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].network_id == net_id &&
            (g_ifs[i].flags & CNP_IF_FLAG_USE_NET_PRIORITY) != 0u) {
            g_ifs[i].priority = priority;
        }
    }
    return STATUS_SUCCESS;
}

/* -------------------------------------------------------------------------- */
/* Interface management (clusnet/xport/cnpif.c)                               */
/* -------------------------------------------------------------------------- */

__attribute__((export_name("clusnet_register_interface")))
u32 clusnet_register_interface(u32 node_id, u32 net_id, u32 priority) {
    cnp_node_t *node = find_node(node_id);
    cnp_network_t *net = find_network(net_id);
    u32 i;
    if (node == 0) {
        return STATUS_CLUSTER_NODE_NOT_FOUND;
    }
    if (net == 0) {
        return STATUS_CLUSTER_NET_NOT_FOUND;
    }
    if (find_interface(node_id, net_id) != 0) {
        return STATUS_UNSUCCESSFUL;
    }
    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (!g_ifs[i].in_use) {
            zero_bytes((u8 *)&g_ifs[i], sizeof(cnp_interface_t));
            g_ifs[i].in_use = 1u;
            g_ifs[i].node_id = node_id;
            g_ifs[i].network_id = net_id;
            if (priority == 0u) {
                g_ifs[i].priority = net->priority;
                g_ifs[i].flags |= CNP_IF_FLAG_USE_NET_PRIORITY;
            } else {
                g_ifs[i].priority = priority;
            }
            if (net->state == CLUSNET_NETWORK_ONLINE) {
                g_ifs[i].state = CLUSNET_IF_ONLINE_PENDING;
            } else {
                g_ifs[i].state = CLUSNET_IF_OFFLINE;
            }
            g_ifs[i].mcast_discover_count = CNP_IF_MCAST_DISCOVERY;
            reevaluate_node_comm_state(node);
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

__attribute__((export_name("clusnet_deregister_interface")))
u32 clusnet_deregister_interface(u32 node_id, u32 net_id) {
    cnp_interface_t *iface = find_interface(node_id, net_id);
    cnp_node_t *node = find_node(node_id);
    if (iface == 0) {
        return STATUS_CLUSTER_NETIF_NOT_FOUND;
    }
    iface->in_use = 0u;
    if (node != 0) {
        reevaluate_node_comm_state(node);
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_interface_state")))
u32 clusnet_get_interface_state(u32 node_id, u32 net_id) {
    cnp_interface_t *iface = find_interface(node_id, net_id);
    if (iface == 0) {
        return 0xFFFFFFFFu;
    }
    return iface->state;
}

__attribute__((export_name("clusnet_set_interface_state")))
u32 clusnet_set_interface_state(u32 node_id, u32 net_id, u32 state) {
    cnp_interface_t *iface = find_interface(node_id, net_id);
    cnp_node_t *node = find_node(node_id);
    if (iface == 0) {
        return STATUS_CLUSTER_NETIF_NOT_FOUND;
    }
    if (state > CLUSNET_IF_ONLINE) {
        return STATUS_INVALID_PARAMETER;
    }
    iface->state = state;
    if (node != 0) {
        reevaluate_node_comm_state(node);
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_interface_missed_hbs")))
u32 clusnet_get_interface_missed_hbs(u32 node_id, u32 net_id) {
    cnp_interface_t *iface = find_interface(node_id, net_id);
    if (iface == 0) {
        return 0xFFFFFFFFu;
    }
    return iface->missed_hbs;
}

/*
 * Selects best interface for destination node following cnpdef.h ranking:
 * higher CLUSNET_INTERFACE_STATE wins; ties broken by numerically lower priority.
 * Returns network_id or CLUSTER_INVALID_NETWORK_ID if none eligible.
 */
__attribute__((export_name("clusnet_select_best_network")))
u32 clusnet_select_best_network(u32 dest_node_id) {
    u32 i;
    u32 best_net = CLUSTER_INVALID_NETWORK_ID;
    u32 best_state = 0u;
    u32 best_prio = 0xFFFFFFFFu;
    u32 found = 0u;

    for (i = 0u; i < MAX_INTERFACES; i++) {
        if (g_ifs[i].in_use && g_ifs[i].node_id == dest_node_id &&
            g_ifs[i].state >= CLUSNET_IF_ONLINE_PENDING) {
            if (!found ||
                g_ifs[i].state > best_state ||
                (g_ifs[i].state == best_state && g_ifs[i].priority < best_prio)) {
                found = 1u;
                best_state = g_ifs[i].state;
                best_prio = g_ifs[i].priority;
                best_net = g_ifs[i].network_id;
            }
        }
    }
    return best_net;
}

/* -------------------------------------------------------------------------- */
/* Heartbeat state machine (clusnet/xport/chbeat.c)                           */
/* -------------------------------------------------------------------------- */

__attribute__((export_name("clusnet_set_outerscreen")))
u32 clusnet_set_outerscreen(u32 screen) {
    g_outerscreen = screen;
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_outerscreen")))
u32 clusnet_get_outerscreen(void) {
    return g_outerscreen;
}

__attribute__((export_name("clusnet_hb_start")))
u32 clusnet_hb_start(void) {
    if (g_cn_state != CN_STATE_INITIALIZED) {
        return STATUS_DEVICE_NOT_READY;
    }
    g_hb_enabled = 1u;
    g_hb_clock_ticks = 0u;
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_hb_stop")))
u32 clusnet_hb_stop(void) {
    g_hb_enabled = 0u;
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_hb_get_period_ms")))
u32 clusnet_hb_get_period_ms(void) {
    return HEART_BEAT_PERIOD_MS;
}

__attribute__((export_name("clusnet_hb_get_tx_count")))
u32 clusnet_hb_get_tx_count(void) {
    return g_hb_tx_count;
}

__attribute__((export_name("clusnet_hb_configure")))
u32 clusnet_hb_configure(u32 send_ticks, u32 if_lost_ticks, u32 node_lost_ticks) {
    if (send_ticks == 0u || if_lost_ticks == 0u || node_lost_ticks == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    g_hb_send_ticks = send_ticks;
    g_hb_if_lost_ticks = if_lost_ticks;
    g_hb_node_lost_ticks = node_lost_ticks;
    return STATUS_SUCCESS;
}

/*
 * Advances the heartbeat DPC by one HEART_BEAT_PERIOD_MS (600 ms) tick.
 * Mirrors CnpHeartBeatDpc / CnpWalkNodesToSendHeartBeats /
 * CnpWalkNodesToCheckForHeartBeats / CnpCheckForHBs in chbeat.c.
 */
__attribute__((export_name("clusnet_hb_tick")))
u32 clusnet_hb_tick(void) {
    u32 n, i;
    u32 check_phase;
    u32 send_phase;

    if (!g_hb_enabled) {
        return 0u;
    }

    g_hb_clock_ticks++;
    send_phase = ((g_hb_clock_ticks % g_hb_send_ticks) == 0u) ? 1u : 0u;
    /* Check phase occurs on the tick immediately before sending HBs */
    check_phase = (((g_hb_clock_ticks + 1u) % g_hb_send_ticks) == 0u) ? 1u : 0u;

    if (check_phase) {
        for (n = 0u; n < MAX_NODES; n++) {
            cnp_node_t *node = &g_nodes[n];
            if (!node->in_use || node->id == g_local_node_id) {
                continue;
            }
            if (node->mm_state != CLUSNET_NODE_MM_ALIVE) {
                continue;
            }

            node->hb_was_missed = 1u;

            for (i = 0u; i < MAX_INTERFACES; i++) {
                cnp_interface_t *iface = &g_ifs[i];
                cnp_network_t *net;
                if (!iface->in_use || iface->node_id != node->id) {
                    continue;
                }
                net = find_network(iface->network_id);
                if (net == 0) {
                    continue;
                }
                if (iface->state < CLUSNET_IF_UNREACHABLE ||
                    (net->flags & CNP_NET_FLAG_LOCALDISCONN) != 0u) {
                    continue;
                }

                iface->missed_hbs++;

                if (iface->missed_hbs == 1u) {
                    if ((net->flags & CNP_NET_FLAG_RESTRICTED) == 0u) {
                        node->hb_was_missed = 0u;
                    }
                } else if (iface->missed_hbs >= g_hb_if_lost_ticks &&
                           iface->state >= CLUSNET_IF_ONLINE_PENDING) {
                    iface->state = CLUSNET_IF_UNREACHABLE;
                    reevaluate_node_comm_state(node);
                    issue_event(CLUSNET_EVENT_NET_IF_UNREACHABLE, node->id, net->id);
                }
            }

            if (node->hb_was_missed) {
                node->missed_hbs++;
                if ((node->mm_state == CLUSNET_NODE_MM_ALIVE ||
                     node->mm_state == CLUSNET_NODE_MM_JOINING) &&
                    node->missed_hbs >= g_hb_node_lost_ticks &&
                    !node->node_down_issued) {
                    node->node_down_issued = 1u;
                    issue_event(CLUSNET_EVENT_NODE_DOWN, node->id, 0u);
                }
            }
        }
    }

    if (send_phase) {
        for (n = 0u; n < MAX_NODES; n++) {
            cnp_node_t *node = &g_nodes[n];
            if (!node->in_use || node->id == g_local_node_id) {
                continue;
            }
            if (node->mm_state != CLUSNET_NODE_MM_ALIVE) {
                continue;
            }
            for (i = 0u; i < MAX_INTERFACES; i++) {
                cnp_interface_t *iface = &g_ifs[i];
                cnp_network_t *net;
                if (!iface->in_use || iface->node_id != node->id) {
                    continue;
                }
                if (iface->state < CLUSNET_IF_UNREACHABLE) {
                    continue;
                }
                net = find_network(iface->network_id);
                if (net == 0) {
                    continue;
                }
                iface->seq_to_send++;
                g_hb_tx_count++;

                if ((net->flags & CNP_NET_FLAG_MULTICAST) != 0u) {
                    if ((iface->flags & CNP_IF_FLAG_RECVD_MULTICAST) == 0u) {
                        if (iface->mcast_discover_count > 0u) {
                            iface->mcast_discover_count--;
                            if (iface->mcast_discover_count == 0u) {
                                iface->mcast_rediscovery_countdown = CNP_IF_MCAST_REDISCOVERY;
                            }
                        } else if (iface->mcast_rediscovery_countdown > 0u) {
                            iface->mcast_rediscovery_countdown--;
                            if (iface->mcast_rediscovery_countdown == 0u) {
                                iface->mcast_discover_count = CNP_IF_MCAST_DISCOVERY;
                            }
                        }
                    }
                }
            }
        }
    }

    return g_hb_clock_ticks;
}

/*
 * Processes a received heartbeat message.
 * Mirrors CnpReceiveHeartBeatMessage in clusnet/xport/chbeat.c.
 */
__attribute__((export_name("clusnet_hb_receive")))
u32 clusnet_hb_receive(u32 net_id, u32 src_node_id, u32 seq_num, u32 ack_num, u32 multicast) {
    cnp_node_t *node;
    cnp_network_t *net;
    cnp_interface_t *iface;

    if (!is_node_in_screen(g_outerscreen, g_local_node_id)) {
        return HB_RECV_NOT_MEMBER;
    }

    node = find_node(src_node_id);
    if (node == 0) {
        return HB_RECV_UNKNOWN_NODE;
    }

    net = find_network(net_id);
    iface = find_interface(src_node_id, net_id);
    if (net == 0 || iface == 0) {
        return HB_RECV_UNKNOWN_IF;
    }

    if (!is_node_in_screen(g_outerscreen, src_node_id)) {
        if ((net->flags & CNP_NET_FLAG_RESTRICTED) == 0u) {
            node->poison_sent_count++;
        }
        return HB_RECV_BANISHED_POISONED;
    }

    if (multicast != 0u) {
        if ((iface->flags & CNP_IF_FLAG_RECVD_MULTICAST) == 0u) {
            iface->flags |= CNP_IF_FLAG_RECVD_MULTICAST;
            net->mcast_reachable_mask |= node_screen_bit(src_node_id);
            issue_event(CLUSNET_EVENT_MULTICAST_SET, src_node_id, net_id);
        }
        iface->mcast_discover_count = 0u;
        iface->mcast_rediscovery_countdown = 0u;
    }

    /* Replay guard (chbeat.c) */
    if (seq_num <= iface->last_seq_recv) {
        return HB_RECV_STALE_SEQ;
    }
    iface->last_seq_recv = seq_num;

    /* One-way link guard (chbeat.c): reject if more than 2 behind */
    if ((iface->seq_to_send - ack_num) > 2u) {
        if ((iface->flags & CNP_IF_FLAG_RECVD_MULTICAST) != 0u) {
            iface->flags &= ~CNP_IF_FLAG_RECVD_MULTICAST;
            iface->mcast_discover_count = CNP_IF_MCAST_DISCOVERY;
            net->mcast_reachable_mask &= ~node_screen_bit(src_node_id);
            issue_event(CLUSNET_EVENT_MULTICAST_SET, src_node_id, net_id);
        }
        return HB_RECV_STALE_ACK;
    }

    iface->missed_hbs = 0u;
    if ((net->flags & CNP_NET_FLAG_RESTRICTED) == 0u) {
        node->missed_hbs = 0u;
    }

    if ((net->flags & CNP_NET_FLAG_LOCALDISCONN) != 0u) {
        net->flags &= ~CNP_NET_FLAG_LOCALDISCONN;
    }

    if (iface->state == CLUSNET_IF_ONLINE_PENDING ||
        iface->state == CLUSNET_IF_UNREACHABLE) {
        iface->state = CLUSNET_IF_ONLINE;
        reevaluate_node_comm_state(node);
        issue_event(CLUSNET_EVENT_NET_INTERFACE_UP, src_node_id, net_id);
    }

    return HB_RECV_OK;
}

__attribute__((export_name("clusnet_get_if_seq_to_send")))
u32 clusnet_get_if_seq_to_send(u32 node_id, u32 net_id) {
    cnp_interface_t *iface = find_interface(node_id, net_id);
    return (iface != 0) ? iface->seq_to_send : 0u;
}

__attribute__((export_name("clusnet_get_if_last_seq_recv")))
u32 clusnet_get_if_last_seq_recv(u32 node_id, u32 net_id) {
    cnp_interface_t *iface = find_interface(node_id, net_id);
    return (iface != 0) ? iface->last_seq_recv : 0u;
}

/* -------------------------------------------------------------------------- */
/* CDP & CNP packet header serialization and validation (cxp.h, cdpsend.c,    */
/* cdprecv.c)                                                                 */
/* -------------------------------------------------------------------------- */

/*
 * Computes an Internet-style 16-bit ones-complement checksum over g_pkt_buf.
 */
static u16 compute_checksum(const u8 *buf, u32 len) {
    u32 sum = 0u;
    u32 i = 0u;
    while (i + 1u < len) {
        sum += (u32)buf[i] | ((u32)buf[i + 1u] << 8);
        i += 2u;
    }
    if (i < len) {
        sum += (u32)buf[i];
    }
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (u16)(~sum & 0xFFFFu);
}

/*
 * Serializes a CDP_HEADER (8 bytes, cxp.h) into g_pkt_buf[offset..offset+8].
 * Mirrors CxSendDatagram in clusnet/xport/cdpsend.c.
 */
__attribute__((export_name("clusnet_cdp_serialize_header")))
u32 clusnet_cdp_serialize_header(u32 offset, u32 src_port, u32 dst_port, u32 payload_len, u32 with_checksum) {
    u16 csum = 0u;
    if (offset + CDP_HEADER_SIZE > PKT_BUF_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (src_port == 0u || dst_port == 0u || src_port > 0xFFFFu || dst_port > 0xFFFFu) {
        return STATUS_INVALID_PARAMETER;
    }
    if (payload_len > (MAX_UDP_SEND_SIZE - CNP_HEADER_SIZE - CDP_HEADER_SIZE)) {
        return STATUS_INVALID_PARAMETER;
    }

    write_le16(&g_pkt_buf[offset + 0u], (u16)src_port);
    write_le16(&g_pkt_buf[offset + 2u], (u16)dst_port);
    write_le16(&g_pkt_buf[offset + 4u], (u16)payload_len);
    write_le16(&g_pkt_buf[offset + 6u], 0u);

    if (with_checksum != 0u) {
        u32 total_len = CDP_HEADER_SIZE + payload_len;
        if (offset + total_len > PKT_BUF_SIZE) {
            total_len = CDP_HEADER_SIZE;
        }
        csum = compute_checksum(&g_pkt_buf[offset], total_len);
        write_le16(&g_pkt_buf[offset + 6u], csum);
    }
    return CDP_HEADER_SIZE;
}

/*
 * Validates a CDP_HEADER at g_pkt_buf[offset] against bytes_available.
 * Mirrors CdpReceivePacketHandler in clusnet/xport/cdprecv.c:
 *   header->PayloadLength == (BytesAvailable - sizeof(CDP_HEADER)).
 * Returns 1 on valid, 0 on invalid.
 */
__attribute__((export_name("clusnet_cdp_validate_header")))
u32 clusnet_cdp_validate_header(u32 offset, u32 bytes_available) {
    u16 src_port;
    u16 dst_port;
    u16 payload_len;

    if (offset + CDP_HEADER_SIZE > PKT_BUF_SIZE || bytes_available < CDP_HEADER_SIZE) {
        return 0u;
    }
    src_port = read_le16(&g_pkt_buf[offset + 0u]);
    dst_port = read_le16(&g_pkt_buf[offset + 2u]);
    payload_len = read_le16(&g_pkt_buf[offset + 4u]);

    if (src_port == 0u || dst_port == 0u) {
        return 0u;
    }
    if ((u32)payload_len != (bytes_available - CDP_HEADER_SIZE)) {
        return 0u;
    }
    return 1u;
}

__attribute__((export_name("clusnet_cdp_get_src_port")))
u32 clusnet_cdp_get_src_port(u32 offset) {
    if (offset + CDP_HEADER_SIZE > PKT_BUF_SIZE) {
        return 0u;
    }
    return (u32)read_le16(&g_pkt_buf[offset + 0u]);
}

__attribute__((export_name("clusnet_cdp_get_dst_port")))
u32 clusnet_cdp_get_dst_port(u32 offset) {
    if (offset + CDP_HEADER_SIZE > PKT_BUF_SIZE) {
        return 0u;
    }
    return (u32)read_le16(&g_pkt_buf[offset + 2u]);
}

__attribute__((export_name("clusnet_cdp_get_payload_len")))
u32 clusnet_cdp_get_payload_len(u32 offset) {
    if (offset + CDP_HEADER_SIZE > PKT_BUF_SIZE) {
        return 0u;
    }
    return (u32)read_le16(&g_pkt_buf[offset + 4u]);
}

__attribute__((export_name("clusnet_cdp_get_checksum")))
u32 clusnet_cdp_get_checksum(u32 offset) {
    if (offset + CDP_HEADER_SIZE > PKT_BUF_SIZE) {
        return 0u;
    }
    return (u32)read_le16(&g_pkt_buf[offset + 6u]);
}

/*
 * Serializes a CNP_HEADER (12 bytes, cxp.h) into g_pkt_buf[offset..offset+12].
 */
__attribute__((export_name("clusnet_cnp_serialize_header")))
u32 clusnet_cnp_serialize_header(u32 offset, u32 version, u32 next_header, u32 payload_len, u32 src_node, u32 dst_node) {
    if (offset + CNP_HEADER_SIZE > PKT_BUF_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (version != CNP_VERSION_1 && version != CNP_VERSION_2) {
        return STATUS_INVALID_PARAMETER;
    }
    if (next_header != PROTOCOL_CCMP && next_header != PROTOCOL_CDP) {
        return STATUS_INVALID_PARAMETER;
    }
    if (payload_len > 0xFFFFu) {
        return STATUS_INVALID_PARAMETER;
    }
    g_pkt_buf[offset + 0u] = (u8)version;
    g_pkt_buf[offset + 1u] = (u8)next_header;
    write_le16(&g_pkt_buf[offset + 2u], (u16)payload_len);
    write_le32(&g_pkt_buf[offset + 4u], src_node);
    write_le32(&g_pkt_buf[offset + 8u], dst_node);
    return CNP_HEADER_SIZE;
}

__attribute__((export_name("clusnet_cnp_validate_header")))
u32 clusnet_cnp_validate_header(u32 offset, u32 bytes_available) {
    u8 ver;
    u8 next;
    u16 payload_len;
    if (offset + CNP_HEADER_SIZE > PKT_BUF_SIZE || bytes_available < CNP_HEADER_SIZE) {
        return 0u;
    }
    ver = g_pkt_buf[offset + 0u];
    next = g_pkt_buf[offset + 1u];
    payload_len = read_le16(&g_pkt_buf[offset + 2u]);
    if (ver != CNP_VERSION_1 && ver != CNP_VERSION_2) {
        return 0u;
    }
    if (next != PROTOCOL_CCMP && next != PROTOCOL_CDP) {
        return 0u;
    }
    if ((u32)payload_len != (bytes_available - CNP_HEADER_SIZE)) {
        return 0u;
    }
    return 1u;
}

__attribute__((export_name("clusnet_cnp_get_src_node")))
u32 clusnet_cnp_get_src_node(u32 offset) {
    if (offset + CNP_HEADER_SIZE > PKT_BUF_SIZE) {
        return CLUSTER_INVALID_NODE_ID;
    }
    return read_le32(&g_pkt_buf[offset + 4u]);
}

__attribute__((export_name("clusnet_cnp_get_dst_node")))
u32 clusnet_cnp_get_dst_node(u32 offset) {
    if (offset + CNP_HEADER_SIZE > PKT_BUF_SIZE) {
        return CLUSTER_INVALID_NODE_ID;
    }
    return read_le32(&g_pkt_buf[offset + 8u]);
}

/* Address object table hash from cxp.h: port % CX_ADDROBJ_TABLE_SIZE (7) */
__attribute__((export_name("clusnet_addrobj_hash")))
u32 clusnet_addrobj_hash(u32 port) {
    return port % CX_ADDROBJ_TABLE_SIZE;
}

/* -------------------------------------------------------------------------- */
/* IOCTL & event queue helpers (ntddcnet.h, driver/event.c)                   */
/* -------------------------------------------------------------------------- */

__attribute__((export_name("clusnet_ioctl_code")))
u32 clusnet_ioctl_code(u32 ioctl) {
    return CLUSNET_IOCTL_CODE(ioctl);
}

__attribute__((export_name("clusnet_ioctl_class")))
u32 clusnet_ioctl_class(u32 ioctl) {
    u32 code = CLUSNET_IOCTL_CODE(ioctl);
    if (code >= CLUSNET_MIN_NTE_IOCTL && code <= CLUSNET_MAX_NTE_IOCTL) {
        return IOCTL_CLASS_NTE;
    }
    if (code <= CLUSNET_MAX_GENERAL_IOCTL) {
        return IOCTL_CLASS_GENERAL;
    }
    if (code >= CLUSNET_MIN_CX_IOCTL && code <= CLUSNET_MAX_CX_IOCTL) {
        return IOCTL_CLASS_TRANSPORT;
    }
    return IOCTL_CLASS_UNKNOWN;
}

__attribute__((export_name("clusnet_set_event_mask")))
u32 clusnet_set_event_mask(u32 mask) {
    g_event_mask = mask;
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_event_mask")))
u32 clusnet_get_event_mask(void) {
    return g_event_mask;
}

__attribute__((export_name("clusnet_get_event_count")))
u32 clusnet_get_event_count(void) {
    return g_event_count;
}

__attribute__((export_name("clusnet_pop_next_event")))
u32 clusnet_pop_next_event(void) {
    cnp_event_t *ev;
    if (g_event_count == 0u) {
        g_last_event_epoch = 0u;
        g_last_event_type = CLUSNET_EVENT_NONE;
        g_last_event_node = 0u;
        g_last_event_net = 0u;
        return STATUS_NO_MORE_ENTRIES;
    }
    ev = &g_events[g_event_head];
    g_last_event_epoch = ev->epoch;
    g_last_event_type = ev->event_type;
    g_last_event_node = ev->node_id;
    g_last_event_net = ev->network_id;
    g_event_head = (g_event_head + 1u) % MAX_EVENTS;
    g_event_count--;
    return STATUS_SUCCESS;
}

__attribute__((export_name("clusnet_get_last_event_epoch")))
u32 clusnet_get_last_event_epoch(void) { return g_last_event_epoch; }

__attribute__((export_name("clusnet_get_last_event_type")))
u32 clusnet_get_last_event_type(void) { return g_last_event_type; }

__attribute__((export_name("clusnet_get_last_event_node")))
u32 clusnet_get_last_event_node(void) { return g_last_event_node; }

__attribute__((export_name("clusnet_get_last_event_net")))
u32 clusnet_get_last_event_net(void) { return g_last_event_net; }

__attribute__((export_name("clusnet_dispatch_ioctl")))
u32 clusnet_dispatch_ioctl(u32 ioctl, u32 arg0, u32 arg1, u32 arg2) {
    switch (ioctl) {
        case IOCTL_CLUSNET_INITIALIZE:
            return clusnet_initialize(arg0, arg1);
        case IOCTL_CLUSNET_SHUTDOWN:
            return clusnet_shutdown();
        case IOCTL_CLUSNET_SET_EVENT_MASK:
            return clusnet_set_event_mask(arg0);
        case IOCTL_CLUSNET_GET_NEXT_EVENT:
            return clusnet_pop_next_event();
        case IOCTL_CLUSNET_HALT:
            g_hb_enabled = 0u;
            issue_event(CLUSNET_EVENT_HALT, g_local_node_id, 0u);
            return STATUS_SUCCESS;
        case IOCTL_CLUSNET_SET_MEMORY_LOGGING:
            g_memlog_entries = arg0;
            return STATUS_SUCCESS;
        case IOCTL_CX_REGISTER_NODE:
            return clusnet_register_node(arg0);
        case IOCTL_CX_DEREGISTER_NODE:
            return clusnet_deregister_node(arg0);
        case IOCTL_CX_REGISTER_NETWORK:
            return clusnet_register_network(arg0, arg1, arg2);
        case IOCTL_CX_DEREGISTER_NETWORK:
            return clusnet_deregister_network(arg0);
        case IOCTL_CX_REGISTER_INTERFACE:
            return clusnet_register_interface(arg0, arg1, arg2);
        case IOCTL_CX_DEREGISTER_INTERFACE:
            return clusnet_deregister_interface(arg0, arg1);
        case IOCTL_CX_ONLINE_NODE_COMM:
            return clusnet_online_node_comm(arg0);
        case IOCTL_CX_OFFLINE_NODE_COMM:
            return clusnet_offline_node_comm(arg0);
        case IOCTL_CX_ONLINE_NETWORK:
            return clusnet_online_network(arg0);
        case IOCTL_CX_OFFLINE_NETWORK:
            return clusnet_offline_network(arg0);
        case IOCTL_CX_SET_NETWORK_PRIORITY:
            return clusnet_set_network_priority(arg0, arg1);
        case IOCTL_CX_SET_NODE_MMSTATE:
            return clusnet_set_node_mm_state(arg0, arg1);
        case IOCTL_CX_SET_OUTERSCREEN:
            return clusnet_set_outerscreen(arg0);
        case IOCTL_CX_REGROUP_FINISHED:
            g_event_epoch = arg0;
            return STATUS_SUCCESS;
        case IOCTL_CX_SEND_POISON_PACKET: {
            cnp_node_t *node = find_node(arg0);
            if (node == 0) {
                return STATUS_CLUSTER_NODE_NOT_FOUND;
            }
            node->poison_sent_count++;
            issue_event(CLUSNET_EVENT_POISON_PACKET_RECEIVED, arg0, 0u);
            return STATUS_SUCCESS;
        }
        default:
            return STATUS_INVALID_DEVICE_REQUEST;
    }
}

__attribute__((export_name("clusnet_get_pool_tag")))
u32 clusnet_get_pool_tag(void) {
    return CN_POOL_TAG;
}

__attribute__((export_name("clusnet_get_memlog_entries")))
u32 clusnet_get_memlog_entries(void) {
    return g_memlog_entries;
}
