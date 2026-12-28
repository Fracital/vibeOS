/*
 * NT 5.1 (Windows XP) smss.exe core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/subsys/sm/server/smsrvp.h:
 *       LIST_ENTRY, ON_DISK_PTE, ON_DISK_MBR, SMPSESSION, SMP_REGISTRY_VALUE
 *   - base/subsys/sm/server/pagefile.h:
 *       PAGING_FILE_DESCRIPTOR, VOLUME_DESCRIPTOR
 *   - base/subsys/sm/server/pagefile.c:
 *       SmpPagingFileInitialize, SmpValidatePagingFileSizes,
 *       SmpMakeDefaultPagingFileDescriptor,
 *       SmpMakeSystemManagedPagingFileDescriptor,
 *       SmpSearchVolumeDescriptor, SmpCreatePagingFileDescriptor,
 *       SmpComputeVolumeFreeSpace (extracted from SmpCreateVolumeDescriptors),
 *       SmpRegisterVolumeDescriptor (pool-backed variant of volume creation)
 *   - base/subsys/sm/server/smsesnid.c:
 *       SmpSessionInitialize, SmpAllocateSessionId,
 *       SmpSessionIdToSession, SmpDeleteSession
 *   - base/subsys/sm/server/sminit.c:
 *       SmpParseToken, SmpConvertInteger, SpecialStringCompare,
 *       SmpConcatenatePaths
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
typedef int32_t   LONG;
typedef int32_t   NTSTATUS;
typedef uint64_t  ULONGLONG;
typedef int64_t   LONGLONG;

typedef WCHAR *       PWSTR;
typedef const WCHAR * PCWSTR;
typedef const WCHAR * LPCWSTR;
typedef WCHAR *       LPWSTR;
typedef void *        PVOID;

#define TRUE  1u
#define FALSE 0u
#ifndef NULL
#define NULL ((void *)0)
#endif

#define UNICODE_NULL ((WCHAR)0)

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL         ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000D)
#define STATUS_NO_MEMORY            ((NTSTATUS)0xC0000017)
#define STATUS_INVALID_CHAR         ((NTSTATUS)0xC000000D)
#define STATUS_TOO_MANY_PAGING_FILES ((NTSTATUS)0xC000012B)

#define NT_SUCCESS(Status) (((NTSTATUS)(Status)) >= 0)

/* ---- Pagefile constants from base/subsys/sm/server/pagefile.c ---- */

#define STANDARD_DRIVE_LETTER_OFFSET       4u
#define MAXIMUM_NUMBER_OF_PAGING_FILES     16u
#define MINIMUM_REQUIRED_FREE_SPACE_ON_DISK (32ull * 0x100000ull)
#define MINIMUM_PAGING_FILE_SIZE           (16ull * 0x100000ull)
#define PAGING_FILE_SIZE_DELTA             (16ull * 0x100000ull)

#define PAGING_FILE_ATTRIBUTES             0x00000006u /* HIDDEN | SYSTEM */

#define SIZE_1_MB (0x100000ull)
#define SIZE_1_GB (1024ull * SIZE_1_MB)
#define SIZE_1_TB (1024ull * SIZE_1_GB)

/* Device characteristics from ntioapi.h */
#define FILE_REMOVABLE_MEDIA   0x00000001u
#define FILE_READ_ONLY_DEVICE  0x00000002u
#define FILE_FLOPPY_DISKETTE   0x00000004u
#define FILE_REMOTE_DEVICE     0x00000010u

/* ---- Core NT list and string types ---- */

typedef struct _LIST_ENTRY {
    struct _LIST_ENTRY *Flink;
    struct _LIST_ENTRY *Blink;
} LIST_ENTRY, *PLIST_ENTRY;

#define CONTAINING_RECORD(address, type, field) \
    ((type *)((char *)(address) - offsetof(type, field)))

static void InitializeListHead(PLIST_ENTRY head) {
    head->Flink = head;
    head->Blink = head;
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
}

typedef struct _UNICODE_STRING {
    USHORT Length;
    USHORT MaximumLength;
    PWSTR  Buffer;
} UNICODE_STRING, *PUNICODE_STRING;

typedef union _LARGE_INTEGER {
    struct {
        ULONG LowPart;
        LONG  HighPart;
    };
    LONGLONG QuadPart;
} LARGE_INTEGER, *PLARGE_INTEGER;

/* ---- Structs from base/subsys/sm/server/smsrvp.h ---- */

