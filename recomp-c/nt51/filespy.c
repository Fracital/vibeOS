/*
 * Standalone freestanding C->WASM port of NT 5.1 FileSpy FS Filter driver
 * (filespy.sys) IRP/FastIO/FsFilter logging, sequence tracking, name-cache
 * hashing, and statistics helpers.
 *
 * Source references under NT 5.1 XPSP1:
 *   base/fs/fltsamples/filespy/filter/filespy.h
 *   base/fs/fltsamples/filespy/filter/fspydef.h
 *   base/fs/fltsamples/filespy/filter/fspykern.h
 *   base/fs/fltsamples/filespy/filter/fspyhash.c
 *   base/fs/fltsamples/filespy/filter/fspylib.c
 *   base/fs/fltsamples/filespy/lib/filespylib.h
 *   base/fs/fltsamples/filespy/lib/fsfilteroperationnames.c
 *   base/ntos/inc/io.h
 *   public/sdk/inc/devioctl.h
 *   public/ifskit/inc/ntifs.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Version and attach modes (filespy.h) */
#define FILESPY_MAJ_VERSION             1U
#define FILESPY_MIN_VERSION             0U
#define FILESPY_ATTACH_ON_DEMAND        1U
#define FILESPY_ATTACH_ALL_VOLUMES      2U

/* Hash table size (fspydef.h) - MUST be a power of 2 */
#define HASH_SIZE                       128U

/* Default registry limits (fspykern.h) */
#define DEFAULT_MAX_RECORDS_TO_ALLOCATE 100U
#define DEFAULT_MAX_NAMES_TO_ALLOCATE   100U

/* RECORD_TYPE_FLAGS (filespy.h) */
#define RECORD_TYPE_NORMAL                  0x00000000U
#define RECORD_TYPE_IRP                     0x00000001U
#define RECORD_TYPE_FASTIO                  0x00000002U
#define RECORD_TYPE_FS_FILTER_OP            0x00000003U
#define RECORD_TYPE_OUT_OF_MEMORY           0x10000000U
#define RECORD_TYPE_EXCEED_MEMORY_ALLOWANCE 0x20000000U
#define RECORD_TYPE_STATIC                  0x80000000U

/* RECORD_LIST_FLAGS (filespy.h) */
#define RLFL_SYNC_TO_DISPATCH           0x00000001U
#define RLFL_IS_DIRECTORY               0x00000002U

/* NAME_LOOKUP_FLAGS (fspykern.h) */
#define NLFL_ONLY_CHECK_CACHE           0x00000001U
#define NLFL_NO_LOOKUP                  0x00000002U
#define NLFL_IN_CREATE                  0x00000004U
#define NLFL_OPEN_BY_ID                 0x00000008U
#define NLFL_OPEN_TARGET_DIR            0x00000010U

/* FSPY_DEV_FLAGS (fspykern.h) */
#define FSPY_DEV_IS_VOLUME              0x00000001U
#define FSPY_DEV_LOG_THIS_DEVICE        0x00000002U

/* CONTROL_DEVICE_STATE (fspykern.h) */
#define CONTROL_STATE_OPENED            0U
#define CONTROL_STATE_CLOSED            1U
#define CONTROL_STATE_CLEANING_UP       2U

/* Supported device types (public/sdk/inc/devioctl.h, fspykern.h) */
#define FILE_DEVICE_CD_ROM_FILE_SYSTEM  0x00000003U
#define FILE_DEVICE_DISK_FILE_SYSTEM    0x00000008U
#define FILE_DEVICE_NETWORK_FILE_SYSTEM 0x00000014U

/* IRP_MJ_* codes (filespylib.h) */
#define IRP_MJ_CREATE                   0x00U
#define IRP_MJ_CLOSE                    0x02U
#define IRP_MJ_SET_INFORMATION          0x06U
#define IRP_MJ_MAXIMUM_FUNCTION         0x1BU

/* IRP, stack, create, and info-class flags (public/ifskit/inc/ntifs.h) */
#define IRP_PAGING_IO                   0x00000002U
#define SL_OPEN_TARGET_DIRECTORY        0x04U
#define FILE_OPEN_BY_FILE_ID            0x00002000U
#define FILE_RENAME_INFORMATION         10U

