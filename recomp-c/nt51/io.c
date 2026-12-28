/*
 * NT 5.1 (Windows XP SP1) I/O Manager (Io) core routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/devioctl.h:
 *       FILE_DEVICE_* constants, CTL_CODE, DEVICE_TYPE_FROM_CTL_CODE,
 *       METHOD_BUFFERED/IN_DIRECT/OUT_DIRECT/NEITHER,
 *       FILE_ANY_ACCESS/FILE_READ_ACCESS/FILE_WRITE_ACCESS
 *   - public/ddk/inc/ntddk.h:
 *       IO_TYPE_DEVICE (0x03), IO_TYPE_DRIVER (0x04), IO_TYPE_IRP (0x06),
 *       IRP_MJ_MAXIMUM_FUNCTION (0x1B), IRP_ASSOCIATED_IRP (0x08),
 *       IRP_QUOTA_CHARGED (0x01), IRP_ALLOCATED_FIXED_SIZE (0x04),
 *       IRP_LOOKASIDE_ALLOCATION (0x08),
 *       SL_PENDING_RETURNED (0x01), SL_INVOKE_ON_CANCEL (0x20),
 *       SL_INVOKE_ON_SUCCESS (0x40), SL_INVOKE_ON_ERROR (0x80),
 *       MDL_MAPPED_TO_SYSTEM_VA (0x01), MDL_PAGES_LOCKED (0x02),
 *       MDL_SOURCE_IS_NONPAGED_POOL (0x04), MDL_ALLOCATED_FIXED_SIZE (0x08),
 *       MDL_PARTIAL (0x10), MDL_PARTIAL_HAS_BEEN_MAPPED (0x20),
 *       DO_BUFFERED_IO (0x04), DO_EXCLUSIVE (0x08), DO_DIRECT_IO (0x10),
 *       DO_DEVICE_INITIALIZING (0x80),
 *       PAGE_SIZE (0x1000), ROUND_TO_PAGES, BYTE_OFFSET,
 *       ADDRESS_AND_SIZE_TO_SPAN_PAGES, MmInitializeMdl, MmGetMdlByteCount,
 *       MmGetMdlByteOffset, IoSizeOfIrp, IoMarkIrpPending,
 *       IoCopyCurrentIrpStackLocationToNext, IoSkipCurrentIrpStackLocation,
 *       IoSetCompletionRoutine
 *   - base/ntos/inc/io.h:
 *       DOE_UNLOAD_PENDING (0x01), DOE_DELETE_PENDING (0x02),
 *       DOE_REMOVE_PENDING (0x04), DOE_REMOVE_PROCESSED (0x08),
 *       DOE_START_PENDING (0x10)
 *   - base/ntos/io/iomgr/iosubs.c:
 *       IoAllocateIrp / IopAllocateIrpPrivate, IoFreeIrp / IopFreeIrp,
 *       IoInitializeIrp, IoReuseIrp,
 *       IofCompleteRequest / IopfCompleteRequest (unwinding, PendingReturned
 *       propagation, STATUS_MORE_PROCESSING_REQUIRED, associated IRP teardown),
 *       IoAllocateMdl, IoFreeMdl,
 *       IoAttachDeviceToDeviceStack / IopAttachDeviceToDeviceStackSafe
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int32_t  NTSTATUS;

/* ---- NTSTATUS constants (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                   ((NTSTATUS)0x00000000)
#define STATUS_PENDING                   ((NTSTATUS)0x00000103)
#define STATUS_INVALID_PARAMETER         ((NTSTATUS)0xC000000D)
#define STATUS_NO_SUCH_DEVICE            ((NTSTATUS)0xC000000E)
#define STATUS_MORE_PROCESSING_REQUIRED  ((NTSTATUS)0xC0000016)
#define STATUS_INSUFFICIENT_RESOURCES    ((NTSTATUS)0xC000009A)

#define NT_SUCCESS(s) ((NTSTATUS)(s) >= 0)

/* Bugcheck code for duplicate/invalid IRP completion */
#define MULTIPLE_IRP_COMPLETE_REQUESTS   0x00000044U

/* ---- Memory constants (public/ddk/inc/ntddk.h) ---- */

#define PAGE_SIZE                        0x1000U
#define PAGE_SHIFT                       12U
#define PAGE_MASK                        (PAGE_SIZE - 1U)

/* ---- I/O object type tags (public/ddk/inc/ntddk.h) ---- */

#define IO_TYPE_DEVICE                   0x0003U
#define IO_TYPE_DRIVER                   0x0004U
#define IO_TYPE_IRP                      0x0006U

/* ---- IOCTL constants (public/sdk/inc/devioctl.h) ---- */

#define METHOD_BUFFERED                  0U
#define METHOD_IN_DIRECT                 1U
#define METHOD_OUT_DIRECT                2U
#define METHOD_NEITHER                   3U

#define FILE_ANY_ACCESS                  0U
#define FILE_READ_ACCESS                 1U
#define FILE_WRITE_ACCESS                2U

/* ---- IRP flags & allocation flags (public/ddk/inc/ntddk.h) ---- */

#define IRP_MJ_MAXIMUM_FUNCTION          0x1BU

#define IRP_ASSOCIATED_IRP               0x00000008U
#define IRP_BUFFERED_IO                  0x00000010U
#define IRP_DEALLOCATE_BUFFER            0x00000020U
#define IRP_INPUT_OPERATION              0x00000040U

#define IRP_QUOTA_CHARGED                0x01U
#define IRP_ALLOCATED_FIXED_SIZE         0x04U
#define IRP_LOOKASIDE_ALLOCATION         0x08U

/* ---- IO_STACK_LOCATION control flags (public/ddk/inc/ntddk.h) ---- */

#define SL_PENDING_RETURNED              0x01U
#define SL_INVOKE_ON_CANCEL              0x20U
#define SL_INVOKE_ON_SUCCESS             0x40U
#define SL_INVOKE_ON_ERROR               0x80U

/* ---- MDL flags (public/ddk/inc/ntddk.h) ---- */

#define MDL_MAPPED_TO_SYSTEM_VA          0x0001U
#define MDL_PAGES_LOCKED                 0x0002U
#define MDL_SOURCE_IS_NONPAGED_POOL      0x0004U
#define MDL_ALLOCATED_FIXED_SIZE         0x0008U
#define MDL_PARTIAL                      0x0010U
#define MDL_PARTIAL_HAS_BEEN_MAPPED      0x0020U

/* Fixed-size MDL PFN threshold matching NT 5.1 lookaside behavior */
#define IOP_FIXED_SIZE_MDL_PFNS          23U

/* ---- DEVICE_OBJECT / DEVOBJ_EXTENSION flags ---- */

#define DO_BUFFERED_IO                   0x00000004U
#define DO_EXCLUSIVE                     0x00000008U
#define DO_DIRECT_IO                     0x00000010U
#define DO_DEVICE_INITIALIZING           0x00000080U

