/*
 * Standalone freestanding C port of the NT 5.1 Cluster IIS Resource DLL (clusiis).
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/cluster/resdll/iis/iisutil.h
 *   - base/cluster/resdll/iis/iisutil.c
 *   - base/cluster/resdll/iis/iis.c
 *   - base/cluster/resdll/iis/clusiis.def
 *   - base/cluster/resdll/iis/sources
 *
 * Covers:
 *   - IIS service/instance properties (ServiceName, InstanceName, Alias, Directory, AccessMask)
 *   - Service type validation: W3SVC, MSFTPSVC, GOPHERSVC (from iis.c ActualServiceName[]),
 *     plus SMTPSVC and NNTPSVC for IIS 5.x metabase service routing
 *   - Virtual root validation, uniqueness check, online/offline/verify tables
 *   - Metabase key path formatting (/LM/<ServiceName>/<InstanceName>[/ROOT<Alias>])
 *   - Startup, Open, Online, Offline, Terminate, Close, LooksAlive, IsAlive,
 *     ResourceControl, and ResourceTypeControl lifecycle
 *
 * No heap allocation, no libc imports, no 64-bit integer operations.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Service identifiers from iisutil.h */
#define WWW_SERVICE                         0U
#define FTP_SERVICE                         1U
#define GOPHER_SERVICE                      2U
#define MAX_SERVICE                         3U

/* Extended IIS 5.x metabase service identifiers */
#define SMTP_SERVICE                        3U
#define NNTP_SERVICE                        4U
#define MAX_EXT_SERVICE                     5U
#define INVALID_SERVICE                     0xFFFFFFFFU

/* INET_* service IDs referenced by iisutil.c IISService[] (from inetinfo.h) */
#define INET_FTP_SVC_ID                     0x00000001U
#define INET_HTTP_SVC_ID                    0x00000002U
#define INET_GOPHER_SVC_ID                  0x00000004U
#define INET_SMTP_SVC_ID                    0x00000008U
#define INET_NNTP_SVC_ID                    0x00000010U

/* Field control flag from iisutil.c SetIISInfo() */
#define FC_INET_INFO_VIRTUAL_ROOTS          0x00000001U

/* Limits and timing constants from iisutil.h */
#define MAX_LENGTH_VIRTUAL_ROOT             256U
#define MAX_LENGTH_ROOT_ADDR                80U
#define MAX_VIRTUAL_ROOT                    200U
#define MAX_INET_SERVER_START_DELAY         1000U
#define SERVER_START_DELAY                  500U
#define MAX_DEFAULT_WSTRING_SIZE            512U
#define MAX_IIS_RESOURCES                   20U
#define MAX_OPEN_RETRY                      30U
#define MAX_ONLINE_RETRY                    60U
#define MAX_MUTEX_WAIT                      10000U

/* Local static buffer limits */
#define MAX_SVC_NAME_LEN                    32U
#define MAX_INSTANCE_NAME_LEN               32U
#define MAX_DIR_LEN                         256U
#define MAX_RES_NAME_LEN                    128U
#define MAX_ACCOUNT_LEN                     64U
#define MAX_METABASE_PATH_LEN               512U
#define MAX_VR_TABLE_PER_SVC                32U
#define MAX_LOCK_DEPTH                      1U
#define MAX_IO_SCRATCH_LEN                  1024U

/* AccessMask bounds from iis.c */
#define PARAM_MIN_ACCESSMASK                0U
#define PARAM_MAX_ACCESSMASK                0xFFFFFFFFU
#define PARAM_DEFAULT_ACCESSMASK            0U

/* Cluster resource version from iis.c Startup() */
#define CLRES_VERSION_V1_00                 0x00000100U

/* Win32 error codes used by iis.c and iisutil.c */
#define ERROR_SUCCESS                       0U
#define ERROR_INVALID_FUNCTION              1U
#define ERROR_FILE_NOT_FOUND                2U
#define ERROR_NOT_ENOUGH_MEMORY             8U
#define ERROR_INVALID_DATA                  13U
#define ERROR_DUP_NAME                      52U
#define ERROR_INVALID_PARAMETER             87U
#define ERROR_MORE_DATA                     234U
#define ERROR_OPERATION_ABORTED             995U
#define ERROR_IO_PENDING                    997U
#define ERROR_SERVICE_NOT_ACTIVE            1062U
#define ERROR_TIMEOUT                       1460U
#define ERROR_UNKNOWN_REVISION              1305U
#define ERROR_REVISION_MISMATCH             1306U
#define ERROR_INVALID_SERVICENAME           1213U
#define RPC_S_SERVER_UNAVAILABLE            1722U
#define ERROR_RESOURCE_NOT_FOUND            5007U
#define ERROR_RESOURCE_NOT_AVAILABLE        5006U
#define ERROR_RESOURCE_PROPERTIES_STORED    5024U

/* Service states (winsvc.h) used by iis.c IISLooksAlive() */
#define SERVICE_STOPPED                     1U
#define SERVICE_START_PENDING               2U
#define SERVICE_STOP_PENDING                3U
#define SERVICE_RUNNING                     4U

/* Cluster resource states (clusapi.h) used by iis.c */
#define CLUSTER_RESOURCE_ONLINE             2U
#define CLUSTER_RESOURCE_OFFLINE            3U
#define CLUSTER_RESOURCE_FAILED             4U
#define CLUSTER_RESOURCE_ONLINE_PENDING     129U
#define CLUSTER_RESOURCE_OFFLINE_PENDING    130U

/* Resource control codes from iis.c IISResourceControl() / IISResourceTypeControl() */
#define CLUSCTL_RESOURCE_UNKNOWN                        0x01000001U
#define CLUSCTL_RESOURCE_GET_NAME                       0x01000029U
#define CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES      0x01000045U
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES        0x0100007DU
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES         0x01000081U
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES         0x01400086U
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES    0x01000089U

#define CLUSCTL_RESOURCE_TYPE_UNKNOWN                   0x02000001U
#define CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES 0x02000045U
#define CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES   0x0200007DU

/* Event log levels referenced by iis.c and iisutil.c */
#define LOG_INFORMATION                     0U
#define LOG_WARNING                         1U
#define LOG_ERROR                           2U

/* Property mask bits for deterministic parameter tracking */
#define PROP_FLAG_SERVICENAME               0x00000001U
#define PROP_FLAG_ALIAS                     0x00000002U
#define PROP_FLAG_DIRECTORY                 0x00000004U
#define PROP_FLAG_ACCESSMASK                0x00000008U
#define PROP_FLAG_INSTANCENAME              0x00000010U
#define PROP_FLAG_IPADDRESS                 0x00000020U

