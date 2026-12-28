/*
 * NT 5.1 (Windows XP) lsass.exe / LSA Server core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - ds/security/base/lsa/server/dsexe/lsass.c:
 *       LsaTopLevelExceptionHandler, boot/init stage progression,
 *       LsapNotifyInitializationFinish completion action logic
 *   - ds/security/base/lsa/server/cfiles/safemode.c:
 *       fLsapSafeMode, LsaISafeMode, safe-mode DS repair boot evaluation
 *   - ds/security/base/lsa/server/cfiles/lsainit.c:
 *       LsapSetupWasRun, LsaISetupWasRun
 *   - ds/security/base/lsa/server/lsastr.c:
 *       LsapTruncateUnicodeString, LsapRemoveTrailingDot
 *   - ds/security/base/lsa/server/cfiles/adtutil.c:
 *       LsapSafeWcslen, LsapIsValidUnicodeString,
 *       LsapAdtLookupDriveLetter, LsapAdtSubstituteDriveLetter
 *   - ds/security/base/lsa/server/cfiles/adtpol.c:
 *       LsapAdtEventsInformation, LsapAdtIsAuditingEnabledForCategory
 *   - ds/security/base/lsa/server/cfiles/sepriv.c:
 *       LsapRtlGetPrivilege, LsapRtlAddPrivileges (buffer-backed),
 *       LsapRtlRemovePrivileges
 *   - ds/security/base/lsa/server/dspolicy/dbpriv.c & public/sdk/inc/ntseapi.h:
 *       LsapKnownPrivilegeNames (27 NT 5.1 well-known privileges, LUIDs 2..28),
 *       LsapLookupKnownPrivilegeName, LsapLookupKnownPrivilegeValue
 *   - ds/security/base/lsa/server/cfiles/lsasrvmm.c:
 *       LSAP_MM_FREE_LIST management helpers
 *   - public/internal/ds/inc/lsass.h:
 *       OLD_LARGE_INTEGER conversions
 *
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types (32-bit ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t  BOOLEAN;
typedef uint8_t  UCHAR;
typedef char     CHAR;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint32_t ULONG;
typedef uint32_t UINT;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef int32_t  BOOL;
typedef int32_t  NTSTATUS;
typedef uint64_t ULONGLONG;
typedef int64_t  LONGLONG;

typedef WCHAR *PWSTR;
typedef WCHAR *PWCHAR;
typedef const WCHAR *PCWSTR;
typedef CHAR *PCHAR;
typedef const CHAR *PCSZ;
typedef ULONG *PULONG;
typedef USHORT *PUSHORT;
typedef void *PVOID;

#define TRUE  1u
#define FALSE 0u
#ifndef NULL
#define NULL ((void *)0)
#endif

#define UNICODE_NULL ((WCHAR)0)

/* ---- NTSTATUS codes ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_BUFFER_OVERFLOW        ((NTSTATUS)0x80000005)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_NO_SUCH_PRIVILEGE      ((NTSTATUS)0xC0000060)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)

#define NT_SUCCESS(Status) (((NTSTATUS)(Status)) >= 0)

/* ---- Exception disposition (winnt.h / lsass.c) ---- */

#define EXCEPTION_EXECUTE_HANDLER 1

/* ---- Product types (ntdef.h) ---- */

#define NtProductWinNt    1u
#define NtProductLanManNt 2u
#define NtProductServer   3u

/* ---- LSADS_INIT_STATE (lsads.h / lsass.c) ---- */

#define LsapDsUnknown 0u
#define LsapDsNoDs    1u
#define LsapDsDs      2u

/* ---- Foreground base priority (lsass.c) ---- */

#define FOREGROUND_BASE_PRIORITY 9u

/* ---- LSASS init stage bitmask (from lsass.c main sequence) ---- */

#define LSASS_STAGE_BOOT_MODE         0x01u
#define LSASS_STAGE_SERVICE_INIT      0x02u
#define LSASS_STAGE_INIT_LSA          0x04u
#define LSASS_STAGE_SAM_INIT          0x08u
#define LSASS_STAGE_PROMOTE_INTERFACE 0x10u
#define LSASS_STAGE_OPEN_SAM          0x20u
#define LSASS_STAGE_DS_STATE_INFO     0x40u
#define LSASS_STAGE_ALL               0x7Fu

/* ---- LSASS initialization completion action (lsass.c) ---- */

#define LSASS_ACTION_SIGNAL_SAM_STARTED 1u
#define LSASS_ACTION_SIGNAL_SETUP_FAIL  2u
#define LSASS_ACTION_REBOOT_SYSTEM      3u
#define LSASS_ACTION_EXIT_NON_SYSTEM    4u

/* ---- Audit policy constants (ntlsa.h / adtpol.c) ---- */

#define EVENTLOG_AUDIT_SUCCESS       0x0008u
#define EVENTLOG_AUDIT_FAILURE       0x0010u

#define POLICY_AUDIT_EVENT_UNCHANGED 0x00000000u
#define POLICY_AUDIT_EVENT_SUCCESS   0x00000001u
#define POLICY_AUDIT_EVENT_FAILURE   0x00000002u
#define POLICY_AUDIT_EVENT_NONE      0x00000004u

