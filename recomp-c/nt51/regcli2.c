/*
 * Standalone freestanding C -> WASM port of NT 5.1 WinReg Client (winreg/client)
 * handle tagging, predefined handle table, per-user classes root redirect mapping,
 * remote connect routing, and RPC error mapping helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/screg/winreg/client/client.h
 *   base/screg/winreg/client/predefh.c
 *   base/screg/winreg/client/regclass.c
 *   base/screg/winreg/client/regcnreg.c
 *   public/sdk/inc/winreg.h
 *   public/sdk/inc/winnt.h
 *   public/sdk/inc/winerror.h
 *   public/sdk/inc/rpcerr.h (via winerror.h)
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Handle tag masks (base/screg/winreg/client/client.h) */
#define REMOTE_HANDLE_TAG       0x00000001u
#define REG_CLASSES_MASK        0x00000003u
#define REG_CLASSES_SPECIAL_TAG 0x00000002u

/* Predefined handle signature (base/screg/winreg/client/predefh.c) */
#define PREDEFINED_REGISTRY_HANDLE_SIGNATURE 0x80000000u
#define INVALID_HANDLE_VALUE_U32             0xFFFFFFFFu

/* Win32 predefined registry handles (public/sdk/inc/winreg.h) */
#define HKEY_CLASSES_ROOT        0x80000000u
#define HKEY_CURRENT_USER        0x80000001u
#define HKEY_LOCAL_MACHINE       0x80000002u
#define HKEY_USERS               0x80000003u
#define HKEY_PERFORMANCE_DATA    0x80000004u
#define HKEY_CURRENT_CONFIG      0x80000005u
#define HKEY_DYN_DATA            0x80000006u
#define HKEY_PERFORMANCE_TEXT    0x80000050u
#define HKEY_PERFORMANCE_NLSTEXT 0x80000060u

/* PredefinedHandleTable slot count (base/screg/winreg/client/predefh.c) */
#define MAX_PREDEFINED_HANDLES 9u
#define PREDEF_INDEX_INVALID   0xFFFFFFFFu

/* Registry options and access masks (public/sdk/inc/winnt.h) */
#define REG_OPTION_RESERVED    0x00000000u
#define ACCESS_SYSTEM_SECURITY 0x01000000u
#define MAXIMUM_ALLOWED        0x02000000u

/* Win32 error codes (public/sdk/inc/winerror.h) */
#define ERROR_SUCCESS                 0u
#define ERROR_FILE_NOT_FOUND          2u
#define ERROR_INVALID_HANDLE          6u
#define ERROR_BAD_NETPATH             53u
#define ERROR_INVALID_PARAMETER       87u
#define ERROR_INSUFFICIENT_BUFFER     122u
#define ERROR_BADKEY                  1010u
#define ERROR_INVALID_COMPUTERNAME    1210u
#define RPC_S_INVALID_NET_ADDR        1707u
#define RPC_S_SERVER_UNAVAILABLE      1722u
#define RPC_S_INVALID_ENDPOINT_FORMAT 1726u

/* NTSTATUS values used by predefh.c */
#define STATUS_SUCCESS        0x00000000u
#define STATUS_INVALID_HANDLE 0xC0000008u

/* Connection protocol indices matching conn_functions[] in regcnreg.c */
#define REGCONN_NP     0u
#define REGCONN_SPX    1u
#define REGCONN_IP_TCP 2u
#define REGCONN_NB_NB  3u
#define REGCONN_NB_TCP 4u
#define REGCONN_NB_IPX 5u
#define REGCONN_COUNT  6u

/* Connect route modes returned by regcli2_route_predef_connect */
#define ROUTE_INVALID       0u
#define ROUTE_LOCAL_OPEN    1u
#define ROUTE_LOCAL_PASSTHRU 2u
#define ROUTE_REMOTE_RPC    3u

