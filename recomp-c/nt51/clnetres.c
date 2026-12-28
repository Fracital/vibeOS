/*
 * Standalone freestanding C -> WASM port of NT 5.1 Cluster Network Resources
 * DLL (clnetres.dll: DHCP Service and WINS Service resource types).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/cluster/resdll/clnetres/clnetres/clnetres.h
 *   base/cluster/resdll/clnetres/clnetres/clnetres.cpp
 *   base/cluster/resdll/clnetres/clnetres/dhcp.cpp
 *   base/cluster/resdll/clnetres/clnetres/wins.cpp
 *   public/sdk/inc/clusapi.h
 *   public/sdk/inc/resapi.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Resource type identifiers */
#define CLNETRES_TYPE_UNKNOWN           0u
#define CLNETRES_TYPE_DHCP              1u
#define CLNETRES_TYPE_WINS              2u

/* Resource names and service names (clnetres.h) */
#define DHCP_RESNAME_STR                "DHCP Service"
#define DHCP_SVCNAME_STR                "DHCPServer"
#define DHCP_SINGLE_INSTANCE_SEM_STR    "Cluster$DHCP$Semaphore"

#define WINS_RESNAME_STR                "WINS Service"
#define WINS_SVCNAME_STR                "WINS"
#define WINS_SINGLE_INSTANCE_SEM_STR    "Cluster$WINS$Semaphore"

#define RESOURCE_TYPE_IP_ADDRESS_STR    "IP Address"
#define RESOURCE_TYPE_NETWORK_NAME_STR  "Network Name"

/* Registry keys and value names (dhcp.cpp, wins.cpp) */
#define DHCP_PARAMS_REGKEY_STR          "System\\CurrentControlSet\\Services\\DHCPServer\\Parameters"
#define DHCP_CONFIG_REGKEY_STR          "Software\\Microsoft\\DHCPServer\\Configuration"
#define DHCP_BIND_REGVALUE_STR          "Bind"
#define DHCP_DATABASEPATH_REGVALUE_STR  "DatabasePath"
#define DHCP_LOGFILEPATH_REGVALUE_STR   "DhcpLogFilePath"
#define DHCP_BACKUPPATH_REGVALUE_STR    "BackupDatabasePath"
#define DHCP_CLUSRESNAME_REGVALUE_STR   "ClusterResourceName"

#define WINS_PARAMS_REGKEY_STR          "System\\CurrentControlSet\\Services\\WINS\\Parameters"
#define WINS_PARTNERS_REGKEY_STR        "System\\CurrentControlSet\\Services\\WINS\\Partners"
#define WINS_DATABASEPATH_REGVALUE_STR  "DbFileNm"
#define WINS_DATABASEPATH2_REGVALUE_STR "LogFilePath"
#define WINS_BACKUPPATH_REGVALUE_STR    "BackupDirPath"
#define WINS_CLUSRESNAME_REGVALUE_STR   "ClusterResourceName"
#define WINS_DATABASE_FILE_NAME_STR     "wins.mdb"

/* Private property names and defaults (dhcp.cpp, wins.cpp) */
#define PROP_NAME_DATABASEPATH_STR      "DatabasePath"
#define PROP_NAME_LOGFILEPATH_STR       "LogFilePath"
#define PROP_NAME_BACKUPPATH_STR        "BackupPath"

#define DHCP_DEFAULT_DATABASEPATH_STR   "%SystemRoot%\\system32\\dhcp\\"
#define DHCP_DEFAULT_BACKUPPATH_STR     "%SystemRoot%\\system32\\dhcp\\backup\\"

#define WINS_DEFAULT_DATABASEPATH_STR   "%SystemRoot%\\system32\\wins\\"
#define WINS_DEFAULT_BACKUPPATH_STR     "%SystemRoot%\\system32\\wins\\backup\\"

/* Property IDs for helper getters/setters */
#define CLNETRES_PROP_DATABASEPATH      1u
#define CLNETRES_PROP_LOGFILEPATH       2u
#define CLNETRES_PROP_BACKUPPATH        3u

/* Function table version (public/sdk/inc/resapi.h) */
#define CLRES_VERSION_V1_00             0x100u

/* IP expansion block size (dhcp.cpp: 2 new IP/SubnetMask entries) */
#define IP_BLOCK_SIZE                   4u
#define MAX_IP_BINDINGS                 16u

/* CLUSTER_RESOURCE_STATE (public/sdk/inc/clusapi.h) */
#define ClusterResourceStateUnknown     (-1)
#define ClusterResourceInherited        0
#define ClusterResourceInitializing     1
#define ClusterResourceOnline           2
#define ClusterResourceOffline          3
#define ClusterResourceFailed           4
#define ClusterResourcePending          128
#define ClusterResourceOnlinePending    129
#define ClusterResourceOfflinePending   130

/* CLUSTER_RESOURCE_CLASS (public/sdk/inc/clusapi.h) */
#define CLUS_RESCLASS_UNKNOWN           0u
#define CLUS_RESCLASS_STORAGE           1u

/* CLUSTER_PROPERTY_TYPE / FORMAT / SYNTAX (public/sdk/inc/clusapi.h) */
#define CLUSPROP_TYPE_ENDMARK           0u
#define CLUSPROP_TYPE_LIST_VALUE        1u
#define CLUSPROP_TYPE_RESCLASS          2u
#define CLUSPROP_TYPE_NAME              4u

#define CLUSPROP_FORMAT_UNKNOWN         0u
#define CLUSPROP_FORMAT_DWORD           2u
#define CLUSPROP_FORMAT_SZ              3u

#define CLUSPROP_SYNTAX_VALUE(t, f)     (((t) << 16) | (f))
#define CLUSPROP_SYNTAX_ENDMARK         CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_ENDMARK, CLUSPROP_FORMAT_UNKNOWN)
#define CLUSPROP_SYNTAX_NAME            CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_NAME, CLUSPROP_FORMAT_SZ)
#define CLUSPROP_SYNTAX_RESCLASS        CLUSPROP_SYNTAX_VALUE(CLUSPROP_TYPE_RESCLASS, CLUSPROP_FORMAT_DWORD)