/* Canonical names from iisutil.h and iis.c */
static const uint8_t g_iis_resource_name[] = "IIS Virtual Root";
static const uint8_t g_ip_addr_resource_name[] = "IP Address";
static const uint8_t g_mngt_dll_name[] = "infoadmn.dll";
static const uint8_t g_semaphore_name[] = "$$$IIS$VIRTUAL$ROOT$MODIFY$SEMAPHORE$";
static const uint8_t g_param_servicename[] = "ServiceName";
static const uint8_t g_param_alias[] = "Alias";
static const uint8_t g_param_directory[] = "Directory";
static const uint8_t g_param_accessmask[] = "AccessMask";
static const uint8_t g_param_instancename[] = "InstanceName";
static const uint8_t g_lm_prefix[] = "/LM/";
static const uint8_t g_root_segment[] = "/ROOT";

/* ActualServiceName[] from iis.c plus SMTPSVC and NNTPSVC */
static const uint8_t g_svc_w3svc[] = "W3SVC";
static const uint8_t g_svc_msftpsvc[] = "MSFTPSVC";
static const uint8_t g_svc_gophersvc[] = "GOPHERSVC";
static const uint8_t g_svc_smtpsvc[] = "SMTPSVC";
static const uint8_t g_svc_nntpsvc[] = "NNTPSVC";

static const uint32_t g_inet_service_id[MAX_EXT_SERVICE] = {
    INET_HTTP_SVC_ID,
    INET_FTP_SVC_ID,
    INET_GOPHER_SVC_ID,
    INET_SMTP_SVC_ID,
    INET_NNTP_SVC_ID
};

/* Mirror of INET_INFO_VIRTUAL_ROOT_ENTRY fields used by iisutil.c */
typedef struct {
    uint32_t in_use;
    uint8_t  root[MAX_LENGTH_VIRTUAL_ROOT];
    uint8_t  address[MAX_LENGTH_ROOT_ADDR];
    uint8_t  directory[MAX_DIR_LEN];
    uint8_t  account_name[MAX_ACCOUNT_LEN];
    uint32_t access_mask;
    uint32_t error_code;
} VR_ENTRY;

/* Per-service simulated infoadmn.dll virtual root table */
typedef struct {
    uint32_t scm_state;
    uint32_t field_control;
    uint32_t flush_count;
    uint32_t vr_count;
    VR_ENTRY entries[MAX_VR_TABLE_PER_SVC];
} IIS_SERVICE_STATE;

/* Mirror of IIS_PARAMS from iisutil.h (with InstanceName for metabase key path) */
typedef struct {
    uint8_t  service_name[MAX_SVC_NAME_LEN];
    uint8_t  instance_name[MAX_INSTANCE_NAME_LEN];
    uint8_t  alias[MAX_LENGTH_VIRTUAL_ROOT];
    uint8_t  directory[MAX_DIR_LEN];
    uint8_t  ip_address[MAX_LENGTH_ROOT_ADDR];
    uint32_t access_mask;
} IIS_PARAMS_BUF;

/* Mirror of IIS_RESOURCE from iisutil.h */
typedef struct {
    uint32_t       in_use;
    uint32_t       index;               /* 1-based RESID (1..MAX_IIS_RESOURCES) */
    uint32_t       resource_handle;
    uint32_t       service_type;        /* WWW_SERVICE..NNTP_SERVICE */
    uint32_t       state;               /* CLUSTER_RESOURCE_* */
    uint32_t       has_virtual_root;
    uint32_t       last_error;
    uint32_t       checkpoint;
    uint32_t       prop_flags;
    uint8_t        resource_name[MAX_RES_NAME_LEN];
    IIS_PARAMS_BUF params;
    VR_ENTRY       virtual_root;
} IIS_RESOURCE_SLOT;

/* Global static state (no heap) */
static uint32_t          g_initialized = 0U;
static uint32_t          g_mngt_dll_loaded = 0U;
static uint32_t          g_lock_count = 1U;
static uint32_t          g_last_error = ERROR_SUCCESS;
static uint32_t          g_last_event_level = LOG_INFORMATION;
static uint32_t          g_event_count = 0U;
static uint32_t          g_startup_version = 0U;
static uint32_t          g_open_count = 0U;
static uint32_t          g_online_count = 0U;
static uint32_t          g_offline_count = 0U;
static uint32_t          g_terminate_count = 0U;
static uint32_t          g_last_status_state = CLUSTER_RESOURCE_OFFLINE;
static uint32_t          g_last_status_checkpoint = 0U;

static IIS_SERVICE_STATE g_services[MAX_EXT_SERVICE];
static IIS_RESOURCE_SLOT g_table[MAX_IIS_RESOURCES];

/* Static caller-accessible I/O buffer for WASM string/data exchange */
static uint8_t           g_io_buf[MAX_IO_SCRATCH_LEN];
static uint8_t           g_path_buf[MAX_METABASE_PATH_LEN];

/* Freestanding byte/string helpers (avoid compiler memcpy/memset builtins) */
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

static uint32_t str_len_max(const uint8_t *s, uint32_t max_len) {
    uint32_t n = 0U;
    if (s == (const uint8_t *)0) {
        return 0U;
    }
    while (n < max_len && s[n] != 0U) {
        n++;
    }
    return n;
}

static uint32_t copy_cstr(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_max) {
    uint32_t i = 0U;
    if (dst == (uint8_t *)0 || dst_cap == 0U) {
        return 0U;
    }
    if (src == (const uint8_t *)0) {
        dst[0] = 0U;
        return 0U;
    }
    while (i + 1U < dst_cap && i < src_max && src[i] != 0U) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0U;
    return i;
}

static uint8_t to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32U);
    }
    return c;
}

static int32_t str_icmp_max(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i = 0U;
    uint8_t ca;
    uint8_t cb;
    while (i < max_len) {
        ca = to_upper_ascii(a[i]);
        cb = to_upper_ascii(b[i]);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        if (ca == 0U) {
            return 0;
        }
        i++;
    }
    return 0;
}

static uint32_t is_ascii_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1U : 0U;
}

