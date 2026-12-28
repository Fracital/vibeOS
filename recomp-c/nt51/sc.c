/*
 * NT 5.1 (Windows XP SP1) Service Control Manager (SCM) client and
 * validation helpers ported to freestanding C for wasm32-unknown-unknown.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/screg/sc/inc/valid.h:
 *       MAX_SERVICE_NAME_LENGTH (256), CONTROLS_ACCEPTED_INVALID,
 *       ERROR_CONTROL_INVALID, SERVICE_STATUS_TYPE_INVALID,
 *       SERVICE_TYPE_INVALID, SERVICE_TYPE_MASK_INVALID,
 *       ENUM_STATE_MASK_INVALID, START_TYPE_INVALID, ACTION_TYPE_INVALID.
 *   - base/screg/sc/inc/control.h:
 *       OEM_LOWER_LIMIT (128), OEM_UPPER_LIMIT (255), IS_NON_EX_CONTROL,
 *       SERVICE_CONTROL_START_SHARE (0x50), SERVICE_CONTROL_START_OWN (0x51).
 *   - base/screg/sc/lib/valid.cxx:
 *       ScCurrentStateInvalid, ScValidateMultiSZ.
 *   - base/screg/sc/lib/util.cxx:
 *       ScIsValidServiceName (length <= 256, rejects '/', '\\'; extended
 *       here to also reject ASCII control characters < 0x20 and 0x7F).
 *   - base/screg/sc/lib/strarray.cxx:
 *       Multi-SZ string array walking (double-NUL terminated list).
 *   - base/screg/sc/server/control.cxx:
 *       RControlService opcode -> controlsAcceptedMask / desiredAccess
 *       mapping, START_PENDING and STOP_PENDING acceptance rules.
 *   - base/screg/sc/server/cfgapi2.cxx & server/crash.cxx:
 *       SERVICE_FAILURE_ACTIONS / SC_ACTION validation and failure index
 *       selection (min(FailNum, cActions)).
 *   - public/sdk/inc/winsvc.h, public/sdk/inc/winnt.h,
 *     public/sdk/inc/winerror.h:
 *       SERVICE_* state, control, accept, type, start, error-control,
 *       SC_ACTION_*, and ERROR_SERVICE_* constants.
 *
 * ABI rules:
 *   - Exported 8-bit parameters use uint8_t (never signed char) and
 *     word parameters use uint32_t to avoid signext i8 mismatches.
 *   - All buffers are static to stay well under the 64 KiB wasm32 stack.
 *   - Byte loops are used instead of struct assignment/zeroing to avoid
 *     emitting libc memcpy/memset imports.
 *   - No 64-bit multiplication to avoid __multi3 imports.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (winsvc.h / winnt.h / winerror.h) ---- */

#define NT51_MAX_SERVICE_NAME_LENGTH           256U

/* Service states (dwCurrentState) */
#define NT51_SERVICE_STOPPED                   0x00000001U
#define NT51_SERVICE_START_PENDING             0x00000002U
#define NT51_SERVICE_STOP_PENDING              0x00000003U
#define NT51_SERVICE_RUNNING                   0x00000004U
#define NT51_SERVICE_CONTINUE_PENDING          0x00000005U
#define NT51_SERVICE_PAUSE_PENDING             0x00000006U
#define NT51_SERVICE_PAUSED                    0x00000007U

/* Service state masks for Enum requests */
#define NT51_SERVICE_ACTIVE                    0x00000001U
#define NT51_SERVICE_INACTIVE                  0x00000002U
#define NT51_SERVICE_STATE_ALL                 (NT51_SERVICE_ACTIVE | NT51_SERVICE_INACTIVE)

/* Service control opcodes */
#define NT51_SERVICE_CONTROL_STOP              0x00000001U
#define NT51_SERVICE_CONTROL_PAUSE             0x00000002U
#define NT51_SERVICE_CONTROL_CONTINUE          0x00000003U
#define NT51_SERVICE_CONTROL_INTERROGATE       0x00000004U
#define NT51_SERVICE_CONTROL_SHUTDOWN          0x00000005U
#define NT51_SERVICE_CONTROL_PARAMCHANGE       0x00000006U
#define NT51_SERVICE_CONTROL_NETBINDADD        0x00000007U
#define NT51_SERVICE_CONTROL_NETBINDREMOVE     0x00000008U
#define NT51_SERVICE_CONTROL_NETBINDENABLE     0x00000009U
#define NT51_SERVICE_CONTROL_NETBINDDISABLE    0x0000000AU
#define NT51_SERVICE_CONTROL_DEVICEEVENT       0x0000000BU
#define NT51_SERVICE_CONTROL_HARDWAREPROFILECHANGE 0x0000000CU
#define NT51_SERVICE_CONTROL_POWEREVENT        0x0000000DU
#define NT51_SERVICE_CONTROL_SESSIONCHANGE     0x0000000EU

/* OEM control range (base/screg/sc/inc/control.h) */
#define NT51_OEM_LOWER_LIMIT                   128U
#define NT51_OEM_UPPER_LIMIT                   255U

/* Controls accepted bitmask */
#define NT51_SERVICE_ACCEPT_STOP               0x00000001U
#define NT51_SERVICE_ACCEPT_PAUSE_CONTINUE     0x00000002U
#define NT51_SERVICE_ACCEPT_SHUTDOWN           0x00000004U
#define NT51_SERVICE_ACCEPT_PARAMCHANGE        0x00000008U
#define NT51_SERVICE_ACCEPT_NETBINDCHANGE      0x00000010U
#define NT51_SERVICE_ACCEPT_HARDWAREPROFILECHANGE 0x00000020U
#define NT51_SERVICE_ACCEPT_POWEREVENT         0x00000040U
#define NT51_SERVICE_ACCEPT_SESSIONCHANGE      0x00000080U
#define NT51_SERVICE_ACCEPT_VALID_MASK         0x000000FFU

