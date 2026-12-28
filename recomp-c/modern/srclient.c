/*
 * Modern Windows srclient.dll (System Restore client) core routines ported
 * to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK srrestoreptapi.h:
 *     MIN_EVENT, MAX_EVENT, BEGIN_SYSTEM_CHANGE, END_SYSTEM_CHANGE,
 *     BEGIN_NESTED_SYSTEM_CHANGE, END_NESTED_SYSTEM_CHANGE,
 *     BEGIN_NESTED_SYSTEM_CHANGE_NORP, END_NESTED_SYSTEM_CHANGE_NORP,
 *     MIN_RPT, MAX_RPT, APPLICATION_INSTALL..CRITICAL_UPDATE,
 *     MAX_DESC (64), MAX_DESC_W (256),
 *     packed RESTOREPOINTINFOA, RESTOREPOINTINFOW, STATEMGRSTATUS,
 *     SRSetRestorePointA, SRSetRestorePointW, SRSetRestorePoint,
 *     SRRemoveRestorePoint.
 *   - Windows SDK winerror.h:
 *     ERROR_SUCCESS, ERROR_OUTOFMEMORY, ERROR_INVALID_PARAMETER,
 *     ERROR_DISK_FULL, ERROR_INSUFFICIENT_BUFFER, ERROR_NO_MORE_ITEMS,
 *     ERROR_SERVICE_DISABLED, ERROR_NOT_FOUND, ERROR_INVALID_STATE.
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings.
 * Plain ASCII only. Static pools only. No fake UI or placeholder stubs.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t     BOOL;
typedef uint8_t     BYTE;
typedef uint16_t    WORD;
typedef uint16_t    WCHAR;
typedef uint32_t    DWORD;
typedef int32_t     LONG;
typedef int64_t     INT64;
typedef uint64_t    ULONGLONG;
typedef BYTE       *LPBYTE;
typedef const BYTE *LPCBYTE;
typedef BYTE       *LPSTR;
typedef const BYTE *LPCSTR;
typedef WCHAR      *LPWSTR;
typedef const WCHAR *LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS             ((DWORD)0u)
#define ERROR_OUTOFMEMORY         ((DWORD)14u)
#define ERROR_INVALID_PARAMETER   ((DWORD)87u)
#define ERROR_DISK_FULL           ((DWORD)112u)
#define ERROR_INSUFFICIENT_BUFFER ((DWORD)122u)
#define ERROR_NO_MORE_ITEMS       ((DWORD)259u)
#define ERROR_SERVICE_DISABLED    ((DWORD)1058u)
#define ERROR_NOT_FOUND           ((DWORD)1168u)
#define ERROR_INVALID_STATE       ((DWORD)5023u)

/* ---- System Restore event types (srrestoreptapi.h) ---- */

#define MIN_EVENT                       100u
#define BEGIN_SYSTEM_CHANGE             100u
#define END_SYSTEM_CHANGE               101u
#define BEGIN_NESTED_SYSTEM_CHANGE      102u
#define END_NESTED_SYSTEM_CHANGE        103u
#define BEGIN_NESTED_SYSTEM_CHANGE_NORP 104u
#define END_NESTED_SYSTEM_CHANGE_NORP   105u
#define MAX_EVENT                       105u

/* ---- System Restore point types (srrestoreptapi.h) ---- */

#define MIN_RPT               0u
#define APPLICATION_INSTALL   0u
#define APPLICATION_UNINSTALL 1u
#define DESKTOP_SETTING       2u
#define ACCESSIBILITY_SETTING 3u
#define OE_SETTING            4u
#define APPLICATION_RUN       5u
#define RESTORE               6u
#define CHECKPOINT            7u
#define WINDOWS_SHUTDOWN      8u
#define WINDOWS_BOOT          9u
#define DEVICE_DRIVER_INSTALL 10u
/* Value 11 is reserved and unused in srrestoreptapi.h. */
#define RESERVED_RPT_11       11u
#define MODIFY_SETTINGS       12u
#define CANCELLED_OPERATION   13u
#define BACKUP_RECOVERY       14u
#define BACKUP                15u
#define MANUAL_CHECKPOINT     16u
#define WINDOWS_UPDATE        17u
#define CRITICAL_UPDATE       18u
#define MAX_RPT               18u

