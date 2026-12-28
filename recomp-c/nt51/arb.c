/*
 * NT 5.1 (Windows XP) PnP Resource Arbiter (base/ntos/arb)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/arb/arbiter.c:
 *       ArbInitializeArbiterInstance, ArbDeleteArbiterInstance,
 *       ArbTestAllocation, ArbpBuildAlternative, ArbpBuildAllocationStack,
 *       ArbSortArbitrationList, ArbCommitAllocation, ArbRollbackAllocation,
 *       ArbRetestAllocation, ArbBootAllocation, ArbArbiterHandler,
 *       ArbFindSuitableRange, ArbAddAllocation, ArbBacktrackAllocation,
 *       ArbAllocateEntry, ArbGetNextAllocationRange,
 *       ArbInitializeOrderingList, ArbCopyOrderingList, ArbAddOrdering,
 *       ArbPruneOrdering, ArbFreeOrderingList, ArbOverrideConflict,
 *       ArbpUpdatePriority, ArbpQueryConflictCallback, ArbQueryConflict,
 *       ArbShareDriverExclusive
 *   - base/ntos/arb/arbp.h:
 *       internal arbiter declarations
 *   - base/ntos/inc/arbiter.h:
 *       ARBITER_INSTANCE_SIGNATURE ('sbrA'), ARBITER_ORDERING,
 *       ARBITER_ORDERING_LIST, ARBITER_ALTERNATIVE, ARBITER_ALTERNATIVE_FLAG_*,
 *       ARBITER_STATE_FLAG_*, ARBITER_ALLOCATION_STATE, ARBITER_INSTANCE,
 *       ARBITER_RANGE_*, ARBITER_PRIORITY_*, ALIGN_ADDRESS_DOWN,
 *       ALIGN_ADDRESS_UP, LENGTH_OF, INTERSECT, INTERSECT_SIZE
 *   - base/ntos/rtl/range.c:
 *       RtlInitializeRangeList, RtlFreeRangeList, RtlCopyRangeList,
 *       RtlAddRange, RtlDeleteRange, RtlDeleteOwnersRanges,
 *       RtlIsRangeAvailable, RtlFindRange (high-to-low reverse order)
 *   - public/ddk/inc/ntddk.h:
 *       RTL_RANGE_*, RTL_RANGE_LIST_*, CM_RESOURCE_SHARE_*
 *   - public/sdk/inc/ntstatus.h:
 *       NTSTATUS codes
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
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t NTSTATUS;
typedef uint64_t ULONGLONG;

#define TRUE  ((BOOLEAN)1)
#define FALSE ((BOOLEAN)0)

#define NT_SUCCESS(Status) (((int32_t)(Status)) >= 0)

#define MAXLONG      ((LONG)0x7FFFFFFF)
#define MAXULONGLONG ((ULONGLONG)0xFFFFFFFFFFFFFFFFULL)

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                    ((NTSTATUS)0x00000000U)
#define STATUS_ARBITRATION_UNHANDLED      ((NTSTATUS)0x40000026U)
#define STATUS_BUFFER_OVERFLOW            ((NTSTATUS)0x80000005U)
#define STATUS_NO_MORE_ENTRIES            ((NTSTATUS)0x8000001AU)
#define STATUS_UNSUCCESSFUL               ((NTSTATUS)0xC0000001U)
#define STATUS_NOT_IMPLEMENTED            ((NTSTATUS)0xC0000002U)
#define STATUS_INVALID_PARAMETER          ((NTSTATUS)0xC000000DU)
#define STATUS_BUFFER_TOO_SMALL           ((NTSTATUS)0xC0000023U)
#define STATUS_INSUFFICIENT_RESOURCES     ((NTSTATUS)0xC000009AU)
#define STATUS_NOT_SUPPORTED              ((NTSTATUS)0xC00000BBU)
#define STATUS_DEVICE_CONFIGURATION_ERROR ((NTSTATUS)0xC0000182U)
#define STATUS_RANGE_LIST_CONFLICT        ((NTSTATUS)0xC0000282U)
#define STATUS_RANGE_NOT_FOUND            ((NTSTATUS)0xC000028CU)

/* ---- Resource types and sharing (public/ddk/inc/ntddk.h) ---- */

#define CmResourceTypeNull      0U
#define CmResourceTypePort      1U
#define CmResourceTypeInterrupt 2U
#define CmResourceTypeMemory    3U
#define CmResourceTypeDma       4U

#define CmResourceShareUndetermined    0U
#define CmResourceShareDeviceExclusive 1U
#define CmResourceShareDriverExclusive 2U
#define CmResourceShareShared          3U

#define IO_RESOURCE_PREFERRED   0x01U
#define IO_RESOURCE_DEFAULT     0x02U
#define IO_RESOURCE_ALTERNATIVE 0x08U

/* ---- Arbiter actions and request sources ---- */

#define ArbiterActionTestAllocation           0U
#define ArbiterActionRetestAllocation         1U
#define ArbiterActionCommitAllocation         2U
#define ArbiterActionRollbackAllocation       3U
#define ArbiterActionQueryAllocatedResources  4U
#define ArbiterActionWriteReservedResources   5U
#define ArbiterActionQueryConflict            6U
#define ArbiterActionQueryArbitrate           7U
#define ArbiterActionAddReserved              8U
#define ArbiterActionBootAllocation           9U

#define ArbiterRequestLegacyReported 0U
#define ArbiterRequestHalReported    1U
#define ArbiterRequestLegacyAssigned 2U
#define ArbiterRequestPnpDetected    3U
#define ArbiterRequestPnpEnumerated  4U

#define ArbiterResultUndefined          (-1)
#define ArbiterResultSuccess            0
#define ArbiterResultExternalConflict   1
#define ArbiterResultNullRequest        2

/* ---- RTL_RANGE constants (public/ddk/inc/ntddk.h) ---- */

#define RTL_RANGE_SHARED                0x01U
#define RTL_RANGE_CONFLICT              0x02U

#define RTL_RANGE_LIST_ADD_IF_CONFLICT  0x00000001U
#define RTL_RANGE_LIST_ADD_SHARED       0x00000002U

#define RTL_RANGE_LIST_SHARED_OK        0x00000001U
#define RTL_RANGE_LIST_NULL_CONFLICT_OK 0x00000002U

/* Extended find flags (not in NT5.1 RtlFindRange, opt-in) */
#define ARB_FIND_FORWARD                0x00000010U

/* ---- Arbiter constants (base/ntos/inc/arbiter.h) ---- */

#define ARBITER_INSTANCE_SIGNATURE            0x73627241U /* 'sbrA' */

#define ARBITER_ALTERNATIVE_FLAG_SHARED       0x00000001U
#define ARBITER_ALTERNATIVE_FLAG_FIXED        0x00000002U
#define ARBITER_ALTERNATIVE_FLAG_INVALID      0x00000004U

#define ARBITER_STATE_FLAG_RETEST             0x0001U
#define ARBITER_STATE_FLAG_BOOT               0x0002U
#define ARBITER_STATE_FLAG_CONFLICT           0x0004U
#define ARBITER_STATE_FLAG_NULL_CONFLICT_OK   0x0008U

#define ARBITER_RANGE_BOOT_ALLOCATED          0x01U
#define ARBITER_RANGE_SHARE_DRIVER_EXCLUSIVE  0x02U
#define ARBITER_RANGE_ALIAS                   0x10U
#define ARBITER_RANGE_POSITIVE_DECODE         0x20U

#define ARBITER_PRIORITY_NULL                 0
#define ARBITER_PRIORITY_PREFERRED_RESERVED   (MAXLONG - 2)
#define ARBITER_PRIORITY_RESERVED             (MAXLONG - 1)
#define ARBITER_PRIORITY_EXHAUSTED            (MAXLONG)

#define ORDERING_INDEX_FROM_PRIORITY(P) \
    ((ULONG)((P) > 0 ? (P) - 1 : (-(P)) - 1))

/* ---- Static pool capacities ---- */

#define ARB_MAX_INSTANCES     16
#define ARB_MAX_RANGE_LISTS   64
#define ARB_MAX_RANGES        1024
#define ARB_MAX_ORDERINGS     64
#define ARB_MAX_REQUESTS      32
#define ARB_MAX_TOTAL_ALTS    128
#define ARB_MAX_CONFLICTS     64

/* ---- Alignment and interval helpers (base/ntos/inc/arbiter.h) ---- */

static inline ULONGLONG arb_min64(ULONGLONG a, ULONGLONG b) {
    return a < b ? a : b;
}

static inline ULONGLONG arb_max64(ULONGLONG a, ULONGLONG b) {
    return a > b ? a : b;
}

static inline ULONGLONG align_address_down(ULONGLONG addr, ULONGLONG alignment) {
    if (alignment == 0) {
        return addr;
    }
    if ((alignment & (alignment - 1)) == 0) {
        return addr & ~(alignment - 1);
    }
    return addr - (addr % alignment);
}

static inline ULONGLONG align_address_up(ULONGLONG addr, ULONGLONG alignment) {
    if (alignment <= 1) {
        return addr;
    }
    ULONGLONG rem = addr % alignment;
    if (rem == 0) {
        return addr;
    }
    ULONGLONG delta = alignment - rem;
    if (addr > MAXULONGLONG - delta) {
        return MAXULONGLONG;
    }
    return addr + delta;
}

static inline BOOLEAN ranges_intersect(ULONGLONG s1, ULONGLONG e1, ULONGLONG s2, ULONGLONG e2) {
    return (BOOLEAN)(!((s1 < s2 && e1 < s2) || (s2 < s1 && e2 < s1)));
}

static inline ULONGLONG intersect_size(ULONGLONG s1, ULONGLONG e1, ULONGLONG s2, ULONGLONG e2) {
    ULONGLONG lo = arb_max64(s1, s2);
    ULONGLONG hi = arb_min64(e1, e2);
    if (hi < lo) {
        return 0;
    }
    return (hi - lo) + 1;
}

