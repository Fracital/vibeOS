/*
 * NT 5.1 (Windows XP) Local Procedure Call (base/ntos/lpc)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/ntlpcapi.h: PORT_MESSAGE layout, LPC_* message types,
 *                                LPC_KERNELMODE_MESSAGE, PORT_MAXIMUM_MESSAGE_LENGTH,
 *                                PORT_VIEW, REMOTE_PORT_VIEW, LPC_CLIENT_DIED_MSG
 *   - base/ntos/inc/lpc.h:       LPCP_PORT_OBJECT, LPCP_MESSAGE, PORT_TYPE,
 *                                SERVER_CONNECTION_PORT, UNCONNECTED_COMMUNICATION_PORT,
 *                                SERVER_COMMUNICATION_PORT, CLIENT_COMMUNICATION_PORT,
 *                                PORT_WAITABLE, PORT_NAME_DELETED, PORT_DYNAMIC_SECURITY,
 *                                LPCP_ZONE_ALIGNMENT
 *   - base/ntos/lpc/lpcp.h:      LpcpGenerateMessageId, LpcpGenerateCallbackId,
 *                                LPCP_VALIDATE_REASON_*, LPCP_MUTEX_*
 *   - base/ntos/lpc/lpcinit.c:   LpcInitSystem zone sizing, initial MessageId/CallbackId (1),
 *                                LpcpMessageTypeName table
 *   - base/ntos/lpc/lpccreat.c:  LpcpCreatePort, NtCreatePort, NtCreateWaitablePort
 *   - base/ntos/lpc/lpcclose.c:  LpcpClosePort, LpcpDeletePort, LpcExitThread
 *   - base/ntos/lpc/lpcqueue.c:  LpcpInitializePortQueue, LpcpDestroyPortQueue,
 *                                LpcDisconnectPort, LpcpAllocateFromPortZone,
 *                                LpcpFreeToPortZone, LpcpSaveDataInfoMessage,
 *                                LpcpFindDataInfoMessage, LpcpFreeDataInfoMessage
 *   - base/ntos/lpc/lpcconn.c:   NtConnectPort connection request creation and queueing
 *   - base/ntos/lpc/lpccompl.c:  NtAcceptConnectPort, NtCompleteConnectPort,
 *                                LpcpPrepareToWakeClient
 *   - base/ntos/lpc/lpcsend.c:   NtRequestPort, NtRequestWaitReplyPort validation,
 *                                routing, MessageId stamping, reply chain registration
 *   - base/ntos/lpc/lpcreply.c:  NtReplyPort, LpcpValidateClientPort, reply matching
 *   - public/sdk/inc/ntstatus.h: exact NTSTATUS codes
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef int16_t  CSHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  CLONG;
typedef int32_t  NTSTATUS;
typedef uint32_t HANDLE;
typedef uint32_t SIZE_T;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                  ((NTSTATUS)0x00000000)
#define STATUS_PENDING                  ((NTSTATUS)0x00000103)
#define STATUS_UNSUCCESSFUL             ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_HANDLE           ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_CID              ((NTSTATUS)0xC000000B)
#define STATUS_INVALID_PARAMETER        ((NTSTATUS)0xC000000D)
#define STATUS_NO_MEMORY                ((NTSTATUS)0xC0000017)
#define STATUS_OBJECT_TYPE_MISMATCH     ((NTSTATUS)0xC0000024)
#define STATUS_INVALID_PORT_ATTRIBUTES  ((NTSTATUS)0xC000002E)
#define STATUS_PORT_MESSAGE_TOO_LONG    ((NTSTATUS)0xC000002F)
#define STATUS_OBJECT_NAME_INVALID      ((NTSTATUS)0xC0000033)
#define STATUS_OBJECT_NAME_NOT_FOUND    ((NTSTATUS)0xC0000034)
#define STATUS_OBJECT_NAME_COLLISION    ((NTSTATUS)0xC0000035)
#define STATUS_PORT_DISCONNECTED        ((NTSTATUS)0xC0000037)
#define STATUS_PORT_CONNECTION_REFUSED  ((NTSTATUS)0xC0000041)
#define STATUS_INVALID_PORT_HANDLE      ((NTSTATUS)0xC0000042)
#define STATUS_INSUFFICIENT_RESOURCES   ((NTSTATUS)0xC000009A)
#define STATUS_INVALID_PARAMETER_3      ((NTSTATUS)0xC00000F1)
#define STATUS_INVALID_PARAMETER_4      ((NTSTATUS)0xC00000F2)
#define STATUS_REPLY_MESSAGE_MISMATCH   ((NTSTATUS)0xC000021F)
#define STATUS_NOT_FOUND                ((NTSTATUS)0xC0000225)

/* ---- Processor mode ---- */

#define LPC_KERNEL_MODE                 ((BYTE)0u)
#define LPC_USER_MODE                   ((BYTE)1u)

/* ---- LPC message types (public/sdk/inc/ntlpcapi.h) ---- */

#define LPC_REQUEST                     1u
#define LPC_REPLY                       2u
#define LPC_DATAGRAM                    3u
#define LPC_LOST_REPLY                  4u
#define LPC_PORT_CLOSED                 5u
#define LPC_CLIENT_DIED                 6u
#define LPC_EXCEPTION                   7u
#define LPC_DEBUG_EVENT                 8u
#define LPC_ERROR_EVENT                 9u
#define LPC_CONNECTION_REQUEST          10u
#define LPC_MAX_MSG_TYPE                10u
#define LPC_KERNELMODE_MESSAGE          0x8000u

/* ---- Port size constants (32-bit NT 5.1) ---- */

#define PORT_MAXIMUM_MESSAGE_LENGTH     256u
#define LPC_MAX_MESSAGE_LENGTH          PORT_MAXIMUM_MESSAGE_LENGTH
#define LPCP_ZONE_ALIGNMENT             16u
#define LPCP_ZONE_ALIGNMENT_MASK        (~(LPCP_ZONE_ALIGNMENT - 1u))

/* 32-bit x86 LPCP_MESSAGE header before Request (LIST_ENTRY + 3 ptrs) = 20 */
#define LPCP_MESSAGE_HEADER_SIZE        20u
/* 32-bit x86 LPCP_CONNECTION_MESSAGE (PORT_VIEW 24 + 2 ptrs + REMOTE_PORT_VIEW 12) = 44 */
#define LPCP_CONNECTION_MSG_SIZE        44u

/* ---- Port flags (base/ntos/inc/lpc.h) ---- */

#define PORT_TYPE                       0x0000000Fu
#define SERVER_CONNECTION_PORT          0x00000001u
#define UNCONNECTED_COMMUNICATION_PORT  0x00000002u
#define SERVER_COMMUNICATION_PORT       0x00000003u
#define CLIENT_COMMUNICATION_PORT       0x00000004u
#define PORT_WAITABLE                   0x20000000u
#define PORT_NAME_DELETED               0x40000000u
#define PORT_DYNAMIC_SECURITY           0x80000000u

/* ---- Validation reasons (base/ntos/lpc/lpcp.h) ---- */

#define LPCP_VALIDATE_REASON_IMPERSONATION 1u
#define LPCP_VALIDATE_REASON_REPLY         2u
#define LPCP_VALIDATE_REASON_WRONG_DATA    3u

/* ---- Static pool capacities ---- */

#define LPC_MAX_PORTS                   64u
#define LPC_MAX_MESSAGES                256u
#define LPC_MAX_THREADS                 64u
#define LPC_MAX_PORT_NAME               64u
#define LPC_MAX_PAYLOAD_BYTES           (PORT_MAXIMUM_MESSAGE_LENGTH - 24u)
#define LPC_IO_BUF_SIZE                 512u
#define LPC_INVALID_IDX                 0xFFFFu
#define LPC_HANDLE_BASE                 0x100u
#define LPC_HANDLE_INC                  4u

/* ---- NT 5.1 32-bit wire structures ---- */

typedef struct _LPC_CLIENT_ID {
    ULONG UniqueProcess;
    ULONG UniqueThread;
} LPC_CLIENT_ID;

typedef struct _PORT_MESSAGE {
    union {
        struct {
            USHORT DataLength;
            USHORT TotalLength;
        } s1;
        ULONG Length;
    } u1;
    union {
        struct {
            USHORT Type;
            USHORT DataInfoOffset;
        } s2;
        ULONG ZeroInit;
    } u2;
    LPC_CLIENT_ID ClientId;
    ULONG MessageId;
    ULONG CallbackOrViewSize;
} PORT_MESSAGE;

/* Verify exact 32-bit NT 5.1 PORT_MESSAGE layout (24 bytes). */
_Static_assert(sizeof(PORT_MESSAGE) == 24u, "PORT_MESSAGE must be 24 bytes");

/* ---- Internal static pool records ---- */

typedef struct _LPC_MSG_ENTRY {
    BYTE in_use;
    BYTE in_queue;
    BYTE in_datainfo;
    BYTE pad0;
    uint16_t prev_idx;
    uint16_t next_idx;
    uint16_t sender_port_idx;
    uint16_t replied_thread_idx;
    uint16_t client_port_idx;      /* for LPC_CONNECTION_REQUEST */
    uint16_t owner_queue_port_idx; /* port holding this msg in ReceiveHead or DataInfo */
    ULONG port_context;
    PORT_MESSAGE request;
    BYTE data[LPC_MAX_PAYLOAD_BYTES];
} LPC_MSG_ENTRY;

