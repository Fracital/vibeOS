/*
 * Modern Windows coremessaging.dll (DispatcherQueue controller/queue priority
 * FIFO, timer/work-item scheduling, shutdown state machine) ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       dispatcherqueue.h (DISPATCHERQUEUE_THREAD_APARTMENTTYPE,
 *                          DISPATCHERQUEUE_THREAD_TYPE,
 *                          DispatcherQueueOptions,
 *                          CreateDispatcherQueueController)
 *       windows.system.h  (DispatcherQueuePriority: Low=-10, Normal=0, High=10,
 *                          DispatcherQueue, DispatcherQueueTimer,
 *                          DispatcherQueueShutdownStartingEventArgs,
 *                          TryEnqueue, CreateTimer, ShutdownQueueAsync,
 *                          HasThreadAccess, GetForCurrentThread)
 *       winerror.h        (S_OK, S_FALSE, E_FAIL, E_INVALIDARG, E_OUTOFMEMORY,
 *                          E_POINTER, E_HANDLE, E_ABORT, E_ILLEGAL_STATE_CHANGE,
 *                          E_ILLEGAL_METHOD_CALL, RPC_E_WRONG_THREAD,
 *                          RO_E_CLOSED, HRESULT_FROM_WIN32(ERROR_NOT_FOUND))
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / WinRT types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t UINT32;
typedef int32_t  INT32;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int32_t  HRESULT;
typedef uint64_t ULONGLONG;

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                    ((HRESULT)0x00000000)
#define S_FALSE                 ((HRESULT)0x00000001)
#define E_NOTIMPL               ((HRESULT)0x80004001)
#define E_POINTER               ((HRESULT)0x80004003)
#define E_ABORT                 ((HRESULT)0x80004004)
#define E_FAIL                  ((HRESULT)0x80004005)
#define E_UNEXPECTED            ((HRESULT)0x8000FFFF)
#define E_BOUNDS                ((HRESULT)0x8000000B)
#define E_ILLEGAL_STATE_CHANGE  ((HRESULT)0x8000000D)
#define E_ILLEGAL_METHOD_CALL   ((HRESULT)0x8000000E)
#define RO_E_CLOSED             ((HRESULT)0x80000013)
#define RPC_E_WRONG_THREAD      ((HRESULT)0x8001010E)
#define E_ACCESSDENIED          ((HRESULT)0x80070005)
#define E_HANDLE                ((HRESULT)0x80070006)
#define E_OUTOFMEMORY           ((HRESULT)0x8007000E)
#define E_INVALIDARG            ((HRESULT)0x80070057)
#define ERROR_NOT_FOUND_HR      ((HRESULT)0x80070490)

/* ---- DispatcherQueue SDK enums and structures (dispatcherqueue.h) ---- */

#define DQTAT_COM_NONE          0
#define DQTAT_COM_ASTA          1
#define DQTAT_COM_STA           2

#define DQTYPE_THREAD_DEDICATED 1
#define DQTYPE_THREAD_CURRENT   2

#define DQ_PRIORITY_LOW         (-10)
#define DQ_PRIORITY_NORMAL      (0)
#define DQ_PRIORITY_HIGH        (10)

#define DQ_PRIO_BUCKET_HIGH     0
#define DQ_PRIO_BUCKET_NORMAL   1
#define DQ_PRIO_BUCKET_LOW      2
#define DQ_PRIO_BUCKET_COUNT    3

#define DQ_STATE_RUNNING            0
#define DQ_STATE_SHUTDOWN_STARTING  1
#define DQ_STATE_SHUTDOWN_DRAINING  2
#define DQ_STATE_SHUTDOWN_COMPLETED 3
#define DQ_STATE_CLOSED             4

#define DQ_SHUTDOWN_PHASE_STARTING  0
#define DQ_SHUTDOWN_PHASE_COMPLETED 1

#define DQ_ITEM_KIND_WORK       1
#define DQ_ITEM_KIND_TIMER      2

#define DQ_EVENT_QUEUE_CREATED      1
#define DQ_EVENT_ITEM_ENQUEUED      2
#define DQ_EVENT_ITEM_PROCESSED     3
#define DQ_EVENT_ITEM_CANCELLED     4
#define DQ_EVENT_TIMER_CREATED      5
#define DQ_EVENT_TIMER_STARTED      6
#define DQ_EVENT_TIMER_STOPPED      7
#define DQ_EVENT_TIMER_FIRED        8
#define DQ_EVENT_SHUTDOWN_STARTING  9
#define DQ_EVENT_SHUTDOWN_DRAINING  10
#define DQ_EVENT_SHUTDOWN_COMPLETED 11
#define DQ_EVENT_QUEUE_CLOSED       12

#define DQ_INVALID_HANDLE       0u
#define DQ_MAX_CONTROLLERS      16u
#define DQ_MAX_QUEUES           16u
#define DQ_MAX_WORK_ITEMS       256u
#define DQ_MAX_TIMERS           128u
#define DQ_MAX_SHUTDOWN_HND     16u
#define DQ_MAX_THREADS          32u
#define DQ_MAX_EVENTS           64u
#define DQ_SCRATCH_SIZE         4096u

#define DQ_HANDLE_TAG_CTRL      0x1000u
#define DQ_HANDLE_TAG_QUEUE     0x2000u
#define DQ_HANDLE_TAG_TIMER     0x3000u
#define DQ_HANDLE_TAG_ITEM      0x4000u
#define DQ_HANDLE_TAG_MASK      0xF000u
#define DQ_HANDLE_IDX_MASK      0x0FFFu

typedef struct {
    DWORD dwSize;
    INT32 threadType;
    INT32 apartmentType;
} DispatcherQueueOptions;

typedef struct {
    UINT32 itemId;
    UINT32 queue;
    INT32  priority;
    UINT32 kind;
    UINT32 callbackToken;
    UINT32 context;
    UINT32 timerHandle;
    uint64_t enqueueTick;
    uint64_t sequence;
} DQ_WORK_ITEM_INFO;

typedef struct {
    UINT32 state;
    UINT32 threadId;
    UINT32 refCount;
    UINT32 pendingHigh;
    UINT32 pendingNormal;
    UINT32 pendingLow;
    UINT32 activeTimers;
    UINT32 totalEnqueued;
    UINT32 totalProcessed;
    UINT32 totalCancelled;
    UINT32 totalTimersFired;
    UINT32 shutdownStartingCount;
    UINT32 shutdownCompletedCount;
} DQ_QUEUE_STATS;

typedef struct {
    UINT32 eventType;
    UINT32 queue;
    UINT32 arg1;
    UINT32 arg2;
    uint64_t tick;
} DQ_EVENT;

typedef void (*DQ_CALLBACK_FN)(UINT32 queue, UINT32 callbackToken, UINT32 context, UINT32 kind);

/* ---- Internal static pool records ---- */

typedef struct {
    BYTE   inUse;
    BYTE   kind;
    BYTE   bucket;
    BYTE   reserved;
    UINT32 itemId;
    UINT32 queueIdx;
    INT32  priority;
    UINT32 callbackToken;
    UINT32 context;
    UINT32 timerHandle;
    uint64_t enqueueTick;
    uint64_t sequence;
    INT32  next;
    INT32  prev;
} WorkItemSlot;

typedef struct {
    BYTE   inUse;
    BYTE   isRepeating;
    BYTE   isRunning;
    BYTE   reserved;
    UINT32 handle;
    UINT32 queueIdx;
    INT32  priority;
    UINT32 callbackToken;
    UINT32 context;
    uint64_t intervalTicks;
    uint64_t dueTick;
    uint64_t sequence;
    UINT32 fireCount;
    INT32  nextSorted;
} TimerSlot;

