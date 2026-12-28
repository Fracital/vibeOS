/*
 * NT 5.1 Cluster Resource DLL Dispatcher & Common Service Helper (clusres.dll)
 * standalone freestanding C port for WebAssembly.
 *
 * Derived from NT 5.1 XPSP1 sources under:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/resdll/clusres/
 *     clusres.c - ClusResDllEntry, Startup dispatch table, callback caching
 *     utils.c   - ClusResLogEventWithName0..3 resource name buffer sizing (80 WCHARs)
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/resdll/common/
 *     svc.c     - CommonOnlineThread, CommonOpen, CommonOnline, CommonTerminate,
 *                 CommonOffline, CommonOfflineThread, CommonVerifyService,
 *                 CommonResourceControl, CommonResourceTypeControl
 *     svc.h     - COMMON_DEPEND_SETUP
 *   Constants from:
 *     base/cluster/inc/clusudef.h - CLUS_RESTYPE_NAME_*
 *     public/sdk/inc/resapi.h     - CLRES_VERSION_V1_00 (0x100)
 *     public/sdk/inc/clusapi.h    - CLUSTER_RESOURCE_STATE, CLUSCTL_RESOURCE_*
 *     public/sdk/inc/winerror.h   - Win32 / cluster error codes
 *     public/sdk/inc/winsvc.h     - SERVICE_* and SC_ACTION_* constants
 *     public/sdk/inc/winnt.h      - SERVICE_BOOT_START..SERVICE_DISABLED
 *
 * Freestanding constraints: no heap, no libc, no 64-bit multiplies (__multi3),
 * and explicit byte loops so LLVM does not emit memcpy/memset imports.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define EXPORT __attribute__((visibility("default")))

/* resapi.h */
#define CLRES_VERSION_V1_00                 0x00000100U

/* clusres.c ClusResDllEntry reasons */
#define DLL_PROCESS_DETACH                  0U
#define DLL_PROCESS_ATTACH                  1U

/* winerror.h */
#define ERROR_SUCCESS                       0U
#define ERROR_INVALID_FUNCTION              1U
#define ERROR_INVALID_PARAMETER             87U
#define ERROR_MORE_DATA                     234U
#define ERROR_IO_PENDING                    997U
#define ERROR_SERVICE_ALREADY_RUNNING       1056U
#define ERROR_SERVICE_DISABLED              1058U
#define ERROR_SERVICE_NOT_ACTIVE            1062U
#define ERROR_EXCEPTION_IN_SERVICE          1064U
#define ERROR_SERVICE_SPECIFIC_ERROR        1066U
#define ERROR_PROCESS_ABORTED               1067U
#define ERROR_DUPLICATE_SERVICE_NAME        1078U
#define ERROR_SHUTDOWN_IN_PROGRESS          1115U
#define ERROR_REVISION_MISMATCH             1306U
#define ERROR_RESOURCE_NOT_FOUND            5007U
#define ERROR_CLUSTER_RESNAME_NOT_FOUND     5080U

/* utils.c logging levels and ResourceName stack buffer capacity */
#define LOG_CRITICAL                        1U
#define LOG_UNUSUAL                         2U
#define LOG_NOISE                           3U
#define CLUSRES_LOG_RESNAME_CAP             80U

/* winsvc.h service states, control codes, flags, and failure actions */
#define SERVICE_CONTROL_STOP                0x00000001U
#define SERVICE_CONTROL_INTERROGATE         0x00000004U
#define SERVICE_STOPPED                     0x00000001U
#define SERVICE_START_PENDING               0x00000002U
#define SERVICE_RUNNING                     0x00000004U
#define SERVICE_RUNS_IN_SYSTEM_PROCESS      0x00000001U
#define SERVICE_CONFIG_FAILURE_ACTIONS      2U
#define SC_ACTION_NONE                      0U
#define SC_ACTION_RESTART                   1U

/* winnt.h service start types */
#define SERVICE_BOOT_START                  0x00000000U
#define SERVICE_SYSTEM_START                0x00000001U
#define SERVICE_AUTO_START                  0x00000002U
#define SERVICE_DEMAND_START                0x00000003U
#define SERVICE_DISABLED                    0x00000004U