/* ---- Description limits (srrestoreptapi.h) ---- */

#define MAX_DESC   64u
#define MAX_DESC_W 256u

/* ---- Static pool limits ---- */

#define SR_MAX_RESTORE_POINTS 64u
#define SR_MAX_NEST_DEPTH     16u
#define SR_SCRATCH_SIZE       4096u

/* ---- Metadata entry flags ---- */

#define SR_FLAG_NONE      0x00000000u
#define SR_FLAG_NESTED    0x00000001u
#define SR_FLAG_ENDED     0x00000002u
#define SR_FLAG_CANCELLED 0x00000004u
#define SR_FLAG_ANSI      0x00000008u
#define SR_FLAG_UNICODE   0x00000010u

/* ---- Slot lifecycle states ---- */

#define SR_SLOT_FREE      0u
#define SR_SLOT_COMMITTED 1u
#define SR_SLOT_ACTIVE    2u

/* ---- Packed SDK structures (srrestoreptapi.h) ---- */

#pragma pack(push, 1)

typedef struct _RESTOREPOINTINFOA {
    DWORD dwEventType;
    DWORD dwRestorePtType;
    INT64 llSequenceNumber;
    BYTE  szDescription[MAX_DESC];
} RESTOREPOINTINFOA, *PRESTOREPOINTINFOA;

typedef struct _RESTOREPOINTINFOW {
    DWORD dwEventType;
    DWORD dwRestorePtType;
    INT64 llSequenceNumber;
    WCHAR szDescription[MAX_DESC_W];
} RESTOREPOINTINFOW, *PRESTOREPOINTINFOW;

typedef struct _STATEMGRSTATUS {
    DWORD nStatus;
    INT64 llSequenceNumber;
} STATEMGRSTATUS, *PSTATEMGRSTATUS;

#pragma pack(pop)

_Static_assert(sizeof(RESTOREPOINTINFOA) == 80u, "RESTOREPOINTINFOA size mismatch");
_Static_assert(sizeof(RESTOREPOINTINFOW) == 528u, "RESTOREPOINTINFOW size mismatch");
_Static_assert(sizeof(STATEMGRSTATUS) == 12u, "STATEMGRSTATUS size mismatch");

/* ---- Query/enum metadata and statistics structures ---- */

typedef struct _SR_RP_METADATA {
    INT64     llSequenceNumber;
    INT64     llParentSequence;
    ULONGLONG ullCreationTime;
    DWORD     dwEventType;
    DWORD     dwRestorePtType;
    DWORD     dwState;
    DWORD     dwFlags;
    DWORD     dwNestDepth;
    DWORD     dwDescLenA;
    DWORD     dwDescLenW;
} SR_RP_METADATA;

typedef struct _SR_STATS {
    DWORD dwEnabled;
    DWORD dwActiveDepth;
    DWORD dwPoolUsed;
    DWORD dwPoolCommitted;
    DWORD dwPoolCapacity;
    DWORD dwLastError;
    DWORD dwTotalCreated;
    DWORD dwTotalCommitted;
    DWORD dwTotalCancelled;
    DWORD dwTotalRemoved;
    DWORD dwTotalFailed;
    DWORD dwTotalNorpBegins;
    DWORD dwTotalEvicted;
    INT64 llNextSequence;
} SR_STATS;

/* ---- Internal state ---- */

typedef struct _SR_POOL_ENTRY {
    DWORD     dwState;
    DWORD     dwFlags;
    INT64     llSequenceNumber;
    INT64     llParentSequence;
    ULONGLONG ullCreationTime;
    DWORD     dwEventType;
    DWORD     dwRestorePtType;
    DWORD     dwNestDepth;
    DWORD     dwDescLenA;
    DWORD     dwDescLenW;
    BYTE      szDescriptionA[MAX_DESC];
    WCHAR     szDescriptionW[MAX_DESC_W];
} SR_POOL_ENTRY;

