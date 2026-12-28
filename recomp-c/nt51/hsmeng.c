/*
 * Standalone freestanding C -> WASM port of NT 5.1 HSM Engine (hsmeng)
 * job, managed resource collection, storage pool, and default policy helpers.
 *
 * Reference NT 5.1 sources:
 *   base/fs/hsm/engine/hsmeng/hsmeng.cpp
 *   base/fs/hsm/engine/hsmeng/hsmdeflt.cpp
 *   base/fs/hsm/engine/hsmeng/hsmmgdrc.cpp
 *   base/fs/hsm/engine/hsmeng/hsmmgdrc.h
 *   base/fs/hsm/engine/hsmeng/hsmmgdrs.h
 *   base/fs/hsm/engine/hsmeng/hsmserv.cpp
 *   base/fs/hsm/engine/hsmeng/hsmserv.h
 *   base/fs/hsm/engine/hsmeng/hsmstgpl.h
 *   base/fs/hsm/engine/inc/engcommn.h
 *   base/fs/hsm/inc/engine.h
 *   base/fs/hsm/inc/job.h
 *   base/fs/hsm/inc/rslimits.h
 *   base/fs/hsm/inc/wsbpstbl.h
 *   base/fs/hsm/types/job/jobdef.idl
 */

#include <stdint.h>

#define HSM_EXPORT(name) __attribute__((export_name(name)))

/* Status codes */
#define HSM_OK                          0u
#define HSM_ERR_NOT_FOUND               1u
#define HSM_ERR_INVALID_PARAM           2u
#define HSM_ERR_FULL                    3u
#define HSM_ERR_DISABLE_RUNNING_JOBS    4u /* HSM_E_DISABLE_RUNNING_JOBS */
#define HSM_ERR_INVALID_STATE           5u
#define HSM_INVALID_ID                  0xFFFFFFFFu

/* base/fs/hsm/types/job/jobdef.idl: HSM_JOB_STATE */
#define HSM_JOB_STATE_ACTIVE            0u
#define HSM_JOB_STATE_CANCELLED         1u
#define HSM_JOB_STATE_CANCELLING        2u
#define HSM_JOB_STATE_DONE              3u
#define HSM_JOB_STATE_FAILED            4u
#define HSM_JOB_STATE_IDLE              5u
#define HSM_JOB_STATE_PAUSED            6u
#define HSM_JOB_STATE_PAUSING           7u
#define HSM_JOB_STATE_RESUMING          8u
#define HSM_JOB_STATE_SKIPPED           9u
#define HSM_JOB_STATE_STARTING          10u
#define HSM_JOB_STATE_SUSPENDED         11u
#define HSM_JOB_STATE_SUSPENDING        12u

/* base/fs/hsm/types/job/jobdef.idl: HSM_JOB_EVENT */
#define HSM_JOB_EVENT_CANCEL            0u
#define HSM_JOB_EVENT_FAIL              1u
#define HSM_JOB_EVENT_LOWER_PRIORITY    2u
#define HSM_JOB_EVENT_PAUSE             3u
#define HSM_JOB_EVENT_RAISE_PRIORITY    4u
#define HSM_JOB_EVENT_RESUME            5u
#define HSM_JOB_EVENT_START             6u
#define HSM_JOB_EVENT_SUSPEND           7u

/* base/fs/hsm/types/job/jobdef.idl: HSM_JOB_PRIORITY */
#define HSM_JOB_PRIORITY_IDLE           0u
#define HSM_JOB_PRIORITY_LOWEST         1u
#define HSM_JOB_PRIORITY_LOW            2u
#define HSM_JOB_PRIORITY_NORMAL         3u
#define HSM_JOB_PRIORITY_HIGH           4u
#define HSM_JOB_PRIORITY_HIGHEST        5u
#define HSM_JOB_PRIORITY_CRITICAL       6u

/* base/fs/hsm/types/job/jobdef.idl: HSM_JOB_DEF_TYPE */
#define HSM_JOB_DEF_TYPE_MANAGE         0u
#define HSM_JOB_DEF_TYPE_RECALL         1u
#define HSM_JOB_DEF_TYPE_TRUNCATE       2u
#define HSM_JOB_DEF_TYPE_UNMANAGE       3u
#define HSM_JOB_DEF_TYPE_VALIDATE       4u
#define HSM_JOB_DEF_TYPE_FULL_UNMANAGE  5u
#define HSM_JOB_DEF_TYPE_QUICK_UNMANAGE 6u

