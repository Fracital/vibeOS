/*
 * NT 5.1 Cluster Service Initialization, Join, Service Control, Testpoints,
 * Restore/Quorum-Fix Flags, and Common Property Validation.
 *
 * Ported to standalone freestanding C -> WASM from:
 *   base/cluster/service/init/initp.h
 *   base/cluster/service/init/init.cpp
 *   base/cluster/service/init/join.c
 *   base/cluster/service/init/service.c
 *   base/cluster/service/init/ioctl.c
 *   base/cluster/service/init/restore.c
 *   base/cluster/service/init/tstpoint.c
 *   base/cluster/service/inc/tstpoint.h
 *   base/cluster/inc/clusverp.h
 *   public/sdk/inc/winerror.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* --------------------------------------------------------------------------
 * Real Win32 / Cluster error codes (public/sdk/inc/winerror.h)
 * -------------------------------------------------------------------------- */
#define CS_ERROR_SUCCESS                        0u
#define CS_ERROR_FILE_NOT_FOUND                 2u
#define CS_ERROR_BAD_NETPATH                    53u
#define CS_ERROR_INVALID_PARAMETER              87u
#define CS_ERROR_BUSY                           170u
#define CS_ERROR_SERVICE_ALREADY_RUNNING        1056u
#define CS_ERROR_SERVICE_SPECIFIC_ERROR         1066u
#define CS_ERROR_REVISION_MISMATCH              1306u
#define CS_ERROR_CLUSTER_NODE_NOT_MEMBER        5052u
#define CS_ERROR_CLUSTER_NODE_UP                5056u
#define CS_ERROR_CLUSTER_INCOMPATIBLE_VERSIONS  5075u
#define CS_ERROR_QUORUM_DISK_NOT_FOUND          5086u

/* Returned by init.cpp/join.c TESTPT failure injection blocks. */
#define CS_TESTPOINT_FAIL_STATUS                99999u
#define CS_JOIN_TESTPOINT_FAIL_STATUS           999999u

/* --------------------------------------------------------------------------
 * Private constants (base/cluster/service/init/initp.h)
 * -------------------------------------------------------------------------- */
#define CS_CONCURRENT_RPC_CALLS                 16u
#define CS_MAX_DELAYED_WORK_THREADS             5u
#define CS_MAX_CRITICAL_WORK_THREADS            1u
#define CS_MIN_WORKING_SET_SIZE                 (1u * 1024u * 1024u)
#define CS_MAX_WORKING_SET_SIZE                 (2u * CS_MIN_WORKING_SET_SIZE)

/* --------------------------------------------------------------------------
 * Cluster internal version constants (base/cluster/inc/clusverp.h)
 * CLUSTER_MAKE_VERSION(major, build) from clusverp/service.c.
 * -------------------------------------------------------------------------- */
#define CS_INTERNAL_CURRENT_MAJOR_VERSION       4u
#define CS_INTERNAL_PREVIOUS_HIGHEST_VERSION    0x00030893u
#define CS_INTERNAL_PREVIOUS_LOWEST_VERSION     0x000200E0u
#define CS_DEFAULT_PRODUCT_BUILD                2600u

static uint32_t cs_make_version(uint32_t major, uint32_t build) {
    return ((major & 0xFFFFu) << 16) | (build & 0xFFFFu);
}

/* --------------------------------------------------------------------------
 * Service Control Manager constants (base/cluster/service/init/service.c)
 * -------------------------------------------------------------------------- */
#define CS_SERVICE_WIN32_OWN_PROCESS            0x00000010u

#define CS_SERVICE_STOPPED                      1u
#define CS_SERVICE_START_PENDING                2u
#define CS_SERVICE_STOP_PENDING                 3u
#define CS_SERVICE_RUNNING                      4u

#define CS_SERVICE_ACCEPT_STOP                  0x00000001u
#define CS_SERVICE_ACCEPT_SHUTDOWN              0x00000004u
#define CS_CLUSTER_SERVICE_CONTROLS             (CS_SERVICE_ACCEPT_STOP | CS_SERVICE_ACCEPT_SHUTDOWN)

#define CS_SERVICE_CONTROL_STOP                 1u
#define CS_SERVICE_CONTROL_PAUSE                2u
#define CS_SERVICE_CONTROL_CONTINUE             3u
#define CS_SERVICE_CONTROL_INTERROGATE          4u
#define CS_SERVICE_CONTROL_SHUTDOWN             5u

#define CS_START_WAIT_HINT_MS                   90000u
#define CS_STOP_WAIT_HINT_MS                    20000u

#define CS_SHUTDOWN_TYPE_STOP                   0u
#define CS_SHUTDOWN_TYPE_SHUTDOWN               1u

/* --------------------------------------------------------------------------
 * Testpoint definitions (base/cluster/service/inc/tstpoint.h, init/tstpoint.c)
 * -------------------------------------------------------------------------- */
#define CS_TESTPOINT_MAX                        40u

#define CS_TEST_TRIGGER_NEVER                   0u
#define CS_TEST_TRIGGER_ALWAYS                  1u
#define CS_TEST_TRIGGER_ONCE                    2u
#define CS_TEST_TRIGGER_TARGET_COUNT            3u

#define CS_TEST_ACTION_TRUE                     0u
#define CS_TEST_ACTION_EXIT                     1u
#define CS_TEST_ACTION_DEBUG_BREAK              2u

/* Selected testpoint indices used in init.cpp and join.c. */
#define CS_TP_FAIL_NM_JOIN_CLUSTER              1u
#define CS_TP_FAIL_DM_JOIN                      6u
#define CS_TP_FAIL_API_INIT_PHASE1              7u
#define CS_TP_FAIL_FM_JOIN_PHASE1               8u
#define CS_TP_FAIL_DM_UPDATE_JOIN_CLUSTER       9u
#define CS_TP_FAIL_EV_INITIALIZE                10u
#define CS_TP_FAIL_NM_JOIN_COMPLETE             11u
#define CS_TP_FAIL_API_INIT_PHASE2              12u
#define CS_TP_FAIL_FM_JOIN_PHASE2               13u
#define CS_TP_FAIL_CLUSTER_SHUTDOWN             15u
#define CS_TP_FAIL_OM_INIT                      19u
#define CS_TP_FAIL_EP_INIT                      20u
#define CS_TP_FAIL_DM_INIT                      21u
#define CS_TP_FAIL_NM_INIT                      22u
#define CS_TP_FAIL_GUM_INIT                     23u
#define CS_TP_FAIL_FM_INIT                      24u
#define CS_TP_FAIL_LM_INIT                      25u
#define CS_TP_FAIL_CP_INIT                      26u