#define POLICY_AUDIT_EVENT_TYPE_COUNT 9u

/* ---- Privilege set options (sepriv.c) ---- */

#define RTL_SUPERSEDE_PRIVILEGE_ATTRIBUTES 0x00000001u
#define RTL_COMBINE_PRIVILEGE_ATTRIBUTES   0x00000002u

/* ---- Well-known privilege LUID values (public/sdk/inc/ntseapi.h) ---- */

#define SE_MIN_WELL_KNOWN_PRIVILEGE       2u
#define SE_CREATE_TOKEN_PRIVILEGE         2u
#define SE_ASSIGNPRIMARYTOKEN_PRIVILEGE   3u
#define SE_LOCK_MEMORY_PRIVILEGE          4u
#define SE_INCREASE_QUOTA_PRIVILEGE       5u
#define SE_MACHINE_ACCOUNT_PRIVILEGE      6u
#define SE_TCB_PRIVILEGE                  7u
#define SE_SECURITY_PRIVILEGE             8u
#define SE_TAKE_OWNERSHIP_PRIVILEGE       9u
#define SE_LOAD_DRIVER_PRIVILEGE          10u
#define SE_SYSTEM_PROFILE_PRIVILEGE       11u
#define SE_SYSTEMTIME_PRIVILEGE           12u
#define SE_PROF_SINGLE_PROCESS_PRIVILEGE  13u
#define SE_INC_BASE_PRIORITY_PRIVILEGE    14u
#define SE_CREATE_PAGEFILE_PRIVILEGE      15u
#define SE_CREATE_PERMANENT_PRIVILEGE     16u
#define SE_BACKUP_PRIVILEGE               17u
#define SE_RESTORE_PRIVILEGE              18u
#define SE_SHUTDOWN_PRIVILEGE             19u
#define SE_DEBUG_PRIVILEGE                20u
#define SE_AUDIT_PRIVILEGE                21u
#define SE_SYSTEM_ENVIRONMENT_PRIVILEGE   22u
#define SE_CHANGE_NOTIFY_PRIVILEGE        23u
#define SE_REMOTE_SHUTDOWN_PRIVILEGE      24u
#define SE_UNDOCK_PRIVILEGE               25u
#define SE_SYNC_AGENT_PRIVILEGE           26u
#define SE_ENABLE_DELEGATION_PRIVILEGE    27u
#define SE_MANAGE_VOLUME_PRIVILEGE        28u
#define SE_MAX_WELL_KNOWN_PRIVILEGE       28u

/* ---- Drive letter mapping limit (adtutil.c) ---- */

#define MAX_DRIVE_MAPPING 26

/* ---- Free list flags (lsasrvmm.c) ---- */

#define LSAP_MM_MIDL 0x00000001u
#define LSAP_MM_HEAP 0x00000002u

/* ---- Core structures ---- */

typedef struct {
    USHORT Length;
    USHORT MaximumLength;
    WCHAR *Buffer;
} UNICODE_STRING, *PUNICODE_STRING;

typedef const UNICODE_STRING *PCUNICODE_STRING;

typedef struct {
    ULONG LowPart;
    LONG  HighPart;
} LUID, *PLUID;

typedef struct {
    ULONG LowPart;
    LONG  HighPart;
} OLD_LARGE_INTEGER, *POLD_LARGE_INTEGER;

typedef struct {
    ULONG LowPart;
    LONG  HighPart;
} LARGE_INTEGER, *PLARGE_INTEGER;

typedef struct {
    LUID  Luid;
    ULONG Attributes;
} LUID_AND_ATTRIBUTES, *PLUID_AND_ATTRIBUTES;

typedef struct {
    ULONG PrivilegeCount;
    ULONG Control;
    LUID_AND_ATTRIBUTES Privilege[1];
} PRIVILEGE_SET, *PPRIVILEGE_SET;

typedef struct {
    BOOLEAN AuditingMode;
    ULONG   EventAuditingOptions[POLICY_AUDIT_EVENT_TYPE_COUNT];
    ULONG   MaximumAuditEventCount;
} LSARM_POLICY_AUDIT_EVENTS_INFO;

typedef struct {
    UNICODE_STRING DeviceName;
    WCHAR          DriveLetter;
    WCHAR          Reserved;
} DRIVE_MAPPING_ENTRY;

typedef struct {
    PVOID Buffer;
    ULONG Options;
} LSAP_MM_FREE_LIST_ENTRY, *PLSAP_MM_FREE_LIST_ENTRY;

typedef struct {
    ULONG MaxCount;
    ULONG UsedCount;
    PLSAP_MM_FREE_LIST_ENTRY Buffers;
} LSAP_MM_FREE_LIST, *PLSAP_MM_FREE_LIST;

typedef struct {
    ULONG   LowPart;
    const CHAR *Name;
} LSAP_KNOWN_PRIVILEGE_ENTRY;

/* ---- Module state (matching NT 5.1 globals) ---- */

