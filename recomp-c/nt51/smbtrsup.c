/*
 * Standalone freestanding C -> WASM port of NT 5.1 SMB Trace Support driver
 * (smbtrsup.sys) helpers.
 *
 * Source references (Microsoft Windows XP SP1):
 *   base/fs/smbtrsup/smbtrsup.c
 *   base/fs/smbtrsup/smbtrsup.src
 *   public/internal/base/inc/smbtrsup.h
 *   public/internal/base/inc/smbtrace.h
 *
 * ABI notes:
 *   - All exported scalar parameters and return values use uint32_t to avoid
 *     wasm signext i8 ABI mismatches.
 *   - Large buffers and arenas are static globals to respect the 64 KiB wasm
 *     stack.
 *   - Static byte loops are used instead of memcpy, memset, or struct copies.
 *   - Only 32-bit arithmetic is used (no __multi3).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* smbtrsup.h: SMBTRACE_COMPONENT */
#define SMBTRACE_SERVER     0u
#define SMBTRACE_REDIRECTOR 1u
#define SMBTRACE_COMP_COUNT 2u

/* smbtrace.h: verbosity levels */
#define SMBTRACE_VERBOSITY_OFF          0u
#define SMBTRACE_VERBOSITY_SINGLE_LINE  1u
#define SMBTRACE_VERBOSITY_ERROR        2u
#define SMBTRACE_VERBOSITY_HEADER       3u
#define SMBTRACE_VERBOSITY_PARAMS       4u
#define SMBTRACE_VERBOSITY_NONESSENTIAL 5u

/* SMB header and truncation thresholds for verbosity-based capture */
#define SMB_HEADER_SIZE          32u
#define SMB_ERROR_SNAP_SIZE      64u
#define SMB_PARAMS_SNAP_SIZE     256u
#define SMB_RECORD_HEADER_SIZE   20u
#define SMB_RECORD_MAGIC         0x54424D53u /* "SMBT" little-endian */

/* smbtrsup.c: SMBTRACE_STATE */
#define TRACE_STOPPED         0u
#define TRACE_STARTING        1u
#define TRACE_START_STOP_FILE 2u
#define TRACE_START_STOP_NULL 3u
#define TRACE_APP_WAITING     4u
#define TRACE_RUNNING         5u
#define TRACE_STOPPING        6u

/* NTSTATUS values returned by smbtrsup.c */
#define STATUS_SUCCESS                0x00000000u
#define STATUS_UNSUCCESSFUL           0xC0000001u
#define STATUS_INFO_LENGTH_MISMATCH   0xC0000004u
#define STATUS_NO_MEMORY              0xC0000017u
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009Au
#define STATUS_INVALID_DEVICE_STATE   0xC0000184u

/*
 * smbtrsup.c: config packet sizes on 32-bit NT 5.1 (x86):
 *   SMBTRACE_CONFIG_PACKET_REQ:  BOOLEAN(1) + pad(3) + CLONG(4) + ULONG(4) + ULONG(4) = 16
 *   SMBTRACE_CONFIG_PACKET_RESP: ULONG(4) + ULONG(4) = 8
 *   SMBTRACE_TABLE_HEADER:       ULONG(4) + ULONG(4) + BOOLEAN(1) + pad(3) = 12
 *   SMBTRACE_TABLE_ENTRY:        ULONG(4) + ULONG(4) + ULONG(4) + PVOID(4) = 16
 */
#define SMBTRACE_CONFIG_REQ_SIZE  16u
#define SMBTRACE_CONFIG_RESP_SIZE 8u
#define SMBTRACE_HEADER_SIZE      12u
#define SMBTRACE_ENTRY_SIZE       16u

/* smbtrsup.c: pool tag 'tbmS' */
#define SMBTRACE_POOL_TAG 0x74626D53u

/* smbtrsup.c: wait object indices in SmbTraceThreadEntry */
#define NUMBER_OF_BLOCKING_OBJECTS     4u
#define INDEX_WAIT_TERMINATIONEVENT    0u
#define INDEX_WAIT_APPTERMINATIONEVENT 1u
#define INDEX_WAIT_NEEDMEMORYEVENT     2u
#define INDEX_WAIT_QUEUESEMAPHORE      3u

/* Static arena limits (32-bit freestanding environment) */
#define SMB_SCRATCH_CAP    4096u
#define SMB_ARENA_CAP      65536u
#define SMB_MAX_TABLE      128u
#define SMB_MAX_HEAP_ALLOC 128u
#define SMB_MAX_MDL_CHAIN  16u