/* --------------------------------------------------------------------------
 * Mode / startup flags (base/cluster/service/init/service.c)
 * -------------------------------------------------------------------------- */
#define CS_FLAG_NO_QUORUM_LOGGING               0x00000001u
#define CS_FLAG_USER_OFF_QUORUM_LOG             0x00000002u
#define CS_FLAG_NO_QUORUM                       0x00000004u
#define CS_FLAG_RESET_QUORUM_LOG                0x00000008u
#define CS_FLAG_FORCE_QUORUM                    0x00000010u
#define CS_FLAG_CMDLINE_FORCE_QUORUM            0x00000020u
#define CS_FLAG_DEBUG_RESMON                    0x00000040u
#define CS_FLAG_NO_VERSION_CHECK                0x00000080u
#define CS_FLAG_NO_REP_EVT_LOGGING              0x00000100u
#define CS_FLAG_UPGRADE                         0x00000200u
#define CS_FLAG_FIRST_RUN                       0x00000400u
#define CS_FLAG_DB_RESTORE                      0x00000800u
#define CS_FLAG_FORCE_DB_RESTORE                0x00001000u

/* Command-line switch IDs matching CspGetServiceCmdLineParams() in service.c. */
#define CS_CMD_NO_QUORUM_LOGGING                1u
#define CS_CMD_FIX_QUORUM                       2u
#define CS_CMD_RESET_QUORUM_LOG                 3u
#define CS_CMD_FORCE_QUORUM                     4u
#define CS_CMD_DEBUG_RESMON                     5u

/* --------------------------------------------------------------------------
 * Cluster initialization phases (base/cluster/service/init/init.cpp)
 * RdbInitialize MUST precede DmInitialize.
 * -------------------------------------------------------------------------- */
#define CS_PHASE_IDLE                           0u
#define CS_PHASE_OS_CHECK                       1u
#define CS_PHASE_EVICT_CHECK                    2u
#define CS_PHASE_MUTEX                          3u
#define CS_PHASE_PRIVILEGE                      4u
#define CS_PHASE_TESTPOINT_INIT                 5u
#define CS_PHASE_WORK_QUEUES                    6u
#define CS_PHASE_COM_INIT                       7u
#define CS_PHASE_OM_INIT                        8u
#define CS_PHASE_EP_INIT                        9u
#define CS_PHASE_RDB_INIT                       10u
#define CS_PHASE_DM_INIT                        11u
#define CS_PHASE_NM_INIT                        12u
#define CS_PHASE_GUM_INIT                       13u
#define CS_PHASE_EV_INIT                        14u
#define CS_PHASE_FM_INIT                        15u
#define CS_PHASE_API_INIT                       16u
#define CS_PHASE_LM_INIT                        17u
#define CS_PHASE_CP_INIT                        18u
#define CS_PHASE_RPC_SERVER                     19u
#define CS_PHASE_JOIN_OR_FORM                   20u
#define CS_PHASE_EXTRO_RPC                      21u
#define CS_PHASE_JOIN_VER_RPC                   22u
#define CS_PHASE_NODE_UP                        23u
#define CS_PHASE_VSS_INIT                       24u
#define CS_PHASE_WORKING_SET                    25u
#define CS_PHASE_STARTED                        26u
#define CS_PHASE_SHUTTING_DOWN                  27u
#define CS_PHASE_STOPPED                        28u
#define CS_PHASE_FAILED                         29u

/* Shutdown steps matching ClusterShutdown() in init.cpp. */
#define CS_SHUT_STEP_NONE                       0u
#define CS_SHUT_STEP_MM_DISALLOW_REGROUP        1u
#define CS_SHUT_STEP_EV_SHUTDOWN                2u
#define CS_SHUT_STEP_FM_SHUTDOWN_GROUPS         3u
#define CS_SHUT_STEP_DM_SHUTDOWN                4u
#define CS_SHUT_STEP_VSS_UNSUB                  5u
#define CS_SHUT_STEP_TESTPOINT_DEINIT           6u
#define CS_SHUT_STEP_MM_LEAVE                   7u
#define CS_SHUT_STEP_RELEASE_MUTEX              8u
#define CS_SHUT_STEP_STOPPED                    9u

/* --------------------------------------------------------------------------
 * Join state machine (base/cluster/service/init/join.c)
 * -------------------------------------------------------------------------- */
#define CS_JOIN_IDLE                            0u
#define CS_JOIN_SPONSOR_DISCOVERY               1u
#define CS_JOIN_VERSION_CHECK                   2u
#define CS_JOIN_AUTH_RPC                        3u
#define CS_JOIN_NM_JOIN_CLUSTER                 4u
#define CS_JOIN_DM_JOIN                         5u
#define CS_JOIN_EP_INIT_PHASE1                  6u
#define CS_JOIN_API_READ_ONLY                   7u
#define CS_JOIN_FM_JOIN_PHASE1                  8u
#define CS_JOIN_DM_UPDATE_JOIN                  9u
#define CS_JOIN_NM_JOIN_COMPLETE                10u
#define CS_JOIN_FIXUPS                          11u
#define CS_JOIN_API_ONLINE                      12u
#define CS_JOIN_FM_JOIN_PHASE2                  13u
#define CS_JOIN_EV_ONLINE                       14u
#define CS_JOIN_COMPLETE                        15u
#define CS_JOIN_FAILED                          16u
#define CS_JOIN_ABORTED_RESTORE                 17u
#define CS_JOIN_VERSION_MISMATCH                18u

