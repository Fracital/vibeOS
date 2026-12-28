/*
 * Standalone freestanding C -> WASM port of core NT 5.1 Ancillary Function
 * Driver (afd.sys) Winsock kernel subsystem.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   public/internal/net/inc/afd.h
 *   net/sockets/winsock2/wsp/afdsys/afdstr.h
 *   net/sockets/winsock2/wsp/afdsys/afdp.h
 *   net/sockets/winsock2/wsp/afdsys/afddata.h
 *   net/sockets/winsock2/wsp/afdsys/afddata.c
 *   net/sockets/winsock2/wsp/afdsys/afdprocs.h
 *   net/sockets/winsock2/wsp/afdsys/bind.c
 *   net/sockets/winsock2/wsp/afdsys/accept.c
 *
 * Freestanding rules:
 *   - uint32_t exported parameters only (no signext i8)
 *   - static state tables (well within 64 KiB wasm stack)
 *   - explicit byte/word loops (no memcpy/memset imports)
 *   - no 64-bit multiplies (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define AFDSYS_EXPORT __attribute__((used, visibility("default")))
#else
#define AFDSYS_EXPORT
#endif

/* --- NTSTATUS codes used by bind.c / accept.c / afd.h --- */
#define STATUS_SUCCESS                      0x00000000u
#define STATUS_PENDING                      0x00000103u
#define STATUS_INVALID_HANDLE               0xC0000008u
#define STATUS_INVALID_PARAMETER            0xC000000Du
#define STATUS_ACCESS_DENIED                0xC0000022u
#define STATUS_BUFFER_TOO_SMALL             0xC0000023u
#define STATUS_OBJECT_TYPE_MISMATCH         0xC0000024u
#define STATUS_INSUFFICIENT_RESOURCES       0xC000009Au
#define STATUS_INVALID_PARAMETER_12         0xC00000FAu
#define STATUS_CANCELLED                    0xC0000120u
#define STATUS_LOCAL_DISCONNECT             0xC000013Bu
#define STATUS_ADDRESS_ALREADY_EXISTS       0xC000020Au
#define STATUS_ADDRESS_ALREADY_ASSOCIATED   0xC0000238u

/* --- Device IOCTL encoding from public/internal/net/inc/afd.h --- */
#define FILE_DEVICE_NETWORK                 0x00000012u
#define FSCTL_AFD_BASE                      FILE_DEVICE_NETWORK
#define METHOD_BUFFERED                     0u
#define METHOD_IN_DIRECT                    1u
#define METHOD_OUT_DIRECT                   2u
#define METHOD_NEITHER                      3u

#define _AFD_CONTROL_CODE(request, method) \
    (((FSCTL_AFD_BASE) << 12) | (((uint32_t)(request)) << 2) | (uint32_t)(method))
#define _AFD_REQUEST(ioctl) \
    ((((uint32_t)(ioctl)) >> 2) & 0x03FFu)
#define _AFD_BASE(ioctl) \
    ((((uint32_t)(ioctl)) >> 12) & 0xFFFFFu)
#define _AFD_METHOD(ioctl) \
    (((uint32_t)(ioctl)) & 0x0003u)

/* --- AFD IOCTL function numbers (afd.h) --- */
#define AFD_BIND                            0u
#define AFD_CONNECT                         1u
#define AFD_START_LISTEN                    2u
#define AFD_WAIT_FOR_LISTEN                 3u
#define AFD_ACCEPT                          4u
#define AFD_RECEIVE                         5u
#define AFD_RECEIVE_DATAGRAM                6u
#define AFD_SEND                            7u
#define AFD_SEND_DATAGRAM                   8u
#define AFD_POLL                            9u
#define AFD_PARTIAL_DISCONNECT              10u
#define AFD_GET_ADDRESS                     11u
#define AFD_QUERY_RECEIVE_INFO              12u
#define AFD_QUERY_HANDLES                   13u
#define AFD_SET_INFORMATION                 14u
#define AFD_GET_REMOTE_ADDRESS              15u
#define AFD_GET_CONTEXT                     16u
#define AFD_SET_CONTEXT                     17u
#define AFD_SET_CONNECT_DATA                18u
#define AFD_SET_CONNECT_OPTIONS             19u
#define AFD_SET_DISCONNECT_DATA             20u
#define AFD_SET_DISCONNECT_OPTIONS          21u
#define AFD_GET_CONNECT_DATA                22u
#define AFD_GET_CONNECT_OPTIONS             23u
#define AFD_GET_DISCONNECT_DATA             24u
#define AFD_GET_DISCONNECT_OPTIONS          25u
#define AFD_SIZE_CONNECT_DATA               26u
#define AFD_SIZE_CONNECT_OPTIONS            27u
#define AFD_SIZE_DISCONNECT_DATA            28u
#define AFD_SIZE_DISCONNECT_OPTIONS         29u
#define AFD_GET_INFORMATION                 30u
#define AFD_TRANSMIT_FILE                   31u
#define AFD_SUPER_ACCEPT                    32u
#define AFD_EVENT_SELECT                    33u
#define AFD_ENUM_NETWORK_EVENTS             34u
#define AFD_DEFER_ACCEPT                    35u
#define AFD_WAIT_FOR_LISTEN_LIFO            36u
#define AFD_SET_QOS                         37u
#define AFD_GET_QOS                         38u
#define AFD_NO_OPERATION                    39u
#define AFD_VALIDATE_GROUP                  40u
#define AFD_GET_UNACCEPTED_CONNECT_DATA     41u
#define AFD_ROUTING_INTERFACE_QUERY         42u
#define AFD_ROUTING_INTERFACE_CHANGE        43u
#define AFD_ADDRESS_LIST_QUERY              44u
#define AFD_ADDRESS_LIST_CHANGE             45u
#define AFD_JOIN_LEAF                       46u
#define AFD_TRANSPORT_IOCTL                 47u
#define AFD_TRANSMIT_PACKETS                48u
#define AFD_SUPER_CONNECT                   49u
#define AFD_SUPER_DISCONNECT                50u
#define AFD_RECEIVE_MESSAGE                 51u
#define AFD_SWITCH_CEMENT_SAN               52u
#define AFD_SWITCH_SET_EVENTS               53u
#define AFD_SWITCH_RESET_EVENTS             54u
#define AFD_SWITCH_CONNECT_IND              55u
#define AFD_SWITCH_CMPL_ACCEPT              56u
#define AFD_SWITCH_CMPL_REQUEST             57u
#define AFD_SWITCH_CMPL_IO                  58u
#define AFD_SWITCH_REFRESH_ENDP             59u
#define AFD_SWITCH_GET_PHYSICAL_ADDR        60u
#define AFD_SWITCH_ACQUIRE_CTX              61u
#define AFD_SWITCH_TRANSFER_CTX             62u
#define AFD_SWITCH_GET_SERVICE_PID          63u
#define AFD_SWITCH_SET_SERVICE_PROCESS      64u
#define AFD_SWITCH_PROVIDER_CHANGE          65u
#define AFD_SWITCH_ADDRLIST_CHANGE          66u
#define AFD_NUM_IOCTLS                      67u