/* Entry field selectors for smbtrsup_get_entry_field */
#define ENTRY_FIELD_BUFFER_OFFSET 0u
#define ENTRY_FIELD_SMB_LENGTH    1u
#define ENTRY_FIELD_NUMBER_MISSED 2u
#define ENTRY_FIELD_SMB_ADDRESS   3u

/* Stat selectors for smbtrsup_get_stat */
#define STAT_CAPTURED       0u
#define STAT_LOST           1u
#define STAT_GC_FREED       2u
#define STAT_NONPAGED_USED  3u
#define STAT_HEAP_USED      4u
#define STAT_TABLE_SIZE     5u
#define STAT_BUFFER_SIZE    6u
#define STAT_DEFERRED_DEREF 7u
#define STAT_HEAP_REFCNT    8u
#define STAT_GC_RUNS        9u

/* Trace level bitmask bits for smbtrsup_verbosity_allows */
#define TRACE_MASK_SINGLE_LINE  (1u << SMBTRACE_VERBOSITY_SINGLE_LINE)
#define TRACE_MASK_ERROR        (1u << SMBTRACE_VERBOSITY_ERROR)
#define TRACE_MASK_HEADER       (1u << SMBTRACE_VERBOSITY_HEADER)
#define TRACE_MASK_PARAMS       (1u << SMBTRACE_VERBOSITY_PARAMS)
#define TRACE_MASK_NONESSENTIAL (1u << SMBTRACE_VERBOSITY_NONESSENTIAL)

/* smbtrace.h: SMBTRACE_TABLE_HEADER */
typedef struct _SMBTRACE_TABLE_HEADER {
    uint32_t highest_consumed;
    uint32_t next_free;
    uint32_t application_stop;
} SmbTraceTableHeader;

/* smbtrace.h: SMBTRACE_TABLE_ENTRY */
typedef struct _SMBTRACE_TABLE_ENTRY {
    uint32_t buffer_offset;
    uint32_t smb_length;
    uint32_t number_missed;
    uint32_t smb_address;
} SmbTraceTableEntry;

/* Simple block descriptor inside PortMemoryBase for heap alloc/free/GC */
typedef struct _HEAP_BLOCK {
    uint32_t offset;
    uint32_t size;
    uint32_t in_use;
} HeapBlock;

/* MDL descriptor slice referencing scratch buffer */
typedef struct _MDL_DESC {
    uint32_t offset;
    uint32_t length;
} MdlDesc;

/* smbtrsup.c: INSTANCE_DATA (freestanding subset) */
typedef struct _INSTANCE_DATA {
    uint32_t instance_initialized;
    uint32_t single_smb_mode;
    uint32_t verbosity;
    uint32_t trace_state;
    uint32_t starters_file_object;
    uint32_t smbs_lost;

    uint32_t port_memory_size;
    uint32_t table_size;
    uint32_t header_offset;
    uint32_t table_offset;
    uint32_t heap_data_start;
    uint32_t heap_cursor;
    uint32_t heap_refcount;
    uint32_t deferred_deref_queued;

    uint32_t active;
    uint32_t transitioning;
    uint32_t need_memory_event;
    uint32_t new_smb_event;
    uint32_t done_smb_event;
    uint32_t app_termination_event;
    uint32_t termination_event;

    uint32_t stat_captured;
    uint32_t stat_gc_freed;
    uint32_t stat_gc_runs;
    uint32_t stat_nonpaged_used;
    uint32_t stat_heap_used;

    SmbTraceTableHeader header;
    SmbTraceTableEntry table[SMB_MAX_TABLE];
    HeapBlock blocks[SMB_MAX_HEAP_ALLOC];
} InstanceData;

/* Static globals (kept off the 64 KiB wasm stack) */
static uint8_t g_scratch[SMB_SCRATCH_CAP];
static uint8_t g_arena[SMBTRACE_COMP_COUNT][SMB_ARENA_CAP];
static InstanceData g_inst[SMBTRACE_COMP_COUNT];
static MdlDesc g_mdl_chain[SMB_MAX_MDL_CHAIN];
static uint32_t g_mdl_count = 0u;
static uint32_t g_discardable_locked = 0u;

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static void write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8u) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16u) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24u) & 0xFFu);
}

static uint32_t align4(uint32_t n) {
    return (n + 3u) & ~3u;
}

static uint32_t valid_comp(uint32_t component) {
    return (component < SMBTRACE_COMP_COUNT) ? 1u : 0u;
}

static void reset_instance(uint32_t component) {
    InstanceData *d = &g_inst[component];
    zero_bytes((uint8_t *)d, (uint32_t)sizeof(InstanceData));
    d->verbosity = SMBTRACE_VERBOSITY_ERROR;
    d->trace_state = TRACE_STOPPED;
    zero_bytes(g_arena[component], SMB_ARENA_CAP);
}

