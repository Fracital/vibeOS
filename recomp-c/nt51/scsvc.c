/*
 * scsvc.c - Windows XP SP1 Service Control Manager (services.exe) server helpers
 * Standalone freestanding C->WASM port of core SCM control validation,
 * failure-action escalation, Last Known Good boot state, dependency checks,
 * and service account policy.
 *
 * Source references (NT 5.1 XPSP1, base/screg/sc/server/):
 *   bootcfg.h   - RUNNING_LKG, REVERTED_TO_LKG, AUTO_START_DONE, ACCEPT_DEFERRED,
 *                 ScGlobalLastKnownGood state transitions
 *   control.cxx - RControlService state/opcode matrix,
 *                 SC_DEFAULT_PIPE_TRANSACT_TIMEOUT (30000 ms),
 *                 SC_PIPE_CLEANOUT_TIMEOUT (30 ms)
 *   crash.cxx   - CCrashRecord::IncrementCount, ScQueueRecoveryAction,
 *                 SC_ACTION_NONE / RESTART / REBOOT / RUN_COMMAND escalation
 *   account.h   - SC_LOCAL_DOMAIN_NAME, SC_LOCAL_SYSTEM_USER_NAME,
 *                 SC_LOCAL_NTAUTH_NAME, SCDOMAIN_USERNAME_SEPARATOR
 *   depend.h    - ScDependentsStopped, ScStartServiceAndDependencies
 *   winsvc.h / base/screg/sc/inc/control.h / winerror.h -
 *                 SERVICE_CONTROL_*, SERVICE_ACCEPT_*, SERVICE_STOPPED..PAUSED,
 *                 OEM_LOWER_LIMIT (128), OEM_UPPER_LIMIT (255), Win32 errors
 *
 * ABI rules:
 *   All exported params and returns use uint32_t (no signext i8).
 *   All tables are static globals to stay inside the 64 KiB wasm stack.
 *   Static byte loops prevent clang from emitting memcpy/memset imports.
 *   No 64-bit arithmetic to avoid __multi3 imports.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 SCM constants (winsvc.h, control.h, control.cxx, bootcfg.h) */
/* ------------------------------------------------------------------ */

/* Win32 error codes (public/sdk/inc/winerror.h) */
#define NO_ERROR                            0u
#define ERROR_ACCESS_DENIED                 5u
#define ERROR_INVALID_HANDLE                6u
#define ERROR_INVALID_PARAMETER             87u
#define ERROR_DEPENDENT_SERVICES_RUNNING    1051u
#define ERROR_INVALID_SERVICE_CONTROL       1052u
#define ERROR_SERVICE_CANNOT_ACCEPT_CTRL    1061u
#define ERROR_SERVICE_NOT_ACTIVE            1062u
#define ERROR_SHUTDOWN_IN_PROGRESS          1115u

/* Service control codes (public/sdk/inc/winsvc.h) */
#define SERVICE_CONTROL_STOP                0x00000001u
#define SERVICE_CONTROL_PAUSE               0x00000002u
#define SERVICE_CONTROL_CONTINUE            0x00000003u
#define SERVICE_CONTROL_INTERROGATE         0x00000004u
#define SERVICE_CONTROL_SHUTDOWN            0x00000005u
#define SERVICE_CONTROL_PARAMCHANGE         0x00000006u
#define SERVICE_CONTROL_NETBINDADD          0x00000007u
#define SERVICE_CONTROL_NETBINDREMOVE       0x00000008u
#define SERVICE_CONTROL_NETBINDENABLE       0x00000009u
#define SERVICE_CONTROL_NETBINDDISABLE      0x0000000Au

/* User-defined control bounds (base/screg/sc/inc/control.h) */
#define OEM_LOWER_LIMIT                     128u
#define OEM_UPPER_LIMIT                     255u

/* Service states (public/sdk/inc/winsvc.h) */
#define SERVICE_STOPPED                     0x00000001u
#define SERVICE_START_PENDING               0x00000002u
#define SERVICE_STOP_PENDING                0x00000003u
#define SERVICE_RUNNING                     0x00000004u
#define SERVICE_CONTINUE_PENDING            0x00000005u
#define SERVICE_PAUSE_PENDING               0x00000006u
#define SERVICE_PAUSED                      0x00000007u

