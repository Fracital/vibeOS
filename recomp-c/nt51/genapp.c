/*
 * Standalone freestanding C->WASM port of the NT 5.1 Cluster Generic
 * Application Resource DLL (genapp.dll).
 *
 * Grounded in real NT 5.1 source files:
 *   - base/cluster/resdll/genapp/genapp.c
 *   - base/cluster/inc/clusudef.h
 *   - public/sdk/inc/clusapi.h
 *   - public/sdk/inc/resapi.h
 *   - public/sdk/inc/winerror.h
 *
 * No heap allocations, no libc, no memcpy/memset struct copies, and no 64-bit
 * math that would emit compiler runtime helpers like __multi3.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* From public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                    0u
#define ERROR_INVALID_FUNCTION           1u
#define ERROR_INVALID_DATA               13u
#define ERROR_NOT_READY                  21u
#define ERROR_INVALID_PARAMETER          87u
#define ERROR_MORE_DATA                  234u
#define ERROR_IO_PENDING                 997u
#define ERROR_DEPENDENCY_NOT_FOUND       5002u
#define ERROR_RESOURCE_NOT_FOUND         5007u
#define ERROR_RESOURCE_PROPERTIES_STORED 5024u
#define ERROR_NOT_ENOUGH_MEMORY          8u
#define ERROR_NO_MORE_ITEMS              259u

/* From base/cluster/resdll/genapp/genapp.c */
#define DLL_PROCESS_ATTACH 1u
#define DLL_PROCESS_DETACH 0u
#define GENAPP_WINSTA0_SPIN_COUNT (0x80000000u | 4000u)

#define PARAM_MIN__USENETWORKNAME          0u
#define PARAM_MAX__USENETWORKNAME          1u
#define PARAM_DEFAULT__USENETWORKNAME      0u

#define PARAM_MIN__INTERACTWITHDESKTOP     0u
#define PARAM_MAX__INTERACTWITHDESKTOP     1u
#define PARAM_DEFAULT__INTERACTWITHDESKTOP 0u

/* From public/sdk/inc/resapi.h */
#define CLRES_VERSION_V1_00       0x100u
#define RESUTIL_PROPITEM_REQUIRED 0x00000002u

/* From public/sdk/inc/clusapi.h */
#define ClusterResourceStateUnknown   ((uint32_t)0xFFFFFFFFu)
#define ClusterResourceInherited      0u
#define ClusterResourceInitializing   1u
#define ClusterResourceOnline         2u
#define ClusterResourceOffline        3u
#define ClusterResourceFailed         4u
#define ClusterResourcePending        128u
#define ClusterResourceOnlinePending  129u
#define ClusterResourceOfflinePending 130u

#define CLUSPROP_TYPE_ENDMARK     0u
#define CLUSPROP_TYPE_LIST_VALUE  1u
#define CLUSPROP_TYPE_NAME        4u

#define CLUSPROP_FORMAT_UNKNOWN   0u
#define CLUSPROP_FORMAT_BINARY    1u
#define CLUSPROP_FORMAT_DWORD     2u
#define CLUSPROP_FORMAT_SZ        3u

#define CLUSPROP_SYNTAX_VALUE(type, format) (((uint32_t)(type) << 16) | (uint32_t)(format))
#define CLUSPROP_SYNTAX_NAME CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_NAME, CLUSPROP_FORMAT_SZ)
#define CLUSPROP_SYNTAX_LIST_VALUE_SZ CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_SZ)
#define CLUSPROP_SYNTAX_LIST_VALUE_DWORD CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_LIST_VALUE, CLUSPROP_FORMAT_DWORD)
#define CLUSPROP_SYNTAX_ENDMARK 0u

#define CLUS_ACCESS_ANY   0u
#define CLUS_ACCESS_READ  1u
#define CLUS_ACCESS_WRITE 2u
#define CLUS_NO_MODIFY    0u
#define CLUS_MODIFY       1u

#define CLUS_OBJECT_RESOURCE      1u
#define CLUS_OBJECT_RESOURCE_TYPE 2u

#define CLUSCTL_ACCESS_SHIFT   0u
#define CLUSCTL_FUNCTION_SHIFT 2u
#define CLCTL_MODIFY_SHIFT     22u
#define CLUSCTL_OBJECT_SHIFT   24u

#define CLCTL_EXTERNAL_CODE(fn, access, modify) \
    (((uint32_t)(access) << CLUSCTL_ACCESS_SHIFT) | \
     ((uint32_t)(fn) << CLUSCTL_FUNCTION_SHIFT) | \
     ((uint32_t)(modify) << CLCTL_MODIFY_SHIFT))

#define CLUSCTL_RESOURCE_CODE(fn)      (((uint32_t)CLUS_OBJECT_RESOURCE << CLUSCTL_OBJECT_SHIFT) | (fn))
#define CLUSCTL_RESOURCE_TYPE_CODE(fn) (((uint32_t)CLUS_OBJECT_RESOURCE_TYPE << CLUSCTL_OBJECT_SHIFT) | (fn))

#define CLUSCTL_RESOURCE_UNKNOWN \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(30u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(32u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(33u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(34u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(35u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_LOADBAL_PROCESS_LIST \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(50u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))

#define CLUSCTL_RESOURCE_TYPE_UNKNOWN \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(30u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(36u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))

/* StartupInfo flags from genapp.c: StartupInfo.dwFlags = STARTF_USESHOWWINDOW */
#define STARTF_USESHOWWINDOW 0x00000001u
#define SW_HIDE              0u
#define SW_SHOW              5u
#define CREATE_UNICODE_ENVIRONMENT 0x00000400u

/* Static sizing limits for freestanding WASM execution */
#define GENAPP_MAX_RESOURCES 8u
#define GENAPP_MAX_NAME      64u
#define GENAPP_MAX_PATH      260u
#define GENAPP_MAX_CMDLINE   512u
#define GENAPP_MAX_NETNAME   64u
#define GENAPP_MAX_ENV_BYTES 2048u
#define GENAPP_IO_BUF_SIZE   2048u
#define GENAPP_PROP_COUNT    4u
#define GENAPP_MAX_ENV_VARS  8u

/* Property IDs matching GenAppResourcePrivateProperties[] in genapp.c */
#define GENAPP_PROP_COMMANDLINE         0u
#define GENAPP_PROP_CURRENTDIRECTORY    1u
#define GENAPP_PROP_INTERACTWITHDESKTOP 2u
#define GENAPP_PROP_USENETWORKNAME      3u

