/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Service
 * Event Processor (EP) and Event Log Replication (evtlog).
 *
 * Sources referenced:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/ep/epp.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/ep/event.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/inc/ep.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/evtlog/evtlogp.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/evtlog/evtlog.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/evtlog/simpleq.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/evtlog/simpleq.c
 *
 * Constraints:
 *   - No libc, no heap, no memcpy/memset/struct assignment copies.
 *   - All public ABI parameters and return values use uint32_t / uint8_t.
 *   - 64-bit CLUSTER_EVENT masks are split into (lo, hi) uint32_t pairs to
 *     avoid emitting compiler runtime helpers such as __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * NT 5.1 status codes and basic constants
 * ------------------------------------------------------------------------- */
#define ERROR_SUCCESS           0u
#define ERROR_INVALID_PARAMETER 87u
#define ERROR_INVALID_DATA      13u
#define ERROR_NOT_ENOUGH_MEMORY 8u
#define ERROR_INSUFFICIENT_BUFFER 122u
#define ERROR_FULL              28u
#define ERROR_NO_MORE_ITEMS     259u

/* -------------------------------------------------------------------------
 * Constants from ep/epp.h and inc/ep.h
 * ------------------------------------------------------------------------- */
#define NUMBER_OF_COMPONENTS    5u
#define EP_MAX_CACHED_EVENTS    20u

/* EpQuadAlign(size) from ep/epp.h */
#define EP_QUAD_ALIGN(size)     ((((size) / 8u) + 1u) * 8u)

/* EP event context flags from inc/ep.h */
#define EP_DEREF_CONTEXT        0x00000001u
#define EP_FREE_CONTEXT         0x00000002u
#define EP_CONTEXT_VALID        0x00000004u

/* EVENT_PROCESSOR_STATE from inc/ep.h */
#define EP_STATE_INITING        0u
#define EP_STATE_ONLINE         1u
#define EP_STATE_EXITING        2u

/* CLUSTER_EVENT low 32-bit flags from inc/ep.h */
#define CLUSTER_EVENT_ONLINE_LO                     0x00000001u
#define CLUSTER_EVENT_SHUTDOWN_LO                   0x00000002u
#define CLUSTER_EVENT_NODE_UP_LO                    0x00000004u
#define CLUSTER_EVENT_NODE_DOWN_LO                  0x00000008u
#define CLUSTER_EVENT_NODE_CHANGE_LO                0x00000010u
#define CLUSTER_EVENT_NODE_ADDED_LO                 0x00000020u
#define CLUSTER_EVENT_NODE_DELETED_LO               0x00000040u
#define CLUSTER_EVENT_NODE_PROPERTY_CHANGE_LO       0x00000080u
#define CLUSTER_EVENT_NODE_JOIN_LO                  0x00000100u
#define CLUSTER_EVENT_GROUP_ONLINE_LO               0x00000200u
#define CLUSTER_EVENT_GROUP_OFFLINE_LO              0x00000400u
#define CLUSTER_EVENT_GROUP_FAILED_LO               0x00000800u
#define CLUSTER_EVENT_GROUP_CHANGE_LO               0x00001000u
#define CLUSTER_EVENT_GROUP_ADDED_LO                0x00002000u
#define CLUSTER_EVENT_GROUP_DELETED_LO              0x00004000u
#define CLUSTER_EVENT_GROUP_PROPERTY_CHANGE_LO      0x00008000u
#define CLUSTER_EVENT_RESOURCE_ONLINE_LO            0x00010000u
#define CLUSTER_EVENT_RESOURCE_OFFLINE_LO           0x00020000u
#define CLUSTER_EVENT_RESOURCE_FAILED_LO            0x00040000u
#define CLUSTER_EVENT_RESOURCE_CHANGE_LO            0x00080000u
#define CLUSTER_EVENT_RESOURCE_ADDED_LO             0x00100000u
#define CLUSTER_EVENT_RESOURCE_DELETED_LO           0x00200000u
#define CLUSTER_EVENT_RESOURCE_PROPERTY_CHANGE_LO   0x00400000u
#define CLUSTER_EVENT_RESTYPE_ADDED_LO              0x00800000u
#define CLUSTER_EVENT_RESTYPE_DELETED_LO            0x01000000u
#define CLUSTER_EVENT_PROPERTY_CHANGE_LO            0x02000000u
#define CLUSTER_EVENT_NETWORK_UNAVAILABLE_LO        0x04000000u
#define CLUSTER_EVENT_NETWORK_DOWN_LO               0x08000000u
#define CLUSTER_EVENT_NETWORK_PARTITIONED_LO        0x10000000u
#define CLUSTER_EVENT_NETWORK_UP_LO                 0x20000000u
#define CLUSTER_EVENT_NETWORK_PROPERTY_CHANGE_LO    0x40000000u
#define CLUSTER_EVENT_NETWORK_ADDED_LO              0x80000000u