/* Controls accepted masks (public/sdk/inc/winsvc.h) */
#define SERVICE_ACCEPT_STOP                 0x00000001u
#define SERVICE_ACCEPT_PAUSE_CONTINUE       0x00000002u
#define SERVICE_ACCEPT_SHUTDOWN             0x00000004u
#define SERVICE_ACCEPT_PARAMCHANGE          0x00000008u
#define SERVICE_ACCEPT_NETBINDCHANGE        0x00000010u

/* Service access rights (public/sdk/inc/winsvc.h) */
#define SERVICE_STOP                        0x0020u
#define SERVICE_PAUSE_CONTINUE              0x0040u
#define SERVICE_INTERROGATE                 0x0080u
#define SERVICE_USER_DEFINED_CONTROL        0x0100u

/* SC_ACTION_TYPE (public/sdk/inc/winsvc.h, used in crash.cxx) */
#define SC_ACTION_NONE                      0u
#define SC_ACTION_RESTART                   1u
#define SC_ACTION_REBOOT                    2u
#define SC_ACTION_RUN_COMMAND               3u

/* control.cxx pipe timeouts */
#define SC_DEFAULT_PIPE_TRANSACT_TIMEOUT    30000u
#define SC_PIPE_CLEANOUT_TIMEOUT            30u

/* bootcfg.h Last Known Good bit masks */
#define RUNNING_LKG                         0x00000001u
#define REVERTED_TO_LKG                     0x00000002u
#define AUTO_START_DONE                     0x00000004u
#define ACCEPT_DEFERRED                     0x00000008u
#define LKG_VALID_MASK                      0x0000000Fu

/* account.h service account classifications */
#define SCSVC_ACCT_INVALID                  0u
#define SCSVC_ACCT_LOCAL_SYSTEM             1u /* LocalSystem */
#define SCSVC_ACCT_NT_AUTHORITY             2u /* NT AUTHORITY\<svc> */
#define SCSVC_ACCT_LOCAL_DOMAIN             3u /* .\<user> */
#define SCSVC_ACCT_REMOTE_DOMAIN            4u /* DOMAIN\<user> */

/* Reset period INFINITE sentinel (crash.cxx) */
#define SCSVC_INFINITE                      0xFFFFFFFFu

/* Static table limits */
#define SCSVC_MAX_SERVICES                  32u
#define SCSVC_MAX_ACTIONS                   3u

/* Stat identifiers for scsvc_get_stat */
#define SCSVC_STAT_CONTROLS_OK              0u
#define SCSVC_STAT_CONTROLS_DENIED          1u
#define SCSVC_STAT_CRASHES                  2u
#define SCSVC_STAT_RESTARTS                 3u
#define SCSVC_STAT_REBOOTS                  4u
#define SCSVC_STAT_RUN_COMMANDS             5u
#define SCSVC_STAT_LKG_ACCEPTS              6u
#define SCSVC_STAT_LKG_REVERTS              7u
#define SCSVC_STAT_COUNT                    8u

/* ------------------------------------------------------------------ */
/* Static state                                                       */
/* ------------------------------------------------------------------ */

struct scsvc_entry {
    uint32_t in_use;
    uint32_t id;
    uint32_t state;
    uint32_t controls_accepted;
    uint32_t account_kind;
    uint32_t dep_mask;
    uint32_t crash_count;
    uint32_t last_crash_sec;
    uint32_t has_crashed;
    uint32_t reset_period_sec;
    uint32_t action_count;
    uint32_t action_type[SCSVC_MAX_ACTIONS];
    uint32_t action_delay[SCSVC_MAX_ACTIONS];
};

static struct scsvc_entry g_services[SCSVC_MAX_SERVICES];
static uint32_t g_lkg_flags;
static uint32_t g_shutdown_in_progress;
static uint32_t g_stats[SCSVC_STAT_COUNT];