/* clusapi.h CLUSTER_RESOURCE_STATE */
#define CLUSTER_RESOURCE_STATE_UNKNOWN      0xFFFFFFFFU
#define CLUSTER_RESOURCE_INHERITED          0U
#define CLUSTER_RESOURCE_INITIALIZING       1U
#define CLUSTER_RESOURCE_ONLINE             2U
#define CLUSTER_RESOURCE_OFFLINE            3U
#define CLUSTER_RESOURCE_FAILED             4U
#define CLUSTER_RESOURCE_PENDING            128U
#define CLUSTER_RESOURCE_ONLINE_PENDING     129U
#define CLUSTER_RESOURCE_OFFLINE_PENDING    130U

/* clusapi.h control code construction */
#define CLUS_OBJECT_RESOURCE                1U
#define CLUS_OBJECT_RESOURCE_TYPE           2U
#define CLUS_ACCESS_ANY                     0U
#define CLUS_ACCESS_READ                    1U
#define CLUS_NO_MODIFY                      0U

#define CLCTL_EXTERNAL_CODE(fn, access, mod) \
    (((access) << 0U) | ((fn) << 2U) | ((mod) << 22U))

#define CLUSCTL_RESOURCE_CODE(fn)           ((CLUS_OBJECT_RESOURCE << 24U) | (fn))
#define CLUSCTL_RESOURCE_TYPE_CODE(fn)      ((CLUS_OBJECT_RESOURCE_TYPE << 24U) | (fn))

#define CLUSCTL_RESOURCE_UNKNOWN \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(0U, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(4U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_REGISTRY_CHECKPOINTS \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(42U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_CRYPTO_CHECKPOINTS \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(45U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))

#define CLUSCTL_RESOURCE_TYPE_UNKNOWN \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(0U, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(4U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_REGISTRY_CHECKPOINTS \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(42U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_CRYPTO_CHECKPOINTS \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(45U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))

/* svc.c timing constants */
#define COMMON_STOP_RETRY_TIME_MS           30000U
#define COMMON_STOP_RETRY_TICK_MS           300U
#define COMMON_START_POLL_SLEEP_MS          500U
#define COMMON_OFFLINE_KILL_WAIT_MS         3000U

/* Stop-step action outcomes */
#define SVC_STOP_WAIT                       0U
#define SVC_STOP_DONE                       1U
#define SVC_STOP_FORCE_TERMINATE            2U
#define SVC_STOP_TIMEOUT                    3U

/* Resource type function table IDs matching clusres.c Startup() */
#define RESTYPE_ID_GENSVC                   1U
#define RESTYPE_ID_GENAPP                   2U
#define RESTYPE_ID_PHYS_DISK                3U
#define RESTYPE_ID_FILESHR                  4U
#define RESTYPE_ID_NETNAME                  5U
#define RESTYPE_ID_IPADDR                   6U
#define RESTYPE_ID_TIMESVC                  7U
#define RESTYPE_ID_PRTSPLR                  8U
#define RESTYPE_ID_LKQUORUM                 9U
#define RESTYPE_ID_MSMQ                     10U
#define RESTYPE_ID_GENSCRIPT                11U
#define RESTYPE_ID_MAJORITYNODESET          12U

#define BUILTIN_RESTYPE_COUNT               12U
#define CUSTOM_RESTYPE_MAX                  8U
#define CUSTOM_RESTYPE_NAME_CAP             48U

/* ClusResDllEntry bitmask for the 12 active sub-DLLs (FtSet is #if 0) */
#define CLUSRES_ALL_SUBDLL_MASK             0x0FFFU

#define CLUSRES_MAX_SVC_SLOTS               8U
#define CLUSRES_SCRATCH_SIZE                1024U
#define CLUSRES_COMMON_DEPEND_DATA_SIZE     32U

typedef struct {
    const char *name;
    uint32_t table_id;
    uint32_t attach_bit;
} BuiltinRestypeEntry;

typedef struct {
    uint8_t used;
    uint8_t name_len;
    uint32_t table_id;
    uint32_t flags;
    uint8_t name[CUSTOM_RESTYPE_NAME_CAP];
} CustomRestypeEntry;

/* Mirrors COMMON_RESOURCE fields from common/svc.c */
typedef struct {
    uint8_t used;
    uint8_t online;
    uint8_t service_open;
    uint8_t did_stop;
    uint8_t pending_terminate;
    uint32_t resource_handle;
    uint32_t service_pid;
    uint32_t start_type;
    uint32_t prev_checkpoint;
    uint32_t resource_checkpoint;
    uint32_t resource_state;
    uint32_t retry_time_ms;
    uint32_t last_error;
} SvcSlot;