/* Per-user classes root constants (base/screg/winreg/client/regclass.c) */
#define REG_USER_CLASSES_PREFIX_LEN 15u /* "\Registry\User\" */
#define REG_USER_CLASSES_SUFFIX_LEN 8u  /* "_Classes" */
#define MAX_COMPUTERNAME_LEN        15u
#define SCRATCH_BUF_SIZE            512u
#define MAX_PATH_OUT_LEN            384u

/* Stat indices for regcli2_get_stat */
#define STAT_MAP_CALLS            0u
#define STAT_MAP_FAST_OUT         1u
#define STAT_MAP_OPEN_LOCAL       2u
#define STAT_MAP_OPEN_DISABLED    3u
#define STAT_REMAP_CALLS          4u
#define STAT_CLOSE_CALLS          5u
#define STAT_DISABLE_CALLS        6u
#define STAT_CLEANUP_CALLS        7u
#define STAT_SPECIAL_ACCESS_CALLS 8u
#define STAT_CLASSES_OPEN_CALLS   9u
#define STAT_CONNECT_LOCAL_CALLS  10u
#define STAT_CONNECT_REMOTE_CALLS 11u
#define STAT_ERROR_COUNT          12u
#define STAT_COUNT                13u

/* PredefinedHandleTable entry (mirrors PREDEFINED_HANDLE in predefh.c) */
typedef struct {
    uint32_t handle;
    uint8_t  disabled;
    uint8_t  protected_from_close;
    uint8_t  pad0;
    uint8_t  pad1;
    uint32_t open_count;
    uint32_t remap_count;
    uint32_t close_count;
} PredefEntry;

static PredefEntry g_predef_table[MAX_PREDEFINED_HANDLES];
static uint32_t    g_stats[STAT_COUNT];
static uint8_t     g_combined_classes = 1u;
static uint8_t     g_local_computer_name[MAX_COMPUTERNAME_LEN + 1u];
static uint32_t    g_local_computer_name_len = 0u;
static uint32_t    g_next_local_handle = 0x00001000u;
static uint32_t    g_next_remote_handle = 0x00004000u;
static uint8_t     g_scratch[SCRATCH_BUF_SIZE];
static uint8_t     g_sid_buf[SCRATCH_BUF_SIZE];
static uint8_t     g_name_buf[MAX_COMPUTERNAME_LEN + 3u];
static uint32_t    g_last_out_handle = 0u;
static uint32_t    g_last_handle_to_close = 0u;
static uint32_t    g_last_route_mode = ROUTE_INVALID;
static uint32_t    g_last_error = ERROR_SUCCESS;

static const uint8_t k_user_classes_prefix[REG_USER_CLASSES_PREFIX_LEN] = {
    '\\', 'R', 'e', 'g', 'i', 's', 't', 'r', 'y', '\\', 'U', 's', 'e', 'r', '\\'
};

static const uint8_t k_user_classes_suffix[REG_USER_CLASSES_SUFFIX_LEN] = {
    '_', 'C', 'l', 'a', 's', 's', 'e', 's'
};

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i = 0u;
    while (i < len) {
        dst[i] = 0u;
        i++;
    }
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t alloc_local_handle(void) {
    uint32_t h = g_next_local_handle;
    g_next_local_handle += 4u;
    if (g_next_local_handle == 0u || (g_next_local_handle & PREDEFINED_REGISTRY_HANDLE_SIGNATURE) != 0u) {
        g_next_local_handle = 0x00001000u;
    }
    return h;
}

static uint32_t alloc_remote_handle(void) {
    uint32_t h = g_next_remote_handle;
    g_next_remote_handle += 4u;
    if (g_next_remote_handle == 0u || (g_next_remote_handle & PREDEFINED_REGISTRY_HANDLE_SIGNATURE) != 0u) {
        g_next_remote_handle = 0x00004000u;
    }
    return h;
}