/* CLUSTER_EVENT high 32-bit flags (bits 32..43) from inc/ep.h */
#define CLUSTER_EVENT_NETWORK_DELETED_HI            0x00000001u
#define CLUSTER_EVENT_NETINTERFACE_UNAVAILABLE_HI   0x00000002u
#define CLUSTER_EVENT_NETINTERFACE_FAILED_HI        0x00000004u
#define CLUSTER_EVENT_NETINTERFACE_UNREACHABLE_HI   0x00000008u
#define CLUSTER_EVENT_NETINTERFACE_UP_HI            0x00000010u
#define CLUSTER_EVENT_NETINTERFACE_PROP_CHANGE_HI   0x00000020u
#define CLUSTER_EVENT_NETINTERFACE_ADDED_HI         0x00000040u
#define CLUSTER_EVENT_NETINTERFACE_DELETED_HI       0x00000080u
#define CLUSTER_EVENT_NODE_DOWN_EX_HI               0x00000100u
#define CLUSTER_EVENT_API_NODE_UP_HI                0x00000200u
#define CLUSTER_EVENT_API_NODE_SHUTTINGDOWN_HI      0x00000400u
#define CLUSTER_EVENT_RESTYPE_PROPERTY_CHANGE_HI    0x00000800u

#define CLUSTER_EVENT_ALL_LO                        0xFFFFFFFFu
#define CLUSTER_EVENT_ALL_HI                        0x00000FFFu

/* -------------------------------------------------------------------------
 * Constants from evtlog/simpleq.h and evtlog/evtlog.c
 * ------------------------------------------------------------------------- */
#define SQB_ALIGNMENT           4u
#define SQB_HEADER_SIZE         4u
#define SQB_INFLATE_SIZE(size)  (((size) + (SQB_ALIGNMENT - 1u)) & ~(SQB_ALIGNMENT - 1u))
#define SQB_PAYLOAD_TO_BLOCK(n) SQB_INFLATE_SIZE((n) + SQB_HEADER_SIZE)

#define OUTGOING_PROPAGATION_ENABLED    0x00000001u
#define TRACE_EVERYTHING_ENABLED        0x00001000u
#define PROPAGATION_ENABLED             OUTGOING_PROPAGATION_ENABLED

/* Queue sizes from evtlog/evtlog.c */
#define OUTGOING_QUEUE_SIZE             16384u
#define INCOMING_QUEUE_SIZE             (OUTGOING_QUEUE_SIZE * 3u)
#define DROPPED_DATA_NOTIFY_INTERVAL    120u
#define CHECK_CLUSTER_REGISTRY_EVERY    10u

/* CLUSTER_MAKE_VERSION(NT5_MAJOR_VERSION=5, 1978) from evtlog/evtlog.c */
#define ASYNC_EVTLOG_REPLICATION_VER    ((5u << 16) | 1978u)
#define CLUSTER_MIN_NODE_ID             1u
#define CLUSTER_DEFAULT_MAX_NODES       16u
#define OLD_PROPAGATE_SENTINEL          0xCAFEBABEu

/* -------------------------------------------------------------------------
 * Static byte helpers (no libc memcpy/memset)
 * ------------------------------------------------------------------------- */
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

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* -------------------------------------------------------------------------
 * Event Processor (EP) state (from ep/epp.h and ep/event.c)
 * ------------------------------------------------------------------------- */
typedef struct {
    uint32_t mask_lo;
    uint32_t mask_hi;
    uint32_t routine_id;
    uint32_t hit_count;
    uint32_t last_event_lo;
    uint32_t last_event_hi;
    uint32_t last_context;
    uint32_t active;
} EP_DISPATCH_ENTRY;

typedef struct {
    uint32_t id_lo;
    uint32_t id_hi;
    uint32_t flags;
    uint32_t context;
    uint32_t seq;
} EP_EVENT;

static uint32_t g_ep_state = EP_STATE_INITING;
static uint32_t g_ep_handler_count = 0u;
static uint32_t g_ep_sync_handler_count = 0u;
static uint32_t g_ep_shutdown_requested = 0u;
static uint32_t g_ep_om_ref_count = 0u;
static uint32_t g_ep_om_deref_count = 0u;
static uint32_t g_ep_free_count = 0u;
static uint32_t g_ep_logged_events = 0u;
static uint32_t g_ep_next_seq = 1u;

static EP_DISPATCH_ENTRY g_ep_async_table[NUMBER_OF_COMPONENTS];
static EP_DISPATCH_ENTRY g_ep_sync_table[NUMBER_OF_COMPONENTS];

/* Ring buffer replacing EventPool (EP_MAX_CACHED_EVENTS = 20). */
static EP_EVENT g_ep_ring[EP_MAX_CACHED_EVENTS];
static uint32_t g_ep_ring_head = 0u;
static uint32_t g_ep_ring_tail = 0u;
static uint32_t g_ep_ring_count = 0u;
static uint32_t g_ep_ring_dropped = 0u;

/* Scratch buffer for reading/writing payloads across WASM boundary. */
#define IO_SCRATCH_SIZE 4096u
static uint8_t g_io_scratch[IO_SCRATCH_SIZE];

/* -------------------------------------------------------------------------
 * Event Log Replication SimpleQueue state (from evtlog/simpleq.h & simpleq.c)
 * ------------------------------------------------------------------------- */