typedef struct _LPC_THREAD_ENTRY {
    BYTE in_use;
    BYTE exit_thread_called;
    BYTE has_reply;
    BYTE pad0;
    ULONG unique_process;
    ULONG unique_thread;
    ULONG reply_message_id;
    NTSTATUS reply_status;
    uint16_t reply_msg_idx;
    uint16_t waiting_port_idx;
    uint16_t reply_chain_port_idx;
    uint16_t reply_chain_prev;
    uint16_t reply_chain_next;
    int32_t reply_semaphore;
} LPC_THREAD_ENTRY;

typedef struct _LPC_PORT_ENTRY {
    BYTE in_use;
    BYTE name_len;
    BYTE wait_event_signaled;
    BYTE pad0;
    uint16_t connection_port_idx;
    uint16_t connected_port_idx;
    uint16_t client_thread_idx;
    uint16_t queue_head;
    uint16_t queue_tail;
    uint16_t queue_count;
    uint16_t reply_chain_head;
    uint16_t reply_chain_tail;
    uint16_t datainfo_head;
    uint16_t datainfo_tail;
    uint16_t datainfo_count;
    uint16_t max_message_length;
    uint16_t max_connection_info_length;
    uint16_t system_handle_count;
    uint16_t pad1;
    int32_t queue_semaphore;
    ULONG flags;
    ULONG port_context;
    LPC_CLIENT_ID creator;
    ULONG client_section_base;
    ULONG server_section_base;
    char name[LPC_MAX_PORT_NAME];
} LPC_PORT_ENTRY;

/* ---- Global LPC state ---- */

static LPC_PORT_ENTRY   g_ports[LPC_MAX_PORTS];
static LPC_MSG_ENTRY    g_msgs[LPC_MAX_MESSAGES];
static LPC_THREAD_ENTRY g_threads[LPC_MAX_THREADS];

static ULONG g_next_message_id = 1u;
static ULONG g_next_callback_id = 1u;
static ULONG g_max_zone_entry_size = 0u;
static ULONG g_max_message_size = 0u;
static ULONG g_total_messages = 0u;
static ULONG g_call_op_count = 0u;
static ULONG g_callback_op_count = 0u;
static ULONG g_datagram_op_count = 0u;
static ULONG g_current_pid = 4u;
static ULONG g_current_tid = 8u;
static NTSTATUS g_last_status = STATUS_SUCCESS;
static BYTE g_initialized = 0u;

static BYTE g_io_a[LPC_IO_BUF_SIZE];
static BYTE g_io_b[LPC_IO_BUF_SIZE];

/* ---- Freestanding memory helpers ---- */

static void lpc_zero(void *dst, uint32_t len) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void lpc_copy(void *dst, const void *src, uint32_t len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

static BYTE lpc_ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

static int lpc_name_eq_ci(const char *a, uint32_t alen, const char *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0;
    }
    for (i = 0u; i < alen; i++) {
        if (lpc_ascii_lower((BYTE)a[i]) != lpc_ascii_lower((BYTE)b[i])) {
            return 0;
        }
    }
    return 1;
}

static uint32_t lpc_cstr_len(const char *s, uint32_t max_len) {
    uint32_t n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (n < max_len && s[n] != '\0') {
        n++;
    }
    return n;
}

/* ---- Handle <-> pool index conversion ---- */

static HANDLE lpc_idx_to_handle(uint16_t idx) {
    return (HANDLE)(LPC_HANDLE_BASE + ((ULONG)idx * LPC_HANDLE_INC));
}

static uint16_t lpc_handle_to_idx(HANDLE h) {
    ULONG off;
    if (h < LPC_HANDLE_BASE) {
        return LPC_INVALID_IDX;
    }
    off = h - LPC_HANDLE_BASE;
    if ((off % LPC_HANDLE_INC) != 0u) {
        return LPC_INVALID_IDX;
    }
    off /= LPC_HANDLE_INC;
    if (off >= LPC_MAX_PORTS) {
        return LPC_INVALID_IDX;
    }
    if (!g_ports[off].in_use) {
        return LPC_INVALID_IDX;
    }
    return (uint16_t)off;
}

/* ---- ID generators (base/ntos/lpc/lpcp.h) ---- */

static ULONG lpcp_gen_message_id(void) {
    ULONG id = g_next_message_id;
    g_next_message_id++;
    if (g_next_message_id == 0u) {
        g_next_message_id = 1u;
    }
    return id;
}

static ULONG lpcp_gen_callback_id(void) {
    ULONG id = g_next_callback_id;
    g_next_callback_id++;
    if (g_next_callback_id == 0u) {
        g_next_callback_id = 1u;
    }
    return id;
}

/* ---- Thread pool helpers ---- */

static uint16_t lpc_find_thread(ULONG pid, ULONG tid) {
    uint16_t i;
    for (i = 0u; i < LPC_MAX_THREADS; i++) {
        if (g_threads[i].in_use &&
            g_threads[i].unique_process == pid &&
            g_threads[i].unique_thread == tid) {
            return i;
        }
    }
    return LPC_INVALID_IDX;
}

static uint16_t lpc_get_or_create_thread(ULONG pid, ULONG tid) {
    uint16_t idx = lpc_find_thread(pid, tid);
    uint16_t i;
    if (idx != LPC_INVALID_IDX) {
        return idx;
    }
    for (i = 0u; i < LPC_MAX_THREADS; i++) {
        if (!g_threads[i].in_use) {
            lpc_zero(&g_threads[i], (uint32_t)sizeof(LPC_THREAD_ENTRY));
            g_threads[i].in_use = 1u;
            g_threads[i].unique_process = pid;
            g_threads[i].unique_thread = tid;
            g_threads[i].reply_msg_idx = LPC_INVALID_IDX;
            g_threads[i].waiting_port_idx = LPC_INVALID_IDX;
            g_threads[i].reply_chain_port_idx = LPC_INVALID_IDX;
            g_threads[i].reply_chain_prev = LPC_INVALID_IDX;
            g_threads[i].reply_chain_next = LPC_INVALID_IDX;
            return i;
        }
    }
    return LPC_INVALID_IDX;
}

static void lpc_reply_chain_remove(uint16_t tidx) {
    LPC_THREAD_ENTRY *t = &g_threads[tidx];
    uint16_t pidx = t->reply_chain_port_idx;
    if (pidx == LPC_INVALID_IDX) {
        return;
    }
    if (pidx < LPC_MAX_PORTS) {
        LPC_PORT_ENTRY *p = &g_ports[pidx];
        if (t->reply_chain_prev != LPC_INVALID_IDX) {
            g_threads[t->reply_chain_prev].reply_chain_next = t->reply_chain_next;
        } else if (p->reply_chain_head == tidx) {
            p->reply_chain_head = t->reply_chain_next;
        }
        if (t->reply_chain_next != LPC_INVALID_IDX) {
            g_threads[t->reply_chain_next].reply_chain_prev = t->reply_chain_prev;
        } else if (p->reply_chain_tail == tidx) {
            p->reply_chain_tail = t->reply_chain_prev;
        }
    }
    t->reply_chain_port_idx = LPC_INVALID_IDX;
    t->reply_chain_prev = LPC_INVALID_IDX;
    t->reply_chain_next = LPC_INVALID_IDX;
}

static void lpc_reply_chain_insert_tail(uint16_t pidx, uint16_t tidx) {
    LPC_PORT_ENTRY *p = &g_ports[pidx];
    LPC_THREAD_ENTRY *t = &g_threads[tidx];
    if (t->reply_chain_port_idx != LPC_INVALID_IDX) {
        lpc_reply_chain_remove(tidx);
    }
    t->reply_chain_port_idx = pidx;
    t->reply_chain_prev = p->reply_chain_tail;
    t->reply_chain_next = LPC_INVALID_IDX;
    if (p->reply_chain_tail != LPC_INVALID_IDX) {
        g_threads[p->reply_chain_tail].reply_chain_next = tidx;
    } else {
        p->reply_chain_head = tidx;
    }
    p->reply_chain_tail = tidx;
}

/* ---- Message zone & queue helpers (base/ntos/lpc/lpcqueue.c) ---- */

static uint16_t lpcp_alloc_msg(void) {
    uint16_t i;
    for (i = 0u; i < LPC_MAX_MESSAGES; i++) {
        if (!g_msgs[i].in_use) {
            lpc_zero(&g_msgs[i], (uint32_t)sizeof(LPC_MSG_ENTRY));
            g_msgs[i].in_use = 1u;
            g_msgs[i].prev_idx = LPC_INVALID_IDX;
            g_msgs[i].next_idx = LPC_INVALID_IDX;
            g_msgs[i].sender_port_idx = LPC_INVALID_IDX;
            g_msgs[i].replied_thread_idx = LPC_INVALID_IDX;
            g_msgs[i].client_port_idx = LPC_INVALID_IDX;
            g_msgs[i].owner_queue_port_idx = LPC_INVALID_IDX;
            g_total_messages++;
            return i;
        }
    }
    return LPC_INVALID_IDX;
}

static void lpcp_queue_remove(uint16_t pidx, uint16_t midx) {
    LPC_PORT_ENTRY *p = &g_ports[pidx];
    LPC_MSG_ENTRY *m = &g_msgs[midx];
    if (!m->in_queue) {
        return;
    }
    if (m->prev_idx != LPC_INVALID_IDX) {
        g_msgs[m->prev_idx].next_idx = m->next_idx;
    } else if (p->queue_head == midx) {
        p->queue_head = m->next_idx;
    }
    if (m->next_idx != LPC_INVALID_IDX) {
        g_msgs[m->next_idx].prev_idx = m->prev_idx;
    } else if (p->queue_tail == midx) {
        p->queue_tail = m->prev_idx;
    }
    if (p->queue_count > 0u) {
        p->queue_count--;
    }
    m->in_queue = 0u;
    m->prev_idx = LPC_INVALID_IDX;
    m->next_idx = LPC_INVALID_IDX;
    m->owner_queue_port_idx = LPC_INVALID_IDX;
}

