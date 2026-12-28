/*
 * Standalone freestanding C port of the NT 5.1 Cluster Print Spooler Resource DLL (splsvc).
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/cluster/resdll/spooler/splsvc/splsvc.hxx
 *   - base/cluster/resdll/spooler/splsvc/splsvc.cxx
 *   - base/cluster/resdll/spooler/splsvc/spooler.hxx
 *   - base/cluster/resdll/spooler/splsvc/spooler.cxx
 *   - base/cluster/resdll/spooler/splsvc/clusinfo.hxx
 *   - base/cluster/resdll/spooler/splsvc/clusinfo.cxx
 *   - base/cluster/resdll/spooler/splsvc/process.cxx
 *   - public/sdk/inc/clusapi.h
 *
 * No heap allocation, no libc imports, no 64-bit integer operations.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Constants from splsvc.cxx */
#define MAX_SPOOLER                         60U
#define MAX_GROUP_NAME_LENGTH               120U
#define MAX_PATH_LEN                        260U
#define MAX_NAME_LEN                        128U
#define MAX_GUID_LEN                        64U
#define MAX_ADDR_LEN                        128U

#define PARAM_MIN_JOBCOMPLETIONTIMEOUT      0U
#define PARAM_MAX_JOBCOMPLETIONTIMEOUT      0xFFFFFFFFU
#define PARAM_DEFAULT_JOBCOMPLETIONTIMEOUT  160U

/* Constants from spooler.cxx */
#define POLL_SLEEP_TIME                     500U
#define STATUS_SLEEP_TIME                   1500U
#define ISALIVE_WAIT_TIME                   2000U

/* Constants from clusinfo.cxx */
#define GUID_STRING_BYTE_SIZE               100U
#define CLUSINFO_NAME                       0U
#define CLUSINFO_ADDRESS                    1U
#define CLUSINFO_MAX                        2U

/* Win32 error codes used by splsvc */
#define ERROR_SUCCESS                       0U
#define ERROR_INVALID_FUNCTION              1U
#define ERROR_FILE_NOT_FOUND                2U
#define ERROR_INVALID_HANDLE                6U
#define ERROR_INVALID_DATA                  13U
#define ERROR_INVALID_PARAMETER             87U
#define ERROR_INSUFFICIENT_BUFFER           122U
#define ERROR_MORE_DATA                     234U
#define ERROR_NO_MORE_ITEMS                 259U
#define ERROR_IO_PENDING                    997U
#define ERROR_SERVICE_NEVER_STARTED         1062U
#define ERROR_ALLOTTED_SPACE_EXCEEDED       1344U
#define ERROR_FUNCTION_FAILED               1627U
#define ERROR_OBJECT_ALREADY_EXISTS         5010U
#define ERROR_RESOURCE_PROPERTIES_STORED    5024U

/* Service states (winsvc.h) used by spooler.cxx */
#define SERVICE_STOPPED                     1U
#define SERVICE_START_PENDING               2U
#define SERVICE_STOP_PENDING                3U
#define SERVICE_RUNNING                     4U

/* Cluster resource states (clusapi.h) */
#define CLUSTER_RESOURCE_STATE_UNKNOWN      0xFFFFFFFFU
#define CLUSTER_RESOURCE_INHERITED          0U
#define CLUSTER_RESOURCE_INITIALIZING       1U
#define CLUSTER_RESOURCE_ONLINE             2U
#define CLUSTER_RESOURCE_OFFLINE            3U
#define CLUSTER_RESOURCE_FAILED             4U
#define CLUSTER_RESOURCE_PENDING            128U
#define CLUSTER_RESOURCE_ONLINE_PENDING     129U
#define CLUSTER_RESOURCE_OFFLINE_PENDING    130U

/* Cluster property syntax and format values (clusapi.h) */
#define CLUSPROP_FORMAT_DWORD               1U
#define CLUSPROP_FORMAT_SZ                  3U
#define CLUSPROP_SYNTAX_ENDMARK             0x00000000U
#define CLUSPROP_SYNTAX_RESCLASS            0x00020002U
#define CLUSPROP_SYNTAX_NAME                0x00040003U
#define CLUSPROP_SYNTAX_LIST_VALUE_SZ       0x00010003U
#define CLUSPROP_SYNTAX_LIST_VALUE_DWORD    0x00010002U
#define CLUS_RESCLASS_STORAGE               1U
#define RESUTIL_PROPITEM_REQUIRED           0x00000002U

/* Control code construction macros from public/sdk/inc/clusapi.h */
#define CLUS_ACCESS_ANY                     0U
#define CLUS_ACCESS_READ                    1U
#define CLUS_ACCESS_WRITE                   2U
#define CLUS_NO_MODIFY                      0U
#define CLUS_MODIFY                         1U
#define CLUS_OBJECT_RESOURCE                1U
#define CLUS_OBJECT_RESOURCE_TYPE           2U

#define CLUSCTL_ACCESS_SHIFT                0U
#define CLUSCTL_FUNCTION_SHIFT              2U
#define CLCTL_INTERNAL_SHIFT                20U
#define CLCTL_MODIFY_SHIFT                  22U
#define CLUSCTL_OBJECT_SHIFT                24U
#define CLCTL_INTERNAL_MASK                 (1U << CLCTL_INTERNAL_SHIFT)

#define CLCTL_EXTERNAL_CODE(fn, acc, mod) \
    (((acc) << CLUSCTL_ACCESS_SHIFT) | ((fn) << CLUSCTL_FUNCTION_SHIFT) | ((mod) << CLCTL_MODIFY_SHIFT))