static uint32_t is_valid_instance_name(const uint8_t *inst, uint32_t max_len) {
    uint32_t len = str_len_max(inst, max_len);
    uint32_t i;
    uint32_t nonzero = 0U;
    if (len == 0U || len >= max_len) {
        return 0U;
    }
    for (i = 0U; i < len; i++) {
        if (!is_ascii_digit(inst[i])) {
            return 0U;
        }
        if (inst[i] != (uint8_t)'0') {
            nonzero = 1U;
        }
    }
    return nonzero;
}

static uint32_t is_valid_virtual_root_alias(const uint8_t *alias, uint32_t max_len) {
    uint32_t len = str_len_max(alias, max_len);
    uint32_t i;
    /* iis.c IISValidatePrivateResProperties(): Alias must be non-null and start with '/' */
    if (len == 0U || len >= max_len || alias[0] != (uint8_t)'/') {
        return 0U;
    }
    for (i = 0U; i < len; i++) {
        uint8_t c = alias[i];
        if (c < 0x20U || c == (uint8_t)'\\' || c == (uint8_t)':' ||
            c == (uint8_t)'*' || c == (uint8_t)'?' || c == (uint8_t)'"' ||
            c == (uint8_t)'<' || c == (uint8_t)'>' || c == (uint8_t)'|') {
            return 0U;
        }
        if (c == (uint8_t)'.' && i + 1U < len && alias[i + 1U] == (uint8_t)'.') {
            uint8_t prev = (i > 0U) ? alias[i - 1U] : (uint8_t)'/';
            uint8_t next = (i + 2U < len) ? alias[i + 2U] : (uint8_t)'/';
            if (prev == (uint8_t)'/' && next == (uint8_t)'/') {
                return 0U;
            }
        }
    }
    return 1U;
}

static void record_event(uint32_t level) {
    g_last_event_level = level;
    g_event_count++;
}

static void set_resource_status(uint32_t state, uint32_t checkpoint) {
    g_last_status_state = state;
    g_last_status_checkpoint = checkpoint;
}

static uint32_t lock_acquire(void) {
    if (g_lock_count == 0U) {
        return ERROR_TIMEOUT;
    }
    g_lock_count--;
    return ERROR_SUCCESS;
}

static void lock_release(void) {
    if (g_lock_count < MAX_LOCK_DEPTH) {
        g_lock_count++;
    }
}

/* Match ActualServiceName[] from iis.c plus extended SMTPSVC/NNTPSVC */
static uint32_t parse_service_type(const uint8_t *name, uint32_t max_len) {
    if (name == (const uint8_t *)0 || name[0] == 0U) {
        return INVALID_SERVICE;
    }
    if (str_icmp_max(name, g_svc_w3svc, max_len) == 0) {
        return WWW_SERVICE;
    }
    if (str_icmp_max(name, g_svc_msftpsvc, max_len) == 0) {
        return FTP_SERVICE;
    }
    if (str_icmp_max(name, g_svc_gophersvc, max_len) == 0) {
        return GOPHER_SERVICE;
    }
    if (str_icmp_max(name, g_svc_smtpsvc, max_len) == 0) {
        return SMTP_SERVICE;
    }
    if (str_icmp_max(name, g_svc_nntpsvc, max_len) == 0) {
        return NNTP_SERVICE;
    }
    return INVALID_SERVICE;
}

static const uint8_t *service_name_for_type(uint32_t service_type) {
    switch (service_type) {
    case WWW_SERVICE:
        return g_svc_w3svc;
    case FTP_SERVICE:
        return g_svc_msftpsvc;
    case GOPHER_SERVICE:
        return g_svc_gophersvc;
    case SMTP_SERVICE:
        return g_svc_smtpsvc;
    case NNTP_SERVICE:
        return g_svc_nntpsvc;
    default:
        return (const uint8_t *)0;
    }
}

static void zero_vr_entry(VR_ENTRY *vr) {
    zero_bytes((uint8_t *)vr, (uint32_t)sizeof(VR_ENTRY));
}

static void copy_vr_entry(VR_ENTRY *dst, const VR_ENTRY *src) {
    copy_bytes((uint8_t *)dst, (const uint8_t *)src, (uint32_t)sizeof(VR_ENTRY));
}

static void zero_resource_slot(IIS_RESOURCE_SLOT *slot) {
    zero_bytes((uint8_t *)slot, (uint32_t)sizeof(IIS_RESOURCE_SLOT));
}

/* Mirror of GetValidResource() from iis.c */
static IIS_RESOURCE_SLOT *get_valid_resource(uint32_t resid) {
    uint32_t idx;
    IIS_RESOURCE_SLOT *slot;
    if (resid == 0U || resid > MAX_IIS_RESOURCES) {
        record_event(LOG_ERROR);
        return (IIS_RESOURCE_SLOT *)0;
    }
    idx = resid - 1U;
    slot = &g_table[idx];
    if (slot->in_use == 0U || slot->index != resid) {
        record_event(LOG_ERROR);
        return (IIS_RESOURCE_SLOT *)0;
    }
    return slot;
}

/* Mirror of VerifyIISService() from iisutil.c */
static uint32_t verify_iis_service(IIS_RESOURCE_SLOT *slot, uint32_t is_alive_flag) {
    IIS_SERVICE_STATE *svc;
    uint32_t i;
    uint32_t match_found = 0U;
    uint32_t matching_entries = 0U;
    uint32_t vr_access_errors = 0U;

    if (slot->service_type >= MAX_EXT_SERVICE) {
        return 0U;
    }
    if (g_mngt_dll_loaded == 0U) {
        record_event(LOG_ERROR);
        return 0U;
    }
    svc = &g_services[slot->service_type];
    if (svc->scm_state != SERVICE_RUNNING) {
        record_event(LOG_ERROR);
        return 0U;
    }
    if (slot->has_virtual_root == 0U) {
        if (is_alive_flag != 0U) {
            record_event(LOG_ERROR);
        }
        return 0U;
    }

    for (i = 0U; i < MAX_VR_TABLE_PER_SVC; i++) {
        VR_ENTRY *e = &svc->entries[i];
        if (e->in_use == 0U) {
            continue;
        }
        if (str_icmp_max(slot->virtual_root.root, e->root, MAX_LENGTH_VIRTUAL_ROOT) == 0 &&
            str_icmp_max(slot->virtual_root.address, e->address, MAX_LENGTH_ROOT_ADDR) == 0) {
            match_found = 1U;
            matching_entries++;
            if (e->error_code != ERROR_SUCCESS) {
                vr_access_errors++;
                record_event(LOG_INFORMATION);
            }
        }
    }

    if (match_found == 0U) {
        if (is_alive_flag != 0U) {
            record_event(LOG_ERROR);
        }
        return 0U;
    }
    if (matching_entries != 1U) {
        record_event(LOG_ERROR);
        return 0U;
    }
    if (vr_access_errors != 0U) {
        return 0U;
    }
    return 1U;
}

