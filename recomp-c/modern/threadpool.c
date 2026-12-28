/*
 * Modern Windows api-ms-win-core-threadpool core routines ported to standalone
 * C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows Vista+ SDK threadpoolapiset.h, winnt.h, and winerror.h:
 *     PTP_POOL, PTP_WORK, PTP_TIMER, PTP_CLEANUP_GROUP, PTP_CALLBACK_INSTANCE,
 *     TP_CALLBACK_PRIORITY (High=0, Normal=1, Low=2),
 *     CreateThreadpool, CloseThreadpool,
 *     SetThreadpoolThreadMinimum, SetThreadpoolThreadMaximum,
 *     QueryThreadpoolStackInformation, SetThreadpoolStackInformation,
 *     CreateThreadpoolWork, SubmitThreadpoolWork, TrySubmitThreadpoolCallback,
 *     WaitForThreadpoolWorkCallbacks, CloseThreadpoolWork,
 *     CreateThreadpoolTimer, SetThreadpoolTimer, SetThreadpoolTimerEx,
 *     IsThreadpoolTimerSet, WaitForThreadpoolTimerCallbacks,
 *     CloseThreadpoolTimer,
 *     CreateThreadpoolCleanupGroup, CloseThreadpoolCleanupGroupMembers,
 *     CloseThreadpoolCleanupGroup,
 *     CallbackMayRunLong,
 *     ERROR_SUCCESS, ERROR_INVALID_HANDLE, ERROR_OUTOFMEMORY,
 *     ERROR_INVALID_PARAMETER, ERROR_INVALID_STATE.
 *
 * Notes on standalone behavior:
 *   - Static pools only (no heap, no OS imports, no threads).
 *   - Hashed circular timer wheel (64 slots, 16 ms tick resolution) for
 *     deterministic due-time expiration and periodic re-arming.
 *   - Three-priority FIFO ready queue (High, Normal, Low) with deterministic
 *     step/dispatch runner for JS/wasm host callback invocation.
 *   - Every 8-bit parameter exposed to JS wasm uses BYTE (uint8_t).
 *   - Zero imports. Zero warnings under -Wall -Wextra -Werror. Plain ASCII.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t ULONGLONG;

typedef uint32_t PTP_POOL;
typedef uint32_t PTP_CLEANUP_GROUP;
typedef uint32_t PTP_WORK;
typedef uint32_t PTP_TIMER;
typedef uint32_t PTP_CALLBACK_INSTANCE;

#define TRUE  1
#define FALSE 0

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS           ((DWORD)0u)
#define ERROR_INVALID_HANDLE    ((DWORD)6u)
#define ERROR_OUTOFMEMORY       ((DWORD)14u)
#define ERROR_INVALID_PARAMETER ((DWORD)87u)
#define ERROR_INVALID_STATE     ((DWORD)5023u)

/* ---- Thread pool constants (winnt.h / threadpoolapiset.h) ---- */

#define TP_CALLBACK_PRIORITY_HIGH   ((BYTE)0u)
#define TP_CALLBACK_PRIORITY_NORMAL ((BYTE)1u)
#define TP_CALLBACK_PRIORITY_LOW    ((BYTE)2u)
#define TP_PRIORITY_COUNT           3u

#define TP_DISPATCH_NONE            ((DWORD)0u)
#define TP_DISPATCH_WORK            ((DWORD)1u)
#define TP_DISPATCH_TIMER           ((DWORD)2u)
#define TP_DISPATCH_SIMPLE          ((DWORD)3u)

#define TP_DISPATCH_FLAG_CANCELED   ((DWORD)1u)
#define TP_DISPATCH_FLAG_LONGRUN    ((DWORD)2u)

#define TP_DEFAULT_THREAD_MIN       ((DWORD)1u)
#define TP_DEFAULT_THREAD_MAX       ((DWORD)500u)
#define TP_DEFAULT_STACK_RESERVE    ((DWORD)(1024u * 1024u))
#define TP_DEFAULT_STACK_COMMIT     ((DWORD)(64u * 1024u))

/* ---- Handle encoding: [31:28]=kind, [27:8]=generation, [7:0]=index+1 ---- */

#define TP_KIND_POOL   1u
#define TP_KIND_GROUP  2u
#define TP_KIND_WORK   3u
#define TP_KIND_TIMER  4u

#define TP_GEN_MASK    0xFFFFFu
#define TP_IDX_MASK    0xFFu

/* ---- Static pool capacities ---- */

#define TP_MAX_POOLS          8u
#define TP_MAX_GROUPS         16u
#define TP_MAX_WORKS          64u
#define TP_MAX_TIMERS         64u
#define TP_QUEUE_CAP          128u
#define TP_WHEEL_SLOTS        64u
#define TP_WHEEL_MASK         (TP_WHEEL_SLOTS - 1u)
#define TP_WHEEL_TICK_MS      16ULL

/* Sentinel for intrusive timer wheel links. */
#define TP_NO_LINK            0xFFu

/* ---- Internal records ---- */

typedef struct {
    BYTE     in_use;
    BYTE     is_default;
    WORD     pad0;
    uint32_t gen;
    DWORD    thread_min;
    DWORD    thread_max;
    DWORD    stack_reserve;
    DWORD    stack_commit;
    DWORD    submitted;
    DWORD    dispatched;
} TpPoolSlot;

typedef struct {
    BYTE     in_use;
    BYTE     pad0[3];
    uint32_t gen;
    DWORD    member_count;
    DWORD    last_cleanup_ctx;
    DWORD    cancel_count;
} TpGroupSlot;

typedef struct {
    BYTE     in_use;
    BYTE     priority;
    BYTE     pad0[2];
    uint32_t gen;
    PTP_POOL pool;
    PTP_CLEANUP_GROUP group;
    DWORD    callback_fn;
    DWORD    context;
    DWORD    pending;
    DWORD    completed;
    DWORD    canceled;
} TpWorkSlot;

