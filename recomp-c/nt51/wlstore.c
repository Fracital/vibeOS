/*
 * Standalone freestanding C -> WASM port of NT 5.1 Wireless Policy Store
 * (wlstore.dll) subsystem.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/layer2svc/wlstore/api.c
 *   net/layer2svc/wlstore/policy-d.h
 *   net/layer2svc/wlstore/policy-d.c
 *   net/layer2svc/wlstore/policy-r.c
 *   net/layer2svc/wlstore/validate.c
 *   net/layer2svc/wlstore/precomp.h
 *   net/layer2svc/inc/wldefs.h
 *   net/layer2svc/inc/wlstructs.h
 *   net/inc/wzcsapi.h
 *
 * Freestanding rules:
 *   - uint32_t exported parameters only (no signext i8)
 *   - static state buffers (well within 64 KiB wasm stack)
 *   - explicit byte loops (no memcpy/memset imports)
 *   - no 64-bit multiplies (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define WLSTORE_EXPORT __attribute__((used, visibility("default")))
#else
#define WLSTORE_EXPORT
#endif

/* --- Store provider constants (net/layer2svc/inc/wlstructs.h) --- */
#define WIRELESS_REGISTRY_PROVIDER      0u
#define WIRELESS_DIRECTORY_PROVIDER     1u
#define WIRELESS_FILE_PROVIDER          2u
#define WIRELESS_WMI_PROVIDER           3u

#define WLSTORE_READWRITE               0x00000000u
#define WLSTORE_READONLY                0x00000001u

/* --- Network access and type constants (net/layer2svc/inc/wldefs.h) --- */
#define WIRELESS_ACCESS_NETWORK_ANY     1u
#define WIRELESS_ACCESS_NETWORK_AP      2u
#define WIRELESS_ACCESS_NETWORK_ADHOC   3u

#define WIRELESS_NETWORK_TYPE_ADHOC     1u
#define WIRELESS_NETWORK_TYPE_AP        2u

/* --- 802.1X supplicant modes (net/inc/wzcsapi.h, wldefs.h) --- */
#define SUPPLICANT_MODE_0               0u
#define SUPPLICANT_MODE_1               1u
#define SUPPLICANT_MODE_2               2u
#define SUPPLICANT_MODE_3               3u
#define MAX_SUPPLICANT_MODE             SUPPLICANT_MODE_3
#define EAPOL_DEFAULT_SUPPLICANT_MODE   SUPPLICANT_MODE_2

#define WIRELESS_8021X_MODE_DISABLE                         SUPPLICANT_MODE_0
#define WIRELESS_8021X_MODE_NO_TRANSMIT_EAPOLSTART_WIRED    SUPPLICANT_MODE_1
#define WIRELESS_8021X_MODE_NAS_TRANSMIT_EAPOLSTART_WIRED   SUPPLICANT_MODE_2
#define WIRELESS_8021X_MODE_TRANSMIT_EAPOLSTART_WIRED       SUPPLICANT_MODE_3

/* --- EAP types (net/layer2svc/eapol/service/eldefs.h, wldefs.h) --- */
#define WIRELESS_EAP_TYPE_MD5           4u
#define WIRELESS_EAP_TYPE_TLS           13u

/* --- Certificate types (net/inc/wzcsapi.h, wldefs.h) --- */
#define WIRELESS_CERT_TYPE_SMARTCARD    1u
#define WIRELESS_CERT_TYPE_MC_CERT      2u

/* --- Machine auth modes (net/inc/wzcsapi.h, wldefs.h) --- */
#define EAPOL_AUTH_MODE_0               0u
#define EAPOL_AUTH_MODE_1               1u
#define EAPOL_AUTH_MODE_2               2u
#define MAX_EAPOL_AUTH_MODE             EAPOL_AUTH_MODE_2
#define EAPOL_DEFAULT_AUTH_MODE         EAPOL_AUTH_MODE_1

/* --- Default 802.1X timers (net/layer2svc/inc/wldefs.h) --- */
#define WIRELESS_MAX_START_DEFAULT      3u
#define WIRELESS_START_PERIOD_DEFAULT   60u
#define WIRELESS_AUTH_PERIOD_DEFAULT    60u
#define WIRELESS_HELD_PERIOD_DEFAULT    60u

/* --- Blob version & directory constants (wldefs.h, policy-d.c, api.c) --- */
#define WL_BLOB_MAJOR_VERSION           1u
#define WL_BLOB_MINOR_VERSION           0u
#define WLSTORE_DATA_TYPE               0x100u
#define WLSTORE_LDAP_DEFAULT_PORT       389u
#define GUID_STRING_LEN_WITH_TERM       39u

/* --- Win32 / wlstore error codes (wldefs.h, api.c, policy-d.c) --- */
#define WL_ERROR_SUCCESS                0u
#define WL_ERROR_INVALID_HANDLE         6u
#define WL_ERROR_PS_NOT_PRESENT         10u
#define WL_ERROR_OUTOFMEMORY            14u
#define WL_ERROR_NOT_SUPPORTED          50u
#define WL_ERROR_INVALID_PARAMETER      87u
#define WL_ERROR_INSUFFICIENT_BUFFER    122u
#define WL_ERROR_ALREADY_EXISTS         183u
#define WL_ERROR_DS_NO_ATTR_OR_VALUE    8202u

/* --- Static table capacities --- */
#define WLSTORE_MAX_HANDLES             16u
#define WLSTORE_MAX_POLICIES            8u
#define WLSTORE_MAX_PS                  8u
#define WLSTORE_SSID_MAX_CHARS          32u
#define WLSTORE_MAX_EAP_DATA            64u
#define WLSTORE_MAX_DESC_CHARS          32u
#define WLSTORE_WIRE_BUF_SIZE           4096u
#define WLSTORE_IO_BUF_SIZE             512u

