/*
 * Standalone freestanding C -> WASM port of NT 5.1 ureg.dll Registry Utility
 * Library helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/utils/ureg/inc/registry.hxx
 *   base/fs/utils/ureg/inc/regkey.hxx
 *   base/fs/utils/ureg/inc/regvalue.hxx
 *   base/fs/utils/ureg/src/registry.cxx
 *   base/fs/utils/ureg/src/regkey.cxx
 *   base/fs/utils/ureg/src/regvalue.cxx
 *   public/sdk/inc/winnt.h
 *   public/sdk/inc/winerror.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* PREDEFINED_KEY enum (base/fs/utils/ureg/inc/registry.hxx) */
#define PREDEFINED_KEY_CLASSES_ROOT   0u
#define PREDEFINED_KEY_CURRENT_USER   1u
#define PREDEFINED_KEY_LOCAL_MACHINE  2u
#define PREDEFINED_KEY_USERS          3u
#define PREDEFINED_KEY_CURRENT_CONFIG 4u
#define NUMBER_OF_PREDEFINED_KEYS     5u
#define UREG_INVALID_HIVE             0xFFFFFFFFu

/* REGISTRY_ERROR enum (base/fs/utils/ureg/inc/registry.hxx) */
#define REGISTRY_ERROR_BADDB                  0u
#define REGISTRY_ERROR_ACCESS_DENIED          1u
#define REGISTRY_ERROR_CANTOPEN               2u
#define REGISTRY_ERROR_CANTREAD               3u
#define REGISTRY_ERROR_INVALID_PARAMETER      4u
#define REGISTRY_ERROR_OUTOFMEMORY            5u
#define REGISTRY_ERROR_INITIALIZATION_FAILURE 6u
#define REGISTRY_ERROR_KEY_DOESNT_EXIST       7u
#define REGISTRY_ERROR_VALUE_EXISTS           8u
#define REGISTRY_ERROR_VALUE_DOESNT_EXIST     9u
#define REGISTRY_ERROR_KEY_INFO_NOT_UPDATED   10u
#define REGISTRY_ERROR_UNKNOWN_ERROR          11u
#define REGISTRY_ERROR_PRIVILEGE_NOT_HELD     12u
#define REGISTRY_RPC_S_SERVER_UNAVAILABLE     13u
#define REGISTRY_ERROR_KEY_DELETED            14u
#define REGISTRY_ERROR_KEY_NOT_FOUND          15u
#define REGISTRY_ERROR_CHILD_MUST_BE_VOLATILE 16u
#define UREG_ERROR_NONE                       0xFFFFFFFFu

/* Win32 error codes mapped in REGISTRY::MapWin32RegApiToRegistryError (winerror.h) */
#define ERROR_FILE_NOT_FOUND         2u
#define ERROR_ACCESS_DENIED          5u
#define ERROR_OUTOFMEMORY            14u
#define ERROR_INVALID_PARAMETER      87u
#define ERROR_BADDB                  1009u
#define ERROR_CANTOPEN               1011u
#define ERROR_CANTREAD               1012u
#define ERROR_KEY_DELETED            1018u
#define ERROR_CHILD_MUST_BE_VOLATILE 1021u
#define ERROR_PRIVILEGE_NOT_HELD     1314u
#define RPC_S_SERVER_UNAVAILABLE     1722u
#define RPC_S_CALL_FAILED            1726u

/* Win32 REG_* value types (public/sdk/inc/winnt.h) */
#define REG_NONE                       0u
#define REG_SZ                         1u
#define REG_EXPAND_SZ                  2u
#define REG_BINARY                     3u
#define REG_DWORD                      4u
#define REG_DWORD_BIG_ENDIAN           5u
#define REG_LINK                       6u
#define REG_MULTI_SZ                   7u
#define REG_RESOURCE_LIST              8u
#define REG_FULL_RESOURCE_DESCRIPTOR   9u
#define REG_RESOURCE_REQUIREMENTS_LIST 10u
#define REG_QWORD                      11u

