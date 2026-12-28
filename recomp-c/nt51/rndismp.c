/*
 * nt51-rndismp.c - Windows XP SP1 Remote NDIS Miniport (rndismp.sys)
 * Freestanding C->WASM port of core RNDIS control/data message framing,
 * packet/OOB/per-packet-info validation, request-ID ring, FIFO/LIFO queue,
 * keepalive/reset state machine, driver OID table, and adapter statistics.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/rndis/inc/rndis.h       - Status codes, message types, RNDIS_* structs,
 *                                 RNDIS_DF_*, RNdisMedium*, RNDIS_MAJOR/MINOR_VERSION
 *   net/rndis/inc/rndisapi.h    - RNDIS_VERSION, RM_CHANNEL_TYPE
 *   net/rndis/inc/rndisioc.h    - OID_RNDISMP_STATISTICS, RNDISMP_ADAPTER_STATS
 *   net/rndis/rndismp/rndismp.h - Packet sizes, timers, signatures,
 *                                 RNDIS_COMPLETION, RNDISMP_GET_ALIGNED_LENGTH,
 *                                 RNDISMP_MIN_MESSAGE_LENGTH
 *   net/rndis/rndismp/rndismp.c - Initialize/Halt/Reset/CheckForHang/KeepAlive
 *   net/rndis/rndismp/request.c - RndismpSupportedOids[], query/set completion
 *   net/rndis/rndismp/receive.c - ReceivePacketMessage validation & batching
 *   net/rndis/rndismp/queue.h   - QueueInitList/PushHead/PutTail/PopHead/GetHead/Tail
 *   net/rndis/rndismp/util.c    - KeepAliveTimerHandler
 *
 * All exported parameters and return values use uint32_t to avoid wasm32
 * signext i8 ABI issues. Zero libc imports: no memcpy/memset/__multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 RNDIS constants (inc/rndis.h, inc/rndisapi.h, inc/rndisioc.h) */
/* ------------------------------------------------------------------ */

#define RNDIS_VERSION                          0x00010000u
#define RNDIS_MAJOR_VERSION                    0x00000001u
#define RNDIS_MINOR_VERSION                    0x00000000u

/* Status codes (rndis.h) */
#define RNDIS_STATUS_SUCCESS                   0x00000000u
#define RNDIS_STATUS_PENDING                   0x00000103u
#define RNDIS_STATUS_MEDIA_CONNECT             0x4001000Bu
#define RNDIS_STATUS_MEDIA_DISCONNECT          0x4001000Cu
#define RNDIS_STATUS_RESET_START               0x40010004u
#define RNDIS_STATUS_RESET_END                 0x40010005u
#define RNDIS_STATUS_LINK_SPEED_CHANGE         0x40010013u
#define RNDIS_STATUS_BUFFER_OVERFLOW           0x80000005u
#define RNDIS_STATUS_FAILURE                   0xC0000001u
#define RNDIS_STATUS_RESOURCES                 0xC000009Au
#define RNDIS_STATUS_NOT_SUPPORTED             0xC00000BBu
#define RNDIS_STATUS_BAD_VERSION               0xC0010004u
#define RNDIS_STATUS_REQUEST_ABORTED           0xC001000Cu
#define RNDIS_STATUS_RESET_IN_PROGRESS         0xC001000Du
#define RNDIS_STATUS_INVALID_PACKET            0xC001000Fu
#define RNDIS_STATUS_ADAPTER_NOT_READY         0xC0010011u
#define RNDIS_STATUS_INVALID_LENGTH            0xC0010014u
#define RNDIS_STATUS_INVALID_DATA              0xC0010015u
#define RNDIS_STATUS_BUFFER_TOO_SHORT          0xC0010016u
#define RNDIS_STATUS_INVALID_OID               0xC0010017u

/* Message types (rndis.h) */
#define REMOTE_NDIS_PACKET_MSG                 0x00000001u
#define REMOTE_NDIS_INITIALIZE_MSG             0x00000002u
#define REMOTE_NDIS_HALT_MSG                   0x00000003u
#define REMOTE_NDIS_QUERY_MSG                  0x00000004u
#define REMOTE_NDIS_SET_MSG                    0x00000005u
#define REMOTE_NDIS_RESET_MSG                  0x00000006u
#define REMOTE_NDIS_INDICATE_STATUS_MSG        0x00000007u
#define REMOTE_NDIS_KEEPALIVE_MSG              0x00000008u

#define REMOTE_NDIS_INITIALIZE_CMPLT           0x80000002u
#define REMOTE_NDIS_QUERY_CMPLT                0x80000004u
#define REMOTE_NDIS_SET_CMPLT                  0x80000005u
#define REMOTE_NDIS_RESET_CMPLT                0x80000006u
#define REMOTE_NDIS_KEEPALIVE_CMPLT            0x80000008u

/* Connection-oriented message types (rndis.h) */
#define REMOTE_CONDIS_MP_CREATE_VC_MSG         0x00008001u
#define REMOTE_CONDIS_MP_DELETE_VC_MSG         0x00008002u
#define REMOTE_CONDIS_MP_ACTIVATE_VC_MSG       0x00008005u
#define REMOTE_CONDIS_MP_DEACTIVATE_VC_MSG     0x00008006u
#define REMOTE_CONDIS_INDICATE_STATUS_MSG      0x00008007u
#define REMOTE_CONDIS_MP_CREATE_VC_CMPLT       0x80008001u
#define REMOTE_CONDIS_MP_DELETE_VC_CMPLT       0x80008002u
#define REMOTE_CONDIS_MP_ACTIVATE_VC_CMPLT     0x80008005u
#define REMOTE_CONDIS_MP_DEACTIVATE_VC_CMPLT   0x80008006u

#define REMOTE_NDIS_BUS_MSG                    0xFF000001u

/* Device flags in RNDIS_INITIALIZE_COMPLETE (rndis.h) */
#define RNDIS_DF_CONNECTIONLESS                0x00000001u
#define RNDIS_DF_CONNECTION_ORIENTED           0x00000002u
#define RNDIS_DF_RAW_DATA                      0x00000004u

/* Medium types and media connect state (rndis.h) */
#define RNdisMedium802_3                       0x00000000u
#define RNdisMediumMax                         0x0000000Du
#define RNdisMediaStateConnected               0x00000000u
#define RNdisMediaStateDisconnected            0x00000001u

/* RNDIS_MESSAGE header and body sizes (rndis.h: RNDIS_MESSAGE_SIZE) */
#define RNDIS_MSG_HDR_SIZE                     8u
#define RNDIS_SIZE_PACKET_BODY                 36u
#define RNDIS_SIZE_INIT_REQ_BODY               16u
#define RNDIS_SIZE_INIT_CMPLT_BODY             44u
#define RNDIS_SIZE_HALT_REQ_BODY               4u
#define RNDIS_SIZE_QUERY_REQ_BODY              20u
#define RNDIS_SIZE_QUERY_CMPLT_BODY            16u
#define RNDIS_SIZE_SET_REQ_BODY                20u
#define RNDIS_SIZE_SET_CMPLT_BODY              8u
#define RNDIS_SIZE_RESET_REQ_BODY              4u
#define RNDIS_SIZE_RESET_CMPLT_BODY            8u
#define RNDIS_SIZE_INDICATE_STATUS_BODY        12u
#define RNDIS_SIZE_KEEPALIVE_REQ_BODY          4u
#define RNDIS_SIZE_KEEPALIVE_CMPLT_BODY        8u
#define RNDIS_SIZE_OOBD_HDR                    12u
#define RNDIS_SIZE_PER_PACKET_INFO_HDR         12u

