/*
 * NT 5.1 (Windows XP) Debug Subsystem (base/ntos/dbgk)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/inc/dbgk.h:      DEBUG_OBJECT, DEBUG_OBJECT_DELETE_PENDING,
 *                                DEBUG_OBJECT_KILL_ON_CLOSE
 *   - base/ntos/dbgk/dbgkp.h:    DEBUG_EVENT, DEBUG_EVENT_* flags
 *   - base/ntos/dbgk/dbgkobj.c:  DbgkInitialize, NtCreateDebugObject,
 *                                NtSetInformationDebugObject, DbgkpCloseObject,
 *                                DbgkpWakeTarget, DbgkpQueueMessage,
 *                                DbgkCopyProcessDebugPort,
 *                                DbgkOpenProcessDebugPort,
 *                                DbgkClearProcessDebugObject,
 *                                DbgkpSetProcessDebugObject,
 *                                DbgkpPostFakeThreadMessages,
 *                                DbgkpConvertKernelToUserStateChange,
 *                                NtDebugActiveProcess, NtRemoveProcessDebug,
 *                                NtWaitForDebugEvent, NtDebugContinue
 *   - base/ntos/dbgk/dbgkport.c: DbgkpSendApiMessage, DbgkForwardException
 *   - base/ntos/dbgk/dbgkproc.c: DbgkpSuspendProcess, DbgkpResumeProcess,
 *                                DbgkCreateThread, DbgkExitThread,
 *                                DbgkExitProcess, DbgkMapViewOfSection,
 *                                DbgkUnMapViewOfSection
 *   - public/halkit/inc/ntdbg.h: DBGKM_APINUMBER, DBG_STATE, DEBUG_READ_EVENT,
 *                                DEBUG_PROCESS_ASSIGN, DEBUG_SET_INFORMATION,
 *                                DEBUG_QUERY_INFORMATION, DEBUG_KILL_ON_CLOSE,
 *                                DEBUGOBJECTINFOCLASS
 *   - public/sdk/inc/ntstatus.h: NTSTATUS and DBG_* continue codes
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
#define STATUS_TIMEOUT                ((NTSTATUS)0x00000102)
#define STATUS_PENDING                ((NTSTATUS)0x00000103)
#define DBG_EXCEPTION_HANDLED         ((NTSTATUS)0x00010001)
#define DBG_CONTINUE                  ((NTSTATUS)0x00010002)
#define DBG_TERMINATE_THREAD          ((NTSTATUS)0x40010003)
#define DBG_TERMINATE_PROCESS         ((NTSTATUS)0x40010004)
#define STATUS_BREAKPOINT             ((NTSTATUS)0x80000003)
#define STATUS_SINGLE_STEP            ((NTSTATUS)0x80000004)
#define DBG_EXCEPTION_NOT_HANDLED     ((NTSTATUS)0x80010001)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INFO_LENGTH_MISMATCH   ((NTSTATUS)0xC0000004)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_ACCESS_DENIED          ((NTSTATUS)0xC0000022)
#define STATUS_PORT_ALREADY_SET       ((NTSTATUS)0xC0000048)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_PROCESS_IS_TERMINATING ((NTSTATUS)0xC000010A)
#define STATUS_PORT_NOT_SET           ((NTSTATUS)0xC0000353)
#define STATUS_DEBUGGER_INACTIVE      ((NTSTATUS)0xC0000354)

#define NT_SUCCESS(s) (((NTSTATUS)(s)) >= 0)

/* ---- Debug object flags and access masks (ntdbg.h, base/ntos/inc/dbgk.h) ---- */

#define DEBUG_READ_EVENT            0x0001u
#define DEBUG_PROCESS_ASSIGN        0x0002u
#define DEBUG_SET_INFORMATION       0x0004u
#define DEBUG_QUERY_INFORMATION     0x0008u

#define DEBUG_KILL_ON_CLOSE         0x0001u

#define DEBUG_OBJECT_DELETE_PENDING 0x0001u
#define DEBUG_OBJECT_KILL_ON_CLOSE  0x0002u

#define DebugObjectFlags            1u

/* ---- DEBUG_EVENT flags (base/ntos/dbgk/dbgkp.h) ---- */

#define DEBUG_EVENT_READ            0x01u
#define DEBUG_EVENT_NOWAIT          0x02u
#define DEBUG_EVENT_INACTIVE        0x04u
#define DEBUG_EVENT_RELEASE         0x08u
#define DEBUG_EVENT_PROTECT_FAILED  0x10u
#define DEBUG_EVENT_SUSPEND         0x20u

/* ---- Process / Thread flags matching NT5.1 dbgk checks ---- */

#define PS_PROCESS_FLAGS_CREATE_REPORTED            0x00000001u
#define PS_PROCESS_FLAGS_NO_DEBUG_INHERIT           0x00000002u
#define PS_PROCESS_FLAGS_PROCESS_DELETE             0x00000008u
#define PS_PROCESS_FLAGS_SYSTEM                     0x00000010u
#define PS_PROCESS_FLAGS_RUNDOWN_EXITED             0x00000020u

#define PS_CROSS_THREAD_FLAGS_DEADTHREAD            0x00000002u
#define PS_CROSS_THREAD_FLAGS_HIDEFROMDBG           0x00000004u
#define PS_CROSS_THREAD_FLAGS_SKIP_CREATION_MSG     0x00000010u
#define PS_CROSS_THREAD_FLAGS_SKIP_TERMINATION_MSG  0x00000020u
#define PS_CROSS_THREAD_FLAGS_SYSTEM                0x00000040u

/* ---- DBGKM_APINUMBER (public/halkit/inc/ntdbg.h) ---- */

#define DbgKmExceptionApi           0u
#define DbgKmCreateThreadApi        1u
#define DbgKmCreateProcessApi       2u
#define DbgKmExitThreadApi          3u
#define DbgKmExitProcessApi         4u
#define DbgKmLoadDllApi             5u
#define DbgKmUnloadDllApi           6u
#define DbgKmMaxApiNumber           7u

/* ---- DBG_STATE (public/halkit/inc/ntdbg.h) ---- */

#define DbgIdle                     0u
#define DbgReplyPending             1u
#define DbgCreateThreadStateChange  2u
#define DbgCreateProcessStateChange 3u
#define DbgExitThreadStateChange    4u
#define DbgExitProcessStateChange   5u
#define DbgExceptionStateChange     6u
#define DbgBreakpointStateChange    7u
#define DbgSingleStepStateChange    8u
#define DbgLoadDllStateChange       9u
#define DbgUnloadDllStateChange     10u

/* ---- Flat packed message word sizes ---- */

/*
 * DBGKM_APIMSG flat layout (12 uint32 words):
 *   [0] ApiNumber
 *   [1] ReturnedStatus
 *   [2] Param0:
 *       Exception:     ExceptionCode
 *       CreateThread:  SubSystemKey
 *       CreateProcess: SubSystemKey
 *       ExitThread:    ExitStatus
 *       ExitProcess:   ExitStatus
 *       LoadDll:       FileHandle
 *       UnloadDll:     BaseAddress
 *   [3] Param1:
 *       Exception:     ExceptionFlags
 *       CreateThread:  StartAddress
 *       CreateProcess: FileHandle
 *       LoadDll:       BaseOfDll
 *   [4] Param2:
 *       Exception:     ExceptionAddress
 *       CreateProcess: BaseOfImage
 *       LoadDll:       DebugInfoFileOffset
 *   [5] Param3:
 *       Exception:     FirstChance
 *       CreateProcess: DebugInfoFileOffset
 *       LoadDll:       DebugInfoSize
 *   [6] Param4:
 *       Exception:     NumberParameters
 *       CreateProcess: DebugInfoSize
 *   [7] Param5:
 *       CreateProcess: InitialThread.SubSystemKey
 *   [8] Param6:
 *       CreateProcess: InitialThread.StartAddress
 *   [9..11] Reserved / ExceptionInformation[0..2]
 */
#define DBGKM_FLAT_WORDS            12u

