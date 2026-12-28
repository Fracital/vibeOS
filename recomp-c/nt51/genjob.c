/*
 * Standalone freestanding C->WASM port of the NT 5.1 Cluster Generic Job
 * Resource DLL (genjob).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/cluster/resdll/genjob/dll/genjob.c
 *   base/cluster/resdll/genjob/dll/process.c
 *   base/cluster/resdll/genjob/dll/utils.c
 *   base/cluster/resdll/genjob/dll/jobmsg.mc
 *   base/cluster/resdll/genjob/dll/design.txt
 *   public/sdk/inc/winnt.h
 *   public/sdk/inc/winerror.h
 *   public/sdk/inc/clusapi.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * Constants from genjob.c and jobmsg.mc
 * ------------------------------------------------------------------------- */
#define LOG_MODULE_GENJOB                       0x80Fu
#define RES_GENJOB_CREATE_FAILED                1200u
#define CLRES_VERSION_V1_00                     0x00010000u

/* Win32 error codes (public/sdk/inc/winerror.h) */
#define ERROR_SUCCESS                           0u
#define ERROR_INVALID_FUNCTION                  1u
#define ERROR_NOT_ENOUGH_MEMORY                 8u
#define ERROR_INVALID_DATA                      13u
#define ERROR_NOT_READY                         21u
#define ERROR_INVALID_PARAMETER                 87u
#define ERROR_MORE_DATA                         234u
#define ERROR_IO_PENDING                        997u
#define ERROR_REVISION_MISMATCH                 1306u
#define ERROR_DEPENDENCY_NOT_FOUND              5002u
#define ERROR_RESOURCE_NOT_FOUND                5007u
#define ERROR_RESOURCE_PROPERTIES_STORED        5024u
#define ERROR_CLUSTER_RESNAME_NOT_FOUND         5080u

/* Log levels (utils.c) */
#define LOG_CRITICAL                            1u
#define LOG_UNUSUAL                             2u
#define LOG_NOISE                               3u

/* Cluster resource states */
#define CLUSTER_RESOURCE_OFFLINE                0u
#define CLUSTER_RESOURCE_ONLINE                 2u
#define CLUSTER_RESOURCE_FAILED                 3u
#define CLUSTER_RESOURCE_ONLINE_PENDING         129u
#define CLUSTER_RESOURCE_OFFLINE_PENDING        130u

/* Job object end-of-job time actions (winnt.h) */
#define JOB_OBJECT_TERMINATE_AT_END_OF_JOB      0u
#define JOB_OBJECT_POST_AT_END_OF_JOB           1u

/* Job object completion port message IDs (winnt.h) */
#define JOB_OBJECT_MSG_END_OF_JOB_TIME          1u
#define JOB_OBJECT_MSG_END_OF_PROCESS_TIME      2u
#define JOB_OBJECT_MSG_ACTIVE_PROCESS_LIMIT     3u
#define JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO      4u
#define JOB_OBJECT_MSG_NEW_PROCESS              6u
#define JOB_OBJECT_MSG_EXIT_PROCESS             7u
#define JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS    8u
#define JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT     9u
#define JOB_OBJECT_MSG_JOB_MEMORY_LIMIT         10u

/* Job object basic and extended limit flags (winnt.h) */
#define JOB_OBJECT_LIMIT_WORKINGSET                 0x00000001u
#define JOB_OBJECT_LIMIT_PROCESS_TIME               0x00000002u
#define JOB_OBJECT_LIMIT_JOB_TIME                   0x00000004u
#define JOB_OBJECT_LIMIT_ACTIVE_PROCESS             0x00000008u
#define JOB_OBJECT_LIMIT_AFFINITY                   0x00000010u
#define JOB_OBJECT_LIMIT_PRIORITY_CLASS             0x00000020u
#define JOB_OBJECT_LIMIT_PRESERVE_JOB_TIME          0x00000040u
#define JOB_OBJECT_LIMIT_SCHEDULING_CLASS           0x00000080u
#define JOB_OBJECT_LIMIT_PROCESS_MEMORY             0x00000100u
#define JOB_OBJECT_LIMIT_JOB_MEMORY                 0x00000200u
#define JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION 0x00000400u
#define JOB_OBJECT_LIMIT_BREAKAWAY_OK               0x00000800u
#define JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK        0x00001000u
#define JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE          0x00002000u
#define JOB_OBJECT_LIMIT_VALID_FLAGS                0x0007FFFFu

/* Job object UI restriction flags (winnt.h) */
#define JOB_OBJECT_UILIMIT_NONE                 0x00000000u
#define JOB_OBJECT_UILIMIT_HANDLES              0x00000001u
#define JOB_OBJECT_UILIMIT_READCLIPBOARD        0x00000002u
#define JOB_OBJECT_UILIMIT_WRITECLIPBOARD       0x00000004u
#define JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS     0x00000008u
#define JOB_OBJECT_UILIMIT_DISPLAYSETTINGS      0x00000010u
#define JOB_OBJECT_UILIMIT_GLOBALATOMS          0x00000020u
#define JOB_OBJECT_UILIMIT_DESKTOP              0x00000040u
#define JOB_OBJECT_UILIMIT_EXITWINDOWS          0x00000080u
#define JOB_OBJECT_UILIMIT_ALL                  0x000000FFu

/* Job object security limit flags (winnt.h) */
#define JOB_OBJECT_SECURITY_NO_ADMIN            0x00000001u
#define JOB_OBJECT_SECURITY_RESTRICTED_TOKEN    0x00000002u
#define JOB_OBJECT_SECURITY_ONLY_TOKEN          0x00000004u
#define JOB_OBJECT_SECURITY_FILTER_TOKENS       0x00000008u
#define JOB_OBJECT_SECURITY_VALID_FLAGS         0x0000000Fu

/* Cluster property formats (clusapi.h) */
#define CLUSPROP_FORMAT_UNKNOWN                 0u
#define CLUSPROP_FORMAT_DWORD                   2u
#define CLUSPROP_FORMAT_SZ                      3u

/* Cluster property item flags */
#define RESUTIL_PROPITEM_READ_ONLY              0x00000001u
#define RESUTIL_PROPITEM_REQUIRED               0x00000002u
#define RESUTIL_PROPITEM_SIGNED                 0x00000004u

/* Cluster control codes (clusapi.h: object shift 24, function shift 2) */
#define CLUS_OBJECT_RESOURCE                    1u
#define CLUS_OBJECT_RESOURCE_TYPE               2u
#define CLUS_ACCESS_ANY                         0u
#define CLUS_ACCESS_READ                        1u
#define CLUS_ACCESS_WRITE                       2u
#define CLUS_NO_MODIFY                          0u
#define CLUS_MODIFY                             1u
#define CLUSCTL_CODE(obj, fn, acc, mod) \
    (((obj) << 24) | ((mod) << 22) | ((fn) << 2) | (acc))

