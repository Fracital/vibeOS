/*
 * Modern Windows api-ms-win-core-synch core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Synchronization SDK contract:
 *       synchapi.h (SRWLOCK, CONDITION_VARIABLE, INIT_ONCE, CRITICAL_SECTION,
 *                   WaitOnAddress, WakeByAddressSingle, WakeByAddressAll,
 *                   InitializeSRWLock, AcquireSRWLockExclusive,
 *                   TryAcquireSRWLockExclusive, ReleaseSRWLockExclusive,
 *                   AcquireSRWLockShared, TryAcquireSRWLockShared,
 *                   ReleaseSRWLockShared, InitializeConditionVariable,
 *                   WakeConditionVariable, WakeAllConditionVariable,
 *                   SleepConditionVariableCS, SleepConditionVariableSRW,
 *                   InitOnceInitialize, InitOnceBeginInitialize,
 *                   InitOnceComplete, InitOnceExecuteOnce,
 *                   InitializeCriticalSection,
 *                   InitializeCriticalSectionAndSpinCount,
 *                   InitializeCriticalSectionEx, EnterCriticalSection,
 *                   TryEnterCriticalSection, LeaveCriticalSection,
 *                   DeleteCriticalSection, SetCriticalSectionSpinCount)
 *       winerror.h (ERROR_SUCCESS, ERROR_OUTOFMEMORY, ERROR_INVALID_PARAMETER,
 *                   ERROR_NOT_OWNER, ERROR_TIMEOUT, ERROR_ALREADY_EXISTS,
 *                   ERROR_INVALID_OPERATION)
 *       winnt.h    (RTL_CRITICAL_SECTION layout, CONDITION_VARIABLE_INIT,
 *                   CONDITION_VARIABLE_LOCKMODE_SHARED, INIT_ONCE_* flags,
 *                   CRITICAL_SECTION_NO_DEBUG_INFO)
 *
 * Notes on standalone wasm32 behavior:
 *   - Zero imports, static pools only, plain ASCII only.
 *   - Single-threaded freestanding wasm32 cannot preempt a single C call frame
 *     to wake a blocked waiter from another OS thread. Blocking calls
 *     (WaitOnAddress, SleepConditionVariableCS, SleepConditionVariableSRW)
 *     perform all validation, compare/release/enqueue logic, and return FALSE
 *     with ERROR_TIMEOUT when no preemption occurs. Cooperative multi-thread
 *     interleaving is supported directly via SynchRegisterAddressWaiter /
 *     SynchBeginSleepConditionVariable* / Wake* / SynchSetCurrentThreadId.
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 base types (ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t     BYTE;
typedef uint8_t     BOOLEAN;
typedef uint16_t    WORD;
typedef int32_t     BOOL;
typedef int32_t     LONG;
typedef uint32_t    DWORD;
typedef uint32_t    ULONG;
typedef uint32_t    ULONG_PTR;
typedef uint32_t    SIZE_T;
typedef void       *PVOID;
typedef void       *LPVOID;
typedef const void *LPCVOID;
typedef void       *HANDLE;

#define TRUE  1
#define FALSE 0

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS           0u
#define ERROR_OUTOFMEMORY       14u
#define ERROR_INVALID_PARAMETER 87u
#define ERROR_NOT_OWNER         288u
#define ERROR_TIMEOUT           1460u
#define ERROR_INVALID_OPERATION 4317u

/* ---- Synchronization constants (synchapi.h / winnt.h) ---- */

#define INFINITE 0xFFFFFFFFu

#define CONDITION_VARIABLE_LOCKMODE_SHARED 0x00000001u

#define INIT_ONCE_CHECK_ONLY        0x00000001u
#define INIT_ONCE_ASYNC             0x00000002u
#define INIT_ONCE_INIT_FAILED       0x00000004u
#define INIT_ONCE_CTX_RESERVED_BITS 2u
#define INIT_ONCE_STATE_MASK        0x00000003u

#define INIT_ONCE_STATE_UNINIT      0u
#define INIT_ONCE_STATE_IN_PROGRESS 1u
#define INIT_ONCE_STATE_COMPLETE    2u
#define INIT_ONCE_STATE_ASYNC       3u

#define CRITICAL_SECTION_SPIN_MASK       0x00FFFFFFu
#define CRITICAL_SECTION_NO_DEBUG_INFO   0x01000000u
#define CRITICAL_SECTION_FLAG_DYNAMIC    0x02000000u
#define CRITICAL_SECTION_FLAG_STATIC     0x04000000u

/* SRWLOCK bit encoding stored in SRWLOCK.Ptr (32-bit ILP32) */
#define SRWLOCK_BIT_LOCKED      0x00000001u
#define SRWLOCK_BIT_WAITERS     0x00000002u
#define SRWLOCK_BIT_EXCLUSIVE   0x00000004u
#define SRWLOCK_SHARED_SHIFT    4u
#define SRWLOCK_SHARED_INC      (1u << SRWLOCK_SHARED_SHIFT)

/* ---- Win32 synchronization structures (ILP32 layout) ---- */

typedef struct _SRWLOCK {
    PVOID Ptr;
} SRWLOCK, *PSRWLOCK;

typedef struct _CONDITION_VARIABLE {
    PVOID Ptr;
} CONDITION_VARIABLE, *PCONDITION_VARIABLE;

typedef union _INIT_ONCE {
    PVOID Ptr;
} INIT_ONCE, *PINIT_ONCE, *LPINIT_ONCE;

typedef BOOL (*PINIT_ONCE_FN)(PINIT_ONCE InitOnce, PVOID Parameter, PVOID *Context);

typedef struct _RTL_CRITICAL_SECTION {
    PVOID     DebugInfo;
    LONG      LockCount;
    LONG      RecursionCount;
    HANDLE    OwningThread;
    HANDLE    LockSemaphore;
    ULONG_PTR SpinCount;
} CRITICAL_SECTION, *PCRITICAL_SECTION, *LPCRITICAL_SECTION;

/* ---- Static pool capacities ---- */