/* Service access rights */
#define NT51_SERVICE_START                     0x0010U
#define NT51_SERVICE_STOP                      0x0020U
#define NT51_SERVICE_PAUSE_CONTINUE            0x0040U
#define NT51_SERVICE_INTERROGATE               0x0080U
#define NT51_SERVICE_USER_DEFINED_CONTROL      0x0100U

/* Service types (winnt.h) */
#define NT51_SERVICE_KERNEL_DRIVER             0x00000001U
#define NT51_SERVICE_FILE_SYSTEM_DRIVER        0x00000002U
#define NT51_SERVICE_ADAPTER                   0x00000004U
#define NT51_SERVICE_RECOGNIZER_DRIVER         0x00000008U
#define NT51_SERVICE_DRIVER                    (NT51_SERVICE_KERNEL_DRIVER | \
                                                NT51_SERVICE_FILE_SYSTEM_DRIVER | \
                                                NT51_SERVICE_RECOGNIZER_DRIVER)
#define NT51_SERVICE_WIN32_OWN_PROCESS         0x00000010U
#define NT51_SERVICE_WIN32_SHARE_PROCESS       0x00000020U
#define NT51_SERVICE_WIN32                     (NT51_SERVICE_WIN32_OWN_PROCESS | \
                                                NT51_SERVICE_WIN32_SHARE_PROCESS)
#define NT51_SERVICE_INTERACTIVE_PROCESS       0x00000100U
#define NT51_SERVICE_TYPE_ALL                  (NT51_SERVICE_WIN32 | \
                                                NT51_SERVICE_ADAPTER | \
                                                NT51_SERVICE_DRIVER | \
                                                NT51_SERVICE_INTERACTIVE_PROCESS)

/* Start types (winnt.h) */
#define NT51_SERVICE_BOOT_START                0x00000000U
#define NT51_SERVICE_SYSTEM_START              0x00000001U
#define NT51_SERVICE_AUTO_START                0x00000002U
#define NT51_SERVICE_DEMAND_START              0x00000003U
#define NT51_SERVICE_DISABLED                  0x00000004U

/* Error control levels (winnt.h) */
#define NT51_SERVICE_ERROR_IGNORE              0x00000000U
#define NT51_SERVICE_ERROR_NORMAL              0x00000001U
#define NT51_SERVICE_ERROR_SEVERE              0x00000002U
#define NT51_SERVICE_ERROR_CRITICAL            0x00000003U

/* SC_ACTION_TYPE (winsvc.h) */
#define NT51_SC_ACTION_NONE                    0U
#define NT51_SC_ACTION_RESTART                 1U
#define NT51_SC_ACTION_REBOOT                  2U
#define NT51_SC_ACTION_RUN_COMMAND             3U

/* Win32 error codes (winerror.h) */
#define NT51_NO_ERROR                          0U
#define NT51_ERROR_INVALID_PARAMETER           87U
#define NT51_ERROR_DEPENDENT_SERVICES_RUNNING  1051U
#define NT51_ERROR_INVALID_SERVICE_CONTROL     1052U
#define NT51_ERROR_SERVICE_ALREADY_RUNNING     1056U
#define NT51_ERROR_SERVICE_DISABLED            1058U
#define NT51_ERROR_SERVICE_DOES_NOT_EXIST      1060U
#define NT51_ERROR_SERVICE_CANNOT_ACCEPT_CTRL  1061U
#define NT51_ERROR_SERVICE_NOT_ACTIVE          1062U
#define NT51_ERROR_SERVICE_MARKED_FOR_DELETE   1072U
#define NT51_ERROR_SERVICE_EXISTS              1073U
#define NT51_ERROR_CANNOT_DETECT_DRIVER_FAILURE 1083U

/* ---- Static buffers & table sizing ---- */

#define NT51_SC_BUF_SIZE       16384U
#define NT51_SC_MAX_ACTIONS    16U
#define NT51_SC_MAX_SERVICES   32U
#define NT51_SC_HISTORY_CAP    16U
#define NT51_SC_FLAG_USED      0x01U
#define NT51_SC_FLAG_DELETED   0x02U

static uint8_t g_sc_buf[NT51_SC_BUF_SIZE];

typedef struct {
    uint32_t type;
    uint32_t delay_ms;
} nt51_sc_action_t;

static uint32_t g_fa_reset_period = 0U;
static uint32_t g_fa_count = 0U;
static nt51_sc_action_t g_fa_actions[NT51_SC_MAX_ACTIONS];

typedef struct {
    uint32_t flags;
    uint32_t name_len;
    uint8_t  name[NT51_MAX_SERVICE_NAME_LENGTH + 1U];
    /* SERVICE_STATUS_PROCESS fields */
    uint32_t service_type;
    uint32_t current_state;
    uint32_t controls_accepted;
    uint32_t win32_exit_code;
    uint32_t service_specific_exit_code;
    uint32_t check_point;
    uint32_t wait_hint;
    uint32_t process_id;
    uint32_t service_flags;
    /* Config fields */
    uint32_t start_type;
    uint32_t error_control;
    /* Transition history ring buffer: packed (from_state << 8) | to_state */
    uint32_t hist_head;
    uint32_t hist_count;
    uint32_t hist[NT51_SC_HISTORY_CAP];
} nt51_service_slot_t;

static nt51_service_slot_t g_services[NT51_SC_MAX_SERVICES];
static uint32_t g_last_error = 0U;

/* ---- Internal freestanding helpers ---- */

static void sc_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint8_t sc_to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32U);
    }
    return c;
}

