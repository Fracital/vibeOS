/*
 * Standalone freestanding C -> WASM port of the NT 5.1 Cluster MSMQ Resource DLL
 * (clusmsmq).
 *
 * Source references:
 *   base/cluster/resdll/msmq/msmq.c
 *   base/cluster/resdll/msmq/localsvc.h
 *   base/cluster/resdll/msmq/msmq.def
 *   base/cluster/resdll/common/svc.c
 *   base/cluster/resdll/common/svc.h
 *   public/sdk/inc/clusapi.h
 *   base/cluster/inc/clusudef.h
 *   public/sdk/inc/ntverp.h
 *
 * All buffers are static. No heap allocation, no libc, no struct copy
 * builtins (memcpy/memset), and no 64-bit arithmetic.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* --------------------------------------------------------------------------
 * Win32 / NT 5.1 error codes (winerror.h / clusapi.h usage in msmq.c & svc.c)
 * -------------------------------------------------------------------------- */
#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_FUNCTION          1u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_ALREADY_EXISTS            183u
#define ERROR_MORE_DATA                 234u
#define ERROR_IO_PENDING                997u
#define ERROR_SERVICE_ALREADY_RUNNING   1056u
#define ERROR_SERVICE_DISABLED          1058u
#define ERROR_SERVICE_NOT_ACTIVE        1062u
#define ERROR_EXCEPTION_IN_SERVICE      1064u
#define ERROR_PROCESS_ABORTED           1067u
#define ERROR_DUPLICATE_SERVICE_NAME    1078u
#define ERROR_SHUTDOWN_IN_PROGRESS      1115u
#define ERROR_RESOURCE_NOT_FOUND        5007u

/* --------------------------------------------------------------------------
 * Service constants (winsvc.h / common/svc.c)
 * -------------------------------------------------------------------------- */
#define SERVICE_STOPPED                 1u
#define SERVICE_START_PENDING           2u
#define SERVICE_STOP_PENDING            3u
#define SERVICE_RUNNING                 4u

#define SERVICE_DEMAND_START            3u
#define SERVICE_DISABLED                4u
#define SERVICE_RUNS_IN_SYSTEM_PROCESS  0x00000001u

#define SERVICE_CONTROL_STOP            1u
#define SERVICE_CONTROL_INTERROGATE     4u

#define SC_ACTION_NONE                  0u
#define SC_ACTION_RESTART               1u

/* --------------------------------------------------------------------------
 * DLL entry point reasons (winnt.h / MsMQDllEntryPoint in msmq.c)
 * -------------------------------------------------------------------------- */
#define DLL_PROCESS_DETACH              0u
#define DLL_PROCESS_ATTACH              1u

/* --------------------------------------------------------------------------
 * Product version constants (public/sdk/inc/ntverp.h, msmq.c)
 * -------------------------------------------------------------------------- */
#define MSMQ_DEFAULT_VERSION            0x04000000u
#define VER_PRODUCTBUILD                2600u
#define VER_PRODUCTVERSION_DW           (0x05010000u | VER_PRODUCTBUILD)
#define CLRES_VERSION_V1_00             0x00000100u

/* --------------------------------------------------------------------------
 * Cluster resource states (public/sdk/inc/clusapi.h:758-768)
 * -------------------------------------------------------------------------- */
#define ClusterResourceStateUnknown     0xFFFFFFFFu
#define ClusterResourceInherited        0u
#define ClusterResourceInitializing     1u
#define ClusterResourceOnline           2u
#define ClusterResourceOffline          3u
#define ClusterResourceFailed           4u
#define ClusterResourcePending          128u
#define ClusterResourceOnlinePending    129u
#define ClusterResourceOfflinePending   130u

/* --------------------------------------------------------------------------
 * Cluster property types, formats, and syntax (public/sdk/inc/clusapi.h:976-1047)
 * -------------------------------------------------------------------------- */
#define CLUSPROP_TYPE_ENDMARK           0u
#define CLUSPROP_TYPE_LIST_VALUE        1u
#define CLUSPROP_TYPE_RESCLASS          2u
#define CLUSPROP_TYPE_NAME              4u

#define CLUSPROP_FORMAT_UNKNOWN         0u
#define CLUSPROP_FORMAT_BINARY          1u
#define CLUSPROP_FORMAT_DWORD           2u
#define CLUSPROP_FORMAT_SZ              3u

#define CLUSPROP_SYNTAX_VALUE(t, f)     (((uint32_t)(t) << 16) | (uint32_t)(f))
#define CLUSPROP_SYNTAX_ENDMARK         CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_ENDMARK, CLUSPROP_FORMAT_UNKNOWN)
#define CLUSPROP_SYNTAX_NAME            CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_NAME, CLUSPROP_FORMAT_SZ)
#define CLUSPROP_SYNTAX_RESCLASS        CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_RESCLASS, CLUSPROP_FORMAT_DWORD)
#define CLUSPROP_SYNTAX_LIST_VALUE_DWORD CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_DWORD)

#define CLUS_RESCLASS_UNKNOWN           0u
#define CLUS_RESCLASS_STORAGE           1u

/* --------------------------------------------------------------------------
 * Cluster control codes (public/sdk/inc/clusapi.h:1050-1400)
 * -------------------------------------------------------------------------- */
#define CLUS_ACCESS_ANY                 0u
#define CLUS_ACCESS_READ                1u
#define CLUS_ACCESS_WRITE               2u

#define CLUS_NO_MODIFY                  0u
#define CLUS_MODIFY                     1u

#define CLUSCTL_ACCESS_SHIFT            0u
#define CLUSCTL_FUNCTION_SHIFT          2u
#define CLCTL_INTERNAL_SHIFT            20u
#define CLCTL_MODIFY_SHIFT              22u
#define CLUSCTL_OBJECT_SHIFT            24u

#define CLUS_OBJECT_RESOURCE            1u
#define CLUS_OBJECT_RESOURCE_TYPE       2u

#define CLCTL_INTERNAL_MASK             (1u << CLCTL_INTERNAL_SHIFT)

#define CLCTL_EXTERNAL_CODE(fn, acc, mod) \
    (((uint32_t)(acc) << CLUSCTL_ACCESS_SHIFT) | \
     ((uint32_t)(fn) << CLUSCTL_FUNCTION_SHIFT) | \
     ((uint32_t)(mod) << CLCTL_MODIFY_SHIFT))

