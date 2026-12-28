/*
 * NT 5.1 (Windows XP) Process and Thread Manager (base/ntos/ps)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/ps/psp.h:        PSP_MAX_CREATE_PROCESS_NOTIFY, job working set
 *                                and internal process/thread lifecycle defs
 *   - base/ntos/inc/ps.h:        ImageFileName[16], PS_PROCESS_FLAGS_*,
 *                                PS_CROSS_THREAD_FLAGS_*, PS_JOB_STATUS_*,
 *                                PS_JOB_FLAGS_CLOSE_DONE
 *   - base/ntos/ps/psinit.c:     PspInitPhase1 Idle/System bootstrap,
 *                                ExSetHandleTableStrictFIFO(PspCidTable),
 *                                PspJobSchedulingClasses[10]
 *   - base/ntos/ps/pscid.c:      PsLookupProcessThreadByCid,
 *                                PsLookupProcessByProcessId,
 *                                PsLookupThreadByThreadId
 *   - base/ntos/ps/create.c:     PspCreateProcess, PspCreateThread pool and
 *                                parent/session/affinity inheritance
 *   - base/ntos/ps/psdelete.c:   PspTerminateThreadByPointer, PspExitProcess,
 *                                PspProcessDelete, PspThreadDelete
 *   - base/ntos/ps/psquery.c:    PspPriorityTable[7] = {8,4,8,13,24,6,10},
 *                                PsSetProcessPriorityByClass, affinity and
 *                                job priority class override enforcement
 *   - base/ntos/ps/pshelper.c:   PsGetProcessExitStatus, PsGetProcessId,
 *                                PsGetProcessInheritedFromUniqueProcessId,
 *                                PsGetProcessSessionId, PsGetThreadId,
 *                                PsGetProcessPriorityClass
 *   - base/ntos/ps/psjob.c:      NtCreateJobObject, PspAddProcessToJob,
 *                                active-process limit enforcement,
 *                                kill-on-job-close, limit flags validation
 *   - base/ntos/ps/psctx.c:      Thread suspend/resume and priority state
 *   - base/ntos/inc/ex.h:        HANDLE_VALUE_INC (4)
 *   - public/sdk/inc/ntpsapi.h:  PROCESS_PRIORITY_CLASS_*, JOB_OBJECT_LIMIT_*
 *   - public/sdk/inc/ntstatus.h: NTSTATUS codes
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint32_t HANDLE;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_PENDING                ((NTSTATUS)0x00000103)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_CID            ((NTSTATUS)0xC000000B)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_ACCESS_DENIED          ((NTSTATUS)0xC0000022)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_OBJECT_TYPE_MISMATCH   ((NTSTATUS)0xC0000024)
#define STATUS_QUOTA_EXCEEDED         ((NTSTATUS)0xC0000044)
#define STATUS_THREAD_IS_TERMINATING  ((NTSTATUS)0xC000004B)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_PROCESS_IS_TERMINATING ((NTSTATUS)0xC000010A)

/* ---- CID & pool sizing constants ---- */

#define HANDLE_VALUE_INC        4u
#define PS_INVALID_INDEX        0xFFFFFFFFu

#define PS_TYPE_FREE            0u
#define PS_TYPE_PROCESS         1u
#define PS_TYPE_THREAD          2u
#define PS_TYPE_JOB             3u

#define PS_MAX_PROCESSES        64u
#define PS_MAX_THREADS          256u
#define PS_MAX_JOBS             16u
#define PS_MAX_CID_ENTRIES      512u
#define PS_IMAGE_NAME_LEN       16u

/* ---- Process priority classes (public/sdk/inc/ntpsapi.h) ---- */

#define PROCESS_PRIORITY_CLASS_UNKNOWN      0u
#define PROCESS_PRIORITY_CLASS_IDLE         1u
#define PROCESS_PRIORITY_CLASS_NORMAL       2u
#define PROCESS_PRIORITY_CLASS_HIGH         3u
#define PROCESS_PRIORITY_CLASS_REALTIME     4u
#define PROCESS_PRIORITY_CLASS_BELOW_NORMAL 5u
#define PROCESS_PRIORITY_CLASS_ABOVE_NORMAL 6u
#define PROCESS_PRIORITY_CLASS_COUNT        7u

#define THREAD_QUANTUM                      2u
#define PSP_NUMBER_OF_SCHEDULING_CLASSES    10u
#define PSP_DEFAULT_SCHEDULING_CLASS        5u

#define KPRIORITY_MIN                       1u
#define KPRIORITY_MAX                       31u

/* ---- Process flags (base/ntos/inc/ps.h) ---- */

#define PS_PROCESS_FLAGS_CREATE_REPORTED    0x00000001u
#define PS_PROCESS_FLAGS_NO_DEBUG_INHERIT   0x00000002u
#define PS_PROCESS_FLAGS_PROCESS_EXITING    0x00000004u
#define PS_PROCESS_FLAGS_PROCESS_DELETE     0x00000008u
#define PS_PROCESS_FLAGS_VM_DELETED         0x00000020u
#define PS_PROCESS_FLAGS_IN_SESSION         0x00010000u
#define PS_PROCESS_FLAGS_HAS_ADDRESS_SPACE  0x00040000u

/* ---- Thread cross-thread flags (base/ntos/inc/ps.h) ---- */

#define PS_CROSS_THREAD_FLAGS_TERMINATED           0x00000001u
#define PS_CROSS_THREAD_FLAGS_DEADTHREAD           0x00000002u
#define PS_CROSS_THREAD_FLAGS_HIDEFROMDBG          0x00000004u
#define PS_CROSS_THREAD_FLAGS_IMPERSONATING        0x00000008u
#define PS_CROSS_THREAD_FLAGS_SYSTEM               0x00000010u
#define PS_CROSS_THREAD_FLAGS_HARD_ERRORS_DISABLED 0x00000020u

/* ---- Job object limits and flags (public/sdk/inc/ntpsapi.h, base/ntos/inc/ps.h) ---- */

#define JOB_OBJECT_LIMIT_WORKINGSET                 0x00000001u
#define JOB_OBJECT_LIMIT_PROCESS_TIME               0x00000002u
#define JOB_OBJECT_LIMIT_JOB_TIME                   0x00000004u
#define JOB_OBJECT_LIMIT_ACTIVE_PROCESS             0x00000008u
#define JOB_OBJECT_LIMIT_AFFINITY                   0x00000010u
#define JOB_OBJECT_LIMIT_PRIORITY_CLASS             0x00000020u
#define JOB_OBJECT_LIMIT_PRESERVE_JOB_TIME          0x00000040u
#define JOB_OBJECT_LIMIT_SCHEDULING_CLASS           0x00000080u
#define JOB_OBJECT_LIMIT_PROCESS_MEMORY             0x00000100u
#define JOB_OBJECT_LIMIT_JOB_MEMORY                 0x00000200u
#define JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION 0x00000400u
#define JOB_OBJECT_LIMIT_BREAKAWAY_OK               0x00000800u
#define JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK        0x00001000u
#define JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE          0x00002000u
#define JOB_OBJECT_LIMIT_VALID_FLAGS                0x0007FFFFu

#define PS_JOB_FLAGS_CLOSE_DONE                     0x00000001u

#define PS_JOB_STATUS_NOT_REALLY_ACTIVE             0x00000001u
#define PS_JOB_STATUS_ACCOUNTING_FOLDED             0x00000002u
#define PS_JOB_STATUS_NEW_PROCESS_REPORTED          0x00000004u
#define PS_JOB_STATUS_EXIT_PROCESS_REPORTED         0x00000008u