#define DOE_UNLOAD_PENDING               0x00000001U
#define DOE_DELETE_PENDING               0x00000002U
#define DOE_REMOVE_PENDING               0x00000004U
#define DOE_REMOVE_PROCESSED             0x00000008U
#define DOE_START_PENDING                0x00000010U

#define DOE_BLOCK_ATTACH_MASK            \
    (DOE_UNLOAD_PENDING | DOE_DELETE_PENDING | DOE_REMOVE_PENDING | DOE_REMOVE_PROCESSED)

/* ---- Static pool capacities ---- */

#define IO_MAX_IRPS                      64U
#define IO_MAX_STACK_LOCATIONS           16U
#define IO_MAX_MDLS                      64U
#define IO_MAX_DRIVERS                   32U
#define IO_MAX_DEVICES                   64U
#define IO_MAX_COMPLETION_TRACE          64U
#define IO_MAX_COMPLETION_BEHAVIORS      32U

/* ---- Structures (flat handle-indexed for freestanding wasm32) ---- */

typedef struct {
    BYTE     MajorFunction;
    BYTE     MinorFunction;
    BYTE     Flags;
    BYTE     Control;
    ULONG    Arg1;
    ULONG    Arg2;
    ULONG    Arg3;
    ULONG    Arg4;
    ULONG    DeviceObject;
    ULONG    FileObject;
    ULONG    CompletionRoutine;
    ULONG    Context;
} NT_IO_STACK_LOCATION;

typedef struct {
    BYTE                 InUse;
    BYTE                 StackCount;
    BYTE                 CurrentLocation;
    BYTE                 AllocationFlags;
    BYTE                 PendingReturned;
    BYTE                 Cancel;
    USHORT               Type;
    USHORT               Size;
    USHORT               Reserved;
    ULONG                Flags;
    NTSTATUS             IoStatusStatus;
    ULONG                IoStatusInformation;
    ULONG                MdlAddress;
    ULONG                CancelRoutine;
    ULONG                AssociatedIrpMaster;
    LONG                 AssociatedIrpCount;
    NT_IO_STACK_LOCATION Stack[IO_MAX_STACK_LOCATIONS];
} NT_IRP;

typedef struct {
    BYTE     InUse;
    BYTE     Reserved;
    USHORT   Size;
    USHORT   MdlFlags;
    USHORT   Reserved2;
    ULONG    Next;
    ULONG    StartVa;
    ULONG    ByteCount;
    ULONG    ByteOffset;
    ULONG    PageCount;
} NT_MDL;

typedef struct {
    BYTE     InUse;
    BYTE     Reserved;
    USHORT   Type;
    ULONG    DeviceObject;
    ULONG    DriverExtensionTag;
} NT_DRIVER_OBJECT;

typedef struct {
    BYTE     InUse;
    BYTE     StackSize;
    USHORT   Type;
    USHORT   SectorSize;
    USHORT   Reserved;
    ULONG    DriverObject;
    ULONG    NextDevice;
    ULONG    AttachedDevice;
    ULONG    AttachedTo;
    ULONG    DeviceType;
    ULONG    Characteristics;
    ULONG    Flags;
    ULONG    ExtensionFlags;
    ULONG    AlignmentRequirement;
    ULONG    Spare1;
} NT_DEVICE_OBJECT;

typedef struct {
    ULONG    RoutineId;
    ULONG    Context;
    ULONG    DeviceObject;
    ULONG    Irp;
    BYTE     PendingReturned;
    BYTE     Reserved[3];
    NTSTATUS ReturnStatus;
} NT_COMPLETION_TRACE;

typedef struct {
    BYTE     InUse;
    BYTE     Reserved[3];
    ULONG    RoutineId;
    NTSTATUS ReturnStatus;
} NT_COMPLETION_BEHAVIOR;

/* ---- Field IDs for generic IRP & stack inspection ---- */

#define IRP_FIELD_TYPE                   1U
#define IRP_FIELD_SIZE                   2U
#define IRP_FIELD_STACK_COUNT            3U
#define IRP_FIELD_CURRENT_LOCATION       4U
#define IRP_FIELD_FLAGS                  5U
#define IRP_FIELD_ALLOCATION_FLAGS       6U
#define IRP_FIELD_PENDING_RETURNED       7U
#define IRP_FIELD_CANCEL                 8U
#define IRP_FIELD_STATUS                 9U
#define IRP_FIELD_INFORMATION            10U
#define IRP_FIELD_MDL_ADDRESS            11U
#define IRP_FIELD_CANCEL_ROUTINE         12U
#define IRP_FIELD_ASSOCIATED_MASTER      13U
#define IRP_FIELD_ASSOCIATED_COUNT       14U

#define STACK_FIELD_MAJOR                1U
#define STACK_FIELD_MINOR                2U
#define STACK_FIELD_FLAGS                3U
#define STACK_FIELD_CONTROL              4U
#define STACK_FIELD_DEVICE_OBJECT        5U
#define STACK_FIELD_FILE_OBJECT          6U
#define STACK_FIELD_ARG1                 7U
#define STACK_FIELD_ARG2                 8U
#define STACK_FIELD_ARG3                 9U
#define STACK_FIELD_ARG4                 10U
#define STACK_FIELD_COMPLETION_ROUTINE   11U
#define STACK_FIELD_CONTEXT              12U

/* Completion return codes */
#define IO_COMPLETE_OK                   0U
#define IO_COMPLETE_MORE_PROCESSING      1U
#define IO_COMPLETE_INVALID_STATUS       2U
#define IO_COMPLETE_MULTIPLE_BUGCHECK    MULTIPLE_IRP_COMPLETE_REQUESTS

/* ---- Static pools ---- */

static NT_IRP                  g_irps[IO_MAX_IRPS];
static NT_MDL                  g_mdls[IO_MAX_MDLS];
static NT_DRIVER_OBJECT        g_drivers[IO_MAX_DRIVERS];
static NT_DEVICE_OBJECT        g_devices[IO_MAX_DEVICES];
static NT_COMPLETION_TRACE     g_trace[IO_MAX_COMPLETION_TRACE];
static NT_COMPLETION_BEHAVIOR  g_behaviors[IO_MAX_COMPLETION_BEHAVIORS];
static ULONG                   g_trace_count = 0;
static ULONG                   g_irp_alloc_total = 0;
static ULONG                   g_irp_free_total = 0;
static ULONG                   g_mdl_alloc_total = 0;
static ULONG                   g_mdl_free_total = 0;
static ULONG                   g_last_boost = 0;

/* ---- Internal helpers (freestanding, no libc) ---- */

