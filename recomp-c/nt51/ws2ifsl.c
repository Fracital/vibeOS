/*
 * Standalone freestanding C -> WASM port of NT 5.1 Winsock 2.2 Installable
 * File System Layer (ws2ifsl.sys) kernel driver helpers.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/sockets/winsock2/ws2help/inc/ws2ifsl.h
 *   net/sockets/winsock2/ws2help/ws2ifsl/ws2ifslp.h
 *   net/sockets/winsock2/ws2help/ws2ifsl/dispatch.c
 *   net/sockets/winsock2/ws2help/ws2ifsl/process.c
 *   net/sockets/winsock2/ws2help/ws2ifsl/socket.c
 *   net/sockets/winsock2/ws2help/ws2ifsl/queue.c
 *   public/sdk/inc/devioctl.h
 *
 * Freestanding rules:
 *   - uint32_t exported parameters and returns only (no signext i8)
 *   - static state tables (small wasm stack usage)
 *   - explicit byte loops for zeroing (no memcpy/memset imports)
 *   - no 64-bit multiplies (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define WS2IFSL_EXPORT __attribute__((used, visibility("default")))
#else
#define WS2IFSL_EXPORT
#endif

/* --- NTSTATUS codes used by ws2ifsl.sys --- */
#define STATUS_SUCCESS                  0x00000000u
#define STATUS_MORE_ENTRIES             0x00000105u
#define STATUS_PENDING                  0x00000103u
#define STATUS_INVALID_HANDLE           0xC0000008u
#define STATUS_INVALID_PARAMETER        0xC000000Du
#define STATUS_INVALID_DEVICE_REQUEST   0xC0000010u
#define STATUS_OBJECT_TYPE_MISMATCH     0xC0000024u
#define STATUS_INSUFFICIENT_RESOURCES   0xC000009Au
#define STATUS_NOT_IMPLEMENTED          0xC0000002u
#define STATUS_CANCELLED                0xC0000120u

/* --- Device and IOCTL definitions (public/sdk/inc/devioctl.h, ws2ifsl.h) --- */
#define FILE_DEVICE_NAMED_PIPE          0x00000011u
#define FILE_DEVICE_WS2IFSL             FILE_DEVICE_NAMED_PIPE
#define FILE_DEVICE_NETWORK             0x00000012u
#define METHOD_NEITHER                  3u
#define FILE_ANY_ACCESS                 0u

#define WS2IFSL_CTL_CODE(dev_type, function, method, access) \
    (((uint32_t)(dev_type) << 16) | ((uint32_t)(access) << 14) | \
     ((uint32_t)(function) << 2) | (uint32_t)(method))

#define WS2IFSL_IO_GET_FUNCTION_CODE(ioctl) \
    (((uint32_t)(ioctl) >> 2) & 0x0FFFu)

#define WS2IFSL_IOCTL_PROCESS_BASE      0x00000800u
#define WS2IFSL_IOCTL_SOCKET_BASE       0x00000810u

#define IOCTL_WS2IFSL_RETRIEVE_DRV_REQ \
    WS2IFSL_CTL_CODE(FILE_DEVICE_WS2IFSL, WS2IFSL_IOCTL_PROCESS_BASE + 0u, METHOD_NEITHER, FILE_ANY_ACCESS)
#define IOCTL_WS2IFSL_COMPLETE_DRV_CAN \
    WS2IFSL_CTL_CODE(FILE_DEVICE_WS2IFSL, WS2IFSL_IOCTL_PROCESS_BASE + 1u, METHOD_NEITHER, FILE_ANY_ACCESS)
#define IOCTL_WS2IFSL_COMPLETE_DRV_REQ \
    WS2IFSL_CTL_CODE(FILE_DEVICE_WS2IFSL, WS2IFSL_IOCTL_PROCESS_BASE + 2u, METHOD_NEITHER, FILE_ANY_ACCESS)

#define IOCTL_WS2IFSL_SET_SOCKET_CONTEXT \
    WS2IFSL_CTL_CODE(FILE_DEVICE_WS2IFSL, WS2IFSL_IOCTL_SOCKET_BASE + 0u, METHOD_NEITHER, FILE_ANY_ACCESS)
#define IOCTL_WS2IFSL_COMPLETE_PVD_REQ \
    WS2IFSL_CTL_CODE(FILE_DEVICE_WS2IFSL, WS2IFSL_IOCTL_SOCKET_BASE + 1u, METHOD_NEITHER, FILE_ANY_ACCESS)

/* --- Supported AFD IOCTLs intercepted by dispatch.c (public/internal/net/inc/afd.h) --- */
#define WS2IFSL_AFD_CTL_CODE(request, method) \
    (((uint32_t)(FILE_DEVICE_NETWORK) << 12) | ((uint32_t)(request) << 2) | (uint32_t)(method))

#define IOCTL_AFD_RECEIVE               WS2IFSL_AFD_CTL_CODE(5u, METHOD_NEITHER)
#define IOCTL_AFD_RECEIVE_DATAGRAM      WS2IFSL_AFD_CTL_CODE(6u, METHOD_NEITHER)
#define IOCTL_AFD_SEND_DATAGRAM         WS2IFSL_AFD_CTL_CODE(8u, METHOD_NEITHER)

/* --- Pool tags (ws2ifslp.h) --- */
#define PROCESS_FILE_CONTEXT_TAG        0x50327357u /* 'P2sW' */
#define SOCKET_FILE_CONTEXT_TAG         0x53327357u /* 'S2sW' */
#define CANCEL_CTX_TAG                  0x43327357u /* 'C2sW' */

/* --- File EA name tags (ws2ifslp.h) --- */
#define SOCKET_FILE_EANAME_TAG          0x6B636F53u /* 'kcoS' */
#define PROCESS_FILE_EANAME_TAG         0x636F7250u /* 'corP' */

