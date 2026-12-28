/*
 * Standalone freestanding C -> WASM port of the NT 5.1 Cluster Service
 * Database Manager (DM).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/cluster/service/dm/dmp.h      - DM_UPDATE_TYPE, DMKEY, LOCALXSACTION,
 *                                        DISKSPACE_* watermarks, DM_LOGSCAN_CONTEXT
 *   base/cluster/service/dm/dmreg.c    - DmGetRootKey, DmCloseKey, DmCreateKey
 *   base/cluster/service/dm/dmlocal.c  - DmBeginLocalUpdate, DmCommitLocalUpdate,
 *                                        DmAbortLocalUpdate, DmLocalSetValue
 *   base/cluster/service/dm/dmupdate.c - DmpUpdateHandler, DmpUpdateCreateKey,
 *                                        DmpUpdateDeleteKey, DmpUpdateSetValue,
 *                                        DmpUpdateDeleteValue, DmpUpdateSetSecurity,
 *                                        DmpUpdateSequence
 *   base/cluster/service/dm/dmnotify.c - DmNotifyChangeKey, DmpReportNotify,
 *                                        DmpReportNotifyWorker, DmpFindKeyInBranch
 *   base/cluster/service/dm/dmsync.c   - CHUNK_SIZE, DmGetDatabase, s_DmSyncDatabase
 *   public/sdk/inc/clusapi.h           - CLUSTER_CHANGE_REGISTRY_* flags
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/*
 * Win32 and cluster error codes referenced in dmp.h, dmreg.c, dmupdate.c, dmnotify.c.
 */
#define ERROR_SUCCESS                      0u
#define ERROR_FILE_NOT_FOUND               2u
#define ERROR_ACCESS_DENIED                5u
#define ERROR_NOT_ENOUGH_MEMORY            8u
#define ERROR_INVALID_DATA                13u
#define ERROR_INVALID_PARAMETER           87u
#define ERROR_DIR_NOT_EMPTY              145u
#define ERROR_ALREADY_EXISTS             183u
#define ERROR_MORE_DATA                  234u
#define ERROR_NO_MORE_ITEMS              259u
#define ERROR_CLUSTER_DATABASE_SEQMISMATCH 5083u

/*
 * Registry options, dispositions, and value types (dmreg.c, dmlocal.c, dmupdate.c).
 */
#define REG_OPTION_NON_VOLATILE            0u
#define REG_OPTION_VOLATILE                1u
#define REG_CREATED_NEW_KEY                1u
#define REG_OPENED_EXISTING_KEY            2u
#define REG_SZ                             1u
#define REG_BINARY                         3u
#define REG_DWORD                          4u

/*
 * DM_UPDATE_TYPE enum from dmp.h.
 * Entries below DmUpdateMaxAuto are auto-marshalled through Gum...Ex.
 * DM_UPDATE_EXT_RENAME_KEY is a local DM extension opcode for rename validation.
 */
#define DM_UPDATE_CREATE_KEY               0u
#define DM_UPDATE_SET_SECURITY             1u
#define DM_UPDATE_MAX_AUTO            0x1000u
#define DM_UPDATE_DELETE_KEY          0x1001u
#define DM_UPDATE_SET_VALUE           0x1002u
#define DM_UPDATE_DELETE_VALUE        0x1003u
#define DM_UPDATE_JOIN                0x1004u
#define DM_UPDATE_EXT_RENAME_KEY      0x1005u

/*
 * CLUSTER_CHANGE_REGISTRY_* notification filter flags (public/sdk/inc/clusapi.h).
 */
#define CLUSTER_CHANGE_REGISTRY_NAME       0x00000010u
#define CLUSTER_CHANGE_REGISTRY_ATTRIBUTES 0x00000020u
#define CLUSTER_CHANGE_REGISTRY_VALUE      0x00000040u
#define CLUSTER_CHANGE_REGISTRY_SUBTREE    0x00000080u
#define CLUSTER_CHANGE_REGISTRY_ALL        0x000000F0u

/*
 * Quorum log and disk space management constants (dmp.h, dmsync.c).
 */
#define DM_SEPARATE_HIVE                   1u
#define DISKSPACE_LOW_WATERMARK       1024000u /* (1 * 1024 * 1000) */
#define DISKSPACE_HIGH_WATERMARK      5120000u /* (5 * 1024 * 1000) */
#define DISKSPACE_INIT_MINREQUIRED    DISKSPACE_HIGH_WATERMARK
#define DISKSPACE_MANAGE_INTERVAL     300000u  /* (5 * 60 * 1000) */
#define DEFAULT_CHECKPOINT_INTERVAL        4u  /* hours */
#define LOCALXSAC_SIG                 0x4C58414Cu /* 'CAXL' LE */
#define MAXSIZE_RESOURCEID               128u
#define DM_SYNC_CHUNK_SIZE              4096u  /* CHUNK_SIZE in dmsync.c */

/*
 * Diskspace evaluation results for dm_check_diskspace().
 */
#define DM_DISKSPACE_OK                    0u
#define DM_DISKSPACE_ALERT                 1u
#define DM_DISKSPACE_SHUTDOWN              2u

/*
 * Update packet header layout (16 bytes LE):
 *   [0..3]   opcode (DM_UPDATE_TYPE)
 *   [4..7]   flags
 *   [8..11]  sequence
 *   [12..15] payload_len
 */
#define DM_UPDATE_HDR_SIZE                16u
#define DM_UPDATE_FLAG_SOURCE_NODE         1u

/*
 * Constant IDs for dm_get_constant().
 */
#define DM_CONST_CREATE_KEY                1u
#define DM_CONST_SET_SECURITY              2u
#define DM_CONST_MAX_AUTO                  3u
#define DM_CONST_DELETE_KEY                4u
#define DM_CONST_SET_VALUE                 5u
#define DM_CONST_DELETE_VALUE              6u
#define DM_CONST_JOIN                      7u
#define DM_CONST_RENAME_KEY                8u
#define DM_CONST_NOTIFY_NAME               9u
#define DM_CONST_NOTIFY_ATTRIBUTES        10u
#define DM_CONST_NOTIFY_VALUE             11u
#define DM_CONST_NOTIFY_SUBTREE           12u
#define DM_CONST_DISK_LOW                 13u
#define DM_CONST_DISK_HIGH                14u
#define DM_CONST_LOCALXSAC_SIG            15u
#define DM_CONST_SYNC_CHUNK_SIZE          16u
#define DM_CONST_CHECKPOINT_INTERVAL      17u

