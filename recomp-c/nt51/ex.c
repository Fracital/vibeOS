/*
 * NT 5.1 (Windows XP) Executive Core (base/ntos/ex)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/ex/pool.c:      POOL_HEADER prev/block size tracking, tag
 *                               tracking table, block splitting on alloc,
 *                               bidirectional coalescing on free, quota stats
 *   - base/ntos/inc/pool.h:     POOL_SMALLEST_BLOCK (8), POOL_BLOCK_SHIFT (3),
 *                               BASE_POOL_TYPE_MASK, PoolType+1 encoding
 *   - base/ntos/ex/lookasid.c:  NPAGED_LOOKASIDE_LIST init/alloc/free/delete,
 *                               MINIMUM_LOOKASIDE_DEPTH (4),
 *                               MINIMUM_ALLOCATION_THRESHOLD (25),
 *                               ExpComputeLookasideDepth dynamic adjustment
 *   - base/ntos/ex/resource.c:  ERESOURCE shared/exclusive acquire/release,
 *                               recursive owner entries, convert exclusive to
 *                               shared, waiter and contention tracking
 *   - base/ntos/ex/handle.c:    Multi-level EX_HANDLE_TABLE (low/mid/high),
 *                               TableCode level bits (LEVEL_CODE_MASK = 3),
 *                               HANDLE_VALUE_INC (4), create/lookup/destroy/
 *                               exchange/free-list reuse
 *   - base/ntos/ex/luid.c:      ExpLuid starting at {1001, 0}, monotonic
 *                               64-bit increment
 *   - base/ntos/ex/uuid.c:      ExUuidCreate DCE v1 UUID generator with
 *                               1582-to-1601 epoch offset, cached range,
 *                               sequence number, node ID seed
 *   - base/ntos/inc/ex.h:       POOL_TYPE, HANDLE_VALUE_INC,
 *                               ResourceOwnedExclusive (0x80)
 *   - public/sdk/inc/ntstatus.h: NTSTATUS values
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
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef uint64_t ULONGLONG;
typedef int64_t  LONGLONG;
typedef int32_t  NTSTATUS;
typedef uint32_t HANDLE;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_NO_MEMORY              ((NTSTATUS)0xC0000017)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_NOT_FOUND              ((NTSTATUS)0xC0000225)
#define STATUS_RETRY                  ((NTSTATUS)0xC000022D)
#define STATUS_RESOURCE_NOT_OWNED     ((NTSTATUS)0xC0000264)
#define RPC_NT_UUID_LOCAL_ONLY        ((NTSTATUS)0x40020056)

/* ---- Freestanding memory helpers ---- */

static void ex_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static void ex_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

/* =========================================================================
 * 1. Pool Tag Allocator (base/ntos/ex/pool.c, base/ntos/inc/pool.h)
 * ========================================================================= */

#define POOL_BLOCK_SHIFT      3u
#define POOL_SMALLEST_BLOCK   (1u << POOL_BLOCK_SHIFT) /* 8 bytes */
#define BASE_POOL_TYPE_MASK   1u
#define NonPagedPool          0u
#define PagedPool             1u

#define EX_POOL_ARENA_SIZE    (256u * 1024u) /* 256 KiB */
#define EX_POOL_ARENA_BLOCKS  (EX_POOL_ARENA_SIZE / POOL_SMALLEST_BLOCK) /* 32768 */
#define EX_POOL_TAG_TABLE_MAX 64u

/*
 * 16-byte pool block header (8-byte aligned).
 * PreviousSize and BlockSize are expressed in units of POOL_SMALLEST_BLOCK (8 bytes),
 * allowing 16-bit fields to span the full 256 KiB arena (32768 blocks).
 * PoolType is 0 when free and (BasePoolType + 1) when allocated, matching NT 5.1.
 */
typedef struct _EX_POOL_HEADER {
    USHORT PreviousSize;
    USHORT BlockSize;
    BYTE   PoolType;
    BYTE   PoolIndex;
    USHORT PoolTagHash;
    ULONG  PoolTag;
    ULONG  Reserved;
} EX_POOL_HEADER;

#define EX_POOL_OVERHEAD      ((ULONG)sizeof(EX_POOL_HEADER)) /* 16 bytes */
#define EX_POOL_HEADER_BLOCKS (EX_POOL_OVERHEAD / POOL_SMALLEST_BLOCK) /* 2 */

typedef struct _EX_POOL_TRACKER_ENTRY {
    ULONG Key;
    ULONG NonPagedAllocs;
    ULONG NonPagedFrees;
    ULONG NonPagedBytes;
    ULONG PagedAllocs;
    ULONG PagedFrees;
    ULONG PagedBytes;
    BYTE  Used;
    BYTE  Pad[3];
} EX_POOL_TRACKER_ENTRY;

typedef struct _EX_POOL_STATE {
    BOOLEAN Initialized;
    BYTE    Pad[3];
    ULONG   RunningAllocs;
    ULONG   RunningDeAllocs;
    ULONG   TotalBytesAllocated;
    ULONG   PeakBytesAllocated;
    ULONG   FreeBytes;
    ULONG   BlockCount;
    ULONG   FreeBlockCount;
    ULONG   SplitCount;
    ULONG   CoalesceCount;
    ULONG   TagCount;
    EX_POOL_TRACKER_ENTRY Tags[EX_POOL_TAG_TABLE_MAX];
} EX_POOL_STATE;

static _Alignas(8) BYTE g_pool_arena[EX_POOL_ARENA_SIZE];
static EX_POOL_STATE g_pool_state;

static USHORT ex_compute_tag_hash(ULONG tag) {
    ULONG h = (tag ^ (tag >> 16)) * 2654435761u;
    return (USHORT)((h >> 16) & 0xFFFFu);
}

static EX_POOL_TRACKER_ENTRY *ex_find_or_create_tag(ULONG tag, BOOLEAN create) {
    ULONG start = ex_compute_tag_hash(tag) % EX_POOL_TAG_TABLE_MAX;
    ULONG i;
    for (i = 0; i < EX_POOL_TAG_TABLE_MAX; i++) {
        ULONG idx = (start + i) % EX_POOL_TAG_TABLE_MAX;
        EX_POOL_TRACKER_ENTRY *e = &g_pool_state.Tags[idx];
        if (e->Used && e->Key == tag) {
            return e;
        }
        if (!e->Used) {
            if (!create) {
                return NULL;
            }
            e->Key = tag;
            e->NonPagedAllocs = 0u;
            e->NonPagedFrees = 0u;
            e->NonPagedBytes = 0u;
            e->PagedAllocs = 0u;
            e->PagedFrees = 0u;
            e->PagedBytes = 0u;
            e->Used = 1u;
            g_pool_state.TagCount += 1u;
            return e;
        }
    }
    return NULL;
}

static EX_POOL_HEADER *ex_block_at(ULONG offset_bytes) {
    return (EX_POOL_HEADER *)(g_pool_arena + offset_bytes);
}

static void ex_pool_init_internal(void) {
    EX_POOL_HEADER *initial;
    ex_zero(&g_pool_state, sizeof(g_pool_state));
    ex_zero(g_pool_arena, sizeof(g_pool_arena));

    initial = ex_block_at(0u);
    initial->PreviousSize = 0u;
    initial->BlockSize = (USHORT)EX_POOL_ARENA_BLOCKS;
    initial->PoolType = 0u; /* free */
    initial->PoolIndex = 0u;
    initial->PoolTagHash = 0u;
    initial->PoolTag = 0x65657246u; /* 'Free' */
    initial->Reserved = 0u;

    g_pool_state.Initialized = TRUE;
    g_pool_state.FreeBytes = EX_POOL_ARENA_SIZE - EX_POOL_OVERHEAD;
    g_pool_state.BlockCount = 1u;
    g_pool_state.FreeBlockCount = 1u;
}

