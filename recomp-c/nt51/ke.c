/*
 * NT 5.1 (Windows XP SP1) Kernel Dispatcher (Ke) core routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/ddk/inc/ntddk.h:
 *       IRQL levels (PASSIVE_LEVEL=0, APC_LEVEL=1, DISPATCH_LEVEL=2,
 *       CLOCK_LEVEL=13, HIGH_LEVEL=31), EVENT_TYPE, TIMER_TYPE,
 *       WAIT_TYPE, KDPC_IMPORTANCE
 *   - base/ntos/inc/ke.h:
 *       KOBJECTS enum (EventNotificationObject=0, EventSynchronizationObject=1,
 *       MutantObject=2, ProcessObject=3, QueueObject=4, SemaphoreObject=5,
 *       ThreadObject=6, TimerNotificationObject=8, TimerSynchronizationObject=9,
 *       DpcObject=19), DISPATCHER_OBJECT_TYPE_MASK (0x7),
 *       LIST_ENTRY, DISPATCHER_HEADER
 *   - base/ntos/inc/ntosdef.h:
 *       KDPC_IMPORTANCE (LowImportance=0, MediumImportance=1, HighImportance=2)
 *   - base/ntos/ke/ki.h:
 *       ALERT_INCREMENT, TIMER_EXPIRE_INCREMENT, SetMember, ClearMember
 *   - base/ntos/ke/eventobj.c:
 *       KeInitializeEvent, KeSetEvent, KeResetEvent, KeClearEvent,
 *       KePulseEvent, KeReadStateEvent
 *   - base/ntos/ke/semphobj.c:
 *       KeInitializeSemaphore, KeReleaseSemaphore, KeReadStateSemaphore
 *   - base/ntos/ke/mutntobj.c:
 *       KeInitializeMutant, KeInitializeMutex, KeReleaseMutant,
 *       KeReleaseMutex, KeReadStateMutant (recursive ownership, abandoned,
 *       ApcDisable)
 *   - base/ntos/ke/timerobj.c:
 *       KeInitializeTimer, KeInitializeTimerEx, KeSetTimer, KeSetTimerEx,
 *       KeCancelTimer, KeClearTimer, KeReadStateTimer
 *   - base/ntos/ke/dpcobj.c:
 *       KeInitializeDpc, KeInsertQueueDpc (HighImportance -> head,
 *       Medium/Low -> tail), KeRemoveQueueDpc, KeSetImportanceDpc,
 *       KeSetTargetProcessorDpc, KeFlushQueuedDpcs
 *   - base/ntos/ke/thredsup.c:
 *       32-level KiReadySummary bitmap, KiDispatcherReadyListHead[32],
 *       KiReadyThread, KiFindReadyThread, KiBoostPriorityThread
 *   - base/ntos/ke/wait.c, base/ntos/ke/waitsup.c:
 *       KeWaitForSingleObject, KeWaitForMultipleObjects (WaitAll / WaitAny),
 *       KiWaitTest, KiUnwaitThread, KiWaitSatisfyMutant/Other
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint8_t  KIRQL;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int32_t  KPRIORITY;
typedef int32_t  NTSTATUS;

#define FALSE 0
#define TRUE  1

/* ---- IRQL levels (public/ddk/inc/ntddk.h, x86) ---- */

#define PASSIVE_LEVEL   0
#define APC_LEVEL       1
#define DISPATCH_LEVEL  2
#define CLOCK_LEVEL     13
#define HIGH_LEVEL      31

/* ---- KOBJECTS enum (base/ntos/inc/ke.h) ---- */

#define DISPATCHER_OBJECT_TYPE_MASK 0x7U

#define EventNotificationObject     0U
#define EventSynchronizationObject  1U
#define MutantObject                2U
#define ProcessObject               3U
#define QueueObject                 4U
#define SemaphoreObject             5U
#define ThreadObject                6U
#define Spare1Object                7U
#define TimerNotificationObject     8U
#define TimerSynchronizationObject  9U
#define DpcObject                   19U

/* ---- EVENT_TYPE / TIMER_TYPE / WAIT_TYPE / KDPC_IMPORTANCE ---- */

#define NotificationEvent       0U
#define SynchronizationEvent    1U

#define NotificationTimer       0U
#define SynchronizationTimer    1U

#define WaitAll                 0U
#define WaitAny                 1U

#define LowImportance           0U
#define MediumImportance        1U
#define HighImportance          2U

/* ---- Processor modes & thread states ---- */

#define KernelMode              0U
#define UserMode                1U

#define ThreadStateInitialized  0U
#define ThreadStateReady        1U
#define ThreadStateRunning      2U
#define ThreadStateStandby      3U
#define ThreadStateTerminated   4U
#define ThreadStateWaiting      5U

/* ---- Priority constants (base/ntos/inc/ke.h, ki.h) ---- */

#define LOW_PRIORITY            0
#define LOW_REALTIME_PRIORITY   16
#define HIGH_PRIORITY           31
#define MAXIMUM_PRIORITY        32

#define ALERT_INCREMENT         2
#define TIMER_EXPIRE_INCREMENT  0

/* ---- NTSTATUS constants (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                  ((NTSTATUS)0x00000000)
#define STATUS_WAIT_0                   ((NTSTATUS)0x00000000)
#define STATUS_ABANDONED_WAIT_0         ((NTSTATUS)0x00000080)
#define STATUS_USER_APC                 ((NTSTATUS)0x000000C0)
#define STATUS_ALERTED                  ((NTSTATUS)0x00000101)
#define STATUS_TIMEOUT                  ((NTSTATUS)0x00000102)
#define STATUS_PENDING                  ((NTSTATUS)0x00000103)
#define STATUS_ABANDONED                ((NTSTATUS)0x80000002)
#define STATUS_INVALID_PARAMETER        ((NTSTATUS)0xC000000D)
#define STATUS_INVALID_HANDLE           ((NTSTATUS)0xC0000008)
#define STATUS_MUTANT_NOT_OWNED         ((NTSTATUS)0xC0000046)
#define STATUS_SEMAPHORE_LIMIT_EXCEEDED ((NTSTATUS)0xC0000047)
#define STATUS_INSUFFICIENT_RESOURCES   ((NTSTATUS)0xC000009A)

/* ---- Pool capacities ---- */

#define MAX_DISP_OBJECTS        64U
#define MAX_THREADS             32U
#define MAX_DPCS                64U
#define MAX_LIST_NODES          32U
#define MAX_WAIT_OBJECTS        16U
#define SCRATCH_WORDS           64U

/* ---- Bit macros (base/ntos/ke/ki.h) ---- */

#define SetMember(Member, Set)   ((Set) |= (1U << (uint32_t)(Member)))
#define ClearMember(Member, Set) ((Set) &= ~(1U << (uint32_t)(Member)))

/* ---- LIST_ENTRY (base/ntos/inc/ntdef.h) ---- */

typedef struct _LIST_ENTRY {
    struct _LIST_ENTRY *Flink;
    struct _LIST_ENTRY *Blink;
} LIST_ENTRY;

static inline void InitializeListHead(LIST_ENTRY *ListHead) {
    ListHead->Flink = ListHead;
    ListHead->Blink = ListHead;
}

static inline BOOLEAN IsListEmpty(const LIST_ENTRY *ListHead) {
    return (BOOLEAN)(ListHead->Flink == ListHead);
}

static inline void InsertHeadList(LIST_ENTRY *ListHead, LIST_ENTRY *Entry) {
    LIST_ENTRY *Flink = ListHead->Flink;
    Entry->Flink = Flink;
    Entry->Blink = ListHead;
    Flink->Blink = Entry;
    ListHead->Flink = Entry;
}

static inline void InsertTailList(LIST_ENTRY *ListHead, LIST_ENTRY *Entry) {
    LIST_ENTRY *Blink = ListHead->Blink;
    Entry->Flink = ListHead;
    Entry->Blink = Blink;
    Blink->Flink = Entry;
    ListHead->Blink = Entry;
}

static inline BOOLEAN RemoveEntryList(LIST_ENTRY *Entry) {
    LIST_ENTRY *Blink = Entry->Blink;
    LIST_ENTRY *Flink = Entry->Flink;
    if (Blink && Flink) {
        Blink->Flink = Flink;
        Flink->Blink = Blink;
        Entry->Flink = 0;
        Entry->Blink = 0;
        return (BOOLEAN)(Flink == Blink);
    }
    return FALSE;
}

static inline LIST_ENTRY *RemoveHeadList(LIST_ENTRY *ListHead) {
    LIST_ENTRY *Flink = ListHead->Flink;
    LIST_ENTRY *Entry = Flink->Flink;
    ListHead->Flink = Entry;
    Entry->Blink = ListHead;
    Flink->Flink = 0;
    Flink->Blink = 0;
    return Flink;
}