/* Mirror of OffLineVirtualRoot() from iisutil.c */
static uint32_t offline_virtual_root(IIS_RESOURCE_SLOT *slot) {
    IIS_SERVICE_STATE *svc;
    uint32_t i;
    uint32_t matching = 0U;

    if (g_mngt_dll_loaded == 0U) {
        return ERROR_SERVICE_NOT_ACTIVE;
    }
    if (slot->service_type >= MAX_EXT_SERVICE) {
        return ERROR_INVALID_SERVICENAME;
    }
    svc = &g_services[slot->service_type];
    if (svc->scm_state != SERVICE_RUNNING) {
        return ERROR_SERVICE_NOT_ACTIVE;
    }
    if (slot->has_virtual_root == 0U) {
        record_event(LOG_ERROR);
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (slot->virtual_root.root[0] == 0U || slot->virtual_root.directory[0] == 0U) {
        record_event(LOG_ERROR);
        return ERROR_RESOURCE_NOT_FOUND;
    }

    for (i = 0U; i < MAX_VR_TABLE_PER_SVC; i++) {
        VR_ENTRY *e = &svc->entries[i];
        if (e->in_use == 0U) {
            continue;
        }
        if (str_icmp_max(e->root, slot->virtual_root.root, MAX_LENGTH_VIRTUAL_ROOT) == 0 &&
            str_icmp_max(e->address, slot->virtual_root.address, MAX_LENGTH_ROOT_ADDR) == 0) {
            zero_vr_entry(e);
            if (svc->vr_count > 0U) {
                svc->vr_count--;
            }
            matching++;
        }
    }

    if (matching > 0U) {
        /* SetIISInfo(): only set VirtualRoots field and flush memory cache */
        svc->field_control = FC_INET_INFO_VIRTUAL_ROOTS;
        svc->flush_count++;
    }
    return ERROR_SUCCESS;
}

/* Mirror of OnLineVirtualRoot() from iisutil.c */
static uint32_t online_virtual_root(IIS_RESOURCE_SLOT *slot) {
    IIS_SERVICE_STATE *svc;
    uint32_t i;
    uint32_t free_idx = MAX_VR_TABLE_PER_SVC;

    if (g_mngt_dll_loaded == 0U) {
        return ERROR_SERVICE_NOT_ACTIVE;
    }
    if (slot->service_type >= MAX_EXT_SERVICE) {
        return ERROR_INVALID_SERVICENAME;
    }
    svc = &g_services[slot->service_type];
    if (svc->scm_state != SERVICE_RUNNING) {
        return ERROR_SERVICE_NOT_ACTIVE;
    }
    if (slot->has_virtual_root == 0U) {
        record_event(LOG_ERROR);
        return ERROR_RESOURCE_NOT_FOUND;
    }

    /* Duplicate / already online check */
    if (verify_iis_service(slot, 0U) != 0U) {
        record_event(LOG_INFORMATION);
        return ERROR_SUCCESS;
    }

    for (i = 0U; i < MAX_VR_TABLE_PER_SVC; i++) {
        if (svc->entries[i].in_use == 0U) {
            free_idx = i;
            break;
        }
    }
    if (free_idx >= MAX_VR_TABLE_PER_SVC) {
        record_event(LOG_ERROR);
        return ERROR_RESOURCE_NOT_FOUND;
    }

    copy_vr_entry(&svc->entries[free_idx], &slot->virtual_root);
    svc->entries[free_idx].in_use = 1U;
    svc->vr_count++;
    svc->field_control = FC_INET_INFO_VIRTUAL_ROOTS;
    svc->flush_count++;

    if (verify_iis_service(slot, 0U) == 0U) {
        (void)offline_virtual_root(slot);
        record_event(LOG_ERROR);
        return ERROR_RESOURCE_NOT_AVAILABLE;
    }
    return ERROR_SUCCESS;
}

static uint32_t online_virtual_root_exclusive(IIS_RESOURCE_SLOT *slot) {
    uint32_t status = lock_acquire();
    if (status != ERROR_SUCCESS) {
        return status;
    }
    status = online_virtual_root(slot);
    lock_release();
    return status;
}

static uint32_t offline_virtual_root_exclusive(IIS_RESOURCE_SLOT *slot) {
    uint32_t status = lock_acquire();
    if (status != ERROR_SUCCESS) {
        return status;
    }
    status = offline_virtual_root(slot);
    lock_release();
    return status;
}

/* Mirror of IISValidateUniqueProperties() from iis.c */
static uint32_t check_unique_alias(uint32_t self_resid, const IIS_PARAMS_BUF *params) {
    uint32_t i;
    if (params->alias[0] == 0U || params->service_name[0] == 0U) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0U; i < MAX_IIS_RESOURCES; i++) {
        IIS_RESOURCE_SLOT *other = &g_table[i];
        if (other->in_use == 0U || other->index == self_resid) {
            continue;
        }
        if (str_icmp_max(other->params.alias, params->alias, MAX_LENGTH_VIRTUAL_ROOT) == 0 &&
            str_icmp_max(other->params.service_name, params->service_name, MAX_SVC_NAME_LEN) == 0 &&
            str_icmp_max(other->params.ip_address, params->ip_address, MAX_LENGTH_ROOT_ADDR) == 0) {
            return ERROR_DUP_NAME;
        }
    }
    return ERROR_SUCCESS;
}