static uint32_t map_predef_index_internal(uint32_t handle) {
    switch (handle) {
        case HKEY_CLASSES_ROOT:
        case HKEY_CURRENT_USER:
        case HKEY_LOCAL_MACHINE:
        case HKEY_USERS:
        case HKEY_PERFORMANCE_DATA:
            return handle & ~PREDEFINED_REGISTRY_HANDLE_SIGNATURE;
        case HKEY_PERFORMANCE_TEXT:
            return 5u;
        case HKEY_PERFORMANCE_NLSTEXT:
            return 6u;
        case HKEY_CURRENT_CONFIG:
            return 7u;
        case HKEY_DYN_DATA:
            return 8u;
        default:
            return PREDEF_INDEX_INVALID;
    }
}

static uint8_t is_protected_predef_index(uint32_t index) {
    uint32_t predef = index | PREDEFINED_REGISTRY_HANDLE_SIGNATURE;
    switch (predef) {
        case HKEY_CLASSES_ROOT:
        case HKEY_CURRENT_USER:
        case HKEY_LOCAL_MACHINE:
        case HKEY_USERS:
            return 1u;
        default:
            return 0u;
    }
}

static uint32_t set_error(uint32_t err) {
    g_last_error = err;
    if (err != ERROR_SUCCESS) {
        g_stats[STAT_ERROR_COUNT]++;
    }
    return err;
}

WASM_EXPORT void regcli2_init(void) {
    uint32_t i = 0u;
    zero_bytes((uint8_t *)g_predef_table, (uint32_t)sizeof(g_predef_table));
    zero_bytes((uint8_t *)g_stats, (uint32_t)sizeof(g_stats));
    zero_bytes(g_local_computer_name, (uint32_t)sizeof(g_local_computer_name));
    zero_bytes(g_scratch, SCRATCH_BUF_SIZE);
    zero_bytes(g_sid_buf, SCRATCH_BUF_SIZE);
    zero_bytes(g_name_buf, (uint32_t)sizeof(g_name_buf));
    g_combined_classes = 1u;
    g_local_computer_name_len = 0u;
    g_next_local_handle = 0x00001000u;
    g_next_remote_handle = 0x00004000u;
    g_last_out_handle = 0u;
    g_last_handle_to_close = 0u;
    g_last_route_mode = ROUTE_INVALID;
    g_last_error = ERROR_SUCCESS;
    while (i < MAX_PREDEFINED_HANDLES) {
        g_predef_table[i].handle = 0u;
        g_predef_table[i].disabled = 0u;
        g_predef_table[i].protected_from_close = 0u;
        g_predef_table[i].open_count = 0u;
        g_predef_table[i].remap_count = 0u;
        g_predef_table[i].close_count = 0u;
        i++;
    }
}

