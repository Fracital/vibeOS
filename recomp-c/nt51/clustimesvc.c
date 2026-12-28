/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Time Service
 * Resource DLL (timesvc).
 *
 * Primary source:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/resdll/timesvc/timesvc.c
 * Referenced headers:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/timeserv/inc/tsapi.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/clusapi.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/resapi.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winerror.h
 *
 * No heap allocation, no libc, no struct copy builtins (static byte loops only).
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;

/* Win32 / DLL constants (public/sdk/inc/winerror.h) */
#define DLL_PROCESS_DETACH              0u
#define DLL_PROCESS_ATTACH              1u

#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_FUNCTION          1u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_ALREADY_EXISTS            183u
#define ERROR_MORE_DATA                 234u
#define WAIT_TIMEOUT                    258u
#define ERROR_SERVICE_ALREADY_RUNNING   1056u
#define ERROR_RESOURCE_NOT_FOUND        5007u

/* Resource API constants (public/sdk/inc/resapi.h) */
#define CLRES_VERSION_V1_00             0x00000100u
#define CLRES_V1_FUNCTION_SIZE          52u /* 13 * sizeof(uint32_t) in CLRES_V1_FUNCTIONS */

/* LOG_LEVEL enum (public/sdk/inc/resapi.h:122-127) */
#define LOG_INFORMATION                 0u
#define LOG_WARNING                     1u
#define LOG_ERROR                       2u
#define LOG_SEVERE                      3u

/* Cluster notification flags (public/sdk/inc/clusapi.h:306,337) */
#define CLUSTER_CHANGE_RESOURCE_STATE   0x00000100u
#define CLUSTER_CHANGE_HANDLE_CLOSE     0x80000000u

/* CLUSTER_RESOURCE_STATE enum (public/sdk/inc/clusapi.h:758-768) */
#define CLUSTER_RESOURCE_STATE_UNKNOWN  0xFFFFFFFFu
#define CLUSTER_RESOURCE_INHERITED      0u
#define CLUSTER_RESOURCE_INITIALIZING   1u
#define CLUSTER_RESOURCE_ONLINE         2u
#define CLUSTER_RESOURCE_OFFLINE        3u
#define CLUSTER_RESOURCE_FAILED         4u
#define CLUSTER_RESOURCE_PENDING        128u
#define CLUSTER_RESOURCE_ONLINE_PENDING 129u
#define CLUSTER_RESOURCE_OFFLINE_PEND   130u

/* Cluster control code macros (public/sdk/inc/clusapi.h:1053-1190) */
#define CLUS_ACCESS_ANY                 0u
#define CLUS_ACCESS_READ                1u
#define CLUS_ACCESS_WRITE               2u
#define CLUS_NO_MODIFY                  0u
#define CLUS_MODIFY                     1u
#define CLUS_OBJECT_RESOURCE            1u

#define CLUSCTL_ACCESS_SHIFT            0u
#define CLUSCTL_FUNCTION_SHIFT          2u
#define CLUSCTL_MODIFY_SHIFT            22u
#define CLUSCTL_OBJECT_SHIFT            24u

#define CLCTL_EXTERNAL_CODE(func, access, modify) \
    (((access) << CLUSCTL_ACCESS_SHIFT) | \
     ((func) << CLUSCTL_FUNCTION_SHIFT) | \
     ((modify) << CLUSCTL_MODIFY_SHIFT))

#define CLUSCTL_RESOURCE_CODE(func) \
    ((CLUS_OBJECT_RESOURCE << CLUSCTL_OBJECT_SHIFT) | (func))

#define CLCTL_UNKNOWN                   CLCTL_EXTERNAL_CODE(0u, CLUS_ACCESS_ANY, CLUS_NO_MODIFY)
#define CLCTL_GET_CHARACTERISTICS       CLCTL_EXTERNAL_CODE(1u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_FLAGS                 CLCTL_EXTERNAL_CODE(2u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_NAME                  CLCTL_EXTERNAL_CODE(10u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_RESOURCE_TYPE         CLCTL_EXTERNAL_CODE(11u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)
#define CLCTL_GET_ID                    CLCTL_EXTERNAL_CODE(14u, CLUS_ACCESS_READ, CLUS_NO_MODIFY)

