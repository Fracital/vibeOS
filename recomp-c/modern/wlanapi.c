/*
 * Modern Windows wlanapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Native Wifi SDK contracts:
 *       wlanapi.h  (WLAN_API_VERSION_1_0/2_0, WLAN_INTERFACE_STATE,
 *                   WLAN_INTERFACE_INFO/LIST, WLAN_AVAILABLE_NETWORK/LIST,
 *                   WLAN_BSS_ENTRY/LIST, WLAN_PROFILE_INFO/LIST,
 *                   WLAN_CONNECTION_MODE, WLAN_AVAILABLE_NETWORK_*,
 *                   WLAN_PROFILE_*, WlanOpenHandle, WlanCloseHandle,
 *                   WlanAllocateMemory, WlanFreeMemory, WlanEnumInterfaces,
 *                   WlanScan, WlanConnect, WlanDisconnect,
 *                   WlanGetAvailableNetworkList, WlanGetNetworkBssList,
 *                   WlanGetProfileList, WlanGetProfile, WlanSetProfile,
 *                   WlanDeleteProfile, WlanGetProfileIndex,
 *                   WlanRenameProfile, WlanSetProfilePosition,
 *                   WlanReasonCodeToString, WlanDoesBssMatchSecurity,
 *                   WlanStringToSsid, WlanSsidToDisplayName,
 *                   WlanSignalValueToBar)
 *       wlclient.h (WLAN reason code ranges and profile validation rules)
 *       windot11.h (DOT11_SSID, DOT11_SSID_MAX_LENGTH, DOT11_BSS_TYPE,
 *                   DOT11_PHY_TYPE, DOT11_AUTH_ALGORITHM,
 *                   DOT11_CIPHER_ALGORITHM)
 *       winerror.h (ERROR_SUCCESS, ERROR_ACCESS_DENIED, ERROR_INVALID_HANDLE,
 *                   ERROR_NOT_ENOUGH_MEMORY, ERROR_NOT_READY,
 *                   ERROR_GEN_FAILURE, ERROR_INVALID_PARAMETER,
 *                   ERROR_INSUFFICIENT_BUFFER, ERROR_ALREADY_EXISTS,
 *                   ERROR_NO_MORE_ITEMS, ERROR_NOT_FOUND, ERROR_BAD_PROFILE,
 *                   ERROR_INVALID_STATE)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/wireless_bt/wlan_bt.rs
 *         (VIBEOS_WIFI_6E_GUID, seeded virtual APs, DOT11_AUTH/CIPHER XML
 *          mappings, rssi_to_signal_quality, mask_key_material_xml,
 *          WlanProfile XML structure)
 *       rust/crates/vibe-win/src/compat_win32_dlls.rs
 *         (wlanutil.dll SSID length<=32 validation, display name formatting,
 *          signal quality to 0..5 bar conversion)
 *       src/nt/x86hle/win32ApiCatalog.ts
 *         (wlanapi.dll exported function surface)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef uint32_t HANDLE;
typedef uint64_t ULONGLONG;

typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef BYTE        *LPBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS             0u
#define ERROR_ACCESS_DENIED       5u
#define ERROR_INVALID_HANDLE      6u
#define ERROR_NOT_ENOUGH_MEMORY   8u
#define ERROR_NOT_READY           21u
#define ERROR_GEN_FAILURE         31u
#define ERROR_INVALID_PARAMETER   87u
#define ERROR_INSUFFICIENT_BUFFER 122u
#define ERROR_ALREADY_EXISTS      183u
#define ERROR_NO_MORE_ITEMS       259u
#define ERROR_NOT_FOUND           1168u
#define ERROR_BAD_PROFILE         1206u
#define ERROR_INVALID_STATE       5023u

/* ---- WLAN API versions and limits (wlanapi.h / windot11.h) ---- */

#define WLAN_API_VERSION_1_0    1u
#define WLAN_API_VERSION_2_0    2u
#define WLAN_MAX_NAME_LENGTH    256u
#define WLAN_MAX_PHY_TYPE_NUM   8u
#define DOT11_SSID_MAX_LENGTH   32u

#define WLAN_AVAILABLE_NETWORK_CONNECTED                          0x00000001u
#define WLAN_AVAILABLE_NETWORK_HAS_PROFILE                        0x00000002u
#define WLAN_AVAILABLE_NETWORK_CONSOLE_USER_PROFILE               0x00000004u

#define WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_ADHOC_PROFILES         0x00000001u
#define WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_MANUAL_HIDDEN_PROFILES 0x00000002u

#define WLAN_PROFILE_GROUP_POLICY      0x00000001u
#define WLAN_PROFILE_USER              0x00000002u
#define WLAN_PROFILE_GET_PLAINTEXT_KEY 0x00000004u

/* ---- WLAN_REASON_CODE (wlanapi.h / wlclient.h) ---- */

#define WLAN_REASON_CODE_SUCCESS                           0u
#define WLAN_REASON_CODE_UNKNOWN                           0x00010001u
#define WLAN_REASON_CODE_RANGE_SIZE                        0x00010000u
#define WLAN_REASON_CODE_AC_CONNECT_BASE                   0x00030000u
#define WLAN_REASON_CODE_INVALID_PROFILE_SCHEMA            0x00080001u
#define WLAN_REASON_CODE_PROFILE_MISSING                   0x00080002u
#define WLAN_REASON_CODE_INVALID_PROFILE_NAME              0x00080003u
#define WLAN_REASON_CODE_INVALID_PROFILE_TYPE              0x00080004u
#define WLAN_REASON_CODE_INVALID_PHY_TYPE                  0x00080005u
#define WLAN_REASON_CODE_MSM_SECURITY_MISSING              0x00080006u
#define WLAN_REASON_CODE_IHV_SECURITY_NOT_SUPPORTED        0x00080007u
#define WLAN_REASON_CODE_PROFILE_SSID_INVALID              0x00080009u
#define WLAN_REASON_CODE_INVALID_BSS_TYPE                  0x0008000Au
#define WLAN_REASON_CODE_MSMSEC_AUTH_UNKNOWN               0x00090001u
#define WLAN_REASON_CODE_MSMSEC_CIPHER_UNKNOWN             0x00090002u
#define WLAN_REASON_CODE_MSMSEC_AUTH_CIPHER_MISMATCH       0x00090003u
#define WLAN_REASON_CODE_MSMSEC_KEY_REQUIRED               0x00090004u
#define WLAN_REASON_CODE_PROFILE_ALREADY_EXISTS            0x0008000Bu
#define WLAN_REASON_CODE_KEY_MATERIAL_TOO_SHORT            0x00090005u
#define WLAN_REASON_CODE_KEY_MATERIAL_TOO_LONG             0x00090006u

/* ---- WLAN_INTERFACE_STATE (wlanapi.h) ---- */

#define WLAN_INTERFACE_STATE_NOT_READY            0u
#define WLAN_INTERFACE_STATE_CONNECTED            1u
#define WLAN_INTERFACE_STATE_AD_HOC_FORMED        2u
#define WLAN_INTERFACE_STATE_DISCONNECTING        3u
#define WLAN_INTERFACE_STATE_DISCONNECTED         4u
#define WLAN_INTERFACE_STATE_ASSOCIATING          5u
#define WLAN_INTERFACE_STATE_DISCOVERING          6u
#define WLAN_INTERFACE_STATE_AUTHENTICATING       7u

/* ---- DOT11_BSS_TYPE (windot11.h) ---- */

#define DOT11_BSS_TYPE_INFRASTRUCTURE 1u
#define DOT11_BSS_TYPE_INDEPENDENT    2u
#define DOT11_BSS_TYPE_ANY            3u

/* ---- DOT11_PHY_TYPE (windot11.h) ---- */

#define DOT11_PHY_TYPE_UNKNOWN     0u
#define DOT11_PHY_TYPE_FHSS        1u
#define DOT11_PHY_TYPE_DSSS        2u
#define DOT11_PHY_TYPE_IRBASEBAND  3u
#define DOT11_PHY_TYPE_OFDM        4u
#define DOT11_PHY_TYPE_HRDSSS      5u
#define DOT11_PHY_TYPE_ERP         6u
#define DOT11_PHY_TYPE_HT          7u
#define DOT11_PHY_TYPE_VHT         8u
#define DOT11_PHY_TYPE_DMG         9u
#define DOT11_PHY_TYPE_HE          10u
#define DOT11_PHY_TYPE_EHT         11u

/* ---- DOT11_AUTH_ALGORITHM (windot11.h) ---- */

#define DOT11_AUTH_ALGO_80211_OPEN       1u
#define DOT11_AUTH_ALGO_80211_SHARED_KEY 2u
#define DOT11_AUTH_ALGO_WPA              3u
#define DOT11_AUTH_ALGO_WPA_PSK          4u
#define DOT11_AUTH_ALGO_WPA_NONE         5u
#define DOT11_AUTH_ALGO_RSNA             6u
#define DOT11_AUTH_ALGO_RSNA_PSK         7u
#define DOT11_AUTH_ALGO_WPA3             8u
#define DOT11_AUTH_ALGO_WPA3_SAE         9u
#define DOT11_AUTH_ALGO_OWE              10u
#define DOT11_AUTH_ALGO_WPA3_ENT_192     11u

/* ---- DOT11_CIPHER_ALGORITHM (windot11.h) ---- */

#define DOT11_CIPHER_ALGO_NONE           0x00u
#define DOT11_CIPHER_ALGO_WEP40          0x01u
#define DOT11_CIPHER_ALGO_TKIP           0x02u
#define DOT11_CIPHER_ALGO_CCMP           0x04u
#define DOT11_CIPHER_ALGO_WEP104         0x05u
#define DOT11_CIPHER_ALGO_GCMP           0x08u
#define DOT11_CIPHER_ALGO_GCMP_256       0x09u
#define DOT11_CIPHER_ALGO_WEP            0x101u

/* ---- WLAN_CONNECTION_MODE (wlanapi.h) ---- */

#define WLAN_CONNECTION_MODE_PROFILE             0u
#define WLAN_CONNECTION_MODE_TEMPORARY_PROFILE   1u
#define WLAN_CONNECTION_MODE_DISCOVERY_SECURE    2u
#define WLAN_CONNECTION_MODE_DISCOVERY_UNSECURE  3u
#define WLAN_CONNECTION_MODE_AUTO                4u
#define WLAN_CONNECTION_MODE_INVALID             5u

/* ---- Frequency bands ---- */

#define WLAN_BAND_24GHZ 0u
#define WLAN_BAND_5GHZ  1u
#define WLAN_BAND_6GHZ  2u

/* ---- Public SDK wire structs (ILP32 layout matching x86 wlanapi.h) ---- */

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} WLAN_GUID;

typedef struct {
    ULONG uSSIDLength;
    BYTE  ucSSID[DOT11_SSID_MAX_LENGTH];
} DOT11_SSID;

typedef struct {
    BYTE  InterfaceGuid[16];
    WCHAR strInterfaceDescription[WLAN_MAX_NAME_LENGTH];
    DWORD isState;
} WLAN_INTERFACE_INFO;

typedef struct {
    DWORD               dwNumberOfItems;
    DWORD               dwIndex;
    WLAN_INTERFACE_INFO InterfaceInfo[1];
} WLAN_INTERFACE_INFO_LIST;

typedef struct {
    WCHAR strProfileName[WLAN_MAX_NAME_LENGTH];
    DWORD dwFlags;
} WLAN_PROFILE_INFO;

typedef struct {
    DWORD             dwNumberOfItems;
    DWORD             dwIndex;
    WLAN_PROFILE_INFO ProfileInfo[1];
} WLAN_PROFILE_INFO_LIST;

