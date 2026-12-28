/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster IP Address Utility
 * (clusiputil).
 *
 * Source references:
 *   base/cluster/utils/ipaddr/ipaddr.c   (OPERATION enum lines 36-40,
 *                                         wmain lines 42-218,
 *                                         guidName prefix L"\\DEVICE\\TCPIP_" line 75,
 *                                         CLI switch lines 84-101,
 *                                         arg count checks lines 103-114,
 *                                         MprConfigServerConnect / MprConfigGetGuidName
 *                                         / GetAdapterIndex lines 121-138,
 *                                         dotted-quad parsing into in_addr lines 140-158,
 *                                         OpAdd / OpDel / OpCycle lines 161-214)
 *   base/cluster/utils/ipaddr/sources    (TARGETNAME=ipaddr, UMENTRY=wmain,
 *                                         LINKLIBS iphlpapi.lib mprapi.lib)
 *   public/sdk/inc/iphlpapi.h            (GetAdapterIndex lines 429-432,
 *                                         AddIPAddress lines 436-442,
 *                                         DeleteIPAddress lines 446-448)
 *   public/sdk/inc/ipexport.h            (IPAddr line 23, IPMask line 24)
 *   public/sdk/inc/mprapi.h              (MAX_INTERFACE_NAME_LEN line 150,
 *                                         MprConfigServerConnect lines 1488-1491,
 *                                         MprConfigGetGuidName lines 1699-1703)
 *   public/sdk/inc/winsock2.h            (struct in_addr lines 327-345,
 *                                         INADDR_ANY line 375,
 *                                         INADDR_BROADCAST line 377,
 *                                         INADDR_NONE line 378)
 *   public/sdk/inc/winerror.h            (NO_ERROR line 88,
 *                                         ERROR_INVALID_FUNCTION line 98,
 *                                         ERROR_FILE_NOT_FOUND line 107,
 *                                         ERROR_GEN_FAILURE line 368,
 *                                         ERROR_NOT_SUPPORTED line 50,
 *                                         ERROR_INVALID_PARAMETER line 693,
 *                                         ERROR_BUFFER_OVERFLOW line 819,
 *                                         ERROR_INSUFFICIENT_BUFFER line 900,
 *                                         ERROR_ALREADY_EXISTS line 1332,
 *                                         ERROR_NO_MORE_ITEMS line 1674,
 *                                         ERROR_NOT_FOUND line 2902)
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* Operation codes from base/cluster/utils/ipaddr/ipaddr.c lines 36-40 */
#define CLUSIP_OP_INVALID               0u
#define CLUSIP_OP_ADD                   1u  /* OpAdd */
#define CLUSIP_OP_DEL                   2u  /* OpDel */
#define CLUSIP_OP_CYCLE                 3u  /* OpCycle */

/* Status codes from public/sdk/inc/winerror.h */
#define CLUSIP_NO_ERROR                 0u    /* NO_ERROR, line 88 */
#define CLUSIP_ERROR_INVALID_FUNCTION   1u    /* ERROR_INVALID_FUNCTION, line 98 */
#define CLUSIP_ERROR_FILE_NOT_FOUND     2u    /* ERROR_FILE_NOT_FOUND, line 107 */
#define CLUSIP_ERROR_GEN_FAILURE        31u   /* ERROR_GEN_FAILURE, line 368 */
#define CLUSIP_ERROR_NOT_SUPPORTED      50u   /* ERROR_NOT_SUPPORTED, line 432 */
#define CLUSIP_ERROR_INVALID_PARAMETER  87u   /* ERROR_INVALID_PARAMETER, line 693 */
#define CLUSIP_ERROR_BUFFER_OVERFLOW    111u  /* ERROR_BUFFER_OVERFLOW, line 819 */
#define CLUSIP_ERROR_INSUFFICIENT_BUF   122u  /* ERROR_INSUFFICIENT_BUFFER, line 900 */
#define CLUSIP_ERROR_ALREADY_EXISTS     183u  /* ERROR_ALREADY_EXISTS, line 1332 */
#define CLUSIP_ERROR_NO_MORE_ITEMS      259u  /* ERROR_NO_MORE_ITEMS, line 1674 */
#define CLUSIP_ERROR_NOT_FOUND          1168u /* ERROR_NOT_FOUND, line 2902 */