typedef struct _SR_NEST_FRAME {
    INT64   llSequenceNumber;
    int32_t iSlotIndex;
    DWORD   dwEventType;
    DWORD   dwIsNested;
    DWORD   dwIsNorp;
} SR_NEST_FRAME;

static SR_POOL_ENTRY g_pool[SR_MAX_RESTORE_POINTS];
static SR_NEST_FRAME g_stack[SR_MAX_NEST_DEPTH];
static BYTE          g_scratch[SR_SCRATCH_SIZE];

static DWORD     g_enabled = TRUE;
static INT64     g_next_seq = 1;
static DWORD     g_active_depth = 0u;
static DWORD     g_last_error = ERROR_SUCCESS;
static ULONGLONG g_current_time = 1u;

static DWORD g_total_created = 0u;
static DWORD g_total_committed = 0u;
static DWORD g_total_cancelled = 0u;
static DWORD g_total_removed = 0u;
static DWORD g_total_failed = 0u;
static DWORD g_total_norp_begins = 0u;
static DWORD g_total_evicted = 0u;

/* ---- Freestanding memory helpers (avoid libc imports) ---- */

INTERNAL void sr_memzero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void sr_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL ULONGLONG sr_next_timestamp(void) {
    ULONGLONG ts = g_current_time;
    g_current_time++;
    return ts;
}

INTERNAL void sr_set_status(STATEMGRSTATUS *status, DWORD err, INT64 seq) {
    status->nStatus = err;
    status->llSequenceNumber = seq;
    g_last_error = err;
    if (err != ERROR_SUCCESS) {
        g_total_failed++;
    }
}

/* ---- Validation helpers ---- */

INTERNAL DWORD sr_check_event_type(DWORD event_type) {
    return (event_type >= MIN_EVENT && event_type <= MAX_EVENT) ? 1u : 0u;
}

INTERNAL DWORD sr_check_rp_type(DWORD rp_type) {
    if (rp_type > MAX_RPT) {
        return 0u;
    }
    if (rp_type == RESERVED_RPT_11) {
        return 0u;
    }
    return 1u;
}

INTERNAL DWORD sr_validate_desc_a(const BYTE *desc, DWORD *out_len) {
    DWORD i;
    for (i = 0u; i < MAX_DESC; i++) {
        if (desc[i] == 0u) {
            *out_len = i;
            return 1u;
        }
    }
    return 0u;
}

INTERNAL DWORD sr_validate_desc_w(const WCHAR *desc, DWORD *out_len) {
    DWORD i;
    for (i = 0u; i < MAX_DESC_W; i++) {
        if (desc[i] == 0u) {
            *out_len = i;
            return 1u;
        }
    }
    return 0u;
}

/* Transcode ASCII/Latin-1 bytes to UTF-16LE and back without external tables. */
INTERNAL void sr_copy_desc_a_to_entry(SR_POOL_ENTRY *entry, const BYTE *src, DWORD len_a) {
    DWORD i;
    DWORD cap_w = (len_a < MAX_DESC_W) ? len_a : (MAX_DESC_W - 1u);
    sr_memzero(entry->szDescriptionA, sizeof(entry->szDescriptionA));
    sr_memzero(entry->szDescriptionW, sizeof(entry->szDescriptionW));
    for (i = 0u; i < len_a; i++) {
        entry->szDescriptionA[i] = src[i];
    }
    entry->szDescriptionA[len_a] = 0u;
    entry->dwDescLenA = len_a;
    for (i = 0u; i < cap_w; i++) {
        entry->szDescriptionW[i] = (WCHAR)src[i];
    }
    entry->szDescriptionW[cap_w] = 0u;
    entry->dwDescLenW = cap_w;
    entry->dwFlags |= SR_FLAG_ANSI;
}

