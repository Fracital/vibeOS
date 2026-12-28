/*
 * NT 5.1 (Windows XP) Kernel Performance / Trace Hook Core (base/ntos/perf)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/internal/base/inc/ntperf.h:
 *       PERF_NUM_MASKS (8), PERF_MASK_INDEX (0xE0000000), PERF_MASK_GROUP,
 *       PERFINFO_GROUPMASK, PERF_GET_MASK_INDEX, PERF_GET_MASK_GROUP,
 *       PERFINFO_CLEAR_GROUPMASK, PERFINFO_OR_GROUP_WITH_GROUPMASK,
 *       PerfIsAnyGroupOnInGroupMask, PerfIsGroupOnInGroupMask,
 *       PERFINFO_ROUND_UP, PERFINFO_SAMPLED_PROFILE_INFORMATION,
 *       PERFINFO_SAMPLED_PROFILE_CACHE (max 20), PERFINFO_MAJOR_VERSION (34),
 *       PERFINFO_MINOR_VERSION (0), FLAG_CYCLE_COUNT, FLAG_PERF_COUNTER,
 *       FLAG_SYSTEM_TIME, FLAG_WMI_TRACE, PERFINFO_TRACEBUF_HEADER layout
 *   - public/internal/base/inc/ntwmi.h:
 *       DEFAULT_TRACE_ALIGNMENT (8), ALIGN_TO_POWER2, EVENT_TRACE_GROUP_*,
 *       TRACE_HEADER_FLAG, TRACE_HEADER_EVENT_TRACE,
 *       TRACE_HEADER_TYPE_PERFINFO32 (16), SYSTEM_TRACE_VERSION (1),
 *       PERFINFO_TRACE_MARKER, PERFINFO_TRACE_HEADER, PERF_* group flags,
 *       PERFINFO_LOG_TYPE_* hook IDs
 *   - base/ntos/inc/perf.h:
 *       PERFINFO_START_LOG_LOCATION, PERFINFO_IS_ANY_GROUP_ON,
 *       PERFINFO_IS_GROUP_ON
 *   - base/ntos/perf/perfp.h:
 *       PERFPOOLTAG ('freP')
 *   - base/ntos/perf/perfdata.c:
 *       PerfGlobalGroupMask, PPerfGlobalGroupMask, profile state globals,
 *       PerfProfileCache
 *   - base/ntos/perf/logging.c:
 *       PerfInfoReserveBytes (MAXUSHORT overflow check, HookId header init),
 *       PerfInfoLogBytes, PerfInfoReserveBytesFromPerfMem (8-byte alignment)
 *   - base/ntos/perf/hooks.c:
 *       PerfInfoCalcHashValue (37x multiply, 314159269 / 1000000007 prime mod),
 *       PerfInfoAddToFileHash (open-addressing linear probe),
 *       PerfProfileInterrupt (IP & ~3 coalescing, cache hit count, flush),
 *       PerfInfoFlushProfileCache, PerfInfoLogDpc, PerfInfoLogInterrupt
 *   - base/ntos/perf/perfsup.c:
 *       PerfInfoStartLog (PERF_FILENAME_ALL implication), PerfInfoStopLog,
 *       PerfInfoIsGroupOn, PerfInfoStartPerfMemLog / PerfInfoStopPerfMemLog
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
typedef int32_t  NTSTATUS;
typedef uint64_t ULONG64;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_BUFFER_OVERFLOW        ((NTSTATUS)0x80000005)
#define STATUS_NO_MORE_ENTRIES        ((NTSTATUS)0x8000001A)

/* ---- Alignment and limits (ntwmi.h, ntperf.h) ---- */

#define DEFAULT_TRACE_ALIGNMENT   8u
#define ALIGN_TO_POWER2(x, n)     (((ULONG)(x) + ((n) - 1u)) & ~((n) - 1u))
#define MAXUSHORT                 0xFFFFu

#define PERFPOOLTAG               0x66726550u /* 'freP' */

/* ---- PERFINFO_GROUPMASK constants (public/internal/base/inc/ntperf.h) ---- */

#define PERF_MASK_INDEX           0xE0000000u
#define PERF_MASK_GROUP           (~PERF_MASK_INDEX)
#define PERF_NUM_MASKS            8u

#define PERF_GET_MASK_INDEX(GM)   (((ULONG)(GM) & PERF_MASK_INDEX) >> 29)
#define PERF_GET_MASK_GROUP(GM)   ((ULONG)(GM) & PERF_MASK_GROUP)

/* ---- EVENT_TRACE_GROUP_* (public/internal/base/inc/ntwmi.h) ---- */

#define EVENT_TRACE_GROUP_HEADER    0x0000u
#define EVENT_TRACE_GROUP_IO        0x0100u
#define EVENT_TRACE_GROUP_MEMORY    0x0200u
#define EVENT_TRACE_GROUP_PROCESS   0x0300u
#define EVENT_TRACE_GROUP_FILE      0x0400u
#define EVENT_TRACE_GROUP_THREAD    0x0500u
#define EVENT_TRACE_GROUP_TCPIP     0x0600u
#define EVENT_TRACE_GROUP_IPXSPX    0x0700u
#define EVENT_TRACE_GROUP_UDPIP     0x0800u
#define EVENT_TRACE_GROUP_REGISTRY  0x0900u
#define EVENT_TRACE_GROUP_DBGPRINT  0x0A00u
#define EVENT_TRACE_GROUP_CONFIG    0x0B00u
#define EVENT_TRACE_GROUP_POOL      0x0E00u
#define EVENT_TRACE_GROUP_PERFINFO  0x0F00u
#define EVENT_TRACE_GROUP_HEAP      0x1000u
#define EVENT_TRACE_GROUP_OBJECT    0x1100u
#define EVENT_TRACE_GROUP_POWER     0x1200u
#define EVENT_TRACE_GROUP_MODBOUND  0x1300u
#define EVENT_TRACE_GROUP_TBD       0x1400u
#define EVENT_TRACE_GROUP_DPC       0x1500u
#define EVENT_TRACE_GROUP_GDI       0x1600u
#define EVENT_TRACE_GROUP_CRITSEC   0x1700u

/* ---- PERF_* group flags (public/internal/base/inc/ntwmi.h) ---- */

/* Set 0 (EVENT_TRACE_FLAG_*) */
#define PERF_PROC_THREAD            0x00000003u
#define PERF_LOADER                 0x00000004u
#define PERF_ALL_FAULTS             0x00001000u
#define PERF_FILE_IO                0x00002000u
#define PERF_DISK_IO                0x00000300u
#define PERF_FILENAME               0x00000200u
#define PERF_NETWORK                0x00010000u
#define PERF_REGISTRY               0x00020000u

