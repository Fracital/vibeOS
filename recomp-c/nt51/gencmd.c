/*
 * Standalone freestanding C->WASM port of the NT 5.1 Cluster Generic
 * Command Resource DLL (gencmd.dll).
 *
 * Grounded in real NT 5.1 source files:
 *   - base/cluster/resdll/gencmd/gencmd.c
 *   - base/cluster/resdll/gencmd/gencmd.def
 *   - base/cluster/resdll/gencmd/sources (DLLBASE=0x7F220000, DLLENTRY=GenCmdDllEntryPoint)
 *   - base/cluster/resdll/gencmd/gencmd.rc ("NT Cluster Generic Command Resource")
 *   - public/sdk/inc/resapi.h (CLRES_VERSION_V1_00, LOG_INFORMATION, LOG_WARNING, LOG_ERROR)
 *   - public/sdk/inc/clusapi.h (CLUSCTL_RESOURCE_*, ClusterResource*)
 *   - public/sdk/inc/winerror.h (ERROR_*)
 *
 * No heap allocations, no libc, no memcpy/memset struct copies, and no 64-bit
 * integer operations that would emit compiler runtime helpers such as __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* From public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                 0u
#define ERROR_INVALID_FUNCTION        1u
#define ERROR_FILE_NOT_FOUND          2u
#define ERROR_INVALID_DATA            13u
#define ERROR_INVALID_PARAMETER       87u
#define ERROR_MORE_DATA               234u
#define ERROR_UNKNOWN_REVISION        1305u
#define ERROR_REVISION_MISMATCH       1306u
#define ERROR_RESOURCE_NOT_AVAILABLE  5006u
#define ERROR_RESOURCE_NOT_FOUND      5007u
#define ERROR_RESOURCE_PROPERTIES_STORED 5024u

/* From base/cluster/resdll/gencmd/gencmd.c */
#define GENCMD_MAX_APPS               200u
#define GENCMD_DLL_PROCESS_ATTACH     1u
#define GENCMD_DLL_PROCESS_DETACH     0u
#define GENCMD_DLL_BASE               0x7F220000u

/* From public/sdk/inc/resapi.h */
#define CLRES_VERSION_V1_00           0x100u
#define LOG_INFORMATION               0u
#define LOG_WARNING                   1u
#define LOG_ERROR                     2u

/* From public/sdk/inc/clusapi.h */
#define ClusterResourceStateUnknown   0xFFFFFFFFu
#define ClusterResourceInitializing   1u
#define ClusterResourceOnline         2u
#define ClusterResourceOffline        3u
#define ClusterResourceFailed         4u

#define CLUS_ACCESS_ANY               0u
#define CLUS_ACCESS_READ              1u
#define CLUS_ACCESS_WRITE             2u
#define CLUS_NO_MODIFY                0u
#define CLUS_MODIFY                   1u
#define CLUS_OBJECT_RESOURCE          1u
#define CLUS_OBJECT_RESOURCE_TYPE     2u

#define CLUSCTL_ACCESS_SHIFT          0u
#define CLUSCTL_FUNCTION_SHIFT        2u
#define CLCTL_MODIFY_SHIFT            22u
#define CLUSCTL_OBJECT_SHIFT          24u

#define CLCTL_EXTERNAL_CODE(fn, access, modify) \
    (((uint32_t)(access) << CLUSCTL_ACCESS_SHIFT) | \
     ((uint32_t)(fn) << CLUSCTL_FUNCTION_SHIFT) | \
     ((uint32_t)(modify) << CLCTL_MODIFY_SHIFT))

#define CLUSCTL_RESOURCE_CODE(fn) \
    (((uint32_t)CLUS_OBJECT_RESOURCE << CLUSCTL_OBJECT_SHIFT) | (fn))
#define CLUSCTL_RESOURCE_TYPE_CODE(fn) \
    (((uint32_t)CLUS_OBJECT_RESOURCE_TYPE << CLUSCTL_OBJECT_SHIFT) | (fn))

#define CLUSCTL_RESOURCE_UNKNOWN \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_CHARACTERISTICS \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(1u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_FLAGS \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(2u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(30u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(32u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(33u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(34u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))