/* Static state (no heap) */
static uint8_t g_scratch[CLUSRES_SCRATCH_SIZE];
static uint32_t g_attach_mask = 0U;
static uint32_t g_set_status_cb = 0U;
static uint32_t g_log_event_cb = 0U;

static CustomRestypeEntry g_custom_types[CUSTOM_RESTYPE_MAX];
static SvcSlot g_svc_slots[CLUSRES_MAX_SVC_SLOTS];

static uint32_t g_event_count = 0U;
static uint32_t g_last_event_level = 0U;
static uint32_t g_last_event_module = 0U;
static uint32_t g_last_event_msg_id = 0U;
static uint32_t g_last_event_arg_count = 0U;
static uint32_t g_last_event_name_len = 0U;
static uint8_t g_last_event_name[CLUSRES_LOG_RESNAME_CAP];

/* Control response sizing state (mirrors svc.c RegSync/CryptoSync counts) */
static uint32_t g_reg_sync_bytes = 0U;
static uint32_t g_crypto_sync_bytes = 0U;

/* Built-in resource type table from clusres.c Startup() and clusudef.h */
static const BuiltinRestypeEntry g_builtin_types[BUILTIN_RESTYPE_COUNT] = {
    { "Generic Service",                RESTYPE_ID_GENSVC,          (1U << 0U) },
    { "Generic Application",            RESTYPE_ID_GENAPP,          (1U << 1U) },
    { "Physical Disk",                  RESTYPE_ID_PHYS_DISK,       (1U << 2U) },
    { "File Share",                     RESTYPE_ID_FILESHR,         (1U << 3U) },
    { "Network Name",                   RESTYPE_ID_NETNAME,         (1U << 4U) },
    { "IP Address",                     RESTYPE_ID_IPADDR,          (1U << 5U) },
    { "Time Service",                   RESTYPE_ID_TIMESVC,         (1U << 6U) },
    { "Print Spooler",                  RESTYPE_ID_PRTSPLR,         (1U << 7U) },
    { "Local Quorum",                   RESTYPE_ID_LKQUORUM,        (1U << 8U) },
    { "Microsoft Message Queue Server", RESTYPE_ID_MSMQ,            (1U << 9U) },
    { "Generic Script",                 RESTYPE_ID_GENSCRIPT,       (1U << 10U) },
    { "Majority Node Set",              RESTYPE_ID_MAJORITYNODESET, (1U << 11U) }
};

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0U;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t ascii_lower(uint8_t ch) {
    if (ch >= (uint8_t)'A' && ch <= (uint8_t)'Z') {
        return (uint8_t)(ch + 32U);
    }
    return ch;
}

/* Matches lstrcmpiW semantics for ASCII resource type names */
static uint32_t eq_ignore_case(const uint8_t *a, uint32_t a_len,
                               const uint8_t *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return 0U;
    }
    for (i = 0U; i < a_len; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0U;
        }
    }
    return 1U;
}

static uint32_t lookup_restype_internal(const uint8_t *name, uint32_t name_len) {
    uint32_t i;
    if (name == (const uint8_t *)0 || name_len == 0U) {
        return 0U;
    }
    for (i = 0U; i < BUILTIN_RESTYPE_COUNT; i++) {
        const uint8_t *b = (const uint8_t *)g_builtin_types[i].name;
        uint32_t b_len = cstr_len(g_builtin_types[i].name);
        if (eq_ignore_case(name, name_len, b, b_len)) {
            return g_builtin_types[i].table_id;
        }
    }
    for (i = 0U; i < CUSTOM_RESTYPE_MAX; i++) {
        if (g_custom_types[i].used &&
            eq_ignore_case(name, name_len,
                           g_custom_types[i].name,
                           (uint32_t)g_custom_types[i].name_len)) {
            return g_custom_types[i].table_id;
        }
    }
    return 0U;
}

EXPORT uint32_t clusres_get_scratch_ptr(void) {
    return (uint32_t)(unsigned long)&g_scratch[0];
}

EXPORT uint32_t clusres_get_scratch_size(void) {
    return CLUSRES_SCRATCH_SIZE;
}