static void sc_write_u32_le(uint32_t offset, uint32_t val) {
    g_sc_buf[offset + 0U] = (uint8_t)(val & 0xFFU);
    g_sc_buf[offset + 1U] = (uint8_t)((val >> 8) & 0xFFU);
    g_sc_buf[offset + 2U] = (uint8_t)((val >> 16) & 0xFFU);
    g_sc_buf[offset + 3U] = (uint8_t)((val >> 24) & 0xFFU);
}

static uint32_t sc_read_u32_le(uint32_t offset) {
    return ((uint32_t)g_sc_buf[offset + 0U]) |
           ((uint32_t)g_sc_buf[offset + 1U] << 8) |
           ((uint32_t)g_sc_buf[offset + 2U] << 16) |
           ((uint32_t)g_sc_buf[offset + 3U] << 24);
}

static void sc_record_transition(nt51_service_slot_t *s, uint32_t from_state, uint32_t to_state) {
    uint32_t entry = ((from_state & 0xFFU) << 8) | (to_state & 0xFFU);
    uint32_t idx;
    if (s->hist_count < NT51_SC_HISTORY_CAP) {
        idx = (s->hist_head + s->hist_count) % NT51_SC_HISTORY_CAP;
        s->hist[idx] = entry;
        s->hist_count++;
    } else {
        s->hist[s->hist_head] = entry;
        s->hist_head = (s->hist_head + 1U) % NT51_SC_HISTORY_CAP;
    }
}

/* ---- Shared buffer exports ---- */

WASM_EXPORT uint32_t sc_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_sc_buf;
}

WASM_EXPORT uint32_t sc_buf_size(void) {
    return NT51_SC_BUF_SIZE;
}

WASM_EXPORT uint32_t sc_get_last_error(void) {
    return g_last_error;
}

/* ---- State & control validation (lib/valid.cxx, server/control.cxx) ---- */

WASM_EXPORT uint32_t sc_is_valid_state(uint32_t state) {
    return (state >= NT51_SERVICE_STOPPED && state <= NT51_SERVICE_PAUSED) ? 1U : 0U;
}

WASM_EXPORT uint32_t sc_is_valid_controls_accepted(uint32_t mask) {
    return ((mask & ~NT51_SERVICE_ACCEPT_VALID_MASK) == 0U) ? 1U : 0U;
}

/* IS_NON_EX_CONTROL from base/screg/sc/inc/control.h */
WASM_EXPORT uint32_t sc_is_non_ex_control(uint32_t ctrl) {
    if (ctrl >= NT51_SERVICE_CONTROL_STOP && ctrl <= NT51_SERVICE_CONTROL_NETBINDDISABLE) {
        return 1U;
    }
    if (ctrl >= NT51_OEM_LOWER_LIMIT && ctrl <= NT51_OEM_UPPER_LIMIT) {
        return 1U;
    }
    return 0U;
}

/*
 * Returns required SERVICE_ACCEPT_* mask for a control opcode.
 * Returns 0 for INTERROGATE and OEM controls (no accept bit required),
 * or 0xFFFFFFFFU for unknown/invalid control opcodes.
 * Matches RControlService in base/screg/sc/server/control.cxx.
 */
WASM_EXPORT uint32_t sc_control_required_mask(uint32_t ctrl) {
    switch (ctrl) {
    case NT51_SERVICE_CONTROL_STOP:
        return NT51_SERVICE_ACCEPT_STOP;
    case NT51_SERVICE_CONTROL_PAUSE:
    case NT51_SERVICE_CONTROL_CONTINUE:
        return NT51_SERVICE_ACCEPT_PAUSE_CONTINUE;
    case NT51_SERVICE_CONTROL_INTERROGATE:
        return 0U;
    case NT51_SERVICE_CONTROL_SHUTDOWN:
        return NT51_SERVICE_ACCEPT_SHUTDOWN;
    case NT51_SERVICE_CONTROL_PARAMCHANGE:
        return NT51_SERVICE_ACCEPT_PARAMCHANGE;
    case NT51_SERVICE_CONTROL_NETBINDADD:
    case NT51_SERVICE_CONTROL_NETBINDREMOVE:
    case NT51_SERVICE_CONTROL_NETBINDENABLE:
    case NT51_SERVICE_CONTROL_NETBINDDISABLE:
        return NT51_SERVICE_ACCEPT_NETBINDCHANGE;
    case NT51_SERVICE_CONTROL_HARDWAREPROFILECHANGE:
        return NT51_SERVICE_ACCEPT_HARDWAREPROFILECHANGE;
    case NT51_SERVICE_CONTROL_POWEREVENT:
        return NT51_SERVICE_ACCEPT_POWEREVENT;
    case NT51_SERVICE_CONTROL_SESSIONCHANGE:
        return NT51_SERVICE_ACCEPT_SESSIONCHANGE;
    default:
        if (ctrl >= NT51_OEM_LOWER_LIMIT && ctrl <= NT51_OEM_UPPER_LIMIT) {
            return 0U;
        }
        return 0xFFFFFFFFU;
    }
}

/* Matches desiredAccess assignment in RControlService (server/control.cxx). */
WASM_EXPORT uint32_t sc_control_required_access(uint32_t ctrl) {
    switch (ctrl) {
    case NT51_SERVICE_CONTROL_STOP:
        return NT51_SERVICE_STOP;
    case NT51_SERVICE_CONTROL_PAUSE:
    case NT51_SERVICE_CONTROL_CONTINUE:
    case NT51_SERVICE_CONTROL_PARAMCHANGE:
    case NT51_SERVICE_CONTROL_NETBINDADD:
    case NT51_SERVICE_CONTROL_NETBINDREMOVE:
    case NT51_SERVICE_CONTROL_NETBINDENABLE:
    case NT51_SERVICE_CONTROL_NETBINDDISABLE:
        return NT51_SERVICE_PAUSE_CONTINUE;
    case NT51_SERVICE_CONTROL_INTERROGATE:
        return NT51_SERVICE_INTERROGATE;
    default:
        if (ctrl >= NT51_OEM_LOWER_LIMIT && ctrl <= NT51_OEM_UPPER_LIMIT) {
            return NT51_SERVICE_USER_DEFINED_CONTROL;
        }
        return 0U;
    }
}

