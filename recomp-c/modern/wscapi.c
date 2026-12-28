/*
 * Modern Windows wscapi.dll (Windows Security Center) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Security Center SDK contracts:
 *       wscapi.h   (WSC_SECURITY_PROVIDER, WSC_SECURITY_PROVIDER_HEALTH,
 *                   WSC_SECURITY_SIGNATURE_STATUS,
 *                   WSC_SECURITY_PRODUCT_STATE,
 *                   WSC_SECURITY_PRODUCT_SUBSTATUS,
 *                   WscGetSecurityProviderHealth, WscRegisterForChanges,
 *                   WscUnRegisterChanges, WscRegisterForUserNotifications,
 *                   WscGetAntiMalwareUri, WscQueryAntiMalwareUri)
 *       iwscapi.h  (SECURITY_PRODUCT_TYPE, IWSCProductList, IWscProduct,
 *                   IWscProduct2, IWscProduct3, IWSCDefaultProduct,
 *                   CLSID_WSCProductList, CLSID_WSCDefaultProduct,
 *                   IID_IWSCProductList, IID_IWscProduct, IID_IWscProduct2,
 *                   IID_IWscProduct3, IID_IWSCDefaultProduct)
 *       winerror.h (S_OK, S_FALSE, E_NOTIMPL, E_POINTER, E_FAIL,
 *                   E_UNEXPECTED, E_ACCESSDENIED, E_HANDLE, E_OUTOFMEMORY,
 *                   E_INVALIDARG, HRESULT_FROM_WIN32(ERROR_NOT_FOUND),
 *                   HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER),
 *                   HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS),
 *                   HRESULT_FROM_WIN32(ERROR_SERVICE_DISABLED))
 *
 * Zero imports, static pools, honest unmonitored/empty default state when no
 * security provider or service is explicitly registered, no fake AV/firewall
 * providers, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / WSC types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t BOOL;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint64_t FILETIME64;

#define WSC_TRUE  1u
#define WSC_FALSE 0u

/* ---- HRESULT codes (winerror.h) ---- */

#define S_OK                 ((HRESULT)0x00000000)
#define S_FALSE              ((HRESULT)0x00000001)
#define E_NOTIMPL            ((HRESULT)0x80004001)
#define E_POINTER            ((HRESULT)0x80004003)
#define E_FAIL               ((HRESULT)0x80004005)
#define E_UNEXPECTED         ((HRESULT)0x8000FFFF)
#define E_ACCESSDENIED       ((HRESULT)0x80070005)
#define E_HANDLE             ((HRESULT)0x80070006)
#define E_OUTOFMEMORY        ((HRESULT)0x8007000E)
#define E_INVALIDARG         ((HRESULT)0x80070057)
#define E_INSUFFICIENT_BUF   ((HRESULT)0x8007007A) /* HRESULT_FROM_WIN32(122)  */
#define E_ALREADY_EXISTS     ((HRESULT)0x800700B7) /* HRESULT_FROM_WIN32(183)  */
#define E_SERVICE_DISABLED   ((HRESULT)0x80070422) /* HRESULT_FROM_WIN32(1058) */
#define E_ELEMENT_NOT_FOUND  ((HRESULT)0x80070490) /* HRESULT_FROM_WIN32(1168) */

/* ---- WSC_SECURITY_PROVIDER (wscapi.h) ---- */

#define WSC_SECURITY_PROVIDER_NONE                 0x00u
#define WSC_SECURITY_PROVIDER_FIREWALL             0x01u
#define WSC_SECURITY_PROVIDER_AUTOUPDATE_SETTINGS  0x02u
#define WSC_SECURITY_PROVIDER_ANTIVIRUS            0x04u
#define WSC_SECURITY_PROVIDER_ANTISPYWARE          0x08u
#define WSC_SECURITY_PROVIDER_INTERNET_SETTINGS    0x10u
#define WSC_SECURITY_PROVIDER_USER_ACCOUNT_CONTROL 0x20u
#define WSC_SECURITY_PROVIDER_SERVICE              0x40u
#define WSC_SECURITY_PROVIDER_ALL                  0x7Fu

/* ---- WSC_SECURITY_PROVIDER_HEALTH (wscapi.h) ---- */

#define WSC_SECURITY_PROVIDER_HEALTH_GOOD         0u
#define WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED 1u
#define WSC_SECURITY_PROVIDER_HEALTH_POOR         2u
#define WSC_SECURITY_PROVIDER_HEALTH_SNOOZE       3u

/* ---- WSC_SECURITY_PRODUCT_STATE (iwscapi.h) ---- */

#define WSC_SECURITY_PRODUCT_STATE_ON      0u
#define WSC_SECURITY_PRODUCT_STATE_OFF     1u
#define WSC_SECURITY_PRODUCT_STATE_SNOOZED 2u
#define WSC_SECURITY_PRODUCT_STATE_EXPIRED 3u

/* ---- WSC_SECURITY_SIGNATURE_STATUS (iwscapi.h) ---- */

#define WSC_SECURITY_PRODUCT_OUT_OF_DATE 0u
#define WSC_SECURITY_PRODUCT_UP_TO_DATE  1u

/* ---- WSC_SECURITY_PRODUCT_SUBSTATUS (iwscapi.h) ---- */

#define WSC_SECURITY_PRODUCT_SUBSTATUS_NOT_SET            0u
#define WSC_SECURITY_PRODUCT_SUBSTATUS_NO_ACTION          1u
#define WSC_SECURITY_PRODUCT_SUBSTATUS_ACTION_RECOMMENDED 2u
#define WSC_SECURITY_PRODUCT_SUBSTATUS_ACTION_REQUIRED    3u