EXPORT void clusres_reset(void) {
    uint32_t i;
    g_attach_mask = 0U;
    g_set_status_cb = 0U;
    g_log_event_cb = 0U;
    g_event_count = 0U;
    g_last_event_level = 0U;
    g_last_event_module = 0U;
    g_last_event_msg_id = 0U;
    g_last_event_arg_count = 0U;
    g_last_event_name_len = 0U;
    g_reg_sync_bytes = 0U;
    g_crypto_sync_bytes = 0U;
    zero_bytes(g_last_event_name, CLUSRES_LOG_RESNAME_CAP);
    zero_bytes(g_scratch, CLUSRES_SCRATCH_SIZE);
    for (i = 0U; i < CUSTOM_RESTYPE_MAX; i++) {
        g_custom_types[i].used = 0U;
        g_custom_types[i].name_len = 0U;
        g_custom_types[i].table_id = 0U;
        g_custom_types[i].flags = 0U;
        zero_bytes(g_custom_types[i].name, CUSTOM_RESTYPE_NAME_CAP);
    }
    for (i = 0U; i < CLUSRES_MAX_SVC_SLOTS; i++) {
        g_svc_slots[i].used = 0U;
        g_svc_slots[i].online = 0U;
        g_svc_slots[i].service_open = 0U;
        g_svc_slots[i].did_stop = 0U;
        g_svc_slots[i].pending_terminate = 0U;
        g_svc_slots[i].resource_handle = 0U;
        g_svc_slots[i].service_pid = 0U;
        g_svc_slots[i].start_type = 0U;
        g_svc_slots[i].prev_checkpoint = 0U;
        g_svc_slots[i].resource_checkpoint = 0U;
        g_svc_slots[i].resource_state = CLUSTER_RESOURCE_STATE_UNKNOWN;
        g_svc_slots[i].retry_time_ms = 0U;
        g_svc_slots[i].last_error = ERROR_SUCCESS;
    }
}

/* Mirrors ClusResDllEntry in clusres.c */
EXPORT uint32_t clusres_dll_entry(uint32_t reason) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_attach_mask = CLUSRES_ALL_SUBDLL_MASK;
        return 1U;
    }
    if (reason == DLL_PROCESS_DETACH) {
        g_attach_mask = 0U;
        return 1U;
    }
    return 1U;
}

EXPORT uint32_t clusres_get_attach_mask(void) {
    return g_attach_mask;
}

/* Mirrors Startup() in clusres.c */
EXPORT uint32_t clusres_startup(const uint8_t *name_ptr,
                                uint32_t name_len,
                                uint32_t min_version,
                                uint32_t max_version,
                                uint32_t set_status_cb,
                                uint32_t log_event_cb,
                                uint32_t *out_table_id) {
    uint32_t table_id;

    if (min_version > CLRES_VERSION_V1_00 || max_version < CLRES_VERSION_V1_00) {
        return ERROR_REVISION_MISMATCH;
    }

    if (g_log_event_cb == 0U) {
        g_log_event_cb = log_event_cb;
        g_set_status_cb = set_status_cb;
    }

    table_id = lookup_restype_internal(name_ptr, name_len);
    if (table_id == 0U) {
        return ERROR_CLUSTER_RESNAME_NOT_FOUND;
    }

    if (out_table_id != (uint32_t *)0) {
        *out_table_id = table_id;
    }
    return ERROR_SUCCESS;
}

EXPORT uint32_t clusres_get_callback_state(uint32_t which) {
    return (which == 0U) ? g_set_status_cb : g_log_event_cb;
}

EXPORT uint32_t clusres_get_restype_count(void) {
    return BUILTIN_RESTYPE_COUNT;
}

EXPORT uint32_t clusres_restype_count_total(void) {
    uint32_t i;
    uint32_t count = BUILTIN_RESTYPE_COUNT;
    for (i = 0U; i < CUSTOM_RESTYPE_MAX; i++) {
        if (g_custom_types[i].used) {
            count++;
        }
    }
    return count;
}

EXPORT uint32_t clusres_get_restype_name(uint32_t index,
                                         uint8_t *out_ptr,
                                         uint32_t out_cap) {
    uint32_t len;
    if (index >= BUILTIN_RESTYPE_COUNT) {
        return 0U;
    }
    len = cstr_len(g_builtin_types[index].name);
    if (out_ptr != (uint8_t *)0 && out_cap > 0U) {
        uint32_t n = (len < out_cap) ? len : out_cap;
        copy_bytes(out_ptr, (const uint8_t *)g_builtin_types[index].name, n);
    }
    return len;
}

