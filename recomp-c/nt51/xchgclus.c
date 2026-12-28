/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Exchange Resource DLL
 * (xchgclus.dll).
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   base/cluster/resdll/exchange/boclus.c   (Startup, ExchangeFunctionTable)
 *   base/cluster/resdll/exchange/bosvc.c    (XchgOnlineThread, XchgOpen,
 *                                            XchgOnline, XchgTerminate,
 *                                            XchgOffline, XchgIsAlive,
 *                                            XchgLooksAlive, XchgClose,
 *                                            XchgVerifyService, XchgOpenSvc,
 *                                            XchgSetSvcEnv)
 *   base/cluster/resdll/exchange/bosvc.h    (LOCAL_SERVICES, SERVICE_INFO,
 *                                            MAX_INDEPENDENT_SERVICES,
 *                                            MAX_PROVIDOR_SERVICES,
 *                                            SERVICE_INFOLIST, COMMON_RESOURCE)
 *   base/cluster/resdll/exchange/xchgclus.h (RESOURCE_NAME, SYNC_VALUE_COUNT,
 *                                            ENVIRONMENT, COMMON_MUTEX,
 *                                            EXCHANGE_RESOURCE_NAME)
 *   base/cluster/resdll/exchange/xchgdat.h  (ServiceInfoList, RegSyncCount,
 *                                            RegSync)
 *   public/sdk/inc/clusapi.h                (CLUSTER_RESOURCE_STATE, CLUSCTL_*)
 *   public/sdk/inc/resapi.h                 (CLRES_VERSION_V1_00)
 *   public/sdk/inc/winsvc.h                 (SERVICE_*, SERVICE_CONTROL_*)
 *   public/sdk/inc/winnt.h                  (SERVICE_DEMAND_START)
 *   public/sdk/inc/winerror.h               (ERROR_*)
 *
 * Plain ASCII only, no heap allocation, no libc/builtins, no 64-bit arithmetic.
 */

typedef unsigned char  uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int   uint32_t;
typedef unsigned int   uintptr_t;
typedef int            int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* --------------------------------------------------------------------------
 * Constants from bosvc.h, xchgclus.h, xchgdat.h
 * -------------------------------------------------------------------------- */
#define MAX_INDEPENDENT_SERVICES    5u   /* bosvc.h */
#define MAX_PROVIDOR_SERVICES       3u   /* bosvc.h */
#define SERVICE_NAME_MAX            32u  /* bosvc.h: WCHAR SERVICE_NAME[32] */
#define SYNC_VALUE_COUNT            4u   /* xchgclus.h */
#define ENVIRONMENT_ENABLED         1u   /* xchgclus.h: ENVIRONMENT 1 */

/* resapi.h */
#define CLRES_VERSION_V1_00         0x00000100u

/* clusapi.h: CLUSTER_RESOURCE_STATE */
#define CLUSTER_RESOURCE_STATE_UNKNOWN   0xFFFFFFFFu
#define CLUSTER_RESOURCE_INHERITED       0u
#define CLUSTER_RESOURCE_INITIALIZING    1u
#define CLUSTER_RESOURCE_ONLINE          2u
#define CLUSTER_RESOURCE_OFFLINE         3u
#define CLUSTER_RESOURCE_FAILED          4u
#define CLUSTER_RESOURCE_PENDING         128u
#define CLUSTER_RESOURCE_ONLINE_PENDING  129u
#define CLUSTER_RESOURCE_OFFLINE_PENDING 130u

/* clusapi.h: control code builder */
#define CLUS_OBJECT_RESOURCE             1u
#define CLUS_ACCESS_ANY                  0u
#define CLUS_ACCESS_READ                 1u
#define CLUS_ACCESS_WRITE                2u
#define CLUS_NO_MODIFY                   0u
#define CLUS_MODIFY                      1u

#define CLCTL_EXTERNAL_CODE(fn, acc, mod) \
    (((acc) << 0) | ((fn) << 2) | ((mod) << 22))

