/*
 * Standalone freestanding C -> WASM port of NT 5.1 WinReg Server (winreg)
 * predefined-handle, handle-tag, key-semantics, and validation helpers.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/screg/winreg/server/localreg.h
 *   base/screg/winreg/server/predefh.c
 *   base/screg/winreg/server/regclass.h
 *   base/screg/winreg/server/regdkey.c
 *   public/sdk/inc/winreg.h
 *   public/sdk/inc/winnt.h
 *   public/sdk/inc/winerror.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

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

/* Classified predefined handle indices returned by winreg_classify_predef_hkey */
#define WINREG_PREDEF_HKCR        0u
#define WINREG_PREDEF_HKCU        1u
#define WINREG_PREDEF_HKLM        2u
#define WINREG_PREDEF_HKU         3u
#define WINREG_PREDEF_HKPD        4u
#define WINREG_PREDEF_HKCC        5u
#define WINREG_PREDEF_HKDD        6u
#define WINREG_PREDEF_HKPT        7u
#define WINREG_PREDEF_HKPN        8u
#define WINREG_PREDEF_NONE        0xFFFFFFFFu

/* Remote security handle flag bits (base/screg/winreg/server/localreg.h) */
#define CHECK_MACHINE_PATHS 0x00000001u
#define CHECK_USER_PATHS    0x00000002u
#define CHECK_PATHS_MASK    (CHECK_MACHINE_PATHS | CHECK_USER_PATHS)

/* Per-user HKCR handle tags and bounds (base/screg/winreg/server/regclass.h) */
#define REG_CLASSES_FIRST_DISTINCT_ICH 10u
#define REG_CLASSES_SUBTREE_PADDING    128u
#define REG_MAX_CLASSKEY_LEN           384u
#define REG_MAX_CLASSKEY_CCH           192u
#define REG_MAX_KEY_LEN                512u
#define REG_MAX_KEY_CCH                256u
#define REG_MAX_KEY_PATHLEN            65535u

#define REG_CLASS_HANDLE_MASK  0x00000003u
#define REG_CLASS_HANDLE_VALUE 0x00000002u

#define LOCATION_MACHINE 0x1u
#define LOCATION_USER    0x2u
#define LOCATION_BOTH    0x3u

#define REMOVEPREFIX_DISCARD_INITIAL_PATHSEP 0u
#define REMOVEPREFIX_KEEP_INITIAL_PATHSEP    1u

/* Handle-tag view modes for winreg_class_tag_valid (regclass.h comment table) */
#define WINREG_TAG_VIEW_LOCAL  0u
#define WINREG_TAG_VIEW_SERVER 1u
#define WINREG_TAG_VIEW_CLIENT 2u

/* SKeySemantics output bit flags (base/screg/winreg/server/regclass.h) */
#define WINREG_SEM_USER               0x01u
#define WINREG_SEM_MACHINE            0x02u
#define WINREG_SEM_COMBINED_CLASSES   0x04u
#define WINREG_SEM_CLASS_REGISTRATION 0x08u
#define WINREG_SEM_CLASS_REG_PARENT   0x10u

/* Standard and registry-specific access rights (public/sdk/inc/winnt.h) */
#define DELETE                 0x00010000u
#define READ_CONTROL           0x00020000u
#define WRITE_DAC              0x00040000u
#define WRITE_OWNER            0x00080000u
#define SYNCHRONIZE            0x00100000u
#define STANDARD_RIGHTS_REQ    0x000F0000u
#define STANDARD_RIGHTS_READ   READ_CONTROL
#define STANDARD_RIGHTS_WRITE  READ_CONTROL
#define STANDARD_RIGHTS_ALL    0x001F0000u
#define ACCESS_SYSTEM_SECURITY 0x01000000u
#define MAXIMUM_ALLOWED        0x02000000u
#define GENERIC_ALL            0x10000000u
#define GENERIC_EXECUTE        0x20000000u
#define GENERIC_WRITE          0x40000000u
#define GENERIC_READ           0x80000000u

#define KEY_QUERY_VALUE        0x0001u
#define KEY_SET_VALUE          0x0002u
#define KEY_CREATE_SUB_KEY     0x0004u
#define KEY_ENUMERATE_SUB_KEYS 0x0008u
#define KEY_NOTIFY             0x0010u
#define KEY_CREATE_LINK        0x0020u
#define KEY_WOW64_64KEY        0x0100u
#define KEY_WOW64_32KEY        0x0200u
#define KEY_WOW64_RES          0x0300u