/*
 * Freestanding shared-memory heap allocator inside g_arena[component].
 * Mirrors RtlAllocateHeap(ID(PortMemoryHeap), 0, size) over PortMemoryBase.
 * Returns offset relative to PortMemoryBase (always >= heap_data_start > 0),
 * or 0 on allocation failure.
 */
static uint32_t arena_alloc(uint32_t component, uint32_t size) {
    InstanceData *d = &g_inst[component];
    uint32_t need = align4((size == 0u) ? 4u : size);
    uint32_t i;
    uint32_t off;

    /* First-fit reuse of previously freed blocks */
    for (i = 0u; i < SMB_MAX_HEAP_ALLOC; i++) {
        if (d->blocks[i].in_use == 0u && d->blocks[i].offset != 0u && d->blocks[i].size >= need) {
            d->blocks[i].in_use = 1u;
            d->stat_heap_used += d->blocks[i].size;
            return d->blocks[i].offset;
        }
    }

    /* Bump allocate from remaining PortMemorySize */
    off = align4(d->heap_cursor);
    if (off < d->heap_data_start || off > d->port_memory_size) {
        return 0u;
    }
    if (need > d->port_memory_size - off) {
        return 0u;
    }

    for (i = 0u; i < SMB_MAX_HEAP_ALLOC; i++) {
        if (d->blocks[i].offset == 0u) {
            d->blocks[i].offset = off;
            d->blocks[i].size = need;
            d->blocks[i].in_use = 1u;
            d->heap_cursor = off + need;
            d->stat_heap_used += need;
            return off;
        }
    }

    return 0u;
}

/*
 * Mirrors RtlFreeHeap(ID(PortMemoryHeap), 0, buffer).
 */
static void arena_free(uint32_t component, uint32_t offset) {
    InstanceData *d = &g_inst[component];
    uint32_t i;

    if (offset == 0u) {
        return;
    }

    for (i = 0u; i < SMB_MAX_HEAP_ALLOC; i++) {
        if (d->blocks[i].in_use != 0u && d->blocks[i].offset == offset) {
            d->blocks[i].in_use = 0u;
            if (d->stat_heap_used >= d->blocks[i].size) {
                d->stat_heap_used -= d->blocks[i].size;
            } else {
                d->stat_heap_used = 0u;
            }
            return;
        }
    }
}

/*
 * Mirrors SmbTraceDisconnect in base/fs/smbtrsup/smbtrsup.c.
 */
static void trace_disconnect(uint32_t component) {
    InstanceData *d = &g_inst[component];
    uint32_t i;

    if (d->done_smb_event != 0u) {
        d->done_smb_event = 0u;
    }
    d->new_smb_event = 0u;
    d->port_memory_size = 0u;
    d->heap_data_start = 0u;
    d->heap_cursor = 0u;
    d->stat_heap_used = 0u;
    for (i = 0u; i < SMB_MAX_HEAP_ALLOC; i++) {
        d->blocks[i].offset = 0u;
        d->blocks[i].size = 0u;
        d->blocks[i].in_use = 0u;
    }
}

WASM_EXPORT uint32_t smbtrsup_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t smbtrsup_get_scratch_cap(void) {
    return SMB_SCRATCH_CAP;
}

WASM_EXPORT uint32_t smbtrsup_reset(void) {
    uint32_t c;
    for (c = 0u; c < SMBTRACE_COMP_COUNT; c++) {
        reset_instance(c);
    }
    zero_bytes(g_scratch, SMB_SCRATCH_CAP);
    zero_bytes((uint8_t *)g_mdl_chain, (uint32_t)sizeof(g_mdl_chain));
    g_mdl_count = 0u;
    g_discardable_locked = 0u;
    return STATUS_SUCCESS;
}

/*
 * Port of SmbTraceInitialize (base/fs/smbtrsup/smbtrsup.c).
 */
WASM_EXPORT uint32_t smbtrsup_initialize(uint32_t component) {
    InstanceData *d;
    if (!valid_comp(component)) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    d = &g_inst[component];
    if (d->instance_initialized == 0u) {
        d->smbs_lost = 0u;
        d->heap_refcount = 0u;
        d->deferred_deref_queued = 0u;
        d->active = 0u;
        d->transitioning = 0u;
        d->trace_state = TRACE_STOPPED;
        d->verbosity = SMBTRACE_VERBOSITY_ERROR;
        d->instance_initialized = 1u;
    }
    return STATUS_SUCCESS;
}