/* Build VirtualRoot entry from IIS_PARAMS_BUF (mirror of IISReadParameters() from iis.c) */
static uint32_t build_virtual_root(IIS_RESOURCE_SLOT *slot) {
    uint32_t svc_type;

    if (slot->params.service_name[0] == 0U || slot->params.alias[0] == 0U) {
        return ERROR_INVALID_PARAMETER;
    }
    svc_type = parse_service_type(slot->params.service_name, MAX_SVC_NAME_LEN);
    if (svc_type == INVALID_SERVICE) {
        return ERROR_INVALID_SERVICENAME;
    }
    if (!is_valid_virtual_root_alias(slot->params.alias, MAX_LENGTH_VIRTUAL_ROOT)) {
        return ERROR_INVALID_DATA;
    }
    /* WWW_SERVICE requires an IP Address dependency (iis.c IISReadParameters()) */
    if (svc_type == WWW_SERVICE && slot->params.ip_address[0] == 0U) {
        return ERROR_INVALID_PARAMETER;
    }
    if (slot->params.directory[0] == 0U) {
        return ERROR_INVALID_PARAMETER;
    }

    slot->service_type = svc_type;
    zero_vr_entry(&slot->virtual_root);
    slot->virtual_root.in_use = 1U;
    copy_cstr(slot->virtual_root.root, MAX_LENGTH_VIRTUAL_ROOT,
              slot->params.alias, MAX_LENGTH_VIRTUAL_ROOT);
    copy_cstr(slot->virtual_root.directory, MAX_DIR_LEN,
              slot->params.directory, MAX_DIR_LEN);
    if (svc_type != GOPHER_SERVICE) {
        slot->virtual_root.access_mask = slot->params.access_mask;
    }
    if (svc_type == WWW_SERVICE) {
        copy_cstr(slot->virtual_root.address, MAX_LENGTH_ROOT_ADDR,
                  slot->params.ip_address, MAX_LENGTH_ROOT_ADDR);
    } else {
        slot->virtual_root.address[0] = 0U;
    }
    slot->virtual_root.account_name[0] = 0U;
    slot->virtual_root.error_code = ERROR_SUCCESS;
    slot->has_virtual_root = 1U;
    return ERROR_SUCCESS;
}

static uint32_t append_cstr(uint8_t *dst, uint32_t cap, uint32_t pos, const uint8_t *src, uint32_t max_src) {
    uint32_t i = 0U;
    while (i < max_src && src[i] != 0U) {
        if (pos + 1U >= cap) {
            return 0xFFFFFFFFU;
        }
        dst[pos++] = src[i++];
    }
    dst[pos] = 0U;
    return pos;
}

/* Format metabase key path: /LM/<ServiceName>/<InstanceName>[/ROOT<Alias>] */
static uint32_t format_metabase_path_internal(
    const uint8_t *service_name,
    const uint8_t *instance_name,
    const uint8_t *alias,
    uint8_t *out,
    uint32_t out_cap
) {
    uint32_t svc_type;
    const uint8_t *canonical_svc;
    uint32_t pos = 0U;

    if (out == (uint8_t *)0 || out_cap == 0U) {
        return 0U;
    }
    out[0] = 0U;

    svc_type = parse_service_type(service_name, MAX_SVC_NAME_LEN);
    if (svc_type == INVALID_SERVICE) {
        g_last_error = ERROR_INVALID_SERVICENAME;
        return 0U;
    }
    if (!is_valid_instance_name(instance_name, MAX_INSTANCE_NAME_LEN)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0U;
    }

    canonical_svc = service_name_for_type(svc_type);
    pos = append_cstr(out, out_cap, pos, g_lm_prefix, 8U);
    if (pos == 0xFFFFFFFFU) {
        g_last_error = ERROR_MORE_DATA;
        return 0U;
    }
    pos = append_cstr(out, out_cap, pos, canonical_svc, MAX_SVC_NAME_LEN);
    if (pos == 0xFFFFFFFFU) {
        g_last_error = ERROR_MORE_DATA;
        return 0U;
    }
    if (pos + 2U >= out_cap) {
        g_last_error = ERROR_MORE_DATA;
        return 0U;
    }
    out[pos++] = (uint8_t)'/';
    out[pos] = 0U;
    pos = append_cstr(out, out_cap, pos, instance_name, MAX_INSTANCE_NAME_LEN);
    if (pos == 0xFFFFFFFFU) {
        g_last_error = ERROR_MORE_DATA;
        return 0U;
    }

    if (alias != (const uint8_t *)0 && alias[0] != 0U) {
        if (!is_valid_virtual_root_alias(alias, MAX_LENGTH_VIRTUAL_ROOT)) {
            out[0] = 0U;
            g_last_error = ERROR_INVALID_DATA;
            return 0U;
        }
        pos = append_cstr(out, out_cap, pos, g_root_segment, 8U);
        if (pos == 0xFFFFFFFFU) {
            out[0] = 0U;
            g_last_error = ERROR_MORE_DATA;
            return 0U;
        }
        /* Avoid double slash when alias is "/" */
        if (!(alias[0] == (uint8_t)'/' && alias[1] == 0U)) {
            pos = append_cstr(out, out_cap, pos, alias, MAX_LENGTH_VIRTUAL_ROOT);
            if (pos == 0xFFFFFFFFU) {
                out[0] = 0U;
                g_last_error = ERROR_MORE_DATA;
                return 0U;
            }
        }
    }

    g_last_error = ERROR_SUCCESS;
    return pos;
}

static uint32_t write_required_dependencies(uint8_t *out, uint32_t out_cap) {
    uint32_t needed = (uint32_t)sizeof(g_ip_addr_resource_name);
    if (out == (uint8_t *)0 || out_cap < needed) {
        return needed;
    }
    copy_bytes(out, g_ip_addr_resource_name, needed);
    return needed;
}

static uint32_t write_private_prop_names(uint8_t *out, uint32_t out_cap) {
    uint32_t pos = 0U;
    uint32_t n;
    const uint8_t *props[5];
    uint32_t i;

    props[0] = g_param_servicename;
    props[1] = g_param_alias;
    props[2] = g_param_directory;
    props[3] = g_param_accessmask;
    props[4] = g_param_instancename;

    for (i = 0U; i < 5U; i++) {
        n = str_len_max(props[i], 32U) + 1U;
        if (out != (uint8_t *)0 && pos + n < out_cap) {
            copy_bytes(out + pos, props[i], n);
        }
        pos += n;
    }
    if (out != (uint8_t *)0 && pos < out_cap) {
        out[pos] = 0U;
    }
    return pos + 1U;
}

/* =========================================================================
 * Exported WASM API
 * ========================================================================= */

