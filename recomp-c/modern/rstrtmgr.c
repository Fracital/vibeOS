/*
 * Modern Windows rstrtmgr.dll (Restart Manager) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Restart Manager SDK contracts:
 *       restartmanager.h (RmStartSession, RmJoinSession, RmEndSession,
 *                         RmRegisterResources, RmGetList, RmShutdown,
 *                         RmRestart, RmCancelCurrentTask, RmAddFilter,
 *                         RmRemoveFilter, RmGetFilterList,
 *                         RM_UNIQUE_PROCESS, RM_PROCESS_INFO, RM_APP_TYPE,
 *                         RM_SHUTDOWN_TYPE, RM_APP_STATUS, RM_REBOOT_REASON,
 *                         RM_FILTER_ACTION, RM_FILTER_TRIGGER, RM_FILTER_INFO,
 *                         CCH_RM_SESSION_KEY, CCH_RM_MAX_APP_NAME,
 *                         CCH_RM_MAX_SVC_NAME, RM_SESSION_KEY_LEN,
 *                         RM_INVALID_TS_SESSION, RM_INVALID_PROCESS)
 *       winerror.h       (ERROR_SUCCESS, ERROR_ACCESS_DENIED,
 *                         ERROR_INVALID_HANDLE, ERROR_NOT_ENOUGH_MEMORY,
 *                         ERROR_OUTOFMEMORY, ERROR_INVALID_PARAMETER,
 *                         ERROR_INSUFFICIENT_BUFFER, ERROR_ALREADY_EXISTS,
 *                         ERROR_MORE_DATA, ERROR_FAIL_SHUTDOWN,
 *                         ERROR_FAIL_RESTART, ERROR_MAX_SESSIONS_REACHED,
 *                         ERROR_CANCELLED, ERROR_NOT_FOUND,
 *                         ERROR_SERVICE_DOES_NOT_EXIST)
 *
 * Zero imports, static pools, real session/resource/filter/shutdown/restart
 * state machines, honest empty affected-app list when no system processes or
 * file locks are registered, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / Restart Manager types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t UINT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t BOOL;
typedef uint32_t *LPDWORD;
typedef int32_t  LONG;
typedef uint64_t UINT64;

#define RM_TRUE  1u
#define RM_FALSE 0u

/* ---- Win32 Error Codes (winerror.h) ---- */

#define ERROR_SUCCESS                0u
#define ERROR_ACCESS_DENIED          5u
#define ERROR_INVALID_HANDLE         6u
#define ERROR_NOT_ENOUGH_MEMORY      8u
#define ERROR_OUTOFMEMORY            14u
#define ERROR_INVALID_PARAMETER      87u
#define ERROR_INSUFFICIENT_BUFFER    122u
#define ERROR_ALREADY_EXISTS         183u
#define ERROR_MORE_DATA              234u
#define ERROR_FAIL_SHUTDOWN          350u
#define ERROR_FAIL_RESTART           351u
#define ERROR_MAX_SESSIONS_REACHED   353u
#define ERROR_SERVICE_DOES_NOT_EXIST 1060u
#define ERROR_NOT_FOUND              1168u
#define ERROR_CANCELLED              1223u

/* ---- Restart Manager Constants (restartmanager.h) ---- */

#define RM_SESSION_KEY_LEN       16u
#define CCH_RM_SESSION_KEY       (RM_SESSION_KEY_LEN * 2u) /* 32 hex chars */
#define CCH_RM_MAX_APP_NAME      255u
#define CCH_RM_MAX_SVC_NAME      63u
#define RM_INVALID_TS_SESSION    0xFFFFFFFFu
#define RM_INVALID_PROCESS       0xFFFFFFFFu

/* ---- RM_APP_TYPE (restartmanager.h) ---- */

#define RmUnknownApp   0u
#define RmMainWindow   1u
#define RmOtherWindow  2u
#define RmService      3u
#define RmExplorer     4u
#define RmConsole      5u
#define RmCritical     1000u

/* ---- RM_SHUTDOWN_TYPE (restartmanager.h) ---- */

#define RmForceShutdown          0x1u
#define RmShutdownOnlyRegistered 0x10u
#define RM_SHUTDOWN_FLAGS_MASK   (RmForceShutdown | RmShutdownOnlyRegistered)

/* ---- RM_APP_STATUS (restartmanager.h) ---- */

#define RmStatusUnknown        0x0u
#define RmStatusRunning        0x1u
#define RmStatusStopped        0x2u
#define RmStatusStoppedOther   0x4u
#define RmStatusRestarted      0x8u
#define RmStatusErrorOnStop    0x10u
#define RmStatusErrorOnRestart 0x20u
#define RmStatusShutdownMasked 0x40u
#define RmStatusRestartMasked  0x80u

/* ---- RM_REBOOT_REASON (restartmanager.h) ---- */

#define RmRebootReasonNone             0x0u
#define RmRebootReasonPermissionDenied 0x1u
#define RmRebootReasonSessionMismatch  0x2u
#define RmRebootReasonCriticalProcess  0x4u
#define RmRebootReasonCriticalService  0x8u
#define RmRebootReasonDetectedSelf     0x10u

/* ---- RM_FILTER_ACTION (restartmanager.h) ---- */

#define RmInvalidFilterAction 0u
#define RmNoRestart           1u
#define RmNoShutdown          2u

/* ---- RM_FILTER_TRIGGER (restartmanager.h) ---- */

#define RmFilterTriggerInvalid 0u
#define RmFilterTriggerFile    1u
#define RmFilterTriggerProcess 2u
#define RmFilterTriggerService 3u

/* ---- Session State Machine ---- */

#define RM_STATE_FREE        0u
#define RM_STATE_OPEN        1u
#define RM_STATE_REGISTERED  2u
#define RM_STATE_SHUTDOWN    3u
#define RM_STATE_RESTARTED   4u
#define RM_STATE_CANCELLED   5u

/* ---- ABI Structs (restartmanager.h, wasm32 ILP32) ---- */

typedef struct RM_FILETIME {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} RM_FILETIME;

typedef struct RM_UNIQUE_PROCESS {
    DWORD       dwProcessId;
    RM_FILETIME ProcessStartTime;
} RM_UNIQUE_PROCESS;

typedef struct RM_PROCESS_INFO {
    RM_UNIQUE_PROCESS Process;
    WCHAR             strAppName[CCH_RM_MAX_APP_NAME + 1u];
    WCHAR             strServiceShortName[CCH_RM_MAX_SVC_NAME + 1u];
    DWORD             ApplicationType;
    ULONG             AppStatus;
    DWORD             TSSessionId;
    BOOL              bRestartable;
} RM_PROCESS_INFO;