/* base/fs/hsm/types/job/jobdef.idl: HSM_JOB_MEDIA_TYPE */
#define HSM_JOB_MEDIA_TYPE_UNKNOWN      0u
#define HSM_JOB_MEDIA_TYPE_FIXED_MAG    1u
#define HSM_JOB_MEDIA_TYPE_REMOVABLE_MAG 2u
#define HSM_JOB_MEDIA_TYPE_OPTICAL      3u
#define HSM_JOB_MEDIA_TYPE_TAPE         4u

/* base/fs/hsm/inc/job.h: scale and log flags */
#define HSM_JOBSCALE_1                  0x0010u
#define HSM_JOBSCALE_100                0x0640u

#define HSM_JOB_LOG_EVENT               0x00000001u
#define HSM_JOB_LOG_ITEMMOSTFAIL        0x00000002u
#define HSM_JOB_LOG_ITEMALLFAIL         0x00000004u
#define HSM_JOB_LOG_ITEMALL             0x00000008u
#define HSM_JOB_LOG_HR                  0x00000010u
#define HSM_JOB_LOG_MEDIASTATE          0x00000020u
#define HSM_JOB_LOG_PRIORITY            0x00000040u
#define HSM_JOB_LOG_STATE               0x00000080u
#define HSM_JOB_LOG_STRING              0x00000100u
#define HSM_JOB_LOG_NORMAL              (HSM_JOB_LOG_ITEMMOSTFAIL | HSM_JOB_LOG_HR | HSM_JOB_LOG_STATE)

/* base/fs/hsm/inc/rslimits.h */
#define HSMADMIN_DEFAULT_MINSIZE        12u
#define HSMADMIN_DEFAULT_FREESPACE      5u
#define HSMADMIN_DEFAULT_INACTIVITY     180u

#define HSMADMIN_MIN_MINSIZE            2u
#define HSMADMIN_MAX_MINSIZE            32000u
#define HSMADMIN_MIN_FREESPACE          0u
#define HSMADMIN_MAX_FREESPACE          99u
#define HSMADMIN_MIN_INACTIVITY         0u
#define HSMADMIN_MAX_INACTIVITY         999u
#define HSMADMIN_MIN_COPY_SETS          0u
#define HSMADMIN_MAX_COPY_SETS          3u
#define HSMADMIN_MIN_RECALL_LIMIT       1u
#define HSMADMIN_MIN_CONCURRENT_TASKS   1u
#define HSMADMIN_MAX_VOLUMES            512u

/* base/fs/hsm/inc/engine.h */
#define HSM_SEG_REC_TYPE                1u
#define HSM_MEDIA_INFO_REC_TYPE         2u
#define HSM_BAG_INFO_REC_TYPE           3u
#define HSM_BAG_HOLE_REC_TYPE           4u
#define HSM_VOL_ASSIGN_REC_TYPE         5u
#define HSM_MAX_NUMBER_MEDIA_COPIES     3u

/* base/fs/hsm/inc/wsbpstbl.h */
#define DEFAULT_AUTOSAVE_INTERVAL       (5u * 60u * 1000u)

/* base/fs/hsm/engine/hsmeng/hsmserv.cpp */
#define DEFAULT_COPYFILES_USER_LIMIT    10u

/* base/fs/hsm/engine/inc/engcommn.h */
#define HSM_VALUE_TYPE_SEQUENTIAL       0u
#define HSM_VALUE_TYPE_DIRECTACCESS     1u

/* Static table capacities (kept modest inside wasm linear memory) */
#define HSMENG_MAX_JOBS                 32u
#define HSMENG_MAX_POOLS                16u
#define HSMENG_MAX_RESOURCES            64u

typedef struct {
    uint32_t in_use;
    uint32_t def_type;
    uint32_t pool_id;
    uint32_t state;
    uint32_t priority;
    uint32_t log_flags;
    uint32_t transitions;
} HsmJobEntry;