static void lpcp_queue_insert_tail(uint16_t pidx, uint16_t midx) {
    LPC_PORT_ENTRY *p = &g_ports[pidx];
    LPC_MSG_ENTRY *m = &g_msgs[midx];
    if (m->in_queue) {
        lpcp_queue_remove(m->owner_queue_port_idx, midx);
    }
    m->in_queue = 1u;
    m->owner_queue_port_idx = pidx;
    m->prev_idx = p->queue_tail;
    m->next_idx = LPC_INVALID_IDX;
    if (p->queue_tail != LPC_INVALID_IDX) {
        g_msgs[p->queue_tail].next_idx = midx;
    } else {
        p->queue_head = midx;
    }
    p->queue_tail = midx;
    p->queue_count++;
    p->queue_semaphore++;
    if (p->flags & PORT_WAITABLE) {
        p->wait_event_signaled = 1u;
    }
}

static void lpcp_datainfo_remove(uint16_t pidx, uint16_t midx) {
    LPC_PORT_ENTRY *p = &g_ports[pidx];
    LPC_MSG_ENTRY *m = &g_msgs[midx];
    if (!m->in_datainfo) {
        return;
    }
    if (m->prev_idx != LPC_INVALID_IDX) {
        g_msgs[m->prev_idx].next_idx = m->next_idx;
    } else if (p->datainfo_head == midx) {
        p->datainfo_head = m->next_idx;
    }
    if (m->next_idx != LPC_INVALID_IDX) {
        g_msgs[m->next_idx].prev_idx = m->prev_idx;
    } else if (p->datainfo_tail == midx) {
        p->datainfo_tail = m->prev_idx;
    }
    if (p->datainfo_count > 0u) {
        p->datainfo_count--;
    }
    m->in_datainfo = 0u;
    m->prev_idx = LPC_INVALID_IDX;
    m->next_idx = LPC_INVALID_IDX;
    m->owner_queue_port_idx = LPC_INVALID_IDX;
}

static void lpcp_free_msg(uint16_t midx) {
    LPC_MSG_ENTRY *m;
    if (midx >= LPC_MAX_MESSAGES) {
        return;
    }
    m = &g_msgs[midx];
    if (!m->in_use) {
        return;
    }
    if (m->in_queue && m->owner_queue_port_idx < LPC_MAX_PORTS) {
        lpcp_queue_remove(m->owner_queue_port_idx, midx);
    }
    if (m->in_datainfo && m->owner_queue_port_idx < LPC_MAX_PORTS) {
        lpcp_datainfo_remove(m->owner_queue_port_idx, midx);
    }
    m->replied_thread_idx = LPC_INVALID_IDX;
    m->client_port_idx = LPC_INVALID_IDX;
    m->in_use = 0u;
    if (g_total_messages > 0u) {
        g_total_messages--;
    }
}

static uint16_t lpcp_get_conn_port_idx(uint16_t pidx) {
    LPC_PORT_ENTRY *p = &g_ports[pidx];
    if ((p->flags & PORT_TYPE) > UNCONNECTED_COMMUNICATION_PORT) {
        return p->connection_port_idx;
    }
    return pidx;
}

static void lpcp_save_datainfo_internal(uint16_t pidx, uint16_t midx) {
    uint16_t conn_idx = lpcp_get_conn_port_idx(pidx);
    LPC_PORT_ENTRY *p;
    LPC_MSG_ENTRY *m;
    if (conn_idx == LPC_INVALID_IDX || conn_idx >= LPC_MAX_PORTS) {
        return;
    }
    p = &g_ports[conn_idx];
    m = &g_msgs[midx];
    if (m->in_queue) {
        lpcp_queue_remove(m->owner_queue_port_idx, midx);
    }
    if (m->in_datainfo) {
        lpcp_datainfo_remove(m->owner_queue_port_idx, midx);
    }
    m->in_datainfo = 1u;
    m->owner_queue_port_idx = conn_idx;
    m->prev_idx = p->datainfo_tail;
    m->next_idx = LPC_INVALID_IDX;
    if (p->datainfo_tail != LPC_INVALID_IDX) {
        g_msgs[p->datainfo_tail].next_idx = midx;
    } else {
        p->datainfo_head = midx;
    }
    p->datainfo_tail = midx;
    p->datainfo_count++;
}

static uint16_t lpcp_find_datainfo_internal(uint16_t pidx, ULONG msg_id, ULONG cb_id) {
    uint16_t conn_idx = lpcp_get_conn_port_idx(pidx);
    uint16_t cur;
    if (conn_idx == LPC_INVALID_IDX || conn_idx >= LPC_MAX_PORTS) {
        return LPC_INVALID_IDX;
    }
    cur = g_ports[conn_idx].datainfo_head;
    while (cur != LPC_INVALID_IDX) {
        LPC_MSG_ENTRY *m = &g_msgs[cur];
        if (m->request.MessageId == msg_id && m->request.CallbackOrViewSize == cb_id) {
            return cur;
        }
        cur = m->next_idx;
    }
    return LPC_INVALID_IDX;
}

static void lpcp_free_datainfo_internal(uint16_t pidx, ULONG msg_id, ULONG cb_id) {
    uint16_t midx = lpcp_find_datainfo_internal(pidx, msg_id, cb_id);
    if (midx != LPC_INVALID_IDX) {
        lpcp_free_msg(midx);
    }
}

/* ---- Port queue initialization and teardown (base/ntos/lpc/lpcqueue.c) ---- */

static void lpcp_init_port_queue_internal(LPC_PORT_ENTRY *p) {
    p->queue_head = LPC_INVALID_IDX;
    p->queue_tail = LPC_INVALID_IDX;
    p->queue_count = 0u;
    p->queue_semaphore = 0;
    p->reply_chain_head = LPC_INVALID_IDX;
    p->reply_chain_tail = LPC_INVALID_IDX;
    p->datainfo_head = LPC_INVALID_IDX;
    p->datainfo_tail = LPC_INVALID_IDX;
    p->datainfo_count = 0u;
}

static void lpcp_destroy_port_queue_internal(uint16_t pidx) {
    LPC_PORT_ENTRY *p = &g_ports[pidx];
    uint16_t tidx;
    uint16_t midx;

    if (((p->flags & PORT_TYPE) != UNCONNECTED_COMMUNICATION_PORT) &&
        p->connected_port_idx != LPC_INVALID_IDX &&
        p->connected_port_idx < LPC_MAX_PORTS) {
        LPC_PORT_ENTRY *peer = &g_ports[p->connected_port_idx];
        peer->connected_port_idx = LPC_INVALID_IDX;
        if (peer->connection_port_idx != LPC_INVALID_IDX) {
            peer->connection_port_idx = LPC_INVALID_IDX;
        }
    }

    if ((p->flags & PORT_TYPE) == SERVER_CONNECTION_PORT) {
        p->flags |= PORT_NAME_DELETED;
    }

    /* Wake all threads waiting on this port's reply chain with STATUS_PORT_DISCONNECTED. */
    tidx = p->reply_chain_head;
    while (tidx != LPC_INVALID_IDX) {
        LPC_THREAD_ENTRY *t = &g_threads[tidx];
        uint16_t next = t->reply_chain_next;
        if (t->exit_thread_called) {
            break;
        }
        lpc_reply_chain_remove(tidx);
        if (t->reply_semaphore == 0) {
            if (t->reply_msg_idx != LPC_INVALID_IDX) {
                lpcp_free_msg(t->reply_msg_idx);
                t->reply_msg_idx = LPC_INVALID_IDX;
            }
            t->reply_message_id = 0u;
            t->reply_status = STATUS_PORT_DISCONNECTED;
            t->has_reply = 0u;
            t->waiting_port_idx = LPC_INVALID_IDX;
            t->reply_semaphore = 1;
        }
        tidx = next;
    }
    p->reply_chain_head = LPC_INVALID_IDX;
    p->reply_chain_tail = LPC_INVALID_IDX;

    /* Drain all queued messages. */
    while (p->queue_head != LPC_INVALID_IDX) {
        midx = p->queue_head;
        lpcp_free_msg(midx);
    }
    p->queue_semaphore = 0;
    p->wait_event_signaled = 0u;
}

/* ---- Move message helper (base/ntos/lpc/lpcp.h) ---- */

static void lpcp_move_message(LPC_MSG_ENTRY *dst,
                              const PORT_MESSAGE *src_hdr,
                              const BYTE *src_data,
                              ULONG msg_type,
                              const LPC_CLIENT_ID *cid) {
    ULONG data_len = (ULONG)src_hdr->u1.s1.DataLength;
    if (data_len > LPC_MAX_PAYLOAD_BYTES) {
        data_len = LPC_MAX_PAYLOAD_BYTES;
    }
    dst->request.u1.s1.DataLength = (USHORT)data_len;
    dst->request.u1.s1.TotalLength = (USHORT)(sizeof(PORT_MESSAGE) + data_len);
    dst->request.u2.s2.Type = (USHORT)(msg_type ? msg_type : src_hdr->u2.s2.Type);
    dst->request.u2.s2.DataInfoOffset = src_hdr->u2.s2.DataInfoOffset;
    if (cid != NULL) {
        dst->request.ClientId = *cid;
    } else {
        dst->request.ClientId = src_hdr->ClientId;
    }
    dst->request.MessageId = src_hdr->MessageId;
    dst->request.CallbackOrViewSize = src_hdr->CallbackOrViewSize;
    if (data_len > 0u && src_data != NULL) {
        lpc_copy(dst->data, src_data, data_len);
    }
}

/* ---- Client port validation (base/ntos/lpc/lpcreply.c) ---- */