#define CLCTL_INTERNAL_CODE(fn, acc, mod) \
    (((acc) << CLUSCTL_ACCESS_SHIFT) | CLCTL_INTERNAL_MASK | ((fn) << CLUSCTL_FUNCTION_SHIFT) | ((mod) << CLCTL_MODIFY_SHIFT))

#define CLUSCTL_RESOURCE_CODE(fn)           ((CLUS_OBJECT_RESOURCE << CLUSCTL_OBJECT_SHIFT) | (fn))
#define CLUSCTL_RESOURCE_TYPE_CODE(fn)      ((CLUS_OBJECT_RESOURCE_TYPE << CLUSCTL_OBJECT_SHIFT) | (fn))

/* Exact NT 5.1 CLUSCTL_RESOURCE_* codes handled in SplSvcResourceControl */
#define CLUSCTL_RESOURCE_UNKNOWN \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(0U, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(4U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_ID \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(14U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(30U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(32U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(33U, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(34U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(35U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_DELETE \
    CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(1U, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_SET_NAME \
    CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(9U, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_CLUSTER_VERSION_CHANGED \
    CLUSCTL_RESOURCE_CODE(CLCTL_INTERNAL_CODE(11U, CLUS_ACCESS_WRITE, CLUS_MODIFY))

/* Exact NT 5.1 CLUSCTL_RESOURCE_TYPE_* codes handled in SplSvcResourceTypeControl */
#define CLUSCTL_RESOURCE_TYPE_UNKNOWN \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(0U, CLUS_ACCESS_ANY, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(4U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(30U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))
#define CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(36U, CLUS_ACCESS_READ, CLUS_NO_MODIFY))

/* SPOOLER_STATE enum from splsvc.hxx */
typedef enum _SPOOLER_STATE {
    kUnused = 0,
    kOpen = 1,
    kClose = 2,
    kOnlinePending = 3,
    kOnline = 4,
    kOfflinePending = 5,
    kOffline = 6,
    kTerminate = 7
} SPOOLER_STATE;

/* EShutDownMethod enum from splsvc.hxx */
typedef enum _EShutDownMethod {
    kOffLineShutDown = 0,
    kTerminateShutDown = 1
} EShutDownMethod;

/* SPOOLER_INFORMATION adapted to static fixed buffers (splsvc.hxx) */
typedef struct _SPOOLER_INFO_ENTRY {
    uint32_t inUse;
    uint32_t cRef;
    uint32_t eState;
    uint32_t resid;
    uint32_t hSpooler;
    uint32_t clusterResourceState;
    uint32_t checkpoint;
    uint32_t jobCompletionTimeout;
    uint32_t lprPortMigrated;
    uint32_t clusterUpgradedFlag;
    uint32_t driverDirCleaned;
    uint32_t lastError;
    uint8_t resourceName[MAX_NAME_LEN];
    uint8_t groupName[MAX_GROUP_NAME_LENGTH + 1U];
    uint8_t resourceGuid[MAX_GUID_LEN];
    uint8_t netName[MAX_NAME_LEN];
    uint8_t ipAddress[MAX_ADDR_LEN];
    uint8_t defaultSpoolDir[MAX_PATH_LEN];
    uint8_t driverDir[MAX_PATH_LEN];
} SPOOLER_INFO_ENTRY;

#define IO_BUF_SIZE 1024U

static SPOOLER_INFO_ENTRY g_spoolers[MAX_SPOOLER];
static uint32_t g_cSpoolerInfo = 0U;          /* gcSpoolerInfo in splsvc.cxx */
static uint32_t g_nextHandle = 31U;           /* matches stub handle base 31 in spooler.cxx */
static uint32_t g_spoolerServiceState = SERVICE_RUNNING;
static uint32_t g_bytesReturned = 0U;
static uint32_t g_initialized = 0U;

static uint8_t g_inBuf[IO_BUF_SIZE];
static uint8_t g_outBuf[IO_BUF_SIZE];

/* String literals from splsvc.cxx and clusinfo.cxx */
static const uint8_t kPropDefaultSpoolDir[] = "DefaultSpoolDirectory";
static const uint8_t kPropJobCompletionTimeout[] = "JobCompletionTimeout";
static const uint8_t kDefaultSpoolKeyName[] = "Printers";
static const uint8_t kNetNameResourceType[] = "Network Name";

/* Freestanding byte helpers (no libc memcpy/memset) */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; ++i) {
        dst[i] = 0U;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; ++i) {
        dst[i] = src[i];
    }
}

static uint32_t str_len_bounded(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0U;
    while (i < max_len && s[i] != 0U) {
        ++i;
    }
    return i;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32U);
    }
    return c;
}

static uint32_t str_eq_ci(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i = 0U;
    while (i < max_len) {
        uint8_t ca = ascii_lower(a[i]);
        uint8_t cb = ascii_lower(b[i]);
        if (ca != cb) {
            return 0U;
        }
        if (ca == 0U) {
            return 1U;
        }
        ++i;
    }
    return 1U;
}

static void write_u32_le(uint8_t *buf, uint32_t offset, uint32_t val) {
    buf[offset + 0U] = (uint8_t)(val & 0xFFU);
    buf[offset + 1U] = (uint8_t)((val >> 8U) & 0xFFU);
    buf[offset + 2U] = (uint8_t)((val >> 16U) & 0xFFU);
    buf[offset + 3U] = (uint8_t)((val >> 24U) & 0xFFU);
}