static uint32_t g_last_action_type;
static uint32_t g_last_action_delay;
static uint32_t g_last_fail_num;

static uint32_t g_topo_order[SCSVC_MAX_SERVICES];
static uint32_t g_topo_count;
static uint32_t g_indegree[SCSVC_MAX_SERVICES];
static uint32_t g_queue[SCSVC_MAX_SERVICES];

static void zero_bytes(void *ptr, uint32_t n) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static uint32_t is_valid_state(uint32_t st) {
    return (st >= SERVICE_STOPPED && st <= SERVICE_PAUSED) ? 1u : 0u;
}

static uint32_t is_valid_action_type(uint32_t t) {
    return (t <= SC_ACTION_RUN_COMMAND) ? 1u : 0u;
}

static uint32_t has_dep_path(uint32_t from_slot, uint32_t target_slot) {
    uint32_t visited = 0u;
    uint32_t head = 0u;
    uint32_t tail = 0u;

    g_queue[tail++] = from_slot;
    visited |= (1u << from_slot);

    while (head < tail) {
        uint32_t cur = g_queue[head++];
        uint32_t mask = g_services[cur].dep_mask;
        uint32_t i;
        if (cur == target_slot) {
            return 1u;
        }
        for (i = 0u; i < SCSVC_MAX_SERVICES; i++) {
            uint32_t bit = (1u << i);
            if ((mask & bit) != 0u && (visited & bit) == 0u) {
                visited |= bit;
                g_queue[tail++] = i;
            }
        }
    }
    return 0u;
}

/* ------------------------------------------------------------------ */
/* Exported lifecycle and constants                                   */
/* ------------------------------------------------------------------ */

WASM_EXPORT void scsvc_reset(void) {
    zero_bytes(g_services, (uint32_t)sizeof(g_services));
    zero_bytes(g_stats, (uint32_t)sizeof(g_stats));
    zero_bytes(g_topo_order, (uint32_t)sizeof(g_topo_order));
    zero_bytes(g_indegree, (uint32_t)sizeof(g_indegree));
    zero_bytes(g_queue, (uint32_t)sizeof(g_queue));
    g_lkg_flags = 0u;
    g_shutdown_in_progress = 0u;
    g_last_action_type = SC_ACTION_NONE;
    g_last_action_delay = 0u;
    g_last_fail_num = 0u;
    g_topo_count = 0u;
}

WASM_EXPORT uint32_t scsvc_get_pipe_timeout_ms(void) {
    return SC_DEFAULT_PIPE_TRANSACT_TIMEOUT;
}

WASM_EXPORT uint32_t scsvc_get_pipe_cleanout_ms(void) {
    return SC_PIPE_CLEANOUT_TIMEOUT;
}

WASM_EXPORT void scsvc_shutdown_begin(void) {
    g_shutdown_in_progress = 1u;
}

WASM_EXPORT uint32_t scsvc_get_shutdown(void) {
    return g_shutdown_in_progress;
}

WASM_EXPORT uint32_t scsvc_get_stat(uint32_t stat_id) {
    if (stat_id >= SCSVC_STAT_COUNT) {
        return 0u;
    }
    return g_stats[stat_id];
}