/* Default granted access masks */
#define PROCESS_ALL_ACCESS 0x001F0FFFu
#define THREAD_ALL_ACCESS  0x001F03FFu
#define JOB_OBJECT_ALL_ACCESS 0x001F001Fu

/* ---- Exact NT 5.1 tables ---- */

/* From base/ntos/ps/psquery.c:46 */
static const BYTE g_psp_priority_table[PROCESS_PRIORITY_CLASS_COUNT] = {
    8u,  /* PROCESS_PRIORITY_CLASS_UNKNOWN */
    4u,  /* PROCESS_PRIORITY_CLASS_IDLE */
    8u,  /* PROCESS_PRIORITY_CLASS_NORMAL */
    13u, /* PROCESS_PRIORITY_CLASS_HIGH */
    24u, /* PROCESS_PRIORITY_CLASS_REALTIME */
    6u,  /* PROCESS_PRIORITY_CLASS_BELOW_NORMAL */
    10u  /* PROCESS_PRIORITY_CLASS_ABOVE_NORMAL */
};

/* From base/ntos/ps/psinit.c:929 */
static const BYTE g_psp_job_scheduling_classes[PSP_NUMBER_OF_SCHEDULING_CLASSES] = {
    1u * THREAD_QUANTUM,  /* 0: long fixed 0 */
    2u * THREAD_QUANTUM,  /* 1 */
    3u * THREAD_QUANTUM,  /* 2 */
    4u * THREAD_QUANTUM,  /* 3 */
    5u * THREAD_QUANTUM,  /* 4 */
    6u * THREAD_QUANTUM,  /* 5: DEFAULT */
    7u * THREAD_QUANTUM,  /* 6 */
    8u * THREAD_QUANTUM,  /* 7 */
    9u * THREAD_QUANTUM,  /* 8 */
    10u * THREAD_QUANTUM  /* 9: long fixed 9 */
};

/* Standard foreground quantum (base/ntos/ps/psinit.c:917-922) */
static const BYTE g_psp_foreground_quantum[3] = {
    2u * THREAD_QUANTUM, /* background / default */
    4u * THREAD_QUANTUM, /* medium foreground */
    6u * THREAD_QUANTUM  /* maximum foreground */
};

/* ---- Freestanding memory helpers ---- */

static void ps_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

/* ---- Core structures ---- */

typedef struct _PS_CID_ENTRY {
    ULONG  ObjectIndex;
    ULONG  NextFree;
    BYTE   ObjectType;
    BYTE   InUse;
    USHORT Generation;
} PS_CID_ENTRY;

typedef struct _PS_EPROCESS {
    HANDLE   UniqueProcessId;
    HANDLE   InheritedFromUniqueProcessId;
    HANDLE   JobId;
    ULONG    SessionId;
    ULONG    AffinityMask;
    ULONG    Flags;
    ULONG    JobStatus;
    ULONG    GrantedAccess;
    ULONG    RefCount;
    ULONG    ActiveThreads;
    ULONG    CreateSequence;
    ULONG    MemoryLimitBytes;
    NTSTATUS ExitStatus;
    BYTE     InUse;
    BYTE     PriorityClass;
    BYTE     BasePriority;
    BYTE     ThreadQuantum;
    BYTE     Foreground;
    BYTE     ImageFileName[PS_IMAGE_NAME_LEN];
    BYTE     Pad[3];
} PS_EPROCESS;

typedef struct _PS_ETHREAD {
    HANDLE   UniqueThreadId;
    HANDLE   UniqueProcessId;
    ULONG    ProcessIndex;
    ULONG    CrossThreadFlags;
    ULONG    GrantedAccess;
    ULONG    AffinityMask;
    ULONG    StartAddress;
    ULONG    StartParameter;
    ULONG    SuspendCount;
    ULONG    RefCount;
    ULONG    CreateSequence;
    NTSTATUS ExitStatus;
    BYTE     InUse;
    BYTE     BasePriority;
    BYTE     PriorityDelta;
    BYTE     Pad;
} PS_ETHREAD;

typedef struct _PS_EJOB {
    HANDLE   JobId;
    ULONG    SessionId;
    ULONG    LimitFlags;
    ULONG    JobFlags;
    ULONG    ActiveProcessLimit;
    ULONG    ActiveProcesses;
    ULONG    TotalProcesses;
    ULONG    TotalTerminatedProcesses;
    ULONG    AffinityMask;
    ULONG    PerProcessMemoryLimit;
    ULONG    JobMemoryLimit;
    ULONG    GrantedAccess;
    BYTE     InUse;
    BYTE     PriorityClass;
    BYTE     SchedulingClass;
    BYTE     Pad;
} PS_EJOB;

/* ---- Static module state ---- */

static PS_CID_ENTRY g_cid_table[PS_MAX_CID_ENTRIES];
static ULONG g_cid_free_head;
static ULONG g_cid_free_tail;
static ULONG g_cid_active_count;
static ULONG g_cid_next_fresh;

static PS_EPROCESS g_processes[PS_MAX_PROCESSES];
static PS_ETHREAD  g_threads[PS_MAX_THREADS];
static PS_EJOB     g_jobs[PS_MAX_JOBS];

static ULONG g_active_process_count;
static ULONG g_active_thread_count;
static ULONG g_active_job_count;
static ULONG g_create_seq;
static ULONG g_system_affinity;
static BOOLEAN g_ps_initialized;

/* ---- Internal CID helpers (strict FIFO reuse, step = 4) ---- */

static void cid_table_init(void) {
    ps_zero(g_cid_table, sizeof(g_cid_table));
    g_cid_free_head = PS_INVALID_INDEX;
    g_cid_free_tail = PS_INVALID_INDEX;
    g_cid_active_count = 0u;
    /* Slot 0 is reserved for Idle process (PID 0). First allocated CID is slot 1 (4). */
    g_cid_next_fresh = 1u;
}

static HANDLE cid_alloc_internal(BYTE obj_type, ULONG obj_index) {
    ULONG slot;
    PS_CID_ENTRY *entry;

    if (obj_type == PS_TYPE_FREE) {
        return 0u;
    }

    if (g_cid_free_head != PS_INVALID_INDEX) {
        slot = g_cid_free_head;
        entry = &g_cid_table[slot];
        g_cid_free_head = entry->NextFree;
        if (g_cid_free_head == PS_INVALID_INDEX) {
            g_cid_free_tail = PS_INVALID_INDEX;
        }
    } else if (g_cid_next_fresh < PS_MAX_CID_ENTRIES) {
        slot = g_cid_next_fresh++;
        entry = &g_cid_table[slot];
    } else {
        return 0u;
    }

    entry->ObjectType = obj_type;
    entry->ObjectIndex = obj_index;
    entry->NextFree = PS_INVALID_INDEX;
    entry->InUse = TRUE;
    entry->Generation = (USHORT)(entry->Generation + 1u);
    g_cid_active_count++;

    return (HANDLE)(slot * HANDLE_VALUE_INC);
}