typedef struct {
    uint32_t in_use;
    uint32_t media_type;
    uint32_t num_online_media;
    uint32_t num_media_copies;
} HsmStoragePoolEntry;

typedef struct {
    uint32_t in_use;
    uint32_t resource_id;
    uint32_t hsm_level;
    uint32_t total_mb;
    uint32_t free_mb;
    uint32_t min_size_kb;
    uint32_t free_space_pct;
    uint32_t inactivity_days;
    uint32_t managed_flag;
} HsmManagedResourceEntry;

/* Static engine state matching CHsmServer + collections */
static uint32_t g_autosave_interval;
static uint32_t g_copyfiles_user_limit;
static uint32_t g_trace_settings;
static uint32_t g_trace_on;
static uint32_t g_jobs_enabled;
static uint32_t g_default_job_created;
static uint32_t g_total_transitions;
static uint32_t g_suspend_resume_ops;
static uint32_t g_media_copy_updates;
static uint32_t g_autosave_updates;
static uint32_t g_initialized;

static HsmJobEntry g_jobs[HSMENG_MAX_JOBS];
static HsmStoragePoolEntry g_pools[HSMENG_MAX_POOLS];
static HsmManagedResourceEntry g_resources[HSMENG_MAX_RESOURCES];

static uint32_t clamp_u32(uint32_t v, uint32_t lo, uint32_t hi) {
    if (v < lo) {
        return lo;
    }
    if (v > hi) {
        return hi;
    }
    return v;
}

static void zero_bytes(void *ptr, uint32_t len) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void ensure_init(void) {
    if (g_initialized != 0u) {
        return;
    }
    g_autosave_interval = DEFAULT_AUTOSAVE_INTERVAL;
    g_copyfiles_user_limit = DEFAULT_COPYFILES_USER_LIMIT;
    g_trace_settings = 0u;
    g_trace_on = 0u;
    g_jobs_enabled = 1u;
    g_default_job_created = 0u;
    g_total_transitions = 0u;
    g_suspend_resume_ops = 0u;
    g_media_copy_updates = 0u;
    g_autosave_updates = 0u;
    zero_bytes(g_jobs, (uint32_t)sizeof(g_jobs));
    zero_bytes(g_pools, (uint32_t)sizeof(g_pools));
    zero_bytes(g_resources, (uint32_t)sizeof(g_resources));
    g_initialized = 1u;
}

HSM_EXPORT("hsmeng_reset")
void hsmeng_reset(void) {
    g_initialized = 0u;
    ensure_init();
}

/* base/fs/hsm/inc/job.h: state group predicates */
HSM_EXPORT("hsmeng_job_state_is_active")
uint32_t hsmeng_job_state_is_active(uint32_t state) {
    return (state == HSM_JOB_STATE_ACTIVE ||
            state == HSM_JOB_STATE_CANCELLING ||
            state == HSM_JOB_STATE_PAUSING ||
            state == HSM_JOB_STATE_RESUMING ||
            state == HSM_JOB_STATE_STARTING ||
            state == HSM_JOB_STATE_SUSPENDING) ? 1u : 0u;
}

HSM_EXPORT("hsmeng_job_state_is_done")
uint32_t hsmeng_job_state_is_done(uint32_t state) {
    return (state == HSM_JOB_STATE_DONE ||
            state == HSM_JOB_STATE_CANCELLED ||
            state == HSM_JOB_STATE_FAILED ||
            state == HSM_JOB_STATE_SKIPPED ||
            state == HSM_JOB_STATE_SUSPENDED) ? 1u : 0u;
}

HSM_EXPORT("hsmeng_job_state_is_paused")
uint32_t hsmeng_job_state_is_paused(uint32_t state) {
    return (state == HSM_JOB_STATE_PAUSED) ? 1u : 0u;
}

/* base/fs/hsm/inc/rslimits.h clamp helpers */
HSM_EXPORT("hsmeng_policy_clamp_minsize")
uint32_t hsmeng_policy_clamp_minsize(uint32_t kb) {
    return clamp_u32(kb, HSMADMIN_MIN_MINSIZE, HSMADMIN_MAX_MINSIZE);
}