typedef struct {
    BYTE      in_use;
    BYTE      priority;
    BYTE      armed;
    BYTE      wheel_slot;
    uint32_t  gen;
    PTP_POOL  pool;
    PTP_CLEANUP_GROUP group;
    DWORD     callback_fn;
    DWORD     context;
    ULONGLONG due_time_ms;
    DWORD     period_ms;
    DWORD     window_ms;
    DWORD     pending;
    DWORD     fire_count;
    DWORD     completed;
    DWORD     canceled;
    BYTE      prev_idx;
    BYTE      next_idx;
    BYTE      pad0[2];
} TpTimerSlot;

typedef struct {
    BYTE      valid;
    BYTE      priority;
    BYTE      kind;
    BYTE      canceled;
    PTP_POOL  pool;
    PTP_CLEANUP_GROUP group;
    DWORD     handle;
    DWORD     callback_fn;
    DWORD     context;
    ULONGLONG due_time_ms;
    DWORD     flags;
} TpQueueItem;

typedef struct {
    BYTE        initialized;
    BYTE        has_active_dispatch;
    BYTE        pad0[2];
    DWORD       last_error;
    ULONGLONG   clock_ms;
    ULONGLONG   last_wheel_tick;
    DWORD       last_cleanup_ctx;
    DWORD       total_submitted;
    DWORD       total_dispatched;
    DWORD       total_canceled;
    DWORD       total_timer_fires;
    PTP_POOL    default_pool;

    TpPoolSlot  pools[TP_MAX_POOLS];
    TpGroupSlot groups[TP_MAX_GROUPS];
    TpWorkSlot  works[TP_MAX_WORKS];
    TpTimerSlot timers[TP_MAX_TIMERS];

    /* Intrusive doubly-linked timer wheel slot heads (index or TP_NO_LINK). */
    BYTE        wheel_heads[TP_WHEEL_SLOTS];

    /* Three-priority FIFO ring buffers. */
    TpQueueItem queues[TP_PRIORITY_COUNT][TP_QUEUE_CAP];
    DWORD       q_head[TP_PRIORITY_COUNT];
    DWORD       q_tail[TP_PRIORITY_COUNT];
    DWORD       q_count[TP_PRIORITY_COUNT];

    /* Active or most recently stepped dispatch record. */
    TpQueueItem active_dispatch;
    uint32_t    active_instance_id;
} TpState;

static TpState g_tp;

/* ---- Internal helpers ---- */

INTERNAL uint32_t tp_make_handle(uint32_t kind, uint32_t gen, uint32_t idx) {
    return ((kind & 0xFu) << 28) | ((gen & TP_GEN_MASK) << 8) | ((idx + 1u) & TP_IDX_MASK);
}

INTERNAL BOOL tp_decode_handle(uint32_t h, uint32_t expected_kind, uint32_t max_count,
                               uint32_t *out_idx, uint32_t *out_gen) {
    uint32_t kind;
    uint32_t raw_idx;
    if (h == 0u) {
        return FALSE;
    }
    kind = (h >> 28) & 0xFu;
    if (kind != expected_kind) {
        return FALSE;
    }
    raw_idx = h & TP_IDX_MASK;
    if (raw_idx == 0u || raw_idx > max_count) {
        return FALSE;
    }
    *out_idx = raw_idx - 1u;
    *out_gen = (h >> 8) & TP_GEN_MASK;
    return TRUE;
}

INTERNAL void tp_zero_bytes(void *ptr, size_t len) {
    BYTE *p = (BYTE *)ptr;
    size_t i;
    for (i = 0u; i < len; ++i) {
        p[i] = 0u;
    }
}

INTERNAL void tp_ensure_init(void) {
    uint32_t i;
    if (g_tp.initialized) {
        return;
    }
    tp_zero_bytes(&g_tp, sizeof(g_tp));
    for (i = 0u; i < TP_WHEEL_SLOTS; ++i) {
        g_tp.wheel_heads[i] = TP_NO_LINK;
    }
    /* Reserve slot 0 as the process default thread pool. */
    g_tp.pools[0].in_use = 1u;
    g_tp.pools[0].is_default = 1u;
    g_tp.pools[0].gen = 1u;
    g_tp.pools[0].thread_min = TP_DEFAULT_THREAD_MIN;
    g_tp.pools[0].thread_max = TP_DEFAULT_THREAD_MAX;
    g_tp.pools[0].stack_reserve = TP_DEFAULT_STACK_RESERVE;
    g_tp.pools[0].stack_commit = TP_DEFAULT_STACK_COMMIT;
    g_tp.default_pool = tp_make_handle(TP_KIND_POOL, 1u, 0u);
    g_tp.active_instance_id = 1u;
    g_tp.initialized = 1u;
}

INTERNAL TpPoolSlot *tp_resolve_pool(PTP_POOL h, PTP_POOL *out_canon) {
    uint32_t idx = 0u;
    uint32_t gen = 0u;
    PTP_POOL target = (h == 0u) ? g_tp.default_pool : h;
    if (!tp_decode_handle(target, TP_KIND_POOL, TP_MAX_POOLS, &idx, &gen)) {
        return NULL;
    }
    if (!g_tp.pools[idx].in_use || g_tp.pools[idx].gen != gen) {
        return NULL;
    }
    if (out_canon != NULL) {
        *out_canon = target;
    }
    return &g_tp.pools[idx];
}

INTERNAL TpGroupSlot *tp_resolve_group(PTP_CLEANUP_GROUP h) {
    uint32_t idx = 0u;
    uint32_t gen = 0u;
    if (!tp_decode_handle(h, TP_KIND_GROUP, TP_MAX_GROUPS, &idx, &gen)) {
        return NULL;
    }
    if (!g_tp.groups[idx].in_use || g_tp.groups[idx].gen != gen) {
        return NULL;
    }
    return &g_tp.groups[idx];
}

INTERNAL TpWorkSlot *tp_resolve_work(PTP_WORK h, uint32_t *out_idx) {
    uint32_t idx = 0u;
    uint32_t gen = 0u;
    if (!tp_decode_handle(h, TP_KIND_WORK, TP_MAX_WORKS, &idx, &gen)) {
        return NULL;
    }
    if (!g_tp.works[idx].in_use || g_tp.works[idx].gen != gen) {
        return NULL;
    }
    if (out_idx != NULL) {
        *out_idx = idx;
    }
    return &g_tp.works[idx];
}

