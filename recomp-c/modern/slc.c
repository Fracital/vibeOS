/*
 * Modern Windows slc.dll (Software Licensing Client) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Software Licensing SDK contracts:
 *       slpublic.h  (HSLC, SLID, SLDATATYPE, SLLICENSINGSTATUS,
 *                    SL_LICENSING_STATUS, SL_GENUINE_STATE, SLIDTYPE,
 *                    SLOpen, SLClose, SLGetWindowsInformation,
 *                    SLGetWindowsInformationDWORD,
 *                    SLGetPolicyInformation, SLGetPolicyInformationDWORD,
 *                    SLGetLicensingStatusInformation, SLGetSLIDList,
 *                    SLIsGenuineLocal, SLGetGenuineInformation,
 *                    SLConsumeRight, SLConsumeWindowsRight,
 *                    SLRegisterEvent, SLUnregisterEvent, SLFireEvent,
 *                    SLReArmWindows)
 *       slerror.h   (SL_E_* Software Licensing HRESULT codes)
 *       winerror.h  (S_OK, S_FALSE, E_INVALIDARG, E_POINTER, E_HANDLE,
 *                    E_OUTOFMEMORY, E_FAIL, HRESULT_FROM_WIN32)
 *   - Repository catalog and contract references:
 *       src/nt/x86hle/win32ApiCatalog.ts (slc.dll export list)
 *       rust/crates/vibe-win/src/app_compat_installer_dlls/licensing_spp.rs
 *
 * Zero imports, static pools, honest default unlicensed/offline licensing
 * state (no fake activation or genuine bypass), plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 / Software Licensing types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WCHAR;
typedef uint32_t UINT;
typedef uint32_t DWORD;
typedef int32_t  BOOL;
typedef int32_t  HRESULT;
typedef uint32_t HSLC;

#define TRUE  1
#define FALSE 0

typedef struct SL_GUID {
    uint32_t Data1;
    uint16_t Data2;
    uint16_t Data3;
    uint8_t  Data4[8];
} SL_GUID;

typedef SL_GUID SLID;

/* ---- Standard HRESULT values (winerror.h) ---- */

#define S_OK                         ((HRESULT)0x00000000)
#define S_FALSE                      ((HRESULT)0x00000001)
#define E_POINTER                    ((HRESULT)0x80004003u)
#define E_FAIL                       ((HRESULT)0x80004005u)
#define E_HANDLE                     ((HRESULT)0x80070006u)
#define E_OUTOFMEMORY                ((HRESULT)0x8007000Eu)
#define E_INVALIDARG                 ((HRESULT)0x80070057u)
#define HRESULT_ERROR_INSUFFICIENT_BUFFER ((HRESULT)0x8007007Au)

/* Win32 error codes mapped via HRESULT_FROM_WIN32 */
#define ERROR_SUCCESS                0u
#define ERROR_INVALID_HANDLE         6u
#define ERROR_NOT_ENOUGH_MEMORY      8u
#define ERROR_OUTOFMEMORY            14u
#define ERROR_INVALID_PARAMETER      87u
#define ERROR_INSUFFICIENT_BUFFER    122u
#define ERROR_NOT_FOUND              1168u

/* ---- Software Licensing HRESULT values (slerror.h) ---- */

#define SL_E_INVALID_CONTEXT         ((HRESULT)0xC004F003u)
#define SL_E_GRACE_TIME_EXPIRED      ((HRESULT)0xC004F009u)
#define SL_E_OUT_OF_MEMORY           ((HRESULT)0xC004F00Au)
#define SL_E_HARDWARE_ID_OUT_OF_TOLERANCE ((HRESULT)0xC004F00Fu)
#define SL_E_SERVICE_STOPPED         ((HRESULT)0xC004F010u)
#define SL_E_PRODUCT_SKU_NOT_INSTALLED ((HRESULT)0xC004F011u)
#define SL_E_VALUE_NOT_FOUND         ((HRESULT)0xC004F012u)
#define SL_E_RIGHT_NOT_CONSUMED      ((HRESULT)0xC004F013u)
#define SL_E_PKEY_NOT_INSTALLED      ((HRESULT)0xC004F014u)
#define SL_E_DEP_FAILURE             ((HRESULT)0xC004F015u)
#define SL_E_DATA_TYPE_MISMATCH      ((HRESULT)0xC004F016u)
#define SL_E_LICENSE_NOT_INSTALLED   ((HRESULT)0xC004F017u)
#define SL_E_BUFFER_TOO_SMALL        ((HRESULT)0xC004F018u)
#define SL_E_ALREADY_REGISTERED      ((HRESULT)0xC004F022u)
#define SL_E_NOT_REGISTERED          ((HRESULT)0xC004F023u)
#define SL_E_NOT_SUPPORTED           ((HRESULT)0xC004F033u)
#define SL_E_LICENSE_NOT_FOUND       ((HRESULT)0xC004F034u)
#define SL_E_VL_ACTIVATION_FAILED    ((HRESULT)0xC004F074u)
#define SL_E_NOT_GENUINE             ((HRESULT)0xC004F200u)
#define SL_E_GENUINE_STATUS_UNKNOWN  ((HRESULT)0xC004F201u)

/* ---- SLDATATYPE (slpublic.h) ---- */

#define SL_DATA_NONE                 0u
#define SL_DATA_SZ                   1u
#define SL_DATA_BINARY               3u
#define SL_DATA_DWORD                4u
#define SL_DATA_MULTI_SZ             7u
#define SL_DATA_SUM                  100u

/* ---- SLLICENSINGSTATUS (slpublic.h) ---- */

#define SL_LICENSING_STATUS_UNLICENSED      0u
#define SL_LICENSING_STATUS_LICENSED        1u
#define SL_LICENSING_STATUS_IN_GRACE_PERIOD 2u
#define SL_LICENSING_STATUS_NOTIFICATION    3u
#define SL_LICENSING_STATUS_LAST            4u