HSM_EXPORT("hsmeng_policy_clamp_freespace")
uint32_t hsmeng_policy_clamp_freespace(uint32_t pct) {
    return clamp_u32(pct, HSMADMIN_MIN_FREESPACE, HSMADMIN_MAX_FREESPACE);
}

HSM_EXPORT("hsmeng_policy_clamp_inactivity")
uint32_t hsmeng_policy_clamp_inactivity(uint32_t days) {
    return clamp_u32(days, HSMADMIN_MIN_INACTIVITY, HSMADMIN_MAX_INACTIVITY);
}

HSM_EXPORT("hsmeng_policy_clamp_copy_sets")
uint32_t hsmeng_policy_clamp_copy_sets(uint32_t copies) {
    return clamp_u32(copies, HSMADMIN_MIN_COPY_SETS, HSM_MAX_NUMBER_MEDIA_COPIES);
}

/* CHsmServer defaults (hsmserv.cpp, hsmdeflt.cpp) */
HSM_EXPORT("hsmeng_get_autosave_interval")
uint32_t hsmeng_get_autosave_interval(void) {
    ensure_init();
    return g_autosave_interval;
}

HSM_EXPORT("hsmeng_set_autosave_interval")
uint32_t hsmeng_set_autosave_interval(uint32_t ms) {
    ensure_init();
    if (ms != g_autosave_interval) {
        g_autosave_interval = ms;
        g_autosave_updates++;
    }
    return g_autosave_interval;
}

HSM_EXPORT("hsmeng_get_copy_files_user_limit")
uint32_t hsmeng_get_copy_files_user_limit(void) {
    ensure_init();
    return g_copyfiles_user_limit;
}

HSM_EXPORT("hsmeng_set_copy_files_user_limit")
uint32_t hsmeng_set_copy_files_user_limit(uint32_t limit) {
    ensure_init();
    g_copyfiles_user_limit = limit;
    return g_copyfiles_user_limit;
}

/* CHsmServer::GetCopyFilesLimit: max(1, min(m_copyfilesUserLimit, dwNofDrives)) */
HSM_EXPORT("hsmeng_get_copy_files_limit")
uint32_t hsmeng_get_copy_files_limit(uint32_t num_drives) {
    uint32_t m;
    ensure_init();
    m = (g_copyfiles_user_limit < num_drives) ? g_copyfiles_user_limit : num_drives;
    return (m < 1u) ? 1u : m;
}

/* CHsmServer::GetSavedTraceSettings / SetSavedTraceSettings (hsmdeflt.cpp) */
HSM_EXPORT("hsmeng_set_trace_settings")
void hsmeng_set_trace_settings(uint32_t mask, uint32_t on) {
    ensure_init();
    g_trace_settings = mask;
    g_trace_on = (on != 0u) ? 1u : 0u;
}

HSM_EXPORT("hsmeng_get_trace_settings")
uint32_t hsmeng_get_trace_settings(void) {
    ensure_init();
    return g_trace_settings;
}

HSM_EXPORT("hsmeng_get_trace_on")
uint32_t hsmeng_get_trace_on(void) {
    ensure_init();
    return g_trace_on;
}

/* Storage pools (CHsmStoragePool, hsmstgpl.h) */
HSM_EXPORT("hsmeng_pool_create")
uint32_t hsmeng_pool_create(uint32_t media_type, uint32_t num_copies) {
    uint32_t i;
    ensure_init();
    if (media_type > HSM_JOB_MEDIA_TYPE_TAPE) {
        return HSM_INVALID_ID;
    }
    for (i = 0u; i < HSMENG_MAX_POOLS; i++) {
        if (g_pools[i].in_use == 0u) {
            g_pools[i].in_use = 1u;
            g_pools[i].media_type = media_type;
            g_pools[i].num_online_media = 0u;
            g_pools[i].num_media_copies = clamp_u32(num_copies, HSMADMIN_MIN_COPY_SETS, HSM_MAX_NUMBER_MEDIA_COPIES);
            return i;
        }
    }
    return HSM_INVALID_ID;
}

HSM_EXPORT("hsmeng_pool_get_copies")
uint32_t hsmeng_pool_get_copies(uint32_t pool_id) {
    ensure_init();
    if (pool_id >= HSMENG_MAX_POOLS || g_pools[pool_id].in_use == 0u) {
        return HSM_INVALID_ID;
    }
    return g_pools[pool_id].num_media_copies;
}

