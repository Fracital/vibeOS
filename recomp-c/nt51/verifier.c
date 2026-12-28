/*
 * NT 5.1 (Windows XP) Driver Verifier Core
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/verifier/vfsettings.h, vfsettings.c, visettings.h:
 *       VERIFIER_OPTION enum, VERIFIER_VALUE enum, OPTION_SIZE,
 *       VfSettingsInit, VfSettingsIsOptionEnabled, VfSettingsSetOption,
 *       VfSettingsGetValue, VfSettingsSetValue, VfSettingsGetSnapshotSize,
 *       VfSettingsCreateSnapshot
 *   - base/ntos/verifier/vfdeadlock.h, vfdeadlock.c:
 *       VI_DEADLOCK_RESOURCE_TYPE, VI_DEADLOCK_FLAG_*, VI_DEADLOCK_ISSUE_*,
 *       VI_DEADLOCK_MAXIMUM_DEGREE, VI_DEADLOCK_MAXIMUM_SEARCH,
 *       VfDeadlockInitializeResource, VfDeadlockAcquireResource,
 *       VfDeadlockReleaseResource, ViDeadlockAnalyze (DFS cycle check with
 *       sequence-number stamping, depth limit, and search limit)
 *   - base/ntos/mm/specpool.c:
 *       SPECIAL_POOL_DETECTED_MEMORY_CORRUPTION (0xC1), overrun/underrun
 *       guard placement (MmSpecialPoolCatchOverruns), slop pattern byte
 *       (tick | 0x01), underrun (0x23) and overrun (0x24) verification
 *   - base/ntos/mm/verifier.c:
 *       MmVerifierData counters, tracked pool allocation/free/leak table,
 *       IRQL level checks (PASSIVE_LEVEL/APC_LEVEL/DISPATCH_LEVEL),
 *       ViInjectResourceFailure fault-injection counter/probability/burst gate
 *   - base/ntos/verifier/vfrandom.c, vfbugcheck.h, vfdef.h, vfpragma.h:
 *       Verifier PRNG state and bugcheck violation recording
 *   - public/ddk/inc/ntddk.h, public/sdk/inc/ntexapi.h:
 *       DRIVER_VERIFIER_* flag definitions (0x0001..0x0080)
 *   - public/sdk/inc/bugcodes.h:
 *       SPECIAL_POOL_DETECTED_MEMORY_CORRUPTION (0xC1),
 *       DRIVER_VERIFIER_DETECTED_VIOLATION (0xC4),
 *       DRIVER_VERIFIER_IOMANAGER_VIOLATION (0xC9),
 *       DRIVER_VERIFIER_DMA_VIOLATION (0xE6)
 *
 * Zero imports, static pools, plain ASCII only.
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

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)

/* ---- Bugcheck codes (public/sdk/inc/bugcodes.h) ---- */

#define SPECIAL_POOL_DETECTED_MEMORY_CORRUPTION 0x000000C1u
#define DRIVER_VERIFIER_DETECTED_VIOLATION      0x000000C4u
#define DRIVER_VERIFIER_IOMANAGER_VIOLATION     0x000000C9u
#define DRIVER_VERIFIER_DMA_VIOLATION           0x000000E6u

/* Special pool subcodes (base/ntos/mm/specpool.c) */
#define SP_SUBCODE_BAD_FREE_ADDR                0x20u
#define SP_SUBCODE_TAG_MISMATCH                 0x21u
#define SP_SUBCODE_CORRUPT_HEADER               0x22u
#define SP_SUBCODE_UNDERRUN                     0x23u
#define SP_SUBCODE_OVERRUN                      0x24u

/* Driver Verifier violation subcodes (base/ntos/mm/verifier.c) */
#define VF_SUBCODE_POOL_LEAK                    0x62u
#define VF_SUBCODE_IRQL_PAGED_POOL_ALLOC        0xC0u
#define VF_SUBCODE_IRQL_NONPAGED_POOL_ALLOC     0xC1u
#define VF_SUBCODE_IRQL_PAGED_ACCESS            0xC2u
#define VF_SUBCODE_IRQL_RAISE_LOWER             0xD0u

/* ---- DRIVER_VERIFIER_* flags (ntddk.h, ntexapi.h) ---- */

#define DRIVER_VERIFIER_SPECIAL_POOLING             0x0001u
#define DRIVER_VERIFIER_FORCE_IRQL_CHECKING         0x0002u
#define DRIVER_VERIFIER_INJECT_ALLOCATION_FAILURES  0x0004u
#define DRIVER_VERIFIER_TRACK_POOL_ALLOCATIONS      0x0008u
#define DRIVER_VERIFIER_IO_CHECKING                 0x0010u
#define DRIVER_VERIFIER_DEADLOCK_DETECTION          0x0020u
#define DRIVER_VERIFIER_ENHANCED_IO_CHECKING        0x0040u
#define DRIVER_VERIFIER_DMA_VERIFIER                0x0080u
#define DRIVER_VERIFIER_HARDWARE_VERIFICATION       0x0100u
#define DRIVER_VERIFIER_SYSTEM_BIOS_VERIFICATION    0x0200u

/* ---- IRQL levels ---- */

#define PASSIVE_LEVEL   0u
#define APC_LEVEL       1u
#define DISPATCH_LEVEL  2u
#define HIGH_LEVEL      31u

/* ---- VERIFIER_OPTION (base/ntos/verifier/vfsettings.h) ---- */

#define VERIFIER_OPTION_TRACK_IRPS                   1u
#define VERIFIER_OPTION_MONITOR_IRP_ALLOCS           2u
#define VERIFIER_OPTION_POLICE_IRPS                  3u
#define VERIFIER_OPTION_MONITOR_MAJORS               4u
#define VERIFIER_OPTION_SEEDSTACK                    5u
#define VERIFIER_OPTION_RELATION_IGNORANCE_TEST      6u
#define VERIFIER_OPTION_FLAG_UNNECCESSARY_COPIES     7u
#define VERIFIER_OPTION_SEND_BOGUS_WMI_IRPS          8u
#define VERIFIER_OPTION_SEND_BOGUS_POWER_IRPS        9u
#define VERIFIER_OPTION_MONITOR_PENDING_IO          10u
#define VERIFIER_OPTION_FORCE_PENDING               11u
#define VERIFIER_OPTION_ROTATE_STATUS               12u
#define VERIFIER_OPTION_CONSUME_ALWAYS              13u
#define VERIFIER_OPTION_SMASH_SRBS                  14u
#define VERIFIER_OPTION_SURROGATE_IRPS              15u
#define VERIFIER_OPTION_BUFFER_DIRECT_IO            16u
#define VERIFIER_OPTION_DEFER_COMPLETION            17u
#define VERIFIER_OPTION_COMPLETE_AT_PASSIVE         18u
#define VERIFIER_OPTION_COMPLETE_AT_DISPATCH        19u
#define VERIFIER_OPTION_VERIFY_CANCEL_LOGIC         20u
#define VERIFIER_OPTION_RANDOMLY_CANCEL_IRPS        21u
#define VERIFIER_OPTION_INSERT_WDM_FILTERS          22u
#define VERIFIER_OPTION_PROTECT_RESERVED_IRPS       23u
#define VERIFIER_OPTION_VERIFY_DO_FLAGS             24u
#define VERIFIER_OPTION_TEST_TARGET_REFCOUNT        25u
#define VERIFIER_OPTION_DETECT_DEADLOCKS            26u
#define VERIFIER_OPTION_VERIFY_DMA                  27u
#define VERIFIER_OPTION_DOUBLE_BUFFER_DMA           28u
#define VERIFIER_OPTION_VERIFY_PERFORMANCE_COUNTER  29u
#define VERIFIER_OPTION_EXTENDED_REQUIRED_IRPS      30u
#define VERIFIER_OPTION_SCRAMBLE_RELATIONS          31u
#define VERIFIER_OPTION_MONITOR_REMOVES             32u
#define VERIFIER_OPTION_EXAMINE_RELATION_PDOS       33u
#define VERIFIER_OPTION_HARDWARE_VERIFICATION       34u
#define VERIFIER_OPTION_SYSTEM_BIOS_VERIFICATION    35u
#define VERIFIER_OPTION_MAX                         36u