INTERNAL void sr_copy_desc_w_to_entry(SR_POOL_ENTRY *entry, const WCHAR *src, DWORD len_w) {
    DWORD i;
    DWORD cap_a = (len_w < MAX_DESC) ? len_w : (MAX_DESC - 1u);
    sr_memzero(entry->szDescriptionA, sizeof(entry->szDescriptionA));
    sr_memzero(entry->szDescriptionW, sizeof(entry->szDescriptionW));
    for (i = 0u; i < len_w; i++) {
        entry->szDescriptionW[i] = src[i];
    }
    entry->szDescriptionW[len_w] = 0u;
    entry->dwDescLenW = len_w;
    for (i = 0u; i < cap_a; i++) {
        WCHAR ch = src[i];
        entry->szDescriptionA[i] = (ch <= 0x00FFu) ? (BYTE)ch : (BYTE)'?';
    }
    entry->szDescriptionA[cap_a] = 0u;
    entry->dwDescLenA = cap_a;
    entry->dwFlags |= SR_FLAG_UNICODE;
}

/* ---- Pool helpers ---- */

INTERNAL int32_t sr_find_slot_by_seq(INT64 seq) {
    DWORD i;
    if (seq <= 0) {
        return -1;
    }
    for (i = 0u; i < SR_MAX_RESTORE_POINTS; i++) {
        if (g_pool[i].dwState != SR_SLOT_FREE && g_pool[i].llSequenceNumber == seq) {
            return (int32_t)i;
        }
    }
    return -1;
}

/*
 * Allocate a slot from the static pool. If every slot is occupied, evict
 * the oldest committed (non-active) restore point so FIFO retention holds.
 * Active in-progress restore points are never evicted.
 */
INTERNAL int32_t sr_alloc_slot(void) {
    DWORD i;
    int32_t oldest_idx = -1;
    INT64 oldest_seq = 0;

    for (i = 0u; i < SR_MAX_RESTORE_POINTS; i++) {
        if (g_pool[i].dwState == SR_SLOT_FREE) {
            sr_memzero(&g_pool[i], sizeof(SR_POOL_ENTRY));
            return (int32_t)i;
        }
    }

    for (i = 0u; i < SR_MAX_RESTORE_POINTS; i++) {
        if (g_pool[i].dwState == SR_SLOT_COMMITTED) {
            if (oldest_idx < 0 || g_pool[i].llSequenceNumber < oldest_seq) {
                oldest_idx = (int32_t)i;
                oldest_seq = g_pool[i].llSequenceNumber;
            }
        }
    }

    if (oldest_idx >= 0) {
        sr_memzero(&g_pool[oldest_idx], sizeof(SR_POOL_ENTRY));
        g_total_evicted++;
    }
    return oldest_idx;
}

INTERNAL void sr_fill_metadata(const SR_POOL_ENTRY *entry, SR_RP_METADATA *meta) {
    meta->llSequenceNumber = entry->llSequenceNumber;
    meta->llParentSequence = entry->llParentSequence;
    meta->ullCreationTime = entry->ullCreationTime;
    meta->dwEventType = entry->dwEventType;
    meta->dwRestorePtType = entry->dwRestorePtType;
    meta->dwState = entry->dwState;
    meta->dwFlags = entry->dwFlags;
    meta->dwNestDepth = entry->dwNestDepth;
    meta->dwDescLenA = entry->dwDescLenA;
    meta->dwDescLenW = entry->dwDescLenW;
}

/* ---- Core state machine ---- */