static void zero_bytes(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void zero_stack_location(NT_IO_STACK_LOCATION *sp) {
    /*
     * Matches ZeroIrpStackLocation in base/ntos/io/iomgr/iosubs.c:
     * preserves MajorFunction and DeviceObject while clearing the rest.
     */
    sp->MinorFunction = 0;
    sp->Flags = 0;
    sp->Control = 0;
    sp->Arg1 = 0;
    sp->Arg2 = 0;
    sp->Arg3 = 0;
    sp->Arg4 = 0;
    sp->FileObject = 0;
}

static NT_IRP *get_irp(ULONG handle) {
    if (handle == 0 || handle > IO_MAX_IRPS) {
        return (NT_IRP *)0;
    }
    if (!g_irps[handle - 1U].InUse) {
        return (NT_IRP *)0;
    }
    return &g_irps[handle - 1U];
}

static NT_MDL *get_mdl(ULONG handle) {
    if (handle == 0 || handle > IO_MAX_MDLS) {
        return (NT_MDL *)0;
    }
    if (!g_mdls[handle - 1U].InUse) {
        return (NT_MDL *)0;
    }
    return &g_mdls[handle - 1U];
}

static NT_DRIVER_OBJECT *get_driver(ULONG handle) {
    if (handle == 0 || handle > IO_MAX_DRIVERS) {
        return (NT_DRIVER_OBJECT *)0;
    }
    if (!g_drivers[handle - 1U].InUse) {
        return (NT_DRIVER_OBJECT *)0;
    }
    return &g_drivers[handle - 1U];
}

static NT_DEVICE_OBJECT *get_device(ULONG handle) {
    if (handle == 0 || handle > IO_MAX_DEVICES) {
        return (NT_DEVICE_OBJECT *)0;
    }
    if (!g_devices[handle - 1U].InUse) {
        return (NT_DEVICE_OBJECT *)0;
    }
    return &g_devices[handle - 1U];
}

static NTSTATUS lookup_completion_status(ULONG routineId) {
    uint32_t i;
    for (i = 0; i < IO_MAX_COMPLETION_BEHAVIORS; i++) {
        if (g_behaviors[i].InUse && g_behaviors[i].RoutineId == routineId) {
            return g_behaviors[i].ReturnStatus;
        }
    }
    return STATUS_SUCCESS;
}

static void record_completion_trace(ULONG irpHandle,
                                    ULONG routineId,
                                    ULONG context,
                                    ULONG deviceObject,
                                    BYTE pendingReturned,
                                    NTSTATUS returnStatus) {
    if (g_trace_count < IO_MAX_COMPLETION_TRACE) {
        NT_COMPLETION_TRACE *t = &g_trace[g_trace_count++];
        t->Irp = irpHandle;
        t->RoutineId = routineId;
        t->Context = context;
        t->DeviceObject = deviceObject;
        t->PendingReturned = pendingReturned;
        t->ReturnStatus = returnStatus;
    }
}

static void free_mdl_chain(ULONG mdlHandle) {
    ULONG cur = mdlHandle;
    ULONG guard = 0;
    while (cur != 0 && guard < IO_MAX_MDLS) {
        NT_MDL *m = get_mdl(cur);
        ULONG next;
        if (!m) {
            break;
        }
        next = m->Next;
        zero_bytes(m, (uint32_t)sizeof(*m));
        g_mdl_free_total++;
        cur = next;
        guard++;
    }
}

/* ---- Reset ---- */

WASM_EXPORT void IoReset(void) {
    zero_bytes(g_irps, (uint32_t)sizeof(g_irps));
    zero_bytes(g_mdls, (uint32_t)sizeof(g_mdls));
    zero_bytes(g_drivers, (uint32_t)sizeof(g_drivers));
    zero_bytes(g_devices, (uint32_t)sizeof(g_devices));
    zero_bytes(g_trace, (uint32_t)sizeof(g_trace));
    zero_bytes(g_behaviors, (uint32_t)sizeof(g_behaviors));
    g_trace_count = 0;
    g_irp_alloc_total = 0;
    g_irp_free_total = 0;
    g_mdl_alloc_total = 0;
    g_mdl_free_total = 0;
    g_last_boost = 0;
}

/* ---- CTL_CODE / IOCTL encode and decode (public/sdk/inc/devioctl.h) ---- */

WASM_EXPORT ULONG IoCtlCode(ULONG deviceType, ULONG function, ULONG method, ULONG access) {
    return ((deviceType & 0xFFFFU) << 16) |
           ((access & 0x3U) << 14) |
           ((function & 0xFFFU) << 2) |
           (method & 0x3U);
}

WASM_EXPORT ULONG IoCtlDeviceType(ULONG ctrlCode) {
    return (ctrlCode >> 16) & 0xFFFFU;
}

WASM_EXPORT ULONG IoCtlAccess(ULONG ctrlCode) {
    return (ctrlCode >> 14) & 0x3U;
}

WASM_EXPORT ULONG IoCtlFunction(ULONG ctrlCode) {
    return (ctrlCode >> 2) & 0xFFFU;
}

WASM_EXPORT ULONG IoCtlMethod(ULONG ctrlCode) {
    return ctrlCode & 0x3U;
}

WASM_EXPORT ULONG IoCtlIsCustomDevice(ULONG ctrlCode) {
    return ((ctrlCode >> 16) & 0xFFFFU) >= 0x8000U ? 1U : 0U;
}

WASM_EXPORT ULONG IoCtlIsCustomFunction(ULONG ctrlCode) {
    return ((ctrlCode >> 2) & 0xFFFU) >= 0x800U ? 1U : 0U;
}

WASM_EXPORT ULONG IoCtlUsesBufferedIo(ULONG ctrlCode) {
    return (ctrlCode & 0x3U) == METHOD_BUFFERED ? 1U : 0U;
}

WASM_EXPORT ULONG IoCtlUsesDirectIo(ULONG ctrlCode) {
    ULONG m = ctrlCode & 0x3U;
    return (m == METHOD_IN_DIRECT || m == METHOD_OUT_DIRECT) ? 1U : 0U;
}

WASM_EXPORT ULONG IoCtlValidateAccess(ULONG ctrlCode, ULONG desiredAccess) {
    ULONG req = (ctrlCode >> 14) & 0x3U;
    if (req == FILE_ANY_ACCESS) {
        return 1U;
    }
    return ((desiredAccess & req) == req) ? 1U : 0U;
}

/* ---- MDL math and pool (public/ddk/inc/ntddk.h, iosubs.c) ---- */

WASM_EXPORT ULONG IoRoundToPages(ULONG size) {
    return (size + PAGE_MASK) & ~PAGE_MASK;
}

WASM_EXPORT ULONG IoByteOffset(ULONG va) {
    return va & PAGE_MASK;
}

WASM_EXPORT ULONG IoAddressAndSizeToSpanPages(ULONG va, ULONG size) {
    return ((va & PAGE_MASK) + size + PAGE_MASK) >> PAGE_SHIFT;
}

WASM_EXPORT ULONG MmSizeOfMdl(ULONG baseVa, ULONG length) {
    ULONG pages = IoAddressAndSizeToSpanPages(baseVa, length);
    /*
     * Matches NT 5.1 MmSizeOfMdl: fixed header + 1 PFN_NUMBER (4 bytes on
     * 32-bit x86/wasm32) per spanned page.
     */
    return (ULONG)(sizeof(NT_MDL) + (pages * 4U));
}

WASM_EXPORT ULONG IoAllocateMdl(ULONG virtualAddress,
                                ULONG length,
                                BYTE secondaryBuffer,
                                BYTE chargeQuota,
                                ULONG irpHandle) {
    ULONG i;
    ULONG pages;
    ULONG allocSize;
    NT_MDL *mdl;
    (void)chargeQuota; /* NT 5.1 IoAllocateMdl ignores ChargeQuota */

    if (length == 0 || (length & 0x80000000U) != 0) {
        return 0;
    }

    pages = IoAddressAndSizeToSpanPages(virtualAddress, length);
    if (pages > IOP_FIXED_SIZE_MDL_PFNS) {
        allocSize = (ULONG)(sizeof(NT_MDL) + (pages * 4U));
        if (allocSize > 0xFFFFU) {
            return 0;
        }
    } else {
        allocSize = (ULONG)(sizeof(NT_MDL) + (IOP_FIXED_SIZE_MDL_PFNS * 4U));
    }

    for (i = 0; i < IO_MAX_MDLS; i++) {
        if (!g_mdls[i].InUse) {
            break;
        }
    }
    if (i == IO_MAX_MDLS) {
        return 0;
    }

    mdl = &g_mdls[i];
    zero_bytes(mdl, (uint32_t)sizeof(*mdl));
    mdl->InUse = 1;
    mdl->Next = 0;
    mdl->Size = (USHORT)(sizeof(NT_MDL) + (pages * 4U));
    mdl->MdlFlags = (pages <= IOP_FIXED_SIZE_MDL_PFNS) ? (USHORT)MDL_ALLOCATED_FIXED_SIZE : 0;
    mdl->StartVa = virtualAddress & ~PAGE_MASK;
    mdl->ByteOffset = virtualAddress & PAGE_MASK;
    mdl->ByteCount = length;
    mdl->PageCount = pages;
    (void)allocSize;
    g_mdl_alloc_total++;

    if (irpHandle != 0) {
        NT_IRP *irp = get_irp(irpHandle);
        if (irp) {
            if (!secondaryBuffer) {
                irp->MdlAddress = i + 1U;
            } else {
                ULONG cur = irp->MdlAddress;
                if (cur == 0) {
                    irp->MdlAddress = i + 1U;
                } else {
                    ULONG guard = 0;
                    while (guard < IO_MAX_MDLS) {
                        NT_MDL *tmp = get_mdl(cur);
                        if (!tmp || tmp->Next == 0) {
                            if (tmp) {
                                tmp->Next = i + 1U;
                            }
                            break;
                        }
                        cur = tmp->Next;
                        guard++;
                    }
                }
            }
        }
    }

    return i + 1U;
}

WASM_EXPORT void IoFreeMdl(ULONG mdlHandle) {
    /*
     * Matches NT 5.1 IoFreeMdl: frees only the specified MDL; chained MDLs
     * must be freed explicitly by the caller.
     */
    NT_MDL *mdl = get_mdl(mdlHandle);
    if (!mdl) {
        return;
    }
    zero_bytes(mdl, (uint32_t)sizeof(*mdl));
    g_mdl_free_total++;
}

WASM_EXPORT ULONG MmGetMdlByteCount(ULONG mdlHandle) {
    NT_MDL *mdl = get_mdl(mdlHandle);
    return mdl ? mdl->ByteCount : 0;
}

WASM_EXPORT ULONG MmGetMdlByteOffset(ULONG mdlHandle) {
    NT_MDL *mdl = get_mdl(mdlHandle);
    return mdl ? mdl->ByteOffset : 0;
}

WASM_EXPORT ULONG MmGetMdlStartVa(ULONG mdlHandle) {
    NT_MDL *mdl = get_mdl(mdlHandle);
    return mdl ? mdl->StartVa : 0;
}

WASM_EXPORT ULONG MmGetMdlVirtualAddress(ULONG mdlHandle) {
    NT_MDL *mdl = get_mdl(mdlHandle);
    return mdl ? (mdl->StartVa + mdl->ByteOffset) : 0;
}

WASM_EXPORT ULONG MmGetMdlNext(ULONG mdlHandle) {
    NT_MDL *mdl = get_mdl(mdlHandle);
    return mdl ? mdl->Next : 0;
}

WASM_EXPORT ULONG MmGetMdlSize(ULONG mdlHandle) {
    NT_MDL *mdl = get_mdl(mdlHandle);
    return mdl ? (ULONG)mdl->Size : 0;
}

WASM_EXPORT ULONG MmGetMdlFlags(ULONG mdlHandle) {
    NT_MDL *mdl = get_mdl(mdlHandle);
    return mdl ? (ULONG)mdl->MdlFlags : 0;
}

WASM_EXPORT ULONG MmGetMdlPageCount(ULONG mdlHandle) {
    NT_MDL *mdl = get_mdl(mdlHandle);
    return mdl ? mdl->PageCount : 0;
}

/* ---- IRP size, allocation, reuse, and stack helpers (iosubs.c) ---- */

WASM_EXPORT USHORT IoSizeOfIrp(BYTE stackSize) {
    return (USHORT)(sizeof(NT_IRP) + ((ULONG)stackSize * sizeof(NT_IO_STACK_LOCATION)));
}

static void init_irp_fields(NT_IRP *irp, USHORT packetSize, BYTE stackSize) {
    zero_bytes(irp, (uint32_t)sizeof(*irp));
    irp->InUse = 1;
    irp->Type = (USHORT)IO_TYPE_IRP;
    irp->Size = packetSize;
    irp->StackCount = stackSize;
    /*
     * Matches NT 5.1 IoInitializeIrp: CurrentLocation starts at
     * StackSize + 1 (one past the top stack location). The first caller
     * uses IoGetNextIrpStackLocation (index StackSize) and IoSetNextIrpStackLocation.
     */
    irp->CurrentLocation = (BYTE)(stackSize + 1U);
}

WASM_EXPORT ULONG IoAllocateIrp(BYTE stackSize, BYTE chargeQuota) {
    ULONG i;
    USHORT packetSize;
    BYTE allocFlags = 0;
    NT_IRP *irp;

    if (stackSize == 0 || stackSize > IO_MAX_STACK_LOCATIONS) {
        return 0;
    }

    for (i = 0; i < IO_MAX_IRPS; i++) {
        if (!g_irps[i].InUse) {
            break;
        }
    }
    if (i == IO_MAX_IRPS) {
        return 0;
    }

    packetSize = IoSizeOfIrp(stackSize);
    allocFlags = IRP_ALLOCATED_FIXED_SIZE;
    if (chargeQuota) {
        allocFlags |= IRP_QUOTA_CHARGED;
    }

    irp = &g_irps[i];
    init_irp_fields(irp, packetSize, stackSize);
    irp->AllocationFlags = allocFlags;
    g_irp_alloc_total++;
    return i + 1U;
}

WASM_EXPORT void IoInitializeIrp(ULONG irpHandle, USHORT packetSize, BYTE stackSize) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp || stackSize == 0 || stackSize > IO_MAX_STACK_LOCATIONS) {
        return;
    }
    init_irp_fields(irp, packetSize, stackSize);
}