#define CLUSCTL_RESOURCE_TYPE_UNKNOWN \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))

/* Parameter IDs for gencmd properties */
#define GENCMD_PARAM_IMAGE_NAME       1u
#define GENCMD_PARAM_ON_COMMAND       2u
#define GENCMD_PARAM_OFF_COMMAND      3u
#define GENCMD_PARAM_CURRENT_DIR      4u

/* Timeout defaults (milliseconds) for standalone health evaluation */
#define GENCMD_DEFAULT_LOOKSALIVE_TIMEOUT_MS 5000u
#define GENCMD_DEFAULT_ISALIVE_TIMEOUT_MS    60000u
#define GENCMD_MIN_TIMEOUT_MS                100u
#define GENCMD_MAX_TIMEOUT_MS                600000u

/* Command validation flags */
#define GENCMD_VAL_OK                 0u
#define GENCMD_VAL_EMPTY              1u
#define GENCMD_VAL_TOO_LONG           2u
#define GENCMD_VAL_BAD_CHAR           3u
#define GENCMD_VAL_UNBALANCED_QUOTE   4u

/* Exit code evaluation classes */
#define GENCMD_EXIT_SUCCESS           0u
#define GENCMD_EXIT_RETRYABLE         1u
#define GENCMD_EXIT_FATAL             2u

/* Static string buffer sizes */
#define GENCMD_MAX_PATH_LEN           128u
#define GENCMD_MAX_CMD_LEN            256u
#define GENCMD_SCRATCH_SIZE           512u
#define GENCMD_MAX_LOGS               16u

/*
 * Mirrors MY_PROCESS_INFORMATION from base/cluster/resdll/gencmd/gencmd.c
 * with inline fixed-size string buffers (no LocalAlloc).
 */
typedef struct _GENCMD_PROCESS_INFO {
    uint32_t in_use;
    uint32_t index;              /* 1-based RESID */
    uint32_t resource_handle;
    uint32_t state;              /* ClusterResource* */
    uint32_t h_process;
    uint32_t h_thread;
    uint32_t process_id;
    uint32_t thread_id;
    uint32_t looks_alive_timeout_ms;
    uint32_t is_alive_timeout_ms;
    uint32_t last_online_exit_code;
    uint32_t last_offline_exit_code;
    uint32_t online_count;
    uint32_t offline_count;
    uint32_t terminate_count;
    uint32_t last_error;
    uint32_t has_image_name;
    uint32_t has_on_cmd;
    uint32_t has_off_cmd;
    uint32_t has_cur_dir;
    uint8_t  image_name[GENCMD_MAX_PATH_LEN];
    uint8_t  on_command[GENCMD_MAX_CMD_LEN];
    uint8_t  off_command[GENCMD_MAX_CMD_LEN];
    uint8_t  cur_dir[GENCMD_MAX_PATH_LEN];
} GENCMD_PROCESS_INFO;

typedef struct _GENCMD_LOG_ENTRY {
    uint32_t level;
    uint32_t resource_handle;
    uint32_t code;
} GENCMD_LOG_ENTRY;

/* Global state (mirrors ProcessInfo[MAX_APPS] and ProcessLock in gencmd.c) */
static uint32_t g_initialized = 0u;
static uint32_t g_lock_held = 0u;
static uint32_t g_log_enabled = 0u;
static uint32_t g_next_pid = 1000u;
static uint32_t g_next_tid = 2000u;
static uint32_t g_last_error = ERROR_SUCCESS;

/*
 * Staging parameters used by GenCmdOpen when callers do not have a live
 * cluster registry key handle.
 */
static uint8_t g_stage_image[GENCMD_MAX_PATH_LEN];
static uint8_t g_stage_on_cmd[GENCMD_MAX_CMD_LEN];
static uint8_t g_stage_off_cmd[GENCMD_MAX_CMD_LEN];
static uint8_t g_stage_cur_dir[GENCMD_MAX_PATH_LEN];
static uint32_t g_stage_has_image = 0u;
static uint32_t g_stage_has_on = 0u;
static uint32_t g_stage_has_off = 0u;
static uint32_t g_stage_has_dir = 0u;
static uint32_t g_stage_looks_alive_ms = GENCMD_DEFAULT_LOOKSALIVE_TIMEOUT_MS;
static uint32_t g_stage_is_alive_ms = GENCMD_DEFAULT_ISALIVE_TIMEOUT_MS;

