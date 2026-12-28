/*
 * Standalone freestanding C -> WASM port of NT 5.1 Cluster Network Name
 * Resource DLL (netname.dll).
 *
 * 800th C -> WASM source milestone.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   base/cluster/resdll/netname/netname.h
 *   base/cluster/resdll/netname/netname.c
 *   base/cluster/resdll/netname/namechk.h
 *   base/cluster/resdll/netname/namechk.c
 *   base/cluster/resdll/netname/nameutil.h
 *   base/cluster/resdll/netname/nameutil.c
 *   base/cluster/resdll/netname/crypto.c
 *
 * Freestanding rules:
 *   - uint32_t exported parameters and return values only
 *   - static state buffers only (no heap, no large stack frames)
 *   - explicit byte loops only (no memcpy/memset struct copies)
 *   - 32-bit arithmetic only (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define NETNAME_EXPORT __attribute__((used, visibility("default")))
#else
#define NETNAME_EXPORT
#endif

/* --- Win32 / NT status codes used by netname.c, namechk.c, nameutil.c --- */
#define ERROR_SUCCESS                       0u
#define ERROR_ACCESS_DENIED                 5u
#define ERROR_INVALID_DATA                  13u
#define ERROR_OUTOFMEMORY                   14u
#define ERROR_INVALID_PARAMETER             87u
#define ERROR_DUP_NAME                      52u
#define ERROR_BUFFER_OVERFLOW               111u
#define ERROR_IO_PENDING                    997u
#define ERROR_INVALID_NETNAME               1214u
#define ERROR_TIMEOUT                       1460u
#define RPC_S_STRING_TOO_LONG               1729u
#define ERROR_NOT_FOUND                     1168u
#define ERROR_RESOURCE_NOT_FOUND            5007u
#define ERROR_RESOURCE_FAILED               5036u

/* NTSTATUS subset returned by CheckNbtName (namechk.c) */
#define STATUS_SUCCESS                      0x00000000u
#define STATUS_UNSUCCESSFUL                 0xC0000001u
#define STATUS_DUPLICATE_NAME               0xC00000BDu
#define STATUS_NOT_FOUND                    0xC0000225u

/* WinDNS error codes referenced in nameutil.c and netname.c */
#define DNS_ERROR_RCODE_NO_ERROR            0u
#define DNS_ERROR_RCODE_FORMAT_ERROR        9001u
#define DNS_ERROR_RCODE_SERVER_FAILURE      9002u
#define DNS_ERROR_RCODE_NAME_ERROR          9003u
#define DNS_ERROR_RCODE_NOT_IMPLEMENTED     9004u
#define DNS_ERROR_RCODE_REFUSED             9005u
#define DNS_ERROR_RCODE_YXDOMAIN            9006u

/* --- Cluster resource states (CLUSTER_RESOURCE_STATE, netname.h/netname.c) --- */
#define ClusterResourceStateUnknown         0xFFFFFFFFu
#define ClusterResourceInherited            0u
#define ClusterResourceInitializing         1u
#define ClusterResourceOnline               2u
#define ClusterResourceOffline              3u
#define ClusterResourceFailed               4u
#define ClusterResourceOnlinePending        129u
#define ClusterResourceOfflinePending       130u

/* --- Property defaults & limits (netname.h) --- */
#define PARAM_DEFAULT__REMAP                0u
#define PARAM_DEFAULT__REQUIRE_DNS          0u
#define PARAM_DEFAULT__REQUIRE_KERBEROS     0u
#define PARAM_DEFAULT__UPDATE_INTERVAL      (60u * 24u * 7u)        /* 10080 min: 1 week */
#define PARAM_MINIMUM__UPDATE_INTERVAL      60u                     /* 1 hour */
#define PARAM_MAXIMUM__UPDATE_INTERVAL      (60u * 24u * 7u * 365u) /* 525600 min: 1 year */

/* Worker check periods in seconds (netname.h) */
#define NETNAME_WORKER_NORMAL_CHECK_PERIOD  (60u * 60u * 24u)       /* 86400s: 24 hours */
#define NETNAME_WORKER_PROBLEM_CHECK_PERIOD (60u * 10u)             /* 600s: 10 minutes */
#define NETNAME_WORKER_PENDING_PERIOD       60u

/* --- NetBIOS / NBT constants (namechk.h, namechk.c) --- */
#define MAX_PATH_SIZE                       64u
#define NETBIOS_NAME_SIZE                   16u
#define NBT_MAXIMUM_BINDINGS                20u
#define NBT_NAME_TYPE_WORKSTATION           0x00u
#define NBT_NAME_TYPE_SERVER                0x20u

/* NBT NAME_BUFFER.name_flags low nibble (nb30.h / namechk.c switch) */
#define NBT_FLAG_MASK                       0x0Fu
#define NBT_REGISTERING                     0x00u
#define NBT_REGISTERED                      0x04u
#define NBT_DEREGISTERED                    0x05u
#define NBT_DUPLICATE                       0x06u
#define NBT_DUPLICATE_DEREG                 0x07u

/* LM Server transport flag (nameutil.c AddServerName) */
#define SVTI2_REMAP_PIPE_NAMES              0x0001u

/* CLRTL_NAME_STATUS (netname.c NetNameValidatePrivateResProperties) */
#define NetNameOK                           0u
#define NetNameTooLong                      1u
#define NetNameInvalidChars                 2u
#define NetNameInUse                        3u
#define NetNameDNSNonRFCChars               4u

