/*
 * NT 5.1 (Windows XP SP1) Memory Manager (Mm) core routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/ntmmapi.h:
 *       PAGE_*, MEM_*, MEMORY_BASIC_INFORMATION32
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS, STATUS_GUARD_PAGE_VIOLATION, STATUS_INVALID_PARAMETER*,
 *       STATUS_NO_MEMORY, STATUS_CONFLICTING_ADDRESSES, STATUS_NOT_COMMITTED,
 *       STATUS_INVALID_PAGE_PROTECTION, STATUS_INSUFFICIENT_RESOURCES,
 *       STATUS_FREE_VM_NOT_AT_BASE, STATUS_MEMORY_NOT_ALLOCATED,
 *       STATUS_COMMITMENT_LIMIT, STATUS_INVALID_ADDRESS
 *   - base/ntos/inc/i386.h:
 *       MM_LOWEST_USER_ADDRESS (0x10000), PDE_BASE_X86 (0xC0300000),
 *       PTE_BASE (0xC0000000)
 *   - base/ntos/mm/i386/mi386.h:
 *       MM_PTE_* bit masks, MMPTE_HARDWARE, MMPTE_SOFTWARE, MMPTE_TRANSITION,
 *       MiGetPdeAddress, MiGetPteAddress, MiGetPdeOffset, MiGetPteOffset
 *   - base/ntos/mm/mi.h:
 *       MM_READONLY..MM_NOACCESS protection mask constants, X64K,
 *       MM_HIGHEST_VAD_ADDRESS
 *   - base/ntos/mm/mmsup.c:
 *       MmUserProtectionToMask1, MmUserProtectionToMask2, MiMakeProtectionMask
 *   - base/ntos/mm/miglobal.c:
 *       MmProtectToValue[32], MmProtectToPteMask[32],
 *       MmMakeProtectNotWriteCopy[32]
 *   - base/ntos/mm/addrsup.c & base/ntos/mm/vadtree.c:
 *       MMVAD splay tree insert, remove, locate, find-empty-range,
 *       split, and coalesce
 *   - base/ntos/mm/allocvm.c, freevm.c, protect.c, queryvm.c, pagfault.c:
 *       NtAllocateVirtualMemory, NtFreeVirtualMemory, NtProtectVirtualMemory,
 *       NtQueryVirtualMemory, guard page fault check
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
typedef uint32_t SIZE_T;

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                  ((NTSTATUS)0x00000000L)
#define STATUS_GUARD_PAGE_VIOLATION     ((NTSTATUS)0x80000001L)
#define STATUS_INVALID_PARAMETER        ((NTSTATUS)0xC000000DL)
#define STATUS_NO_MEMORY                ((NTSTATUS)0xC0000017L)
#define STATUS_CONFLICTING_ADDRESSES    ((NTSTATUS)0xC0000018L)
#define STATUS_UNABLE_TO_FREE_VM        ((NTSTATUS)0xC000001AL)
#define STATUS_NOT_COMMITTED            ((NTSTATUS)0xC000002DL)
#define STATUS_INVALID_PAGE_PROTECTION  ((NTSTATUS)0xC0000045L)
#define STATUS_INSUFFICIENT_RESOURCES   ((NTSTATUS)0xC000009AL)
#define STATUS_FREE_VM_NOT_AT_BASE      ((NTSTATUS)0xC000009FL)
#define STATUS_MEMORY_NOT_ALLOCATED     ((NTSTATUS)0xC00000A0L)
#define STATUS_INVALID_PARAMETER_2      ((NTSTATUS)0xC00000F0L)
#define STATUS_INVALID_PARAMETER_3      ((NTSTATUS)0xC00000F1L)
#define STATUS_INVALID_PARAMETER_4      ((NTSTATUS)0xC00000F2L)
#define STATUS_INVALID_PARAMETER_5      ((NTSTATUS)0xC00000F3L)
#define STATUS_INVALID_PARAMETER_6      ((NTSTATUS)0xC00000F4L)
#define STATUS_COMMITMENT_LIMIT         ((NTSTATUS)0xC000012DL)
#define STATUS_INVALID_ADDRESS          ((NTSTATUS)0xC0000141L)

/* ---- NT 5.1 architecture and paging constants ---- */

#define PAGE_SIZE                       0x1000U
#define PAGE_SHIFT                      12U
#define PAGE_MASK                       (PAGE_SIZE - 1U)
#define X64K                            0x10000U
#define X64K_MASK                       (X64K - 1U)

#define MM_LOWEST_USER_ADDRESS          0x00010000U
#define MM_HIGHEST_USER_ADDRESS         0x7FFEFFFFU
#define MM_HIGHEST_VAD_ADDRESS          0x7FFDFFFFU
#define MM_HIGHEST_USER_VPN             (MM_HIGHEST_USER_ADDRESS >> PAGE_SHIFT)
#define MM_HIGHEST_VAD_VPN              (MM_HIGHEST_VAD_ADDRESS >> PAGE_SHIFT)
#define MM_LOWEST_USER_VPN              (MM_LOWEST_USER_ADDRESS >> PAGE_SHIFT)

#define PDE_BASE_X86                    0xC0300000U
#define PTE_BASE_X86                    0xC0000000U

/* x86 non-PAE PTE/PDE bit masks (base/ntos/mm/i386/mi386.h) */
#define MM_PTE_VALID_MASK               0x00000001U
#define MM_PTE_WRITE_MASK               0x00000002U
#define MM_PTE_OWNER_MASK               0x00000004U
#define MM_PTE_WRITE_THROUGH_MASK       0x00000008U
#define MM_PTE_CACHE_DISABLE_MASK       0x00000010U
#define MM_PTE_ACCESS_MASK              0x00000020U
#define MM_PTE_DIRTY_MASK               0x00000040U
#define MM_PTE_LARGE_PAGE_MASK          0x00000080U
#define MM_PTE_GLOBAL_MASK              0x00000100U
#define MM_PTE_COPY_ON_WRITE_MASK       0x00000200U
#define MM_PTE_PROTOTYPE_MASK           0x00000400U
#define MM_PTE_TRANSITION_MASK          0x00000800U
#define MM_PTE_PFN_SHIFT                12U
#define MM_PTE_PFN_MASK                 0xFFFFF000U

#define MM_PTE_NOACCESS                 0x0U
#define MM_PTE_READONLY                 0x0U
#define MM_PTE_READWRITE                MM_PTE_WRITE_MASK
#define MM_PTE_WRITECOPY                MM_PTE_COPY_ON_WRITE_MASK
#define MM_PTE_EXECUTE                  0x0U
#define MM_PTE_EXECUTE_READ             0x0U
#define MM_PTE_EXECUTE_READWRITE        MM_PTE_WRITE_MASK
#define MM_PTE_EXECUTE_WRITECOPY        MM_PTE_COPY_ON_WRITE_MASK
#define MM_PTE_NOCACHE                  MM_PTE_CACHE_DISABLE_MASK
#define MM_PTE_GUARD                    0x0U
#define MM_PTE_CACHE                    0x0U

/* Internal 5-bit protection codes (base/ntos/mm/mi.h) */
#define MM_ZERO_ACCESS                  0U
#define MM_READONLY                     1U
#define MM_EXECUTE                      2U
#define MM_EXECUTE_READ                 3U
#define MM_READWRITE                    4U
#define MM_WRITECOPY                    5U
#define MM_EXECUTE_READWRITE            6U
#define MM_EXECUTE_WRITECOPY            7U
#define MM_NOCACHE                      0x08U
#define MM_GUARD_PAGE                   0x10U
#define MM_DECOMMIT                     0x10U
#define MM_NOACCESS                     0x18U
#define MM_INVALID_PROTECTION           0xFFFFFFFFU

/* User-mode PAGE_* constants (public/sdk/inc/ntmmapi.h) */
#define PAGE_NOACCESS                   0x01U
#define PAGE_READONLY                   0x02U
#define PAGE_READWRITE                  0x04U
#define PAGE_WRITECOPY                  0x08U
#define PAGE_EXECUTE                    0x10U
#define PAGE_EXECUTE_READ               0x20U
#define PAGE_EXECUTE_READWRITE          0x40U
#define PAGE_EXECUTE_WRITECOPY          0x80U
#define PAGE_GUARD                      0x100U
#define PAGE_NOCACHE                    0x200U
#define PAGE_WRITECOMBINE               0x400U

/* MEM_* constants (public/sdk/inc/ntmmapi.h) */
#define MEM_COMMIT                      0x00001000U
#define MEM_RESERVE                     0x00002000U
#define MEM_DECOMMIT                    0x00004000U
#define MEM_RELEASE                     0x00008000U
#define MEM_FREE                        0x00010000U
#define MEM_PRIVATE                     0x00020000U
#define MEM_MAPPED                      0x00040000U
#define MEM_RESET                       0x00080000U
#define MEM_TOP_DOWN                    0x00100000U
#define MEM_IMAGE                       0x01000000U

/* Pool types */
#define POOL_TYPE_NON_PAGED             0U
#define POOL_TYPE_PAGED                 1U