/* Control code construction (public/sdk/inc/clusapi.h) */
#define CLUS_ACCESS_ANY                 0u
#define CLUS_ACCESS_READ                1u
#define CLUS_ACCESS_WRITE               2u
#define CLUS_NO_MODIFY                  0u
#define CLUS_MODIFY                     1u

#define CLUS_OBJECT_RESOURCE            1u
#define CLUS_OBJECT_RESOURCE_TYPE       2u

#define CLUSCTL_ACCESS_SHIFT            0u
#define CLUSCTL_FUNCTION_SHIFT          2u
#define CLCTL_INTERNAL_SHIFT            20u
#define CLCTL_MODIFY_SHIFT              22u
#define CLUSCTL_OBJECT_SHIFT            24u

#define CLCTL_INTERNAL_MASK             (1u << CLCTL_INTERNAL_SHIFT)

#define CLCTL_EXTERNAL_CODE(fn, acc, mod) \
    (((acc) << CLUSCTL_ACCESS_SHIFT) | ((fn) << CLUSCTL_FUNCTION_SHIFT) | ((mod) << CLCTL_MODIFY_SHIFT))
#define CLCTL_INTERNAL_CODE(fn, acc, mod) \
    (((acc) << CLUSCTL_ACCESS_SHIFT) | CLCTL_INTERNAL_MASK | ((fn) << CLUSCTL_FUNCTION_SHIFT) | ((mod) << CLCTL_MODIFY_SHIFT))

#define CLUSCTL_RESOURCE_CODE(fn)       ((CLUS_OBJECT_RESOURCE << CLUSCTL_OBJECT_SHIFT) | (fn))
#define CLUSCTL_RESOURCE_TYPE_CODE(fn)  ((CLUS_OBJECT_RESOURCE_TYPE << CLUSCTL_OBJECT_SHIFT) | (fn))

/* Resource control codes dispatched in dhcp.cpp / wins.cpp */
#define CLUSCTL_RESOURCE_UNKNOWN                            CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_CHARACTERISTICS                CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(1u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_CLASS_INFO                     CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(3u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES          CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(4u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES            CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(30u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES             CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(32u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES             CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(33u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES        CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(34u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS          CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(35u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_STORAGE_GET_DISK_INFO              CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(100u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_STORAGE_IS_PATH_VALID              CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(102u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_DELETE                             CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(1u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_INSTALL_NODE                       CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(2u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_EVICT_NODE                         CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(3u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_ADD_DEPENDENCY                     CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(4u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_REMOVE_DEPENDENCY                  CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(5u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_ADD_OWNER                          CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(6u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_REMOVE_OWNER                       CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(7u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_SET_NAME                           CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(9u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_CLUSTER_NAME_CHANGED               CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(10u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_CLUSTER_VERSION_CHANGED            CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(11u, CLUS_ACCESS_WRITE, CLUS_MODIFY))

/* Resource type control codes dispatched in dhcp.cpp / wins.cpp */
#define CLUSCTL_RESOURCE_TYPE_UNKNOWN                       CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_CHARACTERISTICS           CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(1u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_CLASS_INFO                CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(3u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES     CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(4u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES       CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(30u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(36u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_STORAGE_GET_AVAILABLE_DISKS   CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(101u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_INSTALL_NODE                  CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_INTERNAL_CODE(2u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_EVICT_NODE                    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_INTERNAL_CODE(3u, CLUS_ACCESS_WRITE, CLUS_MODIFY))

/* Win32 error codes returned by clnetres.cpp, dhcp.cpp, wins.cpp */
#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_FUNCTION          1u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_BAD_PATHNAME              161u
#define ERROR_ALREADY_EXISTS            183u
#define ERROR_MORE_DATA                 234u
#define ERROR_IO_PENDING                997u
#define ERROR_SERVICE_NOT_ACTIVE        1062u
#define ERROR_REVISION_MISMATCH         1306u
#define ERROR_CLUSTER_RESNAME_NOT_FOUND 5006u
#define ERROR_RESOURCE_NOT_FOUND        5007u

/* Log levels (resapi.h) */
#define LOG_INFORMATION                 0u
#define LOG_WARNING                     1u
#define LOG_ERROR                       2u
#define LOG_SEVERE                      3u
#define LOG_CRITICAL                    4u

/* Static buffer capacities */
#define IO_BUF_CAP                      1024u
#define PATH_BUF_CAP                    260u
#define NAME_BUF_CAP                    128u
#define MAX_RESOURCES                   4u
#define MAX_EVENTS                      32u

typedef struct _CLNETRES_IP_BINDING {
    uint32_t ip_addr;
    uint32_t subnet_mask;
} CLNETRES_IP_BINDING;

typedef struct _CLNETRES_EVENT {
    uint32_t level;
    uint32_t error_code;
    uint32_t msg_id;
    uint32_t res_type;
} CLNETRES_EVENT;

/* Mirrors DHCP_RESOURCE / WINS_RESOURCE from dhcp.cpp and wins.cpp */
typedef struct _CLNETRES_ENTRY {
    uint32_t resid;
    uint32_t in_use;
    uint32_t res_type;
    int32_t  state;
    uint32_t service_installed;
    uint32_t service_running;
    uint32_t service_pid;
    uint32_t dep_storage;
    uint32_t dep_ip_addr;
    uint32_t dep_net_name;
    uint32_t reg_checkpoints;
    uint32_t crypto_checkpoints;
    uint32_t name_len;
    uint32_t db_path_len;
    uint32_t log_path_len;
    uint32_t backup_path_len;
    uint32_t binding_count;
    uint8_t  name[NAME_BUF_CAP];
    uint8_t  db_path[PATH_BUF_CAP];
    uint8_t  log_path[PATH_BUF_CAP];
    uint8_t  backup_path[PATH_BUF_CAP];
    CLNETRES_IP_BINDING bindings[MAX_IP_BINDINGS];
} CLNETRES_ENTRY;

/* Static module state (no heap) */
static uint8_t g_input_buf[IO_BUF_CAP];
static uint8_t g_output_buf[IO_BUF_CAP];