/* Rounded up to nearest ULONG (visettings.h) */
#define OPTION_WORDS ((VERIFIER_OPTION_MAX + 31u) / 32u)
#define OPTION_SIZE  (OPTION_WORDS * (ULONG)sizeof(ULONG))

/* ---- VERIFIER_VALUE (base/ntos/verifier/vfsettings.h) ---- */

#define VERIFIER_VALUE_IRP_DEFERRAL_TIME        1u
#define VERIFIER_VALUE_LOW_RESOURCE_PERCENTAGE  2u
#define VERIFIER_VALUE_MAX                      3u

/* ---- Deadlock verifier constants (base/ntos/verifier/vfdeadlock.c) ---- */

#define VI_DEADLOCK_TYPE_UNKNOWN            0u
#define VI_DEADLOCK_TYPE_MUTEX              1u
#define VI_DEADLOCK_TYPE_FAST_MUTEX         2u
#define VI_DEADLOCK_TYPE_FAST_MUTEX_UNSAFE  3u
#define VI_DEADLOCK_TYPE_SPIN_LOCK          4u
#define VI_DEADLOCK_TYPE_QUEUED_SPIN_LOCK   5u
#define VI_DEADLOCK_TYPE_MAX                6u

#define VI_DEADLOCK_FLAG_RECURSIVE_ACQUISITION_OK   0x0001u
#define VI_DEADLOCK_FLAG_NO_INITIALIZATION_FUNCTION 0x0002u
#define VI_DEADLOCK_FLAG_REVERSE_RELEASE_OK         0x0004u
#define VI_DEADLOCK_FLAG_REINITIALIZE_OK            0x0008u

#define VI_DEADLOCK_ISSUE_OK                      0u
#define VI_DEADLOCK_ISSUE_SELF_DEADLOCK           0x1000u
#define VI_DEADLOCK_ISSUE_DEADLOCK_DETECTED       0x1001u
#define VI_DEADLOCK_ISSUE_UNINITIALIZED_RESOURCE  0x1002u
#define VI_DEADLOCK_ISSUE_UNEXPECTED_RELEASE      0x1003u
#define VI_DEADLOCK_ISSUE_UNEXPECTED_THREAD       0x1004u
#define VI_DEADLOCK_ISSUE_MULTIPLE_INITIALIZATION 0x1005u
#define VI_DEADLOCK_ISSUE_THREAD_HOLDS_RESOURCES  0x1006u
#define VI_DEADLOCK_ISSUE_UNACQUIRED_RESOURCE     0x1007u

#define VI_DEADLOCK_MAXIMUM_DEGREE 4u
#define VI_DEADLOCK_MAXIMUM_SEARCH 1000u

/* Static pool capacities */
#define MAX_POOL_ALLOCS      128u
#define SP_GUARD_BYTES       16u
#define SP_DATA_SLOTS        64u
#define SP_MAX_PAYLOAD       256u
#define DL_MAX_RESOURCES     64u
#define DL_MAX_THREADS       16u
#define DL_MAX_HELD          16u
#define DL_MAX_EDGES         256u

/* ---- Internal state structures ---- */

typedef struct {
    ULONG Options[OPTION_WORDS];
    ULONG Values[VERIFIER_VALUE_MAX];
} VF_SETTINGS;

typedef struct {
    ULONG BugCheckCode;
    ULONG P1;
    ULONG P2;
    ULONG P3;
    ULONG P4;
    ULONG TotalViolations;
} VF_VIOLATION_STATE;

typedef struct {
    ULONG Active;
    ULONG Handle;       /* non-zero synthetic pointer / address */
    ULONG Tag;
    ULONG Size;
    ULONG IsPaged;
    ULONG Caller;
    ULONG IsSpecial;
    LONG  SpecialSlot;  /* -1 if not backed by special pool guard buffer */
    BYTE  GuardByte;
    BYTE  CatchOverruns;
    USHORT Reserved;
} VF_POOL_ENTRY;

typedef struct {
    BYTE InUse;
    BYTE CatchOverruns;
    BYTE GuardByte;
    BYTE Pad;
    ULONG ReqSize;
    BYTE HeadGuard[SP_GUARD_BYTES];
    BYTE Payload[SP_MAX_PAYLOAD];
    BYTE TailGuard[SP_GUARD_BYTES];
} VF_SPECIAL_BLOCK;

typedef struct {
    ULONG Active;
    ULONG ResourceId;
    ULONG Type;
    ULONG OwnerThread;
    ULONG RecursionCount;
    ULONG AcquireCount;
    ULONG ReleaseCount;
} VF_DL_RESOURCE;

typedef struct {
    ULONG Active;
    ULONG FromRes;
    ULONG ToRes;
    ULONG HitCount;
} VF_DL_EDGE;

typedef struct {
    ULONG Active;
    ULONG ThreadId;
    ULONG HeldCount;
    ULONG Held[DL_MAX_HELD];
} VF_DL_THREAD;

/* ---- Global static state ---- */

static ULONG g_MmFlags = 0;
static VF_SETTINGS g_Settings;
static VF_SETTINGS g_Snapshot;
static VF_VIOLATION_STATE g_Violation;

/* Pool tracking state (MmVerifierData mirror) */
static VF_POOL_ENTRY g_PoolTable[MAX_POOL_ALLOCS];
static VF_SPECIAL_BLOCK g_SpecialBlocks[SP_DATA_SLOTS];
static ULONG g_NextPoolHandle = 0x81000000u;
static ULONG g_CurrentPagedBytes = 0;
static ULONG g_CurrentNonPagedBytes = 0;
static ULONG g_PeakPagedBytes = 0;
static ULONG g_PeakNonPagedBytes = 0;
static ULONG g_CurrentPagedAllocs = 0;
static ULONG g_CurrentNonPagedAllocs = 0;
static ULONG g_PeakPagedAllocs = 0;
static ULONG g_PeakNonPagedAllocs = 0;
static ULONG g_TotalAllocs = 0;
static ULONG g_TotalFrees = 0;
static ULONG g_NoTagAllocs = 0;
static ULONG g_SpecialPoolHits = 0;
static ULONG g_SpecialPoolCorruptions = 0;
static ULONG g_PoolLeaksDetected = 0;
static BYTE  g_CatchOverrunsDefault = 1u;

/* IRQL state */
static BYTE  g_CurrentIrql = PASSIVE_LEVEL;
static ULONG g_IrqlChecks = 0;
static ULONG g_IrqlViolations = 0;

