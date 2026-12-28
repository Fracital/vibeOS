/*
 * NT 5.1 (Windows XP) Power Manager Core (base/ntos/po)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/ntpoapi.h: SYSTEM_POWER_STATE, DEVICE_POWER_STATE,
 *                               POWER_ACTION, POWER_STATE_TYPE,
 *                               POWER_ACTION_POLICY flags, PDCAP_* flags,
 *                               PO_THROTTLE_*, ES_* execution state flags,
 *                               SYSTEM_POWER_POLICY, ADMINISTRATOR_POWER_POLICY
 *   - public/ddk/inc/poclass.h: BATTERY_POWER_ON_LINE, BATTERY_DISCHARGING,
 *                               BATTERY_CHARGING, BATTERY_CRITICAL
 *   - public/sdk/inc/ntstatus.h: STATUS_SUCCESS, STATUS_INVALID_PARAMETER*,
 *                               STATUS_INSUFFICIENT_RESOURCES,
 *                               STATUS_NOT_FOUND, STATUS_SYSTEM_SHUTDOWN,
 *                               STATUS_INVALID_DEVICE_STATE
 *   - base/ntos/inc/io.h:       IRP_MN_WAIT_WAKE (0), IRP_MN_POWER_SEQUENCE (1),
 *                               IRP_MN_SET_POWER (2), IRP_MN_QUERY_POWER (3)
 *   - base/ntos/po/pop.h:       POP_SUBSTITUTION_POLICY, POPF_* PowerFlags,
 *                               PO_TRG_*, PO_NUM_POWER_LEVELS (4),
 *                               PO_MIN_IDLE_TIMEOUT (60),
 *                               PO_MIN_IDLE_SENSITIVITY (10),
 *                               PO_NO_FORCED_THROTTLE (100),
 *                               PO_NO_FAN_THROTTLE (100),
 *                               POP_DISK_SPINDOWN (0x10),
 *                               PO_IDLE_CONSERVATION/PERFORMANCE
 *   - base/ntos/po/pinfo.c:     PopVerifySystemPowerState,
 *                               PopVerifyPowerActionPolicy,
 *                               PopVerifySystemPowerPolicy (admin clamping,
 *                               idle/discharge/throttle sanitization)
 *   - base/ntos/po/paction.c:   PopCompareActions (WarmEject ordering)
 *   - base/ntos/po/idle.c:      PoRegisterDeviceForIdleDetection,
 *                               PopScanIdleList, busy reset
 *   - base/ntos/po/postate.c:   PoSetPowerState, PopLockGetDoDevicePowerState,
 *                               D0 transition notification counters
 *   - base/ntos/po/sys.c:       POP_SH_* system state handler phase machine
 *   - base/ntos/po/pbatt.c:     PopRecalculateCBTriggerLevels,
 *                               PopResetCBTriggers, battery AC/DC switching,
 *                               remaining percent and runtime estimation
 *   - base/ntos/po/poshtdwn.c:  PopInitShutdownList, PoRequestShutdownWait,
 *                               PoQueueShutdownWorkItem, graceful shutdown
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef uint64_t ULONGLONG;
typedef int32_t  NTSTATUS;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_INVALID_DEVICE_STATE   ((NTSTATUS)0xC0000184)
#define STATUS_NOT_FOUND              ((NTSTATUS)0xC0000225)
#define STATUS_SYSTEM_SHUTDOWN        ((NTSTATUS)0xC00002EB)
#define STATUS_INVALID_PARAMETER_1    ((NTSTATUS)0xC00000EF)
#define STATUS_INVALID_PARAMETER_2    ((NTSTATUS)0xC00000F0)

/* ---- Power enumerations (public/sdk/inc/ntpoapi.h) ---- */

#define PowerSystemUnspecified 0u
#define PowerSystemWorking     1u
#define PowerSystemSleeping1   2u
#define PowerSystemSleeping2   3u
#define PowerSystemSleeping3   4u
#define PowerSystemHibernate   5u
#define PowerSystemShutdown    6u
#define PowerSystemMaximum     7u

#define PowerDeviceUnspecified 0u
#define PowerDeviceD0          1u
#define PowerDeviceD1          2u
#define PowerDeviceD2          3u
#define PowerDeviceD3          4u
#define PowerDeviceMaximum     5u

#define PowerActionNone          0u
#define PowerActionReserved      1u
#define PowerActionSleep         2u
#define PowerActionHibernate     3u
#define PowerActionShutdown      4u
#define PowerActionShutdownReset 5u
#define PowerActionShutdownOff   6u
#define PowerActionWarmEject     7u
#define PowerActionMaximum       8u

#define SystemPowerState 0u
#define DevicePowerState 1u

/* ---- POP_SUBSTITUTION_POLICY (base/ntos/po/pop.h) ---- */

#define SubstituteLightenSleep                   0u
#define SubstituteLightestOverallDownwardBounded 1u
#define SubstituteDeepenSleep                    2u

/* ---- POWER_ACTION_POLICY->Flags (public/sdk/inc/ntpoapi.h) ---- */

#define POWER_ACTION_QUERY_ALLOWED  0x00000001u
#define POWER_ACTION_UI_ALLOWED     0x00000002u
#define POWER_ACTION_OVERRIDE_APPS  0x00000004u
#define POWER_ACTION_LIGHTEST_FIRST 0x10000000u
#define POWER_ACTION_LOCK_CONSOLE   0x20000000u
#define POWER_ACTION_DISABLE_WAKES  0x40000000u
#define POWER_ACTION_CRITICAL       0x80000000u

#define PO_VALID_ACTION_FLAGS ( \
    POWER_ACTION_QUERY_ALLOWED | \
    POWER_ACTION_UI_ALLOWED    | \
    POWER_ACTION_OVERRIDE_APPS | \
    POWER_ACTION_LOCK_CONSOLE  | \
    POWER_ACTION_DISABLE_WAKES | \
    POWER_ACTION_CRITICAL )

/* ---- PDCAP_* device capabilities (public/sdk/inc/ntpoapi.h) ---- */

#define PDCAP_D0_SUPPORTED           0x00000001u
#define PDCAP_D1_SUPPORTED           0x00000002u
#define PDCAP_D2_SUPPORTED           0x00000004u
#define PDCAP_D3_SUPPORTED           0x00000008u
#define PDCAP_WAKE_FROM_D0_SUPPORTED 0x00000010u
#define PDCAP_WAKE_FROM_D1_SUPPORTED 0x00000020u
#define PDCAP_WAKE_FROM_D2_SUPPORTED 0x00000040u
#define PDCAP_WAKE_FROM_D3_SUPPORTED 0x00000080u
#define PDCAP_WARM_EJECT_SUPPORTED   0x00000100u

/* ---- Execution state flags (public/sdk/inc/ntpoapi.h) ---- */

#define ES_SYSTEM_REQUIRED  0x00000001u
#define ES_DISPLAY_REQUIRED 0x00000002u
#define ES_USER_PRESENT     0x00000004u
#define ES_CONTINUOUS       0x80000000u

/* ---- System capability bitmask for PoSetSystemCapabilities ---- */

#define PO_CAP_S1               0x00000001u
#define PO_CAP_S2               0x00000002u
#define PO_CAP_S3               0x00000004u
#define PO_CAP_S4               0x00000008u
#define PO_CAP_S5               0x00000010u
#define PO_CAP_HIBER_FILE       0x00000020u
#define PO_CAP_PROC_THROTTLE    0x00000040u
#define PO_CAP_THERMAL_CONTROL  0x00000080u

/* ---- Throttling & policy constants (ntpoapi.h, pop.h) ---- */

#define PO_THROTTLE_NONE        0u
#define PO_THROTTLE_CONSTANT    1u
#define PO_THROTTLE_DEGRADE     2u
#define PO_THROTTLE_ADAPTIVE    3u
#define PO_THROTTLE_MAXIMUM     4u