/* ---- SL_GENUINE_STATE (slpublic.h) ---- */

#define SL_GEN_STATE_IS_GENUINE      0u
#define SL_GEN_STATE_INVALID_LICENSE 1u
#define SL_GEN_STATE_TAMPERED        2u
#define SL_GEN_STATE_OFFLINE         3u
#define SL_GEN_STATE_LAST            4u

/* ---- SLIDTYPE (slpublic.h) ---- */

#define SL_ID_APPLICATION            0u
#define SL_ID_PRODUCT_SKU            1u
#define SL_ID_LICENSE_FILE           2u
#define SL_ID_LICENSE                3u
#define SL_ID_PKEY                   4u
#define SL_ID_ALL_LICENSES           5u
#define SL_ID_ALL_LICENSE_FILES      6u
#define SL_ID_STORE_TOKEN            7u
#define SL_ID_LAST                   8u

/* ---- SL_LICENSING_STATUS (40 bytes matching Windows x86 layout) ---- */

typedef struct SL_LICENSING_STATUS {
    SLID     SkuId;
    uint32_t eStatus;
    uint32_t dwGraceTime;
    uint32_t dwTotalGraceDays;
    HRESULT  hrReason;
    uint64_t qwValidityExpiration;
} SL_LICENSING_STATUS;

/* ---- Static pool capacities ---- */

#define SLC_MAX_HANDLES      32u
#define SLC_MAX_POLICIES     64u
#define SLC_MAX_NAME_WCHARS  96u
#define SLC_MAX_VALUE_BYTES  256u
#define SLC_MAX_SKUS         8u
#define SLC_MAX_EVENTS       16u
#define SLC_MAX_RIGHT_WCHARS 64u
#define SLC_MAX_CONSUMED     16u
#define SLC_SCRATCH_BYTES    16384u

/* Handle encoding: low 16 bits = slot+1, high 16 bits = generation (non-zero). */
#define SLC_HANDLE_MAGIC_GEN 0x1000u

typedef struct SLC_HANDLE_ENTRY {
    uint32_t in_use;
    uint32_t generation;
    uint32_t rights_consumed;
    uint32_t queries;
} SLC_HANDLE_ENTRY;

typedef struct SLC_POLICY_ENTRY {
    uint32_t in_use;
    uint32_t data_type;
    uint32_t value_size;
    WCHAR    name[SLC_MAX_NAME_WCHARS];
    uint8_t  value[SLC_MAX_VALUE_BYTES];
} SLC_POLICY_ENTRY;

typedef struct SLC_SKU_ENTRY {
    uint32_t            in_use;
    SLID                app_id;
    SL_LICENSING_STATUS status;
} SLC_SKU_ENTRY;

typedef struct SLC_EVENT_ENTRY {
    uint32_t in_use;
    HSLC     hslc;
    SLID     app_id;
    uint32_t callback_token;
    WCHAR    event_id[SLC_MAX_NAME_WCHARS];
} SLC_EVENT_ENTRY;

typedef struct SLC_CONSUMED_ENTRY {
    uint32_t in_use;
    HSLC     hslc;
    SLID     app_id;
    SLID     sku_id;
    WCHAR    right_name[SLC_MAX_RIGHT_WCHARS];
} SLC_CONSUMED_ENTRY;

/* ---- Global static state (zero-initialized BSS) ---- */

static uint32_t           g_initialized = 0;
static uint32_t           g_next_gen = SLC_HANDLE_MAGIC_GEN;
static uint32_t           g_fired_events = 0;
static uint32_t           g_scratch_used = 0;

static SLC_HANDLE_ENTRY   g_handles[SLC_MAX_HANDLES];
static SLC_POLICY_ENTRY   g_policies[SLC_MAX_POLICIES];
static SLC_SKU_ENTRY      g_skus[SLC_MAX_SKUS];
static SLC_EVENT_ENTRY    g_events[SLC_MAX_EVENTS];
static SLC_CONSUMED_ENTRY g_consumed[SLC_MAX_CONSUMED];
static uint8_t            g_scratch[SLC_SCRATCH_BYTES];

/* Standard Windows Application ID: {55c92734-d682-4d71-983e-d6ec3f16059f} */
static const SLID k_windows_app_id = {
    0x55C92734u, 0xD682u, 0x4D71u,
    { 0x98u, 0x3Eu, 0xD6u, 0xECu, 0x3Fu, 0x16u, 0x05u, 0x9Fu }
};

/* Default unlicensed SKU ID: {00000000-0000-0000-0000-000000000000} */
static const SLID k_zero_guid = {
    0u, 0u, 0u, { 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u }
};

/* ---- Freestanding memory and string helpers ---- */

INTERNAL void slc_zero(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0; i < n; ++i) {
        p[i] = 0;
    }
}

INTERNAL void slc_copy(void *dst, const void *src, uint32_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0; i < n; ++i) {
        d[i] = s[i];
    }
}

INTERNAL WCHAR slc_tolower_w(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + 32u);
    }
    return c;
}

INTERNAL uint32_t slc_wlen(const WCHAR *s, uint32_t max_chars) {
    uint32_t len = 0;
    if (!s) {
        return 0;
    }
    while (len < max_chars && s[len] != 0) {
        ++len;
    }
    return len;
}

INTERNAL int32_t slc_wcscmp_i(const WCHAR *a, const WCHAR *b, uint32_t max_chars) {
    uint32_t i;
    if (!a || !b) {
        return (a == b) ? 0 : 1;
    }
    for (i = 0; i < max_chars; ++i) {
        WCHAR ca = slc_tolower_w(a[i]);
        WCHAR cb = slc_tolower_w(b[i]);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        if (ca == 0) {
            return 0;
        }
    }
    return 0;
}

