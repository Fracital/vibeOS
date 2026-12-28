/*
 * Modern Windows (Vista / Win7 / Win8.1 / Win10 / Win11) powrprof.dll core
 * routines ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK contracts:
 *       powrprof.h     (PowerGetActiveScheme, PowerSetActiveScheme,
 *                       PowerDuplicateScheme, PowerDeleteScheme,
 *                       PowerEnumerate, PowerReadACValueIndex,
 *                       PowerWriteACValueIndex, PowerReadDCValueIndex,
 *                       PowerWriteDCValueIndex, PowerReadACValue,
 *                       PowerReadDCValue, PowerReadACDefaultIndex,
 *                       PowerReadDCDefaultIndex, PowerWriteACDefaultIndex,
 *                       PowerWriteDCDefaultIndex, PowerRestoreACDefaultIndex,
 *                       PowerRestoreDCDefaultIndex, PowerReadValueMin,
 *                       PowerReadValueMax, PowerReadValueIncrement,
 *                       PowerReadValueUnitsSpecifier,
 *                       PowerIsSettingRangeDefined, PowerReadFriendlyName,
 *                       PowerWriteFriendlyName, PowerReadDescription,
 *                       PowerWriteDescription, PowerReadSettingAttributes,
 *                       PowerWriteSettingAttributes,
 *                       PowerRestoreDefaultPowerSchemes,
 *                       PowerRestoreIndividualDefaultPowerScheme,
 *                       PowerReplaceDefaultPowerSchemes,
 *                       PowerReapplyActiveScheme,
 *                       PowerGetEffectiveOverlayScheme,
 *                       PowerSetActiveOverlayScheme,
 *                       PowerDeterminePlatformRole,
 *                       PowerDeterminePlatformRoleEx,
 *                       PowerInformationWithPrivileges,
 *                       CallNtPowerInformation, GetPwrCapabilities,
 *                       GetPwrDiskSpindownRange, IsPwrSuspendAllowed,
 *                       IsPwrHibernateAllowed, IsPwrShutdownAllowed,
 *                       CanUserWritePwrScheme, SetSuspendState,
 *                       GetActivePwrScheme, SetActivePwrScheme,
 *                       PowerRegisterForEffectivePowerModeNotifications,
 *                       PowerUnregisterFromEffectivePowerModeNotifications,
 *                       PowerRegisterSuspendResumeNotification,
 *                       PowerUnregisterSuspendResumeNotification,
 *                       PowerSettingAccessCheck, PowerSettingAccessCheckEx)
 *       powersetting.h (ACCESS_SCHEME, ACCESS_SUBGROUP,
 *                       ACCESS_INDIVIDUAL_SETTING, power scheme, subgroup,
 *                       and setting GUIDs)
 *       winnt.h        (SYSTEM_POWER_CAPABILITIES, SYSTEM_BATTERY_STATE,
 *                       SYSTEM_POWER_STATE, POWER_INFORMATION_LEVEL,
 *                       POWER_PLATFORM_ROLE, ES_* execution state flags,
 *                       PO_TZ_* cooling modes, REG_DWORD)
 *       winerror.h     (ERROR_SUCCESS, ERROR_FILE_NOT_FOUND,
 *                       ERROR_ACCESS_DENIED, ERROR_INVALID_HANDLE,
 *                       ERROR_NOT_ENOUGH_MEMORY, ERROR_INVALID_PARAMETER,
 *                       ERROR_INSUFFICIENT_BUFFER, ERROR_MORE_DATA,
 *                       ERROR_NO_MORE_ITEMS, ERROR_NOT_SUPPORTED,
 *                       ERROR_ALREADY_EXISTS)
 *       ntstatus.h     (STATUS_SUCCESS, STATUS_BUFFER_TOO_SMALL,
 *                       STATUS_INVALID_PARAMETER, STATUS_NOT_IMPLEMENTED,
 *                       STATUS_INVALID_INFO_CLASS)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/win11_compat/sys_dlls.rs
 *         (GUID_TYPICAL_POWER_SAVINGS, GUID_MIN_POWER_SAVINGS,
 *          GUID_MAX_POWER_SAVINGS, PowerInformationLevel,
 *          SystemPowerCapabilities, SystemPowerStatus,
 *          ProcessorPowerInformation, SystemPowerInformation, PowrProf)
 *       src/nt/x86hle/coveragePowrprof.ts
 *         (Vista/Win7 scheme, subgroup, and setting GUIDs, default AC/DC
 *          values, range/possible constraints, IsPwrSuspendAllowed,
 *          IsPwrHibernateAllowed, IsPwrShutdownAllowed, PowerEnumerate)
 *       src/nt/x86hle/explorerDlls.ts & src/nt/x86hle/liberntDlls.ts
 *         (PowerDeterminePlatformRole, GetPwrCapabilities,
 *          CallNtPowerInformation dispatch)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / NT types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BOOLEAN;
typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint32_t HKEY;
typedef uint32_t HANDLE;
typedef uint32_t HPOWERNOTIFY;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS              0u
#define ERROR_FILE_NOT_FOUND       2u
#define ERROR_ACCESS_DENIED        5u
#define ERROR_INVALID_HANDLE       6u
#define ERROR_NOT_ENOUGH_MEMORY    8u
#define ERROR_NOT_SUPPORTED        50u
#define ERROR_INVALID_PARAMETER    87u
#define ERROR_INSUFFICIENT_BUFFER  122u
#define ERROR_ALREADY_EXISTS       183u
#define ERROR_MORE_DATA            234u
#define ERROR_NO_MORE_ITEMS        259u

/* ---- NTSTATUS codes (ntstatus.h) ---- */

#define STATUS_SUCCESS             ((NTSTATUS)0x00000000)
#define STATUS_NOT_IMPLEMENTED     ((NTSTATUS)0xC0000002)
#define STATUS_INVALID_INFO_CLASS  ((NTSTATUS)0xC0000003)
#define STATUS_INVALID_PARAMETER   ((NTSTATUS)0xC000000D)
#define STATUS_BUFFER_TOO_SMALL    ((NTSTATUS)0xC0000023)

/* ---- Registry / access constants ---- */

#define REG_DWORD                  4u

#define ACCESS_AC_POWER_SETTING_INDEX 0u
#define ACCESS_DC_POWER_SETTING_INDEX 1u
#define ACCESS_FRIENDLY_NAME          2u
#define ACCESS_DESCRIPTION            3u
#define ACCESS_POSSIBLE_POWER_SETTING 4u
#define ACCESS_SCHEME                 16u
#define ACCESS_SUBGROUP               17u
#define ACCESS_INDIVIDUAL_SETTING     18u
#define ACCESS_ACTIVE_SCHEME          19u

#define POWER_ATTRIBUTE_HIDE          0x00000001u

/* ---- POWER_INFORMATION_LEVEL (winnt.h) ---- */

#define SystemPowerPolicyAc           0u
#define SystemPowerPolicyDc           1u
#define VerifySystemPolicyAc          2u
#define VerifySystemPolicyDc          3u
#define SystemPowerCapabilities       4u
#define SystemBatteryState            5u
#define SystemPowerStateHandler       6u
#define ProcessorStateHandler         7u
#define SystemPowerPolicyCurrent      8u
#define AdministratorPowerPolicy      9u
#define SystemReserveHiberFile        10u
#define ProcessorInformation          11u
#define SystemPowerInformation        12u
#define SystemExecutionState          16u
#define PlatformRole                  75u

/* ---- SYSTEM_POWER_STATE (winnt.h) ---- */

#define PowerSystemUnspecified        0u
#define PowerSystemWorking            1u
#define PowerSystemSleeping1          2u
#define PowerSystemSleeping2          3u
#define PowerSystemSleeping3          4u
#define PowerSystemHibernate          5u
#define PowerSystemShutdown           6u

/* ---- POWER_PLATFORM_ROLE (winnt.h) ---- */

#define PlatformRoleUnspecified       0u
#define PlatformRoleDesktop           1u
#define PlatformRoleMobile            2u
#define PlatformRoleWorkstation       3u
#define PlatformRoleEnterpriseServer  4u
#define PlatformRoleSOHOServer        5u
#define PlatformRoleAppliancePC       6u
#define PlatformRolePerformanceServer 7u
#define PlatformRoleSlate             8u
#define PlatformRoleMaximum           9u

/* ---- Cooling mode & execution state flags (winnt.h) ---- */

#define PO_TZ_ACTIVE                  0u
#define PO_TZ_PASSIVE                 1u
#define PO_TZ_INVALID_MODE            2u

#define ES_SYSTEM_REQUIRED            0x00000001u
#define ES_DISPLAY_REQUIRED           0x00000002u
#define ES_USER_PRESENT               0x00000004u
#define ES_AWAYMODE_REQUIRED          0x00000040u
#define ES_CONTINUOUS                 0x80000000u

/* ---- Power structures (exact Windows ABI layouts) ---- */

typedef struct {
    DWORD Granularity;
    DWORD Capacity;
} BATTERY_REPORTING_SCALE;