#define SYNCH_SRW_OWNER_CAP   64u
#define SYNCH_CV_WAITER_CAP   128u
#define SYNCH_ADDR_BUCKETS    64u
#define SYNCH_ADDR_WAITER_CAP 256u
#define SYNCH_SCRATCH_CAP     4096u

#define SYNCH_CV_LOCK_CS          1u
#define SYNCH_CV_LOCK_SRW_EXCL    2u
#define SYNCH_CV_LOCK_SRW_SHARED  3u

/* ---- Internal records ---- */

typedef struct _SYNCH_SRW_OWNER {
    BYTE  in_use;
    BYTE  pad[3];
    DWORD lock_addr;
    DWORD owner_tid;
} SYNCH_SRW_OWNER;

typedef struct _SYNCH_CV_WAITER {
    BYTE  in_use;
    BYTE  woken;
    BYTE  lock_kind;
    BYTE  pad;
    DWORD ticket;
    DWORD thread_id;
    DWORD cv_addr;
    DWORD lock_addr;
    DWORD next_slot; /* 1-based index into g_cv_waiters, 0 = none */
} SYNCH_CV_WAITER;

typedef struct _SYNCH_ADDR_WAITER {
    BYTE  in_use;
    BYTE  woken;
    BYTE  addr_size;
    BYTE  pad;
    DWORD ticket;
    DWORD thread_id;
    DWORD addr;
    DWORD next_slot; /* 1-based index into g_addr_waiters, 0 = none */
} SYNCH_ADDR_WAITER;

/* ---- Static global state ---- */

static DWORD g_current_tid = 1u;
static DWORD g_last_error = ERROR_SUCCESS;
static DWORD g_next_ticket = 1u;

static DWORD g_wake_single_count = 0u;
static DWORD g_wake_all_count = 0u;
static DWORD g_cv_wake_single_count = 0u;
static DWORD g_cv_wake_all_count = 0u;
static DWORD g_cs_contention_count = 0u;

static SYNCH_SRW_OWNER   g_srw_owners[SYNCH_SRW_OWNER_CAP];
static SYNCH_CV_WAITER   g_cv_waiters[SYNCH_CV_WAITER_CAP];
static DWORD             g_addr_buckets[SYNCH_ADDR_BUCKETS];
static SYNCH_ADDR_WAITER g_addr_waiters[SYNCH_ADDR_WAITER_CAP];

static BYTE  g_scratch[SYNCH_SCRATCH_CAP];
static DWORD g_scratch_pos = 0u;

/* ---- Internal freestanding helpers ---- */

INTERNAL void synch_zero_bytes(void *ptr, SIZE_T len) {
    volatile BYTE *p = (volatile BYTE *)ptr;
    SIZE_T i;
    for (i = 0u; i < len; ++i) {
        p[i] = 0u;
    }
}