typedef struct {
    uint8_t *buf;
    uint32_t size;
    uint32_t head;
    uint32_t tail;
    uint32_t wrap;      /* 0 when tail <= head (not wrapped) */
    uint32_t empty;
    uint32_t enabled;
    uint32_t read_in_progress;
    uint32_t data_available_notifies;
    uint32_t dropped_count;
    uint32_t dropped_size;
    uint32_t dropped_notify_count;
    uint32_t last_notified_dropped;
    uint32_t notify_interval_sec;
    uint32_t next_notify_sec;
    uint32_t total_pushed;
    uint32_t total_popped;
    uint32_t total_dropped_oldest;
    uint32_t last_read_begin;
    uint32_t last_read_end;
} SIMPLEQUEUE_STATE;

static uint8_t g_outgoing_buf[OUTGOING_QUEUE_SIZE];
static uint8_t g_incoming_buf[INCOMING_QUEUE_SIZE];

static SIMPLEQUEUE_STATE g_outgoing_q;
static SIMPLEQUEUE_STATE g_incoming_q;

/* evtlog.c replication and filter state */
static uint32_t g_ev_initialized = 0u;
static uint32_t g_ev_local_node_id = CLUSTER_MIN_NODE_ID;
static uint32_t g_ev_up_node_set = 0u;
static uint32_t g_ev_node_propagate = PROPAGATION_ENABLED;
static uint32_t g_ev_cluster_propagate = PROPAGATION_ENABLED;
static uint32_t g_ev_old_propagate_state = OLD_PROPAGATE_SENTINEL;
static uint32_t g_ev_trace_everything = 0u;
static uint32_t g_ev_last_fail_hour = 0xFFFFu;
static uint32_t g_ev_last_fail_day = 0xFFFFu;
static uint32_t g_ev_next_reg_check_sec = 0u;
static uint32_t g_ev_reg_checks = 0u;
static uint32_t g_ev_seq_out = 0u;
static uint32_t g_ev_seq_in = 0u;
static uint32_t g_ev_malformed_packets = 0u;
static uint32_t g_ev_broadcast_batches = 0u;
static uint32_t g_ev_broadcast_targets = 0u;
static uint32_t g_ev_writer_records = 0u;

/* Per-node replication sequence tracking (1-indexed node IDs up to 16). */
static uint32_t g_ev_node_last_seq[CLUSTER_DEFAULT_MAX_NODES + 1u];

/* -------------------------------------------------------------------------
 * Internal SimpleQueue helpers (matching simpleq.c semantics)
 * ------------------------------------------------------------------------- */
static void sq_init(SIMPLEQUEUE_STATE *q, uint8_t *buf, uint32_t size, uint32_t notify_interval_sec) {
    uint32_t inflated = SQB_INFLATE_SIZE(size);
    if (inflated > size) {
        inflated = size & ~(SQB_ALIGNMENT - 1u);
    }
    q->buf = buf;
    q->size = inflated;
    q->head = 0u;
    q->tail = 0u;
    q->wrap = 0u;
    q->empty = 1u;
    q->enabled = 1u;
    q->read_in_progress = 0u;
    q->data_available_notifies = 0u;
    q->dropped_count = 0u;
    q->dropped_size = 0u;
    q->dropped_notify_count = 0u;
    q->last_notified_dropped = 0u;
    q->notify_interval_sec = notify_interval_sec;
    q->next_notify_sec = notify_interval_sec;
    q->total_pushed = 0u;
    q->total_popped = 0u;
    q->total_dropped_oldest = 0u;
    q->last_read_begin = 0u;
    q->last_read_end = 0u;
    zero_bytes(buf, inflated);
}

static uint32_t sq_try_add(SIMPLEQUEUE_STATE *q, uint32_t payload_size, const uint8_t *payload) {
    uint32_t block_size = SQB_PAYLOAD_TO_BLOCK(payload_size);

    if (!q->enabled) {
        return 0u;
    }
    if (block_size > q->size || payload_size > (q->size - SQB_HEADER_SIZE)) {
        q->dropped_count += 1u;
        q->dropped_size += payload_size;
        return 0u;
    }

    if (q->wrap != 0u) {
        if (q->head + block_size > q->tail) {
            q->dropped_count += 1u;
            q->dropped_size += payload_size;
            return 0u;
        }
    } else {
        /* Guard against writing into unconsumed tail when empty is false and head == tail. */
        if (!q->empty && q->head == q->tail) {
            q->dropped_count += 1u;
            q->dropped_size += payload_size;
            return 0u;
        }
        if (q->size - q->head < block_size) {
            if (q->tail < block_size) {
                q->dropped_count += 1u;
                q->dropped_size += payload_size;
                return 0u;
            }
            q->wrap = q->head;
            q->head = 0u;
        }
    }

    write_u32_le(q->buf + q->head, payload_size);
    if (payload_size > 0u) {
        copy_bytes(q->buf + q->head + SQB_HEADER_SIZE, payload, payload_size);
    }
    q->head += block_size;
    q->empty = 0u;
    q->total_pushed += 1u;

    if (!q->read_in_progress) {
        q->read_in_progress = 1u;
        q->data_available_notifies += 1u;
    }
    return 1u;
}

static uint32_t sq_read_one(SIMPLEQUEUE_STATE *q, uint32_t *out_begin, uint32_t *out_end) {
    uint32_t payload_size;
    uint32_t block_size;

    if (q->empty) {
        q->read_in_progress = 0u;
        return 0u;
    }
    if (q->wrap != 0u) {
        if (q->tail == q->wrap) {
            q->tail = 0u;
            q->wrap = 0u;
        }
    }
    payload_size = read_u32_le(q->buf + q->tail);
    block_size = SQB_PAYLOAD_TO_BLOCK(payload_size);
    *out_begin = q->tail;
    *out_end = q->tail + block_size;
    q->last_read_begin = *out_begin;
    q->last_read_end = *out_end;
    return 1u;
}