typedef struct {
    BYTE   inUse;
    BYTE   phase;
    BYTE   fired;
    BYTE   reserved;
    UINT32 cookie;
    UINT32 handlerToken;
    UINT32 context;
} ShutdownHandlerSlot;

typedef struct {
    BYTE   inUse;
    BYTE   drainOnShutdown;
    BYTE   reserved[2];
    UINT32 handle;
    UINT32 controllerIdx;
    UINT32 threadId;
    UINT32 refCount;
    UINT32 state;
    INT32  threadType;
    INT32  apartmentType;
    INT32  head[DQ_PRIO_BUCKET_COUNT];
    INT32  tail[DQ_PRIO_BUCKET_COUNT];
    UINT32 count[DQ_PRIO_BUCKET_COUNT];
    INT32  timerHead;
    UINT32 timerCount;
    UINT32 totalEnqueued;
    UINT32 totalProcessed;
    UINT32 totalCancelled;
    UINT32 totalTimersFired;
    ShutdownHandlerSlot shutdownHandlers[DQ_MAX_SHUTDOWN_HND];
    UINT32 nextCookie;
    UINT32 notifyQueueStart[DQ_MAX_SHUTDOWN_HND];
    UINT32 notifyCtxStart[DQ_MAX_SHUTDOWN_HND];
    UINT32 notifyStartHead;
    UINT32 notifyStartTail;
    UINT32 notifyStartCount;
    UINT32 notifyQueueDone[DQ_MAX_SHUTDOWN_HND];
    UINT32 notifyCtxDone[DQ_MAX_SHUTDOWN_HND];
    UINT32 notifyDoneHead;
    UINT32 notifyDoneTail;
    UINT32 notifyDoneCount;
} QueueSlot;

typedef struct {
    BYTE   inUse;
    BYTE   shutdownRequested;
    BYTE   reserved[2];
    UINT32 handle;
    UINT32 queueIdx;
    UINT32 refCount;
    DispatcherQueueOptions options;
} ControllerSlot;

typedef struct {
    BYTE   inUse;
    UINT32 threadId;
    UINT32 queueIdx;
} ThreadBinding;

/* ---- Static global state ---- */

static ControllerSlot g_controllers[DQ_MAX_CONTROLLERS];
static QueueSlot      g_queues[DQ_MAX_QUEUES];
static WorkItemSlot   g_items[DQ_MAX_WORK_ITEMS];
static TimerSlot      g_timers[DQ_MAX_TIMERS];
static ThreadBinding  g_threads[DQ_MAX_THREADS];
static DQ_EVENT       g_events[DQ_MAX_EVENTS];
static BYTE           g_scratch[DQ_SCRATCH_SIZE];

static UINT32         g_eventHead = 0;
static UINT32         g_eventTail = 0;
static UINT32         g_eventCount = 0;

static uint64_t       g_clockTick = 0;
static uint64_t       g_nextSeq = 1;
static UINT32         g_currentThreadId = 1;
static UINT32         g_nextDedicatedThreadId = 1000;
static UINT32         g_nextGeneration = 1;
static HRESULT        g_lastError = S_OK;
static DQ_CALLBACK_FN g_callbackFn = NULL;

/* ---- Minimal freestanding helpers ---- */

static void dq_zero(void *dst, size_t len) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < len; ++i) {
        p[i] = 0;
    }
}

static HRESULT dq_fail(HRESULT hr) {
    g_lastError = hr;
    return hr;
}

static void dq_push_event(UINT32 eventType, UINT32 queue, UINT32 arg1, UINT32 arg2) {
    DQ_EVENT *ev;
    if (g_eventCount == DQ_MAX_EVENTS) {
        g_eventHead = (g_eventHead + 1u) % DQ_MAX_EVENTS;
        g_eventCount--;
    }
    ev = &g_events[g_eventTail];
    ev->eventType = eventType;
    ev->queue = queue;
    ev->arg1 = arg1;
    ev->arg2 = arg2;
    ev->tick = g_clockTick;
    g_eventTail = (g_eventTail + 1u) % DQ_MAX_EVENTS;
    g_eventCount++;
}

static UINT32 dq_make_handle(UINT32 tag, UINT32 idx) {
    UINT32 gen = (g_nextGeneration++ & 0xFFFFu);
    if (gen == 0u) {
        gen = 1u;
    }
    return (gen << 16) | tag | (idx & DQ_HANDLE_IDX_MASK);
}

static ControllerSlot *dq_resolve_controller(UINT32 handle) {
    UINT32 idx;
    if ((handle & DQ_HANDLE_TAG_MASK) != DQ_HANDLE_TAG_CTRL) {
        return NULL;
    }
    idx = handle & DQ_HANDLE_IDX_MASK;
    if (idx >= DQ_MAX_CONTROLLERS) {
        return NULL;
    }
    if (!g_controllers[idx].inUse || g_controllers[idx].handle != handle) {
        return NULL;
    }
    return &g_controllers[idx];
}

static QueueSlot *dq_resolve_queue(UINT32 handle) {
    UINT32 idx;
    if ((handle & DQ_HANDLE_TAG_MASK) != DQ_HANDLE_TAG_QUEUE) {
        return NULL;
    }
    idx = handle & DQ_HANDLE_IDX_MASK;
    if (idx >= DQ_MAX_QUEUES) {
        return NULL;
    }
    if (!g_queues[idx].inUse || g_queues[idx].handle != handle) {
        return NULL;
    }
    return &g_queues[idx];
}

static TimerSlot *dq_resolve_timer(UINT32 handle) {
    UINT32 idx;
    if ((handle & DQ_HANDLE_TAG_MASK) != DQ_HANDLE_TAG_TIMER) {
        return NULL;
    }
    idx = handle & DQ_HANDLE_IDX_MASK;
    if (idx >= DQ_MAX_TIMERS) {
        return NULL;
    }
    if (!g_timers[idx].inUse || g_timers[idx].handle != handle) {
        return NULL;
    }
    return &g_timers[idx];
}

static BYTE dq_priority_bucket(INT32 priority, INT32 *normPriority) {
    if (priority > DQ_PRIORITY_NORMAL) {
        if (normPriority) *normPriority = DQ_PRIORITY_HIGH;
        return DQ_PRIO_BUCKET_HIGH;
    }
    if (priority < DQ_PRIORITY_NORMAL) {
        if (normPriority) *normPriority = DQ_PRIORITY_LOW;
        return DQ_PRIO_BUCKET_LOW;
    }
    if (normPriority) *normPriority = DQ_PRIORITY_NORMAL;
    return DQ_PRIO_BUCKET_NORMAL;
}

static INT32 dq_find_thread_binding(UINT32 threadId) {
    UINT32 i;
    for (i = 0; i < DQ_MAX_THREADS; ++i) {
        if (g_threads[i].inUse && g_threads[i].threadId == threadId) {
            return (INT32)i;
        }
    }
    return -1;
}

