/*
 * Standalone C->WASM port of NT 5.1 Cluster Service Checkpoint Manager (CP).
 *
 * Sources referenced under /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/service/cp/:
 *   cpp.h      - CP private prototypes, CppReadCheckpoint, CppWriteCheckpoint,
 *                CppGetCheckpointFile, CppRegisterNotify, CppRundownCheckpoints,
 *                CppRundownCheckpointById, CppDepositCheckpoint,
 *                CppRetrieveCheckpoint, CppDeleteCheckpoint, CppIsQuorumVolumeOffline
 *   registry.c - CpAddRegistryCheckpoint (RegSync key, case-insensitive duplicate
 *                check via CppAddCheckpointCallback, lowest-free ID starting at 1,
 *                retry loop Count=60 with Sleep(1000)), CppWatchRegistry
 *   crypto.c   - CpckReplicateCryptoKeys (CryptoSync key), CpckValueToCryptoKeyInfo
 *                ("Type\Name\Key" parsing), CRYPTO_KEY_INFO_VERSION (1),
 *                CRYPTO_KEY_FILE_DATA_VERSION (1), SALT_SIZE (16), IV_SIZE (8)
 *   store.c    - CppGetCheckpointFile (%08lx.CPT / %08lx.CPR naming),
 *                CppReadCheckpoint, CppWriteCheckpoint, CppIsQuorumVolumeOffline
 *                (maps failures to ERROR_NOT_READY when quorum volume is offline)
 *   notify.c   - MAX_BLOCKS_PER_GROUP ((MAXIMUM_WAIT_OBJECTS-1)/2 = 31),
 *                LAZY_CHECKPOINT (3s), NotifyAddRNB / NotifyRemoveRNB,
 *                CppRegisterNotify, CppRegNotifyThread (slot compaction & pending
 *                flush on remove), CppRundownCheckpoints, CppRundownCheckpointById
 *   send.c     - CppGetQuorumNodeId (returns (DWORD)-1 on error), CpSaveDataFile,
 *                CpGetDataFile, CpDeleteCheckpointFile (owner-change retry loop on
 *                ERROR_HOST_NODE_NOT_RESOURCE_OWNER, Count=60 transient retry loop,
 *                RPC_S_PROCNUM_OUT_OF_RANGE ignored on delete)
 *   receive.c  - CppDepositCheckpoint, CppRetrieveCheckpoint, CppDeleteCheckpoint
 *                (dwCheckpointId==0 deletes all checkpoints for resource)
 *
 * Win32 status codes verified from public/sdk/inc/winerror.h and rpcnterr.h.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Win32 / RPC status codes used by base/cluster/service/cp/ */
#define ERROR_SUCCESS                       0u
#define ERROR_INVALID_FUNCTION              1u
#define ERROR_FILE_NOT_FOUND                2u
#define ERROR_ACCESS_DENIED                 5u
#define ERROR_NOT_ENOUGH_MEMORY             8u
#define ERROR_NOT_READY                     21u
#define ERROR_INVALID_PARAMETER             87u
#define ERROR_BUSY                          170u
#define ERROR_ALREADY_EXISTS                183u
#define ERROR_MORE_DATA                     234u
#define ERROR_SWAPERROR                     999u
#define RPC_S_PROCNUM_OUT_OF_RANGE          1745u
#define RPC_X_INVALID_PIPE_OPERATION        1831u /* RPC_X_WRONG_PIPE_ORDER */
#define ERROR_HOST_NODE_NOT_RESOURCE_OWNER  5015u

/* notify.c constants */
#define CP_MAXIMUM_WAIT_OBJECTS             64u
#define CP_MAX_BLOCKS_PER_GROUP             ((CP_MAXIMUM_WAIT_OBJECTS - 1u) / 2u) /* 31 */
#define CP_LAZY_CHECKPOINT_SEC              3u
#define CP_LAZY_CHECKPOINT_MS               (CP_LAZY_CHECKPOINT_SEC * 1000u)

/* registry.c / notify.c / send.c retry constants */
#define CP_RETRY_COUNT_MAX                  60u
#define CP_RETRY_DELAY_MS                   1000u
#define CP_INVALID_NODE_ID                  0xFFFFFFFFu

/* crypto.c constants */
#define CRYPTO_KEY_INFO_VERSION             1u
#define CRYPTO_KEY_FILE_DATA_VERSION        1u
#define CP_CRYPTO_SALT_SIZE                 16u
#define CP_CRYPTO_IV_SIZE                   8u

/* Freestanding static table bounds */
#define CP_MAX_CHECKPOINTS                  64u
#define CP_MAX_NOTIFY_GROUPS                4u
#define CP_MAX_KEY_NAME                     64u
#define CP_MAX_FILENAME                     32u

/* Checkpoint kinds (store.c: .CPT vs .CPR) */
#define CP_KIND_REGISTRY                    0u
#define CP_KIND_CRYPTO                      1u

/* notify.c: NOTIFY_COMMAND */
#define CP_NOTIFY_CMD_NONE                  0u
#define CP_NOTIFY_CMD_ADD_RNB               1u
#define CP_NOTIFY_CMD_REMOVE_RNB            2u