/* Special IPv4 addresses from public/sdk/inc/winsock2.h lines 375-378 */
#define CLUSIP_INADDR_ANY               0x00000000u /* INADDR_ANY */
#define CLUSIP_INADDR_BROADCAST         0xFFFFFFFFu /* INADDR_BROADCAST */
#define CLUSIP_INADDR_NONE              0xFFFFFFFFu /* INADDR_NONE */

/* Device prefix from base/cluster/utils/ipaddr/ipaddr.c line 75 */
#define CLUSIP_DEVICE_PREFIX            "\\DEVICE\\TCPIP_"
#define CLUSIP_DEVICE_PREFIX_LEN        14u
#define CLUSIP_GUID_NAME_CAP            64u   /* guidName[64], line 75 */
#define CLUSIP_MAX_INTERFACE_NAME_LEN   256u  /* mprapi.h line 150 */

/* Static capacities (no heap allocation in freestanding WASM) */
#define CLUSIP_MAX_ADAPTERS             8u
#define CLUSIP_MAX_NTES                 16u
#define CLUSIP_ADAPTER_NAME_CAP         64u
#define CLUSIP_ADAPTER_GUID_CAP         48u
#define CLUSIP_IN_BUF_CAP               512u
#define CLUSIP_OUT_BUF_CAP              4096u
#define CLUSIP_MAX_ARGV                 8u

/* IPAddr / IPMask from public/sdk/inc/ipexport.h lines 23-24 */
typedef uint32_t ip_addr_t;
typedef uint32_t ip_mask_t;

/* struct in_addr layout from public/sdk/inc/winsock2.h lines 327-332 */
typedef struct clusip_in_addr {
    union {
        struct {
            uint8_t s_b1;
            uint8_t s_b2;
            uint8_t s_b3;
            uint8_t s_b4;
        } s_un_b;
        struct {
            uint16_t s_w1;
            uint16_t s_w2;
        } s_un_w;
        uint32_t s_addr;
    } s_un;
} clusip_in_addr_t;

typedef struct clusip_adapter {
    uint8_t  in_use;
    uint32_t adapter_index;
    char     friendly_name[CLUSIP_ADAPTER_NAME_CAP];
    char     guid_name[CLUSIP_ADAPTER_GUID_CAP];
} clusip_adapter_t;

typedef struct clusip_nte_entry {
    uint8_t   in_use;
    uint32_t  nte_context;
    uint32_t  nte_instance;
    uint32_t  adapter_index;
    ip_addr_t ip_addr;
    ip_mask_t ip_mask;
} clusip_nte_entry_t;

static uint8_t            g_in_buf[CLUSIP_IN_BUF_CAP];
static char               g_out_buf[CLUSIP_OUT_BUF_CAP];
static uint32_t           g_out_len;

static clusip_adapter_t   g_adapters[CLUSIP_MAX_ADAPTERS];
static clusip_nte_entry_t g_ntes[CLUSIP_MAX_NTES];
static uint32_t           g_next_nte_context;
static uint32_t           g_next_nte_instance;
static uint32_t           g_last_nte_context;
static uint32_t           g_last_nte_instance;
static uint32_t           g_last_status;
static uint32_t           g_mpr_connected;
static uint8_t            g_initialized;