/*
 * Valid SCM state transitions:
 *   STOPPED          -> START_PENDING
 *   START_PENDING    -> RUNNING, STOP_PENDING, STOPPED
 *   RUNNING          -> STOP_PENDING, PAUSE_PENDING, STOPPED
 *   PAUSE_PENDING    -> PAUSED, STOP_PENDING, STOPPED
 *   PAUSED           -> CONTINUE_PENDING, STOP_PENDING, STOPPED
 *   CONTINUE_PENDING -> RUNNING, STOP_PENDING, STOPPED
 *   STOP_PENDING     -> STOPPED
 * Self-transitions (same state, e.g. checkpoint updates) are valid.
 */
WASM_EXPORT uint32_t sc_is_valid_transition(uint32_t from_state, uint32_t to_state) {
    if (!sc_is_valid_state(from_state) || !sc_is_valid_state(to_state)) {
        return 0U;
    }
    if (from_state == to_state) {
        return 1U;
    }
    switch (from_state) {
    case NT51_SERVICE_STOPPED:
        return (to_state == NT51_SERVICE_START_PENDING) ? 1U : 0U;
    case NT51_SERVICE_START_PENDING:
        return (to_state == NT51_SERVICE_RUNNING ||
                to_state == NT51_SERVICE_STOP_PENDING ||
                to_state == NT51_SERVICE_STOPPED) ? 1U : 0U;
    case NT51_SERVICE_RUNNING:
        return (to_state == NT51_SERVICE_STOP_PENDING ||
                to_state == NT51_SERVICE_PAUSE_PENDING ||
                to_state == NT51_SERVICE_STOPPED) ? 1U : 0U;
    case NT51_SERVICE_PAUSE_PENDING:
        return (to_state == NT51_SERVICE_PAUSED ||
                to_state == NT51_SERVICE_STOP_PENDING ||
                to_state == NT51_SERVICE_STOPPED) ? 1U : 0U;
    case NT51_SERVICE_PAUSED:
        return (to_state == NT51_SERVICE_CONTINUE_PENDING ||
                to_state == NT51_SERVICE_STOP_PENDING ||
                to_state == NT51_SERVICE_STOPPED) ? 1U : 0U;
    case NT51_SERVICE_CONTINUE_PENDING:
        return (to_state == NT51_SERVICE_RUNNING ||
                to_state == NT51_SERVICE_STOP_PENDING ||
                to_state == NT51_SERVICE_STOPPED) ? 1U : 0U;
    case NT51_SERVICE_STOP_PENDING:
        return (to_state == NT51_SERVICE_STOPPED) ? 1U : 0U;
    default:
        return 0U;
    }
}

/*
 * Checks whether a service in current_state with controls_accepted bitmask
 * can receive ctrl. Returns Win32 error code matching RControlService
 * (base/screg/sc/server/control.cxx lines 422-473).
 */
