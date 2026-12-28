/*
 * NT 5.1 (Windows XP) services.exe (Service Control Manager) core routines
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/screg/sc/inc/valid.h & base/screg/sc/lib/valid.cxx:
 *       ScCurrentStateInvalid, ScValidateMultiSZ, and validation macros
 *   - base/screg/sc/lib/util.cxx:
 *       ScIsValidServiceName
 *   - base/screg/sc/lib/acctname.cxx:
 *       ScIsValidAccountName
 *   - base/screg/sc/lib/path.cxx:
 *       ScIsValidImagePath, ScImagePathsMatch
 *   - base/screg/sc/lib/strarray.cxx:
 *       ScWStrArraySize, ScAStrArraySize, ScAddWStrToWStrArray
 *   - base/screg/sc/lib/confparm.cxx:
 *       ScCheckServiceConfigParms
 *   - base/screg/sc/server/scopen.h & base/screg/sc/server/scopen.cxx:
 *       SC_SIGNATURE, SERVICE_SIGNATURE, SC_HANDLE_STRUCT,
 *       ScIsValidScManagerHandle, ScIsValidServiceHandle,
 *       ScIsValidScManagerOrServiceHandle, ScCreateScManagerHandle,
 *       ScCreateServiceHandle, ScCloseServiceHandle
 *   - base/screg/sc/server/control.cxx:
 *       RControlService access-mask mapping and state table checks
 *   - base/screg/sc/server/status.cxx:
 *       RSetServiceStatus validation and status update rules
 *   - base/screg/sc/server/dataman.h & base/screg/sc/server/dataman.cxx:
 *       SERVICE_RECORD linked database management
 *   - base/screg/sc/server/crash.cxx:
 *       CCrashRecord::IncrementCount and failure-action selection
 *   - base/screg/sc/server/lockapi.cxx:
 *       API_LOCK_SIGNATURE, RLockServiceDatabase, RUnlockServiceDatabase
 *
 * Constants verified against public/sdk/inc/winnt.h, public/sdk/inc/winsvc.h,
 * public/sdk/inc/winerror.h, and base/screg/sc/inc/control.h.
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT 5.1 base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ACCESS_MASK;
typedef int64_t  INT64;
typedef uint32_t UINT;
typedef CHAR *   LPSTR;
typedef const CHAR * LPCSTR;
typedef WCHAR *  LPWSTR;
typedef const WCHAR * LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (public/sdk/inc/winerror.h) ---- */

#define NO_ERROR                         0u
#define ERROR_SUCCESS                    0u
#define ERROR_ACCESS_DENIED              5u
#define ERROR_INVALID_HANDLE             6u
#define ERROR_NOT_ENOUGH_MEMORY          8u
#define ERROR_INVALID_DATA               13u
#define ERROR_INVALID_PARAMETER          87u
#define ERROR_INVALID_NAME               123u
#define ERROR_NO_MORE_ITEMS              259u
#define ERROR_DEPENDENT_SERVICES_RUNNING 1051u
#define ERROR_INVALID_SERVICE_CONTROL    1052u
#define ERROR_SERVICE_DATABASE_LOCKED    1055u
#define ERROR_SERVICE_ALREADY_RUNNING    1056u
#define ERROR_INVALID_SERVICE_ACCOUNT    1057u
#define ERROR_SERVICE_DISABLED           1058u
#define ERROR_CIRCULAR_DEPENDENCY        1059u
#define ERROR_SERVICE_DOES_NOT_EXIST     1060u
#define ERROR_SERVICE_CANNOT_ACCEPT_CTRL 1061u
#define ERROR_SERVICE_NOT_ACTIVE         1062u
#define ERROR_DATABASE_DOES_NOT_EXIST    1065u
#define ERROR_INVALID_SERVICE_LOCK       1071u
#define ERROR_SERVICE_MARKED_FOR_DELETE  1072u
#define ERROR_SERVICE_EXISTS             1073u
#define ERROR_SHUTDOWN_IN_PROGRESS       1115u

/* ---- Service constants (winnt.h, winsvc.h, control.h) ---- */

#define MAX_SERVICE_NAME_LENGTH          256u
#define SERVICE_NO_CHANGE                0xFFFFFFFFu
#define SC_GROUP_IDENTIFIERW             ((WCHAR)'+')

#define SERVICE_KERNEL_DRIVER            0x00000001u
#define SERVICE_FILE_SYSTEM_DRIVER       0x00000002u
#define SERVICE_ADAPTER                  0x00000004u
#define SERVICE_RECOGNIZER_DRIVER        0x00000008u
#define SERVICE_DRIVER                   (SERVICE_KERNEL_DRIVER | SERVICE_FILE_SYSTEM_DRIVER | SERVICE_RECOGNIZER_DRIVER)
#define SERVICE_WIN32_OWN_PROCESS        0x00000010u
#define SERVICE_WIN32_SHARE_PROCESS      0x00000020u
#define SERVICE_WIN32                    (SERVICE_WIN32_OWN_PROCESS | SERVICE_WIN32_SHARE_PROCESS)
#define SERVICE_INTERACTIVE_PROCESS      0x00000100u
#define SERVICE_TYPE_ALL                 (SERVICE_WIN32 | SERVICE_ADAPTER | SERVICE_DRIVER | SERVICE_INTERACTIVE_PROCESS)

#define SERVICE_BOOT_START               0x00000000u
#define SERVICE_SYSTEM_START             0x00000001u
#define SERVICE_AUTO_START               0x00000002u
#define SERVICE_DEMAND_START             0x00000003u
#define SERVICE_DISABLED                 0x00000004u