typedef struct _ON_DISK_PTE {
    UCHAR ActiveFlag;
    UCHAR StartHead;
    UCHAR StartSector;
    UCHAR StartCylinder;
    UCHAR SystemId;
    UCHAR EndHead;
    UCHAR EndSector;
    UCHAR EndCylinder;
    UCHAR RelativeSectors[4];
    UCHAR SectorCount[4];
} ON_DISK_PTE, *PON_DISK_PTE;

typedef struct _ON_DISK_MBR {
    UCHAR       BootCode[440];
    UCHAR       NTFTSignature[4];
    UCHAR       Filler[2];
    ON_DISK_PTE PartitionTable[4];
    UCHAR       AA55Signature[2];
} ON_DISK_MBR, *PON_DISK_MBR;

_Static_assert(sizeof(ON_DISK_PTE) == 16, "ON_DISK_PTE must be 16 bytes");
_Static_assert(sizeof(ON_DISK_MBR) == 512, "ON_DISK_MBR must be 512 bytes");

typedef struct _SMPSESSION {
    LIST_ENTRY SortedSessionIdListLinks;
    ULONG      SessionId;
    PVOID      OwningSubsystem;
    PVOID      CreatorSubsystem;
} SMPSESSION, *PSMPSESSION;

/* ---- Structs from base/subsys/sm/server/pagefile.h ---- */

typedef struct _PAGING_FILE_DESCRIPTOR {
    LIST_ENTRY     List;
    UNICODE_STRING Name;
    UNICODE_STRING Specifier;
    LARGE_INTEGER  MinSize;
    LARGE_INTEGER  MaxSize;
    LARGE_INTEGER  RealMinSize;
    LARGE_INTEGER  RealMaxSize;
    struct {
        ULONG Created : 1;
        ULONG DefaultSize : 1;
        ULONG SystemManaged : 1;
        ULONG SizeTrimmed : 1;
        ULONG AnyDrive : 1;
        ULONG Emergency : 1;
        ULONG CrashdumpChecked : 1;
    };
} PAGING_FILE_DESCRIPTOR, *PPAGING_FILE_DESCRIPTOR;

typedef struct _VOLUME_DESCRIPTOR {
    LIST_ENTRY List;
    struct {
        ULONG Initialized : 1;
        ULONG PagingFilePresent : 1;
        ULONG PagingFileCreated : 1;
        ULONG BootVolume : 1;
        ULONG PagingFileCount : 4;
    };
    WCHAR         DriveLetter;
    USHORT        Reserved;
    LARGE_INTEGER FreeSpace;
    ULONG         DeviceCharacteristics;
} VOLUME_DESCRIPTOR, *PVOLUME_DESCRIPTOR;

/* ---- Minimal freestanding helpers ---- */

static size_t smp_wcslen(PCWSTR s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != UNICODE_NULL) {
        n++;
    }
    return n;
}

static void smp_wcscat(PWSTR dst, PCWSTR src) {
    size_t d = smp_wcslen(dst);
    size_t i = 0;
    while (src[i] != UNICODE_NULL) {
        dst[d + i] = src[i];
        i++;
    }
    dst[d + i] = UNICODE_NULL;
}

static WCHAR smp_upcase_wchar(WCHAR c) {
    if (c >= (WCHAR)'a' && c <= (WCHAR)'z') {
        return (WCHAR)(c - (WCHAR)('a' - 'A'));
    }
    return c;
}

static void smp_memcpy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static void smp_memset(void *dst, uint8_t val, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    for (size_t i = 0; i < n; i++) {
        d[i] = val;
    }
}

static void smp_init_unicode_string(PUNICODE_STRING dst, PWSTR src) {
    dst->Buffer = src;
    if (src) {
        size_t len = smp_wcslen(src) * sizeof(WCHAR);
        dst->Length = (USHORT)len;
        dst->MaximumLength = (USHORT)(len + sizeof(WCHAR));
    } else {
        dst->Length = 0;
        dst->MaximumLength = 0;
    }
}

/* Matches RtlCompareUnicodeString(..., CaseInSensitive = TRUE) for ASCII/BMP */
static LONG smp_compare_unicode_ci(const UNICODE_STRING *s1, const UNICODE_STRING *s2) {
    USHORT n1 = (USHORT)(s1->Length / sizeof(WCHAR));
    USHORT n2 = (USHORT)(s2->Length / sizeof(WCHAR));
    USHORT n = n1 < n2 ? n1 : n2;

    for (USHORT i = 0; i < n; i++) {
        WCHAR c1 = smp_upcase_wchar(s1->Buffer[i]);
        WCHAR c2 = smp_upcase_wchar(s2->Buffer[i]);
        if (c1 != c2) {
            return (LONG)c1 - (LONG)c2;
        }
    }
    return (LONG)n1 - (LONG)n2;
}