HSM_EXPORT("hsmeng_pool_set_copies")
uint32_t hsmeng_pool_set_copies(uint32_t pool_id, uint32_t num_copies) {
    ensure_init();
    if (pool_id >= HSMENG_MAX_POOLS || g_pools[pool_id].in_use == 0u) {
        return HSM_ERR_NOT_FOUND;
    }
    if (num_copies > HSM_MAX_NUMBER_MEDIA_COPIES) {
        return HSM_ERR_INVALID_PARAM;
    }
    g_pools[pool_id].num_media_copies = num_copies;
    g_media_copy_updates++;
    return HSM_OK;
}

HSM_EXPORT("hsmeng_pool_count")
uint32_t hsmeng_pool_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    ensure_init();
    for (i = 0u; i < HSMENG_MAX_POOLS; i++) {
        if (g_pools[i].in_use != 0u) {
            count++;
        }
    }
    return count;
}

/* Jobs (jobdef.idl, hsmdeflt.cpp, hsmserv.cpp) */
HSM_EXPORT("hsmeng_job_create")
uint32_t hsmeng_job_create(uint32_t def_type, uint32_t pool_id, uint32_t priority) {
    uint32_t i;
    ensure_init();
    if (def_type > HSM_JOB_DEF_TYPE_QUICK_UNMANAGE) {
        return HSM_INVALID_ID;
    }
    if (pool_id >= HSMENG_MAX_POOLS || g_pools[pool_id].in_use == 0u) {
        return HSM_INVALID_ID;
    }
    for (i = 0u; i < HSMENG_MAX_JOBS; i++) {
        if (g_jobs[i].in_use == 0u) {
            g_jobs[i].in_use = 1u;
            g_jobs[i].def_type = def_type;
            g_jobs[i].pool_id = pool_id;
            g_jobs[i].state = HSM_JOB_STATE_IDLE;
            g_jobs[i].priority = clamp_u32(priority, HSM_JOB_PRIORITY_IDLE, HSM_JOB_PRIORITY_CRITICAL);
            g_jobs[i].log_flags = HSM_JOB_LOG_NORMAL;
            g_jobs[i].transitions = 0u;
            return i;
        }
    }
    return HSM_INVALID_ID;
}

/* CHsmServer::CreateDefaultJobs (hsmdeflt.cpp) */
HSM_EXPORT("hsmeng_create_default_jobs")
uint32_t hsmeng_create_default_jobs(void) {
    uint32_t pool_id = HSM_INVALID_ID;
    uint32_t i;
    ensure_init();
    if (g_default_job_created != 0u) {
        return HSM_OK;
    }
    for (i = 0u; i < HSMENG_MAX_POOLS; i++) {
        if (g_pools[i].in_use != 0u) {
            pool_id = i;
            break;
        }
    }
    if (pool_id == HSM_INVALID_ID) {
        pool_id = hsmeng_pool_create(HSM_JOB_MEDIA_TYPE_UNKNOWN, 0u);
        if (pool_id == HSM_INVALID_ID) {
            return HSM_ERR_FULL;
        }
    }
    i = hsmeng_job_create(HSM_JOB_DEF_TYPE_MANAGE, pool_id, HSM_JOB_PRIORITY_NORMAL);
    if (i == HSM_INVALID_ID) {
        return HSM_ERR_FULL;
    }
    g_default_job_created = 1u;
    return HSM_OK;
}

HSM_EXPORT("hsmeng_job_count")
uint32_t hsmeng_job_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    ensure_init();
    for (i = 0u; i < HSMENG_MAX_JOBS; i++) {
        if (g_jobs[i].in_use != 0u) {
            count++;
        }
    }
    return count;
}

HSM_EXPORT("hsmeng_job_get_state")
uint32_t hsmeng_job_get_state(uint32_t job_id) {
    ensure_init();
    if (job_id >= HSMENG_MAX_JOBS || g_jobs[job_id].in_use == 0u) {
        return HSM_INVALID_ID;
    }
    return g_jobs[job_id].state;
}