/* Resource type registry helper for registering/updating custom entries */
EXPORT uint32_t clusres_restype_register_custom(const uint8_t *name_ptr,
                                                uint32_t name_len,
                                                uint32_t table_id,
                                                uint32_t flags) {
    uint32_t i;
    uint32_t free_idx = CUSTOM_RESTYPE_MAX;

    if (name_ptr == (const uint8_t *)0 || name_len == 0U ||
        name_len > CUSTOM_RESTYPE_NAME_CAP || table_id == 0U) {
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0U; i < BUILTIN_RESTYPE_COUNT; i++) {
        const uint8_t *b = (const uint8_t *)g_builtin_types[i].name;
        if (eq_ignore_case(name_ptr, name_len, b, cstr_len(g_builtin_types[i].name))) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    for (i = 0U; i < CUSTOM_RESTYPE_MAX; i++) {
        if (g_custom_types[i].used) {
            if (eq_ignore_case(name_ptr, name_len,
                               g_custom_types[i].name,
                               (uint32_t)g_custom_types[i].name_len)) {
                g_custom_types[i].table_id = table_id;
                g_custom_types[i].flags = flags;
                return ERROR_SUCCESS;
            }
        } else if (free_idx == CUSTOM_RESTYPE_MAX) {
            free_idx = i;
        }
    }

    if (free_idx == CUSTOM_RESTYPE_MAX) {
        return ERROR_MORE_DATA;
    }

    g_custom_types[free_idx].used = 1U;
    g_custom_types[free_idx].name_len = (uint8_t)name_len;
    g_custom_types[free_idx].table_id = table_id;
    g_custom_types[free_idx].flags = flags;
    zero_bytes(g_custom_types[free_idx].name, CUSTOM_RESTYPE_NAME_CAP);
    copy_bytes(g_custom_types[free_idx].name, name_ptr, name_len);
    return ERROR_SUCCESS;
}

EXPORT uint32_t clusres_restype_lookup(const uint8_t *name_ptr, uint32_t name_len) {
    return lookup_restype_internal(name_ptr, name_len);
}

/* Mirrors ClusResLogEventWithName0..3 in utils.c (80-char name buffer) */
EXPORT uint32_t clusres_log_event_with_name(uint32_t log_level,
                                            uint32_t log_module,
                                            uint32_t msg_id,
                                            const uint8_t *res_name_ptr,
                                            uint32_t res_name_len,
                                            uint32_t arg_count) {
    uint32_t n;
    if (log_level < LOG_CRITICAL || log_level > LOG_NOISE || arg_count > 3U) {
        return ERROR_INVALID_PARAMETER;
    }
    n = res_name_len;
    if (n >= CLUSRES_LOG_RESNAME_CAP) {
        n = CLUSRES_LOG_RESNAME_CAP - 1U;
    }
    zero_bytes(g_last_event_name, CLUSRES_LOG_RESNAME_CAP);
    if (res_name_ptr != (const uint8_t *)0 && n > 0U) {
        copy_bytes(g_last_event_name, res_name_ptr, n);
    }
    g_last_event_name_len = n;
    g_last_event_level = log_level;
    g_last_event_module = log_module;
    g_last_event_msg_id = msg_id;
    g_last_event_arg_count = arg_count;
    g_event_count++;
    return ERROR_SUCCESS;
}

EXPORT uint32_t clusres_get_last_event_count(void) {
    return g_event_count;
}

EXPORT uint32_t clusres_get_last_event_level(void) {
    return g_last_event_level;
}

EXPORT uint32_t clusres_get_last_event_name(uint8_t *out_ptr, uint32_t out_cap) {
    if (out_ptr != (uint8_t *)0 && out_cap > 0U) {
        uint32_t n = (g_last_event_name_len < out_cap) ? g_last_event_name_len : out_cap;
        copy_bytes(out_ptr, g_last_event_name, n);
    }
    return g_last_event_name_len;
}

/*
 * Mirrors CommonOnlineThread demand-start check/rewrite in common/svc.c:
 * Reject SERVICE_DISABLED with ERROR_SERVICE_DISABLED; rewrite any other
 * start type to SERVICE_DEMAND_START (manual start).
 */
EXPORT uint32_t clusres_svc_rewrite_start_type(uint32_t current_start_type,
                                               uint32_t *out_new_start_type) {
    if (current_start_type == SERVICE_DISABLED) {
        return ERROR_SERVICE_DISABLED;
    }
    if (out_new_start_type != (uint32_t *)0) {
        *out_new_start_type = SERVICE_DEMAND_START;
    }
    return ERROR_SUCCESS;
}

/*
 * Mirrors CommonOnlineThread failure-action rewrite in common/svc.c:
 * Any SC_ACTION_RESTART entry in lpsaActions is rewritten to SC_ACTION_NONE.
 * Returns count of entries rewritten.
 */
EXPORT uint32_t clusres_svc_rewrite_failure_actions(uint32_t *action_types,
                                                    uint32_t count) {
    uint32_t i;
    uint32_t rewritten = 0U;
    if (action_types == (uint32_t *)0) {
        return 0U;
    }
    for (i = 0U; i < count; i++) {
        if (action_types[i] == SC_ACTION_RESTART) {
            action_types[i] = SC_ACTION_NONE;
            rewritten++;
        }
    }
    return rewritten;
}

/* Common service helper lifecycle/state machine from common/svc.c */
EXPORT uint32_t clusres_svc_open(uint32_t resource_handle, uint32_t singleton_check) {
    uint32_t i;
    if (singleton_check != 0U) {
        for (i = 0U; i < CLUSRES_MAX_SVC_SLOTS; i++) {
            if (g_svc_slots[i].used && g_svc_slots[i].online) {
                return 0xFFFFFFFFU;
            }
        }
    }
    for (i = 0U; i < CLUSRES_MAX_SVC_SLOTS; i++) {
        if (!g_svc_slots[i].used) {
            g_svc_slots[i].used = 1U;
            g_svc_slots[i].online = 0U;
            g_svc_slots[i].service_open = 1U;
            g_svc_slots[i].did_stop = 0U;
            g_svc_slots[i].pending_terminate = 0U;
            g_svc_slots[i].resource_handle = resource_handle;
            g_svc_slots[i].service_pid = 0U;
            g_svc_slots[i].start_type = SERVICE_AUTO_START;
            g_svc_slots[i].prev_checkpoint = 0U;
            g_svc_slots[i].resource_checkpoint = 0U;
            g_svc_slots[i].resource_state = CLUSTER_RESOURCE_OFFLINE;
            g_svc_slots[i].retry_time_ms = COMMON_STOP_RETRY_TIME_MS;
            g_svc_slots[i].last_error = ERROR_SUCCESS;
            return i;
        }
    }
    return 0xFFFFFFFFU;
}

EXPORT uint32_t clusres_svc_online_begin(uint32_t slot, uint32_t current_start_type) {
    uint32_t new_start = current_start_type;
    uint32_t status;
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    status = clusres_svc_rewrite_start_type(current_start_type, &new_start);
    if (status != ERROR_SUCCESS) {
        g_svc_slots[slot].resource_state = CLUSTER_RESOURCE_FAILED;
        g_svc_slots[slot].last_error = status;
        return status;
    }
    g_svc_slots[slot].start_type = new_start;
    g_svc_slots[slot].service_pid = 0U;
    g_svc_slots[slot].did_stop = 0U;
    g_svc_slots[slot].pending_terminate = 0U;
    g_svc_slots[slot].prev_checkpoint = 0U;
    g_svc_slots[slot].resource_checkpoint = 1U;
    g_svc_slots[slot].resource_state = CLUSTER_RESOURCE_ONLINE_PENDING;
    g_svc_slots[slot].retry_time_ms = COMMON_STOP_RETRY_TIME_MS;
    g_svc_slots[slot].last_error = ERROR_IO_PENDING;
    return ERROR_IO_PENDING;
}

EXPORT uint32_t clusres_svc_set_terminate_flag(uint32_t slot, uint32_t flag) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_svc_slots[slot].pending_terminate = (flag != 0U) ? 1U : 0U;
    return ERROR_SUCCESS;
}