/* --- Request types (WS2IFSL_RTRV_PARAMS in ws2ifsl.h) --- */
#define WS2IFSL_REQUEST_READ            0u
#define WS2IFSL_REQUEST_WRITE           1u
#define WS2IFSL_REQUEST_SENDTO          2u
#define WS2IFSL_REQUEST_RECV            3u
#define WS2IFSL_REQUEST_RECVFROM        4u
#define WS2IFSL_REQUEST_QUERYHANDLE     5u

/* --- Classifier return codes --- */
#define WS2IFSL_CLASS_UNKNOWN           0u
#define WS2IFSL_CLASS_RETRIEVE_DRV_REQ  1u
#define WS2IFSL_CLASS_COMPLETE_DRV_CAN  2u
#define WS2IFSL_CLASS_COMPLETE_DRV_REQ  3u
#define WS2IFSL_CLASS_SET_SOCKET_CTX    4u
#define WS2IFSL_CLASS_COMPLETE_PVD_REQ  5u
#define WS2IFSL_CLASS_AFD_RECEIVE       6u
#define WS2IFSL_CLASS_AFD_RECV_DGRAM    7u
#define WS2IFSL_CLASS_AFD_SEND_DGRAM    8u

/* --- File kind selectors --- */
#define WS2IFSL_FILE_PROCESS            0u
#define WS2IFSL_FILE_SOCKET             1u

/* --- Queue kind selectors --- */
#define WS2IFSL_QUEUE_REQUEST           0u
#define WS2IFSL_QUEUE_CANCEL            1u

/* --- Lifecycle state flags --- */
#define WS2IFSL_PROC_ACTIVE             0x01u
#define WS2IFSL_PROC_CLEANUP            0x02u
#define WS2IFSL_PROC_REQ_BUSY           0x04u
#define WS2IFSL_PROC_CAN_BUSY           0x08u
#define WS2IFSL_PROC_RUNDOWN            0x10u

#define WS2IFSL_SOCK_ACTIVE             0x01u
#define WS2IFSL_SOCK_CLEANUP            0x02u
#define WS2IFSL_SOCK_HAS_CANCEL_CTX     0x04u

#define WS2IFSL_REQ_FREE                0u
#define WS2IFSL_REQ_QUEUED              1u
#define WS2IFSL_REQ_PROCESSED           2u
#define WS2IFSL_REQ_CANCELLED_FLAG      0x80u

#define WS2IFSL_CAN_FREE                0u
#define WS2IFSL_CAN_QUEUED              1u

/* --- Static table capacities --- */
#define WS2IFSL_MAX_PROCESSES           16u
#define WS2IFSL_MAX_SOCKETS             64u
#define WS2IFSL_MAX_REQUESTS            128u
#define WS2IFSL_MAX_CANCELS             64u

/* --- Stat IDs for ws2ifsl_get_stat --- */
#define WS2IFSL_STAT_REQ_QUEUED         0u
#define WS2IFSL_STAT_REQ_DEQUEUED       1u
#define WS2IFSL_STAT_REQ_COMPLETED      2u
#define WS2IFSL_STAT_REQ_CANCELLED      3u
#define WS2IFSL_STAT_CAN_QUEUED         4u
#define WS2IFSL_STAT_CAN_COMPLETED      5u
#define WS2IFSL_STAT_APC_REQ_SIGNALS    6u
#define WS2IFSL_STAT_APC_CAN_SIGNALS    7u
#define WS2IFSL_STAT_APC_RUNDOWNS       8u
#define WS2IFSL_STAT_ACTIVE_PROCESSES   9u
#define WS2IFSL_STAT_ACTIVE_SOCKETS     10u
#define WS2IFSL_STAT_LAST_STATUS        11u
#define WS2IFSL_STAT_FASTIO_HITS        12u
#define WS2IFSL_STAT_FASTIO_MISSES      13u

/* --- ADDR_ALIGN macro (ws2ifsl.h) --- */
#define WS2IFSL_ADDR_ALIGN(sz)          ((((uint32_t)(sz)) + 1u) & (~3u))

typedef struct {
    uint32_t state_flags;
    uint32_t unique_pid;
    uint32_t apc_thread_id;
    uint32_t apc_context;
    uint32_t cancel_id_seq;
    uint32_t socket_refs;
    uint32_t req_busy;
    uint32_t req_count;
    uint32_t req_head_idx;
    uint32_t req_tail_idx;
    uint32_t last_req_signal_id;
    uint32_t last_req_signal_len;
    uint32_t can_busy;
    uint32_t can_count;
    uint32_t can_head_idx;
    uint32_t can_tail_idx;
    uint32_t last_can_signal_id;
} ws2ifsl_process_t;

typedef struct {
    uint32_t state_flags;
    uint32_t proc_idx;      /* 1-based index into g_procs, 0 if unbound */
    uint32_t dll_context;
    uint32_t irp_id_seq;
    uint32_t pending_irps;
    uint32_t processed_irps;
    uint32_t cancel_ctx_idx; /* 1-based index into g_cancels, 0 if none */
} ws2ifsl_socket_t;

typedef struct {
    uint32_t state;
    uint32_t proc_idx;      /* 1-based */
    uint32_t sock_idx;      /* 1-based */
    uint32_t unique_id;
    uint32_t req_type;
    uint32_t data_len;
    uint32_t addr_len;
    uint32_t flags;
    uint32_t next_idx;      /* 1-based FIFO link for RequestQueue */
    uint32_t status;
} ws2ifsl_request_t;

typedef struct {
    uint32_t state;
    uint32_t proc_idx;      /* 1-based */
    uint32_t sock_idx;      /* 1-based */
    uint32_t unique_id;
    uint32_t next_idx;      /* 1-based FIFO link for CancelQueue */
} ws2ifsl_cancel_t;