/* ------------------------------------------------------------------ */
/* control.cxx: RControlService access, mask, and state matrix        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t scsvc_control_desired_access(uint32_t opcode) {
    switch (opcode) {
    case SERVICE_CONTROL_STOP:
        return SERVICE_STOP;
    case SERVICE_CONTROL_PAUSE:
    case SERVICE_CONTROL_CONTINUE:
        return SERVICE_PAUSE_CONTINUE;
    case SERVICE_CONTROL_INTERROGATE:
        return SERVICE_INTERROGATE;
    case SERVICE_CONTROL_PARAMCHANGE:
    case SERVICE_CONTROL_NETBINDADD:
    case SERVICE_CONTROL_NETBINDREMOVE:
    case SERVICE_CONTROL_NETBINDENABLE:
    case SERVICE_CONTROL_NETBINDDISABLE:
        return SERVICE_PAUSE_CONTINUE;
    default:
        if (opcode >= OEM_LOWER_LIMIT && opcode <= OEM_UPPER_LIMIT) {
            return SERVICE_USER_DEFINED_CONTROL;
        }
        return 0u;
    }
}

WASM_EXPORT uint32_t scsvc_control_accepted_mask(uint32_t opcode) {
    switch (opcode) {
    case SERVICE_CONTROL_STOP:
        return SERVICE_ACCEPT_STOP;
    case SERVICE_CONTROL_PAUSE:
    case SERVICE_CONTROL_CONTINUE:
        return SERVICE_ACCEPT_PAUSE_CONTINUE;
    case SERVICE_CONTROL_PARAMCHANGE:
        return SERVICE_ACCEPT_PARAMCHANGE;
    case SERVICE_CONTROL_NETBINDADD:
    case SERVICE_CONTROL_NETBINDREMOVE:
    case SERVICE_CONTROL_NETBINDENABLE:
    case SERVICE_CONTROL_NETBINDDISABLE:
        return SERVICE_ACCEPT_NETBINDCHANGE;
    default:
        return 0u;
    }
}

/*
 * Implements the RControlService validation table from control.cxx:
 *   STOPPED       -> ERROR_SERVICE_NOT_ACTIVE (1062)
 *   STOP_PENDING  -> ERROR_SERVICE_CANNOT_ACCEPT_CTRL (1061)
 *   START_PENDING -> INTERROGATE: NO_ERROR (case (d)),
 *                    STOP: proceed,
 *                    other: ERROR_SERVICE_CANNOT_ACCEPT_CTRL
 *   others        -> require (controls_accepted & mask) == mask
 *   STOP          -> require dependents_stopped != 0
 */