static BOOLEAN lpcp_validate_client_port(uint16_t tidx, uint16_t reply_pidx, ULONG reason) {
    LPC_THREAD_ENTRY *t = &g_threads[tidx];
    LPC_PORT_ENTRY *reply_port = &g_ports[reply_pidx];
    uint16_t wait_pidx;
    (void)reason;

    if (t->reply_msg_idx != LPC_INVALID_IDX) {
        return TRUE;
    }
    wait_pidx = t->waiting_port_idx;
    if (wait_pidx == LPC_INVALID_IDX || wait_pidx >= LPC_MAX_PORTS) {
        return FALSE;
    }
    if (wait_pidx == reply_pidx) {
        return TRUE;
    }
    if (reply_port->connection_port_idx == wait_pidx) {
        return TRUE;
    }
    if (reply_port->connected_port_idx == wait_pidx) {
        return TRUE;
    }
    return FALSE;
}

/* ---- Port allocation helper ---- */

static uint16_t lpcp_alloc_port_slot(void) {
    uint16_t i;
    for (i = 0u; i < LPC_MAX_PORTS; i++) {
        if (!g_ports[i].in_use) {
            lpc_zero(&g_ports[i], (uint32_t)sizeof(LPC_PORT_ENTRY));
            g_ports[i].in_use = 1u;
            g_ports[i].connection_port_idx = LPC_INVALID_IDX;
            g_ports[i].connected_port_idx = LPC_INVALID_IDX;
            g_ports[i].client_thread_idx = LPC_INVALID_IDX;
            lpcp_init_port_queue_internal(&g_ports[i]);
            return i;
        }
    }
    return LPC_INVALID_IDX;
}

static uint16_t lpcp_find_named_port(const char *name, uint32_t name_len) {
    uint16_t i;
    for (i = 0u; i < LPC_MAX_PORTS; i++) {
        if (g_ports[i].in_use &&
            ((g_ports[i].flags & PORT_TYPE) == SERVER_CONNECTION_PORT) &&
            ((g_ports[i].flags & PORT_NAME_DELETED) == 0u) &&
            lpc_name_eq_ci(g_ports[i].name, g_ports[i].name_len, name, name_len)) {
            return i;
        }
    }
    return LPC_INVALID_IDX;
}

/* ---- Common port creation (base/ntos/lpc/lpccreat.c) ---- */