/* Serialized filter entry returned by RmGetFilterList */
typedef struct RM_FILTER_INFO_WIRE {
    DWORD FilterAction;
    DWORD FilterTrigger;
    DWORD dwProcessId;
    DWORD dwStartTimeLow;
    DWORD dwStartTimeHigh;
    DWORD strOffset;
} RM_FILTER_INFO_WIRE;

/* ---- Static Pool Limits ---- */

#define RM_MAX_SESSIONS        16u
#define RM_MAX_REG_FILES       64u
#define RM_MAX_REG_PROCS       32u
#define RM_MAX_REG_SVCS        32u
#define RM_MAX_FILTERS         32u
#define RM_MAX_PATH_CHARS      260u
#define RM_MAX_SYS_PROCS       64u
#define RM_MAX_SYS_FILE_LOCKS  128u
#define RM_MAX_AFFECTED_CACHE  64u
#define RM_SCRATCH_HEAP_BYTES  65536u
#define RM_HANDLE_BASE         0x524D0001u

/* ---- Internal Records ---- */

typedef struct rm_path_entry {
    BYTE  in_use;
    WCHAR path[RM_MAX_PATH_CHARS];
} rm_path_entry;

typedef struct rm_svc_entry {
    BYTE  in_use;
    WCHAR name[CCH_RM_MAX_SVC_NAME + 1u];
} rm_svc_entry;

typedef struct rm_proc_entry {
    BYTE              in_use;
    RM_UNIQUE_PROCESS proc;
} rm_proc_entry;

typedef struct rm_filter_entry {
    BYTE              in_use;
    DWORD             action;
    DWORD             trigger;
    RM_UNIQUE_PROCESS proc;
    WCHAR             text[RM_MAX_PATH_CHARS];
} rm_filter_entry;

typedef struct rm_snapshot_entry {
    BYTE              in_use;
    DWORD             sys_index;
    RM_UNIQUE_PROCESS proc;
    ULONG             status;
    BOOL              was_running;
    BOOL              masked_shutdown;
    BOOL              masked_restart;
    BOOL              restartable;
    DWORD             reboot_reasons;
} rm_snapshot_entry;

typedef struct rm_session {
    BYTE              in_use;
    DWORD             handle;
    DWORD             state;
    DWORD             flags;
    DWORD             ref_count;
    DWORD             progress;
    DWORD             reboot_reasons;
    DWORD             last_shutdown_flags;
    DWORD             last_restart_flags;
    BYTE              cancel_requested;
    WCHAR             key_hex[CCH_RM_SESSION_KEY + 1u];
    DWORD             file_count;
    DWORD             proc_count;
    DWORD             svc_count;
    DWORD             filter_count;
    DWORD             snapshot_count;
    rm_path_entry     files[RM_MAX_REG_FILES];
    rm_proc_entry     procs[RM_MAX_REG_PROCS];
    rm_svc_entry      svcs[RM_MAX_REG_SVCS];
    rm_filter_entry   filters[RM_MAX_FILTERS];
    rm_snapshot_entry snapshots[RM_MAX_AFFECTED_CACHE];
} rm_session;

typedef struct rm_sys_proc {
    BYTE              in_use;
    RM_UNIQUE_PROCESS proc;
    WCHAR             app_name[CCH_RM_MAX_APP_NAME + 1u];
    WCHAR             svc_name[CCH_RM_MAX_SVC_NAME + 1u];
    DWORD             app_type;
    ULONG             status;
    DWORD             ts_session_id;
    BOOL              restartable;
    BYTE              is_critical;
    BYTE              has_permission;
} rm_sys_proc;

typedef struct rm_sys_file_lock {
    BYTE              in_use;
    RM_UNIQUE_PROCESS proc;
    WCHAR             path[RM_MAX_PATH_CHARS];
} rm_sys_file_lock;

typedef struct rm_global_state {
    BYTE             initialized;
    DWORD            last_error;
    DWORD            session_seq;
    UINT64           rng_state;
    DWORD            current_pid;
    DWORD            current_ts_session;
    BYTE             is_elevated;
    DWORD            heap_offset;
    rm_session       sessions[RM_MAX_SESSIONS];
    rm_sys_proc      sys_procs[RM_MAX_SYS_PROCS];
    rm_sys_file_lock sys_locks[RM_MAX_SYS_FILE_LOCKS];
    BYTE             scratch_heap[RM_SCRATCH_HEAP_BYTES];
} rm_global_state;

static rm_global_state g_rm;

/* ---- Freestanding Memory & UTF-16LE Helpers ---- */

INTERNAL void rm_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = val;
    }
}

INTERNAL void rm_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL DWORD rm_wlen(const WCHAR *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

INTERNAL void rm_wcopy(WCHAR *dst, DWORD cap, const WCHAR *src) {
    DWORD i = 0u;
    if (!dst || cap == 0u) {
        return;
    }
    if (!src) {
        dst[0] = 0u;
        return;
    }
    while (i + 1u < cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
}

INTERNAL WCHAR rm_wtolower(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + 32u);
    }
    if (c == (WCHAR)'/') {
        return (WCHAR)'\\';
    }
    return c;
}