INTERNAL TpTimerSlot *tp_resolve_timer(PTP_TIMER h, uint32_t *out_idx) {
    uint32_t idx = 0u;
    uint32_t gen = 0u;
    if (!tp_decode_handle(h, TP_KIND_TIMER, TP_MAX_TIMERS, &idx, &gen)) {
        return NULL;
    }
    if (!g_tp.timers[idx].in_use || g_tp.timers[idx].gen != gen) {
        return NULL;
    }
    if (out_idx != NULL) {
        *out_idx = idx;
    }
    return &g_tp.timers[idx];
}

INTERNAL BYTE tp_clamp_priority(BYTE p) {
    if (p >= TP_PRIORITY_COUNT) {
        return TP_CALLBACK_PRIORITY_NORMAL;
    }
    return p;
}

INTERNAL void tp_wheel_unlink(uint32_t idx) {
    TpTimerSlot *t = &g_tp.timers[idx];
    if (!t->armed) {
        return;
    }
    if (t->prev_idx != TP_NO_LINK) {
        g_tp.timers[t->prev_idx].next_idx = t->next_idx;
    } else if (g_tp.wheel_heads[t->wheel_slot] == (BYTE)idx) {
        g_tp.wheel_heads[t->wheel_slot] = t->next_idx;
    }
    if (t->next_idx != TP_NO_LINK) {
        g_tp.timers[t->next_idx].prev_idx = t->prev_idx;
    }
    t->armed = 0u;
    t->prev_idx = TP_NO_LINK;
    t->next_idx = TP_NO_LINK;
}

INTERNAL void tp_wheel_insert(uint32_t idx, ULONGLONG due_ms) {
    TpTimerSlot *t = &g_tp.timers[idx];
    ULONGLONG tick = due_ms / TP_WHEEL_TICK_MS;
    BYTE slot = (BYTE)(tick & TP_WHEEL_MASK);
    BYTE head = g_tp.wheel_heads[slot];

    if (t->armed) {
        tp_wheel_unlink(idx);
    }

    t->due_time_ms = due_ms;
    t->wheel_slot = slot;
    t->prev_idx = TP_NO_LINK;
    t->next_idx = head;
    if (head != TP_NO_LINK) {
        g_tp.timers[head].prev_idx = (BYTE)idx;
    }
    g_tp.wheel_heads[slot] = (BYTE)idx;
    t->armed = 1u;
}

INTERNAL BOOL tp_enqueue(const TpQueueItem *item) {
    BYTE pri = tp_clamp_priority(item->priority);
    DWORD tail;
    if (g_tp.q_count[pri] >= TP_QUEUE_CAP) {
        g_tp.last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }
    tail = g_tp.q_tail[pri];
    g_tp.queues[pri][tail] = *item;
    g_tp.queues[pri][tail].valid = 1u;
    g_tp.queues[pri][tail].priority = pri;
    g_tp.q_tail[pri] = (tail + 1u) % TP_QUEUE_CAP;
    g_tp.q_count[pri] += 1u;
    return TRUE;
}

INTERNAL void tp_account_complete(const TpQueueItem *item) {
    TpPoolSlot *pool = tp_resolve_pool(item->pool, NULL);
    if (pool != NULL) {
        pool->dispatched += 1u;
    }
    if (item->kind == (BYTE)TP_DISPATCH_WORK) {
        TpWorkSlot *w = tp_resolve_work(item->handle, NULL);
        if (w != NULL) {
            if (w->pending > 0u) {
                w->pending -= 1u;
            }
            w->completed += 1u;
        }
    } else if (item->kind == (BYTE)TP_DISPATCH_TIMER) {
        TpTimerSlot *t = tp_resolve_timer(item->handle, NULL);
        if (t != NULL) {
            if (t->pending > 0u) {
                t->pending -= 1u;
            }
            t->completed += 1u;
        }
    }
    g_tp.total_dispatched += 1u;
}

INTERNAL void tp_account_cancel(const TpQueueItem *item) {
    if (item->kind == (BYTE)TP_DISPATCH_WORK) {
        TpWorkSlot *w = tp_resolve_work(item->handle, NULL);
        if (w != NULL) {
            if (w->pending > 0u) {
                w->pending -= 1u;
            }
            w->canceled += 1u;
        }
    } else if (item->kind == (BYTE)TP_DISPATCH_TIMER) {
        TpTimerSlot *t = tp_resolve_timer(item->handle, NULL);
        if (t != NULL) {
            if (t->pending > 0u) {
                t->pending -= 1u;
            }
            t->canceled += 1u;
        }
    }
    g_tp.total_canceled += 1u;
}

INTERNAL DWORD tp_cancel_matching(PTP_WORK handle_filter, PTP_CLEANUP_GROUP group_filter,
                                  BYTE match_handle, BYTE match_group) {
    BYTE pri;
    DWORD canceled = 0u;
    for (pri = 0u; pri < TP_PRIORITY_COUNT; ++pri) {
        DWORD i;
        DWORD count = g_tp.q_count[pri];
        DWORD idx = g_tp.q_head[pri];
        for (i = 0u; i < count; ++i) {
            TpQueueItem *it = &g_tp.queues[pri][idx];
            if (it->valid && !it->canceled) {
                BOOL hit = FALSE;
                if (match_handle && it->handle == handle_filter) {
                    hit = TRUE;
                }
                if (match_group && it->group == group_filter) {
                    hit = TRUE;
                }
                if (hit) {
                    it->canceled = 1u;
                    it->flags |= TP_DISPATCH_FLAG_CANCELED;
                    tp_account_cancel(it);
                    canceled += 1u;
                }
            }
            idx = (idx + 1u) % TP_QUEUE_CAP;
        }
    }
    return canceled;
}