/*
 * Static table bounds (no heap allocation).
 */
#define DM_MAX_KEYS                       32u
#define DM_MAX_KEY_PATH                   64u
#define DM_MAX_VALUES                     64u
#define DM_MAX_VALUE_NAME                 32u
#define DM_MAX_VALUE_DATA                 64u
#define DM_MAX_HANDLES                    32u
#define DM_MAX_NOTIFIES                   32u
#define DM_IO_BUF_SIZE                   512u
#define DM_ROOT_HANDLE                     0u
#define DM_INVALID_INDEX              0xFFFFu

/* Key entry in static cluster registry hive table. */
typedef struct {
    uint8_t used;
    uint8_t path_len;
    uint8_t path[DM_MAX_KEY_PATH];
} DmKeyEntry;

/* Value entry attached to a key index in DmKeyEntry. */
typedef struct {
    uint8_t used;
    uint8_t name_len;
    uint32_t key_idx;
    uint32_t type;
    uint32_t data_len;
    uint8_t name[DM_MAX_VALUE_NAME];
    uint8_t data[DM_MAX_VALUE_DATA];
} DmValueEntry;

/* Open key handle entry modeling DMKEY in dmp.h. */
typedef struct {
    uint8_t used;
    uint8_t deleted; /* ISKEYDELETED(pDmKey) when key deleted while handle open */
    uint32_t key_idx;
    uint32_t granted_access;
} DmHandleEntry;

/* Notification watch leaf modeling DM_NOTIFY_LEAF in dmnotify.c. */
typedef struct {
    uint8_t used;
    uint8_t watch_tree;
    uint8_t path_len;
    uint32_t handle;
    uint32_t completion_filter;
    uint32_t hit_count;
    uint32_t last_filter;
    uint8_t path[DM_MAX_KEY_PATH];
} DmNotifyEntry;

/* Static storage. */
static DmKeyEntry g_keys[DM_MAX_KEYS];
static DmValueEntry g_values[DM_MAX_VALUES];
static DmHandleEntry g_handles[DM_MAX_HANDLES];
static DmNotifyEntry g_notifies[DM_MAX_NOTIFIES];
static uint8_t g_io_buf[DM_IO_BUF_SIZE];

/* Output registers for multi-value query/create results. */
static uint32_t g_last_handle;
static uint32_t g_last_disposition;
static uint32_t g_last_value_type;
static uint32_t g_last_value_len;

/* Sequence, checkpoint, and shutdown state (dmp.h, dmlocal.c, dmupdate.c). */
static uint32_t g_reg_sequence;
static uint32_t g_checkpoint_sequence;
static uint32_t g_checkpoint_lsn;
static uint32_t g_log_start_lsn;
static uint32_t g_shutdown_updates; /* gbDmpShutdownUpdates */

/* Local transaction state (LOCALXSACTION in dmp.h / dmlocal.c). */
static uint32_t g_tx_active;
static uint32_t g_tx_sig;
static uint32_t g_tx_token;
static uint32_t g_tx_saved_sequence;
static uint32_t g_tx_pending_notifies;

/* Notification aggregate counter. */
static uint32_t g_total_notifies_fired;

/* Freestanding byte helpers (no libc memcpy/memset). */
static void dm_zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void dm_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t dm_ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint32_t)(c + 32u);
    }
    return (uint32_t)c;
}

static uint32_t dm_names_eq(const uint8_t *a, uint32_t alen,
                            const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (dm_ascii_lower(a[i]) != dm_ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void dm_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8u) & 0xFFu);
    p[2] = (uint8_t)((v >> 16u) & 0xFFu);
    p[3] = (uint8_t)((v >> 24u) & 0xFFu);
}

static uint32_t dm_read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8u) |
           ((uint32_t)p[2] << 16u) |
           ((uint32_t)p[3] << 24u);
}

/* Strip leading/trailing backslashes for canonical relative paths. */
static void dm_trim_slashes(uint32_t *off, uint32_t *len) {
    while (*len > 0u && g_io_buf[*off] == (uint8_t)'\\') {
        *off += 1u;
        *len -= 1u;
    }
    while (*len > 0u && g_io_buf[*off + *len - 1u] == (uint8_t)'\\') {
        *len -= 1u;
    }
}

/* Compose parent_path + "\\" + subkey into out_buf (up to DM_MAX_KEY_PATH). */
static uint32_t dm_join_path(const uint8_t *parent, uint32_t parent_len,
                             const uint8_t *sub, uint32_t sub_len,
                             uint8_t *out_buf, uint32_t *out_len) {
    uint32_t pos = 0u;
    if (parent_len > 0u) {
        if (parent_len >= DM_MAX_KEY_PATH) {
            return ERROR_INVALID_PARAMETER;
        }
        dm_copy_bytes(out_buf, parent, parent_len);
        pos = parent_len;
        if (sub_len > 0u) {
            if (pos + 1u >= DM_MAX_KEY_PATH) {
                return ERROR_INVALID_PARAMETER;
            }
            out_buf[pos++] = (uint8_t)'\\';
        }
    }
    if (pos + sub_len > DM_MAX_KEY_PATH) {
        return ERROR_INVALID_PARAMETER;
    }
    dm_copy_bytes(out_buf + pos, sub, sub_len);
    pos += sub_len;
    *out_len = pos;
    return ERROR_SUCCESS;
}

static uint32_t dm_find_key(const uint8_t *path, uint32_t path_len) {
    uint32_t i;
    for (i = 0u; i < DM_MAX_KEYS; i++) {
        if (g_keys[i].used && dm_names_eq(g_keys[i].path, g_keys[i].path_len,
                                          path, path_len)) {
            return i;
        }
    }
    return DM_INVALID_INDEX;
}

static uint32_t dm_alloc_key(void) {
    uint32_t i;
    for (i = 1u; i < DM_MAX_KEYS; i++) {
        if (!g_keys[i].used) {
            return i;
        }
    }
    return DM_INVALID_INDEX;
}

static uint32_t dm_alloc_handle(uint32_t key_idx, uint32_t sam_desired) {
    uint32_t i;
    for (i = 1u; i < DM_MAX_HANDLES; i++) {
        if (!g_handles[i].used) {
            g_handles[i].used = 1u;
            g_handles[i].deleted = 0u;
            g_handles[i].key_idx = key_idx;
            g_handles[i].granted_access = sam_desired;
            return i;
        }
    }
    return DM_INVALID_INDEX;
}

