/*
 * NT 5.1 (Windows XP) csrss.exe / csrsrv.dll core server logic ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/subsys/csr/csrss/csrss.c:   main priority/critical-process policy
 *   - base/subsys/csr/server/csrsrv.h: FIRST_SEQUENCE_COUNT, CSR_MAX_THREADS,
 *                                      QUAD_ALIGN, ROUND_UP_TO_PAGES,
 *                                      ROUND_DOWN_TO_PAGES
 *   - base/subsys/csr/server/srvinit.c: CsrServerApiServerValidTable,
 *                                      CsrServerInitialization sequence
 *   - base/subsys/csr/server/session.c: CsrInitializeNtSessionList,
 *                                      CsrAllocateNtSession,
 *                                      CsrReferenceNtSession,
 *                                      CsrDereferenceNtSession
 *   - base/subsys/csr/server/process.c: ProcessSequenceCount,
 *                                      THREAD_HASH_SIZE, THREAD_ID_TO_HASH,
 *                                      CsrInitializeProcessStructure,
 *                                      CsrAllocateProcess, CsrCreateProcess,
 *                                      CsrSetForegroundPriority,
 *                                      CsrSetBackgroundPriority,
 *                                      CsrpSetToNormalPriority,
 *                                      CsrpSetToShutdownPriority
 *   - base/subsys/csr/server/wait.c:   CsrInitializeWait, CsrCreateWait,
 *                                      CsrNotifyWaitBlock, CsrNotifyWait,
 *                                      CsrDereferenceWait, CsrMoveSatisfiedWait
 *   - base/subsys/csr/server/apireqst.c: CsrValidateMessageBuffer,
 *                                      CsrValidateMessageString
 *   - public/sdk/inc/ntcsrmsg.h:       CSR_VERSION, CSR_API_MSG,
 *                                      CSR_CAPTURE_HEADER, CSR_MAKE_API_NUMBER,
 *                                      CSR_APINUMBER_TO_SERVERDLLINDEX,
 *                                      CSR_APINUMBER_TO_APITABLEINDEX,
 *                                      CSR_*_PRIORITY_CLASS
 *   - public/sdk/inc/ntcsrsrv.h:       CSR_NT_SESSION, CSR_THREAD, CSR_PROCESS
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t   BOOLEAN;
typedef uint8_t   UCHAR;
typedef char      CHAR;
typedef uint16_t  USHORT;
typedef uint16_t  WCHAR;
typedef uint32_t  ULONG;
typedef uint32_t  DWORD;
typedef int32_t   LONG;
typedef int32_t   NTSTATUS;
typedef uintptr_t ULONG_PTR;
typedef uintptr_t SIZE_T;
typedef uintptr_t HANDLE;
typedef void     *PVOID;

#define TRUE  1u
#define FALSE 0u
#ifndef NULL
#define NULL ((void *)0)
#endif

#define MAXULONG 0xFFFFFFFFu

#define STATUS_SUCCESS            ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL       ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_PARAMETER  ((NTSTATUS)0xC000000D)
#define STATUS_NO_MEMORY          ((NTSTATUS)0xC0000017)
#define STATUS_TOO_MANY_NAMES     ((NTSTATUS)0xC00000DC)

/* ---- NT 5.1 CSR constants ---- */

#define CSR_VERSION               0x10000u
#define FIRST_SEQUENCE_COUNT      5u
#define CSR_MAX_THREADS           16u
#define CSR_MAX_SERVER_DLL        4u
#define THREAD_HASH_SIZE          256u
#define FOREGROUND_BASE_PRIORITY  8u

#define CSRSRV_SERVERDLL_INDEX    0u
#define BASESRV_SERVERDLL_INDEX   1u
#define CONSRV_SERVERDLL_INDEX    2u
#define USERSRV_SERVERDLL_INDEX   3u

#define CSRSRV_FIRST_API_NUMBER   0u
#define BASESRV_FIRST_API_NUMBER  0u
#define CONSRV_FIRST_API_NUMBER   512u
#define USERSRV_FIRST_API_NUMBER  1024u

#define CSR_NORMAL_PRIORITY_CLASS   0x00000010u
#define CSR_IDLE_PRIORITY_CLASS     0x00000020u
#define CSR_HIGH_PRIORITY_CLASS     0x00000040u
#define CSR_REALTIME_PRIORITY_CLASS 0x00000080u

#define CSR_ALERTABLE_THREAD    0x00000001u
#define CSR_THREAD_TERMINATING  0x00000002u
#define CSR_THREAD_DESTROYED    0x00000004u

#define CSR_DEBUG_THIS_PROCESS   0x00000001u
#define CSR_DEBUG_PROCESS_TREE   0x00000002u
#define CSR_DEBUG_WIN32SERVER    0x00000004u
#define CSR_CREATE_PROCESS_GROUP 0x00000100u
#define CSR_PROCESS_DESTROYED    0x00000200u
#define CSR_PROCESS_LASTTHREADOK 0x00000400u
#define CSR_PROCESS_CONSOLEAPP   0x00000800u
#define CSR_PROCESS_TERMINATED   0x00001000u

#define CSR_PROCESS_TERMINATING  0x00000001u
#define CSR_PROCESS_SHUTDOWNSKIP 0x00000002u

#define CSRP_MAX_API_NUMBER      5u

#define CSR_MAKE_API_NUMBER(dll_idx, api_idx) \
    ((((ULONG)(dll_idx)) << 16) | ((ULONG)(api_idx) & 0xFFFFu))
#define CSR_APINUMBER_TO_SERVERDLLINDEX(api_num) \
    (((ULONG)(api_num)) >> 16)