/* Mirrors CommonOnlineThread QueryServiceStatusEx poll loop in common/svc.c */
EXPORT uint32_t clusres_svc_online_poll(uint32_t slot,
                                        uint32_t svc_state,
                                        uint32_t svc_checkpoint,
                                        uint32_t svc_flags,
                                        uint32_t svc_pid,
                                        uint32_t win32_exit,
                                        uint32_t svc_specific_exit) {
    SvcSlot *s;
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    s = &g_svc_slots[slot];

    if (s->pending_terminate) {
        s->online = 0U;
        s->resource_state = CLUSTER_RESOURCE_FAILED;
        s->last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    if (svc_state == SERVICE_START_PENDING) {
        if (s->prev_checkpoint != svc_checkpoint) {
            s->prev_checkpoint = svc_checkpoint;
            s->resource_checkpoint++;
        }
        s->resource_state = CLUSTER_RESOURCE_ONLINE_PENDING;
        s->last_error = ERROR_IO_PENDING;
        return ERROR_IO_PENDING;
    }

    if (svc_state == SERVICE_RUNNING) {
        s->online = 1U;
        s->resource_state = CLUSTER_RESOURCE_ONLINE;
        if ((svc_flags & SERVICE_RUNS_IN_SYSTEM_PROCESS) == 0U) {
            s->service_pid = svc_pid;
        } else {
            s->service_pid = 0U;
        }
        s->last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    s->online = 0U;
    s->resource_state = CLUSTER_RESOURCE_FAILED;
    if (win32_exit == ERROR_SERVICE_SPECIFIC_ERROR) {
        s->last_error = svc_specific_exit;
    } else {
        s->last_error = win32_exit;
    }
    return s->last_error;
}

/* Mirrors CommonVerifyService (CommonIsAlive / CommonLooksAlive) in svc.c */
EXPORT uint32_t clusres_svc_verify(uint32_t slot, uint32_t svc_state, uint32_t query_ok) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return 0U;
    }
    if (!query_ok) {
        return 0U;
    }
    if (svc_state == SERVICE_RUNNING || svc_state == SERVICE_START_PENDING) {
        return 1U;
    }
    return 0U;
}