WASM_EXPORT void IoReuseIrp(ULONG irpHandle, NTSTATUS status) {
    NT_IRP *irp = get_irp(irpHandle);
    BYTE allocFlags;
    BYTE stackSize;
    USHORT packetSize;

    if (!irp || irp->CancelRoutine != 0) {
        return;
    }

    /* Matches NT 5.1 IoReuseIrp: preserve AllocationFlags and StackCount. */
    allocFlags = irp->AllocationFlags;
    stackSize = irp->StackCount;
    packetSize = IoSizeOfIrp(stackSize);
    init_irp_fields(irp, packetSize, stackSize);
    irp->AllocationFlags = allocFlags;
    irp->IoStatusStatus = status;
}

WASM_EXPORT ULONG IoFreeIrp(ULONG irpHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp) {
        return 0;
    }
    if (irp->Type != IO_TYPE_IRP) {
        return MULTIPLE_IRP_COMPLETE_REQUESTS;
    }
    irp->Type = 0;
    zero_bytes(irp, (uint32_t)sizeof(*irp));
    g_irp_free_total++;
    return IO_COMPLETE_OK;
}

WASM_EXPORT ULONG IoGetCurrentIrpStackLocation(ULONG irpHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp || irp->CurrentLocation == 0 || irp->CurrentLocation > irp->StackCount) {
        return 0;
    }
    return (ULONG)irp->CurrentLocation;
}