#define PO_NUM_POWER_LEVELS     4u
#define PO_NO_FORCED_THROTTLE   100u
#define PO_NO_FAN_THROTTLE      100u
#define PO_MIN_IDLE_TIMEOUT     60u
#define PO_MIN_IDLE_SENSITIVITY 10u

/* ---- PowerFlags bit layout (base/ntos/po/pop.h) ---- */

#define POPF_SYSTEM_STATE       0x0000000Fu
#define POPF_DEVICE_STATE       0x000000F0u
#define POPF_SYSTEM_ACTIVE      0x00000100u
#define POPF_SYSTEM_PENDING     0x00000200u
#define POPF_DEVICE_ACTIVE      0x00000400u
#define POPF_DEVICE_PENDING     0x00000800u

/* ---- Device notifications (base/ntos/po/postate.c) ---- */

#define PO_NOTIFY_TRANSITIONING_FROM_D0 0x01u
#define PO_NOTIFY_D0                    0x02u

/* ---- Idle detection constants (base/ntos/po/pop.h, idle.c) ---- */

#define PO_IDLE_CONSERVATION    0u
#define PO_IDLE_PERFORMANCE     1u
#define POP_DISK_SPINDOWN       0x10u
#define FILE_DEVICE_DISK        0x00000007u
#define FILE_DEVICE_MASS_STORAGE 0x0000002Du

/* ---- Power IRP minor functions (base/ntos/inc/io.h) ---- */

#define IRP_MN_WAIT_WAKE        0x00u
#define IRP_MN_POWER_SEQUENCE   0x01u
#define IRP_MN_SET_POWER        0x02u
#define IRP_MN_QUERY_POWER      0x03u

/* ---- Power IRP lifecycle states ---- */

#define PO_IRP_FREE             0u
#define PO_IRP_QUEUED           1u
#define PO_IRP_ACTIVE           2u
#define PO_IRP_COMPLETED        3u

/* ---- System state handler phases (base/ntos/po/sys.c) ---- */

#define POP_SH_UNINITIALIZED         0u
#define POP_SH_COLLECTING_PROCESSORS 1u
#define POP_SH_SAVE_CONTEXT          2u
#define POP_SH_GET_STACKS            3u
#define POP_SH_DISABLE_INTERRUPTS    4u
#define POP_SH_INVOKE_HANDLER        5u
#define POP_SH_INVOKE_NOTIFY_HANDLER 6u
#define POP_SH_RESTORE_INTERRUPTS    7u
#define POP_SH_RESTORE_CONTEXT       8u
#define POP_SH_COMPLETE              9u

/* ---- Battery flags (public/ddk/inc/poclass.h) ---- */

#define BATTERY_POWER_ON_LINE   0x00000001u
#define BATTERY_DISCHARGING     0x00000002u
#define BATTERY_CHARGING        0x00000004u
#define BATTERY_CRITICAL        0x00000008u

/* ---- Battery trigger flags (base/ntos/po/pop.h) ---- */

#define PO_TRG_USER             0x01u
#define PO_TRG_SYSTEM           0x02u
#define PO_TRG_SYNC             0x20u
#define PO_TRG_SET              0x80u

/* ---- Static pool capacities ---- */

#define PO_MAX_DEVICES          64u
#define PO_MAX_IDLE_SLOTS       64u
#define PO_MAX_POWER_IRPS       64u
#define PO_MAX_SHUTDOWN_WAITERS 32u
#define PO_MAX_SHUTDOWN_WORK    32u
#define PO_SCRATCH_SIZE         512u

/* ---- Freestanding memory helpers ---- */

static void po_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static void po_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

/* ---- Structures ---- */

typedef struct _PO_ACTION_POLICY {
    ULONG Action;
    ULONG Flags;
    ULONG EventCode;
} PO_ACTION_POLICY;

typedef struct _PO_SYSTEM_POWER_LEVEL {
    ULONG Enable;
    ULONG BatteryLevel;
    PO_ACTION_POLICY PowerPolicy;
    ULONG MinSystemState;
} PO_SYSTEM_POWER_LEVEL;

typedef struct _PO_SYSTEM_POWER_POLICY {
    ULONG Revision;
    PO_ACTION_POLICY PowerButton;
    PO_ACTION_POLICY SleepButton;
    PO_ACTION_POLICY LidClose;
    ULONG LidOpenWake;
    PO_ACTION_POLICY Idle;
    ULONG IdleTimeout;
    ULONG IdleSensitivity;
    ULONG DynamicThrottle;
    ULONG MinSleep;
    ULONG MaxSleep;
    ULONG ReducedLatencySleep;
    ULONG DozeS4Timeout;
    ULONG BroadcastCapacityResolution;
    PO_SYSTEM_POWER_LEVEL DischargePolicy[PO_NUM_POWER_LEVELS];
    ULONG VideoTimeout;
    ULONG VideoDimDisplay;
    ULONG SpindownTimeout;
    ULONG OptimizeForPower;
    ULONG FanThrottleTolerance;
    ULONG ForcedThrottle;
    ULONG MinThrottle;
    PO_ACTION_POLICY OverThrottled;
} PO_SYSTEM_POWER_POLICY;

typedef struct _PO_ADMIN_POLICY {
    ULONG MinSleep;
    ULONG MaxSleep;
    ULONG MinVideoTimeout;
    ULONG MaxVideoTimeout;
    ULONG MinSpindownTimeout;
    ULONG MaxSpindownTimeout;
} PO_ADMIN_POLICY;

typedef struct _PO_DEVICE_ENTRY {
    BOOLEAN InUse;
    BYTE    Reserved[3];
    ULONG   DeviceId;
    ULONG   DeviceType;
    ULONG   Capabilities;
    ULONG   PowerFlags;
    ULONG   DeepestSystemWake;
    ULONG   DeviceStateMap[PowerSystemMaximum];
    ULONG   StateTransitions;
    ULONG   NotifyFromD0Count;
    ULONG   NotifyToD0Count;
} PO_DEVICE_ENTRY;

typedef struct _PO_IDLE_BLOCK {
    BOOLEAN InUse;
    BOOLEAN Triggered;
    BYTE    DeviceType;
    BYTE    Reserved;
    ULONG   DeviceId;
    ULONG   ConservationIdleTime;
    ULONG   PerformanceIdleTime;
    ULONG   TargetState;
    ULONG   IdleCount;
    ULONG   TripCount;
} PO_IDLE_BLOCK;

typedef struct _PO_IRP_ENTRY {
    BYTE     State;
    BYTE     MinorFunction;
    BYTE     Reserved[2];
    ULONG    DeviceId;
    ULONG    StateType;
    ULONG    TargetState;
    NTSTATUS Status;
} PO_IRP_ENTRY;

typedef struct _PO_BATTERY_TRIGGER {
    BYTE  Flags;
    BYTE  Reserved[3];
    ULONG Level;
} PO_BATTERY_TRIGGER;

typedef struct _PO_BATTERY_STATE {
    BOOLEAN Present;
    BYTE    Reserved[3];
    ULONG   PowerStateFlags;
    ULONG   FullChargedCapacity;
    ULONG   RemainingCapacity;
    LONG    Rate;
    ULONG   DefaultAlert1;
    ULONG   DefaultAlert2;
    ULONG   EstimatedSeconds;
    PO_BATTERY_TRIGGER Trigger[PO_NUM_POWER_LEVELS];
} PO_BATTERY_STATE;

/* ---- Global static state ---- */

static ULONG g_po_caps = 0u;
static PO_ADMIN_POLICY g_admin_policy;
static PO_SYSTEM_POWER_POLICY g_ac_policy;
static PO_SYSTEM_POWER_POLICY g_dc_policy;
static BOOLEAN g_active_is_ac = TRUE;
static ULONG g_execution_state = ES_CONTINUOUS;
static BYTE g_idle_mode = PO_IDLE_PERFORMANCE;

