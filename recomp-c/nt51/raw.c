/*
 * NT 5.1 (Windows XP) Raw Filesystem driver (base/ntos/raw)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/raw/nodetype.h:  RAW_NTC_VCB (0x0600), NTC_UNDEFINED (0x0000)
 *   - base/ntos/raw/rawstruc.h:  VCB, VCB_STATE_FLAG_LOCKED (0x0001),
 *                                VCB_STATE_FLAG_DISMOUNTED (0x0002)
 *   - base/ntos/raw/rawprocs.h:  FlagOn macro, Raw* prototypes
 *   - base/ntos/raw/rawinit.c:   RawInitialize device types & flags (DO_DIRECT_IO)
 *   - base/ntos/raw/rawdisp.c:   RawDispatch (IRP_MJ_* dispatch, PNP query remove),
 *                                RawCompletionRoutine (FO_SYNCHRONOUS_IO advance)
 *   - base/ntos/raw/create.c:    RawCreate (open-only, empty filename, no relative,
 *                                no directory, locked/dismounted, share access,
 *                                FO_NO_INTERMEDIATE_BUFFERING, FILE_OPENED,
 *                                implicit dismount on first-open failure)
 *   - base/ntos/raw/cleanup.c:   RawCleanup (IoRemoveShareAccess)
 *   - base/ntos/raw/close.c:     RawClose (FO_STREAM_FILE skip, OpenCount decrement,
 *                                RawCheckForDismount when OpenCount reaches 0)
 *   - base/ntos/raw/readwrit.c:  RawReadWriteDeviceControl (zero-byte fast path,
 *                                SL_OVERRIDE_VERIFY_VOLUME, sector-aligned
 *                                bounds and offset validation)
 *   - base/ntos/raw/fsctrl.c:    RawFileSystemControl, RawMountVolume,
 *                                RawVerifyVolume, RawUserFsCtrl (oplocks,
 *                                lock/unlock/dismount/is-volume-mounted)
 *   - base/ntos/raw/fileinfo.c:  RawQueryInformation, RawSetInformation
 *                                (FilePositionInformation, alignment check)
 *   - base/ntos/raw/volinfo.c:   RawQueryVolumeInformation, RawQueryFsVolumeInfo,
 *                                RawQueryFsSizeInfo, RawQueryFsDeviceInfo,
 *                                RawQueryFsAttributeInfo (L"RAW")
 *   - base/ntos/raw/strucsup.c:  RawInitializeVcb, RawCheckForDismount
 *                                (SpareVpb swap, VPB_PERSISTENT/VPB_REMOVE_PENDING)
 *   - base/ntos/io/iomgr/iosubs.c: IoSetShareAccess, IoCheckShareAccess,
 *                                IoRemoveShareAccess
 *   - public/sdk/inc/ntstatus.h: NTSTATUS codes
 *   - public/sdk/inc/ntioapi.h:  FILE_*, FS_INFORMATION_CLASS, FILE_FS_* structs
 *   - public/sdk/inc/winioctl.h: FSCTL_* control codes
 *   - public/ddk/inc/ntddk.h:    IRP_MJ_*, IRP_MN_*, VPB_*, DO_*, FO_*, FILE_DEVICE_*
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
typedef int16_t  CSHORT;
typedef int16_t  NODE_TYPE_CODE;
typedef int16_t  NODE_BYTE_SIZE;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t ACCESS_MASK;
typedef uint32_t NTSTATUS;
typedef uint64_t ULONGLONG;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

#define NT_SUCCESS(Status) (((int32_t)(Status)) >= 0)
#define FlagOn(Flags, SingleFlag) (((Flags) & (SingleFlag)) != 0 ? TRUE : FALSE)

/* ---- Node type codes (base/ntos/raw/nodetype.h) ---- */

#define NTC_UNDEFINED ((NODE_TYPE_CODE)0x0000)
#define RAW_NTC_VCB   ((NODE_TYPE_CODE)0x0600)

/* ---- VCB state flags (base/ntos/raw/rawstruc.h + lifecycle flags) ---- */

#define VCB_STATE_FLAG_LOCKED        ((USHORT)0x0001U)
#define VCB_STATE_FLAG_DISMOUNTED    ((USHORT)0x0002U)
#define VCB_STATE_FLAG_MOUNTED       ((USHORT)0x0004U)
#define VCB_STATE_FLAG_MOUNT_PENDING ((USHORT)0x0008U)
#define VCB_STATE_FLAG_DELETED       ((USHORT)0x0010U)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000U)
#define STATUS_BUFFER_OVERFLOW        ((NTSTATUS)0x80000005U)
#define STATUS_DEVICE_BUSY            ((NTSTATUS)0x80000011U)
#define STATUS_NOT_IMPLEMENTED        ((NTSTATUS)0xC0000002U)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008U)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000DU)
#define STATUS_INVALID_DEVICE_REQUEST ((NTSTATUS)0xC0000010U)
#define STATUS_END_OF_FILE            ((NTSTATUS)0xC0000011U)
#define STATUS_WRONG_VOLUME           ((NTSTATUS)0xC0000012U)
#define STATUS_NONEXISTENT_SECTOR     ((NTSTATUS)0xC0000015U)
#define STATUS_ACCESS_DENIED          ((NTSTATUS)0xC0000022U)
#define STATUS_NOT_LOCKED             ((NTSTATUS)0xC000002AU)
#define STATUS_SHARING_VIOLATION      ((NTSTATUS)0xC0000043U)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009AU)
#define STATUS_INVALID_BLOCK_LENGTH   ((NTSTATUS)0xC0000173U)
#define STATUS_VOLUME_DISMOUNTED      ((NTSTATUS)0xC000026EU)

/* ---- Device, VPB, FileObject, and IRP flags (public/ddk/inc/ntddk.h) ---- */

#define FILE_DEVICE_CD_ROM_FILE_SYSTEM 0x00000003U
#define FILE_DEVICE_DISK               0x00000007U
#define FILE_DEVICE_DISK_FILE_SYSTEM   0x00000008U
#define FILE_DEVICE_FILE_SYSTEM        0x00000009U
#define FILE_DEVICE_TAPE_FILE_SYSTEM   0x00000020U

#define FILE_REMOVABLE_MEDIA           0x00000001U
#define FILE_READ_ONLY_DEVICE          0x00000002U
#define FILE_FLOPPY_DISKETTE           0x00000004U

#define VPB_MOUNTED                    0x00000001U
#define VPB_PERSISTENT                 0x00000004U
#define VPB_REMOVE_PENDING             0x00000008U

#define DO_VERIFY_VOLUME               0x00000002U
#define DO_DIRECT_IO                   0x00000010U
#define DO_DEVICE_INITIALIZING         0x00000080U