/* Set 1 (0x20000000) */
#define PERF_MEMORY                 0x20000001u
#define PERF_PROFILE                0x20000002u
#define PERF_CONTEXT_SWITCH         0x20000004u
#define PERF_FOOTPRINT              0x20000008u
#define PERF_DRIVERS                0x20000010u
#define PERF_ADDTOWS                0x20000020u
#define PERF_VERSION                0x20000040u
#define PERF_DPC                    0x20000080u
#define PERF_SHUTDOWN               0x20000100u
#define PERF_HIBER                  0x20000200u
#define PERF_RESUME                 0x20000400u
#define PERF_EXCEPTION              0x20000800u
#define PERF_FILENAME_ALL           0x20001000u
#define PERF_INTERRUPT              0x20004000u

/* Set 2 (0x40000000) */
#define PERF_POOL                   0x40000002u
#define PERF_FOOTPRINT_PROC         0x40000004u
#define PERF_HEAP                   0x40000020u
#define PERF_SYSCALL                0x40000040u
#define PERF_WMI_TRACE              0x40000080u
#define PERF_OBJECTS                0x40000400u
#define PERF_EVENTS                 0x40000800u
#define PERF_FONTS                  0x40008000u

/* Set 4 (0x80000000) */
#define PERF_POWER                  0x80008000u

/* Set 7 (0xE0000000) */
#define PERF_CLUSTER_OFF            0xE0000001u
#define PERF_BIGFOOT                0xE0000002u

/* ---- Trace header markers (public/internal/base/inc/ntwmi.h) ---- */

#define TRACE_HEADER_FLAG             0x80000000u
#define TRACE_HEADER_EVENT_TRACE      0x40000000u
#define TRACE_HEADER_TYPE_PERFINFO32  16u
#define SYSTEM_TRACE_VERSION          1u
#define PERFINFO_TRACE_MARKER         (TRACE_HEADER_FLAG | TRACE_HEADER_EVENT_TRACE | \
                                       (TRACE_HEADER_TYPE_PERFINFO32 << 16) | SYSTEM_TRACE_VERSION)

#define PERFINFO_MAJOR_VERSION        34u
#define PERFINFO_MINOR_VERSION        0u

#define FLAG_SYSTEM_TIME              0x00000001u
#define FLAG_PERF_COUNTER             0x00000002u
#define FLAG_CYCLE_COUNT              0x00000004u
#define FLAG_WMI_TRACE                0x80000000u

/* ---- Key PERFINFO_LOG_TYPE_* hook IDs (ntwmi.h) ---- */

#define PERFINFO_LOG_TYPE_FILENAME_CREATE       (EVENT_TRACE_GROUP_FILE | 0x20u)
#define PERFINFO_LOG_TYPE_CONTEXTSWAP           (EVENT_TRACE_GROUP_THREAD | 0x24u)
#define PERFINFO_LOG_TYPE_GLOBAL_MASK_CHANGE    (EVENT_TRACE_GROUP_PERFINFO | 0x2Cu)
#define PERFINFO_LOG_TYPE_SAMPLED_PROFILE       (EVENT_TRACE_GROUP_PERFINFO | 0x2Eu)
#define PERFINFO_LOG_TYPE_SAMPLED_PROFILE_CACHE (EVENT_TRACE_GROUP_PERFINFO | 0x37u)
#define PERFINFO_LOG_TYPE_INTERRUPT             (EVENT_TRACE_GROUP_PERFINFO | 0x43u)
#define PERFINFO_LOG_TYPE_DPC                   (EVENT_TRACE_GROUP_PERFINFO | 0x44u)
#define PERFINFO_LOG_TYPE_MARK                  (EVENT_TRACE_GROUP_PERFINFO | 0x22u)

/* ---- Start log locations (base/ntos/inc/perf.h) ---- */

#define PERFINFO_START_LOG_AT_BOOT            0u
#define PERFINFO_START_LOG_POST_BOOT          1u
#define PERFINFO_START_LOG_FROM_GLOBAL_LOGGER 2u

/* ---- Profile constants (base/ntos/perf/perfdata.c, ntperf.h) ---- */

#define PERFINFO_SAMPLED_PROFILE_CACHE_MAX  20u
#define PROFILE_SOURCE_TIME                 0u
#define PROFILE_SOURCE_MAXIMUM              32u
#define DEFAULT_PROFILE_INTERVAL            10000u /* 1ms in 100ns ticks */

/* ---- Static pool capacities ---- */

#define PERF_RING_CAPACITY        65536u /* 64 KiB, power of two */
#define PERF_MAX_RECORD_SIZE      4096u  /* largest single event record */
#define PERF_HEADER_FIXED_SIZE    16u    /* Marker(4) + Size(2) + HookId(2) + TS(8) */
#define PERF_RING_WRAP_MARKER     0xFFFFFFFFu

#define PERF_MAX_HOOK_SLOTS       128u
#define PERF_FILE_HASH_SIZE       256u
#define PERF_SCRATCH_SIZE         4096u

/* ---- Structures (ntperf.h, ntwmi.h) ---- */

typedef struct _PERFINFO_GROUPMASK {
    ULONG Masks[PERF_NUM_MASKS];
    ULONG CombinedMasks;
} PERFINFO_GROUPMASK;

typedef struct _PERFINFO_TRACE_HEADER {
    ULONG Marker;
    USHORT Size;
    USHORT HookId;
    ULONG TsLo;
    ULONG TsHi;
} PERFINFO_TRACE_HEADER;

typedef struct _PERFINFO_SAMPLED_PROFILE_INFORMATION {
    ULONG InstructionPointer;
    ULONG ThreadId;
    ULONG Count;
} PERFINFO_SAMPLED_PROFILE_INFORMATION;

typedef struct _PERFINFO_SAMPLED_PROFILE_CACHE {
    ULONG Entries;
    PERFINFO_SAMPLED_PROFILE_INFORMATION Sample[PERFINFO_SAMPLED_PROFILE_CACHE_MAX];
} PERFINFO_SAMPLED_PROFILE_CACHE;

typedef struct _PERFINFO_DPC_INFORMATION {
    ULONG InitialTimeLo;
    ULONG InitialTimeHi;
    ULONG DpcRoutine;
} PERFINFO_DPC_INFORMATION;

typedef struct _PERFINFO_INTERRUPT_INFORMATION {
    ULONG InitialTimeLo;
    ULONG InitialTimeHi;
    ULONG ServiceRoutine;
    ULONG ReturnValue;
} PERFINFO_INTERRUPT_INFORMATION;

typedef struct _PERF_HOOK_SLOT {
    USHORT HookId;
    BYTE   Used;
    BYTE   Enabled; /* 0 = force off, 1 = force on, 2 = follow group mask */
    ULONG  EventCount;
} PERF_HOOK_SLOT;

typedef struct _PERF_TRACEBUF_STATE {
    USHORT MajorVersion;
    USHORT MinorVersion;
    ULONG  BufferFlag;
    ULONG  LoggerCounts;
    ULONG  StartLocation;
    ULONG  InitTsLo;
    ULONG  InitTsHi;
    ULONG  StopTsLo;
    ULONG  StopTsHi;
    ULONG  ClockLo;
    ULONG  ClockHi;
    ULONG  RingCapacity;
    ULONG  ReadOffset;
    ULONG  WriteOffset;
    ULONG  UsedBytes;
    ULONG  EventsWritten;
    ULONG  EventsRead;
    ULONG  EventsLost;
    ULONG  BytesWritten;
    ULONG  BytesLost;
    ULONG  ProfileSamples;
    ULONG  ProfileFlushes;
} PERF_TRACEBUF_STATE;