typedef struct {
    uint32_t req_queued;
    uint32_t req_dequeued;
    uint32_t req_completed;
    uint32_t req_cancelled;
    uint32_t can_queued;
    uint32_t can_completed;
    uint32_t apc_req_signals;
    uint32_t apc_can_signals;
    uint32_t apc_rundowns;
    uint32_t active_processes;
    uint32_t active_sockets;
    uint32_t last_status;
    uint32_t fastio_hits;
    uint32_t fastio_misses;
} ws2ifsl_stats_t;

static ws2ifsl_process_t g_procs[WS2IFSL_MAX_PROCESSES];
static ws2ifsl_socket_t g_socks[WS2IFSL_MAX_SOCKETS];
static ws2ifsl_request_t g_reqs[WS2IFSL_MAX_REQUESTS];
static ws2ifsl_cancel_t g_cancels[WS2IFSL_MAX_CANCELS];
static ws2ifsl_stats_t g_stats;

static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

/* Compute SignalRequest bufferLen matching net/sockets/winsock2/ws2help/ws2ifsl/queue.c */
static uint32_t compute_signal_length(uint32_t req_type, uint32_t data_len, uint32_t addr_len) {
    switch (req_type) {
    case WS2IFSL_REQUEST_READ:
    case WS2IFSL_REQUEST_WRITE:
    case WS2IFSL_REQUEST_RECV:
        return data_len;
    case WS2IFSL_REQUEST_SENDTO:
    case WS2IFSL_REQUEST_RECVFROM:
        return WS2IFSL_ADDR_ALIGN(addr_len) + data_len;
    case WS2IFSL_REQUEST_QUERYHANDLE:
        return 4u; /* sizeof(HANDLE) on 32-bit NT 5.1 */
    default:
        return data_len;
    }
}

static void signal_request_head(ws2ifsl_process_t *proc) {
    uint32_t head_idx = proc->req_head_idx;
    if (head_idx == 0u || head_idx > WS2IFSL_MAX_REQUESTS) {
        proc->req_busy = 0u;
        proc->state_flags &= ~WS2IFSL_PROC_REQ_BUSY;
        return;
    }
    ws2ifsl_request_t *req = &g_reqs[head_idx - 1u];
    proc->req_busy = 1u;
    proc->state_flags |= WS2IFSL_PROC_REQ_BUSY;
    proc->last_req_signal_id = req->unique_id;
    proc->last_req_signal_len = compute_signal_length(req->req_type, req->data_len, req->addr_len);
    g_stats.apc_req_signals++;
}

static void signal_cancel_head(ws2ifsl_process_t *proc) {
    uint32_t head_idx = proc->can_head_idx;
    if (head_idx == 0u || head_idx > WS2IFSL_MAX_CANCELS) {
        proc->can_busy = 0u;
        proc->state_flags &= ~WS2IFSL_PROC_CAN_BUSY;
        return;
    }
    ws2ifsl_cancel_t *can = &g_cancels[head_idx - 1u];
    proc->can_busy = 1u;
    proc->state_flags |= WS2IFSL_PROC_CAN_BUSY;
    proc->last_can_signal_id = can->unique_id;
    g_stats.apc_can_signals++;
}

static void free_cancel_slot(uint32_t can_idx) {
    if (can_idx == 0u || can_idx > WS2IFSL_MAX_CANCELS) {
        return;
    }
    ws2ifsl_cancel_t *can = &g_cancels[can_idx - 1u];
    if (can->sock_idx != 0u && can->sock_idx <= WS2IFSL_MAX_SOCKETS) {
        ws2ifsl_socket_t *sock = &g_socks[can->sock_idx - 1u];
        if (sock->cancel_ctx_idx == can_idx) {
            sock->cancel_ctx_idx = 0u;
            sock->state_flags &= ~WS2IFSL_SOCK_HAS_CANCEL_CTX;
        }
    }
    zero_bytes(can, (uint32_t)sizeof(*can));
}

static uint32_t flush_request_queue(ws2ifsl_process_t *proc) {
    uint32_t flushed = 0u;
    while (proc->req_head_idx != 0u) {
        uint32_t idx = proc->req_head_idx;
        ws2ifsl_request_t *req = &g_reqs[idx - 1u];
        proc->req_head_idx = req->next_idx;
        if (req->sock_idx != 0u && req->sock_idx <= WS2IFSL_MAX_SOCKETS) {
            if (g_socks[req->sock_idx - 1u].pending_irps != 0u) {
                g_socks[req->sock_idx - 1u].pending_irps--;
            }
        }
        req->status = STATUS_CANCELLED;
        zero_bytes(req, (uint32_t)sizeof(*req));
        g_stats.req_cancelled++;
        flushed++;
    }
    proc->req_tail_idx = 0u;
    proc->req_count = 0u;
    proc->req_busy = 0u;
    proc->state_flags &= ~WS2IFSL_PROC_REQ_BUSY;
    return flushed;
}

static uint32_t flush_cancel_queue(ws2ifsl_process_t *proc) {
    uint32_t flushed = 0u;
    while (proc->can_head_idx != 0u) {
        uint32_t idx = proc->can_head_idx;
        ws2ifsl_cancel_t *can = &g_cancels[idx - 1u];
        uint32_t next = can->next_idx;
        free_cancel_slot(idx);
        proc->can_head_idx = next;
        flushed++;
    }
    proc->can_tail_idx = 0u;
    proc->can_count = 0u;
    proc->can_busy = 0u;
    proc->state_flags &= ~WS2IFSL_PROC_CAN_BUSY;
    return flushed;
}