static void ex_ensure_pool_init(void) {
    if (!g_pool_state.Initialized) {
        ex_pool_init_internal();
    }
}

static void *ex_pool_alloc_internal(ULONG pool_type, ULONG num_bytes, ULONG tag) {
    ULONG total_bytes;
    ULONG needed_blocks;
    ULONG offset = 0u;
    ULONG base_type;

    ex_ensure_pool_init();

    if (num_bytes == 0u) {
        num_bytes = 1u;
    }
    if (num_bytes > EX_POOL_ARENA_SIZE - EX_POOL_OVERHEAD) {
        return NULL;
    }

    /* Round payload + header up to POOL_SMALLEST_BLOCK (8 bytes). */
    total_bytes = EX_POOL_OVERHEAD + ((num_bytes + (POOL_SMALLEST_BLOCK - 1u)) & ~(POOL_SMALLEST_BLOCK - 1u));
    needed_blocks = total_bytes >> POOL_BLOCK_SHIFT;
    if (needed_blocks < EX_POOL_HEADER_BLOCKS + 1u) {
        needed_blocks = EX_POOL_HEADER_BLOCKS + 1u;
    }
    if (needed_blocks > EX_POOL_ARENA_BLOCKS) {
        return NULL;
    }

    if (tag == 0u) {
        tag = 0x656E6F4Eu; /* 'None' */
    }
    base_type = pool_type & BASE_POOL_TYPE_MASK;

    while (offset < EX_POOL_ARENA_SIZE) {
        EX_POOL_HEADER *hdr = ex_block_at(offset);
        ULONG block_bytes = ((ULONG)hdr->BlockSize) << POOL_BLOCK_SHIFT;
        if (hdr->BlockSize == 0u || offset + block_bytes > EX_POOL_ARENA_SIZE) {
            return NULL;
        }

        if (hdr->PoolType == 0u && hdr->BlockSize >= needed_blocks) {
            ULONG remaining_blocks = (ULONG)hdr->BlockSize - needed_blocks;
            ULONG payload_bytes;

            /* Split block if remainder can hold a header + at least 1 block (24 bytes). */
            if (remaining_blocks >= EX_POOL_HEADER_BLOCKS + 1u) {
                ULONG next_offset = offset + (needed_blocks << POOL_BLOCK_SHIFT);
                EX_POOL_HEADER *split = ex_block_at(next_offset);
                ULONG after_offset;

                split->PreviousSize = (USHORT)needed_blocks;
                split->BlockSize = (USHORT)remaining_blocks;
                split->PoolType = 0u;
                split->PoolIndex = 0u;
                split->PoolTagHash = 0u;
                split->PoolTag = 0x65657246u; /* 'Free' */
                split->Reserved = 0u;

                after_offset = next_offset + (remaining_blocks << POOL_BLOCK_SHIFT);
                if (after_offset < EX_POOL_ARENA_SIZE) {
                    EX_POOL_HEADER *after = ex_block_at(after_offset);
                    after->PreviousSize = (USHORT)remaining_blocks;
                }

                hdr->BlockSize = (USHORT)needed_blocks;
                g_pool_state.BlockCount += 1u;
                g_pool_state.SplitCount += 1u;
                /* Free overhead grows by EX_POOL_OVERHEAD due to split header. */
                if (g_pool_state.FreeBytes >= EX_POOL_OVERHEAD) {
                    g_pool_state.FreeBytes -= EX_POOL_OVERHEAD;
                }
            } else {
                /* Entire free block consumed. */
                if (g_pool_state.FreeBlockCount > 0u) {
                    g_pool_state.FreeBlockCount -= 1u;
                }
            }

            hdr->PoolType = (BYTE)(base_type + 1u);
            hdr->PoolIndex = 0u;
            hdr->PoolTag = tag;
            hdr->PoolTagHash = ex_compute_tag_hash(tag);

            payload_bytes = (((ULONG)hdr->BlockSize) << POOL_BLOCK_SHIFT) - EX_POOL_OVERHEAD;
            g_pool_state.RunningAllocs += 1u;
            g_pool_state.TotalBytesAllocated += payload_bytes;
            if (g_pool_state.TotalBytesAllocated > g_pool_state.PeakBytesAllocated) {
                g_pool_state.PeakBytesAllocated = g_pool_state.TotalBytesAllocated;
            }
            if (g_pool_state.FreeBytes >= payload_bytes) {
                g_pool_state.FreeBytes -= payload_bytes;
            } else {
                g_pool_state.FreeBytes = 0u;
            }

            {
                EX_POOL_TRACKER_ENTRY *te = ex_find_or_create_tag(tag, TRUE);
                if (te != NULL) {
                    if (base_type == PagedPool) {
                        te->PagedAllocs += 1u;
                        te->PagedBytes += payload_bytes;
                    } else {
                        te->NonPagedAllocs += 1u;
                        te->NonPagedBytes += payload_bytes;
                    }
                }
            }

            return (void *)(g_pool_arena + offset + EX_POOL_OVERHEAD);
        }

        offset += block_bytes;
    }

    return NULL;
}