/* Fault injection state */
static ULONG g_FaultEnabled = 0;
static ULONG g_FaultCounter = 0;
static ULONG g_FaultPeriod = 0;
static ULONG g_FaultPct = 0;
static ULONG g_FaultBurstRemaining = 0;
static ULONG g_FaultBurstEvery = 0;
static ULONG g_FaultBurstLen = 0;
static ULONG g_FaultSeed = 0x5A17C3E1u;
static ULONG g_FaultInjectedCount = 0;
static ULONG g_FaultBurstInjectedCount = 0;

/* Deadlock verifier state */
static const ULONG g_DlTypeFlags[VI_DEADLOCK_TYPE_MAX] = {
    0u,
    VI_DEADLOCK_FLAG_RECURSIVE_ACQUISITION_OK,
    VI_DEADLOCK_FLAG_NO_INITIALIZATION_FUNCTION,
    VI_DEADLOCK_FLAG_NO_INITIALIZATION_FUNCTION | VI_DEADLOCK_FLAG_REVERSE_RELEASE_OK,
    VI_DEADLOCK_FLAG_REVERSE_RELEASE_OK | VI_DEADLOCK_FLAG_REINITIALIZE_OK,
    VI_DEADLOCK_FLAG_NO_INITIALIZATION_FUNCTION
};

static VF_DL_RESOURCE g_DlResources[DL_MAX_RESOURCES];
static VF_DL_EDGE g_DlEdges[DL_MAX_EDGES];
static VF_DL_THREAD g_DlThreads[DL_MAX_THREADS];
static ULONG g_DlVisitedStamp[DL_MAX_RESOURCES];
static ULONG g_DlSequence = 0;
static ULONG g_DlRecursionLimit = VI_DEADLOCK_MAXIMUM_DEGREE;
static ULONG g_DlSearchLimit = VI_DEADLOCK_MAXIMUM_SEARCH;
static ULONG g_DlNodesSearched = 0;
static ULONG g_DlDepthLimitHits = 0;
static ULONG g_DlSearchLimitHits = 0;
static ULONG g_DlDeadlocksDetected = 0;
static ULONG g_DlLastIssue = VI_DEADLOCK_ISSUE_OK;
static ULONG g_DlCyclePath[DL_MAX_RESOURCES];
static ULONG g_DlCycleLen = 0;

/* ---- Internal helpers (no libc) ---- */

static void vf_zero(void *ptr, ULONG bytes) {
    BYTE *p = (BYTE *)ptr;
    ULONG i;
    for (i = 0; i < bytes; i++) {
        p[i] = 0u;
    }
}

static void vf_copy(void *dst, const void *src, ULONG bytes) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    for (i = 0; i < bytes; i++) {
        d[i] = s[i];
    }
}

static void vf_record_violation(ULONG code, ULONG p1, ULONG p2, ULONG p3, ULONG p4) {
    g_Violation.BugCheckCode = code;
    g_Violation.P1 = p1;
    g_Violation.P2 = p2;
    g_Violation.P3 = p3;
    g_Violation.P4 = p4;
    g_Violation.TotalViolations += 1u;
}

static ULONG vf_next_rand(void) {
    /* xorshift32 PRNG replacing vfrandom.c KeQueryPerformanceCounter dependency */
    ULONG x = g_FaultSeed;
    if (x == 0u) {
        x = 0x5A17C3E1u;
    }
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    g_FaultSeed = x;
    return x;
}

/* ---- Settings exports (vfsettings.c) ---- */

WASM_EXPORT
void vf_settings_init(ULONG mm_flags) {
    ULONG i;

    g_MmFlags = mm_flags;
    vf_zero(&g_Settings, (ULONG)sizeof(g_Settings));
    vf_zero(&g_Snapshot, (ULONG)sizeof(g_Snapshot));
    vf_zero(&g_Violation, (ULONG)sizeof(g_Violation));

    /* Default IRP deferral time = 10 * 300 (vfsettings.c) */
    g_Settings.Values[VERIFIER_VALUE_IRP_DEFERRAL_TIME] = 3000u;
    g_Settings.Values[VERIFIER_VALUE_LOW_RESOURCE_PERCENTAGE] = 0u;

    /* Clear pool tracking */
    vf_zero(g_PoolTable, (ULONG)sizeof(g_PoolTable));
    vf_zero(g_SpecialBlocks, (ULONG)sizeof(g_SpecialBlocks));
    g_NextPoolHandle = 0x81000000u;
    g_CurrentPagedBytes = 0u;
    g_CurrentNonPagedBytes = 0u;
    g_PeakPagedBytes = 0u;
    g_PeakNonPagedBytes = 0u;
    g_CurrentPagedAllocs = 0u;
    g_CurrentNonPagedAllocs = 0u;
    g_PeakPagedAllocs = 0u;
    g_PeakNonPagedAllocs = 0u;
    g_TotalAllocs = 0u;
    g_TotalFrees = 0u;
    g_NoTagAllocs = 0u;
    g_SpecialPoolHits = 0u;
    g_SpecialPoolCorruptions = 0u;
    g_PoolLeaksDetected = 0u;
    g_CatchOverrunsDefault = 1u;

    /* Reset IRQL */
    g_CurrentIrql = PASSIVE_LEVEL;
    g_IrqlChecks = 0u;
    g_IrqlViolations = 0u;

    /* Reset fault injection */
    g_FaultEnabled = (mm_flags & DRIVER_VERIFIER_INJECT_ALLOCATION_FAILURES) ? 1u : 0u;
    g_FaultCounter = 0u;
    g_FaultPeriod = 0u;
    g_FaultPct = 0u;
    g_FaultBurstRemaining = 0u;
    g_FaultBurstEvery = 0u;
    g_FaultBurstLen = 0u;
    g_FaultSeed = 0x5A17C3E1u;
    g_FaultInjectedCount = 0u;
    g_FaultBurstInjectedCount = 0u;

    /* Reset deadlock graph */
    vf_zero(g_DlResources, (ULONG)sizeof(g_DlResources));
    vf_zero(g_DlEdges, (ULONG)sizeof(g_DlEdges));
    vf_zero(g_DlThreads, (ULONG)sizeof(g_DlThreads));
    for (i = 0; i < DL_MAX_RESOURCES; i++) {
        g_DlVisitedStamp[i] = 0u;
        g_DlCyclePath[i] = 0u;
    }
    g_DlSequence = 0u;
    g_DlRecursionLimit = VI_DEADLOCK_MAXIMUM_DEGREE;
    g_DlSearchLimit = VI_DEADLOCK_MAXIMUM_SEARCH;
    g_DlNodesSearched = 0u;
    g_DlDepthLimitHits = 0u;
    g_DlSearchLimitHits = 0u;
    g_DlDeadlocksDetected = 0u;
    g_DlLastIssue = VI_DEADLOCK_ISSUE_OK;
    g_DlCycleLen = 0u;

    /* Mirror VfSettingsInit option expansion */
    if (mm_flags & DRIVER_VERIFIER_IO_CHECKING) {
        g_Settings.Options[VERIFIER_OPTION_EXAMINE_RELATION_PDOS / 32u] |= (1u << (VERIFIER_OPTION_EXAMINE_RELATION_PDOS % 32u));
        g_Settings.Options[VERIFIER_OPTION_TRACK_IRPS / 32u] |= (1u << (VERIFIER_OPTION_TRACK_IRPS % 32u));
        g_Settings.Options[VERIFIER_OPTION_MONITOR_IRP_ALLOCS / 32u] |= (1u << (VERIFIER_OPTION_MONITOR_IRP_ALLOCS % 32u));
        g_Settings.Options[VERIFIER_OPTION_POLICE_IRPS / 32u] |= (1u << (VERIFIER_OPTION_POLICE_IRPS % 32u));
        g_Settings.Options[VERIFIER_OPTION_MONITOR_MAJORS / 32u] |= (1u << (VERIFIER_OPTION_MONITOR_MAJORS % 32u));

        if (mm_flags & DRIVER_VERIFIER_ENHANCED_IO_CHECKING) {
            static const BYTE enh_opts[] = {
                VERIFIER_OPTION_INSERT_WDM_FILTERS,
                VERIFIER_OPTION_MONITOR_PENDING_IO,
                VERIFIER_OPTION_SEEDSTACK,
                VERIFIER_OPTION_ROTATE_STATUS,
                VERIFIER_OPTION_SCRAMBLE_RELATIONS,
                VERIFIER_OPTION_CONSUME_ALWAYS,
                VERIFIER_OPTION_MONITOR_REMOVES,
                VERIFIER_OPTION_SEND_BOGUS_WMI_IRPS,
                VERIFIER_OPTION_SEND_BOGUS_POWER_IRPS,
                VERIFIER_OPTION_RELATION_IGNORANCE_TEST
            };
            for (i = 0; i < (ULONG)sizeof(enh_opts); i++) {
                ULONG opt = (ULONG)enh_opts[i];
                g_Settings.Options[opt / 32u] |= (1u << (opt % 32u));
            }
        }
    }

    if (mm_flags & DRIVER_VERIFIER_DEADLOCK_DETECTION) {
        g_Settings.Options[VERIFIER_OPTION_DETECT_DEADLOCKS / 32u] |= (1u << (VERIFIER_OPTION_DETECT_DEADLOCKS % 32u));
    }

    if (mm_flags & DRIVER_VERIFIER_DMA_VERIFIER) {
        g_Settings.Options[VERIFIER_OPTION_VERIFY_DMA / 32u] |= (1u << (VERIFIER_OPTION_VERIFY_DMA % 32u));
        g_Settings.Options[VERIFIER_OPTION_DOUBLE_BUFFER_DMA / 32u] |= (1u << (VERIFIER_OPTION_DOUBLE_BUFFER_DMA % 32u));
    }

    if (mm_flags & DRIVER_VERIFIER_HARDWARE_VERIFICATION) {
        g_Settings.Options[VERIFIER_OPTION_HARDWARE_VERIFICATION / 32u] |= (1u << (VERIFIER_OPTION_HARDWARE_VERIFICATION % 32u));
    }

    if (mm_flags & DRIVER_VERIFIER_SYSTEM_BIOS_VERIFICATION) {
        g_Settings.Options[VERIFIER_OPTION_SYSTEM_BIOS_VERIFICATION / 32u] |= (1u << (VERIFIER_OPTION_SYSTEM_BIOS_VERIFICATION % 32u));
    }
}

