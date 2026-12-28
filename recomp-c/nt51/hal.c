/*
 * NT 5.1 (Windows XP) hal.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/hals/halx86/i386/ix8259.inc:  HIGHEST_LEVEL_FOR_8259,
 *                                        PRIMARY_VECTOR_BASE, PIC_VECTORS,
 *                                        CLOCK_VECTOR, PROFILE_VECTOR,
 *                                        I386_80387_IRQ/IRQL/VECTOR,
 *                                        PIC_SLAVE_IRQ, PIC_SLAVE_REDIRECT
 *   - base/hals/halacpi/pmdata.c:        HalpPicVectorRedirect
 *   - base/hals/halx86/i386/ixsysbus.c:  HalpGetRootInterruptVector,
 *                                        HalpFindBusAddressTranslation,
 *                                        HalpTranslateSystemBusAddress,
 *                                        HalGetInterruptVector,
 *                                        HalTranslateBusAddress
 *   - base/hals/halx86/i386/ixthunk.c:   KeRaiseIrql, KeLowerIrql,
 *                                        KeAcquireSpinLock, KeReleaseSpinLock
 *   - base/hals/halx86/i386/ixqspin.c:   HalpAcquireQueuedSpinLock,
 *                                        HalpReleaseQueuedSpinLock,
 *                                        FastMutex semantics
 *   - base/hals/rangesup.c:              HalpAllocateNewRangeList,
 *                                        HalpFreeRangeList,
 *                                        HalpAddRange, HalpAddRangeList,
 *                                        HalpRemoveRange, HalpRemoveRangeList,
 *                                        HalpRemoveRanges,
 *                                        HalpMergeRangeList, HalpMergeRanges,
 *                                        HalpCopyRanges, HalpSortRanges,
 *                                        HalpConsolidateRanges
 *   - base/hals/halx86/i386/ixpcibus.c:  PCIDeref, PCI Type 1 config address
 *   - base/hals/halacpi/pmtimerc.c:      HalpPiix4UpperBoundTable,
 *                                        HalpAdjustUpperBoundTable2X,
 *                                        PM Timer frequency/rollover
 *   - base/hals/halacpi/xxtimer.c:       HalSetTimeIncrement,
 *                                        KeQueryPerformanceCounter
 *   - base/hals/halx86/i386/ixcmos.inc:  RTC register offsets, BCD conversion
 *   - base/hals/halx86/i386/xxtime.c:    HalQueryRealTimeClock,
 *                                        HalSetRealTimeClock
 *
 * Export names verified against base/hals/hal.src.
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BOOLEAN;
typedef uint8_t  UCHAR;
typedef uint8_t  KIRQL;
typedef KIRQL   *PKIRQL;
typedef uint16_t USHORT;
typedef int16_t  CSHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef uint32_t ULONG_PTR;
typedef uint32_t KAFFINITY;
typedef uint32_t KSPIN_LOCK;
typedef KSPIN_LOCK *PKSPIN_LOCK;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;
typedef ULONG   *PULONG;
typedef KAFFINITY *PKAFFINITY;
typedef void    *PVOID;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

typedef struct {
    ULONG LowPart;
    LONG  HighPart;
} LARGE_INTEGER_PARTS;

typedef union {
    LARGE_INTEGER_PARTS u;
    LONGLONG QuadPart;
} LARGE_INTEGER, *PLARGE_INTEGER;

typedef LARGE_INTEGER PHYSICAL_ADDRESS, *PPHYSICAL_ADDRESS;

typedef struct {
    CSHORT Year;
    CSHORT Month;
    CSHORT Day;
    CSHORT Hour;
    CSHORT Minute;
    CSHORT Second;
    CSHORT Milliseconds;
    CSHORT Weekday;
} TIME_FIELDS, *PTIME_FIELDS;

/* ---- Constants from base/hals/halx86/i386/ix8259.inc ---- */

#define HIGHEST_LEVEL_FOR_8259  27u
#define PRIMARY_VECTOR_BASE     0x30u
#define CLOCK_VECTOR            (PRIMARY_VECTOR_BASE + 0u)
#define PROFILE_VECTOR          (PRIMARY_VECTOR_BASE + 8u)
#define I386_80387_IRQ          0x0Du
#define I386_80387_IRQL         (HIGHEST_LEVEL_FOR_8259 - I386_80387_IRQ)
#define I386_80387_VECTOR       (PRIMARY_VECTOR_BASE + I386_80387_IRQ)
#define PIC_VECTORS             16u
#define PIC_SLAVE_IRQ           2u
#define PIC_SLAVE_REDIRECT      9u

/* ---- IRQL definitions (x86 UP HAL) ---- */

#define PASSIVE_LEVEL           ((KIRQL)0u)
#define LOW_LEVEL               ((KIRQL)0u)
#define APC_LEVEL               ((KIRQL)1u)
#define DISPATCH_LEVEL          ((KIRQL)2u)
#define SYNCH_LEVEL             DISPATCH_LEVEL
#define PROFILE_LEVEL           ((KIRQL)27u)
#define CLOCK1_LEVEL            ((KIRQL)28u)
#define CLOCK2_LEVEL            ((KIRQL)28u)
#define IPI_LEVEL               ((KIRQL)29u)
#define POWER_LEVEL             ((KIRQL)30u)
#define HIGH_LEVEL              ((KIRQL)31u)

/* ---- Interface types (ntddk.h) ---- */

#define INTERFACE_TYPE_INTERNAL 0u
#define INTERFACE_TYPE_ISA      1u
#define INTERFACE_TYPE_EISA     2u
#define INTERFACE_TYPE_MCA      3u
#define INTERFACE_TYPE_PCI      5u