/* ---- SECURITY_PRODUCT_TYPE (iwscapi.h) ---- */

#define SECURITY_PRODUCT_TYPE_ANTIVIRUS   0u
#define SECURITY_PRODUCT_TYPE_FIREWALL    1u
#define SECURITY_PRODUCT_TYPE_ANTISPYWARE 2u
#define SECURITY_PRODUCT_TYPE_COUNT       3u
#define SECURITY_PRODUCT_TYPE_ALL         0xFFFFFFFFu

/* ---- GUID selector IDs for wsc_get_guid_bytes ---- */

#define WSC_GUID_CLSID_PRODUCT_LIST    0u
#define WSC_GUID_CLSID_DEFAULT_PRODUCT 1u
#define WSC_GUID_IID_PRODUCT_LIST      2u
#define WSC_GUID_IID_PRODUCT           3u
#define WSC_GUID_IID_PRODUCT2          4u
#define WSC_GUID_IID_PRODUCT3          5u
#define WSC_GUID_IID_DEFAULT_PRODUCT   6u
#define WSC_GUID_COUNT                 7u

/* ---- Static pool capacities ---- */

#define WSC_MAX_PRODUCTS        32u
#define WSC_MAX_PRODUCT_LISTS   16u
#define WSC_MAX_REGISTRATIONS   16u
#define WSC_NAME_MAX            96u
#define WSC_PATH_MAX            192u
#define WSC_URI_MAX             192u
#define WSC_SCRATCH_SIZE        1024u

#define WSC_PRODUCT_ID_BASE     0x1000u
#define WSC_LIST_HANDLE_BASE    0x2000u
#define WSC_REG_HANDLE_BASE     0x3000u

/* ---- Module ABI info ---- */

#define WSC_ABI_MAGIC   0x57534331u /* "WSC1" */
#define WSC_ABI_VERSION 0x00010000u

/* ---- Real GUID byte sequences (little-endian Windows GUID layout) ---- */
/*
 * From Windows SDK iwscapi.h:
 *   CLSID_WSCProductList    = {17072F7B-9ABE-4A74-A261-1EB76B55107A}
 *   CLSID_WSCDefaultProduct = {2981A36E-F22D-11E5-9CE9-5E5517507C66}
 *   IID_IWSCProductList     = {722A338C-6E8E-4E72-AC27-1417FB0C81C2}
 *   IID_IWscProduct         = {8C38232E-3A45-4A27-92B0-1A16A8A5F685}
 *   IID_IWscProduct2        = {F896CA54-FE09-4403-86D4-23CB488D81D8}
 *   IID_IWscProduct3        = {55536524-D1D1-4726-8C7C-04996A1904E7}
 *   IID_IWSCDefaultProduct  = {0476D69C-F21A-11E5-9CE9-5E5517507C66}
 */
static const BYTE g_wsc_guids[WSC_GUID_COUNT][16] = {
    /* CLSID_WSCProductList */
    { 0x7B, 0x2F, 0x07, 0x17, 0xBE, 0x9A, 0x74, 0x4A,
      0xA2, 0x61, 0x1E, 0xB7, 0x6B, 0x55, 0x10, 0x7A },
    /* CLSID_WSCDefaultProduct */
    { 0x6E, 0xA3, 0x81, 0x29, 0x2D, 0xF2, 0xE5, 0x11,
      0x9C, 0xE9, 0x5E, 0x55, 0x17, 0x50, 0x7C, 0x66 },
    /* IID_IWSCProductList */
    { 0x8C, 0x33, 0x2A, 0x72, 0x8E, 0x6E, 0x72, 0x4E,
      0xAC, 0x27, 0x14, 0x17, 0xFB, 0x0C, 0x81, 0xC2 },
    /* IID_IWscProduct */
    { 0x2E, 0x23, 0x38, 0x8C, 0x45, 0x3A, 0x27, 0x4A,
      0x92, 0xB0, 0x1A, 0x16, 0xA8, 0xA5, 0xF6, 0x85 },
    /* IID_IWscProduct2 */
    { 0x54, 0xCA, 0x96, 0xF8, 0x09, 0xFE, 0x03, 0x44,
      0x86, 0xD4, 0x23, 0xCB, 0x48, 0x8D, 0x81, 0xD8 },
    /* IID_IWscProduct3 */
    { 0x24, 0x65, 0x53, 0x55, 0xD1, 0xD1, 0x26, 0x47,
      0x8C, 0x7C, 0x04, 0x99, 0x6A, 0x19, 0x04, 0xE7 },
    /* IID_IWSCDefaultProduct */
    { 0x9C, 0xD6, 0x76, 0x04, 0x1A, 0xF2, 0xE5, 0x11,
      0x9C, 0xE9, 0x5E, 0x55, 0x17, 0x50, 0x7C, 0x66 }
};

/* ---- Internal freestanding helpers ---- */