WASM_EXPORT
ULONG vf_settings_get_flags(void) {
    return g_MmFlags;
}

WASM_EXPORT
ULONG vf_settings_enable_flags(ULONG flags) {
    g_MmFlags |= flags;
    if (flags & DRIVER_VERIFIER_INJECT_ALLOCATION_FAILURES) {
        g_FaultEnabled = 1u;
    }
    if (flags & DRIVER_VERIFIER_DEADLOCK_DETECTION) {
        g_Settings.Options[VERIFIER_OPTION_DETECT_DEADLOCKS / 32u] |= (1u << (VERIFIER_OPTION_DETECT_DEADLOCKS % 32u));
    }
    return g_MmFlags;
}

WASM_EXPORT
ULONG vf_settings_disable_flags(ULONG flags) {
    g_MmFlags &= ~flags;
    if ((g_MmFlags & DRIVER_VERIFIER_INJECT_ALLOCATION_FAILURES) == 0u) {
        g_FaultEnabled = 0u;
    }
    if ((g_MmFlags & DRIVER_VERIFIER_DEADLOCK_DETECTION) == 0u) {
        g_Settings.Options[VERIFIER_OPTION_DETECT_DEADLOCKS / 32u] &= ~(1u << (VERIFIER_OPTION_DETECT_DEADLOCKS % 32u));
    }
    return g_MmFlags;
}

WASM_EXPORT
ULONG vf_settings_get_snapshot_size(void) {
    return OPTION_SIZE + (ULONG)sizeof(ULONG) * VERIFIER_VALUE_MAX;
}

WASM_EXPORT
void vf_settings_create_snapshot(void) {
    vf_copy(&g_Snapshot, &g_Settings, (ULONG)sizeof(VF_SETTINGS));
}

WASM_EXPORT
BYTE vf_settings_is_option_enabled(ULONG option) {
    ULONG idx;
    ULONG mask;
    if (option == 0u || option >= VERIFIER_OPTION_MAX) {
        return FALSE;
    }
    idx = option / 32u;
    mask = 1u << (option % 32u);
    return (g_Settings.Options[idx] & mask) ? TRUE : FALSE;
}

WASM_EXPORT
void vf_settings_set_option(ULONG option, BYTE setting) {
    ULONG idx;
    ULONG mask;
    if (option == 0u || option >= VERIFIER_OPTION_MAX) {
        return;
    }
    idx = option / 32u;
    mask = 1u << (option % 32u);
    if (setting) {
        g_Settings.Options[idx] |= mask;
    } else {
        g_Settings.Options[idx] &= ~mask;
    }
}

WASM_EXPORT
ULONG vf_settings_get_value(ULONG value_id) {
    if (value_id == 0u || value_id >= VERIFIER_VALUE_MAX) {
        return 0u;
    }
    return g_Settings.Values[value_id];
}

WASM_EXPORT
void vf_settings_set_value(ULONG value_id, ULONG value) {
    if (value_id == 0u || value_id >= VERIFIER_VALUE_MAX) {
        return;
    }
    g_Settings.Values[value_id] = value;
    if (value_id == VERIFIER_VALUE_LOW_RESOURCE_PERCENTAGE) {
        g_FaultPct = (value > 100u) ? 100u : value;
    }
}

WASM_EXPORT
BYTE vf_settings_snapshot_is_option_enabled(ULONG option) {
    ULONG idx;
    ULONG mask;
    if (option == 0u || option >= VERIFIER_OPTION_MAX) {
        return FALSE;
    }
    idx = option / 32u;
    mask = 1u << (option % 32u);
    return (g_Snapshot.Options[idx] & mask) ? TRUE : FALSE;
}

/* ---- Violation / Bugcheck query exports ---- */

WASM_EXPORT
ULONG vf_violation_count(void) {
    return g_Violation.TotalViolations;
}

WASM_EXPORT
ULONG vf_last_bugcheck_code(void) {
    return g_Violation.BugCheckCode;
}

WASM_EXPORT
ULONG vf_last_bugcheck_param(ULONG index) {
    switch (index) {
        case 1u: return g_Violation.P1;
        case 2u: return g_Violation.P2;
        case 3u: return g_Violation.P3;
        case 4u: return g_Violation.P4;
        default: return 0u;
    }
}

WASM_EXPORT
void vf_violation_clear(void) {
    vf_zero(&g_Violation, (ULONG)sizeof(g_Violation));
}

