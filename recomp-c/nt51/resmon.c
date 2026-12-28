/*
 * resmon.c - Windows XP SP1 Cluster Resource Monitor (resmon.exe)
 * Standalone freestanding C->WASM port of core resource monitoring logic:
 *   - Resource table and lifecycle state transitions (Offline, OnlinePending,
 *     Online, OfflinePending, Failed, status checkpoints, event handles)
 *   - LooksAlive / IsAlive poll interval rounding (POLL_GRANULARITY = 10ms),
 *     IsAliveRollover scheduling, monitor bucket due-time tracking, and
 *     deadline checks (RmpInsertResourceList, RmpComputeNextTimeout,
 *     RmpPollList, RmpPollBucket)
 *   - Poll event list handle table (MAX_RESOURCES_PER_THREAD = 27,
 *     MAX_HANDLES_PER_THREAD = 28) matching evntlist.c
 *   - Notification queue ring buffer matching notify.c (RmpPostNotify,
 *     s_RmNotifyChanges)
 *   - Common resource property and flag validation matching property.c and
 *     base/cluster/inc/clusudef.h
 *
 * Source references (NT 5.1 XPSP1, base/cluster/resmon/ and inc/):
 *   resmonp.h              - MAX_RESOURCES_PER_THREAD (27),
 *                            MAX_HANDLES_PER_THREAD (28),
 *                            POLL_GRANULARITY (10), PENDING_TIMEOUT (180000),
 *                            RESOURCE_SIGNATURE ('crsR'), RESOURCE_INSERTED (1),
 *                            RESDLL_ENTRY_CLOSE (1), RESDLL_ENTRY_TERMINATE (2),
 *                            NOTIFY_REASON enum, RESOURCE, MONITOR_BUCKET,
 *                            POLL_EVENT_LIST
 *   reslist.c              - RmpInsertResourceList, RmpRemoveResourceList,
 *                            RmpSetResourceStatus, RmpOfflineResource
 *   poller.c               - RmpComputeNextTimeout, RmpPollList, RmpPollBucket
 *   evntlist.c             - RmpAddPollEvent, RmpRemovePollEvent,
 *                            RmpResourceEventSignaled
 *   notify.c               - RmpPostNotify, s_RmNotifyChanges
 *   property.c             - RmpResourceCommonProperties,
 *                            RmpCheckCommonProperties, RmpResourceGetFlags
 *   rmapi.c                - Resource create/online/offline/terminate state flow
 *   public/sdk/inc/clusapi.h - CLUSTER_RESOURCE_STATE,
 *                              CLUSTER_RESOURCE_RESTART_ACTION,
 *                              CLUSTER_RESOURCE_CREATE_FLAGS
 *   base/cluster/inc/clusudef.h - CLUSTER_RESOURCE_* defaults/min/max
 *
 * ABI notes:
 *   All exported params and returns use uint32_t (no signext i8).
 *   All tables and queues are static globals (no heap, no memcpy/memset).
 *   All time arithmetic uses 32-bit unsigned ms values (no 64-bit __multi3).
 */

typedef unsigned char uint8_t;
typedef unsigned int  uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 constants from resmonp.h, clusapi.h, clusudef.h, winerror.h */
/* ------------------------------------------------------------------ */

#define RESMON_MODULE_EVNTLIST 1u
#define RESMON_MODULE_NOTIFY   2u
#define RESMON_MODULE_POLLER   3u
#define RESMON_MODULE_PROPERTY 4u
#define RESMON_MODULE_RESLIST  5u
#define RESMON_MODULE_RESMON   6u
#define RESMON_MODULE_RMAPI    7u

#define MAX_RESOURCES_PER_THREAD 27u
#define MAX_HANDLES_PER_THREAD   (MAX_RESOURCES_PER_THREAD + 1u)
#define MAX_EVENT_LISTS          4u
#define MAX_RESOURCES            64u
#define MAX_BUCKETS_PER_LIST     16u
#define NOTIFY_QUEUE_CAP         64u

#define RESOURCE_SIGNATURE       0x63727352u /* 'crsR' */
#define RESOURCE_INSERTED        0x00000001u
#define RESDLL_ENTRY_CLOSE       0x00000001u
#define RESDLL_ENTRY_TERMINATE   0x00000002u

#define POLL_GRANULARITY         10u     /* 10 ms */
#define PENDING_TIMEOUT          180000u /* 3 * 1000 * 60 ms */
#define INFINITE_TIMEOUT         0xFFFFFFFFu

/* CLUSTER_RESOURCE_STATE (public/sdk/inc/clusapi.h) */
#define ClusterResourceStateUnknown    0xFFFFFFFFu
#define ClusterResourceInherited       0u
#define ClusterResourceInitializing    1u
#define ClusterResourceOnline          2u
#define ClusterResourceOffline         3u
#define ClusterResourceFailed          4u
#define ClusterResourcePending         128u
#define ClusterResourceOnlinePending   129u
#define ClusterResourceOfflinePending  130u