static NTSTATUS cid_lookup_internal(HANDLE cid, BYTE *out_type, ULONG *out_index) {
    ULONG slot;
    const PS_CID_ENTRY *entry;

    if (cid == 0u || (cid & (HANDLE_VALUE_INC - 1u)) != 0u) {
        return STATUS_INVALID_CID;
    }
    slot = cid / HANDLE_VALUE_INC;
    if (slot == 0u || slot >= PS_MAX_CID_ENTRIES) {
        return STATUS_INVALID_CID;
    }
    entry = &g_cid_table[slot];
    if (!entry->InUse || entry->ObjectType == PS_TYPE_FREE) {
        return STATUS_INVALID_CID;
    }

    if (out_type != NULL) {
        *out_type = entry->ObjectType;
    }
    if (out_index != NULL) {
        *out_index = entry->ObjectIndex;
    }
    return STATUS_SUCCESS;
}

static NTSTATUS cid_destroy_internal(HANDLE cid) {
    ULONG slot;
    PS_CID_ENTRY *entry;

    if (cid == 0u || (cid & (HANDLE_VALUE_INC - 1u)) != 0u) {
        return STATUS_INVALID_CID;
    }
    slot = cid / HANDLE_VALUE_INC;
    if (slot == 0u || slot >= PS_MAX_CID_ENTRIES) {
        return STATUS_INVALID_CID;
    }
    entry = &g_cid_table[slot];
    if (!entry->InUse) {
        return STATUS_INVALID_CID;
    }

    entry->ObjectType = PS_TYPE_FREE;
    entry->ObjectIndex = PS_INVALID_INDEX;
    entry->InUse = FALSE;
    entry->NextFree = PS_INVALID_INDEX;

    /* Strict FIFO tail append, matching ExSetHandleTableStrictFIFO(PspCidTable) */
    if (g_cid_free_tail == PS_INVALID_INDEX) {
        g_cid_free_head = slot;
        g_cid_free_tail = slot;
    } else {
        g_cid_table[g_cid_free_tail].NextFree = slot;
        g_cid_free_tail = slot;
    }

    if (g_cid_active_count > 0u) {
        g_cid_active_count--;
    }
    return STATUS_SUCCESS;
}

/* ---- Internal lookup helpers ---- */

static ULONG find_process_slot(HANDLE pid) {
    BYTE type;
    ULONG idx;

    /* PID 0 is always the Idle process in slot 0 */
    if (pid == 0u) {
        return g_processes[0].InUse ? 0u : PS_INVALID_INDEX;
    }
    if (cid_lookup_internal(pid, &type, &idx) != STATUS_SUCCESS) {
        return PS_INVALID_INDEX;
    }
    if (type != PS_TYPE_PROCESS || idx >= PS_MAX_PROCESSES) {
        return PS_INVALID_INDEX;
    }
    if (!g_processes[idx].InUse || g_processes[idx].GrantedAccess == 0u) {
        return PS_INVALID_INDEX;
    }
    return idx;
}

static ULONG find_thread_slot(HANDLE tid) {
    BYTE type;
    ULONG idx;

    if (cid_lookup_internal(tid, &type, &idx) != STATUS_SUCCESS) {
        return PS_INVALID_INDEX;
    }
    if (type != PS_TYPE_THREAD || idx >= PS_MAX_THREADS) {
        return PS_INVALID_INDEX;
    }
    if (!g_threads[idx].InUse || g_threads[idx].GrantedAccess == 0u) {
        return PS_INVALID_INDEX;
    }
    return idx;
}

static ULONG find_job_slot(HANDLE job_id) {
    BYTE type;
    ULONG idx;

    if (cid_lookup_internal(job_id, &type, &idx) != STATUS_SUCCESS) {
        return PS_INVALID_INDEX;
    }
    if (type != PS_TYPE_JOB || idx >= PS_MAX_JOBS) {
        return PS_INVALID_INDEX;
    }
    if (!g_jobs[idx].InUse || g_jobs[idx].GrantedAccess == 0u) {
        return PS_INVALID_INDEX;
    }
    return idx;
}

static void copy_image_name(BYTE dst[PS_IMAGE_NAME_LEN], const BYTE *src, ULONG len) {
    ULONG i;
    ULONG limit = PS_IMAGE_NAME_LEN - 1u;

    for (i = 0u; i < PS_IMAGE_NAME_LEN; i++) {
        dst[i] = 0u;
    }
    if (src == NULL) {
        return;
    }
    if (len < limit) {
        limit = len;
    }
    for (i = 0u; i < limit; i++) {
        BYTE c = src[i];
        if (c == 0u) {
            break;
        }
        dst[i] = c;
    }
}

static void apply_priority_to_process(PS_EPROCESS *proc, BYTE priority_class, BYTE foreground) {
    ULONG i;
    BYTE base;
    BYTE quantum;
    ULONG job_idx;

    if (priority_class >= PROCESS_PRIORITY_CLASS_COUNT) {
        priority_class = PROCESS_PRIORITY_CLASS_NORMAL;
    }

    proc->PriorityClass = priority_class;
    proc->Foreground = foreground ? TRUE : FALSE;
    base = g_psp_priority_table[priority_class];
    proc->BasePriority = base;

    if (priority_class != PROCESS_PRIORITY_CLASS_IDLE) {
        if (proc->JobId != 0u) {
            job_idx = find_job_slot(proc->JobId);
            if (job_idx != PS_INVALID_INDEX &&
                (g_jobs[job_idx].LimitFlags & JOB_OBJECT_LIMIT_SCHEDULING_CLASS) != 0u &&
                g_jobs[job_idx].SchedulingClass < PSP_NUMBER_OF_SCHEDULING_CLASSES) {
                quantum = g_psp_job_scheduling_classes[g_jobs[job_idx].SchedulingClass];
            } else {
                quantum = g_psp_foreground_quantum[proc->Foreground ? 2u : 0u];
            }
        } else {
            quantum = g_psp_foreground_quantum[proc->Foreground ? 2u : 0u];
        }
    } else {
        quantum = THREAD_QUANTUM;
    }
    proc->ThreadQuantum = quantum;

    /* Update child thread base priorities */
    for (i = 0u; i < PS_MAX_THREADS; i++) {
        PS_ETHREAD *t = &g_threads[i];
        if (t->InUse && t->UniqueProcessId == proc->UniqueProcessId &&
            (t->CrossThreadFlags & PS_CROSS_THREAD_FLAGS_TERMINATED) == 0u) {
            LONG adjusted = (LONG)base + (LONG)((int8_t)t->PriorityDelta);
            if (adjusted < (LONG)KPRIORITY_MIN) {
                adjusted = (LONG)KPRIORITY_MIN;
            } else if (adjusted > (LONG)KPRIORITY_MAX) {
                adjusted = (LONG)KPRIORITY_MAX;
            }
            t->BasePriority = (BYTE)adjusted;
        }
    }
}

static void apply_job_limits_to_process(const PS_EJOB *job, PS_EPROCESS *proc) {
    ULONG eff_affinity;
    ULONG i;

    if ((job->LimitFlags & JOB_OBJECT_LIMIT_PRIORITY_CLASS) != 0u) {
        apply_priority_to_process(proc, job->PriorityClass, proc->Foreground);
    } else if ((job->LimitFlags & JOB_OBJECT_LIMIT_SCHEDULING_CLASS) != 0u) {
        apply_priority_to_process(proc, proc->PriorityClass, proc->Foreground);
    }

    if ((job->LimitFlags & JOB_OBJECT_LIMIT_AFFINITY) != 0u) {
        eff_affinity = job->AffinityMask & g_system_affinity;
        if (eff_affinity != 0u) {
            proc->AffinityMask = eff_affinity;
            for (i = 0u; i < PS_MAX_THREADS; i++) {
                PS_ETHREAD *t = &g_threads[i];
                if (t->InUse && t->UniqueProcessId == proc->UniqueProcessId) {
                    ULONG ta = t->AffinityMask & eff_affinity;
                    t->AffinityMask = (ta != 0u) ? ta : eff_affinity;
                }
            }
        }
    }

    if ((job->LimitFlags & JOB_OBJECT_LIMIT_PROCESS_MEMORY) != 0u) {
        proc->MemoryLimitBytes = job->PerProcessMemoryLimit;
    }
}