static uint32_t sq_read_all(SIMPLEQUEUE_STATE *q, uint32_t *out_begin, uint32_t *out_end) {
    if (q->empty) {
        q->read_in_progress = 0u;
        return 0u;
    }
    if (q->wrap != 0u) {
        if (q->tail == q->wrap) {
            q->tail = 0u;
            *out_begin = 0u;
            *out_end = q->head;
            q->wrap = 0u;
        } else {
            *out_begin = q->tail;
            *out_end = q->wrap;
        }
    } else {
        *out_begin = q->tail;
        *out_end = q->head;
    }
    q->last_read_begin = *out_begin;
    q->last_read_end = *out_end;
    return 1u;
}

static uint32_t sq_read_complete(SIMPLEQUEUE_STATE *q, uint32_t new_tail) {
    uint32_t more_data;
    q->tail = new_tail;
    if (q->wrap != 0u && q->tail == q->wrap) {
        q->tail = 0u;
        q->wrap = 0u;
    }
    if (q->tail == q->head && q->wrap == 0u) {
        q->empty = 1u;
        more_data = 0u;
    } else {
        more_data = 1u;
    }
    q->read_in_progress = more_data;
    return more_data;
}

/* Drop-oldest helper built on top of simpleq blocks. */
static uint32_t sq_drop_oldest_one(SIMPLEQUEUE_STATE *q) {
    uint32_t begin = 0u;
    uint32_t end = 0u;
    uint32_t payload_size;
    if (!sq_read_one(q, &begin, &end)) {
        return 0u;
    }
    payload_size = read_u32_le(q->buf + begin);
    q->dropped_count += 1u;
    q->dropped_size += payload_size;
    q->total_dropped_oldest += 1u;
    sq_read_complete(q, end);
    return 1u;
}