static GENCMD_PROCESS_INFO g_process_info[GENCMD_MAX_APPS];
static GENCMD_LOG_ENTRY g_logs[GENCMD_MAX_LOGS];
static uint32_t g_log_head = 0u;
static uint32_t g_log_count = 0u;
static uint8_t g_scratch[GENCMD_SCRATCH_SIZE];

/* Freestanding byte loops (avoid libc memcpy/memset emission) */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t str_len_bounded(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint32_t copy_cstr(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_len) {
    uint32_t i;
    uint32_t limit;
    if (dst_cap == 0u) {
        return 0u;
    }
    limit = dst_cap - 1u;
    if (src_len < limit) {
        limit = src_len;
    }
    for (i = 0u; i < limit; i++) {
        if (src[i] == 0u) {
            break;
        }
        dst[i] = src[i];
    }
    dst[i] = 0u;
    return i;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

/* Matches _wcsicmp(ResourceType, L"Generic Command") in gencmd.c Startup() */
static uint32_t eq_ascii_ci(const uint8_t *a, uint32_t a_len, const char *b) {
    uint32_t i = 0u;
    while (i < a_len && b[i] != 0) {
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)b[i])) {
            return 0u;
        }
        i++;
    }
    if (i != a_len) {
        return 0u;
    }
    if (b[i] != 0) {
        return 0u;
    }
    return 1u;
}

static void record_log(uint32_t level, uint32_t resource_handle, uint32_t code) {
    uint32_t idx = g_log_head;
    g_logs[idx].level = level;
    g_logs[idx].resource_handle = resource_handle;
    g_logs[idx].code = code;
    g_log_head = (idx + 1u) % GENCMD_MAX_LOGS;
    if (g_log_count < GENCMD_MAX_LOGS) {
        g_log_count++;
    }
}

static void clear_process_slot(GENCMD_PROCESS_INFO *slot) {
    slot->in_use = 0u;
    slot->index = 0u;
    slot->resource_handle = 0u;
    slot->state = ClusterResourceOffline;
    slot->h_process = 0u;
    slot->h_thread = 0u;
    slot->process_id = 0u;
    slot->thread_id = 0u;
    slot->looks_alive_timeout_ms = GENCMD_DEFAULT_LOOKSALIVE_TIMEOUT_MS;
    slot->is_alive_timeout_ms = GENCMD_DEFAULT_ISALIVE_TIMEOUT_MS;
    slot->last_online_exit_code = 0u;
    slot->last_offline_exit_code = 0u;
    slot->online_count = 0u;
    slot->offline_count = 0u;
    slot->terminate_count = 0u;
    slot->last_error = ERROR_SUCCESS;
    slot->has_image_name = 0u;
    slot->has_on_cmd = 0u;
    slot->has_off_cmd = 0u;
    slot->has_cur_dir = 0u;
    zero_bytes(slot->image_name, GENCMD_MAX_PATH_LEN);
    zero_bytes(slot->on_command, GENCMD_MAX_CMD_LEN);
    zero_bytes(slot->off_command, GENCMD_MAX_CMD_LEN);
    zero_bytes(slot->cur_dir, GENCMD_MAX_PATH_LEN);
}

static GENCMD_PROCESS_INFO *lookup_slot(uint32_t resid) {
    uint32_t idx;
    if (resid == 0u || resid > GENCMD_MAX_APPS) {
        return (GENCMD_PROCESS_INFO *)0;
    }
    idx = resid - 1u;
    if (g_process_info[idx].in_use == 0u) {
        return (GENCMD_PROCESS_INFO *)0;
    }
    if (g_process_info[idx].index != resid) {
        return (GENCMD_PROCESS_INFO *)0;
    }
    return &g_process_info[idx];
}