/*
 * DBGUI_WAIT_STATE_CHANGE flat layout (12 uint32 words):
 *   [0] NewState (DBG_STATE)
 *   [1] AppClientId.UniqueProcess
 *   [2] AppClientId.UniqueThread
 *   [3] HandleToProcess (CreateProcess) / HandleToThread (CreateThread) / 0
 *   [4] HandleToThread  (CreateProcess) / 0
 *   [5..11] StateInfo payload (mirrors ApiMsg[2..8])
 */
#define DBGUI_STATE_CHANGE_WORDS    12u

/* ---- Static pool capacities ---- */

#define DBGK_MAX_OBJECTS            16u
#define DBGK_MAX_PROCESSES          32u
#define DBGK_MAX_THREADS            64u
#define DBGK_MAX_EVENTS             128u
#define DBGK_INVALID_IDX            0xFFFFFFFFu

/* ---- Internal structures ---- */

typedef struct _DBGK_APIMSG_FLAT {
    ULONG Words[DBGKM_FLAT_WORDS];
} DBGK_APIMSG_FLAT;

typedef struct _DBGK_EVENT {
    BOOLEAN Used;
    BOOLEAN Padding[3];
    ULONG Next;              /* DBGK_INVALID_IDX for tail */
    ULONG Prev;              /* DBGK_INVALID_IDX for head */
    ULONG DebugObjectIdx;
    ULONG ProcessIdx;
    ULONG ThreadIdx;
    ULONG ProcessId;
    ULONG ThreadId;
    ULONG BackoutThreadId;
    NTSTATUS Status;
    ULONG Flags;
    DBGK_APIMSG_FLAT ApiMsg;
} DBGK_EVENT;

typedef struct _DBGK_OBJECT {
    BOOLEAN Used;
    BOOLEAN EventsPresent;
    BYTE Padding[2];
    ULONG Flags;
    ULONG RefCount;
    ULONG HeadIdx;           /* FIFO head */
    ULONG TailIdx;           /* FIFO tail */
    ULONG EventCount;
} DBGK_OBJECT;

typedef struct _DBGK_PROCESS {
    BOOLEAN Used;
    BOOLEAN BeingDebugged;   /* PEB->BeingDebugged mirror */
    BOOLEAN Terminated;
    BYTE Padding;
    ULONG ProcessId;
    ULONG ParentProcessId;
    ULONG Flags;
    ULONG DebugPortIdx;      /* DBGK_INVALID_IDX when none */
    ULONG ImageBase;
    ULONG DebugInfoOffset;
    ULONG DebugInfoSize;
    ULONG FileHandle;
    ULONG SuspendCount;
    NTSTATUS ExitStatus;
} DBGK_PROCESS;

typedef struct _DBGK_THREAD {
    BOOLEAN Used;
    BOOLEAN Suspended;
    BYTE Padding[2];
    ULONG ProcessIdx;
    ULONG ThreadId;
    ULONG StartAddress;
    ULONG CrossThreadFlags;
    ULONG ResumeCount;
    ULONG GrantedAccess;
} DBGK_THREAD;

/* ---- Global static state ---- */

static DBGK_OBJECT  g_Objects[DBGK_MAX_OBJECTS];
static DBGK_PROCESS g_Processes[DBGK_MAX_PROCESSES];
static DBGK_THREAD  g_Threads[DBGK_MAX_THREADS];
static DBGK_EVENT   g_Events[DBGK_MAX_EVENTS];

static BOOLEAN g_Initialized = FALSE;
static ULONG   g_CurrentProcessIdx = DBGK_INVALID_IDX;
static ULONG   g_CurrentThreadId = 0u;
static ULONG   g_LastEventId = 0u;
static NTSTATUS g_LastReturnedStatus = STATUS_SUCCESS;
static ULONG   g_Scratch[32];

/* ---- Freestanding helpers ---- */

static void dbgk_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static ULONG dbgk_obj_idx_from_handle(HANDLE h) {
    if (h == 0u || h > DBGK_MAX_OBJECTS) {
        return DBGK_INVALID_IDX;
    }
    ULONG idx = h - 1u;
    if (!g_Objects[idx].Used) {
        return DBGK_INVALID_IDX;
    }
    return idx;
}

static ULONG dbgk_proc_idx_from_handle(HANDLE h) {
    if (h == 0u || h > DBGK_MAX_PROCESSES) {
        return DBGK_INVALID_IDX;
    }
    ULONG idx = h - 1u;
    if (!g_Processes[idx].Used) {
        return DBGK_INVALID_IDX;
    }
    return idx;
}

static ULONG dbgk_thread_idx_from_handle(HANDLE h) {
    if (h == 0u || h > DBGK_MAX_THREADS) {
        return DBGK_INVALID_IDX;
    }
    ULONG idx = h - 1u;
    if (!g_Threads[idx].Used) {
        return DBGK_INVALID_IDX;
    }
    return idx;
}

static void dbgk_list_append(DBGK_OBJECT *obj, ULONG ev_idx) {
    DBGK_EVENT *ev = &g_Events[ev_idx];
    ev->Next = DBGK_INVALID_IDX;
    ev->Prev = obj->TailIdx;
    if (obj->TailIdx == DBGK_INVALID_IDX) {
        obj->HeadIdx = ev_idx;
    } else {
        g_Events[obj->TailIdx].Next = ev_idx;
    }
    obj->TailIdx = ev_idx;
    obj->EventCount++;
}

static void dbgk_list_remove(DBGK_OBJECT *obj, ULONG ev_idx) {
    DBGK_EVENT *ev = &g_Events[ev_idx];
    if (ev->Prev != DBGK_INVALID_IDX) {
        g_Events[ev->Prev].Next = ev->Next;
    } else {
        obj->HeadIdx = ev->Next;
    }
    if (ev->Next != DBGK_INVALID_IDX) {
        g_Events[ev->Next].Prev = ev->Prev;
    } else {
        obj->TailIdx = ev->Prev;
    }
    ev->Prev = DBGK_INVALID_IDX;
    ev->Next = DBGK_INVALID_IDX;
    if (obj->EventCount > 0u) {
        obj->EventCount--;
    }
}

static void dbgk_free_event(ULONG ev_idx) {
    if (ev_idx < DBGK_MAX_EVENTS) {
        dbgk_zero(&g_Events[ev_idx], sizeof(g_Events[ev_idx]));
        g_Events[ev_idx].Next = DBGK_INVALID_IDX;
        g_Events[ev_idx].Prev = DBGK_INVALID_IDX;
        g_Events[ev_idx].DebugObjectIdx = DBGK_INVALID_IDX;
        g_Events[ev_idx].ProcessIdx = DBGK_INVALID_IDX;
        g_Events[ev_idx].ThreadIdx = DBGK_INVALID_IDX;
    }
}

static ULONG dbgk_alloc_event(void) {
    ULONG i;
    for (i = 0; i < DBGK_MAX_EVENTS; i++) {
        if (!g_Events[i].Used) {
            dbgk_zero(&g_Events[i], sizeof(g_Events[i]));
            g_Events[i].Used = TRUE;
            g_Events[i].Next = DBGK_INVALID_IDX;
            g_Events[i].Prev = DBGK_INVALID_IDX;
            g_Events[i].DebugObjectIdx = DBGK_INVALID_IDX;
            g_Events[i].ProcessIdx = DBGK_INVALID_IDX;
            g_Events[i].ThreadIdx = DBGK_INVALID_IDX;
            return i;
        }
    }
    return DBGK_INVALID_IDX;
}

static void dbgk_wake_target(ULONG ev_idx) {
    if (ev_idx >= DBGK_MAX_EVENTS || !g_Events[ev_idx].Used) {
        return;
    }
    DBGK_EVENT *ev = &g_Events[ev_idx];
    if ((ev->Flags & DEBUG_EVENT_SUSPEND) != 0u && ev->ThreadIdx < DBGK_MAX_THREADS) {
        DBGK_THREAD *th = &g_Threads[ev->ThreadIdx];
        if (th->Used) {
            th->Suspended = FALSE;
            th->ResumeCount++;
        }
    }
    g_LastReturnedStatus = (NTSTATUS)ev->ApiMsg.Words[1];
    dbgk_free_event(ev_idx);
}