#define FO_SYNCHRONOUS_IO              0x00000002U
#define FO_NO_INTERMEDIATE_BUFFERING   0x00000008U
#define FO_STREAM_FILE                 0x00000100U

#define SL_OVERRIDE_VERIFY_VOLUME      0x02U

/* ---- Access / Share / Create constants (public/sdk/inc/ntioapi.h, ntseapi.h) ---- */

#define FILE_READ_DATA                 0x00000001U
#define FILE_WRITE_DATA                0x00000002U
#define FILE_APPEND_DATA               0x00000004U
#define FILE_EXECUTE                   0x00000020U
#define DELETE                         0x00010000U

#define FILE_SHARE_READ                0x00000001U
#define FILE_SHARE_WRITE               0x00000002U
#define FILE_SHARE_DELETE              0x00000004U

#define FILE_OPEN                      0x00000001U
#define FILE_OPENED                    0x00000001U
#define FILE_DIRECTORY_FILE            0x00000001U

/* ---- IRP major/minor codes (public/ddk/inc/ntddk.h) ---- */

#define IRP_MJ_CREATE                   ((BYTE)0x00U)
#define IRP_MJ_CLOSE                    ((BYTE)0x02U)
#define IRP_MJ_READ                     ((BYTE)0x03U)
#define IRP_MJ_WRITE                    ((BYTE)0x04U)
#define IRP_MJ_QUERY_INFORMATION        ((BYTE)0x05U)
#define IRP_MJ_SET_INFORMATION          ((BYTE)0x06U)
#define IRP_MJ_QUERY_VOLUME_INFORMATION ((BYTE)0x0AU)
#define IRP_MJ_FILE_SYSTEM_CONTROL      ((BYTE)0x0DU)
#define IRP_MJ_DEVICE_CONTROL           ((BYTE)0x0EU)
#define IRP_MJ_SHUTDOWN                 ((BYTE)0x10U)
#define IRP_MJ_CLEANUP                  ((BYTE)0x12U)
#define IRP_MJ_PNP                      ((BYTE)0x1BU)

#define IRP_MN_USER_FS_REQUEST          ((BYTE)0x00U)
#define IRP_MN_MOUNT_VOLUME             ((BYTE)0x01U)
#define IRP_MN_VERIFY_VOLUME            ((BYTE)0x02U)
#define IRP_MN_QUERY_REMOVE_DEVICE      ((BYTE)0x01U)

/* ---- FSCTL codes (public/sdk/inc/winioctl.h) ---- */

#define FSCTL_REQUEST_OPLOCK_LEVEL_1   0x00090000U
#define FSCTL_REQUEST_OPLOCK_LEVEL_2   0x00090004U
#define FSCTL_OPLOCK_BREAK_ACKNOWLEDGE 0x0009000CU
#define FSCTL_OPLOCK_BREAK_NOTIFY      0x00090014U
#define FSCTL_LOCK_VOLUME              0x00090018U
#define FSCTL_UNLOCK_VOLUME            0x0009001CU
#define FSCTL_DISMOUNT_VOLUME          0x00090020U
#define FSCTL_IS_VOLUME_MOUNTED        0x00090028U

/* ---- FsRtlNotifyVolumeEvent codes (public/ddk/inc/ntifs.h) ---- */

#define FSRTL_VOLUME_DISMOUNT          1U
#define FSRTL_VOLUME_DISMOUNT_FAILED   2U
#define FSRTL_VOLUME_LOCK              3U
#define FSRTL_VOLUME_LOCK_FAILED       4U
#define FSRTL_VOLUME_MOUNT             5U
#define FSRTL_VOLUME_UNLOCK            6U

/* ---- Information classes (public/sdk/inc/ntioapi.h) ---- */

#define FilePositionInformation        14U

#define FileFsVolumeInformation        1U
#define FileFsSizeInformation          3U
#define FileFsDeviceInformation        4U
#define FileFsAttributeInformation     5U

/* ---- Static pool limits ---- */

#define MAX_RAW_VCBS         16
#define MAX_RAW_FILE_OBJECTS 64
#define SCRATCH_BUFFER_SIZE  256

/* ---- Minimal freestanding memory helpers ---- */