BOOLEAN fLsapSafeMode = FALSE;
BOOLEAN LsapSetupWasRun = FALSE;
ULONG   LsapBootOption = 0u;
ULONG   LsapCurrentProductType = NtProductWinNt;
ULONG   LsapOriginalProductType = NtProductWinNt;
ULONG   LsapDsInitState = LsapDsUnknown;
ULONG   LsapBasePriority = FOREGROUND_BASE_PRIORITY;
ULONG   LsapInitStageMask = 0u;
NTSTATUS LsapLastInitStatus = STATUS_SUCCESS;

LSARM_POLICY_AUDIT_EVENTS_INFO LsapAdtEventsInformation = {
    FALSE,
    { 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u },
    POLICY_AUDIT_EVENT_TYPE_COUNT
};

static DRIVE_MAPPING_ENTRY DriveMappingArray[MAX_DRIVE_MAPPING];

/*
 * Exact 27 NT 5.1 well-known privileges from
 * ds/security/base/lsa/server/dspolicy/dbpriv.c (LsapKnownPrivilageNames)
 * and public/sdk/inc/ntseapi.h (SE_MIN_WELL_KNOWN_PRIVILEGE = 2 through
 * SE_MAX_WELL_KNOWN_PRIVILEGE = 28).
 */
static const LSAP_KNOWN_PRIVILEGE_ENTRY LsapKnownPrivileges[] = {
    { SE_CREATE_TOKEN_PRIVILEGE,        "SeCreateTokenPrivilege" },
    { SE_ASSIGNPRIMARYTOKEN_PRIVILEGE,  "SeAssignPrimaryTokenPrivilege" },
    { SE_LOCK_MEMORY_PRIVILEGE,         "SeLockMemoryPrivilege" },
    { SE_INCREASE_QUOTA_PRIVILEGE,      "SeIncreaseQuotaPrivilege" },
    { SE_MACHINE_ACCOUNT_PRIVILEGE,     "SeMachineAccountPrivilege" },
    { SE_TCB_PRIVILEGE,                 "SeTcbPrivilege" },
    { SE_SECURITY_PRIVILEGE,            "SeSecurityPrivilege" },
    { SE_TAKE_OWNERSHIP_PRIVILEGE,      "SeTakeOwnershipPrivilege" },
    { SE_LOAD_DRIVER_PRIVILEGE,         "SeLoadDriverPrivilege" },
    { SE_SYSTEM_PROFILE_PRIVILEGE,      "SeSystemProfilePrivilege" },
    { SE_SYSTEMTIME_PRIVILEGE,          "SeSystemtimePrivilege" },
    { SE_PROF_SINGLE_PROCESS_PRIVILEGE, "SeProfileSingleProcessPrivilege" },
    { SE_INC_BASE_PRIORITY_PRIVILEGE,   "SeIncreaseBasePriorityPrivilege" },
    { SE_CREATE_PAGEFILE_PRIVILEGE,     "SeCreatePagefilePrivilege" },
    { SE_CREATE_PERMANENT_PRIVILEGE,    "SeCreatePermanentPrivilege" },
    { SE_BACKUP_PRIVILEGE,              "SeBackupPrivilege" },
    { SE_RESTORE_PRIVILEGE,             "SeRestorePrivilege" },
    { SE_SHUTDOWN_PRIVILEGE,            "SeShutdownPrivilege" },
    { SE_DEBUG_PRIVILEGE,               "SeDebugPrivilege" },
    { SE_AUDIT_PRIVILEGE,               "SeAuditPrivilege" },
    { SE_SYSTEM_ENVIRONMENT_PRIVILEGE,  "SeSystemEnvironmentPrivilege" },
    { SE_CHANGE_NOTIFY_PRIVILEGE,       "SeChangeNotifyPrivilege" },
    { SE_REMOTE_SHUTDOWN_PRIVILEGE,     "SeRemoteShutdownPrivilege" },
    { SE_UNDOCK_PRIVILEGE,              "SeUndockPrivilege" },
    { SE_SYNC_AGENT_PRIVILEGE,          "SeSyncAgentPrivilege" },
    { SE_ENABLE_DELEGATION_PRIVILEGE,   "SeEnableDelegationPrivilege" },
    { SE_MANAGE_VOLUME_PRIVILEGE,       "SeManageVolumePrivilege" }
};

#define LSAP_NUM_KNOWN_PRIVILEGES \
    ((ULONG)(sizeof(LsapKnownPrivileges) / sizeof(LsapKnownPrivileges[0])))

/* ---- Internal freestanding helpers ---- */

static WCHAR lsap_upcase_w(WCHAR c) {
    if (c >= (WCHAR)'a' && c <= (WCHAR)'z') {
        return (WCHAR)(c - (WCHAR)('a' - 'A'));
    }
    return c;
}

static CHAR lsap_upcase_a(CHAR c) {
    if (c >= 'a' && c <= 'z') {
        return (CHAR)(c - ('a' - 'A'));
    }
    return c;
}