WASM_EXPORT uint32_t clusiis_init(void) {
    uint32_t i;
    zero_bytes((uint8_t *)g_services, (uint32_t)sizeof(g_services));
    zero_bytes((uint8_t *)g_table, (uint32_t)sizeof(g_table));
    zero_bytes(g_io_buf, MAX_IO_SCRATCH_LEN);
    zero_bytes(g_path_buf, MAX_METABASE_PATH_LEN);

    for (i = 0U; i < MAX_EXT_SERVICE; i++) {
        g_services[i].scm_state = SERVICE_RUNNING;
        g_services[i].field_control = 0U;
        g_services[i].flush_count = 0U;
        g_services[i].vr_count = 0U;
    }

    g_mngt_dll_loaded = 1U;
    g_lock_count = MAX_LOCK_DEPTH;
    g_last_error = ERROR_SUCCESS;
    g_last_event_level = LOG_INFORMATION;
    g_event_count = 0U;
    g_startup_version = CLRES_VERSION_V1_00;
    g_open_count = 0U;
    g_online_count = 0U;
    g_offline_count = 0U;
    g_terminate_count = 0U;
    g_last_status_state = CLUSTER_RESOURCE_OFFLINE;
    g_last_status_checkpoint = 0U;
    g_initialized = 1U;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusiis_get_io_buffer(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t clusiis_get_path_buffer(void) {
    return (uint32_t)(uintptr_t)g_path_buf;
}

WASM_EXPORT uint32_t clusiis_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t clusiis_get_constant(uint32_t which) {
    switch (which) {
    case 0U: return WWW_SERVICE;
    case 1U: return FTP_SERVICE;
    case 2U: return GOPHER_SERVICE;
    case 3U: return MAX_SERVICE;
    case 4U: return SMTP_SERVICE;
    case 5U: return NNTP_SERVICE;
    case 6U: return MAX_IIS_RESOURCES;
    case 7U: return MAX_LENGTH_VIRTUAL_ROOT;
    case 8U: return MAX_LENGTH_ROOT_ADDR;
    case 9U: return MAX_VIRTUAL_ROOT;
    case 10U: return MAX_OPEN_RETRY;
    case 11U: return MAX_ONLINE_RETRY;
    case 12U: return SERVER_START_DELAY;
    case 13U: return MAX_INET_SERVER_START_DELAY;
    case 14U: return MAX_MUTEX_WAIT;
    case 15U: return CLRES_VERSION_V1_00;
    case 16U: return g_open_count;
    case 17U: return g_online_count;
    case 18U: return g_offline_count;
    case 19U: return g_terminate_count;
    case 20U: return g_event_count;
    case 21U: return g_last_status_state;
    case 22U: return g_last_status_checkpoint;
    default: return 0xFFFFFFFFU;
    }
}

WASM_EXPORT uint32_t clusiis_set_mngt_dll_loaded(uint32_t loaded) {
    g_mngt_dll_loaded = (loaded != 0U) ? 1U : 0U;
    return g_mngt_dll_loaded ? ERROR_SUCCESS : ERROR_SERVICE_NOT_ACTIVE;
}

WASM_EXPORT uint32_t clusiis_is_mngt_dll_loaded(void) {
    return g_mngt_dll_loaded ? ERROR_SUCCESS : ERROR_SERVICE_NOT_ACTIVE;
}

WASM_EXPORT uint32_t clusiis_set_service_state(uint32_t service_type, uint32_t scm_state) {
    if (service_type >= MAX_EXT_SERVICE) {
        return ERROR_INVALID_SERVICENAME;
    }
    g_services[service_type].scm_state = scm_state;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusiis_get_service_vr_count(uint32_t service_type) {
    if (service_type >= MAX_EXT_SERVICE) {
        return 0xFFFFFFFFU;
    }
    return g_services[service_type].vr_count;
}

WASM_EXPORT uint32_t clusiis_get_service_flush_count(uint32_t service_type) {
    if (service_type >= MAX_EXT_SERVICE) {
        return 0xFFFFFFFFU;
    }
    return g_services[service_type].flush_count;
}

WASM_EXPORT uint32_t clusiis_get_inet_service_id(uint32_t service_type) {
    if (service_type >= MAX_EXT_SERVICE) {
        return 0U;
    }
    return g_inet_service_id[service_type];
}

/* Mirror of Startup() from iis.c */
WASM_EXPORT uint32_t clusiis_startup(uint32_t res_type_ptr, uint32_t min_ver, uint32_t max_ver) {
    const uint8_t *res_type = (const uint8_t *)(uintptr_t)res_type_ptr;
    if (g_initialized == 0U) {
        (void)clusiis_init();
    }
    if (res_type == (const uint8_t *)0 ||
        str_icmp_max(res_type, g_iis_resource_name, 64U) != 0) {
        g_last_error = ERROR_UNKNOWN_REVISION;
        return ERROR_UNKNOWN_REVISION;
    }
    if (min_ver <= CLRES_VERSION_V1_00 && max_ver >= CLRES_VERSION_V1_00) {
        g_startup_version = CLRES_VERSION_V1_00;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    g_last_error = ERROR_REVISION_MISMATCH;
    return ERROR_REVISION_MISMATCH;
}

/* Validate IIS service type name (W3SVC, MSFTPSVC, GOPHERSVC, SMTPSVC, NNTPSVC) */
WASM_EXPORT uint32_t clusiis_validate_service_type(uint32_t svc_name_ptr) {
    const uint8_t *name = (const uint8_t *)(uintptr_t)svc_name_ptr;
    return parse_service_type(name, MAX_SVC_NAME_LEN);
}

/* Validate virtual root alias path */
WASM_EXPORT uint32_t clusiis_validate_alias(uint32_t alias_ptr) {
    const uint8_t *alias = (const uint8_t *)(uintptr_t)alias_ptr;
    return is_valid_virtual_root_alias(alias, MAX_LENGTH_VIRTUAL_ROOT);
}

/* Validate numeric IIS instance name (e.g. "1", "2") */
WASM_EXPORT uint32_t clusiis_validate_instance_name(uint32_t inst_ptr) {
    const uint8_t *inst = (const uint8_t *)(uintptr_t)inst_ptr;
    return is_valid_instance_name(inst, MAX_INSTANCE_NAME_LEN);
}

/* Format metabase key path into g_path_buf; returns string length or 0 on error */
WASM_EXPORT uint32_t clusiis_format_metabase_path(uint32_t svc_ptr, uint32_t inst_ptr, uint32_t alias_ptr) {
    const uint8_t *svc = (const uint8_t *)(uintptr_t)svc_ptr;
    const uint8_t *inst = (const uint8_t *)(uintptr_t)inst_ptr;
    const uint8_t *alias = (const uint8_t *)(uintptr_t)alias_ptr;
    return format_metabase_path_internal(svc, inst, alias, g_path_buf, MAX_METABASE_PATH_LEN);
}

/* Mirror of IISOpen() from iis.c; returns 1..MAX_IIS_RESOURCES or 0 on error */
WASM_EXPORT uint32_t clusiis_open(uint32_t res_name_ptr, uint32_t res_handle) {
    uint32_t i;
    const uint8_t *res_name = (const uint8_t *)(uintptr_t)res_name_ptr;
    if (g_initialized == 0U) {
        (void)clusiis_init();
    }
    for (i = 0U; i < MAX_IIS_RESOURCES; i++) {
        if (g_table[i].in_use == 0U) {
            IIS_RESOURCE_SLOT *slot = &g_table[i];
            zero_resource_slot(slot);
            slot->in_use = 1U;
            slot->index = i + 1U;
            slot->resource_handle = res_handle;
            slot->service_type = INVALID_SERVICE;
            slot->state = CLUSTER_RESOURCE_OFFLINE;
            slot->params.access_mask = PARAM_DEFAULT_ACCESSMASK;
            copy_cstr(slot->params.instance_name, MAX_INSTANCE_NAME_LEN, (const uint8_t *)"1", 2U);
            slot->prop_flags = PROP_FLAG_INSTANCENAME;
            if (res_name != (const uint8_t *)0) {
                copy_cstr(slot->resource_name, MAX_RES_NAME_LEN, res_name, MAX_RES_NAME_LEN);
            }
            g_open_count++;
            g_last_error = ERROR_SUCCESS;
            record_event(LOG_INFORMATION);
            return slot->index;
        }
    }
    g_last_error = ERROR_RESOURCE_NOT_FOUND;
    record_event(LOG_ERROR);
    return 0U;
}

/* Set a string property (ServiceName, InstanceName, Alias, Directory, IpAddress) */
WASM_EXPORT uint32_t clusiis_set_property_str(uint32_t resid, uint32_t prop_id, uint32_t val_ptr) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    const uint8_t *val = (const uint8_t *)(uintptr_t)val_ptr;
    IIS_PARAMS_BUF candidate;
    uint32_t status;

    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (val == (const uint8_t *)0) {
        return ERROR_INVALID_PARAMETER;
    }

    copy_bytes((uint8_t *)&candidate, (const uint8_t *)&slot->params, (uint32_t)sizeof(IIS_PARAMS_BUF));

    switch (prop_id) {
    case PROP_FLAG_SERVICENAME:
        if (parse_service_type(val, MAX_SVC_NAME_LEN) == INVALID_SERVICE) {
            return ERROR_INVALID_SERVICENAME;
        }
        copy_cstr(candidate.service_name, MAX_SVC_NAME_LEN, val, MAX_SVC_NAME_LEN);
        break;
    case PROP_FLAG_INSTANCENAME:
        if (!is_valid_instance_name(val, MAX_INSTANCE_NAME_LEN)) {
            return ERROR_INVALID_DATA;
        }
        copy_cstr(candidate.instance_name, MAX_INSTANCE_NAME_LEN, val, MAX_INSTANCE_NAME_LEN);
        break;
    case PROP_FLAG_ALIAS:
        if (!is_valid_virtual_root_alias(val, MAX_LENGTH_VIRTUAL_ROOT)) {
            return ERROR_INVALID_DATA;
        }
        copy_cstr(candidate.alias, MAX_LENGTH_VIRTUAL_ROOT, val, MAX_LENGTH_VIRTUAL_ROOT);
        break;
    case PROP_FLAG_DIRECTORY:
        if (val[0] == 0U) {
            return ERROR_INVALID_DATA;
        }
        copy_cstr(candidate.directory, MAX_DIR_LEN, val, MAX_DIR_LEN);
        break;
    case PROP_FLAG_IPADDRESS:
        copy_cstr(candidate.ip_address, MAX_LENGTH_ROOT_ADDR, val, MAX_LENGTH_ROOT_ADDR);
        break;
    default:
        return ERROR_INVALID_PARAMETER;
    }

    if (candidate.service_name[0] != 0U && candidate.alias[0] != 0U) {
        status = check_unique_alias(resid, &candidate);
        if (status != ERROR_SUCCESS) {
            g_last_error = status;
            return status;
        }
    }

    copy_bytes((uint8_t *)&slot->params, (const uint8_t *)&candidate, (uint32_t)sizeof(IIS_PARAMS_BUF));
    slot->prop_flags |= prop_id;
    slot->service_type = parse_service_type(slot->params.service_name, MAX_SVC_NAME_LEN);

    /* iis.c IISSetPrivateResProperties(): return ERROR_RESOURCE_PROPERTIES_STORED if online */
    if (slot->state == CLUSTER_RESOURCE_ONLINE || slot->state == CLUSTER_RESOURCE_ONLINE_PENDING) {
        g_last_error = ERROR_RESOURCE_PROPERTIES_STORED;
        return ERROR_RESOURCE_PROPERTIES_STORED;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusiis_set_access_mask(uint32_t resid, uint32_t access_mask) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot->params.access_mask = access_mask;
    slot->prop_flags |= PROP_FLAG_ACCESSMASK;
    if (slot->state == CLUSTER_RESOURCE_ONLINE || slot->state == CLUSTER_RESOURCE_ONLINE_PENDING) {
        return ERROR_RESOURCE_PROPERTIES_STORED;
    }
    return ERROR_SUCCESS;
}

/* Format metabase path for an opened resource into g_path_buf */
WASM_EXPORT uint32_t clusiis_get_resource_metabase_path(uint32_t resid) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    if (slot == (IIS_RESOURCE_SLOT *)0) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0U;
    }
    return format_metabase_path_internal(
        slot->params.service_name,
        slot->params.instance_name,
        slot->params.alias,
        g_path_buf,
        MAX_METABASE_PATH_LEN
    );
}

/* Mirror of IISOnline() + IISOnlineThread() synchronous state transition */
WASM_EXPORT uint32_t clusiis_online(uint32_t resid) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    uint32_t status;

    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    slot->state = CLUSTER_RESOURCE_ONLINE_PENDING;
    slot->checkpoint = 1U;
    set_resource_status(CLUSTER_RESOURCE_ONLINE_PENDING, 1U);

    status = clusiis_is_mngt_dll_loaded();
    if (status != ERROR_SUCCESS) {
        slot->state = CLUSTER_RESOURCE_FAILED;
        slot->last_error = status;
        set_resource_status(CLUSTER_RESOURCE_FAILED, 1U);
        record_event(LOG_ERROR);
        return ERROR_SERVICE_NOT_ACTIVE;
    }

    status = build_virtual_root(slot);
    if (status != ERROR_SUCCESS) {
        slot->state = CLUSTER_RESOURCE_FAILED;
        slot->last_error = status;
        set_resource_status(CLUSTER_RESOURCE_FAILED, 1U);
        record_event(LOG_ERROR);
        return status;
    }

    status = online_virtual_root_exclusive(slot);
    if (status != ERROR_SUCCESS) {
        slot->state = CLUSTER_RESOURCE_FAILED;
        slot->last_error = status;
        set_resource_status(CLUSTER_RESOURCE_FAILED, 1U);
        record_event(LOG_ERROR);
        return status;
    }

    slot->state = CLUSTER_RESOURCE_ONLINE;
    slot->last_error = ERROR_SUCCESS;
    set_resource_status(CLUSTER_RESOURCE_ONLINE, 1U);
    g_online_count++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Mirror of IISTerminate() from iis.c */
WASM_EXPORT uint32_t clusiis_terminate(uint32_t resid) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    uint32_t status = ERROR_SUCCESS;

    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (slot->state == CLUSTER_RESOURCE_ONLINE_PENDING || slot->state == CLUSTER_RESOURCE_ONLINE) {
        status = offline_virtual_root_exclusive(slot);
        if (status != ERROR_SUCCESS) {
            record_event(LOG_ERROR);
        }
    }
    slot->state = CLUSTER_RESOURCE_OFFLINE;
    slot->has_virtual_root = 0U;
    zero_vr_entry(&slot->virtual_root);
    set_resource_status(CLUSTER_RESOURCE_OFFLINE, 0U);
    g_terminate_count++;
    g_last_error = status;
    return status;
}

/* Mirror of IISOffline() from iis.c (calls Terminate and returns ERROR_SUCCESS) */
WASM_EXPORT uint32_t clusiis_offline(uint32_t resid) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    (void)clusiis_terminate(resid);
    g_offline_count++;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* Mirror of IISLooksAlive() from iis.c (checks SCM service state == SERVICE_RUNNING) */
WASM_EXPORT uint32_t clusiis_looks_alive(uint32_t resid) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return 0U;
    }
    if (slot->service_type >= MAX_EXT_SERVICE) {
        return 0U;
    }
    if (g_services[slot->service_type].scm_state == SERVICE_RUNNING) {
        return 1U;
    }
    record_event(LOG_INFORMATION);
    return 0U;
}