/*
 * Command-line validation for OnlineCommand, OfflineCommand, ImageName, and
 * WorkingDir. Rejects control characters (below 0x20 except tab), oversized
 * strings, and unbalanced double quotes.
 */
static uint32_t validate_command_line(const uint8_t *cmd, uint32_t len, uint32_t max_len, uint32_t allow_empty) {
    uint32_t i;
    uint32_t in_quote = 0u;
    uint32_t non_ws = 0u;

    if (len >= max_len) {
        return GENCMD_VAL_TOO_LONG;
    }
    if (len == 0u) {
        return allow_empty ? GENCMD_VAL_OK : GENCMD_VAL_EMPTY;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = cmd[i];
        if (c == 0u) {
            break;
        }
        if (c < 0x20u && c != (uint8_t)'\t') {
            return GENCMD_VAL_BAD_CHAR;
        }
        if (c != (uint8_t)' ' && c != (uint8_t)'\t') {
            non_ws = 1u;
        }
        if (c == (uint8_t)'"') {
            in_quote ^= 1u;
        }
    }
    if (in_quote != 0u) {
        return GENCMD_VAL_UNBALANCED_QUOTE;
    }
    if (non_ws == 0u && !allow_empty) {
        return GENCMD_VAL_EMPTY;
    }
    return GENCMD_VAL_OK;
}

static uint32_t validate_timeout_ms(uint32_t ms) {
    if (ms < GENCMD_MIN_TIMEOUT_MS || ms > GENCMD_MAX_TIMEOUT_MS) {
        return 0u;
    }
    return 1u;
}

/* Deterministic exit-code classification for command execution results */
WASM_EXPORT uint32_t gencmd_eval_exit_code(uint32_t exit_code) {
    if (exit_code == 0u) {
        return GENCMD_EXIT_SUCCESS;
    }
    /* Transient Win32 / POSIX-style busy or timeout exit codes */
    if (exit_code == 75u || exit_code == 258u || exit_code == 1460u || exit_code == 170u) {
        return GENCMD_EXIT_RETRYABLE;
    }
    return GENCMD_EXIT_FATAL;
}

/* Exported scratch buffer accessors for zero-import JS/WASM callers */
WASM_EXPORT uint32_t gencmd_get_scratch_ptr(void) {
    return (uint32_t)g_scratch;
}