EXPORT uint32_t clusres_svc_next_control_code(uint32_t slot) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return 0U;
    }
    return g_svc_slots[slot].did_stop ? SERVICE_CONTROL_INTERROGATE : SERVICE_CONTROL_STOP;
}

/*
 * Mirrors CommonTerminate and CommonOfflineThread stop/poll loops in svc.c:
 * Uses retry_time_ms=30000 and retry_tick=300 for terminate timeout.
 */
EXPORT uint32_t clusres_svc_stop_step(uint32_t slot,
                                      uint32_t control_status,
                                      uint32_t svc_state,
                                      uint32_t is_offline_thread) {
    SvcSlot *s;
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return SVC_STOP_TIMEOUT;
    }
    s = &g_svc_slots[slot];

    if (control_status == ERROR_SUCCESS) {
        s->did_stop = 1U;
        if (svc_state == SERVICE_STOPPED) {
            s->online = 0U;
            s->service_open = 0U;
            s->service_pid = 0U;
            s->resource_state = CLUSTER_RESOURCE_OFFLINE;
            s->last_error = ERROR_SUCCESS;
            return SVC_STOP_DONE;
        }
    }

    if (control_status == ERROR_SHUTDOWN_IN_PROGRESS) {
        s->last_error = ERROR_SHUTDOWN_IN_PROGRESS;
        return SVC_STOP_FORCE_TERMINATE;
    }

    if (control_status == ERROR_EXCEPTION_IN_SERVICE ||
        control_status == ERROR_PROCESS_ABORTED ||
        control_status == ERROR_SERVICE_NOT_ACTIVE) {
        s->online = 0U;
        s->service_open = 0U;
        s->service_pid = 0U;
        s->resource_state = CLUSTER_RESOURCE_OFFLINE;
        s->last_error = control_status;
        return SVC_STOP_DONE;
    }

    if (is_offline_thread == 0U) {
        if (s->retry_time_ms <= COMMON_STOP_RETRY_TICK_MS) {
            s->retry_time_ms = 0U;
            s->online = 0U;
            s->last_error = control_status;
            return SVC_STOP_TIMEOUT;
        }
        s->retry_time_ms -= COMMON_STOP_RETRY_TICK_MS;
    }

    s->resource_state = CLUSTER_RESOURCE_OFFLINE_PENDING;
    s->last_error = control_status;
    return SVC_STOP_WAIT;
}

EXPORT uint32_t clusres_svc_close(uint32_t slot) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_svc_slots[slot].used = 0U;
    g_svc_slots[slot].online = 0U;
    g_svc_slots[slot].service_open = 0U;
    g_svc_slots[slot].did_stop = 0U;
    g_svc_slots[slot].pending_terminate = 0U;
    g_svc_slots[slot].service_pid = 0U;
    g_svc_slots[slot].resource_state = CLUSTER_RESOURCE_STATE_UNKNOWN;
    g_svc_slots[slot].last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

EXPORT uint32_t clusres_svc_get_state(uint32_t slot) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return CLUSTER_RESOURCE_STATE_UNKNOWN;
    }
    return g_svc_slots[slot].resource_state;
}