WASM_EXPORT ULONG IoGetNextIrpStackLocation(ULONG irpHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp || irp->CurrentLocation <= 1U) {
        return 0;
    }
    return (ULONG)(irp->CurrentLocation - 1U);
}

WASM_EXPORT ULONG IoSetNextIrpStackLocation(ULONG irpHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp || irp->CurrentLocation <= 1U) {
        return 0;
    }
    irp->CurrentLocation = (BYTE)(irp->CurrentLocation - 1U);
    return (ULONG)irp->CurrentLocation;
}

WASM_EXPORT void IoSkipCurrentIrpStackLocation(ULONG irpHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp) {
        return;
    }
    if (irp->CurrentLocation <= irp->StackCount) {
        irp->CurrentLocation = (BYTE)(irp->CurrentLocation + 1U);
    }
}

WASM_EXPORT void IoCopyCurrentIrpStackLocationToNext(ULONG irpHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    NT_IO_STACK_LOCATION *cur;
    NT_IO_STACK_LOCATION *next;

    if (!irp || irp->CurrentLocation <= 1U || irp->CurrentLocation > irp->StackCount) {
        return;
    }

    cur = &irp->Stack[irp->CurrentLocation - 1U];
    next = &irp->Stack[irp->CurrentLocation - 2U];

    next->MajorFunction = cur->MajorFunction;
    next->MinorFunction = cur->MinorFunction;
    next->Flags = cur->Flags;
    next->Arg1 = cur->Arg1;
    next->Arg2 = cur->Arg2;
    next->Arg3 = cur->Arg3;
    next->Arg4 = cur->Arg4;
    next->FileObject = cur->FileObject;
    next->Control = 0;
    next->CompletionRoutine = 0;
    next->Context = 0;
}

WASM_EXPORT void IoMarkIrpPending(ULONG irpHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp || irp->CurrentLocation == 0 || irp->CurrentLocation > irp->StackCount) {
        return;
    }
    irp->Stack[irp->CurrentLocation - 1U].Control |= SL_PENDING_RETURNED;
}

WASM_EXPORT void IoSetCompletionRoutine(ULONG irpHandle,
                                        ULONG routineId,
                                        ULONG context,
                                        BYTE invokeOnSuccess,
                                        BYTE invokeOnError,
                                        BYTE invokeOnCancel) {
    NT_IRP *irp = get_irp(irpHandle);
    NT_IO_STACK_LOCATION *next;
    BYTE control = 0;

    if (!irp || irp->CurrentLocation <= 1U || irp->CurrentLocation > (BYTE)(irp->StackCount + 1U)) {
        return;
    }

    next = &irp->Stack[irp->CurrentLocation - 2U];
    next->CompletionRoutine = routineId;
    next->Context = context;
    if (invokeOnSuccess) {
        control |= SL_INVOKE_ON_SUCCESS;
    }
    if (invokeOnError) {
        control |= SL_INVOKE_ON_ERROR;
    }
    if (invokeOnCancel) {
        control |= SL_INVOKE_ON_CANCEL;
    }
    next->Control = control;
}

WASM_EXPORT void IoSetIrpStackDeviceObject(ULONG irpHandle, BYTE useNext, ULONG deviceHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    ULONG idx;
    if (!irp) {
        return;
    }
    idx = useNext ? IoGetNextIrpStackLocation(irpHandle) : IoGetCurrentIrpStackLocation(irpHandle);
    if (idx == 0) {
        return;
    }
    irp->Stack[idx - 1U].DeviceObject = deviceHandle;
}

WASM_EXPORT void IoSetIrpStackParameters(ULONG irpHandle,
                                         BYTE useNext,
                                         BYTE majorFunction,
                                         BYTE minorFunction,
                                         BYTE flags,
                                         ULONG arg1,
                                         ULONG arg2,
                                         ULONG arg3,
                                         ULONG arg4,
                                         ULONG fileObject) {
    NT_IRP *irp = get_irp(irpHandle);
    ULONG idx;
    NT_IO_STACK_LOCATION *sp;

    if (!irp || majorFunction > IRP_MJ_MAXIMUM_FUNCTION) {
        return;
    }
    idx = useNext ? IoGetNextIrpStackLocation(irpHandle) : IoGetCurrentIrpStackLocation(irpHandle);
    if (idx == 0) {
        return;
    }
    sp = &irp->Stack[idx - 1U];
    sp->MajorFunction = majorFunction;
    sp->MinorFunction = minorFunction;
    sp->Flags = flags;
    sp->Arg1 = arg1;
    sp->Arg2 = arg2;
    sp->Arg3 = arg3;
    sp->Arg4 = arg4;
    sp->FileObject = fileObject;
}