/* Mirror of IISIsAlive() from iis.c (calls VerifyIISService with IsAliveFlag=TRUE) */
WASM_EXPORT uint32_t clusiis_is_alive(uint32_t resid) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return 0U;
    }
    return verify_iis_service(slot, 1U);
}

/* Mirror of IISClose() from iis.c */
WASM_EXPORT uint32_t clusiis_close(uint32_t resid) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    zero_resource_slot(slot);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t clusiis_get_resource_state(uint32_t resid) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return CLUSTER_RESOURCE_FAILED;
    }
    return slot->state;
}

/* Mirror of IISResourceControl() from iis.c; writes output to g_io_buf */
WASM_EXPORT uint32_t clusiis_resource_control(uint32_t resid, uint32_t control_code, uint32_t out_cap) {
    IIS_RESOURCE_SLOT *slot = get_valid_resource(resid);
    uint32_t needed;
    if (slot == (IIS_RESOURCE_SLOT *)0) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (out_cap > MAX_IO_SCRATCH_LEN) {
        out_cap = MAX_IO_SCRATCH_LEN;
    }
    switch (control_code) {
    case CLUSCTL_RESOURCE_UNKNOWN:
        return ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_GET_REQUIRED_DEPENDENCIES:
        needed = write_required_dependencies(g_io_buf, out_cap);
        return (out_cap < needed) ? ERROR_MORE_DATA : ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES:
        needed = write_private_prop_names(g_io_buf, out_cap);
        return (out_cap < needed) ? ERROR_MORE_DATA : ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES:
        return clusiis_get_resource_metabase_path(resid) > 0U ? ERROR_SUCCESS : g_last_error;
    case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES:
        if (slot->params.service_name[0] == 0U ||
            parse_service_type(slot->params.service_name, MAX_SVC_NAME_LEN) == INVALID_SERVICE ||
            !is_valid_virtual_root_alias(slot->params.alias, MAX_LENGTH_VIRTUAL_ROOT)) {
            return ERROR_INVALID_DATA;
        }
        return check_unique_alias(resid, &slot->params);
    case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES:
        if (slot->state == CLUSTER_RESOURCE_ONLINE || slot->state == CLUSTER_RESOURCE_ONLINE_PENDING) {
            return ERROR_RESOURCE_PROPERTIES_STORED;
        }
        return ERROR_SUCCESS;
    default:
        return ERROR_INVALID_FUNCTION;
    }
}