static inline BOOLEAN crosses_boundary(ULONGLONG start, ULONGLONG end, ULONGLONG boundary) {
    if (boundary == 0) {
        return FALSE;
    }
    if ((boundary & (boundary - 1)) == 0) {
        return (BOOLEAN)((start & ~(boundary - 1)) != (end & ~(boundary - 1)));
    }
    return (BOOLEAN)((start / boundary) != (end / boundary));
}

/* ---- Internal structures ---- */

typedef struct _ARB_RANGE_NODE {
    BOOLEAN   InUse;
    UCHAR     Attributes;
    UCHAR     Flags;
    UCHAR     Reserved;
    int32_t   Prev;
    int32_t   Next;
    ULONGLONG Start;
    ULONGLONG End;
    ULONG     Owner;
    ULONG     UserData;
} ARB_RANGE_NODE;

typedef struct _ARB_RANGE_LIST {
    BOOLEAN InUse;
    UCHAR   Reserved[3];
    int32_t Head;
    int32_t Tail;
    ULONG   Count;
    ULONG   Version;
} ARB_RANGE_LIST;

typedef struct _ARB_ORDERING {
    ULONGLONG Start;
    ULONGLONG End;
} ARB_ORDERING;

typedef struct _ARB_ORDERING_LIST {
    USHORT       Count;
    USHORT       Maximum;
    ARB_ORDERING Orderings[ARB_MAX_ORDERINGS];
} ARB_ORDERING_LIST;

typedef struct _ARB_DESCRIPTOR {
    ULONGLONG Minimum;
    ULONGLONG Maximum;
    ULONGLONG Boundary;
    ULONG     Length;
    ULONG     Alignment;
    BYTE      Type;
    BYTE      Option;
    BYTE      ShareDisposition;
    BYTE      Reserved;
} ARB_DESCRIPTOR;

typedef struct _ARB_ALTERNATIVE {
    ULONGLONG Minimum;
    ULONGLONG Maximum;
    ULONGLONG Boundary;
    ULONG     Length;
    ULONG     Alignment;
    LONG      Priority;
    ULONG     Flags;
    int32_t   DescriptorIndex;
    BYTE      Option;
    BYTE      ShareDisposition;
    BYTE      Reserved[2];
} ARB_ALTERNATIVE;

typedef struct _ARB_LIST_ENTRY {
    ULONG     PhysicalDeviceObject;
    ULONG     DriverGroupId;
    ULONG     RequestSource;
    ULONG     WorkSpace;
    ULONG     AlternativeCount;
    ULONG     FirstAltIndex;
    int32_t   Result;
    int32_t   SelectedAltIndex;
    ULONGLONG AssignedStart;
    ULONGLONG AssignedEnd;
    BYTE      OrderIndex;
    BYTE      Reserved[3];
} ARB_LIST_ENTRY;

typedef struct _ARB_ALLOCATION_STATE {
    ULONGLONG Start;
    ULONGLONG End;
    ULONGLONG CurrentMinimum;
    ULONGLONG CurrentMaximum;
    int32_t   EntryIndex;
    int32_t   CurrentAltIndex;
    ULONG     AlternativeCount;
    ULONG     FirstAltIndex;
    USHORT    Flags;
    UCHAR     RangeAttributes;
    UCHAR     RangeAvailableAttributes;
    ULONG     WorkSpace;
} ARB_ALLOCATION_STATE;

typedef struct _ARB_CONFLICT_INFO {
    ULONG     OwningObject;
    ULONGLONG Start;
    ULONGLONG End;
} ARB_CONFLICT_INFO;

typedef struct _ARB_INSTANCE {
    BOOLEAN           InUse;
    BOOLEAN           TransactionInProgress;
    UCHAR             ResourceType;
    UCHAR             Reserved;
    ULONG             Signature;
    int32_t           AllocationListId;
    int32_t           PossibleListId;
    LONG              ReferenceCount;
    ARB_ORDERING_LIST OrderingList;
    ARB_ORDERING_LIST ReservedList;
    ULONG             ConflictCallbackActive;
    int32_t           LastConflictNode;
    ULONG             LastConflictOwner;
    ULONGLONG         LastConflictStart;
    ULONGLONG         LastConflictEnd;
    BOOLEAN           HasLastConflict;
} ARB_INSTANCE;

/* ---- Static pools ---- */

static ARB_RANGE_NODE       g_range_nodes[ARB_MAX_RANGES];
static ARB_RANGE_LIST       g_range_lists[ARB_MAX_RANGE_LISTS];
static ARB_INSTANCE         g_instances[ARB_MAX_INSTANCES];

static ARB_LIST_ENTRY       g_req_entries[ARB_MAX_REQUESTS];
static ARB_DESCRIPTOR       g_req_descs[ARB_MAX_TOTAL_ALTS];
static ARB_ALTERNATIVE      g_stack_alts[ARB_MAX_TOTAL_ALTS];
static ARB_ALLOCATION_STATE g_alloc_stack[ARB_MAX_REQUESTS + 1];
static int32_t              g_sorted_order[ARB_MAX_REQUESTS];
static ULONG                g_req_count = 0;
static ULONG                g_req_desc_count = 0;

static ARB_CONFLICT_INFO    g_conflicts[ARB_MAX_CONFLICTS];
static ULONG                g_conflict_count = 0;

/* ---- Range node pool helpers ---- */