static NTSTATUS lpcp_create_port_internal(const char *name,
                                          uint32_t name_len,
                                          ULONG max_conn_info_len,
                                          ULONG max_msg_len,
                                          ULONG max_pool_usage,
                                          BYTE waitable,
                                          HANDLE *out_handle) {
    uint16_t pidx;
    LPC_PORT_ENTRY *p;
    ULONG max_allowed_msg;
    ULONG max_allowed_conn;
    (void)max_pool_usage;

    if (!g_initialized) {
        /* Lazy init so callers can also call directly. */
        ULONG zone = PORT_MAXIMUM_MESSAGE_LENGTH + LPCP_MESSAGE_HEADER_SIZE +
                     (ULONG)sizeof(PORT_MESSAGE) + LPCP_CONNECTION_MSG_SIZE;
        zone = (zone + LPCP_ZONE_ALIGNMENT - 1u) & LPCP_ZONE_ALIGNMENT_MASK;
        g_max_zone_entry_size = zone;
        g_max_message_size = PORT_MAXIMUM_MESSAGE_LENGTH;
        g_next_message_id = 1u;
        g_next_callback_id = 1u;
        g_initialized = 1u;
    }

    if (out_handle == NULL) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    *out_handle = 0u;

    if (name_len >= LPC_MAX_PORT_NAME) {
        g_last_status = STATUS_OBJECT_NAME_INVALID;
        return STATUS_OBJECT_NAME_INVALID;
    }

    max_allowed_msg = g_max_message_size;
    max_allowed_conn = max_allowed_msg - (ULONG)sizeof(PORT_MESSAGE) - LPCP_CONNECTION_MSG_SIZE;

    if (max_msg_len > max_allowed_msg) {
        g_last_status = STATUS_INVALID_PARAMETER_4;
        return STATUS_INVALID_PARAMETER_4;
    }
    if (max_msg_len == 0u) {
        max_msg_len = max_allowed_msg;
    }
    if (max_conn_info_len > max_allowed_conn) {
        g_last_status = STATUS_INVALID_PARAMETER_3;
        return STATUS_INVALID_PARAMETER_3;
    }

    if (name != NULL && name_len > 0u) {
        if (lpcp_find_named_port(name, name_len) != LPC_INVALID_IDX) {
            g_last_status = STATUS_OBJECT_NAME_COLLISION;
            return STATUS_OBJECT_NAME_COLLISION;
        }
    }

    pidx = lpcp_alloc_port_slot();
    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INSUFFICIENT_RESOURCES;
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    p = &g_ports[pidx];
    p->connection_port_idx = pidx;
    p->creator.UniqueProcess = g_current_pid;
    p->creator.UniqueThread = g_current_tid;
    p->max_message_length = (USHORT)max_msg_len;
    p->max_connection_info_length = (USHORT)max_conn_info_len;
    p->system_handle_count = 1u;

    if (name == NULL || name_len == 0u) {
        p->flags = UNCONNECTED_COMMUNICATION_PORT;
        p->connected_port_idx = pidx;
    } else {
        p->flags = SERVER_CONNECTION_PORT;
        lpc_copy(p->name, name, name_len);
        p->name[name_len] = '\0';
        p->name_len = (BYTE)name_len;
    }

    if (waitable) {
        p->flags |= PORT_WAITABLE;
    }

    *out_handle = lpc_idx_to_handle(pidx);
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/* ---- Message header validation helper (lpcsend.c / lpcreply.c) ---- */

static NTSTATUS lpcp_validate_header_internal(USHORT data_len,
                                              USHORT total_len,
                                              USHORT type,
                                              USHORT data_info_offset,
                                              ULONG max_msg_len,
                                              BYTE previous_mode,
                                              BYTE require_zero_type,
                                              BYTE disallow_data_info) {
    USHORT eff_type = type;

    if (previous_mode != LPC_KERNEL_MODE) {
        eff_type = (USHORT)(type & ~LPC_KERNELMODE_MESSAGE);
    }

    if (require_zero_type) {
        if ((eff_type & ~LPC_KERNELMODE_MESSAGE) != 0u) {
            return STATUS_INVALID_PARAMETER;
        }
    } else {
        USHORT base_type = (USHORT)(eff_type & ~LPC_KERNELMODE_MESSAGE);
        if (base_type > LPC_MAX_MSG_TYPE) {
            return STATUS_INVALID_PARAMETER;
        }
    }

    if (disallow_data_info && data_info_offset != 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    if (((ULONG)data_len + (ULONG)sizeof(PORT_MESSAGE)) > (ULONG)total_len) {
        return STATUS_INVALID_PARAMETER;
    }

    if (total_len > max_msg_len || total_len <= data_len) {
        return STATUS_PORT_MESSAGE_TOO_LONG;
    }

    return STATUS_SUCCESS;
}

/* ---- Routing helper (base/ntos/lpc/lpcsend.c) ---- */

static NTSTATUS lpcp_resolve_queue_port(uint16_t src_pidx,
                                        uint16_t *out_queue_pidx,
                                        ULONG *out_port_context) {
    LPC_PORT_ENTRY *src = &g_ports[src_pidx];
    uint16_t qidx = LPC_INVALID_IDX;
    ULONG ctx = 0u;
    ULONG ptype = src->flags & PORT_TYPE;

    if (ptype != SERVER_CONNECTION_PORT) {
        uint16_t peer_idx = src->connected_port_idx;
        if (peer_idx == LPC_INVALID_IDX || peer_idx >= LPC_MAX_PORTS || !g_ports[peer_idx].in_use) {
            return STATUS_PORT_DISCONNECTED;
        }
        qidx = peer_idx;
        if (ptype == CLIENT_COMMUNICATION_PORT) {
            ctx = g_ports[peer_idx].port_context;
            if (src->connection_port_idx == LPC_INVALID_IDX ||
                src->connection_port_idx >= LPC_MAX_PORTS ||
                !g_ports[src->connection_port_idx].in_use) {
                return STATUS_PORT_DISCONNECTED;
            }
            qidx = src->connection_port_idx;
        } else if (ptype != SERVER_COMMUNICATION_PORT) {
            if (src->connection_port_idx == LPC_INVALID_IDX ||
                src->connection_port_idx >= LPC_MAX_PORTS ||
                !g_ports[src->connection_port_idx].in_use) {
                return STATUS_PORT_DISCONNECTED;
            }
            qidx = src->connection_port_idx;
        }
    } else {
        qidx = src_pidx;
    }

    if (qidx == LPC_INVALID_IDX || !g_ports[qidx].in_use) {
        return STATUS_PORT_DISCONNECTED;
    }
    *out_queue_pidx = qidx;
    *out_port_context = ctx;
    return STATUS_SUCCESS;
}

/* ---- Exported API ---- */

WASM_EXPORT void LpcInitSystem(void) {
    ULONG zone;
    lpc_zero(g_ports, (uint32_t)sizeof(g_ports));
    lpc_zero(g_msgs, (uint32_t)sizeof(g_msgs));
    lpc_zero(g_threads, (uint32_t)sizeof(g_threads));
    lpc_zero(g_io_a, LPC_IO_BUF_SIZE);
    lpc_zero(g_io_b, LPC_IO_BUF_SIZE);

    zone = PORT_MAXIMUM_MESSAGE_LENGTH + LPCP_MESSAGE_HEADER_SIZE +
           (ULONG)sizeof(PORT_MESSAGE) + LPCP_CONNECTION_MSG_SIZE;
    zone = (zone + LPCP_ZONE_ALIGNMENT - 1u) & LPCP_ZONE_ALIGNMENT_MASK;
    g_max_zone_entry_size = zone;
    g_max_message_size = PORT_MAXIMUM_MESSAGE_LENGTH;

    g_next_message_id = 1u;
    g_next_callback_id = 1u;
    g_total_messages = 0u;
    g_call_op_count = 0u;
    g_callback_op_count = 0u;
    g_datagram_op_count = 0u;
    g_current_pid = 4u;
    g_current_tid = 8u;
    g_last_status = STATUS_SUCCESS;
    g_initialized = 1u;
}

WASM_EXPORT uint32_t LpcGetIoBufferA(void) { return (uint32_t)(uintptr_t)g_io_a; }
WASM_EXPORT uint32_t LpcGetIoBufferB(void) { return (uint32_t)(uintptr_t)g_io_b; }
WASM_EXPORT uint32_t LpcGetIoBufferSize(void) { return LPC_IO_BUF_SIZE; }
WASM_EXPORT uint32_t LpcGetPortMessageSize(void) { return (uint32_t)sizeof(PORT_MESSAGE); }
WASM_EXPORT uint32_t LpcGetMaxMessageLength(void) { return g_max_message_size; }
WASM_EXPORT uint32_t LpcGetZoneEntrySize(void) { return g_max_zone_entry_size; }
WASM_EXPORT NTSTATUS LpcGetLastStatus(void) { return g_last_status; }

WASM_EXPORT void LpcSetCurrentClientId(ULONG pid, ULONG tid) {
    g_current_pid = pid;
    g_current_tid = tid;
}

WASM_EXPORT ULONG LpcGetCurrentPid(void) { return g_current_pid; }
WASM_EXPORT ULONG LpcGetCurrentTid(void) { return g_current_tid; }

WASM_EXPORT ULONG LpcpGenerateMessageId(void) { return lpcp_gen_message_id(); }
WASM_EXPORT ULONG LpcpGenerateCallbackId(void) { return lpcp_gen_callback_id(); }
WASM_EXPORT ULONG LpcGetNextMessageId(void) { return g_next_message_id; }
WASM_EXPORT ULONG LpcGetNextCallbackId(void) { return g_next_callback_id; }

/* ---- PORT_MESSAGE header pack/unpack & validation ---- */

WASM_EXPORT uint32_t LpcPackLength(uint16_t data_len, uint16_t total_len) {
    return ((uint32_t)total_len << 16) | (uint32_t)data_len;
}

WASM_EXPORT uint32_t LpcPackTypeAndInfo(uint16_t msg_type, uint16_t data_info_offset) {
    return ((uint32_t)data_info_offset << 16) | (uint32_t)msg_type;
}

WASM_EXPORT uint16_t LpcUnpackDataLength(uint32_t length_word) {
    return (uint16_t)(length_word & 0xFFFFu);
}

WASM_EXPORT uint16_t LpcUnpackTotalLength(uint32_t length_word) {
    return (uint16_t)((length_word >> 16) & 0xFFFFu);
}

WASM_EXPORT uint16_t LpcUnpackMessageType(uint32_t zero_init_word) {
    return (uint16_t)(zero_init_word & 0xFFFFu);
}

WASM_EXPORT uint16_t LpcUnpackDataInfoOffset(uint32_t zero_init_word) {
    return (uint16_t)((zero_init_word >> 16) & 0xFFFFu);
}

WASM_EXPORT NTSTATUS LpcpValidatePortMessage(PORT_MESSAGE *msg,
                                             ULONG max_msg_len,
                                             BYTE previous_mode,
                                             BYTE require_zero_type,
                                             BYTE disallow_data_info) {
    NTSTATUS st;
    if (msg == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    st = lpcp_validate_header_internal(msg->u1.s1.DataLength,
                                       msg->u1.s1.TotalLength,
                                       msg->u2.s2.Type,
                                       msg->u2.s2.DataInfoOffset,
                                       max_msg_len,
                                       previous_mode,
                                       require_zero_type,
                                       disallow_data_info);
    if (st == STATUS_SUCCESS && previous_mode != LPC_KERNEL_MODE) {
        msg->u2.s2.Type &= (USHORT)~LPC_KERNELMODE_MESSAGE;
    }
    return st;
}

/* ---- Port creation & lifecycle ---- */

WASM_EXPORT HANDLE NtCreatePortEx(const char *name,
                                  uint32_t name_len,
                                  ULONG max_conn_info_len,
                                  ULONG max_msg_len,
                                  ULONG max_pool_usage) {
    HANDLE h = 0u;
    lpcp_create_port_internal(name, name_len, max_conn_info_len, max_msg_len,
                              max_pool_usage, FALSE, &h);
    return h;
}

WASM_EXPORT HANDLE NtCreateWaitablePortEx(const char *name,
                                          uint32_t name_len,
                                          ULONG max_conn_info_len,
                                          ULONG max_msg_len,
                                          ULONG max_pool_usage) {
    HANDLE h = 0u;
    lpcp_create_port_internal(name, name_len, max_conn_info_len, max_msg_len,
                              max_pool_usage, TRUE, &h);
    return h;
}

WASM_EXPORT NTSTATUS NtCreatePort(HANDLE *port_handle,
                                  const char *name,
                                  ULONG max_conn_info_len,
                                  ULONG max_msg_len,
                                  ULONG max_pool_usage) {
    uint32_t nlen = lpc_cstr_len(name, LPC_MAX_PORT_NAME);
    return lpcp_create_port_internal(name, nlen, max_conn_info_len, max_msg_len,
                                     max_pool_usage, FALSE, port_handle);
}

WASM_EXPORT NTSTATUS NtCreateWaitablePort(HANDLE *port_handle,
                                          const char *name,
                                          ULONG max_conn_info_len,
                                          ULONG max_msg_len,
                                          ULONG max_pool_usage) {
    uint32_t nlen = lpc_cstr_len(name, LPC_MAX_PORT_NAME);
    return lpcp_create_port_internal(name, nlen, max_conn_info_len, max_msg_len,
                                     max_pool_usage, TRUE, port_handle);
}

WASM_EXPORT NTSTATUS LpcDisconnectPort(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    lpcp_destroy_port_queue_internal(pidx);
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/* Forward declaration for client port close datagram. */
static NTSTATUS lpc_send_datagram_internal(uint16_t pidx,
                                           const PORT_MESSAGE *hdr,
                                           const BYTE *payload,
                                           BYTE previous_mode,
                                           BYTE allow_nonzero_type);

WASM_EXPORT NTSTATUS NtClosePort(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    LPC_PORT_ENTRY *p;
    uint16_t conn_idx;
    ULONG ptype;

    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    p = &g_ports[pidx];
    ptype = p->flags & PORT_TYPE;

    /* LpcpClosePort semantics */
    if (ptype == SERVER_CONNECTION_PORT) {
        if (p->system_handle_count > 0u) {
            p->system_handle_count--;
        }
        lpcp_destroy_port_queue_internal(pidx);
    }

    /* LpcpDeletePort semantics */
    if (ptype == SERVER_COMMUNICATION_PORT) {
        p->client_thread_idx = LPC_INVALID_IDX;
    }

    if (ptype == CLIENT_COMMUNICATION_PORT && p->connected_port_idx != LPC_INVALID_IDX) {
        PORT_MESSAGE closed_msg;
        lpc_zero(&closed_msg, (uint32_t)sizeof(PORT_MESSAGE));
        closed_msg.u1.s1.DataLength = 0u;
        closed_msg.u1.s1.TotalLength = (USHORT)sizeof(PORT_MESSAGE);
        closed_msg.u2.s2.Type = LPC_PORT_CLOSED;
        lpc_send_datagram_internal(pidx, &closed_msg, NULL, LPC_KERNEL_MODE, TRUE);
    }

    lpcp_destroy_port_queue_internal(pidx);

    conn_idx = p->connection_port_idx;
    if (conn_idx != LPC_INVALID_IDX && conn_idx < LPC_MAX_PORTS && g_ports[conn_idx].in_use) {
        uint16_t cur = g_ports[conn_idx].datainfo_head;
        while (cur != LPC_INVALID_IDX) {
            LPC_MSG_ENTRY *m = &g_msgs[cur];
            uint16_t next = m->next_idx;
            if (m->request.ClientId.UniqueProcess == g_current_pid &&
                (m->sender_port_idx == pidx ||
                 m->sender_port_idx == p->connected_port_idx ||
                 m->sender_port_idx == conn_idx)) {
                lpcp_free_msg(cur);
                next = g_ports[conn_idx].datainfo_head;
            }
            cur = next;
        }
    }

    p->in_use = 0u;
    p->connected_port_idx = LPC_INVALID_IDX;
    p->connection_port_idx = LPC_INVALID_IDX;
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT void LpcExitThread(ULONG pid, ULONG tid) {
    uint16_t tidx = lpc_find_thread(pid, tid);
    LPC_THREAD_ENTRY *t;
    if (tidx == LPC_INVALID_IDX) {
        return;
    }
    t = &g_threads[tidx];
    lpc_reply_chain_remove(tidx);
    t->exit_thread_called = 1u;
    t->reply_message_id = 0u;
    t->waiting_port_idx = LPC_INVALID_IDX;
    if (t->reply_msg_idx != LPC_INVALID_IDX) {
        lpcp_free_msg(t->reply_msg_idx);
        t->reply_msg_idx = LPC_INVALID_IDX;
    }
    t->has_reply = 0u;
}

/* ---- Connection handshake state machine ---- */

WASM_EXPORT NTSTATUS NtConnectPort(HANDLE *client_port_handle,
                                   const char *port_name,
                                   uint32_t port_name_len,
                                   ULONG client_view_size,
                                   ULONG *out_max_message_length,
                                   const BYTE *conn_info,
                                   uint32_t conn_info_len) {
    uint16_t conn_idx;
    uint16_t client_idx;
    uint16_t tidx;
    uint16_t midx;
    LPC_PORT_ENTRY *conn_port;
    LPC_PORT_ENTRY *client_port;
    LPC_MSG_ENTRY *m;
    LPC_THREAD_ENTRY *t;
    PORT_MESSAGE hdr;
    LPC_CLIENT_ID cid;

    if (client_port_handle == NULL || port_name == NULL || port_name_len == 0u) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    *client_port_handle = 0u;

    conn_idx = lpcp_find_named_port(port_name, port_name_len);
    if (conn_idx == LPC_INVALID_IDX) {
        g_last_status = STATUS_OBJECT_NAME_NOT_FOUND;
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }
    conn_port = &g_ports[conn_idx];
    if (conn_port->flags & PORT_NAME_DELETED) {
        g_last_status = STATUS_OBJECT_NAME_NOT_FOUND;
        return STATUS_OBJECT_NAME_NOT_FOUND;
    }
    if (conn_info_len > conn_port->max_connection_info_length) {
        g_last_status = STATUS_PORT_MESSAGE_TOO_LONG;
        return STATUS_PORT_MESSAGE_TOO_LONG;
    }

    client_idx = lpcp_alloc_port_slot();
    if (client_idx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INSUFFICIENT_RESOURCES;
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    tidx = lpc_get_or_create_thread(g_current_pid, g_current_tid);
    if (tidx == LPC_INVALID_IDX) {
        g_ports[client_idx].in_use = 0u;
        g_last_status = STATUS_INSUFFICIENT_RESOURCES;
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    midx = lpcp_alloc_msg();
    if (midx == LPC_INVALID_IDX) {
        g_ports[client_idx].in_use = 0u;
        g_last_status = STATUS_NO_MEMORY;
        return STATUS_NO_MEMORY;
    }

    client_port = &g_ports[client_idx];
    client_port->flags = CLIENT_COMMUNICATION_PORT;
    client_port->connection_port_idx = conn_idx;
    client_port->connected_port_idx = LPC_INVALID_IDX;
    client_port->max_message_length = conn_port->max_message_length;
    client_port->max_connection_info_length = conn_port->max_connection_info_length;
    client_port->creator.UniqueProcess = g_current_pid;
    client_port->creator.UniqueThread = g_current_tid;
    client_port->client_section_base = client_view_size;
    client_port->system_handle_count = 1u;

    lpc_zero(&hdr, (uint32_t)sizeof(PORT_MESSAGE));
    hdr.u1.s1.DataLength = (USHORT)conn_info_len;
    hdr.u1.s1.TotalLength = (USHORT)(sizeof(PORT_MESSAGE) + conn_info_len);
    hdr.u2.s2.Type = LPC_CONNECTION_REQUEST;
    hdr.MessageId = lpcp_gen_message_id();
    hdr.CallbackOrViewSize = client_view_size;

    cid.UniqueProcess = g_current_pid;
    cid.UniqueThread = g_current_tid;

    m = &g_msgs[midx];
    lpcp_move_message(m, &hdr, conn_info, LPC_CONNECTION_REQUEST, &cid);
    m->sender_port_idx = client_idx;
    m->client_port_idx = client_idx;

    t = &g_threads[tidx];
    t->exit_thread_called = 0u;
    t->reply_message_id = hdr.MessageId;
    t->reply_msg_idx = midx;
    t->reply_status = STATUS_PENDING;
    t->has_reply = 0u;
    t->waiting_port_idx = conn_idx;
    t->reply_semaphore = 0;

    lpc_reply_chain_insert_tail(conn_idx, tidx);
    lpcp_queue_insert_tail(conn_idx, midx);

    *client_port_handle = lpc_idx_to_handle(client_idx);
    if (out_max_message_length != NULL) {
        *out_max_message_length = (ULONG)conn_port->max_message_length;
    }
    g_last_status = STATUS_PENDING;
    return STATUS_PENDING;
}

WASM_EXPORT NTSTATUS NtListenPort(HANDLE connection_port_handle,
                                  PORT_MESSAGE *out_conn_req,
                                  BYTE *out_data,
                                  uint32_t out_data_cap) {
    uint16_t pidx = lpc_handle_to_idx(connection_port_handle);
    LPC_PORT_ENTRY *p;
    uint16_t midx;
    LPC_MSG_ENTRY *m;

    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    p = &g_ports[pidx];
    if ((p->flags & PORT_TYPE) != SERVER_CONNECTION_PORT) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }

    midx = p->queue_head;
    while (midx != LPC_INVALID_IDX) {
        m = &g_msgs[midx];
        if ((m->request.u2.s2.Type & ~LPC_KERNELMODE_MESSAGE) == LPC_CONNECTION_REQUEST) {
            lpcp_queue_remove(pidx, midx);
            if (p->queue_semaphore > 0) {
                p->queue_semaphore--;
            }
            if (p->queue_count == 0u) {
                p->wait_event_signaled = 0u;
            }
            if (out_conn_req != NULL) {
                *out_conn_req = m->request;
            }
            if (out_data != NULL && m->request.u1.s1.DataLength > 0u) {
                uint32_t n = m->request.u1.s1.DataLength;
                if (n > out_data_cap) {
                    n = out_data_cap;
                }
                lpc_copy(out_data, m->data, n);
            }
            g_last_status = STATUS_SUCCESS;
            return STATUS_SUCCESS;
        }
        midx = m->next_idx;
    }

    g_last_status = STATUS_NOT_FOUND;
    return STATUS_NOT_FOUND;
}

WASM_EXPORT NTSTATUS NtAcceptConnectPort(HANDLE *server_port_handle,
                                         ULONG port_context,
                                         const PORT_MESSAGE *conn_req,
                                         BYTE accept_connection) {
    uint16_t tidx;
    uint16_t midx;
    uint16_t client_idx;
    uint16_t conn_idx;
    uint16_t server_idx;
    LPC_THREAD_ENTRY *t;
    LPC_MSG_ENTRY *m;
    LPC_PORT_ENTRY *conn_port;
    LPC_PORT_ENTRY *client_port;
    LPC_PORT_ENTRY *server_port;

    if (conn_req == NULL || conn_req->MessageId == 0u) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    if (server_port_handle != NULL) {
        *server_port_handle = 0u;
    }

    tidx = lpc_find_thread(conn_req->ClientId.UniqueProcess,
                           conn_req->ClientId.UniqueThread);
    if (tidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_CID;
        return STATUS_INVALID_CID;
    }
    t = &g_threads[tidx];

    if (t->reply_msg_idx == LPC_INVALID_IDX ||
        t->reply_message_id != conn_req->MessageId ||
        ((g_msgs[t->reply_msg_idx].request.u2.s2.Type & ~LPC_KERNELMODE_MESSAGE) != LPC_CONNECTION_REQUEST)) {
        g_last_status = STATUS_REPLY_MESSAGE_MISMATCH;
        return STATUS_REPLY_MESSAGE_MISMATCH;
    }

    midx = t->reply_msg_idx;
    m = &g_msgs[midx];
    client_idx = m->client_port_idx;
    if (client_idx == LPC_INVALID_IDX || client_idx >= LPC_MAX_PORTS || !g_ports[client_idx].in_use) {
        g_last_status = STATUS_PORT_DISCONNECTED;
        return STATUS_PORT_DISCONNECTED;
    }
    client_port = &g_ports[client_idx];
    conn_idx = client_port->connection_port_idx;
    if (conn_idx == LPC_INVALID_IDX || conn_idx >= LPC_MAX_PORTS || !g_ports[conn_idx].in_use) {
        g_last_status = STATUS_PORT_DISCONNECTED;
        return STATUS_PORT_DISCONNECTED;
    }
    conn_port = &g_ports[conn_idx];

    if (!accept_connection) {
        lpc_reply_chain_remove(tidx);
        t->reply_msg_idx = LPC_INVALID_IDX;
        t->reply_message_id = 0u;
        t->reply_status = STATUS_PORT_CONNECTION_REFUSED;
        t->has_reply = 0u;
        t->waiting_port_idx = LPC_INVALID_IDX;
        t->reply_semaphore = 1;
        lpcp_free_msg(midx);
        client_port->in_use = 0u;
        g_last_status = STATUS_SUCCESS;
        return STATUS_SUCCESS;
    }

    if (server_port_handle == NULL) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }

    server_idx = lpcp_alloc_port_slot();
    if (server_idx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INSUFFICIENT_RESOURCES;
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    server_port = &g_ports[server_idx];
    server_port->flags = SERVER_COMMUNICATION_PORT;
    server_port->connection_port_idx = conn_idx;
    server_port->connected_port_idx = client_idx;
    server_port->port_context = port_context;
    server_port->client_thread_idx = tidx;
    server_port->max_message_length = conn_port->max_message_length;
    server_port->max_connection_info_length = conn_port->max_connection_info_length;
    server_port->creator.UniqueProcess = g_current_pid;
    server_port->creator.UniqueThread = g_current_tid;
    server_port->system_handle_count = 1u;

    client_port->connected_port_idx = server_idx;

    *server_port_handle = lpc_idx_to_handle(server_idx);
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtCompleteConnectPort(HANDLE server_port_handle) {
    uint16_t pidx = lpc_handle_to_idx(server_port_handle);
    LPC_PORT_ENTRY *p;
    uint16_t tidx;
    LPC_THREAD_ENTRY *t;

    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    p = &g_ports[pidx];
    if ((p->flags & PORT_TYPE) != SERVER_COMMUNICATION_PORT) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    if (p->client_thread_idx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }

    tidx = p->client_thread_idx;
    t = &g_threads[tidx];
    if (t->reply_msg_idx == LPC_INVALID_IDX) {
        /* Client already woken. */
        p->client_thread_idx = LPC_INVALID_IDX;
        g_last_status = STATUS_SUCCESS;
        return STATUS_SUCCESS;
    }

    if (p->connection_port_idx != LPC_INVALID_IDX &&
        t->reply_chain_port_idx != p->connection_port_idx) {
        g_last_status = STATUS_SUCCESS;
        return STATUS_SUCCESS;
    }

    p->client_thread_idx = LPC_INVALID_IDX;
    lpc_reply_chain_remove(tidx);
    lpcp_free_msg(t->reply_msg_idx);
    t->reply_msg_idx = LPC_INVALID_IDX;
    t->reply_message_id = 0u;
    t->reply_status = STATUS_SUCCESS;
    t->has_reply = 0u;
    t->waiting_port_idx = LPC_INVALID_IDX;
    t->reply_semaphore = 1;

    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/* ---- Request / Datagram / Reply / Receive ---- */

static NTSTATUS lpc_send_datagram_internal(uint16_t pidx,
                                           const PORT_MESSAGE *hdr,
                                           const BYTE *payload,
                                           BYTE previous_mode,
                                           BYTE allow_nonzero_type) {
    LPC_PORT_ENTRY *p = &g_ports[pidx];
    uint16_t qidx = LPC_INVALID_IDX;
    uint16_t midx;
    ULONG ctx = 0u;
    ULONG msg_type;
    LPC_CLIENT_ID cid;
    NTSTATUS st;

    st = lpcp_validate_header_internal(hdr->u1.s1.DataLength,
                                       hdr->u1.s1.TotalLength,
                                       hdr->u2.s2.Type,
                                       hdr->u2.s2.DataInfoOffset,
                                       (ULONG)p->max_message_length,
                                       previous_mode,
                                       (BYTE)(allow_nonzero_type ? 0u : 1u),
                                       1u);
    if (st != STATUS_SUCCESS) {
        g_last_status = st;
        return st;
    }

    st = lpcp_resolve_queue_port(pidx, &qidx, &ctx);
    if (st != STATUS_SUCCESS) {
        g_last_status = st;
        return st;
    }

    midx = lpcp_alloc_msg();
    if (midx == LPC_INVALID_IDX) {
        g_last_status = STATUS_NO_MEMORY;
        return STATUS_NO_MEMORY;
    }

    msg_type = (allow_nonzero_type && (hdr->u2.s2.Type & ~LPC_KERNELMODE_MESSAGE) != 0u)
               ? (ULONG)hdr->u2.s2.Type
               : ((ULONG)(hdr->u2.s2.Type & (previous_mode == LPC_KERNEL_MODE ? 0xFFFFu : ~LPC_KERNELMODE_MESSAGE)) | LPC_DATAGRAM);

    cid.UniqueProcess = g_current_pid;
    cid.UniqueThread = g_current_tid;

    lpcp_move_message(&g_msgs[midx], hdr, payload, msg_type, &cid);
    g_msgs[midx].request.MessageId = lpcp_gen_message_id();
    g_msgs[midx].request.CallbackOrViewSize = 0u;
    g_msgs[midx].sender_port_idx = pidx;
    g_msgs[midx].port_context = ctx;

    lpcp_queue_insert_tail(qidx, midx);
    g_datagram_op_count++;
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtRequestPort(HANDLE port_handle,
                                   const PORT_MESSAGE *req_msg,
                                   const BYTE *payload,
                                   BYTE previous_mode) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    if (req_msg == NULL) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    return lpc_send_datagram_internal(pidx, req_msg, payload, previous_mode, FALSE);
}

WASM_EXPORT NTSTATUS NtRequestWaitReplyPort(HANDLE port_handle,
                                            const PORT_MESSAGE *req_msg,
                                            const BYTE *payload,
                                            BYTE previous_mode,
                                            ULONG *out_message_id) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    uint16_t qidx = LPC_INVALID_IDX;
    uint16_t tidx;
    uint16_t midx;
    LPC_PORT_ENTRY *p;
    LPC_THREAD_ENTRY *t;
    ULONG ctx = 0u;
    ULONG msg_type;
    LPC_CLIENT_ID cid;
    NTSTATUS st;

    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    if (req_msg == NULL) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    p = &g_ports[pidx];

    st = lpcp_validate_header_internal(req_msg->u1.s1.DataLength,
                                       req_msg->u1.s1.TotalLength,
                                       req_msg->u2.s2.Type,
                                       req_msg->u2.s2.DataInfoOffset,
                                       (ULONG)p->max_message_length,
                                       previous_mode,
                                       1u,
                                       0u);
    if (st != STATUS_SUCCESS) {
        g_last_status = st;
        return st;
    }

    st = lpcp_resolve_queue_port(pidx, &qidx, &ctx);
    if (st != STATUS_SUCCESS) {
        g_last_status = st;
        return st;
    }

    tidx = lpc_get_or_create_thread(g_current_pid, g_current_tid);
    if (tidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INSUFFICIENT_RESOURCES;
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    midx = lpcp_alloc_msg();
    if (midx == LPC_INVALID_IDX) {
        g_last_status = STATUS_NO_MEMORY;
        return STATUS_NO_MEMORY;
    }

    msg_type = (ULONG)(previous_mode == LPC_KERNEL_MODE
                       ? (req_msg->u2.s2.Type & LPC_KERNELMODE_MESSAGE)
                       : 0u) | LPC_REQUEST;
    cid.UniqueProcess = g_current_pid;
    cid.UniqueThread = g_current_tid;

    lpcp_move_message(&g_msgs[midx], req_msg, payload, msg_type, &cid);
    g_msgs[midx].request.MessageId = lpcp_gen_message_id();
    g_msgs[midx].request.CallbackOrViewSize = lpcp_gen_callback_id();
    g_msgs[midx].sender_port_idx = pidx;
    g_msgs[midx].port_context = ctx;

    t = &g_threads[tidx];
    t->exit_thread_called = 0u;
    t->reply_message_id = g_msgs[midx].request.MessageId;
    t->reply_msg_idx = midx;
    t->reply_status = STATUS_PENDING;
    t->has_reply = 0u;
    t->waiting_port_idx = qidx;
    t->reply_semaphore = 0;

    lpc_reply_chain_insert_tail(qidx, tidx);
    lpcp_queue_insert_tail(qidx, midx);

    if (out_message_id != NULL) {
        *out_message_id = g_msgs[midx].request.MessageId;
    }
    g_call_op_count++;
    g_last_status = STATUS_PENDING;
    return STATUS_PENDING;
}

WASM_EXPORT NTSTATUS NtReplyPort(HANDLE port_handle,
                                 const PORT_MESSAGE *reply_msg,
                                 const BYTE *payload) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    uint16_t tidx;
    uint16_t reply_midx;
    LPC_PORT_ENTRY *p;
    LPC_THREAD_ENTRY *wake_t;
    NTSTATUS st;

    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    if (reply_msg == NULL || reply_msg->MessageId == 0u) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    p = &g_ports[pidx];

    st = lpcp_validate_header_internal(reply_msg->u1.s1.DataLength,
                                       reply_msg->u1.s1.TotalLength,
                                       0u,
                                       reply_msg->u2.s2.DataInfoOffset,
                                       (ULONG)p->max_message_length,
                                       LPC_KERNEL_MODE,
                                       0u,
                                       0u);
    if (st != STATUS_SUCCESS) {
        g_last_status = st;
        return st;
    }

    tidx = lpc_find_thread(reply_msg->ClientId.UniqueProcess,
                           reply_msg->ClientId.UniqueThread);
    if (tidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_CID;
        return STATUS_INVALID_CID;
    }
    wake_t = &g_threads[tidx];

    if (wake_t->reply_message_id != reply_msg->MessageId ||
        (wake_t->reply_msg_idx != LPC_INVALID_IDX &&
         (g_msgs[wake_t->reply_msg_idx].request.u2.s2.Type & ~LPC_KERNELMODE_MESSAGE) != LPC_REQUEST) ||
        !lpcp_validate_client_port(tidx, pidx, LPCP_VALIDATE_REASON_REPLY)) {
        g_last_status = STATUS_REPLY_MESSAGE_MISMATCH;
        return STATUS_REPLY_MESSAGE_MISMATCH;
    }

    reply_midx = lpcp_alloc_msg();
    if (reply_midx == LPC_INVALID_IDX) {
        g_last_status = STATUS_NO_MEMORY;
        return STATUS_NO_MEMORY;
    }

    lpcp_move_message(&g_msgs[reply_midx], reply_msg, payload, LPC_REPLY, NULL);
    g_msgs[reply_midx].sender_port_idx = pidx;

    lpcp_free_datainfo_internal(pidx, reply_msg->MessageId, reply_msg->CallbackOrViewSize);

    /* Free original request if still unfreed. */
    if (wake_t->reply_msg_idx != LPC_INVALID_IDX) {
        lpcp_free_msg(wake_t->reply_msg_idx);
    }

    lpc_reply_chain_remove(tidx);
    wake_t->reply_msg_idx = reply_midx;
    wake_t->reply_message_id = 0u;
    wake_t->reply_status = STATUS_SUCCESS;
    wake_t->has_reply = 1u;
    wake_t->waiting_port_idx = LPC_INVALID_IDX;
    wake_t->reply_semaphore = 1;

    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS LpcConsumeReply(ULONG pid,
                                     ULONG tid,
                                     PORT_MESSAGE *out_reply,
                                     BYTE *out_data,
                                     uint32_t out_data_cap) {
    uint16_t tidx = lpc_find_thread(pid, tid);
    LPC_THREAD_ENTRY *t;
    LPC_MSG_ENTRY *m;

    if (tidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_CID;
        return STATUS_INVALID_CID;
    }
    t = &g_threads[tidx];
    if (t->reply_semaphore == 0) {
        g_last_status = STATUS_PENDING;
        return STATUS_PENDING;
    }
    if (!t->has_reply || t->reply_msg_idx == LPC_INVALID_IDX) {
        NTSTATUS st = t->reply_status;
        t->reply_status = STATUS_SUCCESS;
        g_last_status = st;
        return st;
    }

    m = &g_msgs[t->reply_msg_idx];
    if (out_reply != NULL) {
        *out_reply = m->request;
    }
    if (out_data != NULL && m->request.u1.s1.DataLength > 0u) {
        uint32_t n = m->request.u1.s1.DataLength;
        if (n > out_data_cap) {
            n = out_data_cap;
        }
        lpc_copy(out_data, m->data, n);
    }
    lpcp_free_msg(t->reply_msg_idx);
    t->reply_msg_idx = LPC_INVALID_IDX;
    t->has_reply = 0u;
    t->reply_semaphore = 0;
    t->reply_status = STATUS_SUCCESS;
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS LpcReceivePort(HANDLE port_handle,
                                    ULONG *out_port_context,
                                    PORT_MESSAGE *out_msg,
                                    BYTE *out_data,
                                    uint32_t out_data_cap) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    LPC_PORT_ENTRY *p;
    uint16_t midx;
    LPC_MSG_ENTRY *m;

    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    p = &g_ports[pidx];
    midx = p->queue_head;
    if (midx == LPC_INVALID_IDX) {
        g_last_status = STATUS_NOT_FOUND;
        return STATUS_NOT_FOUND;
    }

    m = &g_msgs[midx];
    lpcp_queue_remove(pidx, midx);
    if (p->queue_semaphore > 0) {
        p->queue_semaphore--;
    }
    if (p->queue_count == 0u) {
        p->wait_event_signaled = 0u;
    }

    if (out_port_context != NULL) {
        *out_port_context = m->port_context;
    }
    if (out_msg != NULL) {
        *out_msg = m->request;
    }
    if (out_data != NULL && m->request.u1.s1.DataLength > 0u) {
        uint32_t n = m->request.u1.s1.DataLength;
        if (n > out_data_cap) {
            n = out_data_cap;
        }
        lpc_copy(out_data, m->data, n);
    }

    /* If message carries DataInfoOffset, retain in connection port's DataInfo chain. */
    if (m->request.u2.s2.DataInfoOffset != 0u) {
        lpcp_save_datainfo_internal(pidx, midx);
    } else if ((m->request.u2.s2.Type & ~LPC_KERNELMODE_MESSAGE) != LPC_REQUEST &&
               (m->request.u2.s2.Type & ~LPC_KERNELMODE_MESSAGE) != LPC_CONNECTION_REQUEST) {
        lpcp_free_msg(midx);
    }
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS LpcPeekPort(HANDLE port_handle,
                                 PORT_MESSAGE *out_msg,
                                 BYTE *out_data,
                                 uint32_t out_data_cap) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    LPC_PORT_ENTRY *p;
    LPC_MSG_ENTRY *m;

    if (pidx == LPC_INVALID_IDX) {
        g_last_status = STATUS_INVALID_PORT_HANDLE;
        return STATUS_INVALID_PORT_HANDLE;
    }
    p = &g_ports[pidx];
    if (p->queue_head == LPC_INVALID_IDX) {
        g_last_status = STATUS_NOT_FOUND;
        return STATUS_NOT_FOUND;
    }
    m = &g_msgs[p->queue_head];
    if (out_msg != NULL) {
        *out_msg = m->request;
    }
    if (out_data != NULL && m->request.u1.s1.DataLength > 0u) {
        uint32_t n = m->request.u1.s1.DataLength;
        if (n > out_data_cap) {
            n = out_data_cap;
        }
        lpc_copy(out_data, m->data, n);
    }
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/* ---- DataInfo chain exports (base/ntos/lpc/lpcqueue.c) ---- */

WASM_EXPORT NTSTATUS LpcpSaveDataInfoMessage(HANDLE port_handle,
                                             const PORT_MESSAGE *msg,
                                             const BYTE *payload) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    uint16_t midx;
    if (pidx == LPC_INVALID_IDX || msg == NULL) {
        g_last_status = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    midx = lpcp_alloc_msg();
    if (midx == LPC_INVALID_IDX) {
        g_last_status = STATUS_NO_MEMORY;
        return STATUS_NO_MEMORY;
    }
    lpcp_move_message(&g_msgs[midx], msg, payload, msg->u2.s2.Type, &msg->ClientId);
    g_msgs[midx].sender_port_idx = pidx;
    lpcp_save_datainfo_internal(pidx, midx);
    g_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t LpcpFindDataInfoMessage(HANDLE port_handle,
                                             ULONG message_id,
                                             ULONG callback_id) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    uint16_t midx;
    if (pidx == LPC_INVALID_IDX) {
        return 0u;
    }
    midx = lpcp_find_datainfo_internal(pidx, message_id, callback_id);
    return (midx != LPC_INVALID_IDX) ? 1u : 0u;
}

WASM_EXPORT void LpcpFreeDataInfoMessage(HANDLE port_handle,
                                         ULONG message_id,
                                         ULONG callback_id) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    if (pidx == LPC_INVALID_IDX) {
        return;
    }
    lpcp_free_datainfo_internal(pidx, message_id, callback_id);
}

/* ---- Introspection helpers ---- */

WASM_EXPORT uint32_t LpcGetPortCount(void) {
    uint32_t i, count = 0u;
    for (i = 0u; i < LPC_MAX_PORTS; i++) {
        if (g_ports[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t LpcGetActiveMessageCount(void) { return g_total_messages; }
WASM_EXPORT uint32_t LpcGetCallOpCount(void) { return g_call_op_count; }
WASM_EXPORT uint32_t LpcGetCallbackOpCount(void) { return g_callback_op_count; }
WASM_EXPORT uint32_t LpcGetDatagramOpCount(void) { return g_datagram_op_count; }

WASM_EXPORT uint32_t LpcGetPortFlags(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    return (pidx == LPC_INVALID_IDX) ? 0u : g_ports[pidx].flags;
}

WASM_EXPORT uint32_t LpcGetQueueLength(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    return (pidx == LPC_INVALID_IDX) ? 0u : (uint32_t)g_ports[pidx].queue_count;
}

WASM_EXPORT int32_t LpcGetQueueSemaphore(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    return (pidx == LPC_INVALID_IDX) ? 0 : g_ports[pidx].queue_semaphore;
}

WASM_EXPORT uint32_t LpcGetWaitEventSignaled(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    return (pidx == LPC_INVALID_IDX) ? 0u : (uint32_t)g_ports[pidx].wait_event_signaled;
}

WASM_EXPORT HANDLE LpcGetConnectedPort(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    if (pidx == LPC_INVALID_IDX || g_ports[pidx].connected_port_idx == LPC_INVALID_IDX) {
        return 0u;
    }
    return lpc_idx_to_handle(g_ports[pidx].connected_port_idx);
}

WASM_EXPORT HANDLE LpcGetConnectionPort(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    if (pidx == LPC_INVALID_IDX || g_ports[pidx].connection_port_idx == LPC_INVALID_IDX) {
        return 0u;
    }
    return lpc_idx_to_handle(g_ports[pidx].connection_port_idx);
}

WASM_EXPORT uint32_t LpcGetPortContext(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    return (pidx == LPC_INVALID_IDX) ? 0u : g_ports[pidx].port_context;
}

WASM_EXPORT uint32_t LpcGetPortMaxMessageLength(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    return (pidx == LPC_INVALID_IDX) ? 0u : (uint32_t)g_ports[pidx].max_message_length;
}

WASM_EXPORT uint32_t LpcGetPortMaxConnectionInfoLength(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    return (pidx == LPC_INVALID_IDX) ? 0u : (uint32_t)g_ports[pidx].max_connection_info_length;
}

WASM_EXPORT uint32_t LpcGetDataInfoCount(HANDLE port_handle) {
    uint16_t pidx = lpc_handle_to_idx(port_handle);
    uint16_t conn_idx;
    if (pidx == LPC_INVALID_IDX) {
        return 0u;
    }
    conn_idx = lpcp_get_conn_port_idx(pidx);
    if (conn_idx == LPC_INVALID_IDX || conn_idx >= LPC_MAX_PORTS) {
        return 0u;
    }
    return (uint32_t)g_ports[conn_idx].datainfo_count;
}

WASM_EXPORT uint32_t LpcGetThreadReplyMessageId(ULONG pid, ULONG tid) {
    uint16_t tidx = lpc_find_thread(pid, tid);
    return (tidx == LPC_INVALID_IDX) ? 0u : g_threads[tidx].reply_message_id;
}

WASM_EXPORT NTSTATUS LpcGetThreadReplyStatus(ULONG pid, ULONG tid) {
    uint16_t tidx = lpc_find_thread(pid, tid);
    return (tidx == LPC_INVALID_IDX) ? STATUS_INVALID_CID : g_threads[tidx].reply_status;
}

WASM_EXPORT uint32_t LpcGetThreadExitCalled(ULONG pid, ULONG tid) {
    uint16_t tidx = lpc_find_thread(pid, tid);
    return (tidx == LPC_INVALID_IDX) ? 0u : (uint32_t)g_threads[tidx].exit_thread_called;
}