HSM_EXPORT("hsmeng_job_get_priority")
uint32_t hsmeng_job_get_priority(uint32_t job_id) {
    ensure_init();
    if (job_id >= HSMENG_MAX_JOBS || g_jobs[job_id].in_use == 0u) {
        return HSM_INVALID_ID;
    }
    return g_jobs[job_id].priority;
}

HSM_EXPORT("hsmeng_job_apply_event")
uint32_t hsmeng_job_apply_event(uint32_t job_id, uint32_t event) {
    HsmJobEntry *j;
    uint32_t next;
    ensure_init();
    if (job_id >= HSMENG_MAX_JOBS || g_jobs[job_id].in_use == 0u) {
        return HSM_INVALID_ID;
    }
    j = &g_jobs[job_id];
    next = j->state;

    switch (event) {
        case HSM_JOB_EVENT_RAISE_PRIORITY:
            if (j->priority < HSM_JOB_PRIORITY_CRITICAL) {
                j->priority++;
                j->transitions++;
                g_total_transitions++;
            }
            return j->state;
        case HSM_JOB_EVENT_LOWER_PRIORITY:
            if (j->priority > HSM_JOB_PRIORITY_IDLE) {
                j->priority--;
                j->transitions++;
                g_total_transitions++;
            }
            return j->state;
        case HSM_JOB_EVENT_START:
            if (g_jobs_enabled == 0u) {
                return HSM_INVALID_ID;
            }
            if (j->state == HSM_JOB_STATE_IDLE ||
                hsmeng_job_state_is_done(j->state) != 0u) {
                next = HSM_JOB_STATE_STARTING;
            }
            break;
        case HSM_JOB_EVENT_PAUSE:
            if (j->state == HSM_JOB_STATE_ACTIVE || j->state == HSM_JOB_STATE_STARTING) {
                next = HSM_JOB_STATE_PAUSED;
            }
            break;
        case HSM_JOB_EVENT_RESUME:
            if (j->state == HSM_JOB_STATE_PAUSED || j->state == HSM_JOB_STATE_SUSPENDED) {
                next = HSM_JOB_STATE_ACTIVE;
                g_suspend_resume_ops++;
            }
            break;
        case HSM_JOB_EVENT_SUSPEND:
            if (j->state == HSM_JOB_STATE_ACTIVE || j->state == HSM_JOB_STATE_STARTING) {
                next = HSM_JOB_STATE_SUSPENDED;
                g_suspend_resume_ops++;
            }
            break;
        case HSM_JOB_EVENT_CANCEL:
            if (hsmeng_job_state_is_active(j->state) != 0u ||
                j->state == HSM_JOB_STATE_PAUSED) {
                next = HSM_JOB_STATE_CANCELLED;
            }
            break;
        case HSM_JOB_EVENT_FAIL:
            if (hsmeng_job_state_is_active(j->state) != 0u ||
                j->state == HSM_JOB_STATE_PAUSED) {
                next = HSM_JOB_STATE_FAILED;
            }
            break;
        default:
            return HSM_INVALID_ID;
    }

    if (next == j->state) {
        return HSM_INVALID_ID;
    }
    j->state = next;
    j->transitions++;
    g_total_transitions++;
    return next;
}

/* Promote STARTING->ACTIVE or finish ACTIVE->DONE/FAILED */
HSM_EXPORT("hsmeng_job_step")
uint32_t hsmeng_job_step(uint32_t job_id, uint32_t complete_mode) {
    HsmJobEntry *j;
    ensure_init();
    if (job_id >= HSMENG_MAX_JOBS || g_jobs[job_id].in_use == 0u) {
        return HSM_INVALID_ID;
    }
    j = &g_jobs[job_id];
    if (complete_mode == 0u && j->state == HSM_JOB_STATE_STARTING) {
        j->state = HSM_JOB_STATE_ACTIVE;
        j->transitions++;
        g_total_transitions++;
        return j->state;
    }
    if (j->state == HSM_JOB_STATE_ACTIVE || j->state == HSM_JOB_STATE_STARTING) {
        j->state = (complete_mode == 2u) ? HSM_JOB_STATE_FAILED : HSM_JOB_STATE_DONE;
        j->transitions++;
        g_total_transitions++;
        return j->state;
    }
    return HSM_INVALID_ID;
}