#define CLUSCTL_RESOURCE_UNKNOWN             CLUSCTL_RESOURCE_CODE(CLCTL_UNKNOWN)
#define CLUSCTL_RESOURCE_GET_CHARACTERISTICS CLUSCTL_RESOURCE_CODE(CLCTL_GET_CHARACTERISTICS)
#define CLUSCTL_RESOURCE_GET_FLAGS           CLUSCTL_RESOURCE_CODE(CLCTL_GET_FLAGS)
#define CLUSCTL_RESOURCE_GET_NAME            CLUSCTL_RESOURCE_CODE(CLCTL_GET_NAME)
#define CLUSCTL_RESOURCE_GET_RESOURCE_TYPE   CLUSCTL_RESOURCE_CODE(CLCTL_GET_RESOURCE_TYPE)
#define CLUSCTL_RESOURCE_GET_ID              CLUSCTL_RESOURCE_CODE(CLCTL_GET_ID)

/* timesvc.c definitions */
#define NOTIFY_KEY_RESOURCE_STATE       1u
#define MAX_RESOURCE_NAME_LENGTH        256u
#define MAX_COMPUTERNAME_LENGTH         15u
#define NOTIFY_INITIAL_BUF_ALLOCED      100u
#define IO_BUF_CAPACITY                 512u
#define ACTIVE_RESID_TOKEN              0x54535643u /* "TSVC" */

/* CLRES_V1_FUNCTIONS slot indices matching CLRES_V1_FUNCTION_TABLE macro */
#define CLRES_SLOT_OPEN                 0u
#define CLRES_SLOT_CLOSE                1u
#define CLRES_SLOT_ONLINE               2u
#define CLRES_SLOT_OFFLINE              3u
#define CLRES_SLOT_TERMINATE            4u
#define CLRES_SLOT_LOOKS_ALIVE          5u
#define CLRES_SLOT_IS_ALIVE             6u
#define CLRES_SLOT_ARBITRATE            7u
#define CLRES_SLOT_RELEASE              8u
#define CLRES_SLOT_RESOURCE_CONTROL     9u
#define CLRES_SLOT_RESTYPE_CONTROL      10u

/* SERVICE_INFORMATION (timesvc.c:39-44) */
typedef struct service_information {
    uint32_t resource_handle;
    uint32_t cluster_handle;
    uint32_t cluster_change;
    uint32_t h_resource;
} service_information_t;

/* Global state mirroring timesvc.c */
static uint32_t g_semaphore_handle;
static uint32_t g_semaphore_count;
static uint32_t g_service_active;
static service_information_t g_info;

static uint8_t g_local_computer_name[MAX_COMPUTERNAME_LENGTH + 1u];
static uint32_t g_local_computer_name_len;

static uint8_t g_owner_node[MAX_COMPUTERNAME_LENGTH + 1u];
static uint32_t g_owner_node_len;

static uint8_t g_resource_name[MAX_RESOURCE_NAME_LENGTH];
static uint32_t g_resource_name_len;

static uint8_t g_ts_last_server[MAX_COMPUTERNAME_LENGTH + 1u];
static uint8_t g_ts_last_source[MAX_COMPUTERNAME_LENGTH + 1u];
static uint32_t g_ts_last_source_len;
static uint32_t g_ts_sync_count;

static uint32_t g_notify_worker_active;
static uint32_t g_notify_terminate_flag;
static uint32_t g_notify_buf_alloced;
static uint32_t g_notify_exit_status;

static uint32_t g_computer_name_valid;
static uint32_t g_cluster_available;
static uint32_t g_resource_available;
static uint32_t g_resource_state;

static uint32_t g_last_error;
static uint32_t g_last_log_level;
static uint32_t g_log_count;
static uint32_t g_last_control_bytes;

static uint8_t g_io_buf[IO_BUF_CAPACITY];

static const uint8_t k_semaphore_name[] = "Cluster$TimeSvcSemaphore";
static const uint8_t k_default_resource_name[] = "Cluster Time Service";

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i = 0u;
    while (i < len) {
        dst[i] = 0u;
        i++;
    }
}

static uint32_t copy_bytes(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_len) {
    uint32_t limit = src_len;
    uint32_t i = 0u;
    if (dst_cap == 0u) {
        return 0u;
    }
    if (limit >= dst_cap) {
        limit = dst_cap - 1u;
    }
    while (i < limit) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t str_equal_ci(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i = 0u;
    if (alen != blen) {
        return 0u;
    }
    while (i < alen) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
        i++;
    }
    return 1u;
}