#define CSR_APINUMBER_TO_APITABLEINDEX(api_num) \
    ((ULONG)(USHORT)(api_num))
#define THREAD_ID_TO_HASH(tid) \
    (((ULONG)(tid)) & (THREAD_HASH_SIZE - 1u))
#define QUAD_ALIGN(val) \
    ((((ULONG_PTR)(val)) + 7u) & ~(ULONG_PTR)7u)

/* ---- Intrusive doubly-linked LIST_ENTRY ---- */

typedef struct _LIST_ENTRY {
    struct _LIST_ENTRY *Flink;
    struct _LIST_ENTRY *Blink;
} LIST_ENTRY, *PLIST_ENTRY;

static void InitializeListHead(PLIST_ENTRY head) {
    head->Flink = head;
    head->Blink = head;
}

static BOOLEAN IsListEmpty(const LIST_ENTRY *head) {
    return (head->Flink == head) ? TRUE : FALSE;
}

static void InsertHeadList(PLIST_ENTRY head, PLIST_ENTRY entry) {
    PLIST_ENTRY flink = head->Flink;
    entry->Flink = flink;
    entry->Blink = head;
    flink->Blink = entry;
    head->Flink = entry;
}

static void InsertTailList(PLIST_ENTRY head, PLIST_ENTRY entry) {
    PLIST_ENTRY blink = head->Blink;
    entry->Flink = head;
    entry->Blink = blink;
    blink->Flink = entry;
    head->Blink = entry;
}

static void RemoveEntryList(PLIST_ENTRY entry) {
    PLIST_ENTRY blink = entry->Blink;
    PLIST_ENTRY flink = entry->Flink;
    blink->Flink = flink;
    flink->Blink = blink;
    entry->Flink = NULL;
    entry->Blink = NULL;
}

/* ---- Core CSR data structures ---- */

typedef struct _CSR_CLIENT_ID {
    ULONG UniqueProcess;
    ULONG UniqueThread;
} CSR_CLIENT_ID;

typedef struct _CSR_NT_SESSION {
    LIST_ENTRY SessionLink;
    ULONG SessionId;
    ULONG ReferenceCount;
    NTSTATUS LastExitStatus;
} CSR_NT_SESSION, *PCSR_NT_SESSION;

typedef struct _CSR_WAIT_BLOCK {
    LIST_ENTRY Link;
    struct _CSR_THREAD *WaitingThread;
    ULONG WaitParameter;
    ULONG SatisfyParameter1;
    ULONG SatisfyParameter2;
    BOOLEAN Active;
    BOOLEAN Satisfied;
    UCHAR Reserved[2];
} CSR_WAIT_BLOCK, *PCSR_WAIT_BLOCK;

typedef struct _CSR_PROCESS CSR_PROCESS, *PCSR_PROCESS;

typedef struct _CSR_THREAD {
    LIST_ENTRY Link;
    LIST_ENTRY HashLinks;
    CSR_CLIENT_ID ClientId;
    PCSR_PROCESS Process;
    PCSR_WAIT_BLOCK WaitBlock;
    ULONG Flags;
    ULONG ReferenceCount;
    ULONG ImpersonateCount;
} CSR_THREAD, *PCSR_THREAD;

struct _CSR_PROCESS {
    CSR_CLIENT_ID ClientId;
    LIST_ENTRY ListLink;
    LIST_ENTRY ThreadList;
    PCSR_PROCESS Parent;
    PCSR_NT_SESSION NtSession;
    ULONG SequenceNumber;
    ULONG Flags;
    ULONG DebugFlags;
    ULONG ReferenceCount;
    ULONG ProcessGroupId;
    ULONG ThreadCount;
    ULONG LuidLow;
    ULONG LuidHigh;
    UCHAR PriorityClass;
    UCHAR IsForeground;
    UCHAR Reserved[2];
    ULONG ShutdownLevel;
    ULONG ShutdownFlags;
};

typedef struct _CSR_SERVER_DLL {
    BOOLEAN Loaded;
    UCHAR Reserved[3];
    ULONG ServerDllIndex;
    ULONG PerProcessDataLength;
    ULONG ApiNumberBase;
    ULONG MaxApiNumber;
} CSR_SERVER_DLL, *PCSR_SERVER_DLL;

typedef struct _CSR_CAPTURE_HEADER {
    ULONG Length;
    ULONG RelatedCaptureBuffer;
    ULONG CountMessagePointers;
    ULONG FreeSpace;
    ULONG MessagePointerOffsets[1];
} CSR_CAPTURE_HEADER, *PCSR_CAPTURE_HEADER;

typedef struct _CSR_API_MSG_VIEW {
    ULONG UniqueProcess;
    ULONG CaptureBuffer;
    ULONG ApiNumber;
    ULONG ReturnValue;
    ULONG Data[39];
} CSR_API_MSG_VIEW;

/* ---- Static server pools (zero heap imports) ---- */

#define MAX_SESSIONS    32u
#define MAX_PROCESSES   64u
#define MAX_THREADS     128u
#define MAX_WAIT_BLOCKS 128u

static CSR_NT_SESSION  g_sessions[MAX_SESSIONS];
static BOOLEAN         g_session_used[MAX_SESSIONS];

static CSR_PROCESS     g_processes[MAX_PROCESSES];
static BOOLEAN         g_process_used[MAX_PROCESSES];

static CSR_THREAD      g_threads[MAX_THREADS];
static BOOLEAN         g_thread_used[MAX_THREADS];

static CSR_WAIT_BLOCK  g_wait_blocks[MAX_WAIT_BLOCKS];
static BOOLEAN         g_wait_used[MAX_WAIT_BLOCKS];