INTERNAL BOOL tp_pop_next(PTP_POOL pool_filter, uint32_t handle_filter,
                          PTP_CLEANUP_GROUP group_filter, TpQueueItem *out_item) {
    BYTE pri;
    for (pri = 0u; pri < TP_PRIORITY_COUNT; ++pri) {
        DWORD n = g_tp.q_count[pri];
        DWORD checked = 0u;
        while (checked < n) {
            DWORD head = g_tp.q_head[pri];
            TpQueueItem it = g_tp.queues[pri][head];
            g_tp.queues[pri][head].valid = 0u;
            g_tp.q_head[pri] = (head + 1u) % TP_QUEUE_CAP;
            g_tp.q_count[pri] -= 1u;

            if (!it.valid || it.canceled) {
                /* Drop canceled tombstones eagerly. */
                checked += 1u;
                continue;
            }

            {
                BOOL match = TRUE;
                if (pool_filter != 0u && it.pool != pool_filter) {
                    match = FALSE;
                }
                if (handle_filter != 0u && it.handle != handle_filter) {
                    match = FALSE;
                }
                if (group_filter != 0u && it.group != group_filter) {
                    match = FALSE;
                }
                if (match) {
                    *out_item = it;
                    return TRUE;
                }
            }

            /* Re-append non-matching entry to preserve FIFO order. */
            g_tp.queues[pri][g_tp.q_tail[pri]] = it;
            g_tp.q_tail[pri] = (g_tp.q_tail[pri] + 1u) % TP_QUEUE_CAP;
            g_tp.q_count[pri] += 1u;
            checked += 1u;
        }
    }
    return FALSE;
}

/* ---- Error and lifecycle control ---- */

WASM_EXPORT void TpReset(void) {
    g_tp.initialized = 0u;
    tp_ensure_init();
}

WASM_EXPORT DWORD TpGetLastError(void) {
    tp_ensure_init();
    return g_tp.last_error;
}

WASM_EXPORT void TpSetLastError(DWORD err) {
    tp_ensure_init();
    g_tp.last_error = err;
}

WASM_EXPORT PTP_POOL TpGetDefaultPool(void) {
    tp_ensure_init();
    return g_tp.default_pool;
}

/* ---- Pool lifecycle (threadpoolapiset.h) ---- */

WASM_EXPORT PTP_POOL CreateThreadpool(DWORD reserved) {
    uint32_t i;
    tp_ensure_init();
    if (reserved != 0u) {
        g_tp.last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 1u; i < TP_MAX_POOLS; ++i) {
        if (!g_tp.pools[i].in_use) {
            uint32_t gen = (g_tp.pools[i].gen + 1u) & TP_GEN_MASK;
            if (gen == 0u) {
                gen = 1u;
            }
            g_tp.pools[i].in_use = 1u;
            g_tp.pools[i].is_default = 0u;
            g_tp.pools[i].gen = gen;
            g_tp.pools[i].thread_min = TP_DEFAULT_THREAD_MIN;
            g_tp.pools[i].thread_max = TP_DEFAULT_THREAD_MAX;
            g_tp.pools[i].stack_reserve = TP_DEFAULT_STACK_RESERVE;
            g_tp.pools[i].stack_commit = TP_DEFAULT_STACK_COMMIT;
            g_tp.pools[i].submitted = 0u;
            g_tp.pools[i].dispatched = 0u;
            g_tp.last_error = ERROR_SUCCESS;
            return tp_make_handle(TP_KIND_POOL, gen, i);
        }
    }
    g_tp.last_error = ERROR_OUTOFMEMORY;
    return 0u;
}