/* Static byte helpers to avoid implicit libc memcpy/memset emission */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t str_len_n(const char *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != '\0') {
        i++;
    }
    return i;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t str_copy_n(char *dst, uint32_t cap, const char *src, uint32_t max_src) {
    uint32_t i = 0u;
    if (cap == 0u) {
        return 0u;
    }
    while (i + 1u < cap && i < max_src && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
    return i;
}

static uint32_t str_eq_ci_n(const char *a, const char *b, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len) {
        uint8_t ca = ascii_lower((uint8_t)a[i]);
        uint8_t cb = ascii_lower((uint8_t)b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
        i++;
    }
    return 1u;
}

static void out_reset(void) {
    g_out_len = 0u;
    g_out_buf[0] = '\0';
}

static void out_char(char c) {
    if (g_out_len + 1u < CLUSIP_OUT_BUF_CAP) {
        g_out_buf[g_out_len] = c;
        g_out_len++;
        g_out_buf[g_out_len] = '\0';
    }
}

static void out_str(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        out_char(s[i]);
        i++;
    }
}

static void out_u32(uint32_t v) {
    char tmp[12];
    uint32_t n = 0u;
    if (v == 0u) {
        out_char('0');
        return;
    }
    while (v != 0u && n < 12u) {
        tmp[n] = (char)('0' + (v % 10u));
        v /= 10u;
        n++;
    }
    while (n > 0u) {
        n--;
        out_char(tmp[n]);
    }
}

/* Pack four octets in network byte order (s_b1 at lowest address on LE wasm32) */
static ip_addr_t pack_ipv4(uint8_t b1, uint8_t b2, uint8_t b3, uint8_t b4) {
    clusip_in_addr_t a;
    a.s_un.s_un_b.s_b1 = b1;
    a.s_un.s_un_b.s_b2 = b2;
    a.s_un.s_un_b.s_b3 = b3;
    a.s_un.s_un_b.s_b4 = b4;
    return a.s_un.s_addr;
}

static void out_ipv4(ip_addr_t addr) {
    out_u32(addr & 0xFFu);
    out_char('.');
    out_u32((addr >> 8) & 0xFFu);
    out_char('.');
    out_u32((addr >> 16) & 0xFFu);
    out_char('.');
    out_u32((addr >> 24) & 0xFFu);
}

static uint32_t parse_u32_span(const char *s, uint32_t len, uint32_t *out_val) {
    uint32_t i = 0u;
    uint32_t acc = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = (uint8_t)s[i];
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0u;
        }
        uint32_t d = (uint32_t)(c - (uint8_t)'0');
        if (acc > (0xFFFFFFFFu - d) / 10u) {
            return 0u;
        }
        acc = acc * 10u + d;
    }
    *out_val = acc;
    return 1u;
}

/* Parse dotted-quad string matching swscanf(argv[3], L"%u.%u.%u.%u", ...) in ipaddr.c:140-158 */
static uint32_t parse_ipv4_str(const char *s, uint32_t max_len, ip_addr_t *out_addr) {
    uint32_t octets[4];
    uint32_t pos = 0u;
    uint32_t part = 0u;
    uint32_t len = str_len_n(s, max_len);

    for (part = 0u; part < 4u; part++) {
        uint32_t acc = 0u;
        uint32_t digits = 0u;
        while (pos < len) {
            uint8_t c = (uint8_t)s[pos];
            if (c < (uint8_t)'0' || c > (uint8_t)'9') {
                break;
            }
            acc = acc * 10u + (uint32_t)(c - (uint8_t)'0');
            if (acc > 255u) {
                return 0u;
            }
            digits++;
            pos++;
        }
        if (digits == 0u) {
            return 0u;
        }
        octets[part] = acc;
        if (part < 3u) {
            if (pos >= len || s[pos] != '.') {
                return 0u;
            }
            pos++;
        }
    }
    if (pos != len) {
        return 0u;
    }
    *out_addr = pack_ipv4(
        (uint8_t)octets[0],
        (uint8_t)octets[1],
        (uint8_t)octets[2],
        (uint8_t)octets[3]
    );
    return 1u;
}