typedef struct {
    BOOLEAN PowerButtonPresent;
    BOOLEAN SleepButtonPresent;
    BOOLEAN LidPresent;
    BOOLEAN SystemS1;
    BOOLEAN SystemS2;
    BOOLEAN SystemS3;
    BOOLEAN SystemS4;
    BOOLEAN SystemS5;
    BOOLEAN HiberFilePresent;
    BOOLEAN FullWake;
    BOOLEAN VideoDimPresent;
    BOOLEAN ApmPresent;
    BOOLEAN UpsPresent;
    BOOLEAN ThermalControl;
    BOOLEAN ProcessorThrottle;
    BYTE    ProcessorMinThrottle;
    BYTE    ProcessorMaxThrottle;
    BYTE    FastSystemS4;
    BYTE    Hiberboot;
    BYTE    WakeAlarmPresent;
    BYTE    AoAc;
    BYTE    DiskSpinDown;
    BYTE    HiberFileType;
    BYTE    AoAcConnectivitySupported;
    BYTE    spare3[6];
    BOOLEAN SystemBatteriesPresent;
    BOOLEAN BatteriesAreShortTerm;
    BATTERY_REPORTING_SCALE BatteryScale[3];
    DWORD   AcOnLineWake;
    DWORD   SoftLidWake;
    DWORD   RtcWake;
    DWORD   MinDeviceWakeState;
    DWORD   DefaultLowLatencyWake;
} SYSTEM_POWER_CAPABILITIES;

typedef struct {
    BOOLEAN AcOnLine;
    BOOLEAN BatteryPresent;
    BOOLEAN Charging;
    BOOLEAN Discharging;
    BOOLEAN Spare1[3];
    BYTE    Tag;
    DWORD   MaxCapacity;
    DWORD   RemainingCapacity;
    LONG    Rate;
    DWORD   EstimatedTime;
    DWORD   DefaultAlert1;
    DWORD   DefaultAlert2;
} SYSTEM_BATTERY_STATE;

typedef struct {
    ULONG Number;
    ULONG MaxMhz;
    ULONG CurrentMhz;
    ULONG MhzLimit;
    ULONG MaxIdleState;
    ULONG CurrentIdleState;
} PROCESSOR_POWER_INFORMATION;

typedef struct {
    ULONG MaxIdlenessAllowed;
    ULONG Idleness;
    ULONG TimeRemaining;
    UCHAR CoolingMode;
    UCHAR Pad[3];
} SYSTEM_POWER_INFORMATION;

_Static_assert(sizeof(GUID) == 16, "GUID must be 16 bytes");
_Static_assert(sizeof(SYSTEM_POWER_CAPABILITIES) == 76, "SYSTEM_POWER_CAPABILITIES must be 76 bytes");
_Static_assert(sizeof(SYSTEM_BATTERY_STATE) == 32, "SYSTEM_BATTERY_STATE must be 32 bytes");
_Static_assert(sizeof(PROCESSOR_POWER_INFORMATION) == 24, "PROCESSOR_POWER_INFORMATION must be 24 bytes");
_Static_assert(sizeof(SYSTEM_POWER_INFORMATION) == 16, "SYSTEM_POWER_INFORMATION must be 16 bytes");

/* ---- Freestanding memory/string helpers (no implicit libc calls) ---- */

static void pp_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static void pp_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static int pp_guid_eq(const GUID *a, const GUID *b) {
    const BYTE *pa;
    const BYTE *pb;
    size_t i;
    if (!a || !b) {
        return 0;
    }
    pa = (const BYTE *)a;
    pb = (const BYTE *)b;
    for (i = 0; i < 16u; i++) {
        if (pa[i] != pb[i]) {
            return 0;
        }
    }
    return 1;
}

static size_t pp_ascii_to_utf16(const char *src, WCHAR *dst, size_t dst_cap) {
    size_t i = 0;
    if (!dst || dst_cap == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = 0;
        return 1;
    }
    while (src[i] != '\0' && i + 1 < dst_cap) {
        dst[i] = (WCHAR)(BYTE)src[i];
        i++;
    }
    dst[i] = 0;
    return i + 1;
}

static size_t pp_wstr_bytes(const WCHAR *s, size_t max_chars) {
    size_t i = 0;
    if (!s) {
        return 0;
    }
    while (i < max_chars && s[i] != 0) {
        i++;
    }
    return (i + 1) * sizeof(WCHAR);
}

static DWORD pp_fill_buffer(BYTE *buf, DWORD *pSize, const void *data, DWORD data_len) {
    DWORD have;
    if (!pSize) {
        return ERROR_INVALID_PARAMETER;
    }
    have = *pSize;
    *pSize = data_len;
    if (!buf) {
        return ERROR_SUCCESS;
    }
    if (have < data_len) {
        return ERROR_MORE_DATA;
    }
    if (data_len > 0 && data) {
        pp_copy(buf, data, data_len);
    }
    return ERROR_SUCCESS;
}

/* ---- Standard Windows power GUIDs (powersetting.h / sys_dlls.rs) ---- */

static const GUID GUID_SCHEME_BALANCED = {
    0x381B4222u, 0xF694u, 0x41F0u, { 0x96u, 0x85u, 0xFFu, 0x5Bu, 0xB2u, 0x60u, 0xDFu, 0x2Eu }
};
static const GUID GUID_SCHEME_HIGH_PERF = {
    0x8C5E7FDAu, 0xE8BFu, 0x4A96u, { 0x9Au, 0x85u, 0xA6u, 0xE2u, 0x3Au, 0x8Cu, 0x63u, 0x5Cu }
};
static const GUID GUID_SCHEME_POWER_SAVER = {
    0xA1841308u, 0x3541u, 0x4FABu, { 0xBCu, 0x81u, 0xF7u, 0x15u, 0x56u, 0xF2u, 0x0Bu, 0x4Au }
};

static const GUID GUID_NO_SUBGROUP = {
    0xFEA3413Eu, 0x7E05u, 0x4911u, { 0x9Au, 0x71u, 0x70u, 0x03u, 0x31u, 0xF1u, 0xC2u, 0x94u }
};
static const GUID GUID_DISK_SUBGROUP = {
    0x0012EE47u, 0x9041u, 0x4B5Du, { 0x9Bu, 0x77u, 0x53u, 0x5Fu, 0xBAu, 0x8Bu, 0x14u, 0x42u }
};
static const GUID GUID_SLEEP_SUBGROUP = {
    0x238C9FA8u, 0x0AADu, 0x41EDu, { 0x83u, 0xF4u, 0x97u, 0xBEu, 0x24u, 0x2Cu, 0x8Fu, 0x20u }
};
static const GUID GUID_SYSTEM_BUTTON_SUBGROUP = {
    0x4F971E89u, 0xEEBDu, 0x4455u, { 0xA8u, 0xDEu, 0x9Eu, 0x59u, 0x04u, 0x0Eu, 0x73u, 0x47u }
};
static const GUID GUID_PROCESSOR_SUBGROUP = {
    0x54533251u, 0x82BEu, 0x4824u, { 0x96u, 0xC1u, 0x47u, 0xB6u, 0x0Bu, 0x74u, 0x0Du, 0x00u }
};
static const GUID GUID_VIDEO_SUBGROUP = {
    0x7516B95Fu, 0xF776u, 0x4464u, { 0x8Cu, 0x53u, 0x06u, 0x16u, 0x7Fu, 0x40u, 0xCCu, 0x99u }
};
static const GUID GUID_BATTERY_SUBGROUP = {
    0xE73A048Du, 0xBF27u, 0x4F12u, { 0x97u, 0x31u, 0x8Bu, 0x20u, 0x76u, 0xE8u, 0x89u, 0x1Fu }
};