/* FASTIO_TYPE (filespylib.h) */
#define FASTIO_CHECK_IF_POSSIBLE        1U
#define FASTIO_QUERY_OPEN               22U
#define FASTIO_MAX_OPERATION            FASTIO_QUERY_OPEN

/* FS_FILTER_* callback operations (base/ntos/inc/io.h) */
#define FS_FILTER_RELEASE_FOR_CC_FLUSH              0xFAU
#define FS_FILTER_ACQUIRE_FOR_CC_FLUSH              0xFBU
#define FS_FILTER_RELEASE_FOR_MOD_WRITE             0xFCU
#define FS_FILTER_ACQUIRE_FOR_MOD_WRITE             0xFDU
#define FS_FILTER_RELEASE_FOR_SECTION_SYNCHRONIZATION 0xFEU
#define FS_FILTER_ACQUIRE_FOR_SECTION_SYNCHRONIZATION 0xFFU

/* NT_SUCCESS(Status) */
#define NT_SUCCESS_STATUS(s)            (((int32_t)(s)) >= 0)

/* HASH_FUNC(FileObject) from fspyhash.c */
#define HASH_FUNC(fo)                   (((fo) >> 8) & (HASH_SIZE - 1U))

/* Static capacities (kept off the 64 KiB wasm stack) */
#define RING_CAPACITY                   256U
#define NAME_NODE_CAPACITY              256U
#define INVALID_NODE                    0xFFFFFFFFU

/* Stat IDs returned by filespy_get_stat() */
#define STAT_CONTEXT_SEARCHES           0U
#define STAT_CONTEXT_FOUND              1U
#define STAT_CONTEXT_CREATED            2U
#define STAT_CONTEXT_TEMPORARY          3U
#define STAT_CONTEXT_DUPLICATE_FREES    4U
#define STAT_CONTEXT_CTX_CB_FREES       5U
#define STAT_CONTEXT_NON_DEFERRED_FREES 6U
#define STAT_CONTEXT_DEFERRED_FREES     7U
#define STAT_CONTEXT_DELETE_ALLS        8U
#define STAT_CONTEXTS_NOT_SUPPORTED     9U
#define STAT_CONTEXTS_NOT_FOUND_LIST    10U
#define STAT_RECORDS_ALLOCATED          11U
#define STAT_NAMES_ALLOCATED            12U
#define STAT_LOG_SEQUENCE_NUMBER        13U
#define STAT_RING_DROPPED               14U
#define STAT_STATIC_BUFFER_IN_USE       15U

/* Field IDs for filespy_log_peek_field() */
#define FIELD_SEQ                       0U
#define FIELD_RECORD_TYPE               1U
#define FIELD_OP_CODE                   2U
#define FIELD_MINOR_CODE                3U
#define FIELD_IRP_FLAGS                 4U
#define FIELD_FILE_OBJECT               5U
#define FIELD_DEVICE_OBJECT             6U
#define FIELD_STATUS                    7U
#define FIELD_INFO_OR_LENGTH            8U
#define FIELD_LOOKUP_FLAGS              9U
#define FIELD_WAIT_FLAG                 10U

typedef struct _FSPY_LOG_ENTRY {
    uint32_t seq;
    uint32_t record_type;
    uint32_t op_code;
    uint32_t minor_code;
    uint32_t irp_flags;
    uint32_t file_object;
    uint32_t device_object;
    int32_t status;
    uint32_t info_or_length;
    uint32_t lookup_flags;
    uint32_t wait_flag;
} FSPY_LOG_ENTRY;

/* Intrusive index-based bucket node modeled on HASH_ENTRY in fspyhash.c */
typedef struct _FSPY_NAME_NODE {
    uint32_t next;
    uint32_t prev;
    uint32_t file_object;
    uint32_t name_hash;
    uint32_t name_len;
    uint32_t in_use;
} FSPY_NAME_NODE;