#define CLUSCTL_RESOURCE_UNKNOWN \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE, 0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY)
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE, 30u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE, 32u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE, 33u, CLUS_ACCESS_WRITE, CLUS_MODIFY)
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE, 34u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE, 35u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLUSCTL_RESOURCE_GET_LOADBAL_PROCESS_LIST \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE, 50u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)

#define CLUSCTL_RESOURCE_TYPE_UNKNOWN \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE_TYPE, 0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY)
#define CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE_TYPE, 30u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS \
    CLUSCTL_CODE(CLUS_OBJECT_RESOURCE_TYPE, 36u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)

/* Static table capacities (freestanding, no heap) */
#define GENJOB_MAX_RESOURCES                    8u
#define GENJOB_MAX_PROCS_PER_JOB                16u
#define GENJOB_MAX_CMDLINE                      260u
#define GENJOB_MAX_DIR                          260u
#define GENJOB_MAX_RESNAME                      80u
#define GENJOB_MAX_LOG_ENTRIES                  32u
#define GENJOB_IO_BUF_SIZE                      512u
#define GENJOB_SYSTEM_AFFINITY_MASK             0x0000000Fu

/* Property indices matching GenJobResourcePrivateProperties (genjob.c) */
enum GENJOB_PROP_ID {
    GJ_PROP_COMMAND_LINE = 0,
    GJ_PROP_CURRENT_DIRECTORY,
    GJ_PROP_INTERACT_WITH_DESKTOP,
    GJ_PROP_USE_NETWORK_NAME,
    GJ_PROP_USE_DEFAULTS,
    GJ_PROP_PROCS_CAN_BREAKAWAY,
    GJ_PROP_PROCS_CAN_SILENTLY_BREAKAWAY,
    GJ_PROP_SET_ACTIVE_PROCESS_LIMIT,
    GJ_PROP_ACTIVE_PROCESS_LIMIT,
    GJ_PROP_SET_AFFINITY,
    GJ_PROP_AFFINITY,
    GJ_PROP_SET_JOB_USER_TIME_LIMIT,
    GJ_PROP_PER_JOB_USER_TIME_LIMIT,
    GJ_PROP_SET_PRIORITY_CLASS,
    GJ_PROP_PRIORITY_CLASS,
    GJ_PROP_SET_PROCESS_USER_TIME_LIMIT,
    GJ_PROP_PER_PROCESS_USER_TIME_LIMIT,
    GJ_PROP_SET_SCHEDULING_CLASS,
    GJ_PROP_SCHEDULING_CLASS,
    GJ_PROP_SET_WORKING_SET_SIZE,
    GJ_PROP_MAXIMUM_WORKING_SET_SIZE,
    GJ_PROP_MINIMUM_WORKING_SET_SIZE,
    GJ_PROP_MANIPULATE_DESKTOPS,
    GJ_PROP_CHANGE_DISPLAY_SETTINGS,
    GJ_PROP_ALLOW_SYSTEM_SHUTDOWN,
    GJ_PROP_ACCESS_GLOBAL_ATOMS,
    GJ_PROP_ALLOW_OTHER_PROCESS_USER_HANDLES,
    GJ_PROP_READ_FROM_CLIPBOARD,
    GJ_PROP_CHANGE_SYSTEM_PARAMETERS,
    GJ_PROP_WRITE_TO_CLIPBOARD,
    GJ_PROP_TERMINATE_ON_TIME_LIMIT,
    GJ_PROP_SET_JOB_MEMORY_LIMIT,
    GJ_PROP_JOB_MEMORY_LIMIT,
    GJ_PROP_SET_PROCESS_MEMORY_LIMIT,
    GJ_PROP_PROCESS_MEMORY_LIMIT,
    GJ_PROP_ALLOW_LOCAL_ADMIN_TOKENS,
    GJ_PROP_ALLOW_USE_OF_RESTRICTED_TOKENS,
    GJ_PROP_COUNT
};

/* Property metadata descriptor (RESUTIL_PROPERTY_ITEM subset) */
typedef struct GENJOB_PROP_META {
    uint32_t format;
    uint32_t default_val;
    uint32_t min_val;
    uint32_t max_val;
    uint32_t flags;
} GENJOB_PROP_META;

/* GENJOB_PROPS mirror (genjob.c lines 45-93) */
typedef struct GENJOB_PROPS {
    uint8_t  command_line[GENJOB_MAX_CMDLINE];
    uint8_t  current_directory[GENJOB_MAX_DIR];
    uint32_t values[GJ_PROP_COUNT];
} GENJOB_PROPS;

/* Computed Win32 Job Object limit classes (SetJobObjectClasses, genjob.c) */
typedef struct GENJOB_CLASSES {
    uint32_t basic_limit_flags;
    uint32_t per_process_time_100ns_lo;
    uint32_t per_process_time_100ns_hi;
    uint32_t per_job_time_100ns_lo;
    uint32_t per_job_time_100ns_hi;
    uint32_t min_working_set_size;
    uint32_t max_working_set_size;
    uint32_t active_process_limit;
    uint32_t affinity;
    uint32_t priority_class;
    uint32_t scheduling_class;
    uint32_t ui_restrictions_class;
    uint32_t end_of_job_time_action;
    uint32_t process_memory_limit;
    uint32_t job_memory_limit;
    uint32_t security_limit_flags;
} GENJOB_CLASSES;

/* Per-process entry inside a job object */
typedef struct GENJOB_PROC_ENTRY {
    uint32_t used;
    uint32_t pid;
    uint32_t active;
    uint32_t exit_code;
    uint32_t abnormal_exit;
    uint32_t user_time_secs;
    uint32_t memory_bytes;
} GENJOB_PROC_ENTRY;

/* Per-resource instance (GENJOB_RESOURCE mirror, genjob.c lines 98-111) */
typedef struct GENJOB_RESOURCE {
    uint32_t in_use;
    uint32_t resid;
    uint32_t state;
    uint32_t online;
    uint32_t job_handle;
    uint32_t initial_pid;
    uint32_t has_netname_dep;
    uint32_t offline_event_signaled;
    uint32_t last_error;
    uint32_t active_process_count;
    uint32_t total_job_time_secs;
    uint32_t total_job_memory_bytes;
    uint32_t next_pid;
    uint8_t  resource_name[GENJOB_MAX_RESNAME];
    GENJOB_PROPS operational_props;
    GENJOB_PROPS stored_props;
    GENJOB_CLASSES classes;
    GENJOB_PROC_ENTRY procs[GENJOB_MAX_PROCS_PER_JOB];
} GENJOB_RESOURCE;

/* Event log entry mirroring utils.c ClusResLogEventWithName* */
typedef struct GENJOB_LOG_ENTRY {
    uint32_t resid;
    uint32_t level;
    uint32_t module;
    uint32_t message_id;
    uint32_t value;
} GENJOB_LOG_ENTRY;

/* -------------------------------------------------------------------------
 * Static property metadata table (genjob.c PROP_MIN__/MAX__/DEFAULT__)
 * ------------------------------------------------------------------------- */