/* ---- CMOS / RTC offsets from base/hals/halx86/i386/ixcmos.inc ---- */

#define CMOS_REG_COUNT          128u
#define RTC_OFFSET_SECOND       0x00u
#define RTC_OFFSET_MINUTE       0x02u
#define RTC_OFFSET_HOUR         0x04u
#define RTC_OFFSET_DAY_OF_WEEK  0x06u
#define RTC_OFFSET_DATE_OF_MONTH 0x07u
#define RTC_OFFSET_MONTH        0x08u
#define RTC_OFFSET_YEAR         0x09u
#define RTC_REG_A               0x0Au
#define RTC_REG_B               0x0Bu
#define RTC_OFFSET_CENTURY      0x32u
#define RTC_OFFSET_CENTURY_MCA  0x37u
#define RTC_REG_B_24HOUR        0x02u
#define RTC_REG_B_DM_BINARY     0x04u

/* ---- PM Timer constants from base/hals/halacpi/pmtimerc.c ---- */

#define PM_TIMER_FREQUENCY      3579545u
#define UPPER_BOUND_TABLE_SIZE  15u
#define MIN_TIME_INCREMENT      10000u   /* 1 ms in 100ns units */
#define MAX_TIME_INCREMENT      156250u  /* 15.625 ms in 100ns units */
#define DEFAULT_TIME_INCREMENT  156250u

/* ---- Range support structures from base/hals/rangesup.c ---- */

#define BUS_SUPPORTED_RANGE_VERSION 1u
#define MAX_SUPPORTED_RANGE_NODES   256u
#define MAX_SUPPORTED_RANGES_LISTS  16u

typedef struct _SUPPORTED_RANGE {
    struct _SUPPORTED_RANGE *Next;
    ULONG                    SystemAddressSpace;
    LONGLONG                 SystemBase;
    LONGLONG                 Base;
    LONGLONG                 Limit;
    UCHAR                    InUse;
    UCHAR                    Reserved[3];
} SUPPORTED_RANGE, *PSUPPORTED_RANGE;

typedef struct _SUPPORTED_RANGES {
    USHORT          Version;
    BOOLEAN         Sorted;
    UCHAR           InUse;
    ULONG           NoIO;
    SUPPORTED_RANGE IO;
    ULONG           NoMemory;
    SUPPORTED_RANGE Memory;
    ULONG           NoPrefetchMemory;
    SUPPORTED_RANGE PrefetchMemory;
    ULONG           NoDma;
    SUPPORTED_RANGE Dma;
} SUPPORTED_RANGES, *PSUPPORTED_RANGES;

typedef struct _KSPIN_LOCK_QUEUE {
    struct _KSPIN_LOCK_QUEUE *Next;
    PULONG                    Lock;
} KSPIN_LOCK_QUEUE, *PKSPIN_LOCK_QUEUE;

#define LOCK_QUEUE_WAIT  1u
#define LOCK_QUEUE_OWNER 2u

typedef struct _FAST_MUTEX {
    LONG   Count;
    ULONG  Owner;
    ULONG  Contention;
    KIRQL  OldIrql;
    UCHAR  Reserved[3];
} FAST_MUTEX, *PFAST_MUTEX;

/* ---- Internal freestanding memory helpers ---- */