/* IOCTL categories returned by afdsys_ioctl_classify */
#define AFD_CAT_INVALID                     0u
#define AFD_CAT_ENDPOINT                    1u
#define AFD_CAT_DATA                        2u
#define AFD_CAT_POLL_EVENT                  3u
#define AFD_CAT_INFO_QOS                    4u
#define AFD_CAT_ADDRESS_ROUTE               5u
#define AFD_CAT_SAN                         6u
#define AFD_CAT_CONNECT_DATA                7u

/* --- Block types from afdstr.h --- */
#define AfdBlockTypeEndpoint                0xAFD0u
#define AfdBlockTypeDatagram                0xAFD1u
#define AfdBlockTypeVcConnecting            0xAFD2u
#define AfdBlockTypeVcListening             0xAFD4u
#define AfdBlockTypeVcBoth                  0xAFD6u
#define AfdBlockTypeConnection              0xAFD8u
#define AfdBlockTypeHelper                  0xAAFDu
#define AfdBlockTypeInvalidConnection       0xEAFDu
#define AfdBlockTypeInvalidEndpoint         0xCAFDu
#define AfdBlockTypeSanHelper               0x0AFDu
#define AfdBlockTypeSanEndpoint             0x1AFDu

/* --- Endpoint states from afdstr.h (non-zero for AFD_START_STATE_CHANGE) --- */
#define AfdEndpointStateOpen                1u
#define AfdEndpointStateBound               2u
#define AfdEndpointStateConnected           3u
#define AfdEndpointStateCleanup             4u
#define AfdEndpointStateClosing             5u
#define AfdEndpointStateTransmitClosing     6u
#define AfdEndpointStateInvalid             7u

/* --- Connection states from afdstr.h --- */
#define AfdConnectionStateFree              0u
#define AfdConnectionStateUnaccepted        1u
#define AfdConnectionStateReturned          2u
#define AfdConnectionStateConnected         3u
#define AfdConnectionStateClosing           4u

/* --- Endpoint flags from public/internal/net/inc/afd.h --- */
#define AFD_ENDPOINT_FLAG_CONNECTIONLESS    0x00000001u
#define AFD_ENDPOINT_FLAG_MESSAGEMODE       0x00000010u
#define AFD_ENDPOINT_FLAG_RAW               0x00000100u
#define AFD_ENDPOINT_FLAG_MULTIPOINT        0x00001000u
#define AFD_ENDPOINT_FLAG_CROOT             0x00010000u
#define AFD_ENDPOINT_FLAG_DROOT             0x00100000u
#define AFD_ENDPOINT_VALID_FLAGS            0x00111111u

/* --- Endpoint state flags matching AFD_ENDPOINT_STATE_FLAGS in afdstr.h --- */
#define AFD_EFLAG_LISTENING                 0x00000001u
#define AFD_EFLAG_DELAYED_ACCEPTANCE        0x00000002u
#define AFD_EFLAG_NON_BLOCKING              0x00000010u
#define AFD_EFLAG_INLINE                    0x00000100u
#define AFD_EFLAG_CLEANED_UP                0x00001000u
#define AFD_EFLAG_POLL_CALLED               0x00010000u
#define AFD_EFLAG_ROUTING_QUERY_REF         0x00100000u
#define AFD_EFLAG_ROUTING_QUERY_IPV6        0x00200000u
#define AFD_EFLAG_DISABLE_FAST_IO_SEND      0x01000000u
#define AFD_EFLAG_ENABLE_SEND_EVENT         0x02000000u
#define AFD_EFLAG_DISABLE_FAST_IO_RECV      0x10000000u

/* --- Bind share access modes from afd.h (used in bind.c) --- */
#define AFD_NORMALADDRUSE                   0u
#define AFD_REUSEADDRESS                    1u
#define AFD_WILDCARDADDRESS                 2u
#define AFD_EXCLUSIVEADDRUSE                3u

/* --- Partial disconnect flags from afd.h --- */
#define AFD_PARTIAL_DISCONNECT_SEND         0x01u
#define AFD_PARTIAL_DISCONNECT_RECEIVE      0x02u
#define AFD_ABORTIVE_DISCONNECT             0x04u
#define AFD_UNCONNECT_DATAGRAM              0x08u