#define CLCTL_INTERNAL_CODE(fn, acc, mod) \
    (((uint32_t)(acc) << CLUSCTL_ACCESS_SHIFT) | \
     CLCTL_INTERNAL_MASK | \
     ((uint32_t)(fn) << CLUSCTL_FUNCTION_SHIFT) | \
     ((uint32_t)(mod) << CLCTL_MODIFY_SHIFT))

#define CLUSCTL_RESOURCE_CODE(fn)       (((uint32_t)CLUS_OBJECT_RESOURCE << CLUSCTL_OBJECT_SHIFT) | (fn))
#define CLUSCTL_RESOURCE_TYPE_CODE(fn)  (((uint32_t)CLUS_OBJECT_RESOURCE_TYPE << CLUSCTL_OBJECT_SHIFT) | (fn))

#define CLCTL_UNKNOWN                           CLCTL_EXTERNAL_CODE(0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY)
#define CLCTL_GET_REQUIRED_DEPENDENCIES         CLCTL_EXTERNAL_CODE(4u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_ENUM_PRIVATE_PROPERTIES           CLCTL_EXTERNAL_CODE(30u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_PRIVATE_PROPERTIES            CLCTL_EXTERNAL_CODE(32u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_SET_PRIVATE_PROPERTIES            CLCTL_EXTERNAL_CODE(33u, CLUS_ACCESS_WRITE, CLUS_MODIFY)
#define CLCTL_VALIDATE_PRIVATE_PROPERTIES       CLCTL_EXTERNAL_CODE(34u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_ADD_REGISTRY_CHECKPOINT           CLCTL_EXTERNAL_CODE(40u, CLUS_ACCESS_WRITE, CLUS_MODIFY)
#define CLCTL_DELETE_REGISTRY_CHECKPOINT        CLCTL_EXTERNAL_CODE(41u, CLUS_ACCESS_WRITE, CLUS_MODIFY)
#define CLCTL_GET_REGISTRY_CHECKPOINTS          CLCTL_EXTERNAL_CODE(42u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_ADD_CRYPTO_CHECKPOINT             CLCTL_EXTERNAL_CODE(43u, CLUS_ACCESS_WRITE, CLUS_MODIFY)
#define CLCTL_DELETE_CRYPTO_CHECKPOINT          CLCTL_EXTERNAL_CODE(44u, CLUS_ACCESS_WRITE, CLUS_MODIFY)
#define CLCTL_GET_CRYPTO_CHECKPOINTS            CLCTL_EXTERNAL_CODE(45u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_CLUSTER_VERSION_CHANGED           CLCTL_INTERNAL_CODE(11u, CLUS_ACCESS_WRITE, CLUS_MODIFY)

#define CLUSCTL_RESOURCE_UNKNOWN                        CLUSCTL_RESOURCE_CODE(CLCTL_UNKNOWN)
#define CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES      CLUSCTL_RESOURCE_CODE(CLCTL_GET_REQUIRED_DEPENDENCIES)
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES        CLUSCTL_RESOURCE_CODE(CLCTL_ENUM_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES         CLUSCTL_RESOURCE_CODE(CLCTL_GET_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES         CLUSCTL_RESOURCE_CODE(CLCTL_SET_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES    CLUSCTL_RESOURCE_CODE(CLCTL_VALIDATE_PRIVATE_PROPERTIES)
#define CLUSCTL_RESOURCE_ADD_REGISTRY_CHECKPOINT        CLUSCTL_RESOURCE_CODE(CLCTL_ADD_REGISTRY_CHECKPOINT)
#define CLUSCTL_RESOURCE_DELETE_REGISTRY_CHECKPOINT     CLUSCTL_RESOURCE_CODE(CLCTL_DELETE_REGISTRY_CHECKPOINT)
#define CLUSCTL_RESOURCE_GET_REGISTRY_CHECKPOINTS       CLUSCTL_RESOURCE_CODE(CLCTL_GET_REGISTRY_CHECKPOINTS)
#define CLUSCTL_RESOURCE_ADD_CRYPTO_CHECKPOINT          CLUSCTL_RESOURCE_CODE(CLCTL_ADD_CRYPTO_CHECKPOINT)
#define CLUSCTL_RESOURCE_DELETE_CRYPTO_CHECKPOINT       CLUSCTL_RESOURCE_CODE(CLCTL_DELETE_CRYPTO_CHECKPOINT)
#define CLUSCTL_RESOURCE_GET_CRYPTO_CHECKPOINTS         CLUSCTL_RESOURCE_CODE(CLCTL_GET_CRYPTO_CHECKPOINTS)
#define CLUSCTL_RESOURCE_CLUSTER_VERSION_CHANGED        CLUSCTL_RESOURCE_CODE(CLCTL_CLUSTER_VERSION_CHANGED)

#define CLUSCTL_RESOURCE_TYPE_UNKNOWN                   CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_UNKNOWN)
#define CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_GET_REQUIRED_DEPENDENCIES)
#define CLUSCTL_RESOURCE_TYPE_GET_REGISTRY_CHECKPOINTS  CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_GET_REGISTRY_CHECKPOINTS)
#define CLUSCTL_RESOURCE_TYPE_GET_CRYPTO_CHECKPOINTS    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_GET_CRYPTO_CHECKPOINTS)

/* --------------------------------------------------------------------------
 * Real strings from base/cluster/resdll/msmq/localsvc.h & clusudef.h
 * -------------------------------------------------------------------------- */
#define SERVICE_NAME_STR            "MSMQ"
#define COMMON_SEMAPHORE_STR        "Cluster$MSMQSemaphore"
#define PARAM_NAME_VERSION_STR      "Version"
#define CLUS_RESTYPE_NETNAME_STR    "Network Name"
#define CLUS_RESTYPE_MSDTC_STR      "Distributed Transaction Coordinator"

#define REG_SYNC_VALUE1_STR         "Software\\Microsoft\\Cryptography\\MachineKeys\\MSMQ"
#define REG_SYNC_VALUE2_STR         "Software\\Microsoft\\MSMQ\\Parameters"
#define CRYPTO_SYNC_VALUE1_STR      "1\\Microsoft Base Cryptographic Provider v1.0\\MSMQ"
#define DOMESTIC_CRYPTO_SYNC_STR    "1\\Microsoft Enhanced Cryptographic Provider v1.0\\MSMQ_128"

#define SYNC_VALUE_COUNT            2u
#define CRYPTO_VALUE_COUNT          1u
#define DOMESTIC_CRYPTO_VALUE_COUNT 1u

static const char *const g_reg_sync[SYNC_VALUE_COUNT] = {
    REG_SYNC_VALUE1_STR,
    REG_SYNC_VALUE2_STR
};

static const char *const g_crypto_sync[CRYPTO_VALUE_COUNT] = {
    CRYPTO_SYNC_VALUE1_STR
};

static const char *const g_domestic_crypto_sync[DOMESTIC_CRYPTO_VALUE_COUNT] = {
    DOMESTIC_CRYPTO_SYNC_STR
};

/* --------------------------------------------------------------------------
 * Freestanding byte helpers (no libc / no struct copy builtins)
 * -------------------------------------------------------------------------- */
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

static uint32_t str_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t str_eq(const char *a, const char *b) {
    uint32_t i = 0u;
    for (;;) {
        if (a[i] != b[i]) {
            return 0u;
        }
        if (a[i] == '\0') {
            return 1u;
        }
        i++;
    }
}

static void write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24) & 0xFFu);
}