/* CHsmServer::AreJobsEnabled / EnableAllJobs / DisableAllJobs (hsmserv.cpp) */
HSM_EXPORT("hsmeng_are_jobs_enabled")
uint32_t hsmeng_are_jobs_enabled(void) {
    ensure_init();
    return g_jobs_enabled;
}

static void restart_suspended_jobs(void) {
    uint32_t i;
    for (i = 0u; i < HSMENG_MAX_JOBS; i++) {
        if (g_jobs[i].in_use != 0u && g_jobs[i].state == HSM_JOB_STATE_SUSPENDED) {
            g_jobs[i].state = HSM_JOB_STATE_STARTING;
            g_jobs[i].transitions++;
            g_total_transitions++;
            g_suspend_resume_ops++;
        }
    }
}

HSM_EXPORT("hsmeng_enable_all_jobs")
uint32_t hsmeng_enable_all_jobs(void) {
    ensure_init();
    g_jobs_enabled = 1u;
    restart_suspended_jobs();
    return HSM_OK;
}

HSM_EXPORT("hsmeng_disable_all_jobs")
uint32_t hsmeng_disable_all_jobs(void) {
    uint32_t i;
    ensure_init();
    g_jobs_enabled = 0u;
    for (i = 0u; i < HSMENG_MAX_JOBS; i++) {
        if (g_jobs[i].in_use != 0u) {
            uint32_t st = g_jobs[i].state;
            if (st == HSM_JOB_STATE_ACTIVE || st == HSM_JOB_STATE_STARTING) {
                g_jobs_enabled = 1u;
                restart_suspended_jobs();
                return HSM_ERR_DISABLE_RUNNING_JOBS;
            }
        }
    }
    return HSM_OK;
}

/* Managed resource collection (CHsmManagedResourceCollection, hsmmgdrc.cpp) */
static uint32_t find_resource_slot(uint32_t resource_id) {
    uint32_t i;
    for (i = 0u; i < HSMENG_MAX_RESOURCES; i++) {
        if (g_resources[i].in_use != 0u && g_resources[i].resource_id == resource_id) {
            return i;
        }
    }
    return HSM_INVALID_ID;
}

HSM_EXPORT("hsmeng_resource_add")
uint32_t hsmeng_resource_add(uint32_t resource_id, uint32_t hsm_level, uint32_t total_mb, uint32_t free_mb) {
    uint32_t i;
    ensure_init();
    if (find_resource_slot(resource_id) != HSM_INVALID_ID) {
        return HSM_INVALID_ID;
    }
    for (i = 0u; i < HSMENG_MAX_RESOURCES; i++) {
        if (g_resources[i].in_use == 0u) {
            g_resources[i].in_use = 1u;
            g_resources[i].resource_id = resource_id;
            g_resources[i].hsm_level = hsm_level;
            g_resources[i].total_mb = total_mb;
            g_resources[i].free_mb = (free_mb <= total_mb) ? free_mb : total_mb;
            g_resources[i].min_size_kb = HSMADMIN_DEFAULT_MINSIZE;
            g_resources[i].free_space_pct = HSMADMIN_DEFAULT_FREESPACE;
            g_resources[i].inactivity_days = HSMADMIN_DEFAULT_INACTIVITY;
            g_resources[i].managed_flag = 1u;
            return i;
        }
    }
    return HSM_INVALID_ID;
}

HSM_EXPORT("hsmeng_resource_remove")
uint32_t hsmeng_resource_remove(uint32_t resource_id) {
    uint32_t slot;
    ensure_init();
    slot = find_resource_slot(resource_id);
    if (slot == HSM_INVALID_ID) {
        return HSM_ERR_NOT_FOUND;
    }
    g_resources[slot].managed_flag = 0u;
    g_resources[slot].in_use = 0u;
    return HSM_OK;
}

HSM_EXPORT("hsmeng_resource_delete_all")
void hsmeng_resource_delete_all(void) {
    uint32_t i;
    ensure_init();
    /* Matches CHsmManagedResourceCollection::DeleteAllAndRelease: clears entries without unmanaging */
    for (i = 0u; i < HSMENG_MAX_RESOURCES; i++) {
        g_resources[i].in_use = 0u;
    }
}