WASM_EXPORT ULONG IoGetIrpStackField(ULONG irpHandle, BYTE stackIndex, ULONG fieldId) {
    NT_IRP *irp = get_irp(irpHandle);
    NT_IO_STACK_LOCATION *sp;
    if (!irp || stackIndex == 0 || stackIndex > irp->StackCount) {
        return 0;
    }
    sp = &irp->Stack[stackIndex - 1U];
    switch (fieldId) {
        case STACK_FIELD_MAJOR:              return (ULONG)sp->MajorFunction;
        case STACK_FIELD_MINOR:              return (ULONG)sp->MinorFunction;
        case STACK_FIELD_FLAGS:              return (ULONG)sp->Flags;
        case STACK_FIELD_CONTROL:            return (ULONG)sp->Control;
        case STACK_FIELD_DEVICE_OBJECT:      return sp->DeviceObject;
        case STACK_FIELD_FILE_OBJECT:        return sp->FileObject;
        case STACK_FIELD_ARG1:               return sp->Arg1;
        case STACK_FIELD_ARG2:               return sp->Arg2;
        case STACK_FIELD_ARG3:               return sp->Arg3;
        case STACK_FIELD_ARG4:               return sp->Arg4;
        case STACK_FIELD_COMPLETION_ROUTINE: return sp->CompletionRoutine;
        case STACK_FIELD_CONTEXT:            return sp->Context;
        default:                             return 0;
    }
}

WASM_EXPORT void IoSetIrpField(ULONG irpHandle, ULONG fieldId, ULONG value) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp) {
        return;
    }
    switch (fieldId) {
        case IRP_FIELD_FLAGS:             irp->Flags = value; break;
        case IRP_FIELD_PENDING_RETURNED:  irp->PendingReturned = (BYTE)(value ? 1U : 0U); break;
        case IRP_FIELD_CANCEL:            irp->Cancel = (BYTE)(value ? 1U : 0U); break;
        case IRP_FIELD_STATUS:            irp->IoStatusStatus = (NTSTATUS)value; break;
        case IRP_FIELD_INFORMATION:       irp->IoStatusInformation = value; break;
        case IRP_FIELD_MDL_ADDRESS:       irp->MdlAddress = value; break;
        case IRP_FIELD_CANCEL_ROUTINE:    irp->CancelRoutine = value; break;
        case IRP_FIELD_ASSOCIATED_MASTER: irp->AssociatedIrpMaster = value; break;
        case IRP_FIELD_ASSOCIATED_COUNT:  irp->AssociatedIrpCount = (LONG)value; break;
        default: break;
    }
}

WASM_EXPORT ULONG IoGetIrpField(ULONG irpHandle, ULONG fieldId) {
    NT_IRP *irp = get_irp(irpHandle);
    if (!irp) {
        return 0;
    }
    switch (fieldId) {
        case IRP_FIELD_TYPE:              return (ULONG)irp->Type;
        case IRP_FIELD_SIZE:              return (ULONG)irp->Size;
        case IRP_FIELD_STACK_COUNT:       return (ULONG)irp->StackCount;
        case IRP_FIELD_CURRENT_LOCATION:  return (ULONG)irp->CurrentLocation;
        case IRP_FIELD_FLAGS:             return irp->Flags;
        case IRP_FIELD_ALLOCATION_FLAGS:  return (ULONG)irp->AllocationFlags;
        case IRP_FIELD_PENDING_RETURNED:  return (ULONG)irp->PendingReturned;
        case IRP_FIELD_CANCEL:            return (ULONG)irp->Cancel;
        case IRP_FIELD_STATUS:            return (ULONG)irp->IoStatusStatus;
        case IRP_FIELD_INFORMATION:       return irp->IoStatusInformation;
        case IRP_FIELD_MDL_ADDRESS:       return irp->MdlAddress;
        case IRP_FIELD_CANCEL_ROUTINE:    return irp->CancelRoutine;
        case IRP_FIELD_ASSOCIATED_MASTER: return irp->AssociatedIrpMaster;
        case IRP_FIELD_ASSOCIATED_COUNT:  return (ULONG)irp->AssociatedIrpCount;
        default:                          return 0;
    }
}

WASM_EXPORT ULONG IoSetCancelRoutine(ULONG irpHandle, ULONG routineId) {
    NT_IRP *irp = get_irp(irpHandle);
    ULONG prev;
    if (!irp) {
        return 0;
    }
    prev = irp->CancelRoutine;
    irp->CancelRoutine = routineId;
    return prev;
}

WASM_EXPORT ULONG IoCancelIrp(ULONG irpHandle) {
    NT_IRP *irp = get_irp(irpHandle);
    ULONG cancelRoutine;
    if (!irp) {
        return 0;
    }
    irp->Cancel = 1;
    cancelRoutine = irp->CancelRoutine;
    if (cancelRoutine != 0) {
        irp->CancelRoutine = 0;
        return 1U;
    }
    return 0;
}

/* ---- Completion behavior table and trace inspection ---- */

WASM_EXPORT void IoSetCompletionBehavior(ULONG routineId, NTSTATUS returnStatus) {
    uint32_t i;
    for (i = 0; i < IO_MAX_COMPLETION_BEHAVIORS; i++) {
        if (g_behaviors[i].InUse && g_behaviors[i].RoutineId == routineId) {
            g_behaviors[i].ReturnStatus = returnStatus;
            return;
        }
    }
    for (i = 0; i < IO_MAX_COMPLETION_BEHAVIORS; i++) {
        if (!g_behaviors[i].InUse) {
            g_behaviors[i].InUse = 1;
            g_behaviors[i].RoutineId = routineId;
            g_behaviors[i].ReturnStatus = returnStatus;
            return;
        }
    }
}

WASM_EXPORT void IoClearCompletionTrace(void) {
    zero_bytes(g_trace, (uint32_t)sizeof(g_trace));
    g_trace_count = 0;
}

WASM_EXPORT ULONG IoGetCompletionTraceCount(void) {
    return g_trace_count;
}

WASM_EXPORT ULONG IoGetCompletionTraceRoutine(ULONG index) {
    return (index < g_trace_count) ? g_trace[index].RoutineId : 0;
}

WASM_EXPORT ULONG IoGetCompletionTraceContext(ULONG index) {
    return (index < g_trace_count) ? g_trace[index].Context : 0;
}

WASM_EXPORT ULONG IoGetCompletionTraceDevice(ULONG index) {
    return (index < g_trace_count) ? g_trace[index].DeviceObject : 0;
}

WASM_EXPORT ULONG IoGetCompletionTracePending(ULONG index) {
    return (index < g_trace_count) ? (ULONG)g_trace[index].PendingReturned : 0;
}

WASM_EXPORT ULONG IoGetCompletionTraceIrp(ULONG index) {
    return (index < g_trace_count) ? g_trace[index].Irp : 0;
}

WASM_EXPORT NTSTATUS IoGetCompletionTraceStatus(ULONG index) {
    return (index < g_trace_count) ? g_trace[index].ReturnStatus : 0;
}

WASM_EXPORT ULONG IoGetLastPriorityBoost(void) {
    return g_last_boost;
}

/* ---- IofCompleteRequest / IoCompleteRequest (iosubs.c) ---- */