WASM_EXPORT uint32_t sc_can_accept_control(uint32_t current_state, uint32_t controls_accepted, uint32_t ctrl) {
    uint32_t req_mask = sc_control_required_mask(ctrl);
    if (req_mask == 0xFFFFFFFFU) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    if (!sc_is_valid_state(current_state)) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    if (current_state == NT51_SERVICE_STOPPED) {
        return NT51_ERROR_SERVICE_NOT_ACTIVE;
    }
    if (current_state == NT51_SERVICE_STOP_PENDING) {
        return NT51_ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
    }
    if (current_state == NT51_SERVICE_START_PENDING) {
        if (ctrl == NT51_SERVICE_CONTROL_INTERROGATE) {
            return NT51_NO_ERROR;
        }
        if (ctrl != NT51_SERVICE_CONTROL_STOP) {
            return NT51_ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
        }
    }
    if ((controls_accepted & req_mask) != req_mask) {
        return NT51_ERROR_INVALID_SERVICE_CONTROL;
    }
    if (ctrl == NT51_SERVICE_CONTROL_PAUSE && current_state != NT51_SERVICE_RUNNING) {
        return NT51_ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
    }
    if (ctrl == NT51_SERVICE_CONTROL_CONTINUE && current_state != NT51_SERVICE_PAUSED) {
        return NT51_ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
    }
    return NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_next_state_for_control(uint32_t current_state, uint32_t ctrl) {
    if (!sc_is_valid_state(current_state)) {
        return 0U;
    }
    switch (ctrl) {
    case NT51_SERVICE_CONTROL_STOP:
    case NT51_SERVICE_CONTROL_SHUTDOWN:
        return NT51_SERVICE_STOP_PENDING;
    case NT51_SERVICE_CONTROL_PAUSE:
        return (current_state == NT51_SERVICE_RUNNING) ? NT51_SERVICE_PAUSE_PENDING : 0U;
    case NT51_SERVICE_CONTROL_CONTINUE:
        return (current_state == NT51_SERVICE_PAUSED) ? NT51_SERVICE_CONTINUE_PENDING : 0U;
    case NT51_SERVICE_CONTROL_INTERROGATE:
    case NT51_SERVICE_CONTROL_PARAMCHANGE:
    case NT51_SERVICE_CONTROL_NETBINDADD:
    case NT51_SERVICE_CONTROL_NETBINDREMOVE:
    case NT51_SERVICE_CONTROL_NETBINDENABLE:
    case NT51_SERVICE_CONTROL_NETBINDDISABLE:
    case NT51_SERVICE_CONTROL_HARDWAREPROFILECHANGE:
    case NT51_SERVICE_CONTROL_POWEREVENT:
    case NT51_SERVICE_CONTROL_SESSIONCHANGE:
        return current_state;
    default:
        if (ctrl >= NT51_OEM_LOWER_LIMIT && ctrl <= NT51_OEM_UPPER_LIMIT) {
            return current_state;
        }
        return 0U;
    }
}

WASM_EXPORT uint32_t sc_state_matches_enum_mask(uint32_t current_state, uint32_t enum_state_mask) {
    uint32_t is_active;
    if (!sc_is_valid_state(current_state)) {
        return 0U;
    }
    if ((enum_state_mask & NT51_SERVICE_STATE_ALL) == 0U ||
        (enum_state_mask & ~NT51_SERVICE_STATE_ALL) != 0U) {
        return 0U;
    }
    is_active = (current_state != NT51_SERVICE_STOPPED) ? 1U : 0U;
    if (is_active && (enum_state_mask & NT51_SERVICE_ACTIVE)) {
        return 1U;
    }
    if (!is_active && (enum_state_mask & NT51_SERVICE_INACTIVE)) {
        return 1U;
    }
    return 0U;
}

/* ---- Type, start-type, error-control validators (inc/valid.h) ---- */

WASM_EXPORT uint32_t sc_is_valid_service_type(uint32_t service_type) {
    uint32_t base = service_type & ~NT51_SERVICE_INTERACTIVE_PROCESS;
    if (base == NT51_SERVICE_WIN32_OWN_PROCESS || base == NT51_SERVICE_WIN32_SHARE_PROCESS) {
        return 1U;
    }
    if (service_type == NT51_SERVICE_KERNEL_DRIVER ||
        service_type == NT51_SERVICE_FILE_SYSTEM_DRIVER) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t sc_is_valid_status_type(uint32_t service_type) {
    uint32_t base = service_type & ~NT51_SERVICE_INTERACTIVE_PROCESS;
    if (base == NT51_SERVICE_WIN32_OWN_PROCESS ||
        base == NT51_SERVICE_WIN32_SHARE_PROCESS ||
        base == NT51_SERVICE_WIN32) {
        return 1U;
    }
    if (service_type == NT51_SERVICE_DRIVER) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t sc_is_valid_service_type_mask(uint32_t mask) {
    if ((mask & NT51_SERVICE_TYPE_ALL) == 0U || (mask & ~NT51_SERVICE_TYPE_ALL) != 0U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t sc_is_valid_enum_state_mask(uint32_t mask) {
    if ((mask & NT51_SERVICE_STATE_ALL) == 0U || (mask & ~NT51_SERVICE_STATE_ALL) != 0U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t sc_is_valid_start_type(uint32_t start_type) {
    return (start_type <= NT51_SERVICE_DISABLED) ? 1U : 0U;
}

WASM_EXPORT uint32_t sc_is_valid_error_control(uint32_t error_control) {
    return (error_control <= NT51_SERVICE_ERROR_CRITICAL) ? 1U : 0U;
}

WASM_EXPORT uint32_t sc_is_valid_action_type(uint32_t action_type) {
    return (action_type <= NT51_SC_ACTION_RUN_COMMAND) ? 1U : 0U;
}

WASM_EXPORT uint32_t sc_validate_config(uint32_t service_type, uint32_t start_type, uint32_t error_control) {
    if (!sc_is_valid_service_type(service_type)) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    if (!sc_is_valid_start_type(start_type)) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    if (!sc_is_valid_error_control(error_control)) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    /* BOOT_START and SYSTEM_START are only valid for drivers. */
    if ((service_type & NT51_SERVICE_WIN32) != 0U &&
        (start_type == NT51_SERVICE_BOOT_START || start_type == NT51_SERVICE_SYSTEM_START)) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    return NT51_NO_ERROR;
}

/* ---- SERVICE_FAILURE_ACTIONS / SC_ACTION encoder/decoder ---- */

WASM_EXPORT void sc_fa_reset(void) {
    uint32_t i;
    g_fa_reset_period = 0U;
    g_fa_count = 0U;
    for (i = 0U; i < NT51_SC_MAX_ACTIONS; i++) {
        g_fa_actions[i].type = 0U;
        g_fa_actions[i].delay_ms = 0U;
    }
}

WASM_EXPORT void sc_fa_set_reset_period(uint32_t seconds) {
    g_fa_reset_period = seconds;
}

WASM_EXPORT uint32_t sc_fa_get_reset_period(void) {
    return g_fa_reset_period;
}

WASM_EXPORT uint32_t sc_fa_add_action(uint32_t action_type, uint32_t delay_ms) {
    if (!sc_is_valid_action_type(action_type)) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    if (g_fa_count >= NT51_SC_MAX_ACTIONS) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    g_fa_actions[g_fa_count].type = action_type;
    g_fa_actions[g_fa_count].delay_ms = delay_ms;
    g_fa_count++;
    return NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_fa_get_count(void) {
    return g_fa_count;
}

WASM_EXPORT uint32_t sc_fa_get_action_type(uint32_t index) {
    if (index >= g_fa_count) {
        return 0xFFFFFFFFU;
    }
    return g_fa_actions[index].type;
}

WASM_EXPORT uint32_t sc_fa_get_action_delay(uint32_t index) {
    if (index >= g_fa_count) {
        return 0U;
    }
    return g_fa_actions[index].delay_ms;
}

/* Matches base/screg/sc/server/crash.cxx: 1-based FailNum, clamped to cActions. */
WASM_EXPORT uint32_t sc_fa_select_action_type(uint32_t fail_num) {
    uint32_t idx;
    if (g_fa_count == 0U || fail_num == 0U) {
        return NT51_SC_ACTION_NONE;
    }
    idx = (fail_num < g_fa_count) ? fail_num : g_fa_count;
    return g_fa_actions[idx - 1U].type;
}

WASM_EXPORT uint32_t sc_fa_select_action_delay(uint32_t fail_num) {
    uint32_t idx;
    if (g_fa_count == 0U || fail_num == 0U) {
        return 0U;
    }
    idx = (fail_num < g_fa_count) ? fail_num : g_fa_count;
    return g_fa_actions[idx - 1U].delay_ms;
}

/*
 * Encodes staging failure actions into g_sc_buf[out_offset..]:
 *   [0..3]  dwResetPeriod (LE uint32)
 *   [4..7]  cActions      (LE uint32)
 *   [8+i*8] SC_ACTION.Type (LE uint32), SC_ACTION.Delay (LE uint32)
 * Returns total bytes written, or 0 on overflow.
 */
WASM_EXPORT uint32_t sc_fa_encode(uint32_t out_offset) {
    uint32_t total = 8U + g_fa_count * 8U;
    uint32_t i;
    if (out_offset > NT51_SC_BUF_SIZE || total > NT51_SC_BUF_SIZE - out_offset) {
        return 0U;
    }
    sc_write_u32_le(out_offset, g_fa_reset_period);
    sc_write_u32_le(out_offset + 4U, g_fa_count);
    for (i = 0U; i < g_fa_count; i++) {
        uint32_t pos = out_offset + 8U + i * 8U;
        sc_write_u32_le(pos, g_fa_actions[i].type);
        sc_write_u32_le(pos + 4U, g_fa_actions[i].delay_ms);
    }
    return total;
}

/*
 * Decodes and validates a SERVICE_FAILURE_ACTIONS buffer from g_sc_buf.
 * Matches server/cfgapi2.cxx: non-empty action list is only valid for
 * SERVICE_WIN32 services (returns ERROR_CANNOT_DETECT_DRIVER_FAILURE).
 */
WASM_EXPORT uint32_t sc_fa_decode(uint32_t in_offset, uint32_t byte_len, uint32_t service_type) {
    uint32_t reset_period;
    uint32_t count;
    uint32_t need;
    uint32_t i;
    if (byte_len < 8U || in_offset > NT51_SC_BUF_SIZE || byte_len > NT51_SC_BUF_SIZE - in_offset) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    reset_period = sc_read_u32_le(in_offset);
    count = sc_read_u32_le(in_offset + 4U);
    if (count > NT51_SC_MAX_ACTIONS) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    need = 8U + count * 8U;
    if (byte_len < need) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    if (count != 0U && (service_type & NT51_SERVICE_WIN32) == 0U) {
        return NT51_ERROR_CANNOT_DETECT_DRIVER_FAILURE;
    }
    for (i = 0U; i < count; i++) {
        uint32_t pos = in_offset + 8U + i * 8U;
        uint32_t type = sc_read_u32_le(pos);
        if (!sc_is_valid_action_type(type)) {
            return NT51_ERROR_INVALID_PARAMETER;
        }
    }
    sc_fa_reset();
    g_fa_reset_period = reset_period;
    g_fa_count = count;
    for (i = 0U; i < count; i++) {
        uint32_t pos = in_offset + 8U + i * 8U;
        g_fa_actions[i].type = sc_read_u32_le(pos);
        g_fa_actions[i].delay_ms = sc_read_u32_le(pos + 4U);
    }
    return NT51_NO_ERROR;
}

/* ---- Service name validator & multi-sz dependency walker ---- */

/*
 * Validates a NUL-terminated service name at g_sc_buf[offset..].
 * Matches ScIsValidServiceName (base/screg/sc/lib/util.cxx):
 * rejects empty, length > 256, '/', '\\', and ASCII control chars (<0x20, 0x7F).
 */
WASM_EXPORT uint32_t sc_is_valid_service_name(uint32_t offset, uint32_t max_len) {
    uint32_t i = 0U;
    uint32_t limit;
    if (offset >= NT51_SC_BUF_SIZE) {
        return 0U;
    }
    limit = NT51_SC_BUF_SIZE - offset;
    if (max_len < limit) {
        limit = max_len;
    }
    if (limit == 0U || g_sc_buf[offset] == 0U) {
        return 0U;
    }
    while (i < limit && g_sc_buf[offset + i] != 0U) {
        uint8_t c = g_sc_buf[offset + i];
        if (i >= NT51_MAX_SERVICE_NAME_LENGTH) {
            return 0U;
        }
        if (c == (uint8_t)'/' || c == (uint8_t)'\\' || c < 0x20U || c == 0x7FU) {
            return 0U;
        }
        i++;
    }
    if (i == 0U || i >= limit || i > NT51_MAX_SERVICE_NAME_LENGTH) {
        return 0U;
    }
    return 1U;
}

/*
 * Validates an ASCII double-NUL terminated MULTI_SZ buffer.
 * Matches ScValidateMultiSZ (base/screg/sc/lib/valid.cxx).
 */
WASM_EXPORT uint32_t sc_validate_multi_sz_ascii(uint32_t offset, uint32_t byte_len) {
    if (byte_len < 2U || offset > NT51_SC_BUF_SIZE || byte_len > NT51_SC_BUF_SIZE - offset) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    if (g_sc_buf[offset + byte_len - 1U] != 0U || g_sc_buf[offset + byte_len - 2U] != 0U) {
        return NT51_ERROR_INVALID_PARAMETER;
    }
    return NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_multi_sz_count_ascii(uint32_t offset, uint32_t byte_len) {
    uint32_t pos = 0U;
    uint32_t count = 0U;
    if (sc_validate_multi_sz_ascii(offset, byte_len) != NT51_NO_ERROR) {
        return 0U;
    }
    while (pos < byte_len && g_sc_buf[offset + pos] != 0U) {
        count++;
        while (pos < byte_len && g_sc_buf[offset + pos] != 0U) {
            pos++;
        }
        pos++; /* skip entry NUL */
    }
    return count;
}

WASM_EXPORT uint32_t sc_multi_sz_entry_offset(uint32_t offset, uint32_t byte_len, uint32_t index) {
    uint32_t pos = 0U;
    uint32_t cur = 0U;
    if (sc_validate_multi_sz_ascii(offset, byte_len) != NT51_NO_ERROR) {
        return 0xFFFFFFFFU;
    }
    while (pos < byte_len && g_sc_buf[offset + pos] != 0U) {
        if (cur == index) {
            return offset + pos;
        }
        while (pos < byte_len && g_sc_buf[offset + pos] != 0U) {
            pos++;
        }
        pos++;
        cur++;
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t sc_multi_sz_entry_len(uint32_t offset, uint32_t byte_len, uint32_t index) {
    uint32_t start = sc_multi_sz_entry_offset(offset, byte_len, index);
    uint32_t len = 0U;
    uint32_t end = offset + byte_len;
    if (start == 0xFFFFFFFFU) {
        return 0U;
    }
    while (start + len < end && g_sc_buf[start + len] != 0U) {
        len++;
    }
    return len;
}

/* ---- Service registry slot table ---- */

WASM_EXPORT void sc_table_reset(void) {
    uint32_t i;
    for (i = 0U; i < NT51_SC_MAX_SERVICES; i++) {
        sc_zero_bytes((uint8_t *)&g_services[i], (uint32_t)sizeof(nt51_service_slot_t));
    }
    g_last_error = NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_table_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < NT51_SC_MAX_SERVICES; i++) {
        if ((g_services[i].flags & NT51_SC_FLAG_USED) != 0U) {
            count++;
        }
    }
    return count;
}

static int32_t sc_name_eq_ci(const uint8_t *a, uint32_t a_len, uint32_t buf_off) {
    uint32_t i;
    for (i = 0U; i < a_len; i++) {
        uint8_t b = g_sc_buf[buf_off + i];
        if (b == 0U || sc_to_upper_ascii(a[i]) != sc_to_upper_ascii(b)) {
            return 0;
        }
    }
    return (g_sc_buf[buf_off + a_len] == 0U) ? 1 : 0;
}

WASM_EXPORT uint32_t sc_find(uint32_t name_off) {
    uint32_t i;
    if (!sc_is_valid_service_name(name_off, NT51_MAX_SERVICE_NAME_LENGTH + 1U)) {
        g_last_error = NT51_ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFU;
    }
    for (i = 0U; i < NT51_SC_MAX_SERVICES; i++) {
        if ((g_services[i].flags & NT51_SC_FLAG_USED) != 0U &&
            sc_name_eq_ci(g_services[i].name, g_services[i].name_len, name_off)) {
            g_last_error = NT51_NO_ERROR;
            return i;
        }
    }
    g_last_error = NT51_ERROR_SERVICE_DOES_NOT_EXIST;
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t sc_register(
    uint32_t name_off,
    uint32_t service_type,
    uint32_t start_type,
    uint32_t error_control,
    uint32_t controls_accepted
) {
    uint32_t cfg_err;
    uint32_t i;
    uint32_t slot = 0xFFFFFFFFU;
    uint32_t len = 0U;

    if (!sc_is_valid_service_name(name_off, NT51_MAX_SERVICE_NAME_LENGTH + 1U)) {
        g_last_error = NT51_ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFU;
    }
    cfg_err = sc_validate_config(service_type, start_type, error_control);
    if (cfg_err != NT51_NO_ERROR) {
        g_last_error = cfg_err;
        return 0xFFFFFFFFU;
    }
    if (!sc_is_valid_controls_accepted(controls_accepted)) {
        g_last_error = NT51_ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFU;
    }
    for (i = 0U; i < NT51_SC_MAX_SERVICES; i++) {
        if ((g_services[i].flags & NT51_SC_FLAG_USED) != 0U) {
            if (sc_name_eq_ci(g_services[i].name, g_services[i].name_len, name_off)) {
                g_last_error = NT51_ERROR_SERVICE_EXISTS;
                return 0xFFFFFFFFU;
            }
        } else if (slot == 0xFFFFFFFFU) {
            slot = i;
        }
    }
    if (slot == 0xFFFFFFFFU) {
        g_last_error = NT51_ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFU;
    }

    sc_zero_bytes((uint8_t *)&g_services[slot], (uint32_t)sizeof(nt51_service_slot_t));
    while (g_sc_buf[name_off + len] != 0U && len < NT51_MAX_SERVICE_NAME_LENGTH) {
        g_services[slot].name[len] = g_sc_buf[name_off + len];
        len++;
    }
    g_services[slot].name[len] = 0U;
    g_services[slot].name_len = len;
    g_services[slot].flags = NT51_SC_FLAG_USED;
    g_services[slot].service_type = service_type;
    g_services[slot].current_state = NT51_SERVICE_STOPPED;
    g_services[slot].controls_accepted = controls_accepted;
    g_services[slot].start_type = start_type;
    g_services[slot].error_control = error_control;
    g_last_error = NT51_NO_ERROR;
    return slot;
}

static nt51_service_slot_t *sc_get_slot(uint32_t slot) {
    if (slot >= NT51_SC_MAX_SERVICES || (g_services[slot].flags & NT51_SC_FLAG_USED) == 0U) {
        g_last_error = NT51_ERROR_SERVICE_DOES_NOT_EXIST;
        return 0;
    }
    return &g_services[slot];
}

WASM_EXPORT uint32_t sc_delete(uint32_t slot) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    if (s == 0) {
        return g_last_error;
    }
    if ((s->flags & NT51_SC_FLAG_DELETED) != 0U) {
        g_last_error = NT51_ERROR_SERVICE_MARKED_FOR_DELETE;
        return g_last_error;
    }
    if (s->current_state == NT51_SERVICE_STOPPED) {
        sc_zero_bytes((uint8_t *)s, (uint32_t)sizeof(nt51_service_slot_t));
    } else {
        s->flags |= NT51_SC_FLAG_DELETED;
    }
    g_last_error = NT51_NO_ERROR;
    return NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_start(uint32_t slot, uint32_t pid) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    if (s == 0) {
        return g_last_error;
    }
    if ((s->flags & NT51_SC_FLAG_DELETED) != 0U) {
        g_last_error = NT51_ERROR_SERVICE_MARKED_FOR_DELETE;
        return g_last_error;
    }
    if (s->start_type == NT51_SERVICE_DISABLED) {
        g_last_error = NT51_ERROR_SERVICE_DISABLED;
        return g_last_error;
    }
    if (s->current_state != NT51_SERVICE_STOPPED) {
        g_last_error = NT51_ERROR_SERVICE_ALREADY_RUNNING;
        return g_last_error;
    }
    sc_record_transition(s, s->current_state, NT51_SERVICE_START_PENDING);
    s->current_state = NT51_SERVICE_START_PENDING;
    s->process_id = pid;
    s->check_point = 1U;
    g_last_error = NT51_NO_ERROR;
    return NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_set_status(
    uint32_t slot,
    uint32_t new_state,
    uint32_t controls_accepted,
    uint32_t win32_exit_code,
    uint32_t check_point,
    uint32_t wait_hint
) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    uint32_t prev;
    if (s == 0) {
        return g_last_error;
    }
    if (!sc_is_valid_controls_accepted(controls_accepted) ||
        !sc_is_valid_transition(s->current_state, new_state)) {
        g_last_error = NT51_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    prev = s->current_state;
    s->current_state = new_state;
    s->controls_accepted = controls_accepted;
    s->win32_exit_code = win32_exit_code;
    s->check_point = check_point;
    s->wait_hint = wait_hint;
    if (prev != new_state) {
        sc_record_transition(s, prev, new_state);
    }
    if (new_state == NT51_SERVICE_STOPPED) {
        s->process_id = 0U;
        if ((s->flags & NT51_SC_FLAG_DELETED) != 0U) {
            sc_zero_bytes((uint8_t *)s, (uint32_t)sizeof(nt51_service_slot_t));
        }
    }
    g_last_error = NT51_NO_ERROR;
    return NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_control(uint32_t slot, uint32_t ctrl) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    uint32_t err;
    uint32_t next_state;
    if (s == 0) {
        return g_last_error;
    }
    err = sc_can_accept_control(s->current_state, s->controls_accepted, ctrl);
    if (err != NT51_NO_ERROR) {
        g_last_error = err;
        return err;
    }
    next_state = sc_next_state_for_control(s->current_state, ctrl);
    if (next_state != 0U && next_state != s->current_state) {
        sc_record_transition(s, s->current_state, next_state);
        s->current_state = next_state;
        s->check_point = 1U;
    }
    g_last_error = NT51_NO_ERROR;
    return NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_stop(uint32_t slot) {
    return sc_control(slot, NT51_SERVICE_CONTROL_STOP);
}

WASM_EXPORT uint32_t sc_pause(uint32_t slot) {
    return sc_control(slot, NT51_SERVICE_CONTROL_PAUSE);
}

WASM_EXPORT uint32_t sc_continue(uint32_t slot) {
    return sc_control(slot, NT51_SERVICE_CONTROL_CONTINUE);
}

WASM_EXPORT uint32_t sc_query_state(uint32_t slot) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    return (s != 0) ? s->current_state : 0U;
}

WASM_EXPORT uint32_t sc_query_pid(uint32_t slot) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    return (s != 0) ? s->process_id : 0U;
}

WASM_EXPORT uint32_t sc_query_controls_accepted(uint32_t slot) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    return (s != 0) ? s->controls_accepted : 0U;
}

WASM_EXPORT uint32_t sc_query_type(uint32_t slot) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    return (s != 0) ? s->service_type : 0U;
}

WASM_EXPORT uint32_t sc_query_start_type(uint32_t slot) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    return (s != 0) ? s->start_type : 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t sc_query_error_control(uint32_t slot) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    return (s != 0) ? s->error_control : 0xFFFFFFFFU;
}

/* Writes 36-byte SERVICE_STATUS_PROCESS (9 x uint32 LE) to g_sc_buf[out_offset..]. */
WASM_EXPORT uint32_t sc_query_status_to_buf(uint32_t slot, uint32_t out_offset) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    if (s == 0) {
        return g_last_error;
    }
    if (out_offset > NT51_SC_BUF_SIZE || 36U > NT51_SC_BUF_SIZE - out_offset) {
        g_last_error = NT51_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    sc_write_u32_le(out_offset + 0U,  s->service_type);
    sc_write_u32_le(out_offset + 4U,  s->current_state);
    sc_write_u32_le(out_offset + 8U,  s->controls_accepted);
    sc_write_u32_le(out_offset + 12U, s->win32_exit_code);
    sc_write_u32_le(out_offset + 16U, s->service_specific_exit_code);
    sc_write_u32_le(out_offset + 20U, s->check_point);
    sc_write_u32_le(out_offset + 24U, s->wait_hint);
    sc_write_u32_le(out_offset + 28U, s->process_id);
    sc_write_u32_le(out_offset + 32U, s->service_flags);
    g_last_error = NT51_NO_ERROR;
    return NT51_NO_ERROR;
}

WASM_EXPORT uint32_t sc_history_count(uint32_t slot) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    return (s != 0) ? s->hist_count : 0U;
}

WASM_EXPORT uint32_t sc_history_get(uint32_t slot, uint32_t idx) {
    nt51_service_slot_t *s = sc_get_slot(slot);
    uint32_t pos;
    if (s == 0 || idx >= s->hist_count) {
        return 0U;
    }
    pos = (s->hist_head + idx) % NT51_SC_HISTORY_CAP;
    return s->hist[pos];
}