static inline LIST_ENTRY *RemoveTailList(LIST_ENTRY *ListHead) {
    LIST_ENTRY *Blink = ListHead->Blink;
    LIST_ENTRY *Entry = Blink->Blink;
    ListHead->Blink = Entry;
    Entry->Flink = ListHead;
    Blink->Flink = 0;
    Blink->Blink = 0;
    return Blink;
}

/* ---- Forward declarations ---- */

struct _KE_DISP_OBJ;
struct _KE_THREAD;
struct _KE_DPC;

/* ---- KWAIT_BLOCK (embedded per thread for wait evaluation) ---- */

typedef struct _KE_WAIT_BLOCK {
    LIST_ENTRY WaitListEntry;
    uint32_t   ThreadIdx;       /* 1-based */
    uint32_t   ObjectIdx;       /* 1-based */
    uint32_t   NextIndex;       /* 0-based index in thread WaitBlocks[] */
    uint32_t   WaitKey;         /* index returned on WaitAny */
    BYTE       WaitType;        /* WaitAll or WaitAny */
    BYTE       InUse;
} KE_WAIT_BLOCK;

/* ---- DISPATCHER_HEADER + unified dispatcher object ---- */

typedef struct _KE_DISP_OBJ {
    BYTE       InUse;
    BYTE       Type;            /* KOBJECTS value */
    BYTE       Inserted;        /* timer inserted flag */
    BYTE       Size;            /* logical size in LONGs */
    LONG       SignalState;
    LIST_ENTRY WaitListHead;

    /* Semaphore fields */
    LONG       Limit;

    /* Mutant fields */
    uint32_t   OwnerThread;     /* 1-based thread handle, 0 = none */
    BYTE       Abandoned;
    BYTE       ApcDisable;
    USHORT     MutantPad;
    LIST_ENTRY MutantListEntry;

    /* Timer fields */
    uint64_t   DueTime;
    uint32_t   Period;
    uint32_t   DpcHandle;       /* 1-based DPC handle, 0 = none */
    LIST_ENTRY TimerListEntry;
} KE_DISP_OBJ;

/* ---- KTHREAD ---- */

typedef struct _KE_THREAD {
    BYTE          InUse;
    BYTE          State;
    BYTE          Priority;         /* 0..31 */
    BYTE          BasePriority;     /* 0..31 */
    BYTE          PriorityDecrement;
    BYTE          DisableBoost;
    BYTE          Alertable;
    BYTE          WaitMode;
    BYTE          Alerted[2];       /* KernelMode, UserMode */
    BYTE          KernelApcPending;
    BYTE          UserApcPending;
    int32_t       KernelApcDisable;
    NTSTATUS      WaitStatus;
    BYTE          WaitNext;
    KIRQL         WaitIrql;
    BYTE          WaitBlockCount;
    BYTE          Pad;
    LIST_ENTRY    WaitListEntry;    /* ready queue linkage */
    LIST_ENTRY    MutantListHead;   /* owned mutants */
    KE_WAIT_BLOCK WaitBlocks[MAX_WAIT_OBJECTS];
} KE_THREAD;

/* ---- KDPC ---- */

typedef struct _KE_DPC {
    BYTE       InUse;
    USHORT     Type;            /* DpcObject */
    BYTE       Number;          /* target processor */
    BYTE       Importance;      /* Low/Medium/High */
    BYTE       Inserted;
    LIST_ENTRY DpcListEntry;
    uint32_t   DeferredRoutine;
    uint32_t   DeferredContext;
    uint32_t   SystemArgument1;
    uint32_t   SystemArgument2;
} KE_DPC;

/* ---- Global kernel state (static pools, zero dynamic alloc) ---- */

static KE_DISP_OBJ g_objs[MAX_DISP_OBJECTS];
static KE_THREAD   g_threads[MAX_THREADS];
static KE_DPC      g_dpcs[MAX_DPCS];
static LIST_ENTRY  g_list_nodes[MAX_LIST_NODES];
static BYTE        g_list_node_used[MAX_LIST_NODES];
static uint32_t    g_scratch[SCRATCH_WORDS];

/* Dispatcher ready queues and 32-level priority bitmap */
static LIST_ENTRY  g_ready_lists[MAXIMUM_PRIORITY];
static uint32_t    g_ready_summary;

/* DPC queue and counters */
static LIST_ENTRY  g_dpc_list;
static uint32_t    g_dpc_queue_depth;
static uint32_t    g_dpc_count;
static uint32_t    g_max_dpc_queue_depth;
static BYTE        g_dpc_interrupt_requested;
static BYTE        g_dpc_routine_active;
static uint32_t    g_last_dpc_handle;
static uint32_t    g_last_dpc_routine;
static uint32_t    g_last_dpc_context;
static uint32_t    g_last_dpc_arg1;
static uint32_t    g_last_dpc_arg2;

/* Timer list and system tick clock */
static LIST_ENTRY  g_timer_list;
static uint64_t    g_tick_count;

/* IRQL & current thread */
static KIRQL       g_current_irql;
static uint32_t    g_current_thread;   /* 1-based handle, 0 = none */
static uint32_t    g_last_error;
static BYTE        g_initialized;

/* ---- Helper functions ---- */