/* ---- Special Pool & Pool Tracking (mm/specpool.c, mm/verifier.c) ---- */

static LONG vf_find_pool_entry(ULONG handle) {
    ULONG i;
    for (i = 0; i < MAX_POOL_ALLOCS; i++) {
        if (g_PoolTable[i].Active && g_PoolTable[i].Handle == handle) {
            return (LONG)i;
        }
    }
    return -1;
}

static LONG vf_alloc_special_slot(ULONG req_size, BYTE guard_byte, BYTE catch_overruns) {
    ULONG i;
    ULONG j;
    BYTE pat;

    if (req_size > SP_MAX_PAYLOAD) {
        return -1;
    }

    for (i = 0; i < SP_DATA_SLOTS; i++) {
        if (!g_SpecialBlocks[i].InUse) {
            /* NT5.1 specpool.c sets BlockSize = (UCHAR)(CurrentTime.LowPart | 0x1) */
            pat = (BYTE)(guard_byte | 0x01u);
            g_SpecialBlocks[i].InUse = 1u;
            g_SpecialBlocks[i].CatchOverruns = catch_overruns ? 1u : 0u;
            g_SpecialBlocks[i].GuardByte = pat;
            g_SpecialBlocks[i].ReqSize = req_size;
            for (j = 0; j < SP_GUARD_BYTES; j++) {
                g_SpecialBlocks[i].HeadGuard[j] = pat;
                g_SpecialBlocks[i].TailGuard[j] = pat;
            }
            for (j = 0; j < req_size; j++) {
                g_SpecialBlocks[i].Payload[j] = pat;
            }
            return (LONG)i;
        }
    }
    return -1;
}

static ULONG vf_check_special_guards(LONG slot, ULONG handle) {
    ULONG j;
    VF_SPECIAL_BLOCK *blk;
    BYTE pat;

    if (slot < 0 || (ULONG)slot >= SP_DATA_SLOTS) {
        return 0u;
    }
    blk = &g_SpecialBlocks[slot];
    if (!blk->InUse) {
        return SP_SUBCODE_BAD_FREE_ADDR;
    }
    pat = blk->GuardByte;

    /* Underrun check (specpool.c subcode 0x23) */
    for (j = 0; j < SP_GUARD_BYTES; j++) {
        if (blk->HeadGuard[j] != pat) {
            g_SpecialPoolCorruptions += 1u;
            vf_record_violation(SPECIAL_POOL_DETECTED_MEMORY_CORRUPTION, handle, j, blk->ReqSize, SP_SUBCODE_UNDERRUN);
            return SP_SUBCODE_UNDERRUN;
        }
    }

    /* Overrun check (specpool.c subcode 0x24) */
    for (j = 0; j < SP_GUARD_BYTES; j++) {
        if (blk->TailGuard[j] != pat) {
            g_SpecialPoolCorruptions += 1u;
            vf_record_violation(SPECIAL_POOL_DETECTED_MEMORY_CORRUPTION, handle, j, blk->ReqSize, SP_SUBCODE_OVERRUN);
            return SP_SUBCODE_OVERRUN;
        }
    }
    return 0u;
}

WASM_EXPORT
void vf_pool_set_catch_overruns(BYTE catch_overruns) {
    g_CatchOverrunsDefault = catch_overruns ? 1u : 0u;
}

WASM_EXPORT
ULONG vf_pool_alloc(ULONG size, ULONG tag, BYTE is_paged, ULONG caller, BYTE guard_seed) {
    ULONG i;
    ULONG handle;
    LONG special_slot = -1;
    BYTE pat = (BYTE)(guard_seed | 0x01u);

    if (size == 0u) {
        return 0u;
    }

    /* IRQL check mirroring base/ntos/mm/verifier.c */
    if (g_MmFlags & DRIVER_VERIFIER_FORCE_IRQL_CHECKING) {
        g_IrqlChecks += 1u;
        if (is_paged && g_CurrentIrql > APC_LEVEL) {
            g_IrqlViolations += 1u;
            vf_record_violation(DRIVER_VERIFIER_DETECTED_VIOLATION, VF_SUBCODE_IRQL_PAGED_POOL_ALLOC, g_CurrentIrql, size, tag);
            return 0u;
        }
        if (!is_paged && g_CurrentIrql > DISPATCH_LEVEL) {
            g_IrqlViolations += 1u;
            vf_record_violation(DRIVER_VERIFIER_DETECTED_VIOLATION, VF_SUBCODE_IRQL_NONPAGED_POOL_ALLOC, g_CurrentIrql, size, tag);
            return 0u;
        }
    }

    /* Optional fault injection gate */
    if (g_FaultEnabled && g_FaultPeriod > 0u) {
        g_FaultCounter += 1u;
        if ((g_FaultCounter % g_FaultPeriod) == 0u) {
            g_FaultInjectedCount += 1u;
            return 0u;
        }
    }

    if (tag == 0u) {
        g_NoTagAllocs += 1u;
    }

    for (i = 0; i < MAX_POOL_ALLOCS; i++) {
        if (!g_PoolTable[i].Active) {
            break;
        }
    }
    if (i >= MAX_POOL_ALLOCS) {
        return 0u;
    }

    if (g_MmFlags & DRIVER_VERIFIER_SPECIAL_POOLING) {
        special_slot = vf_alloc_special_slot(size, pat, g_CatchOverrunsDefault);
        if (special_slot >= 0) {
            g_SpecialPoolHits += 1u;
        }
    }

    handle = g_NextPoolHandle;
    g_NextPoolHandle += 0x1000u;
    if (handle == 0u) {
        handle = 0x81000000u;
        g_NextPoolHandle = handle + 0x1000u;
    }

    g_PoolTable[i].Active = 1u;
    g_PoolTable[i].Handle = handle;
    g_PoolTable[i].Tag = tag;
    g_PoolTable[i].Size = size;
    g_PoolTable[i].IsPaged = is_paged ? 1u : 0u;
    g_PoolTable[i].Caller = caller;
    g_PoolTable[i].IsSpecial = (special_slot >= 0) ? 1u : 0u;
    g_PoolTable[i].SpecialSlot = special_slot;
    g_PoolTable[i].GuardByte = pat;
    g_PoolTable[i].CatchOverruns = g_CatchOverrunsDefault;

    g_TotalAllocs += 1u;
    if (is_paged) {
        g_CurrentPagedAllocs += 1u;
        g_CurrentPagedBytes += size;
        if (g_CurrentPagedAllocs > g_PeakPagedAllocs) {
            g_PeakPagedAllocs = g_CurrentPagedAllocs;
        }
        if (g_CurrentPagedBytes > g_PeakPagedBytes) {
            g_PeakPagedBytes = g_CurrentPagedBytes;
        }
    } else {
        g_CurrentNonPagedAllocs += 1u;
        g_CurrentNonPagedBytes += size;
        if (g_CurrentNonPagedAllocs > g_PeakNonPagedAllocs) {
            g_PeakNonPagedAllocs = g_CurrentNonPagedAllocs;
        }
        if (g_CurrentNonPagedBytes > g_PeakNonPagedBytes) {
            g_PeakNonPagedBytes = g_CurrentNonPagedBytes;
        }
    }

    return handle;
}