static void dbgk_mark_process_peb(DBGK_PROCESS *proc) {
    if (proc == NULL || !proc->Used) {
        return;
    }
    proc->BeingDebugged = (proc->DebugPortIdx != DBGK_INVALID_IDX) ? TRUE : FALSE;
}

/* ---- Initialization ---- */

WASM_EXPORT NTSTATUS DbgkInitialize(void) {
    ULONG i;
    dbgk_zero(g_Objects, sizeof(g_Objects));
    dbgk_zero(g_Processes, sizeof(g_Processes));
    dbgk_zero(g_Threads, sizeof(g_Threads));
    dbgk_zero(g_Events, sizeof(g_Events));
    dbgk_zero(g_Scratch, sizeof(g_Scratch));

    for (i = 0; i < DBGK_MAX_OBJECTS; i++) {
        g_Objects[i].HeadIdx = DBGK_INVALID_IDX;
        g_Objects[i].TailIdx = DBGK_INVALID_IDX;
    }
    for (i = 0; i < DBGK_MAX_PROCESSES; i++) {
        g_Processes[i].DebugPortIdx = DBGK_INVALID_IDX;
    }
    for (i = 0; i < DBGK_MAX_THREADS; i++) {
        g_Threads[i].ProcessIdx = DBGK_INVALID_IDX;
    }
    for (i = 0; i < DBGK_MAX_EVENTS; i++) {
        g_Events[i].Next = DBGK_INVALID_IDX;
        g_Events[i].Prev = DBGK_INVALID_IDX;
        g_Events[i].DebugObjectIdx = DBGK_INVALID_IDX;
        g_Events[i].ProcessIdx = DBGK_INVALID_IDX;
        g_Events[i].ThreadIdx = DBGK_INVALID_IDX;
    }

    g_CurrentProcessIdx = DBGK_INVALID_IDX;
    g_CurrentThreadId = 0u;
    g_LastEventId = 0u;
    g_LastReturnedStatus = STATUS_SUCCESS;
    g_Initialized = TRUE;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS DbgkReset(void) {
    return DbgkInitialize();
}

WASM_EXPORT ULONG *DbgkGetScratchPtr(void) {
    return g_Scratch;
}

/* ---- Process / Thread state registry ---- */

WASM_EXPORT HANDLE DbgkRegisterProcess(
    ULONG ProcessId,
    ULONG ParentProcessId,
    ULONG Flags,
    ULONG ImageBase,
    ULONG DebugInfoOffset,
    ULONG DebugInfoSize,
    ULONG FileHandle
) {
    ULONG i;
    if (!g_Initialized) {
        DbgkInitialize();
    }
    for (i = 0; i < DBGK_MAX_PROCESSES; i++) {
        if (!g_Processes[i].Used) {
            DBGK_PROCESS *p = &g_Processes[i];
            dbgk_zero(p, sizeof(*p));
            p->Used = TRUE;
            p->ProcessId = ProcessId;
            p->ParentProcessId = ParentProcessId;
            p->Flags = Flags;
            p->DebugPortIdx = DBGK_INVALID_IDX;
            p->ImageBase = ImageBase;
            p->DebugInfoOffset = DebugInfoOffset;
            p->DebugInfoSize = DebugInfoSize;
            p->FileHandle = FileHandle;
            return (HANDLE)(i + 1u);
        }
    }
    return 0u;
}

WASM_EXPORT NTSTATUS DbgkUnregisterProcess(HANDLE ProcessHandle) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG i;
    if (idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    for (i = 0; i < DBGK_MAX_THREADS; i++) {
        if (g_Threads[i].Used && g_Threads[i].ProcessIdx == idx) {
            dbgk_zero(&g_Threads[i], sizeof(g_Threads[i]));
            g_Threads[i].ProcessIdx = DBGK_INVALID_IDX;
        }
    }
    dbgk_zero(&g_Processes[idx], sizeof(g_Processes[idx]));
    g_Processes[idx].DebugPortIdx = DBGK_INVALID_IDX;
    return STATUS_SUCCESS;
}

WASM_EXPORT HANDLE DbgkRegisterThread(
    HANDLE ProcessHandle,
    ULONG ThreadId,
    ULONG StartAddress,
    ULONG CrossThreadFlags
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG i;
    if (p_idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    for (i = 0; i < DBGK_MAX_THREADS; i++) {
        if (!g_Threads[i].Used) {
            DBGK_THREAD *t = &g_Threads[i];
            dbgk_zero(t, sizeof(*t));
            t->Used = TRUE;
            t->ProcessIdx = p_idx;
            t->ThreadId = ThreadId;
            t->StartAddress = StartAddress;
            t->CrossThreadFlags = CrossThreadFlags;
            t->GrantedAccess = 1u;
            return (HANDLE)(i + 1u);
        }
    }
    return 0u;
}

WASM_EXPORT NTSTATUS DbgkUnregisterThread(HANDLE ThreadHandle) {
    ULONG idx = dbgk_thread_idx_from_handle(ThreadHandle);
    if (idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    dbgk_zero(&g_Threads[idx], sizeof(g_Threads[idx]));
    g_Threads[idx].ProcessIdx = DBGK_INVALID_IDX;
    return STATUS_SUCCESS;
}

WASM_EXPORT void DbgkSetCurrentContext(HANDLE ProcessHandle, ULONG ThreadId) {
    g_CurrentProcessIdx = dbgk_proc_idx_from_handle(ProcessHandle);
    g_CurrentThreadId = ThreadId;
}

WASM_EXPORT BYTE DbgkGetProcessBeingDebugged(HANDLE ProcessHandle) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return g_Processes[idx].BeingDebugged ? 1u : 0u;
}

WASM_EXPORT HANDLE DbgkGetProcessDebugPort(HANDLE ProcessHandle) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    if (idx == DBGK_INVALID_IDX || g_Processes[idx].DebugPortIdx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return (HANDLE)(g_Processes[idx].DebugPortIdx + 1u);
}

WASM_EXPORT NTSTATUS DbgkGetProcessExitStatus(HANDLE ProcessHandle) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    if (idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    return g_Processes[idx].ExitStatus;
}

WASM_EXPORT ULONG DbgkGetProcessFlags(HANDLE ProcessHandle) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return g_Processes[idx].Flags;
}

WASM_EXPORT NTSTATUS DbgkSetProcessFlags(HANDLE ProcessHandle, ULONG Flags) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    if (idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    g_Processes[idx].Flags = Flags;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG DbgkGetProcessSuspendCount(HANDLE ProcessHandle) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return g_Processes[idx].SuspendCount;
}

WASM_EXPORT ULONG DbgkGetThreadFlags(HANDLE ThreadHandle) {
    ULONG idx = dbgk_thread_idx_from_handle(ThreadHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return g_Threads[idx].CrossThreadFlags;
}

WASM_EXPORT NTSTATUS DbgkSetThreadFlags(HANDLE ThreadHandle, ULONG CrossThreadFlags) {
    ULONG idx = dbgk_thread_idx_from_handle(ThreadHandle);
    if (idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    g_Threads[idx].CrossThreadFlags = CrossThreadFlags;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG DbgkGetThreadResumeCount(HANDLE ThreadHandle) {
    ULONG idx = dbgk_thread_idx_from_handle(ThreadHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return g_Threads[idx].ResumeCount;
}

/* ---- DbgkApiNumber message pack/unpack (ntdbg.h) ---- */

WASM_EXPORT NTSTATUS DbgkPackApiMsg(
    ULONG ApiNumber,
    ULONG Param0,
    ULONG Param1,
    ULONG Param2,
    ULONG Param3,
    ULONG Param4,
    ULONG *OutMsgWords,
    ULONG OutWordCount
) {
    ULONG i;
    if (OutMsgWords == NULL || OutWordCount < DBGKM_FLAT_WORDS) {
        return STATUS_INFO_LENGTH_MISMATCH;
    }
    if (ApiNumber >= DbgKmMaxApiNumber) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < DBGKM_FLAT_WORDS; i++) {
        OutMsgWords[i] = 0u;
    }
    OutMsgWords[0] = ApiNumber;
    OutMsgWords[1] = (ULONG)STATUS_PENDING;

    switch (ApiNumber) {
        case DbgKmExceptionApi:
            /* Param0=Code, Param1=Flags, Param2=Address, Param3=FirstChance, Param4=NumParams */
            OutMsgWords[2] = Param0;
            OutMsgWords[3] = Param1;
            OutMsgWords[4] = Param2;
            OutMsgWords[5] = Param3 ? 1u : 0u;
            OutMsgWords[6] = Param4;
            break;

        case DbgKmCreateThreadApi:
            /* Param0=SubSystemKey, Param1=StartAddress */
            OutMsgWords[2] = Param0;
            OutMsgWords[3] = Param1;
            break;

        case DbgKmCreateProcessApi:
            /* Param0=FileHandle, Param1=BaseOfImage, Param2=DebugInfoOffset, Param3=DebugInfoSize, Param4=InitialStartAddress */
            OutMsgWords[2] = 0u;      /* SubSystemKey */
            OutMsgWords[3] = Param0;  /* FileHandle */
            OutMsgWords[4] = Param1;  /* BaseOfImage */
            OutMsgWords[5] = Param2;  /* DebugInfoFileOffset */
            OutMsgWords[6] = Param3;  /* DebugInfoSize */
            OutMsgWords[7] = 0u;      /* InitialThread.SubSystemKey */
            OutMsgWords[8] = Param4;  /* InitialThread.StartAddress */
            break;

        case DbgKmExitThreadApi:
        case DbgKmExitProcessApi:
            /* Param0=ExitStatus */
            OutMsgWords[2] = Param0;
            break;

        case DbgKmLoadDllApi:
            /* Param0=FileHandle, Param1=BaseOfDll, Param2=DebugInfoOffset, Param3=DebugInfoSize */
            OutMsgWords[2] = Param0;
            OutMsgWords[3] = Param1;
            OutMsgWords[4] = Param2;
            OutMsgWords[5] = Param3;
            break;

        case DbgKmUnloadDllApi:
            /* Param0=BaseAddress */
            OutMsgWords[2] = Param0;
            break;

        default:
            return STATUS_INVALID_PARAMETER;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS DbgkUnpackApiMsg(
    const ULONG *MsgWords,
    ULONG WordCount,
    ULONG *OutApiNumber,
    ULONG *OutReturnedStatus,
    ULONG *OutParams5
) {
    ULONG api;
    if (MsgWords == NULL || WordCount < DBGKM_FLAT_WORDS ||
        OutApiNumber == NULL || OutReturnedStatus == NULL || OutParams5 == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    api = MsgWords[0];
    if (api >= DbgKmMaxApiNumber) {
        return STATUS_INVALID_PARAMETER;
    }
    *OutApiNumber = api;
    *OutReturnedStatus = MsgWords[1];
    OutParams5[0] = 0u;
    OutParams5[1] = 0u;
    OutParams5[2] = 0u;
    OutParams5[3] = 0u;
    OutParams5[4] = 0u;

    switch (api) {
        case DbgKmExceptionApi:
            OutParams5[0] = MsgWords[2];
            OutParams5[1] = MsgWords[3];
            OutParams5[2] = MsgWords[4];
            OutParams5[3] = MsgWords[5];
            OutParams5[4] = MsgWords[6];
            break;

        case DbgKmCreateThreadApi:
            OutParams5[0] = MsgWords[2];
            OutParams5[1] = MsgWords[3];
            break;

        case DbgKmCreateProcessApi:
            OutParams5[0] = MsgWords[3]; /* FileHandle */
            OutParams5[1] = MsgWords[4]; /* BaseOfImage */
            OutParams5[2] = MsgWords[5]; /* DebugInfoFileOffset */
            OutParams5[3] = MsgWords[6]; /* DebugInfoSize */
            OutParams5[4] = MsgWords[8]; /* InitialThread.StartAddress */
            break;

        case DbgKmExitThreadApi:
        case DbgKmExitProcessApi:
            OutParams5[0] = MsgWords[2];
            break;

        case DbgKmLoadDllApi:
            OutParams5[0] = MsgWords[2];
            OutParams5[1] = MsgWords[3];
            OutParams5[2] = MsgWords[4];
            OutParams5[3] = MsgWords[5];
            break;

        case DbgKmUnloadDllApi:
            OutParams5[0] = MsgWords[2];
            break;

        default:
            return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

/* ---- Core NT 5.1 Debug Object APIs (dbgkobj.c) ---- */

WASM_EXPORT NTSTATUS NtCreateDebugObject(
    HANDLE *DebugObjectHandle,
    ULONG DesiredAccess,
    ULONG Flags
) {
    ULONG i;
    (void)DesiredAccess;
    if (!g_Initialized) {
        DbgkInitialize();
    }
    if (DebugObjectHandle == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *DebugObjectHandle = 0u;
    if ((Flags & ~DEBUG_KILL_ON_CLOSE) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0; i < DBGK_MAX_OBJECTS; i++) {
        if (!g_Objects[i].Used) {
            DBGK_OBJECT *obj = &g_Objects[i];
            dbgk_zero(obj, sizeof(*obj));
            obj->Used = TRUE;
            obj->EventsPresent = FALSE;
            obj->HeadIdx = DBGK_INVALID_IDX;
            obj->TailIdx = DBGK_INVALID_IDX;
            obj->RefCount = 1u;
            obj->Flags = (Flags & DEBUG_KILL_ON_CLOSE) ? DEBUG_OBJECT_KILL_ON_CLOSE : 0u;
            *DebugObjectHandle = (HANDLE)(i + 1u);
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT NTSTATUS NtSetInformationDebugObject(
    HANDLE DebugObjectHandle,
    ULONG DebugObjectInformationClass,
    const ULONG *DebugInformation,
    ULONG DebugInformationLength,
    ULONG *ReturnLength
) {
    ULONG idx;
    ULONG flags;
    if (ReturnLength != NULL) {
        *ReturnLength = 0u;
    }
    if (DebugInformation == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (DebugObjectInformationClass != DebugObjectFlags) {
        return STATUS_INVALID_PARAMETER;
    }
    if (DebugInformationLength != sizeof(ULONG)) {
        if (ReturnLength != NULL) {
            *ReturnLength = (ULONG)sizeof(ULONG);
        }
        return STATUS_INFO_LENGTH_MISMATCH;
    }
    flags = *DebugInformation;
    if ((flags & ~DEBUG_KILL_ON_CLOSE) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    if (idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    if (flags & DEBUG_KILL_ON_CLOSE) {
        g_Objects[idx].Flags |= DEBUG_OBJECT_KILL_ON_CLOSE;
    } else {
        g_Objects[idx].Flags &= ~DEBUG_OBJECT_KILL_ON_CLOSE;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtQueryInformationDebugObject(
    HANDLE DebugObjectHandle,
    ULONG DebugObjectInformationClass,
    ULONG *DebugInformation,
    ULONG DebugInformationLength,
    ULONG *ReturnLength
) {
    ULONG idx;
    if (ReturnLength != NULL) {
        *ReturnLength = 0u;
    }
    if (DebugInformation == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (DebugObjectInformationClass != DebugObjectFlags) {
        return STATUS_INVALID_PARAMETER;
    }
    if (DebugInformationLength != sizeof(ULONG)) {
        if (ReturnLength != NULL) {
            *ReturnLength = (ULONG)sizeof(ULONG);
        }
        return STATUS_INFO_LENGTH_MISMATCH;
    }
    idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    if (idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    *DebugInformation = (g_Objects[idx].Flags & DEBUG_OBJECT_KILL_ON_CLOSE)
        ? DEBUG_KILL_ON_CLOSE : 0u;
    if (ReturnLength != NULL) {
        *ReturnLength = (ULONG)sizeof(ULONG);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS DbgkpCloseObject(HANDLE DebugObjectHandle) {
    ULONG idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    DBGK_OBJECT *obj;
    ULONG saved_head;
    ULONG i;

    if (idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    obj = &g_Objects[idx];
    obj->Flags |= DEBUG_OBJECT_DELETE_PENDING;

    /* Detach queued events before waking */
    saved_head = obj->HeadIdx;
    obj->HeadIdx = DBGK_INVALID_IDX;
    obj->TailIdx = DBGK_INVALID_IDX;
    obj->EventCount = 0u;
    obj->EventsPresent = TRUE;

    /* Clear debug port on every process referencing this debug object */
    for (i = 0; i < DBGK_MAX_PROCESSES; i++) {
        DBGK_PROCESS *p = &g_Processes[i];
        if (p->Used && p->DebugPortIdx == idx) {
            p->DebugPortIdx = DBGK_INVALID_IDX;
            dbgk_mark_process_peb(p);
            if ((obj->Flags & DEBUG_OBJECT_KILL_ON_CLOSE) != 0u) {
                p->Terminated = TRUE;
                p->ExitStatus = STATUS_DEBUGGER_INACTIVE;
            }
            if (obj->RefCount > 0u) {
                obj->RefCount--;
            }
        }
    }

    /* Wake all removed events with STATUS_DEBUGGER_INACTIVE */
    while (saved_head != DBGK_INVALID_IDX) {
        ULONG next = g_Events[saved_head].Next;
        g_Events[saved_head].Status = STATUS_DEBUGGER_INACTIVE;
        g_Events[saved_head].ApiMsg.Words[1] = (ULONG)STATUS_DEBUGGER_INACTIVE;
        dbgk_wake_target(saved_head);
        saved_head = next;
    }

    obj->Used = FALSE;
    obj->RefCount = 0u;
    obj->EventsPresent = FALSE;
    return STATUS_SUCCESS;
}

WASM_EXPORT void DbgkCopyProcessDebugPort(
    HANDLE TargetProcessHandle,
    HANDLE SourceProcessHandle
) {
    ULONG t_idx = dbgk_proc_idx_from_handle(TargetProcessHandle);
    ULONG s_idx = dbgk_proc_idx_from_handle(SourceProcessHandle);
    if (t_idx == DBGK_INVALID_IDX) {
        return;
    }
    g_Processes[t_idx].DebugPortIdx = DBGK_INVALID_IDX;
    if (s_idx == DBGK_INVALID_IDX) {
        return;
    }
    if ((g_Processes[s_idx].Flags & PS_PROCESS_FLAGS_NO_DEBUG_INHERIT) != 0u) {
        return;
    }
    ULONG obj_idx = g_Processes[s_idx].DebugPortIdx;
    if (obj_idx != DBGK_INVALID_IDX && g_Objects[obj_idx].Used) {
        if ((g_Objects[obj_idx].Flags & DEBUG_OBJECT_DELETE_PENDING) == 0u) {
            g_Objects[obj_idx].RefCount++;
            g_Processes[t_idx].DebugPortIdx = obj_idx;
            dbgk_mark_process_peb(&g_Processes[t_idx]);
        }
    }
}

WASM_EXPORT NTSTATUS DbgkOpenProcessDebugPort(
    HANDLE ProcessHandle,
    HANDLE *OutDebugObjectHandle
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG obj_idx;
    if (OutDebugObjectHandle == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *OutDebugObjectHandle = 0u;
    if (p_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    obj_idx = g_Processes[p_idx].DebugPortIdx;
    if (obj_idx == DBGK_INVALID_IDX || !g_Objects[obj_idx].Used) {
        return STATUS_PORT_NOT_SET;
    }
    g_Objects[obj_idx].RefCount++;
    *OutDebugObjectHandle = (HANDLE)(obj_idx + 1u);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS DbgkpQueueMessage(
    HANDLE ProcessHandle,
    HANDLE ThreadHandle,
    const ULONG *ApiMsgWords,
    ULONG Flags,
    HANDLE TargetDebugObjectHandle
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG t_idx = dbgk_thread_idx_from_handle(ThreadHandle);
    ULONG obj_idx = DBGK_INVALID_IDX;
    ULONG ev_idx;
    ULONG api_num;
    ULONG i;

    if (p_idx == DBGK_INVALID_IDX || t_idx == DBGK_INVALID_IDX || ApiMsgWords == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    api_num = ApiMsgWords[0];
    if (api_num >= DbgKmMaxApiNumber) {
        return STATUS_INVALID_PARAMETER;
    }

    if ((Flags & DEBUG_EVENT_NOWAIT) != 0u) {
        obj_idx = dbgk_obj_idx_from_handle(TargetDebugObjectHandle);
    } else {
        obj_idx = g_Processes[p_idx].DebugPortIdx;
        if (api_num == DbgKmCreateThreadApi || api_num == DbgKmCreateProcessApi) {
            if ((g_Threads[t_idx].CrossThreadFlags & PS_CROSS_THREAD_FLAGS_SKIP_CREATION_MSG) != 0u) {
                obj_idx = DBGK_INVALID_IDX;
            }
        }
        if (api_num == DbgKmExitThreadApi || api_num == DbgKmExitProcessApi) {
            if ((g_Threads[t_idx].CrossThreadFlags & PS_CROSS_THREAD_FLAGS_SKIP_TERMINATION_MSG) != 0u) {
                obj_idx = DBGK_INVALID_IDX;
            }
        }
    }

    if (obj_idx == DBGK_INVALID_IDX || !g_Objects[obj_idx].Used) {
        return STATUS_PORT_NOT_SET;
    }

    if ((g_Objects[obj_idx].Flags & DEBUG_OBJECT_DELETE_PENDING) != 0u) {
        return STATUS_DEBUGGER_INACTIVE;
    }

    ev_idx = dbgk_alloc_event();
    if (ev_idx == DBGK_INVALID_IDX) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    g_Events[ev_idx].DebugObjectIdx = obj_idx;
    g_Events[ev_idx].ProcessIdx = p_idx;
    g_Events[ev_idx].ThreadIdx = t_idx;
    g_Events[ev_idx].ProcessId = g_Processes[p_idx].ProcessId;
    g_Events[ev_idx].ThreadId = g_Threads[t_idx].ThreadId;
    g_Events[ev_idx].Flags = Flags;
    if ((Flags & DEBUG_EVENT_NOWAIT) != 0u) {
        g_Events[ev_idx].Flags |= DEBUG_EVENT_INACTIVE;
        g_Events[ev_idx].BackoutThreadId = g_CurrentThreadId;
    }
    g_Events[ev_idx].Status = STATUS_PENDING;
    for (i = 0; i < DBGKM_FLAT_WORDS; i++) {
        g_Events[ev_idx].ApiMsg.Words[i] = ApiMsgWords[i];
    }

    dbgk_list_append(&g_Objects[obj_idx], ev_idx);
    if ((Flags & DEBUG_EVENT_NOWAIT) == 0u) {
        g_Objects[obj_idx].EventsPresent = TRUE;
    }
    g_LastEventId = ev_idx + 1u;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS DbgkClearProcessDebugObject(
    HANDLE ProcessHandle,
    HANDLE SourceDebugObjectHandle
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG src_idx = (SourceDebugObjectHandle == 0u)
        ? DBGK_INVALID_IDX
        : dbgk_obj_idx_from_handle(SourceDebugObjectHandle);
    ULONG obj_idx;
    DBGK_OBJECT *obj;
    ULONG entry;
    ULONG next;
    ULONG temp_head = DBGK_INVALID_IDX;
    ULONG temp_tail = DBGK_INVALID_IDX;

    if (p_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    obj_idx = g_Processes[p_idx].DebugPortIdx;
    if (obj_idx == DBGK_INVALID_IDX ||
        (SourceDebugObjectHandle != 0u && obj_idx != src_idx)) {
        return STATUS_PORT_NOT_SET;
    }

    g_Processes[p_idx].DebugPortIdx = DBGK_INVALID_IDX;
    dbgk_mark_process_peb(&g_Processes[p_idx]);

    obj = &g_Objects[obj_idx];
    for (entry = obj->HeadIdx; entry != DBGK_INVALID_IDX; entry = next) {
        next = g_Events[entry].Next;
        if (g_Events[entry].ProcessIdx == p_idx) {
            dbgk_list_remove(obj, entry);
            g_Events[entry].Next = DBGK_INVALID_IDX;
            g_Events[entry].Prev = temp_tail;
            if (temp_tail == DBGK_INVALID_IDX) {
                temp_head = entry;
            } else {
                g_Events[temp_tail].Next = entry;
            }
            temp_tail = entry;
        }
    }

    if (obj->RefCount > 0u) {
        obj->RefCount--;
    }

    while (temp_head != DBGK_INVALID_IDX) {
        next = g_Events[temp_head].Next;
        g_Events[temp_head].Status = STATUS_DEBUGGER_INACTIVE;
        g_Events[temp_head].ApiMsg.Words[1] = (ULONG)STATUS_DEBUGGER_INACTIVE;
        dbgk_wake_target(temp_head);
        temp_head = next;
    }

    return STATUS_SUCCESS;
}

static NTSTATUS dbgk_post_fake_thread_messages(
    ULONG p_idx,
    ULONG obj_idx
) {
    ULONG i;
    BOOLEAN first = TRUE;
    BOOLEAN found_any = FALSE;
    DBGK_PROCESS *proc = &g_Processes[p_idx];
    ULONG msg[DBGKM_FLAT_WORDS];
    NTSTATUS status = STATUS_UNSUCCESSFUL;

    for (i = 0; i < DBGK_MAX_THREADS; i++) {
        DBGK_THREAD *th = &g_Threads[i];
        ULONG flags = DEBUG_EVENT_NOWAIT | DEBUG_EVENT_RELEASE;
        if (!th->Used || th->ProcessIdx != p_idx) {
            continue;
        }
        found_any = TRUE;
        if ((th->CrossThreadFlags & PS_CROSS_THREAD_FLAGS_SYSTEM) == 0u) {
            th->Suspended = TRUE;
            flags |= DEBUG_EVENT_SUSPEND;
        }
        if (first) {
            DbgkPackApiMsg(
                DbgKmCreateProcessApi,
                proc->FileHandle,
                proc->ImageBase,
                proc->DebugInfoOffset,
                proc->DebugInfoSize,
                0u, /* NT5.1 dbgkobj.c: StartAddress is NULL on attach */
                msg,
                DBGKM_FLAT_WORDS
            );
            first = FALSE;
        } else {
            DbgkPackApiMsg(
                DbgKmCreateThreadApi,
                0u,
                th->StartAddress,
                0u,
                0u,
                0u,
                msg,
                DBGKM_FLAT_WORDS
            );
        }
        status = DbgkpQueueMessage(
            (HANDLE)(p_idx + 1u),
            (HANDLE)(i + 1u),
            msg,
            flags,
            (HANDLE)(obj_idx + 1u)
        );
        if (!NT_SUCCESS(status)) {
            if ((flags & DEBUG_EVENT_SUSPEND) != 0u) {
                th->Suspended = FALSE;
                th->ResumeCount++;
            }
            return status;
        }
    }

    return found_any ? STATUS_SUCCESS : STATUS_UNSUCCESSFUL;
}

static NTSTATUS dbgk_set_process_debug_object(
    ULONG p_idx,
    ULONG obj_idx,
    NTSTATUS msg_status
) {
    DBGK_PROCESS *proc = &g_Processes[p_idx];
    DBGK_OBJECT *obj = &g_Objects[obj_idx];
    NTSTATUS status = NT_SUCCESS(msg_status) ? STATUS_SUCCESS : msg_status;
    BOOLEAN first = TRUE;
    ULONG entry;
    ULONG next;

    if (NT_SUCCESS(status)) {
        if (proc->DebugPortIdx != DBGK_INVALID_IDX) {
            status = STATUS_PORT_ALREADY_SET;
        } else if ((obj->Flags & DEBUG_OBJECT_DELETE_PENDING) != 0u) {
            status = STATUS_DEBUGGER_INACTIVE;
        } else {
            proc->DebugPortIdx = obj_idx;
            proc->Flags |= PS_PROCESS_FLAGS_NO_DEBUG_INHERIT;
            obj->RefCount++;
        }
    }

    for (entry = obj->HeadIdx; entry != DBGK_INVALID_IDX; entry = next) {
        DBGK_EVENT *ev = &g_Events[entry];
        next = ev->Next;
        if ((ev->Flags & DEBUG_EVENT_INACTIVE) != 0u &&
            ev->ProcessIdx == p_idx &&
            ev->BackoutThreadId == g_CurrentThreadId) {
            DBGK_THREAD *th = (ev->ThreadIdx < DBGK_MAX_THREADS)
                ? &g_Threads[ev->ThreadIdx] : NULL;
            if (NT_SUCCESS(status) && th != NULL && th->Used &&
                th->GrantedAccess != 0u &&
                (th->CrossThreadFlags & PS_CROSS_THREAD_FLAGS_SYSTEM) == 0u) {
                if ((ev->Flags & DEBUG_EVENT_PROTECT_FAILED) != 0u) {
                    th->CrossThreadFlags |= PS_CROSS_THREAD_FLAGS_SKIP_TERMINATION_MSG;
                    dbgk_list_remove(obj, entry);
                    dbgk_wake_target(entry);
                } else {
                    if (first) {
                        ev->Flags &= ~DEBUG_EVENT_INACTIVE;
                        obj->EventsPresent = TRUE;
                        first = FALSE;
                    }
                    ev->BackoutThreadId = 0u;
                    th->CrossThreadFlags |= PS_CROSS_THREAD_FLAGS_SKIP_CREATION_MSG;
                    ev->Flags &= ~DEBUG_EVENT_RELEASE;
                }
            } else {
                dbgk_list_remove(obj, entry);
                dbgk_wake_target(entry);
            }
        }
    }

    if (NT_SUCCESS(status)) {
        dbgk_mark_process_peb(proc);
    }
    return status;
}

WASM_EXPORT NTSTATUS NtDebugActiveProcess(
    HANDLE ProcessHandle,
    HANDLE DebugObjectHandle
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG obj_idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    NTSTATUS msg_status;

    if (p_idx == DBGK_INVALID_IDX || obj_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    if (p_idx == g_CurrentProcessIdx ||
        (g_Processes[p_idx].Flags & PS_PROCESS_FLAGS_SYSTEM) != 0u) {
        return STATUS_ACCESS_DENIED;
    }
    if ((g_Processes[p_idx].Flags & PS_PROCESS_FLAGS_RUNDOWN_EXITED) != 0u ||
        g_Processes[p_idx].Terminated) {
        return STATUS_PROCESS_IS_TERMINATING;
    }
    if (g_Processes[p_idx].DebugPortIdx != DBGK_INVALID_IDX) {
        return STATUS_PORT_ALREADY_SET;
    }

    msg_status = dbgk_post_fake_thread_messages(p_idx, obj_idx);
    return dbgk_set_process_debug_object(p_idx, obj_idx, msg_status);
}

WASM_EXPORT NTSTATUS NtRemoveProcessDebug(
    HANDLE ProcessHandle,
    HANDLE DebugObjectHandle
) {
    return DbgkClearProcessDebugObject(ProcessHandle, DebugObjectHandle);
}

/* ---- State-change conversion, wait, and continue (dbgkobj.c) ---- */

WASM_EXPORT NTSTATUS DbgkpConvertKernelToUserStateChange(
    ULONG EventId,
    ULONG *OutStateChangeWords,
    ULONG OutWordCount
) {
    ULONG ev_idx;
    DBGK_EVENT *ev;
    ULONG api_num;
    ULONG i;

    if (OutStateChangeWords == NULL || OutWordCount < DBGUI_STATE_CHANGE_WORDS) {
        return STATUS_INFO_LENGTH_MISMATCH;
    }
    if (EventId == 0u || EventId > DBGK_MAX_EVENTS) {
        return STATUS_INVALID_PARAMETER;
    }
    ev_idx = EventId - 1u;
    ev = &g_Events[ev_idx];
    if (!ev->Used) {
        return STATUS_INVALID_PARAMETER;
    }

    for (i = 0; i < DBGUI_STATE_CHANGE_WORDS; i++) {
        OutStateChangeWords[i] = 0u;
    }
    OutStateChangeWords[1] = ev->ProcessId;
    OutStateChangeWords[2] = ev->ThreadId;

    api_num = ev->ApiMsg.Words[0];
    switch (api_num) {
        case DbgKmExceptionApi: {
            ULONG code = ev->ApiMsg.Words[2];
            if (code == (ULONG)STATUS_BREAKPOINT) {
                OutStateChangeWords[0] = DbgBreakpointStateChange;
            } else if (code == (ULONG)STATUS_SINGLE_STEP) {
                OutStateChangeWords[0] = DbgSingleStepStateChange;
            } else {
                OutStateChangeWords[0] = DbgExceptionStateChange;
            }
            OutStateChangeWords[5] = ev->ApiMsg.Words[2];
            OutStateChangeWords[6] = ev->ApiMsg.Words[3];
            OutStateChangeWords[7] = ev->ApiMsg.Words[4];
            OutStateChangeWords[8] = ev->ApiMsg.Words[5];
            OutStateChangeWords[9] = ev->ApiMsg.Words[6];
            break;
        }
        case DbgKmCreateThreadApi:
            OutStateChangeWords[0] = DbgCreateThreadStateChange;
            OutStateChangeWords[3] = ev->ThreadIdx + 1u; /* HandleToThread */
            OutStateChangeWords[5] = ev->ApiMsg.Words[2];
            OutStateChangeWords[6] = ev->ApiMsg.Words[3];
            break;

        case DbgKmCreateProcessApi:
            OutStateChangeWords[0] = DbgCreateProcessStateChange;
            OutStateChangeWords[3] = ev->ProcessIdx + 1u; /* HandleToProcess */
            OutStateChangeWords[4] = ev->ThreadIdx + 1u;  /* HandleToThread */
            OutStateChangeWords[5] = ev->ApiMsg.Words[2];
            OutStateChangeWords[6] = ev->ApiMsg.Words[3];
            OutStateChangeWords[7] = ev->ApiMsg.Words[4];
            OutStateChangeWords[8] = ev->ApiMsg.Words[5];
            OutStateChangeWords[9] = ev->ApiMsg.Words[6];
            OutStateChangeWords[10] = ev->ApiMsg.Words[7];
            OutStateChangeWords[11] = ev->ApiMsg.Words[8];
            break;

        case DbgKmExitThreadApi:
            OutStateChangeWords[0] = DbgExitThreadStateChange;
            OutStateChangeWords[5] = ev->ApiMsg.Words[2];
            break;

        case DbgKmExitProcessApi:
            OutStateChangeWords[0] = DbgExitProcessStateChange;
            OutStateChangeWords[5] = ev->ApiMsg.Words[2];
            break;

        case DbgKmLoadDllApi:
            OutStateChangeWords[0] = DbgLoadDllStateChange;
            OutStateChangeWords[5] = ev->ApiMsg.Words[2];
            OutStateChangeWords[6] = ev->ApiMsg.Words[3];
            OutStateChangeWords[7] = ev->ApiMsg.Words[4];
            OutStateChangeWords[8] = ev->ApiMsg.Words[5];
            break;

        case DbgKmUnloadDllApi:
            OutStateChangeWords[0] = DbgUnloadDllStateChange;
            OutStateChangeWords[5] = ev->ApiMsg.Words[2];
            break;

        default:
            return STATUS_INVALID_PARAMETER;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtWaitForDebugEvent(
    HANDLE DebugObjectHandle,
    BYTE Alertable,
    ULONG *OutStateChangeWords,
    ULONG OutWordCount
) {
    ULONG obj_idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    DBGK_OBJECT *obj;
    ULONG entry;
    ULONG entry2;
    ULONG found = DBGK_INVALID_IDX;
    BOOLEAN got_event = FALSE;

    (void)Alertable;
    if (obj_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    if (OutStateChangeWords == NULL || OutWordCount < DBGUI_STATE_CHANGE_WORDS) {
        return STATUS_INFO_LENGTH_MISMATCH;
    }

    obj = &g_Objects[obj_idx];
    if ((obj->Flags & DEBUG_OBJECT_DELETE_PENDING) != 0u) {
        return STATUS_DEBUGGER_INACTIVE;
    }

    /*
     * NT 5.1 dbgkobj.c serialization rule:
     * Only return the earliest unread non-inactive event, and if an earlier
     * event in the list has the same UniqueProcess, mark this event inactive.
     */
    for (entry = obj->HeadIdx; entry != DBGK_INVALID_IDX; entry = g_Events[entry].Next) {
        DBGK_EVENT *ev = &g_Events[entry];
        if ((ev->Flags & (DEBUG_EVENT_READ | DEBUG_EVENT_INACTIVE)) == 0u) {
            got_event = TRUE;
            for (entry2 = obj->HeadIdx; entry2 != entry; entry2 = g_Events[entry2].Next) {
                if (g_Events[entry2].ProcessId == ev->ProcessId) {
                    ev->Flags |= DEBUG_EVENT_INACTIVE;
                    ev->BackoutThreadId = 0u;
                    got_event = FALSE;
                    break;
                }
            }
            if (got_event) {
                found = entry;
                break;
            }
        }
    }

    if (!got_event) {
        obj->EventsPresent = FALSE;
        return STATUS_TIMEOUT;
    }

    DbgkpConvertKernelToUserStateChange(found + 1u, OutStateChangeWords, OutWordCount);
    g_Events[found].Flags |= DEBUG_EVENT_READ;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtDebugContinue(
    HANDLE DebugObjectHandle,
    ULONG ProcessId,
    ULONG ThreadId,
    NTSTATUS ContinueStatus
) {
    ULONG obj_idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    DBGK_OBJECT *obj;
    ULONG entry;
    ULONG next;
    ULONG found = DBGK_INVALID_IDX;
    BOOLEAN got_event = FALSE;

    switch (ContinueStatus) {
        case DBG_EXCEPTION_HANDLED:
        case DBG_EXCEPTION_NOT_HANDLED:
        case DBG_TERMINATE_THREAD:
        case DBG_TERMINATE_PROCESS:
        case DBG_CONTINUE:
            break;
        default:
            return STATUS_INVALID_PARAMETER;
    }

    if (obj_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    obj = &g_Objects[obj_idx];

    for (entry = obj->HeadIdx; entry != DBGK_INVALID_IDX; entry = next) {
        DBGK_EVENT *ev = &g_Events[entry];
        next = ev->Next;
        if (ev->ProcessId == ProcessId) {
            if (!got_event) {
                if (ev->ThreadId == ThreadId &&
                    (ev->Flags & DEBUG_EVENT_READ) != 0u) {
                    dbgk_list_remove(obj, entry);
                    found = entry;
                    got_event = TRUE;
                }
            } else {
                /* Activate the next queued event for the same process */
                ev->Flags &= ~DEBUG_EVENT_INACTIVE;
                obj->EventsPresent = TRUE;
                break;
            }
        }
    }

    if (!got_event) {
        return STATUS_INVALID_PARAMETER;
    }

    g_Events[found].ApiMsg.Words[1] = (ULONG)ContinueStatus;
    g_Events[found].Status = STATUS_SUCCESS;
    dbgk_wake_target(found);
    return STATUS_SUCCESS;
}

/* ---- Port and process event helpers (dbgkport.c, dbgkproc.c) ---- */

WASM_EXPORT BYTE DbgkpSuspendProcess(HANDLE ProcessHandle) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    if ((g_Processes[idx].Flags & PS_PROCESS_FLAGS_PROCESS_DELETE) == 0u) {
        g_Processes[idx].SuspendCount++;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT void DbgkpResumeProcess(HANDLE ProcessHandle) {
    ULONG idx = dbgk_proc_idx_from_handle(ProcessHandle);
    if (idx == DBGK_INVALID_IDX) {
        return;
    }
    if (g_Processes[idx].SuspendCount > 0u) {
        g_Processes[idx].SuspendCount--;
    }
}

WASM_EXPORT BYTE DbgkForwardException(
    HANDLE ProcessHandle,
    HANDLE ThreadHandle,
    ULONG ExceptionCode,
    ULONG ExceptionFlags,
    ULONG ExceptionAddress,
    BYTE DebugException,
    BYTE SecondChance
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG t_idx = dbgk_thread_idx_from_handle(ThreadHandle);
    ULONG msg[DBGKM_FLAT_WORDS];
    NTSTATUS st;

    if (p_idx == DBGK_INVALID_IDX || t_idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    if (DebugException) {
        if ((g_Threads[t_idx].CrossThreadFlags & PS_CROSS_THREAD_FLAGS_HIDEFROMDBG) != 0u) {
            return 0u;
        }
        if (g_Processes[p_idx].DebugPortIdx == DBGK_INVALID_IDX) {
            return 0u;
        }
    } else {
        return 0u;
    }

    DbgkPackApiMsg(
        DbgKmExceptionApi,
        ExceptionCode,
        ExceptionFlags,
        ExceptionAddress,
        SecondChance ? 0u : 1u,
        0u,
        msg,
        DBGKM_FLAT_WORDS
    );
    g_Processes[p_idx].Flags |= PS_PROCESS_FLAGS_CREATE_REPORTED;
    st = DbgkpQueueMessage(ProcessHandle, ThreadHandle, msg, 0u, 0u);
    return NT_SUCCESS(st) ? 1u : 0u;
}

WASM_EXPORT NTSTATUS DbgkCreateThread(
    HANDLE ProcessHandle,
    HANDLE ThreadHandle,
    ULONG StartAddress
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG t_idx = dbgk_thread_idx_from_handle(ThreadHandle);
    ULONG msg[DBGKM_FLAT_WORDS];

    if (p_idx == DBGK_INVALID_IDX || t_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    if (g_Processes[p_idx].DebugPortIdx == DBGK_INVALID_IDX) {
        return STATUS_PORT_NOT_SET;
    }
    if ((g_Processes[p_idx].Flags & PS_PROCESS_FLAGS_CREATE_REPORTED) == 0u) {
        g_Processes[p_idx].Flags |= PS_PROCESS_FLAGS_CREATE_REPORTED;
        DbgkPackApiMsg(
            DbgKmCreateProcessApi,
            g_Processes[p_idx].FileHandle,
            g_Processes[p_idx].ImageBase,
            g_Processes[p_idx].DebugInfoOffset,
            g_Processes[p_idx].DebugInfoSize,
            StartAddress,
            msg,
            DBGKM_FLAT_WORDS
        );
    } else {
        DbgkPackApiMsg(
            DbgKmCreateThreadApi,
            0u,
            StartAddress,
            0u,
            0u,
            0u,
            msg,
            DBGKM_FLAT_WORDS
        );
    }
    return DbgkpQueueMessage(ProcessHandle, ThreadHandle, msg, 0u, 0u);
}

WASM_EXPORT NTSTATUS DbgkExitThread(
    HANDLE ProcessHandle,
    HANDLE ThreadHandle,
    NTSTATUS ExitStatus
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG t_idx = dbgk_thread_idx_from_handle(ThreadHandle);
    ULONG msg[DBGKM_FLAT_WORDS];

    if (p_idx == DBGK_INVALID_IDX || t_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    if ((g_Threads[t_idx].CrossThreadFlags &
         (PS_CROSS_THREAD_FLAGS_HIDEFROMDBG | PS_CROSS_THREAD_FLAGS_DEADTHREAD)) != 0u) {
        return STATUS_SUCCESS;
    }
    if (g_Processes[p_idx].DebugPortIdx == DBGK_INVALID_IDX) {
        return STATUS_PORT_NOT_SET;
    }
    DbgkPackApiMsg(DbgKmExitThreadApi, (ULONG)ExitStatus, 0u, 0u, 0u, 0u, msg, DBGKM_FLAT_WORDS);
    return DbgkpQueueMessage(ProcessHandle, ThreadHandle, msg, 0u, 0u);
}

WASM_EXPORT NTSTATUS DbgkExitProcess(
    HANDLE ProcessHandle,
    HANDLE ThreadHandle,
    NTSTATUS ExitStatus
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG t_idx = dbgk_thread_idx_from_handle(ThreadHandle);
    ULONG msg[DBGKM_FLAT_WORDS];

    if (p_idx == DBGK_INVALID_IDX || t_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    if ((g_Threads[t_idx].CrossThreadFlags &
         (PS_CROSS_THREAD_FLAGS_HIDEFROMDBG | PS_CROSS_THREAD_FLAGS_DEADTHREAD)) != 0u) {
        return STATUS_SUCCESS;
    }
    if (g_Processes[p_idx].DebugPortIdx == DBGK_INVALID_IDX) {
        return STATUS_PORT_NOT_SET;
    }
    g_Processes[p_idx].ExitStatus = ExitStatus;
    DbgkPackApiMsg(DbgKmExitProcessApi, (ULONG)ExitStatus, 0u, 0u, 0u, 0u, msg, DBGKM_FLAT_WORDS);
    return DbgkpQueueMessage(ProcessHandle, ThreadHandle, msg, 0u, 0u);
}

WASM_EXPORT NTSTATUS DbgkMapViewOfSection(
    HANDLE ProcessHandle,
    HANDLE ThreadHandle,
    ULONG FileHandle,
    ULONG BaseOfDll,
    ULONG DebugInfoOffset,
    ULONG DebugInfoSize
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG t_idx = dbgk_thread_idx_from_handle(ThreadHandle);
    ULONG msg[DBGKM_FLAT_WORDS];

    if (p_idx == DBGK_INVALID_IDX || t_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    if ((g_Threads[t_idx].CrossThreadFlags & PS_CROSS_THREAD_FLAGS_HIDEFROMDBG) != 0u) {
        return STATUS_SUCCESS;
    }
    if (g_Processes[p_idx].DebugPortIdx == DBGK_INVALID_IDX) {
        return STATUS_PORT_NOT_SET;
    }
    DbgkPackApiMsg(
        DbgKmLoadDllApi,
        FileHandle,
        BaseOfDll,
        DebugInfoOffset,
        DebugInfoSize,
        0u,
        msg,
        DBGKM_FLAT_WORDS
    );
    return DbgkpQueueMessage(ProcessHandle, ThreadHandle, msg, 0u, 0u);
}

WASM_EXPORT NTSTATUS DbgkUnMapViewOfSection(
    HANDLE ProcessHandle,
    HANDLE ThreadHandle,
    ULONG BaseAddress
) {
    ULONG p_idx = dbgk_proc_idx_from_handle(ProcessHandle);
    ULONG t_idx = dbgk_thread_idx_from_handle(ThreadHandle);
    ULONG msg[DBGKM_FLAT_WORDS];

    if (p_idx == DBGK_INVALID_IDX || t_idx == DBGK_INVALID_IDX) {
        return STATUS_INVALID_HANDLE;
    }
    if ((g_Threads[t_idx].CrossThreadFlags & PS_CROSS_THREAD_FLAGS_HIDEFROMDBG) != 0u) {
        return STATUS_SUCCESS;
    }
    if (g_Processes[p_idx].DebugPortIdx == DBGK_INVALID_IDX) {
        return STATUS_PORT_NOT_SET;
    }
    DbgkPackApiMsg(DbgKmUnloadDllApi, BaseAddress, 0u, 0u, 0u, 0u, msg, DBGKM_FLAT_WORDS);
    return DbgkpQueueMessage(ProcessHandle, ThreadHandle, msg, 0u, 0u);
}

/* ---- Inspection helpers ---- */

WASM_EXPORT ULONG DbgkGetDebugObjectFlags(HANDLE DebugObjectHandle) {
    ULONG idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return g_Objects[idx].Flags;
}

WASM_EXPORT ULONG DbgkGetDebugObjectEventCount(HANDLE DebugObjectHandle) {
    ULONG idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return g_Objects[idx].EventCount;
}

WASM_EXPORT BYTE DbgkGetDebugObjectEventsPresent(HANDLE DebugObjectHandle) {
    ULONG idx = dbgk_obj_idx_from_handle(DebugObjectHandle);
    if (idx == DBGK_INVALID_IDX) {
        return 0u;
    }
    return g_Objects[idx].EventsPresent ? 1u : 0u;
}

WASM_EXPORT ULONG DbgkGetLastEventId(void) {
    return g_LastEventId;
}

WASM_EXPORT NTSTATUS DbgkGetLastReturnedStatus(void) {
    return g_LastReturnedStatus;
}

WASM_EXPORT ULONG DbgkGetEventFlags(ULONG EventId) {
    if (EventId == 0u || EventId > DBGK_MAX_EVENTS) {
        return 0u;
    }
    if (!g_Events[EventId - 1u].Used) {
        return 0u;
    }
    return g_Events[EventId - 1u].Flags;
}