/* CLUSTER_RESOURCE_RESTART_ACTION (public/sdk/inc/clusapi.h) */
#define ClusterResourceDontRestart       0u
#define ClusterResourceRestartNoNotify   1u
#define ClusterResourceRestartNotify     2u
#define ClusterResourceRestartActionCount 3u

/* CLUSTER_RESOURCE_CREATE_FLAGS (public/sdk/inc/clusapi.h) */
#define CLUSTER_RESOURCE_DEFAULT_MONITOR  0u
#define CLUSTER_RESOURCE_SEPARATE_MONITOR 1u
#define CLUSTER_RESOURCE_VALID_FLAGS      CLUSTER_RESOURCE_SEPARATE_MONITOR

/* ResourceExitState values (reslist.c) */
#define ResourceExitStateContinue  0u
#define ResourceExitStateTerminate 1u

/* NOTIFY_REASON (resmonp.h) */
#define NotifyResourceStateChange  0u
#define NotifyResourceResuscitate  1u
#define NotifyShutdown             2u

/* MONITOR_STATE values (poller.c / resmonp.h) */
#define RmonIdle           0u
#define RmonLooksAlivePoll 1u
#define RmonIsAlivePoll    2u

/* Defaults and bounds (base/cluster/inc/clusudef.h) */
#define CLUSTER_RESOURCE_USE_DEFAULT_POLL_INTERVAL      0xFFFFFFFFu
#define CLUSTER_RESOURCE_DEFAULT_RESTART_ACTION         ClusterResourceRestartNotify
#define CLUSTER_RESOURCE_DEFAULT_RESTART_THRESHOLD      3u
#define CLUSTER_RESOURCE_DEFAULT_RESTART_PERIOD         900000u
#define CLUSTER_RESOURCE_DEFAULT_RETRY_PERIOD_ON_FAILURE 0xFFFFFFFFu
#define CLUSTER_RESOURCE_DEFAULT_PENDING_TIMEOUT        180000u
#define CLUSTER_RESOURCE_DEFAULT_PERSISTENT_STATE       0xFFFFFFFFu

#define CLUSTER_RESOURCE_MINIMUM_LOOKS_ALIVE            10u
#define CLUSTER_RESOURCE_MINIMUM_IS_ALIVE               10u
#define CLUSTER_RESOURCE_MINIMUM_PENDING_TIMEOUT        10u
#define CLUSTER_RESOURCE_MAXIMUM_RESTART_ACTION         (ClusterResourceRestartActionCount - 1u)
#define CLUSTER_RESOURCE_MAXIMUM_PERSISTENT_STATE       1u

/* Win32 error codes (public/sdk/inc/winerror.h) */
#define ERROR_SUCCESS                              0u
#define ERROR_INVALID_PARAMETER                    87u
#define ERROR_DUPLICATE_SERVICE_NAME               1078u
#define ERROR_INVALID_SERVER_STATE                 1352u
#define ERROR_RESOURCE_NOT_FOUND                   5007u
#define ERROR_RESOURCE_ONLINE                      5019u
#define ERROR_INVALID_STATE                        5023u
#define ERROR_CLUSTER_MAXNUM_OF_RESOURCES_EXCEEDED 5076u

/* ------------------------------------------------------------------ */
/* Static data structures                                             */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t in_use;
    uint32_t signature;          /* RESOURCE_SIGNATURE */
    uint32_t flags;              /* RESOURCE_INSERTED */
    uint32_t res_id;
    uint32_t notify_key;
    uint32_t create_flags;       /* CLUSTER_RESOURCE_CREATE_FLAGS */
    uint32_t state;              /* CLUSTER_RESOURCE_STATE */
    uint32_t looks_alive_ms;
    uint32_t is_alive_ms;
    uint32_t is_alive_count;
    uint32_t is_alive_rollover;
    uint32_t pending_timeout_ms;
    uint32_t checkpoint;
    uint32_t event_handle;
    uint32_t event_list_idx;
    uint32_t bucket_idx;
    uint32_t dw_entry_point;     /* RESDLL_ENTRY_CLOSE | RESDLL_ENTRY_TERMINATE */
    uint32_t is_arbitrated;
    uint32_t restart_action;
    uint32_t restart_threshold;
    uint32_t restart_period_ms;
    uint32_t retry_period_ms;
    uint32_t persistent_state;
    uint32_t separate_monitor;
    uint32_t looks_alive_ok;     /* simulated health probe status for deterministic tests */
    uint32_t is_alive_ok;
    uint32_t looks_alive_calls;
    uint32_t is_alive_calls;
    uint32_t timer_active;
    uint32_t timer_due_ms;
} resmon_resource_t;

typedef struct {
    uint32_t in_use;
    uint32_t period_ms;
    uint32_t due_ms;
    uint32_t resource_count;
} resmon_bucket_t;

typedef struct {
    uint32_t in_use;
    uint32_t num_buckets;
    uint32_t num_resources;
    uint32_t event_count;
    uint32_t handle[MAX_HANDLES_PER_THREAD];
    uint32_t res_slot[MAX_HANDLES_PER_THREAD];
    uint32_t monitor_state;
    uint32_t lock_owner_slot;
    uint32_t signal_count;
    resmon_bucket_t buckets[MAX_BUCKETS_PER_LIST];
} resmon_event_list_t;