/* ---- Global static state (zero-initialized BSS) ---- */

static PERFINFO_GROUPMASK g_global_mask;
static PERFINFO_GROUPMASK g_staging_mask;
static PERFINFO_GROUPMASK *g_global_mask_ptr; /* mirrors PPerfGlobalGroupMask */

static PERF_TRACEBUF_STATE g_state;
static BYTE g_ring_buf[PERF_RING_CAPACITY];
static BYTE g_scratch[PERF_SCRATCH_SIZE];

static PERF_HOOK_SLOT g_hook_table[PERF_MAX_HOOK_SLOTS];
static ULONG g_hook_count;

static ULONG g_file_hash[PERF_FILE_HASH_SIZE];
static ULONG g_file_hash_count;

static ULONG g_profile_source_active = PROFILE_SOURCE_MAXIMUM;
static ULONG g_profile_source_requested = PROFILE_SOURCE_TIME;
static ULONG g_profile_interval = DEFAULT_PROFILE_INTERVAL;
static BOOLEAN g_profile_caching = TRUE;
static PERFINFO_SAMPLED_PROFILE_CACHE g_profile_cache;

static BOOLEAN g_initialized;

/* ---- Internal freestanding helpers ---- */

static void perf_zero(void *dst, ULONG len) {
    BYTE *p = (BYTE *)dst;
    ULONG i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

static void perf_copy(void *dst, const void *src, ULONG len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    ULONG i;
    for (i = 0; i < len; i++) {
        d[i] = s[i];
    }
}

static ULONG read_u32_le(const BYTE *p) {
    return ((ULONG)p[0]) |
           ((ULONG)p[1] << 8) |
           ((ULONG)p[2] << 16) |
           ((ULONG)p[3] << 24);
}

static USHORT read_u16_le(const BYTE *p) {
    return (USHORT)(((ULONG)p[0]) | ((ULONG)p[1] << 8));
}

static void write_u32_le(BYTE *p, ULONG v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static void write_u16_le(BYTE *p, USHORT v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static PERFINFO_GROUPMASK *get_mask_ptr(ULONG target) {
    if (target == 1u) {
        return &g_staging_mask;
    }
    return &g_global_mask;
}

static void recompute_combined(PERFINFO_GROUPMASK *gm) {
    ULONG combined = 0;
    ULONG i;
    for (i = 0; i < PERF_NUM_MASKS; i++) {
        combined |= (gm->Masks[i] & PERF_MASK_GROUP);
    }
    gm->CombinedMasks = combined;
}

static BOOLEAN is_group_on_in_mask(ULONG group, const PERFINFO_GROUPMASK *gm) {
    ULONG idx;
    if (gm == NULL) {
        return FALSE;
    }
    idx = PERF_GET_MASK_INDEX(group);
    return ((gm->Masks[idx] & PERF_GET_MASK_GROUP(group)) != 0u) ? TRUE : FALSE;
}

static void or_group_into_mask(ULONG group, PERFINFO_GROUPMASK *gm) {
    ULONG idx = PERF_GET_MASK_INDEX(group);
    ULONG bits = PERF_GET_MASK_GROUP(group);
    gm->Masks[idx] |= bits;
    gm->CombinedMasks |= bits;
}

static void ensure_init(void) {
    if (!g_initialized) {
        perf_zero(&g_global_mask, sizeof(g_global_mask));
        perf_zero(&g_staging_mask, sizeof(g_staging_mask));
        g_global_mask_ptr = NULL;

        perf_zero(&g_state, sizeof(g_state));
        g_state.MajorVersion = (USHORT)PERFINFO_MAJOR_VERSION;
        g_state.MinorVersion = (USHORT)PERFINFO_MINOR_VERSION;
        g_state.BufferFlag = FLAG_CYCLE_COUNT;
        g_state.RingCapacity = PERF_RING_CAPACITY;

        perf_zero(g_ring_buf, sizeof(g_ring_buf));
        perf_zero(g_scratch, sizeof(g_scratch));
        perf_zero(g_hook_table, sizeof(g_hook_table));
        g_hook_count = 0;

        perf_zero(g_file_hash, sizeof(g_file_hash));
        g_file_hash_count = 0;

        g_profile_source_active = PROFILE_SOURCE_MAXIMUM;
        g_profile_source_requested = PROFILE_SOURCE_TIME;
        g_profile_interval = DEFAULT_PROFILE_INTERVAL;
        g_profile_caching = TRUE;
        perf_zero(&g_profile_cache, sizeof(g_profile_cache));

        g_initialized = TRUE;
    }
}

/* Map an NT5.1 EVENT_TRACE_GROUP_* hook ID to its PERF_* group flag. */
static ULONG hook_group_flag(USHORT hook_id) {
    ULONG group = ((ULONG)hook_id) & 0xFF00u;
    switch (group) {
    case EVENT_TRACE_GROUP_IO:
        return PERF_DRIVERS;
    case EVENT_TRACE_GROUP_MEMORY:
        return PERF_MEMORY;
    case EVENT_TRACE_GROUP_PROCESS:
    case EVENT_TRACE_GROUP_THREAD:
        return PERF_PROC_THREAD;
    case EVENT_TRACE_GROUP_FILE:
        return PERF_FILENAME_ALL;
    case EVENT_TRACE_GROUP_TCPIP:
    case EVENT_TRACE_GROUP_UDPIP:
        return PERF_NETWORK;
    case EVENT_TRACE_GROUP_REGISTRY:
        return PERF_REGISTRY;
    case EVENT_TRACE_GROUP_POOL:
        return PERF_POOL;
    case EVENT_TRACE_GROUP_HEAP:
        return PERF_HEAP;
    case EVENT_TRACE_GROUP_OBJECT:
        return PERF_OBJECTS;
    case EVENT_TRACE_GROUP_POWER:
        return PERF_POWER;
    case EVENT_TRACE_GROUP_DPC:
        return PERF_DPC;
    case EVENT_TRACE_GROUP_GDI:
        return PERF_FONTS;
    case EVENT_TRACE_GROUP_PERFINFO:
        if (hook_id == PERFINFO_LOG_TYPE_SAMPLED_PROFILE ||
            hook_id == PERFINFO_LOG_TYPE_SAMPLED_PROFILE_CACHE) {
            return PERF_PROFILE;
        }
        if (hook_id == PERFINFO_LOG_TYPE_INTERRUPT) {
            return PERF_INTERRUPT;
        }
        if (hook_id == PERFINFO_LOG_TYPE_DPC) {
            return PERF_DPC;
        }
        return PERF_VERSION;
    default:
        return 0u;
    }
}

static PERF_HOOK_SLOT *find_hook_slot(USHORT hook_id) {
    ULONG i;
    for (i = 0; i < PERF_MAX_HOOK_SLOTS; i++) {
        if (g_hook_table[i].Used && g_hook_table[i].HookId == hook_id) {
            return &g_hook_table[i];
        }
    }
    return NULL;
}

static PERF_HOOK_SLOT *get_or_alloc_hook_slot(USHORT hook_id) {
    PERF_HOOK_SLOT *slot = find_hook_slot(hook_id);
    ULONG i;
    if (slot != NULL) {
        return slot;
    }
    for (i = 0; i < PERF_MAX_HOOK_SLOTS; i++) {
        if (!g_hook_table[i].Used) {
            g_hook_table[i].HookId = hook_id;
            g_hook_table[i].Used = 1u;
            g_hook_table[i].Enabled = 2u; /* follow group mask */
            g_hook_table[i].EventCount = 0u;
            g_hook_count++;
            return &g_hook_table[i];
        }
    }
    return NULL;
}

static BOOLEAN is_hook_enabled_internal(USHORT hook_id) {
    PERF_HOOK_SLOT *slot;
    ULONG group_flag;

    if (g_global_mask_ptr == NULL) {
        return FALSE;
    }
    slot = find_hook_slot(hook_id);
    if (slot != NULL) {
        if (slot->Enabled == 0u) {
            return FALSE;
        }
        if (slot->Enabled == 1u) {
            return TRUE;
        }
    }
    group_flag = hook_group_flag(hook_id);
    if (group_flag == 0u) {
        return (g_global_mask_ptr->CombinedMasks != 0u) ? TRUE : FALSE;
    }
    return is_group_on_in_mask(group_flag, g_global_mask_ptr);
}

/* ---- Internal ring buffer write/read ---- */

static NTSTATUS ring_write_internal(USHORT hook_id, ULONG ts_lo, ULONG ts_hi,
                                    const void *payload, ULONG payload_len) {
    ULONG total_raw;
    ULONG aligned_size;
    ULONG tail_space;
    ULONG free_space;
    ULONG write_off;
    ULONG read_off;
    BYTE *dst;
    PERF_HOOK_SLOT *slot;

    if (payload_len > 0u && payload == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (payload_len > (MAXUSHORT - PERF_HEADER_FIXED_SIZE)) {
        return STATUS_INVALID_PARAMETER;
    }

    total_raw = PERF_HEADER_FIXED_SIZE + payload_len;
    aligned_size = ALIGN_TO_POWER2(total_raw, DEFAULT_TRACE_ALIGNMENT);
    if (aligned_size > PERF_MAX_RECORD_SIZE || aligned_size > PERF_RING_CAPACITY) {
        g_state.EventsLost++;
        g_state.BytesLost += aligned_size;
        return STATUS_BUFFER_OVERFLOW;
    }

    if (g_state.UsedBytes == 0u) {
        g_state.ReadOffset = 0u;
        g_state.WriteOffset = 0u;
    }

    free_space = PERF_RING_CAPACITY - g_state.UsedBytes;
    if (aligned_size > free_space) {
        g_state.EventsLost++;
        g_state.BytesLost += aligned_size;
        return STATUS_BUFFER_OVERFLOW;
    }

    write_off = g_state.WriteOffset;
    read_off = g_state.ReadOffset;
    tail_space = PERF_RING_CAPACITY - write_off;

    /* If record cannot fit contiguously at the tail, place a wrap sentinel and wrap to 0. */
    if (aligned_size > tail_space) {
        if (tail_space >= 4u && read_off < aligned_size) {
            g_state.EventsLost++;
            g_state.BytesLost += aligned_size;
            return STATUS_BUFFER_OVERFLOW;
        }
        if (free_space < tail_space + aligned_size) {
            g_state.EventsLost++;
            g_state.BytesLost += aligned_size;
            return STATUS_BUFFER_OVERFLOW;
        }
        if (tail_space >= 4u) {
            write_u32_le(&g_ring_buf[write_off], PERF_RING_WRAP_MARKER);
        }
        g_state.UsedBytes += tail_space;
        write_off = 0u;
    }

    dst = &g_ring_buf[write_off];
    write_u32_le(dst + 0, PERFINFO_TRACE_MARKER);
    write_u16_le(dst + 4, (USHORT)aligned_size);
    write_u16_le(dst + 6, hook_id);
    write_u32_le(dst + 8, ts_lo);
    write_u32_le(dst + 12, ts_hi);

    if (payload_len > 0u) {
        perf_copy(dst + PERF_HEADER_FIXED_SIZE, payload, payload_len);
    }
    if (aligned_size > total_raw) {
        perf_zero(dst + total_raw, aligned_size - total_raw);
    }

    g_state.WriteOffset = (write_off + aligned_size) & (PERF_RING_CAPACITY - 1u);
    g_state.UsedBytes += aligned_size;
    g_state.EventsWritten++;
    g_state.BytesWritten += aligned_size;

    slot = get_or_alloc_hook_slot(hook_id);
    if (slot != NULL) {
        slot->EventCount++;
    }

    return STATUS_SUCCESS;
}

static ULONG ring_skip_wrap_marker(void) {
    ULONG read_off;
    ULONG tail_space;
    ULONG marker;

    if (g_state.UsedBytes == 0u) {
        return 0u;
    }
    read_off = g_state.ReadOffset;
    tail_space = PERF_RING_CAPACITY - read_off;
    if (tail_space < PERF_HEADER_FIXED_SIZE) {
        if (tail_space <= g_state.UsedBytes) {
            g_state.UsedBytes -= tail_space;
        } else {
            g_state.UsedBytes = 0u;
        }
        g_state.ReadOffset = 0u;
        read_off = 0u;
    }
    if (g_state.UsedBytes < 4u) {
        return 0u;
    }
    marker = read_u32_le(&g_ring_buf[read_off]);
    if (marker == PERF_RING_WRAP_MARKER) {
        tail_space = PERF_RING_CAPACITY - read_off;
        if (tail_space <= g_state.UsedBytes) {
            g_state.UsedBytes -= tail_space;
        } else {
            g_state.UsedBytes = 0u;
        }
        g_state.ReadOffset = 0u;
    }
    return g_state.UsedBytes;
}

/* ---- Exported lifecycle APIs ---- */

WASM_EXPORT
void perf_init(void) {
    ensure_init();
}

WASM_EXPORT
void perf_reset(void) {
    g_initialized = FALSE;
    ensure_init();
}

WASM_EXPORT
ULONG perf_get_version(void) {
    return (PERFINFO_MAJOR_VERSION << 16) | PERFINFO_MINOR_VERSION;
}

WASM_EXPORT
ULONG perf_get_scratch_ptr(void) {
    ensure_init();
    return (ULONG)(uintptr_t)g_scratch;
}

WASM_EXPORT
ULONG perf_get_scratch_size(void) {
    return PERF_SCRATCH_SIZE;
}

WASM_EXPORT
void perf_set_clock(ULONG ts_lo, ULONG ts_hi) {
    ensure_init();
    g_state.ClockLo = ts_lo;
    g_state.ClockHi = ts_hi;
}

WASM_EXPORT
ULONG perf_get_clock_lo(void) {
    ensure_init();
    return g_state.ClockLo;
}

WASM_EXPORT
ULONG perf_get_clock_hi(void) {
    ensure_init();
    return g_state.ClockHi;
}

/*
 * PerfInfoStartLog (base/ntos/perf/perfsup.c):
 * Applies staging group mask, enforces PERF_FILENAME_ALL implication when
 * PERF_MEMORY, PERF_FILENAME, or PERF_DRIVERS is enabled, activates
 * PPerfGlobalGroupMask, and records initial trace buffer state.
 */
WASM_EXPORT
NTSTATUS perf_start_log(ULONG start_location) {
    ULONG i;
    ensure_init();

    if (start_location > PERFINFO_START_LOG_FROM_GLOBAL_LOGGER) {
        return STATUS_INVALID_PARAMETER;
    }

    perf_zero(&g_global_mask, sizeof(g_global_mask));
    for (i = 0; i < PERF_NUM_MASKS; i++) {
        g_global_mask.Masks[i] = g_staging_mask.Masks[i] & PERF_MASK_GROUP;
    }
    recompute_combined(&g_global_mask);

    if (is_group_on_in_mask(PERF_MEMORY, &g_global_mask) ||
        is_group_on_in_mask(PERF_FILENAME, &g_global_mask) ||
        is_group_on_in_mask(PERF_DRIVERS, &g_global_mask)) {
        or_group_into_mask(PERF_FILENAME_ALL, &g_global_mask);
    }

    g_global_mask_ptr = &g_global_mask;
    g_state.LoggerCounts++;
    g_state.StartLocation = start_location;
    g_state.InitTsLo = g_state.ClockLo;
    g_state.InitTsHi = g_state.ClockHi;

    if (is_group_on_in_mask(PERF_PROFILE, &g_global_mask)) {
        g_profile_source_active = g_profile_source_requested;
        g_profile_cache.Entries = 0u;
    }

    return STATUS_SUCCESS;
}

/*
 * PerfInfoStopLog (base/ntos/perf/perfsup.c):
 * Flushes profile cache if profiling was active, clears PerfGlobalGroupMask,
 * sets PPerfGlobalGroupMask = NULL, and records LogStopTime.
 */
WASM_EXPORT
NTSTATUS perf_stop_log(void) {
    ensure_init();

    if (g_global_mask_ptr == NULL) {
        return STATUS_SUCCESS;
    }

    if (is_group_on_in_mask(PERF_PROFILE, g_global_mask_ptr)) {
        g_profile_source_active = PROFILE_SOURCE_MAXIMUM;
        if (g_profile_cache.Entries > 0u && g_profile_caching) {
            ULONG payload_len = 4u + g_profile_cache.Entries *
                                     sizeof(PERFINFO_SAMPLED_PROFILE_INFORMATION);
            (void)ring_write_internal(PERFINFO_LOG_TYPE_SAMPLED_PROFILE_CACHE,
                                      g_state.ClockLo, g_state.ClockHi,
                                      &g_profile_cache, payload_len);
            g_profile_cache.Entries = 0u;
            g_state.ProfileFlushes++;
        }
    }

    perf_zero(&g_global_mask, sizeof(g_global_mask));
    g_global_mask_ptr = NULL;
    if (g_state.LoggerCounts > 0u) {
        g_state.LoggerCounts--;
    }
    g_state.StopTsLo = g_state.ClockLo;
    g_state.StopTsHi = g_state.ClockHi;

    return STATUS_SUCCESS;
}

WASM_EXPORT
BOOLEAN perf_is_logging_active(void) {
    ensure_init();
    return (g_global_mask_ptr != NULL) ? TRUE : FALSE;
}

/* ---- PERFINFO_GROUPMASK APIs (ntperf.h) ---- */

WASM_EXPORT
ULONG perf_get_mask_index(ULONG group) {
    return PERF_GET_MASK_INDEX(group);
}

WASM_EXPORT
ULONG perf_get_mask_group(ULONG group) {
    return PERF_GET_MASK_GROUP(group);
}

WASM_EXPORT
void perf_groupmask_clear(ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ensure_init();
    gm = get_mask_ptr(target);
    perf_zero(gm, sizeof(*gm));
}

WASM_EXPORT
void perf_groupmask_enable(ULONG group, ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ensure_init();
    gm = get_mask_ptr(target);
    or_group_into_mask(group, gm);
}

WASM_EXPORT
void perf_groupmask_disable(ULONG group, ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ULONG idx;
    ensure_init();
    gm = get_mask_ptr(target);
    idx = PERF_GET_MASK_INDEX(group);
    gm->Masks[idx] &= ~PERF_GET_MASK_GROUP(group);
    recompute_combined(gm);
}

WASM_EXPORT
BOOLEAN perf_groupmask_test(ULONG group, ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ensure_init();
    gm = get_mask_ptr(target);
    return is_group_on_in_mask(group, gm);
}

WASM_EXPORT
BOOLEAN perf_groupmask_is_any_on(ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ensure_init();
    gm = get_mask_ptr(target);
    return (gm->CombinedMasks != 0u) ? TRUE : FALSE;
}

WASM_EXPORT
ULONG perf_groupmask_get_dword(ULONG index, ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ensure_init();
    if (index >= PERF_NUM_MASKS) {
        return 0u;
    }
    gm = get_mask_ptr(target);
    return gm->Masks[index];
}

WASM_EXPORT
NTSTATUS perf_groupmask_set_dword(ULONG index, ULONG value, ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ensure_init();
    if (index >= PERF_NUM_MASKS) {
        return STATUS_INVALID_PARAMETER;
    }
    gm = get_mask_ptr(target);
    gm->Masks[index] = value & PERF_MASK_GROUP;
    recompute_combined(gm);
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG perf_groupmask_get_combined(ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ensure_init();
    gm = get_mask_ptr(target);
    return gm->CombinedMasks;
}

WASM_EXPORT
void perf_groupmask_recompute_combined(ULONG target) {
    PERFINFO_GROUPMASK *gm;
    ensure_init();
    gm = get_mask_ptr(target);
    recompute_combined(gm);
}

WASM_EXPORT
void perf_groupmask_or_into(ULONG dst_target, ULONG src_target) {
    PERFINFO_GROUPMASK *dst;
    PERFINFO_GROUPMASK *src;
    ULONG i;
    ensure_init();
    dst = get_mask_ptr(dst_target);
    src = get_mask_ptr(src_target);
    for (i = 0; i < PERF_NUM_MASKS; i++) {
        dst->Masks[i] |= (src->Masks[i] & PERF_MASK_GROUP);
    }
    recompute_combined(dst);
}

WASM_EXPORT
BOOLEAN perf_is_group_on(ULONG group) {
    ensure_init();
    return is_group_on_in_mask(group, g_global_mask_ptr);
}

/* ---- Hook validation & enable table ---- */

WASM_EXPORT
ULONG perf_hook_get_group_flag(USHORT hook_id) {
    return hook_group_flag(hook_id);
}

WASM_EXPORT
NTSTATUS perf_hook_validate(USHORT hook_id, ULONG payload_bytes) {
    ULONG total;
    ULONG aligned;
    ULONG group;

    if (hook_id == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    group = ((ULONG)hook_id) & 0xFF00u;
    if (group > 0x1700u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (payload_bytes > (MAXUSHORT - PERF_HEADER_FIXED_SIZE)) {
        return STATUS_INVALID_PARAMETER;
    }
    total = PERF_HEADER_FIXED_SIZE + payload_bytes;
    aligned = ALIGN_TO_POWER2(total, DEFAULT_TRACE_ALIGNMENT);
    if (aligned > PERF_MAX_RECORD_SIZE) {
        return STATUS_BUFFER_OVERFLOW;
    }
    return STATUS_SUCCESS;
}

/*
 * enabled: 0 = force disabled, 1 = force enabled, 2 = follow group mask.
 * Uses BYTE (uint8_t) to avoid wasm32 signext i8 ABI issues from JS callers.
 */
WASM_EXPORT
NTSTATUS perf_hook_set_enabled(USHORT hook_id, BYTE enabled) {
    PERF_HOOK_SLOT *slot;
    ensure_init();
    if (hook_id == 0u || enabled > 2u) {
        return STATUS_INVALID_PARAMETER;
    }
    slot = get_or_alloc_hook_slot(hook_id);
    if (slot == NULL) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    slot->Enabled = enabled;
    return STATUS_SUCCESS;
}

WASM_EXPORT
BOOLEAN perf_hook_is_enabled(USHORT hook_id) {
    ensure_init();
    return is_hook_enabled_internal(hook_id);
}

WASM_EXPORT
ULONG perf_hook_get_count(USHORT hook_id) {
    PERF_HOOK_SLOT *slot;
    ensure_init();
    slot = find_hook_slot(hook_id);
    if (slot == NULL) {
        return 0u;
    }
    return slot->EventCount;
}

/* ---- Record pack / validate / parse ---- */

WASM_EXPORT
LONG perf_record_pack(ULONG dst_ptr, ULONG dst_cap, USHORT hook_id,
                      ULONG ts_lo, ULONG ts_hi,
                      ULONG payload_ptr, ULONG payload_len) {
    BYTE *dst;
    const BYTE *payload;
    ULONG total_raw;
    ULONG aligned_size;
    NTSTATUS status;

    status = perf_hook_validate(hook_id, payload_len);
    if (status != STATUS_SUCCESS) {
        return (LONG)status;
    }
    if (dst_ptr == 0u) {
        return (LONG)STATUS_INVALID_PARAMETER;
    }
    if (payload_len > 0u && payload_ptr == 0u) {
        return (LONG)STATUS_INVALID_PARAMETER;
    }

    total_raw = PERF_HEADER_FIXED_SIZE + payload_len;
    aligned_size = ALIGN_TO_POWER2(total_raw, DEFAULT_TRACE_ALIGNMENT);
    if (dst_cap < aligned_size) {
        return (LONG)STATUS_BUFFER_TOO_SMALL;
    }

    dst = (BYTE *)(uintptr_t)dst_ptr;
    payload = (const BYTE *)(uintptr_t)payload_ptr;

    write_u32_le(dst + 0, PERFINFO_TRACE_MARKER);
    write_u16_le(dst + 4, (USHORT)aligned_size);
    write_u16_le(dst + 6, hook_id);
    write_u32_le(dst + 8, ts_lo);
    write_u32_le(dst + 12, ts_hi);

    if (payload_len > 0u) {
        perf_copy(dst + PERF_HEADER_FIXED_SIZE, payload, payload_len);
    }
    if (aligned_size > total_raw) {
        perf_zero(dst + total_raw, aligned_size - total_raw);
    }

    return (LONG)aligned_size;
}

WASM_EXPORT
NTSTATUS perf_record_validate(ULONG rec_ptr, ULONG rec_len) {
    const BYTE *rec;
    ULONG marker;
    USHORT size;
    USHORT hook_id;

    if (rec_ptr == 0u || rec_len < PERF_HEADER_FIXED_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    rec = (const BYTE *)(uintptr_t)rec_ptr;
    marker = read_u32_le(rec + 0);
    if (marker != PERFINFO_TRACE_MARKER) {
        return STATUS_INVALID_PARAMETER;
    }
    size = read_u16_le(rec + 4);
    hook_id = read_u16_le(rec + 6);
    if (size < PERF_HEADER_FIXED_SIZE || size > rec_len) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((size & (DEFAULT_TRACE_ALIGNMENT - 1u)) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    if (hook_id == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

/*
 * Parses a PERFINFO_TRACE_HEADER into 9 DWORDs at out_meta_ptr:
 *   [0] marker
 *   [1] size (aligned record size)
 *   [2] hook_id
 *   [3] group (hook_id & 0xFF00)
 *   [4] type  (hook_id & 0x00FF)
 *   [5] ts_lo
 *   [6] ts_hi
 *   [7] payload_len (size - PERF_HEADER_FIXED_SIZE)
 *   [8] payload_offset (PERF_HEADER_FIXED_SIZE)
 */
WASM_EXPORT
NTSTATUS perf_record_parse(ULONG rec_ptr, ULONG rec_len, ULONG out_meta_ptr) {
    NTSTATUS status;
    const BYTE *rec;
    BYTE *out;
    USHORT size;
    USHORT hook_id;

    status = perf_record_validate(rec_ptr, rec_len);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    if (out_meta_ptr == 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    rec = (const BYTE *)(uintptr_t)rec_ptr;
    out = (BYTE *)(uintptr_t)out_meta_ptr;
    size = read_u16_le(rec + 4);
    hook_id = read_u16_le(rec + 6);

    write_u32_le(out + 0, read_u32_le(rec + 0));
    write_u32_le(out + 4, (ULONG)size);
    write_u32_le(out + 8, (ULONG)hook_id);
    write_u32_le(out + 12, (ULONG)(hook_id & 0xFF00u));
    write_u32_le(out + 16, (ULONG)(hook_id & 0x00FFu));
    write_u32_le(out + 20, read_u32_le(rec + 8));
    write_u32_le(out + 24, read_u32_le(rec + 12));
    write_u32_le(out + 28, (ULONG)(size - PERF_HEADER_FIXED_SIZE));
    write_u32_le(out + 32, PERF_HEADER_FIXED_SIZE);

    return STATUS_SUCCESS;
}

/* ---- Ring buffer APIs ---- */

WASM_EXPORT
NTSTATUS perf_ring_write(USHORT hook_id, ULONG ts_lo, ULONG ts_hi,
                         ULONG payload_ptr, ULONG payload_len) {
    NTSTATUS status;
    ensure_init();

    status = perf_hook_validate(hook_id, payload_len);
    if (status != STATUS_SUCCESS) {
        return status;
    }
    if (!is_hook_enabled_internal(hook_id)) {
        return STATUS_UNSUCCESSFUL;
    }
    return ring_write_internal(hook_id, ts_lo, ts_hi,
                               (const void *)(uintptr_t)payload_ptr,
                               payload_len);
}

WASM_EXPORT
ULONG perf_ring_peek_size(void) {
    ensure_init();
    if (ring_skip_wrap_marker() < PERF_HEADER_FIXED_SIZE) {
        return 0u;
    }
    return (ULONG)read_u16_le(&g_ring_buf[g_state.ReadOffset + 4u]);
}

WASM_EXPORT
LONG perf_ring_read(ULONG dst_ptr, ULONG dst_cap) {
    ULONG rec_size;
    ensure_init();

    if (ring_skip_wrap_marker() < PERF_HEADER_FIXED_SIZE) {
        return 0;
    }
    rec_size = (ULONG)read_u16_le(&g_ring_buf[g_state.ReadOffset + 4u]);
    if (rec_size < PERF_HEADER_FIXED_SIZE || rec_size > g_state.UsedBytes) {
        return (LONG)STATUS_UNSUCCESSFUL;
    }
    if (dst_ptr == 0u || dst_cap < rec_size) {
        return (LONG)STATUS_BUFFER_TOO_SMALL;
    }

    perf_copy((void *)(uintptr_t)dst_ptr, &g_ring_buf[g_state.ReadOffset], rec_size);
    g_state.ReadOffset = (g_state.ReadOffset + rec_size) & (PERF_RING_CAPACITY - 1u);
    g_state.UsedBytes -= rec_size;
    g_state.EventsRead++;

    return (LONG)rec_size;
}

WASM_EXPORT
void perf_ring_clear(void) {
    ensure_init();
    g_state.ReadOffset = 0u;
    g_state.WriteOffset = 0u;
    g_state.UsedBytes = 0u;
}

WASM_EXPORT
ULONG perf_ring_get_capacity(void) {
    return PERF_RING_CAPACITY;
}

WASM_EXPORT
ULONG perf_ring_get_used(void) {
    ensure_init();
    return g_state.UsedBytes;
}

WASM_EXPORT
ULONG perf_ring_get_free(void) {
    ensure_init();
    return PERF_RING_CAPACITY - g_state.UsedBytes;
}

WASM_EXPORT
ULONG perf_ring_get_overflow_count(void) {
    ensure_init();
    return g_state.EventsLost;
}

WASM_EXPORT
ULONG perf_ring_get_bytes_lost(void) {
    ensure_init();
    return g_state.BytesLost;
}

/* ---- Sampled profile cache (base/ntos/perf/hooks.c) ---- */

WASM_EXPORT
NTSTATUS perf_profile_configure(ULONG source, ULONG interval, BYTE caching_enabled) {
    ensure_init();
    if (source >= PROFILE_SOURCE_MAXIMUM || interval == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    g_profile_source_requested = source;
    g_profile_interval = interval;
    g_profile_caching = (caching_enabled != 0u) ? TRUE : FALSE;
    if (g_global_mask_ptr != NULL && is_group_on_in_mask(PERF_PROFILE, g_global_mask_ptr)) {
        g_profile_source_active = source;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS perf_profile_flush(ULONG ts_lo, ULONG ts_hi) {
    ULONG payload_len;
    NTSTATUS status;
    ensure_init();

    if (g_profile_cache.Entries == 0u) {
        return STATUS_SUCCESS;
    }
    payload_len = 4u + g_profile_cache.Entries *
                       sizeof(PERFINFO_SAMPLED_PROFILE_INFORMATION);
    status = ring_write_internal(PERFINFO_LOG_TYPE_SAMPLED_PROFILE_CACHE,
                                 ts_lo, ts_hi,
                                 &g_profile_cache, payload_len);
    g_profile_cache.Entries = 0u;
    if (status == STATUS_SUCCESS) {
        g_state.ProfileFlushes++;
    }
    return status;
}

WASM_EXPORT
NTSTATUS perf_profile_interrupt(ULONG source, ULONG thread_id, ULONG ip,
                                ULONG ts_lo, ULONG ts_hi) {
    ULONG twiddled_ip;
    ULONG i;
    PERFINFO_SAMPLED_PROFILE_INFORMATION sample;
    NTSTATUS status;
    ensure_init();

    if (!is_group_on_in_mask(PERF_PROFILE, g_global_mask_ptr) &&
        source != g_profile_source_active) {
        return STATUS_UNSUCCESSFUL;
    }

    g_state.ProfileSamples++;

    if (!g_profile_caching) {
        sample.InstructionPointer = ip;
        sample.ThreadId = thread_id;
        sample.Count = 1u;
        return ring_write_internal(PERFINFO_LOG_TYPE_SAMPLED_PROFILE,
                                   ts_lo, ts_hi,
                                   &sample, sizeof(sample));
    }

    /* x86 coalescing from hooks.c: clear low 2 bits for more cache hits in loops. */
    twiddled_ip = ip & ~3u;
    for (i = 0; i < g_profile_cache.Entries; i++) {
        if (g_profile_cache.Sample[i].ThreadId == thread_id &&
            (g_profile_cache.Sample[i].InstructionPointer & ~3u) == twiddled_ip) {
            g_profile_cache.Sample[i].Count++;
            return STATUS_SUCCESS;
        }
    }

    if (g_profile_cache.Entries < PERFINFO_SAMPLED_PROFILE_CACHE_MAX) {
        i = g_profile_cache.Entries;
        g_profile_cache.Sample[i].InstructionPointer = ip;
        g_profile_cache.Sample[i].ThreadId = thread_id;
        g_profile_cache.Sample[i].Count = 1u;
        g_profile_cache.Entries++;
        return STATUS_SUCCESS;
    }

    status = perf_profile_flush(ts_lo, ts_hi);
    g_profile_cache.Sample[0].InstructionPointer = ip;
    g_profile_cache.Sample[0].ThreadId = thread_id;
    g_profile_cache.Sample[0].Count = 1u;
    g_profile_cache.Entries = 1u;
    return status;
}

WASM_EXPORT
ULONG perf_profile_get_cache_entries(void) {
    ensure_init();
    return g_profile_cache.Entries;
}

/* ---- PerfInfoLogDpc / PerfInfoLogInterrupt (base/ntos/perf/hooks.c) ---- */

WASM_EXPORT
NTSTATUS perf_log_dpc(ULONG dpc_routine, ULONG init_ts_lo, ULONG init_ts_hi,
                      ULONG end_ts_lo, ULONG end_ts_hi) {
    PERFINFO_DPC_INFORMATION info;
    ensure_init();
    if (!is_hook_enabled_internal(PERFINFO_LOG_TYPE_DPC)) {
        return STATUS_UNSUCCESSFUL;
    }
    info.InitialTimeLo = init_ts_lo;
    info.InitialTimeHi = init_ts_hi;
    info.DpcRoutine = dpc_routine;
    return ring_write_internal(PERFINFO_LOG_TYPE_DPC, end_ts_lo, end_ts_hi,
                               &info, sizeof(info));
}

WASM_EXPORT
NTSTATUS perf_log_interrupt(ULONG isr_routine, ULONG ret_val,
                            ULONG init_ts_lo, ULONG init_ts_hi,
                            ULONG end_ts_lo, ULONG end_ts_hi) {
    PERFINFO_INTERRUPT_INFORMATION info;
    ensure_init();
    if (!is_hook_enabled_internal(PERFINFO_LOG_TYPE_INTERRUPT)) {
        return STATUS_UNSUCCESSFUL;
    }
    info.InitialTimeLo = init_ts_lo;
    info.InitialTimeHi = init_ts_hi;
    info.ServiceRoutine = isr_routine;
    info.ReturnValue = ret_val;
    return ring_write_internal(PERFINFO_LOG_TYPE_INTERRUPT, end_ts_lo, end_ts_hi,
                               &info, sizeof(info));
}

/* ---- FileObject hash helpers (base/ntos/perf/hooks.c) ---- */

#define RNDM_CONSTANT 314159269u
#define RNDM_PRIME    1000000007u

WASM_EXPORT
ULONG perf_calc_hash(ULONG key_ptr, ULONG key_len) {
    const BYTE *cp = (const BYTE *)(uintptr_t)key_ptr;
    ULONG conv_key = 0u;
    ULONG prod;
    LONG sprod;
    ULONG i;

    if (key_ptr == 0u || key_len == 0u) {
        return 0u;
    }
    for (i = 0; i < key_len; i++) {
        conv_key = 37u * conv_key + (ULONG)(signed char)cp[i];
    }
    prod = RNDM_CONSTANT * conv_key;
    sprod = (LONG)prod;
    if (sprod < 0) {
        /* Handle INT32_MIN without signed overflow. */
        prod = (ULONG)(-(sprod + 1)) + 1u;
    } else {
        prod = (ULONG)sprod;
    }
    return prod % RNDM_PRIME;
}

WASM_EXPORT
void perf_file_hash_reset(void) {
    ensure_init();
    perf_zero(g_file_hash, sizeof(g_file_hash));
    g_file_hash_count = 0u;
}

WASM_EXPORT
BOOLEAN perf_file_hash_add(ULONG obj_key) {
    BYTE key_bytes[4];
    ULONG idx;
    ULONG i;
    ensure_init();

    if (obj_key == 0u) {
        return FALSE;
    }
    write_u32_le(key_bytes, obj_key);
    idx = perf_calc_hash((ULONG)(uintptr_t)key_bytes, 4u) % PERF_FILE_HASH_SIZE;

    for (i = 0; i < PERF_FILE_HASH_SIZE; i++) {
        if (g_file_hash[idx] == 0u) {
            g_file_hash[idx] = obj_key;
            g_file_hash_count++;
            return TRUE;
        }
        if (g_file_hash[idx] == obj_key) {
            return TRUE;
        }
        idx = (idx + 1u) % PERF_FILE_HASH_SIZE;
    }
    return FALSE;
}

WASM_EXPORT
BOOLEAN perf_file_hash_contains(ULONG obj_key) {
    BYTE key_bytes[4];
    ULONG idx;
    ULONG i;
    ensure_init();

    if (obj_key == 0u) {
        return FALSE;
    }
    write_u32_le(key_bytes, obj_key);
    idx = perf_calc_hash((ULONG)(uintptr_t)key_bytes, 4u) % PERF_FILE_HASH_SIZE;

    for (i = 0; i < PERF_FILE_HASH_SIZE; i++) {
        if (g_file_hash[idx] == 0u) {
            return FALSE;
        }
        if (g_file_hash[idx] == obj_key) {
            return TRUE;
        }
        idx = (idx + 1u) % PERF_FILE_HASH_SIZE;
    }
    return FALSE;
}

WASM_EXPORT
ULONG perf_file_hash_count(void) {
    ensure_init();
    return g_file_hash_count;
}

/* ---- Trace buffer header & stats query ---- */

/*
 * Writes 10 DWORDs representing PERFINFO_TRACEBUF_HEADER summary at out_ptr:
 *   [0] major_version (34)
 *   [1] minor_version (0)
 *   [2] buffer_flag (FLAG_CYCLE_COUNT)
 *   [3] logger_counts
 *   [4] start_location
 *   [5] init_ts_lo
 *   [6] init_ts_hi
 *   [7] stop_ts_lo
 *   [8] stop_ts_hi
 *   [9] global_groupmask_combined
 */
WASM_EXPORT
NTSTATUS perf_get_tracebuf_header_info(ULONG out_ptr) {
    BYTE *out;
    ensure_init();
    if (out_ptr == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    out = (BYTE *)(uintptr_t)out_ptr;
    write_u32_le(out + 0, (ULONG)g_state.MajorVersion);
    write_u32_le(out + 4, (ULONG)g_state.MinorVersion);
    write_u32_le(out + 8, g_state.BufferFlag);
    write_u32_le(out + 12, g_state.LoggerCounts);
    write_u32_le(out + 16, g_state.StartLocation);
    write_u32_le(out + 20, g_state.InitTsLo);
    write_u32_le(out + 24, g_state.InitTsHi);
    write_u32_le(out + 28, g_state.StopTsLo);
    write_u32_le(out + 32, g_state.StopTsHi);
    write_u32_le(out + 36, g_global_mask.CombinedMasks);
    return STATUS_SUCCESS;
}

/*
 * Writes 12 DWORDs of runtime stats at out_ptr:
 *   [0]  active (0/1)
 *   [1]  events_written
 *   [2]  events_read
 *   [3]  events_lost
 *   [4]  bytes_written
 *   [5]  bytes_lost
 *   [6]  ring_capacity
 *   [7]  ring_used
 *   [8]  hooks_registered
 *   [9]  profile_samples
 *   [10] profile_flushes
 *   [11] file_hash_count
 */
WASM_EXPORT
NTSTATUS perf_get_stats(ULONG out_ptr) {
    BYTE *out;
    ensure_init();
    if (out_ptr == 0u) {
        return STATUS_INVALID_PARAMETER;
    }
    out = (BYTE *)(uintptr_t)out_ptr;
    write_u32_le(out + 0, (g_global_mask_ptr != NULL) ? 1u : 0u);
    write_u32_le(out + 4, g_state.EventsWritten);
    write_u32_le(out + 8, g_state.EventsRead);
    write_u32_le(out + 12, g_state.EventsLost);
    write_u32_le(out + 16, g_state.BytesWritten);
    write_u32_le(out + 20, g_state.BytesLost);
    write_u32_le(out + 24, g_state.RingCapacity);
    write_u32_le(out + 28, g_state.UsedBytes);
    write_u32_le(out + 32, g_hook_count);
    write_u32_le(out + 36, g_state.ProfileSamples);
    write_u32_le(out + 40, g_state.ProfileFlushes);
    write_u32_le(out + 44, g_file_hash_count);
    return STATUS_SUCCESS;
}