static uint32_t dm_is_child_prefix(const uint8_t *parent, uint32_t parent_len,
                                   const uint8_t *cand, uint32_t cand_len) {
    uint32_t i;
    if (parent_len == 0u) {
        return cand_len > 0u ? 1u : 0u;
    }
    if (cand_len <= parent_len) {
        return 0u;
    }
    for (i = 0u; i < parent_len; i++) {
        if (dm_ascii_lower(parent[i]) != dm_ascii_lower(cand[i])) {
            return 0u;
        }
    }
    return (cand[parent_len] == (uint8_t)'\\') ? 1u : 0u;
}

/* Match semantics of DmpReportNotifyWorker in dmnotify.c. */
static uint32_t dm_match_notify_path(const uint8_t *watch, uint32_t watch_len,
                                     const uint8_t *changed, uint32_t changed_len,
                                     uint32_t watch_tree) {
    if (dm_names_eq(watch, watch_len, changed, changed_len)) {
        return 1u;
    }
    if (watch_tree) {
        return dm_is_child_prefix(watch, watch_len, changed, changed_len);
    }
    return 0u;
}

static uint32_t dm_report_notify_internal(const uint8_t *path, uint32_t path_len,
                                          uint32_t filter) {
    uint32_t i;
    uint32_t hits = 0u;
    if (g_tx_active) {
        g_tx_pending_notifies++;
    }
    for (i = 0u; i < DM_MAX_NOTIFIES; i++) {
        if (!g_notifies[i].used) {
            continue;
        }
        if ((g_notifies[i].completion_filter & filter) == 0u) {
            continue;
        }
        if (dm_match_notify_path(g_notifies[i].path, g_notifies[i].path_len,
                                 path, path_len, g_notifies[i].watch_tree)) {
            g_notifies[i].hit_count++;
            g_notifies[i].last_filter = filter;
            hits++;
            g_total_notifies_fired++;
        }
    }
    return hits;
}

/* DmpRundownNotify in dmnotify.c. */
static void dm_rundown_notify_for_handle(uint32_t handle) {
    uint32_t i;
    for (i = 0u; i < DM_MAX_NOTIFIES; i++) {
        if (g_notifies[i].used && g_notifies[i].handle == handle) {
            g_notifies[i].used = 0u;
            g_notifies[i].handle = 0u;
            g_notifies[i].path_len = 0u;
            g_notifies[i].completion_filter = 0u;
            g_notifies[i].watch_tree = 0u;
        }
    }
}

/* DmpUpdateSequence in dmupdate.c. */
static void dm_bump_sequence(void) {
    g_reg_sequence++;
}

static uint32_t dm_validate_handle(uint32_t handle) {
    if (handle >= DM_MAX_HANDLES || !g_handles[handle].used) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_handles[handle].deleted) {
        return ERROR_FILE_NOT_FOUND;
    }
    if (g_handles[handle].key_idx >= DM_MAX_KEYS ||
        !g_keys[g_handles[handle].key_idx].used) {
        return ERROR_FILE_NOT_FOUND;
    }
    return ERROR_SUCCESS;
}