static HRESULT dq_bind_thread_internal(UINT32 threadId, UINT32 queueIdx) {
    INT32 existing;
    UINT32 i;
    if (threadId == 0u) {
        return E_INVALIDARG;
    }
    existing = dq_find_thread_binding(threadId);
    if (existing >= 0) {
        if (g_threads[existing].queueIdx == queueIdx) {
            return S_OK;
        }
        return E_ILLEGAL_STATE_CHANGE;
    }
    for (i = 0; i < DQ_MAX_THREADS; ++i) {
        if (!g_threads[i].inUse) {
            g_threads[i].inUse = 1;
            g_threads[i].threadId = threadId;
            g_threads[i].queueIdx = queueIdx;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

static void dq_unbind_queue_threads(UINT32 queueIdx) {
    UINT32 i;
    for (i = 0; i < DQ_MAX_THREADS; ++i) {
        if (g_threads[i].inUse && g_threads[i].queueIdx == queueIdx) {
            g_threads[i].inUse = 0;
            g_threads[i].threadId = 0;
            g_threads[i].queueIdx = 0;
        }
    }
}

static void dq_notify_shutdown_phase(QueueSlot *q, BYTE phase) {
    UINT32 i;
    for (i = 0; i < DQ_MAX_SHUTDOWN_HND; ++i) {
        ShutdownHandlerSlot *h = &q->shutdownHandlers[i];
        if (!h->inUse || h->phase != phase || h->fired) {
            continue;
        }
        h->fired = 1;
        if (phase == DQ_SHUTDOWN_PHASE_STARTING) {
            if (q->notifyStartCount < DQ_MAX_SHUTDOWN_HND) {
                q->notifyQueueStart[q->notifyStartTail] = h->handlerToken;
                q->notifyCtxStart[q->notifyStartTail] = h->context;
                q->notifyStartTail = (q->notifyStartTail + 1u) % DQ_MAX_SHUTDOWN_HND;
                q->notifyStartCount++;
            }
        } else {
            if (q->notifyDoneCount < DQ_MAX_SHUTDOWN_HND) {
                q->notifyQueueDone[q->notifyDoneTail] = h->handlerToken;
                q->notifyCtxDone[q->notifyDoneTail] = h->context;
                q->notifyDoneTail = (q->notifyDoneTail + 1u) % DQ_MAX_SHUTDOWN_HND;
                q->notifyDoneCount++;
            }
        }
    }
}

static void dq_timer_unlink_sorted(QueueSlot *q, INT32 timerIdx) {
    INT32 cur = q->timerHead;
    INT32 prev = -1;
    while (cur >= 0) {
        if (cur == timerIdx) {
            if (prev < 0) {
                q->timerHead = g_timers[cur].nextSorted;
            } else {
                g_timers[prev].nextSorted = g_timers[cur].nextSorted;
            }
            g_timers[cur].nextSorted = -1;
            if (q->timerCount > 0u) {
                q->timerCount--;
            }
            return;
        }
        prev = cur;
        cur = g_timers[cur].nextSorted;
    }
}

static void dq_timer_insert_sorted(QueueSlot *q, INT32 timerIdx) {
    TimerSlot *t = &g_timers[timerIdx];
    INT32 cur = q->timerHead;
    INT32 prev = -1;
    t->nextSorted = -1;
    while (cur >= 0) {
        TimerSlot *c = &g_timers[cur];
        if (t->dueTick < c->dueTick ||
            (t->dueTick == c->dueTick && t->sequence < c->sequence)) {
            break;
        }
        prev = cur;
        cur = c->nextSorted;
    }
    if (prev < 0) {
        t->nextSorted = q->timerHead;
        q->timerHead = timerIdx;
    } else {
        t->nextSorted = g_timers[prev].nextSorted;
        g_timers[prev].nextSorted = timerIdx;
    }
    q->timerCount++;
}

static void dq_stop_all_queue_timers(QueueSlot *q) {
    INT32 cur = q->timerHead;
    while (cur >= 0) {
        INT32 next = g_timers[cur].nextSorted;
        g_timers[cur].isRunning = 0;
        g_timers[cur].nextSorted = -1;
        cur = next;
    }
    q->timerHead = -1;
    q->timerCount = 0;
}

static void dq_free_queue_items(QueueSlot *q) {
    UINT32 b;
    for (b = 0; b < DQ_PRIO_BUCKET_COUNT; ++b) {
        INT32 cur = q->head[b];
        while (cur >= 0) {
            INT32 next = g_items[cur].next;
            dq_zero(&g_items[cur], sizeof(g_items[cur]));
            g_items[cur].next = -1;
            g_items[cur].prev = -1;
            cur = next;
        }
        q->head[b] = -1;
        q->tail[b] = -1;
        q->count[b] = 0;
    }
}

static void dq_free_queue_timers(UINT32 queueIdx) {
    UINT32 i;
    for (i = 0; i < DQ_MAX_TIMERS; ++i) {
        if (g_timers[i].inUse && g_timers[i].queueIdx == queueIdx) {
            dq_zero(&g_timers[i], sizeof(g_timers[i]));
            g_timers[i].nextSorted = -1;
        }
    }
}

static void dq_close_queue_internal(QueueSlot *q, UINT32 queueIdx) {
    dq_stop_all_queue_timers(q);
    dq_free_queue_timers(queueIdx);
    dq_free_queue_items(q);
    dq_unbind_queue_threads(queueIdx);
    q->state = DQ_STATE_CLOSED;
    dq_push_event(DQ_EVENT_QUEUE_CLOSED, q->handle, 0, 0);
    q->inUse = 0;
    q->handle = DQ_INVALID_HANDLE;
}

static UINT32 dq_queue_pending_total(const QueueSlot *q) {
    return q->count[0] + q->count[1] + q->count[2];
}

static HRESULT dq_enqueue_internal(
    QueueSlot *q,
    INT32 priority,
    UINT32 kind,
    UINT32 callbackToken,
    UINT32 context,
    UINT32 timerHandle,
    BYTE allowDuringDraining,
    UINT32 *outItemId
) {
    UINT32 i;
    INT32 slot = -1;
    INT32 normPrio = DQ_PRIORITY_NORMAL;
    BYTE bucket;
    WorkItemSlot *it;

    if (!q || !q->inUse) {
        return E_HANDLE;
    }
    if (q->state == DQ_STATE_SHUTDOWN_COMPLETED || q->state == DQ_STATE_CLOSED) {
        return RO_E_CLOSED;
    }
    if (q->state != DQ_STATE_RUNNING && !allowDuringDraining) {
        return E_ABORT;
    }

    for (i = 0; i < DQ_MAX_WORK_ITEMS; ++i) {
        if (!g_items[i].inUse) {
            slot = (INT32)i;
            break;
        }
    }
    if (slot < 0) {
        return E_OUTOFMEMORY;
    }

    bucket = dq_priority_bucket(priority, &normPrio);
    it = &g_items[slot];
    it->inUse = 1;
    it->kind = (BYTE)kind;
    it->bucket = bucket;
    it->reserved = 0;
    it->itemId = dq_make_handle(DQ_HANDLE_TAG_ITEM, (UINT32)slot);
    it->queueIdx = q->handle & DQ_HANDLE_IDX_MASK;
    it->priority = normPrio;
    it->callbackToken = callbackToken;
    it->context = context;
    it->timerHandle = timerHandle;
    it->enqueueTick = g_clockTick;
    it->sequence = g_nextSeq++;
    it->next = -1;
    it->prev = q->tail[bucket];

    if (q->tail[bucket] >= 0) {
        g_items[q->tail[bucket]].next = slot;
    } else {
        q->head[bucket] = slot;
    }
    q->tail[bucket] = slot;
    q->count[bucket]++;
    q->totalEnqueued++;

    dq_push_event(DQ_EVENT_ITEM_ENQUEUED, q->handle, it->itemId, (UINT32)normPrio);
    if (outItemId) {
        *outItemId = it->itemId;
    }
    return S_OK;
}

static void dq_complete_shutdown_if_empty(QueueSlot *q) {
    if (q->state == DQ_STATE_SHUTDOWN_DRAINING && dq_queue_pending_total(q) == 0u) {
        q->state = DQ_STATE_SHUTDOWN_COMPLETED;
        dq_notify_shutdown_phase(q, DQ_SHUTDOWN_PHASE_COMPLETED);
        dq_push_event(DQ_EVENT_SHUTDOWN_COMPLETED, q->handle, 0, 0);
    }
}

static INT32 dq_peek_next_slot(const QueueSlot *q) {
    UINT32 b;
    for (b = 0; b < DQ_PRIO_BUCKET_COUNT; ++b) {
        if (q->head[b] >= 0) {
            return q->head[b];
        }
    }
    return -1;
}

/* ---- Module & pool lifecycle exports ---- */

WASM_EXPORT void CoreMessaging_Reset(void) {
    UINT32 i;
    dq_zero(g_controllers, sizeof(g_controllers));
    dq_zero(g_queues, sizeof(g_queues));
    dq_zero(g_items, sizeof(g_items));
    dq_zero(g_timers, sizeof(g_timers));
    dq_zero(g_threads, sizeof(g_threads));
    dq_zero(g_events, sizeof(g_events));
    dq_zero(g_scratch, sizeof(g_scratch));

    for (i = 0; i < DQ_MAX_QUEUES; ++i) {
        g_queues[i].head[0] = -1;
        g_queues[i].head[1] = -1;
        g_queues[i].head[2] = -1;
        g_queues[i].tail[0] = -1;
        g_queues[i].tail[1] = -1;
        g_queues[i].tail[2] = -1;
        g_queues[i].timerHead = -1;
    }
    for (i = 0; i < DQ_MAX_WORK_ITEMS; ++i) {
        g_items[i].next = -1;
        g_items[i].prev = -1;
    }
    for (i = 0; i < DQ_MAX_TIMERS; ++i) {
        g_timers[i].nextSorted = -1;
    }

    g_eventHead = 0;
    g_eventTail = 0;
    g_eventCount = 0;
    g_clockTick = 0;
    g_nextSeq = 1;
    g_currentThreadId = 1;
    g_nextDedicatedThreadId = 1000;
    g_nextGeneration = 1;
    g_lastError = S_OK;
    g_callbackFn = NULL;
}

WASM_EXPORT HRESULT CoreMessaging_GetLastError(void) {
    return g_lastError;
}

WASM_EXPORT HRESULT CoreMessaging_GetStats(
    DWORD *outQueues,
    DWORD *outItems,
    DWORD *outTimers,
    DWORD *outProcessed
) {
    UINT32 i;
    DWORD qCount = 0;
    DWORD iCount = 0;
    DWORD tCount = 0;
    DWORD pCount = 0;
    for (i = 0; i < DQ_MAX_QUEUES; ++i) {
        if (g_queues[i].inUse) {
            qCount++;
            pCount += g_queues[i].totalProcessed;
        }
    }
    for (i = 0; i < DQ_MAX_WORK_ITEMS; ++i) {
        if (g_items[i].inUse) {
            iCount++;
        }
    }
    for (i = 0; i < DQ_MAX_TIMERS; ++i) {
        if (g_timers[i].inUse) {
            tCount++;
        }
    }
    if (outQueues) *outQueues = qCount;
    if (outItems) *outItems = iCount;
    if (outTimers) *outTimers = tCount;
    if (outProcessed) *outProcessed = pCount;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT uint64_t CoreMessaging_GetClockTick(void) {
    return g_clockTick;
}

WASM_EXPORT void CoreMessaging_SetClockTick(uint64_t tick) {
    g_clockTick = tick;
}

/* ---- Thread identity exports ---- */

WASM_EXPORT void CoreMessaging_SetCurrentThread(UINT32 threadId) {
    if (threadId != 0u) {
        g_currentThreadId = threadId;
    }
}

WASM_EXPORT UINT32 CoreMessaging_GetCurrentThread(void) {
    return g_currentThreadId;
}

/* ---- Controller & Queue creation / lifetime exports ---- */

WASM_EXPORT HRESULT CreateDispatcherQueueController(
    DWORD dwSize,
    INT32 threadType,
    INT32 apartmentType,
    UINT32 *outController
) {
    INT32 ctrlIdx = -1;
    INT32 queueIdx = -1;
    UINT32 i;
    UINT32 threadId;
    HRESULT hr;
    ControllerSlot *c;
    QueueSlot *q;

    if (!outController) {
        return dq_fail(E_POINTER);
    }
    *outController = DQ_INVALID_HANDLE;

    if (dwSize != sizeof(DispatcherQueueOptions)) {
        return dq_fail(E_INVALIDARG);
    }
    if (threadType != DQTYPE_THREAD_DEDICATED && threadType != DQTYPE_THREAD_CURRENT) {
        return dq_fail(E_INVALIDARG);
    }
    if (apartmentType != DQTAT_COM_NONE &&
        apartmentType != DQTAT_COM_ASTA &&
        apartmentType != DQTAT_COM_STA) {
        return dq_fail(E_INVALIDARG);
    }

    if (threadType == DQTYPE_THREAD_CURRENT) {
        threadId = g_currentThreadId;
        if (dq_find_thread_binding(threadId) >= 0) {
            return dq_fail(E_ILLEGAL_STATE_CHANGE);
        }
    } else {
        threadId = g_nextDedicatedThreadId++;
    }

    for (i = 0; i < DQ_MAX_CONTROLLERS; ++i) {
        if (!g_controllers[i].inUse) {
            ctrlIdx = (INT32)i;
            break;
        }
    }
    if (ctrlIdx < 0) {
        return dq_fail(E_OUTOFMEMORY);
    }

    for (i = 0; i < DQ_MAX_QUEUES; ++i) {
        if (!g_queues[i].inUse) {
            queueIdx = (INT32)i;
            break;
        }
    }
    if (queueIdx < 0) {
        return dq_fail(E_OUTOFMEMORY);
    }

    hr = dq_bind_thread_internal(threadId, (UINT32)queueIdx);
    if (hr != S_OK) {
        return dq_fail(hr);
    }

    q = &g_queues[queueIdx];
    dq_zero(q, sizeof(*q));
    q->inUse = 1;
    q->handle = dq_make_handle(DQ_HANDLE_TAG_QUEUE, (UINT32)queueIdx);
    q->controllerIdx = (UINT32)ctrlIdx;
    q->threadId = threadId;
    q->refCount = 1;
    q->state = DQ_STATE_RUNNING;
    q->threadType = threadType;
    q->apartmentType = apartmentType;
    q->head[0] = -1;
    q->head[1] = -1;
    q->head[2] = -1;
    q->tail[0] = -1;
    q->tail[1] = -1;
    q->tail[2] = -1;
    q->timerHead = -1;
    q->nextCookie = 1;

    c = &g_controllers[ctrlIdx];
    dq_zero(c, sizeof(*c));
    c->inUse = 1;
    c->handle = dq_make_handle(DQ_HANDLE_TAG_CTRL, (UINT32)ctrlIdx);
    c->queueIdx = (UINT32)queueIdx;
    c->refCount = 1;
    c->options.dwSize = dwSize;
    c->options.threadType = threadType;
    c->options.apartmentType = apartmentType;

    *outController = c->handle;
    dq_push_event(DQ_EVENT_QUEUE_CREATED, q->handle, c->handle, threadId);
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CreateDispatcherQueueControllerEx(
    const DispatcherQueueOptions *options,
    UINT32 *outController
) {
    if (!options || !outController) {
        return dq_fail(E_POINTER);
    }
    return CreateDispatcherQueueController(
        options->dwSize,
        options->threadType,
        options->apartmentType,
        outController
    );
}

WASM_EXPORT UINT32 CoreMessaging_CreateControllerSimple(INT32 threadType, INT32 apartmentType) {
    UINT32 ctrl = DQ_INVALID_HANDLE;
    if (CreateDispatcherQueueController(
            (DWORD)sizeof(DispatcherQueueOptions),
            threadType,
            apartmentType,
            &ctrl
        ) != S_OK) {
        return DQ_INVALID_HANDLE;
    }
    return ctrl;
}

WASM_EXPORT HRESULT CoreMessaging_AddRefController(UINT32 controller) {
    ControllerSlot *c = dq_resolve_controller(controller);
    if (!c) {
        return dq_fail(E_HANDLE);
    }
    c->refCount++;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_ReleaseController(UINT32 controller) {
    ControllerSlot *c = dq_resolve_controller(controller);
    QueueSlot *q;
    UINT32 qIdx;
    if (!c) {
        return dq_fail(E_HANDLE);
    }
    if (c->refCount > 1u) {
        c->refCount--;
        g_lastError = S_OK;
        return S_OK;
    }
    qIdx = c->queueIdx;
    q = &g_queues[qIdx];
    if (q->inUse) {
        if (q->refCount > 0u) {
            q->refCount--;
        }
        if (q->refCount == 0u) {
            dq_close_queue_internal(q, qIdx);
        }
    }
    c->inUse = 0;
    c->handle = DQ_INVALID_HANDLE;
    c->refCount = 0;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_DestroyController(UINT32 controller) {
    ControllerSlot *c = dq_resolve_controller(controller);
    QueueSlot *q;
    UINT32 qIdx;
    if (!c) {
        return dq_fail(E_HANDLE);
    }
    qIdx = c->queueIdx;
    q = &g_queues[qIdx];
    if (q->inUse) {
        dq_close_queue_internal(q, qIdx);
    }
    c->inUse = 0;
    c->handle = DQ_INVALID_HANDLE;
    c->refCount = 0;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT UINT32 CoreMessaging_ControllerGetQueue(UINT32 controller) {
    ControllerSlot *c = dq_resolve_controller(controller);
    if (!c) {
        g_lastError = E_HANDLE;
        return DQ_INVALID_HANDLE;
    }
    if (!g_queues[c->queueIdx].inUse) {
        g_lastError = RO_E_CLOSED;
        return DQ_INVALID_HANDLE;
    }
    g_lastError = S_OK;
    return g_queues[c->queueIdx].handle;
}

WASM_EXPORT HRESULT CoreMessaging_ControllerGetOptions(
    UINT32 controller,
    DispatcherQueueOptions *outOptions
) {
    ControllerSlot *c = dq_resolve_controller(controller);
    if (!outOptions) {
        return dq_fail(E_POINTER);
    }
    if (!c) {
        return dq_fail(E_HANDLE);
    }
    *outOptions = c->options;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT UINT32 CoreMessaging_GetQueueForThread(UINT32 threadId) {
    INT32 idx = dq_find_thread_binding(threadId);
    if (idx < 0) {
        g_lastError = ERROR_NOT_FOUND_HR;
        return DQ_INVALID_HANDLE;
    }
    if (!g_queues[g_threads[idx].queueIdx].inUse) {
        g_lastError = ERROR_NOT_FOUND_HR;
        return DQ_INVALID_HANDLE;
    }
    g_lastError = S_OK;
    return g_queues[g_threads[idx].queueIdx].handle;
}

WASM_EXPORT UINT32 CoreMessaging_GetQueueForCurrentThread(UINT32 threadId) {
    UINT32 target = (threadId != 0u) ? threadId : g_currentThreadId;
    return CoreMessaging_GetQueueForThread(target);
}

WASM_EXPORT HRESULT CoreMessaging_BindQueueThread(UINT32 queue, UINT32 threadId) {
    QueueSlot *q = dq_resolve_queue(queue);
    UINT32 qIdx;
    HRESULT hr;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    qIdx = queue & DQ_HANDLE_IDX_MASK;
    hr = dq_bind_thread_internal(threadId, qIdx);
    if (hr != S_OK) {
        return dq_fail(hr);
    }
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT BYTE CoreMessaging_HasThreadAccess(UINT32 queue, UINT32 threadId) {
    QueueSlot *q = dq_resolve_queue(queue);
    UINT32 target;
    if (!q) {
        return 0;
    }
    target = (threadId != 0u) ? threadId : g_currentThreadId;
    return (q->threadId == target) ? 1 : 0;
}

WASM_EXPORT HRESULT CoreMessaging_AddRefQueue(UINT32 queue) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    q->refCount++;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_ReleaseQueue(UINT32 queue) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    if (q->refCount > 1u) {
        q->refCount--;
        g_lastError = S_OK;
        return S_OK;
    }
    dq_close_queue_internal(q, queue & DQ_HANDLE_IDX_MASK);
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT UINT32 CoreMessaging_GetQueueState(UINT32 queue) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return DQ_STATE_CLOSED;
    }
    return q->state;
}

WASM_EXPORT HRESULT CoreMessaging_GetQueueStats(UINT32 queue, DQ_QUEUE_STATS *outStats) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!outStats) {
        return dq_fail(E_POINTER);
    }
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    outStats->state = q->state;
    outStats->threadId = q->threadId;
    outStats->refCount = q->refCount;
    outStats->pendingHigh = q->count[DQ_PRIO_BUCKET_HIGH];
    outStats->pendingNormal = q->count[DQ_PRIO_BUCKET_NORMAL];
    outStats->pendingLow = q->count[DQ_PRIO_BUCKET_LOW];
    outStats->activeTimers = q->timerCount;
    outStats->totalEnqueued = q->totalEnqueued;
    outStats->totalProcessed = q->totalProcessed;
    outStats->totalCancelled = q->totalCancelled;
    outStats->totalTimersFired = q->totalTimersFired;
    outStats->shutdownStartingCount = q->notifyStartCount;
    outStats->shutdownCompletedCount = q->notifyDoneCount;
    g_lastError = S_OK;
    return S_OK;
}

/* ---- Priority FIFO work-item queue exports ---- */

WASM_EXPORT HRESULT CoreMessaging_TryEnqueueWithPriority(
    UINT32 queue,
    INT32 priority,
    UINT32 callbackToken,
    UINT32 context,
    BYTE *outEnqueued
) {
    QueueSlot *q = dq_resolve_queue(queue);
    HRESULT hr;
    if (outEnqueued) {
        *outEnqueued = 0;
    }
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    hr = dq_enqueue_internal(q, priority, DQ_ITEM_KIND_WORK, callbackToken, context, 0, 0, NULL);
    if (hr == S_OK) {
        if (outEnqueued) {
            *outEnqueued = 1;
        }
        g_lastError = S_OK;
        return S_OK;
    }
    if (hr == E_ABORT || hr == RO_E_CLOSED) {
        /* TryEnqueue reports false in outEnqueued when the queue is shutting down. */
        g_lastError = S_OK;
        return S_OK;
    }
    return dq_fail(hr);
}

WASM_EXPORT HRESULT CoreMessaging_TryEnqueue(
    UINT32 queue,
    UINT32 callbackToken,
    UINT32 context,
    BYTE *outEnqueued
) {
    return CoreMessaging_TryEnqueueWithPriority(
        queue,
        DQ_PRIORITY_NORMAL,
        callbackToken,
        context,
        outEnqueued
    );
}

WASM_EXPORT HRESULT CoreMessaging_TryEnqueueItem(
    UINT32 queue,
    INT32 priority,
    UINT32 callbackToken,
    UINT32 context,
    UINT32 *outItemId
) {
    QueueSlot *q = dq_resolve_queue(queue);
    HRESULT hr;
    if (!outItemId) {
        return dq_fail(E_POINTER);
    }
    *outItemId = DQ_INVALID_HANDLE;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    hr = dq_enqueue_internal(q, priority, DQ_ITEM_KIND_WORK, callbackToken, context, 0, 0, outItemId);
    if (hr != S_OK) {
        return dq_fail(hr);
    }
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT UINT32 CoreMessaging_EnqueueSimple(
    UINT32 queue,
    INT32 priority,
    UINT32 callbackToken,
    UINT32 context
) {
    UINT32 itemId = DQ_INVALID_HANDLE;
    if (CoreMessaging_TryEnqueueItem(queue, priority, callbackToken, context, &itemId) != S_OK) {
        return DQ_INVALID_HANDLE;
    }
    return itemId;
}

WASM_EXPORT HRESULT CoreMessaging_CancelWorkItem(UINT32 queue, UINT32 itemId) {
    QueueSlot *q = dq_resolve_queue(queue);
    UINT32 idx;
    WorkItemSlot *it;
    BYTE b;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    if ((itemId & DQ_HANDLE_TAG_MASK) != DQ_HANDLE_TAG_ITEM) {
        return dq_fail(E_INVALIDARG);
    }
    idx = itemId & DQ_HANDLE_IDX_MASK;
    if (idx >= DQ_MAX_WORK_ITEMS) {
        return dq_fail(E_INVALIDARG);
    }
    it = &g_items[idx];
    if (!it->inUse || it->itemId != itemId || it->queueIdx != (queue & DQ_HANDLE_IDX_MASK)) {
        return dq_fail(ERROR_NOT_FOUND_HR);
    }
    b = it->bucket;
    if (it->prev >= 0) {
        g_items[it->prev].next = it->next;
    } else {
        q->head[b] = it->next;
    }
    if (it->next >= 0) {
        g_items[it->next].prev = it->prev;
    } else {
        q->tail[b] = it->prev;
    }
    if (q->count[b] > 0u) {
        q->count[b]--;
    }
    q->totalCancelled++;
    dq_push_event(DQ_EVENT_ITEM_CANCELLED, q->handle, itemId, (UINT32)it->priority);
    dq_zero(it, sizeof(*it));
    it->next = -1;
    it->prev = -1;
    dq_complete_shutdown_if_empty(q);
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT UINT32 CoreMessaging_GetPendingCount(UINT32 queue) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return 0;
    }
    return dq_queue_pending_total(q);
}

WASM_EXPORT UINT32 CoreMessaging_GetPendingCountByPriority(UINT32 queue, INT32 priority) {
    QueueSlot *q = dq_resolve_queue(queue);
    BYTE bucket;
    if (!q) {
        return 0;
    }
    bucket = dq_priority_bucket(priority, NULL);
    return q->count[bucket];
}

WASM_EXPORT HRESULT CoreMessaging_PeekNext(UINT32 queue, DQ_WORK_ITEM_INFO *outInfo) {
    QueueSlot *q = dq_resolve_queue(queue);
    INT32 slot;
    WorkItemSlot *it;
    if (!outInfo) {
        return dq_fail(E_POINTER);
    }
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    slot = dq_peek_next_slot(q);
    if (slot < 0) {
        g_lastError = S_FALSE;
        return S_FALSE;
    }
    it = &g_items[slot];
    outInfo->itemId = it->itemId;
    outInfo->queue = q->handle;
    outInfo->priority = it->priority;
    outInfo->kind = it->kind;
    outInfo->callbackToken = it->callbackToken;
    outInfo->context = it->context;
    outInfo->timerHandle = it->timerHandle;
    outInfo->enqueueTick = it->enqueueTick;
    outInfo->sequence = it->sequence;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_ProcessNext(UINT32 queue, DQ_WORK_ITEM_INFO *outInfo) {
    QueueSlot *q = dq_resolve_queue(queue);
    INT32 slot;
    WorkItemSlot *it;
    BYTE b;
    DQ_WORK_ITEM_INFO info;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    slot = dq_peek_next_slot(q);
    if (slot < 0) {
        dq_complete_shutdown_if_empty(q);
        g_lastError = S_FALSE;
        return S_FALSE;
    }
    it = &g_items[slot];
    b = it->bucket;

    info.itemId = it->itemId;
    info.queue = q->handle;
    info.priority = it->priority;
    info.kind = it->kind;
    info.callbackToken = it->callbackToken;
    info.context = it->context;
    info.timerHandle = it->timerHandle;
    info.enqueueTick = it->enqueueTick;
    info.sequence = it->sequence;

    q->head[b] = it->next;
    if (it->next >= 0) {
        g_items[it->next].prev = -1;
    } else {
        q->tail[b] = -1;
    }
    if (q->count[b] > 0u) {
        q->count[b]--;
    }
    q->totalProcessed++;

    dq_zero(it, sizeof(*it));
    it->next = -1;
    it->prev = -1;

    dq_push_event(DQ_EVENT_ITEM_PROCESSED, q->handle, info.itemId, info.callbackToken);

    if (outInfo) {
        *outInfo = info;
    }
    if (g_callbackFn) {
        g_callbackFn(info.queue, info.callbackToken, info.context, info.kind);
    }

    dq_complete_shutdown_if_empty(q);
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_ProcessAll(
    UINT32 queue,
    UINT32 maxItems,
    UINT32 *outProcessed
) {
    QueueSlot *q = dq_resolve_queue(queue);
    UINT32 done = 0;
    UINT32 limit;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    limit = (maxItems == 0u) ? DQ_MAX_WORK_ITEMS : maxItems;
    while (done < limit) {
        HRESULT hr = CoreMessaging_ProcessNext(queue, NULL);
        if (hr != S_OK) {
            break;
        }
        done++;
    }
    if (outProcessed) {
        *outProcessed = done;
    }
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT void CoreMessaging_RegisterCallbackHandler(DQ_CALLBACK_FN fn) {
    g_callbackFn = fn;
}

/* ---- Timer queue exports (sorted by due-tick) ---- */

WASM_EXPORT HRESULT CoreMessaging_CreateTimer(UINT32 queue, UINT32 *outTimer) {
    QueueSlot *q = dq_resolve_queue(queue);
    INT32 slot = -1;
    UINT32 i;
    TimerSlot *t;
    if (!outTimer) {
        return dq_fail(E_POINTER);
    }
    *outTimer = DQ_INVALID_HANDLE;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    if (q->state == DQ_STATE_SHUTDOWN_COMPLETED || q->state == DQ_STATE_CLOSED) {
        return dq_fail(RO_E_CLOSED);
    }
    for (i = 0; i < DQ_MAX_TIMERS; ++i) {
        if (!g_timers[i].inUse) {
            slot = (INT32)i;
            break;
        }
    }
    if (slot < 0) {
        return dq_fail(E_OUTOFMEMORY);
    }
    t = &g_timers[slot];
    dq_zero(t, sizeof(*t));
    t->inUse = 1;
    t->isRepeating = 1;
    t->handle = dq_make_handle(DQ_HANDLE_TAG_TIMER, (UINT32)slot);
    t->queueIdx = queue & DQ_HANDLE_IDX_MASK;
    t->priority = DQ_PRIORITY_NORMAL;
    t->nextSorted = -1;
    *outTimer = t->handle;
    dq_push_event(DQ_EVENT_TIMER_CREATED, q->handle, t->handle, 0);
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_DestroyTimer(UINT32 timer) {
    TimerSlot *t = dq_resolve_timer(timer);
    QueueSlot *q;
    if (!t) {
        return dq_fail(E_HANDLE);
    }
    q = &g_queues[t->queueIdx];
    if (t->isRunning && q->inUse) {
        dq_timer_unlink_sorted(q, (INT32)(timer & DQ_HANDLE_IDX_MASK));
    }
    dq_zero(t, sizeof(*t));
    t->nextSorted = -1;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_TimerSetInterval(UINT32 timer, uint64_t intervalTicks) {
    TimerSlot *t = dq_resolve_timer(timer);
    if (!t) {
        return dq_fail(E_HANDLE);
    }
    t->intervalTicks = intervalTicks;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT uint64_t CoreMessaging_TimerGetInterval(UINT32 timer) {
    TimerSlot *t = dq_resolve_timer(timer);
    if (!t) {
        return 0;
    }
    return t->intervalTicks;
}

WASM_EXPORT HRESULT CoreMessaging_TimerSetRepeating(UINT32 timer, BYTE isRepeating) {
    TimerSlot *t = dq_resolve_timer(timer);
    if (!t) {
        return dq_fail(E_HANDLE);
    }
    t->isRepeating = isRepeating ? 1 : 0;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT BYTE CoreMessaging_TimerIsRepeating(UINT32 timer) {
    TimerSlot *t = dq_resolve_timer(timer);
    if (!t) {
        return 0;
    }
    return t->isRepeating;
}

WASM_EXPORT HRESULT CoreMessaging_TimerSetPriority(UINT32 timer, INT32 priority) {
    TimerSlot *t = dq_resolve_timer(timer);
    INT32 normPrio = DQ_PRIORITY_NORMAL;
    if (!t) {
        return dq_fail(E_HANDLE);
    }
    dq_priority_bucket(priority, &normPrio);
    t->priority = normPrio;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_TimerSetCallback(
    UINT32 timer,
    UINT32 callbackToken,
    UINT32 context
) {
    TimerSlot *t = dq_resolve_timer(timer);
    if (!t) {
        return dq_fail(E_HANDLE);
    }
    t->callbackToken = callbackToken;
    t->context = context;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT UINT32 CoreMessaging_CreateTimerSimple(
    UINT32 queue,
    uint64_t intervalTicks,
    BYTE isRepeating,
    UINT32 callbackToken,
    UINT32 context
) {
    UINT32 timer = DQ_INVALID_HANDLE;
    if (CoreMessaging_CreateTimer(queue, &timer) != S_OK) {
        return DQ_INVALID_HANDLE;
    }
    CoreMessaging_TimerSetInterval(timer, intervalTicks);
    CoreMessaging_TimerSetRepeating(timer, isRepeating);
    CoreMessaging_TimerSetCallback(timer, callbackToken, context);
    return timer;
}

WASM_EXPORT HRESULT CoreMessaging_TimerStart(UINT32 timer) {
    TimerSlot *t = dq_resolve_timer(timer);
    QueueSlot *q;
    INT32 idx;
    if (!t) {
        return dq_fail(E_HANDLE);
    }
    q = &g_queues[t->queueIdx];
    if (!q->inUse || q->state != DQ_STATE_RUNNING) {
        return dq_fail(E_ABORT);
    }
    idx = (INT32)(timer & DQ_HANDLE_IDX_MASK);
    if (t->isRunning) {
        dq_timer_unlink_sorted(q, idx);
    }
    t->dueTick = g_clockTick + t->intervalTicks;
    t->sequence = g_nextSeq++;
    t->isRunning = 1;
    dq_timer_insert_sorted(q, idx);
    dq_push_event(DQ_EVENT_TIMER_STARTED, q->handle, t->handle, (UINT32)t->dueTick);
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_TimerStop(UINT32 timer) {
    TimerSlot *t = dq_resolve_timer(timer);
    QueueSlot *q;
    if (!t) {
        return dq_fail(E_HANDLE);
    }
    q = &g_queues[t->queueIdx];
    if (t->isRunning && q->inUse) {
        dq_timer_unlink_sorted(q, (INT32)(timer & DQ_HANDLE_IDX_MASK));
        t->isRunning = 0;
        dq_push_event(DQ_EVENT_TIMER_STOPPED, q->handle, t->handle, 0);
    }
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT BYTE CoreMessaging_TimerIsRunning(UINT32 timer) {
    TimerSlot *t = dq_resolve_timer(timer);
    if (!t) {
        return 0;
    }
    return t->isRunning;
}

WASM_EXPORT uint64_t CoreMessaging_TimerGetDueTick(UINT32 timer) {
    TimerSlot *t = dq_resolve_timer(timer);
    if (!t || !t->isRunning) {
        return 0;
    }
    return t->dueTick;
}

WASM_EXPORT UINT32 CoreMessaging_TimerGetFireCount(UINT32 timer) {
    TimerSlot *t = dq_resolve_timer(timer);
    if (!t) {
        return 0;
    }
    return t->fireCount;
}

WASM_EXPORT HRESULT CoreMessaging_GetNextDueTick(UINT32 queue, uint64_t *outDueTick) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!outDueTick) {
        return dq_fail(E_POINTER);
    }
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    if (q->timerHead < 0) {
        g_lastError = S_FALSE;
        return S_FALSE;
    }
    *outDueTick = g_timers[q->timerHead].dueTick;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT UINT32 CoreMessaging_GetTimerCount(UINT32 queue) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return 0;
    }
    return q->timerCount;
}

static UINT32 dq_fire_due_timers(QueueSlot *q) {
    UINT32 fired = 0;
    /* Cap iterations per advance so a zero-interval repeating timer cannot loop forever. */
    UINT32 maxFires = DQ_MAX_WORK_ITEMS;
    while (q->timerHead >= 0 && fired < maxFires) {
        INT32 idx = q->timerHead;
        TimerSlot *t = &g_timers[idx];
        HRESULT hr;
        if (t->dueTick > g_clockTick) {
            break;
        }
        dq_timer_unlink_sorted(q, idx);
        hr = dq_enqueue_internal(
            q,
            t->priority,
            DQ_ITEM_KIND_TIMER,
            t->callbackToken,
            t->context,
            t->handle,
            0,
            NULL
        );
        if (hr != S_OK) {
            t->isRunning = 0;
            break;
        }
        t->fireCount++;
        q->totalTimersFired++;
        fired++;
        dq_push_event(DQ_EVENT_TIMER_FIRED, q->handle, t->handle, t->fireCount);

        if (t->isRepeating && t->intervalTicks > 0u) {
            t->dueTick += t->intervalTicks;
            if (t->dueTick <= g_clockTick) {
                t->dueTick = g_clockTick + t->intervalTicks;
            }
            t->sequence = g_nextSeq++;
            t->isRunning = 1;
            dq_timer_insert_sorted(q, idx);
        } else if (t->isRepeating) {
            t->dueTick = g_clockTick;
            t->sequence = g_nextSeq++;
            t->isRunning = 1;
            dq_timer_insert_sorted(q, idx);
        } else {
            t->isRunning = 0;
        }
    }
    return fired;
}

WASM_EXPORT HRESULT CoreMessaging_AdvanceClock(
    UINT32 queue,
    uint64_t deltaTicks,
    UINT32 *outFiredTimers
) {
    QueueSlot *q = dq_resolve_queue(queue);
    UINT32 fired;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    g_clockTick += deltaTicks;
    fired = dq_fire_due_timers(q);
    if (outFiredTimers) {
        *outFiredTimers = fired;
    }
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_AdvanceClockGlobal(
    uint64_t deltaTicks,
    UINT32 *outFiredTimers
) {
    UINT32 i;
    UINT32 totalFired = 0;
    g_clockTick += deltaTicks;
    for (i = 0; i < DQ_MAX_QUEUES; ++i) {
        if (g_queues[i].inUse && g_queues[i].state == DQ_STATE_RUNNING) {
            totalFired += dq_fire_due_timers(&g_queues[i]);
        }
    }
    if (outFiredTimers) {
        *outFiredTimers = totalFired;
    }
    g_lastError = S_OK;
    return S_OK;
}

/* ---- Shutdown state machine exports ---- */

static HRESULT dq_add_shutdown_handler(
    UINT32 queue,
    BYTE phase,
    UINT32 handlerToken,
    UINT32 context,
    UINT32 *outCookie
) {
    QueueSlot *q = dq_resolve_queue(queue);
    UINT32 i;
    if (!outCookie) {
        return dq_fail(E_POINTER);
    }
    *outCookie = 0;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    if (q->state == DQ_STATE_CLOSED) {
        return dq_fail(RO_E_CLOSED);
    }
    for (i = 0; i < DQ_MAX_SHUTDOWN_HND; ++i) {
        if (!q->shutdownHandlers[i].inUse) {
            ShutdownHandlerSlot *h = &q->shutdownHandlers[i];
            h->inUse = 1;
            h->phase = phase;
            h->fired = 0;
            h->cookie = q->nextCookie++;
            h->handlerToken = handlerToken;
            h->context = context;
            *outCookie = h->cookie;
            g_lastError = S_OK;
            return S_OK;
        }
    }
    return dq_fail(E_OUTOFMEMORY);
}

WASM_EXPORT HRESULT CoreMessaging_AddShutdownStartingHandler(
    UINT32 queue,
    UINT32 handlerToken,
    UINT32 context,
    UINT32 *outCookie
) {
    return dq_add_shutdown_handler(queue, DQ_SHUTDOWN_PHASE_STARTING, handlerToken, context, outCookie);
}

WASM_EXPORT HRESULT CoreMessaging_AddShutdownCompletedHandler(
    UINT32 queue,
    UINT32 handlerToken,
    UINT32 context,
    UINT32 *outCookie
) {
    return dq_add_shutdown_handler(queue, DQ_SHUTDOWN_PHASE_COMPLETED, handlerToken, context, outCookie);
}

WASM_EXPORT HRESULT CoreMessaging_RemoveShutdownHandler(UINT32 queue, UINT32 cookie) {
    QueueSlot *q = dq_resolve_queue(queue);
    UINT32 i;
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    for (i = 0; i < DQ_MAX_SHUTDOWN_HND; ++i) {
        if (q->shutdownHandlers[i].inUse && q->shutdownHandlers[i].cookie == cookie) {
            dq_zero(&q->shutdownHandlers[i], sizeof(q->shutdownHandlers[i]));
            g_lastError = S_OK;
            return S_OK;
        }
    }
    return dq_fail(ERROR_NOT_FOUND_HR);
}

WASM_EXPORT HRESULT CoreMessaging_ShutdownQueueAsync(UINT32 controller, BYTE drainPending) {
    ControllerSlot *c = dq_resolve_controller(controller);
    QueueSlot *q;
    if (!c) {
        return dq_fail(E_HANDLE);
    }
    q = &g_queues[c->queueIdx];
    if (!q->inUse) {
        return dq_fail(RO_E_CLOSED);
    }
    if (c->shutdownRequested || q->state != DQ_STATE_RUNNING) {
        return dq_fail(E_ILLEGAL_METHOD_CALL);
    }

    c->shutdownRequested = 1;
    q->drainOnShutdown = drainPending ? 1 : 0;

    /* Phase 1: shutdown starting, notify handlers and cancel running timers. */
    q->state = DQ_STATE_SHUTDOWN_STARTING;
    dq_push_event(DQ_EVENT_SHUTDOWN_STARTING, q->handle, c->handle, drainPending ? 1u : 0u);
    dq_stop_all_queue_timers(q);
    dq_notify_shutdown_phase(q, DQ_SHUTDOWN_PHASE_STARTING);

    /* Phase 2: drain existing items or discard them immediately. */
    if (drainPending && dq_queue_pending_total(q) > 0u) {
        q->state = DQ_STATE_SHUTDOWN_DRAINING;
        dq_push_event(DQ_EVENT_SHUTDOWN_DRAINING, q->handle, dq_queue_pending_total(q), 0);
    } else {
        if (!drainPending) {
            dq_free_queue_items(q);
        }
        q->state = DQ_STATE_SHUTDOWN_COMPLETED;
        dq_notify_shutdown_phase(q, DQ_SHUTDOWN_PHASE_COMPLETED);
        dq_push_event(DQ_EVENT_SHUTDOWN_COMPLETED, q->handle, 0, 0);
    }
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT HRESULT CoreMessaging_StepShutdown(UINT32 queue, UINT32 *outState) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    dq_complete_shutdown_if_empty(q);
    if (outState) {
        *outState = q->state;
    }
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT BYTE CoreMessaging_IsShuttingDown(UINT32 queue) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return 1;
    }
    return (q->state != DQ_STATE_RUNNING) ? 1 : 0;
}

WASM_EXPORT BYTE CoreMessaging_IsShutdownCompleted(UINT32 queue) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return 1;
    }
    return (q->state == DQ_STATE_SHUTDOWN_COMPLETED || q->state == DQ_STATE_CLOSED) ? 1 : 0;
}

WASM_EXPORT UINT32 CoreMessaging_GetShutdownNotificationCount(UINT32 queue, BYTE phase) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return 0;
    }
    return (phase == DQ_SHUTDOWN_PHASE_STARTING) ? q->notifyStartCount : q->notifyDoneCount;
}

WASM_EXPORT HRESULT CoreMessaging_PopShutdownNotification(
    UINT32 queue,
    BYTE phase,
    UINT32 *outHandlerToken,
    UINT32 *outContext
) {
    QueueSlot *q = dq_resolve_queue(queue);
    if (!q) {
        return dq_fail(E_HANDLE);
    }
    if (phase == DQ_SHUTDOWN_PHASE_STARTING) {
        if (q->notifyStartCount == 0u) {
            g_lastError = S_FALSE;
            return S_FALSE;
        }
        if (outHandlerToken) *outHandlerToken = q->notifyQueueStart[q->notifyStartHead];
        if (outContext) *outContext = q->notifyCtxStart[q->notifyStartHead];
        q->notifyStartHead = (q->notifyStartHead + 1u) % DQ_MAX_SHUTDOWN_HND;
        q->notifyStartCount--;
    } else {
        if (q->notifyDoneCount == 0u) {
            g_lastError = S_FALSE;
            return S_FALSE;
        }
        if (outHandlerToken) *outHandlerToken = q->notifyQueueDone[q->notifyDoneHead];
        if (outContext) *outContext = q->notifyCtxDone[q->notifyDoneHead];
        q->notifyDoneHead = (q->notifyDoneHead + 1u) % DQ_MAX_SHUTDOWN_HND;
        q->notifyDoneCount--;
    }
    g_lastError = S_OK;
    return S_OK;
}

/* ---- Event log and scratch buffer exports ---- */

WASM_EXPORT UINT32 CoreMessaging_GetEventCount(void) {
    return g_eventCount;
}

WASM_EXPORT HRESULT CoreMessaging_PopEvent(DQ_EVENT *outEvent) {
    if (!outEvent) {
        return dq_fail(E_POINTER);
    }
    if (g_eventCount == 0u) {
        g_lastError = S_FALSE;
        return S_FALSE;
    }
    *outEvent = g_events[g_eventHead];
    g_eventHead = (g_eventHead + 1u) % DQ_MAX_EVENTS;
    g_eventCount--;
    g_lastError = S_OK;
    return S_OK;
}

WASM_EXPORT void CoreMessaging_ClearEvents(void) {
    g_eventHead = 0;
    g_eventTail = 0;
    g_eventCount = 0;
}

WASM_EXPORT BYTE *CoreMessaging_GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT UINT32 CoreMessaging_GetScratchSize(void) {
    return DQ_SCRATCH_SIZE;
}