/* REG_TYPE enum (base/fs/utils/ureg/inc/regvalue.hxx) */
#define TYPE_REG_NONE                       REG_NONE
#define TYPE_REG_SZ                         REG_SZ
#define TYPE_REG_EXPAND_SZ                  REG_EXPAND_SZ
#define TYPE_REG_BINARY                     REG_BINARY
#define TYPE_REG_DWORD                      REG_DWORD
#define TYPE_REG_MULTI_SZ                   REG_MULTI_SZ
#define TYPE_REG_RESOURCE_LIST              REG_RESOURCE_LIST
#define TYPE_REG_FULL_RESOURCE_DESCRIPTOR   REG_FULL_RESOURCE_DESCRIPTOR
#define TYPE_REG_RESOURCE_REQUIREMENTS_LIST REG_RESOURCE_REQUIREMENTS_LIST
#define TYPE_UNKNOWN                        11u

/* Buffer and static value-table limits (kept static for 64 KiB wasm stack) */
#define UREG_BUF_CAP       1024u
#define UREG_KEY_NAME_MAX  255u
#define UREG_MAX_VALUES    32u
#define UREG_MAX_NAME      64u
#define UREG_MAX_DATA      128u
#define UREG_INVALID_LEN   0xFFFFFFFFu

static uint8_t g_input_buf[UREG_BUF_CAP];
static uint8_t g_aux_buf[UREG_BUF_CAP];
static uint8_t g_output_buf[UREG_BUF_CAP];

/* Static REGISTRY_VALUE_ENTRY table (avoids struct copies/memset imports) */
static uint8_t  g_val_used[UREG_MAX_VALUES];
static uint8_t  g_val_name[UREG_MAX_VALUES][UREG_MAX_NAME];
static uint32_t g_val_name_len[UREG_MAX_VALUES];
static uint32_t g_val_title[UREG_MAX_VALUES];
static uint32_t g_val_type[UREG_MAX_VALUES];
/* +2 trailing NUL bytes match REGISTRY_VALUE_ENTRY::PutData (regvalue.cxx) */
static uint8_t  g_val_data[UREG_MAX_VALUES][UREG_MAX_DATA + 2u];
static uint32_t g_val_size[UREG_MAX_VALUES];

static uint32_t g_last_error;
static uint32_t g_last_parent_len;
static uint32_t g_last_leaf_len;
static uint32_t g_last_depth;
static uint32_t g_last_value_type;
static uint32_t g_last_value_title;
static uint32_t g_last_value_size;