static uint32_t enqueue_cancel_for_socket(uint32_t proc_idx, uint32_t sock_idx) {
    if (proc_idx == 0u || proc_idx > WS2IFSL_MAX_PROCESSES ||
        sock_idx == 0u || sock_idx > WS2IFSL_MAX_SOCKETS) {
        return 0u;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_idx - 1u];
    ws2ifsl_socket_t *sock = &g_socks[sock_idx - 1u];
    if ((proc->state_flags & WS2IFSL_PROC_ACTIVE) == 0u) {
        return 0u;
    }
    if (sock->cancel_ctx_idx != 0u) {
        return g_cancels[sock->cancel_ctx_idx - 1u].unique_id;
    }
    uint32_t i;
    uint32_t slot = 0u;
    for (i = 0u; i < WS2IFSL_MAX_CANCELS; i++) {
        if (g_cancels[i].state == WS2IFSL_CAN_FREE) {
            slot = i + 1u;
            break;
        }
    }
    if (slot == 0u) {
        return 0u;
    }
    ws2ifsl_cancel_t *can = &g_cancels[slot - 1u];
    proc->cancel_id_seq++;
    if (proc->cancel_id_seq == 0u) {
        proc->cancel_id_seq = 1u;
    }
    can->state = WS2IFSL_CAN_QUEUED;
    can->proc_idx = proc_idx;
    can->sock_idx = sock_idx;
    can->unique_id = proc->cancel_id_seq;
    can->next_idx = 0u;

    sock->cancel_ctx_idx = slot;
    sock->state_flags |= WS2IFSL_SOCK_HAS_CANCEL_CTX;

    if (proc->can_tail_idx == 0u) {
        proc->can_head_idx = slot;
        proc->can_tail_idx = slot;
    } else {
        g_cancels[proc->can_tail_idx - 1u].next_idx = slot;
        proc->can_tail_idx = slot;
    }
    proc->can_count++;
    g_stats.can_queued++;
    if (proc->can_busy == 0u) {
        signal_cancel_head(proc);
    }
    return can->unique_id;
}

static void remove_socket_queued_requests(uint32_t proc_idx, uint32_t sock_idx) {
    ws2ifsl_process_t *proc = &g_procs[proc_idx - 1u];
    ws2ifsl_socket_t *sock = &g_socks[sock_idx - 1u];
    uint32_t prev_idx = 0u;
    uint32_t cur_idx = proc->req_head_idx;

    while (cur_idx != 0u) {
        ws2ifsl_request_t *req = &g_reqs[cur_idx - 1u];
        uint32_t next_idx = req->next_idx;
        if (req->sock_idx == sock_idx) {
            if (prev_idx == 0u) {
                proc->req_head_idx = next_idx;
            } else {
                g_reqs[prev_idx - 1u].next_idx = next_idx;
            }
            if (proc->req_tail_idx == cur_idx) {
                proc->req_tail_idx = prev_idx;
            }
            if (proc->req_count != 0u) {
                proc->req_count--;
            }
            if (sock->pending_irps != 0u) {
                sock->pending_irps--;
            }
            zero_bytes(req, (uint32_t)sizeof(*req));
            g_stats.req_cancelled++;
        } else {
            prev_idx = cur_idx;
        }
        cur_idx = next_idx;
    }
    if (proc->req_head_idx == 0u) {
        proc->req_busy = 0u;
        proc->state_flags &= ~WS2IFSL_PROC_REQ_BUSY;
    }
}

/* --- Exported initialization & helper APIs --- */

WS2IFSL_EXPORT void ws2ifsl_reset(void) {
    zero_bytes(g_procs, (uint32_t)sizeof(g_procs));
    zero_bytes(g_socks, (uint32_t)sizeof(g_socks));
    zero_bytes(g_reqs, (uint32_t)sizeof(g_reqs));
    zero_bytes(g_cancels, (uint32_t)sizeof(g_cancels));
    zero_bytes(&g_stats, (uint32_t)sizeof(g_stats));
}