#define CLUSCTL_RESOURCE_ADD_REGISTRY_CHECKPOINT \
    ((CLUS_OBJECT_RESOURCE << 24) | CLCTL_EXTERNAL_CODE(40u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_DELETE_REGISTRY_CHECKPOINT \
    ((CLUS_OBJECT_RESOURCE << 24) | CLCTL_EXTERNAL_CODE(41u, CLUS_ACCESS_WRITE, CLUS_MODIFY))
#define CLUSCTL_RESOURCE_GET_REGISTRY_CHECKPOINTS \
    ((CLUS_OBJECT_RESOURCE << 24) | CLCTL_EXTERNAL_CODE(42u, CLUS_ACCESS_READ, CLUS_NO_MODIFY))

/* winsvc.h & winnt.h */
#define SERVICE_NO_CHANGE                0xFFFFFFFFu
#define SERVICE_DEMAND_START             3u
#define SERVICE_AUTO_START               2u

#define SERVICE_CONTROL_NONE             0u
#define SERVICE_CONTROL_STOP             1u
#define SERVICE_CONTROL_INTERROGATE      4u

#define SERVICE_STOPPED                  1u
#define SERVICE_START_PENDING            2u
#define SERVICE_STOP_PENDING             3u
#define SERVICE_RUNNING                  4u

/* winerror.h */
#define ERROR_SUCCESS                    0u
#define ERROR_INVALID_FUNCTION           1u
#define ERROR_NOT_ENOUGH_MEMORY          8u
#define ERROR_INVALID_PARAMETER          87u
#define ERROR_IO_PENDING                 997u
#define ERROR_SERVICE_ALREADY_RUNNING    1056u
#define ERROR_SERVICE_NOT_ACTIVE         1062u
#define ERROR_EXCEPTION_IN_SERVICE       1064u
#define ERROR_PROCESS_ABORTED            1067u
#define ERROR_SERVICE_NEVER_STARTED      1077u
#define ERROR_UNKNOWN_REVISION           1305u
#define ERROR_REVISION_MISMATCH          1306u
#define ERROR_RESOURCE_NOT_FOUND         5007u

/* bosvc.c timing constants */
#define XCHG_ONLINE_POLL_MS              250u    /* bosvc.c: Sleep(250) */
#define XCHG_TERMINATE_TIMEOUT_MS        30000u  /* bosvc.c: retryTime = 30*1000 */
#define XCHG_TERMINATE_RETRY_TICK_MS     300u    /* bosvc.c: retryTick = 300 */

/* bosvc.c log levels */
#define LOG_ERROR                        1u
#define LOG_INFORMATION                  2u

/* Internal log event codes */
#define EV_STARTUP_OK                    1u
#define EV_STARTUP_BAD_TYPE              2u
#define EV_STARTUP_BAD_VERSION           3u
#define EV_OPEN_OK                       10u
#define EV_OPEN_MUTEX_EXISTS             11u
#define EV_OPEN_NO_MEM                   12u
#define EV_OPEN_ADD_CHECKPOINT           13u
#define EV_ONLINE_ENV_SET                20u
#define EV_ONLINE_ENV_FAILED             21u
#define EV_ONLINE_OPEN_SVC_FAILED        22u
#define EV_ONLINE_START_SVC_FAILED       23u
#define EV_ONLINE_QUERY_FAILED           24u
#define EV_ONLINE_NEVER_STARTED          25u
#define EV_ONLINE_SUCCESS                26u
#define EV_OFFLINE_REQUEST               30u
#define EV_OFFLINE_STOPPED               31u
#define EV_OFFLINE_DIED                  32u
#define EV_OFFLINE_RETRY                 33u
#define EV_OFFLINE_TIMEOUT               34u
#define EV_VERIFY_QUERY_FAILED           40u
#define EV_VERIFY_BAD_STATE              41u
#define EV_CLOSE_REQUEST                 50u

/* ExchangeFunctionTable present bitmask (boclus.c / bosvc.c) */
#define FN_OPEN                          (1u << 0)
#define FN_CLOSE                         (1u << 1)
#define FN_ONLINE                        (1u << 2)
#define FN_OFFLINE                       (1u << 3)
#define FN_TERMINATE                     (1u << 4)
#define FN_LOOKSALIVE                    (1u << 5)
#define FN_ISALIVE                       (1u << 6)
/* Arbitrate, Release, ResControl, ResTypeControl are NULL in ExchangeFunctionTable */

/* Unique tracked services in xchgdat.h */
#define MAX_UNIQUE_SERVICES              8u
#define MAX_REG_CHECKPOINTS              8u
#define MAX_LOG_ENTRIES                  32u
#define MAX_ORDER_TRACE                  32u
#define MAX_PATH_LEN                     64u
#define MAX_RES_NAME_LEN                 64u
#define MAX_NETNAME_LEN                  32u
#define MAX_ENV_LEN                      64u

/* Termination phase states */
#define TERM_IDLE                        0u
#define TERM_ACTIVE                      1u
#define TERM_DONE                        2u

/* Online thread phase states */
#define ONLINE_IDLE                      0u
#define ONLINE_PENDING                   1u
#define ONLINE_DONE                      2u
#define ONLINE_FAILED                    3u

/* Exported scratch buffer for string getters */
static uint8_t g_io_buf[128];

/* --------------------------------------------------------------------------
 * Static string helpers (no libc, no builtins)
 * -------------------------------------------------------------------------- */
static uint8_t xchg_tolower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static int32_t xchg_strcmpi(const uint8_t *a, const uint8_t *b) {
    uint32_t i = 0u;
    for (;;) {
        uint8_t ca = xchg_tolower(a[i]);
        uint8_t cb = xchg_tolower(b[i]);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        if (ca == 0u) {
            return 0;
        }
        i++;
    }
}

static void xchg_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t xchg_copy_str(uint8_t *dst, uint32_t dst_cap, const uint8_t *src) {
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

static uint32_t xchg_copy_ascii_cstr(uint8_t *dst, uint32_t dst_cap, const char *src) {
    uint32_t i = 0u;
    if (dst_cap == 0u) {
        return 0u;
    }
    while (i + 1u < dst_cap && src[i] != '\0') {
        dst[i] = (uint8_t)src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

/* --------------------------------------------------------------------------
 * Static NT 5.1 Exchange metadata from xchgclus.h, bosvc.h, xchgdat.h
 * -------------------------------------------------------------------------- */
typedef struct {
    char name[SERVICE_NAME_MAX];
    uint32_t dep_count;
    char providers[MAX_PROVIDOR_SERVICES][SERVICE_NAME_MAX];
} XchgServiceInfo;

typedef struct {
    uint32_t max_svc_count;
    XchgServiceInfo info[MAX_INDEPENDENT_SERVICES];
} XchgServiceInfoList;

/* Exact ServiceInfoList from xchgdat.h */
static const XchgServiceInfoList g_service_info_list = {
    2u,
    {
        { "MsExchangeMTA", 2u, { "MSExchangeDS", "MSExchangeSA", "" } },
        { "MsExchangeIS",  2u, { "MSExchangeDS", "MSExchangeSA", "" } },
        { "",              0u, { "", "", "" } },
        { "",              0u, { "", "", "" } },
        { "",              0u, { "", "", "" } }
    }
};

/* Exact RegSync paths from xchgdat.h */
static const char g_reg_sync[SYNC_VALUE_COUNT][MAX_PATH_LEN] = {
    "System\\CurrentControlSet\\Services\\MSExchangeSA",
    "System\\CurrentControlSet\\Services\\MSExchangeDS",
    "System\\CurrentControlSet\\Services\\MSExchangeIS",
    "System\\CurrentControlSet\\Services\\MSExchangeMTA"
};

static const char g_exchange_resource_name[] = "Exchange";                      /* xchgclus.h */
static const char g_common_mutex_name[]      = "Cluster$ExchangeMutex";         /* xchgclus.h */
static const char g_local_services_path[]    = "System\\CurrentControlSet\\Services"; /* bosvc.h */

/* --------------------------------------------------------------------------
 * Simulated SCM state (one entry per unique service name)
 * -------------------------------------------------------------------------- */
typedef struct {
    uint8_t  name[SERVICE_NAME_MAX];
    uint32_t current_state;     /* SERVICE_STOPPED / START_PENDING / RUNNING / STOP_PENDING */
    uint32_t start_mode;        /* SERVICE_AUTO_START / SERVICE_DEMAND_START */
    uint32_t start_error;       /* Error injected on StartServiceW */
    uint32_t query_error;       /* Error injected on QueryServiceStatus */
    uint32_t control_error;     /* Error injected on ControlService */
    uint32_t env_error;         /* Error injected on XchgSetSvcEnv */
    uint32_t env_set_count;     /* Count of Environment writes */
    uint32_t last_control;      /* SERVICE_CONTROL_STOP / INTERROGATE */
    uint32_t start_calls;
    uint32_t stop_calls;
    uint32_t interrogate_calls;
    uint32_t active;
} XchgScmService;

/* --------------------------------------------------------------------------
 * Resource state (mirrors COMMON_RESOURCE in bosvc.h)
 * -------------------------------------------------------------------------- */
typedef struct {
    uint32_t in_use;
    uint32_t resid;
    uint32_t online;
    uint32_t resource_state;
    uint32_t checkpoint_seq;
    uint32_t wait_hint;
    uint32_t service_count;
    uint32_t handle_open[MAX_INDEPENDENT_SERVICES][1u + MAX_PROVIDOR_SERVICES];
    uint32_t handle_scm_idx[MAX_INDEPENDENT_SERVICES][1u + MAX_PROVIDOR_SERVICES];
    uint8_t  resource_name[MAX_RES_NAME_LEN];
    uint8_t  net_name[MAX_NETNAME_LEN];
    uint8_t  env_block[MAX_ENV_LEN];
} XchgCommonResource;

typedef struct {
    uint32_t level;
    uint32_t code;
    uint32_t detail;
} XchgLogEntry;

/* Global state */
static uint32_t           g_started = 0u;
static uint32_t           g_sc_handle_open = 0u;
static uint32_t           g_common_mutex_held = 0u;
static uint32_t           g_last_status = ERROR_SUCCESS;
static uint32_t           g_next_resid = 1u;
static XchgCommonResource g_res;
static XchgScmService     g_scm[MAX_UNIQUE_SERVICES];
static uint32_t           g_scm_count = 0u;

/* Registry checkpoints stored for the resource */
static uint8_t  g_checkpoints[MAX_REG_CHECKPOINTS][MAX_PATH_LEN];
static uint32_t g_checkpoint_count = 0u;

/* Online thread poll state machine */
static uint32_t g_online_phase = ONLINE_IDLE;
static uint32_t g_online_svc_idx = 0u;
static uint32_t g_online_elapsed_ms = 0u;
static uint32_t g_online_poll_count = 0u;
static uint32_t g_start_order[MAX_ORDER_TRACE];
static uint32_t g_start_order_count = 0u;

/* Terminate / offline reverse-dependency state machine */
static uint32_t g_term_phase = TERM_IDLE;
static uint32_t g_term_svc_idx = 0u;
static uint32_t g_term_dep_step = 0u;
static uint32_t g_term_did_stop = 0u;
static int32_t  g_term_retry_remaining_ms = (int32_t)XCHG_TERMINATE_TIMEOUT_MS;
static uint32_t g_term_poll_count = 0u;
static uint32_t g_stop_order[MAX_ORDER_TRACE];
static uint32_t g_stop_order_count = 0u;

/* Event log ring */
static XchgLogEntry g_log[MAX_LOG_ENTRIES];
static uint32_t     g_log_count = 0u;

/* --------------------------------------------------------------------------
 * Internal helpers
 * -------------------------------------------------------------------------- */
static void xchg_log(uint32_t level, uint32_t code, uint32_t detail) {
    if (g_log_count < MAX_LOG_ENTRIES) {
        g_log[g_log_count].level = level;
        g_log[g_log_count].code = code;
        g_log[g_log_count].detail = detail;
        g_log_count++;
    }
}

static uint32_t xchg_scm_find_or_add(const uint8_t *name) {
    uint32_t i;
    for (i = 0u; i < g_scm_count; i++) {
        if (xchg_strcmpi(g_scm[i].name, name) == 0) {
            return i;
        }
    }
    if (g_scm_count < MAX_UNIQUE_SERVICES) {
        uint32_t idx = g_scm_count++;
        xchg_zero((uint8_t *)&g_scm[idx], (uint32_t)sizeof(XchgScmService));
        xchg_copy_str(g_scm[idx].name, SERVICE_NAME_MAX, name);
        g_scm[idx].current_state = SERVICE_STOPPED;
        g_scm[idx].start_mode = SERVICE_AUTO_START;
        g_scm[idx].active = 1u;
        return idx;
    }
    return 0xFFFFFFFFu;
}

static void xchg_seed_scm(void) {
    uint32_t i;
    uint32_t j;
    g_scm_count = 0u;
    for (i = 0u; i < MAX_UNIQUE_SERVICES; i++) {
        xchg_zero((uint8_t *)&g_scm[i], (uint32_t)sizeof(XchgScmService));
    }
    for (i = 0u; i < g_service_info_list.max_svc_count; i++) {
        const XchgServiceInfo *si = &g_service_info_list.info[i];
        (void)xchg_scm_find_or_add((const uint8_t *)si->name);
        for (j = 0u; j < si->dep_count; j++) {
            if (si->providers[j][0] != '\0') {
                (void)xchg_scm_find_or_add((const uint8_t *)si->providers[j]);
            }
        }
    }
}

static uint32_t xchg_add_checkpoint_internal(const uint8_t *path) {
    uint32_t i;
    if (path[0] == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < g_checkpoint_count; i++) {
        if (xchg_strcmpi(g_checkpoints[i], path) == 0) {
            return ERROR_SUCCESS;
        }
    }
    if (g_checkpoint_count >= MAX_REG_CHECKPOINTS) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    xchg_copy_str(g_checkpoints[g_checkpoint_count], MAX_PATH_LEN, path);
    g_checkpoint_count++;
    xchg_log(LOG_INFORMATION, EV_OPEN_ADD_CHECKPOINT, g_checkpoint_count);
    return ERROR_SUCCESS;
}

static void xchg_close_all_handles(void) {
    uint32_t i;
    uint32_t j;
    for (i = 0u; i < MAX_INDEPENDENT_SERVICES; i++) {
        for (j = 0u; j < 1u + MAX_PROVIDOR_SERVICES; j++) {
            g_res.handle_open[i][j] = 0u;
            g_res.handle_scm_idx[i][j] = 0xFFFFFFFFu;
        }
    }
}

/* --------------------------------------------------------------------------
 * Exported API: Reset & Metadata
 * -------------------------------------------------------------------------- */
WASM_EXPORT void xchgclus_reset(void) {
    uint32_t i;
    g_started = 0u;
    g_sc_handle_open = 0u;
    g_common_mutex_held = 0u;
    g_last_status = ERROR_SUCCESS;
    g_next_resid = 1u;
    xchg_zero((uint8_t *)&g_res, (uint32_t)sizeof(XchgCommonResource));
    g_res.resource_state = CLUSTER_RESOURCE_OFFLINE;
    xchg_close_all_handles();

    g_checkpoint_count = 0u;
    for (i = 0u; i < MAX_REG_CHECKPOINTS; i++) {
        g_checkpoints[i][0] = 0u;
    }

    g_online_phase = ONLINE_IDLE;
    g_online_svc_idx = 0u;
    g_online_elapsed_ms = 0u;
    g_online_poll_count = 0u;
    g_start_order_count = 0u;

    g_term_phase = TERM_IDLE;
    g_term_svc_idx = 0u;
    g_term_dep_step = 0u;
    g_term_did_stop = 0u;
    g_term_retry_remaining_ms = (int32_t)XCHG_TERMINATE_TIMEOUT_MS;
    g_term_poll_count = 0u;
    g_stop_order_count = 0u;

    g_log_count = 0u;
    xchg_zero(g_io_buf, (uint32_t)sizeof(g_io_buf));
    xchg_seed_scm();
}

WASM_EXPORT uint32_t xchgclus_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t xchgclus_get_service_count(void) {
    return g_service_info_list.max_svc_count;
}

WASM_EXPORT uint32_t xchgclus_get_dep_count(uint32_t svc_idx) {
    if (svc_idx >= g_service_info_list.max_svc_count) {
        return 0u;
    }
    return g_service_info_list.info[svc_idx].dep_count;
}

WASM_EXPORT uint32_t xchgclus_get_service_name(uint32_t svc_idx) {
    if (svc_idx >= g_service_info_list.max_svc_count) {
        g_io_buf[0] = 0u;
        return 0u;
    }
    return xchg_copy_ascii_cstr(g_io_buf, (uint32_t)sizeof(g_io_buf),
                                g_service_info_list.info[svc_idx].name);
}

WASM_EXPORT uint32_t xchgclus_get_provider_name(uint32_t svc_idx, uint32_t dep_idx) {
    if (svc_idx >= g_service_info_list.max_svc_count ||
        dep_idx >= g_service_info_list.info[svc_idx].dep_count) {
        g_io_buf[0] = 0u;
        return 0u;
    }
    return xchg_copy_ascii_cstr(g_io_buf, (uint32_t)sizeof(g_io_buf),
                                g_service_info_list.info[svc_idx].providers[dep_idx]);
}

WASM_EXPORT uint32_t xchgclus_get_reg_sync_count(void) {
    return SYNC_VALUE_COUNT;
}

WASM_EXPORT uint32_t xchgclus_get_reg_sync_path(uint32_t idx) {
    if (idx >= SYNC_VALUE_COUNT) {
        g_io_buf[0] = 0u;
        return 0u;
    }
    return xchg_copy_ascii_cstr(g_io_buf, (uint32_t)sizeof(g_io_buf), g_reg_sync[idx]);
}

WASM_EXPORT uint32_t xchgclus_get_common_mutex_name(void) {
    return xchg_copy_ascii_cstr(g_io_buf, (uint32_t)sizeof(g_io_buf), g_common_mutex_name);
}

WASM_EXPORT uint32_t xchgclus_get_local_services_path(void) {
    return xchg_copy_ascii_cstr(g_io_buf, (uint32_t)sizeof(g_io_buf), g_local_services_path);
}

WASM_EXPORT uint32_t xchgclus_get_fn_table_mask(void) {
    /* CLRES_V1_FUNCTION_TABLE(ExchangeFunctionTable, CLRES_VERSION_V1_00, Xchg, NULL, NULL, NULL, NULL) */
    return FN_OPEN | FN_CLOSE | FN_ONLINE | FN_OFFLINE |
           FN_TERMINATE | FN_LOOKSALIVE | FN_ISALIVE;
}

WASM_EXPORT uint32_t xchgclus_get_version(void) {
    return CLRES_VERSION_V1_00;
}

/* --------------------------------------------------------------------------
 * Exported API: Startup (boclus.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t xchgclus_startup_io(uint32_t min_ver, uint32_t max_ver) {
    /* boclus.c: lstrcmpiW(ResourceType, EXCHANGE_RESOURCE_NAME) != 0 */
    if (xchg_strcmpi(g_io_buf, (const uint8_t *)g_exchange_resource_name) != 0) {
        g_last_status = ERROR_UNKNOWN_REVISION;
        xchg_log(LOG_ERROR, EV_STARTUP_BAD_TYPE, ERROR_UNKNOWN_REVISION);
        return ERROR_UNKNOWN_REVISION;
    }
    if (min_ver <= CLRES_VERSION_V1_00 && max_ver >= CLRES_VERSION_V1_00) {
        g_started = 1u;
        g_last_status = ERROR_SUCCESS;
        xchg_log(LOG_INFORMATION, EV_STARTUP_OK, CLRES_VERSION_V1_00);
        return ERROR_SUCCESS;
    }
    g_last_status = ERROR_REVISION_MISMATCH;
    xchg_log(LOG_ERROR, EV_STARTUP_BAD_VERSION, ERROR_REVISION_MISMATCH);
    return ERROR_REVISION_MISMATCH;
}

WASM_EXPORT uint32_t xchgclus_startup(uint32_t is_exchange_type, uint32_t min_ver, uint32_t max_ver) {
    if (is_exchange_type != 0u) {
        xchg_copy_ascii_cstr(g_io_buf, (uint32_t)sizeof(g_io_buf), g_exchange_resource_name);
    } else {
        xchg_copy_ascii_cstr(g_io_buf, (uint32_t)sizeof(g_io_buf), "Unknown");
    }
    return xchgclus_startup_io(min_ver, max_ver);
}

/* --------------------------------------------------------------------------
 * Exported API: SCM control / inspection helpers
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t xchgclus_scm_count(void) {
    return g_scm_count;
}

WASM_EXPORT uint32_t xchgclus_scm_get_name(uint32_t scm_idx) {
    if (scm_idx >= g_scm_count) {
        g_io_buf[0] = 0u;
        return 0u;
    }
    return xchg_copy_str(g_io_buf, (uint32_t)sizeof(g_io_buf), g_scm[scm_idx].name);
}

WASM_EXPORT uint32_t xchgclus_scm_set_state(uint32_t scm_idx, uint32_t state) {
    if (scm_idx >= g_scm_count) {
        return ERROR_INVALID_PARAMETER;
    }
    g_scm[scm_idx].current_state = state;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t xchgclus_scm_get_state(uint32_t scm_idx) {
    if (scm_idx >= g_scm_count) {
        return 0u;
    }
    return g_scm[scm_idx].current_state;
}

WASM_EXPORT uint32_t xchgclus_scm_set_errors(uint32_t scm_idx, uint32_t start_err,
                                 uint32_t query_err, uint32_t control_err,
                                 uint32_t env_err) {
    if (scm_idx >= g_scm_count) {
        return ERROR_INVALID_PARAMETER;
    }
    g_scm[scm_idx].start_error = start_err;
    g_scm[scm_idx].query_error = query_err;
    g_scm[scm_idx].control_error = control_err;
    g_scm[scm_idx].env_error = env_err;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t xchgclus_scm_get_start_mode(uint32_t scm_idx) {
    if (scm_idx >= g_scm_count) {
        return 0u;
    }
    return g_scm[scm_idx].start_mode;
}

WASM_EXPORT uint32_t xchgclus_scm_get_env_set_count(uint32_t scm_idx) {
    if (scm_idx >= g_scm_count) {
        return 0u;
    }
    return g_scm[scm_idx].env_set_count;
}

WASM_EXPORT uint32_t xchgclus_scm_get_last_control(uint32_t scm_idx) {
    if (scm_idx >= g_scm_count) {
        return SERVICE_CONTROL_NONE;
    }
    return g_scm[scm_idx].last_control;
}

WASM_EXPORT uint32_t xchgclus_scm_get_stop_calls(uint32_t scm_idx) {
    if (scm_idx >= g_scm_count) {
        return 0u;
    }
    return g_scm[scm_idx].stop_calls;
}

WASM_EXPORT uint32_t xchgclus_scm_get_interrogate_calls(uint32_t scm_idx) {
    if (scm_idx >= g_scm_count) {
        return 0u;
    }
    return g_scm[scm_idx].interrogate_calls;
}

/* --------------------------------------------------------------------------
 * Exported API: XchgOpen / XchgClose (bosvc.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t xchgclus_open_io(void) {
    uint32_t i;
    if (g_scm_count == 0u) {
        xchg_seed_scm();
    }
    /* COMMON_MUTEX single-instance guard (xchgclus.h, bosvc.c) */
    if (g_common_mutex_held != 0u) {
        g_last_status = ERROR_SERVICE_ALREADY_RUNNING;
        xchg_log(LOG_ERROR, EV_OPEN_MUTEX_EXISTS, ERROR_SERVICE_ALREADY_RUNNING);
        return 0u;
    }
    if (g_sc_handle_open == 0u) {
        g_sc_handle_open = 1u;
    }
    xchg_zero((uint8_t *)&g_res, (uint32_t)sizeof(XchgCommonResource));
    g_res.in_use = 1u;
    g_res.resid = g_next_resid++;
    g_res.online = 0u;
    g_res.resource_state = CLUSTER_RESOURCE_OFFLINE;
    g_res.service_count = g_service_info_list.max_svc_count;
    xchg_close_all_handles();

    if (g_io_buf[0] != 0u) {
        xchg_copy_str(g_res.resource_name, MAX_RES_NAME_LEN, g_io_buf);
    } else {
        xchg_copy_ascii_cstr(g_res.resource_name, MAX_RES_NAME_LEN, g_exchange_resource_name);
    }

    /* bosvc.c: if RegSyncCount != 0 and returnSize == 0, add all RegSync keys */
    if (g_checkpoint_count == 0u) {
        for (i = 0u; i < SYNC_VALUE_COUNT; i++) {
            uint32_t st = xchg_add_checkpoint_internal((const uint8_t *)g_reg_sync[i]);
            if (st != ERROR_SUCCESS) {
                g_last_status = st;
                xchg_zero((uint8_t *)&g_res, (uint32_t)sizeof(XchgCommonResource));
                return 0u;
            }
        }
    }

    g_common_mutex_held = 1u;
    g_last_status = ERROR_SUCCESS;
    xchg_log(LOG_INFORMATION, EV_OPEN_OK, g_res.resid);
    return g_res.resid;
}

WASM_EXPORT uint32_t xchgclus_open(void) {
    xchg_copy_ascii_cstr(g_io_buf, (uint32_t)sizeof(g_io_buf), g_exchange_resource_name);
    return xchgclus_open_io();
}

/* --------------------------------------------------------------------------
 * Internal: XchgOpenSvc (bosvc.c)
 * Opens the service handle in SCM and forces SERVICE_DEMAND_START.
 * -------------------------------------------------------------------------- */
static uint32_t xchg_open_svc(const uint8_t *svc_name, uint32_t *out_scm_idx) {
    uint32_t idx = xchg_scm_find_or_add(svc_name);
    if (idx == 0xFFFFFFFFu) {
        xchg_log(LOG_ERROR, EV_ONLINE_OPEN_SVC_FAILED, ERROR_RESOURCE_NOT_FOUND);
        return ERROR_RESOURCE_NOT_FOUND;
    }
    /* bosvc.c: ChangeServiceConfig(..., SERVICE_DEMAND_START, ...) */
    g_scm[idx].start_mode = SERVICE_DEMAND_START;
    *out_scm_idx = idx;
    return ERROR_SUCCESS;
}

/* --------------------------------------------------------------------------
 * Internal: XchgSetSvcEnv (bosvc.c)
 * Writes Environment REG_MULTI_SZ for service and provider keys.
 * -------------------------------------------------------------------------- */
static uint32_t xchg_set_svc_env(const uint8_t *svc_name) {
    uint32_t idx = xchg_scm_find_or_add(svc_name);
    if (idx == 0xFFFFFFFFu) {
        xchg_log(LOG_ERROR, EV_ONLINE_ENV_FAILED, ERROR_RESOURCE_NOT_FOUND);
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (g_scm[idx].env_error != ERROR_SUCCESS) {
        xchg_log(LOG_ERROR, EV_ONLINE_ENV_FAILED, g_scm[idx].env_error);
        return g_scm[idx].env_error;
    }
    g_scm[idx].env_set_count++;
    xchg_log(LOG_INFORMATION, EV_ONLINE_ENV_SET, idx);
    return ERROR_SUCCESS;
}

/* --------------------------------------------------------------------------
 * Exported API: XchgOnline + XchgOnlineThread poll state machine (bosvc.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t xchgclus_online(uint32_t resid) {
    uint32_t i;
    uint32_t j;
    uint32_t status = ERROR_SUCCESS;

    if (g_res.in_use == 0u || resid != g_res.resid) {
        g_last_status = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    g_res.resource_state = CLUSTER_RESOURCE_ONLINE_PENDING;
    g_res.checkpoint_seq = 1u;
    g_res.wait_hint = 0u;
    g_online_phase = ONLINE_PENDING;
    g_online_svc_idx = 0u;
    g_online_elapsed_ms = 0u;
    g_online_poll_count = 0u;
    g_start_order_count = 0u;

#if ENVIRONMENT_ENABLED
    /* Build _CLUSTER_NETWORK_NAME_ environment marker */
    xchg_copy_ascii_cstr(g_res.env_block, MAX_ENV_LEN, "_CLUSTER_NETWORK_NAME_");
    for (i = 0u; i < g_service_info_list.max_svc_count; i++) {
        const XchgServiceInfo *si = &g_service_info_list.info[i];
        status = xchg_set_svc_env((const uint8_t *)si->name);
        if (status != ERROR_SUCCESS) {
            goto fail;
        }
        for (j = 0u; j < si->dep_count; j++) {
            status = xchg_set_svc_env((const uint8_t *)si->providers[j]);
            if (status != ERROR_SUCCESS) {
                goto fail;
            }
        }
    }
#endif

    /*
     * Open main and provider service handles, then start top-level services.
     * Note: bosvc.c line 213 passed pSvcInfo->snSvcName instead of
     * pSvcInfo->snProvidorSvc[dwDependencyCnt]; here we open the real provider
     * names so reverse-dependency shutdown stops DS/SA after MTA/IS.
     */
    for (i = 0u; i < g_service_info_list.max_svc_count; i++) {
        const XchgServiceInfo *si = &g_service_info_list.info[i];
        uint32_t scm_idx = 0xFFFFFFFFu;
        uint32_t dep_scm_idx = 0xFFFFFFFFu;

        status = xchg_open_svc((const uint8_t *)si->name, &scm_idx);
        if (status != ERROR_SUCCESS) {
            goto fail;
        }
        g_res.handle_open[i][0] = 1u;
        g_res.handle_scm_idx[i][0] = scm_idx;

        for (j = 0u; j < si->dep_count; j++) {
            status = xchg_open_svc((const uint8_t *)si->providers[j], &dep_scm_idx);
            if (status != ERROR_SUCCESS) {
                goto fail;
            }
            g_res.handle_open[i][j + 1u] = 1u;
            g_res.handle_scm_idx[i][j + 1u] = dep_scm_idx;
        }

        /* Start top-level service; SCM starts providers first */
        for (j = 0u; j < si->dep_count; j++) {
            uint32_t p_idx = g_res.handle_scm_idx[i][j + 1u];
            if (g_scm[p_idx].current_state == SERVICE_STOPPED) {
                g_scm[p_idx].current_state = SERVICE_RUNNING;
                g_scm[p_idx].start_calls++;
                if (g_start_order_count < MAX_ORDER_TRACE) {
                    g_start_order[g_start_order_count++] = p_idx;
                }
            }
        }

        if (g_scm[scm_idx].start_error != ERROR_SUCCESS) {
            uint32_t se = g_scm[scm_idx].start_error;
            if (se != ERROR_SERVICE_ALREADY_RUNNING) {
                xchg_log(LOG_ERROR, EV_ONLINE_START_SVC_FAILED, se);
                status = ERROR_SERVICE_NEVER_STARTED;
                goto fail;
            }
        } else if (g_scm[scm_idx].current_state == SERVICE_STOPPED) {
            g_scm[scm_idx].current_state = SERVICE_START_PENDING;
            g_scm[scm_idx].start_calls++;
            if (g_start_order_count < MAX_ORDER_TRACE) {
                g_start_order[g_start_order_count++] = scm_idx;
            }
        }
    }

    /* bosvc.c: XchgOnline returns ERROR_IO_PENDING after creating worker thread */
    g_last_status = ERROR_IO_PENDING;
    return ERROR_IO_PENDING;

fail:
    g_res.online = 0u;
    g_res.resource_state = CLUSTER_RESOURCE_FAILED;
    g_online_phase = ONLINE_FAILED;
    g_last_status = status;
    return status;
}

/*
 * Performs one poll iteration of XchgOnlineThread (bosvc.c: Sleep(250)).
 * Returns:
 *   ERROR_IO_PENDING           still waiting on SERVICE_START_PENDING
 *   ERROR_SUCCESS              all services SERVICE_RUNNING, resource Online
 *   ERROR_SERVICE_NEVER_STARTED or query error on failure
 */
WASM_EXPORT uint32_t xchgclus_online_poll_step(uint32_t resid) {
    if (g_res.in_use == 0u || resid != g_res.resid) {
        g_last_status = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (g_online_phase == ONLINE_DONE) {
        return ERROR_SUCCESS;
    }
    if (g_online_phase != ONLINE_PENDING) {
        return g_last_status;
    }

    g_online_poll_count++;

    while (g_online_svc_idx < g_service_info_list.max_svc_count) {
        uint32_t scm_idx = g_res.handle_scm_idx[g_online_svc_idx][0];
        if (scm_idx == 0xFFFFFFFFu) {
            g_res.online = 0u;
            g_res.resource_state = CLUSTER_RESOURCE_FAILED;
            g_online_phase = ONLINE_FAILED;
            g_last_status = ERROR_SERVICE_NEVER_STARTED;
            return ERROR_SERVICE_NEVER_STARTED;
        }
        if (g_scm[scm_idx].query_error != ERROR_SUCCESS) {
            uint32_t qe = g_scm[scm_idx].query_error;
            xchg_log(LOG_ERROR, EV_ONLINE_QUERY_FAILED, qe);
            g_res.online = 0u;
            g_res.resource_state = CLUSTER_RESOURCE_FAILED;
            g_online_phase = ONLINE_FAILED;
            g_last_status = qe;
            return qe;
        }
        if (g_scm[scm_idx].current_state == SERVICE_START_PENDING) {
            g_online_elapsed_ms += XCHG_ONLINE_POLL_MS;
            g_last_status = ERROR_IO_PENDING;
            return ERROR_IO_PENDING;
        }
        if (g_scm[scm_idx].current_state != SERVICE_RUNNING) {
            xchg_log(LOG_ERROR, EV_ONLINE_NEVER_STARTED, g_scm[scm_idx].current_state);
            g_res.online = 0u;
            g_res.resource_state = CLUSTER_RESOURCE_FAILED;
            g_online_phase = ONLINE_FAILED;
            g_last_status = ERROR_SERVICE_NEVER_STARTED;
            return ERROR_SERVICE_NEVER_STARTED;
        }
        g_online_svc_idx++;
    }

    g_res.online = 1u;
    g_res.resource_state = CLUSTER_RESOURCE_ONLINE;
    g_online_phase = ONLINE_DONE;
    g_last_status = ERROR_SUCCESS;
    xchg_log(LOG_INFORMATION, EV_ONLINE_SUCCESS, g_res.resid);
    return ERROR_SUCCESS;
}

/* --------------------------------------------------------------------------
 * Exported API: XchgTerminate / XchgOffline reverse-dependency stop (bosvc.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t xchgclus_terminate_begin(uint32_t resid) {
    if (g_res.in_use == 0u || resid != g_res.resid) {
        g_last_status = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    xchg_log(LOG_INFORMATION, EV_OFFLINE_REQUEST, resid);
    g_res.resource_state = CLUSTER_RESOURCE_OFFLINE_PENDING;
    g_term_phase = TERM_ACTIVE;
    g_term_svc_idx = 0u;
    g_term_dep_step = 0u;
    g_term_did_stop = 0u;
    g_term_retry_remaining_ms = (int32_t)XCHG_TERMINATE_TIMEOUT_MS;
    g_term_poll_count = 0u;
    g_stop_order_count = 0u;
    g_last_status = ERROR_IO_PENDING;
    return ERROR_IO_PENDING;
}

static void xchg_term_advance_slot(void) {
    const XchgServiceInfo *si = &g_service_info_list.info[g_term_svc_idx];
    uint32_t slot = si->dep_count - g_term_dep_step;
    g_res.handle_open[g_term_svc_idx][slot] = 0u;
    g_res.handle_scm_idx[g_term_svc_idx][slot] = 0xFFFFFFFFu;
    g_term_did_stop = 0u;
    g_term_retry_remaining_ms = (int32_t)XCHG_TERMINATE_TIMEOUT_MS;
    g_term_dep_step++;
    if (g_term_dep_step > si->dep_count) {
        g_term_dep_step = 0u;
        g_term_svc_idx++;
    }
}

/*
 * Performs one ControlService step of XchgTerminate (bosvc.c).
 * Uses SERVICE_CONTROL_STOP first, then SERVICE_CONTROL_INTERROGATE,
 * retryTime = 30000 ms, retryTick = 300 ms.
 */
WASM_EXPORT uint32_t xchgclus_terminate_poll_step(uint32_t resid) {
    if (g_res.in_use == 0u || resid != g_res.resid) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (g_term_phase != TERM_ACTIVE) {
        return ERROR_SUCCESS;
    }

    while (g_term_svc_idx < g_service_info_list.max_svc_count) {
        const XchgServiceInfo *si = &g_service_info_list.info[g_term_svc_idx];
        uint32_t slot = si->dep_count - g_term_dep_step;

        if (g_res.handle_open[g_term_svc_idx][slot] == 0u ||
            g_res.handle_scm_idx[g_term_svc_idx][slot] == 0xFFFFFFFFu) {
            xchg_term_advance_slot();
            continue;
        }

        uint32_t scm_idx = g_res.handle_scm_idx[g_term_svc_idx][slot];
        uint32_t ctrl = (g_term_did_stop != 0u) ? SERVICE_CONTROL_INTERROGATE
                                                : SERVICE_CONTROL_STOP;
        uint32_t status = g_scm[scm_idx].control_error;

        g_term_poll_count++;
        g_scm[scm_idx].last_control = ctrl;
        if (ctrl == SERVICE_CONTROL_STOP) {
            g_scm[scm_idx].stop_calls++;
            if (g_stop_order_count < MAX_ORDER_TRACE) {
                g_stop_order[g_stop_order_count++] = scm_idx;
            }
        } else {
            g_scm[scm_idx].interrogate_calls++;
        }

        if (status == ERROR_SUCCESS) {
            g_term_did_stop = 1u;
            if (g_scm[scm_idx].current_state == SERVICE_STOPPED) {
                xchg_log(LOG_INFORMATION, EV_OFFLINE_STOPPED, scm_idx);
                xchg_term_advance_slot();
                continue;
            }
        }

        if (status == ERROR_EXCEPTION_IN_SERVICE ||
            status == ERROR_PROCESS_ABORTED ||
            status == ERROR_SERVICE_NOT_ACTIVE) {
            xchg_log(LOG_INFORMATION, EV_OFFLINE_DIED, status);
            xchg_term_advance_slot();
            continue;
        }

        g_term_retry_remaining_ms -= (int32_t)XCHG_TERMINATE_RETRY_TICK_MS;
        if (g_term_retry_remaining_ms <= 0) {
            xchg_log(LOG_ERROR, EV_OFFLINE_TIMEOUT, scm_idx);
            xchg_term_advance_slot();
            continue;
        }

        xchg_log(LOG_INFORMATION, EV_OFFLINE_RETRY, (uint32_t)g_term_retry_remaining_ms);
        g_last_status = ERROR_IO_PENDING;
        return ERROR_IO_PENDING;
    }

    g_res.online = 0u;
    g_res.resource_state = CLUSTER_RESOURCE_OFFLINE;
    g_term_phase = TERM_DONE;
    g_online_phase = ONLINE_IDLE;
    g_last_status = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t xchgclus_offline(uint32_t resid) {
    uint32_t st = xchgclus_terminate_begin(resid);
    uint32_t guard = 0u;
    if (st != ERROR_IO_PENDING) {
        return st;
    }
    /* Cap deterministic loop to avoid infinite spin */
    while (g_term_phase == TERM_ACTIVE && guard < 2048u) {
        uint32_t step_st = xchgclus_terminate_poll_step(resid);
        if (step_st != ERROR_IO_PENDING) {
            break;
        }
        guard++;
    }
    /* bosvc.c: XchgOffline calls XchgTerminate and always returns ERROR_SUCCESS */
    g_last_status = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t xchgclus_close(uint32_t resid) {
    if (g_res.in_use == 0u || resid != g_res.resid) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    xchg_log(LOG_INFORMATION, EV_CLOSE_REQUEST, resid);
    (void)xchgclus_offline(resid);
    g_common_mutex_held = 0u;
    g_res.in_use = 0u;
    g_res.online = 0u;
    g_res.resource_state = CLUSTER_RESOURCE_OFFLINE;
    g_last_status = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* --------------------------------------------------------------------------
 * Exported API: XchgVerifyService / XchgIsAlive / XchgLooksAlive (bosvc.c)
 * -------------------------------------------------------------------------- */
static uint32_t xchg_verify_service(uint32_t resid) {
    uint32_t i;
    if (g_res.in_use == 0u || resid != g_res.resid) {
        return 0u;
    }
    for (i = 0u; i < g_service_info_list.max_svc_count; i++) {
        uint32_t scm_idx = g_res.handle_scm_idx[i][0];
        if (g_res.handle_open[i][0] == 0u || scm_idx == 0xFFFFFFFFu) {
            xchg_log(LOG_ERROR, EV_VERIFY_QUERY_FAILED, i);
            return 0u;
        }
        if (g_scm[scm_idx].query_error != ERROR_SUCCESS) {
            xchg_log(LOG_ERROR, EV_VERIFY_QUERY_FAILED, g_scm[scm_idx].query_error);
            return 0u;
        }
        if (g_scm[scm_idx].current_state != SERVICE_RUNNING &&
            g_scm[scm_idx].current_state != SERVICE_START_PENDING) {
            xchg_log(LOG_ERROR, EV_VERIFY_BAD_STATE, g_scm[scm_idx].current_state);
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t xchgclus_is_alive(uint32_t resid) {
    return xchg_verify_service(resid);
}

WASM_EXPORT uint32_t xchgclus_looks_alive(uint32_t resid) {
    return xchg_verify_service(resid);
}

/* --------------------------------------------------------------------------
 * Exported API: Control code dispatch
 * ExchangeFunctionTable has NULL ResControl/ResTypeControl, so default is
 * ERROR_INVALID_FUNCTION (1). Checkpoint control codes are handled here for
 * ClusterResourceControl simulation (bosvc.c: XchgOpen).
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t xchgclus_resource_control(uint32_t resid, uint32_t control_code) {
    if (g_res.in_use == 0u || resid != g_res.resid) {
        g_last_status = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (control_code == CLUSCTL_RESOURCE_GET_REGISTRY_CHECKPOINTS) {
        g_last_status = ERROR_SUCCESS;
        return g_checkpoint_count;
    }
    if (control_code == CLUSCTL_RESOURCE_ADD_REGISTRY_CHECKPOINT) {
        uint32_t st = xchg_add_checkpoint_internal(g_io_buf);
        g_last_status = st;
        return st;
    }
    if (control_code == CLUSCTL_RESOURCE_DELETE_REGISTRY_CHECKPOINT) {
        uint32_t i;
        for (i = 0u; i < g_checkpoint_count; i++) {
            if (xchg_strcmpi(g_checkpoints[i], g_io_buf) == 0) {
                uint32_t k;
                for (k = i; k + 1u < g_checkpoint_count; k++) {
                    xchg_copy_str(g_checkpoints[k], MAX_PATH_LEN, g_checkpoints[k + 1u]);
                }
                g_checkpoint_count--;
                g_checkpoints[g_checkpoint_count][0] = 0u;
                g_last_status = ERROR_SUCCESS;
                return ERROR_SUCCESS;
            }
        }
        g_last_status = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    g_last_status = ERROR_INVALID_FUNCTION;
    return ERROR_INVALID_FUNCTION;
}

WASM_EXPORT uint32_t xchgclus_resource_type_control(uint32_t control_code) {
    (void)control_code;
    /* ExchangeFunctionTable.ResourceTypeControl is NULL in bosvc.c */
    g_last_status = ERROR_INVALID_FUNCTION;
    return ERROR_INVALID_FUNCTION;
}

/* --------------------------------------------------------------------------
 * Exported API: State & trace getters
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t xchgclus_is_started(void)              { return g_started; }
WASM_EXPORT uint32_t xchgclus_is_mutex_held(void)           { return g_common_mutex_held; }
WASM_EXPORT uint32_t xchgclus_get_resource_state(void)      { return g_res.resource_state; }
WASM_EXPORT uint32_t xchgclus_is_online(void)               { return g_res.online; }
WASM_EXPORT uint32_t xchgclus_get_last_status(void)         { return g_last_status; }
WASM_EXPORT uint32_t xchgclus_get_checkpoint_count(void)    { return g_checkpoint_count; }
WASM_EXPORT uint32_t xchgclus_get_checkpoint_seq(void)      { return g_res.checkpoint_seq; }
WASM_EXPORT uint32_t xchgclus_get_online_poll_elapsed(void) { return g_online_elapsed_ms; }
WASM_EXPORT uint32_t xchgclus_get_online_poll_count(void)   { return g_online_poll_count; }
WASM_EXPORT uint32_t xchgclus_get_start_order_count(void)   { return g_start_order_count; }
WASM_EXPORT uint32_t xchgclus_get_stop_order_count(void)    { return g_stop_order_count; }
WASM_EXPORT uint32_t xchgclus_get_term_retry_ms(void) {
    return (g_term_retry_remaining_ms < 0) ? 0u : (uint32_t)g_term_retry_remaining_ms;
}
WASM_EXPORT uint32_t xchgclus_get_term_poll_count(void)     { return g_term_poll_count; }
WASM_EXPORT uint32_t xchgclus_get_log_count(void)           { return g_log_count; }

WASM_EXPORT uint32_t xchgclus_get_start_order_entry(uint32_t idx) {
    if (idx >= g_start_order_count) {
        return 0xFFFFFFFFu;
    }
    return g_start_order[idx];
}

WASM_EXPORT uint32_t xchgclus_get_stop_order_entry(uint32_t idx) {
    if (idx >= g_stop_order_count) {
        return 0xFFFFFFFFu;
    }
    return g_stop_order[idx];
}

WASM_EXPORT uint32_t xchgclus_get_log_level(uint32_t idx) {
    if (idx >= g_log_count) {
        return 0u;
    }
    return g_log[idx].level;
}

WASM_EXPORT uint32_t xchgclus_get_log_code(uint32_t idx) {
    if (idx >= g_log_count) {
        return 0u;
    }
    return g_log[idx].code;
}