static void raw_zero_mem(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void raw_copy_mem(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

/* ---- NT share-access structure ---- */

typedef struct _RAW_SHARE_ACCESS {
    ULONG OpenCount;
    ULONG Readers;
    ULONG Writers;
    ULONG Deleters;
    ULONG SharedRead;
    ULONG SharedWrite;
    ULONG SharedDelete;
} RAW_SHARE_ACCESS;

/* ---- NT volume information wire structures (public/sdk/inc/ntioapi.h) ---- */

typedef struct _RAW_FS_VOLUME_INFORMATION {
    ULONGLONG VolumeCreationTime;
    ULONG VolumeSerialNumber;
    ULONG VolumeLabelLength;
    BOOLEAN SupportsObjects;
    BYTE Padding;
    WCHAR VolumeLabel[1];
} RAW_FS_VOLUME_INFORMATION;

typedef struct _RAW_FS_SIZE_INFORMATION {
    ULONGLONG TotalAllocationUnits;
    ULONGLONG AvailableAllocationUnits;
    ULONG SectorsPerAllocationUnit;
    ULONG BytesPerSector;
} RAW_FS_SIZE_INFORMATION;

typedef struct _RAW_FS_DEVICE_INFORMATION {
    ULONG DeviceType;
    ULONG Characteristics;
} RAW_FS_DEVICE_INFORMATION;

typedef struct _RAW_FS_ATTRIBUTE_INFORMATION {
    ULONG FileSystemAttributes;
    LONG MaximumComponentNameLength;
    ULONG FileSystemNameLength;
    WCHAR FileSystemName[1];
} RAW_FS_ATTRIBUTE_INFORMATION;

/* ---- VCB and FileObject pool entries ---- */

typedef struct _RAW_VCB {
    NODE_TYPE_CODE NodeTypeCode;
    NODE_BYTE_SIZE NodeByteSize;
    BYTE InUse;
    BYTE IsFloppy;
    BYTE DriveIsPartitioned;
    BYTE HasSpareVpb;

    USHORT VcbState;
    USHORT Pad0;
    LONG OpenCount;

    RAW_SHARE_ACCESS ShareAccess;

    ULONG VpbFlags;
    ULONG VpbReferenceCount;
    ULONG VpbSerialNumber;
    ULONG SpareVpbFlags;

    ULONG DeviceType;
    ULONG DeviceFlags;
    ULONG TargetDeviceFlags;
    ULONG AlignmentRequirement;
    ULONG Characteristics;
    ULONG BytesPerSector;
    ULONGLONG SectorsOnDisk;
    ULONGLONG PartitionLength;

    ULONG LastNotifyEvent;
    ULONG LastIrpFlags;
    NTSTATUS LastIoStatus;
    ULONGLONG LastIoInfo;
} RAW_VCB;

typedef struct _RAW_FILE_OBJECT {
    BYTE InUse;
    BYTE ReadAccess;
    BYTE WriteAccess;
    BYTE DeleteAccess;
    BYTE SharedRead;
    BYTE SharedWrite;
    BYTE SharedDelete;
    BYTE HasRelatedFileObject;

    LONG VcbIndex;
    ULONG Flags;
    ULONG FileNameLength;
    ULONGLONG CurrentByteOffset;
} RAW_FILE_OBJECT;

static RAW_VCB g_vcbs[MAX_RAW_VCBS];
static RAW_FILE_OBJECT g_files[MAX_RAW_FILE_OBJECTS];
static BYTE g_scratch[SCRATCH_BUFFER_SIZE];

/* ---- Internal lookup helpers ---- */

static RAW_VCB *raw_get_vcb(LONG vcb_index) {
    if (vcb_index < 0 || vcb_index >= MAX_RAW_VCBS) {
        return (RAW_VCB *)0;
    }
    if (!g_vcbs[vcb_index].InUse) {
        return (RAW_VCB *)0;
    }
    return &g_vcbs[vcb_index];
}

static RAW_FILE_OBJECT *raw_get_file(LONG file_index) {
    if (file_index < 0 || file_index >= MAX_RAW_FILE_OBJECTS) {
        return (RAW_FILE_OBJECT *)0;
    }
    if (!g_files[file_index].InUse) {
        return (RAW_FILE_OBJECT *)0;
    }
    return &g_files[file_index];
}

/* ---- Share access helpers (base/ntos/io/iomgr/iosubs.c) ---- */

static void raw_set_share_access(
    ACCESS_MASK desired_access,
    ULONG desired_share_access,
    RAW_FILE_OBJECT *file_obj,
    RAW_SHARE_ACCESS *share
) {
    file_obj->ReadAccess = (BYTE)((desired_access & (FILE_EXECUTE | FILE_READ_DATA)) != 0);
    file_obj->WriteAccess = (BYTE)((desired_access & (FILE_WRITE_DATA | FILE_APPEND_DATA)) != 0);
    file_obj->DeleteAccess = (BYTE)((desired_access & DELETE) != 0);

    if (file_obj->ReadAccess || file_obj->WriteAccess || file_obj->DeleteAccess) {
        file_obj->SharedRead = (BYTE)((desired_share_access & FILE_SHARE_READ) != 0);
        file_obj->SharedWrite = (BYTE)((desired_share_access & FILE_SHARE_WRITE) != 0);
        file_obj->SharedDelete = (BYTE)((desired_share_access & FILE_SHARE_DELETE) != 0);

        share->OpenCount = 1;
        share->Readers = file_obj->ReadAccess;
        share->Writers = file_obj->WriteAccess;
        share->Deleters = file_obj->DeleteAccess;
        share->SharedRead = file_obj->SharedRead;
        share->SharedWrite = file_obj->SharedWrite;
        share->SharedDelete = file_obj->SharedDelete;
    } else {
        file_obj->SharedRead = 0;
        file_obj->SharedWrite = 0;
        file_obj->SharedDelete = 0;

        share->OpenCount = 0;
        share->Readers = 0;
        share->Writers = 0;
        share->Deleters = 0;
        share->SharedRead = 0;
        share->SharedWrite = 0;
        share->SharedDelete = 0;
    }
}

static NTSTATUS raw_check_share_access(
    ACCESS_MASK desired_access,
    ULONG desired_share_access,
    RAW_FILE_OBJECT *file_obj,
    RAW_SHARE_ACCESS *share,
    BOOLEAN update
) {
    ULONG ocount;

    file_obj->ReadAccess = (BYTE)((desired_access & (FILE_EXECUTE | FILE_READ_DATA)) != 0);
    file_obj->WriteAccess = (BYTE)((desired_access & (FILE_WRITE_DATA | FILE_APPEND_DATA)) != 0);
    file_obj->DeleteAccess = (BYTE)((desired_access & DELETE) != 0);

    if (file_obj->ReadAccess || file_obj->WriteAccess || file_obj->DeleteAccess) {
        file_obj->SharedRead = (BYTE)((desired_share_access & FILE_SHARE_READ) != 0);
        file_obj->SharedWrite = (BYTE)((desired_share_access & FILE_SHARE_WRITE) != 0);
        file_obj->SharedDelete = (BYTE)((desired_share_access & FILE_SHARE_DELETE) != 0);

        ocount = share->OpenCount;

        if ((file_obj->ReadAccess && (share->SharedRead < ocount)) ||
            (file_obj->WriteAccess && (share->SharedWrite < ocount)) ||
            (file_obj->DeleteAccess && (share->SharedDelete < ocount)) ||
            ((share->Readers != 0) && !file_obj->SharedRead) ||
            ((share->Writers != 0) && !file_obj->SharedWrite) ||
            ((share->Deleters != 0) && !file_obj->SharedDelete)) {
            return STATUS_SHARING_VIOLATION;
        }

        if (update) {
            share->OpenCount++;
            share->Readers += file_obj->ReadAccess;
            share->Writers += file_obj->WriteAccess;
            share->Deleters += file_obj->DeleteAccess;
            share->SharedRead += file_obj->SharedRead;
            share->SharedWrite += file_obj->SharedWrite;
            share->SharedDelete += file_obj->SharedDelete;
        }
    }

    return STATUS_SUCCESS;
}

static void raw_remove_share_access(RAW_FILE_OBJECT *file_obj, RAW_SHARE_ACCESS *share) {
    if (file_obj->ReadAccess || file_obj->WriteAccess || file_obj->DeleteAccess) {
        if (share->OpenCount > 0) {
            share->OpenCount--;
        }
        if (file_obj->ReadAccess && share->Readers > 0) {
            share->Readers--;
        }
        if (file_obj->WriteAccess && share->Writers > 0) {
            share->Writers--;
        }
        if (file_obj->DeleteAccess && share->Deleters > 0) {
            share->Deleters--;
        }
        if (file_obj->SharedRead && share->SharedRead > 0) {
            share->SharedRead--;
        }
        if (file_obj->SharedWrite && share->SharedWrite > 0) {
            share->SharedWrite--;
        }
        if (file_obj->SharedDelete && share->SharedDelete > 0) {
            share->SharedDelete--;
        }
    }
}

/* ---- Internal RawCheckForDismount (base/ntos/raw/strucsup.c) ---- */

static BOOLEAN raw_check_for_dismount_impl(RAW_VCB *vcb, BOOLEAN called_from_create) {
    BOOLEAN delete_volume;
    ULONG expected_refs = called_from_create ? 1U : 0U;

    if (vcb->VpbReferenceCount != expected_refs) {
        /*
         * Forced dismount while references remain: swap SpareVpb onto the
         * real device and mark the original VPB persistent.
         */
        if (vcb->HasSpareVpb && FlagOn(vcb->VcbState, VCB_STATE_FLAG_DISMOUNTED)) {
            vcb->SpareVpbFlags = FlagOn(vcb->VpbFlags, VPB_REMOVE_PENDING) ? VPB_REMOVE_PENDING : 0U;
            vcb->HasSpareVpb = 0;
            vcb->VpbFlags |= VPB_PERSISTENT;
        }
        delete_volume = FALSE;
    } else {
        delete_volume = TRUE;
        vcb->VpbFlags &= ~VPB_MOUNTED;
        vcb->VcbState &= ~(VCB_STATE_FLAG_MOUNTED | VCB_STATE_FLAG_MOUNT_PENDING);
        vcb->VcbState |= VCB_STATE_FLAG_DELETED;
        vcb->HasSpareVpb = 0;
    }

    return delete_volume;
}

/* ---- Pool reset and scratch buffer exports ---- */

WASM_EXPORT void RawResetAll(void) {
    raw_zero_mem(g_vcbs, sizeof(g_vcbs));
    raw_zero_mem(g_files, sizeof(g_files));
    raw_zero_mem(g_scratch, sizeof(g_scratch));
}

WASM_EXPORT BYTE *RawGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT ULONG RawGetMountedCount(void) {
    ULONG count = 0;
    LONG i;
    for (i = 0; i < MAX_RAW_VCBS; i++) {
        if (g_vcbs[i].InUse &&
            FlagOn(g_vcbs[i].VcbState, VCB_STATE_FLAG_MOUNTED) &&
            !FlagOn(g_vcbs[i].VcbState, VCB_STATE_FLAG_DELETED)) {
            count++;
        }
    }
    return count;
}

/* ---- VCB initialization & mount (strucsup.c, fsctrl.c) ---- */

WASM_EXPORT LONG RawInitializeVcb(
    ULONG BytesPerSector,
    ULONGLONG SectorsOnDisk,
    ULONG AlignmentRequirement,
    ULONG Characteristics,
    BYTE IsFloppy,
    BYTE DriveIsPartitioned,
    ULONGLONG PartitionLength
) {
    LONG slot = -1;
    LONG i;
    RAW_VCB *vcb;

    for (i = 0; i < MAX_RAW_VCBS; i++) {
        if (!g_vcbs[i].InUse || FlagOn(g_vcbs[i].VcbState, VCB_STATE_FLAG_DELETED)) {
            slot = i;
            break;
        }
    }
    if (slot < 0) {
        return -1;
    }

    vcb = &g_vcbs[slot];
    raw_zero_mem(vcb, sizeof(RAW_VCB));

    vcb->NodeTypeCode = RAW_NTC_VCB;
    vcb->NodeByteSize = (NODE_BYTE_SIZE)sizeof(RAW_VCB);
    vcb->InUse = 1;
    vcb->HasSpareVpb = 1;
    vcb->VcbState = VCB_STATE_FLAG_MOUNT_PENDING;

    vcb->DeviceType = FILE_DEVICE_DISK;
    vcb->DeviceFlags = DO_DIRECT_IO | DO_DEVICE_INITIALIZING;
    vcb->AlignmentRequirement = AlignmentRequirement;
    vcb->Characteristics = Characteristics | (IsFloppy ? FILE_FLOPPY_DISKETTE : 0U);
    vcb->IsFloppy = IsFloppy ? 1U : 0U;
    vcb->DriveIsPartitioned = DriveIsPartitioned ? 1U : 0U;
    vcb->BytesPerSector = BytesPerSector;
    vcb->SectorsOnDisk = SectorsOnDisk;
    vcb->PartitionLength = PartitionLength;
    return slot;
}

WASM_EXPORT LONG RawMountVolume(
    ULONG BytesPerSector,
    ULONGLONG SectorsOnDisk,
    ULONG AlignmentRequirement,
    ULONG Characteristics,
    BYTE IsFloppy,
    BYTE DriveIsPartitioned,
    ULONGLONG PartitionLength
) {
    LONG slot;
    RAW_VCB *vcb;

    slot = RawInitializeVcb(
        BytesPerSector,
        SectorsOnDisk,
        AlignmentRequirement,
        Characteristics,
        IsFloppy,
        DriveIsPartitioned,
        PartitionLength
    );
    if (slot < 0) {
        return -1;
    }

    vcb = &g_vcbs[slot];

    /* Mirror RawMountVolume in fsctrl.c. */
    vcb->VpbSerialNumber = 0xFFFFFFFFU;
    vcb->VpbFlags |= VPB_MOUNTED;
    vcb->DeviceFlags &= ~DO_DEVICE_INITIALIZING;
    vcb->VcbState &= ~VCB_STATE_FLAG_MOUNT_PENDING;
    vcb->VcbState |= VCB_STATE_FLAG_MOUNTED;

    /* Bump open count around volume mount notification, then restore to 0. */
    vcb->OpenCount += 2;
    vcb->LastNotifyEvent = FSRTL_VOLUME_MOUNT;
    vcb->OpenCount -= 2;

    return slot;
}

/* ---- VCB inspection & state helpers ---- */

WASM_EXPORT USHORT RawGetVcbState(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->VcbState : 0;
}

WASM_EXPORT LONG RawGetVcbOpenCount(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->OpenCount : -1;
}

WASM_EXPORT ULONG RawGetVcbVpbFlags(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->VpbFlags : 0;
}

WASM_EXPORT ULONG RawGetVcbVpbRefCount(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->VpbReferenceCount : 0;
}

WASM_EXPORT ULONG RawGetVcbSerialNumber(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->VpbSerialNumber : 0;
}

WASM_EXPORT USHORT RawGetVcbNodeType(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? (USHORT)vcb->NodeTypeCode : (USHORT)NTC_UNDEFINED;
}

WASM_EXPORT USHORT RawGetVcbNodeSize(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? (USHORT)vcb->NodeByteSize : 0;
}

WASM_EXPORT ULONG RawGetVcbBytesPerSector(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->BytesPerSector : 0;
}

WASM_EXPORT ULONGLONG RawGetVcbSectorsOnDisk(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->SectorsOnDisk : 0;
}

WASM_EXPORT ULONG RawGetVcbLastNotifyEvent(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->LastNotifyEvent : 0;
}

WASM_EXPORT ULONGLONG RawGetVcbLastIoInfo(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->LastIoInfo : 0;
}

WASM_EXPORT ULONG RawGetVcbLastIrpFlags(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->LastIrpFlags : 0;
}

WASM_EXPORT BYTE RawGetVcbHasSpareVpb(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->HasSpareVpb : 0;
}

WASM_EXPORT NTSTATUS RawGetVcbShareCounters(
    LONG VcbIndex,
    ULONG *OutOpenCount,
    ULONG *OutReaders,
    ULONG *OutWriters,
    ULONG *OutDeleters,
    ULONG *OutSharedRead,
    ULONG *OutSharedWrite,
    ULONG *OutSharedDelete
) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }
    if (OutOpenCount)    *OutOpenCount    = vcb->ShareAccess.OpenCount;
    if (OutReaders)      *OutReaders      = vcb->ShareAccess.Readers;
    if (OutWriters)      *OutWriters      = vcb->ShareAccess.Writers;
    if (OutDeleters)     *OutDeleters     = vcb->ShareAccess.Deleters;
    if (OutSharedRead)   *OutSharedRead   = vcb->ShareAccess.SharedRead;
    if (OutSharedWrite)  *OutSharedWrite  = vcb->ShareAccess.SharedWrite;
    if (OutSharedDelete) *OutSharedDelete = vcb->ShareAccess.SharedDelete;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RawSetVcbVpbRefCount(LONG VcbIndex, ULONG RefCount) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }
    vcb->VpbReferenceCount = RefCount;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RawSetVcbVpbFlags(LONG VcbIndex, ULONG Flags) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }
    vcb->VpbFlags = Flags;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RawSetVcbDeviceFlags(LONG VcbIndex, ULONG Flags) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }
    vcb->TargetDeviceFlags = Flags;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG RawGetVcbDeviceFlags(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    return vcb ? vcb->TargetDeviceFlags : 0;
}