/*
 * Static property metadata table corresponding to:
 *   RESUTIL_PROPERTY_ITEM GenAppResourcePrivateProperties[] in genapp.c
 *   Names from base/cluster/inc/clusudef.h:
 *     CLUSREG_NAME_GENAPP_COMMAND_LINE          = "CommandLine"
 *     CLUSREG_NAME_GENAPP_CURRENT_DIRECTORY     = "CurrentDirectory"
 *     CLUSREG_NAME_GENAPP_INTERACT_WITH_DESKTOP = "InteractWithDesktop"
 *     CLUSREG_NAME_GENAPP_USE_NETWORK_NAME      = "UseNetworkName"
 */
typedef struct GENAPP_PROP_DESC {
    const char *name;
    uint32_t format;
    uint32_t default_val;
    uint32_t min_val;
    uint32_t max_val;
    uint32_t flags;
} GENAPP_PROP_DESC;

static const GENAPP_PROP_DESC g_genapp_props[GENAPP_PROP_COUNT] = {
    { "CommandLine",         CLUSPROP_FORMAT_SZ,    0u, 0u, 0u, RESUTIL_PROPITEM_REQUIRED },
    { "CurrentDirectory",    CLUSPROP_FORMAT_SZ,    0u, 0u, 0u, RESUTIL_PROPITEM_REQUIRED },
    { "InteractWithDesktop", CLUSPROP_FORMAT_DWORD, PARAM_DEFAULT__INTERACTWITHDESKTOP, PARAM_MIN__INTERACTWITHDESKTOP, PARAM_MAX__INTERACTWITHDESKTOP, 0u },
    { "UseNetworkName",      CLUSPROP_FORMAT_DWORD, PARAM_DEFAULT__USENETWORKNAME,      PARAM_MIN__USENETWORKNAME,      PARAM_MAX__USENETWORKNAME,      0u }
};

/*
 * GENAPP_PARAMS mirror from genapp.c
 */
typedef struct GENAPP_PARAMS {
    uint8_t command_line[GENAPP_MAX_CMDLINE];
    uint8_t current_directory[GENAPP_MAX_PATH];
    uint32_t use_network_name;
    uint32_t interact_with_desktop;
    uint32_t has_command_line;
    uint32_t has_current_directory;
} GENAPP_PARAMS;

/*
 * GENAPP_RESOURCE mirror from genapp.c
 */
typedef struct GENAPP_RESOURCE {
    uint32_t in_use;
    uint32_t resid;
    uint8_t resource_name[GENAPP_MAX_NAME];
    GENAPP_PARAMS params;
    uint32_t has_network_name_dep;
    uint8_t network_name[GENAPP_MAX_NETNAME];
    uint32_t process_id;
    uint32_t online;
    uint32_t state;
    uint32_t checkpoint;
    uint32_t show_window;
    uint32_t startup_flags;
    uint32_t creation_flags;
    uint8_t desktop[32];
    uint8_t expanded_dir[GENAPP_MAX_PATH];
    uint8_t expanded_cmd[GENAPP_MAX_CMDLINE];
    uint8_t env_block[GENAPP_MAX_ENV_BYTES];
    uint32_t env_block_len;
    uint32_t last_error;
} GENAPP_RESOURCE;

typedef struct GENAPP_ENV_ENTRY {
    uint32_t in_use;
    uint8_t key[64];
    uint8_t val[128];
} GENAPP_ENV_ENTRY;

static uint32_t g_initialized = 0u;
static uint32_t g_winsta0_spin_count = 0u;
static uint32_t g_next_pid = 1000u;
static uint32_t g_last_bytes_returned = 0u;
static GENAPP_RESOURCE g_resources[GENAPP_MAX_RESOURCES];
static GENAPP_ENV_ENTRY g_base_env[GENAPP_MAX_ENV_VARS];
static uint8_t g_in_buf[GENAPP_IO_BUF_SIZE];
static uint8_t g_out_buf[GENAPP_IO_BUF_SIZE];

/* Static byte/string helpers (avoid libc / LLVM bulk memory builtins) */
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