/*
 * Port of SmbTraceTerminate (base/fs/smbtrsup/smbtrsup.c).
 */
WASM_EXPORT uint32_t smbtrsup_terminate(uint32_t component) {
    InstanceData *d;
    if (!valid_comp(component)) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    d = &g_inst[component];
    if (d->instance_initialized != 0u) {
        trace_disconnect(component);
        d->instance_initialized = 0u;
        d->active = 0u;
        d->trace_state = TRACE_STOPPED;
    }
    return STATUS_SUCCESS;
}

/*
 * First half of SmbTraceStart: validates config packet lengths, state,
 * allocates TableHeader and Table in PortMemoryBase, and enters TraceStarting.
 */
WASM_EXPORT uint32_t smbtrsup_start_step(
    uint32_t component,
    uint32_t in_len,
    uint32_t out_len,
    uint32_t single_smb_mode,
    uint32_t verbosity,
    uint32_t buffer_size,
    uint32_t table_size,
    uint32_t file_obj_id
) {
    InstanceData *d;
    uint32_t table_bytes;
    uint32_t i;

    if (!valid_comp(component)) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    d = &g_inst[component];
    if (d->instance_initialized == 0u) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    if (in_len != SMBTRACE_CONFIG_REQ_SIZE || out_len != SMBTRACE_CONFIG_RESP_SIZE) {
        return STATUS_INFO_LENGTH_MISMATCH;
    }
    if (d->trace_state != TRACE_STOPPED) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    if (verbosity > SMBTRACE_VERBOSITY_NONESSENTIAL) {
        verbosity = SMBTRACE_VERBOSITY_NONESSENTIAL;
    }
    if (table_size < 2u || table_size > SMB_MAX_TABLE) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    table_bytes = table_size * SMBTRACE_ENTRY_SIZE;
    if (buffer_size == 0u || buffer_size > SMB_ARENA_CAP) {
        return STATUS_NO_MEMORY;
    }
    if (SMBTRACE_HEADER_SIZE + table_bytes >= buffer_size) {
        return STATUS_NO_MEMORY;
    }

    g_discardable_locked = 1u;
    d->trace_state = TRACE_STARTING;
    d->single_smb_mode = (single_smb_mode != 0u) ? 1u : 0u;
    d->verbosity = verbosity;
    d->port_memory_size = buffer_size;
    d->table_size = table_size;

    zero_bytes(g_arena[component], buffer_size);
    d->header_offset = 0u;
    d->table_offset = SMBTRACE_HEADER_SIZE;
    d->heap_data_start = align4(SMBTRACE_HEADER_SIZE + table_bytes);
    d->heap_cursor = d->heap_data_start;
    d->stat_heap_used = 0u;

    for (i = 0u; i < SMB_MAX_HEAP_ALLOC; i++) {
        d->blocks[i].offset = 0u;
        d->blocks[i].size = 0u;
        d->blocks[i].in_use = 0u;
    }

    /* smbtrsup.c: HighestConsumed = 0; NextFree = 1; ApplicationStop = FALSE; */
    d->header.highest_consumed = 0u;
    d->header.next_free = 1u;
    d->header.application_stop = 0u;

    for (i = 0u; i < table_size; i++) {
        d->table[i].buffer_offset = 0u;
        d->table[i].smb_length = 0u;
        d->table[i].number_missed = 0u;
        d->table[i].smb_address = 0u;
    }

    d->smbs_lost = 0u;
    d->heap_refcount = 1u;
    d->deferred_deref_queued = 0u;
    d->new_smb_event = 1u;
    d->done_smb_event = (d->single_smb_mode != 0u) ? 1u : 0u;
    d->app_termination_event = 0u;
    d->termination_event = 0u;
    d->need_memory_event = 0u;
    d->starters_file_object = file_obj_id;
    d->stat_captured = 0u;
    d->stat_gc_freed = 0u;
    d->stat_gc_runs = 0u;
    d->stat_nonpaged_used = 0u;

    return STATUS_SUCCESS;
}

/*
 * Forward declaration for smbtrsup_finish_start.
 */
WASM_EXPORT uint32_t smbtrsup_stop(uint32_t component, uint32_t file_obj_id);

/*
 * Second half of SmbTraceStart: handles TraceStartStopFile and
 * TraceStartStopNull races discovered during initialization.
 */