/* Property IDs for get/set helpers */
#define NN_PROP_REMAP_PIPE_NAMES            1u
#define NN_PROP_REQUIRE_DNS                 2u
#define NN_PROP_REQUIRE_KERBEROS            3u
#define NN_PROP_UPDATE_INTERVAL             4u
#define NN_PROP_STATUS_NETBIOS              5u
#define NN_PROP_STATUS_DNS                  6u
#define NN_PROP_STATUS_KERBEROS             7u
#define NN_PROP_DELETE_CO_WHEN_OFFLINE      8u
#define NN_PROP_NAME_CHANGED_ONLINE         9u
#define NN_PROP_DO_KERBEROS_CHECK           10u
#define NN_PROP_CHECKPOINT                  11u
#define NN_PROP_WORKER_PERIOD               12u

/* Encrypted data envelope constants (crypto.c) */
#define SALT_SIZE                           16u
#define IV_SIZE                             8u
#define NETNAME_ENCRYPTED_DATA_VERSION      1u
#define NETNAME_ENC_HEADER_SIZE             (4u + IV_SIZE + SALT_SIZE) /* 28 bytes */

/* Static capacity bounds */
#define MAX_RESOURCES                       8u
#define MAX_DNS_LISTS                       8u
#define MAX_NBT_ENTRIES                     16u
#define MAX_DNS_NAME_LEN                    64u
#define MAX_ENC_BLOB_LEN                    96u

typedef struct {
    uint32_t valid;
    uint32_t last_a_status;
    uint32_t last_ptr_status;
    uint32_t update_test_timeout;
    uint32_t forward_zone_dynamic;
    uint32_t a_error_logged;
    uint32_t reverse_zone_dynamic;
    uint32_t ptr_error_logged;
    uint32_t registered_count;
} nn_dns_list_t;

typedef struct {
    uint8_t  name[NETBIOS_NAME_SIZE];
    uint32_t name_flags;
    uint32_t active;
} nn_nbt_entry_t;

typedef struct {
    uint32_t in_use;
    uint32_t state;
    uint32_t flags;
    uint32_t status_checkpoint;

    /* NETNAME_PARAMS (netname.h) */
    uint8_t  network_name[MAX_DNS_NAME_LEN];
    uint32_t network_name_len;
    uint32_t network_remap;
    uint32_t require_dns;
    uint32_t require_kerberos;
    uint32_t status_netbios;
    uint32_t status_dns;
    uint32_t status_kerberos;
    uint32_t update_interval;

    /* Lifecycle / conflict / DS tracking (netname.h) */
    uint32_t name_changed_while_online;
    uint32_t do_kerberos_check;
    uint32_t kerberos_status;
    uint32_t delete_co_when_offline;
    uint32_t srv_running;
    uint32_t name_handle_count;
    uint32_t non_rfc_warning;
    uint32_t last_name_status;
    uint32_t worker_period;

    /* Encrypted computer object password envelope (crypto.c) */
    uint8_t  enc_blob[MAX_ENC_BLOB_LEN];
    uint32_t enc_blob_len;

    /* NBT local name table (namechk.h tADAPTERSTATUS) */
    nn_nbt_entry_t nbt[MAX_NBT_ENTRIES];
    uint32_t nbt_count;

    /* DNS registration record sets (netname.h DNS_LISTS) */
    nn_dns_list_t dns[MAX_DNS_LISTS];
    uint32_t dns_count;
} nn_resource_t;

static nn_resource_t g_res[MAX_RESOURCES];
static uint32_t g_open_count = 0u;
static uint8_t g_io_buf[MAX_DNS_NAME_LEN];
static uint32_t g_io_len = 0u;
static uint8_t g_rev_buf[MAX_DNS_NAME_LEN];
static uint32_t g_rev_len = 0u;
static uint8_t g_nb_buf[NETBIOS_NAME_SIZE];
static uint32_t g_last_error = ERROR_SUCCESS;

/* --- Explicit byte loop helpers (no libc memcpy/memset) --- */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t to_upper_ascii(uint32_t c) {
    if (c >= 'a' && c <= 'z') {
        return c - ('a' - 'A');
    }
    return c;
}

static uint32_t is_alpha_ascii(uint32_t c) {
    return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
}

static uint32_t is_digit_ascii(uint32_t c) {
    return (c >= '0' && c <= '9');
}