INTERNAL BOOL sr_set_restore_point_common(
    DWORD event_type,
    DWORD rp_type,
    INT64 req_seq,
    const BYTE *desc_a,
    DWORD desc_len_a,
    const WCHAR *desc_w,
    DWORD desc_len_w,
    STATEMGRSTATUS *status
) {
    if (!g_enabled) {
        sr_set_status(status, ERROR_SERVICE_DISABLED, 0);
        return FALSE;
    }

    if (!sr_check_event_type(event_type)) {
        sr_set_status(status, ERROR_INVALID_PARAMETER, 0);
        return FALSE;
    }

    if (!sr_check_rp_type(rp_type)) {
        sr_set_status(status, ERROR_INVALID_PARAMETER, 0);
        return FALSE;
    }

    if (event_type == BEGIN_SYSTEM_CHANGE) {
        int32_t slot;
        INT64 seq;
        SR_POOL_ENTRY *entry;

        if (g_active_depth > 0u) {
            sr_set_status(status, ERROR_INVALID_STATE, 0);
            return FALSE;
        }
        if (g_active_depth >= SR_MAX_NEST_DEPTH) {
            sr_set_status(status, ERROR_OUTOFMEMORY, 0);
            return FALSE;
        }

        slot = sr_alloc_slot();
        if (slot < 0) {
            sr_set_status(status, ERROR_DISK_FULL, 0);
            return FALSE;
        }

        seq = g_next_seq++;
        entry = &g_pool[slot];
        entry->dwState = SR_SLOT_ACTIVE;
        entry->dwFlags = SR_FLAG_NONE;
        entry->llSequenceNumber = seq;
        entry->llParentSequence = 0;
        entry->ullCreationTime = sr_next_timestamp();
        entry->dwEventType = event_type;
        entry->dwRestorePtType = rp_type;
        entry->dwNestDepth = 0u;
        if (desc_w != NULL) {
            sr_copy_desc_w_to_entry(entry, desc_w, desc_len_w);
        } else {
            sr_copy_desc_a_to_entry(entry, desc_a, desc_len_a);
        }

        g_stack[g_active_depth].llSequenceNumber = seq;
        g_stack[g_active_depth].iSlotIndex = slot;
        g_stack[g_active_depth].dwEventType = event_type;
        g_stack[g_active_depth].dwIsNested = 0u;
        g_stack[g_active_depth].dwIsNorp = 0u;
        g_active_depth++;
        g_total_created++;

        sr_set_status(status, ERROR_SUCCESS, seq);
        return TRUE;
    }

    if (event_type == BEGIN_NESTED_SYSTEM_CHANGE) {
        int32_t slot;
        INT64 seq;
        INT64 parent_seq;
        SR_POOL_ENTRY *entry;

        if (g_active_depth >= SR_MAX_NEST_DEPTH) {
            sr_set_status(status, ERROR_OUTOFMEMORY, 0);
            return FALSE;
        }

        slot = sr_alloc_slot();
        if (slot < 0) {
            sr_set_status(status, ERROR_DISK_FULL, 0);
            return FALSE;
        }

        parent_seq = (g_active_depth > 0u) ? g_stack[g_active_depth - 1u].llSequenceNumber : 0;
        seq = g_next_seq++;
        entry = &g_pool[slot];
        entry->dwState = SR_SLOT_ACTIVE;
        entry->dwFlags = SR_FLAG_NESTED;
        entry->llSequenceNumber = seq;
        entry->llParentSequence = parent_seq;
        entry->ullCreationTime = sr_next_timestamp();
        entry->dwEventType = event_type;
        entry->dwRestorePtType = rp_type;
        entry->dwNestDepth = g_active_depth;
        if (desc_w != NULL) {
            sr_copy_desc_w_to_entry(entry, desc_w, desc_len_w);
        } else {
            sr_copy_desc_a_to_entry(entry, desc_a, desc_len_a);
        }

        g_stack[g_active_depth].llSequenceNumber = seq;
        g_stack[g_active_depth].iSlotIndex = slot;
        g_stack[g_active_depth].dwEventType = event_type;
        g_stack[g_active_depth].dwIsNested = 1u;
        g_stack[g_active_depth].dwIsNorp = 0u;
        g_active_depth++;
        g_total_created++;

        sr_set_status(status, ERROR_SUCCESS, seq);
        return TRUE;
    }

    if (event_type == BEGIN_NESTED_SYSTEM_CHANGE_NORP) {
        INT64 seq;

        if (g_active_depth >= SR_MAX_NEST_DEPTH) {
            sr_set_status(status, ERROR_OUTOFMEMORY, 0);
            return FALSE;
        }

        seq = g_next_seq++;
        g_stack[g_active_depth].llSequenceNumber = seq;
        g_stack[g_active_depth].iSlotIndex = -1;
        g_stack[g_active_depth].dwEventType = event_type;
        g_stack[g_active_depth].dwIsNested = 1u;
        g_stack[g_active_depth].dwIsNorp = 1u;
        g_active_depth++;
        g_total_norp_begins++;

        sr_set_status(status, ERROR_SUCCESS, seq);
        return TRUE;
    }

    if (event_type == END_SYSTEM_CHANGE || event_type == END_NESTED_SYSTEM_CHANGE) {
        SR_NEST_FRAME *top;
        SR_POOL_ENTRY *entry;
        DWORD want_nested = (event_type == END_NESTED_SYSTEM_CHANGE) ? 1u : 0u;

        if (g_active_depth == 0u) {
            sr_set_status(status, ERROR_INVALID_PARAMETER, 0);
            return FALSE;
        }

        top = &g_stack[g_active_depth - 1u];
        if (top->dwIsNorp != 0u || top->dwIsNested != want_nested) {
            sr_set_status(status, ERROR_INVALID_STATE, 0);
            return FALSE;
        }

        if (req_seq != top->llSequenceNumber) {
            sr_set_status(status, ERROR_INVALID_PARAMETER, 0);
            return FALSE;
        }

        if (top->iSlotIndex < 0 || (DWORD)top->iSlotIndex >= SR_MAX_RESTORE_POINTS) {
            sr_set_status(status, ERROR_INVALID_STATE, 0);
            return FALSE;
        }

        entry = &g_pool[top->iSlotIndex];
        if (rp_type == CANCELLED_OPERATION) {
            entry->dwFlags |= SR_FLAG_CANCELLED;
            entry->dwState = SR_SLOT_FREE;
            g_total_cancelled++;
        } else {
            entry->dwFlags |= SR_FLAG_ENDED;
            entry->dwState = SR_SLOT_COMMITTED;
            g_total_committed++;
        }

        g_active_depth--;
        sr_set_status(status, ERROR_SUCCESS, top->llSequenceNumber);
        return TRUE;
    }

    if (event_type == END_NESTED_SYSTEM_CHANGE_NORP) {
        SR_NEST_FRAME *top;

        if (g_active_depth == 0u) {
            sr_set_status(status, ERROR_INVALID_PARAMETER, 0);
            return FALSE;
        }

        top = &g_stack[g_active_depth - 1u];
        if (top->dwIsNorp == 0u) {
            sr_set_status(status, ERROR_INVALID_STATE, 0);
            return FALSE;
        }

        if (req_seq != top->llSequenceNumber) {
            sr_set_status(status, ERROR_INVALID_PARAMETER, 0);
            return FALSE;
        }

        if (rp_type == CANCELLED_OPERATION) {
            g_total_cancelled++;
        }
        g_active_depth--;
        sr_set_status(status, ERROR_SUCCESS, top->llSequenceNumber);
        return TRUE;
    }

    sr_set_status(status, ERROR_INVALID_PARAMETER, 0);
    return FALSE;
}