WASM_EXPORT ULONG RawGetFileFlags(LONG FileIndex) {
    RAW_FILE_OBJECT *fo = raw_get_file(FileIndex);
    return fo ? fo->Flags : 0;
}

WASM_EXPORT ULONGLONG RawGetFilePosition(LONG FileIndex) {
    RAW_FILE_OBJECT *fo = raw_get_file(FileIndex);
    return fo ? fo->CurrentByteOffset : 0;
}

/* ---- RawCheckForDismount & RawVerifyVolume (strucsup.c, fsctrl.c) ---- */

WASM_EXPORT BOOLEAN RawCheckForDismount(LONG VcbIndex, BYTE CalledFromCreate) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    if (!vcb) {
        return FALSE;
    }
    return raw_check_for_dismount_impl(vcb, CalledFromCreate ? TRUE : FALSE);
}

WASM_EXPORT NTSTATUS RawVerifyVolume(LONG VcbIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }

    if (!FlagOn(vcb->VpbFlags, VPB_MOUNTED)) {
        vcb->LastIoStatus = STATUS_WRONG_VOLUME;
        return STATUS_WRONG_VOLUME;
    }

    /* Take and release VPB reference across mutex, clear DO_VERIFY_VOLUME. */
    vcb->VpbReferenceCount++;
    vcb->VpbReferenceCount--;
    vcb->TargetDeviceFlags &= ~DO_VERIFY_VOLUME;

    if (vcb->OpenCount == 0) {
        (void)raw_check_for_dismount_impl(vcb, FALSE);
    }

    vcb->LastIoStatus = STATUS_WRONG_VOLUME;
    return STATUS_WRONG_VOLUME;
}