/* Convert network-order IPv4 address to host-order 32-bit integer for mask checks */
static uint32_t ntohl_u32(uint32_t n) {
    return ((n & 0x000000FFu) << 24) |
           ((n & 0x0000FF00u) << 8)  |
           ((n & 0x00FF0000u) >> 8)  |
           ((n & 0xFF000000u) >> 24);
}

static void init_adapter_slot(
    uint32_t slot,
    uint32_t index,
    const char *friendly,
    const char *guid
) {
    g_adapters[slot].in_use = 1u;
    g_adapters[slot].adapter_index = index;
    str_copy_n(g_adapters[slot].friendly_name, CLUSIP_ADAPTER_NAME_CAP, friendly, CLUSIP_ADAPTER_NAME_CAP - 1u);
    str_copy_n(g_adapters[slot].guid_name, CLUSIP_ADAPTER_GUID_CAP, guid, CLUSIP_ADAPTER_GUID_CAP - 1u);
}

WASM_EXPORT void clusiputil_reset(void) {
    uint32_t i;
    for (i = 0u; i < CLUSIP_MAX_ADAPTERS; i++) {
        zero_bytes((uint8_t *)&g_adapters[i], (uint32_t)sizeof(clusip_adapter_t));
    }
    for (i = 0u; i < CLUSIP_MAX_NTES; i++) {
        zero_bytes((uint8_t *)&g_ntes[i], (uint32_t)sizeof(clusip_nte_entry_t));
    }
    init_adapter_slot(0u, 1u, "Local Area Connection", "{11111111-2222-3333-4444-555555555501}");
    init_adapter_slot(1u, 2u, "Local Area Connection 2", "{11111111-2222-3333-4444-555555555502}");
    init_adapter_slot(2u, 3u, "Heartbeat", "{11111111-2222-3333-4444-555555555503}");
    g_next_nte_context = 100u;
    g_next_nte_instance = 1u;
    g_last_nte_context = 0u;
    g_last_nte_instance = 0u;
    g_last_status = CLUSIP_NO_ERROR;
    g_mpr_connected = 1u;
    g_initialized = 1u;
    out_reset();
}

static void ensure_init(void) {
    if (!g_initialized) {
        clusiputil_reset();
    }
}

WASM_EXPORT uint32_t clusiputil_get_input_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t clusiputil_get_input_cap(void) {
    return CLUSIP_IN_BUF_CAP;
}

WASM_EXPORT uint32_t clusiputil_get_output_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t clusiputil_get_output_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t clusiputil_get_last_status(void) {
    return g_last_status;
}

WASM_EXPORT uint32_t clusiputil_get_last_nte_context(void) {
    return g_last_nte_context;
}

WASM_EXPORT uint32_t clusiputil_get_last_nte_instance(void) {
    return g_last_nte_instance;
}

WASM_EXPORT uint32_t clusiputil_set_mpr_connected(uint32_t connected) {
    ensure_init();
    g_mpr_connected = connected ? 1u : 0u;
    return g_mpr_connected;
}

/* Pack four octets into network-order IPAddr (winsock2.h lines 327-332) */
WASM_EXPORT uint32_t clusiputil_pack_ipv4(uint8_t b1, uint8_t b2, uint8_t b3, uint8_t b4) {
    return pack_ipv4(b1, b2, b3, b4);
}

/* Returns 1 if mask is contiguous leading ones in host byte order, else 0 */
WASM_EXPORT uint32_t clusiputil_is_valid_mask(uint32_t ip_mask) {
    uint32_t h = ntohl_u32(ip_mask);
    uint32_t inv = ~h;
    if (h == 0u) {
        return 0u;
    }
    return ((inv & (inv + 1u)) == 0u) ? 1u : 0u;
}