static uint32_t str_len(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint32_t copy_cstr(uint8_t *dst, uint32_t dst_cap, const uint8_t *src) {
    uint32_t i = 0u;
    if (dst_cap == 0u) {
        return 0u;
    }
    while (i + 1u < dst_cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t str_eq_ci(const uint8_t *a, const uint8_t *b) {
    uint32_t i = 0u;
    while (a[i] != 0u && b[i] != 0u) {
        if (to_upper_ascii(a[i]) != to_upper_ascii(b[i])) {
            return 0u;
        }
        i++;
    }
    return (a[i] == 0u && b[i] == 0u) ? 1u : 0u;
}

static uint32_t str_eq_ci_const(const uint8_t *a, const char *b) {
    uint32_t i = 0u;
    while (a[i] != 0u && b[i] != 0) {
        if (to_upper_ascii(a[i]) != to_upper_ascii((uint8_t)b[i])) {
            return 0u;
        }
        i++;
    }
    return (a[i] == 0u && b[i] == 0) ? 1u : 0u;
}

static void write_u32_le(uint8_t *buf, uint32_t offset, uint32_t val) {
    buf[offset + 0u] = (uint8_t)(val & 0xFFu);
    buf[offset + 1u] = (uint8_t)((val >> 8) & 0xFFu);
    buf[offset + 2u] = (uint8_t)((val >> 16) & 0xFFu);
    buf[offset + 3u] = (uint8_t)((val >> 24) & 0xFFu);
}

static uint32_t read_u32_le(const uint8_t *buf, uint32_t offset) {
    return (uint32_t)buf[offset + 0u]
        | ((uint32_t)buf[offset + 1u] << 8)
        | ((uint32_t)buf[offset + 2u] << 16)
        | ((uint32_t)buf[offset + 3u] << 24);
}

static uint32_t align4(uint32_t n) {
    return (n + 3u) & ~3u;
}

static uint32_t is_alpha_ascii(uint8_t c) {
    return ((c >= (uint8_t)'A' && c <= (uint8_t)'Z') ||
            (c >= (uint8_t)'a' && c <= (uint8_t)'z')) ? 1u : 0u;
}

static GENAPP_RESOURCE *find_resource(uint32_t resid) {
    if (resid == 0u || resid > GENAPP_MAX_RESOURCES) {
        return (GENAPP_RESOURCE *)0;
    }
    if (!g_resources[resid - 1u].in_use) {
        return (GENAPP_RESOURCE *)0;
    }
    return &g_resources[resid - 1u];
}

/*
 * NT path validation approximating ResUtilIsPathValid() called in
 * GenAppValidatePrivateResProperties() in genapp.c.
 * Accepts absolute drive paths (C:\...) and UNC paths (\\server\share...).
 * Rejects empty strings, control characters, and illegal Win32 path chars.
 */
static uint32_t validate_path_bytes(const uint8_t *path, uint32_t len) {
    uint32_t i = 0u;
    uint32_t start = 0u;
    if (len == 0u) {
        return 0u;
    }
    if (len >= GENAPP_MAX_PATH) {
        return 0u;
    }
    /* Reject leading or trailing whitespace */
    if (path[0] == (uint8_t)' ' || path[0] == (uint8_t)'\t') {
        return 0u;
    }
    /* Check drive path X:\ or X:/, UNC \\server\share, or expandable %VAR%\... */
    if (len >= 3u && is_alpha_ascii(path[0]) && path[1] == (uint8_t)':' &&
        (path[2] == (uint8_t)'\\' || path[2] == (uint8_t)'/')) {
        start = 3u;
    } else if (len >= 3u && path[0] == (uint8_t)'%') {
        uint32_t close = 0u;
        for (i = 1u; i < len; i++) {
            if (path[i] == (uint8_t)'%') {
                close = i;
                break;
            }
            if (path[i] < 0x20u) {
                return 0u;
            }
        }
        if (close <= 1u) {
            return 0u;
        }
        start = close + 1u;
    } else if (len >= 5u && path[0] == (uint8_t)'\\' && path[1] == (uint8_t)'\\') {
        uint32_t slashes = 0u;
        uint32_t saw_char = 0u;
        for (i = 2u; i < len; i++) {
            uint8_t c = path[i];
            if (c == (uint8_t)'\\') {
                if (!saw_char) {
                    return 0u;
                }
                slashes++;
                saw_char = 0u;
                if (slashes == 1u) {
                    start = i + 1u;
                    break;
                }
            } else if (c < 0x20u || c == (uint8_t)'<' || c == (uint8_t)'>' ||
                       c == (uint8_t)'"' || c == (uint8_t)'|' || c == (uint8_t)'*' ||
                       c == (uint8_t)'?' || c == (uint8_t)':') {
                return 0u;
            } else {
                saw_char = 1u;
            }
        }
        if (slashes != 1u || start >= len) {
            return 0u;
        }
    } else {
        return 0u;
    }
    for (i = start; i < len; i++) {
        uint8_t c = path[i];
        if (c < 0x20u || c == (uint8_t)'<' || c == (uint8_t)'>' ||
            c == (uint8_t)'"' || c == (uint8_t)'|' || c == (uint8_t)'*' ||
            c == (uint8_t)'?' || c == (uint8_t)':') {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Command line validation for GENAPP_PARAMS.CommandLine.
 * Rejects empty/whitespace-only strings and embedded NUL/control bytes.
 */
static uint32_t validate_cmdline_bytes(const uint8_t *cmd, uint32_t len) {
    uint32_t i;
    uint32_t non_ws = 0u;
    if (len == 0u || len >= GENAPP_MAX_CMDLINE) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = cmd[i];
        if (c < 0x20u) {
            return 0u;
        }
        if (c != (uint8_t)' ' && c != (uint8_t)'\t') {
            non_ws = 1u;
        }
    }
    return non_ws;
}

static const uint8_t *lookup_env_var(const uint8_t *key) {
    uint32_t i;
    for (i = 0u; i < GENAPP_MAX_ENV_VARS; i++) {
        if (g_base_env[i].in_use && str_eq_ci(g_base_env[i].key, key)) {
            return g_base_env[i].val;
        }
    }
    return (const uint8_t *)0;
}

/*
 * Expands %VAR% tokens using g_base_env, mirroring
 * ResUtilExpandEnvironmentStrings() calls in GenAppOnlineWorker() (genapp.c).
 */
static uint32_t expand_env_str(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_len) {
    uint32_t i = 0u;
    uint32_t o = 0u;
    if (dst_cap == 0u) {
        return 0u;
    }
    while (i < src_len && o + 1u < dst_cap) {
        if (src[i] == (uint8_t)'%') {
            uint32_t j = i + 1u;
            uint8_t var_name[64];
            uint32_t vlen = 0u;
            while (j < src_len && src[j] != (uint8_t)'%' && vlen + 1u < 64u) {
                var_name[vlen++] = src[j++];
            }
            if (j < src_len && src[j] == (uint8_t)'%' && vlen > 0u) {
                const uint8_t *val;
                var_name[vlen] = 0u;
                val = lookup_env_var(var_name);
                if (val != (const uint8_t *)0) {
                    uint32_t k = 0u;
                    while (val[k] != 0u && o + 1u < dst_cap) {
                        dst[o++] = val[k++];
                    }
                    i = j + 1u;
                    continue;
                }
            }
        }
        dst[o++] = src[i++];
    }
    dst[o] = 0u;
    return o;
}

/*
 * Appends a single "KEY=VALUE\0" entry to a double-NUL-terminated env block.
 */
static uint32_t env_append_kv(uint8_t *block, uint32_t cap, uint32_t pos, const uint8_t *key, const uint8_t *val) {
    uint32_t klen = str_len(key, 63u);
    uint32_t vlen = str_len(val, 127u);
    if (pos + klen + 1u + vlen + 2u > cap) {
        return pos;
    }
    copy_bytes(block + pos, key, klen);
    pos += klen;
    block[pos++] = (uint8_t)'=';
    copy_bytes(block + pos, val, vlen);
    pos += vlen;
    block[pos++] = 0u;
    return pos;
}

/*
 * Constructs the environment block for GenAppOnlineWorker() (genapp.c):
 *   - UseNetworkName == 1: simulates ResUtilGetEnvironmentWithNetName(),
 *     injecting _CLUSTER_NETWORK_NAME_ and overriding COMPUTERNAME with
 *     the cluster Network Name dependency.
 *   - UseNetworkName == 0: simulates CreateEnvironmentBlock() cloning the
 *     base environment block.
 */
static uint32_t build_env_block(GENAPP_RESOURCE *res) {
    uint32_t pos = 0u;
    uint32_t i;
    static const uint8_t k_computername[] = "COMPUTERNAME";
    static const uint8_t k_netname[] = "_CLUSTER_NETWORK_NAME_";

    zero_bytes(res->env_block, GENAPP_MAX_ENV_BYTES);
    for (i = 0u; i < GENAPP_MAX_ENV_VARS; i++) {
        if (!g_base_env[i].in_use) {
            continue;
        }
        if (res->params.use_network_name &&
            str_eq_ci(g_base_env[i].key, k_computername) &&
            res->has_network_name_dep) {
            continue;
        }
        pos = env_append_kv(res->env_block, GENAPP_MAX_ENV_BYTES, pos,
                            g_base_env[i].key, g_base_env[i].val);
    }
    if (res->params.use_network_name && res->has_network_name_dep) {
        pos = env_append_kv(res->env_block, GENAPP_MAX_ENV_BYTES, pos,
                            k_computername, res->network_name);
        pos = env_append_kv(res->env_block, GENAPP_MAX_ENV_BYTES, pos,
                            k_netname, res->network_name);
    }
    /* Double-NUL terminator */
    if (pos == 0u) {
        res->env_block[0] = 0u;
        res->env_block[1] = 0u;
        res->env_block_len = 2u;
    } else {
        res->env_block[pos++] = 0u;
        res->env_block_len = pos;
    }
    return res->env_block_len;
}

/* Property list serialization helpers (ASCII CLUSPROP layout for WASM I/O) */
static uint32_t prop_write_item_header(uint8_t *out, uint32_t cap, uint32_t pos, uint32_t syntax, uint32_t data_len) {
    uint32_t aligned = align4(data_len);
    if (pos + 8u + aligned > cap) {
        return 0xFFFFFFFFu;
    }
    write_u32_le(out, pos, syntax);
    write_u32_le(out, pos + 4u, data_len);
    if (aligned > data_len) {
        zero_bytes(out + pos + 8u + data_len, aligned - data_len);
    }
    return pos + 8u;
}

static uint32_t serialize_enum_properties(uint8_t *out, uint32_t out_cap, uint32_t *required) {
    uint32_t i;
    uint32_t total = 4u; /* count DWORD */
    uint32_t pos = 4u;
    for (i = 0u; i < GENAPP_PROP_COUNT; i++) {
        uint32_t nlen = str_len((const uint8_t *)g_genapp_props[i].name, 64u) + 1u;
        total += 8u + align4(nlen) + 4u;
    }
    *required = total;
    if (out_cap < total) {
        return ERROR_MORE_DATA;
    }
    write_u32_le(out, 0u, GENAPP_PROP_COUNT);
    for (i = 0u; i < GENAPP_PROP_COUNT; i++) {
        const uint8_t *name = (const uint8_t *)g_genapp_props[i].name;
        uint32_t nlen = str_len(name, 64u) + 1u;
        uint32_t data_off = prop_write_item_header(out, out_cap, pos, CLUSPROP_SYNTAX_NAME, nlen);
        if (data_off == 0xFFFFFFFFu) {
            return ERROR_MORE_DATA;
        }
        copy_bytes(out + data_off, name, nlen);
        pos = data_off + align4(nlen);
        write_u32_le(out, pos, CLUSPROP_SYNTAX_ENDMARK);
        pos += 4u;
    }
    return ERROR_SUCCESS;
}

static uint32_t serialize_property_formats(uint8_t *out, uint32_t out_cap, uint32_t *required) {
    uint32_t i;
    uint32_t total = 4u;
    uint32_t pos = 4u;
    for (i = 0u; i < GENAPP_PROP_COUNT; i++) {
        uint32_t nlen = str_len((const uint8_t *)g_genapp_props[i].name, 64u) + 1u;
        total += 8u + align4(nlen) + 12u + 4u;
    }
    *required = total;
    if (out_cap < total) {
        return ERROR_MORE_DATA;
    }
    write_u32_le(out, 0u, GENAPP_PROP_COUNT);
    for (i = 0u; i < GENAPP_PROP_COUNT; i++) {
        const uint8_t *name = (const uint8_t *)g_genapp_props[i].name;
        uint32_t nlen = str_len(name, 64u) + 1u;
        uint32_t data_off = prop_write_item_header(out, out_cap, pos, CLUSPROP_SYNTAX_NAME, nlen);
        if (data_off == 0xFFFFFFFFu) {
            return ERROR_MORE_DATA;
        }
        copy_bytes(out + data_off, name, nlen);
        pos = data_off + align4(nlen);
        data_off = prop_write_item_header(out, out_cap, pos, CLUSPROP_SYNTAX_LIST_VALUE_DWORD, 4u);
        if (data_off == 0xFFFFFFFFu) {
            return ERROR_MORE_DATA;
        }
        write_u32_le(out, data_off, g_genapp_props[i].format);
        pos = data_off + 4u;
        write_u32_le(out, pos, CLUSPROP_SYNTAX_ENDMARK);
        pos += 4u;
    }
    return ERROR_SUCCESS;
}

static uint32_t serialize_private_properties(const GENAPP_RESOURCE *res, uint8_t *out, uint32_t out_cap, uint32_t *required) {
    uint32_t i;
    uint32_t total = 4u;
    uint32_t pos = 4u;
    for (i = 0u; i < GENAPP_PROP_COUNT; i++) {
        uint32_t nlen = str_len((const uint8_t *)g_genapp_props[i].name, 64u) + 1u;
        uint32_t vlen = 4u;
        if (i == GENAPP_PROP_COMMANDLINE) {
            vlen = str_len(res->params.command_line, GENAPP_MAX_CMDLINE) + 1u;
        } else if (i == GENAPP_PROP_CURRENTDIRECTORY) {
            vlen = str_len(res->params.current_directory, GENAPP_MAX_PATH) + 1u;
        }
        total += 8u + align4(nlen) + 8u + align4(vlen) + 4u;
    }
    *required = total;
    if (out_cap < total) {
        return ERROR_MORE_DATA;
    }
    write_u32_le(out, 0u, GENAPP_PROP_COUNT);
    for (i = 0u; i < GENAPP_PROP_COUNT; i++) {
        const uint8_t *name = (const uint8_t *)g_genapp_props[i].name;
        uint32_t nlen = str_len(name, 64u) + 1u;
        uint32_t data_off = prop_write_item_header(out, out_cap, pos, CLUSPROP_SYNTAX_NAME, nlen);
        if (data_off == 0xFFFFFFFFu) {
            return ERROR_MORE_DATA;
        }
        copy_bytes(out + data_off, name, nlen);
        pos = data_off + align4(nlen);

        if (i == GENAPP_PROP_COMMANDLINE) {
            uint32_t vlen = str_len(res->params.command_line, GENAPP_MAX_CMDLINE) + 1u;
            data_off = prop_write_item_header(out, out_cap, pos, CLUSPROP_SYNTAX_LIST_VALUE_SZ, vlen);
            if (data_off == 0xFFFFFFFFu) {
                return ERROR_MORE_DATA;
            }
            copy_bytes(out + data_off, res->params.command_line, vlen);
            pos = data_off + align4(vlen);
        } else if (i == GENAPP_PROP_CURRENTDIRECTORY) {
            uint32_t vlen = str_len(res->params.current_directory, GENAPP_MAX_PATH) + 1u;
            data_off = prop_write_item_header(out, out_cap, pos, CLUSPROP_SYNTAX_LIST_VALUE_SZ, vlen);
            if (data_off == 0xFFFFFFFFu) {
                return ERROR_MORE_DATA;
            }
            copy_bytes(out + data_off, res->params.current_directory, vlen);
            pos = data_off + align4(vlen);
        } else if (i == GENAPP_PROP_INTERACTWITHDESKTOP) {
            data_off = prop_write_item_header(out, out_cap, pos, CLUSPROP_SYNTAX_LIST_VALUE_DWORD, 4u);
            if (data_off == 0xFFFFFFFFu) {
                return ERROR_MORE_DATA;
            }
            write_u32_le(out, data_off, res->params.interact_with_desktop);
            pos = data_off + 4u;
        } else {
            data_off = prop_write_item_header(out, out_cap, pos, CLUSPROP_SYNTAX_LIST_VALUE_DWORD, 4u);
            if (data_off == 0xFFFFFFFFu) {
                return ERROR_MORE_DATA;
            }
            write_u32_le(out, data_off, res->params.use_network_name);
            pos = data_off + 4u;
        }
        write_u32_le(out, pos, CLUSPROP_SYNTAX_ENDMARK);
        pos += 4u;
    }
    return ERROR_SUCCESS;
}

static uint32_t validate_and_parse_proplist(
    const GENAPP_RESOURCE *res,
    const uint8_t *in_buf,
    uint32_t in_size,
    GENAPP_PARAMS *out_params
) {
    uint32_t count;
    uint32_t pos;
    uint32_t idx;
    if (in_size < 4u) {
        return ERROR_INVALID_DATA;
    }
    /* Copy current parameters without struct copy builtin */
    copy_bytes(out_params->command_line, res->params.command_line, GENAPP_MAX_CMDLINE);
    copy_bytes(out_params->current_directory, res->params.current_directory, GENAPP_MAX_PATH);
    out_params->use_network_name = res->params.use_network_name;
    out_params->interact_with_desktop = res->params.interact_with_desktop;
    out_params->has_command_line = res->params.has_command_line;
    out_params->has_current_directory = res->params.has_current_directory;

    count = read_u32_le(in_buf, 0u);
    pos = 4u;
    for (idx = 0u; idx < count; idx++) {
        uint32_t name_syntax;
        uint32_t name_len;
        const uint8_t *name_ptr;
        uint32_t val_syntax;
        uint32_t val_len;
        const uint8_t *val_ptr;
        uint32_t endmark;

        if (pos + 8u > in_size) {
            return ERROR_INVALID_DATA;
        }
        name_syntax = read_u32_le(in_buf, pos);
        name_len = read_u32_le(in_buf, pos + 4u);
        pos += 8u;
        if (name_syntax != CLUSPROP_SYNTAX_NAME || name_len == 0u || name_len > 64u) {
            return ERROR_INVALID_PARAMETER;
        }
        if (pos + align4(name_len) > in_size) {
            return ERROR_INVALID_DATA;
        }
        name_ptr = in_buf + pos;
        pos += align4(name_len);

        if (pos + 8u > in_size) {
            return ERROR_INVALID_DATA;
        }
        val_syntax = read_u32_le(in_buf, pos);
        val_len = read_u32_le(in_buf, pos + 4u);
        pos += 8u;
        if (pos + align4(val_len) + 4u > in_size) {
            return ERROR_INVALID_DATA;
        }
        val_ptr = in_buf + pos;
        pos += align4(val_len);
        endmark = read_u32_le(in_buf, pos);
        pos += 4u;
        if (endmark != CLUSPROP_SYNTAX_ENDMARK) {
            return ERROR_INVALID_DATA;
        }

        if (str_eq_ci_const(name_ptr, "CommandLine")) {
            if (val_syntax != CLUSPROP_SYNTAX_LIST_VALUE_SZ || val_len == 0u || val_len > GENAPP_MAX_CMDLINE) {
                return ERROR_INVALID_PARAMETER;
            }
            zero_bytes(out_params->command_line, GENAPP_MAX_CMDLINE);
            copy_bytes(out_params->command_line, val_ptr, val_len);
            out_params->command_line[GENAPP_MAX_CMDLINE - 1u] = 0u;
            out_params->has_command_line = 1u;
        } else if (str_eq_ci_const(name_ptr, "CurrentDirectory")) {
            if (val_syntax != CLUSPROP_SYNTAX_LIST_VALUE_SZ || val_len == 0u || val_len > GENAPP_MAX_PATH) {
                return ERROR_INVALID_PARAMETER;
            }
            zero_bytes(out_params->current_directory, GENAPP_MAX_PATH);
            copy_bytes(out_params->current_directory, val_ptr, val_len);
            out_params->current_directory[GENAPP_MAX_PATH - 1u] = 0u;
            out_params->has_current_directory = 1u;
        } else if (str_eq_ci_const(name_ptr, "InteractWithDesktop")) {
            uint32_t v;
            if (val_syntax != CLUSPROP_SYNTAX_LIST_VALUE_DWORD || val_len != 4u) {
                return ERROR_INVALID_PARAMETER;
            }
            v = read_u32_le(val_ptr, 0u);
            if (v > PARAM_MAX__INTERACTWITHDESKTOP) {
                return ERROR_INVALID_PARAMETER;
            }
            out_params->interact_with_desktop = v;
        } else if (str_eq_ci_const(name_ptr, "UseNetworkName")) {
            uint32_t v;
            if (val_syntax != CLUSPROP_SYNTAX_LIST_VALUE_DWORD || val_len != 4u) {
                return ERROR_INVALID_PARAMETER;
            }
            v = read_u32_le(val_ptr, 0u);
            if (v > PARAM_MAX__USENETWORKNAME) {
                return ERROR_INVALID_PARAMETER;
            }
            out_params->use_network_name = v;
        }
        /* Unknown properties are allowed per ResUtilVerifyPropertyTable(..., TRUE, ...) */
    }

    if (out_params->has_current_directory) {
        uint32_t dlen = str_len(out_params->current_directory, GENAPP_MAX_PATH);
        if (!validate_path_bytes(out_params->current_directory, dlen)) {
            return ERROR_INVALID_PARAMETER;
        }
    }
    if (out_params->has_command_line) {
        uint32_t clen = str_len(out_params->command_line, GENAPP_MAX_CMDLINE);
        if (!validate_cmdline_bytes(out_params->command_line, clen)) {
            return ERROR_INVALID_PARAMETER;
        }
    }
    if (out_params->use_network_name && !res->has_network_name_dep) {
        return ERROR_DEPENDENCY_NOT_FOUND;
    }
    return ERROR_SUCCESS;
}

/* =========================================================================
 * Exported WASM API
 * ========================================================================= */

WASM_EXPORT uint8_t *genapp_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint8_t *genapp_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t genapp_io_buf_size(void) {
    return GENAPP_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t genapp_last_bytes_returned(void) {
    return g_last_bytes_returned;
}

WASM_EXPORT uint32_t genapp_function_table_version(void) {
    return CLRES_VERSION_V1_00;
}

WASM_EXPORT uint32_t genapp_prop_count(void) {
    return GENAPP_PROP_COUNT;
}

WASM_EXPORT uint32_t genapp_prop_format(uint32_t prop_id) {
    if (prop_id >= GENAPP_PROP_COUNT) {
        return CLUSPROP_FORMAT_UNKNOWN;
    }
    return g_genapp_props[prop_id].format;
}

WASM_EXPORT uint32_t genapp_prop_flags(uint32_t prop_id) {
    if (prop_id >= GENAPP_PROP_COUNT) {
        return 0u;
    }
    return g_genapp_props[prop_id].flags;
}

WASM_EXPORT uint32_t genapp_ctl_code(uint32_t which) {
    switch (which) {
    case 0u: return CLUSCTL_RESOURCE_UNKNOWN;
    case 1u: return CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES;
    case 2u: return CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES;
    case 3u: return CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES;
    case 4u: return CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES;
    case 5u: return CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS;
    case 6u: return CLUSCTL_RESOURCE_GET_LOADBAL_PROCESS_LIST;
    case 7u: return CLUSCTL_RESOURCE_TYPE_UNKNOWN;
    case 8u: return CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES;
    case 9u: return CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS;
    default: return 0u;
    }
}

WASM_EXPORT uint32_t genapp_dll_entry(uint32_t reason) {
    if (reason == DLL_PROCESS_ATTACH) {
        uint32_t i;
        g_winsta0_spin_count = GENAPP_WINSTA0_SPIN_COUNT;
        g_initialized = 1u;
        g_next_pid = 1000u;
        g_last_bytes_returned = 0u;
        for (i = 0u; i < GENAPP_MAX_RESOURCES; i++) {
            zero_bytes((uint8_t *)&g_resources[i], (uint32_t)sizeof(GENAPP_RESOURCE));
        }
        for (i = 0u; i < GENAPP_MAX_ENV_VARS; i++) {
            zero_bytes((uint8_t *)&g_base_env[i], (uint32_t)sizeof(GENAPP_ENV_ENTRY));
        }
        zero_bytes(g_in_buf, GENAPP_IO_BUF_SIZE);
        zero_bytes(g_out_buf, GENAPP_IO_BUF_SIZE);
        return 1u;
    }
    if (reason == DLL_PROCESS_DETACH) {
        g_winsta0_spin_count = 0u;
        g_initialized = 0u;
        return 1u;
    }
    return 1u;
}

WASM_EXPORT uint32_t genapp_winsta0_spin_count(void) {
    return g_winsta0_spin_count;
}

WASM_EXPORT uint32_t genapp_env_clear(void) {
    uint32_t i;
    for (i = 0u; i < GENAPP_MAX_ENV_VARS; i++) {
        g_base_env[i].in_use = 0u;
        g_base_env[i].key[0] = 0u;
        g_base_env[i].val[0] = 0u;
    }
    return ERROR_SUCCESS;
}

/* Sets a base environment variable from g_in_buf: key_len bytes + val_len bytes */
WASM_EXPORT uint32_t genapp_env_set(uint32_t key_len, uint32_t val_len) {
    uint32_t i;
    uint32_t free_slot = GENAPP_MAX_ENV_VARS;
    uint8_t key_tmp[64];
    if (key_len == 0u || key_len >= 64u || val_len >= 128u || key_len + val_len > GENAPP_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes(key_tmp, 64u);
    copy_bytes(key_tmp, g_in_buf, key_len);
    for (i = 0u; i < GENAPP_MAX_ENV_VARS; i++) {
        if (g_base_env[i].in_use && str_eq_ci(g_base_env[i].key, key_tmp)) {
            free_slot = i;
            break;
        }
        if (!g_base_env[i].in_use && free_slot == GENAPP_MAX_ENV_VARS) {
            free_slot = i;
        }
    }
    if (free_slot == GENAPP_MAX_ENV_VARS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_base_env[free_slot].in_use = 1u;
    zero_bytes(g_base_env[free_slot].key, 64u);
    zero_bytes(g_base_env[free_slot].val, 128u);
    copy_bytes(g_base_env[free_slot].key, g_in_buf, key_len);
    if (val_len > 0u) {
        copy_bytes(g_base_env[free_slot].val, g_in_buf + key_len, val_len);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t genapp_validate_path(uint32_t len) {
    if (len > GENAPP_IO_BUF_SIZE) {
        return 0u;
    }
    return validate_path_bytes(g_in_buf, len);
}

WASM_EXPORT uint32_t genapp_validate_cmdline(uint32_t len) {
    if (len > GENAPP_IO_BUF_SIZE) {
        return 0u;
    }
    return validate_cmdline_bytes(g_in_buf, len);
}

/*
 * GenAppOpen(): allocates a static GENAPP_RESOURCE slot.
 * ResourceName is read from g_in_buf[0..name_len).
 * Returns RESID (1..GENAPP_MAX_RESOURCES) or 0 on failure.
 */
WASM_EXPORT uint32_t genapp_open(uint32_t name_len) {
    uint32_t i;
    if (!g_initialized) {
        genapp_dll_entry(DLL_PROCESS_ATTACH);
    }
    if (name_len == 0u || name_len >= GENAPP_MAX_NAME) {
        return 0u;
    }
    for (i = 0u; i < GENAPP_MAX_RESOURCES; i++) {
        if (!g_resources[i].in_use) {
            GENAPP_RESOURCE *r = &g_resources[i];
            zero_bytes((uint8_t *)r, (uint32_t)sizeof(GENAPP_RESOURCE));
            r->in_use = 1u;
            r->resid = i + 1u;
            copy_bytes(r->resource_name, g_in_buf, name_len);
            r->resource_name[name_len] = 0u;
            r->params.interact_with_desktop = PARAM_DEFAULT__INTERACTWITHDESKTOP;
            r->params.use_network_name = PARAM_DEFAULT__USENETWORKNAME;
            r->state = ClusterResourceOffline;
            r->last_error = ERROR_SUCCESS;
            return r->resid;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t genapp_set_network_name_dep(uint32_t resid, uint32_t enabled, uint32_t name_len) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (!enabled) {
        r->has_network_name_dep = 0u;
        zero_bytes(r->network_name, GENAPP_MAX_NETNAME);
        return ERROR_SUCCESS;
    }
    if (name_len == 0u || name_len >= GENAPP_MAX_NETNAME) {
        return ERROR_INVALID_PARAMETER;
    }
    r->has_network_name_dep = 1u;
    zero_bytes(r->network_name, GENAPP_MAX_NETNAME);
    copy_bytes(r->network_name, g_in_buf, name_len);
    r->network_name[name_len] = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t genapp_set_command_line(uint32_t resid, uint32_t len) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len >= GENAPP_MAX_CMDLINE || !validate_cmdline_bytes(g_in_buf, len)) {
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes(r->params.command_line, GENAPP_MAX_CMDLINE);
    copy_bytes(r->params.command_line, g_in_buf, len);
    r->params.has_command_line = 1u;
    return r->online ? ERROR_RESOURCE_PROPERTIES_STORED : ERROR_SUCCESS;
}

WASM_EXPORT uint32_t genapp_set_current_directory(uint32_t resid, uint32_t len) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len >= GENAPP_MAX_PATH || !validate_path_bytes(g_in_buf, len)) {
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes(r->params.current_directory, GENAPP_MAX_PATH);
    copy_bytes(r->params.current_directory, g_in_buf, len);
    r->params.has_current_directory = 1u;
    return r->online ? ERROR_RESOURCE_PROPERTIES_STORED : ERROR_SUCCESS;
}

WASM_EXPORT uint32_t genapp_set_interact_with_desktop(uint32_t resid, uint32_t val) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (val > PARAM_MAX__INTERACTWITHDESKTOP) {
        return ERROR_INVALID_PARAMETER;
    }
    r->params.interact_with_desktop = val;
    return r->online ? ERROR_RESOURCE_PROPERTIES_STORED : ERROR_SUCCESS;
}

WASM_EXPORT uint32_t genapp_set_use_network_name(uint32_t resid, uint32_t val) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (val > PARAM_MAX__USENETWORKNAME) {
        return ERROR_INVALID_PARAMETER;
    }
    if (val && !r->has_network_name_dep) {
        return ERROR_DEPENDENCY_NOT_FOUND;
    }
    r->params.use_network_name = val;
    return r->online ? ERROR_RESOURCE_PROPERTIES_STORED : ERROR_SUCCESS;
}

/*
 * GenAppOnline() + GenAppOnlineWorker() from genapp.c.
 * Checks required properties, builds environment block, sets StartupInfo
 * (WinSta0\Default + SW_SHOW when InteractWithDesktop=1, else SW_HIDE),
 * expands CurrentDirectory and CommandLine, assigns deterministic PID.
 */
WASM_EXPORT uint32_t genapp_online(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    uint32_t dlen;
    uint32_t clen;
    static const uint8_t k_default_desktop[] = "WinSta0\\Default";

    if (r == (GENAPP_RESOURCE *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (r->process_id != 0u) {
        return ERROR_NOT_READY;
    }

    r->state = ClusterResourceFailed;
    r->checkpoint = 1u;

    /* Required properties per GenAppResourcePrivateProperties[] */
    if (!r->params.has_command_line || !r->params.has_current_directory) {
        r->last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    clen = str_len(r->params.command_line, GENAPP_MAX_CMDLINE);
    dlen = str_len(r->params.current_directory, GENAPP_MAX_PATH);
    if (!validate_cmdline_bytes(r->params.command_line, clen) ||
        !validate_path_bytes(r->params.current_directory, dlen)) {
        r->last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    if (r->params.use_network_name && !r->has_network_name_dep) {
        r->last_error = ERROR_DEPENDENCY_NOT_FOUND;
        return ERROR_DEPENDENCY_NOT_FOUND;
    }

    build_env_block(r);

    r->startup_flags = STARTF_USESHOWWINDOW;
    r->creation_flags = CREATE_UNICODE_ENVIRONMENT;
    zero_bytes(r->desktop, 32u);
    if (r->params.interact_with_desktop) {
        copy_cstr(r->desktop, 32u, k_default_desktop);
        r->show_window = SW_SHOW;
    } else {
        r->show_window = SW_HIDE;
    }

    expand_env_str(r->expanded_dir, GENAPP_MAX_PATH, r->params.current_directory, dlen);
    expand_env_str(r->expanded_cmd, GENAPP_MAX_CMDLINE, r->params.command_line, clen);

    r->process_id = g_next_pid++;
    r->online = 1u;
    r->state = ClusterResourceOnline;
    r->last_error = ERROR_SUCCESS;
    return ERROR_IO_PENDING;
}

/*
 * GenAppOffline() + GenAppOfflineWorker() from genapp.c.
 */
WASM_EXPORT uint32_t genapp_offline(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (r->process_id == 0u) {
        return ERROR_NOT_READY;
    }
    r->checkpoint = 1u;
    r->process_id = 0u;
    r->online = 0u;
    r->state = ClusterResourceOffline;
    r->last_error = ERROR_SUCCESS;
    return ERROR_IO_PENDING;
}

/*
 * GenAppTerminate() from genapp.c.
 */
WASM_EXPORT void genapp_terminate(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return;
    }
    r->process_id = 0u;
    r->online = 0u;
    r->state = ClusterResourceOffline;
}

/*
 * GenAppLooksAlive() / GenAppIsAlive() -> VerifyApp() in genapp.c.
 * In NT 5.1 genapp.c, VerifyApp() always returns TRUE.
 */
WASM_EXPORT uint32_t genapp_looks_alive(uint32_t resid) {
    (void)resid;
    return 1u;
}

WASM_EXPORT uint32_t genapp_is_alive(uint32_t resid) {
    (void)resid;
    return 1u;
}

WASM_EXPORT void genapp_close(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return;
    }
    zero_bytes((uint8_t *)r, (uint32_t)sizeof(GENAPP_RESOURCE));
}

/* State and output inspection getters */
WASM_EXPORT uint32_t genapp_get_state(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    return r ? r->state : ClusterResourceStateUnknown;
}

WASM_EXPORT uint32_t genapp_get_pid(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    return r ? r->process_id : 0u;
}

WASM_EXPORT uint32_t genapp_get_online(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    return r ? r->online : 0u;
}

WASM_EXPORT uint32_t genapp_get_show_window(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    return r ? r->show_window : 0u;
}

WASM_EXPORT uint32_t genapp_get_startup_flags(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    return r ? r->startup_flags : 0u;
}

WASM_EXPORT uint32_t genapp_get_creation_flags(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    return r ? r->creation_flags : 0u;
}

WASM_EXPORT uint32_t genapp_copy_desktop(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return 0u;
    }
    return copy_cstr(g_out_buf, GENAPP_IO_BUF_SIZE, r->desktop);
}

WASM_EXPORT uint32_t genapp_copy_expanded_dir(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return 0u;
    }
    return copy_cstr(g_out_buf, GENAPP_IO_BUF_SIZE, r->expanded_dir);
}

WASM_EXPORT uint32_t genapp_copy_expanded_cmd(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return 0u;
    }
    return copy_cstr(g_out_buf, GENAPP_IO_BUF_SIZE, r->expanded_cmd);
}

WASM_EXPORT uint32_t genapp_copy_env_block(uint32_t resid) {
    GENAPP_RESOURCE *r = find_resource(resid);
    if (r == (GENAPP_RESOURCE *)0) {
        return 0u;
    }
    copy_bytes(g_out_buf, r->env_block, r->env_block_len);
    return r->env_block_len;
}

/*
 * GenAppResourceControl() from genapp.c.
 * Input buffer is read from g_in_buf[0..in_size).
 * Output buffer is written to g_out_buf[0..out_size).
 */
WASM_EXPORT uint32_t genapp_resource_control(uint32_t resid, uint32_t control_code, uint32_t in_size, uint32_t out_size) {
    GENAPP_RESOURCE *r = find_resource(resid);
    uint32_t required = 0u;
    uint32_t status = ERROR_SUCCESS;

    if (r == (GENAPP_RESOURCE *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (in_size > GENAPP_IO_BUF_SIZE) {
        in_size = GENAPP_IO_BUF_SIZE;
    }
    if (out_size > GENAPP_IO_BUF_SIZE) {
        out_size = GENAPP_IO_BUF_SIZE;
    }

    g_last_bytes_returned = 0u;

    switch (control_code) {
    case CLUSCTL_RESOURCE_UNKNOWN:
        g_last_bytes_returned = 0u;
        status = ERROR_SUCCESS;
        break;

    case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS:
        status = serialize_property_formats(g_out_buf, out_size, &required);
        g_last_bytes_returned = required;
        break;

    case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES:
        status = serialize_enum_properties(g_out_buf, out_size, &required);
        g_last_bytes_returned = required;
        break;

    case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES:
        status = serialize_private_properties(r, g_out_buf, out_size, &required);
        g_last_bytes_returned = required;
        break;

    case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES: {
        GENAPP_PARAMS tmp;
        zero_bytes((uint8_t *)&tmp, (uint32_t)sizeof(GENAPP_PARAMS));
        status = validate_and_parse_proplist(r, g_in_buf, in_size, &tmp);
        break;
    }

    case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES: {
        GENAPP_PARAMS tmp;
        zero_bytes((uint8_t *)&tmp, (uint32_t)sizeof(GENAPP_PARAMS));
        status = validate_and_parse_proplist(r, g_in_buf, in_size, &tmp);
        if (status == ERROR_SUCCESS) {
            copy_bytes(r->params.command_line, tmp.command_line, GENAPP_MAX_CMDLINE);
            copy_bytes(r->params.current_directory, tmp.current_directory, GENAPP_MAX_PATH);
            r->params.use_network_name = tmp.use_network_name;
            r->params.interact_with_desktop = tmp.interact_with_desktop;
            r->params.has_command_line = tmp.has_command_line;
            r->params.has_current_directory = tmp.has_current_directory;
            status = r->online ? ERROR_RESOURCE_PROPERTIES_STORED : ERROR_SUCCESS;
        }
        break;
    }

    case CLUSCTL_RESOURCE_GET_LOADBAL_PROCESS_LIST:
        g_last_bytes_returned = 4u;
        if (out_size < 4u) {
            status = ERROR_MORE_DATA;
        } else {
            write_u32_le(g_out_buf, 0u, r->process_id);
            status = ERROR_SUCCESS;
        }
        break;

    default:
        status = ERROR_INVALID_FUNCTION;
        break;
    }

    r->last_error = status;
    return status;
}

/*
 * GenAppResourceTypeControl() from genapp.c.
 */
WASM_EXPORT uint32_t genapp_resource_type_control(uint32_t control_code, uint32_t out_size) {
    uint32_t required = 0u;
    uint32_t status = ERROR_SUCCESS;

    if (out_size > GENAPP_IO_BUF_SIZE) {
        out_size = GENAPP_IO_BUF_SIZE;
    }

    g_last_bytes_returned = 0u;

    switch (control_code) {
    case CLUSCTL_RESOURCE_TYPE_UNKNOWN:
        g_last_bytes_returned = 0u;
        status = ERROR_SUCCESS;
        break;

    case CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS:
        status = serialize_property_formats(g_out_buf, out_size, &required);
        g_last_bytes_returned = required;
        break;

    case CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES:
        status = serialize_enum_properties(g_out_buf, out_size, &required);
        g_last_bytes_returned = required;
        break;

    default:
        status = ERROR_INVALID_FUNCTION;
        break;
    }

    return status;
}