/* Static pool capacities */
#define MM_MAX_VADS                     256U
#define MM_DEFAULT_COMMIT_LIMIT_PAGES   131072U /* 512 MiB */
#define MM_POOL_HEAP_BYTES              65536U
#define MM_POOL_ALIGN                   8U
#define MM_POOL_HEADER_SIZE             16U

/* ---- Protection lookup tables (base/ntos/mm/mmsup.c & miglobal.c) ---- */

static const int8_t MmUserProtectionToMask1[16] = {
    0,
    (int8_t)MM_NOACCESS,
    (int8_t)MM_READONLY,
    -1,
    (int8_t)MM_READWRITE,
    -1, -1, -1,
    (int8_t)MM_WRITECOPY,
    -1, -1, -1, -1, -1, -1, -1
};

static const int8_t MmUserProtectionToMask2[16] = {
    0,
    (int8_t)MM_EXECUTE,
    (int8_t)MM_EXECUTE_READ,
    -1,
    (int8_t)MM_EXECUTE_READWRITE,
    -1, -1, -1,
    (int8_t)MM_EXECUTE_WRITECOPY,
    -1, -1, -1, -1, -1, -1, -1
};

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

static const ULONG MmProtectToPteMask[32] = {
    MM_PTE_NOACCESS,
    MM_PTE_READONLY | MM_PTE_CACHE,
    MM_PTE_EXECUTE | MM_PTE_CACHE,
    MM_PTE_EXECUTE_READ | MM_PTE_CACHE,
    MM_PTE_READWRITE | MM_PTE_CACHE,
    MM_PTE_WRITECOPY | MM_PTE_CACHE,
    MM_PTE_EXECUTE_READWRITE | MM_PTE_CACHE,
    MM_PTE_EXECUTE_WRITECOPY | MM_PTE_CACHE,
    MM_PTE_NOACCESS,
    MM_PTE_NOCACHE | MM_PTE_READONLY,
    MM_PTE_NOCACHE | MM_PTE_EXECUTE,
    MM_PTE_NOCACHE | MM_PTE_EXECUTE_READ,
    MM_PTE_NOCACHE | MM_PTE_READWRITE,
    MM_PTE_NOCACHE | MM_PTE_WRITECOPY,
    MM_PTE_NOCACHE | MM_PTE_EXECUTE_READWRITE,
    MM_PTE_NOCACHE | MM_PTE_EXECUTE_WRITECOPY,
    MM_PTE_NOACCESS,
    MM_PTE_GUARD | MM_PTE_READONLY | MM_PTE_CACHE,
    MM_PTE_GUARD | MM_PTE_EXECUTE | MM_PTE_CACHE,
    MM_PTE_GUARD | MM_PTE_EXECUTE_READ | MM_PTE_CACHE,
    MM_PTE_GUARD | MM_PTE_READWRITE | MM_PTE_CACHE,
    MM_PTE_GUARD | MM_PTE_WRITECOPY | MM_PTE_CACHE,
    MM_PTE_GUARD | MM_PTE_EXECUTE_READWRITE | MM_PTE_CACHE,
    MM_PTE_GUARD | MM_PTE_EXECUTE_WRITECOPY | MM_PTE_CACHE,
    MM_PTE_NOACCESS,
    MM_PTE_NOCACHE | MM_PTE_GUARD | MM_PTE_READONLY,
    MM_PTE_NOCACHE | MM_PTE_GUARD | MM_PTE_EXECUTE,
    MM_PTE_NOCACHE | MM_PTE_GUARD | MM_PTE_EXECUTE_READ,
    MM_PTE_NOCACHE | MM_PTE_GUARD | MM_PTE_READWRITE,
    MM_PTE_NOCACHE | MM_PTE_GUARD | MM_PTE_WRITECOPY,
    MM_PTE_NOCACHE | MM_PTE_GUARD | MM_PTE_EXECUTE_READWRITE,
    MM_PTE_NOCACHE | MM_PTE_GUARD | MM_PTE_EXECUTE_WRITECOPY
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
    MM_GUARD_PAGE | MM_EXECUTE_READWRITE,
    MM_NOACCESS,
    MM_NOCACHE | MM_GUARD_PAGE | MM_READONLY,
    MM_NOCACHE | MM_GUARD_PAGE | MM_EXECUTE,
    MM_NOCACHE | MM_GUARD_PAGE | MM_EXECUTE_READ,
    MM_NOCACHE | MM_GUARD_PAGE | MM_READWRITE,
    MM_NOCACHE | MM_GUARD_PAGE | MM_READWRITE,
    MM_NOCACHE | MM_GUARD_PAGE | MM_EXECUTE_READWRITE,
    MM_NOCACHE | MM_GUARD_PAGE | MM_EXECUTE_READWRITE
};

/* ---- Structures ---- */

typedef struct _MM_MEMORY_BASIC_INFO32 {
    ULONG BaseAddress;
    ULONG AllocationBase;
    ULONG AllocationProtect;
    ULONG RegionSize;
    ULONG State;
    ULONG Protect;
    ULONG Type;
} MM_MEMORY_BASIC_INFO32;

typedef struct _MM_VAD_NODE {
    ULONG StartingVpn;
    ULONG EndingVpn;            /* inclusive */
    ULONG AllocationBaseVpn;
    ULONG AllocationProtect;    /* 5-bit MM_* mask */
    ULONG ProtectionMask;       /* 5-bit MM_* mask for this sub-region */
    ULONG State;                /* MEM_RESERVE or MEM_COMMIT */
    ULONG VadType;              /* MEM_PRIVATE, MEM_MAPPED, MEM_IMAGE */
    int32_t Parent;
    int32_t Left;
    int32_t Right;
    BYTE InUse;
    BYTE Reserved0;
    USHORT Reserved1;
} MM_VAD_NODE;

typedef struct _MM_POOL_HEADER {
    ULONG Tag;
    ULONG Size;                 /* payload bytes, aligned to MM_POOL_ALIGN */
    ULONG Flags;                /* bit 0: in_use, bit 1: pool_type */
    ULONG Reserved;
} MM_POOL_HEADER;

#define POOL_FLAG_IN_USE        0x00000001U
#define POOL_FLAG_PAGED         0x00000002U

/* ---- Static state ---- */

static MM_VAD_NODE g_vads[MM_MAX_VADS];
static int32_t g_vad_root = -1;
static int32_t g_vad_hint = -1;
static ULONG g_vad_count = 0U;

static ULONG g_commit_charge = 0U;
static ULONG g_commit_peak = 0U;
static ULONG g_commit_limit = MM_DEFAULT_COMMIT_LIMIT_PAGES;

static ULONG g_last_base = 0U;
static ULONG g_last_region_size = 0U;
static ULONG g_last_old_protect = 0U;
static MM_MEMORY_BASIC_INFO32 g_last_mbi;

static uint8_t g_pool_heap[MM_POOL_HEAP_BYTES];
static ULONG g_pool_initialized = 0U;
static ULONG g_pool_alloc_count = 0U;
static ULONG g_pool_free_count = 0U;
static ULONG g_pool_used_bytes = 0U;
static ULONG g_pool_nonpaged_bytes = 0U;
static ULONG g_pool_paged_bytes = 0U;

/* ---- Internal helpers ---- */