typedef struct {
    WCHAR      strProfileName[WLAN_MAX_NAME_LENGTH];
    DOT11_SSID dot11Ssid;
    DWORD      dot11BssType;
    ULONG      uNumberOfBssids;
    BOOL       bNetworkConnectable;
    DWORD      wlanNotConnectableReason;
    ULONG      uNumberOfPhyTypes;
    DWORD      dot11PhyTypes[WLAN_MAX_PHY_TYPE_NUM];
    BOOL       bMorePhyTypes;
    ULONG      wlanSignalQuality;
    BOOL       bSecurityEnabled;
    DWORD      dot11DefaultAuthAlgorithm;
    DWORD      dot11DefaultCipherAlgorithm;
    DWORD      dwFlags;
    DWORD      dwReserved;
} WLAN_AVAILABLE_NETWORK;

typedef struct {
    DWORD                  dwNumberOfItems;
    DWORD                  dwIndex;
    WLAN_AVAILABLE_NETWORK Network[1];
} WLAN_AVAILABLE_NETWORK_LIST;

typedef struct {
    DOT11_SSID dot11Ssid;
    ULONG      uPhyId;
    BYTE       dot11Bssid[6];
    BYTE       pad0[2];
    DWORD      dot11BssType;
    DWORD      dot11BssPhyType;
    LONG       lRssi;
    ULONG      uLinkQuality;
    BYTE       bInRegDomain;
    BYTE       pad1[1];
    WORD       usBeaconPeriod;
    ULONGLONG  ullTimestamp;
    ULONGLONG  ullHostTimestamp;
    WORD       usCapabilityInformation;
    WORD       pad2;
    ULONG      ulChCenterFrequency;
    DWORD      dwIeOffset;
    DWORD      dwIeSize;
} WLAN_BSS_ENTRY;

typedef struct {
    DWORD          dwTotalSize;
    DWORD          dwNumberOfItems;
    WLAN_BSS_ENTRY wlanBssEntries[1];
} WLAN_BSS_LIST;

/* ---- Static pool capacities ---- */

#define WLAN_MAX_HANDLES     32u
#define WLAN_MAX_INTERFACES  4u
#define WLAN_MAX_NETWORKS    16u
#define WLAN_MAX_BSS_ENTRIES 32u
#define WLAN_MAX_PROFILES    32u
#define WLAN_MAX_XML_LEN     2048u
#define WLAN_MAX_KEY_LEN     128u
#define WLAN_MEM_POOL_SIZE   65536u
#define WLAN_MEM_MAX_BLOCKS  128u

/* ---- Internal state records ---- */

typedef struct {
    BOOL   in_use;
    HANDLE handle;
    DWORD  version;
} WlanHandleRec;

typedef struct {
    BOOL  in_use;
    BYTE  guid[16];
    char  description[WLAN_MAX_NAME_LENGTH];
    DWORD state;
    BYTE  mac[6];
    DWORD phy_type;
    DWORD channel;
    char  connected_ssid[DOT11_SSID_MAX_LENGTH + 1];
    char  connected_profile[WLAN_MAX_NAME_LENGTH];
    DWORD scan_count;
} WlanIfaceRec;

typedef struct {
    BOOL  in_use;
    BYTE  iface_guid[16];
    char  ssid[DOT11_SSID_MAX_LENGTH + 1];
    DWORD ssid_len;
    DWORD bss_type;
    DWORD phy_types[WLAN_MAX_PHY_TYPE_NUM];
    DWORD phy_count;
    LONG  rssi_dbm;
    DWORD auth;
    DWORD cipher;
    DWORD freq_mhz;
    DWORD channel;
    DWORD num_bssids;
    char  expected_key[WLAN_MAX_KEY_LEN];
} WlanNetworkRec;

typedef struct {
    BOOL  in_use;
    BYTE  iface_guid[16];
    char  ssid[DOT11_SSID_MAX_LENGTH + 1];
    DWORD ssid_len;
    BYTE  bssid[6];
    DWORD bss_type;
    DWORD phy_type;
    LONG  rssi_dbm;
    WORD  beacon_period;
    WORD  capability;
    DWORD freq_khz;
    DWORD auth;
    DWORD cipher;
} WlanBssRec;

typedef struct {
    BOOL  in_use;
    BYTE  iface_guid[16];
    char  name[WLAN_MAX_NAME_LENGTH];
    char  ssid[DOT11_SSID_MAX_LENGTH + 1];
    DWORD ssid_len;
    DWORD auth;
    DWORD cipher;
    BOOL  auto_connect;
    DWORD flags;
    char  passphrase[WLAN_MAX_KEY_LEN];
    char  xml[WLAN_MAX_XML_LEN];
    DWORD xml_len;
} WlanProfileRec;

typedef struct {
    BOOL  in_use;
    DWORD offset;
    DWORD size;
} WlanMemBlock;

/* Default virtual Wi-Fi 6E interface GUID matching vibe-win wlan_bt.rs. */
static const BYTE kDefaultWifi6eGuid[16] = {
    0x76, 0x69, 0x62, 0x65, 0x00, 0x06, 0x45, 0x11,
    0x80, 0x21, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06
};

static const char kMaskedKeyMaterial[] = "01000000D08C9DDF0115D1118C7A00C04FC297EB";

static BOOL           g_initialized = FALSE;
static DWORD          g_next_handle = 1u;
static WlanHandleRec  g_handles[WLAN_MAX_HANDLES];
static WlanIfaceRec   g_interfaces[WLAN_MAX_INTERFACES];
static WlanNetworkRec g_networks[WLAN_MAX_NETWORKS];
static WlanBssRec     g_bss_entries[WLAN_MAX_BSS_ENTRIES];
static WlanProfileRec g_profiles[WLAN_MAX_PROFILES];

static BYTE         g_mem_pool[WLAN_MEM_POOL_SIZE];
static WlanMemBlock g_mem_blocks[WLAN_MEM_MAX_BLOCKS];

/* ---- Freestanding memory and string helpers ---- */

static void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; ++i) {
        p[i] = 0;
    }
}

static void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; ++i) {
        d[i] = s[i];
    }
}

static int mem_cmp(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < n; ++i) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

static BYTE ascii_tolower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

static BOOL ascii_isspace(BYTE c) {
    return (c == (BYTE)' ' || c == (BYTE)'\t' || c == (BYTE)'\r' || c == (BYTE)'\n');
}

static DWORD str_len(LPCSTR s) {
    DWORD n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        ++n;
    }
    return n;
}

static DWORD wstr_len(LPCWSTR s) {
    DWORD n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != 0) {
        ++n;
    }
    return n;
}

static DWORD str_copy_cap(LPSTR dst, DWORD cap, LPCSTR src) {
    DWORD i = 0;
    if (!dst || cap == 0) {
        return 0;
    }
    if (!src) {
        dst[0] = '\0';
        return 0;
    }
    while (src[i] != '\0' && i + 1u < cap) {
        dst[i] = src[i];
        ++i;
    }
    dst[i] = '\0';
    return i;
}