static uint32_t names_equal_icase(const uint8_t *a, uint32_t alen,
                                  const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (to_upper_ascii(a[i]) != to_upper_ascii(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void reset_resource_slot(uint32_t idx) {
    uint32_t i;
    nn_resource_t *r = &g_res[idx];
    r->in_use = 0u;
    r->state = ClusterResourceStateUnknown;
    r->flags = 0u;
    r->status_checkpoint = 0u;
    zero_bytes(r->network_name, MAX_DNS_NAME_LEN);
    r->network_name_len = 0u;
    r->network_remap = PARAM_DEFAULT__REMAP;
    r->require_dns = PARAM_DEFAULT__REQUIRE_DNS;
    r->require_kerberos = PARAM_DEFAULT__REQUIRE_KERBEROS;
    r->status_netbios = ERROR_SUCCESS;
    r->status_dns = ERROR_SUCCESS;
    r->status_kerberos = ERROR_SUCCESS;
    r->update_interval = PARAM_DEFAULT__UPDATE_INTERVAL;
    r->name_changed_while_online = 0u;
    r->do_kerberos_check = 0u;
    r->kerberos_status = ERROR_SUCCESS;
    r->delete_co_when_offline = 0u;
    r->srv_running = 1u;
    r->name_handle_count = 0u;
    r->non_rfc_warning = 0u;
    r->last_name_status = NetNameOK;
    r->worker_period = NETNAME_WORKER_NORMAL_CHECK_PERIOD;
    zero_bytes(r->enc_blob, MAX_ENC_BLOB_LEN);
    r->enc_blob_len = 0u;
    r->nbt_count = 0u;
    for (i = 0u; i < MAX_NBT_ENTRIES; i++) {
        zero_bytes(r->nbt[i].name, NETBIOS_NAME_SIZE);
        r->nbt[i].name_flags = 0u;
        r->nbt[i].active = 0u;
    }
    r->dns_count = 0u;
    for (i = 0u; i < MAX_DNS_LISTS; i++) {
        r->dns[i].valid = 0u;
        r->dns[i].last_a_status = DNS_ERROR_RCODE_NO_ERROR;
        r->dns[i].last_ptr_status = DNS_ERROR_RCODE_NO_ERROR;
        r->dns[i].update_test_timeout = 0u;
        r->dns[i].forward_zone_dynamic = 1u;
        r->dns[i].a_error_logged = 0u;
        r->dns[i].reverse_zone_dynamic = 1u;
        r->dns[i].ptr_error_logged = 0u;
        r->dns[i].registered_count = 0u;
    }
}

static uint32_t valid_handle(uint32_t h) {
    if (h >= MAX_RESOURCES) {
        return 0u;
    }
    return g_res[h].in_use;
}

/*
 * Format ASCII host name as a 16-byte NetBIOS name:
 * uppercase, space-padded to 15 bytes, suffix type at byte 15 (namechk.c).
 */
static void format_netbios_name(uint8_t out[NETBIOS_NAME_SIZE],
                                const uint8_t *src, uint32_t len,
                                uint32_t suffix_type) {
    uint32_t i;
    uint32_t n = len;
    if (n > (NETBIOS_NAME_SIZE - 1u)) {
        n = NETBIOS_NAME_SIZE - 1u;
    }
    for (i = 0u; i < n; i++) {
        out[i] = (uint8_t)to_upper_ascii(src[i]);
    }
    for (; i < (NETBIOS_NAME_SIZE - 1u); i++) {
        out[i] = (uint8_t)' ';
    }
    out[NETBIOS_NAME_SIZE - 1u] = (uint8_t)(suffix_type & 0xFFu);
}

/*
 * Validate NetBIOS / DNS host label syntax following
 * NetNameValidatePrivateResProperties (netname.c) and ClRtlIsNetNameValid:
 *   - non-empty, length <= 15 for NetBIOS name
 *   - disallow all-numeric labels, leading/trailing '-', spaces, or control/illegal chars
 *   - low line '_' marks NetNameDNSNonRFCChars (accepted with warning)
 */
static uint32_t validate_name_syntax(const uint8_t *buf, uint32_t len,
                                     uint32_t *out_status) {
    uint32_t i;
    uint32_t all_digits = 1u;
    uint32_t has_underscore = 0u;

    if (len == 0u) {
        *out_status = NetNameInvalidChars;
        return 0u;
    }
    if (len > (NETBIOS_NAME_SIZE - 1u)) {
        *out_status = NetNameTooLong;
        return 0u;
    }
    if (buf[0] == (uint8_t)'-' || buf[len - 1u] == (uint8_t)'-') {
        *out_status = NetNameInvalidChars;
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint32_t c = buf[i];
        if (is_alpha_ascii(c)) {
            all_digits = 0u;
        } else if (is_digit_ascii(c)) {
            /* valid */
        } else if (c == (uint8_t)'-') {
            all_digits = 0u;
        } else if (c == (uint8_t)'_') {
            all_digits = 0u;
            has_underscore = 1u;
        } else {
            *out_status = NetNameInvalidChars;
            return 0u;
        }
    }
    if (all_digits) {
        *out_status = NetNameInvalidChars;
        return 0u;
    }
    if (has_underscore) {
        *out_status = NetNameDNSNonRFCChars;
        return 0u;
    }
    *out_status = NetNameOK;
    return 1u;
}

static uint32_t map_name_status_to_win32(uint32_t name_status) {
    switch (name_status) {
    case NetNameOK:
    case NetNameDNSNonRFCChars:
        return ERROR_SUCCESS;
    case NetNameTooLong:
        return RPC_S_STRING_TOO_LONG;
    case NetNameInUse:
        return ERROR_DUP_NAME;
    case NetNameInvalidChars:
    default:
        return ERROR_INVALID_NETNAME;
    }
}

static uint32_t name_in_use_by_other(uint32_t self, const uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (i == self || !g_res[i].in_use) {
            continue;
        }
        if (g_res[i].state == ClusterResourceOnline ||
            g_res[i].state == ClusterResourceOnlinePending) {
            if (names_equal_icase(g_res[i].network_name, g_res[i].network_name_len,
                                  buf, len)) {
                return 1u;
            }
        }
    }
    return 0u;
}

/*
 * CheckNbtName (namechk.c): scan local adapter status table for matching
 * 15-byte uppercased NetBIOS name + suffix type byte.
 */
static uint32_t check_nbt_name_internal(const nn_resource_t *r, uint32_t suffix_type) {
    uint8_t target[NETBIOS_NAME_SIZE];
    uint32_t i;
    uint32_t j;
    uint32_t status = STATUS_NOT_FOUND;

    if (r->nbt_count == 0u) {
        return STATUS_NOT_FOUND;
    }
    format_netbios_name(target, r->network_name, r->network_name_len, suffix_type);

    for (i = 0u; i < r->nbt_count; i++) {
        const nn_nbt_entry_t *e = &r->nbt[i];
        uint32_t match = 1u;
        if (!e->active) {
            continue;
        }
        if (e->name[NETBIOS_NAME_SIZE - 1u] != target[NETBIOS_NAME_SIZE - 1u]) {
            continue;
        }
        for (j = 0u; j < (NETBIOS_NAME_SIZE - 1u); j++) {
            if (e->name[j] != target[j]) {
                match = 0u;
                break;
            }
        }
        if (!match) {
            continue;
        }
        switch (e->name_flags & NBT_FLAG_MASK) {
        case NBT_REGISTERING:
        case NBT_REGISTERED:
            status = STATUS_SUCCESS;
            break;
        case NBT_DUPLICATE_DEREG:
        case NBT_DUPLICATE:
            status = STATUS_DUPLICATE_NAME;
            break;
        case NBT_DEREGISTERED:
            status = STATUS_NOT_FOUND;
            break;
        default:
            status = STATUS_UNSUCCESSFUL;
            break;
        }
    }
    return status;
}

static uint32_t ntstatus_to_dos_error(uint32_t st) {
    if (st == STATUS_SUCCESS) {
        return ERROR_SUCCESS;
    }
    if (st == STATUS_DUPLICATE_NAME) {
        return ERROR_DUP_NAME;
    }
    if (st == STATUS_NOT_FOUND) {
        return ERROR_NOT_FOUND;
    }
    return ERROR_RESOURCE_FAILED;
}

static uint32_t register_nbt_pair(nn_resource_t *r) {
    uint32_t idx = 0u;
    r->nbt_count = 0u;
    if (r->network_name_len == 0u) {
        return ERROR_INVALID_NETNAME;
    }
    format_netbios_name(r->nbt[idx].name, r->network_name, r->network_name_len,
                        NBT_NAME_TYPE_WORKSTATION);
    r->nbt[idx].name_flags = NBT_REGISTERED;
    r->nbt[idx].active = 1u;
    idx++;

    format_netbios_name(r->nbt[idx].name, r->network_name, r->network_name_len,
                        NBT_NAME_TYPE_SERVER);
    r->nbt[idx].name_flags = NBT_REGISTERED;
    r->nbt[idx].active = 1u;
    idx++;

    r->nbt_count = idx;
    r->name_handle_count = 1u;
    return ERROR_SUCCESS;
}

/* Simple deterministic FNV-1a style 32-bit mix for standalone crypto envelope */
static uint32_t hash_mix(uint32_t h, uint32_t b) {
    h ^= (b & 0xFFu);
    h = (h * 16777619u);
    return h;
}

static uint32_t write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24) & 0xFFu);
    return 4u;
}