/* ---- Public srclient.dll exports ---- */

WASM_EXPORT BOOL SRSetRestorePointA(
    const RESTOREPOINTINFOA *pRestorePtSpec,
    STATEMGRSTATUS *pSMgrStatus
) {
    DWORD desc_len = 0u;
    DWORD ev;

    if (pSMgrStatus == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_total_failed++;
        return FALSE;
    }
    if (pRestorePtSpec == NULL) {
        sr_set_status(pSMgrStatus, ERROR_INVALID_PARAMETER, 0);
        return FALSE;
    }

    ev = pRestorePtSpec->dwEventType;
    if (ev == BEGIN_SYSTEM_CHANGE ||
        ev == BEGIN_NESTED_SYSTEM_CHANGE ||
        ev == BEGIN_NESTED_SYSTEM_CHANGE_NORP) {
        if (!sr_validate_desc_a(pRestorePtSpec->szDescription, &desc_len)) {
            sr_set_status(pSMgrStatus, ERROR_INVALID_PARAMETER, 0);
            return FALSE;
        }
    }

    return sr_set_restore_point_common(
        ev,
        pRestorePtSpec->dwRestorePtType,
        pRestorePtSpec->llSequenceNumber,
        pRestorePtSpec->szDescription,
        desc_len,
        NULL,
        0u,
        pSMgrStatus
    );
}