/* Returns CIDR prefix length (1..32) for valid contiguous mask, or 0 if invalid */
WASM_EXPORT uint32_t clusiputil_mask_prefix_len(uint32_t ip_mask) {
    uint32_t h = ntohl_u32(ip_mask);
    uint32_t bits = 0u;
    if (!clusiputil_is_valid_mask(ip_mask)) {
        return 0u;
    }
    while ((h & 0x80000000u) != 0u) {
        bits++;
        h <<= 1;
    }
    return bits;
}

/* Parse CLI operation code per ipaddr.c lines 84-101 */
WASM_EXPORT uint32_t clusiputil_parse_op(uint8_t flag_char) {
    switch (flag_char) {
    case 'a':
    case 'A':
        return CLUSIP_OP_ADD;
    case 'd':
    case 'D':
        return CLUSIP_OP_DEL;
    case 'c':
    case 'C':
        return CLUSIP_OP_CYCLE;
    default:
        return CLUSIP_OP_INVALID;
    }
}

/* Find adapter by friendly name (case-insensitive) */
static int32_t find_adapter_by_name(const char *name) {
    uint32_t i;
    for (i = 0u; i < CLUSIP_MAX_ADAPTERS; i++) {
        if (g_adapters[i].in_use &&
            str_eq_ci_n(g_adapters[i].friendly_name, name, CLUSIP_ADAPTER_NAME_CAP)) {
            return (int32_t)i;
        }
    }
    return -1;
}

static int32_t find_adapter_by_index(uint32_t adapter_index) {
    uint32_t i;
    for (i = 0u; i < CLUSIP_MAX_ADAPTERS; i++) {
        if (g_adapters[i].in_use && g_adapters[i].adapter_index == adapter_index) {
            return (int32_t)i;
        }
    }
    return -1;
}

/*
 * Build "\DEVICE\TCPIP_<GUID>" matching ipaddr.c:75 and ipaddr.c:127.
 * Note: ipaddr.c:127 passes sizeof(guidName) instead of the remaining bytes
 * after guidName[14]; this port clamps to the remaining buffer space.
 */
static uint32_t build_device_guid_name(const char *guid, char *out_buf, uint32_t cap) {
    const char *prefix = CLUSIP_DEVICE_PREFIX;
    uint32_t i;
    uint32_t n;
    if (cap <= CLUSIP_DEVICE_PREFIX_LEN) {
        return CLUSIP_ERROR_INSUFFICIENT_BUF;
    }
    for (i = 0u; i < CLUSIP_DEVICE_PREFIX_LEN; i++) {
        out_buf[i] = prefix[i];
    }
    n = str_copy_n(out_buf + CLUSIP_DEVICE_PREFIX_LEN, cap - CLUSIP_DEVICE_PREFIX_LEN,
                   guid, CLUSIP_ADAPTER_GUID_CAP - 1u);
    if (n == 0u) {
        return CLUSIP_ERROR_INVALID_PARAMETER;
    }
    return CLUSIP_NO_ERROR;
}

/* Model of MprConfigGetGuidName + GetAdapterIndex from ipaddr.c:127-138 */
WASM_EXPORT uint32_t clusiputil_lookup_adapter(uint32_t name_len) {
    char name[CLUSIP_ADAPTER_NAME_CAP];
    int32_t slot;
    ensure_init();
    out_reset();
    if (!g_mpr_connected) {
        g_last_status = CLUSIP_ERROR_GEN_FAILURE;
        return g_last_status;
    }
    if (name_len == 0u || name_len >= CLUSIP_IN_BUF_CAP) {
        g_last_status = CLUSIP_ERROR_INVALID_PARAMETER;
        return g_last_status;
    }
    str_copy_n(name, CLUSIP_ADAPTER_NAME_CAP, (const char *)g_in_buf, name_len);
    slot = find_adapter_by_name(name);
    if (slot < 0) {
        g_last_status = CLUSIP_ERROR_NOT_FOUND;
        return g_last_status;
    }
    {
        char dev_name[CLUSIP_GUID_NAME_CAP];
        uint32_t st = build_device_guid_name(g_adapters[slot].guid_name, dev_name, CLUSIP_GUID_NAME_CAP);
        if (st != CLUSIP_NO_ERROR) {
            g_last_status = st;
            return st;
        }
        out_str(dev_name);
    }
    g_last_status = CLUSIP_NO_ERROR;
    return g_adapters[slot].adapter_index;
}