static uint32_t read_u32_le(const uint8_t *buf, uint32_t offset) {
    return ((uint32_t)buf[offset + 0U]) |
           ((uint32_t)buf[offset + 1U] << 8U) |
           ((uint32_t)buf[offset + 2U] << 16U) |
           ((uint32_t)buf[offset + 3U] << 24U);
}

static void clear_entry(SPOOLER_INFO_ENTRY *e) {
    e->inUse = 0U;
    e->cRef = 0U;
    e->eState = kUnused;
    e->resid = 0U;
    e->hSpooler = 0U;
    e->clusterResourceState = CLUSTER_RESOURCE_STATE_UNKNOWN;
    e->checkpoint = 0U;
    e->jobCompletionTimeout = PARAM_DEFAULT_JOBCOMPLETIONTIMEOUT;
    e->lprPortMigrated = 0U;
    e->clusterUpgradedFlag = 0U;
    e->driverDirCleaned = 0U;
    e->lastError = ERROR_SUCCESS;
    zero_bytes(e->resourceName, MAX_NAME_LEN);
    zero_bytes(e->groupName, MAX_GROUP_NAME_LENGTH + 1U);
    zero_bytes(e->resourceGuid, MAX_GUID_LEN);
    zero_bytes(e->netName, MAX_NAME_LEN);
    zero_bytes(e->ipAddress, MAX_ADDR_LEN);
    zero_bytes(e->defaultSpoolDir, MAX_PATH_LEN);
    zero_bytes(e->driverDir, MAX_PATH_LEN);
}

static SPOOLER_INFO_ENTRY *lookup_entry(uint32_t resid) {
    uint32_t idx;
    if (resid == 0U || resid > MAX_SPOOLER) {
        return 0;
    }
    idx = resid - 1U;
    if (!g_spoolers[idx].inUse) {
        return 0;
    }
    return &g_spoolers[idx];
}

static uint32_t is_valid_path_bytes(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    if (len == 0U || len >= MAX_PATH_LEN) {
        return 0U;
    }
    /* Reject invalid Windows path characters: < > " | ? * and control chars. */
    for (i = 0U; i < len; ++i) {
        uint8_t c = buf[i];
        if (c < 0x20U || c == (uint8_t)'<' || c == (uint8_t)'>' ||
            c == (uint8_t)'"' || c == (uint8_t)'|' ||
            c == (uint8_t)'?' || c == (uint8_t)'*') {
            return 0U;
        }
    }
    /* Accept drive-letter path (X:\...) or UNC path (\\server\share...) */
    if (len >= 3U) {
        uint8_t d = ascii_lower(buf[0]);
        if (d >= (uint8_t)'a' && d <= (uint8_t)'z' &&
            buf[1] == (uint8_t)':' &&
            (buf[2] == (uint8_t)'\\' || buf[2] == (uint8_t)'/')) {
            return 1U;
        }
        if (buf[0] == (uint8_t)'\\' && buf[1] == (uint8_t)'\\' && buf[2] != (uint8_t)'\\') {
            return 1U;
        }
    }
    /* Also allow relative key name "Printers" as default (KEY_NAME__DEFAULTSPOOLDIRECTORY) */
    if (len == 8U && str_eq_ci(buf, kDefaultSpoolKeyName, 8U)) {
        return 1U;
    }
    return 0U;
}

static uint32_t is_valid_netname_bytes(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    if (len == 0U || len >= MAX_NAME_LEN) {
        return 0U;
    }
    if (buf[0] == (uint8_t)'-' || buf[len - 1U] == (uint8_t)'-') {
        return 0U;
    }
    for (i = 0U; i < len; ++i) {
        uint8_t c = buf[i];
        uint32_t is_alpha = ((c >= (uint8_t)'a' && c <= (uint8_t)'z') ||
                             (c >= (uint8_t)'A' && c <= (uint8_t)'Z'));
        uint32_t is_digit = (c >= (uint8_t)'0' && c <= (uint8_t)'9');
        if (!is_alpha && !is_digit && c != (uint8_t)'-' && c != (uint8_t)'_' && c != (uint8_t)'.') {
            return 0U;
        }
    }
    return 1U;
}

static uint32_t validate_single_ipv4(const uint8_t *buf, uint32_t start, uint32_t end) {
    uint32_t i = start;
    uint32_t octets = 0U;
    if (start >= end) {
        return 0U;
    }
    while (i < end) {
        uint32_t val = 0U;
        uint32_t digits = 0U;
        while (i < end && buf[i] != (uint8_t)'.') {
            uint8_t c = buf[i];
            if (c < (uint8_t)'0' || c > (uint8_t)'9') {
                return 0U;
            }
            val = val * 10U + (uint32_t)(c - (uint8_t)'0');
            if (val > 255U) {
                return 0U;
            }
            ++digits;
            if (digits > 3U) {
                return 0U;
            }
            ++i;
        }
        if (digits == 0U) {
            return 0U;
        }
        ++octets;
        if (i < end && buf[i] == (uint8_t)'.') {
            ++i;
            if (i == end) {
                return 0U;
            }
        }
    }
    return (octets == 4U) ? 1U : 0U;
}