WASM_EXPORT
ULONG vf_pool_write_byte(ULONG handle, LONG offset, BYTE value) {
    LONG idx = vf_find_pool_entry(handle);
    VF_SPECIAL_BLOCK *blk;
    LONG pos;

    if (idx < 0 || !g_PoolTable[idx].IsSpecial) {
        return SP_SUBCODE_BAD_FREE_ADDR;
    }
    blk = &g_SpecialBlocks[g_PoolTable[idx].SpecialSlot];
    if (offset < 0) {
        pos = (LONG)SP_GUARD_BYTES + offset;
        if (pos < 0 || pos >= (LONG)SP_GUARD_BYTES) {
            return SP_SUBCODE_UNDERRUN;
        }
        blk->HeadGuard[pos] = value;
        return 0u;
    }
    if ((ULONG)offset < blk->ReqSize) {
        blk->Payload[offset] = value;
        return 0u;
    }
    pos = offset - (LONG)blk->ReqSize;
    if (pos >= 0 && pos < (LONG)SP_GUARD_BYTES) {
        blk->TailGuard[pos] = value;
        return 0u;
    }
    return SP_SUBCODE_OVERRUN;
}

WASM_EXPORT
ULONG vf_pool_check_guards(ULONG handle) {
    LONG idx = vf_find_pool_entry(handle);
    if (idx < 0) {
        return SP_SUBCODE_BAD_FREE_ADDR;
    }
    if (!g_PoolTable[idx].IsSpecial) {
        return 0u;
    }
    return vf_check_special_guards(g_PoolTable[idx].SpecialSlot, handle);
}

WASM_EXPORT
ULONG vf_pool_free(ULONG handle, ULONG tag_to_free) {
    LONG idx = vf_find_pool_entry(handle);
    VF_POOL_ENTRY *e;
    ULONG status = 0u;

    if (idx < 0) {
        vf_record_violation(SPECIAL_POOL_DETECTED_MEMORY_CORRUPTION, handle, tag_to_free, 0u, SP_SUBCODE_BAD_FREE_ADDR);
        return SP_SUBCODE_BAD_FREE_ADDR;
    }

    e = &g_PoolTable[idx];

    /* Tag mismatch check (specpool.c subcode 0x21) */
    if (tag_to_free != 0u && e->Tag != tag_to_free) {
        g_SpecialPoolCorruptions += 1u;
        vf_record_violation(SPECIAL_POOL_DETECTED_MEMORY_CORRUPTION, handle, tag_to_free, e->Tag, SP_SUBCODE_TAG_MISMATCH);
        status = SP_SUBCODE_TAG_MISMATCH;
    }

    /* Guard canary check before freeing */
    if (status == 0u && e->IsSpecial) {
        status = vf_check_special_guards(e->SpecialSlot, handle);
    }

    if (e->IsSpecial && e->SpecialSlot >= 0) {
        g_SpecialBlocks[e->SpecialSlot].InUse = 0u;
    }

    g_TotalFrees += 1u;
    if (e->IsPaged) {
        if (g_CurrentPagedAllocs > 0u) {
            g_CurrentPagedAllocs -= 1u;
        }
        g_CurrentPagedBytes = (g_CurrentPagedBytes >= e->Size) ? (g_CurrentPagedBytes - e->Size) : 0u;
    } else {
        if (g_CurrentNonPagedAllocs > 0u) {
            g_CurrentNonPagedAllocs -= 1u;
        }
        g_CurrentNonPagedBytes = (g_CurrentNonPagedBytes >= e->Size) ? (g_CurrentNonPagedBytes - e->Size) : 0u;
    }

    e->Active = 0u;
    e->Handle = 0u;
    e->SpecialSlot = -1;
    return status;
}

WASM_EXPORT
ULONG vf_pool_check_leaks(void) {
    ULONG i;
    ULONG leak_count = 0u;
    ULONG leak_bytes = 0u;
    ULONG first_tag = 0u;

    for (i = 0; i < MAX_POOL_ALLOCS; i++) {
        if (g_PoolTable[i].Active) {
            if (leak_count == 0u) {
                first_tag = g_PoolTable[i].Tag;
            }
            leak_count += 1u;
            leak_bytes += g_PoolTable[i].Size;
        }
    }

    if (leak_count > 0u) {
        g_PoolLeaksDetected += leak_count;
        vf_record_violation(DRIVER_VERIFIER_DETECTED_VIOLATION, VF_SUBCODE_POOL_LEAK, first_tag, leak_count, leak_bytes);
    }
    return leak_count;
}

WASM_EXPORT
ULONG vf_pool_stat(ULONG which) {
    switch (which) {
        case 0u: return g_CurrentPagedAllocs + g_CurrentNonPagedAllocs;
        case 1u: return g_CurrentPagedBytes + g_CurrentNonPagedBytes;
        case 2u: return g_CurrentPagedAllocs;
        case 3u: return g_CurrentNonPagedAllocs;
        case 4u: return g_PeakPagedAllocs;
        case 5u: return g_PeakNonPagedAllocs;
        case 6u: return g_PeakPagedBytes;
        case 7u: return g_PeakNonPagedBytes;
        case 8u: return g_TotalAllocs;
        case 9u: return g_TotalFrees;
        case 10u: return g_NoTagAllocs;
        case 11u: return g_SpecialPoolHits;
        case 12u: return g_SpecialPoolCorruptions;
        case 13u: return g_PoolLeaksDetected;
        default: return 0u;
    }
}

/* ---- IRQL checking (base/ntos/mm/verifier.c) ---- */

WASM_EXPORT
BYTE vf_irql_get(void) {
    return g_CurrentIrql;
}

WASM_EXPORT
BYTE vf_irql_raise(BYTE new_irql) {
    BYTE old = g_CurrentIrql;
    g_IrqlChecks += 1u;
    if (new_irql < old || new_irql > HIGH_LEVEL) {
        g_IrqlViolations += 1u;
        vf_record_violation(DRIVER_VERIFIER_DETECTED_VIOLATION, VF_SUBCODE_IRQL_RAISE_LOWER, old, new_irql, 1u);
        return old;
    }
    g_CurrentIrql = new_irql;
    return old;
}

WASM_EXPORT
BYTE vf_irql_lower(BYTE new_irql) {
    BYTE old = g_CurrentIrql;
    g_IrqlChecks += 1u;
    if (new_irql > old) {
        g_IrqlViolations += 1u;
        vf_record_violation(DRIVER_VERIFIER_DETECTED_VIOLATION, VF_SUBCODE_IRQL_RAISE_LOWER, old, new_irql, 0u);
        return old;
    }
    g_CurrentIrql = new_irql;
    return old;
}