static void zero_bytes(void *ptr, size_t n) {
    BYTE *p = (BYTE *)ptr;
    for (size_t i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static int32_t alloc_range_node(void) {
    for (int32_t i = 0; i < ARB_MAX_RANGES; i++) {
        if (!g_range_nodes[i].InUse) {
            zero_bytes(&g_range_nodes[i], sizeof(ARB_RANGE_NODE));
            g_range_nodes[i].InUse = TRUE;
            g_range_nodes[i].Prev = -1;
            g_range_nodes[i].Next = -1;
            return i;
        }
    }
    return -1;
}

static void free_range_node(int32_t idx) {
    if (idx >= 0 && idx < ARB_MAX_RANGES) {
        g_range_nodes[idx].InUse = FALSE;
        g_range_nodes[idx].Prev = -1;
        g_range_nodes[idx].Next = -1;
    }
}

static BOOLEAN valid_rl(int32_t id) {
    return (BOOLEAN)(id >= 0 && id < ARB_MAX_RANGE_LISTS && g_range_lists[id].InUse);
}

static BOOLEAN valid_arb(int32_t id) {
    return (BOOLEAN)(id >= 0 && id < ARB_MAX_INSTANCES &&
                     g_instances[id].InUse &&
                     g_instances[id].Signature == ARBITER_INSTANCE_SIGNATURE);
}

/* ---- RTL_RANGE_LIST implementation (base/ntos/rtl/range.c) ---- */

static void rl_free(ARB_RANGE_LIST *rl) {
    int32_t cur = rl->Head;
    while (cur >= 0) {
        int32_t next = g_range_nodes[cur].Next;
        free_range_node(cur);
        cur = next;
    }
    rl->Head = -1;
    rl->Tail = -1;
    rl->Count = 0;
    rl->Version++;
}

static int32_t rl_alloc_list(void) {
    for (int32_t i = 0; i < ARB_MAX_RANGE_LISTS; i++) {
        if (!g_range_lists[i].InUse) {
            g_range_lists[i].InUse = TRUE;
            g_range_lists[i].Head = -1;
            g_range_lists[i].Tail = -1;
            g_range_lists[i].Count = 0;
            g_range_lists[i].Version = 1;
            return i;
        }
    }
    return -1;
}

static void rl_unlink_node(ARB_RANGE_LIST *rl, int32_t idx) {
    ARB_RANGE_NODE *n = &g_range_nodes[idx];
    if (n->Prev >= 0) {
        g_range_nodes[n->Prev].Next = n->Next;
    } else {
        rl->Head = n->Next;
    }
    if (n->Next >= 0) {
        g_range_nodes[n->Next].Prev = n->Prev;
    } else {
        rl->Tail = n->Prev;
    }
    free_range_node(idx);
    if (rl->Count > 0) {
        rl->Count--;
    }
    rl->Version++;
}

static void rl_insert_before(ARB_RANGE_LIST *rl, int32_t before, int32_t idx) {
    ARB_RANGE_NODE *n = &g_range_nodes[idx];
    if (before < 0) {
        /* Append at tail */
        n->Prev = rl->Tail;
        n->Next = -1;
        if (rl->Tail >= 0) {
            g_range_nodes[rl->Tail].Next = idx;
        } else {
            rl->Head = idx;
        }
        rl->Tail = idx;
    } else {
        ARB_RANGE_NODE *b = &g_range_nodes[before];
        n->Next = before;
        n->Prev = b->Prev;
        if (b->Prev >= 0) {
            g_range_nodes[b->Prev].Next = idx;
        } else {
            rl->Head = idx;
        }
        b->Prev = idx;
    }
    rl->Count++;
    rl->Version++;
}

static NTSTATUS rl_copy(ARB_RANGE_LIST *dst, const ARB_RANGE_LIST *src) {
    rl_free(dst);
    int32_t cur = src->Head;
    while (cur >= 0) {
        int32_t nid = alloc_range_node();
        if (nid < 0) {
            rl_free(dst);
            return STATUS_INSUFFICIENT_RESOURCES;
        }
        ARB_RANGE_NODE *sn = &g_range_nodes[cur];
        ARB_RANGE_NODE *dn = &g_range_nodes[nid];
        dn->Start = sn->Start;
        dn->End = sn->End;
        dn->Owner = sn->Owner;
        dn->UserData = sn->UserData;
        dn->Attributes = sn->Attributes;
        dn->Flags = sn->Flags;
        rl_insert_before(dst, -1, nid);
        cur = sn->Next;
    }
    return STATUS_SUCCESS;
}

static NTSTATUS rl_add_range(
    ARB_RANGE_LIST *rl,
    ULONGLONG start,
    ULONGLONG end,
    UCHAR attributes,
    ULONG flags,
    ULONG user_data,
    ULONG owner
) {
    if (end < start) {
        return STATUS_INVALID_PARAMETER;
    }

    BOOLEAN add_if_conflict = (BOOLEAN)((flags & RTL_RANGE_LIST_ADD_IF_CONFLICT) != 0);
    BOOLEAN add_shared = (BOOLEAN)((flags & RTL_RANGE_LIST_ADD_SHARED) != 0);

    /* Check conflicts against existing overlapping ranges */
    int32_t cur = rl->Head;
    int32_t insert_before = -1;
    BOOLEAN has_conflict = FALSE;

    while (cur >= 0) {
        ARB_RANGE_NODE *n = &g_range_nodes[cur];
        if (insert_before < 0 &&
            (start < n->Start || (start == n->Start && end < n->End))) {
            insert_before = cur;
        }
        if (ranges_intersect(n->Start, n->End, start, end)) {
            BOOLEAN both_shared = (BOOLEAN)(add_shared && ((n->Flags & RTL_RANGE_SHARED) != 0));
            if (!both_shared) {
                if (!add_if_conflict) {
                    return STATUS_RANGE_LIST_CONFLICT;
                }
                has_conflict = TRUE;
            }
        }
        if (n->Start > end) {
            break;
        }
        cur = n->Next;
    }

    int32_t nid = alloc_range_node();
    if (nid < 0) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    ARB_RANGE_NODE *nn = &g_range_nodes[nid];
    nn->Start = start;
    nn->End = end;
    nn->Owner = owner;
    nn->UserData = user_data;
    nn->Attributes = attributes;
    nn->Flags = 0;
    if (add_shared) {
        nn->Flags |= RTL_RANGE_SHARED;
    }
    if (has_conflict) {
        nn->Flags |= RTL_RANGE_CONFLICT;
        /* Mark overlapping non-shared peers as conflicting too */
        cur = rl->Head;
        while (cur >= 0) {
            ARB_RANGE_NODE *n = &g_range_nodes[cur];
            if (ranges_intersect(n->Start, n->End, start, end)) {
                BOOLEAN both_shared = (BOOLEAN)(add_shared && ((n->Flags & RTL_RANGE_SHARED) != 0));
                if (!both_shared) {
                    n->Flags |= RTL_RANGE_CONFLICT;
                }
            }
            if (n->Start > end) {
                break;
            }
            cur = n->Next;
        }
    }

    rl_insert_before(rl, insert_before, nid);
    return STATUS_SUCCESS;
}

static NTSTATUS rl_delete_range(
    ARB_RANGE_LIST *rl,
    ULONGLONG start,
    ULONGLONG end,
    ULONG owner
) {
    if (end < start) {
        return STATUS_INVALID_PARAMETER;
    }
    int32_t cur = rl->Head;
    while (cur >= 0) {
        ARB_RANGE_NODE *n = &g_range_nodes[cur];
        if (n->Start == start && n->End == end && n->Owner == owner) {
            rl_unlink_node(rl, cur);
            return STATUS_SUCCESS;
        }
        cur = n->Next;
    }
    return STATUS_RANGE_NOT_FOUND;
}

static NTSTATUS rl_delete_owners_ranges(ARB_RANGE_LIST *rl, ULONG owner) {
    int32_t cur = rl->Head;
    while (cur >= 0) {
        int32_t next = g_range_nodes[cur].Next;
        if (g_range_nodes[cur].Owner == owner) {
            rl_unlink_node(rl, cur);
        }
        cur = next;
    }
    return STATUS_SUCCESS;
}

static BOOLEAN rl_check_range_available(
    const ARB_RANGE_LIST *rl,
    ULONGLONG start,
    ULONGLONG end,
    UCHAR attr_available_mask,
    BOOLEAN shared_ok,
    BOOLEAN null_conflict_ok,
    ARB_INSTANCE *arb_for_conflict,
    int32_t *out_conflict_node
) {
    int32_t cur = rl->Head;
    while (cur >= 0) {
        const ARB_RANGE_NODE *n = &g_range_nodes[cur];
        if (n->Start > end) {
            break;
        }
        if (ranges_intersect(n->Start, n->End, start, end)) {
            if ((n->Attributes & attr_available_mask) != 0) {
                cur = n->Next;
                continue;
            }
            if (shared_ok && ((n->Flags & RTL_RANGE_SHARED) != 0)) {
                cur = n->Next;
                continue;
            }
            if (null_conflict_ok && n->Owner == 0) {
                cur = n->Next;
                continue;
            }
            if (out_conflict_node) {
                *out_conflict_node = cur;
            }
            if (arb_for_conflict && arb_for_conflict->ConflictCallbackActive) {
                arb_for_conflict->HasLastConflict = TRUE;
                arb_for_conflict->LastConflictNode = cur;
                arb_for_conflict->LastConflictOwner = n->Owner;
                arb_for_conflict->LastConflictStart = n->Start;
                arb_for_conflict->LastConflictEnd = n->End;
            }
            return FALSE;
        }
        cur = n->Next;
    }
    return TRUE;
}

static NTSTATUS rl_find_range_ex(
    const ARB_RANGE_LIST *rl,
    ULONGLONG minimum,
    ULONGLONG maximum,
    ULONG length,
    ULONG alignment,
    ULONGLONG boundary,
    ULONG flags,
    UCHAR attr_available_mask,
    ARB_INSTANCE *arb_for_conflict,
    ULONGLONG *out_start
) {
    if (!out_start || minimum > maximum || length == 0 || alignment == 0) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((maximum - minimum) < (ULONGLONG)(length - 1)) {
        return STATUS_INVALID_PARAMETER;
    }

    BOOLEAN shared_ok = (BOOLEAN)((flags & RTL_RANGE_LIST_SHARED_OK) != 0);
    BOOLEAN null_ok = (BOOLEAN)((flags & RTL_RANGE_LIST_NULL_CONFLICT_OK) != 0);
    BOOLEAN forward = (BOOLEAN)((flags & ARB_FIND_FORWARD) != 0);

    if (forward) {
        ULONGLONG start = align_address_up(minimum, (ULONGLONG)alignment);
        if (start < minimum || start > maximum || (maximum - start) < (ULONGLONG)(length - 1)) {
            return STATUS_INVALID_PARAMETER;
        }
        while (start <= maximum && (maximum - start) >= (ULONGLONG)(length - 1)) {
            ULONGLONG end = start + (ULONGLONG)(length - 1);
            if (crosses_boundary(start, end, boundary)) {
                ULONGLONG next_b = align_address_up(start + 1, boundary);
                if (next_b <= start) {
                    break;
                }
                start = align_address_up(next_b, (ULONGLONG)alignment);
                continue;
            }
            int32_t conflict_idx = -1;
            if (rl_check_range_available(rl, start, end, attr_available_mask,
                                         shared_ok, null_ok, arb_for_conflict, &conflict_idx)) {
                *out_start = start;
                return STATUS_SUCCESS;
            }
            if (conflict_idx < 0) {
                break;
            }
            ULONGLONG cend = g_range_nodes[conflict_idx].End;
            if (cend == MAXULONGLONG) {
                break;
            }
            ULONGLONG next = align_address_up(cend + 1, (ULONGLONG)alignment);
            if (next <= start) {
                break;
            }
            start = next;
        }
        return STATUS_UNSUCCESSFUL;
    }

    /* Default NT 5.1 RtlFindRange: search from high to low (reverse order). */
    ULONGLONG start = maximum - (ULONGLONG)(length - 1);
    start = align_address_down(start, (ULONGLONG)alignment);
    if (start < minimum) {
        return STATUS_INVALID_PARAMETER;
    }

    for (;;) {
        ULONGLONG end = start + (ULONGLONG)(length - 1);
        if (crosses_boundary(start, end, boundary)) {
            ULONGLONG b_start = align_address_down(end, boundary);
            if (b_start < (ULONGLONG)length) {
                break;
            }
            ULONGLONG cand = align_address_down(b_start - (ULONGLONG)length, (ULONGLONG)alignment);
            if (cand >= start || cand < minimum) {
                break;
            }
            start = cand;
            continue;
        }
        int32_t conflict_idx = -1;
        if (rl_check_range_available(rl, start, end, attr_available_mask,
                                     shared_ok, null_ok, arb_for_conflict, &conflict_idx)) {
            *out_start = start;
            return STATUS_SUCCESS;
        }
        if (conflict_idx < 0) {
            break;
        }
        ULONGLONG cstart = g_range_nodes[conflict_idx].Start;
        if (cstart < (ULONGLONG)length) {
            break;
        }
        ULONGLONG next = align_address_down(cstart - (ULONGLONG)length, (ULONGLONG)alignment);
        if (next >= start || next < minimum) {
            break;
        }
        start = next;
    }

    return STATUS_UNSUCCESSFUL;
}

static NTSTATUS rl_intersect(ARB_RANGE_LIST *dst, const ARB_RANGE_LIST *a, const ARB_RANGE_LIST *b) {
    rl_free(dst);
    int32_t ia = a->Head;
    while (ia >= 0) {
        const ARB_RANGE_NODE *na = &g_range_nodes[ia];
        int32_t ib = b->Head;
        while (ib >= 0) {
            const ARB_RANGE_NODE *nb = &g_range_nodes[ib];
            if (nb->Start > na->End) {
                break;
            }
            if (ranges_intersect(na->Start, na->End, nb->Start, nb->End)) {
                ULONGLONG s = arb_max64(na->Start, nb->Start);
                ULONGLONG e = arb_min64(na->End, nb->End);
                UCHAR attrs = (UCHAR)(na->Attributes | nb->Attributes);
                NTSTATUS st = rl_add_range(dst, s, e, attrs,
                                           RTL_RANGE_LIST_ADD_IF_CONFLICT,
                                           nb->Owner, na->Owner);
                if (!NT_SUCCESS(st)) {
                    rl_free(dst);
                    return st;
                }
            }
            ib = nb->Next;
        }
        ia = na->Next;
    }
    return STATUS_SUCCESS;
}

/* ---- ARBITER_ORDERING_LIST (base/ntos/arb/arbiter.c) ---- */

static void arb_init_ordering(ARB_ORDERING_LIST *list) {
    list->Count = 0;
    list->Maximum = ARB_MAX_ORDERINGS;
}

static void arb_free_ordering(ARB_ORDERING_LIST *list) {
    list->Count = 0;
    list->Maximum = ARB_MAX_ORDERINGS;
}

static NTSTATUS arb_add_ordering(ARB_ORDERING_LIST *list, ULONGLONG start, ULONGLONG end) {
    if (end < start) {
        return STATUS_INVALID_PARAMETER;
    }
    if (list->Count >= list->Maximum) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    list->Orderings[list->Count].Start = start;
    list->Orderings[list->Count].End = end;
    list->Count++;
    return STATUS_SUCCESS;
}

static NTSTATUS arb_prune_ordering(ARB_ORDERING_LIST *list, ULONGLONG start, ULONGLONG end) {
    if (end < start) {
        return STATUS_INVALID_PARAMETER;
    }
    ARB_ORDERING out[ARB_MAX_ORDERINGS];
    USHORT out_count = 0;

    for (USHORT i = 0; i < list->Count; i++) {
        ARB_ORDERING *cur = &list->Orderings[i];
        if (end < cur->Start || start > cur->End) {
            /* Disjoint: keep unchanged */
            if (out_count >= ARB_MAX_ORDERINGS) {
                return STATUS_INSUFFICIENT_RESOURCES;
            }
            out[out_count++] = *cur;
        } else if (start > cur->Start) {
            if (end < cur->End) {
                /* Split into two: high fragment then low fragment (matches NT 5.1 order) */
                if (out_count + 2 > ARB_MAX_ORDERINGS) {
                    return STATUS_INSUFFICIENT_RESOURCES;
                }
                out[out_count].Start = end + 1;
                out[out_count].End = cur->End;
                out_count++;
                out[out_count].Start = cur->Start;
                out[out_count].End = start - 1;
                out_count++;
            } else {
                /* Trim tail */
                if (out_count >= ARB_MAX_ORDERINGS) {
                    return STATUS_INSUFFICIENT_RESOURCES;
                }
                out[out_count].Start = cur->Start;
                out[out_count].End = start - 1;
                out_count++;
            }
        } else {
            if (end < cur->End) {
                /* Trim head */
                if (out_count >= ARB_MAX_ORDERINGS) {
                    return STATUS_INSUFFICIENT_RESOURCES;
                }
                out[out_count].Start = end + 1;
                out[out_count].End = cur->End;
                out_count++;
            }
            /* Else completely covered: delete */
        }
    }

    for (USHORT i = 0; i < out_count; i++) {
        list->Orderings[i] = out[i];
    }
    list->Count = out_count;
    return STATUS_SUCCESS;
}

/* ---- Core arbitration routines (base/ntos/arb/arbiter.c) ---- */

static NTSTATUS arbp_build_alternative(int32_t desc_idx, ARB_ALTERNATIVE *alt) {
    if (desc_idx < 0 || (ULONG)desc_idx >= g_req_desc_count) {
        return STATUS_INVALID_PARAMETER;
    }
    const ARB_DESCRIPTOR *d = &g_req_descs[desc_idx];
    alt->Minimum = d->Minimum;
    alt->Maximum = d->Maximum;
    alt->Boundary = d->Boundary;
    alt->Length = d->Length;
    alt->Alignment = d->Alignment == 0 ? 1 : d->Alignment;
    alt->DescriptorIndex = desc_idx;
    alt->Option = d->Option;
    alt->ShareDisposition = d->ShareDisposition;
    alt->Priority = ARBITER_PRIORITY_NULL;
    alt->Flags = 0;

    if (alt->Length > 0 && (alt->Minimum % alt->Alignment) != 0) {
        alt->Minimum = align_address_up(alt->Minimum, (ULONGLONG)alt->Alignment);
    }

    if (d->ShareDisposition == CmResourceShareShared) {
        alt->Flags |= ARBITER_ALTERNATIVE_FLAG_SHARED;
    }
    if (alt->Maximum >= alt->Minimum &&
        (alt->Maximum - alt->Minimum) == (ULONGLONG)(alt->Length > 0 ? alt->Length - 1 : 0) &&
        alt->Length > 0) {
        alt->Flags |= ARBITER_ALTERNATIVE_FLAG_FIXED;
    }
    if (alt->Maximum < alt->Minimum ||
        (alt->Length > 0 && (alt->Maximum - alt->Minimum) < (ULONGLONG)(alt->Length - 1))) {
        alt->Flags |= ARBITER_ALTERNATIVE_FLAG_INVALID;
    }
    return STATUS_SUCCESS;
}

static void arbp_update_priority(const ARB_INSTANCE *arb, ARB_ALTERNATIVE *alt) {
    if (alt->Flags & ARBITER_ALTERNATIVE_FLAG_INVALID) {
        alt->Priority = ARBITER_PRIORITY_EXHAUSTED;
        return;
    }
    LONG priority = alt->Priority;
    if (priority == ARBITER_PRIORITY_RESERVED ||
        priority == ARBITER_PRIORITY_PREFERRED_RESERVED ||
        priority == ARBITER_PRIORITY_EXHAUSTED) {
        alt->Priority = ARBITER_PRIORITY_EXHAUSTED;
        return;
    }

    BOOLEAN preferred = (BOOLEAN)((alt->Option & IO_RESOURCE_PREFERRED) != 0);
    ULONG start_idx = 0;

    if (priority != ARBITER_PRIORITY_NULL) {
        if (alt->Flags & ARBITER_ALTERNATIVE_FLAG_FIXED) {
            alt->Priority = ARBITER_PRIORITY_EXHAUSTED;
            return;
        }
        start_idx = ORDERING_INDEX_FROM_PRIORITY(priority) + 1;
    }

    for (ULONG i = start_idx; i < arb->OrderingList.Count; i++) {
        const ARB_ORDERING *ord = &arb->OrderingList.Orderings[i];
        if (ranges_intersect(alt->Minimum, alt->Maximum, ord->Start, ord->End) &&
            intersect_size(alt->Minimum, alt->Maximum, ord->Start, ord->End) >= (ULONGLONG)alt->Length) {
            alt->Priority = (LONG)(i + 1);
            if (preferred) {
                alt->Priority = -alt->Priority;
            }
            return;
        }
    }

    alt->Priority = preferred ? ARBITER_PRIORITY_PREFERRED_RESERVED : ARBITER_PRIORITY_RESERVED;
}

static BOOLEAN arb_get_next_allocation_range(
    const ARB_INSTANCE *arb,
    ARB_ALLOCATION_STATE *state
) {
    for (;;) {
        if (state->CurrentAltIndex >= 0) {
            arbp_update_priority(arb, &g_stack_alts[state->CurrentAltIndex]);
        } else {
            for (ULONG i = 0; i < state->AlternativeCount; i++) {
                ARB_ALTERNATIVE *a = &g_stack_alts[state->FirstAltIndex + i];
                a->Priority = ARBITER_PRIORITY_NULL;
                arbp_update_priority(arb, a);
            }
        }

        if (state->AlternativeCount == 0) {
            return FALSE;
        }

        int32_t lowest_idx = (int32_t)state->FirstAltIndex;
        for (ULONG i = 1; i < state->AlternativeCount; i++) {
            int32_t idx = (int32_t)(state->FirstAltIndex + i);
            if (g_stack_alts[idx].Priority < g_stack_alts[lowest_idx].Priority) {
                lowest_idx = idx;
            }
        }

        ARB_ALTERNATIVE *lowest = &g_stack_alts[lowest_idx];
        if (lowest->Priority == ARBITER_PRIORITY_EXHAUSTED) {
            return FALSE;
        }

        ULONGLONG min_v, max_v;
        if (lowest->Priority == ARBITER_PRIORITY_RESERVED ||
            lowest->Priority == ARBITER_PRIORITY_PREFERRED_RESERVED) {
            min_v = lowest->Minimum;
            max_v = lowest->Maximum;
        } else {
            ULONG ord_idx = ORDERING_INDEX_FROM_PRIORITY(lowest->Priority);
            const ARB_ORDERING *ord = &arb->OrderingList.Orderings[ord_idx];
            min_v = arb_max64(lowest->Minimum, ord->Start);
            max_v = arb_min64(lowest->Maximum, ord->End);
        }

        if (lowest->Length > 0) {
            min_v = align_address_up(min_v, (ULONGLONG)lowest->Alignment);
            if (min_v > max_v || (ULONGLONG)(lowest->Length - 1) > (max_v - min_v)) {
                state->CurrentAltIndex = lowest_idx;
                continue;
            }
            max_v -= (ULONGLONG)(lowest->Length - 1);
            max_v = align_address_down(max_v, (ULONGLONG)lowest->Alignment);
            if (max_v < min_v) {
                state->CurrentAltIndex = lowest_idx;
                continue;
            }
            max_v += (ULONGLONG)(lowest->Length - 1);
        }

        if (min_v == state->CurrentMinimum &&
            max_v == state->CurrentMaximum &&
            state->CurrentAltIndex == lowest_idx) {
            state->CurrentAltIndex = lowest_idx;
            continue;
        }

        state->CurrentMinimum = min_v;
        state->CurrentMaximum = max_v;
        state->CurrentAltIndex = lowest_idx;
        return TRUE;
    }
}

static BOOLEAN arb_override_conflict(
    const ARB_INSTANCE *arb,
    ARB_ALLOCATION_STATE *state
) {
    if (state->CurrentAltIndex < 0) {
        return FALSE;
    }
    const ARB_ALTERNATIVE *alt = &g_stack_alts[state->CurrentAltIndex];
    if (!(alt->Flags & ARBITER_ALTERNATIVE_FLAG_FIXED)) {
        return FALSE;
    }
    const ARB_LIST_ENTRY *entry = &g_req_entries[state->EntryIndex];
    const ARB_RANGE_LIST *rl = &g_range_lists[arb->PossibleListId];
    BOOLEAN ok = FALSE;

    int32_t cur = rl->Head;
    while (cur >= 0) {
        const ARB_RANGE_NODE *n = &g_range_nodes[cur];
        if (ranges_intersect(n->Start, n->End, state->CurrentMinimum, state->CurrentMaximum)) {
            if ((n->Attributes & state->RangeAvailableAttributes) != 0) {
                cur = n->Next;
                continue;
            }
            if (n->Owner == entry->PhysicalDeviceObject &&
                (alt->Flags & ARBITER_ALTERNATIVE_FLAG_FIXED)) {
                state->Start = state->CurrentMinimum;
                state->End = state->CurrentMaximum;
                ok = TRUE;
                cur = n->Next;
                continue;
            }
            return FALSE;
        }
        cur = n->Next;
    }
    return ok;
}

static BOOLEAN arb_share_driver_exclusive(
    const ARB_INSTANCE *arb,
    ARB_ALLOCATION_STATE *state
) {
    if (state->CurrentAltIndex < 0) {
        return FALSE;
    }
    const ARB_ALTERNATIVE *alt = &g_stack_alts[state->CurrentAltIndex];
    const ARB_LIST_ENTRY *entry = &g_req_entries[state->EntryIndex];
    if (entry->DriverGroupId == 0) {
        return FALSE;
    }
    const ARB_RANGE_LIST *rl = &g_range_lists[arb->PossibleListId];
    BOOLEAN any_shared_driver = FALSE;

    int32_t cur = rl->Head;
    while (cur >= 0) {
        const ARB_RANGE_NODE *n = &g_range_nodes[cur];
        if (ranges_intersect(n->Start, n->End, state->CurrentMinimum, state->CurrentMaximum)) {
            if ((n->Attributes & state->RangeAvailableAttributes) != 0) {
                cur = n->Next;
                continue;
            }
            if (alt->ShareDisposition != CmResourceShareDriverExclusive &&
                !(n->Attributes & ARBITER_RANGE_SHARE_DRIVER_EXCLUSIVE)) {
                return FALSE;
            }
            if (n->UserData == entry->DriverGroupId) {
                any_shared_driver = TRUE;
                cur = n->Next;
                continue;
            }
            return FALSE;
        }
        cur = n->Next;
    }

    if (any_shared_driver) {
        state->Start = state->CurrentMinimum;
        state->End = state->CurrentMaximum;
        if (alt->ShareDisposition == CmResourceShareDriverExclusive) {
            state->RangeAttributes |= ARBITER_RANGE_SHARE_DRIVER_EXCLUSIVE;
        }
        return TRUE;
    }
    return FALSE;
}

static BOOLEAN arb_find_suitable_range(
    ARB_INSTANCE *arb,
    ARB_ALLOCATION_STATE *state
) {
    if (state->CurrentAltIndex < 0 || state->CurrentMinimum > state->CurrentMaximum) {
        return FALSE;
    }
    const ARB_ALTERNATIVE *alt = &g_stack_alts[state->CurrentAltIndex];
    const ARB_LIST_ENTRY *entry = &g_req_entries[state->EntryIndex];

    if (alt->Length == 0) {
        state->Start = state->CurrentMinimum;
        state->End = state->CurrentMinimum;
        return TRUE;
    }

    if (entry->RequestSource == ArbiterRequestLegacyReported ||
        entry->RequestSource == ArbiterRequestLegacyAssigned) {
        state->RangeAvailableAttributes |= ARBITER_RANGE_BOOT_ALLOCATED;
    }

    ULONG find_flags = 0;
    if (state->Flags & ARBITER_STATE_FLAG_NULL_CONFLICT_OK) {
        find_flags |= RTL_RANGE_LIST_NULL_CONFLICT_OK;
    }
    if (alt->Flags & ARBITER_ALTERNATIVE_FLAG_SHARED) {
        find_flags |= RTL_RANGE_LIST_SHARED_OK;
    }

    ULONGLONG found_start = 0;
    NTSTATUS st = rl_find_range_ex(
        &g_range_lists[arb->PossibleListId],
        state->CurrentMinimum,
        state->CurrentMaximum,
        alt->Length,
        alt->Alignment,
        alt->Boundary,
        find_flags,
        state->RangeAvailableAttributes,
        arb,
        &found_start
    );

    if (NT_SUCCESS(st)) {
        state->Start = found_start;
        state->End = found_start + (ULONGLONG)(alt->Length - 1);
        return TRUE;
    }

    if (arb_share_driver_exclusive(arb, state)) {
        return TRUE;
    }
    return arb_override_conflict(arb, state);
}

static void arb_add_allocation(ARB_INSTANCE *arb, const ARB_ALLOCATION_STATE *state) {
    const ARB_ALTERNATIVE *alt = &g_stack_alts[state->CurrentAltIndex];
    const ARB_LIST_ENTRY *entry = &g_req_entries[state->EntryIndex];
    ULONG add_flags = RTL_RANGE_LIST_ADD_IF_CONFLICT;
    if (alt->Flags & ARBITER_ALTERNATIVE_FLAG_SHARED) {
        add_flags |= RTL_RANGE_LIST_ADD_SHARED;
    }
    (void)rl_add_range(
        &g_range_lists[arb->PossibleListId],
        state->Start,
        state->End,
        state->RangeAttributes,
        add_flags,
        entry->DriverGroupId,
        entry->PhysicalDeviceObject
    );
}

static void arb_backtrack_allocation(ARB_INSTANCE *arb, const ARB_ALLOCATION_STATE *state) {
    const ARB_LIST_ENTRY *entry = &g_req_entries[state->EntryIndex];
    (void)rl_delete_range(
        &g_range_lists[arb->PossibleListId],
        state->Start,
        state->End,
        entry->PhysicalDeviceObject
    );
}

static ULONG arb_score_descriptor(const ARB_DESCRIPTOR *d) {
    if (d->Length == 0 || d->Maximum < d->Minimum) {
        return 0;
    }
    ULONGLONG span = (d->Maximum - d->Minimum) + 1;
    if (span < d->Length) {
        return 0;
    }
    ULONGLONG align = d->Alignment == 0 ? 1 : d->Alignment;
    ULONGLONG score = ((span - d->Length) / align) + 1;
    return score > 0x0FFFFFFFUL ? 0x0FFFFFFFUL : (ULONG)score;
}

static void arb_sort_requests(ULONG count) {
    for (ULONG i = 0; i < count; i++) {
        g_sorted_order[i] = (int32_t)i;
    }
    BOOLEAN sorted = FALSE;
    while (!sorted) {
        sorted = TRUE;
        for (ULONG i = 0; i + 1 < count; i++) {
            int32_t a = g_sorted_order[i];
            int32_t b = g_sorted_order[i + 1];
            if (g_req_entries[a].WorkSpace > g_req_entries[b].WorkSpace) {
                g_sorted_order[i] = b;
                g_sorted_order[i + 1] = a;
                sorted = FALSE;
            }
        }
    }
}

static NTSTATUS arbp_build_allocation_stack(ULONG count) {
    ULONG alt_cursor = 0;
    ULONG state_idx = 0;

    for (ULONG i = 0; i < count; i++) {
        int32_t req_idx = g_sorted_order[i];
        ARB_LIST_ENTRY *entry = &g_req_entries[req_idx];
        if (entry->AlternativeCount == 0) {
            continue;
        }
        ARB_ALLOCATION_STATE *st = &g_alloc_stack[state_idx];
        zero_bytes(st, sizeof(ARB_ALLOCATION_STATE));
        st->EntryIndex = req_idx;
        st->CurrentAltIndex = -1;
        st->AlternativeCount = entry->AlternativeCount;
        st->FirstAltIndex = alt_cursor;
        /* Invalid initial range so 0-0 is not skipped (matches NT 5.1) */
        st->Start = 1;
        st->End = 0;

        for (ULONG j = 0; j < entry->AlternativeCount; j++) {
            NTSTATUS rc = arbp_build_alternative(
                (int32_t)(entry->FirstAltIndex + j),
                &g_stack_alts[alt_cursor++]
            );
            if (!NT_SUCCESS(rc)) {
                return rc;
            }
        }
        state_idx++;
    }

    zero_bytes(&g_alloc_stack[state_idx], sizeof(ARB_ALLOCATION_STATE));
    g_alloc_stack[state_idx].EntryIndex = -1;
    g_alloc_stack[state_idx].CurrentAltIndex = -1;
    return STATUS_SUCCESS;
}

static NTSTATUS arb_allocate_entry(ARB_INSTANCE *arb) {
    int32_t sp = 0;
    BOOLEAN backtracking = FALSE;

    for (;;) {
        if (sp < 0) {
            return STATUS_UNSUCCESSFUL;
        }
        ARB_ALLOCATION_STATE *cur = &g_alloc_stack[sp];
        if (cur->EntryIndex < 0) {
            break;
        }

        BOOLEAN enter_suitable = FALSE;
        if (backtracking) {
            backtracking = FALSE;
            g_alloc_stack[sp + 1].CurrentAltIndex = -1;

            if (cur->CurrentAltIndex < 0 ||
                g_stack_alts[cur->CurrentAltIndex].Length == 0) {
                /* Cannot backtrack zero-length request */
                if (sp == 0) {
                    return STATUS_UNSUCCESSFUL;
                }
                backtracking = TRUE;
                sp--;
                continue;
            }

            arb_backtrack_allocation(arb, cur);

            if (cur->Start == 0 ||
                (cur->Start - 1) < g_stack_alts[cur->CurrentAltIndex].Minimum) {
                enter_suitable = FALSE;
            } else {
                cur->CurrentMaximum = cur->Start - 1;
                enter_suitable = TRUE;
            }
        }

        BOOLEAN advanced = FALSE;
        if (enter_suitable) {
            if (arb_find_suitable_range(arb, cur)) {
                if (g_stack_alts[cur->CurrentAltIndex].Length != 0) {
                    arb_add_allocation(arb, cur);
                } else {
                    g_req_entries[cur->EntryIndex].Result = ArbiterResultNullRequest;
                }
                sp++;
                advanced = TRUE;
            }
        }

        while (!advanced && arb_get_next_allocation_range(arb, cur)) {
            if (arb_find_suitable_range(arb, cur)) {
                if (g_stack_alts[cur->CurrentAltIndex].Length != 0) {
                    arb_add_allocation(arb, cur);
                } else {
                    g_req_entries[cur->EntryIndex].Result = ArbiterResultNullRequest;
                }
                sp++;
                advanced = TRUE;
                break;
            }
        }

        if (!advanced) {
            if (sp == 0) {
                return STATUS_UNSUCCESSFUL;
            }
            backtracking = TRUE;
            sp--;
        }
    }

    /* Commit chosen assignments back into request entries */
    for (int32_t i = 0; g_alloc_stack[i].EntryIndex >= 0; i++) {
        ARB_ALLOCATION_STATE *cur = &g_alloc_stack[i];
        ARB_LIST_ENTRY *entry = &g_req_entries[cur->EntryIndex];
        entry->AssignedStart = cur->Start;
        entry->AssignedEnd = cur->End;
        entry->SelectedAltIndex = g_stack_alts[cur->CurrentAltIndex].DescriptorIndex;
        if (entry->Result != ArbiterResultNullRequest) {
            entry->Result = ArbiterResultSuccess;
        }
    }
    return STATUS_SUCCESS;
}

static NTSTATUS arb_test_allocation(ARB_INSTANCE *arb) {
    NTSTATUS st = rl_copy(&g_range_lists[arb->PossibleListId],
                          &g_range_lists[arb->AllocationListId]);
    if (!NT_SUCCESS(st)) {
        rl_free(&g_range_lists[arb->PossibleListId]);
        return st;
    }

    ULONG prev_owner = 0;
    BOOLEAN have_prev = FALSE;
    for (ULONG i = 0; i < g_req_count; i++) {
        ARB_LIST_ENTRY *e = &g_req_entries[i];
        if (!have_prev || prev_owner != e->PhysicalDeviceObject) {
            have_prev = TRUE;
            prev_owner = e->PhysicalDeviceObject;
            (void)rl_delete_owners_ranges(&g_range_lists[arb->PossibleListId],
                                          e->PhysicalDeviceObject);
        }
        e->WorkSpace = 0;
        for (ULONG j = 0; j < e->AlternativeCount; j++) {
            e->WorkSpace += arb_score_descriptor(&g_req_descs[e->FirstAltIndex + j]);
        }
    }

    arb_sort_requests(g_req_count);

    st = arbp_build_allocation_stack(g_req_count);
    if (!NT_SUCCESS(st)) {
        rl_free(&g_range_lists[arb->PossibleListId]);
        return st;
    }

    st = arb_allocate_entry(arb);
    if (!NT_SUCCESS(st)) {
        /* Rollback possible allocation on test failure */
        rl_free(&g_range_lists[arb->PossibleListId]);
        return st;
    }
    arb->TransactionInProgress = TRUE;
    return STATUS_SUCCESS;
}

static NTSTATUS arb_commit_allocation(ARB_INSTANCE *arb) {
    rl_free(&g_range_lists[arb->AllocationListId]);
    int32_t tmp = arb->AllocationListId;
    arb->AllocationListId = arb->PossibleListId;
    arb->PossibleListId = tmp;
    arb->TransactionInProgress = FALSE;
    return STATUS_SUCCESS;
}

static NTSTATUS arb_rollback_allocation(ARB_INSTANCE *arb) {
    rl_free(&g_range_lists[arb->PossibleListId]);
    arb->TransactionInProgress = FALSE;
    return STATUS_SUCCESS;
}

static NTSTATUS arb_retest_allocation(ARB_INSTANCE *arb) {
    NTSTATUS st = rl_copy(&g_range_lists[arb->PossibleListId],
                          &g_range_lists[arb->AllocationListId]);
    if (!NT_SUCCESS(st)) {
        rl_free(&g_range_lists[arb->PossibleListId]);
        return st;
    }

    for (ULONG i = 0; i < g_req_count; i++) {
        (void)rl_delete_owners_ranges(&g_range_lists[arb->PossibleListId],
                                      g_req_entries[i].PhysicalDeviceObject);
    }

    for (ULONG i = 0; i < g_req_count; i++) {
        ARB_LIST_ENTRY *e = &g_req_entries[i];
        if (e->SelectedAltIndex < 0) {
            rl_free(&g_range_lists[arb->PossibleListId]);
            return STATUS_INVALID_PARAMETER;
        }
        ARB_ALTERNATIVE alt;
        st = arbp_build_alternative(e->SelectedAltIndex, &alt);
        if (!NT_SUCCESS(st)) {
            rl_free(&g_range_lists[arb->PossibleListId]);
            return st;
        }
        if (alt.Length != 0) {
            ULONG add_flags = RTL_RANGE_LIST_ADD_IF_CONFLICT;
            if (alt.Flags & ARBITER_ALTERNATIVE_FLAG_SHARED) {
                add_flags |= RTL_RANGE_LIST_ADD_SHARED;
            }
            st = rl_add_range(&g_range_lists[arb->PossibleListId],
                              e->AssignedStart,
                              e->AssignedStart + (ULONGLONG)(alt.Length - 1),
                              0,
                              add_flags,
                              e->DriverGroupId,
                              e->PhysicalDeviceObject);
            if (!NT_SUCCESS(st)) {
                rl_free(&g_range_lists[arb->PossibleListId]);
                return st;
            }
        }
    }

    arb->TransactionInProgress = TRUE;
    return STATUS_SUCCESS;
}

static NTSTATUS arb_boot_allocation(ARB_INSTANCE *arb) {
    NTSTATUS st = rl_copy(&g_range_lists[arb->PossibleListId],
                          &g_range_lists[arb->AllocationListId]);
    if (!NT_SUCCESS(st)) {
        rl_free(&g_range_lists[arb->PossibleListId]);
        return st;
    }

    for (ULONG i = 0; i < g_req_count; i++) {
        ARB_LIST_ENTRY *e = &g_req_entries[i];
        if (e->AlternativeCount == 0) {
            continue;
        }
        ARB_ALTERNATIVE alt;
        st = arbp_build_alternative((int32_t)e->FirstAltIndex, &alt);
        if (!NT_SUCCESS(st)) {
            rl_free(&g_range_lists[arb->PossibleListId]);
            return st;
        }
        if (alt.Length == 0 || alt.Alignment == 0 ||
            alt.Maximum < alt.Minimum ||
            (alt.Minimum % alt.Alignment) != 0 ||
            (alt.Maximum - alt.Minimum + 1) != (ULONGLONG)alt.Length) {
            continue;
        }
        ULONG add_flags = RTL_RANGE_LIST_ADD_IF_CONFLICT;
        if (alt.Flags & ARBITER_ALTERNATIVE_FLAG_SHARED) {
            add_flags |= RTL_RANGE_LIST_ADD_SHARED;
        }
        st = rl_add_range(&g_range_lists[arb->PossibleListId],
                          alt.Minimum,
                          alt.Maximum,
                          ARBITER_RANGE_BOOT_ALLOCATED,
                          add_flags,
                          e->DriverGroupId,
                          e->PhysicalDeviceObject);
        if (!NT_SUCCESS(st)) {
            rl_free(&g_range_lists[arb->PossibleListId]);
            return st;
        }
    }

    rl_free(&g_range_lists[arb->AllocationListId]);
    int32_t tmp = arb->AllocationListId;
    arb->AllocationListId = arb->PossibleListId;
    arb->PossibleListId = tmp;
    return STATUS_SUCCESS;
}

static NTSTATUS arb_query_conflict_impl(
    ARB_INSTANCE *arb,
    ULONG owner,
    ULONGLONG min_val,
    ULONGLONG max_val,
    ULONG length,
    ULONG alignment,
    ULONGLONG boundary,
    BYTE share_disposition
) {
    g_conflict_count = 0;
    int32_t backup_id = -1;
    BOOLEAN backed_up = FALSE;

    if (arb->TransactionInProgress) {
        backup_id = rl_alloc_list();
        if (backup_id < 0) {
            return STATUS_INSUFFICIENT_RESOURCES;
        }
        NTSTATUS st = rl_copy(&g_range_lists[backup_id],
                              &g_range_lists[arb->PossibleListId]);
        if (!NT_SUCCESS(st)) {
            g_range_lists[backup_id].InUse = FALSE;
            return st;
        }
        rl_free(&g_range_lists[arb->PossibleListId]);
        backed_up = TRUE;
    }

    NTSTATUS st = rl_copy(&g_range_lists[arb->PossibleListId],
                          &g_range_lists[arb->AllocationListId]);
    if (!NT_SUCCESS(st)) {
        goto done;
    }

    (void)rl_delete_owners_ranges(&g_range_lists[arb->PossibleListId], owner);

    ARB_DESCRIPTOR desc;
    zero_bytes(&desc, sizeof(desc));
    desc.Minimum = min_val;
    desc.Maximum = max_val;
    desc.Boundary = boundary;
    desc.Length = length;
    desc.Alignment = alignment == 0 ? 1 : alignment;
    desc.ShareDisposition = share_disposition;

    ARB_ALTERNATIVE alt;
    zero_bytes(&alt, sizeof(alt));
    alt.Minimum = desc.Minimum;
    alt.Maximum = desc.Maximum;
    alt.Boundary = desc.Boundary;
    alt.Length = desc.Length;
    alt.Alignment = desc.Alignment;
    alt.ShareDisposition = desc.ShareDisposition;
    if (share_disposition == CmResourceShareShared) {
        alt.Flags |= ARBITER_ALTERNATIVE_FLAG_SHARED;
    }

    ULONG find_flags = 0;
    if (alt.Flags & ARBITER_ALTERNATIVE_FLAG_SHARED) {
        find_flags |= RTL_RANGE_LIST_SHARED_OK;
    }

    arb->ConflictCallbackActive = 1;
    for (;;) {
        arb->HasLastConflict = FALSE;
        ULONGLONG found = 0;
        NTSTATUS fst = rl_find_range_ex(
            &g_range_lists[arb->PossibleListId],
            alt.Minimum,
            alt.Maximum,
            alt.Length,
            alt.Alignment,
            alt.Boundary,
            find_flags,
            0,
            arb,
            &found
        );
        if (NT_SUCCESS(fst)) {
            break;
        }
        if (g_conflict_count >= ARB_MAX_CONFLICTS) {
            break;
        }
        if (arb->HasLastConflict) {
            g_conflicts[g_conflict_count].OwningObject = arb->LastConflictOwner;
            g_conflicts[g_conflict_count].Start = arb->LastConflictStart;
            g_conflicts[g_conflict_count].End = arb->LastConflictEnd;
            g_conflict_count++;
            (void)rl_delete_owners_ranges(&g_range_lists[arb->PossibleListId],
                                          arb->LastConflictOwner);
        } else {
            g_conflicts[g_conflict_count].OwningObject = 0;
            g_conflicts[g_conflict_count].Start = 0;
            g_conflicts[g_conflict_count].End = MAXULONGLONG;
            g_conflict_count++;
            break;
        }
    }
    arb->ConflictCallbackActive = 0;
    st = STATUS_SUCCESS;

done:
    rl_free(&g_range_lists[arb->PossibleListId]);
    if (backed_up) {
        (void)rl_copy(&g_range_lists[arb->PossibleListId],
                      &g_range_lists[backup_id]);
        rl_free(&g_range_lists[backup_id]);
        g_range_lists[backup_id].InUse = FALSE;
    }
    return st;
}

/* ---- Exported WASM API ---- */

WASM_EXPORT void arb_reset_all(void) {
    zero_bytes(g_range_nodes, sizeof(g_range_nodes));
    zero_bytes(g_range_lists, sizeof(g_range_lists));
    zero_bytes(g_instances, sizeof(g_instances));
    zero_bytes(g_req_entries, sizeof(g_req_entries));
    zero_bytes(g_req_descs, sizeof(g_req_descs));
    zero_bytes(g_stack_alts, sizeof(g_stack_alts));
    zero_bytes(g_alloc_stack, sizeof(g_alloc_stack));
    zero_bytes(g_conflicts, sizeof(g_conflicts));
    g_req_count = 0;
    g_req_desc_count = 0;
    g_conflict_count = 0;
}

/* Alignment and interval exports */

WASM_EXPORT ULONGLONG arb_align_down(ULONGLONG addr, ULONGLONG alignment) {
    return align_address_down(addr, alignment);
}

WASM_EXPORT ULONGLONG arb_align_up(ULONGLONG addr, ULONGLONG alignment) {
    return align_address_up(addr, alignment);
}

WASM_EXPORT ULONG arb_ranges_intersect(ULONGLONG s1, ULONGLONG e1, ULONGLONG s2, ULONGLONG e2) {
    return (ULONG)ranges_intersect(s1, e1, s2, e2);
}

WASM_EXPORT ULONGLONG arb_intersect_size(ULONGLONG s1, ULONGLONG e1, ULONGLONG s2, ULONGLONG e2) {
    return intersect_size(s1, e1, s2, e2);
}

/* Standalone RTL_RANGE_LIST exports */

WASM_EXPORT int32_t arb_rl_create(void) {
    return rl_alloc_list();
}

WASM_EXPORT void arb_rl_destroy(int32_t rl_id) {
    if (!valid_rl(rl_id)) {
        return;
    }
    rl_free(&g_range_lists[rl_id]);
    g_range_lists[rl_id].InUse = FALSE;
}

WASM_EXPORT void arb_rl_clear(int32_t rl_id) {
    if (!valid_rl(rl_id)) {
        return;
    }
    rl_free(&g_range_lists[rl_id]);
}

WASM_EXPORT NTSTATUS arb_rl_copy(int32_t dst_id, int32_t src_id) {
    if (!valid_rl(dst_id) || !valid_rl(src_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return rl_copy(&g_range_lists[dst_id], &g_range_lists[src_id]);
}

WASM_EXPORT NTSTATUS arb_rl_add_range(
    int32_t rl_id,
    ULONGLONG start,
    ULONGLONG end,
    BYTE attributes,
    ULONG flags,
    ULONG user_data,
    ULONG owner
) {
    if (!valid_rl(rl_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return rl_add_range(&g_range_lists[rl_id], start, end, attributes, flags, user_data, owner);
}

WASM_EXPORT NTSTATUS arb_rl_delete_range(
    int32_t rl_id,
    ULONGLONG start,
    ULONGLONG end,
    ULONG owner
) {
    if (!valid_rl(rl_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return rl_delete_range(&g_range_lists[rl_id], start, end, owner);
}

WASM_EXPORT NTSTATUS arb_rl_delete_owner(int32_t rl_id, ULONG owner) {
    if (!valid_rl(rl_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return rl_delete_owners_ranges(&g_range_lists[rl_id], owner);
}

WASM_EXPORT ULONG arb_rl_is_available(
    int32_t rl_id,
    ULONGLONG start,
    ULONGLONG end,
    BYTE attr_available_mask,
    ULONG flags
) {
    if (!valid_rl(rl_id) || end < start) {
        return 0;
    }
    BOOLEAN shared_ok = (BOOLEAN)((flags & RTL_RANGE_LIST_SHARED_OK) != 0);
    BOOLEAN null_ok = (BOOLEAN)((flags & RTL_RANGE_LIST_NULL_CONFLICT_OK) != 0);
    return (ULONG)rl_check_range_available(&g_range_lists[rl_id], start, end,
                                           attr_available_mask, shared_ok, null_ok,
                                           NULL, NULL);
}

static ULONGLONG g_last_found_start = 0;

WASM_EXPORT NTSTATUS arb_rl_find_range(
    int32_t rl_id,
    ULONGLONG minimum,
    ULONGLONG maximum,
    ULONG length,
    ULONG alignment,
    ULONGLONG boundary,
    ULONG flags,
    BYTE attr_available_mask
) {
    if (!valid_rl(rl_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return rl_find_range_ex(&g_range_lists[rl_id], minimum, maximum, length,
                            alignment, boundary, flags, attr_available_mask,
                            NULL, &g_last_found_start);
}

WASM_EXPORT ULONGLONG arb_rl_last_found_start(void) {
    return g_last_found_start;
}

WASM_EXPORT NTSTATUS arb_rl_intersect(int32_t dst_id, int32_t a_id, int32_t b_id) {
    if (!valid_rl(dst_id) || !valid_rl(a_id) || !valid_rl(b_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return rl_intersect(&g_range_lists[dst_id], &g_range_lists[a_id], &g_range_lists[b_id]);
}

WASM_EXPORT ULONG arb_rl_count(int32_t rl_id) {
    if (!valid_rl(rl_id)) {
        return 0;
    }
    return g_range_lists[rl_id].Count;
}

static const ARB_RANGE_NODE *rl_node_at(int32_t rl_id, ULONG index) {
    if (!valid_rl(rl_id)) {
        return NULL;
    }
    int32_t cur = g_range_lists[rl_id].Head;
    ULONG i = 0;
    while (cur >= 0) {
        if (i == index) {
            return &g_range_nodes[cur];
        }
        cur = g_range_nodes[cur].Next;
        i++;
    }
    return NULL;
}

WASM_EXPORT ULONGLONG arb_rl_get_start(int32_t rl_id, ULONG index) {
    const ARB_RANGE_NODE *n = rl_node_at(rl_id, index);
    return n ? n->Start : 0;
}

WASM_EXPORT ULONGLONG arb_rl_get_end(int32_t rl_id, ULONG index) {
    const ARB_RANGE_NODE *n = rl_node_at(rl_id, index);
    return n ? n->End : 0;
}

WASM_EXPORT ULONG arb_rl_get_owner(int32_t rl_id, ULONG index) {
    const ARB_RANGE_NODE *n = rl_node_at(rl_id, index);
    return n ? n->Owner : 0;
}

WASM_EXPORT ULONG arb_rl_get_attrs(int32_t rl_id, ULONG index) {
    const ARB_RANGE_NODE *n = rl_node_at(rl_id, index);
    return n ? (ULONG)n->Attributes : 0;
}

WASM_EXPORT ULONG arb_rl_get_flags(int32_t rl_id, ULONG index) {
    const ARB_RANGE_NODE *n = rl_node_at(rl_id, index);
    return n ? (ULONG)n->Flags : 0;
}

/* ARBITER_INSTANCE lifecycle exports */

WASM_EXPORT int32_t arb_init_instance(BYTE resource_type) {
    for (int32_t i = 0; i < ARB_MAX_INSTANCES; i++) {
        if (!g_instances[i].InUse) {
            int32_t alloc_id = rl_alloc_list();
            if (alloc_id < 0) {
                return -1;
            }
            int32_t poss_id = rl_alloc_list();
            if (poss_id < 0) {
                g_range_lists[alloc_id].InUse = FALSE;
                return -1;
            }
            ARB_INSTANCE *arb = &g_instances[i];
            zero_bytes(arb, sizeof(ARB_INSTANCE));
            arb->InUse = TRUE;
            arb->Signature = ARBITER_INSTANCE_SIGNATURE;
            arb->ResourceType = resource_type;
            arb->AllocationListId = alloc_id;
            arb->PossibleListId = poss_id;
            arb->ReferenceCount = 1;
            arb_init_ordering(&arb->OrderingList);
            arb_init_ordering(&arb->ReservedList);
            return i;
        }
    }
    return -1;
}

WASM_EXPORT void arb_delete_instance(int32_t arb_id) {
    if (!valid_arb(arb_id)) {
        return;
    }
    ARB_INSTANCE *arb = &g_instances[arb_id];
    if (valid_rl(arb->AllocationListId)) {
        rl_free(&g_range_lists[arb->AllocationListId]);
        g_range_lists[arb->AllocationListId].InUse = FALSE;
    }
    if (valid_rl(arb->PossibleListId)) {
        rl_free(&g_range_lists[arb->PossibleListId]);
        g_range_lists[arb->PossibleListId].InUse = FALSE;
    }
    arb_free_ordering(&arb->OrderingList);
    arb_free_ordering(&arb->ReservedList);
    arb->InUse = FALSE;
    arb->Signature = 0;
}

WASM_EXPORT ULONG arb_get_signature(int32_t arb_id) {
    return valid_arb(arb_id) ? g_instances[arb_id].Signature : 0;
}

WASM_EXPORT ULONG arb_get_resource_type(int32_t arb_id) {
    return valid_arb(arb_id) ? (ULONG)g_instances[arb_id].ResourceType : 0;
}

WASM_EXPORT ULONG arb_in_transaction(int32_t arb_id) {
    return valid_arb(arb_id) ? (ULONG)g_instances[arb_id].TransactionInProgress : 0;
}

WASM_EXPORT int32_t arb_get_active_list(int32_t arb_id) {
    return valid_arb(arb_id) ? g_instances[arb_id].AllocationListId : -1;
}

WASM_EXPORT int32_t arb_get_possible_list(int32_t arb_id) {
    return valid_arb(arb_id) ? g_instances[arb_id].PossibleListId : -1;
}

/* Ordering list exports */

WASM_EXPORT NTSTATUS arb_ordering_clear(int32_t arb_id) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    arb_free_ordering(&g_instances[arb_id].OrderingList);
    arb_free_ordering(&g_instances[arb_id].ReservedList);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS arb_ordering_add(int32_t arb_id, ULONGLONG start, ULONGLONG end) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return arb_add_ordering(&g_instances[arb_id].OrderingList, start, end);
}

WASM_EXPORT NTSTATUS arb_ordering_prune(int32_t arb_id, ULONGLONG start, ULONGLONG end) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return arb_prune_ordering(&g_instances[arb_id].OrderingList, start, end);
}

WASM_EXPORT NTSTATUS arb_reserved_add(int32_t arb_id, ULONGLONG start, ULONGLONG end) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    NTSTATUS st = arb_add_ordering(&g_instances[arb_id].ReservedList, start, end);
    if (!NT_SUCCESS(st)) {
        return st;
    }
    return arb_prune_ordering(&g_instances[arb_id].OrderingList, start, end);
}

WASM_EXPORT ULONG arb_ordering_count(int32_t arb_id) {
    return valid_arb(arb_id) ? (ULONG)g_instances[arb_id].OrderingList.Count : 0;
}

WASM_EXPORT ULONGLONG arb_ordering_get_start(int32_t arb_id, ULONG index) {
    if (!valid_arb(arb_id) || index >= g_instances[arb_id].OrderingList.Count) {
        return 0;
    }
    return g_instances[arb_id].OrderingList.Orderings[index].Start;
}

WASM_EXPORT ULONGLONG arb_ordering_get_end(int32_t arb_id, ULONG index) {
    if (!valid_arb(arb_id) || index >= g_instances[arb_id].OrderingList.Count) {
        return 0;
    }
    return g_instances[arb_id].OrderingList.Orderings[index].End;
}

/* Arbitration request builder and action exports */

WASM_EXPORT void arb_req_begin(void) {
    g_req_count = 0;
    g_req_desc_count = 0;
}

WASM_EXPORT int32_t arb_req_add_entry(ULONG owner, ULONG driver_group_id, ULONG request_source) {
    if (g_req_count >= ARB_MAX_REQUESTS) {
        return -1;
    }
    int32_t idx = (int32_t)g_req_count++;
    ARB_LIST_ENTRY *e = &g_req_entries[idx];
    zero_bytes(e, sizeof(ARB_LIST_ENTRY));
    e->PhysicalDeviceObject = owner;
    e->DriverGroupId = driver_group_id;
    e->RequestSource = request_source;
    e->FirstAltIndex = g_req_desc_count;
    e->Result = ArbiterResultUndefined;
    e->SelectedAltIndex = -1;
    return idx;
}

WASM_EXPORT NTSTATUS arb_req_add_alt(
    int32_t entry_idx,
    ULONGLONG minimum,
    ULONGLONG maximum,
    ULONG length,
    ULONG alignment,
    ULONGLONG boundary,
    BYTE option,
    BYTE share_disposition
) {
    if (entry_idx < 0 || (ULONG)entry_idx >= g_req_count) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_req_desc_count >= ARB_MAX_TOTAL_ALTS) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    ARB_LIST_ENTRY *e = &g_req_entries[entry_idx];
    ARB_DESCRIPTOR *d = &g_req_descs[g_req_desc_count++];
    d->Minimum = minimum;
    d->Maximum = maximum;
    d->Boundary = boundary;
    d->Length = length;
    d->Alignment = alignment == 0 ? 1 : alignment;
    d->Option = option;
    d->ShareDisposition = share_disposition;
    d->Type = 0;
    d->Reserved = 0;
    e->AlternativeCount++;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS arb_handler(int32_t arb_id, ULONG action) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    ARB_INSTANCE *arb = &g_instances[arb_id];
    switch (action) {
    case ArbiterActionTestAllocation:
        return arb_test_allocation(arb);
    case ArbiterActionRetestAllocation:
        return arb_retest_allocation(arb);
    case ArbiterActionCommitAllocation:
        return arb_commit_allocation(arb);
    case ArbiterActionRollbackAllocation:
        return arb_rollback_allocation(arb);
    case ArbiterActionBootAllocation:
        return arb_boot_allocation(arb);
    case ArbiterActionQueryArbitrate:
    case ArbiterActionQueryAllocatedResources:
    case ArbiterActionWriteReservedResources:
    case ArbiterActionAddReserved:
        return STATUS_NOT_IMPLEMENTED;
    default:
        return STATUS_INVALID_PARAMETER;
    }
}

WASM_EXPORT NTSTATUS arb_test_alloc(int32_t arb_id) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return arb_test_allocation(&g_instances[arb_id]);
}

WASM_EXPORT NTSTATUS arb_retest_alloc(int32_t arb_id) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return arb_retest_allocation(&g_instances[arb_id]);
}

WASM_EXPORT NTSTATUS arb_commit_alloc(int32_t arb_id) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return arb_commit_allocation(&g_instances[arb_id]);
}

WASM_EXPORT NTSTATUS arb_rollback_alloc(int32_t arb_id) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return arb_rollback_allocation(&g_instances[arb_id]);
}

WASM_EXPORT NTSTATUS arb_boot_alloc(int32_t arb_id) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return arb_boot_allocation(&g_instances[arb_id]);
}

WASM_EXPORT ULONGLONG arb_req_assigned_start(int32_t entry_idx) {
    if (entry_idx < 0 || (ULONG)entry_idx >= g_req_count) {
        return 0;
    }
    return g_req_entries[entry_idx].AssignedStart;
}

WASM_EXPORT ULONGLONG arb_req_assigned_end(int32_t entry_idx) {
    if (entry_idx < 0 || (ULONG)entry_idx >= g_req_count) {
        return 0;
    }
    return g_req_entries[entry_idx].AssignedEnd;
}

WASM_EXPORT int32_t arb_req_result(int32_t entry_idx) {
    if (entry_idx < 0 || (ULONG)entry_idx >= g_req_count) {
        return ArbiterResultUndefined;
    }
    return g_req_entries[entry_idx].Result;
}

WASM_EXPORT int32_t arb_req_selected_alt(int32_t entry_idx) {
    if (entry_idx < 0 || (ULONG)entry_idx >= g_req_count) {
        return -1;
    }
    return g_req_entries[entry_idx].SelectedAltIndex;
}

/* Conflict query exports */

WASM_EXPORT NTSTATUS arb_query_conflict(
    int32_t arb_id,
    ULONG owner,
    ULONGLONG min_val,
    ULONGLONG max_val,
    ULONG length,
    ULONG alignment,
    ULONGLONG boundary,
    BYTE share_disposition
) {
    if (!valid_arb(arb_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    return arb_query_conflict_impl(&g_instances[arb_id], owner, min_val, max_val,
                                   length, alignment, boundary, share_disposition);
}

WASM_EXPORT ULONG arb_conflict_count(void) {
    return g_conflict_count;
}

WASM_EXPORT ULONG arb_conflict_owner(ULONG index) {
    return index < g_conflict_count ? g_conflicts[index].OwningObject : 0;
}

WASM_EXPORT ULONGLONG arb_conflict_start(ULONG index) {
    return index < g_conflict_count ? g_conflicts[index].Start : 0;
}

WASM_EXPORT ULONGLONG arb_conflict_end(ULONG index) {
    return index < g_conflict_count ? g_conflicts[index].End : 0;
}