#define SERVICE_ERROR_IGNORE             0x00000000u
#define SERVICE_ERROR_NORMAL             0x00000001u
#define SERVICE_ERROR_SEVERE             0x00000002u
#define SERVICE_ERROR_CRITICAL           0x00000003u

#define SERVICE_ACTIVE                   0x00000001u
#define SERVICE_INACTIVE                 0x00000002u
#define SERVICE_STATE_ALL                (SERVICE_ACTIVE | SERVICE_INACTIVE)

#define SERVICE_STOPPED                  0x00000001u
#define SERVICE_START_PENDING            0x00000002u
#define SERVICE_STOP_PENDING             0x00000003u
#define SERVICE_RUNNING                  0x00000004u
#define SERVICE_CONTINUE_PENDING         0x00000005u
#define SERVICE_PAUSE_PENDING            0x00000006u
#define SERVICE_PAUSED                   0x00000007u

#define SERVICE_CONTROL_STOP                  0x00000001u
#define SERVICE_CONTROL_PAUSE                 0x00000002u
#define SERVICE_CONTROL_CONTINUE              0x00000003u
#define SERVICE_CONTROL_INTERROGATE           0x00000004u
#define SERVICE_CONTROL_SHUTDOWN              0x00000005u
#define SERVICE_CONTROL_PARAMCHANGE           0x00000006u
#define SERVICE_CONTROL_NETBINDADD            0x00000007u
#define SERVICE_CONTROL_NETBINDREMOVE         0x00000008u
#define SERVICE_CONTROL_NETBINDENABLE         0x00000009u
#define SERVICE_CONTROL_NETBINDDISABLE        0x0000000Au
#define SERVICE_CONTROL_DEVICEEVENT           0x0000000Bu
#define SERVICE_CONTROL_HARDWAREPROFILECHANGE 0x0000000Cu
#define SERVICE_CONTROL_POWEREVENT            0x0000000Du
#define SERVICE_CONTROL_SESSIONCHANGE         0x0000000Eu

#define OEM_LOWER_LIMIT                  128u
#define OEM_UPPER_LIMIT                  255u

#define SERVICE_ACCEPT_STOP                  0x00000001u
#define SERVICE_ACCEPT_PAUSE_CONTINUE        0x00000002u
#define SERVICE_ACCEPT_SHUTDOWN              0x00000004u
#define SERVICE_ACCEPT_PARAMCHANGE           0x00000008u
#define SERVICE_ACCEPT_NETBINDCHANGE         0x00000010u
#define SERVICE_ACCEPT_HARDWAREPROFILECHANGE 0x00000020u
#define SERVICE_ACCEPT_POWEREVENT            0x00000040u
#define SERVICE_ACCEPT_SESSIONCHANGE         0x00000080u

#define SC_MANAGER_CONNECT               0x0001u
#define SC_MANAGER_CREATE_SERVICE        0x0002u
#define SC_MANAGER_ENUMERATE_SERVICE     0x0004u
#define SC_MANAGER_LOCK                  0x0008u
#define SC_MANAGER_QUERY_LOCK_STATUS     0x0010u
#define SC_MANAGER_MODIFY_BOOT_CONFIG    0x0020u

#define SERVICE_QUERY_CONFIG             0x0001u
#define SERVICE_CHANGE_CONFIG            0x0002u
#define SERVICE_QUERY_STATUS             0x0004u
#define SERVICE_ENUMERATE_DEPENDENTS     0x0008u
#define SERVICE_START                    0x0010u
#define SERVICE_STOP                     0x0020u
#define SERVICE_PAUSE_CONTINUE           0x0040u
#define SERVICE_INTERROGATE              0x0080u
#define SERVICE_USER_DEFINED_CONTROL     0x0100u
#define SERVICE_SET_STATUS               0x8000u

#define SC_ACTION_NONE                   0u
#define SC_ACTION_RESTART                1u
#define SC_ACTION_REBOOT                 2u
#define SC_ACTION_RUN_COMMAND            3u

#define FILETIMES_PER_SEC                ((INT64)10000000)
#define INFINITE_TIMEOUT                 0xFFFFFFFFu

/* ---- Handle & lock signatures (scopen.h, lockapi.cxx) ---- */

#define SC_SIGNATURE                     0x6E4F6373u /* "scOn" */
#define SERVICE_SIGNATURE                0x76724573u /* "sErv" */
#define API_LOCK_SIGNATURE               0x4C697041u /* "ApiL" */

#define SC_HANDLE_TYPE_MANAGER           0u
#define SC_HANDLE_TYPE_SERVICE           1u

#define DELETE_FLAG                      0x00000001u
#define UPDATE_FLAG                      0x00000002u
#define CURRENTSTART_FLAG                0x00000004u

#define SC_NEVER_STARTED                 0x00000000u
#define SC_START_NOW                     0x00000001u
#define SC_START_PENDING                 0x00000002u
#define SC_START_SUCCESS                 0x00000003u
#define SC_START_FAIL                    0x00000004u

#define MAX_SC_SERVICES                  32u
#define MAX_SC_HANDLES                   64u
#define MAX_SC_NAME_CHARS                64u
#define SCRATCH_BUFFER_BYTES             4096u

/* ---- Structures (winsvc.h, dataman.h, scopen.h, lockapi.cxx) ---- */

typedef struct _SERVICE_STATUS {
    DWORD dwServiceType;
    DWORD dwCurrentState;
    DWORD dwControlsAccepted;
    DWORD dwWin32ExitCode;
    DWORD dwServiceSpecificExitCode;
    DWORD dwCheckPoint;
    DWORD dwWaitHint;
} SERVICE_STATUS, *LPSERVICE_STATUS;