static const GENJOB_PROP_META g_prop_meta[GJ_PROP_COUNT] = {
    /* CommandLine */                  { CLUSPROP_FORMAT_SZ,    0u, 0u, 0u,           RESUTIL_PROPITEM_REQUIRED },
    /* CurrentDirectory */             { CLUSPROP_FORMAT_SZ,    0u, 0u, 0u,           RESUTIL_PROPITEM_REQUIRED },
    /* InteractWithDesktop */          { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* UseNetworkName */               { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* UseDefaults */                  { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           0u },
    /* ProcsCanBreakaway */            { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* ProcsCanSilentlyBreakaway */    { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* SetActiveProcessLimit */        { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* ActiveProcessLimit */           { CLUSPROP_FORMAT_DWORD, 1u, 1u, 0xFFFFFFFFu,  0u },
    /* SetAffinity */                  { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* Affinity */                     { CLUSPROP_FORMAT_DWORD, 1u, 1u, 0xFFFFFFFFu,  0u },
    /* SetJobUserTimeLimit */          { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* PerJobUserTimeLimit */          { CLUSPROP_FORMAT_DWORD, 1u, 1u, 0xFFFFFFFFu,  0u },
    /* SetPriorityClass */             { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* PriorityClass */                { CLUSPROP_FORMAT_DWORD, 0u, 0u, 31u,          0u },
    /* SetProcessUserTimeLimit */      { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* PerProcessUserTimeLimit */      { CLUSPROP_FORMAT_DWORD, 1u, 1u, 0xFFFFFFFFu,  0u },
    /* SetSchedulingClass */           { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* SchedulingClass */              { CLUSPROP_FORMAT_DWORD, 5u, 0u, 9u,           0u },
    /* SetWorkingSetSize */            { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* MaximumWorkingSetSize */        { CLUSPROP_FORMAT_DWORD, 0u, 0u, 0xFFFFFFFFu,  0u },
    /* MinimumWorkingSetSize */        { CLUSPROP_FORMAT_DWORD, 0u, 0u, 0xFFFFFFFFu,  0u },
    /* ManipulateDesktops */           { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* ChangeDisplaySettings */        { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* AllowSystemShutdown */          { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* AccessGlobalAtoms */            { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* AllowOtherProcessUSERHandles */ { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* ReadFromClipboard */            { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* ChangeSystemParameters */       { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* WriteToClipboard */             { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* TerminateOnTimeLimit */         { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* SetJobMemoryLimit */            { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* JobMemoryLimit */               { CLUSPROP_FORMAT_DWORD, 0u, 0u, 0xFFFFFFFFu,  0u },
    /* SetProcessMemoryLimit */        { CLUSPROP_FORMAT_DWORD, 0u, 0u, 1u,           0u },
    /* ProcessMemoryLimit */           { CLUSPROP_FORMAT_DWORD, 0u, 0u, 0xFFFFFFFFu,  0u },
    /* AllowLocalAdminTokens */        { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED },
    /* AllowUseOfRestrictedTokens */   { CLUSPROP_FORMAT_DWORD, 1u, 0u, 1u,           RESUTIL_PROPITEM_SIGNED }
};

/* -------------------------------------------------------------------------
 * Static module globals (no heap)
 * ------------------------------------------------------------------------- */
static GENJOB_RESOURCE g_resources[GENJOB_MAX_RESOURCES];
static GENJOB_LOG_ENTRY g_log[GENJOB_MAX_LOG_ENTRIES];
static uint32_t g_log_head = 0u;
static uint32_t g_log_count = 0u;
static uint32_t g_next_job_handle = 0x100u;
static uint32_t g_online_resources = 0u;   /* GenJobOnlineResources */
static uint32_t g_completion_port = 0u;    /* GenJobPort handle */
static uint32_t g_completion_thread = 0u;  /* GenJobPortThread handle */
static uint32_t g_last_msg_id = 0u;
static uint32_t g_last_msg_value = 0u;
static uint32_t g_last_bytes_returned = 0u;
static uint32_t g_system_affinity_mask = GENJOB_SYSTEM_AFFINITY_MASK;
static uint8_t  g_io_buf[GENJOB_IO_BUF_SIZE];

/* -------------------------------------------------------------------------
 * Freestanding byte/string helpers (avoid memset/memcpy/__multi3)
 * ------------------------------------------------------------------------- */
static void gj_zero(void *dst, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

static void gj_copy(void *dst, const void *src, uint32_t len) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

static uint32_t gj_str_len(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint8_t gj_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t gj_is_alpha(uint8_t c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

static uint32_t gj_str_eq_ci(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len) {
        uint8_t ca = gj_lower(a[i]);
        uint8_t cb = gj_lower(b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
        i++;
    }
    return 1u;
}

/*
 * Multiply seconds (32-bit) by 10,000,000 (100ns units) into (lo, hi)
 * using only 32-bit shifts and adds so LLVM never emits __multi3.
 * 10000000 = 0x989680 = (1<<23) + (1<<20) + (1<<19) + (1<<15) + (1<<12) + (1<<10) + (1<<9) + (1<<7)
 */
static void gj_secs_to_100ns(uint32_t secs, uint32_t *out_lo, uint32_t *out_hi) {
    static const uint32_t bits[8] = { 23u, 20u, 19u, 15u, 12u, 10u, 9u, 7u };
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    uint32_t i;
    for (i = 0u; i < 8u; i++) {
        uint32_t sh = bits[i];
        uint32_t add_lo = secs << sh;
        uint32_t add_hi = secs >> (32u - sh);
        uint32_t new_lo = lo + add_lo;
        uint32_t carry = (new_lo < lo) ? 1u : 0u;
        lo = new_lo;
        hi = hi + add_hi + carry;
    }
    *out_lo = lo;
    *out_hi = hi;
}

static void gj_log_event(uint32_t resid, uint32_t level, uint32_t msg_id, uint32_t value) {
    GENJOB_LOG_ENTRY *e = &g_log[g_log_head];
    e->resid = resid;
    e->level = level;
    e->module = LOG_MODULE_GENJOB;
    e->message_id = msg_id;
    e->value = value;
    g_log_head = (g_log_head + 1u) % GENJOB_MAX_LOG_ENTRIES;
    if (g_log_count < GENJOB_MAX_LOG_ENTRIES) {
        g_log_count++;
    }
    g_last_msg_id = msg_id;
    g_last_msg_value = value;
}

static GENJOB_RESOURCE *gj_get_res(uint32_t resid) {
    if (resid == 0u || resid > GENJOB_MAX_RESOURCES) {
        return (GENJOB_RESOURCE *)0;
    }
    GENJOB_RESOURCE *r = &g_resources[resid - 1u];
    if (!r->in_use) {
        return (GENJOB_RESOURCE *)0;
    }
    return r;
}

static void gj_props_init_defaults(GENJOB_PROPS *p) {
    uint32_t i;
    gj_zero(p, (uint32_t)sizeof(GENJOB_PROPS));
    for (i = 0u; i < GJ_PROP_COUNT; i++) {
        p->values[i] = g_prop_meta[i].default_val;
    }
}

/*
 * Validate Win32 directory path (modeled after ResUtilIsPathValid in genjob.c).
 * Accepts drive-rooted paths like "C:\dir\sub" or UNC paths like "\\srv\share".
 */
static uint32_t gj_validate_path_buf(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    if (len == 0u || len >= GENJOB_MAX_DIR) {
        return 0u;
    }
    /* Reject control characters and illegal path chars */
    for (i = 0u; i < len; i++) {
        uint8_t c = buf[i];
        if (c < 32u || c == '"' || c == '<' || c == '>' || c == '|' || c == '*' || c == '?') {
            return 0u;
        }
        /* ':' only permitted as drive separator at index 1 */
        if (c == ':' && i != 1u) {
            return 0u;
        }
    }
    /* Drive-letter rooted: X:\ or X:/ */
    if (len >= 3u && gj_is_alpha(buf[0]) && buf[1] == ':' && (buf[2] == '\\' || buf[2] == '/')) {
        return 1u;
    }
    /* UNC rooted: \\server\share */
    if (len >= 5u && buf[0] == '\\' && buf[1] == '\\' && buf[2] != '\\') {
        for (i = 3u; i < len; i++) {
            if (buf[i] == '\\' && i + 1u < len && buf[i + 1u] != '\\') {
                return 1u;
            }
        }
    }
    return 0u;
}

static uint32_t gj_validate_cmdline_buf(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t has_non_space = 0u;
    if (len == 0u || len >= GENJOB_MAX_CMDLINE) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = buf[i];
        if (c < 32u && c != '\t') {
            return 0u;
        }
        if (c != ' ' && c != '\t') {
            has_non_space = 1u;
        }
    }
    return has_non_space;
}

static uint32_t gj_validate_props_struct(const GENJOB_PROPS *p, uint32_t has_netname_dep) {
    uint32_t i;
    uint32_t dir_len;

    for (i = 0u; i < GJ_PROP_COUNT; i++) {
        if (g_prop_meta[i].format == CLUSPROP_FORMAT_DWORD) {
            uint32_t v = p->values[i];
            if (v < g_prop_meta[i].min_val || v > g_prop_meta[i].max_val) {
                return ERROR_INVALID_PARAMETER;
            }
        }
    }

    /* Working set size check when enabled */
    if (p->values[GJ_PROP_SET_WORKING_SET_SIZE]) {
        uint32_t min_ws = p->values[GJ_PROP_MINIMUM_WORKING_SET_SIZE];
        uint32_t max_ws = p->values[GJ_PROP_MAXIMUM_WORKING_SET_SIZE];
        if (min_ws == 0u || max_ws == 0u || min_ws > max_ws) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    /* Affinity mask must be a non-empty subset of system affinity mask */
    if (p->values[GJ_PROP_SET_AFFINITY]) {
        uint32_t aff = p->values[GJ_PROP_AFFINITY];
        if (aff == 0u || (aff & g_system_affinity_mask) != aff) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    /* Memory limits must be non-zero if explicitly enabled */
    if (p->values[GJ_PROP_SET_JOB_MEMORY_LIMIT] && p->values[GJ_PROP_JOB_MEMORY_LIMIT] == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (p->values[GJ_PROP_SET_PROCESS_MEMORY_LIMIT] && p->values[GJ_PROP_PROCESS_MEMORY_LIMIT] == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if (p->values[GJ_PROP_SET_JOB_MEMORY_LIMIT] &&
        p->values[GJ_PROP_SET_PROCESS_MEMORY_LIMIT] &&
        p->values[GJ_PROP_PROCESS_MEMORY_LIMIT] > p->values[GJ_PROP_JOB_MEMORY_LIMIT]) {
        return ERROR_INVALID_PARAMETER;
    }

    /* CurrentDirectory validation (genjob.c GenJobValidatePrivateResProperties) */
    dir_len = gj_str_len(p->current_directory, GENJOB_MAX_DIR);
    if (dir_len > 0u && !gj_validate_path_buf(p->current_directory, dir_len)) {
        return ERROR_INVALID_PARAMETER;
    }

    /* Network name dependency check (genjob.c line 2292) */
    if (p->values[GJ_PROP_USE_NETWORK_NAME] && !has_netname_dep) {
        return ERROR_DEPENDENCY_NOT_FOUND;
    }

    return ERROR_SUCCESS;
}

/*
 * Build Win32 job object classes from operational properties
 * (mirrors SetJobObjectClasses in genjob.c).
 */
static void gj_build_classes(const GENJOB_PROPS *jobProps, GENJOB_CLASSES *cls) {
    gj_zero(cls, (uint32_t)sizeof(GENJOB_CLASSES));

    /* Defaults matching genjob.c lines 1134-1139 */
    cls->ui_restrictions_class = JOB_OBJECT_UILIMIT_NONE;
    cls->security_limit_flags = 0u;
    cls->basic_limit_flags = JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION;
    cls->end_of_job_time_action = JOB_OBJECT_TERMINATE_AT_END_OF_JOB;

    if (!jobProps->values[GJ_PROP_USE_DEFAULTS]) {
        if (jobProps->values[GJ_PROP_SET_PROCESS_USER_TIME_LIMIT]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_PROCESS_TIME;
            gj_secs_to_100ns(jobProps->values[GJ_PROP_PER_PROCESS_USER_TIME_LIMIT],
                             &cls->per_process_time_100ns_lo,
                             &cls->per_process_time_100ns_hi);
        }

        if (jobProps->values[GJ_PROP_SET_JOB_USER_TIME_LIMIT]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_JOB_TIME;
            gj_secs_to_100ns(jobProps->values[GJ_PROP_PER_JOB_USER_TIME_LIMIT],
                             &cls->per_job_time_100ns_lo,
                             &cls->per_job_time_100ns_hi);
        }

        if (jobProps->values[GJ_PROP_SET_WORKING_SET_SIZE]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_WORKINGSET;
            cls->min_working_set_size = jobProps->values[GJ_PROP_MINIMUM_WORKING_SET_SIZE];
            cls->max_working_set_size = jobProps->values[GJ_PROP_MAXIMUM_WORKING_SET_SIZE];
        }

        if (jobProps->values[GJ_PROP_SET_ACTIVE_PROCESS_LIMIT]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            cls->active_process_limit = jobProps->values[GJ_PROP_ACTIVE_PROCESS_LIMIT];
        }

        if (jobProps->values[GJ_PROP_SET_AFFINITY]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_AFFINITY;
            cls->affinity = jobProps->values[GJ_PROP_AFFINITY];
        }

        if (jobProps->values[GJ_PROP_SET_PRIORITY_CLASS]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_PRIORITY_CLASS;
            cls->priority_class = jobProps->values[GJ_PROP_PRIORITY_CLASS];
        }

        if (jobProps->values[GJ_PROP_SET_SCHEDULING_CLASS]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_SCHEDULING_CLASS;
            cls->scheduling_class = jobProps->values[GJ_PROP_SCHEDULING_CLASS];
        }

        if (jobProps->values[GJ_PROP_PROCS_CAN_BREAKAWAY]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_BREAKAWAY_OK;
        }

        if (jobProps->values[GJ_PROP_PROCS_CAN_SILENTLY_BREAKAWAY]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
        }

        /* Basic UI restrictions (inverted booleans as in genjob.c) */
        if (!jobProps->values[GJ_PROP_MANIPULATE_DESKTOPS]) {
            cls->ui_restrictions_class |= JOB_OBJECT_UILIMIT_DESKTOP;
        }
        if (!jobProps->values[GJ_PROP_CHANGE_DISPLAY_SETTINGS]) {
            cls->ui_restrictions_class |= JOB_OBJECT_UILIMIT_DISPLAYSETTINGS;
        }
        if (!jobProps->values[GJ_PROP_ALLOW_SYSTEM_SHUTDOWN]) {
            cls->ui_restrictions_class |= JOB_OBJECT_UILIMIT_EXITWINDOWS;
        }
        if (!jobProps->values[GJ_PROP_ACCESS_GLOBAL_ATOMS]) {
            cls->ui_restrictions_class |= JOB_OBJECT_UILIMIT_GLOBALATOMS;
        }
        if (!jobProps->values[GJ_PROP_ALLOW_OTHER_PROCESS_USER_HANDLES]) {
            cls->ui_restrictions_class |= JOB_OBJECT_UILIMIT_HANDLES;
        }
        if (!jobProps->values[GJ_PROP_READ_FROM_CLIPBOARD]) {
            cls->ui_restrictions_class |= JOB_OBJECT_UILIMIT_READCLIPBOARD;
        }
        if (!jobProps->values[GJ_PROP_CHANGE_SYSTEM_PARAMETERS]) {
            cls->ui_restrictions_class |= JOB_OBJECT_UILIMIT_SYSTEMPARAMETERS;
        }
        if (!jobProps->values[GJ_PROP_WRITE_TO_CLIPBOARD]) {
            cls->ui_restrictions_class |= JOB_OBJECT_UILIMIT_WRITECLIPBOARD;
        }

        /* End of job time action */
        if (!jobProps->values[GJ_PROP_TERMINATE_ON_TIME_LIMIT]) {
            cls->end_of_job_time_action = JOB_OBJECT_POST_AT_END_OF_JOB;
        }

        /* Extended limits */
        if (jobProps->values[GJ_PROP_SET_PROCESS_MEMORY_LIMIT]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY;
            cls->process_memory_limit = jobProps->values[GJ_PROP_PROCESS_MEMORY_LIMIT];
        }
        if (jobProps->values[GJ_PROP_SET_JOB_MEMORY_LIMIT]) {
            cls->basic_limit_flags |= JOB_OBJECT_LIMIT_JOB_MEMORY;
            cls->job_memory_limit = jobProps->values[GJ_PROP_JOB_MEMORY_LIMIT];
        }

        /* Security limits */
        if (!jobProps->values[GJ_PROP_ALLOW_USE_OF_RESTRICTED_TOKENS]) {
            cls->security_limit_flags |= JOB_OBJECT_SECURITY_RESTRICTED_TOKEN;
        }
        if (!jobProps->values[GJ_PROP_ALLOW_LOCAL_ADMIN_TOKENS]) {
            cls->security_limit_flags |= JOB_OBJECT_SECURITY_NO_ADMIN;
        }
    }
}

/*
 * Completion port setup/teardown (genjob.c GenJobInitializeCompletionPort,
 * GenJobTearDownCompletionPort).
 */
static void gj_init_completion_port(void) {
    if (g_completion_port == 0u) {
        g_completion_port = 0x500u;
        g_completion_thread = 0x600u;
    }
}

static void gj_teardown_completion_port(void) {
    g_completion_thread = 0u;
    g_completion_port = 0u;
}

static void gj_terminate_internal(GENJOB_RESOURCE *r) {
    uint32_t i;
    for (i = 0u; i < GENJOB_MAX_PROCS_PER_JOB; i++) {
        if (r->procs[i].used && r->procs[i].active) {
            r->procs[i].active = 0u;
            r->procs[i].exit_code = 1u;
            gj_log_event(r->resid, LOG_NOISE, JOB_OBJECT_MSG_EXIT_PROCESS, r->procs[i].pid);
        }
    }
    r->active_process_count = 0u;
    r->job_handle = 0u;
    if (r->online) {
        if (g_online_resources > 0u) {
            g_online_resources--;
            if (g_online_resources == 0u) {
                gj_teardown_completion_port();
            }
        }
        r->online = 0u;
    }
    r->offline_event_signaled = 1u;
    r->state = CLUSTER_RESOURCE_OFFLINE;
    gj_log_event(r->resid, LOG_NOISE, JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO, 0u);
}

/* -------------------------------------------------------------------------
 * Exported API
 * ------------------------------------------------------------------------- */

WASM_EXPORT void genjob_reset(void) {
    gj_zero(g_resources, (uint32_t)sizeof(g_resources));
    gj_zero(g_log, (uint32_t)sizeof(g_log));
    gj_zero(g_io_buf, (uint32_t)sizeof(g_io_buf));
    g_log_head = 0u;
    g_log_count = 0u;
    g_next_job_handle = 0x100u;
    g_online_resources = 0u;
    g_completion_port = 0u;
    g_completion_thread = 0u;
    g_last_msg_id = 0u;
    g_last_msg_value = 0u;
    g_last_bytes_returned = 0u;
    g_system_affinity_mask = GENJOB_SYSTEM_AFFINITY_MASK;
}

WASM_EXPORT uint32_t genjob_get_io_buf_ptr(void) {
    return (uint32_t)g_io_buf;
}

WASM_EXPORT uint32_t genjob_get_io_buf_size(void) {
    return GENJOB_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t genjob_get_prop_count(void) {
    return GJ_PROP_COUNT;
}

WASM_EXPORT uint32_t genjob_get_prop_meta(uint32_t prop_id, uint32_t field) {
    if (prop_id >= GJ_PROP_COUNT) {
        return 0u;
    }
    switch (field) {
    case 0u: return g_prop_meta[prop_id].format;
    case 1u: return g_prop_meta[prop_id].default_val;
    case 2u: return g_prop_meta[prop_id].min_val;
    case 3u: return g_prop_meta[prop_id].max_val;
    case 4u: return g_prop_meta[prop_id].flags;
    default: return 0u;
    }
}

WASM_EXPORT void genjob_set_system_affinity_mask(uint32_t mask) {
    g_system_affinity_mask = mask ? mask : 1u;
}

/*
 * Startup version and resource type check (genjob.c Startup).
 * If io_buf holds "Generic Job Object" (ASCII, case-insensitive) and
 * version range covers CLRES_VERSION_V1_00, returns ERROR_SUCCESS.
 */
WASM_EXPORT uint32_t genjob_startup(uint32_t min_ver, uint32_t max_ver, uint32_t name_len) {
    static const uint8_t expected[] = "Generic Job Object";
    if (min_ver > CLRES_VERSION_V1_00 || max_ver < CLRES_VERSION_V1_00) {
        return ERROR_REVISION_MISMATCH;
    }
    if (name_len == 0u || name_len >= GENJOB_IO_BUF_SIZE) {
        return ERROR_CLUSTER_RESNAME_NOT_FOUND;
    }
    g_io_buf[name_len] = 0u;
    if (!gj_str_eq_ci(g_io_buf, expected, sizeof(expected))) {
        return ERROR_CLUSTER_RESNAME_NOT_FOUND;
    }
    return ERROR_SUCCESS;
}

/*
 * GenJobOpen: allocates a static slot and initializes default properties.
 * Returns resid (1..GENJOB_MAX_RESOURCES) or 0 on failure.
 */
WASM_EXPORT uint32_t genjob_open(uint32_t name_len) {
    uint32_t i;
    for (i = 0u; i < GENJOB_MAX_RESOURCES; i++) {
        if (!g_resources[i].in_use) {
            GENJOB_RESOURCE *r = &g_resources[i];
            gj_zero(r, (uint32_t)sizeof(GENJOB_RESOURCE));
            r->in_use = 1u;
            r->resid = i + 1u;
            r->state = CLUSTER_RESOURCE_OFFLINE;
            r->next_pid = 1000u + (i * 100u);
            if (name_len > 0u) {
                uint32_t copy_len = name_len < (GENJOB_MAX_RESNAME - 1u)
                    ? name_len : (GENJOB_MAX_RESNAME - 1u);
                gj_copy(r->resource_name, g_io_buf, copy_len);
                r->resource_name[copy_len] = 0u;
            }
            gj_props_init_defaults(&r->stored_props);
            gj_props_init_defaults(&r->operational_props);
            return r->resid;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t genjob_set_netname_dependency(uint32_t resid, uint32_t has_dep) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r->has_netname_dep = has_dep ? 1u : 0u;
    return ERROR_SUCCESS;
}

/* Set a DWORD property in stored_props with min/max validation. */
WASM_EXPORT uint32_t genjob_set_dword_prop(uint32_t resid, uint32_t prop_id, uint32_t val) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (prop_id >= GJ_PROP_COUNT || g_prop_meta[prop_id].format != CLUSPROP_FORMAT_DWORD) {
        return ERROR_INVALID_PARAMETER;
    }
    if (val < g_prop_meta[prop_id].min_val || val > g_prop_meta[prop_id].max_val) {
        return ERROR_INVALID_PARAMETER;
    }
    if (prop_id == GJ_PROP_USE_NETWORK_NAME && val && !r->has_netname_dep) {
        return ERROR_DEPENDENCY_NOT_FOUND;
    }
    r->stored_props.values[prop_id] = val;
    if (r->online) {
        return ERROR_RESOURCE_PROPERTIES_STORED;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t genjob_get_dword_prop(uint32_t resid, uint32_t prop_id) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r || prop_id >= GJ_PROP_COUNT) {
        return 0u;
    }
    return r->stored_props.values[prop_id];
}

/* Set CommandLine from g_io_buf[0..len-1]. */
WASM_EXPORT uint32_t genjob_set_command_line(uint32_t resid, uint32_t len) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (!gj_validate_cmdline_buf(g_io_buf, len)) {
        return ERROR_INVALID_PARAMETER;
    }
    gj_zero(r->stored_props.command_line, GENJOB_MAX_CMDLINE);
    gj_copy(r->stored_props.command_line, g_io_buf, len);
    return r->online ? ERROR_RESOURCE_PROPERTIES_STORED : ERROR_SUCCESS;
}

/* Set CurrentDirectory from g_io_buf[0..len-1]. */
WASM_EXPORT uint32_t genjob_set_current_directory(uint32_t resid, uint32_t len) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (!gj_validate_path_buf(g_io_buf, len)) {
        return ERROR_INVALID_PARAMETER;
    }
    gj_zero(r->stored_props.current_directory, GENJOB_MAX_DIR);
    gj_copy(r->stored_props.current_directory, g_io_buf, len);
    return r->online ? ERROR_RESOURCE_PROPERTIES_STORED : ERROR_SUCCESS;
}

WASM_EXPORT uint32_t genjob_validate_props(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    return gj_validate_props_struct(&r->stored_props, r->has_netname_dep);
}

WASM_EXPORT uint32_t genjob_validate_path(uint32_t len) {
    return gj_validate_path_buf(g_io_buf, len);
}

WASM_EXPORT uint32_t genjob_validate_command_line(uint32_t len) {
    return gj_validate_cmdline_buf(g_io_buf, len);
}

/*
 * GenJobOnline + GenJobOnlineThread (genjob.c).
 * Validates required CommandLine and CurrentDirectory, creates job object,
 * builds limit classes, initializes shared completion port, and adds the
 * initial process to the job process table.
 */
WASM_EXPORT uint32_t genjob_online(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    uint32_t status;
    uint32_t cmd_len;
    uint32_t dir_len;
    uint32_t pid;

    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (r->job_handle != 0u) {
        return ERROR_NOT_READY;
    }

    cmd_len = gj_str_len(r->stored_props.command_line, GENJOB_MAX_CMDLINE);
    dir_len = gj_str_len(r->stored_props.current_directory, GENJOB_MAX_DIR);
    if (cmd_len == 0u || dir_len == 0u) {
        r->state = CLUSTER_RESOURCE_FAILED;
        r->last_error = ERROR_INVALID_PARAMETER;
        gj_log_event(resid, LOG_CRITICAL, RES_GENJOB_CREATE_FAILED, ERROR_INVALID_PARAMETER);
        return ERROR_INVALID_PARAMETER;
    }

    status = gj_validate_props_struct(&r->stored_props, r->has_netname_dep);
    if (status != ERROR_SUCCESS) {
        r->state = CLUSTER_RESOURCE_FAILED;
        r->last_error = status;
        gj_log_event(resid, LOG_CRITICAL, RES_GENJOB_CREATE_FAILED, status);
        return status;
    }

    gj_copy(&r->operational_props, &r->stored_props, (uint32_t)sizeof(GENJOB_PROPS));
    gj_build_classes(&r->operational_props, &r->classes);

    g_online_resources++;
    if (g_online_resources == 1u) {
        gj_init_completion_port();
    }

    r->job_handle = g_next_job_handle++;
    r->offline_event_signaled = 0u;
    r->total_job_time_secs = 0u;
    r->total_job_memory_bytes = 0u;
    gj_zero(r->procs, (uint32_t)sizeof(r->procs));

    /* Spawn and assign initial process (mirrors CreateProcess + AssignProcessToJobObject) */
    pid = r->next_pid++;
    r->procs[0].used = 1u;
    r->procs[0].pid = pid;
    r->procs[0].active = 1u;
    r->initial_pid = pid;
    r->active_process_count = 1u;
    r->online = 1u;
    r->state = CLUSTER_RESOURCE_ONLINE;
    r->last_error = ERROR_SUCCESS;

    gj_log_event(resid, LOG_NOISE, JOB_OBJECT_MSG_NEW_PROCESS, pid);
    return ERROR_SUCCESS;
}

/* Add a child process to the job while enforcing ActiveProcessLimit. */
WASM_EXPORT uint32_t genjob_assign_process(uint32_t resid, uint32_t pid, uint32_t mem_bytes) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    uint32_t i;
    uint32_t assigned_pid;

    if (!r || !r->online) {
        return ERROR_NOT_READY;
    }

    if ((r->classes.basic_limit_flags & JOB_OBJECT_LIMIT_ACTIVE_PROCESS) &&
        r->active_process_count >= r->classes.active_process_limit) {
        gj_log_event(resid, LOG_UNUSUAL, JOB_OBJECT_MSG_ACTIVE_PROCESS_LIMIT, r->active_process_count);
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    if ((r->classes.basic_limit_flags & JOB_OBJECT_LIMIT_PROCESS_MEMORY) &&
        mem_bytes > r->classes.process_memory_limit) {
        gj_log_event(resid, LOG_UNUSUAL, JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT, pid);
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    if ((r->classes.basic_limit_flags & JOB_OBJECT_LIMIT_JOB_MEMORY) &&
        (r->total_job_memory_bytes + mem_bytes) > r->classes.job_memory_limit) {
        gj_log_event(resid, LOG_UNUSUAL, JOB_OBJECT_MSG_JOB_MEMORY_LIMIT, pid);
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    assigned_pid = pid ? pid : r->next_pid++;
    for (i = 0u; i < GENJOB_MAX_PROCS_PER_JOB; i++) {
        if (!r->procs[i].used) {
            r->procs[i].used = 1u;
            r->procs[i].pid = assigned_pid;
            r->procs[i].active = 1u;
            r->procs[i].exit_code = 0u;
            r->procs[i].abnormal_exit = 0u;
            r->procs[i].user_time_secs = 0u;
            r->procs[i].memory_bytes = mem_bytes;
            r->active_process_count++;
            r->total_job_memory_bytes += mem_bytes;
            gj_log_event(resid, LOG_NOISE, JOB_OBJECT_MSG_NEW_PROCESS, assigned_pid);
            return assigned_pid;
        }
    }
    return 0u;
}

/* Record process exit and handle JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO. */
WASM_EXPORT uint32_t genjob_exit_process(uint32_t resid, uint32_t pid, uint32_t exit_code, uint32_t abnormal) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    uint32_t i;
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    for (i = 0u; i < GENJOB_MAX_PROCS_PER_JOB; i++) {
        if (r->procs[i].used && r->procs[i].pid == pid && r->procs[i].active) {
            r->procs[i].active = 0u;
            r->procs[i].exit_code = exit_code;
            r->procs[i].abnormal_exit = abnormal ? 1u : 0u;
            if (r->total_job_memory_bytes >= r->procs[i].memory_bytes) {
                r->total_job_memory_bytes -= r->procs[i].memory_bytes;
            } else {
                r->total_job_memory_bytes = 0u;
            }
            if (r->active_process_count > 0u) {
                r->active_process_count--;
            }
            gj_log_event(resid, abnormal ? LOG_UNUSUAL : LOG_NOISE,
                         abnormal ? JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS : JOB_OBJECT_MSG_EXIT_PROCESS,
                         pid);
            if (r->active_process_count == 0u) {
                r->offline_event_signaled = 1u;
                gj_log_event(resid, LOG_UNUSUAL, JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO, 0u);
            }
            return ERROR_SUCCESS;
        }
    }
    return ERROR_INVALID_PARAMETER;
}

/* Advance CPU time for a process and check process/job time limits. */
WASM_EXPORT uint32_t genjob_tick_process_time(uint32_t resid, uint32_t pid, uint32_t delta_secs) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    uint32_t i;
    if (!r || !r->online) {
        return ERROR_NOT_READY;
    }
    for (i = 0u; i < GENJOB_MAX_PROCS_PER_JOB; i++) {
        if (r->procs[i].used && r->procs[i].pid == pid && r->procs[i].active) {
            r->procs[i].user_time_secs += delta_secs;
            r->total_job_time_secs += delta_secs;

            if ((r->classes.basic_limit_flags & JOB_OBJECT_LIMIT_PROCESS_TIME) &&
                r->procs[i].user_time_secs >= r->operational_props.values[GJ_PROP_PER_PROCESS_USER_TIME_LIMIT]) {
                gj_log_event(resid, LOG_UNUSUAL, JOB_OBJECT_MSG_END_OF_PROCESS_TIME, pid);
                return JOB_OBJECT_MSG_END_OF_PROCESS_TIME;
            }

            if ((r->classes.basic_limit_flags & JOB_OBJECT_LIMIT_JOB_TIME) &&
                r->total_job_time_secs >= r->operational_props.values[GJ_PROP_PER_JOB_USER_TIME_LIMIT]) {
                gj_log_event(resid, LOG_UNUSUAL, JOB_OBJECT_MSG_END_OF_JOB_TIME, r->total_job_time_secs);
                if (r->classes.end_of_job_time_action == JOB_OBJECT_TERMINATE_AT_END_OF_JOB) {
                    gj_terminate_internal(r);
                }
                return JOB_OBJECT_MSG_END_OF_JOB_TIME;
            }
            return 0u;
        }
    }
    return ERROR_INVALID_PARAMETER;
}

WASM_EXPORT void genjob_terminate(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return;
    }
    gj_terminate_internal(r);
}

WASM_EXPORT uint32_t genjob_offline(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    gj_terminate_internal(r);
    return ERROR_SUCCESS;
}

WASM_EXPORT void genjob_close(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return;
    }
    if (r->online || r->job_handle != 0u) {
        gj_terminate_internal(r);
    }
    gj_zero(r, (uint32_t)sizeof(GENJOB_RESOURCE));
}

/* LooksAlive / IsAlive (genjob.c VerifyApp) */
WASM_EXPORT uint32_t genjob_looks_alive(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r || !r->online || r->job_handle == 0u) {
        return 0u;
    }
    return r->active_process_count > 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t genjob_is_alive(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r || !r->online || r->job_handle == 0u || r->offline_event_signaled) {
        return 0u;
    }
    return r->active_process_count > 0u ? 1u : 0u;
}

/* Inspect computed job object limit class fields. */
WASM_EXPORT uint32_t genjob_get_class_field(uint32_t resid, uint32_t field) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        return 0u;
    }
    switch (field) {
    case 0u:  return r->classes.basic_limit_flags;
    case 1u:  return r->classes.per_process_time_100ns_lo;
    case 2u:  return r->classes.per_process_time_100ns_hi;
    case 3u:  return r->classes.per_job_time_100ns_lo;
    case 4u:  return r->classes.per_job_time_100ns_hi;
    case 5u:  return r->classes.min_working_set_size;
    case 6u:  return r->classes.max_working_set_size;
    case 7u:  return r->classes.active_process_limit;
    case 8u:  return r->classes.affinity;
    case 9u:  return r->classes.priority_class;
    case 10u: return r->classes.scheduling_class;
    case 11u: return r->classes.ui_restrictions_class;
    case 12u: return r->classes.end_of_job_time_action;
    case 13u: return r->classes.process_memory_limit;
    case 14u: return r->classes.job_memory_limit;
    case 15u: return r->classes.security_limit_flags;
    default:  return 0u;
    }
}

/* Inspect resource state/counters. */
WASM_EXPORT uint32_t genjob_get_state(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    return r ? r->state : CLUSTER_RESOURCE_OFFLINE;
}

WASM_EXPORT uint32_t genjob_get_active_process_count(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    return r ? r->active_process_count : 0u;
}

WASM_EXPORT uint32_t genjob_get_initial_pid(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    return r ? r->initial_pid : 0u;
}

WASM_EXPORT uint32_t genjob_get_online_resource_count(void) {
    return g_online_resources;
}

WASM_EXPORT uint32_t genjob_get_completion_port_active(void) {
    return g_completion_port != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t genjob_get_offline_event(uint32_t resid) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    return r ? r->offline_event_signaled : 0u;
}

WASM_EXPORT uint32_t genjob_get_log_count(void) {
    return g_log_count;
}

WASM_EXPORT uint32_t genjob_get_last_msg_id(void) {
    return g_last_msg_id;
}

WASM_EXPORT uint32_t genjob_get_last_msg_value(void) {
    return g_last_msg_value;
}

WASM_EXPORT uint32_t genjob_get_last_bytes_returned(void) {
    return g_last_bytes_returned;
}

/*
 * GenJobGetPids (genjob.c LOADBAL_SUPPORT): writes active PIDs as 32-bit
 * little-endian DWORDs into g_io_buf.
 */
WASM_EXPORT uint32_t genjob_get_pids(uint32_t resid, uint32_t out_buf_size) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    uint32_t i;
    uint32_t count = 0u;
    uint32_t required;
    uint32_t *out = (uint32_t *)g_io_buf;

    if (!r) {
        g_last_bytes_returned = 0u;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    for (i = 0u; i < GENJOB_MAX_PROCS_PER_JOB; i++) {
        if (r->procs[i].used && r->procs[i].active) {
            count++;
        }
    }
    required = count * 4u;
    g_last_bytes_returned = required;
    if (out_buf_size < required || required > GENJOB_IO_BUF_SIZE) {
        return ERROR_MORE_DATA;
    }

    count = 0u;
    for (i = 0u; i < GENJOB_MAX_PROCS_PER_JOB; i++) {
        if (r->procs[i].used && r->procs[i].active) {
            out[count++] = r->procs[i].pid;
        }
    }
    return ERROR_SUCCESS;
}

/*
 * GenJobResourceControl (genjob.c).
 */
WASM_EXPORT uint32_t genjob_resource_control(uint32_t resid, uint32_t control_code, uint32_t out_buf_size) {
    GENJOB_RESOURCE *r = gj_get_res(resid);
    if (!r) {
        g_last_bytes_returned = 0u;
        return ERROR_RESOURCE_NOT_FOUND;
    }

    switch (control_code) {
    case CLUSCTL_RESOURCE_UNKNOWN:
        g_last_bytes_returned = 0u;
        return ERROR_SUCCESS;

    case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS: {
        uint32_t required = GJ_PROP_COUNT * 4u;
        uint32_t i;
        uint32_t *out = (uint32_t *)g_io_buf;
        g_last_bytes_returned = required;
        if (out_buf_size < required || required > GENJOB_IO_BUF_SIZE) {
            return ERROR_MORE_DATA;
        }
        for (i = 0u; i < GJ_PROP_COUNT; i++) {
            out[i] = g_prop_meta[i].format;
        }
        return ERROR_SUCCESS;
    }

    case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES: {
        uint32_t required = GJ_PROP_COUNT * 4u;
        uint32_t i;
        uint32_t *out = (uint32_t *)g_io_buf;
        g_last_bytes_returned = required;
        if (out_buf_size < required || required > GENJOB_IO_BUF_SIZE) {
            return ERROR_MORE_DATA;
        }
        for (i = 0u; i < GJ_PROP_COUNT; i++) {
            out[i] = i;
        }
        return ERROR_SUCCESS;
    }

    case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES: {
        uint32_t required = GJ_PROP_COUNT * 4u;
        uint32_t i;
        uint32_t *out = (uint32_t *)g_io_buf;
        g_last_bytes_returned = required;
        if (out_buf_size < required || required > GENJOB_IO_BUF_SIZE) {
            return ERROR_MORE_DATA;
        }
        for (i = 0u; i < GJ_PROP_COUNT; i++) {
            out[i] = r->stored_props.values[i];
        }
        return ERROR_SUCCESS;
    }

    case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES:
        g_last_bytes_returned = 0u;
        return gj_validate_props_struct(&r->stored_props, r->has_netname_dep);

    case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES:
        g_last_bytes_returned = 0u;
        if (gj_validate_props_struct(&r->stored_props, r->has_netname_dep) != ERROR_SUCCESS) {
            return ERROR_INVALID_DATA;
        }
        if (r->online) {
            return ERROR_RESOURCE_PROPERTIES_STORED;
        }
        return ERROR_SUCCESS;

    case CLUSCTL_RESOURCE_GET_LOADBAL_PROCESS_LIST:
        return genjob_get_pids(resid, out_buf_size);

    default:
        g_last_bytes_returned = 0u;
        return ERROR_INVALID_FUNCTION;
    }
}

/*
 * GenJobResourceTypeControl (genjob.c).
 */
WASM_EXPORT uint32_t genjob_resource_type_control(uint32_t control_code, uint32_t out_buf_size) {
    switch (control_code) {
    case CLUSCTL_RESOURCE_TYPE_UNKNOWN:
        g_last_bytes_returned = 0u;
        return ERROR_SUCCESS;

    case CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS: {
        uint32_t required = GJ_PROP_COUNT * 4u;
        uint32_t i;
        uint32_t *out = (uint32_t *)g_io_buf;
        g_last_bytes_returned = required;
        if (out_buf_size < required || required > GENJOB_IO_BUF_SIZE) {
            return ERROR_MORE_DATA;
        }
        for (i = 0u; i < GJ_PROP_COUNT; i++) {
            out[i] = g_prop_meta[i].format;
        }
        return ERROR_SUCCESS;
    }

    case CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES: {
        uint32_t required = GJ_PROP_COUNT * 4u;
        uint32_t i;
        uint32_t *out = (uint32_t *)g_io_buf;
        g_last_bytes_returned = required;
        if (out_buf_size < required || required > GENJOB_IO_BUF_SIZE) {
            return ERROR_MORE_DATA;
        }
        for (i = 0u; i < GJ_PROP_COUNT; i++) {
            out[i] = i;
        }
        return ERROR_SUCCESS;
    }

    default:
        g_last_bytes_returned = 0u;
        return ERROR_INVALID_FUNCTION;
    }
}