static void mm_zero_bytes(uint8_t *dst, ULONG len) {
    ULONG i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void pool_ensure_init(void) {
    MM_POOL_HEADER *hdr;
    if (g_pool_initialized != 0U) {
        return;
    }
    mm_zero_bytes(g_pool_heap, MM_POOL_HEAP_BYTES);
    hdr = (MM_POOL_HEADER *)g_pool_heap;
    hdr->Tag = 0U;
    hdr->Size = MM_POOL_HEAP_BYTES - MM_POOL_HEADER_SIZE;
    hdr->Flags = 0U;
    hdr->Reserved = 0U;
    g_pool_alloc_count = 0U;
    g_pool_free_count = 0U;
    g_pool_used_bytes = 0U;
    g_pool_nonpaged_bytes = 0U;
    g_pool_paged_bytes = 0U;
    g_pool_initialized = 1U;
}

/* ---- Rounding and VA-to-PDE/PTE/VPN math ---- */

WASM_EXPORT ULONG MmRoundToPages(ULONG size) {
    return (size + PAGE_MASK) & ~PAGE_MASK;
}

WASM_EXPORT ULONG MmRoundDownToPages(ULONG va) {
    return va & ~PAGE_MASK;
}

WASM_EXPORT ULONG MmRoundTo64k(ULONG size) {
    return (size + X64K_MASK) & ~X64K_MASK;
}

WASM_EXPORT ULONG MmRoundDownTo64k(ULONG va) {
    return va & ~X64K_MASK;
}

WASM_EXPORT ULONG MmVaToVpn(ULONG va) {
    return va >> PAGE_SHIFT;
}

WASM_EXPORT ULONG MmVpnToVa(ULONG vpn) {
    return vpn << PAGE_SHIFT;
}

WASM_EXPORT ULONG MiGetPdeIndex(ULONG va) {
    return va >> 22U;
}

WASM_EXPORT ULONG MiGetPteIndex(ULONG va) {
    return (va >> 12U) & 0x3FFU;
}

WASM_EXPORT ULONG MiGetPageOffset(ULONG va) {
    return va & PAGE_MASK;
}

WASM_EXPORT ULONG MiGetPdeAddress(ULONG va) {
    return ((va >> 22U) << 2U) + PDE_BASE_X86;
}

WASM_EXPORT ULONG MiGetPteAddress(ULONG va) {
    return ((va >> 12U) << 2U) + PTE_BASE_X86;
}

WASM_EXPORT ULONG MiGetVirtualAddressMappedByPte(ULONG pte_va) {
    return (pte_va - PTE_BASE_X86) << 10U;
}

WASM_EXPORT ULONG MiIsAddressRangeValid(ULONG va, ULONG size) {
    if (size == 0U) {
        return 0U;
    }
    if (va < MM_LOWEST_USER_ADDRESS) {
        return 0U;
    }
    if (va > MM_HIGHEST_USER_ADDRESS) {
        return 0U;
    }
    if ((size - 1U) > (MM_HIGHEST_USER_ADDRESS - va)) {
        return 0U;
    }
    return 1U;
}

/* ---- x86 non-PAE PDE/PTE bitfield pack/unpack ---- */

WASM_EXPORT ULONG MiPackHardwarePte(
    ULONG pfn,
    BYTE valid,
    BYTE write,
    BYTE owner,
    BYTE write_through,
    BYTE cache_disable,
    BYTE accessed,
    BYTE dirty,
    BYTE large_page,
    BYTE global_bit,
    BYTE copy_on_write,
    BYTE prototype_bit
) {
    ULONG pte = (pfn & 0xFFFFFU) << MM_PTE_PFN_SHIFT;
    if (valid)         pte |= MM_PTE_VALID_MASK;
    if (write)         pte |= MM_PTE_WRITE_MASK;
    if (owner)         pte |= MM_PTE_OWNER_MASK;
    if (write_through) pte |= MM_PTE_WRITE_THROUGH_MASK;
    if (cache_disable) pte |= MM_PTE_CACHE_DISABLE_MASK;
    if (accessed)      pte |= MM_PTE_ACCESS_MASK;
    if (dirty)         pte |= MM_PTE_DIRTY_MASK;
    if (large_page)    pte |= MM_PTE_LARGE_PAGE_MASK;
    if (global_bit)    pte |= MM_PTE_GLOBAL_MASK;
    if (copy_on_write) pte |= MM_PTE_COPY_ON_WRITE_MASK;
    if (prototype_bit) pte |= MM_PTE_PROTOTYPE_MASK;
    return pte;
}

WASM_EXPORT ULONG MiUnpackHardwarePtePfn(ULONG pte) {
    return (pte & MM_PTE_PFN_MASK) >> MM_PTE_PFN_SHIFT;
}

WASM_EXPORT ULONG MiPteIsValid(ULONG pte) {
    return (pte & MM_PTE_VALID_MASK) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPteIsWritable(ULONG pte) {
    return (pte & MM_PTE_WRITE_MASK) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPteIsOwner(ULONG pte) {
    return (pte & MM_PTE_OWNER_MASK) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPteIsCacheDisabled(ULONG pte) {
    return (pte & MM_PTE_CACHE_DISABLE_MASK) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPteIsDirty(ULONG pte) {
    return (pte & MM_PTE_DIRTY_MASK) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPteIsLargePage(ULONG pte) {
    return (pte & MM_PTE_LARGE_PAGE_MASK) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPteIsCopyOnWrite(ULONG pte) {
    return (pte & MM_PTE_COPY_ON_WRITE_MASK) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPteIsPrototype(ULONG pte) {
    return (pte & MM_PTE_PROTOTYPE_MASK) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPteIsTransition(ULONG pte) {
    return ((pte & MM_PTE_VALID_MASK) == 0U &&
            (pte & MM_PTE_PROTOTYPE_MASK) == 0U &&
            (pte & MM_PTE_TRANSITION_MASK) != 0U) ? 1U : 0U;
}

WASM_EXPORT ULONG MiPackSoftwarePte(
    BYTE pagefile_low,
    BYTE protection,
    ULONG pagefile_high
) {
    ULONG pte = 0U;
    pte |= ((ULONG)(pagefile_low & 0x0FU)) << 1U;
    pte |= ((ULONG)(protection & 0x1FU)) << 5U;
    pte |= (pagefile_high & 0xFFFFFU) << 12U;
    return pte;
}

WASM_EXPORT ULONG MiUnpackSoftwarePteProtection(ULONG pte) {
    return (pte >> 5U) & 0x1FU;
}

WASM_EXPORT ULONG MiUnpackSoftwarePtePageFileLow(ULONG pte) {
    return (pte >> 1U) & 0x0FU;
}

WASM_EXPORT ULONG MiUnpackSoftwarePtePageFileHigh(ULONG pte) {
    return (pte >> 12U) & 0xFFFFFU;
}

WASM_EXPORT ULONG MiPackDemandZeroPte(BYTE protection) {
    return MiPackSoftwarePte(0U, protection, 0U);
}

WASM_EXPORT ULONG MiPackDecommittedPte(void) {
    return MiPackSoftwarePte(0U, (BYTE)MM_DECOMMIT, 0U);
}

WASM_EXPORT ULONG MiPackTransitionPte(
    ULONG pfn,
    BYTE protection,
    BYTE write,
    BYTE owner,
    BYTE write_through,
    BYTE cache_disable
) {
    ULONG pte = MM_PTE_TRANSITION_MASK;
    if (write)         pte |= MM_PTE_WRITE_MASK;
    if (owner)         pte |= MM_PTE_OWNER_MASK;
    if (write_through) pte |= MM_PTE_WRITE_THROUGH_MASK;
    if (cache_disable) pte |= MM_PTE_CACHE_DISABLE_MASK;
    pte |= ((ULONG)(protection & 0x1FU)) << 5U;
    pte |= (pfn & 0xFFFFFU) << MM_PTE_PFN_SHIFT;
    return pte;
}

WASM_EXPORT ULONG MiUnpackTransitionPtePfn(ULONG pte) {
    return (pte & MM_PTE_PFN_MASK) >> MM_PTE_PFN_SHIFT;
}

WASM_EXPORT ULONG MiUnpackTransitionPteProtection(ULONG pte) {
    return (pte >> 5U) & 0x1FU;
}

/* ---- Protection mask validation and conversion (mmsup.c / miglobal.c) ---- */

WASM_EXPORT ULONG MiMakeProtectionMask(ULONG protect) {
    ULONG field1;
    ULONG field2;
    int32_t code;

    if (protect >= (PAGE_NOCACHE * 2U)) {
        return MM_INVALID_PROTECTION;
    }

    field1 = protect & 0x0FU;
    field2 = (protect >> 4U) & 0x0FU;

    if (field1 == 0U) {
        if (field2 == 0U) {
            return MM_INVALID_PROTECTION;
        }
        code = (int32_t)MmUserProtectionToMask2[field2];
    } else {
        if (field2 != 0U) {
            return MM_INVALID_PROTECTION;
        }
        code = (int32_t)MmUserProtectionToMask1[field1];
    }

    if (code == -1) {
        return MM_INVALID_PROTECTION;
    }

    if (protect & PAGE_GUARD) {
        if ((ULONG)code == MM_NOACCESS) {
            return MM_INVALID_PROTECTION;
        }
        code |= (int32_t)MM_GUARD_PAGE;
    }

    if (protect & PAGE_NOCACHE) {
        if ((ULONG)code == MM_NOACCESS) {
            return MM_INVALID_PROTECTION;
        }
        code |= (int32_t)MM_NOCACHE;
    }

    return (ULONG)code;
}

WASM_EXPORT ULONG MmProtectMaskToValue(ULONG mask) {
    return MmProtectToValue[mask & 0x1FU];
}

WASM_EXPORT ULONG MmProtectMaskToPteMask(ULONG mask) {
    return MmProtectToPteMask[mask & 0x1FU];
}

WASM_EXPORT ULONG MmProtectMaskNotWriteCopy(ULONG mask) {
    return MmMakeProtectNotWriteCopy[mask & 0x1FU];
}

WASM_EXPORT ULONG MmIsProtectionWritable(ULONG protect) {
    ULONG mask = MiMakeProtectionMask(protect);
    if (mask == MM_INVALID_PROTECTION) {
        return 0U;
    }
    return ((mask & 0x07U) >= MM_READWRITE) ? 1U : 0U;
}

WASM_EXPORT ULONG MmIsProtectionExecutable(ULONG protect) {
    ULONG mask = MiMakeProtectionMask(protect);
    ULONG base;
    if (mask == MM_INVALID_PROTECTION) {
        return 0U;
    }
    base = mask & 0x07U;
    return (base == MM_EXECUTE ||
            base == MM_EXECUTE_READ ||
            base == MM_EXECUTE_READWRITE ||
            base == MM_EXECUTE_WRITECOPY) ? 1U : 0U;
}

WASM_EXPORT ULONG MmIsProtectionGuard(ULONG protect) {
    ULONG mask = MiMakeProtectionMask(protect);
    if (mask == MM_INVALID_PROTECTION) {
        return 0U;
    }
    return (mask & MM_GUARD_PAGE) ? 1U : 0U;
}

/* ---- MMVAD splay tree (addrsup.c / vadtree.c) ---- */

static int32_t vad_alloc_node(void) {
    ULONG i;
    for (i = 0U; i < MM_MAX_VADS; i++) {
        if (!g_vads[i].InUse) {
            g_vads[i].StartingVpn = 0U;
            g_vads[i].EndingVpn = 0U;
            g_vads[i].AllocationBaseVpn = 0U;
            g_vads[i].AllocationProtect = 0U;
            g_vads[i].ProtectionMask = 0U;
            g_vads[i].State = 0U;
            g_vads[i].VadType = 0U;
            g_vads[i].Parent = -1;
            g_vads[i].Left = -1;
            g_vads[i].Right = -1;
            g_vads[i].InUse = 1U;
            g_vad_count++;
            return (int32_t)i;
        }
    }
    return -1;
}

static void vad_free_node(int32_t idx) {
    if (idx < 0 || (ULONG)idx >= MM_MAX_VADS || !g_vads[idx].InUse) {
        return;
    }
    g_vads[idx].InUse = 0U;
    g_vads[idx].Parent = -1;
    g_vads[idx].Left = -1;
    g_vads[idx].Right = -1;
    if (g_vad_hint == idx) {
        g_vad_hint = -1;
    }
    if (g_vad_count > 0U) {
        g_vad_count--;
    }
}

static void vad_rotate_left(int32_t x) {
    int32_t y = g_vads[x].Right;
    int32_t p = g_vads[x].Parent;
    if (y < 0) {
        return;
    }
    g_vads[x].Right = g_vads[y].Left;
    if (g_vads[y].Left >= 0) {
        g_vads[g_vads[y].Left].Parent = x;
    }
    g_vads[y].Left = x;
    g_vads[x].Parent = y;
    g_vads[y].Parent = p;
    if (p < 0) {
        g_vad_root = y;
    } else if (g_vads[p].Left == x) {
        g_vads[p].Left = y;
    } else {
        g_vads[p].Right = y;
    }
}

static void vad_rotate_right(int32_t x) {
    int32_t y = g_vads[x].Left;
    int32_t p = g_vads[x].Parent;
    if (y < 0) {
        return;
    }
    g_vads[x].Left = g_vads[y].Right;
    if (g_vads[y].Right >= 0) {
        g_vads[g_vads[y].Right].Parent = x;
    }
    g_vads[y].Right = x;
    g_vads[x].Parent = y;
    g_vads[y].Parent = p;
    if (p < 0) {
        g_vad_root = y;
    } else if (g_vads[p].Left == x) {
        g_vads[p].Left = y;
    } else {
        g_vads[p].Right = y;
    }
}

static void vad_splay(int32_t x) {
    if (x < 0) {
        return;
    }
    while (g_vads[x].Parent >= 0) {
        int32_t p = g_vads[x].Parent;
        int32_t g = g_vads[p].Parent;
        if (g < 0) {
            if (g_vads[p].Left == x) {
                vad_rotate_right(p);
            } else {
                vad_rotate_left(p);
            }
        } else if (g_vads[g].Left == p && g_vads[p].Left == x) {
            vad_rotate_right(g);
            vad_rotate_right(p);
        } else if (g_vads[g].Right == p && g_vads[p].Right == x) {
            vad_rotate_left(g);
            vad_rotate_left(p);
        } else if (g_vads[g].Left == p && g_vads[p].Right == x) {
            vad_rotate_left(p);
            vad_rotate_right(g);
        } else {
            vad_rotate_right(p);
            vad_rotate_left(g);
        }
    }
}

static int32_t vad_first_node(void) {
    int32_t cur = g_vad_root;
    if (cur < 0) {
        return -1;
    }
    while (g_vads[cur].Left >= 0) {
        cur = g_vads[cur].Left;
    }
    return cur;
}

static int32_t vad_last_node(void) {
    int32_t cur = g_vad_root;
    if (cur < 0) {
        return -1;
    }
    while (g_vads[cur].Right >= 0) {
        cur = g_vads[cur].Right;
    }
    return cur;
}

static int32_t vad_next_node(int32_t idx) {
    int32_t cur;
    if (idx < 0) {
        return -1;
    }
    if (g_vads[idx].Right >= 0) {
        cur = g_vads[idx].Right;
        while (g_vads[cur].Left >= 0) {
            cur = g_vads[cur].Left;
        }
        return cur;
    }
    cur = idx;
    while (g_vads[cur].Parent >= 0) {
        int32_t p = g_vads[cur].Parent;
        if (g_vads[p].Left == cur) {
            return p;
        }
        cur = p;
    }
    return -1;
}

static int32_t vad_prev_node(int32_t idx) {
    int32_t cur;
    if (idx < 0) {
        return -1;
    }
    if (g_vads[idx].Left >= 0) {
        cur = g_vads[idx].Left;
        while (g_vads[cur].Right >= 0) {
            cur = g_vads[cur].Right;
        }
        return cur;
    }
    cur = idx;
    while (g_vads[cur].Parent >= 0) {
        int32_t p = g_vads[cur].Parent;
        if (g_vads[p].Right == cur) {
            return p;
        }
        cur = p;
    }
    return -1;
}

static int32_t vad_insert_node(int32_t node) {
    int32_t cur;
    if (g_vad_root < 0) {
        g_vads[node].Parent = -1;
        g_vad_root = node;
        g_vad_hint = node;
        return 1;
    }
    cur = g_vad_root;
    for (;;) {
        if (g_vads[node].EndingVpn < g_vads[cur].StartingVpn) {
            if (g_vads[cur].Left < 0) {
                g_vads[cur].Left = node;
                g_vads[node].Parent = cur;
                break;
            }
            cur = g_vads[cur].Left;
        } else if (g_vads[node].StartingVpn > g_vads[cur].EndingVpn) {
            if (g_vads[cur].Right < 0) {
                g_vads[cur].Right = node;
                g_vads[node].Parent = cur;
                break;
            }
            cur = g_vads[cur].Right;
        } else {
            return 0; /* overlap */
        }
    }
    vad_splay(node);
    g_vad_hint = node;
    return 1;
}

static void vad_remove_node(int32_t node) {
    int32_t left;
    int32_t right;
    int32_t max_left;

    vad_splay(node);
    left = g_vads[node].Left;
    right = g_vads[node].Right;

    if (left < 0) {
        g_vad_root = right;
        if (right >= 0) {
            g_vads[right].Parent = -1;
        }
    } else if (right < 0) {
        g_vad_root = left;
        g_vads[left].Parent = -1;
    } else {
        g_vads[left].Parent = -1;
        g_vad_root = left;
        max_left = left;
        while (g_vads[max_left].Right >= 0) {
            max_left = g_vads[max_left].Right;
        }
        vad_splay(max_left);
        g_vads[max_left].Right = right;
        g_vads[right].Parent = max_left;
    }

    if (g_vad_hint == node) {
        g_vad_hint = g_vad_root;
    }
    vad_free_node(node);
}

static int32_t vad_locate_vpn(ULONG vpn) {
    int32_t cur;
    if (g_vad_hint >= 0 && g_vads[g_vad_hint].InUse) {
        if (vpn >= g_vads[g_vad_hint].StartingVpn && vpn <= g_vads[g_vad_hint].EndingVpn) {
            return g_vad_hint;
        }
    }
    cur = g_vad_root;
    while (cur >= 0) {
        if (vpn < g_vads[cur].StartingVpn) {
            cur = g_vads[cur].Left;
        } else if (vpn > g_vads[cur].EndingVpn) {
            cur = g_vads[cur].Right;
        } else {
            g_vad_hint = cur;
            return cur;
        }
    }
    return -1;
}

static int32_t vad_check_conflict(ULONG start_vpn, ULONG end_vpn) {
    int32_t cur = g_vad_root;
    while (cur >= 0) {
        if (end_vpn < g_vads[cur].StartingVpn) {
            cur = g_vads[cur].Left;
        } else if (start_vpn > g_vads[cur].EndingVpn) {
            cur = g_vads[cur].Right;
        } else {
            return cur;
        }
    }
    return -1;
}

/* Locate the first VAD whose EndingVpn >= vpn, or -1 if none. */
static int32_t vad_lower_bound(ULONG vpn) {
    int32_t cur = g_vad_root;
    int32_t candidate = -1;
    while (cur >= 0) {
        if (g_vads[cur].EndingVpn < vpn) {
            cur = g_vads[cur].Right;
        } else {
            candidate = cur;
            cur = g_vads[cur].Left;
        }
    }
    return candidate;
}

/* Check if adjacent VADs have identical mergeable attributes and coalesce. */
static int32_t vad_coalesce_around(int32_t idx) {
    int32_t prev;
    int32_t next;
    if (idx < 0 || !g_vads[idx].InUse) {
        return idx;
    }

    prev = vad_prev_node(idx);
    if (prev >= 0 &&
        g_vads[prev].EndingVpn + 1U == g_vads[idx].StartingVpn &&
        g_vads[prev].AllocationBaseVpn == g_vads[idx].AllocationBaseVpn &&
        g_vads[prev].AllocationProtect == g_vads[idx].AllocationProtect &&
        g_vads[prev].ProtectionMask == g_vads[idx].ProtectionMask &&
        g_vads[prev].State == g_vads[idx].State &&
        g_vads[prev].VadType == g_vads[idx].VadType) {
        g_vads[prev].EndingVpn = g_vads[idx].EndingVpn;
        vad_remove_node(idx);
        idx = prev;
    }

    next = vad_next_node(idx);
    if (next >= 0 &&
        g_vads[idx].EndingVpn + 1U == g_vads[next].StartingVpn &&
        g_vads[idx].AllocationBaseVpn == g_vads[next].AllocationBaseVpn &&
        g_vads[idx].AllocationProtect == g_vads[next].AllocationProtect &&
        g_vads[idx].ProtectionMask == g_vads[next].ProtectionMask &&
        g_vads[idx].State == g_vads[next].State &&
        g_vads[idx].VadType == g_vads[next].VadType) {
        g_vads[idx].EndingVpn = g_vads[next].EndingVpn;
        vad_remove_node(next);
    }

    return idx;
}

/* Split a VAD so that [start_vpn, end_vpn] is isolated as its own node. */
static int32_t vad_isolate_range(int32_t idx, ULONG start_vpn, ULONG end_vpn) {
    int32_t left_node;
    int32_t right_node;
    ULONG orig_start = g_vads[idx].StartingVpn;
    ULONG orig_end = g_vads[idx].EndingVpn;

    if (start_vpn > orig_start) {
        left_node = vad_alloc_node();
        if (left_node < 0) {
            return -1;
        }
        g_vads[left_node].StartingVpn = orig_start;
        g_vads[left_node].EndingVpn = start_vpn - 1U;
        g_vads[left_node].AllocationBaseVpn = g_vads[idx].AllocationBaseVpn;
        g_vads[left_node].AllocationProtect = g_vads[idx].AllocationProtect;
        g_vads[left_node].ProtectionMask = g_vads[idx].ProtectionMask;
        g_vads[left_node].State = g_vads[idx].State;
        g_vads[left_node].VadType = g_vads[idx].VadType;
        g_vads[idx].StartingVpn = start_vpn;
        vad_insert_node(left_node);
    }

    if (end_vpn < orig_end) {
        right_node = vad_alloc_node();
        if (right_node < 0) {
            vad_coalesce_around(idx);
            return -1;
        }
        g_vads[right_node].StartingVpn = end_vpn + 1U;
        g_vads[right_node].EndingVpn = orig_end;
        g_vads[right_node].AllocationBaseVpn = g_vads[idx].AllocationBaseVpn;
        g_vads[right_node].AllocationProtect = g_vads[idx].AllocationProtect;
        g_vads[right_node].ProtectionMask = g_vads[idx].ProtectionMask;
        g_vads[right_node].State = g_vads[idx].State;
        g_vads[right_node].VadType = g_vads[idx].VadType;
        g_vads[idx].EndingVpn = end_vpn;
        vad_insert_node(right_node);
    }

    return idx;
}

static NTSTATUS vad_find_empty_range(ULONG size_bytes, ULONG alignment, ULONG top_down, ULONG *out_base) {
    ULONG align_mask;
    ULONG aligned_va;
    ULONG gap_end;
    int32_t cur;
    int32_t next;
    int32_t prev;

    if (alignment < X64K) {
        alignment = X64K;
    }
    if ((alignment & (alignment - 1U)) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    align_mask = alignment - 1U;

    if (size_bytes == 0U || size_bytes > (MM_HIGHEST_VAD_ADDRESS - MM_LOWEST_USER_ADDRESS + 1U)) {
        return STATUS_NO_MEMORY;
    }

    if (top_down) {
        ULONG limit = MM_HIGHEST_VAD_ADDRESS + 1U;
        cur = vad_last_node();
        if (cur < 0) {
            if (limit >= size_bytes) {
                ULONG cand = (limit - size_bytes) & ~align_mask;
                if (cand >= MM_LOWEST_USER_ADDRESS) {
                    *out_base = cand;
                    return STATUS_SUCCESS;
                }
            }
            return STATUS_NO_MEMORY;
        }

        /* Try above the highest VAD. */
        {
            ULONG low = ((g_vads[cur].EndingVpn + 1U) << PAGE_SHIFT);
            if (limit > low && (limit - low) >= size_bytes) {
                ULONG cand = (limit - size_bytes) & ~align_mask;
                if (cand >= low && cand >= MM_LOWEST_USER_ADDRESS) {
                    *out_base = cand;
                    return STATUS_SUCCESS;
                }
            }
        }

        /* Walk downward checking gaps. */
        while (cur >= 0) {
            ULONG high = (g_vads[cur].StartingVpn << PAGE_SHIFT);
            prev = vad_prev_node(cur);
            ULONG low = (prev >= 0) ? ((g_vads[prev].EndingVpn + 1U) << PAGE_SHIFT) : MM_LOWEST_USER_ADDRESS;
            if (high > low && (high - low) >= size_bytes) {
                ULONG cand = (high - size_bytes) & ~align_mask;
                if (cand >= low && cand >= MM_LOWEST_USER_ADDRESS) {
                    *out_base = cand;
                    return STATUS_SUCCESS;
                }
            }
            cur = prev;
        }
        return STATUS_NO_MEMORY;
    }

    /* Bottom-up search. */
    cur = vad_first_node();
    if (cur < 0) {
        aligned_va = (MM_LOWEST_USER_ADDRESS + align_mask) & ~align_mask;
        if (aligned_va <= MM_HIGHEST_VAD_ADDRESS &&
            (MM_HIGHEST_VAD_ADDRESS - aligned_va + 1U) >= size_bytes) {
            *out_base = aligned_va;
            return STATUS_SUCCESS;
        }
        return STATUS_NO_MEMORY;
    }

    /* Check gap before first VAD. */
    aligned_va = (MM_LOWEST_USER_ADDRESS + align_mask) & ~align_mask;
    gap_end = (g_vads[cur].StartingVpn << PAGE_SHIFT);
    if (aligned_va < gap_end && (gap_end - aligned_va) >= size_bytes) {
        *out_base = aligned_va;
        return STATUS_SUCCESS;
    }

    /* Check gaps between consecutive VADs. */
    while (cur >= 0) {
        ULONG after_cur = (g_vads[cur].EndingVpn + 1U) << PAGE_SHIFT;
        if (after_cur < MM_LOWEST_USER_ADDRESS) {
            after_cur = MM_LOWEST_USER_ADDRESS;
        }
        aligned_va = (after_cur + align_mask) & ~align_mask;
        if (aligned_va < after_cur) {
            return STATUS_NO_MEMORY; /* overflow */
        }
        next = vad_next_node(cur);
        gap_end = (next >= 0) ? (g_vads[next].StartingVpn << PAGE_SHIFT) : (MM_HIGHEST_VAD_ADDRESS + 1U);
        if (aligned_va < gap_end && (gap_end - aligned_va) >= size_bytes) {
            *out_base = aligned_va;
            return STATUS_SUCCESS;
        }
        cur = next;
    }

    return STATUS_NO_MEMORY;
}

/* ---- Exported state reset & introspection ---- */

WASM_EXPORT void MiResetMmState(void) {
    ULONG i;
    for (i = 0U; i < MM_MAX_VADS; i++) {
        g_vads[i].InUse = 0U;
        g_vads[i].Parent = -1;
        g_vads[i].Left = -1;
        g_vads[i].Right = -1;
    }
    g_vad_root = -1;
    g_vad_hint = -1;
    g_vad_count = 0U;
    g_commit_charge = 0U;
    g_commit_peak = 0U;
    g_commit_limit = MM_DEFAULT_COMMIT_LIMIT_PAGES;
    g_last_base = 0U;
    g_last_region_size = 0U;
    g_last_old_protect = 0U;
    mm_zero_bytes((uint8_t *)&g_last_mbi, (ULONG)sizeof(g_last_mbi));
    g_pool_initialized = 0U;
    pool_ensure_init();
}

WASM_EXPORT void MmSetCommitLimitPages(ULONG pages) {
    g_commit_limit = pages;
}

WASM_EXPORT ULONG MmGetCommitLimitPages(void) {
    return g_commit_limit;
}

WASM_EXPORT ULONG MmGetCommitChargePages(void) {
    return g_commit_charge;
}

WASM_EXPORT ULONG MmGetCommitPeakPages(void) {
    return g_commit_peak;
}

WASM_EXPORT ULONG MmGetVadCount(void) {
    return g_vad_count;
}

WASM_EXPORT ULONG MmGetLastBaseAddress(void) {
    return g_last_base;
}

WASM_EXPORT ULONG MmGetLastRegionSize(void) {
    return g_last_region_size;
}

WASM_EXPORT ULONG MmGetLastOldProtect(void) {
    return g_last_old_protect;
}

WASM_EXPORT ULONG MmGetMbiBaseAddress(void) { return g_last_mbi.BaseAddress; }
WASM_EXPORT ULONG MmGetMbiAllocationBase(void) { return g_last_mbi.AllocationBase; }
WASM_EXPORT ULONG MmGetMbiAllocationProtect(void) { return g_last_mbi.AllocationProtect; }
WASM_EXPORT ULONG MmGetMbiRegionSize(void) { return g_last_mbi.RegionSize; }
WASM_EXPORT ULONG MmGetMbiState(void) { return g_last_mbi.State; }
WASM_EXPORT ULONG MmGetMbiProtect(void) { return g_last_mbi.Protect; }
WASM_EXPORT ULONG MmGetMbiType(void) { return g_last_mbi.Type; }

/* ---- Exported VAD tree helpers ---- */

WASM_EXPORT int32_t MiInsertVad(ULONG start_va, ULONG end_va, ULONG protect, ULONG state, ULONG vad_type) {
    ULONG start_vpn;
    ULONG end_vpn;
    ULONG mask;
    int32_t idx;

    if (start_va > end_va) {
        return -1;
    }
    mask = MiMakeProtectionMask(protect);
    if (mask == MM_INVALID_PROTECTION) {
        return -1;
    }
    start_vpn = MmVaToVpn(start_va);
    end_vpn = MmVaToVpn(end_va);
    if (vad_check_conflict(start_vpn, end_vpn) >= 0) {
        return -1;
    }
    idx = vad_alloc_node();
    if (idx < 0) {
        return -1;
    }
    g_vads[idx].StartingVpn = start_vpn;
    g_vads[idx].EndingVpn = end_vpn;
    g_vads[idx].AllocationBaseVpn = start_vpn;
    g_vads[idx].AllocationProtect = mask;
    g_vads[idx].ProtectionMask = mask;
    g_vads[idx].State = state;
    g_vads[idx].VadType = vad_type;
    if (!vad_insert_node(idx)) {
        vad_free_node(idx);
        return -1;
    }
    return idx;
}

WASM_EXPORT int32_t MiLocateAddress(ULONG va) {
    return vad_locate_vpn(MmVaToVpn(va));
}

WASM_EXPORT ULONG MiRemoveVad(ULONG va) {
    int32_t idx = vad_locate_vpn(MmVaToVpn(va));
    if (idx < 0) {
        return 0U;
    }
    vad_remove_node(idx);
    return 1U;
}

WASM_EXPORT ULONG MiFindEmptyAddressRange(ULONG size_bytes, ULONG alignment, ULONG top_down) {
    ULONG base = 0U;
    if (vad_find_empty_range(size_bytes, alignment, top_down, &base) != STATUS_SUCCESS) {
        return 0U;
    }
    return base;
}

/* ---- Virtual Memory NT APIs (allocvm.c, freevm.c, protect.c, queryvm.c) ---- */

WASM_EXPORT NTSTATUS NtAllocateVirtualMemory(
    ULONG base_addr_in,
    ULONG region_size_in,
    ULONG allocation_type,
    ULONG protect
) {
    ULONG allowed_types = MEM_COMMIT | MEM_RESERVE | MEM_TOP_DOWN | MEM_RESET;
    ULONG prot_mask;
    ULONG start_va;
    ULONG rounded_size;
    ULONG end_va;
    ULONG start_vpn;
    ULONG end_vpn;
    ULONG num_pages;
    NTSTATUS status;
    int32_t idx;

    if ((allocation_type & ~allowed_types) != 0U) {
        return STATUS_INVALID_PARAMETER_5;
    }
    if ((allocation_type & (MEM_COMMIT | MEM_RESERVE | MEM_RESET)) == 0U) {
        return STATUS_INVALID_PARAMETER_5;
    }
    if ((allocation_type & MEM_RESET) != 0U &&
        (allocation_type & (MEM_COMMIT | MEM_RESERVE)) != 0U) {
        return STATUS_INVALID_PARAMETER_5;
    }
    if (region_size_in == 0U) {
        return STATUS_INVALID_PARAMETER_4;
    }

    prot_mask = MiMakeProtectionMask(protect);
    if (prot_mask == MM_INVALID_PROTECTION) {
        return STATUS_INVALID_PAGE_PROTECTION;
    }

    if (base_addr_in != 0U) {
        if ((allocation_type & MEM_RESERVE) != 0U) {
            start_va = MmRoundDownTo64k(base_addr_in);
            rounded_size = MmRoundToPages((base_addr_in - start_va) + region_size_in);
        } else {
            start_va = MmRoundDownToPages(base_addr_in);
            rounded_size = MmRoundToPages((base_addr_in - start_va) + region_size_in);
        }
        if (rounded_size == 0U || !MiIsAddressRangeValid(start_va, rounded_size)) {
            return STATUS_INVALID_PARAMETER_2;
        }
    } else {
        if ((allocation_type & MEM_COMMIT) != 0U && (allocation_type & MEM_RESERVE) == 0U) {
            allocation_type |= MEM_RESERVE;
        }
        rounded_size = MmRoundToPages(region_size_in);
        if (rounded_size == 0U) {
            return STATUS_INVALID_PARAMETER_4;
        }
        status = vad_find_empty_range(
            rounded_size,
            X64K,
            (allocation_type & MEM_TOP_DOWN) ? 1U : 0U,
            &start_va
        );
        if (status != STATUS_SUCCESS) {
            return status;
        }
    }

    end_va = start_va + rounded_size - 1U;
    start_vpn = MmVaToVpn(start_va);
    end_vpn = MmVaToVpn(end_va);
    num_pages = end_vpn - start_vpn + 1U;

    /* MEM_RESET: verify committed and succeed without altering state. */
    if ((allocation_type & MEM_RESET) != 0U) {
        ULONG scan_vpn = start_vpn;
        while (scan_vpn <= end_vpn) {
            idx = vad_locate_vpn(scan_vpn);
            if (idx < 0 || g_vads[idx].State != MEM_COMMIT) {
                return STATUS_NOT_COMMITTED;
            }
            if (g_vads[idx].EndingVpn >= end_vpn) {
                break;
            }
            scan_vpn = g_vads[idx].EndingVpn + 1U;
        }
        g_last_base = start_va;
        g_last_region_size = rounded_size;
        return STATUS_SUCCESS;
    }

    /* Reserve path (with optional immediate commit). */
    if ((allocation_type & MEM_RESERVE) != 0U) {
        if (vad_check_conflict(start_vpn, end_vpn) >= 0) {
            return STATUS_CONFLICTING_ADDRESSES;
        }
        if ((allocation_type & MEM_COMMIT) != 0U) {
            if (g_commit_charge + num_pages < g_commit_charge ||
                g_commit_charge + num_pages > g_commit_limit) {
                return STATUS_COMMITMENT_LIMIT;
            }
        }
        idx = vad_alloc_node();
        if (idx < 0) {
            return STATUS_INSUFFICIENT_RESOURCES;
        }
        g_vads[idx].StartingVpn = start_vpn;
        g_vads[idx].EndingVpn = end_vpn;
        g_vads[idx].AllocationBaseVpn = start_vpn;
        g_vads[idx].AllocationProtect = prot_mask;
        g_vads[idx].ProtectionMask = prot_mask;
        g_vads[idx].State = (allocation_type & MEM_COMMIT) ? MEM_COMMIT : MEM_RESERVE;
        g_vads[idx].VadType = MEM_PRIVATE;
        vad_insert_node(idx);

        if ((allocation_type & MEM_COMMIT) != 0U) {
            g_commit_charge += num_pages;
            if (g_commit_charge > g_commit_peak) {
                g_commit_peak = g_commit_charge;
            }
        }

        g_last_base = start_va;
        g_last_region_size = rounded_size;
        return STATUS_SUCCESS;
    }

    /* Commit-only path over existing reserved or committed VADs. */
    {
        ULONG scan_vpn = start_vpn;
        ULONG pages_to_commit = 0U;

        while (scan_vpn <= end_vpn) {
            ULONG seg_end;
            idx = vad_locate_vpn(scan_vpn);
            if (idx < 0) {
                return STATUS_CONFLICTING_ADDRESSES;
            }
            seg_end = (g_vads[idx].EndingVpn < end_vpn) ? g_vads[idx].EndingVpn : end_vpn;
            if (g_vads[idx].State == MEM_RESERVE) {
                pages_to_commit += (seg_end - scan_vpn + 1U);
            }
            if (seg_end >= end_vpn) {
                break;
            }
            scan_vpn = seg_end + 1U;
        }

        if (pages_to_commit > 0U &&
            (g_commit_charge + pages_to_commit < g_commit_charge ||
             g_commit_charge + pages_to_commit > g_commit_limit)) {
            return STATUS_COMMITMENT_LIMIT;
        }

        scan_vpn = start_vpn;
        while (scan_vpn <= end_vpn) {
            ULONG seg_end;
            idx = vad_locate_vpn(scan_vpn);
            if (idx < 0) {
                return STATUS_CONFLICTING_ADDRESSES;
            }
            seg_end = (g_vads[idx].EndingVpn < end_vpn) ? g_vads[idx].EndingVpn : end_vpn;
            if (vad_isolate_range(idx, scan_vpn, seg_end) < 0) {
                return STATUS_INSUFFICIENT_RESOURCES;
            }
            g_vads[idx].State = MEM_COMMIT;
            g_vads[idx].ProtectionMask = prot_mask;
            idx = vad_coalesce_around(idx);
            if (seg_end >= end_vpn) {
                break;
            }
            scan_vpn = seg_end + 1U;
        }

        g_commit_charge += pages_to_commit;
        if (g_commit_charge > g_commit_peak) {
            g_commit_peak = g_commit_charge;
        }
    }

    g_last_base = start_va;
    g_last_region_size = rounded_size;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtFreeVirtualMemory(
    ULONG base_addr_in,
    ULONG region_size_in,
    ULONG free_type
) {
    ULONG start_va;
    ULONG rounded_size;
    ULONG end_va;
    ULONG start_vpn;
    ULONG end_vpn;
    int32_t idx;

    if (free_type != MEM_DECOMMIT && free_type != MEM_RELEASE) {
        return STATUS_INVALID_PARAMETER_4;
    }
    if (!MiIsAddressRangeValid(base_addr_in, (region_size_in == 0U) ? PAGE_SIZE : region_size_in)) {
        return STATUS_INVALID_PARAMETER_2;
    }

    if (free_type == MEM_RELEASE) {
        ULONG alloc_vpn;
        int32_t cur;
        int32_t next;
        ULONG total_pages = 0U;

        if (region_size_in != 0U) {
            return STATUS_INVALID_PARAMETER_4;
        }
        start_va = MmRoundDownToPages(base_addr_in);
        start_vpn = MmVaToVpn(start_va);
        idx = vad_locate_vpn(start_vpn);
        if (idx < 0) {
            return STATUS_MEMORY_NOT_ALLOCATED;
        }
        alloc_vpn = g_vads[idx].AllocationBaseVpn;
        if (start_vpn != alloc_vpn) {
            return STATUS_FREE_VM_NOT_AT_BASE;
        }

        cur = vad_lower_bound(alloc_vpn);
        while (cur >= 0 && g_vads[cur].AllocationBaseVpn == alloc_vpn) {
            ULONG seg_pages = g_vads[cur].EndingVpn - g_vads[cur].StartingVpn + 1U;
            next = vad_next_node(cur);
            if (g_vads[cur].State == MEM_COMMIT) {
                if (g_commit_charge >= seg_pages) {
                    g_commit_charge -= seg_pages;
                } else {
                    g_commit_charge = 0U;
                }
            }
            total_pages += seg_pages;
            vad_remove_node(cur);
            cur = (next >= 0 && g_vads[next].InUse) ? next : vad_lower_bound(alloc_vpn);
        }

        g_last_base = MmVpnToVa(alloc_vpn);
        g_last_region_size = total_pages << PAGE_SHIFT;
        return STATUS_SUCCESS;
    }

    /* MEM_DECOMMIT */
    start_va = MmRoundDownToPages(base_addr_in);
    if (region_size_in == 0U) {
        idx = vad_locate_vpn(MmVaToVpn(start_va));
        if (idx < 0) {
            return STATUS_MEMORY_NOT_ALLOCATED;
        }
        end_vpn = g_vads[idx].EndingVpn;
        start_vpn = g_vads[idx].StartingVpn;
        start_va = MmVpnToVa(start_vpn);
        rounded_size = (end_vpn - start_vpn + 1U) << PAGE_SHIFT;
    } else {
        rounded_size = MmRoundToPages((base_addr_in - start_va) + region_size_in);
        if (rounded_size == 0U || !MiIsAddressRangeValid(start_va, rounded_size)) {
            return STATUS_INVALID_PARAMETER_3;
        }
        end_va = start_va + rounded_size - 1U;
        start_vpn = MmVaToVpn(start_va);
        end_vpn = MmVaToVpn(end_va);
    }

    {
        ULONG scan_vpn = start_vpn;
        /* Verify entire range belongs to valid VADs. */
        while (scan_vpn <= end_vpn) {
            idx = vad_locate_vpn(scan_vpn);
            if (idx < 0) {
                return STATUS_MEMORY_NOT_ALLOCATED;
            }
            if (g_vads[idx].EndingVpn >= end_vpn) {
                break;
            }
            scan_vpn = g_vads[idx].EndingVpn + 1U;
        }

        scan_vpn = start_vpn;
        while (scan_vpn <= end_vpn) {
            ULONG seg_end;
            ULONG seg_pages;
            idx = vad_locate_vpn(scan_vpn);
            if (idx < 0) {
                return STATUS_MEMORY_NOT_ALLOCATED;
            }
            seg_end = (g_vads[idx].EndingVpn < end_vpn) ? g_vads[idx].EndingVpn : end_vpn;
            if (g_vads[idx].State == MEM_COMMIT) {
                if (vad_isolate_range(idx, scan_vpn, seg_end) < 0) {
                    return STATUS_INSUFFICIENT_RESOURCES;
                }
                seg_pages = seg_end - scan_vpn + 1U;
                g_vads[idx].State = MEM_RESERVE;
                g_vads[idx].ProtectionMask = g_vads[idx].AllocationProtect;
                if (g_commit_charge >= seg_pages) {
                    g_commit_charge -= seg_pages;
                } else {
                    g_commit_charge = 0U;
                }
                vad_coalesce_around(idx);
            }
            if (seg_end >= end_vpn) {
                break;
            }
            scan_vpn = seg_end + 1U;
        }
    }

    g_last_base = start_va;
    g_last_region_size = rounded_size;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtProtectVirtualMemory(
    ULONG base_addr_in,
    ULONG region_size_in,
    ULONG new_protect
) {
    ULONG new_mask;
    ULONG start_va;
    ULONG rounded_size;
    ULONG end_va;
    ULONG start_vpn;
    ULONG end_vpn;
    ULONG scan_vpn;
    ULONG old_protect = 0U;
    int32_t idx;

    if (region_size_in == 0U) {
        return STATUS_INVALID_PARAMETER_3;
    }
    new_mask = MiMakeProtectionMask(new_protect);
    if (new_mask == MM_INVALID_PROTECTION) {
        return STATUS_INVALID_PAGE_PROTECTION;
    }

    start_va = MmRoundDownToPages(base_addr_in);
    rounded_size = MmRoundToPages((base_addr_in - start_va) + region_size_in);
    if (rounded_size == 0U || !MiIsAddressRangeValid(start_va, rounded_size)) {
        return STATUS_INVALID_ADDRESS;
    }

    end_va = start_va + rounded_size - 1U;
    start_vpn = MmVaToVpn(start_va);
    end_vpn = MmVaToVpn(end_va);

    /* Validate entire range is committed. */
    scan_vpn = start_vpn;
    while (scan_vpn <= end_vpn) {
        idx = vad_locate_vpn(scan_vpn);
        if (idx < 0 || g_vads[idx].State != MEM_COMMIT) {
            return STATUS_NOT_COMMITTED;
        }
        if (scan_vpn == start_vpn) {
            old_protect = MmProtectToValue[g_vads[idx].ProtectionMask & 0x1FU];
        }
        if (g_vads[idx].EndingVpn >= end_vpn) {
            break;
        }
        scan_vpn = g_vads[idx].EndingVpn + 1U;
    }

    /* Apply protection across range, splitting and coalescing as needed. */
    scan_vpn = start_vpn;
    while (scan_vpn <= end_vpn) {
        ULONG seg_end;
        idx = vad_locate_vpn(scan_vpn);
        if (idx < 0) {
            return STATUS_NOT_COMMITTED;
        }
        seg_end = (g_vads[idx].EndingVpn < end_vpn) ? g_vads[idx].EndingVpn : end_vpn;
        if (g_vads[idx].ProtectionMask != new_mask) {
            if (vad_isolate_range(idx, scan_vpn, seg_end) < 0) {
                return STATUS_INSUFFICIENT_RESOURCES;
            }
            g_vads[idx].ProtectionMask = new_mask;
            vad_coalesce_around(idx);
        }
        if (seg_end >= end_vpn) {
            break;
        }
        scan_vpn = seg_end + 1U;
    }

    g_last_base = start_va;
    g_last_region_size = rounded_size;
    g_last_old_protect = old_protect;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtQueryVirtualMemory(ULONG base_addr) {
    ULONG page_va;
    ULONG vpn;
    int32_t idx;

    if (base_addr > MM_HIGHEST_USER_ADDRESS) {
        return STATUS_INVALID_PARAMETER;
    }

    page_va = MmRoundDownToPages(base_addr);
    vpn = MmVaToVpn(page_va);
    idx = vad_locate_vpn(vpn);

    if (idx >= 0) {
        ULONG start_va = MmVpnToVa(g_vads[idx].StartingVpn);
        ULONG end_vpn = g_vads[idx].EndingVpn;
        g_last_mbi.BaseAddress = page_va;
        g_last_mbi.AllocationBase = MmVpnToVa(g_vads[idx].AllocationBaseVpn);
        g_last_mbi.AllocationProtect = MmProtectToValue[g_vads[idx].AllocationProtect & 0x1FU];
        g_last_mbi.RegionSize = ((end_vpn - vpn + 1U) << PAGE_SHIFT);
        g_last_mbi.State = g_vads[idx].State;
        g_last_mbi.Protect = (g_vads[idx].State == MEM_COMMIT)
            ? MmProtectToValue[g_vads[idx].ProtectionMask & 0x1FU]
            : 0U;
        g_last_mbi.Type = g_vads[idx].VadType;
        (void)start_va;
        return STATUS_SUCCESS;
    }

    /* Free region: find next VAD above vpn. */
    {
        int32_t next = vad_lower_bound(vpn);
        ULONG limit_va = (next >= 0)
            ? MmVpnToVa(g_vads[next].StartingVpn)
            : (MM_HIGHEST_USER_ADDRESS + 1U);
        g_last_mbi.BaseAddress = page_va;
        g_last_mbi.AllocationBase = 0U;
        g_last_mbi.AllocationProtect = 0U;
        g_last_mbi.RegionSize = limit_va - page_va;
        g_last_mbi.State = MEM_FREE;
        g_last_mbi.Protect = PAGE_NOACCESS;
        g_last_mbi.Type = 0U;
        return STATUS_SUCCESS;
    }
}

/* Check access against committed protection and fire one-shot PAGE_GUARD. */
WASM_EXPORT NTSTATUS MmCheckPageFaultAccess(ULONG fault_va, BYTE is_write, BYTE is_execute) {
    ULONG vpn;
    int32_t idx;
    ULONG mask;
    ULONG base;

    if (fault_va > MM_HIGHEST_USER_ADDRESS) {
        return STATUS_INVALID_ADDRESS;
    }
    vpn = MmVaToVpn(fault_va);
    idx = vad_locate_vpn(vpn);
    if (idx < 0 || g_vads[idx].State != MEM_COMMIT) {
        return STATUS_INVALID_ADDRESS;
    }
    mask = g_vads[idx].ProtectionMask;
    if ((mask & MM_NOACCESS) == MM_NOACCESS) {
        return STATUS_INVALID_ADDRESS;
    }
    if (mask & MM_GUARD_PAGE) {
        /* One-shot guard page: isolate faulting page and clear MM_GUARD_PAGE. */
        if (vad_isolate_range(idx, vpn, vpn) >= 0) {
            g_vads[idx].ProtectionMask &= ~MM_GUARD_PAGE;
            vad_coalesce_around(idx);
        }
        return STATUS_GUARD_PAGE_VIOLATION;
    }
    base = mask & 0x07U;
    if (is_write && base < MM_READWRITE) {
        return STATUS_INVALID_ADDRESS;
    }
    if (is_execute &&
        base != MM_EXECUTE &&
        base != MM_EXECUTE_READ &&
        base != MM_EXECUTE_READWRITE &&
        base != MM_EXECUTE_WRITECOPY) {
        return STATUS_INVALID_ADDRESS;
    }
    return STATUS_SUCCESS;
}

/* ---- Pool tag allocator ---- */

WASM_EXPORT ULONG ExAllocatePoolWithTag(ULONG pool_type, ULONG num_bytes, ULONG tag) {
    ULONG aligned;
    ULONG off = 0U;

    pool_ensure_init();
    if (num_bytes == 0U) {
        return 0U;
    }
    aligned = (num_bytes + (MM_POOL_ALIGN - 1U)) & ~(MM_POOL_ALIGN - 1U);
    if (aligned < num_bytes || aligned > (MM_POOL_HEAP_BYTES - MM_POOL_HEADER_SIZE)) {
        return 0U;
    }

    while (off + MM_POOL_HEADER_SIZE <= MM_POOL_HEAP_BYTES) {
        MM_POOL_HEADER *hdr = (MM_POOL_HEADER *)(g_pool_heap + off);
        if ((hdr->Flags & POOL_FLAG_IN_USE) == 0U && hdr->Size >= aligned) {
            ULONG rem = hdr->Size - aligned;
            if (rem >= (MM_POOL_HEADER_SIZE + MM_POOL_ALIGN)) {
                MM_POOL_HEADER *split = (MM_POOL_HEADER *)(g_pool_heap + off + MM_POOL_HEADER_SIZE + aligned);
                split->Tag = 0U;
                split->Size = rem - MM_POOL_HEADER_SIZE;
                split->Flags = 0U;
                split->Reserved = 0U;
                hdr->Size = aligned;
            }
            hdr->Tag = tag;
            hdr->Flags = POOL_FLAG_IN_USE | ((pool_type == POOL_TYPE_PAGED) ? POOL_FLAG_PAGED : 0U);
            g_pool_alloc_count++;
            g_pool_used_bytes += hdr->Size;
            if (pool_type == POOL_TYPE_PAGED) {
                g_pool_paged_bytes += hdr->Size;
            } else {
                g_pool_nonpaged_bytes += hdr->Size;
            }
            /* Return offset inside g_pool_heap (non-zero because header precedes payload). */
            return off + MM_POOL_HEADER_SIZE;
        }
        off += MM_POOL_HEADER_SIZE + hdr->Size;
    }
    return 0U;
}

WASM_EXPORT ULONG ExFreePoolWithTag(ULONG pool_offset, ULONG tag) {
    ULONG off = 0U;
    ULONG prev_off = 0xFFFFFFFFU;

    pool_ensure_init();
    if (pool_offset < MM_POOL_HEADER_SIZE || pool_offset >= MM_POOL_HEAP_BYTES) {
        return 0U;
    }

    while (off + MM_POOL_HEADER_SIZE <= MM_POOL_HEAP_BYTES) {
        MM_POOL_HEADER *hdr = (MM_POOL_HEADER *)(g_pool_heap + off);
        if (off + MM_POOL_HEADER_SIZE == pool_offset) {
            ULONG next_off;
            if ((hdr->Flags & POOL_FLAG_IN_USE) == 0U) {
                return 0U;
            }
            if (tag != 0U && hdr->Tag != tag) {
                return 0U;
            }
            if (g_pool_used_bytes >= hdr->Size) {
                g_pool_used_bytes -= hdr->Size;
            }
            if (hdr->Flags & POOL_FLAG_PAGED) {
                if (g_pool_paged_bytes >= hdr->Size) {
                    g_pool_paged_bytes -= hdr->Size;
                }
            } else {
                if (g_pool_nonpaged_bytes >= hdr->Size) {
                    g_pool_nonpaged_bytes -= hdr->Size;
                }
            }
            hdr->Flags = 0U;
            hdr->Tag = 0U;
            g_pool_free_count++;

            /* Coalesce forward. */
            next_off = off + MM_POOL_HEADER_SIZE + hdr->Size;
            if (next_off + MM_POOL_HEADER_SIZE <= MM_POOL_HEAP_BYTES) {
                MM_POOL_HEADER *next = (MM_POOL_HEADER *)(g_pool_heap + next_off);
                if ((next->Flags & POOL_FLAG_IN_USE) == 0U) {
                    hdr->Size += MM_POOL_HEADER_SIZE + next->Size;
                }
            }
            /* Coalesce backward. */
            if (prev_off != 0xFFFFFFFFU) {
                MM_POOL_HEADER *prev = (MM_POOL_HEADER *)(g_pool_heap + prev_off);
                if ((prev->Flags & POOL_FLAG_IN_USE) == 0U) {
                    prev->Size += MM_POOL_HEADER_SIZE + hdr->Size;
                }
            }
            return 1U;
        }
        prev_off = off;
        off += MM_POOL_HEADER_SIZE + hdr->Size;
    }
    return 0U;
}

WASM_EXPORT ULONG ExPoolQueryTagBytes(ULONG tag) {
    ULONG off = 0U;
    ULONG total = 0U;
    pool_ensure_init();
    while (off + MM_POOL_HEADER_SIZE <= MM_POOL_HEAP_BYTES) {
        MM_POOL_HEADER *hdr = (MM_POOL_HEADER *)(g_pool_heap + off);
        if ((hdr->Flags & POOL_FLAG_IN_USE) != 0U && hdr->Tag == tag) {
            total += hdr->Size;
        }
        off += MM_POOL_HEADER_SIZE + hdr->Size;
    }
    return total;
}

WASM_EXPORT ULONG ExGetPoolUsedBytes(void) { pool_ensure_init(); return g_pool_used_bytes; }
WASM_EXPORT ULONG ExGetPoolNonPagedBytes(void) { pool_ensure_init(); return g_pool_nonpaged_bytes; }
WASM_EXPORT ULONG ExGetPoolPagedBytes(void) { pool_ensure_init(); return g_pool_paged_bytes; }
WASM_EXPORT ULONG ExGetPoolAllocCount(void) { pool_ensure_init(); return g_pool_alloc_count; }
WASM_EXPORT ULONG ExGetPoolFreeCount(void) { pool_ensure_init(); return g_pool_free_count; }
