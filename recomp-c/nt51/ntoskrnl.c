/*
 * NT 5.1 (Windows XP) ntoskrnl.exe core Ke/Ex/Mm/Ob/Ps/Se RTL C slice
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/inc/ke.h:       KOBJECTS, CLOCK_QUANTUM_DECREMENT,
 *                               READY_SKIP_QUANTUM, THREAD_QUANTUM
 *   - base/ntos/ke/eventobj.c:  KeInitializeEvent, KeInitializeEventPair,
 *                               KeClearEvent, KeReadStateEvent
 *   - base/ntos/ke/semphobj.c:  KeInitializeSemaphore, KeReadStateSemaphore
 *   - base/ntos/ke/mutntobj.c:  KeInitializeMutex, KeReadStateMutant
 *   - base/ntos/ke/dpcobj.c:    KeInitializeDpc
 *   - base/ntos/ke/timerobj.c:  KeInitializeTimer, KeInitializeTimerEx,
 *                               KeClearTimer, KeReadStateTimer
 *   - base/ntos/ex/luid.c:      ExpLuid, ExpLuidIncrement,
 *                               ExLuidInitialization,
 *                               ExAllocateLocallyUniqueId
 *   - base/ntos/ex/zone.c:      ExInitializeZone, ExExtendZone,
 *                               ExAllocateFromZone, ExFreeToZone
 *   - base/ntos/mm/mi.h:        MM_READONLY..MM_NOACCESS,
 *                               MM_INVALID_PROTECTION
 *   - base/ntos/mm/miglobal.c:  MmProtectToValue[32],
 *                               MmMakeProtectNotWriteCopy[32]
 *   - base/ntos/mm/mmsup.c:     MmUserProtectionToMask1[16],
 *                               MmUserProtectionToMask2[16],
 *                               MiMakeProtectionMask
 *   - base/ntos/inc/ob.h:       NUMBER_HASH_BUCKETS (37)
 *   - base/ntos/ob/obdir.c:     ObpComputeHashIndex (from
 *                               ObpLookupDirectoryEntry)
 *   - base/ntos/ob/obsdata.c:   ObpHashBuffer
 *   - base/ntos/ps/psquery.c:   PspPriorityTable[7]
 *   - base/ntos/ps/psinit.c:    PspFixedQuantums[6], PspVariableQuantums[6],
 *                               PspJobSchedulingClasses[10]
 *   - base/ntos/se/privileg.c:  SepPrivilegeCheck (logic extracted to
 *                               SeCheckPrivilegeSet)
 *   - base/ntos/rtl/sertl.c:    RtlMapGenericMask, RtlValidSid,
 *                               RtlEqualSid, RtlEqualPrefixSid,
 *                               RtlLengthRequiredSid, RtlInitializeSid
 *   - base/ntos/rtl/splay.c:    RtlSplay
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t   BOOLEAN;
typedef uint8_t   UCHAR;
typedef int8_t    CCHAR;
typedef int8_t    SCHAR;
typedef char      CHAR;
typedef uint16_t  USHORT;
typedef uint16_t  WCHAR;
typedef uint32_t  ULONG;
typedef int32_t   LONG;
typedef int32_t   KPRIORITY;
typedef int32_t   NTSTATUS;
typedef uint32_t  ACCESS_MASK;
typedef uint64_t  ULONGLONG;
typedef int64_t   LONGLONG;
typedef uintptr_t ULONG_PTR;

typedef void *PVOID;
typedef CHAR *PCH;
typedef UCHAR *PUCHAR;
typedef ULONG *PULONG;

#define TRUE  1u
#define FALSE 0u
#ifndef NULL
#define NULL ((void *)0)
#endif

#define STATUS_SUCCESS           ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL      ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_PARAMETER ((NTSTATUS)0xC000000D)

/* ---- List and splay primitives ---- */

typedef struct _LIST_ENTRY {
    struct _LIST_ENTRY *Flink;
    struct _LIST_ENTRY *Blink;
} LIST_ENTRY, *PLIST_ENTRY;

typedef struct _SINGLE_LIST_ENTRY {
    struct _SINGLE_LIST_ENTRY *Next;
} SINGLE_LIST_ENTRY, *PSINGLE_LIST_ENTRY;

static inline void InitializeListHead(PLIST_ENTRY ListHead) {
    ListHead->Flink = ListHead;
    ListHead->Blink = ListHead;
}

typedef struct _RTL_SPLAY_LINKS {
    struct _RTL_SPLAY_LINKS *Parent;
    struct _RTL_SPLAY_LINKS *LeftChild;
    struct _RTL_SPLAY_LINKS *RightChild;
} RTL_SPLAY_LINKS, *PRTL_SPLAY_LINKS;

#define RtlIsLeftChild(Links)  (((PRTL_SPLAY_LINKS)(Links))->Parent->LeftChild == (PRTL_SPLAY_LINKS)(Links))
#define RtlIsRightChild(Links) (((PRTL_SPLAY_LINKS)(Links))->Parent->RightChild == (PRTL_SPLAY_LINKS)(Links))
#define RtlIsRoot(Links)       (((PRTL_SPLAY_LINKS)(Links))->Parent == (PRTL_SPLAY_LINKS)(Links))
#define RtlParent(Links)       (((PRTL_SPLAY_LINKS)(Links))->Parent)