static const GUID GUID_SET_CONSOLE_LOCK = {
    0x0E796BDBu, 0x100Du, 0x47D6u, { 0xA2u, 0xD5u, 0xF7u, 0xD2u, 0xDAu, 0xA5u, 0x1Fu, 0x51u }
};
static const GUID GUID_SET_DISK_IDLE = {
    0x6738E2C4u, 0xE8A5u, 0x4A42u, { 0xB1u, 0x6Au, 0xE0u, 0x40u, 0xE7u, 0x69u, 0x75u, 0x6Eu }
};
static const GUID GUID_SET_STANDBY_IDLE = {
    0x29F6C1DBu, 0x86DAu, 0x48C5u, { 0x9Fu, 0xDBu, 0xF2u, 0xB6u, 0x7Bu, 0x1Fu, 0x44u, 0xDAu }
};
static const GUID GUID_SET_HYBRID_SLEEP = {
    0x94AC6D29u, 0x73CEu, 0x41A6u, { 0x80u, 0x9Fu, 0x63u, 0x63u, 0xBAu, 0x21u, 0xB4u, 0x7Eu }
};
static const GUID GUID_SET_HIBERNATE_IDLE = {
    0x9D7815A6u, 0x7EE4u, 0x497Eu, { 0x88u, 0x88u, 0x51u, 0x5Au, 0x05u, 0xF0u, 0x23u, 0x64u }
};
static const GUID GUID_SET_RTCWAKE = {
    0xBD3B718Au, 0x0680u, 0x4D9Du, { 0x8Au, 0xB2u, 0xE1u, 0xD2u, 0xB4u, 0xACu, 0x80u, 0x6Du }
};
static const GUID GUID_SET_PBUTTON_ACTION = {
    0x7648EFA3u, 0xDD9Cu, 0x4E3Eu, { 0xB5u, 0x66u, 0x50u, 0xF9u, 0x29u, 0x38u, 0x62u, 0x80u }
};
static const GUID GUID_SET_SBUTTON_ACTION = {
    0x96996BC0u, 0xAD50u, 0x47ECu, { 0x92u, 0x3Bu, 0x6Fu, 0x41u, 0x87u, 0x4Du, 0xD9u, 0xEBu }
};
static const GUID GUID_SET_PROCTHROTTLEMIN = {
    0x893DEE8Eu, 0x2BEFu, 0x41E0u, { 0x89u, 0xC6u, 0xB5u, 0x5Du, 0x09u, 0x29u, 0x96u, 0x4Cu }
};
static const GUID GUID_SET_PROCTHROTTLEMAX = {
    0xBC5038F7u, 0x23E0u, 0x4960u, { 0x96u, 0xDAu, 0x33u, 0xABu, 0xAFu, 0x59u, 0x35u, 0xECu }
};
static const GUID GUID_SET_SYSCOOLPOL = {
    0x94D3A615u, 0xA899u, 0x4AC5u, { 0xAEu, 0x2Bu, 0xE4u, 0xD8u, 0xF6u, 0x34u, 0x36u, 0x7Fu }
};
static const GUID GUID_SET_VIDEO_IDLE = {
    0x3C0BC021u, 0xC8A8u, 0x4E07u, { 0xA9u, 0x73u, 0x6Bu, 0x14u, 0xCBu, 0xCBu, 0x2Bu, 0x7Eu }
};
static const GUID GUID_SET_VIDEO_BRIGHTNESS = {
    0xADED5E82u, 0xB909u, 0x4619u, { 0x99u, 0x49u, 0xF5u, 0xD7u, 0x1Du, 0xACu, 0x0Bu, 0xCBu }
};
static const GUID GUID_SET_BAT_LOW_LEVEL = {
    0x8183BA9Au, 0xE910u, 0x48DAu, { 0x87u, 0x69u, 0x14u, 0xAEu, 0x6Du, 0xC1u, 0x17u, 0x0Au }
};
static const GUID GUID_SET_BAT_CRIT_LEVEL = {
    0x9A66D8D7u, 0x4FF7u, 0x4EF9u, { 0xB5u, 0xA2u, 0x5Au, 0x32u, 0x6Cu, 0xA2u, 0xA4u, 0x69u }
};

/* ---- Static catalog & state pools ---- */

#define MAX_SCHEMES        16u
#define MAX_SUBGROUPS      7u
#define MAX_SETTINGS       15u
#define MAX_PROCESSORS     16u
#define MAX_NOTIFICATIONS  16u
#define MAX_NAME_WCHARS    64u
#define MAX_DESC_WCHARS    160u
#define GUID_RING_SIZE     16u
#define SCRATCH_POOL_BYTES 16384u

typedef struct {
    const GUID *guid;
    const char *name;
    const char *desc;
} PP_SUBGROUP_DEF;

typedef struct {
    const GUID *subgroup;
    const GUID *guid;
    const char *name;
    const char *desc;
    const char *units;
    BYTE        has_range;
    DWORD       min_val;
    DWORD       max_val;
    DWORD       inc_val;
    DWORD       defaults[6]; /* Balanced AC/DC, HighPerf AC/DC, PowerSaver AC/DC */
} PP_SETTING_DEF;

static const PP_SUBGROUP_DEF g_subgroups[MAX_SUBGROUPS] = {
    { &GUID_NO_SUBGROUP, "Settings belonging to no subgroup",
      "Settings in this subgroup are not part of any other subgroup." },
    { &GUID_DISK_SUBGROUP, "Hard disk",
      "Configure power management settings for hard disks." },
    { &GUID_SLEEP_SUBGROUP, "Sleep",
      "Configure sleep and wake settings." },
    { &GUID_SYSTEM_BUTTON_SUBGROUP, "Power buttons and lid",
      "Configure what the power buttons and the lid do." },
    { &GUID_PROCESSOR_SUBGROUP, "Processor power management",
      "Configure the processor power management settings." },
    { &GUID_VIDEO_SUBGROUP, "Display",
      "Configure the display power management settings." },
    { &GUID_BATTERY_SUBGROUP, "Battery",
      "Configure the battery notification and action settings." },
};

static const PP_SETTING_DEF g_setting_defs[MAX_SETTINGS] = {
    { &GUID_NO_SUBGROUP, &GUID_SET_CONSOLE_LOCK,
      "Require a password on wakeup",
      "Specify whether a password is required on wakeup.",
      "", 0u, 0u, 1u, 1u, { 1u, 1u, 1u, 1u, 1u, 1u } },
    { &GUID_DISK_SUBGROUP, &GUID_SET_DISK_IDLE,
      "Turn off hard disk after",
      "Specify the time after which the hard disk is turned off.",
      "Seconds", 1u, 0u, 0xFFFFFFFFu, 1u, { 1200u, 600u, 1200u, 1200u, 1200u, 600u } },
    { &GUID_SLEEP_SUBGROUP, &GUID_SET_STANDBY_IDLE,
      "Sleep after",
      "Specify the time after which the computer goes to sleep.",
      "Seconds", 1u, 0u, 0xFFFFFFFFu, 1u, { 1800u, 900u, 0u, 3600u, 900u, 600u } },
    { &GUID_SLEEP_SUBGROUP, &GUID_SET_HYBRID_SLEEP,
      "Allow hybrid sleep",
      "Specify whether the computer uses hybrid sleep.",
      "", 0u, 0u, 1u, 1u, { 1u, 1u, 1u, 1u, 1u, 1u } },
    { &GUID_SLEEP_SUBGROUP, &GUID_SET_HIBERNATE_IDLE,
      "Hibernate after",
      "Specify the time after which the computer hibernates.",
      "Seconds", 1u, 0u, 0xFFFFFFFFu, 1u, { 0u, 0u, 0u, 0u, 0u, 0u } },
    { &GUID_SLEEP_SUBGROUP, &GUID_SET_RTCWAKE,
      "Allow wake timers",
      "Specify whether timed events can wake the computer from sleep.",
      "", 0u, 0u, 1u, 1u, { 1u, 1u, 1u, 1u, 1u, 1u } },
    { &GUID_SYSTEM_BUTTON_SUBGROUP, &GUID_SET_PBUTTON_ACTION,
      "Power button action",
      "Specify the action when the power button is pressed.",
      "", 0u, 0u, 3u, 1u, { 3u, 3u, 3u, 3u, 3u, 3u } },
    { &GUID_SYSTEM_BUTTON_SUBGROUP, &GUID_SET_SBUTTON_ACTION,
      "Sleep button action",
      "Specify the action when the sleep button is pressed.",
      "", 0u, 0u, 3u, 1u, { 1u, 1u, 1u, 1u, 1u, 1u } },
    { &GUID_PROCESSOR_SUBGROUP, &GUID_SET_PROCTHROTTLEMIN,
      "Minimum processor state",
      "Specify the minimum performance state of the processor.",
      "%", 1u, 0u, 100u, 1u, { 5u, 5u, 100u, 5u, 5u, 5u } },
    { &GUID_PROCESSOR_SUBGROUP, &GUID_SET_PROCTHROTTLEMAX,
      "Maximum processor state",
      "Specify the maximum performance state of the processor.",
      "%", 1u, 0u, 100u, 1u, { 100u, 100u, 100u, 100u, 100u, 100u } },
    { &GUID_PROCESSOR_SUBGROUP, &GUID_SET_SYSCOOLPOL,
      "System cooling policy",
      "Specify passive or active cooling policy.",
      "", 0u, 0u, 1u, 1u, { 1u, 0u, 1u, 1u, 0u, 0u } },
    { &GUID_VIDEO_SUBGROUP, &GUID_SET_VIDEO_IDLE,
      "Turn off display after",
      "Specify the time after which the display is turned off.",
      "Seconds", 1u, 0u, 0xFFFFFFFFu, 1u, { 600u, 300u, 900u, 600u, 300u, 120u } },
    { &GUID_VIDEO_SUBGROUP, &GUID_SET_VIDEO_BRIGHTNESS,
      "Display brightness",
      "Specify the display brightness level.",
      "%", 1u, 0u, 100u, 1u, { 80u, 60u, 100u, 100u, 50u, 40u } },
    { &GUID_BATTERY_SUBGROUP, &GUID_SET_BAT_LOW_LEVEL,
      "Low battery level",
      "Specify the percentage at which low battery triggers.",
      "%", 1u, 0u, 100u, 1u, { 10u, 10u, 10u, 10u, 10u, 10u } },
    { &GUID_BATTERY_SUBGROUP, &GUID_SET_BAT_CRIT_LEVEL,
      "Critical battery level",
      "Specify the percentage at which critical battery triggers.",
      "%", 1u, 0u, 100u, 1u, { 5u, 5u, 5u, 5u, 5u, 5u } },
};

typedef struct {
    BYTE  used;
    BYTE  is_builtin;
    BYTE  builtin_index;
    GUID  guid;
    WCHAR name[MAX_NAME_WCHARS];
    WCHAR desc[MAX_DESC_WCHARS];
    DWORD ac_values[MAX_SETTINGS];
    DWORD dc_values[MAX_SETTINGS];
    DWORD ac_defaults[MAX_SETTINGS];
    DWORD dc_defaults[MAX_SETTINGS];
} PP_SCHEME;

typedef struct {
    BYTE  used;
    BYTE  kind; /* 1 = effective power mode, 2 = suspend/resume */
    DWORD version_or_flags;
    DWORD callback;
    DWORD context;
} PP_NOTIFY;