static ULONG complete_request_impl(ULONG irpHandle, BYTE priorityBoost, ULONG depth) {
    NT_IRP *irp;
    BYTE idx;

    if (depth > IO_MAX_IRPS) {
        return IO_COMPLETE_MULTIPLE_BUGCHECK;
    }

    irp = get_irp(irpHandle);
    if (!irp) {
        return IO_COMPLETE_MULTIPLE_BUGCHECK;
    }

    /*
     * Matches NT 5.1 IopfCompleteRequest checks:
     * reject already-completed packets or non-IRP type tags.
     */
    if (irp->CurrentLocation > (BYTE)(irp->StackCount + 1U) ||
        irp->Type != IO_TYPE_IRP) {
        return IO_COMPLETE_MULTIPLE_BUGCHECK;
    }

    /* Reject STATUS_PENDING or 0xFFFFFFFF completion status. */
    if (irp->IoStatusStatus == STATUS_PENDING ||
        (ULONG)irp->IoStatusStatus == 0xFFFFFFFFU) {
        return IO_COMPLETE_INVALID_STATUS;
    }

    g_last_boost = (ULONG)priorityBoost;

    /*
     * Unwind from CurrentLocation upward to StackCount + 1.
     * In NT 5.1:
     *   stackPointer = CurrentStackLocation
     *   CurrentLocation++
     *   CurrentStackLocation++
     *   loop while CurrentLocation <= StackCount + 1
     */
    idx = irp->CurrentLocation;
    irp->CurrentLocation = (BYTE)(irp->CurrentLocation + 1U);

    while (irp->CurrentLocation <= (BYTE)(irp->StackCount + 1U)) {
        NT_IO_STACK_LOCATION *sp;
        BYTE control;
        ULONG routineId;
        ULONG context;
        ULONG devObj;

        if (idx == 0 || idx > irp->StackCount) {
            break;
        }
        sp = &irp->Stack[idx - 1U];
        control = sp->Control;

        /* Save pending returned flag from this stack location into IRP header. */
        irp->PendingReturned = (BYTE)(control & SL_PENDING_RETURNED);

        routineId = sp->CompletionRoutine;
        context = sp->Context;

        if (routineId != 0 &&
            ((NT_SUCCESS(irp->IoStatusStatus) && (control & SL_INVOKE_ON_SUCCESS)) ||
             (!NT_SUCCESS(irp->IoStatusStatus) && (control & SL_INVOKE_ON_ERROR)) ||
             (irp->Cancel && (control & SL_INVOKE_ON_CANCEL)))) {
            NTSTATUS cbStatus;

            /*
             * DeviceObject passed to completion routine is NULL if
             * CurrentLocation == StackCount + 1 (top of stack exhausted),
             * otherwise the new current stack location's DeviceObject.
             */
            devObj = (irp->CurrentLocation == (BYTE)(irp->StackCount + 1U))
                         ? 0U
                         : irp->Stack[irp->CurrentLocation - 1U].DeviceObject;

            zero_stack_location(sp);
            cbStatus = lookup_completion_status(routineId);
            record_completion_trace(irpHandle, routineId, context, devObj,
                                    irp->PendingReturned, cbStatus);

            if (cbStatus == STATUS_MORE_PROCESSING_REQUIRED) {
                /*
                 * Driver may have already freed or re-used the IRP;
                 * return immediately without touching it again.
                 */
                return IO_COMPLETE_MORE_PROCESSING;
            }
        } else {
            /*
             * Propagate PendingReturned to caller's stack location when
             * no completion routine ran and a higher location exists.
             */
            if (irp->PendingReturned && irp->CurrentLocation <= irp->StackCount) {
                irp->Stack[irp->CurrentLocation - 1U].Control |= SL_PENDING_RETURNED;
            }
            zero_stack_location(sp);
        }

        idx = irp->CurrentLocation;
        irp->CurrentLocation = (BYTE)(irp->CurrentLocation + 1U);
    }

    /*
     * Associated IRP teardown: decrement master count, free child IRP and
     * its MDL chain, and complete master when count transitions 1 -> 0.
     */
    if ((irp->Flags & IRP_ASSOCIATED_IRP) && irp->AssociatedIrpMaster != 0) {
        ULONG masterHandle = irp->AssociatedIrpMaster;
        NT_IRP *master = get_irp(masterHandle);
        LONG prevCount = 0;

        if (master) {
            prevCount = master->AssociatedIrpCount;
            master->AssociatedIrpCount = prevCount - 1;
        }

        if (irp->MdlAddress != 0) {
            free_mdl_chain(irp->MdlAddress);
            irp->MdlAddress = 0;
        }
        IoFreeIrp(irpHandle);

        if (master && prevCount == 1) {
            return complete_request_impl(masterHandle, priorityBoost, depth + 1U);
        }
    }

    return IO_COMPLETE_OK;
}

WASM_EXPORT ULONG IoCompleteRequest(ULONG irpHandle, BYTE priorityBoost) {
    return complete_request_impl(irpHandle, priorityBoost, 0U);
}

/* ---- Pool stats ---- */

WASM_EXPORT ULONG IoGetIrpAllocTotal(void) { return g_irp_alloc_total; }
WASM_EXPORT ULONG IoGetIrpFreeTotal(void)  { return g_irp_free_total; }
WASM_EXPORT ULONG IoGetMdlAllocTotal(void) { return g_mdl_alloc_total; }
WASM_EXPORT ULONG IoGetMdlFreeTotal(void)  { return g_mdl_free_total; }

WASM_EXPORT ULONG IoGetActiveIrpCount(void) {
    ULONG i, n = 0;
    for (i = 0; i < IO_MAX_IRPS; i++) {
        if (g_irps[i].InUse) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT ULONG IoGetActiveMdlCount(void) {
    ULONG i, n = 0;
    for (i = 0; i < IO_MAX_MDLS; i++) {
        if (g_mdls[i].InUse) {
            n++;
        }
    }
    return n;
}

/* ---- DRIVER_OBJECT / DEVICE_OBJECT stack pool (iosubs.c) ---- */

WASM_EXPORT ULONG IoCreateDriverObject(ULONG driverExtensionTag) {
    ULONG i;
    NT_DRIVER_OBJECT *drv;

    for (i = 0; i < IO_MAX_DRIVERS; i++) {
        if (!g_drivers[i].InUse) {
            break;
        }
    }
    if (i == IO_MAX_DRIVERS) {
        return 0;
    }

    drv = &g_drivers[i];
    zero_bytes(drv, (uint32_t)sizeof(*drv));
    drv->InUse = 1;
    drv->Type = (USHORT)IO_TYPE_DRIVER;
    drv->DeviceObject = 0;
    drv->DriverExtensionTag = driverExtensionTag;
    return i + 1U;
}

WASM_EXPORT void IoDeleteDriverObject(ULONG driverHandle) {
    NT_DRIVER_OBJECT *drv = get_driver(driverHandle);
    if (!drv) {
        return;
    }
    zero_bytes(drv, (uint32_t)sizeof(*drv));
}

WASM_EXPORT ULONG IoCreateDevice(ULONG driverHandle,
                                 ULONG deviceType,
                                 ULONG characteristics,
                                 ULONG flags,
                                 BYTE exclusive) {
    NT_DRIVER_OBJECT *drv = get_driver(driverHandle);
    NT_DEVICE_OBJECT *dev;
    ULONG i;

    if (!drv) {
        return 0;
    }

    for (i = 0; i < IO_MAX_DEVICES; i++) {
        if (!g_devices[i].InUse) {
            break;
        }
    }
    if (i == IO_MAX_DEVICES) {
        return 0;
    }

    dev = &g_devices[i];
    zero_bytes(dev, (uint32_t)sizeof(*dev));
    dev->InUse = 1;
    dev->Type = (USHORT)IO_TYPE_DEVICE;
    dev->DriverObject = driverHandle;
    dev->DeviceType = deviceType;
    dev->Characteristics = characteristics;
    dev->Flags = flags | (exclusive ? DO_EXCLUSIVE : 0U);
    dev->StackSize = 1;
    dev->AttachedDevice = 0;
    dev->AttachedTo = 0;

    /* Prepend to driver's DeviceObject list. */
    dev->NextDevice = drv->DeviceObject;
    drv->DeviceObject = i + 1U;

    return i + 1U;
}

WASM_EXPORT void IoClearDeviceInitializing(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    if (dev) {
        dev->Flags &= ~DO_DEVICE_INITIALIZING;
    }
}

WASM_EXPORT void IoSetDeviceExtensionFlags(ULONG deviceHandle, ULONG extFlags) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    if (dev) {
        dev->ExtensionFlags = extFlags;
    }
}

WASM_EXPORT ULONG IoGetDeviceExtensionFlags(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? dev->ExtensionFlags : 0;
}

WASM_EXPORT void IoSetDeviceAlignment(ULONG deviceHandle, ULONG alignment) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    if (dev) {
        dev->AlignmentRequirement = alignment;
    }
}