/* Global state (static so zero stack pressure and zero imports) */
static uint32_t g_control_device_state;
static uint32_t g_log_sequence_number;
static uint32_t g_max_records_to_allocate;
static uint32_t g_records_allocated;
static uint32_t g_max_names_to_allocate;
static uint32_t g_names_allocated;
static uint32_t g_static_buffer_in_use;
static uint32_t g_ring_dropped;

/* FILESPY_STATISTICS fields (filespy.h) */
static uint32_t g_total_context_searches;
static uint32_t g_total_context_found;
static uint32_t g_total_context_created;
static uint32_t g_total_context_temporary;
static uint32_t g_total_context_duplicate_frees;
static uint32_t g_total_context_ctx_cb_frees;
static uint32_t g_total_context_non_deferred_frees;
static uint32_t g_total_context_deferred_frees;
static uint32_t g_total_context_delete_alls;
static uint32_t g_total_contexts_not_supported;
static uint32_t g_total_contexts_not_found_in_list;

/* Ring buffer mirroring gOutputBufferList in fspylib.c */
static FSPY_LOG_ENTRY g_ring[RING_CAPACITY];
static uint32_t g_ring_head;
static uint32_t g_ring_tail;
static uint32_t g_ring_count;
static FSPY_LOG_ENTRY g_last_popped;

/* Name hash table mirroring gHashTable/gHashCurrentCounters/gHashMaxCounters */
static uint32_t g_hash_head[HASH_SIZE];
static uint32_t g_hash_current_counters[HASH_SIZE];
static uint32_t g_hash_max_counters[HASH_SIZE];
static FSPY_NAME_NODE g_name_nodes[NAME_NODE_CAPACITY];
static uint32_t g_free_name_head;

static void clear_log_entry(FSPY_LOG_ENTRY *e) {
    e->seq = 0U;
    e->record_type = 0U;
    e->op_code = 0U;
    e->minor_code = 0U;
    e->irp_flags = 0U;
    e->file_object = 0U;
    e->device_object = 0U;
    e->status = 0;
    e->info_or_length = 0U;
    e->lookup_flags = 0U;
    e->wait_flag = 0U;
}

static void init_name_pool(void) {
    uint32_t i;
    for (i = 0U; i < HASH_SIZE; i++) {
        g_hash_head[i] = INVALID_NODE;
        g_hash_current_counters[i] = 0U;
        g_hash_max_counters[i] = 0U;
    }
    for (i = 0U; i < NAME_NODE_CAPACITY; i++) {
        g_name_nodes[i].next = (i + 1U < NAME_NODE_CAPACITY) ? (i + 1U) : INVALID_NODE;
        g_name_nodes[i].prev = INVALID_NODE;
        g_name_nodes[i].file_object = 0U;
        g_name_nodes[i].name_hash = 0U;
        g_name_nodes[i].name_len = 0U;
        g_name_nodes[i].in_use = 0U;
    }
    g_free_name_head = 0U;
    g_names_allocated = 0U;
}

static uint32_t alloc_name_node(void) {
    uint32_t idx;
    if (g_names_allocated >= g_max_names_to_allocate) {
        return INVALID_NODE;
    }
    if (g_free_name_head == INVALID_NODE) {
        return INVALID_NODE;
    }
    idx = g_free_name_head;
    g_free_name_head = g_name_nodes[idx].next;
    g_name_nodes[idx].next = INVALID_NODE;
    g_name_nodes[idx].prev = INVALID_NODE;
    g_name_nodes[idx].in_use = 1U;
    g_names_allocated++;
    return idx;
}

static void free_name_node(uint32_t idx) {
    g_name_nodes[idx].in_use = 0U;
    g_name_nodes[idx].file_object = 0U;
    g_name_nodes[idx].name_hash = 0U;
    g_name_nodes[idx].name_len = 0U;
    g_name_nodes[idx].prev = INVALID_NODE;
    g_name_nodes[idx].next = g_free_name_head;
    g_free_name_head = idx;
    if (g_names_allocated > 0U) {
        g_names_allocated--;
    }
}

static uint32_t bucket_find(uint32_t bucket, uint32_t file_object) {
    uint32_t cur = g_hash_head[bucket];
    while (cur != INVALID_NODE) {
        if (g_name_nodes[cur].file_object == file_object) {
            return cur;
        }
        cur = g_name_nodes[cur].next;
    }
    return INVALID_NODE;
}