/* --- Poll event bit definitions from afd.h --- */
#define AFD_POLL_RECEIVE_BIT                0u
#define AFD_POLL_RECEIVE                    (1u << AFD_POLL_RECEIVE_BIT)
#define AFD_POLL_RECEIVE_EXPEDITED_BIT      1u
#define AFD_POLL_RECEIVE_EXPEDITED          (1u << AFD_POLL_RECEIVE_EXPEDITED_BIT)
#define AFD_POLL_SEND_BIT                   2u
#define AFD_POLL_SEND                       (1u << AFD_POLL_SEND_BIT)
#define AFD_POLL_DISCONNECT_BIT             3u
#define AFD_POLL_DISCONNECT                 (1u << AFD_POLL_DISCONNECT_BIT)
#define AFD_POLL_ABORT_BIT                  4u
#define AFD_POLL_ABORT                      (1u << AFD_POLL_ABORT_BIT)
#define AFD_POLL_LOCAL_CLOSE_BIT            5u
#define AFD_POLL_LOCAL_CLOSE                (1u << AFD_POLL_LOCAL_CLOSE_BIT)
#define AFD_POLL_CONNECT_BIT                6u
#define AFD_POLL_CONNECT                    (1u << AFD_POLL_CONNECT_BIT)
#define AFD_POLL_ACCEPT_BIT                 7u
#define AFD_POLL_ACCEPT                     (1u << AFD_POLL_ACCEPT_BIT)
#define AFD_POLL_CONNECT_FAIL_BIT           8u
#define AFD_POLL_CONNECT_FAIL               (1u << AFD_POLL_CONNECT_FAIL_BIT)
#define AFD_POLL_QOS_BIT                    9u
#define AFD_POLL_QOS                        (1u << AFD_POLL_QOS_BIT)
#define AFD_POLL_GROUP_QOS_BIT              10u
#define AFD_POLL_GROUP_QOS                  (1u << AFD_POLL_GROUP_QOS_BIT)
#define AFD_POLL_ROUTING_IF_CHANGE_BIT      11u
#define AFD_POLL_ROUTING_IF_CHANGE          (1u << AFD_POLL_ROUTING_IF_CHANGE_BIT)
#define AFD_POLL_ADDRESS_LIST_CHANGE_BIT    12u
#define AFD_POLL_ADDRESS_LIST_CHANGE        (1u << AFD_POLL_ADDRESS_LIST_CHANGE_BIT)
#define AFD_NUM_POLL_EVENTS                 13u
#define AFD_POLL_ALL                        ((1u << AFD_NUM_POLL_EVENTS) - 1u)
#define AFD_POLL_SANCOUNTS_UPDATED          0x80000000u

/* --- Default buffer/window and backlog limits from afddata.h --- */
#define AFD_SM_DEFAULT_RECEIVE_WINDOW       4096u
#define AFD_MM_DEFAULT_RECEIVE_WINDOW       8192u
#define AFD_LM_DEFAULT_RECEIVE_WINDOW       8192u
#define AFD_SM_DEFAULT_SEND_WINDOW          4096u
#define AFD_MM_DEFAULT_SEND_WINDOW          8192u
#define AFD_LM_DEFAULT_SEND_WINDOW          8192u
#define AFD_DEFAULT_SMALL_BUFFER_SIZE       128u
#define AFD_DEFAULT_MEDIUM_BUFFER_SIZE      1504u
#define AFD_DEFAULT_BUFFER_MULTIPLIER       4u
#define AFD_FAST_SEND_DATAGRAM_THRESHOLD    1024u
#define AFD_TPACKETS_COPY_THRESHOLD         512u
#define AFD_DEFAULT_MAX_FAST_TRANSMIT       65536u
#define AFD_DEFAULT_MAX_FAST_COPY_TRANSMIT  128u
#define AFD_MAXIMUM_FREE_CONNECTIONS        32767u
#define AFD_MAXIMUM_BACKLOG_NTS             200u
#define AFD_MAXIMUM_BACKLOG_NTW             5u
#define AFD_MINIMUM_BACKLOG                 1u
#define AFD_PAGE_SIZE                       4096u
#define AFD_MAX_WINDOW_QUOTA                (4u * 1024u * 1024u)
#define AFD_MIN_WINDOW_QUOTA                AFD_DEFAULT_SMALL_BUFFER_SIZE

/* Memory tiers matching AFD_{SM,MM,LM}_DEFAULT_* in afddata.h */
#define AFD_MEM_SMALL                       0u
#define AFD_MEM_MEDIUM                      1u
#define AFD_MEM_LARGE                       2u

/* ALIGN_UP_A macro from afdstr.h */
#define AFD_ALIGN_UP_A(len, align) \
    (((uint32_t)(len) + ((uint32_t)(align) - 1u)) & ~((uint32_t)(align) - 1u))

/* Stats IDs for afdsys_get_stats */
#define AFD_STAT_ENDPOINTS_OPENED           0u
#define AFD_STAT_ENDPOINTS_CLEANED_UP       1u
#define AFD_STAT_ENDPOINTS_CLOSED           2u
#define AFD_STAT_ACTIVE_ENDPOINTS           3u
#define AFD_STAT_ACTIVE_CONNECTIONS         4u
#define AFD_STAT_CONNECTIONS_ACCEPTED       5u
#define AFD_STAT_GRACEFUL_DISCONNECTS       6u
#define AFD_STAT_ABORTIVE_DISCONNECTS       7u
#define AFD_STAT_BIND_COLLISIONS            8u
#define AFD_STAT_IOCTL_CLASSIFIED           9u

#define AFD_MAX_ENDPOINTS                   64u
#define AFD_MAX_CONNECTIONS                 64u
#define AFD_INVALID_SLOT                    0xFFFFFFFFu