INTERNAL BYTE rm_weq_ci(const WCHAR *a, const WCHAR *b) {
    DWORD i = 0u;
    if (!a || !b) {
        return 0u;
    }
    for (;;) {
        WCHAR ca = rm_wtolower(a[i]);
        WCHAR cb = rm_wtolower(b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
        i++;
    }
}

INTERNAL BYTE rm_proc_eq(const RM_UNIQUE_PROCESS *a, const RM_UNIQUE_PROCESS *b) {
    if (!a || !b) {
        return 0u;
    }
    if (a->dwProcessId != b->dwProcessId) {
        return 0u;
    }
    /* Match start time if either caller provided a non-zero timestamp */
    if ((a->ProcessStartTime.dwLowDateTime != 0u || a->ProcessStartTime.dwHighDateTime != 0u) &&
        (b->ProcessStartTime.dwLowDateTime != 0u || b->ProcessStartTime.dwHighDateTime != 0u)) {
        if (a->ProcessStartTime.dwLowDateTime != b->ProcessStartTime.dwLowDateTime ||
            a->ProcessStartTime.dwHighDateTime != b->ProcessStartTime.dwHighDateTime) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL UINT64 rm_splitmix64_next(UINT64 *state) {
    UINT64 z = (*state += 0x9E3779B97F4A7C15ULL);
    z = (z ^ (z >> 30u)) * 0xBF58476D1CE4E5B9ULL;
    z = (z ^ (z >> 27u)) * 0x94D049BB133111EBULL;
    return z ^ (z >> 31u);
}

INTERNAL void rm_ensure_init(void) {
    if (!g_rm.initialized) {
        rm_memset(&g_rm, 0, sizeof(g_rm));
        g_rm.initialized = 1u;
        g_rm.rng_state = 0x524D534553533031ULL; /* "RMSESS01" */
        g_rm.is_elevated = 1u;
        g_rm.current_ts_session = 1u;
    }
}

INTERNAL void rm_gen_session_key(WCHAR out_key[CCH_RM_SESSION_KEY + 1u]) {
    static const WCHAR hex[16] = {
        '0', '1', '2', '3', '4', '5', '6', '7',
        '8', '9', 'A', 'B', 'C', 'D', 'E', 'F'
    };
    UINT64 hi = rm_splitmix64_next(&g_rm.rng_state);
    UINT64 lo = rm_splitmix64_next(&g_rm.rng_state);
    BYTE raw[RM_SESSION_KEY_LEN];
    DWORD i;

    for (i = 0u; i < 8u; i++) {
        raw[i]      = (BYTE)((hi >> (i * 8u)) & 0xFFu);
        raw[i + 8u] = (BYTE)((lo >> (i * 8u)) & 0xFFu);
    }
    /* Stamp UUID v4 version and RFC 4122 variant bits into session GUID */
    raw[6] = (BYTE)((raw[6] & 0x0Fu) | 0x40u);
    raw[8] = (BYTE)((raw[8] & 0x3Fu) | 0x80u);

    for (i = 0u; i < RM_SESSION_KEY_LEN; i++) {
        out_key[i * 2u]      = hex[(raw[i] >> 4u) & 0x0Fu];
        out_key[i * 2u + 1u] = hex[raw[i] & 0x0Fu];
    }
    out_key[CCH_RM_SESSION_KEY] = 0u;
}

INTERNAL rm_session *rm_find_session(DWORD handle) {
    DWORD i;
    if (handle < RM_HANDLE_BASE) {
        return (rm_session *)0;
    }
    i = handle - RM_HANDLE_BASE;
    if (i >= RM_MAX_SESSIONS) {
        return (rm_session *)0;
    }
    if (!g_rm.sessions[i].in_use || g_rm.sessions[i].handle != handle) {
        return (rm_session *)0;
    }
    return &g_rm.sessions[i];
}

INTERNAL DWORD rm_find_sys_proc_index(const RM_UNIQUE_PROCESS *proc) {
    DWORD i;
    for (i = 0u; i < RM_MAX_SYS_PROCS; i++) {
        if (g_rm.sys_procs[i].in_use && rm_proc_eq(&g_rm.sys_procs[i].proc, proc)) {
            return i;
        }
    }
    return RM_INVALID_PROCESS;
}

INTERNAL DWORD rm_compute_reboot_reasons(const rm_sys_proc *sp) {
    DWORD reasons = RmRebootReasonNone;
    if (!sp) {
        return reasons;
    }
    if (sp->app_type == RmCritical || sp->is_critical) {
        if (sp->app_type == RmService || sp->svc_name[0] != 0u) {
            reasons |= RmRebootReasonCriticalService;
        } else {
            reasons |= RmRebootReasonCriticalProcess;
        }
    }
    if (sp->app_type == RmService && sp->is_critical) {
        reasons |= RmRebootReasonCriticalService;
    }
    if (g_rm.current_pid != 0u && sp->proc.dwProcessId == g_rm.current_pid) {
        reasons |= RmRebootReasonDetectedSelf;
    }
    if (g_rm.current_ts_session != RM_INVALID_TS_SESSION &&
        sp->ts_session_id != RM_INVALID_TS_SESSION &&
        sp->ts_session_id != g_rm.current_ts_session) {
        reasons |= RmRebootReasonSessionMismatch;
    }
    if (!g_rm.is_elevated || !sp->has_permission) {
        reasons |= RmRebootReasonPermissionDenied;
    }
    return reasons;
}

INTERNAL BYTE rm_proc_matches_filter(const rm_session *sess,
                                     const rm_sys_proc *sp,
                                     DWORD filter_action) {
    DWORD i;
    for (i = 0u; i < RM_MAX_FILTERS; i++) {
        const rm_filter_entry *fe = &sess->filters[i];
        if (!fe->in_use || fe->action != filter_action) {
            continue;
        }
        if (fe->trigger == RmFilterTriggerProcess) {
            if (rm_proc_eq(&fe->proc, &sp->proc)) {
                return 1u;
            }
        } else if (fe->trigger == RmFilterTriggerService) {
            if (sp->svc_name[0] != 0u && rm_weq_ci(fe->text, sp->svc_name)) {
                return 1u;
            }
        } else if (fe->trigger == RmFilterTriggerFile) {
            DWORD j;
            if (rm_weq_ci(fe->text, sp->app_name)) {
                return 1u;
            }
            for (j = 0u; j < RM_MAX_SYS_FILE_LOCKS; j++) {
                if (g_rm.sys_locks[j].in_use &&
                    rm_proc_eq(&g_rm.sys_locks[j].proc, &sp->proc) &&
                    rm_weq_ci(fe->text, g_rm.sys_locks[j].path)) {
                    return 1u;
                }
            }
        }
    }
    return 0u;
}

INTERNAL BYTE rm_proc_is_affected(const rm_session *sess, const rm_sys_proc *sp) {
    DWORD i;

    /* 1. Directly registered processes */
    for (i = 0u; i < RM_MAX_REG_PROCS; i++) {
        if (sess->procs[i].in_use && rm_proc_eq(&sess->procs[i].proc, &sp->proc)) {
            return 1u;
        }
    }

    /* 2. Directly registered services */
    if (sp->svc_name[0] != 0u) {
        for (i = 0u; i < RM_MAX_REG_SVCS; i++) {
            if (sess->svcs[i].in_use && rm_weq_ci(sess->svcs[i].name, sp->svc_name)) {
                return 1u;
            }
        }
    }

    /* 3. Processes holding locks on registered files */
    for (i = 0u; i < RM_MAX_REG_FILES; i++) {
        DWORD j;
        if (!sess->files[i].in_use) {
            continue;
        }
        for (j = 0u; j < RM_MAX_SYS_FILE_LOCKS; j++) {
            if (g_rm.sys_locks[j].in_use &&
                rm_proc_eq(&g_rm.sys_locks[j].proc, &sp->proc) &&
                rm_weq_ci(sess->files[i].path, g_rm.sys_locks[j].path)) {
                return 1u;
            }
        }
    }

    return 0u;
}

INTERNAL BYTE rm_is_valid_filter_key(const WCHAR *strModuleName,
                                     const RM_UNIQUE_PROCESS *pProcess,
                                     const WCHAR *strServiceShortName,
                                     DWORD *out_trigger) {
    DWORD set_count = 0u;
    DWORD trigger = RmFilterTriggerInvalid;
    if (strModuleName && strModuleName[0] != 0u) {
        set_count++;
        trigger = RmFilterTriggerFile;
    }
    if (pProcess) {
        set_count++;
        trigger = RmFilterTriggerProcess;
    }
    if (strServiceShortName && strServiceShortName[0] != 0u) {
        set_count++;
        trigger = RmFilterTriggerService;
    }
    if (set_count != 1u) {
        return 0u;
    }
    if (out_trigger) {
        *out_trigger = trigger;
    }
    return 1u;
}

INTERNAL BYTE rm_filter_matches_key(const rm_filter_entry *fe,
                                    DWORD trigger,
                                    const WCHAR *strModuleName,
                                    const RM_UNIQUE_PROCESS *pProcess,
                                    const WCHAR *strServiceShortName) {
    if (!fe->in_use || fe->trigger != trigger) {
        return 0u;
    }
    if (trigger == RmFilterTriggerFile) {
        return rm_weq_ci(fe->text, strModuleName);
    }
    if (trigger == RmFilterTriggerProcess) {
        return rm_proc_eq(&fe->proc, pProcess);
    }
    if (trigger == RmFilterTriggerService) {
        return rm_weq_ci(fe->text, strServiceShortName);
    }
    return 0u;
}

INTERNAL DWORD rm_add_file_to_session(rm_session *sess, const WCHAR *path) {
    DWORD i;
    DWORD free_idx = RM_INVALID_PROCESS;
    if (!path || path[0] == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < RM_MAX_REG_FILES; i++) {
        if (sess->files[i].in_use) {
            if (rm_weq_ci(sess->files[i].path, path)) {
                return ERROR_SUCCESS; /* deduplicate */
            }
        } else if (free_idx == RM_INVALID_PROCESS) {
            free_idx = i;
        }
    }
    if (free_idx == RM_INVALID_PROCESS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    sess->files[free_idx].in_use = 1u;
    rm_wcopy(sess->files[free_idx].path, RM_MAX_PATH_CHARS, path);
    sess->file_count++;
    return ERROR_SUCCESS;
}

INTERNAL DWORD rm_add_proc_to_session(rm_session *sess, const RM_UNIQUE_PROCESS *proc) {
    DWORD i;
    DWORD free_idx = RM_INVALID_PROCESS;
    if (!proc) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < RM_MAX_REG_PROCS; i++) {
        if (sess->procs[i].in_use) {
            if (rm_proc_eq(&sess->procs[i].proc, proc)) {
                return ERROR_SUCCESS; /* deduplicate */
            }
        } else if (free_idx == RM_INVALID_PROCESS) {
            free_idx = i;
        }
    }
    if (free_idx == RM_INVALID_PROCESS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    sess->procs[free_idx].in_use = 1u;
    sess->procs[free_idx].proc = *proc;
    sess->proc_count++;
    return ERROR_SUCCESS;
}

INTERNAL DWORD rm_add_svc_to_session(rm_session *sess, const WCHAR *name) {
    DWORD i;
    DWORD free_idx = RM_INVALID_PROCESS;
    if (!name || name[0] == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < RM_MAX_REG_SVCS; i++) {
        if (sess->svcs[i].in_use) {
            if (rm_weq_ci(sess->svcs[i].name, name)) {
                return ERROR_SUCCESS; /* deduplicate */
            }
        } else if (free_idx == RM_INVALID_PROCESS) {
            free_idx = i;
        }
    }
    if (free_idx == RM_INVALID_PROCESS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    sess->svcs[free_idx].in_use = 1u;
    rm_wcopy(sess->svcs[free_idx].name, CCH_RM_MAX_SVC_NAME + 1u, name);
    sess->svc_count++;
    return ERROR_SUCCESS;
}

INTERNAL void rm_build_process_info(const rm_session *sess,
                                    const rm_sys_proc *sp,
                                    RM_PROCESS_INFO *out_info) {
    ULONG status = sp->status;
    if (rm_proc_matches_filter(sess, sp, RmNoShutdown)) {
        status |= RmStatusShutdownMasked;
    }
    if (rm_proc_matches_filter(sess, sp, RmNoRestart)) {
        status |= RmStatusRestartMasked;
    }
    rm_memset(out_info, 0, sizeof(*out_info));
    out_info->Process = sp->proc;
    rm_wcopy(out_info->strAppName, CCH_RM_MAX_APP_NAME + 1u, sp->app_name);
    rm_wcopy(out_info->strServiceShortName, CCH_RM_MAX_SVC_NAME + 1u, sp->svc_name);
    out_info->ApplicationType = sp->app_type;
    out_info->AppStatus = status;
    out_info->TSSessionId = sp->ts_session_id;
    out_info->bRestartable = sp->restartable;
}

/* ---- Exported Restart Manager API (restartmanager.h) ---- */

WASM_EXPORT DWORD RmStartSession(DWORD *pSessionHandle,
                                 DWORD dwSessionFlags,
                                 WCHAR *strSessionKey) {
    DWORD i;
    rm_session *sess = (rm_session *)0;

    rm_ensure_init();

    if (!pSessionHandle || !strSessionKey) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (dwSessionFlags != 0u) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < RM_MAX_SESSIONS; i++) {
        if (!g_rm.sessions[i].in_use) {
            sess = &g_rm.sessions[i];
            break;
        }
    }
    if (!sess) {
        g_rm.last_error = ERROR_MAX_SESSIONS_REACHED;
        return ERROR_MAX_SESSIONS_REACHED;
    }

    rm_memset(sess, 0, sizeof(*sess));
    sess->in_use = 1u;
    sess->handle = RM_HANDLE_BASE + i;
    sess->state = RM_STATE_OPEN;
    sess->flags = dwSessionFlags;
    sess->ref_count = 1u;
    sess->progress = 0u;
    g_rm.session_seq++;

    rm_gen_session_key(sess->key_hex);
    rm_wcopy(strSessionKey, CCH_RM_SESSION_KEY + 1u, sess->key_hex);
    *pSessionHandle = sess->handle;

    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD RmJoinSession(DWORD *pSessionHandle,
                                const WCHAR *strSessionKey) {
    DWORD i;

    rm_ensure_init();

    if (!pSessionHandle || !strSessionKey) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (rm_wlen(strSessionKey) != CCH_RM_SESSION_KEY) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < RM_MAX_SESSIONS; i++) {
        if (g_rm.sessions[i].in_use &&
            rm_weq_ci(g_rm.sessions[i].key_hex, strSessionKey)) {
            g_rm.sessions[i].ref_count++;
            *pSessionHandle = g_rm.sessions[i].handle;
            g_rm.last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
    }

    g_rm.last_error = ERROR_INVALID_HANDLE;
    return ERROR_INVALID_HANDLE;
}

WASM_EXPORT DWORD RmEndSession(DWORD dwSessionHandle) {
    rm_session *sess;

    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }

    if (sess->ref_count > 1u) {
        sess->ref_count--;
    } else {
        rm_memset(sess, 0, sizeof(*sess));
    }

    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD RmRegisterResources(DWORD dwSessionHandle,
                                      UINT nFiles,
                                      const WCHAR **rgsFileNames,
                                      UINT nApplications,
                                      const RM_UNIQUE_PROCESS *rgApplications,
                                      UINT nServices,
                                      const WCHAR **rgsServiceNames) {
    rm_session *sess;
    UINT i;
    DWORD err;

    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if ((nFiles > 0u && !rgsFileNames) ||
        (nApplications > 0u && !rgApplications) ||
        (nServices > 0u && !rgsServiceNames)) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < nFiles; i++) {
        err = rm_add_file_to_session(sess, rgsFileNames[i]);
        if (err != ERROR_SUCCESS) {
            g_rm.last_error = err;
            return err;
        }
    }
    for (i = 0u; i < nApplications; i++) {
        err = rm_add_proc_to_session(sess, &rgApplications[i]);
        if (err != ERROR_SUCCESS) {
            g_rm.last_error = err;
            return err;
        }
    }
    for (i = 0u; i < nServices; i++) {
        err = rm_add_svc_to_session(sess, rgsServiceNames[i]);
        if (err != ERROR_SUCCESS) {
            g_rm.last_error = err;
            return err;
        }
    }

    if (sess->file_count > 0u || sess->proc_count > 0u || sess->svc_count > 0u) {
        sess->state = RM_STATE_REGISTERED;
    }
    sess->cancel_requested = 0u;

    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD RmGetList(DWORD dwSessionHandle,
                            UINT *pnProcInfoNeeded,
                            UINT *pnProcInfo,
                            RM_PROCESS_INFO *rgAffectedApps,
                            LPDWORD lpdwRebootReasons) {
    rm_session *sess;
    DWORD i;
    UINT needed = 0u;
    UINT written = 0u;
    UINT capacity = 0u;
    DWORD reboot_reasons = RmRebootReasonNone;

    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (!pnProcInfoNeeded || !pnProcInfo || !lpdwRebootReasons) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    capacity = *pnProcInfo;
    if (capacity > 0u && !rgAffectedApps) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < RM_MAX_SYS_PROCS; i++) {
        const rm_sys_proc *sp = &g_rm.sys_procs[i];
        if (!sp->in_use) {
            continue;
        }
        if (!rm_proc_is_affected(sess, sp)) {
            continue;
        }
        reboot_reasons |= rm_compute_reboot_reasons(sp);
        if (rgAffectedApps && written < capacity) {
            rm_build_process_info(sess, sp, &rgAffectedApps[written]);
            written++;
        }
        needed++;
    }

    *pnProcInfoNeeded = needed;
    *lpdwRebootReasons = reboot_reasons;
    sess->reboot_reasons = reboot_reasons;

    if (needed > capacity) {
        *pnProcInfo = written;
        g_rm.last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }

    *pnProcInfo = written;
    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD RmShutdown(DWORD dwSessionHandle,
                             ULONG lActionFlags,
                             DWORD fnStatus) {
    rm_session *sess;
    DWORD i;
    DWORD fail_count = 0u;
    DWORD reboot_reasons = RmRebootReasonNone;
    BYTE  force = (BYTE)((lActionFlags & RmForceShutdown) != 0u);
    BYTE  only_registered = (BYTE)((lActionFlags & RmShutdownOnlyRegistered) != 0u);

    (void)fnStatus;
    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if ((lActionFlags & ~RM_SHUTDOWN_FLAGS_MASK) != 0u) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (sess->cancel_requested) {
        sess->cancel_requested = 0u;
        sess->state = RM_STATE_CANCELLED;
        g_rm.last_error = ERROR_CANCELLED;
        return ERROR_CANCELLED;
    }

    rm_memset(sess->snapshots, 0, sizeof(sess->snapshots));
    sess->snapshot_count = 0u;
    sess->last_shutdown_flags = lActionFlags;
    sess->progress = 0u;

    for (i = 0u; i < RM_MAX_SYS_PROCS; i++) {
        rm_sys_proc *sp = &g_rm.sys_procs[i];
        DWORD reasons;
        BYTE masked_shutdown;
        BYTE masked_restart;
        rm_snapshot_entry *snap;

        if (!sp->in_use) {
            continue;
        }
        if (!rm_proc_is_affected(sess, sp)) {
            continue;
        }

        if (sess->cancel_requested) {
            sess->cancel_requested = 0u;
            sess->state = RM_STATE_CANCELLED;
            g_rm.last_error = ERROR_CANCELLED;
            return ERROR_CANCELLED;
        }

        if (sess->snapshot_count >= RM_MAX_AFFECTED_CACHE) {
            fail_count++;
            continue;
        }

        reasons = rm_compute_reboot_reasons(sp);
        reboot_reasons |= reasons;
        masked_shutdown = rm_proc_matches_filter(sess, sp, RmNoShutdown);
        masked_restart = rm_proc_matches_filter(sess, sp, RmNoRestart);

        snap = &sess->snapshots[sess->snapshot_count++];
        snap->in_use = 1u;
        snap->sys_index = i;
        snap->proc = sp->proc;
        snap->was_running = (sp->status & RmStatusRunning) != 0u;
        snap->masked_shutdown = masked_shutdown;
        snap->masked_restart = masked_restart;
        snap->restartable = sp->restartable;
        snap->reboot_reasons = reasons;

        if (masked_shutdown) {
            sp->status |= RmStatusShutdownMasked;
            snap->status = sp->status;
            continue;
        }
        if (masked_restart) {
            sp->status |= RmStatusRestartMasked;
        }

        if ((sp->status & RmStatusRunning) == 0u) {
            snap->status = sp->status;
            continue;
        }

        /* Respect RmShutdownOnlyRegistered for non-restartable apps */
        if (only_registered && !sp->restartable) {
            sp->status |= RmStatusErrorOnStop;
            snap->status = sp->status;
            fail_count++;
            continue;
        }

        /* Critical, self, or permission-denied processes cannot be stopped */
        if ((reasons & (RmRebootReasonCriticalProcess |
                        RmRebootReasonCriticalService |
                        RmRebootReasonDetectedSelf |
                        RmRebootReasonPermissionDenied)) != 0u) {
            sp->status |= RmStatusErrorOnStop;
            snap->status = sp->status;
            fail_count++;
            continue;
        }

        /* Graceful shutdown fails for non-restartable apps unless forced */
        if (!force && !sp->restartable) {
            sp->status |= RmStatusErrorOnStop;
            snap->status = sp->status;
            fail_count++;
            continue;
        }

        sp->status = (sp->status & ~(RmStatusRunning | RmStatusErrorOnStop)) |
                     RmStatusStopped;
        snap->status = sp->status;
    }

    sess->reboot_reasons = reboot_reasons;
    sess->progress = 100u;
    sess->state = RM_STATE_SHUTDOWN;

    if (fail_count > 0u) {
        g_rm.last_error = ERROR_FAIL_SHUTDOWN;
        return ERROR_FAIL_SHUTDOWN;
    }

    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD RmRestart(DWORD dwSessionHandle,
                            DWORD dwRestartFlags,
                            DWORD fnStatus) {
    rm_session *sess;
    DWORD i;
    DWORD fail_count = 0u;

    (void)fnStatus;
    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (dwRestartFlags != 0u) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (sess->cancel_requested) {
        sess->cancel_requested = 0u;
        sess->state = RM_STATE_CANCELLED;
        g_rm.last_error = ERROR_CANCELLED;
        return ERROR_CANCELLED;
    }

    sess->last_restart_flags = dwRestartFlags;
    sess->progress = 0u;

    for (i = 0u; i < sess->snapshot_count; i++) {
        rm_snapshot_entry *snap = &sess->snapshots[i];
        rm_sys_proc *sp;

        if (!snap->in_use) {
            continue;
        }
        if (sess->cancel_requested) {
            sess->cancel_requested = 0u;
            sess->state = RM_STATE_CANCELLED;
            g_rm.last_error = ERROR_CANCELLED;
            return ERROR_CANCELLED;
        }
        if (snap->sys_index >= RM_MAX_SYS_PROCS) {
            continue;
        }
        sp = &g_rm.sys_procs[snap->sys_index];
        if (!sp->in_use || !rm_proc_eq(&sp->proc, &snap->proc)) {
            continue;
        }

        if (snap->masked_restart || rm_proc_matches_filter(sess, sp, RmNoRestart)) {
            sp->status |= RmStatusRestartMasked;
            continue;
        }
        if (snap->masked_shutdown || !snap->was_running) {
            continue;
        }
        if ((sp->status & RmStatusStopped) == 0u) {
            continue;
        }
        if (!sp->restartable) {
            sp->status |= RmStatusErrorOnRestart;
            fail_count++;
            continue;
        }
        if ((snap->reboot_reasons & RmRebootReasonPermissionDenied) != 0u) {
            sp->status |= RmStatusErrorOnRestart;
            fail_count++;
            continue;
        }

        sp->status = (sp->status & ~(RmStatusStopped | RmStatusErrorOnRestart)) |
                     RmStatusRunning | RmStatusRestarted;
        snap->status = sp->status;
    }

    sess->progress = 100u;
    sess->state = RM_STATE_RESTARTED;

    if (fail_count > 0u) {
        g_rm.last_error = ERROR_FAIL_RESTART;
        return ERROR_FAIL_RESTART;
    }

    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD RmCancelCurrentTask(DWORD dwSessionHandle) {
    rm_session *sess;

    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }

    sess->cancel_requested = 1u;
    sess->state = RM_STATE_CANCELLED;

    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD RmAddFilter(DWORD dwSessionHandle,
                              const WCHAR *strModuleName,
                              const RM_UNIQUE_PROCESS *pProcess,
                              const WCHAR *strServiceShortName,
                              DWORD FilterAction) {
    rm_session *sess;
    DWORD trigger = RmFilterTriggerInvalid;
    DWORD i;
    DWORD free_idx = RM_INVALID_PROCESS;

    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (FilterAction != RmNoRestart && FilterAction != RmNoShutdown) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (!rm_is_valid_filter_key(strModuleName, pProcess, strServiceShortName, &trigger)) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < RM_MAX_FILTERS; i++) {
        rm_filter_entry *fe = &sess->filters[i];
        if (fe->in_use) {
            if (rm_filter_matches_key(fe, trigger, strModuleName, pProcess, strServiceShortName)) {
                fe->action = FilterAction;
                g_rm.last_error = ERROR_SUCCESS;
                return ERROR_SUCCESS;
            }
        } else if (free_idx == RM_INVALID_PROCESS) {
            free_idx = i;
        }
    }

    if (free_idx == RM_INVALID_PROCESS) {
        g_rm.last_error = ERROR_NOT_ENOUGH_MEMORY;
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    sess->filters[free_idx].in_use = 1u;
    sess->filters[free_idx].action = FilterAction;
    sess->filters[free_idx].trigger = trigger;
    if (trigger == RmFilterTriggerProcess) {
        sess->filters[free_idx].proc = *pProcess;
        sess->filters[free_idx].text[0] = 0u;
    } else if (trigger == RmFilterTriggerFile) {
        rm_memset(&sess->filters[free_idx].proc, 0, sizeof(RM_UNIQUE_PROCESS));
        rm_wcopy(sess->filters[free_idx].text, RM_MAX_PATH_CHARS, strModuleName);
    } else {
        rm_memset(&sess->filters[free_idx].proc, 0, sizeof(RM_UNIQUE_PROCESS));
        rm_wcopy(sess->filters[free_idx].text, CCH_RM_MAX_SVC_NAME + 1u, strServiceShortName);
    }
    sess->filter_count++;

    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD RmRemoveFilter(DWORD dwSessionHandle,
                                 const WCHAR *strModuleName,
                                 const RM_UNIQUE_PROCESS *pProcess,
                                 const WCHAR *strServiceShortName) {
    rm_session *sess;
    DWORD trigger = RmFilterTriggerInvalid;
    DWORD i;

    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (!rm_is_valid_filter_key(strModuleName, pProcess, strServiceShortName, &trigger)) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < RM_MAX_FILTERS; i++) {
        rm_filter_entry *fe = &sess->filters[i];
        if (rm_filter_matches_key(fe, trigger, strModuleName, pProcess, strServiceShortName)) {
            rm_memset(fe, 0, sizeof(*fe));
            if (sess->filter_count > 0u) {
                sess->filter_count--;
            }
            g_rm.last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;
        }
    }

    g_rm.last_error = ERROR_NOT_FOUND;
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD RmGetFilterList(DWORD dwSessionHandle,
                                  BYTE *pbFilterBuf,
                                  DWORD cbFilterBuf,
                                  LPDWORD cbFilterBufNeeded) {
    rm_session *sess;
    DWORD i;
    DWORD count = 0u;
    DWORD str_bytes = 0u;
    DWORD needed;
    DWORD cursor;
    RM_FILTER_INFO_WIRE *wires;

    rm_ensure_init();

    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        g_rm.last_error = ERROR_INVALID_HANDLE;
        return ERROR_INVALID_HANDLE;
    }
    if (!cbFilterBufNeeded) {
        g_rm.last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < RM_MAX_FILTERS; i++) {
        if (!sess->filters[i].in_use) {
            continue;
        }
        count++;
        if (sess->filters[i].trigger != RmFilterTriggerProcess) {
            DWORD len = rm_wlen(sess->filters[i].text) + 1u;
            str_bytes += len * (DWORD)sizeof(WCHAR);
        }
    }

    needed = count * (DWORD)sizeof(RM_FILTER_INFO_WIRE) + str_bytes;
    *cbFilterBufNeeded = needed;

    if (needed == 0u) {
        g_rm.last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    if (!pbFilterBuf || cbFilterBuf < needed) {
        g_rm.last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }

    rm_memset(pbFilterBuf, 0, needed);
    wires = (RM_FILTER_INFO_WIRE *)pbFilterBuf;
    cursor = count * (DWORD)sizeof(RM_FILTER_INFO_WIRE);
    count = 0u;

    for (i = 0u; i < RM_MAX_FILTERS; i++) {
        const rm_filter_entry *fe = &sess->filters[i];
        if (!fe->in_use) {
            continue;
        }
        wires[count].FilterAction = fe->action;
        wires[count].FilterTrigger = fe->trigger;
        if (fe->trigger == RmFilterTriggerProcess) {
            wires[count].dwProcessId = fe->proc.dwProcessId;
            wires[count].dwStartTimeLow = fe->proc.ProcessStartTime.dwLowDateTime;
            wires[count].dwStartTimeHigh = fe->proc.ProcessStartTime.dwHighDateTime;
            wires[count].strOffset = 0u;
        } else {
            DWORD bytes = (rm_wlen(fe->text) + 1u) * (DWORD)sizeof(WCHAR);
            wires[count].strOffset = cursor;
            rm_memcpy(pbFilterBuf + cursor, fe->text, bytes);
            cursor += bytes;
        }
        count++;
    }

    g_rm.last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- System Inventory & Diagnostic Helpers ---- */

WASM_EXPORT void rm_reset_state(void) {
    rm_memset(&g_rm, 0, sizeof(g_rm));
    g_rm.initialized = 1u;
    g_rm.rng_state = 0x524D534553533031ULL;
    g_rm.is_elevated = 1u;
    g_rm.current_ts_session = 1u;
}

WASM_EXPORT void rm_set_seed(DWORD seed_lo, DWORD seed_hi) {
    rm_ensure_init();
    g_rm.rng_state = ((UINT64)seed_hi << 32u) | (UINT64)seed_lo;
    if (g_rm.rng_state == 0ULL) {
        g_rm.rng_state = 0x524D534553533031ULL;
    }
}

WASM_EXPORT DWORD rm_alloc(DWORD size) {
    DWORD aligned;
    DWORD offset;
    rm_ensure_init();
    if (size == 0u) {
        return 0u;
    }
    aligned = (size + 7u) & ~7u;
    if (g_rm.heap_offset + aligned > RM_SCRATCH_HEAP_BYTES) {
        g_rm.last_error = ERROR_OUTOFMEMORY;
        return 0u;
    }
    offset = g_rm.heap_offset;
    g_rm.heap_offset += aligned;
    return (DWORD)(uintptr_t)&g_rm.scratch_heap[offset];
}

WASM_EXPORT void rm_free_all(void) {
    rm_ensure_init();
    g_rm.heap_offset = 0u;
}

WASM_EXPORT DWORD rm_get_last_error(void) {
    rm_ensure_init();
    return g_rm.last_error;
}

WASM_EXPORT DWORD rm_get_sizeof_process_info(void) {
    return (DWORD)sizeof(RM_PROCESS_INFO);
}

WASM_EXPORT DWORD rm_get_sizeof_unique_process(void) {
    return (DWORD)sizeof(RM_UNIQUE_PROCESS);
}

WASM_EXPORT DWORD rm_get_sizeof_filter_wire(void) {
    return (DWORD)sizeof(RM_FILTER_INFO_WIRE);
}

WASM_EXPORT DWORD rm_get_session_count(void) {
    DWORD i;
    DWORD count = 0u;
    rm_ensure_init();
    for (i = 0u; i < RM_MAX_SESSIONS; i++) {
        if (g_rm.sessions[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD rm_get_session_state(DWORD dwSessionHandle) {
    rm_session *sess;
    rm_ensure_init();
    sess = rm_find_session(dwSessionHandle);
    return sess ? sess->state : RM_STATE_FREE;
}

WASM_EXPORT DWORD rm_get_session_refcount(DWORD dwSessionHandle) {
    rm_session *sess;
    rm_ensure_init();
    sess = rm_find_session(dwSessionHandle);
    return sess ? sess->ref_count : 0u;
}

WASM_EXPORT DWORD rm_get_session_progress(DWORD dwSessionHandle) {
    rm_session *sess;
    rm_ensure_init();
    sess = rm_find_session(dwSessionHandle);
    return sess ? sess->progress : 0u;
}

WASM_EXPORT DWORD rm_get_session_filter_count(DWORD dwSessionHandle) {
    rm_session *sess;
    rm_ensure_init();
    sess = rm_find_session(dwSessionHandle);
    return sess ? sess->filter_count : 0u;
}

WASM_EXPORT DWORD rm_get_last_reboot_reasons(DWORD dwSessionHandle) {
    rm_session *sess;
    rm_ensure_init();
    sess = rm_find_session(dwSessionHandle);
    return sess ? sess->reboot_reasons : 0u;
}

WASM_EXPORT DWORD rm_get_session_key_w(DWORD dwSessionHandle,
                                       WCHAR *out_key,
                                       DWORD max_chars) {
    rm_session *sess;
    rm_ensure_init();
    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        return ERROR_INVALID_HANDLE;
    }
    if (!out_key || max_chars <= CCH_RM_SESSION_KEY) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    rm_wcopy(out_key, max_chars, sess->key_hex);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD rm_get_session_resource_counts(DWORD dwSessionHandle,
                                                 DWORD *out_files,
                                                 DWORD *out_procs,
                                                 DWORD *out_svcs) {
    rm_session *sess;
    rm_ensure_init();
    sess = rm_find_session(dwSessionHandle);
    if (!sess) {
        return ERROR_INVALID_HANDLE;
    }
    if (out_files) {
        *out_files = sess->file_count;
    }
    if (out_procs) {
        *out_procs = sess->proc_count;
    }
    if (out_svcs) {
        *out_svcs = sess->svc_count;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT void rm_sys_clear(void) {
    rm_ensure_init();
    rm_memset(g_rm.sys_procs, 0, sizeof(g_rm.sys_procs));
    rm_memset(g_rm.sys_locks, 0, sizeof(g_rm.sys_locks));
}

WASM_EXPORT void rm_sys_set_environment(DWORD current_pid,
                                        DWORD current_ts_session,
                                        BYTE is_elevated) {
    rm_ensure_init();
    g_rm.current_pid = current_pid;
    g_rm.current_ts_session = current_ts_session;
    g_rm.is_elevated = is_elevated ? 1u : 0u;
}

WASM_EXPORT DWORD rm_sys_register_process(DWORD pid,
                                          DWORD start_lo,
                                          DWORD start_hi,
                                          const WCHAR *app_name,
                                          const WCHAR *svc_name,
                                          DWORD app_type,
                                          DWORD ts_session_id,
                                          BYTE restartable,
                                          BYTE is_critical,
                                          BYTE has_permission) {
    RM_UNIQUE_PROCESS key;
    DWORD idx;
    DWORD free_idx = RM_INVALID_PROCESS;
    DWORD i;
    rm_sys_proc *sp;

    rm_ensure_init();

    key.dwProcessId = pid;
    key.ProcessStartTime.dwLowDateTime = start_lo;
    key.ProcessStartTime.dwHighDateTime = start_hi;

    idx = rm_find_sys_proc_index(&key);
    if (idx != RM_INVALID_PROCESS) {
        sp = &g_rm.sys_procs[idx];
    } else {
        for (i = 0u; i < RM_MAX_SYS_PROCS; i++) {
            if (!g_rm.sys_procs[i].in_use) {
                free_idx = i;
                break;
            }
        }
        if (free_idx == RM_INVALID_PROCESS) {
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        sp = &g_rm.sys_procs[free_idx];
        rm_memset(sp, 0, sizeof(*sp));
        sp->in_use = 1u;
        sp->proc = key;
        sp->status = RmStatusRunning;
    }

    rm_wcopy(sp->app_name, CCH_RM_MAX_APP_NAME + 1u, app_name);
    rm_wcopy(sp->svc_name, CCH_RM_MAX_SVC_NAME + 1u, svc_name);
    sp->app_type = app_type;
    sp->ts_session_id = ts_session_id;
    sp->restartable = restartable ? RM_TRUE : RM_FALSE;
    sp->is_critical = is_critical ? 1u : 0u;
    sp->has_permission = has_permission ? 1u : 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD rm_sys_unregister_process(DWORD pid,
                                            DWORD start_lo,
                                            DWORD start_hi) {
    RM_UNIQUE_PROCESS key;
    DWORD idx;
    DWORD i;

    rm_ensure_init();

    key.dwProcessId = pid;
    key.ProcessStartTime.dwLowDateTime = start_lo;
    key.ProcessStartTime.dwHighDateTime = start_hi;

    idx = rm_find_sys_proc_index(&key);
    if (idx == RM_INVALID_PROCESS) {
        return ERROR_NOT_FOUND;
    }
    rm_memset(&g_rm.sys_procs[idx], 0, sizeof(rm_sys_proc));

    for (i = 0u; i < RM_MAX_SYS_FILE_LOCKS; i++) {
        if (g_rm.sys_locks[i].in_use && rm_proc_eq(&g_rm.sys_locks[i].proc, &key)) {
            rm_memset(&g_rm.sys_locks[i], 0, sizeof(rm_sys_file_lock));
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD rm_sys_register_file_lock(DWORD pid,
                                            DWORD start_lo,
                                            DWORD start_hi,
                                            const WCHAR *file_path) {
    RM_UNIQUE_PROCESS key;
    DWORD i;
    DWORD free_idx = RM_INVALID_PROCESS;

    rm_ensure_init();

    if (!file_path || file_path[0] == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    key.dwProcessId = pid;
    key.ProcessStartTime.dwLowDateTime = start_lo;
    key.ProcessStartTime.dwHighDateTime = start_hi;

    for (i = 0u; i < RM_MAX_SYS_FILE_LOCKS; i++) {
        if (g_rm.sys_locks[i].in_use) {
            if (rm_proc_eq(&g_rm.sys_locks[i].proc, &key) &&
                rm_weq_ci(g_rm.sys_locks[i].path, file_path)) {
                return ERROR_SUCCESS;
            }
        } else if (free_idx == RM_INVALID_PROCESS) {
            free_idx = i;
        }
    }
    if (free_idx == RM_INVALID_PROCESS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    g_rm.sys_locks[free_idx].in_use = 1u;
    g_rm.sys_locks[free_idx].proc = key;
    rm_wcopy(g_rm.sys_locks[free_idx].path, RM_MAX_PATH_CHARS, file_path);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD rm_sys_get_process_status(DWORD pid,
                                            DWORD start_lo,
                                            DWORD start_hi) {
    RM_UNIQUE_PROCESS key;
    DWORD idx;
    rm_ensure_init();
    key.dwProcessId = pid;
    key.ProcessStartTime.dwLowDateTime = start_lo;
    key.ProcessStartTime.dwHighDateTime = start_hi;
    idx = rm_find_sys_proc_index(&key);
    return (idx == RM_INVALID_PROCESS) ? RmStatusUnknown : g_rm.sys_procs[idx].status;
}

WASM_EXPORT DWORD rm_sys_get_process_count(void) {
    DWORD i;
    DWORD count = 0u;
    rm_ensure_init();
    for (i = 0u; i < RM_MAX_SYS_PROCS; i++) {
        if (g_rm.sys_procs[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD rm_sys_get_file_lock_count(void) {
    DWORD i;
    DWORD count = 0u;
    rm_ensure_init();
    for (i = 0u; i < RM_MAX_SYS_FILE_LOCKS; i++) {
        if (g_rm.sys_locks[i].in_use) {
            count++;
        }
    }
    return count;
}