#define ParentsChildPointerAddress(Links) \
    (RtlIsLeftChild(Links) ? &(((Links)->Parent)->LeftChild) : &(((Links)->Parent)->RightChild))

/* ---- Ke: dispatcher and control objects ---- */

/* base/ntos/inc/ke.h */
#define CLOCK_QUANTUM_DECREMENT 3
#define READY_SKIP_QUANTUM      2
#define THREAD_QUANTUM          (READY_SKIP_QUANTUM * CLOCK_QUANTUM_DECREMENT)

typedef enum _KOBJECTS {
    EventNotificationObject    = 0,
    EventSynchronizationObject = 1,
    MutantObject               = 2,
    ProcessObject              = 3,
    QueueObject                = 4,
    SemaphoreObject            = 5,
    ThreadObject               = 6,
    Spare1Object               = 7,
    TimerNotificationObject    = 8,
    TimerSynchronizationObject = 9,
    Spare2Object               = 10,
    Spare3Object               = 11,
    Spare4Object               = 12,
    Spare5Object               = 13,
    Spare6Object               = 14,
    Spare7Object               = 15,
    Spare8Object               = 16,
    Spare9Object               = 17,
    ApcObject,
    DpcObject,
    DeviceQueueObject,
    EventPairObject,
    InterruptObject,
    ProfileObject
} KOBJECTS;

typedef enum _EVENT_TYPE {
    NotificationEvent    = 0,
    SynchronizationEvent = 1
} EVENT_TYPE;

typedef enum _TIMER_TYPE {
    NotificationTimer    = 0,
    SynchronizationTimer = 1
} TIMER_TYPE;

typedef enum _KDPC_IMPORTANCE {
    LowImportance    = 0,
    MediumImportance = 1,
    HighImportance   = 2
} KDPC_IMPORTANCE;

typedef union _LARGE_INTEGER {
    struct {
        ULONG LowPart;
        LONG  HighPart;
    };
    LONGLONG QuadPart;
} LARGE_INTEGER, *PLARGE_INTEGER;

typedef union _ULARGE_INTEGER {
    struct {
        ULONG LowPart;
        ULONG HighPart;
    };
    ULONGLONG QuadPart;
} ULARGE_INTEGER;

typedef struct _DISPATCHER_HEADER {
    UCHAR      Type;
    UCHAR      Absolute;
    UCHAR      Size;
    UCHAR      Inserted;
    LONG       SignalState;
    LIST_ENTRY WaitListHead;
} DISPATCHER_HEADER;

typedef struct _KEVENT {
    DISPATCHER_HEADER Header;
} KEVENT, *PRKEVENT;

typedef struct _KEVENT_PAIR {
    USHORT Type;
    USHORT Size;
    KEVENT EventLow;
    KEVENT EventHigh;
} KEVENT_PAIR, *PKEVENT_PAIR;

typedef struct _KSEMAPHORE {
    DISPATCHER_HEADER Header;
    LONG              Limit;
} KSEMAPHORE, *PRKSEMAPHORE;

typedef struct _KMUTANT {
    DISPATCHER_HEADER Header;
    LIST_ENTRY        MutantListEntry;
    PVOID             OwnerThread;
    BOOLEAN           Abandoned;
    UCHAR             ApcDisable;
    UCHAR             Pad[2];
} KMUTANT, *PRKMUTANT;

typedef struct _KDPC {
    USHORT             Type;
    UCHAR              Number;
    UCHAR              Importance;
    LIST_ENTRY         DpcListEntry;
    PVOID              DeferredRoutine;
    PVOID              DeferredContext;
    PVOID              SystemArgument1;
    PVOID              SystemArgument2;
    PVOID              Lock;
} KDPC, *PRKDPC;

typedef struct _KTIMER {
    DISPATCHER_HEADER Header;
    ULARGE_INTEGER    DueTime;
    LIST_ENTRY        TimerListEntry;
    PRKDPC            Dpc;
    LONG              Period;
} KTIMER, *PKTIMER;

/* base/ntos/ke/eventobj.c */
WASM_EXPORT void KeInitializeEvent(PRKEVENT Event, ULONG Type, ULONG State) {
    Event->Header.Type = (UCHAR)Type;
    Event->Header.Size = (UCHAR)(sizeof(KEVENT) / sizeof(LONG));
    Event->Header.SignalState = (LONG)State;
    InitializeListHead(&Event->Header.WaitListHead);
}

WASM_EXPORT void KeInitializeEventPair(PKEVENT_PAIR EventPair) {
    EventPair->Type = (USHORT)EventPairObject;
    EventPair->Size = (USHORT)sizeof(KEVENT_PAIR);
    KeInitializeEvent(&EventPair->EventLow, SynchronizationEvent, FALSE);
    KeInitializeEvent(&EventPair->EventHigh, SynchronizationEvent, FALSE);
}

WASM_EXPORT void KeClearEvent(PRKEVENT Event) {
    Event->Header.SignalState = 0;
}

WASM_EXPORT LONG KeReadStateEvent(PRKEVENT Event) {
    return Event->Header.SignalState;
}