/* Matches RtlUnicodeStringToInteger(str, base=0, out) */
static NTSTATUS smp_unicode_to_ulong(const UNICODE_STRING *str, ULONG *out) {
    if (!str || !out || !str->Buffer) {
        return STATUS_INVALID_PARAMETER;
    }
    USHORT count = (USHORT)(str->Length / sizeof(WCHAR));
    USHORT i = 0;
    while (i < count && (str->Buffer[i] == (WCHAR)' ' || str->Buffer[i] == (WCHAR)'\t')) {
        i++;
    }
    BOOLEAN neg = FALSE;
    if (i < count && str->Buffer[i] == (WCHAR)'-') {
        neg = TRUE;
        i++;
    } else if (i < count && str->Buffer[i] == (WCHAR)'+') {
        i++;
    }

    ULONG base = 10u;
    if (i < count && str->Buffer[i] == (WCHAR)'0' && i + 1 < count) {
        WCHAR next = str->Buffer[i + 1];
        if (next == (WCHAR)'x' || next == (WCHAR)'X') {
            base = 16u;
            i += 2;
        } else if (next == (WCHAR)'o' || next == (WCHAR)'O') {
            base = 8u;
            i += 2;
        } else if (next == (WCHAR)'b' || next == (WCHAR)'B') {
            base = 2u;
            i += 2;
        }
    }

    ULONG val = 0u;
    while (i < count) {
        WCHAR ch = str->Buffer[i];
        ULONG digit;
        if (ch >= (WCHAR)'0' && ch <= (WCHAR)'9') {
            digit = (ULONG)(ch - (WCHAR)'0');
        } else if (ch >= (WCHAR)'a' && ch <= (WCHAR)'f') {
            digit = (ULONG)(ch - (WCHAR)'a' + 10);
        } else if (ch >= (WCHAR)'A' && ch <= (WCHAR)'F') {
            digit = (ULONG)(ch - (WCHAR)'A' + 10);
        } else {
            break;
        }
        if (digit >= base) {
            break;
        }
        val = val * base + digit;
        i++;
    }

    if (neg) {
        val = (ULONG)(-(LONG)val);
    }
    *out = val;
    return STATUS_SUCCESS;
}

/* ---- String and command-line routines from base/subsys/sm/server/sminit.c ---- */

WASM_EXPORT LONG SpecialStringCompare(PUNICODE_STRING s1, PUNICODE_STRING s2) {
    UNICODE_STRING tmp;

    if (!s1 || !s2 || !s1->Buffer || !s2->Buffer) {
        return 0;
    }

    if (s1->Length >= sizeof(WCHAR) && s1->Buffer[0] == (WCHAR)'!') {
        tmp.Length = (USHORT)(s1->Length - sizeof(WCHAR));
        tmp.MaximumLength = (USHORT)(s1->MaximumLength >= sizeof(WCHAR)
                                         ? s1->MaximumLength - sizeof(WCHAR)
                                         : 0);
        tmp.Buffer = s1->Buffer + 1;
        return smp_compare_unicode_ci(&tmp, s2);
    }

    return smp_compare_unicode_ci(s1, s2);
}

WASM_EXPORT ULONG SmpConvertInteger(PCWSTR str) {
    UNICODE_STRING u;
    ULONG value = 0u;
    if (!str) {
        return 0u;
    }
    smp_init_unicode_string(&u, (PWSTR)str);
    if (NT_SUCCESS(smp_unicode_to_ulong(&u, &value))) {
        return value;
    }
    return 0u;
}

/*
 * SmpParseToken extracts the next whitespace-delimited token (or the entire
 * remainder when RemainderOfSource is nonzero) from Source into caller-supplied
 * OutBuffer (capacity OutBufferChars WCHARs). Advances Source->Buffer and
 * shrinks Source->Length, matching base/subsys/sm/server/sminit.c.
 */