/* Model of AddIPAddress (iphlpapi.h lines 436-442) */
WASM_EXPORT uint32_t clusiputil_add_ip(uint32_t adapter_index, uint32_t ip_addr, uint32_t ip_mask) {
    uint32_t i;
    int32_t free_slot = -1;
    ensure_init();

    if (find_adapter_by_index(adapter_index) < 0) {
        g_last_status = CLUSIP_ERROR_NOT_FOUND;
        return g_last_status;
    }
    if (ip_addr == CLUSIP_INADDR_ANY || ip_addr == CLUSIP_INADDR_BROADCAST) {
        g_last_status = CLUSIP_ERROR_INVALID_PARAMETER;
        return g_last_status;
    }
    if (!clusiputil_is_valid_mask(ip_mask)) {
        g_last_status = CLUSIP_ERROR_INVALID_PARAMETER;
        return g_last_status;
    }

    for (i = 0u; i < CLUSIP_MAX_NTES; i++) {
        if (g_ntes[i].in_use) {
            if (g_ntes[i].adapter_index == adapter_index && g_ntes[i].ip_addr == ip_addr) {
                g_last_status = CLUSIP_ERROR_ALREADY_EXISTS;
                return g_last_status;
            }
        } else if (free_slot < 0) {
            free_slot = (int32_t)i;
        }
    }

    if (free_slot < 0) {
        g_last_status = CLUSIP_ERROR_GEN_FAILURE;
        return g_last_status;
    }

    g_ntes[free_slot].in_use = 1u;
    g_ntes[free_slot].nte_context = g_next_nte_context++;
    g_ntes[free_slot].nte_instance = g_next_nte_instance++;
    g_ntes[free_slot].adapter_index = adapter_index;
    g_ntes[free_slot].ip_addr = ip_addr;
    g_ntes[free_slot].ip_mask = ip_mask;

    g_last_nte_context = g_ntes[free_slot].nte_context;
    g_last_nte_instance = g_ntes[free_slot].nte_instance;
    g_last_status = CLUSIP_NO_ERROR;
    return CLUSIP_NO_ERROR;
}

/* Model of DeleteIPAddress (iphlpapi.h lines 446-448) */
WASM_EXPORT uint32_t clusiputil_delete_ip(uint32_t nte_context) {
    uint32_t i;
    ensure_init();

    if (nte_context == 0u) {
        g_last_status = CLUSIP_ERROR_INVALID_PARAMETER;
        return g_last_status;
    }

    for (i = 0u; i < CLUSIP_MAX_NTES; i++) {
        if (g_ntes[i].in_use && g_ntes[i].nte_context == nte_context) {
            zero_bytes((uint8_t *)&g_ntes[i], (uint32_t)sizeof(clusip_nte_entry_t));
            g_last_status = CLUSIP_NO_ERROR;
            return CLUSIP_NO_ERROR;
        }
    }

    g_last_status = CLUSIP_ERROR_NOT_FOUND;
    return g_last_status;
}