static uint32_t is_valid_ipv4_list(const uint8_t *buf, uint32_t len) {
    uint32_t start = 0U;
    uint32_t i;
    if (len == 0U || len >= MAX_ADDR_LEN) {
        return 0U;
    }
    for (i = 0U; i <= len; ++i) {
        if (i == len || buf[i] == (uint8_t)',') {
            if (!validate_single_ipv4(buf, start, i)) {
                return 0U;
            }
            start = i + 1U;
        }
    }
    return 1U;
}

static uint32_t has_group_duplicate(uint32_t self_resid, const uint8_t *group_name) {
    uint32_t i;
    for (i = 0U; i < MAX_SPOOLER; ++i) {
        if (!g_spoolers[i].inUse) {
            continue;
        }
        if (g_spoolers[i].resid == self_resid) {
            continue;
        }
        if (group_name[0] != 0U &&
            str_eq_ci(g_spoolers[i].groupName, group_name, MAX_GROUP_NAME_LENGTH)) {
            return 1U;
        }
    }
    return 0U;
}

/* Public exported API */

WASM_EXPORT void clusspooler_init(void) {
    uint32_t i;
    for (i = 0U; i < MAX_SPOOLER; ++i) {
        clear_entry(&g_spoolers[i]);
    }
    zero_bytes(g_inBuf, IO_BUF_SIZE);
    zero_bytes(g_outBuf, IO_BUF_SIZE);
    g_cSpoolerInfo = 0U;
    g_nextHandle = 31U;
    g_spoolerServiceState = SERVICE_RUNNING;
    g_bytesReturned = 0U;
    g_initialized = 1U;
}

WASM_EXPORT uint32_t clusspooler_get_max_spoolers(void) {
    return MAX_SPOOLER;
}

WASM_EXPORT uint32_t clusspooler_get_active_count(void) {
    return g_cSpoolerInfo;
}

WASM_EXPORT uint32_t clusspooler_get_default_timeout(void) {
    return PARAM_DEFAULT_JOBCOMPLETIONTIMEOUT;
}

WASM_EXPORT uint32_t clusspooler_get_prop_count(void) {
    return 2U;
}

WASM_EXPORT uint32_t clusspooler_in_buf(void) {
    return (uint32_t)g_inBuf;
}

WASM_EXPORT uint32_t clusspooler_out_buf(void) {
    return (uint32_t)g_outBuf;
}

WASM_EXPORT uint32_t clusspooler_get_bytes_returned(void) {
    return g_bytesReturned;
}

WASM_EXPORT void clusspooler_set_spooler_service_state(uint32_t state) {
    g_spoolerServiceState = state;
}

WASM_EXPORT uint32_t clusspooler_get_spooler_service_state(void) {
    return g_spoolerServiceState;
}

WASM_EXPORT uint32_t clusspooler_get_ctl_code(uint32_t which) {
    switch (which) {
        case 0U: return CLUSCTL_RESOURCE_UNKNOWN;
        case 1U: return CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES;
        case 2U: return CLUSCTL_RESOURCE_GET_ID;
        case 3U: return CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES;
        case 4U: return CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES;
        case 5U: return CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES;
        case 6U: return CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES;
        case 7U: return CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS;
        case 8U: return CLUSCTL_RESOURCE_DELETE;
        case 9U: return CLUSCTL_RESOURCE_SET_NAME;
        case 10U: return CLUSCTL_RESOURCE_CLUSTER_VERSION_CHANGED;
        case 11U: return CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES;
        case 12U: return CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES;
        case 13U: return CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS;
        default: return 0U;
    }
}

WASM_EXPORT uint32_t clusspooler_validate_spool_dir(uint32_t dir_len) {
    if (dir_len > IO_BUF_SIZE) {
        return 0U;
    }
    return is_valid_path_bytes(g_inBuf, dir_len);
}

WASM_EXPORT uint32_t clusspooler_validate_netname(uint32_t len) {
    if (len > IO_BUF_SIZE) {
        return 0U;
    }
    return is_valid_netname_bytes(g_inBuf, len);
}

WASM_EXPORT uint32_t clusspooler_validate_ipv4(uint32_t len) {
    if (len > IO_BUF_SIZE) {
        return 0U;
    }
    return is_valid_ipv4_list(g_inBuf, len);
}

/*
 * Mirrors SplSvcOpen in splsvc.cxx.
 * Reads packed strings from g_inBuf:
 *   [0 .. name_len)                             = ResourceName
 *   [name_len .. name_len + group_len)          = GroupName
 *   [name_len + group_len .. + guid_len)        = Resource GUID
 * Returns 1-based RESID on success, or 0 on failure.
 */