EXPORT uint32_t clusres_svc_get_checkpoint(uint32_t slot) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return 0U;
    }
    return g_svc_slots[slot].resource_checkpoint;
}

EXPORT uint32_t clusres_svc_get_pid(uint32_t slot) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return 0U;
    }
    return g_svc_slots[slot].service_pid;
}

EXPORT uint32_t clusres_svc_get_retry_remaining(uint32_t slot) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return 0U;
    }
    return g_svc_slots[slot].retry_time_ms;
}

EXPORT uint32_t clusres_svc_get_last_error(uint32_t slot) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    return g_svc_slots[slot].last_error;
}

EXPORT uint32_t clusres_svc_get_start_type(uint32_t slot) {
    if (slot >= CLUSRES_MAX_SVC_SLOTS || !g_svc_slots[slot].used) {
        return 0U;
    }
    return g_svc_slots[slot].start_type;
}

/* Checkpoint sizing helper for CommonResourceControl / CommonResourceTypeControl */
EXPORT void clusres_svc_set_checkpoint_sizes(uint32_t reg_sync_bytes,
                                             uint32_t crypto_sync_bytes) {
    g_reg_sync_bytes = reg_sync_bytes;
    g_crypto_sync_bytes = crypto_sync_bytes;
}

static uint32_t control_size_check(uint32_t required,
                                   uint32_t has_out_buf,
                                   uint32_t out_buf_size,
                                   uint32_t *out_bytes_needed) {
    if (out_bytes_needed != (uint32_t *)0) {
        *out_bytes_needed = required;
    }
    if (required == 0U) {
        return ERROR_SUCCESS;
    }
    if (out_buf_size < required) {
        return has_out_buf ? ERROR_MORE_DATA : ERROR_SUCCESS;
    }
    return ERROR_SUCCESS;
}

/* Mirrors CommonResourceControl in common/svc.c */
EXPORT uint32_t clusres_svc_resource_control(uint32_t control_code,
                                             uint32_t has_out_buf,
                                             uint32_t out_buf_size,
                                             uint32_t *out_bytes_needed) {
    if (control_code == CLUSCTL_RESOURCE_UNKNOWN) {
        if (out_bytes_needed != (uint32_t *)0) {
            *out_bytes_needed = 0U;
        }
        return ERROR_SUCCESS;
    }
    if (control_code == CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES) {
        return control_size_check(CLUSRES_COMMON_DEPEND_DATA_SIZE,
                                  has_out_buf, out_buf_size, out_bytes_needed);
    }
    if (control_code == CLUSCTL_RESOURCE_GET_REGISTRY_CHECKPOINTS) {
        return control_size_check(g_reg_sync_bytes,
                                  has_out_buf, out_buf_size, out_bytes_needed);
    }
    if (control_code == CLUSCTL_RESOURCE_GET_CRYPTO_CHECKPOINTS) {
        return control_size_check(g_crypto_sync_bytes,
                                  has_out_buf, out_buf_size, out_bytes_needed);
    }
    return ERROR_INVALID_FUNCTION;
}

/* Mirrors CommonResourceTypeControl in common/svc.c */
EXPORT uint32_t clusres_svc_restype_control(uint32_t control_code,
                                            uint32_t has_out_buf,
                                            uint32_t out_buf_size,
                                            uint32_t *out_bytes_needed) {
    if (control_code == CLUSCTL_RESOURCE_TYPE_UNKNOWN) {
        if (out_bytes_needed != (uint32_t *)0) {
            *out_bytes_needed = 0U;
        }
        return ERROR_SUCCESS;
    }
    if (control_code == CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES) {
        return control_size_check(CLUSRES_COMMON_DEPEND_DATA_SIZE,
                                  has_out_buf, out_buf_size, out_bytes_needed);
    }
    if (control_code == CLUSCTL_RESOURCE_TYPE_GET_REGISTRY_CHECKPOINTS) {
        return control_size_check(g_reg_sync_bytes,
                                  has_out_buf, out_buf_size, out_bytes_needed);
    }
    if (control_code == CLUSCTL_RESOURCE_TYPE_GET_CRYPTO_CHECKPOINTS) {
        return control_size_check(g_crypto_sync_bytes,
                                  has_out_buf, out_buf_size, out_bytes_needed);
    }
    return ERROR_INVALID_FUNCTION;
}