/* Public exported API */

WASM_EXPORT void filespy_init(void) {
    uint32_t i;

    g_control_device_state = CONTROL_STATE_OPENED;
    g_log_sequence_number = 0U;
    g_max_records_to_allocate = DEFAULT_MAX_RECORDS_TO_ALLOCATE;
    g_records_allocated = 0U;
    g_max_names_to_allocate = DEFAULT_MAX_NAMES_TO_ALLOCATE;
    g_static_buffer_in_use = 0U;
    g_ring_dropped = 0U;

    g_total_context_searches = 0U;
    g_total_context_found = 0U;
    g_total_context_created = 0U;
    g_total_context_temporary = 0U;
    g_total_context_duplicate_frees = 0U;
    g_total_context_ctx_cb_frees = 0U;
    g_total_context_non_deferred_frees = 0U;
    g_total_context_deferred_frees = 0U;
    g_total_context_delete_alls = 0U;
    g_total_contexts_not_supported = 0U;
    g_total_contexts_not_found_in_list = 0U;

    g_ring_head = 0U;
    g_ring_tail = 0U;
    g_ring_count = 0U;
    for (i = 0U; i < RING_CAPACITY; i++) {
        clear_log_entry(&g_ring[i]);
    }
    clear_log_entry(&g_last_popped);

    init_name_pool();
}

WASM_EXPORT uint32_t filespy_get_version(void) {
    return (FILESPY_MAJ_VERSION << 16) | FILESPY_MIN_VERSION;
}

WASM_EXPORT uint32_t filespy_round_to_size(uint32_t length, uint32_t alignment) {
    if (alignment == 0U) {
        return length;
    }
    return (length + (alignment - 1U)) & ~(alignment - 1U);
}

WASM_EXPORT void filespy_set_control_state(uint32_t state) {
    if (state <= CONTROL_STATE_CLEANING_UP) {
        g_control_device_state = state;
    }
}

WASM_EXPORT uint32_t filespy_get_control_state(void) {
    return g_control_device_state;
}

WASM_EXPORT void filespy_set_max_records(uint32_t max_records) {
    if (max_records > RING_CAPACITY) {
        max_records = RING_CAPACITY;
    }
    g_max_records_to_allocate = max_records;
}

WASM_EXPORT void filespy_set_max_names(uint32_t max_names) {
    if (max_names > NAME_NODE_CAPACITY) {
        max_names = NAME_NODE_CAPACITY;
    }
    g_max_names_to_allocate = max_names;
}

/* IS_SUPPORTED_DEVICE_TYPE from fspykern.h */
WASM_EXPORT uint32_t filespy_is_supported_device_type(uint32_t device_type) {
    if (device_type == FILE_DEVICE_DISK_FILE_SYSTEM ||
        device_type == FILE_DEVICE_CD_ROM_FILE_SYSTEM ||
        device_type == FILE_DEVICE_NETWORK_FILE_SYSTEM) {
        return 1U;
    }
    return 0U;
}

/* SHOULD_LOG from fspykern.h */
WASM_EXPORT uint32_t filespy_should_log(uint32_t dev_flags) {
    return (g_control_device_state == CONTROL_STATE_OPENED &&
            (dev_flags & FSPY_DEV_LOG_THIS_DEVICE) != 0U) ? 1U : 0U;
}

/* GET_RECORD_TYPE from filespy.h */
WASM_EXPORT uint32_t filespy_get_record_type(uint32_t record_type_flags) {
    return record_type_flags & 0x0000FFFFU;
}

WASM_EXPORT uint32_t filespy_is_valid_irp_major(uint32_t major_fn) {
    return (major_fn <= IRP_MJ_MAXIMUM_FUNCTION) ? 1U : 0U;
}

WASM_EXPORT uint32_t filespy_is_valid_fastio(uint32_t fastio_type) {
    return (fastio_type >= FASTIO_CHECK_IF_POSSIBLE &&
            fastio_type <= FASTIO_MAX_OPERATION) ? 1U : 0U;
}