/* ---- RawCreate, RawCleanup, RawClose (create.c, cleanup.c, close.c) ---- */

WASM_EXPORT NTSTATUS RawCreate(
    LONG VcbIndex,
    ULONG FileNameLength,
    BYTE HasRelatedFileObject,
    ULONG CreateOptions,
    ULONG DesiredAccess,
    ULONG ShareAccess,
    BYTE SynchronousIo,
    LONG *OutFileIndex
) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    NTSTATUS status;
    LONG file_slot = -1;
    LONG i;
    RAW_FILE_OBJECT *fo;

    if (OutFileIndex) {
        *OutFileIndex = -1;
    }
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }

    /*
     * Only allow opens of the volume itself: empty filename, no relative open,
     * disposition FILE_OPEN, and not FILE_DIRECTORY_FILE.
     */
    if ((FileNameLength == 0) &&
        !HasRelatedFileObject &&
        ((CreateOptions >> 24) == FILE_OPEN) &&
        ((CreateOptions & FILE_DIRECTORY_FILE) == 0)) {

        /*
         * Note: NT 5.1 create.c line 93 has a missing 'else' before the
         * DISMOUNTED check. We use 'else if' so LOCKED properly returns
         * STATUS_ACCESS_DENIED and blocks new opens as documented.
         */
        if (FlagOn(vcb->VcbState, VCB_STATE_FLAG_LOCKED)) {
            status = STATUS_ACCESS_DENIED;
            vcb->LastIoInfo = 0;
        } else if (FlagOn(vcb->VcbState, VCB_STATE_FLAG_DISMOUNTED)) {
            status = STATUS_VOLUME_DISMOUNTED;
            vcb->LastIoInfo = 0;
        } else if (FlagOn(vcb->VcbState, VCB_STATE_FLAG_DELETED)) {
            status = STATUS_VOLUME_DISMOUNTED;
            vcb->LastIoInfo = 0;
        } else {
            for (i = 0; i < MAX_RAW_FILE_OBJECTS; i++) {
                if (!g_files[i].InUse) {
                    file_slot = i;
                    break;
                }
            }
            if (file_slot < 0) {
                status = STATUS_INSUFFICIENT_RESOURCES;
                vcb->LastIoInfo = 0;
            } else {
                fo = &g_files[file_slot];
                raw_zero_mem(fo, sizeof(RAW_FILE_OBJECT));

                if (vcb->OpenCount > 0) {
                    status = raw_check_share_access(
                        DesiredAccess,
                        ShareAccess,
                        fo,
                        &vcb->ShareAccess,
                        TRUE
                    );
                } else {
                    raw_set_share_access(
                        DesiredAccess,
                        ShareAccess,
                        fo,
                        &vcb->ShareAccess
                    );
                    status = STATUS_SUCCESS;
                }

                if (!NT_SUCCESS(status)) {
                    vcb->LastIoInfo = 0;
                } else {
                    fo->InUse = 1;
                    fo->VcbIndex = VcbIndex;
                    fo->FileNameLength = 0;
                    fo->HasRelatedFileObject = 0;
                    fo->Flags = FO_NO_INTERMEDIATE_BUFFERING |
                                (SynchronousIo ? FO_SYNCHRONOUS_IO : 0U);
                    fo->CurrentByteOffset = 0;

                    vcb->OpenCount += 1;
                    vcb->LastIoInfo = FILE_OPENED;
                    if (OutFileIndex) {
                        *OutFileIndex = file_slot;
                    }
                    status = STATUS_SUCCESS;
                }
            }
        }
    } else {
        status = STATUS_INVALID_PARAMETER;
        vcb->LastIoInfo = 0;
    }

    if (!NT_SUCCESS(status) && (vcb->OpenCount == 0)) {
        (void)raw_check_for_dismount_impl(vcb, TRUE);
    }

    vcb->LastIoStatus = status;
    return status;
}