/* Checkpoint entry flags */
#define CP_FLAG_ACTIVE                      0x00000001u
#define CP_FLAG_CRYPTO                      0x00000002u
#define CP_FLAG_NOTIFY_REGISTERED           0x00000004u
#define CP_FLAG_PENDING                     0x00000008u
#define CP_FLAG_RUNDOWN_IN_PROGRESS         0x00000010u
#define CP_FLAG_RUNDOWN_FLUSHED             0x00000020u
#define CP_FLAG_RUNDOWN_COMPLETE            0x00000040u
#define CP_FLAG_QUORUM_SYNCED               0x00000080u

/* Store metadata flags */
#define CP_STORE_META_VALID                 0x00000001u
#define CP_STORE_META_CRYPTO                0x00000002u

/* Transfer state machine (send.c / receive.c) */
#define CP_XFER_DIR_NONE                    0u
#define CP_XFER_DIR_DEPOSIT                 1u
#define CP_XFER_DIR_RETRIEVE                2u

#define CP_XFER_STATE_IDLE                  0u
#define CP_XFER_STATE_RESOLVE_OWNER         1u
#define CP_XFER_STATE_TRANSFER              2u
#define CP_XFER_STATE_RETRY_WAIT            3u
#define CP_XFER_STATE_COMMITTED             4u
#define CP_XFER_STATE_FAILED                5u

/* Statistics indices for cp_get_stat */
#define CP_STAT_REG_ADDED                   0u
#define CP_STAT_CRYPTO_ADDED                1u
#define CP_STAT_DELETED                     2u
#define CP_STAT_CHECKPOINTS_FLUSHED         3u
#define CP_STAT_DEPOSITS                    4u
#define CP_STAT_RETRIEVES                   5u
#define CP_STAT_RETRIES                     6u
#define CP_STAT_RUNDOWNS                    7u
#define CP_STAT_OWNER_CHANGES               8u
#define CP_STAT_COUNT                       9u

typedef struct CP_CHECKPOINT_ENTRY {
    uint32_t resource_id;
    uint32_t checkpoint_id;
    uint32_t kind;
    uint32_t flags;
    uint32_t prov_type;
    uint32_t sequence;
    uint32_t version;
    uint32_t data_size;
    uint32_t data_crc;
    uint32_t sig_size;
    uint32_t exch_size;
    uint32_t sec_desc_size;
    uint32_t owner_node_id;
    uint32_t last_status;
    uint32_t notify_group;
    uint32_t notify_slot;
    uint32_t timer_due_ms;
    uint32_t retry_count;
    uint8_t key_name[CP_MAX_KEY_NAME];
    uint8_t salt[CP_CRYPTO_SALT_SIZE];
    uint8_t sig_iv[CP_CRYPTO_IV_SIZE];
    uint8_t exch_iv[CP_CRYPTO_IV_SIZE];
} CP_CHECKPOINT_ENTRY;

typedef struct CP_NOTIFY_GROUP {
    uint32_t active;
    uint32_t last_command;
    uint32_t block_count;
    uint32_t slots[CP_MAX_BLOCKS_PER_GROUP];
} CP_NOTIFY_GROUP;

typedef struct CP_TRANSFER_CTX {
    uint32_t state;
    uint32_t direction;
    uint32_t resource_id;
    uint32_t checkpoint_id;
    uint32_t kind;
    uint32_t target_node_id;
    uint32_t total_bytes;
    uint32_t transferred_bytes;
    uint32_t retry_count;
    uint32_t last_status;
    uint32_t is_local;
} CP_TRANSFER_CTX;

static uint32_t g_initialized;
static uint32_t g_local_node_id;
static uint32_t g_quorum_owner_node_id;
static uint32_t g_quorum_offline;
static uint32_t g_now_ms;
static uint32_t g_global_sequence;
static uint32_t g_last_rundown_flags;
static uint32_t g_stats[CP_STAT_COUNT];

static CP_CHECKPOINT_ENTRY g_checkpoints[CP_MAX_CHECKPOINTS];
static CP_NOTIFY_GROUP g_notify_groups[CP_MAX_NOTIFY_GROUPS];
static CP_TRANSFER_CTX g_xfer;

static uint8_t g_input_buf[CP_MAX_KEY_NAME];
static uint8_t g_last_filename[CP_MAX_FILENAME];
static uint32_t g_last_filename_len;

static void cp_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void cp_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint8_t cp_to_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t cp_str_len(const uint8_t *s, uint32_t max_len) {
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        if (s[i] == 0u) {
            return i;
        }
    }
    return max_len;
}

static uint32_t cp_str_eq_ci(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        uint8_t ca = cp_to_lower(a[i]);
        uint8_t cb = cp_to_lower(b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
    }
    return 1u;
}

static uint8_t cp_hex_digit(uint32_t v) {
    v &= 0xFu;
    if (v < 10u) {
        return (uint8_t)('0' + v);
    }
    return (uint8_t)('a' + (v - 10u));
}

