/*
 * Modern Windows wldp.dll core (Windows Lockdown Policy) ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK wldp.h:
 *       WLDP_WINDOWS_LOCKDOWN_MODE
 *       WLDP_WINDOWS_LOCKDOWN_RESTRICTION
 *       WLDP_HOST_ID
 *       WLDP_HOST_INFORMATION
 *       WLDP_POLICY_SETTING
 *       WLDP_EXECUTION_EVALUATION_OPTIONS
 *       WLDP_EXECUTION_POLICY
 *       WLDP_LOCKDOWN_* bitflags
 *       WldpQueryWindowsLockdownMode
 *       WldpQueryWindowsLockdownRestriction
 *       WldpGetLockdownPolicy
 *       WldpIsClassInApprovedList
 *       WldpIsDynamicCodePolicyEnabled
 *       WldpQueryDeviceSecurityInformation
 *       WldpQueryPolicySettingValue
 *       WldpIsProductionConfiguration
 *       WldpIsWcosProductionConfiguration
 *       WldpResetProductionConfiguration
 *       WldpCanExecuteFile
 *   - Windows SDK winerror.h:
 *       S_OK, S_FALSE, E_POINTER, E_INVALIDARG, E_OUTOFMEMORY, E_FAIL
 *       HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER)
 *       HRESULT_FROM_WIN32(ERROR_NOT_FOUND)
 *       HRESULT_FROM_WIN32(ERROR_ACCESS_DENIED)
 *       WLDP_E_* error code layout (FACILITY_WINDOWSUPDATE / security)
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / WLDP base types (32-bit ILP32 wasm32 layout matching x86) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint64_t ULONGLONG;
typedef int32_t  BOOL;
typedef int32_t  HRESULT;
typedef void    *HANDLE;
typedef const char  *LPCSTR;
typedef const WCHAR *LPCWSTR;

#define TRUE  1
#define FALSE 0

/* ---- HRESULT / Win32 error codes (winerror.h) ---- */

#define S_OK                       ((HRESULT)0x00000000L)
#define S_FALSE                    ((HRESULT)0x00000001L)
#define E_POINTER                  ((HRESULT)0x80004003L)
#define E_FAIL                     ((HRESULT)0x80004005L)
#define E_INVALIDARG               ((HRESULT)0x80070057L)
#define E_OUTOFMEMORY              ((HRESULT)0x8007000EL)
#define E_ACCESSDENIED             ((HRESULT)0x80070005L)
#define ERROR_INSUFFICIENT_BUFFER  122u
#define ERROR_NOT_FOUND            1168u
#define HRESULT_FROM_WIN32(x)      ((HRESULT)((x) <= 0 ? (x) : (((x) & 0x0000FFFFu) | (7u << 16) | 0x80000000u)))

/* WLDP-specific status codes (wldp.h) */
#define WLDP_E_INVALID_DATA        ((HRESULT)0x80E00001L)
#define WLDP_E_INVALID_FLAG        ((HRESULT)0x80E00002L)
#define WLDP_E_INVALID_ARGUMENT    ((HRESULT)0x80E00003L)
#define WLDP_E_POLICY_NOT_FOUND    ((HRESULT)0x80E00004L)
#define WLDP_E_POLICY_BLOCKED      ((HRESULT)0x80E00005L)

/* ---- WLDP_WINDOWS_LOCKDOWN_MODE (wldp.h) ---- */

#define WLDP_WINDOWS_LOCKDOWN_MODE_UNLOCKED  0u
#define WLDP_WINDOWS_LOCKDOWN_MODE_OFF       0u
#define WLDP_WINDOWS_LOCKDOWN_MODE_TRIAL     1u
#define WLDP_WINDOWS_LOCKDOWN_MODE_LOCKED    2u
#define WLDP_WINDOWS_LOCKDOWN_MODE_LOCKDOWN  2u
#define WLDP_WINDOWS_LOCKDOWN_MODE_MAX       3u

/* ---- WLDP_WINDOWS_LOCKDOWN_RESTRICTION (wldp.h) ---- */

#define WLDP_WINDOWS_LOCKDOWN_RESTRICTION_NONE               0u
#define WLDP_WINDOWS_LOCKDOWN_RESTRICTION_NOUNLOCK           1u
#define WLDP_WINDOWS_LOCKDOWN_RESTRICTION_NOUNLOCK_PERMANENT 2u
#define WLDP_WINDOWS_LOCKDOWN_RESTRICTION_MAX                3u

/* ---- WLDP_HOST_ID (wldp.h) ---- */

#define WLDP_HOST_ID_UNKNOWN     0u
#define WLDP_HOST_ID_GLOBAL      1u
#define WLDP_HOST_ID_VBA         2u
#define WLDP_HOST_ID_WSH         3u
#define WLDP_HOST_ID_POWERSHELL  4u
#define WLDP_HOST_ID_IE          5u
#define WLDP_HOST_ID_MSI         6u
#define WLDP_HOST_ID_ALL         7u
#define WLDP_HOST_ID_CMD         8u  /* Extended host ID for cmd.exe classification */
#define WLDP_HOST_ID_MAX         9u

/* ---- WLDP_LOCKDOWN_* flags returned by WldpGetLockdownPolicy (wldp.h) ---- */

#define WLDP_LOCKDOWN_UNDEFINED            0x00000000u
#define WLDP_LOCKDOWN_DEFINED_FLAG         0x80000000u
#define WLDP_LOCKDOWN_SECUREBOOT_FLAG      0x00000001u
#define WLDP_LOCKDOWN_DEBUGPOLICY_FLAG     0x00000002u
#define WLDP_LOCKDOWN_UMCIENFORCE_FLAG     0x00000004u
#define WLDP_LOCKDOWN_UMCIAUDIT_FLAG       0x00000008u
#define WLDP_LOCKDOWN_EXCLUSION_FLAG       0x00000010u
#define WLDP_LOCKDOWN_CONFIG_CI_FLAG       0x00000020u
#define WLDP_LOCKDOWN_OFF                  0x80000000u

/* ---- WLDP_POLICY_SETTING (wldp.h) ---- */

#define WLDP_POLICY_SETTING_AV_NOTIFICATION 1000u

/* ---- WLDP_EXECUTION_EVALUATION_OPTIONS / WLDP_EXECUTION_POLICY ---- */

#define WLDP_EXECUTION_EVALUATION_OPTION_NONE                           0x0u
#define WLDP_EXECUTION_EVALUATION_OPTION_EXECUTE_IN_INTERACTIVE_SESSION 0x1u

#define WLDP_EXECUTION_POLICY_BLOCKED         0u
#define WLDP_EXECUTION_POLICY_ALLOWED         1u
#define WLDP_EXECUTION_POLICY_REQUIRE_SANDBOX 2u