WASM_EXPORT uint32_t gencmd_get_scratch_size(void) {
    return GENCMD_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t gencmd_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t gencmd_get_max_apps(void) {
    return GENCMD_MAX_APPS;
}

WASM_EXPORT uint32_t gencmd_get_dll_base(void) {
    return GENCMD_DLL_BASE;
}

WASM_EXPORT uint32_t gencmd_get_version(void) {
    return CLRES_VERSION_V1_00;
}

WASM_EXPORT uint32_t gencmd_get_log_count(void) {
    return g_log_count;
}

WASM_EXPORT uint32_t gencmd_get_log_code(uint32_t idx) {
    if (idx >= g_log_count) {
        return 0u;
    }
    return g_logs[idx].code;
}

WASM_EXPORT void gencmd_reset_all(void) {
    uint32_t i;
    g_initialized = 0u;
    g_lock_held = 0u;
    g_log_enabled = 0u;
    g_next_pid = 1000u;
    g_next_tid = 2000u;
    g_last_error = ERROR_SUCCESS;
    g_stage_has_image = 0u;
    g_stage_has_on = 0u;
    g_stage_has_off = 0u;
    g_stage_has_dir = 0u;
    g_stage_looks_alive_ms = GENCMD_DEFAULT_LOOKSALIVE_TIMEOUT_MS;
    g_stage_is_alive_ms = GENCMD_DEFAULT_ISALIVE_TIMEOUT_MS;
    zero_bytes(g_stage_image, GENCMD_MAX_PATH_LEN);
    zero_bytes(g_stage_on_cmd, GENCMD_MAX_CMD_LEN);
    zero_bytes(g_stage_off_cmd, GENCMD_MAX_CMD_LEN);
    zero_bytes(g_stage_cur_dir, GENCMD_MAX_PATH_LEN);
    for (i = 0u; i < GENCMD_MAX_APPS; i++) {
        clear_process_slot(&g_process_info[i]);
    }
    for (i = 0u; i < GENCMD_MAX_LOGS; i++) {
        g_logs[i].level = 0u;
        g_logs[i].resource_handle = 0u;
        g_logs[i].code = 0u;
    }
    g_log_head = 0u;
    g_log_count = 0u;
    zero_bytes(g_scratch, GENCMD_SCRATCH_SIZE);
}

/* Mirrors GenCmdInit() and GenCmdDllEntryPoint() in gencmd.c */
WASM_EXPORT uint32_t gencmd_dll_entry(uint32_t reason) {
    if (reason == GENCMD_DLL_PROCESS_ATTACH) {
        g_initialized = 1u;
        g_lock_held = 0u;
        return 1u;
    }
    if (reason == GENCMD_DLL_PROCESS_DETACH) {
        g_initialized = 0u;
        return 1u;
    }
    return 1u;
}

/*
 * Mirrors Startup() in base/cluster/resdll/gencmd/gencmd.c.
 * ResourceType bytes are read from g_scratch[0..type_len].
 * In real NT 5.1 gencmd.c, GenCmdLogEvent = LogEvent is placed after
 * return(ERROR_SUCCESS) on line 158; here we enable logging safely when
 * Startup succeeds so callers do not observe a NULL callback.
 */
WASM_EXPORT uint32_t gencmd_startup(uint32_t type_len, uint32_t min_ver, uint32_t max_ver) {
    if (!eq_ascii_ci(g_scratch, type_len, "Generic Command")) {
        g_last_error = ERROR_UNKNOWN_REVISION;
        return ERROR_UNKNOWN_REVISION;
    }
    if (min_ver <= CLRES_VERSION_V1_00 && max_ver >= CLRES_VERSION_V1_00) {
        g_log_enabled = 1u;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    g_last_error = ERROR_REVISION_MISMATCH;
    return ERROR_REVISION_MISMATCH;
}

/* Stage string parameter in g_scratch[0..len] before calling gencmd_open */
WASM_EXPORT uint32_t gencmd_stage_param(uint32_t param_id, uint32_t len) {
    uint32_t val;
    if (len > GENCMD_SCRATCH_SIZE) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (param_id == GENCMD_PARAM_IMAGE_NAME) {
        val = validate_command_line(g_scratch, len, GENCMD_MAX_PATH_LEN, 0u);
        if (val != GENCMD_VAL_OK) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        copy_cstr(g_stage_image, GENCMD_MAX_PATH_LEN, g_scratch, len);
        g_stage_has_image = 1u;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    if (param_id == GENCMD_PARAM_ON_COMMAND) {
        val = validate_command_line(g_scratch, len, GENCMD_MAX_CMD_LEN, 1u);
        if (val != GENCMD_VAL_OK) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        copy_cstr(g_stage_on_cmd, GENCMD_MAX_CMD_LEN, g_scratch, len);
        g_stage_has_on = (len > 0u) ? 1u : 0u;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    if (param_id == GENCMD_PARAM_OFF_COMMAND) {
        val = validate_command_line(g_scratch, len, GENCMD_MAX_CMD_LEN, 1u);
        if (val != GENCMD_VAL_OK) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        copy_cstr(g_stage_off_cmd, GENCMD_MAX_CMD_LEN, g_scratch, len);
        g_stage_has_off = (len > 0u) ? 1u : 0u;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    if (param_id == GENCMD_PARAM_CURRENT_DIR) {
        val = validate_command_line(g_scratch, len, GENCMD_MAX_PATH_LEN, 1u);
        if (val != GENCMD_VAL_OK) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        copy_cstr(g_stage_cur_dir, GENCMD_MAX_PATH_LEN, g_scratch, len);
        g_stage_has_dir = (len > 0u) ? 1u : 0u;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    g_last_error = ERROR_INVALID_PARAMETER;
    return ERROR_INVALID_PARAMETER;
}

WASM_EXPORT uint32_t gencmd_stage_timeouts(uint32_t looks_alive_ms, uint32_t is_alive_ms) {
    if (!validate_timeout_ms(looks_alive_ms) || !validate_timeout_ms(is_alive_ms)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (looks_alive_ms > is_alive_ms) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    g_stage_looks_alive_ms = looks_alive_ms;
    g_stage_is_alive_ms = is_alive_ms;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t gencmd_validate_command(uint32_t len, uint32_t allow_empty) {
    return validate_command_line(g_scratch, len, GENCMD_MAX_CMD_LEN, allow_empty);
}

/*
 * Mirrors GenCmdOpen() in base/cluster/resdll/gencmd/gencmd.c.
 * Requires ImageName to be staged; OnCommandLine/OffCommandLine default to
 * empty, CurrentDirectory empty is treated as unset.
 * Returns 1-based RESID, or 0 on failure.
 */
WASM_EXPORT uint32_t gencmd_open(uint32_t resource_handle) {
    uint32_t i;
    GENCMD_PROCESS_INFO *slot;

    if (g_log_enabled != 0u) {
        record_log(LOG_INFORMATION, resource_handle, 1u);
    }

    if (g_initialized == 0u) {
        g_initialized = 1u;
    }

    if (g_stage_has_image == 0u || str_len_bounded(g_stage_image, GENCMD_MAX_PATH_LEN) == 0u) {
        record_log(LOG_ERROR, resource_handle, ERROR_FILE_NOT_FOUND);
        g_last_error = ERROR_FILE_NOT_FOUND;
        return 0u;
    }

    g_lock_held = 1u;
    slot = (GENCMD_PROCESS_INFO *)0;
    for (i = 0u; i < GENCMD_MAX_APPS; i++) {
        if (g_process_info[i].in_use == 0u) {
            slot = &g_process_info[i];
            break;
        }
    }
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        g_lock_held = 0u;
        record_log(LOG_ERROR, resource_handle, ERROR_RESOURCE_NOT_AVAILABLE);
        g_last_error = ERROR_RESOURCE_NOT_AVAILABLE;
        return 0u;
    }

    clear_process_slot(slot);
    slot->in_use = 1u;
    slot->index = i + 1u;
    slot->resource_handle = resource_handle;
    slot->state = ClusterResourceOffline;
    slot->looks_alive_timeout_ms = g_stage_looks_alive_ms;
    slot->is_alive_timeout_ms = g_stage_is_alive_ms;

    copy_cstr(slot->image_name, GENCMD_MAX_PATH_LEN, g_stage_image, str_len_bounded(g_stage_image, GENCMD_MAX_PATH_LEN));
    slot->has_image_name = 1u;

    if (g_stage_has_on != 0u) {
        copy_cstr(slot->on_command, GENCMD_MAX_CMD_LEN, g_stage_on_cmd, str_len_bounded(g_stage_on_cmd, GENCMD_MAX_CMD_LEN));
        slot->has_on_cmd = 1u;
    } else {
        record_log(LOG_INFORMATION, resource_handle, 2u);
    }

    if (g_stage_has_off != 0u) {
        copy_cstr(slot->off_command, GENCMD_MAX_CMD_LEN, g_stage_off_cmd, str_len_bounded(g_stage_off_cmd, GENCMD_MAX_CMD_LEN));
        slot->has_off_cmd = 1u;
    } else {
        record_log(LOG_INFORMATION, resource_handle, 3u);
    }

    if (g_stage_has_dir != 0u) {
        copy_cstr(slot->cur_dir, GENCMD_MAX_PATH_LEN, g_stage_cur_dir, str_len_bounded(g_stage_cur_dir, GENCMD_MAX_PATH_LEN));
        slot->has_cur_dir = 1u;
    }

    g_lock_held = 0u;
    g_last_error = ERROR_SUCCESS;
    return slot->index;
}

/*
 * Mirrors GenCmdOnline() in base/cluster/resdll/gencmd/gencmd.c.
 * Simulates CreateProcess(AppName, OnCommandLine, ..., CurDir, ...) using
 * caller-supplied exit_code for deterministic evaluation.
 */
WASM_EXPORT uint32_t gencmd_online(uint32_t resid, uint32_t simulated_exit_code) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    uint32_t exit_class;

    if (slot == (GENCMD_PROCESS_INFO *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    slot->state = ClusterResourceInitializing;
    record_log(LOG_INFORMATION, slot->resource_handle, 10u);

    slot->process_id = g_next_pid++;
    slot->thread_id = g_next_tid++;
    slot->h_process = slot->process_id | 0x80000000u;
    slot->h_thread = slot->thread_id | 0x40000000u;
    slot->last_online_exit_code = simulated_exit_code;
    slot->online_count++;

    exit_class = gencmd_eval_exit_code(simulated_exit_code);
    if (exit_class != GENCMD_EXIT_SUCCESS) {
        slot->state = ClusterResourceFailed;
        slot->last_error = simulated_exit_code;
        record_log(LOG_ERROR, slot->resource_handle, simulated_exit_code);
        g_last_error = simulated_exit_code;
        return simulated_exit_code;
    }

    slot->state = ClusterResourceOnline;
    slot->last_error = ERROR_SUCCESS;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Mirrors GenCmdTerminate() in base/cluster/resdll/gencmd/gencmd.c.
 * Executes the offline command line against the resource slot.
 */
WASM_EXPORT void gencmd_terminate(uint32_t resid, uint32_t simulated_exit_code) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return;
    }

    slot->process_id = g_next_pid++;
    slot->thread_id = g_next_tid++;
    slot->h_process = slot->process_id | 0x80000000u;
    slot->h_thread = slot->thread_id | 0x40000000u;
    slot->last_offline_exit_code = simulated_exit_code;
    slot->terminate_count++;
    slot->state = ClusterResourceOffline;
    if (simulated_exit_code != 0u) {
        slot->last_error = simulated_exit_code;
        record_log(LOG_ERROR, slot->resource_handle, simulated_exit_code);
    } else {
        slot->last_error = ERROR_SUCCESS;
    }
}

/*
 * Mirrors GenCmdOffline() in base/cluster/resdll/gencmd/gencmd.c.
 * Calls GenCmdTerminate and returns ERROR_SUCCESS.
 */
WASM_EXPORT uint32_t gencmd_offline(uint32_t resid, uint32_t simulated_exit_code) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot->offline_count++;
    gencmd_terminate(resid, simulated_exit_code);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Mirrors GenCmdIsAlive() in base/cluster/resdll/gencmd/gencmd.c.
 * Always returns TRUE (1) in NT 5.1 gencmd.c.
 */
WASM_EXPORT uint32_t gencmd_is_alive(uint32_t resid) {
    (void)resid;
    return 1u;
}

/*
 * Mirrors GenCmdLooksAlive() in base/cluster/resdll/gencmd/gencmd.c.
 * Returns TRUE (1) if the resource slot is present, FALSE (0) otherwise.
 */
WASM_EXPORT uint32_t gencmd_looks_alive(uint32_t resid) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        return 0u;
    }
    return 1u;
}

/* Timeout-aware health helper using configured LooksAlive/IsAlive budgets */
WASM_EXPORT uint32_t gencmd_check_timeout(uint32_t resid, uint32_t elapsed_ms, uint32_t is_deep) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    uint32_t limit;
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        return 0u;
    }
    limit = is_deep ? slot->is_alive_timeout_ms : slot->looks_alive_timeout_ms;
    return (elapsed_ms <= limit) ? 1u : 0u;
}

/* Mirrors GenCmdClose() in base/cluster/resdll/gencmd/gencmd.c */
WASM_EXPORT void gencmd_close(uint32_t resid) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return;
    }
    record_log(LOG_INFORMATION, slot->resource_handle, 20u);
    clear_process_slot(slot);
    g_last_error = ERROR_SUCCESS;
}

/* Readback helpers for tests and host integration */
WASM_EXPORT uint32_t gencmd_get_state(uint32_t resid) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        return ClusterResourceStateUnknown;
    }
    return slot->state;
}