static PO_DEVICE_ENTRY g_devices[PO_MAX_DEVICES];
static PO_IDLE_BLOCK g_idle_slots[PO_MAX_IDLE_SLOTS];
static PO_IRP_ENTRY g_irps[PO_MAX_POWER_IRPS];
static PO_BATTERY_STATE g_battery;

static ULONG g_sys_handler_type = 0u;
static ULONG g_sys_handler_phase = POP_SH_UNINITIALIZED;
static ULONG g_sys_handler_aborts = 0u;

static BOOLEAN g_shutdown_list_available = FALSE;
static BOOLEAN g_shutdown_event_signaled = FALSE;
static ULONG g_shutdown_waiters[PO_MAX_SHUTDOWN_WAITERS];
static ULONG g_shutdown_waiter_count = 0u;
static ULONG g_shutdown_work[PO_MAX_SHUTDOWN_WORK];
static ULONG g_shutdown_work_count = 0u;

static BYTE g_scratch[PO_SCRATCH_SIZE];

/* ---- Internal helpers ---- */

static BOOLEAN po_cap_set(ULONG bit) {
    return (g_po_caps & bit) != 0u ? TRUE : FALSE;
}

static void po_init_default_policy(PO_SYSTEM_POWER_POLICY *p, BOOLEAN isAc) {
    ULONG i;
    po_zero(p, sizeof(*p));
    p->Revision = 1u;
    p->PowerButton.Action = PowerActionShutdownOff;
    p->PowerButton.Flags = POWER_ACTION_QUERY_ALLOWED | POWER_ACTION_UI_ALLOWED;
    p->SleepButton.Action = PowerActionSleep;
    p->SleepButton.Flags = POWER_ACTION_QUERY_ALLOWED | POWER_ACTION_UI_ALLOWED;
    p->LidClose.Action = PowerActionSleep;
    p->LidClose.Flags = POWER_ACTION_QUERY_ALLOWED | POWER_ACTION_UI_ALLOWED;
    p->LidOpenWake = PowerSystemSleeping3;
    p->Idle.Action = PowerActionNone;
    p->Idle.Flags = 0u;
    p->IdleTimeout = 0u;
    p->IdleSensitivity = 50u;
    p->DynamicThrottle = isAc ? PO_THROTTLE_NONE : PO_THROTTLE_ADAPTIVE;
    p->MinSleep = PowerSystemSleeping1;
    p->MaxSleep = PowerSystemSleeping3;
    p->ReducedLatencySleep = PowerSystemSleeping1;
    p->DozeS4Timeout = isAc ? 0u : 10800u;
    p->BroadcastCapacityResolution = 100u;
    for (i = 0u; i < PO_NUM_POWER_LEVELS; i++) {
        p->DischargePolicy[i].Enable = 0u;
        p->DischargePolicy[i].MinSystemState = PowerSystemWorking;
    }
    p->DischargePolicy[0].Enable = 1u;
    p->DischargePolicy[0].BatteryLevel = 3u;
    p->DischargePolicy[0].PowerPolicy.Action = PowerActionHibernate;
    p->DischargePolicy[0].PowerPolicy.Flags = POWER_ACTION_CRITICAL;
    p->DischargePolicy[0].MinSystemState = PowerSystemHibernate;
    p->DischargePolicy[1].Enable = 1u;
    p->DischargePolicy[1].BatteryLevel = 10u;
    p->DischargePolicy[1].PowerPolicy.Action = PowerActionNone;
    p->DischargePolicy[1].PowerPolicy.Flags = POWER_ACTION_UI_ALLOWED;
    p->DischargePolicy[1].MinSystemState = PowerSystemWorking;
    p->VideoTimeout = isAc ? 1200u : 300u;
    p->VideoDimDisplay = isAc ? 0u : 1u;
    p->SpindownTimeout = isAc ? 0u : 900u;
    p->OptimizeForPower = isAc ? 0u : 1u;
    p->FanThrottleTolerance = PO_NO_FAN_THROTTLE;
    p->ForcedThrottle = PO_NO_FORCED_THROTTLE;
    p->MinThrottle = 10u;
    p->OverThrottled.Action = PowerActionNone;
}

static PO_DEVICE_ENTRY *po_find_device(ULONG deviceId, BOOLEAN create) {
    ULONG i;
    PO_DEVICE_ENTRY *freeSlot = NULL;
    for (i = 0u; i < PO_MAX_DEVICES; i++) {
        if (g_devices[i].InUse) {
            if (g_devices[i].DeviceId == deviceId) {
                return &g_devices[i];
            }
        } else if (freeSlot == NULL) {
            freeSlot = &g_devices[i];
        }
    }
    if (create && freeSlot != NULL) {
        po_zero(freeSlot, sizeof(*freeSlot));
        freeSlot->InUse = TRUE;
        freeSlot->DeviceId = deviceId;
        freeSlot->PowerFlags = PowerSystemWorking | (PowerDeviceD0 << 4);
        return freeSlot;
    }
    return NULL;
}

static PO_SYSTEM_POWER_POLICY *po_active_policy(void) {
    return g_active_is_ac ? &g_ac_policy : &g_dc_policy;
}

static void po_recalculate_battery_triggers(BYTE alreadyBelowFlags) {
    PO_SYSTEM_POWER_POLICY *policy = po_active_policy();
    ULONG i;

    if (!g_battery.Present) {
        return;
    }

    for (i = 0u; i < PO_NUM_POWER_LEVELS; i++) {
        PO_SYSTEM_POWER_LEVEL *dpolicy = &policy->DischargePolicy[i];
        if ((g_battery.Trigger[i].Flags & PO_TRG_SET) == 0u && dpolicy->Enable != 0u) {
            ULONG level;
            g_battery.Trigger[i].Flags |= PO_TRG_SET;
            /* Matches pbatt.c:PopRecalculateCBTriggerLevels rounding formula. */
            level = (ULONG)(((ULONGLONG)g_battery.FullChargedCapacity * dpolicy->BatteryLevel) / 100u +
                            (ULONGLONG)g_battery.FullChargedCapacity / 200u);
            if (level < g_battery.DefaultAlert1) {
                level = g_battery.DefaultAlert1;
            }
            g_battery.Trigger[i].Level = level;
            if (g_battery.RemainingCapacity < level) {
                g_battery.Trigger[i].Flags |= alreadyBelowFlags;
            }
        }
    }
}

static NTSTATUS po_queue_irp_internal(
    ULONG deviceId,
    BYTE minorFunction,
    ULONG stateType,
    ULONG targetState,
    ULONG *outIrpId
) {
    ULONG i;
    PO_DEVICE_ENTRY *dev;

    if (minorFunction > IRP_MN_QUERY_POWER) {
        return STATUS_INVALID_PARAMETER;
    }
    if (stateType > DevicePowerState) {
        return STATUS_INVALID_PARAMETER;
    }
    if (stateType == SystemPowerState) {
        if (targetState < PowerSystemWorking || targetState > PowerSystemShutdown) {
            return STATUS_INVALID_PARAMETER;
        }
    } else {
        if (targetState < PowerDeviceD0 || targetState > PowerDeviceD3) {
            return STATUS_INVALID_PARAMETER;
        }
    }

    for (i = 0u; i < PO_MAX_POWER_IRPS; i++) {
        if (g_irps[i].State == PO_IRP_FREE || g_irps[i].State == PO_IRP_COMPLETED) {
            g_irps[i].State = PO_IRP_QUEUED;
            g_irps[i].MinorFunction = minorFunction;
            g_irps[i].DeviceId = deviceId;
            g_irps[i].StateType = stateType;
            g_irps[i].TargetState = targetState;
            g_irps[i].Status = STATUS_SUCCESS;

            dev = po_find_device(deviceId, TRUE);
            if (dev != NULL) {
                if (stateType == SystemPowerState) {
                    if ((dev->PowerFlags & POPF_SYSTEM_ACTIVE) != 0u) {
                        dev->PowerFlags |= POPF_SYSTEM_PENDING;
                    } else {
                        dev->PowerFlags |= POPF_SYSTEM_ACTIVE;
                        g_irps[i].State = PO_IRP_ACTIVE;
                    }
                } else {
                    if ((dev->PowerFlags & POPF_DEVICE_ACTIVE) != 0u) {
                        dev->PowerFlags |= POPF_DEVICE_PENDING;
                    } else {
                        dev->PowerFlags |= POPF_DEVICE_ACTIVE;
                        g_irps[i].State = PO_IRP_ACTIVE;
                    }
                }
            }

            if (outIrpId != NULL) {
                *outIrpId = i + 1u;
            }
            return STATUS_SUCCESS;
        }
    }

    return STATUS_INSUFFICIENT_RESOURCES;
}