/* ---- Extension classification IDs ---- */

#define WLDP_EXT_UNKNOWN     0u
#define WLDP_EXT_PE          1u  /* .exe .dll .sys .ocx .scr .cpl .drv .efi .com */
#define WLDP_EXT_POWERSHELL  2u  /* .ps1 .psm1 .psd1 .ps1xml .cdxml */
#define WLDP_EXT_WSH         3u  /* .vbs .vbe .js .jse .wsf .wsh .hta .sct */
#define WLDP_EXT_CMD         4u  /* .cmd .bat */
#define WLDP_EXT_MSI         5u  /* .msi .msp .mst .msix .appx .appxbundle */
#define WLDP_EXT_VBA         6u  /* .docm .xlsm .pptm .dotm .xltm .xla .xlam .accde .mdb */
#define WLDP_EXT_CATALOG     7u  /* .cat .cip .xml .json */
#define WLDP_EXT_BENIGN      8u  /* .txt .md .csv .png .jpg .jpeg .bmp .gif .wav .mp3 .mp4 */

/* ---- Trust flags for SIP / trust decision matrix ---- */

#define WLDP_TRUST_UNSIGNED         0x00u
#define WLDP_TRUST_SIGNED_VALID     0x01u
#define WLDP_TRUST_SIGNED_MICROSOFT 0x02u
#define WLDP_TRUST_ALLOWLISTED      0x04u
#define WLDP_TRUST_REVOKED          0x08u
#define WLDP_TRUST_UNTRUSTED_ROOT   0x10u
#define WLDP_TRUST_SANDBOX_CAPABLE  0x20u
#define WLDP_TRUST_MARK_OF_WEB      0x40u

/* ---- WLDP_HOST_INFORMATION (32-bit x86 / wasm32 layout) ---- */

typedef struct WLDP_HOST_INFORMATION {
    DWORD   dwRevision;
    DWORD   dwHostId;
    LPCWSTR szSource;
    HANDLE  hSource;
} WLDP_HOST_INFORMATION;

/* ---- Static pool capacities (zero heap imports) ---- */

#define WLDP_CLASS_TABLE_CAP    128u  /* Power of two for open-addressing hash table */
#define WLDP_HASH_TABLE_CAP     128u  /* Power of two for open-addressing hash table */
#define WLDP_APP_TABLE_CAP       64u
#define WLDP_APP_NAME_MAX        64u
#define WLDP_MAX_POLICY_SETTINGS 16u
#define WLDP_DEV_SEC_INFO_MAX    64u
#define WLDP_SCRATCH_BUF_SIZE  1024u

#define WLDP_SLOT_EMPTY     0u
#define WLDP_SLOT_OCCUPIED  1u
#define WLDP_SLOT_TOMBSTONE 2u

typedef struct WldpClassEntry {
    BYTE  state;
    BYTE  reserved[3];
    DWORD hostId;
    BYTE  clsid[16];
} WldpClassEntry;

typedef struct WldpHashEntry {
    BYTE  state;
    BYTE  reserved[3];
    DWORD hostId;
    BYTE  hash[32];
} WldpHashEntry;

typedef struct WldpAppEntry {
    BYTE  used;
    BYTE  reserved[3];
    DWORD hash;
    char  name[WLDP_APP_NAME_MAX];
} WldpAppEntry;

typedef struct WldpPolicySettingEntry {
    BYTE  used;
    BYTE  reserved[3];
    DWORD id;
    DWORD value;
} WldpPolicySettingEntry;

/* ---- Global module state (all static storage) ---- */

static DWORD g_lockdownMode = WLDP_WINDOWS_LOCKDOWN_MODE_UNLOCKED;
static DWORD g_globalLockdownMode = WLDP_WINDOWS_LOCKDOWN_MODE_UNLOCKED;
static DWORD g_lockdownRestriction = WLDP_WINDOWS_LOCKDOWN_RESTRICTION_NONE;
static DWORD g_securityFlags = WLDP_LOCKDOWN_OFF;
static BOOL  g_dynamicCodePolicyEnabled = FALSE;
static BOOL  g_isProductionConfig = TRUE;
static BOOL  g_isWcosProductionConfig = FALSE;

static WldpClassEntry g_classTable[WLDP_CLASS_TABLE_CAP];
static DWORD          g_classCount = 0u;

static WldpHashEntry  g_hashTable[WLDP_HASH_TABLE_CAP];
static DWORD          g_hashCount = 0u;

static WldpAppEntry   g_appTable[WLDP_APP_TABLE_CAP];
static DWORD          g_appCount = 0u;

static WldpPolicySettingEntry g_policySettings[WLDP_MAX_POLICY_SETTINGS];
static DWORD g_devSecInfoLen = 0u;
static BYTE  g_devSecInfo[WLDP_DEV_SEC_INFO_MAX];

static BYTE  g_scratchBuf[WLDP_SCRATCH_BUF_SIZE];

/* ---- Freestanding memory & string helpers (no builtins) ---- */

INTERNAL void wldp_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void wldp_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL int wldp_memeq(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL BYTE wldp_tolower_byte(BYTE c) {
    if (c >= 'A' && c <= 'Z') {
        return (BYTE)(c + ('a' - 'A'));
    }
    return c;
}

INTERNAL size_t wldp_strlen_a(const char *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0' && n < 4096u) {
        n++;
    }
    return n;
}

INTERNAL size_t wldp_strlen_w(const WCHAR *s) {
    size_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0u && n < 4096u) {
        n++;
    }
    return n;
}

INTERNAL DWORD wldp_fnv1a_bytes(const BYTE *data, size_t len, DWORD seed) {
    DWORD h = seed ? seed : 2166136261u;
    size_t i;
    for (i = 0; i < len; i++) {
        h ^= (DWORD)data[i];
        h *= 16777619u;
    }
    return h;
}

INTERNAL DWORD wldp_fnv1a_ci_a(const char *s, size_t len) {
    DWORD h = 2166136261u;
    size_t i;
    for (i = 0; i < len; i++) {
        h ^= (DWORD)wldp_tolower_byte((BYTE)s[i]);
        h *= 16777619u;
    }
    return h;
}

INTERNAL int wldp_streq_ci_a(const char *a, const char *b, size_t len) {
    size_t i;
    for (i = 0; i < len; i++) {
        if (wldp_tolower_byte((BYTE)a[i]) != wldp_tolower_byte((BYTE)b[i])) {
            return 0;
        }
    }
    return 1;
}

/* ---- Extension classification helpers ---- */

typedef struct WldpExtRule {
    const char *ext;   /* lowercase, including leading dot */
    BYTE        len;
    BYTE        cls;
    BYTE        host;
    BYTE        pad;
} WldpExtRule;