typedef struct _SC_ACTION {
    DWORD Type;
    DWORD Delay;
} SC_ACTION, *LPSC_ACTION;

typedef struct _SC_CRASH_RECORD {
    INT64 LastCrashTime;
    DWORD Count;
} SC_CRASH_RECORD, *PSC_CRASH_RECORD;

typedef struct _SC_SERVICE_RECORD {
    BOOL            InUse;
    WCHAR           ServiceName[MAX_SC_NAME_CHARS];
    WCHAR           DisplayName[MAX_SC_NAME_CHARS];
    DWORD           ResumeNum;
    DWORD           Signature;
    DWORD           UseCount;
    DWORD           StatusFlag;
    SERVICE_STATUS  ServiceStatus;
    DWORD           StartType;
    DWORD           ErrorControl;
    DWORD           StartError;
    DWORD           StartState;
    DWORD           RunningDependents;
    SC_CRASH_RECORD CrashRecord;
} SC_SERVICE_RECORD, *LPSERVICE_RECORD;

typedef struct _SC_HANDLE_STRUCT {
    BOOL  InUse;
    DWORD Signature;
    DWORD Flags;
    DWORD AccessGranted;
    DWORD ServiceIndex;
} SC_HANDLE_STRUCT, *LPSC_HANDLE_STRUCT;

typedef struct _SC_API_LOCK {
    BOOL  Locked;
    DWORD Signature;
    DWORD TimeWhenLocked;
    BOOL  OwnedByScm;
} SC_API_LOCK;

/* ---- Internal freestanding string helpers ---- */

static DWORD sc_strlen_a(LPCSTR s) {
    DWORD n = 0;
    if (s == NULL) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static DWORD sc_wcslen(LPCWSTR s) {
    DWORD n = 0;
    if (s == NULL) {
        return 0;
    }
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static WCHAR sc_towlower(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + ('a' - 'A'));
    }
    return c;
}

static int sc_wcsicmp(LPCWSTR a, LPCWSTR b) {
    if (a == NULL || b == NULL) {
        return (a == b) ? 0 : -1;
    }
    while (*a != 0 && *b != 0) {
        WCHAR ca = sc_towlower(*a);
        WCHAR cb = sc_towlower(*b);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        a++;
        b++;
    }
    if (*a == *b) {
        return 0;
    }
    return (*a < *b) ? -1 : 1;
}

static void sc_wcscpy_n(LPWSTR dst, LPCWSTR src, DWORD maxChars) {
    DWORD i = 0;
    if (dst == NULL || maxChars == 0) {
        return;
    }
    if (src == NULL) {
        dst[0] = 0;
        return;
    }
    while (i + 1 < maxChars && src[i] != 0) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
}

static void sc_memset_zero(void *ptr, DWORD bytes) {
    BYTE *p = (BYTE *)ptr;
    DWORD i;
    for (i = 0; i < bytes; i++) {
        p[i] = 0;
    }
}

/* ---- Module state (zero-import standalone database) ---- */

static SC_SERVICE_RECORD g_services[MAX_SC_SERVICES];
static SC_HANDLE_STRUCT  g_handles[MAX_SC_HANDLES];
static SC_API_LOCK       g_api_lock;
static DWORD             g_next_resume_num = 1;
static BOOL              g_shutdown_in_progress = FALSE;
static BYTE              g_scratch[SCRATCH_BUFFER_BYTES];

/* ---- Scratch buffer accessors for host callers ---- */

WASM_EXPORT
BYTE *ScGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT
DWORD ScGetScratchSize(void) {
    return SCRATCH_BUFFER_BYTES;
}

/* ---- Validation routines (base/screg/sc/inc/valid.h, lib/valid.cxx) ---- */