WASM_EXPORT uint32_t clusspooler_open(uint32_t name_len, uint32_t group_len, uint32_t guid_len) {
    uint32_t i;
    uint32_t total = name_len + group_len + guid_len;
    SPOOLER_INFO_ENTRY *e = 0;

    if (!g_initialized) {
        clusspooler_init();
    }
    if (name_len == 0U || name_len >= MAX_NAME_LEN ||
        group_len > MAX_GROUP_NAME_LENGTH || guid_len >= MAX_GUID_LEN ||
        total > IO_BUF_SIZE) {
        return 0U;
    }
    if (g_cSpoolerInfo >= MAX_SPOOLER) {
        return 0U;
    }

    /* Enforce SplSvcValidateUniqueProperties: one print spooler per group. */
    if (group_len > 0U) {
        uint8_t grp[MAX_GROUP_NAME_LENGTH + 1U];
        zero_bytes(grp, MAX_GROUP_NAME_LENGTH + 1U);
        copy_bytes(grp, g_inBuf + name_len, group_len);
        if (has_group_duplicate(0U, grp)) {
            return 0U;
        }
    }

    for (i = 0U; i < MAX_SPOOLER; ++i) {
        if (!g_spoolers[i].inUse) {
            e = &g_spoolers[i];
            break;
        }
    }
    if (!e) {
        return 0U;
    }

    clear_entry(e);
    e->inUse = 1U;
    e->resid = i + 1U;
    e->eState = kOpen;
    e->clusterResourceState = CLUSTER_RESOURCE_OFFLINE;
    e->cRef = 1U;
    e->lprPortMigrated = 1U; /* bUpdateRegPort sets "Spooler Version" = 1 */
    copy_bytes(e->resourceName, g_inBuf, name_len);
    if (group_len > 0U) {
        copy_bytes(e->groupName, g_inBuf + name_len, group_len);
    }
    if (guid_len > 0U) {
        copy_bytes(e->resourceGuid, g_inBuf + name_len + group_len, guid_len);
    }
    copy_bytes(e->defaultSpoolDir, kDefaultSpoolKeyName, 8U);

    ++g_cSpoolerInfo;
    return e->resid;
}

/*
 * Mirrors bGetClusterNameInfo in clusinfo.cxx.
 * Reads packed strings from g_inBuf:
 *   [0 .. netname_len)                         = Network Name
 *   [netname_len .. netname_len + ip_len)      = IP Address list (comma-delimited)
 */
WASM_EXPORT uint32_t clusspooler_set_clusinfo(uint32_t resid, uint32_t netname_len, uint32_t ip_len) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return ERROR_INVALID_HANDLE;
    }
    if (netname_len + ip_len > IO_BUF_SIZE) {
        e->lastError = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (!is_valid_netname_bytes(g_inBuf, netname_len)) {
        e->lastError = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (!is_valid_ipv4_list(g_inBuf + netname_len, ip_len)) {
        e->lastError = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes(e->netName, MAX_NAME_LEN);
    zero_bytes(e->ipAddress, MAX_ADDR_LEN);
    copy_bytes(e->netName, g_inBuf, netname_len);
    copy_bytes(e->ipAddress, g_inBuf + netname_len, ip_len);
    e->lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Mirrors comma-delimited append logic in bProcessResourceRegKey (clusinfo.cxx).
 */
WASM_EXPORT uint32_t clusspooler_append_ip(uint32_t resid, uint32_t ip_len) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    uint32_t cur_len;
    if (!e) {
        return ERROR_INVALID_HANDLE;
    }
    if (ip_len > IO_BUF_SIZE || !validate_single_ipv4(g_inBuf, 0U, ip_len)) {
        e->lastError = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    cur_len = str_len_bounded(e->ipAddress, MAX_ADDR_LEN);
    if (cur_len == 0U) {
        if (ip_len >= MAX_ADDR_LEN) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        copy_bytes(e->ipAddress, g_inBuf, ip_len);
        e->ipAddress[ip_len] = 0U;
    } else {
        if (cur_len + 1U + ip_len >= MAX_ADDR_LEN) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        e->ipAddress[cur_len] = (uint8_t)',';
        copy_bytes(e->ipAddress + cur_len + 1U, g_inBuf, ip_len);
        e->ipAddress[cur_len + 1U + ip_len] = 0U;
    }
    e->lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Mirrors SplSvcOnline -> SpoolerOnline in splsvc.cxx / spooler.cxx */
WASM_EXPORT uint32_t clusspooler_online(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return ERROR_INVALID_HANDLE;
    }
    e->hSpooler = 0U;
    e->eState = kOnlinePending;
    e->clusterResourceState = CLUSTER_RESOURCE_ONLINE_PENDING;
    e->checkpoint = 1U;
    ++e->cRef;
    e->lastError = ERROR_IO_PENDING;
    return ERROR_IO_PENDING;
}

/* Mirrors SpoolerOnlineThread completion in spooler.cxx */
WASM_EXPORT uint32_t clusspooler_complete_online(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return ERROR_INVALID_HANDLE;
    }
    if (e->eState != kOnlinePending) {
        return ERROR_INVALID_PARAMETER;
    }
    /* bGetClusterNameInfo check */
    if (e->netName[0] == 0U || e->ipAddress[0] == 0U) {
        e->clusterResourceState = CLUSTER_RESOURCE_FAILED;
        e->eState = kOffline;
        if (e->cRef > 1U) {
            --e->cRef;
        }
        ++e->checkpoint;
        e->lastError = ERROR_INVALID_DATA;
        return ERROR_INVALID_DATA;
    }
    /* QuerySpoolerState check */
    if (g_spoolerServiceState != SERVICE_RUNNING) {
        e->clusterResourceState = CLUSTER_RESOURCE_FAILED;
        e->eState = kOffline;
        if (e->cRef > 1U) {
            --e->cRef;
        }
        ++e->checkpoint;
        e->lastError = ERROR_SERVICE_NEVER_STARTED;
        return ERROR_SERVICE_NEVER_STARTED;
    }
    /* ClusterSplOpen succeeded */
    e->hSpooler = g_nextHandle++;
    e->eState = kOnline;
    e->clusterResourceState = CLUSTER_RESOURCE_ONLINE;
    ++e->checkpoint;
    if (e->cRef > 1U) {
        --e->cRef;
    }
    e->lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Mirrors SplSvcOffline -> SpoolerOffline in splsvc.cxx / spooler.cxx */
WASM_EXPORT uint32_t clusspooler_offline(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return ERROR_INVALID_HANDLE;
    }
    e->clusterResourceState = CLUSTER_RESOURCE_OFFLINE_PENDING;
    e->eState = kOfflinePending;
    e->checkpoint = 1U;
    ++e->cRef;
    e->lastError = ERROR_IO_PENDING;
    return ERROR_IO_PENDING;
}

/* Mirrors SpoolerClose(..., kOffLineShutDown) in spooler.cxx */
WASM_EXPORT uint32_t clusspooler_complete_offline(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return ERROR_INVALID_HANDLE;
    }
    if (e->eState != kOfflinePending) {
        return ERROR_INVALID_PARAMETER;
    }
    e->hSpooler = 0U;
    e->eState = kOffline;
    e->clusterResourceState = CLUSTER_RESOURCE_OFFLINE;
    ++e->checkpoint;
    if (e->cRef > 1U) {
        --e->cRef;
    }
    e->lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Mirrors SplSvcTerminate -> SpoolerTerminate -> SpoolerTerminateSync */
WASM_EXPORT void clusspooler_terminate(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return;
    }
    e->clusterResourceState = CLUSTER_RESOURCE_FAILED;
    e->hSpooler = 0U;
    e->eState = kTerminate;
    ++e->checkpoint;
    e->lastError = ERROR_SUCCESS;
}

/* Mirrors SplSvcClose in splsvc.cxx */
WASM_EXPORT void clusspooler_close(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return;
    }
    if (e->eState == kOnline) {
        clusspooler_terminate(resid);
    }
    e->eState = kClose;
    if (g_cSpoolerInfo > 0U) {
        --g_cSpoolerInfo;
    }
    clear_entry(e);
}