/* --------------------------------------------------------------------------
 * Common cluster property IDs and bounds (base/cluster/service/init/ioctl.c)
 * From CspClusterCommonProperties[].
 * -------------------------------------------------------------------------- */
#define CS_PROP_DEFAULT_NETWORK_ROLE            1u
#define CS_PROP_ENABLE_EVTLOG_REPLICATION       2u
#define CS_PROP_QUORUM_ARB_TIMEOUT              3u
#define CS_PROP_QUORUM_ARB_EQUALIZER            4u
#define CS_PROP_DISABLE_GROUP_PREF_OWNER_RAND   5u

#define CS_DEFAULT_NETWORK_ROLE_MIN             0u
#define CS_DEFAULT_NETWORK_ROLE_DEFAULT         2u /* ClusterNetworkRoleClientAccess */
#define CS_DEFAULT_NETWORK_ROLE_MAX             3u /* ClusterNetworkRoleInternalAndClient */

#define CS_EVTLOG_REPL_MIN                      0u
#define CS_EVTLOG_REPL_DEFAULT                  1u
#define CS_EVTLOG_REPL_MAX                      1u

#define CS_QUORUM_ARB_TIMEOUT_MIN               1u
#define CS_QUORUM_ARB_TIMEOUT_DEFAULT           60u
#define CS_QUORUM_ARB_TIMEOUT_MAX               3600u

#define CS_QUORUM_ARB_EQUALIZER_MIN             0u
#define CS_QUORUM_ARB_EQUALIZER_DEFAULT         7u
#define CS_QUORUM_ARB_EQUALIZER_MAX             3600u

#define CS_DISABLE_PREF_OWNER_RAND_MIN          0u
#define CS_DISABLE_PREF_OWNER_RAND_DEFAULT      0u
#define CS_DISABLE_PREF_OWNER_RAND_MAX          1u

/* --------------------------------------------------------------------------
 * Static state (no heap, no memcpy/memset)
 * -------------------------------------------------------------------------- */
struct cs_testpoint_slot {
    uint8_t trigger;
    uint8_t action;
    uint32_t hit_count;
    uint32_t target_count;
    uint32_t fired_count;
};

struct cs_service_status {
    uint32_t service_type;
    uint32_t current_state;
    uint32_t controls_accepted;
    uint32_t win32_exit_code;
    uint32_t service_specific_exit_code;
    uint32_t check_point;
    uint32_t wait_hint;
};

static struct cs_testpoint_slot g_testpoints[CS_TESTPOINT_MAX];
static uint32_t g_tp_initialized;
static uint32_t g_tp_exit_code;
static uint32_t g_tp_exit_count;
static uint32_t g_tp_debug_break_count;

static struct cs_service_status g_svc_status;
static uint32_t g_shutdown_request;
static uint32_t g_announce_count;
static uint32_t g_stop_event_signaled;

static uint32_t g_flags;
static uint32_t g_my_highest_version;
static uint32_t g_my_lowest_version;
static uint32_t g_cluster_highest_version;
static uint32_t g_cluster_lowest_version;
static uint32_t g_form_cluster;
static uint32_t g_use_auth_rpc;
static uint32_t g_rpc_package_index;

static uint32_t g_init_phase;
static uint32_t g_init_status;
static uint32_t g_init_joined;
static uint32_t g_init_trace_len;
static uint8_t g_init_trace[32];

static uint32_t g_shutdown_step;
static uint32_t g_shutdown_trace_len;
static uint8_t g_shutdown_trace[16];

static uint32_t g_join_state;
static uint32_t g_join_status;
static uint32_t g_join_leave_count;
static uint32_t g_join_trace_len;
static uint8_t g_join_trace[24];

static uint32_t g_min_working_set;
static uint32_t g_max_working_set;

static uint32_t g_prop_values[6];

static uint8_t g_quorum_drive_letter;
static uint8_t g_quorum_drive_colon;
static uint32_t g_quorum_disk_sig;

static void clear_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void record_init_phase(uint8_t phase) {
    g_init_phase = phase;
    if (g_init_trace_len < 32u) {
        g_init_trace[g_init_trace_len] = phase;
        g_init_trace_len++;
    }
}

static void record_shutdown_step(uint8_t step) {
    g_shutdown_step = step;
    if (g_shutdown_trace_len < 16u) {
        g_shutdown_trace[g_shutdown_trace_len] = step;
        g_shutdown_trace_len++;
    }
}

static void record_join_state(uint8_t state) {
    g_join_state = state;
    if (g_join_trace_len < 24u) {
        g_join_trace[g_join_trace_len] = state;
        g_join_trace_len++;
    }
}

static uint32_t is_ascii_alpha(uint8_t ch) {
    if ((ch >= (uint8_t)'A' && ch <= (uint8_t)'Z') ||
        (ch >= (uint8_t)'a' && ch <= (uint8_t)'z')) {
        return 1u;
    }
    return 0u;
}