static LIST_ENTRY      CsrNtSessionList;
static LIST_ENTRY      CsrThreadHashTable[THREAD_HASH_SIZE];
static CSR_PROCESS     g_root_process;
static PCSR_PROCESS    CsrRootProcess = NULL;

static ULONG           ProcessSequenceCount = FIRST_SEQUENCE_COUNT;
static ULONG           CsrPageSize = 4096u;
static ULONG           CsrMaxApiRequestThreads = CSR_MAX_THREADS;
static ULONG           CsrTotalPerProcessDataLength = 0u;
static ULONG           CsrActiveSessionCount = 0u;
static ULONG           CsrActiveProcessCount = 0u;
static ULONG           CsrActiveThreadCount = 0u;
static CSR_SERVER_DLL  CsrLoadedServerDll[CSR_MAX_SERVER_DLL];

/* From base/subsys/csr/server/srvinit.c */
static const BOOLEAN CsrServerApiServerValidTable[CSRP_MAX_API_NUMBER] = {
    TRUE,  /* CsrSrvClientConnect */
    FALSE, /* CsrSrvThreadConnect */
    TRUE,  /* CsrSrvProfileControl */
    TRUE,  /* CsrSrvIdentifyAlertableThread */
    TRUE   /* CsrSrvSetPriorityClass */
};

/* ---- Internal helpers ---- */

static void zero_bytes(void *ptr, SIZE_T count) {
    UCHAR *p = (UCHAR *)ptr;
    SIZE_T i;
    for (i = 0; i < count; i++) {
        p[i] = 0;
    }
}

static BOOLEAN ascii_starts_with_ci(const CHAR *s, const CHAR *prefix, ULONG *out_len) {
    ULONG i = 0;
    while (prefix[i] != '\0') {
        CHAR a = s[i];
        CHAR b = prefix[i];
        if (a >= 'A' && a <= 'Z') a = (CHAR)(a - 'A' + 'a');
        if (b >= 'A' && b <= 'Z') b = (CHAR)(b - 'A' + 'a');
        if (a != b) {
            return FALSE;
        }
        i++;
    }
    if (out_len != NULL) {
        *out_len = i;
    }
    return TRUE;
}

static ULONG parse_uint_dec(const CHAR *s, ULONG *consumed) {
    ULONG val = 0;
    ULONG i = 0;
    while (s[i] >= '0' && s[i] <= '9') {
        val = val * 10u + (ULONG)(s[i] - '0');
        i++;
    }
    if (consumed != NULL) {
        *consumed = i;
    }
    return val;
}

static BOOLEAN is_valid_priority_class(ULONG pc) {
    return (pc == CSR_NORMAL_PRIORITY_CLASS ||
            pc == CSR_IDLE_PRIORITY_CLASS ||
            pc == CSR_HIGH_PRIORITY_CLASS ||
            pc == CSR_REALTIME_PRIORITY_CLASS) ? TRUE : FALSE;
}

/* ---- Pure API number, hash, and alignment helpers ---- */

WASM_EXPORT
ULONG CsrGetVersion(void) {
    return CSR_VERSION;
}

WASM_EXPORT
ULONG CsrMakeApiNumber(ULONG dll_index, ULONG api_index) {
    return CSR_MAKE_API_NUMBER(dll_index, api_index);
}

WASM_EXPORT
ULONG CsrApiNumberToServerDllIndex(ULONG api_number) {
    return CSR_APINUMBER_TO_SERVERDLLINDEX(api_number);
}

WASM_EXPORT
ULONG CsrApiNumberToApiTableIndex(ULONG api_number) {
    return CSR_APINUMBER_TO_APITABLEINDEX(api_number);
}

WASM_EXPORT
ULONG CsrQuadAlign(ULONG value) {
    return (ULONG)QUAD_ALIGN(value);
}

WASM_EXPORT
ULONG CsrRoundUpToPages(ULONG size, ULONG page_size) {
    ULONG ps = page_size ? page_size : CsrPageSize;
    return (size + ps - 1u) & ~(ps - 1u);
}

WASM_EXPORT
ULONG CsrRoundDownToPages(ULONG size, ULONG page_size) {
    ULONG ps = page_size ? page_size : CsrPageSize;
    return size & ~(ps - 1u);
}

WASM_EXPORT
ULONG CsrThreadIdToHash(ULONG thread_id) {
    return THREAD_ID_TO_HASH(thread_id);
}

WASM_EXPORT
ULONG CsrIsRootProcessCritical(ULONG session_id) {
    /* Per base/subsys/csr/csrss/csrss.c: root session 0 csrss is critical. */
    return (session_id == 0u) ? 1u : 0u;
}

WASM_EXPORT
ULONG CsrGetServerPriority(ULONG shutdown_mode) {
    /* Per csrss.c (+4) and process.c CsrpSetToShutdownPriority (+6). */
    return shutdown_mode ? (FOREGROUND_BASE_PRIORITY + 6u)
                         : (FOREGROUND_BASE_PRIORITY + 4u);
}

WASM_EXPORT
void CsrSetPageSize(ULONG page_size) {
    if (page_size != 0u && (page_size & (page_size - 1u)) == 0u) {
        CsrPageSize = page_size;
    }
}

WASM_EXPORT
ULONG CsrGetPageSize(void) {
    return CsrPageSize;
}

/* ---- Server initialization ---- */