static uint32_t dm_create_key_internal(uint32_t parent_handle,
                                       const uint8_t *sub, uint32_t sub_len,
                                       uint32_t options, uint32_t sam_desired) {
    uint8_t full_path[DM_MAX_KEY_PATH];
    uint32_t full_len = 0u;
    uint32_t key_idx;
    uint32_t new_handle;
    uint32_t status;

    /* dmreg.c:219 and dmlocal.c:428 refuse volatile keys in the cluster hive. */
    if (options == REG_OPTION_VOLATILE) {
        return ERROR_INVALID_PARAMETER;
    }

    status = dm_validate_handle(parent_handle);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    status = dm_join_path(g_keys[g_handles[parent_handle].key_idx].path,
                          g_keys[g_handles[parent_handle].key_idx].path_len,
                          sub, sub_len, full_path, &full_len);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    key_idx = dm_find_key(full_path, full_len);
    if (key_idx != DM_INVALID_INDEX) {
        g_last_disposition = REG_OPENED_EXISTING_KEY;
    } else {
        key_idx = dm_alloc_key();
        if (key_idx == DM_INVALID_INDEX) {
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        g_keys[key_idx].used = 1u;
        g_keys[key_idx].path_len = (uint8_t)full_len;
        dm_copy_bytes(g_keys[key_idx].path, full_path, full_len);
        g_last_disposition = REG_CREATED_NEW_KEY;
    }

    new_handle = dm_alloc_handle(key_idx, sam_desired);
    if (new_handle == DM_INVALID_INDEX) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_last_handle = new_handle;

    /* dmupdate.c:440 only bumps sequence and notifies on REG_CREATED_NEW_KEY. */
    if (g_last_disposition == REG_CREATED_NEW_KEY) {
        dm_bump_sequence();
        (void)dm_report_notify_internal(full_path, full_len,
                                        CLUSTER_CHANGE_REGISTRY_NAME);
    }
    return ERROR_SUCCESS;
}

static uint32_t dm_delete_key_internal(uint32_t parent_handle,
                                       const uint8_t *sub, uint32_t sub_len) {
    uint8_t full_path[DM_MAX_KEY_PATH];
    uint32_t full_len = 0u;
    uint32_t key_idx;
    uint32_t i;
    uint32_t status;

    status = dm_validate_handle(parent_handle);
    if (status != ERROR_SUCCESS) {
        return status;
    }
    if (sub_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    status = dm_join_path(g_keys[g_handles[parent_handle].key_idx].path,
                          g_keys[g_handles[parent_handle].key_idx].path_len,
                          sub, sub_len, full_path, &full_len);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    key_idx = dm_find_key(full_path, full_len);
    if (key_idx == DM_INVALID_INDEX || key_idx == 0u) {
        return ERROR_FILE_NOT_FOUND;
    }

    for (i = 0u; i < DM_MAX_KEYS; i++) {
        if (g_keys[i].used && i != key_idx &&
            dm_is_child_prefix(full_path, full_len,
                               g_keys[i].path, g_keys[i].path_len)) {
            return ERROR_DIR_NOT_EMPTY;
        }
    }

    for (i = 0u; i < DM_MAX_VALUES; i++) {
        if (g_values[i].used && g_values[i].key_idx == key_idx) {
            g_values[i].used = 0u;
        }
    }

    /* Mark open handles as deleted to match ISKEYDELETED(pDmKey) in dmp.h. */
    for (i = 1u; i < DM_MAX_HANDLES; i++) {
        if (g_handles[i].used && g_handles[i].key_idx == key_idx) {
            g_handles[i].deleted = 1u;
        }
    }

    g_keys[key_idx].used = 0u;
    g_keys[key_idx].path_len = 0u;

    dm_bump_sequence();
    (void)dm_report_notify_internal(full_path, full_len,
                                    CLUSTER_CHANGE_REGISTRY_NAME);
    return ERROR_SUCCESS;
}

static uint32_t dm_set_value_internal(uint32_t handle,
                                      const uint8_t *name, uint32_t name_len,
                                      uint32_t type,
                                      const uint8_t *data, uint32_t data_len) {
    uint32_t status;
    uint32_t key_idx;
    uint32_t slot = DM_INVALID_INDEX;
    uint32_t i;

    status = dm_validate_handle(handle);
    if (status != ERROR_SUCCESS) {
        return status;
    }
    if (name_len > DM_MAX_VALUE_NAME || data_len > DM_MAX_VALUE_DATA) {
        return ERROR_INVALID_PARAMETER;
    }

    key_idx = g_handles[handle].key_idx;
    for (i = 0u; i < DM_MAX_VALUES; i++) {
        if (g_values[i].used && g_values[i].key_idx == key_idx &&
            dm_names_eq(g_values[i].name, g_values[i].name_len, name, name_len)) {
            slot = i;
            break;
        }
    }
    if (slot == DM_INVALID_INDEX) {
        for (i = 0u; i < DM_MAX_VALUES; i++) {
            if (!g_values[i].used) {
                slot = i;
                break;
            }
        }
    }
    if (slot == DM_INVALID_INDEX) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    g_values[slot].used = 1u;
    g_values[slot].key_idx = key_idx;
    g_values[slot].name_len = (uint8_t)name_len;
    g_values[slot].type = type;
    g_values[slot].data_len = data_len;
    dm_copy_bytes(g_values[slot].name, name, name_len);
    dm_copy_bytes(g_values[slot].data, data, data_len);

    dm_bump_sequence();
    (void)dm_report_notify_internal(g_keys[key_idx].path, g_keys[key_idx].path_len,
                                    CLUSTER_CHANGE_REGISTRY_VALUE);
    return ERROR_SUCCESS;
}

static uint32_t dm_delete_value_internal(uint32_t handle,
                                         const uint8_t *name, uint32_t name_len) {
    uint32_t status;
    uint32_t key_idx;
    uint32_t i;

    status = dm_validate_handle(handle);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    key_idx = g_handles[handle].key_idx;
    for (i = 0u; i < DM_MAX_VALUES; i++) {
        if (g_values[i].used && g_values[i].key_idx == key_idx &&
            dm_names_eq(g_values[i].name, g_values[i].name_len, name, name_len)) {
            g_values[i].used = 0u;
            dm_bump_sequence();
            (void)dm_report_notify_internal(g_keys[key_idx].path,
                                            g_keys[key_idx].path_len,
                                            CLUSTER_CHANGE_REGISTRY_VALUE);
            return ERROR_SUCCESS;
        }
    }
    return ERROR_FILE_NOT_FOUND;
}

static uint32_t dm_rename_key_internal(uint32_t parent_handle,
                                       const uint8_t *old_sub, uint32_t old_len,
                                       const uint8_t *new_sub, uint32_t new_len) {
    uint8_t old_path[DM_MAX_KEY_PATH];
    uint8_t new_path[DM_MAX_KEY_PATH];
    uint8_t updated[DM_MAX_KEY_PATH];
    uint32_t old_full_len = 0u;
    uint32_t new_full_len = 0u;
    uint32_t key_idx;
    uint32_t i;
    uint32_t status;

    status = dm_validate_handle(parent_handle);
    if (status != ERROR_SUCCESS) {
        return status;
    }
    if (old_len == 0u || new_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    status = dm_join_path(g_keys[g_handles[parent_handle].key_idx].path,
                          g_keys[g_handles[parent_handle].key_idx].path_len,
                          old_sub, old_len, old_path, &old_full_len);
    if (status != ERROR_SUCCESS) {
        return status;
    }
    status = dm_join_path(g_keys[g_handles[parent_handle].key_idx].path,
                          g_keys[g_handles[parent_handle].key_idx].path_len,
                          new_sub, new_len, new_path, &new_full_len);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    key_idx = dm_find_key(old_path, old_full_len);
    if (key_idx == DM_INVALID_INDEX || key_idx == 0u) {
        return ERROR_FILE_NOT_FOUND;
    }
    if (dm_find_key(new_path, new_full_len) != DM_INVALID_INDEX) {
        return ERROR_ALREADY_EXISTS;
    }

    for (i = 1u; i < DM_MAX_KEYS; i++) {
        if (!g_keys[i].used) {
            continue;
        }
        if (i == key_idx) {
            dm_copy_bytes(g_keys[i].path, new_path, new_full_len);
            g_keys[i].path_len = (uint8_t)new_full_len;
        } else if (dm_is_child_prefix(old_path, old_full_len,
                                      g_keys[i].path, g_keys[i].path_len)) {
            uint32_t tail_len = (uint32_t)g_keys[i].path_len - old_full_len;
            if (new_full_len + tail_len > DM_MAX_KEY_PATH) {
                return ERROR_INVALID_PARAMETER;
            }
            dm_copy_bytes(updated, new_path, new_full_len);
            dm_copy_bytes(updated + new_full_len, g_keys[i].path + old_full_len, tail_len);
            dm_copy_bytes(g_keys[i].path, updated, new_full_len + tail_len);
            g_keys[i].path_len = (uint8_t)(new_full_len + tail_len);
        }
    }

    /* Update notify watches pointing at the renamed key or subtree. */
    for (i = 0u; i < DM_MAX_NOTIFIES; i++) {
        if (!g_notifies[i].used) {
            continue;
        }
        if (dm_names_eq(g_notifies[i].path, g_notifies[i].path_len,
                        old_path, old_full_len)) {
            dm_copy_bytes(g_notifies[i].path, new_path, new_full_len);
            g_notifies[i].path_len = (uint8_t)new_full_len;
        } else if (dm_is_child_prefix(old_path, old_full_len,
                                      g_notifies[i].path, g_notifies[i].path_len)) {
            uint32_t tail_len = (uint32_t)g_notifies[i].path_len - old_full_len;
            if (new_full_len + tail_len <= DM_MAX_KEY_PATH) {
                dm_copy_bytes(updated, new_path, new_full_len);
                dm_copy_bytes(updated + new_full_len,
                              g_notifies[i].path + old_full_len, tail_len);
                dm_copy_bytes(g_notifies[i].path, updated, new_full_len + tail_len);
                g_notifies[i].path_len = (uint8_t)(new_full_len + tail_len);
            }
        }
    }

    dm_bump_sequence();
    (void)dm_report_notify_internal(new_path, new_full_len,
                                    CLUSTER_CHANGE_REGISTRY_NAME);
    return ERROR_SUCCESS;
}

static uint32_t dm_is_valid_opcode(uint32_t opcode) {
    switch (opcode) {
        case DM_UPDATE_CREATE_KEY:
        case DM_UPDATE_SET_SECURITY:
        case DM_UPDATE_DELETE_KEY:
        case DM_UPDATE_SET_VALUE:
        case DM_UPDATE_DELETE_VALUE:
        case DM_UPDATE_JOIN:
        case DM_UPDATE_EXT_RENAME_KEY:
            return 1u;
        default:
            return 0u;
    }
}

/* ---------------- Exported WASM API ---------------- */

WASM_EXPORT void dm_init(void) {
    uint32_t i;
    for (i = 0u; i < DM_MAX_KEYS; i++) {
        dm_zero_bytes((uint8_t *)&g_keys[i], sizeof(DmKeyEntry));
    }
    for (i = 0u; i < DM_MAX_VALUES; i++) {
        dm_zero_bytes((uint8_t *)&g_values[i], sizeof(DmValueEntry));
    }
    for (i = 0u; i < DM_MAX_HANDLES; i++) {
        dm_zero_bytes((uint8_t *)&g_handles[i], sizeof(DmHandleEntry));
    }
    for (i = 0u; i < DM_MAX_NOTIFIES; i++) {
        dm_zero_bytes((uint8_t *)&g_notifies[i], sizeof(DmNotifyEntry));
    }
    dm_zero_bytes(g_io_buf, DM_IO_BUF_SIZE);

    /* Root key "" mirrors DmpRoot / DmGetRootKey in dmreg.c. */
    g_keys[0].used = 1u;
    g_keys[0].path_len = 0u;
    g_handles[DM_ROOT_HANDLE].used = 1u;
    g_handles[DM_ROOT_HANDLE].deleted = 0u;
    g_handles[DM_ROOT_HANDLE].key_idx = 0u;
    g_handles[DM_ROOT_HANDLE].granted_access = 0x000F003Fu; /* KEY_ALL_ACCESS */

    g_last_handle = DM_ROOT_HANDLE;
    g_last_disposition = 0u;
    g_last_value_type = 0u;
    g_last_value_len = 0u;

    g_reg_sequence = 1u;
    g_checkpoint_sequence = 0u;
    g_checkpoint_lsn = 1u;
    g_log_start_lsn = 1u;
    g_shutdown_updates = 0u;

    g_tx_active = 0u;
    g_tx_sig = 0u;
    g_tx_token = 0u;
    g_tx_saved_sequence = 0u;
    g_tx_pending_notifies = 0u;
    g_total_notifies_fired = 0u;
}

WASM_EXPORT uint32_t dm_io_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_io_buf;
}

WASM_EXPORT uint32_t dm_io_buf_size(void) {
    return DM_IO_BUF_SIZE;
}

WASM_EXPORT void dm_set_shutdown_updates(uint32_t flag) {
    g_shutdown_updates = flag ? 1u : 0u;
}

WASM_EXPORT uint32_t dm_get_constant(uint32_t id) {
    switch (id) {
        case DM_CONST_CREATE_KEY:          return DM_UPDATE_CREATE_KEY;
        case DM_CONST_SET_SECURITY:        return DM_UPDATE_SET_SECURITY;
        case DM_CONST_MAX_AUTO:            return DM_UPDATE_MAX_AUTO;
        case DM_CONST_DELETE_KEY:          return DM_UPDATE_DELETE_KEY;
        case DM_CONST_SET_VALUE:           return DM_UPDATE_SET_VALUE;
        case DM_CONST_DELETE_VALUE:        return DM_UPDATE_DELETE_VALUE;
        case DM_CONST_JOIN:                return DM_UPDATE_JOIN;
        case DM_CONST_RENAME_KEY:          return DM_UPDATE_EXT_RENAME_KEY;
        case DM_CONST_NOTIFY_NAME:         return CLUSTER_CHANGE_REGISTRY_NAME;
        case DM_CONST_NOTIFY_ATTRIBUTES:   return CLUSTER_CHANGE_REGISTRY_ATTRIBUTES;
        case DM_CONST_NOTIFY_VALUE:        return CLUSTER_CHANGE_REGISTRY_VALUE;
        case DM_CONST_NOTIFY_SUBTREE:      return CLUSTER_CHANGE_REGISTRY_SUBTREE;
        case DM_CONST_DISK_LOW:            return DISKSPACE_LOW_WATERMARK;
        case DM_CONST_DISK_HIGH:           return DISKSPACE_HIGH_WATERMARK;
        case DM_CONST_LOCALXSAC_SIG:       return LOCALXSAC_SIG;
        case DM_CONST_SYNC_CHUNK_SIZE:     return DM_SYNC_CHUNK_SIZE;
        case DM_CONST_CHECKPOINT_INTERVAL: return DEFAULT_CHECKPOINT_INTERVAL;
        default:                           return 0u;
    }
}

WASM_EXPORT uint32_t dm_create_key(uint32_t parent_handle,
                                   uint32_t subkey_off, uint32_t subkey_len,
                                   uint32_t options, uint32_t sam_desired) {
    if (subkey_off + subkey_len > DM_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    dm_trim_slashes(&subkey_off, &subkey_len);
    return dm_create_key_internal(parent_handle, g_io_buf + subkey_off,
                                  subkey_len, options, sam_desired);
}

WASM_EXPORT uint32_t dm_open_key(uint32_t parent_handle,
                                 uint32_t subkey_off, uint32_t subkey_len,
                                 uint32_t sam_desired) {
    uint8_t full_path[DM_MAX_KEY_PATH];
    uint32_t full_len = 0u;
    uint32_t key_idx;
    uint32_t h;
    uint32_t status;

    if (subkey_off + subkey_len > DM_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    dm_trim_slashes(&subkey_off, &subkey_len);

    status = dm_validate_handle(parent_handle);
    if (status != ERROR_SUCCESS) {
        return status;
    }
    status = dm_join_path(g_keys[g_handles[parent_handle].key_idx].path,
                          g_keys[g_handles[parent_handle].key_idx].path_len,
                          g_io_buf + subkey_off, subkey_len,
                          full_path, &full_len);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    key_idx = dm_find_key(full_path, full_len);
    if (key_idx == DM_INVALID_INDEX) {
        return ERROR_FILE_NOT_FOUND;
    }
    h = dm_alloc_handle(key_idx, sam_desired);
    if (h == DM_INVALID_INDEX) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_last_handle = h;
    g_last_disposition = REG_OPENED_EXISTING_KEY;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t dm_close_key(uint32_t handle) {
    /* dmreg.c forbids closing global root key handle. */
    if (handle == DM_ROOT_HANDLE || handle >= DM_MAX_HANDLES ||
        !g_handles[handle].used) {
        return ERROR_INVALID_PARAMETER;
    }
    dm_rundown_notify_for_handle(handle);
    g_handles[handle].used = 0u;
    g_handles[handle].deleted = 0u;
    g_handles[handle].key_idx = 0u;
    g_handles[handle].granted_access = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t dm_delete_key(uint32_t parent_handle,
                                   uint32_t subkey_off, uint32_t subkey_len) {
    if (subkey_off + subkey_len > DM_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    dm_trim_slashes(&subkey_off, &subkey_len);
    return dm_delete_key_internal(parent_handle, g_io_buf + subkey_off, subkey_len);
}

WASM_EXPORT uint32_t dm_rename_key(uint32_t parent_handle,
                                   uint32_t old_off, uint32_t old_len,
                                   uint32_t new_off, uint32_t new_len) {
    if (old_off + old_len > DM_IO_BUF_SIZE ||
        new_off + new_len > DM_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    dm_trim_slashes(&old_off, &old_len);
    dm_trim_slashes(&new_off, &new_len);
    return dm_rename_key_internal(parent_handle,
                                  g_io_buf + old_off, old_len,
                                  g_io_buf + new_off, new_len);
}

WASM_EXPORT uint32_t dm_set_value(uint32_t handle,
                                  uint32_t name_off, uint32_t name_len,
                                  uint32_t type,
                                  uint32_t data_off, uint32_t data_len) {
    if (name_off + name_len > DM_IO_BUF_SIZE ||
        data_off + data_len > DM_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    return dm_set_value_internal(handle,
                                 g_io_buf + name_off, name_len,
                                 type,
                                 g_io_buf + data_off, data_len);
}

WASM_EXPORT uint32_t dm_query_value(uint32_t handle,
                                    uint32_t name_off, uint32_t name_len,
                                    uint32_t out_off, uint32_t out_max) {
    uint32_t status;
    uint32_t key_idx;
    uint32_t i;

    if (name_off + name_len > DM_IO_BUF_SIZE ||
        out_off + out_max > DM_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    status = dm_validate_handle(handle);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    key_idx = g_handles[handle].key_idx;
    for (i = 0u; i < DM_MAX_VALUES; i++) {
        if (g_values[i].used && g_values[i].key_idx == key_idx &&
            dm_names_eq(g_values[i].name, g_values[i].name_len,
                        g_io_buf + name_off, name_len)) {
            g_last_value_type = g_values[i].type;
            g_last_value_len = g_values[i].data_len;
            if (g_values[i].data_len > out_max) {
                return ERROR_MORE_DATA;
            }
            dm_copy_bytes(g_io_buf + out_off, g_values[i].data,
                          g_values[i].data_len);
            return ERROR_SUCCESS;
        }
    }
    return ERROR_FILE_NOT_FOUND;
}

WASM_EXPORT uint32_t dm_delete_value(uint32_t handle,
                                     uint32_t name_off, uint32_t name_len) {
    if (name_off + name_len > DM_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    return dm_delete_value_internal(handle, g_io_buf + name_off, name_len);
}

WASM_EXPORT uint32_t dm_get_last_handle(void) { return g_last_handle; }
WASM_EXPORT uint32_t dm_get_last_disposition(void) { return g_last_disposition; }
WASM_EXPORT uint32_t dm_get_last_value_type(void) { return g_last_value_type; }
WASM_EXPORT uint32_t dm_get_last_value_len(void) { return g_last_value_len; }

WASM_EXPORT uint32_t dm_get_key_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < DM_MAX_KEYS; i++) {
        if (g_keys[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t dm_get_value_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < DM_MAX_VALUES; i++) {
        if (g_values[i].used) {
            count++;
        }
    }
    return count;
}

/* ---------------- Update opcode encoding & validation ---------------- */

WASM_EXPORT uint32_t dm_update_is_auto_marshalled(uint32_t opcode) {
    if (!dm_is_valid_opcode(opcode)) {
        return 0u;
    }
    return (opcode < DM_UPDATE_MAX_AUTO) ? 1u : 0u;
}

WASM_EXPORT uint32_t dm_update_encode(uint32_t opcode, uint32_t seq,
                                      uint32_t payload_off, uint32_t payload_len,
                                      uint32_t out_off, uint32_t out_max) {
    uint32_t total = DM_UPDATE_HDR_SIZE + payload_len;
    if (!dm_is_valid_opcode(opcode)) {
        return 0u;
    }
    if (payload_off + payload_len > DM_IO_BUF_SIZE ||
        out_off + out_max > DM_IO_BUF_SIZE ||
        total > out_max) {
        return 0u;
    }
    /* Avoid overlap corruption if caller encodes in place after payload. */
    if (payload_len > 0u) {
        uint8_t tmp[DM_IO_BUF_SIZE];
        dm_copy_bytes(tmp, g_io_buf + payload_off, payload_len);
        dm_copy_bytes(g_io_buf + out_off + DM_UPDATE_HDR_SIZE, tmp, payload_len);
    }
    dm_write_u32_le(g_io_buf + out_off + 0u, opcode);
    dm_write_u32_le(g_io_buf + out_off + 4u, DM_UPDATE_FLAG_SOURCE_NODE);
    dm_write_u32_le(g_io_buf + out_off + 8u, seq);
    dm_write_u32_le(g_io_buf + out_off + 12u, payload_len);
    return total;
}

WASM_EXPORT uint32_t dm_update_validate(uint32_t pkt_off, uint32_t pkt_len) {
    uint32_t opcode;
    uint32_t payload_len;
    if (pkt_off + pkt_len > DM_IO_BUF_SIZE || pkt_len < DM_UPDATE_HDR_SIZE) {
        return ERROR_INVALID_DATA;
    }
    opcode = dm_read_u32_le(g_io_buf + pkt_off + 0u);
    payload_len = dm_read_u32_le(g_io_buf + pkt_off + 12u);
    if (!dm_is_valid_opcode(opcode)) {
        return ERROR_INVALID_DATA;
    }
    if (DM_UPDATE_HDR_SIZE + payload_len > pkt_len) {
        return ERROR_INVALID_DATA;
    }
    if (opcode != DM_UPDATE_JOIN && payload_len == 0u) {
        return ERROR_INVALID_DATA;
    }
    return ERROR_SUCCESS;
}

/*
 * DmpUpdateHandler dispatch from dmupdate.c.
 * Payload encodings:
 *   CREATE_KEY:   [key_len:1][key...]
 *   DELETE_KEY:   [key_len:1][key...]
 *   SET_VALUE:    [key_len:1][key...][name_len:1][name...][type:4][data_len:1][data...]
 *   DELETE_VALUE: [key_len:1][key...][name_len:1][name...]
 *   RENAME_KEY:   [old_len:1][old...][new_len:1][new...]
 *   JOIN:         empty payload, returns ERROR_SUCCESS
 */
WASM_EXPORT uint32_t dm_update_dispatch(uint32_t pkt_off, uint32_t pkt_len) {
    uint32_t status;
    uint32_t opcode;
    uint32_t payload_len;
    const uint8_t *p;

    /* dmupdate.c:72 returns ERROR_SUCCESS during shutdown. */
    if (g_shutdown_updates) {
        return ERROR_SUCCESS;
    }

    status = dm_update_validate(pkt_off, pkt_len);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    opcode = dm_read_u32_le(g_io_buf + pkt_off + 0u);
    payload_len = dm_read_u32_le(g_io_buf + pkt_off + 12u);
    p = g_io_buf + pkt_off + DM_UPDATE_HDR_SIZE;

    switch (opcode) {
        case DM_UPDATE_JOIN:
            return ERROR_SUCCESS;

        case DM_UPDATE_CREATE_KEY: {
            uint32_t klen = (uint32_t)p[0];
            if (1u + klen > payload_len) {
                return ERROR_INVALID_DATA;
            }
            return dm_create_key_internal(DM_ROOT_HANDLE, p + 1u, klen,
                                          REG_OPTION_NON_VOLATILE, 0x000F003Fu);
        }

        case DM_UPDATE_DELETE_KEY: {
            uint32_t klen = (uint32_t)p[0];
            if (1u + klen > payload_len) {
                return ERROR_INVALID_DATA;
            }
            return dm_delete_key_internal(DM_ROOT_HANDLE, p + 1u, klen);
        }

        case DM_UPDATE_SET_VALUE: {
            uint32_t klen, nlen, vtype, dlen, pos, key_idx, h;
            if (payload_len < 7u) {
                return ERROR_INVALID_DATA;
            }
            klen = (uint32_t)p[0];
            pos = 1u + klen;
            if (pos + 1u > payload_len) {
                return ERROR_INVALID_DATA;
            }
            nlen = (uint32_t)p[pos++];
            if (pos + nlen + 5u > payload_len) {
                return ERROR_INVALID_DATA;
            }
            vtype = dm_read_u32_le(p + pos + nlen);
            dlen = (uint32_t)p[pos + nlen + 4u];
            if (pos + nlen + 5u + dlen > payload_len) {
                return ERROR_INVALID_DATA;
            }
            key_idx = dm_find_key(p + 1u, klen);
            if (key_idx == DM_INVALID_INDEX) {
                return ERROR_FILE_NOT_FOUND;
            }
            h = dm_alloc_handle(key_idx, 0x0002u); /* KEY_SET_VALUE */
            if (h == DM_INVALID_INDEX) {
                return ERROR_NOT_ENOUGH_MEMORY;
            }
            status = dm_set_value_internal(h, p + pos, nlen, vtype,
                                           p + pos + nlen + 5u, dlen);
            (void)dm_close_key(h);
            return status;
        }

        case DM_UPDATE_DELETE_VALUE: {
            uint32_t klen, nlen, pos, key_idx, h;
            if (payload_len < 2u) {
                return ERROR_INVALID_DATA;
            }
            klen = (uint32_t)p[0];
            pos = 1u + klen;
            if (pos + 1u > payload_len) {
                return ERROR_INVALID_DATA;
            }
            nlen = (uint32_t)p[pos++];
            if (pos + nlen > payload_len) {
                return ERROR_INVALID_DATA;
            }
            key_idx = dm_find_key(p + 1u, klen);
            if (key_idx == DM_INVALID_INDEX) {
                return ERROR_FILE_NOT_FOUND;
            }
            h = dm_alloc_handle(key_idx, 0x0002u); /* KEY_SET_VALUE */
            if (h == DM_INVALID_INDEX) {
                return ERROR_NOT_ENOUGH_MEMORY;
            }
            status = dm_delete_value_internal(h, p + pos, nlen);
            (void)dm_close_key(h);
            return status;
        }

        case DM_UPDATE_EXT_RENAME_KEY: {
            uint32_t olen, nlen, pos;
            if (payload_len < 2u) {
                return ERROR_INVALID_DATA;
            }
            olen = (uint32_t)p[0];
            pos = 1u + olen;
            if (pos + 1u > payload_len) {
                return ERROR_INVALID_DATA;
            }
            nlen = (uint32_t)p[pos++];
            if (pos + nlen > payload_len) {
                return ERROR_INVALID_DATA;
            }
            return dm_rename_key_internal(DM_ROOT_HANDLE, p + 1u, olen,
                                          p + pos, nlen);
        }

        case DM_UPDATE_SET_SECURITY:
            return ERROR_SUCCESS;

        default:
            return ERROR_INVALID_DATA;
    }
}

/* ---------------- Change notification mask matching ---------------- */

WASM_EXPORT uint32_t dm_notify_register(uint32_t handle,
                                        uint32_t completion_filter,
                                        uint32_t watch_tree) {
    uint32_t i;
    uint32_t key_idx;
    if (dm_validate_handle(handle) != ERROR_SUCCESS) {
        return 0u;
    }
    key_idx = g_handles[handle].key_idx;
    for (i = 0u; i < DM_MAX_NOTIFIES; i++) {
        if (!g_notifies[i].used) {
            g_notifies[i].used = 1u;
            g_notifies[i].handle = handle;
            g_notifies[i].completion_filter = completion_filter;
            g_notifies[i].watch_tree = watch_tree ? 1u : 0u;
            g_notifies[i].hit_count = 0u;
            g_notifies[i].last_filter = 0u;
            g_notifies[i].path_len = g_keys[key_idx].path_len;
            dm_copy_bytes(g_notifies[i].path, g_keys[key_idx].path,
                          g_keys[key_idx].path_len);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t dm_notify_unregister(uint32_t notify_id) {
    uint32_t idx;
    if (notify_id == 0u || notify_id > DM_MAX_NOTIFIES) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = notify_id - 1u;
    if (!g_notifies[idx].used) {
        return ERROR_FILE_NOT_FOUND;
    }
    g_notifies[idx].used = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t dm_notify_match_path(uint32_t watch_off, uint32_t watch_len,
                                          uint32_t changed_off, uint32_t changed_len,
                                          uint32_t watch_tree) {
    if (watch_off + watch_len > DM_IO_BUF_SIZE ||
        changed_off + changed_len > DM_IO_BUF_SIZE) {
        return 0u;
    }
    dm_trim_slashes(&watch_off, &watch_len);
    dm_trim_slashes(&changed_off, &changed_len);
    return dm_match_notify_path(g_io_buf + watch_off, watch_len,
                                g_io_buf + changed_off, changed_len,
                                watch_tree);
}

WASM_EXPORT uint32_t dm_notify_report(uint32_t key_off, uint32_t key_len,
                                      uint32_t filter) {
    if (key_off + key_len > DM_IO_BUF_SIZE) {
        return 0u;
    }
    dm_trim_slashes(&key_off, &key_len);
    return dm_report_notify_internal(g_io_buf + key_off, key_len, filter);
}

WASM_EXPORT uint32_t dm_notify_get_hits(uint32_t notify_id) {
    if (notify_id == 0u || notify_id > DM_MAX_NOTIFIES ||
        !g_notifies[notify_id - 1u].used) {
        return 0u;
    }
    return g_notifies[notify_id - 1u].hit_count;
}

WASM_EXPORT uint32_t dm_notify_get_last_filter(uint32_t notify_id) {
    if (notify_id == 0u || notify_id > DM_MAX_NOTIFIES ||
        !g_notifies[notify_id - 1u].used) {
        return 0u;
    }
    return g_notifies[notify_id - 1u].last_filter;
}

WASM_EXPORT uint32_t dm_notify_get_total_fired(void) {
    return g_total_notifies_fired;
}

WASM_EXPORT void dm_notify_clear_hits(void) {
    uint32_t i;
    for (i = 0u; i < DM_MAX_NOTIFIES; i++) {
        g_notifies[i].hit_count = 0u;
        g_notifies[i].last_filter = 0u;
    }
    g_total_notifies_fired = 0u;
}

/* ---------------- Transactions & quorum log checkpointing ---------------- */

WASM_EXPORT uint32_t dm_begin_local_update(void) {
    if (g_tx_active) {
        return 0u;
    }
    g_tx_active = 1u;
    g_tx_sig = LOCALXSAC_SIG;
    g_tx_token++;
    if (g_tx_token == 0u) {
        g_tx_token = 1u;
    }
    g_tx_saved_sequence = g_reg_sequence;
    g_tx_pending_notifies = 0u;
    return g_tx_token;
}

WASM_EXPORT uint32_t dm_commit_local_update(uint32_t tx_token) {
    if (!g_tx_active || g_tx_sig != LOCALXSAC_SIG || tx_token != g_tx_token) {
        return ERROR_INVALID_PARAMETER;
    }
    dm_bump_sequence();
    g_tx_active = 0u;
    g_tx_sig = 0u;
    g_tx_pending_notifies = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t dm_abort_local_update(uint32_t tx_token) {
    if (!g_tx_active || g_tx_sig != LOCALXSAC_SIG || tx_token != g_tx_token) {
        return ERROR_INVALID_PARAMETER;
    }
    g_reg_sequence = g_tx_saved_sequence;
    g_tx_active = 0u;
    g_tx_sig = 0u;
    g_tx_pending_notifies = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t dm_get_registry_sequence(void) {
    return g_reg_sequence;
}

WASM_EXPORT uint32_t dm_get_checkpoint_sequence(void) {
    return g_checkpoint_sequence;
}

WASM_EXPORT uint32_t dm_get_checkpoint_lsn(void) {
    return g_checkpoint_lsn;
}

WASM_EXPORT uint32_t dm_get_log_start_lsn(void) {
    return g_log_start_lsn;
}

WASM_EXPORT uint32_t dm_record_checkpoint(void) {
    g_checkpoint_sequence = g_reg_sequence;
    g_checkpoint_lsn++;
    g_log_start_lsn = g_checkpoint_lsn;
    return g_checkpoint_sequence;
}

/*
 * Compare a joining/remote node sequence number against the local hive
 * sequence and last checkpoint sequence.
 * Returns:
 *   0                                  - in sync
 *   1                                  - remote behind; full sync needed
 *   ERROR_CLUSTER_DATABASE_SEQMISMATCH - remote ahead of local hive
 */
WASM_EXPORT uint32_t dm_sync_check_sequence(uint32_t remote_seq) {
    if (remote_seq == g_reg_sequence) {
        return 0u;
    }
    if (remote_seq < g_reg_sequence) {
        return 1u;
    }
    return ERROR_CLUSTER_DATABASE_SEQMISMATCH;
}

/* Compute RPC pipe chunk count for CHUNK_SIZE (4096) in dmsync.c. */
WASM_EXPORT uint32_t dm_sync_chunk_count(uint32_t byte_len) {
    if (byte_len == 0u) {
        return 0u;
    }
    return (byte_len + (DM_SYNC_CHUNK_SIZE - 1u)) / DM_SYNC_CHUNK_SIZE;
}

/* Check free bytes against DISKSPACE_LOW_WATERMARK and DISKSPACE_HIGH_WATERMARK (dmp.h). */
WASM_EXPORT uint32_t dm_check_diskspace(uint32_t free_bytes) {
    if (free_bytes < DISKSPACE_LOW_WATERMARK) {
        return DM_DISKSPACE_SHUTDOWN;
    }
    if (free_bytes < DISKSPACE_HIGH_WATERMARK) {
        return DM_DISKSPACE_ALERT;
    }
    return DM_DISKSPACE_OK;
}