static void log_event(uint32_t level) {
    g_last_log_level = level;
    g_log_count++;
}

static uint32_t ts_new_source(const uint8_t *server, uint32_t server_len,
                              const uint8_t *source, uint32_t source_len,
                              uint32_t reserved) {
    if (reserved != 0u || source_len == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    copy_bytes(g_ts_last_server, MAX_COMPUTERNAME_LENGTH + 1u, server, server_len);
    g_ts_last_source_len = copy_bytes(g_ts_last_source, MAX_COMPUTERNAME_LENGTH + 1u, source, source_len);
    g_ts_sync_count++;
    return ERROR_SUCCESS;
}

static void release_semaphore_one(void) {
    if (g_semaphore_handle != 0u && g_semaphore_count == 0u) {
        g_semaphore_count = 1u;
    }
}

__attribute__((export_name("clustimesvc_reset")))
void clustimesvc_reset(void) {
    g_semaphore_handle = 0u;
    g_semaphore_count = 0u;
    g_service_active = 0u;

    g_info.resource_handle = 0u;
    g_info.cluster_handle = 0u;
    g_info.cluster_change = 0u;
    g_info.h_resource = 0u;

    zero_bytes(g_local_computer_name, MAX_COMPUTERNAME_LENGTH + 1u);
    g_local_computer_name_len = 0u;
    zero_bytes(g_owner_node, MAX_COMPUTERNAME_LENGTH + 1u);
    g_owner_node_len = 0u;
    g_resource_name_len = copy_bytes(
        g_resource_name,
        MAX_RESOURCE_NAME_LENGTH,
        k_default_resource_name,
        sizeof(k_default_resource_name) - 1u
    );

    zero_bytes(g_ts_last_server, MAX_COMPUTERNAME_LENGTH + 1u);
    zero_bytes(g_ts_last_source, MAX_COMPUTERNAME_LENGTH + 1u);
    g_ts_last_source_len = 0u;
    g_ts_sync_count = 0u;

    g_notify_worker_active = 0u;
    g_notify_terminate_flag = 1u;
    g_notify_buf_alloced = 0u;
    g_notify_exit_status = ERROR_SUCCESS;

    g_computer_name_valid = 1u;
    g_cluster_available = 1u;
    g_resource_available = 1u;
    g_resource_state = CLUSTER_RESOURCE_OFFLINE;

    g_last_error = ERROR_SUCCESS;
    g_last_log_level = LOG_INFORMATION;
    g_log_count = 0u;
    g_last_control_bytes = 0u;
    zero_bytes(g_io_buf, IO_BUF_CAPACITY);
}

/*
 * TimeSvcDllEntryPoint (timesvc.c:77-116)
 * Uses SEMAPHORE_NAME ("Cluster$TimeSvcSemaphore") to enforce single instance.
 */
__attribute__((export_name("clustimesvc_dll_entry")))
uint32_t clustimesvc_dll_entry(uint32_t reason, uint32_t already_exists) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_semaphore_handle = 1u;
        if (already_exists != 0u) {
            g_last_error = ERROR_ALREADY_EXISTS;
        } else {
            g_last_error = ERROR_SUCCESS;
            /* If semaphore did not exist, set initial count to 1. */
            g_semaphore_count = 1u;
        }
        return 1u;
    }
    if (reason == DLL_PROCESS_DETACH) {
        if (g_semaphore_handle != 0u) {
            g_semaphore_handle = 0u;
            g_semaphore_count = 0u;
        }
        return 1u;
    }
    return 1u;
}

__attribute__((export_name("clustimesvc_get_function_table_version")))
uint32_t clustimesvc_get_function_table_version(void) {
    return CLRES_VERSION_V1_00;
}

__attribute__((export_name("clustimesvc_get_function_table_size")))
uint32_t clustimesvc_get_function_table_size(void) {
    return CLRES_V1_FUNCTION_SIZE;
}

/*
 * CLRES_V1_FUNCTION_TABLE(TimeSvcFunctionTable, CLRES_VERSION_V1_00,
 *                         TimeSvc, NULL, NULL, NULL, NULL)
 * (timesvc.c:753-759)
 */