WASM_EXPORT BOOL SRSetRestorePointW(
    const RESTOREPOINTINFOW *pRestorePtSpec,
    STATEMGRSTATUS *pSMgrStatus
) {
    DWORD desc_len = 0u;
    DWORD ev;

    if (pSMgrStatus == NULL) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_total_failed++;
        return FALSE;
    }
    if (pRestorePtSpec == NULL) {
        sr_set_status(pSMgrStatus, ERROR_INVALID_PARAMETER, 0);
        return FALSE;
    }

    ev = pRestorePtSpec->dwEventType;
    if (ev == BEGIN_SYSTEM_CHANGE ||
        ev == BEGIN_NESTED_SYSTEM_CHANGE ||
        ev == BEGIN_NESTED_SYSTEM_CHANGE_NORP) {
        if (!sr_validate_desc_w(pRestorePtSpec->szDescription, &desc_len)) {
            sr_set_status(pSMgrStatus, ERROR_INVALID_PARAMETER, 0);
            return FALSE;
        }
    }

    return sr_set_restore_point_common(
        ev,
        pRestorePtSpec->dwRestorePtType,
        pRestorePtSpec->llSequenceNumber,
        NULL,
        0u,
        pRestorePtSpec->szDescription,
        desc_len,
        pSMgrStatus
    );
}

WASM_EXPORT BOOL SRSetRestorePoint(
    const RESTOREPOINTINFOA *pRestorePtSpec,
    STATEMGRSTATUS *pSMgrStatus
) {
    return SRSetRestorePointA(pRestorePtSpec, pSMgrStatus);
}