WASM_EXPORT uint32_t smbtrsup_finish_start(uint32_t component) {
    InstanceData *d;
    if (!valid_comp(component)) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    d = &g_inst[component];
    if (d->trace_state == TRACE_START_STOP_FILE || d->trace_state == TRACE_START_STOP_NULL) {
        d->active = 0u;
        d->starters_file_object = 0u;
        d->heap_refcount = 0u;
        trace_disconnect(component);
        d->trace_state = TRACE_STOPPED;
        g_discardable_locked = 0u;
        return STATUS_UNSUCCESSFUL;
    }
    if (d->trace_state != TRACE_STARTING) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    d->trace_state = TRACE_RUNNING;
    d->active = 1u;
    return STATUS_SUCCESS;
}

/*
 * Combined SmbTraceStart helper for normal single-call startup.
 */
WASM_EXPORT uint32_t smbtrsup_start(
    uint32_t component,
    uint32_t in_len,
    uint32_t out_len,
    uint32_t single_smb_mode,
    uint32_t verbosity,
    uint32_t buffer_size,
    uint32_t table_size,
    uint32_t file_obj_id
) {
    uint32_t st = smbtrsup_start_step(
        component, in_len, out_len, single_smb_mode,
        verbosity, buffer_size, table_size, file_obj_id
    );
    if (st != STATUS_SUCCESS) {
        return st;
    }
    return smbtrsup_finish_start(component);
}

/*
 * Port of SmbTraceStop (base/fs/smbtrsup/smbtrsup.c).
 * file_obj_id == 0 represents an unconditional stop (FileObject == NULL).
 */
WASM_EXPORT uint32_t smbtrsup_stop(uint32_t component, uint32_t file_obj_id) {
    InstanceData *d;

    if (!valid_comp(component)) {
        return STATUS_UNSUCCESSFUL;
    }
    d = &g_inst[component];
    if (d->instance_initialized == 0u) {
        return STATUS_UNSUCCESSFUL;
    }
    if (file_obj_id != 0u && file_obj_id != d->starters_file_object) {
        return STATUS_UNSUCCESSFUL;
    }

    d->active = 0u;

    switch (d->trace_state) {
    case TRACE_STOPPED:
    case TRACE_STOPPING:
    case TRACE_START_STOP_FILE:
    case TRACE_START_STOP_NULL:
        return STATUS_UNSUCCESSFUL;

    case TRACE_STARTING:
        d->trace_state = (file_obj_id != 0u)
            ? TRACE_START_STOP_FILE
            : TRACE_START_STOP_NULL;
        return STATUS_SUCCESS;

    case TRACE_APP_WAITING:
        if (file_obj_id == 0u) {
            return STATUS_UNSUCCESSFUL;
        }
        break;

    case TRACE_RUNNING:
        if (file_obj_id == 0u) {
            d->app_termination_event = 1u;
            d->header.application_stop = 1u;
            d->trace_state = TRACE_APP_WAITING;
            return STATUS_SUCCESS;
        }
        break;

    default:
        return STATUS_UNSUCCESSFUL;
    }

    /* Thread shutdown sequence */
    d->starters_file_object = 0u;
    if (d->single_smb_mode != 0u) {
        d->done_smb_event = 1u;
    }
    d->trace_state = TRACE_STOPPING;
    d->termination_event = 1u;
    if (d->heap_refcount > 0u) {
        d->heap_refcount = 0u;
    }
    trace_disconnect(component);
    d->trace_state = TRACE_STOPPED;
    g_discardable_locked = 0u;
    return STATUS_SUCCESS;
}

/*
 * Port of SmbTraceReferenceHeap (base/fs/smbtrsup/smbtrsup.c).
 */
WASM_EXPORT uint32_t smbtrsup_ref_heap(uint32_t component) {
    InstanceData *d;
    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    if (d->trace_state != TRACE_RUNNING) {
        return 0u;
    }
    if (d->heap_refcount == 0u) {
        return 0u;
    }
    d->heap_refcount++;
    return 1u;
}

/*
 * Port of SmbTraceDereferenceHeap (base/fs/smbtrsup/smbtrsup.c).
 * When at_dpc != 0 and refcount would drop to 0, queues deferred dereference
 * instead of calling SmbTraceDisconnect inline.
 */
WASM_EXPORT uint32_t smbtrsup_deref_heap(uint32_t component, uint32_t at_dpc) {
    InstanceData *d;
    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    if (d->heap_refcount > 1u) {
        d->heap_refcount--;
        return d->heap_refcount;
    }
    if (at_dpc != 0u) {
        d->deferred_deref_queued = 1u;
        return d->heap_refcount;
    }
    if (d->heap_refcount == 1u) {
        d->heap_refcount = 0u;
        d->deferred_deref_queued = 0u;
        trace_disconnect(component);
    }
    return 0u;
}

/*
 * Deterministic verbosity/filter bitmask check.
 * Returns 1 if component is active and level_mask matches configured verbosity.
 */