INTERNAL BOOL slc_copy_wstr(WCHAR *dst, const WCHAR *src, uint32_t cap_chars) {
    uint32_t i;
    if (!dst || !src || cap_chars == 0) {
        return FALSE;
    }
    for (i = 0; i + 1u < cap_chars; ++i) {
        dst[i] = src[i];
        if (src[i] == 0) {
            return TRUE;
        }
    }
    dst[cap_chars - 1u] = 0;
    return (src[cap_chars - 1u] == 0) ? TRUE : FALSE;
}

INTERNAL void slc_ascii_to_wstr(WCHAR *dst, const char *src, uint32_t cap_chars) {
    uint32_t i = 0;
    while (i + 1u < cap_chars && src[i] != '\0') {
        dst[i] = (WCHAR)(uint8_t)src[i];
        ++i;
    }
    dst[i] = 0;
}

INTERNAL BOOL slc_guid_equal_internal(const SLID *a, const SLID *b) {
    uint32_t i;
    if (!a || !b) {
        return FALSE;
    }
    if (a->Data1 != b->Data1 || a->Data2 != b->Data2 || a->Data3 != b->Data3) {
        return FALSE;
    }
    for (i = 0; i < 8u; ++i) {
        if (a->Data4[i] != b->Data4[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL BOOL slc_guid_is_zero_internal(const SLID *a) {
    return slc_guid_equal_internal(a, &k_zero_guid);
}

INTERNAL void slc_write_u32_le(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)(v & 0xFFu);
    dst[1] = (uint8_t)((v >> 8) & 0xFFu);
    dst[2] = (uint8_t)((v >> 16) & 0xFFu);
    dst[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL uint32_t slc_read_u32_le(const uint8_t *src) {
    return ((uint32_t)src[0]) |
           ((uint32_t)src[1] << 8) |
           ((uint32_t)src[2] << 16) |
           ((uint32_t)src[3] << 24);
}

INTERNAL int32_t slc_find_policy(const WCHAR *name) {
    uint32_t i;
    if (!name || name[0] == 0) {
        return -1;
    }
    for (i = 0; i < SLC_MAX_POLICIES; ++i) {
        if (g_policies[i].in_use &&
            slc_wcscmp_i(g_policies[i].name, name, SLC_MAX_NAME_WCHARS) == 0) {
            return (int32_t)i;
        }
    }
    return -1;
}

INTERNAL HRESULT slc_set_policy_internal(
    const WCHAR *name,
    uint32_t data_type,
    const uint8_t *value,
    uint32_t value_size
) {
    int32_t idx;
    uint32_t i;

    if (!name || name[0] == 0) {
        return E_INVALIDARG;
    }
    if (slc_wlen(name, SLC_MAX_NAME_WCHARS) >= SLC_MAX_NAME_WCHARS) {
        return E_INVALIDARG;
    }
    if (data_type != SL_DATA_NONE &&
        data_type != SL_DATA_SZ &&
        data_type != SL_DATA_BINARY &&
        data_type != SL_DATA_DWORD &&
        data_type != SL_DATA_MULTI_SZ &&
        data_type != SL_DATA_SUM) {
        return E_INVALIDARG;
    }
    if (data_type == SL_DATA_DWORD && value_size != 4u) {
        return E_INVALIDARG;
    }
    if (value_size > SLC_MAX_VALUE_BYTES) {
        return SL_E_BUFFER_TOO_SMALL;
    }
    if (value_size > 0 && !value) {
        return E_POINTER;
    }

    idx = slc_find_policy(name);
    if (idx < 0) {
        for (i = 0; i < SLC_MAX_POLICIES; ++i) {
            if (!g_policies[i].in_use) {
                idx = (int32_t)i;
                break;
            }
        }
        if (idx < 0) {
            return SL_E_OUT_OF_MEMORY;
        }
        slc_zero(&g_policies[idx], (uint32_t)sizeof(SLC_POLICY_ENTRY));
        g_policies[idx].in_use = 1;
        if (!slc_copy_wstr(g_policies[idx].name, name, SLC_MAX_NAME_WCHARS)) {
            g_policies[idx].in_use = 0;
            return E_INVALIDARG;
        }
    }

    g_policies[idx].data_type = data_type;
    g_policies[idx].value_size = value_size;
    if (value_size > 0) {
        slc_copy(g_policies[idx].value, value, value_size);
    }
    return S_OK;
}

INTERNAL void slc_seed_dword_ascii(const char *ascii_name, uint32_t v) {
    WCHAR wname[SLC_MAX_NAME_WCHARS];
    uint8_t buf[4];
    slc_ascii_to_wstr(wname, ascii_name, SLC_MAX_NAME_WCHARS);
    slc_write_u32_le(buf, v);
    (void)slc_set_policy_internal(wname, SL_DATA_DWORD, buf, 4u);
}

INTERNAL void slc_seed_sz_ascii(const char *ascii_name, const char *ascii_val) {
    WCHAR wname[SLC_MAX_NAME_WCHARS];
    WCHAR wval[SLC_MAX_NAME_WCHARS];
    uint32_t len;
    slc_ascii_to_wstr(wname, ascii_name, SLC_MAX_NAME_WCHARS);
    slc_ascii_to_wstr(wval, ascii_val, SLC_MAX_NAME_WCHARS);
    len = (slc_wlen(wval, SLC_MAX_NAME_WCHARS) + 1u) * (uint32_t)sizeof(WCHAR);
    (void)slc_set_policy_internal(wname, SL_DATA_SZ, (const uint8_t *)wval, len);
}

INTERNAL void slc_seed_multi_sz_2(const char *ascii_name, const char *s1, const char *s2) {
    WCHAR wname[SLC_MAX_NAME_WCHARS];
    WCHAR wbuf[SLC_MAX_VALUE_BYTES / 2u];
    uint32_t pos = 0;
    uint32_t i;

    slc_zero(wbuf, (uint32_t)sizeof(wbuf));
    slc_ascii_to_wstr(wname, ascii_name, SLC_MAX_NAME_WCHARS);

    for (i = 0; s1[i] != '\0' && pos + 3u < (SLC_MAX_VALUE_BYTES / 2u); ++i) {
        wbuf[pos++] = (WCHAR)(uint8_t)s1[i];
    }
    wbuf[pos++] = 0;
    for (i = 0; s2[i] != '\0' && pos + 2u < (SLC_MAX_VALUE_BYTES / 2u); ++i) {
        wbuf[pos++] = (WCHAR)(uint8_t)s2[i];
    }
    wbuf[pos++] = 0;
    wbuf[pos++] = 0;

    (void)slc_set_policy_internal(
        wname, SL_DATA_MULTI_SZ, (const uint8_t *)wbuf, pos * (uint32_t)sizeof(WCHAR));
}

INTERNAL void slc_init_defaults(void) {
    if (g_initialized) {
        return;
    }
    g_initialized = 1;
    g_next_gen = SLC_HANDLE_MAGIC_GEN;
    g_fired_events = 0;
    g_scratch_used = 0;

    slc_zero(g_handles, (uint32_t)sizeof(g_handles));
    slc_zero(g_policies, (uint32_t)sizeof(g_policies));
    slc_zero(g_skus, (uint32_t)sizeof(g_skus));
    slc_zero(g_events, (uint32_t)sizeof(g_events));
    slc_zero(g_consumed, (uint32_t)sizeof(g_consumed));

    /* Honest default SKU: unlicensed, 0 grace time, SL_E_LICENSE_NOT_FOUND. */
    g_skus[0].in_use = 1;
    g_skus[0].app_id = k_windows_app_id;
    g_skus[0].status.SkuId = k_zero_guid;
    g_skus[0].status.eStatus = SL_LICENSING_STATUS_UNLICENSED;
    g_skus[0].status.dwGraceTime = 0u;
    g_skus[0].status.dwTotalGraceDays = 0u;
    g_skus[0].status.hrReason = SL_E_LICENSE_NOT_FOUND;
    g_skus[0].status.qwValidityExpiration = 0u;

    /* Default Software Licensing policies matching honest unlicensed state. */
    slc_seed_dword_ascii("Kernel-BrandingInfo", 0u);
    slc_seed_dword_ascii("Kernel-ProductInfo", 0u);
    slc_seed_dword_ascii("Licensing-Policy-Status", SL_LICENSING_STATUS_UNLICENSED);
    slc_seed_dword_ascii("Security-SPP-GenuineLocalStatus", SL_GEN_STATE_OFFLINE);
    slc_seed_dword_ascii("Security-SPP-ActionState", 0u);
    slc_seed_dword_ascii("Security-SPP-AllowGracePeriod", 0u);
    slc_seed_sz_ascii("Security-SPP-EditionID", "Core");
    slc_seed_sz_ascii("Security-SPP-ProductDescription", "Windows (Unlicensed)");
    slc_seed_multi_sz_2("Security-SPP-AllowedRightList", "Windows-Core", "Windows-Notification");
}

INTERNAL SLC_HANDLE_ENTRY *slc_resolve_handle(HSLC hSLC) {
    uint32_t slot;
    uint32_t gen;
    if (hSLC == 0) {
        return NULL;
    }
    slot = (hSLC & 0xFFFFu);
    gen = (hSLC >> 16);
    if (slot == 0 || slot > SLC_MAX_HANDLES || gen == 0) {
        return NULL;
    }
    slot -= 1u;
    if (!g_handles[slot].in_use || g_handles[slot].generation != gen) {
        return NULL;
    }
    return &g_handles[slot];
}

INTERNAL HRESULT slc_read_policy_internal(
    const WCHAR *pwszValueName,
    uint32_t *peDataType,
    uint32_t *pcbValue,
    uint8_t *pbValueBuf,
    uint32_t cbBufCap
) {
    int32_t idx;
    const SLC_POLICY_ENTRY *e;

    if (!pwszValueName || pwszValueName[0] == 0) {
        return E_INVALIDARG;
    }
    if (!pcbValue) {
        return E_POINTER;
    }
    idx = slc_find_policy(pwszValueName);
    if (idx < 0) {
        *pcbValue = 0;
        if (peDataType) {
            *peDataType = SL_DATA_NONE;
        }
        return SL_E_VALUE_NOT_FOUND;
    }
    e = &g_policies[idx];
    if (peDataType) {
        *peDataType = e->data_type;
    }
    *pcbValue = e->value_size;
    if (e->value_size == 0) {
        return S_OK;
    }
    if (!pbValueBuf || cbBufCap < e->value_size) {
        return HRESULT_ERROR_INSUFFICIENT_BUFFER;
    }
    slc_copy(pbValueBuf, e->value, e->value_size);
    return S_OK;
}

/* ---- Exported scratch allocator (zero-import JS/caller convenience) ---- */

WASM_EXPORT void slc_reset_state(void) {
    g_initialized = 0;
    slc_init_defaults();
}

WASM_EXPORT void slc_reset_scratch(void) {
    g_scratch_used = 0;
}

WASM_EXPORT uint32_t slc_get_scratch_capacity(void) {
    return SLC_SCRATCH_BYTES;
}

WASM_EXPORT uint8_t *slc_alloc_scratch(uint32_t size, uint32_t align) {
    uint32_t a = (align == 0) ? 4u : align;
    uint32_t rem;
    uint32_t offset;

    if (a & (a - 1u)) {
        return NULL;
    }
    offset = g_scratch_used;
    rem = offset & (a - 1u);
    if (rem != 0) {
        offset += (a - rem);
    }
    if (size > SLC_SCRATCH_BYTES || offset > SLC_SCRATCH_BYTES - size) {
        return NULL;
    }
    g_scratch_used = offset + size;
    slc_zero(&g_scratch[offset], size);
    return &g_scratch[offset];
}

/* ---- Exported core Software Licensing APIs (slpublic.h) ---- */

WASM_EXPORT HRESULT SLOpen(HSLC *phSLC) {
    uint32_t i;
    uint32_t gen;

    slc_init_defaults();
    if (!phSLC) {
        return E_POINTER;
    }
    *phSLC = 0;

    for (i = 0; i < SLC_MAX_HANDLES; ++i) {
        if (!g_handles[i].in_use) {
            gen = g_next_gen++;
            if (g_next_gen == 0 || g_next_gen > 0xFFFFu) {
                g_next_gen = SLC_HANDLE_MAGIC_GEN;
            }
            g_handles[i].in_use = 1;
            g_handles[i].generation = gen;
            g_handles[i].rights_consumed = 0;
            g_handles[i].queries = 0;
            *phSLC = (gen << 16) | (i + 1u);
            return S_OK;
        }
    }
    return SL_E_OUT_OF_MEMORY;
}

WASM_EXPORT HRESULT SLClose(HSLC hSLC) {
    SLC_HANDLE_ENTRY *h;
    uint32_t i;

    slc_init_defaults();
    h = slc_resolve_handle(hSLC);
    if (!h) {
        return E_HANDLE;
    }
    for (i = 0; i < SLC_MAX_EVENTS; ++i) {
        if (g_events[i].in_use && g_events[i].hslc == hSLC) {
            slc_zero(&g_events[i], (uint32_t)sizeof(SLC_EVENT_ENTRY));
        }
    }
    slc_zero(h, (uint32_t)sizeof(SLC_HANDLE_ENTRY));
    return S_OK;
}

WASM_EXPORT HRESULT SLGetWindowsInformation(
    const WCHAR *pwszValueName,
    uint32_t *peDataType,
    uint32_t *pcbValue,
    uint8_t *pbValueBuf,
    uint32_t cbBufCap
) {
    slc_init_defaults();
    return slc_read_policy_internal(pwszValueName, peDataType, pcbValue, pbValueBuf, cbBufCap);
}

WASM_EXPORT HRESULT SLGetWindowsInformationDWORD(
    const WCHAR *pwszValueName,
    uint32_t *pdwValue
) {
    int32_t idx;
    const SLC_POLICY_ENTRY *e;

    slc_init_defaults();
    if (!pwszValueName || pwszValueName[0] == 0) {
        return E_INVALIDARG;
    }
    if (!pdwValue) {
        return E_POINTER;
    }
    *pdwValue = 0;

    idx = slc_find_policy(pwszValueName);
    if (idx < 0) {
        return SL_E_VALUE_NOT_FOUND;
    }
    e = &g_policies[idx];
    if (e->data_type != SL_DATA_DWORD || e->value_size != 4u) {
        return SL_E_DATA_TYPE_MISMATCH;
    }
    *pdwValue = slc_read_u32_le(e->value);
    return S_OK;
}

WASM_EXPORT HRESULT SLGetPolicyInformation(
    HSLC hSLC,
    const WCHAR *pwszValueName,
    uint32_t *peDataType,
    uint32_t *pcbValue,
    uint8_t *pbValueBuf,
    uint32_t cbBufCap
) {
    SLC_HANDLE_ENTRY *h;

    slc_init_defaults();
    h = slc_resolve_handle(hSLC);
    if (!h) {
        return E_HANDLE;
    }
    h->queries++;
    return slc_read_policy_internal(pwszValueName, peDataType, pcbValue, pbValueBuf, cbBufCap);
}

WASM_EXPORT HRESULT SLGetPolicyInformationDWORD(
    HSLC hSLC,
    const WCHAR *pwszValueName,
    uint32_t *pdwValue
) {
    SLC_HANDLE_ENTRY *h;

    slc_init_defaults();
    h = slc_resolve_handle(hSLC);
    if (!h) {
        return E_HANDLE;
    }
    h->queries++;
    return SLGetWindowsInformationDWORD(pwszValueName, pdwValue);
}

WASM_EXPORT HRESULT SLSetPolicyInformation(
    HSLC hSLC,
    const WCHAR *pwszValueName,
    uint32_t eDataType,
    const uint8_t *pbValue,
    uint32_t cbValue
) {
    slc_init_defaults();
    if (!slc_resolve_handle(hSLC)) {
        return E_HANDLE;
    }
    return slc_set_policy_internal(pwszValueName, eDataType, pbValue, cbValue);
}

WASM_EXPORT HRESULT SLSetPolicyInformationDWORD(
    HSLC hSLC,
    const WCHAR *pwszValueName,
    uint32_t dwValue
) {
    uint8_t buf[4];
    slc_init_defaults();
    if (!slc_resolve_handle(hSLC)) {
        return E_HANDLE;
    }
    slc_write_u32_le(buf, dwValue);
    return slc_set_policy_internal(pwszValueName, SL_DATA_DWORD, buf, 4u);
}

WASM_EXPORT HRESULT SLDeletePolicyInformation(
    HSLC hSLC,
    const WCHAR *pwszValueName
) {
    int32_t idx;
    slc_init_defaults();
    if (!slc_resolve_handle(hSLC)) {
        return E_HANDLE;
    }
    if (!pwszValueName || pwszValueName[0] == 0) {
        return E_INVALIDARG;
    }
    idx = slc_find_policy(pwszValueName);
    if (idx < 0) {
        return SL_E_VALUE_NOT_FOUND;
    }
    slc_zero(&g_policies[idx], (uint32_t)sizeof(SLC_POLICY_ENTRY));
    return S_OK;
}

WASM_EXPORT HRESULT SLGetLicensingStatusInformation(
    HSLC hSLC,
    const SLID *pAppID,
    const SLID *pProductSkuId,
    const WCHAR *pwszRightName,
    uint32_t *pnStatusCount,
    SL_LICENSING_STATUS *pStatusBuf,
    uint32_t nMaxStatusCount
) {
    SLC_HANDLE_ENTRY *h;
    uint32_t matched = 0;
    uint32_t i;

    (void)pwszRightName;

    slc_init_defaults();
    h = slc_resolve_handle(hSLC);
    if (!h) {
        return E_HANDLE;
    }
    if (!pnStatusCount) {
        return E_POINTER;
    }
    *pnStatusCount = 0;
    h->queries++;

    for (i = 0; i < SLC_MAX_SKUS; ++i) {
        if (!g_skus[i].in_use) {
            continue;
        }
        if (pAppID && !slc_guid_is_zero_internal(pAppID) &&
            !slc_guid_equal_internal(&g_skus[i].app_id, pAppID)) {
            continue;
        }
        if (pProductSkuId && !slc_guid_is_zero_internal(pProductSkuId) &&
            !slc_guid_equal_internal(&g_skus[i].status.SkuId, pProductSkuId)) {
            continue;
        }
        if (pStatusBuf && matched < nMaxStatusCount) {
            pStatusBuf[matched] = g_skus[i].status;
        }
        matched++;
    }

    *pnStatusCount = matched;
    if (matched == 0) {
        return SL_E_LICENSE_NOT_FOUND;
    }
    if (!pStatusBuf || nMaxStatusCount < matched) {
        return HRESULT_ERROR_INSUFFICIENT_BUFFER;
    }
    return S_OK;
}

WASM_EXPORT HRESULT SLGetSLIDList(
    HSLC hSLC,
    uint32_t eQueryIdType,
    const SLID *pQueryId,
    uint32_t eReturnIdType,
    uint32_t *pnReturnIds,
    SLID *pReturnIds,
    uint32_t nMaxReturnIds
) {
    SLC_HANDLE_ENTRY *h;
    uint32_t matched = 0;
    uint32_t i;

    slc_init_defaults();
    h = slc_resolve_handle(hSLC);
    if (!h) {
        return E_HANDLE;
    }
    if (!pnReturnIds) {
        return E_POINTER;
    }
    if (eQueryIdType >= SL_ID_LAST || eReturnIdType >= SL_ID_LAST) {
        return E_INVALIDARG;
    }
    *pnReturnIds = 0;
    h->queries++;

    if (eReturnIdType != SL_ID_PRODUCT_SKU && eReturnIdType != SL_ID_APPLICATION) {
        return SL_E_LICENSE_NOT_FOUND;
    }

    for (i = 0; i < SLC_MAX_SKUS; ++i) {
        if (!g_skus[i].in_use) {
            continue;
        }
        if (pQueryId && !slc_guid_is_zero_internal(pQueryId)) {
            if (eQueryIdType == SL_ID_APPLICATION &&
                !slc_guid_equal_internal(&g_skus[i].app_id, pQueryId)) {
                continue;
            }
            if (eQueryIdType == SL_ID_PRODUCT_SKU &&
                !slc_guid_equal_internal(&g_skus[i].status.SkuId, pQueryId)) {
                continue;
            }
        }
        if (pReturnIds && matched < nMaxReturnIds) {
            if (eReturnIdType == SL_ID_APPLICATION) {
                pReturnIds[matched] = g_skus[i].app_id;
            } else {
                pReturnIds[matched] = g_skus[i].status.SkuId;
            }
        }
        matched++;
    }

    *pnReturnIds = matched;
    if (matched == 0) {
        return SL_E_LICENSE_NOT_FOUND;
    }
    if (!pReturnIds || nMaxReturnIds < matched) {
        return HRESULT_ERROR_INSUFFICIENT_BUFFER;
    }
    return S_OK;
}

WASM_EXPORT HRESULT SLIsGenuineLocal(
    const SLID *pAppId,
    uint32_t *pGenuineState,
    void *pUIOpts
) {
    uint32_t status = SL_GEN_STATE_OFFLINE;
    WCHAR wname[SLC_MAX_NAME_WCHARS];
    (void)pUIOpts;

    slc_init_defaults();
    if (!pAppId || !pGenuineState) {
        return E_INVALIDARG;
    }
    slc_ascii_to_wstr(wname, "Security-SPP-GenuineLocalStatus", SLC_MAX_NAME_WCHARS);
    if (SLGetWindowsInformationDWORD(wname, &status) != S_OK || status >= SL_GEN_STATE_LAST) {
        status = SL_GEN_STATE_OFFLINE;
    }
    *pGenuineState = status;
    return S_OK;
}

WASM_EXPORT HRESULT SLGetGenuineInformation(
    const SLID *pQueryId,
    const WCHAR *pwszValueName,
    uint32_t *peDataType,
    uint32_t *pcbValue,
    uint8_t *pbValueBuf,
    uint32_t cbBufCap
) {
    slc_init_defaults();
    if (!pQueryId || !pwszValueName || pwszValueName[0] == 0) {
        return E_INVALIDARG;
    }
    return slc_read_policy_internal(pwszValueName, peDataType, pcbValue, pbValueBuf, cbBufCap);
}

WASM_EXPORT HRESULT SLConsumeRight(
    HSLC hSLC,
    const SLID *pAppId,
    const SLID *pProductSkuId,
    const WCHAR *pwszRightName,
    void *pvReserved
) {
    SLC_HANDLE_ENTRY *h;
    uint32_t i;
    int32_t sku_idx = -1;
    uint32_t st;

    (void)pvReserved;

    slc_init_defaults();
    h = slc_resolve_handle(hSLC);
    if (!h) {
        return E_HANDLE;
    }
    if (!pAppId && !pProductSkuId && (!pwszRightName || pwszRightName[0] == 0)) {
        return E_INVALIDARG;
    }

    for (i = 0; i < SLC_MAX_SKUS; ++i) {
        if (!g_skus[i].in_use) {
            continue;
        }
        if (pAppId && !slc_guid_is_zero_internal(pAppId) &&
            !slc_guid_equal_internal(&g_skus[i].app_id, pAppId)) {
            continue;
        }
        if (pProductSkuId && !slc_guid_is_zero_internal(pProductSkuId) &&
            !slc_guid_equal_internal(&g_skus[i].status.SkuId, pProductSkuId)) {
            continue;
        }
        sku_idx = (int32_t)i;
        break;
    }

    if (sku_idx < 0) {
        return SL_E_LICENSE_NOT_FOUND;
    }
    st = g_skus[sku_idx].status.eStatus;
    if (st != SL_LICENSING_STATUS_LICENSED && st != SL_LICENSING_STATUS_IN_GRACE_PERIOD) {
        return SL_E_RIGHT_NOT_CONSUMED;
    }

    for (i = 0; i < SLC_MAX_CONSUMED; ++i) {
        if (!g_consumed[i].in_use) {
            g_consumed[i].in_use = 1;
            g_consumed[i].hslc = hSLC;
            g_consumed[i].app_id = g_skus[sku_idx].app_id;
            g_consumed[i].sku_id = g_skus[sku_idx].status.SkuId;
            if (pwszRightName && pwszRightName[0] != 0) {
                (void)slc_copy_wstr(g_consumed[i].right_name, pwszRightName, SLC_MAX_RIGHT_WCHARS);
            } else {
                g_consumed[i].right_name[0] = 0;
            }
            h->rights_consumed++;
            return S_OK;
        }
    }
    return SL_E_OUT_OF_MEMORY;
}

WASM_EXPORT HRESULT SLConsumeWindowsRight(uint32_t dwReserved) {
    uint32_t st;
    (void)dwReserved;
    slc_init_defaults();
    st = g_skus[0].status.eStatus;
    if (st == SL_LICENSING_STATUS_LICENSED || st == SL_LICENSING_STATUS_IN_GRACE_PERIOD) {
        return S_OK;
    }
    return SL_E_RIGHT_NOT_CONSUMED;
}

WASM_EXPORT HRESULT SLRegisterEvent(
    HSLC hSLC,
    const WCHAR *pwszEventId,
    const SLID *pApplicationId,
    uint32_t dwCallbackToken
) {
    uint32_t i;
    int32_t free_idx = -1;
    SLID app = k_zero_guid;

    slc_init_defaults();
    if (!slc_resolve_handle(hSLC)) {
        return E_HANDLE;
    }
    if (!pwszEventId || pwszEventId[0] == 0) {
        return E_INVALIDARG;
    }
    if (pApplicationId) {
        app = *pApplicationId;
    }

    for (i = 0; i < SLC_MAX_EVENTS; ++i) {
        if (g_events[i].in_use) {
            if (g_events[i].hslc == hSLC &&
                g_events[i].callback_token == dwCallbackToken &&
                slc_guid_equal_internal(&g_events[i].app_id, &app) &&
                slc_wcscmp_i(g_events[i].event_id, pwszEventId, SLC_MAX_NAME_WCHARS) == 0) {
                return SL_E_ALREADY_REGISTERED;
            }
        } else if (free_idx < 0) {
            free_idx = (int32_t)i;
        }
    }
    if (free_idx < 0) {
        return SL_E_OUT_OF_MEMORY;
    }
    g_events[free_idx].in_use = 1;
    g_events[free_idx].hslc = hSLC;
    g_events[free_idx].app_id = app;
    g_events[free_idx].callback_token = dwCallbackToken;
    if (!slc_copy_wstr(g_events[free_idx].event_id, pwszEventId, SLC_MAX_NAME_WCHARS)) {
        slc_zero(&g_events[free_idx], (uint32_t)sizeof(SLC_EVENT_ENTRY));
        return E_INVALIDARG;
    }
    return S_OK;
}

WASM_EXPORT HRESULT SLUnregisterEvent(
    HSLC hSLC,
    const WCHAR *pwszEventId,
    const SLID *pApplicationId,
    uint32_t dwCallbackToken
) {
    uint32_t i;
    SLID app = k_zero_guid;

    slc_init_defaults();
    if (!slc_resolve_handle(hSLC)) {
        return E_HANDLE;
    }
    if (!pwszEventId || pwszEventId[0] == 0) {
        return E_INVALIDARG;
    }
    if (pApplicationId) {
        app = *pApplicationId;
    }
    for (i = 0; i < SLC_MAX_EVENTS; ++i) {
        if (g_events[i].in_use &&
            g_events[i].hslc == hSLC &&
            g_events[i].callback_token == dwCallbackToken &&
            slc_guid_equal_internal(&g_events[i].app_id, &app) &&
            slc_wcscmp_i(g_events[i].event_id, pwszEventId, SLC_MAX_NAME_WCHARS) == 0) {
            slc_zero(&g_events[i], (uint32_t)sizeof(SLC_EVENT_ENTRY));
            return S_OK;
        }
    }
    return SL_E_NOT_REGISTERED;
}

WASM_EXPORT HRESULT SLFireEvent(
    HSLC hSLC,
    const WCHAR *pwszEventId,
    const SLID *pApplicationId
) {
    uint32_t i;
    uint32_t fired = 0;

    slc_init_defaults();
    if (!slc_resolve_handle(hSLC)) {
        return E_HANDLE;
    }
    if (!pwszEventId || pwszEventId[0] == 0) {
        return E_INVALIDARG;
    }
    for (i = 0; i < SLC_MAX_EVENTS; ++i) {
        if (!g_events[i].in_use) {
            continue;
        }
        if (slc_wcscmp_i(g_events[i].event_id, pwszEventId, SLC_MAX_NAME_WCHARS) != 0) {
            continue;
        }
        if (pApplicationId && !slc_guid_is_zero_internal(pApplicationId) &&
            !slc_guid_is_zero_internal(&g_events[i].app_id) &&
            !slc_guid_equal_internal(&g_events[i].app_id, pApplicationId)) {
            continue;
        }
        fired++;
    }
    g_fired_events += fired;
    return S_OK;
}

WASM_EXPORT HRESULT SLReArmWindows(void) {
    slc_init_defaults();
    return SL_E_NOT_SUPPORTED;
}

/* ---- State inspection and SKU configuration helpers ---- */

WASM_EXPORT HRESULT SLSetSkuStatus(
    const SLID *pAppId,
    const SLID *pSkuId,
    uint32_t eStatus,
    uint32_t dwGraceTime,
    uint32_t dwTotalGraceDays,
    HRESULT hrReason,
    uint64_t qwValidityExpiration
) {
    uint32_t i;
    int32_t idx = -1;
    SLID app = k_windows_app_id;
    SLID sku = k_zero_guid;

    slc_init_defaults();
    if (eStatus >= SL_LICENSING_STATUS_LAST) {
        return E_INVALIDARG;
    }
    if (pAppId) {
        app = *pAppId;
    }
    if (pSkuId) {
        sku = *pSkuId;
    }
    for (i = 0; i < SLC_MAX_SKUS; ++i) {
        if (g_skus[i].in_use &&
            slc_guid_equal_internal(&g_skus[i].app_id, &app) &&
            slc_guid_equal_internal(&g_skus[i].status.SkuId, &sku)) {
            idx = (int32_t)i;
            break;
        }
    }
    if (idx < 0) {
        for (i = 0; i < SLC_MAX_SKUS; ++i) {
            if (!g_skus[i].in_use) {
                idx = (int32_t)i;
                break;
            }
        }
        if (idx < 0) {
            return SL_E_OUT_OF_MEMORY;
        }
    }
    g_skus[idx].in_use = 1;
    g_skus[idx].app_id = app;
    g_skus[idx].status.SkuId = sku;
    g_skus[idx].status.eStatus = eStatus;
    g_skus[idx].status.dwGraceTime = dwGraceTime;
    g_skus[idx].status.dwTotalGraceDays = dwTotalGraceDays;
    g_skus[idx].status.hrReason = hrReason;
    g_skus[idx].status.qwValidityExpiration = qwValidityExpiration;
    return S_OK;
}

WASM_EXPORT uint32_t SLGetHandleCount(void) {
    uint32_t i, count = 0;
    slc_init_defaults();
    for (i = 0; i < SLC_MAX_HANDLES; ++i) {
        if (g_handles[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t SLGetPolicyCount(void) {
    uint32_t i, count = 0;
    slc_init_defaults();
    for (i = 0; i < SLC_MAX_POLICIES; ++i) {
        if (g_policies[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t SLGetSkuCount(void) {
    uint32_t i, count = 0;
    slc_init_defaults();
    for (i = 0; i < SLC_MAX_SKUS; ++i) {
        if (g_skus[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t SLGetEventCount(void) {
    uint32_t i, count = 0;
    slc_init_defaults();
    for (i = 0; i < SLC_MAX_EVENTS; ++i) {
        if (g_events[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t SLGetFiredEventCount(void) {
    slc_init_defaults();
    return g_fired_events;
}

/* ---- Error mapping and utility helpers ---- */

WASM_EXPORT HRESULT SLMapWin32ErrorToHResult(uint32_t win32Err) {
    if (win32Err == ERROR_SUCCESS) {
        return S_OK;
    }
    if ((int32_t)win32Err <= 0) {
        return (HRESULT)win32Err;
    }
    return (HRESULT)((win32Err & 0x0000FFFFu) | 0x80070000u);
}

WASM_EXPORT uint32_t SLGetErrorCategory(HRESULT hr) {
    uint32_t u = (uint32_t)hr;
    if ((u & 0x80000000u) == 0u) {
        return 0u; /* Success */
    }
    if ((u & 0xFFFF0000u) == 0x80070000u) {
        return 1u; /* Win32-wrapped HRESULT */
    }
    if ((u & 0xFFFFFF00u) == 0xC004F000u) {
        return 2u; /* Software Licensing core error (SL_E_*) */
    }
    if ((u & 0xFFFFFF00u) == 0xC004F200u) {
        return 3u; /* Software Licensing genuine error */
    }
    return 4u; /* Other failure */
}

WASM_EXPORT BOOL SLIsFailure(HRESULT hr) {
    return (hr < 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOL SLValidateDataType(uint32_t eDataType) {
    if (eDataType == SL_DATA_NONE ||
        eDataType == SL_DATA_SZ ||
        eDataType == SL_DATA_BINARY ||
        eDataType == SL_DATA_DWORD ||
        eDataType == SL_DATA_MULTI_SZ ||
        eDataType == SL_DATA_SUM) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT BOOL SLStringEqualsInsensitiveW(const WCHAR *a, const WCHAR *b) {
    return (slc_wcscmp_i(a, b, SLC_MAX_NAME_WCHARS) == 0) ? TRUE : FALSE;
}

WASM_EXPORT uint32_t SLCountMultiSzW(const WCHAR *pMultiSz, uint32_t cbBytes) {
    uint32_t total_chars;
    uint32_t i = 0;
    uint32_t count = 0;
    uint32_t in_str = 0;

    if (!pMultiSz || cbBytes < 2u) {
        return 0;
    }
    total_chars = cbBytes / 2u;
    while (i < total_chars) {
        if (pMultiSz[i] == 0) {
            if (!in_str) {
                break;
            }
            count++;
            in_str = 0;
        } else {
            in_str = 1;
        }
        i++;
    }
    if (in_str) {
        count++;
    }
    return count;
}

WASM_EXPORT BOOL SLGuidEqual(const SLID *a, const SLID *b) {
    return slc_guid_equal_internal(a, b);
}

WASM_EXPORT BOOL SLGuidIsZero(const SLID *a) {
    return slc_guid_is_zero_internal(a);
}

/* Uses BYTE (uint8_t) for JS-callable 8-bit parameter ABI safety. */
WASM_EXPORT void SLByteToHexUpper(BYTE b, uint8_t *out2) {
    static const char k_hex[] = "0123456789ABCDEF";
    if (!out2) {
        return;
    }
    out2[0] = (uint8_t)k_hex[(b >> 4) & 0x0Fu];
    out2[1] = (uint8_t)k_hex[b & 0x0Fu];
}