INTERNAL BOOL synch_bytes_equal(const volatile BYTE *a, const BYTE *b, SIZE_T len) {
    SIZE_T i;
    for (i = 0u; i < len; ++i) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL DWORD synch_hash_addr(ULONG_PTR addr) {
    DWORD h = (DWORD)(addr >> 2);
    h *= 2654435761u;
    h ^= (h >> 16);
    return h & (SYNCH_ADDR_BUCKETS - 1u);
}

INTERNAL DWORD synch_alloc_ticket(void) {
    DWORD t = g_next_ticket++;
    if (g_next_ticket == 0u) {
        g_next_ticket = 1u;
    }
    return t;
}

INTERNAL void synch_set_srw_owner(ULONG_PTR lock_addr, DWORD tid) {
    DWORD i;
    for (i = 0u; i < SYNCH_SRW_OWNER_CAP; ++i) {
        if (g_srw_owners[i].in_use && g_srw_owners[i].lock_addr == lock_addr) {
            g_srw_owners[i].owner_tid = tid;
            return;
        }
    }
    for (i = 0u; i < SYNCH_SRW_OWNER_CAP; ++i) {
        if (!g_srw_owners[i].in_use) {
            g_srw_owners[i].in_use = 1u;
            g_srw_owners[i].lock_addr = lock_addr;
            g_srw_owners[i].owner_tid = tid;
            return;
        }
    }
}

INTERNAL DWORD synch_get_srw_owner(ULONG_PTR lock_addr) {
    DWORD i;
    for (i = 0u; i < SYNCH_SRW_OWNER_CAP; ++i) {
        if (g_srw_owners[i].in_use && g_srw_owners[i].lock_addr == lock_addr) {
            return g_srw_owners[i].owner_tid;
        }
    }
    return 0u;
}

INTERNAL void synch_clear_srw_owner(ULONG_PTR lock_addr) {
    DWORD i;
    for (i = 0u; i < SYNCH_SRW_OWNER_CAP; ++i) {
        if (g_srw_owners[i].in_use && g_srw_owners[i].lock_addr == lock_addr) {
            g_srw_owners[i].in_use = 0u;
            g_srw_owners[i].lock_addr = 0u;
            g_srw_owners[i].owner_tid = 0u;
            return;
        }
    }
}

/* ---- Standalone context & diagnostic helpers ---- */

WASM_EXPORT void SynchResetState(void) {
    g_current_tid = 1u;
    g_last_error = ERROR_SUCCESS;
    g_next_ticket = 1u;
    g_wake_single_count = 0u;
    g_wake_all_count = 0u;
    g_cv_wake_single_count = 0u;
    g_cv_wake_all_count = 0u;
    g_cs_contention_count = 0u;
    synch_zero_bytes(g_srw_owners, sizeof(g_srw_owners));
    synch_zero_bytes(g_cv_waiters, sizeof(g_cv_waiters));
    synch_zero_bytes(g_addr_buckets, sizeof(g_addr_buckets));
    synch_zero_bytes(g_addr_waiters, sizeof(g_addr_waiters));
    g_scratch_pos = 0u;
}

WASM_EXPORT void SynchSetCurrentThreadId(DWORD tid) {
    g_current_tid = tid;
}

WASM_EXPORT DWORD SynchGetCurrentThreadId(void) {
    return g_current_tid;
}

WASM_EXPORT void SynchSetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT DWORD SynchGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT PVOID SynchAllocScratch(DWORD size) {
    DWORD aligned;
    PVOID ptr;
    if (size == 0u) {
        return (PVOID)0;
    }
    aligned = (size + 7u) & ~7u;
    if (g_scratch_pos + aligned > SYNCH_SCRATCH_CAP) {
        g_last_error = ERROR_OUTOFMEMORY;
        return (PVOID)0;
    }
    ptr = &g_scratch[g_scratch_pos];
    synch_zero_bytes(ptr, aligned);
    g_scratch_pos += aligned;
    return ptr;
}

WASM_EXPORT void SynchResetScratch(void) {
    g_scratch_pos = 0u;
}

/* ========================================================================
 * 1. SRWLOCK (Slim Reader/Writer Lock)
 * ======================================================================== */

WASM_EXPORT void InitializeSRWLock(PSRWLOCK SRWLock) {
    if (!SRWLock) {
        return;
    }
    SRWLock->Ptr = (PVOID)0;
    synch_clear_srw_owner((ULONG_PTR)SRWLock);
}

WASM_EXPORT BOOLEAN TryAcquireSRWLockExclusive(PSRWLOCK SRWLock) {
    ULONG_PTR state;
    if (!SRWLock) {
        return (BOOLEAN)0;
    }
    state = (ULONG_PTR)SRWLock->Ptr;
    if (state != 0u) {
        return (BOOLEAN)0;
    }
    SRWLock->Ptr = (PVOID)(ULONG_PTR)(SRWLOCK_BIT_LOCKED | SRWLOCK_BIT_EXCLUSIVE);
    synch_set_srw_owner((ULONG_PTR)SRWLock, g_current_tid);
    return (BOOLEAN)1;
}

WASM_EXPORT void AcquireSRWLockExclusive(PSRWLOCK SRWLock) {
    ULONG_PTR state;
    if (!SRWLock) {
        return;
    }
    state = (ULONG_PTR)SRWLock->Ptr;
    if (state == 0u) {
        SRWLock->Ptr = (PVOID)(ULONG_PTR)(SRWLOCK_BIT_LOCKED | SRWLOCK_BIT_EXCLUSIVE);
        synch_set_srw_owner((ULONG_PTR)SRWLock, g_current_tid);
        g_last_error = ERROR_SUCCESS;
        return;
    }
    /* Already held in standalone single-threaded mode: mark waiters bit. */
    SRWLock->Ptr = (PVOID)(ULONG_PTR)(state | SRWLOCK_BIT_WAITERS);
    g_last_error = ERROR_TIMEOUT;
}

WASM_EXPORT void ReleaseSRWLockExclusive(PSRWLOCK SRWLock) {
    ULONG_PTR state;
    DWORD owner;
    if (!SRWLock) {
        return;
    }
    state = (ULONG_PTR)SRWLock->Ptr;
    if ((state & (SRWLOCK_BIT_LOCKED | SRWLOCK_BIT_EXCLUSIVE)) !=
        (SRWLOCK_BIT_LOCKED | SRWLOCK_BIT_EXCLUSIVE)) {
        g_last_error = ERROR_NOT_OWNER;
        return;
    }
    owner = synch_get_srw_owner((ULONG_PTR)SRWLock);
    if (owner != 0u && owner != g_current_tid) {
        g_last_error = ERROR_NOT_OWNER;
        return;
    }
    synch_clear_srw_owner((ULONG_PTR)SRWLock);
    SRWLock->Ptr = (PVOID)0;
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT BOOLEAN TryAcquireSRWLockShared(PSRWLOCK SRWLock) {
    ULONG_PTR state;
    ULONG_PTR count;
    if (!SRWLock) {
        return (BOOLEAN)0;
    }
    state = (ULONG_PTR)SRWLock->Ptr;
    if ((state & SRWLOCK_BIT_EXCLUSIVE) != 0u) {
        return (BOOLEAN)0;
    }
    count = state >> SRWLOCK_SHARED_SHIFT;
    if (count >= 0x0FFFFFFEu) {
        return (BOOLEAN)0;
    }
    count += 1u;
    SRWLock->Ptr = (PVOID)(ULONG_PTR)(
        (state & SRWLOCK_BIT_WAITERS) | SRWLOCK_BIT_LOCKED | (count << SRWLOCK_SHARED_SHIFT));
    return (BOOLEAN)1;
}

WASM_EXPORT void AcquireSRWLockShared(PSRWLOCK SRWLock) {
    if (!SRWLock) {
        return;
    }
    if (TryAcquireSRWLockShared(SRWLock)) {
        g_last_error = ERROR_SUCCESS;
        return;
    }
    SRWLock->Ptr = (PVOID)(ULONG_PTR)(((ULONG_PTR)SRWLock->Ptr) | SRWLOCK_BIT_WAITERS);
    g_last_error = ERROR_TIMEOUT;
}

WASM_EXPORT void ReleaseSRWLockShared(PSRWLOCK SRWLock) {
    ULONG_PTR state;
    ULONG_PTR count;
    if (!SRWLock) {
        return;
    }
    state = (ULONG_PTR)SRWLock->Ptr;
    if ((state & SRWLOCK_BIT_LOCKED) == 0u || (state & SRWLOCK_BIT_EXCLUSIVE) != 0u) {
        g_last_error = ERROR_NOT_OWNER;
        return;
    }
    count = state >> SRWLOCK_SHARED_SHIFT;
    if (count == 0u) {
        g_last_error = ERROR_NOT_OWNER;
        return;
    }
    count -= 1u;
    if (count == 0u) {
        SRWLock->Ptr = (PVOID)0;
    } else {
        SRWLock->Ptr = (PVOID)(ULONG_PTR)(
            (state & SRWLOCK_BIT_WAITERS) | SRWLOCK_BIT_LOCKED | (count << SRWLOCK_SHARED_SHIFT));
    }
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT DWORD SynchGetSrwLockState(const SRWLOCK *SRWLock) {
    if (!SRWLock) {
        return 0u;
    }
    return (DWORD)(ULONG_PTR)SRWLock->Ptr;
}

WASM_EXPORT DWORD SynchGetSrwLockOwner(const SRWLOCK *SRWLock) {
    if (!SRWLock) {
        return 0u;
    }
    return synch_get_srw_owner((ULONG_PTR)SRWLock);
}

WASM_EXPORT DWORD SynchGetSrwLockSharedCount(const SRWLOCK *SRWLock) {
    ULONG_PTR state;
    if (!SRWLock) {
        return 0u;
    }
    state = (ULONG_PTR)SRWLock->Ptr;
    if ((state & SRWLOCK_BIT_EXCLUSIVE) != 0u) {
        return 0u;
    }
    return (DWORD)(state >> SRWLOCK_SHARED_SHIFT);
}

WASM_EXPORT BOOLEAN SynchIsSrwLockExclusive(const SRWLOCK *SRWLock) {
    ULONG_PTR state;
    if (!SRWLock) {
        return (BOOLEAN)0;
    }
    state = (ULONG_PTR)SRWLock->Ptr;
    return (BOOLEAN)((state & (SRWLOCK_BIT_LOCKED | SRWLOCK_BIT_EXCLUSIVE)) ==
                     (SRWLOCK_BIT_LOCKED | SRWLOCK_BIT_EXCLUSIVE));
}

/* ========================================================================
 * 2. CRITICAL_SECTION
 * ======================================================================== */

WASM_EXPORT BOOL InitializeCriticalSectionEx(LPCRITICAL_SECTION lpCriticalSection,
                                             DWORD dwSpinCount,
                                             DWORD Flags) {
    if (!lpCriticalSection) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    lpCriticalSection->DebugInfo = (PVOID)0;
    lpCriticalSection->LockCount = -1;
    lpCriticalSection->RecursionCount = 0;
    lpCriticalSection->OwningThread = (HANDLE)0;
    lpCriticalSection->LockSemaphore = (HANDLE)0;
    lpCriticalSection->SpinCount =
        (dwSpinCount & CRITICAL_SECTION_SPIN_MASK) |
        (Flags & (CRITICAL_SECTION_NO_DEBUG_INFO |
                  CRITICAL_SECTION_FLAG_DYNAMIC |
                  CRITICAL_SECTION_FLAG_STATIC));
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL InitializeCriticalSectionAndSpinCount(LPCRITICAL_SECTION lpCriticalSection,
                                                       DWORD dwSpinCount) {
    return InitializeCriticalSectionEx(lpCriticalSection, dwSpinCount, 0u);
}

WASM_EXPORT void InitializeCriticalSection(LPCRITICAL_SECTION lpCriticalSection) {
    (void)InitializeCriticalSectionEx(lpCriticalSection, 0u, 0u);
}

WASM_EXPORT DWORD SetCriticalSectionSpinCount(LPCRITICAL_SECTION lpCriticalSection,
                                              DWORD dwSpinCount) {
    DWORD old_spin;
    DWORD flags;
    if (!lpCriticalSection) {
        return 0u;
    }
    old_spin = (DWORD)(lpCriticalSection->SpinCount & CRITICAL_SECTION_SPIN_MASK);
    flags = (DWORD)(lpCriticalSection->SpinCount & ~CRITICAL_SECTION_SPIN_MASK);
    lpCriticalSection->SpinCount = flags | (dwSpinCount & CRITICAL_SECTION_SPIN_MASK);
    return old_spin;
}

WASM_EXPORT BOOL TryEnterCriticalSection(LPCRITICAL_SECTION lpCriticalSection) {
    DWORD tid;
    if (!lpCriticalSection) {
        return FALSE;
    }
    tid = g_current_tid;
    if (lpCriticalSection->OwningThread == (HANDLE)0) {
        lpCriticalSection->LockCount += 1;
        lpCriticalSection->RecursionCount = 1;
        lpCriticalSection->OwningThread = (HANDLE)(ULONG_PTR)tid;
        return TRUE;
    }
    if ((DWORD)(ULONG_PTR)lpCriticalSection->OwningThread == tid) {
        lpCriticalSection->LockCount += 1;
        lpCriticalSection->RecursionCount += 1;
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT void EnterCriticalSection(LPCRITICAL_SECTION lpCriticalSection) {
    DWORD spin_limit;
    DWORD i;
    if (!lpCriticalSection) {
        return;
    }
    if (TryEnterCriticalSection(lpCriticalSection)) {
        g_last_error = ERROR_SUCCESS;
        return;
    }
    /* Spin up to SpinCount (bounded for standalone execution). */
    spin_limit = (DWORD)(lpCriticalSection->SpinCount & CRITICAL_SECTION_SPIN_MASK);
    if (spin_limit > 1024u) {
        spin_limit = 1024u;
    }
    for (i = 0u; i < spin_limit; ++i) {
        if (TryEnterCriticalSection(lpCriticalSection)) {
            g_last_error = ERROR_SUCCESS;
            return;
        }
    }
    g_cs_contention_count += 1u;
    g_last_error = ERROR_TIMEOUT;
}

WASM_EXPORT void LeaveCriticalSection(LPCRITICAL_SECTION lpCriticalSection) {
    if (!lpCriticalSection) {
        return;
    }
    if ((DWORD)(ULONG_PTR)lpCriticalSection->OwningThread != g_current_tid) {
        g_last_error = ERROR_NOT_OWNER;
        return;
    }
    lpCriticalSection->RecursionCount -= 1;
    lpCriticalSection->LockCount -= 1;
    if (lpCriticalSection->RecursionCount <= 0) {
        lpCriticalSection->RecursionCount = 0;
        lpCriticalSection->OwningThread = (HANDLE)0;
    }
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT void DeleteCriticalSection(LPCRITICAL_SECTION lpCriticalSection) {
    if (!lpCriticalSection) {
        return;
    }
    lpCriticalSection->DebugInfo = (PVOID)0;
    lpCriticalSection->LockCount = -1;
    lpCriticalSection->RecursionCount = 0;
    lpCriticalSection->OwningThread = (HANDLE)0;
    lpCriticalSection->LockSemaphore = (HANDLE)0;
    lpCriticalSection->SpinCount = 0u;
}

WASM_EXPORT DWORD SynchGetCsContentionCount(void) {
    return g_cs_contention_count;
}

/* ========================================================================
 * 3. CONDITION_VARIABLE
 * ======================================================================== */

INTERNAL DWORD synch_cv_alloc_slot(void) {
    DWORD i;
    for (i = 0u; i < SYNCH_CV_WAITER_CAP; ++i) {
        if (!g_cv_waiters[i].in_use) {
            synch_zero_bytes(&g_cv_waiters[i], sizeof(g_cv_waiters[i]));
            g_cv_waiters[i].in_use = 1u;
            g_cv_waiters[i].ticket = synch_alloc_ticket();
            return i + 1u;
        }
    }
    return 0u;
}

INTERNAL void synch_cv_enqueue(PCONDITION_VARIABLE cv, DWORD slot) {
    DWORD cur = (DWORD)(ULONG_PTR)cv->Ptr;
    g_cv_waiters[slot - 1u].next_slot = 0u;
    if (cur == 0u) {
        cv->Ptr = (PVOID)(ULONG_PTR)slot;
        return;
    }
    while (g_cv_waiters[cur - 1u].next_slot != 0u) {
        cur = g_cv_waiters[cur - 1u].next_slot;
    }
    g_cv_waiters[cur - 1u].next_slot = slot;
}

INTERNAL void synch_cv_unlink(PCONDITION_VARIABLE cv, DWORD target_slot) {
    DWORD cur = (DWORD)(ULONG_PTR)cv->Ptr;
    DWORD prev = 0u;
    while (cur != 0u) {
        if (cur == target_slot) {
            DWORD next = g_cv_waiters[cur - 1u].next_slot;
            if (prev == 0u) {
                cv->Ptr = (PVOID)(ULONG_PTR)next;
            } else {
                g_cv_waiters[prev - 1u].next_slot = next;
            }
            g_cv_waiters[cur - 1u].next_slot = 0u;
            return;
        }
        prev = cur;
        cur = g_cv_waiters[cur - 1u].next_slot;
    }
}

INTERNAL DWORD synch_cv_find_by_ticket(DWORD ticket) {
    DWORD i;
    if (ticket == 0u) {
        return 0u;
    }
    for (i = 0u; i < SYNCH_CV_WAITER_CAP; ++i) {
        if (g_cv_waiters[i].in_use && g_cv_waiters[i].ticket == ticket) {
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT void InitializeConditionVariable(PCONDITION_VARIABLE ConditionVariable) {
    if (!ConditionVariable) {
        return;
    }
    ConditionVariable->Ptr = (PVOID)0;
}

WASM_EXPORT void WakeConditionVariable(PCONDITION_VARIABLE ConditionVariable) {
    DWORD head;
    if (!ConditionVariable) {
        return;
    }
    head = (DWORD)(ULONG_PTR)ConditionVariable->Ptr;
    while (head != 0u) {
        SYNCH_CV_WAITER *w = &g_cv_waiters[head - 1u];
        ConditionVariable->Ptr = (PVOID)(ULONG_PTR)w->next_slot;
        w->next_slot = 0u;
        if (w->in_use && !w->woken) {
            w->woken = 1u;
            g_cv_wake_single_count += 1u;
            return;
        }
        head = (DWORD)(ULONG_PTR)ConditionVariable->Ptr;
    }
}

WASM_EXPORT void WakeAllConditionVariable(PCONDITION_VARIABLE ConditionVariable) {
    DWORD head;
    if (!ConditionVariable) {
        return;
    }
    head = (DWORD)(ULONG_PTR)ConditionVariable->Ptr;
    ConditionVariable->Ptr = (PVOID)0;
    while (head != 0u) {
        SYNCH_CV_WAITER *w = &g_cv_waiters[head - 1u];
        DWORD next = w->next_slot;
        w->next_slot = 0u;
        if (w->in_use && !w->woken) {
            w->woken = 1u;
            g_cv_wake_all_count += 1u;
        }
        head = next;
    }
}

WASM_EXPORT BOOL SynchBeginSleepConditionVariableCS(PCONDITION_VARIABLE ConditionVariable,
                                                    PCRITICAL_SECTION CriticalSection,
                                                    DWORD *out_ticket) {
    DWORD slot;
    SYNCH_CV_WAITER *w;
    if (!ConditionVariable || !CriticalSection || !out_ticket) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((DWORD)(ULONG_PTR)CriticalSection->OwningThread != g_current_tid) {
        g_last_error = ERROR_NOT_OWNER;
        return FALSE;
    }
    slot = synch_cv_alloc_slot();
    if (slot == 0u) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }
    w = &g_cv_waiters[slot - 1u];
    w->lock_kind = SYNCH_CV_LOCK_CS;
    w->thread_id = g_current_tid;
    w->cv_addr = (DWORD)(ULONG_PTR)ConditionVariable;
    w->lock_addr = (DWORD)(ULONG_PTR)CriticalSection;
    synch_cv_enqueue(ConditionVariable, slot);
    /* Release CS while sleeping. */
    LeaveCriticalSection(CriticalSection);
    *out_ticket = w->ticket;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SynchBeginSleepConditionVariableSRW(PCONDITION_VARIABLE ConditionVariable,
                                                     PSRWLOCK SRWLock,
                                                     ULONG Flags,
                                                     DWORD *out_ticket) {
    DWORD slot;
    SYNCH_CV_WAITER *w;
    BYTE lock_kind;
    if (!ConditionVariable || !SRWLock || !out_ticket) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((Flags & ~CONDITION_VARIABLE_LOCKMODE_SHARED) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    slot = synch_cv_alloc_slot();
    if (slot == 0u) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }
    if ((Flags & CONDITION_VARIABLE_LOCKMODE_SHARED) != 0u) {
        lock_kind = SYNCH_CV_LOCK_SRW_SHARED;
        ReleaseSRWLockShared(SRWLock);
    } else {
        lock_kind = SYNCH_CV_LOCK_SRW_EXCL;
        ReleaseSRWLockExclusive(SRWLock);
    }
    if (g_last_error != ERROR_SUCCESS) {
        g_cv_waiters[slot - 1u].in_use = 0u;
        return FALSE;
    }
    w = &g_cv_waiters[slot - 1u];
    w->lock_kind = lock_kind;
    w->thread_id = g_current_tid;
    w->cv_addr = (DWORD)(ULONG_PTR)ConditionVariable;
    w->lock_addr = (DWORD)(ULONG_PTR)SRWLock;
    synch_cv_enqueue(ConditionVariable, slot);
    *out_ticket = w->ticket;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SynchFinishSleepConditionVariable(DWORD ticket, DWORD dwMilliseconds) {
    DWORD slot = synch_cv_find_by_ticket(ticket);
    SYNCH_CV_WAITER *w;
    BOOL woken;
    BYTE lock_kind;
    DWORD lock_addr;
    DWORD cv_addr;
    DWORD saved_tid;

    if (slot == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    w = &g_cv_waiters[slot - 1u];
    woken = w->woken ? TRUE : FALSE;
    lock_kind = w->lock_kind;
    lock_addr = w->lock_addr;
    cv_addr = w->cv_addr;
    saved_tid = g_current_tid;

    if (!woken) {
        synch_cv_unlink((PCONDITION_VARIABLE)(ULONG_PTR)cv_addr, slot);
    }
    g_current_tid = w->thread_id;
    if (lock_kind == SYNCH_CV_LOCK_CS) {
        EnterCriticalSection((PCRITICAL_SECTION)(ULONG_PTR)lock_addr);
    } else if (lock_kind == SYNCH_CV_LOCK_SRW_SHARED) {
        AcquireSRWLockShared((PSRWLOCK)(ULONG_PTR)lock_addr);
    } else if (lock_kind == SYNCH_CV_LOCK_SRW_EXCL) {
        AcquireSRWLockExclusive((PSRWLOCK)(ULONG_PTR)lock_addr);
    }
    g_current_tid = saved_tid;
    w->in_use = 0u;

    if (woken) {
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    (void)dwMilliseconds;
    g_last_error = ERROR_TIMEOUT;
    return FALSE;
}

WASM_EXPORT BOOL SleepConditionVariableCS(PCONDITION_VARIABLE ConditionVariable,
                                          PCRITICAL_SECTION CriticalSection,
                                          DWORD dwMilliseconds) {
    DWORD ticket = 0u;
    if (!ConditionVariable || !CriticalSection) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!SynchBeginSleepConditionVariableCS(ConditionVariable, CriticalSection, &ticket)) {
        return FALSE;
    }
    return SynchFinishSleepConditionVariable(ticket, dwMilliseconds);
}

WASM_EXPORT BOOL SleepConditionVariableSRW(PCONDITION_VARIABLE ConditionVariable,
                                           PSRWLOCK SRWLock,
                                           DWORD dwMilliseconds,
                                           ULONG Flags) {
    DWORD ticket = 0u;
    if (!ConditionVariable || !SRWLock) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!SynchBeginSleepConditionVariableSRW(ConditionVariable, SRWLock, Flags, &ticket)) {
        return FALSE;
    }
    return SynchFinishSleepConditionVariable(ticket, dwMilliseconds);
}

WASM_EXPORT DWORD SynchGetConditionVariableWaiterCount(const CONDITION_VARIABLE *ConditionVariable) {
    DWORD cur;
    DWORD count = 0u;
    if (!ConditionVariable) {
        return 0u;
    }
    cur = (DWORD)(ULONG_PTR)ConditionVariable->Ptr;
    while (cur != 0u && count < SYNCH_CV_WAITER_CAP) {
        count += 1u;
        cur = g_cv_waiters[cur - 1u].next_slot;
    }
    return count;
}

WASM_EXPORT DWORD SynchGetCvWakeSingleCount(void) {
    return g_cv_wake_single_count;
}

WASM_EXPORT DWORD SynchGetCvWakeAllCount(void) {
    return g_cv_wake_all_count;
}

/* ========================================================================
 * 4. INIT_ONCE
 * ======================================================================== */

WASM_EXPORT void InitOnceInitialize(PINIT_ONCE InitOnce) {
    if (!InitOnce) {
        return;
    }
    InitOnce->Ptr = (PVOID)0;
}

WASM_EXPORT BOOL InitOnceBeginInitialize(LPINIT_ONCE lpInitOnce,
                                         DWORD dwFlags,
                                         BOOL *fPending,
                                         LPVOID *lpContext) {
    ULONG_PTR val;
    ULONG_PTR state;

    if (!lpInitOnce || !fPending) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dwFlags & ~(INIT_ONCE_CHECK_ONLY | INIT_ONCE_ASYNC)) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dwFlags & (INIT_ONCE_CHECK_ONLY | INIT_ONCE_ASYNC)) ==
        (INIT_ONCE_CHECK_ONLY | INIT_ONCE_ASYNC)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    val = (ULONG_PTR)lpInitOnce->Ptr;
    state = val & INIT_ONCE_STATE_MASK;

    if (state == INIT_ONCE_STATE_COMPLETE) {
        *fPending = FALSE;
        if (lpContext) {
            *lpContext = (LPVOID)(val & ~(ULONG_PTR)INIT_ONCE_STATE_MASK);
        }
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    if ((dwFlags & INIT_ONCE_CHECK_ONLY) != 0u) {
        *fPending = FALSE;
        g_last_error = ERROR_SUCCESS;
        return FALSE;
    }

    if ((dwFlags & INIT_ONCE_ASYNC) != 0u) {
        if (state == INIT_ONCE_STATE_IN_PROGRESS) {
            g_last_error = ERROR_INVALID_OPERATION;
            return FALSE;
        }
        lpInitOnce->Ptr = (PVOID)(ULONG_PTR)INIT_ONCE_STATE_ASYNC;
        *fPending = TRUE;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    /* Synchronous init path. */
    if (state == INIT_ONCE_STATE_ASYNC) {
        g_last_error = ERROR_INVALID_OPERATION;
        return FALSE;
    }
    if (state == INIT_ONCE_STATE_IN_PROGRESS) {
        *fPending = FALSE;
        g_last_error = ERROR_TIMEOUT;
        return FALSE;
    }

    lpInitOnce->Ptr = (PVOID)(ULONG_PTR)INIT_ONCE_STATE_IN_PROGRESS;
    *fPending = TRUE;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL InitOnceComplete(LPINIT_ONCE lpInitOnce,
                                  DWORD dwFlags,
                                  LPVOID lpContext) {
    ULONG_PTR val;
    ULONG_PTR state;
    ULONG_PTR ctx;

    if (!lpInitOnce) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dwFlags & ~(INIT_ONCE_ASYNC | INIT_ONCE_INIT_FAILED)) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if ((dwFlags & (INIT_ONCE_ASYNC | INIT_ONCE_INIT_FAILED)) ==
        (INIT_ONCE_ASYNC | INIT_ONCE_INIT_FAILED)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    ctx = (ULONG_PTR)lpContext;
    if ((ctx & INIT_ONCE_STATE_MASK) != 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    val = (ULONG_PTR)lpInitOnce->Ptr;
    state = val & INIT_ONCE_STATE_MASK;

    if ((dwFlags & INIT_ONCE_INIT_FAILED) != 0u) {
        if (state != INIT_ONCE_STATE_IN_PROGRESS) {
            g_last_error = ERROR_INVALID_OPERATION;
            return FALSE;
        }
        if (lpContext != (LPVOID)0) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return FALSE;
        }
        lpInitOnce->Ptr = (PVOID)0;
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    if ((dwFlags & INIT_ONCE_ASYNC) != 0u) {
        if (state != INIT_ONCE_STATE_ASYNC) {
            g_last_error = ERROR_INVALID_OPERATION;
            return FALSE;
        }
        lpInitOnce->Ptr = (PVOID)(ctx | INIT_ONCE_STATE_COMPLETE);
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }

    /* Synchronous completion. */
    if (state != INIT_ONCE_STATE_IN_PROGRESS) {
        g_last_error = ERROR_INVALID_OPERATION;
        return FALSE;
    }
    lpInitOnce->Ptr = (PVOID)(ctx | INIT_ONCE_STATE_COMPLETE);
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL InitOnceExecuteOnce(PINIT_ONCE InitOnce,
                                     PINIT_ONCE_FN InitFn,
                                     PVOID Parameter,
                                     LPVOID *Context) {
    BOOL pending = FALSE;
    LPVOID ctx = (LPVOID)0;

    if (!InitOnce || !InitFn) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!InitOnceBeginInitialize(InitOnce, 0u, &pending, &ctx)) {
        return FALSE;
    }
    if (pending) {
        BOOL ok = InitFn(InitOnce, Parameter, &ctx);
        if (!ok) {
            (void)InitOnceComplete(InitOnce, INIT_ONCE_INIT_FAILED, (LPVOID)0);
            return FALSE;
        }
        if (!InitOnceComplete(InitOnce, 0u, ctx)) {
            return FALSE;
        }
    }
    if (Context) {
        *Context = ctx;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT DWORD SynchGetInitOnceState(const INIT_ONCE *InitOnce) {
    if (!InitOnce) {
        return 0u;
    }
    return (DWORD)((ULONG_PTR)InitOnce->Ptr & INIT_ONCE_STATE_MASK);
}

/* ========================================================================
 * 5. WaitOnAddress / WakeByAddressSingle / WakeByAddressAll
 * ======================================================================== */

INTERNAL BOOL synch_valid_addr_size(SIZE_T size) {
    return (size == 1u || size == 2u || size == 4u || size == 8u) ? TRUE : FALSE;
}

INTERNAL DWORD synch_addr_alloc_slot(void) {
    DWORD i;
    for (i = 0u; i < SYNCH_ADDR_WAITER_CAP; ++i) {
        if (!g_addr_waiters[i].in_use) {
            synch_zero_bytes(&g_addr_waiters[i], sizeof(g_addr_waiters[i]));
            g_addr_waiters[i].in_use = 1u;
            g_addr_waiters[i].ticket = synch_alloc_ticket();
            return i + 1u;
        }
    }
    return 0u;
}

INTERNAL void synch_addr_enqueue(DWORD bucket, DWORD slot) {
    DWORD cur = g_addr_buckets[bucket];
    g_addr_waiters[slot - 1u].next_slot = 0u;
    if (cur == 0u) {
        g_addr_buckets[bucket] = slot;
        return;
    }
    while (g_addr_waiters[cur - 1u].next_slot != 0u) {
        cur = g_addr_waiters[cur - 1u].next_slot;
    }
    g_addr_waiters[cur - 1u].next_slot = slot;
}

INTERNAL void synch_addr_unlink(DWORD bucket, DWORD target_slot) {
    DWORD cur = g_addr_buckets[bucket];
    DWORD prev = 0u;
    while (cur != 0u) {
        if (cur == target_slot) {
            DWORD next = g_addr_waiters[cur - 1u].next_slot;
            if (prev == 0u) {
                g_addr_buckets[bucket] = next;
            } else {
                g_addr_waiters[prev - 1u].next_slot = next;
            }
            g_addr_waiters[cur - 1u].next_slot = 0u;
            return;
        }
        prev = cur;
        cur = g_addr_waiters[cur - 1u].next_slot;
    }
}

INTERNAL DWORD synch_addr_find_by_ticket(DWORD ticket) {
    DWORD i;
    if (ticket == 0u) {
        return 0u;
    }
    for (i = 0u; i < SYNCH_ADDR_WAITER_CAP; ++i) {
        if (g_addr_waiters[i].in_use && g_addr_waiters[i].ticket == ticket) {
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT BOOL SynchRegisterAddressWaiter(const volatile void *Address,
                                            LPCVOID CompareAddress,
                                            SIZE_T AddressSize,
                                            DWORD *out_ticket) {
    DWORD bucket;
    DWORD slot;
    SYNCH_ADDR_WAITER *w;

    if (!Address || !CompareAddress || !out_ticket || !synch_valid_addr_size(AddressSize)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!synch_bytes_equal((const volatile BYTE *)Address, (const BYTE *)CompareAddress, AddressSize)) {
        *out_ticket = 0u;
        g_last_error = ERROR_SUCCESS;
        return FALSE;
    }
    slot = synch_addr_alloc_slot();
    if (slot == 0u) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }
    bucket = synch_hash_addr((ULONG_PTR)Address);
    w = &g_addr_waiters[slot - 1u];
    w->addr_size = (BYTE)AddressSize;
    w->thread_id = g_current_tid;
    w->addr = (DWORD)(ULONG_PTR)Address;
    synch_addr_enqueue(bucket, slot);
    *out_ticket = w->ticket;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL SynchIsAddressWaiterWoken(DWORD ticket) {
    DWORD slot = synch_addr_find_by_ticket(ticket);
    if (slot == 0u) {
        return FALSE;
    }
    return g_addr_waiters[slot - 1u].woken ? TRUE : FALSE;
}

WASM_EXPORT BOOL SynchCancelAddressWaiter(DWORD ticket) {
    DWORD slot = synch_addr_find_by_ticket(ticket);
    DWORD bucket;
    SYNCH_ADDR_WAITER *w;
    if (slot == 0u) {
        return FALSE;
    }
    w = &g_addr_waiters[slot - 1u];
    if (!w->woken) {
        bucket = synch_hash_addr(w->addr);
        synch_addr_unlink(bucket, slot);
    }
    w->in_use = 0u;
    w->woken = 0u;
    w->ticket = 0u;
    w->addr = 0u;
    w->next_slot = 0u;
    return TRUE;
}

WASM_EXPORT BOOL WaitOnAddress(const volatile void *Address,
                               LPCVOID CompareAddress,
                               SIZE_T AddressSize,
                               DWORD dwMilliseconds) {
    DWORD ticket = 0u;
    if (!Address || !CompareAddress || !synch_valid_addr_size(AddressSize)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!synch_bytes_equal((const volatile BYTE *)Address, (const BYTE *)CompareAddress, AddressSize)) {
        g_last_error = ERROR_SUCCESS;
        return TRUE;
    }
    if (dwMilliseconds == 0u) {
        g_last_error = ERROR_TIMEOUT;
        return FALSE;
    }
    if (SynchRegisterAddressWaiter(Address, CompareAddress, AddressSize, &ticket)) {
        (void)SynchCancelAddressWaiter(ticket);
    }
    g_last_error = ERROR_TIMEOUT;
    return FALSE;
}

WASM_EXPORT void WakeByAddressSingle(PVOID Address) {
    DWORD bucket;
    DWORD cur;
    DWORD prev = 0u;
    DWORD addr_val;

    if (!Address) {
        return;
    }
    addr_val = (DWORD)(ULONG_PTR)Address;
    bucket = synch_hash_addr(addr_val);
    cur = g_addr_buckets[bucket];
    while (cur != 0u) {
        SYNCH_ADDR_WAITER *w = &g_addr_waiters[cur - 1u];
        DWORD next = w->next_slot;
        if (w->in_use && !w->woken && w->addr == addr_val) {
            if (prev == 0u) {
                g_addr_buckets[bucket] = next;
            } else {
                g_addr_waiters[prev - 1u].next_slot = next;
            }
            w->next_slot = 0u;
            w->woken = 1u;
            g_wake_single_count += 1u;
            return;
        }
        prev = cur;
        cur = next;
    }
}

WASM_EXPORT void WakeByAddressAll(PVOID Address) {
    DWORD bucket;
    DWORD cur;
    DWORD prev = 0u;
    DWORD addr_val;

    if (!Address) {
        return;
    }
    addr_val = (DWORD)(ULONG_PTR)Address;
    bucket = synch_hash_addr(addr_val);
    cur = g_addr_buckets[bucket];
    while (cur != 0u) {
        SYNCH_ADDR_WAITER *w = &g_addr_waiters[cur - 1u];
        DWORD next = w->next_slot;
        if (w->in_use && !w->woken && w->addr == addr_val) {
            if (prev == 0u) {
                g_addr_buckets[bucket] = next;
            } else {
                g_addr_waiters[prev - 1u].next_slot = next;
            }
            w->next_slot = 0u;
            w->woken = 1u;
            g_wake_all_count += 1u;
            cur = next;
            continue;
        }
        prev = cur;
        cur = next;
    }
}

WASM_EXPORT DWORD SynchGetAddressWaiterCount(LPCVOID Address) {
    DWORD bucket;
    DWORD cur;
    DWORD count = 0u;
    DWORD addr_val;

    if (!Address) {
        return 0u;
    }
    addr_val = (DWORD)(ULONG_PTR)Address;
    bucket = synch_hash_addr(addr_val);
    cur = g_addr_buckets[bucket];
    while (cur != 0u && count < SYNCH_ADDR_WAITER_CAP) {
        SYNCH_ADDR_WAITER *w = &g_addr_waiters[cur - 1u];
        if (w->in_use && !w->woken && w->addr == addr_val) {
            count += 1u;
        }
        cur = w->next_slot;
    }
    return count;
}

WASM_EXPORT DWORD SynchGetTotalAddressWaiterCount(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < SYNCH_ADDR_WAITER_CAP; ++i) {
        if (g_addr_waiters[i].in_use && !g_addr_waiters[i].woken) {
            count += 1u;
        }
    }
    return count;
}

WASM_EXPORT DWORD SynchGetWakeSingleCount(void) {
    return g_wake_single_count;
}

WASM_EXPORT DWORD SynchGetWakeAllCount(void) {
    return g_wake_all_count;
}