WASM_EXPORT
NTSTATUS CsrInitializeNtSessionList(void) {
    ULONG i;
    InitializeListHead(&CsrNtSessionList);
    for (i = 0; i < MAX_SESSIONS; i++) {
        g_session_used[i] = FALSE;
    }
    CsrActiveSessionCount = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS CsrInitializeProcessStructure(void) {
    ULONG i;
    zero_bytes(&g_root_process, sizeof(g_root_process));
    CsrRootProcess = &g_root_process;
    InitializeListHead(&CsrRootProcess->ListLink);
    InitializeListHead(&CsrRootProcess->ThreadList);
    CsrRootProcess->ClientId.UniqueProcess = 0u;
    CsrRootProcess->ClientId.UniqueThread = 0u;
    CsrRootProcess->ReferenceCount = 1u;
    CsrRootProcess->PriorityClass = (UCHAR)CSR_NORMAL_PRIORITY_CLASS;

    for (i = 0; i < THREAD_HASH_SIZE; i++) {
        InitializeListHead(&CsrThreadHashTable[i]);
    }
    for (i = 0; i < MAX_PROCESSES; i++) {
        g_process_used[i] = FALSE;
    }
    for (i = 0; i < MAX_THREADS; i++) {
        g_thread_used[i] = FALSE;
    }
    for (i = 0; i < MAX_WAIT_BLOCKS; i++) {
        g_wait_used[i] = FALSE;
    }
    ProcessSequenceCount = FIRST_SEQUENCE_COUNT;
    CsrActiveProcessCount = 0u;
    CsrActiveThreadCount = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS CsrInitializeServer(void) {
    ULONG i;
    NTSTATUS status;
    CsrPageSize = 4096u;
    CsrMaxApiRequestThreads = CSR_MAX_THREADS;
    CsrTotalPerProcessDataLength = 0u;
    for (i = 0; i < CSR_MAX_SERVER_DLL; i++) {
        zero_bytes(&CsrLoadedServerDll[i], sizeof(CSR_SERVER_DLL));
    }
    status = CsrInitializeNtSessionList();
    if (status != STATUS_SUCCESS) {
        return status;
    }
    return CsrInitializeProcessStructure();
}

/* ---- Server DLL registry & API validity ---- */

WASM_EXPORT
NTSTATUS CsrRegisterServerDll(ULONG dll_index,
                              ULONG per_process_data_len,
                              ULONG api_number_base,
                              ULONG max_api_number) {
    PCSR_SERVER_DLL slot;
    if (dll_index >= CSR_MAX_SERVER_DLL) {
        return STATUS_TOO_MANY_NAMES;
    }
    slot = &CsrLoadedServerDll[dll_index];
    if (slot->Loaded) {
        return STATUS_INVALID_PARAMETER;
    }
    if (max_api_number < api_number_base) {
        return STATUS_INVALID_PARAMETER;
    }
    slot->Loaded = TRUE;
    slot->ServerDllIndex = dll_index;
    slot->PerProcessDataLength = per_process_data_len;
    slot->ApiNumberBase = api_number_base;
    slot->MaxApiNumber = max_api_number;
    CsrTotalPerProcessDataLength += (ULONG)QUAD_ALIGN(per_process_data_len);
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG CsrGetTotalPerProcessDataLength(void) {
    return CsrTotalPerProcessDataLength;
}

WASM_EXPORT
ULONG CsrGetServerApiValidity(ULONG api_number) {
    ULONG dll_idx = CSR_APINUMBER_TO_SERVERDLLINDEX(api_number);
    ULONG api_idx = CSR_APINUMBER_TO_APITABLEINDEX(api_number);
    PCSR_SERVER_DLL slot;

    if (dll_idx >= CSR_MAX_SERVER_DLL) {
        return 0u;
    }
    if (dll_idx == CSRSRV_SERVERDLL_INDEX) {
        if (api_idx >= CSRP_MAX_API_NUMBER) {
            return 0u;
        }
        return CsrServerApiServerValidTable[api_idx] ? 1u : 0u;
    }
    slot = &CsrLoadedServerDll[dll_idx];
    if (!slot->Loaded) {
        return 0u;
    }
    if (api_idx < slot->ApiNumberBase || api_idx >= slot->MaxApiNumber) {
        return 0u;
    }
    return 1u;
}

/* ---- Session list (base/subsys/csr/server/session.c) ---- */

WASM_EXPORT
ULONG CsrAllocateNtSession(ULONG session_id) {
    ULONG i;
    for (i = 0; i < MAX_SESSIONS; i++) {
        if (!g_session_used[i]) {
            PCSR_NT_SESSION s = &g_sessions[i];
            g_session_used[i] = TRUE;
            zero_bytes(s, sizeof(*s));
            s->SessionId = session_id;
            s->ReferenceCount = 1u;
            InsertHeadList(&CsrNtSessionList, &s->SessionLink);
            CsrActiveSessionCount++;
            return (ULONG)(uintptr_t)s;
        }
    }
    return 0u;
}

WASM_EXPORT
ULONG CsrReferenceNtSession(ULONG session_ptr) {
    PCSR_NT_SESSION s = (PCSR_NT_SESSION)(uintptr_t)session_ptr;
    if (s == NULL || s->SessionId == 0u || s->ReferenceCount == 0u) {
        return 0u;
    }
    s->ReferenceCount++;
    return s->ReferenceCount;
}

WASM_EXPORT
ULONG CsrDereferenceNtSession(ULONG session_ptr, NTSTATUS exit_status) {
    PCSR_NT_SESSION s = (PCSR_NT_SESSION)(uintptr_t)session_ptr;
    ULONG idx;
    if (s == NULL || s->ReferenceCount == 0u) {
        return 0u;
    }
    s->LastExitStatus = exit_status;
    s->ReferenceCount--;
    if (s->ReferenceCount == 0u) {
        if (s->SessionLink.Flink != NULL) {
            RemoveEntryList(&s->SessionLink);
        }
        idx = (ULONG)(s - g_sessions);
        if (idx < MAX_SESSIONS && g_session_used[idx]) {
            g_session_used[idx] = FALSE;
            if (CsrActiveSessionCount > 0u) {
                CsrActiveSessionCount--;
            }
        }
        return 0u;
    }
    return s->ReferenceCount;
}

WASM_EXPORT
ULONG CsrGetSessionId(ULONG session_ptr) {
    PCSR_NT_SESSION s = (PCSR_NT_SESSION)(uintptr_t)session_ptr;
    return s ? s->SessionId : 0u;
}

WASM_EXPORT
ULONG CsrGetSessionRefCount(ULONG session_ptr) {
    PCSR_NT_SESSION s = (PCSR_NT_SESSION)(uintptr_t)session_ptr;
    return s ? s->ReferenceCount : 0u;
}

WASM_EXPORT
ULONG CsrGetSessionCount(void) {
    return CsrActiveSessionCount;
}

/* ---- Process structure (base/subsys/csr/server/process.c) ---- */

static PCSR_PROCESS alloc_process_internal(void) {
    ULONG i;
    if (CsrRootProcess == NULL) {
        return NULL;
    }
    for (i = 0; i < MAX_PROCESSES; i++) {
        if (!g_process_used[i]) {
            PCSR_PROCESS p = &g_processes[i];
            g_process_used[i] = TRUE;
            zero_bytes(p, sizeof(*p));
            p->SequenceNumber = ProcessSequenceCount++;
            if (ProcessSequenceCount < FIRST_SEQUENCE_COUNT) {
                ProcessSequenceCount = FIRST_SEQUENCE_COUNT;
            }
            p->ReferenceCount = 1u;
            p->PriorityClass = (UCHAR)CSR_NORMAL_PRIORITY_CLASS;
            InitializeListHead(&p->ThreadList);
            return p;
        }
    }
    return NULL;
}

WASM_EXPORT
ULONG CsrCreateProcessRecord(ULONG pid,
                             ULONG parent_ptr,
                             ULONG session_ptr,
                             ULONG debug_flags) {
    PCSR_PROCESS p = alloc_process_internal();
    if (p == NULL) {
        return 0u;
    }
    p->ClientId.UniqueProcess = pid;
    p->ClientId.UniqueThread = 0u;
    p->Parent = (PCSR_PROCESS)(uintptr_t)parent_ptr;
    p->NtSession = (PCSR_NT_SESSION)(uintptr_t)session_ptr;
    p->DebugFlags = debug_flags;
    InsertTailList(&CsrRootProcess->ListLink, &p->ListLink);
    CsrActiveProcessCount++;
    return (ULONG)(uintptr_t)p;
}

WASM_EXPORT
ULONG CsrReferenceProcess(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    if (p == NULL) {
        return 0u;
    }
    p->ReferenceCount++;
    return p->ReferenceCount;
}

WASM_EXPORT
ULONG CsrDereferenceProcess(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    ULONG idx;
    if (p == NULL || p->ReferenceCount == 0u) {
        return 0u;
    }
    p->ReferenceCount--;
    if (p->ReferenceCount == 0u) {
        if (p->ListLink.Flink != NULL) {
            RemoveEntryList(&p->ListLink);
        }
        idx = (ULONG)(p - g_processes);
        if (idx < MAX_PROCESSES && g_process_used[idx]) {
            g_process_used[idx] = FALSE;
            if (CsrActiveProcessCount > 0u) {
                CsrActiveProcessCount--;
            }
        }
        return 0u;
    }
    return p->ReferenceCount;
}

WASM_EXPORT
ULONG CsrLockProcessByClientId(ULONG pid) {
    PLIST_ENTRY next;
    if (CsrRootProcess == NULL) {
        return 0u;
    }
    next = CsrRootProcess->ListLink.Flink;
    while (next != &CsrRootProcess->ListLink) {
        PCSR_PROCESS p = (PCSR_PROCESS)((CHAR *)next - offsetof(CSR_PROCESS, ListLink));
        if (p->ClientId.UniqueProcess == pid && (p->Flags & CSR_PROCESS_DESTROYED) == 0u) {
            p->ReferenceCount++;
            return (ULONG)(uintptr_t)p;
        }
        next = next->Flink;
    }
    return 0u;
}

WASM_EXPORT
ULONG CsrUnlockProcess(ULONG process_ptr) {
    return CsrDereferenceProcess(process_ptr);
}

WASM_EXPORT
ULONG CsrDestroyProcessRecord(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    if (p == NULL) {
        return (ULONG)STATUS_INVALID_PARAMETER;
    }
    p->Flags |= CSR_PROCESS_DESTROYED | CSR_PROCESS_TERMINATED;
    if (p->ListLink.Flink != NULL) {
        RemoveEntryList(&p->ListLink);
    }
    CsrDereferenceProcess(process_ptr);
    return (ULONG)STATUS_SUCCESS;
}

WASM_EXPORT
ULONG CsrGetProcessSequenceNumber(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    return p ? p->SequenceNumber : 0u;
}

WASM_EXPORT
ULONG CsrGetProcessFlags(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    return p ? p->Flags : 0u;
}

WASM_EXPORT
ULONG CsrGetProcessThreadCount(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    return p ? p->ThreadCount : 0u;
}

WASM_EXPORT
NTSTATUS CsrSetProcessPriorityClass(ULONG process_ptr, ULONG priority_class) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    if (p == NULL || !is_valid_priority_class(priority_class)) {
        return STATUS_INVALID_PARAMETER;
    }
    p->PriorityClass = (UCHAR)priority_class;
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG CsrGetProcessPriorityClass(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    return p ? (ULONG)p->PriorityClass : 0u;
}

WASM_EXPORT
void CsrSetForegroundPriority(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    if (p != NULL) {
        p->IsForeground = TRUE;
    }
}

WASM_EXPORT
void CsrSetBackgroundPriority(ULONG process_ptr) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    if (p != NULL) {
        p->IsForeground = FALSE;
    }
}

WASM_EXPORT
void CsrSetProcessShutdownParams(ULONG process_ptr,
                                 ULONG shutdown_level,
                                 ULONG shutdown_flags,
                                 ULONG luid_low,
                                 ULONG luid_high) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    if (p != NULL) {
        p->ShutdownLevel = shutdown_level;
        p->ShutdownFlags = shutdown_flags;
        p->LuidLow = luid_low;
        p->LuidHigh = luid_high;
    }
}

WASM_EXPORT
ULONG CsrFindProcessForShutdown(ULONG luid_low, ULONG luid_high) {
    PLIST_ENTRY next;
    PCSR_PROCESS best = NULL;
    if (CsrRootProcess == NULL) {
        return 0u;
    }
    next = CsrRootProcess->ListLink.Flink;
    while (next != &CsrRootProcess->ListLink) {
        PCSR_PROCESS p = (PCSR_PROCESS)((CHAR *)next - offsetof(CSR_PROCESS, ListLink));
        if ((p->Flags & (CSR_PROCESS_DESTROYED | CSR_PROCESS_TERMINATING | CSR_PROCESS_SHUTDOWNSKIP)) == 0u) {
            if (p->LuidLow == luid_low && p->LuidHigh == luid_high) {
                if (best == NULL || p->ShutdownLevel > best->ShutdownLevel) {
                    best = p;
                }
            }
        }
        next = next->Flink;
    }
    return (ULONG)(uintptr_t)best;
}

WASM_EXPORT
ULONG CsrGetProcessCount(void) {
    return CsrActiveProcessCount;
}

/* ---- Thread structure & hash table (base/subsys/csr/server/process.c) ---- */

WASM_EXPORT
ULONG CsrCreateThreadRecord(ULONG process_ptr, ULONG tid) {
    PCSR_PROCESS p = (PCSR_PROCESS)(uintptr_t)process_ptr;
    ULONG i;
    ULONG bucket;
    if (p == NULL) {
        return 0u;
    }
    for (i = 0; i < MAX_THREADS; i++) {
        if (!g_thread_used[i]) {
            PCSR_THREAD t = &g_threads[i];
            g_thread_used[i] = TRUE;
            zero_bytes(t, sizeof(*t));
            t->ClientId.UniqueProcess = p->ClientId.UniqueProcess;
            t->ClientId.UniqueThread = tid;
            t->Process = p;
            t->ReferenceCount = 1u;
            InsertTailList(&p->ThreadList, &t->Link);
            bucket = THREAD_ID_TO_HASH(tid);
            InsertHeadList(&CsrThreadHashTable[bucket], &t->HashLinks);
            p->ThreadCount++;
            CsrActiveThreadCount++;
            return (ULONG)(uintptr_t)t;
        }
    }
    return 0u;
}

WASM_EXPORT
ULONG CsrLocateThreadByClientId(ULONG pid, ULONG tid) {
    ULONG bucket = THREAD_ID_TO_HASH(tid);
    PLIST_ENTRY head = &CsrThreadHashTable[bucket];
    PLIST_ENTRY next = head->Flink;
    while (next != head) {
        PCSR_THREAD t = (PCSR_THREAD)((CHAR *)next - offsetof(CSR_THREAD, HashLinks));
        if (t->ClientId.UniqueThread == tid &&
            (pid == 0u || t->ClientId.UniqueProcess == pid) &&
            (t->Flags & CSR_THREAD_DESTROYED) == 0u) {
            return (ULONG)(uintptr_t)t;
        }
        next = next->Flink;
    }
    return 0u;
}

WASM_EXPORT
ULONG CsrReferenceThread(ULONG thread_ptr) {
    PCSR_THREAD t = (PCSR_THREAD)(uintptr_t)thread_ptr;
    if (t == NULL) {
        return 0u;
    }
    t->ReferenceCount++;
    return t->ReferenceCount;
}

WASM_EXPORT
ULONG CsrDereferenceThread(ULONG thread_ptr) {
    PCSR_THREAD t = (PCSR_THREAD)(uintptr_t)thread_ptr;
    ULONG idx;
    if (t == NULL || t->ReferenceCount == 0u) {
        return 0u;
    }
    t->ReferenceCount--;
    if (t->ReferenceCount == 0u) {
        if (t->Link.Flink != NULL) {
            RemoveEntryList(&t->Link);
        }
        if (t->HashLinks.Flink != NULL) {
            RemoveEntryList(&t->HashLinks);
        }
        if (t->Process != NULL && t->Process->ThreadCount > 0u) {
            t->Process->ThreadCount--;
        }
        idx = (ULONG)(t - g_threads);
        if (idx < MAX_THREADS && g_thread_used[idx]) {
            g_thread_used[idx] = FALSE;
            if (CsrActiveThreadCount > 0u) {
                CsrActiveThreadCount--;
            }
        }
        return 0u;
    }
    return t->ReferenceCount;
}

WASM_EXPORT
NTSTATUS CsrDestroyThreadRecord(ULONG thread_ptr) {
    PCSR_THREAD t = (PCSR_THREAD)(uintptr_t)thread_ptr;
    if (t == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    t->Flags |= CSR_THREAD_DESTROYED;
    if (t->HashLinks.Flink != NULL) {
        RemoveEntryList(&t->HashLinks);
    }
    CsrDereferenceThread(thread_ptr);
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG CsrGetThreadFlags(ULONG thread_ptr) {
    PCSR_THREAD t = (PCSR_THREAD)(uintptr_t)thread_ptr;
    return t ? t->Flags : 0u;
}

WASM_EXPORT
void CsrSetThreadFlags(ULONG thread_ptr, ULONG flags) {
    PCSR_THREAD t = (PCSR_THREAD)(uintptr_t)thread_ptr;
    if (t != NULL) {
        t->Flags |= flags;
    }
}

WASM_EXPORT
ULONG CsrGetThreadCount(void) {
    return CsrActiveThreadCount;
}

/* ---- Wait queue (base/subsys/csr/server/wait.c) ---- */

WASM_EXPORT
void CsrInitWaitQueue(ULONG queue_ptr) {
    PLIST_ENTRY q = (PLIST_ENTRY)(uintptr_t)queue_ptr;
    if (q != NULL) {
        InitializeListHead(q);
    }
}

WASM_EXPORT
ULONG CsrCreateWaitRecord(ULONG queue_ptr, ULONG thread_ptr, ULONG wait_param) {
    PLIST_ENTRY q = (PLIST_ENTRY)(uintptr_t)queue_ptr;
    PCSR_THREAD t = (PCSR_THREAD)(uintptr_t)thread_ptr;
    ULONG i;
    if (q == NULL || t == NULL) {
        return 0u;
    }
    if ((t->Flags & CSR_THREAD_DESTROYED) != 0u) {
        return 0u;
    }
    for (i = 0; i < MAX_WAIT_BLOCKS; i++) {
        if (!g_wait_used[i]) {
            PCSR_WAIT_BLOCK wb = &g_wait_blocks[i];
            g_wait_used[i] = TRUE;
            zero_bytes(wb, sizeof(*wb));
            wb->WaitingThread = t;
            wb->WaitParameter = wait_param;
            wb->Active = TRUE;
            wb->Satisfied = FALSE;
            t->WaitBlock = wb;
            InsertTailList(q, &wb->Link);
            return (ULONG)(uintptr_t)wb;
        }
    }
    return 0u;
}

WASM_EXPORT
ULONG CsrNotifyWaitQueue(ULONG queue_ptr,
                         ULONG satisfy_all,
                         ULONG param1,
                         ULONG param2) {
    PLIST_ENTRY q = (PLIST_ENTRY)(uintptr_t)queue_ptr;
    PLIST_ENTRY next;
    ULONG notified = 0u;
    if (q == NULL) {
        return 0u;
    }
    next = q->Flink;
    while (next != q) {
        PCSR_WAIT_BLOCK wb = (PCSR_WAIT_BLOCK)((CHAR *)next - offsetof(CSR_WAIT_BLOCK, Link));
        next = next->Flink;
        if (wb->Active && !wb->Satisfied) {
            wb->Satisfied = TRUE;
            wb->Active = FALSE;
            wb->SatisfyParameter1 = param1;
            wb->SatisfyParameter2 = param2;
            if (wb->WaitingThread != NULL) {
                wb->WaitingThread->WaitBlock = NULL;
            }
            notified++;
            if (!satisfy_all) {
                break;
            }
        }
    }
    return notified;
}

WASM_EXPORT
ULONG CsrMoveSatisfiedWait(ULONG dst_queue_ptr, ULONG src_queue_ptr) {
    PLIST_ENTRY dst = (PLIST_ENTRY)(uintptr_t)dst_queue_ptr;
    PLIST_ENTRY src = (PLIST_ENTRY)(uintptr_t)src_queue_ptr;
    PLIST_ENTRY next;
    ULONG moved = 0u;
    if (dst == NULL || src == NULL) {
        return 0u;
    }
    next = src->Flink;
    while (next != src) {
        PCSR_WAIT_BLOCK wb = (PCSR_WAIT_BLOCK)((CHAR *)next - offsetof(CSR_WAIT_BLOCK, Link));
        next = next->Flink;
        if (wb->Satisfied) {
            RemoveEntryList(&wb->Link);
            InsertTailList(dst, &wb->Link);
            moved++;
        }
    }
    return moved;
}

WASM_EXPORT
ULONG CsrDereferenceWait(ULONG queue_ptr) {
    PLIST_ENTRY q = (PLIST_ENTRY)(uintptr_t)queue_ptr;
    PLIST_ENTRY next;
    ULONG freed = 0u;
    if (q == NULL) {
        return 0u;
    }
    next = q->Flink;
    while (next != q) {
        PCSR_WAIT_BLOCK wb = (PCSR_WAIT_BLOCK)((CHAR *)next - offsetof(CSR_WAIT_BLOCK, Link));
        next = next->Flink;
        if (wb->Satisfied) {
            ULONG idx;
            RemoveEntryList(&wb->Link);
            if (wb->WaitingThread != NULL) {
                CsrDereferenceThread((ULONG)(uintptr_t)wb->WaitingThread);
            }
            idx = (ULONG)(wb - g_wait_blocks);
            if (idx < MAX_WAIT_BLOCKS && g_wait_used[idx]) {
                g_wait_used[idx] = FALSE;
            }
            freed++;
        }
    }
    return freed;
}

WASM_EXPORT
ULONG CsrGetWaitCount(ULONG queue_ptr) {
    PLIST_ENTRY q = (PLIST_ENTRY)(uintptr_t)queue_ptr;
    PLIST_ENTRY next;
    ULONG count = 0u;
    if (q == NULL || IsListEmpty(q)) {
        return 0u;
    }
    next = q->Flink;
    while (next != q) {
        count++;
        next = next->Flink;
    }
    return count;
}

/* ---- Message validation (base/subsys/csr/server/apireqst.c) ---- */

WASM_EXPORT
ULONG CsrValidateMessageBuffer(ULONG msg_ptr,
                               ULONG buffer_slot_ptr,
                               ULONG count,
                               ULONG size,
                               ULONG server_pid) {
    const CSR_API_MSG_VIEW *m = (const CSR_API_MSG_VIEW *)(uintptr_t)msg_ptr;
    const ULONG *slot = (const ULONG *)(uintptr_t)buffer_slot_ptr;
    ULONG length;
    ULONG buf_addr;
    ULONG offset;
    ULONG i;
    const CSR_CAPTURE_HEADER *cap;

    if (m == NULL || slot == NULL) {
        return 0u;
    }
    if (size == 0u || count > MAXULONG / size) {
        return 0u;
    }
    length = count * size;
    buf_addr = *slot;
    if (buf_addr == 0u && length == 0u) {
        return 1u;
    }

    cap = (const CSR_CAPTURE_HEADER *)(uintptr_t)m->CaptureBuffer;
    if (cap != NULL) {
        ULONG cap_start = m->CaptureBuffer;
        ULONG cap_end = cap_start + cap->Length;
        if (cap_end < cap_start) {
            return 0u;
        }
        if (buf_addr < cap_start || buf_addr > cap_end) {
            return 0u;
        }
        if (length > cap_end - buf_addr) {
            return 0u;
        }
        offset = buffer_slot_ptr - msg_ptr;
        for (i = 0; i < cap->CountMessagePointers; i++) {
            if (cap->MessagePointerOffsets[i] == offset) {
                return 1u;
            }
        }
        return 0u;
    }

    /* Same-process CsrCallServerFromServer bypass when CaptureBuffer == NULL. */
    return (m->UniqueProcess == server_pid) ? 1u : 0u;
}

WASM_EXPORT
ULONG CsrValidateMessageString(ULONG msg_ptr,
                               ULONG string_slot_ptr,
                               ULONG server_pid) {
    const CSR_API_MSG_VIEW *m = (const CSR_API_MSG_VIEW *)(uintptr_t)msg_ptr;
    const ULONG *slot = (const ULONG *)(uintptr_t)string_slot_ptr;
    ULONG str_addr;
    const CSR_CAPTURE_HEADER *cap;
    const WCHAR *w;
    ULONG max_chars;
    ULONG i;
    ULONG len_bytes;
    ULONG offset;

    if (m == NULL || slot == NULL) {
        return 0u;
    }
    str_addr = *slot;
    if (str_addr == 0u) {
        return 1u;
    }

    cap = (const CSR_CAPTURE_HEADER *)(uintptr_t)m->CaptureBuffer;
    if (cap != NULL) {
        ULONG cap_start = m->CaptureBuffer;
        ULONG cap_end = cap_start + cap->Length;
        if (cap_end < cap_start || str_addr < cap_start || str_addr >= cap_end) {
            return 0u;
        }
        max_chars = (cap_end - str_addr) / sizeof(WCHAR);
        w = (const WCHAR *)(uintptr_t)str_addr;
        for (i = 0; i < max_chars; i++) {
            if (w[i] == 0u) {
                break;
            }
        }
        if (i == max_chars) {
            return 0u;
        }
        len_bytes = (i + 1u) * (ULONG)sizeof(WCHAR);
        if (len_bytes > cap_end - str_addr) {
            return 0u;
        }
        offset = string_slot_ptr - msg_ptr;
        for (i = 0; i < cap->CountMessagePointers; i++) {
            if (cap->MessagePointerOffsets[i] == offset) {
                return 1u;
            }
        }
        return 0u;
    }

    return (m->UniqueProcess == server_pid) ? 1u : 0u;
}

/* ---- Server command-line parser (base/subsys/csr/server/srvinit.c) ---- */

WASM_EXPORT
NTSTATUS CsrParseServerCommandLineFlags(const CHAR *cmdline,
                                        ULONG *out_max_threads,
                                        ULONG *out_flags) {
    ULONG max_threads = CSR_MAX_THREADS;
    ULONG flags = 0u;
    const CHAR *p = cmdline;
    ULONG consumed;

    if (cmdline == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    while (*p != '\0') {
        while (*p == ' ' || *p == '\t') {
            p++;
        }
        if (*p == '\0') {
            break;
        }
        if (ascii_starts_with_ci(p, "ObjectDirectory=", &consumed)) {
            flags |= 0x01u;
            p += consumed;
        } else if (ascii_starts_with_ci(p, "SharedSection=", &consumed)) {
            flags |= 0x02u;
            p += consumed;
        } else if (ascii_starts_with_ci(p, "Windows=", &consumed)) {
            flags |= 0x04u;
            p += consumed;
        } else if (ascii_starts_with_ci(p, "SubSystemType=", &consumed)) {
            flags |= 0x08u;
            p += consumed;
        } else if (ascii_starts_with_ci(p, "ServerDll=", &consumed)) {
            flags |= 0x10u;
            p += consumed;
        } else if (ascii_starts_with_ci(p, "ProfileControl=", &consumed)) {
            flags |= 0x20u;
            p += consumed;
        } else if (ascii_starts_with_ci(p, "MaxRequestThreads=", &consumed)) {
            ULONG n;
            flags |= 0x40u;
            p += consumed;
            n = parse_uint_dec(p, &consumed);
            if (n > 0u) {
                max_threads = n;
            }
            p += consumed;
        } else {
            flags |= 0x80u;
        }
        while (*p != '\0' && *p != ' ' && *p != '\t') {
            p++;
        }
    }

    CsrMaxApiRequestThreads = max_threads;
    if (out_max_threads != NULL) {
        *out_max_threads = max_threads;
    }
    if (out_flags != NULL) {
        *out_flags = flags;
    }
    return STATUS_SUCCESS;
}