static void fold_process_exit_into_job(PS_EPROCESS *proc) {
    ULONG job_idx;
    PS_EJOB *job;

    if (proc->JobId == 0u) {
        return;
    }
    if ((proc->JobStatus & PS_JOB_STATUS_ACCOUNTING_FOLDED) != 0u) {
        return;
    }

    job_idx = find_job_slot(proc->JobId);
    if (job_idx == PS_INVALID_INDEX) {
        return;
    }

    job = &g_jobs[job_idx];
    if ((proc->JobStatus & PS_JOB_STATUS_NOT_REALLY_ACTIVE) == 0u) {
        if (job->ActiveProcesses > 0u) {
            job->ActiveProcesses--;
        }
    }
    job->TotalTerminatedProcesses++;
    proc->JobStatus |= PS_JOB_STATUS_ACCOUNTING_FOLDED | PS_JOB_STATUS_EXIT_PROCESS_REPORTED;
}

static void terminate_process_threads(PS_EPROCESS *proc, NTSTATUS exit_status) {
    ULONG i;

    for (i = 0u; i < PS_MAX_THREADS; i++) {
        PS_ETHREAD *t = &g_threads[i];
        if (t->InUse && t->UniqueProcessId == proc->UniqueProcessId &&
            (t->CrossThreadFlags & PS_CROSS_THREAD_FLAGS_TERMINATED) == 0u) {
            t->CrossThreadFlags |= PS_CROSS_THREAD_FLAGS_TERMINATED |
                                   PS_CROSS_THREAD_FLAGS_DEADTHREAD;
            t->ExitStatus = exit_status;
            if (proc->ActiveThreads > 0u) {
                proc->ActiveThreads--;
            }
            if (g_active_thread_count > 0u) {
                g_active_thread_count--;
            }
        }
    }
}

static void ensure_init(void) {
    PS_EPROCESS *idle;
    PS_EPROCESS *sys;
    HANDLE sys_pid;
    static const BYTE idle_name[] = "Idle";
    static const BYTE sys_name[] = "System";

    if (g_ps_initialized) {
        return;
    }

    cid_table_init();
    ps_zero(g_processes, sizeof(g_processes));
    ps_zero(g_threads, sizeof(g_threads));
    ps_zero(g_jobs, sizeof(g_jobs));

    g_active_process_count = 0u;
    g_active_thread_count = 0u;
    g_active_job_count = 0u;
    g_create_seq = 1u;
    g_system_affinity = 0x0000000Fu; /* 4 logical CPUs default */

    /* Bootstrap Idle process (PID 0, slot 0), matching base/ntos/ps/psinit.c */
    idle = &g_processes[0];
    idle->InUse = TRUE;
    idle->UniqueProcessId = 0u;
    idle->InheritedFromUniqueProcessId = 0u;
    idle->SessionId = 0u;
    idle->AffinityMask = g_system_affinity;
    idle->Flags = PS_PROCESS_FLAGS_HAS_ADDRESS_SPACE;
    idle->GrantedAccess = PROCESS_ALL_ACCESS;
    idle->RefCount = 1u;
    idle->ExitStatus = STATUS_PENDING;
    idle->PriorityClass = PROCESS_PRIORITY_CLASS_IDLE;
    idle->BasePriority = 0u;
    idle->ThreadQuantum = THREAD_QUANTUM;
    idle->CreateSequence = g_create_seq++;
    copy_image_name(idle->ImageFileName, idle_name, 4u);
    g_active_process_count++;

    /* Bootstrap System process (PID 4, slot 1) */
    sys = &g_processes[1];
    sys_pid = cid_alloc_internal(PS_TYPE_PROCESS, 1u);
    sys->InUse = TRUE;
    sys->UniqueProcessId = sys_pid;
    sys->InheritedFromUniqueProcessId = 0u;
    sys->SessionId = 0u;
    sys->AffinityMask = g_system_affinity;
    sys->Flags = PS_PROCESS_FLAGS_HAS_ADDRESS_SPACE | PS_PROCESS_FLAGS_CREATE_REPORTED;
    sys->GrantedAccess = PROCESS_ALL_ACCESS;
    sys->RefCount = 1u;
    sys->ExitStatus = STATUS_PENDING;
    sys->CreateSequence = g_create_seq++;
    copy_image_name(sys->ImageFileName, sys_name, 6u);
    apply_priority_to_process(sys, PROCESS_PRIORITY_CLASS_NORMAL, FALSE);
    g_active_process_count++;

    g_ps_initialized = TRUE;
}

/* =========================================================================
 * Exported API: Initialization and Global Stats
 * ========================================================================= */

WASM_EXPORT
void ps_init(void) {
    g_ps_initialized = FALSE;
    ensure_init();
}

WASM_EXPORT
ULONG ps_get_active_process_count(void) {
    ensure_init();
    return g_active_process_count;
}

WASM_EXPORT
ULONG ps_get_active_thread_count(void) {
    ensure_init();
    return g_active_thread_count;
}

WASM_EXPORT
ULONG ps_get_active_job_count(void) {
    ensure_init();
    return g_active_job_count;
}

WASM_EXPORT
ULONG ps_get_cid_count(void) {
    ensure_init();
    return g_cid_active_count;
}

WASM_EXPORT
ULONG ps_get_system_affinity(void) {
    ensure_init();
    return g_system_affinity;
}

WASM_EXPORT
NTSTATUS ps_set_system_affinity(ULONG mask) {
    ensure_init();
    if (mask == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    g_system_affinity = mask;
    return STATUS_SUCCESS;
}

/* =========================================================================
 * Exported API: CID Table (base/ntos/ps/pscid.c, strict FIFO step = 4)
 * ========================================================================= */

WASM_EXPORT
HANDLE ps_cid_alloc(BYTE obj_type, ULONG obj_index) {
    ensure_init();
    return cid_alloc_internal(obj_type, obj_index);
}

WASM_EXPORT
NTSTATUS ps_cid_lookup(HANDLE cid, BYTE *out_type, ULONG *out_index) {
    ensure_init();
    return cid_lookup_internal(cid, out_type, out_index);
}

WASM_EXPORT
BYTE ps_cid_lookup_type(HANDLE cid) {
    BYTE type = PS_TYPE_FREE;
    ensure_init();
    if (cid_lookup_internal(cid, &type, NULL) != STATUS_SUCCESS) {
        return PS_TYPE_FREE;
    }
    return type;
}

WASM_EXPORT
ULONG ps_cid_lookup_index(HANDLE cid) {
    ULONG idx = PS_INVALID_INDEX;
    ensure_init();
    if (cid_lookup_internal(cid, NULL, &idx) != STATUS_SUCCESS) {
        return PS_INVALID_INDEX;
    }
    return idx;
}

WASM_EXPORT
NTSTATUS ps_cid_destroy(HANDLE cid) {
    ensure_init();
    return cid_destroy_internal(cid);
}

WASM_EXPORT
LONG PsLookupProcessByProcessId(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return -1;
    }
    return (LONG)idx;
}