WASM_EXPORT LONG KeSetEventSignal(PRKEVENT Event, LONG NewState) {
    LONG OldState = Event->Header.SignalState;
    Event->Header.SignalState = NewState;
    return OldState;
}

/* base/ntos/ke/semphobj.c */
WASM_EXPORT void KeInitializeSemaphore(PRKSEMAPHORE Semaphore, LONG Count, LONG Limit) {
    Semaphore->Header.Type = SemaphoreObject;
    Semaphore->Header.Size = (UCHAR)(sizeof(KSEMAPHORE) / sizeof(LONG));
    Semaphore->Header.SignalState = Count;
    InitializeListHead(&Semaphore->Header.WaitListHead);
    Semaphore->Limit = Limit;
}

WASM_EXPORT LONG KeReadStateSemaphore(PRKSEMAPHORE Semaphore) {
    return Semaphore->Header.SignalState;
}

/* base/ntos/ke/mutntobj.c */
WASM_EXPORT void KeInitializeMutex(PRKMUTANT Mutant, ULONG Level) {
    (void)Level;
    Mutant->Header.Type = MutantObject;
    Mutant->Header.Size = (UCHAR)(sizeof(KMUTANT) / sizeof(LONG));
    Mutant->Header.SignalState = 1;
    InitializeListHead(&Mutant->Header.WaitListHead);
    Mutant->OwnerThread = NULL;
    Mutant->Abandoned = FALSE;
    Mutant->ApcDisable = 1;
}

WASM_EXPORT LONG KeReadStateMutant(PRKMUTANT Mutant) {
    return Mutant->Header.SignalState;
}

/* base/ntos/ke/dpcobj.c */
WASM_EXPORT void KeInitializeDpc(PRKDPC Dpc, PVOID DeferredRoutine, PVOID DeferredContext) {
    Dpc->Type = DpcObject;
    Dpc->Number = 0;
    Dpc->Importance = MediumImportance;
    Dpc->DeferredRoutine = DeferredRoutine;
    Dpc->DeferredContext = DeferredContext;
    Dpc->Lock = NULL;
}

/* base/ntos/ke/timerobj.c */
WASM_EXPORT void KeInitializeTimerEx(PKTIMER Timer, ULONG Type) {
    Timer->Header.Type = (UCHAR)(TimerNotificationObject + Type);
    Timer->Header.Inserted = FALSE;
    Timer->Header.Size = (UCHAR)(sizeof(KTIMER) / sizeof(LONG));
    Timer->Header.SignalState = FALSE;
    InitializeListHead(&Timer->Header.WaitListHead);
    Timer->DueTime.QuadPart = 0;
    Timer->Period = 0;
}

WASM_EXPORT void KeInitializeTimer(PKTIMER Timer) {
    KeInitializeTimerEx(Timer, NotificationTimer);
}

WASM_EXPORT void KeClearTimer(PKTIMER Timer) {
    Timer->Header.SignalState = 0;
}

WASM_EXPORT LONG KeReadStateTimer(PKTIMER Timer) {
    return Timer->Header.SignalState;
}

/* ---- Ex: LUID and Zone allocator ---- */

/* base/ntos/ex/luid.c */
typedef struct _LUID {
    ULONG LowPart;
    LONG  HighPart;
} LUID, *PLUID;

static LARGE_INTEGER ExpLuid = { .LowPart = 1001u, .HighPart = 0 };
static const LARGE_INTEGER ExpLuidIncrement = { .LowPart = 1u, .HighPart = 0 };

WASM_EXPORT ULONG ExLuidInitialization(void) {
    ExpLuid.LowPart = 1001u;
    ExpLuid.HighPart = 0;
    return TRUE;
}