static BYTE g_initialized = 0u;
static PP_SCHEME g_schemes[MAX_SCHEMES];
static DWORD g_active_scheme_idx = 0u;
static GUID g_overlay_scheme;
static DWORD g_setting_attrs[MAX_SETTINGS];
static DWORD g_platform_role = PlatformRoleDesktop;
static DWORD g_execution_state = ES_CONTINUOUS | ES_SYSTEM_REQUIRED;
static SYSTEM_POWER_CAPABILITIES g_caps;
static SYSTEM_BATTERY_STATE g_battery;
static SYSTEM_POWER_INFORMATION g_sys_power_info;
static PROCESSOR_POWER_INFORMATION g_processors[MAX_PROCESSORS];
static DWORD g_processor_count = 4u;
static PP_NOTIFY g_notifications[MAX_NOTIFICATIONS];
static DWORD g_next_notify_handle = 1u;
static DWORD g_next_scheme_seq = 1u;
static DWORD g_last_suspend_hibernate = 0u;
static DWORD g_last_suspend_force = 0u;
static DWORD g_last_suspend_wake_disabled = 0u;
static DWORD g_suspend_count = 0u;
static GUID g_guid_ring[GUID_RING_SIZE];
static DWORD g_guid_ring_pos = 0u;
static BYTE g_scratch_pool[SCRATCH_POOL_BYTES];
static DWORD g_scratch_offset = 0u;

static void pp_init_builtin_scheme(DWORD slot, DWORD builtin_idx,
                                   const GUID *guid, const char *name,
                                   const char *desc) {
    DWORD i;
    PP_SCHEME *s = &g_schemes[slot];
    pp_zero(s, sizeof(*s));
    s->used = 1u;
    s->is_builtin = 1u;
    s->builtin_index = (BYTE)builtin_idx;
    s->guid = *guid;
    pp_ascii_to_utf16(name, s->name, MAX_NAME_WCHARS);
    pp_ascii_to_utf16(desc, s->desc, MAX_DESC_WCHARS);
    for (i = 0; i < MAX_SETTINGS; i++) {
        DWORD ac = g_setting_defs[i].defaults[builtin_idx * 2u];
        DWORD dc = g_setting_defs[i].defaults[builtin_idx * 2u + 1u];
        s->ac_values[i] = ac;
        s->dc_values[i] = dc;
        s->ac_defaults[i] = ac;
        s->dc_defaults[i] = dc;
    }
}

static void pp_ensure_init(void) {
    DWORD i;
    if (g_initialized) {
        return;
    }
    pp_zero(g_schemes, sizeof(g_schemes));
    pp_init_builtin_scheme(0u, 0u, &GUID_SCHEME_BALANCED,
                           "Balanced",
                           "Automatically balances performance with energy consumption on capable hardware.");
    pp_init_builtin_scheme(1u, 1u, &GUID_SCHEME_HIGH_PERF,
                           "High performance",
                           "Favors performance, but may use more energy.");
    pp_init_builtin_scheme(2u, 2u, &GUID_SCHEME_POWER_SAVER,
                           "Power saver",
                           "Saves energy by reducing your computer's performance where possible.");
    g_active_scheme_idx = 0u;
    g_overlay_scheme = GUID_SCHEME_BALANCED;
    pp_zero(g_setting_attrs, sizeof(g_setting_attrs));
    g_platform_role = PlatformRoleDesktop;
    g_execution_state = ES_CONTINUOUS | ES_SYSTEM_REQUIRED;

    pp_zero(&g_caps, sizeof(g_caps));
    g_caps.PowerButtonPresent = TRUE;
    g_caps.SleepButtonPresent = TRUE;
    g_caps.LidPresent = FALSE;
    g_caps.SystemS1 = FALSE;
    g_caps.SystemS2 = FALSE;
    g_caps.SystemS3 = TRUE;
    g_caps.SystemS4 = TRUE;
    g_caps.SystemS5 = TRUE;
    g_caps.HiberFilePresent = TRUE;
    g_caps.FullWake = TRUE;
    g_caps.ProcessorThrottle = TRUE;
    g_caps.ProcessorMinThrottle = 5u;
    g_caps.ProcessorMaxThrottle = 100u;
    g_caps.AcOnLineWake = PowerSystemSleeping3;
    g_caps.SoftLidWake = PowerSystemUnspecified;
    g_caps.RtcWake = PowerSystemSleeping3;
    g_caps.MinDeviceWakeState = PowerSystemSleeping1;
    g_caps.DefaultLowLatencyWake = PowerSystemSleeping3;

    pp_zero(&g_battery, sizeof(g_battery));
    g_battery.AcOnLine = TRUE;
    g_battery.BatteryPresent = FALSE;
    g_battery.Charging = FALSE;
    g_battery.Discharging = FALSE;
    g_battery.MaxCapacity = 0u;
    g_battery.RemainingCapacity = 0u;
    g_battery.Rate = 0;
    g_battery.EstimatedTime = 0xFFFFFFFFu;
    g_battery.DefaultAlert1 = 0u;
    g_battery.DefaultAlert2 = 0u;

    pp_zero(&g_sys_power_info, sizeof(g_sys_power_info));
    g_sys_power_info.MaxIdlenessAllowed = 50u;
    g_sys_power_info.Idleness = 10u;
    g_sys_power_info.TimeRemaining = 0u;
    g_sys_power_info.CoolingMode = PO_TZ_ACTIVE;

    g_processor_count = 4u;
    pp_zero(g_processors, sizeof(g_processors));
    for (i = 0; i < g_processor_count; i++) {
        g_processors[i].Number = i;
        g_processors[i].MaxMhz = 4200u;
        g_processors[i].CurrentMhz = 3600u;
        g_processors[i].MhzLimit = 4200u;
        g_processors[i].MaxIdleState = 3u;
        g_processors[i].CurrentIdleState = 1u;
    }

    pp_zero(g_notifications, sizeof(g_notifications));
    g_next_notify_handle = 1u;
    g_next_scheme_seq = 1u;
    g_last_suspend_hibernate = 0u;
    g_last_suspend_force = 0u;
    g_last_suspend_wake_disabled = 0u;
    g_suspend_count = 0u;
    g_guid_ring_pos = 0u;
    g_scratch_offset = 0u;
    g_initialized = 1u;
}

static int pp_find_scheme(const GUID *guid) {
    DWORD i;
    if (!guid) {
        return -1;
    }
    for (i = 0; i < MAX_SCHEMES; i++) {
        if (g_schemes[i].used && pp_guid_eq(&g_schemes[i].guid, guid)) {
            return (int)i;
        }
    }
    return -1;
}

static int pp_find_subgroup(const GUID *guid) {
    const GUID *target = guid ? guid : &GUID_NO_SUBGROUP;
    DWORD i;
    for (i = 0; i < MAX_SUBGROUPS; i++) {
        if (pp_guid_eq(g_subgroups[i].guid, target)) {
            return (int)i;
        }
    }
    return -1;
}

static int pp_find_setting(const GUID *sub_guid, const GUID *set_guid) {
    const GUID *sub = sub_guid ? sub_guid : &GUID_NO_SUBGROUP;
    DWORD i;
    if (!set_guid) {
        return -1;
    }
    for (i = 0; i < MAX_SETTINGS; i++) {
        if (pp_guid_eq(g_setting_defs[i].subgroup, sub) &&
            pp_guid_eq(g_setting_defs[i].guid, set_guid)) {
            return (int)i;
        }
    }
    return -1;
}

static GUID *pp_alloc_guid_slot(const GUID *src) {
    GUID *slot = &g_guid_ring[g_guid_ring_pos % GUID_RING_SIZE];
    g_guid_ring_pos++;
    *slot = *src;
    return slot;
}