/* =========================================================================
 * Public Wasm Exports
 * ========================================================================= */

WASM_EXPORT void PoResetState(void) {
    po_zero(g_devices, sizeof(g_devices));
    po_zero(g_idle_slots, sizeof(g_idle_slots));
    po_zero(g_irps, sizeof(g_irps));
    po_zero(&g_battery, sizeof(g_battery));
    po_zero(g_scratch, sizeof(g_scratch));

    g_po_caps = PO_CAP_S1 | PO_CAP_S3 | PO_CAP_S4 | PO_CAP_S5 |
                PO_CAP_HIBER_FILE | PO_CAP_PROC_THROTTLE | PO_CAP_THERMAL_CONTROL;

    g_admin_policy.MinSleep = PowerSystemSleeping1;
    g_admin_policy.MaxSleep = PowerSystemSleeping3;
    g_admin_policy.MinVideoTimeout = 0u;
    g_admin_policy.MaxVideoTimeout = 0xFFFFFFFFu;
    g_admin_policy.MinSpindownTimeout = 0u;
    g_admin_policy.MaxSpindownTimeout = 0xFFFFFFFFu;

    po_init_default_policy(&g_ac_policy, TRUE);
    po_init_default_policy(&g_dc_policy, FALSE);
    g_active_is_ac = TRUE;
    g_execution_state = ES_CONTINUOUS;
    g_idle_mode = PO_IDLE_PERFORMANCE;

    g_sys_handler_type = 0u;
    g_sys_handler_phase = POP_SH_UNINITIALIZED;
    g_sys_handler_aborts = 0u;

    g_shutdown_list_available = TRUE;
    g_shutdown_event_signaled = FALSE;
    po_zero(g_shutdown_waiters, sizeof(g_shutdown_waiters));
    g_shutdown_waiter_count = 0u;
    po_zero(g_shutdown_work, sizeof(g_shutdown_work));
    g_shutdown_work_count = 0u;
}

WASM_EXPORT ULONG PoGetScratchPtr(void) {
    return (ULONG)(uintptr_t)g_scratch;
}

WASM_EXPORT ULONG PoGetScratchSize(void) {
    return PO_SCRATCH_SIZE;
}

/* ---- 1. Capabilities & State Validation (pinfo.c, ntpoapi.h) ---- */

WASM_EXPORT void PoSetSystemCapabilities(ULONG capMask) {
    g_po_caps = capMask;
}

WASM_EXPORT ULONG PoGetSystemCapabilities(void) {
    return g_po_caps;
}