/* Miniport parameters (rndismp.h, receive.c) */
#define MINIMUM_ETHERNET_PACKET_SIZE           60u
#define MAXIMUM_ETHERNET_PACKET_SIZE           1514u
#define ETHERNET_HEADER_SIZE                   14u
#define RNDIS_PACKET_MESSAGE_HEADER_SIZE       128u
#define RNDIS_PACKET_MESSAGE_BOUNDARY          4u
#define INITIAL_RECEIVE_FRAMES                 20u
#define MAX_RECEIVE_FRAMES                     400u
#define MAX_RECV_PACKETS_IN_MSG                40u
#define ONE_SECOND                             1000u
#define KEEP_ALIVE_TIMER                       (5u * ONE_SECOND)
#define REQUEST_TIMEOUT                        (10u * ONE_SECOND)

/* Signatures (rndismp.h) */
#define FRAME_SIGNATURE                        0x47535246u /* 'GSRF' */
#define ADAPTER_SIGNATURE                      0x47534441u /* 'GSDA' */
#define BLOCK_SIGNATURE                        0x47534C42u /* 'GSLB' */

/* Adapter states (derived from rndismp.c Initing/Halting/ResetPending) */
#define RNDISMP_STATE_UNINIT                   0u
#define RNDISMP_STATE_INITING                  1u
#define RNDISMP_STATE_READY                    2u
#define RNDISMP_STATE_RESET_PENDING            3u
#define RNDISMP_STATE_HALTING                  4u
#define RNDISMP_STATE_HALTED                   5u

/* Statistics indices matching RNDISMP_ADAPTER_STATS (rndisioc.h) */
#define RNDISMP_STAT_XMIT_TO_MICROPORT         0u
#define RNDISMP_STAT_XMIT_OK                   1u
#define RNDISMP_STAT_XMIT_ERROR                2u
#define RNDISMP_STAT_SEND_MSG_LOW_RES          3u
#define RNDISMP_STAT_RECV_OK                   4u
#define RNDISMP_STAT_RECV_ERROR                5u
#define RNDISMP_STAT_RECV_NO_BUF               6u
#define RNDISMP_STAT_RECV_LOW_RES              7u
#define RNDISMP_STAT_RESETS                    8u
#define RNDISMP_STAT_KEEPALIVE_TIMEOUT         9u
#define RNDISMP_STAT_MICROPORT_SEND_ERROR      10u
#define RNDISMP_STAT_COUNT                     11u

/* OID_RNDISMP_STATISTICS (rndisioc.h) */
#define OID_RNDISMP_STATISTICS                 0xFFA0C90Au
#define OID_GEN_SUPPORTED_GUIDS                0x00010117u

/* Static buffers and ring capacities (keep wasm32 stack clean) */
#define RNDISMP_BUF_SIZE                       4096u
#define RNDISMP_OUT_SIZE                       4096u
#define RNDISMP_REQ_RING_CAP                   32u
#define RNDISMP_QUEUE_CAP                      64u

static uint8_t g_rndis_buf[RNDISMP_BUF_SIZE];
static uint8_t g_rndis_out[RNDISMP_OUT_SIZE];

/* ------------------------------------------------------------------ */
/* Driver OID table (request.c: RndismpSupportedOids[])               */
/* ------------------------------------------------------------------ */

static const uint32_t g_driver_oids[] = {
    0x00010101u, /* RNDIS_OID_GEN_SUPPORTED_LIST */
    0x00010104u, /* RNDIS_OID_GEN_MEDIA_IN_USE */
    0x00010105u, /* RNDIS_OID_GEN_MAXIMUM_LOOKAHEAD */
    0x00010111u, /* RNDIS_OID_GEN_MAXIMUM_TOTAL_SIZE */
    0x00010112u, /* RNDIS_OID_GEN_PROTOCOL_OPTIONS */
    0x00010108u, /* RNDIS_OID_GEN_TRANSMIT_BUFFER_SPACE */
    0x00010109u, /* RNDIS_OID_GEN_RECEIVE_BUFFER_SPACE */
    0x0001010Au, /* RNDIS_OID_GEN_TRANSMIT_BLOCK_SIZE */
    0x0001010Bu, /* RNDIS_OID_GEN_RECEIVE_BLOCK_SIZE */
    0x0001010Du, /* RNDIS_OID_GEN_VENDOR_DESCRIPTION */
    0x00010110u, /* RNDIS_OID_GEN_DRIVER_VERSION */
    0x0001010Cu, /* RNDIS_OID_GEN_VENDOR_ID */
    0x00010116u, /* RNDIS_OID_GEN_VENDOR_DRIVER_VERSION */
    0x0001010Fu, /* RNDIS_OID_GEN_CURRENT_LOOKAHEAD */
    0x00010115u, /* RNDIS_OID_GEN_MAXIMUM_SEND_PACKETS */
    0x00020101u, /* RNDIS_OID_GEN_XMIT_OK */
    0x00020102u, /* RNDIS_OID_GEN_RCV_OK */
    0x00020103u, /* RNDIS_OID_GEN_XMIT_ERROR */
    0x00020104u, /* RNDIS_OID_GEN_RCV_ERROR */
    0x00020105u, /* RNDIS_OID_GEN_RCV_NO_BUFFER */
    0x00010113u, /* RNDIS_OID_GEN_MAC_OPTIONS */
    OID_RNDISMP_STATISTICS,
    OID_GEN_SUPPORTED_GUIDS
};

#define DRIVER_OID_COUNT (sizeof(g_driver_oids) / sizeof(g_driver_oids[0]))

/* ------------------------------------------------------------------ */
/* Adapter state, request-ID ring, and frame queue (rndismp.h/queue.h) */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t signature;
    uint32_t state;
    uint32_t major_version;
    uint32_t minor_version;
    uint32_t device_flags;
    uint32_t medium;
    uint32_t media_state;
    uint32_t max_packets_per_msg;
    uint32_t max_transfer_size;
    uint32_t alignment_incr;
    uint32_t alignment_mask;
    uint32_t next_request_id;
    uint32_t last_msg_ms;
    uint32_t need_reset;
    uint32_t reset_pending;
    uint32_t keepalive_pending;
    uint32_t keepalive_pending_id;
    uint32_t last_init_status;
    uint32_t last_query_status;
    uint32_t last_set_status;
    uint32_t last_reset_status;
    uint32_t last_addressing_reset;
    uint32_t last_indicate_status;
    uint32_t stats[RNDISMP_STAT_COUNT];
} rndismp_adapter_t;