WASM_EXPORT NTSTATUS SmpParseToken(
    PUNICODE_STRING Source,
    BOOLEAN RemainderOfSource,
    PUNICODE_STRING Token,
    PWSTR OutBuffer,
    ULONG OutBufferChars
) {
    PWSTR s, s1;
    ULONG i, cb;

    if (!Source || !Token) {
        return STATUS_INVALID_PARAMETER;
    }

    smp_init_unicode_string(Token, NULL);
    s = Source->Buffer;
    if (!s || Source->Length == 0) {
        return STATUS_SUCCESS;
    }

    i = 0;
    while (i < Source->Length && *s <= (WCHAR)' ') {
        s++;
        i += 2;
    }

    if (RemainderOfSource) {
        cb = Source->Length > i ? (Source->Length - i) : 0u;
        s1 = (PWSTR)((CHAR *)s + cb);
    } else {
        s1 = s;
        while (i < Source->Length && *s1 > (WCHAR)' ') {
            s1++;
            i += 2;
        }
        cb = (ULONG)((CHAR *)s1 - (CHAR *)s);
        while (i < Source->Length && *s1 <= (WCHAR)' ') {
            s1++;
            i += 2;
        }
    }

    if (cb > 0) {
        ULONG chars = cb / sizeof(WCHAR);
        if (!OutBuffer || chars + 1u > OutBufferChars) {
            return STATUS_NO_MEMORY;
        }
        smp_memcpy(OutBuffer, s, cb);
        OutBuffer[chars] = UNICODE_NULL;
        Token->Buffer = OutBuffer;
        Token->Length = (USHORT)cb;
        Token->MaximumLength = (USHORT)(cb + sizeof(WCHAR));
    }

    Source->Length = (USHORT)(Source->Length - (USHORT)((CHAR *)s1 - (CHAR *)Source->Buffer));
    Source->Buffer = s1;
    return STATUS_SUCCESS;
}

WASM_EXPORT void SmpConcatenatePaths(LPWSTR Path1, LPCWSTR Path2) {
    BOOLEAN NeedBackslash = TRUE;
    ULONG l;

    if (!Path1 || !Path2) {
        return;
    }

    l = (ULONG)smp_wcslen(Path1);
    if (l && (Path1[l - 1] == (WCHAR)'\\')) {
        NeedBackslash = FALSE;
    }

    if (*Path2 == (WCHAR)'\\') {
        if (NeedBackslash) {
            NeedBackslash = FALSE;
        } else {
            Path2++;
        }
    }

    if (NeedBackslash) {
        smp_wcscat(Path1, (const WCHAR[]){'\\', 0});
    }
    smp_wcscat(Path1, Path2);
}

/* ---- Session ID management from base/subsys/sm/server/smsesnid.c ---- */

#define SMP_MAX_SESSIONS 64u

static LIST_ENTRY SmpSessionListHead;
static ULONG      SmpNextSessionId = 0u;
static BOOLEAN    SmpNextSessionIdScanMode = FALSE;
static SMPSESSION SmpSessionPool[SMP_MAX_SESSIONS];
static BOOLEAN    SmpSessionPoolUsed[SMP_MAX_SESSIONS];

WASM_EXPORT void SmpSessionInitialize(void) {
    InitializeListHead(&SmpSessionListHead);
    SmpNextSessionId = 0u;
    SmpNextSessionIdScanMode = FALSE;
    smp_memset(SmpSessionPool, 0, sizeof(SmpSessionPool));
    smp_memset(SmpSessionPoolUsed, 0, sizeof(SmpSessionPoolUsed));
}

static PSMPSESSION smp_alloc_session_slot(void) {
    for (ULONG i = 0; i < SMP_MAX_SESSIONS; i++) {
        if (!SmpSessionPoolUsed[i]) {
            SmpSessionPoolUsed[i] = TRUE;
            smp_memset(&SmpSessionPool[i], 0, sizeof(SMPSESSION));
            return &SmpSessionPool[i];
        }
    }
    return NULL;
}

static void smp_free_session_slot(PSMPSESSION session) {
    if (session >= SmpSessionPool && session < SmpSessionPool + SMP_MAX_SESSIONS) {
        size_t idx = (size_t)(session - SmpSessionPool);
        SmpSessionPoolUsed[idx] = FALSE;
    }
}

WASM_EXPORT ULONG SmpAllocateSessionId(PVOID OwningSubsystem, PVOID CreatorSubsystem) {
    ULONG SessionId;
    PLIST_ENTRY SessionIdListInsertPoint;
    PSMPSESSION Session;

    if (SmpSessionListHead.Flink == NULL) {
        SmpSessionInitialize();
    }

    SessionId = SmpNextSessionId++;
    SessionIdListInsertPoint = SmpSessionListHead.Blink;

    if (!SmpNextSessionIdScanMode) {
        if (SmpNextSessionId == 0u) {
            SmpNextSessionIdScanMode = TRUE;
        }
    }

    Session = smp_alloc_session_slot();
    if (Session) {
        Session->SessionId = SessionId;
        Session->OwningSubsystem = OwningSubsystem;
        Session->CreatorSubsystem = CreatorSubsystem;
        InsertTailList(SessionIdListInsertPoint, &Session->SortedSessionIdListLinks);
    }

    return SessionId;
}