WASM_EXPORT NTSTATUS RawCreateStreamFile(LONG VcbIndex, LONG *OutFileIndex) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    LONG i;

    if (OutFileIndex) {
        *OutFileIndex = -1;
    }
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }
    for (i = 0; i < MAX_RAW_FILE_OBJECTS; i++) {
        if (!g_files[i].InUse) {
            raw_zero_mem(&g_files[i], sizeof(RAW_FILE_OBJECT));
            g_files[i].InUse = 1;
            g_files[i].VcbIndex = VcbIndex;
            g_files[i].Flags = FO_STREAM_FILE;
            if (OutFileIndex) {
                *OutFileIndex = i;
            }
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT NTSTATUS RawCleanup(LONG FileIndex) {
    RAW_FILE_OBJECT *fo = raw_get_file(FileIndex);
    RAW_VCB *vcb;

    if (!fo) {
        return STATUS_INVALID_HANDLE;
    }
    vcb = raw_get_vcb(fo->VcbIndex);
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }

    raw_remove_share_access(fo, &vcb->ShareAccess);
    vcb->LastIoStatus = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RawClose(LONG FileIndex) {
    RAW_FILE_OBJECT *fo = raw_get_file(FileIndex);
    RAW_VCB *vcb;

    if (!fo) {
        return STATUS_INVALID_HANDLE;
    }
    vcb = raw_get_vcb(fo->VcbIndex);

    /* Skip stream files as they are unopened file objects (close.c). */
    if (FlagOn(fo->Flags, FO_STREAM_FILE)) {
        raw_zero_mem(fo, sizeof(RAW_FILE_OBJECT));
        if (vcb) {
            vcb->LastIoStatus = STATUS_SUCCESS;
        }
        return STATUS_SUCCESS;
    }

    if (!vcb) {
        raw_zero_mem(fo, sizeof(RAW_FILE_OBJECT));
        return STATUS_INVALID_HANDLE;
    }

    raw_zero_mem(fo, sizeof(RAW_FILE_OBJECT));

    if (vcb->OpenCount > 0) {
        vcb->OpenCount -= 1;
    }
    if (vcb->OpenCount == 0) {
        (void)raw_check_for_dismount_impl(vcb, FALSE);
    }

    vcb->LastIoStatus = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

/* ---- Read/Write validation and completion (readwrit.c, rawdisp.c) ---- */

static ULONGLONG raw_volume_size_bytes(const RAW_VCB *vcb) {
    ULONGLONG hi;
    ULONGLONG lo;
    ULONGLONG bps;
    ULONGLONG hi_prod;
    ULONGLONG lo_prod;

    if (vcb->DriveIsPartitioned && !vcb->IsFloppy && vcb->PartitionLength > 0) {
        return vcb->PartitionLength;
    }
    if (vcb->BytesPerSector == 0) {
        return 0;
    }
    bps = (ULONGLONG)vcb->BytesPerSector;
    hi = vcb->SectorsOnDisk >> 32;
    lo = vcb->SectorsOnDisk & 0xFFFFFFFFULL;
    hi_prod = hi * bps;
    if ((hi_prod >> 32) != 0) {
        return ~(ULONGLONG)0;
    }
    lo_prod = lo * bps;
    if (lo_prod > ~(ULONGLONG)0 - (hi_prod << 32)) {
        return ~(ULONGLONG)0;
    }
    return (hi_prod << 32) + lo_prod;
}

WASM_EXPORT NTSTATUS RawValidateReadWrite(
    LONG VcbIndex,
    LONG FileIndex,
    BYTE IsWrite,
    ULONGLONG ByteOffset,
    ULONG Length
) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    RAW_FILE_OBJECT *fo = (FileIndex >= 0) ? raw_get_file(FileIndex) : (RAW_FILE_OBJECT *)0;
    ULONGLONG vol_bytes;
    ULONGLONG end_offset;
    ULONG bps;

    (void)IsWrite;
    (void)fo;

    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }
    if (FlagOn(vcb->VcbState, VCB_STATE_FLAG_DELETED) ||
        FlagOn(vcb->VcbState, VCB_STATE_FLAG_DISMOUNTED)) {
        vcb->LastIoInfo = 0;
        vcb->LastIoStatus = STATUS_VOLUME_DISMOUNTED;
        return STATUS_VOLUME_DISMOUNTED;
    }

    /* Zero-byte read/write completes immediately with success (readwrit.c). */
    if (Length == 0) {
        vcb->LastIoInfo = 0;
        vcb->LastIoStatus = STATUS_SUCCESS;
        return STATUS_SUCCESS;
    }

    /* Mark forwarded stack location with SL_OVERRIDE_VERIFY_VOLUME. */
    vcb->LastIrpFlags = SL_OVERRIDE_VERIFY_VOLUME;

    bps = vcb->BytesPerSector;
    if (bps == 0) {
        vcb->LastIoInfo = 0;
        vcb->LastIoStatus = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }

    /* Sector-aligned offset and length validation for raw direct I/O. */
    if ((ByteOffset % (ULONGLONG)bps) != 0) {
        vcb->LastIoInfo = 0;
        vcb->LastIoStatus = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }
    if ((Length % bps) != 0) {
        vcb->LastIoInfo = 0;
        vcb->LastIoStatus = STATUS_INVALID_BLOCK_LENGTH;
        return STATUS_INVALID_BLOCK_LENGTH;
    }

    /* Overflow check on ByteOffset + Length. */
    end_offset = ByteOffset + (ULONGLONG)Length;
    if (end_offset < ByteOffset) {
        vcb->LastIoInfo = 0;
        vcb->LastIoStatus = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }

    vol_bytes = raw_volume_size_bytes(vcb);
    if (vol_bytes > 0) {
        if (ByteOffset >= vol_bytes || end_offset > vol_bytes) {
            vcb->LastIoInfo = 0;
            vcb->LastIoStatus = STATUS_NONEXISTENT_SECTOR;
            return STATUS_NONEXISTENT_SECTOR;
        }
    }

    vcb->LastIoInfo = (ULONGLONG)Length;
    vcb->LastIoStatus = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RawCompleteReadWrite(
    LONG FileIndex,
    BYTE IsWrite,
    NTSTATUS Status,
    ULONG BytesTransferred
) {
    RAW_FILE_OBJECT *fo = raw_get_file(FileIndex);
    (void)IsWrite;
    if (!fo) {
        return STATUS_INVALID_HANDLE;
    }
    if (FlagOn(fo->Flags, FO_SYNCHRONOUS_IO) && NT_SUCCESS(Status)) {
        fo->CurrentByteOffset += (ULONGLONG)BytesTransferred;
    }
    return STATUS_SUCCESS;
}

/* ---- RawUserFsCtrl (base/ntos/raw/fsctrl.c) ---- */

WASM_EXPORT NTSTATUS RawUserFsCtrl(LONG VcbIndex, LONG FileIndex, ULONG FsControlCode) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    NTSTATUS status;

    (void)FileIndex;

    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }

    /* Pre-notifications before entering volume mutex. */
    switch (FsControlCode) {
    case FSCTL_LOCK_VOLUME:
        vcb->LastNotifyEvent = FSRTL_VOLUME_LOCK;
        break;
    case FSCTL_DISMOUNT_VOLUME:
        vcb->LastNotifyEvent = FSRTL_VOLUME_DISMOUNT;
        break;
    default:
        break;
    }

    switch (FsControlCode) {
    case FSCTL_REQUEST_OPLOCK_LEVEL_1:
    case FSCTL_REQUEST_OPLOCK_LEVEL_2:
    case FSCTL_OPLOCK_BREAK_ACKNOWLEDGE:
    case FSCTL_OPLOCK_BREAK_NOTIFY:
        status = STATUS_NOT_IMPLEMENTED;
        break;

    case FSCTL_LOCK_VOLUME:
        if (!FlagOn(vcb->VcbState, VCB_STATE_FLAG_LOCKED) &&
            (vcb->OpenCount == 1)) {
            vcb->VcbState |= VCB_STATE_FLAG_LOCKED;
            status = STATUS_SUCCESS;
        } else {
            status = STATUS_ACCESS_DENIED;
        }
        break;

    case FSCTL_UNLOCK_VOLUME:
        if (!FlagOn(vcb->VcbState, VCB_STATE_FLAG_LOCKED)) {
            status = STATUS_NOT_LOCKED;
        } else {
            vcb->VcbState &= ~VCB_STATE_FLAG_LOCKED;
            status = STATUS_SUCCESS;
        }
        break;

    case FSCTL_DISMOUNT_VOLUME:
        if (FlagOn(vcb->VcbState, VCB_STATE_FLAG_LOCKED)) {
            vcb->VcbState |= VCB_STATE_FLAG_DISMOUNTED;
            status = STATUS_SUCCESS;
        } else {
            status = STATUS_ACCESS_DENIED;
        }
        break;

    case FSCTL_IS_VOLUME_MOUNTED:
        if (FlagOn(vcb->VcbState, VCB_STATE_FLAG_MOUNTED) &&
            !FlagOn(vcb->VcbState, VCB_STATE_FLAG_DISMOUNTED) &&
            !FlagOn(vcb->VcbState, VCB_STATE_FLAG_DELETED)) {
            status = STATUS_SUCCESS;
        } else {
            status = STATUS_VOLUME_DISMOUNTED;
        }
        break;

    default:
        status = STATUS_INVALID_PARAMETER;
        break;
    }

    /* Post-notifications. */
    if (NT_SUCCESS(status)) {
        if (FsControlCode == FSCTL_UNLOCK_VOLUME) {
            vcb->LastNotifyEvent = FSRTL_VOLUME_UNLOCK;
        }
    } else {
        if (FsControlCode == FSCTL_LOCK_VOLUME) {
            vcb->LastNotifyEvent = FSRTL_VOLUME_LOCK_FAILED;
        } else if (FsControlCode == FSCTL_DISMOUNT_VOLUME) {
            vcb->LastNotifyEvent = FSRTL_VOLUME_DISMOUNT_FAILED;
        }
    }

    vcb->LastIoStatus = status;
    return status;
}