static uint32_t g_initialized = 0u;
static uint32_t g_dhcp_sem_count = 0u;
static uint32_t g_wins_sem_count = 0u;
static uint32_t g_dhcp_single_resid = 0u;
static uint32_t g_wins_single_resid = 0u;
static uint32_t g_next_resid = 0x1001u;

static uint32_t g_last_error = ERROR_SUCCESS;
static uint32_t g_bytes_returned = 0u;
static uint32_t g_event_count = 0u;
static uint32_t g_event_write_idx = 0u;

static CLNETRES_ENTRY g_resources[MAX_RESOURCES];
static CLNETRES_EVENT g_events[MAX_EVENTS];

/* Freestanding byte utilities (avoid libc memcpy/memset calls) */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; ++i) {
        dst[i] = src[i];
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        ++n;
    }
    return n;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t eq_icase_n(const uint8_t *a, uint32_t alen, const char *b, uint32_t n) {
    uint32_t i;
    if (alen < n) {
        return 0u;
    }
    for (i = 0u; i < n; ++i) {
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t eq_icase_full(const uint8_t *a, uint32_t alen, const char *b) {
    uint32_t blen = cstr_len(b);
    if (alen != blen) {
        return 0u;
    }
    return eq_icase_n(a, alen, b, blen);
}

static void write_u32_le(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)(v & 0xFFu);
    dst[1] = (uint8_t)((v >> 8u) & 0xFFu);
    dst[2] = (uint8_t)((v >> 16u) & 0xFFu);
    dst[3] = (uint8_t)((v >> 24u) & 0xFFu);
}

static uint32_t append_cstr(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && pos < cap) {
        dst[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

static uint32_t append_cstr_nul(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    pos = append_cstr(dst, pos, cap, s);
    if (pos < cap) {
        dst[pos++] = 0u;
    }
    return pos;
}

static void log_event(uint32_t level, uint32_t error_code, uint32_t msg_id, uint32_t res_type) {
    CLNETRES_EVENT *ev = &g_events[g_event_write_idx];
    ev->level = level;
    ev->error_code = error_code;
    ev->msg_id = msg_id;
    ev->res_type = res_type;
    g_event_write_idx = (g_event_write_idx + 1u) % MAX_EVENTS;
    if (g_event_count < MAX_EVENTS) {
        ++g_event_count;
    }
}

static CLNETRES_ENTRY *find_resource(uint32_t resid) {
    uint32_t i;
    if (resid == 0u) {
        return (CLNETRES_ENTRY *)0;
    }
    for (i = 0u; i < MAX_RESOURCES; ++i) {
        if (g_resources[i].in_use != 0u && g_resources[i].resid == resid) {
            return &g_resources[i];
        }
    }
    return (CLNETRES_ENTRY *)0;
}

static uint32_t is_alpha(uint8_t c) {
    uint8_t lo = ascii_lower(c);
    return (lo >= (uint8_t)'a' && lo <= (uint8_t)'z') ? 1u : 0u;
}

/*
 * Mirrors ResUtilIsPathValid plus the explicit %SystemRoot% rejection in
 * DhcpValidateParameters (dhcp.cpp) and WinsValidateParameters (wins.cpp).
 */
static uint32_t validate_path_bytes(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t start = 0u;

    if (len == 0u || buf[0] == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    if (eq_icase_n(buf, len, "%SystemRoot%", 12u)) {
        return ERROR_BAD_PATHNAME;
    }

    if (len >= 3u && is_alpha(buf[0]) && buf[1] == (uint8_t)':' &&
        (buf[2] == (uint8_t)'\\' || buf[2] == (uint8_t)'/')) {
        start = 3u;
    } else if (len >= 3u && buf[0] == (uint8_t)'\\' && buf[1] == (uint8_t)'\\' &&
               buf[2] != (uint8_t)'\\' && buf[2] != 0u) {
        start = 2u;
    } else {
        return ERROR_BAD_PATHNAME;
    }

    for (i = start; i < len; ++i) {
        uint8_t c = buf[i];
        if (c < 0x20u || c == (uint8_t)'<' || c == (uint8_t)'>' ||
            c == (uint8_t)'"' || c == (uint8_t)'|' || c == (uint8_t)'?' ||
            c == (uint8_t)'*' || c == (uint8_t)':') {
            return ERROR_BAD_PATHNAME;
        }
    }

    return ERROR_SUCCESS;
}

/*
 * Writes exact CLUSPROP dependency layout from DhcpGetRequiredDependencies
 * (dhcp.cpp) and WinsGetRequiredDependencies (wins.cpp):
 *   CLUSPROP_RESOURCE_CLASS (CLUS_RESCLASS_STORAGE)
 *   CLUSPROP_SZ ("IP Address", UTF-16LE)
 *   CLUSPROP_SZ ("Network Name", UTF-16LE)
 *   CLUSPROP_ENDMARK
 */
static uint32_t write_utf16le_padded(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t len = cstr_len(s);
    uint32_t bytes = (len + 1u) * 2u;
    uint32_t aligned = (bytes + 3u) & ~3u;
    uint32_t i;

    if (pos + 8u + aligned > cap) {
        return 0u;
    }
    write_u32_le(dst + pos, CLUSPROP_SYNTAX_NAME);
    write_u32_le(dst + pos + 4u, bytes);
    pos += 8u;
    for (i = 0u; i < len; ++i) {
        dst[pos + i * 2u] = (uint8_t)s[i];
        dst[pos + i * 2u + 1u] = 0u;
    }
    dst[pos + len * 2u] = 0u;
    dst[pos + len * 2u + 1u] = 0u;
    for (i = bytes; i < aligned; ++i) {
        dst[pos + i] = 0u;
    }
    return pos + aligned;
}

static uint32_t required_deps_size(void) {
    uint32_t ip_bytes = (cstr_len(RESOURCE_TYPE_IP_ADDRESS_STR) + 1u) * 2u;
    uint32_t ip_aligned = (ip_bytes + 3u) & ~3u;
    uint32_t nn_bytes = (cstr_len(RESOURCE_TYPE_NETWORK_NAME_STR) + 1u) * 2u;
    uint32_t nn_aligned = (nn_bytes + 3u) & ~3u;
    /* rcStorage (12) + ipaddrEntry (8 + ip_aligned) + netnameEntry (8 + nn_aligned) + endmark (4) */
    return 12u + 8u + ip_aligned + 8u + nn_aligned + 4u;
}

static uint32_t build_required_dependencies(uint32_t out_cap) {
    uint32_t need = required_deps_size();
    uint32_t pos = 0u;

    g_bytes_returned = need;
    if (out_cap > IO_BUF_CAP) {
        out_cap = IO_BUF_CAP;
    }
    if (out_cap < need) {
        return ERROR_MORE_DATA;
    }

    zero_bytes(g_output_buf, need);

    /* Storage class dependency */
    write_u32_le(g_output_buf + pos, CLUSPROP_SYNTAX_RESCLASS);
    write_u32_le(g_output_buf + pos + 4u, 4u);
    write_u32_le(g_output_buf + pos + 8u, CLUS_RESCLASS_STORAGE);
    pos += 12u;

    /* IP Address dependency */
    pos = write_utf16le_padded(g_output_buf, pos, out_cap, RESOURCE_TYPE_IP_ADDRESS_STR);
    if (pos == 0u) {
        return ERROR_MORE_DATA;
    }

    /* Network Name dependency */
    pos = write_utf16le_padded(g_output_buf, pos, out_cap, RESOURCE_TYPE_NETWORK_NAME_STR);
    if (pos == 0u) {
        return ERROR_MORE_DATA;
    }

    /* Endmark */
    write_u32_le(g_output_buf + pos, CLUSPROP_SYNTAX_ENDMARK);
    return ERROR_SUCCESS;
}

static uint32_t enum_private_properties(uint32_t res_type, uint32_t out_cap) {
    uint32_t pos = 0u;
    uint32_t need = 0u;

    if (out_cap > IO_BUF_CAP) {
        out_cap = IO_BUF_CAP;
    }

    need += cstr_len(PROP_NAME_DATABASEPATH_STR) + 1u;
    if (res_type == CLNETRES_TYPE_DHCP) {
        need += cstr_len(PROP_NAME_LOGFILEPATH_STR) + 1u;
    }
    need += cstr_len(PROP_NAME_BACKUPPATH_STR) + 1u;
    need += 1u; /* MULTI_SZ terminating NUL */

    g_bytes_returned = need;
    if (out_cap < need) {
        return ERROR_MORE_DATA;
    }

    pos = append_cstr_nul(g_output_buf, pos, out_cap, PROP_NAME_DATABASEPATH_STR);
    if (res_type == CLNETRES_TYPE_DHCP) {
        pos = append_cstr_nul(g_output_buf, pos, out_cap, PROP_NAME_LOGFILEPATH_STR);
    }
    pos = append_cstr_nul(g_output_buf, pos, out_cap, PROP_NAME_BACKUPPATH_STR);
    g_output_buf[pos++] = 0u;
    return ERROR_SUCCESS;
}

static uint32_t get_private_property_fmts(uint32_t res_type, uint32_t out_cap) {
    uint32_t prop_count = (res_type == CLNETRES_TYPE_DHCP) ? 3u : 2u;
    uint32_t need = prop_count * 4u;
    uint32_t i;

    if (out_cap > IO_BUF_CAP) {
        out_cap = IO_BUF_CAP;
    }
    g_bytes_returned = need;
    if (out_cap < need) {
        return ERROR_MORE_DATA;
    }

    for (i = 0u; i < prop_count; ++i) {
        write_u32_le(g_output_buf + i * 4u, CLUSPROP_FORMAT_SZ);
    }
    return ERROR_SUCCESS;
}

static uint32_t get_private_properties(const CLNETRES_ENTRY *res, uint32_t out_cap) {
    uint32_t pos = 0u;
    uint32_t need;

    if (out_cap > IO_BUF_CAP) {
        out_cap = IO_BUF_CAP;
    }
    need = cstr_len(PROP_NAME_DATABASEPATH_STR) + 1u + res->db_path_len + 1u;
    if (res->res_type == CLNETRES_TYPE_DHCP) {
        need += cstr_len(PROP_NAME_LOGFILEPATH_STR) + 1u + res->log_path_len + 1u;
    }
    need += cstr_len(PROP_NAME_BACKUPPATH_STR) + 1u + res->backup_path_len + 1u;
    need += 1u;

    g_bytes_returned = need;
    if (out_cap < need) {
        return ERROR_MORE_DATA;
    }

    pos = append_cstr(g_output_buf, pos, out_cap, PROP_NAME_DATABASEPATH_STR);
    g_output_buf[pos++] = (uint8_t)'=';
    copy_bytes(g_output_buf + pos, res->db_path, res->db_path_len);
    pos += res->db_path_len;
    g_output_buf[pos++] = 0u;

    if (res->res_type == CLNETRES_TYPE_DHCP) {
        pos = append_cstr(g_output_buf, pos, out_cap, PROP_NAME_LOGFILEPATH_STR);
        g_output_buf[pos++] = (uint8_t)'=';
        copy_bytes(g_output_buf + pos, res->log_path, res->log_path_len);
        pos += res->log_path_len;
        g_output_buf[pos++] = 0u;
    }

    pos = append_cstr(g_output_buf, pos, out_cap, PROP_NAME_BACKUPPATH_STR);
    g_output_buf[pos++] = (uint8_t)'=';
    copy_bytes(g_output_buf + pos, res->backup_path, res->backup_path_len);
    pos += res->backup_path_len;
    g_output_buf[pos++] = 0u;
    g_output_buf[pos++] = 0u;

    return ERROR_SUCCESS;
}

static uint32_t validate_entry_parameters(const CLNETRES_ENTRY *res) {
    uint32_t status;

    /* ResUtilVerifyResourceService allows ERROR_SUCCESS or ERROR_SERVICE_NOT_ACTIVE */
    if (res->service_installed == 0u) {
        log_event(LOG_ERROR, ERROR_CLUSTER_RESNAME_NOT_FOUND, 1001u, res->res_type);
        return ERROR_CLUSTER_RESNAME_NOT_FOUND;
    }

    status = validate_path_bytes(res->db_path, res->db_path_len);
    if (status != ERROR_SUCCESS) {
        log_event(LOG_ERROR, status, 1002u, res->res_type);
        return status;
    }

    if (res->res_type == CLNETRES_TYPE_DHCP) {
        status = validate_path_bytes(res->log_path, res->log_path_len);
        if (status != ERROR_SUCCESS) {
            log_event(LOG_ERROR, status, 1003u, res->res_type);
            return status;
        }
    }

    status = validate_path_bytes(res->backup_path, res->backup_path_len);
    if (status != ERROR_SUCCESS) {
        log_event(LOG_ERROR, status, 1004u, res->res_type);
        return status;
    }

    return ERROR_SUCCESS;
}

/* Parse "Key=Value\n" pairs from g_input_buf[0..in_len] */
static uint32_t apply_or_validate_kv_props(CLNETRES_ENTRY *res, uint32_t in_len, uint32_t apply) {
    uint32_t pos = 0u;
    uint32_t status = ERROR_SUCCESS;
    uint32_t saw_any = 0u;

    if (in_len > IO_BUF_CAP) {
        in_len = IO_BUF_CAP;
    }

    while (pos < in_len) {
        uint32_t key_start = pos;
        uint32_t eq_pos;
        uint32_t val_start;
        uint32_t val_end;
        uint32_t key_len;
        uint32_t val_len;

        while (pos < in_len && (g_input_buf[pos] == (uint8_t)'\n' ||
                                g_input_buf[pos] == (uint8_t)'\r' ||
                                g_input_buf[pos] == 0u)) {
            ++pos;
        }
        if (pos >= in_len) {
            break;
        }
        key_start = pos;
        while (pos < in_len && g_input_buf[pos] != (uint8_t)'=' &&
               g_input_buf[pos] != (uint8_t)'\n' && g_input_buf[pos] != 0u) {
            ++pos;
        }
        if (pos >= in_len || g_input_buf[pos] != (uint8_t)'=') {
            return ERROR_INVALID_PARAMETER;
        }
        eq_pos = pos;
        key_len = eq_pos - key_start;
        ++pos;
        val_start = pos;
        while (pos < in_len && g_input_buf[pos] != (uint8_t)'\n' &&
               g_input_buf[pos] != (uint8_t)'\r' && g_input_buf[pos] != 0u) {
            ++pos;
        }
        val_end = pos;
        val_len = val_end - val_start;
        if (val_len >= PATH_BUF_CAP) {
            return ERROR_BAD_PATHNAME;
        }
        saw_any = 1u;

        status = validate_path_bytes(g_input_buf + val_start, val_len);
        if (status != ERROR_SUCCESS) {
            return status;
        }

        if (eq_icase_full(g_input_buf + key_start, key_len, PROP_NAME_DATABASEPATH_STR)) {
            if (apply != 0u) {
                copy_bytes(res->db_path, g_input_buf + val_start, val_len);
                res->db_path[val_len] = 0u;
                res->db_path_len = val_len;
            }
        } else if (res->res_type == CLNETRES_TYPE_DHCP &&
                   eq_icase_full(g_input_buf + key_start, key_len, PROP_NAME_LOGFILEPATH_STR)) {
            if (apply != 0u) {
                copy_bytes(res->log_path, g_input_buf + val_start, val_len);
                res->log_path[val_len] = 0u;
                res->log_path_len = val_len;
            }
        } else if (eq_icase_full(g_input_buf + key_start, key_len, PROP_NAME_BACKUPPATH_STR)) {
            if (apply != 0u) {
                copy_bytes(res->backup_path, g_input_buf + val_start, val_len);
                res->backup_path[val_len] = 0u;
                res->backup_path_len = val_len;
            }
        } else {
            return ERROR_INVALID_PARAMETER;
        }
    }

    if (saw_any == 0u) {
        return validate_entry_parameters(res);
    }
    return ERROR_SUCCESS;
}

/* ---------------- Exported WASM API ---------------- */

WASM_EXPORT uint8_t *clnetres_get_input_buf(void) {
    return g_input_buf;
}

WASM_EXPORT uint8_t *clnetres_get_output_buf(void) {
    return g_output_buf;
}

WASM_EXPORT uint32_t clnetres_get_buf_cap(void) {
    return IO_BUF_CAP;
}

WASM_EXPORT uint32_t clnetres_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t clnetres_get_bytes_returned(void) {
    return g_bytes_returned;
}

WASM_EXPORT uint32_t clnetres_get_event_count(void) {
    return g_event_count;
}

WASM_EXPORT uint32_t clnetres_get_event(uint32_t idx) {
    if (idx >= g_event_count) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    write_u32_le(g_output_buf, g_events[idx].level);
    write_u32_le(g_output_buf + 4u, g_events[idx].error_code);
    write_u32_le(g_output_buf + 8u, g_events[idx].msg_id);
    write_u32_le(g_output_buf + 12u, g_events[idx].res_type);
    g_bytes_returned = 16u;
    g_last_error = ERROR_SUCCESS;
    return 16u;
}

/* DllMain(DLL_PROCESS_ATTACH) -> DhcpDllMain + WinsDllMain (clnetres.cpp) */
WASM_EXPORT uint32_t clnetres_init(void) {
    uint32_t i;
    zero_bytes((uint8_t *)g_resources, sizeof(g_resources));
    zero_bytes((uint8_t *)g_events, sizeof(g_events));
    zero_bytes(g_input_buf, IO_BUF_CAP);
    zero_bytes(g_output_buf, IO_BUF_CAP);

    for (i = 0u; i < MAX_RESOURCES; ++i) {
        g_resources[i].state = ClusterResourceStateUnknown;
    }

    g_dhcp_sem_count = 1u;
    g_wins_sem_count = 1u;
    g_dhcp_single_resid = 0u;
    g_wins_single_resid = 0u;
    g_next_resid = 0x1001u;
    g_last_error = ERROR_SUCCESS;
    g_bytes_returned = 0u;
    g_event_count = 0u;
    g_event_write_idx = 0u;
    g_initialized = 1u;
    return 1u;
}

/* DllMain(DLL_PROCESS_DETACH) */
WASM_EXPORT void clnetres_cleanup(void) {
    g_dhcp_sem_count = 0u;
    g_wins_sem_count = 0u;
    g_dhcp_single_resid = 0u;
    g_wins_single_resid = 0u;
    g_initialized = 0u;
}

/*
 * Startup() -> DhcpStartup / WinsStartup (clnetres.cpp, dhcp.cpp, wins.cpp).
 * Reads resource type name from g_input_buf[0..type_len].
 * Writes function table id (1=g_DhcpFunctionTable, 2=g_WinsFunctionTable)
 * and CLRES_VERSION_V1_00 to g_output_buf on success.
 */
WASM_EXPORT uint32_t clnetres_startup(uint32_t type_len, uint32_t min_ver, uint32_t max_ver) {
    uint32_t res_type = CLNETRES_TYPE_UNKNOWN;

    if (g_initialized == 0u) {
        clnetres_init();
    }
    if (type_len > IO_BUF_CAP) {
        type_len = IO_BUF_CAP;
    }

    if (eq_icase_full(g_input_buf, type_len, DHCP_RESNAME_STR)) {
        res_type = CLNETRES_TYPE_DHCP;
    } else if (eq_icase_full(g_input_buf, type_len, WINS_RESNAME_STR)) {
        res_type = CLNETRES_TYPE_WINS;
    } else {
        g_last_error = ERROR_CLUSTER_RESNAME_NOT_FOUND;
        return ERROR_CLUSTER_RESNAME_NOT_FOUND;
    }

    if (min_ver > CLRES_VERSION_V1_00 || max_ver < CLRES_VERSION_V1_00) {
        g_last_error = ERROR_REVISION_MISMATCH;
        return ERROR_REVISION_MISMATCH;
    }

    write_u32_le(g_output_buf, res_type);
    write_u32_le(g_output_buf + 4u, CLRES_VERSION_V1_00);
    g_bytes_returned = 8u;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * DhcpOpen / WinsOpen (dhcp.cpp, wins.cpp).
 * Enforces single-instance semaphore per resource type.
 */
WASM_EXPORT uint32_t clnetres_open(uint32_t res_type, uint32_t name_len) {
    uint32_t i;
    CLNETRES_ENTRY *slot = (CLNETRES_ENTRY *)0;

    if (g_initialized == 0u) {
        clnetres_init();
    }
    if (res_type != CLNETRES_TYPE_DHCP && res_type != CLNETRES_TYPE_WINS) {
        g_last_error = ERROR_CLUSTER_RESNAME_NOT_FOUND;
        return 0u;
    }
    if (name_len == 0u || name_len >= NAME_BUF_CAP) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }

    if (res_type == CLNETRES_TYPE_DHCP) {
        if (g_dhcp_sem_count == 0u || g_dhcp_single_resid != 0u) {
            log_event(LOG_ERROR, ERROR_ALREADY_EXISTS, 1010u, res_type);
            g_last_error = ERROR_ALREADY_EXISTS;
            return 0u;
        }
    } else {
        if (g_wins_sem_count == 0u || g_wins_single_resid != 0u) {
            log_event(LOG_ERROR, ERROR_ALREADY_EXISTS, 1011u, res_type);
            g_last_error = ERROR_ALREADY_EXISTS;
            return 0u;
        }
    }

    for (i = 0u; i < MAX_RESOURCES; ++i) {
        if (g_resources[i].in_use == 0u) {
            slot = &g_resources[i];
            break;
        }
    }
    if (slot == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_MORE_DATA;
        return 0u;
    }

    zero_bytes((uint8_t *)slot, sizeof(CLNETRES_ENTRY));
    slot->resid = g_next_resid++;
    slot->in_use = 1u;
    slot->res_type = res_type;
    slot->state = ClusterResourceOffline;
    slot->service_installed = 1u;
    slot->service_running = 0u;
    slot->reg_checkpoints = 2u; /* g_pszRegKeysDhcp / g_pszRegKeysWins */
    slot->crypto_checkpoints = 0u;

    copy_bytes(slot->name, g_input_buf, name_len);
    slot->name[name_len] = 0u;
    slot->name_len = name_len;

    if (res_type == CLNETRES_TYPE_DHCP) {
        uint32_t dlen = cstr_len(DHCP_DEFAULT_DATABASEPATH_STR);
        uint32_t blen = cstr_len(DHCP_DEFAULT_BACKUPPATH_STR);
        copy_bytes(slot->db_path, (const uint8_t *)DHCP_DEFAULT_DATABASEPATH_STR, dlen);
        slot->db_path_len = dlen;
        copy_bytes(slot->backup_path, (const uint8_t *)DHCP_DEFAULT_BACKUPPATH_STR, blen);
        slot->backup_path_len = blen;
        slot->log_path_len = 0u;
        g_dhcp_sem_count = 0u;
        g_dhcp_single_resid = slot->resid;
    } else {
        uint32_t dlen = cstr_len(WINS_DEFAULT_DATABASEPATH_STR);
        uint32_t blen = cstr_len(WINS_DEFAULT_BACKUPPATH_STR);
        copy_bytes(slot->db_path, (const uint8_t *)WINS_DEFAULT_DATABASEPATH_STR, dlen);
        slot->db_path_len = dlen;
        copy_bytes(slot->backup_path, (const uint8_t *)WINS_DEFAULT_BACKUPPATH_STR, blen);
        slot->backup_path_len = blen;
        g_wins_sem_count = 0u;
        g_wins_single_resid = slot->resid;
    }

    g_last_error = ERROR_SUCCESS;
    return slot->resid;
}

WASM_EXPORT uint32_t clnetres_close(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (res->res_type == CLNETRES_TYPE_DHCP) {
        g_dhcp_sem_count = 1u;
        g_dhcp_single_resid = 0u;
    } else {
        g_wins_sem_count = 1u;
        g_wins_single_resid = 0u;
    }
    zero_bytes((uint8_t *)res, sizeof(CLNETRES_ENTRY));
    res->state = ClusterResourceStateUnknown;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clnetres_set_service_status(uint32_t resid, uint32_t installed, uint32_t running, uint32_t pid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->service_installed = (installed != 0u) ? 1u : 0u;
    res->service_running = (running != 0u) ? 1u : 0u;
    res->service_pid = pid;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clnetres_set_dependencies(uint32_t resid, uint32_t has_storage, uint32_t has_ip, uint32_t has_netname) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->dep_storage = (has_storage != 0u) ? 1u : 0u;
    res->dep_ip_addr = (has_ip != 0u) ? 1u : 0u;
    res->dep_net_name = (has_netname != 0u) ? 1u : 0u;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clnetres_set_property(uint32_t resid, uint32_t prop_id, uint32_t val_len) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (val_len >= PATH_BUF_CAP) {
        g_last_error = ERROR_BAD_PATHNAME;
        return ERROR_BAD_PATHNAME;
    }
    if (prop_id == CLNETRES_PROP_DATABASEPATH) {
        copy_bytes(res->db_path, g_input_buf, val_len);
        res->db_path[val_len] = 0u;
        res->db_path_len = val_len;
    } else if (prop_id == CLNETRES_PROP_LOGFILEPATH && res->res_type == CLNETRES_TYPE_DHCP) {
        copy_bytes(res->log_path, g_input_buf, val_len);
        res->log_path[val_len] = 0u;
        res->log_path_len = val_len;
    } else if (prop_id == CLNETRES_PROP_BACKUPPATH) {
        copy_bytes(res->backup_path, g_input_buf, val_len);
        res->backup_path[val_len] = 0u;
        res->backup_path_len = val_len;
    } else {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clnetres_get_property(uint32_t resid, uint32_t prop_id) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    if (prop_id == CLNETRES_PROP_DATABASEPATH) {
        copy_bytes(g_output_buf, res->db_path, res->db_path_len);
        g_bytes_returned = res->db_path_len;
    } else if (prop_id == CLNETRES_PROP_LOGFILEPATH && res->res_type == CLNETRES_TYPE_DHCP) {
        copy_bytes(g_output_buf, res->log_path, res->log_path_len);
        g_bytes_returned = res->log_path_len;
    } else if (prop_id == CLNETRES_PROP_BACKUPPATH) {
        copy_bytes(g_output_buf, res->backup_path, res->backup_path_len);
        g_bytes_returned = res->backup_path_len;
    } else {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return g_bytes_returned;
}

WASM_EXPORT uint32_t clnetres_validate_path(uint32_t path_len) {
    uint32_t status;
    if (path_len > IO_BUF_CAP) {
        path_len = IO_BUF_CAP;
    }
    status = validate_path_bytes(g_input_buf, path_len);
    g_last_error = status;
    return status;
}

WASM_EXPORT uint32_t clnetres_validate_parameters(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    uint32_t status;
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    status = validate_entry_parameters(res);
    g_last_error = status;
    return status;
}

WASM_EXPORT uint32_t clnetres_get_required_dependencies(uint32_t out_cap) {
    uint32_t status = build_required_dependencies(out_cap);
    g_last_error = status;
    return status;
}

WASM_EXPORT uint32_t clnetres_add_ip_binding(uint32_t resid, uint32_t ip_addr, uint32_t subnet_mask) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (res->res_type != CLNETRES_TYPE_DHCP) {
        g_last_error = ERROR_INVALID_FUNCTION;
        return ERROR_INVALID_FUNCTION;
    }
    if (ip_addr == 0u || subnet_mask == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (res->binding_count >= MAX_IP_BINDINGS) {
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }
    res->bindings[res->binding_count].ip_addr = ip_addr;
    res->bindings[res->binding_count].subnet_mask = subnet_mask;
    ++res->binding_count;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clnetres_get_binding_count(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    g_last_error = ERROR_SUCCESS;
    return res->binding_count;
}

WASM_EXPORT uint32_t clnetres_online(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    uint32_t status;

    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    res->state = ClusterResourceOnlinePending;

    status = validate_entry_parameters(res);
    if (status != ERROR_SUCCESS) {
        res->state = ClusterResourceFailed;
        g_last_error = status;
        return status;
    }

    if (res->dep_storage == 0u || res->dep_ip_addr == 0u || res->dep_net_name == 0u) {
        log_event(LOG_ERROR, ERROR_INVALID_PARAMETER, 1020u, res->res_type);
        res->state = ClusterResourceFailed;
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    res->service_running = 1u;
    if (res->service_pid == 0u) {
        res->service_pid = (res->res_type == CLNETRES_TYPE_DHCP) ? 420u : 460u;
    }
    res->state = ClusterResourceOnline;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clnetres_offline(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->state = ClusterResourceOfflinePending;
    res->service_running = 0u;
    res->state = ClusterResourceOffline;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clnetres_terminate(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res->service_running = 0u;
    res->service_pid = 0u;
    res->state = ClusterResourceOffline;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* DhcpLooksAlive / WinsLooksAlive -> CheckIsAlive(..., FALSE) */
WASM_EXPORT uint32_t clnetres_looks_alive(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    if (res->state != ClusterResourceOnline || res->service_running == 0u) {
        log_event(LOG_ERROR, ERROR_SERVICE_NOT_ACTIVE, 1030u, res->res_type);
        return 0u;
    }
    return 1u;
}

/* DhcpIsAlive / WinsIsAlive -> CheckIsAlive(..., TRUE) */
WASM_EXPORT uint32_t clnetres_is_alive(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    if (res->state != ClusterResourceOnline || res->service_running == 0u) {
        log_event(LOG_ERROR, ERROR_SERVICE_NOT_ACTIVE, 1031u, res->res_type);
        return 0u;
    }
    if (res->dep_storage == 0u || res->dep_ip_addr == 0u || res->dep_net_name == 0u) {
        return 0u;
    }
    if (validate_entry_parameters(res) != ERROR_SUCCESS) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT int32_t clnetres_get_state(uint32_t resid) {
    CLNETRES_ENTRY *res = find_resource(resid);
    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ClusterResourceStateUnknown;
    }
    g_last_error = ERROR_SUCCESS;
    return res->state;
}

/* DhcpResourceControl / WinsResourceControl (dhcp.cpp:2701, wins.cpp:2007) */
WASM_EXPORT uint32_t clnetres_resource_control(uint32_t resid, uint32_t ctrl_code, uint32_t in_len, uint32_t out_cap) {
    CLNETRES_ENTRY *res = find_resource(resid);
    uint32_t status;

    if (res == (CLNETRES_ENTRY *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    switch (ctrl_code) {
        case CLUSCTL_RESOURCE_UNKNOWN:
            g_bytes_returned = 0u;
            status = ERROR_SUCCESS;
            break;

        case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS:
            status = get_private_property_fmts(res->res_type, out_cap);
            break;

        case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES:
            status = enum_private_properties(res->res_type, out_cap);
            break;

        case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES:
            status = get_private_properties(res, out_cap);
            break;

        case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES:
            status = apply_or_validate_kv_props(res, in_len, 0u);
            break;

        case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES:
            status = apply_or_validate_kv_props(res, in_len, 1u);
            break;

        case CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES:
            status = build_required_dependencies(out_cap);
            break;

        case CLUSCTL_RESOURCE_DELETE:
            status = clnetres_close(resid);
            break;

        case CLUSCTL_RESOURCE_SET_NAME:
            if (in_len == 0u || in_len >= NAME_BUF_CAP) {
                status = ERROR_INVALID_PARAMETER;
            } else {
                copy_bytes(res->name, g_input_buf, in_len);
                res->name[in_len] = 0u;
                res->name_len = in_len;
                status = ERROR_SUCCESS;
            }
            break;

        case CLUSCTL_RESOURCE_GET_CHARACTERISTICS:
        case CLUSCTL_RESOURCE_GET_CLASS_INFO:
        case CLUSCTL_RESOURCE_STORAGE_GET_DISK_INFO:
        case CLUSCTL_RESOURCE_STORAGE_IS_PATH_VALID:
        case CLUSCTL_RESOURCE_INSTALL_NODE:
        case CLUSCTL_RESOURCE_EVICT_NODE:
        case CLUSCTL_RESOURCE_ADD_DEPENDENCY:
        case CLUSCTL_RESOURCE_REMOVE_DEPENDENCY:
        case CLUSCTL_RESOURCE_ADD_OWNER:
        case CLUSCTL_RESOURCE_REMOVE_OWNER:
        case CLUSCTL_RESOURCE_CLUSTER_NAME_CHANGED:
        case CLUSCTL_RESOURCE_CLUSTER_VERSION_CHANGED:
        default:
            status = ERROR_INVALID_FUNCTION;
            break;
    }

    g_last_error = status;
    return status;
}

/* DhcpResourceTypeControl / WinsResourceTypeControl (dhcp.cpp:2894, wins.cpp:2200) */
WASM_EXPORT uint32_t clnetres_resource_type_control(uint32_t res_type, uint32_t ctrl_code, uint32_t out_cap) {
    uint32_t status;

    if (res_type != CLNETRES_TYPE_DHCP && res_type != CLNETRES_TYPE_WINS) {
        g_last_error = ERROR_CLUSTER_RESNAME_NOT_FOUND;
        return ERROR_CLUSTER_RESNAME_NOT_FOUND;
    }

    switch (ctrl_code) {
        case CLUSCTL_RESOURCE_TYPE_UNKNOWN:
            g_bytes_returned = 0u;
            status = ERROR_SUCCESS;
            break;

        case CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS:
            status = get_private_property_fmts(res_type, out_cap);
            break;

        case CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES:
            status = enum_private_properties(res_type, out_cap);
            break;

        case CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES:
            status = build_required_dependencies(out_cap);
            break;

        case CLUSCTL_RESOURCE_TYPE_GET_CHARACTERISTICS:
        case CLUSCTL_RESOURCE_TYPE_GET_CLASS_INFO:
        case CLUSCTL_RESOURCE_TYPE_STORAGE_GET_AVAILABLE_DISKS:
        case CLUSCTL_RESOURCE_TYPE_INSTALL_NODE:
        case CLUSCTL_RESOURCE_TYPE_EVICT_NODE:
        default:
            status = ERROR_INVALID_FUNCTION;
            break;
    }

    g_last_error = status;
    return status;
}

/* Returns registry checkpoint keys (g_pszRegKeysDhcp / g_pszRegKeysWins) */
WASM_EXPORT uint32_t clnetres_get_reg_checkpoints(uint32_t res_type) {
    uint32_t pos = 0u;
    if (res_type == CLNETRES_TYPE_DHCP) {
        pos = append_cstr(g_output_buf, pos, IO_BUF_CAP, DHCP_PARAMS_REGKEY_STR);
        if (pos < IO_BUF_CAP) g_output_buf[pos++] = (uint8_t)'\n';
        pos = append_cstr(g_output_buf, pos, IO_BUF_CAP, DHCP_CONFIG_REGKEY_STR);
    } else if (res_type == CLNETRES_TYPE_WINS) {
        pos = append_cstr(g_output_buf, pos, IO_BUF_CAP, WINS_PARAMS_REGKEY_STR);
        if (pos < IO_BUF_CAP) g_output_buf[pos++] = (uint8_t)'\n';
        pos = append_cstr(g_output_buf, pos, IO_BUF_CAP, WINS_PARTNERS_REGKEY_STR);
    } else {
        g_last_error = ERROR_CLUSTER_RESNAME_NOT_FOUND;
        return 0u;
    }
    g_bytes_returned = pos;
    g_last_error = ERROR_SUCCESS;
    return pos;
}

/* Helper accessors for exact NT 5.1 control code constants */
WASM_EXPORT uint32_t clnetres_ctl_code_const(uint32_t id) {
    switch (id) {
        case 0u: return CLUSCTL_RESOURCE_UNKNOWN;
        case 1u: return CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES;
        case 2u: return CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES;
        case 3u: return CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES;
        case 4u: return CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES;
        case 5u: return CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES;
        case 6u: return CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS;
        case 7u: return CLUSCTL_RESOURCE_DELETE;
        case 8u: return CLUSCTL_RESOURCE_SET_NAME;
        case 9u: return CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES;
        case 10u: return CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS;
        case 11u: return CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES;
        default: return 0u;
    }
}