static uint32_t sq_push_drop_oldest(SIMPLEQUEUE_STATE *q, uint32_t payload_size, const uint8_t *payload) {
    uint32_t block_size = SQB_PAYLOAD_TO_BLOCK(payload_size);
    if (!q->enabled || block_size > q->size || payload_size > (q->size - SQB_HEADER_SIZE)) {
        q->dropped_count += 1u;
        q->dropped_size += payload_size;
        return 0u;
    }
    while (!sq_try_add(q, payload_size, payload)) {
        /* Undo the counted drop from sq_try_add so we count only dropped-oldest blocks. */
        q->dropped_count -= 1u;
        q->dropped_size -= payload_size;
        if (!sq_drop_oldest_one(q)) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t sq_check_dropped(SIMPLEQUEUE_STATE *q, uint32_t now_flag, uint32_t current_sec) {
    if (q->dropped_count != 0u && (now_flag != 0u || current_sec > q->next_notify_sec)) {
        uint32_t reported = q->dropped_count;
        q->last_notified_dropped = reported;
        q->dropped_notify_count += 1u;
        q->dropped_count = 0u;
        q->dropped_size = 0u;
        q->next_notify_sec = current_sec + q->notify_interval_sec;
        return reported;
    }
    return 0u;
}

static SIMPLEQUEUE_STATE *select_queue(uint32_t queue_id) {
    if (queue_id == 0u) {
        return &g_outgoing_q;
    }
    return &g_incoming_q;
}

/* -------------------------------------------------------------------------
 * Internal EP helpers (from ep/event.c)
 * ------------------------------------------------------------------------- */
static void ep_log_event(uint32_t id_lo, uint32_t id_hi) {
    /* EppLogEvent logs ONLINE, SHUTDOWN, NODE_UP, NODE_DOWN, NODE_DOWN_EX. */
    if ((id_lo & (CLUSTER_EVENT_ONLINE_LO |
                  CLUSTER_EVENT_SHUTDOWN_LO |
                  CLUSTER_EVENT_NODE_UP_LO |
                  CLUSTER_EVENT_NODE_DOWN_LO)) != 0u ||
        (id_hi & CLUSTER_EVENT_NODE_DOWN_EX_HI) != 0u) {
        g_ep_logged_events += 1u;
    }
}

static void ep_apply_post_context(uint32_t flags, uint32_t context) {
    (void)context;
    if ((flags & EP_CONTEXT_VALID) != 0u) {
        if ((flags & EP_DEREF_CONTEXT) != 0u) {
            g_ep_om_deref_count += 1u;
        }
        if ((flags & EP_FREE_CONTEXT) != 0u) {
            g_ep_free_count += 1u;
        }
    }
}

static uint32_t ep_dispatch_table(
    EP_DISPATCH_ENTRY *table,
    uint32_t id_lo,
    uint32_t id_hi,
    uint32_t context
) {
    uint32_t i;
    uint32_t delivered = 0u;

    for (i = 0u; i < NUMBER_OF_COMPONENTS; i++) {
        if (!table[i].active) {
            continue;
        }
        if (((table[i].mask_lo & id_lo) | (table[i].mask_hi & id_hi)) == 0u) {
            continue;
        }
        table[i].hit_count += 1u;
        table[i].last_event_lo = id_lo;
        table[i].last_event_hi = id_hi;
        table[i].last_context = context;
        delivered += 1u;
    }
    return delivered;
}

static void ev_apply_propagate_state(void) {
    uint32_t effective = g_ev_node_propagate & g_ev_cluster_propagate;
    if (effective != g_ev_old_propagate_state) {
        if ((effective & OUTGOING_PROPAGATION_ENABLED) != 0u) {
            g_outgoing_q.enabled = 1u;
        } else {
            g_outgoing_q.enabled = 0u;
        }
        if ((effective & TRACE_EVERYTHING_ENABLED) != 0u) {
            g_ev_trace_everything = 1u;
        } else {
            g_ev_trace_everything = 0u;
        }
        g_ev_old_propagate_state = effective;
    }
}

/* -------------------------------------------------------------------------
 * Exported EP API
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t ep_quad_align(uint32_t size) {
    return EP_QUAD_ALIGN(size);
}

WASM_EXPORT uint32_t ep_initialize(void) {
    uint32_t i;

    g_ep_state = EP_STATE_INITING;
    g_ep_handler_count = 0u;
    g_ep_sync_handler_count = 0u;
    g_ep_shutdown_requested = 0u;
    g_ep_om_ref_count = 0u;
    g_ep_om_deref_count = 0u;
    g_ep_free_count = 0u;
    g_ep_logged_events = 0u;
    g_ep_next_seq = 1u;

    for (i = 0u; i < NUMBER_OF_COMPONENTS; i++) {
        g_ep_async_table[i].mask_lo = 0u;
        g_ep_async_table[i].mask_hi = 0u;
        g_ep_async_table[i].routine_id = 0u;
        g_ep_async_table[i].hit_count = 0u;
        g_ep_async_table[i].last_event_lo = 0u;
        g_ep_async_table[i].last_event_hi = 0u;
        g_ep_async_table[i].last_context = 0u;
        g_ep_async_table[i].active = 0u;

        g_ep_sync_table[i].mask_lo = 0u;
        g_ep_sync_table[i].mask_hi = 0u;
        g_ep_sync_table[i].routine_id = 0u;
        g_ep_sync_table[i].hit_count = 0u;
        g_ep_sync_table[i].last_event_lo = 0u;
        g_ep_sync_table[i].last_event_hi = 0u;
        g_ep_sync_table[i].last_context = 0u;
        g_ep_sync_table[i].active = 0u;
    }

    for (i = 0u; i < EP_MAX_CACHED_EVENTS; i++) {
        g_ep_ring[i].id_lo = 0u;
        g_ep_ring[i].id_hi = 0u;
        g_ep_ring[i].flags = 0u;
        g_ep_ring[i].context = 0u;
        g_ep_ring[i].seq = 0u;
    }
    g_ep_ring_head = 0u;
    g_ep_ring_tail = 0u;
    g_ep_ring_count = 0u;
    g_ep_ring_dropped = 0u;

    g_ep_state = EP_STATE_ONLINE;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ep_shutdown(void) {
    g_ep_state = EP_STATE_EXITING;
    g_ep_shutdown_requested = 1u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t ep_register_handler(uint32_t mask_lo, uint32_t mask_hi, uint32_t routine_id) {
    uint32_t idx;
    if (g_ep_handler_count >= NUMBER_OF_COMPONENTS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    idx = g_ep_handler_count;
    g_ep_async_table[idx].mask_lo = mask_lo;
    g_ep_async_table[idx].mask_hi = mask_hi;
    g_ep_async_table[idx].routine_id = routine_id;
    g_ep_async_table[idx].hit_count = 0u;
    g_ep_async_table[idx].active = 1u;
    g_ep_handler_count += 1u;
    return ERROR_SUCCESS;
}

/*
 * Note: NT 5.1 ep/event.c EpRegisterSyncEventHandler indexed
 * SyncEventDispatchTable[EventHandlerCount] instead of SyncEventHandlerCount.
 * Here we index cleanly by g_ep_sync_handler_count.
 */
WASM_EXPORT uint32_t ep_register_sync_handler(uint32_t mask_lo, uint32_t mask_hi, uint32_t routine_id) {
    uint32_t idx;
    if (g_ep_sync_handler_count >= NUMBER_OF_COMPONENTS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    idx = g_ep_sync_handler_count;
    g_ep_sync_table[idx].mask_lo = mask_lo;
    g_ep_sync_table[idx].mask_hi = mask_hi;
    g_ep_sync_table[idx].routine_id = routine_id;
    g_ep_sync_table[idx].hit_count = 0u;
    g_ep_sync_table[idx].active = 1u;
    g_ep_sync_handler_count += 1u;
    return ERROR_SUCCESS;
}

/* Synchronous dispatch matching EpPostSyncEvent in ep/event.c. */
WASM_EXPORT uint32_t ep_post_sync_event(
    uint32_t id_lo,
    uint32_t id_hi,
    uint32_t flags,
    uint32_t context
) {
    uint32_t delivered;

    ep_log_event(id_lo, id_hi);

    if (context != 0u) {
        if (flags == 0u) {
            g_ep_om_ref_count += 1u;
            flags = EP_DEREF_CONTEXT;
        }
        flags |= EP_CONTEXT_VALID;
    }

    delivered = ep_dispatch_table(g_ep_sync_table, id_lo, id_hi, context);
    ep_apply_post_context(flags, context);
    return delivered;
}

/* Asynchronous enqueue matching EpPostEvent in ep/event.c. */
WASM_EXPORT uint32_t ep_post_event(
    uint32_t id_lo,
    uint32_t id_hi,
    uint32_t flags,
    uint32_t context
) {
    ep_log_event(id_lo, id_hi);

    if (g_ep_ring_count >= EP_MAX_CACHED_EVENTS) {
        g_ep_ring_dropped += 1u;
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    if (context != 0u) {
        if (flags == 0u) {
            g_ep_om_ref_count += 1u;
            flags = EP_DEREF_CONTEXT;
        }
        flags |= EP_CONTEXT_VALID;
    }

    g_ep_ring[g_ep_ring_head].id_lo = id_lo;
    g_ep_ring[g_ep_ring_head].id_hi = id_hi;
    g_ep_ring[g_ep_ring_head].flags = flags;
    g_ep_ring[g_ep_ring_head].context = context;
    g_ep_ring[g_ep_ring_head].seq = g_ep_next_seq;
    g_ep_next_seq += 1u;

    g_ep_ring_head = (g_ep_ring_head + 1u) % EP_MAX_CACHED_EVENTS;
    g_ep_ring_count += 1u;
    return ERROR_SUCCESS;
}

/* Process one queued async event matching EpEventHandler in ep/event.c. */
WASM_EXPORT uint32_t ep_process_next_event(void) {
    uint32_t id_lo;
    uint32_t id_hi;
    uint32_t flags;
    uint32_t context;
    uint32_t delivered;

    if (g_ep_ring_count == 0u) {
        return 0u;
    }

    id_lo = g_ep_ring[g_ep_ring_tail].id_lo;
    id_hi = g_ep_ring[g_ep_ring_tail].id_hi;
    flags = g_ep_ring[g_ep_ring_tail].flags;
    context = g_ep_ring[g_ep_ring_tail].context;

    g_ep_ring_tail = (g_ep_ring_tail + 1u) % EP_MAX_CACHED_EVENTS;
    g_ep_ring_count -= 1u;

    if ((id_lo & CLUSTER_EVENT_SHUTDOWN_LO) != 0u) {
        g_ep_shutdown_requested = 1u;
        g_ep_state = EP_STATE_EXITING;
    }

    delivered = ep_dispatch_table(g_ep_async_table, id_lo, id_hi, context);
    ep_apply_post_context(flags, context);
    return delivered;
}

WASM_EXPORT uint32_t ep_get_handler_hits(uint32_t sync_flag, uint32_t index) {
    if (index >= NUMBER_OF_COMPONENTS) {
        return 0u;
    }
    return sync_flag ? g_ep_sync_table[index].hit_count : g_ep_async_table[index].hit_count;
}

WASM_EXPORT uint32_t ep_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case 0u: return g_ep_state;
        case 1u: return g_ep_handler_count;
        case 2u: return g_ep_sync_handler_count;
        case 3u: return g_ep_ring_count;
        case 4u: return g_ep_ring_dropped;
        case 5u: return g_ep_shutdown_requested;
        case 6u: return g_ep_om_ref_count;
        case 7u: return g_ep_om_deref_count;
        case 8u: return g_ep_free_count;
        case 9u: return g_ep_logged_events;
        case 10u: return g_ep_next_seq - 1u;
        default: return 0u;
    }
}

/* -------------------------------------------------------------------------
 * Exported EvtLog and SimpleQueue API
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t evtlog_initialize(uint32_t local_node_id) {
    uint32_t i;

    if (local_node_id < CLUSTER_MIN_NODE_ID || local_node_id > CLUSTER_DEFAULT_MAX_NODES) {
        local_node_id = CLUSTER_MIN_NODE_ID;
    }

    sq_init(&g_outgoing_q, g_outgoing_buf, OUTGOING_QUEUE_SIZE, DROPPED_DATA_NOTIFY_INTERVAL);
    sq_init(&g_incoming_q, g_incoming_buf, INCOMING_QUEUE_SIZE, DROPPED_DATA_NOTIFY_INTERVAL);

    g_ev_initialized = 1u;
    g_ev_local_node_id = local_node_id;
    g_ev_up_node_set = 0u;
    g_ev_node_propagate = PROPAGATION_ENABLED;
    g_ev_cluster_propagate = PROPAGATION_ENABLED;
    g_ev_old_propagate_state = OLD_PROPAGATE_SENTINEL;
    g_ev_trace_everything = 0u;
    g_ev_last_fail_hour = 0xFFFFu;
    g_ev_last_fail_day = 0xFFFFu;
    g_ev_next_reg_check_sec = 0u;
    g_ev_reg_checks = 0u;
    g_ev_seq_out = 0u;
    g_ev_seq_in = 0u;
    g_ev_malformed_packets = 0u;
    g_ev_broadcast_batches = 0u;
    g_ev_broadcast_targets = 0u;
    g_ev_writer_records = 0u;

    for (i = 0u; i <= CLUSTER_DEFAULT_MAX_NODES; i++) {
        g_ev_node_last_seq[i] = 0u;
    }

    ev_apply_propagate_state();
    return ERROR_SUCCESS;
}

/*
 * Matches EvpClusterEventHandler in evtlog/evtlog.c:
 * adds nodes with version >= AsyncEvtlogReplication (5.1978) to EvpUpNodeSet
 * on CLUSTER_EVENT_NODE_UP, removes downedNodes bitmask on NODE_DOWN_EX.
 */
WASM_EXPORT uint32_t evtlog_cluster_event(
    uint32_t id_lo,
    uint32_t id_hi,
    uint32_t node_id_or_mask,
    uint32_t node_version
) {
    if ((id_lo & CLUSTER_EVENT_NODE_UP_LO) != 0u) {
        if (node_id_or_mask >= CLUSTER_MIN_NODE_ID && node_id_or_mask <= CLUSTER_DEFAULT_MAX_NODES) {
            if (node_version >= ASYNC_EVTLOG_REPLICATION_VER) {
                g_ev_up_node_set |= (1u << node_id_or_mask);
            }
        }
    } else if ((id_hi & CLUSTER_EVENT_NODE_DOWN_EX_HI) != 0u) {
        g_ev_up_node_set &= ~node_id_or_mask;
    }
    return g_ev_up_node_set;
}

WASM_EXPORT uint32_t evtlog_set_propagate_filter(uint32_t node_prop, uint32_t cluster_prop) {
    g_ev_node_propagate = node_prop;
    g_ev_cluster_propagate = cluster_prop;
    ev_apply_propagate_state();
    return g_ev_old_propagate_state;
}

WASM_EXPORT uint32_t evtlog_periodic_reg_check(uint32_t current_sec) {
    if (current_sec > g_ev_next_reg_check_sec) {
        ev_apply_propagate_state();
        g_ev_reg_checks += 1u;
        g_ev_next_reg_check_sec = current_sec + CHECK_CLUSTER_REGISTRY_EVERY;
        return 1u;
    }
    return 0u;
}

/* Record failure deduplication matching LastFailHour/LastFailDay in EvtlogWriter. */
WASM_EXPORT uint32_t evtlog_should_log_write_fail(uint32_t hour, uint32_t day) {
    if (g_ev_last_fail_hour != hour || g_ev_last_fail_day != day) {
        g_ev_last_fail_hour = hour;
        g_ev_last_fail_day = day;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t evtlog_simpleq_io_ptr(void) {
    return (uint32_t)g_io_scratch;
}

WASM_EXPORT uint32_t evtlog_simpleq_io_size(void) {
    return IO_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t evtlog_simpleq_push(uint32_t queue_id, uint32_t payload_size, uint32_t drop_oldest) {
    SIMPLEQUEUE_STATE *q = select_queue(queue_id);
    if (payload_size > IO_SCRATCH_SIZE) {
        return 0u;
    }
    if (drop_oldest != 0u) {
        return sq_push_drop_oldest(q, payload_size, g_io_scratch);
    }
    return sq_try_add(q, payload_size, g_io_scratch);
}

/*
 * Pop a single block from the queue into g_io_scratch.
 * Returns payload_size + 1 on success (so 0 means empty).
 */
WASM_EXPORT uint32_t evtlog_simpleq_pop_one(uint32_t queue_id) {
    SIMPLEQUEUE_STATE *q = select_queue(queue_id);
    uint32_t begin = 0u;
    uint32_t end = 0u;
    uint32_t payload_size;

    if (!sq_read_one(q, &begin, &end)) {
        return 0u;
    }
    payload_size = read_u32_le(q->buf + begin);
    if (payload_size <= IO_SCRATCH_SIZE && payload_size > 0u) {
        copy_bytes(g_io_scratch, q->buf + begin + SQB_HEADER_SIZE, payload_size);
    }
    q->total_popped += 1u;
    sq_read_complete(q, end);
    return payload_size + 1u;
}

/*
 * Drain one contiguous segment matching EvtBroadcaster (SimpleQueueReadAll).
 * Returns the byte span length (0 if empty).
 */
WASM_EXPORT uint32_t evtlog_simpleq_drain_batch(uint32_t queue_id) {
    SIMPLEQUEUE_STATE *q = select_queue(queue_id);
    uint32_t begin = 0u;
    uint32_t end = 0u;
    uint32_t cursor;
    uint32_t span;
    uint32_t count = 0u;

    if (!sq_read_all(q, &begin, &end)) {
        return 0u;
    }
    span = end - begin;
    if (span <= IO_SCRATCH_SIZE) {
        copy_bytes(g_io_scratch, q->buf + begin, span);
    }
    cursor = begin;
    while (cursor < end) {
        uint32_t psize = read_u32_le(q->buf + cursor);
        cursor += SQB_PAYLOAD_TO_BLOCK(psize);
        count += 1u;
    }
    q->total_popped += count;
    sq_read_complete(q, end);
    return span;
}

WASM_EXPORT uint32_t evtlog_simpleq_check_dropped(uint32_t queue_id, uint32_t now_flag, uint32_t current_sec) {
    return sq_check_dropped(select_queue(queue_id), now_flag, current_sec);
}

/*
 * Enqueue a local eventlog record into OutgoingQueue (EvpPropPendingEvents)
 * and assign the next outgoing replication sequence number.
 */
WASM_EXPORT uint32_t evtlog_prop_pending(uint32_t payload_size) {
    if (payload_size > IO_SCRATCH_SIZE) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (!sq_try_add(&g_outgoing_q, payload_size, g_io_scratch)) {
        return ERROR_FULL;
    }
    g_ev_seq_out += 1u;
    return ERROR_SUCCESS;
}

/*
 * Receive a packed packet from another node matching s_EvPropEvents:
 *   - Rejects malformed packet where size >= 4 && size == first DWORD.
 *   - Walks SQB blocks and pushes each into IncomingQueue.
 *   - Updates per-node sequence counter on accepted blocks.
 */
WASM_EXPORT uint32_t evtlog_receive_packet(uint32_t source_node_id, uint32_t packet_size, uint32_t seq) {
    uint32_t offset = 0u;
    uint32_t accepted = 0u;

    if (packet_size > IO_SCRATCH_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (packet_size >= SQB_HEADER_SIZE && packet_size == read_u32_le(g_io_scratch)) {
        g_ev_malformed_packets += 1u;
        return ERROR_INVALID_DATA;
    }

    while (offset + SQB_HEADER_SIZE <= packet_size) {
        uint32_t psize = read_u32_le(g_io_scratch + offset);
        uint32_t bsize = SQB_PAYLOAD_TO_BLOCK(psize);
        if (offset + bsize > packet_size) {
            g_ev_malformed_packets += 1u;
            break;
        }
        if (sq_try_add(&g_incoming_q, psize, g_io_scratch + offset + SQB_HEADER_SIZE)) {
            accepted += 1u;
            g_ev_seq_in += 1u;
        }
        offset += bsize;
    }

    if (accepted > 0u &&
        source_node_id >= CLUSTER_MIN_NODE_ID &&
        source_node_id <= CLUSTER_DEFAULT_MAX_NODES) {
        if (seq > g_ev_node_last_seq[source_node_id]) {
            g_ev_node_last_seq[source_node_id] = seq;
        }
    }

    return accepted;
}

/*
 * Simulate one EvtBroadcaster cycle: drains one contiguous segment from
 * OutgoingQueue and counts target nodes in EvpUpNodeSet excluding local node.
 */
WASM_EXPORT uint32_t evtlog_broadcast_step(uint32_t current_sec) {
    uint32_t begin = 0u;
    uint32_t end = 0u;
    uint32_t targets = 0u;
    uint32_t i;

    if (!sq_read_all(&g_outgoing_q, &begin, &end)) {
        return 0u;
    }

    for (i = CLUSTER_MIN_NODE_ID; i <= CLUSTER_DEFAULT_MAX_NODES; i++) {
        if ((g_ev_up_node_set & (1u << i)) != 0u && i != g_ev_local_node_id) {
            targets += 1u;
        }
    }

    g_ev_broadcast_batches += 1u;
    g_ev_broadcast_targets += targets;
    evtlog_periodic_reg_check(current_sec);
    sq_read_complete(&g_outgoing_q, end);
    sq_check_dropped(&g_outgoing_q, 0u, current_sec);
    return targets;
}

WASM_EXPORT uint32_t evtlog_writer_step(uint32_t current_sec) {
    uint32_t begin = 0u;
    uint32_t end = 0u;
    uint32_t written = 0u;

    while (sq_read_one(&g_incoming_q, &begin, &end)) {
        written += 1u;
        g_ev_writer_records += 1u;
        g_incoming_q.total_popped += 1u;
        evtlog_periodic_reg_check(current_sec);
        if (!sq_read_complete(&g_incoming_q, end)) {
            break;
        }
    }
    sq_check_dropped(&g_incoming_q, 0u, current_sec);
    return written;
}

WASM_EXPORT uint32_t evtlog_get_node_seq(uint32_t node_id) {
    if (node_id > CLUSTER_DEFAULT_MAX_NODES) {
        return 0u;
    }
    return g_ev_node_last_seq[node_id];
}

WASM_EXPORT uint32_t evtlog_get_queue_stat(uint32_t queue_id, uint32_t stat_id) {
    SIMPLEQUEUE_STATE *q = select_queue(queue_id);
    switch (stat_id) {
        case 0u: return q->size;
        case 1u: return q->head;
        case 2u: return q->tail;
        case 3u: return q->wrap;
        case 4u: return q->empty;
        case 5u: return q->enabled;
        case 6u: return q->read_in_progress;
        case 7u: return q->data_available_notifies;
        case 8u: return q->dropped_count;
        case 9u: return q->dropped_size;
        case 10u: return q->dropped_notify_count;
        case 11u: return q->last_notified_dropped;
        case 12u: return q->total_pushed;
        case 13u: return q->total_popped;
        case 14u: return q->total_dropped_oldest;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t evtlog_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case 0u: return g_ev_initialized;
        case 1u: return g_ev_up_node_set;
        case 2u: return g_ev_old_propagate_state;
        case 3u: return g_ev_trace_everything;
        case 4u: return g_ev_seq_out;
        case 5u: return g_ev_seq_in;
        case 6u: return g_ev_malformed_packets;
        case 7u: return g_ev_broadcast_batches;
        case 8u: return g_ev_broadcast_targets;
        case 9u: return g_ev_writer_records;
        case 10u: return g_ev_reg_checks;
        default: return 0u;
    }
}