WASM_EXPORT uint32_t scsvc_validate_control(
    uint32_t current_state,
    uint32_t controls_accepted,
    uint32_t opcode,
    uint32_t access_granted,
    uint32_t shutdown_in_progress,
    uint32_t dependents_stopped
) {
    uint32_t desired_access;
    uint32_t accepted_mask;

    if (shutdown_in_progress != 0u) {
        return ERROR_SHUTDOWN_IN_PROGRESS;
    }
    desired_access = scsvc_control_desired_access(opcode);
    if (desired_access == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((access_granted & desired_access) != desired_access) {
        return ERROR_ACCESS_DENIED;
    }
    if (!is_valid_state(current_state) || current_state == SERVICE_STOPPED) {
        return ERROR_SERVICE_NOT_ACTIVE;
    }
    if (current_state == SERVICE_STOP_PENDING) {
        return ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
    }
    if (current_state == SERVICE_START_PENDING) {
        if (opcode == SERVICE_CONTROL_INTERROGATE) {
            return NO_ERROR;
        }
        if (opcode != SERVICE_CONTROL_STOP) {
            return ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
        }
    }

    accepted_mask = scsvc_control_accepted_mask(opcode);
    if ((controls_accepted & accepted_mask) != accepted_mask) {
        return ERROR_INVALID_SERVICE_CONTROL;
    }
    if (opcode == SERVICE_CONTROL_STOP && dependents_stopped == 0u) {
        return ERROR_DEPENDENT_SERVICES_RUNNING;
    }
    return NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* Service table, dependency ordering, and control dispatch           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t scsvc_register_service(
    uint32_t id,
    uint32_t initial_state,
    uint32_t controls_accepted,
    uint32_t account_kind
) {
    uint32_t i;
    if (!is_valid_state(initial_state)) {
        return SCSVC_MAX_SERVICES;
    }
    for (i = 0u; i < SCSVC_MAX_SERVICES; i++) {
        if (g_services[i].in_use == 0u) {
            zero_bytes(&g_services[i], (uint32_t)sizeof(g_services[i]));
            g_services[i].in_use = 1u;
            g_services[i].id = id;
            g_services[i].state = initial_state;
            g_services[i].controls_accepted = controls_accepted;
            g_services[i].account_kind = account_kind;
            g_services[i].reset_period_sec = SCSVC_INFINITE;
            return i;
        }
    }
    return SCSVC_MAX_SERVICES;
}

WASM_EXPORT uint32_t scsvc_set_state(uint32_t slot, uint32_t new_state) {
    if (slot >= SCSVC_MAX_SERVICES || g_services[slot].in_use == 0u) {
        return ERROR_INVALID_HANDLE;
    }
    if (!is_valid_state(new_state)) {
        return ERROR_INVALID_PARAMETER;
    }
    g_services[slot].state = new_state;
    return NO_ERROR;
}

WASM_EXPORT uint32_t scsvc_get_state(uint32_t slot) {
    if (slot >= SCSVC_MAX_SERVICES || g_services[slot].in_use == 0u) {
        return 0u;
    }
    return g_services[slot].state;
}

WASM_EXPORT uint32_t scsvc_set_dependency(uint32_t service_slot, uint32_t depends_on_slot) {
    if (service_slot >= SCSVC_MAX_SERVICES || depends_on_slot >= SCSVC_MAX_SERVICES) {
        return ERROR_INVALID_HANDLE;
    }
    if (g_services[service_slot].in_use == 0u || g_services[depends_on_slot].in_use == 0u) {
        return ERROR_INVALID_HANDLE;
    }
    if (service_slot == depends_on_slot) {
        return ERROR_INVALID_PARAMETER;
    }
    /* Reject if adding edge service_slot -> depends_on_slot introduces a cycle. */
    if (has_dep_path(depends_on_slot, service_slot) != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    g_services[service_slot].dep_mask |= (1u << depends_on_slot);
    return NO_ERROR;
}

/* Matches ScDependentsStopped (depend.h / control.cxx) */
WASM_EXPORT uint32_t scsvc_dependents_stopped(uint32_t service_slot) {
    uint32_t bit;
    uint32_t i;
    if (service_slot >= SCSVC_MAX_SERVICES || g_services[service_slot].in_use == 0u) {
        return 0u;
    }
    bit = (1u << service_slot);
    for (i = 0u; i < SCSVC_MAX_SERVICES; i++) {
        if (g_services[i].in_use != 0u &&
            (g_services[i].dep_mask & bit) != 0u &&
            g_services[i].state != SERVICE_STOPPED) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t scsvc_can_start(uint32_t service_slot) {
    uint32_t mask;
    uint32_t i;
    if (service_slot >= SCSVC_MAX_SERVICES || g_services[service_slot].in_use == 0u) {
        return 0u;
    }
    mask = g_services[service_slot].dep_mask;
    for (i = 0u; i < SCSVC_MAX_SERVICES; i++) {
        if ((mask & (1u << i)) != 0u) {
            if (g_services[i].in_use == 0u || g_services[i].state != SERVICE_RUNNING) {
                return 0u;
            }
        }
    }
    return 1u;
}

/*
 * Compute topological start order for all registered services (dependencies
 * first). Returns number of ordered services, or 0 if a cycle is detected.
 */
WASM_EXPORT uint32_t scsvc_compute_start_order(void) {
    uint32_t active = 0u;
    uint32_t head = 0u;
    uint32_t tail = 0u;
    uint32_t i;
    uint32_t j;

    g_topo_count = 0u;
    for (i = 0u; i < SCSVC_MAX_SERVICES; i++) {
        g_indegree[i] = 0u;
        if (g_services[i].in_use != 0u) {
            uint32_t mask = g_services[i].dep_mask;
            active++;
            for (j = 0u; j < SCSVC_MAX_SERVICES; j++) {
                if ((mask & (1u << j)) != 0u && g_services[j].in_use != 0u) {
                    g_indegree[i]++;
                }
            }
            if (g_indegree[i] == 0u) {
                g_queue[tail++] = i;
            }
        }
    }

    while (head < tail) {
        uint32_t cur = g_queue[head++];
        uint32_t bit = (1u << cur);
        g_topo_order[g_topo_count++] = cur;
        for (i = 0u; i < SCSVC_MAX_SERVICES; i++) {
            if (g_services[i].in_use != 0u && (g_services[i].dep_mask & bit) != 0u) {
                if (g_indegree[i] > 0u) {
                    g_indegree[i]--;
                    if (g_indegree[i] == 0u) {
                        g_queue[tail++] = i;
                    }
                }
            }
        }
    }

    if (g_topo_count != active) {
        g_topo_count = 0u;
        return 0u;
    }
    return g_topo_count;
}

WASM_EXPORT uint32_t scsvc_get_start_order_slot(uint32_t index) {
    if (index >= g_topo_count) {
        return SCSVC_MAX_SERVICES;
    }
    return g_topo_order[index];
}

WASM_EXPORT uint32_t scsvc_apply_control(
    uint32_t slot,
    uint32_t opcode,
    uint32_t access_granted
) {
    uint32_t deps_stopped;
    uint32_t err;

    if (slot >= SCSVC_MAX_SERVICES || g_services[slot].in_use == 0u) {
        return ERROR_INVALID_HANDLE;
    }
    deps_stopped = scsvc_dependents_stopped(slot);
    err = scsvc_validate_control(
        g_services[slot].state,
        g_services[slot].controls_accepted,
        opcode,
        access_granted,
        g_shutdown_in_progress,
        deps_stopped
    );
    if (err != NO_ERROR) {
        g_stats[SCSVC_STAT_CONTROLS_DENIED]++;
        return err;
    }

    g_stats[SCSVC_STAT_CONTROLS_OK]++;
    if (opcode == SERVICE_CONTROL_STOP) {
        g_services[slot].state = SERVICE_STOP_PENDING;
    } else if (opcode == SERVICE_CONTROL_PAUSE) {
        g_services[slot].state = SERVICE_PAUSE_PENDING;
    } else if (opcode == SERVICE_CONTROL_CONTINUE) {
        g_services[slot].state = SERVICE_CONTINUE_PENDING;
    }
    return NO_ERROR;
}

/* ------------------------------------------------------------------ */
/* crash.cxx: CCrashRecord::IncrementCount & failure escalation table */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t scsvc_set_failure_actions(
    uint32_t slot,
    uint32_t reset_period_sec,
    uint32_t count,
    uint32_t a0_type,
    uint32_t a0_delay,
    uint32_t a1_type,
    uint32_t a1_delay,
    uint32_t a2_type,
    uint32_t a2_delay
) {
    if (slot >= SCSVC_MAX_SERVICES || g_services[slot].in_use == 0u) {
        return ERROR_INVALID_HANDLE;
    }
    if (count > SCSVC_MAX_ACTIONS) {
        return ERROR_INVALID_PARAMETER;
    }
    g_services[slot].reset_period_sec = reset_period_sec;
    g_services[slot].action_count = count;
    g_services[slot].action_type[0] = is_valid_action_type(a0_type) ? a0_type : SC_ACTION_NONE;
    g_services[slot].action_delay[0] = a0_delay;
    g_services[slot].action_type[1] = is_valid_action_type(a1_type) ? a1_type : SC_ACTION_NONE;
    g_services[slot].action_delay[1] = a1_delay;
    g_services[slot].action_type[2] = is_valid_action_type(a2_type) ? a2_type : SC_ACTION_NONE;
    g_services[slot].action_delay[2] = a2_delay;
    return NO_ERROR;
}

/*
 * Records a service crash at timestamp now_sec, applies reset period logic
 * modeled on CCrashRecord::IncrementCount (crash.cxx), clamps fail index to
 * action_count as in ScQueueRecoveryAction, and returns the selected SC_ACTION_*.
 */
WASM_EXPORT uint32_t scsvc_record_crash(uint32_t slot, uint32_t now_sec) {
    struct scsvc_entry *svc;
    uint32_t fail_num;
    uint32_t action_type = SC_ACTION_NONE;
    uint32_t action_delay = 0u;

    if (slot >= SCSVC_MAX_SERVICES || g_services[slot].in_use == 0u) {
        g_last_action_type = SC_ACTION_NONE;
        g_last_action_delay = 0u;
        g_last_fail_num = 0u;
        return SC_ACTION_NONE;
    }

    svc = &g_services[slot];
    if (svc->has_crashed == 0u) {
        svc->crash_count = 1u;
        svc->has_crashed = 1u;
    } else if (svc->reset_period_sec == SCSVC_INFINITE ||
               (now_sec >= svc->last_crash_sec &&
                (now_sec - svc->last_crash_sec) < svc->reset_period_sec)) {
        svc->crash_count++;
    } else {
        svc->crash_count = 1u;
    }
    svc->last_crash_sec = now_sec;
    svc->state = SERVICE_STOPPED;
    fail_num = svc->crash_count;
    g_stats[SCSVC_STAT_CRASHES]++;

    if (svc->action_count > 0u) {
        uint32_t idx = (fail_num < svc->action_count) ? fail_num : svc->action_count;
        action_type = svc->action_type[idx - 1u];
        action_delay = svc->action_delay[idx - 1u];
        if (!is_valid_action_type(action_type)) {
            action_type = SC_ACTION_NONE;
            action_delay = 0u;
        }
    }

    if (action_type == SC_ACTION_RESTART) {
        g_stats[SCSVC_STAT_RESTARTS]++;
    } else if (action_type == SC_ACTION_REBOOT) {
        g_stats[SCSVC_STAT_REBOOTS]++;
    } else if (action_type == SC_ACTION_RUN_COMMAND) {
        g_stats[SCSVC_STAT_RUN_COMMANDS]++;
    }

    g_last_action_type = action_type;
    g_last_action_delay = action_delay;
    g_last_fail_num = fail_num;
    return action_type;
}

WASM_EXPORT uint32_t scsvc_last_action_type(void) {
    return g_last_action_type;
}

WASM_EXPORT uint32_t scsvc_last_action_delay(void) {
    return g_last_action_delay;
}

WASM_EXPORT uint32_t scsvc_last_fail_num(void) {
    return g_last_fail_num;
}

/* ------------------------------------------------------------------ */
/* bootcfg.h: Last Known Good boot state flags                        */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t scsvc_lkg_set_flags(uint32_t flags) {
    g_lkg_flags = (flags & LKG_VALID_MASK);
    return g_lkg_flags;
}

WASM_EXPORT uint32_t scsvc_lkg_get_flags(void) {
    return g_lkg_flags;
}

WASM_EXPORT uint32_t scsvc_lkg_auto_start_done(void) {
    g_lkg_flags |= AUTO_START_DONE;
    return g_lkg_flags;
}

WASM_EXPORT uint32_t scsvc_lkg_accept_boot(void) {
    if ((g_lkg_flags & AUTO_START_DONE) == 0u) {
        g_lkg_flags |= ACCEPT_DEFERRED;
        return 0u;
    }
    g_lkg_flags &= ~(REVERTED_TO_LKG | ACCEPT_DEFERRED);
    g_lkg_flags |= RUNNING_LKG;
    g_stats[SCSVC_STAT_LKG_ACCEPTS]++;
    return 1u;
}

WASM_EXPORT uint32_t scsvc_lkg_revert(void) {
    g_lkg_flags |= (RUNNING_LKG | REVERTED_TO_LKG);
    g_lkg_flags &= ~ACCEPT_DEFERRED;
    g_stats[SCSVC_STAT_LKG_REVERTS]++;
    return g_lkg_flags;
}

WASM_EXPORT uint32_t scsvc_lkg_is_running_lkg(void) {
    return ((g_lkg_flags & RUNNING_LKG) != 0u) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* account.h: Service account policy validation                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t scsvc_account_validate(uint32_t account_kind, uint32_t has_password) {
    switch (account_kind) {
    case SCSVC_ACCT_LOCAL_SYSTEM:
        return NO_ERROR;
    case SCSVC_ACCT_NT_AUTHORITY:
        return NO_ERROR;
    case SCSVC_ACCT_LOCAL_DOMAIN:
    case SCSVC_ACCT_REMOTE_DOMAIN:
        return (has_password != 0u) ? NO_ERROR : ERROR_ACCESS_DENIED;
    default:
        return ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t scsvc_account_is_privileged(uint32_t account_kind) {
    return (account_kind == SCSVC_ACCT_LOCAL_SYSTEM) ? 1u : 0u;
}