WASM_EXPORT PSMPSESSION SmpSessionIdToSession(ULONG SessionId) {
    PLIST_ENTRY Next;
    PSMPSESSION Session;

    if (SmpSessionListHead.Flink == NULL) {
        return NULL;
    }

    Next = SmpSessionListHead.Flink;
    while (Next != &SmpSessionListHead) {
        Session = CONTAINING_RECORD(Next, SMPSESSION, SortedSessionIdListLinks);
        if (Session->SessionId == SessionId) {
            return Session;
        }
        Next = Session->SortedSessionIdListLinks.Flink;
    }

    return NULL;
}

WASM_EXPORT void SmpDeleteSession(ULONG SessionId) {
    PSMPSESSION Session = SmpSessionIdToSession(SessionId);
    if (Session) {
        RemoveEntryList(&Session->SortedSessionIdListLinks);
        smp_free_session_slot(Session);
    }
}

/* ---- Pagefile management from base/subsys/sm/server/pagefile.c ---- */

#define SMP_MAX_VOLUMES 26u
#define SMP_PATH_BUF_CHARS 64u

static LIST_ENTRY SmpVolumeDescriptorList;
static LIST_ENTRY SmpPagingFileDescriptorList;
static ULONG      SmpNumberOfPagingFiles = 0u;
static BOOLEAN    SmpRegistrySpecifierPresent = FALSE;

static PAGING_FILE_DESCRIPTOR SmpPfPool[MAXIMUM_NUMBER_OF_PAGING_FILES];
static WCHAR SmpPfNameBuf[MAXIMUM_NUMBER_OF_PAGING_FILES][SMP_PATH_BUF_CHARS];
static BOOLEAN SmpPfPoolUsed[MAXIMUM_NUMBER_OF_PAGING_FILES];

static VOLUME_DESCRIPTOR SmpVolPool[SMP_MAX_VOLUMES];
static BOOLEAN SmpVolPoolUsed[SMP_MAX_VOLUMES];

WASM_EXPORT void SmpPagingFileInitialize(void) {
    InitializeListHead(&SmpPagingFileDescriptorList);
    InitializeListHead(&SmpVolumeDescriptorList);
    SmpNumberOfPagingFiles = 0u;
    SmpRegistrySpecifierPresent = FALSE;
    smp_memset(SmpPfPool, 0, sizeof(SmpPfPool));
    smp_memset(SmpPfNameBuf, 0, sizeof(SmpPfNameBuf));
    smp_memset(SmpPfPoolUsed, 0, sizeof(SmpPfPoolUsed));
    smp_memset(SmpVolPool, 0, sizeof(SmpVolPool));
    smp_memset(SmpVolPoolUsed, 0, sizeof(SmpVolPoolUsed));
}

WASM_EXPORT void SmpMakeDefaultPagingFileDescriptor(PPAGING_FILE_DESCRIPTOR Descriptor) {
    if (!Descriptor) {
        return;
    }
    Descriptor->MinSize.QuadPart = (LONGLONG)(128ull * SIZE_1_MB);
    Descriptor->MaxSize.QuadPart = (LONGLONG)(128ull * SIZE_1_MB);
    Descriptor->DefaultSize = 1u;
}

/*
 * Exact NT 5.1 formula from SmpMakeSystemManagedPagingFileDescriptor:
 *   RAM < 1 GiB  -> Min = 1.5 * RAM, Max = 3 * RAM
 *   RAM >= 1 GiB -> Min = 1.0 * RAM, Max = 3 * RAM
 */
WASM_EXPORT void SmpMakeSystemManagedPagingFileDescriptor(
    PPAGING_FILE_DESCRIPTOR Descriptor,
    ULONGLONG PhysicalRamBytes
) {
    ULONGLONG MinSize;
    ULONGLONG MaxSize;

    if (!Descriptor) {
        return;
    }

    if (PhysicalRamBytes == 0ull) {
        SmpMakeDefaultPagingFileDescriptor(Descriptor);
        return;
    }

    if (PhysicalRamBytes < SIZE_1_GB) {
        MinSize = (3ull * PhysicalRamBytes) / 2ull;
        MaxSize = 3ull * PhysicalRamBytes;
    } else {
        MinSize = PhysicalRamBytes;
        MaxSize = 3ull * PhysicalRamBytes;
    }

    Descriptor->MinSize.QuadPart = (LONGLONG)MinSize;
    Descriptor->MaxSize.QuadPart = (LONGLONG)MaxSize;
    Descriptor->SystemManaged = 1u;
}