#define KEY_READ  ((STANDARD_RIGHTS_READ | KEY_QUERY_VALUE | KEY_ENUMERATE_SUB_KEYS | KEY_NOTIFY) & ~SYNCHRONIZE)
#define KEY_WRITE ((STANDARD_RIGHTS_WRITE | KEY_SET_VALUE | KEY_CREATE_SUB_KEY) & ~SYNCHRONIZE)
#define KEY_ALL_ACCESS ((STANDARD_RIGHTS_ALL | KEY_QUERY_VALUE | KEY_SET_VALUE | KEY_CREATE_SUB_KEY | \
                         KEY_ENUMERATE_SUB_KEYS | KEY_NOTIFY | KEY_CREATE_LINK) & ~SYNCHRONIZE)
#define KEY_LEGAL_ACCESS (KEY_ALL_ACCESS | KEY_WOW64_RES | ACCESS_SYSTEM_SECURITY | MAXIMUM_ALLOWED | \
                          GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE | GENERIC_ALL)

/* Open/Create options (public/sdk/inc/winnt.h) */
#define REG_OPTION_RESERVED       0x00000000u
#define REG_OPTION_NON_VOLATILE   0x00000000u
#define REG_OPTION_VOLATILE       0x00000001u
#define REG_OPTION_CREATE_LINK    0x00000002u
#define REG_OPTION_BACKUP_RESTORE 0x00000004u
#define REG_OPTION_OPEN_LINK      0x00000008u
#define REG_LEGAL_OPTION          (REG_OPTION_VOLATILE | REG_OPTION_CREATE_LINK | \
                                   REG_OPTION_BACKUP_RESTORE | REG_OPTION_OPEN_LINK)

/* Disposition and restore flags (public/sdk/inc/winnt.h) */
#define REG_CREATED_NEW_KEY     0x00000001u
#define REG_OPENED_EXISTING_KEY 0x00000002u
#define REG_STANDARD_FORMAT     1u
#define REG_LATEST_FORMAT       2u
#define REG_NO_COMPRESSION      4u
#define REG_WHOLE_HIVE_VOLATILE 0x00000001u
#define REG_REFRESH_HIVE        0x00000002u

/* Win32 error codes (public/sdk/inc/winerror.h) */
#define ERROR_SUCCESS              0u
#define ERROR_FILE_NOT_FOUND       2u
#define ERROR_ACCESS_DENIED        5u
#define ERROR_INVALID_HANDLE       6u
#define ERROR_INVALID_PARAMETER    87u
#define ERROR_CALL_NOT_IMPLEMENTED 120u
#define ERROR_BAD_PATHNAME         161u

/* Static buffers (64 KiB wasm stack safe) */
#define WINREG_IN_CAP  1024u
#define WINREG_OUT_CAP 256u

static uint8_t g_in_buf[WINREG_IN_CAP];
static uint8_t g_out_buf[WINREG_OUT_CAP];

static uint32_t g_stat_predef_calls;
static uint32_t g_stat_validate_calls;
static uint32_t g_stat_delete_checks;
static uint32_t g_stat_rejected_calls;

/* Byte helpers to prevent compiler emitting libc memcpy/memset */
static void wr_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; ++i) {
        dst[i] = 0u;
    }
}

static uint32_t wr_copy_cstr(uint8_t *dst, uint32_t cap, const char *src) {
    uint32_t i = 0u;
    if (cap == 0u) {
        return 0u;
    }
    while (src[i] != '\0' && i < cap) {
        dst[i] = (uint8_t)src[i];
        ++i;
    }
    return i;
}

static uint8_t wr_ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t wr_starts_with_ci(const uint8_t *buf, uint32_t len, const char *prefix) {
    uint32_t i = 0u;
    while (prefix[i] != '\0') {
        if (i >= len) {
            return 0u;
        }
        if (wr_ascii_lower(buf[i]) != wr_ascii_lower((uint8_t)prefix[i])) {
            return 0u;
        }
        ++i;
    }
    return i;
}