static uint32_t read_u32_le(const uint8_t *src) {
    return ((uint32_t)src[0]) |
           ((uint32_t)src[1] << 8) |
           ((uint32_t)src[2] << 16) |
           ((uint32_t)src[3] << 24);
}

static uint32_t append_u8_dec(uint8_t *dst, uint32_t pos, uint32_t v) {
    uint8_t tmp[4];
    uint32_t n = 0u;
    uint32_t i;
    if (v == 0u) {
        dst[pos++] = (uint8_t)'0';
        return pos;
    }
    while (v > 0u && n < 4u) {
        tmp[n++] = (uint8_t)('0' + (v % 10u));
        v /= 10u;
    }
    for (i = 0u; i < n; i++) {
        dst[pos++] = tmp[n - 1u - i];
    }
    return pos;
}

static uint32_t append_str(uint8_t *dst, uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && pos < MAX_DNS_NAME_LEN) {
        dst[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

/* ==================== Exported WASM API ==================== */

NETNAME_EXPORT uint32_t nn_init(void) {
    uint32_t i;
    for (i = 0u; i < MAX_RESOURCES; i++) {
        reset_resource_slot(i);
    }
    g_open_count = 0u;
    zero_bytes(g_io_buf, MAX_DNS_NAME_LEN);
    g_io_len = 0u;
    zero_bytes(g_rev_buf, MAX_DNS_NAME_LEN);
    g_rev_len = 0u;
    zero_bytes(g_nb_buf, NETBIOS_NAME_SIZE);
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

NETNAME_EXPORT uint32_t nn_get_last_error(void) {
    return g_last_error;
}

NETNAME_EXPORT uint32_t nn_open_count(void) {
    return g_open_count;
}

/* Input staging buffer for host/password strings (no JS heap pointer math needed). */
NETNAME_EXPORT uint32_t nn_buf_clear(void) {
    zero_bytes(g_io_buf, MAX_DNS_NAME_LEN);
    g_io_len = 0u;
    return 0u;
}

NETNAME_EXPORT uint32_t nn_buf_push(uint32_t ch) {
    if (g_io_len >= MAX_DNS_NAME_LEN) {
        g_last_error = ERROR_BUFFER_OVERFLOW;
        return 0u;
    }
    g_io_buf[g_io_len++] = (uint8_t)(ch & 0xFFu);
    return g_io_len;
}

NETNAME_EXPORT uint32_t nn_buf_len(void) {
    return g_io_len;
}

NETNAME_EXPORT uint32_t nn_rev_len(void) {
    return g_rev_len;
}

NETNAME_EXPORT uint32_t nn_rev_byte(uint32_t idx) {
    if (idx >= g_rev_len) {
        return 0u;
    }
    return (uint32_t)g_rev_buf[idx];
}

NETNAME_EXPORT uint32_t nn_nbt_byte(uint32_t idx) {
    if (idx >= NETBIOS_NAME_SIZE) {
        return 0u;
    }
    return (uint32_t)g_nb_buf[idx];
}

/* NetNameOpen (netname.c): allocate and initialize a resource context block. */
NETNAME_EXPORT uint32_t nn_open(void) {
    uint32_t i;
    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (!g_res[i].in_use) {
            reset_resource_slot(i);
            g_res[i].in_use = 1u;
            g_res[i].state = ClusterResourceOffline;
            g_open_count++;
            g_last_error = ERROR_SUCCESS;
            return i;
        }
    }
    g_last_error = ERROR_OUTOFMEMORY;
    return 0xFFFFFFFFu;
}

/* NetNameClose (netname.c): release a resource context block. */
NETNAME_EXPORT uint32_t nn_close(uint32_t handle) {
    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    reset_resource_slot(handle);
    if (g_open_count > 0u) {
        g_open_count--;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

NETNAME_EXPORT uint32_t nn_get_state(uint32_t handle) {
    if (!valid_handle(handle)) {
        return ClusterResourceStateUnknown;
    }
    return g_res[handle].state;
}

/* Validate staged name buffer using NetNameValidatePrivateResProperties rules. */
NETNAME_EXPORT uint32_t nn_validate_name(uint32_t handle, uint32_t check_if_exists) {
    uint32_t name_status = NetNameOK;
    uint32_t ok;
    uint32_t win32;

    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    ok = validate_name_syntax(g_io_buf, g_io_len, &name_status);
    if (ok && check_if_exists && name_in_use_by_other(handle, g_io_buf, g_io_len)) {
        name_status = NetNameInUse;
    }
    g_res[handle].last_name_status = name_status;
    g_res[handle].non_rfc_warning = (name_status == NetNameDNSNonRFCChars) ? 1u : 0u;
    win32 = map_name_status_to_win32(name_status);
    g_last_error = win32;
    return win32;
}

/* Format staged name into 16-byte NetBIOS name buffer (accessible via nn_nbt_byte). */
NETNAME_EXPORT uint32_t nn_format_netbios(uint32_t suffix_type) {
    format_netbios_name(g_nb_buf, g_io_buf, g_io_len, suffix_type);
    return NETBIOS_NAME_SIZE;
}

/* Set resource NetworkName from staged buffer; tracks NameChangedWhileOnline. */
NETNAME_EXPORT uint32_t nn_set_name(uint32_t handle) {
    uint32_t win32;
    nn_resource_t *r;

    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    win32 = nn_validate_name(handle, 1u);
    if (win32 != ERROR_SUCCESS) {
        return win32;
    }
    r = &g_res[handle];
    if (r->state == ClusterResourceOnline || r->state == ClusterResourceOnlinePending) {
        if (!names_equal_icase(r->network_name, r->network_name_len, g_io_buf, g_io_len)) {
            r->name_changed_while_online = 1u;
        }
    }
    zero_bytes(r->network_name, MAX_DNS_NAME_LEN);
    copy_bytes(r->network_name, g_io_buf, g_io_len);
    r->network_name_len = g_io_len;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/*
 * Set resource private property (netname.h / netname.c):
 *   - RequireKerberos=1 implies RequireDNS=1
 *   - RequireKerberos 1 -> 0 sets DeleteCOWhenOffline=1
 *   - UpdateInterval bounded to [PARAM_MINIMUM__UPDATE_INTERVAL, PARAM_MAXIMUM__UPDATE_INTERVAL]
 */
NETNAME_EXPORT uint32_t nn_set_prop(uint32_t handle, uint32_t prop_id, uint32_t val) {
    nn_resource_t *r;
    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_res[handle];
    switch (prop_id) {
    case NN_PROP_REMAP_PIPE_NAMES:
        if (val > 1u) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
        r->network_remap = val;
        if (val) {
            r->flags |= SVTI2_REMAP_PIPE_NAMES;
        } else {
            r->flags &= ~SVTI2_REMAP_PIPE_NAMES;
        }
        break;
    case NN_PROP_REQUIRE_DNS:
        if (val > 1u) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
        if (val == 0u && r->require_kerberos) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
        r->require_dns = val;
        break;
    case NN_PROP_REQUIRE_KERBEROS:
        if (val > 1u) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
        if (r->require_kerberos == 1u && val == 0u) {
            r->delete_co_when_offline = 1u;
        }
        r->require_kerberos = val;
        if (val == 1u) {
            r->require_dns = 1u;
        }
        break;
    case NN_PROP_UPDATE_INTERVAL:
        if (val < PARAM_MINIMUM__UPDATE_INTERVAL || val > PARAM_MAXIMUM__UPDATE_INTERVAL) {
            g_last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
        }
        r->update_interval = val;
        break;
    default:
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

NETNAME_EXPORT uint32_t nn_get_prop(uint32_t handle, uint32_t prop_id) {
    const nn_resource_t *r;
    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0xFFFFFFFFu;
    }
    r = &g_res[handle];
    switch (prop_id) {
    case NN_PROP_REMAP_PIPE_NAMES:       return r->network_remap;
    case NN_PROP_REQUIRE_DNS:            return r->require_dns;
    case NN_PROP_REQUIRE_KERBEROS:       return r->require_kerberos;
    case NN_PROP_UPDATE_INTERVAL:        return r->update_interval;
    case NN_PROP_STATUS_NETBIOS:         return r->status_netbios;
    case NN_PROP_STATUS_DNS:             return r->status_dns;
    case NN_PROP_STATUS_KERBEROS:        return r->status_kerberos;
    case NN_PROP_DELETE_CO_WHEN_OFFLINE: return r->delete_co_when_offline;
    case NN_PROP_NAME_CHANGED_ONLINE:    return r->name_changed_while_online;
    case NN_PROP_DO_KERBEROS_CHECK:      return r->do_kerberos_check;
    case NN_PROP_CHECKPOINT:             return r->status_checkpoint;
    case NN_PROP_WORKER_PERIOD:          return r->worker_period;
    default:
        g_last_error = ERROR_INVALID_PARAMETER;
        return 0xFFFFFFFFu;
    }
}

NETNAME_EXPORT uint32_t nn_get_last_name_status(uint32_t handle) {
    if (!valid_handle(handle)) {
        return NetNameInvalidChars;
    }
    return g_res[handle].last_name_status;
}

NETNAME_EXPORT uint32_t nn_set_srv_running(uint32_t handle, uint32_t running) {
    if (!valid_handle(handle)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    g_res[handle].srv_running = running ? 1u : 0u;
    return ERROR_SUCCESS;
}

/*
 * BuildUnicodeReverseName (nameutil.c):
 * converts IPv4 address (a<<24 | b<<16 | c<<8 | d) into "d.c.b.a.in-addr.arpa".
 */
NETNAME_EXPORT uint32_t nn_build_reverse_name(uint32_t ipv4_be) {
    uint32_t a = (ipv4_be >> 24) & 0xFFu;
    uint32_t b = (ipv4_be >> 16) & 0xFFu;
    uint32_t c = (ipv4_be >> 8) & 0xFFu;
    uint32_t d = ipv4_be & 0xFFu;
    uint32_t pos = 0u;

    zero_bytes(g_rev_buf, MAX_DNS_NAME_LEN);
    pos = append_u8_dec(g_rev_buf, pos, d);
    g_rev_buf[pos++] = (uint8_t)'.';
    pos = append_u8_dec(g_rev_buf, pos, c);
    g_rev_buf[pos++] = (uint8_t)'.';
    pos = append_u8_dec(g_rev_buf, pos, b);
    g_rev_buf[pos++] = (uint8_t)'.';
    pos = append_u8_dec(g_rev_buf, pos, a);
    pos = append_str(g_rev_buf, pos, ".in-addr.arpa");
    g_rev_len = pos;
    return pos;
}

/* Add a DNS_LISTS entry (netname.h) and return its index. */
NETNAME_EXPORT uint32_t nn_dns_add_entry(uint32_t handle) {
    nn_resource_t *r;
    uint32_t idx;
    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0xFFFFFFFFu;
    }
    r = &g_res[handle];
    if (r->dns_count >= MAX_DNS_LISTS) {
        g_last_error = ERROR_OUTOFMEMORY;
        return 0xFFFFFFFFu;
    }
    idx = r->dns_count++;
    r->dns[idx].valid = 1u;
    r->dns[idx].last_a_status = DNS_ERROR_RCODE_NO_ERROR;
    r->dns[idx].last_ptr_status = DNS_ERROR_RCODE_NO_ERROR;
    r->dns[idx].update_test_timeout = 0u;
    r->dns[idx].forward_zone_dynamic = 1u;
    r->dns[idx].a_error_logged = 0u;
    r->dns[idx].reverse_zone_dynamic = 1u;
    r->dns[idx].ptr_error_logged = 0u;
    r->dns[idx].registered_count = 0u;
    g_last_error = ERROR_SUCCESS;
    return idx;
}

/*
 * RegisterDnsRecords state machine (nameutil.c):
 * processes DnsUpdateTest / registration result for a DNS_LISTS entry.
 */
NETNAME_EXPORT uint32_t nn_dns_register_result(uint32_t handle, uint32_t dns_idx,
                                               uint32_t dns_status) {
    nn_resource_t *r;
    nn_dns_list_t *dl;
    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_res[handle];
    if (dns_idx >= r->dns_count) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    dl = &r->dns[dns_idx];
    dl->update_test_timeout = 0u;

    if (dns_status == DNS_ERROR_RCODE_NOT_IMPLEMENTED) {
        dl->forward_zone_dynamic = 0u;
        dl->last_a_status = dns_status;
        r->worker_period = NETNAME_WORKER_NORMAL_CHECK_PERIOD;
    } else if (dns_status == DNS_ERROR_RCODE_REFUSED) {
        dl->last_a_status = dns_status;
        dl->a_error_logged = 1u;
        r->worker_period = NETNAME_WORKER_PROBLEM_CHECK_PERIOD;
    } else if (dns_status == ERROR_TIMEOUT) {
        dl->update_test_timeout = 1u;
        dl->a_error_logged = 1u;
        dl->last_a_status = ERROR_TIMEOUT;
        r->worker_period = NETNAME_WORKER_PROBLEM_CHECK_PERIOD;
    } else if (dns_status == DNS_ERROR_RCODE_YXDOMAIN ||
               dns_status == DNS_ERROR_RCODE_NO_ERROR) {
        dl->last_a_status = DNS_ERROR_RCODE_NO_ERROR;
        dl->forward_zone_dynamic = 1u;
        dl->registered_count++;
        r->worker_period = NETNAME_WORKER_NORMAL_CHECK_PERIOD;
    } else {
        dl->last_a_status = dns_status;
        dl->a_error_logged = 1u;
        r->worker_period = NETNAME_WORKER_PROBLEM_CHECK_PERIOD;
    }
    r->status_dns = dl->last_a_status;
    g_last_error = dl->last_a_status;
    return dl->last_a_status;
}

NETNAME_EXPORT uint32_t nn_dns_get_field(uint32_t handle, uint32_t dns_idx,
                                         uint32_t field_id) {
    const nn_resource_t *r;
    const nn_dns_list_t *dl;
    if (!valid_handle(handle) || dns_idx >= g_res[handle].dns_count) {
        return 0xFFFFFFFFu;
    }
    r = &g_res[handle];
    dl = &r->dns[dns_idx];
    switch (field_id) {
    case 0u: return dl->last_a_status;
    case 1u: return dl->update_test_timeout;
    case 2u: return dl->forward_zone_dynamic;
    case 3u: return dl->a_error_logged;
    case 4u: return dl->registered_count;
    default: return 0xFFFFFFFFu;
    }
}

/* Force an NBT entry's name_flags nibble to simulate conflict/deregistration. */
NETNAME_EXPORT uint32_t nn_nbt_set_flags(uint32_t handle, uint32_t suffix_type,
                                         uint32_t flags) {
    nn_resource_t *r;
    uint32_t i;
    if (!valid_handle(handle)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_res[handle];
    for (i = 0u; i < r->nbt_count; i++) {
        if (r->nbt[i].active &&
            r->nbt[i].name[NETBIOS_NAME_SIZE - 1u] == (uint8_t)(suffix_type & 0xFFu)) {
            r->nbt[i].name_flags = flags & NBT_FLAG_MASK;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NOT_FOUND;
}

/* NetNameCheckNbtName (namechk.c): checks 0x00 workstation then 0x20 server. */
NETNAME_EXPORT uint32_t nn_check_nbt(uint32_t handle) {
    nn_resource_t *r;
    uint32_t nt;
    if (!valid_handle(handle)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_res[handle];
    if (r->name_handle_count == 0u) {
        return ERROR_SUCCESS;
    }
    nt = check_nbt_name_internal(r, NBT_NAME_TYPE_WORKSTATION);
    if (nt != STATUS_SUCCESS) {
        return ntstatus_to_dos_error(nt);
    }
    nt = check_nbt_name_internal(r, NBT_NAME_TYPE_SERVER);
    if (nt != STATUS_SUCCESS && r->srv_running) {
        return ERROR_RESOURCE_FAILED;
    }
    return ERROR_SUCCESS;
}

/*
 * NetNameOnline (netname.c): transitions Offline -> OnlinePending -> Online
 * (or Failed if NetBIOS name missing/conflicted or required DNS/Kerberos fails).
 */
NETNAME_EXPORT uint32_t nn_online(uint32_t handle) {
    nn_resource_t *r;
    uint32_t st;
    uint32_t i;
    uint32_t dns_fail = 0u;

    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_res[handle];
    r->state = ClusterResourceOnlinePending;
    r->status_checkpoint++;
    r->worker_period = NETNAME_WORKER_PENDING_PERIOD;

    if (r->network_name_len == 0u) {
        r->state = ClusterResourceFailed;
        r->status_netbios = ERROR_INVALID_NETNAME;
        g_last_error = ERROR_INVALID_NETNAME;
        return ERROR_INVALID_NETNAME;
    }
    if (name_in_use_by_other(handle, r->network_name, r->network_name_len)) {
        r->state = ClusterResourceFailed;
        r->status_netbios = ERROR_DUP_NAME;
        g_last_error = ERROR_DUP_NAME;
        return ERROR_DUP_NAME;
    }

    st = register_nbt_pair(r);
    r->status_netbios = st;
    if (st != ERROR_SUCCESS) {
        r->state = ClusterResourceFailed;
        g_last_error = st;
        return st;
    }

    for (i = 0u; i < r->dns_count; i++) {
        if (r->dns[i].last_a_status != DNS_ERROR_RCODE_NO_ERROR &&
            r->dns[i].last_a_status != ERROR_TIMEOUT) {
            dns_fail = 1u;
        }
    }
    r->status_dns = dns_fail ? ERROR_RESOURCE_FAILED : DNS_ERROR_RCODE_NO_ERROR;
    if (r->require_dns && dns_fail) {
        r->state = ClusterResourceFailed;
        g_last_error = ERROR_RESOURCE_FAILED;
        return ERROR_RESOURCE_FAILED;
    }

    if (r->require_kerberos) {
        r->do_kerberos_check = 1u;
        r->kerberos_status = ERROR_SUCCESS;
        r->status_kerberos = ERROR_SUCCESS;
    } else {
        r->do_kerberos_check = 0u;
        r->status_kerberos = ERROR_SUCCESS;
    }

    r->state = ClusterResourceOnline;
    r->status_checkpoint++;
    r->worker_period = NETNAME_WORKER_NORMAL_CHECK_PERIOD;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* NetNameOffline (netname.c): deregister NBT names and clear online flags. */
NETNAME_EXPORT uint32_t nn_offline(uint32_t handle) {
    nn_resource_t *r;
    uint32_t i;
    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r = &g_res[handle];
    r->state = ClusterResourceOfflinePending;
    for (i = 0u; i < r->nbt_count; i++) {
        r->nbt[i].name_flags = NBT_DEREGISTERED;
        r->nbt[i].active = 0u;
    }
    r->nbt_count = 0u;
    r->name_handle_count = 0u;
    r->name_changed_while_online = 0u;
    r->delete_co_when_offline = 0u;
    r->do_kerberos_check = 0u;
    r->state = ClusterResourceOffline;
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* NetNameTerminate (netname.c): force offline immediately. */
NETNAME_EXPORT uint32_t nn_terminate(uint32_t handle) {
    if (!valid_handle(handle)) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (g_res[handle].state != ClusterResourceOffline &&
        g_res[handle].state != ClusterResourceOfflinePending) {
        return nn_offline(handle);
    }
    g_res[handle].state = ClusterResourceOffline;
    return ERROR_SUCCESS;
}

/*
 * NetNameLooksAlive (netname.c):
 *   1. NetNameCheckNbtName must succeed
 *   2. Scan DNS_LISTS: fail if (RequireDNS && dnsFailure)
 *      or (numFailures == NumberOfDnsLists && NameHandleCount == 0)
 */
NETNAME_EXPORT uint32_t nn_looks_alive(uint32_t handle) {
    nn_resource_t *r;
    uint32_t st;
    uint32_t i;
    uint32_t dns_failure = 0u;
    uint32_t num_failures = 0u;

    if (!valid_handle(handle)) {
        return 0u;
    }
    r = &g_res[handle];
    if (r->state != ClusterResourceOnline) {
        return 0u;
    }

    st = nn_check_nbt(handle);
    if (st != ERROR_SUCCESS) {
        r->status_netbios = st;
        return 0u;
    }

    for (i = 0u; i < r->dns_count; i++) {
        uint32_t ds = r->dns[i].last_a_status;
        if (ds != DNS_ERROR_RCODE_NO_ERROR && ds != ERROR_TIMEOUT) {
            dns_failure = 1u;
            num_failures++;
        }
    }

    if ((r->require_dns && dns_failure) ||
        (r->dns_count > 0u && num_failures == r->dns_count && r->name_handle_count == 0u)) {
        return 0u;
    }

    return 1u;
}

/* NetNameIsAlive (netname.c): delegates to NetNameLooksAlive. */
NETNAME_EXPORT uint32_t nn_is_alive(uint32_t handle) {
    return nn_looks_alive(handle);
}

/*
 * Pack staged password into NETNAME_ENCRYPTED_DATA envelope (crypto.c):
 *   [0..3]  Version = NETNAME_ENCRYPTED_DATA_VERSION (1)
 *   [4..11] IV (8 bytes)
 *   [12..27] Salt (16 bytes)
 *   [28..]  Stream-masked password bytes (deterministic standalone transform)
 */
NETNAME_EXPORT uint32_t nn_crypto_encrypt(uint32_t handle, uint32_t seed) {
    nn_resource_t *r;
    uint32_t i;
    uint32_t h;
    uint32_t total;

    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return ERROR_RESOURCE_NOT_FOUND;
    }
    total = NETNAME_ENC_HEADER_SIZE + g_io_len;
    if (g_io_len == 0u || total > MAX_ENC_BLOB_LEN) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }
    r = &g_res[handle];
    zero_bytes(r->enc_blob, MAX_ENC_BLOB_LEN);
    write_u32_le(&r->enc_blob[0], NETNAME_ENCRYPTED_DATA_VERSION);

    h = hash_mix(2166136261u, seed);
    for (i = 0u; i < IV_SIZE; i++) {
        h = hash_mix(h, i + seed);
        r->enc_blob[4u + i] = (uint8_t)(h & 0xFFu);
    }
    for (i = 0u; i < SALT_SIZE; i++) {
        h = hash_mix(h, i + 0x5Au + seed);
        r->enc_blob[12u + i] = (uint8_t)(h & 0xFFu);
    }
    h = 2166136261u;
    for (i = 0u; i < (IV_SIZE + SALT_SIZE); i++) {
        h = hash_mix(h, r->enc_blob[4u + i]);
    }
    for (i = 0u; i < g_io_len; i++) {
        h = hash_mix(h, i);
        r->enc_blob[NETNAME_ENC_HEADER_SIZE + i] = (uint8_t)(g_io_buf[i] ^ (h & 0xFFu));
    }
    r->enc_blob_len = total;
    g_last_error = ERROR_SUCCESS;
    return total;
}

/* Decrypt NETNAME_ENCRYPTED_DATA envelope back into staging buffer. */
NETNAME_EXPORT uint32_t nn_crypto_decrypt(uint32_t handle) {
    const nn_resource_t *r;
    uint32_t i;
    uint32_t h;
    uint32_t data_len;

    if (!valid_handle(handle)) {
        g_last_error = ERROR_RESOURCE_NOT_FOUND;
        return 0u;
    }
    r = &g_res[handle];
    if (r->enc_blob_len < NETNAME_ENC_HEADER_SIZE) {
        g_last_error = ERROR_INVALID_DATA;
        return 0u;
    }
    if (read_u32_le(&r->enc_blob[0]) != NETNAME_ENCRYPTED_DATA_VERSION) {
        g_last_error = ERROR_INVALID_DATA;
        return 0u;
    }
    data_len = r->enc_blob_len - NETNAME_ENC_HEADER_SIZE;
    h = 2166136261u;
    for (i = 0u; i < (IV_SIZE + SALT_SIZE); i++) {
        h = hash_mix(h, r->enc_blob[4u + i]);
    }
    zero_bytes(g_io_buf, MAX_DNS_NAME_LEN);
    for (i = 0u; i < data_len && i < MAX_DNS_NAME_LEN; i++) {
        h = hash_mix(h, i);
        g_io_buf[i] = (uint8_t)(r->enc_blob[NETNAME_ENC_HEADER_SIZE + i] ^ (h & 0xFFu));
    }
    g_io_len = data_len;
    g_last_error = ERROR_SUCCESS;
    return data_len;
}

NETNAME_EXPORT uint32_t nn_buf_byte(uint32_t idx) {
    if (idx >= g_io_len) {
        return 0u;
    }
    return (uint32_t)g_io_buf[idx];
}

NETNAME_EXPORT uint32_t nn_crypto_version(uint32_t handle) {
    if (!valid_handle(handle) || g_res[handle].enc_blob_len < 4u) {
        return 0u;
    }
    return read_u32_le(&g_res[handle].enc_blob[0]);
}