/* Exact AfdIoctlTable from net/sockets/winsock2/wsp/afdsys/afddata.c */
static const uint32_t g_afd_ioctl_table[AFD_NUM_IOCTLS] = {
    _AFD_CONTROL_CODE(AFD_BIND, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_CONNECT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_START_LISTEN, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_WAIT_FOR_LISTEN, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_ACCEPT, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_RECEIVE, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_RECEIVE_DATAGRAM, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SEND, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SEND_DATAGRAM, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_POLL, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_PARTIAL_DISCONNECT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_GET_ADDRESS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_QUERY_RECEIVE_INFO, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_QUERY_HANDLES, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SET_INFORMATION, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_GET_REMOTE_ADDRESS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_GET_CONTEXT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SET_CONTEXT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SET_CONNECT_DATA, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SET_CONNECT_OPTIONS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SET_DISCONNECT_DATA, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SET_DISCONNECT_OPTIONS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_GET_CONNECT_DATA, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_GET_CONNECT_OPTIONS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_GET_DISCONNECT_DATA, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_GET_DISCONNECT_OPTIONS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SIZE_CONNECT_DATA, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SIZE_CONNECT_OPTIONS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SIZE_DISCONNECT_DATA, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SIZE_DISCONNECT_OPTIONS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_GET_INFORMATION, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_TRANSMIT_FILE, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SUPER_ACCEPT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_EVENT_SELECT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_ENUM_NETWORK_EVENTS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_DEFER_ACCEPT, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_WAIT_FOR_LISTEN_LIFO, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_SET_QOS, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_GET_QOS, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_NO_OPERATION, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_VALIDATE_GROUP, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_GET_UNACCEPTED_CONNECT_DATA, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_ROUTING_INTERFACE_QUERY, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_ROUTING_INTERFACE_CHANGE, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_ADDRESS_LIST_QUERY, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_ADDRESS_LIST_CHANGE, METHOD_BUFFERED),
    _AFD_CONTROL_CODE(AFD_JOIN_LEAF, METHOD_NEITHER),
    0u, /* AFD_TRANSPORT_IOCTL is NULL/0 in AfdIoctlTable (afddata.c) */
    _AFD_CONTROL_CODE(AFD_TRANSMIT_PACKETS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SUPER_CONNECT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SUPER_DISCONNECT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_RECEIVE_MESSAGE, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_CEMENT_SAN, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_SET_EVENTS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_RESET_EVENTS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_CONNECT_IND, METHOD_OUT_DIRECT),
    _AFD_CONTROL_CODE(AFD_SWITCH_CMPL_ACCEPT, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_CMPL_REQUEST, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_CMPL_IO, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_REFRESH_ENDP, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_GET_PHYSICAL_ADDR, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_ACQUIRE_CTX, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_TRANSFER_CTX, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_GET_SERVICE_PID, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_SET_SERVICE_PROCESS, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_PROVIDER_CHANGE, METHOD_NEITHER),
    _AFD_CONTROL_CODE(AFD_SWITCH_ADDRLIST_CHANGE, METHOD_BUFFERED)
};

typedef struct {
    uint32_t in_use;
    uint32_t type;              /* AfdBlockTypeConnection */
    uint32_t state;             /* AfdConnectionState* */
    uint32_t endpoint_slot;
    uint32_t ref_count;
    uint32_t sequence;
    uint32_t remote_ip;
    uint32_t remote_port;
    uint32_t max_recv_bytes;
    uint32_t max_send_bytes;
} AfdConnectionEntry;

typedef struct {
    uint32_t in_use;
    uint32_t type;              /* AfdBlockType* */
    uint32_t state;             /* AfdEndpointState* */
    uint32_t endpoint_flags;    /* AFD_ENDPOINT_FLAG_* */
    uint32_t state_flags;       /* AFD_EFLAG_* */
    uint32_t state_change_lock; /* StateChangeInProgress (afdstr.h) */
    uint32_t share_access;      /* AFD_*ADDRUSE */
    uint32_t group_id;
    uint32_t addr_family;
    uint32_t local_ip;
    uint32_t local_port;
    uint32_t remote_ip;
    uint32_t remote_port;
    uint32_t backlog_limit;
    uint32_t disconnect_mode;
    uint32_t events_active;
    uint32_t events_enabled;
    uint32_t max_recv_bytes;
    uint32_t max_send_bytes;
    uint32_t conn_slot;
    uint32_t listen_slot;
    uint32_t ref_count;
    uint32_t sequence_counter;
} AfdEndpointEntry;

static AfdEndpointEntry g_endpoints[AFD_MAX_ENDPOINTS];
static AfdConnectionEntry g_connections[AFD_MAX_CONNECTIONS];

static uint32_t g_endpoints_opened;
static uint32_t g_endpoints_cleaned_up;
static uint32_t g_endpoints_closed;
static uint32_t g_connections_accepted;
static uint32_t g_graceful_disconnects;
static uint32_t g_abortive_disconnects;
static uint32_t g_bind_collisions;
static uint32_t g_ioctl_classified;
static uint32_t g_mem_tier;

static void afd_zero_bytes(void *ptr, uint32_t count) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < count; i++) {
        p[i] = 0u;
    }
}

static uint32_t afd_is_valid_handle(uint32_t handle) {
    if (handle == 0u || handle > AFD_MAX_ENDPOINTS) {
        return 0u;
    }
    return g_endpoints[handle - 1u].in_use;
}

static uint32_t afd_alloc_connection(uint32_t endpoint_slot, uint32_t remote_ip,
                                     uint32_t remote_port, uint32_t sequence,
                                     uint32_t max_recv, uint32_t max_send) {
    uint32_t i;
    for (i = 0u; i < AFD_MAX_CONNECTIONS; i++) {
        if (!g_connections[i].in_use) {
            AfdConnectionEntry *c = &g_connections[i];
            c->in_use = 1u;
            c->type = AfdBlockTypeConnection;
            c->state = AfdConnectionStateConnected;
            c->endpoint_slot = endpoint_slot;
            c->ref_count = 1u;
            c->sequence = sequence;
            c->remote_ip = remote_ip;
            c->remote_port = remote_port;
            c->max_recv_bytes = max_recv;
            c->max_send_bytes = max_send;
            return i;
        }
    }
    return AFD_INVALID_SLOT;
}

static void afd_free_connection(uint32_t conn_slot) {
    if (conn_slot < AFD_MAX_CONNECTIONS && g_connections[conn_slot].in_use) {
        g_connections[conn_slot].type = AfdBlockTypeInvalidConnection;
        g_connections[conn_slot].state = AfdConnectionStateClosing;
        afd_zero_bytes(&g_connections[conn_slot], (uint32_t)sizeof(AfdConnectionEntry));
    }
}

static uint32_t afd_default_window(uint32_t is_send, uint32_t mem_tier) {
    if (mem_tier == AFD_MEM_SMALL) {
        return is_send ? AFD_SM_DEFAULT_SEND_WINDOW : AFD_SM_DEFAULT_RECEIVE_WINDOW;
    }
    if (mem_tier == AFD_MEM_LARGE) {
        return is_send ? AFD_LM_DEFAULT_SEND_WINDOW : AFD_LM_DEFAULT_RECEIVE_WINDOW;
    }
    return is_send ? AFD_MM_DEFAULT_SEND_WINDOW : AFD_MM_DEFAULT_RECEIVE_WINDOW;
}