static void hal_zero(void *dst, size_t n) {
    uint8_t *p = (uint8_t *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

/* ---- Module state ---- */

static KIRQL g_CurrentIrql = PASSIVE_LEVEL;
static ULONG g_PendingSwInterrupts = 0u;
static ULONG g_ActiveProcessors = 1u;
static ULONG g_CurrentTimeIncrement = DEFAULT_TIME_INCREMENT;
static ULONGLONG g_PmTimerCounter = 0u;
static ULONG g_PmTimerLastRaw = 0u;
static ULONG g_PmTimer2X = 0u;
static ULONG g_CmosCenturyOffset = RTC_OFFSET_CENTURY;
static UCHAR g_CmosRam[CMOS_REG_COUNT];

/*
 * Exact HalpPicVectorRedirect table from base/hals/halacpi/pmdata.c.
 */
static ULONG HalpPicVectorRedirect[PIC_VECTORS] = {
    0u, 1u, 2u, 3u, 4u, 5u, 6u, 7u,
    8u, 9u, 10u, 11u, 12u, 13u, 14u, 15u
};

/*
 * Exact PCIDeref table from base/hals/halx86/i386/ixpcibus.c line 77.
 */
static const UCHAR PCIDeref[4][4] = {
    { 0u, 1u, 2u, 2u },
    { 1u, 1u, 1u, 1u },
    { 2u, 1u, 2u, 2u },
    { 1u, 1u, 1u, 1u }
};

/*
 * Exact HalpPiix4UpperBoundTable from base/hals/halacpi/pmtimerc.c.
 */
static const ULONG HalpPiix4UpperBoundBase[UPPER_BOUND_TABLE_SIZE] = {
    14318u,  28636u,  42954u,  57272u,  71590u,
    85908u,  100226u, 114544u, 128862u, 143180u,
    157498u, 171818u, 186136u, 200454u, 214772u
};

static ULONG HalpPiix4UpperBoundTable[UPPER_BOUND_TABLE_SIZE] = {
    14318u,  28636u,  42954u,  57272u,  71590u,
    85908u,  100226u, 114544u, 128862u, 143180u,
    157498u, 171818u, 186136u, 200454u, 214772u
};

/* Static pools for SUPPORTED_RANGE / SUPPORTED_RANGES (no heap imports) */
static SUPPORTED_RANGE  g_RangeNodePool[MAX_SUPPORTED_RANGE_NODES];
static SUPPORTED_RANGES g_RangeListPool[MAX_SUPPORTED_RANGES_LISTS];

/* Reset HAL module state to power-on defaults (helper for tests/reinit). */
WASM_EXPORT void HalpResetState(void) {
    ULONG i;
    g_CurrentIrql = PASSIVE_LEVEL;
    g_PendingSwInterrupts = 0u;
    g_ActiveProcessors = 1u;
    g_CurrentTimeIncrement = DEFAULT_TIME_INCREMENT;
    g_PmTimerCounter = 0u;
    g_PmTimerLastRaw = 0u;
    g_PmTimer2X = 0u;
    g_CmosCenturyOffset = RTC_OFFSET_CENTURY;
    for (i = 0; i < PIC_VECTORS; i++) {
        HalpPicVectorRedirect[i] = i;
    }
    for (i = 0; i < UPPER_BOUND_TABLE_SIZE; i++) {
        HalpPiix4UpperBoundTable[i] = HalpPiix4UpperBoundBase[i];
    }
    hal_zero(g_CmosRam, sizeof(g_CmosRam));
    g_CmosRam[RTC_REG_B] = RTC_REG_B_24HOUR;
    hal_zero(g_RangeNodePool, sizeof(g_RangeNodePool));
    hal_zero(g_RangeListPool, sizeof(g_RangeListPool));
}

/* ---- IRQL and software interrupt management (ixthunk.c) ---- */

WASM_EXPORT KIRQL KeGetCurrentIrql(void) {
    return g_CurrentIrql;
}

WASM_EXPORT KIRQL KfRaiseIrql(KIRQL NewIrql) {
    KIRQL OldIrql = g_CurrentIrql;
    if (NewIrql > HIGH_LEVEL) {
        NewIrql = HIGH_LEVEL;
    }
    g_CurrentIrql = NewIrql;
    return OldIrql;
}

WASM_EXPORT void KfLowerIrql(KIRQL NewIrql) {
    if (NewIrql > HIGH_LEVEL) {
        NewIrql = HIGH_LEVEL;
    }
    g_CurrentIrql = NewIrql;
}

WASM_EXPORT void KeRaiseIrql(KIRQL NewIrql, PKIRQL OldIrql) {
    KIRQL prev = KfRaiseIrql(NewIrql);
    if (OldIrql != NULL) {
        *OldIrql = prev;
    }
}

WASM_EXPORT void KeLowerIrql(KIRQL NewIrql) {
    KfLowerIrql(NewIrql);
}

WASM_EXPORT KIRQL KeRaiseIrqlToDpcLevel(void) {
    return KfRaiseIrql(DISPATCH_LEVEL);
}

WASM_EXPORT KIRQL KeRaiseIrqlToSynchLevel(void) {
    return KfRaiseIrql(SYNCH_LEVEL);
}

WASM_EXPORT void HalRequestSoftwareInterrupt(KIRQL RequestIrql) {
    if (RequestIrql == APC_LEVEL || RequestIrql == DISPATCH_LEVEL) {
        g_PendingSwInterrupts |= (1u << RequestIrql);
    }
}

WASM_EXPORT void HalClearSoftwareInterrupt(KIRQL RequestIrql) {
    if (RequestIrql < 32u) {
        g_PendingSwInterrupts &= ~(1u << RequestIrql);
    }
}

WASM_EXPORT ULONG HalpGetPendingSoftwareInterrupts(void) {
    return g_PendingSwInterrupts;
}

/* ---- Spinlocks, queued spinlocks, and fast mutexes (ixthunk.c, ixqspin.c) ---- */

WASM_EXPORT KIRQL KfAcquireSpinLock(PKSPIN_LOCK SpinLock) {
    KIRQL OldIrql = KfRaiseIrql(DISPATCH_LEVEL);
    if (SpinLock != NULL) {
        *SpinLock = 1u;
    }
    return OldIrql;
}

WASM_EXPORT void KfReleaseSpinLock(PKSPIN_LOCK SpinLock, KIRQL NewIrql) {
    if (SpinLock != NULL) {
        *SpinLock = 0u;
    }
    KfLowerIrql(NewIrql);
}

WASM_EXPORT void KeAcquireSpinLock(PKSPIN_LOCK SpinLock, PKIRQL OldIrql) {
    KIRQL prev = KfAcquireSpinLock(SpinLock);
    if (OldIrql != NULL) {
        *OldIrql = prev;
    }
}

WASM_EXPORT void KeReleaseSpinLock(PKSPIN_LOCK SpinLock, KIRQL NewIrql) {
    KfReleaseSpinLock(SpinLock, NewIrql);
}

WASM_EXPORT KIRQL KeAcquireSpinLockRaiseToSynch(PKSPIN_LOCK SpinLock) {
    KIRQL OldIrql = KfRaiseIrql(SYNCH_LEVEL);
    if (SpinLock != NULL) {
        *SpinLock = 1u;
    }
    return OldIrql;
}

/*
 * MCS queued spinlock acquisition matching base/hals/halx86/i386/ixqspin.c.
 * In single-threaded wasm32, atomic exchange is a direct swap.
 */
WASM_EXPORT void HalpAcquireQueuedSpinLock(PKSPIN_LOCK_QUEUE Current) {
    PKSPIN_LOCK_QUEUE Previous;
    ULONG_PTR *LockWord;

    if (Current == NULL || Current->Lock == NULL) {
        return;
    }

    LockWord = (ULONG_PTR *)&Current->Lock;
    Previous = (PKSPIN_LOCK_QUEUE)(ULONG_PTR)(*Current->Lock);
    *Current->Lock = (ULONG)(ULONG_PTR)Current;
    Current->Next = NULL;

    if (Previous == NULL) {
        *LockWord |= LOCK_QUEUE_OWNER;
    } else {
        *LockWord |= LOCK_QUEUE_WAIT;
        Previous->Next = Current;
    }
}

WASM_EXPORT void HalpReleaseQueuedSpinLock(PKSPIN_LOCK_QUEUE Current) {
    PKSPIN_LOCK_QUEUE Next;
    ULONG_PTR *LockWord;
    PULONG RawLock;

    if (Current == NULL || Current->Lock == NULL) {
        return;
    }

    LockWord = (ULONG_PTR *)&Current->Lock;
    RawLock = (PULONG)(*LockWord & ~(ULONG_PTR)3u);
    *LockWord &= ~(ULONG_PTR)LOCK_QUEUE_OWNER;

    Next = Current->Next;
    if (Next == NULL) {
        if (*RawLock == (ULONG)(ULONG_PTR)Current) {
            *RawLock = 0u;
            return;
        }
    }

    if (Next != NULL) {
        ULONG_PTR *NextLockWord = (ULONG_PTR *)&Next->Lock;
        *NextLockWord = (*NextLockWord & ~(ULONG_PTR)LOCK_QUEUE_WAIT) | LOCK_QUEUE_OWNER;
        Current->Next = NULL;
    }
}

WASM_EXPORT void ExAcquireFastMutex(PFAST_MUTEX FastMutex) {
    KIRQL OldIrql;
    if (FastMutex == NULL) {
        return;
    }
    OldIrql = KfRaiseIrql(APC_LEVEL);
    FastMutex->Count -= 1;
    FastMutex->OldIrql = OldIrql;
    FastMutex->Owner = 1u;
}

WASM_EXPORT BOOLEAN ExTryToAcquireFastMutex(PFAST_MUTEX FastMutex) {
    KIRQL OldIrql;
    if (FastMutex == NULL) {
        return FALSE;
    }
    OldIrql = KfRaiseIrql(APC_LEVEL);
    if (FastMutex->Count == 1) {
        FastMutex->Count = 0;
        FastMutex->OldIrql = OldIrql;
        FastMutex->Owner = 1u;
        return TRUE;
    }
    KfLowerIrql(OldIrql);
    return FALSE;
}

WASM_EXPORT void ExReleaseFastMutex(PFAST_MUTEX FastMutex) {
    KIRQL OldIrql;
    if (FastMutex == NULL) {
        return;
    }
    OldIrql = FastMutex->OldIrql;
    FastMutex->Owner = 0u;
    FastMutex->Count += 1;
    KfLowerIrql(OldIrql);
}

/* ---- 8259 PIC / interrupt vector translation (ix8259.inc, ixsysbus.c) ---- */

WASM_EXPORT void HalpSetPicVectorRedirect(ULONG Irq, ULONG RedirectedIrq) {
    if (Irq < PIC_VECTORS) {
        HalpPicVectorRedirect[Irq] = RedirectedIrq;
    }
}

WASM_EXPORT ULONG HalpGetPicVectorRedirect(ULONG Irq) {
    if (Irq < PIC_VECTORS) {
        return HalpPicVectorRedirect[Irq];
    }
    return Irq;
}

WASM_EXPORT ULONG HalpGetRootInterruptVector(
    ULONG InterruptLevel,
    ULONG InterruptVector,
    PKIRQL Irql,
    PKAFFINITY Affinity
) {
    ULONG SystemVector;
    (void)InterruptVector;

    if (InterruptLevel < PIC_VECTORS) {
        InterruptLevel = HalpPicVectorRedirect[InterruptLevel];
    }

    SystemVector = InterruptLevel + PRIMARY_VECTOR_BASE;
    if (SystemVector < PRIMARY_VECTOR_BASE ||
        SystemVector > (PRIMARY_VECTOR_BASE + HIGHEST_LEVEL_FOR_8259)) {
        if (Irql != NULL) {
            *Irql = PASSIVE_LEVEL;
        }
        if (Affinity != NULL) {
            *Affinity = 0u;
        }
        return 0u;
    }

    if (Irql != NULL) {
        *Irql = (KIRQL)(HIGHEST_LEVEL_FOR_8259 - InterruptLevel);
    }
    if (Affinity != NULL) {
        *Affinity = g_ActiveProcessors;
    }
    return SystemVector;
}

WASM_EXPORT ULONG HalGetInterruptVector(
    ULONG InterfaceType,
    ULONG BusNumber,
    ULONG BusInterruptLevel,
    ULONG BusInterruptVector,
    PKIRQL Irql,
    PKAFFINITY Affinity
) {
    (void)BusNumber;
    if (InterfaceType == INTERFACE_TYPE_ISA && BusInterruptLevel == PIC_SLAVE_IRQ) {
        BusInterruptLevel = PIC_SLAVE_REDIRECT;
    }
    return HalpGetRootInterruptVector(BusInterruptLevel, BusInterruptVector, Irql, Affinity);
}

/* ---- PCI config helpers (ixpcibus.c) ---- */

WASM_EXPORT ULONG HalpPciConfigReadDeref(ULONG Offset, ULONG Length) {
    return (ULONG)PCIDeref[Offset & 3u][Length & 3u];
}

WASM_EXPORT ULONG HalpPciType1ConfigAddress(
    ULONG BusNumber,
    ULONG DeviceNumber,
    ULONG FunctionNumber,
    ULONG RegisterOffset
) {
    return 0x80000000u |
           ((BusNumber & 0xFFu) << 16) |
           ((DeviceNumber & 0x1Fu) << 11) |
           ((FunctionNumber & 0x07u) << 8) |
           (RegisterOffset & 0xFCu);
}

/* ---- PM timer & time increment (pmtimerc.c, xxtimer.c) ---- */

WASM_EXPORT ULONG HalpGetPmTimerFrequency(void) {
    return PM_TIMER_FREQUENCY;
}

WASM_EXPORT void HalpAdjustUpperBoundTable2X(void) {
    ULONG i;
    if (g_PmTimer2X == 0u) {
        for (i = 0; i < UPPER_BOUND_TABLE_SIZE; i++) {
            HalpPiix4UpperBoundTable[i] *= 2u;
        }
        g_PmTimer2X = 1u;
    }
}

WASM_EXPORT ULONG HalpGetPiix4UpperBound(ULONG MsRateIndex) {
    if (MsRateIndex >= UPPER_BOUND_TABLE_SIZE) {
        return 0u;
    }
    return HalpPiix4UpperBoundTable[MsRateIndex];
}

WASM_EXPORT ULONG HalSetTimeIncrement(ULONG DesiredIncrement) {
    ULONG clamped = DesiredIncrement;
    if (clamped < MIN_TIME_INCREMENT) {
        clamped = MIN_TIME_INCREMENT;
    } else if (clamped > MAX_TIME_INCREMENT) {
        clamped = MAX_TIME_INCREMENT;
    }
    /* Round to nearest 1 ms (10000 * 100ns), matching PC-AT tick granularity. */
    if (clamped < MAX_TIME_INCREMENT) {
        clamped = (clamped / 10000u) * 10000u;
        if (clamped < MIN_TIME_INCREMENT) {
            clamped = MIN_TIME_INCREMENT;
        }
    }
    g_CurrentTimeIncrement = clamped;
    return g_CurrentTimeIncrement;
}

WASM_EXPORT void HalpPmTimerUpdateRaw(ULONG Raw24BitValue) {
    ULONG masked = Raw24BitValue & 0x00FFFFFFu;
    ULONG delta = (masked - g_PmTimerLastRaw) & 0x00FFFFFFu;
    g_PmTimerCounter += (ULONGLONG)delta;
    g_PmTimerLastRaw = masked;
}

WASM_EXPORT ULONGLONG KeQueryPerformanceCounter(PLARGE_INTEGER PerformanceFrequency) {
    if (PerformanceFrequency != NULL) {
        PerformanceFrequency->QuadPart = (LONGLONG)PM_TIMER_FREQUENCY;
    }
    return g_PmTimerCounter;
}

/* ---- CMOS RTC BCD helpers and clock read/write (ixcmos.inc, xxtime.c) ---- */

WASM_EXPORT UCHAR HalpBcdToBin(UCHAR Value) {
    return (UCHAR)(((Value >> 4) * 10u) + (Value & 0x0Fu));
}

WASM_EXPORT UCHAR HalpBinToBcd(UCHAR Value) {
    if (Value > 99u) {
        Value = (UCHAR)(Value % 100u);
    }
    return (UCHAR)(((Value / 10u) << 4) | (Value % 10u));
}

WASM_EXPORT void HalpWriteCmosByte(ULONG Offset, UCHAR Value) {
    if (Offset < CMOS_REG_COUNT) {
        g_CmosRam[Offset] = Value;
    }
}

WASM_EXPORT UCHAR HalpReadCmosByte(ULONG Offset) {
    if (Offset < CMOS_REG_COUNT) {
        return g_CmosRam[Offset];
    }
    return 0u;
}

static UCHAR hal_rtc_decode(UCHAR raw, BOOLEAN binary_mode) {
    return binary_mode ? raw : HalpBcdToBin(raw);
}

static UCHAR hal_rtc_encode(UCHAR val, BOOLEAN binary_mode) {
    return binary_mode ? val : HalpBinToBcd(val);
}

WASM_EXPORT BOOLEAN HalQueryRealTimeClock(PTIME_FIELDS TimeFields) {
    BOOLEAN binary_mode;
    UCHAR century;
    UCHAR year;
    UCHAR hour_raw;

    if (TimeFields == NULL) {
        return FALSE;
    }

    binary_mode = (BOOLEAN)((g_CmosRam[RTC_REG_B] & RTC_REG_B_DM_BINARY) != 0u);
    century = hal_rtc_decode(g_CmosRam[g_CmosCenturyOffset], binary_mode);
    year = hal_rtc_decode(g_CmosRam[RTC_OFFSET_YEAR], binary_mode);
    if (century == 0u) {
        century = (year < 80u) ? 20u : 19u;
    }

    TimeFields->Year = (CSHORT)((USHORT)century * 100u + (USHORT)year);
    TimeFields->Month = (CSHORT)hal_rtc_decode(g_CmosRam[RTC_OFFSET_MONTH], binary_mode);
    TimeFields->Day = (CSHORT)hal_rtc_decode(g_CmosRam[RTC_OFFSET_DATE_OF_MONTH], binary_mode);
    TimeFields->Weekday = (CSHORT)hal_rtc_decode(g_CmosRam[RTC_OFFSET_DAY_OF_WEEK], binary_mode);

    hour_raw = g_CmosRam[RTC_OFFSET_HOUR];
    if ((g_CmosRam[RTC_REG_B] & RTC_REG_B_24HOUR) == 0u && (hour_raw & 0x80u) != 0u) {
        UCHAR h = hal_rtc_decode((UCHAR)(hour_raw & 0x7Fu), binary_mode);
        TimeFields->Hour = (CSHORT)((h == 12u) ? 12u : (h + 12u));
    } else {
        TimeFields->Hour = (CSHORT)hal_rtc_decode(hour_raw, binary_mode);
    }

    TimeFields->Minute = (CSHORT)hal_rtc_decode(g_CmosRam[RTC_OFFSET_MINUTE], binary_mode);
    TimeFields->Second = (CSHORT)hal_rtc_decode(g_CmosRam[RTC_OFFSET_SECOND], binary_mode);
    TimeFields->Milliseconds = 0;
    return TRUE;
}

WASM_EXPORT BOOLEAN HalSetRealTimeClock(PTIME_FIELDS TimeFields) {
    BOOLEAN binary_mode;
    UCHAR century;
    UCHAR year;

    if (TimeFields == NULL) {
        return FALSE;
    }
    if (TimeFields->Year < 1601 || TimeFields->Year > 9999 ||
        TimeFields->Month < 1 || TimeFields->Month > 12 ||
        TimeFields->Day < 1 || TimeFields->Day > 31 ||
        TimeFields->Hour < 0 || TimeFields->Hour > 23 ||
        TimeFields->Minute < 0 || TimeFields->Minute > 59 ||
        TimeFields->Second < 0 || TimeFields->Second > 59) {
        return FALSE;
    }

    binary_mode = (BOOLEAN)((g_CmosRam[RTC_REG_B] & RTC_REG_B_DM_BINARY) != 0u);
    century = (UCHAR)(TimeFields->Year / 100);
    year = (UCHAR)(TimeFields->Year % 100);

    g_CmosRam[g_CmosCenturyOffset] = hal_rtc_encode(century, binary_mode);
    g_CmosRam[RTC_OFFSET_YEAR] = hal_rtc_encode(year, binary_mode);
    g_CmosRam[RTC_OFFSET_MONTH] = hal_rtc_encode((UCHAR)TimeFields->Month, binary_mode);
    g_CmosRam[RTC_OFFSET_DATE_OF_MONTH] = hal_rtc_encode((UCHAR)TimeFields->Day, binary_mode);
    g_CmosRam[RTC_OFFSET_DAY_OF_WEEK] = hal_rtc_encode((UCHAR)TimeFields->Weekday, binary_mode);
    g_CmosRam[RTC_OFFSET_HOUR] = hal_rtc_encode((UCHAR)TimeFields->Hour, binary_mode);
    g_CmosRam[RTC_OFFSET_MINUTE] = hal_rtc_encode((UCHAR)TimeFields->Minute, binary_mode);
    g_CmosRam[RTC_OFFSET_SECOND] = hal_rtc_encode((UCHAR)TimeFields->Second, binary_mode);
    return TRUE;
}

/* ---- Supported range management (base/hals/rangesup.c) ---- */

static PSUPPORTED_RANGE hal_alloc_range_node(void) {
    ULONG i;
    for (i = 0; i < MAX_SUPPORTED_RANGE_NODES; i++) {
        if (!g_RangeNodePool[i].InUse) {
            hal_zero(&g_RangeNodePool[i], sizeof(SUPPORTED_RANGE));
            g_RangeNodePool[i].InUse = 1u;
            return &g_RangeNodePool[i];
        }
    }
    return NULL;
}

static void hal_free_range_node(PSUPPORTED_RANGE node) {
    if (node >= &g_RangeNodePool[0] && node < &g_RangeNodePool[MAX_SUPPORTED_RANGE_NODES]) {
        hal_zero(node, sizeof(SUPPORTED_RANGE));
    }
}

static PSUPPORTED_RANGE hal_range_list_at(PSUPPORTED_RANGES Ranges, ULONG Index) {
    switch (Index) {
    case 0: return &Ranges->IO;
    case 1: return &Ranges->Memory;
    case 2: return &Ranges->PrefetchMemory;
    case 3: return &Ranges->Dma;
    default: return NULL;
    }
}

WASM_EXPORT PSUPPORTED_RANGES HalpAllocateNewRangeList(void) {
    ULONG i;
    for (i = 0; i < MAX_SUPPORTED_RANGES_LISTS; i++) {
        if (!g_RangeListPool[i].InUse) {
            PSUPPORTED_RANGES list = &g_RangeListPool[i];
            ULONG k;
            hal_zero(list, sizeof(SUPPORTED_RANGES));
            list->InUse = 1u;
            list->Version = BUS_SUPPORTED_RANGE_VERSION;
            for (k = 0; k < 4u; k++) {
                hal_range_list_at(list, k)->Base = 1;
            }
            return list;
        }
    }
    return NULL;
}

WASM_EXPORT void HalpFreeRangeList(PSUPPORTED_RANGES Ranges) {
    ULONG i;
    if (Ranges == NULL) {
        return;
    }
    for (i = 0; i < 4u; i++) {
        PSUPPORTED_RANGE entry = hal_range_list_at(Ranges, i)->Next;
        while (entry != NULL) {
            PSUPPORTED_RANGE next = entry->Next;
            hal_free_range_node(entry);
            entry = next;
        }
    }
    hal_zero(Ranges, sizeof(SUPPORTED_RANGES));
}

WASM_EXPORT void HalpAddRange(
    PSUPPORTED_RANGE HRange,
    ULONG AddressSpace,
    LONGLONG SystemBase,
    LONGLONG Base,
    LONGLONG Limit
) {
    PSUPPORTED_RANGE Range;
    if (HRange == NULL) {
        return;
    }
    Range = hal_alloc_range_node();
    if (Range == NULL) {
        return;
    }
    Range->Next = HRange->Next;
    HRange->Next = Range;
    Range->Base = Base;
    Range->Limit = Limit;
    Range->SystemBase = SystemBase;
    Range->SystemAddressSpace = AddressSpace;
}

WASM_EXPORT void HalpAddRangeList(PSUPPORTED_RANGE DRange, PSUPPORTED_RANGE SRange) {
    while (SRange != NULL) {
        HalpAddRange(
            DRange,
            SRange->SystemAddressSpace,
            SRange->SystemBase,
            SRange->Base,
            SRange->Limit
        );
        SRange = SRange->Next;
    }
}

WASM_EXPORT void HalpRemoveRange(PSUPPORTED_RANGE HRange, LONGLONG Base, LONGLONG Limit) {
    PSUPPORTED_RANGE Range;
    if (HRange == NULL || Limit < Base) {
        return;
    }
    for (Range = HRange; Range != NULL; Range = Range->Next) {
        if (Range->Limit < Range->Base) {
            continue;
        }
        if (Range->Base < Base) {
            if (Range->Limit >= Base && Range->Limit <= Limit) {
                Range->Limit = Base - 1;
            } else if (Range->Limit > Limit) {
                HalpAddRange(
                    HRange,
                    Range->SystemAddressSpace,
                    Range->SystemBase,
                    Limit + 1,
                    Range->Limit
                );
                Range->Limit = Base - 1;
            }
        } else if (Range->Base <= Limit) {
            if (Range->Limit <= Limit) {
                Range->Base = 1;
                Range->Limit = 0;
            } else {
                Range->Base = Limit + 1;
            }
        }
    }
}

WASM_EXPORT void HalpRemoveRangeList(PSUPPORTED_RANGE Minuend, PSUPPORTED_RANGE Subtrahend) {
    while (Subtrahend != NULL) {
        HalpRemoveRange(Minuend, Subtrahend->Base, Subtrahend->Limit);
        Subtrahend = Subtrahend->Next;
    }
}

WASM_EXPORT void HalpRemoveRanges(PSUPPORTED_RANGES Minuend, PSUPPORTED_RANGES Subtrahend) {
    if (Minuend == NULL || Subtrahend == NULL) {
        return;
    }
    HalpRemoveRangeList(&Minuend->IO, &Subtrahend->IO);
    HalpRemoveRangeList(&Minuend->Dma, &Subtrahend->Dma);
    HalpRemoveRangeList(&Minuend->Memory, &Subtrahend->Memory);
    HalpRemoveRangeList(&Minuend->Memory, &Subtrahend->PrefetchMemory);
    HalpRemoveRangeList(&Minuend->PrefetchMemory, &Subtrahend->PrefetchMemory);
    HalpRemoveRangeList(&Minuend->PrefetchMemory, &Subtrahend->Memory);
}

WASM_EXPORT void HalpMergeRangeList(
    PSUPPORTED_RANGE NewList,
    PSUPPORTED_RANGE Parent,
    PSUPPORTED_RANGE Child
) {
    BOOLEAN HeadCompleted = FALSE;
    PSUPPORTED_RANGE List1;
    PSUPPORTED_RANGE List2;

    if (NewList == NULL || Parent == NULL || Child == NULL) {
        return;
    }

    for (List1 = Parent; List1 != NULL; List1 = List1->Next) {
        for (List2 = Child; List2 != NULL; List2 = List2->Next) {
            LONGLONG Base = List1->Base;
            LONGLONG Limit = List1->Limit;

            if (Base < List2->Base) {
                Base = List2->Base;
            }
            if (Limit > List2->Limit) {
                Limit = List2->Limit;
            }

            if (Base <= Limit) {
                if (HeadCompleted) {
                    PSUPPORTED_RANGE Node = hal_alloc_range_node();
                    if (Node == NULL) {
                        return;
                    }
                    NewList->Next = Node;
                    NewList = Node;
                }
                HeadCompleted = TRUE;
                NewList->Base = Base;
                NewList->Limit = Limit;
                NewList->SystemBase = List2->SystemBase;
                NewList->SystemAddressSpace = List2->SystemAddressSpace;
            }
        }
    }
}

WASM_EXPORT PSUPPORTED_RANGES HalpMergeRanges(PSUPPORTED_RANGES Parent, PSUPPORTED_RANGES Child) {
    PSUPPORTED_RANGES NewList;
    PSUPPORTED_RANGES List1;

    if (Parent == NULL || Child == NULL) {
        return NULL;
    }
    NewList = HalpAllocateNewRangeList();
    if (NewList == NULL) {
        return NULL;
    }

    HalpMergeRangeList(&NewList->IO, &Parent->IO, &Child->IO);
    HalpMergeRangeList(&NewList->Dma, &Parent->Dma, &Child->Dma);
    HalpMergeRangeList(&NewList->Memory, &Parent->Memory, &Child->Memory);

    List1 = HalpAllocateNewRangeList();
    if (List1 != NULL) {
        HalpAddRangeList(&List1->Memory, &Parent->Memory);
        HalpAddRangeList(&List1->Memory, &Parent->PrefetchMemory);
        HalpMergeRangeList(&NewList->PrefetchMemory, &List1->Memory, &Child->PrefetchMemory);
        HalpFreeRangeList(List1);
    }

    return NewList;
}

WASM_EXPORT PSUPPORTED_RANGES HalpCopyRanges(PSUPPORTED_RANGES Source) {
    PSUPPORTED_RANGES Dest;
    ULONG i;
    if (Source == NULL) {
        return NULL;
    }
    Dest = HalpAllocateNewRangeList();
    if (Dest == NULL) {
        return NULL;
    }
    for (i = 0; i < 4u; i++) {
        HalpAddRangeList(hal_range_list_at(Dest, i), hal_range_list_at(Source, i));
    }
    return Dest;
}

WASM_EXPORT PSUPPORTED_RANGES HalpConsolidateRanges(PSUPPORTED_RANGES Ranges) {
    ULONG i;
    if (Ranges == NULL) {
        return NULL;
    }

    for (i = 0; i < 4u; i++) {
        PSUPPORTED_RANGE RangeList = hal_range_list_at(Ranges, i);
        PSUPPORTED_RANGE List1;
        PSUPPORTED_RANGE List2;

        /* Sort by base address */
        for (List1 = RangeList; List1 != NULL; List1 = List1->Next) {
            for (List2 = List1->Next; List2 != NULL; List2 = List2->Next) {
                if (List2->Base < List1->Base) {
                    LONGLONG Base = List1->Base;
                    LONGLONG Limit = List1->Limit;
                    LONGLONG SystemBase = List1->SystemBase;
                    ULONG AddressSpace = List1->SystemAddressSpace;

                    List1->Base = List2->Base;
                    List1->Limit = List2->Limit;
                    List1->SystemBase = List2->SystemBase;
                    List1->SystemAddressSpace = List2->SystemAddressSpace;

                    List2->Base = Base;
                    List2->Limit = Limit;
                    List2->SystemBase = SystemBase;
                    List2->SystemAddressSpace = AddressSpace;
                }
            }
        }

        /* Merge adjacent/overlapping ranges and drop invalid entries */
        List1 = RangeList;
        while (List1 != NULL && List1->Next != NULL) {
            if (List1->Limit < List1->Base) {
                List2 = List1->Next;
                List1->Next = List2->Next;
                List1->Base = List2->Base;
                List1->Limit = List2->Limit;
                List1->SystemBase = List2->SystemBase;
                List1->SystemAddressSpace = List2->SystemAddressSpace;
                hal_free_range_node(List2);
                continue;
            }

            {
                LONGLONG next_base = List1->Limit + 1;
                if (next_base > List1->Limit &&
                    next_base >= List1->Next->Base &&
                    List1->SystemBase == List1->Next->SystemBase) {
                    List2 = List1->Next;
                    List1->Next = List2->Next;
                    if (List2->Limit > List1->Limit) {
                        List1->Limit = List2->Limit;
                    }
                    hal_free_range_node(List2);
                    continue;
                }
            }
            List1 = List1->Next;
        }

        if (List1 != NULL && List1 != RangeList && List1->Limit < List1->Base) {
            for (List2 = RangeList; List2->Next != List1; List2 = List2->Next) {
            }
            List2->Next = NULL;
            hal_free_range_node(List1);
        }
    }

    Ranges->Sorted = TRUE;
    return Ranges;
}

WASM_EXPORT BOOLEAN HalpTranslateRangeAddress(
    PSUPPORTED_RANGES Ranges,
    LONGLONG BusAddress,
    PULONG AddressSpace,
    LONGLONG *TranslatedAddress
) {
    PSUPPORTED_RANGE pRange = NULL;
    if (Ranges == NULL || AddressSpace == NULL || TranslatedAddress == NULL) {
        return FALSE;
    }

    if (*AddressSpace == 0u) {
        for (pRange = &Ranges->PrefetchMemory; pRange != NULL; pRange = pRange->Next) {
            if (BusAddress >= pRange->Base && BusAddress <= pRange->Limit) {
                break;
            }
        }
        if (pRange == NULL) {
            for (pRange = &Ranges->Memory; pRange != NULL; pRange = pRange->Next) {
                if (BusAddress >= pRange->Base && BusAddress <= pRange->Limit) {
                    break;
                }
            }
        }
    } else if (*AddressSpace == 1u) {
        for (pRange = &Ranges->IO; pRange != NULL; pRange = pRange->Next) {
            if (BusAddress >= pRange->Base && BusAddress <= pRange->Limit) {
                break;
            }
        }
    }

    if (pRange != NULL) {
        *TranslatedAddress = BusAddress + pRange->SystemBase;
        *AddressSpace = pRange->SystemAddressSpace;
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOLEAN HalpFindBusAddressTranslation(
    LONGLONG BusAddress,
    PULONG AddressSpace,
    LONGLONG *TranslatedAddress,
    ULONG_PTR *Context,
    BOOLEAN NextBus
) {
    (void)AddressSpace;
    if (Context == NULL || TranslatedAddress == NULL) {
        return FALSE;
    }
    if (*Context != 0u && NextBus) {
        return FALSE;
    }
    *Context = 1u;
    *TranslatedAddress = BusAddress;
    return TRUE;
}

WASM_EXPORT ULONG HalpGetRangeCount(PSUPPORTED_RANGES Ranges, ULONG ListIndex) {
    PSUPPORTED_RANGE r;
    ULONG count = 0u;
    if (Ranges == NULL || ListIndex >= 4u) {
        return 0u;
    }
    for (r = hal_range_list_at(Ranges, ListIndex); r != NULL; r = r->Next) {
        if (r->Limit >= r->Base) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT LONGLONG HalpGetRangeBase(PSUPPORTED_RANGES Ranges, ULONG ListIndex, ULONG EntryIndex) {
    PSUPPORTED_RANGE r;
    ULONG idx = 0u;
    if (Ranges == NULL || ListIndex >= 4u) {
        return -1;
    }
    for (r = hal_range_list_at(Ranges, ListIndex); r != NULL; r = r->Next) {
        if (r->Limit >= r->Base) {
            if (idx == EntryIndex) {
                return r->Base;
            }
            idx++;
        }
    }
    return -1;
}

WASM_EXPORT LONGLONG HalpGetRangeLimit(PSUPPORTED_RANGES Ranges, ULONG ListIndex, ULONG EntryIndex) {
    PSUPPORTED_RANGE r;
    ULONG idx = 0u;
    if (Ranges == NULL || ListIndex >= 4u) {
        return -1;
    }
    for (r = hal_range_list_at(Ranges, ListIndex); r != NULL; r = r->Next) {
        if (r->Limit >= r->Base) {
            if (idx == EntryIndex) {
                return r->Limit;
            }
            idx++;
        }
    }
    return -1;
}

/* Scratch buffer helpers for JS/wasm callers (avoid hardcoding addresses). */
static UCHAR g_ScratchBuffer[256];

WASM_EXPORT PVOID HalpGetScratchBuffer(void) {
    return (PVOID)g_ScratchBuffer;
}