typedef struct {
    uint32_t in_use;
    uint32_t request_id;
    uint32_t msg_type;
    uint32_t oid;
    uint32_t time_sent_ms;
} rndismp_req_entry_t;

static rndismp_adapter_t g_adapter;
static rndismp_req_entry_t g_req_ring[RNDISMP_REQ_RING_CAP];
static uint32_t g_req_count;

/* Circular deque implementing queue.h head/tail operations */
static uint32_t g_queue_data[RNDISMP_QUEUE_CAP];
static uint32_t g_queue_head;
static uint32_t g_queue_count;

/* ------------------------------------------------------------------ */
/* Freestanding byte/endian helpers (no libc imports)                 */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t add_overflow(uint32_t a, uint32_t b, uint32_t *out) {
    uint32_t s = a + b;
    if (s < a) {
        return 1u;
    }
    *out = s;
    return 0u;
}

static uint32_t align_up(uint32_t len, uint32_t alignment) {
    uint32_t mask;
    if (len == 0u || alignment <= 1u) {
        return len;
    }
    mask = alignment - 1u;
    if (len > 0xFFFFFFFFu - mask) {
        return 0u;
    }
    return (len + mask) & (~mask);
}

/* ------------------------------------------------------------------ */
/* Scratch buffer exports                                             */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rndismp_get_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_rndis_buf;
}

WASM_EXPORT uint32_t rndismp_get_buf_size(void) {
    return RNDISMP_BUF_SIZE;
}

WASM_EXPORT uint32_t rndismp_get_out_ptr(void) {
    return (uint32_t)(unsigned long)g_rndis_out;
}

WASM_EXPORT uint32_t rndismp_get_out_size(void) {
    return RNDISMP_OUT_SIZE;
}

/* ------------------------------------------------------------------ */
/* Queue helpers (net/rndis/rndismp/queue.h)                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT void rndismp_queue_init(void) {
    uint32_t i;
    for (i = 0u; i < RNDISMP_QUEUE_CAP; i++) {
        g_queue_data[i] = 0u;
    }
    g_queue_head = 0u;
    g_queue_count = 0u;
}

WASM_EXPORT uint32_t rndismp_queue_count(void) {
    return g_queue_count;
}

WASM_EXPORT uint32_t rndismp_queue_push_head(uint32_t handle) {
    if (g_queue_count >= RNDISMP_QUEUE_CAP) {
        return 0u;
    }
    g_queue_head = (g_queue_head == 0u) ? (RNDISMP_QUEUE_CAP - 1u) : (g_queue_head - 1u);
    g_queue_data[g_queue_head] = handle;
    g_queue_count++;
    return 1u;
}

WASM_EXPORT uint32_t rndismp_queue_put_tail(uint32_t handle) {
    uint32_t tail;
    if (g_queue_count >= RNDISMP_QUEUE_CAP) {
        return 0u;
    }
    tail = (g_queue_head + g_queue_count) % RNDISMP_QUEUE_CAP;
    g_queue_data[tail] = handle;
    g_queue_count++;
    return 1u;
}

WASM_EXPORT uint32_t rndismp_queue_get_head(void) {
    if (g_queue_count == 0u) {
        return 0u;
    }
    return g_queue_data[g_queue_head];
}

WASM_EXPORT uint32_t rndismp_queue_get_tail(void) {
    uint32_t tail;
    if (g_queue_count == 0u) {
        return 0u;
    }
    tail = (g_queue_head + g_queue_count - 1u) % RNDISMP_QUEUE_CAP;
    return g_queue_data[tail];
}

WASM_EXPORT uint32_t rndismp_queue_pop_head(void) {
    uint32_t val;
    if (g_queue_count == 0u) {
        return 0u;
    }
    val = g_queue_data[g_queue_head];
    g_queue_data[g_queue_head] = 0u;
    g_queue_head = (g_queue_head + 1u) % RNDISMP_QUEUE_CAP;
    g_queue_count--;
    return val;
}

/* ------------------------------------------------------------------ */
/* Statistics counters (inc/rndisioc.h: RNDISMP_ADAPTER_STATS)        */
/* ------------------------------------------------------------------ */

WASM_EXPORT void rndismp_reset_stats(void) {
    uint32_t i;
    for (i = 0u; i < RNDISMP_STAT_COUNT; i++) {
        g_adapter.stats[i] = 0u;
    }
}

WASM_EXPORT uint32_t rndismp_get_stat(uint32_t stat_id) {
    if (stat_id >= RNDISMP_STAT_COUNT) {
        return 0u;
    }
    return g_adapter.stats[stat_id];
}

WASM_EXPORT uint32_t rndismp_incr_stat(uint32_t stat_id) {
    if (stat_id >= RNDISMP_STAT_COUNT) {
        return 0u;
    }
    g_adapter.stats[stat_id]++;
    return g_adapter.stats[stat_id];
}

/* ------------------------------------------------------------------ */
/* Driver OID list (request.c: RndismpSupportedOids[])                */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rndismp_get_supported_oid_count(void) {
    return (uint32_t)DRIVER_OID_COUNT;
}

WASM_EXPORT uint32_t rndismp_get_supported_oid(uint32_t index) {
    if (index >= (uint32_t)DRIVER_OID_COUNT) {
        return 0u;
    }
    return g_driver_oids[index];
}