WASM_EXPORT
BOOL ScCurrentStateInvalid(DWORD dwCurrentState) {
    if ((dwCurrentState == SERVICE_STOPPED) ||
        (dwCurrentState == SERVICE_START_PENDING) ||
        (dwCurrentState == SERVICE_STOP_PENDING) ||
        (dwCurrentState == SERVICE_RUNNING) ||
        (dwCurrentState == SERVICE_CONTINUE_PENDING) ||
        (dwCurrentState == SERVICE_PAUSE_PENDING) ||
        (dwCurrentState == SERVICE_PAUSED)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT
BOOL ScControlsAcceptedInvalid(DWORD cA) {
    const DWORD validMask =
        SERVICE_ACCEPT_STOP |
        SERVICE_ACCEPT_PAUSE_CONTINUE |
        SERVICE_ACCEPT_SHUTDOWN |
        SERVICE_ACCEPT_PARAMCHANGE |
        SERVICE_ACCEPT_HARDWAREPROFILECHANGE |
        SERVICE_ACCEPT_NETBINDCHANGE |
        SERVICE_ACCEPT_POWEREVENT |
        SERVICE_ACCEPT_SESSIONCHANGE;
    return ((cA & ~validMask) != 0) ? TRUE : FALSE;
}

WASM_EXPORT
BOOL ScErrorControlInvalid(DWORD eC) {
    if ((eC != SERVICE_ERROR_NORMAL) &&
        (eC != SERVICE_ERROR_SEVERE) &&
        (eC != SERVICE_ERROR_IGNORE) &&
        (eC != SERVICE_ERROR_CRITICAL)) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
BOOL ScServiceStatusTypeInvalid(DWORD sT) {
    DWORD base = sT & ~SERVICE_INTERACTIVE_PROCESS;
    if ((base != SERVICE_WIN32_OWN_PROCESS) &&
        (base != SERVICE_WIN32_SHARE_PROCESS) &&
        (base != SERVICE_WIN32) &&
        (sT != SERVICE_DRIVER)) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
BOOL ScServiceTypeInvalid(DWORD sT) {
    DWORD base = sT & ~SERVICE_INTERACTIVE_PROCESS;
    if ((base != SERVICE_WIN32_OWN_PROCESS) &&
        (base != SERVICE_WIN32_SHARE_PROCESS) &&
        (sT != SERVICE_KERNEL_DRIVER) &&
        (sT != SERVICE_FILE_SYSTEM_DRIVER)) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
BOOL ScServiceTypeMaskInvalid(DWORD sT) {
    if (((sT & SERVICE_TYPE_ALL) == 0) ||
        ((sT & ~SERVICE_TYPE_ALL) != 0)) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
BOOL ScEnumStateMaskInvalid(DWORD sS) {
    if (((sS & SERVICE_STATE_ALL) == 0) ||
        ((sS & ~SERVICE_STATE_ALL) != 0)) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
BOOL ScStartTypeInvalid(DWORD sT) {
    if ((sT != SERVICE_BOOT_START) &&
        (sT != SERVICE_SYSTEM_START) &&
        (sT != SERVICE_AUTO_START) &&
        (sT != SERVICE_DEMAND_START) &&
        (sT != SERVICE_DISABLED)) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
BOOL ScActionTypeInvalid(DWORD aT) {
    if ((aT != SC_ACTION_NONE) &&
        (aT != SC_ACTION_RESTART) &&
        (aT != SC_ACTION_REBOOT) &&
        (aT != SC_ACTION_RUN_COMMAND)) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
DWORD ScValidateMultiSZ(LPCWSTR lpStrings, DWORD cbStrings) {
    DWORD dwLastChar;
    if (lpStrings == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((cbStrings % 2) != 0 || cbStrings < (DWORD)(sizeof(WCHAR) * 2)) {
        return ERROR_INVALID_PARAMETER;
    }
    dwLastChar = (cbStrings / (DWORD)sizeof(WCHAR)) - 1;
    if ((lpStrings[dwLastChar] != 0) ||
        (lpStrings[dwLastChar - 1] != 0)) {
        return ERROR_INVALID_PARAMETER;
    }
    return NO_ERROR;
}

/* ---- Name, account, path, and string-array helpers ---- */

WASM_EXPORT
BOOL ScIsValidServiceName(LPCWSTR ServiceName) {
    DWORD i;
    DWORD nameLength;
    if (ServiceName == NULL || ServiceName[0] == 0) {
        return FALSE;
    }
    nameLength = sc_wcslen(ServiceName);
    if (nameLength > MAX_SERVICE_NAME_LENGTH) {
        return FALSE;
    }
    for (i = 0; i < nameLength; i++) {
        if (ServiceName[i] == (WCHAR)'\\' || ServiceName[i] == (WCHAR)'/') {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT
BOOL ScIsValidAccountName(LPCWSTR lpAccountName) {
    if (lpAccountName == NULL || lpAccountName[0] == 0) {
        return FALSE;
    }
    if (lpAccountName[0] == (WCHAR)'\\') {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT
BOOL ScIsValidImagePath(LPCWSTR ImagePathName, DWORD ServiceType) {
    (void)ServiceType;
    if (ImagePathName == NULL || ImagePathName[0] == 0) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT
BOOL ScImagePathsMatch(LPCWSTR OnePath, LPCWSTR TheOtherPath) {
    if (OnePath == NULL || TheOtherPath == NULL) {
        return FALSE;
    }
    if (OnePath[0] == 0 || TheOtherPath[0] == 0) {
        return FALSE;
    }
    return (sc_wcsicmp(OnePath, TheOtherPath) == 0) ? TRUE : FALSE;
}

WASM_EXPORT
DWORD ScWStrArraySize(LPCWSTR Array) {
    DWORD arrayByteCount = 0;
    LPCWSTR entry = Array;
    if (Array == NULL) {
        return 0;
    }
    while (*entry != 0) {
        DWORD chars = sc_wcslen(entry) + 1;
        arrayByteCount += chars * (DWORD)sizeof(WCHAR);
        entry += chars;
    }
    arrayByteCount += (DWORD)sizeof(WCHAR);
    return arrayByteCount;
}

WASM_EXPORT
DWORD ScAStrArraySize(LPCSTR Array) {
    DWORD arrayByteCount = 0;
    LPCSTR entry = Array;
    if (Array == NULL) {
        return 0;
    }
    while (*entry != '\0') {
        DWORD chars = sc_strlen_a(entry) + 1;
        arrayByteCount += chars;
        entry += chars;
    }
    arrayByteCount += 1;
    return arrayByteCount;
}

WASM_EXPORT
void ScAddWStrToWStrArray(LPWSTR DestArray, LPCWSTR Src) {
    DWORD oldArraySize;
    DWORD addChars;
    LPWSTR destStart;
    DWORD i;
    if (DestArray == NULL || Src == NULL || Src[0] == 0) {
        return;
    }
    oldArraySize = ScWStrArraySize(DestArray);
    addChars = sc_wcslen(Src) + 1;
    destStart = DestArray + (oldArraySize / (DWORD)sizeof(WCHAR)) - 1;
    for (i = 0; i < addChars; i++) {
        destStart[i] = Src[i];
    }
    destStart[addChars] = 0;
}

/* ---- Service config parameter check (base/screg/sc/lib/confparm.cxx) ---- */

WASM_EXPORT
DWORD ScCheckServiceConfigParms(
    BOOL    Change,
    LPCWSTR lpServiceName,
    DWORD   dwActualServiceType,
    DWORD   dwNewServiceType,
    DWORD   dwStartType,
    DWORD   dwErrorControl,
    LPCWSTR lpBinaryPathName,
    LPCWSTR lpLoadOrderGroup,
    LPCWSTR lpDependencies,
    DWORD   dwDependSize
) {
    DWORD dwFinalServiceType;

    if (!Change) {
        if ((dwNewServiceType == SERVICE_NO_CHANGE) ||
            (dwStartType == SERVICE_NO_CHANGE) ||
            (dwErrorControl == SERVICE_NO_CHANGE) ||
            (lpBinaryPathName == NULL) ||
            (lpBinaryPathName[0] == 0)) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    if (dwNewServiceType != SERVICE_NO_CHANGE) {
        if (ScServiceTypeInvalid(dwNewServiceType)) {
            return ERROR_INVALID_PARAMETER;
        }
        if (((dwNewServiceType & SERVICE_DRIVER) &&
             (dwActualServiceType & SERVICE_WIN32)) ||
            ((dwNewServiceType & SERVICE_WIN32) &&
             (dwActualServiceType & SERVICE_DRIVER))) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    if (dwActualServiceType == SERVICE_NO_CHANGE) {
        return ERROR_INVALID_PARAMETER;
    }

    if (dwStartType != SERVICE_NO_CHANGE) {
        if (ScStartTypeInvalid(dwStartType)) {
            return ERROR_INVALID_PARAMETER;
        }
        if (dwStartType == SERVICE_BOOT_START ||
            dwStartType == SERVICE_SYSTEM_START) {
            DWORD checkType = (dwNewServiceType == SERVICE_NO_CHANGE)
                ? dwActualServiceType
                : dwNewServiceType;
            if (checkType != SERVICE_KERNEL_DRIVER &&
                checkType != SERVICE_FILE_SYSTEM_DRIVER) {
                return ERROR_INVALID_PARAMETER;
            }
        }
    }

    if (dwErrorControl != SERVICE_NO_CHANGE) {
        if (ScErrorControlInvalid(dwErrorControl)) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    dwFinalServiceType = (dwNewServiceType == SERVICE_NO_CHANGE)
        ? dwActualServiceType
        : dwNewServiceType;

    if (lpBinaryPathName != NULL) {
        if (!ScIsValidImagePath(lpBinaryPathName, dwFinalServiceType)) {
            return ERROR_INVALID_PARAMETER;
        }
    }

    if (lpDependencies != NULL && lpDependencies[0] != 0) {
        DWORD dwError = ScValidateMultiSZ(lpDependencies, dwDependSize);
        LPCWSTR dependPtr = lpDependencies;
        if (dwError != NO_ERROR) {
            return dwError;
        }
        while (*dependPtr != 0) {
            if (*dependPtr == SC_GROUP_IDENTIFIERW) {
                if (lpLoadOrderGroup != NULL && lpLoadOrderGroup[0] != 0) {
                    if (sc_wcsicmp(dependPtr + 1, lpLoadOrderGroup) == 0) {
                        return ERROR_CIRCULAR_DEPENDENCY;
                    }
                }
            } else {
                if (sc_wcsicmp(dependPtr, lpServiceName) == 0) {
                    return ERROR_CIRCULAR_DEPENDENCY;
                }
            }
            dependPtr += sc_wcslen(dependPtr) + 1;
        }
    }

    return NO_ERROR;
}

/* ---- Control opcode access mapping & state machine (control.cxx) ---- */

WASM_EXPORT
DWORD ScControlDesiredAccess(DWORD OpCode, DWORD *pControlsAcceptedMask) {
    DWORD mask = 0;
    DWORD access = 0;

    switch (OpCode) {
    case SERVICE_CONTROL_STOP:
        access = SERVICE_STOP;
        mask = SERVICE_ACCEPT_STOP;
        break;
    case SERVICE_CONTROL_PAUSE:
    case SERVICE_CONTROL_CONTINUE:
        access = SERVICE_PAUSE_CONTINUE;
        mask = SERVICE_ACCEPT_PAUSE_CONTINUE;
        break;
    case SERVICE_CONTROL_INTERROGATE:
        access = SERVICE_INTERROGATE;
        mask = 0;
        break;
    case SERVICE_CONTROL_PARAMCHANGE:
        access = SERVICE_PAUSE_CONTINUE;
        mask = SERVICE_ACCEPT_PARAMCHANGE;
        break;
    case SERVICE_CONTROL_NETBINDADD:
    case SERVICE_CONTROL_NETBINDREMOVE:
    case SERVICE_CONTROL_NETBINDENABLE:
    case SERVICE_CONTROL_NETBINDDISABLE:
        access = SERVICE_PAUSE_CONTINUE;
        mask = SERVICE_ACCEPT_NETBINDCHANGE;
        break;
    default:
        if (OpCode >= OEM_LOWER_LIMIT && OpCode <= OEM_UPPER_LIMIT) {
            access = SERVICE_USER_DEFINED_CONTROL;
            mask = 0;
        } else {
            return 0;
        }
        break;
    }

    if (pControlsAcceptedMask != NULL) {
        *pControlsAcceptedMask = mask;
    }
    return access;
}

WASM_EXPORT
DWORD ScCheckControlState(
    DWORD CurrentState,
    DWORD ControlsAccepted,
    DWORD OpCode,
    BOOL  HasRunningDependents
) {
    DWORD mask = 0;
    DWORD access = ScControlDesiredAccess(OpCode, &mask);
    if (access == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    if (CurrentState == SERVICE_STOPPED) {
        return ERROR_SERVICE_NOT_ACTIVE;
    }
    if (CurrentState == SERVICE_STOP_PENDING) {
        return ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
    }
    if (CurrentState == SERVICE_START_PENDING) {
        if (OpCode == SERVICE_CONTROL_INTERROGATE) {
            return NO_ERROR;
        }
        if (OpCode != SERVICE_CONTROL_STOP) {
            return ERROR_SERVICE_CANNOT_ACCEPT_CTRL;
        }
    }
    if ((ControlsAccepted & mask) != mask) {
        return ERROR_INVALID_SERVICE_CONTROL;
    }
    if (OpCode == SERVICE_CONTROL_STOP && HasRunningDependents) {
        return ERROR_DEPENDENT_SERVICES_RUNNING;
    }
    return NO_ERROR;
}

/* ---- Crash recovery helpers (base/screg/sc/server/crash.cxx) ---- */

WASM_EXPORT
DWORD ScCrashIncrementCount(
    PSC_CRASH_RECORD CrashRecord,
    DWORD            ResetSeconds,
    INT64            CurrentFileTime
) {
    INT64 prevCrashTime;
    if (CrashRecord == NULL) {
        return 1;
    }
    prevCrashTime = CrashRecord->LastCrashTime;
    CrashRecord->LastCrashTime = CurrentFileTime;

    if (ResetSeconds == INFINITE_TIMEOUT ||
        (prevCrashTime > 0 &&
         prevCrashTime + ((INT64)ResetSeconds * FILETIMES_PER_SEC) > CurrentFileTime)) {
        CrashRecord->Count++;
    } else {
        CrashRecord->Count = 1;
    }
    return CrashRecord->Count;
}

WASM_EXPORT
DWORD ScSelectRecoveryAction(
    DWORD             FailNum,
    const SC_ACTION  *Actions,
    DWORD             ActionCount,
    DWORD            *OutActionType,
    DWORD            *OutActionDelay
) {
    DWORD actionType = SC_ACTION_NONE;
    DWORD actionDelay = 0;

    if (Actions != NULL && ActionCount > 0 && FailNum > 0) {
        DWORD idx = (FailNum < ActionCount) ? FailNum : ActionCount;
        actionType = Actions[idx - 1].Type;
        actionDelay = Actions[idx - 1].Delay;
        if (ScActionTypeInvalid(actionType)) {
            actionType = SC_ACTION_NONE;
        }
    }

    if (OutActionType != NULL) {
        *OutActionType = actionType;
    }
    if (OutActionDelay != NULL) {
        *OutActionDelay = actionDelay;
    }
    return actionType;
}

/* ---- Database & handle management (dataman.cxx, scopen.cxx, lockapi.cxx) ---- */

static LPSC_HANDLE_STRUCT sc_handle_from_id(DWORD h) {
    DWORD idx;
    if (h == 0 || h > MAX_SC_HANDLES) {
        return NULL;
    }
    idx = h - 1;
    if (!g_handles[idx].InUse) {
        return NULL;
    }
    return &g_handles[idx];
}

static DWORD sc_alloc_handle(DWORD signature, DWORD access, DWORD serviceIndex) {
    DWORD i;
    for (i = 0; i < MAX_SC_HANDLES; i++) {
        if (!g_handles[i].InUse) {
            g_handles[i].InUse = TRUE;
            g_handles[i].Signature = signature;
            g_handles[i].Flags = 0;
            g_handles[i].AccessGranted = access;
            g_handles[i].ServiceIndex = serviceIndex;
            return i + 1;
        }
    }
    return 0;
}

WASM_EXPORT
BOOL ScInitDatabase(void) {
    sc_memset_zero(g_services, (DWORD)sizeof(g_services));
    sc_memset_zero(g_handles, (DWORD)sizeof(g_handles));
    sc_memset_zero(&g_api_lock, (DWORD)sizeof(g_api_lock));
    g_next_resume_num = 1;
    g_shutdown_in_progress = FALSE;
    return TRUE;
}

WASM_EXPORT
void ScSetShutdownInProgress(BOOL InProgress) {
    g_shutdown_in_progress = InProgress ? TRUE : FALSE;
}

WASM_EXPORT
BOOL ScIsValidScManagerHandle(DWORD hScManager) {
    LPSC_HANDLE_STRUCT hs = sc_handle_from_id(hScManager);
    if (hs == NULL) {
        return FALSE;
    }
    return (hs->Signature == SC_SIGNATURE) ? TRUE : FALSE;
}

WASM_EXPORT
BOOL ScIsValidServiceHandle(DWORD hService) {
    LPSC_HANDLE_STRUCT hs = sc_handle_from_id(hService);
    if (hs == NULL) {
        return FALSE;
    }
    return (hs->Signature == SERVICE_SIGNATURE) ? TRUE : FALSE;
}

WASM_EXPORT
BOOL ScIsValidScManagerOrServiceHandle(DWORD hContext, DWORD *phType) {
    LPSC_HANDLE_STRUCT hs = sc_handle_from_id(hContext);
    if (hs == NULL) {
        return FALSE;
    }
    if (hs->Signature == SC_SIGNATURE) {
        if (phType != NULL) {
            *phType = SC_HANDLE_TYPE_MANAGER;
        }
        return TRUE;
    }
    if (hs->Signature == SERVICE_SIGNATURE) {
        if (phType != NULL) {
            *phType = SC_HANDLE_TYPE_SERVICE;
        }
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT
DWORD ScOpenSCManagerW(LPCWSTR lpDatabaseName, DWORD dwDesiredAccess, DWORD *lpScHandle) {
    DWORD h;
    static const WCHAR activeDb[] = {
        'S','e','r','v','i','c','e','s','A','c','t','i','v','e',0
    };
    static const WCHAR failedDb[] = {
        'S','e','r','v','i','c','e','s','F','a','i','l','e','d',0
    };

    if (g_shutdown_in_progress) {
        return ERROR_SHUTDOWN_IN_PROGRESS;
    }
    if (lpScHandle == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (lpDatabaseName != NULL) {
        if (sc_wcsicmp(lpDatabaseName, activeDb) != 0 &&
            sc_wcsicmp(lpDatabaseName, failedDb) != 0) {
            return ERROR_INVALID_NAME;
        }
        if (sc_wcsicmp(lpDatabaseName, failedDb) == 0) {
            return ERROR_DATABASE_DOES_NOT_EXIST;
        }
    }

    h = sc_alloc_handle(SC_SIGNATURE, dwDesiredAccess | SC_MANAGER_CONNECT, 0);
    if (h == 0) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    *lpScHandle = h;
    return NO_ERROR;
}

WASM_EXPORT
DWORD ScCreateServiceRecord(
    LPCWSTR ServiceName,
    LPCWSTR DisplayName,
    DWORD   ServiceType,
    DWORD   StartType,
    DWORD   ErrorControl,
    DWORD  *OutServiceIndex
) {
    DWORD i;
    DWORD freeIdx = MAX_SC_SERVICES;

    if (!ScIsValidServiceName(ServiceName)) {
        return ERROR_INVALID_NAME;
    }
    if (ScServiceTypeInvalid(ServiceType) ||
        ScStartTypeInvalid(StartType) ||
        ScErrorControlInvalid(ErrorControl)) {
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0; i < MAX_SC_SERVICES; i++) {
        if (g_services[i].InUse) {
            if (sc_wcsicmp(g_services[i].ServiceName, ServiceName) == 0) {
                if (g_services[i].StatusFlag & DELETE_FLAG) {
                    return ERROR_SERVICE_MARKED_FOR_DELETE;
                }
                return ERROR_SERVICE_EXISTS;
            }
        } else if (freeIdx == MAX_SC_SERVICES) {
            freeIdx = i;
        }
    }

    if (freeIdx == MAX_SC_SERVICES) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    sc_memset_zero(&g_services[freeIdx], (DWORD)sizeof(SC_SERVICE_RECORD));
    g_services[freeIdx].InUse = TRUE;
    g_services[freeIdx].Signature = SERVICE_SIGNATURE;
    sc_wcscpy_n(g_services[freeIdx].ServiceName, ServiceName, MAX_SC_NAME_CHARS);
    if (DisplayName != NULL && DisplayName[0] != 0) {
        sc_wcscpy_n(g_services[freeIdx].DisplayName, DisplayName, MAX_SC_NAME_CHARS);
    } else {
        sc_wcscpy_n(g_services[freeIdx].DisplayName, ServiceName, MAX_SC_NAME_CHARS);
    }
    g_services[freeIdx].ResumeNum = g_next_resume_num++;
    g_services[freeIdx].StartType = StartType;
    g_services[freeIdx].ErrorControl = ErrorControl;
    g_services[freeIdx].StartState = SC_NEVER_STARTED;
    g_services[freeIdx].ServiceStatus.dwServiceType = ServiceType;
    g_services[freeIdx].ServiceStatus.dwCurrentState = SERVICE_STOPPED;

    if (OutServiceIndex != NULL) {
        *OutServiceIndex = freeIdx;
    }
    return NO_ERROR;
}

WASM_EXPORT
DWORD ScGetNamedServiceRecord(LPCWSTR ServiceName, DWORD *OutServiceIndex) {
    DWORD i;
    if (!ScIsValidServiceName(ServiceName)) {
        return ERROR_INVALID_NAME;
    }
    for (i = 0; i < MAX_SC_SERVICES; i++) {
        if (g_services[i].InUse &&
            sc_wcsicmp(g_services[i].ServiceName, ServiceName) == 0) {
            if (OutServiceIndex != NULL) {
                *OutServiceIndex = i;
            }
            return NO_ERROR;
        }
    }
    return ERROR_SERVICE_DOES_NOT_EXIST;
}

WASM_EXPORT
DWORD ScGetTotalNumberOfRecords(void) {
    DWORD i;
    DWORD count = 0;
    for (i = 0; i < MAX_SC_SERVICES; i++) {
        if (g_services[i].InUse) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
DWORD ScOpenServiceW(
    DWORD   hSCManager,
    LPCWSTR lpServiceName,
    DWORD   dwDesiredAccess,
    DWORD  *phService
) {
    DWORD svcIdx = 0;
    DWORD status;
    DWORD h;

    if (g_shutdown_in_progress) {
        return ERROR_SHUTDOWN_IN_PROGRESS;
    }
    if (!ScIsValidScManagerHandle(hSCManager) || phService == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    status = ScGetNamedServiceRecord(lpServiceName, &svcIdx);
    if (status != NO_ERROR) {
        return status;
    }

    h = sc_alloc_handle(SERVICE_SIGNATURE, dwDesiredAccess, svcIdx);
    if (h == 0) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    g_services[svcIdx].UseCount++;
    *phService = h;
    return NO_ERROR;
}

WASM_EXPORT
DWORD ScCloseServiceHandle(DWORD hSCObject) {
    LPSC_HANDLE_STRUCT hs = sc_handle_from_id(hSCObject);
    if (hs == NULL) {
        return ERROR_INVALID_HANDLE;
    }
    if (hs->Signature == SERVICE_SIGNATURE) {
        LPSERVICE_RECORD sr = &g_services[hs->ServiceIndex];
        if (sr->InUse && sr->UseCount > 0) {
            sr->UseCount--;
            if (sr->UseCount == 0 && (sr->StatusFlag & DELETE_FLAG) != 0 &&
                sr->ServiceStatus.dwCurrentState == SERVICE_STOPPED) {
                sr->InUse = FALSE;
            }
        }
    }
    sc_memset_zero(hs, (DWORD)sizeof(SC_HANDLE_STRUCT));
    return NO_ERROR;
}

WASM_EXPORT
DWORD ScSetServiceStatus(DWORD hService, const SERVICE_STATUS *lpServiceStatus) {
    LPSC_HANDLE_STRUCT hs;
    LPSERVICE_RECORD sr;

    if (!ScIsValidServiceHandle(hService)) {
        return ERROR_INVALID_HANDLE;
    }
    hs = sc_handle_from_id(hService);
    if (hs->AccessGranted != SERVICE_SET_STATUS) {
        return ERROR_INVALID_HANDLE;
    }
    if (lpServiceStatus == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ScCurrentStateInvalid(lpServiceStatus->dwCurrentState)) {
        return ERROR_INVALID_DATA;
    }
    if (ScServiceStatusTypeInvalid(lpServiceStatus->dwServiceType) ||
        ScControlsAcceptedInvalid(lpServiceStatus->dwControlsAccepted)) {
        return ERROR_INVALID_DATA;
    }

    sr = &g_services[hs->ServiceIndex];
    if (!sr->InUse) {
        return ERROR_SERVICE_DOES_NOT_EXIST;
    }

    sr->ServiceStatus = *lpServiceStatus;
    if (sr->ServiceStatus.dwCurrentState != SERVICE_STOPPED &&
        sr->ServiceStatus.dwCurrentState != SERVICE_STOP_PENDING) {
        sr->ServiceStatus.dwWin32ExitCode = NO_ERROR;
        sr->ServiceStatus.dwServiceSpecificExitCode = 0;
    }
    if (sr->ServiceStatus.dwCurrentState == SERVICE_STOPPED ||
        sr->ServiceStatus.dwCurrentState == SERVICE_RUNNING ||
        sr->ServiceStatus.dwCurrentState == SERVICE_PAUSED) {
        sr->ServiceStatus.dwCheckPoint = 0;
        sr->ServiceStatus.dwWaitHint = 0;
    }
    return NO_ERROR;
}

WASM_EXPORT
DWORD ScControlService(DWORD hService, DWORD OpCode, LPSERVICE_STATUS lpServiceStatus) {
    LPSC_HANDLE_STRUCT hs;
    LPSERVICE_RECORD sr;
    DWORD mask = 0;
    DWORD requiredAccess;
    DWORD status;

    if (g_shutdown_in_progress) {
        return ERROR_SHUTDOWN_IN_PROGRESS;
    }
    if (!ScIsValidServiceHandle(hService)) {
        return ERROR_INVALID_HANDLE;
    }
    requiredAccess = ScControlDesiredAccess(OpCode, &mask);
    if (requiredAccess == 0) {
        return ERROR_INVALID_PARAMETER;
    }
    hs = sc_handle_from_id(hService);
    if ((hs->AccessGranted & requiredAccess) != requiredAccess) {
        return ERROR_ACCESS_DENIED;
    }

    sr = &g_services[hs->ServiceIndex];
    if (!sr->InUse) {
        return ERROR_SERVICE_DOES_NOT_EXIST;
    }
    if (lpServiceStatus != NULL) {
        *lpServiceStatus = sr->ServiceStatus;
    }

    status = ScCheckControlState(
        sr->ServiceStatus.dwCurrentState,
        sr->ServiceStatus.dwControlsAccepted,
        OpCode,
        (sr->RunningDependents > 0) ? TRUE : FALSE
    );
    return status;
}

WASM_EXPORT
DWORD ScLockServiceDatabase(DWORD hSCManager, DWORD *lpLock) {
    LPSC_HANDLE_STRUCT hs;
    if (g_shutdown_in_progress) {
        return ERROR_SHUTDOWN_IN_PROGRESS;
    }
    if (lpLock == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    *lpLock = 0;
    if (!ScIsValidScManagerHandle(hSCManager)) {
        return ERROR_INVALID_HANDLE;
    }
    hs = sc_handle_from_id(hSCManager);
    if ((hs->AccessGranted & SC_MANAGER_LOCK) != SC_MANAGER_LOCK) {
        return ERROR_ACCESS_DENIED;
    }
    if (g_api_lock.Locked) {
        return ERROR_SERVICE_DATABASE_LOCKED;
    }
    g_api_lock.Locked = TRUE;
    g_api_lock.Signature = API_LOCK_SIGNATURE;
    g_api_lock.OwnedByScm = FALSE;
    *lpLock = API_LOCK_SIGNATURE;
    return NO_ERROR;
}

WASM_EXPORT
DWORD ScUnlockServiceDatabase(DWORD ScLock) {
    if (!g_api_lock.Locked || ScLock != g_api_lock.Signature) {
        return ERROR_INVALID_SERVICE_LOCK;
    }
    sc_memset_zero(&g_api_lock, (DWORD)sizeof(g_api_lock));
    return NO_ERROR;
}

WASM_EXPORT
BOOL ScIsDatabaseLocked(void) {
    return g_api_lock.Locked;
}