WASM_EXPORT uint32_t clusiputil_nte_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    ensure_init();
    for (i = 0u; i < CLUSIP_MAX_NTES; i++) {
        if (g_ntes[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t clusiputil_get_nte_addr(uint32_t nte_context) {
    uint32_t i;
    ensure_init();
    for (i = 0u; i < CLUSIP_MAX_NTES; i++) {
        if (g_ntes[i].in_use && g_ntes[i].nte_context == nte_context) {
            return g_ntes[i].ip_addr;
        }
    }
    return CLUSIP_INADDR_NONE;
}

WASM_EXPORT uint32_t clusiputil_get_nte_mask(uint32_t nte_context) {
    uint32_t i;
    ensure_init();
    for (i = 0u; i < CLUSIP_MAX_NTES; i++) {
        if (g_ntes[i].in_use && g_ntes[i].nte_context == nte_context) {
            return g_ntes[i].ip_mask;
        }
    }
    return 0u;
}

/*
 * Parse NUL-separated argv strings from g_in_buf and execute wmain logic
 * from base/cluster/utils/ipaddr/ipaddr.c lines 77-218.
 * Returns the same status code wmain returns (0 on usage/invalid arg/success,
 * or non-zero Win32 error from MprConfig/GetAdapterIndex/OpCycle).
 */
WASM_EXPORT uint32_t clusiputil_run_cli(uint32_t total_len) {
    const char *argv[CLUSIP_MAX_ARGV];
    uint32_t argc = 0u;
    uint32_t pos = 0u;
    uint32_t op_code;
    uint32_t adapter_index = 0u;
    ip_addr_t ip_addr = 0u;
    ip_mask_t ip_mask = 0u;
    uint32_t status;

    ensure_init();
    out_reset();

    if (total_len > CLUSIP_IN_BUF_CAP) {
        total_len = CLUSIP_IN_BUF_CAP;
    }

    while (pos < total_len && argc < CLUSIP_MAX_ARGV) {
        argv[argc] = (const char *)&g_in_buf[pos];
        argc++;
        while (pos < total_len && g_in_buf[pos] != 0u) {
            pos++;
        }
        pos++;
    }

    if (argc < 2u) {
        const char *prog = (argc == 1u) ? argv[0] : "ipaddr";
        out_str(prog);
        out_str(" -add <adapter name> address mask\n");
        out_str(prog);
        out_str(" -cycle <adapter name> address mask <cycle sleep time>\n");
        out_str(prog);
        out_str(" -del <NTE context>\n");
        g_last_status = CLUSIP_NO_ERROR;
        return 0u;
    }

    op_code = clusiputil_parse_op((uint8_t)argv[1][1]);
    if (op_code == CLUSIP_OP_INVALID) {
        out_str("invalid command: use -add, -del, or -cycle\n");
        g_last_status = CLUSIP_NO_ERROR;
        return 0u;
    }

    if (op_code == CLUSIP_OP_ADD && argc < 5u) {
        out_str("invalid arg: ");
        out_str(argv[0]);
        out_str(" -add <adapter name> address mask\n");
        g_last_status = CLUSIP_NO_ERROR;
        return 0u;
    } else if (op_code == CLUSIP_OP_CYCLE && argc < 6u) {
        out_str("invalid arg: ");
        out_str(argv[0]);
        out_str(" -cycle <adapter name> address mask <cycle sleep time>\n");
        g_last_status = CLUSIP_NO_ERROR;
        return 0u;
    } else if (op_code == CLUSIP_OP_DEL && argc < 3u) {
        out_str("invalid arg: ");
        out_str(argv[0]);
        out_str(" -del <NTE context>\n");
        g_last_status = CLUSIP_NO_ERROR;
        return 0u;
    }

    if (op_code == CLUSIP_OP_ADD || op_code == CLUSIP_OP_CYCLE) {
        char guid_name[CLUSIP_GUID_NAME_CAP];
        int32_t slot;

        if (!g_mpr_connected) {
            out_str("Can't get handle to MprConfig - ");
            out_u32(CLUSIP_ERROR_GEN_FAILURE);
            out_char('\n');
            g_last_status = CLUSIP_ERROR_GEN_FAILURE;
            return CLUSIP_ERROR_GEN_FAILURE;
        }

        slot = find_adapter_by_name(argv[2]);
        if (slot < 0) {
            out_str("Can't get GUID name for '");
            out_str(argv[2]);
            out_str("' - ");
            out_u32(CLUSIP_ERROR_NOT_FOUND);
            out_char('\n');
            out_str("Error getting adapter index for '");
            out_str(CLUSIP_DEVICE_PREFIX);
            out_str("' - ");
            out_u32(CLUSIP_ERROR_NOT_FOUND);
            out_char('\n');
            g_last_status = CLUSIP_ERROR_NOT_FOUND;
            return CLUSIP_ERROR_NOT_FOUND;
        }

        build_device_guid_name(g_adapters[slot].guid_name, guid_name, CLUSIP_GUID_NAME_CAP);
        adapter_index = g_adapters[slot].adapter_index;

        if (!parse_ipv4_str(argv[3], CLUSIP_IN_BUF_CAP, &ip_addr) ||
            !parse_ipv4_str(argv[4], CLUSIP_IN_BUF_CAP, &ip_mask)) {
            out_str("Failed to add IP address ");
            out_str(argv[3]);
            out_str(" with mask ");
            out_str(argv[4]);
            out_str(" to adapter '");
            out_str(argv[2]);
            out_str("' - ");
            out_u32(CLUSIP_ERROR_INVALID_PARAMETER);
            out_char('\n');
            g_last_status = CLUSIP_ERROR_INVALID_PARAMETER;
            return CLUSIP_ERROR_INVALID_PARAMETER;
        }
    }

    if (op_code == CLUSIP_OP_ADD) {
        status = clusiputil_add_ip(adapter_index, ip_addr, ip_mask);
        if (status == CLUSIP_NO_ERROR) {
            out_str("Added IP address ");
            out_str(argv[3]);
            out_str(" with mask ");
            out_str(argv[4]);
            out_str(" to adapter '");
            out_str(argv[2]);
            out_str("'\nNTE context to use with delete: ");
            out_u32(g_last_nte_context);
            out_char('\n');
        } else {
            out_str("Failed to add IP address ");
            out_str(argv[3]);
            out_str(" with mask ");
            out_str(argv[4]);
            out_str(" to adapter '");
            out_str(argv[2]);
            out_str("' - ");
            out_u32(status);
            out_char('\n');
        }
        return 0u;
    } else if (op_code == CLUSIP_OP_DEL) {
        uint32_t nte_ctx = 0u;
        uint32_t len = str_len_n(argv[2], CLUSIP_IN_BUF_CAP);
        if (!parse_u32_span(argv[2], len, &nte_ctx)) {
            nte_ctx = 0u;
        }
        status = clusiputil_delete_ip(nte_ctx);
        out_str("Delete status = ");
        out_u32(status);
        out_char('\n');
        return 0u;
    } else if (op_code == CLUSIP_OP_CYCLE) {
        /* Execute one deterministic add/delete cycle (no blocking Sleep loop in WASM) */
        uint32_t sleep_time = 0u;
        uint32_t len = str_len_n(argv[5], CLUSIP_IN_BUF_CAP);
        parse_u32_span(argv[5], len, &sleep_time);

        status = clusiputil_add_ip(adapter_index, ip_addr, ip_mask);
        if (status == CLUSIP_NO_ERROR) {
            uint32_t added_ctx = g_last_nte_context;
            out_str("Added IP address ");
            out_ipv4(ip_addr);
            out_str(" with mask ");
            out_ipv4(ip_mask);
            out_str(" to adapter '");
            out_str(argv[2]);
            out_str("'\nNTE context to use with delete: ");
            out_u32(added_ctx);
            out_char('\n');
            status = clusiputil_delete_ip(added_ctx);
            out_str("Delete status = ");
            out_u32(status);
            out_str(" (sleep=");
            out_u32(sleep_time);
            out_str("s)\n");
        } else {
            out_str("Failed to add IP address ");
            out_str(argv[3]);
            out_str(" with mask ");
            out_str(argv[4]);
            out_str(" to adapter '");
            out_str(argv[2]);
            out_str("' - ");
            out_u32(status);
            out_char('\n');
            return status;
        }
        return 0u;
    }

    return 0u;
}