static BOOL str_eq_n(LPCSTR a, DWORD alen, LPCSTR b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return FALSE;
    }
    for (i = 0; i < alen; ++i) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL str_ieq_n(LPCSTR a, DWORD alen, LPCSTR b, DWORD blen) {
    DWORD i;
    if (alen != blen) {
        return FALSE;
    }
    for (i = 0; i < alen; ++i) {
        if (ascii_tolower((BYTE)a[i]) != ascii_tolower((BYTE)b[i])) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL str_eq(LPCSTR a, LPCSTR b) {
    if (!a || !b) {
        return FALSE;
    }
    return str_eq_n(a, str_len(a), b, str_len(b));
}

static DWORD utf8_to_wstr(LPCSTR src, DWORD src_len, LPWSTR dst, DWORD dst_cap) {
    DWORD i = 0;
    DWORD out = 0;
    if (!dst || dst_cap == 0) {
        return 0;
    }
    while (i < src_len && out + 1u < dst_cap) {
        BYTE c = (BYTE)src[i];
        if (c < 0x80u) {
            dst[out++] = (WCHAR)c;
            ++i;
        } else if ((c & 0xE0u) == 0xC0u && i + 1u < src_len) {
            DWORD cp = ((DWORD)(c & 0x1Fu) << 6) | (DWORD)((BYTE)src[i + 1u] & 0x3Fu);
            dst[out++] = (WCHAR)cp;
            i += 2u;
        } else if ((c & 0xF0u) == 0xE0u && i + 2u < src_len) {
            DWORD cp = ((DWORD)(c & 0x0Fu) << 12) |
                       ((DWORD)((BYTE)src[i + 1u] & 0x3Fu) << 6) |
                       (DWORD)((BYTE)src[i + 2u] & 0x3Fu);
            dst[out++] = (WCHAR)cp;
            i += 3u;
        } else {
            dst[out++] = (WCHAR)'?';
            ++i;
        }
    }
    dst[out] = 0;
    return out;
}

static DWORD wstr_to_utf8(LPCWSTR src, DWORD src_len, LPSTR dst, DWORD dst_cap) {
    DWORD i = 0;
    DWORD out = 0;
    if (!dst || dst_cap == 0) {
        return 0;
    }
    while (i < src_len && out + 1u < dst_cap) {
        WCHAR w = src[i++];
        if (w < 0x80u) {
            dst[out++] = (char)w;
        } else if (w < 0x800u && out + 2u < dst_cap) {
            dst[out++] = (char)(0xC0u | (w >> 6));
            dst[out++] = (char)(0x80u | (w & 0x3Fu));
        } else if (out + 3u < dst_cap) {
            dst[out++] = (char)(0xE0u | (w >> 12));
            dst[out++] = (char)(0x80u | ((w >> 6) & 0x3Fu));
            dst[out++] = (char)(0x80u | (w & 0x3Fu));
        } else {
            break;
        }
    }
    dst[out] = '\0';
    return out;
}

static BOOL str_find_sub(LPCSTR hay, DWORD hay_len, LPCSTR needle, DWORD needle_len, DWORD *out_pos) {
    DWORD i;
    DWORD j;
    if (needle_len == 0) {
        if (out_pos) {
            *out_pos = 0;
        }
        return TRUE;
    }
    if (needle_len > hay_len) {
        return FALSE;
    }
    for (i = 0; i <= hay_len - needle_len; ++i) {
        BOOL match = TRUE;
        for (j = 0; j < needle_len; ++j) {
            if (hay[i + j] != needle[j]) {
                match = FALSE;
                break;
            }
        }
        if (match) {
            if (out_pos) {
                *out_pos = i;
            }
            return TRUE;
        }
    }
    return FALSE;
}

static BOOL append_bytes(LPSTR dst, DWORD cap, DWORD *pos, LPCSTR src, DWORD n) {
    DWORD i;
    if (*pos + n + 1u > cap) {
        return FALSE;
    }
    for (i = 0; i < n; ++i) {
        dst[(*pos)++] = src[i];
    }
    dst[*pos] = '\0';
    return TRUE;
}

static BOOL append_cstr(LPSTR dst, DWORD cap, DWORD *pos, LPCSTR src) {
    return append_bytes(dst, cap, pos, src, str_len(src));
}

static BOOL append_xml_escaped(LPSTR dst, DWORD cap, DWORD *pos, LPCSTR src, DWORD n) {
    DWORD i;
    for (i = 0; i < n; ++i) {
        char c = src[i];
        LPCSTR esc = NULL;
        if (c == '&') {
            esc = "&amp;";
        } else if (c == '<') {
            esc = "&lt;";
        } else if (c == '>') {
            esc = "&gt;";
        } else if (c == '"') {
            esc = "&quot;";
        } else if (c == '\'') {
            esc = "&apos;";
        }
        if (esc) {
            if (!append_cstr(dst, cap, pos, esc)) {
                return FALSE;
            }
        } else {
            if (!append_bytes(dst, cap, pos, &c, 1u)) {
                return FALSE;
            }
        }
    }
    return TRUE;
}

static DWORD xml_unescape_into(LPCSTR src, DWORD src_len, LPSTR dst, DWORD cap) {
    DWORD i = 0;
    DWORD out = 0;
    if (!dst || cap == 0) {
        return 0;
    }
    while (i < src_len && out + 1u < cap) {
        if (src[i] == '&') {
            DWORD rem = src_len - i;
            if (rem >= 4u && str_eq_n(src + i, 4u, "&lt;", 4u)) {
                dst[out++] = '<';
                i += 4u;
            } else if (rem >= 4u && str_eq_n(src + i, 4u, "&gt;", 4u)) {
                dst[out++] = '>';
                i += 4u;
            } else if (rem >= 5u && str_eq_n(src + i, 5u, "&amp;", 5u)) {
                dst[out++] = '&';
                i += 5u;
            } else if (rem >= 6u && str_eq_n(src + i, 6u, "&quot;", 6u)) {
                dst[out++] = '"';
                i += 6u;
            } else if (rem >= 6u && str_eq_n(src + i, 6u, "&apos;", 6u)) {
                dst[out++] = '\'';
                i += 6u;
            } else {
                dst[out++] = src[i++];
            }
        } else {
            dst[out++] = src[i++];
        }
    }
    dst[out] = '\0';
    return out;
}

/* ---- First-fit static pool allocator (8-byte aligned) ---- */

static DWORD align_up_8(DWORD n) {
    return (n + 7u) & ~7u;
}

WASM_EXPORT void *WlanAllocateMemory(DWORD dwSize) {
    DWORD aligned;
    DWORD i;
    DWORD j;
    DWORD candidate;
    int free_slot = -1;

    if (dwSize == 0) {
        return NULL;
    }
    aligned = align_up_8(dwSize);
    if (aligned > WLAN_MEM_POOL_SIZE) {
        return NULL;
    }

    for (i = 0; i < WLAN_MEM_MAX_BLOCKS; ++i) {
        if (!g_mem_blocks[i].in_use) {
            free_slot = (int)i;
            break;
        }
    }
    if (free_slot < 0) {
        return NULL;
    }

    candidate = 0;
    for (;;) {
        BOOL overlap = FALSE;
        DWORD next_candidate = candidate;
        if (candidate + aligned > WLAN_MEM_POOL_SIZE) {
            return NULL;
        }
        for (j = 0; j < WLAN_MEM_MAX_BLOCKS; ++j) {
            if (!g_mem_blocks[j].in_use) {
                continue;
            }
            DWORD bstart = g_mem_blocks[j].offset;
            DWORD bend = bstart + g_mem_blocks[j].size;
            if (candidate < bend && candidate + aligned > bstart) {
                overlap = TRUE;
                if (bend > next_candidate) {
                    next_candidate = bend;
                }
            }
        }
        if (!overlap) {
            break;
        }
        candidate = next_candidate;
    }

    g_mem_blocks[free_slot].in_use = TRUE;
    g_mem_blocks[free_slot].offset = candidate;
    g_mem_blocks[free_slot].size = aligned;
    mem_zero(g_mem_pool + candidate, aligned);
    return (void *)(g_mem_pool + candidate);
}

WASM_EXPORT void WlanFreeMemory(void *pMemory) {
    uintptr_t ptr;
    uintptr_t base;
    DWORD offset;
    DWORD i;

    if (!pMemory) {
        return;
    }
    ptr = (uintptr_t)pMemory;
    base = (uintptr_t)g_mem_pool;
    if (ptr < base || ptr >= base + WLAN_MEM_POOL_SIZE) {
        return;
    }
    offset = (DWORD)(ptr - base);
    for (i = 0; i < WLAN_MEM_MAX_BLOCKS; ++i) {
        if (g_mem_blocks[i].in_use && g_mem_blocks[i].offset == offset) {
            g_mem_blocks[i].in_use = FALSE;
            g_mem_blocks[i].offset = 0;
            g_mem_blocks[i].size = 0;
            return;
        }
    }
}

/* ---- Signal, channel, and SSID helpers ---- */

WASM_EXPORT DWORD wlan_rssi_to_signal_quality(int32_t rssiDbm) {
    if (rssiDbm <= -100) {
        return 0u;
    }
    if (rssiDbm >= -50) {
        return 100u;
    }
    return (DWORD)((rssiDbm + 100) * 2);
}

WASM_EXPORT int32_t wlan_signal_quality_to_rssi(DWORD qualityPct) {
    if (qualityPct >= 100u) {
        return -50;
    }
    return (int32_t)(qualityPct / 2u) - 100;
}

WASM_EXPORT BYTE WlanSignalValueToBar(DWORD qualityPct) {
    if (qualityPct == 0u) {
        return 0u;
    }
    if (qualityPct <= 20u) {
        return 1u;
    }
    if (qualityPct <= 40u) {
        return 2u;
    }
    if (qualityPct <= 60u) {
        return 3u;
    }
    if (qualityPct <= 80u) {
        return 4u;
    }
    return 5u;
}

WASM_EXPORT BOOL wlan_is_valid_ssid_len(DWORD len) {
    return (len >= 1u && len <= DOT11_SSID_MAX_LENGTH) ? TRUE : FALSE;
}

WASM_EXPORT DWORD wlan_channel_to_freq_mhz(DWORD band, DWORD channel) {
    if (band == WLAN_BAND_24GHZ) {
        if (channel >= 1u && channel <= 13u) {
            return 2407u + channel * 5u;
        }
        if (channel == 14u) {
            return 2484u;
        }
        return 0u;
    }
    if (band == WLAN_BAND_5GHZ) {
        if (channel >= 36u && channel <= 177u) {
            return 5000u + channel * 5u;
        }
        return 0u;
    }
    if (band == WLAN_BAND_6GHZ) {
        if (channel >= 1u && channel <= 233u) {
            return 5950u + channel * 5u;
        }
        return 0u;
    }
    return 0u;
}

WASM_EXPORT DWORD wlan_freq_mhz_to_channel(DWORD freqMhz) {
    if (freqMhz == 2484u) {
        return 14u;
    }
    if (freqMhz >= 2412u && freqMhz <= 2472u && ((freqMhz - 2407u) % 5u == 0u)) {
        return (freqMhz - 2407u) / 5u;
    }
    if (freqMhz >= 5180u && freqMhz <= 5885u && ((freqMhz - 5000u) % 5u == 0u)) {
        return (freqMhz - 5000u) / 5u;
    }
    if (freqMhz >= 5955u && freqMhz <= 7115u && ((freqMhz - 5950u) % 5u == 0u)) {
        return (freqMhz - 5950u) / 5u;
    }
    return 0u;
}

WASM_EXPORT DWORD WlanStringToSsid(LPCSTR str, BYTE *pOutSsid, DWORD outCap, DWORD *pdwSsidLen) {
    DWORD len;
    if (!str || !pOutSsid || !pdwSsidLen) {
        return ERROR_INVALID_PARAMETER;
    }
    len = str_len(str);
    if (!wlan_is_valid_ssid_len(len)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (outCap < len) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    mem_copy(pOutSsid, str, len);
    *pdwSsidLen = len;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanSsidToDisplayName(const BYTE *pSsid, DWORD ssidLen, LPSTR outBuf, DWORD outCap, DWORD *pdwOutLen) {
    DWORD i;
    if (!pSsid || !outBuf || !pdwOutLen) {
        return ERROR_INVALID_PARAMETER;
    }
    if (ssidLen > DOT11_SSID_MAX_LENGTH) {
        return ERROR_INVALID_PARAMETER;
    }
    if (outCap < ssidLen + 1u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    for (i = 0; i < ssidLen; ++i) {
        BYTE c = pSsid[i];
        outBuf[i] = (c >= 0x20u && c <= 0x7Eu) ? (char)c : '?';
    }
    outBuf[ssidLen] = '\0';
    *pdwOutLen = ssidLen;
    return ERROR_SUCCESS;
}

/* ---- Auth/Cipher validation and compatibility matrix ---- */

WASM_EXPORT BOOL wlan_is_valid_auth_algorithm(DWORD auth) {
    return (auth >= DOT11_AUTH_ALGO_80211_OPEN && auth <= DOT11_AUTH_ALGO_WPA3_ENT_192)
               ? TRUE
               : FALSE;
}

WASM_EXPORT BOOL wlan_is_valid_cipher_algorithm(DWORD cipher) {
    switch (cipher) {
    case DOT11_CIPHER_ALGO_NONE:
    case DOT11_CIPHER_ALGO_WEP40:
    case DOT11_CIPHER_ALGO_TKIP:
    case DOT11_CIPHER_ALGO_CCMP:
    case DOT11_CIPHER_ALGO_WEP104:
    case DOT11_CIPHER_ALGO_GCMP:
    case DOT11_CIPHER_ALGO_GCMP_256:
    case DOT11_CIPHER_ALGO_WEP:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL wlan_auth_requires_key(DWORD auth) {
    if (auth == DOT11_AUTH_ALGO_80211_OPEN || auth == DOT11_AUTH_ALGO_OWE) {
        return FALSE;
    }
    return wlan_is_valid_auth_algorithm(auth);
}

WASM_EXPORT BOOL wlan_is_auth_cipher_compatible(DWORD auth, DWORD cipher) {
    switch (auth) {
    case DOT11_AUTH_ALGO_80211_OPEN:
        return (cipher == DOT11_CIPHER_ALGO_NONE ||
                cipher == DOT11_CIPHER_ALGO_WEP40 ||
                cipher == DOT11_CIPHER_ALGO_WEP104 ||
                cipher == DOT11_CIPHER_ALGO_WEP)
                   ? TRUE
                   : FALSE;
    case DOT11_AUTH_ALGO_80211_SHARED_KEY:
        return (cipher == DOT11_CIPHER_ALGO_WEP40 ||
                cipher == DOT11_CIPHER_ALGO_WEP104 ||
                cipher == DOT11_CIPHER_ALGO_WEP)
                   ? TRUE
                   : FALSE;
    case DOT11_AUTH_ALGO_WPA:
    case DOT11_AUTH_ALGO_WPA_PSK:
    case DOT11_AUTH_ALGO_WPA_NONE:
        return (cipher == DOT11_CIPHER_ALGO_TKIP ||
                cipher == DOT11_CIPHER_ALGO_CCMP)
                   ? TRUE
                   : FALSE;
    case DOT11_AUTH_ALGO_RSNA:
    case DOT11_AUTH_ALGO_RSNA_PSK:
        return (cipher == DOT11_CIPHER_ALGO_TKIP ||
                cipher == DOT11_CIPHER_ALGO_CCMP ||
                cipher == DOT11_CIPHER_ALGO_GCMP)
                   ? TRUE
                   : FALSE;
    case DOT11_AUTH_ALGO_WPA3:
    case DOT11_AUTH_ALGO_WPA3_SAE:
    case DOT11_AUTH_ALGO_OWE:
        return (cipher == DOT11_CIPHER_ALGO_CCMP ||
                cipher == DOT11_CIPHER_ALGO_GCMP ||
                cipher == DOT11_CIPHER_ALGO_GCMP_256)
                   ? TRUE
                   : FALSE;
    case DOT11_AUTH_ALGO_WPA3_ENT_192:
        return (cipher == DOT11_CIPHER_ALGO_GCMP_256) ? TRUE : FALSE;
    default:
        return FALSE;
    }
}

static LPCSTR auth_to_cstr(DWORD auth) {
    switch (auth) {
    case DOT11_AUTH_ALGO_80211_OPEN:       return "open";
    case DOT11_AUTH_ALGO_80211_SHARED_KEY: return "shared";
    case DOT11_AUTH_ALGO_WPA:              return "WPA";
    case DOT11_AUTH_ALGO_WPA_PSK:          return "WPAPSK";
    case DOT11_AUTH_ALGO_WPA_NONE:         return "WPANone";
    case DOT11_AUTH_ALGO_RSNA:             return "WPA2";
    case DOT11_AUTH_ALGO_RSNA_PSK:         return "WPA2PSK";
    case DOT11_AUTH_ALGO_WPA3:             return "WPA3";
    case DOT11_AUTH_ALGO_WPA3_SAE:         return "WPA3SAE";
    case DOT11_AUTH_ALGO_OWE:              return "OWE";
    case DOT11_AUTH_ALGO_WPA3_ENT_192:     return "WPA3ENT192";
    default:                               return NULL;
    }
}

static LPCSTR cipher_to_cstr(DWORD cipher) {
    switch (cipher) {
    case DOT11_CIPHER_ALGO_NONE:     return "none";
    case DOT11_CIPHER_ALGO_WEP40:
    case DOT11_CIPHER_ALGO_WEP104:
    case DOT11_CIPHER_ALGO_WEP:      return "WEP";
    case DOT11_CIPHER_ALGO_TKIP:     return "TKIP";
    case DOT11_CIPHER_ALGO_CCMP:     return "AES";
    case DOT11_CIPHER_ALGO_GCMP:     return "GCMP";
    case DOT11_CIPHER_ALGO_GCMP_256: return "GCMP256";
    default:                         return NULL;
    }
}

WASM_EXPORT DWORD wlan_auth_to_xml_str(DWORD auth, LPSTR outBuf, DWORD outCap) {
    LPCSTR s = auth_to_cstr(auth);
    DWORD len;
    if (!s || !outBuf) {
        return ERROR_INVALID_PARAMETER;
    }
    len = str_len(s);
    if (outCap < len + 1u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    str_copy_cap(outBuf, outCap, s);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wlan_auth_from_xml_str(LPCSTR str, DWORD len, DWORD *pdwAuth) {
    if (!str || !pdwAuth) {
        return ERROR_INVALID_PARAMETER;
    }
    while (len > 0 && ascii_isspace((BYTE)str[0])) {
        ++str;
        --len;
    }
    while (len > 0 && ascii_isspace((BYTE)str[len - 1u])) {
        --len;
    }
    if (str_ieq_n(str, len, "open", 4u)) {
        *pdwAuth = DOT11_AUTH_ALGO_80211_OPEN;
    } else if (str_ieq_n(str, len, "shared", 6u)) {
        *pdwAuth = DOT11_AUTH_ALGO_80211_SHARED_KEY;
    } else if (str_eq_n(str, len, "WPA", 3u)) {
        *pdwAuth = DOT11_AUTH_ALGO_WPA;
    } else if (str_eq_n(str, len, "WPAPSK", 6u)) {
        *pdwAuth = DOT11_AUTH_ALGO_WPA_PSK;
    } else if (str_eq_n(str, len, "WPANone", 7u)) {
        *pdwAuth = DOT11_AUTH_ALGO_WPA_NONE;
    } else if (str_eq_n(str, len, "WPA2", 4u)) {
        *pdwAuth = DOT11_AUTH_ALGO_RSNA;
    } else if (str_eq_n(str, len, "WPA2PSK", 7u)) {
        *pdwAuth = DOT11_AUTH_ALGO_RSNA_PSK;
    } else if (str_eq_n(str, len, "WPA3", 4u)) {
        *pdwAuth = DOT11_AUTH_ALGO_WPA3;
    } else if (str_eq_n(str, len, "WPA3SAE", 7u)) {
        *pdwAuth = DOT11_AUTH_ALGO_WPA3_SAE;
    } else if (str_eq_n(str, len, "OWE", 3u)) {
        *pdwAuth = DOT11_AUTH_ALGO_OWE;
    } else if (str_eq_n(str, len, "WPA3ENT192", 10u)) {
        *pdwAuth = DOT11_AUTH_ALGO_WPA3_ENT_192;
    } else {
        return ERROR_NOT_FOUND;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wlan_cipher_to_xml_str(DWORD cipher, LPSTR outBuf, DWORD outCap) {
    LPCSTR s = cipher_to_cstr(cipher);
    DWORD len;
    if (!s || !outBuf) {
        return ERROR_INVALID_PARAMETER;
    }
    len = str_len(s);
    if (outCap < len + 1u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    str_copy_cap(outBuf, outCap, s);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wlan_cipher_from_xml_str(LPCSTR str, DWORD len, DWORD *pdwCipher) {
    if (!str || !pdwCipher) {
        return ERROR_INVALID_PARAMETER;
    }
    while (len > 0 && ascii_isspace((BYTE)str[0])) {
        ++str;
        --len;
    }
    while (len > 0 && ascii_isspace((BYTE)str[len - 1u])) {
        --len;
    }
    if (str_ieq_n(str, len, "none", 4u)) {
        *pdwCipher = DOT11_CIPHER_ALGO_NONE;
    } else if (str_eq_n(str, len, "WEP", 3u)) {
        *pdwCipher = DOT11_CIPHER_ALGO_WEP;
    } else if (str_eq_n(str, len, "TKIP", 4u)) {
        *pdwCipher = DOT11_CIPHER_ALGO_TKIP;
    } else if (str_eq_n(str, len, "AES", 3u) || str_eq_n(str, len, "CCMP", 4u)) {
        *pdwCipher = DOT11_CIPHER_ALGO_CCMP;
    } else if (str_eq_n(str, len, "GCMP", 4u)) {
        *pdwCipher = DOT11_CIPHER_ALGO_GCMP;
    } else if (str_eq_n(str, len, "GCMP256", 7u)) {
        *pdwCipher = DOT11_CIPHER_ALGO_GCMP_256;
    } else {
        return ERROR_NOT_FOUND;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL WlanDoesBssMatchSecurity(DWORD bssAuth, DWORD bssCipher, DWORD profileAuth, DWORD profileCipher) {
    if (!wlan_is_auth_cipher_compatible(bssAuth, bssCipher)) {
        return FALSE;
    }
    if (!wlan_is_auth_cipher_compatible(profileAuth, profileCipher)) {
        return FALSE;
    }
    if (bssAuth != profileAuth) {
        return FALSE;
    }
    if (bssCipher == profileCipher) {
        return TRUE;
    }
    if ((bssCipher == DOT11_CIPHER_ALGO_WEP &&
         (profileCipher == DOT11_CIPHER_ALGO_WEP40 || profileCipher == DOT11_CIPHER_ALGO_WEP104)) ||
        (profileCipher == DOT11_CIPHER_ALGO_WEP &&
         (bssCipher == DOT11_CIPHER_ALGO_WEP40 || bssCipher == DOT11_CIPHER_ALGO_WEP104))) {
        return TRUE;
    }
    return FALSE;
}

/* ---- State seeding and internal lookup helpers ---- */

static void seed_network(
    DWORD idx,
    const BYTE guid[16],
    LPCSTR ssid,
    DWORD bss_type,
    LONG rssi_dbm,
    DWORD auth,
    DWORD cipher,
    DWORD phy0,
    DWORD phy1,
    DWORD freq_mhz,
    DWORD channel,
    DWORD num_bssids,
    LPCSTR expected_key
) {
    WlanNetworkRec *n = &g_networks[idx];
    mem_zero(n, sizeof(*n));
    n->in_use = TRUE;
    mem_copy(n->iface_guid, guid, 16u);
    n->ssid_len = str_copy_cap(n->ssid, sizeof(n->ssid), ssid);
    n->bss_type = bss_type;
    n->rssi_dbm = rssi_dbm;
    n->auth = auth;
    n->cipher = cipher;
    n->phy_types[0] = phy0;
    n->phy_count = 1u;
    if (phy1 != DOT11_PHY_TYPE_UNKNOWN) {
        n->phy_types[1] = phy1;
        n->phy_count = 2u;
    }
    n->freq_mhz = freq_mhz;
    n->channel = channel;
    n->num_bssids = num_bssids;
    if (expected_key) {
        str_copy_cap(n->expected_key, sizeof(n->expected_key), expected_key);
    }
}

static void seed_bss(
    DWORD idx,
    const BYTE guid[16],
    LPCSTR ssid,
    const BYTE bssid[6],
    DWORD bss_type,
    DWORD phy_type,
    LONG rssi_dbm,
    DWORD freq_mhz,
    DWORD auth,
    DWORD cipher
) {
    WlanBssRec *b = &g_bss_entries[idx];
    mem_zero(b, sizeof(*b));
    b->in_use = TRUE;
    mem_copy(b->iface_guid, guid, 16u);
    b->ssid_len = str_copy_cap(b->ssid, sizeof(b->ssid), ssid);
    mem_copy(b->bssid, bssid, 6u);
    b->bss_type = bss_type;
    b->phy_type = phy_type;
    b->rssi_dbm = rssi_dbm;
    b->beacon_period = 100u;
    b->capability = (auth == DOT11_AUTH_ALGO_80211_OPEN && cipher == DOT11_CIPHER_ALGO_NONE)
                        ? 0x0421u
                        : 0x0431u;
    b->freq_khz = freq_mhz * 1000u;
    b->auth = auth;
    b->cipher = cipher;
}

WASM_EXPORT void wlan_reset_state(void) {
    static const BYTE bssid0[6] = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x01 };
    static const BYTE bssid1[6] = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x02 };
    static const BYTE bssid2[6] = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x03 };
    static const BYTE bssid3[6] = { 0x02, 0x11, 0x22, 0x33, 0x44, 0x04 };
    static const BYTE ifmac[6]  = { 0x02, 0x56, 0x49, 0x42, 0x45, 0x6E };

    mem_zero(g_handles, sizeof(g_handles));
    mem_zero(g_interfaces, sizeof(g_interfaces));
    mem_zero(g_networks, sizeof(g_networks));
    mem_zero(g_bss_entries, sizeof(g_bss_entries));
    mem_zero(g_profiles, sizeof(g_profiles));
    mem_zero(g_mem_pool, sizeof(g_mem_pool));
    mem_zero(g_mem_blocks, sizeof(g_mem_blocks));

    g_next_handle = 1u;

    g_interfaces[0].in_use = TRUE;
    mem_copy(g_interfaces[0].guid, kDefaultWifi6eGuid, 16u);
    str_copy_cap(g_interfaces[0].description, sizeof(g_interfaces[0].description), "vibeOS Wi-Fi 6E");
    g_interfaces[0].state = WLAN_INTERFACE_STATE_DISCONNECTED;
    mem_copy(g_interfaces[0].mac, ifmac, 6u);
    g_interfaces[0].phy_type = DOT11_PHY_TYPE_HE;
    g_interfaces[0].channel = 37u;

    seed_network(0u, kDefaultWifi6eGuid, "vibeOS-6E-Host", DOT11_BSS_TYPE_INFRASTRUCTURE,
                 -42, DOT11_AUTH_ALGO_WPA3_SAE, DOT11_CIPHER_ALGO_CCMP,
                 DOT11_PHY_TYPE_HE, DOT11_PHY_TYPE_VHT, 6135u, 37u, 2u, "vibeos-wpa3-pass");
    seed_network(1u, kDefaultWifi6eGuid, "vibeNet-5G", DOT11_BSS_TYPE_INFRASTRUCTURE,
                 -58, DOT11_AUTH_ALGO_RSNA_PSK, DOT11_CIPHER_ALGO_CCMP,
                 DOT11_PHY_TYPE_VHT, DOT11_PHY_TYPE_HT, 5180u, 36u, 1u, "vibenet-wpa2-key");
    seed_network(2u, kDefaultWifi6eGuid, "vibeOS-Guest", DOT11_BSS_TYPE_INFRASTRUCTURE,
                 -72, DOT11_AUTH_ALGO_80211_OPEN, DOT11_CIPHER_ALGO_NONE,
                 DOT11_PHY_TYPE_HT, DOT11_PHY_TYPE_ERP, 2437u, 6u, 1u, NULL);

    seed_bss(0u, kDefaultWifi6eGuid, "vibeOS-6E-Host", bssid0, DOT11_BSS_TYPE_INFRASTRUCTURE,
             DOT11_PHY_TYPE_HE, -42, 6135u, DOT11_AUTH_ALGO_WPA3_SAE, DOT11_CIPHER_ALGO_CCMP);
    seed_bss(1u, kDefaultWifi6eGuid, "vibeOS-6E-Host", bssid1, DOT11_BSS_TYPE_INFRASTRUCTURE,
             DOT11_PHY_TYPE_HE, -49, 6135u, DOT11_AUTH_ALGO_WPA3_SAE, DOT11_CIPHER_ALGO_CCMP);
    seed_bss(2u, kDefaultWifi6eGuid, "vibeNet-5G", bssid2, DOT11_BSS_TYPE_INFRASTRUCTURE,
             DOT11_PHY_TYPE_VHT, -58, 5180u, DOT11_AUTH_ALGO_RSNA_PSK, DOT11_CIPHER_ALGO_CCMP);
    seed_bss(3u, kDefaultWifi6eGuid, "vibeOS-Guest", bssid3, DOT11_BSS_TYPE_INFRASTRUCTURE,
             DOT11_PHY_TYPE_HT, -72, 2437u, DOT11_AUTH_ALGO_80211_OPEN, DOT11_CIPHER_ALGO_NONE);

    g_initialized = TRUE;
}

static void ensure_init(void) {
    if (!g_initialized) {
        wlan_reset_state();
    }
}

static WlanHandleRec *find_handle(HANDLE h) {
    DWORD i;
    if (h == 0u) {
        return NULL;
    }
    for (i = 0; i < WLAN_MAX_HANDLES; ++i) {
        if (g_handles[i].in_use && g_handles[i].handle == h) {
            return &g_handles[i];
        }
    }
    return NULL;
}

static WlanIfaceRec *find_interface(const BYTE *guid) {
    DWORD i;
    if (!guid) {
        return NULL;
    }
    for (i = 0; i < WLAN_MAX_INTERFACES; ++i) {
        if (g_interfaces[i].in_use && mem_cmp(g_interfaces[i].guid, guid, 16u) == 0) {
            return &g_interfaces[i];
        }
    }
    return NULL;
}

static WlanProfileRec *find_profile(const BYTE *guid, LPCSTR name) {
    DWORD i;
    if (!guid || !name) {
        return NULL;
    }
    for (i = 0; i < WLAN_MAX_PROFILES; ++i) {
        if (g_profiles[i].in_use &&
            mem_cmp(g_profiles[i].iface_guid, guid, 16u) == 0 &&
            str_eq(g_profiles[i].name, name)) {
            return &g_profiles[i];
        }
    }
    return NULL;
}

static WlanProfileRec *find_profile_by_ssid(const BYTE *guid, LPCSTR ssid) {
    DWORD i;
    if (!guid || !ssid) {
        return NULL;
    }
    for (i = 0; i < WLAN_MAX_PROFILES; ++i) {
        if (g_profiles[i].in_use &&
            mem_cmp(g_profiles[i].iface_guid, guid, 16u) == 0 &&
            str_eq(g_profiles[i].ssid, ssid)) {
            return &g_profiles[i];
        }
    }
    return NULL;
}

static WlanNetworkRec *find_network_by_ssid(const BYTE *guid, LPCSTR ssid) {
    DWORD i;
    if (!guid || !ssid) {
        return NULL;
    }
    for (i = 0; i < WLAN_MAX_NETWORKS; ++i) {
        if (g_networks[i].in_use &&
            mem_cmp(g_networks[i].iface_guid, guid, 16u) == 0 &&
            str_eq(g_networks[i].ssid, ssid)) {
            return &g_networks[i];
        }
    }
    return NULL;
}

/* ---- Profile XML parsing, validation, and masking ---- */

static BOOL xml_extract_tag(LPCSTR xml, DWORD xml_len, LPCSTR tag, LPSTR outBuf, DWORD outCap, DWORD *pdwOutLen) {
    char open_tag[64];
    char close_tag[64];
    DWORD open_pos = 0;
    DWORD close_pos = 0;
    DWORD open_len;
    DWORD close_len;
    DWORD content_start;
    DWORD content_len;
    LPCSTR content;

    open_len = 0;
    if (!append_cstr(open_tag, sizeof(open_tag), &open_len, "<") ||
        !append_cstr(open_tag, sizeof(open_tag), &open_len, tag) ||
        !append_cstr(open_tag, sizeof(open_tag), &open_len, ">")) {
        return FALSE;
    }
    close_len = 0;
    if (!append_cstr(close_tag, sizeof(close_tag), &close_len, "</") ||
        !append_cstr(close_tag, sizeof(close_tag), &close_len, tag) ||
        !append_cstr(close_tag, sizeof(close_tag), &close_len, ">")) {
        return FALSE;
    }
    if (!str_find_sub(xml, xml_len, open_tag, open_len, &open_pos)) {
        return FALSE;
    }
    content_start = open_pos + open_len;
    if (!str_find_sub(xml + content_start, xml_len - content_start, close_tag, close_len, &close_pos)) {
        return FALSE;
    }
    content = xml + content_start;
    content_len = close_pos;
    while (content_len > 0 && ascii_isspace((BYTE)content[0])) {
        ++content;
        --content_len;
    }
    while (content_len > 0 && ascii_isspace((BYTE)content[content_len - 1u])) {
        --content_len;
    }
    if (outBuf && outCap > 0) {
        DWORD n = xml_unescape_into(content, content_len, outBuf, outCap);
        if (pdwOutLen) {
            *pdwOutLen = n;
        }
    } else if (pdwOutLen) {
        *pdwOutLen = content_len;
    }
    return TRUE;
}

static DWORD parse_and_validate_profile_xml(LPCSTR xml, DWORD xml_len, WlanProfileRec *outRec, DWORD *pdwReason) {
    DWORD tmp_pos = 0;
    DWORD auth_len = 0;
    DWORD cipher_len = 0;
    DWORD name_len = 0;
    DWORD ssid_len = 0;
    DWORD key_len = 0;
    DWORD mode_len = 0;
    char auth_str[32];
    char cipher_str[32];
    char mode_str[32];
    char name_buf[WLAN_MAX_NAME_LENGTH];
    char ssid_buf[DOT11_SSID_MAX_LENGTH + 4u];
    char key_buf[WLAN_MAX_KEY_LEN];
    BOOL has_key;
    BOOL auto_conn = TRUE;
    DWORD auth = DOT11_AUTH_ALGO_80211_OPEN;
    DWORD cipher = DOT11_CIPHER_ALGO_NONE;

    if (pdwReason) {
        *pdwReason = WLAN_REASON_CODE_SUCCESS;
    }
    if (!xml || xml_len == 0 || xml_len >= WLAN_MAX_XML_LEN) {
        if (pdwReason) {
            *pdwReason = WLAN_REASON_CODE_INVALID_PROFILE_SCHEMA;
        }
        return ERROR_BAD_PROFILE;
    }
    if (!str_find_sub(xml, xml_len, "<WLANProfile", 12u, &tmp_pos) ||
        !str_find_sub(xml, xml_len, "</WLANProfile>", 14u, &tmp_pos)) {
        if (pdwReason) {
            *pdwReason = WLAN_REASON_CODE_INVALID_PROFILE_SCHEMA;
        }
        return ERROR_BAD_PROFILE;
    }

    if (!xml_extract_tag(xml, xml_len, "name", name_buf, sizeof(name_buf), &name_len) || name_len == 0) {
        if (pdwReason) {
            *pdwReason = WLAN_REASON_CODE_INVALID_PROFILE_NAME;
        }
        return ERROR_BAD_PROFILE;
    }

    if (str_find_sub(xml, xml_len, "<SSID>", 6u, &tmp_pos)) {
        if (!xml_extract_tag(xml + tmp_pos, xml_len - tmp_pos, "name", ssid_buf, sizeof(ssid_buf), &ssid_len)) {
            if (pdwReason) {
                *pdwReason = WLAN_REASON_CODE_PROFILE_SSID_INVALID;
            }
            return ERROR_BAD_PROFILE;
        }
    } else {
        ssid_len = str_copy_cap(ssid_buf, sizeof(ssid_buf), name_buf);
    }
    if (!wlan_is_valid_ssid_len(ssid_len)) {
        if (pdwReason) {
            *pdwReason = WLAN_REASON_CODE_PROFILE_SSID_INVALID;
        }
        return ERROR_BAD_PROFILE;
    }

    if (xml_extract_tag(xml, xml_len, "authentication", auth_str, sizeof(auth_str), &auth_len)) {
        if (wlan_auth_from_xml_str(auth_str, auth_len, &auth) != ERROR_SUCCESS) {
            if (pdwReason) {
                *pdwReason = WLAN_REASON_CODE_MSMSEC_AUTH_UNKNOWN;
            }
            return ERROR_BAD_PROFILE;
        }
    }

    if (xml_extract_tag(xml, xml_len, "encryption", cipher_str, sizeof(cipher_str), &cipher_len)) {
        if (wlan_cipher_from_xml_str(cipher_str, cipher_len, &cipher) != ERROR_SUCCESS) {
            if (pdwReason) {
                *pdwReason = WLAN_REASON_CODE_MSMSEC_CIPHER_UNKNOWN;
            }
            return ERROR_BAD_PROFILE;
        }
    }

    if (!wlan_is_auth_cipher_compatible(auth, cipher)) {
        if (pdwReason) {
            *pdwReason = WLAN_REASON_CODE_MSMSEC_AUTH_CIPHER_MISMATCH;
        }
        return ERROR_BAD_PROFILE;
    }

    has_key = xml_extract_tag(xml, xml_len, "keyMaterial", key_buf, sizeof(key_buf), &key_len);
    if (wlan_auth_requires_key(auth)) {
        if (auth == DOT11_AUTH_ALGO_WPA_PSK ||
            auth == DOT11_AUTH_ALGO_RSNA_PSK ||
            auth == DOT11_AUTH_ALGO_WPA3_SAE) {
            if (!has_key || key_len == 0) {
                if (pdwReason) {
                    *pdwReason = WLAN_REASON_CODE_MSMSEC_KEY_REQUIRED;
                }
                return ERROR_BAD_PROFILE;
            }
            if (key_len < 8u) {
                if (pdwReason) {
                    *pdwReason = WLAN_REASON_CODE_KEY_MATERIAL_TOO_SHORT;
                }
                return ERROR_BAD_PROFILE;
            }
            if (key_len > 64u) {
                if (pdwReason) {
                    *pdwReason = WLAN_REASON_CODE_KEY_MATERIAL_TOO_LONG;
                }
                return ERROR_BAD_PROFILE;
            }
        }
    }

    if (xml_extract_tag(xml, xml_len, "connectionMode", mode_str, sizeof(mode_str), &mode_len)) {
        auto_conn = str_ieq_n(mode_str, mode_len, "auto", 4u);
    }

    if (outRec) {
        str_copy_cap(outRec->name, sizeof(outRec->name), name_buf);
        outRec->ssid_len = str_copy_cap(outRec->ssid, sizeof(outRec->ssid), ssid_buf);
        outRec->auth = auth;
        outRec->cipher = cipher;
        outRec->auto_connect = auto_conn;
        if (has_key && key_len > 0) {
            str_copy_cap(outRec->passphrase, sizeof(outRec->passphrase), key_buf);
        } else {
            outRec->passphrase[0] = '\0';
        }
        mem_copy(outRec->xml, xml, xml_len);
        outRec->xml[xml_len] = '\0';
        outRec->xml_len = xml_len;
    }

    return ERROR_SUCCESS;
}

static DWORD mask_profile_xml(LPCSTR xml, DWORD xml_len, LPSTR outBuf, DWORD outCap) {
    static const char kOpen[] = "<keyMaterial>";
    static const char kClose[] = "</keyMaterial>";
    static const char kProtFalse[] = "<protected>false</protected>";
    static const char kProtTrue[] = "<protected>true</protected>";
    DWORD open_pos = 0;
    DWORD close_rel = 0;
    DWORD out_pos = 0;
    DWORD start_after_open;
    DWORD end_pos;
    DWORD prot_pos = 0;

    if (!str_find_sub(xml, xml_len, kOpen, 13u, &open_pos)) {
        if (outCap < xml_len + 1u) {
            return 0;
        }
        mem_copy(outBuf, xml, xml_len);
        outBuf[xml_len] = '\0';
        return xml_len;
    }
    start_after_open = open_pos + 13u;
    if (!str_find_sub(xml + start_after_open, xml_len - start_after_open, kClose, 14u, &close_rel)) {
        if (outCap < xml_len + 1u) {
            return 0;
        }
        mem_copy(outBuf, xml, xml_len);
        outBuf[xml_len] = '\0';
        return xml_len;
    }
    end_pos = start_after_open + close_rel;

    if (!append_bytes(outBuf, outCap, &out_pos, xml, start_after_open) ||
        !append_cstr(outBuf, outCap, &out_pos, kMaskedKeyMaterial) ||
        !append_bytes(outBuf, outCap, &out_pos, xml + end_pos, xml_len - end_pos)) {
        return 0;
    }

    if (str_find_sub(outBuf, out_pos, kProtFalse, 28u, &prot_pos)) {
        char tmp[WLAN_MAX_XML_LEN];
        DWORD tmp_pos = 0;
        if (append_bytes(tmp, sizeof(tmp), &tmp_pos, outBuf, prot_pos) &&
            append_cstr(tmp, sizeof(tmp), &tmp_pos, kProtTrue) &&
            append_bytes(tmp, sizeof(tmp), &tmp_pos, outBuf + prot_pos + 28u, out_pos - (prot_pos + 28u)) &&
            tmp_pos + 1u <= outCap) {
            mem_copy(outBuf, tmp, tmp_pos + 1u);
            out_pos = tmp_pos;
        }
    }
    return out_pos;
}

/* ---- Handle APIs ---- */

WASM_EXPORT DWORD WlanOpenHandle(
    DWORD dwClientVersion,
    void *pReserved,
    DWORD *pdwNegotiatedVersion,
    HANDLE *phClientHandle
) {
    DWORD i;
    (void)pReserved;
    ensure_init();

    if (!pdwNegotiatedVersion || !phClientHandle || dwClientVersion == 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0; i < WLAN_MAX_HANDLES; ++i) {
        if (!g_handles[i].in_use) {
            HANDLE h = g_next_handle++;
            if (g_next_handle == 0u) {
                g_next_handle = 1u;
            }
            DWORD neg = (dwClientVersion >= WLAN_API_VERSION_2_0)
                            ? WLAN_API_VERSION_2_0
                            : WLAN_API_VERSION_1_0;
            g_handles[i].in_use = TRUE;
            g_handles[i].handle = h;
            g_handles[i].version = neg;
            *pdwNegotiatedVersion = neg;
            *phClientHandle = h;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT DWORD WlanCloseHandle(HANDLE hClientHandle, void *pReserved) {
    WlanHandleRec *rec;
    (void)pReserved;
    ensure_init();

    rec = find_handle(hClientHandle);
    if (!rec) {
        return ERROR_INVALID_HANDLE;
    }
    rec->in_use = FALSE;
    rec->handle = 0u;
    rec->version = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL wlan_is_valid_handle(HANDLE hClientHandle) {
    ensure_init();
    return find_handle(hClientHandle) ? TRUE : FALSE;
}

WASM_EXPORT DWORD wlan_get_handle_version(HANDLE hClientHandle) {
    WlanHandleRec *rec;
    ensure_init();
    rec = find_handle(hClientHandle);
    return rec ? rec->version : 0u;
}

/* ---- Interface enumeration, scan, connect, disconnect ---- */

WASM_EXPORT DWORD WlanEnumInterfaces(
    HANDLE hClientHandle,
    void *pReserved,
    void **ppInterfaceList
) {
    DWORD count = 0;
    DWORD i;
    DWORD idx = 0;
    DWORD list_bytes;
    WLAN_INTERFACE_INFO_LIST *list;
    (void)pReserved;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!ppInterfaceList) {
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0; i < WLAN_MAX_INTERFACES; ++i) {
        if (g_interfaces[i].in_use) {
            ++count;
        }
    }
    list_bytes = 8u + count * (DWORD)sizeof(WLAN_INTERFACE_INFO);
    list = (WLAN_INTERFACE_INFO_LIST *)WlanAllocateMemory(list_bytes);
    if (!list) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    list->dwNumberOfItems = count;
    list->dwIndex = 0u;

    for (i = 0; i < WLAN_MAX_INTERFACES; ++i) {
        if (!g_interfaces[i].in_use) {
            continue;
        }
        mem_copy(list->InterfaceInfo[idx].InterfaceGuid, g_interfaces[i].guid, 16u);
        utf8_to_wstr(g_interfaces[i].description, str_len(g_interfaces[i].description),
                     list->InterfaceInfo[idx].strInterfaceDescription, WLAN_MAX_NAME_LENGTH);
        list->InterfaceInfo[idx].isState = g_interfaces[i].state;
        ++idx;
    }

    *ppInterfaceList = (void *)list;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanGetInterfaceCount(HANDLE hClientHandle, DWORD *pdwCount) {
    DWORD count = 0;
    DWORD i;
    ensure_init();
    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pdwCount) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < WLAN_MAX_INTERFACES; ++i) {
        if (g_interfaces[i].in_use) {
            ++count;
        }
    }
    *pdwCount = count;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wlan_get_interface_guid(DWORD index, BYTE *outGuid16) {
    DWORD i;
    DWORD cur = 0;
    ensure_init();
    if (!outGuid16) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0; i < WLAN_MAX_INTERFACES; ++i) {
        if (!g_interfaces[i].in_use) {
            continue;
        }
        if (cur == index) {
            mem_copy(outGuid16, g_interfaces[i].guid, 16u);
            return ERROR_SUCCESS;
        }
        ++cur;
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD wlan_get_interface_state(HANDLE hClientHandle, const BYTE *pInterfaceGuid, DWORD *pdwState) {
    WlanIfaceRec *iface;
    ensure_init();
    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !pdwState) {
        return ERROR_INVALID_PARAMETER;
    }
    iface = find_interface(pInterfaceGuid);
    if (!iface) {
        return ERROR_NOT_FOUND;
    }
    *pdwState = iface->state;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanScan(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    const void *pDot11Ssid,
    const void *pIeData,
    void *pReserved
) {
    WlanIfaceRec *iface;
    (void)pDot11Ssid;
    (void)pIeData;
    (void)pReserved;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    iface = find_interface(pInterfaceGuid);
    if (!iface) {
        return ERROR_NOT_FOUND;
    }
    iface->scan_count++;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanConnect(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    LPCSTR pProfileName,
    DWORD dwConnectionMode,
    DWORD dwBssType
) {
    WlanIfaceRec *iface;
    WlanProfileRec *prof;
    WlanNetworkRec *net;
    (void)dwBssType;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !pProfileName) {
        return ERROR_INVALID_PARAMETER;
    }
    if (dwConnectionMode >= WLAN_CONNECTION_MODE_INVALID) {
        return ERROR_INVALID_PARAMETER;
    }
    iface = find_interface(pInterfaceGuid);
    if (!iface) {
        return ERROR_NOT_FOUND;
    }
    prof = find_profile(pInterfaceGuid, pProfileName);
    if (!prof) {
        return ERROR_NOT_FOUND;
    }
    net = find_network_by_ssid(pInterfaceGuid, prof->ssid);
    if (!net) {
        return ERROR_NOT_FOUND;
    }
    if (!WlanDoesBssMatchSecurity(net->auth, net->cipher, prof->auth, prof->cipher)) {
        return ERROR_ACCESS_DENIED;
    }
    if (wlan_auth_requires_key(net->auth) && net->expected_key[0] != '\0') {
        if (!str_eq(net->expected_key, prof->passphrase)) {
            return ERROR_ACCESS_DENIED;
        }
    }

    iface->state = WLAN_INTERFACE_STATE_CONNECTED;
    iface->phy_type = net->phy_types[0];
    iface->channel = net->channel;
    str_copy_cap(iface->connected_ssid, sizeof(iface->connected_ssid), net->ssid);
    str_copy_cap(iface->connected_profile, sizeof(iface->connected_profile), prof->name);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanDisconnect(HANDLE hClientHandle, const BYTE *pInterfaceGuid, void *pReserved) {
    WlanIfaceRec *iface;
    (void)pReserved;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid) {
        return ERROR_INVALID_PARAMETER;
    }
    iface = find_interface(pInterfaceGuid);
    if (!iface) {
        return ERROR_NOT_FOUND;
    }
    iface->state = WLAN_INTERFACE_STATE_DISCONNECTED;
    iface->connected_ssid[0] = '\0';
    iface->connected_profile[0] = '\0';
    return ERROR_SUCCESS;
}

/* ---- Available networks & BSS list APIs ---- */

WASM_EXPORT DWORD WlanGetAvailableNetworkList(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    DWORD dwFlags,
    void *pReserved,
    void **ppAvailableNetworkList
) {
    WlanIfaceRec *iface;
    DWORD count = 0;
    DWORD i;
    DWORD idx = 0;
    DWORD list_bytes;
    WLAN_AVAILABLE_NETWORK_LIST *list;
    (void)pReserved;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !ppAvailableNetworkList) {
        return ERROR_INVALID_PARAMETER;
    }
    iface = find_interface(pInterfaceGuid);
    if (!iface) {
        return ERROR_NOT_FOUND;
    }

    for (i = 0; i < WLAN_MAX_NETWORKS; ++i) {
        if (!g_networks[i].in_use) {
            continue;
        }
        if (mem_cmp(g_networks[i].iface_guid, pInterfaceGuid, 16u) != 0) {
            continue;
        }
        if (g_networks[i].bss_type == DOT11_BSS_TYPE_INDEPENDENT &&
            (dwFlags & WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_ADHOC_PROFILES) == 0u) {
            continue;
        }
        ++count;
    }

    list_bytes = 8u + count * (DWORD)sizeof(WLAN_AVAILABLE_NETWORK);
    list = (WLAN_AVAILABLE_NETWORK_LIST *)WlanAllocateMemory(list_bytes);
    if (!list) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    list->dwNumberOfItems = count;
    list->dwIndex = 0u;

    for (i = 0; i < WLAN_MAX_NETWORKS; ++i) {
        WlanNetworkRec *n = &g_networks[i];
        WlanProfileRec *prof;
        WLAN_AVAILABLE_NETWORK *out;
        DWORD p;

        if (!n->in_use || mem_cmp(n->iface_guid, pInterfaceGuid, 16u) != 0) {
            continue;
        }
        if (n->bss_type == DOT11_BSS_TYPE_INDEPENDENT &&
            (dwFlags & WLAN_AVAILABLE_NETWORK_INCLUDE_ALL_ADHOC_PROFILES) == 0u) {
            continue;
        }

        out = &list->Network[idx++];
        prof = find_profile_by_ssid(pInterfaceGuid, n->ssid);
        if (prof) {
            utf8_to_wstr(prof->name, str_len(prof->name), out->strProfileName, WLAN_MAX_NAME_LENGTH);
            out->dwFlags |= WLAN_AVAILABLE_NETWORK_HAS_PROFILE;
            if (prof->flags & WLAN_PROFILE_USER) {
                out->dwFlags |= WLAN_AVAILABLE_NETWORK_CONSOLE_USER_PROFILE;
            }
        }
        if (iface->state == WLAN_INTERFACE_STATE_CONNECTED &&
            str_eq(iface->connected_ssid, n->ssid)) {
            out->dwFlags |= WLAN_AVAILABLE_NETWORK_CONNECTED;
        }

        out->dot11Ssid.uSSIDLength = n->ssid_len;
        mem_copy(out->dot11Ssid.ucSSID, n->ssid, n->ssid_len);
        out->dot11BssType = n->bss_type;
        out->uNumberOfBssids = n->num_bssids;
        out->bNetworkConnectable = TRUE;
        out->wlanNotConnectableReason = WLAN_REASON_CODE_SUCCESS;
        out->uNumberOfPhyTypes = n->phy_count;
        for (p = 0; p < n->phy_count && p < WLAN_MAX_PHY_TYPE_NUM; ++p) {
            out->dot11PhyTypes[p] = n->phy_types[p];
        }
        out->wlanSignalQuality = wlan_rssi_to_signal_quality(n->rssi_dbm);
        out->bSecurityEnabled = (n->auth != DOT11_AUTH_ALGO_80211_OPEN ||
                                 n->cipher != DOT11_CIPHER_ALGO_NONE)
                                    ? TRUE
                                    : FALSE;
        out->dot11DefaultAuthAlgorithm = n->auth;
        out->dot11DefaultCipherAlgorithm = n->cipher;
    }

    *ppAvailableNetworkList = (void *)list;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanGetNetworkBssList(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    const BYTE *pDot11Ssid,
    DWORD dwSsidLen,
    DWORD dot11BssType,
    BOOL bSecurityEnabled,
    void *pReserved,
    void **ppWlanBssList
) {
    DWORD count = 0;
    DWORD i;
    DWORD idx = 0;
    DWORD list_bytes;
    WLAN_BSS_LIST *list;
    (void)pReserved;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !ppWlanBssList) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!find_interface(pInterfaceGuid)) {
        return ERROR_NOT_FOUND;
    }
    if (pDot11Ssid && dwSsidLen > DOT11_SSID_MAX_LENGTH) {
        return ERROR_INVALID_PARAMETER;
    }

    for (i = 0; i < WLAN_MAX_BSS_ENTRIES; ++i) {
        WlanBssRec *b = &g_bss_entries[i];
        BOOL sec;
        if (!b->in_use || mem_cmp(b->iface_guid, pInterfaceGuid, 16u) != 0) {
            continue;
        }
        if (dot11BssType != DOT11_BSS_TYPE_ANY && b->bss_type != dot11BssType) {
            continue;
        }
        if (pDot11Ssid) {
            if (b->ssid_len != dwSsidLen || mem_cmp(b->ssid, pDot11Ssid, dwSsidLen) != 0) {
                continue;
            }
            sec = (b->auth != DOT11_AUTH_ALGO_80211_OPEN || b->cipher != DOT11_CIPHER_ALGO_NONE)
                      ? TRUE
                      : FALSE;
            if (sec != (bSecurityEnabled ? TRUE : FALSE)) {
                continue;
            }
        }
        ++count;
    }

    list_bytes = 8u + count * (DWORD)sizeof(WLAN_BSS_ENTRY);
    list = (WLAN_BSS_LIST *)WlanAllocateMemory(list_bytes);
    if (!list) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    list->dwTotalSize = list_bytes;
    list->dwNumberOfItems = count;

    for (i = 0; i < WLAN_MAX_BSS_ENTRIES; ++i) {
        WlanBssRec *b = &g_bss_entries[i];
        WLAN_BSS_ENTRY *out;
        BOOL sec;
        if (!b->in_use || mem_cmp(b->iface_guid, pInterfaceGuid, 16u) != 0) {
            continue;
        }
        if (dot11BssType != DOT11_BSS_TYPE_ANY && b->bss_type != dot11BssType) {
            continue;
        }
        if (pDot11Ssid) {
            if (b->ssid_len != dwSsidLen || mem_cmp(b->ssid, pDot11Ssid, dwSsidLen) != 0) {
                continue;
            }
            sec = (b->auth != DOT11_AUTH_ALGO_80211_OPEN || b->cipher != DOT11_CIPHER_ALGO_NONE)
                      ? TRUE
                      : FALSE;
            if (sec != (bSecurityEnabled ? TRUE : FALSE)) {
                continue;
            }
        }
        out = &list->wlanBssEntries[idx++];
        out->dot11Ssid.uSSIDLength = b->ssid_len;
        mem_copy(out->dot11Ssid.ucSSID, b->ssid, b->ssid_len);
        out->uPhyId = idx - 1u;
        mem_copy(out->dot11Bssid, b->bssid, 6u);
        out->dot11BssType = b->bss_type;
        out->dot11BssPhyType = b->phy_type;
        out->lRssi = b->rssi_dbm;
        out->uLinkQuality = wlan_rssi_to_signal_quality(b->rssi_dbm);
        out->bInRegDomain = 1u;
        out->usBeaconPeriod = b->beacon_period;
        out->usCapabilityInformation = b->capability;
        out->ulChCenterFrequency = b->freq_khz;
    }

    *ppWlanBssList = (void *)list;
    return ERROR_SUCCESS;
}

/* ---- Profile APIs (UTF-8 and UTF-16LE SDK surface) ---- */

WASM_EXPORT DWORD wlan_validate_profile_xml_utf8(LPCSTR xml, DWORD xmlLen, DWORD *pdwReasonCode) {
    ensure_init();
    return parse_and_validate_profile_xml(xml, xmlLen, NULL, pdwReasonCode);
}

WASM_EXPORT DWORD wlan_build_profile_xml_utf8(
    LPCSTR name,
    LPCSTR ssid,
    DWORD auth,
    DWORD cipher,
    LPCSTR passphrase,
    BOOL autoConnect,
    LPSTR outBuf,
    DWORD outCap,
    DWORD *pdwOutLen
) {
    DWORD pos = 0;
    LPCSTR auth_s;
    LPCSTR cipher_s;
    DWORD name_len;
    DWORD ssid_len;

    if (!name || !ssid || !outBuf || !pdwOutLen) {
        return ERROR_INVALID_PARAMETER;
    }
    name_len = str_len(name);
    ssid_len = str_len(ssid);
    if (name_len == 0 || !wlan_is_valid_ssid_len(ssid_len)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!wlan_is_auth_cipher_compatible(auth, cipher)) {
        return ERROR_BAD_PROFILE;
    }
    auth_s = auth_to_cstr(auth);
    cipher_s = cipher_to_cstr(cipher);
    if (!auth_s || !cipher_s) {
        return ERROR_INVALID_PARAMETER;
    }

    if (!append_cstr(outBuf, outCap, &pos, "<?xml version=\"1.0\"?>\n") ||
        !append_cstr(outBuf, outCap, &pos, "<WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\">\n") ||
        !append_cstr(outBuf, outCap, &pos, "    <name>") ||
        !append_xml_escaped(outBuf, outCap, &pos, name, name_len) ||
        !append_cstr(outBuf, outCap, &pos, "</name>\n") ||
        !append_cstr(outBuf, outCap, &pos, "    <SSIDConfig><SSID><name>") ||
        !append_xml_escaped(outBuf, outCap, &pos, ssid, ssid_len) ||
        !append_cstr(outBuf, outCap, &pos, "</name></SSID></SSIDConfig>\n") ||
        !append_cstr(outBuf, outCap, &pos, "    <connectionType>ESS</connectionType>\n") ||
        !append_cstr(outBuf, outCap, &pos, "    <connectionMode>") ||
        !append_cstr(outBuf, outCap, &pos, autoConnect ? "auto" : "manual") ||
        !append_cstr(outBuf, outCap, &pos, "</connectionMode>\n") ||
        !append_cstr(outBuf, outCap, &pos, "    <MSM><security><authEncryption><authentication>") ||
        !append_cstr(outBuf, outCap, &pos, auth_s) ||
        !append_cstr(outBuf, outCap, &pos, "</authentication><encryption>") ||
        !append_cstr(outBuf, outCap, &pos, cipher_s) ||
        !append_cstr(outBuf, outCap, &pos, "</encryption><useOneX>false</useOneX></authEncryption>")) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    if (passphrase && passphrase[0] != '\0' && wlan_auth_requires_key(auth)) {
        if (!append_cstr(outBuf, outCap, &pos, "<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>") ||
            !append_xml_escaped(outBuf, outCap, &pos, passphrase, str_len(passphrase)) ||
            !append_cstr(outBuf, outCap, &pos, "</keyMaterial></sharedKey>")) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
    }

    if (!append_cstr(outBuf, outCap, &pos, "</security></MSM>\n</WLANProfile>")) {
        return ERROR_INSUFFICIENT_BUFFER;
    }

    *pdwOutLen = pos;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wlan_set_profile_utf8(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    DWORD dwFlags,
    LPCSTR xml,
    DWORD xmlLen,
    BOOL bOverwrite,
    DWORD *pdwReasonCode
) {
    WlanProfileRec parsed;
    WlanProfileRec *existing;
    DWORD err;
    DWORD i;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !xml) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!find_interface(pInterfaceGuid)) {
        return ERROR_NOT_FOUND;
    }

    mem_zero(&parsed, sizeof(parsed));
    err = parse_and_validate_profile_xml(xml, xmlLen, &parsed, pdwReasonCode);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    mem_copy(parsed.iface_guid, pInterfaceGuid, 16u);
    parsed.flags = dwFlags;
    parsed.in_use = TRUE;

    existing = find_profile(pInterfaceGuid, parsed.name);
    if (existing) {
        if (!bOverwrite) {
            if (pdwReasonCode) {
                *pdwReasonCode = WLAN_REASON_CODE_PROFILE_ALREADY_EXISTS;
            }
            return ERROR_ALREADY_EXISTS;
        }
        mem_copy(existing, &parsed, sizeof(parsed));
        return ERROR_SUCCESS;
    }

    for (i = 0; i < WLAN_MAX_PROFILES; ++i) {
        if (!g_profiles[i].in_use) {
            mem_copy(&g_profiles[i], &parsed, sizeof(parsed));
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_ENOUGH_MEMORY;
}

WASM_EXPORT DWORD wlan_get_profile_utf8(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    LPCSTR name,
    DWORD dwFlags,
    LPSTR outBuf,
    DWORD outCap,
    DWORD *pdwOutLen
) {
    WlanProfileRec *prof;
    DWORD n;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !name || !outBuf || !pdwOutLen) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!find_interface(pInterfaceGuid)) {
        return ERROR_NOT_FOUND;
    }
    prof = find_profile(pInterfaceGuid, name);
    if (!prof) {
        return ERROR_NOT_FOUND;
    }

    if (dwFlags & WLAN_PROFILE_GET_PLAINTEXT_KEY) {
        if (outCap < prof->xml_len + 1u) {
            return ERROR_INSUFFICIENT_BUFFER;
        }
        mem_copy(outBuf, prof->xml, prof->xml_len);
        outBuf[prof->xml_len] = '\0';
        *pdwOutLen = prof->xml_len;
        return ERROR_SUCCESS;
    }

    n = mask_profile_xml(prof->xml, prof->xml_len, outBuf, outCap);
    if (n == 0 && prof->xml_len > 0) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    *pdwOutLen = n;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD wlan_delete_profile_utf8(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    LPCSTR name
) {
    WlanProfileRec *prof;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !name) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!find_interface(pInterfaceGuid)) {
        return ERROR_NOT_FOUND;
    }
    prof = find_profile(pInterfaceGuid, name);
    if (!prof) {
        return ERROR_NOT_FOUND;
    }
    mem_zero(prof, sizeof(*prof));
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanSetProfile(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    DWORD dwFlags,
    LPCWSTR strProfileXml,
    LPCWSTR strAllUserProfileSecurity,
    BOOL bOverwrite,
    void *pReserved,
    DWORD *pdwReasonCode
) {
    char utf8[WLAN_MAX_XML_LEN];
    DWORD len;
    (void)strAllUserProfileSecurity;
    (void)pReserved;

    if (!strProfileXml) {
        return ERROR_INVALID_PARAMETER;
    }
    len = wstr_to_utf8(strProfileXml, wstr_len(strProfileXml), utf8, sizeof(utf8));
    return wlan_set_profile_utf8(hClientHandle, pInterfaceGuid, dwFlags, utf8, len, bOverwrite, pdwReasonCode);
}

WASM_EXPORT DWORD WlanGetProfile(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    LPCWSTR strProfileName,
    void *pReserved,
    LPWSTR *pstrProfileXml,
    DWORD *pdwFlags,
    DWORD *pdwGrantedAccess
) {
    char name_utf8[WLAN_MAX_NAME_LENGTH];
    char xml_utf8[WLAN_MAX_XML_LEN];
    DWORD flags = pdwFlags ? *pdwFlags : 0u;
    DWORD xml_len = 0;
    DWORD err;
    LPWSTR wide;
    (void)pReserved;

    if (!strProfileName || !pstrProfileXml) {
        return ERROR_INVALID_PARAMETER;
    }
    wstr_to_utf8(strProfileName, wstr_len(strProfileName), name_utf8, sizeof(name_utf8));
    err = wlan_get_profile_utf8(hClientHandle, pInterfaceGuid, name_utf8, flags, xml_utf8, sizeof(xml_utf8), &xml_len);
    if (err != ERROR_SUCCESS) {
        return err;
    }
    wide = (LPWSTR)WlanAllocateMemory((xml_len + 1u) * (DWORD)sizeof(WCHAR));
    if (!wide) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    utf8_to_wstr(xml_utf8, xml_len, wide, xml_len + 1u);
    *pstrProfileXml = wide;
    if (pdwGrantedAccess) {
        *pdwGrantedAccess = 0x000F000Fu;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanDeleteProfile(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    LPCWSTR strProfileName,
    void *pReserved
) {
    char name_utf8[WLAN_MAX_NAME_LENGTH];
    (void)pReserved;
    if (!strProfileName) {
        return ERROR_INVALID_PARAMETER;
    }
    wstr_to_utf8(strProfileName, wstr_len(strProfileName), name_utf8, sizeof(name_utf8));
    return wlan_delete_profile_utf8(hClientHandle, pInterfaceGuid, name_utf8);
}

WASM_EXPORT DWORD WlanGetProfileList(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    void *pReserved,
    void **ppProfileList
) {
    DWORD count = 0;
    DWORD i;
    DWORD idx = 0;
    DWORD list_bytes;
    WLAN_PROFILE_INFO_LIST *list;
    (void)pReserved;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !ppProfileList) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!find_interface(pInterfaceGuid)) {
        return ERROR_NOT_FOUND;
    }
    for (i = 0; i < WLAN_MAX_PROFILES; ++i) {
        if (g_profiles[i].in_use && mem_cmp(g_profiles[i].iface_guid, pInterfaceGuid, 16u) == 0) {
            ++count;
        }
    }
    list_bytes = 8u + count * (DWORD)sizeof(WLAN_PROFILE_INFO);
    list = (WLAN_PROFILE_INFO_LIST *)WlanAllocateMemory(list_bytes);
    if (!list) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }
    list->dwNumberOfItems = count;
    list->dwIndex = 0u;
    for (i = 0; i < WLAN_MAX_PROFILES; ++i) {
        if (!g_profiles[i].in_use || mem_cmp(g_profiles[i].iface_guid, pInterfaceGuid, 16u) != 0) {
            continue;
        }
        utf8_to_wstr(g_profiles[i].name, str_len(g_profiles[i].name),
                     list->ProfileInfo[idx].strProfileName, WLAN_MAX_NAME_LENGTH);
        list->ProfileInfo[idx].dwFlags = g_profiles[i].flags;
        ++idx;
    }
    *ppProfileList = (void *)list;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanGetProfileIndex(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    LPCWSTR strProfileName,
    DWORD *pdwIndex
) {
    char name_utf8[WLAN_MAX_NAME_LENGTH];
    DWORD i;
    DWORD idx = 0;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !strProfileName || !pdwIndex) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!find_interface(pInterfaceGuid)) {
        return ERROR_NOT_FOUND;
    }
    wstr_to_utf8(strProfileName, wstr_len(strProfileName), name_utf8, sizeof(name_utf8));
    for (i = 0; i < WLAN_MAX_PROFILES; ++i) {
        if (!g_profiles[i].in_use || mem_cmp(g_profiles[i].iface_guid, pInterfaceGuid, 16u) != 0) {
            continue;
        }
        if (str_eq(g_profiles[i].name, name_utf8)) {
            *pdwIndex = idx;
            return ERROR_SUCCESS;
        }
        ++idx;
    }
    return ERROR_NOT_FOUND;
}

WASM_EXPORT DWORD WlanRenameProfile(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    LPCWSTR strOldProfileName,
    LPCWSTR strNewProfileName,
    void *pReserved
) {
    char old_utf8[WLAN_MAX_NAME_LENGTH];
    char new_utf8[WLAN_MAX_NAME_LENGTH];
    WlanProfileRec *prof;
    (void)pReserved;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !strOldProfileName || !strNewProfileName) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!find_interface(pInterfaceGuid)) {
        return ERROR_NOT_FOUND;
    }
    wstr_to_utf8(strOldProfileName, wstr_len(strOldProfileName), old_utf8, sizeof(old_utf8));
    wstr_to_utf8(strNewProfileName, wstr_len(strNewProfileName), new_utf8, sizeof(new_utf8));
    if (new_utf8[0] == '\0') {
        return ERROR_INVALID_PARAMETER;
    }
    prof = find_profile(pInterfaceGuid, old_utf8);
    if (!prof) {
        return ERROR_NOT_FOUND;
    }
    if (find_profile(pInterfaceGuid, new_utf8)) {
        return ERROR_ALREADY_EXISTS;
    }
    str_copy_cap(prof->name, sizeof(prof->name), new_utf8);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanSetProfilePosition(
    HANDLE hClientHandle,
    const BYTE *pInterfaceGuid,
    LPCWSTR strProfileName,
    DWORD dwPosition,
    void *pReserved
) {
    char name_utf8[WLAN_MAX_NAME_LENGTH];
    DWORD i;
    DWORD count = 0;
    DWORD active_idx[WLAN_MAX_PROFILES];
    DWORD target_pos = 0;
    BOOL found = FALSE;
    WlanProfileRec saved;
    (void)pReserved;
    ensure_init();

    if (!find_handle(hClientHandle)) {
        return ERROR_INVALID_HANDLE;
    }
    if (!pInterfaceGuid || !strProfileName) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!find_interface(pInterfaceGuid)) {
        return ERROR_NOT_FOUND;
    }
    wstr_to_utf8(strProfileName, wstr_len(strProfileName), name_utf8, sizeof(name_utf8));

    for (i = 0; i < WLAN_MAX_PROFILES; ++i) {
        if (g_profiles[i].in_use && mem_cmp(g_profiles[i].iface_guid, pInterfaceGuid, 16u) == 0) {
            if (str_eq(g_profiles[i].name, name_utf8)) {
                target_pos = count;
                found = TRUE;
            }
            active_idx[count++] = i;
        }
    }
    if (!found) {
        return ERROR_NOT_FOUND;
    }
    if (dwPosition >= count) {
        dwPosition = count - 1u;
    }
    if (target_pos == dwPosition) {
        return ERROR_SUCCESS;
    }

    mem_copy(&saved, &g_profiles[active_idx[target_pos]], sizeof(saved));
    if (dwPosition < target_pos) {
        for (i = target_pos; i > dwPosition; --i) {
            mem_copy(&g_profiles[active_idx[i]], &g_profiles[active_idx[i - 1u]], sizeof(saved));
        }
    } else {
        for (i = target_pos; i < dwPosition; ++i) {
            mem_copy(&g_profiles[active_idx[i]], &g_profiles[active_idx[i + 1u]], sizeof(saved));
        }
    }
    mem_copy(&g_profiles[active_idx[dwPosition]], &saved, sizeof(saved));
    return ERROR_SUCCESS;
}

/* ---- Reason code formatting ---- */

static LPCSTR reason_code_to_cstr(DWORD code) {
    switch (code) {
    case WLAN_REASON_CODE_SUCCESS:                     return "The operation was successful.";
    case WLAN_REASON_CODE_UNKNOWN:                     return "Unknown WLAN reason code.";
    case WLAN_REASON_CODE_INVALID_PROFILE_SCHEMA:      return "The profile XML does not conform to the WLANProfile schema.";
    case WLAN_REASON_CODE_PROFILE_MISSING:             return "The specified profile is missing.";
    case WLAN_REASON_CODE_INVALID_PROFILE_NAME:        return "The profile name is invalid or empty.";
    case WLAN_REASON_CODE_INVALID_PROFILE_TYPE:        return "The profile type is invalid.";
    case WLAN_REASON_CODE_INVALID_PHY_TYPE:            return "The PHY type is invalid.";
    case WLAN_REASON_CODE_MSM_SECURITY_MISSING:        return "MSM security settings are missing from the profile.";
    case WLAN_REASON_CODE_IHV_SECURITY_NOT_SUPPORTED:  return "IHV security is not supported.";
    case WLAN_REASON_CODE_PROFILE_SSID_INVALID:        return "The SSID in the profile must be 1 to 32 bytes.";
    case WLAN_REASON_CODE_INVALID_BSS_TYPE:            return "The BSS type is invalid.";
    case WLAN_REASON_CODE_PROFILE_ALREADY_EXISTS:      return "A profile with this name already exists.";
    case WLAN_REASON_CODE_MSMSEC_AUTH_UNKNOWN:         return "The authentication algorithm is not supported.";
    case WLAN_REASON_CODE_MSMSEC_CIPHER_UNKNOWN:       return "The encryption cipher algorithm is not supported.";
    case WLAN_REASON_CODE_MSMSEC_AUTH_CIPHER_MISMATCH: return "The authentication and encryption algorithms are incompatible.";
    case WLAN_REASON_CODE_MSMSEC_KEY_REQUIRED:         return "A network key is required for the selected authentication algorithm.";
    case WLAN_REASON_CODE_KEY_MATERIAL_TOO_SHORT:      return "The passphrase must be at least 8 characters.";
    case WLAN_REASON_CODE_KEY_MATERIAL_TOO_LONG:       return "The passphrase must not exceed 64 characters.";
    default:                                           return "Unrecognized WLAN reason code.";
    }
}

WASM_EXPORT DWORD wlan_reason_code_to_string_utf8(DWORD dwReasonCode, LPSTR outBuf, DWORD outCap) {
    LPCSTR s = reason_code_to_cstr(dwReasonCode);
    DWORD len;
    if (!outBuf || outCap == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    len = str_len(s);
    if (outCap < len + 1u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    str_copy_cap(outBuf, outCap, s);
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD WlanReasonCodeToString(
    DWORD dwReasonCode,
    DWORD dwBufferSize,
    LPWSTR pStringBuffer,
    void *pReserved
) {
    LPCSTR s = reason_code_to_cstr(dwReasonCode);
    DWORD len;
    (void)pReserved;
    if (!pStringBuffer || dwBufferSize == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    len = str_len(s);
    if (dwBufferSize < len + 1u) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    utf8_to_wstr(s, len, pStringBuffer, dwBufferSize);
    return ERROR_SUCCESS;
}