typedef struct {
    uint32_t key;
    uint32_t reason;
    uint32_t state;
} resmon_notify_t;

static resmon_resource_t   g_resources[MAX_RESOURCES];
static resmon_event_list_t g_event_lists[MAX_EVENT_LISTS];
static resmon_notify_t     g_notify_queue[NOTIFY_QUEUE_CAP];
static uint32_t g_notify_head;
static uint32_t g_notify_tail;
static uint32_t g_notify_count;
static uint32_t g_notify_dropped;
static uint32_t g_shutdown;
static uint32_t g_now_ms;
static uint32_t g_last_notify_key;
static uint32_t g_last_notify_reason;
static uint32_t g_last_notify_state;
static uint32_t g_last_error;
static uint32_t g_last_poll_slot;
static uint32_t g_last_poll_type;

/* ------------------------------------------------------------------ */
/* Freestanding byte zero helper (no libc memset)                     */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; ++i) {
        dst[i] = 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Internal helpers                                                   */
/* ------------------------------------------------------------------ */

static uint32_t find_resource_slot(uint32_t res_id) {
    uint32_t i;
    for (i = 0u; i < MAX_RESOURCES; ++i) {
        if (g_resources[i].in_use && g_resources[i].res_id == res_id) {
            return i;
        }
    }
    return INFINITE_TIMEOUT;
}

/* RmpPostNotify (notify.c) */
static void post_notify(uint32_t key, uint32_t reason, uint32_t state) {
    if (g_notify_count >= NOTIFY_QUEUE_CAP) {
        g_notify_dropped += 1u;
        return;
    }
    g_notify_queue[g_notify_tail].key = key;
    g_notify_queue[g_notify_tail].reason = reason;
    g_notify_queue[g_notify_tail].state = state;
    g_notify_tail = (g_notify_tail + 1u) % NOTIFY_QUEUE_CAP;
    g_notify_count += 1u;
}

static void post_resource_notify(const resmon_resource_t *r, uint32_t reason) {
    if (reason == NotifyResourceStateChange) {
        post_notify(r->notify_key, reason, r->state);
    } else if (reason == NotifyResourceResuscitate) {
        post_notify(r->notify_key, reason, 0u);
    } else {
        post_notify(0u, reason, 0u);
    }
}

/* Round up to POLL_GRANULARITY (10 ms) with overflow clamp, matching reslist.c */
static uint32_t round_up_granularity(uint32_t ms) {
    uint32_t t = ms + (POLL_GRANULARITY - 1u);
    if (t < ms) {
        return INFINITE_TIMEOUT;
    }
    t = t / POLL_GRANULARITY;
    return t * POLL_GRANULARITY;
}

static uint32_t round_up_multiple(uint32_t val, uint32_t step) {
    uint32_t q;
    if (step == 0u) {
        return val;
    }
    q = (val + step - 1u);
    if (q < val) {
        return (INFINITE_TIMEOUT / step) * step;
    }
    q = q / step;
    return q * step;
}

static uint32_t find_or_alloc_bucket(resmon_event_list_t *el, uint32_t period_ms) {
    uint32_t i;
    for (i = 0u; i < MAX_BUCKETS_PER_LIST; ++i) {
        if (el->buckets[i].in_use && el->buckets[i].period_ms == period_ms) {
            return i;
        }
    }
    for (i = 0u; i < MAX_BUCKETS_PER_LIST; ++i) {
        if (!el->buckets[i].in_use) {
            el->buckets[i].in_use = 1u;
            el->buckets[i].period_ms = period_ms;
            if (period_ms == 0u) {
                el->buckets[i].due_ms = INFINITE_TIMEOUT;
            } else {
                el->buckets[i].due_ms = g_now_ms + period_ms;
            }
            el->buckets[i].resource_count = 0u;
            el->num_buckets += 1u;
            return i;
        }
    }
    return INFINITE_TIMEOUT;
}

static uint32_t add_poll_event_internal(uint32_t el_idx, uint32_t event_handle, uint32_t res_slot) {
    resmon_event_list_t *el;
    uint32_t i;

    if (el_idx >= MAX_EVENT_LISTS || event_handle == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    el = &g_event_lists[el_idx];
    for (i = 0u; i < el->event_count; ++i) {
        if (el->handle[i] == event_handle) {
            return ERROR_DUPLICATE_SERVICE_NAME;
        }
    }
    if (el->event_count >= MAX_HANDLES_PER_THREAD) {
        return ERROR_CLUSTER_MAXNUM_OF_RESOURCES_EXCEEDED;
    }
    el->handle[el->event_count] = event_handle;
    el->res_slot[el->event_count] = res_slot;
    el->event_count += 1u;
    if (res_slot < MAX_RESOURCES) {
        g_resources[res_slot].event_handle = event_handle;
    }
    return ERROR_SUCCESS;
}

static uint32_t remove_poll_event_internal(uint32_t event_handle) {
    uint32_t e, i, j;
    if (event_handle == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (e = 0u; e < MAX_EVENT_LISTS; ++e) {
        resmon_event_list_t *el = &g_event_lists[e];
        if (!el->in_use) {
            continue;
        }
        for (i = 0u; i < el->event_count; ++i) {
            if (el->handle[i] == event_handle) {
                uint32_t slot = el->res_slot[i];
                for (j = i; j + 1u < el->event_count; ++j) {
                    el->handle[j] = el->handle[j + 1u];
                    el->res_slot[j] = el->res_slot[j + 1u];
                }
                el->event_count -= 1u;
                el->handle[el->event_count] = 0u;
                el->res_slot[el->event_count] = INFINITE_TIMEOUT;
                if (slot < MAX_RESOURCES && g_resources[slot].event_handle == event_handle) {
                    g_resources[slot].event_handle = 0u;
                }
                el->signal_count += 1u;
                return ERROR_SUCCESS;
            }
        }
    }
    return ERROR_RESOURCE_NOT_FOUND;
}

/* RmpPollBucket (poller.c) */
static void poll_bucket(uint32_t el_idx, uint32_t b_idx) {
    uint32_t i;
    resmon_event_list_t *el = &g_event_lists[el_idx];

    for (i = 0u; i < MAX_RESOURCES; ++i) {
        resmon_resource_t *r = &g_resources[i];
        uint32_t success = 1u;

        if (!r->in_use || !(r->flags & RESOURCE_INSERTED)) {
            continue;
        }
        if (r->event_list_idx != el_idx || r->bucket_idx != b_idx) {
            continue;
        }
        if (r->state != ClusterResourceOnline) {
            continue;
        }

        el->lock_owner_slot = i;
        r->is_alive_count += 1u;
        if (r->is_alive_rollover != 0u && r->is_alive_count == r->is_alive_rollover) {
            el->monitor_state = RmonIsAlivePoll;
            r->is_alive_calls += 1u;
            g_last_poll_slot = i;
            g_last_poll_type = RmonIsAlivePoll;
            success = r->is_alive_ok;
            el->monitor_state = RmonIdle;
            if (success) {
                r->is_alive_count = 0u;
            } else {
                r->is_alive_count -= 1u;
            }
        } else {
            if (r->event_handle == 0u) {
                el->monitor_state = RmonLooksAlivePoll;
                r->looks_alive_calls += 1u;
                g_last_poll_slot = i;
                g_last_poll_type = RmonLooksAlivePoll;
                success = r->looks_alive_ok;
                el->monitor_state = RmonIdle;
            }
            if (!success) {
                el->monitor_state = RmonIsAlivePoll;
                r->is_alive_calls += 1u;
                g_last_poll_slot = i;
                g_last_poll_type = RmonIsAlivePoll;
                success = r->is_alive_ok;
                el->monitor_state = RmonIdle;
            }
        }
        el->lock_owner_slot = INFINITE_TIMEOUT;

        if (!success) {
            r->state = ClusterResourceFailed;
            post_resource_notify(r, NotifyResourceStateChange);
        }
    }
}

/* ------------------------------------------------------------------ */
/* Exported WASM API                                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t resmon_reset(void) {
    zero_bytes((uint8_t *)g_resources, sizeof(g_resources));
    zero_bytes((uint8_t *)g_event_lists, sizeof(g_event_lists));
    zero_bytes((uint8_t *)g_notify_queue, sizeof(g_notify_queue));
    g_notify_head = 0u;
    g_notify_tail = 0u;
    g_notify_count = 0u;
    g_notify_dropped = 0u;
    g_shutdown = 0u;
    g_now_ms = 0u;
    g_last_notify_key = 0u;
    g_last_notify_reason = 0u;
    g_last_notify_state = 0u;
    g_last_error = ERROR_SUCCESS;
    g_last_poll_slot = INFINITE_TIMEOUT;
    g_last_poll_type = RmonIdle;

    /* Create primary event list matching default ListNotify at index 0 */
    g_event_lists[0].in_use = 1u;
    g_event_lists[0].lock_owner_slot = INFINITE_TIMEOUT;
    g_event_lists[0].handle[0] = 0x100u; /* synthetic ListNotify handle */
    g_event_lists[0].res_slot[0] = INFINITE_TIMEOUT;
    g_event_lists[0].event_count = 1u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resmon_set_time(uint32_t now_ms) {
    g_now_ms = now_ms;
    return g_now_ms;
}

WASM_EXPORT uint32_t resmon_get_time(void) {
    return g_now_ms;
}

WASM_EXPORT uint32_t resmon_get_last_error(void) {
    return g_last_error;
}

/*
 * Validates resource creation flags and common properties against
 * clusapi.h / clusudef.h / property.c rules.
 */
WASM_EXPORT uint32_t resmon_validate_create_flags(uint32_t flags) {
    if ((flags & ~CLUSTER_RESOURCE_VALID_FLAGS) != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

/*
 * Mirrors RmpCheckCommonProperties (property.c) and clusudef.h bounds.
 */
WASM_EXPORT uint32_t resmon_validate_common_props(
    uint32_t looks_alive_ms,
    uint32_t is_alive_ms,
    uint32_t restart_action,
    uint32_t restart_period_ms,
    uint32_t retry_period_ms,
    uint32_t pending_timeout_ms,
    uint32_t persistent_state
) {
    if (looks_alive_ms != CLUSTER_RESOURCE_USE_DEFAULT_POLL_INTERVAL &&
        looks_alive_ms < CLUSTER_RESOURCE_MINIMUM_LOOKS_ALIVE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (is_alive_ms != CLUSTER_RESOURCE_USE_DEFAULT_POLL_INTERVAL &&
        is_alive_ms < CLUSTER_RESOURCE_MINIMUM_IS_ALIVE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (restart_action > CLUSTER_RESOURCE_MAXIMUM_RESTART_ACTION) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pending_timeout_ms < CLUSTER_RESOURCE_MINIMUM_PENDING_TIMEOUT) {
        return ERROR_INVALID_PARAMETER;
    }
    if (persistent_state != CLUSTER_RESOURCE_DEFAULT_PERSISTENT_STATE &&
        persistent_state > CLUSTER_RESOURCE_MAXIMUM_PERSISTENT_STATE) {
        return ERROR_INVALID_PARAMETER;
    }
    /* property.c: RetryPeriodOnFailure must be >= RestartPeriod when both non-zero */
    if (retry_period_ms != 0u &&
        restart_period_ms != 0u &&
        retry_period_ms < restart_period_ms) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

/*
 * Create a resource and insert it into the monitoring list (RmpInsertResourceList).
 * Mirrors rmapi.c initial state (ClusterResourceOffline) and reslist.c rounding.
 */
WASM_EXPORT uint32_t resmon_create_resource(
    uint32_t res_id,
    uint32_t notify_key,
    uint32_t looks_alive_ms,
    uint32_t is_alive_ms,
    uint32_t pending_timeout_ms,
    uint32_t create_flags
) {
    uint32_t i, slot, e, min_el, b_idx, poll_ms;
    resmon_resource_t *r;
    resmon_event_list_t *el;

    if (res_id == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if ((create_flags & ~CLUSTER_RESOURCE_VALID_FLAGS) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (find_resource_slot(res_id) != INFINITE_TIMEOUT) {
        g_last_error = ERROR_DUPLICATE_SERVICE_NAME;
        return ERROR_DUPLICATE_SERVICE_NAME;
    }

    slot = INFINITE_TIMEOUT;
    for (i = 0u; i < MAX_RESOURCES; ++i) {
        if (!g_resources[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == INFINITE_TIMEOUT) {
        g_last_error = ERROR_CLUSTER_MAXNUM_OF_RESOURCES_EXCEEDED;
        return ERROR_CLUSTER_MAXNUM_OF_RESOURCES_EXCEEDED;
    }

    /* Choose event list with fewest resources, creating a new list if full. */
    min_el = 0u;
    for (e = 1u; e < MAX_EVENT_LISTS; ++e) {
        if (g_event_lists[e].in_use &&
            g_event_lists[e].num_resources < g_event_lists[min_el].num_resources) {
            min_el = e;
        }
    }
    if (g_event_lists[min_el].num_resources >= MAX_RESOURCES_PER_THREAD) {
        uint32_t found = INFINITE_TIMEOUT;
        for (e = 0u; e < MAX_EVENT_LISTS; ++e) {
            if (!g_event_lists[e].in_use) {
                g_event_lists[e].in_use = 1u;
                g_event_lists[e].lock_owner_slot = INFINITE_TIMEOUT;
                g_event_lists[e].handle[0] = 0x100u + e;
                g_event_lists[e].res_slot[0] = INFINITE_TIMEOUT;
                g_event_lists[e].event_count = 1u;
                found = e;
                break;
            }
        }
        if (found == INFINITE_TIMEOUT) {
            g_last_error = ERROR_CLUSTER_MAXNUM_OF_RESOURCES_EXCEEDED;
            return ERROR_CLUSTER_MAXNUM_OF_RESOURCES_EXCEEDED;
        }
        min_el = found;
    }

    r = &g_resources[slot];
    zero_bytes((uint8_t *)r, sizeof(*r));
    r->in_use = 1u;
    r->signature = RESOURCE_SIGNATURE;
    r->res_id = res_id;
    r->notify_key = notify_key;
    r->create_flags = create_flags;
    r->separate_monitor = (create_flags & CLUSTER_RESOURCE_SEPARATE_MONITOR) ? 1u : 0u;
    r->state = ClusterResourceOffline;
    r->pending_timeout_ms = (pending_timeout_ms == 0u) ? PENDING_TIMEOUT : pending_timeout_ms;
    r->restart_action = CLUSTER_RESOURCE_DEFAULT_RESTART_ACTION;
    r->restart_threshold = CLUSTER_RESOURCE_DEFAULT_RESTART_THRESHOLD;
    r->restart_period_ms = CLUSTER_RESOURCE_DEFAULT_RESTART_PERIOD;
    r->retry_period_ms = CLUSTER_RESOURCE_DEFAULT_RETRY_PERIOD_ON_FAILURE;
    r->persistent_state = CLUSTER_RESOURCE_DEFAULT_PERSISTENT_STATE;
    r->looks_alive_ok = 1u;
    r->is_alive_ok = 1u;

    /* reslist.c RmpInsertResourceList rounding and IsAliveRollover */
    if (looks_alive_ms == 0u) {
        r->looks_alive_ms = 0u;
        r->is_alive_ms = round_up_granularity(is_alive_ms);
        r->is_alive_rollover = 1u;
        poll_ms = r->is_alive_ms;
    } else {
        uint32_t t1 = round_up_granularity(looks_alive_ms);
        uint32_t t2 = round_up_multiple(is_alive_ms, t1);
        r->looks_alive_ms = t1;
        r->is_alive_ms = t2;
        r->is_alive_rollover = (t1 != 0u) ? (t2 / t1) : 1u;
        if (r->is_alive_rollover == 0u) {
            r->is_alive_rollover = 1u;
        }
        poll_ms = t1;
    }

    el = &g_event_lists[min_el];
    b_idx = find_or_alloc_bucket(el, poll_ms);
    if (b_idx == INFINITE_TIMEOUT) {
        zero_bytes((uint8_t *)r, sizeof(*r));
        g_last_error = ERROR_CLUSTER_MAXNUM_OF_RESOURCES_EXCEEDED;
        return ERROR_CLUSTER_MAXNUM_OF_RESOURCES_EXCEEDED;
    }

    r->event_list_idx = min_el;
    r->bucket_idx = b_idx;
    r->flags |= RESOURCE_INSERTED;
    el->buckets[b_idx].resource_count += 1u;
    el->num_resources += 1u;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resmon_close_resource(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    resmon_resource_t *r;
    resmon_event_list_t *el;

    if (slot == INFINITE_TIMEOUT) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_resources[slot];
    if (r->state == ClusterResourceOnline ||
        r->state == ClusterResourceOnlinePending ||
        r->state == ClusterResourceOfflinePending) {
        g_last_error = ERROR_RESOURCE_ONLINE;
        return ERROR_RESOURCE_ONLINE;
    }

    r->dw_entry_point |= RESDLL_ENTRY_CLOSE;
    if (r->event_handle != 0u) {
        remove_poll_event_internal(r->event_handle);
    }
    if (r->flags & RESOURCE_INSERTED) {
        el = &g_event_lists[r->event_list_idx];
        if (el->buckets[r->bucket_idx].resource_count > 0u) {
            el->buckets[r->bucket_idx].resource_count -= 1u;
            if (el->buckets[r->bucket_idx].resource_count == 0u) {
                el->buckets[r->bucket_idx].in_use = 0u;
                el->num_buckets -= 1u;
            }
        }
        if (el->num_resources > 0u) {
            el->num_resources -= 1u;
        }
    }
    zero_bytes((uint8_t *)r, sizeof(*r));
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Transition resource online (rmapi.c Online flow):
 *   pending == 0 -> immediate Online (or Failed if fail_flag != 0)
 *   pending != 0 -> OnlinePending with timer_due_ms = g_now_ms + pending_timeout_ms
 */
WASM_EXPORT uint32_t resmon_online_resource(uint32_t res_id, uint32_t pending, uint32_t fail_flag) {
    uint32_t slot = find_resource_slot(res_id);
    resmon_resource_t *r;

    if (slot == INFINITE_TIMEOUT) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_resources[slot];
    if (r->state == ClusterResourceOnline || r->state == ClusterResourceOnlinePending) {
        g_last_error = ERROR_RESOURCE_ONLINE;
        return ERROR_RESOURCE_ONLINE;
    }
    if (fail_flag != 0u) {
        r->state = ClusterResourceFailed;
        r->timer_active = 0u;
        post_resource_notify(r, NotifyResourceStateChange);
        g_last_error = ERROR_INVALID_STATE;
        return ClusterResourceFailed;
    }
    if (pending != 0u) {
        r->state = ClusterResourceOnlinePending;
        r->checkpoint = 0u;
        r->timer_active = 1u;
        r->timer_due_ms = g_now_ms + r->pending_timeout_ms;
    } else {
        r->state = ClusterResourceOnline;
        r->is_alive_count = 0u;
        r->timer_active = 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return r->state;
}

/*
 * Mirrors RmpSetResourceStatus (reslist.c).
 */
WASM_EXPORT uint32_t resmon_set_resource_status(
    uint32_t res_id,
    uint32_t new_state,
    uint32_t checkpoint,
    uint32_t event_handle
) {
    uint32_t slot = find_resource_slot(res_id);
    resmon_resource_t *r;

    if (slot == INFINITE_TIMEOUT) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ResourceExitStateTerminate;
    }
    r = &g_resources[slot];

    /* Checkpoint-only update when state >= ClusterResourcePending */
    if (new_state >= ClusterResourcePending) {
        r->checkpoint = checkpoint;
        g_last_error = ERROR_SUCCESS;
        return ResourceExitStateContinue;
    }

    if ((r->dw_entry_point & (RESDLL_ENTRY_TERMINATE | RESDLL_ENTRY_CLOSE)) != 0u) {
        g_last_error = ERROR_INVALID_STATE;
        return ResourceExitStateTerminate;
    }

    if (!r->timer_active || r->state < ClusterResourcePending) {
        g_last_error = ERROR_INVALID_SERVER_STATE;
        return ResourceExitStateContinue;
    }

    r->state = new_state;
    r->checkpoint = checkpoint;
    r->timer_active = 0u;

    if (event_handle != 0u && new_state == ClusterResourceOnline) {
        add_poll_event_internal(r->event_list_idx, event_handle, slot);
    }
    post_resource_notify(r, NotifyResourceStateChange);
    g_last_error = ERROR_SUCCESS;
    return ResourceExitStateContinue;
}

WASM_EXPORT uint32_t resmon_offline_resource(uint32_t res_id, uint32_t pending) {
    uint32_t slot = find_resource_slot(res_id);
    resmon_resource_t *r;

    if (slot == INFINITE_TIMEOUT) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_resources[slot];
    if (r->event_handle != 0u) {
        remove_poll_event_internal(r->event_handle);
    }
    if (pending != 0u) {
        r->state = ClusterResourceOfflinePending;
        r->checkpoint = 0u;
        r->timer_active = 1u;
        r->timer_due_ms = g_now_ms + r->pending_timeout_ms;
    } else {
        r->state = ClusterResourceOffline;
        r->timer_active = 0u;
    }
    post_resource_notify(r, NotifyResourceStateChange);
    g_last_error = ERROR_SUCCESS;
    return r->state;
}

WASM_EXPORT uint32_t resmon_terminate_resource(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    resmon_resource_t *r;

    if (slot == INFINITE_TIMEOUT) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_resources[slot];
    r->dw_entry_point |= RESDLL_ENTRY_TERMINATE;
    if (r->event_handle != 0u) {
        remove_poll_event_internal(r->event_handle);
    }
    r->timer_active = 0u;
    r->state = ClusterResourceOffline;
    post_resource_notify(r, NotifyResourceStateChange);
    r->dw_entry_point &= ~RESDLL_ENTRY_TERMINATE;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resmon_set_health(uint32_t res_id, uint32_t looks_alive_ok, uint32_t is_alive_ok) {
    uint32_t slot = find_resource_slot(res_id);
    if (slot == INFINITE_TIMEOUT) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_resources[slot].looks_alive_ok = looks_alive_ok ? 1u : 0u;
    g_resources[slot].is_alive_ok = is_alive_ok ? 1u : 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t resmon_add_poll_event(uint32_t res_id, uint32_t event_handle) {
    uint32_t slot = find_resource_slot(res_id);
    if (slot == INFINITE_TIMEOUT) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (g_resources[slot].event_handle != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return add_poll_event_internal(g_resources[slot].event_list_idx, event_handle, slot);
}

WASM_EXPORT uint32_t resmon_remove_poll_event(uint32_t event_handle) {
    return remove_poll_event_internal(event_handle);
}

/* RmpResourceEventSignaled (evntlist.c) */
WASM_EXPORT uint32_t resmon_signal_event(uint32_t event_handle) {
    uint32_t e, i;
    if (g_shutdown) {
        return ERROR_SUCCESS;
    }
    for (e = 0u; e < MAX_EVENT_LISTS; ++e) {
        resmon_event_list_t *el = &g_event_lists[e];
        if (!el->in_use) {
            continue;
        }
        for (i = 0u; i < el->event_count; ++i) {
            if (el->handle[i] == event_handle) {
                uint32_t slot = el->res_slot[i];
                if (slot >= MAX_RESOURCES || !g_resources[slot].in_use) {
                    return ERROR_RESOURCE_NOT_FOUND;
                }
                if (g_resources[slot].state == ClusterResourceOnline) {
                    g_resources[slot].state = ClusterResourceFailed;
                    post_resource_notify(&g_resources[slot], NotifyResourceStateChange);
                }
                return ERROR_SUCCESS;
            }
        }
    }
    return ERROR_RESOURCE_NOT_FOUND;
}

/* RmpComputeNextTimeout (poller.c) */
WASM_EXPORT uint32_t resmon_compute_next_timeout(uint32_t el_idx) {
    uint32_t i, have_bucket = 0u, next_due = INFINITE_TIMEOUT;
    resmon_event_list_t *el;

    if (el_idx >= MAX_EVENT_LISTS || !g_event_lists[el_idx].in_use) {
        return INFINITE_TIMEOUT;
    }
    el = &g_event_lists[el_idx];
    for (i = 0u; i < MAX_BUCKETS_PER_LIST; ++i) {
        if (!el->buckets[i].in_use) {
            continue;
        }
        if (!have_bucket || el->buckets[i].due_ms < next_due) {
            next_due = el->buckets[i].due_ms;
            have_bucket = 1u;
        }
    }
    if (!have_bucket) {
        return INFINITE_TIMEOUT;
    }
    if (next_due > g_now_ms) {
        return next_due - g_now_ms;
    }
    return 0u;
}

/* RmpPollList (poller.c) + pending timer deadline expiration */
WASM_EXPORT uint32_t resmon_poll_step(uint32_t now_ms) {
    uint32_t e, b, i;
    uint32_t next_timeout = INFINITE_TIMEOUT;

    g_now_ms = now_ms;

    /* Expire pending online/offline timers */
    for (i = 0u; i < MAX_RESOURCES; ++i) {
        resmon_resource_t *r = &g_resources[i];
        if (r->in_use && r->timer_active && g_now_ms >= r->timer_due_ms) {
            r->timer_active = 0u;
            r->state = ClusterResourceFailed;
            post_resource_notify(r, NotifyResourceStateChange);
        }
    }

    for (e = 0u; e < MAX_EVENT_LISTS; ++e) {
        resmon_event_list_t *el = &g_event_lists[e];
        uint32_t t;
        if (!el->in_use) {
            continue;
        }
        for (b = 0u; b < MAX_BUCKETS_PER_LIST; ++b) {
            resmon_bucket_t *bk = &el->buckets[b];
            if (!bk->in_use || bk->period_ms == 0u) {
                continue;
            }
            if (g_now_ms >= bk->due_ms) {
                bk->due_ms = g_now_ms + bk->period_ms;
                poll_bucket(e, b);
            }
        }
        t = resmon_compute_next_timeout(e);
        if (t < next_timeout) {
            next_timeout = t;
        }
    }
    return next_timeout;
}

/* s_RmNotifyChanges (notify.c): returns 1 if event dequeued, 0 if empty/shutdown */
WASM_EXPORT uint32_t resmon_pop_notify(void) {
    resmon_notify_t *n;
    if (g_notify_count == 0u) {
        return 0u;
    }
    n = &g_notify_queue[g_notify_head];
    g_notify_head = (g_notify_head + 1u) % NOTIFY_QUEUE_CAP;
    g_notify_count -= 1u;

    if (n->reason == NotifyShutdown) {
        g_shutdown = 1u;
        g_last_notify_key = 0u;
        g_last_notify_reason = NotifyShutdown;
        g_last_notify_state = 0u;
        return 0u;
    }
    g_last_notify_key = n->key;
    g_last_notify_reason = n->reason;
    g_last_notify_state = n->state;
    return 1u;
}

WASM_EXPORT uint32_t resmon_post_shutdown_notify(void) {
    post_notify(0u, NotifyShutdown, 0u);
    return g_notify_count;
}

WASM_EXPORT uint32_t resmon_get_notify_key(void)    { return g_last_notify_key; }
WASM_EXPORT uint32_t resmon_get_notify_reason(void) { return g_last_notify_reason; }
WASM_EXPORT uint32_t resmon_get_notify_state(void)  { return g_last_notify_state; }
WASM_EXPORT uint32_t resmon_get_notify_count(void)  { return g_notify_count; }
WASM_EXPORT uint32_t resmon_get_notify_dropped(void){ return g_notify_dropped; }

/* Resource inspection accessors */
WASM_EXPORT uint32_t resmon_get_state(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    if (slot == INFINITE_TIMEOUT) {
        return ClusterResourceStateUnknown;
    }
    return g_resources[slot].state;
}

WASM_EXPORT uint32_t resmon_get_looks_alive_ms(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    return (slot == INFINITE_TIMEOUT) ? 0u : g_resources[slot].looks_alive_ms;
}

WASM_EXPORT uint32_t resmon_get_is_alive_ms(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    return (slot == INFINITE_TIMEOUT) ? 0u : g_resources[slot].is_alive_ms;
}

WASM_EXPORT uint32_t resmon_get_is_alive_rollover(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    return (slot == INFINITE_TIMEOUT) ? 0u : g_resources[slot].is_alive_rollover;
}

WASM_EXPORT uint32_t resmon_get_looks_alive_calls(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    return (slot == INFINITE_TIMEOUT) ? 0u : g_resources[slot].looks_alive_calls;
}

WASM_EXPORT uint32_t resmon_get_is_alive_calls(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    return (slot == INFINITE_TIMEOUT) ? 0u : g_resources[slot].is_alive_calls;
}

WASM_EXPORT uint32_t resmon_get_checkpoint(uint32_t res_id) {
    uint32_t slot = find_resource_slot(res_id);
    return (slot == INFINITE_TIMEOUT) ? 0u : g_resources[slot].checkpoint;
}

WASM_EXPORT uint32_t resmon_get_event_count(uint32_t el_idx) {
    if (el_idx >= MAX_EVENT_LISTS || !g_event_lists[el_idx].in_use) {
        return 0u;
    }
    return g_event_lists[el_idx].event_count;
}

WASM_EXPORT uint32_t resmon_get_resource_count(uint32_t el_idx) {
    if (el_idx >= MAX_EVENT_LISTS || !g_event_lists[el_idx].in_use) {
        return 0u;
    }
    return g_event_lists[el_idx].num_resources;
}