WASM_EXPORT
LONG PsLookupThreadByThreadId(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return -1;
    }
    return (LONG)idx;
}

WASM_EXPORT
NTSTATUS ps_lookup_process_by_pid(HANDLE pid, ULONG *out_index) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_PARAMETER;
    }
    if (out_index != NULL) {
        *out_index = idx;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_lookup_thread_by_tid(HANDLE tid, ULONG *out_index) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_PARAMETER;
    }
    if (out_index != NULL) {
        *out_index = idx;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_lookup_process_thread_by_cid(HANDLE pid, HANDLE tid, ULONG *out_proc_index, ULONG *out_thread_index) {
    ULONG tidx;
    ULONG pidx;
    const PS_ETHREAD *thread;

    ensure_init();
    tidx = find_thread_slot(tid);
    if (tidx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    thread = &g_threads[tidx];
    if (thread->UniqueProcessId != pid) {
        return STATUS_INVALID_CID;
    }
    pidx = thread->ProcessIndex;
    if (pidx >= PS_MAX_PROCESSES || !g_processes[pidx].InUse) {
        return STATUS_INVALID_CID;
    }
    if (out_proc_index != NULL) {
        *out_proc_index = pidx;
    }
    if (out_thread_index != NULL) {
        *out_thread_index = tidx;
    }
    return STATUS_SUCCESS;
}

/* =========================================================================
 * Exported API: Priority Class <-> Base Priority Mapping (psquery.c)
 * ========================================================================= */

WASM_EXPORT
BYTE ps_priority_class_to_base(BYTE priority_class) {
    if (priority_class >= PROCESS_PRIORITY_CLASS_COUNT) {
        return 0u;
    }
    return g_psp_priority_table[priority_class];
}

WASM_EXPORT
BYTE ps_base_to_priority_class(BYTE base_priority) {
    if (base_priority == 0u || base_priority > KPRIORITY_MAX) {
        return PROCESS_PRIORITY_CLASS_UNKNOWN;
    }
    if (base_priority <= 5u) {
        return PROCESS_PRIORITY_CLASS_IDLE;
    }
    if (base_priority <= 7u) {
        return PROCESS_PRIORITY_CLASS_BELOW_NORMAL;
    }
    if (base_priority <= 9u) {
        return PROCESS_PRIORITY_CLASS_NORMAL;
    }
    if (base_priority <= 12u) {
        return PROCESS_PRIORITY_CLASS_ABOVE_NORMAL;
    }
    if (base_priority <= 23u) {
        return PROCESS_PRIORITY_CLASS_HIGH;
    }
    return PROCESS_PRIORITY_CLASS_REALTIME;
}

WASM_EXPORT
BYTE ps_scheduling_class_to_quantum(BYTE sched_class) {
    if (sched_class >= PSP_NUMBER_OF_SCHEDULING_CLASSES) {
        return 0u;
    }
    return g_psp_job_scheduling_classes[sched_class];
}

/* =========================================================================
 * Exported API: EPROCESS Pool Lifecycle
 * ========================================================================= */

WASM_EXPORT
HANDLE ps_create_process(HANDLE parent_pid, ULONG session_id, ULONG affinity_mask,
                         BYTE priority_class, const BYTE *image_name, ULONG name_len) {
    ULONG slot;
    ULONG parent_idx;
    HANDLE pid;
    PS_EPROCESS *proc;
    ULONG eff_affinity;
    BYTE eff_prio;

    ensure_init();

    if (priority_class >= PROCESS_PRIORITY_CLASS_COUNT) {
        return 0u;
    }

    slot = PS_INVALID_INDEX;
    for (ULONG i = 1u; i < PS_MAX_PROCESSES; i++) {
        if (!g_processes[i].InUse) {
            slot = i;
            break;
        }
    }
    if (slot == PS_INVALID_INDEX) {
        return 0u;
    }

    pid = cid_alloc_internal(PS_TYPE_PROCESS, slot);
    if (pid == 0u) {
        return 0u;
    }

    parent_idx = find_process_slot(parent_pid);
    if (affinity_mask != 0u) {
        eff_affinity = affinity_mask & g_system_affinity;
        if (eff_affinity == 0u) {
            eff_affinity = g_system_affinity;
        }
    } else if (parent_idx != PS_INVALID_INDEX) {
        eff_affinity = g_processes[parent_idx].AffinityMask;
    } else {
        eff_affinity = g_system_affinity;
    }

    if (priority_class == PROCESS_PRIORITY_CLASS_UNKNOWN) {
        eff_prio = (parent_idx != PS_INVALID_INDEX)
            ? g_processes[parent_idx].PriorityClass
            : PROCESS_PRIORITY_CLASS_NORMAL;
        if (eff_prio == PROCESS_PRIORITY_CLASS_UNKNOWN) {
            eff_prio = PROCESS_PRIORITY_CLASS_NORMAL;
        }
    } else {
        eff_prio = priority_class;
    }

    proc = &g_processes[slot];
    ps_zero(proc, sizeof(*proc));
    proc->InUse = TRUE;
    proc->UniqueProcessId = pid;
    proc->InheritedFromUniqueProcessId = parent_pid;
    proc->SessionId = session_id;
    proc->AffinityMask = eff_affinity;
    proc->Flags = PS_PROCESS_FLAGS_HAS_ADDRESS_SPACE | PS_PROCESS_FLAGS_CREATE_REPORTED;
    if (session_id != 0u) {
        proc->Flags |= PS_PROCESS_FLAGS_IN_SESSION;
    }
    proc->GrantedAccess = PROCESS_ALL_ACCESS;
    proc->RefCount = 1u;
    proc->ExitStatus = STATUS_PENDING;
    proc->CreateSequence = g_create_seq++;
    copy_image_name(proc->ImageFileName, image_name, name_len);
    apply_priority_to_process(proc, eff_prio, FALSE);

    g_active_process_count++;
    return pid;
}

WASM_EXPORT
NTSTATUS ps_terminate_process(HANDLE pid, NTSTATUS exit_status) {
    ULONG idx;
    PS_EPROCESS *proc;

    ensure_init();
    if (pid == 0u) {
        return STATUS_ACCESS_DENIED;
    }
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    proc = &g_processes[idx];
    if ((proc->Flags & PS_PROCESS_FLAGS_PROCESS_EXITING) == 0u) {
        proc->Flags |= PS_PROCESS_FLAGS_PROCESS_EXITING;
        proc->ExitStatus = exit_status;
        terminate_process_threads(proc, exit_status);
        fold_process_exit_into_job(proc);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_delete_process(HANDLE pid) {
    ULONG idx;
    PS_EPROCESS *proc;
    ULONG i;

    ensure_init();
    if (pid == 0u) {
        return STATUS_ACCESS_DENIED;
    }
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    proc = &g_processes[idx];

    if ((proc->Flags & PS_PROCESS_FLAGS_PROCESS_EXITING) == 0u) {
        proc->Flags |= PS_PROCESS_FLAGS_PROCESS_EXITING;
        terminate_process_threads(proc, proc->ExitStatus);
        fold_process_exit_into_job(proc);
    }

    /* Clean up all thread slots belonging to this process */
    for (i = 0u; i < PS_MAX_THREADS; i++) {
        PS_ETHREAD *t = &g_threads[i];
        if (t->InUse && t->UniqueProcessId == pid) {
            if ((t->CrossThreadFlags & PS_CROSS_THREAD_FLAGS_TERMINATED) == 0u) {
                if (g_active_thread_count > 0u) {
                    g_active_thread_count--;
                }
            }
            cid_destroy_internal(t->UniqueThreadId);
            ps_zero(t, sizeof(*t));
        }
    }

    proc->Flags |= PS_PROCESS_FLAGS_PROCESS_DELETE | PS_PROCESS_FLAGS_VM_DELETED;
    cid_destroy_internal(pid);
    ps_zero(proc, sizeof(*proc));
    if (g_active_process_count > 0u) {
        g_active_process_count--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS PsGetProcessExitStatus(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    return g_processes[idx].ExitStatus;
}

WASM_EXPORT
HANDLE ps_get_process_parent_id(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_processes[idx].InheritedFromUniqueProcessId;
}

WASM_EXPORT
ULONG ps_get_process_session_id(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFFFFFFFu;
    }
    return g_processes[idx].SessionId;
}

WASM_EXPORT
ULONG ps_get_process_affinity(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_processes[idx].AffinityMask;
}

WASM_EXPORT
NTSTATUS ps_set_process_affinity(HANDLE pid, ULONG affinity_mask) {
    ULONG idx;
    ULONG eff;
    ULONG job_idx;
    ULONG i;
    PS_EPROCESS *proc;

    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    eff = affinity_mask & g_system_affinity;
    if (eff == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    proc = &g_processes[idx];
    if (proc->JobId != 0u) {
        job_idx = find_job_slot(proc->JobId);
        if (job_idx != PS_INVALID_INDEX &&
            (g_jobs[job_idx].LimitFlags & JOB_OBJECT_LIMIT_AFFINITY) != 0u) {
            /* Match psquery.c:2464 job affinity constraint */
            if ((eff & g_jobs[job_idx].AffinityMask) != eff) {
                return STATUS_INVALID_PARAMETER;
            }
        }
    }

    proc->AffinityMask = eff;
    for (i = 0u; i < PS_MAX_THREADS; i++) {
        PS_ETHREAD *t = &g_threads[i];
        if (t->InUse && t->UniqueProcessId == pid) {
            ULONG ta = t->AffinityMask & eff;
            t->AffinityMask = (ta != 0u) ? ta : eff;
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_set_process_priority_class(HANDLE pid, BYTE priority_class, BYTE foreground) {
    ULONG idx;
    ULONG job_idx;
    PS_EPROCESS *proc;
    BYTE eff_prio;

    ensure_init();
    if (priority_class >= PROCESS_PRIORITY_CLASS_COUNT ||
        priority_class == PROCESS_PRIORITY_CLASS_UNKNOWN) {
        return STATUS_INVALID_PARAMETER;
    }
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    proc = &g_processes[idx];
    eff_prio = priority_class;

    /* Match psquery.c:2053: job priority class overrides requested class */
    if (proc->JobId != 0u) {
        job_idx = find_job_slot(proc->JobId);
        if (job_idx != PS_INVALID_INDEX &&
            (g_jobs[job_idx].LimitFlags & JOB_OBJECT_LIMIT_PRIORITY_CLASS) != 0u) {
            eff_prio = g_jobs[job_idx].PriorityClass;
        }
    }

    apply_priority_to_process(proc, eff_prio, foreground);
    return STATUS_SUCCESS;
}

WASM_EXPORT
BYTE ps_get_process_priority_class(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFu;
    }
    return g_processes[idx].PriorityClass;
}

WASM_EXPORT
BYTE ps_get_process_base_priority(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFu;
    }
    return g_processes[idx].BasePriority;
}

WASM_EXPORT
BYTE ps_get_process_quantum(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFu;
    }
    return g_processes[idx].ThreadQuantum;
}

WASM_EXPORT
ULONG ps_get_process_thread_count(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_processes[idx].ActiveThreads;
}

WASM_EXPORT
ULONG ps_get_process_flags(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_processes[idx].Flags;
}

WASM_EXPORT
HANDLE ps_get_process_job_id(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_processes[idx].JobId;
}

WASM_EXPORT
BOOLEAN ps_is_process_exiting(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return FALSE;
    }
    return ((g_processes[idx].Flags & PS_PROCESS_FLAGS_PROCESS_EXITING) != 0u) ? TRUE : FALSE;
}

WASM_EXPORT
ULONG ps_get_process_ref_count(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_processes[idx].RefCount;
}

WASM_EXPORT
NTSTATUS ps_reference_process(HANDLE pid) {
    ULONG idx;
    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    g_processes[idx].RefCount++;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_dereference_process(HANDLE pid) {
    ULONG idx;
    PS_EPROCESS *proc;
    ensure_init();
    if (pid == 0u) {
        return STATUS_SUCCESS;
    }
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    proc = &g_processes[idx];
    if (proc->RefCount > 0u) {
        proc->RefCount--;
    }
    if (proc->RefCount == 0u && (proc->Flags & PS_PROCESS_FLAGS_PROCESS_EXITING) != 0u) {
        return ps_delete_process(pid);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG ps_get_process_image_name(HANDLE pid, BYTE *out_buf, ULONG buf_len) {
    ULONG idx;
    ULONG i = 0u;
    const BYTE *src;

    ensure_init();
    idx = find_process_slot(pid);
    if (idx == PS_INVALID_INDEX || out_buf == NULL || buf_len == 0u) {
        return 0u;
    }
    src = g_processes[idx].ImageFileName;
    while (i + 1u < buf_len && i < PS_IMAGE_NAME_LEN && src[i] != 0u) {
        out_buf[i] = src[i];
        i++;
    }
    out_buf[i] = 0u;
    return i;
}

/* =========================================================================
 * Exported API: ETHREAD Pool Lifecycle
 * ========================================================================= */

WASM_EXPORT
HANDLE ps_create_thread(HANDLE owner_pid, ULONG start_address, ULONG start_param,
                        BYTE is_system, BYTE create_suspended) {
    ULONG pidx;
    ULONG slot;
    HANDLE tid;
    PS_EPROCESS *proc;
    PS_ETHREAD *thread;

    ensure_init();
    pidx = find_process_slot(owner_pid);
    if (pidx == PS_INVALID_INDEX) {
        return 0u;
    }
    proc = &g_processes[pidx];
    if ((proc->Flags & PS_PROCESS_FLAGS_PROCESS_EXITING) != 0u) {
        return 0u;
    }

    slot = PS_INVALID_INDEX;
    for (ULONG i = 0u; i < PS_MAX_THREADS; i++) {
        if (!g_threads[i].InUse) {
            slot = i;
            break;
        }
    }
    if (slot == PS_INVALID_INDEX) {
        return 0u;
    }

    tid = cid_alloc_internal(PS_TYPE_THREAD, slot);
    if (tid == 0u) {
        return 0u;
    }

    thread = &g_threads[slot];
    ps_zero(thread, sizeof(*thread));
    thread->InUse = TRUE;
    thread->UniqueThreadId = tid;
    thread->UniqueProcessId = owner_pid;
    thread->ProcessIndex = pidx;
    thread->GrantedAccess = THREAD_ALL_ACCESS;
    thread->AffinityMask = proc->AffinityMask;
    thread->StartAddress = start_address;
    thread->StartParameter = start_param;
    thread->BasePriority = proc->BasePriority;
    thread->PriorityDelta = 0u;
    thread->SuspendCount = create_suspended ? 1u : 0u;
    thread->RefCount = 1u;
    thread->ExitStatus = STATUS_PENDING;
    thread->CreateSequence = g_create_seq++;
    if (is_system != 0u) {
        thread->CrossThreadFlags |= PS_CROSS_THREAD_FLAGS_SYSTEM;
    }

    proc->ActiveThreads++;
    g_active_thread_count++;
    return tid;
}

WASM_EXPORT
NTSTATUS ps_terminate_thread(HANDLE tid, NTSTATUS exit_status) {
    ULONG idx;
    PS_ETHREAD *t;
    PS_EPROCESS *proc;

    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    t = &g_threads[idx];
    if ((t->CrossThreadFlags & PS_CROSS_THREAD_FLAGS_TERMINATED) != 0u) {
        return STATUS_THREAD_IS_TERMINATING;
    }

    t->CrossThreadFlags |= PS_CROSS_THREAD_FLAGS_TERMINATED |
                           PS_CROSS_THREAD_FLAGS_DEADTHREAD;
    t->ExitStatus = exit_status;

    if (t->ProcessIndex < PS_MAX_PROCESSES && g_processes[t->ProcessIndex].InUse) {
        proc = &g_processes[t->ProcessIndex];
        if (proc->ActiveThreads > 0u) {
            proc->ActiveThreads--;
        }
    }
    if (g_active_thread_count > 0u) {
        g_active_thread_count--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_delete_thread(HANDLE tid) {
    ULONG idx;
    PS_ETHREAD *t;

    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    t = &g_threads[idx];
    if ((t->CrossThreadFlags & PS_CROSS_THREAD_FLAGS_TERMINATED) == 0u) {
        if (t->ProcessIndex < PS_MAX_PROCESSES && g_processes[t->ProcessIndex].InUse) {
            if (g_processes[t->ProcessIndex].ActiveThreads > 0u) {
                g_processes[t->ProcessIndex].ActiveThreads--;
            }
        }
        if (g_active_thread_count > 0u) {
            g_active_thread_count--;
        }
    }

    cid_destroy_internal(tid);
    ps_zero(t, sizeof(*t));
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS PsGetThreadExitStatus(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    return g_threads[idx].ExitStatus;
}

WASM_EXPORT
HANDLE ps_get_thread_process_id(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_threads[idx].UniqueProcessId;
}

WASM_EXPORT
BYTE ps_get_thread_base_priority(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFu;
    }
    return g_threads[idx].BasePriority;
}

WASM_EXPORT
NTSTATUS ps_set_thread_priority(HANDLE tid, BYTE base_priority) {
    ULONG idx;
    PS_ETHREAD *t;
    PS_EPROCESS *proc;
    ensure_init();
    if (base_priority < KPRIORITY_MIN || base_priority > KPRIORITY_MAX) {
        return STATUS_INVALID_PARAMETER;
    }
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    t = &g_threads[idx];
    t->BasePriority = base_priority;
    if (t->ProcessIndex < PS_MAX_PROCESSES && g_processes[t->ProcessIndex].InUse) {
        proc = &g_processes[t->ProcessIndex];
        t->PriorityDelta = (BYTE)((int8_t)((LONG)base_priority - (LONG)proc->BasePriority));
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG ps_get_thread_flags(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_threads[idx].CrossThreadFlags;
}

WASM_EXPORT
ULONG ps_get_thread_suspend_count(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFFFFFFFu;
    }
    return g_threads[idx].SuspendCount;
}

WASM_EXPORT
ULONG ps_suspend_thread(HANDLE tid) {
    ULONG idx;
    ULONG prev;
    PS_ETHREAD *t;

    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFFFFFFFu;
    }
    t = &g_threads[idx];
    if ((t->CrossThreadFlags & PS_CROSS_THREAD_FLAGS_TERMINATED) != 0u) {
        return 0xFFFFFFFFu;
    }
    prev = t->SuspendCount;
    t->SuspendCount++;
    return prev;
}

WASM_EXPORT
ULONG ps_resume_thread(HANDLE tid) {
    ULONG idx;
    ULONG prev;
    PS_ETHREAD *t;

    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFFFFFFFu;
    }
    t = &g_threads[idx];
    prev = t->SuspendCount;
    if (t->SuspendCount > 0u) {
        t->SuspendCount--;
    }
    return prev;
}

WASM_EXPORT
ULONG ps_get_thread_affinity(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_threads[idx].AffinityMask;
}

WASM_EXPORT
NTSTATUS ps_set_thread_affinity(HANDLE tid, ULONG mask) {
    ULONG idx;
    PS_ETHREAD *t;
    PS_EPROCESS *proc;

    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    t = &g_threads[idx];
    if (t->ProcessIndex >= PS_MAX_PROCESSES || !g_processes[t->ProcessIndex].InUse) {
        return STATUS_INVALID_CID;
    }
    proc = &g_processes[t->ProcessIndex];
    if (mask == 0u || (mask & proc->AffinityMask) != mask) {
        return STATUS_INVALID_PARAMETER;
    }
    t->AffinityMask = mask;
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG ps_get_thread_start_address(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_threads[idx].StartAddress;
}

WASM_EXPORT
ULONG ps_get_thread_start_param(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_threads[idx].StartParameter;
}

WASM_EXPORT
BOOLEAN ps_is_thread_terminated(HANDLE tid) {
    ULONG idx;
    ensure_init();
    idx = find_thread_slot(tid);
    if (idx == PS_INVALID_INDEX) {
        return FALSE;
    }
    return ((g_threads[idx].CrossThreadFlags & PS_CROSS_THREAD_FLAGS_TERMINATED) != 0u)
        ? TRUE : FALSE;
}

/* =========================================================================
 * Exported API: Job Objects (base/ntos/ps/psjob.c)
 * ========================================================================= */

WASM_EXPORT
HANDLE ps_create_job(ULONG session_id) {
    ULONG slot = PS_INVALID_INDEX;
    HANDLE job_id;
    PS_EJOB *job;

    ensure_init();
    for (ULONG i = 0u; i < PS_MAX_JOBS; i++) {
        if (!g_jobs[i].InUse) {
            slot = i;
            break;
        }
    }
    if (slot == PS_INVALID_INDEX) {
        return 0u;
    }

    job_id = cid_alloc_internal(PS_TYPE_JOB, slot);
    if (job_id == 0u) {
        return 0u;
    }

    job = &g_jobs[slot];
    ps_zero(job, sizeof(*job));
    job->InUse = TRUE;
    job->JobId = job_id;
    job->SessionId = session_id;
    job->SchedulingClass = PSP_DEFAULT_SCHEDULING_CLASS;
    job->GrantedAccess = JOB_OBJECT_ALL_ACCESS;

    g_active_job_count++;
    return job_id;
}

WASM_EXPORT
NTSTATUS ps_set_job_limits(HANDLE job_id, ULONG limit_flags, ULONG active_process_limit,
                           ULONG affinity_mask, BYTE priority_class, BYTE scheduling_class,
                           ULONG per_process_memory, ULONG job_memory) {
    ULONG idx;
    PS_EJOB *job;
    ULONG i;

    ensure_init();
    if ((limit_flags & ~JOB_OBJECT_LIMIT_VALID_FLAGS) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }

    if ((limit_flags & JOB_OBJECT_LIMIT_PRIORITY_CLASS) != 0u) {
        if (priority_class >= PROCESS_PRIORITY_CLASS_COUNT ||
            priority_class == PROCESS_PRIORITY_CLASS_UNKNOWN) {
            return STATUS_INVALID_PARAMETER;
        }
    }
    if ((limit_flags & JOB_OBJECT_LIMIT_SCHEDULING_CLASS) != 0u) {
        if (scheduling_class >= PSP_NUMBER_OF_SCHEDULING_CLASSES) {
            return STATUS_INVALID_PARAMETER;
        }
    }
    if ((limit_flags & JOB_OBJECT_LIMIT_AFFINITY) != 0u) {
        if (affinity_mask == 0u || (affinity_mask & g_system_affinity) != affinity_mask) {
            return STATUS_INVALID_PARAMETER;
        }
    }

    job = &g_jobs[idx];
    job->LimitFlags = limit_flags;
    job->ActiveProcessLimit =
        ((limit_flags & JOB_OBJECT_LIMIT_ACTIVE_PROCESS) != 0u) ? active_process_limit : 0u;
    job->AffinityMask =
        ((limit_flags & JOB_OBJECT_LIMIT_AFFINITY) != 0u) ? affinity_mask : 0u;
    if ((limit_flags & JOB_OBJECT_LIMIT_PRIORITY_CLASS) != 0u) {
        job->PriorityClass = priority_class;
    }
    if ((limit_flags & JOB_OBJECT_LIMIT_SCHEDULING_CLASS) != 0u) {
        job->SchedulingClass = scheduling_class;
    }
    job->PerProcessMemoryLimit =
        ((limit_flags & JOB_OBJECT_LIMIT_PROCESS_MEMORY) != 0u) ? per_process_memory : 0u;
    job->JobMemoryLimit =
        ((limit_flags & JOB_OBJECT_LIMIT_JOB_MEMORY) != 0u) ? job_memory : 0u;

    /* Reapply updated limits to all active member processes */
    for (i = 0u; i < PS_MAX_PROCESSES; i++) {
        PS_EPROCESS *p = &g_processes[i];
        if (p->InUse && p->JobId == job_id &&
            (p->Flags & PS_PROCESS_FLAGS_PROCESS_EXITING) == 0u) {
            apply_job_limits_to_process(job, p);
        }
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_assign_process_to_job(HANDLE job_id, HANDLE pid) {
    ULONG job_idx;
    ULONG proc_idx;
    PS_EJOB *job;
    PS_EPROCESS *proc;

    ensure_init();
    if (pid == 0u) {
        return STATUS_ACCESS_DENIED;
    }
    job_idx = find_job_slot(job_id);
    if (job_idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    proc_idx = find_process_slot(pid);
    if (proc_idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }

    job = &g_jobs[job_idx];
    proc = &g_processes[proc_idx];

    /* Process can belong to at most one job in NT 5.1 */
    if (proc->JobId != 0u) {
        return STATUS_ACCESS_DENIED;
    }
    if ((proc->Flags & PS_PROCESS_FLAGS_PROCESS_EXITING) != 0u) {
        return STATUS_PROCESS_IS_TERMINATING;
    }
    if (job->SessionId != 0u && proc->SessionId != 0u && job->SessionId != proc->SessionId) {
        return STATUS_ACCESS_DENIED;
    }
    /* Match psjob.c:525: closed kill-on-close job rejects new processes */
    if ((job->JobFlags & PS_JOB_FLAGS_CLOSE_DONE) != 0u &&
        (job->LimitFlags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    job->TotalProcesses++;
    job->ActiveProcesses++;

    /* Match psjob.c:492: enforce active process count limit */
    if ((job->LimitFlags & JOB_OBJECT_LIMIT_ACTIVE_PROCESS) != 0u &&
        job->ActiveProcesses > job->ActiveProcessLimit) {
        proc->JobStatus |= PS_JOB_STATUS_NOT_REALLY_ACTIVE | PS_JOB_STATUS_ACCOUNTING_FOLDED;
        job->ActiveProcesses--;
        return STATUS_QUOTA_EXCEEDED;
    }

    proc->JobId = job_id;
    proc->JobStatus = PS_JOB_STATUS_NEW_PROCESS_REPORTED;
    apply_job_limits_to_process(job, proc);
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_terminate_job(HANDLE job_id, NTSTATUS exit_status) {
    ULONG job_idx;
    ULONG i;

    ensure_init();
    job_idx = find_job_slot(job_id);
    if (job_idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }

    for (i = 1u; i < PS_MAX_PROCESSES; i++) {
        PS_EPROCESS *p = &g_processes[i];
        if (p->InUse && p->JobId == job_id &&
            (p->Flags & PS_PROCESS_FLAGS_PROCESS_EXITING) == 0u) {
            ps_terminate_process(p->UniqueProcessId, exit_status);
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_close_job(HANDLE job_id) {
    ULONG job_idx;
    PS_EJOB *job;

    ensure_init();
    job_idx = find_job_slot(job_id);
    if (job_idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }
    job = &g_jobs[job_idx];
    job->JobFlags |= PS_JOB_FLAGS_CLOSE_DONE;

    /* Match psjob.c:825: kill all processes on close when flag is set */
    if ((job->LimitFlags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) != 0u) {
        return ps_terminate_job(job_id, STATUS_SUCCESS);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS ps_delete_job(HANDLE job_id) {
    ULONG job_idx;
    ULONG i;

    ensure_init();
    job_idx = find_job_slot(job_id);
    if (job_idx == PS_INVALID_INDEX) {
        return STATUS_INVALID_CID;
    }

    for (i = 1u; i < PS_MAX_PROCESSES; i++) {
        if (g_processes[i].InUse && g_processes[i].JobId == job_id) {
            g_processes[i].JobId = 0u;
            g_processes[i].JobStatus = 0u;
        }
    }

    cid_destroy_internal(job_id);
    ps_zero(&g_jobs[job_idx], sizeof(PS_EJOB));
    if (g_active_job_count > 0u) {
        g_active_job_count--;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG ps_get_job_limit_flags(HANDLE job_id) {
    ULONG idx;
    ensure_init();
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_jobs[idx].LimitFlags;
}

WASM_EXPORT
ULONG ps_get_job_active_processes(HANDLE job_id) {
    ULONG idx;
    ensure_init();
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_jobs[idx].ActiveProcesses;
}

WASM_EXPORT
ULONG ps_get_job_total_processes(HANDLE job_id) {
    ULONG idx;
    ensure_init();
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_jobs[idx].TotalProcesses;
}

WASM_EXPORT
ULONG ps_get_job_total_terminated(HANDLE job_id) {
    ULONG idx;
    ensure_init();
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_jobs[idx].TotalTerminatedProcesses;
}

WASM_EXPORT
ULONG ps_get_job_active_process_limit(HANDLE job_id) {
    ULONG idx;
    ensure_init();
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_jobs[idx].ActiveProcessLimit;
}

WASM_EXPORT
ULONG ps_get_job_affinity(HANDLE job_id) {
    ULONG idx;
    ensure_init();
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return 0u;
    }
    return g_jobs[idx].AffinityMask;
}

WASM_EXPORT
BYTE ps_get_job_priority_class(HANDLE job_id) {
    ULONG idx;
    ensure_init();
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFu;
    }
    return g_jobs[idx].PriorityClass;
}

WASM_EXPORT
BYTE ps_get_job_scheduling_class(HANDLE job_id) {
    ULONG idx;
    ensure_init();
    idx = find_job_slot(job_id);
    if (idx == PS_INVALID_INDEX) {
        return 0xFFu;
    }
    return g_jobs[idx].SchedulingClass;
}