/* --- Polling interval bounds (seconds) --- */
#define WLSTORE_MIN_POLLING_INTERVAL    1u
#define WLSTORE_MAX_POLLING_INTERVAL    604800u /* 7 days */

/* --- Exact serialized PS fixed header size (policy-r.c) ---
 * 19 DWORD fields (76 bytes) + 32 WCHAR SSID (64 bytes) = 140 bytes.
 * Plus variable dwEAPDataLen bytes + dwDescriptionLen * 2 bytes.
 */
#define WLSTORE_PS_FIXED_WIRE_SIZE      140u
/* Policy blob header: WORD major + WORD minor + DWORD blob_len = 8 bytes. */
#define WLSTORE_POLICY_PREFIX_SIZE      8u
/* Policy blob body header: 5 DWORDs = 20 bytes. */
#define WLSTORE_POLICY_BODY_HDR_SIZE    20u

typedef struct {
    uint32_t in_use;
    uint32_t provider;
    uint32_t flags;
    uint32_t port;
} wl_store_handle_t;

typedef struct {
    uint32_t data1;
    uint16_t data2;
    uint16_t data3;
    uint8_t  data4[8];
} wl_guid_t;

/* Mirrors WIRELESS_PS_DATA (net/layer2svc/inc/wldefs.h) */
typedef struct {
    uint32_t ps_len;
    uint16_t ssid[WLSTORE_SSID_MAX_CHARS];
    uint32_t ssid_len;
    uint32_t id;
    uint32_t wep_enabled;
    uint32_t network_auth;
    uint32_t auto_key_provision;
    uint32_t network_type;
    uint32_t enable_8021x;
    uint32_t mode_8021x;
    uint32_t eap_type;
    uint32_t eap_data_len;
    uint8_t  eap_data[WLSTORE_MAX_EAP_DATA];
    uint32_t machine_auth;
    uint32_t machine_auth_type;
    uint32_t guest_auth;
    uint32_t max_start;
    uint32_t start_period;
    uint32_t auth_period;
    uint32_t held_period;
    uint32_t desc_len;
    uint16_t desc[WLSTORE_MAX_DESC_CHARS];
} wl_ps_data_t;

/* Mirrors WIRELESS_POLICY_DATA (net/layer2svc/inc/wldefs.h) */
typedef struct {
    uint32_t in_use;
    uint16_t major_version;
    uint16_t minor_version;
    wl_guid_t policy_id;
    uint32_t polling_interval;
    uint32_t disable_zero_conf;
    uint32_t network_to_access;
    uint32_t connect_to_non_pref;
    uint32_t num_ps;
    uint32_t num_ap_networks;
    uint32_t when_changed;
    uint32_t data_type;
    uint32_t flags;
    wl_ps_data_t ps[WLSTORE_MAX_PS];
} wl_policy_data_t;

typedef struct {
    uint32_t opens;
    uint32_t closes;
    uint32_t creates;
    uint32_t deletes;
    uint32_t enums;
    uint32_t ps_adds;
    uint32_t ps_removes;
    uint32_t serializes;
    uint32_t deserializes;
    uint32_t validation_errors;
} wl_stats_t;

/* Static module state (BSS, never on 64 KiB wasm stack) */
static wl_store_handle_t g_handles[WLSTORE_MAX_HANDLES];
static wl_policy_data_t  g_policies[WLSTORE_MAX_POLICIES];
static uint8_t           g_wire_buf[WLSTORE_WIRE_BUF_SIZE];
static uint8_t           g_io_buf[WLSTORE_IO_BUF_SIZE];
static wl_stats_t        g_stats;
static uint32_t          g_last_error;
static uint32_t          g_guid_seq;

/* --- Freestanding memory helpers (no libc memcpy/memset imports) --- */