/*
 * Exact NT 5.1 validation from SmpValidatePagingFileSizes:
 * - If MinSize > MaxSize, clamp MaxSize = MinSize.
 * - Non-PAE x86 max is 4095 MiB; PAE / 64-bit max is 16 TiB.
 * - Sets SizeTrimmed = 1 when any bound is reduced.
 */
WASM_EXPORT NTSTATUS SmpValidatePagingFileSizes(
    PPAGING_FILE_DESCRIPTOR Descriptor,
    BOOLEAN PaeEnabled
) {
    ULONGLONG MinSize;
    ULONGLONG MaxSize;
    ULONGLONG Limit;
    BOOLEAN SizeTrimmed = FALSE;

    if (!Descriptor) {
        return STATUS_INVALID_PARAMETER;
    }

    MinSize = (ULONGLONG)Descriptor->MinSize.QuadPart;
    MaxSize = (ULONGLONG)Descriptor->MaxSize.QuadPart;

    if (MinSize > MaxSize) {
        MaxSize = MinSize;
    }

    Limit = PaeEnabled ? (16ull * SIZE_1_TB) : (4095ull * SIZE_1_MB);

    if (MinSize > Limit) {
        SizeTrimmed = TRUE;
        MinSize = Limit;
    }
    if (MaxSize > Limit) {
        SizeTrimmed = TRUE;
        MaxSize = Limit;
    }

    if (SizeTrimmed) {
        Descriptor->SizeTrimmed = 1u;
    }

    Descriptor->MinSize.QuadPart = (LONGLONG)MinSize;
    Descriptor->MaxSize.QuadPart = (LONGLONG)MaxSize;
    return STATUS_SUCCESS;
}

/*
 * Free space calculation from SmpCreateVolumeDescriptors:
 * multiplies AvailableAllocationUnits * SectorsPerAllocationUnit * BytesPerSector
 * and reserves MINIMUM_REQUIRED_FREE_SPACE_ON_DISK (32 MiB).
 */
WASM_EXPORT ULONGLONG SmpComputeVolumeFreeSpace(
    ULONGLONG AvailableAllocationUnits,
    ULONG SectorsPerAllocationUnit,
    ULONG BytesPerSector
) {
    ULONGLONG FreeSpace = AvailableAllocationUnits * (ULONGLONG)SectorsPerAllocationUnit;
    FreeSpace *= (ULONGLONG)BytesPerSector;
    if (FreeSpace > MINIMUM_REQUIRED_FREE_SPACE_ON_DISK) {
        FreeSpace -= MINIMUM_REQUIRED_FREE_SPACE_ON_DISK;
    } else {
        FreeSpace = 0ull;
    }
    return FreeSpace;
}

WASM_EXPORT NTSTATUS SmpRegisterVolumeDescriptor(
    USHORT DriveLetter,
    ULONGLONG FreeSpaceBytes,
    ULONG DeviceCharacteristics,
    BOOLEAN IsBootVolume
) {
    if (SmpVolumeDescriptorList.Flink == NULL) {
        SmpPagingFileInitialize();
    }

    if (DeviceCharacteristics & (FILE_FLOPPY_DISKETTE |
                                 FILE_READ_ONLY_DEVICE |
                                 FILE_REMOTE_DEVICE |
                                 FILE_REMOVABLE_MEDIA)) {
        return STATUS_INVALID_PARAMETER;
    }

    WCHAR upper = smp_upcase_wchar(DriveLetter);
    if (upper < (WCHAR)'A' || upper > (WCHAR)'Z') {
        return STATUS_INVALID_PARAMETER;
    }

    ULONG idx = (ULONG)(upper - (WCHAR)'A');
    if (SmpVolPoolUsed[idx]) {
        return STATUS_INVALID_PARAMETER;
    }

    SmpVolPoolUsed[idx] = TRUE;
    PVOLUME_DESCRIPTOR vol = &SmpVolPool[idx];
    smp_memset(vol, 0, sizeof(VOLUME_DESCRIPTOR));
    vol->DriveLetter = upper;
    vol->DeviceCharacteristics = DeviceCharacteristics;
    vol->BootVolume = IsBootVolume ? 1u : 0u;
    vol->FreeSpace.QuadPart = (LONGLONG)FreeSpaceBytes;
    vol->Initialized = 1u;

    InsertTailList(&SmpVolumeDescriptorList, &vol->List);
    return STATUS_SUCCESS;
}