WASM_EXPORT uint32_t gencmd_get_pid(uint32_t resid) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        return 0u;
    }
    return slot->process_id;
}

WASM_EXPORT uint32_t gencmd_get_online_count(uint32_t resid) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        return 0u;
    }
    return slot->online_count;
}

WASM_EXPORT uint32_t gencmd_get_param_len(uint32_t resid, uint32_t param_id) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        return 0u;
    }
    if (param_id == GENCMD_PARAM_IMAGE_NAME) {
        return str_len_bounded(slot->image_name, GENCMD_MAX_PATH_LEN);
    }
    if (param_id == GENCMD_PARAM_ON_COMMAND) {
        return str_len_bounded(slot->on_command, GENCMD_MAX_CMD_LEN);
    }
    if (param_id == GENCMD_PARAM_OFF_COMMAND) {
        return str_len_bounded(slot->off_command, GENCMD_MAX_CMD_LEN);
    }
    if (param_id == GENCMD_PARAM_CURRENT_DIR) {
        return str_len_bounded(slot->cur_dir, GENCMD_MAX_PATH_LEN);
    }
    return 0u;
}

/*
 * Cluster resource control dispatcher matching CLUSCTL_RESOURCE_* codes.
 * Writes response bytes into g_scratch for read queries when appropriate.
 */