WS2IFSL_EXPORT uint32_t ws2ifsl_ioctl_code(uint32_t file_kind, uint32_t func_index) {
    if (file_kind == WS2IFSL_FILE_PROCESS) {
        if (func_index > 2u) {
            return 0u;
        }
        return WS2IFSL_CTL_CODE(
            FILE_DEVICE_WS2IFSL,
            WS2IFSL_IOCTL_PROCESS_BASE + func_index,
            METHOD_NEITHER,
            FILE_ANY_ACCESS);
    }
    if (file_kind == WS2IFSL_FILE_SOCKET) {
        if (func_index > 1u) {
            return 0u;
        }
        return WS2IFSL_CTL_CODE(
            FILE_DEVICE_WS2IFSL,
            WS2IFSL_IOCTL_SOCKET_BASE + func_index,
            METHOD_NEITHER,
            FILE_ANY_ACCESS);
    }
    return 0u;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_ioctl_function(uint32_t file_kind, uint32_t ioctl_code) {
    uint32_t base = (file_kind == WS2IFSL_FILE_PROCESS)
        ? WS2IFSL_IOCTL_PROCESS_BASE
        : WS2IFSL_IOCTL_SOCKET_BASE;
    return WS2IFSL_IO_GET_FUNCTION_CODE(ioctl_code) - base;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_classify_ioctl(uint32_t ioctl_code) {
    switch (ioctl_code) {
    case IOCTL_WS2IFSL_RETRIEVE_DRV_REQ:
        return WS2IFSL_CLASS_RETRIEVE_DRV_REQ;
    case IOCTL_WS2IFSL_COMPLETE_DRV_CAN:
        return WS2IFSL_CLASS_COMPLETE_DRV_CAN;
    case IOCTL_WS2IFSL_COMPLETE_DRV_REQ:
        return WS2IFSL_CLASS_COMPLETE_DRV_REQ;
    case IOCTL_WS2IFSL_SET_SOCKET_CONTEXT:
        return WS2IFSL_CLASS_SET_SOCKET_CTX;
    case IOCTL_WS2IFSL_COMPLETE_PVD_REQ:
        return WS2IFSL_CLASS_COMPLETE_PVD_REQ;
    case IOCTL_AFD_RECEIVE:
        return WS2IFSL_CLASS_AFD_RECEIVE;
    case IOCTL_AFD_RECEIVE_DATAGRAM:
        return WS2IFSL_CLASS_AFD_RECV_DGRAM;
    case IOCTL_AFD_SEND_DATAGRAM:
        return WS2IFSL_CLASS_AFD_SEND_DGRAM;
    default:
        return WS2IFSL_CLASS_UNKNOWN;
    }
}

/* Mirrors FastIoDeviceControl dispatch decision in dispatch.c */
WS2IFSL_EXPORT uint32_t ws2ifsl_is_fast_io_ioctl(uint32_t ea_tag, uint32_t ioctl_code) {
    uint32_t cls = ws2ifsl_classify_ioctl(ioctl_code);
    if (ea_tag == SOCKET_FILE_EANAME_TAG) {
        if (cls == WS2IFSL_CLASS_SET_SOCKET_CTX || cls == WS2IFSL_CLASS_COMPLETE_PVD_REQ) {
            g_stats.fastio_hits++;
            return 1u;
        }
        g_stats.fastio_misses++;
        return 0u;
    }
    if (ea_tag == PROCESS_FILE_EANAME_TAG) {
        if (cls == WS2IFSL_CLASS_RETRIEVE_DRV_REQ ||
            cls == WS2IFSL_CLASS_COMPLETE_DRV_CAN ||
            cls == WS2IFSL_CLASS_COMPLETE_DRV_REQ) {
            g_stats.fastio_hits++;
            return 1u;
        }
        g_stats.fastio_misses++;
        return 0u;
    }
    g_stats.fastio_misses++;
    return 0u;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_addr_align(uint32_t sz) {
    return WS2IFSL_ADDR_ALIGN(sz);
}

WS2IFSL_EXPORT uint32_t ws2ifsl_ea_tag_classify(uint32_t ea_tag) {
    if (ea_tag == PROCESS_FILE_EANAME_TAG) {
        return 1u;
    }
    if (ea_tag == SOCKET_FILE_EANAME_TAG) {
        return 2u;
    }
    return 0u;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_pool_tag(uint32_t kind) {
    if (kind == 0u) {
        return PROCESS_FILE_CONTEXT_TAG;
    }
    if (kind == 1u) {
        return SOCKET_FILE_CONTEXT_TAG;
    }
    if (kind == 2u) {
        return CANCEL_CTX_TAG;
    }
    return 0u;
}

/* --- Process file context APIs (process.c) --- */

WS2IFSL_EXPORT uint32_t ws2ifsl_process_create(uint32_t unique_pid, uint32_t apc_thread_id, uint32_t apc_context) {
    uint32_t i;
    if (unique_pid == 0u || apc_thread_id == 0u) {
        g_stats.last_status = STATUS_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0u; i < WS2IFSL_MAX_PROCESSES; i++) {
        if ((g_procs[i].state_flags & WS2IFSL_PROC_ACTIVE) == 0u) {
            zero_bytes(&g_procs[i], (uint32_t)sizeof(g_procs[i]));
            g_procs[i].state_flags = WS2IFSL_PROC_ACTIVE;
            g_procs[i].unique_pid = unique_pid;
            g_procs[i].apc_thread_id = apc_thread_id;
            g_procs[i].apc_context = apc_context;
            g_stats.active_processes++;
            g_stats.last_status = STATUS_SUCCESS;
            return i + 1u;
        }
    }
    g_stats.last_status = STATUS_INSUFFICIENT_RESOURCES;
    return 0u;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_process_cleanup(uint32_t proc_handle) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return 0u;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_handle - 1u];
    if ((proc->state_flags & WS2IFSL_PROC_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return 0u;
    }
    proc->state_flags |= WS2IFSL_PROC_CLEANUP;
    uint32_t flushed = flush_request_queue(proc) + flush_cancel_queue(proc);
    g_stats.last_status = STATUS_SUCCESS;
    return flushed;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_process_close(uint32_t proc_handle) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_handle - 1u];
    if ((proc->state_flags & WS2IFSL_PROC_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    if (proc->socket_refs != 0u) {
        g_stats.last_status = STATUS_PENDING;
        return STATUS_PENDING;
    }
    flush_request_queue(proc);
    flush_cancel_queue(proc);
    zero_bytes(proc, (uint32_t)sizeof(*proc));
    if (g_stats.active_processes != 0u) {
        g_stats.active_processes--;
    }
    g_stats.last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_process_get_state(uint32_t proc_handle) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        return 0u;
    }
    return g_procs[proc_handle - 1u].state_flags;
}

/* --- Socket file context APIs (socket.c) --- */

WS2IFSL_EXPORT uint32_t ws2ifsl_socket_create(uint32_t proc_handle, uint32_t dll_context) {
    uint32_t i;
    if (proc_handle != 0u) {
        if (proc_handle > WS2IFSL_MAX_PROCESSES) {
            g_stats.last_status = STATUS_INVALID_HANDLE;
            return 0u;
        }
        if ((g_procs[proc_handle - 1u].state_flags & WS2IFSL_PROC_ACTIVE) == 0u) {
            g_stats.last_status = STATUS_INVALID_HANDLE;
            return 0u;
        }
    }
    for (i = 0u; i < WS2IFSL_MAX_SOCKETS; i++) {
        if ((g_socks[i].state_flags & WS2IFSL_SOCK_ACTIVE) == 0u) {
            zero_bytes(&g_socks[i], (uint32_t)sizeof(g_socks[i]));
            g_socks[i].state_flags = WS2IFSL_SOCK_ACTIVE;
            g_socks[i].proc_idx = proc_handle;
            g_socks[i].dll_context = dll_context;
            if (proc_handle != 0u) {
                g_procs[proc_handle - 1u].socket_refs++;
            }
            g_stats.active_sockets++;
            g_stats.last_status = STATUS_SUCCESS;
            return i + 1u;
        }
    }
    g_stats.last_status = STATUS_INSUFFICIENT_RESOURCES;
    return 0u;
}

/* Mirrors IOCTL_WS2IFSL_SET_SOCKET_CONTEXT / SetSocketContext in socket.c */
WS2IFSL_EXPORT uint32_t ws2ifsl_socket_set_context(uint32_t sock_handle, uint32_t proc_handle, uint32_t dll_context) {
    if (sock_handle == 0u || sock_handle > WS2IFSL_MAX_SOCKETS) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    ws2ifsl_socket_t *sock = &g_socks[sock_handle - 1u];
    if ((sock->state_flags & WS2IFSL_SOCK_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        g_stats.last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    ws2ifsl_process_t *new_proc = &g_procs[proc_handle - 1u];
    if ((new_proc->state_flags & WS2IFSL_PROC_ACTIVE) == 0u ||
        (new_proc->state_flags & WS2IFSL_PROC_CLEANUP) != 0u) {
        g_stats.last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    if (sock->proc_idx != proc_handle) {
        if (sock->proc_idx != 0u && sock->proc_idx <= WS2IFSL_MAX_PROCESSES) {
            if (g_procs[sock->proc_idx - 1u].socket_refs != 0u) {
                g_procs[sock->proc_idx - 1u].socket_refs--;
            }
        }
        sock->proc_idx = proc_handle;
        new_proc->socket_refs++;
    }
    sock->dll_context = dll_context;
    g_stats.last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_socket_cleanup(uint32_t sock_handle) {
    if (sock_handle == 0u || sock_handle > WS2IFSL_MAX_SOCKETS) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    ws2ifsl_socket_t *sock = &g_socks[sock_handle - 1u];
    if ((sock->state_flags & WS2IFSL_SOCK_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    sock->state_flags |= WS2IFSL_SOCK_CLEANUP;
    if (sock->proc_idx != 0u && sock->proc_idx <= WS2IFSL_MAX_PROCESSES) {
        remove_socket_queued_requests(sock->proc_idx, sock_handle);
        if (sock->processed_irps != 0u) {
            enqueue_cancel_for_socket(sock->proc_idx, sock_handle);
        }
    }
    g_stats.last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_socket_close(uint32_t sock_handle) {
    if (sock_handle == 0u || sock_handle > WS2IFSL_MAX_SOCKETS) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    ws2ifsl_socket_t *sock = &g_socks[sock_handle - 1u];
    if ((sock->state_flags & WS2IFSL_SOCK_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    if (sock->proc_idx != 0u && sock->proc_idx <= WS2IFSL_MAX_PROCESSES) {
        remove_socket_queued_requests(sock->proc_idx, sock_handle);
        if (g_procs[sock->proc_idx - 1u].socket_refs != 0u) {
            g_procs[sock->proc_idx - 1u].socket_refs--;
        }
    }
    if (sock->cancel_ctx_idx != 0u) {
        free_cancel_slot(sock->cancel_ctx_idx);
    }
    zero_bytes(sock, (uint32_t)sizeof(*sock));
    if (g_stats.active_sockets != 0u) {
        g_stats.active_sockets--;
    }
    g_stats.last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_socket_get_process(uint32_t sock_handle) {
    if (sock_handle == 0u || sock_handle > WS2IFSL_MAX_SOCKETS) {
        return 0u;
    }
    return g_socks[sock_handle - 1u].proc_idx;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_socket_get_state(uint32_t sock_handle) {
    if (sock_handle == 0u || sock_handle > WS2IFSL_MAX_SOCKETS) {
        return 0u;
    }
    return g_socks[sock_handle - 1u].state_flags;
}

/* --- Request and cancel queue state machine (queue.c) --- */

WS2IFSL_EXPORT uint32_t ws2ifsl_request_queue(
    uint32_t sock_handle,
    uint32_t req_type,
    uint32_t data_len,
    uint32_t addr_len,
    uint32_t flags
) {
    if (sock_handle == 0u || sock_handle > WS2IFSL_MAX_SOCKETS) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return 0u;
    }
    ws2ifsl_socket_t *sock = &g_socks[sock_handle - 1u];
    if ((sock->state_flags & WS2IFSL_SOCK_ACTIVE) == 0u ||
        (sock->state_flags & WS2IFSL_SOCK_CLEANUP) != 0u) {
        g_stats.last_status = STATUS_CANCELLED;
        return 0u;
    }
    if (sock->proc_idx == 0u || sock->proc_idx > WS2IFSL_MAX_PROCESSES) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return 0u;
    }
    ws2ifsl_process_t *proc = &g_procs[sock->proc_idx - 1u];
    if ((proc->state_flags & WS2IFSL_PROC_ACTIVE) == 0u ||
        (proc->state_flags & WS2IFSL_PROC_CLEANUP) != 0u ||
        (proc->state_flags & WS2IFSL_PROC_RUNDOWN) != 0u) {
        g_stats.last_status = STATUS_CANCELLED;
        return 0u;
    }

    uint32_t i;
    uint32_t slot = 0u;
    for (i = 0u; i < WS2IFSL_MAX_REQUESTS; i++) {
        if (g_reqs[i].state == WS2IFSL_REQ_FREE) {
            slot = i + 1u;
            break;
        }
    }
    if (slot == 0u) {
        g_stats.last_status = STATUS_INSUFFICIENT_RESOURCES;
        return 0u;
    }

    sock->irp_id_seq++;
    if (sock->irp_id_seq == 0u) {
        sock->irp_id_seq = 1u;
    }

    ws2ifsl_request_t *req = &g_reqs[slot - 1u];
    req->state = WS2IFSL_REQ_QUEUED;
    req->proc_idx = sock->proc_idx;
    req->sock_idx = sock_handle;
    req->unique_id = sock->irp_id_seq;
    req->req_type = req_type;
    req->data_len = data_len;
    req->addr_len = addr_len;
    req->flags = flags;
    req->next_idx = 0u;
    req->status = STATUS_PENDING;

    if (proc->req_tail_idx == 0u) {
        proc->req_head_idx = slot;
        proc->req_tail_idx = slot;
    } else {
        g_reqs[proc->req_tail_idx - 1u].next_idx = slot;
        proc->req_tail_idx = slot;
    }
    proc->req_count++;
    sock->pending_irps++;
    g_stats.req_queued++;

    if (proc->req_busy == 0u) {
        signal_request_head(proc);
    }

    g_stats.last_status = STATUS_PENDING;
    return req->unique_id;
}

/* Mirrors DequeueRequest + RetrieveDrvRequest in queue.c / process.c */
WS2IFSL_EXPORT uint32_t ws2ifsl_request_dequeue(uint32_t proc_handle, uint32_t unique_id) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_handle - 1u];
    if ((proc->state_flags & WS2IFSL_PROC_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }

    uint32_t head_idx = proc->req_head_idx;
    uint32_t matched = 0u;
    if (head_idx != 0u && head_idx <= WS2IFSL_MAX_REQUESTS) {
        ws2ifsl_request_t *req = &g_reqs[head_idx - 1u];
        if (req->unique_id == unique_id) {
            matched = 1u;
            proc->req_head_idx = req->next_idx;
            if (proc->req_head_idx == 0u) {
                proc->req_tail_idx = 0u;
            }
            req->next_idx = 0u;
            if (proc->req_count != 0u) {
                proc->req_count--;
            }
            req->state = WS2IFSL_REQ_PROCESSED;
            if (req->sock_idx != 0u && req->sock_idx <= WS2IFSL_MAX_SOCKETS) {
                ws2ifsl_socket_t *sock = &g_socks[req->sock_idx - 1u];
                if (sock->pending_irps != 0u) {
                    sock->pending_irps--;
                }
                sock->processed_irps++;
            }
            g_stats.req_dequeued++;
        }
    }

    if (proc->req_head_idx == 0u) {
        proc->req_busy = 0u;
        proc->state_flags &= ~WS2IFSL_PROC_REQ_BUSY;
    } else {
        signal_request_head(proc);
    }

    if (!matched) {
        g_stats.last_status = STATUS_CANCELLED;
        return STATUS_CANCELLED;
    }

    uint32_t ret = (proc->req_busy != 0u) ? STATUS_MORE_ENTRIES : STATUS_SUCCESS;
    g_stats.last_status = ret;
    return ret;
}

/* Mirrors CompleteDrvRequest in socket.c */
WS2IFSL_EXPORT uint32_t ws2ifsl_request_complete(
    uint32_t sock_handle,
    uint32_t unique_id,
    uint32_t data_len,
    uint32_t addr_len,
    uint32_t status
) {
    (void)data_len;
    (void)addr_len;
    if (sock_handle == 0u || sock_handle > WS2IFSL_MAX_SOCKETS) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    ws2ifsl_socket_t *sock = &g_socks[sock_handle - 1u];
    if ((sock->state_flags & WS2IFSL_SOCK_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }

    uint32_t i;
    for (i = 0u; i < WS2IFSL_MAX_REQUESTS; i++) {
        ws2ifsl_request_t *req = &g_reqs[i];
        if ((req->state & 0x7Fu) == WS2IFSL_REQ_PROCESSED &&
            req->sock_idx == sock_handle &&
            req->unique_id == unique_id) {
            uint32_t was_cancelled = (req->state & WS2IFSL_REQ_CANCELLED_FLAG) != 0u;
            if (sock->processed_irps != 0u) {
                sock->processed_irps--;
            }
            zero_bytes(req, (uint32_t)sizeof(*req));
            if (was_cancelled) {
                g_stats.req_cancelled++;
                g_stats.last_status = STATUS_CANCELLED;
                return STATUS_CANCELLED;
            }
            g_stats.req_completed++;
            g_stats.last_status = status;
            return STATUS_SUCCESS;
        }
    }

    g_stats.last_status = STATUS_CANCELLED;
    return STATUS_CANCELLED;
}

/* Mirrors QueuedCancelRoutine / ProcessedCancelRoutine in queue.c / socket.c */
WS2IFSL_EXPORT uint32_t ws2ifsl_request_cancel(uint32_t sock_handle, uint32_t unique_id) {
    if (sock_handle == 0u || sock_handle > WS2IFSL_MAX_SOCKETS) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    ws2ifsl_socket_t *sock = &g_socks[sock_handle - 1u];
    if ((sock->state_flags & WS2IFSL_SOCK_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }

    if (sock->proc_idx != 0u && sock->proc_idx <= WS2IFSL_MAX_PROCESSES) {
        ws2ifsl_process_t *proc = &g_procs[sock->proc_idx - 1u];
        uint32_t prev_idx = 0u;
        uint32_t cur_idx = proc->req_head_idx;
        while (cur_idx != 0u) {
            ws2ifsl_request_t *req = &g_reqs[cur_idx - 1u];
            if (req->sock_idx == sock_handle && req->unique_id == unique_id) {
                if (prev_idx == 0u) {
                    proc->req_head_idx = req->next_idx;
                } else {
                    g_reqs[prev_idx - 1u].next_idx = req->next_idx;
                }
                if (proc->req_tail_idx == cur_idx) {
                    proc->req_tail_idx = prev_idx;
                }
                if (proc->req_count != 0u) {
                    proc->req_count--;
                }
                if (sock->pending_irps != 0u) {
                    sock->pending_irps--;
                }
                zero_bytes(req, (uint32_t)sizeof(*req));
                if (proc->req_head_idx == 0u) {
                    proc->req_busy = 0u;
                    proc->state_flags &= ~WS2IFSL_PROC_REQ_BUSY;
                }
                g_stats.req_cancelled++;
                g_stats.last_status = STATUS_SUCCESS;
                return STATUS_SUCCESS;
            }
            prev_idx = cur_idx;
            cur_idx = req->next_idx;
        }
    }

    uint32_t i;
    for (i = 0u; i < WS2IFSL_MAX_REQUESTS; i++) {
        ws2ifsl_request_t *req = &g_reqs[i];
        if ((req->state & 0x7Fu) == WS2IFSL_REQ_PROCESSED &&
            req->sock_idx == sock_handle &&
            req->unique_id == unique_id) {
            req->state |= WS2IFSL_REQ_CANCELLED_FLAG;
            if (sock->proc_idx != 0u && sock->proc_idx <= WS2IFSL_MAX_PROCESSES) {
                enqueue_cancel_for_socket(sock->proc_idx, sock_handle);
            }
            g_stats.last_status = STATUS_PENDING;
            return STATUS_PENDING;
        }
    }

    g_stats.last_status = STATUS_INVALID_PARAMETER;
    return STATUS_INVALID_PARAMETER;
}

/* Mirrors DequeueCancel + CompleteDrvCancel in queue.c / process.c */
WS2IFSL_EXPORT uint32_t ws2ifsl_cancel_dequeue(uint32_t proc_handle, uint32_t unique_id) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_handle - 1u];
    if ((proc->state_flags & WS2IFSL_PROC_ACTIVE) == 0u) {
        g_stats.last_status = STATUS_INVALID_HANDLE;
        return STATUS_INVALID_HANDLE;
    }

    uint32_t head_idx = proc->can_head_idx;
    uint32_t matched = 0u;
    if (head_idx != 0u && head_idx <= WS2IFSL_MAX_CANCELS) {
        ws2ifsl_cancel_t *can = &g_cancels[head_idx - 1u];
        if (can->unique_id == unique_id) {
            uint32_t next_idx = can->next_idx;
            matched = 1u;
            free_cancel_slot(head_idx);
            proc->can_head_idx = next_idx;
            if (proc->can_head_idx == 0u) {
                proc->can_tail_idx = 0u;
            }
            if (proc->can_count != 0u) {
                proc->can_count--;
            }
            g_stats.can_completed++;
        }
    }

    if (proc->can_head_idx == 0u) {
        proc->can_busy = 0u;
        proc->state_flags &= ~WS2IFSL_PROC_CAN_BUSY;
    } else {
        signal_cancel_head(proc);
    }

    if (!matched) {
        g_stats.last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }

    uint32_t ret = (proc->can_busy != 0u) ? STATUS_MORE_ENTRIES : STATUS_SUCCESS;
    g_stats.last_status = ret;
    return ret;
}

/* Mirrors RequestRundownRoutine / CancelRundownRoutine in queue.c */
WS2IFSL_EXPORT uint32_t ws2ifsl_apc_rundown(uint32_t proc_handle, uint32_t queue_kind) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        return 0u;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_handle - 1u];
    if ((proc->state_flags & WS2IFSL_PROC_ACTIVE) == 0u) {
        return 0u;
    }
    proc->state_flags |= WS2IFSL_PROC_RUNDOWN;
    g_stats.apc_rundowns++;
    if (queue_kind == WS2IFSL_QUEUE_REQUEST) {
        return flush_request_queue(proc);
    }
    if (queue_kind == WS2IFSL_QUEUE_CANCEL) {
        return flush_cancel_queue(proc);
    }
    return 0u;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_get_last_signal_id(uint32_t proc_handle, uint32_t queue_kind) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        return 0u;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_handle - 1u];
    return (queue_kind == WS2IFSL_QUEUE_CANCEL)
        ? proc->last_can_signal_id
        : proc->last_req_signal_id;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_get_last_signal_len(uint32_t proc_handle) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        return 0u;
    }
    return g_procs[proc_handle - 1u].last_req_signal_len;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_get_queue_depth(uint32_t proc_handle, uint32_t queue_kind) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        return 0u;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_handle - 1u];
    return (queue_kind == WS2IFSL_QUEUE_CANCEL) ? proc->can_count : proc->req_count;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_get_queue_busy(uint32_t proc_handle, uint32_t queue_kind) {
    if (proc_handle == 0u || proc_handle > WS2IFSL_MAX_PROCESSES) {
        return 0u;
    }
    ws2ifsl_process_t *proc = &g_procs[proc_handle - 1u];
    return (queue_kind == WS2IFSL_QUEUE_CANCEL) ? proc->can_busy : proc->req_busy;
}

WS2IFSL_EXPORT uint32_t ws2ifsl_get_stat(uint32_t stat_id) {
    switch (stat_id) {
    case WS2IFSL_STAT_REQ_QUEUED:       return g_stats.req_queued;
    case WS2IFSL_STAT_REQ_DEQUEUED:     return g_stats.req_dequeued;
    case WS2IFSL_STAT_REQ_COMPLETED:    return g_stats.req_completed;
    case WS2IFSL_STAT_REQ_CANCELLED:    return g_stats.req_cancelled;
    case WS2IFSL_STAT_CAN_QUEUED:       return g_stats.can_queued;
    case WS2IFSL_STAT_CAN_COMPLETED:    return g_stats.can_completed;
    case WS2IFSL_STAT_APC_REQ_SIGNALS:  return g_stats.apc_req_signals;
    case WS2IFSL_STAT_APC_CAN_SIGNALS:  return g_stats.apc_can_signals;
    case WS2IFSL_STAT_APC_RUNDOWNS:     return g_stats.apc_rundowns;
    case WS2IFSL_STAT_ACTIVE_PROCESSES: return g_stats.active_processes;
    case WS2IFSL_STAT_ACTIVE_SOCKETS:   return g_stats.active_sockets;
    case WS2IFSL_STAT_LAST_STATUS:      return g_stats.last_status;
    case WS2IFSL_STAT_FASTIO_HITS:      return g_stats.fastio_hits;
    case WS2IFSL_STAT_FASTIO_MISSES:    return g_stats.fastio_misses;
    default:                            return 0u;
    }
}