/* ---- RawQueryInformation / RawSetInformation (base/ntos/raw/fileinfo.c) ---- */

WASM_EXPORT NTSTATUS RawQueryInformation(
    LONG FileIndex,
    ULONG FileInformationClass,
    ULONG *OutLen,
    ULONGLONG *OutPosition
) {
    RAW_FILE_OBJECT *fo = raw_get_file(FileIndex);
    RAW_VCB *vcb;

    if (!fo) {
        return STATUS_INVALID_HANDLE;
    }
    vcb = raw_get_vcb(fo->VcbIndex);

    if (FileInformationClass == FilePositionInformation) {
        if (!OutLen || *OutLen < sizeof(ULONGLONG)) {
            if (vcb) {
                vcb->LastIoInfo = 0;
                vcb->LastIoStatus = STATUS_BUFFER_OVERFLOW;
            }
            return STATUS_BUFFER_OVERFLOW;
        }
        if (OutPosition) {
            *OutPosition = fo->CurrentByteOffset;
        }
        *OutLen -= (ULONG)sizeof(ULONGLONG);
        if (vcb) {
            vcb->LastIoInfo = sizeof(ULONGLONG);
            vcb->LastIoStatus = STATUS_SUCCESS;
        }
        return STATUS_SUCCESS;
    }

    if (vcb) {
        vcb->LastIoStatus = STATUS_INVALID_DEVICE_REQUEST;
    }
    return STATUS_INVALID_DEVICE_REQUEST;
}

WASM_EXPORT NTSTATUS RawSetInformation(
    LONG FileIndex,
    ULONG FileInformationClass,
    ULONGLONG NewByteOffset
) {
    RAW_FILE_OBJECT *fo = raw_get_file(FileIndex);
    RAW_VCB *vcb;

    if (!fo) {
        return STATUS_INVALID_HANDLE;
    }
    vcb = raw_get_vcb(fo->VcbIndex);
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }

    if (FileInformationClass == FilePositionInformation) {
        ULONG low_part = (ULONG)(NewByteOffset & 0xFFFFFFFFULL);
        if ((low_part & vcb->AlignmentRequirement) != 0) {
            vcb->LastIoStatus = STATUS_INVALID_PARAMETER;
            return STATUS_INVALID_PARAMETER;
        }
        fo->CurrentByteOffset = NewByteOffset;
        vcb->LastIoStatus = STATUS_SUCCESS;
        return STATUS_SUCCESS;
    }

    vcb->LastIoStatus = STATUS_INVALID_DEVICE_REQUEST;
    return STATUS_INVALID_DEVICE_REQUEST;
}