WASM_EXPORT uint32_t rndismp_is_driver_oid(uint32_t oid) {
    uint32_t i;
    for (i = 0u; i < (uint32_t)DRIVER_OID_COUNT; i++) {
        if (g_driver_oids[i] == oid) {
            return 1u;
        }
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* Adapter state machine (rndismp.h, rndismp.c, util.c)               */
/* ------------------------------------------------------------------ */

static void req_ring_clear(void) {
    uint32_t i;
    for (i = 0u; i < RNDISMP_REQ_RING_CAP; i++) {
        g_req_ring[i].in_use = 0u;
        g_req_ring[i].request_id = 0u;
        g_req_ring[i].msg_type = 0u;
        g_req_ring[i].oid = 0u;
        g_req_ring[i].time_sent_ms = 0u;
    }
    g_req_count = 0u;
}

WASM_EXPORT uint32_t rndismp_adapter_init(uint32_t max_transfer_size,
                                          uint32_t alignment_factor) {
    uint32_t align_bytes;
    zero_bytes((uint8_t *)&g_adapter, (uint32_t)sizeof(g_adapter));
    req_ring_clear();
    rndismp_queue_init();

    /* Guard against absurd alignment factor; RNDIS PacketAlignmentFactor is 0..7 (1..128 B). */
    if (alignment_factor > 7u) {
        alignment_factor = 7u;
    }
    align_bytes = 1u << alignment_factor;
    if (align_bytes < RNDIS_PACKET_MESSAGE_BOUNDARY) {
        align_bytes = RNDIS_PACKET_MESSAGE_BOUNDARY;
    }

    g_adapter.signature = ADAPTER_SIGNATURE;
    g_adapter.state = RNDISMP_STATE_INITING;
    g_adapter.major_version = RNDIS_MAJOR_VERSION;
    g_adapter.minor_version = RNDIS_MINOR_VERSION;
    g_adapter.device_flags = RNDIS_DF_CONNECTIONLESS;
    g_adapter.medium = RNdisMedium802_3;
    g_adapter.media_state = RNdisMediaStateDisconnected;
    g_adapter.max_packets_per_msg = 1u;
    g_adapter.max_transfer_size = (max_transfer_size == 0u) ? 4096u : max_transfer_size;
    g_adapter.alignment_incr = align_bytes - 1u;
    g_adapter.alignment_mask = ~(align_bytes - 1u);
    g_adapter.next_request_id = 1u;
    return RNDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t rndismp_adapter_get_state(void) {
    return g_adapter.state;
}

WASM_EXPORT uint32_t rndismp_adapter_get_media_state(void) {
    return g_adapter.media_state;
}

/* rndismp.h: RNDISMP_GET_ALIGNED_LENGTH */
WASM_EXPORT uint32_t rndismp_adapter_get_aligned_length(uint32_t input_len) {
    if (input_len == 0u) {
        return 0u;
    }
    if (input_len > 0xFFFFFFFFu - g_adapter.alignment_incr) {
        return 0u;
    }
    return (input_len + g_adapter.alignment_incr) & g_adapter.alignment_mask;
}

WASM_EXPORT uint32_t rndismp_adapter_set_device_caps(uint32_t major,
                                                     uint32_t minor,
                                                     uint32_t device_flags,
                                                     uint32_t medium,
                                                     uint32_t max_packets,
                                                     uint32_t max_transfer,
                                                     uint32_t align_factor) {
    uint32_t align_bytes;
    if (major != RNDIS_MAJOR_VERSION) {
        return RNDIS_STATUS_BAD_VERSION;
    }
    if (medium >= RNdisMediumMax) {
        return RNDIS_STATUS_INVALID_DATA;
    }
    if (align_factor > 7u) {
        return RNDIS_STATUS_INVALID_DATA;
    }
    align_bytes = 1u << align_factor;
    if (align_bytes < RNDIS_PACKET_MESSAGE_BOUNDARY) {
        align_bytes = RNDIS_PACKET_MESSAGE_BOUNDARY;
    }
    g_adapter.major_version = major;
    g_adapter.minor_version = minor;
    g_adapter.device_flags = device_flags;
    g_adapter.medium = medium;
    g_adapter.max_packets_per_msg = (max_packets == 0u) ? 1u : max_packets;
    g_adapter.max_transfer_size = (max_transfer == 0u) ? g_adapter.max_transfer_size : max_transfer;
    g_adapter.alignment_incr = align_bytes - 1u;
    g_adapter.alignment_mask = ~(align_bytes - 1u);
    g_adapter.state = RNDISMP_STATE_READY;
    return RNDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t rndismp_adapter_halt(void) {
    if (g_adapter.state == RNDISMP_STATE_HALTED) {
        return RNDIS_STATUS_SUCCESS;
    }
    g_adapter.state = RNDISMP_STATE_HALTING;
    g_adapter.media_state = RNdisMediaStateDisconnected;
    g_adapter.keepalive_pending = 0u;
    g_adapter.reset_pending = 0u;
    g_adapter.need_reset = 0u;
    req_ring_clear();
    rndismp_queue_init();
    g_adapter.state = RNDISMP_STATE_HALTED;
    return RNDIS_STATUS_SUCCESS;
}

/* rndismp.c: RndismpReset */
WASM_EXPORT uint32_t rndismp_adapter_begin_reset(void) {
    if (g_adapter.state == RNDISMP_STATE_HALTED || g_adapter.state == RNDISMP_STATE_UNINIT) {
        return RNDIS_STATUS_ADAPTER_NOT_READY;
    }
    if (g_adapter.reset_pending) {
        return RNDIS_STATUS_RESET_IN_PROGRESS;
    }
    g_adapter.reset_pending = 1u;
    g_adapter.need_reset = 0u;
    g_adapter.state = RNDISMP_STATE_RESET_PENDING;
    g_adapter.stats[RNDISMP_STAT_RESETS]++;
    return RNDIS_STATUS_PENDING;
}

WASM_EXPORT uint32_t rndismp_adapter_complete_reset(uint32_t status,
                                                    uint32_t addressing_reset) {
    g_adapter.reset_pending = 0u;
    g_adapter.need_reset = 0u;
    g_adapter.last_reset_status = status;
    g_adapter.last_addressing_reset = addressing_reset;
    if (status == RNDIS_STATUS_SUCCESS && g_adapter.state == RNDISMP_STATE_RESET_PENDING) {
        g_adapter.state = RNDISMP_STATE_READY;
    }
    return status;
}

/* rndismp.c: CheckForHang (NeedReset && !ResetPending) */
WASM_EXPORT uint32_t rndismp_adapter_check_hang(uint32_t now_ms) {
    uint32_t elapsed = now_ms - g_adapter.last_msg_ms;
    if (g_adapter.need_reset && !g_adapter.reset_pending) {
        return 1u;
    }
    if (g_adapter.keepalive_pending && elapsed >= (KEEP_ALIVE_TIMER * 2u)) {
        g_adapter.need_reset = 1u;
        return g_adapter.reset_pending ? 0u : 1u;
    }
    return 0u;
}

/* util.c: KeepAliveTimerHandler
 * Returns: 0 = idle/no action, 1 = send keepalive, 2 = timeout (NeedReset set) */
WASM_EXPORT uint32_t rndismp_keepalive_tick(uint32_t now_ms) {
    uint32_t elapsed;
    if (g_adapter.state != RNDISMP_STATE_READY) {
        return 0u;
    }
    elapsed = now_ms - g_adapter.last_msg_ms;
    if (elapsed < KEEP_ALIVE_TIMER) {
        return 0u;
    }
    if (g_adapter.keepalive_pending) {
        g_adapter.stats[RNDISMP_STAT_KEEPALIVE_TIMEOUT]++;
        g_adapter.need_reset = 1u;
        return 2u;
    }
    return 1u;
}

/* ------------------------------------------------------------------ */
/* Request-ID ring (request.c / rndismp.h PendingFrameList)           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rndismp_next_request_id(void) {
    uint32_t id = g_adapter.next_request_id;
    if (id == 0u) {
        id = 1u;
    }
    g_adapter.next_request_id = id + 1u;
    if (g_adapter.next_request_id == 0u) {
        g_adapter.next_request_id = 1u;
    }
    return id;
}

WASM_EXPORT uint32_t rndismp_req_pending_count(void) {
    return g_req_count;
}

WASM_EXPORT uint32_t rndismp_req_enqueue(uint32_t msg_type,
                                         uint32_t oid,
                                         uint32_t now_ms) {
    uint32_t i;
    uint32_t id;
    if (g_req_count >= RNDISMP_REQ_RING_CAP) {
        return 0u;
    }
    for (i = 0u; i < RNDISMP_REQ_RING_CAP; i++) {
        if (!g_req_ring[i].in_use) {
            id = rndismp_next_request_id();
            g_req_ring[i].in_use = 1u;
            g_req_ring[i].request_id = id;
            g_req_ring[i].msg_type = msg_type;
            g_req_ring[i].oid = oid;
            g_req_ring[i].time_sent_ms = now_ms;
            g_req_count++;
            if (msg_type == REMOTE_NDIS_KEEPALIVE_MSG) {
                g_adapter.keepalive_pending = 1u;
                g_adapter.keepalive_pending_id = id;
            }
            return id;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t rndismp_req_complete(uint32_t request_id, uint32_t status) {
    uint32_t i;
    for (i = 0u; i < RNDISMP_REQ_RING_CAP; i++) {
        if (g_req_ring[i].in_use && g_req_ring[i].request_id == request_id) {
            uint32_t mtype = g_req_ring[i].msg_type;
            g_req_ring[i].in_use = 0u;
            g_req_ring[i].request_id = 0u;
            g_req_ring[i].msg_type = 0u;
            g_req_ring[i].oid = 0u;
            g_req_ring[i].time_sent_ms = 0u;
            if (g_req_count > 0u) {
                g_req_count--;
            }
            if (mtype == REMOTE_NDIS_KEEPALIVE_MSG &&
                request_id == g_adapter.keepalive_pending_id) {
                g_adapter.keepalive_pending = 0u;
                if (status != RNDIS_STATUS_SUCCESS) {
                    g_adapter.need_reset = 1u;
                }
            }
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t rndismp_req_timeout_sweep(uint32_t now_ms,
                                               uint32_t timeout_ms) {
    uint32_t i;
    uint32_t removed = 0u;
    if (timeout_ms == 0u) {
        timeout_ms = REQUEST_TIMEOUT;
    }
    for (i = 0u; i < RNDISMP_REQ_RING_CAP; i++) {
        if (g_req_ring[i].in_use) {
            uint32_t age = now_ms - g_req_ring[i].time_sent_ms;
            if (age >= timeout_ms) {
                if (g_req_ring[i].msg_type == REMOTE_NDIS_KEEPALIVE_MSG) {
                    g_adapter.keepalive_pending = 0u;
                    g_adapter.stats[RNDISMP_STAT_KEEPALIVE_TIMEOUT]++;
                    g_adapter.need_reset = 1u;
                }
                g_req_ring[i].in_use = 0u;
                g_req_ring[i].request_id = 0u;
                g_req_ring[i].msg_type = 0u;
                g_req_ring[i].oid = 0u;
                g_req_ring[i].time_sent_ms = 0u;
                if (g_req_count > 0u) {
                    g_req_count--;
                }
                removed++;
            }
        }
    }
    return removed;
}

/* ------------------------------------------------------------------ */
/* Message type helpers (rndismp.h)                                   */
/* ------------------------------------------------------------------ */

/* rndismp.h: RNDIS_COMPLETION(_Type) */
WASM_EXPORT uint32_t rndismp_completion_type(uint32_t msg_type) {
    return msg_type | 0x80000000u;
}

/* rndismp.h: RNDISMP_MIN_MESSAGE_LENGTH(_MsgTypeField) */
WASM_EXPORT uint32_t rndismp_min_message_length(uint32_t msg_type) {
    switch (msg_type) {
        case REMOTE_NDIS_PACKET_MSG:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_PACKET_BODY;
        case REMOTE_NDIS_INITIALIZE_MSG:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_INIT_REQ_BODY;
        case REMOTE_NDIS_INITIALIZE_CMPLT:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_INIT_CMPLT_BODY;
        case REMOTE_NDIS_HALT_MSG:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_HALT_REQ_BODY;
        case REMOTE_NDIS_QUERY_MSG:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_QUERY_REQ_BODY;
        case REMOTE_NDIS_QUERY_CMPLT:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_QUERY_CMPLT_BODY;
        case REMOTE_NDIS_SET_MSG:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_SET_REQ_BODY;
        case REMOTE_NDIS_SET_CMPLT:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_SET_CMPLT_BODY;
        case REMOTE_NDIS_RESET_MSG:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_RESET_REQ_BODY;
        case REMOTE_NDIS_RESET_CMPLT:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_RESET_CMPLT_BODY;
        case REMOTE_NDIS_INDICATE_STATUS_MSG:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_INDICATE_STATUS_BODY;
        case REMOTE_NDIS_KEEPALIVE_MSG:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_KEEPALIVE_REQ_BODY;
        case REMOTE_NDIS_KEEPALIVE_CMPLT:
            return RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_KEEPALIVE_CMPLT_BODY;
        default:
            return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Control/data message builders (write to g_rndis_out)               */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t rndismp_build_initialize(uint32_t request_id,
                                              uint32_t major,
                                              uint32_t minor,
                                              uint32_t max_transfer_size) {
    uint32_t msg_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_INIT_REQ_BODY;
    zero_bytes(g_rndis_out, msg_len);
    write_le32(g_rndis_out + 0u, REMOTE_NDIS_INITIALIZE_MSG);
    write_le32(g_rndis_out + 4u, msg_len);
    write_le32(g_rndis_out + 8u, request_id);
    write_le32(g_rndis_out + 12u, major);
    write_le32(g_rndis_out + 16u, minor);
    write_le32(g_rndis_out + 20u, max_transfer_size);
    return msg_len;
}

WASM_EXPORT uint32_t rndismp_build_halt(uint32_t request_id) {
    uint32_t msg_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_HALT_REQ_BODY;
    zero_bytes(g_rndis_out, msg_len);
    write_le32(g_rndis_out + 0u, REMOTE_NDIS_HALT_MSG);
    write_le32(g_rndis_out + 4u, msg_len);
    write_le32(g_rndis_out + 8u, request_id);
    return msg_len;
}

WASM_EXPORT uint32_t rndismp_build_query(uint32_t request_id,
                                         uint32_t oid,
                                         uint32_t info_len,
                                         uint32_t vc_handle) {
    uint32_t base_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_QUERY_REQ_BODY;
    uint32_t total_len;
    if (add_overflow(base_len, info_len, &total_len) || total_len > RNDISMP_OUT_SIZE) {
        return 0u;
    }
    zero_bytes(g_rndis_out, total_len);
    write_le32(g_rndis_out + 0u, REMOTE_NDIS_QUERY_MSG);
    write_le32(g_rndis_out + 4u, total_len);
    write_le32(g_rndis_out + 8u, request_id);
    write_le32(g_rndis_out + 12u, oid);
    write_le32(g_rndis_out + 16u, info_len);
    /* InformationBufferOffset is relative to RNDIS_QUERY_REQUEST (after 8-byte header). */
    write_le32(g_rndis_out + 20u, (info_len > 0u) ? RNDIS_SIZE_QUERY_REQ_BODY : 0u);
    write_le32(g_rndis_out + 24u, vc_handle);
    if (info_len > 0u && info_len <= RNDISMP_BUF_SIZE) {
        copy_bytes(g_rndis_out + base_len, g_rndis_buf, info_len);
    }
    return total_len;
}

WASM_EXPORT uint32_t rndismp_build_set(uint32_t request_id,
                                       uint32_t oid,
                                       uint32_t info_len,
                                       uint32_t vc_handle) {
    uint32_t base_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_SET_REQ_BODY;
    uint32_t total_len;
    if (add_overflow(base_len, info_len, &total_len) || total_len > RNDISMP_OUT_SIZE) {
        return 0u;
    }
    if (info_len > RNDISMP_BUF_SIZE) {
        return 0u;
    }
    zero_bytes(g_rndis_out, base_len);
    write_le32(g_rndis_out + 0u, REMOTE_NDIS_SET_MSG);
    write_le32(g_rndis_out + 4u, total_len);
    write_le32(g_rndis_out + 8u, request_id);
    write_le32(g_rndis_out + 12u, oid);
    write_le32(g_rndis_out + 16u, info_len);
    write_le32(g_rndis_out + 20u, (info_len > 0u) ? RNDIS_SIZE_SET_REQ_BODY : 0u);
    write_le32(g_rndis_out + 24u, vc_handle);
    if (info_len > 0u) {
        copy_bytes(g_rndis_out + base_len, g_rndis_buf, info_len);
    }
    return total_len;
}

WASM_EXPORT uint32_t rndismp_build_reset(void) {
    uint32_t msg_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_RESET_REQ_BODY;
    zero_bytes(g_rndis_out, msg_len);
    write_le32(g_rndis_out + 0u, REMOTE_NDIS_RESET_MSG);
    write_le32(g_rndis_out + 4u, msg_len);
    write_le32(g_rndis_out + 8u, 0u); /* Reserved */
    return msg_len;
}

WASM_EXPORT uint32_t rndismp_build_keepalive(uint32_t request_id) {
    uint32_t msg_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_KEEPALIVE_REQ_BODY;
    zero_bytes(g_rndis_out, msg_len);
    write_le32(g_rndis_out + 0u, REMOTE_NDIS_KEEPALIVE_MSG);
    write_le32(g_rndis_out + 4u, msg_len);
    write_le32(g_rndis_out + 8u, request_id);
    return msg_len;
}

WASM_EXPORT uint32_t rndismp_build_indicate_status(uint32_t status,
                                                   uint32_t status_buf_len) {
    uint32_t base_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_INDICATE_STATUS_BODY;
    uint32_t total_len;
    if (add_overflow(base_len, status_buf_len, &total_len) || total_len > RNDISMP_OUT_SIZE) {
        return 0u;
    }
    if (status_buf_len > RNDISMP_BUF_SIZE) {
        return 0u;
    }
    zero_bytes(g_rndis_out, base_len);
    write_le32(g_rndis_out + 0u, REMOTE_NDIS_INDICATE_STATUS_MSG);
    write_le32(g_rndis_out + 4u, total_len);
    write_le32(g_rndis_out + 8u, status);
    write_le32(g_rndis_out + 12u, status_buf_len);
    /* StatusBufferOffset is relative to RNDIS_INDICATE_STATUS (after 8-byte header). */
    write_le32(g_rndis_out + 16u, (status_buf_len > 0u) ? RNDIS_SIZE_INDICATE_STATUS_BODY : 0u);
    if (status_buf_len > 0u) {
        copy_bytes(g_rndis_out + base_len, g_rndis_buf, status_buf_len);
    }
    return total_len;
}

/* Build REMOTE_NDIS_PACKET_MSG from packed g_rndis_buf:
 *   [0..data_len)                              payload
 *   [data_len..data_len+oob_len)               OOB records
 *   [data_len+oob_len..data_len+oob_len+ppi_len) per-packet info records
 * Offsets inside RNDIS_PACKET are relative to start of RNDIS_PACKET (byte 8).
 */
WASM_EXPORT uint32_t rndismp_build_packet(uint32_t data_len,
                                          uint32_t oob_len,
                                          uint32_t num_oob,
                                          uint32_t ppi_len,
                                          uint32_t vc_handle) {
    uint32_t src_total;
    uint32_t data_off = 0u;
    uint32_t oob_off = 0u;
    uint32_t ppi_off = 0u;
    uint32_t body_off = RNDIS_SIZE_PACKET_BODY;
    uint32_t total_len;
    uint32_t aligned_len;

    if (add_overflow(data_len, oob_len, &src_total) ||
        add_overflow(src_total, ppi_len, &src_total) ||
        src_total > RNDISMP_BUF_SIZE) {
        return 0u;
    }

    if (data_len > 0u) {
        data_off = body_off;
        if (add_overflow(body_off, data_len, &body_off)) {
            return 0u;
        }
    }
    if (oob_len > 0u) {
        uint32_t pad_off = align_up(body_off, RNDIS_PACKET_MESSAGE_BOUNDARY);
        if (pad_off == 0u) {
            return 0u;
        }
        body_off = pad_off;
        oob_off = body_off;
        if (add_overflow(body_off, oob_len, &body_off)) {
            return 0u;
        }
    } else {
        num_oob = 0u;
    }
    if (ppi_len > 0u) {
        uint32_t pad_off = align_up(body_off, RNDIS_PACKET_MESSAGE_BOUNDARY);
        if (pad_off == 0u) {
            return 0u;
        }
        body_off = pad_off;
        ppi_off = body_off;
        if (add_overflow(body_off, ppi_len, &body_off)) {
            return 0u;
        }
    }

    if (add_overflow(RNDIS_MSG_HDR_SIZE, body_off, &total_len)) {
        return 0u;
    }
    aligned_len = align_up(total_len, RNDIS_PACKET_MESSAGE_BOUNDARY);
    if (aligned_len == 0u || aligned_len > RNDISMP_OUT_SIZE) {
        return 0u;
    }

    zero_bytes(g_rndis_out, aligned_len);
    write_le32(g_rndis_out + 0u, REMOTE_NDIS_PACKET_MSG);
    write_le32(g_rndis_out + 4u, aligned_len);
    /* RNDIS_PACKET starts at g_rndis_out + 8 */
    write_le32(g_rndis_out + 8u, data_off);
    write_le32(g_rndis_out + 12u, data_len);
    write_le32(g_rndis_out + 16u, oob_off);
    write_le32(g_rndis_out + 20u, oob_len);
    write_le32(g_rndis_out + 24u, num_oob);
    write_le32(g_rndis_out + 28u, ppi_off);
    write_le32(g_rndis_out + 32u, ppi_len);
    write_le32(g_rndis_out + 36u, vc_handle);
    write_le32(g_rndis_out + 40u, 0u); /* Reserved */

    if (data_len > 0u) {
        copy_bytes(g_rndis_out + RNDIS_MSG_HDR_SIZE + data_off, g_rndis_buf, data_len);
    }
    if (oob_len > 0u) {
        copy_bytes(g_rndis_out + RNDIS_MSG_HDR_SIZE + oob_off, g_rndis_buf + data_len, oob_len);
    }
    if (ppi_len > 0u) {
        copy_bytes(g_rndis_out + RNDIS_MSG_HDR_SIZE + ppi_off,
                   g_rndis_buf + data_len + oob_len, ppi_len);
    }
    return aligned_len;
}

/* ------------------------------------------------------------------ */
/* Validation & parsing (rndismp.c, request.c, receive.c)             */
/* ------------------------------------------------------------------ */

static uint32_t validate_region(uint32_t pkt_len,
                                uint32_t rel_off,
                                uint32_t reg_len,
                                uint32_t min_off) {
    uint32_t end;
    if (reg_len == 0u) {
        return RNDIS_STATUS_SUCCESS;
    }
    if (rel_off < min_off) {
        return RNDIS_STATUS_INVALID_DATA;
    }
    if (add_overflow(rel_off, reg_len, &end) || end > pkt_len) {
        return RNDIS_STATUS_INVALID_LENGTH;
    }
    return RNDIS_STATUS_SUCCESS;
}

/* Validate OOB/PerPacketInfo TLV record chain (Size, Type, InfoOffset). */
static uint32_t validate_tlv_chain(uint32_t pkt_base,
                                   uint32_t pkt_len,
                                   uint32_t rel_off,
                                   uint32_t total_len,
                                   uint32_t expected_count,
                                   uint32_t check_count) {
    uint32_t st;
    uint32_t rem = total_len;
    uint32_t cur = rel_off;
    uint32_t count = 0u;

    if (total_len == 0u) {
        if (check_count && expected_count != 0u) {
            return RNDIS_STATUS_INVALID_DATA;
        }
        return RNDIS_STATUS_SUCCESS;
    }
    st = validate_region(pkt_len, rel_off, total_len, RNDIS_SIZE_PACKET_BODY);
    if (st != RNDIS_STATUS_SUCCESS) {
        return st;
    }
    while (rem > 0u) {
        uint32_t abs_pos;
        uint32_t rec_size;
        uint32_t info_off;
        if (rem < RNDIS_SIZE_OOBD_HDR) {
            return RNDIS_STATUS_BUFFER_TOO_SHORT;
        }
        abs_pos = pkt_base + cur;
        rec_size = read_le32(g_rndis_buf + abs_pos);
        info_off = read_le32(g_rndis_buf + abs_pos + 8u);
        if (rec_size < RNDIS_SIZE_OOBD_HDR || rec_size > rem) {
            return RNDIS_STATUS_INVALID_LENGTH;
        }
        if (info_off != 0u && info_off > rec_size) {
            return RNDIS_STATUS_INVALID_DATA;
        }
        rem -= rec_size;
        cur += rec_size;
        count++;
    }
    if (check_count && count != expected_count) {
        return RNDIS_STATUS_INVALID_DATA;
    }
    return RNDIS_STATUS_SUCCESS;
}

/* receive.c: validate REMOTE_NDIS_PACKET_MSG header, data, OOBD, and PerPacketInfo */
WASM_EXPORT uint32_t rndismp_validate_packet_msg(uint32_t msg_offset,
                                                 uint32_t total_len) {
    uint32_t min_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_PACKET_BODY;
    uint32_t msg_type;
    uint32_t msg_len;
    uint32_t pkt_base;
    uint32_t pkt_len;
    uint32_t data_off, data_len;
    uint32_t oob_off, oob_len, num_oob;
    uint32_t ppi_off, ppi_len;
    uint32_t st;
    uint32_t end_off;

    if (total_len > RNDISMP_BUF_SIZE || msg_offset > total_len) {
        return RNDIS_STATUS_INVALID_LENGTH;
    }
    if (total_len - msg_offset < min_len) {
        return RNDIS_STATUS_BUFFER_TOO_SHORT;
    }

    msg_type = read_le32(g_rndis_buf + msg_offset);
    msg_len = read_le32(g_rndis_buf + msg_offset + 4u);
    if (msg_type != REMOTE_NDIS_PACKET_MSG) {
        return RNDIS_STATUS_INVALID_PACKET;
    }
    if (msg_len < min_len) {
        return RNDIS_STATUS_BUFFER_TOO_SHORT;
    }
    if (add_overflow(msg_offset, msg_len, &end_off) || end_off > total_len) {
        return RNDIS_STATUS_INVALID_LENGTH;
    }

    pkt_base = msg_offset + RNDIS_MSG_HDR_SIZE;
    pkt_len = msg_len - RNDIS_MSG_HDR_SIZE;

    data_off = read_le32(g_rndis_buf + pkt_base + 0u);
    data_len = read_le32(g_rndis_buf + pkt_base + 4u);
    oob_off  = read_le32(g_rndis_buf + pkt_base + 8u);
    oob_len  = read_le32(g_rndis_buf + pkt_base + 12u);
    num_oob  = read_le32(g_rndis_buf + pkt_base + 16u);
    ppi_off  = read_le32(g_rndis_buf + pkt_base + 20u);
    ppi_len  = read_le32(g_rndis_buf + pkt_base + 24u);

    st = validate_region(pkt_len, data_off, data_len, RNDIS_SIZE_PACKET_BODY);
    if (st != RNDIS_STATUS_SUCCESS) {
        return st;
    }
    st = validate_tlv_chain(pkt_base, pkt_len, oob_off, oob_len, num_oob, 1u);
    if (st != RNDIS_STATUS_SUCCESS) {
        return st;
    }
    st = validate_tlv_chain(pkt_base, pkt_len, ppi_off, ppi_len, 0u, 0u);
    if (st != RNDIS_STATUS_SUCCESS) {
        return st;
    }
    return RNDIS_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t rndismp_validate_message(uint32_t total_len) {
    uint32_t msg_type;
    uint32_t msg_len;
    uint32_t min_len;
    uint32_t body_len;

    if (total_len > RNDISMP_BUF_SIZE || total_len < RNDIS_MSG_HDR_SIZE) {
        return RNDIS_STATUS_BUFFER_TOO_SHORT;
    }
    msg_type = read_le32(g_rndis_buf + 0u);
    msg_len = read_le32(g_rndis_buf + 4u);
    min_len = rndismp_min_message_length(msg_type);
    if (min_len == 0u) {
        return RNDIS_STATUS_NOT_SUPPORTED;
    }
    if (msg_len < min_len) {
        return RNDIS_STATUS_BUFFER_TOO_SHORT;
    }
    if (msg_len > total_len) {
        return RNDIS_STATUS_INVALID_LENGTH;
    }
    body_len = msg_len - RNDIS_MSG_HDR_SIZE;

    if (msg_type == REMOTE_NDIS_PACKET_MSG) {
        return rndismp_validate_packet_msg(0u, total_len);
    }
    if (msg_type == REMOTE_NDIS_QUERY_CMPLT) {
        uint32_t info_len = read_le32(g_rndis_buf + 16u);
        uint32_t info_off = read_le32(g_rndis_buf + 20u);
        return validate_region(body_len, info_off, info_len, RNDIS_SIZE_QUERY_CMPLT_BODY);
    }
    if (msg_type == REMOTE_NDIS_INDICATE_STATUS_MSG) {
        uint32_t sb_len = read_le32(g_rndis_buf + 12u);
        uint32_t sb_off = read_le32(g_rndis_buf + 16u);
        return validate_region(body_len, sb_off, sb_len, RNDIS_SIZE_INDICATE_STATUS_BODY);
    }
    if (msg_type == REMOTE_NDIS_INITIALIZE_CMPLT) {
        uint32_t af_off = read_le32(g_rndis_buf + 44u);
        uint32_t af_sz = read_le32(g_rndis_buf + 48u);
        return validate_region(body_len, af_off, af_sz, RNDIS_SIZE_INIT_CMPLT_BODY);
    }
    return RNDIS_STATUS_SUCCESS;
}

/* Parse an incoming RNDIS message in g_rndis_buf, update adapter state/stats,
 * complete matching request-ring entries, and write parsed summary words to
 * g_rndis_out:
 *   [0] msg_type, [4] msg_len, [8] request_id (or 0), [12] status (or 0),
 *   [16] extra0,  [20] extra1.
 * Returns RNDIS_STATUS_SUCCESS on valid parse, otherwise error status.
 */
WASM_EXPORT uint32_t rndismp_parse_message(uint32_t total_len) {
    uint32_t st = rndismp_validate_message(total_len);
    uint32_t msg_type;
    uint32_t msg_len;
    uint32_t req_id = 0u;
    uint32_t status = RNDIS_STATUS_SUCCESS;
    uint32_t extra0 = 0u;
    uint32_t extra1 = 0u;

    zero_bytes(g_rndis_out, 24u);
    if (st != RNDIS_STATUS_SUCCESS) {
        write_le32(g_rndis_out + 12u, st);
        return st;
    }

    msg_type = read_le32(g_rndis_buf + 0u);
    msg_len = read_le32(g_rndis_buf + 4u);

    switch (msg_type) {
        case REMOTE_NDIS_INITIALIZE_CMPLT: {
            uint32_t major = read_le32(g_rndis_buf + 16u);
            uint32_t minor = read_le32(g_rndis_buf + 20u);
            uint32_t dflags = read_le32(g_rndis_buf + 24u);
            uint32_t medium = read_le32(g_rndis_buf + 28u);
            uint32_t max_pkts = read_le32(g_rndis_buf + 32u);
            uint32_t max_xfer = read_le32(g_rndis_buf + 36u);
            uint32_t align_f = read_le32(g_rndis_buf + 40u);
            req_id = read_le32(g_rndis_buf + 8u);
            status = read_le32(g_rndis_buf + 12u);
            g_adapter.last_init_status = status;
            if (status == RNDIS_STATUS_SUCCESS) {
                st = rndismp_adapter_set_device_caps(
                    major, minor, dflags, medium, max_pkts, max_xfer, align_f);
                if (st != RNDIS_STATUS_SUCCESS) {
                    status = st;
                }
            }
            rndismp_req_complete(req_id, status);
            extra0 = medium;
            extra1 = max_xfer;
            break;
        }
        case REMOTE_NDIS_QUERY_CMPLT:
            req_id = read_le32(g_rndis_buf + 8u);
            status = read_le32(g_rndis_buf + 12u);
            extra0 = read_le32(g_rndis_buf + 16u); /* InformationBufferLength */
            extra1 = read_le32(g_rndis_buf + 20u); /* InformationBufferOffset */
            g_adapter.last_query_status = status;
            rndismp_req_complete(req_id, status);
            break;
        case REMOTE_NDIS_SET_CMPLT:
            req_id = read_le32(g_rndis_buf + 8u);
            status = read_le32(g_rndis_buf + 12u);
            g_adapter.last_set_status = status;
            rndismp_req_complete(req_id, status);
            break;
        case REMOTE_NDIS_RESET_CMPLT:
            status = read_le32(g_rndis_buf + 8u);
            extra0 = read_le32(g_rndis_buf + 12u); /* AddressingReset */
            rndismp_adapter_complete_reset(status, extra0);
            break;
        case REMOTE_NDIS_KEEPALIVE_CMPLT:
            req_id = read_le32(g_rndis_buf + 8u);
            status = read_le32(g_rndis_buf + 12u);
            if (!rndismp_req_complete(req_id, status)) {
                if (req_id == g_adapter.keepalive_pending_id) {
                    g_adapter.keepalive_pending = 0u;
                    if (status != RNDIS_STATUS_SUCCESS) {
                        g_adapter.need_reset = 1u;
                    }
                }
            }
            break;
        case REMOTE_NDIS_INDICATE_STATUS_MSG:
            status = read_le32(g_rndis_buf + 8u);
            extra0 = read_le32(g_rndis_buf + 12u); /* StatusBufferLength */
            extra1 = read_le32(g_rndis_buf + 16u); /* StatusBufferOffset */
            g_adapter.last_indicate_status = status;
            if (status == RNDIS_STATUS_MEDIA_CONNECT) {
                g_adapter.media_state = RNdisMediaStateConnected;
            } else if (status == RNDIS_STATUS_MEDIA_DISCONNECT) {
                g_adapter.media_state = RNdisMediaStateDisconnected;
            }
            break;
        case REMOTE_NDIS_PACKET_MSG:
            extra0 = read_le32(g_rndis_buf + 12u); /* DataLength */
            extra1 = read_le32(g_rndis_buf + 36u); /* VcHandle */
            g_adapter.stats[RNDISMP_STAT_RECV_OK]++;
            break;
        default:
            break;
    }

    write_le32(g_rndis_out + 0u, msg_type);
    write_le32(g_rndis_out + 4u, msg_len);
    write_le32(g_rndis_out + 8u, req_id);
    write_le32(g_rndis_out + 12u, status);
    write_le32(g_rndis_out + 16u, extra0);
    write_le32(g_rndis_out + 20u, extra1);
    return RNDIS_STATUS_SUCCESS;
}

/* receive.c: walk a batch of concatenated REMOTE_NDIS_PACKET_MSG frames */
WASM_EXPORT uint32_t rndismp_process_packet_batch(uint32_t total_len) {
    uint32_t offset = 0u;
    uint32_t valid_count = 0u;
    uint32_t min_len = RNDIS_MSG_HDR_SIZE + RNDIS_SIZE_PACKET_BODY;

    if (total_len > RNDISMP_BUF_SIZE) {
        g_adapter.stats[RNDISMP_STAT_RECV_ERROR]++;
        return 0u;
    }

    while (offset < total_len && (total_len - offset) >= min_len) {
        uint32_t st = rndismp_validate_packet_msg(offset, total_len);
        uint32_t msg_len;
        if (st != RNDIS_STATUS_SUCCESS) {
            g_adapter.stats[RNDISMP_STAT_RECV_ERROR]++;
            break;
        }
        msg_len = read_le32(g_rndis_buf + offset + 4u);
        g_adapter.stats[RNDISMP_STAT_RECV_OK]++;
        valid_count++;
        offset += msg_len;
        if (valid_count >= MAX_RECV_PACKETS_IN_MSG) {
            break;
        }
    }
    return valid_count;
}