static uint32_t g_stat_adds;
static uint32_t g_stat_updates;
static uint32_t g_stat_deletes;
static uint32_t g_stat_queries;
static uint32_t g_stat_errors;

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t eq_ci_ascii(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0; i < alen; i++) {
        if (to_upper_ascii(a[i]) != to_upper_ascii(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t eq_ci_lit(const uint8_t *a, uint32_t alen, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (i >= alen) {
            return 0u;
        }
        if (to_upper_ascii(a[i]) != to_upper_ascii((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == alen) ? 1u : 0u;
}

static void set_error(uint32_t err) {
    g_last_error = err;
    if (err != UREG_ERROR_NONE) {
        g_stat_errors++;
    }
}

WASM_EXPORT
uint32_t ureg_input_ptr(void) {
    return (uint32_t)(&g_input_buf[0]);
}

WASM_EXPORT
uint32_t ureg_input_cap(void) {
    return UREG_BUF_CAP;
}

WASM_EXPORT
uint32_t ureg_aux_ptr(void) {
    return (uint32_t)(&g_aux_buf[0]);
}

WASM_EXPORT
uint32_t ureg_aux_cap(void) {
    return UREG_BUF_CAP;
}

WASM_EXPORT
uint32_t ureg_output_ptr(void) {
    return (uint32_t)(&g_output_buf[0]);
}

WASM_EXPORT
uint32_t ureg_output_cap(void) {
    return UREG_BUF_CAP;
}

WASM_EXPORT
void ureg_reset(void) {
    uint32_t i;
    zero_bytes(g_input_buf, UREG_BUF_CAP);
    zero_bytes(g_aux_buf, UREG_BUF_CAP);
    zero_bytes(g_output_buf, UREG_BUF_CAP);
    for (i = 0; i < UREG_MAX_VALUES; i++) {
        g_val_used[i] = 0u;
        g_val_name_len[i] = 0u;
        g_val_title[i] = 0u;
        g_val_type[i] = TYPE_UNKNOWN;
        g_val_size[i] = 0u;
        zero_bytes(g_val_name[i], UREG_MAX_NAME);
        zero_bytes(g_val_data[i], UREG_MAX_DATA + 2u);
    }
    g_last_error = UREG_ERROR_NONE;
    g_last_parent_len = 0u;
    g_last_leaf_len = 0u;
    g_last_depth = 0u;
    g_last_value_type = TYPE_UNKNOWN;
    g_last_value_title = 0u;
    g_last_value_size = 0u;
    g_stat_adds = 0u;
    g_stat_updates = 0u;
    g_stat_deletes = 0u;
    g_stat_queries = 0u;
    g_stat_errors = 0u;
}

/*
 * Exact port of REGISTRY::MapWin32RegApiToRegistryError
 * (base/fs/utils/ureg/src/registry.cxx).
 */
WASM_EXPORT
uint32_t ureg_map_win32_error(uint32_t status) {
    switch (status) {
        case ERROR_BADDB:
            return REGISTRY_ERROR_BADDB;
        case ERROR_ACCESS_DENIED:
            return REGISTRY_ERROR_ACCESS_DENIED;
        case ERROR_CANTOPEN:
            return REGISTRY_ERROR_CANTOPEN;
        case ERROR_CANTREAD:
            return REGISTRY_ERROR_CANTREAD;
        case ERROR_INVALID_PARAMETER:
            return REGISTRY_ERROR_INVALID_PARAMETER;
        case ERROR_OUTOFMEMORY:
            return REGISTRY_ERROR_OUTOFMEMORY;
        case ERROR_PRIVILEGE_NOT_HELD:
            return REGISTRY_ERROR_PRIVILEGE_NOT_HELD;
        case RPC_S_SERVER_UNAVAILABLE:
        case RPC_S_CALL_FAILED:
            return REGISTRY_RPC_S_SERVER_UNAVAILABLE;
        case ERROR_KEY_DELETED:
            return REGISTRY_ERROR_KEY_DELETED;
        case ERROR_FILE_NOT_FOUND:
            return REGISTRY_ERROR_KEY_NOT_FOUND;
        case ERROR_CHILD_MUST_BE_VOLATILE:
            return REGISTRY_ERROR_CHILD_MUST_BE_VOLATILE;
        default:
            return REGISTRY_ERROR_UNKNOWN_ERROR;
    }
}

WASM_EXPORT
uint32_t ureg_is_predefined_key(uint32_t key) {
    return (key < NUMBER_OF_PREDEFINED_KEYS) ? 1u : 0u;
}

/*
 * Classify a registry hive name (or full path starting with a hive name)
 * from g_input_buf[0..name_len] into PREDEFINED_KEY_* (registry.hxx).
 * Accepts full names (HKEY_*) and standard abbreviations (HKCR, HKCU, HKLM,
 * HKU, HKCC). Returns UREG_INVALID_HIVE when unrecognized.
 */
WASM_EXPORT
uint32_t ureg_classify_hive(uint32_t name_len) {
    uint32_t seg_len;
    if (name_len == 0u || name_len > UREG_BUF_CAP) {
        return UREG_INVALID_HIVE;
    }
    seg_len = 0u;
    while (seg_len < name_len && g_input_buf[seg_len] != (uint8_t)'\\') {
        if (g_input_buf[seg_len] == 0u) {
            return UREG_INVALID_HIVE;
        }
        seg_len++;
    }
    if (eq_ci_lit(g_input_buf, seg_len, "HKEY_CLASSES_ROOT") ||
        eq_ci_lit(g_input_buf, seg_len, "HKCR")) {
        return PREDEFINED_KEY_CLASSES_ROOT;
    }
    if (eq_ci_lit(g_input_buf, seg_len, "HKEY_CURRENT_USER") ||
        eq_ci_lit(g_input_buf, seg_len, "HKCU")) {
        return PREDEFINED_KEY_CURRENT_USER;
    }
    if (eq_ci_lit(g_input_buf, seg_len, "HKEY_LOCAL_MACHINE") ||
        eq_ci_lit(g_input_buf, seg_len, "HKLM")) {
        return PREDEFINED_KEY_LOCAL_MACHINE;
    }
    if (eq_ci_lit(g_input_buf, seg_len, "HKEY_USERS") ||
        eq_ci_lit(g_input_buf, seg_len, "HKU")) {
        return PREDEFINED_KEY_USERS;
    }
    if (eq_ci_lit(g_input_buf, seg_len, "HKEY_CURRENT_CONFIG") ||
        eq_ci_lit(g_input_buf, seg_len, "HKCC")) {
        return PREDEFINED_KEY_CURRENT_CONFIG;
    }
    return UREG_INVALID_HIVE;
}

/*
 * Validate a relative key name per REGISTRY_KEY_INFO::Initialize
 * (base/fs/utils/ureg/src/regkey.cxx): non-empty, <= 255 bytes, no '\' or NUL.
 */
WASM_EXPORT
uint32_t ureg_validate_key_name(uint32_t len) {
    uint32_t i;
    if (len == 0u || len > UREG_KEY_NAME_MAX || len > UREG_BUF_CAP) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        uint8_t c = g_input_buf[i];
        if (c == 0u || c == (uint8_t)'\\') {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Port of REGISTRY::BuildCompleteName (base/fs/utils/ureg/src/registry.cxx).
 * Reads ParentName from g_input_buf[0..parent_len] and KeyName from
 * g_aux_buf[0..key_len], writes combined path to g_output_buf.
 */
WASM_EXPORT
uint32_t ureg_build_complete_name(uint32_t parent_len, uint32_t key_len) {
    uint32_t out_len;
    if (parent_len > UREG_BUF_CAP || key_len > UREG_BUF_CAP) {
        set_error(REGISTRY_ERROR_INVALID_PARAMETER);
        return UREG_INVALID_LEN;
    }
    if (parent_len == 0u && key_len == 0u) {
        g_output_buf[0] = 0u;
        set_error(UREG_ERROR_NONE);
        return 0u;
    }
    if (parent_len == 0u) {
        if (key_len >= UREG_BUF_CAP) {
            set_error(REGISTRY_ERROR_INVALID_PARAMETER);
            return UREG_INVALID_LEN;
        }
        copy_bytes(g_output_buf, g_aux_buf, key_len);
        g_output_buf[key_len] = 0u;
        set_error(UREG_ERROR_NONE);
        return key_len;
    }
    if (key_len == 0u) {
        if (parent_len >= UREG_BUF_CAP) {
            set_error(REGISTRY_ERROR_INVALID_PARAMETER);
            return UREG_INVALID_LEN;
        }
        copy_bytes(g_output_buf, g_input_buf, parent_len);
        g_output_buf[parent_len] = 0u;
        set_error(UREG_ERROR_NONE);
        return parent_len;
    }
    if (parent_len + 1u + key_len >= UREG_BUF_CAP) {
        set_error(REGISTRY_ERROR_INVALID_PARAMETER);
        return UREG_INVALID_LEN;
    }
    copy_bytes(g_output_buf, g_input_buf, parent_len);
    g_output_buf[parent_len] = (uint8_t)'\\';
    copy_bytes(g_output_buf + parent_len + 1u, g_aux_buf, key_len);
    out_len = parent_len + 1u + key_len;
    g_output_buf[out_len] = 0u;
    set_error(UREG_ERROR_NONE);
    return out_len;
}

/*
 * Normalize a key path in g_input_buf[0..len] into g_output_buf:
 * strips leading/trailing backslashes, collapses repeated backslashes,
 * rejects embedded NUL bytes. Returns normalized byte length or UREG_INVALID_LEN.
 */
WASM_EXPORT
uint32_t ureg_normalize_key_path(uint32_t len) {
    uint32_t i;
    uint32_t out_len = 0u;
    uint32_t prev_slash = 1u;
    if (len > UREG_BUF_CAP) {
        set_error(REGISTRY_ERROR_INVALID_PARAMETER);
        return UREG_INVALID_LEN;
    }
    for (i = 0; i < len; i++) {
        uint8_t c = g_input_buf[i];
        if (c == 0u) {
            set_error(REGISTRY_ERROR_INVALID_PARAMETER);
            return UREG_INVALID_LEN;
        }
        if (c == (uint8_t)'\\') {
            if (prev_slash == 0u) {
                if (out_len + 1u >= UREG_BUF_CAP) {
                    set_error(REGISTRY_ERROR_INVALID_PARAMETER);
                    return UREG_INVALID_LEN;
                }
                g_output_buf[out_len++] = (uint8_t)'\\';
                prev_slash = 1u;
            }
        } else {
            if (out_len + 1u >= UREG_BUF_CAP) {
                set_error(REGISTRY_ERROR_INVALID_PARAMETER);
                return UREG_INVALID_LEN;
            }
            g_output_buf[out_len++] = c;
            prev_slash = 0u;
        }
    }
    while (out_len > 0u && g_output_buf[out_len - 1u] == (uint8_t)'\\') {
        out_len--;
    }
    g_output_buf[out_len] = 0u;
    set_error(UREG_ERROR_NONE);
    return out_len;
}

/*
 * Split a normalized key path in g_input_buf[0..len] at the last backslash
 * (matching REGISTRY_KEY_INFO::Initialize separation of ParentName and KeyName
 * in regkey.cxx). Writes ParentName to g_output_buf and leaf KeyName to
 * g_aux_buf. Returns leaf length or UREG_INVALID_LEN on error.
 */
WASM_EXPORT
uint32_t ureg_split_key_path(uint32_t len) {
    uint32_t norm_len;
    uint32_t i;
    uint32_t last_slash = UREG_INVALID_LEN;
    uint32_t depth = 0u;
    uint32_t parent_len;
    uint32_t leaf_len;

    norm_len = ureg_normalize_key_path(len);
    if (norm_len == UREG_INVALID_LEN) {
        g_last_parent_len = 0u;
        g_last_leaf_len = 0u;
        g_last_depth = 0u;
        return UREG_INVALID_LEN;
    }
    if (norm_len == 0u) {
        g_output_buf[0] = 0u;
        g_aux_buf[0] = 0u;
        g_last_parent_len = 0u;
        g_last_leaf_len = 0u;
        g_last_depth = 0u;
        return 0u;
    }
    depth = 1u;
    for (i = 0; i < norm_len; i++) {
        if (g_output_buf[i] == (uint8_t)'\\') {
            last_slash = i;
            depth++;
        }
    }
    if (last_slash == UREG_INVALID_LEN) {
        copy_bytes(g_aux_buf, g_output_buf, norm_len);
        g_aux_buf[norm_len] = 0u;
        g_output_buf[0] = 0u;
        g_last_parent_len = 0u;
        g_last_leaf_len = norm_len;
        g_last_depth = depth;
        return norm_len;
    }
    parent_len = last_slash;
    leaf_len = norm_len - last_slash - 1u;
    copy_bytes(g_aux_buf, g_output_buf + last_slash + 1u, leaf_len);
    g_aux_buf[leaf_len] = 0u;
    g_output_buf[parent_len] = 0u;
    g_last_parent_len = parent_len;
    g_last_leaf_len = leaf_len;
    g_last_depth = depth;
    return leaf_len;
}

WASM_EXPORT
uint32_t ureg_last_parent_len(void) {
    return g_last_parent_len;
}

WASM_EXPORT
uint32_t ureg_last_leaf_len(void) {
    return g_last_leaf_len;
}

WASM_EXPORT
uint32_t ureg_last_depth(void) {
    return g_last_depth;
}

/*
 * Map Win32 REG_* value type constants (winnt.h) to REG_TYPE enum
 * (base/fs/utils/ureg/inc/regvalue.hxx).
 */
WASM_EXPORT
uint32_t ureg_reg_type_from_win32(uint32_t win32_type) {
    switch (win32_type) {
        case REG_NONE:
            return TYPE_REG_NONE;
        case REG_SZ:
            return TYPE_REG_SZ;
        case REG_EXPAND_SZ:
            return TYPE_REG_EXPAND_SZ;
        case REG_BINARY:
            return TYPE_REG_BINARY;
        case REG_DWORD:
            return TYPE_REG_DWORD;
        case REG_MULTI_SZ:
            return TYPE_REG_MULTI_SZ;
        case REG_RESOURCE_LIST:
            return TYPE_REG_RESOURCE_LIST;
        case REG_FULL_RESOURCE_DESCRIPTOR:
            return TYPE_REG_FULL_RESOURCE_DESCRIPTOR;
        case REG_RESOURCE_REQUIREMENTS_LIST:
            return TYPE_REG_RESOURCE_REQUIREMENTS_LIST;
        default:
            return TYPE_UNKNOWN;
    }
}

WASM_EXPORT
uint32_t ureg_is_known_win32_reg_type(uint32_t win32_type) {
    return (win32_type <= REG_QWORD) ? 1u : 0u;
}

/*
 * Validate value payload size and termination in g_aux_buf[0..data_len]
 * for a given Win32 REG_* type. Matches REG_DWORD size check in
 * REGISTRY_VALUE_ENTRY::DbgPrintValueEntry (regvalue.cxx).
 */
WASM_EXPORT
uint32_t ureg_validate_value_data(uint32_t win32_type, uint32_t data_len) {
    if (data_len > UREG_BUF_CAP) {
        return 0u;
    }
    switch (win32_type) {
        case REG_NONE:
        case REG_BINARY:
        case REG_RESOURCE_LIST:
        case REG_FULL_RESOURCE_DESCRIPTOR:
        case REG_RESOURCE_REQUIREMENTS_LIST:
            return 1u;
        case REG_DWORD:
        case REG_DWORD_BIG_ENDIAN:
            return (data_len == 4u) ? 1u : 0u;
        case REG_QWORD:
            return (data_len == 8u) ? 1u : 0u;
        case REG_SZ:
        case REG_EXPAND_SZ:
        case REG_LINK:
            if (data_len == 0u) {
                return 1u;
            }
            if (g_aux_buf[data_len - 1u] == 0u) {
                return 1u;
            }
            return 0u;
        case REG_MULTI_SZ:
            if (data_len == 0u) {
                return 1u;
            }
            if (data_len >= 2u &&
                g_aux_buf[data_len - 1u] == 0u &&
                g_aux_buf[data_len - 2u] == 0u) {
                return 1u;
            }
            return 0u;
        default:
            return 0u;
    }
}

static uint32_t find_value_slot(const uint8_t *name, uint32_t name_len) {
    uint32_t i;
    for (i = 0; i < UREG_MAX_VALUES; i++) {
        if (g_val_used[i] != 0u &&
            eq_ci_ascii(g_val_name[i], g_val_name_len[i], name, name_len) != 0u) {
            return i;
        }
    }
    return UREG_INVALID_LEN;
}

static uint32_t find_free_slot(void) {
    uint32_t i;
    for (i = 0; i < UREG_MAX_VALUES; i++) {
        if (g_val_used[i] == 0u) {
            return i;
        }
    }
    return UREG_INVALID_LEN;
}

/*
 * Add or update a REGISTRY_VALUE_ENTRY in the static value table.
 * Reads ValueName from g_input_buf[0..name_len] and Data from
 * g_aux_buf[0..data_len]. Mirrors REGISTRY::AddValueEntry FailIfExists
 * semantics (registry.hxx) and PutData trailing double-NUL (regvalue.cxx).
 * Returns 1 on success, 0 on failure (inspect ureg_last_error()).
 */
WASM_EXPORT
uint32_t ureg_value_add(
    uint32_t name_len,
    uint32_t title_index,
    uint32_t win32_type,
    uint32_t data_len,
    uint32_t fail_if_exists
) {
    uint32_t slot;
    uint32_t is_update = 0u;
    uint32_t i;

    if (name_len > UREG_MAX_NAME || name_len > UREG_BUF_CAP ||
        data_len > UREG_MAX_DATA || data_len > UREG_BUF_CAP) {
        set_error(REGISTRY_ERROR_INVALID_PARAMETER);
        return 0u;
    }
    for (i = 0; i < name_len; i++) {
        if (g_input_buf[i] == 0u) {
            set_error(REGISTRY_ERROR_INVALID_PARAMETER);
            return 0u;
        }
    }
    if (ureg_is_known_win32_reg_type(win32_type) == 0u) {
        set_error(REGISTRY_ERROR_INVALID_PARAMETER);
        return 0u;
    }
    slot = find_value_slot(g_input_buf, name_len);
    if (slot != UREG_INVALID_LEN) {
        if (fail_if_exists != 0u) {
            set_error(REGISTRY_ERROR_VALUE_EXISTS);
            return 0u;
        }
        is_update = 1u;
    } else {
        slot = find_free_slot();
        if (slot == UREG_INVALID_LEN) {
            set_error(REGISTRY_ERROR_OUTOFMEMORY);
            return 0u;
        }
    }

    g_val_used[slot] = 1u;
    copy_bytes(g_val_name[slot], g_input_buf, name_len);
    g_val_name_len[slot] = name_len;
    g_val_title[slot] = title_index;
    g_val_type[slot] = win32_type;
    if (data_len > 0u) {
        copy_bytes(g_val_data[slot], g_aux_buf, data_len);
    }
    g_val_data[slot][data_len] = 0u;
    g_val_data[slot][data_len + 1u] = 0u;
    g_val_size[slot] = data_len;

    if (is_update != 0u) {
        g_stat_updates++;
    } else {
        g_stat_adds++;
    }
    set_error(UREG_ERROR_NONE);
    return 1u;
}

/*
 * Query a value entry by name from g_input_buf[0..name_len].
 * Copies payload bytes to g_output_buf and populates last_value_* getters.
 * Returns 1 if found, 0 otherwise (REGISTRY_ERROR_VALUE_DOESNT_EXIST).
 */
WASM_EXPORT
uint32_t ureg_value_query(uint32_t name_len) {
    uint32_t slot;
    uint32_t sz;
    g_stat_queries++;
    if (name_len > UREG_MAX_NAME || name_len > UREG_BUF_CAP) {
        set_error(REGISTRY_ERROR_INVALID_PARAMETER);
        return 0u;
    }
    slot = find_value_slot(g_input_buf, name_len);
    if (slot == UREG_INVALID_LEN) {
        g_last_value_type = TYPE_UNKNOWN;
        g_last_value_title = 0u;
        g_last_value_size = 0u;
        set_error(REGISTRY_ERROR_VALUE_DOESNT_EXIST);
        return 0u;
    }
    sz = g_val_size[slot];
    if (sz > 0u) {
        copy_bytes(g_output_buf, g_val_data[slot], sz);
    }
    g_output_buf[sz] = 0u;
    g_last_value_type = g_val_type[slot];
    g_last_value_title = g_val_title[slot];
    g_last_value_size = sz;
    set_error(UREG_ERROR_NONE);
    return 1u;
}

/*
 * Delete a value entry by name from g_input_buf[0..name_len].
 * Returns 1 if deleted, 0 otherwise (REGISTRY_ERROR_VALUE_DOESNT_EXIST).
 */
WASM_EXPORT
uint32_t ureg_value_delete(uint32_t name_len) {
    uint32_t slot;
    if (name_len > UREG_MAX_NAME || name_len > UREG_BUF_CAP) {
        set_error(REGISTRY_ERROR_INVALID_PARAMETER);
        return 0u;
    }
    slot = find_value_slot(g_input_buf, name_len);
    if (slot == UREG_INVALID_LEN) {
        set_error(REGISTRY_ERROR_VALUE_DOESNT_EXIST);
        return 0u;
    }
    g_val_used[slot] = 0u;
    g_val_name_len[slot] = 0u;
    g_val_title[slot] = 0u;
    g_val_type[slot] = TYPE_UNKNOWN;
    g_val_size[slot] = 0u;
    zero_bytes(g_val_name[slot], UREG_MAX_NAME);
    zero_bytes(g_val_data[slot], UREG_MAX_DATA + 2u);
    g_stat_deletes++;
    set_error(UREG_ERROR_NONE);
    return 1u;
}

WASM_EXPORT
uint32_t ureg_value_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0; i < UREG_MAX_VALUES; i++) {
        if (g_val_used[i] != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t ureg_value_total_bytes(void) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0; i < UREG_MAX_VALUES; i++) {
        if (g_val_used[i] != 0u) {
            total += g_val_size[i];
        }
    }
    return total;
}

WASM_EXPORT
uint32_t ureg_value_type_count(uint32_t win32_type) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0; i < UREG_MAX_VALUES; i++) {
        if (g_val_used[i] != 0u && g_val_type[i] == win32_type) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t ureg_last_error(void) {
    return g_last_error;
}

WASM_EXPORT
uint32_t ureg_last_value_type(void) {
    return g_last_value_type;
}

WASM_EXPORT
uint32_t ureg_last_value_title(void) {
    return g_last_value_title;
}

WASM_EXPORT
uint32_t ureg_last_value_size(void) {
    return g_last_value_size;
}

WASM_EXPORT
uint32_t ureg_stat_adds(void) {
    return g_stat_adds;
}

WASM_EXPORT
uint32_t ureg_stat_updates(void) {
    return g_stat_updates;
}

WASM_EXPORT
uint32_t ureg_stat_deletes(void) {
    return g_stat_deletes;
}

WASM_EXPORT
uint32_t ureg_stat_queries(void) {
    return g_stat_queries;
}

WASM_EXPORT
uint32_t ureg_stat_errors(void) {
    return g_stat_errors;
}