static DWORD pp_read_index_impl(const GUID *scheme_guid, const GUID *sub_guid,
                                const GUID *set_guid, DWORD *out_val, int is_dc) {
    int s_idx;
    int st_idx;
    pp_ensure_init();
    if (!out_val) {
        return ERROR_INVALID_PARAMETER;
    }
    s_idx = scheme_guid ? pp_find_scheme(scheme_guid) : (int)g_active_scheme_idx;
    if (s_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    st_idx = pp_find_setting(sub_guid, set_guid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    *out_val = is_dc ? g_schemes[s_idx].dc_values[st_idx] : g_schemes[s_idx].ac_values[st_idx];
    return ERROR_SUCCESS;
}

static DWORD pp_write_index_impl(const GUID *scheme_guid, const GUID *sub_guid,
                                 const GUID *set_guid, DWORD val, int is_dc) {
    int s_idx;
    int st_idx;
    pp_ensure_init();
    s_idx = scheme_guid ? pp_find_scheme(scheme_guid) : (int)g_active_scheme_idx;
    if (s_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    st_idx = pp_find_setting(sub_guid, set_guid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    if (val < g_setting_defs[st_idx].min_val || val > g_setting_defs[st_idx].max_val) {
        return ERROR_INVALID_PARAMETER;
    }
    if (is_dc) {
        g_schemes[s_idx].dc_values[st_idx] = val;
    } else {
        g_schemes[s_idx].ac_values[st_idx] = val;
    }
    return ERROR_SUCCESS;
}

static DWORD pp_read_default_impl(const GUID *scheme_guid, const GUID *sub_guid,
                                  const GUID *set_guid, DWORD *out_val, int is_dc) {
    int s_idx;
    int st_idx;
    pp_ensure_init();
    if (!out_val) {
        return ERROR_INVALID_PARAMETER;
    }
    s_idx = scheme_guid ? pp_find_scheme(scheme_guid) : (int)g_active_scheme_idx;
    if (s_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    st_idx = pp_find_setting(sub_guid, set_guid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    *out_val = is_dc ? g_schemes[s_idx].dc_defaults[st_idx] : g_schemes[s_idx].ac_defaults[st_idx];
    return ERROR_SUCCESS;
}

static DWORD pp_write_default_impl(const GUID *scheme_guid, const GUID *sub_guid,
                                   const GUID *set_guid, DWORD val, int is_dc) {
    int s_idx;
    int st_idx;
    pp_ensure_init();
    s_idx = scheme_guid ? pp_find_scheme(scheme_guid) : (int)g_active_scheme_idx;
    if (s_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    st_idx = pp_find_setting(sub_guid, set_guid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    if (val < g_setting_defs[st_idx].min_val || val > g_setting_defs[st_idx].max_val) {
        return ERROR_INVALID_PARAMETER;
    }
    if (is_dc) {
        g_schemes[s_idx].dc_defaults[st_idx] = val;
    } else {
        g_schemes[s_idx].ac_defaults[st_idx] = val;
    }
    return ERROR_SUCCESS;
}

static DWORD pp_restore_default_impl(const GUID *scheme_guid, const GUID *sub_guid,
                                     const GUID *set_guid, int is_dc) {
    int s_idx;
    int st_idx;
    pp_ensure_init();
    s_idx = scheme_guid ? pp_find_scheme(scheme_guid) : (int)g_active_scheme_idx;
    if (s_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    st_idx = pp_find_setting(sub_guid, set_guid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    if (is_dc) {
        g_schemes[s_idx].dc_values[st_idx] = g_schemes[s_idx].dc_defaults[st_idx];
    } else {
        g_schemes[s_idx].ac_values[st_idx] = g_schemes[s_idx].ac_defaults[st_idx];
    }
    return ERROR_SUCCESS;
}

/* ---- Scheme management exports ---- */

WASM_EXPORT
DWORD PowerGetActiveScheme(HKEY RootPowerKey, GUID **ActivePolicyGuid) {
    (void)RootPowerKey;
    pp_ensure_init();
    if (!ActivePolicyGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    *ActivePolicyGuid = pp_alloc_guid_slot(&g_schemes[g_active_scheme_idx].guid);
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerSetActiveScheme(HKEY UserRootPowerKey, const GUID *SchemeGuid) {
    int idx;
    (void)UserRootPowerKey;
    pp_ensure_init();
    if (!SchemeGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = pp_find_scheme(SchemeGuid);
    if (idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    g_active_scheme_idx = (DWORD)idx;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerDuplicateScheme(HKEY RootPowerKey, const GUID *SourceSchemeGuid,
                           GUID **DestinationSchemeGuid) {
    int src_idx;
    DWORD dst_idx;
    DWORD free_slot = MAX_SCHEMES;
    GUID new_guid;
    (void)RootPowerKey;
    pp_ensure_init();
    if (!SourceSchemeGuid || !DestinationSchemeGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    src_idx = pp_find_scheme(SourceSchemeGuid);
    if (src_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    for (dst_idx = 0; dst_idx < MAX_SCHEMES; dst_idx++) {
        if (!g_schemes[dst_idx].used) {
            free_slot = dst_idx;
            break;
        }
    }
    if (free_slot >= MAX_SCHEMES) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    if (*DestinationSchemeGuid) {
        new_guid = **DestinationSchemeGuid;
        if (pp_find_scheme(&new_guid) >= 0) {
            return ERROR_ALREADY_EXISTS;
        }
    } else {
        new_guid.Data1 = 0xD0000000u ^ (g_next_scheme_seq * 0x01010101u);
        new_guid.Data2 = (WORD)(0x4000u + g_next_scheme_seq);
        new_guid.Data3 = 0x4B00u;
        new_guid.Data4[0] = 0x80u;
        new_guid.Data4[1] = 0x11u;
        new_guid.Data4[2] = 0x22u;
        new_guid.Data4[3] = 0x33u;
        new_guid.Data4[4] = (BYTE)((g_next_scheme_seq >> 24) & 0xFFu);
        new_guid.Data4[5] = (BYTE)((g_next_scheme_seq >> 16) & 0xFFu);
        new_guid.Data4[6] = (BYTE)((g_next_scheme_seq >> 8) & 0xFFu);
        new_guid.Data4[7] = (BYTE)(g_next_scheme_seq & 0xFFu);
        g_next_scheme_seq++;
    }
    pp_copy(&g_schemes[free_slot], &g_schemes[src_idx], sizeof(PP_SCHEME));
    g_schemes[free_slot].used = 1u;
    g_schemes[free_slot].is_builtin = 0u;
    g_schemes[free_slot].guid = new_guid;
    *DestinationSchemeGuid = pp_alloc_guid_slot(&new_guid);
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerDeleteScheme(HKEY RootPowerKey, const GUID *SchemeGuid) {
    int idx;
    (void)RootPowerKey;
    pp_ensure_init();
    if (!SchemeGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = pp_find_scheme(SchemeGuid);
    if (idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    if ((DWORD)idx == g_active_scheme_idx) {
        return ERROR_ACCESS_DENIED;
    }
    if (g_schemes[idx].is_builtin) {
        return ERROR_ACCESS_DENIED;
    }
    pp_zero(&g_schemes[idx], sizeof(PP_SCHEME));
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerEnumerate(HKEY RootPowerKey, const GUID *SchemeGuid,
                     const GUID *SubGroupOfPowerSettingsGuid,
                     DWORD AccessFlags, ULONG Index,
                     BYTE *Buffer, DWORD *BufferSize) {
    DWORD i;
    DWORD seen = 0u;
    (void)RootPowerKey;
    pp_ensure_init();
    if (!BufferSize) {
        return ERROR_INVALID_PARAMETER;
    }
    if (AccessFlags == ACCESS_SCHEME) {
        for (i = 0; i < MAX_SCHEMES; i++) {
            if (!g_schemes[i].used) {
                continue;
            }
            if (seen == Index) {
                return pp_fill_buffer(Buffer, BufferSize, &g_schemes[i].guid, 16u);
            }
            seen++;
        }
        return ERROR_NO_MORE_ITEMS;
    }
    if (AccessFlags == ACCESS_SUBGROUP) {
        if (SchemeGuid && pp_find_scheme(SchemeGuid) < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        for (i = 0; i < MAX_SUBGROUPS; i++) {
            if (pp_guid_eq(g_subgroups[i].guid, &GUID_NO_SUBGROUP)) {
                continue;
            }
            if (seen == Index) {
                return pp_fill_buffer(Buffer, BufferSize, g_subgroups[i].guid, 16u);
            }
            seen++;
        }
        return ERROR_NO_MORE_ITEMS;
    }
    if (AccessFlags == ACCESS_INDIVIDUAL_SETTING) {
        const GUID *sub = SubGroupOfPowerSettingsGuid ? SubGroupOfPowerSettingsGuid : &GUID_NO_SUBGROUP;
        if (SchemeGuid && pp_find_scheme(SchemeGuid) < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        if (pp_find_subgroup(sub) < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        for (i = 0; i < MAX_SETTINGS; i++) {
            if (!pp_guid_eq(g_setting_defs[i].subgroup, sub)) {
                continue;
            }
            if (seen == Index) {
                return pp_fill_buffer(Buffer, BufferSize, g_setting_defs[i].guid, 16u);
            }
            seen++;
        }
        return ERROR_NO_MORE_ITEMS;
    }
    return ERROR_INVALID_PARAMETER;
}

WASM_EXPORT
DWORD PowerRestoreDefaultPowerSchemes(void) {
    pp_ensure_init();
    g_initialized = 0u;
    pp_ensure_init();
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerRestoreIndividualDefaultPowerScheme(const GUID *SchemeGuid) {
    int idx;
    DWORD b;
    pp_ensure_init();
    if (!SchemeGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = pp_find_scheme(SchemeGuid);
    if (idx < 0 || !g_schemes[idx].is_builtin) {
        return ERROR_FILE_NOT_FOUND;
    }
    b = g_schemes[idx].builtin_index;
    if (b == 0u) {
        pp_init_builtin_scheme((DWORD)idx, 0u, &GUID_SCHEME_BALANCED,
                               "Balanced",
                               "Automatically balances performance with energy consumption on capable hardware.");
    } else if (b == 1u) {
        pp_init_builtin_scheme((DWORD)idx, 1u, &GUID_SCHEME_HIGH_PERF,
                               "High performance",
                               "Favors performance, but may use more energy.");
    } else {
        pp_init_builtin_scheme((DWORD)idx, 2u, &GUID_SCHEME_POWER_SAVER,
                               "Power saver",
                               "Saves energy by reducing your computer's performance where possible.");
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerCanRestoreIndividualDefaultPowerScheme(const GUID *SchemeGuid) {
    int idx;
    pp_ensure_init();
    if (!SchemeGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    idx = pp_find_scheme(SchemeGuid);
    if (idx < 0 || !g_schemes[idx].is_builtin) {
        return ERROR_FILE_NOT_FOUND;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerReplaceDefaultPowerSchemes(void) {
    return PowerRestoreDefaultPowerSchemes();
}

WASM_EXPORT
DWORD PowerReapplyActiveScheme(void) {
    pp_ensure_init();
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerGetEffectiveOverlayScheme(GUID *EffectiveOverlayPolicyGuid) {
    pp_ensure_init();
    if (!EffectiveOverlayPolicyGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    *EffectiveOverlayPolicyGuid = g_overlay_scheme;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerSetActiveOverlayScheme(const GUID *OverlaySchemeGuid) {
    pp_ensure_init();
    if (!OverlaySchemeGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    g_overlay_scheme = *OverlaySchemeGuid;
    return ERROR_SUCCESS;
}

/* ---- Value read / write / metadata exports ---- */

WASM_EXPORT
DWORD PowerReadACValueIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                            const GUID *SubGroupOfPowerSettingsGuid,
                            const GUID *PowerSettingGuid,
                            DWORD *AcValueIndex) {
    (void)RootPowerKey;
    return pp_read_index_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                              PowerSettingGuid, AcValueIndex, 0);
}

WASM_EXPORT
DWORD PowerWriteACValueIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                             const GUID *SubGroupOfPowerSettingsGuid,
                             const GUID *PowerSettingGuid,
                             DWORD AcValueIndex) {
    (void)RootPowerKey;
    return pp_write_index_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                               PowerSettingGuid, AcValueIndex, 0);
}

WASM_EXPORT
DWORD PowerReadDCValueIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                            const GUID *SubGroupOfPowerSettingsGuid,
                            const GUID *PowerSettingGuid,
                            DWORD *DcValueIndex) {
    (void)RootPowerKey;
    return pp_read_index_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                              PowerSettingGuid, DcValueIndex, 1);
}

WASM_EXPORT
DWORD PowerWriteDCValueIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                             const GUID *SubGroupOfPowerSettingsGuid,
                             const GUID *PowerSettingGuid,
                             DWORD DcValueIndex) {
    (void)RootPowerKey;
    return pp_write_index_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                               PowerSettingGuid, DcValueIndex, 1);
}

WASM_EXPORT
DWORD PowerReadACValue(HKEY RootPowerKey, const GUID *SchemeGuid,
                       const GUID *SubGroupOfPowerSettingsGuid,
                       const GUID *PowerSettingGuid,
                       DWORD *Type, BYTE *Buffer, DWORD *BufferSize) {
    DWORD val = 0u;
    DWORD err = pp_read_index_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                                   PowerSettingGuid, &val, 0);
    (void)RootPowerKey;
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (Type) {
        *Type = REG_DWORD;
    }
    return pp_fill_buffer(Buffer, BufferSize, &val, 4u);
}

WASM_EXPORT
DWORD PowerReadDCValue(HKEY RootPowerKey, const GUID *SchemeGuid,
                       const GUID *SubGroupOfPowerSettingsGuid,
                       const GUID *PowerSettingGuid,
                       DWORD *Type, BYTE *Buffer, DWORD *BufferSize) {
    DWORD val = 0u;
    DWORD err = pp_read_index_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                                   PowerSettingGuid, &val, 1);
    (void)RootPowerKey;
    if (err != ERROR_SUCCESS) {
        return err;
    }
    if (Type) {
        *Type = REG_DWORD;
    }
    return pp_fill_buffer(Buffer, BufferSize, &val, 4u);
}

WASM_EXPORT
DWORD PowerReadACDefaultIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                              const GUID *SubGroupOfPowerSettingsGuid,
                              const GUID *PowerSettingGuid,
                              DWORD *AcDefaultIndex) {
    (void)RootPowerKey;
    return pp_read_default_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                                PowerSettingGuid, AcDefaultIndex, 0);
}

WASM_EXPORT
DWORD PowerReadDCDefaultIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                              const GUID *SubGroupOfPowerSettingsGuid,
                              const GUID *PowerSettingGuid,
                              DWORD *DcDefaultIndex) {
    (void)RootPowerKey;
    return pp_read_default_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                                PowerSettingGuid, DcDefaultIndex, 1);
}

WASM_EXPORT
DWORD PowerWriteACDefaultIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                               const GUID *SubGroupOfPowerSettingsGuid,
                               const GUID *PowerSettingGuid,
                               DWORD DefaultAcIndex) {
    (void)RootPowerKey;
    return pp_write_default_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                                 PowerSettingGuid, DefaultAcIndex, 0);
}

WASM_EXPORT
DWORD PowerWriteDCDefaultIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                               const GUID *SubGroupOfPowerSettingsGuid,
                               const GUID *PowerSettingGuid,
                               DWORD DefaultDcIndex) {
    (void)RootPowerKey;
    return pp_write_default_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                                 PowerSettingGuid, DefaultDcIndex, 1);
}

WASM_EXPORT
DWORD PowerRestoreACDefaultIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                                 const GUID *SubGroupOfPowerSettingsGuid,
                                 const GUID *PowerSettingGuid) {
    (void)RootPowerKey;
    return pp_restore_default_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                                   PowerSettingGuid, 0);
}

WASM_EXPORT
DWORD PowerRestoreDCDefaultIndex(HKEY RootPowerKey, const GUID *SchemeGuid,
                                 const GUID *SubGroupOfPowerSettingsGuid,
                                 const GUID *PowerSettingGuid) {
    (void)RootPowerKey;
    return pp_restore_default_impl(SchemeGuid, SubGroupOfPowerSettingsGuid,
                                   PowerSettingGuid, 1);
}

WASM_EXPORT
DWORD PowerReadValueMin(HKEY RootPowerKey,
                        const GUID *SubGroupOfPowerSettingsGuid,
                        const GUID *PowerSettingGuid,
                        DWORD *ValueMinimum) {
    int st_idx;
    (void)RootPowerKey;
    pp_ensure_init();
    if (!ValueMinimum) {
        return ERROR_INVALID_PARAMETER;
    }
    st_idx = pp_find_setting(SubGroupOfPowerSettingsGuid, PowerSettingGuid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    *ValueMinimum = g_setting_defs[st_idx].min_val;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerReadValueMax(HKEY RootPowerKey,
                        const GUID *SubGroupOfPowerSettingsGuid,
                        const GUID *PowerSettingGuid,
                        DWORD *ValueMaximum) {
    int st_idx;
    (void)RootPowerKey;
    pp_ensure_init();
    if (!ValueMaximum) {
        return ERROR_INVALID_PARAMETER;
    }
    st_idx = pp_find_setting(SubGroupOfPowerSettingsGuid, PowerSettingGuid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    *ValueMaximum = g_setting_defs[st_idx].max_val;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerReadValueIncrement(HKEY RootPowerKey,
                              const GUID *SubGroupOfPowerSettingsGuid,
                              const GUID *PowerSettingGuid,
                              DWORD *ValueIncrement) {
    int st_idx;
    (void)RootPowerKey;
    pp_ensure_init();
    if (!ValueIncrement) {
        return ERROR_INVALID_PARAMETER;
    }
    st_idx = pp_find_setting(SubGroupOfPowerSettingsGuid, PowerSettingGuid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    *ValueIncrement = g_setting_defs[st_idx].inc_val;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerReadValueUnitsSpecifier(HKEY RootPowerKey,
                                   const GUID *SubGroupOfPowerSettingsGuid,
                                   const GUID *PowerSettingGuid,
                                   BYTE *Buffer, DWORD *BufferSize) {
    int st_idx;
    WCHAR tmp[32];
    size_t n;
    (void)RootPowerKey;
    pp_ensure_init();
    st_idx = pp_find_setting(SubGroupOfPowerSettingsGuid, PowerSettingGuid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    n = pp_ascii_to_utf16(g_setting_defs[st_idx].units, tmp, 32u);
    return pp_fill_buffer(Buffer, BufferSize, tmp, (DWORD)(n * sizeof(WCHAR)));
}

WASM_EXPORT
BOOLEAN PowerIsSettingRangeDefined(const GUID *SubKeyGuid, const GUID *SettingGuid) {
    int st_idx;
    pp_ensure_init();
    st_idx = pp_find_setting(SubKeyGuid, SettingGuid);
    if (st_idx < 0) {
        return FALSE;
    }
    return g_setting_defs[st_idx].has_range ? TRUE : FALSE;
}

WASM_EXPORT
DWORD PowerReadFriendlyName(HKEY RootPowerKey, const GUID *SchemeGuid,
                            const GUID *SubGroupOfPowerSettingsGuid,
                            const GUID *PowerSettingGuid,
                            BYTE *Buffer, DWORD *BufferSize) {
    WCHAR tmp[MAX_NAME_WCHARS];
    size_t bytes;
    (void)RootPowerKey;
    pp_ensure_init();
    if (PowerSettingGuid) {
        int st_idx = pp_find_setting(SubGroupOfPowerSettingsGuid, PowerSettingGuid);
        if (st_idx < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        bytes = pp_ascii_to_utf16(g_setting_defs[st_idx].name, tmp, MAX_NAME_WCHARS) * sizeof(WCHAR);
        return pp_fill_buffer(Buffer, BufferSize, tmp, (DWORD)bytes);
    }
    if (SubGroupOfPowerSettingsGuid) {
        int sg_idx = pp_find_subgroup(SubGroupOfPowerSettingsGuid);
        if (sg_idx < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        bytes = pp_ascii_to_utf16(g_subgroups[sg_idx].name, tmp, MAX_NAME_WCHARS) * sizeof(WCHAR);
        return pp_fill_buffer(Buffer, BufferSize, tmp, (DWORD)bytes);
    }
    if (SchemeGuid) {
        int s_idx = pp_find_scheme(SchemeGuid);
        if (s_idx < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        bytes = pp_wstr_bytes(g_schemes[s_idx].name, MAX_NAME_WCHARS);
        return pp_fill_buffer(Buffer, BufferSize, g_schemes[s_idx].name, (DWORD)bytes);
    }
    return ERROR_FILE_NOT_FOUND;
}

WASM_EXPORT
DWORD PowerWriteFriendlyName(HKEY RootPowerKey, const GUID *SchemeGuid,
                             const GUID *SubGroupOfPowerSettingsGuid,
                             const GUID *PowerSettingGuid,
                             BYTE *Buffer, DWORD BufferSize) {
    int s_idx;
    size_t chars;
    (void)RootPowerKey;
    (void)SubGroupOfPowerSettingsGuid;
    (void)PowerSettingGuid;
    pp_ensure_init();
    if (!SchemeGuid || !Buffer) {
        return ERROR_INVALID_PARAMETER;
    }
    s_idx = pp_find_scheme(SchemeGuid);
    if (s_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    chars = BufferSize / sizeof(WCHAR);
    if (chars >= MAX_NAME_WCHARS) {
        chars = MAX_NAME_WCHARS - 1u;
    }
    pp_zero(g_schemes[s_idx].name, sizeof(g_schemes[s_idx].name));
    if (chars > 0) {
        pp_copy(g_schemes[s_idx].name, Buffer, chars * sizeof(WCHAR));
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerReadDescription(HKEY RootPowerKey, const GUID *SchemeGuid,
                           const GUID *SubGroupOfPowerSettingsGuid,
                           const GUID *PowerSettingGuid,
                           BYTE *Buffer, DWORD *BufferSize) {
    WCHAR tmp[MAX_DESC_WCHARS];
    size_t bytes;
    (void)RootPowerKey;
    pp_ensure_init();
    if (PowerSettingGuid) {
        int st_idx = pp_find_setting(SubGroupOfPowerSettingsGuid, PowerSettingGuid);
        if (st_idx < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        bytes = pp_ascii_to_utf16(g_setting_defs[st_idx].desc, tmp, MAX_DESC_WCHARS) * sizeof(WCHAR);
        return pp_fill_buffer(Buffer, BufferSize, tmp, (DWORD)bytes);
    }
    if (SubGroupOfPowerSettingsGuid) {
        int sg_idx = pp_find_subgroup(SubGroupOfPowerSettingsGuid);
        if (sg_idx < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        bytes = pp_ascii_to_utf16(g_subgroups[sg_idx].desc, tmp, MAX_DESC_WCHARS) * sizeof(WCHAR);
        return pp_fill_buffer(Buffer, BufferSize, tmp, (DWORD)bytes);
    }
    if (SchemeGuid) {
        int s_idx = pp_find_scheme(SchemeGuid);
        if (s_idx < 0) {
            return ERROR_FILE_NOT_FOUND;
        }
        bytes = pp_wstr_bytes(g_schemes[s_idx].desc, MAX_DESC_WCHARS);
        return pp_fill_buffer(Buffer, BufferSize, g_schemes[s_idx].desc, (DWORD)bytes);
    }
    return ERROR_FILE_NOT_FOUND;
}

WASM_EXPORT
DWORD PowerWriteDescription(HKEY RootPowerKey, const GUID *SchemeGuid,
                            const GUID *SubGroupOfPowerSettingsGuid,
                            const GUID *PowerSettingGuid,
                            BYTE *Buffer, DWORD BufferSize) {
    int s_idx;
    size_t chars;
    (void)RootPowerKey;
    (void)SubGroupOfPowerSettingsGuid;
    (void)PowerSettingGuid;
    pp_ensure_init();
    if (!SchemeGuid || !Buffer) {
        return ERROR_INVALID_PARAMETER;
    }
    s_idx = pp_find_scheme(SchemeGuid);
    if (s_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    chars = BufferSize / sizeof(WCHAR);
    if (chars >= MAX_DESC_WCHARS) {
        chars = MAX_DESC_WCHARS - 1u;
    }
    pp_zero(g_schemes[s_idx].desc, sizeof(g_schemes[s_idx].desc));
    if (chars > 0) {
        pp_copy(g_schemes[s_idx].desc, Buffer, chars * sizeof(WCHAR));
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerReadSettingAttributes(const GUID *SubGroupGuid, const GUID *PowerSettingGuid) {
    int st_idx;
    pp_ensure_init();
    st_idx = pp_find_setting(SubGroupGuid, PowerSettingGuid);
    if (st_idx < 0) {
        return 0u;
    }
    return g_setting_attrs[st_idx];
}

WASM_EXPORT
DWORD PowerWriteSettingAttributes(const GUID *SubGroupGuid, const GUID *PowerSettingGuid,
                                  DWORD Attributes) {
    int st_idx;
    pp_ensure_init();
    st_idx = pp_find_setting(SubGroupGuid, PowerSettingGuid);
    if (st_idx < 0) {
        return ERROR_FILE_NOT_FOUND;
    }
    g_setting_attrs[st_idx] = Attributes;
    return ERROR_SUCCESS;
}

/* ---- NT power information & suspend helpers ---- */

WASM_EXPORT
NTSTATUS CallNtPowerInformation(DWORD InformationLevel,
                                const void *InputBuffer, ULONG InputBufferLength,
                                void *OutputBuffer, ULONG OutputBufferLength) {
    pp_ensure_init();
    if (InformationLevel == SystemPowerCapabilities) {
        if (!OutputBuffer || OutputBufferLength < sizeof(SYSTEM_POWER_CAPABILITIES)) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        pp_copy(OutputBuffer, &g_caps, sizeof(SYSTEM_POWER_CAPABILITIES));
        return STATUS_SUCCESS;
    }
    if (InformationLevel == SystemBatteryState) {
        if (!OutputBuffer || OutputBufferLength < sizeof(SYSTEM_BATTERY_STATE)) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        pp_copy(OutputBuffer, &g_battery, sizeof(SYSTEM_BATTERY_STATE));
        return STATUS_SUCCESS;
    }
    if (InformationLevel == ProcessorInformation) {
        ULONG needed = g_processor_count * (ULONG)sizeof(PROCESSOR_POWER_INFORMATION);
        if (!OutputBuffer || OutputBufferLength < needed) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        pp_copy(OutputBuffer, g_processors, needed);
        return STATUS_SUCCESS;
    }
    if (InformationLevel == SystemPowerInformation) {
        if (!OutputBuffer || OutputBufferLength < sizeof(SYSTEM_POWER_INFORMATION)) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        pp_copy(OutputBuffer, &g_sys_power_info, sizeof(SYSTEM_POWER_INFORMATION));
        return STATUS_SUCCESS;
    }
    if (InformationLevel == SystemExecutionState) {
        if (InputBuffer) {
            if (InputBufferLength < sizeof(DWORD)) {
                return STATUS_BUFFER_TOO_SMALL;
            }
            DWORD flags = 0u;
            pp_copy(&flags, InputBuffer, sizeof(DWORD));
            if ((flags & ES_CONTINUOUS) != 0u) {
                g_execution_state = flags;
            } else {
                g_execution_state |= flags;
            }
        }
        if (OutputBuffer) {
            if (OutputBufferLength < sizeof(DWORD)) {
                return STATUS_BUFFER_TOO_SMALL;
            }
            pp_copy(OutputBuffer, &g_execution_state, sizeof(DWORD));
        }
        return STATUS_SUCCESS;
    }
    if (InformationLevel == PlatformRole) {
        if (!OutputBuffer || OutputBufferLength < sizeof(DWORD)) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        pp_copy(OutputBuffer, &g_platform_role, sizeof(DWORD));
        return STATUS_SUCCESS;
    }
    if (InformationLevel == SystemReserveHiberFile) {
        if (!InputBuffer || InputBufferLength < 1u) {
            return STATUS_INVALID_PARAMETER;
        }
        g_caps.HiberFilePresent = ((const BYTE *)InputBuffer)[0] ? TRUE : FALSE;
        return STATUS_SUCCESS;
    }
    return STATUS_INVALID_INFO_CLASS;
}

WASM_EXPORT
NTSTATUS PowerInformationWithPrivileges(DWORD InformationLevel,
                                        const void *InputBuffer, ULONG InputBufferLength,
                                        void *OutputBuffer, ULONG OutputBufferLength) {
    return CallNtPowerInformation(InformationLevel, InputBuffer, InputBufferLength,
                                  OutputBuffer, OutputBufferLength);
}

WASM_EXPORT
BOOLEAN GetPwrCapabilities(void *lpspc) {
    pp_ensure_init();
    if (!lpspc) {
        return FALSE;
    }
    pp_copy(lpspc, &g_caps, sizeof(SYSTEM_POWER_CAPABILITIES));
    return TRUE;
}

WASM_EXPORT
BOOLEAN IsPwrSuspendAllowed(void) {
    pp_ensure_init();
    return (g_caps.SystemS1 || g_caps.SystemS2 || g_caps.SystemS3) ? TRUE : FALSE;
}

WASM_EXPORT
BOOLEAN IsPwrHibernateAllowed(void) {
    pp_ensure_init();
    return (g_caps.SystemS4 && g_caps.HiberFilePresent) ? TRUE : FALSE;
}

WASM_EXPORT
BOOLEAN IsPwrShutdownAllowed(void) {
    pp_ensure_init();
    return g_caps.SystemS5 ? TRUE : FALSE;
}

WASM_EXPORT
BOOLEAN CanUserWritePwrScheme(void) {
    return TRUE;
}

WASM_EXPORT
BOOLEAN SetSuspendState(BYTE bHibernate, BYTE bForce, BYTE bWakeupEventsDisabled) {
    pp_ensure_init();
    if (bHibernate) {
        if (!IsPwrHibernateAllowed()) {
            return FALSE;
        }
    } else {
        if (!IsPwrSuspendAllowed()) {
            return FALSE;
        }
    }
    g_last_suspend_hibernate = bHibernate ? 1u : 0u;
    g_last_suspend_force = bForce ? 1u : 0u;
    g_last_suspend_wake_disabled = bWakeupEventsDisabled ? 1u : 0u;
    g_suspend_count++;
    return TRUE;
}

WASM_EXPORT
BOOLEAN GetPwrDiskSpindownRange(UINT *puiMax, UINT *puiMin) {
    if (!puiMax || !puiMin) {
        return FALSE;
    }
    *puiMax = 3600u;
    *puiMin = 3u;
    return TRUE;
}

WASM_EXPORT
DWORD PowerDeterminePlatformRole(void) {
    pp_ensure_init();
    return g_platform_role;
}

WASM_EXPORT
DWORD PowerDeterminePlatformRoleEx(ULONG Version) {
    (void)Version;
    pp_ensure_init();
    return g_platform_role;
}

WASM_EXPORT
DWORD PowerSettingAccessCheck(DWORD AccessFlags, const GUID *PowerGuid) {
    (void)AccessFlags;
    (void)PowerGuid;
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerSettingAccessCheckEx(DWORD AccessFlags, const GUID *PowerGuid, DWORD AccessType) {
    (void)AccessFlags;
    (void)PowerGuid;
    (void)AccessType;
    return ERROR_SUCCESS;
}

/* ---- Legacy XP scheme ID helpers ---- */

WASM_EXPORT
BOOLEAN GetActivePwrScheme(UINT *puiID) {
    pp_ensure_init();
    if (!puiID) {
        return FALSE;
    }
    *puiID = g_active_scheme_idx;
    return TRUE;
}

WASM_EXPORT
BOOLEAN SetActivePwrScheme(UINT uiID, const void *lpGlobalPowerPolicy,
                           const void *lpPowerPolicy) {
    (void)lpGlobalPowerPolicy;
    (void)lpPowerPolicy;
    pp_ensure_init();
    if (uiID >= MAX_SCHEMES || !g_schemes[uiID].used) {
        return FALSE;
    }
    g_active_scheme_idx = uiID;
    return TRUE;
}

/* ---- Power notification registration ---- */

WASM_EXPORT
DWORD PowerRegisterForEffectivePowerModeNotifications(ULONG Version,
                                                      uint32_t Callback,
                                                      uint32_t Context,
                                                      uint32_t *RegistrationHandle) {
    DWORD i;
    pp_ensure_init();
    if (!RegistrationHandle || Callback == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < MAX_NOTIFICATIONS; i++) {
        if (!g_notifications[i].used) {
            g_notifications[i].used = 1u;
            g_notifications[i].kind = 1u;
            g_notifications[i].version_or_flags = Version;
            g_notifications[i].callback = Callback;
            g_notifications[i].context = Context;
            *RegistrationHandle = i + 1u;
            g_next_notify_handle++;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT
DWORD PowerUnregisterFromEffectivePowerModeNotifications(uint32_t RegistrationHandle) {
    DWORD idx;
    pp_ensure_init();
    if (RegistrationHandle == 0u || RegistrationHandle > MAX_NOTIFICATIONS) {
        return ERROR_INVALID_HANDLE;
    }
    idx = RegistrationHandle - 1u;
    if (!g_notifications[idx].used || g_notifications[idx].kind != 1u) {
        return ERROR_INVALID_HANDLE;
    }
    pp_zero(&g_notifications[idx], sizeof(PP_NOTIFY));
    return ERROR_SUCCESS;
}

WASM_EXPORT
DWORD PowerRegisterSuspendResumeNotification(DWORD Flags, HANDLE Recipient,
                                             HPOWERNOTIFY *RegistrationHandle) {
    DWORD i;
    pp_ensure_init();
    if (!RegistrationHandle) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < MAX_NOTIFICATIONS; i++) {
        if (!g_notifications[i].used) {
            g_notifications[i].used = 1u;
            g_notifications[i].kind = 2u;
            g_notifications[i].version_or_flags = Flags;
            g_notifications[i].callback = Recipient;
            g_notifications[i].context = 0u;
            *RegistrationHandle = i + 1u;
            g_next_notify_handle++;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT
DWORD PowerUnregisterSuspendResumeNotification(HPOWERNOTIFY RegistrationHandle) {
    DWORD idx;
    pp_ensure_init();
    if (RegistrationHandle == 0u || RegistrationHandle > MAX_NOTIFICATIONS) {
        return ERROR_INVALID_HANDLE;
    }
    idx = RegistrationHandle - 1u;
    if (!g_notifications[idx].used || g_notifications[idx].kind != 2u) {
        return ERROR_INVALID_HANDLE;
    }
    pp_zero(&g_notifications[idx], sizeof(PP_NOTIFY));
    return ERROR_SUCCESS;
}

/* ---- Standalone wasm state / scratch helpers ---- */

WASM_EXPORT
void PowrProfReset(void) {
    g_initialized = 0u;
    pp_ensure_init();
}

WASM_EXPORT
void PowrProfSetBatteryState(BYTE acOnline, BYTE batteryPresent,
                             BYTE charging, BYTE discharging,
                             DWORD maxCapacity, DWORD remainingCapacity,
                             LONG rate, DWORD estimatedTime) {
    pp_ensure_init();
    g_battery.AcOnLine = acOnline ? TRUE : FALSE;
    g_battery.BatteryPresent = batteryPresent ? TRUE : FALSE;
    g_battery.Charging = charging ? TRUE : FALSE;
    g_battery.Discharging = discharging ? TRUE : FALSE;
    g_battery.MaxCapacity = maxCapacity;
    g_battery.RemainingCapacity = remainingCapacity;
    g_battery.Rate = rate;
    g_battery.EstimatedTime = estimatedTime;
    g_caps.SystemBatteriesPresent = g_battery.BatteryPresent;
}

WASM_EXPORT
void PowrProfSetCapabilities(BYTE s1, BYTE s2, BYTE s3, BYTE s4, BYTE s5,
                             BYTE hiberFilePresent) {
    pp_ensure_init();
    g_caps.SystemS1 = s1 ? TRUE : FALSE;
    g_caps.SystemS2 = s2 ? TRUE : FALSE;
    g_caps.SystemS3 = s3 ? TRUE : FALSE;
    g_caps.SystemS4 = s4 ? TRUE : FALSE;
    g_caps.SystemS5 = s5 ? TRUE : FALSE;
    g_caps.HiberFilePresent = hiberFilePresent ? TRUE : FALSE;
}

WASM_EXPORT
void PowrProfSetProcessorInfo(DWORD index, DWORD maxMhz, DWORD currentMhz,
                              DWORD mhzLimit, DWORD maxIdleState,
                              DWORD currentIdleState) {
    pp_ensure_init();
    if (index >= MAX_PROCESSORS) {
        return;
    }
    g_processors[index].Number = index;
    g_processors[index].MaxMhz = maxMhz;
    g_processors[index].CurrentMhz = currentMhz;
    g_processors[index].MhzLimit = mhzLimit;
    g_processors[index].MaxIdleState = maxIdleState;
    g_processors[index].CurrentIdleState = currentIdleState;
    if (index + 1u > g_processor_count) {
        g_processor_count = index + 1u;
    }
}

WASM_EXPORT
void PowrProfSetPlatformRole(DWORD role) {
    pp_ensure_init();
    if (role < PlatformRoleMaximum) {
        g_platform_role = role;
    }
}

WASM_EXPORT
DWORD PowrProfGetLastSuspendState(DWORD *pHibernate, DWORD *pForce,
                                  DWORD *pWakeDisabled) {
    pp_ensure_init();
    if (pHibernate) {
        *pHibernate = g_last_suspend_hibernate;
    }
    if (pForce) {
        *pForce = g_last_suspend_force;
    }
    if (pWakeDisabled) {
        *pWakeDisabled = g_last_suspend_wake_disabled;
    }
    return g_suspend_count;
}

WASM_EXPORT
void *PowrProfAlloc(DWORD size) {
    DWORD aligned = (size + 7u) & ~7u;
    void *ptr;
    if (aligned == 0u) {
        aligned = 8u;
    }
    if (g_scratch_offset + aligned > SCRATCH_POOL_BYTES) {
        g_scratch_offset = 0u;
    }
    if (aligned > SCRATCH_POOL_BYTES) {
        return NULL;
    }
    ptr = &g_scratch_pool[g_scratch_offset];
    g_scratch_offset += aligned;
    return ptr;
}