__attribute__((export_name("clustimesvc_get_function_table_slot")))
uint32_t clustimesvc_get_function_table_slot(uint32_t slot) {
    switch (slot) {
        case CLRES_SLOT_OPEN:
        case CLRES_SLOT_CLOSE:
        case CLRES_SLOT_ONLINE:
        case CLRES_SLOT_OFFLINE:
        case CLRES_SLOT_TERMINATE:
        case CLRES_SLOT_LOOKS_ALIVE:
        case CLRES_SLOT_IS_ALIVE:
            return slot + 1u;
        case CLRES_SLOT_ARBITRATE:
        case CLRES_SLOT_RELEASE:
        case CLRES_SLOT_RESOURCE_CONTROL:
        case CLRES_SLOT_RESTYPE_CONTROL:
        default:
            return 0u;
    }
}

__attribute__((export_name("clustimesvc_get_io_buf_ptr")))
uint32_t clustimesvc_get_io_buf_ptr(void) {
    return (uint32_t)(unsigned long)g_io_buf;
}

__attribute__((export_name("clustimesvc_set_environment")))
void clustimesvc_set_environment(uint32_t computer_name_valid,
                                 uint32_t cluster_available,
                                 uint32_t resource_available,
                                 uint32_t initial_state) {
    g_computer_name_valid = computer_name_valid ? 1u : 0u;
    g_cluster_available = cluster_available ? 1u : 0u;
    g_resource_available = resource_available ? 1u : 0u;
    g_resource_state = initial_state;
}

__attribute__((export_name("clustimesvc_set_local_computer_name")))
uint32_t clustimesvc_set_local_computer_name(uint32_t len) {
    if (len > IO_BUF_CAPACITY) {
        len = IO_BUF_CAPACITY;
    }
    g_local_computer_name_len = copy_bytes(g_local_computer_name, MAX_COMPUTERNAME_LENGTH + 1u, g_io_buf, len);
    return g_local_computer_name_len;
}

__attribute__((export_name("clustimesvc_set_owner_node")))
uint32_t clustimesvc_set_owner_node(uint32_t len) {
    if (len > IO_BUF_CAPACITY) {
        len = IO_BUF_CAPACITY;
    }
    g_owner_node_len = copy_bytes(g_owner_node, MAX_COMPUTERNAME_LENGTH + 1u, g_io_buf, len);
    return g_owner_node_len;
}

__attribute__((export_name("clustimesvc_set_resource_name")))
uint32_t clustimesvc_set_resource_name(uint32_t len) {
    if (len > IO_BUF_CAPACITY) {
        len = IO_BUF_CAPACITY;
    }
    g_resource_name_len = copy_bytes(g_resource_name, MAX_RESOURCE_NAME_LENGTH, g_io_buf, len);
    return g_resource_name_len;
}

/*
 * TimeSvcOpen (timesvc.c:292-462)
 */
__attribute__((export_name("clustimesvc_open")))
uint32_t clustimesvc_open(uint32_t resource_handle) {
    uint32_t status = ERROR_SUCCESS;

    log_event(LOG_INFORMATION);

    /* WaitForSingleObject(TimeSvcSemaphore, 0) == WAIT_TIMEOUT */
    if (g_semaphore_handle == 0u || g_semaphore_count == 0u) {
        log_event(LOG_ERROR);
        g_last_error = ERROR_SERVICE_ALREADY_RUNNING;
        return 0u;
    }
    g_semaphore_count = 0u;

    g_info.resource_handle = 0u;
    g_info.cluster_handle = 0u;
    g_info.cluster_change = 0u;
    g_info.h_resource = 0u;

    if (g_computer_name_valid == 0u) {
        log_event(LOG_ERROR);
        status = WAIT_TIMEOUT;
        goto fail_release;
    }

    if (g_cluster_available == 0u) {
        log_event(LOG_ERROR);
        status = ERROR_RESOURCE_NOT_FOUND;
        goto fail_release;
    }
    g_info.cluster_handle = 1u;

    if (g_resource_available == 0u) {
        log_event(LOG_ERROR);
        status = ERROR_RESOURCE_NOT_FOUND;
        goto fail_release;
    }
    g_info.h_resource = 1u;

    /* Sync time from current owner if already online. */
    if (g_resource_state == CLUSTER_RESOURCE_ONLINE && g_owner_node_len > 0u) {
        status = ts_new_source(g_local_computer_name, g_local_computer_name_len,
                               g_owner_node, g_owner_node_len, 0u);
    }

    /* Create notify worker thread and initial notification port/buffer. */
    g_notify_terminate_flag = 0u;
    g_notify_worker_active = 1u;
    g_notify_exit_status = ERROR_SUCCESS;
    g_info.cluster_change = NOTIFY_KEY_RESOURCE_STATE;
    g_notify_buf_alloced = NOTIFY_INITIAL_BUF_ALLOCED;

    g_info.resource_handle = resource_handle;
    g_service_active = 1u;
    g_last_error = status;
    return ACTIVE_RESID_TOKEN;

fail_release:
    release_semaphore_one();
    g_service_active = 0u;
    g_info.h_resource = 0u;
    g_info.cluster_handle = 0u;
    g_info.cluster_change = 0u;
    g_info.resource_handle = 0u;
    g_last_error = status;
    return 0u;
}