/* Valid FS_FILTER_* values from base/ntos/inc/io.h and fsfilteroperationnames.c */
WASM_EXPORT uint32_t filespy_is_valid_fsfilter_op(uint32_t op) {
    if (op >= FS_FILTER_RELEASE_FOR_CC_FLUSH &&
        op <= FS_FILTER_ACQUIRE_FOR_SECTION_SYNCHRONIZATION) {
        return 1U;
    }
    return 0U;
}

/* Lookup flags state machine from SpyLogIrp (fspyhash.c) */
WASM_EXPORT uint32_t filespy_classify_irp_lookup_flags(
    uint32_t major_fn,
    uint32_t irp_flags,
    uint32_t stack_flags,
    uint32_t create_options
) {
    uint32_t lookup_flags = 0U;

    switch (major_fn) {
        case IRP_MJ_CREATE:
            lookup_flags |= NLFL_IN_CREATE;
            if ((stack_flags & SL_OPEN_TARGET_DIRECTORY) != 0U) {
                lookup_flags |= NLFL_OPEN_TARGET_DIR;
            }
            if ((create_options & FILE_OPEN_BY_FILE_ID) != 0U) {
                lookup_flags |= NLFL_OPEN_BY_ID;
            }
            break;

        case IRP_MJ_CLOSE:
            lookup_flags |= NLFL_ONLY_CHECK_CACHE;
            break;

        default:
            break;
    }

    if ((irp_flags & IRP_PAGING_IO) != 0U) {
        lookup_flags |= NLFL_ONLY_CHECK_CACHE;
    }

    return lookup_flags;
}

/* Lookup flags rule from SpyLogFastIoStart (fspylib.c) */
WASM_EXPORT uint32_t filespy_classify_fastio_lookup_flags(uint32_t fastio_type) {
    if (fastio_type == FASTIO_CHECK_IF_POSSIBLE) {
        return NLFL_ONLY_CHECK_CACHE;
    }
    return 0U;
}

/* Name invalidation rule from SpyLogIrpCompletion (fspyhash.c) */
WASM_EXPORT uint32_t filespy_should_invalidate_name_on_complete(
    uint32_t major_fn,
    int32_t status,
    uint32_t file_object,
    uint32_t file_info_class
) {
    if (file_object == 0U) {
        return 0U;
    }

    switch (major_fn) {
        case IRP_MJ_CREATE:
            return (!NT_SUCCESS_STATUS(status)) ? 1U : 0U;

        case IRP_MJ_CLOSE:
            return 1U;

        case IRP_MJ_SET_INFORMATION:
            if (NT_SUCCESS_STATUS(status) &&
                file_info_class == FILE_RENAME_INFORMATION) {
                return 1U;
            }
            return 0U;

        default:
            return 0U;
    }
}

/* Sequence number assignment from SpyNewRecord (fspylib.c) */
WASM_EXPORT uint32_t filespy_next_sequence(uint32_t assigned_seq) {
    if (assigned_seq == 0U) {
        g_log_sequence_number++;
        return g_log_sequence_number;
    }
    return assigned_seq;
}

/* HASH_FUNC(FileObject) from fspyhash.c */
WASM_EXPORT uint32_t filespy_hash_file_object(uint32_t file_object) {
    return HASH_FUNC(file_object);
}