/* Mirrors SplSvcLooksAlive -> SpoolerLooksAlive in spooler.cxx */
WASM_EXPORT uint32_t clusspooler_looks_alive(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return 0U;
    }
    if (g_spoolerServiceState != SERVICE_RUNNING &&
        g_spoolerServiceState != SERVICE_START_PENDING) {
        e->lastError = ERROR_SERVICE_NEVER_STARTED;
        return 0U;
    }
    return 1U;
}

/* Mirrors SplSvcIsAlive -> SpoolerIsAlive in spooler.cxx */
WASM_EXPORT uint32_t clusspooler_is_alive(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return 0U;
    }
    if (e->eState != kOnline || e->hSpooler == 0U ||
        g_spoolerServiceState != SERVICE_RUNNING) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t clusspooler_get_state(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->eState : (uint32_t)kUnused;
}

WASM_EXPORT uint32_t clusspooler_get_cluster_state(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->clusterResourceState : CLUSTER_RESOURCE_STATE_UNKNOWN;
}

WASM_EXPORT uint32_t clusspooler_get_refcount(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->cRef : 0U;
}

WASM_EXPORT uint32_t clusspooler_get_checkpoint(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->checkpoint : 0U;
}

WASM_EXPORT uint32_t clusspooler_get_last_error(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->lastError : ERROR_INVALID_HANDLE;
}

WASM_EXPORT uint32_t clusspooler_get_timeout(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->jobCompletionTimeout : 0U;
}

WASM_EXPORT uint32_t clusspooler_is_upgraded(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->clusterUpgradedFlag : 0U;
}

WASM_EXPORT uint32_t clusspooler_is_driver_cleaned(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->driverDirCleaned : 0U;
}

WASM_EXPORT uint32_t clusspooler_is_lpr_migrated(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    return e ? e->lprPortMigrated : 0U;
}

/* Mirrors SplSvcSetPrivateResProperties + SplSvcValidatePrivateResProperties */
WASM_EXPORT uint32_t clusspooler_set_private_props(uint32_t resid, uint32_t dir_len, uint32_t timeout) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return ERROR_INVALID_HANDLE;
    }
    if (dir_len > IO_BUF_SIZE || !is_valid_path_bytes(g_inBuf, dir_len)) {
        e->lastError = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    if (has_group_duplicate(resid, e->groupName)) {
        e->lastError = ERROR_OBJECT_ALREADY_EXISTS;
        return ERROR_OBJECT_ALREADY_EXISTS;
    }
    zero_bytes(e->defaultSpoolDir, MAX_PATH_LEN);
    copy_bytes(e->defaultSpoolDir, g_inBuf, dir_len);
    e->jobCompletionTimeout = timeout;

    if (e->eState == kOnline || e->eState == kOnlinePending) {
        e->lastError = ERROR_RESOURCE_PROPERTIES_STORED;
        return ERROR_RESOURCE_PROPERTIES_STORED;
    }
    e->lastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

static uint32_t write_enum_private_props(uint32_t out_cap) {
    uint32_t l1 = str_len_bounded(kPropDefaultSpoolDir, 64U) + 1U;
    uint32_t l2 = str_len_bounded(kPropJobCompletionTimeout, 64U) + 1U;
    uint32_t needed = l1 + l2 + 1U; /* double-NUL terminated MULTI_SZ */
    g_bytesReturned = needed;
    if (out_cap < needed || needed > IO_BUF_SIZE) {
        return ERROR_MORE_DATA;
    }
    copy_bytes(g_outBuf, kPropDefaultSpoolDir, l1);
    copy_bytes(g_outBuf + l1, kPropJobCompletionTimeout, l2);
    g_outBuf[l1 + l2] = 0U;
    return ERROR_SUCCESS;
}

static uint32_t write_required_deps(uint32_t out_cap) {
    /*
     * Mirrors SplSvcGetRequiredDependencies in splsvc.cxx:
     *   storageEntry: CLUSPROP_SYNTAX_RESCLASS, len=4, rc=CLUS_RESCLASS_STORAGE
     *   netnameEntry: CLUSPROP_SYNTAX_NAME, len=sizeof("Network Name"), "Network Name"
     *   endmark:      CLUSPROP_SYNTAX_ENDMARK
     */
    uint32_t nn_len = str_len_bounded(kNetNameResourceType, 32U) + 1U;
    uint32_t needed = 12U + 8U + nn_len + 4U;
    uint32_t pos = 0U;
    g_bytesReturned = needed;
    if (out_cap < needed || needed > IO_BUF_SIZE) {
        return ERROR_MORE_DATA;
    }
    zero_bytes(g_outBuf, needed);
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_RESCLASS); pos += 4U;
    write_u32_le(g_outBuf, pos, 4U); pos += 4U;
    write_u32_le(g_outBuf, pos, CLUS_RESCLASS_STORAGE); pos += 4U;
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_NAME); pos += 4U;
    write_u32_le(g_outBuf, pos, nn_len); pos += 4U;
    copy_bytes(g_outBuf + pos, kNetNameResourceType, nn_len); pos += nn_len;
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_ENDMARK);
    return ERROR_SUCCESS;
}