AFDSYS_EXPORT uint32_t afdsys_get_version(void) {
    return 0x00050100u; /* NT 5.1 */
}

AFDSYS_EXPORT void afdsys_reset(void) {
    uint32_t i;
    for (i = 0u; i < AFD_MAX_ENDPOINTS; i++) {
        afd_zero_bytes(&g_endpoints[i], (uint32_t)sizeof(AfdEndpointEntry));
    }
    for (i = 0u; i < AFD_MAX_CONNECTIONS; i++) {
        afd_zero_bytes(&g_connections[i], (uint32_t)sizeof(AfdConnectionEntry));
    }
    g_endpoints_opened = 0u;
    g_endpoints_cleaned_up = 0u;
    g_endpoints_closed = 0u;
    g_connections_accepted = 0u;
    g_graceful_disconnects = 0u;
    g_abortive_disconnects = 0u;
    g_bind_collisions = 0u;
    g_ioctl_classified = 0u;
    g_mem_tier = AFD_MEM_MEDIUM;
}

AFDSYS_EXPORT uint32_t afdsys_ioctl_lookup(uint32_t request_index) {
    if (request_index >= AFD_NUM_IOCTLS) {
        return 0u;
    }
    return g_afd_ioctl_table[request_index];
}

AFDSYS_EXPORT uint32_t afdsys_ioctl_classify(uint32_t ioctl_code) {
    uint32_t req;
    uint32_t expected;

    g_ioctl_classified++;

    if (_AFD_BASE(ioctl_code) != FSCTL_AFD_BASE) {
        return AFD_CAT_INVALID;
    }
    req = _AFD_REQUEST(ioctl_code);
    if (req >= AFD_NUM_IOCTLS) {
        return AFD_CAT_INVALID;
    }
    if (req == AFD_TRANSPORT_IOCTL) {
        if (_AFD_METHOD(ioctl_code) != METHOD_NEITHER) {
            return AFD_CAT_INVALID;
        }
        return AFD_CAT_ADDRESS_ROUTE;
    }
    expected = g_afd_ioctl_table[req];
    if (ioctl_code != expected) {
        return AFD_CAT_INVALID;
    }

    if (req == AFD_BIND || req == AFD_CONNECT || req == AFD_START_LISTEN ||
        req == AFD_WAIT_FOR_LISTEN || req == AFD_ACCEPT ||
        req == AFD_PARTIAL_DISCONNECT || req == AFD_SUPER_ACCEPT ||
        req == AFD_DEFER_ACCEPT || req == AFD_WAIT_FOR_LISTEN_LIFO ||
        req == AFD_JOIN_LEAF || req == AFD_SUPER_CONNECT ||
        req == AFD_SUPER_DISCONNECT) {
        return AFD_CAT_ENDPOINT;
    }
    if (req == AFD_RECEIVE || req == AFD_RECEIVE_DATAGRAM ||
        req == AFD_SEND || req == AFD_SEND_DATAGRAM ||
        req == AFD_TRANSMIT_FILE || req == AFD_TRANSMIT_PACKETS ||
        req == AFD_RECEIVE_MESSAGE) {
        return AFD_CAT_DATA;
    }
    if (req == AFD_POLL || req == AFD_EVENT_SELECT ||
        req == AFD_ENUM_NETWORK_EVENTS) {
        return AFD_CAT_POLL_EVENT;
    }
    if (req >= AFD_SET_CONNECT_DATA && req <= AFD_SIZE_DISCONNECT_OPTIONS) {
        return AFD_CAT_CONNECT_DATA;
    }
    if (req == AFD_GET_UNACCEPTED_CONNECT_DATA) {
        return AFD_CAT_CONNECT_DATA;
    }
    if (req == AFD_GET_ADDRESS || req == AFD_GET_REMOTE_ADDRESS ||
        req == AFD_ROUTING_INTERFACE_QUERY ||
        req == AFD_ROUTING_INTERFACE_CHANGE ||
        req == AFD_ADDRESS_LIST_QUERY || req == AFD_ADDRESS_LIST_CHANGE) {
        return AFD_CAT_ADDRESS_ROUTE;
    }
    if (req >= AFD_SWITCH_CEMENT_SAN && req <= AFD_SWITCH_ADDRLIST_CHANGE) {
        return AFD_CAT_SAN;
    }
    return AFD_CAT_INFO_QOS;
}

AFDSYS_EXPORT uint32_t afdsys_is_valid_endpoint_type(uint32_t block_type) {
    /* Mirrors IS_AFD_ENDPOINT_TYPE in afdstr.h */
    return (block_type == AfdBlockTypeEndpoint ||
            block_type == AfdBlockTypeDatagram ||
            block_type == AfdBlockTypeVcConnecting ||
            block_type == AfdBlockTypeVcListening ||
            block_type == AfdBlockTypeVcBoth ||
            block_type == AfdBlockTypeHelper ||
            block_type == AfdBlockTypeSanHelper ||
            block_type == AfdBlockTypeSanEndpoint) ? 1u : 0u;
}

AFDSYS_EXPORT uint32_t afdsys_is_valid_endpoint_flags(uint32_t flags) {
    return ((flags & ~AFD_ENDPOINT_VALID_FLAGS) == 0u) ? 1u : 0u;
}