WASM_EXPORT uint32_t smbtrsup_verbosity_allows(uint32_t component, uint32_t level_mask) {
    InstanceData *d;
    uint32_t allowed;
    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    if (d->verbosity == SMBTRACE_VERBOSITY_OFF) {
        return 0u;
    }
    /* Enable all bits from SINGLE_LINE (1) up through configured verbosity */
    allowed = ((1u << (d->verbosity + 1u)) - 1u) & ~1u;
    return ((level_mask & allowed) != 0u) ? 1u : 0u;
}

/*
 * Compute captured byte count for an SMB of length smb_len under the
 * component's configured verbosity level.
 */
WASM_EXPORT uint32_t smbtrsup_capture_len(uint32_t component, uint32_t smb_len) {
    InstanceData *d;
    uint32_t cap;
    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    switch (d->verbosity) {
    case SMBTRACE_VERBOSITY_OFF:
        return 0u;
    case SMBTRACE_VERBOSITY_SINGLE_LINE:
    case SMBTRACE_VERBOSITY_HEADER:
        cap = SMB_HEADER_SIZE;
        break;
    case SMBTRACE_VERBOSITY_ERROR:
        cap = SMB_ERROR_SNAP_SIZE;
        break;
    case SMBTRACE_VERBOSITY_PARAMS:
        cap = SMB_PARAMS_SNAP_SIZE;
        break;
    default:
        return smb_len;
    }
    return (smb_len < cap) ? smb_len : cap;
}

/*
 * Port of SmbTraceFreeMemory (base/fs/smbtrsup/smbtrsup.c).
 * Walks table entries from NextFree until HighestConsumed and frees any
 * lingering shared-memory buffers.
 */
WASM_EXPORT uint32_t smbtrsup_free_memory(uint32_t component) {
    InstanceData *d;
    uint32_t idx;
    uint32_t freed = 0u;

    if (!valid_comp(component)) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    d = &g_inst[component];
    if (d->table_size == 0u) {
        return STATUS_SUCCESS;
    }

    d->stat_gc_runs++;
    d->need_memory_event = 0u;

    idx = d->header.next_free;
    while (idx != d->header.highest_consumed) {
        if (d->table[idx].buffer_offset != 0u) {
            arena_free(component, d->table[idx].buffer_offset);
            d->table[idx].buffer_offset = 0u;
            freed++;
            d->stat_gc_freed++;
        }
        idx = (idx + 1u) % d->table_size;
    }

    return freed;
}

/*
 * Port of SmbTraceCompleteSrv / SmbTraceCompleteRdr + SmbTraceToClient.
 * Reads payload from g_scratch[0..smb_len), truncates according to verbosity,
 * allocates in PortMemoryBase, inserts into the ring table, tracks SmbsLost
 * and NumberMissed, and advances NextFree = (NextFree + 1) % TableSize.
 *
 * Returns STATUS_SUCCESS on capture, STATUS_NO_MEMORY on heap exhaustion,
 * STATUS_INSUFFICIENT_RESOURCES on ring-table full, or
 * STATUS_INVALID_DEVICE_STATE if tracing is not running.
 */