static uint32_t write_private_prop_fmts(uint32_t out_cap) {
    /*
     * Mirrors ResUtilGetPropertyFormats on SplSvcResourcePrivateProperties:
     *   DefaultSpoolDirectory: CLUSPROP_FORMAT_SZ (3), REQUIRED
     *   JobCompletionTimeout:  CLUSPROP_FORMAT_DWORD (1)
     */
    uint32_t l1 = str_len_bounded(kPropDefaultSpoolDir, 64U) + 1U;
    uint32_t l2 = str_len_bounded(kPropJobCompletionTimeout, 64U) + 1U;
    uint32_t needed = 8U + l1 + 12U + 8U + l2 + 12U + 4U;
    uint32_t pos = 0U;
    g_bytesReturned = needed;
    if (out_cap < needed || needed > IO_BUF_SIZE) {
        return ERROR_MORE_DATA;
    }
    zero_bytes(g_outBuf, needed);
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_NAME); pos += 4U;
    write_u32_le(g_outBuf, pos, l1); pos += 4U;
    copy_bytes(g_outBuf + pos, kPropDefaultSpoolDir, l1); pos += l1;
    write_u32_le(g_outBuf, pos, CLUSPROP_FORMAT_SZ); pos += 4U;
    write_u32_le(g_outBuf, pos, 4U); pos += 4U;
    write_u32_le(g_outBuf, pos, RESUTIL_PROPITEM_REQUIRED); pos += 4U;

    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_NAME); pos += 4U;
    write_u32_le(g_outBuf, pos, l2); pos += 4U;
    copy_bytes(g_outBuf + pos, kPropJobCompletionTimeout, l2); pos += l2;
    write_u32_le(g_outBuf, pos, CLUSPROP_FORMAT_DWORD); pos += 4U;
    write_u32_le(g_outBuf, pos, 4U); pos += 4U;
    write_u32_le(g_outBuf, pos, 0U); pos += 4U;

    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_ENDMARK);
    return ERROR_SUCCESS;
}

static uint32_t write_private_props(const SPOOLER_INFO_ENTRY *e, uint32_t out_cap) {
    uint32_t l1 = str_len_bounded(kPropDefaultSpoolDir, 64U) + 1U;
    uint32_t dlen = str_len_bounded(e->defaultSpoolDir, MAX_PATH_LEN) + 1U;
    uint32_t l2 = str_len_bounded(kPropJobCompletionTimeout, 64U) + 1U;
    uint32_t needed = 4U + (8U + l1) + (8U + dlen) + (8U + l2) + 12U + 4U;
    uint32_t pos = 0U;
    g_bytesReturned = needed;
    if (out_cap < needed || needed > IO_BUF_SIZE) {
        return ERROR_MORE_DATA;
    }
    zero_bytes(g_outBuf, needed);
    write_u32_le(g_outBuf, pos, 2U); pos += 4U; /* PropertyCount */
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_NAME); pos += 4U;
    write_u32_le(g_outBuf, pos, l1); pos += 4U;
    copy_bytes(g_outBuf + pos, kPropDefaultSpoolDir, l1); pos += l1;
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_LIST_VALUE_SZ); pos += 4U;
    write_u32_le(g_outBuf, pos, dlen); pos += 4U;
    copy_bytes(g_outBuf + pos, e->defaultSpoolDir, dlen); pos += dlen;
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_NAME); pos += 4U;
    write_u32_le(g_outBuf, pos, l2); pos += 4U;
    copy_bytes(g_outBuf + pos, kPropJobCompletionTimeout, l2); pos += l2;
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_LIST_VALUE_DWORD); pos += 4U;
    write_u32_le(g_outBuf, pos, 4U); pos += 4U;
    write_u32_le(g_outBuf, pos, e->jobCompletionTimeout); pos += 4U;
    write_u32_le(g_outBuf, pos, CLUSPROP_SYNTAX_ENDMARK);
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusspooler_get_private_props(uint32_t resid) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    if (!e) {
        return 0U;
    }
    if (write_private_props(e, IO_BUF_SIZE) != ERROR_SUCCESS) {
        return 0U;
    }
    return g_bytesReturned;
}