static uint32_t wr_contains_ci(const uint8_t *buf, uint32_t start, uint32_t len, const char *needle) {
    uint32_t nlen = 0u;
    uint32_t i;
    uint32_t j;
    while (needle[nlen] != '\0') {
        ++nlen;
    }
    if (nlen == 0u || start > len || len - start < nlen) {
        return 0u;
    }
    for (i = start; i <= len - nlen; ++i) {
        uint32_t match = 1u;
        for (j = 0u; j < nlen; ++j) {
            if (wr_ascii_lower(buf[i + j]) != wr_ascii_lower((uint8_t)needle[j])) {
                match = 0u;
                break;
            }
        }
        if (match) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT void winreg_reset(void) {
    wr_zero(g_in_buf, WINREG_IN_CAP);
    wr_zero(g_out_buf, WINREG_OUT_CAP);
    g_stat_predef_calls = 0u;
    g_stat_validate_calls = 0u;
    g_stat_delete_checks = 0u;
    g_stat_rejected_calls = 0u;
}

WASM_EXPORT uint32_t winreg_in_ptr(void) {
    return (uint32_t)(unsigned long)g_in_buf;
}

WASM_EXPORT uint32_t winreg_in_cap(void) {
    return WINREG_IN_CAP;
}

WASM_EXPORT uint32_t winreg_out_ptr(void) {
    return (uint32_t)(unsigned long)g_out_buf;
}

WASM_EXPORT uint32_t winreg_out_cap(void) {
    return WINREG_OUT_CAP;
}

WASM_EXPORT void winreg_write_byte(uint32_t idx, uint8_t val) {
    if (idx < WINREG_IN_CAP) {
        g_in_buf[idx] = val;
    }
}

WASM_EXPORT uint32_t winreg_read_out_byte(uint32_t idx) {
    if (idx < WINREG_OUT_CAP) {
        return (uint32_t)g_out_buf[idx];
    }
    return 0u;
}

/* Predefined handle classifier (winreg.h, predefh.c) */
WASM_EXPORT uint32_t winreg_classify_predef_hkey(uint32_t hkey) {
    ++g_stat_predef_calls;
    switch (hkey) {
        case HKEY_CLASSES_ROOT:        return WINREG_PREDEF_HKCR;
        case HKEY_CURRENT_USER:        return WINREG_PREDEF_HKCU;
        case HKEY_LOCAL_MACHINE:       return WINREG_PREDEF_HKLM;
        case HKEY_USERS:               return WINREG_PREDEF_HKU;
        case HKEY_PERFORMANCE_DATA:    return WINREG_PREDEF_HKPD;
        case HKEY_CURRENT_CONFIG:      return WINREG_PREDEF_HKCC;
        case HKEY_DYN_DATA:            return WINREG_PREDEF_HKDD;
        case HKEY_PERFORMANCE_TEXT:    return WINREG_PREDEF_HKPT;
        case HKEY_PERFORMANCE_NLSTEXT: return WINREG_PREDEF_HKPN;
        default:                       return WINREG_PREDEF_NONE;
    }
}

WASM_EXPORT uint32_t winreg_is_predefined_hkey(uint32_t hkey) {
    return (winreg_classify_predef_hkey(hkey) != WINREG_PREDEF_NONE) ? 1u : 0u;
}

WASM_EXPORT uint32_t winreg_is_perf_hkey(uint32_t hkey) {
    ++g_stat_predef_calls;
    if (hkey == HKEY_PERFORMANCE_DATA ||
        hkey == HKEY_PERFORMANCE_TEXT ||
        hkey == HKEY_PERFORMANCE_NLSTEXT) {
        return 1u;
    }
    return 0u;
}

/* OpenDynData always returns ERROR_CALL_NOT_IMPLEMENTED in NT 5.1 predefh.c */
WASM_EXPORT uint32_t winreg_predef_open_status(uint32_t hkey) {
    uint32_t kind = winreg_classify_predef_hkey(hkey);
    if (kind == WINREG_PREDEF_NONE) {
        ++g_stat_rejected_calls;
        return ERROR_INVALID_HANDLE;
    }
    if (kind == WINREG_PREDEF_HKDD) {
        ++g_stat_rejected_calls;
        return ERROR_CALL_NOT_IMPLEMENTED;
    }
    return ERROR_SUCCESS;
}

/* NT Registry root path strings from base/screg/winreg/server/predefh.c */
WASM_EXPORT uint32_t winreg_predef_nt_path(uint32_t hkey) {
    const char *path = 0;
    uint32_t kind = winreg_classify_predef_hkey(hkey);
    wr_zero(g_out_buf, WINREG_OUT_CAP);
    switch (kind) {
        case WINREG_PREDEF_HKCR:
            path = "\\REGISTRY\\MACHINE\\SOFTWARE\\CLASSES";
            break;
        case WINREG_PREDEF_HKCU:
            path = "\\REGISTRY\\USER\\*";
            break;
        case WINREG_PREDEF_HKLM:
            path = "\\REGISTRY\\MACHINE";
            break;
        case WINREG_PREDEF_HKU:
            path = "\\REGISTRY\\USER";
            break;
        case WINREG_PREDEF_HKCC:
            path = "\\REGISTRY\\MACHINE\\SYSTEM\\CURRENTCONTROLSET\\HARDWARE PROFILES\\CURRENT";
            break;
        default:
            return 0u;
    }
    return wr_copy_cstr(g_out_buf, WINREG_OUT_CAP, path);
}

/* OpenLocalMachine tags CHECK_MACHINE_PATHS; OpenUsers tags CHECK_USER_PATHS (predefh.c) */
WASM_EXPORT uint32_t winreg_predef_security_flag(uint32_t hkey) {
    ++g_stat_predef_calls;
    if (hkey == HKEY_LOCAL_MACHINE) {
        return CHECK_MACHINE_PATHS;
    }
    if (hkey == HKEY_USERS) {
        return CHECK_USER_PATHS;
    }
    return 0u;
}

/* REGSEC_* handle flag macros (base/screg/winreg/server/localreg.h) */
WASM_EXPORT uint32_t winreg_regsec_check_handle(uint32_t handle) {
    return handle & CHECK_PATHS_MASK;
}

WASM_EXPORT uint32_t winreg_regsec_flag_handle(uint32_t handle, uint32_t flag) {
    return handle | (flag & CHECK_PATHS_MASK);
}

WASM_EXPORT uint32_t winreg_regsec_test_handle(uint32_t handle, uint32_t flag) {
    return handle & flag;
}

WASM_EXPORT uint32_t winreg_regsec_clear_handle(uint32_t handle) {
    return handle & ~CHECK_PATHS_MASK;
}

/* REG_CLASS_* handle tag macros (base/screg/winreg/server/regclass.h) */
WASM_EXPORT uint32_t winreg_class_is_special_key(uint32_t handle) {
    return (handle & REG_CLASS_HANDLE_VALUE) ? 1u : 0u;
}

WASM_EXPORT uint32_t winreg_class_set_special_key(uint32_t handle) {
    return handle | REG_CLASS_HANDLE_VALUE;
}

WASM_EXPORT uint32_t winreg_class_reset_special_key(uint32_t handle) {
    return handle & ~REG_CLASS_HANDLE_MASK;
}

/* Handle-tag matrix documented in regclass.h */
WASM_EXPORT uint32_t winreg_class_tag_valid(uint32_t handle, uint32_t view) {
    uint32_t tag = handle & REG_CLASS_HANDLE_MASK;
    if (view == WINREG_TAG_VIEW_LOCAL || view == WINREG_TAG_VIEW_SERVER) {
        return (tag == 0u || tag == 2u) ? 1u : 0u;
    }
    if (view == WINREG_TAG_VIEW_CLIENT) {
        return (tag != 3u) ? 1u : 0u;
    }
    return 0u;
}

WASM_EXPORT uint32_t winreg_class_location_valid(uint32_t location) {
    return (location == LOCATION_MACHINE ||
            location == LOCATION_USER ||
            location == LOCATION_BOTH) ? 1u : 0u;
}

/* Parse ASCII NT registry path in g_in_buf[0..len) into SKeySemantics flags (regclass.h) */
WASM_EXPORT uint32_t winreg_class_parse_hive(uint32_t len) {
    uint32_t flags = 0u;
    uint32_t plen;
    uint32_t rest_pos;
    uint32_t has_sep_after_class = 0u;
    uint32_t i;

    ++g_stat_validate_calls;
    if (len > WINREG_IN_CAP) {
        ++g_stat_rejected_calls;
        return 0u;
    }

    plen = wr_starts_with_ci(g_in_buf, len, "\\Registry\\Machine\\Software\\Classes");
    if (plen > 0u && (plen == len || g_in_buf[plen] == (uint8_t)'\\')) {
        flags |= WINREG_SEM_MACHINE | WINREG_SEM_COMBINED_CLASSES;
        rest_pos = plen;
        if (rest_pos < len && g_in_buf[rest_pos] == (uint8_t)'\\') {
            ++rest_pos;
        }
        if (rest_pos < len) {
            flags |= WINREG_SEM_CLASS_REG_PARENT;
            for (i = rest_pos; i < len; ++i) {
                if (g_in_buf[i] == (uint8_t)'\\') {
                    has_sep_after_class = 1u;
                    break;
                }
            }
            if (has_sep_after_class) {
                flags |= WINREG_SEM_CLASS_REGISTRATION;
            }
        }
        return flags;
    }

    plen = wr_starts_with_ci(g_in_buf, len, "\\Registry\\Machine");
    if (plen > 0u && (plen == len || g_in_buf[plen] == (uint8_t)'\\')) {
        return WINREG_SEM_MACHINE;
    }

    plen = wr_starts_with_ci(g_in_buf, len, "\\Registry\\User");
    if (plen > 0u && (plen == len || g_in_buf[plen] == (uint8_t)'\\')) {
        flags |= WINREG_SEM_USER;
        if (wr_contains_ci(g_in_buf, plen, len, "_Classes")) {
            flags |= WINREG_SEM_COMBINED_CLASSES;
        } else if (wr_contains_ci(g_in_buf, plen, len, "\\Software\\Classes")) {
            flags |= WINREG_SEM_COMBINED_CLASSES;
        }
        return flags;
    }

    return 0u;
}

/* Access-mask and option validators (winnt.h) */
WASM_EXPORT uint32_t winreg_validate_sam_desired(uint32_t sam) {
    ++g_stat_validate_calls;
    if ((sam & ~KEY_LEGAL_ACCESS) != 0u) {
        ++g_stat_rejected_calls;
        return ERROR_ACCESS_DENIED;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t winreg_normalize_key_access(uint32_t sam) {
    /* KEY_READ/KEY_WRITE/KEY_ALL_ACCESS clear SYNCHRONIZE in winnt.h */
    return sam & ~SYNCHRONIZE;
}

WASM_EXPORT uint32_t winreg_validate_key_options(uint32_t options) {
    ++g_stat_validate_calls;
    if ((options & ~REG_LEGAL_OPTION) != 0u) {
        ++g_stat_rejected_calls;
        return ERROR_INVALID_PARAMETER;
    }
    /* Create-link and open-link together are mutually conflicting options */
    if ((options & REG_OPTION_CREATE_LINK) != 0u &&
        (options & REG_OPTION_OPEN_LINK) != 0u) {
        ++g_stat_rejected_calls;
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

/* Key-name validator using regclass.h limits (REG_MAX_KEY_CCH, REG_MAX_KEY_PATHLEN) */
WASM_EXPORT uint32_t winreg_validate_key_name(uint32_t len) {
    uint32_t i;
    uint32_t comp_len = 0u;
    uint32_t prev_sep = 0u;

    ++g_stat_validate_calls;
    if (len == 0u || len > WINREG_IN_CAP || len > REG_MAX_KEY_PATHLEN) {
        ++g_stat_rejected_calls;
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0u; i < len; ++i) {
        uint8_t c = g_in_buf[i];
        if (c == 0u) {
            ++g_stat_rejected_calls;
            return ERROR_BAD_PATHNAME;
        }
        if (c == (uint8_t)'\\') {
            if (prev_sep || i == 0u) {
                ++g_stat_rejected_calls;
                return ERROR_BAD_PATHNAME;
            }
            comp_len = 0u;
            prev_sep = 1u;
        } else {
            prev_sep = 0u;
            ++comp_len;
            if (comp_len > REG_MAX_KEY_CCH) {
                ++g_stat_rejected_calls;
                return ERROR_INVALID_PARAMETER;
            }
        }
    }

    if (prev_sep) {
        ++g_stat_rejected_calls;
        return ERROR_BAD_PATHNAME;
    }

    return ERROR_SUCCESS;
}

/* BaseRegDeleteKey precondition checks (base/screg/winreg/server/regdkey.c) */
WASM_EXPORT uint32_t winreg_can_delete_key(
    uint32_t hkey,
    uint32_t subkey_len,
    uint32_t sam_granted,
    uint32_t has_children,
    uint32_t open_handles
) {
    uint32_t name_rc;

    ++g_stat_delete_checks;
    if (winreg_classify_predef_hkey(hkey) != WINREG_PREDEF_NONE) {
        ++g_stat_rejected_calls;
        return ERROR_INVALID_HANDLE;
    }
    name_rc = winreg_validate_key_name(subkey_len);
    if (name_rc != ERROR_SUCCESS) {
        return name_rc;
    }
    if ((sam_granted & (DELETE | MAXIMUM_ALLOWED | GENERIC_ALL)) == 0u) {
        ++g_stat_rejected_calls;
        return ERROR_ACCESS_DENIED;
    }
    if (has_children != 0u || open_handles != 0u) {
        ++g_stat_rejected_calls;
        return ERROR_ACCESS_DENIED;
    }
    return ERROR_SUCCESS;
}

/* Stats getters */
WASM_EXPORT uint32_t winreg_stat_predef_calls(void) {
    return g_stat_predef_calls;
}

WASM_EXPORT uint32_t winreg_stat_validate_calls(void) {
    return g_stat_validate_calls;
}

WASM_EXPORT uint32_t winreg_stat_delete_checks(void) {
    return g_stat_delete_checks;
}

WASM_EXPORT uint32_t winreg_stat_rejected_calls(void) {
    return g_stat_rejected_calls;
}