INTERNAL void wsc_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void wsc_copy_bytes(BYTE *dst, const BYTE *src, size_t n) {
    size_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL DWORD wsc_cstr_len(const char *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL HRESULT wsc_copy_cstr(char *dst, DWORD dst_cap, const char *src) {
    DWORD len;
    DWORD i;
    if (!dst || dst_cap == 0u) {
        return E_POINTER;
    }
    if (!src) {
        dst[0] = '\0';
        return S_OK;
    }
    len = wsc_cstr_len(src);
    if (len + 1u > dst_cap) {
        for (i = 0u; i + 1u < dst_cap; i++) {
            dst[i] = src[i];
        }
        dst[dst_cap - 1u] = '\0';
        return E_INSUFFICIENT_BUF;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
    dst[len] = '\0';
    return S_OK;
}

INTERNAL HRESULT wsc_copy_out_utf8(const char *src, char *out_buf, DWORD buf_len) {
    DWORD len = wsc_cstr_len(src);
    DWORD i;
    if (!out_buf) {
        return E_POINTER;
    }
    if (buf_len == 0u) {
        return E_INSUFFICIENT_BUF;
    }
    if (len + 1u > buf_len) {
        for (i = 0u; i + 1u < buf_len; i++) {
            out_buf[i] = src[i];
        }
        out_buf[buf_len - 1u] = '\0';
        return E_INSUFFICIENT_BUF;
    }
    for (i = 0u; i < len; i++) {
        out_buf[i] = src[i];
    }
    out_buf[len] = '\0';
    return S_OK;
}

INTERNAL void wsc_write_u64_hex(char *dst, FILETIME64 val) {
    static const char hex[] = "0123456789ABCDEF";
    int i;
    dst[0] = '0';
    dst[1] = 'x';
    for (i = 0; i < 16; i++) {
        DWORD shift = (DWORD)((15 - i) * 4);
        dst[2 + i] = hex[(val >> shift) & 0xFu];
    }
    dst[18] = '\0';
}

INTERNAL BOOL wsc_is_single_provider_flag(DWORD flag) {
    return (flag != 0u) && ((flag & (flag - 1u)) == 0u) &&
           ((flag & ~WSC_SECURITY_PROVIDER_ALL) == 0u);
}

/* ---- State structures ---- */

typedef struct {
    BYTE       in_use;
    BYTE       sig_up_to_date;
    BYTE       pad0;
    BYTE       pad1;
    DWORD      id;
    DWORD      product_type;
    DWORD      state;
    DWORD      substatus;
    DWORD      scan_substatus;
    DWORD      settings_substatus;
    DWORD      protection_update_substatus;
    FILETIME64 timestamp_filetime;
    char       name[WSC_NAME_MAX];
    char       exe_path[WSC_PATH_MAX];
    char       remediation_path[WSC_URI_MAX];
} WscProductRecord;

typedef struct {
    BYTE  in_use;
    BYTE  initialized;
    BYTE  pad0;
    BYTE  pad1;
    DWORD handle;
    DWORD provider_flag;
    DWORD count;
    DWORD items[WSC_MAX_PRODUCTS];
} WscProductList;

typedef struct {
    BYTE  in_use;
    BYTE  pad0;
    BYTE  pad1;
    BYTE  pad2;
    DWORD handle;
    DWORD callback;
    DWORD context;
    DWORD pending_providers;
} WscChangeRegistration;

/* ---- Global static pools ---- */

static WscProductRecord      g_products[WSC_MAX_PRODUCTS];
static WscProductList        g_lists[WSC_MAX_PRODUCT_LISTS];
static WscChangeRegistration g_regs[WSC_MAX_REGISTRATIONS];
static DWORD                 g_default_product_id[SECURITY_PRODUCT_TYPE_COUNT];
static BYTE                  g_service_enabled = 0u;
static DWORD                 g_health_autoupdate = WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
static DWORD                 g_health_internet   = WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
static DWORD                 g_health_uac        = WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
static DWORD                 g_next_product_id   = WSC_PRODUCT_ID_BASE;
static DWORD                 g_next_list_handle  = WSC_LIST_HANDLE_BASE;
static DWORD                 g_next_reg_handle   = WSC_REG_HANDLE_BASE;
static DWORD                 g_user_notify_count = 0u;
static BYTE                  g_scratch[WSC_SCRATCH_SIZE];

/* ---- Internal lookup & notification helpers ---- */

INTERNAL void wsc_notify_change(DWORD provider_mask) {
    DWORD i;
    for (i = 0u; i < WSC_MAX_REGISTRATIONS; i++) {
        if (g_regs[i].in_use) {
            g_regs[i].pending_providers |= (provider_mask & WSC_SECURITY_PROVIDER_ALL);
        }
    }
}

INTERNAL WscProductRecord *wsc_find_product(DWORD product_id) {
    DWORD i;
    if (product_id == 0u) {
        return NULL;
    }
    for (i = 0u; i < WSC_MAX_PRODUCTS; i++) {
        if (g_products[i].in_use && g_products[i].id == product_id) {
            return &g_products[i];
        }
    }
    return NULL;
}

INTERNAL WscProductList *wsc_find_list(DWORD handle) {
    DWORD i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < WSC_MAX_PRODUCT_LISTS; i++) {
        if (g_lists[i].in_use && g_lists[i].handle == handle) {
            return &g_lists[i];
        }
    }
    return NULL;
}

INTERNAL WscChangeRegistration *wsc_find_reg(DWORD handle) {
    DWORD i;
    if (handle == 0u) {
        return NULL;
    }
    for (i = 0u; i < WSC_MAX_REGISTRATIONS; i++) {
        if (g_regs[i].in_use && g_regs[i].handle == handle) {
            return &g_regs[i];
        }
    }
    return NULL;
}

/*
 * Worst-state severity ranking:
 *   POOR (2) > SNOOZE (3) > NOTMONITORED (1) > GOOD (0)
 */
INTERNAL DWORD wsc_health_severity(DWORD health) {
    switch (health) {
        case WSC_SECURITY_PROVIDER_HEALTH_POOR:         return 3u;
        case WSC_SECURITY_PROVIDER_HEALTH_SNOOZE:       return 2u;
        case WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED: return 1u;
        case WSC_SECURITY_PROVIDER_HEALTH_GOOD:         return 0u;
        default:                                        return 1u;
    }
}

INTERNAL DWORD wsc_product_health_internal(DWORD state, BYTE sig_up_to_date) {
    if (state == WSC_SECURITY_PRODUCT_STATE_OFF ||
        state == WSC_SECURITY_PRODUCT_STATE_EXPIRED) {
        return WSC_SECURITY_PROVIDER_HEALTH_POOR;
    }
    if (state == WSC_SECURITY_PRODUCT_STATE_SNOOZED) {
        return WSC_SECURITY_PROVIDER_HEALTH_SNOOZE;
    }
    if (state == WSC_SECURITY_PRODUCT_STATE_ON) {
        return sig_up_to_date
            ? WSC_SECURITY_PROVIDER_HEALTH_GOOD
            : WSC_SECURITY_PROVIDER_HEALTH_SNOOZE;
    }
    return WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
}

INTERNAL DWORD wsc_compute_type_health(DWORD product_type) {
    DWORD i;
    BOOL  found = WSC_FALSE;
    BOOL  any_good = WSC_FALSE;
    BOOL  any_snooze = WSC_FALSE;
    BOOL  all_poor = WSC_TRUE;

    for (i = 0u; i < WSC_MAX_PRODUCTS; i++) {
        DWORD h;
        if (!g_products[i].in_use || g_products[i].product_type != product_type) {
            continue;
        }
        found = WSC_TRUE;
        h = wsc_product_health_internal(g_products[i].state, g_products[i].sig_up_to_date);
        if (h == WSC_SECURITY_PROVIDER_HEALTH_GOOD) {
            any_good = WSC_TRUE;
            all_poor = WSC_FALSE;
        } else if (h == WSC_SECURITY_PROVIDER_HEALTH_SNOOZE) {
            any_snooze = WSC_TRUE;
            all_poor = WSC_FALSE;
        } else if (h != WSC_SECURITY_PROVIDER_HEALTH_POOR) {
            all_poor = WSC_FALSE;
        }
    }

    if (!found) {
        return WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
    }
    if (any_good) {
        return WSC_SECURITY_PROVIDER_HEALTH_GOOD;
    }
    if (any_snooze) {
        return WSC_SECURITY_PROVIDER_HEALTH_SNOOZE;
    }
    if (all_poor) {
        return WSC_SECURITY_PROVIDER_HEALTH_POOR;
    }
    return WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
}

INTERNAL DWORD wsc_single_provider_health(DWORD flag) {
    switch (flag) {
        case WSC_SECURITY_PROVIDER_FIREWALL:
            return wsc_compute_type_health(SECURITY_PRODUCT_TYPE_FIREWALL);
        case WSC_SECURITY_PROVIDER_ANTIVIRUS:
            return wsc_compute_type_health(SECURITY_PRODUCT_TYPE_ANTIVIRUS);
        case WSC_SECURITY_PROVIDER_ANTISPYWARE:
            return wsc_compute_type_health(SECURITY_PRODUCT_TYPE_ANTISPYWARE);
        case WSC_SECURITY_PROVIDER_AUTOUPDATE_SETTINGS:
            return g_health_autoupdate;
        case WSC_SECURITY_PROVIDER_INTERNET_SETTINGS:
            return g_health_internet;
        case WSC_SECURITY_PROVIDER_USER_ACCOUNT_CONTROL:
            return g_health_uac;
        case WSC_SECURITY_PROVIDER_SERVICE:
            return g_service_enabled
                ? WSC_SECURITY_PROVIDER_HEALTH_GOOD
                : WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
        default:
            return WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
    }
}

INTERNAL DWORD wsc_provider_bit_from_type(DWORD product_type) {
    switch (product_type) {
        case SECURITY_PRODUCT_TYPE_ANTIVIRUS:   return WSC_SECURITY_PROVIDER_ANTIVIRUS;
        case SECURITY_PRODUCT_TYPE_FIREWALL:    return WSC_SECURITY_PROVIDER_FIREWALL;
        case SECURITY_PRODUCT_TYPE_ANTISPYWARE: return WSC_SECURITY_PROVIDER_ANTISPYWARE;
        default:                                return 0u;
    }
}

INTERNAL WscProductRecord *wsc_find_antimalware_provider(void) {
    WscProductRecord *rec;
    DWORD i;
    DWORD def_id = g_default_product_id[SECURITY_PRODUCT_TYPE_ANTIVIRUS];
    if (def_id != 0u) {
        rec = wsc_find_product(def_id);
        if (rec && rec->remediation_path[0] != '\0') {
            return rec;
        }
    }
    for (i = 0u; i < WSC_MAX_PRODUCTS; i++) {
        if (g_products[i].in_use &&
            g_products[i].product_type == SECURITY_PRODUCT_TYPE_ANTIVIRUS &&
            g_products[i].remediation_path[0] != '\0') {
            return &g_products[i];
        }
    }
    return NULL;
}

/* ---- Module lifecycle & scratch buffer ---- */

WASM_EXPORT void wsc_reset(void) {
    wsc_zero(g_products, sizeof(g_products));
    wsc_zero(g_lists, sizeof(g_lists));
    wsc_zero(g_regs, sizeof(g_regs));
    wsc_zero(g_default_product_id, sizeof(g_default_product_id));
    wsc_zero(g_scratch, sizeof(g_scratch));
    g_service_enabled   = 0u;
    g_health_autoupdate = WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
    g_health_internet   = WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
    g_health_uac        = WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED;
    g_next_product_id   = WSC_PRODUCT_ID_BASE;
    g_next_list_handle  = WSC_LIST_HANDLE_BASE;
    g_next_reg_handle   = WSC_REG_HANDLE_BASE;
    g_user_notify_count = 0u;
}

WASM_EXPORT BYTE *wsc_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD wsc_scratch_size(void) {
    return WSC_SCRATCH_SIZE;
}

WASM_EXPORT DWORD wsc_get_version(void) {
    return WSC_ABI_VERSION;
}

WASM_EXPORT DWORD wsc_get_abi_info(DWORD index) {
    switch (index) {
        case 0u: return WSC_ABI_MAGIC;
        case 1u: return WSC_ABI_VERSION;
        case 2u: return WSC_MAX_PRODUCTS;
        case 3u: return WSC_MAX_PRODUCT_LISTS;
        case 4u: return WSC_MAX_REGISTRATIONS;
        case 5u: return WSC_SCRATCH_SIZE;
        case 6u: return WSC_SECURITY_PROVIDER_ALL;
        default: return 0u;
    }
}

/* ---- Official wscapi.dll exports ---- */

WASM_EXPORT HRESULT WscGetSecurityProviderHealth(DWORD Providers, DWORD *pHealth) {
    DWORD bit;
    DWORD worst_health = WSC_SECURITY_PROVIDER_HEALTH_GOOD;
    DWORD worst_sev    = 0u;
    BOOL  any_checked  = WSC_FALSE;

    if (!pHealth) {
        return E_POINTER;
    }
    if (Providers == 0u || (Providers & ~WSC_SECURITY_PROVIDER_ALL) != 0u) {
        return E_INVALIDARG;
    }

    for (bit = 1u; bit <= WSC_SECURITY_PROVIDER_SERVICE; bit <<= 1u) {
        if ((Providers & bit) != 0u) {
            DWORD h   = wsc_single_provider_health(bit);
            DWORD sev = wsc_health_severity(h);
            if (!any_checked || sev > worst_sev) {
                worst_health = h;
                worst_sev    = sev;
                any_checked  = WSC_TRUE;
            }
        }
    }

    *pHealth = worst_health;
    return S_OK;
}

WASM_EXPORT HRESULT WscRegisterForChanges(
    DWORD Reserved,
    DWORD *phCallbackRegistration,
    DWORD Callback,
    DWORD pContext
) {
    DWORD i;
    (void)Reserved;

    if (!phCallbackRegistration || Callback == 0u) {
        return E_INVALIDARG;
    }

    for (i = 0u; i < WSC_MAX_REGISTRATIONS; i++) {
        if (!g_regs[i].in_use) {
            DWORD handle = g_next_reg_handle++;
            if (g_next_reg_handle == 0u) {
                g_next_reg_handle = WSC_REG_HANDLE_BASE;
            }
            g_regs[i].in_use            = 1u;
            g_regs[i].handle            = handle;
            g_regs[i].callback          = Callback;
            g_regs[i].context           = pContext;
            g_regs[i].pending_providers = 0u;
            *phCallbackRegistration     = handle;
            return S_OK;
        }
    }

    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT WscUnRegisterChanges(DWORD hRegistrationHandle) {
    WscChangeRegistration *reg = wsc_find_reg(hRegistrationHandle);
    if (!reg) {
        return E_HANDLE;
    }
    wsc_zero(reg, sizeof(*reg));
    return S_OK;
}

WASM_EXPORT HRESULT WscRegisterForUserNotifications(void) {
    g_user_notify_count++;
    return S_OK;
}

WASM_EXPORT HRESULT WscQueryAntiMalwareUri(void) {
    return wsc_find_antimalware_provider() ? S_OK : S_FALSE;
}

WASM_EXPORT HRESULT WscGetAntiMalwareUriUtf8(char *out_buf, DWORD buf_len) {
    WscProductRecord *rec = wsc_find_antimalware_provider();
    if (!out_buf) {
        return E_POINTER;
    }
    if (!rec) {
        if (buf_len > 0u) {
            out_buf[0] = '\0';
        }
        return E_ELEMENT_NOT_FOUND;
    }
    return wsc_copy_out_utf8(rec->remediation_path, out_buf, buf_len);
}

/* ---- Service & setting state management ---- */

WASM_EXPORT HRESULT wsc_set_service_state(BYTE enabled) {
    BYTE norm = enabled ? 1u : 0u;
    if (g_service_enabled != norm) {
        g_service_enabled = norm;
        wsc_notify_change(WSC_SECURITY_PROVIDER_SERVICE);
    }
    return S_OK;
}

WASM_EXPORT BYTE wsc_get_service_state(void) {
    return g_service_enabled;
}

WASM_EXPORT HRESULT wsc_set_setting_health(DWORD provider_flag, DWORD health) {
    if (health > WSC_SECURITY_PROVIDER_HEALTH_SNOOZE) {
        return E_INVALIDARG;
    }
    switch (provider_flag) {
        case WSC_SECURITY_PROVIDER_AUTOUPDATE_SETTINGS:
            g_health_autoupdate = health;
            break;
        case WSC_SECURITY_PROVIDER_INTERNET_SETTINGS:
            g_health_internet = health;
            break;
        case WSC_SECURITY_PROVIDER_USER_ACCOUNT_CONTROL:
            g_health_uac = health;
            break;
        case WSC_SECURITY_PROVIDER_SERVICE:
            g_service_enabled = (health == WSC_SECURITY_PROVIDER_HEALTH_GOOD) ? 1u : 0u;
            break;
        default:
            return E_INVALIDARG;
    }
    wsc_notify_change(provider_flag);
    return S_OK;
}

/* ---- Product registry pool ---- */

WASM_EXPORT HRESULT wsc_register_product_ex(
    DWORD product_type,
    const char *name_utf8,
    const char *exe_path_utf8,
    const char *remediation_utf8,
    DWORD state,
    BYTE sig_up_to_date,
    DWORD substatus,
    DWORD scan_substatus,
    DWORD settings_substatus,
    DWORD protection_update_substatus,
    FILETIME64 timestamp_filetime,
    DWORD *out_product_id
) {
    DWORD i;
    DWORD slot = WSC_MAX_PRODUCTS;
    DWORD id;
    DWORD bit;

    if (!out_product_id || !name_utf8 || name_utf8[0] == '\0') {
        return E_INVALIDARG;
    }
    if (product_type >= SECURITY_PRODUCT_TYPE_COUNT) {
        return E_INVALIDARG;
    }
    if (state > WSC_SECURITY_PRODUCT_STATE_EXPIRED) {
        return E_INVALIDARG;
    }
    if (substatus > WSC_SECURITY_PRODUCT_SUBSTATUS_ACTION_REQUIRED ||
        scan_substatus > WSC_SECURITY_PRODUCT_SUBSTATUS_ACTION_REQUIRED ||
        settings_substatus > WSC_SECURITY_PRODUCT_SUBSTATUS_ACTION_REQUIRED ||
        protection_update_substatus > WSC_SECURITY_PRODUCT_SUBSTATUS_ACTION_REQUIRED) {
        return E_INVALIDARG;
    }

    for (i = 0u; i < WSC_MAX_PRODUCTS; i++) {
        if (!g_products[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == WSC_MAX_PRODUCTS) {
        return E_OUTOFMEMORY;
    }

    id = g_next_product_id++;
    if (g_next_product_id == 0u) {
        g_next_product_id = WSC_PRODUCT_ID_BASE;
    }

    wsc_zero(&g_products[slot], sizeof(g_products[slot]));
    g_products[slot].in_use                      = 1u;
    g_products[slot].sig_up_to_date              = sig_up_to_date ? 1u : 0u;
    g_products[slot].id                          = id;
    g_products[slot].product_type                = product_type;
    g_products[slot].state                       = state;
    g_products[slot].substatus                   = substatus;
    g_products[slot].scan_substatus              = scan_substatus;
    g_products[slot].settings_substatus          = settings_substatus;
    g_products[slot].protection_update_substatus = protection_update_substatus;
    g_products[slot].timestamp_filetime          = timestamp_filetime;

    (void)wsc_copy_cstr(g_products[slot].name, WSC_NAME_MAX, name_utf8);
    (void)wsc_copy_cstr(g_products[slot].exe_path, WSC_PATH_MAX, exe_path_utf8);
    (void)wsc_copy_cstr(g_products[slot].remediation_path, WSC_URI_MAX, remediation_utf8);

    bit = wsc_provider_bit_from_type(product_type);
    wsc_notify_change(bit);

    *out_product_id = id;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_register_product(
    DWORD product_type,
    const char *name_utf8,
    const char *exe_path_utf8,
    const char *remediation_utf8,
    DWORD state,
    BYTE sig_up_to_date,
    DWORD substatus,
    DWORD *out_product_id
) {
    return wsc_register_product_ex(
        product_type,
        name_utf8,
        exe_path_utf8,
        remediation_utf8,
        state,
        sig_up_to_date,
        substatus,
        WSC_SECURITY_PRODUCT_SUBSTATUS_NOT_SET,
        WSC_SECURITY_PRODUCT_SUBSTATUS_NOT_SET,
        WSC_SECURITY_PRODUCT_SUBSTATUS_NOT_SET,
        0u,
        out_product_id
    );
}

WASM_EXPORT HRESULT wsc_unregister_product(DWORD product_id) {
    WscProductRecord *rec = wsc_find_product(product_id);
    DWORD type;
    DWORD bit;
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    type = rec->product_type;
    if (g_default_product_id[type] == product_id) {
        g_default_product_id[type] = 0u;
    }
    bit = wsc_provider_bit_from_type(type);
    wsc_zero(rec, sizeof(*rec));
    wsc_notify_change(bit);
    return S_OK;
}

WASM_EXPORT HRESULT wsc_update_product_state(
    DWORD product_id,
    DWORD state,
    BYTE sig_up_to_date,
    DWORD substatus
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (state > WSC_SECURITY_PRODUCT_STATE_EXPIRED ||
        substatus > WSC_SECURITY_PRODUCT_SUBSTATUS_ACTION_REQUIRED) {
        return E_INVALIDARG;
    }
    rec->state          = state;
    rec->sig_up_to_date = sig_up_to_date ? 1u : 0u;
    rec->substatus      = substatus;
    wsc_notify_change(wsc_provider_bit_from_type(rec->product_type));
    return S_OK;
}

WASM_EXPORT HRESULT wsc_update_product_timestamp(
    DWORD product_id,
    FILETIME64 timestamp_filetime
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    rec->timestamp_filetime = timestamp_filetime;
    return S_OK;
}

WASM_EXPORT DWORD wsc_get_product_count(DWORD product_type) {
    DWORD i;
    DWORD count = 0u;
    if (product_type != SECURITY_PRODUCT_TYPE_ALL &&
        product_type >= SECURITY_PRODUCT_TYPE_COUNT) {
        return 0u;
    }
    for (i = 0u; i < WSC_MAX_PRODUCTS; i++) {
        if (g_products[i].in_use &&
            (product_type == SECURITY_PRODUCT_TYPE_ALL ||
             g_products[i].product_type == product_type)) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT HRESULT wsc_set_default_product(DWORD product_type, DWORD product_id) {
    WscProductRecord *rec;
    if (product_type >= SECURITY_PRODUCT_TYPE_COUNT) {
        return E_INVALIDARG;
    }
    if (product_id == 0u) {
        g_default_product_id[product_type] = 0u;
        return S_OK;
    }
    rec = wsc_find_product(product_id);
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (rec->product_type != product_type) {
        return E_INVALIDARG;
    }
    g_default_product_id[product_type] = product_id;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_get_default_product(DWORD product_type, DWORD *out_product_id) {
    if (!out_product_id) {
        return E_POINTER;
    }
    if (product_type >= SECURITY_PRODUCT_TYPE_COUNT) {
        return E_INVALIDARG;
    }
    if (g_default_product_id[product_type] == 0u) {
        *out_product_id = 0u;
        return E_ELEMENT_NOT_FOUND;
    }
    *out_product_id = g_default_product_id[product_type];
    return S_OK;
}

/* ---- IWSCProductList semantics (handle-based static pool) ---- */

WASM_EXPORT HRESULT wsc_product_list_create(DWORD *out_handle) {
    DWORD i;
    if (!out_handle) {
        return E_POINTER;
    }
    for (i = 0u; i < WSC_MAX_PRODUCT_LISTS; i++) {
        if (!g_lists[i].in_use) {
            DWORD handle = g_next_list_handle++;
            if (g_next_list_handle == 0u) {
                g_next_list_handle = WSC_LIST_HANDLE_BASE;
            }
            wsc_zero(&g_lists[i], sizeof(g_lists[i]));
            g_lists[i].in_use = 1u;
            g_lists[i].handle = handle;
            *out_handle       = handle;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT wsc_product_list_release(DWORD handle) {
    WscProductList *list = wsc_find_list(handle);
    if (!list) {
        return E_HANDLE;
    }
    wsc_zero(list, sizeof(*list));
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_list_initialize(DWORD handle, DWORD provider_flag) {
    WscProductList *list = wsc_find_list(handle);
    DWORD product_type = 0u;
    DWORD i;

    if (!list) {
        return E_HANDLE;
    }
    switch (provider_flag) {
        case WSC_SECURITY_PROVIDER_FIREWALL:
            product_type = SECURITY_PRODUCT_TYPE_FIREWALL;
            break;
        case WSC_SECURITY_PROVIDER_ANTIVIRUS:
            product_type = SECURITY_PRODUCT_TYPE_ANTIVIRUS;
            break;
        case WSC_SECURITY_PROVIDER_ANTISPYWARE:
            product_type = SECURITY_PRODUCT_TYPE_ANTISPYWARE;
            break;
        default:
            return E_INVALIDARG;
    }

    list->provider_flag = provider_flag;
    list->count         = 0u;
    list->initialized   = 1u;

    for (i = 0u; i < WSC_MAX_PRODUCTS; i++) {
        if (g_products[i].in_use && g_products[i].product_type == product_type) {
            list->items[list->count++] = g_products[i].id;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_list_get_count(DWORD handle, LONG *out_count) {
    WscProductList *list = wsc_find_list(handle);
    if (!out_count) {
        return E_POINTER;
    }
    if (!list) {
        return E_HANDLE;
    }
    if (!list->initialized) {
        return E_UNEXPECTED;
    }
    *out_count = (LONG)list->count;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_list_get_item(
    DWORD handle,
    DWORD index,
    DWORD *out_product_id
) {
    WscProductList *list = wsc_find_list(handle);
    if (!out_product_id) {
        return E_POINTER;
    }
    if (!list) {
        return E_HANDLE;
    }
    if (!list->initialized) {
        return E_UNEXPECTED;
    }
    if (index >= list->count) {
        return E_INVALIDARG;
    }
    *out_product_id = list->items[index];
    return S_OK;
}

/* ---- IWscProduct / IWscProduct2 / IWscProduct3 accessors ---- */

WASM_EXPORT HRESULT wsc_product_get_name_utf8(DWORD product_id, char *out_buf, DWORD buf_len) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_buf) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    return wsc_copy_out_utf8(rec->name, out_buf, buf_len);
}

WASM_EXPORT HRESULT wsc_product_get_state(DWORD product_id, DWORD *out_state) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_state) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_state = rec->state;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_get_signature_status(DWORD product_id, DWORD *out_status) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_status) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_status = rec->sig_up_to_date
        ? WSC_SECURITY_PRODUCT_UP_TO_DATE
        : WSC_SECURITY_PRODUCT_OUT_OF_DATE;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_get_remediation_path_utf8(
    DWORD product_id,
    char *out_buf,
    DWORD buf_len
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_buf) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    return wsc_copy_out_utf8(rec->remediation_path, out_buf, buf_len);
}

WASM_EXPORT HRESULT wsc_product_get_signed_exe_path_utf8(
    DWORD product_id,
    char *out_buf,
    DWORD buf_len
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_buf) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    return wsc_copy_out_utf8(rec->exe_path, out_buf, buf_len);
}

WASM_EXPORT HRESULT wsc_product_get_state_timestamp_filetime(
    DWORD product_id,
    FILETIME64 *out_filetime
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_filetime) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_filetime = rec->timestamp_filetime;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_get_state_timestamp_utf8(
    DWORD product_id,
    char *out_buf,
    DWORD buf_len
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    char tmp[20];
    if (!out_buf) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    if (rec->timestamp_filetime == 0u) {
        if (buf_len > 0u) {
            out_buf[0] = '\0';
        }
        return E_ELEMENT_NOT_FOUND;
    }
    wsc_write_u64_hex(tmp, rec->timestamp_filetime);
    return wsc_copy_out_utf8(tmp, out_buf, buf_len);
}

WASM_EXPORT HRESULT wsc_product_get_type(DWORD product_id, DWORD *out_type) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_type) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_type = rec->product_type;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_get_substatus_ex(DWORD product_id, DWORD *out_substatus) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_substatus) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_substatus = rec->substatus;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_get_antivirus_scan_substatus(
    DWORD product_id,
    DWORD *out_substatus
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_substatus) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_substatus = rec->scan_substatus;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_get_antivirus_settings_substatus(
    DWORD product_id,
    DWORD *out_substatus
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_substatus) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_substatus = rec->settings_substatus;
    return S_OK;
}

WASM_EXPORT HRESULT wsc_product_get_antivirus_protection_update_substatus(
    DWORD product_id,
    DWORD *out_substatus
) {
    WscProductRecord *rec = wsc_find_product(product_id);
    if (!out_substatus) {
        return E_POINTER;
    }
    if (!rec) {
        return E_ELEMENT_NOT_FOUND;
    }
    *out_substatus = rec->protection_update_substatus;
    return S_OK;
}

/* ---- Notification inspection ---- */

WASM_EXPORT DWORD wsc_get_change_registration_count(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < WSC_MAX_REGISTRATIONS; i++) {
        if (g_regs[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD wsc_get_pending_notifications(DWORD reg_handle) {
    WscChangeRegistration *reg = wsc_find_reg(reg_handle);
    return reg ? reg->pending_providers : 0u;
}

WASM_EXPORT DWORD wsc_ack_notifications(DWORD reg_handle) {
    WscChangeRegistration *reg = wsc_find_reg(reg_handle);
    DWORD pending;
    if (!reg) {
        return 0u;
    }
    pending = reg->pending_providers;
    reg->pending_providers = 0u;
    return pending;
}

WASM_EXPORT DWORD wsc_get_user_notification_count(void) {
    return g_user_notify_count;
}

/* ---- Pure conversion & introspection helpers ---- */

WASM_EXPORT HRESULT wsc_provider_to_product_type(DWORD provider_flag, DWORD *out_type) {
    if (!out_type) {
        return E_POINTER;
    }
    switch (provider_flag) {
        case WSC_SECURITY_PROVIDER_ANTIVIRUS:
            *out_type = SECURITY_PRODUCT_TYPE_ANTIVIRUS;
            return S_OK;
        case WSC_SECURITY_PROVIDER_FIREWALL:
            *out_type = SECURITY_PRODUCT_TYPE_FIREWALL;
            return S_OK;
        case WSC_SECURITY_PROVIDER_ANTISPYWARE:
            *out_type = SECURITY_PRODUCT_TYPE_ANTISPYWARE;
            return S_OK;
        default:
            return E_INVALIDARG;
    }
}

WASM_EXPORT HRESULT wsc_product_type_to_provider(DWORD product_type, DWORD *out_flag) {
    DWORD bit;
    if (!out_flag) {
        return E_POINTER;
    }
    bit = wsc_provider_bit_from_type(product_type);
    if (bit == 0u) {
        return E_INVALIDARG;
    }
    *out_flag = bit;
    return S_OK;
}

WASM_EXPORT DWORD wsc_combine_health(DWORD health_a, DWORD health_b) {
    return (wsc_health_severity(health_b) > wsc_health_severity(health_a))
        ? health_b
        : health_a;
}

WASM_EXPORT DWORD wsc_health_from_product(DWORD state, BYTE sig_up_to_date) {
    return wsc_product_health_internal(state, sig_up_to_date);
}

WASM_EXPORT HRESULT wsc_provider_name_utf8(DWORD provider_flag, char *out_buf, DWORD buf_len) {
    const char *name = NULL;
    if (!wsc_is_single_provider_flag(provider_flag)) {
        return E_INVALIDARG;
    }
    switch (provider_flag) {
        case WSC_SECURITY_PROVIDER_FIREWALL:             name = "FIREWALL"; break;
        case WSC_SECURITY_PROVIDER_AUTOUPDATE_SETTINGS:  name = "AUTOUPDATE_SETTINGS"; break;
        case WSC_SECURITY_PROVIDER_ANTIVIRUS:            name = "ANTIVIRUS"; break;
        case WSC_SECURITY_PROVIDER_ANTISPYWARE:          name = "ANTISPYWARE"; break;
        case WSC_SECURITY_PROVIDER_INTERNET_SETTINGS:    name = "INTERNET_SETTINGS"; break;
        case WSC_SECURITY_PROVIDER_USER_ACCOUNT_CONTROL: name = "USER_ACCOUNT_CONTROL"; break;
        case WSC_SECURITY_PROVIDER_SERVICE:              name = "SERVICE"; break;
        default:                                         return E_INVALIDARG;
    }
    return wsc_copy_out_utf8(name, out_buf, buf_len);
}

WASM_EXPORT HRESULT wsc_health_name_utf8(DWORD health, char *out_buf, DWORD buf_len) {
    const char *name = NULL;
    switch (health) {
        case WSC_SECURITY_PROVIDER_HEALTH_GOOD:         name = "GOOD"; break;
        case WSC_SECURITY_PROVIDER_HEALTH_NOTMONITORED: name = "NOTMONITORED"; break;
        case WSC_SECURITY_PROVIDER_HEALTH_POOR:         name = "POOR"; break;
        case WSC_SECURITY_PROVIDER_HEALTH_SNOOZE:       name = "SNOOZE"; break;
        default:                                        return E_INVALIDARG;
    }
    return wsc_copy_out_utf8(name, out_buf, buf_len);
}

WASM_EXPORT HRESULT wsc_get_guid_bytes(DWORD guid_id, BYTE *out_16) {
    if (!out_16) {
        return E_POINTER;
    }
    if (guid_id >= WSC_GUID_COUNT) {
        return E_INVALIDARG;
    }
    wsc_copy_bytes(out_16, g_wsc_guids[guid_id], 16u);
    return S_OK;
}