static NTSTATUS ex_pool_free_internal(void *ptr, ULONG tag) {
    ULONG base_addr = (ULONG)(uintptr_t)g_pool_arena;
    ULONG addr = (ULONG)(uintptr_t)ptr;
    ULONG header_offset;
    EX_POOL_HEADER *hdr;
    ULONG block_bytes;
    ULONG payload_bytes;
    ULONG base_type;
    ULONG saved_tag;
    ULONG next_offset;

    ex_ensure_pool_init();

    if (ptr == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (addr < base_addr + EX_POOL_OVERHEAD || addr >= base_addr + EX_POOL_ARENA_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }

    header_offset = (addr - base_addr) - EX_POOL_OVERHEAD;
    if ((header_offset & (POOL_SMALLEST_BLOCK - 1u)) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    hdr = ex_block_at(header_offset);
    if (hdr->PoolType == 0u || hdr->BlockSize == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    block_bytes = ((ULONG)hdr->BlockSize) << POOL_BLOCK_SHIFT;
    if (header_offset + block_bytes > EX_POOL_ARENA_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }

    saved_tag = hdr->PoolTag;
    if (tag != 0u && saved_tag != tag) {
        return STATUS_INVALID_PARAMETER;
    }

    base_type = ((ULONG)hdr->PoolType - 1u) & BASE_POOL_TYPE_MASK;
    payload_bytes = block_bytes - EX_POOL_OVERHEAD;

    hdr->PoolType = 0u;
    hdr->PoolTag = 0x65657246u; /* 'Free' */
    hdr->PoolTagHash = 0u;

    g_pool_state.RunningDeAllocs += 1u;
    if (g_pool_state.TotalBytesAllocated >= payload_bytes) {
        g_pool_state.TotalBytesAllocated -= payload_bytes;
    } else {
        g_pool_state.TotalBytesAllocated = 0u;
    }
    g_pool_state.FreeBytes += payload_bytes;
    g_pool_state.FreeBlockCount += 1u;

    {
        EX_POOL_TRACKER_ENTRY *te = ex_find_or_create_tag(saved_tag, FALSE);
        if (te != NULL) {
            if (base_type == PagedPool) {
                te->PagedFrees += 1u;
                if (te->PagedBytes >= payload_bytes) {
                    te->PagedBytes -= payload_bytes;
                } else {
                    te->PagedBytes = 0u;
                }
            } else {
                te->NonPagedFrees += 1u;
                if (te->NonPagedBytes >= payload_bytes) {
                    te->NonPagedBytes -= payload_bytes;
                } else {
                    te->NonPagedBytes = 0u;
                }
            }
        }
    }

    /* Coalesce forward with next block if free. */
    next_offset = header_offset + block_bytes;
    if (next_offset < EX_POOL_ARENA_SIZE) {
        EX_POOL_HEADER *next = ex_block_at(next_offset);
        if (next->PoolType == 0u && next->BlockSize > 0u) {
            ULONG next_bytes = ((ULONG)next->BlockSize) << POOL_BLOCK_SHIFT;
            ULONG after_offset = next_offset + next_bytes;
            hdr->BlockSize = (USHORT)(hdr->BlockSize + next->BlockSize);
            if (after_offset < EX_POOL_ARENA_SIZE) {
                EX_POOL_HEADER *after = ex_block_at(after_offset);
                after->PreviousSize = hdr->BlockSize;
            }
            if (g_pool_state.BlockCount > 1u) {
                g_pool_state.BlockCount -= 1u;
            }
            if (g_pool_state.FreeBlockCount > 1u) {
                g_pool_state.FreeBlockCount -= 1u;
            }
            g_pool_state.FreeBytes += EX_POOL_OVERHEAD;
            g_pool_state.CoalesceCount += 1u;
        }
    }

    /* Coalesce backward with previous block if free. */
    if (hdr->PreviousSize > 0u) {
        ULONG prev_bytes = ((ULONG)hdr->PreviousSize) << POOL_BLOCK_SHIFT;
        if (prev_bytes <= header_offset) {
            ULONG prev_offset = header_offset - prev_bytes;
            EX_POOL_HEADER *prev = ex_block_at(prev_offset);
            if (prev->PoolType == 0u && prev->BlockSize == hdr->PreviousSize) {
                ULONG after_offset;
                prev->BlockSize = (USHORT)(prev->BlockSize + hdr->BlockSize);
                after_offset = prev_offset + (((ULONG)prev->BlockSize) << POOL_BLOCK_SHIFT);
                if (after_offset < EX_POOL_ARENA_SIZE) {
                    EX_POOL_HEADER *after = ex_block_at(after_offset);
                    after->PreviousSize = prev->BlockSize;
                }
                if (g_pool_state.BlockCount > 1u) {
                    g_pool_state.BlockCount -= 1u;
                }
                if (g_pool_state.FreeBlockCount > 1u) {
                    g_pool_state.FreeBlockCount -= 1u;
                }
                g_pool_state.FreeBytes += EX_POOL_OVERHEAD;
                g_pool_state.CoalesceCount += 1u;
            }
        }
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT void ExInitializePool(void) {
    ex_pool_init_internal();
}

WASM_EXPORT void *ExAllocatePoolWithTag(ULONG PoolType, ULONG NumberOfBytes, ULONG Tag) {
    return ex_pool_alloc_internal(PoolType, NumberOfBytes, Tag);
}

WASM_EXPORT NTSTATUS ExFreePoolWithTag(void *P, ULONG Tag) {
    return ex_pool_free_internal(P, Tag);
}

WASM_EXPORT NTSTATUS ExFreePool(void *P) {
    return ex_pool_free_internal(P, 0u);
}

WASM_EXPORT ULONG ExQueryPoolBlockSize(void *P) {
    ULONG base_addr = (ULONG)(uintptr_t)g_pool_arena;
    ULONG addr = (ULONG)(uintptr_t)P;
    EX_POOL_HEADER *hdr;
    if (P == NULL || addr < base_addr + EX_POOL_OVERHEAD || addr >= base_addr + EX_POOL_ARENA_SIZE) {
        return 0u;
    }
    hdr = ex_block_at((addr - base_addr) - EX_POOL_OVERHEAD);
    if (hdr->PoolType == 0u || hdr->BlockSize < EX_POOL_HEADER_BLOCKS) {
        return 0u;
    }
    return (((ULONG)hdr->BlockSize) << POOL_BLOCK_SHIFT) - EX_POOL_OVERHEAD;
}

WASM_EXPORT ULONG ExQueryPoolBlockTag(void *P) {
    ULONG base_addr = (ULONG)(uintptr_t)g_pool_arena;
    ULONG addr = (ULONG)(uintptr_t)P;
    EX_POOL_HEADER *hdr;
    if (P == NULL || addr < base_addr + EX_POOL_OVERHEAD || addr >= base_addr + EX_POOL_ARENA_SIZE) {
        return 0u;
    }
    hdr = ex_block_at((addr - base_addr) - EX_POOL_OVERHEAD);
    if (hdr->PoolType == 0u) {
        return 0u;
    }
    return hdr->PoolTag;
}

/*
 * StatId:
 *   0 = RunningAllocs
 *   1 = RunningDeAllocs
 *   2 = TotalBytesAllocated (live used payload bytes)
 *   3 = PeakBytesAllocated
 *   4 = FreeBytes
 *   5 = BlockCount
 *   6 = FreeBlockCount
 *   7 = SplitCount
 *   8 = CoalesceCount
 *   9 = ArenaSize
 *  10 = TagCount
 */
WASM_EXPORT ULONG ExQueryPoolStats(ULONG StatId) {
    ex_ensure_pool_init();
    switch (StatId) {
    case 0u:  return g_pool_state.RunningAllocs;
    case 1u:  return g_pool_state.RunningDeAllocs;
    case 2u:  return g_pool_state.TotalBytesAllocated;
    case 3u:  return g_pool_state.PeakBytesAllocated;
    case 4u:  return g_pool_state.FreeBytes;
    case 5u:  return g_pool_state.BlockCount;
    case 6u:  return g_pool_state.FreeBlockCount;
    case 7u:  return g_pool_state.SplitCount;
    case 8u:  return g_pool_state.CoalesceCount;
    case 9u:  return EX_POOL_ARENA_SIZE;
    case 10u: return g_pool_state.TagCount;
    default:  return 0u;
    }
}

/*
 * Field:
 *   0 = NonPagedAllocs
 *   1 = NonPagedFrees
 *   2 = NonPagedBytes
 *   3 = PagedAllocs
 *   4 = PagedFrees
 *   5 = PagedBytes
 */
WASM_EXPORT ULONG ExQueryPoolTagUsage(ULONG Tag, ULONG Field) {
    EX_POOL_TRACKER_ENTRY *e;
    ex_ensure_pool_init();
    e = ex_find_or_create_tag(Tag, FALSE);
    if (e == NULL) {
        return 0u;
    }
    switch (Field) {
    case 0u: return e->NonPagedAllocs;
    case 1u: return e->NonPagedFrees;
    case 2u: return e->NonPagedBytes;
    case 3u: return e->PagedAllocs;
    case 4u: return e->PagedFrees;
    case 5u: return e->PagedBytes;
    default: return 0u;
    }
}

/* =========================================================================
 * 2. Lookaside Lists (base/ntos/ex/lookasid.c)
 * ========================================================================= */

#define MINIMUM_LOOKASIDE_DEPTH      4u
#define MINIMUM_ALLOCATION_THRESHOLD 25u
#define EX_MAX_LOOKASIDE_LISTS       16u

typedef struct _EX_SLIST_ENTRY {
    struct _EX_SLIST_ENTRY *Next;
} EX_SLIST_ENTRY;

typedef struct _EX_NPAGED_LOOKASIDE_LIST {
    EX_SLIST_ENTRY *ListHead;
    USHORT Depth;
    USHORT MaximumDepth;
    USHORT CurrentDepth;
    BYTE   Active;
    BYTE   Pad;
    ULONG  PoolType;
    ULONG  Size;
    ULONG  Tag;
    ULONG  TotalAllocates;
    ULONG  AllocateMisses;
    ULONG  TotalFrees;
    ULONG  FreeMisses;
    ULONG  LastTotalAllocates;
    ULONG  LastAllocateMisses;
} EX_NPAGED_LOOKASIDE_LIST;

static EX_NPAGED_LOOKASIDE_LIST g_lookasides[EX_MAX_LOOKASIDE_LISTS];

/* Port of ExpComputeLookasideDepth from base/ntos/ex/lookasid.c */
static void ex_compute_lookaside_depth(EX_NPAGED_LOOKASIDE_LIST *la, ULONG misses, ULONG scan_period) {
    ULONG allocates = la->TotalAllocates - la->LastTotalAllocates;
    USHORT max_depth = la->MaximumDepth;
    LONG target = (LONG)la->Depth;

    la->LastTotalAllocates = la->TotalAllocates;

    if (allocates < (scan_period * MINIMUM_ALLOCATION_THRESHOLD)) {
        target -= 10;
        if (target < (LONG)MINIMUM_LOOKASIDE_DEPTH) {
            target = (LONG)MINIMUM_LOOKASIDE_DEPTH;
        }
    } else {
        ULONG ratio = (misses * 1000u) / allocates;
        if (ratio < 5u) {
            target -= 1;
            if (target < (LONG)MINIMUM_LOOKASIDE_DEPTH) {
                target = (LONG)MINIMUM_LOOKASIDE_DEPTH;
            }
        } else {
            ULONG delta = ((ratio * (ULONG)(max_depth - (USHORT)target)) / (1000u * 2u)) + 5u;
            if (delta > 30u) {
                delta = 30u;
            }
            target += (LONG)delta;
            if (target > (LONG)max_depth) {
                target = (LONG)max_depth;
            }
        }
    }

    la->Depth = (USHORT)target;
}

static EX_NPAGED_LOOKASIDE_LIST *ex_validate_lookaside(void *ptr) {
    ULONG i;
    for (i = 0; i < EX_MAX_LOOKASIDE_LISTS; i++) {
        if ((void *)&g_lookasides[i] == ptr && g_lookasides[i].Active) {
            return &g_lookasides[i];
        }
    }
    return NULL;
}

WASM_EXPORT void *ExInitializeNPagedLookasideList(ULONG PoolType, ULONG Size, ULONG Tag, USHORT Depth) {
    ULONG i;
    if (Size < sizeof(EX_SLIST_ENTRY)) {
        Size = sizeof(EX_SLIST_ENTRY);
    }
    if (Depth == 0u) {
        Depth = (USHORT)MINIMUM_LOOKASIDE_DEPTH;
    }

    for (i = 0; i < EX_MAX_LOOKASIDE_LISTS; i++) {
        if (!g_lookasides[i].Active) {
            EX_NPAGED_LOOKASIDE_LIST *la = &g_lookasides[i];
            ex_zero(la, sizeof(*la));
            la->ListHead = NULL;
            la->Depth = Depth;
            la->MaximumDepth = 256u;
            if (Depth > la->MaximumDepth) {
                la->MaximumDepth = Depth;
            }
            la->CurrentDepth = 0u;
            la->Active = 1u;
            la->PoolType = PoolType & BASE_POOL_TYPE_MASK;
            la->Size = Size;
            la->Tag = (Tag != 0u) ? Tag : 0x6B6F6F4Cu; /* 'Look' */
            return (void *)la;
        }
    }
    return NULL;
}

WASM_EXPORT NTSTATUS ExDeleteNPagedLookasideList(void *Lookaside) {
    EX_NPAGED_LOOKASIDE_LIST *la = ex_validate_lookaside(Lookaside);
    EX_SLIST_ENTRY *entry;
    if (la == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    entry = la->ListHead;
    while (entry != NULL) {
        EX_SLIST_ENTRY *next = entry->Next;
        ex_pool_free_internal((void *)entry, la->Tag);
        entry = next;
    }

    la->ListHead = NULL;
    la->CurrentDepth = 0u;
    la->Active = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT void *ExAllocateFromNPagedLookasideList(void *Lookaside) {
    EX_NPAGED_LOOKASIDE_LIST *la = ex_validate_lookaside(Lookaside);
    EX_SLIST_ENTRY *entry;
    if (la == NULL) {
        return NULL;
    }

    la->TotalAllocates += 1u;
    entry = la->ListHead;
    if (entry != NULL) {
        la->ListHead = entry->Next;
        if (la->CurrentDepth > 0u) {
            la->CurrentDepth -= 1u;
        }
        return (void *)entry;
    }

    la->AllocateMisses += 1u;
    return ex_pool_alloc_internal(la->PoolType, la->Size, la->Tag);
}

WASM_EXPORT NTSTATUS ExFreeToNPagedLookasideList(void *Lookaside, void *Entry) {
    EX_NPAGED_LOOKASIDE_LIST *la = ex_validate_lookaside(Lookaside);
    if (la == NULL || Entry == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    la->TotalFrees += 1u;
    if (la->CurrentDepth < la->Depth) {
        EX_SLIST_ENTRY *node = (EX_SLIST_ENTRY *)Entry;
        node->Next = la->ListHead;
        la->ListHead = node;
        la->CurrentDepth += 1u;
        return STATUS_SUCCESS;
    }

    la->FreeMisses += 1u;
    return ex_pool_free_internal(Entry, la->Tag);
}

WASM_EXPORT void ExAdjustLookasideDepth(void) {
    ULONG i;
    for (i = 0; i < EX_MAX_LOOKASIDE_LISTS; i++) {
        if (g_lookasides[i].Active) {
            EX_NPAGED_LOOKASIDE_LIST *la = &g_lookasides[i];
            ULONG misses = la->AllocateMisses - la->LastAllocateMisses;
            la->LastAllocateMisses = la->AllocateMisses;
            ex_compute_lookaside_depth(la, misses, 3u);
        }
    }
}

/*
 * Field:
 *   0 = Depth (target)
 *   1 = MaximumDepth
 *   2 = CurrentDepth
 *   3 = TotalAllocates
 *   4 = AllocateMisses
 *   5 = TotalFrees
 *   6 = FreeMisses
 *   7 = Size
 *   8 = Tag
 */
WASM_EXPORT ULONG ExQueryLookasideStats(void *Lookaside, ULONG Field) {
    EX_NPAGED_LOOKASIDE_LIST *la = ex_validate_lookaside(Lookaside);
    if (la == NULL) {
        return 0u;
    }
    switch (Field) {
    case 0u: return la->Depth;
    case 1u: return la->MaximumDepth;
    case 2u: return la->CurrentDepth;
    case 3u: return la->TotalAllocates;
    case 4u: return la->AllocateMisses;
    case 5u: return la->TotalFrees;
    case 6u: return la->FreeMisses;
    case 7u: return la->Size;
    case 8u: return la->Tag;
    default: return 0u;
    }
}

/* =========================================================================
 * 3. ERESOURCE Reader-Writer Lock (base/ntos/ex/resource.c)
 * ========================================================================= */

#define ResourceOwnedExclusive 0x80u
#define DisablePriorityBoost   0x08u

#define EX_MAX_RESOURCES       32u
#define EX_RESOURCE_MAX_OWNERS 16u

typedef struct _EX_OWNER_ENTRY {
    ULONG OwnerThread;
    LONG  OwnerCount;
} EX_OWNER_ENTRY;

typedef struct _EX_ERESOURCE {
    BYTE           Active;
    BYTE           Flag;
    USHORT         ActiveCount;
    ULONG          NumberOfSharedWaiters;
    ULONG          NumberOfExclusiveWaiters;
    ULONG          ContentionCount;
    EX_OWNER_ENTRY Owners[EX_RESOURCE_MAX_OWNERS];
} EX_ERESOURCE;

static EX_ERESOURCE g_resources[EX_MAX_RESOURCES];

static EX_ERESOURCE *ex_validate_resource(void *ptr) {
    ULONG i;
    for (i = 0; i < EX_MAX_RESOURCES; i++) {
        if ((void *)&g_resources[i] == ptr && g_resources[i].Active) {
            return &g_resources[i];
        }
    }
    return NULL;
}

static EX_OWNER_ENTRY *ex_find_owner(EX_ERESOURCE *res, ULONG thread_id, BOOLEAN create) {
    ULONG i;
    EX_OWNER_ENTRY *free_slot = NULL;
    for (i = 0; i < EX_RESOURCE_MAX_OWNERS; i++) {
        if (res->Owners[i].OwnerThread == thread_id && res->Owners[i].OwnerCount > 0) {
            return &res->Owners[i];
        }
        if (free_slot == NULL && res->Owners[i].OwnerCount == 0) {
            free_slot = &res->Owners[i];
        }
    }
    if (create && free_slot != NULL) {
        free_slot->OwnerThread = thread_id;
        free_slot->OwnerCount = 0;
        return free_slot;
    }
    return NULL;
}

WASM_EXPORT void *ExCreateResource(void) {
    ULONG i;
    for (i = 0; i < EX_MAX_RESOURCES; i++) {
        if (!g_resources[i].Active) {
            ex_zero(&g_resources[i], sizeof(g_resources[i]));
            g_resources[i].Active = 1u;
            return (void *)&g_resources[i];
        }
    }
    return NULL;
}

WASM_EXPORT NTSTATUS ExDeleteResourceLite(void *Resource) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    if (res == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    ex_zero(res, sizeof(*res));
    return STATUS_SUCCESS;
}

WASM_EXPORT BOOLEAN ExAcquireResourceSharedLite(void *Resource, ULONG ThreadId, BYTE Wait) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    EX_OWNER_ENTRY *owner;
    if (res == NULL || ThreadId == 0u) {
        return FALSE;
    }

    /* Free resource: grant shared immediately. */
    if (res->ActiveCount == 0u) {
        owner = ex_find_owner(res, ThreadId, TRUE);
        if (owner == NULL) {
            return FALSE;
        }
        owner->OwnerCount = 1;
        res->ActiveCount = 1u;
        return TRUE;
    }

    /* Already held by this thread (shared or exclusive): recurse. */
    owner = ex_find_owner(res, ThreadId, FALSE);
    if (owner != NULL) {
        owner->OwnerCount += 1;
        return TRUE;
    }

    /* Held exclusively by another thread, or exclusive waiter pending. */
    if ((res->Flag & ResourceOwnedExclusive) != 0u || res->NumberOfExclusiveWaiters != 0u) {
        res->ContentionCount += 1u;
        if (Wait) {
            res->NumberOfSharedWaiters += 1u;
        }
        return FALSE;
    }

    /* Shared acquisition alongside other readers. */
    owner = ex_find_owner(res, ThreadId, TRUE);
    if (owner == NULL) {
        return FALSE;
    }
    owner->OwnerCount = 1;
    res->ActiveCount += 1u;
    return TRUE;
}

WASM_EXPORT BOOLEAN ExAcquireResourceExclusiveLite(void *Resource, ULONG ThreadId, BYTE Wait) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    EX_OWNER_ENTRY *owner;
    if (res == NULL || ThreadId == 0u) {
        return FALSE;
    }

    /* Free resource: grant exclusive immediately. */
    if (res->ActiveCount == 0u) {
        owner = ex_find_owner(res, ThreadId, TRUE);
        if (owner == NULL) {
            return FALSE;
        }
        owner->OwnerCount = 1;
        res->ActiveCount = 1u;
        res->Flag |= ResourceOwnedExclusive;
        return TRUE;
    }

    /* Recursive exclusive acquisition by current exclusive owner. */
    if ((res->Flag & ResourceOwnedExclusive) != 0u) {
        owner = ex_find_owner(res, ThreadId, FALSE);
        if (owner != NULL) {
            owner->OwnerCount += 1;
            return TRUE;
        }
    }

    /* Contended. */
    res->ContentionCount += 1u;
    if (Wait) {
        res->NumberOfExclusiveWaiters += 1u;
    }
    return FALSE;
}

WASM_EXPORT NTSTATUS ExReleaseResourceForThreadLite(void *Resource, ULONG ThreadId) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    EX_OWNER_ENTRY *owner;
    if (res == NULL || ThreadId == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    owner = ex_find_owner(res, ThreadId, FALSE);
    if (owner == NULL) {
        return STATUS_RESOURCE_NOT_OWNED;
    }

    owner->OwnerCount -= 1;
    if (owner->OwnerCount == 0) {
        owner->OwnerThread = 0u;
        if (res->ActiveCount > 0u) {
            res->ActiveCount -= 1u;
        }
        if ((res->Flag & ResourceOwnedExclusive) != 0u) {
            res->Flag &= (BYTE)(~ResourceOwnedExclusive);
        }
        if (res->ActiveCount == 0u) {
            /* Clear waiters on full release in single-threaded cooperative mode. */
            if (res->NumberOfExclusiveWaiters > 0u) {
                res->NumberOfExclusiveWaiters -= 1u;
            } else if (res->NumberOfSharedWaiters > 0u) {
                res->NumberOfSharedWaiters = 0u;
            }
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS ExConvertExclusiveToSharedLite(void *Resource, ULONG ThreadId) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    EX_OWNER_ENTRY *owner;
    if (res == NULL || ThreadId == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((res->Flag & ResourceOwnedExclusive) == 0u) {
        return STATUS_RESOURCE_NOT_OWNED;
    }
    owner = ex_find_owner(res, ThreadId, FALSE);
    if (owner == NULL) {
        return STATUS_RESOURCE_NOT_OWNED;
    }
    res->Flag &= (BYTE)(~ResourceOwnedExclusive);
    res->NumberOfSharedWaiters = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG ExIsResourceAcquiredSharedLite(void *Resource, ULONG ThreadId) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    EX_OWNER_ENTRY *owner;
    if (res == NULL || ThreadId == 0u) {
        return 0u;
    }
    owner = ex_find_owner(res, ThreadId, FALSE);
    return (owner != NULL) ? (ULONG)owner->OwnerCount : 0u;
}

WASM_EXPORT BOOLEAN ExIsResourceAcquiredExclusiveLite(void *Resource, ULONG ThreadId) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    EX_OWNER_ENTRY *owner;
    if (res == NULL || ThreadId == 0u) {
        return FALSE;
    }
    if ((res->Flag & ResourceOwnedExclusive) == 0u) {
        return FALSE;
    }
    owner = ex_find_owner(res, ThreadId, FALSE);
    return (owner != NULL) ? TRUE : FALSE;
}

WASM_EXPORT ULONG ExGetSharedWaiterCount(void *Resource) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    return (res != NULL) ? res->NumberOfSharedWaiters : 0u;
}

WASM_EXPORT ULONG ExGetExclusiveWaiterCount(void *Resource) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    return (res != NULL) ? res->NumberOfExclusiveWaiters : 0u;
}

/*
 * Field:
 *   0 = ActiveCount
 *   1 = Flag
 *   2 = NumberOfSharedWaiters
 *   3 = NumberOfExclusiveWaiters
 *   4 = ContentionCount
 */
WASM_EXPORT ULONG ExQueryResourceStats(void *Resource, ULONG Field) {
    EX_ERESOURCE *res = ex_validate_resource(Resource);
    if (res == NULL) {
        return 0u;
    }
    switch (Field) {
    case 0u: return res->ActiveCount;
    case 1u: return res->Flag;
    case 2u: return res->NumberOfSharedWaiters;
    case 3u: return res->NumberOfExclusiveWaiters;
    case 4u: return res->ContentionCount;
    default: return 0u;
    }
}

/* =========================================================================
 * 4. Multi-level HANDLE_TABLE (base/ntos/ex/handle.c)
 * ========================================================================= */

#define HANDLE_VALUE_INC          4u
#define LEVEL_CODE_MASK           3u
#define EX_HANDLE_TAG_HT          0x62546148u /* 'HaTb' */

#define EX_HANDLE_LOW_COUNT       64u
#define EX_HANDLE_MID_COUNT       8u
#define EX_HANDLE_HIGH_COUNT      4u
#define EX_HANDLE_MAX_CAPACITY    (EX_HANDLE_LOW_COUNT * EX_HANDLE_MID_COUNT * EX_HANDLE_HIGH_COUNT) /* 2048 */
#define EX_MAX_HANDLE_TABLES      8u

typedef struct _EX_HANDLE_TABLE_ENTRY {
    ULONG Object;
    ULONG GrantedAccess;
    LONG  NextFreeTableEntry;
} EX_HANDLE_TABLE_ENTRY;

typedef struct _EX_HANDLE_TABLE {
    ULONG  TableCode;            /* Pointer | level (0, 1, or 2) */
    ULONG  QuotaProcess;
    LONG   FirstFree;            /* Index of first free handle slot, or -1 */
    ULONG  NextHandleNeedingPool;
    ULONG  HandleCount;
    ULONG  LowTablesAllocated;
    ULONG  MidTablesAllocated;
    BYTE   Active;
    BYTE   Pad[3];
} EX_HANDLE_TABLE;

static EX_HANDLE_TABLE g_handle_tables[EX_MAX_HANDLE_TABLES];

static EX_HANDLE_TABLE *ex_validate_handle_table(void *ptr) {
    ULONG i;
    for (i = 0; i < EX_MAX_HANDLE_TABLES; i++) {
        if ((void *)&g_handle_tables[i] == ptr && g_handle_tables[i].Active) {
            return &g_handle_tables[i];
        }
    }
    return NULL;
}

static EX_HANDLE_TABLE_ENTRY *ex_alloc_low_table(EX_HANDLE_TABLE *ht) {
    ULONG bytes = EX_HANDLE_LOW_COUNT * (ULONG)sizeof(EX_HANDLE_TABLE_ENTRY);
    EX_HANDLE_TABLE_ENTRY *low = (EX_HANDLE_TABLE_ENTRY *)ex_pool_alloc_internal(PagedPool, bytes, EX_HANDLE_TAG_HT);
    if (low != NULL) {
        ex_zero(low, bytes);
        ht->LowTablesAllocated += 1u;
    }
    return low;
}

static EX_HANDLE_TABLE_ENTRY **ex_alloc_mid_table(EX_HANDLE_TABLE *ht) {
    ULONG bytes = EX_HANDLE_MID_COUNT * (ULONG)sizeof(EX_HANDLE_TABLE_ENTRY *);
    EX_HANDLE_TABLE_ENTRY **mid = (EX_HANDLE_TABLE_ENTRY **)ex_pool_alloc_internal(PagedPool, bytes, EX_HANDLE_TAG_HT);
    if (mid != NULL) {
        ex_zero(mid, bytes);
        ht->MidTablesAllocated += 1u;
    }
    return mid;
}

static EX_HANDLE_TABLE_ENTRY *ex_lookup_entry_by_index(EX_HANDLE_TABLE *ht, ULONG idx) {
    ULONG level = ht->TableCode & LEVEL_CODE_MASK;
    ULONG base = ht->TableCode & ~LEVEL_CODE_MASK;
    if (base == 0u || idx >= ht->NextHandleNeedingPool) {
        return NULL;
    }

    if (level == 0u) {
        EX_HANDLE_TABLE_ENTRY *low = (EX_HANDLE_TABLE_ENTRY *)(uintptr_t)base;
        return (idx < EX_HANDLE_LOW_COUNT) ? &low[idx] : NULL;
    }
    if (level == 1u) {
        EX_HANDLE_TABLE_ENTRY **mid = (EX_HANDLE_TABLE_ENTRY **)(uintptr_t)base;
        ULONG m = idx / EX_HANDLE_LOW_COUNT;
        ULONG l = idx % EX_HANDLE_LOW_COUNT;
        if (m >= EX_HANDLE_MID_COUNT || mid[m] == NULL) {
            return NULL;
        }
        return &mid[m][l];
    }
    if (level == 2u) {
        EX_HANDLE_TABLE_ENTRY ***high = (EX_HANDLE_TABLE_ENTRY ***)(uintptr_t)base;
        ULONG per_mid = EX_HANDLE_MID_COUNT * EX_HANDLE_LOW_COUNT;
        ULONG h = idx / per_mid;
        ULONG rem = idx % per_mid;
        ULONG m = rem / EX_HANDLE_LOW_COUNT;
        ULONG l = rem % EX_HANDLE_LOW_COUNT;
        if (h >= EX_HANDLE_HIGH_COUNT || high[h] == NULL || high[h][m] == NULL) {
            return NULL;
        }
        return &high[h][m][l];
    }
    return NULL;
}

static BOOLEAN ex_expand_handle_table(EX_HANDLE_TABLE *ht) {
    ULONG next = ht->NextHandleNeedingPool;
    ULONG level = ht->TableCode & LEVEL_CODE_MASK;
    ULONG base = ht->TableCode & ~LEVEL_CODE_MASK;
    EX_HANDLE_TABLE_ENTRY *new_low;
    ULONG i;

    if (next >= EX_HANDLE_MAX_CAPACITY) {
        return FALSE;
    }

    new_low = ex_alloc_low_table(ht);
    if (new_low == NULL) {
        return FALSE;
    }

    if (level == 0u) {
        /* Promote level 0 -> level 1. */
        EX_HANDLE_TABLE_ENTRY **mid = ex_alloc_mid_table(ht);
        if (mid == NULL) {
            ex_pool_free_internal(new_low, EX_HANDLE_TAG_HT);
            ht->LowTablesAllocated -= 1u;
            return FALSE;
        }
        mid[0] = (EX_HANDLE_TABLE_ENTRY *)(uintptr_t)base;
        mid[1] = new_low;
        ht->TableCode = ((ULONG)(uintptr_t)mid) | 1u;
    } else if (level == 1u) {
        EX_HANDLE_TABLE_ENTRY **mid = (EX_HANDLE_TABLE_ENTRY **)(uintptr_t)base;
        ULONG m = next / EX_HANDLE_LOW_COUNT;
        if (m < EX_HANDLE_MID_COUNT) {
            mid[m] = new_low;
        } else {
            /* Promote level 1 -> level 2. */
            ULONG hbytes = EX_HANDLE_HIGH_COUNT * (ULONG)sizeof(EX_HANDLE_TABLE_ENTRY **);
            EX_HANDLE_TABLE_ENTRY ***high = (EX_HANDLE_TABLE_ENTRY ***)ex_pool_alloc_internal(PagedPool, hbytes, EX_HANDLE_TAG_HT);
            EX_HANDLE_TABLE_ENTRY **new_mid;
            if (high == NULL) {
                ex_pool_free_internal(new_low, EX_HANDLE_TAG_HT);
                ht->LowTablesAllocated -= 1u;
                return FALSE;
            }
            ex_zero(high, hbytes);
            new_mid = ex_alloc_mid_table(ht);
            if (new_mid == NULL) {
                ex_pool_free_internal(high, EX_HANDLE_TAG_HT);
                ex_pool_free_internal(new_low, EX_HANDLE_TAG_HT);
                ht->LowTablesAllocated -= 1u;
                return FALSE;
            }
            new_mid[0] = new_low;
            high[0] = mid;
            high[1] = new_mid;
            ht->TableCode = ((ULONG)(uintptr_t)high) | 2u;
        }
    } else {
        EX_HANDLE_TABLE_ENTRY ***high = (EX_HANDLE_TABLE_ENTRY ***)(uintptr_t)base;
        ULONG per_mid = EX_HANDLE_MID_COUNT * EX_HANDLE_LOW_COUNT;
        ULONG h = next / per_mid;
        ULONG m = (next % per_mid) / EX_HANDLE_LOW_COUNT;
        if (h >= EX_HANDLE_HIGH_COUNT) {
            ex_pool_free_internal(new_low, EX_HANDLE_TAG_HT);
            ht->LowTablesAllocated -= 1u;
            return FALSE;
        }
        if (high[h] == NULL) {
            EX_HANDLE_TABLE_ENTRY **new_mid = ex_alloc_mid_table(ht);
            if (new_mid == NULL) {
                ex_pool_free_internal(new_low, EX_HANDLE_TAG_HT);
                ht->LowTablesAllocated -= 1u;
                return FALSE;
            }
            high[h] = new_mid;
        }
        high[h][m] = new_low;
    }

    /* Link newly added low-level slots onto FirstFree list (skip index 0 if ever here). */
    for (i = 0; i < EX_HANDLE_LOW_COUNT; i++) {
        ULONG slot = next + i;
        new_low[i].Object = 0u;
        new_low[i].GrantedAccess = 0u;
        new_low[i].NextFreeTableEntry = (i + 1u < EX_HANDLE_LOW_COUNT) ? (LONG)(slot + 1u) : ht->FirstFree;
    }
    ht->FirstFree = (LONG)next;
    ht->NextHandleNeedingPool = next + EX_HANDLE_LOW_COUNT;
    return TRUE;
}

WASM_EXPORT void *ExCreateHandleTable(ULONG QuotaProcess) {
    ULONG i;
    for (i = 0; i < EX_MAX_HANDLE_TABLES; i++) {
        if (!g_handle_tables[i].Active) {
            EX_HANDLE_TABLE *ht = &g_handle_tables[i];
            EX_HANDLE_TABLE_ENTRY *low;
            ULONG j;

            ex_zero(ht, sizeof(*ht));
            low = ex_alloc_low_table(ht);
            if (low == NULL) {
                return NULL;
            }

            /* Slot 0 is reserved so valid handles start at HANDLE_VALUE_INC (4). */
            low[0].Object = 0u;
            low[0].GrantedAccess = 0u;
            low[0].NextFreeTableEntry = -1;
            for (j = 1; j < EX_HANDLE_LOW_COUNT; j++) {
                low[j].Object = 0u;
                low[j].GrantedAccess = 0u;
                low[j].NextFreeTableEntry = (j + 1u < EX_HANDLE_LOW_COUNT) ? (LONG)(j + 1u) : -1;
            }

            ht->TableCode = (ULONG)(uintptr_t)low; /* level 0 */
            ht->QuotaProcess = QuotaProcess;
            ht->FirstFree = 1;
            ht->NextHandleNeedingPool = EX_HANDLE_LOW_COUNT;
            ht->HandleCount = 0u;
            ht->Active = 1u;
            return (void *)ht;
        }
    }
    return NULL;
}

WASM_EXPORT NTSTATUS ExDestroyHandleTable(void *HandleTable) {
    EX_HANDLE_TABLE *ht = ex_validate_handle_table(HandleTable);
    ULONG level;
    ULONG base;
    if (ht == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    level = ht->TableCode & LEVEL_CODE_MASK;
    base = ht->TableCode & ~LEVEL_CODE_MASK;
    if (base != 0u) {
        if (level == 0u) {
            ex_pool_free_internal((void *)(uintptr_t)base, EX_HANDLE_TAG_HT);
        } else if (level == 1u) {
            EX_HANDLE_TABLE_ENTRY **mid = (EX_HANDLE_TABLE_ENTRY **)(uintptr_t)base;
            ULONG m;
            for (m = 0; m < EX_HANDLE_MID_COUNT; m++) {
                if (mid[m] != NULL) {
                    ex_pool_free_internal(mid[m], EX_HANDLE_TAG_HT);
                }
            }
            ex_pool_free_internal(mid, EX_HANDLE_TAG_HT);
        } else if (level == 2u) {
            EX_HANDLE_TABLE_ENTRY ***high = (EX_HANDLE_TABLE_ENTRY ***)(uintptr_t)base;
            ULONG h;
            for (h = 0; h < EX_HANDLE_HIGH_COUNT; h++) {
                if (high[h] != NULL) {
                    ULONG m;
                    for (m = 0; m < EX_HANDLE_MID_COUNT; m++) {
                        if (high[h][m] != NULL) {
                            ex_pool_free_internal(high[h][m], EX_HANDLE_TAG_HT);
                        }
                    }
                    ex_pool_free_internal(high[h], EX_HANDLE_TAG_HT);
                }
            }
            ex_pool_free_internal(high, EX_HANDLE_TAG_HT);
        }
    }

    ex_zero(ht, sizeof(*ht));
    return STATUS_SUCCESS;
}

WASM_EXPORT HANDLE ExCreateHandle(void *HandleTable, ULONG Object, ULONG GrantedAccess) {
    EX_HANDLE_TABLE *ht = ex_validate_handle_table(HandleTable);
    EX_HANDLE_TABLE_ENTRY *entry;
    ULONG idx;

    if (ht == NULL || Object == 0u) {
        return 0u;
    }

    if (ht->FirstFree < 0) {
        if (!ex_expand_handle_table(ht)) {
            return 0u;
        }
    }

    idx = (ULONG)ht->FirstFree;
    entry = ex_lookup_entry_by_index(ht, idx);
    if (entry == NULL) {
        return 0u;
    }

    ht->FirstFree = entry->NextFreeTableEntry;
    entry->Object = Object;
    entry->GrantedAccess = GrantedAccess;
    entry->NextFreeTableEntry = 0;
    ht->HandleCount += 1u;

    return idx * HANDLE_VALUE_INC;
}

WASM_EXPORT ULONG ExLookupHandleObject(void *HandleTable, HANDLE Handle) {
    EX_HANDLE_TABLE *ht = ex_validate_handle_table(HandleTable);
    ULONG idx;
    EX_HANDLE_TABLE_ENTRY *entry;
    if (ht == NULL || Handle < HANDLE_VALUE_INC) {
        return 0u;
    }
    idx = Handle >> 2;
    entry = ex_lookup_entry_by_index(ht, idx);
    if (entry == NULL || entry->Object == 0u) {
        return 0u;
    }
    return entry->Object;
}

WASM_EXPORT ULONG ExLookupHandleAccess(void *HandleTable, HANDLE Handle) {
    EX_HANDLE_TABLE *ht = ex_validate_handle_table(HandleTable);
    ULONG idx;
    EX_HANDLE_TABLE_ENTRY *entry;
    if (ht == NULL || Handle < HANDLE_VALUE_INC) {
        return 0u;
    }
    idx = Handle >> 2;
    entry = ex_lookup_entry_by_index(ht, idx);
    if (entry == NULL || entry->Object == 0u) {
        return 0u;
    }
    return entry->GrantedAccess;
}

WASM_EXPORT BOOLEAN ExDestroyHandle(void *HandleTable, HANDLE Handle) {
    EX_HANDLE_TABLE *ht = ex_validate_handle_table(HandleTable);
    ULONG idx;
    EX_HANDLE_TABLE_ENTRY *entry;
    if (ht == NULL || Handle < HANDLE_VALUE_INC) {
        return FALSE;
    }
    idx = Handle >> 2;
    entry = ex_lookup_entry_by_index(ht, idx);
    if (entry == NULL || entry->Object == 0u) {
        return FALSE;
    }

    entry->Object = 0u;
    entry->GrantedAccess = 0u;
    entry->NextFreeTableEntry = ht->FirstFree;
    ht->FirstFree = (LONG)idx;
    if (ht->HandleCount > 0u) {
        ht->HandleCount -= 1u;
    }
    return TRUE;
}

WASM_EXPORT BOOLEAN ExChangeHandle(void *HandleTable, HANDLE Handle, ULONG NewObject, ULONG NewAccess) {
    EX_HANDLE_TABLE *ht = ex_validate_handle_table(HandleTable);
    ULONG idx;
    EX_HANDLE_TABLE_ENTRY *entry;
    if (ht == NULL || Handle < HANDLE_VALUE_INC || NewObject == 0u) {
        return FALSE;
    }
    idx = Handle >> 2;
    entry = ex_lookup_entry_by_index(ht, idx);
    if (entry == NULL || entry->Object == 0u) {
        return FALSE;
    }
    entry->Object = NewObject;
    entry->GrantedAccess = NewAccess;
    return TRUE;
}

/*
 * Field:
 *   0 = HandleCount
 *   1 = TableLevel (0, 1, or 2)
 *   2 = NextHandleNeedingPool (capacity)
 *   3 = LowTablesAllocated
 *   4 = MidTablesAllocated
 */
WASM_EXPORT ULONG ExQueryHandleTableStats(void *HandleTable, ULONG Field) {
    EX_HANDLE_TABLE *ht = ex_validate_handle_table(HandleTable);
    if (ht == NULL) {
        return 0u;
    }
    switch (Field) {
    case 0u: return ht->HandleCount;
    case 1u: return ht->TableCode & LEVEL_CODE_MASK;
    case 2u: return ht->NextHandleNeedingPool;
    case 3u: return ht->LowTablesAllocated;
    case 4u: return ht->MidTablesAllocated;
    default: return 0u;
    }
}

/* =========================================================================
 * 5. LUID & UUID (base/ntos/ex/luid.c, base/ntos/ex/uuid.c)
 * ========================================================================= */

/* First 1000 values reserved for static definition (base/ntos/ex/luid.c). */
static ULONGLONG g_exp_luid = 1001ULL;
static ULONGLONG g_last_luid = 0ULL;

WASM_EXPORT NTSTATUS ExAllocateLocallyUniqueId(ULONG *OutLow, LONG *OutHigh) {
    ULONGLONG val;
    if (OutLow == NULL || OutHigh == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    val = g_exp_luid;
    g_exp_luid += 1ULL;
    g_last_luid = val;
    *OutLow = (ULONG)(val & 0xFFFFFFFFULL);
    *OutHigh = (LONG)((val >> 32) & 0xFFFFFFFFULL);
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG ExAllocateLocallyUniqueIdLow(void) {
    ULONGLONG val = g_exp_luid;
    g_exp_luid += 1ULL;
    g_last_luid = val;
    return (ULONG)(val & 0xFFFFFFFFULL);
}

WASM_EXPORT ULONG ExGetLastLuidLow(void) {
    return (ULONG)(g_last_luid & 0xFFFFFFFFULL);
}

WASM_EXPORT LONG ExGetLastLuidHigh(void) {
    return (LONG)((g_last_luid >> 32) & 0xFFFFFFFFULL);
}

/* UUID constants from base/ntos/ex/uuid.c */
#define UUID_TIME_HIGH_MASK    0x0FFFu
#define UUID_VERSION           0x1000u
#define UUID_RESERVED          0x80u
#define UUID_CLOCK_SEQ_HI_MASK 0x3Fu
#define UUID_CACHE_LOCAL_ONLY  0u
#define UUID_CACHE_VALID       1u

/* 100ns ticks between Oct 15, 1582 and Jan 1, 1601 */
#define UUID_EPOCH_OFFSET (10000000ULL * 86400ULL * (17ULL + 30ULL + 31ULL + 365ULL * 18ULL + 5ULL))

typedef struct _EX_UUID_CACHE {
    ULONGLONG Time;
    LONG      AllocatedCount;
    BYTE      ClockSeqHiAndReserved;
    BYTE      ClockSeqLow;
    BYTE      NodeId[6];
} EX_UUID_CACHE;

static EX_UUID_CACHE g_uuid_cache = {
    0ULL,
    -1,
    0u,
    0u,
    { 0x80u, (BYTE)'m', (BYTE)'a', (BYTE)'r', (BYTE)'i', (BYTE)'o' }
};
static ULONG g_uuid_sequence = 0x1234u;
static BYTE  g_uuid_cache_valid = UUID_CACHE_LOCAL_ONLY;
static ULONGLONG g_uuid_sys_time = 0x01C1000000000000ULL; /* baseline NT 5.1 epoch tick */

WASM_EXPORT void ExUuidReset(void) {
    g_uuid_cache.Time = 0ULL;
    g_uuid_cache.AllocatedCount = -1;
    g_uuid_cache.ClockSeqHiAndReserved = 0u;
    g_uuid_cache.ClockSeqLow = 0u;
    g_uuid_cache.NodeId[0] = 0x80u;
    g_uuid_cache.NodeId[1] = (BYTE)'m';
    g_uuid_cache.NodeId[2] = (BYTE)'a';
    g_uuid_cache.NodeId[3] = (BYTE)'r';
    g_uuid_cache.NodeId[4] = (BYTE)'i';
    g_uuid_cache.NodeId[5] = (BYTE)'o';
    g_uuid_sequence = 0x1234u;
    g_uuid_cache_valid = UUID_CACHE_LOCAL_ONLY;
    g_uuid_sys_time = 0x01C1000000000000ULL;
}

WASM_EXPORT NTSTATUS ExUuidSetSeed(const BYTE *Seed) {
    if (Seed == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    ex_copy(g_uuid_cache.NodeId, Seed, 6u);
    g_uuid_cache_valid = UUID_CACHE_VALID;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS ExUuidCreate(BYTE *UuidOut) {
    ULONGLONG t;
    LONG delta;
    USHORT time_mid;
    USHORT time_hi_ver;

    if (UuidOut == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    if (g_uuid_cache.AllocatedCount <= 0) {
        /* Refill range (256 UUIDs per clock advance). */
        const LONG range = 256;
        ULONGLONG sys_time = g_uuid_sys_time;
        g_uuid_sys_time += 10000ULL; /* advance 1 ms */
        g_uuid_sequence = (g_uuid_sequence + 1u) & 0x3FFFu;

        g_uuid_cache.ClockSeqHiAndReserved = (BYTE)(UUID_RESERVED | ((g_uuid_sequence >> 8) & UUID_CLOCK_SEQ_HI_MASK));
        g_uuid_cache.ClockSeqLow = (BYTE)(g_uuid_sequence & 0xFFu);
        g_uuid_cache.Time = sys_time + UUID_EPOCH_OFFSET + (ULONGLONG)(range - 1);
        g_uuid_cache.AllocatedCount = range;
    }

    g_uuid_cache.AllocatedCount -= 1;
    delta = g_uuid_cache.AllocatedCount;
    t = g_uuid_cache.Time - (ULONGLONG)delta;

    /* Write little-endian UUID fields matching NT UUID_GENERATE layout. */
    UuidOut[0] = (BYTE)(t & 0xFFu);
    UuidOut[1] = (BYTE)((t >> 8) & 0xFFu);
    UuidOut[2] = (BYTE)((t >> 16) & 0xFFu);
    UuidOut[3] = (BYTE)((t >> 24) & 0xFFu);

    time_mid = (USHORT)((t >> 32) & 0xFFFFu);
    UuidOut[4] = (BYTE)(time_mid & 0xFFu);
    UuidOut[5] = (BYTE)((time_mid >> 8) & 0xFFu);

    time_hi_ver = (USHORT)((((USHORT)(t >> 48)) & UUID_TIME_HIGH_MASK) | UUID_VERSION);
    UuidOut[6] = (BYTE)(time_hi_ver & 0xFFu);
    UuidOut[7] = (BYTE)((time_hi_ver >> 8) & 0xFFu);

    UuidOut[8] = g_uuid_cache.ClockSeqHiAndReserved;
    UuidOut[9] = g_uuid_cache.ClockSeqLow;
    ex_copy(&UuidOut[10], g_uuid_cache.NodeId, 6u);

    return (g_uuid_cache_valid == UUID_CACHE_LOCAL_ONLY) ? RPC_NT_UUID_LOCAL_ONLY : STATUS_SUCCESS;
}

/* ---- Scratch buffer and module metadata ---- */

static _Alignas(8) BYTE g_scratch[256];

WASM_EXPORT BYTE *ExGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT ULONG ExGetScratchBufferSize(void) {
    return (ULONG)sizeof(g_scratch);
}

WASM_EXPORT ULONG ExGetModuleVersion(void) {
    return 0x05010000u;
}