WASM_EXPORT
BYTE vf_irql_check_paged_access(void) {
    g_IrqlChecks += 1u;
    if ((g_MmFlags & DRIVER_VERIFIER_FORCE_IRQL_CHECKING) && g_CurrentIrql > APC_LEVEL) {
        g_IrqlViolations += 1u;
        vf_record_violation(DRIVER_VERIFIER_DETECTED_VIOLATION, VF_SUBCODE_IRQL_PAGED_ACCESS, g_CurrentIrql, APC_LEVEL, 0u);
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT
ULONG vf_irql_violations(void) {
    return g_IrqlViolations;
}

/* ---- Fault injection gate (mm/verifier.c ViInjectResourceFailure) ---- */

WASM_EXPORT
void vf_fault_configure(BYTE enabled, ULONG period, ULONG pct, ULONG seed) {
    g_FaultEnabled = enabled ? 1u : 0u;
    g_FaultPeriod = period;
    g_FaultPct = (pct > 100u) ? 100u : pct;
    g_Settings.Values[VERIFIER_VALUE_LOW_RESOURCE_PERCENTAGE] = g_FaultPct;
    if (seed != 0u) {
        g_FaultSeed = seed;
    }
    g_FaultCounter = 0u;
}

WASM_EXPORT
void vf_fault_configure_burst(ULONG every, ULONG length) {
    g_FaultBurstEvery = every;
    g_FaultBurstLen = length;
    g_FaultBurstRemaining = 0u;
}

WASM_EXPORT
BYTE vf_fault_should_fail(void) {
    if (!g_FaultEnabled) {
        return FALSE;
    }
    g_FaultCounter += 1u;

    /* Burst window check (ViInjectResourceFailure burst simulation) */
    if (g_FaultBurstRemaining > 0u) {
        g_FaultBurstRemaining -= 1u;
        g_FaultBurstInjectedCount += 1u;
        return TRUE;
    }
    if (g_FaultBurstEvery > 0u && g_FaultBurstLen > 0u &&
        (g_FaultCounter % g_FaultBurstEvery) == 0u) {
        g_FaultBurstRemaining = g_FaultBurstLen - 1u;
        g_FaultBurstInjectedCount += 1u;
        return TRUE;
    }

    /* Deterministic periodic injection */
    if (g_FaultPeriod > 0u && (g_FaultCounter % g_FaultPeriod) == 0u) {
        g_FaultInjectedCount += 1u;
        return TRUE;
    }

    /* Percentage probability gate using xorshift32 PRNG */
    if (g_FaultPct > 0u) {
        ULONG r = vf_next_rand() % 100u;
        if (r < g_FaultPct) {
            g_FaultInjectedCount += 1u;
            return TRUE;
        }
    }

    return FALSE;
}

WASM_EXPORT
ULONG vf_fault_stat(ULONG which) {
    switch (which) {
        case 0u: return g_FaultCounter;
        case 1u: return g_FaultInjectedCount;
        case 2u: return g_FaultBurstInjectedCount;
        case 3u: return g_FaultBurstRemaining;
        default: return 0u;
    }
}

/* ---- Deadlock verifier graph (vfdeadlock.c ViDeadlockAnalyze) ---- */

static LONG vf_dl_find_resource(ULONG res_id) {
    ULONG i;
    for (i = 0; i < DL_MAX_RESOURCES; i++) {
        if (g_DlResources[i].Active && g_DlResources[i].ResourceId == res_id) {
            return (LONG)i;
        }
    }
    return -1;
}

static LONG vf_dl_ensure_resource(ULONG res_id, ULONG type) {
    LONG idx = vf_dl_find_resource(res_id);
    ULONG i;
    if (idx >= 0) {
        return idx;
    }
    for (i = 0; i < DL_MAX_RESOURCES; i++) {
        if (!g_DlResources[i].Active) {
            g_DlResources[i].Active = 1u;
            g_DlResources[i].ResourceId = res_id;
            g_DlResources[i].Type = (type < VI_DEADLOCK_TYPE_MAX) ? type : VI_DEADLOCK_TYPE_UNKNOWN;
            g_DlResources[i].OwnerThread = 0u;
            g_DlResources[i].RecursionCount = 0u;
            g_DlResources[i].AcquireCount = 0u;
            g_DlResources[i].ReleaseCount = 0u;
            return (LONG)i;
        }
    }
    return -1;
}

static LONG vf_dl_find_thread(ULONG tid) {
    ULONG i;
    for (i = 0; i < DL_MAX_THREADS; i++) {
        if (g_DlThreads[i].Active && g_DlThreads[i].ThreadId == tid) {
            return (LONG)i;
        }
    }
    return -1;
}

static LONG vf_dl_ensure_thread(ULONG tid) {
    LONG idx = vf_dl_find_thread(tid);
    ULONG i;
    if (idx >= 0) {
        return idx;
    }
    for (i = 0; i < DL_MAX_THREADS; i++) {
        if (!g_DlThreads[i].Active) {
            g_DlThreads[i].Active = 1u;
            g_DlThreads[i].ThreadId = tid;
            g_DlThreads[i].HeldCount = 0u;
            return (LONG)i;
        }
    }
    return -1;
}

static void vf_dl_add_edge(ULONG from_idx, ULONG to_idx) {
    ULONG i;
    for (i = 0; i < DL_MAX_EDGES; i++) {
        if (g_DlEdges[i].Active && g_DlEdges[i].FromRes == from_idx && g_DlEdges[i].ToRes == to_idx) {
            g_DlEdges[i].HitCount += 1u;
            return;
        }
    }
    for (i = 0; i < DL_MAX_EDGES; i++) {
        if (!g_DlEdges[i].Active) {
            g_DlEdges[i].Active = 1u;
            g_DlEdges[i].FromRes = from_idx;
            g_DlEdges[i].ToRes = to_idx;
            g_DlEdges[i].HitCount = 1u;
            return;
        }
    }
}

/*
 * DFS cycle detection mirroring ViDeadlockAnalyze (vfdeadlock.c):
 * checks whether `target_idx` can reach `start_idx` through recorded
 * lock-order edges (start_idx -> ... -> target_idx -> start_idx).
 */
static BOOLEAN vf_dl_dfs(ULONG current_idx, ULONG goal_idx, ULONG depth) {
    ULONG i;

    if (current_idx >= DL_MAX_RESOURCES) {
        return FALSE;
    }
    if (g_DlVisitedStamp[current_idx] == g_DlSequence) {
        return FALSE;
    }
    g_DlVisitedStamp[current_idx] = g_DlSequence;
    g_DlNodesSearched += 1u;

    if (depth > g_DlRecursionLimit) {
        g_DlDepthLimitHits += 1u;
        return FALSE;
    }
    if (g_DlNodesSearched >= g_DlSearchLimit) {
        g_DlSearchLimitHits += 1u;
        return FALSE;
    }

    if (current_idx == goal_idx && depth > 0u) {
        if (g_DlCycleLen < DL_MAX_RESOURCES) {
            g_DlCyclePath[g_DlCycleLen++] = g_DlResources[current_idx].ResourceId;
        }
        return TRUE;
    }

    for (i = 0; i < DL_MAX_EDGES; i++) {
        if (g_DlEdges[i].Active && g_DlEdges[i].FromRes == current_idx) {
            if (vf_dl_dfs(g_DlEdges[i].ToRes, goal_idx, depth + 1u)) {
                if (g_DlCycleLen < DL_MAX_RESOURCES) {
                    g_DlCyclePath[g_DlCycleLen++] = g_DlResources[current_idx].ResourceId;
                }
                return TRUE;
            }
        }
    }

    return FALSE;
}

static BOOLEAN vf_dl_analyze(ULONG prev_idx, ULONG next_idx) {
    g_DlNodesSearched = 0u;
    g_DlSequence += 1u;
    if (g_DlSequence == 0u) {
        ULONG i;
        g_DlSequence = 1u;
        for (i = 0; i < DL_MAX_RESOURCES; i++) {
            g_DlVisitedStamp[i] = 0u;
        }
    }
    g_DlCycleLen = 0u;

    return vf_dl_dfs(next_idx, prev_idx, 0u);
}

WASM_EXPORT
ULONG vf_deadlock_init_resource(ULONG res_id, BYTE res_type) {
    LONG idx = vf_dl_find_resource(res_id);
    if (idx >= 0) {
        ULONG t = g_DlResources[idx].Type;
        if ((g_DlTypeFlags[t] & VI_DEADLOCK_FLAG_REINITIALIZE_OK) == 0u) {
            g_DlLastIssue = VI_DEADLOCK_ISSUE_MULTIPLE_INITIALIZATION;
            return VI_DEADLOCK_ISSUE_MULTIPLE_INITIALIZATION;
        }
        g_DlResources[idx].Type = (res_type < VI_DEADLOCK_TYPE_MAX) ? (ULONG)res_type : VI_DEADLOCK_TYPE_UNKNOWN;
        g_DlLastIssue = VI_DEADLOCK_ISSUE_OK;
        return VI_DEADLOCK_ISSUE_OK;
    }
    idx = vf_dl_ensure_resource(res_id, (ULONG)res_type);
    if (idx < 0) {
        return VI_DEADLOCK_ISSUE_UNINITIALIZED_RESOURCE;
    }
    g_DlLastIssue = VI_DEADLOCK_ISSUE_OK;
    return VI_DEADLOCK_ISSUE_OK;
}

WASM_EXPORT
void vf_deadlock_set_limits(ULONG max_degree, ULONG max_search) {
    if (max_degree > 0u) {
        g_DlRecursionLimit = max_degree;
    }
    if (max_search > 0u) {
        g_DlSearchLimit = max_search;
    }
}

WASM_EXPORT
ULONG vf_deadlock_acquire(ULONG tid, ULONG res_id, BYTE res_type, BYTE try_acquire) {
    LONG r_idx = vf_dl_ensure_resource(res_id, (ULONG)res_type);
    LONG t_idx = vf_dl_ensure_thread(tid);
    VF_DL_RESOURCE *res;
    VF_DL_THREAD *thr;
    ULONG i;

    if (r_idx < 0 || t_idx < 0) {
        return VI_DEADLOCK_ISSUE_UNINITIALIZED_RESOURCE;
    }
    res = &g_DlResources[r_idx];
    thr = &g_DlThreads[t_idx];

    /* Self-deadlock / recursion check */
    if (res->OwnerThread == tid && res->RecursionCount > 0u) {
        if ((g_DlTypeFlags[res->Type] & VI_DEADLOCK_FLAG_RECURSIVE_ACQUISITION_OK) == 0u) {
            if (!try_acquire) {
                g_DlDeadlocksDetected += 1u;
                g_DlLastIssue = VI_DEADLOCK_ISSUE_SELF_DEADLOCK;
                vf_record_violation(DRIVER_VERIFIER_DETECTED_VIOLATION, VI_DEADLOCK_ISSUE_SELF_DEADLOCK, tid, res_id, 0u);
                return VI_DEADLOCK_ISSUE_SELF_DEADLOCK;
            }
        }
        res->RecursionCount += 1u;
        res->AcquireCount += 1u;
        return VI_DEADLOCK_ISSUE_OK;
    }

    /* Check lock-order cycle against every lock currently held by this thread */
    if (!try_acquire && thr->HeldCount > 0u) {
        for (i = 0; i < thr->HeldCount; i++) {
            ULONG prev_idx = thr->Held[i];
            if (prev_idx == (ULONG)r_idx) {
                continue;
            }
            if (vf_dl_analyze(prev_idx, (ULONG)r_idx)) {
                g_DlDeadlocksDetected += 1u;
                g_DlLastIssue = VI_DEADLOCK_ISSUE_DEADLOCK_DETECTED;
                vf_record_violation(
                    DRIVER_VERIFIER_DETECTED_VIOLATION,
                    VI_DEADLOCK_ISSUE_DEADLOCK_DETECTED,
                    tid,
                    g_DlResources[prev_idx].ResourceId,
                    res_id
                );
                return VI_DEADLOCK_ISSUE_DEADLOCK_DETECTED;
            }
            vf_dl_add_edge(prev_idx, (ULONG)r_idx);
        }
    }

    res->OwnerThread = tid;
    res->RecursionCount = 1u;
    res->AcquireCount += 1u;
    if (thr->HeldCount < DL_MAX_HELD) {
        thr->Held[thr->HeldCount++] = (ULONG)r_idx;
    }
    g_DlLastIssue = VI_DEADLOCK_ISSUE_OK;
    return VI_DEADLOCK_ISSUE_OK;
}

WASM_EXPORT
ULONG vf_deadlock_release(ULONG tid, ULONG res_id) {
    LONG r_idx = vf_dl_find_resource(res_id);
    LONG t_idx = vf_dl_find_thread(tid);
    VF_DL_RESOURCE *res;
    VF_DL_THREAD *thr;
    ULONG i;
    ULONG j;

    if (r_idx < 0 || t_idx < 0) {
        g_DlLastIssue = VI_DEADLOCK_ISSUE_UNEXPECTED_RELEASE;
        return VI_DEADLOCK_ISSUE_UNEXPECTED_RELEASE;
    }
    res = &g_DlResources[r_idx];
    thr = &g_DlThreads[t_idx];

    if (res->OwnerThread != tid || res->RecursionCount == 0u) {
        g_DlLastIssue = VI_DEADLOCK_ISSUE_UNEXPECTED_RELEASE;
        return VI_DEADLOCK_ISSUE_UNEXPECTED_RELEASE;
    }

    res->ReleaseCount += 1u;
    res->RecursionCount -= 1u;
    if (res->RecursionCount > 0u) {
        g_DlLastIssue = VI_DEADLOCK_ISSUE_OK;
        return VI_DEADLOCK_ISSUE_OK;
    }

    res->OwnerThread = 0u;
    for (i = 0; i < thr->HeldCount; i++) {
        if (thr->Held[i] == (ULONG)r_idx) {
            for (j = i; j + 1u < thr->HeldCount; j++) {
                thr->Held[j] = thr->Held[j + 1u];
            }
            thr->HeldCount -= 1u;
            break;
        }
    }
    if (thr->HeldCount == 0u) {
        thr->Active = 0u;
    }
    g_DlLastIssue = VI_DEADLOCK_ISSUE_OK;
    return VI_DEADLOCK_ISSUE_OK;
}

WASM_EXPORT
ULONG vf_deadlock_stat(ULONG which) {
    ULONG i;
    ULONG count = 0u;
    switch (which) {
        case 0u: return g_DlDeadlocksDetected;
        case 1u: return g_DlLastIssue;
        case 2u: return g_DlCycleLen;
        case 3u: return g_DlNodesSearched;
        case 4u: return g_DlDepthLimitHits;
        case 5u: return g_DlSearchLimitHits;
        case 6u:
            for (i = 0; i < DL_MAX_RESOURCES; i++) {
                if (g_DlResources[i].Active) {
                    count += 1u;
                }
            }
            return count;
        case 7u:
            for (i = 0; i < DL_MAX_EDGES; i++) {
                if (g_DlEdges[i].Active) {
                    count += 1u;
                }
            }
            return count;
        default: return 0u;
    }
}

WASM_EXPORT
ULONG vf_deadlock_cycle_node(ULONG index) {
    if (index >= g_DlCycleLen) {
        return 0u;
    }
    return g_DlCyclePath[g_DlCycleLen - 1u - index];
}