WASM_EXPORT PVOLUME_DESCRIPTOR SmpSearchVolumeDescriptor(USHORT DriveLetter) {
    PLIST_ENTRY Current;
    PVOLUME_DESCRIPTOR Volume;
    WCHAR Target;

    if (SmpVolumeDescriptorList.Flink == NULL) {
        return NULL;
    }

    Target = smp_upcase_wchar(DriveLetter);
    Current = SmpVolumeDescriptorList.Flink;
    while (Current != &SmpVolumeDescriptorList) {
        Volume = CONTAINING_RECORD(Current, VOLUME_DESCRIPTOR, List);
        Current = Current->Flink;
        if (Volume->DriveLetter == Target) {
            return Volume;
        }
    }
    return NULL;
}

/*
 * SmpCreatePagingFileDescriptor parses a registry specifier string of the form:
 *   NAME
 *   NAME 0 0
 *   NAME MIN_MB MAX_MB
 * and appends a PAGING_FILE_DESCRIPTOR to SmpPagingFileDescriptorList.
 */
WASM_EXPORT NTSTATUS SmpCreatePagingFileDescriptor(PUNICODE_STRING PagingFileSpecifier) {
    UNICODE_STRING Input;
    UNICODE_STRING NameToken;
    UNICODE_STRING ArgToken;
    WCHAR ArgBuf[SMP_PATH_BUF_CHARS];
    ULONG MinSize = 0u;
    ULONG MaxSize = 0u;
    BOOLEAN SystemManaged = FALSE;
    BOOLEAN ZeroSizesSpecified = FALSE;
    NTSTATUS Status;
    ULONG slot = MAXIMUM_NUMBER_OF_PAGING_FILES;

    if (SmpPagingFileDescriptorList.Flink == NULL) {
        SmpPagingFileInitialize();
    }

    if (!PagingFileSpecifier || !PagingFileSpecifier->Buffer || PagingFileSpecifier->Length == 0) {
        return STATUS_INVALID_PARAMETER;
    }

    if (SmpNumberOfPagingFiles >= MAXIMUM_NUMBER_OF_PAGING_FILES) {
        return STATUS_TOO_MANY_PAGING_FILES;
    }

    for (ULONG i = 0; i < MAXIMUM_NUMBER_OF_PAGING_FILES; i++) {
        if (!SmpPfPoolUsed[i]) {
            slot = i;
            break;
        }
    }
    if (slot >= MAXIMUM_NUMBER_OF_PAGING_FILES) {
        return STATUS_NO_MEMORY;
    }

    Input = *PagingFileSpecifier;
    Status = SmpParseToken(&Input, FALSE, &NameToken, SmpPfNameBuf[slot], SMP_PATH_BUF_CHARS);
    if (!NT_SUCCESS(Status) || NameToken.Buffer == NULL) {
        return STATUS_UNSUCCESSFUL;
    }

    SmpRegistrySpecifierPresent = TRUE;

    Status = SmpParseToken(&Input, TRUE, &ArgToken, ArgBuf, SMP_PATH_BUF_CHARS);
    if (!NT_SUCCESS(Status)) {
        return Status;
    }

    if (ArgToken.Buffer != NULL) {
        ZeroSizesSpecified = TRUE;
        USHORT argChars = (USHORT)(ArgToken.Length / sizeof(WCHAR));
        for (USHORT i = 0; i < argChars; i++) {
            WCHAR ch = ArgToken.Buffer[i];
            if (ch != (WCHAR)' ' && ch != (WCHAR)'\t' && ch != (WCHAR)'0') {
                ZeroSizesSpecified = FALSE;
                break;
            }
        }
    }

    if (ArgToken.Buffer == NULL || ZeroSizesSpecified) {
        SystemManaged = TRUE;
    } else {
        Status = smp_unicode_to_ulong(&ArgToken, &MinSize);
        if (!NT_SUCCESS(Status)) {
            return Status;
        }

        PWSTR ArgSave = ArgToken.Buffer;
        PWSTR Arg2 = ArgSave;
        while (*Arg2 != UNICODE_NULL) {
            if (*Arg2++ == (WCHAR)' ') {
                USHORT consumed = (USHORT)((CHAR *)Arg2 - (CHAR *)ArgSave);
                if (consumed < ArgToken.Length) {
                    UNICODE_STRING Second = {
                        (USHORT)(ArgToken.Length - consumed),
                        (USHORT)(ArgToken.MaximumLength - consumed),
                        Arg2
                    };
                    Status = smp_unicode_to_ulong(&Second, &MaxSize);
                    if (!NT_SUCCESS(Status)) {
                        return Status;
                    }
                }
                break;
            }
        }
    }

    if (NameToken.Length > STANDARD_DRIVE_LETTER_OFFSET * sizeof(WCHAR)) {
        NameToken.Buffer[STANDARD_DRIVE_LETTER_OFFSET] =
            smp_upcase_wchar(NameToken.Buffer[STANDARD_DRIVE_LETTER_OFFSET]);
    }

    BOOLEAN isAnyDrive = FALSE;
    if (NameToken.Length > STANDARD_DRIVE_LETTER_OFFSET * sizeof(WCHAR) &&
        NameToken.Buffer[STANDARD_DRIVE_LETTER_OFFSET] == (WCHAR)'?') {
        isAnyDrive = TRUE;
    }

    PLIST_ENTRY Current = SmpPagingFileDescriptorList.Flink;
    while (Current != &SmpPagingFileDescriptorList) {
        PPAGING_FILE_DESCRIPTOR Existing =
            CONTAINING_RECORD(Current, PAGING_FILE_DESCRIPTOR, List);
        Current = Current->Flink;
        if (Existing->AnyDrive && isAnyDrive) {
            return STATUS_INVALID_PARAMETER;
        }
    }

    SmpPfPoolUsed[slot] = TRUE;
    PPAGING_FILE_DESCRIPTOR Descriptor = &SmpPfPool[slot];
    smp_memset(Descriptor, 0, sizeof(PAGING_FILE_DESCRIPTOR));
    Descriptor->Specifier = *PagingFileSpecifier;
    Descriptor->Name = NameToken;
    Descriptor->MinSize.QuadPart = (LONGLONG)((ULONGLONG)MinSize * SIZE_1_MB);
    Descriptor->MaxSize.QuadPart = (LONGLONG)((ULONGLONG)MaxSize * SIZE_1_MB);
    Descriptor->SystemManaged = SystemManaged ? 1u : 0u;
    Descriptor->AnyDrive = isAnyDrive ? 1u : 0u;

    InsertTailList(&SmpPagingFileDescriptorList, &Descriptor->List);
    SmpNumberOfPagingFiles += 1u;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG SmpGetNumberOfPagingFiles(void) {
    return SmpNumberOfPagingFiles;
}

WASM_EXPORT BOOLEAN SmpGetRegistrySpecifierPresent(void) {
    return SmpRegistrySpecifierPresent;
}

WASM_EXPORT PPAGING_FILE_DESCRIPTOR SmpGetPagingFileDescriptor(ULONG Index) {
    if (Index >= MAXIMUM_NUMBER_OF_PAGING_FILES || SmpPagingFileDescriptorList.Flink == NULL) {
        return NULL;
    }
    ULONG i = 0;
    PLIST_ENTRY Current = SmpPagingFileDescriptorList.Flink;
    while (Current != &SmpPagingFileDescriptorList) {
        PPAGING_FILE_DESCRIPTOR Desc = CONTAINING_RECORD(Current, PAGING_FILE_DESCRIPTOR, List);
        if (i == Index) {
            return Desc;
        }
        i++;
        Current = Current->Flink;
    }
    return NULL;
}

WASM_EXPORT ULONG SmpGetStructSize(ULONG Which) {
    switch (Which) {
        case 0: return (ULONG)sizeof(ON_DISK_PTE);
        case 1: return (ULONG)sizeof(ON_DISK_MBR);
        case 2: return (ULONG)sizeof(SMPSESSION);
        case 3: return (ULONG)sizeof(PAGING_FILE_DESCRIPTOR);
        case 4: return (ULONG)sizeof(VOLUME_DESCRIPTOR);
        default: return 0u;
    }
}

WASM_EXPORT ULONG SmpGetConstant(ULONG Which) {
    switch (Which) {
        case 0: return MAXIMUM_NUMBER_OF_PAGING_FILES;
        case 1: return STANDARD_DRIVE_LETTER_OFFSET;
        case 2: return PAGING_FILE_ATTRIBUTES;
        case 3: return (ULONG)(MINIMUM_REQUIRED_FREE_SPACE_ON_DISK / SIZE_1_MB);
        case 4: return (ULONG)(MINIMUM_PAGING_FILE_SIZE / SIZE_1_MB);
        case 5: return (ULONG)(PAGING_FILE_SIZE_DELTA / SIZE_1_MB);
        default: return 0u;
    }
}

/* Scratch buffer helper for freestanding wasm32 callers */
static uint8_t SmpScratchBuffer[4096];

WASM_EXPORT PVOID SmpGetScratchBuffer(void) {
    return SmpScratchBuffer;
}