static void cp_clear_entry(CP_CHECKPOINT_ENTRY *e) {
    e->resource_id = 0u;
    e->checkpoint_id = 0u;
    e->kind = 0u;
    e->flags = 0u;
    e->prov_type = 0u;
    e->sequence = 0u;
    e->version = 0u;
    e->data_size = 0u;
    e->data_crc = 0u;
    e->sig_size = 0u;
    e->exch_size = 0u;
    e->sec_desc_size = 0u;
    e->owner_node_id = 0u;
    e->last_status = 0u;
    e->notify_group = 0u;
    e->notify_slot = 0u;
    e->timer_due_ms = 0u;
    e->retry_count = 0u;
    cp_zero_bytes(e->key_name, CP_MAX_KEY_NAME);
    cp_zero_bytes(e->salt, CP_CRYPTO_SALT_SIZE);
    cp_zero_bytes(e->sig_iv, CP_CRYPTO_IV_SIZE);
    cp_zero_bytes(e->exch_iv, CP_CRYPTO_IV_SIZE);
}

static void cp_clear_group(CP_NOTIFY_GROUP *g) {
    uint32_t i;
    g->active = 0u;
    g->last_command = CP_NOTIFY_CMD_NONE;
    g->block_count = 0u;
    for (i = 0u; i < CP_MAX_BLOCKS_PER_GROUP; i++) {
        g->slots[i] = 0u;
    }
}

static void cp_clear_xfer(void) {
    g_xfer.state = CP_XFER_STATE_IDLE;
    g_xfer.direction = CP_XFER_DIR_NONE;
    g_xfer.resource_id = 0u;
    g_xfer.checkpoint_id = 0u;
    g_xfer.kind = CP_KIND_REGISTRY;
    g_xfer.target_node_id = CP_INVALID_NODE_ID;
    g_xfer.total_bytes = 0u;
    g_xfer.transferred_bytes = 0u;
    g_xfer.retry_count = 0u;
    g_xfer.last_status = ERROR_SUCCESS;
    g_xfer.is_local = 0u;
}

static uint32_t cp_adjust_quorum_status(uint32_t status) {
    /* store.c / receive.c: map failures to ERROR_NOT_READY when quorum volume is offline */
    if (status != ERROR_SUCCESS && g_quorum_offline != 0u) {
        return ERROR_NOT_READY;
    }
    return status;
}

static uint32_t cp_find_entry(uint32_t resource_id, uint32_t checkpoint_id) {
    uint32_t i;
    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        if ((g_checkpoints[i].flags & CP_FLAG_ACTIVE) != 0u &&
            g_checkpoints[i].resource_id == resource_id &&
            g_checkpoints[i].checkpoint_id == checkpoint_id) {
            return i;
        }
    }
    return CP_MAX_CHECKPOINTS;
}

static uint32_t cp_find_free_entry(void) {
    uint32_t i;
    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        if ((g_checkpoints[i].flags & CP_FLAG_ACTIVE) == 0u) {
            return i;
        }
    }
    return CP_MAX_CHECKPOINTS;
}