WASM_EXPORT NTSTATUS ExAllocateLocallyUniqueId(PLUID Luid) {
    if (Luid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    Luid->LowPart = ExpLuid.LowPart;
    Luid->HighPart = ExpLuid.HighPart;
    ExpLuid.QuadPart += ExpLuidIncrement.QuadPart;
    return STATUS_SUCCESS;
}

/* base/ntos/ex/zone.c */
typedef struct _ZONE_SEGMENT_HEADER {
    SINGLE_LIST_ENTRY SegmentList;
    PVOID             Reserved;
} ZONE_SEGMENT_HEADER, *PZONE_SEGMENT_HEADER;

typedef struct _ZONE_HEADER {
    SINGLE_LIST_ENTRY FreeList;
    SINGLE_LIST_ENTRY SegmentList;
    ULONG             BlockSize;
    ULONG             TotalSegmentSize;
} ZONE_HEADER, *PZONE_HEADER;

WASM_EXPORT NTSTATUS ExInitializeZone(
    PZONE_HEADER Zone,
    ULONG BlockSize,
    PVOID InitialSegment,
    ULONG InitialSegmentSize
) {
    ULONG i;
    PCH p;

    if (Zone == NULL || InitialSegment == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((BlockSize & 7u) || BlockSize == 0u ||
        ((ULONG_PTR)InitialSegment & 7u) ||
        (BlockSize > InitialSegmentSize)) {
        return STATUS_INVALID_PARAMETER;
    }

    Zone->BlockSize = BlockSize;
    Zone->SegmentList.Next = &((PZONE_SEGMENT_HEADER)InitialSegment)->SegmentList;
    ((PZONE_SEGMENT_HEADER)InitialSegment)->SegmentList.Next = NULL;
    ((PZONE_SEGMENT_HEADER)InitialSegment)->Reserved = NULL;
    Zone->FreeList.Next = NULL;

    p = (PCH)InitialSegment + sizeof(ZONE_SEGMENT_HEADER);
    for (i = (ULONG)sizeof(ZONE_SEGMENT_HEADER);
         i <= InitialSegmentSize - BlockSize;
         i += BlockSize) {
        ((PSINGLE_LIST_ENTRY)p)->Next = Zone->FreeList.Next;
        Zone->FreeList.Next = (PSINGLE_LIST_ENTRY)p;
        p += BlockSize;
    }
    Zone->TotalSegmentSize = i;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS ExExtendZone(PZONE_HEADER Zone, PVOID Segment, ULONG SegmentSize) {
    ULONG i;
    PCH p;

    if (Zone == NULL || Segment == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (((ULONG_PTR)Segment & 7u) || (SegmentSize & 7u) ||
        Zone->BlockSize == 0u || (Zone->BlockSize > SegmentSize)) {
        return STATUS_UNSUCCESSFUL;
    }

    ((PZONE_SEGMENT_HEADER)Segment)->SegmentList.Next = Zone->SegmentList.Next;
    Zone->SegmentList.Next = &((PZONE_SEGMENT_HEADER)Segment)->SegmentList;

    p = (PCH)Segment + sizeof(ZONE_SEGMENT_HEADER);
    for (i = (ULONG)sizeof(ZONE_SEGMENT_HEADER);
         i <= SegmentSize - Zone->BlockSize;
         i += Zone->BlockSize) {
        ((PSINGLE_LIST_ENTRY)p)->Next = Zone->FreeList.Next;
        Zone->FreeList.Next = (PSINGLE_LIST_ENTRY)p;
        p += Zone->BlockSize;
    }
    Zone->TotalSegmentSize += i;
    return STATUS_SUCCESS;
}

WASM_EXPORT PVOID ExAllocateFromZone(PZONE_HEADER Zone) {
    PSINGLE_LIST_ENTRY Entry;
    if (Zone == NULL || Zone->FreeList.Next == NULL) {
        return NULL;
    }
    Entry = Zone->FreeList.Next;
    Zone->FreeList.Next = Entry->Next;
    return (PVOID)Entry;
}

WASM_EXPORT PVOID ExFreeToZone(PZONE_HEADER Zone, PVOID Block) {
    PSINGLE_LIST_ENTRY Entry;
    if (Zone == NULL || Block == NULL) {
        return NULL;
    }
    Entry = (PSINGLE_LIST_ENTRY)Block;
    Entry->Next = Zone->FreeList.Next;
    Zone->FreeList.Next = Entry;
    return (PVOID)Entry->Next;
}

/* ---- Mm: page protection masks and tables ---- */

/* public/sdk/inc/winnt.h */
#define PAGE_NOACCESS          0x01u
#define PAGE_READONLY          0x02u
#define PAGE_READWRITE         0x04u
#define PAGE_WRITECOPY         0x08u
#define PAGE_EXECUTE           0x10u
#define PAGE_EXECUTE_READ      0x20u
#define PAGE_EXECUTE_READWRITE 0x40u
#define PAGE_EXECUTE_WRITECOPY 0x80u
#define PAGE_GUARD             0x100u
#define PAGE_NOCACHE           0x200u

/* base/ntos/mm/mi.h */
#define MM_READONLY          1u
#define MM_EXECUTE           2u
#define MM_EXECUTE_READ      3u
#define MM_READWRITE         4u
#define MM_WRITECOPY         5u
#define MM_EXECUTE_READWRITE 6u
#define MM_EXECUTE_WRITECOPY 7u
#define MM_NOCACHE           0x8u
#define MM_GUARD_PAGE        0x10u
#define MM_NOACCESS          0x18u
#define MM_INVALID_PROTECTION ((ULONG)-1)

/* base/ntos/mm/miglobal.c */
static const ULONG MmProtectToValue[32] = {
    PAGE_NOACCESS,
    PAGE_READONLY,
    PAGE_EXECUTE,
    PAGE_EXECUTE_READ,
    PAGE_READWRITE,
    PAGE_WRITECOPY,
    PAGE_EXECUTE_READWRITE,
    PAGE_EXECUTE_WRITECOPY,
    PAGE_NOACCESS,
    PAGE_NOCACHE | PAGE_READONLY,
    PAGE_NOCACHE | PAGE_EXECUTE,
    PAGE_NOCACHE | PAGE_EXECUTE_READ,
    PAGE_NOCACHE | PAGE_READWRITE,
    PAGE_NOCACHE | PAGE_WRITECOPY,
    PAGE_NOCACHE | PAGE_EXECUTE_READWRITE,
    PAGE_NOCACHE | PAGE_EXECUTE_WRITECOPY,
    PAGE_NOACCESS,
    PAGE_GUARD | PAGE_READONLY,
    PAGE_GUARD | PAGE_EXECUTE,
    PAGE_GUARD | PAGE_EXECUTE_READ,
    PAGE_GUARD | PAGE_READWRITE,
    PAGE_GUARD | PAGE_WRITECOPY,
    PAGE_GUARD | PAGE_EXECUTE_READWRITE,
    PAGE_GUARD | PAGE_EXECUTE_WRITECOPY,
    PAGE_NOACCESS,
    PAGE_NOCACHE | PAGE_GUARD | PAGE_READONLY,
    PAGE_NOCACHE | PAGE_GUARD | PAGE_EXECUTE,
    PAGE_NOCACHE | PAGE_GUARD | PAGE_EXECUTE_READ,
    PAGE_NOCACHE | PAGE_GUARD | PAGE_READWRITE,
    PAGE_NOCACHE | PAGE_GUARD | PAGE_WRITECOPY,
    PAGE_NOCACHE | PAGE_GUARD | PAGE_EXECUTE_READWRITE,
    PAGE_NOCACHE | PAGE_GUARD | PAGE_EXECUTE_WRITECOPY
};

static const ULONG MmMakeProtectNotWriteCopy[32] = {
    MM_NOACCESS,
    MM_READONLY,
    MM_EXECUTE,
    MM_EXECUTE_READ,
    MM_READWRITE,
    MM_READWRITE,
    MM_EXECUTE_READWRITE,
    MM_EXECUTE_READWRITE,
    MM_NOACCESS,
    MM_NOCACHE | MM_READONLY,
    MM_NOCACHE | MM_EXECUTE,
    MM_NOCACHE | MM_EXECUTE_READ,
    MM_NOCACHE | MM_READWRITE,
    MM_NOCACHE | MM_READWRITE,
    MM_NOCACHE | MM_EXECUTE_READWRITE,
    MM_NOCACHE | MM_EXECUTE_READWRITE,
    MM_NOACCESS,
    MM_GUARD_PAGE | MM_READONLY,
    MM_GUARD_PAGE | MM_EXECUTE,
    MM_GUARD_PAGE | MM_EXECUTE_READ,
    MM_GUARD_PAGE | MM_READWRITE,
    MM_GUARD_PAGE | MM_READWRITE,
    MM_GUARD_PAGE | MM_EXECUTE_READWRITE,
    MM_GUARD_PAGE | MM_EXECUTE_WRITECOPY,
    MM_NOACCESS,
    MM_NOCACHE | MM_GUARD_PAGE | MM_READONLY,
    MM_NOCACHE | MM_GUARD_PAGE | MM_EXECUTE,
    MM_NOCACHE | MM_GUARD_PAGE | MM_EXECUTE_READ,
    MM_NOCACHE | MM_GUARD_PAGE | MM_READWRITE,
    MM_NOCACHE | MM_GUARD_PAGE | MM_READWRITE,
    MM_NOCACHE | MM_GUARD_PAGE | MM_EXECUTE_READWRITE,
    MM_NOCACHE | MM_GUARD_PAGE | MM_EXECUTE_READWRITE
};

/* base/ntos/mm/mmsup.c */
static const CCHAR MmUserProtectionToMask1[16] = {
    0,
    (CCHAR)MM_NOACCESS,
    (CCHAR)MM_READONLY,
    -1,
    (CCHAR)MM_READWRITE,
    -1,
    -1,
    -1,
    (CCHAR)MM_WRITECOPY,
    -1,
    -1,
    -1,
    -1,
    -1,
    -1,
    -1
};

static const CCHAR MmUserProtectionToMask2[16] = {
    0,
    (CCHAR)MM_EXECUTE,
    (CCHAR)MM_EXECUTE_READ,
    -1,
    (CCHAR)MM_EXECUTE_READWRITE,
    -1,
    -1,
    -1,
    (CCHAR)MM_EXECUTE_WRITECOPY,
    -1,
    -1,
    -1,
    -1,
    -1,
    -1,
    -1
};

WASM_EXPORT ULONG MiMakeProtectionMask(ULONG Protect) {
    ULONG Field1;
    ULONG Field2;
    ULONG ProtectCode;

    if (Protect >= (PAGE_NOCACHE * 2u)) {
        return MM_INVALID_PROTECTION;
    }

    Field1 = Protect & 0xFu;
    Field2 = (Protect >> 4) & 0xFu;

    if (Field1 == 0u) {
        if (Field2 == 0u) {
            return MM_INVALID_PROTECTION;
        }
        ProtectCode = (ULONG)(LONG)MmUserProtectionToMask2[Field2];
    } else {
        if (Field2 != 0u) {
            return MM_INVALID_PROTECTION;
        }
        ProtectCode = (ULONG)(LONG)MmUserProtectionToMask1[Field1];
    }

    if (ProtectCode == (ULONG)-1) {
        return MM_INVALID_PROTECTION;
    }

    if (Protect & PAGE_GUARD) {
        if (ProtectCode == MM_NOACCESS) {
            return MM_INVALID_PROTECTION;
        }
        ProtectCode |= MM_GUARD_PAGE;
    }

    if (Protect & PAGE_NOCACHE) {
        if (ProtectCode == MM_NOACCESS) {
            return MM_INVALID_PROTECTION;
        }
        ProtectCode |= MM_NOCACHE;
    }

    return ProtectCode;
}

WASM_EXPORT ULONG MmProtectMaskToValue(ULONG ProtectCode) {
    return MmProtectToValue[ProtectCode & 31u];
}

WASM_EXPORT ULONG MmProtectMaskNotWriteCopy(ULONG ProtectCode) {
    return MmMakeProtectNotWriteCopy[ProtectCode & 31u];
}

/* ---- Ob: directory name hash and buffer hash ---- */

/* base/ntos/inc/ob.h */
#define NUMBER_HASH_BUCKETS 37u

/* base/ntos/ob/obdir.c (hash loop from ObpLookupDirectoryEntry) */
WASM_EXPORT ULONG ObpComputeHashIndex(const WCHAR *Buffer, ULONG WcharLength) {
    ULONG HashIndex = 0u;
    if (Buffer == NULL) {
        return 0u;
    }
    while (WcharLength--) {
        WCHAR Wchar = *Buffer++;
        HashIndex += (HashIndex << 1) + (HashIndex >> 1);
        if (Wchar >= (WCHAR)'a' && Wchar <= (WCHAR)'z') {
            HashIndex += (ULONG)(Wchar - (WCHAR)('a' - 'A'));
        } else {
            HashIndex += (ULONG)Wchar;
        }
    }
    return HashIndex % NUMBER_HASH_BUCKETS;
}

/* base/ntos/ob/obsdata.c */
static inline ULONG rotl32(ULONG x, ULONG shift) {
    return (x << shift) | (x >> (32u - shift));
}

WASM_EXPORT ULONG ObpHashBuffer(const void *Data, ULONG Length) {
    const UCHAR *Bufferp = (const UCHAR *)Data;
    const UCHAR *BufferEndp;
    ULONG WholeLen;
    ULONG Result = 0u;
    ULONG i;

    if (Data == NULL || Length == 0u) {
        return 0u;
    }

    BufferEndp = Bufferp + Length;
    WholeLen = Length & ~3u;

    for (i = 0u; i < WholeLen; i += 4u) {
        ULONG Word = ((ULONG)Bufferp[i]) |
                     ((ULONG)Bufferp[i + 1u] << 8) |
                     ((ULONG)Bufferp[i + 2u] << 16) |
                     ((ULONG)Bufferp[i + 3u] << 24);
        Result ^= Word;
        Result = rotl32(Result, 3u);
    }

    Bufferp += WholeLen;
    while (Bufferp < BufferEndp) {
        Result ^= (ULONG)(*Bufferp++);
        Result = rotl32(Result, 3u);
    }

    return Result;
}

/* ---- Ps: priority class and quantum tables ---- */

/* base/ntos/ps/psquery.c */
static const KPRIORITY PspPriorityTable[7] = { 8, 4, 8, 13, 24, 6, 10 };

/* base/ntos/ps/psinit.c */
static const SCHAR PspFixedQuantums[6] = {
    3 * THREAD_QUANTUM,
    3 * THREAD_QUANTUM,
    3 * THREAD_QUANTUM,
    6 * THREAD_QUANTUM,
    6 * THREAD_QUANTUM,
    6 * THREAD_QUANTUM
};

static const SCHAR PspVariableQuantums[6] = {
    1 * THREAD_QUANTUM,
    2 * THREAD_QUANTUM,
    3 * THREAD_QUANTUM,
    2 * THREAD_QUANTUM,
    4 * THREAD_QUANTUM,
    6 * THREAD_QUANTUM
};

static const SCHAR PspJobSchedulingClasses[10] = {
    1 * THREAD_QUANTUM,
    2 * THREAD_QUANTUM,
    3 * THREAD_QUANTUM,
    4 * THREAD_QUANTUM,
    5 * THREAD_QUANTUM,
    6 * THREAD_QUANTUM,
    7 * THREAD_QUANTUM,
    8 * THREAD_QUANTUM,
    9 * THREAD_QUANTUM,
    10 * THREAD_QUANTUM
};

WASM_EXPORT KPRIORITY PsGetPriorityClassBase(ULONG PriorityClass) {
    if (PriorityClass >= 7u) {
        return 0;
    }
    return PspPriorityTable[PriorityClass];
}

WASM_EXPORT LONG PsGetQuantum(ULONG Fixed, ULONG LongQuantum, ULONG Separation) {
    const SCHAR *Table = Fixed ? PspFixedQuantums : PspVariableQuantums;
    ULONG Index;
    if (LongQuantum) {
        Table += 3;
    }
    Index = Separation & 3u;
    if (Index > 2u) {
        Index = 2u;
    }
    return (LONG)Table[Index];
}

WASM_EXPORT LONG PsGetJobSchedulingQuantum(ULONG SchedulingClass) {
    if (SchedulingClass >= 10u) {
        return 0;
    }
    return (LONG)PspJobSchedulingClasses[SchedulingClass];
}

/* ---- Se / RTL: generic access mapping, SID, and privilege checks ---- */

#define GENERIC_READ    0x80000000u
#define GENERIC_WRITE   0x40000000u
#define GENERIC_EXECUTE 0x20000000u
#define GENERIC_ALL     0x10000000u

#define SID_REVISION            1u
#define SID_MAX_SUB_AUTHORITIES 15u

#define PRIVILEGE_SET_ALL_NECESSARY  0x00000001u
#define SE_PRIVILEGE_ENABLED         0x00000002u
#define SE_PRIVILEGE_USED_FOR_ACCESS 0x80000000u

typedef struct _GENERIC_MAPPING {
    ACCESS_MASK GenericRead;
    ACCESS_MASK GenericWrite;
    ACCESS_MASK GenericExecute;
    ACCESS_MASK GenericAll;
} GENERIC_MAPPING, *PGENERIC_MAPPING;

typedef struct _SID_IDENTIFIER_AUTHORITY {
    UCHAR Value[6];
} SID_IDENTIFIER_AUTHORITY, *PSID_IDENTIFIER_AUTHORITY;

typedef struct _SID {
    UCHAR                    Revision;
    UCHAR                    SubAuthorityCount;
    SID_IDENTIFIER_AUTHORITY IdentifierAuthority;
    ULONG                    SubAuthority[1];
} SID, *PISID;

typedef struct _LUID_AND_ATTRIBUTES {
    LUID  Luid;
    ULONG Attributes;
} LUID_AND_ATTRIBUTES, *PLUID_AND_ATTRIBUTES;

/* base/ntos/rtl/sertl.c */
WASM_EXPORT void RtlMapGenericMask(ACCESS_MASK *AccessMask, const GENERIC_MAPPING *GenericMapping) {
    if (AccessMask == NULL || GenericMapping == NULL) {
        return;
    }
    if (*AccessMask & GENERIC_READ) {
        *AccessMask |= GenericMapping->GenericRead;
    }
    if (*AccessMask & GENERIC_WRITE) {
        *AccessMask |= GenericMapping->GenericWrite;
    }
    if (*AccessMask & GENERIC_EXECUTE) {
        *AccessMask |= GenericMapping->GenericExecute;
    }
    if (*AccessMask & GENERIC_ALL) {
        *AccessMask |= GenericMapping->GenericAll;
    }
    *AccessMask &= ~(GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE | GENERIC_ALL);
}

WASM_EXPORT ULONG RtlLengthRequiredSid(ULONG SubAuthorityCount) {
    return 8u + (4u * SubAuthorityCount);
}

WASM_EXPORT ULONG RtlValidSid(const void *Sid) {
    const SID *Isid = (const SID *)Sid;
    if (Isid != NULL && (Isid->Revision & 0x0Fu) == SID_REVISION) {
        if (Isid->SubAuthorityCount <= SID_MAX_SUB_AUTHORITIES) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT NTSTATUS RtlInitializeSid(
    void *Sid,
    const SID_IDENTIFIER_AUTHORITY *IdentifierAuthority,
    ULONG SubAuthorityCount
) {
    SID *Isid = (SID *)Sid;
    if (Isid == NULL || IdentifierAuthority == NULL ||
        SubAuthorityCount > SID_MAX_SUB_AUTHORITIES) {
        return STATUS_INVALID_PARAMETER;
    }
    Isid->Revision = SID_REVISION;
    Isid->SubAuthorityCount = (UCHAR)SubAuthorityCount;
    for (ULONG i = 0u; i < 6u; i++) {
        Isid->IdentifierAuthority.Value[i] = IdentifierAuthority->Value[i];
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG RtlEqualSid(const void *Sid1, const void *Sid2) {
    const SID *S1 = (const SID *)Sid1;
    const SID *S2 = (const SID *)Sid2;
    const UCHAR *B1;
    const UCHAR *B2;
    ULONG Len;
    ULONG i;

    if (S1 == NULL || S2 == NULL) {
        return FALSE;
    }
    if (S1->Revision != S2->Revision) {
        return FALSE;
    }
    if (S1->SubAuthorityCount != S2->SubAuthorityCount) {
        return FALSE;
    }

    Len = RtlLengthRequiredSid((ULONG)S1->SubAuthorityCount);
    B1 = (const UCHAR *)S1;
    B2 = (const UCHAR *)S2;
    for (i = 0u; i < Len; i++) {
        if (B1[i] != B2[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT ULONG RtlEqualPrefixSid(const void *Sid1, const void *Sid2) {
    const SID *S1 = (const SID *)Sid1;
    const SID *S2 = (const SID *)Sid2;
    LONG Index;

    if (S1 == NULL || S2 == NULL) {
        return FALSE;
    }
    if (S1->Revision != S2->Revision) {
        return FALSE;
    }
    if (S1->SubAuthorityCount != S2->SubAuthorityCount) {
        return FALSE;
    }
    for (ULONG i = 0u; i < 6u; i++) {
        if (S1->IdentifierAuthority.Value[i] != S2->IdentifierAuthority.Value[i]) {
            return FALSE;
        }
    }
    for (Index = 0; Index < (LONG)S1->SubAuthorityCount - 1; Index++) {
        if (S1->SubAuthority[Index] != S2->SubAuthority[Index]) {
            return FALSE;
        }
    }
    return TRUE;
}

/* base/ntos/se/privileg.c (core loop of SepPrivilegeCheck) */
WASM_EXPORT ULONG SeCheckPrivilegeSet(
    const LUID_AND_ATTRIBUTES *TokenPrivileges,
    ULONG TokenPrivilegeCount,
    LUID_AND_ATTRIBUTES *RequiredPrivileges,
    ULONG RequiredPrivilegeCount,
    ULONG PrivilegeSetControl,
    ULONG KernelMode
) {
    ULONG RequiredAll;
    ULONG MatchCount = 0u;
    ULONG i;
    ULONG j;

    if (KernelMode) {
        return TRUE;
    }
    if (RequiredPrivileges == NULL ||
        (RequiredPrivilegeCount > 0u && TokenPrivileges == NULL)) {
        return FALSE;
    }

    RequiredAll = PrivilegeSetControl & PRIVILEGE_SET_ALL_NECESSARY;

    for (i = 0u; i < RequiredPrivilegeCount; i++) {
        for (j = 0u; j < TokenPrivilegeCount; j++) {
            if ((TokenPrivileges[j].Attributes & SE_PRIVILEGE_ENABLED) &&
                TokenPrivileges[j].Luid.LowPart == RequiredPrivileges[i].Luid.LowPart &&
                TokenPrivileges[j].Luid.HighPart == RequiredPrivileges[i].Luid.HighPart) {
                RequiredPrivileges[i].Attributes |= SE_PRIVILEGE_USED_FOR_ACCESS;
                MatchCount++;
                break;
            }
        }
    }

    if (!RequiredAll && MatchCount == 0u) {
        return FALSE;
    }
    if (RequiredAll && MatchCount != RequiredPrivilegeCount) {
        return FALSE;
    }
    return TRUE;
}

/* ---- RTL: splay tree rotation (base/ntos/rtl/splay.c) ---- */

WASM_EXPORT PRTL_SPLAY_LINKS RtlSplay(PRTL_SPLAY_LINKS Links) {
    PRTL_SPLAY_LINKS L;
    PRTL_SPLAY_LINKS P;
    PRTL_SPLAY_LINKS G;

    if (Links == NULL) {
        return NULL;
    }

    L = Links;

    while (!RtlIsRoot(L)) {
        P = RtlParent(L);
        G = RtlParent(P);

        if (RtlIsLeftChild(L)) {
            if (RtlIsRoot(P)) {
                P->LeftChild = L->RightChild;
                if (P->LeftChild != NULL) { P->LeftChild->Parent = P; }
                L->RightChild = P;
                P->Parent = L;
                L->Parent = L;
            } else if (RtlIsLeftChild(P)) {
                P->LeftChild = L->RightChild;
                if (P->LeftChild != NULL) { P->LeftChild->Parent = P; }
                G->LeftChild = P->RightChild;
                if (G->LeftChild != NULL) { G->LeftChild->Parent = G; }
                if (RtlIsRoot(G)) {
                    L->Parent = L;
                } else {
                    L->Parent = G->Parent;
                    *(ParentsChildPointerAddress(G)) = L;
                }
                L->RightChild = P;
                P->Parent = L;
                P->RightChild = G;
                G->Parent = P;
            } else {
                G->RightChild = L->LeftChild;
                if (G->RightChild != NULL) { G->RightChild->Parent = G; }
                P->LeftChild = L->RightChild;
                if (P->LeftChild != NULL) { P->LeftChild->Parent = P; }
                if (RtlIsRoot(G)) {
                    L->Parent = L;
                } else {
                    L->Parent = G->Parent;
                    *(ParentsChildPointerAddress(G)) = L;
                }
                L->LeftChild = G;
                G->Parent = L;
                L->RightChild = P;
                P->Parent = L;
            }
        } else {
            if (RtlIsRoot(P)) {
                P->RightChild = L->LeftChild;
                if (P->RightChild != NULL) { P->RightChild->Parent = P; }
                L->LeftChild = P;
                P->Parent = L;
                L->Parent = L;
            } else if (RtlIsRightChild(P)) {
                P->RightChild = L->LeftChild;
                if (P->RightChild != NULL) { P->RightChild->Parent = P; }
                G->RightChild = P->LeftChild;
                if (G->RightChild != NULL) { G->RightChild->Parent = G; }
                if (RtlIsRoot(G)) {
                    L->Parent = L;
                } else {
                    L->Parent = G->Parent;
                    *(ParentsChildPointerAddress(G)) = L;
                }
                L->LeftChild = P;
                P->Parent = L;
                P->LeftChild = G;
                G->Parent = P;
            } else {
                G->LeftChild = L->RightChild;
                if (G->LeftChild != NULL) { G->LeftChild->Parent = G; }
                P->RightChild = L->LeftChild;
                if (P->RightChild != NULL) { P->RightChild->Parent = P; }
                if (RtlIsRoot(G)) {
                    L->Parent = L;
                } else {
                    L->Parent = G->Parent;
                    *(ParentsChildPointerAddress(G)) = L;
                }
                L->RightChild = G;
                G->Parent = L;
                L->LeftChild = P;
                P->Parent = L;
            }
        }
    }

    return L;
}