/*
 * TimeSvcOnline (timesvc.c:468-516)
 */
__attribute__((export_name("clustimesvc_online")))
uint32_t clustimesvc_online(uint32_t resid) {
    if (g_service_active == 0u || resid != ACTIVE_RESID_TOKEN) {
        if (g_service_active != 0u) {
            log_event(LOG_ERROR);
        }
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_resource_state = CLUSTER_RESOURCE_ONLINE;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * TimeSvcTerminate (timesvc.c:522-562)
 */
__attribute__((export_name("clustimesvc_terminate")))
void clustimesvc_terminate(uint32_t resid) {
    if (g_service_active == 0u || resid != ACTIVE_RESID_TOKEN) {
        if (g_service_active != 0u) {
            log_event(LOG_ERROR);
        }
        return;
    }
    log_event(LOG_INFORMATION);
    g_resource_state = CLUSTER_RESOURCE_OFFLINE;
}

/*
 * TimeSvcOffline (timesvc.c:568-595)
 */
__attribute__((export_name("clustimesvc_offline")))
uint32_t clustimesvc_offline(uint32_t resid) {
    clustimesvc_terminate(resid);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * TimeSvcIsAlive (timesvc.c:601-629)
 */
__attribute__((export_name("clustimesvc_is_alive")))
uint32_t clustimesvc_is_alive(uint32_t resid) {
    (void)resid;
    return 1u;
}

/*
 * TimeSvcLooksAlive (timesvc.c:636-664)
 */
__attribute__((export_name("clustimesvc_looks_alive")))
uint32_t clustimesvc_looks_alive(uint32_t resid) {
    (void)resid;
    return 1u;
}

/*
 * TimeSvcClose (timesvc.c:671-744)
 */
__attribute__((export_name("clustimesvc_close")))
void clustimesvc_close(uint32_t resid) {
    if (resid == 0u) {
        return;
    }
    log_event(LOG_INFORMATION);
    clustimesvc_terminate(resid);

    if (resid == ACTIVE_RESID_TOKEN && g_service_active != 0u) {
        g_info.cluster_handle = 0u;
        g_notify_terminate_flag = 1u;
        g_notify_worker_active = 0u;
        g_service_active = 0u;
        release_semaphore_one();
        g_info.h_resource = 0u;
        g_info.cluster_change = 0u;
        g_info.resource_handle = 0u;
        g_notify_buf_alloced = 0u;
    }
}

/*
 * TimeSvcNotifyThread single-event step (timesvc.c:122-286)
 * Reads candidate event resource name from g_io_buf when name_len > 0.
 */
__attribute__((export_name("clustimesvc_notify_event")))
uint32_t clustimesvc_notify_event(uint32_t filter,
                                  uint32_t notify_key,
                                  uint32_t status,
                                  uint32_t required_len,
                                  uint32_t name_len,
                                  uint32_t new_state) {
    (void)notify_key;

    if (g_service_active == 0u || g_notify_worker_active == 0u) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (g_notify_terminate_flag != 0u) {
        g_notify_worker_active = 0u;
        g_notify_exit_status = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    if (status == ERROR_MORE_DATA) {
        /* Resize buffer: bufSize++; bufAlloced = bufSize; */
        if (required_len == 0u || required_len >= 0xFFFFFFFFu) {
            log_event(LOG_ERROR);
            g_notify_worker_active = 0u;
            g_notify_exit_status = ERROR_NOT_ENOUGH_MEMORY;
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        g_notify_buf_alloced = required_len + 1u;
        g_last_error = ERROR_MORE_DATA;
        return ERROR_MORE_DATA;
    }

    if (status != ERROR_SUCCESS) {
        log_event(LOG_ERROR);
        g_notify_worker_active = 0u;
        g_notify_exit_status = status;
        g_last_error = status;
        return status;
    }

    if (filter == CLUSTER_CHANGE_RESOURCE_STATE) {
        uint32_t check_len = name_len;
        if (check_len > IO_BUF_CAPACITY) {
            check_len = IO_BUF_CAPACITY;
        }
        if (str_equal_ci(g_io_buf, check_len, g_resource_name, g_resource_name_len)) {
            g_resource_state = new_state;
            if (new_state == CLUSTER_RESOURCE_ONLINE && g_owner_node_len > 0u) {
                uint32_t ts_status = ts_new_source(
                    g_local_computer_name,
                    g_local_computer_name_len,
                    g_owner_node,
                    g_owner_node_len,
                    0u
                );
                log_event(LOG_INFORMATION);
                g_last_error = ts_status;
                return ts_status;
            }
        }
        return ERROR_SUCCESS;
    }

    if (filter == CLUSTER_CHANGE_HANDLE_CLOSE) {
        g_notify_worker_active = 0u;
        g_notify_exit_status = ERROR_SUCCESS;
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    return ERROR_SUCCESS;
}

/*
 * ClusterResourceControl dispatch covering CLUSCTL_RESOURCE_GET_NAME used by
 * TimeSvcNotifyThread (timesvc.c:231-240) and returning ERROR_INVALID_FUNCTION
 * for codes not handled by the resource DLL.
 */
__attribute__((export_name("clustimesvc_resource_control")))
uint32_t clustimesvc_resource_control(uint32_t control_code, uint32_t out_buf_size) {
    if (control_code == CLUSCTL_RESOURCE_GET_NAME) {
        uint32_t needed = g_resource_name_len + 1u;
        g_last_control_bytes = needed;
        if (out_buf_size < needed) {
            g_last_error = ERROR_MORE_DATA;
            return ERROR_MORE_DATA;
        }
        copy_bytes(g_io_buf, IO_BUF_CAPACITY, g_resource_name, g_resource_name_len);
        g_last_error = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }
    g_last_control_bytes = 0u;
    g_last_error = ERROR_INVALID_FUNCTION;
    return ERROR_INVALID_FUNCTION;
}

__attribute__((export_name("clustimesvc_get_semaphore_name_len")))
uint32_t clustimesvc_get_semaphore_name_len(void) {
    return copy_bytes(g_io_buf, IO_BUF_CAPACITY, k_semaphore_name, (uint32_t)(sizeof(k_semaphore_name) - 1u));
}

__attribute__((export_name("clustimesvc_get_ctl_get_name")))
uint32_t clustimesvc_get_ctl_get_name(void) {
    return CLUSCTL_RESOURCE_GET_NAME;
}

__attribute__((export_name("clustimesvc_get_last_error")))
uint32_t clustimesvc_get_last_error(void) {
    return g_last_error;
}

__attribute__((export_name("clustimesvc_get_semaphore_count")))
uint32_t clustimesvc_get_semaphore_count(void) {
    return g_semaphore_count;
}

__attribute__((export_name("clustimesvc_get_notify_buf_alloced")))
uint32_t clustimesvc_get_notify_buf_alloced(void) {
    return g_notify_buf_alloced;
}

__attribute__((export_name("clustimesvc_get_notify_worker_active")))
uint32_t clustimesvc_get_notify_worker_active(void) {
    return g_notify_worker_active;
}

__attribute__((export_name("clustimesvc_get_resource_state")))
uint32_t clustimesvc_get_resource_state(void) {
    return g_resource_state;
}

__attribute__((export_name("clustimesvc_get_ts_sync_count")))
uint32_t clustimesvc_get_ts_sync_count(void) {
    return g_ts_sync_count;
}

__attribute__((export_name("clustimesvc_get_log_count")))
uint32_t clustimesvc_get_log_count(void) {
    return g_log_count;
}

__attribute__((export_name("clustimesvc_get_last_log_level")))
uint32_t clustimesvc_get_last_log_level(void) {
    return g_last_log_level;
}

__attribute__((export_name("clustimesvc_get_last_control_bytes")))
uint32_t clustimesvc_get_last_control_bytes(void) {
    return g_last_control_bytes;
}

__attribute__((export_name("clustimesvc_get_last_source_match")))
uint32_t clustimesvc_get_last_source_match(void) {
    return str_equal_ci(g_ts_last_source, g_ts_last_source_len, g_owner_node, g_owner_node_len);
}