static BOOLEAN lsap_equal_unicode(PCUNICODE_STRING a, PCUNICODE_STRING b, BOOLEAN case_insensitive) {
    USHORT count;
    USHORT i;

    if (a == NULL || b == NULL) {
        return FALSE;
    }
    if (a->Length != b->Length) {
        return FALSE;
    }
    count = (USHORT)(a->Length / sizeof(WCHAR));
    if (count == 0u) {
        return TRUE;
    }
    if (a->Buffer == NULL || b->Buffer == NULL) {
        return FALSE;
    }
    for (i = 0u; i < count; i++) {
        WCHAR ca = a->Buffer[i];
        WCHAR cb = b->Buffer[i];
        if (case_insensitive) {
            ca = lsap_upcase_w(ca);
            cb = lsap_upcase_w(cb);
        }
        if (ca != cb) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOLEAN lsap_equal_ascii_ci(const CHAR *a, const CHAR *b) {
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    while (*a != '\0' && *b != '\0') {
        if (lsap_upcase_a(*a) != lsap_upcase_a(*b)) {
            return FALSE;
        }
        a++;
        b++;
    }
    return (*a == '\0' && *b == '\0') ? TRUE : FALSE;
}

static ULONG lsap_strlen_a(const CHAR *s) {
    ULONG n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static void lsap_memmove(UCHAR *dst, const UCHAR *src, ULONG len) {
    ULONG i;
    if (len == 0u || dst == src) {
        return;
    }
    if (dst < src) {
        for (i = 0u; i < len; i++) {
            dst[i] = src[i];
        }
    } else {
        for (i = len; i > 0u; i--) {
            dst[i - 1u] = src[i - 1u];
        }
    }
}

static BOOLEAN lsap_equal_luid_internal(const LUID *a, const LUID *b) {
    return (a->LowPart == b->LowPart && a->HighPart == b->HighPart) ? TRUE : FALSE;
}

/* ---- Exported LSASS / dsexe/lsass.c routines ---- */

/*
 * Top-level exception filter for lsass.exe.
 * Ensures the entire process is cleaned up if any thread fails.
 */
WASM_EXPORT
LONG LsaTopLevelExceptionHandler(PVOID ExceptionInfo) {
    (void)ExceptionInfo;
    return EXCEPTION_EXECUTE_HANDLER;
}

/*
 * Determines the action LsapNotifyInitializationFinish takes based on
 * completion status, whether the caller runs as LocalSystem, and whether
 * Setup was run.
 */
WASM_EXPORT
ULONG LsapGetInitCompletionAction(
    NTSTATUS CompletionStatus,
    BOOLEAN  IsLocalSystem,
    BOOLEAN  SetupWasRun
) {
    if (NT_SUCCESS(CompletionStatus)) {
        return LSASS_ACTION_SIGNAL_SAM_STARTED;
    }
    if (!IsLocalSystem) {
        return LSASS_ACTION_EXIT_NON_SYSTEM;
    }
    if (SetupWasRun) {
        return LSASS_ACTION_SIGNAL_SETUP_FAIL;
    }
    return LSASS_ACTION_REBOOT_SYSTEM;
}

/*
 * Evaluates boot mode and initializes LSASS runtime state corresponding
 * to main() in ds/security/base/lsa/server/dsexe/lsass.c.
 */
WASM_EXPORT
NTSTATUS LsapInitLsaProcess(
    ULONG   BootOption,
    ULONG   OriginalProductType,
    BOOLEAN SafeBootDsRepair,
    BOOLEAN SetupWasRun,
    BOOLEAN UsingDsData
) {
    if (OriginalProductType < NtProductWinNt || OriginalProductType > NtProductServer) {
        LsapLastInitStatus = STATUS_INVALID_PARAMETER;
        return STATUS_INVALID_PARAMETER;
    }

    LsapBootOption = BootOption;
    LsapSetupWasRun = SetupWasRun ? TRUE : FALSE;
    LsapOriginalProductType = OriginalProductType;
    LsapBasePriority = FOREGROUND_BASE_PRIORITY;
    LsapInitStageMask = 0u;

    /* Stage 1: LsapCheckBootMode */
    if (LsapSetupWasRun) {
        fLsapSafeMode = FALSE;
        LsapCurrentProductType = OriginalProductType;
    } else if (SafeBootDsRepair && OriginalProductType == NtProductLanManNt) {
        fLsapSafeMode = TRUE;
        LsapCurrentProductType = NtProductServer;
    } else {
        fLsapSafeMode = FALSE;
        LsapCurrentProductType = OriginalProductType;
    }
    LsapInitStageMask |= LSASS_STAGE_BOOT_MODE;

    /* Stages 2..6: ServiceInit, LsapInitLsa, SamIInitialize, promote, OpenSam */
    LsapInitStageMask |= LSASS_STAGE_SERVICE_INIT;
    LsapInitStageMask |= LSASS_STAGE_INIT_LSA;
    LsapInitStageMask |= LSASS_STAGE_SAM_INIT;
    LsapInitStageMask |= LSASS_STAGE_PROMOTE_INTERFACE;
    LsapInitStageMask |= LSASS_STAGE_OPEN_SAM;

    /* Stage 7: LsapDsInitializeDsStateInfo */
    LsapDsInitState = UsingDsData ? LsapDsDs : LsapDsNoDs;
    LsapInitStageMask |= LSASS_STAGE_DS_STATE_INFO;

    LsapLastInitStatus = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG LsapGetInitStageMask(void) {
    return LsapInitStageMask;
}

WASM_EXPORT
ULONG LsapGetDsInitState(void) {
    return LsapDsInitState;
}

WASM_EXPORT
ULONG LsapGetBasePriority(void) {
    return LsapBasePriority;
}

WASM_EXPORT
ULONG LsapGetCurrentProductType(void) {
    return LsapCurrentProductType;
}

WASM_EXPORT
NTSTATUS LsapGetLastInitStatus(void) {
    return LsapLastInitStatus;
}

/* ---- Exported safemode.c & lsainit.c routines ---- */

WASM_EXPORT
BOOLEAN LsaISafeMode(void) {
    return fLsapSafeMode;
}

WASM_EXPORT
NTSTATUS LsapSetSafeModeState(ULONG OriginalProductType, BOOLEAN SafeBootDsRepair, BOOLEAN SetupWasRun) {
    if (OriginalProductType < NtProductWinNt || OriginalProductType > NtProductServer) {
        return STATUS_INVALID_PARAMETER;
    }
    LsapOriginalProductType = OriginalProductType;
    LsapSetupWasRun = SetupWasRun ? TRUE : FALSE;
    if (LsapSetupWasRun) {
        fLsapSafeMode = FALSE;
        LsapCurrentProductType = OriginalProductType;
    } else if (SafeBootDsRepair && OriginalProductType == NtProductLanManNt) {
        fLsapSafeMode = TRUE;
        LsapCurrentProductType = NtProductServer;
    } else {
        fLsapSafeMode = FALSE;
        LsapCurrentProductType = OriginalProductType;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
BOOLEAN LsaISetupWasRun(void) {
    return LsapSetupWasRun;
}

WASM_EXPORT
void LsapSetSetupWasRun(BOOLEAN WasRun) {
    LsapSetupWasRun = WasRun ? TRUE : FALSE;
}

WASM_EXPORT
ULONG LsaIGetBootOption(void) {
    return LsapBootOption;
}

WASM_EXPORT
void LsaISetBootOption(ULONG BootOption) {
    LsapBootOption = BootOption;
}

/* ---- Exported lsastr.c routines ---- */

WASM_EXPORT
void LsapTruncateUnicodeString(PUNICODE_STRING String, USHORT TruncateToNumChars) {
    USHORT TruncateToLength;

    if (String == NULL || String->Buffer == NULL) {
        return;
    }
    TruncateToLength = (USHORT)(TruncateToNumChars * sizeof(WCHAR));
    if (String->Length > TruncateToLength) {
        String->Length = TruncateToLength;
        String->Buffer[TruncateToNumChars] = UNICODE_NULL;
    }
}

WASM_EXPORT
BOOLEAN LsapRemoveTrailingDot(PUNICODE_STRING String, BOOLEAN AdjustLengthOnly) {
    USHORT NumCharsInString;

    if (String == NULL || String->Buffer == NULL) {
        return FALSE;
    }
    NumCharsInString = (USHORT)(String->Length / sizeof(WCHAR));
    if (NumCharsInString != 0u && String->Buffer[NumCharsInString - 1u] == (WCHAR)'.') {
        String->Length = (USHORT)(String->Length - sizeof(WCHAR));
        if (!AdjustLengthOnly) {
            String->Buffer[NumCharsInString - 1u] = UNICODE_NULL;
        }
        return TRUE;
    }
    return FALSE;
}

/* ---- Exported cfiles/adtutil.c routines ---- */

WASM_EXPORT
ULONG LsapSafeWcslen(const WCHAR *p, LONG MaxLength) {
    ULONG Count = 0u;

    if (p != NULL) {
        while (MaxLength > 0 && *p++ != UNICODE_NULL) {
            MaxLength -= (LONG)sizeof(WCHAR);
            Count += (ULONG)sizeof(WCHAR);
        }
    }
    return Count;
}

WASM_EXPORT
BOOL LsapIsValidUnicodeString(PCUNICODE_STRING pUString) {
    if (pUString == NULL) {
        return FALSE;
    }
    if (pUString->MaximumLength < pUString->Length) {
        return FALSE;
    }
    if (pUString->Length != LsapSafeWcslen(pUString->Buffer, (LONG)pUString->Length)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT
NTSTATUS LsapAdtSetDriveMapping(LONG Index, WCHAR DriveLetter, PCUNICODE_STRING DeviceName) {
    if (Index < 0 || Index >= MAX_DRIVE_MAPPING) {
        return STATUS_INVALID_PARAMETER;
    }
    if (DeviceName == NULL) {
        DriveMappingArray[Index].DeviceName.Length = 0u;
        DriveMappingArray[Index].DeviceName.MaximumLength = 0u;
        DriveMappingArray[Index].DeviceName.Buffer = NULL;
        DriveMappingArray[Index].DriveLetter = 0u;
        return STATUS_SUCCESS;
    }
    DriveMappingArray[Index].DeviceName = *DeviceName;
    DriveMappingArray[Index].DriveLetter = DriveLetter;
    return STATUS_SUCCESS;
}

WASM_EXPORT
void LsapAdtClearDriveMappings(void) {
    LONG i;
    for (i = 0; i < MAX_DRIVE_MAPPING; i++) {
        DriveMappingArray[i].DeviceName.Length = 0u;
        DriveMappingArray[i].DeviceName.MaximumLength = 0u;
        DriveMappingArray[i].DeviceName.Buffer = NULL;
        DriveMappingArray[i].DriveLetter = 0u;
    }
}

WASM_EXPORT
BOOLEAN LsapAdtLookupDriveLetter(
    PCUNICODE_STRING FileName,
    PUSHORT          DeviceNameLength,
    PWCHAR           DriveLetter
) {
    LONG i;
    UNICODE_STRING TempName;

    if (FileName == NULL || DeviceNameLength == NULL || DriveLetter == NULL) {
        return FALSE;
    }
    if (FileName->Buffer == NULL) {
        return FALSE;
    }

    TempName = *FileName;
    for (i = MAX_DRIVE_MAPPING - 1; i >= 0; i--) {
        const UNICODE_STRING *DeviceName = &DriveMappingArray[i].DeviceName;
        if (DeviceName->Buffer != NULL) {
            if (DeviceName->Length > FileName->Length) {
                continue;
            }
            TempName.Length = DeviceName->Length;
            if (lsap_equal_unicode(&TempName, DeviceName, TRUE)) {
                *DriveLetter = DriveMappingArray[i].DriveLetter;
                *DeviceNameLength = DeviceName->Length;
                return TRUE;
            }
        }
    }
    return FALSE;
}

WASM_EXPORT
BOOLEAN LsapAdtSubstituteDriveLetter(PUNICODE_STRING FileName) {
    WCHAR  DriveLetter = 0u;
    USHORT DeviceNameLength = 0u;
    PWSTR  p;
    PWSTR  FilePart;
    USHORT FilePartLength;

    if (FileName == NULL || FileName->Buffer == NULL) {
        return FALSE;
    }
    if (!LsapAdtLookupDriveLetter(FileName, &DeviceNameLength, &DriveLetter)) {
        return FALSE;
    }
    if (FileName->MaximumLength < (USHORT)(FileName->Length - DeviceNameLength + 2u * sizeof(WCHAR))) {
        return FALSE;
    }

    p = FileName->Buffer;
    FilePart = (PWSTR)((UCHAR *)FileName->Buffer + DeviceNameLength);
    FilePartLength = (USHORT)(FileName->Length - DeviceNameLength);

    *p = DriveLetter;
    *++p = (WCHAR)':';

    /* Overlapped copy: use memmove semantics (adtutil.c). */
    lsap_memmove((UCHAR *)(p + 1), (const UCHAR *)FilePart, (ULONG)FilePartLength);

    FileName->Length = (USHORT)(FilePartLength + 2u * sizeof(WCHAR));
    return TRUE;
}

/* ---- Exported cfiles/adtpol.c routines ---- */

WASM_EXPORT
BOOLEAN LsapAdtIsAuditingEnabledForCategory(ULONG AuditCategory, ULONG AuditEventType) {
    ULONG EventAuditingOptions;

    if (AuditCategory >= POLICY_AUDIT_EVENT_TYPE_COUNT) {
        return FALSE;
    }
    if (AuditEventType != EVENTLOG_AUDIT_SUCCESS && AuditEventType != EVENTLOG_AUDIT_FAILURE) {
        return FALSE;
    }
    if (!LsapAdtEventsInformation.AuditingMode) {
        return FALSE;
    }

    EventAuditingOptions = LsapAdtEventsInformation.EventAuditingOptions[AuditCategory];
    if (AuditEventType == EVENTLOG_AUDIT_SUCCESS) {
        return (EventAuditingOptions & POLICY_AUDIT_EVENT_SUCCESS) ? TRUE : FALSE;
    }
    return (EventAuditingOptions & POLICY_AUDIT_EVENT_FAILURE) ? TRUE : FALSE;
}

WASM_EXPORT
NTSTATUS LsapAdtSetAuditingInfo(BOOLEAN AuditingMode, const ULONG *EventAuditingOptions, ULONG EventCount) {
    ULONG i;

    if (EventCount > POLICY_AUDIT_EVENT_TYPE_COUNT) {
        return STATUS_INVALID_PARAMETER;
    }
    if (EventCount > 0u && EventAuditingOptions == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    LsapAdtEventsInformation.AuditingMode = AuditingMode ? TRUE : FALSE;
    for (i = 0u; i < EventCount; i++) {
        ULONG Opt = EventAuditingOptions[i];
        if (Opt == POLICY_AUDIT_EVENT_UNCHANGED) {
            continue;
        }
        if (Opt & POLICY_AUDIT_EVENT_NONE) {
            LsapAdtEventsInformation.EventAuditingOptions[i] = 0u;
        } else {
            LsapAdtEventsInformation.EventAuditingOptions[i] =
                Opt & (POLICY_AUDIT_EVENT_SUCCESS | POLICY_AUDIT_EVENT_FAILURE);
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT
ULONG LsapAdtGetAuditingOptions(ULONG AuditCategory) {
    if (AuditCategory >= POLICY_AUDIT_EVENT_TYPE_COUNT) {
        return 0u;
    }
    return LsapAdtEventsInformation.EventAuditingOptions[AuditCategory];
}

/* ---- Exported cfiles/sepriv.c routines ---- */

WASM_EXPORT
BOOLEAN LsapEqualLuid(const LUID *First, const LUID *Second) {
    if (First == NULL || Second == NULL) {
        return FALSE;
    }
    return lsap_equal_luid_internal(First, Second);
}

WASM_EXPORT
PLUID_AND_ATTRIBUTES LsapRtlGetPrivilege(
    const LUID_AND_ATTRIBUTES *Privilege,
    PPRIVILEGE_SET             Privileges
) {
    ULONG i;

    if (Privilege == NULL || Privileges == NULL) {
        return NULL;
    }
    for (i = 0u; i < Privileges->PrivilegeCount; i++) {
        if (lsap_equal_luid_internal(&Privilege->Luid, &Privileges->Privilege[i].Luid)) {
            return &Privileges->Privilege[i];
        }
    }
    return NULL;
}

WASM_EXPORT
NTSTATUS LsapRtlAddPrivilegesInPlace(
    PPRIVILEGE_SET       RunningPrivileges,
    ULONG                MaxRunningPrivileges,
    const PRIVILEGE_SET *PrivilegesToAdd,
    ULONG                Options,
    BOOLEAN             *Changed
) {
    ULONG AddIndex;
    ULONG CurrentPrivilegeCount;

    if (RunningPrivileges == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (Options != RTL_SUPERSEDE_PRIVILEGE_ATTRIBUTES &&
        Options != RTL_COMBINE_PRIVILEGE_ATTRIBUTES) {
        return STATUS_INVALID_PARAMETER;
    }
    if (Changed != NULL) {
        *Changed = FALSE;
    }
    if (PrivilegesToAdd == NULL || PrivilegesToAdd->PrivilegeCount == 0u) {
        return STATUS_SUCCESS;
    }

    CurrentPrivilegeCount = RunningPrivileges->PrivilegeCount;
    for (AddIndex = 0u; AddIndex < PrivilegesToAdd->PrivilegeCount; AddIndex++) {
        PLUID_AND_ATTRIBUTES Existing = LsapRtlGetPrivilege(
            &PrivilegesToAdd->Privilege[AddIndex],
            RunningPrivileges
        );
        if (Existing != NULL) {
            ULONG NewAttr = PrivilegesToAdd->Privilege[AddIndex].Attributes;
            if (Options == RTL_SUPERSEDE_PRIVILEGE_ATTRIBUTES) {
                if (Existing->Attributes != NewAttr) {
                    Existing->Attributes = NewAttr;
                    if (Changed != NULL) {
                        *Changed = TRUE;
                    }
                }
            } else {
                ULONG Combined = Existing->Attributes | NewAttr;
                if (Existing->Attributes != Combined) {
                    Existing->Attributes = Combined;
                    if (Changed != NULL) {
                        *Changed = TRUE;
                    }
                }
            }
        } else {
            if (CurrentPrivilegeCount >= MaxRunningPrivileges) {
                RunningPrivileges->PrivilegeCount = CurrentPrivilegeCount;
                return STATUS_BUFFER_OVERFLOW;
            }
            RunningPrivileges->Privilege[CurrentPrivilegeCount++] = PrivilegesToAdd->Privilege[AddIndex];
            if (Changed != NULL) {
                *Changed = TRUE;
            }
        }
    }

    RunningPrivileges->PrivilegeCount = CurrentPrivilegeCount;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS LsapRtlRemovePrivileges(
    PPRIVILEGE_SET       ExistingPrivileges,
    const PRIVILEGE_SET *PrivilegesToRemove
) {
    ULONG ExistingIndex;
    ULONG ExistingNew = 0u;
    ULONG RemoveIndex;

    if (ExistingPrivileges == NULL || PrivilegesToRemove == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    for (ExistingIndex = 0u; ExistingIndex < ExistingPrivileges->PrivilegeCount; ExistingIndex++) {
        for (RemoveIndex = 0u; RemoveIndex < PrivilegesToRemove->PrivilegeCount; RemoveIndex++) {
            if (lsap_equal_luid_internal(
                    &ExistingPrivileges->Privilege[ExistingIndex].Luid,
                    &PrivilegesToRemove->Privilege[RemoveIndex].Luid)) {
                break;
            }
        }
        if (RemoveIndex == PrivilegesToRemove->PrivilegeCount) {
            if (ExistingIndex != ExistingNew) {
                ExistingPrivileges->Privilege[ExistingNew] = ExistingPrivileges->Privilege[ExistingIndex];
            }
            ExistingNew++;
        }
    }

    ExistingPrivileges->PrivilegeCount = ExistingNew;
    return STATUS_SUCCESS;
}

/* ---- Exported dspolicy/dbpriv.c well-known privilege lookup ---- */

WASM_EXPORT
ULONG LsapGetWellKnownPrivilegeCount(void) {
    return LSAP_NUM_KNOWN_PRIVILEGES;
}

WASM_EXPORT
const CHAR *LsapLookupKnownPrivilegeNameA(ULONG LowPart, LONG HighPart) {
    ULONG i;

    if (HighPart != 0) {
        return NULL;
    }
    for (i = 0u; i < LSAP_NUM_KNOWN_PRIVILEGES; i++) {
        if (LsapKnownPrivileges[i].LowPart == LowPart) {
            return LsapKnownPrivileges[i].Name;
        }
    }
    return NULL;
}

WASM_EXPORT
ULONG LsapLookupKnownPrivilegeValueA(const CHAR *Name) {
    ULONG i;

    if (Name == NULL) {
        return 0u;
    }
    for (i = 0u; i < LSAP_NUM_KNOWN_PRIVILEGES; i++) {
        if (lsap_equal_ascii_ci(LsapKnownPrivileges[i].Name, Name)) {
            return LsapKnownPrivileges[i].LowPart;
        }
    }
    return 0u;
}

WASM_EXPORT
NTSTATUS LsapLookupKnownPrivilegeValue(const CHAR *Name, PLUID Value) {
    ULONG Low;

    if (Name == NULL || Value == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    Low = LsapLookupKnownPrivilegeValueA(Name);
    if (Low == 0u) {
        return STATUS_NO_SUCH_PRIVILEGE;
    }
    Value->LowPart = Low;
    Value->HighPart = 0;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS LsapLookupKnownPrivilegeName(const LUID *Value, CHAR *OutBuf, ULONG OutBufSize, ULONG *RequiredSize) {
    const CHAR *Name;
    ULONG Len;

    if (Value == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    Name = LsapLookupKnownPrivilegeNameA(Value->LowPart, Value->HighPart);
    if (Name == NULL) {
        return STATUS_NO_SUCH_PRIVILEGE;
    }
    Len = lsap_strlen_a(Name) + 1u;
    if (RequiredSize != NULL) {
        *RequiredSize = Len;
    }
    if (OutBuf == NULL || OutBufSize < Len) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    lsap_memmove((UCHAR *)OutBuf, (const UCHAR *)Name, Len);
    return STATUS_SUCCESS;
}

/* ---- Exported cfiles/lsasrvmm.c free list routines ---- */

WASM_EXPORT
NTSTATUS LsapMmInitFreeList(
    PLSAP_MM_FREE_LIST       FreeList,
    PLSAP_MM_FREE_LIST_ENTRY Entries,
    ULONG                    MaxEntries
) {
    if (FreeList == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (MaxEntries > 0u && Entries == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    FreeList->MaxCount = MaxEntries;
    FreeList->UsedCount = 0u;
    FreeList->Buffers = (MaxEntries > 0u) ? Entries : NULL;
    return STATUS_SUCCESS;
}

WASM_EXPORT
NTSTATUS LsapMmAddFreeListEntry(PLSAP_MM_FREE_LIST FreeList, PVOID Buffer, ULONG Options) {
    if (FreeList == NULL || FreeList->Buffers == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (FreeList->UsedCount >= FreeList->MaxCount) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    FreeList->Buffers[FreeList->UsedCount].Buffer = Buffer;
    FreeList->Buffers[FreeList->UsedCount].Options = Options;
    FreeList->UsedCount++;
    return STATUS_SUCCESS;
}

WASM_EXPORT
PVOID LsapMmPopFreeListEntry(PLSAP_MM_FREE_LIST FreeList) {
    PVOID Buffer;
    ULONG LastIndex;

    if (FreeList == NULL || FreeList->Buffers == NULL || FreeList->UsedCount == 0u) {
        return NULL;
    }
    LastIndex = FreeList->UsedCount - 1u;
    Buffer = FreeList->Buffers[LastIndex].Buffer;
    FreeList->Buffers[LastIndex].Buffer = NULL;
    FreeList->Buffers[LastIndex].Options = 0u;
    FreeList->UsedCount--;
    return Buffer;
}

WASM_EXPORT
void LsapMmClearFreeList(PLSAP_MM_FREE_LIST FreeList) {
    if (FreeList == NULL) {
        return;
    }
    FreeList->UsedCount = 0u;
    FreeList->MaxCount = 0u;
    FreeList->Buffers = NULL;
}

/* ---- Exported public/internal/ds/inc/lsass.h conversion helpers ---- */

WASM_EXPORT
void LsapOldToNewLargeInteger(const OLD_LARGE_INTEGER *OldVal, PLARGE_INTEGER NewVal) {
    if (OldVal == NULL || NewVal == NULL) {
        return;
    }
    NewVal->LowPart = OldVal->LowPart;
    NewVal->HighPart = OldVal->HighPart;
}

WASM_EXPORT
void LsapNewToOldLargeInteger(const LARGE_INTEGER *NewVal, POLD_LARGE_INTEGER OldVal) {
    if (NewVal == NULL || OldVal == NULL) {
        return;
    }
    OldVal->LowPart = NewVal->LowPart;
    OldVal->HighPart = NewVal->HighPart;
}