/* Write ASCII string as UTF-16LE NUL-terminated bytes, aligned to 4 bytes if requested. */
static uint32_t write_ascii_as_utf16le(uint8_t *dst, uint32_t max_len, const char *s, uint32_t *out_raw_bytes) {
    uint32_t i = 0u;
    uint32_t pos = 0u;
    for (;;) {
        uint8_t ch = (uint8_t)s[i];
        if (pos + 2u > max_len) {
            break;
        }
        dst[pos] = ch;
        dst[pos + 1u] = 0u;
        pos += 2u;
        if (ch == 0u) {
            break;
        }
        i++;
    }
    if (out_raw_bytes != 0) {
        *out_raw_bytes = pos;
    }
    return pos;
}

static uint32_t align4(uint32_t n) {
    return (n + 3u) & ~3u;
}

/* --------------------------------------------------------------------------
 * Static resource state (mirrors COMMON_RESOURCE + COMMON_PARAMS in svc.c/localsvc.h)
 * -------------------------------------------------------------------------- */
#define MAX_CHECKPOINTS     8u
#define MAX_CP_LEN          96u
#define MAX_NAME_LEN        64u
#define OUT_BUF_SIZE        1024u
#define FMT_BUF_SIZE        512u
#define MAX_EVENT_LOG       16u
#define MAX_FAILURE_ACTIONS 4u

#define EVENT_INFO          1u
#define EVENT_ERROR         2u
#define EVENT_CRITICAL      3u

typedef struct CheckpointEntry {
    uint8_t active;
    uint8_t reserved[3];
    uint8_t text[MAX_CP_LEN];
} CheckpointEntry;

typedef struct CommonParams {
    uint32_t dwVersion;
} CommonParams;

typedef struct EventEntry {
    uint32_t level;
    uint32_t code;
    uint32_t data;
} EventEntry;

typedef struct MsmqResourceState {
    uint32_t dll_attached;
    uint32_t semaphore_count;      /* Cluster$MSMQSemaphore: limit of 1 */
    uint32_t resource_open;
    uint32_t resid;
    uint32_t resource_state;       /* CLUSTER_RESOURCE_STATE */
    uint32_t service_state;        /* SERVICE_STOPPED / START_PENDING / RUNNING */
    uint32_t service_start_type;   /* SERVICE_DEMAND_START / SERVICE_DISABLED */
    uint32_t service_flags;        /* SERVICE_RUNS_IN_SYSTEM_PROCESS */
    uint32_t service_pid;
    uint32_t online_flag;
    uint32_t checkpoint;
    uint32_t prev_svc_checkpoint;
    uint32_t domestic_crypto_avail;
    uint32_t shutdown_in_progress;
    uint32_t pending_terminate;
    uint32_t last_error;
    uint32_t reset_count;
    uint32_t fixup_count;
    uint32_t failure_action_count;
    uint32_t failure_actions[MAX_FAILURE_ACTIONS];
    uint32_t retry_elapsed_ms;
    uint32_t retry_limit_ms;       /* 30 * 1000 in CommonTerminate */
    uint32_t retry_tick_ms;        /* 300 in CommonTerminate / CommonOfflineThread */
    CommonParams params;
    uint8_t resource_name[MAX_NAME_LEN];
    uint8_t net_name[MAX_NAME_LEN];
    uint8_t queue_name[MAX_NAME_LEN];
    CheckpointEntry reg_checkpoints[MAX_CHECKPOINTS];
    CheckpointEntry crypto_checkpoints[MAX_CHECKPOINTS];
    uint32_t event_count;
    EventEntry events[MAX_EVENT_LOG];
} MsmqResourceState;

static MsmqResourceState g_res;
static uint8_t g_out_buf[OUT_BUF_SIZE];
static uint32_t g_out_len;
static uint8_t g_fmt_buf[FMT_BUF_SIZE];
static uint32_t g_fmt_len;
static uint8_t g_name_buf[MAX_NAME_LEN];

static void log_event(uint32_t level, uint32_t code, uint32_t data) {
    uint32_t idx = g_res.event_count % MAX_EVENT_LOG;
    g_res.events[idx].level = level;
    g_res.events[idx].code = code;
    g_res.events[idx].data = data;
    g_res.event_count++;
}

static uint32_t cp_find(const CheckpointEntry *tbl, const char *key) {
    uint32_t i;
    for (i = 0u; i < MAX_CHECKPOINTS; i++) {
        if (tbl[i].active && str_eq((const char *)tbl[i].text, key)) {
            return i + 1u;
        }
    }
    return 0u;
}