/* Mirror of IISResourceTypeControl() from iis.c; writes output to g_io_buf */
WASM_EXPORT uint32_t clusiis_resource_type_control(uint32_t control_code, uint32_t out_cap) {
    uint32_t needed;
    if (out_cap > MAX_IO_SCRATCH_LEN) {
        out_cap = MAX_IO_SCRATCH_LEN;
    }
    switch (control_code) {
    case CLUSCTL_RESOURCE_TYPE_UNKNOWN:
        return ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_TYPE_GET_REQUIRED_DEPENDENCIES:
        needed = write_required_dependencies(g_io_buf, out_cap);
        return (out_cap < needed) ? ERROR_MORE_DATA : ERROR_SUCCESS;
    case CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES:
        needed = write_private_prop_names(g_io_buf, out_cap);
        return (out_cap < needed) ? ERROR_MORE_DATA : ERROR_SUCCESS;
    default:
        return ERROR_INVALID_FUNCTION;
    }
}

/* Helper to copy static canonical strings into g_io_buf for inspection */
WASM_EXPORT uint32_t clusiis_get_canonical_name(uint32_t which) {
    const uint8_t *src = (const uint8_t *)0;
    switch (which) {
    case 0U: src = g_iis_resource_name; break;
    case 1U: src = g_ip_addr_resource_name; break;
    case 2U: src = g_mngt_dll_name; break;
    case 3U: src = g_semaphore_name; break;
    default:
        g_io_buf[0] = 0U;
        return 0U;
    }
    return copy_cstr(g_io_buf, MAX_IO_SCRATCH_LEN, src, MAX_IO_SCRATCH_LEN);
}