/* --------------------------------------------------------------------------
 * Testpoint API (base/cluster/service/init/tstpoint.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT void cs_testpoint_init(uint32_t selected_tp, uint8_t trigger, uint8_t action) {
    uint32_t i;
    for (i = 0u; i < CS_TESTPOINT_MAX; i++) {
        if (i == selected_tp) {
            g_testpoints[i].trigger = trigger;
            g_testpoints[i].action = action;
        } else {
            g_testpoints[i].trigger = CS_TEST_TRIGGER_NEVER;
            g_testpoints[i].action = CS_TEST_ACTION_TRUE;
        }
        g_testpoints[i].hit_count = 0u;
        g_testpoints[i].target_count = 0u;
        g_testpoints[i].fired_count = 0u;
    }
    g_tp_initialized = 1u;
    g_tp_exit_code = 0u;
    g_tp_exit_count = 0u;
    g_tp_debug_break_count = 0u;
}

WASM_EXPORT void cs_testpoint_deinit(void) {
    g_tp_initialized = 0u;
}

WASM_EXPORT uint32_t cs_testpoint_set(
    uint32_t tp_id,
    uint8_t trigger,
    uint8_t action,
    uint32_t target_count
) {
    if (tp_id >= CS_TESTPOINT_MAX) {
        return CS_ERROR_INVALID_PARAMETER;
    }
    if (trigger > CS_TEST_TRIGGER_TARGET_COUNT) {
        return CS_ERROR_INVALID_PARAMETER;
    }
    if (action > CS_TEST_ACTION_DEBUG_BREAK) {
        return CS_ERROR_INVALID_PARAMETER;
    }
    g_testpoints[tp_id].trigger = trigger;
    g_testpoints[tp_id].action = action;
    g_testpoints[tp_id].hit_count = 0u;
    g_testpoints[tp_id].target_count = target_count;
    return CS_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cs_testpoint_check(uint32_t tp_id) {
    struct cs_testpoint_slot *entry;
    if (g_tp_initialized == 0u || tp_id >= CS_TESTPOINT_MAX) {
        return 0u;
    }
    entry = &g_testpoints[tp_id];
    entry->hit_count += 1u;

    switch (entry->trigger) {
        case CS_TEST_TRIGGER_NEVER:
            return 0u;
        case CS_TEST_TRIGGER_ALWAYS:
            break;
        case CS_TEST_TRIGGER_ONCE:
            entry->trigger = CS_TEST_TRIGGER_NEVER;
            break;
        case CS_TEST_TRIGGER_TARGET_COUNT:
            if (entry->hit_count == entry->target_count) {
                entry->hit_count = 0u;
                break;
            }
            return 0u;
        default:
            return 0u;
    }

    entry->fired_count += 1u;

    switch (entry->action) {
        case CS_TEST_ACTION_TRUE:
            return 1u;
        case CS_TEST_ACTION_EXIT:
            g_tp_exit_code = tp_id;
            g_tp_exit_count += 1u;
            return 0u;
        case CS_TEST_ACTION_DEBUG_BREAK:
            g_tp_debug_break_count += 1u;
            return 0u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t cs_testpoint_get_hits(uint32_t tp_id) {
    if (tp_id >= CS_TESTPOINT_MAX) {
        return 0u;
    }
    return g_testpoints[tp_id].hit_count;
}

WASM_EXPORT uint32_t cs_testpoint_get_fired(uint32_t tp_id) {
    if (tp_id >= CS_TESTPOINT_MAX) {
        return 0u;
    }
    return g_testpoints[tp_id].fired_count;
}

WASM_EXPORT uint32_t cs_testpoint_get_exit_code(void) {
    return g_tp_exit_code;
}

WASM_EXPORT uint32_t cs_testpoint_get_exit_count(void) {
    return g_tp_exit_count;
}

WASM_EXPORT uint32_t cs_testpoint_get_debug_breaks(void) {
    return g_tp_debug_break_count;
}

/* --------------------------------------------------------------------------
 * Service status and SCM control handler (base/cluster/service/init/service.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t cs_set_error_code(uint32_t error_code) {
    /*
     * CspSetErrorCode() in service.c: cluster error codes strictly between
     * 5000 and 5090 overlap network errors, so report them via
     * ERROR_SERVICE_SPECIFIC_ERROR (1066).
     */
    if (error_code > 5000u && error_code < 5090u) {
        g_svc_status.win32_exit_code = CS_ERROR_SERVICE_SPECIFIC_ERROR;
        g_svc_status.service_specific_exit_code = error_code;
        return CS_ERROR_SERVICE_SPECIFIC_ERROR;
    }
    g_svc_status.win32_exit_code = error_code;
    g_svc_status.service_specific_exit_code = error_code;
    return error_code;
}

static void cs_announce_service_status(void) {
    g_announce_count += 1u;
}

WASM_EXPORT void cs_reset(void) {
    uint32_t i;

    cs_testpoint_init(CS_TESTPOINT_MAX, CS_TEST_TRIGGER_NEVER, CS_TEST_ACTION_TRUE);

    g_svc_status.service_type = CS_SERVICE_WIN32_OWN_PROCESS;
    g_svc_status.current_state = CS_SERVICE_STOPPED;
    g_svc_status.controls_accepted = CS_CLUSTER_SERVICE_CONTROLS;
    g_svc_status.win32_exit_code = CS_ERROR_SUCCESS;
    g_svc_status.service_specific_exit_code = CS_ERROR_SUCCESS;
    g_svc_status.check_point = 1u;
    g_svc_status.wait_hint = CS_START_WAIT_HINT_MS;

    g_shutdown_request = CS_SHUTDOWN_TYPE_STOP;
    g_announce_count = 0u;
    g_stop_event_signaled = 0u;

    g_flags = 0u;
    g_my_highest_version = cs_make_version(
        CS_INTERNAL_CURRENT_MAJOR_VERSION,
        CS_DEFAULT_PRODUCT_BUILD
    );
    g_my_lowest_version = CS_INTERNAL_PREVIOUS_HIGHEST_VERSION;
    g_cluster_highest_version = 0u;
    g_cluster_lowest_version = 0u;
    g_form_cluster = 1u;
    g_use_auth_rpc = 1u;
    g_rpc_package_index = 0xFFFFFFFFu;

    g_init_phase = CS_PHASE_IDLE;
    g_init_status = CS_ERROR_SUCCESS;
    g_init_joined = 0u;
    g_init_trace_len = 0u;
    clear_bytes(g_init_trace, 32u);

    g_shutdown_step = CS_SHUT_STEP_NONE;
    g_shutdown_trace_len = 0u;
    clear_bytes(g_shutdown_trace, 16u);

    g_join_state = CS_JOIN_IDLE;
    g_join_status = CS_ERROR_SUCCESS;
    g_join_leave_count = 0u;
    g_join_trace_len = 0u;
    clear_bytes(g_join_trace, 24u);

    g_min_working_set = 0u;
    g_max_working_set = 0u;

    for (i = 0u; i < 6u; i++) {
        g_prop_values[i] = 0u;
    }
    g_prop_values[CS_PROP_DEFAULT_NETWORK_ROLE] = CS_DEFAULT_NETWORK_ROLE_DEFAULT;
    g_prop_values[CS_PROP_ENABLE_EVTLOG_REPLICATION] = CS_EVTLOG_REPL_DEFAULT;
    g_prop_values[CS_PROP_QUORUM_ARB_TIMEOUT] = CS_QUORUM_ARB_TIMEOUT_DEFAULT;
    g_prop_values[CS_PROP_QUORUM_ARB_EQUALIZER] = CS_QUORUM_ARB_EQUALIZER_DEFAULT;
    g_prop_values[CS_PROP_DISABLE_GROUP_PREF_OWNER_RAND] = CS_DISABLE_PREF_OWNER_RAND_DEFAULT;

    g_quorum_drive_letter = 0u;
    g_quorum_drive_colon = 0u;
    g_quorum_disk_sig = 0u;
}