static uint32_t cp_add(CheckpointEntry *tbl, const char *key) {
    uint32_t i;
    uint32_t len = str_len(key);
    if (len == 0u || len >= MAX_CP_LEN) {
        return ERROR_INVALID_PARAMETER;
    }
    if (cp_find(tbl, key) != 0u) {
        return ERROR_ALREADY_EXISTS;
    }
    for (i = 0u; i < MAX_CHECKPOINTS; i++) {
        if (!tbl[i].active) {
            zero_bytes(tbl[i].text, MAX_CP_LEN);
            copy_bytes(tbl[i].text, (const uint8_t *)key, len);
            tbl[i].active = 1u;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_MORE_DATA;
}

static uint32_t cp_delete(CheckpointEntry *tbl, const char *key) {
    uint32_t pos = cp_find(tbl, key);
    if (pos == 0u) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    tbl[pos - 1u].active = 0u;
    zero_bytes(tbl[pos - 1u].text, MAX_CP_LEN);
    return ERROR_SUCCESS;
}

static uint32_t cp_count(const CheckpointEntry *tbl) {
    uint32_t i;
    uint32_t c = 0u;
    for (i = 0u; i < MAX_CHECKPOINTS; i++) {
        if (tbl[i].active) {
            c++;
        }
    }
    return c;
}

/* --------------------------------------------------------------------------
 * Checkpoint setup / reset (MsMQResetCheckpoints in msmq.c:69-243)
 * -------------------------------------------------------------------------- */
static uint32_t add_default_checkpoints(void) {
    uint32_t i;
    uint32_t status;

    for (i = 0u; i < SYNC_VALUE_COUNT; i++) {
        status = cp_add(g_res.reg_checkpoints, g_reg_sync[i]);
        if (status != ERROR_SUCCESS && status != ERROR_ALREADY_EXISTS) {
            log_event(EVENT_ERROR, CLUSCTL_RESOURCE_ADD_REGISTRY_CHECKPOINT, status);
            return status;
        }
    }

    for (i = 0u; i < CRYPTO_VALUE_COUNT; i++) {
        status = cp_add(g_res.crypto_checkpoints, g_crypto_sync[i]);
        if (status != ERROR_SUCCESS && status != ERROR_ALREADY_EXISTS) {
            log_event(EVENT_ERROR, CLUSCTL_RESOURCE_ADD_CRYPTO_CHECKPOINT, status);
            return status;
        }
    }

    if (g_res.domestic_crypto_avail) {
        for (i = 0u; i < DOMESTIC_CRYPTO_VALUE_COUNT; i++) {
            status = cp_add(g_res.crypto_checkpoints, g_domestic_crypto_sync[i]);
            if (status != ERROR_SUCCESS && status != ERROR_ALREADY_EXISTS) {
                log_event(EVENT_ERROR, CLUSCTL_RESOURCE_ADD_CRYPTO_CHECKPOINT, status);
                return status;
            }
        }
    }

    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t msmq_reset_checkpoints(void) {
    uint32_t i;
    uint32_t status;

    /* Delete old registry checkpoints (msmq.c:103-128). */
    for (i = 0u; i < SYNC_VALUE_COUNT; i++) {
        status = cp_delete(g_res.reg_checkpoints, g_reg_sync[i]);
        if (status != ERROR_SUCCESS && status != ERROR_RESOURCE_NOT_FOUND && status != ERROR_ALREADY_EXISTS) {
            log_event(EVENT_ERROR, CLUSCTL_RESOURCE_DELETE_REGISTRY_CHECKPOINT, status);
            return status;
        }
    }

    status = add_default_checkpoints();
    g_res.reset_count++;
    g_res.last_error = status;
    return status;
}

/* --------------------------------------------------------------------------
 * Parameters & upgrade fixup (MsMQReadParametersEx, MsMQPerformFixup in msmq.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT
uint32_t msmq_read_parameters(uint32_t check_required) {
    if (check_required && g_res.params.dwVersion == 0u) {
        g_res.last_error = ERROR_INVALID_PARAMETER;
        log_event(EVENT_ERROR, CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES, ERROR_INVALID_PARAMETER);
        return ERROR_INVALID_PARAMETER;
    }
    if (g_res.params.dwVersion == 0u) {
        g_res.params.dwVersion = MSMQ_DEFAULT_VERSION;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t msmq_perform_fixup(void) {
    uint32_t status;
    uint32_t major_minor;

    status = msmq_read_parameters(0u);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    /* msmq.c:329-336: upgrade checkpoints and dwVersion if < 0x0500. */
    major_minor = g_res.params.dwVersion >> 16;
    if (major_minor < 0x0500u) {
        msmq_reset_checkpoints();
        g_res.params.dwVersion = VER_PRODUCTVERSION_DW;
        g_res.fixup_count++;
        log_event(EVENT_INFO, CLUSCTL_RESOURCE_CLUSTER_VERSION_CHANGED, VER_PRODUCTVERSION_DW);
    }

    return ERROR_SUCCESS;
}

/* --------------------------------------------------------------------------
 * Serialization helpers for control codes (common/svc.c:1644-1840)
 * -------------------------------------------------------------------------- */
static uint32_t build_required_dependencies(uint32_t out_cap, uint32_t *bytes_returned) {
    uint32_t pos = 0u;
    uint32_t raw_len = 0u;
    uint32_t padded;
    uint32_t needed;

    /* Calculate exact COMMON_DEPEND_DATA layout size:
     *   CLUSPROP_RESOURCE_CLASS storageEntry (12 bytes)
     *   CLUSPROP_SZ networkEntry ("Network Name")
     *   CLUSPROP_SZ msdtcEntry ("Distributed Transaction Coordinator")
     *   CLUSPROP_SYNTAX endmark (4 bytes)
     */
    needed = 12u;
    needed += 8u + align4((str_len(CLUS_RESTYPE_NETNAME_STR) + 1u) * 2u);
    needed += 8u + align4((str_len(CLUS_RESTYPE_MSDTC_STR) + 1u) * 2u);
    needed += 4u;

    *bytes_returned = needed;
    if (out_cap == 0u) {
        return ERROR_SUCCESS;
    }
    if (out_cap < needed || needed > OUT_BUF_SIZE) {
        return ERROR_MORE_DATA;
    }

    zero_bytes(g_out_buf, needed);

    /* storageEntry: CLUSPROP_SYNTAX_RESCLASS, len 4, CLUS_RESCLASS_STORAGE */
    write_u32_le(&g_out_buf[pos], CLUSPROP_SYNTAX_RESCLASS);
    pos += 4u;
    write_u32_le(&g_out_buf[pos], 4u);
    pos += 4u;
    write_u32_le(&g_out_buf[pos], CLUS_RESCLASS_STORAGE);
    pos += 4u;

    /* networkEntry: CLUSPROP_SYNTAX_NAME, L"Network Name" */
    write_u32_le(&g_out_buf[pos], CLUSPROP_SYNTAX_NAME);
    pos += 4u;
    raw_len = (str_len(CLUS_RESTYPE_NETNAME_STR) + 1u) * 2u;
    padded = align4(raw_len);
    write_u32_le(&g_out_buf[pos], raw_len);
    pos += 4u;
    write_ascii_as_utf16le(&g_out_buf[pos], OUT_BUF_SIZE - pos, CLUS_RESTYPE_NETNAME_STR, 0);
    pos += padded;

    /* msdtcEntry: CLUSPROP_SYNTAX_NAME, L"Distributed Transaction Coordinator" */
    write_u32_le(&g_out_buf[pos], CLUSPROP_SYNTAX_NAME);
    pos += 4u;
    raw_len = (str_len(CLUS_RESTYPE_MSDTC_STR) + 1u) * 2u;
    padded = align4(raw_len);
    write_u32_le(&g_out_buf[pos], raw_len);
    pos += 4u;
    write_ascii_as_utf16le(&g_out_buf[pos], OUT_BUF_SIZE - pos, CLUS_RESTYPE_MSDTC_STR, 0);
    pos += padded;

    /* endmark */
    write_u32_le(&g_out_buf[pos], CLUSPROP_SYNTAX_ENDMARK);
    pos += 4u;

    g_out_len = pos;
    return ERROR_SUCCESS;
}

static uint32_t build_checkpoints_multisz(const CheckpointEntry *tbl, uint32_t out_cap, uint32_t *bytes_returned) {
    uint32_t i;
    uint32_t total = 0u;
    uint32_t pos = 0u;

    for (i = 0u; i < MAX_CHECKPOINTS; i++) {
        if (tbl[i].active) {
            total += (str_len((const char *)tbl[i].text) + 1u) * 2u;
        }
    }
    if (total == 0u) {
        *bytes_returned = 0u;
        g_out_len = 0u;
        return ERROR_SUCCESS;
    }
    total += 2u; /* final UNICODE_NULL */

    *bytes_returned = total;
    if (out_cap == 0u) {
        return ERROR_SUCCESS;
    }
    if (out_cap < total || total > OUT_BUF_SIZE) {
        return ERROR_MORE_DATA;
    }

    zero_bytes(g_out_buf, total);
    for (i = 0u; i < MAX_CHECKPOINTS; i++) {
        if (tbl[i].active) {
            uint32_t raw = 0u;
            write_ascii_as_utf16le(&g_out_buf[pos], OUT_BUF_SIZE - pos, (const char *)tbl[i].text, &raw);
            pos += raw;
        }
    }
    /* Trailing UTF-16LE NUL terminator */
    g_out_buf[pos] = 0u;
    g_out_buf[pos + 1u] = 0u;
    pos += 2u;
    g_out_len = pos;
    return ERROR_SUCCESS;
}

/* Builds the private property list containing Version (DWORD). */
static uint32_t build_private_properties(uint32_t out_cap, uint32_t *bytes_returned) {
    uint32_t name_bytes = (str_len(PARAM_NAME_VERSION_STR) + 1u) * 2u;
    uint32_t name_padded = align4(name_bytes);
    /* property count (4) + CLUSPROP_NAME (8 + name_padded) + CLUSPROP_DWORD (12) + endmark (4) */
    uint32_t needed = 4u + 8u + name_padded + 12u + 4u;
    uint32_t pos = 0u;
    uint32_t status;

    status = msmq_read_parameters(0u);
    if (status != ERROR_SUCCESS) {
        return status;
    }

    *bytes_returned = needed;
    if (out_cap == 0u) {
        return ERROR_SUCCESS;
    }
    if (out_cap < needed || needed > OUT_BUF_SIZE) {
        return ERROR_MORE_DATA;
    }

    zero_bytes(g_out_buf, needed);
    /* PropertyCount = 1 */
    write_u32_le(&g_out_buf[pos], 1u);
    pos += 4u;
    /* Property name = L"Version" */
    write_u32_le(&g_out_buf[pos], CLUSPROP_SYNTAX_NAME);
    pos += 4u;
    write_u32_le(&g_out_buf[pos], name_bytes);
    pos += 4u;
    write_ascii_as_utf16le(&g_out_buf[pos], OUT_BUF_SIZE - pos, PARAM_NAME_VERSION_STR, 0);
    pos += name_padded;
    /* Property value = dwVersion */
    write_u32_le(&g_out_buf[pos], CLUSPROP_SYNTAX_LIST_VALUE_DWORD);
    pos += 4u;
    write_u32_le(&g_out_buf[pos], 4u);
    pos += 4u;
    write_u32_le(&g_out_buf[pos], g_res.params.dwVersion);
    pos += 4u;
    /* Endmark */
    write_u32_le(&g_out_buf[pos], CLUSPROP_SYNTAX_ENDMARK);
    pos += 4u;

    g_out_len = pos;
    return ERROR_SUCCESS;
}

/* --------------------------------------------------------------------------
 * DLL entry point (MsMQDllEntryPoint in msmq.c:605-645)
 * -------------------------------------------------------------------------- */
WASM_EXPORT
uint32_t msmq_dll_entry(uint32_t reason) {
    if (reason == DLL_PROCESS_ATTACH) {
        if (!g_res.dll_attached) {
            zero_bytes((uint8_t *)&g_res, (uint32_t)sizeof(g_res));
            g_res.dll_attached = 1u;
            g_res.semaphore_count = 1u; /* Cluster$MSMQSemaphore initial count = 1 */
            g_res.resource_state = ClusterResourceOffline;
            g_res.service_state = SERVICE_STOPPED;
            g_res.service_start_type = SERVICE_DEMAND_START;
            g_res.params.dwVersion = MSMQ_DEFAULT_VERSION;
            g_res.retry_limit_ms = 30000u;
            g_res.retry_tick_ms = 300u;
            g_res.failure_action_count = 1u;
            g_res.failure_actions[0] = SC_ACTION_RESTART;
            zero_bytes(g_out_buf, OUT_BUF_SIZE);
            zero_bytes(g_fmt_buf, FMT_BUF_SIZE);
            g_out_len = 0u;
            g_fmt_len = 0u;
        }
        return 1u;
    }
    if (reason == DLL_PROCESS_DETACH) {
        g_res.dll_attached = 0u;
        g_res.semaphore_count = 0u;
        return 1u;
    }
    return 1u;
}

/* --------------------------------------------------------------------------
 * Lifecycle routines (common/svc.c: CommonOpen/Online/Offline/Terminate/
 * LooksAlive/IsAlive/Close)
 * -------------------------------------------------------------------------- */
WASM_EXPORT
uint32_t msmq_set_domestic_crypto(uint32_t available) {
    g_res.domestic_crypto_avail = available ? 1u : 0u;
    return g_res.domestic_crypto_avail;
}

WASM_EXPORT
uint32_t msmq_set_service_start_type(uint32_t start_type) {
    g_res.service_start_type = start_type;
    return g_res.service_start_type;
}

WASM_EXPORT
uint32_t msmq_set_service_pid(uint32_t pid, uint32_t runs_in_system) {
    g_res.service_pid = pid;
    g_res.service_flags = runs_in_system ? SERVICE_RUNS_IN_SYSTEM_PROCESS : 0u;
    return g_res.service_pid;
}

WASM_EXPORT
uint32_t msmq_set_shutdown_in_progress(uint32_t active) {
    g_res.shutdown_in_progress = active ? 1u : 0u;
    return g_res.shutdown_in_progress;
}

WASM_EXPORT
uint32_t msmq_set_version(uint32_t version) {
    g_res.params.dwVersion = version;
    return g_res.params.dwVersion;
}

WASM_EXPORT
uint32_t msmq_open(uint32_t resid) {
    uint32_t status;

    if (!g_res.dll_attached) {
        msmq_dll_entry(DLL_PROCESS_ATTACH);
    }

    if (resid == 0u) {
        g_res.last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    /* COMMON_SEMAPHORE: limit of one resource of this type (svc.c:805-824). */
    if (g_res.semaphore_count == 0u) {
        g_res.last_error = ERROR_SERVICE_ALREADY_RUNNING;
        log_event(EVENT_ERROR, 0x1001u, ERROR_SERVICE_ALREADY_RUNNING);
        return 0u;
    }
    if (g_res.resource_open) {
        g_res.last_error = ERROR_DUPLICATE_SERVICE_NAME;
        log_event(EVENT_ERROR, 0x1002u, ERROR_DUPLICATE_SERVICE_NAME);
        return 0u;
    }

    status = add_default_checkpoints();
    if (status != ERROR_SUCCESS) {
        g_res.last_error = status;
        return 0u;
    }

    msmq_read_parameters(0u);
    g_res.semaphore_count = 0u;
    g_res.resource_open = 1u;
    g_res.resid = resid;
    g_res.resource_state = ClusterResourceOffline;
    g_res.online_flag = 0u;
    g_res.last_error = ERROR_SUCCESS;
    return resid;
}

WASM_EXPORT
uint32_t msmq_online(uint32_t resid) {
    uint32_t i;

    if (resid == 0u || !g_res.resource_open || resid != g_res.resid) {
        return ERROR_RESOURCE_NOT_FOUND;
    }

    /* svc.c:310-335: refuse SERVICE_DISABLED, enforce SERVICE_DEMAND_START. */
    if (g_res.service_start_type == SERVICE_DISABLED) {
        g_res.resource_state = ClusterResourceFailed;
        g_res.online_flag = 0u;
        g_res.last_error = ERROR_SERVICE_DISABLED;
        log_event(EVENT_ERROR, 0x2001u, ERROR_SERVICE_DISABLED);
        return ERROR_SERVICE_DISABLED;
    }
    g_res.service_start_type = SERVICE_DEMAND_START;

    /* svc.c:383-388: rewrite SC_ACTION_RESTART to SC_ACTION_NONE. */
    for (i = 0u; i < g_res.failure_action_count && i < MAX_FAILURE_ACTIONS; i++) {
        if (g_res.failure_actions[i] == SC_ACTION_RESTART) {
            g_res.failure_actions[i] = SC_ACTION_NONE;
        }
    }

    g_res.pending_terminate = 0u;
    g_res.checkpoint = 1u;
    g_res.prev_svc_checkpoint = 0u;
    g_res.service_state = SERVICE_START_PENDING;
    g_res.resource_state = ClusterResourceOnlinePending;
    g_res.last_error = ERROR_IO_PENDING;
    return ERROR_IO_PENDING;
}

/* Advances CommonOnlineThread polling loop by one query result. */
WASM_EXPORT
uint32_t msmq_online_step(uint32_t svc_state, uint32_t svc_checkpoint, uint32_t win32_exit) {
    if (!g_res.resource_open) {
        return ERROR_RESOURCE_NOT_FOUND;
    }

    if (g_res.pending_terminate) {
        g_res.resource_state = ClusterResourceFailed;
        g_res.online_flag = 0u;
        return ERROR_SHUTDOWN_IN_PROGRESS;
    }

    g_res.service_state = svc_state;
    if (svc_state == SERVICE_START_PENDING) {
        if (g_res.prev_svc_checkpoint != svc_checkpoint) {
            g_res.prev_svc_checkpoint = svc_checkpoint;
            g_res.checkpoint++;
        }
        g_res.resource_state = ClusterResourceOnlinePending;
        return ERROR_IO_PENDING;
    }

    if (svc_state != SERVICE_RUNNING) {
        g_res.resource_state = ClusterResourceFailed;
        g_res.online_flag = 0u;
        g_res.last_error = win32_exit;
        log_event(EVENT_CRITICAL, 0x2002u, win32_exit);
        return win32_exit ? win32_exit : ERROR_SERVICE_NOT_ACTIVE;
    }

    /* svc.c:482-485: record PID only when not running in system process. */
    if (g_res.service_flags & SERVICE_RUNS_IN_SYSTEM_PROCESS) {
        g_res.service_pid = 0u;
    }
    g_res.resource_state = ClusterResourceOnline;
    g_res.online_flag = 1u;
    g_res.last_error = ERROR_SUCCESS;
    log_event(EVENT_INFO, 0x2003u, g_res.service_pid);
    return ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t msmq_offline(uint32_t resid) {
    if (resid == 0u || !g_res.resource_open) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (resid != g_res.resid) {
        return ERROR_INVALID_PARAMETER;
    }

    g_res.pending_terminate = 0u;
    g_res.retry_elapsed_ms = 0u;
    g_res.checkpoint = 1u;
    if (g_res.service_state == SERVICE_STOPPED) {
        g_res.resource_state = ClusterResourceOffline;
        g_res.online_flag = 0u;
        return ERROR_SUCCESS;
    }

    g_res.service_state = SERVICE_STOP_PENDING;
    g_res.resource_state = ClusterResourceOfflinePending;
    g_res.last_error = ERROR_IO_PENDING;
    return ERROR_IO_PENDING;
}

/* Advances CommonOfflineThread polling loop by one ControlService result. */
WASM_EXPORT
uint32_t msmq_offline_step(uint32_t ctrl_status, uint32_t svc_state) {
    if (!g_res.resource_open) {
        return ERROR_RESOURCE_NOT_FOUND;
    }

    if (g_res.shutdown_in_progress || ctrl_status == ERROR_SHUTDOWN_IN_PROGRESS) {
        g_res.service_state = SERVICE_STOPPED;
        g_res.service_pid = 0u;
        g_res.online_flag = 0u;
        g_res.resource_state = ClusterResourceOffline;
        g_res.last_error = ERROR_SUCCESS;
        log_event(EVENT_INFO, 0x3001u, ERROR_SHUTDOWN_IN_PROGRESS);
        return ERROR_SUCCESS;
    }

    if (ctrl_status == ERROR_EXCEPTION_IN_SERVICE ||
        ctrl_status == ERROR_PROCESS_ABORTED ||
        ctrl_status == ERROR_SERVICE_NOT_ACTIVE ||
        (ctrl_status == ERROR_SUCCESS && svc_state == SERVICE_STOPPED)) {
        g_res.service_state = SERVICE_STOPPED;
        g_res.service_pid = 0u;
        g_res.online_flag = 0u;
        g_res.resource_state = ClusterResourceOffline;
        g_res.last_error = ERROR_SUCCESS;
        log_event(EVENT_INFO, 0x3002u, ctrl_status);
        return ERROR_SUCCESS;
    }

    g_res.retry_elapsed_ms += g_res.retry_tick_ms;
    g_res.checkpoint++;
    g_res.service_state = svc_state;
    g_res.resource_state = ClusterResourceOfflinePending;
    return ERROR_IO_PENDING;
}

WASM_EXPORT
void msmq_terminate(uint32_t resid) {
    if (resid == 0u || !g_res.resource_open || resid != g_res.resid) {
        return;
    }

    g_res.pending_terminate = 1u;
    g_res.service_state = SERVICE_STOPPED;
    g_res.service_pid = 0u;
    g_res.online_flag = 0u;
    g_res.resource_state = ClusterResourceOffline;
    g_res.last_error = ERROR_SUCCESS;
    log_event(EVENT_INFO, 0x3003u, 0u);
}

/* CommonVerifyService (common/svc.c:1395-1450): TRUE if RUNNING or START_PENDING. */
static uint32_t common_verify_service(uint32_t resid) {
    if (resid == 0u || !g_res.resource_open || resid != g_res.resid) {
        return 0u;
    }
    if (g_res.service_state == SERVICE_RUNNING ||
        g_res.service_state == SERVICE_START_PENDING) {
        return 1u;
    }
    log_event(EVENT_ERROR, 0x4001u, g_res.service_state);
    return 0u;
}

WASM_EXPORT
uint32_t msmq_looks_alive(uint32_t resid) {
    return common_verify_service(resid);
}

WASM_EXPORT
uint32_t msmq_is_alive(uint32_t resid) {
    return common_verify_service(resid);
}

WASM_EXPORT
void msmq_close(uint32_t resid) {
    if (resid == 0u || !g_res.resource_open || resid != g_res.resid) {
        return;
    }
    msmq_terminate(resid);
    g_res.resource_open = 0u;
    g_res.resid = 0u;
    g_res.semaphore_count = 1u; /* ReleaseSemaphore(CommonSemaphore, 1, NULL) */
    log_event(EVENT_INFO, 0x5001u, 1u);
}

/* --------------------------------------------------------------------------
 * Control code dispatch (MsMQResourceControl, CommonResourceControl,
 * CommonResourceTypeControl in msmq.c & common/svc.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT
uint32_t msmq_resource_control(uint32_t resid, uint32_t control_code, uint32_t out_cap) {
    uint32_t bytes_returned = 0u;
    uint32_t status;

    if (resid == 0u || !g_res.resource_open || resid != g_res.resid) {
        g_out_len = 0u;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    switch (control_code) {
        case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES:
        case CLUSCTL_RESOURCE_UNKNOWN:
            g_out_len = 0u;
            status = ERROR_SUCCESS;
            break;

        case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES:
            status = build_private_properties(out_cap, &bytes_returned);
            if (status == ERROR_SUCCESS || status == ERROR_MORE_DATA) {
                g_out_len = bytes_returned;
            }
            break;

        case CLUSCTL_RESOURCE_CLUSTER_VERSION_CHANGED:
            msmq_perform_fixup();
            g_out_len = 0u;
            status = ERROR_SUCCESS;
            break;

        case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES:
        case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES:
            g_out_len = 0u;
            status = ERROR_INVALID_PARAMETER;
            break;

        case CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES:
            status = build_required_dependencies(out_cap, &bytes_returned);
            if (status == ERROR_SUCCESS || status == ERROR_MORE_DATA) {
                g_out_len = bytes_returned;
            }
            break;

        case CLUSCTL_RESOURCE_GET_REGISTRY_CHECKPOINTS:
            status = build_checkpoints_multisz(g_res.reg_checkpoints, out_cap, &bytes_returned);
            if (status == ERROR_SUCCESS || status == ERROR_MORE_DATA) {
                g_out_len = bytes_returned;
            }
            break;

        case CLUSCTL_RESOURCE_GET_CRYPTO_CHECKPOINTS:
            status = build_checkpoints_multisz(g_res.crypto_checkpoints, out_cap, &bytes_returned);
            if (status == ERROR_SUCCESS || status == ERROR_MORE_DATA) {
                g_out_len = bytes_returned;
            }
            break;

        default:
            g_out_len = 0u;
            status = ERROR_INVALID_FUNCTION;
            break;
    }

    g_res.last_error = status;
    return status;
}

WASM_EXPORT
uint32_t msmq_resource_type_control(uint32_t control_code, uint32_t out_cap) {
    uint32_t bytes_returned = 0u;
    uint32_t status;

    switch (control_code) {
        case CLUSCTL_RESOURCE_TYPE_UNKNOWN:
            g_out_len = 0u;
            status = ERROR_SUCCESS;
            break;

        case CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES:
            status = build_required_dependencies(out_cap, &bytes_returned);
            if (status == ERROR_SUCCESS || status == ERROR_MORE_DATA) {
                g_out_len = bytes_returned;
            }
            break;

        case CLUSCTL_RESOURCE_TYPE_GET_REGISTRY_CHECKPOINTS:
            status = build_checkpoints_multisz(g_res.reg_checkpoints, out_cap, &bytes_returned);
            if (status == ERROR_SUCCESS || status == ERROR_MORE_DATA) {
                g_out_len = bytes_returned;
            }
            break;

        case CLUSCTL_RESOURCE_TYPE_GET_CRYPTO_CHECKPOINTS:
            status = build_checkpoints_multisz(g_res.crypto_checkpoints, out_cap, &bytes_returned);
            if (status == ERROR_SUCCESS || status == ERROR_MORE_DATA) {
                g_out_len = bytes_returned;
            }
            break;

        default:
            g_out_len = 0u;
            status = ERROR_INVALID_FUNCTION;
            break;
    }

    g_res.last_error = status;
    return status;
}

/* --------------------------------------------------------------------------
 * Queue path / crypto / registry key formatting helpers
 * -------------------------------------------------------------------------- */
static uint32_t fmt_append(uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && pos + 1u < FMT_BUF_SIZE) {
        g_fmt_buf[pos++] = (uint8_t)s[i++];
    }
    g_fmt_buf[pos] = 0u;
    return pos;
}

/* mode 0: DIRECT=OS:<net>\\private$\\<queue>
 * mode 1: HKLM\\Software\\Microsoft\\MSMQ\\Parameters\\<queue>
 * mode 2: 1\\Microsoft Base Cryptographic Provider v1.0\\MSMQ (or Enhanced MSMQ_128 if domestic=1)
 * mode 3: Cluster$MSMQSemaphore
 */
WASM_EXPORT
uint32_t msmq_format_path(uint32_t mode, uint32_t name_len) {
    uint32_t pos = 0u;
    if (name_len >= MAX_NAME_LEN) {
        name_len = MAX_NAME_LEN - 1u;
    }
    g_name_buf[name_len] = 0u;
    zero_bytes(g_fmt_buf, FMT_BUF_SIZE);

    if (mode == 0u) {
        pos = fmt_append(pos, "DIRECT=OS:");
        pos = fmt_append(pos, (const char *)g_name_buf);
        pos = fmt_append(pos, "\\private$\\msmq");
    } else if (mode == 1u) {
        pos = fmt_append(pos, "HKLM\\");
        pos = fmt_append(pos, REG_SYNC_VALUE2_STR);
        if (name_len > 0u) {
            pos = fmt_append(pos, "\\");
            pos = fmt_append(pos, (const char *)g_name_buf);
        }
    } else if (mode == 2u) {
        if (g_res.domestic_crypto_avail) {
            pos = fmt_append(pos, DOMESTIC_CRYPTO_SYNC_STR);
        } else {
            pos = fmt_append(pos, CRYPTO_SYNC_VALUE1_STR);
        }
    } else if (mode == 3u) {
        pos = fmt_append(pos, COMMON_SEMAPHORE_STR);
    } else {
        g_fmt_len = 0u;
        return 0u;
    }

    g_fmt_len = pos;
    return pos;
}

/* --------------------------------------------------------------------------
 * Inspection / buffer accessors for host integration and smoke tests
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t msmq_get_function_table_version(void) { return CLRES_VERSION_V1_00; }
WASM_EXPORT uint32_t msmq_get_product_version_dw(void)     { return VER_PRODUCTVERSION_DW; }
WASM_EXPORT uint32_t msmq_get_version(void)                { return g_res.params.dwVersion; }
WASM_EXPORT uint32_t msmq_get_resource_state(void)         { return g_res.resource_state; }
WASM_EXPORT uint32_t msmq_get_service_state(void)          { return g_res.service_state; }
WASM_EXPORT uint32_t msmq_get_service_start_type(void)     { return g_res.service_start_type; }
WASM_EXPORT uint32_t msmq_get_service_pid(void)            { return g_res.service_pid; }
WASM_EXPORT uint32_t msmq_get_checkpoint(void)             { return g_res.checkpoint; }
WASM_EXPORT uint32_t msmq_get_last_error(void)             { return g_res.last_error; }
WASM_EXPORT uint32_t msmq_get_semaphore_count(void)        { return g_res.semaphore_count; }
WASM_EXPORT uint32_t msmq_get_reg_checkpoint_count(void)   { return cp_count(g_res.reg_checkpoints); }
WASM_EXPORT uint32_t msmq_get_crypto_checkpoint_count(void){ return cp_count(g_res.crypto_checkpoints); }
WASM_EXPORT uint32_t msmq_get_reset_count(void)            { return g_res.reset_count; }
WASM_EXPORT uint32_t msmq_get_fixup_count(void)            { return g_res.fixup_count; }
WASM_EXPORT uint32_t msmq_get_failure_action(uint32_t idx) {
    return (idx < MAX_FAILURE_ACTIONS) ? g_res.failure_actions[idx] : 0u;
}
WASM_EXPORT uint32_t msmq_get_out_ptr(void)                { return (uint32_t)(unsigned long)&g_out_buf[0]; }
WASM_EXPORT uint32_t msmq_get_out_len(void)                { return g_out_len; }
WASM_EXPORT uint32_t msmq_get_fmt_ptr(void)                { return (uint32_t)(unsigned long)&g_fmt_buf[0]; }
WASM_EXPORT uint32_t msmq_get_fmt_len(void)                { return g_fmt_len; }
WASM_EXPORT uint32_t msmq_get_name_ptr(void)               { return (uint32_t)(unsigned long)&g_name_buf[0]; }
WASM_EXPORT uint32_t msmq_get_event_count(void)            { return g_res.event_count; }