WASM_EXPORT DWORD SRRemoveRestorePoint(DWORD dwRPNum) {
    int32_t slot;

    if (!g_enabled) {
        g_last_error = ERROR_SERVICE_DISABLED;
        g_total_failed++;
        return ERROR_SERVICE_DISABLED;
    }
    if (dwRPNum == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_total_failed++;
        return ERROR_INVALID_PARAMETER;
    }

    slot = sr_find_slot_by_seq((INT64)dwRPNum);
    if (slot < 0) {
        g_last_error = ERROR_INVALID_PARAMETER;
        g_total_failed++;
        return ERROR_INVALID_PARAMETER;
    }
    if (g_pool[slot].dwState == SR_SLOT_ACTIVE) {
        g_last_error = ERROR_INVALID_STATE;
        g_total_failed++;
        return ERROR_INVALID_STATE;
    }

    sr_memzero(&g_pool[slot], sizeof(SR_POOL_ENTRY));
    g_total_removed++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Metadata pool query, enum, and control exports ---- */

WASM_EXPORT void sr_reset(void) {
    sr_memzero(g_pool, sizeof(g_pool));
    sr_memzero(g_stack, sizeof(g_stack));
    sr_memzero(g_scratch, sizeof(g_scratch));
    g_enabled = TRUE;
    g_next_seq = 1;
    g_active_depth = 0u;
    g_last_error = ERROR_SUCCESS;
    g_current_time = 1u;
    g_total_created = 0u;
    g_total_committed = 0u;
    g_total_cancelled = 0u;
    g_total_removed = 0u;
    g_total_failed = 0u;
    g_total_norp_begins = 0u;
    g_total_evicted = 0u;
}

WASM_EXPORT DWORD sr_set_enabled(DWORD enabled) {
    DWORD prev = g_enabled;
    g_enabled = enabled ? TRUE : FALSE;
    return prev;
}

WASM_EXPORT DWORD sr_get_enabled(void) {
    return g_enabled;
}

WASM_EXPORT void sr_set_timestamp(ULONGLONG ts) {
    g_current_time = ts;
}

WASM_EXPORT ULONGLONG sr_get_timestamp(void) {
    return g_current_time;
}

WASM_EXPORT INT64 sr_get_next_sequence(void) {
    return g_next_seq;
}

WASM_EXPORT DWORD sr_get_active_depth(void) {
    return g_active_depth;
}

WASM_EXPORT INT64 sr_get_active_sequence(DWORD depth) {
    if (depth >= g_active_depth) {
        return 0;
    }
    return g_stack[depth].llSequenceNumber;
}

WASM_EXPORT DWORD sr_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT DWORD sr_get_pool_capacity(void) {
    return SR_MAX_RESTORE_POINTS;
}

WASM_EXPORT DWORD sr_get_count(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < SR_MAX_RESTORE_POINTS; i++) {
        if (g_pool[i].dwState != SR_SLOT_FREE) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD sr_get_committed_count(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < SR_MAX_RESTORE_POINTS; i++) {
        if (g_pool[i].dwState == SR_SLOT_COMMITTED) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD sr_is_valid_event_type(DWORD event_type) {
    return sr_check_event_type(event_type);
}

WASM_EXPORT DWORD sr_is_valid_restore_point_type(DWORD rp_type) {
    return sr_check_rp_type(rp_type);
}

WASM_EXPORT DWORD sr_enum_restore_points(DWORD index, SR_RP_METADATA *out_meta) {
    DWORD i;
    DWORD seen = 0u;

    if (out_meta == NULL) {
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < SR_MAX_RESTORE_POINTS; i++) {
        if (g_pool[i].dwState != SR_SLOT_FREE) {
            if (seen == index) {
                sr_fill_metadata(&g_pool[i], out_meta);
                return ERROR_SUCCESS;
            }
            seen++;
        }
    }

    return ERROR_NO_MORE_ITEMS;
}

WASM_EXPORT DWORD sr_query_restore_point(DWORD seq, SR_RP_METADATA *out_meta) {
    int32_t slot;

    if (out_meta == NULL || seq == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    slot = sr_find_slot_by_seq((INT64)seq);
    if (slot < 0) {
        return ERROR_NOT_FOUND;
    }

    sr_fill_metadata(&g_pool[slot], out_meta);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD sr_get_description_a(
    DWORD seq,
    BYTE *out_buf,
    DWORD buf_len,
    DWORD *out_len
) {
    int32_t slot;
    DWORD need;

    if (seq == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    slot = sr_find_slot_by_seq((INT64)seq);
    if (slot < 0) {
        return ERROR_NOT_FOUND;
    }

    need = g_pool[slot].dwDescLenA + 1u;
    if (out_len != NULL) {
        *out_len = g_pool[slot].dwDescLenA;
    }
    if (out_buf == NULL || buf_len < need) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    sr_memcpy(out_buf, g_pool[slot].szDescriptionA, need);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD sr_get_description_w(
    DWORD seq,
    WCHAR *out_buf,
    DWORD buf_chars,
    DWORD *out_chars
) {
    int32_t slot;
    DWORD need;

    if (seq == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    slot = sr_find_slot_by_seq((INT64)seq);
    if (slot < 0) {
        return ERROR_NOT_FOUND;
    }

    need = g_pool[slot].dwDescLenW + 1u;
    if (out_chars != NULL) {
        *out_chars = g_pool[slot].dwDescLenW;
    }
    if (out_buf == NULL || buf_chars < need) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    sr_memcpy(out_buf, g_pool[slot].szDescriptionW, (size_t)need * sizeof(WCHAR));
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD sr_get_stats(SR_STATS *out_stats) {
    if (out_stats == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    out_stats->dwEnabled = g_enabled;
    out_stats->dwActiveDepth = g_active_depth;
    out_stats->dwPoolUsed = sr_get_count();
    out_stats->dwPoolCommitted = sr_get_committed_count();
    out_stats->dwPoolCapacity = SR_MAX_RESTORE_POINTS;
    out_stats->dwLastError = g_last_error;
    out_stats->dwTotalCreated = g_total_created;
    out_stats->dwTotalCommitted = g_total_committed;
    out_stats->dwTotalCancelled = g_total_cancelled;
    out_stats->dwTotalRemoved = g_total_removed;
    out_stats->dwTotalFailed = g_total_failed;
    out_stats->dwTotalNorpBegins = g_total_norp_begins;
    out_stats->dwTotalEvicted = g_total_evicted;
    out_stats->llNextSequence = g_next_seq;
    return ERROR_SUCCESS;
}

WASM_EXPORT BYTE *sr_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD sr_get_scratch_size(void) {
    return SR_SCRATCH_SIZE;
}