static const WldpExtRule k_extRules[] = {
    /* PE / Native executables */
    { ".exe",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    { ".dll",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    { ".sys",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    { ".ocx",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    { ".scr",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    { ".cpl",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    { ".drv",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    { ".efi",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    { ".com",         4, WLDP_EXT_PE,         WLDP_HOST_ID_GLOBAL,     0 },
    /* PowerShell */
    { ".ps1",         4, WLDP_EXT_POWERSHELL, WLDP_HOST_ID_POWERSHELL, 0 },
    { ".psm1",        5, WLDP_EXT_POWERSHELL, WLDP_HOST_ID_POWERSHELL, 0 },
    { ".psd1",        5, WLDP_EXT_POWERSHELL, WLDP_HOST_ID_POWERSHELL, 0 },
    { ".ps1xml",      7, WLDP_EXT_POWERSHELL, WLDP_HOST_ID_POWERSHELL, 0 },
    { ".cdxml",       6, WLDP_EXT_POWERSHELL, WLDP_HOST_ID_POWERSHELL, 0 },
    /* Windows Script Host / HTA */
    { ".vbs",         4, WLDP_EXT_WSH,        WLDP_HOST_ID_WSH,        0 },
    { ".vbe",         4, WLDP_EXT_WSH,        WLDP_HOST_ID_WSH,        0 },
    { ".js",          3, WLDP_EXT_WSH,        WLDP_HOST_ID_WSH,        0 },
    { ".jse",         4, WLDP_EXT_WSH,        WLDP_HOST_ID_WSH,        0 },
    { ".wsf",         4, WLDP_EXT_WSH,        WLDP_HOST_ID_WSH,        0 },
    { ".wsh",         4, WLDP_EXT_WSH,        WLDP_HOST_ID_WSH,        0 },
    { ".hta",         4, WLDP_EXT_WSH,        WLDP_HOST_ID_IE,         0 },
    { ".sct",         4, WLDP_EXT_WSH,        WLDP_HOST_ID_WSH,        0 },
    /* Command scripts */
    { ".cmd",         4, WLDP_EXT_CMD,        WLDP_HOST_ID_CMD,        0 },
    { ".bat",         4, WLDP_EXT_CMD,        WLDP_HOST_ID_CMD,        0 },
    /* Installers / Packages */
    { ".msi",         4, WLDP_EXT_MSI,        WLDP_HOST_ID_MSI,        0 },
    { ".msp",         4, WLDP_EXT_MSI,        WLDP_HOST_ID_MSI,        0 },
    { ".mst",         4, WLDP_EXT_MSI,        WLDP_HOST_ID_MSI,        0 },
    { ".msix",        5, WLDP_EXT_MSI,        WLDP_HOST_ID_MSI,        0 },
    { ".appx",        5, WLDP_EXT_MSI,        WLDP_HOST_ID_MSI,        0 },
    { ".appxbundle", 11, WLDP_EXT_MSI,        WLDP_HOST_ID_MSI,        0 },
    /* VBA / Office macro containers */
    { ".docm",        5, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    { ".xlsm",        5, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    { ".pptm",        5, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    { ".dotm",        5, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    { ".xltm",        5, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    { ".xla",         4, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    { ".xlam",        5, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    { ".accde",       6, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    { ".mdb",         4, WLDP_EXT_VBA,        WLDP_HOST_ID_VBA,        0 },
    /* Catalog / policy data */
    { ".cat",         4, WLDP_EXT_CATALOG,    WLDP_HOST_ID_GLOBAL,     0 },
    { ".cip",         4, WLDP_EXT_CATALOG,    WLDP_HOST_ID_GLOBAL,     0 },
    { ".xml",         4, WLDP_EXT_CATALOG,    WLDP_HOST_ID_GLOBAL,     0 },
    { ".json",        5, WLDP_EXT_CATALOG,    WLDP_HOST_ID_GLOBAL,     0 },
    /* Benign data formats */
    { ".txt",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".md",          3, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".csv",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".png",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".jpg",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".jpeg",        5, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".bmp",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".gif",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".wav",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".mp3",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 },
    { ".mp4",         4, WLDP_EXT_BENIGN,     WLDP_HOST_ID_UNKNOWN,    0 }
};

#define WLDP_EXT_RULE_COUNT (sizeof(k_extRules) / sizeof(k_extRules[0]))

INTERNAL const WldpExtRule *wldp_find_ext_rule_a(const char *path, size_t len) {
    size_t i;
    size_t dot = len;
    if (!path || len == 0) {
        return NULL;
    }
    for (i = len; i > 0; i--) {
        char c = path[i - 1];
        if (c == '\\' || c == '/') {
            break;
        }
        if (c == '.') {
            dot = i - 1;
            break;
        }
    }
    if (dot >= len) {
        return NULL;
    }
    {
        const char *ext = path + dot;
        size_t extLen = len - dot;
        for (i = 0; i < WLDP_EXT_RULE_COUNT; i++) {
            if ((size_t)k_extRules[i].len == extLen &&
                wldp_streq_ci_a(ext, k_extRules[i].ext, extLen)) {
                return &k_extRules[i];
            }
        }
    }
    return NULL;
}

INTERNAL const WldpExtRule *wldp_find_ext_rule_w(const WCHAR *path, size_t len) {
    char extBuf[16];
    size_t i;
    size_t dot = len;
    size_t extLen;
    if (!path || len == 0) {
        return NULL;
    }
    for (i = len; i > 0; i--) {
        WCHAR c = path[i - 1];
        if (c == (WCHAR)'\\' || c == (WCHAR)'/') {
            break;
        }
        if (c == (WCHAR)'.') {
            dot = i - 1;
            break;
        }
    }
    if (dot >= len) {
        return NULL;
    }
    extLen = len - dot;
    if (extLen >= sizeof(extBuf)) {
        return NULL;
    }
    for (i = 0; i < extLen; i++) {
        WCHAR wc = path[dot + i];
        if (wc > 127u) {
            return NULL;
        }
        extBuf[i] = (char)wldp_tolower_byte((BYTE)wc);
    }
    extBuf[extLen] = '\0';
    return wldp_find_ext_rule_a(extBuf, extLen);
}

/* ---- Open-addressing hash lookup for CLSID allowlist ---- */

INTERNAL DWORD wldp_hash_clsid(const BYTE *clsid16, DWORD hostId) {
    DWORD h = wldp_fnv1a_bytes(clsid16, 16u, 2166136261u);
    h ^= hostId;
    h *= 16777619u;
    return h;
}

INTERNAL int wldp_clsid_lookup(const BYTE *clsid16, DWORD hostId, DWORD *outSlot, int exactHost) {
    DWORD mask = WLDP_CLASS_TABLE_CAP - 1u;
    DWORD idx = wldp_hash_clsid(clsid16, hostId) & mask;
    DWORD step;
    DWORD firstTomb = WLDP_CLASS_TABLE_CAP;

    for (step = 0; step < WLDP_CLASS_TABLE_CAP; step++) {
        DWORD slot = (idx + step) & mask;
        BYTE st = g_classTable[slot].state;
        if (st == WLDP_SLOT_EMPTY) {
            if (outSlot) {
                *outSlot = (firstTomb < WLDP_CLASS_TABLE_CAP) ? firstTomb : slot;
            }
            return 0;
        }
        if (st == WLDP_SLOT_TOMBSTONE) {
            if (firstTomb == WLDP_CLASS_TABLE_CAP) {
                firstTomb = slot;
            }
            continue;
        }
        if (wldp_memeq(g_classTable[slot].clsid, clsid16, 16u)) {
            if (exactHost) {
                if (g_classTable[slot].hostId == hostId) {
                    if (outSlot) {
                        *outSlot = slot;
                    }
                    return 1;
                }
            } else {
                if (g_classTable[slot].hostId == hostId ||
                    g_classTable[slot].hostId == WLDP_HOST_ID_ALL) {
                    if (outSlot) {
                        *outSlot = slot;
                    }
                    return 1;
                }
            }
        }
    }
    if (outSlot) {
        *outSlot = firstTomb;
    }
    return 0;
}

/* ---- Open-addressing hash lookup for 32-byte digest allowlist ---- */

INTERNAL DWORD wldp_hash_digest(const BYTE *hash32, DWORD hostId) {
    DWORD h = wldp_fnv1a_bytes(hash32, 32u, 2166136261u);
    h ^= hostId;
    h *= 16777619u;
    return h;
}

INTERNAL int wldp_hash_lookup(const BYTE *hash32, DWORD hostId, DWORD *outSlot, int exactHost) {
    DWORD mask = WLDP_HASH_TABLE_CAP - 1u;
    DWORD idx = wldp_hash_digest(hash32, hostId) & mask;
    DWORD step;
    DWORD firstTomb = WLDP_HASH_TABLE_CAP;

    for (step = 0; step < WLDP_HASH_TABLE_CAP; step++) {
        DWORD slot = (idx + step) & mask;
        BYTE st = g_hashTable[slot].state;
        if (st == WLDP_SLOT_EMPTY) {
            if (outSlot) {
                *outSlot = (firstTomb < WLDP_HASH_TABLE_CAP) ? firstTomb : slot;
            }
            return 0;
        }
        if (st == WLDP_SLOT_TOMBSTONE) {
            if (firstTomb == WLDP_HASH_TABLE_CAP) {
                firstTomb = slot;
            }
            continue;
        }
        if (wldp_memeq(g_hashTable[slot].hash, hash32, 32u)) {
            if (exactHost) {
                if (g_hashTable[slot].hostId == hostId) {
                    if (outSlot) {
                        *outSlot = slot;
                    }
                    return 1;
                }
            } else {
                if (g_hashTable[slot].hostId == hostId ||
                    g_hashTable[slot].hostId == WLDP_HOST_ID_ALL) {
                    if (outSlot) {
                        *outSlot = slot;
                    }
                    return 1;
                }
            }
        }
    }
    if (outSlot) {
        *outSlot = firstTomb;
    }
    return 0;
}

INTERNAL int wldp_is_hash_approved_internal(const BYTE *hash32, DWORD hostId) {
    if (!hash32) {
        return 0;
    }
    if (wldp_hash_lookup(hash32, hostId, NULL, 1)) {
        return 1;
    }
    if (hostId != WLDP_HOST_ID_ALL && wldp_hash_lookup(hash32, WLDP_HOST_ID_ALL, NULL, 1)) {
        return 1;
    }
    return 0;
}

/* ---- Core lockdown evaluation & SIP decision matrix ---- */

INTERNAL DWORD wldp_compute_lockdown_policy(DWORD hostId, DWORD extClass) {
    DWORD flags = WLDP_LOCKDOWN_DEFINED_FLAG;
    DWORD sec = g_securityFlags;

    if (sec & WLDP_LOCKDOWN_SECUREBOOT_FLAG) {
        flags |= WLDP_LOCKDOWN_SECUREBOOT_FLAG;
    }
    if (sec & WLDP_LOCKDOWN_DEBUGPOLICY_FLAG) {
        flags |= WLDP_LOCKDOWN_DEBUGPOLICY_FLAG;
    }
    if (sec & WLDP_LOCKDOWN_CONFIG_CI_FLAG) {
        flags |= WLDP_LOCKDOWN_CONFIG_CI_FLAG;
    }
    if (sec & WLDP_LOCKDOWN_EXCLUSION_FLAG) {
        flags |= WLDP_LOCKDOWN_EXCLUSION_FLAG;
    }

    if (g_lockdownMode == WLDP_WINDOWS_LOCKDOWN_MODE_LOCKED) {
        flags |= WLDP_LOCKDOWN_UMCIENFORCE_FLAG;
    } else if (g_lockdownMode == WLDP_WINDOWS_LOCKDOWN_MODE_TRIAL) {
        flags |= WLDP_LOCKDOWN_UMCIAUDIT_FLAG;
    } else {
        /* Mode is unlocked/off: propagate explicit UMCI flags if configured. */
        if (sec & WLDP_LOCKDOWN_UMCIENFORCE_FLAG) {
            flags |= WLDP_LOCKDOWN_UMCIENFORCE_FLAG;
        } else if (sec & WLDP_LOCKDOWN_UMCIAUDIT_FLAG) {
            flags |= WLDP_LOCKDOWN_UMCIAUDIT_FLAG;
        }
    }

    /* Benign data files never force UMCI enforcement on their own. */
    if (extClass == WLDP_EXT_BENIGN) {
        flags &= ~(WLDP_LOCKDOWN_UMCIENFORCE_FLAG | WLDP_LOCKDOWN_UMCIAUDIT_FLAG);
        return flags;
    }

    /* High-risk script hosts inherit strict enforcement in LOCKED mode. */
    if (g_lockdownMode == WLDP_WINDOWS_LOCKDOWN_MODE_LOCKED) {
        if (hostId == WLDP_HOST_ID_POWERSHELL ||
            hostId == WLDP_HOST_ID_WSH ||
            hostId == WLDP_HOST_ID_VBA ||
            hostId == WLDP_HOST_ID_IE ||
            hostId == WLDP_HOST_ID_CMD ||
            hostId == WLDP_HOST_ID_MSI ||
            extClass == WLDP_EXT_PE ||
            extClass == WLDP_EXT_POWERSHELL ||
            extClass == WLDP_EXT_WSH ||
            extClass == WLDP_EXT_CMD ||
            extClass == WLDP_EXT_MSI ||
            extClass == WLDP_EXT_VBA) {
            flags |= WLDP_LOCKDOWN_UMCIENFORCE_FLAG;
        }
    }

    return flags;
}

INTERNAL DWORD wldp_sip_decide(DWORD mode, DWORD hostId, DWORD extClass, DWORD trustFlags) {
    /* Revoked content is always blocked regardless of lockdown mode. */
    if (trustFlags & WLDP_TRUST_REVOKED) {
        return WLDP_EXECUTION_POLICY_BLOCKED;
    }

    /* Benign data files are always allowed. */
    if (extClass == WLDP_EXT_BENIGN || extClass == WLDP_EXT_CATALOG) {
        return WLDP_EXECUTION_POLICY_ALLOWED;
    }

    /* Explicitly allowlisted by policy hash or approved list. */
    if (trustFlags & WLDP_TRUST_ALLOWLISTED) {
        return WLDP_EXECUTION_POLICY_ALLOWED;
    }

    /* Unlocked/off mode allows everything not revoked. */
    if (mode == WLDP_WINDOWS_LOCKDOWN_MODE_UNLOCKED) {
        return WLDP_EXECUTION_POLICY_ALLOWED;
    }

    /* Trial/audit mode allows execution (callers audit via policy flags). */
    if (mode == WLDP_WINDOWS_LOCKDOWN_MODE_TRIAL) {
        return WLDP_EXECUTION_POLICY_ALLOWED;
    }

    /* Locked mode (S Mode / WDAC enforce). */
    if (trustFlags & WLDP_TRUST_UNTRUSTED_ROOT) {
        return WLDP_EXECUTION_POLICY_BLOCKED;
    }

    if (trustFlags & WLDP_TRUST_SIGNED_MICROSOFT) {
        return WLDP_EXECUTION_POLICY_ALLOWED;
    }

    /* Script hosts in locked mode require sandbox unless MS-signed or allowlisted. */
    if (hostId == WLDP_HOST_ID_POWERSHELL ||
        hostId == WLDP_HOST_ID_WSH ||
        hostId == WLDP_HOST_ID_VBA ||
        extClass == WLDP_EXT_POWERSHELL ||
        extClass == WLDP_EXT_WSH ||
        extClass == WLDP_EXT_VBA) {
        if ((trustFlags & WLDP_TRUST_SANDBOX_CAPABLE) &&
            !(trustFlags & WLDP_TRUST_MARK_OF_WEB)) {
            return WLDP_EXECUTION_POLICY_REQUIRE_SANDBOX;
        }
        return WLDP_EXECUTION_POLICY_BLOCKED;
    }

    /* cmd.exe / batch scripts are blocked in locked mode unless allowlisted. */
    if (hostId == WLDP_HOST_ID_CMD || extClass == WLDP_EXT_CMD) {
        return WLDP_EXECUTION_POLICY_BLOCKED;
    }

    /* MSI/PE require valid signature in locked mode; Mark-of-the-Web blocks unsigned/untrusted. */
    if (hostId == WLDP_HOST_ID_MSI || extClass == WLDP_EXT_MSI || extClass == WLDP_EXT_PE) {
        if (trustFlags & WLDP_TRUST_MARK_OF_WEB) {
            return (trustFlags & WLDP_TRUST_SIGNED_VALID)
                ? WLDP_EXECUTION_POLICY_ALLOWED
                : WLDP_EXECUTION_POLICY_BLOCKED;
        }
        if (trustFlags & WLDP_TRUST_SIGNED_VALID) {
            return WLDP_EXECUTION_POLICY_ALLOWED;
        }
        return WLDP_EXECUTION_POLICY_BLOCKED;
    }

    return (trustFlags & WLDP_TRUST_SIGNED_VALID)
        ? WLDP_EXECUTION_POLICY_ALLOWED
        : WLDP_EXECUTION_POLICY_BLOCKED;
}

/* ---- Exported scratch buffer & state management ---- */

WASM_EXPORT BYTE *WldpGetMemoryBuffer(void) {
    return g_scratchBuf;
}

WASM_EXPORT DWORD WldpGetMemoryBufferSize(void) {
    return WLDP_SCRATCH_BUF_SIZE;
}

WASM_EXPORT void WldpResetState(void) {
    g_lockdownMode = WLDP_WINDOWS_LOCKDOWN_MODE_UNLOCKED;
    g_globalLockdownMode = WLDP_WINDOWS_LOCKDOWN_MODE_UNLOCKED;
    g_lockdownRestriction = WLDP_WINDOWS_LOCKDOWN_RESTRICTION_NONE;
    g_securityFlags = WLDP_LOCKDOWN_OFF;
    g_dynamicCodePolicyEnabled = FALSE;
    g_isProductionConfig = TRUE;
    g_isWcosProductionConfig = FALSE;

    wldp_zero(g_classTable, sizeof(g_classTable));
    g_classCount = 0u;

    wldp_zero(g_hashTable, sizeof(g_hashTable));
    g_hashCount = 0u;

    wldp_zero(g_appTable, sizeof(g_appTable));
    g_appCount = 0u;

    wldp_zero(g_policySettings, sizeof(g_policySettings));
    wldp_zero(g_devSecInfo, sizeof(g_devSecInfo));
    g_devSecInfoLen = 0u;
    wldp_zero(g_scratchBuf, sizeof(g_scratchBuf));
}

WASM_EXPORT DWORD WldpGetStateChecksum(void) {
    DWORD h = 2166136261u;
    h = wldp_fnv1a_bytes((const BYTE *)&g_lockdownMode, sizeof(g_lockdownMode), h);
    h = wldp_fnv1a_bytes((const BYTE *)&g_lockdownRestriction, sizeof(g_lockdownRestriction), h);
    h = wldp_fnv1a_bytes((const BYTE *)&g_securityFlags, sizeof(g_securityFlags), h);
    h = wldp_fnv1a_bytes((const BYTE *)&g_dynamicCodePolicyEnabled, sizeof(g_dynamicCodePolicyEnabled), h);
    h = wldp_fnv1a_bytes((const BYTE *)&g_classCount, sizeof(g_classCount), h);
    h = wldp_fnv1a_bytes((const BYTE *)&g_hashCount, sizeof(g_hashCount), h);
    h = wldp_fnv1a_bytes((const BYTE *)&g_appCount, sizeof(g_appCount), h);
    return h;
}

/* ---- Lockdown mode & restriction APIs (wldp.h) ---- */

WASM_EXPORT HRESULT WldpSetWindowsLockdownMode(DWORD mode) {
    if (mode >= WLDP_WINDOWS_LOCKDOWN_MODE_MAX) {
        return E_INVALIDARG;
    }
    if (g_lockdownMode == WLDP_WINDOWS_LOCKDOWN_MODE_LOCKED &&
        mode != WLDP_WINDOWS_LOCKDOWN_MODE_LOCKED &&
        g_lockdownRestriction != WLDP_WINDOWS_LOCKDOWN_RESTRICTION_NONE) {
        return E_ACCESSDENIED;
    }
    g_lockdownMode = mode;
    return S_OK;
}

WASM_EXPORT HRESULT WldpQueryWindowsLockdownMode(DWORD *lockdownMode) {
    if (!lockdownMode) {
        return E_POINTER;
    }
    *lockdownMode = g_lockdownMode;
    return S_OK;
}

WASM_EXPORT HRESULT WldpSetGlobalLockdownMode(DWORD mode) {
    if (mode >= WLDP_WINDOWS_LOCKDOWN_MODE_MAX) {
        return E_INVALIDARG;
    }
    g_globalLockdownMode = mode;
    return S_OK;
}

WASM_EXPORT HRESULT WldpQueryGlobalLockdownMode(DWORD *lockdownMode) {
    if (!lockdownMode) {
        return E_POINTER;
    }
    *lockdownMode = g_globalLockdownMode;
    return S_OK;
}

WASM_EXPORT HRESULT WldpSetWindowsLockdownRestriction(DWORD restriction) {
    if (restriction >= WLDP_WINDOWS_LOCKDOWN_RESTRICTION_MAX) {
        return E_INVALIDARG;
    }
    if (g_lockdownRestriction == WLDP_WINDOWS_LOCKDOWN_RESTRICTION_NOUNLOCK_PERMANENT &&
        restriction != WLDP_WINDOWS_LOCKDOWN_RESTRICTION_NOUNLOCK_PERMANENT) {
        return E_ACCESSDENIED;
    }
    g_lockdownRestriction = restriction;
    return S_OK;
}

WASM_EXPORT HRESULT WldpQueryWindowsLockdownRestriction(DWORD *lockdownRestriction) {
    if (!lockdownRestriction) {
        return E_POINTER;
    }
    *lockdownRestriction = g_lockdownRestriction;
    return S_OK;
}

WASM_EXPORT HRESULT WldpSetSecurityState(DWORD flags) {
    g_securityFlags = flags | WLDP_LOCKDOWN_DEFINED_FLAG;
    return S_OK;
}

WASM_EXPORT HRESULT WldpQuerySecurityState(DWORD *flags) {
    if (!flags) {
        return E_POINTER;
    }
    *flags = g_securityFlags;
    return S_OK;
}

/* ---- Dynamic code policy ---- */

WASM_EXPORT HRESULT WldpSetDynamicCodePolicyEnabled(BOOL isEnabled) {
    g_dynamicCodePolicyEnabled = isEnabled ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT WldpIsDynamicCodePolicyEnabled(BOOL *isEnabled) {
    if (!isEnabled) {
        return E_POINTER;
    }
    *isEnabled = g_dynamicCodePolicyEnabled;
    return S_OK;
}

/* ---- Production configuration ---- */

WASM_EXPORT HRESULT WldpIsProductionConfiguration(BOOL *isProd) {
    if (!isProd) {
        return E_POINTER;
    }
    *isProd = g_isProductionConfig;
    return S_OK;
}

WASM_EXPORT HRESULT WldpIsWcosProductionConfiguration(BOOL *isProd) {
    if (!isProd) {
        return E_POINTER;
    }
    *isProd = g_isWcosProductionConfig;
    return S_OK;
}

WASM_EXPORT HRESULT WldpResetProductionConfiguration(void) {
    g_isProductionConfig = TRUE;
    g_isWcosProductionConfig = FALSE;
    return S_OK;
}

/* ---- Device security information ---- */

WASM_EXPORT HRESULT WldpSetDeviceSecurityInformation(const BYTE *info, DWORD size) {
    if (size > WLDP_DEV_SEC_INFO_MAX) {
        return E_INVALIDARG;
    }
    if (size > 0u && !info) {
        return E_POINTER;
    }
    wldp_zero(g_devSecInfo, sizeof(g_devSecInfo));
    if (size > 0u) {
        wldp_copy(g_devSecInfo, info, size);
    }
    g_devSecInfoLen = size;
    return S_OK;
}

WASM_EXPORT HRESULT WldpQueryDeviceSecurityInformation(BYTE *info, DWORD size, DWORD *returnLen) {
    if (returnLen) {
        *returnLen = g_devSecInfoLen;
    }
    if (g_devSecInfoLen == 0u) {
        return S_OK;
    }
    if (!info) {
        return E_POINTER;
    }
    if (size < g_devSecInfoLen) {
        return HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER);
    }
    wldp_copy(info, g_devSecInfo, g_devSecInfoLen);
    return S_OK;
}

/* ---- Policy settings ---- */

WASM_EXPORT HRESULT WldpSetPolicySettingValue(DWORD settingId, DWORD value) {
    DWORD i;
    DWORD freeSlot = WLDP_MAX_POLICY_SETTINGS;
    for (i = 0; i < WLDP_MAX_POLICY_SETTINGS; i++) {
        if (g_policySettings[i].used && g_policySettings[i].id == settingId) {
            g_policySettings[i].value = value;
            return S_OK;
        }
        if (!g_policySettings[i].used && freeSlot == WLDP_MAX_POLICY_SETTINGS) {
            freeSlot = i;
        }
    }
    if (freeSlot >= WLDP_MAX_POLICY_SETTINGS) {
        return E_OUTOFMEMORY;
    }
    g_policySettings[freeSlot].used = 1u;
    g_policySettings[freeSlot].id = settingId;
    g_policySettings[freeSlot].value = value;
    return S_OK;
}

WASM_EXPORT HRESULT WldpQueryPolicySettingValue(DWORD settingId, DWORD *outValue) {
    DWORD i;
    if (!outValue) {
        return E_POINTER;
    }
    for (i = 0; i < WLDP_MAX_POLICY_SETTINGS; i++) {
        if (g_policySettings[i].used && g_policySettings[i].id == settingId) {
            *outValue = g_policySettings[i].value;
            return S_OK;
        }
    }
    *outValue = 0u;
    return HRESULT_FROM_WIN32(ERROR_NOT_FOUND);
}

/* ---- Extension classification APIs ---- */

WASM_EXPORT DWORD WldpClassifyExtensionA(LPCSTR pathA) {
    size_t len = wldp_strlen_a(pathA);
    const WldpExtRule *rule = wldp_find_ext_rule_a(pathA, len);
    return rule ? (DWORD)rule->cls : WLDP_EXT_UNKNOWN;
}

WASM_EXPORT DWORD WldpClassifyExtensionW(LPCWSTR pathW) {
    size_t len = wldp_strlen_w(pathW);
    const WldpExtRule *rule = wldp_find_ext_rule_w(pathW, len);
    return rule ? (DWORD)rule->cls : WLDP_EXT_UNKNOWN;
}

WASM_EXPORT DWORD WldpGetHostDefaultForExtensionA(LPCSTR pathA) {
    size_t len = wldp_strlen_a(pathA);
    const WldpExtRule *rule = wldp_find_ext_rule_a(pathA, len);
    return rule ? (DWORD)rule->host : WLDP_HOST_ID_UNKNOWN;
}

/* ---- Lockdown policy evaluation (wldp.h) ---- */

WASM_EXPORT HRESULT WldpGetLockdownPolicy(
    const WLDP_HOST_INFORMATION *hostInfo,
    DWORD *lockdownState,
    DWORD flags)
{
    DWORD hostId = WLDP_HOST_ID_GLOBAL;
    DWORD extClass = WLDP_EXT_UNKNOWN;

    if (!lockdownState) {
        return E_POINTER;
    }
    if (flags != 0u) {
        return WLDP_E_INVALID_FLAG;
    }

    if (hostInfo) {
        if (hostInfo->dwRevision != 1u && hostInfo->dwRevision != 0u) {
            return E_INVALIDARG;
        }
        if (hostInfo->dwHostId >= WLDP_HOST_ID_MAX) {
            return WLDP_E_INVALID_ARGUMENT;
        }
        hostId = hostInfo->dwHostId;
        if (hostInfo->szSource) {
            extClass = WldpClassifyExtensionW(hostInfo->szSource);
            if (hostId == WLDP_HOST_ID_UNKNOWN) {
                const WldpExtRule *rule = wldp_find_ext_rule_w(
                    hostInfo->szSource, wldp_strlen_w(hostInfo->szSource));
                if (rule) {
                    hostId = rule->host;
                }
            }
        }
    }

    *lockdownState = wldp_compute_lockdown_policy(hostId, extClass);
    return S_OK;
}

WASM_EXPORT HRESULT WldpGetLockdownPolicyEx(
    DWORD hostId,
    LPCSTR sourcePathA,
    DWORD *lockdownState,
    DWORD flags)
{
    DWORD extClass = WLDP_EXT_UNKNOWN;
    if (!lockdownState) {
        return E_POINTER;
    }
    if (flags != 0u) {
        return WLDP_E_INVALID_FLAG;
    }
    if (hostId >= WLDP_HOST_ID_MAX) {
        return WLDP_E_INVALID_ARGUMENT;
    }
    if (sourcePathA) {
        const WldpExtRule *rule = wldp_find_ext_rule_a(sourcePathA, wldp_strlen_a(sourcePathA));
        if (rule) {
            extClass = rule->cls;
            if (hostId == WLDP_HOST_ID_UNKNOWN) {
                hostId = rule->host;
            }
        }
    }
    *lockdownState = wldp_compute_lockdown_policy(hostId, extClass);
    return S_OK;
}

/* ---- Approved CLSID allowlist hash table (wldp.h) ---- */

WASM_EXPORT HRESULT WldpAddApprovedClass(const BYTE *classId16, DWORD hostId) {
    DWORD slot = 0u;
    if (!classId16) {
        return E_POINTER;
    }
    if (hostId >= WLDP_HOST_ID_MAX) {
        return WLDP_E_INVALID_ARGUMENT;
    }
    if (wldp_clsid_lookup(classId16, hostId, &slot, 1)) {
        return S_OK;
    }
    if (g_classCount >= WLDP_CLASS_TABLE_CAP - 16u || slot >= WLDP_CLASS_TABLE_CAP) {
        return E_OUTOFMEMORY;
    }
    g_classTable[slot].state = WLDP_SLOT_OCCUPIED;
    g_classTable[slot].hostId = hostId;
    wldp_copy(g_classTable[slot].clsid, classId16, 16u);
    g_classCount++;
    return S_OK;
}

WASM_EXPORT HRESULT WldpRemoveApprovedClass(const BYTE *classId16, DWORD hostId) {
    DWORD slot = 0u;
    if (!classId16) {
        return E_POINTER;
    }
    if (hostId >= WLDP_HOST_ID_MAX) {
        return WLDP_E_INVALID_ARGUMENT;
    }
    if (!wldp_clsid_lookup(classId16, hostId, &slot, 1)) {
        return S_FALSE;
    }
    g_classTable[slot].state = WLDP_SLOT_TOMBSTONE;
    wldp_zero(g_classTable[slot].clsid, 16u);
    g_classTable[slot].hostId = 0u;
    if (g_classCount > 0u) {
        g_classCount--;
    }
    return S_OK;
}

WASM_EXPORT void WldpClearApprovedClasses(void) {
    wldp_zero(g_classTable, sizeof(g_classTable));
    g_classCount = 0u;
}

WASM_EXPORT DWORD WldpGetApprovedClassCount(void) {
    return g_classCount;
}

WASM_EXPORT HRESULT WldpIsClassInApprovedList(
    const BYTE *classId16,
    const WLDP_HOST_INFORMATION *hostInfo,
    BOOL *isApproved,
    DWORD optionalFlags)
{
    DWORD hostId = WLDP_HOST_ID_ALL;
    if (!classId16 || !isApproved) {
        return E_POINTER;
    }
    if (optionalFlags != 0u) {
        return WLDP_E_INVALID_FLAG;
    }
    *isApproved = FALSE;

    if (hostInfo) {
        if (hostInfo->dwHostId >= WLDP_HOST_ID_MAX) {
            return WLDP_E_INVALID_ARGUMENT;
        }
        hostId = hostInfo->dwHostId;
    }

    if (wldp_clsid_lookup(classId16, hostId, NULL, 1)) {
        *isApproved = TRUE;
        return S_OK;
    }
    if (hostId != WLDP_HOST_ID_ALL && wldp_clsid_lookup(classId16, WLDP_HOST_ID_ALL, NULL, 1)) {
        *isApproved = TRUE;
        return S_OK;
    }
    return S_OK;
}

/* ---- Approved 32-byte digest allowlist hash table ---- */

WASM_EXPORT HRESULT WldpAddApprovedHash(const BYTE *hash32, DWORD hostId) {
    DWORD slot = 0u;
    if (!hash32) {
        return E_POINTER;
    }
    if (hostId >= WLDP_HOST_ID_MAX) {
        return WLDP_E_INVALID_ARGUMENT;
    }
    if (wldp_hash_lookup(hash32, hostId, &slot, 1)) {
        return S_OK;
    }
    if (g_hashCount >= WLDP_HASH_TABLE_CAP - 16u || slot >= WLDP_HASH_TABLE_CAP) {
        return E_OUTOFMEMORY;
    }
    g_hashTable[slot].state = WLDP_SLOT_OCCUPIED;
    g_hashTable[slot].hostId = hostId;
    wldp_copy(g_hashTable[slot].hash, hash32, 32u);
    g_hashCount++;
    return S_OK;
}

WASM_EXPORT HRESULT WldpRemoveApprovedHash(const BYTE *hash32, DWORD hostId) {
    DWORD slot = 0u;
    if (!hash32) {
        return E_POINTER;
    }
    if (hostId >= WLDP_HOST_ID_MAX) {
        return WLDP_E_INVALID_ARGUMENT;
    }
    if (!wldp_hash_lookup(hash32, hostId, &slot, 1)) {
        return S_FALSE;
    }
    g_hashTable[slot].state = WLDP_SLOT_TOMBSTONE;
    wldp_zero(g_hashTable[slot].hash, 32u);
    g_hashTable[slot].hostId = 0u;
    if (g_hashCount > 0u) {
        g_hashCount--;
    }
    return S_OK;
}

WASM_EXPORT HRESULT WldpIsHashApproved(const BYTE *hash32, DWORD hostId, BOOL *isApproved) {
    if (!hash32 || !isApproved) {
        return E_POINTER;
    }
    if (hostId >= WLDP_HOST_ID_MAX) {
        return WLDP_E_INVALID_ARGUMENT;
    }
    *isApproved = wldp_is_hash_approved_internal(hash32, hostId) ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT void WldpClearApprovedHashes(void) {
    wldp_zero(g_hashTable, sizeof(g_hashTable));
    g_hashCount = 0u;
}

WASM_EXPORT DWORD WldpGetApprovedHashCount(void) {
    return g_hashCount;
}

/* ---- Approved package / app allowlist ---- */

WASM_EXPORT HRESULT WldpAddApprovedApp(LPCSTR packageFamilyA) {
    size_t len = wldp_strlen_a(packageFamilyA);
    DWORD h;
    DWORD i;
    DWORD freeSlot = WLDP_APP_TABLE_CAP;

    if (!packageFamilyA || len == 0 || len >= WLDP_APP_NAME_MAX) {
        return E_INVALIDARG;
    }
    h = wldp_fnv1a_ci_a(packageFamilyA, len);
    for (i = 0; i < WLDP_APP_TABLE_CAP; i++) {
        if (g_appTable[i].used && g_appTable[i].hash == h &&
            wldp_strlen_a(g_appTable[i].name) == len &&
            wldp_streq_ci_a(g_appTable[i].name, packageFamilyA, len)) {
            return S_OK;
        }
        if (!g_appTable[i].used && freeSlot == WLDP_APP_TABLE_CAP) {
            freeSlot = i;
        }
    }
    if (freeSlot >= WLDP_APP_TABLE_CAP) {
        return E_OUTOFMEMORY;
    }
    g_appTable[freeSlot].used = 1u;
    g_appTable[freeSlot].hash = h;
    wldp_copy(g_appTable[freeSlot].name, packageFamilyA, len);
    g_appTable[freeSlot].name[len] = '\0';
    g_appCount++;
    return S_OK;
}

WASM_EXPORT HRESULT WldpIsAppApprovedByPolicy(LPCSTR packageFamilyA, BOOL *isApproved) {
    size_t len;
    DWORD h;
    DWORD i;
    if (!packageFamilyA || !isApproved) {
        return E_POINTER;
    }
    *isApproved = FALSE;
    len = wldp_strlen_a(packageFamilyA);
    if (len == 0 || len >= WLDP_APP_NAME_MAX) {
        return S_OK;
    }
    if (g_lockdownMode != WLDP_WINDOWS_LOCKDOWN_MODE_LOCKED) {
        *isApproved = TRUE;
        return S_OK;
    }
    h = wldp_fnv1a_ci_a(packageFamilyA, len);
    for (i = 0; i < WLDP_APP_TABLE_CAP; i++) {
        if (g_appTable[i].used && g_appTable[i].hash == h &&
            wldp_strlen_a(g_appTable[i].name) == len &&
            wldp_streq_ci_a(g_appTable[i].name, packageFamilyA, len)) {
            *isApproved = TRUE;
            return S_OK;
        }
    }
    return S_OK;
}

WASM_EXPORT void WldpClearApprovedApps(void) {
    wldp_zero(g_appTable, sizeof(g_appTable));
    g_appCount = 0u;
}

/* ---- SIP / trust decision matrix & execution policy ---- */

WASM_EXPORT HRESULT WldpSipDecisionMatrix(
    DWORD mode,
    DWORD hostId,
    DWORD extClass,
    BYTE  trustFlags,
    DWORD *decisionOut)
{
    if (!decisionOut) {
        return E_POINTER;
    }
    if (mode >= WLDP_WINDOWS_LOCKDOWN_MODE_MAX || hostId >= WLDP_HOST_ID_MAX) {
        return E_INVALIDARG;
    }
    *decisionOut = wldp_sip_decide(mode, hostId, extClass, (DWORD)trustFlags);
    return S_OK;
}

WASM_EXPORT HRESULT WldpEvaluateExecutionPolicy(
    DWORD hostId,
    LPCSTR sourcePathA,
    const BYTE *hash32,
    BYTE  trustFlags,
    DWORD evalOptions,
    DWORD *execPolicy)
{
    DWORD extClass = WLDP_EXT_UNKNOWN;
    DWORD effectiveTrust = (DWORD)trustFlags;

    if (!execPolicy) {
        return E_POINTER;
    }
    if (hostId >= WLDP_HOST_ID_MAX) {
        return WLDP_E_INVALID_ARGUMENT;
    }
    if (evalOptions & ~WLDP_EXECUTION_EVALUATION_OPTION_EXECUTE_IN_INTERACTIVE_SESSION) {
        return WLDP_E_INVALID_FLAG;
    }

    if (sourcePathA) {
        const WldpExtRule *rule = wldp_find_ext_rule_a(sourcePathA, wldp_strlen_a(sourcePathA));
        if (rule) {
            extClass = rule->cls;
            if (hostId == WLDP_HOST_ID_UNKNOWN) {
                hostId = rule->host;
            }
        }
    }

    if (hash32 && wldp_is_hash_approved_internal(hash32, hostId)) {
        effectiveTrust |= WLDP_TRUST_ALLOWLISTED;
    }

    *execPolicy = wldp_sip_decide(g_lockdownMode, hostId, extClass, effectiveTrust);
    return S_OK;
}

WASM_EXPORT HRESULT WldpCanExecuteFile(
    LPCSTR sourcePathA,
    BYTE  trustFlags,
    const BYTE *hash32,
    DWORD *decision)
{
    if (!sourcePathA || !decision) {
        return E_POINTER;
    }
    return WldpEvaluateExecutionPolicy(
        WLDP_HOST_ID_UNKNOWN,
        sourcePathA,
        hash32,
        trustFlags,
        WLDP_EXECUTION_EVALUATION_OPTION_NONE,
        decision);
}