/* ---- RawQueryVolumeInformation (base/ntos/raw/volinfo.c) ---- */

WASM_EXPORT NTSTATUS RawQueryVolumeInformation(
    LONG VcbIndex,
    ULONG FsInformationClass,
    BYTE *Buffer,
    ULONG BufferLength,
    ULONG *OutBytesWritten
) {
    RAW_VCB *vcb = raw_get_vcb(VcbIndex);
    ULONG remaining = BufferLength;
    NTSTATUS status;

    if (OutBytesWritten) {
        *OutBytesWritten = 0;
    }
    if (!vcb) {
        return STATUS_INVALID_HANDLE;
    }
    if (!Buffer) {
        return STATUS_INVALID_PARAMETER;
    }

    switch (FsInformationClass) {
    case FileFsVolumeInformation: {
        RAW_FS_VOLUME_INFORMATION *info = (RAW_FS_VOLUME_INFORMATION *)Buffer;
        ULONG label_offset = (ULONG)offsetof(RAW_FS_VOLUME_INFORMATION, VolumeLabel);
        if (remaining < (ULONG)sizeof(RAW_FS_VOLUME_INFORMATION)) {
            status = STATUS_BUFFER_OVERFLOW;
            break;
        }
        raw_zero_mem(info, sizeof(RAW_FS_VOLUME_INFORMATION));
        info->VolumeSerialNumber = vcb->VpbSerialNumber;
        info->SupportsObjects = FALSE;
        info->VolumeLabelLength = 0;
        remaining -= label_offset;
        status = STATUS_SUCCESS;
        break;
    }

    case FileFsSizeInformation: {
        RAW_FS_SIZE_INFORMATION *info = (RAW_FS_SIZE_INFORMATION *)Buffer;
        ULONGLONG total_sectors;
        if (remaining < (ULONG)sizeof(RAW_FS_SIZE_INFORMATION)) {
            status = STATUS_BUFFER_OVERFLOW;
            break;
        }
        if (vcb->BytesPerSector == 0) {
            status = STATUS_INVALID_PARAMETER;
            break;
        }
        raw_zero_mem(info, sizeof(RAW_FS_SIZE_INFORMATION));
        info->BytesPerSector = vcb->BytesPerSector;
        info->SectorsPerAllocationUnit = 1;

        if (!vcb->IsFloppy && vcb->DriveIsPartitioned && vcb->PartitionLength > 0) {
            total_sectors = vcb->PartitionLength / (ULONGLONG)vcb->BytesPerSector;
        } else {
            total_sectors = vcb->SectorsOnDisk;
        }

        info->TotalAllocationUnits = total_sectors;
        info->AvailableAllocationUnits = total_sectors;
        remaining -= (ULONG)sizeof(RAW_FS_SIZE_INFORMATION);
        status = STATUS_SUCCESS;
        break;
    }

    case FileFsDeviceInformation: {
        RAW_FS_DEVICE_INFORMATION *info = (RAW_FS_DEVICE_INFORMATION *)Buffer;
        if (remaining < (ULONG)sizeof(RAW_FS_DEVICE_INFORMATION)) {
            status = STATUS_BUFFER_OVERFLOW;
            break;
        }
        raw_zero_mem(info, sizeof(RAW_FS_DEVICE_INFORMATION));
        info->DeviceType = FILE_DEVICE_DISK;
        info->Characteristics = vcb->Characteristics;
        remaining -= (ULONG)sizeof(RAW_FS_DEVICE_INFORMATION);
        status = STATUS_SUCCESS;
        break;
    }

    case FileFsAttributeInformation: {
        static const WCHAR raw_name[3] = { (WCHAR)'R', (WCHAR)'A', (WCHAR)'W' };
        RAW_FS_ATTRIBUTE_INFORMATION *info = (RAW_FS_ATTRIBUTE_INFORMATION *)Buffer;
        ULONG name_offset = (ULONG)offsetof(RAW_FS_ATTRIBUTE_INFORMATION, FileSystemName);
        ULONG length_used = name_offset + 6U;
        if (remaining < length_used) {
            status = STATUS_BUFFER_OVERFLOW;
            break;
        }
        raw_zero_mem(info, name_offset);
        info->FileSystemAttributes = 0;
        info->MaximumComponentNameLength = 0;
        info->FileSystemNameLength = 6;
        raw_copy_mem(&info->FileSystemName[0], raw_name, 6);
        remaining -= length_used;
        status = STATUS_SUCCESS;
        break;
    }

    default:
        status = STATUS_INVALID_PARAMETER;
        break;
    }

    if (OutBytesWritten) {
        *OutBytesWritten = BufferLength - remaining;
    }
    vcb->LastIoInfo = (ULONGLONG)(BufferLength - remaining);
    vcb->LastIoStatus = status;
    return status;
}

/* ---- RawDispatch (base/ntos/raw/rawdisp.c) ---- */

WASM_EXPORT NTSTATUS RawDispatch(
    LONG VcbIndex,
    LONG FileIndex,
    BYTE MajorFunction,
    BYTE MinorFunction,
    ULONG Arg0,
    ULONGLONG Arg1
) {
    switch (MajorFunction) {
    case IRP_MJ_CLEANUP:
        return RawCleanup(FileIndex);

    case IRP_MJ_CLOSE:
        return RawClose(FileIndex);

    case IRP_MJ_FILE_SYSTEM_CONTROL:
        if (MinorFunction == IRP_MN_USER_FS_REQUEST) {
            return RawUserFsCtrl(VcbIndex, FileIndex, Arg0);
        }
        if (MinorFunction == IRP_MN_VERIFY_VOLUME) {
            return RawVerifyVolume(VcbIndex);
        }
        return STATUS_INVALID_DEVICE_REQUEST;

    case IRP_MJ_PNP:
        if (MinorFunction == IRP_MN_QUERY_REMOVE_DEVICE) {
            return STATUS_DEVICE_BUSY;
        }
        return RawValidateReadWrite(VcbIndex, FileIndex, 0, Arg1, Arg0);

    case IRP_MJ_READ:
        return RawValidateReadWrite(VcbIndex, FileIndex, 0, Arg1, Arg0);

    case IRP_MJ_WRITE:
        return RawValidateReadWrite(VcbIndex, FileIndex, 1, Arg1, Arg0);

    case IRP_MJ_SET_INFORMATION:
        return RawSetInformation(FileIndex, Arg0, Arg1);

    case IRP_MJ_QUERY_VOLUME_INFORMATION: {
        ULONG written = 0;
        return RawQueryVolumeInformation(VcbIndex, Arg0, g_scratch, SCRATCH_BUFFER_SIZE, &written);
    }

    default:
        return STATUS_INVALID_DEVICE_REQUEST;
    }
}