WASM_EXPORT uint32_t gencmd_resource_control(uint32_t resid, uint32_t control_code, uint32_t in_val) {
    GENCMD_PROCESS_INFO *slot = lookup_slot(resid);
    if (slot == (GENCMD_PROCESS_INFO *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    switch (control_code) {
    case CLUSCTL_RESOURCE_UNKNOWN:
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_GET_CHARACTERISTICS:
        g_scratch[0] = 0u;
        g_scratch[1] = 0u;
        g_scratch[2] = 0u;
        g_scratch[3] = 0u;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_GET_FLAGS:
        g_scratch[0] = 0u;
        g_scratch[1] = 0u;
        g_scratch[2] = 0u;
        g_scratch[3] = 0u;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES: {
        static const char names[] = "ImageName\0OnCommandLine\0OffCommandLine\0CurrentDirectory\0";
        uint32_t i;
        for (i = 0u; i < (uint32_t)(sizeof(names) - 1u); i++) {
            g_scratch[i] = (uint8_t)names[i];
        }
        g_scratch[i] = 0u;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES:
        if (slot->has_image_name == 0u) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        if (validate_command_line(slot->image_name, str_len_bounded(slot->image_name, GENCMD_MAX_PATH_LEN), GENCMD_MAX_PATH_LEN, 0u) != GENCMD_VAL_OK) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        if (validate_command_line(slot->on_command, str_len_bounded(slot->on_command, GENCMD_MAX_CMD_LEN), GENCMD_MAX_CMD_LEN, 1u) != GENCMD_VAL_OK) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        if (validate_command_line(slot->off_command, str_len_bounded(slot->off_command, GENCMD_MAX_CMD_LEN), GENCMD_MAX_CMD_LEN, 1u) != GENCMD_VAL_OK) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        if (validate_command_line(slot->cur_dir, str_len_bounded(slot->cur_dir, GENCMD_MAX_PATH_LEN), GENCMD_MAX_PATH_LEN, 1u) != GENCMD_VAL_OK) {
            g_last_error = ERROR_INVALID_DATA;
            return ERROR_INVALID_DATA;
        }
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES:
        if (!validate_timeout_ms(in_val)) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
        slot->looks_alive_timeout_ms = in_val;
        g_last_error = ERROR_RESOURCE_PROPERTIES_STORED;
        return ERROR_RESOURCE_PROPERTIES_STORED;
    default:
        g_last_error = ERROR_INVALID_FUNCTION;
        return ERROR_INVALID_FUNCTION;
    }
}

WASM_EXPORT uint32_t gencmd_resource_type_control(uint32_t control_code) {
    if (control_code == CLUSCTL_RESOURCE_TYPE_UNKNOWN) {
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    g_last_error = ERROR_INVALID_FUNCTION;
    return ERROR_INVALID_FUNCTION;
}