WASM_EXPORT uint32_t cs_apply_cmdline_switch(uint32_t cmd_id) {
    /* Mirrors CspGetServiceCmdLineParams() in service.c. */
    switch (cmd_id) {
        case CS_CMD_NO_QUORUM_LOGGING:
            g_flags |= (CS_FLAG_NO_QUORUM_LOGGING | CS_FLAG_USER_OFF_QUORUM_LOG);
            return CS_ERROR_SUCCESS;
        case CS_CMD_FIX_QUORUM:
            g_flags |= (CS_FLAG_NO_QUORUM |
                        CS_FLAG_NO_QUORUM_LOGGING |
                        CS_FLAG_USER_OFF_QUORUM_LOG);
            return CS_ERROR_SUCCESS;
        case CS_CMD_RESET_QUORUM_LOG:
            g_flags |= CS_FLAG_RESET_QUORUM_LOG;
            return CS_ERROR_SUCCESS;
        case CS_CMD_FORCE_QUORUM:
            g_flags |= (CS_FLAG_FORCE_QUORUM | CS_FLAG_CMDLINE_FORCE_QUORUM);
            return CS_ERROR_SUCCESS;
        case CS_CMD_DEBUG_RESMON:
            g_flags |= CS_FLAG_DEBUG_RESMON;
            return CS_ERROR_SUCCESS;
        default:
            return CS_ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT void cs_set_flags(uint32_t mask) {
    g_flags |= mask;
}

WASM_EXPORT void cs_clear_flags(uint32_t mask) {
    g_flags &= ~mask;
}

WASM_EXPORT uint32_t cs_get_flags(void) {
    return g_flags;
}

WASM_EXPORT uint32_t cs_service_start_pending(void) {
    g_svc_status.current_state = CS_SERVICE_START_PENDING;
    g_svc_status.controls_accepted = CS_CLUSTER_SERVICE_CONTROLS;
    g_svc_status.check_point = 1u;
    g_svc_status.wait_hint = CS_START_WAIT_HINT_MS;
    cs_announce_service_status();
    return g_svc_status.current_state;
}

WASM_EXPORT uint32_t cs_service_mark_running(void) {
    g_svc_status.current_state = CS_SERVICE_RUNNING;
    g_svc_status.controls_accepted = CS_CLUSTER_SERVICE_CONTROLS;
    g_svc_status.check_point = 0u;
    g_svc_status.wait_hint = 0u;
    cs_announce_service_status();
    return g_svc_status.current_state;
}

WASM_EXPORT uint32_t cs_control_handler(uint32_t control_code) {
    /* Mirrors CspControlHandler() in service.c. */
    switch (control_code) {
        case CS_SERVICE_CONTROL_SHUTDOWN:
            g_shutdown_request = CS_SHUTDOWN_TYPE_SHUTDOWN;
            /* fall through */
        case CS_SERVICE_CONTROL_STOP:
            g_svc_status.current_state = CS_SERVICE_STOP_PENDING;
            g_svc_status.check_point = 1u;
            g_svc_status.wait_hint = CS_STOP_WAIT_HINT_MS;
            cs_announce_service_status();
            g_stop_event_signaled = 1u;
            return g_svc_status.current_state;
        case CS_SERVICE_CONTROL_INTERROGATE:
            cs_announce_service_status();
            return g_svc_status.current_state;
        case CS_SERVICE_CONTROL_PAUSE:
        case CS_SERVICE_CONTROL_CONTINUE:
            return g_svc_status.current_state;
        default:
            return g_svc_status.current_state;
    }
}

WASM_EXPORT uint32_t cs_get_service_state(void) {
    return g_svc_status.current_state;
}

WASM_EXPORT uint32_t cs_get_win32_exit_code(void) {
    return g_svc_status.win32_exit_code;
}

WASM_EXPORT uint32_t cs_get_specific_exit_code(void) {
    return g_svc_status.service_specific_exit_code;
}

WASM_EXPORT uint32_t cs_get_shutdown_request(void) {
    return g_shutdown_request;
}

WASM_EXPORT uint32_t cs_get_announce_count(void) {
    return g_announce_count;
}

WASM_EXPORT uint32_t cs_get_stop_event_signaled(void) {
    return g_stop_event_signaled;
}

/* --------------------------------------------------------------------------
 * Restore database / quorum disk fixup validation (init/restore.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT void cs_set_quorum_drive(uint8_t letter, uint8_t colon_char) {
    g_quorum_drive_letter = letter;
    g_quorum_drive_colon = colon_char;
}

WASM_EXPORT uint32_t cs_rdb_validate_fixup_signature(uint32_t signature) {
    /*
     * Mirrors RdbFixupQuorumDiskSignature() in restore.c:
     * requires non-zero signature and a valid 2-character drive letter "X:".
     */
    if (signature == 0u) {
        return 0u;
    }
    if (is_ascii_alpha(g_quorum_drive_letter) == 0u) {
        return 0u;
    }
    if (g_quorum_drive_colon != (uint8_t)':') {
        return 0u;
    }
    g_quorum_disk_sig = signature;
    return 1u;
}

WASM_EXPORT uint32_t cs_get_quorum_disk_sig(void) {
    return g_quorum_disk_sig;
}

/* --------------------------------------------------------------------------
 * Cluster common property validation (base/cluster/service/init/ioctl.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t cs_ioctl_set_property(uint32_t prop_id, uint32_t value) {
    uint32_t min_val;
    uint32_t max_val;

    switch (prop_id) {
        case CS_PROP_DEFAULT_NETWORK_ROLE:
            min_val = CS_DEFAULT_NETWORK_ROLE_MIN;
            max_val = CS_DEFAULT_NETWORK_ROLE_MAX;
            break;
        case CS_PROP_ENABLE_EVTLOG_REPLICATION:
            min_val = CS_EVTLOG_REPL_MIN;
            max_val = CS_EVTLOG_REPL_MAX;
            break;
        case CS_PROP_QUORUM_ARB_TIMEOUT:
            min_val = CS_QUORUM_ARB_TIMEOUT_MIN;
            max_val = CS_QUORUM_ARB_TIMEOUT_MAX;
            break;
        case CS_PROP_QUORUM_ARB_EQUALIZER:
            min_val = CS_QUORUM_ARB_EQUALIZER_MIN;
            max_val = CS_QUORUM_ARB_EQUALIZER_MAX;
            break;
        case CS_PROP_DISABLE_GROUP_PREF_OWNER_RAND:
            min_val = CS_DISABLE_PREF_OWNER_RAND_MIN;
            max_val = CS_DISABLE_PREF_OWNER_RAND_MAX;
            break;
        default:
            return CS_ERROR_INVALID_PARAMETER;
    }

    if (value < min_val || value > max_val) {
        return CS_ERROR_INVALID_PARAMETER;
    }
    g_prop_values[prop_id] = value;
    return CS_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cs_ioctl_get_property(uint32_t prop_id) {
    if (prop_id == 0u || prop_id > CS_PROP_DISABLE_GROUP_PREF_OWNER_RAND) {
        return 0u;
    }
    return g_prop_values[prop_id];
}

/* --------------------------------------------------------------------------
 * Join version check and state machine (base/cluster/service/init/join.c)
 * -------------------------------------------------------------------------- */
WASM_EXPORT void cs_set_local_versions(uint32_t highest, uint32_t lowest) {
    g_my_highest_version = highest;
    g_my_lowest_version = lowest;
}

WASM_EXPORT uint32_t cs_verify_join_version(uint32_t sponsor_highest, uint32_t sponsor_lowest) {
    /*
     * Exact check from VerifyJoinVersionData() in join.c:
     * compatible if High == High, our High == sponsor Low,
     * our Low == sponsor High, or CsNoVersionCheck is set.
     * On mismatch, sets bFormCluster = FALSE (Bug ID 152229).
     */
    g_cluster_highest_version = sponsor_highest;
    g_cluster_lowest_version = sponsor_lowest;

    if (g_my_highest_version == sponsor_highest ||
        g_my_highest_version == sponsor_lowest ||
        g_my_lowest_version == sponsor_highest ||
        (g_flags & CS_FLAG_NO_VERSION_CHECK) != 0u) {
        g_join_status = CS_ERROR_SUCCESS;
        return CS_ERROR_SUCCESS;
    }

    g_join_status = CS_ERROR_CLUSTER_INCOMPATIBLE_VERSIONS;
    g_form_cluster = 0u;
    return CS_ERROR_CLUSTER_INCOMPATIBLE_VERSIONS;
}

WASM_EXPORT uint32_t cs_join_run(
    uint32_t sponsor_found,
    uint32_t sponsor_highest,
    uint32_t sponsor_lowest,
    uint32_t auth_ok
) {
    uint32_t status;

    g_join_trace_len = 0u;
    clear_bytes(g_join_trace, 24u);
    g_join_status = CS_ERROR_SUCCESS;
    g_form_cluster = 1u;

    record_join_state(CS_JOIN_SPONSOR_DISCOVERY);
    if (sponsor_found == 0u) {
        g_join_status = CS_ERROR_BAD_NETPATH;
        record_join_state(CS_JOIN_FAILED);
        return g_join_status;
    }

    record_join_state(CS_JOIN_VERSION_CHECK);
    status = cs_verify_join_version(sponsor_highest, sponsor_lowest);
    if (status != CS_ERROR_SUCCESS) {
        record_join_state(CS_JOIN_VERSION_MISMATCH);
        return status;
    }

    record_join_state(CS_JOIN_AUTH_RPC);
    if (g_use_auth_rpc != 0u) {
        if (auth_ok == 0u) {
            g_join_status = CS_ERROR_BAD_NETPATH;
            record_join_state(CS_JOIN_FAILED);
            return g_join_status;
        }
        g_rpc_package_index = 0u; /* NTLM package index 0 in service.c */
    }

    /*
     * join.c: if database restore is requested while a sponsor is up,
     * refuse to join and return ERROR_CLUSTER_NODE_UP.
     */
    if ((g_flags & CS_FLAG_DB_RESTORE) != 0u) {
        g_join_status = CS_ERROR_CLUSTER_NODE_UP;
        record_join_state(CS_JOIN_ABORTED_RESTORE);
        return g_join_status;
    }

    /* JoinpAttemptJoin() sequence with matching testpoint checks. */
    record_join_state(CS_JOIN_NM_JOIN_CLUSTER);
    if (cs_testpoint_check(CS_TP_FAIL_NM_JOIN_CLUSTER) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    record_join_state(CS_JOIN_DM_JOIN);
    if (cs_testpoint_check(CS_TP_FAIL_DM_JOIN) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    record_join_state(CS_JOIN_EP_INIT_PHASE1);
    record_join_state(CS_JOIN_API_READ_ONLY);
    if (cs_testpoint_check(CS_TP_FAIL_API_INIT_PHASE1) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    g_svc_status.check_point += 1u;
    cs_announce_service_status();

    record_join_state(CS_JOIN_FM_JOIN_PHASE1);
    if (cs_testpoint_check(CS_TP_FAIL_FM_JOIN_PHASE1) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    record_join_state(CS_JOIN_DM_UPDATE_JOIN);
    if (cs_testpoint_check(CS_TP_FAIL_DM_UPDATE_JOIN_CLUSTER) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    record_join_state(CS_JOIN_NM_JOIN_COMPLETE);
    if (cs_testpoint_check(CS_TP_FAIL_NM_JOIN_COMPLETE) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    record_join_state(CS_JOIN_FIXUPS);

    record_join_state(CS_JOIN_API_ONLINE);
    if (cs_testpoint_check(CS_TP_FAIL_API_INIT_PHASE2) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    g_svc_status.check_point += 1u;
    cs_announce_service_status();

    record_join_state(CS_JOIN_FM_JOIN_PHASE2);
    if (cs_testpoint_check(CS_TP_FAIL_FM_JOIN_PHASE2) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    record_join_state(CS_JOIN_EV_ONLINE);
    if (cs_testpoint_check(CS_TP_FAIL_EV_INITIALIZE) != 0u) {
        g_join_status = CS_JOIN_TESTPOINT_FAIL_STATUS;
        goto join_error;
    }

    record_join_state(CS_JOIN_COMPLETE);
    return CS_ERROR_SUCCESS;

join_error:
    g_join_leave_count += 1u;
    record_join_state(CS_JOIN_FAILED);
    return g_join_status;
}

WASM_EXPORT uint32_t cs_get_join_state(void) {
    return g_join_state;
}

WASM_EXPORT uint32_t cs_get_join_status(void) {
    return g_join_status;
}

WASM_EXPORT uint32_t cs_get_join_leave_count(void) {
    return g_join_leave_count;
}

WASM_EXPORT uint32_t cs_get_join_trace_len(void) {
    return g_join_trace_len;
}

WASM_EXPORT uint32_t cs_get_join_trace_at(uint32_t idx) {
    if (idx >= g_join_trace_len) {
        return 0u;
    }
    return g_join_trace[idx];
}

WASM_EXPORT uint32_t cs_get_form_cluster_flag(void) {
    return g_form_cluster;
}

/* --------------------------------------------------------------------------
 * Main cluster initialization & shutdown (base/cluster/service/init/init.cpp)
 * -------------------------------------------------------------------------- */
WASM_EXPORT uint32_t cs_clamp_working_set(uint32_t cur_min, uint32_t cur_max) {
    if (cur_min < CS_MIN_WORKING_SET_SIZE) {
        cur_min = CS_MIN_WORKING_SET_SIZE;
    }
    if (cur_max < CS_MAX_WORKING_SET_SIZE) {
        cur_max = CS_MAX_WORKING_SET_SIZE;
    }
    g_min_working_set = cur_min;
    g_max_working_set = cur_max;
    return g_min_working_set;
}

WASM_EXPORT uint32_t cs_get_min_working_set(void) {
    return g_min_working_set;
}

WASM_EXPORT uint32_t cs_get_max_working_set(void) {
    return g_max_working_set;
}

WASM_EXPORT uint32_t cs_cluster_initialize(
    uint32_t os_valid,
    uint32_t evicted,
    uint32_t mutex_acquired,
    uint32_t sponsor_found,
    uint32_t sponsor_highest,
    uint32_t sponsor_lowest
) {
    uint32_t join_status;

    g_init_trace_len = 0u;
    clear_bytes(g_init_trace, 32u);
    g_init_status = CS_ERROR_SUCCESS;
    g_init_joined = 0u;

    cs_service_start_pending();

    record_init_phase(CS_PHASE_OS_CHECK);
    if (os_valid == 0u) {
        g_init_status = CS_ERROR_REVISION_MISMATCH;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    record_init_phase(CS_PHASE_EVICT_CHECK);
    if (evicted != 0u) {
        /* init.cpp initiates node cleanup and returns ERROR_SUCCESS. */
        g_init_status = CS_ERROR_SUCCESS;
        record_init_phase(CS_PHASE_STOPPED);
        return CS_ERROR_SUCCESS;
    }

    record_init_phase(CS_PHASE_MUTEX);
    if (mutex_acquired == 0u) {
        g_init_status = CS_ERROR_SERVICE_ALREADY_RUNNING;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    record_init_phase(CS_PHASE_PRIVILEGE);
    record_init_phase(CS_PHASE_TESTPOINT_INIT);
    g_tp_initialized = 1u;
    record_init_phase(CS_PHASE_WORK_QUEUES);
    record_init_phase(CS_PHASE_COM_INIT);

    record_init_phase(CS_PHASE_OM_INIT);
    if (cs_testpoint_check(CS_TP_FAIL_OM_INIT) != 0u) {
        g_init_status = CS_TESTPOINT_FAIL_STATUS;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    record_init_phase(CS_PHASE_EP_INIT);
    if (cs_testpoint_check(CS_TP_FAIL_EP_INIT) != 0u) {
        g_init_status = CS_TESTPOINT_FAIL_STATUS;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    /* RdbInitialize MUST run before DmInitialize (init.cpp). */
    record_init_phase(CS_PHASE_RDB_INIT);

    record_init_phase(CS_PHASE_DM_INIT);
    if (cs_testpoint_check(CS_TP_FAIL_DM_INIT) != 0u) {
        g_init_status = CS_TESTPOINT_FAIL_STATUS;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    record_init_phase(CS_PHASE_NM_INIT);
    if (cs_testpoint_check(CS_TP_FAIL_NM_INIT) != 0u) {
        g_init_status = CS_TESTPOINT_FAIL_STATUS;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    record_init_phase(CS_PHASE_GUM_INIT);
    if (cs_testpoint_check(CS_TP_FAIL_GUM_INIT) != 0u) {
        g_init_status = CS_TESTPOINT_FAIL_STATUS;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    if ((g_flags & CS_FLAG_NO_REP_EVT_LOGGING) == 0u) {
        record_init_phase(CS_PHASE_EV_INIT);
    }

    record_init_phase(CS_PHASE_FM_INIT);
    if (cs_testpoint_check(CS_TP_FAIL_FM_INIT) != 0u) {
        g_init_status = CS_TESTPOINT_FAIL_STATUS;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    record_init_phase(CS_PHASE_API_INIT);

    record_init_phase(CS_PHASE_LM_INIT);
    if (cs_testpoint_check(CS_TP_FAIL_LM_INIT) != 0u) {
        g_init_status = CS_TESTPOINT_FAIL_STATUS;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    record_init_phase(CS_PHASE_CP_INIT);
    if (cs_testpoint_check(CS_TP_FAIL_CP_INIT) != 0u) {
        g_init_status = CS_TESTPOINT_FAIL_STATUS;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    }

    record_init_phase(CS_PHASE_RPC_SERVER);
    record_init_phase(CS_PHASE_JOIN_OR_FORM);

    join_status = cs_join_run(sponsor_found, sponsor_highest, sponsor_lowest, 1u);
    if (join_status == CS_ERROR_SUCCESS) {
        g_init_joined = 1u;
    } else if ((g_flags & CS_FLAG_DB_RESTORE) != 0u &&
               join_status == CS_ERROR_CLUSTER_NODE_UP &&
               (g_flags & CS_FLAG_FORCE_DB_RESTORE) == 0u) {
        /* init.cpp refuses DB restore while cluster is up without force flag. */
        g_init_status = join_status;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    } else if (g_form_cluster == 0u) {
        g_init_status = join_status;
        record_init_phase(CS_PHASE_FAILED);
        return g_init_status;
    } else {
        /* Fallback to ClusterForm() when no compatible sponsor prevented form. */
        g_init_joined = 0u;
    }

    record_init_phase(CS_PHASE_EXTRO_RPC);
    record_init_phase(CS_PHASE_JOIN_VER_RPC);
    record_init_phase(CS_PHASE_NODE_UP);
    record_init_phase(CS_PHASE_VSS_INIT);
    record_init_phase(CS_PHASE_WORKING_SET);
    cs_clamp_working_set(0u, 0u);

    record_init_phase(CS_PHASE_STARTED);
    cs_service_mark_running();
    return CS_ERROR_SUCCESS;
}

WASM_EXPORT uint32_t cs_cluster_shutdown(uint32_t exit_code) {
    g_shutdown_trace_len = 0u;
    clear_bytes(g_shutdown_trace, 16u);

    if (cs_testpoint_check(CS_TP_FAIL_CLUSTER_SHUTDOWN) != 0u) {
        return CS_TESTPOINT_FAIL_STATUS;
    }

    record_shutdown_step(CS_SHUT_STEP_MM_DISALLOW_REGROUP);
    if ((g_flags & CS_FLAG_NO_REP_EVT_LOGGING) == 0u) {
        record_shutdown_step(CS_SHUT_STEP_EV_SHUTDOWN);
    }
    g_svc_status.check_point += 1u;
    cs_announce_service_status();

    record_shutdown_step(CS_SHUT_STEP_FM_SHUTDOWN_GROUPS);
    g_svc_status.check_point += 1u;
    cs_announce_service_status();

    record_shutdown_step(CS_SHUT_STEP_DM_SHUTDOWN);
    g_svc_status.check_point += 1u;
    cs_announce_service_status();

    record_shutdown_step(CS_SHUT_STEP_VSS_UNSUB);
    record_shutdown_step(CS_SHUT_STEP_TESTPOINT_DEINIT);
    cs_testpoint_deinit();
    g_svc_status.check_point += 1u;
    cs_announce_service_status();

    record_shutdown_step(CS_SHUT_STEP_MM_LEAVE);

    g_svc_status.current_state = CS_SERVICE_STOPPED;
    g_svc_status.controls_accepted = 0u;
    g_svc_status.check_point = 0u;
    g_svc_status.wait_hint = 0u;
    cs_set_error_code(exit_code);
    cs_announce_service_status();

    record_shutdown_step(CS_SHUT_STEP_RELEASE_MUTEX);
    record_shutdown_step(CS_SHUT_STEP_STOPPED);
    g_init_phase = CS_PHASE_STOPPED;
    return exit_code;
}

WASM_EXPORT uint32_t cs_get_init_phase(void) {
    return g_init_phase;
}

WASM_EXPORT uint32_t cs_get_init_status(void) {
    return g_init_status;
}

WASM_EXPORT uint32_t cs_get_init_joined(void) {
    return g_init_joined;
}

WASM_EXPORT uint32_t cs_get_init_trace_len(void) {
    return g_init_trace_len;
}

WASM_EXPORT uint32_t cs_get_init_trace_at(uint32_t idx) {
    if (idx >= g_init_trace_len) {
        return 0u;
    }
    return g_init_trace[idx];
}

WASM_EXPORT uint32_t cs_get_shutdown_trace_len(void) {
    return g_shutdown_trace_len;
}

WASM_EXPORT uint32_t cs_get_shutdown_trace_at(uint32_t idx) {
    if (idx >= g_shutdown_trace_len) {
        return 0u;
    }
    return g_shutdown_trace[idx];
}

WASM_EXPORT uint32_t cs_get_constant(uint32_t id) {
    switch (id) {
        case 0u: return CS_CONCURRENT_RPC_CALLS;
        case 1u: return CS_MAX_DELAYED_WORK_THREADS;
        case 2u: return CS_MAX_CRITICAL_WORK_THREADS;
        case 3u: return CS_MIN_WORKING_SET_SIZE;
        case 4u: return CS_MAX_WORKING_SET_SIZE;
        case 5u: return CS_INTERNAL_CURRENT_MAJOR_VERSION;
        case 6u: return CS_INTERNAL_PREVIOUS_HIGHEST_VERSION;
        case 7u: return CS_INTERNAL_PREVIOUS_LOWEST_VERSION;
        case 8u: return CS_TESTPOINT_MAX;
        case 9u: return CS_CLUSTER_SERVICE_CONTROLS;
        default: return 0u;
    }
}