WASM_EXPORT ULONG IoGetDeviceAlignment(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? dev->AlignmentRequirement : 0;
}

WASM_EXPORT void IoSetDeviceSectorSize(ULONG deviceHandle, USHORT sectorSize) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    if (dev) {
        dev->SectorSize = sectorSize;
    }
}

WASM_EXPORT ULONG IoGetDeviceSectorSize(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? (ULONG)dev->SectorSize : 0;
}

WASM_EXPORT ULONG IoGetAttachedDevice(ULONG deviceHandle) {
    ULONG cur = deviceHandle;
    ULONG guard = 0;
    NT_DEVICE_OBJECT *dev = get_device(cur);
    if (!dev) {
        return 0;
    }
    while (dev->AttachedDevice != 0 && guard < IO_MAX_DEVICES) {
        NT_DEVICE_OBJECT *next = get_device(dev->AttachedDevice);
        if (!next) {
            break;
        }
        cur = dev->AttachedDevice;
        dev = next;
        guard++;
    }
    return cur;
}

WASM_EXPORT ULONG IoGetLowerDeviceObject(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? dev->AttachedTo : 0;
}

WASM_EXPORT ULONG IoAttachDeviceToDeviceStack(ULONG sourceDevice, ULONG targetDevice) {
    /*
     * Matches NT 5.1 IopAttachDeviceToDeviceStackSafe:
     * walk to top of TargetDevice chain, reject if SourceDevice is already
     * attached or if the top device is initializing / unloading / deleting /
     * being removed. Otherwise link doubly, increment StackSize, copy
     * AlignmentRequirement and SectorSize, and propagate DOE_START_PENDING.
     */
    NT_DEVICE_OBJECT *src = get_device(sourceDevice);
    ULONG topHandle;
    NT_DEVICE_OBJECT *top;

    if (!src || !get_device(targetDevice)) {
        return 0;
    }
    if (src->AttachedTo != 0) {
        return 0;
    }

    topHandle = IoGetAttachedDevice(targetDevice);
    top = get_device(topHandle);
    if (!top) {
        return 0;
    }

    if ((top->Flags & DO_DEVICE_INITIALIZING) != 0 ||
        (top->ExtensionFlags & DOE_BLOCK_ATTACH_MASK) != 0) {
        return 0;
    }

    top->AttachedDevice = sourceDevice;
    top->Spare1++;

    src->StackSize = (BYTE)(top->StackSize + 1U);
    src->AlignmentRequirement = top->AlignmentRequirement;
    src->SectorSize = top->SectorSize;
    if (top->ExtensionFlags & DOE_START_PENDING) {
        src->ExtensionFlags |= DOE_START_PENDING;
    }
    src->AttachedTo = topHandle;

    return topHandle;
}

WASM_EXPORT void IoDetachDevice(ULONG targetDevice) {
    NT_DEVICE_OBJECT *target = get_device(targetDevice);
    NT_DEVICE_OBJECT *attached;
    if (!target || target->AttachedDevice == 0) {
        return;
    }
    attached = get_device(target->AttachedDevice);
    if (attached && attached->AttachedTo == targetDevice) {
        attached->AttachedTo = 0;
    }
    target->AttachedDevice = 0;
}

WASM_EXPORT void IoDeleteDevice(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    NT_DRIVER_OBJECT *drv;
    if (!dev) {
        return;
    }
    if (dev->AttachedTo != 0) {
        IoDetachDevice(dev->AttachedTo);
    }
    if (dev->AttachedDevice != 0) {
        IoDetachDevice(deviceHandle);
    }

    drv = get_driver(dev->DriverObject);
    if (drv) {
        if (drv->DeviceObject == deviceHandle) {
            drv->DeviceObject = dev->NextDevice;
        } else {
            ULONG cur = drv->DeviceObject;
            ULONG guard = 0;
            while (cur != 0 && guard < IO_MAX_DEVICES) {
                NT_DEVICE_OBJECT *d = get_device(cur);
                if (!d) {
                    break;
                }
                if (d->NextDevice == deviceHandle) {
                    d->NextDevice = dev->NextDevice;
                    break;
                }
                cur = d->NextDevice;
                guard++;
            }
        }
    }

    zero_bytes(dev, (uint32_t)sizeof(*dev));
}

WASM_EXPORT ULONG IoGetDeviceStackSize(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? (ULONG)dev->StackSize : 0;
}

WASM_EXPORT ULONG IoGetDeviceType(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? dev->DeviceType : 0;
}

WASM_EXPORT ULONG IoGetDeviceFlags(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? dev->Flags : 0;
}

WASM_EXPORT ULONG IoGetDeviceDriver(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? dev->DriverObject : 0;
}

WASM_EXPORT ULONG IoGetDeviceAttached(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? dev->AttachedDevice : 0;
}

WASM_EXPORT ULONG IoGetDeviceNext(ULONG deviceHandle) {
    NT_DEVICE_OBJECT *dev = get_device(deviceHandle);
    return dev ? dev->NextDevice : 0;
}

WASM_EXPORT ULONG IoGetDriverFirstDevice(ULONG driverHandle) {
    NT_DRIVER_OBJECT *drv = get_driver(driverHandle);
    return drv ? drv->DeviceObject : 0;
}