static void zero_bytes(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void copy_bytes(void *dst, const void *src, uint32_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

static void write_u16_le(uint8_t *buf, uint16_t v) {
    buf[0] = (uint8_t)(v & 0xFFu);
    buf[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_u32_le(uint8_t *buf, uint32_t v) {
    buf[0] = (uint8_t)(v & 0xFFu);
    buf[1] = (uint8_t)((v >> 8) & 0xFFu);
    buf[2] = (uint8_t)((v >> 16) & 0xFFu);
    buf[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint16_t read_u16_le(const uint8_t *buf) {
    return (uint16_t)((uint32_t)buf[0] | ((uint32_t)buf[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *buf) {
    return (uint32_t)buf[0]
         | ((uint32_t)buf[1] << 8)
         | ((uint32_t)buf[2] << 16)
         | ((uint32_t)buf[3] << 24);
}

static uint32_t append_ascii(uint8_t *dst, uint32_t off, uint32_t cap, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && off < cap) {
        dst[off++] = (uint8_t)s[i++];
    }
    return off;
}

static uint32_t append_hex_u8(uint8_t *dst, uint32_t off, uint32_t cap, uint8_t v) {
    static const char hex[] = "0123456789abcdef";
    if (off + 2u <= cap) {
        dst[off++] = (uint8_t)hex[(v >> 4) & 0x0Fu];
        dst[off++] = (uint8_t)hex[v & 0x0Fu];
    }
    return off;
}

static uint32_t append_hex_u16(uint8_t *dst, uint32_t off, uint32_t cap, uint16_t v) {
    off = append_hex_u8(dst, off, cap, (uint8_t)((v >> 8) & 0xFFu));
    off = append_hex_u8(dst, off, cap, (uint8_t)(v & 0xFFu));
    return off;
}

static uint32_t append_hex_u32(uint8_t *dst, uint32_t off, uint32_t cap, uint32_t v) {
    off = append_hex_u16(dst, off, cap, (uint16_t)((v >> 16) & 0xFFFFu));
    off = append_hex_u16(dst, off, cap, (uint16_t)(v & 0xFFFFu));
    return off;
}

static void generate_guid(wl_guid_t *g) {
    uint32_t s = ++g_guid_seq;
    /* Deterministic pseudo-UUID v4 layout (RFC 4122 bits set). */
    g->data1 = 0x574C5350u ^ (s * 2654435761u);
    g->data2 = (uint16_t)(0x5100u ^ (s & 0xFFu));
    g->data3 = (uint16_t)(0x4000u | ((s >> 8) & 0x0FFFu));
    g->data4[0] = (uint8_t)(0x80u | (s & 0x3Fu));
    g->data4[1] = (uint8_t)((s >> 6) & 0xFFu);
    g->data4[2] = 0x4Eu; /* 'N' */
    g->data4[3] = 0x54u; /* 'T' */
    g->data4[4] = 0x35u; /* '5' */
    g->data4[5] = 0x31u; /* '1' */
    g->data4[6] = (uint8_t)((s >> 14) & 0xFFu);
    g->data4[7] = (uint8_t)(s & 0xFFu);
}

static uint32_t format_guid_ascii(const wl_guid_t *g, uint8_t *dst, uint32_t cap) {
    uint32_t off = 0u;
    uint32_t i;
    if (cap < GUID_STRING_LEN_WITH_TERM) {
        return 0u;
    }
    dst[off++] = (uint8_t)'{';
    off = append_hex_u32(dst, off, cap, g->data1);
    dst[off++] = (uint8_t)'-';
    off = append_hex_u16(dst, off, cap, g->data2);
    dst[off++] = (uint8_t)'-';
    off = append_hex_u16(dst, off, cap, g->data3);
    dst[off++] = (uint8_t)'-';
    off = append_hex_u8(dst, off, cap, g->data4[0]);
    off = append_hex_u8(dst, off, cap, g->data4[1]);
    dst[off++] = (uint8_t)'-';
    for (i = 2u; i < 8u; i++) {
        off = append_hex_u8(dst, off, cap, g->data4[i]);
    }
    dst[off++] = (uint8_t)'}';
    dst[off] = 0u;
    return off;
}

static uint32_t get_handle_slot(uint32_t handle, wl_store_handle_t **out) {
    uint32_t idx;
    if (handle == 0u || handle > WLSTORE_MAX_HANDLES) {
        return 0u;
    }
    idx = handle - 1u;
    if (!g_handles[idx].in_use) {
        return 0u;
    }
    *out = &g_handles[idx];
    return 1u;
}

static uint32_t get_policy_slot(uint32_t policy_id, wl_policy_data_t **out) {
    uint32_t idx;
    if (policy_id == 0u || policy_id > WLSTORE_MAX_POLICIES) {
        return 0u;
    }
    idx = policy_id - 1u;
    if (!g_policies[idx].in_use) {
        return 0u;
    }
    *out = &g_policies[idx];
    return 1u;
}

static uint32_t ps_wire_size(uint32_t eap_data_len, uint32_t desc_len) {
    return WLSTORE_PS_FIXED_WIRE_SIZE + eap_data_len + (desc_len * 2u);
}

static uint32_t ssid_equal_u16(const uint16_t *a, const uint16_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

/* --- Exported buffer accessors --- */

WLSTORE_EXPORT uint32_t wlstore_wire_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_wire_buf;
}

WLSTORE_EXPORT uint32_t wlstore_wire_buf_cap(void) {
    return WLSTORE_WIRE_BUF_SIZE;
}

WLSTORE_EXPORT uint32_t wlstore_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WLSTORE_EXPORT uint32_t wlstore_io_buf_cap(void) {
    return WLSTORE_IO_BUF_SIZE;
}

/* --- Lifecycle --- */

WLSTORE_EXPORT void wlstore_reset(void) {
    zero_bytes(g_handles, (uint32_t)sizeof(g_handles));
    zero_bytes(g_policies, (uint32_t)sizeof(g_policies));
    zero_bytes(g_wire_buf, (uint32_t)sizeof(g_wire_buf));
    zero_bytes(g_io_buf, (uint32_t)sizeof(g_io_buf));
    zero_bytes(&g_stats, (uint32_t)sizeof(g_stats));
    g_last_error = WL_ERROR_SUCCESS;
    g_guid_seq = 0u;
}

/* --- Validators (validate.c, wldefs.h, wzcsapi.h) --- */

WLSTORE_EXPORT uint32_t wlstore_validate_provider(uint32_t provider) {
    if (provider <= WIRELESS_WMI_PROVIDER) {
        return 1u;
    }
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_validate_network_type(uint32_t network_type) {
    if (network_type == WIRELESS_NETWORK_TYPE_ADHOC ||
        network_type == WIRELESS_NETWORK_TYPE_AP) {
        return 1u;
    }
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_validate_access_network(uint32_t access) {
    if (access == WIRELESS_ACCESS_NETWORK_ANY ||
        access == WIRELESS_ACCESS_NETWORK_AP ||
        access == WIRELESS_ACCESS_NETWORK_ADHOC) {
        return 1u;
    }
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_validate_8021x_mode(uint32_t mode) {
    if (mode <= MAX_SUPPLICANT_MODE) {
        return 1u;
    }
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_validate_eap_type(uint32_t eap_type) {
    if (eap_type == WIRELESS_EAP_TYPE_MD5 ||
        eap_type == WIRELESS_EAP_TYPE_TLS) {
        return 1u;
    }
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_validate_cert_type(uint32_t cert_type) {
    if (cert_type == WIRELESS_CERT_TYPE_SMARTCARD ||
        cert_type == WIRELESS_CERT_TYPE_MC_CERT) {
        return 1u;
    }
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_validate_mc_auth_type(uint32_t auth_type) {
    if (auth_type <= MAX_EAPOL_AUTH_MODE) {
        return 1u;
    }
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_validate_polling_interval(uint32_t seconds) {
    if (seconds >= WLSTORE_MIN_POLLING_INTERVAL &&
        seconds <= WLSTORE_MAX_POLLING_INTERVAL) {
        return 1u;
    }
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_validate_ps_entry(
    uint32_t network_type,
    uint32_t ssid_len,
    uint32_t wep_enabled,
    uint32_t net_auth,
    uint32_t auto_key,
    uint32_t enable_8021x,
    uint32_t mode_8021x,
    uint32_t eap_type,
    uint32_t mc_auth,
    uint32_t mc_auth_type,
    uint32_t guest_auth
) {
    if (!wlstore_validate_network_type(network_type)) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    if (ssid_len == 0u || ssid_len > WLSTORE_SSID_MAX_CHARS) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    if (wep_enabled > 1u || net_auth > 1u || auto_key > 1u ||
        enable_8021x > 1u || mc_auth > 1u || guest_auth > 1u) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    if (!wlstore_validate_8021x_mode(mode_8021x)) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    if (enable_8021x && !wlstore_validate_eap_type(eap_type)) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    if (mc_auth && !wlstore_validate_mc_auth_type(mc_auth_type)) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    g_last_error = WL_ERROR_SUCCESS;
    return WL_ERROR_SUCCESS;
}

/* --- Handle table (api.c: WirelessGPOOpenPolicyStore / WirelessClosePolicyStore) --- */

WLSTORE_EXPORT uint32_t wlstore_open(uint32_t provider, uint32_t flags, uint32_t port) {
    uint32_t i;
    if (!wlstore_validate_provider(provider)) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (flags > WLSTORE_READONLY) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0u; i < WLSTORE_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            g_handles[i].in_use = 1u;
            g_handles[i].provider = provider;
            g_handles[i].flags = flags;
            /* Default LDAP port 389 from api.c: DirGPOOpenPolicyStore */
            if (provider == WIRELESS_DIRECTORY_PROVIDER && port == 0u) {
                g_handles[i].port = WLSTORE_LDAP_DEFAULT_PORT;
            } else {
                g_handles[i].port = port;
            }
            g_stats.opens++;
            g_last_error = WL_ERROR_SUCCESS;
            return i + 1u;
        }
    }
    g_last_error = WL_ERROR_OUTOFMEMORY;
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_close(uint32_t handle) {
    wl_store_handle_t *h = 0;
    if (!get_handle_slot(handle, &h)) {
        g_last_error = WL_ERROR_INVALID_HANDLE;
        return WL_ERROR_INVALID_HANDLE;
    }
    zero_bytes(h, (uint32_t)sizeof(*h));
    g_stats.closes++;
    g_last_error = WL_ERROR_SUCCESS;
    return WL_ERROR_SUCCESS;
}

WLSTORE_EXPORT uint32_t wlstore_is_valid_handle(uint32_t handle) {
    wl_store_handle_t *h = 0;
    return get_handle_slot(handle, &h);
}

WLSTORE_EXPORT uint32_t wlstore_get_provider(uint32_t handle) {
    wl_store_handle_t *h = 0;
    if (!get_handle_slot(handle, &h)) {
        g_last_error = WL_ERROR_INVALID_HANDLE;
        return 0xFFFFFFFFu;
    }
    return h->provider;
}

WLSTORE_EXPORT uint32_t wlstore_get_flags(uint32_t handle) {
    wl_store_handle_t *h = 0;
    if (!get_handle_slot(handle, &h)) {
        g_last_error = WL_ERROR_INVALID_HANDLE;
        return 0xFFFFFFFFu;
    }
    return h->flags;
}

WLSTORE_EXPORT uint32_t wlstore_get_port(uint32_t handle) {
    wl_store_handle_t *h = 0;
    if (!get_handle_slot(handle, &h)) {
        g_last_error = WL_ERROR_INVALID_HANDLE;
        return 0u;
    }
    return h->port;
}

WLSTORE_EXPORT uint32_t wlstore_open_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < WLSTORE_MAX_HANDLES; i++) {
        if (g_handles[i].in_use) {
            n++;
        }
    }
    return n;
}

/* --- Policy CRUD (api.c, policy-d.c) --- */

WLSTORE_EXPORT uint32_t wlstore_create_policy(
    uint32_t handle,
    uint32_t polling_interval,
    uint32_t disable_zero_conf,
    uint32_t net_to_access,
    uint32_t connect_to_non_pref
) {
    wl_store_handle_t *h = 0;
    uint32_t i;
    if (!get_handle_slot(handle, &h)) {
        g_last_error = WL_ERROR_INVALID_HANDLE;
        return 0u;
    }
    /* api.c: WirelessCreatePolicyData supports DIRECTORY; WMI returns ERROR_NOT_SUPPORTED */
    if (h->provider != WIRELESS_DIRECTORY_PROVIDER) {
        g_last_error = (h->provider == WIRELESS_WMI_PROVIDER)
            ? WL_ERROR_NOT_SUPPORTED
            : WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (h->flags & WLSTORE_READONLY) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    if (!wlstore_validate_polling_interval(polling_interval) ||
        !wlstore_validate_access_network(net_to_access) ||
        disable_zero_conf > 1u || connect_to_non_pref > 1u) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0u; i < WLSTORE_MAX_POLICIES; i++) {
        if (!g_policies[i].in_use) {
            zero_bytes(&g_policies[i], (uint32_t)sizeof(wl_policy_data_t));
            g_policies[i].in_use = 1u;
            g_policies[i].major_version = WL_BLOB_MAJOR_VERSION;
            g_policies[i].minor_version = WL_BLOB_MINOR_VERSION;
            generate_guid(&g_policies[i].policy_id);
            g_policies[i].polling_interval = polling_interval;
            g_policies[i].disable_zero_conf = disable_zero_conf;
            g_policies[i].network_to_access = net_to_access;
            g_policies[i].connect_to_non_pref = connect_to_non_pref;
            g_policies[i].data_type = WLSTORE_DATA_TYPE;
            g_stats.creates++;
            g_last_error = WL_ERROR_SUCCESS;
            return i + 1u;
        }
    }
    g_last_error = WL_ERROR_OUTOFMEMORY;
    return 0u;
}

WLSTORE_EXPORT uint32_t wlstore_delete_policy(uint32_t handle, uint32_t policy_id) {
    wl_store_handle_t *h = 0;
    wl_policy_data_t *p = 0;
    if (!get_handle_slot(handle, &h)) {
        g_last_error = WL_ERROR_INVALID_HANDLE;
        return WL_ERROR_INVALID_HANDLE;
    }
    if (h->provider != WIRELESS_DIRECTORY_PROVIDER) {
        g_last_error = (h->provider == WIRELESS_WMI_PROVIDER)
            ? WL_ERROR_NOT_SUPPORTED
            : WL_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    if (h->flags & WLSTORE_READONLY) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    if (!get_policy_slot(policy_id, &p)) {
        g_last_error = WL_ERROR_DS_NO_ATTR_OR_VALUE;
        return WL_ERROR_DS_NO_ATTR_OR_VALUE;
    }
    zero_bytes(p, (uint32_t)sizeof(wl_policy_data_t));
    g_stats.deletes++;
    g_last_error = WL_ERROR_SUCCESS;
    return WL_ERROR_SUCCESS;
}

WLSTORE_EXPORT uint32_t wlstore_enum_policies(uint32_t handle) {
    wl_store_handle_t *h = 0;
    uint32_t i;
    uint32_t n = 0u;
    if (!get_handle_slot(handle, &h)) {
        g_last_error = WL_ERROR_INVALID_HANDLE;
        return 0u;
    }
    g_stats.enums++;
    if (h->provider == WIRELESS_REGISTRY_PROVIDER || h->provider == WIRELESS_FILE_PROVIDER) {
        g_last_error = WL_ERROR_SUCCESS;
        return 0u;
    }
    for (i = 0u; i < WLSTORE_MAX_POLICIES; i++) {
        if (g_policies[i].in_use) {
            n++;
        }
    }
    g_last_error = WL_ERROR_SUCCESS;
    return n;
}

WLSTORE_EXPORT uint32_t wlstore_set_policy_polling(
    uint32_t handle,
    uint32_t policy_id,
    uint32_t polling_interval,
    uint32_t when_changed
) {
    wl_store_handle_t *h = 0;
    wl_policy_data_t *p = 0;
    if (!get_handle_slot(handle, &h)) {
        g_last_error = WL_ERROR_INVALID_HANDLE;
        return WL_ERROR_INVALID_HANDLE;
    }
    if (h->provider != WIRELESS_DIRECTORY_PROVIDER || (h->flags & WLSTORE_READONLY)) {
        g_last_error = (h->provider == WIRELESS_WMI_PROVIDER)
            ? WL_ERROR_NOT_SUPPORTED
            : WL_ERROR_INVALID_PARAMETER;
        return g_last_error;
    }
    if (!get_policy_slot(policy_id, &p)) {
        g_last_error = WL_ERROR_DS_NO_ATTR_OR_VALUE;
        return WL_ERROR_DS_NO_ATTR_OR_VALUE;
    }
    if (!wlstore_validate_polling_interval(polling_interval)) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    p->polling_interval = polling_interval;
    p->when_changed = when_changed;
    g_last_error = WL_ERROR_SUCCESS;
    return WL_ERROR_SUCCESS;
}

/* --- Preferred Settings (PS) list management (api.c) ---
 * Mirrors WirelessAddPSToPolicy: AP networks are inserted at num_ap_networks
 * (before ad-hoc entries); ad-hoc entries are appended at num_ps.
 * Reads UTF-16LE SSID from g_io_buf (ssid_len characters = ssid_len * 2 bytes).
 */
WLSTORE_EXPORT uint32_t wlstore_add_ps_from_iobuf(
    uint32_t policy_id,
    uint32_t ssid_len,
    uint32_t network_type,
    uint32_t wep_enabled,
    uint32_t net_auth,
    uint32_t auto_key,
    uint32_t enable_8021x,
    uint32_t mode_8021x,
    uint32_t eap_type
) {
    wl_policy_data_t *p = 0;
    uint32_t err;
    uint32_t insert_idx;
    uint32_t i;
    wl_ps_data_t *entry;

    if (!get_policy_slot(policy_id, &p)) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    if (p->num_ps >= WLSTORE_MAX_PS) {
        g_last_error = WL_ERROR_OUTOFMEMORY;
        return WL_ERROR_OUTOFMEMORY;
    }
    err = wlstore_validate_ps_entry(
        network_type, ssid_len, wep_enabled, net_auth, auto_key,
        enable_8021x, mode_8021x, eap_type, 0u, EAPOL_DEFAULT_AUTH_MODE, 0u
    );
    if (err != WL_ERROR_SUCCESS) {
        return err;
    }
    if (network_type == WIRELESS_NETWORK_TYPE_ADHOC) {
        insert_idx = p->num_ps;
    } else {
        insert_idx = p->num_ap_networks;
        p->num_ap_networks++;
    }
    for (i = p->num_ps; i > insert_idx; i--) {
        copy_bytes(&p->ps[i], &p->ps[i - 1u], (uint32_t)sizeof(wl_ps_data_t));
        p->ps[i].id = i;
    }
    entry = &p->ps[insert_idx];
    zero_bytes(entry, (uint32_t)sizeof(wl_ps_data_t));
    for (i = 0u; i < ssid_len; i++) {
        entry->ssid[i] = read_u16_le(&g_io_buf[i * 2u]);
    }
    entry->ssid_len = ssid_len;
    entry->id = insert_idx;
    entry->wep_enabled = wep_enabled;
    entry->network_auth = net_auth;
    entry->auto_key_provision = auto_key;
    entry->network_type = network_type;
    entry->enable_8021x = enable_8021x;
    entry->mode_8021x = mode_8021x;
    entry->eap_type = eap_type;
    entry->max_start = WIRELESS_MAX_START_DEFAULT;
    entry->start_period = WIRELESS_START_PERIOD_DEFAULT;
    entry->auth_period = WIRELESS_AUTH_PERIOD_DEFAULT;
    entry->held_period = WIRELESS_HELD_PERIOD_DEFAULT;
    entry->ps_len = ps_wire_size(0u, 0u);
    p->num_ps++;
    g_stats.ps_adds++;
    g_last_error = WL_ERROR_SUCCESS;
    return WL_ERROR_SUCCESS;
}

/* Mirrors WirelessRemovePSFromPolicyId (api.c) */
WLSTORE_EXPORT uint32_t wlstore_remove_ps_by_id(uint32_t policy_id, uint32_t ps_id) {
    wl_policy_data_t *p = 0;
    uint32_t i;
    if (!get_policy_slot(policy_id, &p)) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return WL_ERROR_INVALID_PARAMETER;
    }
    if (ps_id >= p->num_ps) {
        g_last_error = WL_ERROR_PS_NOT_PRESENT;
        return WL_ERROR_PS_NOT_PRESENT;
    }
    if (p->ps[ps_id].network_type == WIRELESS_NETWORK_TYPE_AP && p->num_ap_networks > 0u) {
        p->num_ap_networks--;
    }
    for (i = ps_id; i + 1u < p->num_ps; i++) {
        copy_bytes(&p->ps[i], &p->ps[i + 1u], (uint32_t)sizeof(wl_ps_data_t));
        p->ps[i].id = i;
    }
    p->num_ps--;
    zero_bytes(&p->ps[p->num_ps], (uint32_t)sizeof(wl_ps_data_t));
    g_stats.ps_removes++;
    g_last_error = WL_ERROR_SUCCESS;
    return WL_ERROR_SUCCESS;
}

/* Mirrors WirelessPolicyPSId (api.c) using UTF-16LE SSID in g_io_buf */
WLSTORE_EXPORT uint32_t wlstore_find_ps_in_iobuf(uint32_t policy_id, uint32_t ssid_len) {
    wl_policy_data_t *p = 0;
    uint16_t query[WLSTORE_SSID_MAX_CHARS];
    uint32_t i;
    if (!get_policy_slot(policy_id, &p) || ssid_len == 0u || ssid_len > WLSTORE_SSID_MAX_CHARS) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < ssid_len; i++) {
        query[i] = read_u16_le(&g_io_buf[i * 2u]);
    }
    for (i = 0u; i < p->num_ps; i++) {
        if (p->ps[i].ssid_len == ssid_len &&
            ssid_equal_u16(p->ps[i].ssid, query, ssid_len)) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WLSTORE_EXPORT uint32_t wlstore_get_ps_count(uint32_t policy_id) {
    wl_policy_data_t *p = 0;
    if (!get_policy_slot(policy_id, &p)) {
        return 0u;
    }
    return p->num_ps;
}

WLSTORE_EXPORT uint32_t wlstore_get_ap_count(uint32_t policy_id) {
    wl_policy_data_t *p = 0;
    if (!get_policy_slot(policy_id, &p)) {
        return 0u;
    }
    return p->num_ap_networks;
}

WLSTORE_EXPORT uint32_t wlstore_get_ps_network_type(uint32_t policy_id, uint32_t ps_id) {
    wl_policy_data_t *p = 0;
    if (!get_policy_slot(policy_id, &p) || ps_id >= p->num_ps) {
        return 0u;
    }
    return p->ps[ps_id].network_type;
}

/* --- Serialization / Deserialization (policy-r.c) --- */

WLSTORE_EXPORT uint32_t wlstore_compute_ps_wire_size(uint32_t eap_data_len, uint32_t desc_len) {
    if (eap_data_len > WLSTORE_MAX_EAP_DATA || desc_len > WLSTORE_MAX_DESC_CHARS) {
        return 0u;
    }
    return ps_wire_size(eap_data_len, desc_len);
}

WLSTORE_EXPORT uint32_t wlstore_serialize_policy(uint32_t policy_id) {
    wl_policy_data_t *p = 0;
    uint32_t blob_len = WLSTORE_POLICY_BODY_HDR_SIZE;
    uint32_t total_len;
    uint32_t off = 0u;
    uint32_t i;
    uint32_t j;

    if (!get_policy_slot(policy_id, &p)) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0u; i < p->num_ps; i++) {
        blob_len += ps_wire_size(p->ps[i].eap_data_len, p->ps[i].desc_len);
    }
    total_len = WLSTORE_POLICY_PREFIX_SIZE + blob_len;
    if (total_len > WLSTORE_WIRE_BUF_SIZE) {
        g_last_error = WL_ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }

    /* Header (policy-r.c: MarshallWirelessPolicyBuffer) */
    write_u16_le(&g_wire_buf[off], p->major_version); off += 2u;
    write_u16_le(&g_wire_buf[off], p->minor_version); off += 2u;
    write_u32_le(&g_wire_buf[off], blob_len); off += 4u;

    write_u32_le(&g_wire_buf[off], p->polling_interval); off += 4u;
    write_u32_le(&g_wire_buf[off], p->disable_zero_conf); off += 4u;
    write_u32_le(&g_wire_buf[off], p->network_to_access); off += 4u;
    write_u32_le(&g_wire_buf[off], p->connect_to_non_pref); off += 4u;
    write_u32_le(&g_wire_buf[off], p->num_ps); off += 4u;

    for (i = 0u; i < p->num_ps; i++) {
        const wl_ps_data_t *e = &p->ps[i];
        uint32_t psz = ps_wire_size(e->eap_data_len, e->desc_len);
        write_u32_le(&g_wire_buf[off], psz); off += 4u;
        for (j = 0u; j < WLSTORE_SSID_MAX_CHARS; j++) {
            write_u16_le(&g_wire_buf[off], e->ssid[j]);
            off += 2u;
        }
        write_u32_le(&g_wire_buf[off], e->ssid_len); off += 4u;
        write_u32_le(&g_wire_buf[off], e->wep_enabled); off += 4u;
        write_u32_le(&g_wire_buf[off], e->id); off += 4u;
        write_u32_le(&g_wire_buf[off], e->network_auth); off += 4u;
        write_u32_le(&g_wire_buf[off], e->auto_key_provision); off += 4u;
        write_u32_le(&g_wire_buf[off], e->network_type); off += 4u;
        write_u32_le(&g_wire_buf[off], e->enable_8021x); off += 4u;
        write_u32_le(&g_wire_buf[off], e->mode_8021x); off += 4u;
        write_u32_le(&g_wire_buf[off], e->eap_type); off += 4u;
        write_u32_le(&g_wire_buf[off], e->eap_data_len); off += 4u;
        if (e->eap_data_len > 0u) {
            copy_bytes(&g_wire_buf[off], e->eap_data, e->eap_data_len);
            off += e->eap_data_len;
        }
        write_u32_le(&g_wire_buf[off], e->machine_auth); off += 4u;
        write_u32_le(&g_wire_buf[off], e->machine_auth_type); off += 4u;
        write_u32_le(&g_wire_buf[off], e->guest_auth); off += 4u;
        write_u32_le(&g_wire_buf[off], e->max_start); off += 4u;
        write_u32_le(&g_wire_buf[off], e->start_period); off += 4u;
        write_u32_le(&g_wire_buf[off], e->auth_period); off += 4u;
        write_u32_le(&g_wire_buf[off], e->held_period); off += 4u;
        write_u32_le(&g_wire_buf[off], e->desc_len); off += 4u;
        for (j = 0u; j < e->desc_len; j++) {
            write_u16_le(&g_wire_buf[off], e->desc[j]);
            off += 2u;
        }
    }

    g_stats.serializes++;
    g_last_error = WL_ERROR_SUCCESS;
    return off;
}

WLSTORE_EXPORT uint32_t wlstore_deserialize_policy(uint32_t handle, uint32_t len) {
    uint16_t major;
    uint16_t minor;
    uint32_t blob_len;
    uint32_t polling_interval;
    uint32_t disable_zc;
    uint32_t net_to_access;
    uint32_t connect_non_pref;
    uint32_t num_ps;
    uint32_t policy_id;
    wl_policy_data_t *p = 0;
    uint32_t off = 0u;
    uint32_t i;
    uint32_t j;

    if (len < (WLSTORE_POLICY_PREFIX_SIZE + WLSTORE_POLICY_BODY_HDR_SIZE) ||
        len > WLSTORE_WIRE_BUF_SIZE) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }

    major = read_u16_le(&g_wire_buf[off]); off += 2u;
    minor = read_u16_le(&g_wire_buf[off]); off += 2u;
    blob_len = read_u32_le(&g_wire_buf[off]); off += 4u;
    if (major != WL_BLOB_MAJOR_VERSION || minor != WL_BLOB_MINOR_VERSION ||
        (WLSTORE_POLICY_PREFIX_SIZE + blob_len) != len) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }

    polling_interval = read_u32_le(&g_wire_buf[off]); off += 4u;
    disable_zc = read_u32_le(&g_wire_buf[off]); off += 4u;
    net_to_access = read_u32_le(&g_wire_buf[off]); off += 4u;
    connect_non_pref = read_u32_le(&g_wire_buf[off]); off += 4u;
    num_ps = read_u32_le(&g_wire_buf[off]); off += 4u;
    if (num_ps > WLSTORE_MAX_PS) {
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }

    policy_id = wlstore_create_policy(
        handle, polling_interval, disable_zc, net_to_access, connect_non_pref
    );
    if (policy_id == 0u) {
        return 0u;
    }
    if (!get_policy_slot(policy_id, &p)) {
        return 0u;
    }

    for (i = 0u; i < num_ps; i++) {
        wl_ps_data_t *e = &p->ps[i];
        uint32_t psz;
        if (off + WLSTORE_PS_FIXED_WIRE_SIZE > len) {
            wlstore_delete_policy(handle, policy_id);
            g_stats.validation_errors++;
            g_last_error = WL_ERROR_INVALID_PARAMETER;
            return 0u;
        }
        psz = read_u32_le(&g_wire_buf[off]); off += 4u;
        for (j = 0u; j < WLSTORE_SSID_MAX_CHARS; j++) {
            e->ssid[j] = read_u16_le(&g_wire_buf[off]);
            off += 2u;
        }
        e->ssid_len = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->wep_enabled = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->id = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->network_auth = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->auto_key_provision = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->network_type = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->enable_8021x = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->mode_8021x = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->eap_type = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->eap_data_len = read_u32_le(&g_wire_buf[off]); off += 4u;
        if (e->eap_data_len > WLSTORE_MAX_EAP_DATA || off + e->eap_data_len + 32u > len) {
            wlstore_delete_policy(handle, policy_id);
            g_stats.validation_errors++;
            g_last_error = WL_ERROR_INVALID_PARAMETER;
            return 0u;
        }
        if (e->eap_data_len > 0u) {
            copy_bytes(e->eap_data, &g_wire_buf[off], e->eap_data_len);
            off += e->eap_data_len;
        }
        e->machine_auth = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->machine_auth_type = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->guest_auth = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->max_start = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->start_period = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->auth_period = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->held_period = read_u32_le(&g_wire_buf[off]); off += 4u;
        e->desc_len = read_u32_le(&g_wire_buf[off]); off += 4u;
        if (e->desc_len > WLSTORE_MAX_DESC_CHARS ||
            off + (e->desc_len * 2u) > len ||
            psz != ps_wire_size(e->eap_data_len, e->desc_len)) {
            wlstore_delete_policy(handle, policy_id);
            g_stats.validation_errors++;
            g_last_error = WL_ERROR_INVALID_PARAMETER;
            return 0u;
        }
        for (j = 0u; j < e->desc_len; j++) {
            e->desc[j] = read_u16_le(&g_wire_buf[off]);
            off += 2u;
        }
        e->ps_len = psz;
        if (e->network_type == WIRELESS_NETWORK_TYPE_AP) {
            p->num_ap_networks++;
        }
        p->num_ps++;
    }

    if (off != len) {
        wlstore_delete_policy(handle, policy_id);
        g_stats.validation_errors++;
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }

    g_stats.deserializes++;
    g_last_error = WL_ERROR_SUCCESS;
    return policy_id;
}

/* --- GUID, directory query, and polling helpers (policy-d.c, api.c) --- */

WLSTORE_EXPORT uint32_t wlstore_guid_format(uint32_t policy_id) {
    wl_policy_data_t *p = 0;
    if (!get_policy_slot(policy_id, &p)) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    return format_guid_ascii(&p->policy_id, g_io_buf, WLSTORE_IO_BUF_SIZE);
}

/* Mirrors GenerateAllPolicyQuery (policy-d.c) */
WLSTORE_EXPORT uint32_t wlstore_query_all_policies(void) {
    uint32_t off = append_ascii(
        g_io_buf, 0u, WLSTORE_IO_BUF_SIZE - 1u, "(objectclass=msieee80211-Policy)"
    );
    g_io_buf[off] = 0u;
    return off;
}

/* Mirrors GenerateSpecificPolicyQuery (policy-d.c) */
WLSTORE_EXPORT uint32_t wlstore_query_specific_policy(uint32_t policy_id) {
    wl_policy_data_t *p = 0;
    uint32_t off = 0u;
    uint32_t glen;
    if (!get_policy_slot(policy_id, &p)) {
        g_last_error = WL_ERROR_INVALID_PARAMETER;
        return 0u;
    }
    off = append_ascii(
        g_io_buf, off, WLSTORE_IO_BUF_SIZE - 1u,
        "(&(objectclass=msieee80211-Policy)(cn=msieee80211-Policy"
    );
    glen = format_guid_ascii(&p->policy_id, &g_io_buf[off], WLSTORE_IO_BUF_SIZE - off);
    if (glen == 0u) {
        return 0u;
    }
    off += glen;
    off = append_ascii(g_io_buf, off, WLSTORE_IO_BUF_SIZE - 1u, "))");
    g_io_buf[off] = 0u;
    return off;
}

/* Mirrors ComputeGPODirLocationName (api.c) */
WLSTORE_EXPORT uint32_t wlstore_compute_gpo_dn(uint32_t domain_len) {
    static const char prefix[] = "CN=Wireless, CN=Windows,CN=Microsoft,";
    uint32_t plen = 37u;
    uint32_t i;
    if (domain_len == 0u || plen + domain_len >= WLSTORE_IO_BUF_SIZE) {
        g_last_error = WL_ERROR_INSUFFICIENT_BUFFER;
        return 0u;
    }
    for (i = domain_len; i > 0u; i--) {
        g_io_buf[plen + i - 1u] = g_io_buf[i - 1u];
    }
    copy_bytes(g_io_buf, prefix, plen);
    g_io_buf[plen + domain_len] = 0u;
    g_last_error = WL_ERROR_SUCCESS;
    return plen + domain_len;
}

WLSTORE_EXPORT uint32_t wlstore_check_polling_due(
    uint32_t last_changed,
    uint32_t now,
    uint32_t polling_interval
) {
    if (!wlstore_validate_polling_interval(polling_interval)) {
        return 0u;
    }
    if ((uint32_t)(now - last_changed) >= polling_interval) {
        return 1u;
    }
    return 0u;
}

/* --- Stats, error, and constant accessors --- */

WLSTORE_EXPORT uint32_t wlstore_get_last_error(void) {
    return g_last_error;
}

WLSTORE_EXPORT uint32_t wlstore_get_stats(uint32_t which) {
    switch (which) {
    case 0u: return g_stats.opens;
    case 1u: return g_stats.closes;
    case 2u: return g_stats.creates;
    case 3u: return g_stats.deletes;
    case 4u: return g_stats.enums;
    case 5u: return g_stats.ps_adds;
    case 6u: return g_stats.ps_removes;
    case 7u: return g_stats.serializes;
    case 8u: return g_stats.deserializes;
    case 9u: return g_stats.validation_errors;
    default: return 0u;
    }
}

WLSTORE_EXPORT uint32_t wlstore_get_const(uint32_t which) {
    switch (which) {
    case 0u: return WIRELESS_REGISTRY_PROVIDER;
    case 1u: return WIRELESS_DIRECTORY_PROVIDER;
    case 2u: return WIRELESS_FILE_PROVIDER;
    case 3u: return WIRELESS_WMI_PROVIDER;
    case 4u: return WLSTORE_DATA_TYPE;
    case 5u: return WLSTORE_LDAP_DEFAULT_PORT;
    case 6u: return WL_BLOB_MAJOR_VERSION;
    case 7u: return WL_BLOB_MINOR_VERSION;
    case 8u: return WIRELESS_MAX_START_DEFAULT;
    case 9u: return WIRELESS_START_PERIOD_DEFAULT;
    default: return 0u;
    }
}