AFDSYS_EXPORT uint32_t afdsys_clamp_buffer_quota(uint32_t requested,
                                                 uint32_t is_send,
                                                 uint32_t mem_tier) {
    uint32_t def_win = afd_default_window(is_send, mem_tier);
    uint32_t val = requested;
    if (val == 0u) {
        val = def_win;
    }
    if (val < AFD_MIN_WINDOW_QUOTA) {
        val = AFD_MIN_WINDOW_QUOTA;
    }
    if (val > AFD_MAX_WINDOW_QUOTA) {
        val = AFD_MAX_WINDOW_QUOTA;
    }
    if (val > AFD_DEFAULT_SMALL_BUFFER_SIZE && val <= AFD_DEFAULT_MEDIUM_BUFFER_SIZE) {
        val = AFD_DEFAULT_MEDIUM_BUFFER_SIZE;
    } else if (val > AFD_DEFAULT_MEDIUM_BUFFER_SIZE) {
        val = AFD_ALIGN_UP_A(val, AFD_PAGE_SIZE);
        if (val > AFD_MAX_WINDOW_QUOTA) {
            val = AFD_MAX_WINDOW_QUOTA;
        }
    }
    return val;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_open(uint32_t endpoint_flags,
                                            uint32_t group_id) {
    uint32_t i;
    if (!afdsys_is_valid_endpoint_flags(endpoint_flags)) {
        return 0u;
    }
    for (i = 0u; i < AFD_MAX_ENDPOINTS; i++) {
        if (!g_endpoints[i].in_use) {
            AfdEndpointEntry *e = &g_endpoints[i];
            afd_zero_bytes(e, (uint32_t)sizeof(AfdEndpointEntry));
            e->in_use = 1u;
            if ((endpoint_flags & AFD_ENDPOINT_FLAG_CONNECTIONLESS) != 0u) {
                e->type = AfdBlockTypeDatagram;
            } else {
                e->type = AfdBlockTypeEndpoint;
            }
            e->state = AfdEndpointStateOpen;
            e->endpoint_flags = endpoint_flags;
            e->group_id = group_id;
            e->max_recv_bytes = afd_default_window(0u, g_mem_tier);
            e->max_send_bytes = afd_default_window(1u, g_mem_tier);
            e->conn_slot = AFD_INVALID_SLOT;
            e->listen_slot = AFD_INVALID_SLOT;
            e->ref_count = 1u;
            g_endpoints_opened++;
            return i + 1u;
        }
    }
    return 0u;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_bind(uint32_t handle,
                                            uint32_t share_access,
                                            uint32_t addr_family,
                                            uint32_t port,
                                            uint32_t ip_addr,
                                            uint32_t admin_access) {
    AfdEndpointEntry *e;
    uint32_t i;

    if (!afd_is_valid_handle(handle)) {
        return STATUS_INVALID_HANDLE;
    }
    if (share_access > AFD_EXCLUSIVEADDRUSE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (share_access == AFD_EXCLUSIVEADDRUSE && admin_access == 0u) {
        return STATUS_ACCESS_DENIED;
    }

    e = &g_endpoints[handle - 1u];

    /* Mirrors AFD_START_STATE_CHANGE (bind.c) */
    if (e->state_change_lock != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    e->state_change_lock = AfdEndpointStateBound;

    if (e->state != AfdEndpointStateOpen) {
        e->state_change_lock = 0u;
        return STATUS_ADDRESS_ALREADY_ASSOCIATED;
    }

    /* Address conflict check for non-wildcard ports (bind.c AfdIsAddressInUse) */
    if (port != 0u && share_access != AFD_WILDCARDADDRESS) {
        for (i = 0u; i < AFD_MAX_ENDPOINTS; i++) {
            AfdEndpointEntry *other = &g_endpoints[i];
            if (!other->in_use || i == (handle - 1u)) {
                continue;
            }
            if (other->state < AfdEndpointStateBound ||
                other->state >= AfdEndpointStateCleanup) {
                continue;
            }
            if (other->addr_family != addr_family || other->local_port != port) {
                continue;
            }
            if (other->local_ip == ip_addr || other->local_ip == 0u || ip_addr == 0u) {
                if (other->share_access == AFD_EXCLUSIVEADDRUSE ||
                    share_access == AFD_EXCLUSIVEADDRUSE ||
                    (share_access == AFD_NORMALADDRUSE &&
                     other->share_access != AFD_REUSEADDRESS)) {
                    g_bind_collisions++;
                    e->state_change_lock = 0u;
                    return STATUS_ADDRESS_ALREADY_EXISTS;
                }
            }
        }
    }

    e->share_access = share_access;
    e->addr_family = addr_family;
    e->local_port = port;
    e->local_ip = ip_addr;
    e->state = AfdEndpointStateBound;
    e->state_change_lock = 0u;
    return STATUS_SUCCESS;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_listen(uint32_t handle,
                                              uint32_t backlog,
                                              uint32_t is_server,
                                              uint32_t delayed_accept) {
    AfdEndpointEntry *e;
    uint32_t max_backlog;

    if (!afd_is_valid_handle(handle)) {
        return STATUS_INVALID_HANDLE;
    }
    e = &g_endpoints[handle - 1u];

    if ((e->endpoint_flags & AFD_ENDPOINT_FLAG_CONNECTIONLESS) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (e->state != AfdEndpointStateBound) {
        return STATUS_INVALID_PARAMETER;
    }

    /* Backlog clamping from afddata.h */
    max_backlog = is_server ? AFD_MAXIMUM_BACKLOG_NTS : AFD_MAXIMUM_BACKLOG_NTW;
    if (backlog < AFD_MINIMUM_BACKLOG) {
        backlog = AFD_MINIMUM_BACKLOG;
    }
    if (backlog > max_backlog) {
        backlog = max_backlog;
    }
    if (backlog > AFD_MAXIMUM_FREE_CONNECTIONS) {
        backlog = AFD_MAXIMUM_FREE_CONNECTIONS;
    }

    e->type = AfdBlockTypeVcListening;
    e->state_flags |= AFD_EFLAG_LISTENING;
    if (delayed_accept != 0u) {
        e->state_flags |= AFD_EFLAG_DELAYED_ACCEPTANCE;
    }
    e->backlog_limit = backlog;
    return STATUS_SUCCESS;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_connect(uint32_t handle,
                                               uint32_t remote_ip,
                                               uint32_t remote_port) {
    AfdEndpointEntry *e;
    uint32_t conn_slot;

    if (!afd_is_valid_handle(handle)) {
        return STATUS_INVALID_HANDLE;
    }
    e = &g_endpoints[handle - 1u];

    if (e->state == AfdEndpointStateConnected ||
        e->state >= AfdEndpointStateCleanup ||
        (e->state_flags & AFD_EFLAG_LISTENING) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (e->state_change_lock != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    e->state_change_lock = AfdEndpointStateConnected;

    if ((e->endpoint_flags & AFD_ENDPOINT_FLAG_CONNECTIONLESS) != 0u) {
        e->remote_ip = remote_ip;
        e->remote_port = remote_port;
        e->state = AfdEndpointStateConnected;
        e->events_active |= AFD_POLL_CONNECT | AFD_POLL_SEND;
        e->state_change_lock = 0u;
        return STATUS_SUCCESS;
    }

    conn_slot = afd_alloc_connection(handle - 1u, remote_ip, remote_port, 1u,
                                     e->max_recv_bytes, e->max_send_bytes);
    if (conn_slot == AFD_INVALID_SLOT) {
        e->state_change_lock = 0u;
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    e->type = AfdBlockTypeVcConnecting;
    e->conn_slot = conn_slot;
    e->remote_ip = remote_ip;
    e->remote_port = remote_port;
    e->state = AfdEndpointStateConnected;
    e->events_active |= AFD_POLL_CONNECT | AFD_POLL_SEND;
    e->state_change_lock = 0u;
    return STATUS_SUCCESS;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_accept(uint32_t listen_handle,
                                              uint32_t accept_handle,
                                              uint32_t sequence) {
    AfdEndpointEntry *listen_ep;
    AfdEndpointEntry *accept_ep;
    uint32_t conn_slot;

    if (!afd_is_valid_handle(listen_handle) || !afd_is_valid_handle(accept_handle)) {
        return STATUS_INVALID_HANDLE;
    }
    if (listen_handle == accept_handle) {
        return STATUS_INVALID_PARAMETER;
    }

    listen_ep = &g_endpoints[listen_handle - 1u];
    accept_ep = &g_endpoints[accept_handle - 1u];

    /* Mirrors AfdAccept checks in accept.c */
    if ((listen_ep->state_flags & AFD_EFLAG_LISTENING) == 0u ||
        (listen_ep->type & AfdBlockTypeVcListening) != AfdBlockTypeVcListening) {
        return STATUS_INVALID_PARAMETER;
    }
    if (accept_ep->state != AfdEndpointStateOpen &&
        accept_ep->state != AfdEndpointStateBound) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((accept_ep->endpoint_flags & AFD_ENDPOINT_FLAG_CONNECTIONLESS) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    if (sequence == 0u) {
        listen_ep->sequence_counter++;
        sequence = listen_ep->sequence_counter;
    }

    conn_slot = afd_alloc_connection(accept_handle - 1u,
                                     listen_ep->local_ip,
                                     listen_ep->local_port,
                                     sequence,
                                     accept_ep->max_recv_bytes,
                                     accept_ep->max_send_bytes);
    if (conn_slot == AFD_INVALID_SLOT) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    accept_ep->type = AfdBlockTypeVcConnecting;
    accept_ep->state = AfdEndpointStateConnected;
    accept_ep->conn_slot = conn_slot;
    accept_ep->listen_slot = listen_handle - 1u;
    accept_ep->local_ip = listen_ep->local_ip;
    accept_ep->local_port = listen_ep->local_port;
    accept_ep->addr_family = listen_ep->addr_family;
    accept_ep->events_active |= AFD_POLL_SEND;
    listen_ep->events_active |= AFD_POLL_ACCEPT;
    g_connections_accepted++;
    return STATUS_SUCCESS;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_partial_disconnect(uint32_t handle,
                                                          uint32_t disconnect_mode) {
    AfdEndpointEntry *e;
    uint32_t valid_mask = AFD_PARTIAL_DISCONNECT_SEND |
                          AFD_PARTIAL_DISCONNECT_RECEIVE |
                          AFD_ABORTIVE_DISCONNECT |
                          AFD_UNCONNECT_DATAGRAM;

    if (!afd_is_valid_handle(handle)) {
        return STATUS_INVALID_HANDLE;
    }
    if ((disconnect_mode & ~valid_mask) != 0u || disconnect_mode == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    e = &g_endpoints[handle - 1u];
    e->disconnect_mode |= disconnect_mode;

    if ((disconnect_mode & AFD_ABORTIVE_DISCONNECT) != 0u) {
        e->events_active |= AFD_POLL_ABORT;
        if (e->conn_slot != AFD_INVALID_SLOT) {
            g_connections[e->conn_slot].state = AfdConnectionStateClosing;
        }
        g_abortive_disconnects++;
    } else if ((disconnect_mode & AFD_PARTIAL_DISCONNECT_SEND) != 0u ||
               (disconnect_mode & AFD_PARTIAL_DISCONNECT_RECEIVE) != 0u) {
        e->events_active |= AFD_POLL_DISCONNECT;
        g_graceful_disconnects++;
    }
    if ((disconnect_mode & AFD_UNCONNECT_DATAGRAM) != 0u &&
        (e->endpoint_flags & AFD_ENDPOINT_FLAG_CONNECTIONLESS) != 0u) {
        e->remote_ip = 0u;
        e->remote_port = 0u;
        e->state = AfdEndpointStateBound;
    }
    return STATUS_SUCCESS;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_cleanup(uint32_t handle) {
    AfdEndpointEntry *e;
    if (!afd_is_valid_handle(handle)) {
        return STATUS_INVALID_HANDLE;
    }
    e = &g_endpoints[handle - 1u];
    if (e->state >= AfdEndpointStateCleanup) {
        return STATUS_SUCCESS;
    }
    e->state = AfdEndpointStateCleanup;
    e->state_flags |= AFD_EFLAG_CLEANED_UP;
    e->events_active |= AFD_POLL_LOCAL_CLOSE;
    g_endpoints_cleaned_up++;
    return STATUS_SUCCESS;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_close(uint32_t handle) {
    AfdEndpointEntry *e;
    if (!afd_is_valid_handle(handle)) {
        return STATUS_INVALID_HANDLE;
    }
    e = &g_endpoints[handle - 1u];
    e->state = AfdEndpointStateClosing;
    if (e->conn_slot != AFD_INVALID_SLOT) {
        afd_free_connection(e->conn_slot);
        e->conn_slot = AFD_INVALID_SLOT;
    }
    e->type = AfdBlockTypeInvalidEndpoint;
    g_endpoints_closed++;
    afd_zero_bytes(e, (uint32_t)sizeof(AfdEndpointEntry));
    return STATUS_SUCCESS;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_get_state(uint32_t handle) {
    if (!afd_is_valid_handle(handle)) {
        return 0u;
    }
    return g_endpoints[handle - 1u].state;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_get_type(uint32_t handle) {
    if (!afd_is_valid_handle(handle)) {
        return 0u;
    }
    return g_endpoints[handle - 1u].type;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_get_events(uint32_t handle) {
    if (!afd_is_valid_handle(handle)) {
        return 0u;
    }
    return g_endpoints[handle - 1u].events_active;
}

AFDSYS_EXPORT uint32_t afdsys_endpoint_set_window(uint32_t handle,
                                                  uint32_t is_send,
                                                  uint32_t size) {
    AfdEndpointEntry *e;
    uint32_t clamped;
    if (!afd_is_valid_handle(handle)) {
        return STATUS_INVALID_HANDLE;
    }
    e = &g_endpoints[handle - 1u];
    clamped = afdsys_clamp_buffer_quota(size, is_send, g_mem_tier);
    if (is_send) {
        e->max_send_bytes = clamped;
        if (e->conn_slot != AFD_INVALID_SLOT) {
            g_connections[e->conn_slot].max_send_bytes = clamped;
        }
    } else {
        e->max_recv_bytes = clamped;
        if (e->conn_slot != AFD_INVALID_SLOT) {
            g_connections[e->conn_slot].max_recv_bytes = clamped;
        }
    }
    return clamped;
}

AFDSYS_EXPORT uint32_t afdsys_event_select(uint32_t handle,
                                           uint32_t poll_events) {
    AfdEndpointEntry *e;
    if (!afd_is_valid_handle(handle)) {
        return STATUS_INVALID_HANDLE;
    }
    if ((poll_events & ~AFD_POLL_ALL) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    e = &g_endpoints[handle - 1u];
    e->events_enabled = poll_events;
    e->state_flags |= AFD_EFLAG_POLL_CALLED;
    return STATUS_SUCCESS;
}

AFDSYS_EXPORT uint32_t afdsys_enum_network_events(uint32_t handle,
                                                  uint32_t clear_mask) {
    AfdEndpointEntry *e;
    uint32_t reported;
    if (!afd_is_valid_handle(handle)) {
        return 0u;
    }
    e = &g_endpoints[handle - 1u];
    reported = e->events_active & e->events_enabled;
    e->events_active &= ~(clear_mask & AFD_POLL_ALL);
    return reported;
}

AFDSYS_EXPORT uint32_t afdsys_eval_poll(uint32_t handle,
                                        uint32_t requested_events,
                                        uint32_t recv_bytes,
                                        uint32_t exp_bytes,
                                        uint32_t send_buffered) {
    AfdEndpointEntry *e;
    uint32_t mask = requested_events & AFD_POLL_ALL;
    uint32_t ready = 0u;

    if (!afd_is_valid_handle(handle)) {
        return 0u;
    }
    e = &g_endpoints[handle - 1u];

    ready |= (e->events_active & mask);

    if ((mask & AFD_POLL_RECEIVE) != 0u && recv_bytes > 0u) {
        ready |= AFD_POLL_RECEIVE;
    }
    if ((mask & AFD_POLL_RECEIVE_EXPEDITED) != 0u && exp_bytes > 0u) {
        ready |= AFD_POLL_RECEIVE_EXPEDITED;
    }
    if ((mask & AFD_POLL_SEND) != 0u &&
        e->state == AfdEndpointStateConnected &&
        (e->disconnect_mode & (AFD_PARTIAL_DISCONNECT_SEND | AFD_ABORTIVE_DISCONNECT)) == 0u &&
        send_buffered < e->max_send_bytes) {
        ready |= AFD_POLL_SEND;
    }
    if ((mask & AFD_POLL_DISCONNECT) != 0u &&
        (e->disconnect_mode & AFD_PARTIAL_DISCONNECT_RECEIVE) != 0u) {
        ready |= AFD_POLL_DISCONNECT;
    }
    if ((mask & AFD_POLL_ABORT) != 0u &&
        (e->disconnect_mode & AFD_ABORTIVE_DISCONNECT) != 0u) {
        ready |= AFD_POLL_ABORT;
    }
    if ((mask & AFD_POLL_LOCAL_CLOSE) != 0u &&
        e->state >= AfdEndpointStateCleanup) {
        ready |= AFD_POLL_LOCAL_CLOSE;
    }

    return ready;
}

AFDSYS_EXPORT uint32_t afdsys_get_stats(uint32_t stat_id) {
    uint32_t i;
    uint32_t count = 0u;

    switch (stat_id) {
    case AFD_STAT_ENDPOINTS_OPENED:
        return g_endpoints_opened;
    case AFD_STAT_ENDPOINTS_CLEANED_UP:
        return g_endpoints_cleaned_up;
    case AFD_STAT_ENDPOINTS_CLOSED:
        return g_endpoints_closed;
    case AFD_STAT_ACTIVE_ENDPOINTS:
        for (i = 0u; i < AFD_MAX_ENDPOINTS; i++) {
            if (g_endpoints[i].in_use) {
                count++;
            }
        }
        return count;
    case AFD_STAT_ACTIVE_CONNECTIONS:
        for (i = 0u; i < AFD_MAX_CONNECTIONS; i++) {
            if (g_connections[i].in_use) {
                count++;
            }
        }
        return count;
    case AFD_STAT_CONNECTIONS_ACCEPTED:
        return g_connections_accepted;
    case AFD_STAT_GRACEFUL_DISCONNECTS:
        return g_graceful_disconnects;
    case AFD_STAT_ABORTIVE_DISCONNECTS:
        return g_abortive_disconnects;
    case AFD_STAT_BIND_COLLISIONS:
        return g_bind_collisions;
    case AFD_STAT_IOCTL_CLASSIFIED:
        return g_ioctl_classified;
    default:
        return 0u;
    }
}