WASM_EXPORT void regcli2_reset_stats(void) {
    zero_bytes((uint8_t *)g_stats, (uint32_t)sizeof(g_stats));
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT uint32_t regcli2_get_stat(uint32_t stat_id) {
    if (stat_id >= STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

WASM_EXPORT uint32_t regcli2_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t regcli2_get_last_handle(void) {
    return g_last_out_handle;
}

WASM_EXPORT uint32_t regcli2_get_last_handle_to_close(void) {
    return g_last_handle_to_close;
}

WASM_EXPORT uint32_t regcli2_get_last_route_mode(void) {
    return g_last_route_mode;
}

/* Buffer helpers so callers need no heap allocator inside wasm */
WASM_EXPORT uint32_t regcli2_get_scratch_ptr(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_scratch;
}

WASM_EXPORT uint32_t regcli2_get_sid_buf_ptr(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_sid_buf;
}

WASM_EXPORT uint32_t regcli2_get_name_buf_ptr(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_name_buf;
}

/* Handle tagging helpers (base/screg/winreg/client/client.h) */
WASM_EXPORT uint32_t regcli2_is_local_handle(uint32_t handle) {
    return ((handle & REMOTE_HANDLE_TAG) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t regcli2_is_special_classes_handle(uint32_t handle) {
    return ((handle & REG_CLASSES_SPECIAL_TAG) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t regcli2_tag_remote_handle(uint32_t handle) {
    return handle | REMOTE_HANDLE_TAG;
}

WASM_EXPORT uint32_t regcli2_deref_remote_handle(uint32_t handle) {
    return handle & ~REMOTE_HANDLE_TAG;
}

WASM_EXPORT uint32_t regcli2_tag_special_classes_handle(uint32_t handle) {
    return handle | REG_CLASSES_SPECIAL_TAG;
}

WASM_EXPORT uint32_t regcli2_strip_classes_tags(uint32_t handle) {
    return handle & ~REG_CLASSES_MASK;
}

/* Predefined handle helpers (base/screg/winreg/client/predefh.c) */
WASM_EXPORT uint32_t regcli2_map_predef_index(uint32_t handle) {
    return map_predef_index_internal(handle);
}

WASM_EXPORT uint32_t regcli2_is_predef_handle(uint32_t handle) {
    return (map_predef_index_internal(handle) != PREDEF_INDEX_INVALID) ? 1u : 0u;
}

WASM_EXPORT uint32_t regcli2_predef_is_protected_type(uint32_t index) {
    return (uint32_t)is_protected_predef_index(index);
}

WASM_EXPORT uint32_t regcli2_predef_map(uint32_t handle) {
    uint32_t index;
    uint32_t result;

    g_stats[STAT_MAP_CALLS]++;
    g_last_handle_to_close = 0u;

    /* Reject INVALID_HANDLE_VALUE per MapPredefinedHandle */
    if (handle == INVALID_HANDLE_VALUE_U32) {
        g_last_out_handle = 0u;
        return 0u;
    }

    /* Quick out when high bit (0x80000000) is not set */
    if ((handle & PREDEFINED_REGISTRY_HANDLE_SIGNATURE) == 0u) {
        g_stats[STAT_MAP_FAST_OUT]++;
        g_last_out_handle = handle;
        return handle;
    }

    index = map_predef_index_internal(handle);
    if (index == PREDEF_INDEX_INVALID) {
        g_stats[STAT_MAP_FAST_OUT]++;
        g_last_out_handle = handle;
        return handle;
    }

    if (g_predef_table[index].disabled != 0u) {
        /* Disabled cache: return uncached handle and record handle_to_close */
        result = alloc_local_handle();
        g_predef_table[index].open_count++;
        g_last_handle_to_close = result;
        g_last_out_handle = result;
        g_stats[STAT_MAP_OPEN_DISABLED]++;
        return result;
    }

    if (g_predef_table[index].handle == 0u) {
        result = alloc_local_handle();
        g_predef_table[index].handle = result;
        g_predef_table[index].open_count++;
        if (is_protected_predef_index(index) != 0u) {
            g_predef_table[index].protected_from_close = 1u;
        }
        g_stats[STAT_MAP_OPEN_LOCAL]++;
    }

    g_last_out_handle = g_predef_table[index].handle;
    return g_last_out_handle;
}

WASM_EXPORT uint32_t regcli2_predef_remap(uint32_t handle, uint32_t new_handle) {
    uint32_t index;
    uint32_t dup_handle;

    g_stats[STAT_REMAP_CALLS]++;

    if ((handle & PREDEFINED_REGISTRY_HANDLE_SIGNATURE) == 0u) {
        return STATUS_INVALID_HANDLE;
    }

    index = map_predef_index_internal(handle);
    if (index == PREDEF_INDEX_INVALID) {
        return STATUS_INVALID_HANDLE;
    }

    if (g_predef_table[index].disabled != 0u) {
        return STATUS_INVALID_HANDLE;
    }

    dup_handle = 0u;
    if (new_handle != 0u) {
        dup_handle = alloc_local_handle();
        if ((new_handle & REG_CLASSES_SPECIAL_TAG) != 0u) {
            dup_handle |= REG_CLASSES_SPECIAL_TAG;
        }
    }

    if (g_predef_table[index].handle != 0u) {
        g_predef_table[index].protected_from_close = 0u;
        g_predef_table[index].close_count++;
    }

    g_predef_table[index].handle = dup_handle;
    g_predef_table[index].remap_count++;
    if (dup_handle != 0u && is_protected_predef_index(index) != 0u) {
        g_predef_table[index].protected_from_close = 1u;
    }

    g_last_out_handle = dup_handle;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t regcli2_predef_close(uint32_t handle) {
    uint32_t index;

    g_stats[STAT_CLOSE_CALLS]++;

    index = map_predef_index_internal(handle);
    if (index == PREDEF_INDEX_INVALID) {
        return set_error(ERROR_INVALID_HANDLE);
    }

    /* Already closed returns ERROR_SUCCESS per ClosePredefinedHandle */
    if (g_predef_table[index].handle == 0u) {
        return set_error(ERROR_SUCCESS);
    }

    g_predef_table[index].handle = 0u;
    g_predef_table[index].protected_from_close = 0u;
    g_predef_table[index].close_count++;
    return set_error(ERROR_SUCCESS);
}

WASM_EXPORT uint32_t regcli2_predef_disable(uint32_t handle) {
    uint32_t index;

    g_stats[STAT_DISABLE_CALLS]++;

    /* NT 5.1 DisablePredefinedHandleTable allows only HKEY_CURRENT_USER */
    if (handle != HKEY_CURRENT_USER) {
        return STATUS_INVALID_HANDLE;
    }

    index = map_predef_index_internal(handle);
    if (index == PREDEF_INDEX_INVALID) {
        return STATUS_INVALID_HANDLE;
    }

    if (g_predef_table[index].disabled == 0u) {
        if (g_predef_table[index].handle != 0u) {
            g_predef_table[index].protected_from_close = 0u;
            g_predef_table[index].close_count++;
        }
        g_predef_table[index].handle = 0u;
        g_predef_table[index].disabled = 1u;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t regcli2_predef_cleanup(void) {
    uint32_t i = 0u;
    uint32_t closed = 0u;

    g_stats[STAT_CLEANUP_CALLS]++;

    while (i < MAX_PREDEFINED_HANDLES) {
        if (g_predef_table[i].disabled == 0u && g_predef_table[i].handle != 0u) {
            g_predef_table[i].protected_from_close = 0u;
            g_predef_table[i].handle = 0u;
            g_predef_table[i].close_count++;
            closed++;
        }
        i++;
    }
    return closed;
}

WASM_EXPORT uint32_t regcli2_predef_open_special_access(uint32_t handle, uint32_t access_mask) {
    uint32_t index;

    g_stats[STAT_SPECIAL_ACCESS_CALLS]++;

    index = map_predef_index_internal(handle);
    if (index == PREDEF_INDEX_INVALID) {
        g_last_out_handle = 0u;
        return set_error(ERROR_BADKEY);
    }

    /* Per OpenPredefinedKeyForSpecialAccess: requires ACCESS_SYSTEM_SECURITY */
    if ((access_mask & ACCESS_SYSTEM_SECURITY) == 0u) {
        g_last_out_handle = 0u;
        return set_error(ERROR_INVALID_PARAMETER);
    }

    /* Special-access handles are never cached in PredefinedHandleTable */
    g_last_out_handle = alloc_local_handle();
    g_predef_table[index].open_count++;
    return set_error(ERROR_SUCCESS);
}

WASM_EXPORT uint32_t regcli2_predef_get_handle(uint32_t index) {
    if (index >= MAX_PREDEFINED_HANDLES) {
        return 0u;
    }
    return g_predef_table[index].handle;
}

WASM_EXPORT uint32_t regcli2_predef_get_flags(uint32_t index) {
    uint32_t flags = 0u;
    if (index >= MAX_PREDEFINED_HANDLES) {
        return 0u;
    }
    if (g_predef_table[index].disabled != 0u) {
        flags |= 1u;
    }
    if (g_predef_table[index].protected_from_close != 0u) {
        flags |= 2u;
    }
    return flags;
}

/* Per-user classes root redirect mapping (base/screg/winreg/client/regclass.c) */
WASM_EXPORT void regcli2_set_combined_classes(uint32_t enabled) {
    g_combined_classes = (enabled != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t regcli2_get_combined_classes(void) {
    return (uint32_t)g_combined_classes;
}

/*
 * Builds "\Registry\User\<sid>_Classes" in g_scratch from g_sid_buf[0..sid_len).
 * Returns ERROR_SUCCESS on success, else Win32 error matching RegOpenUserClassesRoot.
 */
WASM_EXPORT uint32_t regcli2_format_user_classes_path(uint32_t sid_len, uint32_t options) {
    uint32_t total;
    uint32_t i;
    uint32_t pos;

    if (options != REG_OPTION_RESERVED) {
        return set_error(ERROR_INVALID_PARAMETER);
    }

    if (g_combined_classes == 0u) {
        return set_error(ERROR_FILE_NOT_FOUND);
    }

    if (sid_len == 0u || sid_len > SCRATCH_BUF_SIZE) {
        return set_error(ERROR_INVALID_PARAMETER);
    }

    total = REG_USER_CLASSES_PREFIX_LEN + sid_len + REG_USER_CLASSES_SUFFIX_LEN;
    if (total + 1u > SCRATCH_BUF_SIZE || total > MAX_PATH_OUT_LEN) {
        return set_error(ERROR_INSUFFICIENT_BUFFER);
    }

    pos = 0u;
    for (i = 0u; i < REG_USER_CLASSES_PREFIX_LEN; i++) {
        g_scratch[pos++] = k_user_classes_prefix[i];
    }
    for (i = 0u; i < sid_len; i++) {
        g_scratch[pos++] = g_sid_buf[i];
    }
    for (i = 0u; i < REG_USER_CLASSES_SUFFIX_LEN; i++) {
        g_scratch[pos++] = k_user_classes_suffix[i];
    }
    g_scratch[pos] = 0u;

    return set_error(ERROR_SUCCESS);
}

WASM_EXPORT uint32_t regcli2_open_user_classes_root(uint32_t h_token, uint32_t options, uint32_t sid_len) {
    uint32_t err;
    uint32_t h;

    g_stats[STAT_CLASSES_OPEN_CALLS]++;

    if (h_token == 0u || options != REG_OPTION_RESERVED) {
        g_last_out_handle = 0u;
        return set_error(ERROR_INVALID_PARAMETER);
    }

    err = regcli2_format_user_classes_path(sid_len, options);
    if (err != ERROR_SUCCESS) {
        g_last_out_handle = 0u;
        return err;
    }

    h = alloc_local_handle();
    /* Per RegOpenUserClassesRoot: mark opened key with REG_CLASSES_SPECIAL_TAG */
    h |= REG_CLASSES_SPECIAL_TAG;
    g_last_out_handle = h;
    return set_error(ERROR_SUCCESS);
}

/* Remote registry connect & routing helpers (base/screg/winreg/client/regcnreg.c) */
WASM_EXPORT uint32_t regcli2_set_local_computer_name(uint32_t len) {
    uint32_t i;
    if (len > MAX_COMPUTERNAME_LEN) {
        return set_error(ERROR_INVALID_PARAMETER);
    }
    for (i = 0u; i < len; i++) {
        g_local_computer_name[i] = g_name_buf[i];
    }
    g_local_computer_name[len] = 0u;
    g_local_computer_name_len = len;
    return set_error(ERROR_SUCCESS);
}

WASM_EXPORT uint32_t regcli2_is_local_machine_name(uint32_t name_len) {
    uint32_t offset = 0u;
    uint32_t cmp_len;
    uint32_t i;

    if (name_len == 0u) {
        return 1u;
    }
    if (name_len > MAX_COMPUTERNAME_LEN + 2u) {
        return 0u;
    }

    if (name_len >= 2u && g_name_buf[0] == (uint8_t)'\\' && g_name_buf[1] == (uint8_t)'\\') {
        offset = 2u;
    }

    cmp_len = name_len - offset;
    if (cmp_len == 0u) {
        return 1u;
    }
    if (cmp_len != g_local_computer_name_len) {
        return 0u;
    }

    for (i = 0u; i < cmp_len; i++) {
        if (ascii_lower(g_name_buf[offset + i]) != ascii_lower(g_local_computer_name[i])) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t regcli2_route_predef_connect(uint32_t name_len, uint32_t hkey) {
    uint32_t is_local = regcli2_is_local_machine_name(name_len);
    uint32_t h;

    if (is_local != 0u) {
        g_stats[STAT_CONNECT_LOCAL_CALLS]++;
        /* Mirrors LocalOpenPredefHandle in regcnreg.c */
        switch (hkey) {
            case HKEY_LOCAL_MACHINE:
            case HKEY_PERFORMANCE_DATA:
            case HKEY_USERS:
            case HKEY_CLASSES_ROOT:
            case HKEY_CURRENT_USER:
                h = alloc_local_handle();
                g_last_out_handle = h;
                g_last_route_mode = ROUTE_LOCAL_OPEN;
                return set_error(ERROR_SUCCESS);
            case HKEY_PERFORMANCE_TEXT:
            case HKEY_PERFORMANCE_NLSTEXT:
            case HKEY_CURRENT_CONFIG:
            case HKEY_DYN_DATA:
                g_last_out_handle = hkey;
                g_last_route_mode = ROUTE_LOCAL_PASSTHRU;
                return set_error(ERROR_SUCCESS);
            default:
                g_last_out_handle = 0u;
                g_last_route_mode = ROUTE_INVALID;
                return set_error(ERROR_INVALID_HANDLE);
        }
    }

    g_stats[STAT_CONNECT_REMOTE_CALLS]++;
    /* Mirrors Rpc_OpenPredefHandle in regcnreg.c (HKCC and HKDD excluded) */
    switch (hkey) {
        case HKEY_LOCAL_MACHINE:
        case HKEY_PERFORMANCE_DATA:
        case HKEY_USERS:
        case HKEY_CLASSES_ROOT:
        case HKEY_CURRENT_USER:
        case HKEY_PERFORMANCE_TEXT:
        case HKEY_PERFORMANCE_NLSTEXT:
            h = alloc_remote_handle() | REMOTE_HANDLE_TAG;
            g_last_out_handle = h;
            g_last_route_mode = ROUTE_REMOTE_RPC;
            return set_error(ERROR_SUCCESS);
        default:
            g_last_out_handle = 0u;
            g_last_route_mode = ROUTE_INVALID;
            return set_error(ERROR_INVALID_HANDLE);
    }
}

/* Error mapping from BaseBindToMachine (base/screg/winreg/client/regcnreg.c) */
WASM_EXPORT uint32_t regcli2_map_bind_error(uint32_t rpc_error) {
    if (rpc_error == ERROR_SUCCESS) {
        return ERROR_SUCCESS;
    }
    if (rpc_error == RPC_S_INVALID_ENDPOINT_FORMAT || rpc_error == RPC_S_INVALID_NET_ADDR) {
        return ERROR_INVALID_COMPUTERNAME;
    }
    return ERROR_BAD_NETPATH;
}

/* Protocol fallback step matching conn_functions[] loop in BaseBindToMachine */
WASM_EXPORT uint32_t regcli2_next_protocol(uint32_t current_proto, uint32_t rpc_error) {
    if (rpc_error == ERROR_SUCCESS) {
        return current_proto;
    }
    if (current_proto + 1u >= REGCONN_COUNT) {
        return REGCONN_COUNT;
    }
    /* On callback failure, only RPC_S_SERVER_UNAVAILABLE falls through in NT 5.1 */
    if (rpc_error == RPC_S_SERVER_UNAVAILABLE) {
        return current_proto + 1u;
    }
    return current_proto + 1u;
}