HSM_EXPORT("hsmeng_resource_count")
uint32_t hsmeng_resource_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    ensure_init();
    for (i = 0u; i < HSMENG_MAX_RESOURCES; i++) {
        if (g_resources[i].in_use != 0u) {
            count++;
        }
    }
    return count;
}

HSM_EXPORT("hsmeng_resource_set_policy")
uint32_t hsmeng_resource_set_policy(uint32_t resource_id, uint32_t min_size_kb, uint32_t free_space_pct, uint32_t inactivity_days) {
    uint32_t slot;
    ensure_init();
    slot = find_resource_slot(resource_id);
    if (slot == HSM_INVALID_ID) {
        return HSM_ERR_NOT_FOUND;
    }
    if (min_size_kb < HSMADMIN_MIN_MINSIZE || min_size_kb > HSMADMIN_MAX_MINSIZE ||
        free_space_pct > HSMADMIN_MAX_FREESPACE ||
        inactivity_days > HSMADMIN_MAX_INACTIVITY) {
        return HSM_ERR_INVALID_PARAM;
    }
    g_resources[slot].min_size_kb = min_size_kb;
    g_resources[slot].free_space_pct = free_space_pct;
    g_resources[slot].inactivity_days = inactivity_days;
    return HSM_OK;
}

HSM_EXPORT("hsmeng_resource_update_space")
uint32_t hsmeng_resource_update_space(uint32_t resource_id, uint32_t total_mb, uint32_t free_mb) {
    uint32_t slot;
    ensure_init();
    slot = find_resource_slot(resource_id);
    if (slot == HSM_INVALID_ID) {
        return HSM_ERR_NOT_FOUND;
    }
    g_resources[slot].total_mb = total_mb;
    g_resources[slot].free_mb = (free_mb <= total_mb) ? free_mb : total_mb;
    return HSM_OK;
}

HSM_EXPORT("hsmeng_resource_get_free_pct")
uint32_t hsmeng_resource_get_free_pct(uint32_t resource_id) {
    uint32_t slot;
    uint32_t total;
    ensure_init();
    slot = find_resource_slot(resource_id);
    if (slot == HSM_INVALID_ID) {
        return HSM_INVALID_ID;
    }
    total = g_resources[slot].total_mb;
    if (total == 0u) {
        return 0u;
    }
    return (g_resources[slot].free_mb * 100u) / total;
}

HSM_EXPORT("hsmeng_resource_check_threshold")
uint32_t hsmeng_resource_check_threshold(uint32_t resource_id) {
    uint32_t slot;
    uint32_t free_pct;
    ensure_init();
    slot = find_resource_slot(resource_id);
    if (slot == HSM_INVALID_ID) {
        return HSM_INVALID_ID;
    }
    if (g_resources[slot].total_mb == 0u) {
        return 0u;
    }
    free_pct = (g_resources[slot].free_mb * 100u) / g_resources[slot].total_mb;
    return (free_pct < g_resources[slot].free_space_pct) ? 1u : 0u;
}

HSM_EXPORT("hsmeng_resource_get_level")
uint32_t hsmeng_resource_get_level(uint32_t resource_id) {
    uint32_t slot;
    ensure_init();
    slot = find_resource_slot(resource_id);
    if (slot == HSM_INVALID_ID) {
        return HSM_INVALID_ID;
    }
    return g_resources[slot].hsm_level;
}

HSM_EXPORT("hsmeng_get_stats")
uint32_t hsmeng_get_stats(uint32_t which) {
    uint32_t i;
    uint32_t n = 0u;
    ensure_init();
    switch (which) {
        case 0u:
            for (i = 0u; i < HSMENG_MAX_JOBS; i++) {
                if (g_jobs[i].in_use != 0u && hsmeng_job_state_is_active(g_jobs[i].state) != 0u) {
                    n++;
                }
            }
            return n;
        case 1u:
            return hsmeng_resource_count();
        case 2u:
            return hsmeng_pool_count();
        case 3u:
            return g_total_transitions;
        case 4u:
            return g_media_copy_updates;
        case 5u:
            return g_suspend_resume_ops;
        case 6u:
            return g_autosave_updates;
        case 7u:
            return g_jobs_enabled;
        default:
            return HSM_INVALID_ID;
    }
}