WASM_EXPORT BOOLEAN PoIsValidSystemPowerState(ULONG state) {
    return (state >= PowerSystemWorking && state <= PowerSystemShutdown) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN PoIsValidDevicePowerState(ULONG state) {
    return (state >= PowerDeviceD0 && state <= PowerDeviceD3) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN PoIsValidPowerAction(ULONG action) {
    return (action < PowerActionMaximum) ? TRUE : FALSE;
}

/*
 * Direct port of base/ntos/po/pinfo.c:PopVerifySystemPowerState.
 * Returns NTSTATUS instead of calling ExRaiseStatus.
 */
WASM_EXPORT NTSTATUS PopVerifySystemPowerState(ULONG *powerState, ULONG substitutionPolicy) {
    ULONG state;
    BOOLEAN hibernateAllowed;

    if (powerState == NULL) {
        return STATUS_INVALID_PARAMETER_1;
    }

    state = *powerState;
    if (state == PowerSystemUnspecified || state > PowerSystemShutdown) {
        return STATUS_INVALID_PARAMETER_1;
    }

    if (state == PowerSystemShutdown) {
        return STATUS_INVALID_PARAMETER_1;
    }

    if (state == PowerSystemWorking) {
        return STATUS_SUCCESS;
    }

    hibernateAllowed = TRUE;

    switch (substitutionPolicy) {
        case SubstituteLightestOverallDownwardBounded:
        case SubstituteLightenSleep:
            if (state == PowerSystemHibernate &&
                (!po_cap_set(PO_CAP_S4) || !po_cap_set(PO_CAP_HIBER_FILE))) {
                state = PowerSystemSleeping3;
            }
            if (state == PowerSystemSleeping3 && !po_cap_set(PO_CAP_S3)) {
                state = PowerSystemSleeping2;
            }
            if (state == PowerSystemSleeping2 && !po_cap_set(PO_CAP_S2)) {
                state = PowerSystemSleeping1;
            }
            if (state == PowerSystemSleeping1 && !po_cap_set(PO_CAP_S1)) {
                state = PowerSystemWorking;
            }

            if (state != PowerSystemWorking) {
                break;
            }

            if (substitutionPolicy != SubstituteLightestOverallDownwardBounded) {
                break;
            }

            state = state + 1u;
            hibernateAllowed = FALSE;
            /* fall through */

        case SubstituteDeepenSleep:
            if (state == PowerSystemSleeping1 && !po_cap_set(PO_CAP_S1)) {
                state = PowerSystemSleeping2;
            }
            if (state == PowerSystemSleeping2 && !po_cap_set(PO_CAP_S2)) {
                state = PowerSystemSleeping3;
            }
            if (state == PowerSystemSleeping3 && !po_cap_set(PO_CAP_S3)) {
                state = PowerSystemHibernate;
            }
            if (state == PowerSystemHibernate &&
                (!hibernateAllowed || !po_cap_set(PO_CAP_S4) || !po_cap_set(PO_CAP_HIBER_FILE))) {
                state = PowerSystemWorking;
            }
            break;

        default:
            return STATUS_INVALID_PARAMETER_2;
    }

    *powerState = state;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG PoVerifySystemPowerStateValue(ULONG state, ULONG substitutionPolicy) {
    ULONG tmp = state;
    if (PopVerifySystemPowerState(&tmp, substitutionPolicy) != STATUS_SUCCESS) {
        return 0xFFFFFFFFu;
    }
    return tmp;
}

/* ---- 2. Device Power Capabilities & Mapping (ntpoapi.h) ---- */

WASM_EXPORT NTSTATUS PoRegisterDeviceCapabilities(
    ULONG deviceId,
    ULONG deviceType,
    ULONG capFlags,
    ULONG deepestSystemWake,
    const ULONG *deviceStateMap
) {
    PO_DEVICE_ENTRY *dev;
    ULONG i;

    if (deviceStateMap == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (deepestSystemWake > PowerSystemShutdown) {
        return STATUS_INVALID_PARAMETER;
    }

    dev = po_find_device(deviceId, TRUE);
    if (dev == NULL) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    dev->DeviceType = deviceType;
    dev->Capabilities = capFlags;
    dev->DeepestSystemWake = deepestSystemWake;
    for (i = 0u; i < PowerSystemMaximum; i++) {
        dev->DeviceStateMap[i] = deviceStateMap[i];
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG PoLookupDevicePowerState(ULONG deviceId, ULONG systemState) {
    PO_DEVICE_ENTRY *dev;
    if (systemState >= PowerSystemMaximum) {
        return PowerDeviceUnspecified;
    }
    dev = po_find_device(deviceId, FALSE);
    if (dev == NULL) {
        return PowerDeviceUnspecified;
    }
    return dev->DeviceStateMap[systemState];
}

WASM_EXPORT NTSTATUS PoValidateDeviceCapabilities(ULONG deviceId) {
    PO_DEVICE_ENTRY *dev = po_find_device(deviceId, FALSE);
    ULONG s;

    if (dev == NULL) {
        return STATUS_NOT_FOUND;
    }

    for (s = PowerSystemWorking; s < PowerSystemMaximum; s++) {
        ULONG d = dev->DeviceStateMap[s];
        if (d == PowerDeviceUnspecified) {
            continue;
        }
        if (d < PowerDeviceD0 || d > PowerDeviceD3) {
            return STATUS_INVALID_PARAMETER;
        }
        if (dev->Capabilities != 0u) {
            ULONG requiredBit = 1u << (d - PowerDeviceD0);
            if ((dev->Capabilities & requiredBit) == 0u) {
                return STATUS_INVALID_DEVICE_STATE;
            }
        }
    }

    /* Working state S0 must map to D0 if specified. */
    if (dev->DeviceStateMap[PowerSystemWorking] != PowerDeviceUnspecified &&
        dev->DeviceStateMap[PowerSystemWorking] != PowerDeviceD0) {
        return STATUS_INVALID_DEVICE_STATE;
    }

    return STATUS_SUCCESS;
}

/* ---- 3. Power Action Comparison & Policy Verification (paction.c, pinfo.c) ---- */

/*
 * Direct port of base/ntos/po/paction.c:PopCompareActions.
 * WarmEject is inserted immediately before PowerActionSleep.
 */
WASM_EXPORT LONG PopCompareActions(ULONG futureAction, ULONG currentAction) {
    if (futureAction == PowerActionWarmEject) {
        futureAction = PowerActionSleep;
    } else if (futureAction >= PowerActionSleep) {
        futureAction++;
    }

    if (currentAction == PowerActionWarmEject) {
        currentAction = PowerActionSleep;
    } else if (currentAction >= PowerActionSleep) {
        currentAction++;
    }

    return (LONG)futureAction - (LONG)currentAction;
}

static NTSTATUS po_verify_action_policy(PO_ACTION_POLICY *policy, BOOLEAN *outDisabled) {
    ULONG lastAction;
    ULONG sleepCount = 0u;
    BOOLEAN hiberSupport = FALSE;
    BOOLEAN disabled = FALSE;

    if (policy == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    if ((policy->Flags & ~PO_VALID_ACTION_FLAGS) != 0u) {
        return STATUS_INVALID_PARAMETER;
    }

    if ((policy->Flags & POWER_ACTION_CRITICAL) != 0u) {
        policy->Flags &= ~(POWER_ACTION_QUERY_ALLOWED | POWER_ACTION_UI_ALLOWED);
        policy->Flags |= POWER_ACTION_OVERRIDE_APPS;
    }

    if (po_cap_set(PO_CAP_S1)) {
        sleepCount++;
    }
    if (po_cap_set(PO_CAP_S2)) {
        sleepCount++;
    }
    if (po_cap_set(PO_CAP_S3)) {
        sleepCount++;
    }
    if (po_cap_set(PO_CAP_S4) && po_cap_set(PO_CAP_HIBER_FILE)) {
        hiberSupport = TRUE;
    }

    do {
        lastAction = policy->Action;
        switch (policy->Action) {
            case PowerActionNone:
                break;

            case PowerActionReserved:
                policy->Action = PowerActionSleep;
                break;

            case PowerActionSleep:
                if (sleepCount < 1u) {
                    disabled = TRUE;
                    policy->Action = PowerActionNone;
                }
                break;

            case PowerActionHibernate:
                if (!hiberSupport) {
                    policy->Action = PowerActionSleep;
                }
                break;

            case PowerActionShutdown:
            case PowerActionShutdownReset:
            case PowerActionWarmEject:
                break;

            case PowerActionShutdownOff:
                if (!po_cap_set(PO_CAP_S5)) {
                    policy->Action = PowerActionShutdown;
                }
                break;

            default:
                return STATUS_INVALID_PARAMETER;
        }
    } while (lastAction != policy->Action);

    if (outDisabled != NULL) {
        *outDisabled = disabled;
    }
    return STATUS_SUCCESS;
}

/*
 * Packed result for JS wasm callers:
 *   bit 31: 1 on STATUS_INVALID_PARAMETER
 *   bit 16: 1 if action was demoted to disabled
 *   bits 0..15: verified POWER_ACTION
 */
WASM_EXPORT ULONG PoVerifyPowerActionPolicyPacked(ULONG action, ULONG flags) {
    PO_ACTION_POLICY pol;
    BOOLEAN disabled = FALSE;
    pol.Action = action;
    pol.Flags = flags;
    pol.EventCode = 0u;
    if (po_verify_action_policy(&pol, &disabled) != STATUS_SUCCESS) {
        return 0x80000000u;
    }
    return (disabled ? 0x00010000u : 0u) | (pol.Action & 0xFFFFu);
}

WASM_EXPORT NTSTATUS PoSetAdminPolicy(
    ULONG minSleep,
    ULONG maxSleep,
    ULONG minVideoTimeout,
    ULONG maxVideoTimeout,
    ULONG minSpindownTimeout,
    ULONG maxSpindownTimeout
) {
    if (minSleep > PowerSystemHibernate || maxSleep > PowerSystemHibernate) {
        return STATUS_INVALID_PARAMETER;
    }
    g_admin_policy.MinSleep = minSleep;
    g_admin_policy.MaxSleep = maxSleep;
    g_admin_policy.MinVideoTimeout = minVideoTimeout;
    g_admin_policy.MaxVideoTimeout = maxVideoTimeout;
    g_admin_policy.MinSpindownTimeout = minSpindownTimeout;
    g_admin_policy.MaxSpindownTimeout = maxSpindownTimeout;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS PoSetPowerPolicy(BYTE isAc, const PO_SYSTEM_POWER_POLICY *input) {
    PO_SYSTEM_POWER_POLICY pol;
    ULONG i;
    NTSTATUS st;

    if (input == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    po_copy(&pol, input, sizeof(pol));

    if (pol.MaxSleep > PowerSystemSleeping3) {
        pol.MaxSleep = PowerSystemSleeping3;
    }

    if (pol.MinSleep < g_admin_policy.MinSleep) {
        pol.MinSleep = g_admin_policy.MinSleep;
    }
    if (pol.MaxSleep > g_admin_policy.MaxSleep) {
        pol.MaxSleep = g_admin_policy.MaxSleep;
    }
    if (pol.VideoTimeout < g_admin_policy.MinVideoTimeout) {
        pol.VideoTimeout = g_admin_policy.MinVideoTimeout;
    }
    if (pol.VideoTimeout > g_admin_policy.MaxVideoTimeout) {
        pol.VideoTimeout = g_admin_policy.MaxVideoTimeout;
    }
    if (pol.SpindownTimeout < g_admin_policy.MinSpindownTimeout) {
        pol.SpindownTimeout = g_admin_policy.MinSpindownTimeout;
    }
    if (pol.SpindownTimeout > g_admin_policy.MaxSpindownTimeout) {
        pol.SpindownTimeout = g_admin_policy.MaxSpindownTimeout;
    }

    st = po_verify_action_policy(&pol.PowerButton, NULL);
    if (st != STATUS_SUCCESS) return st;
    st = po_verify_action_policy(&pol.SleepButton, NULL);
    if (st != STATUS_SUCCESS) return st;
    st = po_verify_action_policy(&pol.LidClose, NULL);
    if (st != STATUS_SUCCESS) return st;
    st = po_verify_action_policy(&pol.Idle, NULL);
    if (st != STATUS_SUCCESS) return st;

    st = PopVerifySystemPowerState(&pol.LidOpenWake, SubstituteLightestOverallDownwardBounded);
    if (st != STATUS_SUCCESS) return st;
    st = PopVerifySystemPowerState(&pol.MinSleep, SubstituteLightestOverallDownwardBounded);
    if (st != STATUS_SUCCESS) return st;
    st = PopVerifySystemPowerState(&pol.MaxSleep, SubstituteLightestOverallDownwardBounded);
    if (st != STATUS_SUCCESS) return st;
    st = PopVerifySystemPowerState(&pol.ReducedLatencySleep, SubstituteLightestOverallDownwardBounded);
    if (st != STATUS_SUCCESS) return st;

    for (i = 0u; i < PO_NUM_POWER_LEVELS; i++) {
        PO_SYSTEM_POWER_LEVEL *dp = &pol.DischargePolicy[i];
        if (dp->Enable != 0u) {
            st = po_verify_action_policy(&dp->PowerPolicy, NULL);
            if (st != STATUS_SUCCESS) return st;
            st = PopVerifySystemPowerState(&dp->MinSystemState, SubstituteLightestOverallDownwardBounded);
            if (st != STATUS_SUCCESS) return st;
            if (dp->PowerPolicy.Action == PowerActionSleep && dp->MinSystemState > PowerSystemSleeping3) {
                dp->MinSystemState = PowerSystemSleeping3;
                st = PopVerifySystemPowerState(&dp->MinSystemState, SubstituteLightestOverallDownwardBounded);
                if (st != STATUS_SUCCESS) return st;
            }
            if (dp->BatteryLevel > 100u) {
                dp->BatteryLevel = 100u;
            }
        }
    }

    st = po_verify_action_policy(&pol.OverThrottled, NULL);
    if (st != STATUS_SUCCESS) return st;

    if (!po_cap_set(PO_CAP_PROC_THROTTLE)) {
        pol.OptimizeForPower = 0u;
        pol.FanThrottleTolerance = PO_NO_FAN_THROTTLE;
        pol.ForcedThrottle = PO_NO_FORCED_THROTTLE;
    }
    if (!po_cap_set(PO_CAP_THERMAL_CONTROL)) {
        pol.FanThrottleTolerance = PO_NO_FAN_THROTTLE;
    }

    if (pol.BroadcastCapacityResolution == 0u) {
        pol.BroadcastCapacityResolution = 100u;
    }

    if (pol.Idle.Action == PowerActionHibernate && !po_cap_set(PO_CAP_S5)) {
        pol.Idle.Action = PowerActionNone;
    }
    if (pol.Idle.Action == PowerActionNone) {
        pol.IdleTimeout = 0u;
    }
    if (pol.IdleTimeout != 0u && pol.IdleTimeout < PO_MIN_IDLE_TIMEOUT) {
        pol.IdleTimeout = PO_MIN_IDLE_TIMEOUT;
    }
    if (pol.IdleSensitivity > 100u - PO_MIN_IDLE_SENSITIVITY) {
        pol.IdleSensitivity = 100u - PO_MIN_IDLE_SENSITIVITY;
    }
    if (pol.IdleTimeout > 0u && pol.IdleSensitivity == 0u) {
        pol.IdleSensitivity = 100u - PO_MIN_IDLE_SENSITIVITY;
    }

    if (isAc != 0u) {
        po_copy(&g_ac_policy, &pol, sizeof(pol));
    } else {
        po_copy(&g_dc_policy, &pol, sizeof(pol));
    }
    po_recalculate_battery_triggers(PO_TRG_SYSTEM);
    return STATUS_SUCCESS;
}

WASM_EXPORT BOOLEAN PoSelectActivePolicy(BYTE acOnLine) {
    BOOLEAN target = (acOnLine != 0u) ? TRUE : FALSE;
    if (target != g_active_is_ac) {
        g_active_is_ac = target;
        po_recalculate_battery_triggers(PO_TRG_SYSTEM);
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOLEAN PoGetActivePolicyIsAc(void) {
    return g_active_is_ac;
}

WASM_EXPORT ULONG PoGetActivePolicyField(ULONG fieldId) {
    PO_SYSTEM_POWER_POLICY *p = po_active_policy();
    switch (fieldId) {
        case 0u: return p->MinSleep;
        case 1u: return p->MaxSleep;
        case 2u: return p->Idle.Action;
        case 3u: return p->IdleTimeout;
        case 4u: return p->IdleSensitivity;
        case 5u: return p->DynamicThrottle;
        case 6u: return p->VideoTimeout;
        case 7u: return p->SpindownTimeout;
        case 8u: return p->BroadcastCapacityResolution;
        case 9u: return p->FanThrottleTolerance;
        case 10u: return p->ForcedThrottle;
        case 11u: return p->OptimizeForPower;
        case 12u: return p->PowerButton.Action;
        case 13u: return p->LidOpenWake;
        default: return 0xFFFFFFFFu;
    }
}

WASM_EXPORT ULONG PoSetThreadExecutionState(ULONG esFlags) {
    ULONG prev = g_execution_state;
    if ((esFlags & ES_CONTINUOUS) != 0u) {
        g_execution_state = esFlags;
    } else {
        g_execution_state = (prev | esFlags);
    }
    return prev;
}

WASM_EXPORT ULONG PoGetThreadExecutionState(void) {
    return g_execution_state;
}

/* ---- 4. Idle Detection State Machine (idle.c) ---- */

WASM_EXPORT void PoSetIdleDetectionMode(BYTE mode) {
    g_idle_mode = (mode != 0u) ? PO_IDLE_PERFORMANCE : PO_IDLE_CONSERVATION;
}

WASM_EXPORT ULONG PoRegisterDeviceForIdleDetection(
    ULONG deviceId,
    ULONG conservationIdleTime,
    ULONG performanceIdleTime,
    ULONG targetState
) {
    ULONG i;
    PO_IDLE_BLOCK *freeSlot = NULL;
    BYTE devTypeFlag = 0u;

    /* Turning idle detection off for this device. */
    if (conservationIdleTime == 0u && performanceIdleTime == 0u) {
        for (i = 0u; i < PO_MAX_IDLE_SLOTS; i++) {
            if (g_idle_slots[i].InUse && g_idle_slots[i].DeviceId == deviceId) {
                po_zero(&g_idle_slots[i], sizeof(g_idle_slots[i]));
                break;
            }
        }
        return 0u;
    }

    if (conservationIdleTime == 0xFFFFFFFFu && performanceIdleTime == 0xFFFFFFFFu) {
        PO_DEVICE_ENTRY *dev = po_find_device(deviceId, FALSE);
        if (dev == NULL ||
            (dev->DeviceType != FILE_DEVICE_DISK && dev->DeviceType != FILE_DEVICE_MASS_STORAGE)) {
            return 0u;
        }
        devTypeFlag = POP_DISK_SPINDOWN;
    }

    for (i = 0u; i < PO_MAX_IDLE_SLOTS; i++) {
        if (g_idle_slots[i].InUse && g_idle_slots[i].DeviceId == deviceId) {
            g_idle_slots[i].ConservationIdleTime = conservationIdleTime;
            g_idle_slots[i].PerformanceIdleTime = performanceIdleTime;
            g_idle_slots[i].TargetState = targetState;
            g_idle_slots[i].IdleCount = 0u;
            g_idle_slots[i].Triggered = FALSE;
            g_idle_slots[i].DeviceType = devTypeFlag;
            return i + 1u;
        }
        if (!g_idle_slots[i].InUse && freeSlot == NULL) {
            freeSlot = &g_idle_slots[i];
        }
    }

    if (freeSlot == NULL) {
        return 0u;
    }

    po_zero(freeSlot, sizeof(*freeSlot));
    freeSlot->InUse = TRUE;
    freeSlot->DeviceId = deviceId;
    freeSlot->DeviceType = devTypeFlag;
    freeSlot->ConservationIdleTime = conservationIdleTime;
    freeSlot->PerformanceIdleTime = performanceIdleTime;
    freeSlot->TargetState = targetState;
    freeSlot->IdleCount = 0u;
    freeSlot->Triggered = FALSE;
    return (ULONG)(freeSlot - g_idle_slots) + 1u;
}

WASM_EXPORT BOOLEAN PoSetDeviceBusy(ULONG slotHandle) {
    if (slotHandle == 0u || slotHandle > PO_MAX_IDLE_SLOTS) {
        return FALSE;
    }
    if (!g_idle_slots[slotHandle - 1u].InUse) {
        return FALSE;
    }
    g_idle_slots[slotHandle - 1u].IdleCount = 0u;
    g_idle_slots[slotHandle - 1u].Triggered = FALSE;
    return TRUE;
}

WASM_EXPORT ULONG PoScanIdleListTick(void) {
    ULONG i;
    ULONG tripped = 0u;
    PO_SYSTEM_POWER_POLICY *policy = po_active_policy();

    for (i = 0u; i < PO_MAX_IDLE_SLOTS; i++) {
        PO_IDLE_BLOCK *blk = &g_idle_slots[i];
        ULONG idleLimit = 0u;
        ULONG newCount;

        if (!blk->InUse) {
            continue;
        }

        blk->IdleCount++;
        newCount = blk->IdleCount;

        if (blk->DeviceType == 0u) {
            idleLimit = (g_idle_mode == PO_IDLE_CONSERVATION)
                ? blk->ConservationIdleTime
                : blk->PerformanceIdleTime;
        } else if (blk->DeviceType == POP_DISK_SPINDOWN) {
            idleLimit = policy->SpindownTimeout;
        }

        if (idleLimit > 0u && newCount == idleLimit) {
            blk->Triggered = TRUE;
            blk->TripCount++;
            tripped++;
            (void)po_queue_irp_internal(
                blk->DeviceId,
                IRP_MN_SET_POWER,
                DevicePowerState,
                blk->TargetState,
                NULL
            );
        }
    }

    return tripped;
}

WASM_EXPORT ULONG PoGetIdleCount(ULONG slotHandle) {
    if (slotHandle == 0u || slotHandle > PO_MAX_IDLE_SLOTS || !g_idle_slots[slotHandle - 1u].InUse) {
        return 0xFFFFFFFFu;
    }
    return g_idle_slots[slotHandle - 1u].IdleCount;
}

WASM_EXPORT ULONG PoGetIdleTripCount(ULONG slotHandle) {
    if (slotHandle == 0u || slotHandle > PO_MAX_IDLE_SLOTS || !g_idle_slots[slotHandle - 1u].InUse) {
        return 0xFFFFFFFFu;
    }
    return g_idle_slots[slotHandle - 1u].TripCount;
}

WASM_EXPORT BOOLEAN PoIsIdleTriggered(ULONG slotHandle) {
    if (slotHandle == 0u || slotHandle > PO_MAX_IDLE_SLOTS || !g_idle_slots[slotHandle - 1u].InUse) {
        return FALSE;
    }
    return g_idle_slots[slotHandle - 1u].Triggered;
}

/* ---- 5. Power State Tracking & Power IRP Machine (postate.c, sys.c) ---- */

WASM_EXPORT ULONG PoSetPowerState(ULONG deviceId, ULONG type, ULONG newState) {
    PO_DEVICE_ENTRY *dev = po_find_device(deviceId, TRUE);
    ULONG oldState = 0u;
    BYTE notifyMask = 0u;

    if (dev == NULL) {
        return 0u;
    }

    if (type == SystemPowerState) {
        oldState = dev->PowerFlags & POPF_SYSTEM_STATE;
        if (oldState != (newState & POPF_SYSTEM_STATE)) {
            dev->PowerFlags = (dev->PowerFlags & ~POPF_SYSTEM_STATE) | (newState & POPF_SYSTEM_STATE);
            dev->StateTransitions++;
        }
    } else if (type == DevicePowerState) {
        oldState = (dev->PowerFlags & POPF_DEVICE_STATE) >> 4;
        if (oldState != (newState & 0x0Fu)) {
            if (oldState == PowerDeviceD0) {
                notifyMask = PO_NOTIFY_TRANSITIONING_FROM_D0;
            } else if (newState == PowerDeviceD0) {
                notifyMask = PO_NOTIFY_D0;
            }
            dev->PowerFlags = (dev->PowerFlags & ~POPF_DEVICE_STATE) | ((newState << 4) & POPF_DEVICE_STATE);
            dev->StateTransitions++;
            if ((notifyMask & PO_NOTIFY_TRANSITIONING_FROM_D0) != 0u) {
                dev->NotifyFromD0Count++;
            }
            if ((notifyMask & PO_NOTIFY_D0) != 0u) {
                dev->NotifyToD0Count++;
            }
        }
    }

    return oldState;
}

WASM_EXPORT ULONG PoGetPowerState(ULONG deviceId, ULONG type) {
    PO_DEVICE_ENTRY *dev = po_find_device(deviceId, FALSE);
    if (dev == NULL) {
        return 0u;
    }
    if (type == SystemPowerState) {
        return dev->PowerFlags & POPF_SYSTEM_STATE;
    }
    if (type == DevicePowerState) {
        return (dev->PowerFlags & POPF_DEVICE_STATE) >> 4;
    }
    return 0u;
}

WASM_EXPORT ULONG PoGetDevicePowerFlags(ULONG deviceId) {
    PO_DEVICE_ENTRY *dev = po_find_device(deviceId, FALSE);
    return (dev != NULL) ? dev->PowerFlags : 0u;
}

WASM_EXPORT ULONG PoGetDeviceNotifyCount(ULONG deviceId, BYTE notifyKind) {
    PO_DEVICE_ENTRY *dev = po_find_device(deviceId, FALSE);
    if (dev == NULL) {
        return 0u;
    }
    if (notifyKind == PO_NOTIFY_TRANSITIONING_FROM_D0) {
        return dev->NotifyFromD0Count;
    }
    if (notifyKind == PO_NOTIFY_D0) {
        return dev->NotifyToD0Count;
    }
    return dev->StateTransitions;
}

WASM_EXPORT ULONG PoRequestPowerIrp(
    ULONG deviceId,
    BYTE minorFunction,
    ULONG stateType,
    ULONG targetState
) {
    ULONG irpId = 0u;
    if (po_queue_irp_internal(deviceId, minorFunction, stateType, targetState, &irpId) != STATUS_SUCCESS) {
        return 0u;
    }
    return irpId;
}

WASM_EXPORT NTSTATUS PoCompletePowerIrp(ULONG irpId, NTSTATUS status) {
    PO_IRP_ENTRY *irp;
    PO_DEVICE_ENTRY *dev;
    ULONG i;

    if (irpId == 0u || irpId > PO_MAX_POWER_IRPS) {
        return STATUS_INVALID_PARAMETER;
    }
    irp = &g_irps[irpId - 1u];
    if (irp->State != PO_IRP_ACTIVE && irp->State != PO_IRP_QUEUED) {
        return STATUS_INVALID_DEVICE_STATE;
    }

    irp->Status = status;
    irp->State = PO_IRP_COMPLETED;

    if (status == STATUS_SUCCESS && irp->MinorFunction == IRP_MN_SET_POWER) {
        (void)PoSetPowerState(irp->DeviceId, irp->StateType, irp->TargetState);
    }

    dev = po_find_device(irp->DeviceId, FALSE);
    if (dev != NULL) {
        BOOLEAN promoted = FALSE;
        for (i = 0u; i < PO_MAX_POWER_IRPS; i++) {
            if (g_irps[i].State == PO_IRP_QUEUED &&
                g_irps[i].DeviceId == irp->DeviceId &&
                g_irps[i].StateType == irp->StateType) {
                g_irps[i].State = PO_IRP_ACTIVE;
                promoted = TRUE;
                break;
            }
        }
        if (irp->StateType == SystemPowerState) {
            if (promoted) {
                dev->PowerFlags |= POPF_SYSTEM_ACTIVE;
                dev->PowerFlags &= ~POPF_SYSTEM_PENDING;
            } else {
                dev->PowerFlags &= ~(POPF_SYSTEM_ACTIVE | POPF_SYSTEM_PENDING);
            }
        } else {
            if (promoted) {
                dev->PowerFlags |= POPF_DEVICE_ACTIVE;
                dev->PowerFlags &= ~POPF_DEVICE_PENDING;
            } else {
                dev->PowerFlags &= ~(POPF_DEVICE_ACTIVE | POPF_DEVICE_PENDING);
            }
        }
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG PoGetPowerIrpState(ULONG irpId) {
    if (irpId == 0u || irpId > PO_MAX_POWER_IRPS) {
        return 0xFFFFFFFFu;
    }
    return g_irps[irpId - 1u].State;
}

WASM_EXPORT ULONG PoGetActivePowerIrpCount(void) {
    ULONG i;
    ULONG count = 0u;
    for (i = 0u; i < PO_MAX_POWER_IRPS; i++) {
        if (g_irps[i].State == PO_IRP_QUEUED || g_irps[i].State == PO_IRP_ACTIVE) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT ULONG PoSysHandlerBegin(ULONG handlerType) {
    if (g_sys_handler_phase != POP_SH_UNINITIALIZED && g_sys_handler_phase != POP_SH_COMPLETE) {
        return POP_SH_UNINITIALIZED;
    }
    g_sys_handler_type = handlerType;
    g_sys_handler_phase = POP_SH_COLLECTING_PROCESSORS;
    return g_sys_handler_phase;
}

WASM_EXPORT ULONG PoSysHandlerAdvance(void) {
    if (g_sys_handler_phase == POP_SH_UNINITIALIZED) {
        return POP_SH_UNINITIALIZED;
    }
    if (g_sys_handler_phase < POP_SH_COMPLETE) {
        g_sys_handler_phase++;
    }
    return g_sys_handler_phase;
}

WASM_EXPORT ULONG PoSysHandlerGetPhase(void) {
    return g_sys_handler_phase;
}

WASM_EXPORT ULONG PoSysHandlerGetType(void) {
    return g_sys_handler_type;
}

WASM_EXPORT void PoSysHandlerAbort(void) {
    if (g_sys_handler_phase != POP_SH_UNINITIALIZED && g_sys_handler_phase != POP_SH_COMPLETE) {
        g_sys_handler_aborts++;
        g_sys_handler_phase = POP_SH_UNINITIALIZED;
    }
}

WASM_EXPORT ULONG PoSysHandlerGetAbortCount(void) {
    return g_sys_handler_aborts;
}

/* ---- 6. Battery Estimation & Trigger Levels (pbatt.c) ---- */

WASM_EXPORT BOOLEAN PoUpdateBatteryStatus(
    ULONG powerStateFlags,
    ULONG fullChargedCapacity,
    ULONG remainingCapacity,
    LONG rate,
    ULONG defaultAlert1,
    ULONG defaultAlert2
) {
    BOOLEAN acOnLine = (powerStateFlags & BATTERY_POWER_ON_LINE) != 0u ? TRUE : FALSE;
    BOOLEAN policyChanged;

    g_battery.Present = (fullChargedCapacity > 0u) ? TRUE : FALSE;
    g_battery.PowerStateFlags = powerStateFlags;
    g_battery.FullChargedCapacity = fullChargedCapacity;
    g_battery.RemainingCapacity = remainingCapacity;
    g_battery.Rate = rate;
    g_battery.DefaultAlert1 = defaultAlert1;
    g_battery.DefaultAlert2 = defaultAlert2;

    if ((powerStateFlags & BATTERY_DISCHARGING) != 0u && rate < 0) {
        ULONG drainRate = (ULONG)(-rate);
        g_battery.EstimatedSeconds = (ULONG)(((ULONGLONG)remainingCapacity * 3600u) / drainRate);
    } else {
        g_battery.EstimatedSeconds = 0xFFFFFFFFu;
    }

    if (g_battery.Present && remainingCapacity <= defaultAlert1 &&
        (powerStateFlags & BATTERY_POWER_ON_LINE) == 0u) {
        g_battery.PowerStateFlags |= BATTERY_CRITICAL;
    }

    policyChanged = PoSelectActivePolicy(acOnLine);
    po_recalculate_battery_triggers(PO_TRG_SYSTEM);
    return policyChanged;
}

WASM_EXPORT ULONG PoGetBatteryPercent(void) {
    ULONG pct;
    if (!g_battery.Present || g_battery.FullChargedCapacity == 0u) {
        return 0xFFFFFFFFu;
    }
    pct = (ULONG)(((ULONGLONG)g_battery.RemainingCapacity * 100u) / g_battery.FullChargedCapacity);
    return (pct > 100u) ? 100u : pct;
}

WASM_EXPORT ULONG PoGetBatteryEstimatedSeconds(void) {
    return g_battery.EstimatedSeconds;
}

WASM_EXPORT ULONG PoGetBatteryFlags(void) {
    return g_battery.PowerStateFlags;
}

WASM_EXPORT ULONG PoGetBatteryTriggerLevel(ULONG index) {
    if (index >= PO_NUM_POWER_LEVELS) {
        return 0u;
    }
    return g_battery.Trigger[index].Level;
}

WASM_EXPORT ULONG PoGetBatteryTriggerFlags(ULONG index) {
    if (index >= PO_NUM_POWER_LEVELS) {
        return 0u;
    }
    return g_battery.Trigger[index].Flags;
}

WASM_EXPORT void PoResetBatteryTriggers(BYTE clearMask) {
    ULONG i;
    BYTE inv = (BYTE)(~clearMask);
    for (i = 0u; i < PO_NUM_POWER_LEVELS; i++) {
        g_battery.Trigger[i].Flags &= inv;
    }
}

/* ---- 7. Shutdown Coordination (poshtdwn.c) ---- */

WASM_EXPORT NTSTATUS PoInitShutdownList(void) {
    g_shutdown_event_signaled = FALSE;
    g_shutdown_waiter_count = 0u;
    g_shutdown_work_count = 0u;
    g_shutdown_list_available = TRUE;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS PoRequestShutdownWait(ULONG threadId) {
    if (!g_shutdown_list_available) {
        return STATUS_UNSUCCESSFUL;
    }
    if (g_shutdown_waiter_count >= PO_MAX_SHUTDOWN_WAITERS) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    g_shutdown_waiters[g_shutdown_waiter_count++] = threadId;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS PoQueueShutdownWorkItem(ULONG workItemId) {
    if (!g_shutdown_list_available) {
        return STATUS_SYSTEM_SHUTDOWN;
    }
    if (g_shutdown_work_count >= PO_MAX_SHUTDOWN_WORK) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    g_shutdown_work[g_shutdown_work_count++] = workItemId;
    return STATUS_SUCCESS;
}

WASM_EXPORT ULONG PoBeginGracefulShutdown(void) {
    ULONG total = g_shutdown_waiter_count + g_shutdown_work_count;
    g_shutdown_list_available = FALSE;
    g_shutdown_event_signaled = TRUE;
    return total;
}

WASM_EXPORT BOOLEAN PoIsShutdownEventSignaled(void) {
    return g_shutdown_event_signaled;
}

WASM_EXPORT ULONG PoGetShutdownWaiterCount(void) {
    return g_shutdown_waiter_count;
}

WASM_EXPORT ULONG PoGetShutdownWorkItemCount(void) {
    return g_shutdown_work_count;
}