static void mem_zero(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    for (uint32_t i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static uint32_t find_highest_bit(uint32_t mask) {
    /* Equivalent to KeFindFirstSetLeftMember (31 down to 0). */
    uint32_t pos = 31U;
    while (pos > 0U && ((mask & (1U << pos)) == 0U)) {
        pos--;
    }
    return pos;
}

static void ke_ensure_init(void) {
    if (g_initialized) {
        return;
    }
    mem_zero(g_objs, sizeof(g_objs));
    mem_zero(g_threads, sizeof(g_threads));
    mem_zero(g_dpcs, sizeof(g_dpcs));
    mem_zero(g_list_nodes, sizeof(g_list_nodes));
    mem_zero(g_list_node_used, sizeof(g_list_node_used));
    mem_zero(g_scratch, sizeof(g_scratch));

    for (uint32_t i = 0; i < MAXIMUM_PRIORITY; i++) {
        InitializeListHead(&g_ready_lists[i]);
    }
    g_ready_summary = 0;

    InitializeListHead(&g_dpc_list);
    g_dpc_queue_depth = 0;
    g_dpc_count = 0;
    g_max_dpc_queue_depth = 16;
    g_dpc_interrupt_requested = FALSE;
    g_dpc_routine_active = FALSE;
    g_last_dpc_handle = 0;
    g_last_dpc_routine = 0;
    g_last_dpc_context = 0;
    g_last_dpc_arg1 = 0;
    g_last_dpc_arg2 = 0;

    InitializeListHead(&g_timer_list);
    g_tick_count = 0;

    g_current_irql = PASSIVE_LEVEL;
    g_current_thread = 0;
    g_last_error = 0;
    g_initialized = TRUE;
}

static KE_DISP_OBJ *get_obj(uint32_t handle) {
    ke_ensure_init();
    if (handle == 0 || handle > MAX_DISP_OBJECTS) {
        return 0;
    }
    KE_DISP_OBJ *obj = &g_objs[handle - 1U];
    return obj->InUse ? obj : 0;
}

static KE_THREAD *get_thread(uint32_t handle) {
    ke_ensure_init();
    if (handle == 0 || handle > MAX_THREADS) {
        return 0;
    }
    KE_THREAD *t = &g_threads[handle - 1U];
    return t->InUse ? t : 0;
}

static KE_DPC *get_dpc(uint32_t handle) {
    ke_ensure_init();
    if (handle == 0 || handle > MAX_DPCS) {
        return 0;
    }
    KE_DPC *d = &g_dpcs[handle - 1U];
    return d->InUse ? d : 0;
}

static LIST_ENTRY *get_list_node(uint32_t handle) {
    ke_ensure_init();
    if (handle == 0 || handle > MAX_LIST_NODES) {
        return 0;
    }
    if (!g_list_node_used[handle - 1U]) {
        return 0;
    }
    return &g_list_nodes[handle - 1U];
}

static uint32_t list_node_handle(const LIST_ENTRY *entry) {
    if (entry == 0) {
        return 0;
    }
    if (entry >= &g_list_nodes[0] && entry < &g_list_nodes[MAX_LIST_NODES]) {
        return (uint32_t)(entry - &g_list_nodes[0]) + 1U;
    }
    return 0;
}

static uint32_t obj_handle(const KE_DISP_OBJ *obj) {
    return (uint32_t)(obj - &g_objs[0]) + 1U;
}

static uint32_t thread_handle(const KE_THREAD *t) {
    return (uint32_t)(t - &g_threads[0]) + 1U;
}

static uint32_t dpc_handle(const KE_DPC *d) {
    return (uint32_t)(d - &g_dpcs[0]) + 1U;
}

static KE_DISP_OBJ *obj_from_wait_list_entry(LIST_ENTRY *e) {
    /* Recover KE_DISP_OBJ owning a MutantListEntry. */
    uint8_t *base = (uint8_t *)e - __builtin_offsetof(KE_DISP_OBJ, MutantListEntry);
    return (KE_DISP_OBJ *)base;
}

static KE_DISP_OBJ *obj_from_timer_list_entry(LIST_ENTRY *e) {
    uint8_t *base = (uint8_t *)e - __builtin_offsetof(KE_DISP_OBJ, TimerListEntry);
    return (KE_DISP_OBJ *)base;
}

static KE_THREAD *thread_from_ready_entry(LIST_ENTRY *e) {
    uint8_t *base = (uint8_t *)e - __builtin_offsetof(KE_THREAD, WaitListEntry);
    return (KE_THREAD *)base;
}

static KE_DPC *dpc_from_list_entry(LIST_ENTRY *e) {
    uint8_t *base = (uint8_t *)e - __builtin_offsetof(KE_DPC, DpcListEntry);
    return (KE_DPC *)base;
}

static KE_WAIT_BLOCK *wait_block_from_entry(LIST_ENTRY *e) {
    uint8_t *base = (uint8_t *)e - __builtin_offsetof(KE_WAIT_BLOCK, WaitListEntry);
    return (KE_WAIT_BLOCK *)base;
}

static uint32_t alloc_obj_slot(void) {
    ke_ensure_init();
    for (uint32_t i = 0; i < MAX_DISP_OBJECTS; i++) {
        if (!g_objs[i].InUse) {
            mem_zero(&g_objs[i], sizeof(KE_DISP_OBJ));
            g_objs[i].InUse = TRUE;
            InitializeListHead(&g_objs[i].WaitListHead);
            return i + 1U;
        }
    }
    return 0;
}

/* ---- Core internal scheduler/wait helpers ---- */

static void ki_ready_thread_internal(KE_THREAD *t, BOOLEAN at_head) {
    if (t->State == ThreadStateReady && t->WaitListEntry.Flink != 0) {
        return;
    }
    uint32_t prio = (uint32_t)(t->Priority & 31U);
    t->State = ThreadStateReady;
    if (at_head) {
        InsertHeadList(&g_ready_lists[prio], &t->WaitListEntry);
    } else {
        InsertTailList(&g_ready_lists[prio], &t->WaitListEntry);
    }
    SetMember(prio, g_ready_summary);
}

static void ki_boost_priority_internal(KE_THREAD *t, KPRIORITY increment) {
    if (t->Priority < LOW_REALTIME_PRIORITY) {
        if (t->PriorityDecrement == 0 && !t->DisableBoost) {
            int32_t new_prio = (int32_t)t->BasePriority + increment;
            if (new_prio > (int32_t)t->Priority) {
                if (new_prio >= LOW_REALTIME_PRIORITY) {
                    new_prio = LOW_REALTIME_PRIORITY - 1;
                }
                if (new_prio > (int32_t)t->Priority) {
                    uint32_t old_prio = t->Priority;
                    if (t->State == ThreadStateReady && t->WaitListEntry.Flink != 0) {
                        RemoveEntryList(&t->WaitListEntry);
                        if (IsListEmpty(&g_ready_lists[old_prio])) {
                            ClearMember(old_prio, g_ready_summary);
                        }
                        t->Priority = (BYTE)new_prio;
                        ki_ready_thread_internal(t, FALSE);
                    } else {
                        t->Priority = (BYTE)new_prio;
                    }
                }
            }
        }
    }
}

static void ki_unlink_thread_wait_blocks(KE_THREAD *t) {
    for (uint32_t i = 0; i < t->WaitBlockCount; i++) {
        KE_WAIT_BLOCK *wb = &t->WaitBlocks[i];
        if (wb->InUse) {
            if (wb->WaitListEntry.Flink != 0) {
                RemoveEntryList(&wb->WaitListEntry);
            }
            wb->InUse = FALSE;
        }
    }
    t->WaitBlockCount = 0;
}

static BOOLEAN ki_can_satisfy_object(const KE_DISP_OBJ *obj, uint32_t thread_h) {
    if (obj->Type == MutantObject) {
        if (obj->SignalState > 0) {
            return TRUE;
        }
        if (thread_h != 0 && obj->OwnerThread == thread_h) {
            return TRUE;
        }
        return FALSE;
    }
    return (BOOLEAN)(obj->SignalState > 0);
}

static BOOLEAN ki_satisfy_object(KE_DISP_OBJ *obj, KE_THREAD *t) {
    /*
     * Returns TRUE if this acquisition observed an abandoned mutant.
     * Matches KiWaitSatisfyMutant / KiWaitSatisfyOther in base/ntos/ke/ki.h.
     */
    BYTE type = obj->Type;
    if ((type & DISPATCHER_OBJECT_TYPE_MASK) == EventSynchronizationObject) {
        /* Covers EventSynchronizationObject (1) and TimerSynchronizationObject (9). */
        obj->SignalState = 0;
        return FALSE;
    }
    if (type == SemaphoreObject) {
        obj->SignalState -= 1;
        return FALSE;
    }
    if (type == MutantObject) {
        obj->SignalState -= 1;
        if (obj->SignalState == 0) {
            uint32_t th = t ? thread_handle(t) : 0;
            obj->OwnerThread = th;
            if (t) {
                t->KernelApcDisable -= (int32_t)obj->ApcDisable;
                InsertHeadList(t->MutantListHead.Blink, &obj->MutantListEntry);
            }
            if (obj->Abandoned) {
                obj->Abandoned = FALSE;
                return TRUE;
            }
        }
        return FALSE;
    }
    /* NotificationEvent (0), TimerNotificationObject (8): remain signaled. */
    return FALSE;
}

static void ki_unwait_thread(KE_THREAD *t, NTSTATUS status, KPRIORITY increment) {
    ki_unlink_thread_wait_blocks(t);
    t->WaitStatus = status;
    ki_boost_priority_internal(t, increment);
    ki_ready_thread_internal(t, FALSE);
}

static void ki_wait_test(KE_DISP_OBJ *obj, KPRIORITY increment) {
    /*
     * Walk object's WaitListHead and satisfy as many waiting threads as possible.
     * Mirrors KiWaitTest in base/ntos/ke/waitsup.c.
     */
    LIST_ENTRY *next = obj->WaitListHead.Flink;
    while (obj->SignalState > 0 && next != &obj->WaitListHead) {
        KE_WAIT_BLOCK *wb = wait_block_from_entry(next);
        next = next->Flink;
        KE_THREAD *t = get_thread(wb->ThreadIdx);
        if (!t) {
            continue;
        }
        if (wb->WaitType == WaitAny) {
            BOOLEAN abandoned = ki_satisfy_object(obj, t);
            NTSTATUS status = abandoned
                ? (NTSTATUS)(STATUS_ABANDONED_WAIT_0 + (NTSTATUS)wb->WaitKey)
                : (NTSTATUS)(STATUS_WAIT_0 + (NTSTATUS)wb->WaitKey);
            ki_unwait_thread(t, status, increment);
        } else {
            /* WaitAll: verify every object in thread's WaitBlocks is satisfiable. */
            BOOLEAN all_ready = TRUE;
            BOOLEAN any_abandoned = FALSE;
            for (uint32_t i = 0; i < t->WaitBlockCount; i++) {
                KE_WAIT_BLOCK *twb = &t->WaitBlocks[i];
                KE_DISP_OBJ *tobj = get_obj(twb->ObjectIdx);
                if (!tobj || !ki_can_satisfy_object(tobj, wb->ThreadIdx)) {
                    all_ready = FALSE;
                    break;
                }
            }
            if (all_ready) {
                for (uint32_t i = 0; i < t->WaitBlockCount; i++) {
                    KE_WAIT_BLOCK *twb = &t->WaitBlocks[i];
                    KE_DISP_OBJ *tobj = get_obj(twb->ObjectIdx);
                    if (tobj && ki_satisfy_object(tobj, t)) {
                        any_abandoned = TRUE;
                    }
                }
                NTSTATUS status = any_abandoned ? STATUS_ABANDONED_WAIT_0 : STATUS_WAIT_0;
                ki_unwait_thread(t, status, increment);
            }
        }
    }
}

static void ki_insert_timer_sorted(KE_DISP_OBJ *timer) {
    LIST_ENTRY *cur = g_timer_list.Flink;
    while (cur != &g_timer_list) {
        KE_DISP_OBJ *other = obj_from_timer_list_entry(cur);
        if (timer->DueTime < other->DueTime) {
            break;
        }
        cur = cur->Flink;
    }
    /* Insert immediately before cur. */
    InsertTailList(cur, &timer->TimerListEntry);
    timer->Inserted = TRUE;
}

static void ki_remove_timer(KE_DISP_OBJ *timer) {
    if (timer->Inserted) {
        RemoveEntryList(&timer->TimerListEntry);
        timer->Inserted = FALSE;
    }
}

static BOOLEAN ki_insert_dpc_internal(KE_DPC *dpc, uint32_t arg1, uint32_t arg2) {
    if (dpc->Inserted) {
        return FALSE;
    }
    dpc->Inserted = TRUE;
    dpc->SystemArgument1 = arg1;
    dpc->SystemArgument2 = arg2;
    g_dpc_count += 1U;
    g_dpc_queue_depth += 1U;

    if (dpc->Importance == HighImportance) {
        InsertHeadList(&g_dpc_list, &dpc->DpcListEntry);
    } else {
        InsertTailList(&g_dpc_list, &dpc->DpcListEntry);
    }

    if (!g_dpc_routine_active && !g_dpc_interrupt_requested) {
        if (dpc->Importance != LowImportance || g_dpc_queue_depth >= g_max_dpc_queue_depth) {
            g_dpc_interrupt_requested = TRUE;
        }
    }
    return TRUE;
}

/* ================================================================
 * Exported reset / diagnostics / scratch buffer
 * ================================================================ */

WASM_EXPORT void ke_reset_all(void) {
    g_initialized = FALSE;
    ke_ensure_init();
}

WASM_EXPORT uint32_t ke_get_scratch_ptr(void) {
    ke_ensure_init();
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t ke_get_scratch_words(void) {
    return SCRATCH_WORDS;
}

WASM_EXPORT uint32_t ke_get_last_error(void) {
    ke_ensure_init();
    return g_last_error;
}

WASM_EXPORT uint32_t ke_get_object_type(uint32_t handle) {
    KE_DISP_OBJ *obj = get_obj(handle);
    return obj ? (uint32_t)obj->Type : 0xFFFFFFFFU;
}

/* ================================================================
 * LIST_ENTRY exports
 * ================================================================ */

WASM_EXPORT uint32_t KeListAllocNode(void) {
    ke_ensure_init();
    for (uint32_t i = 0; i < MAX_LIST_NODES; i++) {
        if (!g_list_node_used[i]) {
            g_list_node_used[i] = TRUE;
            InitializeListHead(&g_list_nodes[i]);
            return i + 1U;
        }
    }
    return 0;
}

WASM_EXPORT void KeListFreeNode(uint32_t node) {
    if (node > 0 && node <= MAX_LIST_NODES) {
        g_list_node_used[node - 1U] = FALSE;
        g_list_nodes[node - 1U].Flink = 0;
        g_list_nodes[node - 1U].Blink = 0;
    }
}

WASM_EXPORT void KeListInit(uint32_t head) {
    LIST_ENTRY *h = get_list_node(head);
    if (h) {
        InitializeListHead(h);
    }
}

WASM_EXPORT uint32_t KeListIsEmpty(uint32_t head) {
    LIST_ENTRY *h = get_list_node(head);
    return h ? (uint32_t)IsListEmpty(h) : 1U;
}

WASM_EXPORT void KeListInsertHead(uint32_t head, uint32_t entry) {
    LIST_ENTRY *h = get_list_node(head);
    LIST_ENTRY *e = get_list_node(entry);
    if (h && e) {
        InsertHeadList(h, e);
    }
}

WASM_EXPORT void KeListInsertTail(uint32_t head, uint32_t entry) {
    LIST_ENTRY *h = get_list_node(head);
    LIST_ENTRY *e = get_list_node(entry);
    if (h && e) {
        InsertTailList(h, e);
    }
}

WASM_EXPORT uint32_t KeListRemoveHead(uint32_t head) {
    LIST_ENTRY *h = get_list_node(head);
    if (!h || IsListEmpty(h)) {
        return 0;
    }
    return list_node_handle(RemoveHeadList(h));
}

WASM_EXPORT uint32_t KeListRemoveTail(uint32_t head) {
    LIST_ENTRY *h = get_list_node(head);
    if (!h || IsListEmpty(h)) {
        return 0;
    }
    return list_node_handle(RemoveTailList(h));
}

WASM_EXPORT uint32_t KeListRemoveEntry(uint32_t entry) {
    LIST_ENTRY *e = get_list_node(entry);
    if (!e) {
        return 0;
    }
    return (uint32_t)RemoveEntryList(e);
}

WASM_EXPORT uint32_t KeListNext(uint32_t entry) {
    LIST_ENTRY *e = get_list_node(entry);
    return e ? list_node_handle(e->Flink) : 0;
}

WASM_EXPORT uint32_t KeListPrev(uint32_t entry) {
    LIST_ENTRY *e = get_list_node(entry);
    return e ? list_node_handle(e->Blink) : 0;
}

WASM_EXPORT uint32_t KeListCount(uint32_t head) {
    LIST_ENTRY *h = get_list_node(head);
    if (!h) {
        return 0;
    }
    uint32_t count = 0;
    LIST_ENTRY *cur = h->Flink;
    while (cur && cur != h && count < MAX_LIST_NODES) {
        count++;
        cur = cur->Flink;
    }
    return count;
}

/* ================================================================
 * IRQL rules exports
 * ================================================================ */

WASM_EXPORT uint32_t KeGetCurrentIrql(void) {
    ke_ensure_init();
    return (uint32_t)g_current_irql;
}

WASM_EXPORT uint32_t KeRaiseIrql(BYTE new_irql) {
    ke_ensure_init();
    if (new_irql > HIGH_LEVEL || new_irql < g_current_irql) {
        g_last_error = (uint32_t)STATUS_INVALID_PARAMETER;
        return (uint32_t)g_current_irql;
    }
    KIRQL old_irql = g_current_irql;
    g_current_irql = new_irql;
    g_last_error = 0;
    return (uint32_t)old_irql;
}

WASM_EXPORT uint32_t KeLowerIrql(BYTE new_irql) {
    ke_ensure_init();
    if (new_irql > g_current_irql) {
        g_last_error = (uint32_t)STATUS_INVALID_PARAMETER;
        return 0;
    }
    g_current_irql = new_irql;
    g_last_error = 0;
    return 1;
}

WASM_EXPORT uint32_t KeRaiseIrqlToDpcLevel(void) {
    ke_ensure_init();
    KIRQL old_irql = g_current_irql;
    if (g_current_irql < DISPATCH_LEVEL) {
        g_current_irql = DISPATCH_LEVEL;
    }
    g_last_error = 0;
    return (uint32_t)old_irql;
}

WASM_EXPORT uint32_t KeCanWaitAtIrql(BYTE irql, BYTE non_zero_timeout) {
    /*
     * NT 5.1 wait rule: KeWaitForSingleObject/MultipleObjects with a non-zero
     * timeout is only legal below DISPATCH_LEVEL (PASSIVE_LEVEL or APC_LEVEL).
     * At DISPATCH_LEVEL only a zero timeout (poll) is allowed.
     */
    if (irql > DISPATCH_LEVEL) {
        return 0;
    }
    if (non_zero_timeout && irql == DISPATCH_LEVEL) {
        return 0;
    }
    return 1;
}

WASM_EXPORT uint32_t KeCanPageFaultAtIrql(BYTE irql) {
    return (irql < DISPATCH_LEVEL) ? 1U : 0U;
}

WASM_EXPORT uint32_t KeCanAcquireSpinLockAtIrql(BYTE irql) {
    return (irql <= DISPATCH_LEVEL) ? 1U : 0U;
}

/* ================================================================
 * KTHREAD & 32-level priority ready bitmap exports
 * ================================================================ */

WASM_EXPORT uint32_t KeAllocThread(BYTE base_priority) {
    ke_ensure_init();
    if (base_priority >= MAXIMUM_PRIORITY) {
        return 0;
    }
    for (uint32_t i = 0; i < MAX_THREADS; i++) {
        if (!g_threads[i].InUse) {
            KE_THREAD *t = &g_threads[i];
            mem_zero(t, sizeof(KE_THREAD));
            t->InUse = TRUE;
            t->State = ThreadStateInitialized;
            t->BasePriority = base_priority;
            t->Priority = base_priority;
            InitializeListHead(&t->MutantListHead);
            return i + 1U;
        }
    }
    return 0;
}

WASM_EXPORT void KeSetCurrentThread(uint32_t thread_h) {
    ke_ensure_init();
    g_current_thread = thread_h;
    KE_THREAD *t = get_thread(thread_h);
    if (t) {
        if (t->State == ThreadStateReady && t->WaitListEntry.Flink != 0) {
            uint32_t prio = t->Priority;
            RemoveEntryList(&t->WaitListEntry);
            if (IsListEmpty(&g_ready_lists[prio])) {
                ClearMember(prio, g_ready_summary);
            }
        }
        t->State = ThreadStateRunning;
    }
}

WASM_EXPORT uint32_t KeGetCurrentThread(void) {
    ke_ensure_init();
    return g_current_thread;
}

WASM_EXPORT uint32_t KeGetPriorityThread(uint32_t thread_h) {
    KE_THREAD *t = get_thread(thread_h);
    return t ? (uint32_t)t->Priority : 0U;
}

WASM_EXPORT uint32_t KeSetPriorityThread(uint32_t thread_h, BYTE new_priority) {
    KE_THREAD *t = get_thread(thread_h);
    if (!t || new_priority >= MAXIMUM_PRIORITY) {
        return 0U;
    }
    uint32_t old_prio = t->Priority;
    if (old_prio != new_priority) {
        if (t->State == ThreadStateReady && t->WaitListEntry.Flink != 0) {
            RemoveEntryList(&t->WaitListEntry);
            if (IsListEmpty(&g_ready_lists[old_prio])) {
                ClearMember(old_prio, g_ready_summary);
            }
            t->Priority = new_priority;
            ki_ready_thread_internal(t, FALSE);
        } else {
            t->Priority = new_priority;
        }
    }
    return old_prio;
}

WASM_EXPORT uint32_t KeReadyThread(uint32_t thread_h) {
    KE_THREAD *t = get_thread(thread_h);
    if (!t) {
        return 0;
    }
    ki_ready_thread_internal(t, FALSE);
    return 1;
}

WASM_EXPORT uint32_t KeGetReadySummary(void) {
    ke_ensure_init();
    return g_ready_summary;
}

WASM_EXPORT int32_t KePickHighestPriority(void) {
    ke_ensure_init();
    if (g_ready_summary == 0) {
        return -1;
    }
    return (int32_t)find_highest_bit(g_ready_summary);
}

WASM_EXPORT uint32_t KeFindReadyThread(BYTE low_priority) {
    ke_ensure_init();
    if (low_priority >= MAXIMUM_PRIORITY) {
        return 0;
    }
    uint32_t mask = (~((1U << (uint32_t)low_priority) - 1U)) & g_ready_summary;
    if (mask == 0) {
        return 0;
    }
    uint32_t prio = find_highest_bit(mask);
    LIST_ENTRY *head = &g_ready_lists[prio];
    if (IsListEmpty(head)) {
        ClearMember(prio, g_ready_summary);
        return 0;
    }
    LIST_ENTRY *entry = RemoveHeadList(head);
    if (IsListEmpty(head)) {
        ClearMember(prio, g_ready_summary);
    }
    KE_THREAD *t = thread_from_ready_entry(entry);
    t->State = ThreadStateStandby;
    return thread_handle(t);
}

WASM_EXPORT uint32_t KeBoostPriorityThread(uint32_t thread_h, BYTE increment) {
    KE_THREAD *t = get_thread(thread_h);
    if (!t) {
        return 0;
    }
    ki_boost_priority_internal(t, (KPRIORITY)increment);
    return (uint32_t)t->Priority;
}

WASM_EXPORT void KeSetThreadAlerted(uint32_t thread_h, BYTE wait_mode, BYTE alerted) {
    KE_THREAD *t = get_thread(thread_h);
    if (t && wait_mode <= UserMode) {
        t->Alerted[wait_mode] = alerted ? TRUE : FALSE;
    }
}

WASM_EXPORT void KeSetThreadUserApcPending(uint32_t thread_h, BYTE pending) {
    KE_THREAD *t = get_thread(thread_h);
    if (t) {
        t->UserApcPending = pending ? TRUE : FALSE;
    }
}

WASM_EXPORT uint32_t KeGetThreadState(uint32_t thread_h) {
    KE_THREAD *t = get_thread(thread_h);
    return t ? (uint32_t)t->State : 0xFFFFFFFFU;
}

WASM_EXPORT NTSTATUS KeGetThreadWaitStatus(uint32_t thread_h) {
    KE_THREAD *t = get_thread(thread_h);
    return t ? t->WaitStatus : STATUS_INVALID_HANDLE;
}

WASM_EXPORT int32_t KeGetThreadApcDisable(uint32_t thread_h) {
    KE_THREAD *t = get_thread(thread_h);
    return t ? t->KernelApcDisable : 0;
}

/* ================================================================
 * KEVENT exports (base/ntos/ke/eventobj.c)
 * ================================================================ */

WASM_EXPORT uint32_t KeAllocEvent(void) {
    return alloc_obj_slot();
}

WASM_EXPORT void KeInitializeEvent(uint32_t event_h, BYTE type, BYTE state) {
    KE_DISP_OBJ *ev = get_obj(event_h);
    if (!ev) {
        return;
    }
    ev->Type = (type == SynchronizationEvent) ? EventSynchronizationObject : EventNotificationObject;
    ev->Size = 4; /* sizeof(KEVENT) / sizeof(LONG) */
    ev->SignalState = state ? 1 : 0;
    InitializeListHead(&ev->WaitListHead);
}

WASM_EXPORT void KeClearEvent(uint32_t event_h) {
    KE_DISP_OBJ *ev = get_obj(event_h);
    if (ev && (ev->Type == EventNotificationObject || ev->Type == EventSynchronizationObject)) {
        ev->SignalState = 0;
    }
}

WASM_EXPORT LONG KeReadStateEvent(uint32_t event_h) {
    KE_DISP_OBJ *ev = get_obj(event_h);
    if (!ev || (ev->Type != EventNotificationObject && ev->Type != EventSynchronizationObject)) {
        return 0;
    }
    return ev->SignalState;
}

WASM_EXPORT LONG KeResetEvent(uint32_t event_h) {
    KE_DISP_OBJ *ev = get_obj(event_h);
    if (!ev || (ev->Type != EventNotificationObject && ev->Type != EventSynchronizationObject)) {
        return 0;
    }
    LONG old_state = ev->SignalState;
    ev->SignalState = 0;
    return old_state;
}

WASM_EXPORT LONG KeSetEvent(uint32_t event_h, BYTE increment, BYTE wait) {
    KE_DISP_OBJ *ev = get_obj(event_h);
    if (!ev || (ev->Type != EventNotificationObject && ev->Type != EventSynchronizationObject)) {
        return 0;
    }
    if (g_current_irql > DISPATCH_LEVEL) {
        g_last_error = (uint32_t)STATUS_INVALID_PARAMETER;
        return ev->SignalState;
    }
    LONG old_state = ev->SignalState;
    if (IsListEmpty(&ev->WaitListHead)) {
        ev->SignalState = 1;
    } else {
        LIST_ENTRY *first = ev->WaitListHead.Flink;
        KE_WAIT_BLOCK *wb = wait_block_from_entry(first);
        if (ev->Type == EventNotificationObject || wb->WaitType != WaitAny) {
            ev->SignalState = 1;
            ki_wait_test(ev, (KPRIORITY)increment);
        } else {
            /* Fast direct unwait for SynchronizationEvent + WaitAny. */
            KE_THREAD *t = get_thread(wb->ThreadIdx);
            if (t) {
                ki_unwait_thread(t, (NTSTATUS)(STATUS_WAIT_0 + (NTSTATUS)wb->WaitKey), (KPRIORITY)increment);
            }
        }
    }
    if (wait) {
        KE_THREAD *cur = get_thread(g_current_thread);
        if (cur) {
            cur->WaitNext = TRUE;
            cur->WaitIrql = g_current_irql;
        }
    }
    g_last_error = 0;
    return old_state;
}

WASM_EXPORT LONG KePulseEvent(uint32_t event_h, BYTE increment, BYTE wait) {
    KE_DISP_OBJ *ev = get_obj(event_h);
    if (!ev || (ev->Type != EventNotificationObject && ev->Type != EventSynchronizationObject)) {
        return 0;
    }
    LONG old_state = ev->SignalState;
    if (old_state == 0 && !IsListEmpty(&ev->WaitListHead)) {
        ev->SignalState = 1;
        ki_wait_test(ev, (KPRIORITY)increment);
    }
    ev->SignalState = 0;
    if (wait) {
        KE_THREAD *cur = get_thread(g_current_thread);
        if (cur) {
            cur->WaitNext = TRUE;
            cur->WaitIrql = g_current_irql;
        }
    }
    return old_state;
}

/* ================================================================
 * KSEMAPHORE exports (base/ntos/ke/semphobj.c)
 * ================================================================ */

WASM_EXPORT uint32_t KeAllocSemaphore(void) {
    return alloc_obj_slot();
}

WASM_EXPORT void KeInitializeSemaphore(uint32_t sem_h, LONG count, LONG limit) {
    KE_DISP_OBJ *sem = get_obj(sem_h);
    if (!sem) {
        return;
    }
    sem->Type = SemaphoreObject;
    sem->Size = 5; /* sizeof(KSEMAPHORE) / sizeof(LONG) */
    sem->SignalState = count;
    sem->Limit = limit;
    InitializeListHead(&sem->WaitListHead);
}

WASM_EXPORT LONG KeReadStateSemaphore(uint32_t sem_h) {
    KE_DISP_OBJ *sem = get_obj(sem_h);
    if (!sem || sem->Type != SemaphoreObject) {
        return 0;
    }
    return sem->SignalState;
}

WASM_EXPORT LONG KeGetSemaphoreLimit(uint32_t sem_h) {
    KE_DISP_OBJ *sem = get_obj(sem_h);
    if (!sem || sem->Type != SemaphoreObject) {
        return 0;
    }
    return sem->Limit;
}

WASM_EXPORT LONG KeReleaseSemaphore(uint32_t sem_h, BYTE increment, LONG adjustment, BYTE wait) {
    KE_DISP_OBJ *sem = get_obj(sem_h);
    if (!sem || sem->Type != SemaphoreObject) {
        g_last_error = (uint32_t)STATUS_INVALID_HANDLE;
        return 0;
    }
    if (g_current_irql > DISPATCH_LEVEL) {
        g_last_error = (uint32_t)STATUS_INVALID_PARAMETER;
        return sem->SignalState;
    }
    LONG old_state = sem->SignalState;
    LONG new_state = old_state + adjustment;
    if (new_state > sem->Limit || new_state < old_state) {
        g_last_error = (uint32_t)STATUS_SEMAPHORE_LIMIT_EXCEEDED;
        return old_state;
    }
    sem->SignalState = new_state;
    if (old_state == 0 && !IsListEmpty(&sem->WaitListHead)) {
        ki_wait_test(sem, (KPRIORITY)increment);
    }
    if (wait) {
        KE_THREAD *cur = get_thread(g_current_thread);
        if (cur) {
            cur->WaitNext = TRUE;
            cur->WaitIrql = g_current_irql;
        }
    }
    g_last_error = 0;
    return old_state;
}

/* ================================================================
 * KMUTANT / KMUTEX exports (base/ntos/ke/mutntobj.c)
 * ================================================================ */

WASM_EXPORT uint32_t KeAllocMutant(void) {
    return alloc_obj_slot();
}

WASM_EXPORT void KeInitializeMutant(uint32_t mutant_h, BYTE initial_owner) {
    KE_DISP_OBJ *m = get_obj(mutant_h);
    if (!m) {
        return;
    }
    m->Type = MutantObject;
    m->Size = 8; /* sizeof(KMUTANT) / sizeof(LONG) */
    m->Abandoned = FALSE;
    m->ApcDisable = 0;
    InitializeListHead(&m->WaitListHead);
    if (initial_owner && g_current_thread != 0) {
        KE_THREAD *t = get_thread(g_current_thread);
        m->SignalState = 0;
        m->OwnerThread = g_current_thread;
        if (t) {
            InsertHeadList(t->MutantListHead.Blink, &m->MutantListEntry);
        }
    } else {
        m->SignalState = 1;
        m->OwnerThread = 0;
    }
}

WASM_EXPORT void KeInitializeMutex(uint32_t mutex_h, uint32_t level) {
    (void)level;
    KE_DISP_OBJ *m = get_obj(mutex_h);
    if (!m) {
        return;
    }
    m->Type = MutantObject;
    m->Size = 8;
    m->SignalState = 1;
    m->OwnerThread = 0;
    m->Abandoned = FALSE;
    m->ApcDisable = 1; /* distinguishes mutex from mutant */
    InitializeListHead(&m->WaitListHead);
}

WASM_EXPORT LONG KeReadStateMutant(uint32_t mutant_h) {
    KE_DISP_OBJ *m = get_obj(mutant_h);
    if (!m || m->Type != MutantObject) {
        return 0;
    }
    return m->SignalState;
}

WASM_EXPORT uint32_t KeGetMutantOwner(uint32_t mutant_h) {
    KE_DISP_OBJ *m = get_obj(mutant_h);
    if (!m || m->Type != MutantObject) {
        return 0;
    }
    return m->OwnerThread;
}

WASM_EXPORT uint32_t KeIsMutantAbandoned(uint32_t mutant_h) {
    KE_DISP_OBJ *m = get_obj(mutant_h);
    if (!m || m->Type != MutantObject) {
        return 0;
    }
    return (uint32_t)m->Abandoned;
}

WASM_EXPORT uint32_t KeGetMutantApcDisable(uint32_t mutant_h) {
    KE_DISP_OBJ *m = get_obj(mutant_h);
    if (!m || m->Type != MutantObject) {
        return 0;
    }
    return (uint32_t)m->ApcDisable;
}

WASM_EXPORT LONG KeReleaseMutant(uint32_t mutant_h, BYTE increment, BYTE abandoned, BYTE wait) {
    KE_DISP_OBJ *m = get_obj(mutant_h);
    if (!m || m->Type != MutantObject) {
        g_last_error = (uint32_t)STATUS_INVALID_HANDLE;
        return 0;
    }
    if (g_current_irql > DISPATCH_LEVEL) {
        g_last_error = (uint32_t)STATUS_INVALID_PARAMETER;
        return m->SignalState;
    }
    LONG old_state = m->SignalState;
    KE_THREAD *cur = get_thread(g_current_thread);
    if (abandoned) {
        m->SignalState = 1;
        m->Abandoned = TRUE;
    } else {
        if (m->OwnerThread != g_current_thread) {
            g_last_error = m->Abandoned
                ? (uint32_t)STATUS_ABANDONED
                : (uint32_t)STATUS_MUTANT_NOT_OWNED;
            return old_state;
        }
        m->SignalState += 1;
    }

    if (m->SignalState == 1) {
        if (old_state <= 0) {
            if (m->MutantListEntry.Flink != 0) {
                RemoveEntryList(&m->MutantListEntry);
            }
            if (cur) {
                cur->KernelApcDisable += (int32_t)m->ApcDisable;
                if (cur->KernelApcDisable == 0) {
                    cur->KernelApcPending = TRUE;
                }
            }
        }
        m->OwnerThread = 0;
        if (!IsListEmpty(&m->WaitListHead)) {
            ki_wait_test(m, (KPRIORITY)increment);
        }
    }

    if (wait && cur) {
        cur->WaitNext = TRUE;
        cur->WaitIrql = g_current_irql;
    }
    g_last_error = 0;
    return old_state;
}

WASM_EXPORT LONG KeReleaseMutex(uint32_t mutex_h, BYTE wait) {
    return KeReleaseMutant(mutex_h, 1, FALSE, wait);
}

WASM_EXPORT uint32_t KeAbandonThreadMutants(uint32_t thread_h) {
    /* Mirrors KiRundownThread mutant abandonment when a thread terminates. */
    KE_THREAD *t = get_thread(thread_h);
    if (!t) {
        return 0;
    }
    uint32_t count = 0;
    uint32_t saved_cur = g_current_thread;
    g_current_thread = thread_h;
    while (!IsListEmpty(&t->MutantListHead)) {
        LIST_ENTRY *e = t->MutantListHead.Flink;
        KE_DISP_OBJ *m = obj_from_wait_list_entry(e);
        KeReleaseMutant(obj_handle(m), 0, TRUE, FALSE);
        count++;
    }
    g_current_thread = saved_cur;
    return count;
}

/* ================================================================
 * KTIMER exports (base/ntos/ke/timerobj.c)
 * ================================================================ */

WASM_EXPORT uint32_t KeAllocTimer(void) {
    return alloc_obj_slot();
}

WASM_EXPORT void KeInitializeTimerEx(uint32_t timer_h, BYTE type) {
    KE_DISP_OBJ *tm = get_obj(timer_h);
    if (!tm) {
        return;
    }
    tm->Type = (BYTE)(TimerNotificationObject + ((type == SynchronizationTimer) ? 1U : 0U));
    tm->Inserted = FALSE;
    tm->Size = 10; /* sizeof(KTIMER) / sizeof(LONG) */
    tm->SignalState = 0;
    tm->DueTime = 0;
    tm->Period = 0;
    tm->DpcHandle = 0;
    InitializeListHead(&tm->WaitListHead);
    tm->TimerListEntry.Flink = 0;
    tm->TimerListEntry.Blink = 0;
}

WASM_EXPORT void KeInitializeTimer(uint32_t timer_h) {
    KeInitializeTimerEx(timer_h, NotificationTimer);
}

WASM_EXPORT void KeClearTimer(uint32_t timer_h) {
    KE_DISP_OBJ *tm = get_obj(timer_h);
    if (tm && (tm->Type == TimerNotificationObject || tm->Type == TimerSynchronizationObject)) {
        tm->SignalState = 0;
    }
}

WASM_EXPORT uint32_t KeReadStateTimer(uint32_t timer_h) {
    KE_DISP_OBJ *tm = get_obj(timer_h);
    if (!tm || (tm->Type != TimerNotificationObject && tm->Type != TimerSynchronizationObject)) {
        return 0;
    }
    return (tm->SignalState != 0) ? 1U : 0U;
}

WASM_EXPORT uint32_t KeGetTimerInserted(uint32_t timer_h) {
    KE_DISP_OBJ *tm = get_obj(timer_h);
    return tm ? (uint32_t)tm->Inserted : 0U;
}

WASM_EXPORT uint32_t KeGetTimerDueTimeLow(uint32_t timer_h) {
    KE_DISP_OBJ *tm = get_obj(timer_h);
    return tm ? (uint32_t)(tm->DueTime & 0xFFFFFFFFU) : 0U;
}

WASM_EXPORT uint32_t KeGetTimerDueTimeHigh(uint32_t timer_h) {
    KE_DISP_OBJ *tm = get_obj(timer_h);
    return tm ? (uint32_t)(tm->DueTime >> 32) : 0U;
}

WASM_EXPORT uint32_t KeGetTimerPeriod(uint32_t timer_h) {
    KE_DISP_OBJ *tm = get_obj(timer_h);
    return tm ? tm->Period : 0U;
}

WASM_EXPORT uint32_t KeCancelTimer(uint32_t timer_h) {
    KE_DISP_OBJ *tm = get_obj(timer_h);
    if (!tm || (tm->Type != TimerNotificationObject && tm->Type != TimerSynchronizationObject)) {
        return 0;
    }
    BOOLEAN was_inserted = tm->Inserted;
    if (was_inserted) {
        ki_remove_timer(tm);
    }
    return (uint32_t)was_inserted;
}

WASM_EXPORT uint32_t KeSetTimerEx(uint32_t timer_h, int32_t due_time, uint32_t period, uint32_t dpc_h) {
    /*
     * due_time < 0 is relative (ticks from now); due_time >= 0 is absolute tick time.
     * Returns TRUE if timer was already inserted before this call.
     */
    KE_DISP_OBJ *tm = get_obj(timer_h);
    if (!tm || (tm->Type != TimerNotificationObject && tm->Type != TimerSynchronizationObject)) {
        g_last_error = (uint32_t)STATUS_INVALID_HANDLE;
        return 0;
    }
    BOOLEAN was_inserted = tm->Inserted;
    if (was_inserted) {
        ki_remove_timer(tm);
    }

    tm->SignalState = 0;
    tm->DpcHandle = dpc_h;
    tm->Period = period;

    uint64_t abs_due;
    if (due_time < 0) {
        abs_due = g_tick_count + (uint64_t)(-(int64_t)due_time);
    } else {
        abs_due = (uint64_t)due_time;
    }
    tm->DueTime = abs_due;

    if (abs_due <= g_tick_count) {
        /* Already expired: signal immediately, wake waiters, queue DPC, re-arm if periodic. */
        tm->SignalState = 1;
        if (!IsListEmpty(&tm->WaitListHead)) {
            ki_wait_test(tm, TIMER_EXPIRE_INCREMENT);
        }
        if (dpc_h != 0) {
            KE_DPC *dpc = get_dpc(dpc_h);
            if (dpc) {
                ki_insert_dpc_internal(dpc, (uint32_t)(g_tick_count & 0xFFFFFFFFU), (uint32_t)(g_tick_count >> 32));
            }
        }
        if (period != 0) {
            tm->DueTime = g_tick_count + (uint64_t)period;
            ki_insert_timer_sorted(tm);
        }
    } else {
        ki_insert_timer_sorted(tm);
    }

    g_last_error = 0;
    return (uint32_t)was_inserted;
}

WASM_EXPORT uint32_t KeSetTimer(uint32_t timer_h, int32_t due_time, uint32_t dpc_h) {
    return KeSetTimerEx(timer_h, due_time, 0, dpc_h);
}

WASM_EXPORT uint32_t KeGetTickCount(void) {
    ke_ensure_init();
    return (uint32_t)(g_tick_count & 0xFFFFFFFFU);
}

WASM_EXPORT uint32_t KeTickClock(uint32_t ticks) {
    /*
     * Advance tick counter by `ticks`, expire all due timers in DueTime order,
     * signal them, wake waiting threads, queue associated DPCs, and re-insert
     * periodic timers. Returns the number of timer expirations processed.
     */
    ke_ensure_init();
    g_tick_count += (uint64_t)ticks;
    uint32_t expired = 0;
    while (!IsListEmpty(&g_timer_list) && expired < 256U) {
        KE_DISP_OBJ *tm = obj_from_timer_list_entry(g_timer_list.Flink);
        if (tm->DueTime > g_tick_count) {
            break;
        }
        ki_remove_timer(tm);
        tm->SignalState = 1;
        expired++;

        if (!IsListEmpty(&tm->WaitListHead)) {
            ki_wait_test(tm, TIMER_EXPIRE_INCREMENT);
        }
        if (tm->DpcHandle != 0) {
            KE_DPC *dpc = get_dpc(tm->DpcHandle);
            if (dpc) {
                ki_insert_dpc_internal(dpc, (uint32_t)(g_tick_count & 0xFFFFFFFFU), (uint32_t)(g_tick_count >> 32));
            }
        }
        if (tm->Period != 0) {
            tm->DueTime = tm->DueTime + (uint64_t)tm->Period;
            if (tm->DueTime < g_tick_count) {
                tm->DueTime = g_tick_count + (uint64_t)tm->Period;
            }
            ki_insert_timer_sorted(tm);
        }
    }
    return expired;
}

/* ================================================================
 * KDPC exports (base/ntos/ke/dpcobj.c)
 * ================================================================ */

WASM_EXPORT uint32_t KeAllocDpc(void) {
    ke_ensure_init();
    for (uint32_t i = 0; i < MAX_DPCS; i++) {
        if (!g_dpcs[i].InUse) {
            mem_zero(&g_dpcs[i], sizeof(KE_DPC));
            g_dpcs[i].InUse = TRUE;
            return i + 1U;
        }
    }
    return 0;
}

WASM_EXPORT void KeInitializeDpc(uint32_t dpc_h, uint32_t deferred_routine, uint32_t deferred_context) {
    KE_DPC *d = get_dpc(dpc_h);
    if (!d) {
        return;
    }
    d->Type = DpcObject;
    d->Number = 0;
    d->Importance = MediumImportance;
    d->Inserted = FALSE;
    d->DeferredRoutine = deferred_routine;
    d->DeferredContext = deferred_context;
    d->SystemArgument1 = 0;
    d->SystemArgument2 = 0;
    d->DpcListEntry.Flink = 0;
    d->DpcListEntry.Blink = 0;
}

WASM_EXPORT void KeSetImportanceDpc(uint32_t dpc_h, BYTE importance) {
    KE_DPC *d = get_dpc(dpc_h);
    if (d && importance <= HighImportance) {
        d->Importance = importance;
    }
}

WASM_EXPORT void KeSetTargetProcessorDpc(uint32_t dpc_h, BYTE number) {
    KE_DPC *d = get_dpc(dpc_h);
    if (d) {
        d->Number = (BYTE)(32U + number); /* biased by MAXIMUM_PROCESSORS */
    }
}

WASM_EXPORT uint32_t KeInsertQueueDpc(uint32_t dpc_h, uint32_t sys_arg1, uint32_t sys_arg2) {
    KE_DPC *d = get_dpc(dpc_h);
    if (!d || d->Type != DpcObject) {
        return 0;
    }
    return (uint32_t)ki_insert_dpc_internal(d, sys_arg1, sys_arg2);
}

WASM_EXPORT uint32_t KeRemoveQueueDpc(uint32_t dpc_h) {
    KE_DPC *d = get_dpc(dpc_h);
    if (!d || d->Type != DpcObject || !d->Inserted) {
        return 0;
    }
    RemoveEntryList(&d->DpcListEntry);
    d->Inserted = FALSE;
    if (g_dpc_queue_depth > 0) {
        g_dpc_queue_depth -= 1U;
    }
    return 1;
}

WASM_EXPORT uint32_t KeDispatchNextDpc(void) {
    ke_ensure_init();
    if (IsListEmpty(&g_dpc_list)) {
        g_dpc_interrupt_requested = FALSE;
        return 0;
    }
    LIST_ENTRY *e = RemoveHeadList(&g_dpc_list);
    KE_DPC *d = dpc_from_list_entry(e);
    d->Inserted = FALSE;
    if (g_dpc_queue_depth > 0) {
        g_dpc_queue_depth -= 1U;
    }
    g_dpc_routine_active = TRUE;
    g_last_dpc_handle = dpc_handle(d);
    g_last_dpc_routine = d->DeferredRoutine;
    g_last_dpc_context = d->DeferredContext;
    g_last_dpc_arg1 = d->SystemArgument1;
    g_last_dpc_arg2 = d->SystemArgument2;
    g_dpc_routine_active = FALSE;
    if (IsListEmpty(&g_dpc_list)) {
        g_dpc_interrupt_requested = FALSE;
    }
    return g_last_dpc_handle;
}

WASM_EXPORT uint32_t KeFlushQueuedDpcs(void) {
    uint32_t dispatched = 0;
    while (KeDispatchNextDpc() != 0) {
        dispatched++;
    }
    return dispatched;
}

WASM_EXPORT uint32_t KeGetDpcQueueDepth(void) {
    ke_ensure_init();
    return g_dpc_queue_depth;
}

WASM_EXPORT uint32_t KeGetDpcCount(void) {
    ke_ensure_init();
    return g_dpc_count;
}

WASM_EXPORT uint32_t KeIsDpcInserted(uint32_t dpc_h) {
    KE_DPC *d = get_dpc(dpc_h);
    return d ? (uint32_t)d->Inserted : 0U;
}

WASM_EXPORT uint32_t KeGetDpcInterruptRequested(void) {
    ke_ensure_init();
    return (uint32_t)g_dpc_interrupt_requested;
}

WASM_EXPORT uint32_t KeGetLastDpcRoutine(void) { return g_last_dpc_routine; }
WASM_EXPORT uint32_t KeGetLastDpcContext(void) { return g_last_dpc_context; }
WASM_EXPORT uint32_t KeGetLastDpcArg1(void)    { return g_last_dpc_arg1; }
WASM_EXPORT uint32_t KeGetLastDpcArg2(void)    { return g_last_dpc_arg2; }

/* ================================================================
 * KeWaitForSingleObject & KeWaitForMultipleObjects
 * (base/ntos/ke/wait.c, base/ntos/ke/waitsup.c)
 * ================================================================ */

static NTSTATUS ki_check_alert(KE_THREAD *t, BYTE wait_mode, BYTE alertable) {
    if (!t) {
        return STATUS_SUCCESS;
    }
    if (alertable) {
        if (t->Alerted[wait_mode]) {
            t->Alerted[wait_mode] = FALSE;
            return STATUS_ALERTED;
        }
        if (wait_mode != KernelMode && t->UserApcPending) {
            return STATUS_USER_APC;
        }
        if (t->Alerted[KernelMode]) {
            t->Alerted[KernelMode] = FALSE;
            return STATUS_ALERTED;
        }
    } else if (wait_mode != KernelMode && t->UserApcPending) {
        return STATUS_USER_APC;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS KeWaitForSingleObject(
    uint32_t obj_h,
    BYTE wait_mode,
    BYTE alertable,
    BYTE has_timeout,
    uint32_t timeout_ticks
) {
    KE_DISP_OBJ *obj = get_obj(obj_h);
    if (!obj) {
        return STATUS_INVALID_HANDLE;
    }
    if (!KeCanWaitAtIrql(g_current_irql, (BYTE)(has_timeout && timeout_ticks != 0))) {
        return STATUS_INVALID_PARAMETER;
    }

    KE_THREAD *t = get_thread(g_current_thread);
    NTSTATUS alert = ki_check_alert(t, wait_mode, alertable);
    if (alert != STATUS_SUCCESS) {
        return alert;
    }

    if (ki_can_satisfy_object(obj, g_current_thread)) {
        BOOLEAN abandoned = ki_satisfy_object(obj, t);
        return abandoned ? STATUS_ABANDONED_WAIT_0 : STATUS_WAIT_0;
    }

    if (has_timeout && timeout_ticks == 0) {
        return STATUS_TIMEOUT;
    }

    if (t) {
        /* Enqueue thread onto object's WaitListHead. */
        ki_unlink_thread_wait_blocks(t);
        KE_WAIT_BLOCK *wb = &t->WaitBlocks[0];
        wb->ThreadIdx = g_current_thread;
        wb->ObjectIdx = obj_h;
        wb->NextIndex = 0;
        wb->WaitKey = 0;
        wb->WaitType = WaitAny;
        wb->InUse = TRUE;
        t->WaitBlockCount = 1;
        t->Alertable = alertable;
        t->WaitMode = wait_mode;
        t->State = ThreadStateWaiting;
        t->WaitStatus = STATUS_PENDING;
        InsertTailList(&obj->WaitListHead, &wb->WaitListEntry);
    }

    return STATUS_PENDING;
}

WASM_EXPORT NTSTATUS KeWaitForMultipleObjects(
    uint32_t count,
    uint32_t handles_ptr,
    BYTE wait_type,
    BYTE wait_mode,
    BYTE alertable,
    BYTE has_timeout,
    uint32_t timeout_ticks
) {
    ke_ensure_init();
    if (count == 0 || count > MAX_WAIT_OBJECTS || handles_ptr == 0) {
        return STATUS_INVALID_PARAMETER;
    }
    if (wait_type != WaitAll && wait_type != WaitAny) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!KeCanWaitAtIrql(g_current_irql, (BYTE)(has_timeout && timeout_ticks != 0))) {
        return STATUS_INVALID_PARAMETER;
    }

    const uint32_t *handles = (const uint32_t *)(uintptr_t)handles_ptr;
    for (uint32_t i = 0; i < count; i++) {
        if (!get_obj(handles[i])) {
            return STATUS_INVALID_HANDLE;
        }
    }

    KE_THREAD *t = get_thread(g_current_thread);
    NTSTATUS alert = ki_check_alert(t, wait_mode, alertable);
    if (alert != STATUS_SUCCESS) {
        return alert;
    }

    if (wait_type == WaitAny) {
        for (uint32_t i = 0; i < count; i++) {
            KE_DISP_OBJ *obj = get_obj(handles[i]);
            if (ki_can_satisfy_object(obj, g_current_thread)) {
                BOOLEAN abandoned = ki_satisfy_object(obj, t);
                return abandoned
                    ? (NTSTATUS)(STATUS_ABANDONED_WAIT_0 + (NTSTATUS)i)
                    : (NTSTATUS)(STATUS_WAIT_0 + (NTSTATUS)i);
            }
        }
    } else {
        /* WaitAll: check all before mutating any. */
        BOOLEAN all_ready = TRUE;
        for (uint32_t i = 0; i < count; i++) {
            KE_DISP_OBJ *obj = get_obj(handles[i]);
            if (!ki_can_satisfy_object(obj, g_current_thread)) {
                all_ready = FALSE;
                break;
            }
        }
        if (all_ready) {
            BOOLEAN any_abandoned = FALSE;
            for (uint32_t i = 0; i < count; i++) {
                KE_DISP_OBJ *obj = get_obj(handles[i]);
                if (ki_satisfy_object(obj, t)) {
                    any_abandoned = TRUE;
                }
            }
            return any_abandoned ? STATUS_ABANDONED_WAIT_0 : STATUS_WAIT_0;
        }
    }

    if (has_timeout && timeout_ticks == 0) {
        return STATUS_TIMEOUT;
    }

    if (t) {
        ki_unlink_thread_wait_blocks(t);
        t->WaitBlockCount = (BYTE)count;
        t->Alertable = alertable;
        t->WaitMode = wait_mode;
        t->State = ThreadStateWaiting;
        t->WaitStatus = STATUS_PENDING;
        for (uint32_t i = 0; i < count; i++) {
            KE_DISP_OBJ *obj = get_obj(handles[i]);
            KE_WAIT_BLOCK *wb = &t->WaitBlocks[i];
            wb->ThreadIdx = g_current_thread;
            wb->ObjectIdx = handles[i];
            wb->NextIndex = (i + 1U < count) ? (i + 1U) : 0U;
            wb->WaitKey = i;
            wb->WaitType = wait_type;
            wb->InUse = TRUE;
            InsertTailList(&obj->WaitListHead, &wb->WaitListEntry);
        }
    }

    return STATUS_PENDING;
}