static uint32_t cp_id_in_use(uint32_t resource_id, uint32_t id) {
    uint32_t i;
    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        if ((g_checkpoints[i].flags & CP_FLAG_ACTIVE) != 0u &&
            g_checkpoints[i].resource_id == resource_id &&
            g_checkpoints[i].checkpoint_id == id) {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t cp_alloc_checkpoint_id(uint32_t resource_id) {
    /* registry.c: start at 1 and find the lowest unused checkpoint ID */
    uint32_t id;
    for (id = 1u; id <= CP_MAX_CHECKPOINTS; id++) {
        if (cp_id_in_use(resource_id, id) == 0u) {
            return id;
        }
    }
    return 0u;
}

static uint32_t cp_duplicate_key_exists(uint32_t resource_id, uint32_t kind, const uint8_t *key_name) {
    /* registry.c: CppAddCheckpointCallback compares key names case-insensitively */
    uint32_t i;
    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        if ((g_checkpoints[i].flags & CP_FLAG_ACTIVE) != 0u &&
            g_checkpoints[i].resource_id == resource_id &&
            g_checkpoints[i].kind == kind &&
            cp_str_eq_ci(g_checkpoints[i].key_name, key_name, CP_MAX_KEY_NAME) != 0u) {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t cp_parse_crypto_string(const uint8_t *s, uint32_t len, uint32_t *out_prov_type) {
    /*
     * crypto.c: CpckValueToCryptoKeyInfo parses "Type\Name\Key" where
     * Type is a decimal CSP provider type, Name is provider name, Key is container.
     */
    uint32_t i;
    uint32_t slashes = 0u;
    uint32_t prov_type = 0u;
    uint32_t first_slash = 0u;
    uint32_t second_slash = 0u;

    if (len < 5u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        if (c == 0u) {
            break;
        }
        if (c == (uint8_t)'\\') {
            if (slashes == 0u) {
                if (i == 0u) {
                    return ERROR_INVALID_PARAMETER;
                }
                first_slash = i;
            } else if (slashes == 1u) {
                if (i <= first_slash + 1u) {
                    return ERROR_INVALID_PARAMETER;
                }
                second_slash = i;
            }
            slashes++;
        } else if (slashes == 0u) {
            if (c < (uint8_t)'0' || c > (uint8_t)'9') {
                return ERROR_INVALID_PARAMETER;
            }
            prov_type = prov_type * 10u + (uint32_t)(c - (uint8_t)'0');
        }
    }
    if (slashes < 2u || second_slash + 1u >= i) {
        return ERROR_INVALID_PARAMETER;
    }
    *out_prov_type = prov_type;
    return ERROR_SUCCESS;
}

static uint32_t cp_flush_entry(uint32_t idx) {
    CP_CHECKPOINT_ENTRY *e = &g_checkpoints[idx];
    if (g_quorum_offline != 0u) {
        e->last_status = ERROR_NOT_READY;
        return ERROR_NOT_READY;
    }
    g_global_sequence++;
    e->sequence = g_global_sequence;
    e->owner_node_id = g_quorum_owner_node_id;
    e->flags &= ~CP_FLAG_PENDING;
    e->flags |= CP_FLAG_QUORUM_SYNCED;
    e->timer_due_ms = 0u;
    e->retry_count = 0u;
    e->last_status = ERROR_SUCCESS;
    g_stats[CP_STAT_CHECKPOINTS_FLUSHED]++;
    return ERROR_SUCCESS;
}

static void cp_remove_from_notify_group(uint32_t idx) {
    /*
     * notify.c: NotifyRemoveRNB flushes pending RNB before removal and
     * compacts remaining slots in the NOTIFY_GROUP array.
     */
    CP_CHECKPOINT_ENTRY *e = &g_checkpoints[idx];
    uint32_t g_idx;
    uint32_t slot;
    uint32_t s;
    CP_NOTIFY_GROUP *g;

    if ((e->flags & CP_FLAG_NOTIFY_REGISTERED) == 0u) {
        return;
    }
    g_idx = e->notify_group;
    slot = e->notify_slot;
    if (g_idx >= CP_MAX_NOTIFY_GROUPS) {
        e->flags &= ~CP_FLAG_NOTIFY_REGISTERED;
        return;
    }
    g = &g_notify_groups[g_idx];
    g->last_command = CP_NOTIFY_CMD_REMOVE_RNB;

    if ((e->flags & CP_FLAG_PENDING) != 0u) {
        e->flags |= CP_FLAG_RUNDOWN_IN_PROGRESS;
        if (cp_flush_entry(idx) == ERROR_SUCCESS) {
            e->flags |= CP_FLAG_RUNDOWN_FLUSHED;
        }
    }

    if (slot < g->block_count) {
        g->block_count--;
        for (s = slot; s < g->block_count; s++) {
            uint32_t moved = g->slots[s + 1u];
            g->slots[s] = moved;
            g_checkpoints[moved].notify_slot = s;
        }
        g->slots[g->block_count] = 0u;
    }
    if (g->block_count == 0u) {
        g->active = 0u;
    }

    e->flags &= ~CP_FLAG_NOTIFY_REGISTERED;
    e->flags &= ~CP_FLAG_RUNDOWN_IN_PROGRESS;
    e->flags |= CP_FLAG_RUNDOWN_COMPLETE;
    e->notify_group = 0u;
    e->notify_slot = 0u;
    g_last_rundown_flags = e->flags;
}

/* --- Exported freestanding WASM API --- */

WASM_EXPORT void cp_reset(void) {
    uint32_t i;
    g_local_node_id = 1u;
    g_quorum_owner_node_id = 1u;
    g_quorum_offline = 0u;
    g_now_ms = 0u;
    g_global_sequence = 0u;
    g_last_rundown_flags = 0u;
    for (i = 0u; i < CP_STAT_COUNT; i++) {
        g_stats[i] = 0u;
    }
    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        cp_clear_entry(&g_checkpoints[i]);
    }
    for (i = 0u; i < CP_MAX_NOTIFY_GROUPS; i++) {
        cp_clear_group(&g_notify_groups[i]);
    }
    cp_clear_xfer();
    cp_zero_bytes(g_input_buf, CP_MAX_KEY_NAME);
    cp_zero_bytes(g_last_filename, CP_MAX_FILENAME);
    g_last_filename_len = 0u;
    g_initialized = 1u;
}

WASM_EXPORT uint32_t cp_init(uint32_t local_node_id, uint32_t quorum_owner_node_id) {
    cp_reset();
    if (local_node_id == 0u || quorum_owner_node_id == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    g_local_node_id = local_node_id;
    g_quorum_owner_node_id = quorum_owner_node_id;
    return ERROR_SUCCESS;
}

WASM_EXPORT void cp_set_quorum_owner(uint32_t owner_node_id) {
    if (owner_node_id != g_quorum_owner_node_id) {
        g_quorum_owner_node_id = owner_node_id;
        g_stats[CP_STAT_OWNER_CHANGES]++;
    }
}

WASM_EXPORT uint32_t cp_get_quorum_node(void) {
    /* send.c: CppGetQuorumNodeId returns (DWORD)-1 when unavailable */
    if (g_quorum_offline != 0u || g_quorum_owner_node_id == 0u) {
        return CP_INVALID_NODE_ID;
    }
    return g_quorum_owner_node_id;
}

WASM_EXPORT void cp_set_quorum_offline(uint32_t offline) {
    g_quorum_offline = offline ? 1u : 0u;
}

WASM_EXPORT uint32_t cp_is_retryable_status(uint32_t status) {
    /* registry.c / notify.c / send.c exact retryable status set */
    if (status == ERROR_ACCESS_DENIED ||
        status == ERROR_INVALID_FUNCTION ||
        status == ERROR_NOT_READY ||
        status == RPC_X_INVALID_PIPE_OPERATION ||
        status == ERROR_BUSY ||
        status == ERROR_SWAPERROR) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t cp_input_clear(void) {
    cp_zero_bytes(g_input_buf, CP_MAX_KEY_NAME);
    return CP_MAX_KEY_NAME;
}

WASM_EXPORT uint32_t cp_input_set_byte(uint32_t index, uint8_t value) {
    if (index >= CP_MAX_KEY_NAME) {
        return ERROR_INVALID_PARAMETER;
    }
    g_input_buf[index] = value;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cp_add_registry_checkpoint(uint32_t resource_id, uint32_t key_len) {
    uint32_t idx;
    uint32_t id;
    uint32_t status;
    uint8_t local_key[CP_MAX_KEY_NAME];

    if (g_initialized == 0u) {
        cp_reset();
    }
    if (resource_id == 0u || key_len == 0u || key_len >= CP_MAX_KEY_NAME) {
        return 0u;
    }
    cp_zero_bytes(local_key, CP_MAX_KEY_NAME);
    cp_copy_bytes(local_key, g_input_buf, key_len);

    if (cp_duplicate_key_exists(resource_id, CP_KIND_REGISTRY, local_key) != 0u) {
        g_xfer.last_status = ERROR_ALREADY_EXISTS;
        return 0u;
    }

    idx = cp_find_free_entry();
    if (idx >= CP_MAX_CHECKPOINTS) {
        g_xfer.last_status = ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }

    id = cp_alloc_checkpoint_id(resource_id);
    if (id == 0u) {
        g_xfer.last_status = ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }

    cp_clear_entry(&g_checkpoints[idx]);
    g_checkpoints[idx].resource_id = resource_id;
    g_checkpoints[idx].checkpoint_id = id;
    g_checkpoints[idx].kind = CP_KIND_REGISTRY;
    g_checkpoints[idx].flags = CP_FLAG_ACTIVE;
    g_checkpoints[idx].version = 1u;
    cp_copy_bytes(g_checkpoints[idx].key_name, local_key, CP_MAX_KEY_NAME);

    status = cp_flush_entry(idx);
    if (status != ERROR_SUCCESS) {
        g_checkpoints[idx].flags |= CP_FLAG_PENDING;
        g_checkpoints[idx].last_status = cp_adjust_quorum_status(status);
    }

    g_stats[CP_STAT_REG_ADDED]++;
    g_xfer.last_status = g_checkpoints[idx].last_status;
    return id;
}

WASM_EXPORT uint32_t cp_add_crypto_checkpoint(uint32_t resource_id, uint32_t spec_len, uint32_t info_version) {
    uint32_t idx;
    uint32_t id;
    uint32_t prov_type = 0u;
    uint32_t status;
    uint8_t local_spec[CP_MAX_KEY_NAME];

    if (g_initialized == 0u) {
        cp_reset();
    }
    if (info_version != CRYPTO_KEY_INFO_VERSION) {
        g_xfer.last_status = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (resource_id == 0u || spec_len == 0u || spec_len >= CP_MAX_KEY_NAME) {
        g_xfer.last_status = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    cp_zero_bytes(local_spec, CP_MAX_KEY_NAME);
    cp_copy_bytes(local_spec, g_input_buf, spec_len);
    status = cp_parse_crypto_string(local_spec, spec_len, &prov_type);
    if (status != ERROR_SUCCESS) {
        g_xfer.last_status = status;
        return 0u;
    }

    if (cp_duplicate_key_exists(resource_id, CP_KIND_CRYPTO, local_spec) != 0u) {
        g_xfer.last_status = ERROR_ALREADY_EXISTS;
        return 0u;
    }

    idx = cp_find_free_entry();
    if (idx >= CP_MAX_CHECKPOINTS) {
        g_xfer.last_status = ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }

    id = cp_alloc_checkpoint_id(resource_id);
    if (id == 0u) {
        g_xfer.last_status = ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }

    cp_clear_entry(&g_checkpoints[idx]);
    g_checkpoints[idx].resource_id = resource_id;
    g_checkpoints[idx].checkpoint_id = id;
    g_checkpoints[idx].kind = CP_KIND_CRYPTO;
    g_checkpoints[idx].flags = CP_FLAG_ACTIVE | CP_FLAG_CRYPTO;
    g_checkpoints[idx].prov_type = prov_type;
    g_checkpoints[idx].version = CRYPTO_KEY_FILE_DATA_VERSION;
    cp_copy_bytes(g_checkpoints[idx].key_name, local_spec, CP_MAX_KEY_NAME);

    status = cp_flush_entry(idx);
    if (status != ERROR_SUCCESS) {
        g_checkpoints[idx].flags |= CP_FLAG_PENDING;
        g_checkpoints[idx].last_status = cp_adjust_quorum_status(status);
    }

    g_stats[CP_STAT_CRYPTO_ADDED]++;
    g_xfer.last_status = g_checkpoints[idx].last_status;
    return id;
}

WASM_EXPORT uint32_t cp_delete_checkpoint(uint32_t resource_id, uint32_t checkpoint_id, uint32_t remote_rpc_status) {
    /*
     * send.c / receive.c:
     * - dwCheckpointId == 0 deletes all checkpoints for the resource.
     * - RPC_S_PROCNUM_OUT_OF_RANGE from an older server is treated as ERROR_SUCCESS.
     */
    uint32_t i;
    uint32_t deleted = 0u;

    if (remote_rpc_status == RPC_S_PROCNUM_OUT_OF_RANGE) {
        return ERROR_SUCCESS;
    }
    if (remote_rpc_status != ERROR_SUCCESS) {
        return cp_adjust_quorum_status(remote_rpc_status);
    }

    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        if ((g_checkpoints[i].flags & CP_FLAG_ACTIVE) != 0u &&
            g_checkpoints[i].resource_id == resource_id &&
            (checkpoint_id == 0u || g_checkpoints[i].checkpoint_id == checkpoint_id)) {
            cp_remove_from_notify_group(i);
            cp_clear_entry(&g_checkpoints[i]);
            deleted++;
            g_stats[CP_STAT_DELETED]++;
        }
    }
    if (deleted == 0u) {
        return ERROR_FILE_NOT_FOUND;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cp_get_checkpoint_count(uint32_t resource_id) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        if ((g_checkpoints[i].flags & CP_FLAG_ACTIVE) != 0u &&
            (resource_id == 0u || g_checkpoints[i].resource_id == resource_id)) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t cp_get_checkpoint_seq(uint32_t resource_id, uint32_t checkpoint_id) {
    uint32_t idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return 0u;
    }
    return g_checkpoints[idx].sequence;
}

WASM_EXPORT uint32_t cp_get_checkpoint_flags(uint32_t resource_id, uint32_t checkpoint_id) {
    uint32_t idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return 0u;
    }
    return g_checkpoints[idx].flags;
}

WASM_EXPORT uint32_t cp_get_checkpoint_prov_type(uint32_t resource_id, uint32_t checkpoint_id) {
    uint32_t idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return 0u;
    }
    return g_checkpoints[idx].prov_type;
}

WASM_EXPORT uint32_t cp_format_checkpoint_filename(uint32_t checkpoint_id, uint32_t is_crypto) {
    /* store.c: wsprintfW(Buff, fCryptoCheckpoint ? L"%08lx.CPR" : L"%08lx.CPT", dwId) */
    uint32_t i;
    cp_zero_bytes(g_last_filename, CP_MAX_FILENAME);
    for (i = 0u; i < 8u; i++) {
        uint32_t shift = (7u - i) * 4u;
        g_last_filename[i] = cp_hex_digit((checkpoint_id >> shift) & 0xFu);
    }
    g_last_filename[8] = (uint8_t)'.';
    g_last_filename[9] = (uint8_t)'C';
    g_last_filename[10] = (uint8_t)'P';
    g_last_filename[11] = is_crypto ? (uint8_t)'R' : (uint8_t)'T';
    g_last_filename[12] = 0u;
    g_last_filename_len = 12u;
    return g_last_filename_len;
}

WASM_EXPORT uint32_t cp_get_last_filename_byte(uint32_t index) {
    if (index >= CP_MAX_FILENAME) {
        return 0u;
    }
    return (uint32_t)g_last_filename[index];
}

WASM_EXPORT uint32_t cp_store_write_meta(
    uint32_t resource_id,
    uint32_t checkpoint_id,
    uint32_t file_version,
    uint32_t data_size,
    uint32_t data_crc,
    uint32_t sig_size,
    uint32_t exch_size,
    uint32_t sec_desc_size
) {
    uint32_t idx;
    CP_CHECKPOINT_ENTRY *e;

    if (g_quorum_offline != 0u) {
        return ERROR_NOT_READY;
    }
    idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return ERROR_FILE_NOT_FOUND;
    }
    e = &g_checkpoints[idx];
    if (e->kind == CP_KIND_CRYPTO && file_version != CRYPTO_KEY_FILE_DATA_VERSION) {
        e->last_status = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (file_version == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    e->version = file_version;
    e->data_size = data_size;
    e->data_crc = data_crc;
    e->sig_size = sig_size;
    e->exch_size = exch_size;
    e->sec_desc_size = sec_desc_size;
    return cp_flush_entry(idx);
}

WASM_EXPORT uint32_t cp_store_check_version(uint32_t resource_id, uint32_t checkpoint_id, uint32_t expected_version) {
    uint32_t idx;
    if (g_quorum_offline != 0u) {
        return ERROR_NOT_READY;
    }
    idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return ERROR_FILE_NOT_FOUND;
    }
    if (g_checkpoints[idx].version != expected_version) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cp_store_get_data_size(uint32_t resource_id, uint32_t checkpoint_id) {
    uint32_t idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return 0u;
    }
    return g_checkpoints[idx].data_size;
}

WASM_EXPORT uint32_t cp_store_get_data_crc(uint32_t resource_id, uint32_t checkpoint_id) {
    uint32_t idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return 0u;
    }
    return g_checkpoints[idx].data_crc;
}

WASM_EXPORT uint32_t cp_notify_register(uint32_t resource_id, uint32_t checkpoint_id) {
    /*
     * notify.c: CppRegisterNotify places the RNB into a NOTIFY_GROUP with
     * BlockCount < MAX_BLOCKS_PER_GROUP (31).
     */
    uint32_t idx;
    uint32_t g_idx;
    CP_NOTIFY_GROUP *g = (CP_NOTIFY_GROUP *)0;
    uint32_t chosen_g = CP_MAX_NOTIFY_GROUPS;

    idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return ERROR_FILE_NOT_FOUND;
    }
    if ((g_checkpoints[idx].flags & CP_FLAG_NOTIFY_REGISTERED) != 0u) {
        return ERROR_ALREADY_EXISTS;
    }

    for (g_idx = 0u; g_idx < CP_MAX_NOTIFY_GROUPS; g_idx++) {
        if (g_notify_groups[g_idx].active != 0u &&
            g_notify_groups[g_idx].block_count < CP_MAX_BLOCKS_PER_GROUP) {
            chosen_g = g_idx;
            break;
        }
    }
    if (chosen_g >= CP_MAX_NOTIFY_GROUPS) {
        for (g_idx = 0u; g_idx < CP_MAX_NOTIFY_GROUPS; g_idx++) {
            if (g_notify_groups[g_idx].active == 0u) {
                cp_clear_group(&g_notify_groups[g_idx]);
                g_notify_groups[g_idx].active = 1u;
                chosen_g = g_idx;
                break;
            }
        }
    }
    if (chosen_g >= CP_MAX_NOTIFY_GROUPS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    g = &g_notify_groups[chosen_g];
    g->last_command = CP_NOTIFY_CMD_ADD_RNB;
    g->slots[g->block_count] = idx;
    g_checkpoints[idx].notify_group = chosen_g;
    g_checkpoints[idx].notify_slot = g->block_count;
    g_checkpoints[idx].flags |= CP_FLAG_NOTIFY_REGISTERED;
    g->block_count++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cp_notify_mark_dirty(uint32_t resource_id, uint32_t checkpoint_id) {
    /* notify.c: registry notification sets Pending=TRUE and arms LAZY_CHECKPOINT (3s) timer */
    uint32_t idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return ERROR_FILE_NOT_FOUND;
    }
    if ((g_checkpoints[idx].flags & CP_FLAG_NOTIFY_REGISTERED) == 0u) {
        return ERROR_INVALID_FUNCTION;
    }
    g_checkpoints[idx].flags |= CP_FLAG_PENDING;
    g_checkpoints[idx].timer_due_ms = g_now_ms + CP_LAZY_CHECKPOINT_MS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cp_notify_tick(uint32_t delta_ms) {
    /* notify.c: fire timers that have elapsed; reset timer on failure and keep Pending=TRUE */
    uint32_t i;
    uint32_t flushed = 0u;
    g_now_ms += delta_ms;

    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        CP_CHECKPOINT_ENTRY *e = &g_checkpoints[i];
        if ((e->flags & CP_FLAG_ACTIVE) != 0u &&
            (e->flags & CP_FLAG_PENDING) != 0u &&
            e->timer_due_ms != 0u &&
            g_now_ms >= e->timer_due_ms) {
            if (cp_flush_entry(i) == ERROR_SUCCESS) {
                flushed++;
            } else {
                e->timer_due_ms = g_now_ms + CP_LAZY_CHECKPOINT_MS;
                e->retry_count++;
            }
        }
    }
    return flushed;
}

WASM_EXPORT uint32_t cp_notify_rundown_resource(uint32_t resource_id) {
    /* notify.c: CppRundownCheckpoints removes all RNBs for a resource */
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        if ((g_checkpoints[i].flags & CP_FLAG_ACTIVE) != 0u &&
            g_checkpoints[i].resource_id == resource_id &&
            (g_checkpoints[i].flags & CP_FLAG_NOTIFY_REGISTERED) != 0u) {
            cp_remove_from_notify_group(i);
            count++;
            g_stats[CP_STAT_RUNDOWNS]++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t cp_notify_rundown_by_id(uint32_t resource_id, uint32_t checkpoint_id) {
    /* notify.c: CppRundownCheckpointById returns ERROR_FILE_NOT_FOUND if absent */
    uint32_t idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS ||
        (g_checkpoints[idx].flags & CP_FLAG_NOTIFY_REGISTERED) == 0u) {
        return ERROR_FILE_NOT_FOUND;
    }
    cp_remove_from_notify_group(idx);
    g_stats[CP_STAT_RUNDOWNS]++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cp_notify_get_group_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < CP_MAX_NOTIFY_GROUPS; i++) {
        if (g_notify_groups[i].active != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t cp_notify_get_pending_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < CP_MAX_CHECKPOINTS; i++) {
        if ((g_checkpoints[i].flags & CP_FLAG_ACTIVE) != 0u &&
            (g_checkpoints[i].flags & CP_FLAG_PENDING) != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t cp_get_rundown_flags(void) {
    return g_last_rundown_flags;
}

/* --- Upload/download (deposit/retrieve) state machine (send.c / receive.c) --- */

static uint32_t cp_xfer_begin(
    uint32_t dir,
    uint32_t resource_id,
    uint32_t checkpoint_id,
    uint32_t kind,
    uint32_t total_bytes
) {
    uint32_t owner;
    owner = cp_get_quorum_node();
    cp_clear_xfer();
    g_xfer.direction = dir;
    g_xfer.resource_id = resource_id;
    g_xfer.checkpoint_id = checkpoint_id;
    g_xfer.kind = kind;
    g_xfer.total_bytes = total_bytes;
    g_xfer.target_node_id = owner;

    if (owner == CP_INVALID_NODE_ID) {
        g_xfer.state = CP_XFER_STATE_FAILED;
        g_xfer.last_status = ERROR_NOT_READY;
        return ERROR_NOT_READY;
    }

    g_xfer.is_local = (owner == g_local_node_id) ? 1u : 0u;
    g_xfer.state = CP_XFER_STATE_TRANSFER;
    g_xfer.last_status = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cp_xfer_begin_deposit(
    uint32_t resource_id,
    uint32_t checkpoint_id,
    uint32_t kind,
    uint32_t total_bytes
) {
    return cp_xfer_begin(CP_XFER_DIR_DEPOSIT, resource_id, checkpoint_id, kind, total_bytes);
}

WASM_EXPORT uint32_t cp_xfer_begin_retrieve(
    uint32_t resource_id,
    uint32_t checkpoint_id,
    uint32_t kind,
    uint32_t total_bytes
) {
    return cp_xfer_begin(CP_XFER_DIR_RETRIEVE, resource_id, checkpoint_id, kind, total_bytes);
}

WASM_EXPORT uint32_t cp_xfer_advance(uint32_t chunk_bytes) {
    if (g_xfer.state == CP_XFER_STATE_RETRY_WAIT) {
        uint32_t owner = cp_get_quorum_node();
        if (owner == CP_INVALID_NODE_ID) {
            g_xfer.last_status = ERROR_NOT_READY;
            return ERROR_NOT_READY;
        }
        g_xfer.target_node_id = owner;
        g_xfer.is_local = (owner == g_local_node_id) ? 1u : 0u;
        g_xfer.state = CP_XFER_STATE_TRANSFER;
    }
    if (g_xfer.state != CP_XFER_STATE_TRANSFER) {
        return ERROR_INVALID_FUNCTION;
    }
    if (g_quorum_offline != 0u) {
        g_xfer.last_status = ERROR_NOT_READY;
        g_xfer.state = CP_XFER_STATE_RETRY_WAIT;
        return ERROR_NOT_READY;
    }
    g_xfer.transferred_bytes += chunk_bytes;
    if (g_xfer.transferred_bytes >= g_xfer.total_bytes) {
        uint32_t idx;
        g_xfer.transferred_bytes = g_xfer.total_bytes;
        g_xfer.state = CP_XFER_STATE_COMMITTED;
        g_xfer.last_status = ERROR_SUCCESS;
        idx = cp_find_entry(g_xfer.resource_id, g_xfer.checkpoint_id);
        if (g_xfer.direction == CP_XFER_DIR_DEPOSIT) {
            g_stats[CP_STAT_DEPOSITS]++;
            if (idx < CP_MAX_CHECKPOINTS) {
                g_checkpoints[idx].data_size = g_xfer.total_bytes;
                cp_flush_entry(idx);
            }
        } else if (g_xfer.direction == CP_XFER_DIR_RETRIEVE) {
            g_stats[CP_STAT_RETRIEVES]++;
        }
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cp_xfer_report_error(uint32_t status) {
    /*
     * send.c:
     * - ERROR_HOST_NODE_NOT_RESOURCE_OWNER always re-resolves quorum owner and retries.
     * - Transient quorum errors retry up to CP_RETRY_COUNT_MAX (60).
     */
    uint32_t adjusted = cp_adjust_quorum_status(status);
    g_xfer.last_status = adjusted;

    if (status == ERROR_HOST_NODE_NOT_RESOURCE_OWNER) {
        g_xfer.state = CP_XFER_STATE_RETRY_WAIT;
        g_xfer.transferred_bytes = 0u;
        g_stats[CP_STAT_RETRIES]++;
        return CP_XFER_STATE_RETRY_WAIT;
    }
    if (cp_is_retryable_status(adjusted) != 0u && g_xfer.retry_count < CP_RETRY_COUNT_MAX) {
        g_xfer.retry_count++;
        g_xfer.state = CP_XFER_STATE_RETRY_WAIT;
        g_xfer.transferred_bytes = 0u;
        g_stats[CP_STAT_RETRIES]++;
        return CP_XFER_STATE_RETRY_WAIT;
    }

    g_xfer.state = CP_XFER_STATE_FAILED;
    return CP_XFER_STATE_FAILED;
}

WASM_EXPORT uint32_t cp_xfer_get_state(void) {
    return g_xfer.state;
}

WASM_EXPORT uint32_t cp_xfer_get_retries(void) {
    return g_xfer.retry_count;
}

WASM_EXPORT uint32_t cp_xfer_get_last_status(void) {
    return g_xfer.last_status;
}

WASM_EXPORT uint32_t cp_xfer_get_bytes(void) {
    return g_xfer.transferred_bytes;
}

WASM_EXPORT uint32_t cp_get_stat(uint32_t stat_id) {
    if (stat_id >= CP_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

WASM_EXPORT uint32_t cp_get_max_blocks_per_group(void) {
    return CP_MAX_BLOCKS_PER_GROUP;
}

WASM_EXPORT uint32_t cp_get_lazy_checkpoint_ms(void) {
    return CP_LAZY_CHECKPOINT_MS;
}

WASM_EXPORT uint32_t cp_get_key_name_len(uint32_t resource_id, uint32_t checkpoint_id) {
    uint32_t idx = cp_find_entry(resource_id, checkpoint_id);
    if (idx >= CP_MAX_CHECKPOINTS) {
        return 0u;
    }
    return cp_str_len(g_checkpoints[idx].key_name, CP_MAX_KEY_NAME);
}