/* Mirrors SplSvcResourceControl in splsvc.cxx */
WASM_EXPORT uint32_t clusspooler_resource_control(
    uint32_t resid,
    uint32_t control_code,
    uint32_t in_len,
    uint32_t out_cap
) {
    SPOOLER_INFO_ENTRY *e = lookup_entry(resid);
    g_bytesReturned = 0U;
    if (!e) {
        return ERROR_INVALID_HANDLE;
    }

    switch (control_code) {
        case CLUSCTL_RESOURCE_UNKNOWN:
            return ERROR_SUCCESS;

        case CLUSCTL_RESOURCE_GET_ID: {
            uint32_t glen = str_len_bounded(e->resourceGuid, MAX_GUID_LEN) + 1U;
            g_bytesReturned = glen;
            if (out_cap < glen) {
                return ERROR_MORE_DATA;
            }
            copy_bytes(g_outBuf, e->resourceGuid, glen);
            return ERROR_SUCCESS;
        }

        case CLUSCTL_RESOURCE_SET_NAME:
            if (in_len == 0U || in_len >= MAX_NAME_LEN || in_len > IO_BUF_SIZE) {
                return ERROR_INVALID_PARAMETER;
            }
            zero_bytes(e->resourceName, MAX_NAME_LEN);
            copy_bytes(e->resourceName, g_inBuf, in_len);
            return ERROR_SUCCESS;

        case CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES:
            return write_required_deps(out_cap);

        case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES:
            return write_enum_private_props(out_cap);

        case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS:
            return write_private_prop_fmts(out_cap);

        case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES:
            return write_private_props(e, out_cap);

        case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES:
            if (in_len < 4U || in_len > IO_BUF_SIZE) {
                return ERROR_INVALID_DATA;
            }
            if (!is_valid_path_bytes(g_inBuf + 4U, in_len - 4U)) {
                return ERROR_INVALID_PARAMETER;
            }
            if (has_group_duplicate(resid, e->groupName)) {
                return ERROR_OBJECT_ALREADY_EXISTS;
            }
            return ERROR_SUCCESS;

        case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES:
            if (in_len < 4U || in_len > IO_BUF_SIZE) {
                return ERROR_INVALID_DATA;
            }
            {
                uint32_t timeout = read_u32_le(g_inBuf, 0U);
                uint32_t dir_len = in_len - 4U;
                if (!is_valid_path_bytes(g_inBuf + 4U, dir_len)) {
                    return ERROR_INVALID_PARAMETER;
                }
                if (has_group_duplicate(resid, e->groupName)) {
                    return ERROR_OBJECT_ALREADY_EXISTS;
                }
                zero_bytes(e->defaultSpoolDir, MAX_PATH_LEN);
                copy_bytes(e->defaultSpoolDir, g_inBuf + 4U, dir_len);
                e->jobCompletionTimeout = timeout;
                if (e->eState == kOnline || e->eState == kOnlinePending) {
                    return ERROR_RESOURCE_PROPERTIES_STORED;
                }
                return ERROR_SUCCESS;
            }

        case CLUSCTL_RESOURCE_CLUSTER_VERSION_CHANGED:
            /* Mirrors GetIDFromName + SpoolerWriteClusterUpgradedKey */
            if (e->resourceGuid[0] == 0U) {
                return ERROR_INVALID_PARAMETER;
            }
            e->clusterUpgradedFlag = 1U;
            return ERROR_SUCCESS;

        case CLUSCTL_RESOURCE_DELETE:
            /* Mirrors SpoolerCleanDriverDirectory then returns ERROR_INVALID_FUNCTION */
            e->driverDirCleaned = 1U;
            zero_bytes(e->driverDir, MAX_PATH_LEN);
            return ERROR_INVALID_FUNCTION;

        default:
            return ERROR_INVALID_FUNCTION;
    }
}

/* Mirrors SplSvcResourceTypeControl in splsvc.cxx */
WASM_EXPORT uint32_t clusspooler_resource_type_control(uint32_t control_code, uint32_t out_cap) {
    g_bytesReturned = 0U;
    switch (control_code) {
        case CLUSCTL_RESOURCE_TYPE_UNKNOWN:
            return ERROR_SUCCESS;

        case CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES:
            return write_required_deps(out_cap);

        case CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES:
            return write_enum_private_props(out_cap);

        case CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS:
            return write_private_prop_fmts(out_cap);

        default:
            return ERROR_INVALID_FUNCTION;
    }
}

/*
 * Mirrors GetProcessId in process.cxx (queries basic process id for a valid handle).
 * Returns ERROR_SUCCESS and writes pid to g_outBuf[0..3], or ERROR_INVALID_PARAMETER.
 */
WASM_EXPORT uint32_t clusspooler_get_process_id(uint32_t process_handle) {
    uint32_t pid;
    if (process_handle == 0U || process_handle == 0xFFFFFFFFU) {
        write_u32_le(g_outBuf, 0U, 0U);
        g_bytesReturned = 4U;
        return ERROR_INVALID_PARAMETER;
    }
    pid = (process_handle * 4U) + 100U;
    write_u32_le(g_outBuf, 0U, pid);
    g_bytesReturned = 4U;
    return ERROR_SUCCESS;
}