/* Name cache operations modeled on fspyhash.c */
WASM_EXPORT uint32_t filespy_name_cache_lookup(uint32_t file_object) {
    uint32_t bucket;
    uint32_t idx;

    if (file_object == 0U) {
        return 0U;
    }

    bucket = HASH_FUNC(file_object);
    g_total_context_searches++;

    idx = bucket_find(bucket, file_object);
    if (idx != INVALID_NODE) {
        g_total_context_found++;
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t filespy_name_cache_lookup_hash(uint32_t file_object) {
    uint32_t bucket;
    uint32_t idx;

    if (file_object == 0U) {
        return 0U;
    }

    bucket = HASH_FUNC(file_object);
    idx = bucket_find(bucket, file_object);
    if (idx != INVALID_NODE) {
        return g_name_nodes[idx].name_hash;
    }
    return 0U;
}

WASM_EXPORT uint32_t filespy_name_cache_insert(
    uint32_t file_object,
    uint32_t name_hash,
    uint32_t name_len
) {
    uint32_t bucket;
    uint32_t existing;
    uint32_t idx;

    if (file_object == 0U) {
        return 0U;
    }

    bucket = HASH_FUNC(file_object);
    existing = bucket_find(bucket, file_object);
    if (existing != INVALID_NODE) {
        g_name_nodes[existing].name_hash = name_hash;
        g_name_nodes[existing].name_len = name_len;
        g_total_context_duplicate_frees++;
        return 1U;
    }

    idx = alloc_name_node();
    if (idx == INVALID_NODE) {
        g_total_context_temporary++;
        return 0U;
    }

    g_name_nodes[idx].file_object = file_object;
    g_name_nodes[idx].name_hash = name_hash;
    g_name_nodes[idx].name_len = name_len;
    g_name_nodes[idx].prev = INVALID_NODE;
    g_name_nodes[idx].next = g_hash_head[bucket];
    if (g_hash_head[bucket] != INVALID_NODE) {
        g_name_nodes[g_hash_head[bucket]].prev = idx;
    }
    g_hash_head[bucket] = idx;

    g_hash_current_counters[bucket]++;
    if (g_hash_current_counters[bucket] > g_hash_max_counters[bucket]) {
        g_hash_max_counters[bucket] = g_hash_current_counters[bucket];
    }
    g_total_context_created++;
    return 1U;
}

WASM_EXPORT uint32_t filespy_name_cache_delete(uint32_t file_object) {
    uint32_t bucket;
    uint32_t idx;
    uint32_t prev;
    uint32_t next;

    if (file_object == 0U) {
        return 0U;
    }

    bucket = HASH_FUNC(file_object);
    idx = bucket_find(bucket, file_object);
    if (idx == INVALID_NODE) {
        return 0U;
    }

    prev = g_name_nodes[idx].prev;
    next = g_name_nodes[idx].next;
    if (prev != INVALID_NODE) {
        g_name_nodes[prev].next = next;
    } else {
        g_hash_head[bucket] = next;
    }
    if (next != INVALID_NODE) {
        g_name_nodes[next].prev = prev;
    }

    if (g_hash_current_counters[bucket] > 0U) {
        g_hash_current_counters[bucket]--;
    }
    g_total_context_non_deferred_frees++;
    free_name_node(idx);
    return 1U;
}

WASM_EXPORT void filespy_name_cache_delete_all(void) {
    uint32_t i;
    uint32_t cur;
    uint32_t next;

    g_total_context_delete_alls++;
    for (i = 0U; i < HASH_SIZE; i++) {
        cur = g_hash_head[i];
        while (cur != INVALID_NODE) {
            next = g_name_nodes[cur].next;
            free_name_node(cur);
            cur = next;
        }
        g_hash_head[i] = INVALID_NODE;
        g_hash_current_counters[i] = 0U;
    }
}

/* Internal ring-buffer push mirroring SpyNewRecord + SpyLog (fspylib.c) */
static uint32_t push_record(
    uint32_t assigned_seq,
    uint32_t base_type,
    uint32_t op_code,
    uint32_t minor_code,
    uint32_t irp_flags,
    uint32_t file_object,
    uint32_t device_object,
    int32_t status,
    uint32_t info_or_length,
    uint32_t lookup_flags,
    uint32_t wait_flag,
    uint32_t dev_flags
) {
    uint32_t seq;
    uint32_t record_type;
    FSPY_LOG_ENTRY *slot;

    if (!filespy_should_log(dev_flags)) {
        return 0U;
    }

    seq = filespy_next_sequence(assigned_seq);

    if (g_records_allocated >= g_max_records_to_allocate ||
        g_ring_count >= RING_CAPACITY) {
        /* Mirror SpyNewRecord static out-of-allowance fallback */
        if (g_static_buffer_in_use == 0U && g_ring_count < RING_CAPACITY) {
            g_static_buffer_in_use = 1U;
            record_type = base_type | RECORD_TYPE_STATIC | RECORD_TYPE_EXCEED_MEMORY_ALLOWANCE;
            slot = &g_ring[g_ring_tail];
            slot->seq = seq;
            slot->record_type = record_type;
            slot->op_code = op_code;
            slot->minor_code = minor_code;
            slot->irp_flags = irp_flags;
            slot->file_object = file_object;
            slot->device_object = device_object;
            slot->status = status;
            slot->info_or_length = info_or_length;
            slot->lookup_flags = lookup_flags;
            slot->wait_flag = wait_flag;
            g_ring_tail = (g_ring_tail + 1U) & (RING_CAPACITY - 1U);
            g_ring_count++;
            return seq;
        }
        g_ring_dropped++;
        return 0U;
    }

    record_type = base_type | RECORD_TYPE_NORMAL;
    slot = &g_ring[g_ring_tail];
    slot->seq = seq;
    slot->record_type = record_type;
    slot->op_code = op_code;
    slot->minor_code = minor_code;
    slot->irp_flags = irp_flags;
    slot->file_object = file_object;
    slot->device_object = device_object;
    slot->status = status;
    slot->info_or_length = info_or_length;
    slot->lookup_flags = lookup_flags;
    slot->wait_flag = wait_flag;

    g_ring_tail = (g_ring_tail + 1U) & (RING_CAPACITY - 1U);
    g_ring_count++;
    g_records_allocated++;
    return seq;
}

WASM_EXPORT uint32_t filespy_log_push_irp(
    uint32_t assigned_seq,
    uint32_t major_fn,
    uint32_t minor_fn,
    uint32_t irp_flags,
    uint32_t stack_flags,
    uint32_t create_options,
    uint32_t file_object,
    uint32_t device_object,
    int32_t status,
    uint32_t info,
    uint32_t file_info_class,
    uint32_t dev_flags
) {
    uint32_t lookup_flags;
    uint32_t seq;

    lookup_flags = filespy_classify_irp_lookup_flags(
        major_fn, irp_flags, stack_flags, create_options
    );

    /* SpyLogIrp invalidates stale name on IRP_MJ_CREATE before lookup */
    if (major_fn == IRP_MJ_CREATE && file_object != 0U) {
        filespy_name_cache_delete(file_object);
    }

    seq = push_record(
        assigned_seq,
        RECORD_TYPE_IRP,
        major_fn,
        minor_fn,
        irp_flags,
        file_object,
        device_object,
        status,
        info,
        lookup_flags,
        0U,
        dev_flags
    );

    /* SpyLogIrpCompletion invalidates name on failed CREATE, CLOSE, or rename */
    if (filespy_should_invalidate_name_on_complete(
            major_fn, status, file_object, file_info_class)) {
        filespy_name_cache_delete(file_object);
    }

    return seq;
}

WASM_EXPORT uint32_t filespy_log_push_fastio(
    uint32_t assigned_seq,
    uint32_t fastio_type,
    uint32_t file_object,
    uint32_t device_object,
    uint32_t length,
    uint32_t wait_flag,
    int32_t status,
    uint32_t dev_flags
) {
    uint32_t lookup_flags = filespy_classify_fastio_lookup_flags(fastio_type);

    return push_record(
        assigned_seq,
        RECORD_TYPE_FASTIO,
        fastio_type,
        0U,
        0U,
        file_object,
        device_object,
        status,
        length,
        lookup_flags,
        wait_flag ? 1U : 0U,
        dev_flags
    );
}

WASM_EXPORT uint32_t filespy_log_push_fsfilter(
    uint32_t assigned_seq,
    uint32_t fsfilter_op,
    uint32_t file_object,
    uint32_t device_object,
    int32_t status,
    uint32_t dev_flags
) {
    return push_record(
        assigned_seq,
        RECORD_TYPE_FS_FILTER_OP,
        fsfilter_op,
        0U,
        0U,
        file_object,
        device_object,
        status,
        0U,
        0U,
        0U,
        dev_flags
    );
}

WASM_EXPORT uint32_t filespy_log_count(void) {
    return g_ring_count;
}

WASM_EXPORT uint32_t filespy_log_pop(void) {
    FSPY_LOG_ENTRY *src;

    if (g_ring_count == 0U) {
        return 0U;
    }

    src = &g_ring[g_ring_head];
    g_last_popped.seq = src->seq;
    g_last_popped.record_type = src->record_type;
    g_last_popped.op_code = src->op_code;
    g_last_popped.minor_code = src->minor_code;
    g_last_popped.irp_flags = src->irp_flags;
    g_last_popped.file_object = src->file_object;
    g_last_popped.device_object = src->device_object;
    g_last_popped.status = src->status;
    g_last_popped.info_or_length = src->info_or_length;
    g_last_popped.lookup_flags = src->lookup_flags;
    g_last_popped.wait_flag = src->wait_flag;

    g_ring_head = (g_ring_head + 1U) & (RING_CAPACITY - 1U);
    g_ring_count--;

    /* Mirror SpyFreeRecord (fspylib.c) */
    if ((g_last_popped.record_type & RECORD_TYPE_STATIC) != 0U) {
        g_static_buffer_in_use = 0U;
    } else if (g_records_allocated > 0U) {
        g_records_allocated--;
    }

    return 1U;
}

WASM_EXPORT uint32_t filespy_log_peek_field(uint32_t field_id) {
    switch (field_id) {
        case FIELD_SEQ:             return g_last_popped.seq;
        case FIELD_RECORD_TYPE:     return g_last_popped.record_type;
        case FIELD_OP_CODE:         return g_last_popped.op_code;
        case FIELD_MINOR_CODE:      return g_last_popped.minor_code;
        case FIELD_IRP_FLAGS:       return g_last_popped.irp_flags;
        case FIELD_FILE_OBJECT:     return g_last_popped.file_object;
        case FIELD_DEVICE_OBJECT:   return g_last_popped.device_object;
        case FIELD_STATUS:          return (uint32_t)g_last_popped.status;
        case FIELD_INFO_OR_LENGTH:  return g_last_popped.info_or_length;
        case FIELD_LOOKUP_FLAGS:    return g_last_popped.lookup_flags;
        case FIELD_WAIT_FLAG:       return g_last_popped.wait_flag;
        default:                    return 0U;
    }
}

WASM_EXPORT uint32_t filespy_get_stat(uint32_t stat_id) {
    switch (stat_id) {
        case STAT_CONTEXT_SEARCHES:           return g_total_context_searches;
        case STAT_CONTEXT_FOUND:              return g_total_context_found;
        case STAT_CONTEXT_CREATED:            return g_total_context_created;
        case STAT_CONTEXT_TEMPORARY:          return g_total_context_temporary;
        case STAT_CONTEXT_DUPLICATE_FREES:    return g_total_context_duplicate_frees;
        case STAT_CONTEXT_CTX_CB_FREES:       return g_total_context_ctx_cb_frees;
        case STAT_CONTEXT_NON_DEFERRED_FREES: return g_total_context_non_deferred_frees;
        case STAT_CONTEXT_DEFERRED_FREES:     return g_total_context_deferred_frees;
        case STAT_CONTEXT_DELETE_ALLS:        return g_total_context_delete_alls;
        case STAT_CONTEXTS_NOT_SUPPORTED:     return g_total_contexts_not_supported;
        case STAT_CONTEXTS_NOT_FOUND_LIST:    return g_total_contexts_not_found_in_list;
        case STAT_RECORDS_ALLOCATED:          return g_records_allocated;
        case STAT_NAMES_ALLOCATED:            return g_names_allocated;
        case STAT_LOG_SEQUENCE_NUMBER:        return g_log_sequence_number;
        case STAT_RING_DROPPED:               return g_ring_dropped;
        case STAT_STATIC_BUFFER_IN_USE:       return g_static_buffer_in_use;
        default:                              return 0U;
    }
}

WASM_EXPORT uint32_t filespy_get_bucket_count(uint32_t bucket) {
    if (bucket >= HASH_SIZE) {
        return 0U;
    }
    return g_hash_current_counters[bucket];
}

WASM_EXPORT uint32_t filespy_get_bucket_max(uint32_t bucket) {
    if (bucket >= HASH_SIZE) {
        return 0U;
    }
    return g_hash_max_counters[bucket];
}