WASM_EXPORT void CloseThreadpool(PTP_POOL ptpp) {
    TpPoolSlot *pool;
    tp_ensure_init();
    if (ptpp == 0u) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    pool = tp_resolve_pool(ptpp, NULL);
    if (pool == NULL || pool->is_default) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    pool->in_use = 0u;
    pool->gen = (pool->gen + 1u) & TP_GEN_MASK;
    if (pool->gen == 0u) {
        pool->gen = 1u;
    }
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT void SetThreadpoolThreadMaximum(PTP_POOL ptpp, DWORD cthrdMost) {
    TpPoolSlot *pool;
    tp_ensure_init();
    pool = tp_resolve_pool(ptpp, NULL);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    if (cthrdMost == 0u) {
        g_tp.last_error = ERROR_INVALID_PARAMETER;
        return;
    }
    pool->thread_max = cthrdMost;
    if (pool->thread_min > pool->thread_max) {
        pool->thread_min = pool->thread_max;
    }
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT BOOL SetThreadpoolThreadMinimum(PTP_POOL ptpp, DWORD cthrdMic) {
    TpPoolSlot *pool;
    tp_ensure_init();
    pool = tp_resolve_pool(ptpp, NULL);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (cthrdMic > pool->thread_max) {
        g_tp.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    pool->thread_min = cthrdMic;
    g_tp.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD GetThreadpoolThreadMinimum(PTP_POOL ptpp) {
    TpPoolSlot *pool;
    tp_ensure_init();
    pool = tp_resolve_pool(ptpp, NULL);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    return pool->thread_min;
}

WASM_EXPORT DWORD GetThreadpoolThreadMaximum(PTP_POOL ptpp) {
    TpPoolSlot *pool;
    tp_ensure_init();
    pool = tp_resolve_pool(ptpp, NULL);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    return pool->thread_max;
}

WASM_EXPORT BOOL SetThreadpoolStackInformation(PTP_POOL ptpp, DWORD stackReserve, DWORD stackCommit) {
    TpPoolSlot *pool;
    tp_ensure_init();
    pool = tp_resolve_pool(ptpp, NULL);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (stackCommit > stackReserve && stackReserve != 0u) {
        g_tp.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    pool->stack_reserve = stackReserve;
    pool->stack_commit = stackCommit;
    g_tp.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD GetThreadpoolStackReserve(PTP_POOL ptpp) {
    TpPoolSlot *pool;
    tp_ensure_init();
    pool = tp_resolve_pool(ptpp, NULL);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    return pool->stack_reserve;
}

WASM_EXPORT DWORD GetThreadpoolStackCommit(PTP_POOL ptpp) {
    TpPoolSlot *pool;
    tp_ensure_init();
    pool = tp_resolve_pool(ptpp, NULL);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    return pool->stack_commit;
}

/* ---- Cleanup group lifecycle (threadpoolapiset.h) ---- */

WASM_EXPORT PTP_CLEANUP_GROUP CreateThreadpoolCleanupGroup(void) {
    uint32_t i;
    tp_ensure_init();
    for (i = 0u; i < TP_MAX_GROUPS; ++i) {
        if (!g_tp.groups[i].in_use) {
            uint32_t gen = (g_tp.groups[i].gen + 1u) & TP_GEN_MASK;
            if (gen == 0u) {
                gen = 1u;
            }
            g_tp.groups[i].in_use = 1u;
            g_tp.groups[i].gen = gen;
            g_tp.groups[i].member_count = 0u;
            g_tp.groups[i].last_cleanup_ctx = 0u;
            g_tp.groups[i].cancel_count = 0u;
            g_tp.last_error = ERROR_SUCCESS;
            return tp_make_handle(TP_KIND_GROUP, gen, i);
        }
    }
    g_tp.last_error = ERROR_OUTOFMEMORY;
    return 0u;
}

WASM_EXPORT void CloseThreadpoolCleanupGroupMembers(PTP_CLEANUP_GROUP ptpcg,
                                                    BYTE fCancelPendingCallbacks,
                                                    DWORD pvCleanupContext) {
    TpGroupSlot *group;
    uint32_t i;
    tp_ensure_init();
    group = tp_resolve_group(ptpcg);
    if (group == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }

    group->last_cleanup_ctx = pvCleanupContext;
    g_tp.last_cleanup_ctx = pvCleanupContext;

    if (fCancelPendingCallbacks != 0u) {
        group->cancel_count += tp_cancel_matching(0u, ptpcg, 0u, 1u);
    } else {
        TpQueueItem item;
        while (tp_pop_next(0u, 0u, ptpcg, &item)) {
            tp_account_complete(&item);
        }
    }

    /* Release every work item bound to this group. */
    for (i = 0u; i < TP_MAX_WORKS; ++i) {
        if (g_tp.works[i].in_use && g_tp.works[i].group == ptpcg) {
            g_tp.works[i].in_use = 0u;
            g_tp.works[i].gen = (g_tp.works[i].gen + 1u) & TP_GEN_MASK;
            if (g_tp.works[i].gen == 0u) {
                g_tp.works[i].gen = 1u;
            }
        }
    }

    /* Disarm and release every timer bound to this group. */
    for (i = 0u; i < TP_MAX_TIMERS; ++i) {
        if (g_tp.timers[i].in_use && g_tp.timers[i].group == ptpcg) {
            if (g_tp.timers[i].armed) {
                tp_wheel_unlink(i);
            }
            g_tp.timers[i].in_use = 0u;
            g_tp.timers[i].gen = (g_tp.timers[i].gen + 1u) & TP_GEN_MASK;
            if (g_tp.timers[i].gen == 0u) {
                g_tp.timers[i].gen = 1u;
            }
        }
    }

    group->member_count = 0u;
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT void CloseThreadpoolCleanupGroup(PTP_CLEANUP_GROUP ptpcg) {
    TpGroupSlot *group;
    tp_ensure_init();
    group = tp_resolve_group(ptpcg);
    if (group == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    if (group->member_count != 0u) {
        g_tp.last_error = ERROR_INVALID_STATE;
        return;
    }
    group->in_use = 0u;
    group->gen = (group->gen + 1u) & TP_GEN_MASK;
    if (group->gen == 0u) {
        group->gen = 1u;
    }
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT DWORD GetThreadpoolCleanupGroupMemberCount(PTP_CLEANUP_GROUP ptpcg) {
    TpGroupSlot *group;
    tp_ensure_init();
    group = tp_resolve_group(ptpcg);
    if (group == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    return group->member_count;
}

WASM_EXPORT DWORD TpGetLastCleanupContext(void) {
    tp_ensure_init();
    return g_tp.last_cleanup_ctx;
}

/* ---- Work lifecycle and submission (threadpoolapiset.h) ---- */

WASM_EXPORT PTP_WORK CreateThreadpoolWork(DWORD pfnwk, DWORD pv,
                                          PTP_POOL ptpp, PTP_CLEANUP_GROUP ptpcg,
                                          BYTE priority) {
    PTP_POOL canon_pool = 0u;
    TpGroupSlot *group = NULL;
    uint32_t i;
    tp_ensure_init();

    if (pfnwk == 0u) {
        g_tp.last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (tp_resolve_pool(ptpp, &canon_pool) == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    if (ptpcg != 0u) {
        group = tp_resolve_group(ptpcg);
        if (group == NULL) {
            g_tp.last_error = ERROR_INVALID_HANDLE;
            return 0u;
        }
    }

    for (i = 0u; i < TP_MAX_WORKS; ++i) {
        if (!g_tp.works[i].in_use) {
            uint32_t gen = (g_tp.works[i].gen + 1u) & TP_GEN_MASK;
            if (gen == 0u) {
                gen = 1u;
            }
            g_tp.works[i].in_use = 1u;
            g_tp.works[i].priority = tp_clamp_priority(priority);
            g_tp.works[i].gen = gen;
            g_tp.works[i].pool = canon_pool;
            g_tp.works[i].group = ptpcg;
            g_tp.works[i].callback_fn = pfnwk;
            g_tp.works[i].context = pv;
            g_tp.works[i].pending = 0u;
            g_tp.works[i].completed = 0u;
            g_tp.works[i].canceled = 0u;
            if (group != NULL) {
                group->member_count += 1u;
            }
            g_tp.last_error = ERROR_SUCCESS;
            return tp_make_handle(TP_KIND_WORK, gen, i);
        }
    }
    g_tp.last_error = ERROR_OUTOFMEMORY;
    return 0u;
}

WASM_EXPORT void SubmitThreadpoolWork(PTP_WORK pwk) {
    TpWorkSlot *w;
    TpPoolSlot *pool;
    TpQueueItem item;
    tp_ensure_init();

    w = tp_resolve_work(pwk, NULL);
    if (w == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    pool = tp_resolve_pool(w->pool, NULL);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }

    tp_zero_bytes(&item, sizeof(item));
    item.valid = 1u;
    item.priority = w->priority;
    item.kind = (BYTE)TP_DISPATCH_WORK;
    item.pool = w->pool;
    item.group = w->group;
    item.handle = pwk;
    item.callback_fn = w->callback_fn;
    item.context = w->context;
    item.due_time_ms = g_tp.clock_ms;

    if (!tp_enqueue(&item)) {
        return;
    }
    w->pending += 1u;
    pool->submitted += 1u;
    g_tp.total_submitted += 1u;
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT BOOL TrySubmitThreadpoolCallback(DWORD pfns, DWORD pv,
                                             PTP_POOL ptpp, PTP_CLEANUP_GROUP ptpcg,
                                             BYTE priority) {
    PTP_POOL canon_pool = 0u;
    TpPoolSlot *pool;
    TpQueueItem item;
    tp_ensure_init();

    if (pfns == 0u) {
        g_tp.last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    pool = tp_resolve_pool(ptpp, &canon_pool);
    if (pool == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    if (ptpcg != 0u && tp_resolve_group(ptpcg) == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }

    tp_zero_bytes(&item, sizeof(item));
    item.valid = 1u;
    item.priority = tp_clamp_priority(priority);
    item.kind = (BYTE)TP_DISPATCH_SIMPLE;
    item.pool = canon_pool;
    item.group = ptpcg;
    item.handle = 0u;
    item.callback_fn = pfns;
    item.context = pv;
    item.due_time_ms = g_tp.clock_ms;

    if (!tp_enqueue(&item)) {
        return FALSE;
    }
    pool->submitted += 1u;
    g_tp.total_submitted += 1u;
    g_tp.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT void WaitForThreadpoolWorkCallbacks(PTP_WORK pwk, BYTE fCancelPendingCallbacks) {
    TpWorkSlot *w;
    tp_ensure_init();
    w = tp_resolve_work(pwk, NULL);
    if (w == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    if (fCancelPendingCallbacks != 0u) {
        tp_cancel_matching(pwk, 0u, 1u, 0u);
    } else {
        TpQueueItem item;
        while (tp_pop_next(0u, pwk, 0u, &item)) {
            tp_account_complete(&item);
        }
    }
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT void CloseThreadpoolWork(PTP_WORK pwk) {
    TpWorkSlot *w;
    tp_ensure_init();
    w = tp_resolve_work(pwk, NULL);
    if (w == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    if (w->group != 0u) {
        TpGroupSlot *group = tp_resolve_group(w->group);
        if (group != NULL && group->member_count > 0u) {
            group->member_count -= 1u;
        }
    }
    w->in_use = 0u;
    w->gen = (w->gen + 1u) & TP_GEN_MASK;
    if (w->gen == 0u) {
        w->gen = 1u;
    }
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT DWORD GetThreadpoolWorkPendingCount(PTP_WORK pwk) {
    TpWorkSlot *w;
    tp_ensure_init();
    w = tp_resolve_work(pwk, NULL);
    return (w != NULL) ? w->pending : 0u;
}

WASM_EXPORT DWORD GetThreadpoolWorkCompletedCount(PTP_WORK pwk) {
    TpWorkSlot *w;
    tp_ensure_init();
    w = tp_resolve_work(pwk, NULL);
    return (w != NULL) ? w->completed : 0u;
}

/* ---- Timer lifecycle and wheel (threadpoolapiset.h) ---- */

WASM_EXPORT PTP_TIMER CreateThreadpoolTimer(DWORD pfnti, DWORD pv,
                                            PTP_POOL ptpp, PTP_CLEANUP_GROUP ptpcg,
                                            BYTE priority) {
    PTP_POOL canon_pool = 0u;
    TpGroupSlot *group = NULL;
    uint32_t i;
    tp_ensure_init();

    if (pfnti == 0u) {
        g_tp.last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (tp_resolve_pool(ptpp, &canon_pool) == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return 0u;
    }
    if (ptpcg != 0u) {
        group = tp_resolve_group(ptpcg);
        if (group == NULL) {
            g_tp.last_error = ERROR_INVALID_HANDLE;
            return 0u;
        }
    }

    for (i = 0u; i < TP_MAX_TIMERS; ++i) {
        if (!g_tp.timers[i].in_use) {
            uint32_t gen = (g_tp.timers[i].gen + 1u) & TP_GEN_MASK;
            if (gen == 0u) {
                gen = 1u;
            }
            g_tp.timers[i].in_use = 1u;
            g_tp.timers[i].priority = tp_clamp_priority(priority);
            g_tp.timers[i].armed = 0u;
            g_tp.timers[i].wheel_slot = 0u;
            g_tp.timers[i].gen = gen;
            g_tp.timers[i].pool = canon_pool;
            g_tp.timers[i].group = ptpcg;
            g_tp.timers[i].callback_fn = pfnti;
            g_tp.timers[i].context = pv;
            g_tp.timers[i].due_time_ms = 0u;
            g_tp.timers[i].period_ms = 0u;
            g_tp.timers[i].window_ms = 0u;
            g_tp.timers[i].pending = 0u;
            g_tp.timers[i].fire_count = 0u;
            g_tp.timers[i].completed = 0u;
            g_tp.timers[i].canceled = 0u;
            g_tp.timers[i].prev_idx = TP_NO_LINK;
            g_tp.timers[i].next_idx = TP_NO_LINK;
            if (group != NULL) {
                group->member_count += 1u;
            }
            g_tp.last_error = ERROR_SUCCESS;
            return tp_make_handle(TP_KIND_TIMER, gen, i);
        }
    }
    g_tp.last_error = ERROR_OUTOFMEMORY;
    return 0u;
}

WASM_EXPORT BOOL SetThreadpoolTimerEx(PTP_TIMER pti, ULONGLONG dueTimeMs,
                                      DWORD msPeriod, DWORD msWindowLength) {
    uint32_t idx = 0u;
    TpTimerSlot *t;
    BOOL was_set;
    tp_ensure_init();

    t = tp_resolve_timer(pti, &idx);
    if (t == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }

    was_set = t->armed ? TRUE : FALSE;
    if (dueTimeMs == 0ULL) {
        /* Disarm timer (matches Windows pftDueTime == NULL). */
        tp_wheel_unlink(idx);
        t->due_time_ms = 0ULL;
        t->period_ms = 0u;
        t->window_ms = 0u;
    } else {
        t->period_ms = msPeriod;
        t->window_ms = msWindowLength;
        tp_wheel_insert(idx, dueTimeMs);
    }

    g_tp.last_error = ERROR_SUCCESS;
    return was_set;
}

WASM_EXPORT void SetThreadpoolTimer(PTP_TIMER pti, ULONGLONG dueTimeMs,
                                    DWORD msPeriod, DWORD msWindowLength) {
    (void)SetThreadpoolTimerEx(pti, dueTimeMs, msPeriod, msWindowLength);
}

WASM_EXPORT BOOL IsThreadpoolTimerSet(PTP_TIMER pti) {
    TpTimerSlot *t;
    tp_ensure_init();
    t = tp_resolve_timer(pti, NULL);
    if (t == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return FALSE;
    }
    return t->armed ? TRUE : FALSE;
}

WASM_EXPORT void WaitForThreadpoolTimerCallbacks(PTP_TIMER pti, BYTE fCancelPendingCallbacks) {
    TpTimerSlot *t;
    tp_ensure_init();
    t = tp_resolve_timer(pti, NULL);
    if (t == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    if (fCancelPendingCallbacks != 0u) {
        tp_cancel_matching(pti, 0u, 1u, 0u);
    } else {
        TpQueueItem item;
        while (tp_pop_next(0u, pti, 0u, &item)) {
            tp_account_complete(&item);
        }
    }
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT void CloseThreadpoolTimer(PTP_TIMER pti) {
    uint32_t idx = 0u;
    TpTimerSlot *t;
    tp_ensure_init();
    t = tp_resolve_timer(pti, &idx);
    if (t == NULL) {
        g_tp.last_error = ERROR_INVALID_HANDLE;
        return;
    }
    if (t->armed) {
        tp_wheel_unlink(idx);
    }
    if (t->group != 0u) {
        TpGroupSlot *group = tp_resolve_group(t->group);
        if (group != NULL && group->member_count > 0u) {
            group->member_count -= 1u;
        }
    }
    t->in_use = 0u;
    t->gen = (t->gen + 1u) & TP_GEN_MASK;
    if (t->gen == 0u) {
        t->gen = 1u;
    }
    g_tp.last_error = ERROR_SUCCESS;
}

WASM_EXPORT ULONGLONG GetThreadpoolTimerDueTime(PTP_TIMER pti) {
    TpTimerSlot *t;
    tp_ensure_init();
    t = tp_resolve_timer(pti, NULL);
    return (t != NULL && t->armed) ? t->due_time_ms : 0ULL;
}

WASM_EXPORT DWORD GetThreadpoolTimerFireCount(PTP_TIMER pti) {
    TpTimerSlot *t;
    tp_ensure_init();
    t = tp_resolve_timer(pti, NULL);
    return (t != NULL) ? t->fire_count : 0u;
}

/* ---- Deterministic clock, timer wheel sweep, and dispatch runner ---- */

WASM_EXPORT ULONGLONG TpGetClockMs(void) {
    tp_ensure_init();
    return g_tp.clock_ms;
}

INTERNAL DWORD tp_sweep_wheel(ULONGLONG now_ms) {
    ULONGLONG new_tick = now_ms / TP_WHEEL_TICK_MS;
    ULONGLONG start_tick = g_tp.last_wheel_tick;
    DWORD fired = 0u;
    DWORD slots_to_scan;
    DWORD s;

    if (new_tick < start_tick) {
        return 0u;
    }

    slots_to_scan = (DWORD)(new_tick - start_tick + 1ULL);
    if (slots_to_scan > TP_WHEEL_SLOTS) {
        slots_to_scan = TP_WHEEL_SLOTS;
    }

    for (s = 0u; s < slots_to_scan; ++s) {
        BYTE slot = (BYTE)((start_tick + s) & TP_WHEEL_MASK);
        BYTE idx = g_tp.wheel_heads[slot];
        while (idx != TP_NO_LINK) {
            TpTimerSlot *t = &g_tp.timers[idx];
            BYTE next = t->next_idx;
            if (t->in_use && t->armed && t->due_time_ms <= now_ms) {
                PTP_TIMER handle = tp_make_handle(TP_KIND_TIMER, t->gen, idx);
                ULONGLONG fired_due = t->due_time_ms;
                DWORD period = t->period_ms;
                TpQueueItem item;
                TpPoolSlot *pool = tp_resolve_pool(t->pool, NULL);

                tp_wheel_unlink(idx);

                tp_zero_bytes(&item, sizeof(item));
                item.valid = 1u;
                item.priority = t->priority;
                item.kind = (BYTE)TP_DISPATCH_TIMER;
                item.pool = t->pool;
                item.group = t->group;
                item.handle = handle;
                item.callback_fn = t->callback_fn;
                item.context = t->context;
                item.due_time_ms = fired_due;

                if (tp_enqueue(&item)) {
                    t->pending += 1u;
                    t->fire_count += 1u;
                    g_tp.total_timer_fires += 1u;
                    g_tp.total_submitted += 1u;
                    if (pool != NULL) {
                        pool->submitted += 1u;
                    }
                    fired += 1u;
                }

                if (period > 0u) {
                    ULONGLONG next_due = fired_due + (ULONGLONG)period;
                    if (next_due <= now_ms) {
                        next_due = now_ms + (ULONGLONG)period;
                    }
                    tp_wheel_insert(idx, next_due);
                }
            }
            idx = next;
        }
    }

    g_tp.last_wheel_tick = new_tick;
    return fired;
}

WASM_EXPORT DWORD TpAdvanceClock(ULONGLONG deltaMs) {
    tp_ensure_init();
    g_tp.clock_ms += deltaMs;
    return tp_sweep_wheel(g_tp.clock_ms);
}

WASM_EXPORT DWORD TpStepDispatch(PTP_POOL ptpp) {
    PTP_POOL filter = 0u;
    TpQueueItem item;
    tp_ensure_init();

    if (ptpp != 0u) {
        if (tp_resolve_pool(ptpp, &filter) == NULL) {
            g_tp.last_error = ERROR_INVALID_HANDLE;
            return 0u;
        }
    }
    if (!tp_pop_next(filter, 0u, 0u, &item)) {
        return 0u;
    }

    g_tp.active_dispatch = item;
    g_tp.has_active_dispatch = 1u;
    g_tp.active_instance_id += 1u;
    if (g_tp.active_instance_id == 0u) {
        g_tp.active_instance_id = 1u;
    }
    g_tp.last_error = ERROR_SUCCESS;
    return g_tp.active_instance_id;
}

WASM_EXPORT BOOL TpCompleteDispatch(void) {
    tp_ensure_init();
    if (!g_tp.has_active_dispatch) {
        return FALSE;
    }
    tp_account_complete(&g_tp.active_dispatch);
    g_tp.has_active_dispatch = 0u;
    g_tp.last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL CallbackMayRunLong(PTP_CALLBACK_INSTANCE pci) {
    tp_ensure_init();
    if (!g_tp.has_active_dispatch || pci != g_tp.active_instance_id) {
        return FALSE;
    }
    g_tp.active_dispatch.flags |= TP_DISPATCH_FLAG_LONGRUN;
    return TRUE;
}

WASM_EXPORT DWORD TpRunPending(PTP_POOL ptpp, DWORD maxItems) {
    PTP_POOL filter = 0u;
    DWORD done = 0u;
    TpQueueItem item;
    tp_ensure_init();

    if (ptpp != 0u) {
        if (tp_resolve_pool(ptpp, &filter) == NULL) {
            g_tp.last_error = ERROR_INVALID_HANDLE;
            return 0u;
        }
    }
    while ((maxItems == 0u || done < maxItems) && tp_pop_next(filter, 0u, 0u, &item)) {
        g_tp.active_dispatch = item;
        tp_account_complete(&item);
        done += 1u;
    }
    g_tp.has_active_dispatch = 0u;
    g_tp.last_error = ERROR_SUCCESS;
    return done;
}

/* ---- Dispatch record accessors ---- */

WASM_EXPORT DWORD TpGetDispatchKind(void) {
    return (DWORD)g_tp.active_dispatch.kind;
}

WASM_EXPORT DWORD TpGetDispatchHandle(void) {
    return g_tp.active_dispatch.handle;
}

WASM_EXPORT DWORD TpGetDispatchCallback(void) {
    return g_tp.active_dispatch.callback_fn;
}

WASM_EXPORT DWORD TpGetDispatchContext(void) {
    return g_tp.active_dispatch.context;
}

WASM_EXPORT PTP_POOL TpGetDispatchPool(void) {
    return g_tp.active_dispatch.pool;
}

WASM_EXPORT BYTE TpGetDispatchPriority(void) {
    return g_tp.active_dispatch.priority;
}

WASM_EXPORT ULONGLONG TpGetDispatchDueTime(void) {
    return g_tp.active_dispatch.due_time_ms;
}

WASM_EXPORT DWORD TpGetDispatchFlags(void) {
    return g_tp.active_dispatch.flags;
}

/* ---- Diagnostics and counters ---- */

WASM_EXPORT DWORD TpGetReadyQueueDepth(PTP_POOL ptpp) {
    BYTE pri;
    DWORD count = 0u;
    tp_ensure_init();
    for (pri = 0u; pri < TP_PRIORITY_COUNT; ++pri) {
        DWORD i;
        DWORD n = g_tp.q_count[pri];
        DWORD idx = g_tp.q_head[pri];
        for (i = 0u; i < n; ++i) {
            const TpQueueItem *it = &g_tp.queues[pri][idx];
            if (it->valid && !it->canceled && (ptpp == 0u || it->pool == ptpp)) {
                count += 1u;
            }
            idx = (idx + 1u) % TP_QUEUE_CAP;
        }
    }
    return count;
}

WASM_EXPORT DWORD TpGetArmedTimerCount(PTP_POOL ptpp) {
    uint32_t i;
    DWORD count = 0u;
    tp_ensure_init();
    for (i = 0u; i < TP_MAX_TIMERS; ++i) {
        if (g_tp.timers[i].in_use && g_tp.timers[i].armed &&
            (ptpp == 0u || g_tp.timers[i].pool == ptpp)) {
            count += 1u;
        }
    }
    return count;
}

WASM_EXPORT DWORD TpGetTotalSubmitted(void) {
    return g_tp.total_submitted;
}

WASM_EXPORT DWORD TpGetTotalDispatched(void) {
    return g_tp.total_dispatched;
}

WASM_EXPORT DWORD TpGetTotalCanceled(void) {
    return g_tp.total_canceled;
}

WASM_EXPORT DWORD TpGetTotalTimerFires(void) {
    return g_tp.total_timer_fires;
}

WASM_EXPORT DWORD TpGetActivePoolCount(void) {
    uint32_t i;
    DWORD n = 0u;
    tp_ensure_init();
    for (i = 0u; i < TP_MAX_POOLS; ++i) {
        if (g_tp.pools[i].in_use) {
            n += 1u;
        }
    }
    return n;
}

WASM_EXPORT DWORD TpGetActiveWorkCount(void) {
    uint32_t i;
    DWORD n = 0u;
    tp_ensure_init();
    for (i = 0u; i < TP_MAX_WORKS; ++i) {
        if (g_tp.works[i].in_use) {
            n += 1u;
        }
    }
    return n;
}

WASM_EXPORT DWORD TpGetActiveTimerCount(void) {
    uint32_t i;
    DWORD n = 0u;
    tp_ensure_init();
    for (i = 0u; i < TP_MAX_TIMERS; ++i) {
        if (g_tp.timers[i].in_use) {
            n += 1u;
        }
    }
    return n;
}

WASM_EXPORT DWORD TpGetActiveGroupCount(void) {
    uint32_t i;
    DWORD n = 0u;
    tp_ensure_init();
    for (i = 0u; i < TP_MAX_GROUPS; ++i) {
        if (g_tp.groups[i].in_use) {
            n += 1u;
        }
    }
    return n;
}