WASM_EXPORT uint32_t smbtrsup_submit_smb(
    uint32_t component,
    uint32_t smb_len,
    uint32_t smb_addr,
    uint32_t at_dpc
) {
    InstanceData *d;
    uint32_t snap_len;
    uint32_t buf_off;
    uint32_t idx;
    SmbTraceTableEntry *e;

    if (!valid_comp(component)) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    d = &g_inst[component];
    if (d->trace_state != TRACE_RUNNING || d->active == 0u) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    if (smb_len > SMB_SCRATCH_CAP) {
        smb_len = SMB_SCRATCH_CAP;
    }

    snap_len = smbtrsup_capture_len(component, smb_len);
    if (snap_len == 0u) {
        return STATUS_SUCCESS;
    }

    /* Check table capacity: NextFree == HighestConsumed means full */
    if (d->header.next_free == d->header.highest_consumed) {
        d->smbs_lost++;
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    /* Redirector at DPC level stages via non-paged pool before moving to heap */
    if (component == SMBTRACE_REDIRECTOR && at_dpc != 0u) {
        d->stat_nonpaged_used++;
    }

    buf_off = arena_alloc(component, snap_len);
    if (buf_off == 0u) {
        d->smbs_lost++;
        if (d->single_smb_mode == 0u) {
            d->need_memory_event = 1u;
        }
        return STATUS_NO_MEMORY;
    }

    copy_bytes(&g_arena[component][buf_off], g_scratch, snap_len);

    idx = d->header.next_free;
    e = &d->table[idx];

    e->number_missed = d->smbs_lost;
    if (e->number_missed != 0u) {
        d->smbs_lost = 0u;
    }

    /* Free any stale buffer sitting in this slot */
    if (e->buffer_offset != 0u) {
        arena_free(component, e->buffer_offset);
        e->buffer_offset = 0u;
    }

    e->buffer_offset = buf_off;
    e->smb_length = snap_len;
    /* Fast mode drops the original SMB pointer since it may already be freed */
    if (d->single_smb_mode != 0u && !(component == SMBTRACE_REDIRECTOR && at_dpc != 0u)) {
        e->smb_address = smb_addr;
    } else {
        e->smb_address = 0u;
    }

    d->header.next_free = (idx + 1u) % d->table_size;
    d->new_smb_event = 1u;
    d->stat_captured++;

    /* Slow mode frees buffer after client signals DoneSmbEvent */
    if (d->single_smb_mode != 0u) {
        d->done_smb_event = 1u;
        e->buffer_offset = 0u;
        arena_free(component, buf_off);
    }

    return STATUS_SUCCESS;
}

/*
 * Simulate the user-mode smbtrace consumer advancing HighestConsumed.
 * Returns number of entries consumed.
 */
WASM_EXPORT uint32_t smbtrsup_consume(uint32_t component, uint32_t count) {
    InstanceData *d;
    uint32_t consumed = 0u;
    uint32_t next_hc;

    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    if (d->table_size == 0u) {
        return 0u;
    }

    while (consumed < count) {
        next_hc = (d->header.highest_consumed + 1u) % d->table_size;
        if (next_hc == d->header.next_free) {
            break;
        }
        d->header.highest_consumed = next_hc;
        consumed++;
    }
    return consumed;
}

/*
 * Build a deterministic 20-byte trace record header into g_scratch[0..20).
 * Layout (little-endian uint32_t):
 *   [0]  magic (0x54424D53 = "SMBT")
 *   [4]  (component & 0xFF) | ((verbosity & 0xFF) << 8) | ((single_mode & 1) << 16)
 *   [8]  entry_index
 *   [12] number_missed
 *   [16] (captured_len & 0xFFFF) | ((orig_len & 0xFFFF) << 16)
 */
WASM_EXPORT uint32_t smbtrsup_build_record_header(
    uint32_t component,
    uint32_t entry_index,
    uint32_t orig_len
) {
    InstanceData *d;
    SmbTraceTableEntry *e;
    uint32_t meta;
    uint32_t lens;

    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    if (entry_index >= d->table_size) {
        return 0u;
    }
    e = &d->table[entry_index];

    meta = (component & 0xFFu)
         | ((d->verbosity & 0xFFu) << 8u)
         | ((d->single_smb_mode & 1u) << 16u);
    lens = (e->smb_length & 0xFFFFu)
         | ((orig_len & 0xFFFFu) << 16u);

    write_u32_le(&g_scratch[0], SMB_RECORD_MAGIC);
    write_u32_le(&g_scratch[4], meta);
    write_u32_le(&g_scratch[8], entry_index);
    write_u32_le(&g_scratch[12], e->number_missed);
    write_u32_le(&g_scratch[16], lens);
    return SMB_RECORD_HEADER_SIZE;
}

/*
 * Copy captured bytes from a table entry back into g_scratch[0..len).
 */
WASM_EXPORT uint32_t smbtrsup_read_entry_bytes(
    uint32_t component,
    uint32_t entry_index,
    uint32_t offset,
    uint32_t len
) {
    InstanceData *d;
    SmbTraceTableEntry *e;
    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    if (entry_index >= d->table_size) {
        return 0u;
    }
    e = &d->table[entry_index];
    if (e->buffer_offset == 0u || offset >= e->smb_length) {
        return 0u;
    }
    if (len > e->smb_length - offset) {
        len = e->smb_length - offset;
    }
    if (len > SMB_SCRATCH_CAP) {
        len = SMB_SCRATCH_CAP;
    }
    copy_bytes(g_scratch, &g_arena[component][e->buffer_offset + offset], len);
    return len;
}

/*
 * MDL chain helpers mirroring SmbTraceMdlLength and SmbTraceCopyMdlContiguous
 * (base/fs/smbtrsup/smbtrsup.c) over g_scratch slices.
 */
WASM_EXPORT uint32_t smbtrsup_mdl_reset(void) {
    g_mdl_count = 0u;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t smbtrsup_mdl_add(uint32_t offset, uint32_t len) {
    if (g_mdl_count >= SMB_MAX_MDL_CHAIN) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    if (offset > SMB_SCRATCH_CAP || len > SMB_SCRATCH_CAP - offset) {
        return STATUS_NO_MEMORY;
    }
    g_mdl_chain[g_mdl_count].offset = offset;
    g_mdl_chain[g_mdl_count].length = len;
    g_mdl_count++;
    return g_mdl_count;
}

WASM_EXPORT uint32_t smbtrsup_mdl_length(void) {
    uint32_t total = 0u;
    uint32_t i;
    for (i = 0u; i < g_mdl_count; i++) {
        total += g_mdl_chain[i].length;
    }
    return total;
}

WASM_EXPORT uint32_t smbtrsup_mdl_copy_contiguous(uint32_t dest_offset, uint32_t expected_len) {
    uint32_t total = smbtrsup_mdl_length();
    uint32_t dst = dest_offset;
    uint32_t i;

    if (total != expected_len) {
        return STATUS_INFO_LENGTH_MISMATCH;
    }
    if (dest_offset > SMB_SCRATCH_CAP || total > SMB_SCRATCH_CAP - dest_offset) {
        return STATUS_NO_MEMORY;
    }
    for (i = 0u; i < g_mdl_count; i++) {
        copy_bytes(&g_scratch[dst], &g_scratch[g_mdl_chain[i].offset], g_mdl_chain[i].length);
        dst += g_mdl_chain[i].length;
    }
    return total;
}

/* State and table query exports */
WASM_EXPORT uint32_t smbtrsup_get_state(uint32_t component) {
    return valid_comp(component) ? g_inst[component].trace_state : TRACE_STOPPED;
}

WASM_EXPORT uint32_t smbtrsup_is_active(uint32_t component) {
    return valid_comp(component) ? g_inst[component].active : 0u;
}

WASM_EXPORT uint32_t smbtrsup_get_header_offset(uint32_t component) {
    return valid_comp(component) ? g_inst[component].header_offset : 0u;
}

WASM_EXPORT uint32_t smbtrsup_get_table_offset(uint32_t component) {
    return valid_comp(component) ? g_inst[component].table_offset : 0u;
}

WASM_EXPORT uint32_t smbtrsup_get_highest_consumed(uint32_t component) {
    return valid_comp(component) ? g_inst[component].header.highest_consumed : 0u;
}

WASM_EXPORT uint32_t smbtrsup_get_next_free(uint32_t component) {
    return valid_comp(component) ? g_inst[component].header.next_free : 0u;
}

WASM_EXPORT uint32_t smbtrsup_get_app_stop(uint32_t component) {
    return valid_comp(component) ? g_inst[component].header.application_stop : 0u;
}

WASM_EXPORT uint32_t smbtrsup_get_pool_tag(void) {
    return SMBTRACE_POOL_TAG;
}

WASM_EXPORT uint32_t smbtrsup_get_blocking_object_count(void) {
    return NUMBER_OF_BLOCKING_OBJECTS;
}

WASM_EXPORT uint32_t smbtrsup_get_entry_field(
    uint32_t component,
    uint32_t index,
    uint32_t field
) {
    InstanceData *d;
    SmbTraceTableEntry *e;
    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    if (index >= d->table_size) {
        return 0u;
    }
    e = &d->table[index];
    switch (field) {
    case ENTRY_FIELD_BUFFER_OFFSET: return e->buffer_offset;
    case ENTRY_FIELD_SMB_LENGTH:    return e->smb_length;
    case ENTRY_FIELD_NUMBER_MISSED: return e->number_missed;
    case ENTRY_FIELD_SMB_ADDRESS:   return e->smb_address;
    default:                        return 0u;
    }
}

WASM_EXPORT uint32_t smbtrsup_get_stat(uint32_t component, uint32_t stat_id) {
    InstanceData *d;
    if (!valid_comp(component)) {
        return 0u;
    }
    d = &g_inst[component];
    switch (stat_id) {
    case STAT_CAPTURED:       return d->stat_captured;
    case STAT_LOST:           return d->smbs_lost;
    case STAT_GC_FREED:       return d->stat_gc_freed;
    case STAT_NONPAGED_USED:  return d->stat_nonpaged_used;
    case STAT_HEAP_USED:      return d->stat_heap_used;
    case STAT_TABLE_SIZE:     return d->table_size;
    case STAT_BUFFER_SIZE:    return d->port_memory_size;
    case STAT_DEFERRED_DEREF: return d->deferred_deref_queued;
    case STAT_HEAP_REFCNT:    return d->heap_refcount;
    case STAT_GC_RUNS:        return d->stat_gc_runs;
    default:                  return 0u;
    }
}
